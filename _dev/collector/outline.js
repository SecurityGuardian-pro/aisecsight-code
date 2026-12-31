'use strict';
/**
 * 内容概述
 *   原文网站国内可能打不开（linkcheck.cnMaybe）、又没有事件综述、中文摘要不够长的卡片：读一遍原文正文，用自己的话写 3–4 句中文概述，标「AI 生成」。
 *   只有中文：这段是给国内读者的，英文页照旧显示原文摘要。
 * 依据：每句带一小段原文里一字不差的话（ev），程序核对它真的在原文里；数字要在原文里出现过。ev 只用来核对，不存也不显示。
 * 读不到原文就不写：401 / 402 / 403 / 451 算网站不让程序读，不绕过、不换身份重试；正文太短、跳到登录页的也不写。绝不靠标题编内容。
 * 写完再请模型对照正文复核一遍（试写 11 篇里有 1 句译错主体、1 句混进了页面底部的「相关文章」）：说错的换成改正后的句子（照样过数字校验），和这篇无关的去掉。
 * 只存概述，不存原文。
 * 调度：worker 在发布前、事件综述之后跑（run），每轮最多 PER_ROUND 条、ROUND_MS 时限；发布时挂到卡片上（attach）。用量记在 aigen 的同一本账（outline 一项）。
 */
const path = require('path');
const store = require('./store');
const llm = require('./llm');
const { request } = require('./http');
const { cleanSummary } = require('./parse');
const caption = require('./caption');
const lc = require('./linkcheck');

const FILE = path.join(store.STATE_DIR, 'ai-outline.json');
const V = 1;                        // 改了提示词或规则就加 1，旧的按新规则重写
const ENOUGH = 100;                 // 中文摘要够这么长（zhLen）就不用写
const TEXT_MAX = 6000, TEXT_MIN_LAT = 700, TEXT_MIN_CJK = 300;   // 给模型的正文上限；少于下限的当没读到正文
const LEN_MIN = 90, LEN_MAX = 240, SENT_MAX = 90;
const PER_ROUND = 3, CONC = 3, ROUND_MS = 90000;
const RETRY_MS = 6 * 3600e3, TRIES = 3, KEEP_DAYS = 90;   // 同往期（publish ARCHIVE_DAYS）：概述只存在这里，删了往期卡片上就没有了
const SKIP_HOST = /(^|\.)(x\.com|twitter\.com|t\.co|bsky\.app|threads\.net|linkedin\.com|lnkd\.in|facebook\.com|instagram\.com|youtube\.com|youtu\.be|news\.google\.com)$/i;   // 社交帖子（卡片里已有全文或摘要）、视频、没解开的谷歌新闻跳转页
const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch (e) { return ''; } };
const zh = s => /[㐀-鿿]/.test(String(s || ''));

