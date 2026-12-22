/**
 * 法规向导。
 * 回答 3 个问题（你是谁 / 面向哪些地区 / 涉及什么），按 data/law-tags.json 的标签从法规库里挑出要关注的法规，分「必须遵守」「建议参考」「正在立法」，
 * 再从合规日历（同一份 calendar 数据）里挑最近 3 个关键日期。电脑版（/guide.json → 页面画）、手机版（服务器直出）、页签 noscript 都用这里的 compute。
 *
 * 网址参数（分享链接，同事打开看到同一份清单）：r=dev|app|use（单选）&g=cn,eu,us,apac,other&s=<州>&t=pi,gen,agent,hr,minor，例如 /guide?r=app&g=cn,eu&t=pi,gen
 * 筛选规则（AISecSight 核对结论 2026-12-09「页面怎么用标签」）：
 *   - 地区：法规的 group 在所选地区里；一个都没选 = 全部地区。「国际」不按地区筛，一律放「建议参考」、折叠显示（身份、适用条件照样筛）。
 *   - 管谁：标签 who 里有所选身份，或有「所有人」（all）。做大模型 = 开发者（dev），做 AI 产品或服务 = 产品提供者（provider），企业内部使用 AI = 部署使用者（deployer）。
 *   - 适用条件：不算「通用网络安全」（sec，只是描述）；法规的适用条件为空 → 显示；不为空 → 和所选有任一重合就显示（「或」）。
 *   - 美国州法：选了州只显示这些州的（联邦的照常显示），没选州显示全部州。中国地方性法规放在「中国」下，名称旁标「地方：深圳 / 上海」。
 *   - 「正在立法」（pending）：按地区单列一行，默认收起，不看身份和适用条件。「不列」（none）与已失效的不显示。
 *   - 没选身份：不出结果（页面提示先选身份）。
 * 每行「管你：」取法规库「适用对象」原话（太长的在标点处截断，末尾的条款号保留），不是 AI 写的；悬停 / 点开看完整的适用对象和主要义务前 3 条。
 * 时间轴：合规日历里涉及结果中法规（必须遵守、建议参考）的日期，最多 1 个刚过去的（14 天内，同日历）+ 接下来的，共 3 个；
 *   说明里带「高风险」的没选「高风险用途」不显示，带「GPAI / 通用目的」的不是「做大模型」不显示，免得把不相关的截止日排上来。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROLES = [['dev', 'dev', '做大模型', 'Building AI models'], ['app', 'provider', '做 AI 产品或服务', 'Offering AI products or services'], ['use', 'deployer', '企业内部使用 AI', 'Using AI inside my organisation']];
const ROLE_WHO = Object.fromEntries(ROLES.map(r => [r[0], r[1]]));
const REGIONS = [['cn', '中国', 'China'], ['eu', '欧盟', 'EU'], ['us', '美国', 'US'], ['apac', '亚太', 'Asia-Pacific'], ['other', '其他', 'Other']];
const REGION_NAME = Object.fromEntries(REGIONS.map(r => [r[0], [r[1], r[2]]]).concat([['intl', ['国际', 'International']]]));
/* 地区颜色：同电脑版法规库（--cn、--eu、--us、--apac、--intl、--other） */
const REGION_COLOR = { cn: '#dc2626', eu: '#2563eb', us: '#0d9488', apac: '#16a34a', intl: '#7c3aed', other: '#64748b' };
const TOPICS = [['pi', '个人信息', 'Personal data'], ['gen', '生成内容', 'Generated content'], ['agent', '智能体', 'AI agents'], ['hr', '高风险用途', 'High-risk uses'], ['minor', '未成年人', 'Minors']];
const TOPIC_HINT = { hr: ['招聘、信贷、医疗、教育、执法等', 'hiring, credit, health, education, law enforcement, etc.'] };
const MUST_SHOW = 5;   // 每栏「必须遵守」先列 5 部，其余收起
const DATES = 3;       // 时间轴最多 3 个日期
/* 同一地区里的顺序：命中所选适用条件多的在前 → 十大法规与标准里的在前（按十大的名次）→ AI 专门的在前 → 国家层面在地方前 → 法律、法规规章、政策行政令、标准、框架指南 → 生效日新的在前；
   再把每个所选适用条件命中的第一部提到最前（先列的 5 部里每个所选条件至少有一部：选了个人信息和生成内容，《个人信息保护法》不会被 5 部生成内容规章挤进收起里） */
