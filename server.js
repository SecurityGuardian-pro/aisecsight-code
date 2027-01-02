/**
 * AISecSight 网站服务（零第三方依赖，仅 Node 内置模块）
 *
 * 两个进程（参照 AIHOT 的 api / worker 分工）：
 *   - 本进程：静态文件服务（默认 0.0.0.0:8084，局域网可访问）+ 状态接口，不做任何抓取。
 *   - 采集子进程：_dev/refresh_feeds.js --worker，每分钟调度到期的信源、增量入库并发布 data/ 下的视图文件。
 *     子进程异常退出会自动重启（退避 5 秒起，最长 5 分钟）；本进程退出时它随之退出。
 *
 * 接口：
 *   GET  /api/status    采集进程心跳、条目库规模、各健康状态的信源数、下一次到期时间
 *   GET  /news、/weekly 等页签路径：返回同一页面，由页面按路径打开对应页签（首页安全法律库为 /）
 *   POST /api/refresh   请求采集进程立即刷新全部信源（全站 10 分钟内最多一次）
 *   GET  /llms.txt、/api/v1/...  给 Agent 与程序的只读接口（见 _dev/collector/api.js）：匿名、跨域可读、ETag，单个 IP 每分钟 60 次
 *   POST /api/wish、/api/wish/{id}/vote  许愿池提交愿望与 +1（_dev/collector/wishes.js）：只收同源的 JSON，请求体最大 2 KB，按 IP 限频
 *
 * 用法：node server.js        环境变量：PORT（默认 8084）、HOST（默认 0.0.0.0）、COLLECT=off 只提供网站不采集、API=off 关闭只读接口
 *
 * 公网部署（见 deploy/DEPLOY.md）：
 *   PUBLIC_MODE=1   只对外提供页面、数据文件与 RSS（白名单），手动刷新接口默认关闭，隐藏 HIDE_TABS 中的页签
 *   PUBLIC_URL      站点对外地址（如 https://example.com），RSS 里的链接按它拼接；未设时按请求的 Host 拼 http:// 地址
 *   HIDE_TABS       隐藏的页签（逗号分隔）；公网模式默认 board,capboard（含仅供内部参考的榜单数据），设为空串则全部显示
 *   REFRESH_TOKEN   公网模式下仍允许手动刷新：请求头 X-Refresh-Token 须与之一致（页面上的刷新按钮不显示）
 *   TRUST_PROXY=1   前面有反向代理 / 隧道（如 Cloudflare Tunnel）且未设 PUBLIC_URL 时，按 X-Forwarded-Proto 判断 https
 *   LOG_FILE        日志文件（默认 _dev/server.log）；同机另开公网实例时可分开记录
 *   INDEXNOW=off    关闭 IndexNow（公网模式且设了 PUBLIC_URL 时默认开启：网页有变化时主动通知 Bing 等搜索引擎）
 */
'use strict';
const http = require('http');
const enDate = require('./_dev/collector/endate.js');   // 英文日期写法（EN0101）
const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const store = require('./_dev/collector/store');
const rss = require('./_dev/collector/rss');
const api = require('./_dev/collector/api');
const seo = require('./_dev/collector/seo');
let mobile = null;   // 手机版：环境变量 MOBILE=off|preview|on；模块加载不了时只给电脑版，网站照常
try { mobile = require('./_dev/collector/mobile'); } catch (e) { console.error('手机版模块加载失败，只给电脑版：' + e.message); }
const weeklyPdf = require('./_dev/collector/weekly-pdf');   // 每周要点的 PDF（/weekly/<编号>.pdf，2026-12-29）
const ogcard = require('./_dev/collector/ogcard');   // 单条内容的分享卡片（/og/law/<id>.png 等）
const indexnow = require('./_dev/collector/indexnow');
const lastmod = require('./_dev/collector/lastmod');   // sitemap 里单条内容的 lastmod（2026-12-07）
const tabNs = require('./_dev/collector/tabnoscript');   // 电脑版页签页给不跑脚本的爬虫看的正文（2026-12-07）
const wishes = require('./_dev/collector/wishes');
const evParse = require('./_dev/collector/ev').parse;   // 站内浏览统计 /api/ev
const calendar = require('./_dev/collector/calendar');   // 合规日历 /calendar.json、/calendar.ics
const pages = require('./_dev/collector/pages'), mine = require('./_dev/collector/mine'), atlas = require('./_dev/collector/atlas');   // 首页、和我有关 /mine、攻击手法地图 /attacks（2026-12-25）
const slim = require('./_dev/collector/slim');
const guide = require('./_dev/collector/guide');   // 法规向导 /guide、/guide.json（2026-12-09）

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8084;
const HOST = process.env.HOST || '0.0.0.0';
const COLLECT = process.env.COLLECT !== 'off';
const WORKER_SCRIPT = process.env.AISEC_WORKER_SCRIPT ? path.resolve(process.env.AISEC_WORKER_SCRIPT) : path.join(ROOT, '_dev', 'refresh_feeds.js');   // AISEC_WORKER_SCRIPT 只给测试用（2026-12-15 WD1215：换成会卡住的假采集进程）
const SERVER_LOG = process.env.LOG_FILE ? path.resolve(ROOT, process.env.LOG_FILE) : path.join(ROOT, '_dev', 'server.log');
const REFRESH_COOLDOWN_MS = 10 * 60e3;
/* 程序代码拆分（splitPageApp）可用 SPLIT_APP=off 关掉，退回整页内嵌 */
const SPLIT_APP = !/^(0|false|no|off)$/i.test(process.env.SPLIT_APP || '');
const PUBLIC_MODE = /^(1|true|yes|on)$/i.test(process.env.PUBLIC_MODE || '');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const HIDE_TABS = (process.env.HIDE_TABS != null ? process.env.HIDE_TABS : (PUBLIC_MODE ? 'board,capboard' : ''))
  .split(',').map(s => s.trim()).filter(s => /^[a-z]+$/.test(s));
if (HIDE_TABS.includes('capboard') && !HIDE_TABS.includes('offboard')) HIDE_TABS.push('offboard');   // 能力榜拆成防御 / 攻击两个页签（2026-10-26），隐藏 capboard 时一并隐藏攻击页
if ((HIDE_TABS.includes('board') || HIDE_TABS.includes('capboard')) && !HIDE_TABS.includes('recboard')) HIDE_TABS.push('recboard');   // 推荐榜由安全榜和防御榜合成（2026-12-28），缺一个就不显示
const GITHUB_URL = /^https:\/\/github\.com\/[\w.-]+(\/[\w.-]+)?\/?$/.test((process.env.GITHUB_URL || '').trim()) ? process.env.GITHUB_URL.trim() : '';   // 开源仓库地址：配了才在侧栏底部和手机版「更多」显示 GitHub 入口（2026-12-22 GH1222）
const REFRESH_TOKEN = process.env.REFRESH_TOKEN || '';
const REFRESH_ENABLED = !PUBLIC_MODE || !!REFRESH_TOKEN;
const PAGE_FILE = path.join(ROOT, 'ai-law-explorer.html');
const API_ENABLED = process.env.API !== 'off';
const API_RATE = 60;   // 只读接口：单个 IP 每分钟最多请求数
/* 页签路径（与页面侧栏 data-tab 一致；安全法律库是首页 /）。隐藏的页签返回 404 */
const PAGE_TABS = ['timeline', 'calendar', 'analysis', 'graph', 'penalty', 'top10', 'guide', 'qa', 'oversea', 'weekly', 'news', 'safety', 'mine', 'incidents', 'attacks', 'agent', 'vuln', 'experts', 'wp', 'recboard', 'board', 'capboard', 'offboard', 'agentboard', 'health', 'connect', 'wish', 'about'];
if (PUBLIC_URL && !/^https?:\/\/[A-Za-z0-9.\-:\[\]]+$/.test(PUBLIC_URL)) { console.error('PUBLIC_URL 格式应为 https://域名（不带路径）'); process.exit(1); }
/* IndexNow 只在对外的正式实例上开启（本机预览不通知搜索引擎）；密钥见 _dev/collector/indexnow.js */
const INDEXNOW_KEY = PUBLIC_MODE && PUBLIC_URL && process.env.INDEXNOW !== 'off' ? indexnow.loadKey(store.STATE_DIR) : '';

/* 不对外提供：开发脚本与日志（_dev，含 AIHOT 调用标识）、采集状态（state）、隐藏文件 */
const BLOCKED = [/^\/_dev(\/|$)/i, /^\/state(\/|$)/i, /\/\./];
/* 公网模式只放行页面与数据（README、server.js、deploy 等一律不提供） */
const PUBLIC_ALLOW = [/^\/(ai-law-explorer\.html|index\.html|favicon\.svg|favicon\.ico|favicon-32\.png|icon-(?:192|512)\.png|manifest(?:-en)?\.webmanifest|apple-touch-icon\.png|og\.png|sw\.js)$/,/^\/data\/[a-z0-9\-]+\.json$/, /^\/data\/digest\/[a-z0-9\-]+\.json$/, /^\/data\/thumbs\/[a-f0-9]{16}\.jpg$/, /^\/data\/wp-pdf\/[a-f0-9]{16}\.pdf$/, /^\/data\/avatars\/[a-z0-9]+\.(jpg|png|webp|gif)$/, /^\/globe\/[a-z0-9][a-z0-9\-.]*\.(js|css|json|jpg)$/, /^\/graph\/[a-z0-9][a-z0-9\-.]*\.(js|css|webp)$/];   // graph：首页「安全洞察图谱」的模块（2026-12-12，只在电脑上按需加载；数据 data/graph.json、data/graph-layout.json 由服务器生成）   // globe：首页「全球覆盖」3D 地球的模块与底图（2026-11-26，只在电脑上按需加载）   // avatars：牛人观点的头像（_dev/collector/avatars.js，2026-11-18）   // thumbs：新闻缩略图（_dev/collector/thumbs.js 在服务器上生成）
/* 隐藏页签对应的数据文件同样不提供 */
const TAB_FILES = { board: ['/data/model-board.json'], capboard: ['/data/capability-board.json'], offboard: ['/data/capability-board.json'], agentboard: ['/data/agent-board.json'] };
const HIDDEN_FILES = new Set(HIDE_TABS.flatMap(t => TAB_FILES[t] || []));
/* 安全响应头：页面全部内联脚本与样式，不加载任何外部资源 */
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',   // 加到手机主屏幕（UX2，2026-12-30）
  '.pdf': 'application/pdf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.zip': 'application/zip',
};

/* ================= 日志 ================= */
function log(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg;
  console.log(line);
  try { fs.appendFileSync(SERVER_LOG, line + '\n'); } catch (e) { /* 日志失败不影响服务 */ }
}

/* ================= 采集子进程 ================= */
const worker = { child: null, startedAt: null, restarts: 0, lastExit: null, backoffMs: 5000, stopping: false };
/* 看门狗（2026-12-15 WD1215，见 _dev/collector/watchdog.js）：子进程在跑、却太久没有进展（启动、beat、换阶段三者最晚的算起，默认 45 分钟），
   记一行日志（卡在哪个阶段、多久）后结束它（SIGTERM，10 秒后仍在则 SIGKILL），之后照常由 exit 处理重启。连续结束 3 次后阈值放宽 4 倍 */
const WD = require('./_dev/collector/watchdog');
const WD_CFG = WD.config(process.env);
const watchdog = { kills: 0, totalKills: 0, lastKill: null, lastCheck: null };
function watchdogCheck(now) {
  now = now || Date.now();
  const child = worker.child;
  if (!child || worker.stopping || child.wdKilled) return null;
  const j = WD.judge({ now, startedAt: Date.parse(worker.startedAt), hb: store.readJSON(store.F.worker, null), childPid: child.pid, kills: watchdog.kills, cfg: WD_CFG });
  watchdog.lastCheck = { at: new Date(now).toISOString(), quietMin: Math.round(j.quietMs / 6e3) / 10, phase: j.phase };
  if (j.tickDone && watchdog.kills) watchdog.kills = 0;   // 新进程跑完过一整轮：连续结束次数清零
  if (!j.stall) return j;
  child.wdKilled = true;
  watchdog.kills++; watchdog.totalKills++;
  watchdog.lastKill = { at: new Date(now).toISOString(), phase: j.phase, phaseAt: j.phaseAt, quietMin: Math.round(j.quietMs / 60e3), limitMin: Math.round(j.limitMs / 60e3) };
  log('看门狗：' + WD.stallText(j, child.pid) + '，结束它（SIGTERM，' + Math.round(WD_CFG.graceMs / 1000) + ' 秒后仍在则 SIGKILL），随后自动重启' +
    (watchdog.kills >= WD_CFG.slowAfter ? '；已连续结束 ' + watchdog.kills + ' 次，之后阈值放宽到 ' + Math.round(WD_CFG.stallMs * WD_CFG.slowFactor / 60e3) + ' 分钟' : ''));
  WD.kill(child, WD_CFG.graceMs, log);
  return j;
}

function startWorker() {
  if (!COLLECT || worker.stopping) return;
  const child = fork(WORKER_SCRIPT, ['--worker'], { cwd: ROOT, silent: true, windowsHide: true });
  worker.child = child; worker.startedAt = new Date().toISOString();
  const pipe = stream => {
    let buf = '';
    stream.on('data', d => {
      buf += d;
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      lines.filter(Boolean).forEach(l => log('[worker] ' + l.replace(/^\[[^\]]+\]\s*/, '')));
    });
  };
  pipe(child.stdout); pipe(child.stderr);
  const t0 = Date.now();
  child.on('exit', (code, signal) => {
    worker.child = null;
    worker.lastExit = Object.assign({ at: new Date().toISOString(), code, signal }, child.wdKilled ? { by: 'watchdog' } : {});
    /* 被 SIGKILL 的进程来不及释放锁：锁里还是它的 pid 就删掉，免得 pid 被别的进程复用时新进程以为「已有采集进程在运行」（退出码 2，不再重启）（2026-12-15 WD1215） */
    if (WD.clearDeadLock(store.F.lock, child.pid)) log('已删除采集进程（pid ' + child.pid + '）退出时没释放的锁');
    if (worker.stopping) return;
    /* 退出码 2：已有别的采集进程持锁（例如另开了一个 server），不重启 */
    if (code === 2) { log('采集进程未启动：已有其他采集进程在运行'); return; }
    if (Date.now() - t0 > 10 * 60e3) worker.backoffMs = 5000; // 稳定运行过一段时间，退避复位
    log('采集进程退出（code=' + code + (signal ? ' signal=' + signal : '') + (child.wdKilled ? '，看门狗结束' : '') + '），' + Math.round(worker.backoffMs / 1000) + ' 秒后重启');
    setTimeout(() => { worker.restarts++; startWorker(); }, worker.backoffMs);
    worker.backoffMs = Math.min(worker.backoffMs * 2, 5 * 60e3);
  });
}

function stopAll() {
  worker.stopping = true;
  if (worker.child) { try { worker.child.disconnect(); } catch (e) {} try { worker.child.kill(); } catch (e) {} }
  process.exit(0);
}
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

/* ================= 接口 ================= */
let lastRefreshAt = 0;

function status() {
  const st = store.loadSourceState();
  const hb = store.readJSON(store.F.worker, null);
  const health = {};
  /* 只数配置里仍启用的信源（2026-11-27：停用的绿盟博客留着「失败」记录，/api/status 报 failing 1，源健康页是 0）；口径与 publish.buildHealth 一致 */
  const active = new Set(require('./_dev/collector/sources').SOURCES.filter(s => s.enabled !== false).map(s => s.id));
  Object.entries(st).forEach(([id, s]) => { if (!active.has(id)) return; health[s.health || 'pending'] = (health[s.health || 'pending'] || 0) + 1; });
  const beatAge = hb && hb.beat ? Date.now() - new Date(hb.beat).getTime() : null;
  /* 阶段（2026-12-15 WD1215）：worker.json 是当前子进程写的才用；子进程刚起、还没写过时是 start（启动时间） */
  const own = hb && (!worker.child || hb.pid === worker.child.pid);
  return {
    server: { startedAt: SERVER_STARTED, collect: COLLECT, page: pageVer() },   // page：页面版本，已打开的页面据此提示「网站已更新」
    worker: {
      running: !!(worker.child || store.lockHolder()), pid: PUBLIC_MODE ? null : (worker.child ? worker.child.pid : (store.lockHolder() || {}).pid || null),
      startedAt: worker.startedAt, restarts: worker.restarts, lastExit: worker.lastExit,
      beat: hb ? hb.beat : null, healthy: beatAge != null && beatAge < 3 * 60e3,
      lastPublish: hb ? hb.lastPublish : null, nextDue: hb ? hb.nextDue : null, inflight: hb ? hb.inflight : [], items: hb ? hb.items : null,
      phase: own ? hb.phase || null : (worker.child ? 'start' : null), phaseAt: own ? hb.phaseAt || null : (worker.child ? worker.startedAt : null),
      errorsInRow: hb ? hb.errorsInRow || 0 : 0, lastError: hb ? hb.lastError || null : null,   // 一轮出错（2026-12-15 LE1215）：连续出错轮数、最近一次错误（阶段、message、stack 前 6 行；恢复后带 recoveredAt）
      watchdog: { stallMin: WD_CFG.stallMs / 60e3, limitMin: WD_CFG.stallMs * (watchdog.kills >= WD_CFG.slowAfter ? WD_CFG.slowFactor : 1) / 60e3, kills: watchdog.kills, totalKills: watchdog.totalKills,
        slowed: watchdog.kills >= WD_CFG.slowAfter, lastKill: watchdog.lastKill, lastCheck: watchdog.lastCheck },
    },
    sources: health,
    indexnow: INDEXNOW_KEY ? indexnow.lastRun(store.STATE_DIR) : null,
    links: store.readJSON(require('path').join(store.STATE_DIR, 'linkcheck-report.json'), null),
    avatars: (() => { const st = store.readJSON(require('path').join(store.STATE_DIR, 'avatars.json'), null) || {}, v = Object.entries(st);   // 海外观点头像下载情况（_dev/collector/avatars.js）
      return { ok: v.filter(([, r]) => r && r.file).length, failed: Object.fromEntries(v.filter(([, r]) => r && !r.file).map(([k, r]) => [k, r.error || '']).slice(0, 20)) }; })(),   // 今日看点与每周要点的链接检查（_dev/collector/linkcheck.js）
    translate: (() => { try { return require('./_dev/collector/translate').usageSummary(); } catch (e) { return null; } })(),   // 机器翻译：引擎、本月已用 / 上限、到上限时间、暂停原因（2026-12-06，周二巡检看）
    llm: (() => { try { return require('./_dev/collector/aigen').usageSummary(); } catch (e) { return null; } })(),   // AI 事件综述与相关法规（2026-12-09）：本月已用 / 上限、各功能用量与分项上限、12 月试算 246,324、法规向导标签试算 37,028（guide，12-09）；周二巡检看
    wishes: wishStatus(),
    refresh: { enabled: REFRESH_ENABLED && !PUBLIC_MODE, pending: fs.existsSync(store.F.trigger), lastRequestAt: lastRefreshAt ? new Date(lastRefreshAt).toISOString() : null, cooldownMs: Math.max(0, REFRESH_COOLDOWN_MS - (Date.now() - lastRefreshAt)) },
  };
}

