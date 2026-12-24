/**
 * 采集进程看门狗（2026-12-15 WD1215）：server.js 每分钟看一次采集子进程有没有进展，太久没有就结束它，交给原有的「退出 → 重启」。
 *
 * 起因：12-14 18:56Z 起采集进程卡了 7 个多小时（beat 不再更新、近日看点不更新），直到 12-15 部署重启才恢复；
 * 卡在哪一步不知道（worker.json 只在一轮结束时写）。现在 worker.js 每个阶段开始时写 phase / phaseAt，这里据此判断并在日志里写明。
 *
 * 判断：子进程启动时间、本进程最后一次 beat（一轮结束）、本进程最后一次换阶段（phaseAt）三者最晚的那个算起，
 * 超过 stallMs（默认 45 分钟）没有任何进展就算卡住。一轮里阶段在往前走（抓取 → 定时任务 → AIHOT → 翻译 → 英文译文 → AI 生成 → 发布 → 近日看点）就不算卡住，
 * 所以停了很久之后补抓、翻译一大批的长第一轮不会被误杀；单个阶段最长的是榜单定时任务（几十个评测源依次抓、每个 60 秒超时）和英文译文（每轮最多 15 批）。
 * worker.json 里不是本子进程写的（pid 不同：上一个进程、命令行 refresh_feeds.js）不算进展。
 *
 * 结束：先 SIGTERM（worker 收到后保存条目库与信源状态、释放锁再退出），graceMs 后还在就 SIGKILL。
 * 之后由 server.js 的 exit 处理照常重启（restarts 加 1）；被 SIGKILL 的进程来不及释放锁，exit 时 clearDeadLock 删掉它留下的锁，
 * 新进程不会因为「已有采集进程在运行」（退出码 2，server.js 不再重启）一直起不来。
 *
 * 防止反复杀：连续杀了 slowAfter 次（中间新进程一轮都没跑完）后，阈值放宽到 slowFactor 倍，/api/status 里 watchdog.slowed 为 true；
 * 新进程跑完一整轮（beat 晚于它的启动时间）就清零。
 * 环境变量（测试或本机试验用）：WORKER_STALL_MIN（分钟，可带小数）、WORKER_WATCHDOG_CHECK_MS、WORKER_KILL_GRACE_MS
 *
 * 一轮出错（2026-12-15 LE1215）：看门狗管不到「每轮都走到同一步抛错」——阶段每分钟都在变，只是一直没有 beat（12-14 18:56Z 起线上就是这样，
 * publish 每轮抛 reading 'score'，要 ssh 看日志才知道）。phaseTracker.fail / ok 把出错写进 worker.json：
 * lastError { at, phase, message, stack（前 6 行，路径去掉应用目录）}、errorsInRow（连续出错轮数）；一轮跑完 errorsInRow 清零，
 * lastError 留着并记 recoveredAt、afterRounds（出错了几轮后恢复）。/api/status 的 worker 带出这两项
 */
'use strict';
const fs = require('fs');

/* 阶段名（worker.js 写 phase 的取值；定时任务是 job:<任务名>） */
const PHASE_NAME = {
  start: '启动（读条目库、启动时生成图谱）', fetch: '抓取信源', aihot: 'AIHOT 热点', translate: '翻译外文条目', english: '中文条目译英文',
  aigen: 'AI 生成（事件综述、相关法规）', publish: '发布视图', vulnfix: '漏洞「怎么办」取数（CVE 记录、GitHub 公告、CISA KEV）', daily: '近日看点 / 安全洞察图谱', heal: '复查本周每周要点', idle: '空闲（一轮已结束）',
};
const phaseName = p => !p ? '未知' : /^job:/.test(p) ? '定时任务 ' + p.slice(4) : PHASE_NAME[p] || p;

function config(env) {
  env = env || {};
  const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : d; };
  return {
    stallMs: num(env.WORKER_STALL_MIN, 45) * 60e3,
    checkMs: num(env.WORKER_WATCHDOG_CHECK_MS, 60e3),
    graceMs: num(env.WORKER_KILL_GRACE_MS, 10e3),
    slowAfter: 3,
    slowFactor: 4,
  };
}

/**
 * 判定（纯函数，时间由调用方给）：o = { now, startedAt（子进程启动，毫秒）, hb（worker.json 的内容）, childPid, kills（连续结束次数）, cfg }
 * 返回 { stall, quietMs, limitMs, slowed, own, phase, phaseAt, tickDone }
 */
function judge(o) {
  const t = x => { const v = Date.parse(x); return Number.isFinite(v) ? v : 0; };
  const hb = o.hb || {}, own = !!o.hb && o.childPid != null && hb.pid === o.childPid;
  const beat = own ? t(hb.beat) : 0, phaseAt = own ? t(hb.phaseAt) : 0, start = o.startedAt || 0;
  const last = Math.max(start, beat, phaseAt);
  const slowed = (o.kills || 0) >= o.cfg.slowAfter;
  const limitMs = o.cfg.stallMs * (slowed ? o.cfg.slowFactor : 1);
  const quietMs = Math.max(0, o.now - last);
  return {
    stall: quietMs > limitMs, quietMs, limitMs, slowed, own,
    phase: own ? hb.phase || null : 'start', phaseAt: own ? hb.phaseAt || null : (start ? new Date(start).toISOString() : null),
    tickDone: own && beat >= start && beat > 0,   // 本进程跑完过一整轮
  };
}