const KIND_RANK = { '法律': 0, '法规与规章': 1, '政策与行政令': 2, '标准': 3, '框架与指南': 4, '国际文件': 5 };
const LAPSED = /失效|搁置|撤销|撤回|废止/;

/* ---------- 标签文件、laws-en.json：按修改时间缓存（文件不在返回 null） ---------- */
const JC = new Map();
function loadJSON(f) {
  let st; try { st = fs.statSync(f); } catch (e) { return null; }
  const c = JC.get(f);
  if (c && c.at === st.mtimeMs) return c.data;
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  JC.set(f, { at: st.mtimeMs, data });
  return data;
}
const loadTags = root => loadJSON(path.join(root, 'data', 'law-tags.json'));

/* ---------- 网址参数 ---------- */
const list = v => String(v || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
/** sp：URLSearchParams 或 { r, g, s, t }；states：可选的州代码（标签文件 enum.states 的键）。不认识的值丢掉，顺序按选项表 */
function parse(sp, states) {
  const get = k => sp && typeof sp.get === 'function' ? sp.get(k) : sp && sp[k];
  const pick = (v, codes) => { const s = new Set(list(v)); return codes.filter(c => s.has(c)); };
  const r = ROLE_WHO[String(get('r') || '').toLowerCase()] ? String(get('r')).toLowerCase() : '';
  const g = pick(get('g'), REGIONS.map(x => x[0]));
  const s = g.includes('us') ? pick(get('s'), Object.keys(states || {})) : [];
  const t = pick(get('t'), TOPICS.map(x => x[0]));
  return { r, g, s, t };
}
/** 分享链接的查询串（不带 ?）：r=app&g=cn,eu&t=pi,gen；空的不写 */
function qs(q) {
  return [['r', q.r ? [q.r] : []], ['g', q.g], ['s', q.s], ['t', q.t]].filter(([, v]) => v.length).map(([k, v]) => k + '=' + v.join(',')).join('&');
}

/* ---------- 文字 ---------- */
/* 适用对象原话：末尾括号里的条款号保留，正文太长的在标点处截断 */
const ART_ZH = /\s*[（(][^（()）]*(条|章|款|节|范围|Art|§|Code)[^（()）]*[)）]\s*$/;
const ART_EN = /\s*\([^()]*(Art\.|Arts\.|Article|§|Section|Chapter|Code|Scope|Clause)[^()]*\)\s*$/;
function shortScope(s, en) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const re = en ? ART_EN : ART_ZH, art = (s.match(re) || [''])[0].trim();
  let body = art ? s.slice(0, s.length - (s.match(re) || [''])[0].length) : s;
  /* 英文有十几部的适用对象以「Applies to」开头，页面前面已有「Applies to:」：去掉、首字母大写（完整的 full 不动；AISecSight 12-09 复审） */
  if (en) { body = body.replace(/^applies to:?\s*/i, ''); body = body.charAt(0).toUpperCase() + body.slice(1); }
  const max = en ? 120 : 50;
  if (body.length > max) {
    const cut = body.slice(0, max), marks = en ? [', ', '; '] : ['，', '、', '；', ','];
    const k = Math.max(...marks.map(m => cut.lastIndexOf(m)));
    body = (k > max * 0.45 ? cut.slice(0, k) : en ? cut.replace(/\s+\S*$/, '') : cut) + '…';
  }
  return body + (art ? (en ? ' ' : '') + art : '');
}
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
/* 状态一行：还没到生效日的写「X 起施行」；其余取状态第一段，括号里的日期挪到「·」后面 */
function statusText(l, enIt, today, en) {
  const eff = isDay(l.eff) ? l.eff : '';
  if (eff && eff > today) return en ? 'Applies from ' + eff : eff + ' 起施行';
  if (en) return String((enIt && enIt.status) || '').split(' · ')[0].trim();
  const head = String(l.status || '').split('·')[0].trim(), m = head.match(/^([^()（]+)[(（]([^)）]*)[)）]$/);
  if (!m) return head;
  const d = (m[2].match(/\d{4}(-\d{2}){0,2}/) || [''])[0];
  return m[1].trim() + (d ? ' · ' + d : '');
}
/* 截断：截下来的部分有没闭合的「（」或「(」（「…技术指南》实施（工信…」）就截在这个括号前面，完整说明在悬停里（AISecSight 12-09 复审） */
function clip(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  let c = s.slice(0, n - 1);
  const open = [];
  for (let i = 0; i < c.length; i++) { const ch = c[i]; if (ch === '（' || ch === '(') open.push(i); else if ((ch === '）' || ch === ')') && open.length) open.pop(); }
  if (open.length && open[0] > 0) c = c.slice(0, open[0]);
  return c.replace(/[，、；,;:：\s]+$/, '') + '…';
}