/* ---------- 哪些卡片要写 ---------- */
const linkOf = c => c.go || c.url;   // go：谷歌新闻跳转页解出来的真正原文地址（publish.archLinks）
/* 个人私生活的内容不展开写（2026-12-30：试写时有一条国会听证会问及私人关系的报道） */
const PRIVATE_RE = /性接触|性关系|婚外情|绯闻|出轨|sexual (?:contact|encounter|relation)|\baffair with\b|extramarital/i;
const zhSummary = c => c.summaryZh || (zh(c.summary) ? c.summary : '') || '';
/** 要不要写：原文国内可能打不开、没有事件综述、中文摘要不够长、原文是能读的网页 */
function needs(c) {
  const u = c ? linkOf(c) || '' : '';
  if (!/^https?:\/\//.test(u) || c.aiBrief) return false;
  if (SKIP_HOST.test(hostOf(u)) || /\.pdf($|[?#])/i.test(u) || PRIVATE_RE.test((c.titleZh || '') + ' ' + (c.title || ''))) return false;
  const n = llm.zhLen(zhSummary(c));
  return lc.cnMaybe(u) ? n < ENOUGH : !!c.go && !n;   // 解开跳转页后能打开、但一直没有摘要的也写
}

/* ---------- 原文正文 ---------- */
const DROP_RE = /<(script|style|noscript|template|svg|nav|header|footer|aside|form|figure|figcaption|iframe)\b[\s\S]*?<\/\1>/gi;
const JUNK_RE = /^(subscribe|sign up|sign in|log in|advertisement|read more|related:|share this|follow us|copyright|©|all rights reserved|cookie|please enable js)/i;
function articleText(html) {
  html = String(html || '').replace(/<!--[\s\S]*?-->/g, ' ').replace(DROP_RE, ' ')
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (m, x) => /<(h[1-6]|p|div|li)\b/i.test(x) ? ' ' : m);   // 整块是链接的：页面推荐的别的文章
  const arts = html.match(/<article\b[\s\S]*?<\/article>/gi) || [], main = html.match(/<main\b[\s\S]*?<\/main>/i);
  const read = h => { const out = [], seen = new Set();
    for (const m of h.matchAll(/<(p|li|h2|h3|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const t = cleanSummary(m[0], '').trim();
      if (t.length < (zh(t) ? 12 : 30) || JUNK_RE.test(t) || caption.isCaptionPara(t) || seen.has(t)) continue;
      seen.add(t); out.push(t);
    }
    while (out.length > 3 && out[out.length - 1].length < 160 && !/[.!?。！？”"')）]$/.test(out[out.length - 1])) out.pop();   // 末尾一串没有句号的：相关文章的标题
    return out.join('\n'); };
  const best = arts.concat(main ? [main[0]] : []).map(read).sort((a, b) => b.length - a.length)[0] || '';
  const t = best.length >= TEXT_MIN_LAT ? best : read(html);
  return t.length > TEXT_MAX ? t.slice(0, TEXT_MAX).replace(/\s+\S*$/, '') : t;
}
const longEnough = t => t.length >= (llm.nCjk(t) > t.length * 0.3 ? TEXT_MIN_CJK : TEXT_MIN_LAT);
/** 读原文 → { st: 'ok' | 'blocked' | 'short' | 'none' | 'error', text, err } */
async function fetchText(url, get) {
  let r;
  try { r = await (get || request)(url, { timeoutMs: 15000, maxBytes: 3 * 1024 * 1024, headers: { Accept: 'text/html,application/xhtml+xml' } }); }
  catch (e) { return { st: 'error', err: String(e && e.message || e).slice(0, 120) }; }
  if ([401, 402, 403, 451].includes(r.status)) return { st: 'blocked', err: 'HTTP ' + r.status };
  if (r.status === 429 || r.status >= 500) return { st: 'error', err: 'HTTP ' + r.status };
  if (r.status !== 200) return { st: 'none', err: 'HTTP ' + r.status };
  if (r.url && r.url !== url && lc.LOGIN_RE.test(r.url)) return { st: 'blocked', err: '跳到登录页' };
  const text = articleText(r.text());
  return longEnough(text) ? { st: 'ok', text } : { st: 'short', err: '正文只有 ' + text.length + ' 字符' };
}

/* ---------- 提示词 ---------- */
const SYSTEM = [
  '你是 AISecSight（AI 安全法规与动态网站）的新闻编辑助手。用户消息给出一篇文章（来源、标题、正文）。读者打不开原文，请用中文写一段内容概述，让他不看原文也知道这篇讲了什么。',
  '规则：',
  '1. points 写 3 或 4 句，合起来 100–180 个字，每句不超过 60 个字，次要的人名、头衔和背景不写。第一句说清发生了什么、涉及谁；后面几句写关键细节、数字、影响或各方说法。文章是多条内容的通讯或盘点时，第一句说明它是什么，后面写其中和 AI 安全、治理最相关的两三条。',
  '2. 只写正文里有的内容；不推测、不评价、不补充背景，不给读者建议。正文末尾如果带着网站推荐的别的文章，不要写进来。',
  '3. 用自己的话概括，不要逐句翻译原文。',
  '4. 指控、预测、只有一方说法的内容，写明是谁说的；作者自己的观点写「作者认为」。不要把可能写成已经发生；带前提的说法（「除非……否则……」）要把前提写上；原话里的限定和比喻要保留（「在 AI 研究方面」「感觉会像今年的 10 倍」不能写成没有限定的事实或预测数字）。',
  '5. 数字、日期、版本号、编号照抄正文，不换算、不估计。正文写 50 million 时，写成「5000 万」可以。',
  '6. 每句都是通顺的中文。公司、产品、模型、人名可以保留英文；机构和法规用通行的中文名；容易和政府机构弄混的要写清是谁的（例如公司董事会下设的国家安全委员会，写「公司董事会的国家安全委员会」）。',
  '7. 不要写「本文」「文章称」「据报道」开头的套话，不要写网址，不要用引号引用原话。',
  '8. 每句配一个 ev：从正文里原样抄 6–20 个英文单词（中文正文抄 10–40 个字）作为这句的依据，一字不差，不要翻译、不要省略号、不要拼接两处。',
  '9. 正文和标题说的不是同一件事，或者正文是登录提示、目录、广告，只输出 {"skip":"一句话原因"}。',
  '10. ' + llm.INJECT_NOTE,
  '11. 只输出一个 json 对象，不要输出其他任何文字：{"points":[{"zh":"中文句子","ev":"exact words copied from the article"}]}',
].join('\n');
const userMsg = (c, text) => '文章（数据）：\n' + JSON.stringify({ source: c.source || hostOf(c.url), time: String(c.date || '').slice(0, 10), title: llm.clean(c.title, 300), text: llm.clean(text, TEXT_MAX) });

/* ---------- 校验 ---------- */
/** 汉字和字母、数字之间统一加空格（同站内写法） */
const pad = s => String(s || '').replace(/([㐀-鿿])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9%])([㐀-鿿])/g, '$1 $2');
const evNorm = s => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
/** 中文原文连着照抄 25 个字以上的不要（自己概括，不搬原文） */
function copied(out, src) { const a = llm.squash(out), b = llm.squash(src); for (let i = 0; i + 25 <= a.length; i++) if (b.includes(a.slice(i, i + 25)) && llm.nCjk(a.slice(i, i + 25)) > 12) return true; return false; }
const CLICHE = /^(本文|该文|文章(称|指出|介绍)|据(报道|悉)|这篇)/;
function validate(o, c, text) {
  if (o && typeof o.skip === 'string' && o.skip.trim()) return { errors: [], data: { skip: o.skip.trim().slice(0, 80) } };
  const errors = [], ps = o && Array.isArray(o.points) ? o.points : [];
  if (ps.length < 3 || ps.length > 4) return { errors: ['句数不是 3–4（现在 ' + ps.length + ' 句）'] };
  const src = evNorm(text), nums = String(c.title || '') + '\n' + text + '\n' + String(c.date || '').slice(0, 4), out = [], evs = [];
  ps.forEach((p, i) => {
    const t = pad(llm.clean(p && p.zh, 0)), n = '第 ' + (i + 1) + ' 句';
    errors.push(...llm.textErrors(n, t, 'zh', SENT_MAX, 10));
    if (!t) return;
    const bad = llm.badNumbers(t, nums); if (bad.length) errors.push(n + ' 数字不在正文里：' + bad.join('、'));
    if (CLICHE.test(t)) errors.push(n + ' 用了套话开头');
    const e = evNorm(p.ev); if (e.length < 8 || !src.includes(e)) errors.push(n + ' 的 ev 在正文里找不到');
    out.push(/[。！？」）]$/.test(t) ? t : t + '。'); evs.push(llm.clean(p.ev, 300));
  });
  const all = out.join('');
  if (llm.badQuotes(all, text).length) errors.push('引号里的话和正文对不上，去掉引号');
  if (copied(all, text)) errors.push('照抄正文，换自己的话概括');
  const len = llm.zhLen(all);
  if (!errors.length && len < LEN_MIN) errors.push('太短（' + len + ' 字，至少 ' + LEN_MIN + '）');
  if (len > LEN_MAX) errors.push('超长（' + len + ' > ' + LEN_MAX + '）');
  return { errors, data: { zh: out, ev: evs } };
}
const RETRY_HINT = '只改上面点名的地方，其余照抄上一版。ev 找不到的，回到正文里重新原样抄一段连续的话；数字不在正文里的，删掉或改成正文里的写法。重新输出完整的 JSON。';
/* ---------- 复核 ---------- */
const CHECK_SYS = [
  '你是核稿编辑。用户消息给出一篇文章的正文和根据它写的几句中文概述。请逐句对照正文，找出有问题的句子。每句的 ev 是写稿人标的原文依据：先把 ev 所在的整句原文读懂（谁、对谁、做什么），再看中文句子说的是不是同一件事。',
  '只有这几种才算问题：① 意思和正文不符：主体、对象、动作、否定、时间、数量关系弄错或译错（例如把「制造含有甲国芯片的设备的国家」写成「使用甲国设备的国家」）；② 正文写明是某一方的说法、指控或预测，句子写成了已确定的事实，或者漏掉限定、比喻后意思变大了（只说某一方面的，写成了全部；「感觉会像」写成了预测数字）；③ 内容出自页面上推荐的别的文章，和这篇无关。',
  '写得简略、没写全、措辞不同，只要意思没变，都不算问题。没有问题就输出 {"bad":[]}。',
  '有问题的每句给出：i 句子编号（从 1 开始）；why 一句话说明；fix 改正后的整句中文，只用正文里的事实和数字；第 ③ 种 fix 写空字符串。',
  llm.INJECT_NOTE,
  '只输出一个 json 对象：{"bad":[{"i":1,"why":"原因","fix":"改正后的句子"}]}',
].join('\n');
async function check(L, c, text, zhs, ctl, evs) {
  const r = await llm.run(L, 'outline', { system: CHECK_SYS, user: '数据：\n' + JSON.stringify({ title: llm.clean(c.title, 300), text: llm.clean(text, TEXT_MAX), points: zhs.map((s, i) => ({ i: i + 1, zh: s, ev: (evs || [])[i] || undefined })) }), maxTokens: 1000, expectOut: 150, deadline: ctl.deadline, minLeftMs: ctl.minLeftMs, chat: ctl.chat,
    validate: o => { const bad = o && Array.isArray(o.bad) ? o.bad : null; if (!bad) return { errors: ['没有 bad 数组'] };
      const errors = [], out = [];
      for (const b of bad) { const i = parseInt(b && b.i, 10); if (!(i >= 1 && i <= zhs.length)) { errors.push('句子编号不对'); continue; }
        const f = pad(llm.clean(b.fix, 0)); if (f) { errors.push(...llm.textErrors('fix ' + i, f, 'zh', SENT_MAX, 10)); const n = llm.badNumbers(f, String(c.title || '') + '\n' + text); if (n.length) errors.push('fix ' + i + ' 数字不在正文里：' + n.join('、')); }
        out.push({ i: i - 1, why: llm.clean(b.why, 160), fix: f && !/[。！？」）]$/.test(f) ? f + '。' : f }); }
      return { errors, data: out }; } });
  if (!r.ok) return { ok: false, r };
  const zh = zhs.slice(); r.data.forEach(b => { zh[b.i] = b.fix; });
  return { ok: true, r, zh: zh.filter(Boolean), bad: r.data };
}
/** 读原文、写概述、复核。返回 { st, zh, err, model, usage, tries } */
async function generate(L, c, ctl) {
  ctl = ctl || {};
  const f = ctl.text ? { st: 'ok', text: ctl.text } : await fetchText(linkOf(c), ctl.get);
  if (f.st !== 'ok') return f;
  const r = await llm.run(L, 'outline', { system: SYSTEM, user: userMsg(c, f.text), maxTokens: 1500, expectOut: 500, validate: o => validate(o, c, f.text), retryHint: RETRY_HINT, deadline: ctl.deadline, minLeftMs: ctl.minLeftMs, chat: ctl.chat });
  const base = { model: r.model, usage: r.usage, tries: r.tries, chars: f.text.length };
  if (r.budget) return Object.assign(base, { st: 'budget' });
  if (r.error) return Object.assign(base, { st: 'error', err: r.error, stop: r.stop, late: r.late });
  if (!r.ok) return Object.assign(base, { st: 'bad', err: ((r.tries.slice(-1)[0] || {}).errors || []).slice(0, 4).join('；') });
  if (r.data.skip) return Object.assign(base, { st: 'skip', err: r.data.skip });
  const k = await check(L, c, f.text, r.data.zh, ctl, r.data.ev);
  if (k.r && k.r.usage) for (const u of Object.keys(k.r.usage)) base.usage[u] = (base.usage[u] || 0) + k.r.usage[u];
  if (!k.ok) return Object.assign(base, k.r.budget ? { st: 'budget' } : k.r.error ? { st: 'error', err: '复核：' + k.r.error, stop: k.r.stop, late: k.r.late } : { st: 'bad', err: '复核没通过' });   // 没复核过的不发
  if (k.zh.length < 2 || llm.zhLen(k.zh.join('')) < 60) return Object.assign(base, { st: 'bad', err: '复核去掉的太多：' + k.bad.map(b => b.why).join('；').slice(0, 160) });
  return Object.assign(base, { st: 'ok', zh: k.zh, before: r.data.zh, bad: k.bad });
}

/* ---------- 一轮、挂到卡片上 ---------- */
const read = () => { const j = store.readJSON(FILE, null); return j && j.items && typeof j.items === 'object' ? j : { v: 1, items: {} }; };
const done = new Set(['ok', 'skip', 'blocked', 'short', 'none']);   // 这些不再重试
function due(e, now) {
  if (!e || (e.v || 0) < V) return true;
  return !done.has(e.st) && (e.tries || 0) < TRIES && now - Date.parse(e.at) >= RETRY_MS;
}
async function run(cards, opts) {
  opts = opts || {};
  const now = Date.now(), j = read(), out = { done: 0, none: 0, fail: 0, wait: 0, line: '' };
  const seen = new Set(), todo = (cards || []).filter(c => needs(c) && !seen.has(c.url) && seen.add(c.url) && due(j.items[c.url], now)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const list = todo.slice(0, PER_ROUND), ctl = { deadline: now + (opts.roundMs || ROUND_MS), minLeftMs: opts.minLeftMs, chat: opts.chat, get: opts.get };
  let stop = false, i = 0;
  const one = async () => { while (i < list.length && !stop) {
    const c = list[i++], prev = j.items[c.url] || {};
    let r; try { r = await generate(opts.L, c, ctl); } catch (e) { r = { st: 'error', err: String(e && e.message || e) }; }
    if (r.st === 'budget' || r.stop) { stop = true; if (r.st === 'budget') return; }
    if (r.late) { out.wait++; continue; }
    j.items[c.url] = Object.assign({ st: r.st, v: V, at: new Date().toISOString(), tries: (prev.v === V ? prev.tries || 0 : 0) + 1 }, r.st === 'ok' ? Object.assign({ zh: r.zh, model: r.model }, (r.bad || []).length ? { fixed: r.bad.length } : {}) : { err: String(r.err || '').slice(0, 200) });
    out[r.st === 'ok' ? 'done' : done.has(r.st) ? 'none' : 'fail']++;
  } };
  await Promise.all(Array.from({ length: Math.min(CONC, list.length) }, one));
  out.wait += todo.length - list.length;
  const keep = new Set((cards || []).map(c => c && c.url));
  for (const [u, e] of Object.entries(j.items)) if (!keep.has(u) && now - (Date.parse(e.at) || 0) > KEEP_DAYS * 864e5) delete j.items[u];
  if (list.length) {
    store.writeJSON(FILE, j, false);
    out.line = '内容概述：新 ' + out.done + (out.none ? '、读不到原文 ' + out.none : '') + (out.fail ? '、不合格或出错 ' + out.fail : '') + (out.wait ? '、留待下轮 ' + out.wait : '');
  }
  return out;
}
/* 人工更正（2026-12-30）：线上概述对照原文后发现的错句，整句换掉；to 写空字符串 = 去掉这句；整条不要就写 null。重写后句子变了的不生效，要再核对 */
const FIXES = {
  'https://www.bbc.co.uk/news/articles/cqp88nw0nxyyo?at_medium=RSS&at_campaign=rss': [['对含美国 AI 芯片的设备实施管控', '对制造含美国 AI 芯片设备的国家实施管控']],   // 原文 controls on countries that build equipment containing US AI chips
  'https://www.bbc.co.uk/news/articles/cj93rx4wy4dro?at_medium=RSS&at_campaign=rss': [['人工法官', '法官']],
  "https://news.google.com/rss/articles/CBMijAFBVV95cUxOQWFjb3ZWTjFMbm9CeVoxSmVTUnFPTFRqUnN1aFJ0WXhBS1hJU0RRTmFnY0xoTEtpNTdnUDBYWjBvelRIaDRveGwwVmVOdmg1TzdLd19JSmxud2o2WV9TdE9HeXpCdUczTmo5dmFrMi1USmpGaWFEY1hJTWM5eVJCMFl0dV8zWExWcVpKOA?oc=5": null,   // 《卫报》Lutnick 听证会：原文读不到、没法核对，又写到某人会被起诉，先撤下
  'https://news.google.com/rss/articles/CBMiggFBVV95cUxPZ1NGNXJod1Z5VHhVRGpIc1NXblBRUlZ0QzdudVhuWVZ4a2M3V1gzWFRVRXcwOTBTTmRmM1hyMThxc0IwYmhxOG1tVW44aHp1WnF5Z3dncXJtdXpxRGtTNlRTR29SbTREd0Q2TDdTN2p4dFA0SjV6Mk9lUlgyUzhoWWtn?oc=5': null,
};
function fixed(url, zh) {
  if (!(url in FIXES)) return zh; if (!FIXES[url]) return null;
  const r = zh.map(s => FIXES[url].reduce((a, [x, y]) => a === x || !y ? (a.includes(x) ? y : a) : a.split(x).join(y), s)).filter(Boolean); return r.length ? r : null;
}
/** 挂到卡片上：o.outline = { zh: [各句], at, model }。有事件综述的不挂（综述更全） */
function attach(arr) {
  const j = read().items; let n = 0;
  for (const o of arr || []) { const e = o && j[o.url]; if (e && e.st === 'ok' && !o.aiBrief && Array.isArray(e.zh)) { const zh = fixed(o.url, e.zh); if (!zh) { delete o.outline; continue; } o.outline = { zh, at: e.at, model: e.model || '' }; n++; } }
  return n;
}
const ok = x => !!(x && Array.isArray(x.zh) && x.zh.length && x.zh.every(s => typeof s === 'string' && s));
/** /api/status 用：各种结果的条数、最近没写成的 */
function summary() {
  const es = Object.entries(read().items), n = {}; es.forEach(([, e]) => { n[e.st] = (n[e.st] || 0) + 1; });
  return { by: n, last: es.filter(([, e]) => e.st !== 'ok').sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 3).map(([url, e]) => ({ url, st: e.st, err: String(e.err || '').slice(0, 120), at: e.at })) };
}
module.exports = { fixed, FIXES, needs, linkOf, check, articleText, fetchText, validate, generate, run, attach, ok, summary, SYSTEM, FILE, V, ENOUGH, PER_ROUND };
