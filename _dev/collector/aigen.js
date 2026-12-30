'use strict';
/**
 * 安全动态的 AI 生成：调度、缓存与记账。
 *   事件综述（ai-brief.js）：当前列表里来源 ≥3 的事件。报道组合变了、且离上次生成满 6 小时才重做；每轮最多 6 件，同时最多 2 件。
 *   相关法规（ai-laws.js）：当前列表里还没配过的卡片，每 10 张一批，每轮最多 3 批；标题命中宣传 / 获奖类关键词的直接记 0 部、不调模型。
 *   只给上线后的当前列表生成，往期不回填；生成的结果随卡片进往期（publish archSlim）。
 *   worker 每次发布前（翻译之后）调 run()；publish 调 attach() 把缓存里的结果挂到卡片上（aiBrief、aiLaws）。
 *   出错、超额、校验不过 → 卡片照原样（法规回落到关键词 related）；同一组报道不合格过的，满 6 小时带上次的原因再试一次，再不过就等报道组合变了（12-09）。
 *   用量记在 state/llm-usage.json（按北京时间的月、按功能，计费量 = 未命中缓存的输入 + 输出）：新功能每月总额 500 万 token，综述 210 万、法规 150 万、内容概述 45 万（2026-12-30）；
 *   2026-12 的账本先记上 12-08 三次试算的 246,324（trial 项）。换月时上个月的总量与各功能明细存进 history["YYYY-MM"]（月报用）。
 *   一轮最长约 5 分钟（ROUND_MS + GRACE_MS）：请求超时截到 deadline，过了点不重发、不重试，发布不会被 DeepSeek 挂起拖住。
 *   综述和卡片现状对不上（briefFits：拆开了错并的报道、来源掉到 3 个以下）就不挂，往期沿用上一版时也按这条。
 *   只在公网服务（PUBLIC_MODE=1）或 AIGEN=on 时生成；AIGEN=off 一律不生成；没有 DEEPSEEK_API_KEY 不生成（与翻译同规矩，本机预览不调用）。
 * 治理动态：run 的 opts.gov 是近 7 天、来源 ≥3 的治理卡片，只做事件综述、排在安全动态后面，不配相关法规；publish 用 attach(news, true) 挂上。
 * 人工补录的安全动态卡片（2026-12-29 BF1229）也走 opts.gov：只写事件综述，不配相关法规。
 * 缓存：state/ai-brief.json、state/ai-laws.json，按卡片原文网址存；不在当前列表、且 30 天没更新的删掉（往期里的结果已随卡片存下）。
 */
const path = require('path');
const fs = require('fs');
const store = require('./store');
const T = require('./translate');
const llm = require('./llm'), B = require('./ai-brief'), LW = require('./ai-laws');

const FILE = {
  brief: process.env.AI_BRIEF_FILE || path.join(store.STATE_DIR, 'ai-brief.json'),
  laws: process.env.AI_LAWS_FILE || path.join(store.STATE_DIR, 'ai-laws.json'),
  usage: process.env.LLM_USAGE_FILE || path.join(store.STATE_DIR, 'llm-usage.json'),
};
const H = 3600e3;
const REDO_MS = 6 * H;              // 报道组合变了，离上次生成满 6 小时才重做（试算推算：每件约 2.3 次）
const ERR_RETRY_MS = H;             // 网络出错（重发两次后仍失败）：1 小时后再试
const FAIL_TRIES = 2;               // 同一组报道验不过：满 6 小时带上次的原因再试 1 次，共 2 次，再不过就停
const BRIEF_PER_ROUND = 6, BRIEF_CONC = 2, LAW_BATCHES_PER_ROUND = 3, LAW_TRIES = 2;
const ROUND_MS = 4 * 60e3;          // 一轮最多花 4 分钟：到点不再开始新的调用
const GRACE_MS = 60e3;              // 已开始的调用最多再等 1 分钟：deadline = 开始 + ROUND_MS + GRACE_MS，请求超时截到 deadline，过了点不重发、不重试
const MIN_SOURCES = 3, KEEP_DAYS = 30, MAX_REPORTS = 10;
/* 综述的生成版本（缓存条目的 v；没有 v 的是 1）。校验或选报道的规则改了就加 1：旧版本的综述下一轮就重做（不等 6 小时，报道没变也重做），
   重做前旧综述照挂；重做验不过的，旧综述撤下（它就是按旧规则写的，有已知问题），这组报道满 6 小时带上次的原因再试一次，再不过就停（12-09，FAIL_TRIES）。网络出错、本轮时间到的不算重做过，旧综述照挂、1 小时后再试。
   v2：非当事方的社交账号不给模型（buildReports）、via 和第一个分句里的自引、latest 写成报道本身。
   综述对象自己也存 v（pack 的 meta，A2b）：publish mergeArchive 沿用上一版往期卡片的综述时只认当前版本，免得重做验不过撤下的旧综述又被往期带回来 */
