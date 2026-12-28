/**
 * Google News 条目补全：Google News RSS 的链接是加密跳转、摘要只是“标题 + 媒体名”（清洗后为空）。
 * 本模块在后台慢慢补两样东西，失败不影响采集与发布：
 *   1. 原文地址（item.origUrl）：经 Google News 页面取签名，再调其页面内部接口 batchexecute 换出真实链接。
 *      该接口未公开，可能改版或限流——连续失败即暂停 1 小时，条目保持原样。
 *   2. 原文摘要（item.summary）：只取媒体页面自带的简介（og:description / description），不抓正文；
 *      政府与官方机构站点（GOV_HOSTS）多数没有简介，退而取正文第一段，截到 200 字以内。
 * 被拦截（401/403/451）不绕过，直接放弃；网络错误 / 5xx / 429 最多重试 2 次（间隔至少 1 小时）。
 * 同一次请求顺带记下原文页的分享图 item.ogImage（og:image，没有时 twitter:image）与网站名 item.siteName，供新闻缩略图用（thumbs.js）。
 * 状态记在 item.enrich = { tries, at, status, err? }，status：
 *   ok 取到简介 · body 取正文首段 · none 页面正常但无可用摘要 · blocked 被拦截 · error 可重试的失败
 */
'use strict';
const { request } = require('./http');
const { cleanSummary, truncate, pageDates } = require('./parse');
const caption = require('./caption');   // 图片说明 / 署名（2026-12-13）
/* 原文页上的发布日期（2026-12-06 旧文章晚进库，见 publish.staleOf）：补摘要、补简述本来就抓原文页，顺带读，不多抓；条目上已有的不覆盖 */
const withPub = (o, html) => { const d = pageDates(html); return d.date ? Object.assign(o, { pubPage: d.date, pubPageFrom: d.from }) : o; };
const takePub = (it, r) => { if (r && r.pubPage && !it.pubPage) { it.pubPage = r.pubPage; it.pubPageFrom = r.pubPageFrom; it.pubPageAt = new Date().toISOString(); } };   // pubPageAt：读到的时间（收录后很快读到的才从往期去掉，见 publish.STALE_EARLY_MS）

const PER_RUN = 40;            // 每轮最多处理条数
const GAP_MS = 3000;           // 条目之间的间隔
const RUN_GAP_MS = 5 * 60e3;   // 两轮之间至少间隔
const RETRY_AFTER_MS = 60 * 60e3;
const MAX_TRIES = 3;           // 首次 + 重试 2 次
const PAUSE_MS = 60 * 60e3;    // Google 端连续失败后暂停
const BODY_MAX = 200;          // 正文首段截取上限：中文
const BODY_MAX_LATIN = 320;    // 英文等（同样的信息量英文更长）

/* 官方站点（按主机名后缀匹配）。2026-10-10 起所有站点都可在没有简介时取正文首段，此表仅保留供参考 */
const GOV_HOSTS = ['gov.cn', 'tc260.org.cn', 'caict.ac.cn', 'stdaily.com', 'xinhuanet.com', 'news.cn', 'people.com.cn'];

/* 摘要“过短”：中文少于约 60 字、英文少于约 150 个字符（中文 1 字按 2.5 个英文字符折算） */
const SHORT_W = 150;
/* 补全规则版本：2 = 2026-10-10 起所有站点可取正文首段、动态页的短摘要也补 */
const RULE_V = 2;
function summaryWeight(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  const cjk = (t.match(/[㐀-鿿]/g) || []).length;
  return cjk * 2.5 + (t.length - cjk);
}
const isShortSummary = s => summaryWeight(s) < SHORT_W;
/* 不补摘要的地址：X / Twitter 页面要靠脚本渲染，取不到正文；PDF 没有页面简介 */
const SKIP_HOST_RE = /(^|\.)(x\.com|twitter\.com|t\.co)$/i;

const isGoogleNews = url => /^https?:\/\/news\.google\.com\/(rss\/)?articles\//.test(String(url || ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch (e) { return ''; } };
const isGovHost = u => { const h = hostOf(u); return GOV_HOSTS.some(d => h === d || h.endsWith('.' + d)); };
const skipUrl = u => !/^https?:\/\//i.test(String(u || '')) || SKIP_HOST_RE.test(hostOf(u)) || /\.pdf($|[?#])/i.test(String(u || ''));

class GoogleError extends Error {}

