/**
 * 首页「夜空一体」、和我有关「时间泳道」、攻击手法地图「逐案对照」三页的数据（2026-12-25 P31225）。
 * 页面由 mobile/pg-home.js、pg-mine.js、pg-attacks.js 的 render() 画，电脑版、手机版同一份；这里只把站内已有的数据整理成它们要的字段：
 *   home()    首页：近日热点（daily.json 的 hot）、法规日期（合规日历）、海外观点、六张小图、四个榜单的前三名与名次变化
 *   mine()    /mine.json 的内容 + 选项（工具、分组、地区）与今天的日期
 *   attacks() atlas.js data() + 今天的日期
 *   oversea() 出海合规 oversea.js data()，罚款按 penalties.json 的汇率折算 + 今天的日期（2026-12-26 OC1226）
 * 人人一样，不含读者的任何选择。数字都从数据里数，没有写死的。
 */
'use strict';
const crypto = require('crypto');
const ED = require('./endate');
const AIB = require('./ai-brief'), aigen = require('./aigen');
const { hlUrlKey } = require('./daily');
const atlas = require('./atlas'), mine = require('./mine'), oversea = require('./oversea'), penEn = require('./pen-en');

const bjDay = t => new Date((t == null ? Date.now() : new Date(t).getTime()) + 8 * 36e5).toISOString().slice(0, 10);
const strip = s => String(s == null ? '' : s).replace(/<[^>]+>/g, '');
const hasZh = s => /[一-鿿]/.test(s || '');
/* 四类：0 漏洞与事件、1 智能体安全、2 模型安全与评估、3 治理与监管（同安全动态页的四色） */
const CAT = { '漏洞与事件': 0, '数据隐私': 0, '智能体安全': 1, '治理与监管': 3 };
const catOf = t => !t ? 3 : t in CAT ? CAT[t] : 2;
const REGION = { cn: 'cn', us: 'us', eu: 'eu', apac: 'apac' };
const regionOf = g => REGION[g] || 'intl';
const lapsed = l => /失效|搁置|撤销|撤回|废止/.test(l.status || '');
const BOARD_EN = { board: 'Model Safety', capboard: 'Model Defense', offboard: 'Model Offense', agentboard: 'Agent Offense' };
const AV_RE = /^\/data\/avatars\/[a-z0-9]+\.(jpg|png|webp|gif)(\?v=[a-f0-9]+)?$/;
/* 首页法规日期条的英文：名字去掉括注，说明取 laws-en.json 里同一天的译文（去括注、只取第一句），太长或同一天几部说法不同时用类别 */
const noParen = s => { let x = String(s || ''), y; do { y = x; x = x.replace(/\s*\([^()]*\)/g, ''); } while (x !== y); return x.trim(); };
/* 名字里看不出是哪国的，前面补国名（「Law on AI」→「Vietnam: Law on AI」） */
const EN_LAND = [[/^cn|^gb|^ydt|^tc260/, 'China', /China|Chinese|Guangzhou|Shenzhen|Shanghai|Hong Kong/], [/^vn/, 'Vietnam', /Viet/], [/^kr/, 'South Korea', /Korea/], [/^jp/, 'Japan', /Japan/], [/^sg/, 'Singapore', /Singapore/], [/^in$|^in_/, 'India', /India/], [/^au/, 'Australia', /Australia/]];
const EN_SHORT = { gb45438: 'China: AI labeling standard', tc260_apppg_sector: 'China: AI application security guides' };   // 原名太长的（2026-12-27 CC1227）
function lawNameEn(l) {
  if (!l) return '';
  if (EN_SHORT[l.id]) return EN_SHORT[l.id];
  const n = noParen(l.en).replace(/artificial intelligence/gi, 'AI').replace(/ under the AI Act$/, '').split(' + ')[0].trim(), c = n && (EN_LAND.find(x => x[0].test(l.id)) || (l.group === 'cn' ? EN_LAND[0] : null));
  return c && !c[2].test(n) ? c[1] + ': ' + n : n;
}
const WHAT_EN = { report: 'Reports and audits due', deadline: 'Deadline', expire: 'Expires', apply: 'Obligations apply', effect: 'Takes effect', other: 'Other updates' }, WHAT_MAX = 42;
function lawWhatEn(e, detail, lawsEn) {
  const it = e.items || [], cat = WHAT_EN[(e.cats || [])[0]] || '';
  const one = i => {
    const D = ((detail || {})[i.id] || {}).dates || [], E = (((lawsEn || {})[i.id] || {}).detail || {}).dates || [], k = D.findIndex(x => x.d === e.d && x.e === i.e);
    if (k < 0 || E.length !== D.length) return '';
    const s = noParen(E[k]).split(';')[0].trim();
    if (/^(consultation|comment period|public comment)\b.*\bcloses?\b/i.test(s)) return 'Comments close';
    if (s.length <= WHAT_MAX) return s;
    const c = s.split(/ for | before |, /)[0]; return c.length <= WHAT_MAX ? c : '';
  };
  const xs = [...new Set(it.map(one))];
  return xs.length === 1 && xs[0] ? xs[0] : cat;
}
const withV = o => Object.assign(o, { v: crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 10) });

