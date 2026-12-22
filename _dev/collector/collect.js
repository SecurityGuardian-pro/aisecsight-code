/**
 * 单个信源的一次抓取：请求 → 解析 → 清洗 → 去重 → 入库 → 推进状态。参照 AIHOT sources/collect.ts：
 *   - 每个信源有自己的抓取间隔与下次抓取时间；调度器每分钟取到期的源，老的先抓。
 *   - 条件请求：记住 ETag / Last-Modified，源没变化时对方回 304，不重复解析入库。信源配置变了校验值作废。
 *   - 失败不推进位置：连续失败计数 +1，1–4 次为“波动”，≥5 次为“失联”；下次抓取按失败次数退避（最长 6 小时）。
 *   - 新信源首次导入有上限（30 条、12 个月内），防止一次导入大量存量。
 *   - 旧文不刷屏：首次发现时原文已发布超过 48 小时的条目标记为旧文，不进入 AI 资讯的“最新”。
 *   - 每次抓取写一条运行记录，源健康页直接读这些真实结果，不再另外探测一遍。
 *   - 备用地址（信源配置 fallback）：主地址连续被拒（403 等，多为 CDN 拦截云服务器机房 IP）后改用备用地址，
 *     用满 24 小时回试一次主地址，恢复则切回，仍被拒则立即继续用备用地址。不做任何绕过对方防护的尝试。
 */
'use strict';
const crypto = require('crypto');
const { request, FetchError, UA_AIHOT, AIHOT_ENCODING } = require('./http');
const { parse, clean, identityOf, articleMeta, pageTime, pageDates } = require('./parse');
const { cadenceOf } = require('./sources');

const STALE_ON_DISCOVERY_MS = 48 * 3600e3;
const FUTURE_TOLERANCE_MS = 3600e3;
const FIRST_IMPORT_LIMIT = 30;
const FIRST_IMPORT_MONTHS = 12;
const PER_FETCH_LIMIT = 60;
const DETAIL_MAX = 8;   // 列表页（pagelist）的 detail 模式：每次最多打开几篇新文章取日期与摘要，余下的下一轮再取
const BING_DATE_MAX = 10;                     // Bing News 新条目：每次最多打开几篇原文页核对发布时间（本机记录每次新增最多 9 条）
const BING_DATE_MIN_MS = 2 * 3600e3, BING_DATE_MAX_MS = 36 * 3600e3;   // 与原文相差 2–36 小时才改
const MAX_BACKOFF_MIN = 360;
const FAILING_AFTER = 5;
const FB_STATUS = new Set([401, 403, 429, 451]);   // 视为“被拒绝访问”的状态码
const FB_AFTER = 2;                                // 主地址连续被拒 2 次后改用备用地址
const FB_HOLD_MIN = 24 * 60;                       // 备用地址连续使用 24 小时后回试一次主地址

function configHash(src) {
  const { name, cap, ...rest } = src; // 显示名、展示条数不影响抓取与解析
  return crypto.createHash('sha1').update(JSON.stringify(rest)).digest('hex').slice(0, 16);
}

function initState(src) {
  return { intervalMin: cadenceOf(src).initial, nextFetchAt: null, failCount: 0, health: 'pending' };
}

const iso = t => new Date(t).toISOString();
const addMin = (t, m) => iso(t + m * 60e3);

/**
 * 时间线判定：未来时间（超过 1 小时容差）视为不可信，按发现时间计；发现时已发布超过 48 小时为旧文。
 */
function decideTimeline(date, discoveredAt) {
  const disc = new Date(discoveredAt).getTime();
  let pub = date ? new Date(date).getTime() : NaN;
  if (!isNaN(pub) && pub > disc + FUTURE_TOLERANCE_MS) pub = NaN;
  const backfill = !isNaN(pub) && disc - pub > STALE_ON_DISCOVERY_MS;
  return { date: isNaN(pub) ? discoveredAt : iso(pub), dateKnown: !isNaN(pub), backfill };
}

const CARRY = ['aihotUrl', 'score', 'scoreBy', 'category', 'reason', 'type', 'sev', 'outlet', 'ref'];   // outlet：Bing News 条目的真实媒体名（显示用，2026-11-13）