/* ---------- 选项表（页面画问题用，中英同一份） ---------- */
function options(tags, en) {
  const L = x => en ? x[1] : x[0];
  return {
    roles: ROLES.map(r => ({ k: r[0], name: en ? r[3] : r[2] })),
    regions: REGIONS.map(r => ({ k: r[0], name: en ? r[2] : r[1] })),
    states: Object.entries((tags && tags.enum && tags.enum.states) || {}).map(([k, v]) => ({ k, name: L(v) })),
    topics: TOPICS.map(t => ({ k: t[0], name: en ? t[2] : t[1], hint: TOPIC_HINT[t[0]] ? L(TOPIC_HINT[t[0]]) : '' })),
  };
}
/** 一行摘要：做 AI 产品或服务 · 中国、欧盟 · 个人信息、生成内容（手机版答完题后收起问题时用） */
function summary(q, tags, en) {
  const o = options(tags, en), nm = (arr, ks) => ks.map(k => (arr.find(x => x.k === k) || {}).name).filter(Boolean);
  const sep = en ? ', ' : '、', g = nm(o.regions, q.g), s = nm(o.states, q.s);
  return [nm(o.roles, q.r ? [q.r] : []).join(''), (g.length ? g.join(sep) : en ? 'All regions' : '全部地区') + (s.length ? (en ? ' (' + s.join(sep) + ')' : '（' + s.join(sep) + '）') : ''),
    q.t.length ? nm(o.topics, q.t).join(sep) : (en ? 'No special conditions' : '不涉及以上')].filter(Boolean).join(' · ');
}

/**
 * 算结果。ctx = { laws, detail, top10（api.loadLaws 的结果）, tags（law-tags.json）, en（laws-en.json，英文时用）, cal（合规日历 calendar.build 的结果，可缺）, today（YYYY-MM-DD，北京时间）, lang }
 * 返回 { q, qs, lang, today, ready, n: { must, ref, pending }, dates: [...], cols: [{ g, name, must, ref, pending }], intl: { name, ref }, opts, summary, tagsAt, missing }
 */
