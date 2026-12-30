/**
 * 链接可访问检查：今日看点的 5 条、每周要点新一期的几件事，链接要保证读者打得开。
 *
 * 两层检查：
 *   1. 链接本身：服务器实际请求一次（跟随跳转，不访问内网）。404 / 410 / 5xx、超时、连不上、跳到登录页算失效；
 *      401 / 403 / 405 / 406 / 429 / 451 多半是网站拦程序访问（浏览器能开），记作「拦程序」，不当失效、也不绕过。
 *      结果存 state/linkcheck.json：能打开的 6 小时内不再查，失效的 1 小时后再查一次（偶发故障不至于一直换掉）。
 *   2. 国内能否打开：服务器在境外，测通不代表国内打得开。
 *      按 CN_BLOCKED（国内常打不开的网站，人工维护）判断，落在表里的不当主链接。
 *
 * 选链接（choose）：候选按顺序 = 官方原文 → 原文 → 同一件事的国内报道（来源名是中文的）→ 其他报道 → AIHOT 汇总页，
 * 取第一个「不在 CN_BLOCKED 里、也没查出失效」的；一个都没有时留原文，标 abroad（境外站点）或 dead（失效），写进报告，
 *
 * 每周要点只处理新生成的一期（已发布的期次不动，第 1–6 期保持原样）。
 */
'use strict';
const path = require('path');
const store = require('./store');

const FILE = path.join(store.STATE_DIR, 'linkcheck.json');
const REPORT = path.join(store.STATE_DIR, 'linkcheck-report.json');
const OK_TTL = 6 * 3600e3, FAIL_TTL = 3600e3, KEEP = 7 * 86400e3;
const TIMEOUT_MS = 15000, CONC = 4;

/* 国内常打不开的网站（按域名，含子域名）。只收确定的，拿不准的不收（宁可漏，不把能打开的链接换掉）；发现新的就加在这里 */
const CN_BLOCKED = [
  'x.com', 'twitter.com', 't.co',                                   // X / Twitter
  'google.com', 'news.google.com', 'blog.google', 'googleblog.com', 'deepmind.google', 'goo.gl', 'youtube.com', 'youtu.be',
  'facebook.com', 'instagram.com', 'threads.net', 'whatsapp.com',
  'linkedin.com', 'lnkd.in',
  'reddit.com', 'medium.com', 'substack.com', 't.me', 'telegram.org', 'wikipedia.org', 'huggingface.co', 'bsky.app',
  'theverge.com', 'techcrunch.com', 'bloomberg.com', 'nytimes.com', 'wsj.com', 'reuters.com', 'ft.com',
  'washingtonpost.com', 'theguardian.com', 'bbc.com', 'bbc.co.uk', 'economist.com',
  /* 2026-12-30 OV1230：按 GreatFire 的公开检测补（近期检测多次、全部或几乎全部不通的才收） */
  'research.google', 'cnn.com', 'scmp.com', 'abc.net.au', 'worldjournal.com', 'businessinsider.com',
];
/* 时通时不通的：只标「国内可能打不开」，不换主链接（Anthropic 官网 GreatFire 近 14 次检测 13 次受干扰，但它是官方原文）。
   查过、近期能打开的不收：联合早报、OpenAI 官网、The Hacker News、BleepingComputer、SecurityWeek、Ars Technica、CSO */
const CN_SHAKY = ['anthropic.com', 'claude.ai', 'claude.com', 'axios.com', 'cnbc.com', 'wired.com'];
const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
const cnBlocked = u => { const h = hostOf(u); return !!h && CN_BLOCKED.some(d => h === d || h.endsWith('.' + d)); };
/** 页面标「国内可能打不开」用：确定打不开的 + 时通时不通的 */
const cnMaybe = u => { const h = hostOf(u); return cnBlocked(u) || (!!h && CN_SHAKY.some(d => h === d || h.endsWith('.' + d))); };
const zhName = s => /[一-鿿]/.test(String(s || '').replace(/^X：/, ''));   // 来源名是中文的算国内报道（「X：xxx」是 X 账号，不算）
const LOGIN_RE = /\/(login|signin|sign-in|sign_in|passport|sso|auth|account\/login)(\/|\?|$)|[?&](redirect|return)_?(to|url)?=/i;