const BRIEF_V = 2;
/* 校验规则的批次（2026-12-25 BR1225）：放宽或改了校验后换一个值。按旧批次验不过、已经停了的，照新规则重新算起（满 6 小时再试，共 FAIL_TRIES 次）；合格的、跳过的不动，不像 BRIEF_V 那样全部重做 */
const RULE_V = '2026-12-29b';   // b：小毛病由程序改（BF1229，见 ai-brief.js dropSelf、dropQuotes、validate 的 last）
/* 一次性重做：按 12-10 的新提示词和校验重做一次，只重做有问题的那一部分——
   #27 #28 #33 只重做相关法规（#28 的综述是好的，不动），#35 只重做综述。
   模型给了结果（不论合格与否）就在缓存条目上记 redo: REDO_ONCE.id，之后再发布、重启都不再做；网络出错、本轮时间到的不算做过，1 小时后再试。
   新生成的不合格（综述还包括「不是同一事件」「信息不足」）：保留旧版，原因记进 redoFail（/api/status 的 lastFails 能看到）。
   卡片已滑出当前列表的不做（往期里留着旧版）；用量照常记账。
   第 2 批：只重做 #35 的综述。第 1 批重做出来的 latest 写成「该报道称，……」，网站又加了「据……称」；
   ai-brief.js 加了句首检查（SELF_SRC_ZH / EN）后再做一次。换了 id，缓存里记着第 1 批 id 的 #35 会再做一次；相关法规这批不做（laws 为空），#27 #28 #33 不受影响。
   第 1 批（id 2026-12-10，12-10 15:54 上线）：#35 只重做综述（标题漏了靶场配置失误）；#27 #28 #33 只重做相关法规——
   https://www.ithome.com/1/037/345.htm（#27「高风险」写错）、https://www.cbc.ca/news/canada/doordash-cyberattack-personal-info-accessed-9.7447175（#28 假定了加州）、
   https://xz.aliyun.com/news/93582（#33 配了网络安全法）。 */
const REDO_ONCE = {
  id: '2026-12-10b',
  brief: ['https://mp.weixin.qq.com/s?__biz=MjM5Njc3NjM4MA==&mid=2651143467&idx=1&sn=3b810d07eca89f4f9bc4d6db058bdab4'],   // #35 AISI 靶场：latest 写了「该报道称」
  laws: [],
};
/* 12-08 三次试算（服务器只读，aibrief-trial*.out 的 usage 合计）：上线时记进 12 月账本 */
const TRIAL = { month: '', input: 0, cacheHit: 0, output: 0, billed: 0, calls: 0, fails: 0, note: '' };
/* 12-09 法规向导标签试算（服务器只读，guide-trial1.out 的 usage；107 部里 106 部送模型、11 次调用）：记进 12 月账本的 guide 项 */
const GUIDE_TRIAL = { month: '', input: 0, cacheHit: 0, output: 0, billed: 0, calls: 0, fails: 0, note: '' };

/* 12-22、12-23 每周要点分类与摘要试跑两次（服务器只读，wl-trial-1a.out、wl-trial-1.out 的合计）：单独一项，不占 weekly 的分项上限 */
const WEEKLY_TRIAL = { month: '2026-12', input: 50257, cacheHit: 20864, output: 8109, billed: 37502, calls: 31, fails: 9, note: '12-23 每周要点摘要试跑 2 次（服务器只读）' };

/* ---------- 开关 ---------- */
/** 不生成的原因：'' 可以生成；'off' AIGEN=off；'local' 本机运行（没有 PUBLIC_MODE=1 也没有 AIGEN=on）；'nokey' 没配 DEEPSEEK_API_KEY */
function blocked() {
  const a = String(T.envValue('AIGEN') || '').toLowerCase();
  if (a === 'off') return 'off';
  if (a !== 'on' && !/^(1|true|yes|on)$/i.test(process.env.PUBLIC_MODE || '')) return 'local';
  if (!T.envValue('DEEPSEEK_API_KEY')) return 'nokey';
  return '';
}
const BLOCKED_TEXT = { off: 'AIGEN=off，不生成', local: '本机运行，不生成（PUBLIC_MODE=1 或 AIGEN=on 才生成）', nokey: '没有 DEEPSEEK_API_KEY，不生成' };