function compute(q, ctx) {
  const en = ctx.lang === 'en', tags = ctx.tags || { items: {}, enum: {} }, E = (ctx.en && ctx.en.items) || {}, D = ctx.detail || {}, today = ctx.today;
  const who = ROLE_WHO[q.r] || '', regions = q.g.length ? q.g : REGIONS.map(r => r[0]);
  const enumOf = (k, v) => { const x = ((tags.enum || {})[k] || {})[v]; return x ? (en ? x[1] : x[0]) : ''; };
  const cols = new Map(regions.map(g => [g, { g, name: REGION_NAME[g][en ? 1 : 0], color: REGION_COLOR[g], must: [], ref: [], pending: [] }]));
  const intl = { g: 'intl', name: REGION_NAME.intl[en ? 1 : 0], color: REGION_COLOR.intl, ref: [] }, missing = [], t10 = new Map((ctx.top10 || []).map((x, i) => [x && x.id || x, i]));
  const row = (l, T, hit) => {
    const d = D[l.id] || {}, ed = (E[l.id] && E[l.id].detail) || {}, scope = en ? ed.scope : d.scope, duties = (en ? ed.duties : d.duties) || [];
    return Object.assign({ id: l.id, name: en ? (l.en || l.name) : l.name, status: statusText(l, E[l.id], today, en), short: shortScope(scope, en), full: String(scope || ''), duties: duties.slice(0, 3).map(String), hit },
      T.local ? { local: enumOf('locals', T.local) } : {}, T.state ? { state: enumOf('states', T.state) } : {},
      { _k: [-hit.length, t10.has(l.id) ? t10.get(l.id) : 99, l.ai === false ? 1 : 0, T.local ? 1 : 0, KIND_RANK[l.kind] != null ? KIND_RANK[l.kind] : 9, String(l.eff || '').replace(/[^\d-]/g, '')] });
  };
  for (const l of ctx.laws || []) {
    const T = tags.items && tags.items[l.id];
    if (!T) { missing.push(l.id); continue; }
    if (T.cls === 'none' || LAPSED.test(l.status || '')) continue;
    const g = l.group;
    if (g === 'us' && q.s.length && T.state && !q.s.includes(T.state)) continue;   // 选了州：只要这些州的（联邦的照常）
    if (T.cls === 'pending') { if (cols.has(g)) cols.get(g).pending.push(row(l, T, [])); continue; }   // 正在立法：不看身份和适用条件
    if (!who) continue;
    const ws = (T.who || []).map(x => x.t);
    if (!ws.includes(who) && !ws.includes('all')) continue;
    const tp = (T.topics || []).map(x => x.t).filter(t => t !== 'sec'), hit = tp.filter(t => q.t.includes(t));
    if (tp.length && !hit.length) continue;
    if (g === 'intl') { intl.ref.push(row(l, T, hit)); continue; }   // 国际：不按地区筛，一律建议参考
    if (!cols.has(g)) continue;
    cols.get(g)[T.cls === 'must' ? 'must' : 'ref'].push(row(l, T, hit));
  }
  const cmp = (a, b) => { for (let i = 0; i < 5; i++) if (a._k[i] !== b._k[i]) return a._k[i] - b._k[i]; return b._k[5].localeCompare(a._k[5]) || a.id.localeCompare(b.id); };
  const done = arr => {
    arr.sort(cmp);
    const first = new Set(q.t.map(t => arr.find(x => x.hit.includes(t))).filter(Boolean));
    return arr.filter(x => first.has(x)).concat(arr.filter(x => !first.has(x))).map(x => { delete x._k; return x; });
  };
  const out = [...cols.values()].map(c => ({ g: c.g, name: c.name, color: c.color, must: done(c.must), ref: done(c.ref), pending: done(c.pending) }));
  intl.ref = done(intl.ref);
  const n = { must: out.reduce((s, c) => s + c.must.length, 0), ref: out.reduce((s, c) => s + c.ref.length, 0) + intl.ref.length, pending: out.reduce((s, c) => s + c.pending.length, 0) };
  const shown = new Set(out.flatMap(c => c.must.concat(c.ref)).concat(intl.ref).map(x => x.id));
  return { q, qs: qs(q), lang: en ? 'en' : 'zh', today, ready: !!who, n, dates: who ? dates(q, ctx, shown) : [], cols: out, intl, opts: options(tags, en), summary: summary(q, tags, en), tagsAt: tags.updated || '', missing };
}