function requestRefresh(req) {
  if (!REFRESH_ENABLED) return [403, { ok: false, error: '公网版不提供手动刷新' }];
  if (PUBLIC_MODE) {
    const t = String(req.headers['x-refresh-token'] || ''), a = Buffer.from(t), b = Buffer.from(REFRESH_TOKEN);
    if (a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) return [403, { ok: false, error: '口令不正确' }];
  }
  if (!COLLECT || !(worker.child || store.lockHolder())) return [503, { ok: false, error: '采集进程未运行' }];
  const wait = REFRESH_COOLDOWN_MS - (Date.now() - lastRefreshAt);
  if (wait > 0) return [429, { ok: false, error: '刚刚刷新过，请 ' + Math.ceil(wait / 60e3) + ' 分钟后再试', retryAfterMs: wait }];
  lastRefreshAt = Date.now();
  store.writeJSON(store.F.trigger, { at: new Date().toISOString(), by: 'web ' + (req.socket.remoteAddress || '') });
  log('收到网页刷新请求 from ' + (req.socket.remoteAddress || '?'));
  return [202, { ok: true, message: '已请求刷新，采集进程会在 1 分钟内开始抓取全部信源' }];
}

/* ================= 静态文件服务 ================= */
function send(res, code, body, type, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': type || 'text/plain; charset=utf-8' }, SEC_HEADERS, extra || {}));
  res.end(body);
}
/* RSS 用到的法规名：取 api.loadLaws 解析好的 LAWS（页面改了才重新读）。
   原来用正则 {id:"x", name:"…"} 匹配，id 与 name 之间有 ms（里程碑）字段的 28 部法规匹配不上，单法规 RSS 一直 404 */
let LAW_NAMES = {}, LAW_NAMES_EN = {}, LAW_NAMES_AT = 0;
function lawNames(en) {
  try {
    const L = api.loadLaws(PAGE_FILE);
    if (L.at !== LAW_NAMES_AT) { LAW_NAMES = Object.fromEntries(L.laws.map(l => [l.id, l.name])); LAW_NAMES_EN = Object.fromEntries(L.laws.map(l => [l.id, l.en || l.name])); LAW_NAMES_AT = L.at; }
  } catch (e) { /* 沿用上次结果 */ }
  return en ? LAW_NAMES_EN : LAW_NAMES;
}
/* 站点根地址（RSS 与接口里的链接按它拼接）：优先 PUBLIC_URL；Host 头只接受主机名与端口，避免把异常内容写进链接 */
function siteBase(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const host = /^[A-Za-z0-9.\-:\[\]]{1,255}$/.test(req.headers.host || '') ? req.headers.host : '127.0.0.1:' + PORT;
  const proto = process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? 'https' : 'http';
  return proto + '://' + host;
}
function serveRss(req, res, urlPath) {
  let xml = null;
  try { xml = rss.build(urlPath, siteBase(req), lawNames(), lawNames(true)); } catch (e) { log('rss error ' + urlPath + ': ' + e.message); return send(res, 500, 'RSS 生成失败'); }
  if (!xml) return send(res, 404, 'Not Found');
  send(res, 200, req.method === 'HEAD' ? '' : xml, 'application/rss+xml; charset=utf-8', { 'Cache-Control': 'no-cache' });
}
/* 只读接口与 llms.txt：跨域可读（只读公开数据）、ETag 条件请求、按 IP 限流 */
const API_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'If-None-Match', 'Access-Control-Expose-Headers': 'ETag, Retry-After' };
/* 客户端 IP：经本机反向代理（Caddy）时取 X-Forwarded-For 最右一项（代理自己追加的那一项，客户端伪造不了） */
function clientIp(req) {
  const ra = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if ((ra === '127.0.0.1' || ra === '::1') && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',').pop().trim() || ra;
  return ra;
}
const RL = new Map();   // ip -> { n, reset }
setInterval(() => { const t = Date.now(); for (const [k, v] of RL) if (v.reset <= t) RL.delete(k); }, 5 * 60e3).unref();
function serveApi(req, res, urlPath) {
  if (!API_ENABLED) return send(res, 404, 'Not Found');
  if (req.method === 'OPTIONS') { res.writeHead(204, Object.assign({ 'Access-Control-Max-Age': '86400' }, API_CORS, SEC_HEADERS)); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', null, Object.assign({ Allow: 'GET, HEAD, OPTIONS' }, API_CORS));
  const ip = clientIp(req), t = Date.now();
  let b = RL.get(ip);
  if (!b || b.reset <= t) { b = { n: 0, reset: t + 60e3 }; RL.set(ip, b); }
  if (++b.n > API_RATE) {
    const wait = Math.ceil((b.reset - t) / 1000);
    return send(res, 429, JSON.stringify({ error: { code: 'rate_limited', message: '请求太频繁：单个 IP 每分钟最多 ' + API_RATE + ' 次，请 ' + wait + ' 秒后再试' } }), 'application/json; charset=utf-8', Object.assign({ 'Retry-After': String(wait) }, API_CORS));
  }
  let r;
  try { r = api.handle(urlPath, new URL(req.url || '/', 'http://x').searchParams, { base: siteBase(req), pageFile: PAGE_FILE, hideTabs: HIDE_TABS }); }
  catch (e) { log('api error ' + urlPath + ': ' + e.message); return send(res, 500, JSON.stringify({ error: { code: 'internal', message: '接口出错' } }), 'application/json; charset=utf-8', API_CORS); }
  const etag = '"' + require('crypto').createHash('sha1').update(r.body).digest('hex').slice(0, 20) + '"';
  const headers = Object.assign({ ETag: etag, 'Cache-Control': 'public, max-age=60', 'X-RateLimit-Limit': String(API_RATE), 'X-RateLimit-Remaining': String(Math.max(0, API_RATE - b.n)) }, API_CORS, SEC_HEADERS, r.headers);
  if (r.status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const buf = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body, 'utf8');   // Skill 压缩包是二进制
  res.writeHead(r.status, Object.assign({ 'Content-Type': r.type, 'Content-Length': buf.length }, headers));
  res.end(req.method === 'HEAD' ? undefined : buf);
}
/* ================= 许愿池写接口 ================= */
function wishStatus() { try { const s = wishes.summary(); return { total: s.total, todo: s.todo, held: s.held, statusError: s.statusError }; } catch (e) { return { error: e.message }; } }
const WISH_BODY_MAX = 2048;
/* 只收本站页面发来的 JSON：Content-Type 必须是 application/json（跨站表单发不了），带 Origin 时须与本站一致 */
function serveWish(req, res, urlPath) {
  if (HIDE_TABS.includes('wish')) return send(res, 404, 'Not Found');
  if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed', null, { Allow: 'POST' });
  if (!/^application\/json/i.test(String(req.headers['content-type'] || ''))) { req.resume(); return sendJSON(res, 415, { ok: false, error: '只接受 JSON' }); }
  const origin = String(req.headers.origin || '');
  if (origin && origin !== siteBase(req) && origin.replace(/^https?:/, '') !== siteBase(req).replace(/^https?:/, '')) { req.resume(); return sendJSON(res, 403, { ok: false, error: '来源不对' }); }
  if (Number(req.headers['content-length'] || 0) > WISH_BODY_MAX) { req.resume(); return sendJSON(res, 413, { ok: false, error: '内容太长' }); }
  let size = 0, chunks = [], over = false;
  req.on('data', c => { size += c.length; if (size > WISH_BODY_MAX) { over = true; req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (over) return;
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return sendJSON(res, 400, { ok: false, error: '请求格式不对' }); }
    try {
      const m = urlPath.match(/^\/api\/wish\/(\d{1,9})\/vote$/);
      const [code, out] = urlPath === '/api/wish' ? wishes.submit(body, clientIp(req)) : m ? wishes.vote(Number(m[1]), clientIp(req)) : [404, { ok: false, error: 'Not Found' }];
      sendJSON(res, code, out);
    } catch (e) { log('wish error ' + urlPath + ': ' + e.message); sendJSON(res, 500, { ok: false, error: '保存失败，请稍后再试' }); }
  });
  req.on('error', () => { /* 客户端断开 */ });
}
const sendJSON = (res, code, obj) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

function serveStatic(req, res, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch (e) { return send(res, 400, 'Bad Request'); }
  const relU = rel.replace(/\\/g, '/');
  if (rel.includes('\0') || BLOCKED.some(re => re.test(relU))) return send(res, 404, 'Not Found');
  if (PUBLIC_MODE && !PUBLIC_ALLOW.some(re => re.test(relU))) return send(res, 404, 'Not Found');
  if (HIDDEN_FILES.has(relU)) return send(res, 404, 'Not Found');
  let file = path.normalize(path.join(ROOT, rel));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return send(res, 403, 'Forbidden');
  if (file === PAGE_FILE) return servePage(req, res);
  if (HIDE_TABS.length && /^\/data\/digest\/\d{4}-\d{2}-\d{2}\.json$/.test(relU)) return serveDigest(req, res, file);
  /* 不给时页面换成类别卡片 */
  if (/^\/data\/thumbs\//.test(relU) && !require('./_dev/collector/thumbs').fileAllowed(relU.split('/').pop())) return send(res, 404, 'Not Found');
  if (/^\/data\/avatars\//.test(relU) && !require('./_dev/collector/avatars').fileAllowed(relU.split('/').pop())) return send(res, 404, 'Not Found');   // 只给 state/avatars.json 登记过的
  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) {
      if (!urlPath.endsWith('/')) return send(res, 301, '', null, { Location: urlPath + '/' });
      file = path.join(file, 'index.html');
      return fs.stat(file, (e2, st2) => (e2 || !st2.isFile()) ? send(res, 404, 'Not Found') : streamFile(req, res, file, st2));
    }
    if (err || !st.isFile()) return send(res, 404, 'Not Found');
    streamFile(req, res, file, st);
  });
}

/* 页面的 Brotli 压缩（2026-11-05）：页面约 1.1MB，Caddy 的 gzip 压到约 420KB，Brotli 最高级别约 330KB（少约 23%，手机走出境链路时明显）。
   最高级别压一次要好几秒，不能边请求边压：某个页面第一次被请求时照常返回（由 Caddy 用 gzip 压），同时在 libuv 线程池里排队压一份 Brotli，
   压好后按 ETag 缓存，之后支持 br 的浏览器直接拿压好的。只给页签页面（首页与各页签，约二十种）这样做；单条内容页有几百种，照旧 gzip，免得爬虫把 CPU 拖满。
   一次只压一个，排队最多 BR_QUEUE_MAX 个，缓存最多 BR_CACHE_MAX 份（按最近使用淘汰）；ETag 是内容哈希，页面改了自然换新键。 */
const zlib = require('zlib');
const BR_CACHE = new Map(), BR_CACHE_MAX = 32, BR_QUEUE_MAX = 8;
const BR_QUEUE = [];
let BR_BUSY = false;
const brOpts = n => ({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: n } });
function brNext() {
  if (BR_BUSY || !BR_QUEUE.length) return;
  BR_BUSY = true;
  const { key, buf } = BR_QUEUE.shift();
  zlib.brotliCompress(buf, brOpts(buf.length), (err, out) => {
    BR_BUSY = false;
    if (!err && out.length < buf.length) {
      BR_CACHE.set(key, out);
      while (BR_CACHE.size > BR_CACHE_MAX) BR_CACHE.delete(BR_CACHE.keys().next().value);
    }
    brNext();
  });
}
function brQueue(key, buf) {
  if (BR_CACHE.has(key) || BR_QUEUE.some(j => j.key === key) || BR_QUEUE.length >= BR_QUEUE_MAX) return;
  BR_QUEUE.push({ key, buf });
  brNext();
}
/* Accept-Encoding 里有 br 且 q 不为 0 */
const acceptsBr = req => String(req.headers['accept-encoding'] || '').split(',').some(p => {
  const [name, ...ps] = p.trim().toLowerCase().split(';');
  if (name.trim() !== 'br') return false;
  const q = ps.map(x => x.trim()).find(x => x.startsWith('q='));
  return !q || parseFloat(q.slice(2)) > 0;
});
/* 浏览器回源校验时带的 ETag 可能被加了压缩后缀（Caddy 的 -gzip / -zstd，本程序的 -br），比较前去掉 */
const etagBase = v => String(v || '').replace(/-(gzip|zstd|br)"$/, '"');

/* 单条内容页（/law/…、/qa/…、/incidents/…）的 Brotli（2026-11-06，扫码打开慢）：几百种页面，最高级别压一次 3 秒太贵；
   5 级当场压约 80ms，664KB 的页面 237KB（gzip）→ 206KB，按 ETag 缓存最近 ITEM_BR_MAX 份（约 200KB 一份） */
const ITEM_BR = new Map(), ITEM_BR_MAX = 120;
const brFastOpts = n => ({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: n } });
/* 页面按设备给手机版或电脑版时（mobile.MODE 不是 off），页面响应的 Vary 加上 User-Agent、Cookie（res.aissVary，servePage / serveMobile 设） */
const varyOf = (res, v) => (res.aissVary ? v + ', ' + res.aissVary : v);
const sendBr = (req, res, type, etag, br) => {
  res.writeHead(200, Object.assign({ 'Content-Type': type, 'Content-Encoding': 'br', 'Content-Length': br.length, Vary: varyOf(res, 'Accept-Encoding'), ETag: etag.slice(0, -1) + '-br"', 'Cache-Control': 'no-cache' }, SEC_HEADERS));
  res.end(req.method === 'HEAD' ? undefined : br);
};
/* 生成内容（注入配置的页面、去掉隐藏榜单的周报）：按 ETag 回源校验。opts.br：true = 页签页面（最高级别排队压、缓存）；'item' = 单条内容页（5 级当场压） */
function sendGenerated(req, res, body, type, tag, opts) {
  const etag = '"' + require('crypto').createHash('sha1').update(tag).update(body).digest('hex').slice(0, 20) + '"';
  const useBr = !!(opts && opts.br) && acceptsBr(req);
  if (etagBase(req.headers['if-none-match']) === etag) { res.writeHead(304, Object.assign({ ETag: etag, 'Cache-Control': 'no-cache' }, useBr ? { Vary: varyOf(res, 'Accept-Encoding') } : {}, SEC_HEADERS)); return res.end(); }
  const buf = Buffer.from(body, 'utf8');
  if (useBr && opts.br === 'item') {
    const hit = ITEM_BR.get(etag);
    if (hit) { ITEM_BR.delete(etag); ITEM_BR.set(etag, hit); return sendBr(req, res, type, etag, hit); }
    return zlib.brotliCompress(buf, brFastOpts(buf.length), (err, out) => {
      if (err || out.length >= buf.length) {
        res.writeHead(200, Object.assign({ 'Content-Type': type, 'Content-Length': buf.length, ETag: etag, 'Cache-Control': 'no-cache' }, SEC_HEADERS));
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }
      ITEM_BR.set(etag, out);
      while (ITEM_BR.size > ITEM_BR_MAX) ITEM_BR.delete(ITEM_BR.keys().next().value);
      sendBr(req, res, type, etag, out);
    });
  }
  if (useBr) {
    const br = BR_CACHE.get(etag);
    if (br) {
      BR_CACHE.delete(etag); BR_CACHE.set(etag, br);   // 最近使用的排到后面
      res.writeHead(200, Object.assign({ 'Content-Type': type, 'Content-Encoding': 'br', 'Content-Length': br.length, Vary: varyOf(res, 'Accept-Encoding'), ETag: etag.slice(0, -1) + '-br"', 'Cache-Control': 'no-cache' }, SEC_HEADERS));
      return res.end(req.method === 'HEAD' ? undefined : br);
    }
    brQueue(etag, buf);
  }
  res.writeHead(200, Object.assign({ 'Content-Type': type, 'Content-Length': buf.length, ETag: etag, 'Cache-Control': 'no-cache' }, SEC_HEADERS));
  res.end(req.method === 'HEAD' ? undefined : buf);
}
/* 页面：在第一个 <script> 前注入站点配置（隐藏的页签、公网模式；routes = 支持页签路径，页面据此用 /tab 而不是 #tab；titles = 各页签标题），
   并把 <title> 换成该页签（或单条内容）自己的标题、摘要与分享卡片（_dev/collector/seo.js）。
   页面按 <title> 与 <body> 切成三段缓存，每次请求只拼接，不按页签各存一份整页 */