/* ---------- 账本 ---------- */
function seedTrial(j) {
  if (llm.monthBJ() !== TRIAL.month) return j;
  if (j && j.month && j.month !== TRIAL.month) return j;   // 别的月份的账本：交给 llm.ledger 换月（存进 history），不在这里覆盖
  if (!j) j = { month: TRIAL.month, features: {} };
  j.features = j.features || {};
  if (!j.features.trial) { const t = Object.assign({}, TRIAL); delete t.month; j.features.trial = t; }
  if (!j.features.guide) { const t = Object.assign({}, GUIDE_TRIAL); delete t.month; j.features.guide = t; }
  if (!j.features.weeklyTrial) { const t = Object.assign({}, WEEKLY_TRIAL); delete t.month; j.features.weeklyTrial = t; }
  return j;
}
let LEDGER = null;
function ledger() {
  if (!LEDGER) LEDGER = llm.ledger({ load: () => seedTrial(store.readJSON(FILE.usage, null)), save: l => store.writeJSON(FILE.usage, l) });
  return LEDGER;
}
/** /api/status 用：本月已用、上限、各功能。
 *  每次按文件现读：调用模型、记账的是 worker 进程，/api/status 在 server.js 进程里；
 *  ledger() 单例只在第一次读文件，之后看不到 worker 写进去的用量，所以这里另起一个只读的账本（不给 save），不复用单例 */
function usageSummary() {
  const L = llm.ledger({ load: () => seedTrial(store.readJSON(FILE.usage, null)) }), snap = L.snapshot(), f = snap.features || {};
  /* failBy（2026-12-10）：不合格卡在哪几条规则，第一遍、重试各给次数最多的 10 项（只有规则名和次数，不带原文） */
  const feat = k => ({ used: f[k] ? f[k].billed : 0, cap: L.cap(k), calls: f[k] ? f[k].calls : 0, fails: f[k] ? f[k].fails : 0, failBy: llm.topFails(f[k] && f[k].failBy, 10) });
  /* 验不过的综述（12-09 AISecSight）：failing = 当前没解除的 failSig 条数；lastFails = 最近 3 条（卡片网址、时间、第几次、校验原因前 120 字），不用 ssh 也能看到为什么没通过 */
  /* 一次性重做没通过、保留旧版的（redoFail，2026-12-10）也列进来 */
  /* 只数当前列表里的（缓存的 cur，2026-12-29 BF1229）：滑出列表的记录要 30 天才清，原来也算进来，「failing 5」里页面上其实一张都没缺。
     failing = 页面上现在缺综述的；failingOld = 新一版没通过、页面上还挂着上一版的 */
  const bj = readCache(FILE.brief), curU = Array.isArray(bj.cur) ? new Set(bj.cur) : null;
  const fails = Object.entries(bj.items).filter(([u, e]) => e && (e.failSig || e.redoFail) && (!curU || curU.has(u))).sort((a, b) => String(b[1].redoTried || b[1].tried || '').localeCompare(String(a[1].redoTried || a[1].tried || '')));
  const brief = Object.assign(feat('brief'), { failing: fails.filter(([, e]) => !e.brief).length, failingOld: fails.filter(([, e]) => e.brief).length, lastFails: fails.slice(0, 3).map(([url, e]) => Object.assign({ url, at: e.redoTried || e.tried || '', fail: String(e.redoFail || e.fail || '').slice(0, 120) }, e.redoFail ? { redo: true } : { n: e.failN || 1 })) });
  /* 相关法规的 lastFails（2026-12-10）：配不出的卡片（fail）和一次性重做没通过、保留旧版的卡片（redoFail） */
  const lf = Object.entries(readCache(FILE.laws).items).filter(([, e]) => e && (e.fail || e.redoFail)).sort((a, b) => String(b[1].redoTried || b[1].tried || '').localeCompare(String(a[1].redoTried || a[1].tried || '')));
  const laws = Object.assign(feat('laws'), { failing: lf.length, lastFails: lf.slice(0, 3).map(([url, e]) => Object.assign({ url, at: e.redoTried || e.tried || '', fail: String(e.redoFail || e.fail || '').slice(0, 120) }, e.redoFail ? { redo: true } : { n: e.tries || 1 })) });
  /* 同一事件合并（llm-merge.js，2026-12-10）：合并、复核的用量和分项上限，开关、最近一轮的计数（不带条目原文）。
     LLM_MERGE=off 且本月没用过时不出现这两项（off 时接口和没有这项功能时逐字节一样） */
  let mergeShadow = null, mergeOff = true; try { const lm = require('./llm-merge'); mergeOff = lm.mode() === 'off'; mergeShadow = lm.summary(); } catch (e) { mergeShadow = { error: String(e && e.message || e).slice(0, 120) }; }
  const mm = mergeOff && !f.merge && !f.mergeReview ? {} : { merge: Object.assign(feat('merge'), mergeShadow), mergeReview: feat('mergeReview') };
  /* 内容概述（2026-12-30 OV1230）：各种结果的条数、最近没写成的 */
  let ou = {}; try { ou = require('./outline').summary(); } catch (e) { ou = { error: String(e && e.message || e).slice(0, 120) }; }
  return Object.assign({ month: snap.month, used: L.used(), limit: L.total(), brief, laws, outline: Object.assign(feat('outline'), ou) }, mm, { guide: f.guide ? f.guide.billed : 0, trial: f.trial ? f.trial.billed : 0, model: llm.dsModel(), blocked: blocked() || undefined });
}

