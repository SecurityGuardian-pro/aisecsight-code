/**
 * 采集进程：常驻运行，由 server.js 拉起（也可单独 node _dev/refresh_feeds.js --worker）。参照 AIHOT 的 worker：
 *   - 每分钟一轮：取到期的信源（老的先抓，单轮最多 BATCH 个，并发 CONCURRENCY），每抓完一个就落盘状态。
 *   - 有新增/修订条目时立即发布视图；即使没有，也至少每小时发布一次（评分时效、窗口滚动、源健康更新）。
 *   - 定时任务（本机时区），错过的时段补跑一次：
 *       每天 03:30 清理条目库与运行记录；每天 04:20 按近 7 天产出调整抓取间隔；每周一 09:00 探测候选源；每周一 06:00 生成上周的「每周要点」。
 *   - 每次发布视图与每次重算榜单后，更新首页「今日看点」的 data/daily.json（过去一天的热点与榜单名次变化，见 daily.js）。
 *     每 30 分钟读一次 AIHOT 公开热点接口（热点的报道家数参考它的来源数；AIHOT_HOT=off 关闭），读到后顺带更新今日看点。
 *   - 手动刷新：state/trigger.json 出现时，把全部信源设为立即到期（网站“立即刷新”与命令行都走这里）。
 *   - 发布前（翻译之后）生成安全动态的 AI 事件综述与相关法规（aigen.js，2026-12-09），发布时挂到卡片上。
 *   - 阶段记录（2026-12-15 WD1215）：每个阶段开始时往 worker.json 写 phase / phaseAt（阶段变了才写，见 watchdog.phaseTracker），
 *     server.js 的看门狗据此判断卡住、日志写明卡在哪；一轮结束时写 beat，阶段记为 idle。阶段：start、fetch、job:<任务名>、aihot、translate、english、aigen、publish、daily、heal
 */
'use strict';
const store = require('./store');
const { SOURCES } = require('./sources');
const { collectMany, dueSources, adaptIntervals, retention } = require('./collect');
const { publish, seedFromDataFiles, workerViews, enTexts, archTexts } = require('./publish');   // 2026-12-18 TR1218：送译、补全、AI 生成都用 workerViews（= 发布用的视图，去掉人工条目本身）
const { translateItems, toEnglish, load: loadTranslations, blockedText } = require('./translate');
/* 日志里的 token 数（按 token 计费的引擎，2026-12-06 DeepSeek） */
const trTok = t => (t && (t.input || t.output) ? '，调用 ' + (t.calls || 0) + ' 次，token 输入 ' + t.input + '（缓存命中 ' + t.cacheHit + '）、输出 ' + t.output : '');
const { buildReview, buildLawNews } = require('./review');
const enrich = require('./enrich');
const PH = require('./watchdog').phaseTracker(o => store.writeJSON(store.F.worker, o), null, null, store.ROOT);   // 阶段与心跳（2026-12-15 WD1215）；一轮出错记 lastError / errorsInRow（LE1215）

const TICK_MS = 60e3;
const BATCH = 12;
const CONCURRENCY = 4;
const PUBLISH_EVERY_MS = 60 * 60e3;
const RUNS_KEEP = 20000;