const minify = require('./_dev/collector/minify');   // 程序与样式的压缩版（2026-12-26 PF1226）
let PAGE_CACHE = { at: 0, n: 0, head: '', mid: '', tail: '' };
let PAGE_GLOBE = false;   // 页面电脑版用 3D 地球（pageCache 时从页面读 M_GLOBE），这时首页不预加载平面地图数据
const TITLE_TAG = '<title>AISecSight · AI安全洞察</title>';
/* 页面版本：页面文件内容的短哈希（文件改了才重算）。注入页面配置，并由 /api/status 返回，两者不同说明部署了新版本 */
let PAGE_VER = { at: 0, v: '' };
function pageVer() {
  try {
    const st = fs.statSync(PAGE_FILE);
    if (st.mtimeMs !== PAGE_VER.at) PAGE_VER = { at: st.mtimeMs, v: require('crypto').createHash('sha1').update(fs.readFileSync(PAGE_FILE)).digest('hex').slice(0, 12) };
  } catch (e) { /* 沿用上次结果 */ }
  return PAGE_VER.v;
}
function lawCount() { try { return api.activeLawCount(api.loadLaws(PAGE_FILE).laws); } catch (e) { return 0; } }   // 只数现行的，与页面正文「83 部法规与标准」一致（已失效或搁置的默认不显示）

/* 页面拆分（页面数据分份、程序代码、内嵌图片）的规则与函数在 _dev/collector/pagesplit.js */
const firstFrame = require('./_dev/collector/firstframe'), firstContent = require('./_dev/collector/firstcontent');
const { PD_PARTS, PD_TAB, PD_ITEM, PD_ALIAS, splitPageData, splitPageApp, splitPageImgs, appStale } = require('./_dev/collector/pagesplit');
let PAGE_DATA = { ver: '', body: null, parts: {} };
let PAGE_APP = { ver: '', body: null };
let PAGE_IMGS = new Map();
function servePageImg(req, res, name) {
  let st; try { st = fs.statSync(PAGE_FILE); } catch (e) { return send(res, 404, 'Not Found'); }
  pageCache(st);
  const im = PAGE_IMGS.get(name);
  if (!im) return send(res, 404, 'Not Found');
  const etag = '"pi-' + name + '"', hv = Object.assign({ ETag: etag, 'Cache-Control': 'public, max-age=31536000, immutable' }, SEC_HEADERS);
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, hv); return res.end(); }
  res.writeHead(200, Object.assign({}, hv, { 'Content-Type': im.type, 'Content-Length': im.buf.length }));
  res.end(req.method === 'HEAD' ? undefined : im.buf);
}
/* 榜单页：<head> 里先把榜单数据请求发出去（与页面、页面数据同时下载），页面脚本的 getData 直接用这个请求（2026-11-06，扫码打开慢：
   原来要等页面与 page-data.js 都下完、脚本跑起来才请求，三段排队） */
/* 首页（2026-11-15 首次打开提速）：第一屏的「今日看点」、复核提示、法规动态与「接下来」日期条的数据同样提前请求。键 = 页面 getData 的参数 */
/* law-news.json（约 50KB，法规卡片的「有动态」标记）第一屏用不到，不提前请求，免得和程序代码抢带宽；页面脚本起来后照常请求 */
const HOME_PRE = ['data/daily.json', 'data/law-review.json', '/calendar.json'];
/* 首页（home，2026-12-25 P31225）内容由服务器直出，只预取接管交互要的 /pg/home.json；法规与标准库（/laws）照旧 */
const PRE_DATA = { recboard: ['data/capability-board.json'], board: ['data/model-board.json'], capboard: ['data/capability-board.json'], offboard: ['data/capability-board.json'], agentboard: ['data/agent-board.json'],
  home: ['/pg/home.json'], list: HOME_PRE, top10: HOME_PRE,
  /* 安全动态、白皮书、海外观点（2026-12-26 PF1226）：列表数据与程序同时下载，不等程序跑起来才请求 */
  safety: ['data/model-safety-data.json', 'data/ai-news-data.json', 'data/daily.json', 'data/arch-week.json', 'data/safety-thumbs.json'], wp: ['data/white-paper-data.json'], experts: ['data/experts-data.json'],
  mine: ['/pg/mine.json'], attacks: ['/pg/attacks.json'], oversea: ['/pg/oversea.json'], weekly: ['data/digest/index.json'], calendar: ['/calendar.json'], penalty: ['data/penalties.json'] };