/* ---------- 缓存 ---------- */
const readCache = f => { const j = store.readJSON(f, null); return j && j.items && typeof j.items === 'object' ? j : { v: 1, items: {} }; };
const writeCache = (f, j) => store.writeJSON(f, j, false);
const fnv = s => require('./ev').itemId(s);
/** 报道组合的签名：给模型的那几篇的网址（排序后） */
const sigOf = reports => fnv(reports.map(r => r.url).sort().join('\n'));
function prune(j, keepUrls, now) {
  for (const [u, e] of Object.entries(j.items)) {
    const t = Date.parse((e && (e.at || e.tried)) || '') || 0;
    if (!keepUrls.has(u) && now - t > KEEP_DAYS * 864e5) delete j.items[u];
  }
}

/* ---------- 条目库里的那篇（摘要、译文、信源等级） ---------- */
function moreOf(items) {
  const byUrl = new Map();
  for (const it of (items && items.values ? items.values() : [])) for (const u of [it.url, it.origUrl]) if (u && !byUrl.has(u)) byUrl.set(u, it);
  const TR = T.load(), EN = T.loadEn(), tierOf = require('./publish')._tier.tierOf;
  const zhOf = it => T.lookup(TR, it.id, it.titleFull ? Object.assign({}, it, { title: it.titleFull }) : it) || T.lookup(TR, it.id, it) || {};
  return url => {
    const it = byUrl.get(url);
    if (!it) return { tier: tierOf({ url }) };   // 往期卡片的另有报道没存 tier：按网站同一规则现算
    const title = it.titleFull || it.title, zh = T.isZh(title), z = zh ? {} : zhOf(it);
    return { tier: tierOf(it), title, date: it.date, summary: it.summary || '', titleZh: z.title || '', summaryZh: z.summary || '',
      titleEn: zh ? T.enLookup(EN, title) : '', summaryEn: zh && it.summary ? T.enLookup(EN, it.summary) : '' };
  };
}

/* ---------- 英文来源名（接口用；同页面 srcName 的主要规则：SRC_EN、公众号） ---------- */
const SRC_EN = { at: -1, map: {} };
/** 从页面源码读来源英文名：第一张表加后面所有 Object.assign(SRC_EN, {…}) 的补表（2026-12-24 TX1224：原来只读第一张，12-13、12-20 补的网易、安全牛等读不到）；手机版白皮书搜索也用 */
function srcEnTable(html) {
  const a = html.indexOf('\nconst SRC_EN = {'), b = a < 0 ? -1 : html.indexOf('};', a), objs = [];
  if (b < 0) return {};
  objs.push(html.slice(html.indexOf('{', a), b + 1));
  for (const re = /\nObject\.assign\(SRC_EN, (\{[^\n]*?\})\);/g; ;) { const m = re.exec(html); if (!m) break; objs.push(m[1]); }
  return Object.assign({}, ...objs.map(o => new Function('return ' + o)()));
}
function srcEnMap() {
  const file = path.join(store.ROOT, 'ai-law-explorer.html');
  try {
    const st = fs.statSync(file);
    if (st.mtimeMs !== SRC_EN.at) {
      SRC_EN.map = srcEnTable(fs.readFileSync(file, 'utf8'));
      SRC_EN.at = st.mtimeMs;
    }
  } catch (e) { /* 页面读不到：英文出处照中文名 */ }
  return SRC_EN.map;
}
function srcEn(name) {
  const M = srcEnMap(), s = String(name || ''); let m;
  if (M[s]) return M[s];
  if ((m = /^公众号[：:](.+)$/.exec(s))) return 'WeChat: ' + (M[m[1]] || m[1]);
  if ((m = /^(.+?)（(X|Bluesky|LinkedIn)）$/.exec(s)) && M[m[1]]) return M[m[1]] + ' (' + m[2] + ')';
  return '';
}

/* ---------- 综述和卡片对不对得上 ---------- */
/**
 * 综述和卡片现状对得上才挂：综述引用的每篇报道都还在这张卡片里（主条目 + 另有报道），且卡片仍有 ≥3 个不同来源。
 * 拆开错并的卡片（publish 的 NOT_SAME）、来源掉到 3 个以下的，旧综述不挂（发布时 attach、往期沿用上一版时都按这条）；
 * 只是新增了报道的（引用的仍都在）照旧挂，等 6 小时后重做。法规按主条目的标题和摘要配，不受影响
 */