/* ---------- 时间轴（合规日历同一份） ---------- */
function dates(q, ctx, shown) {
  const en = ctx.lang === 'en', E = (ctx.en && ctx.en.items) || {}, D = ctx.detail || {}, byId = new Map((ctx.laws || []).map(l => [l.id, l]));
  const keep = s => !(/高风险|high-risk/i.test(s) && !q.t.includes('hr')) && !(/GPAI|通用目的|general-purpose/i.test(s) && q.r !== 'dev');
  /* 英文：日历的说明是中文，按法规详情 dates 的位置对到 laws-en 的英文那条；对不上的这条不出（英文页不放中文） */
  const enText = (id, d, zh) => { const ds = (D[id] && D[id].dates) || [], k = ds.findIndex(x => x.d === d && x.e === zh), i = k >= 0 ? k : ds.findIndex(x => x.d === d); const v = i >= 0 && E[id] && E[id].detail && (E[id].detail.dates || [])[i]; return typeof v === 'string' ? v : ''; };
  const evs = [];
  for (const e of ((ctx.cal && ctx.cal.events) || [])) {
    if (e.partial || !isDay(e.d)) continue;
    const items = [];
    for (const i of e.items || []) {
      if (!shown.has(i.id) || !keep(i.e || '')) continue;
      const text = en ? enText(i.id, e.d, i.e) : String(i.e || '');
      if (!text || (en && !keep(text))) continue;
      const l = byId.get(i.id);
      items.push({ id: i.id, name: en ? (l && l.en) || i.id : i.name, e: text });
    }
    if (!items.length) continue;
    /* 同一天同一句说明（配套标准同时挂在几部法规下）只写一次 */
    const groups = [];
    for (const it of items) { const g = groups.find(x => x.e === it.e); if (g) g.ids.push(it.id), g.names.push(it.name); else groups.push({ e: it.e, ids: [it.id], names: [it.name] }); }
    const g0 = groups[0];
    evs.push({ d: e.d, days: e.days, past: !!e.past, g: e.group, color: REGION_COLOR[e.group] || REGION_COLOR.other, region: (REGION_NAME[e.group] || REGION_NAME.other)[en ? 1 : 0],
      id: g0.ids[0], ids: items.map(x => x.id), name: g0.names.length > 1 ? g0.names[0] + (en ? ' and ' + (g0.names.length - 1) + ' more' : ' 等 ' + g0.names.length + ' 部') : g0.names[0],
      text: clip(g0.e, en ? 110 : 48), full: g0.e, more: groups.length - 1, calId: e.id });
  }
  const past = evs.filter(x => x.past).slice(-1), fut = evs.filter(x => !x.past);
  return past.concat(fut).slice(0, DATES);
}

/* ---------- noscript（搜索引擎、不跑脚本的读者）：页签直出时给一份不带筛选的说明 + 示例链接 ---------- */
function noscript(head, en) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const ex = [['r=app&g=cn,eu&t=pi,gen', en ? 'AI product or service · China, EU · personal data, generated content' : '做 AI 产品或服务 · 中国、欧盟 · 个人信息、生成内容'],
    ['r=dev&g=cn,us,eu', en ? 'Building AI models · China, US, EU' : '做大模型 · 中国、美国、欧盟'], ['r=use&g=cn&t=pi', en ? 'Using AI inside my organisation · China · personal data' : '企业内部使用 AI · 中国 · 个人信息']];
  return '<noscript><article class="seo-text"><h2>' + esc(head.name) + '</h2><p>' + esc(head.desc) + '</p><ul>' +
    ex.map(([q, t]) => '<li><a href="/guide?' + esc(q + (en ? '&lang=en' : '')) + '">' + esc(t) + '</a></li>').join('') + '</ul></article></noscript>';
}

module.exports = { ROLES, REGIONS, REGION_COLOR, TOPICS, MUST_SHOW, DATES, loadJSON, loadTags, parse, qs, compute, options, summary, shortScope, statusText, clip, noscript };