const JOBS = [
  { name: 'retention', at: '03:30', run: ctx => {
    const removed = retention(SOURCES, ctx.items, Date.now());
    const trimmed = store.trimRuns(RUNS_KEEP);
    ctx.dirty = ctx.dirty || removed > 0;
    return '清理条目 ' + removed + '，截断运行记录 ' + trimmed;
  } },
  { name: 'adapt-intervals', at: '04:20', run: ctx => {
    const changed = adaptIntervals(SOURCES, ctx.state, ctx.items, Date.now());
    return '调整 ' + changed.length + ' 个信源' + (changed.length ? '：' + changed.map(c => c.id + ' ' + c.from + '→' + c.to + 'min').join('，') : '');
  } },
  { name: 'candidates', at: '09:00', weekday: 1, run: async () => {
    const r = await require('../check_sources').run({ quiet: true });
    return '候选源 ' + r.list.filter(c => c.status === 'ok').length + '/' + r.list.length + ' 可用';
  } },
  /* 每周要点：上一自然周的重要动态、法规动态、待复核与榜单变化（data/digest/）。*/
  { name: 'weekly-digest', at: '06:00', weekday: 1, run: async ctx => {
    publish(ctx.items, ctx.state);   // 先发布一次，保证用的是最新视图与法规动态
    /* 规则 5（WL1222）：先让模型给候选分类（最多等 2 分钟；没有密钥、超额、超时、不合格时退回关键词规则），再生成 */
    const dg = require('./digest'), aiOff = weeklyAiOff();
    let cls = null;
    if (!aiOff && dg.LEAD_RULE >= 5) {
      try { cls = await require('./weekly-ai').classify(dg.leadCandidates(Date.now()), { L: require('./aigen').ledger(), deadline: Date.now() + WEEKLY_CLS_MS }); }
      catch (e) { cls = { ok: false, why: '出错：' + String(e && e.message || e).slice(0, 80) }; }
    }
    const d = dg.buildDigest(Date.now(), { cls });
    return '第 ' + d.from + ' ~ ' + d.to + ' 期：治理 ' + d.stats.news + ' / 安全 ' + d.stats.safety + ' / 法规动态 ' + d.stats.lawNews + ' 条' + (d.compareWith ? '' : '（首期，无榜单对比）') +
      graphRun() +   // 安全洞察图谱：上周要点换了（2026-12-12）
      await thumbsRun(ctx, [d.id]) +   // 内含整理三件事（HN 来源、外文摘要送翻译）
      await weeklyLinks(d.id) +   // 几件事的链接检查（只查新一期，2026-11-17）
      (d.leadCls ? '；五件事分类：' + (d.leadCls.by === 'model' ? '模型' : '关键词' + (d.leadCls.why ? '（' + d.leadCls.why + '）' : '')) : '') +
      await weeklyAi(ctx, d.id, aiOff);   // 五件事的 AI 摘要（WL1222）：页面先用看点，写好后换上
  } },

  { name: 'thumbs', at: '05:40', run: ctx => thumbsRun(ctx).then(s => s.replace(/^；/, '')) },
  /* 许愿池英文版（2026-11-27）：愿望、回复与最近 20 条更新记录的机器翻译 → data/wish-en.json；每小时一次，译文有缓存，没新内容时不请求 DeepL */
  { name: 'wish-en', at: Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0') + ':25'), run: () => require('./wishtr').run() },
  /* 模型安全榜、模型攻防能力榜与智能体攻击能力榜：抓取各家公开评测并重算共识排名（证据不变时只更新检查时间） */
  /* 同一事件合并（llm-merge.js，2026-12-10）：每天 23:40 一轮，只写 state/llm-merge-log.json 和用量账本，网站数据不变。
     LLM_MERGE=off（默认）时不登记这项任务：不运行，jobs.json 也不多一项 */
  { name: 'llm-merge', at: '23:40', enabled: () => require('./llm-merge').mode() !== 'off', run: async () => {
    const lm = require('./llm-merge'), r = await lm.run();
    return r.off ? (lm.BLOCKED_TEXT[r.off] || r.off) : r.line;
  } },
  { name: 'model-board', at: ['02:05', '08:05', '14:05', '20:05'], run: async () => {
    const board = require('./board');
    const r = await board.run({ log });
    const c = await board.runCapability({ log });
    const a = await board.runAgents({ log });
    return '模型安全榜' + (r.changed ? '已更新' : '证据未变化') + '（综合榜 ' + r.ranked + '）' + (r.failed.length ? '，失败：' + r.failed.join('、') : '') +
      '；模型攻防能力榜' + (c.changed ? '已更新' : '证据未变化') + '（防御 ' + c.defense + ' / 攻击 ' + c.offense + '）' + (c.failed.length ? '，失败：' + c.failed.join('、') : '') +
      '；智能体攻击能力榜' + (a.changed ? '已更新' : '证据未变化') + '（' + a.agents + ' 个智能体）' + (a.failed.length ? '，失败：' + a.failed.join('、') : '') + dailyRun();
  } },
];

/** 最近一个“应该已经运行过”的时刻（周任务按星期几；at 可为多个时刻） */
function lastSlot(job, now) {
  if (Array.isArray(job.at)) return Math.max(...job.at.map(at => lastSlot(Object.assign({}, job, { at }), now)));
  const [h, m] = job.at.split(':').map(Number);
  const d = new Date(now); d.setHours(h, m, 0, 0);
  if (job.weekday == null) { if (d.getTime() > now) d.setDate(d.getDate() - 1); return d.getTime(); }
  while (d.getDay() !== job.weekday || d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}

function log(msg) { console.log('[' + new Date().toISOString() + '] ' + msg); }
/* 首页「今日看点」（data/daily.json）；失败不影响发布与榜单 */
function dailyRun() {
  PH.set('daily');
  let s;
  try { const d = require('./daily').run(Date.now()); dailyThumb(); dailyLinks(); s = '；今日看点：热点 ' + d.hot.length + ' 条（' + d.hours + ' 小时）'; }
  catch (e) { s = '；今日看点失败：' + (e && e.message || e); }
  return s + graphRun();
}
/* 安全洞察图谱（2026-12-12，首页「全球安全洞察」）：近日看点重算、每周要点生成后跟着重算 data/graph.json 与 graph-layout.json；
   输入文件和日期都没变时直接跳过，内容没变时不重写。失败不影响今日看点与发布 */
function graphRun() {
  try {
    const r = require('./graph').run();
    return r.skipped || (!r.changed && !r.layoutChanged) ? '' : '；安全洞察图谱：' + r.nodes + ' 个点、' + r.edges + ' 条关系' + (r.placed ? '，新排 ' + r.placed + ' 个点的位置' : '');
  } catch (e) { return '；安全洞察图谱失败：' + (e && e.message || e); }
}
/* 今日看点配图：热点换了（还没有配图结果）就在后台取一次，不阻塞发布；取好后写回 daily.json
   （只改 hot[].img，名次不变，所以不用重算安全洞察图谱；graph.js 的输入签名也不看 img） */
let ITEMS = null, DAILY_THUMB = false, INC_THUMB = false, WEEK_THUMB = false, SAFE_THUMB = false;
function dailyThumb() {
  const th = require('./thumbs');
  /* 每周要点三件事配图：取图规则改过（部署后）就在后台重配最近 4 期，不等每天 05:40 */
  if (!WEEK_THUMB && th.weeklyStale()) {
    WEEK_THUMB = true;
    th.runWeekly(ITEMS).then(r => log('每周要点配图（取图规则已更新）：' + r.issues + ' 期，' + r.img + ' 条有图、' + r.card + ' 条卡片'))
      .catch(e => log('每周要点配图失败：' + (e && e.message || e))).finally(() => { WEEK_THUMB = false; });
  }
  /* 大事记详情配图：页面文件改过（新增或修改了大事记）、或还没生成过时，在后台跑一次 */
  if (!INC_THUMB && th.incidentsStale()) {
    INC_THUMB = true;
    th.runIncidents(ITEMS).then(r => log('大事记配图：' + r.img + '/' + r.incidents + ' 起有图，本次取了 ' + r.tried + ' 条来源'))
      .catch(e => log('大事记配图失败：' + (e && e.message || e))).finally(() => { INC_THUMB = false; });
  }
  /* 安全动态今日头条配图（2026-11-27）：候选条目还没取过图、或结果有变时在后台跑，写 data/safety-thumbs.json */
  if (!SAFE_THUMB && th.safetyPending()) {
    SAFE_THUMB = true;
    th.runSafety(ITEMS).then(r => log('安全动态头条配图：' + r.img + '/' + r.cands + ' 个候选有图，本次取了 ' + r.tried + ' 个网址'))
      .catch(e => log('安全动态头条配图失败：' + (e && e.message || e))).finally(() => { SAFE_THUMB = false; });
  }
  /* 以前存的小配图换成大尺寸（2026-12-26 PF1226）：每轮重取 12 张，换完为止 */
  if (!UP_THUMB && th.upgradePending()) {
    UP_THUMB = true;
    th.upgrade().then(r => log('配图换大图：试了 ' + r.tried + ' 张，成功 ' + r.ok + ' 张，还剩 ' + r.left + ' 张'))
      .catch(e => log('配图换大图失败：' + (e && e.message || e))).finally(() => { UP_THUMB = false; });
  }
  if (DAILY_THUMB || !th.dailyPending()) return;
  DAILY_THUMB = true;
  th.runDaily(ITEMS).then(r => { if (r) log('今日看点配图：' + (r.index >= 0 ? '第 ' + (r.index + 1) + ' 条有图（图：' + r.by + '）' : '5 条都没有可用的图，不放') + '，本次取了 ' + r.tried + ' 条'); })
    .catch(e => log('今日看点配图失败：' + (e && e.message || e))).finally(() => { DAILY_THUMB = false; });
}

let UP_THUMB = false;
/* 链接检查（2026-11-17，见 linkcheck.js）：今日看点 5 条在后台查，有新结果就重算今日看点；每周要点只在新一期生成后查一次 */
/* 海外观点的头像（avatars.js）：没下载过或满 7 天的在后台取，下一次发布时写进 experts-data.json */
function expertAvatars() {
  const av = require('./avatars');
  if (!av.pending().length) return;
  av.run().then(r => { if (r && r.tried) log('海外观点头像：取了 ' + r.tried + ' 个，成功 ' + r.ok + ' 个'); })
    .catch(e => log('海外观点头像失败：' + (e && e.message || e)));
}
/* 白皮书 PDF 本站备份（wp-mirror.js，2026-11-29）：有新条目或到了每周核对时间就在后台下载 / 核对，下一次发布时写进 white-paper-data.json */
let WP_MIRROR = false;
function wpMirror() {
  const m = require('./wp-mirror');
  if (WP_MIRROR || !m.pending().length) return;
  WP_MIRROR = true;
  m.run().then(r => { if (r.tried) log('白皮书 PDF 备份：核对 ' + r.tried + ' 份，新存或更新 ' + r.updated + ' 份' + (r.failed ? '，失败 ' + r.failed + ' 份（下次再试）' : '')); })
    .catch(e => log('白皮书 PDF 备份失败：' + (e && e.message || e))).finally(() => { WP_MIRROR = false; });
}
function dailyLinks() {
  expertAvatars();
  wpMirror();
  /* 按结果重算了今日看点（daily.run）：名次可能变，安全洞察图谱跟着重算（2026-12-12）；只换了选中的链接时 graph.run 按签名跳过 */
  require('./linkcheck').runDaily().then(r => { if (r && r.checked) log('今日看点链接检查：查了 ' + r.checked + ' 个链接' + (r.rebuilt ? '，已按结果重算' + graphRun() : '')); })
    .catch(e => log('今日看点链接检查失败：' + (e && e.message || e)));
}
async function weeklyLinks(id) {
  try { const r = await require('./linkcheck').fixWeekly(id); return r ? '；链接检查：换了 ' + r.swapped + ' 条' + (r.problems ? '，' + r.problems + ' 条没有能打开的替代（见飞书日报）' : '') : ''; }
  catch (e) { return '；链接检查失败：' + (e && e.message || e); }
}

/* 每周要点五件事的 AI 分类与摘要（weekly-ai.js，WL1222）：和事件综述同一个开关（aigen.blocked：公网服务或 AIGEN=on、配了 DeepSeek 密钥）、同一本账（weekly 一项）。
   分类在生成之前，最多等 WEEKLY_CLS_MS；摘要在新一期写好、配图和链接检查之后，最多 WEEKLY_SUM_MS，不合格的那件页面用看点。出错不影响周报 */
const WEEKLY_CLS_MS = 120e3, WEEKLY_SUM_MS = 6 * 60e3;
const weeklyAiOff = () => { try { return require('./aigen').blocked(); } catch (e) { return 'off'; } };
async function weeklyAi(ctx, id, off) {
  if (off) return off === 'local' ? '' : '；五件事摘要：' + (require('./aigen').BLOCKED_TEXT[off] || off);
  try {
    const r = await require('./weekly-ai').summarize(id, ctx.items, { L: require('./aigen').ledger(), deadline: Date.now() + WEEKLY_SUM_MS });
    if (r.why) return '；五件事摘要：' + r.why;
    return '；五件事摘要：写好 ' + r.done + ' 件' + (r.skipped ? '，已有 ' + r.skipped : '') +
      (r.failed.length ? '，没写成 ' + r.failed.length + ' 件（' + r.failed.map(x => x.why).join('；').slice(0, 240) + '）' : '') + (r.stopped ? '，已停（' + r.stopped + '）' : '');
  } catch (e) { return '；五件事摘要出错：' + (e && e.message || e); }
}

/* 新闻缩略图：失败不影响周报 */
async function thumbsRun(ctx, ids) {
  try {
    const th = require('./thumbs'), dg = require('./digest');
    for (const id of ids || th.recentIssues(4)) await dg.polishLead(id, ctx.items);   // 先整理三件事：HN 来源写原文网站、外文摘要经翻译出中文看点
    try { for (const id of ids || th.recentIssues(4)) await dg.enrichEn(id, ctx.items); } catch (e) { log('每周要点英文版失败：' + (e && e.message || e)); }   // 英文版（2026-11-22）：新一期与重选过的几件事补译
    const r = await th.runWeekly(ctx.items, ids ? { ids } : {});
    const ic = ids ? null : await th.runIncidents(ctx.items);   // 每天的任务顺带给大事记重新配图（补取失败的、按屏蔽名单去掉）
    store.saveItems(ctx.items);   // 新取到的分享图地址记在条目上
    return '；缩略图：' + (r.tool ? r.tool.kind : '服务器上没有缩图工具，全部用类别卡片') + '，处理 ' + r.issues + ' 期，有图 ' + r.img + '、类别卡片 ' + r.card + (ic ? '；大事记 ' + ic.img + '/' + ic.incidents + ' 起有图' : '') + (r.cleaned ? '，清理 ' + r.cleaned + ' 张' : '');
  } catch (e) { return '；缩略图失败：' + (e && e.message || e); }
}

function createContext() {
  const ctx = { items: store.loadItems(), state: store.loadSourceState(), inflight: new Set(), dirty: false, lastPublish: 0 };
  ITEMS = ctx.items;   // 今日看点头条配图用（取 enrich 记下的分享图地址）
  const seeded = seedFromDataFiles(ctx.items);
  if (seeded) { log('从旧版数据文件导入 ' + seeded + ' 条到条目库'); store.saveItems(ctx.items); }
  return ctx;
}

/**
 * 后台补全 Google News 条目的原文地址与摘要（见 enrich.js）。不阻塞本轮：上一轮没跑完或间隔不足 5 分钟就跳过；
 * 补到内容后标记待发布，下一轮发布时顺带翻译新摘要。
 */
function startEnrich(ctx) {
  if (ctx.enriching || Date.now() - (ctx.lastEnrich || 0) < enrich.RUN_GAP_MS) return;
  ctx.lastEnrich = Date.now();
  let shown;
  /* 动态页正在展示的条目标 view：摘要缺失或过短的也补；复核提醒与法规时间线只显示标题，只补 Google News 条目 */
  /* 海外观点的帖子与博客不补全（帖子没有摘要，抓网页只会拿到「did:… 正文」，2026-11-18） */
  /* 2026-12-18 TR1218：按发布实际用的视图（publish.workerViews）：只在发布视图里的卡片原来补不到原文（简述、完整标题）；人工条目本身不在条目库、也已去掉，不抓 */
  try { const V = workerViews(ctx.items, Date.now()); shown = V.shown.filter(s => !s.expert).map(s => Object.assign({}, s, { view: true }, s.kind === 'news' || s.kind === 'safety' ? { lede: true } : {})).concat((V.hotIds || []).map(id => ({ id, titleOnly: true, lede: true }))).concat(buildReview(ctx.items, Date.now(), loadTranslations()).candidates, buildLawNews(ctx.items, Date.now(), loadTranslations()).candidates).concat(require('./publish').archPending(ctx.items, 6)); }   // archPending：往期里还停在谷歌新闻跳转页的，每轮补几条（2026-12-30 OV1230）

  catch (e) { log('原文补全：计算待补条目出错：' + (e && e.message || e)); return; }
  ctx.enriching = enrich.runEnrich(ctx.items, shown, ctx).then(r => {
    ctx.enrichStats = Object.assign({ at: new Date().toISOString() }, r);
    if (r.done) {
      ctx.dirty = true;
      store.saveItems(ctx.items);
      log('原文补全：处理 ' + r.done + '，取到简介 ' + r.ok + '，正文首段 ' + r.body + '，无可用摘要 ' + r.none +
        '，被拦截 ' + r.blocked + '，失败 ' + r.error + (r.left ? '，待补 ' + r.left : '') +
        (r.lede && r.lede.done ? '；简述补长 ' + r.lede.done + '（导语 ' + (r.lede.ok || 0) + '，正文 ' + (r.lede.body || 0) + '，不够长 ' + (r.lede.short || 0) + '，取不到 ' + ((r.lede.none || 0) + (r.lede.blocked || 0) + (r.lede.error || 0)) + (r.lede.left ? '，待补 ' + r.lede.left : '') + '）' : ''));
    }
    if (r.pauseReason) log('原文补全暂停 1 小时：' + r.pauseReason);
  }).catch(e => log('原文补全出错：' + (e && e.message || e))).finally(() => { ctx.enriching = null; });
}

/** 一轮：处理手动刷新请求 → 抓到期信源 → 需要时发布 → 补跑到点的定时任务 */
async function tick(ctx, opts) {
  opts = opts || {};
  const now = Date.now();
  const trig = store.readJSON(store.F.trigger, null);
  if (trig) {
    try { require('fs').unlinkSync(store.F.trigger); } catch (e) {}
    SOURCES.forEach(s => { if (ctx.state[s.id]) ctx.state[s.id].nextFetchAt = null; });
    log('收到手动刷新请求（' + (trig.by || 'unknown') + '），全部信源设为立即到期');
  }
  const due = dueSources(SOURCES, ctx.state, now, ctx.inflight).slice(0, opts.all ? SOURCES.length : BATCH);
  if (due.length) {
    PH.set('fetch', due.map(s => s.id));   // 卡在抓取时看得出是哪几个信源
    const runs = await collectMany(due, ctx.state, ctx.items, {
      concurrency: CONCURRENCY, inflight: ctx.inflight, force: opts.force,
      onRun: run => { store.appendRun(run); store.saveSourceState(ctx.state); },
    });
    const created = runs.reduce((n, r) => n + r.created + r.revised, 0);
    const failed = runs.filter(r => r.status === 'failed');
    const nm = runs.filter(r => r.status === 'not-modified').length;
    log('抓取 ' + runs.length + ' 个信源：新增/修订 ' + created + '，304 未变化 ' + nm + '，失败 ' + failed.length +
      (failed.length ? '（' + failed.map(r => r.source + ': ' + r.error).join('；') + '）' : ''));
    if (created) ctx.dirty = true;
    store.saveItems(ctx.items);
  }
  if (opts.enrich && process.env.ENRICH !== 'off') startEnrich(ctx);
  /* 榜单换了排名算法：部署后第一轮就用快照重算，推荐榜不用空等到下一个定时点（2026-12-28 RK1228）；每个进程只试一次 */
  if (!opts.skipJobs && !ctx.boardRedo) {
    ctx.boardRedo = true;
    try { const s = await require('./board').redoIfOld({ log }); if (s) log(s); } catch (e) { log('榜单按新算法重算失败（等下一个定时点）：' + (e && e.message || e)); }
  }
  for (const job of JOBS) {
    if (opts.skipJobs) break;
    if (job.enabled && !job.enabled()) continue;   // 开关关着的任务（llm-merge）：不运行、不记 jobs.json
    const jobs = store.readJSON(store.F.jobs, {}) || {};
    const slot = lastSlot(job, now);
    const lastRun = jobs[job.name] ? new Date(jobs[job.name].at).getTime() : 0;
    if (lastRun >= slot) continue;
    /* 从没运行过的周任务，若已有结果文件则不急于补跑 */
    if (!lastRun && job.name === 'candidates' && store.readJSON(store.F.candidates, null)) { jobs[job.name] = { at: new Date(now).toISOString(), result: '已有结果，跳过首次补跑' }; store.writeJSON(store.F.jobs, jobs); continue; }
    let result;
    PH.set('job:' + job.name);
    try { result = await job.run(ctx); } catch (e) { result = '失败：' + (e && e.message || e); }
    jobs[job.name] = { at: new Date().toISOString(), result };
    store.writeJSON(store.F.jobs, jobs);
    store.saveSourceState(ctx.state);
    store.saveItems(ctx.items);
    log('定时任务 ' + job.name + '：' + result);
  }
  if (process.env.AIHOT_HOT === 'on' && Date.now() - (ctx.lastAihotHot || 0) >= require('./daily').AIHOT_GAP) {
    ctx.lastAihotHot = Date.now();
    PH.set('aihot');
    try { const n = await require('./daily').refreshAihot(); log('AIHOT 热点：' + n + ' 个话题' + dailyRun()); }
    catch (e) { log('AIHOT 热点读取失败（沿用上次结果）：' + (e && e.message || e)); }
  }
  if (ctx.dirty || opts.publish || Date.now() - ctx.lastPublish >= PUBLISH_EVERY_MS) {
    /* 发布前为要显示的英文条目补中文标题与简介（失败不影响发布，页面回退显示英文） */
    let V0 = null;   // 这一轮的视图（翻译和 AI 生成共用，2026-12-09）
    if (process.env.TRANSLATE !== 'off') {
      try {
        /* 送译按发布实际用的视图（2026-12-18 TR1218，见 publish.workerViews）：条目库并上人工补录条目，和 publish() 写出去的同一份，人工条目本身不送；
           另有报道（alsoTr）里已有人工卡片下的，12-11 晚另算的 manualAlsoTr、12-12 的 manualAlsoSafe 随之去掉 */
        const V = V0 = workerViews(ctx.items, Date.now()), shown = V.shown.concat(V.hotTr || [], V.alsoTr || [], buildReview(ctx.items, Date.now(), loadTranslations()).candidates, buildLawNews(ctx.items, Date.now(), loadTranslations()).candidates);
        PH.set('translate');
        const tr = await translateItems(shown);
        /* 没翻的原因（没密钥、本机运行、到上限、暂停中）变了才记一次日志，不每轮刷（2026-12-06） */
        if (!tr.enabled) { const why = blockedText(tr); if (ctx.trWarned !== why && tr.pending) { log(why + '：' + tr.pending + ' 条外文条目暂显示原文'); ctx.trWarned = why; } }
        else {
          ctx.trWarned = '';
          if (tr.translated || tr.failed || tr.stopped) log('翻译外文条目（' + tr.engine + '）：新增 ' + tr.translated + '，失败 ' + tr.failed + (tr.rejected ? '（其中被拒 ' + tr.rejected + '）' : '') + '，送出 ' + tr.chars + ' 字符' + trTok(tr.tokens) +
            (tr.pending ? '，留待下轮 ' + tr.pending : '') + (tr.skipped ? '，一天内不再试 ' + tr.skipped : '') + (tr.stopped ? '（已暂停：' + tr.stopped + '）' : '') +
            (tr.usage ? '；本月已用 ' + tr.usage.used + ' / 上限 ' + tr.usage.limit + (tr.usage.unit === 'tokens' ? ' token' : ' 字符') : ''));
        }
        /* 中文条目译成英文（2026-11-27 白皮书 / 安全动态 / 治理动态英文版）：同一份视图里中文的标题、摘要、推荐理由；有缓存的不再请求，范围看 .env 的 EN_ITEMS。
           当前列表在前，往期存档里还没有英文的只送标题（2026-11-28 加往期；2026-12-06 往期只送标题） */
        const enT = enTexts(V).concat(archTexts());
        if (enT.length) PH.set('english');
        if (enT.length) { const er = await toEnglish(enT); if (er.translated || er.stopped || er.failed || er.rejected) log('条目英文译文（' + er.engine + '）：新增 ' + er.translated + (er.failed || er.rejected ? '，不合格 ' + er.failed + '，被拒 ' + er.rejected : '') + '，送出 ' + er.chars + ' 字符' + trTok(er.tokens) + (er.pending ? '，留待下轮 ' + er.pending : '') + (er.skipped ? '，一天内不再试 ' + er.skipped : '') + (er.stopped ? '（已暂停：' + er.stopped + '）' : '')); }
      } catch (e) { log('翻译出错：' + (e && e.message || e)); }
    }
    /* 安全动态的 AI 事件综述与相关法规（2026-12-09，见 aigen.js）：翻译之后、发布之前生成，发布时挂到卡片上；每轮有上限，出错、超额不影响发布。
       只在公网服务（或 AIGEN=on）且配了 DeepSeek 密钥时生成；不生成的原因变了才记一次日志 */
    {
      const aigen = require('./aigen'), why = aigen.blocked();
      if (why) { if (ctx.aiWarned !== why && why !== 'local') { log(aigen.BLOCKED_TEXT[why] || why); ctx.aiWarned = why; } }
      else {
        ctx.aiWarned = '';
        PH.set('aigen');
        /* 卡片按发布实际用的视图、去掉人工卡片（2026-12-18 TR1218，workerViews.aiSafety）：只在发布视图里的卡片原来不生成综述与相关法规 */
        let V = null;
        try { V = V0 || workerViews(ctx.items, Date.now()); const r = await aigen.run(V.aiSafety, ctx.items, { gov: V.aiGov }); if (r.line) log(r.line); }
        catch (e) { log('AI 生成出错：' + (e && e.message || e)); }
        /* 内容概述（2026-12-30 OV1230，见 outline.js）：原文国内可能打不开、没有综述、摘要又短的卡片；最多 90 秒，出错不影响发布 */
        try {
          const { govShown } = require('./mobile'), O = require('./outline'), cur = V ? V.safety.concat(V.aiGov.filter(govShown)) : [], have = new Set(cur.map(c => c.url));
          const list = cur.concat(require('./publish').outlineArchive(Date.now()).filter(c => !have.has(c.url)));
          O.attach(list); aigen.attach(list, true);   // 已有概述、综述的不再写
          const r = await O.run(list, { L: aigen.ledger() }); if (r.line) log(r.line);
        } catch (e) { log('内容概述出错：' + (e && e.message || e)); }
      }
    }
    PH.set('publish');
    const { result, health } = publish(ctx.items, ctx.state);
    ctx.dirty = false; ctx.lastPublish = Date.now();
    log('发布视图 ' + JSON.stringify(result) + '，源健康 ' + health.summary.ok + '/' + health.summary.total + ' 正常' + dailyRun());
    /* 漏洞类卡片的「怎么办」取数（2026-12-23 WL1223 B1，见 vulnfix.js）：发布之后跑，不拖慢发布；限时限次、两轮之间至少隔 10 分钟，缓存在 state/vulnfix.json。
       取到新数据时下一轮重新发布挂上；出错沿用上次结果。只在公网服务（或 VULNFIX=on）跑，本机和测试不发外部请求 */
    const vfOn = String(process.env.VULNFIX || '').toLowerCase();
    if (vfOn !== 'off' && (vfOn === 'on' || /^(1|true|yes|on)$/i.test(process.env.PUBLIC_MODE || ''))) {
      PH.set('vulnfix');
      try { const r = await require('./vulnfix').run(); if (r.line) log(r.line); if (r.changed) ctx.dirty = true; }
      catch (e) { log('漏洞「怎么办」取数出错（沿用上次结果）：' + (e && e.message || e)); }
    }
  }
  PH.beat({   // 一轮结束：心跳（阶段记为 idle）
    pid: process.pid, beat: new Date().toISOString(), lastPublish: ctx.lastPublish ? new Date(ctx.lastPublish).toISOString() : null,
    inflight: [...ctx.inflight], items: ctx.items.size, enrich: ctx.enrichStats || null,
    nextDue: SOURCES.filter(s => s.enabled !== false).map(s => ctx.state[s.id] && ctx.state[s.id].nextFetchAt).filter(Boolean).sort()[0] || null,
  });
}

/** 常驻循环 */
async function runWorker() {
  const holder = store.acquireLock('worker');
  if (holder) { log('已有采集进程在运行（pid ' + holder.pid + '），本进程退出'); process.exit(2); }
  PH.set('start');
  const ctx = createContext();
  log('采集进程启动 pid=' + process.pid + '，信源 ' + SOURCES.length + ' 个，条目库 ' + ctx.items.size + ' 条');
  const stop = () => { log('采集进程退出'); store.saveSourceState(ctx.state); store.saveItems(ctx.items); store.releaseLock(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  process.on('disconnect', stop); // 父进程（server.js）退出
  /* 安全洞察图谱（2026-12-12）：启动时先按现有数据生成一次——首次部署时服务器上还没有 data/graph.json，不等下一次近日看点重算；输入没变时直接跳过 */
  { const g = graphRun(); if (g) log('启动时' + g.replace(/^；/, '')); }
  let busy = false;
  const loop = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick(ctx, { enrich: true });
      const n = PH.ok();   // 一轮跑完：连续出错清零（2026-12-15 LE1215）
      if (n) log('本轮恢复正常（此前连续出错 ' + n + ' 轮）');
    } catch (e) {
      const n = PH.fail(e);   // 写进 worker.json 的 lastError / errorsInRow，/api/status 看得到，不用 ssh 看日志
      log('本轮出错（连续第 ' + n + ' 轮，阶段 ' + (PH.get().phase || '?') + '）：' + (e && e.stack || e));
    }
    finally { busy = false; }
  };
  await loop();
  PH.set('heal');
  await healDigest(ctx);
  /* 往期更正（2026-12-28 WK1228）：weekly-fix.js 里写明的几处，改过的期不再改 */
  try { const ids = require('./weekly-fix').run(log); if (ids.length) log('每周要点往期更正后重新配图' + await thumbsRun(ctx, ids)); }
  catch (e) { log('每周要点往期更正出错：' + (e && e.message || e)); }
  PH.set('idle');
  /* 每周要点英文版（2026-11-22）：启动时给还没有英文的往期补上（已译过的只查缓存）；不等它，失败不影响采集 */
  require('./digest').enrichEnAll(ctx.items).then(r => { if (r.changed) log('每周要点英文版：' + r.issues + ' 期补译 ' + r.changed + ' 条'); })
    .catch(e => log('每周要点英文版失败：' + (e && e.message || e)));
  setInterval(loop, TICK_MS);
}

/* 本周周报按现行收录规则复查（2026-11-09）：周报每周一生成后不再变，收录规则后来收紧时（如多话题辟谣合集不收），
   已生成的本期里可能还留着按新规则该排除的条目。启动时（每次部署都会重启）检查本期，有就按新规则重做本期
   （同一周重做会覆盖本期，榜单对比基准不变），再重新整理三件事与配图 */
async function healDigest(ctx) {
  try {
    const dg = require('./digest'), { isRumorRoundup } = require('./parse');
    const s = dg.lastWeek(Date.now()).start;
    const id = s.getFullYear() + '-' + String(s.getMonth() + 1).padStart(2, '0') + '-' + String(s.getDate()).padStart(2, '0');
    const d = store.readJSON(require('path').join(dg.DIR, id + '.json'), null);
    if (!d) return;
    const bad = [].concat(d.lead || [], d.news || [], d.safety || []).filter(x => isRumorRoundup(x.title) || isRumorRoundup(x.titleZh));
    /* 已发布的这一期按它原来的规则（leadRule）重做 / 重选，不借启动自检换成新规则 */
    const rule0 = Math.min(dg.LEAD_RULE, Math.max(4, d.leadRule || 0));
    if (bad.length) {
      dg.buildDigest(Date.now(), { rule: rule0 });
      log('每周要点第 ' + id + ' 期按现行收录规则重做（去掉 ' + bad.length + ' 处：' + bad[0].title.slice(0, 30) + '…）' + await thumbsRun(ctx, [id]));
      return;
    }
    /* 三件事选题规则改了（2026-11-13：事件或漏洞 + 安全动态 + 治理）：规则 1 选的本期只重选三件事，各栏不动；新选上的条目补看点与配图。
       2026-11-15 改成五件事（规则 3）后不重选已发布的期（relead 只做规则 1 → 2），第 1–6 期保持三件事 */
    if (dg.relead(d)) {
      store.writeJSON(require('path').join(dg.DIR, id + '.json'), d);
      log('每周要点第 ' + id + ' 期按新规则重选三件事：' + d.lead.map(e => (e.label || (e.kind === 'gov' ? '治理' : '安全')) + '·' + String(e.titleZh || e.title).slice(0, 20)).join(' / ') + await thumbsRun(ctx, [id]));
      return;
    }
    /* 大事记必选：本期有该进几件事、却不在里面的大事记事件（含本期生成后才收录的），重选本期几件事；
       各栏与榜单不动，原来就在里面的保留配图与看点，新选上的补看点、英文与配图。重选后都记了 ic，下次启动不会再重选 */
    const miss = dg.missingIc(d);
    if (miss.length) {
      dg.reselect(d, dg.LEAD_N, rule0);
      store.writeJSON(require('path').join(dg.DIR, id + '.json'), d);
      log('每周要点第 ' + id + ' 期补进大事记事件（' + miss.join('、') + '）重选几件事：' + d.lead.map(e => (e.label || (e.kind === 'gov' ? '治理' : '安全')) + (e.ic ? '[大事记]' : '') + '·' + String(e.titleZh || e.title).slice(0, 20)).join(' / ') + await thumbsRun(ctx, [id]));
    }
  } catch (e) { log('复查本周每周要点出错：' + (e && e.message || e)); }
}

/** 一次性运行（命令行）：抓取到期（或全部）信源并发布 */
async function runOnce(opts) {
  const holder = store.acquireLock('cli');
  if (holder) return { delegated: true, holder };
  try {
    const ctx = createContext();
    if (opts.all) SOURCES.forEach(s => { if (ctx.state[s.id]) ctx.state[s.id].nextFetchAt = null; });
    await tick(ctx, { all: true, force: opts.force, publish: true, skipJobs: !opts.jobs });
    return { delegated: false, ctx };
  } finally { store.releaseLock(); }
}

module.exports = { runWorker, runOnce, tick, createContext, JOBS, lastSlot, healDigest, _PH: PH };