function load() { return store.readJSON(FILE, null) || { urls: {} }; }
function save(c) {
  const now = Date.now();
  Object.keys(c.urls).forEach(u => { if (now - new Date(c.urls[u].at).getTime() > KEEP) delete c.urls[u]; });
  store.writeJSON(FILE, c, false);
}
const stale = (r, now) => !r || now - new Date(r.at).getTime() > (r.st === 'fail' ? FAIL_TTL : OK_TTL);

/** 请求一次，返回 { st: ok | bot | fail, code, why } */
async function probe(url) {
  const { safeGet } = require('./thumbs');
  try {
    const r = await safeGet(url, { timeoutMs: TIMEOUT_MS, maxBytes: 2 * 1024 * 1024 });
    const fin = r.finalUrl || url;
    if (r.status >= 200 && r.status < 300) {
      if (LOGIN_RE.test(fin) && !LOGIN_RE.test(url)) return { st: 'fail', code: r.status, why: '跳到登录页' };
      return { st: 'ok', code: r.status };
    }
    if ([401, 403, 405, 406, 429, 451, 999].includes(r.status)) return { st: 'bot', code: r.status, why: '网站拦程序访问（' + r.status + '）' };
    return { st: 'fail', code: r.status, why: 'HTTP ' + r.status };
  } catch (e) {
    const m = String(e && e.message || e);
    if (/^响应超过/.test(m)) return { st: 'ok', code: 200 };   // 页面很大，能打开
    return { st: 'fail', code: null, why: /内网/.test(m) ? '内网地址' : m.slice(0, 60) };
  }
}