function briefFits(card, b) {
  if (!card || !B.packOk(b) || B.distinctSources(card) < MIN_SOURCES) return false;
  const urls = new Set([card.url, card.origUrl].concat((card.also || []).filter(a => a && !a.nb).map(a => a.url)).filter(Boolean));   // nb：后来定为不参与综述的综合报道，引用了它的旧综述撤下、马上重做（2026-12-28）
  return b.refs.every(r => urls.has(r.u));
}

/* ---------- 一轮 ---------- */
async function pool(arr, n, fn) { let i = 0; const go = async () => { while (i < arr.length) { const k = i++; await fn(arr[k], k); } }; await Promise.all(Array.from({ length: Math.min(n, arr.length) }, go)); }
let LAWS = { at: -1, list: [] };
function lawCatalog() {
  const file = path.join(store.ROOT, 'ai-law-explorer.html');
  const st = fs.statSync(file);
  if (st.mtimeMs !== LAWS.at) LAWS = { at: st.mtimeMs, list: (require('./api').loadLaws(file).laws || []) };
  return LAWS.list;
}

/**
 * cards：安全动态当前列表（publish buildViews 的 safety）；items：条目库（取摘要与译文）。
 * opts：{ now, roundMs, graceMs, minLeftMs, chat }（后四项只给自测缩短时间、换掉请求用）。
 * 返回 { brief: { done, skip, fail, wait }, laws: { done, gate, fail }, late（本轮时间到、留到下一轮的件数）, budget, stop, used, limit, line（给日志的一行；没做事时为空） }
 * 一轮最长：开始后 roundMs（4 分钟）不再开新调用；已开始的请求超时截到 deadline（再加 graceMs 1 分钟），过了点不重发、不重试，按出错 1 小时后再来
 */