/** Google News 文章 id → 原文地址。旧格式 id 本身就是 base64 编码的地址；新格式需走 batchexecute */
async function decodeGoogleNews(gurl) {
  const id = new URL(gurl).pathname.split('/').pop();
  try {
    const raw = Buffer.from(id.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
    const m = raw.match(/https?:\/\/[\x21-\x7e]+/);
    if (m && !/AU_yqL/.test(raw)) return m[0];
  } catch (e) { /* 走新格式 */ }
  const page = await request('https://news.google.com/rss/articles/' + id, { timeoutMs: 15000 });
  if (page.status !== 200) throw new GoogleError('Google 文章页 HTTP ' + page.status);
  const html = page.text();
  const sg = (html.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts = (html.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sg || !ts) throw new GoogleError('Google 文章页缺少签名（可能已改版）');
  const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]);
  const r = await request('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
    method: 'POST', timeoutMs: 15000,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'f.req=' + encodeURIComponent(JSON.stringify([[['Fbv4je', inner, null, 'generic']]])),
  });
  if (r.status !== 200) throw new GoogleError('Google 解码接口 HTTP ' + r.status);
  const m = r.text().match(/\[\\"garturlres\\",\\"(.*?)\\"/);
  if (!m) throw new GoogleError('Google 解码接口返回格式变化');
  const url = JSON.parse('"' + m[1].replace(/\\\\/g, '\\') + '"');
  if (!/^https?:\/\//.test(url)) throw new GoogleError('Google 解码结果不是网址');
  return url;
}

function metaContent(html, attr, name) {
  const re1 = new RegExp('<meta[^>]+' + attr + '=["\']' + name + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
  const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*' + attr + '=["\']' + name + '["\']', 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? m[1] : '';
}
/** 简介质量：太短、关键词堆砌（“a, b, c, d …”）的不要 */
function usable(desc) {
  const s = String(desc || '').trim();
  if (s.replace(/\s/g, '').length < 15) return false;
  const parts = s.split(/\s*[,，、|]\s*/).filter(Boolean);
  if (parts.length >= 5 && parts.reduce((n, p) => n + p.length, 0) / parts.length < 12) return false;
  if ((s.match(/#[\p{L}\p{N}_]+/gu) || []).length >= 3) return false;   // 话题标签堆砌（视频站常见）
  return true;
}
/** 正文首段：第一个够长的 <p>（跳过版权、附件、日期行与订阅 / Cookie 提示），不足 80 字再接下一段，截到 BODY_MAX（英文 BODY_MAX_LATIN） */
const JUNK_P_RE = /(版权所有|copyright|©|附件[:：]|ICP备|联系我们|责任编辑|订阅|登录|注册|广告|cookie|subscribe|newsletter|sign up|log in|javascript|advertis|all rights reserved|terms of (service|use)|privacy policy|by continuing|opt[- ]out|interest-based ads|sell or share your personal|do not sell my|隐私政策|服务条款|用户协议)/i;   // 条款、隐私政策提示（2026-11-21：ET Government 的正文开头抓到的是服务条款横幅）
/* 图片说明段（2026-12-13 内容检查：Piedmont Exedra 转载 CalMatters 的稿子，正文前面是 WordPress 图片说明 <p class="wp-caption-text">「Demonstrators gather … Photograph by José Luis Villegas by CalMatters」，
   被当成正文第一段摘进简述）：class 带 caption / credit 的 <p>、<figure> / <figcaption> 整块不取；文字上整段是图片说明（说明句 + 署名，见 caption.js）的也跳过 */
const CAPTION_P_RE = /<p\b[^>]*\bclass\s*=\s*["'][^"']*\b(caption|credit|credits)\b[^"']*["'][^>]*>[\s\S]*?<\/p>/gi;
/* 一行导航（2026-12-28：China.org.cn 的菜单写在 <p> 里，「Home China World … Special Coverage 双语」被接在摘要开头）：至少 4 个链接、链接以外几乎没有字、没有句末标点 */
function navPara(p) {
  const links = p.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  if (links.length < 4) return false;
  const len = h => h.replace(/<[^>]+>/g, '').replace(/&nbsp;|[\s|·>]/g, '').length, all = len(p);
  return all < 300 && len(links.join('')) >= all * 0.8 && !/[.!?。！？]\s*$/.test(p.replace(/<[^>]+>/g, '').trim());
}
function firstParagraph(html) {
  const body = html.replace(/<(script|style|nav|header|footer|aside|form|figure|figcaption)\b[\s\S]*?<\/\1>/gi, ' ').replace(CAPTION_P_RE, ' ');
  const ps = (body.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || []).filter(p => !navPara(p)).map(p => cleanSummary(p, ''))
    .filter(t => t.length >= 30 && !JUNK_P_RE.test(t) && !caption.isCaptionPara(t));
  let out = '';
  for (const p of ps) { out = out ? out + ' ' + p : p; if (out.length >= 80) break; }
  if (!out) return '';
  return truncate(out, /[㐀-鿿]/.test(out) ? BODY_MAX : BODY_MAX_LATIN);
}

/** 原文页 → { summary, status } */
async function fetchSummary(url, title) {
  const r = await request(url, { timeoutMs: 15000, maxBytes: 3 * 1024 * 1024, headers: { Accept: 'text/html,application/xhtml+xml' } });
  if ([401, 403, 451].includes(r.status)) return { status: 'blocked', err: 'HTTP ' + r.status };
  if (r.status === 429 || r.status >= 500) return { status: 'error', err: 'HTTP ' + r.status };
  if (r.status !== 200) return { status: 'none', err: 'HTTP ' + r.status };
  const html = r.text();
  /* 顺带记下分享图与网站名（新闻缩略图用，见 thumbs.js），不额外请求 */
  const pm = require('./thumbs').pageMeta(html, r.url || url), imgOnly = o => withPub(Object.assign(o, pm.image ? { image: pm.image, credit: pm.credit, creditV: pm.creditV } : {}, pm.site ? { site: pm.site } : {}), html);   // credit：图片署名里的图库 / 通讯社（'' = 没有）
  /* 页面上的标题（og:title、twitter:title、<h1>、<title>）：补全被聚合源截断的标题用（fullTitle） */
  const titles = [metaContent(html, 'property', 'og:title'), metaContent(html, 'name', 'twitter:title'),
    ((html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '').replace(/<[^>]+>/g, ''), (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '']
    .map(t => cleanSummary(t, '')).filter(Boolean);
  const img = o => imgOnly(Object.assign(o, titles.length ? { titles } : {}));
  const desc = metaContent(html, 'property', 'og:description') || metaContent(html, 'name', 'description') || metaContent(html, 'name', 'twitter:description');
  const s = cleanSummary(desc, title);
  const meta = usable(s) ? truncate(s, 300) : '';
  if (meta && !isShortSummary(meta)) return img({ status: 'ok', summary: meta });
  /* 简介没有或太短：取正文首段（2026-10-10 起不再限于官方站点），比简介长才用 */
  const p = cleanSummary(firstParagraph(html), title);
  if (usable(p) && summaryWeight(p) > summaryWeight(meta)) return img({ status: 'body', summary: p });
  if (meta) return img({ status: 'ok', summary: meta });
  return img({ status: 'none' });
}

/* ---------- 截断标题补全----------
   中文聚合检索（Bing / Google News 站内检索）给的标题常被截在 30–40 字：「……成本不足竞」「……监管权力向」「……我们该怎么 ...」。
   原文页的 og:title / <h1> / <title> 一般是完整标题：只有它「以现有标题开头、而且更长」时才采用（item.titleFull，发布时显示它），
   页面标题对不上的一律不动，不会换成别的文章或站点名。每条只试一次（与摘要补全同一次请求，不多抓） */
const AGG_IDS = new Set(require('./sources').SOURCES.filter(s => s.kind === 'bingnews' || s.useItemSource).map(s => s.id));
const ELLIPSIS_RE = /\s*(\.{3}|…)+\s*$/;
const cjkLen = t => (String(t || '').match(/[一-鿿]/g) || []).length;
/** 可能被截断：结尾是省略号，或来自中文聚合检索源、中文标题 20 字以上且不是以句末标点或右括号、引号收尾 */
/* 英文标题停在虚词上（「…is getting even stronger as」「…the impact of」）：任何信源都算可能被截断（2026-11-19 审阅清单） */
const EN_DANGLING_RE = /\b(as|and|or|but|nor|the|a|an|of|to|for|in|on|at|by|with|from|into|onto|over|than|that|which|who|whose|is|are|was|were|be|its|their|his|her|our|your|after|before|while|amid|about|between|against|via)\s*$/i;
const enDangling = t => { t = String(t || '').trim(); return cjkLen(t) === 0 && t.split(/\s+/).length >= 5 && EN_DANGLING_RE.test(t); };
function maybeTruncated(it) {
  const t = String(it && it.title || '').trim();
  if (!t) return false;
  if (ELLIPSIS_RE.test(t)) return t.replace(ELLIPSIS_RE, '').length >= 8;
  if (enDangling(t)) return true;
  if (cjkLen(t) < 8) return false;
  return (it.feeds || []).some(f => AGG_IDS.has(f)) && cjkLen(t) >= 20 && !/[。！？!?」”》）)\]】]$/.test(t);
}
const needsTitle = it => !!it && !it.titleFix && maybeTruncated(it) && !skipUrl(it.origUrl || it.url);
/* 比较用：去空白与省略号，全角半角标点统一，忽略大小写 */
const FW = { '，': ',', '：': ':', '；': ';', '！': '!', '？': '?', '（': '(', '）': ')', '“': '"', '”': '"', '‘': "'", '’': "'", '｜': '|', '—': '-', '–': '-' };
const normT = s => String(s || '').replace(ELLIPSIS_RE, '').replace(/[，：；！？（）“”‘’｜—–]/g, c => FW[c]).replace(/[\s　]+/g, '').toLowerCase();
/** 页面标题里找完整版：候选（含去掉「 - 站名」「_站名」「|站名」后缀的）规范化后以现有标题开头、至少多 2 个字、不超过 150 字（英文 300 个字符）；取最短的那个 */
function fullTitle(title, cands) {
  const base = normT(title);
  if (base.length < 8) return '';
  const opts = [];
  for (const c of cands || []) {
    const t = String(c || '').replace(/\s+/g, ' ').trim();
    opts.push(t);
    const cut = t.replace(/\s*[-_|｜–—]\s*[^-_|｜–—]{1,30}$/, '');   // 去掉末尾的站点名
    if (cut !== t) opts.push(cut);
  }
  const ok = opts.filter(t => t.length <= (cjkLen(t) ? 150 : 300) && !ELLIPSIS_RE.test(t) && normT(t).startsWith(base) && normT(t).length >= base.length + 2);
  return ok.sort((a, b) => a.length - b.length)[0] || '';
}
/** 按页面标题补全（就地修改）：返回是否补上 */
function applyTitle(it, titles) {
  if (!maybeTruncated(it)) return false;
  const full = fullTitle(it.title, titles);
  it.titleFix = { at: new Date().toISOString(), status: full ? 'fixed' : 'none' };
  if (full) it.titleFull = full;
  return !!full;
}

/**
 * 是否该处理（从未处理过，或可重试且距上次已超过 1 小时）：
 *   - Google News 条目：一律处理（要换出原文地址）；
 *   - 其余条目：只处理正在动态页展示（wantSummary）、且摘要缺失或过短的（2026-10-10 起）
 */
function needsEnrich(it, now, wantSummary) {
  if (!it) return false;
  const e = it.enrich;
  const fresh = !e || (e.status === 'error' && e.tries < MAX_TRIES && now - new Date(e.at).getTime() >= RETRY_AFTER_MS) ||
    (e.status === 'none' && (e.v || 1) < RULE_V);   // 旧规则下“无可用摘要”（当时只有官方站点取正文）：新规则下再试一次
  if (isGoogleNews(it.url)) return fresh;
  if (!wantSummary || skipUrl(it.origUrl || it.url) || !isShortSummary(it.summary)) return false;
  return fresh;
}

/**
 * 补全是否还没有最终结果（之后还会再试）：发布时“补全试过仍没有摘要才隐藏”用。
 * 不看重试间隔（否则等待重试的条目会在页面上时隐时现）
 */
const enrichPending = it => needsEnrich(it, Infinity, true);

/** 已取到的页面简介 → 条目，用来识别“站点通用简介”（同一段简介出现在两篇不同文章上） */
function descIndex(items) {
  const m = new Map();
  for (const it of items.values()) if (it.summarySrc === 'meta' && it.summary) m.set(it.summary, it);
  return m;
}
function dropSummary(it, why) {
  it.summary = ''; delete it.summarySrc;
  if (it.enrich) { it.enrich.status = 'none'; it.enrich.err = why; }
}

/** 补全一条（就地修改）。Google 端失败抛 GoogleError，由调用方计数熔断 */
async function enrichOne(it, seen) {
  const e = { tries: ((it.enrich && it.enrich.tries) || 0) + 1, at: new Date().toISOString(), v: RULE_V };
  try {
    const gn = isGoogleNews(it.url);
    if (gn && !it.origUrl) it.origUrl = await decodeGoogleNews(it.url);
    const r = await fetchSummary(it.origUrl || it.url, it.title);
    e.status = r.status;
    if (r.err) e.err = r.err;
    if (r.image) { it.ogImage = r.image; it.imgCredit = r.credit || ''; it.imgCreditV = r.creditV; }
    if (r.site) it.siteName = String(r.site).slice(0, 60);
    takePub(it, r);   // 原文页发布日期（2026-12-06）
    if (r.titles) applyTitle(it, r.titles);   // 截断标题补全（同一次请求）
    const dup = r.status === 'ok' && seen && seen.get(r.summary);
    if (dup && dup !== it) { dropSummary(dup, '站点通用简介'); e.status = 'none'; e.err = '站点通用简介'; }
    /* 非 Google News 条目已有（较短的）摘要：取到的比原来长才替换 */
    else if (r.summary && !gn && summaryWeight(r.summary) <= summaryWeight(it.summary)) { e.status = 'none'; e.err = '不比原摘要长'; }
    else if (r.summary) {
      it.summary = r.summary; it.summarySrc = r.status === 'body' ? 'body' : 'meta';
      if (seen && it.summarySrc === 'meta') seen.set(it.summary, it);
    }
  } catch (err) {
    e.status = 'error'; e.err = String(err && err.message || err);
    it.enrich = e;
    if (!it.titleFix && maybeTruncated(it)) it.titleFix = { at: e.at, status: 'none', err: e.err };   // 抓原文页失败：标题不再单独重试
    if (err instanceof GoogleError) throw err;
    return e;
  }
  it.enrich = e;
  if (!it.titleFix && maybeTruncated(it)) it.titleFix = { at: e.at, status: 'none', err: e.err || e.status };   // 原文页没取到标题：不再重试
  return e;
}

/**
 * 一轮补全。
 * @param items  条目库 Map
 * @param shown  当前页面会展示的条目 [{ id }]（只补这些，旧条目不追溯）
 * @param ctx    { enrichPauseUntil }（就地更新）
 * @returns { done, ok, body, none, blocked, error, paused?, left }
 */
/* ---------- 简述补长----------
   只给安全动态页显示的条目（含治理与监管）和今日看点补：抓原文页，取页面简介或正文开头几段，按整句截成「中文 120–160 字 / 英文 430–580 字符」
   的摘录（item.lede，英文按 430–580 字符截、译成中文约 120–160 字）。只摘抄原文里的话，不改写、不加评论；item.summary 不动（分类、去重照旧用它）。
   抓不到（付费墙、反爬、页面没有正文）时保留原简述，记 item.ledeStatus，统计补不上的条数 */
const LEDE = { cjkMin: 120, cjkMax: 160, latMin: 430, latMax: 580 };   // 英文按现有译文实测：每个英文字符约译成 0.28 个汉字，430–580 字符约合中文 120–160 字
const LEDE_PER_RUN = 20;
/* 摘录规则版本：2 = 2026-11-21 同日修（只在「。！？」截断、英文不按版本号和缩写断句、去「据……报道」「当地时间」、跳过条款与声明句）。旧版本的摘录不用，并重抓一次 */
const LEDE_V = 2;
const isCjkText = s => { const t = String(s || ''); const c = (t.match(/[㐀-鿿]/g) || []).length; return c > 0 && c >= t.replace(/\s/g, '').length * 0.3; };
const ledeLen = s => isCjkText(s) ? (String(s).match(/[㐀-鿿]/g) || []).length : String(s).length;
/* 开头的套话不占字数（2026-11-21，同日补「据……报道」「当地时间……」）：
   「IT之家 11 月 19 日消息，」「新华社北京11月20日电」「中新网北京10月3日电 (记者 某某)」「11 月 19 日消息，」「据路透社报道，」「当地时间 11 月 13 日，」 */
const LEAD_RES = [
  /^[^，。,]{0,16}?\d{1,2}\s*月\s*\d{1,2}\s*日\s*(消息|电|讯)\s*(\([^)]{0,20}\)|（[^）]{0,20}）)?\s*[，,：:]?\s*/,
  /^据[^，。,]{1,24}?(报道|消息|获悉|了解|透露)\s*[，,：:]\s*/,
  /^当地时间\s*(\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*日\s*(上午|下午|晚间|晚|早间)?\s*[，,]\s*/,
];
const stripLead = s => { let t = s, prev; do { prev = t; for (const re of LEAD_RES) t = t.replace(re, ''); } while (t !== prev); return t; };
/** 按整句截到上限：只在句末（中文「。！？」，英文 . ! ?）截断，够下限即停，加下一句会超上限就少取一句。
 *  strict（补简述用）：一句都放不下时返回 ''（不用摘录）；否则（显示截短用）截到上限前最后一个逗号并加「……」 */
function cutLede(text, minN, maxN, strict) {
  const s = stripLead(String(text || '').replace(/\s+/g, ' ').trim());
  if (!s) return '';
  const cjk = isCjkText(s);
  minN = minN || (cjk ? LEDE.cjkMin : LEDE.latMin); maxN = maxN || (cjk ? LEDE.cjkMax : LEDE.latMax);
  const len = t => cjk ? (t.match(/[㐀-鿿]/g) || []).length : t.length;
  /* 断句：中文在「。！？」后；英文只在「. ! ?」后有空格、下一句以大写字母或数字开头时断，版本号（1.0.2）、缩写（Nov.、U.S.、Inc.）不断（2026-11-21） */
  let parts = cjk ? s.split(/(?<=[。！？][”」』）)]*)/) : s.split(/(?<=(?<!\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Mr|Mrs|Ms|Dr|St|Inc|Corp|Ltd|Co|vs|No|Gov|Sen|Rep|Gen|U\.S|U\.K|e\.g|i\.e|[A-Z]))[.!?]["”’)]?)\s+(?=["“(]?[A-Z0-9])/);
  parts = parts.map(p => cjk ? p : p + ' ').filter(p => p.trim());
  /* 开头的声明、编者按一类句子跳过（「The authors are writing in their personal capacity.」） */
  while (parts.length > 1 && /writing in (their|his|her) personal capacit|views expressed|editor['’]s note|this (article|post) (was|is) (originally|first)|^\s*(更新|编者按|编者注)[:：]/i.test(parts[0])) parts.shift();
  const ended = p => cjk ? /[。！？][”」』）)]*\s*$/.test(p) : /[.!?]["”’)]?\s*$/.test(p);
  let out = '';
  for (const p of parts) {
    if (!ended(p)) break;   // 最后一段没有句末标点（原文被截断）：不要半句
    const next = out + p;
    if (len(next) > maxN) break;
    out = next;
    if (len(out) >= minN) break;
  }
  out = out.trim();
  if (!out && strict) return '';
  if (!out) {   // 第一句就太长：截到上限内最后一个逗号
    let n = 0, i = 0;
    for (; i < s.length && n < maxN; i++) if (!cjk || /[㐀-鿿]/.test(s[i])) n++;
    const head = s.slice(0, i), c = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf(', '), head.lastIndexOf('; '));
    out = (c > head.length * 0.5 ? head.slice(0, c) : head).replace(/[，、,;\s]+$/, '') + (cjk ? '……' : '…');
  }
  return out;
}
/** 正文开头几段（跳过版权、订阅等），连起来最多约 1500 字 */
function leadParagraphs(html) {
  const body = html.replace(/<(script|style|nav|header|footer|aside|form|figure|figcaption)\b[\s\S]*?<\/\1>/gi, ' ').replace(CAPTION_P_RE, ' ');   // 图片说明段（2026-12-13，见 firstParagraph）
  const ps = (body.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || []).filter(p => !navPara(p)).map(p => cleanSummary(p, ''))
    .filter(t => t.length >= 30 && !JUNK_P_RE.test(t) && !caption.isCaptionPara(t));
  let out = '';
  for (const p of ps) { out = out ? out + ' ' + p : p; if (out.length >= 1500) break; }
  return out;
}
/* 媒体页面的 AI 生成免责声明、联系方式尾注（2026-11-23 健康检查 8：第一财经「前述内容由第一财经"星翼大模型"智能生成……不承担由此产生的任何责任。如您有疑问……联系我们 yonghu@yicai.com」
   被当成导语摘进简述开头）：整句去掉。只认尾注的说法（「前述 / 以上 / 本文……由……生成」「不保证准确」「不承担……责任」「联系我们」、邮箱），
   正文里讲「视频由 AI 生成」这类事实不动 */
/* 推广语（2026-12-18 TR1218）：Scoop 系列站（CyberScoop、StateScoop、FedScoop 等）正文开头的「Get our latest cybersecurity news first on Google.」被摘成导语第一句，
   译文跟着是「在 Google 上抢先获取我们最新的网络安全新闻。」（12-17 CyberScoop「Vibecoding comes to the mercenary spyware business」）。整句去掉，中英文都认；
   放进 DISCLAIMER_SENT_RE：抓取时（fetchLede）、显示时（publish.decorate 对 summary / summaryZh）、比对时（evKey）都去；用摘录送译前见下面的 stripPromo / ledeText。
   开头那种没有句号、促销句后面跟菜单词串的网站页头（2026-12-19 HC1219）见 stripHead */
const PROMO_SENT_RE = [
  /\bget (our|the) latest\b[^.!?]{0,40}?\bnews\b[^.!?]{0,12}?\bfirst on google\b(?!\s+scholar)/i,
  /(在|于)\s*(google|谷歌)\s*上?[^。！？]{0,8}(抢先|第一时间|率先|最先|优先)[^。！？]{0,4}(获取|获得|看到|阅读|了解)[^。！？]{0,20}(新闻|资讯|消息|报道)/i,
];
const DISCLAIMER_SENT_RE = [
  /* 2026-12-20 CC1220 收紧：「该 / 此」后面必须是「内容 / 文章 / 摘要 / 稿件 / 报道」——原来「该公司又发布了 700 多份由人工智能生成的数学证明手稿」（arXiv 2611.09736 的中文摘要）整句被当成声明去掉 */
  /(前述|以上|上述)(内容|文章|摘要|稿件|报道)?[^。！？]{0,24}由[^。！？]{0,30}(智能)?生成|(本文|本篇|这篇|(该|此)(内容|文章|摘要|稿件|报道))[^。！？]{0,24}由[^。！？]{0,30}(智能)?生成/,
  /力求但?不保证|不保证(其|内容)?(的)?(准确|真实|完整|时效)/,
  /(不|概不)承担[^。！？]{0,24}责任/,
  /请(用户|读者)?注意甄别/,
  /联系我们|如您?有(任何)?疑问/,
  /[\w.+-]+@[\w-]+(\.[\w-]+)+/,
  /\b(this|the)\s+(article|content|summary|text)\s+(was|is|has been)\s+(generated|created|written|produced)\s+(by|with|using)\s+(an\s+)?(ai|artificial intelligence)\b/i,
  /\bthe above (content|article|text|summary) (was|is|has been) (\w+ly )?(generated|created|produced)\b/i,   // 第一财经声明的英文译文「The above content was intelligently generated by Yicai’s “Xingyi Large Model.”」（2026-12-20）
  /\b(does|do) not guarantee (the )?(accuracy|completeness)\b|\bnot (be )?(held )?(responsible|liable) for\b|\bcontact us\b/i,
  /* 付费墙提示（2026-12-06 健康检查第 10 项：The Hindu 的摘要开头是「You don’t have any Active Subscription. Account subscription benefits … Need help with your subscription?」） */
  /\bactive subscription\b|\bsubscription benefits\b|\bunlock (these|this|it) with (a )?subscription\b|\bneed help with your subscription\b|\bsubscribe (now )?to (continue|keep) reading\b/i,
  /没有(任何)?(有效|活跃|激活)的?订阅|订阅(福利|权益)|订阅[^。！？]{0,8}(解锁|需要帮助)/,
  /* 技术文章开头的「仅供学习、严禁非法使用、与作者无关」声明（2026-12-20 CC1220 周日内容检查第 10 项：先知社区「本文内容仅供技术学习与交流使用，严禁用于任何非法用途。请遵守《中华人民共和国网络安全法》等相关法律法规，
     因违规使用产生的一切后果，由使用者自行承担，与作者无关。」，英文译文「This content is for technical learning and exchange only and is strictly prohibited from any illegal use. Please comply with … laws and regulations. … are unrelated to the author.」。
     11-23 那几条只认 AI 生成、不保证准确、不承担责任，这种写法漏了——是已解决事项复发）。按写法认、不认具体哪一句，并且要像在说本文自己（「本文 / 文章 / 本站 / 本公众号……」「This content / article …」「与作者无关」「与本站无关」），
     免得新闻里转述的「该工具称仅供研究、严禁非法使用」「平台称与平台无关」被当成声明去掉 */
  /^\s*(免责声明\s*[：:]\s*)?(本文|本篇|本文章|文章|本内容|本文内容|文中(内容|技术|方法)?|本站|本公众号|本号|以上(内容)?|该文章|此文)[^。！？]{0,10}(仅供|仅用于|仅限|只供|只用于)[^。！？]{0,20}(学习|研究|交流|教学|参考)[^。！？]{0,40}(严禁|禁止|不得|切勿|请勿|勿)[^。！？]{0,20}(非法|违法|不正当|恶意)/,
  /与(本文|本篇)?(作者|译者|编者)无关|与本(站|平台|公众号|号|网)无关/,
  /^\s*(disclaimer\s*:\s*)?(this|the) (content|article|post|text|information|material|tutorial|write-?up|document|blog post)\b(?=[^.!?;]*\b(learning|research|study|educational|education|exchange|reference)\b)(?=[^.!?;]*\b(only|solely|exclusively)\b)(?=[^.!?]*\b(illegal|unlawful|malicious)\b)/i,
  /\b(unrelated to|nothing to do with|not related to|has no relation to) the (author|authors|site|website|publisher)\b/i,
  /* 聚合站的残句（2026-12-20 CC1220 第 10 项：cedarnews 摘要结尾「The development was reported about 17 minutes.」，译文「该消息约 17 分钟前报道。」）：整句只有这一句才去 */
  /^\s*(The (development|story|news|report)|This( story| news| report)?) was (first )?reported (about |approximately |around |roughly )?\d+\s*(minutes?|hours?|days?)( ago)?\.?\s*$/i,
  /^\s*该(消息|报道|新闻)(约|大约)?\s*\d+\s*(分钟|小时|天)前(报道|发布)。?\s*$/,
  /* 转载说明（2026-12-22 BY1222b）：Route Fifty 转载 Virginia Mercury 的稿子，摘要署名后面是「This story was originally published by the Virginia Mercury .」。
     要是「This + 稿件」说自己最早登在哪（后面是刊名：大写开头）、整句只有这一句才去；「The report was first published in 2023.」「This article was originally published in 2019, and …」不动 */
  /^\s*[Tt]his (story|article|piece|post|column|op-ed|commentary|essay) ((was|is|has been) )?(originally|first) (published|posted|appeared)\s+(by|in|on|at)\s+(the\s+)?[A-Z][^.!?]{0,80}[.!?]?\s*$/,
  ...PROMO_SENT_RE,   // 推广语（2026-12-18，见上）
];
/* 紧跟在上面那种声明句后面才去的（2026-12-20 CC1220）：「请遵守……法律法规」「……后果由使用者自行承担」「Users shall bear …」单拿出来可能是新闻转述的法规条文（本站讲 AI 法规），
   所以只在前一句已按声明去掉时才去（先知社区英文译文：「… strictly prohibited. Please comply with the Cybersecurity Law … Users shall bear full responsibility for any consequences …」） */
const DISCLAIMER_FOLLOW_RE = [
  /^\s*请(自觉)?(遵守|遵循)[^。！？]{0,60}(法律|法规)/,
  /(后果|责任)[^。！？]{0,30}由[^。！？]{0,10}(使用者|用户|读者|行为人|使用人)[^。！？]{0,6}承担/,
  /^\s*please (comply|abide) (with|by)\b[^.!?]{0,160}\b(laws?|regulations)\b/i,
  /^\s*(the )?(users?|readers?)\s+(shall|must|will|should)\s+(bear|be (solely |fully )?responsible)\b|\bborne (solely |entirely |fully )?by the (users?|readers?)\b/i,
  /\b(assumes?|accepts?|bears?) no (liability|responsibility)\b|\badvised to exercise (discretion|caution)\b/i,   // 第一财经英文译文「Users are advised to exercise discretion; Yicai assumes no liability arising therefrom.」
  /^\s*to (get|receive) (stories|articles|posts|more stories|it) like (this|these)\b[^.!?]{0,60}\bsign up\b/i,   // 转载说明后面的订阅句（2026-12-22 BY1222b）：MIT 科技评论「This story originally appeared in The Algorithm, …. To get stories like this in your inbox first, sign up here.」
];
/* 付费墙提示去掉后剩下的 The Hindu 电头「Published - December 06, 2026 04:59 am IST - Chennai」 */
const PAYWALL_DATELINE_RE = /^\s*(Published|Updated)\s*[-–]\s*[A-Z][a-z]+ \d{1,2}, \d{4}\s+\d{1,2}:\d{2}\s*[ap]m\s+IST(\s*[-–]\s*(New |Navi )?[A-Z][a-z]+)?\s*/;
/* 署名行（2026-12-06 健康检查第 11 项：Infosecurity Magazine 的导语开头是「Deputy Editor , Infosecurity Magazine」，译成「《Infosecurity Magazine》副主编：」，今日看点的要点只剩这一句） */
const BYLINE_RE = /^\s*((Deputy|Senior|Executive|Contributing|Managing|Associate|News|Features)\s+)?(Editor|Reporter|Writer|Correspondent|Journalist)\s*,\s*([A-Z][\w&.-]*\s){1,3}(?=[A-Z])|^\s*《[^》]{1,30}》\s*(副主编|主编|编辑|记者|撰稿人|特约撰稿人|通讯员)\s*[：:]\s*/;
/* 摘要开头的署名，再认三种写法：12-22 巡检今日看点第 3 条 JFrog 那张卡，摘要开头是
   「Yair Benamou and David Cohen, JFrog Security Researchers | 21 Dec, 2026」，译文「JFrog 安全研究员 Yair Benamou 和 David Cohen | 2026 年 12 月 21 日」；
   12-19 登记的已知事项「◎记者赵明超」「◎ Reporter Zhao Mingchao.」。BYLINE_RE 只认「职务 , 刊名」和「《刊名》副主编：」，都没认出。
   只在开头生效、收紧写法，免得把正文里的「研究员某某说」「Researchers X and Y found …」当署名去掉：
   - 英文：1–3 个人名（每个 2–3 个首字母大写的词）, 机构词（0–4 个大写词）+ 职务（BY_ROLE_EN 里的词）。后面紧跟「| 日期」（21 Dec, 2026 / December 21, 2026 / 2026-12-21），
     或者职务后面直接是下一句的大写开头；职务后面接逗号（「…, Google Security Researcher, said …」）、小写词（「… Researchers found …」）都不算。
   - 中文译文：机构 + 职务 + 人名（1–3 人，英文名或 2–4 个汉字） | 日期。一定要有「| 日期」：「JFrog 安全研究员某某表示……」是正文。
   - ◎记者 / ◎通讯员 某某（、某某）（通讯员某某），英文「◎ Reporter Zhao Mingchao.」。只认开头；中文名字后面要有空格或标点（「◎记者赵明超网络安全……」分不出名字到哪，不动），英文要以句号收尾。
   和 BYLINE_RE 一样只改显示：抓取时（fetchLede）、显示时（publish.decorate 的英文摘要和中文译文、往期整理时的中文摘要和英文摘要）、比对时（evKey 的英文摘要）都经 stripDisclaimer */
const BY_MON = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';
const BY_DATE_EN = `(?:\\d{1,2}\\s+${BY_MON},?\\s+\\d{4}|${BY_MON}\\s+\\d{1,2},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2})`;
const BY_DATE_ZH = '(?:\\d{4}\\s*年\\s*\\d{1,2}\\s*月\\s*\\d{1,2}\\s*日|\\d{4}-\\d{2}-\\d{2})';
const BY_NAME_EN = "[A-Z][a-z'’-]+(?:\\s+(?:[A-Z]\\.|[A-Z][a-z'’-]+)){1,2}";
const BY_NAMES_EN = `${BY_NAME_EN}(?:\\s*,\\s*${BY_NAME_EN})?(?:,?\\s+(?:and|&)\\s+${BY_NAME_EN})?`;
const BY_ROLE_EN = '(?:Researchers?|Analysts?|Reporters?|Editors?|Writers?|Correspondents?|Journalists?|Contributors?)';
const BY_NAME_ZH = "(?:[A-Z][\\w'’.-]*(?:\\s+[A-Z][\\w'’.-]*){0,2}|[\\u4e00-\\u9fff·]{2,4})";
const BY_NAMES_ZH = `${BY_NAME_ZH}(?:\\s*(?:和|与|及|、|，|,)\\s*${BY_NAME_ZH}){0,2}`;
const BY_ROLE_ZH = '(?:研究员|研究人员|分析师|记者|编辑|撰稿人|特约撰稿人|作者|通讯员|副主编|主编)们?';
const BY_CN = '[\\u4e00-\\u9fff·]{2,4}', BY_CNS = `${BY_CN}(?:\\s*[、，,]\\s*${BY_CN})*`;
const BY_NM = '[A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2}', BY_NMS = `${BY_NM}(?:\\s*(?:,|and|&)\\s*${BY_NM})*`;
/* 摘要开头的署名，再认「By / Author(s): / 作者： / 文 |」开头的几种写法：BY1222 上线后扫线上往期，治理动态、安全动态往期还有 8 张卡、13 段摘要开头是署名：
   英文「By Nathaniel Cline , Virginia Mercury This story …」「Author: Xu Chao , Wall Street Journal The struggle …」
   「By Stephen D. McDowell, Assistant Provost … Florida State University · Contributing Analyst, K-EnterTech Hub The Consumer …」「By Yuan Chuanxi, Staff Reporter—From …」
   「By | Editor, Telecommunications Industry Network: As AI agents …」「Authors: Zhang Xiaofeng and Xiong Guangqing (both researchers at …) At present, …」
   「Authors: Farooq Shaikh, Biagio Montaruli Original link: https://arxiv.org/… Abstract: The Model …」；
   中文「作者：徐超，《华尔街日报》 围绕……」「作者：张小锋熊光清（均系……研究员，……教授）当前，……」「作者：Stephen D. McDowell，……特约分析师。」（整段只有署名）
   「作者：Rowan Huang 和 Manish Shetty」（整段只有署名）「作者：Farooq Shaikh, Biagio Montaruli 原文链接：https://… 摘要模型上下文协议……」「文 | 通信产业网编辑当智能体……」。
   都只认开头、要有署名字样：「By」后面是 2–4 个首字母大写的人名词（「By 2025,」「By contrast」「By January 2027」「By Monday,」都不是），
   「作者」后面紧跟冒号（「作者复盘……」「作者就……」是正文），「Author Reflects on …」不是。署名到哪为止：
   - 括号里的职务（括号里要有 researcher / professor / 研究员 / 教授 这类词）、职务后的破折号、「By |」后的冒号、「原文链接：网址」（连同后面的「摘要」）、「《刊名》」后的空格、以职务收尾的句号；
   - 英文「人名 , 机构」后面没有分隔的：机构词（首字母大写的词，中间可夹 of / for / and / the / at、逗号、·）之后第一个像句首的词（The / This / A / In / As …）算正文开头，
     找不到就不动；机构本身以 The 开头（「The Washington Post」）也只会少去、不会多去。
   去掉署名后只剩不到 40 字、以「…」结尾的半截话（往期英文摘要只存 200 字，McDowell 那张去掉署名只剩「The Consumer Te…」），整段不要（同去掉后不剩，不显示摘要）。同 BY1222 只改显示 */
const BY_NTOK = "[A-Z][a-z'’-]+(?:[A-Z][a-z'’-]+)*";   // McDowell、O'Brien、Jean-Luc
const BY_PNAME = `(?!(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day)\\b)${BY_NTOK}(?:\\s+(?:[A-Z]\\.|${BY_NTOK})){1,3}`;   // 月份、星期整词不算人名（Jane、Mark 算）
const BY_PNAMES = `${BY_PNAME}(?:\\s*,\\s*${BY_PNAME})?(?:,?\\s+(?:and|&)\\s+${BY_PNAME})?`;
const BY_CRED_TOK = "(?:[A-Z][\\w&.'’-]*|of|for|and|the|at|in|on|de|du|la|von|van|der|[·&,])";
const BY_STARTER = '(?:The|This|That|These|Those|A|An|In|On|At|As|For|From|With|When|While|After|Before|During|Since|Over|Under|It|Its|Their|Our|We|They|He|She|Last|Earlier|Recently|Today|Yesterday|Following|Amid|Despite|Although|If|How|What|Why|Nearly|Almost|Some|Many|Several)';
const BY_PAREN_ROLE = '(?:[Rr]esearchers?|[Pp]rofessors?|[Ff]ellows?|[Dd]irectors?|[Ee]ditors?|[Rr]eporters?|[Aa]nalysts?|[Ss]cholars?|[Ll]ecturers?|[Ss]tudents?|[Cc]andidates?|[Ss]cientists?|[Ee]ngineers?|[Dd]eans?)';
const BY_TITLE_ZH = '(?:教授|研究员|研究人员|分析师|教务长|记者|编辑|主任|院长|所长|博士|学者|撰稿人|专栏作家|主编|总监|创始人|顾问|讲师)';
/* 2026-12-26 HC1226（12-26 技术巡检第 3 项）：光明网文章正文开头的网页分享提示「点击浏览器下方“ ”分享微信好友Safari浏览器请点击“ ”按钮央视网消息：……」，
   英文译文「Click " " below the browser to share with WeChat friends. In Safari browser, please click the " " button. CCTV.com News: …」。只认开头、只去提示本身；引号里原是图标，读成文字后是空的 */
const SHARE_TIP_RE = [
  /^\s*点击浏览器(?:下方|底部|右上角)[^\u4e00-\u9fff]{0,8}(?:按钮)?分享(?:给|到|至)?微信(?:好友|朋友圈)[，。,.\s]*(?:Safari\s*浏览器请点击[^\u4e00-\u9fff]{0,8}按钮[，。,.\s]*)?/i,
  /^\s*Click\b[^A-Za-z]{0,10}(?:button\s+)?(?:below|at the bottom of) (?:the|your) browser to share (?:it )?with (?:your )?WeChat friends[.,;]?\s*(?:(?:(?:In|For|On)\s+)?(?:the\s+)?Safari(?: browser)?(?: users)?,?\s*(?:please\s+)?(?:click|tap)(?: on)?(?: the)?[^A-Za-z]{0,10}button[.,;]?\s*)?/i,
];
const stripShareTip = s => SHARE_TIP_RE.reduce((t, re) => t.replace(re, ''), String(s || ''));
const BYLINE_STUB_RE = /^\s*[^。！？.!?]{0,40}(?:…|\.{3})\s*$/;
const BYLINE_MORE = [
  new RegExp(`^\\s*${BY_NAMES_EN},\\s*(?:[A-Z][\\w&.'’-]*\\s+){0,4}${BY_ROLE_EN}(?:\\s*\\|\\s*${BY_DATE_EN}\\s*|\\s+(?=[A-Z][a-z]))`),
  new RegExp(`^\\s*[^|。！？\\n]{0,24}?${BY_ROLE_ZH}\\s*${BY_NAMES_ZH}\\s*\\|\\s*(?:${BY_DATE_ZH}|${BY_DATE_EN})\\s*`),
  new RegExp(`^\\s*◎\\s*(?:本报|特约)?(?:记者|通讯员|实习生)\\s*${BY_CNS}(?:\\s*(?:通讯员|实习生)\\s*${BY_CNS})*(?:[\\s。.；;]+|$)`),
  new RegExp(`^\\s*◎\\s*(?:Staff\\s+)?(?:Reporters?|Correspondents?|Interns?)\\s+${BY_NMS}(?:\\s*[,;]?\\s*(?:Correspondents?|Interns?)\\s+${BY_NMS})*\\s*(?:[.;]\\s*|$)`),
  /* 2026-12-26 HC1226：「By 机构 Newsdesk · 日期」（12-26 巡检：今日看点「司法部放弃对科罗拉多州 AI 招聘与决策法的挑战」，「By Employment Law Update Newsdesk · Dec. 24, 2026 The federal …」，
     译文「就业法更新新闻台 · 2026年12月24日 联邦政府……」）。中英文都要有间隔号 / 竖线 + 日期才算 */
  new RegExp(`^\\s*By\\s+(?:[A-Z][\\w&.'’-]*\\s+){0,6}(?:News\\s?[Dd]esk|News\\s?[Rr]oom|Editorial\\s+(?:Team|Staff|Board|Desk)|(?:News\\s+)?Staff)\\s*[·•|]\\s*${BY_DATE_EN}\\s*[·•|:]?\\s*`),
  new RegExp(`^\\s*[^，。！？：:·•|\\n]{0,20}(?:新闻台|新闻编辑室|新闻编辑部|新闻部|编辑部|编辑团队)\\s*[·•|]\\s*(?:${BY_DATE_ZH}|${BY_DATE_EN})\\s*[·•|：:]?\\s*`),
  /* 以下 BY1222b */
  new RegExp(`^\\s*By\\s*[|｜]\\s*(?=[^:：|｜]{0,80}\\b(?:Editors?|Reporters?|Writers?|Correspondents?|Staff|Authors?|Contributors?)\\b)[^:：|｜]{1,80}[:：]\\s*`),   // By | Editor, 机构:
  new RegExp(`^\\s*Authors?\\s*:\\s*${BY_PNAMES}\\s+Original\\s+(?:link|URL|address|article)\\s*:\\s*https?:\\/\\/\\S+\\s*(?:Abstract\\s*:\\s*)?`),   // Authors: 人名 Original link: 网址 Abstract:
  new RegExp(`^\\s*(?:By|Authors?\\s*:)\\s*${BY_PNAMES}\\s*\\((?=[^()]{0,300}\\b${BY_PAREN_ROLE}\\b)[^()]{1,300}\\)\\s*`),   // Authors: 人名 (职务)
  new RegExp(`^\\s*By\\s+${BY_PNAMES}\\s*,\\s*(?:[A-Z][\\w&.'’-]*\\s+){0,3}${BY_ROLE_EN}\\s*(?:—|–|--)\\s*`),   // By 人名, Staff Reporter—
  new RegExp(`^\\s*(?:By|Authors?\\s*:)\\s+${BY_PNAMES}\\s*,\\s*${BY_CRED_TOK}(?:\\s*${BY_CRED_TOK}){0,29}?\\s+(?=${BY_STARTER}\\s+[\\w“"‘'(])`),   // By 人名 , 机构 + 正文句首
  new RegExp(`^\\s*作者\\s*[：:]\\s*${BY_NAMES_ZH}\\s+原文(?:链接|地址)\\s*[：:]\\s*https?:\\/\\/\\S+\\s*(?:摘要\\s*[：:]?\\s*)?`),   // 作者：人名 原文链接：网址 摘要
  new RegExp(`^\\s*作者\\s*[：:]\\s*[^（(，。：:\\n]{1,40}?[（(](?=[^（()）]{0,200}${BY_TITLE_ZH})[^（()）]{1,200}[）)]\\s*`),   // 作者：人名（职务）
  new RegExp(`^\\s*作者\\s*[：:]\\s*[^（(，。：:《\\n]{1,30}[，,]\\s*《[^》]{1,30}》\\s*`),   // 作者：人名，《刊名》
  new RegExp(`^\\s*作者\\s*[：:][^。！？\\n]{1,160}?${BY_TITLE_ZH}[。．]\\s*`),   // 作者：人名，机构 + 职务。
  new RegExp(`^\\s*作者\\s*[：:]\\s*${BY_NAMES_ZH}\\s*$`),   // 整段只有「作者：人名」
  new RegExp(`^\\s*文\\s*[|｜/／]\\s*(?:[^\\s|｜，。：:]{1,20}?(?:编辑部|编辑|记者|撰稿人|特约作者|作者)\\s*[：:]?\\s*|[\\u4e00-\\u9fff·]{2,4}\\s+)`),   // 文 | 机构编辑
];
/** 去掉开头的署名（BYLINE_RE 加 BYLINE_MORE，按顺序认出第一种就去掉）；认不出原样返回。
 *  去掉后只剩不到 40 字、以「…」结尾的半截话，返回空串（2026-12-22 BY1222b，见 BYLINE_STUB_RE） */
function stripByline(text) {
  const s = String(text || '');
  for (const re of [BYLINE_RE].concat(BYLINE_MORE)) if (re.test(s)) { const out = s.replace(re, ''); return BYLINE_STUB_RE.test(out) ? '' : out; }
  return s;
}
/* 摘要开头的更新时间（2026-12-27 CC1227，SiliconANGLE「UPDATED 18:22 EST / DECEMBER 24 2026 Artificial …」，译文「更新于美国东部时间 18:22 / 2026 年 12 月 24 日 根据……」） */
const UPDATED_HEAD_RE = [
  /^\s*(?:UPDATED|Updated)\s+\d{1,2}:\d{2}\s+E[SD]?T\s*\/\s*[A-Za-z]+\s+\d{1,2},?\s+\d{4}\s+(?=\S)/,
  /^\s*(?:更新于|更新时间[：:]?)\s*美国东部时间\s*\d{1,2}[:：]\d{2}\s*[\/／]\s*\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*(?=\S)/,
];
/* 同一句紧接着又出现一遍的只留一遍（2026-12-27 CC1227，The Verge 订阅的摘要把副题写了两遍） */
function dropRepeat(s) {
  const parts = s.split(/(?<=[。！？])|(?<=[.!?])\s+(?=[A-Z“"\u4e00-\u9fff])/), out = [];
  for (const p of parts) if (!(out.length && p.trim().length >= 20 && p.trim() === out[out.length - 1].trim())) out.push(p);
  return out.length === parts.length ? s : out.map(x => x.trim()).join(/[\u4e00-\u9fff]/.test(s) ? '' : ' ');
}
function stripDisclaimer(text, titles) {
  let s = String(text || '');
  if (!s) return s;
  for (const re of UPDATED_HEAD_RE) if (re.test(s)) { s = s.replace(re, ''); text = s; }
  { const d = dropRepeat(s); if (d !== s) { s = d; text = s; } }
  { const g = stripShareTip(s); if (g !== s) { s = g; text = s; } }   // 开头的网页分享提示（2026-12-26 HC1226，见 SHARE_TIP_RE）
  { const h = stripHead(s, titles); if (h !== s) { s = h; text = s; } }   // 开头的网站页头（2026-12-19 HC1219，见 stripHead）
  { const b = stripByline(s); if (b !== s) { s = b; text = s; } }   // 开头的署名行（2026-12-06；2026-12-22 BY1222 加作者 + 职务 + 日期、◎记者，见 BYLINE_MORE）
  /* 「如您有疑问……可以联系我们 某某@某某.com」后面没有句号、直接接正文：先把这一段连邮箱整段去掉 */
  s = s.replace(/[^。！？!?]{0,40}联系我们[：:\s]*[\w.+-]+@[\w-]+(?:\.[\w-]+)+[。.]?\s*/g, ' ');
  const parts = s.split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z㐀-鿿])/);
  let prevDrop = false;
  const kept = parts.filter(p => { const drop = DISCLAIMER_SENT_RE.some(re => re.test(p)) || (prevDrop && DISCLAIMER_FOLLOW_RE.some(re => re.test(p))); prevDrop = drop; return !drop; });   // 跟在声明句后面的「请遵守……」（2026-12-20，见 DISCLAIMER_FOLLOW_RE）
  if (kept.length === parts.length) return String(text || '');
  const out = kept.join(' ').replace(/\s{2,}/g, ' ').replace(/\s+([。！？])/g, '$1').replace(/([。！？][”」』）)]*)\s+(?=[\u3400-\u9fff“「《（(])/g, '$1').trim().replace(PAYWALL_DATELINE_RE, '');   // 中文句号后不留拼接时加的空格（2026-12-18）
  /* 开头那句是声明、去掉后紧接着的是小节标题（先知社区「……与作者无关。引言最近在关注……」，英文译文「… unrelated to the author. Introduction Recently, …」）：小节标题一起去（2026-12-20 CC1220） */
  return kept[0] !== parts[0] ? out.replace(SECTION_HEAD_RE, '') : out;
}
const SECTION_HEAD_RE = /^(?:(?:[一二三四五六七八九十]{1,3}、|\d{1,2}[.、．]|0x0?\d)\s*)?(?:引言|前言|序言)\s*(?=[\u3400-\u9fff“「《A-Za-z0-9])|^(?:(?:[IVX]{1,4}|\d{1,2})\.\s*)?(?:Introduction|Preface|Foreword)\s*[:：]?\s+(?=[A-Z])/;
/** 去掉推广语（2026-12-18 TR1218）：只去 PROMO_SENT_RE 这一类整句，别的文字原样（按句切开、原样拼回，不动空白）。
 *  用摘录的地方（publish.js 的 ledeSrc：安全动态 / 治理动态的显示与送译；今日看点候选的送译）经 ledeText 取：规则之前存下的摘录也生效，不重抓。
 *  其余声明句照旧只在显示时去（stripDisclaimer），送译文字不变，已有译文的缓存不受影响 */
function stripPromo(text, titles) {
  const s = stripHead(String(text || ''), titles);   // 开头的网站页头（2026-12-19 HC1219，见 stripHead）
  if (!PROMO_SENT_RE.some(re => re.test(s))) return s;
  const parts = (s.match(/[^。！？.!?]*[。！？.!?]*["”’)」』）]*\s*/g) || []).filter(Boolean);   // 每段 = 句子 + 句末标点 + 引号 + 后面的空白，拼起来就是原文
  return parts.filter(p => !PROMO_SENT_RE.some(re => re.test(p))).join('').trim();
}
/* 摘要开头的网站页头：remio「House Democrats Release 10-Part AI Bill of Rights」的摘要开头是
   「🎉 New Year Sale — 30% Off Annual Plans All Posts Voices Technology User Cases Content Lab YouTube Summaries Productivity House Democrats released …」，
   译文跟着是「🎉 新年促销——年度计划享 30% 折扣 所有文章 声音 技术 …… 生产力 众议院民主党人于 ……」：一句促销后面跟一串菜单词，直接接正文，中间没有句号，按整句去的那套拿不掉。
   只从开头往后剥：开头的符号 / emoji、促销句、一串首字母大写的短词（中文是一串空格隔开、不带标点的栏目名），剥到像正文的那一句为止——
   英文：串尾和标题的词重叠的那一截是正文的主语（前面可带 The / A / An），没有重叠的取最后一个大写词（后面接小写谓语）；
   中文：遇到 6 字以上、带标点或和标题有共同两字词的一段就是正文，正文前挂着的数字、单字、标题里有的英文名也算正文。
   防误伤：促销句要在最开头、用词像促销（「New Year Sale」「30% Off」「Annual Plans」「促销」「特惠」；「Sale of …」「Black Friday sales hit …」「年度报告」「订阅制」不算），
   而且后面还有页头词；没有促销句的菜单要 6 个词以上、其中至少 3 个是常见栏目词（Home、News、Posts、Technology；首页、新闻、文章、技术……），中文菜单里不能有「的」「在」这类单字；
   剥完剩下的要像一句话的开头（英文大写或数字开头、至少 40 字符，中文至少 10 个汉字），否则原样不动。正文中间一律不动。
   挂在 TR1218 推广语同样的几处：抓取时（fetchLede）、显示时（publish.decorate 对 summary / summaryZh，往期卡片在发布整理往期时）、比对时（evKey）、送译前（stripPromo / ledeText）；
   当期卡片旧译文开头带页头、这次送译的原文已不带的，摘要重译一次（translate.js，同 12-13 图片说明）；往期不重译 */
const HEAD_PROMO_EN = /\d+\s?%\s*off\b|\b(sales?|discounts?|deals?|offers?)\b[^.!?]{0,30}?\d+\s?%|\b(new year|black friday|cyber monday|holiday|christmas|summer|winter|spring|autumn|fall|flash|limited[- ]time|year[- ]end|anniversary)\s+(sale|offer|deal|discount|special)s?\b|\bannual plans?\b|\bsubscribe (now|today)\b|\bpromo code\b|\bfree trial\b|\bsave \d+\s?%/i;
const HEAD_PROMO_ZH = /促销|大促|特惠|限时(优惠|折扣|特惠|抢购|免费)|立即订阅|免费试用|优惠券|折扣码/;
const PROMO_LOWER = new Set(['off', 'on', 'for', 'your', 'all', 'plan', 'plans', 'annual', 'now', 'today', 'and', 'with', 'code', 'first', 'year', 'of', 'the', 'save', 'get', 'up', 'to']);   // 促销句里可以有的小写词
const NAV_EN = /^(home|news|latest|all|posts?|blogs?|articles?|stories|topics?|categories|sections?|about|contact|login|sign|subscribe|newsletters?|podcasts?|videos?|events?|webinars?|resources?|products?|pricing|solutions?|features?|docs|support|careers|press|opinion|business|technology|tech|science|politics|world|sports?|culture|reviews?|guides?|tutorials?|insights?|research|community|forum|shop|store|search|menu|more|voices|summaries|productivity|cases|labs?|content|youtube)$/i;
const NAV_ZH = /^(首页|主页|全部|所有文章|文章|新闻|资讯|快讯|博客|专题|栏目|分类|标签|关于|关于我们|联系|联系我们|登录|注册|订阅|搜索|视频|播客|技术|科技|产品|定价|价格|方案|解决方案|案例|用户案例|活动|社区|论坛|下载|帮助|更多|观点|声音|研究|报告|摘要|生产力|内容实验室|实验室|商店|招聘)$/;
const HEAD = { menuMin: 6, navMin: 3, latWin: 400, cjkWin: 160, latRest: 40, cjkRest: 10 };
const HEAD_SYM_RE = /^[\p{Extended_Pictographic}\p{So}\p{Sk}\uFE0F\u200D—–|•·»›&+\/-]+$/u;
const HEAD_NUM_RE = /^[$€£¥]?\d+([.,]\d+)*%?$|^\d+-[A-Za-z]+$/;
const HEAD_CAP_RE = /^[A-Z][\w'’&.-]*$/;
const HEAD_END_RE = /[.,;:!?)"”’]$/;
const headStem = w => w.toLowerCase().replace(/[’']s$/, '').replace(/(?<=\w{3})s$/, '');
const headWords = titles => new Set([].concat(titles || []).filter(Boolean).join(' ').split(/[^A-Za-z0-9]+/).filter(w => w.length >= 2).map(headStem));
const headBigrams = titles => { const g = new Set(); [].concat(titles || []).filter(Boolean).join(' ').replace(/[^\u3400-\u9fff]+/g, ' ').split(' ').forEach(seg => { for (let i = 0; i + 1 < seg.length; i++) g.add(seg.slice(i, i + 2)); }); return g; };
const cjkN = s => (String(s).match(/[\u3400-\u9fff]/g) || []).length;
function headEn(s, titles) {
  const win = s.slice(0, HEAD.latWin);
  let pos = win.match(/^[\s\p{Extended_Pictographic}\p{So}\uFE0F\u200D]*/u)[0].length, promo = false;
  const m = win.slice(pos).match(HEAD_PROMO_EN);
  if (m && m.index === 0 && m[0].split(/\s+/).every(w => !/^[a-z]/.test(w) || PROMO_LOWER.has(w.replace(/[^a-z]/g, '')))) { promo = true; pos += m[0].length; }
  const toks = [], re = /\S+/g; re.lastIndex = pos; let t;
  while ((t = re.exec(win))) {
    const w = t[0];
    if (HEAD_SYM_RE.test(w) || HEAD_NUM_RE.test(w)) toks.push({ w, i: t.index, cap: false });
    else if (HEAD_CAP_RE.test(w) && !HEAD_END_RE.test(w)) toks.push({ w, i: t.index, cap: true });
    else break;
  }
  if (!t) return null;   // 窗口里没走到正文
  const tw = headWords(titles);
  let k = toks.length;
  while (k > 0 && toks[k - 1].cap && tw.has(headStem(toks[k - 1].w))) k--;
  if (k < toks.length) { while (k > 0 && /^(the|a|an)$/i.test(toks[k - 1].w)) k--; }
  else { if (!toks.length || !toks[toks.length - 1].cap) return null; k = toks.length - 1; }
  const head = toks.slice(0, k), caps = head.filter(x => x.cap).length, nav = head.filter(x => x.cap && NAV_EN.test(x.w)).length;
  if (!promo && !(caps >= HEAD.menuMin && nav >= HEAD.navMin)) return null;
  const cut = k < toks.length ? toks[k].i : t.index, rest = s.slice(cut);
  if (!/^["“‘(]?[A-Z0-9]/.test(rest) || rest.length < HEAD.latRest) return null;   // 剩下的要像一句话的开头
  return { cut, why: promo ? '促销句' + (caps ? ' + 菜单 ' + caps + ' 词' : '') : '菜单 ' + caps + ' 词' };
}
function headZh(s, titles) {
  const win = s.slice(0, HEAD.cjkWin), bg = headBigrams(titles), tw = headWords(titles);
  const overlap = w => { for (let i = 0; i + 1 < w.length; i++) if (bg.has(w.slice(i, i + 2))) return true; return false; };
  const toks = [], re = /\S+/g; let t, promo = false;
  while ((t = re.exec(win))) {
    const w = t[0], n = cjkN(w);
    if (!toks.some(x => x.k !== 'sym') && HEAD_PROMO_ZH.test(w) && !/[，。！？；、]/.test(w)) { promo = true; toks.push({ w, i: t.index, k: 'promo' }); }
    else if (HEAD_SYM_RE.test(w)) toks.push({ w, i: t.index, k: 'sym' });
    else if (HEAD_NUM_RE.test(w)) toks.push({ w, i: t.index, k: 'num' });
    else if (/^[A-Za-z][\w'’&.-]*$/.test(w) && !HEAD_END_RE.test(w)) toks.push({ w, i: t.index, k: 'lat' });
    else if (n === 1 && w.length === 1) toks.push({ w, i: t.index, k: 'one' });
    else if (n >= 2 && n <= 5 && n === w.length && !overlap(w)) toks.push({ w, i: t.index, k: 'menu' });
    else break;
  }
  if (!t) return null;
  let k = toks.length;   // 正文前挂着的数字、单字、标题里有的英文名属于正文（「OpenAI 于 12 月……」）
  while (k > 0) { const x = toks[k - 1]; if ((x.k === 'lat' && tw.has(headStem(x.w))) || x.k === 'num' || x.k === 'one') k--; else break; }
  const head = toks.slice(0, k), menus = head.filter(x => x.k === 'menu').length, nav = head.filter(x => x.k === 'menu' && NAV_ZH.test(x.w)).length;
  if (head.some(x => x.k === 'one')) return null;   // 菜单里不会有「的」「在」这类单字
  const more = head.filter(x => x.k === 'menu' || x.k === 'lat' || x.k === 'num').length;
  if (!(promo ? more >= 2 : menus >= HEAD.menuMin && nav >= HEAD.navMin)) return null;
  const cut = k < toks.length ? toks[k].i : t.index, rest = s.slice(cut);
  if (cjkN(rest) < HEAD.cjkRest || /^[，。！？；：、）)」”]/.test(rest)) return null;
  return { cut, why: promo ? '促销句' + (menus ? ' + 菜单 ' + menus + ' 个' : '') : '菜单 ' + menus + ' 个' };
}
/* 2026-12-20 CC1220 周日内容检查第 10 项：摘要开头另两种「不是正文」的写法，同样只从开头剥，挂在 headWhy 上（显示、送译、比对、往期、旧译文重译几处跟着生效）——
   ① 致谢句：FPF「The State of State AI」的摘要开头是「Special thanks to Tatiana Rice (Senior Director, U.S. Legislation), … for their contributions to this report, …」，
      中文译文「特别感谢 Tatiana Rice（美国立法高级总监）、……（美国」（送译时在「U.S.」处断了句，译文整段是致谢）。英文认「Special / Many / Sincere … thanks to」「We thank」、带「for their / his / her」的「Thanks to」；
      中文认「特别 / 衷心 / 诚挚 / 特此 / 由衷感谢」「鸣谢：」「致谢：」。剥到这一句的句末（跳过 U.S.、D.C.、Dr. 这类缩写和省略号）；整段只有致谢的剥空（显示为没有摘要）。
   ② 网站页头的行动号召串：Group-IB 新闻稿页抓到的摘要整段是页头导航「Get 24/7 incident response assistance from our global team Prevent breaches, fraud, and brand abuse with … Enhance your portfolio by integrating Group-IB solutions Cyber Fraud Intelligence Platform …」，
      译文「获取我们全球团队提供的 24/7 事件响应协助 借助由单一平台驱动的…… 通过集成 Group-IB 解决方案来增强您的产品组合 ……」。HC1219 的页头规则只认促销句 + 栏目词，这种认不出。
      认法：开头是行动号召动词（Get / Request / Prevent / Enhance / Protect …，区分大小写；获取 / 借助 / 通过 / 预防 …），到第一个句末之前（没有句末就是整段）英文至少 120 字符、中文至少 40 字，
      其中「our / your / 24/7」（「我们 / 您 / 你的 / 24/7」）至少 2 处；英文还要有 3 处以上「小写词后面不加标点直接接大写词」（菜单串的特征），中文要有 4 段以上空格隔开的短语。
      剥到第一个句末；剩下的不像正文（英文不到 40 字符、中文不到 10 个汉字）或根本没有句末的，整段剥空 */
const ACK_EN_RE = /^\s*(?:(?:Special|Many|Sincere|Heartfelt|Huge|Big|Our sincere|A special) thanks (?:go(?:es)? )?to\b|Thanks to\b(?=[^.!?]{0,300}\bfor (?:their|his|her)\b)|We (?:would like to |wish to |want to )?(?:sincerely )?thank\b)/i;
const ACK_ZH_RE = /^\s*(?:(?:特别|衷心|诚挚|特此|由衷)感谢|(?:鸣谢|致谢)\s*[：:])/;
const CTA_EN_RE = /^\s*(?:Get|Request|Prevent|Enhance|Protect|Secure|Discover|Explore|Book|Schedule|Contact|Talk to|Speak (?:to|with)|Start|Try|Join|Download|Sign up|Subscribe|Learn (?:more|how)|See how|Stop|Defend|Detect|Stay)\b/;
const CTA_ZH_RE = /^\s*(?:获取|借助|通过|预防|立即|免费|联系|申请|预约|了解|探索|下载|注册|订阅|保护|提升|增强)/;
/* 小写词后面直接接一个首字母大写的行动号召动词（「…global team Prevent breaches…」「…single platform Enhance your portfolio…」）：网站把几个按钮文字拼成一串时才会这样（2026-12-20 CC1220c） */
const CTA_JOIN_RE = /[a-z0-9)]\s+(?:Get|Request|Prevent|Enhance|Protect|Secure|Discover|Explore|Book|Schedule|Contact|Start|Try|Join|Download|Subscribe|Stop|Defend|Detect|Stay)\s/g;
const ABBR_TOK_RE = /^[("“‘]?(?:(?:[A-Za-z]\.){2,4}|(?:Dr|Mr|Mrs|Ms|Prof|Inc|Ltd|Jr|Sr|St|No|vs|etc|Co|Corp|Gov|Sen|Rep|Dept|Gen|Lt|Col|Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec)\.)$/;
/** 英文第一个句末之后、正文开始的下标（跳过 U.S.、D.C.、Dr. 这类缩写和省略号）；没有返回 -1 */
function sentEndEn(s) {
  const re = /[.!?]["”’)]*(?=\s+["“‘(]?[A-Z0-9])/g; let m;
  while ((m = re.exec(s))) {
    if (s[m.index - 1] === '.' || s[m.index + 1] === '.') continue;   // 省略号
    if (s[m.index] === '.' && ABBR_TOK_RE.test(s.slice(0, m.index + 1).match(/\S+$/)[0])) continue;   // 缩写
    const e = m.index + m[0].length;
    return e + s.slice(e).match(/^\s*/)[0].length;
  }
  return -1;
}
/** 中文第一个句末之后的下标；没有返回 -1 */
function sentEndZh(s) { const m = s.match(/[。！？][”」』）)]*\s*/); return m ? m.index + m[0].length : -1; }
function ackHead(s, zh) {
  if (!(zh ? ACK_ZH_RE : ACK_EN_RE).test(s)) return null;
  const e = zh ? sentEndZh(s) : sentEndEn(s);
  return { cut: e < 0 ? s.length : e, why: '致谢句' };
}
function ctaHead(s, zh) {
  if (!(zh ? CTA_ZH_RE : CTA_EN_RE).test(s)) return null;
  const e = zh ? sentEndZh(s) : sentEndEn(s), block = (e < 0 ? s : s.slice(0, e)).trim();
  if (block.length < (zh ? 40 : 120)) return null;
  if ((block.match(zh ? /我们|您|你的|24\/7/g : /\b(?:our|your)\b|24\/7/gi) || []).length < 2) return null;
  /* 英文：小写接大写至少 3 处，或其中至少 2 处接的是行动号召动词（CC1220c：往期里截到 200 字的 Group-IB 页头只剩 2 处拼接，都是 Prevent / Enhance） */
  if (zh ? block.split(/\s+/).length < 4 : (block.match(/[a-z0-9)]\s+[A-Z]/g) || []).length < 3 && (block.match(CTA_JOIN_RE) || []).length < 2) return null;
  const rest = e < 0 ? '' : s.slice(e);
  return { cut: rest && (zh ? cjkN(rest) >= HEAD.cjkRest : rest.length >= HEAD.latRest) ? e : s.length, why: '页头行动号召串' };
}
/** 开头的网站页头：{ cut, why }，没有返回 null。titles：标题（可给数组，中英文都给）。先看致谢句、行动号召串（2026-12-20），再看促销句 + 菜单词串（12-19） */
function headWhy(text, titles) { const s = String(text || ''); if (!s) return null; const zh = isCjkText(s); return ackHead(s, zh) || ctaHead(s, zh) || (zh ? headZh(s, titles) : headEn(s, titles)); }
/** 去掉开头的网站页头，别的文字原样 */
function stripHead(text, titles) { const s = String(text || ''), h = headWhy(s, titles); return h ? s.slice(h.cut) : s; }
const ledeText = it => stripPromo(it && it.lede, it && [it.titleFull || it.title, it.title, it.titleZh]);
/** 原文页 → { status, lede }：简介够长就用简介（编辑写的导语），否则用正文开头几段；都不够下限也收下较长的那个（status: short） */
async function fetchLede(url, title) {
  const r = await request(url, { timeoutMs: 15000, maxBytes: 3 * 1024 * 1024, headers: { Accept: 'text/html,application/xhtml+xml' } });
  if ([401, 402, 403, 451].includes(r.status)) return { status: 'blocked', err: 'HTTP ' + r.status };
  if (r.status === 429 || r.status >= 500) return { status: 'error', err: 'HTTP ' + r.status };
  if (r.status !== 200) return { status: 'none', err: 'HTTP ' + r.status };
  const html = r.text();
  const desc = [metaContent(html, 'name', 'citation_abstract'), metaContent(html, 'property', 'og:description'), metaContent(html, 'name', 'description'), metaContent(html, 'name', 'twitter:description')]
    .map(d => stripDisclaimer(cleanSummary(d, title), title)).filter(usable).sort((a, b) => ledeLen(b) - ledeLen(a))[0] || '';
  const body = stripDisclaimer(cleanSummary(leadParagraphs(html), title), title);
  const cands = [desc, usable(body) ? body : ''].filter(Boolean);
  if (!cands.length) return withPub({ status: 'none' }, html);
  const min = c => isCjkText(c) ? LEDE.cjkMin : LEDE.latMin;
  const pick = cands.find(c => ledeLen(c) >= min(c)) || cands.sort((a, b) => ledeLen(b) - ledeLen(a))[0];
  const lede = cutLede(pick, 0, 0, true);
  if (!lede) return withPub({ status: 'short' }, html);
  return withPub({ status: ledeLen(lede) >= min(lede) * 0.8 ? (pick === desc ? 'ok' : 'body') : 'short', lede }, html);
}
/* 旧简述已经够用就不替换：
   中文 ≥ 100 字、英文 ≥ 360 字符的旧简述保留 */
const KEEP_OLD = { cjk: 100, lat: 360 };
const oldEnough = s => ledeLen(s) >= (isCjkText(s) ? KEEP_OLD.cjk : KEEP_OLD.lat);
/* 标题里的关键实体与关键词：英文词、缩写、数字（DNS、Cursor、5000），中文按两字一组（停训、扩展、波及）；摘录覆盖得比旧简述少就不用摘录 */
const KEY_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'how', 'what', 'why', 'new', 'are', 'its', 'has', 'have', 'was', 'were', 'will', 'can', 'not', 'but', 'about', 'after', 'ai']);
const normNum = s => String(s || '').toLowerCase().replace(/(\d),(\d)/g, '$1$2');
/* 句首常见的普通词（「Incident report: …」「How …」「New …」）：大写只因为在句首，不算专名；California、Cursor 这类句首专名照算 */
const START_COMMON = new Set(['incident', 'report', 'reports', 'how', 'why', 'what', 'when', 'where', 'who', 'new', 'the', 'a', 'an', 'inside', 'exclusive', 'update', 'updated', 'breaking',
  'analysis', 'opinion', 'study', 'research', 'warning', 'alert', 'here', 'this', 'these', 'after', 'before', 'top', 'meet', 'introducing', 'announcing', 'two', 'three', 'one', 'our', 'we', 'is', 'are', 'can', 'should', 'will', 'yes', 'no']);
function keyTokens(title) {
  const t = normNum(title);
  /* 英文只取专名、缩写和数字（首字母大写或全大写的词：California、OpenAI、DNS、5000），普通词（sues、attack）不算 */
  /* \u53e5\u9996\uff08\u6807\u9898\u5f00\u5934\u3001\u5192\u53f7\u6216\u7834\u6298\u53f7\u4e4b\u540e\uff09\u7684\u8bcd\u5927\u5199\u53ea\u662f\u56e0\u4e3a\u5728\u53e5\u9996\uff08\u300cIncident report: \u2026\u300d\uff09\uff0c\u9664\u975e\u662f\u7f29\u5199\u3001\u5185\u542b\u5927\u5199\uff08OpenAI\uff09\u6216\u6570\u5b57\uff0c\u4e0d\u7b97\u4e13\u540d */
  const lat = [];
  const re = /\b[A-Z][A-Za-z0-9.+-]*|\d[\d.]*/g;
  const src = String(title || '').replace(/(\d),(\d)/g, '$1$2');
  let m;
  while ((m = re.exec(src))) {
    const w = m[0], before = src.slice(0, m.index).trimEnd(), start = !before || /[:\uff1a\u2014\u2013-]$/.test(before);
    if (start && !/^[A-Z]{2,}|[a-z][A-Z]|^\d/.test(w) && START_COMMON.has(w.toLowerCase())) continue;
    const k = w.toLowerCase().replace(/[.+-]+$/, '');
    if (k.length >= 2 && !KEY_STOP.has(k)) lat.push(k);
  }
  const cjk = t.replace(/[^\u3400-\u9fff]+/g, ' ').trim().split(/\s+/).filter(Boolean).flatMap(seg => { const g = []; for (let i = 0; i + 1 < seg.length; i++) g.push(seg.slice(i, i + 2)); return g; });
  return [...new Set(lat.concat(cjk))];
}
/* \u82f1\u6587\u8bcd\u6309\u6574\u8bcd\u6bd4\uff08\u300cAG\u300d\u4e0d\u7b97\u5728\u300cagent\u300d\u91cc\uff09\uff0c\u4e2d\u6587\u4e24\u5b57\u7ec4\u6309\u5305\u542b\u6bd4 */
const hasTok = (s, k) => /^[a-z0-9]/.test(k) ? new RegExp('(^|[^a-z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])').test(s) : s.includes(k);
const coverage = (text, toks) => { if (!toks.length) return 1; const s = normNum(text); return toks.filter(k => hasTok(s, k)).length / toks.length; };
/** 这条的摘录能不能替换旧简述：有摘录、旧简述不够长、摘录覆盖标题关键词不少于旧简述 */
function ledeOk(it) {
  if (!it || !it.lede || (it.ledeV || 1) < LEDE_V) return false;
  const lede = ledeText(it);   // 去掉推广语后的摘录（2026-12-18 TR1218）：去完不剩字的不用
  if (!lede) return false;
  const old = String(it.summary || '');
  if (oldEnough(old)) return false;
  /* 只看旧简述里出现过的标题关键词：英文名、缩写、数字要全保住，中文关键词保住七成（太严会把只复述了标题的旧简述也留下来） */
  const toks = keyTokens(it.titleFull || it.title), o = normNum(old), n = normNum(lede);
  const had = toks.filter(k => hasTok(o, k));
  if (!had.length) return true;
  const lat = had.filter(k => /^[a-z0-9]/.test(k)), cjk = had.filter(k => !/^[a-z0-9]/.test(k));
  if (lat.some(k => !hasTok(n, k))) return false;
  if (isCjkText(old) !== isCjkText(lede)) return true;   // 旧简述是中文（AIHOT 改写）、摘录是英文原文：中文关键词没法比，只看英文名、缩写、数字
  return !cjk.length || cjk.filter(k => hasTok(n, k)).length / cjk.length >= 0.7;
}
const CAPTION_RULE_AT = '2026-12-28T08:00:00.000Z';   // 规则最近一次改动的时间（2026-12-28 补方括号署名与「is pictured」）
/** 要不要补：没补过（或上次是可重试的失败），且现有简述不够长 */
function needsLede(it, now) {
  if (!it || !it.url) return false;
  const u = it.origUrl || it.url;
  if (isGoogleNews(u) || skipUrl(u)) return false;
  const st = it.ledeStatus;
  /* 已存摘录开头是图片说明的（规则最近一次改动之前抓的）：按新规则再抓一次；之后抓的不再重抓，避免每轮都抓 */
  if (it.lede && st && String(st.at || '') < CAPTION_RULE_AT && caption.captionWhy(it.lede) && !oldEnough(it.summary)) return true;
  const stale = (it.ledeV || 1) < LEDE_V && st;   // 旧规则下补过的：按新规则再抓一次
  if (st && !stale && !(st.status === 'error' && st.tries < MAX_TRIES && now - new Date(st.at).getTime() >= RETRY_AFTER_MS)) return false;
  return !oldEnough(it.summary);
}
async function enrichLede(it) {
  const prev = it.ledeStatus || { tries: 0 };
  let r;
  try { r = await fetchLede(it.origUrl || it.url, it.title); } catch (e) { r = { status: 'error', err: String(e && e.message || e) }; }
  it.ledeStatus = Object.assign({ tries: (it.ledeV || 1) < LEDE_V ? 1 : (prev.tries || 0) + 1, at: new Date().toISOString(), status: r.status }, r.err ? { err: r.err } : {});
  it.ledeV = LEDE_V;
  takePub(it, r);   // 原文页发布日期（2026-12-06）
  if (r.lede && ledeLen(r.lede) > ledeLen(it.summary)) it.lede = r.lede; else delete it.lede;   // 新规则下摘不出合格的：清掉旧摘录
  return r.status;
}

async function runEnrich(items, shown, ctx, opts) {
  opts = opts || {};
  const now = Date.now();
  const res = { done: 0, ok: 0, body: 0, none: 0, blocked: 0, error: 0, left: 0 };
  if (ctx.enrichPauseUntil && now < ctx.enrichPauseUntil) { res.paused = true; return res; }
  const seen = new Set();
  const todo = [];
  /* shown 里标了 view 的是三个动态页正在展示的条目：摘要缺失或过短时也补（其余只补 Google News 条目） */
  const wantIds = new Set(shown.filter(s => s.view).map(s => s.id));
  for (const s of shown) {
    const it = items.get(s.id);
    if (it && !seen.has(it.id) && (s.titleOnly ? needsTitle(it) : (needsEnrich(it, now, wantIds.has(it.id)) || (wantIds.has(it.id) && needsTitle(it))))) { seen.add(it.id); todo.push(it); }   // titleOnly：今日看点的栏目外候选，只补截断标题   // 标题可能被截断的也抓一次原文页（2026-11-19）
  }
  const run = todo.slice(0, opts.perRun || PER_RUN);
  res.left = todo.length - run.length;
  let googleFails = 0;
  const descs = descIndex(items);
  for (let i = 0; i < run.length; i++) {
    try {
      const e = await enrichOne(run[i], descs);
      res[e.status] = (res[e.status] || 0) + 1;
      googleFails = 0;
    } catch (err) {
      res.error++;
      if (++googleFails >= 2) {
        ctx.enrichPauseUntil = Date.now() + PAUSE_MS;
        res.paused = true; res.pauseReason = String(err.message || err);
        res.left += run.length - i - 1;
        break;
      }
    }
    res.done++;
    if (i + 1 < run.length) await sleep(opts.gapMs == null ? GAP_MS : opts.gapMs);
  }
  /* 简述补长（2026-11-21）：shown 里标了 lede 的（安全动态页的条目与今日看点），每轮最多 LEDE_PER_RUN 条 */
  if (!res.paused) {
    const lt = []; const ls = new Set();
    for (const s of shown) { const it = s.lede && items.get(s.id); if (it && !ls.has(it.id) && needsLede(it, now)) { ls.add(it.id); lt.push(it); } }
    const lrun = lt.slice(0, opts.ledePerRun || LEDE_PER_RUN);
    res.lede = { done: 0, left: lt.length - lrun.length };
    for (let i = 0; i < lrun.length; i++) {
      const st = await enrichLede(lrun[i]);
      res.lede[st] = (res.lede[st] || 0) + 1; res.lede.done++; res.done++;
      if (i + 1 < lrun.length) await sleep(opts.gapMs == null ? GAP_MS : opts.gapMs);
    }
  }
  return res;
}

module.exports = { withPub, takePub, stripDisclaimer, stripShareTip, stripByline, BYLINE_MORE, stripPromo, stripHead, headWhy, HEAD, ledeText, PROMO_SENT_RE, cutLede, fetchLede, needsLede, ledeOk, keyTokens, stripLead, enrichLede, ledeLen, isCjkText, LEDE, fullTitle, applyTitle, maybeTruncated, needsTitle, enDangling, runEnrich, enrichOne, needsEnrich, enrichPending, decodeGoogleNews, fetchSummary, firstParagraph, usable, isGoogleNews, isShortSummary, summaryWeight, RUN_GAP_MS, GOV_HOSTS };