/** 写入条目库：新条目记发现时间；已有条目追加归属信源，标题/摘要/评分变化计为修订 */
function upsert(items, src, c, now) {
  const id = identityOf(c);
  const ex = items.get(id);
  if (!ex) {
    const t = decideTimeline(c.date, iso(now));
    const it = { id, url: c.url, title: c.title, summary: c.summary || '', source: c.source || src.name,
      date: t.date, discoveredAt: iso(now), feeds: [src.id] };
    if (!t.dateKnown) it.dateUnknown = true;
    if (t.backfill) it.backfill = true;
    if (c.dateBing) it.dateBing = c.dateBing;   // Bing 原来给的时间（已按原文页改正，见 fillBingDates）
    if (c.pubPage) { it.pubPage = c.pubPage; it.pubPageFrom = c.pubPageFrom; it.pubPageAt = iso(now); }   // 原文页上的发布日期（2026-12-06，fillBingDates 顺带读的）
    if (c.selected) it.selected = true;
    CARRY.forEach(k => { if (c[k] != null && c[k] !== '') it[k] = c[k]; });
    items.set(id, it);
    return 'created';
  }
  let revised = false;
  /* 先经别的渠道收进来、后又被这家机构自己的订阅或列表页抓到：来源名改用机构自己的（2026-11-12）。
     两种情况：原来只来自 AIHOT（「Redwood Research：Blog（RSS）」→「Redwood Research」）；或文章就在这家机构自己的网站上（AI Incident Database 等转引的条目）。聚合检索源不改 */
  if (!ex.feeds.includes(src.id) && (src.kind === 'rss' || src.kind === 'pagelist') && !src.useItemSource && src.tier !== 'AGG' && ex.feeds.length &&
      (ex.feeds.every(f => /^aihot-/.test(f)) || hostOf(ex.url) === hostOf(src.url))) ex.source = c.source || src.name;
  if (!ex.feeds.includes(src.id)) ex.feeds.push(src.id);
  if (c.selected && !ex.selected) { ex.selected = true; revised = true; }
  if (c.title && c.title !== ex.title) { ex.title = c.title; revised = true; }
  if (c.summary && c.summary !== ex.summary) { ex.summary = c.summary; revised = true; }
  CARRY.forEach(k => { if (c[k] != null && c[k] !== '' && c[k] !== ex[k]) { ex[k] = c[k]; revised = true; } });
  if (revised) ex.revisedAt = iso(now);
  return revised ? 'revised' : 'same';
}

/**
 * 抓取一个信源。
 * @param src   信源定义（sources.js）
 * @param state 全部信源状态（就地修改）
 * @param items 条目库 Map（就地修改）
 * @param opts  { force: 忽略条件请求校验值, now }
 * @returns 运行记录
 */
/**
 * 列表页的 detail 模式（2026-11-12，Anthropic Alignment Science、Zenity Labs）：列表页没有可靠的日期，
 * 对库里还没有的新文章打开文章页取发布日期与摘要；每次最多 DETAIL_MAX 篇，余下的下一轮再取。
 * 文章页取不到日期时用列表页的月份（monthDate）；仍没有日期的这次不收，免得把旧文当成今天的新内容。已在库的条目原样交给入库（日期不变）。
 */
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };

async function fillDetail(cands, items) {
  const out = [];
  let n = 0;
  for (const c of cands) {
    if (items.has(identityOf(c))) { out.push(c); continue; }
    if (n >= DETAIL_MAX) continue;
    n++;
    try {
      const r = await request(c.url, { timeoutMs: 20000 });
      if (r.status === 200) { const m = articleMeta(r.text()); if (m.date) c.date = m.date; if (m.summary) c.summary = m.summary.slice(0, 300); }   // 文章页的描述比列表卡片上的文字（常混着日期、栏目名）干净，有就用它
    } catch (e) { /* 文章页打不开：用列表页的月份或下一轮再试 */ }
    if (!c.date && c.monthDate) c.date = c.monthDate;
    delete c.monthDate;
    if (c.date) out.push(c);
  }
  return out;
}