/** 查一批链接（只查没查过或过期的），结果写回缓存；返回实际查了几条 */
async function checkUrls(urls, cache) {
  cache = cache || load();
  const now = Date.now();
  const todo = [...new Set(urls.filter(u => /^https?:\/\//.test(u || '') && !cnBlocked(u) && stale(cache.urls[u], now)))];
  let i = 0;
  const worker = async () => { while (i < todo.length) { const u = todo[i++]; cache.urls[u] = Object.assign({ at: new Date().toISOString() }, await probe(u)); } };
  await Promise.all(Array.from({ length: Math.min(CONC, todo.length) }, worker));
  if (todo.length) save(cache);
  return todo.length;
}

/**
 * 从候选里选一个读者打得开的链接（同步，只读缓存）。
 * @param c { url, src, off?: {url, source}, others?: [[来源名, 链接]], aihot?: 链接 }
 * @returns { url, src, why, note?, abroad?, dead? }：why = 原文 / 官方原文 / 国内报道 / 其他报道 / AIHOT 汇总
 */
function choose(c, cache) {
  const urls = (cache || load()).urls || {};
  const dead = u => urls[u] && urls[u].st === 'fail';
  const usable = u => /^https?:\/\//.test(u || '') && !cnBlocked(u) && !dead(u);
  const others = (c.others || []).filter(o => Array.isArray(o) && o[1] && o[1] !== c.url);
  const cands = [].concat(
    c.off && c.off.url ? [{ url: c.off.url, src: c.off.source, why: '官方原文' }] : [],
    [{ url: c.url, src: c.src, why: '原文' }],
    others.filter(o => zhName(o[0])).map(o => ({ url: o[1], src: o[0], why: '国内报道' })),
    others.filter(o => !zhName(o[0])).map(o => ({ url: o[1], src: o[0], why: '其他报道' })),
    c.aihot ? [{ url: c.aihot, src: 'AIHOT', why: 'AIHOT 汇总' }] : []);
  const pick = cands.find(x => usable(x.url));
  const why0 = u => cnBlocked(u) ? '国内可能打不开' : dead(u) ? '链接失效（' + (urls[u].why || '') + '）' : '';
  if (pick) {
    if (pick.why === '原文' || pick.why === '官方原文') return pick;
    return Object.assign(pick, { note: '原文' + (c.src ? '（' + c.src + '）' : '') + why0(c.url) });
  }
  const keep = c.off && c.off.url && !dead(c.off.url) ? { url: c.off.url, src: c.off.source, why: '官方原文' } : { url: c.url, src: c.src, why: '原文' };
  return Object.assign(keep, cnBlocked(keep.url) ? { abroad: true } : { dead: true }, { note: why0(keep.url) });
}
/** 一条的所有候选链接（要查的） */
const candUrls = c => [c.off && c.off.url, c.url].concat((c.others || []).map(o => Array.isArray(o) ? o[1] : null), c.aihot).filter(Boolean);

/** 报告：写 state/linkcheck-report.json。part = daily | weekly */
function report(part, rows, extra) {
  const r = store.readJSON(REPORT, null) || {};
  r[part] = Object.assign({ at: new Date().toISOString(), swapped: rows.filter(x => x.swapped).length, problems: rows.filter(x => x.problem) }, extra || {});
  store.writeJSON(REPORT, r, false);
}

/* ---- 今日看点：查 data/daily.json 5 条的候选；有新结果就重算今日看点（daily.run 按缓存选链接） ---- */
let RUNNING = false;
async function runDaily() {
  if (RUNNING) return null;
  RUNNING = true;
  try {
    const daily = require('./daily');
    const d = store.readJSON(daily.FILE, null);
    if (!d || !Array.isArray(d.hot) || !d.hot.length) return null;
    const cache = load();
    /* daily.json 每条带着候选：url（原文）、link（选中的，可能是官方原文）、others（同一件事其他报道）、aihot.url（AIHOT 汇总页） */
    const urls = [].concat(...d.hot.map(h => [h.link && h.link.url, h.url].concat((h.others || []).map(o => Array.isArray(o) ? o[1] : null), h.aihot && h.aihot.url)));
    const n = await checkUrls(urls.filter(Boolean), cache);
    const out = n ? daily.run(Date.now()) : d;
    report('daily', out.hot.map((h, i) => ({ rank: i + 1, title: h.titleZh || h.title, url: (h.link && h.link.url) || h.url,
      swapped: !!(h.link && h.link.note), problem: !!(h.link && (h.link.abroad || h.link.dead)), note: h.link && h.link.note || '' })));
    return { checked: n, rebuilt: !!n };
  } finally { RUNNING = false; }
}

/* ---- 每周要点：新一期生成后，查几件事的候选并写进这一期（link）；已发布的期次不调用 ---- */
async function fixWeekly(id) {
  const dg = require('./digest');
  const f = path.join(dg.DIR, id + '.json'), d = store.readJSON(f, null);
  if (!d || !Array.isArray(d.lead) || !d.lead.length) return null;
  const cs = d.lead.map(e => ({ url: e.url, src: e.source, others: e.others, aihot: e.aihotUrl, off: e.off }));
  const cache = load();
  const n = await checkUrls([].concat(...cs.map(candUrls)), cache);
  const rows = d.lead.map((e, i) => {
    const l = choose(cs[i], cache);
    if (l.url !== e.url || l.note) e.link = l; else delete e.link;
    return { rank: i + 1, title: e.titleZh || e.title, url: l.url, swapped: l.url !== e.url, problem: !!(l.abroad || l.dead), note: l.note || '' };
  });
  store.writeJSON(f, d);
  report('weekly', rows, { id });
  return { checked: n, swapped: rows.filter(r => r.swapped).length, problems: rows.filter(r => r.problem).length };
}

module.exports = { CN_BLOCKED, CN_SHAKY, cnBlocked, cnMaybe, choose, candUrls, checkUrls, probe, load, runDaily, fixWeekly, report, FILE, REPORT, LOGIN_RE };