async function run(cards, items, opts) {
  opts = opts || {};
  const now = opts.now || Date.now(), iso = () => new Date().toISOString();
  const out = { brief: { done: 0, skip: 0, fail: 0 }, laws: { done: 0, gate: 0, fail: 0 }, redo: { brief: 0, laws: 0, kept: 0 }, late: 0, budget: false, stop: '', line: '' };
  const why = blocked();
  if (why) { out.off = why; return out; }
  const t0 = Date.now(), until = t0 + (opts.roundMs != null ? opts.roundMs : ROUND_MS), deadline = until + (opts.graceMs != null ? opts.graceMs : GRACE_MS);
  const ctl = { deadline, minLeftMs: opts.minLeftMs, chat: opts.chat };
  const L = ledger();
  const list = (cards || []).filter(c => c && c.url).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const gov = (opts.gov || []).filter(c => c && c.url && !list.some(x => x.url === c.url));
  const keep = new Set(list.concat(gov).map(c => c.url));

  /* 事件综述 */
  const bc = readCache(FILE.brief), more = moreOf(items), todo = [];
  /* 一次性重做（REDO_ONCE）：还没做过、有旧版综述的，排在本轮最前面 */
  const redoDue = e => !!(e && e.redo !== REDO_ONCE.id && !(e.redoErr && now - Date.parse(e.redoErr) < ERR_RETRY_MS));
  const redoB = [];
  for (const c of list.concat(gov)) {
    if (B.distinctSources(c) < MIN_SOURCES) continue;
    const reports = B.buildReports(c, more, MAX_REPORTS), sig = sigOf(reports), e = bc.items[c.url];
    if (REDO_ONCE.brief.includes(c.url) && e && e.brief && redoDue(e)) { redoB.push({ c, reports, sig, redo: true }); continue; }
    /* 旧版本生成的（有综述、跳过或验不过的）：不看报道组合、不等 6 小时，下一轮就按新规则重做（BRIEF_V） */
    const old = !!(e && (e.v || 1) < BRIEF_V && (e.brief || e.skip || e.failSig));
    /* 验不过的同一组报道：满 6 小时（下面的 REDO_MS）带上次的原因再试一次，再不过就停（failN；12-09 前的记录没有 failN，算 1 次）。
       版本重做验不过的也算（线上联合声明那条：e.sig 就是这组报道、旧综述已撤下） */
    const failNow = e ? (e.failR === RULE_V ? e.failN || 1 : 0) : 0;
    const retry = !!(e && !old && e.failSig === sig && failNow < FAIL_TRIES);
    if (e && !old && !retry && (e.sig === sig || e.failSig === sig)) continue;
    /* 旧综述已经对不上（拆开了错并的报道）：发布时不再挂，不等 6 小时就重做；出错的照旧 1 小时后再试。
       重做验不过、带原因再试（retry）的照样等满 6 小时（AISecSight 12-09 复审：对不上的旧综述还留在 e.brief，unfit 一直为真，原来下一轮就再试） */
    const unfit = !!(e && e.brief && !briefFits(c, e.brief));
    if (e && e.tried && now - Date.parse(e.tried) < (e.err ? ERR_RETRY_MS : (unfit || old) && !retry ? 0 : REDO_MS)) continue;
    todo.push({ c, reports, sig, old, prev: retry ? e.fail || '' : '' });
  }
  todo.unshift(...redoB);
  await pool(todo.slice(0, BRIEF_PER_ROUND), BRIEF_CONC, async ({ c, reports, sig, old, prev, redo }) => {
    if (out.stop || out.budget || Date.now() > until) return;
    let r;
    try { r = await B.generate(L, reports, ctl, prev); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    if (r.budget) { out.budget = true; return; }
    if (redo) {
      /* 一次性重做：出错不算做过（1 小时后再试，不动 err、tried，免得影响平常的重做节奏）；不合格或跳过：保留旧版，记 redoFail；合格：换成新版 */
      const e = Object.assign({}, bc.items[c.url]), at = iso();
      if (r.error) { if (r.late) out.late++; else out.brief.fail++; e.redoErr = at; if (r.stop) out.stop = r.error; }
      else if (!r.ok || r.data.skip) {
        out.brief.fail++; out.redo.kept++;
        Object.assign(e, { redo: REDO_ONCE.id, redoTried: at, redoFail: (r.ok ? '跳过：' + r.data.skip : (((r.tries || []).slice(-1)[0] || {}).errors || []).slice(0, 4).join('；')).slice(0, 400) });
        delete e.redoErr;
      } else {
        out.brief.done++; out.redo.brief++;
        Object.assign(e, { sig, at, tried: at, v: BRIEF_V, redo: REDO_ONCE.id, brief: B.pack(r.data, reports, { at, model: r.model || llm.dsModel(), v: BRIEF_V }) });
        for (const k of ['skip', 'failSig', 'fail', 'failN', 'failR', 'err', 'redoErr', 'redoFail', 'redoTried']) delete e[k];
      }
      bc.items[c.url] = e;
      writeCache(FILE.brief, bc);
      return;
    }
    const e = Object.assign({}, bc.items[c.url] || {}, { tried: iso() });
    delete e.err;
    if (r.error) { if (r.late) out.late++; else out.brief.fail++; e.err = r.error.slice(0, 200); if (r.stop) out.stop = r.error; }
    else if (!r.ok) { out.brief.fail++; e.failN = !old && e.failSig === sig && e.failR === RULE_V ? (e.failN || 1) + 1 : 1; e.failR = RULE_V; e.failSig = sig; e.fail = (((r.tries || []).slice(-1)[0] || {}).errors || []).slice(0, 4).join('；').slice(0, 400); e.v = BRIEF_V; if (old) delete e.brief; }   // 版本重做验不过：旧版综述撤下
    else if (r.data.skip) { out.brief.skip++; Object.assign(e, { sig, at: e.tried, skip: r.data.skip, v: BRIEF_V }); delete e.brief; delete e.failSig; delete e.fail; delete e.failN; delete e.failR; delete e.redoFail; }
    else {
      out.brief.done++;
      Object.assign(e, { sig, at: e.tried, v: BRIEF_V, brief: B.pack(r.data, reports, { at: e.tried, model: r.model || llm.dsModel(), v: BRIEF_V }) });   // 综述自己也带版本号（A2b）：往期沿用时认版本
      delete e.skip; delete e.failSig; delete e.fail; delete e.failN; delete e.failR; delete e.redoFail;   // 一次性重做没通过时留的原因：换了新版就不再列
    }
    if (!r.error && REDO_ONCE.brief.includes(c.url)) e.redo = REDO_ONCE.id;   // 上线后才首次生成的，已按新规则做过，不再重做
    bc.items[c.url] = e;
    writeCache(FILE.brief, bc);
  });
  out.brief.wait = Math.max(0, todo.length - BRIEF_PER_ROUND);

  /* 相关法规 */
  const lc = readCache(FILE.laws);
  /* 一次性重做（REDO_ONCE）：配过（at）、还没重做过的，排在最前面 */
  const redoL = new Set(list.filter(c => REDO_ONCE.laws.includes(c.url) && lc.items[c.url] && lc.items[c.url].at && redoDue(lc.items[c.url])).map(c => c.url));
  const need = list.filter(c => { const e = lc.items[c.url]; return redoL.has(c.url) || !e || (!e.at && (e.tries || 0) < LAW_TRIES && now - (Date.parse(e.tried) || 0) >= (e.err ? ERR_RETRY_MS : REDO_MS)); })
    .sort((a, b) => redoL.has(b.url) - redoL.has(a.url));
  const batches = []; for (let i = 0; i < need.length && batches.length < LAW_BATCHES_PER_ROUND; i += LW.BATCH) batches.push(need.slice(i, i + LW.BATCH));
  let laws = null;
  for (const batch of batches) {
    if (out.stop || out.budget || Date.now() > until) break;
    if (!laws) { try { laws = lawCatalog(); } catch (e) { out.stop = '法规目录读不到：' + (e && e.message || e); break; } if (!laws.length) { out.stop = '法规目录是空的'; break; } }
    let r;
    try { r = await LW.generate(L, laws, batch, ctl); } catch (e) { r = { results: batch.map(card => ({ card, ok: false, err: true, errors: [String(e && e.message || e)] })), runs: [] }; }
    const model = ((r.runs || []).find(x => x && x.model) || {}).model || llm.dsModel();
    if ((r.runs || []).some(x => x && x.stop)) out.stop = (r.runs.find(x => x.stop) || {}).error || '停止';
    for (const x of r.results) {
      const u = x.card.url, prev = lc.items[u] || {};
      if (redoL.has(u)) {
        /* 一次性重做：合格换成新版；超额不动；出错不算做过（1 小时后再试）；不合格保留旧版，记 redoFail */
        if (x.ok) { lc.items[u] = Object.assign({ at: iso(), model: x.gate ? '' : model, ids: x.ids || [], why: x.why || [], where: x.where || [], note: x.note || '', noteEn: x.noteEn || '', redo: REDO_ONCE.id }, x.gate ? { gate: x.gate } : {}); out.laws.done++; out.redo.laws++; }
        else if ((x.errors || []).some(m => /超额/.test(m))) out.budget = true;
        else if (x.err) { if ((x.errors || []).some(m => /本轮时间到/.test(m))) out.late++; else out.laws.fail++; lc.items[u] = Object.assign({}, prev, { redoErr: iso() }); }
        else { out.laws.fail++; out.redo.kept++; const t = iso(); lc.items[u] = Object.assign({}, prev, { redo: REDO_ONCE.id, redoTried: t, redoFail: (x.errors || []).slice(0, 3).join('；').slice(0, 300) }); delete lc.items[u].redoErr; }
        continue;
      }
      if (x.ok) {
        lc.items[u] = Object.assign({ at: iso(), model: x.gate ? '' : model, ids: x.ids || [], why: x.why || [], where: x.where || [], note: x.note || '', noteEn: x.noteEn || '' }, x.gate ? { gate: x.gate } : {}, REDO_ONCE.laws.includes(u) ? { redo: REDO_ONCE.id } : {});   // 上线后才首次配的，不再重做
        if (x.gate) out.laws.gate++; else out.laws.done++;
      } else if ((x.errors || []).some(m => /超额/.test(m))) out.budget = true;
      /* 请求出错、本轮时间到：不算一次失败，1 小时后再试（12-09） */
      else if (x.err) { if ((x.errors || []).some(m => /本轮时间到/.test(m))) out.late++; else out.laws.fail++; lc.items[u] = { tried: iso(), tries: prev.tries || 0, err: (x.errors || []).slice(-1).join('').slice(0, 200) }; }
      else { out.laws.fail++; lc.items[u] = { tried: iso(), tries: (prev.tries || 0) + 1, fail: (x.errors || []).slice(0, 3).join('；').slice(0, 300) }; }
    }
    writeCache(FILE.laws, lc);
  }
  out.laws.wait = Math.max(0, need.length - batches.length * LW.BATCH);

  prune(bc, keep, now); prune(lc, keep, now);
  bc.cur = list.concat(gov).filter(c => B.distinctSources(c) >= MIN_SOURCES).map(c => c.url);   // 当前列表里该有综述的卡片（usageSummary 用）
  writeCache(FILE.brief, bc); writeCache(FILE.laws, lc);
  out.used = L.used(); out.limit = L.total();
  const did = out.brief.done + out.brief.skip + out.brief.fail + out.laws.done + out.laws.gate + out.laws.fail + out.late;
  if (did || out.stop || out.budget) out.line ='AI 生成：事件综述 新 ' + out.brief.done + (out.brief.skip ? '、不是同一事件或信息不足 ' + out.brief.skip : '') + (out.brief.fail ? '、不合格或出错 ' + out.brief.fail : '') + (out.brief.wait ? '、留待下轮 ' + out.brief.wait : '') +
    '；相关法规 ' + (out.laws.done + out.laws.gate) + ' 张' + (out.laws.gate ? '（宣传获奖类 ' + out.laws.gate + ' 张直接记 0 部）' : '') + (out.laws.fail ? '、不合格 ' + out.laws.fail : '') + (out.laws.wait ? '、留待下轮 ' + out.laws.wait : '') +
    (out.redo.brief + out.redo.laws + out.redo.kept ? '；一次性重做：综述 ' + out.redo.brief + ' 张、相关法规 ' + out.redo.laws + ' 张' + (out.redo.kept ? '、不合格保留旧版 ' + out.redo.kept + ' 张' : '') : '') +
    (out.late ? '；本轮时间到，' + out.late + ' 件 1 小时后再试' : '') + (out.budget ? '；到本月上限，暂停' : '') + (out.stop ? '；停止：' + out.stop : '') + '；本月已用 ' + out.used + ' / ' + out.limit + ' token';
  return out;
}

/* ---------- 发布时挂到卡片上 ---------- */
/** arr：publish 的 safety 视图（就地改）。综述成品不完整、或和卡片现状对不上（briefFits）的不挂；法规只挂配过的（at）。返回挂上的张数 */
function attach(arr, briefOnly) {
  const bc = readCache(FILE.brief).items, lc = readCache(FILE.laws).items;
  let nb = 0, nl = 0;
  for (const o of arr || []) {
    if (!o || !o.url) continue;
    const b = bc[o.url], l = briefOnly ? null : lc[o.url];
    if (b && b.brief && briefFits(o, b.brief)) { o.aiBrief = b.brief; nb++; }
    if (l && l.at) { o.aiLaws = Object.assign({ ids: l.ids || [], why: l.why || [], note: l.note || '', noteEn: l.noteEn || '', at: l.at }, l.model ? { model: l.model } : {}, l.gate ? { gate: l.gate } : {}); nl++; }
  }
  return { brief: nb, laws: nl };
}

module.exports = { srcEnTable, run, attach, briefFits, blocked, BLOCKED_TEXT, usageSummary, ledger, srcEn, srcEnMap, sigOf, seedTrial, FILE, TRIAL, GUIDE_TRIAL, WEEKLY_TRIAL, BRIEF_V, RULE_V, REDO_ONCE,
  REDO_MS, ERR_RETRY_MS, FAIL_TRIES, ROUND_MS, GRACE_MS, BRIEF_PER_ROUND, LAW_BATCHES_PER_ROUND, MIN_SOURCES, _reset: () => { LEDGER = null; LAWS = { at: -1, list: [] }; } };

/* ---------- 接口（/api/v1/news）用的字段（2026-12-09） ----------
   label 标「AI生成」，带 GB 45438 附录 E 的 AIGC 对象；出处按语言拼好（英文用页面 SRC_EN 的来源名），每句附引用的报道（来源名、网址） */
function apiBrief(it) {
  const b = it && it.aiBrief;
  if (!B.packOk(b)) return undefined;
  const en = r => srcEn(r.source);
  const one = p => { const z = B.line(b, p, 'zh'), e = B.line(b, p, 'en', en); return { text: z.cite + z.text, textEn: e.cite + e.text, sources: p.r.map(i => ({ source: b.refs[i].s, url: b.refs[i].u })) }; };
  return { label: 'AI生成', title: b.title, titleEn: b.titleEn, points: b.points.map(one), latest: b.latest ? Object.assign({ date: b.latest.date }, one(b.latest)) : null,
    basedOnReports: b.n, generatedAt: b.at, model: b.model || undefined, AIGC: B.aigc(it.url, b.at).AIGC };
}
/** 内容概述（2026-12-30 OV1230）：AI 读一篇原文写的 3–4 句中文 */
function apiOutline(it) { const o = it && it.outline; return require('./outline').ok(o) ? { label: 'AI生成', text: o.zh.join(''), basedOn: it.go || it.url, generatedAt: o.at, model: o.model || undefined, AIGC: B.aigc(it.url, o.at).AIGC } : undefined; }
/** lawRef：api.js 的（id → { id, name, page } 或 null）。laws 为空表示 AI 判断没有直接相关的法规 */
function apiLaws(it, lawRef) {
  const l = it && it.aiLaws;
  if (!l || !l.at) return undefined;
  const laws = (l.ids || []).map((id, i) => { const r = lawRef(id); return r ? Object.assign(r, { why: (l.why || [])[i] || '' }) : null; }).filter(Boolean);
  return { label: 'AI生成', forReferenceOnly: true, laws, note: l.note || '', noteEn: l.noteEn || '', generatedAt: l.at, AIGC: B.aigc(it.url, l.at).AIGC };
}
module.exports.apiBrief = apiBrief;
module.exports.apiOutline = apiOutline;
module.exports.apiLaws = apiLaws;