/** 热点对应的安全动态卡片（当前列表 → 往期）：标题、要点用卡片上的事件综述，和安全动态页一致 */
function cardIndex(lists) {
  const own = new Map();
  for (const l of lists) for (const i of l || []) { const k = i && i.url && hlUrlKey(i.url); if (k && !own.has(k)) own.set(k, i); }
  return url => (url ? own.get(hlUrlKey(url)) : null) || null;
}
/** 报道这件事的来源名字（最多 6 个，去掉「公众号：」「X：」和栏目后缀；认不出是谁的缩写不列，家数照算）。英文页只列有英文名的 */
const cleanSrc = s => String(s || '').replace(/^(X|公众号|WeChat)[：:]\s*/, '').replace(/\s*[|｜·:：(（].*$/, '').trim();
function srcNames(x) {
  const all = [...new Set([x.src || x.source].concat(x.also || []).filter(Boolean))], ok = s => s && !/^[a-z]{1,3}$/.test(s);
  const pick = f => [...new Set(all.map(f).filter(ok))].slice(0, 6);
  return { sr: pick(cleanSrc), srEn: pick(s => { const e = cleanSrc(aigen.srcEn(s) || s); return hasZh(e) ? '' : e; }) };
}
/** 图片来源的英文名：来源表 → 本来就是英文的照用 → 网站域名（同 mobile.js srcT、电脑版 lawSrcUi） */
const imgByEn = (by, u) => { const n = aigen.srcEn(by) || by; if (!hasZh(n)) return n; try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
/* 首页每个榜单列哪几行：前 5 名，加上名次变了、排在第 6–10 的；掉出前 10 的不占行，另写一句。
   旧的 daily.json 没有 top（前 10 名）时退回前 3 名 */
function boardRows(b, mark) {
  const ch = (b.changes || []).filter(c => c && c.name && c.rank >= 1), top = (b.top || b.top3 || []).filter(e => e && e.name && e.rank >= 1), at = new Map(top.map(e => [e.name, e]));
  const rows = top.slice(0, 5).map(e => ({ name: e.name, rank: e.rank, vendor: e.vendor })), has = new Set(rows.map(r => r.name));
  ch.forEach(c => { if (!has.has(c.name)) { rows.push({ name: c.name, rank: c.rank, vendor: (at.get(c.name) || {}).vendor }); has.add(c.name); } });
  return rows.sort((p, q) => p.rank - q.rank).map(r => { const c = ch.find(x => x.name === r.name), m = mark && mark(r.vendor || (/（([^（）]*)）$/.exec(r.name) || [])[1] || r.name);
    return Object.assign({ name: r.name, rank: r.rank }, r.vendor ? { vendor: r.vendor } : {}, c ? { kind: c.kind, prev: c.prev } : {}, m ? { m } : {}); });
}
/** o：{ daily, cards（安全动态页当前列表 [{ g 分组, date }]）, items（原始条目的几个数组，找热点的综述用）, cal, laws, feed（mine.feed 的结果）, incidents, hide, poster, now } */
function home(o) {
  const now = o.now || Date.now(), today = bjDay(now), hide = o.hide || [], dy = o.daily || {}, find = cardIndex(o.items || []);
  const safe = !hide.includes('safety');
  const hot = (dy.hot || []).slice(0, 5).map(x => {
    const it = find(x.card || x.url), b = it && it.aiBrief && AIB.packOk(it.aiBrief) ? it.aiBrief : null;
    const say = lang => { const p = b && b.points && b.points[0]; if (!p) return ''; const r = AIB.line(b, p, lang, r => aigen.srcEn(r.source)); return strip(lang === 'en' ? r.text : r.cite + r.text); };   // 英文只放那句话，来源就写在下面（EN0102）
    const lk = x.link && /^https?:\/\//.test(x.link.url || '') ? x.link.url : x.url;
    const tEn = (b && b.titleEn) || x.titleEn || (!hasZh(x.title) ? x.title : '');
    const im = x.img && /^\/data\/thumbs\/[a-f0-9]{16}\.jpg$/.test(x.img.src || '') ? { src: x.img.src, by: x.img.by || '', byEn: imgByEn(x.img.by || '', x.img.page || x.url) } : null;
    const inc = Array.isArray(x.hb) && x.hb[3] > 0 && !x.type;
    const xs = hide.includes('experts') ? [] : (x.experts || []).filter(e => e && e.who && e.name).slice(0, 3).map(e => ({ w: e.who, z: e.zh || e.name, e: String(e.name).replace(/（.*$/, '').trim(), a: AV_RE.test(e.avatar || '') ? e.avatar : '' }));
    return { t: (b && b.title) || x.titleZh || x.title, tEn, p: say('zh') || strip(x.point || ''), pEn: b ? say('en') : it ? ED.enOne([it.summaryEn, it.summary].find(s => s && !hasZh(s)) || '') : '', s: strip(x.sum || ''), n: Math.max(x.n || 1, 1 + (x.also || []).length), cat: inc ? 0 : catOf(x.type),
      u: x.card && safe ? '/safety?item=' + encodeURIComponent(x.card) : lk, g: 'news:' + hlUrlKey(x.card || x.url), img: im, ...srcNames(x), ex: xs, ...(it && ED.enLocal(it) ? { lo: 1 } : {}) };
  });
  const byId = new Map((o.laws || []).map(l => [l.id, l]));
  const laws = (hide.includes('timeline') || !o.cal ? [] : o.cal.events || []).filter(e => !e.past && e.days >= 0).slice(0, 10).map(e => {
    const ids = [...new Set((e.items || []).map(i => i.id))];
    const t = strip(e.brief || e.title), c = t.indexOf('：');
    return { d: e.d, r: regionOf(e.group), k: Math.max(1, ids.length), t, id: ids[0] || '', en: (byId.get(ids[0]) || {}).en || '',
      name: c > 0 ? t.slice(0, c) : t, what: c > 0 ? t.slice(c + 1) : '', nameEn: lawNameEn(byId.get(ids[0])), whatEn: lawWhatEn(e, o.detail, o.lawsEn) };
  });
  const ex = hide.includes('experts') ? [] : (dy.expert && dy.expert.who ? [dy.expert].concat(dy.expert.more || []) : []).concat(dy.expertRecent || []).filter(e => e && e.who && e.line && AV_RE.test(e.avatar || '')).map(e => {
    const name = String(e.name || '').replace(/（.*$/, '').trim(), en = String(e.lineEn || '');
    return { who: e.who, name: e.zh || name, nameEn: name, role: e.role || '', ch: e.channel || '', line: String(e.line).replace(/^[^：:]{1,14}[：:]\s*/, ''), lineEn: en.startsWith(name + ': ') ? en.slice(name.length + 2) : en, avatar: e.avatar, d: e.date ? bjDay(e.date) : '' };
  });
  /* 近 7 天每天几条（北京时间，含今天），口径同安全动态页「近 7 天」的列表 */
  const days = Array.from({ length: 7 }, (_, i) => bjDay(now - (6 - i) * 864e5)), week = safe ? days.map(d => ({ d, c: [0, 0, 0, 0] })) : [];
  if (safe) for (const c of o.cards || []) { const w = week[days.indexOf(bjDay(c.date))]; if (w) w.c[catOf(c.g)]++; }
  const live = (o.laws || []).filter(l => !lapsed(l)), library = { total: live.length, cn: 0, us: 0, eu: 0, apac: 0, intl: 0 };
  live.forEach(l => { library[regionOf(l.group)]++; });
  const tools = safe && o.feed ? mine.TOOLS.map(t => { const n = o.feed.news.filter(x => x.g.includes(t[0])); return { g: t[3], high: n.filter(x => x.h).length, all: n.length }; }) : [];
  const inc = {}; if (!hide.includes('incidents')) (o.incidents || []).forEach(v => { const y = String(v.d).slice(0, 4); inc[y] = (inc[y] || 0) + 1; });
  const A = atlas.data(o.incidents || []), seen = new Map();
  A.techniques.forEach(t => t.incidents.forEach(i => { const e = seen.get(i.id) || { y: i.date.slice(0, 4), s: new Set() }; e.s.add(t.stage); seen.set(i.id, e); }));
  const stages = A.stages.map(s => { const years = {}; seen.forEach(e => { if (e.s.has(s.id)) years[e.y] = (years[e.y] || 0) + 1; }); return { id: s.id, years }; });
  const boards = (dy.boards || []).filter(b => BOARD_EN[b.tab] && !hide.includes(b.tab)).map(b => ({ key: b.key, tab: b.tab, kind: b.tab === 'board' || b.tab === 'capboard' ? 'safe' : 'attack', name: b.name, nameEn: BOARD_EN[b.tab],
    rows: boardRows(b, o.mark), changes: (b.changes || []).filter(c => c && c.name && /^(up|down|new|out)$/.test(c.kind)) }));
  /* AISecSight 推荐榜的前三名（HR1228）：s 推荐分，a 安全、f 防御；榜单没有或下架时不出 */
  const rk = hide.includes('recboard') ? null : o.rec, rw = rk && rk.weights || {}, rt = (rk && rk.entries || []).filter(e => e && e.name && e.rank >= 1 && e.rank <= 3 && e.safe && e.def && e.index > 0);
  const rec = rt.length === 3 && rw.safety && rw.defense ? { n: rk.entries.length, w: [Math.round(rw.safety * 100), Math.round(rw.defense * 100)], top3: rt.map(e => { const m = o.mark && o.mark(e.vendor || e.name); return Object.assign({ name: e.name, rank: e.rank, vendor: e.vendor || '', s: e.index, a: e.safe.p, f: e.def.p }, m ? { m } : {}); }) } : null;
  return withV({ today, updated: dy.updated || null, since: dy.since || null, hours: dy.hours || 48, poster: o.poster || ['', ''], hot, laws, rec, experts: ex, tiles: { week, library, mine: tools, incidents: inc, attacks: { mapped: A.totals.mapped, stages } }, boards });
}
const minePage = (feed, now) => withV(Object.assign({ today: bjDay(now), tools: mine.TOOLS.map(t => ({ id: t[0], zh: t[1], en: t[2], group: t[3] })), groups: mine.GROUPS, regions: mine.REGIONS }, feed));
const attacksPage = (incidents, en, now) => withV(Object.assign({ today: bjDay(now) }, atlas.data(incidents, en)));

/* 英文处罚页（EN0103）：短名和首页日期条同一套写法 */
const PEN_SHORT = { omnibus: 'EU Digital Omnibus on AI', it_ai: 'Italy: AI Law', csl: 'China: Cybersecurity Law', usca_cppa: 'California: CCPA rules on automated decisions', usny_s6954: 'New York Stop Deepfakes Act', usny_s9051: 'New York: AI companions and minors', usny_art47: 'New York: AI companion safeguards', usct: 'Connecticut SB 5', ca: 'Canada: AI and Data Act', br: 'Brazil: AI bill (PL 2338/2023)', eu_cra: 'EU Cyber Resilience Act', gdpr: 'EU GDPR' };
const penaltyPage = (pen, en, byId, now) => { const M = penEn.model(pen, en, byId); M.laws.forEach(p => { p.short = PEN_SHORT[p.id] || lawNameEn(byId.get(p.id)); }); return withV(Object.assign({ today: bjDay(now) }, M)); };

const overseaPage = (fx, now) => withV(Object.assign({ today: bjDay(now) }, oversea.data(fx)));

module.exports = { home, mine: minePage, attacks: attacksPage, oversea: overseaPage, penalty: penaltyPage, lawNameEn, catOf, regionOf, BOARD_EN };