/**
 * Bing News 的发布时间核对（2026-12-05）：Bing 给部分中文媒体（www.sohu.com、中华网、大纪元等）的 pubDate 比原文早 14 小时
 * （美国夏令时期间 13 小时，像是把美国中部时间的钟点当成北京时间标了出来）；腾讯网、新浪等是对的。只看 RSS 分不出哪条错，
 * 所以对库里还没有的新条目打开原文页，读页面上的结构化发布时间（parse.pageTime）：与 Bing 时间相差 2–36 小时的改用原文时间，
 * Bing 原来的时间记在 dateBing。差不到 2 小时的照旧（多是 Bing 收录晚几十分钟）；差得更多的不认（页面上可能是更新或转载时间）。
 * 每次最多 BING_DATE_MAX 篇，超出的、原文页打不开或没写时间的照旧用 Bing 时间。已在库的条目不动（往期不追溯）
 * @param get 测试用：替换抓原文页的请求
 */
async function fillBingDates(cands, items, get) {
  get = get || (u => request(u, { timeoutMs: 15000, maxBytes: 3 * 1024 * 1024, headers: { Accept: 'text/html,application/xhtml+xml' } }));
  let n = 0;
  for (const c of cands) {
    if (n >= BING_DATE_MAX) break;
    if (!c.date || !/^https?:\/\//i.test(c.url || '') || items.has(identityOf(c))) continue;
    n++;
    try {
      const r = await get(c.url);
      const html = r && r.status === 200 ? r.text() : '';
      const p = html ? pageTime(html) : '';
      const pd = html ? pageDates(html) : null;   // 原文页发布日期（只有日期也认），旧文章晚进库判断用（2026-12-06，见 publish.staleOf）；同一次请求，不多抓
      if (pd && pd.date) { c.pubPage = pd.date; c.pubPageFrom = pd.from; }
      const diff = p ? Math.abs(Date.parse(p) - Date.parse(c.date)) : 0;
      if (p && diff >= BING_DATE_MIN_MS && diff <= BING_DATE_MAX_MS && Date.parse(p) <= Date.now() + FUTURE_TOLERANCE_MS) { c.dateBing = c.date; c.date = p; }
    } catch (e) { /* 原文页打不开：照旧用 Bing 时间 */ }
  }
  return cands;
}

/* 同一地址被多个启用的信源共用时，共享响应（见 collectSource）。只缓存这些地址 */
const SHARE_TTL = 3 * 3600e3;
const SHARED = new Map();
let SHARED_URLS = null;
function sharedUrl(u) {
  if (!SHARED_URLS) {
    const n = new Map();
    require('./sources').SOURCES.filter(s => s.enabled !== false).forEach(s => n.set(s.url, (n.get(s.url) || 0) + 1));
    SHARED_URLS = new Set([...n].filter(([, c]) => c > 1).map(([k]) => k));
  }
  return SHARED_URLS.has(u);
}
async function collectSource(src, state, items, opts) {
  opts = opts || {};
  const st = state[src.id] = Object.assign(initState(src), state[src.id] || {});
  const t0 = Date.now();
  const run = { at: iso(t0), source: src.id, status: 'ok', http: null, ms: 0, found: 0, kept: 0, created: 0, revised: 0 };
  const firstImport = !st.initializedAt;
  /* 备用地址生效期内改抓备用地址；解析与清洗沿用信源配置，备用地址可覆盖 url、useItemSource 等字段。主、备地址的条件请求校验值分开记 */
  const useFb = !!(src.fallback && st.fallbackUntil && Date.parse(st.fallbackUntil) > t0);
  const eff = useFb ? Object.assign({}, src, src.fallback) : src;
  const vkey = useFb ? 'fbValidator' : 'validator';
  run.via = useFb ? 'fallback' : 'primary';
  const hash = configHash(eff);
  const prev = !opts.force && st[vkey] && st[vkey].configHash === hash ? st[vkey] : null;
  try {
    const headers = { Accept: src.kind === 'rss' || src.kind === 'bingnews' ? 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8' : 'application/json, */*;q=0.8' };
    /* AIHOT 自 2026-11-29 起只发压缩内容，不带 Accept-Encoding 一律回 406（compression_required）；http.js 的 decompress 本来就会解 gzip / br */
    if (src.kind === 'aihot') { headers['User-Agent'] = UA_AIHOT; headers['Accept-Encoding'] = AIHOT_ENCODING; }
    if (src.kind === 'ghsa') { headers.Accept = 'application/vnd.github+json'; headers['X-GitHub-Api-Version'] = '2022-11-28'; }   // GitHub 安全公告接口（不登录，每小时 60 次）
    if (prev && prev.etag) headers['If-None-Match'] = prev.etag;
    if (prev && prev.lastModified) headers['If-Modified-Since'] = prev.lastModified;
    /* 几个信源抓同一个地址（schneier 与 ex-schneier，2026-11-20 健康检查：ex-schneier 报 429）：3 小时内别的源刚抓到过的，直接用那次的响应，不再请求 */
    const shared = !useFb && !opts.force && sharedUrl(eff.url) ? SHARED.get(eff.url) : null;
    let res = shared && t0 - shared.at < SHARE_TTL ? shared.res : await request(eff.url, { headers, maxBytes: eff.maxBytes });   // maxBytes：个别订阅超过默认 4MB（如公众号「网安寻路人」约 11MB），按源放宽
    if (res.status === 200 && !useFb && sharedUrl(eff.url) && !(shared && shared.res === res)) { const body = res.text(); SHARED.set(eff.url, { at: t0, res: { status: 200, url: res.url, headers: res.headers, text: () => body } }); }
    /* 跳转到了别的地址：旧校验值不适用，去掉条件头重新请求 */
    /* 还没记过「过滤前最新日期」（rawNewest，2026-11-19 新加）的源回 304 时也重新完整抓一次（2026-11-19 第二轮体检 1）：
       微软 On the Issues 等源每次都回 304，rawNewest 一直空，源健康拿不到日期、一直显示「休眠」。每个源只补抓一次（rawProbeAt）；
       记过之后再回 304 就沿用上次记下的日期（st.rawNewest 不清空） */
    /* 2026-11-20：还没记过近期发文日期（rawDates）的源，同样补抓一次（rawDatesAt） */
    const probe = res.status === 304 && prev && ((!st.rawNewest && !st.rawProbeAt) || (!st.rawDates && !st.rawDatesAt));
    if (res.status === 304 && prev && (res.url !== prev.url || probe)) {
      if (probe) { st.rawProbeAt = st.rawProbeAt || iso(t0); st.rawDatesAt = iso(t0); }
      delete headers['If-None-Match']; delete headers['If-Modified-Since'];
      res = await request(eff.url, { headers, maxBytes: eff.maxBytes });
    }
    run.http = res.status;
    const validator = {
      configHash: hash, url: res.url,
      etag: res.headers.etag || (res.status === 304 && prev ? prev.etag : null) || null,
      lastModified: res.headers['last-modified'] || (res.status === 304 && prev ? prev.lastModified : null) || null,
    };
    if (res.status === 304 && prev) {
      run.status = 'not-modified';
    } else {
      if (res.status !== 200) throw new FetchError('HTTP ' + res.status, res.status);
      let cands = parse(eff, res.text());
      run.found = cands.length;
      /* 过滤前最新一条的日期（2026-11-19）：源健康按它判断「停更」——NIST、微软、网安标委一直在发，只是近期没有 AI 稿，原来按过滤后的条目算成了停更 */
      const rawNewest = cands.reduce((m, c) => { const t = c.date ? Date.parse(c.date) : NaN; return Number.isFinite(t) && t <= t0 + 3600e3 && t > m ? t : m; }, 0);
      if (rawNewest) st.rawNewest = iso(rawNewest);
      /* 过滤前最近 12 个不同发文日（2026-11-20）：源健康按它估计这个源平时多久发一篇（NIST 博客、OWASP GenAI 一两个月一篇，按固定 21 天判成了休眠 / 陈旧） */
      const days = [...new Set(cands.map(c => c.date ? Date.parse(c.date) : NaN).filter(x => Number.isFinite(x) && x <= t0 + 3600e3).map(x => iso(x).slice(0, 10)))].sort().reverse().slice(0, 12);
      if (days.length) st.rawDates = days;
      cands = clean(cands, eff);
      /* 同一次结果里的重复地址只取第一条（先去重再截断，别名不挤占名额） */
      const uniq = new Map();
      cands.forEach(c => { const id = identityOf(c); if (!uniq.has(id)) uniq.set(id, c); });
      cands = [...uniq.values()];
      if (firstImport) {
        const cutoff = t0 - FIRST_IMPORT_MONTHS * 30 * 86400e3;
        cands = cands.filter(c => !c.date || new Date(c.date).getTime() >= cutoff).slice(0, FIRST_IMPORT_LIMIT);
      } else cands = cands.slice(0, PER_FETCH_LIMIT);
      if (eff.kind === 'pagelist' && eff.detail) cands = await fillDetail(cands, items);
      if (eff.kind === 'bingnews') cands = await fillBingDates(cands, items, opts.pageGet);   // 新条目按原文页核对发布时间（2026-12-05）
      run.kept = cands.length;
      cands.forEach(c => {
        const r = upsert(items, src, c, t0);
        if (r === 'created') run.created++;
        else if (r === 'revised') run.revised++;
      });
      /* 榜单快照：本次没出现的旧条目解除与本源的归属，归属清空的条目移除 */
      if (src.snapshot) {
        const seen = new Set(cands.map(identityOf));
        for (const [id, it] of items) {
          if (!it.feeds.includes(src.id) || seen.has(id)) continue;
          it.feeds = it.feeds.filter(f => f !== src.id);
          if (!it.feeds.length) items.delete(id);
        }
      }
    }
    /* 首次导入不保存校验值：让下一次按常规窗口完整读一遍，再开始接受 304 */
    st[vkey] = firstImport ? null : validator;
    if (firstImport) st.initializedAt = iso(t0);
    st.lastFetchAt = iso(t0); st.lastOkAt = iso(t0);
    st.failCount = 0; st.health = 'ok'; st.lastError = null;
    st.via = run.via;
    if (!useFb && st.fallbackUntil) { delete st.fallbackUntil; delete st.fallbackReason; }   // 主地址已恢复
    st.nextFetchAt = addMin(Date.now(), st.intervalMin);
  } catch (e) {
    run.status = 'failed';
    if (e && e.status) run.http = e.status;
    run.error = String(e && e.message || e).slice(0, 300);
    st.lastFetchAt = iso(t0);
    st.failCount = (st.failCount || 0) + 1;
    st.lastError = run.error;
    st.health = st.failCount >= FAILING_AFTER ? 'failing' : 'degraded';
    st.nextFetchAt = addMin(Date.now(), Math.min(st.intervalMin * (st.failCount + 1), MAX_BACKOFF_MIN));
    /* 主地址被拒：达到次数（或此前已因被拒用过备用地址、这次是到期回试）就改用备用地址，下一轮立即抓 */
    if (src.fallback && !useFb && FB_STATUS.has(e && e.status) && (st.failCount >= FB_AFTER || st.fallbackReason)) {
      st.fallbackUntil = iso(t0 + FB_HOLD_MIN * 60e3);
      st.fallbackReason = run.error;
      st.nextFetchAt = addMin(Date.now(), 1);
    }
  }
  run.ms = Date.now() - t0;
  st.last = { at: run.at, status: run.status, http: run.http, ms: run.ms, found: run.found, kept: run.kept, created: run.created, revised: run.revised, error: run.error || null, via: run.via };
  return run;
}

/** 到期的信源：启用、到了下次抓取时间、不在抓取中；从没抓过的与最久没抓的排前面 */
function dueSources(sources, state, now, inflight) {
  return sources
    .filter(s => s.enabled !== false && !(inflight && inflight.has(s.id)))
    .filter(s => { const st = state[s.id]; return !st || !st.nextFetchAt || new Date(st.nextFetchAt).getTime() <= now; })
    .sort((a, b) => {
      const ta = state[a.id] && state[a.id].nextFetchAt ? new Date(state[a.id].nextFetchAt).getTime() : 0;
      const tb = state[b.id] && state[b.id].nextFetchAt ? new Date(state[b.id].nextFetchAt).getTime() : 0;
      return ta - tb;
    });
}

/** 并发抓取一批信源（每完成一个回调一次，便于及时落盘） */
async function collectMany(list, state, items, opts) {
  opts = opts || {};
  const limit = opts.concurrency || 4;
  const runs = [];
  let i = 0;
  await Promise.all(new Array(Math.min(limit, list.length)).fill(0).map(async () => {
    while (i < list.length) {
      const src = list[i++];
      if (opts.inflight) opts.inflight.add(src.id);
      try {
        const run = await collectSource(src, state, items, opts);
        runs.push(run);
        if (opts.onRun) opts.onRun(run, src);
      } finally { if (opts.inflight) opts.inflight.delete(src.id); }
    }
  }));
  return runs;
}

/** 近 7 天某信源新发现（不含旧文）的条目数 */
function weeklyNew(items, id, now) {
  const since = now - 7 * 86400e3;
  let n = 0;
  for (const it of items.values()) if (it.feeds.includes(id) && !it.backfill && new Date(it.discoveredAt).getTime() >= since) n++;
  return n;
}

/**
 * 每天按近 7 天产出调整抓取间隔：间隔 ≈ 一天 /（日均产出 × 3），夹在该节奏的上下限之间；
 * 日均不到 0.15 条的安静源直接用上限。新源（导入不满 7 天）暂不调整。
 */
function adaptIntervals(sources, state, items, now) {
  const changed = [];
  for (const s of sources) {
    const st = state[s.id];
    if (!st || !st.initializedAt || now - new Date(st.initializedAt).getTime() < 7 * 86400e3) continue;
    const c = cadenceOf(s);
    const perDay = weeklyNew(items, s.id, now) / 7;
    const target = perDay <= 0.15 ? c.max : Math.round(Math.min(c.max, Math.max(c.min, 1440 / (perDay * 3))));
    if (target !== st.intervalMin) { changed.push({ id: s.id, from: st.intervalMin, to: target, perDay: Math.round(perDay * 10) / 10 }); st.intervalMin = target; }
  }
  return changed;
}

/**
 * 每天清理条目库：白皮书源条目保留 400 天，其余 45 天；每个信源最多保留最新 400 条（信源可用 keepMax 放宽，2026-12-11 试采源用）；
 * 已从配置里删除的信源，其归属一并清掉。
 */
function retention(sources, items, now) {
  const byId = new Map(sources.map(s => [s.id, s]));
  let removed = 0;
  const perFeed = new Map();
  for (const [id, it] of items) {
    it.feeds = it.feeds.filter(f => byId.has(f));
    const wp = it.feeds.some(f => byId.get(f).views.includes('wp'));
    const t = Math.max(new Date(it.date).getTime() || 0, new Date(it.discoveredAt).getTime() || 0);
    if (!it.feeds.length || now - t > (wp ? 400 : 45) * 86400e3) { items.delete(id); removed++; continue; }
    it.feeds.forEach(f => { if (!perFeed.has(f)) perFeed.set(f, []); perFeed.get(f).push(it); });
  }
  /* 海外观点名单里的人经 AIHOT 进来的 X 帖子（x.com/<账号>/status/…）不受「每源 400 条」限制，照常按 45 天清理：
     AIHOT 全量进得快，几天前的帖子会被挤掉，海外观点要保留近两周（2026-11-19 马斯克 11-16 那条因此消失） */
  const xs = new Set(require('./sources').EXPERTS.filter(e => e.x).map(e => e.x.toLowerCase()));
  const keepX = it => { const m = String(it.url || '').match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\//); return !!m && xs.has(m[1].toLowerCase()); };
  for (const [f, list] of perFeed) {
    const max = (byId.get(f) && byId.get(f).keepMax) || 400;
    if (list.length <= max) continue;
    list.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(max).filter(it => !keepX(it)).forEach(it => {
      it.feeds = it.feeds.filter(x => x !== f);
      if (!it.feeds.length && items.delete(it.id)) removed++;
    });
  }
  return removed;
}

module.exports = { collectSource, collectMany, dueSources, adaptIntervals, retention, weeklyNew, decideTimeline, initState, FAILING_AFTER, upsert, fillBingDates };