/** 日志里的一句：卡在哪个阶段、多久 */
function stallText(j, pid) {
  const min = Math.round(j.quietMs / 60e3);
  return '采集进程（pid ' + pid + '）已 ' + min + ' 分钟没有进展，卡在「' + phaseName(j.phase) + '」' + (j.phaseAt ? '（' + j.phaseAt + ' 开始）' : '') +
    '，阈值 ' + Math.round(j.limitMs / 60e3) + ' 分钟' + (j.slowed ? '（连续结束多次，已放宽）' : '');
}

/** 先 SIGTERM，graceMs 后还在就 SIGKILL；child 是 ChildProcess（测试里可以是假的） */
function kill(child, graceMs, log) {
  try { child.kill('SIGTERM'); } catch (e) { /* 已经退出 */ }
  const timer = setTimeout(() => {
    if (child.exitCode == null && child.signalCode == null) {
      try { child.kill('SIGKILL'); if (log) log('采集进程收到 SIGTERM ' + Math.round(graceMs / 1000) + ' 秒后仍未退出，已 SIGKILL'); } catch (e) { /* 已经退出 */ }
    }
  }, graceMs);
  if (timer.unref) timer.unref();
  if (child.once) child.once('exit', () => clearTimeout(timer));
  return timer;
}

/** 子进程退出后：锁文件还写着它的 pid（被 SIGKILL 来不及释放）就删掉。别的进程持有的锁不动 */
function clearDeadLock(file, pid) {
  try {
    const l = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (l && pid != null && l.pid === pid) { fs.unlinkSync(file); return true; }
  } catch (e) { /* 没有锁文件或读不了 */ }
  return false;
}

/** 出错记录：message 截 300 字，stack 留前 6 行；应用目录（root）从路径里去掉——/api/status 是公开的，也更短 */
function errorInfo(e, phase, at, root) {
  let stack = String((e && e.stack) || e || '').split('\n').slice(0, 6).join('\n');
  if (root) [root + '/', root + '\\'].forEach(r => { stack = stack.split(r).join(''); });
  return { at, phase: phase || null, message: String((e && e.message) || e || '').slice(0, 300), stack };
}

/** 阶段记录（worker.js 用）：阶段变了才写；beat() 在一轮结束时写完整心跳并把阶段记为 idle。write 与 now 留给测试替换；root 见 errorInfo */
function phaseTracker(write, now, pid, root) {
  now = now || Date.now; pid = pid == null ? process.pid : pid;
  const st = { phase: null, phaseAt: null, info: null, hb: {}, extra: {}, errs: 0 };   // extra：lastError / errorsInRow，每次写都带上
  const flush = () => write(Object.assign({}, st.hb, st.extra, { pid, phase: st.phase, phaseAt: st.phaseAt }, st.info ? { phaseInfo: st.info } : {}));
  return {
    set(name, info) {
      if (st.phase === name) return false;
      st.phase = name; st.phaseAt = new Date(now()).toISOString(); st.info = info || null;
      try { flush(); } catch (e) { /* 写心跳失败不影响采集 */ }
      return true;
    },
    beat(hb) {
      st.hb = Object.assign({}, hb); st.phase = 'idle'; st.phaseAt = hb.beat || new Date(now()).toISOString(); st.info = null;
      flush();
    },
    /** 一轮抛错：记下出错时的阶段与错误，连续出错轮数加 1；返回连续轮数 */
    fail(e) {
      st.errs++;
      st.extra.errorsInRow = st.errs;
      st.extra.lastError = errorInfo(e, st.phase, new Date(now()).toISOString(), root);
      try { flush(); } catch (er) { /* 写失败不影响采集 */ }
      return st.errs;
    },
    /** 一轮跑完：此前在出错就清零、lastError 记恢复时间；返回此前连续出错的轮数（0 = 本来就正常，不写） */
    ok() {
      const n = st.errs;
      if (!n) return 0;
      st.errs = 0; st.extra.errorsInRow = 0;
      if (st.extra.lastError) st.extra.lastError = Object.assign({}, st.extra.lastError, { recoveredAt: new Date(now()).toISOString(), afterRounds: n });
      try { flush(); } catch (er) { /* 写失败不影响采集 */ }
      return n;
    },
    get: () => ({ phase: st.phase, phaseAt: st.phaseAt, info: st.info, errorsInRow: st.errs, lastError: st.extra.lastError || null }),
  };
}

module.exports = { PHASE_NAME, phaseName, config, judge, stallText, kill, clearDeadLock, phaseTracker, errorInfo };
