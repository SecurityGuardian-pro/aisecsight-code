/**
 * 电脑版页签页给不跑脚本的爬虫看的正文。
 *   - 电脑版是单页应用：不跑脚本时 19 个页签的正文都是同一份法规库，静态 HTML 里也没有 /law/、/incidents/ 这类单条页链接。
 *     Bing 是目前唯一给中文读者带来搜索访问的引擎，它用电脑标识来抓。
 *   - 服务器直出页签页时，在 <body> 开头加一段 <noscript>：按页签从现有数据生成摘要与链接（一类内容一个模板，不手写）。
 *   - 只加 noscript，不改哪个面板显示；跑脚本的读者看到的页面一点不变。标题从 h2 起（页面的 h1 由 seo.oneH1 给）。
 *   - 英文模式（?lang=en）只出有英文数据的页签，英文页里不出中文；问答页沿用 seo.qaListNoscript（这里不管）。
 *   - 海外观点只写说明和专家名单，不放 /experts/p/ 单条链接（译文版权）。
 */
'use strict';

const escH = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escA = s => escH(s).replace(/"/g, '&quot;');
const strip = h => String(h || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const CJK = /[㐀-鿿　-〿＀-￯]/;
const lapsed = l => /失效|搁置|撤销|撤回|废止/.test(l.status || '');   // 同页面 lawStage 的 @lapsed、mobile.lapsed
const REGIONS = ['国际', '欧盟', '中国', '美国', '亚太', '其他国家'];
const day = s => String(s || '').slice(0, 10);

const wrap = (h2, inner) => '<noscript><article class="seo-text"><h2>' + escH(h2) + '</h2>' + inner + '</article></noscript>';
const para = s => (s ? '<p>' + escH(s) + '</p>' : '');
const h3 = s => '<h3>' + escH(s) + '</h3>';
const list = (items, ordered) => (items.length ? (ordered ? '<ol>' : '<ul>') + items.join('') + (ordered ? '</ol>' : '</ul>') : '');
const link = (href, text, ext) => '<a href="' + escA(href) + '"' + (ext ? ' rel="noopener"' : '') + '>' + escH(text) + '</a>';
const li = (inner, tail) => '<li>' + inner + (tail ? escH(tail) : '') + '</li>';

/* 法规名：中文用页面里的名字，英文用 law.en（没有就不出这一条） */
const lawName = (l, en) => (en ? l.en || '' : l.name || '');
const lawLi = (l, en, tail) => { const n = lawName(l, en); return n ? li(link('/law/' + l.id, n), tail) : ''; };

/* ---------- 各页签 ---------- */
function lawsTab(D, en) {
  const T = (D.lawEn && D.lawEn.items) || {}, RN = (D.lawEn && D.lawEn.enum && D.lawEn.enum.region) || {};
  const cur = D.laws.filter(l => !lapsed(l)), gone = D.laws.filter(lapsed);
  const regs = REGIONS.concat([...new Set(cur.map(l => l.region))].filter(r => !REGIONS.includes(r)));
  const st = l => (en ? (T[l.id] && T[l.id].status) || '' : l.status || '');
  const groups = regs.map(r => {
    const ls = cur.filter(l => l.region === r).map(l => lawLi(l, en, st(l) ? (en ? ' — ' : '：') + strip(st(l)) : '')).filter(Boolean);
    return ls.length ? h3((en ? RN[r] || '' : r) + (en ? ' (' : '（') + ls.length + (en ? ')' : '）')) + list(ls) : '';
  }).join('');
  const old = gone.map(l => lawLi(l, en, '')).filter(Boolean);
  return groups + (old.length ? h3(en ? 'Lapsed or shelved (for reference)' : '已失效或搁置（备查）') + list(old) : '');
}
function top10Tab(D, en) {
  const by = new Map(D.laws.map(l => [l.id, l]));
  return list((D.top10 || []).map(t => by.get(t.id)).filter(Boolean).map(l => {
    const why = D.top10.find(t => t.id === l.id).why;
    return lawLi(l, en, en ? '' : why ? '：' + cut(strip(why), 90) : '');
  }).filter(Boolean), true);
}
function timelineTab(D) {
  const by = new Map(D.laws.map(l => [l.id, l])), today = D.today, ev = [];
  for (const l of D.laws) for (const m of Array.isArray(l.ms) ? l.ms : []) if (m && m.d && m.d <= today) ev.push({ d: m.d, t: m.t || '', id: l.id });
  ev.sort((a, b) => b.d.localeCompare(a.d));
  return h3('最近的里程碑（' + Math.min(ev.length, 60) + ' 个）') + list(ev.slice(0, 60).map(e => li(escH(e.d) + ' ' + link('/law/' + e.id, strip(e.t) || by.get(e.id).name))));
}
function calendarTab(D, en) {
  const ev = ((en ? D.calEn : D.cal) || []).filter(e => !e.past).slice(0, 40);
  return list(ev.map(e => {
    const laws = (e.items || []).filter(x => x && x.id && D.lawIds.has(x.id));
    return li(escH(e.d) + ' ' + escH(strip(e.brief || e.title || '')) + (laws.length ? (en ? ': ' : '：') + laws.map(x => link('/law/' + x.id, x.name)).join(en ? ', ' : '、') : ''));
  }));
}
function relationsTab(D) {
  const n = new Map();
  for (const r of D.rels || []) for (const id of [r.source, r.target]) if (D.lawIds.has(id)) n.set(id, (n.get(id) || 0) + 1);
  const by = new Map(D.laws.map(l => [l.id, l]));
  const top = [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  return h3('关联最多的法规') + list(top.map(([id, k]) => lawLi(by.get(id), false, '：与 ' + k + ' 条关系相连')));
}
function penaltyTab(D) {
  const by = new Map(D.laws.map(l => [l.id, l]));
  return list((D.pen || []).filter(p => by.has(p.id)).map(p => {
    const m = p.max_summary && (typeof p.max_summary === 'object' ? p.max_summary.text : p.max_summary);
    return lawLi(by.get(p.id), false, m ? '：' + cut(strip(m), 80) : '');
  }));
}
function incidentsTab(D, en) {
  const E = (D.incEn && D.incEn.items) || {};
  return list((D.inc || []).slice().sort((a, b) => String(b.d).localeCompare(String(a.d))).map(v => {
    const t = en ? E[v.id] && E[v.id].t : v.t;
    return t ? li(escH(v.d) + ' ' + link('/incidents/' + v.id, strip(t))) : '';
  }).filter(Boolean));
}
function safetyTab(D, en) {
  const rows = (D.safety || []).filter(i => /^https?:\/\//.test(i.url || '')).map(i => ({ t: en ? i.title : i.t, src: i.src, d: day(i.date), url: i.url }))
    .filter(i => i.t && (!en || !CJK.test(i.t + i.src))).slice(0, 20);
  return h3(en ? 'Latest ' + rows.length + ' items' : '最近 ' + rows.length + ' 条') +
    list(rows.map(i => li(link(i.url, strip(i.t), true), (en ? ' (' : '（') + [i.src, i.d].filter(Boolean).join(' · ') + (en ? ')' : '）'))));
}
function weeklyTab(D, en) {
  return list((D.weekly || []).map(w => li(link('/weekly/' + w.id, en ? 'Issue ' + w.no + ' (' + w.from + ' – ' + w.to + ')' : '第 ' + w.no + ' 期（' + w.from + ' 至 ' + w.to + '）'))));
}
function expertsTab(D, en) {
  const P = Object.values(D.experts || {}).filter(p => p && p.name && (!en || !CJK.test(p.name + (p.roleEn || ''))));
  return h3(en ? 'Experts we follow (' + P.length + ')' : '关注的专家（' + P.length + ' 位）') +
    list(P.map(p => li(escH(p.name) + (en ? '' : p.zh && p.zh !== p.name ? '（' + escH(p.zh) + '）' : ''), (en ? p.roleEn : p.role) ? (en ? ' — ' : '：') + (en ? p.roleEn : p.role) : '')));
}
function wpTab(D) {
  return list((D.wp || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).filter(i => /^https?:\/\//.test(i.url || ''))
    .map(i => li(link(i.url, strip(i.titleZh || i.title), true), '（' + [i.source, day(i.date)].filter(Boolean).join(' · ') + '）')));
}

/* 首页「全球安全洞察」（2026-12-12 首页拆分）：各栏目入口 + 最近的安全动态（图谱是 3D 画面，不跑脚本看不到） */
const HOME_LINKS = [['/laws', 'AI 安全法规与标准库'], ['/safety', 'AI 安全动态'], ['/incidents', 'AI 安全大事记'], ['/qa', 'AI 安全合规问答'], ['/oversea', '出海合规'], ['/analysis', 'AI 安全法规关系'], ['/wp', 'AI 安全白皮书'], ['/weekly', 'AI 安全每周要点']];
function homeTab(D) {
  const by = new Map(D.laws.map(l => [l.id, l]));
  const t10 = (D.top10 || []).map(t => by.get(t.id)).filter(Boolean).map(l => lawLi(l, false, '')).filter(Boolean);   // 十大法规：首页原来是法规库，搜索引擎从这里找到法规单条页
  return h3('栏目') + list(HOME_LINKS.map(([u, t]) => li(link(u, t)))) + (t10.length ? h3('十大法规与标准') + list(t10, true) : '') + safetyTab(D, false);
}

/* 英文首页（2026-12-25）：各栏目入口 + 十大法规 + 最近的安全动态 */
const HOME_LINKS_EN = [['/laws', 'AI Security Laws & Standards'], ['/safety', 'AI Security News'], ['/incidents', 'AI Security Incidents'], ['/attacks', 'AI Attack Technique Map'], ['/weekly', 'Weekly Brief']];
function homeTabEn(D) { return h3('Sections') + list(HOME_LINKS_EN.map(([u, t]) => li(link(u + '?lang=en', t)))) + h3('Top 10 laws and standards') + top10Tab(D, true) + safetyTab(D, true); }

/* 页签 → 生成函数；null 表示只写说明。英文版只出 EN 里列的（有英文数据的） */
const ZH = { home: homeTab, list: lawsTab, top10: top10Tab, timeline: timelineTab, calendar: calendarTab, analysis: relationsTab, graph: relationsTab, penalty: penaltyTab,
  safety: safetyTab, incidents: incidentsTab, weekly: weeklyTab, experts: expertsTab, wp: wpTab,
  recboard: null, board: null, capboard: null, offboard: null, agentboard: null, health: null, connect: null, wish: null, about: null };
const EN = { home: homeTabEn, list: lawsTab, top10: top10Tab, calendar: calendarTab, penalty: null, safety: safetyTab, incidents: incidentsTab, weekly: weeklyTab, experts: expertsTab,
  recboard: null, board: null, capboard: null, offboard: null, agentboard: null, connect: null, wish: null, about: null };

/**
 * @param tab  页签
 * @param D    数据：{ today, laws, lawIds, lawEn, top10, rels, pen, cal, inc, incEn, safety, weekly, experts, wp }
 * @param lang 'zh' | 'en'
 * @param head {name, desc}：这一页的名字与描述（seo.META / META_EN，与 <title>、description 同一份）
 * @returns 一段 <noscript>，没有可写的返回 ''
 */
function build(tab, D, lang, head) {
  const en = lang === 'en', M = en ? EN : ZH;
  if (!(tab in M) || !head || !head.name) return '';
  if (en && CJK.test(head.name + head.desc)) return '';
  let body = '';
  try { body = M[tab] ? M[tab](D, en) : ''; } catch (e) { body = ''; }   // 数据缺了就只写说明
  if (en && CJK.test(body)) return '';   // 兜底：英文页里不出中文
  return wrap(head.name, para(head.desc) + body);
}

module.exports = { build, ZH_TABS: Object.keys(ZH), EN_TABS: Object.keys(EN) };