const PRE_EN = { '/calendar.json': '/calendar.json?lang=en', 'data/penalties.json': '/pg/penalty.json' };   // 英文页用的是这两份（EN0103）
const preData = (tab, en) => {
  let fs_ = PRE_DATA[tab || 'home']; if (fs_ && en) fs_ = fs_.map(f => PRE_EN[f] || f);
  return fs_ ? '<script>window.AISS_PRE={' + fs_.map(f => JSON.stringify(f) + ':fetch(' + JSON.stringify(f.startsWith('/') ? f : '/' + f) + ',{cache:"no-cache"})').join(',') + '};</script>\n' : '';
};
/* 预加载：程序代码（各页都要）+ 进入的页面要的那几份数据。首页的地图数据只在电脑宽度预加载（手机上地图默认收起，展开时再取） */
function preLinks(tab, item) {
  const v = encodeURIComponent(PAGE_DATA.ver || PAGE_APP.ver);
  let s = PAGE_APP.body ? '<link rel="preload" href="/page-app.js?v=' + v + '" as="script">\n' : '';
  if (!PAGE_DATA.body) return s;
  const t = PD_ALIAS[tab] || tab || 'home';
  const need = item ? (item.kind === 'weekly' ? PD_TAB.weekly : PD_ITEM[item.kind] || Object.keys(PD_PARTS)) : (PD_TAB[t] || Object.keys(PD_PARTS));
  need.forEach(p => { s += '<link rel="preload" href="/page-data-' + p + '.js?v=' + v + '" as="script">\n'; });
  if (!item && (t === 'list' || t === 'top10') && !PAGE_GLOBE) s += '<link rel="preload" href="/page-data-map.js?v=' + v + '" as="script" media="(min-width:901px)">\n';   // 电脑用 3D 地球（页面 M_GLOBE = true）时不要平面地图数据
  return s;
}
/* 页面缓存：页面文件改了才重建（注入配置、拆出数据、按 <title> 与 <body> 切三段） */
function pageCache(st) {
  if (st.mtimeMs === PAGE_CACHE.at) return PAGE_CACHE;
  const n = lawCount(), ver = pageVer();
  let html = fs.readFileSync(PAGE_FILE, 'utf8');
  PAGE_GLOBE = /\bconst M_GLOBE = true\b/.test(html);
  const sp = splitPageData(html, log);
  if (sp) {
    html = sp.html;
    const head = '/* AISecSight 页面数据 ' + ver + '（由 server.js 从页面拆出） */\n', parts = {};
    for (const [p, code] of Object.entries(sp.parts)) parts[p] = Buffer.from(head + code, 'utf8');
    PAGE_DATA = { ver, body: Buffer.from(head + sp.bundle, 'utf8'), parts };
  } else PAGE_DATA = { ver: '', body: null, parts: {} };
  const ap = SPLIT_APP ? splitPageApp(html, log) : null;
  PAGE_APP = ap ? { ver, body: Buffer.from('/* AISecSight 页面程序 ' + ver + '（由 server.js 从页面拆出） */\n' + minify.of(ap.code), 'utf8') } : { ver: '', body: null };
  FC = { src: ap && sp ? { code: ap.code, parts: sp.parts, tabs: [...ap.before.matchAll(/<div class="tab(?: [^"]*)?" data-tab="([a-z0-9]+)"/g)].map(m => m[1]).filter(t => !HIDE_TABS.includes(t)) } : null, lib: null, c: new Map() };
  const cfg = '<script>window.AISS_CFG=' + JSON.stringify(Object.assign({ public: PUBLIC_MODE, hideTabs: HIDE_TABS, routes: true, titles: seo.titles(n, HIDE_TABS), titlesEn: seo.titlesEn(n, HIDE_TABS), lawTitle: seo.LAW_TITLE, ver, lazyData: !!sp, github: GITHUB_URL || undefined, pdf: weeklyPdf.ready() || undefined },
    sp ? { pre: PRE_DATA, pdParts: Object.keys(PD_PARTS), pdTab: PD_TAB, pdItem: PD_ITEM, qaN: sp.qaN || undefined } : {})) + ';</script>\n';
  if (ap) html = minify.ofHtml(ap.before) + cfg + '<script src="/page-app.js?v=' + encodeURIComponent(ver) + '"></script>' + ap.after;   // 位置与原来的内嵌脚本相同，执行顺序不变
  else { const i = html.indexOf('<script>'); if (i >= 0) html = html.slice(0, i) + cfg + html.slice(i); }
  const pim = splitPageImgs(html);
  html = pim.html; PAGE_IMGS = pim.imgs;
  /* 页面里的相对地址（data/、rss/、api/）一律按站点根解析：单条内容页（/law/x）不再请求 /law/data/… 这类重复地址（浏览器和爬虫会各缓存、各抓一份）。
     只在经 server.js 访问时加；直接打开本地文件（file://）不受影响。
     预加载（程序代码、页面数据）按页签与单条内容在 servePage 里加（preLinks），原来所有页面都预加载整份 /page-data.js */
  html = html.replace(/<head[^>]*>/i, h => h + '\n<base href="/">');
  const t = html.indexOf(TITLE_TAG), bm = /<body[^>]*>/.exec(html);
  PAGE_CACHE = t < 0 || !bm || bm.index < t ? { at: st.mtimeMs, n, head: html, mid: null, tail: '' }
    : { at: st.mtimeMs, n, head: html.slice(0, t), mid: html.slice(t + TITLE_TAG.length, bm.index + bm[0].length), tail: html.slice(bm.index + bm[0].length) };
  return PAGE_CACHE;
}
/* /page-data.js：带版本号（?v=页面版本）的请求长期缓存；版本对不上（部署前后交错）时不缓存。支持 Brotli（同页面的缓存与排队） */
/* 2026-11-15 起同样处理：/page-data-<份>.js（part）与 /page-app.js（part = 'app'）。
   程序代码版本对不上时不只是不缓存：前面加一段「重新载入一次」（appStale），旧页面标记不会配上新程序 */
function servePageData(req, res, part) {
  let st; try { st = fs.statSync(PAGE_FILE); } catch (e) { return send(res, 404, 'Not Found'); }
  pageCache(st);
  const app = part === 'app', D = app ? PAGE_APP : PAGE_DATA;
  const v = new URL(req.url || '/', 'http://x').searchParams.get('v'), fresh = v === D.ver;
  let body = app ? D.body : part ? D.parts && D.parts[part] : D.body;
  if (!body) return send(res, 404, 'Not Found');
  if (app && !fresh) body = Buffer.concat([Buffer.from(appStale(D.ver), 'utf8'), body]);
  const etag = '"' + (app ? 'pa' : part ? 'pd' + part : 'pd') + '-' + D.ver + (app && !fresh ? '-s' : '') + '"';
  const cc = fresh ? 'public, max-age=31536000, immutable' : 'no-cache';
  const type = 'application/javascript; charset=utf-8', useBr = acceptsBr(req);
  const hv = Object.assign({ ETag: etag, 'Cache-Control': cc }, useBr ? { Vary: 'Accept-Encoding' } : {}, SEC_HEADERS);
  if (etagBase(req.headers['if-none-match']) === etag) { res.writeHead(304, hv); return res.end(); }
  if (useBr) {
    const br = BR_CACHE.get(etag);
    if (br) {
      res.writeHead(200, Object.assign({}, hv, { 'Content-Type': type, 'Content-Encoding': 'br', 'Content-Length': br.length, ETag: etag.slice(0, -1) + '-br"' }));
      return res.end(req.method === 'HEAD' ? undefined : br);
    }
    brQueue(etag, body);
  }
  res.writeHead(200, Object.assign({}, hv, { 'Content-Type': type, 'Content-Length': body.length }));
  res.end(req.method === 'HEAD' ? undefined : body);
}
/* /qa 的题目列表（noscript，给爬虫）：随题库更新 */
let QA_NS = { key: '', html: '' };
function qaNoscript() { const I = items(); if (QA_NS.key !== I.key) QA_NS = { key: I.key, html: seo.qaListNoscript(I.qa) }; return QA_NS.html; }
/* 其余页签的 <noscript>（2026-12-07，见 collector/tabnoscript.js）：数据随页面与问答更新，另外最多 5 分钟重算一次（安全动态、日历、每周要点会变）。
   生成出错时这一页就不带，页面照常给 */
let TAB_NS = { key: '', at: 0, D: null, html: new Map() };
function tabNsData() {
  const L = api.loadLaws(PAGE_FILE), I = items(), rd = f => store.readJSON(path.join(ROOT, 'data', f), null), laws = L.laws || [];
  const D = { today: calendar.bjDay(Date.now()), laws, lawIds: new Set(laws.map(l => l.id)), top10: L.top10 || [], rels: L.rels || [],
    lawEn: api.lawsEnAt(rd('laws-en.json')), pen: (penalties() || {}).laws || [], inc: [...I.incidents.values()].map(v => ({ id: v._id, d: v.d, t: v.t })), incEn: enDate.incEn(rd('incidents-en.json')),
    weekly: weeklyIssues(), experts: HIDE_TABS.includes('experts') ? {} : ((rd('experts-data.json') || {}).people || {}), wp: (rd('white-paper-data.json') || {}).items || [], cal: [], safety: [] };
  if (!HIDE_TABS.includes('timeline')) { try { D.cal = calData().events || []; D.calEn = calEn(calData()).events || []; } catch (e) { D.cal = D.cal || []; } }
  if (!HIDE_TABS.includes('safety')) {   // 安全动态：同手机版 / 电脑版的列表（含并入的治理动态，同样的门槛），取原文标题给英文版
    const S = rd('model-safety-data.json'), N = rd('ai-news-data.json'), raw = new Map();
    for (const i of ((S && S.items) || []).concat((N && N.items) || [])) if (i && i.url && !raw.has(i.url)) raw.set(i.url, i);
    let cards = [];
    try { cards = mobile ? mobile.safetyModel({ L, I, hideTabs: HIDE_TABS, sp: new URLSearchParams(), safety: S, news: N, daily: rd('daily.json'), item: '' }).items : []; } catch (e) { cards = []; }
    if (!cards.length) cards = ((S && S.items) || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map(i => ({ url: i.url, t: i.titleZh || i.title, src: (i.source && i.source.name) || i.source, date: i.date }));
    D.safety = cards.map(c => ({ url: c.url, t: c.t, title: (raw.get(c.url) || {}).title || '', src: c.src, date: c.date }));
  }
  return D;
}
/* 页签描述里的数字（2026-12-07 搜索检查，占位的口径见 seo.js META 的说明）：与页面上显示的同一算法；隐藏的页签不数（缺数时 seo.fill 整段不出）；
   条目（法规、问答、大事记）变了或过 5 分钟重算，榜单、白皮书这些每天更新的数据最多晚 5 分钟 */
let SITE_CNT = { key: '', at: 0, v: null };
function siteCounts() {
  const I = items();
  if (SITE_CNT.v && SITE_CNT.key === I.key && Date.now() - SITE_CNT.at < 5 * 60e3) return SITE_CNT.v;
  const rd = f => store.readJSON(path.join(ROOT, 'data', f), null), hid = t => HIDE_TABS.includes(t), len = a => (Array.isArray(a) ? a.length : 0);
  const qa = [...I.qa.values()];
  const v = { n: lawCount(), qa: qa.length, qaLaws: new Set(qa.map(x => x.law)).size, inc: I.incidents.size, wk: weeklyIssues().length };   // 问答页「N 道题 · 覆盖 M 部」同样按 law 去重
  try { const w = !hid('wp') && rd('white-paper-data.json'); v.wp = len(w && w.items); } catch (e) { /* 不写 */ }
  try { const p = !hid('penalty') && penalties(); if (p) { v.pen = (p.laws || []).filter(l => l.binding !== false && !l.proposed).length; v.penRev = p.reviewed || ''; } } catch (e) { /* 不写 */ }   // 同处罚页「N 部现行法规 · 核对至」
  try { const b = !hid('board') && rd('model-board.json'); if (b && b.stats) Object.assign(v, { bdSrc: b.stats.sources, bdOrg: b.stats.operators, bdModels: b.stats.models }); } catch (e) { /* 不写 */ }
  try { const c = rd('capability-board.json'), bd = (c && c.boards) || {}; if (!hid('capboard')) v.capN = len(bd.defense && bd.defense.entries); if (!hid('offboard')) v.offN = len(bd.offense && bd.offense.entries); if (!hid('recboard')) v.recN = len(bd.recommend && bd.recommend.entries); } catch (e) { /* 不写 */ }   // 同榜单「N 个模型入榜」
  try { const a = !hid('agentboard') && rd('agent-board.json'); if (a && a.stats) v.agN = a.stats.agents; } catch (e) { /* 不写 */ }
  SITE_CNT = { key: I.key, at: Date.now(), v };
  return v;
}
function tabNoscript(tab, en) {
  if (tab === 'qa') return en ? '' : '\n' + qaNoscript();   // 问答沿用原来那份
  if (tab === 'attacks') { try { return '\n<noscript>' + pgHtml('attacks', en).replace(/<(\/?)h1\b/g, '<$1h2') + '</noscript>'; } catch (e) { return ''; } }   // 攻击手法地图：整块内容（2026-12-24）
  if (tab === 'oversea') { try { return '\n<noscript>' + pgHtml('oversea').replace(/<(\/?)h1\b/g, '<$1h2').replace(/ hidden>/g, '>') + '</noscript>'; } catch (e) { return ''; } }   // 出海合规：整块内容，两个视图和依据都展开（2026-12-26）
  if (tab === 'penalty' && en) { try { return '\n<noscript>' + pgHtml('penalty', true).replace(/ hidden>/g, '>') + '</noscript>'; } catch (e) { return ''; } }   // 英文处罚页（EN0103）
  if (tab === 'mine') { const m = (en ? seo.META_EN : seo.META).mine; return m ? '\n<noscript><h2>' + m[0] + '</h2><p>' + m[1] + '</p></noscript>' : ''; }   // 和我有关：结果在读者浏览器里算，这里只有说明
  if (tab === 'guide') { const m = (en ? seo.META_EN : seo.META).guide; return m ? '\n' + guide.noscript({ name: m[0], desc: m[1] }, en) : ''; }   // 法规向导：说明 + 三个示例链接（结果随选项变，不直出清单）
  try {
    const I = items();
    if (TAB_NS.key !== I.key || Date.now() - TAB_NS.at > 5 * 60e3) TAB_NS = { key: I.key, at: Date.now(), D: tabNsData(), html: new Map() };
    const k = tab + '|' + (en ? 'en' : 'zh');
    if (!TAB_NS.html.has(k)) {
      const cnt = siteCounts(), m = en ? seo.META_EN[tab] : seo.META[tab], fill = x => seo.fill(x || '', cnt);
      TAB_NS.html.set(k, m ? tabNs.build(tab, TAB_NS.D, en ? 'en' : 'zh', { name: fill(m[0]), desc: fill(m[1]) }) : '');
    }
    const h = TAB_NS.html.get(k);
    return h ? '\n' + h : '';
  } catch (e) { log('页签 noscript 生成失败（' + tab + '）：' + e.message); return ''; }
}
/* 页签页直出的 <body>：按网址把那一页的标题换成 h1（seo.oneH1），每个页签算一次、随页面文件更新 */
const H1_TAIL = new Map();
function oneH1Tail(P, tab) {
  const k = P.at + '|' + (tab || 'home');
  if (!H1_TAIL.has(k)) { if (H1_TAIL.size > 64) H1_TAIL.clear(); H1_TAIL.set(k, seo.oneH1(P.tail, tab || 'home')); }
  return H1_TAIL.get(k);
}
/* 电脑版第一屏的内容（2026-12-30 FF1230，见 firstcontent.js）：标题栏各页都写；安全动态的便当格、合规问答的三栏也写好，不等程序跑完才有字。
   页面文件换了重新取函数，数据换了重新算；最多记 60 秒（「今天新发生」跨天、上升标记会随时间变） */
let FC = { src: null, lib: null, c: new Map() };
function firstLib() { if (FC.src) { const s = FC.src; FC.src = null; try { FC.lib = firstContent.create(s.code, s.parts, log, { tabs: s.tabs, hide: HIDE_TABS }); } catch (e) { log('首屏内容暂不直出：' + e.message); } } return FC.lib; }
/* 只留现在还给看的图 */
const okThumbs = j => ({ items: Object.fromEntries(Object.entries((j && j.items) || {}).filter(([, v]) => { const n = String((v && v.src) || '').split('/').pop(); return n && require('./_dev/collector/thumbs').fileAllowed(n) && fs.existsSync(path.join(ROOT, 'data', 'thumbs', n)); })) });
/* 英文新闻页右栏的近期法规日期（EN0102），和首页日期带同一份 */
const upLaws = () => { try { return mobile ? pgData('home').laws : null; } catch (e) { return null; } };
function firstFill(tail, tab, en, plain, slug) {
  const lib = firstLib(); if (!lib || tab === 'home') return { tail, ok: false };
  const memo = (k, key, f) => { const h = FC.c.get(k); if (h && h.key === key) return h.v; const v = f(); FC.c.set(k, { key, v }); return v; };
  const T = memo('t|' + tab + '|' + en, '', () => lib.title(tab, en)); if (!T) return { tail, ok: false };
  const r = { title: Object.assign({}, T, { crumb: en || !!slug, name: T.name || (new RegExp('data-tab="' + tab + '"[^>]* title="([^"]+)"').exec(tail) || [])[1] || '' }) };
  if (plain && tab === 'safety') {
    const fl = ['model-safety-data.json', 'ai-news-data.json', 'daily.json', 'safety-thumbs.json'], rd = f => store.readJSON(path.join(ROOT, 'data', f), null);
    r.safety = memo('safety|' + en, fl.concat('model-safety-archive.json', 'ai-news-archive.json').map(f => statMs('data/' + f)).join('|') + '|' + Math.floor(Date.now() / 6e4), () =>
      lib.safety({ safety: rd(fl[0]), news: rd(fl[1]), daily: rd(fl[2]), thumbs: okThumbs(rd(fl[3])), week: JSON.parse(slimBody('arch-week') || 'null'), up: en ? upLaws() : null }, en));
  }
  if (plain && tab === 'list') r.chg = lawChg(en);
  if (plain && tab === 'qa' && !en) r.qa = memo('qa|' + (slug || ''), '', () => lib.qa(slug));
  return Object.assign(firstContent.into(tail, tab, r), { img: r.safety && r.safety.img });
}
/* 法规库的「最近变化」日期轴（2027-01-01 LC0101），电脑版、手机版同一份；每次现算，跨过零点就变 */
function lawChg(en) {
  const lib = firstLib(), rd = f => mobile.jsonCached(path.join(ROOT, 'data', f)); if (!lib || !mobile) return null;
  let cal = null; if (!HIDE_TABS.includes('timeline')) try { cal = en ? calEn(calData()) : calData(); } catch (e) { /* 没有日历就只写最近变化 */ }
  return lib.lawChg({ now: Date.now(), lr: rd('law-review.json'), cal, lawsEn: en ? (api.lawsEnAt(rd('laws-en.json')) || {}).items || {} : {} }, en);
}
/* 法规、大事记的单条页也先写好（2027-01-01 IT0101）：原来要等 1 MB 左右的程序跑完才有标题。每次现算（几毫秒），状态、译文、图片都是当下的 */
/** 法规详情的英文罚则：{ laws: [...] }；没有就是 null（EN0103） */
const penEnOf = () => { try { return HIDE_TABS.includes('penalty') ? null : pgData('penalty'); } catch (e) { log('英文罚则没有取到：' + e.message); return null; } };
function itemFill(tail, item, en) {
  const lib = firstLib(); if (!lib || !/^(law|incidents)$/.test(item.kind)) return { tail, ok: false };
  const law = item.kind === 'law', id = law ? item.it.id : item.it._id, rd = f => mobile.jsonCached(path.join(ROOT, 'data', f));
  return firstContent.intoItem(tail, lib.item(item.kind, id, en, { now: Date.now(), pen: law ? (en ? penEnOf() : penalties()) : null, lawsEn: en && law ? (api.lawsEnAt(rd('laws-en.json')) || {}).items || {} : {}, incEn: en ? incEnItems() : {},
    thumb: law ? null : ((rd('incident-thumbs.json') || {}).items || {})[id], chain: law ? '' : incChain(id)[en ? 'en' : 'zh'] }));
}
/* 内容已经写好的单条页：先让浏览器把内容画出来，再跑程序（IT0101）。程序放在 <body> 末尾时会抢在第一帧前面执行，标题早就到了也要等它跑完才看得见。
   文件照旧提前下载（preLinks）；页面在后台标签里不画，300 毫秒后照跑 */
const lateApp = html => html.replace(/<script src="(\/page-app\.js\?v=[^"]+)"><\/script>/, (m, u) => '<script>(function(d,n){function go(){if(n++)return;var s=d.createElement("script");s.src="' + u + '";d.body.appendChild(s)}requestAnimationFrame(function(){setTimeout(go)});setTimeout(go,300)})(document,0)</script>');
/* 单条页 <head> 要的资料（seo.itemHead）：官方原文链接、互链索引、这一条的英文（2027-01-01 EN0101） */
function enCtx() { return { en: true, L: api.loadLaws(PAGE_FILE), lawsEn: api.lawsEnAt(mobile.jsonCached(path.join(ROOT, 'data', 'laws-en.json'))), incEn: enDate.incEn(mobile.jsonCached(path.join(ROOT, 'data', 'incidents-en.json'))) }; }
function itemEnOf(kind, it, c) { if (!mobile || kind === 'qa' || !it) return null; try { return mobile.itemEn(kind, it, c || enCtx()); } catch (e) { return null; } }
function headCtx(kind, it, en) {
  const I = items(), c = mobile && kind !== 'qa' ? enCtx() : null;
  return { sources: I.sources, index: I, en: !!en, E: c && itemEnOf(kind, it, c), enT: (k, o) => { const E = itemEnOf(k, o, c); return E && E.name; } };
}
const markVary = res => { if (mobile && mobile.MODE !== 'off') { res.aissVary = 'User-Agent, Cookie, Accept-Language'; res.setHeader('Vary', res.aissVary); } };   // 见 varyOf
const enHead = h => h.replace('<html lang="zh-CN"', '<html lang="en"');
/* 英文页 <head> 里的 RSS 地址换成英文那几份（EN0101；手机版见 mobile.rssLinks） */
const RSS_T = { safety: 'AI Security News', news: 'AI Governance News', 'law-review': 'Law Status Alerts', weekly: 'Weekly Brief', wp: 'AI Security Reports' };
const enRss = h => h.replace(/title="AISecSight · [^"]*" href="\/rss\/([a-z-]+)\.xml"/g, (m, k) => RSS_T[k] ? 'title="AISecSight · ' + RSS_T[k] + '" href="/rss/en/' + k + '.xml"' : m);
function servePage(req, res, tab, item) {
  markVary(res);
  fs.stat(PAGE_FILE, (err, st) => {
    if (err) return send(res, 404, 'Not Found');
    pageCache(st);
    const P0 = PAGE_CACHE, base = siteBase(req);
    const P = P0.mid == null ? P0 : Object.assign({}, P0, firstFrame.apply(P0.head, P0.mid, item ? (item.kind === 'weekly' ? 'weekly' : seo.ITEM_TAB[item.kind]) : tab));   // 第一帧就是这一页的框架（FF1230）
    let body = P.head;
    if (P.mid != null) {
      const pre = preLinks(tab, item);   // 放在 <title> 之前（样式表前面），尽早开始下载
      if (item && item.kind === 'weekly') { const en = /[?&]lang=en(?:&|$)/i.test(req.url || ''), h = seo.weeklyHead(item.it, base, item.no, id => { const l = items().law.get(id) || {}; return en ? l.en || l.name : l.name; }, en); body = (en ? enHead(P.head) : P.head) + pre + h.head + P.mid + '\n' + h.noscript + firstFrame.side(P.tail, 'weekly'); }
      else if (item) { const IT = firstFrame.side(P.tail, seo.ITEM_TAB[item.kind]), QS = (/^\/qa\/([A-Za-z0-9_.-]+)$/.exec(req.url || '') || [])[1], en = item.kind !== 'qa' && /[?&]lang=en(?:&|$)/i.test(req.url || ''), F = QS ? firstFill(IT, "qa", false, true, QS) : itemFill(IT, item, en);   // 单题页：题目与答案也先写好；法规、大事记见 itemFill
        const h = seo.itemHead(item.kind, item.it, base, headCtx(item.kind, item.it, en)), H0 = h.en ? enHead(P.head) : P.head; body = (F.ok ? H0.replace(' data-ff="', ' data-fft="' + (en ? 'en' : 'zh') + '" data-ff="') : H0) + pre + h.head + (item.kind === 'incidents' && !F.ok ? '<script>window.AISS_AC=' + JSON.stringify(incChain(item.it._id)).replace(/</g, '\\u003c') + '</script>' : '') + (F.ok && item.kind !== 'qa' ? P.mid.replace(/<body class="/, '<body class="item-mode ') : P.mid) + '\n' + h.noscript + (F.ok ? lateApp(F.tail) : F.tail); }
      else {
        /* ?lang=en 打开有英文版的页签（2026-11-27）：英文标题 / 描述 / canonical，<html lang="en">；中英互标 hreflang（seo.headTags）。
           首页 2026-12-25 起中英文是同一页（英文法规库搬到 /laws?lang=en） */
        const t = tab || 'home', en = /[?&]lang=en(?:&|$)/i.test(req.url || '') && seo.isEnTab(t);
        /* 网址带筛选（?tag= ?item= ?region= …）时内容因人而异，第一屏只写标题，其余照旧等程序 */
        const plain = [...new URL(req.url || '/', 'http://x').searchParams.keys()].every(k => k === 'lang' || /^utm_/.test(k));
        const F = t === 'home' ? { tail: pgHomeInto(P.tail, en) } : firstFill(firstFrame.side(oneH1Tail(P, t), t, en), t, en, plain);
        const head = F.ok ? P.head.replace(' data-ff="', ' data-fft="' + (en ? 'en' : 'zh') + '" data-ff="') : P.head;
        body = (en ? enHead(head) : head) + (F.img ? '<link rel="preload" as="image" href="' + F.img + '" fetchpriority="high">\n' : '') + pre + preData(t, en) + seo.headTags(t, base, siteCounts(), en ? 'en' : 'zh') + P.mid + tabNoscript(t, en) + F.tail;   // <noscript> 紧跟 <body>（2026-12-07：页面 h1 在 35 万字节之后，只读前一段的爬虫也能看到）
      }   // 每页一个 h1（2026-11-20）
    }
    if (body.slice(0, 300).includes('<html lang="en"')) { const k = body.indexOf('</head>'); body = enRss(body.slice(0, k)) + body.slice(k); }
    body = deskPill(req, body);   // 手机打开电脑版页面时的「回到手机版」（只有手机版开着、且是那几种情况才加）
    /* 页签页面用 Brotli 最高级别（排队压、缓存）；单条内容页几百种，用 5 级当场压（约 80ms，比 gzip 小约两成，见 sendGenerated） */
    sendGenerated(req, res, body, MIME['.html'], 'page', { br: item ? 'item' : true });
  });
}
/* 合规日历（2026-11-13，见 _dev/collector/calendar.js）：页面（/calendar.json）与订阅（/calendar.ics）用同一份结果。
   state/calendar-seen.json 记下作为未来日期出现过的「日期|法规」（首次出现的日子），过期后只保留这些、标「已过」；30 天前的清掉。
   ?asof=YYYY-MM-DD 只能往后模拟某一天（验收「已过」用），这时不写 seen */
const CAL_SEEN_FILE = path.join(ROOT, 'state', 'calendar-seen.json');
let CAL_SEEN = null;
/** 英文的合规日历（EN0103）：同一份日期，名字和事项换成英文 */
function calEn(c) {
  const L = api.loadLaws(PAGE_FILE), by = items().law;
  return calendar.english(c, { detail: L.detail || {}, en: (api.lawsEnAt(mobile.jsonCached(path.join(ROOT, 'data', 'laws-en.json'))) || {}).items || {}, name: id => pages.lawNameEn(by.get(id)), tx: enDate.enDates });
}
function calData(asof) {
  const L = api.loadLaws(PAGE_FILE), real = calendar.bjDay(Date.now());
  const today = /^\d{4}-\d{2}-\d{2}$/.test(asof || '') && asof > real ? asof : real;
  if (!CAL_SEEN) { const o = store.readJSON(CAL_SEEN_FILE, null); CAL_SEEN = new Map(Object.entries((o && o.keys) || {})); }
  const c = calendar.build(L.laws || [], L.detail || {}, today, { seen: new Set(CAL_SEEN.keys()), realToday: real });
  if (today === real) {
    const old = new Date(Date.parse(real + 'T00:00:00Z') - 30 * 86400e3).toISOString().slice(0, 10);
    let changed = false;
    for (const k of c.futureKeys) if (!CAL_SEEN.has(k)) { CAL_SEEN.set(k, real); changed = true; }
    for (const k of [...CAL_SEEN.keys()]) if (k.slice(0, 10) < old) { CAL_SEEN.delete(k); changed = true; }
    if (changed) try { store.writeJSON(CAL_SEEN_FILE, { note: '合规日历：作为未来日期出现过的「日期|法规」与首次出现的日子（server.js 写，勿手改）', keys: Object.fromEntries(CAL_SEEN) }); } catch (e) { log('合规日历 seen 没有存下：' + e.message); }
  }
  delete c.futureKeys;
  return c;
}
/* 法规向导（2026-12-09，见 _dev/collector/guide.js）：电脑版页面取 /guide.json?r=&g=&s=&t=&lang= 自己画；手机版 /guide 服务器直出；同一份 compute。
   日期用合规日历同一份（calData；「法规演进」隐藏时不给日期），标签读 data/law-tags.json（跟部署包发布，服务器上不调用模型） */
function guideModel(sp, lang) {
  const L = api.loadLaws(PAGE_FILE), tags = guide.loadTags(ROOT);
  if (!tags) throw new Error('没有 data/law-tags.json');
  let cal = null;
  if (!HIDE_TABS.includes('timeline')) { try { cal = calData(); } catch (e) { cal = null; } }
  return guide.compute(guide.parse(sp, (tags.enum || {}).states), { laws: L.laws || [], detail: L.detail || {}, top10: L.top10 || [], tags,
    en: lang === 'en' ? api.lawsEnAt(guide.loadJSON(path.join(ROOT, 'data', 'laws-en.json'))) : null, cal, today: calendar.bjDay(Date.now()), lang });
}
/* 首页「夜空一体」、和我有关「时间泳道」、攻击手法地图「逐案对照」（2026-12-25 P31225）：数据由 _dev/collector/pages.js 整理，页面由 mobile/pg-<页>.js 的 render() 画；
   首页电脑版、手机版都由服务器直出，另两页手机版直出、电脑版切到时再取 /pg/<页>.json。人人一样，读者在「和我有关」选了什么只在浏览器里 */
const incEnItems = () => (enDate.incEn(mobile.jsonCached(path.join(ROOT, 'data', 'incidents-en.json'))) || {}).items || {};
const pgHidden = tab => tab !== 'home' && (tab === 'oversea' || tab === 'penalty' ? HIDE_TABS.includes(tab) : HIDE_TABS.includes(tab) || HIDE_TABS.includes(tab === 'attacks' ? 'incidents' : 'safety'));
/* 单起事件的攻击手法（大事记详情页，2026-12-29）：单条页随页面给，站内点开时取 /pg/chain/<编号>.json */
const incChain = id => { const ids = [...items().incidents.keys()]; return { id, zh: atlas.chain(id, false, ids), en: atlas.chain(id, true, ids) }; };
const statMs = f => { try { return fs.statSync(path.join(ROOT, f)).mtimeMs; } catch (e) { return 0; } };
const GRAPH_C = { key: '', v: null };
function graphFiles() {   // 图谱模块与静态图的网址（带内容版本号，长期缓存）
  const fl = ['graph/aisec-graph.min.js', 'graph/aisec-graph.css', 'graph/poster.webp', 'graph/poster-m.webp', 'graph/poster-s.webp'], key = fl.concat('mobile/pg-graph-en.js').map(statMs).join('|');
  if (GRAPH_C.key !== key) {
    const h = l => require('crypto').createHash('sha1').update(Buffer.concat(l.map(f => fs.readFileSync(path.join(ROOT, f))))).digest('hex').slice(0, 10), v = h(fl.slice(0, 2)), pv = h(fl.slice(2));
    Object.assign(GRAPH_C, { key, v: { js: '/' + fl[0] + '?v=' + v, css: '/' + fl[1] + '?v=' + v, data: '/data/graph.json', layout: '/data/graph-layout.json', en: mobile.fileUrl('pg-graph-en.js'), poster: fl.slice(2).map(f => '/' + f + '?v=' + pv) } });
  }
  return GRAPH_C.v;
}
const PG_C = {};
function pgData(tab) {
  const I = items(), day = calendar.bjDay(Date.now()), rd = f => store.readJSON(path.join(ROOT, 'data', f), null), list = f => { const j = rd(f); return Array.isArray(j) ? j : (j && j.items) || []; };
  const key = tab === 'penalty' ? [I.key, day, statMs('data/penalties.json'), statMs('data/penalties-en.json')].join('|') : tab === 'oversea' ? day + '|' + statMs('data/penalties.json') : [I.key, day, statMs('data/incidents-en.json')].concat(tab === 'attacks' ? [] : ['model-safety-data.json', 'model-safety-archive.json'].map(f => statMs('data/' + f)))
    .concat(tab === 'home' ? ['daily.json', 'laws-en.json', 'ai-news-data.json', 'ai-news-archive.json', 'capability-board.json'].map(f => statMs('data/' + f)).concat(Object.values(graphFiles().poster)) : []).join('|');
  if (PG_C[tab] && PG_C[tab].key === key) return PG_C[tab].v;
  let v;
  if (tab === 'penalty') v = pages.penalty(rd('penalties.json'), rd('penalties-en.json'), I.law);
  else if (tab === 'oversea') v = pages.oversea((rd('penalties.json') || {}).fx);
  else if (tab === 'attacks') v = pages.attacks([...I.incidents.values()], incEnItems());
  else if (tab === 'mine') v = Object.assign(pages.mine(JSON.parse(mineFeed())), { logos: mobile.fileUrl('mine-logos.svg') });
  else {
    const LD = api.loadLaws(PAGE_FILE), laws = LD.laws || [], daily = rd('daily.json'), safe = !HIDE_TABS.includes('safety');
    const S = rd('model-safety-data.json'), N = rd('ai-news-data.json'), SA = rd('model-safety-archive.json'), NA = rd('ai-news-archive.json');
    let cal = null; if (!HIDE_TABS.includes('timeline')) { try { cal = calData(); } catch (e) { cal = null; } }
    const c = { safety: S, news: N, sarch: SA, narch: NA, daily, I }, cards = safe ? mobile.weekCards(c) : [];
    v = pages.home({ daily, cards, rec: ((rd('capability-board.json') || {}).boards || {}).recommend || null, items: [S, SA, N, NA].map(j => (j && j.items) || []), cal, laws, detail: LD.detail, lawsEn: (api.lawsEnAt(rd('laws-en.json')) || {}).items, feed: safe ? JSON.parse(mineFeed()) : null, incidents: [...I.incidents.values()], hide: HIDE_TABS, poster: graphFiles().poster, mark: v => { try { return mobile.vendorMark(mobile.boardText(PAGE_FILE), v); } catch (e) { return null; } } });
  }
  PG_C[tab] = { key, v };
  return v;
}
/** 三页的内容：html（中文或英文）；数据取不到时抛错，由调用方决定怎么办 */
const pgHtml = (tab, en) => mobile.pg(tab).render(pgData(tab), en ? 'en' : 'zh');
const pgPack = tab => Object.assign({ css: mobile.fileUrl('pg-' + tab + '.css'), js: mobile.fileUrl('pg-' + tab + '.js') }, tab === 'home' ? { graph: graphFiles() } : {});
/* 电脑版首页：内容直接写进 #panel-home（中英文同一处），样式放进 <head> */
function pgHomeInto(body, en) {
  try {
    const h = pgHtml('home', en), v = pgData('home').v, slot = '<div class="hm" id="hmBox">';
    const i = body.indexOf(slot); if (i < 0) return body;
    return body.slice(0, i) + '<link rel="stylesheet" href="' + mobile.fileUrl('pg-home.css') + '" data-pg="home">' + slot.slice(0, -1) + ' data-v="' + v + (en ? 'en' : 'zh') + '">' + h + body.slice(i + slot.length);
  } catch (e) { log('首页内容没有直出：' + e.message); return body; }
}
let MINE_C = { key: '', body: '' };
function mineFeed() {
  const st = f => { try { return fs.statSync(path.join(ROOT, 'data', f)).mtimeMs; } catch (e) { return 0; } };
  const I = items(), key = [I.key, st('model-safety-data.json'), st('model-safety-archive.json'), calendar.bjDay(Date.now())].join('|');
  if (MINE_C.key !== key) {
    const list = f => { const j = store.readJSON(path.join(ROOT, 'data', f), null); return Array.isArray(j) ? j : (j && j.items) || []; };
    let cal = null; if (!HIDE_TABS.includes('timeline')) { try { cal = calData(); } catch (e) { cal = null; } }
    MINE_C = { key, body: JSON.stringify(mine.feed({ items: list('model-safety-data.json').concat(list('model-safety-archive.json')), incidents: [...I.incidents.values()], incEn: incEnItems(), lawEn: Object.fromEntries((api.loadLaws(PAGE_FILE).laws || []).map(l => [l.id, l.en])), cal })) };
  }
  return MINE_C.body;
}
function servePgJson(req, res, tab) {
  if (pgHidden(tab)) return send(res, 404, 'Not Found');
  let body; try { body = JSON.stringify(Object.assign(pgPack(tab), { data: pgData(tab) })); }
  catch (e) { log('/pg/' + tab + '.json 生成失败：' + e.message); return send(res, 503, '暂时取不到', null, { 'Cache-Control': 'no-store' }); }
  sendGenerated(req, res, body, MIME['.json'], 'pg-' + tab, { br: 'item' });
}
/* 安全动态页近 7 天统计、海外专家评论人数用的小数据（2026-12-26 PF1226，_dev/collector/slim.js）：源文件变了或过了 10 分钟才重算 */
const SLIM_C = {};
function slimBody(name) {
  const week = name === 'arch-week', fl = week ? ['data/model-safety-archive.json', 'data/ai-news-archive.json', 'data/model-safety-data.json', 'data/ai-news-data.json'] : ['data/experts-data.json'];
  const key = fl.map(statMs).join('|') + '|' + Math.floor(Date.now() / 6e5);
  if (!SLIM_C[name] || SLIM_C[name].key !== key) {
    const js = fl.map(f => store.readJSON(path.join(ROOT, f), null));
    if (!js[0]) return null;
    SLIM_C[name] = { key, body: JSON.stringify(week ? slim.archWeek(js[0], js[1], 0, [js[2], js[3]], mobile && mobile.govShown) : slim.expertsRef(js[0])) };
  }
  return SLIM_C[name].body;
}
function serveSlim(req, res, name) {
  const b = HIDE_TABS.includes(name === 'arch-week' ? 'safety' : 'experts') ? null : slimBody(name);
  if (!b) return send(res, 404, 'Not Found');
  sendGenerated(req, res, b, MIME['.json'], 'slim-' + name, { br: 'item' });
}
function serveGuideJson(req, res, sp) {
  if (HIDE_TABS.includes('guide')) return send(res, 404, 'Not Found');
  let m; try { m = guideModel(sp, sp.get('lang') === 'en' ? 'en' : 'zh'); } catch (e) { log('法规向导生成失败：' + e.message); return send(res, 503, '法规向导暂时生成不了', null, { 'Cache-Control': 'no-store' }); }
  sendGenerated(req, res, JSON.stringify(m), MIME['.json'], 'guide');
}
/* 免费导出（2027-01-02 RV0102 第二批，见 _dev/collector/export.js）：/export/{laws|penalties|incidents}.{xlsx|csv}，英文加 ?lang=en。数据没改、没过一天就用上次生成的 */
const EXPORTS = new Map();
function serveExport(req, res, kind, ext, en) {
  const X = require('./_dev/collector/export');
  if (!X.KINDS[kind] || HIDE_TABS.includes(X.KINDS[kind][2])) return send(res, 404, 'Not Found');
  const today = new Date(Date.now() + 288e5).toISOString().slice(0, 10), base = siteBase(req), id = [kind, ext, en ? 1 : 0].join('.');
  const ver = [today, base, statMs(PAGE_FILE)].concat(['penalties.json', 'penalties-en.json', 'laws-en.json', 'incidents-en.json'].map(f => statMs('data/' + f))).join('|');
  let r = EXPORTS.get(id);
  if (!r || r.ver !== ver) {
    const rd = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
    try { r = X.build(kind, ext, Object.assign({ L: api.loadLaws(PAGE_FILE), pen: rd('penalties.json'), base, today, en }, en ? { penEnRaw: rd('penalties-en.json'), lawsEn: api.lawsEnAt(rd('laws-en.json')), incEn: enDate.incEn(rd('incidents-en.json')) } : {})); }
    catch (e) { log('导出失败 ' + id + '：' + e.message); return send(res, 503, en ? 'The export is not available right now. Please try again later.' : '暂时导不出来，请稍后再试', null, { 'Cache-Control': 'no-store' }); }
    r.ver = ver; EXPORTS.set(id, r);
  }
  res.writeHead(200, Object.assign({ 'Content-Type': r.type, 'Content-Length': r.body.length, 'Content-Disposition': 'attachment; filename="aisecsight-' + kind + '-' + today + '.' + ext + '"; filename*=UTF-8\'\'' + encodeURIComponent(r.name), 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' }, SEC_HEADERS));
  res.end(req.method === 'HEAD' ? undefined : r.body);
}
function serveCalendar(req, res, urlPath) {
  if (HIDE_TABS.includes('timeline')) return send(res, 404, 'Not Found');
  const sp = new URL(req.url || '/', 'http://x').searchParams;
  let c; try { c = calData(sp.get('asof')); } catch (e) { log('合规日历生成失败：' + e.message); return send(res, 503, '合规日历暂时生成不了', null, { 'Cache-Control': 'no-store' }); }
  if (sp.get('lang') === 'en') c = calEn(c);
  if (urlPath === '/calendar.json') return sendGenerated(req, res, JSON.stringify(c), MIME['.json'], 'cal');
  const rg = sp.get('region');
  if (rg && !calendar.GROUP_NAME[rg]) return send(res, 400, 'region 只接受 cn、us、eu 等地区代码');
  const body = calendar.ics(c, siteBase(req), rg || '');
  sendGenerated(req, res, body, 'text/calendar; charset=utf-8', 'ics');
}
/* 单条内容不存在：返回 404 与一个小页面（不收录），链到所在页签与首页 */
const ITEM_KIND_NAME = { law: '法规', qa: '合规问答', incidents: 'AI 安全大事记', weekly: '期每周要点' };
/* 英文地址（?lang=en）给英文提示页（2026-12-26 EN1226c）；问答没有英文页，只留回首页的按钮 */
const ITEM_KIND_EN = { law: ['This law', 'All laws'], qa: ['This page', ''], incidents: ['This incident', 'All AI security incidents'], weekly: ['This weekly brief', 'Latest weekly brief'] };
function sendItemMissing(req, res, kind, tab) {
  const en = new URL(req.url || '/', 'http://x').searchParams.get('lang') === 'en', E = ITEM_KIND_EN[kind], home = en ? '/?lang=en' : '/';
  const href = seo.tabPath(tab) + (en ? '?lang=en' : ''), name = ITEM_KIND_NAME[kind], T = en ? 'Page not found' : '没有找到这一条';
  const btns = en ? (E[1] ? '<a href="' + href + '">' + E[1] + '</a><a class="s" href="' + home + '">Home</a>' : '<a href="' + home + '">Home</a>')
    : '<a href="' + href + '">查看全部' + name + '</a>' + (href === '/' ? '' : '<a class="s" href="/">回到首页</a>');
  const html = '<!doctype html><html lang="' + (en ? 'en' : 'zh-CN') + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>' + T + ' · AISecSight</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="shortcut icon" href="/favicon.ico">' +
    '<style>body{margin:0;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei UI","Microsoft YaHei","HarmonyOS Sans SC",sans-serif;background:#f3f7f4;color:#14201a;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}' +
    'main{background:#fff;border:1px solid #dcebe1;border-radius:14px;padding:28px 24px;max-width:420px;width:100%;text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#56655d;font-size:14px;line-height:1.7;margin:0 0 18px}' +
    'a{display:inline-block;margin:4px;padding:8px 16px;border-radius:999px;background:#1f8a4c;color:#fff;text-decoration:none;font-weight:600;font-size:14px}a.s{background:#e9f5ed;color:#1f8a4c}</style></head>' +
    '<body><main><h1>' + (en ? T : T + name) + '</h1><p>' + (en ? E[0] + ' may have been removed or renumbered, or the link may be wrong.' : '它可能已删除、改了编号，或链接打错了。') + '</p>' + btns + '</main></body></html>';
  res.writeHead(404, Object.assign({ 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' }, SEC_HEADERS));
  res.end(req.method === 'HEAD' ? undefined : html);
}
/* 单条内容（法规、合规问答、大事记）：页面或问答数据改了、或北京时间过了一天才重建索引；隐藏的页签不提供 */
let ITEMS = { key: '' };
function items() {
  const L = api.loadLaws(PAGE_FILE), qf = path.join(ROOT, 'data', 'qa-data.json');
  let qaAt = 0; try { qaAt = fs.statSync(qf).mtimeMs; } catch (e) { /* 没有问答数据 */ }
  const key = L.at + '|' + L.day + '|' + qaAt;   // 北京时间换了一天也重建：法规状态到生效日会变（2027-01-01：只看文件时间，手机版中文详情在生效日还写「已签署」）
  if (ITEMS.key === key) return ITEMS;
  let qa = []; try { qa = JSON.parse(fs.readFileSync(qf, 'utf8')).items || []; } catch (e) { /* 同上 */ }
  const inc = L.incidents || [], ids = seo.incidentIds(inc);
  ITEMS = { key, pageAt: L.at, qaAt, sources: L.sources || {},
    law: new Map((L.laws || []).map(l => [l.id, l])),
    qa: new Map(HIDE_TABS.includes('qa') ? [] : qa.map(q => [seo.qaSlug(q.id), q])),
    incidents: new Map(HIDE_TABS.includes('incidents') ? [] : inc.map((v, i) => [ids[i], Object.assign({ _id: ids[i] }, v)])) };
  return ITEMS;
}
/* 每周要点往期（data/digest/index.json，新的在前）：期号按从早到晚数第几期，与页面一致 */
function weeklyIssues() {
  if (HIDE_TABS.includes('weekly')) return [];
  const idx = store.readJSON(path.join(ROOT, 'data', 'digest', 'index.json'), null);
  const weeks = (idx && Array.isArray(idx.weeks) ? idx.weeks : []).filter(w => /^\d{4}-\d{2}-\d{2}$/.test(w.id));
  return weeks.map((w, i) => Object.assign({ no: weeks.length - i }, w));
}
/* 单条内容的网址清单（sitemap 与 IndexNow 共用）；sig 是该条的数据，IndexNow 据此判断内容有没有变。
   at（sitemap 的 lastmod）每条用自己的日期（2026-12-07）：服务器上由 lastmod.track 记下内容签名最近一次变化的时间；
   这里给的是第一次运行时的可信日期：法规的复核日期 reviewed、每周要点的生成时间；问答、大事记没有可信日期，给 null（不写 lastmod） */
const dayMs = s => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? Date.parse(s) : null);
function itemEntries() {
  const I = items();
  const list = [...I.law].map(([k, v]) => ({ path: '/law/' + k, at: dayMs(v.reviewed), sig: v }))
    .concat([...I.qa].map(([k, v]) => ({ path: '/qa/' + k, at: null, sig: v })), [...I.incidents].map(([k, v]) => ({ path: '/incidents/' + k, at: null, sig: v })),
      weeklyIssues().map(w => ({ path: '/weekly/' + w.id, at: Date.parse(w.generated) || null, sig: w.id + '|' + w.generated })));
  /* 英文版的单条页（2027-01-01 EN0101）：有对得上的英译才列；签名是英文内容 */
  const c = mobile ? enCtx() : null;
  if (c) list.slice().forEach(x => {
    const m = x.path.split('/'), E = m[1] === 'weekly' ? { e: x.sig } : m[1] === 'qa' ? null : itemEnOf(m[1], I[m[1]].get(m[2]), c);
    if (E) list.push({ path: x.path + '?lang=en', at: x.at, sig: ['en', E] });
  });   // 往期每周要点各有独立网址（2026-11-03 起）
  return lastmod.track(list, PUBLIC_MODE && PUBLIC_URL ? store.STATE_DIR : '');   // 本地预览、测试不记，只用可信日期
}
/* robots.txt 与 sitemap.xml：按站点根地址生成 */
function serveSeoFile(req, res, urlPath) {
  const base = siteBase(req);
  const body = urlPath === '/robots.txt' ? seo.robots(base) : seo.sitemap(base, ROOT, PAGE_FILE, HIDE_TABS, itemEntries());
  sendGenerated(req, res, body, urlPath === '/robots.txt' ? 'text/plain; charset=utf-8' : 'application/xml; charset=utf-8', 'seo');
}
/* 每周要点：去掉隐藏页签对应的榜单变化 */
function serveDigest(req, res, file) {
  fs.readFile(file, 'utf8', (err, txt) => {
    if (err) return send(res, 404, 'Not Found');
    let body = txt;
    try { const d = JSON.parse(txt); if (Array.isArray(d.boards)) d.boards = d.boards.filter(b => !HIDE_TABS.includes(b.tab)); body = JSON.stringify(d); } catch (e) { /* 原样返回 */ }
    sendGenerated(req, res, body, MIME['.json'], 'digest');
  });
}

function streamFile(req, res, file, st) {
  const headers = Object.assign({
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Last-Modified': st.mtime.toUTCString(),
    /* 一律回源校验：页面与数据改了浏览器马上能拿到新版。例外：3D 地球的文件（/globe/…?v=版本，2026-11-26）、安全洞察图谱的模块（/graph/…?v=版本，2026-12-12）、海外观点头像（/data/avatars/…?v=内容哈希，avatars.js 按图片内容算，2026-11-28）随版本号换网址，长期缓存。
       图谱数据 data/graph.json、graph-layout.json 每天会变，照旧回源校验 */
    'Cache-Control': /^\/(globe|graph|data\/avatars|data\/wp-pdf)\/[^?]+\?v=/.test(req.url || '') ? 'public, max-age=31536000, immutable' : 'no-cache',
  }, SEC_HEADERS);
  /* 白皮书 PDF 本站备份（2026-11-29）：浏览器里直接打开；不让搜索引擎收录（官方原文才是正本），地址带内容哈希可长期缓存 */
  if (/\/data\/wp-pdf\//.test(file.replace(/\\/g, '/'))) { headers['Content-Disposition'] = 'inline'; headers['X-Robots-Tag'] = 'noindex'; }
  const ims = req.headers['if-modified-since'];
  if (ims && Math.floor(st.mtimeMs / 1000) <= Math.floor(new Date(ims).getTime() / 1000)) {
    res.writeHead(304, headers);
    return res.end();
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

/* ---------- 手机版 ---------- */
let PEN_CACHE = { at: -1, v: null };
function penalties() {   // 法规详情的处罚条款（与电脑版同一份 data/penalties.json）
  const f = path.join(ROOT, 'data', 'penalties.json');
  try { const st = fs.statSync(f); if (st.mtimeMs !== PEN_CACHE.at) PEN_CACHE = { at: st.mtimeMs, v: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch (e) { PEN_CACHE = { at: -1, v: null }; }
  return PEN_CACHE.v;
}
const weekBoards = d => Object.assign({}, d, { boards: Array.isArray(d.boards) ? d.boards.filter(b => !HIDE_TABS.includes(b.tab)) : d.boards });   // 同 serveDigest：去掉隐藏页签的榜单变化
/* 每周要点的 PDF（PDF1229）：w = weeklyIssues() 的一项；返回 { d, o, file }，没有这一期或做不出时 file 为 null */
function weekPdf(w, en, base) {
  const d = w && store.readJSON(path.join(ROOT, 'data', 'digest', w.id + '.json'), null);
  if (!d) return Promise.resolve(null);
  const o = { no: w.no, en, base, law: items().law, bt: mobile.boardText(PAGE_FILE) }, v = weekBoards(d);
  return weeklyPdf.render(v, o).then(file => ({ d: v, o, file }));
}
function weekPdfWarm() {   // 最新一期先做好（中英文），读者点了就能下载；内容没变时只算一次哈希
  if (!weeklyPdf.ready()) return;
  try { const w = weeklyIssues()[0]; if (w) weekPdf(w, false, PUBLIC_URL).then(() => weekPdf(w, true, PUBLIC_URL)).catch(e => log('每周要点 PDF：' + e.message)); } catch (e) { log('每周要点 PDF：' + e.message); }
}
function latestWeek() {   // 最新一期每周要点（期号同页面）
  const w = weeklyIssues()[0], d = w && store.readJSON(path.join(ROOT, 'data', 'digest', w.id + '.json'), null);
  return d ? { no: w.no, from: d.from || w.from, to: d.to || w.to, d } : null;
}
function mobileCtx(req, kind) {
  const c = { L: api.loadLaws(PAGE_FILE), I: items(), base: siteBase(req), lawsN: lawCount(), cnt: siteCounts(), hideTabs: HIDE_TABS, github: GITHUB_URL, sp: new URL(req.url || '/', 'http://x').searchParams, path: String(req.url || '/').split(/[?#]/)[0] };   // cnt：页签描述里的数字（同电脑版）
  if (c.sp.get('lang') === 'en' && mobile.EN_KINDS.includes(kind)) {   // 英文手机版（2026-12-26 EN1226b）
    c.en = true; const rd = f => mobile.jsonCached(path.join(ROOT, 'data', f));
    c.lawsEn = api.lawsEnAt(rd('laws-en.json')); c.incEn = enDate.incEn(rd('incidents-en.json'));
  }
  if (kind === 'more') c.week = latestWeek();
  if (kind === 'today' || kind === 'mine' || kind === 'attacks' || kind === 'oversea' || kind === 'penalty') { const t = kind === 'today' ? 'home' : kind; c.pg = pgHtml(t, c.en); c.pgv = pgData(t).v; }   // 2026-12-25 P31225
  if (kind === 'laws') c.chg = (lawChg(c.en) || {}).m || null;   // 「最近变化」（LC0101）
  if (kind === 'law') c.pen = c.en ? penEnOf() : penalties();
  if (kind === 'incident') c.ict = mobile.jsonCached(path.join(ROOT, 'data', 'incident-thumbs.json'));   // 大事记详情的新闻小图（同电脑版 icThumb）
  /* 法规详情补的几块（2026-12-02 逐页对照）：下一个关键日期（合规日历）、近期重要进展（law-review.json）、相关动态（law-news.json）；
     法规详情与大事记的「海外观点」（experts-data.json）。对应的页签隐藏时不给 */
  if (kind === 'law') {
    if (!HIDE_TABS.includes('timeline')) { try { c.cal = c.en ? calEn(calData()) : calData(); } catch (e) { c.cal = null; } }
    c.ln = mobile.jsonCached(path.join(ROOT, 'data', 'law-news.json')); c.lrv = mobile.jsonCached(path.join(ROOT, 'data', 'law-review.json'));
  }
  if ((kind === 'law' || kind === 'incident' || kind === 'incidents') && !HIDE_TABS.includes('experts')) c.ex = mobile.jsonCached(path.join(ROOT, 'data', 'experts-data.json'));
  if (kind === 'safety') {   // 安全动态：当前列表 + 并入的治理动态；今日看点用来判断治理条目要不要列出（同电脑版）
    const rd = f => store.readJSON(path.join(ROOT, 'data', f), null);
    c.safety = rd('model-safety-data.json'); c.news = rd('ai-news-data.json'); c.daily = rd('daily.json'); c.item = c.sp.get('item') || '';
    c.sthumbs = rd('safety-thumbs.json');   // 今日头条的原图（同电脑版 scxLeadThumbs）
    c.sarch = mobile.jsonCached(path.join(ROOT, 'data', 'model-safety-archive.json')); c.narch = mobile.jsonCached(path.join(ROOT, 'data', 'ai-news-archive.json'));   // 近 7 天要放全（UN1230）；点进来的这条也可能在往期
    c.week = true; c.first = 40;
    c.hasArchive = fs.existsSync(path.join(ROOT, 'data', 'model-safety-archive.json'));
  }
  if (kind === 'wp') { c.wp = store.readJSON(path.join(ROOT, 'data', 'white-paper-data.json'), null); c.item = c.sp.get('item') || ''; }
  if (kind === 'board') {   // 榜单：界面文案读页面里的 BOARD_I18N 等（同电脑版），数据文件按修改时间缓存（模型安全榜近 900 KB）
    c.bt = mobile.boardText(PAGE_FILE); const rd = f => mobile.jsonCached(path.join(ROOT, 'data', f));
    c.mb = rd('model-board.json'); c.cb = rd('capability-board.json'); c.ab = rd('agent-board.json');
  }   // 白皮书（人工核实的那份，同电脑版）
  if (kind === 'qa' || kind === 'qaa') c.qaShort = (mobile.jsonCached(path.join(ROOT, 'data', 'qa-data.json')) || {}).short || {};   // 法规简称（同电脑版 qaShort）
  if (kind === 'calendar') c.cal = c.en ? calEn(calData()) : calData();
  if (kind === 'analysis') c.an = ogcard.analysisCards(PAGE_FILE);   // 法规关系四大板块（页面里的 clusters，2026-12-24）
  if (kind === 'guide') c.guide = guideModel(c.sp, c.en ? 'en' : 'zh');   // 法规向导（2026-12-09）；英文 2026-12-27 EN1227
  if (kind === 'weekly') { c.pdf = weeklyPdf.ready(); c.issues = weeklyIssues(); c.bt = mobile.boardText(PAGE_FILE); }   // 榜单前三名的厂商 logo（WL1229）；英文的榜单名也取这里的词典
  if (kind === 'experts' || kind === 'xp') c.ex = mobile.jsonCached(path.join(ROOT, 'data', 'experts-data.json'));
  if (kind === 'about') { c.pageFile = PAGE_FILE; c.pen = penalties(); }
  if (kind === 'connect') { c.pageFile = PAGE_FILE; c.apiVer = api.VERSION; }   // Agent 接入：文字与列表取页面里的（mobile.connectBits），版本号同 /api/v1
  if (kind === 'wish') { c.pageFile = PAGE_FILE; c.bt = mobile.boardText(PAGE_FILE); c.wishes = wishes.publicList(); c.wishTr = mobile.jsonCached(path.join(ROOT, 'data', 'wish-en.json')); }
  return c;
}
/* 手机版生成不了时这次给电脑版的哪一页（不让读者看到错误页） */
function serveDesk(req, res, kind, it) {
  if (kind === 'law') return servePage(req, res, seo.ITEM_TAB.law, { kind: 'law', it });
  if (kind === 'incident') return servePage(req, res, seo.ITEM_TAB.incidents, { kind: 'incidents', it });
  if (kind === 'qaa') return servePage(req, res, seo.ITEM_TAB.qa, { kind: 'qa', it });
  if (kind === 'weekly') return it && it.one ? servePage(req, res, 'weekly', { kind: 'weekly', it: it.d, no: it.no }) : servePage(req, res, 'weekly');
  if (kind === 'board') return servePage(req, res, it);
  if (kind === 'more') return send(res, 302, '', null, { Location: '/about' });
  if (kind === 'laws') return it === 'top10' ? servePage(req, res, 'top10') : servePage(req, res, 'list');   // 法规与标准库（2026-12-12 起电脑版也在 /laws）
  if (kind === 'today') return servePage(req, res, 'home');
  if (kind === 'xp') return servePage(req, res, 'experts');
  return servePage(req, res, kind);   // safety、incidents、wp、qa、calendar、experts、about、wish
}
function serveMobile(req, res, kind, it) {
  /* 手机版按下链接时的预取（m.js，FF1230）：给 30 秒有效期，点开时浏览器直接用这一份 */
  if (req.headers['x-aiss-pre'] === '1') { const wh = res.writeHead; res.writeHead = (s, h) => wh.call(res, s, h && h['Cache-Control'] === 'no-cache' ? Object.assign({}, h, { 'Cache-Control': 'private, max-age=30' }) : h); }
  markVary(res);
  let html;
  try { const c = mobileCtx(req, kind); c.hx = (k, x) => headCtx(k, x, c.en); if (kind === 'safety') c.tag = it || ''; html = mobile.render(kind, c, seo, kind === 'safety' ? undefined : it); }
  catch (e) {
    log('手机版生成失败（' + kind + '），这次给电脑版：' + e.message);
    return serveDesk(req, res, kind, it);
  }
  /* 这一页的版本号（UP1230）：<版面>.<内容>，写在 <body data-hv> 和响应头里；主屏幕版从后台回来、下拉时 m.js 用 HEAD 问一次，不一样才换。<title> 等标签不算 */
  const si = html.indexOf('<style>'), hs = s => require('crypto').createHash('sha1').update(s).digest('hex').slice(0, 10);
  if (si > 0) {
    const v = hs(html.slice(si, html.indexOf('</head>', si)) + (html.match(/\/m\/[\w-]+\.js\?v=\w+/g) || []).join()) + '.' + hs(html.slice(si));
    html = html.replace(/<body data-page[^>]*/, m => m + ' data-hv="' + v + '"'); res.setHeader('X-Aiss-V', v);
  }
  sendGenerated(req, res, html, MIME['.html'], 'm-' + kind, { br: 'item' });
}
/* 手机打开的是电脑版页面时右下角的「回到手机版」（2026-12-01，见 mobile.deskBack）：写在电脑版页面末尾，不改页面文件 */
function deskPill(req, body) {
  if (!mobile) return body;
  const sp = new URL(req.url || '/', 'http://x').searchParams;
  /* 英文手机版（EN1226b）：手机上的英文电脑版页面（白皮书、榜单、每周要点等）知道哪些页有手机版，点过去时整页打开；读过「Desktop site」的不算 */
  if (sp.get('lang') === 'en') { const s2 = new URLSearchParams(sp); s2.delete('lang'); if (!mobile.isCrawler(req.headers['user-agent']) && mobile.want(req, s2)) { const k = body.lastIndexOf('</body>'); if (k >= 0) return body.slice(0, k) + mobile.MEN_JS + body.slice(k); } }
  let o = null; try { o = mobile.deskBack(req, sp); } catch (e) { o = null; }
  const i = o ? body.lastIndexOf('</body>') : -1;
  if (i < 0) return body;
  const a = '<a id="aissToM" href="' + o.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '" style="position:fixed;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:2147483000;display:flex;align-items:center;gap:6px;padding:10px 15px;border-radius:99px;background:#166534;color:#fff;font:650 13.5px/1.2 -apple-system,BlinkMacSystemFont,&quot;PingFang SC&quot;,&quot;Microsoft YaHei&quot;,sans-serif;text-decoration:none;box-shadow:0 6px 18px rgba(0,0,0,.25)">' +
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg>' + o.text + '</a>';
  return body.slice(0, i) + a + body.slice(i);
}
const M_BR = new Map();
function serveMobileFile(req, res, urlPath) {
  if (urlPath === '/m/safety-more.json') {   // 安全动态「看更早的」：往期里比 before 早的 30 条，服务器用同一份生成函数写好 HTML
    if (HIDE_TABS.includes('safety')) return send(res, 404, 'Not Found');
    const sp = new URL(req.url || '/', 'http://x').searchParams, rd = f => store.readJSON(path.join(ROOT, 'data', f), null);
    let body; try { body = JSON.stringify(mobile.safetyMore({ en: sp.get('lang') === 'en', L: api.loadLaws(PAGE_FILE), I: items(), daily: rd('daily.json'), sarch: rd('model-safety-archive.json'), narch: rd('ai-news-archive.json'), safety: rd('model-safety-data.json'), news: rd('ai-news-data.json') }, sp.get('before'), sp.get('last'), sp.get('week') === '1', +sp.get('shown'))); }
    catch (e) { log('安全动态往期（手机版）生成失败：' + e.message); return send(res, 503, '暂时取不到', null, { 'Cache-Control': 'no-store' }); }
    return sendGenerated(req, res, body, MIME['.json'], 'm-smore');
  }
  if (urlPath === '/m/board-detail.json') {   // 榜单：点开某个模型时取它的逐项证据（服务器用同电脑版的口径写好）
    const sp = new URL(req.url || '/', 'http://x').searchParams, tab = sp.get('tab') || '';
    if (!/^(board|capboard|offboard)$/.test(tab) || HIDE_TABS.includes(tab)) return send(res, 404, 'Not Found');
    let body; try { body = JSON.stringify({ html: mobile.boardDetailHtml(mobileCtx(req, 'board'), tab, sp.get('dim') || '', sp.get('k') || '') }); }
    catch (e) { log('榜单详情（手机版）生成失败：' + e.message); return send(res, 503, '暂时取不到', null, { 'Cache-Control': 'no-store' }); }
    return sendGenerated(req, res, body, MIME['.json'], 'm-bd');
  }
  /* 榜单的厂商 logo：取自页面里的 MB_LOGOS（同电脑版），每个一个文件；带对得上的版本号长期缓存 */
  const lgM = urlPath.match(/^\/m\/logo\/([a-z0-9-]{1,40})\.svg$/);
  if (lgM) {
    let lg = null; try { lg = mobile.boardText(PAGE_FILE).logos[lgM[1]]; } catch (e) { lg = null; }
    if (!lg) return send(res, 404, 'Not Found');
    const v = new URL(req.url || '/', 'http://x').searchParams.get('v'), etag = '"lg-' + lg.ver + '"';
    const hv = Object.assign({ ETag: etag, 'Cache-Control': v === lg.ver ? 'public, max-age=31536000, immutable' : 'no-cache', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", Vary: 'Accept-Encoding' }, SEC_HEADERS);
    if (etagBase(req.headers['if-none-match']) === etag) { res.writeHead(304, hv); return res.end(); }
    let body = lg.buf, br = false;
    if (acceptsBr(req)) { const k = 'lg' + lg.ver; if (!M_BR.has(k)) M_BR.set(k, zlib.brotliCompressSync(lg.buf)); body = M_BR.get(k); br = true; }
    res.writeHead(200, Object.assign({ 'Content-Type': 'image/svg+xml', 'Content-Length': body.length }, br ? { 'Content-Encoding': 'br' } : {}, hv));
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  /* 搜索用的其余文字（法规的简介与要点、问答的结论与要点）：第一次点搜索框时取，首次打开页面不下载；观点列表「显示更多」 */
  const MJ = { '/m/laws-hay.json': [null, c => mobile.lawsHay(c)], '/m/qa-hay.json': ['qa', c => mobile.qaHay(c)], '/m/wp-hay.json': ['wp', c => mobile.wpHay(c)],
    '/m/experts-more.json': ['experts', c => mobile.expertsMore(c, mobile.xpTab(c.sp), +c.sp.get('skip') || 0)],
    '/m/wish-log.json': ['wish', c => mobile.wishLogMore(PAGE_FILE, c.en, c.wishTr)] }[urlPath];   // 许愿池页底「看全部更新记录」
  if (MJ) {
    if (MJ[0] && HIDE_TABS.includes(MJ[0])) return send(res, 404, 'Not Found');
    let body; try { body = JSON.stringify(MJ[1](mobileCtx(req, MJ[0] === 'experts' ? 'experts' : MJ[0] || 'laws'))); }
    catch (e) { log(urlPath + '（手机版）生成失败：' + e.message); return send(res, 503, '暂时取不到', null, { 'Cache-Control': 'no-store' }); }
    return sendGenerated(req, res, body, MIME['.json'], 'm-' + urlPath.slice(3, -5), { br: 'item' });
  }
  const name = urlPath.slice(3);
  let f = null; try { f = name !== 'm.css' && mobile.deskFile(name); } catch (e) { f = null; }   // 样式写在页面里，不单独提供
  if (!f) return send(res, 404, 'Not Found');
  const v = new URL(req.url || '/', 'http://x').searchParams.get('v');
  const cache = v === f.ver ? 'public, max-age=31536000, immutable' : 'no-cache', etag = '"m-' + f.ver + '"';
  if (etagBase(req.headers['if-none-match']) === etag) { res.writeHead(304, Object.assign({ ETag: etag, 'Cache-Control': cache }, SEC_HEADERS)); return res.end(); }
  let body = f.buf, br = false;
  if (acceptsBr(req)) { const k = name + f.ver; if (!M_BR.has(k)) M_BR.set(k, zlib.brotliCompressSync(f.buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: f.buf.length } })); body = M_BR.get(k); br = true; }
  res.writeHead(200, Object.assign({ 'Content-Type': f.type, 'Content-Length': body.length, ETag: etag, 'Cache-Control': cache, Vary: 'Accept-Encoding' }, br ? { 'Content-Encoding': 'br' } : {}, SEC_HEADERS));
  res.end(req.method === 'HEAD' ? undefined : body);
}

const SERVER_STARTED = new Date().toISOString();
const server = http.createServer((req, res) => {
  let urlPath = (req.url || '/').split('?')[0].split('#')[0] || '/';
  /* 订阅地址只认 /rss/…（2026-12-07）：页面以前写相对地址 rss/news.xml，在 /law/euact 上会变成 /law/rss/news.xml，服务器以前也照样给 200，
     GSC 里 /law/rss/news.xml、/qa/rss/safety.xml、/law/rss/law/agent.xml 等被算成「已抓取未编入」「重复网页」。现在页面全写 /rss/…，
     这类旧地址不论几级目录都 301 到 /rss/…（保留后面的路径与查询串） */
  { const rs = (req.method === 'GET' || req.method === 'HEAD') && urlPath.match(/^\/(?:[^/]+\/)+?rss(\/.+)$/); if (rs) { const q = (req.url || '').indexOf('?'); return send(res, 301, '', null, { Location: '/rss' + rs[1] + (q >= 0 ? req.url.slice(q) : '') }); } }
  /* 单条内容页是两级路径（/law/euact）：页面里的相对地址 data/、api/ 会解析成 /law/data/…，去掉第一级再处理（rss/ 见上面，改为 301） */
  const sub = urlPath.match(/^\/(law|qa|incidents|weekly)\/([^/]+)(\/.*)?$/);
  if (sub && ((/^(data|api)$/.test(sub[2]) && sub[3]) || (!sub[3] && /^(favicon\.svg|og\.png)$/.test(sub[2])))) urlPath = '/' + sub[2] + (sub[3] || '');
  /* 海外观点的详情、作者主页是三级路径（/experts/p/<编号>，2026-11-28）：页面里的相对地址同样去掉前两级 */
  { const xs = urlPath.match(/^\/experts\/(?:p|u)\/(data|api)(\/.+)$/) || urlPath.match(/^\/experts\/(?:p|u)\/(favicon\.svg|og\.png)()$/); if (xs) urlPath = '/' + xs[1] + xs[2]; }
  if (urlPath === '/api/status') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', null, { Allow: 'GET' });
    return sendJSON(res, 200, status());
  }
  if (urlPath === '/api/refresh') {
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed', null, { Allow: 'POST' });
    req.resume();
    const [code, body] = requestRefresh(req);
    return sendJSON(res, code, body);
  }
  /* 格式不对回 400（不计入） */
  if (urlPath === '/api/ev') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', null, { Allow: 'GET' });
    const ok = !!evParse(new URL(req.url || '/', 'http://x').searchParams);
    return send(res, ok ? 204 : 400, ok ? undefined : 'Bad Request', null, { 'Cache-Control': 'no-store' });
  }
  if (urlPath === '/api/wish' || urlPath.startsWith('/api/wish/')) return serveWish(req, res, urlPath);
  if (urlPath === '/llms.txt' || urlPath === '/api/v1' || urlPath.startsWith('/api/v1/')) return serveApi(req, res, urlPath);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', null, { Allow: 'GET, HEAD' });
  /* 手机版（2026-12-01，见 _dev/collector/mobile.js）：?m=1 / ?m=0 记住选择；/m/ 下是手机版的程序与今日看点数据；wantM = 这次给不给手机版 */
  const qsp = new URL(req.url || '/', 'http://x').searchParams;
  { const sec = /^https:/.test(siteBase(req)), ck = [mobile && mobile.cookieHeader(qsp, sec), mobile && mobile.langCookie(qsp, sec)].filter(Boolean); if (ck.length) res.setHeader('Set-Cookie', ck); }
  /* 首次打开按浏览器语言给英文版：见 mobile.toEn */
  if (mobile && mobile.toEn(req, qsp)) { const u = req.url || '/', q = u.indexOf('?'); return send(res, 302, '', null, { Location: u + (q < 0 ? '?' : q === u.length - 1 ? '' : '&') + 'lang=en', 'Cache-Control': 'no-store', Vary: 'User-Agent, Cookie, Accept-Language' }); }
  if (urlPath.startsWith('/m/')) return mobile ? serveMobileFile(req, res, urlPath) : send(res, 404, 'Not Found');
  const wantM = !!mobile && mobile.want(req, qsp);
  if (urlPath.startsWith('/rss/')) return serveRss(req, res, urlPath);
  { const ex = urlPath.match(/^\/export\/([a-z]+)\.(xlsx|csv)$/); if (ex) return serveExport(req, res, ex[1], ex[2], qsp.get('lang') === 'en'); }
  /* 漏洞报告入口（2026-12-24 HL1224，RFC 9116）：走开源仓库的私密报告；没配 GITHUB_URL 的不提供。有效期按请求当天算，半年 */
  if (urlPath === '/.well-known/security.txt') {
    if (!/github\.com\/[\w.-]+\/[\w.-]+/.test(GITHUB_URL)) return send(res, 404, 'Not Found');
    const body = 'Contact: ' + GITHUB_URL.replace(/\/$/, '') + '/security/advisories/new\nExpires: ' + new Date(Math.floor(Date.now() / 864e5) * 864e5 + 180 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z') +
      '\nPreferred-Languages: zh, en\nCanonical: ' + siteBase(req) + '/.well-known/security.txt\n';
    return send(res, 200, req.method === 'HEAD' ? '' : body, 'text/plain; charset=utf-8', { 'Cache-Control': 'public, max-age=86400' });
  }
  if (urlPath === '/robots.txt' || urlPath === '/sitemap.xml') return serveSeoFile(req, res, urlPath);
  if (urlPath === '/page-data.js') return servePageData(req, res);
  if (urlPath === '/page-app.js') return servePageData(req, res, 'app');   // 从页面拆出的程序代码（见 splitPageApp）
  { const im = urlPath.match(/^\/page-img\/([0-9a-f]{12}\.(?:png|jpg|webp|gif))$/); if (im) return servePageImg(req, res, im[1]); }   // 页面里的内嵌图片（见 splitPageImgs）
  { const pm = urlPath.match(/^\/page-data-([a-z]+)\.js$/); if (pm && PD_PARTS[pm[1]]) return servePageData(req, res, pm[1]); }   // 分份的页面数据（见 PD_PARTS）
  if (urlPath === '/calendar.json' || urlPath === '/calendar.ics') return serveCalendar(req, res, urlPath);   // 从页面拆出的大数据（见 splitPageData）
  { const ch = urlPath.match(/^\/pg\/chain\/([\w-]{4,40})\.json$/); if (ch) return HIDE_TABS.includes('incidents') || !items().incidents.has(ch[1]) ? send(res, 404, 'Not Found') : sendGenerated(req, res, JSON.stringify(incChain(ch[1])), MIME['.json'], 'chain', { br: 'item' }); }
  { const pj = urlPath.match(/^\/pg\/(home|mine|attacks|oversea|penalty)\.json$/); if (pj) return servePgJson(req, res, pj[1]); }   // 首页、和我有关、攻击手法地图（2026-12-25）
  { const sl = urlPath.match(/^\/data\/(arch-week|experts-ref)\.json$/); if (sl) return serveSlim(req, res, sl[1]); }   // 页面打开时用的小数据（2026-12-26）
  if (urlPath === '/guide.json') return serveGuideJson(req, res, qsp);   // 法规向导的结果（2026-12-09）
  if (INDEXNOW_KEY && urlPath === '/' + INDEXNOW_KEY + '.txt') return send(res, 200, req.method === 'HEAD' ? '' : INDEXNOW_KEY, null, { 'Cache-Control': 'no-cache' });
  /* 根路径与页签路径都给页面；/news/ 这类带斜杠的跳到 /news，/list 跳到首页 */
  if (urlPath === '/') {   // 旧的 /?law=<id> 链接跳到法规独立网址
    const lw = new URL(req.url || '/', 'http://x').searchParams.get('law');
    if (lw && items().law.has(lw)) return send(res, 301, '', null, { Location: '/law/' + lw });
    if (wantM) return serveMobile(req, res, 'today');
    return servePage(req, res, 'home');   // 首页「全球安全洞察」；英文 /?lang=en 是同一页的英文版（2026-12-25）
  }
  /* 首页的别名一律 301 到 /（2026-11-12，GSC「网页会自动重定向」「备用网页」「重复网页」）：/index.html 原是 meta refresh 跳转页，
     /ai-law-explorer.html 原返回 200 的同一页面，/law 与 /law/ 原是 404（法规库就在首页；/law/<id> 详情页不受影响）。
     查询串照带过去（旧的 ?law=<id> 再由 / 跳到 /law/<id>）。站内脚本读页面文件走文件系统，不经这几个网址 */
  if (urlPath === '/index.html' || urlPath === '/ai-law-explorer.html' || urlPath === '/law' || urlPath === '/law/') {
    const q = (req.url || '').indexOf('?');
    return send(res, 301, '', null, { Location: '/' + (q >= 0 ? req.url.slice(q) : '') });
  }
  /* 单条内容的分享卡片（og:image）：第一次请求时画、缓存在 state/og/；画不出（没有 Pillow 或中文字体）就给全站的 og.png。
     网址带 ?v=内容哈希（seo.itemHead 写的），内容改了地址就变，所以可以让平台和浏览器缓存一天 */
  const ogM = urlPath.match(/^\/og\/(law|qa|incidents)\/([A-Za-z0-9_.-]+)\.png$/);
  if (ogM) {
    const it = items()[ogM[1]].get(ogM[2]);
    if (!it) return send(res, 404, 'Not Found');
    const ogEn = /[?&]lang=en(?:&|$)/.test(req.url || '');   // 英文卡片（EN0101）；没有对得上的英译就画中文的
    return ogcard.render(ogM[1], it, ogEn ? itemEnOf(ogM[1], it) : null).then(file => {
      const f = file || path.join(ROOT, ogEn ? 'og-en.png' : 'og.png');
      fs.readFile(f, (err, buf) => {
        if (err) return send(res, 404, 'Not Found');
        res.writeHead(200, Object.assign({ 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': file ? 'public, max-age=86400' : 'public, max-age=600' }, SEC_HEADERS));
        res.end(req.method === 'HEAD' ? undefined : buf);
      });
    });
  }
  /* 转发微信用的长图（带二维码）：页面「分享图」打开它，手机长按保存或发给朋友。画不出给 503（页面提示稍后再试）；
     网址不带版本号（页面不知道内容哈希），缓存 1 小时 */
  /* 模型排行榜的长图（前 10 名 + 二维码）：/poster/board/<页签>.png；?lang=en 画英文版，缺省 / lang=zh 保持中文；榜单重算后自动重画 */
  const boardPM = urlPath.match(/^\/poster\/board\/(recboard|board|capboard|offboard|agentboard)\.png$/);
  if (boardPM) {
    if (HIDE_TABS.includes(boardPM[1])) return send(res, 404, 'Not Found');
    let boardLang = 'zh';
    try { const q = new URL(req.url, 'http://127.0.0.1').searchParams.get('lang'); if (String(q || '').toLowerCase() === 'en') boardLang = 'en'; } catch (e) { /* 忽略 */ }
    return ogcard.renderBoardPoster(boardPM[1], siteBase(req), path.join(ROOT, 'data'), boardLang).then(file => {
      if (!file) return send(res, 503, '分享图暂时生成不了', null, { 'Cache-Control': 'no-store', 'Retry-After': '600' });
      fs.readFile(file, (err, buf) => {
        if (err) return send(res, 404, 'Not Found');
        res.writeHead(200, Object.assign({ 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=600',
          'Content-Disposition': 'inline; filename="aisecsight-' + boardPM[1] + (boardLang === 'en' ? '-en' : '') + '.png"' }, SEC_HEADERS));
        res.end(req.method === 'HEAD' ? undefined : buf);
      });
    });
  }
  /* 「安全法规关系」四大板块的长图：/poster/analysis/<块>.png（内容读页面里的 clusters，页面改了自动重画） */
  const anPM = urlPath.match(/^\/poster\/analysis\/(intl|cn|us|eu)\.png$/);
  if (anPM) {
    if (HIDE_TABS.includes('analysis')) return send(res, 404, 'Not Found');
    return ogcard.renderAnalysisPoster(anPM[1], siteBase(req), PAGE_FILE).then(file => {
      if (!file) return send(res, 503, '分享图暂时生成不了', null, { 'Cache-Control': 'no-store', 'Retry-After': '600' });
      fs.readFile(file, (err, buf) => {
        if (err) return send(res, 404, 'Not Found');
        res.writeHead(200, Object.assign({ 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=600',
          'Content-Disposition': 'inline; filename="aisecsight-analysis-' + anPM[1] + '.png"' }, SEC_HEADERS));
        res.end(req.method === 'HEAD' ? undefined : buf);
      });
    });
  }
  const posterM = urlPath.match(/^\/poster\/(law|qa|incidents)\/([A-Za-z0-9_.-]+)\.png$/);
  if (posterM) {
    const it = items()[posterM[1]].get(posterM[2]);
    if (!it) return send(res, 404, 'Not Found');
    const reviewedAt = posterM[1] === 'law' ? api.loadLaws(PAGE_FILE).reviewedAt : null;   // 法规长图写「核对日期」（同详情页）
    /* ?lang=en：法规、大事记画英文版（2026-12-27）；没有对得上的英译、或是问答，仍给中文版 */
    let E = null;
    try { if (posterM[1] !== 'qa' && new URL(req.url, 'http://127.0.0.1').searchParams.get('lang') === 'en') E = mobile.posterEn(posterM[1], it, { en: true, L: api.loadLaws(PAGE_FILE), lawsEn: api.lawsEnAt(mobile.jsonCached(path.join(ROOT, 'data', 'laws-en.json'))), incEn: enDate.incEn(mobile.jsonCached(path.join(ROOT, 'data', 'incidents-en.json'))) }); } catch (e) { E = null; }
    return ogcard.renderPoster(posterM[1], it, siteBase(req), reviewedAt, E).then(file => {
      if (!file) return send(res, 503, '分享图暂时生成不了', null, { 'Cache-Control': 'no-store', 'Retry-After': '600' });
      fs.readFile(file, (err, buf) => {
        if (err) return send(res, 404, 'Not Found');
        res.writeHead(200, Object.assign({ 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=3600',
          'Content-Disposition': 'inline; filename="aisecsight-' + posterM[1] + '-' + posterM[2] + (E ? '-en' : '') + '.png"' }, SEC_HEADERS));
        res.end(req.method === 'HEAD' ? undefined : buf);
      });
    });
  }
  const itemM = urlPath.match(/^\/(law|qa|incidents)\/([A-Za-z0-9_.-]+)(\/?)$/);
  if (itemM) {
    const kind = itemM[1], tab = seo.ITEM_TAB[kind], it = items()[kind].get(itemM[2]);
    if (!it) return HIDE_TABS.includes(tab) ? send(res, 404, 'Not Found') : sendItemMissing(req, res, kind, tab);   // 已删除、改了编号或打错：404 页，给出所在页签的链接（不再 302 跳页签，搜索引擎会当成软 404）
    if (itemM[3]) return send(res, 301, '', null, { Location: '/' + kind + '/' + itemM[2] });
    if (kind === 'law' && wantM) return serveMobile(req, res, 'law', it);
    if (kind === 'incidents' && wantM) return serveMobile(req, res, 'incident', it);
    if (kind === 'qa' && wantM) return serveMobile(req, res, 'qaa', it);   // 手机版的问答答案页（2026-12-01）
    return servePage(req, res, tab, { kind, it });
  }
  /* 每周要点的 PDF：/weekly/2026-12-21.pdf，?lang=en 英文版（2026-12-29 PDF1229）；没装 WeasyPrint 时 404（页面也不显示按钮） */
  const wkP = urlPath.match(/^\/weekly\/(\d{4}-\d{2}-\d{2}|latest)\.pdf$/);   // latest = 最新一期（2026-12-30，给 Agent 和书签用的固定地址）
  if (wkP) {
    const w = weeklyPdf.ready() ? weeklyIssues().find(x => wkP[1] === 'latest' || x.id === wkP[1]) : null;
    if (!w) return send(res, 404, 'Not Found');
    const en = new URL(req.url || '/', 'http://x').searchParams.get('lang') === 'en';
    return weekPdf(w, en, siteBase(req)).then(r => {
      if (!r || !r.file) return send(res, 503, en ? 'The PDF is not available right now. Please try again later.' : 'PDF 暂时生成不了，请稍后再试', null, { 'Cache-Control': 'no-store', 'Retry-After': '600' });
      fs.readFile(r.file, (err, buf) => {
        if (err) return send(res, 503, 'Busy', null, { 'Cache-Control': 'no-store', 'Retry-After': '5' });
        res.writeHead(200, Object.assign({ 'Content-Type': 'application/pdf', 'Content-Length': buf.length, 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex', 'Content-Disposition': weeklyPdf.disposition(r.d, r.o) }, SEC_HEADERS));
        res.end(req.method === 'HEAD' ? undefined : buf);
      });
    }).catch(e => { log('每周要点 PDF：' + e.message); send(res, 500, 'Error'); });
  }
  /* 每周要点往期：/weekly/2026-10-26（独立网址，可被搜索引擎收录）；旧的 /weekly?issue=2026-10-26 跳过来 */
  const wkM = urlPath.match(/^\/weekly\/(\d{4}-\d{2}-\d{2})(\/?)$/);
  if (wkM) {
    if (HIDE_TABS.includes('weekly')) return send(res, 404, 'Not Found');
    const w = weeklyIssues().find(x => x.id === wkM[1]), d = w && store.readJSON(path.join(ROOT, 'data', 'digest', w.id + '.json'), null);
    if (!d) return sendItemMissing(req, res, 'weekly', 'weekly');
    if (wkM[2]) return send(res, 301, '', null, { Location: '/weekly/' + wkM[1] });
    if (wantM) return serveMobile(req, res, 'weekly', { d: weekBoards(d), no: w.no, one: true });   // 手机版的往期每周要点（2026-12-01）
    return servePage(req, res, 'weekly', { kind: 'weekly', it: d, no: w.no });
  }
  if (urlPath === '/weekly') {
    const iss = new URL(req.url || '/', 'http://x').searchParams.get('issue');
    if (iss && weeklyIssues().some(x => x.id === iss)) return send(res, 301, '', null, { Location: '/weekly/' + iss });
    if (wantM && !HIDE_TABS.includes('weekly')) {   // 手机版的本期每周要点（还没生成过时照旧给电脑版，由页面提示）
      const w = weeklyIssues()[0], d = w && store.readJSON(path.join(ROOT, 'data', 'digest', w.id + '.json'), null);
      if (d) return serveMobile(req, res, 'weekly', { d: weekBoards(d), no: w.no, one: false });
    }
  }
  /* 海外观点的观点详情 /experts/p/<编号>、作者主页 /experts/u/<作者>（2026-11-28）：给海外观点页（head 同 /experts，canonical 指向 /experts），由页面按网址显示 */
  const xpM = urlPath.match(/^\/experts\/(p|u)\/([A-Za-z0-9_.%-]{1,80})\/?$/);
  if (xpM && !HIDE_TABS.includes('experts') && wantM) { let id = xpM[2]; try { id = decodeURIComponent(id); } catch (e) { /* 原样 */ } return serveMobile(req, res, 'xp', { view: xpM[1], id }); }   // 手机版（2026-12-01）
  if (xpM) return HIDE_TABS.includes('experts') ? send(res, 404, 'Not Found') : servePage(req, res, 'experts');
  /* 法规与标准库 /laws（十大 /laws?t=top10）：手机版本来就在这里；电脑版 2026-12-12 首页拆分后也在这里（原来 302 到 /）。
     电脑版：?t=top10 → /top10；其余查询串（筛选）照带。更多 /more 只有手机版，电脑版跳到关于 */
  if (urlPath === '/laws' || urlPath === '/laws/') {
    if (wantM) return serveMobile(req, res, 'laws');
    if (qsp.get('t') === 'top10') return send(res, 302, '', null, { Location: '/top10' });
    if (urlPath === '/laws/') { const q = (req.url || '').indexOf('?'); return send(res, 301, '', null, { Location: '/laws' + (q >= 0 ? (req.url || '').slice(q) : '') }); }
    return servePage(req, res, 'list');
  }
  if (urlPath === '/more') return wantM ? serveMobile(req, res, 'more') : send(res, 302, '', null, { Location: '/about' });
  const tabM = urlPath.match(/^\/([a-z0-9]+)(\/?)$/);
  if (tabM && tabM[1] === 'list') return send(res, 301, '', null, { Location: '/laws' });   // 2026-12-12 起法规库在 /laws（原来 301 到 /）
  /* 治理动态并入安全动态（2026-11-20）：/news 跳到安全动态的「治理与监管」标签；/rss/news.xml、/api/v1/news?type=governance 照旧 */
  /* 安全洞察图谱的短链（2026-12-14 GL1214）：/graph 301 到首页的图谱 /#graph。首页的别名一律 301（见上），不另出一份和首页重复的页面；
     页面认不带点的 #graph：切到首页、滚到图谱、不选中点（带点的 /#graph=<点> 照旧选中）。查询串照带：/graph?lang=en → /?lang=en#graph
     （2026-12-25 起英文首页也有图谱），/graph?fps=1 → /?fps=1#graph。手机版没有 3D 图谱，到 / 就是手机首页。
     2026-11-27 到 12-14 它跳的是关系对照表 /analysis?s=rel（关系图谱去掉时留的）；/analysis?s=rel 本身不变 */
  if (tabM && tabM[1] === 'graph') { const q = (req.url || '').indexOf('?'); return send(res, 301, '', null, { Location: '/' + (q >= 0 ? (req.url || '').slice(q) : '') + '#graph' }); }
  if (tabM && tabM[1] === 'news' && !HIDE_TABS.includes('safety')) return send(res, 301, '', null, { Location: '/safety?tag=gov' });
  if (tabM && PAGE_TABS.includes(tabM[1])) {
    if (HIDE_TABS.includes(tabM[1]) || (tabM[1] === 'calendar' && HIDE_TABS.includes('timeline'))) return send(res, 404, 'Not Found');   // /calendar 是「法规演进」里的视图
    /* 法规向导的爬虫陷阱（2026-12-20 GT1220）：手机版向导每个选项都是 /guide?r=&g=&s=&t= 链接，组合没有上限；GE1219 起爬虫拿手机版，
       PerplexityBot 12-19 20:00 起每小时约 1 万次逐个抓（canonical 指向 /guide 它不管）。爬虫（seo.isCrawler，含搜索引擎）带非空参数一律 301 回 /guide
       （只留 ?lang=en：英文版就在 /guide?lang=en）；浏览器（电脑、手机、平板）照常按参数出结果，分享链接不受影响。robots.txt 另有 Disallow: /guide? */
    if (tabM[1] === 'guide' && seo.isCrawler(req.headers['user-agent']) && [...qsp].some(([k, v]) => v !== '' && !(k === 'lang' && v === 'en')))
      return send(res, 301, '', null, { Location: '/guide' + (qsp.get('lang') === 'en' ? '?lang=en' : ''), Vary: 'User-Agent' });
    if (/^(attacks|mine|oversea)$/.test(tabM[1]) && pgHidden(tabM[1])) return send(res, 404, 'Not Found');
    if (tabM[2]) return send(res, 301, '', null, { Location: '/' + tabM[1] });
    if (wantM && /^(safety|agent|vuln)$/.test(tabM[1])) return serveMobile(req, res, 'safety', tabM[1] === 'safety' ? qsp.get('tag') : tabM[1]);   // 手机版的安全动态（/agent、/vuln 是它的两个标签，2026-12-01）
    if (wantM && (tabM[1] === 'incidents' || tabM[1] === 'wp')) return serveMobile(req, res, tabM[1]);   // 手机版的大事记、白皮书（2026-12-01）
    if (wantM && /^(recboard|board|capboard|offboard|agentboard)$/.test(tabM[1])) return serveMobile(req, res, 'board', tabM[1]);   // 手机版的四个榜（2026-12-01）
    if (wantM && /^(qa|calendar|experts|about|wish|connect)$/.test(tabM[1])) return serveMobile(req, res, tabM[1]);   // 手机版的问答、日历、海外观点、关于、许愿池（2026-12-01）、Agent 接入（2026-12-04）
    if (wantM && tabM[1] === 'top10') return serveMobile(req, res, 'laws', 'top10');   // 十大 = 手机版法规库的子页
    if (wantM && tabM[1] === 'analysis' && qsp.get('s') !== 'rel' && !HIDE_TABS.includes('analysis') && ogcard.analysisCards(PAGE_FILE).length) return serveMobile(req, res, 'analysis');   // 法规关系手机版（2026-12-24）；关系对照表 ?s=rel 仍是电脑版
    if (wantM && tabM[1] === 'penalty' && qsp.get('lang') === 'en') return serveMobile(req, res, 'penalty');   // 英文处罚页（EN0103）；中文仍是电脑版
    if (wantM && /^(attacks|mine|oversea)$/.test(tabM[1])) return serveMobile(req, res, tabM[1]);   // 2026-12-24
    if (wantM && tabM[1] === 'guide') return serveMobile(req, res, 'guide');   // 法规向导（2026-12-09）：选项是链接，服务器按网址参数直出结果
    return servePage(req, res, tabM[1]);
  }
  serveStatic(req, res, urlPath);
});

server.on('error', e => {
  log('server error: ' + e.message + (e.code === 'EADDRINUSE' ? '（端口 ' + PORT + ' 已被占用，请先停止旧服务）' : ''));
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  log('AISecSight listening on http://' + HOST + ':' + PORT + '/ (root ' + ROOT + ')' + (COLLECT ? '' : '，采集已关闭') +
    (PUBLIC_MODE ? '，公网模式' + (PUBLIC_URL ? ' ' + PUBLIC_URL : '') + '，手动刷新' + (REFRESH_ENABLED ? '需口令' : '关闭') : '') +
    (HIDE_TABS.length ? '，隐藏页签 ' + HIDE_TABS.join(',') : ''));
  startWorker();
  setTimeout(() => fs.stat(PAGE_FILE, (e, st) => { if (!e) try { pageCache(st); firstLib(); } catch (x) { log('首屏内容预热没做成：' + x.message); } }), 1500).unref();   // 重启后第一位读者不用等（约 0.3 秒，FF1230）
  if (COLLECT) setInterval(() => { try { watchdogCheck(); } catch (e) { log('看门狗检查出错：' + e.message); } }, WD_CFG.checkMs).unref();   // 采集进程看门狗（2026-12-15 WD1215）
  if (!HIDE_TABS.includes('wish')) { try { wishes.init({ log }); } catch (e) { log('许愿池初始化失败：' + e.message); } }
  if (PUBLIC_MODE && PUBLIC_URL) { setTimeout(weekPdfWarm, 60e3).unref(); setInterval(weekPdfWarm, 10 * 60e3).unref(); }
  if (INDEXNOW_KEY) { setTimeout(indexNowTick, 2 * 60e3).unref(); setInterval(indexNowTick, 60 * 60e3).unref(); }
});

/* IndexNow：启动 2 分钟后（网站已能返回密钥文件）提交一次，之后每小时只提交有变化的网址 */
let indexNowBusy = false;
async function indexNowTick() {
  if (indexNowBusy) return;
  indexNowBusy = true;
  try {
    const r = await indexnow.run(PUBLIC_URL, seo.sitemapEntries(ROOT, PAGE_FILE, HIDE_TABS, itemEntries()), { stateDir: store.STATE_DIR, key: INDEXNOW_KEY });
    if (r) log('IndexNow 提交 ' + r.count + ' 个网址：HTTP ' + r.status + (r.ok ? '' : '（未成功，下一轮重试）'));
  } catch (e) { log('IndexNow 提交失败：' + e.message); }
  finally { indexNowBusy = false; }
}
