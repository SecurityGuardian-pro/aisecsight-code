/* AISecSight 手机版：页面内容的生成函数。
   服务器发页面时用它直接写好内容（今日看点等不用等程序代码），手机页面刷新今日看点时也用同一份，不会有两套逻辑。
   只做「数据 → HTML 字符串」：不碰 DOM、不取数据；数据由 _dev/collector/mobile.js 整理好传进来 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./glance.js'), require('../_dev/collector/endate.js'));
  else root.MR = factory(root.GL);
})(typeof self !== 'undefined' ? self : this, function (GL, ED) {   // ED：英文日期写法（EN0101）
    // GL：法规详情「一图看懂」（mobile/glance.js；浏览器里只有今日看点用到本文件，不需要它）
  'use strict';
  /* 中英两套（2026-12-26 EN1226b 第 2 步）：同一份模板，build(false) 中文、build(true) 英文（挂在 .en 上）；文字写成 LL('中文', 'English')。
     英文的法规名、状态、标题由 mobile.js 换好传进来（name、kindT、statusT、srcT…），筛选用的 data-* 仍是中文原值 */
  const zh = build(false); zh.en = build(true); return zh;
  function build(EN) {
  const LL = (z, e) => EN ? e : z;
  const J = LL('、', ', ');   // 并列
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* 全站按北京时间显示 */
  const BJ = v => { const d = new Date(new Date(v).getTime() + 8 * 36e5); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
  const p2 = n => String(n).padStart(2, '0');
  const WD = '日一二三四五六';
  const PN = n => LL('（' + n + '）', ' (' + n + ')');
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], MD = d => MON[+String(d).slice(5, 7) - 1] + ' ' + +String(d).slice(8, 10);
  const dT = d => EN ? ED.enDay(d) : d;   // 2026-12-24 → Dec 24, 2026
  const ICO = {
    chev: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
    check: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    search: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    ext: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  };
  const heat = n => { const k = n >= 6 ? 4 : n >= 4 ? 3 : n >= 2 ? 2 : 1; return '<span class="heat" aria-hidden="true">' + [1, 2, 3, 4].map(i => '<i' + (i <= k ? ' class="on"' : '') + '></i>').join('') + '</span>'; };
  const trend = t => t === 'up' ? '<span class="tr up" title="名次上升">↗</span>' : t === 'new' ? '<span class="tr new">新</span>' : t === 'down' ? '<span class="tr down" title="名次下降">↘</span>' : '<span class="tr same" aria-hidden="true">—</span>';
  const regionTag = (r, t) => '<span class="tag' + (r === '中国' ? ' r' : r === '美国' ? ' b' : r === '欧盟' ? ' g' : '') + '">' + esc(t || r) + '</span>';
  /* 状态只取第一段（「开放签署·未生效(…)」→「开放签署」）；生效类标绿、草案类标橙 */
  const statusShort = s => String(s || '').split(/[（(·]/)[0].trim().slice(0, 10) || '—';
  const statusTag = (s, u) => { const t = statusShort(s), tx = u ? String(u).split(/[（(·;,]/)[0].trim() : t; return '<span class="tag' + (/生效|施行|实施|适用|发布/.test(t) && !/未/.test(t) ? ' g' : /草案|征求|拟/.test(t) ? ' a' : '') + '">' + esc(tx) + '</span>'; };
  const extA = (href, osrc, ok) => ' href="' + esc(href) + '" target="_blank" rel="noopener"' + (osrc != null ? ' data-osrc="' + esc(osrc) + '" data-ok="' + esc(ok || 'hl') + '"' : '');

  /* ---------- 法规库（十大 /top10 = /laws?t=top10、日历、问答是它的子页） ---------- */
  const lawSub = cur => '<nav class="subnav" aria-label="' + LL('法规', 'Laws') + '">' + (EN ? [['laws', '/laws', 'Laws'], ['top10', '/top10', 'Top 10'], ['calendar', '/calendar', 'Calendar'], ['penalty', '/penalty', 'Penalties']] : [['laws', '/laws', '法规库'], ['top10', '/top10', '十大'], ['calendar', '/calendar', '日历'], ['analysis', '/analysis', '关系'], ['qa', '/qa', '问答'], ['oversea', '/oversea', '出海']]).map(([k, h, n]) => '<a href="' + h + '"' + (k === cur ? ' aria-current="page"' : '') + '>' + n + '</a>').join('') + '</nav>';
  /* 「另有 N 部相关基础法（A、B、C 等）符合条件，已按「只看 AI 专门」隐藏。一起显示」：措辞同 m.js 与电脑版；没有藏的就留空位（hidden），筛选变了 m.js 写 */
  function aiHid(h) {
    const t = !h || !h.n ? '' : EN ? h.n + ' more related foundational law' + (h.n === 1 ? '' : 's') + ' (' + h.names.map(esc).join(', ') + (h.n > 3 ? ', etc.' : '') + ') match' + (h.n === 1 ? 'es' : '') + ' but ' + (h.n === 1 ? 'is' : 'are') + ' hidden by “AI-specific only”. <button type="button">Show them too</button>' : '另有 ' + h.n + ' 部相关基础法（' + h.names.map(esc).join('、') + (h.n > 3 ? ' 等' : '') + '）符合条件，已按「只看 AI 专门」隐藏。<button type="button">一起显示</button>';
    return '<p class="lawai" id="lawAiH"' + (t ? '' : ' hidden') + '>' + t + '</p>';
  }
  /* 最近变化（2027-01-01 LC0101，模型同电脑版 lcModel）：新的在上；「今天 / 几天前」随时间变，由 m.js 填 */
  function lawChg(C) {
    if (!C || !(C.past || []).length) return '';
    const D = d => EN ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+d.slice(5, 7) - 1] + ' ' + (+d.slice(8)) : (+d.slice(5, 7)) + ' 月 ' + (+d.slice(8)) + ' 日';
    const row = r => '<div class="lcr"><b>' + (r.h ? '<a' + extA(r.h.url) + '>' + esc(r.h.t) + '</a>' : esc(r.s.charAt(0).toUpperCase() + r.s.slice(1))) + '</b>' + '<p>' + r.ids.map((id, i) => '<a href="/law/' + esc(id) + '">' + esc(r.names[i]) + '</a>').join(LL('、', ', ')) + '</p>' + (r.h ? '<small>' + esc(LL('据 ' + r.h.src + ' 报道', 'reported by ' + r.h.src)) + '</small>' : '') + '</div>';
    const day = g => '<li' + (g.n > 0 ? ' class="up"' : '') + '><div class="lcd"><time datetime="' + g.d + '">' + D(g.d) + '</time><i data-d="' + g.d + '"></i></div>' + g.rows.slice(0, 3).map(row).join('') + '</li>';
    const P = C.past.slice().reverse(), rest = P.slice(2), up = C.up.filter(g => g.rows.some(r => r.ids.length));
    return '<section class="lcp" id="lawChg"><h2>' + LL('最近变化', 'Recent changes') + '<span>' + LL('近 14 天 ' + C.n + ' 部', C.n + ' in the last 14 days') + '</span></h2><ol>' + P.slice(0, 2).map(day).join('') + '</ol>' +
      (rest.length || up.length ? '<details class="lcm"><summary>' + LL('更早的变化与接下来的日期', 'Earlier changes' + (up.length ? ' and upcoming dates' : '')) + '</summary><ol>' + rest.map(day).join('') + up.map(day).join('') + '</ol></details>' : '') + '</section>';
  }
  /* 免费导出（2027-01-02 RV0102 第二批）：全部条目，不受筛选影响；微信里下载会被拦，data-pdf 的提示同每周要点 PDF */
  const expLine = k => '<p class="expl"><span>' + LL('导出全部', 'Export all') + '</span>' + [['xlsx', 'Excel'], ['csv', 'CSV']].map(x => '<a class="mini" rel="nofollow" data-pdf download href="/export/' + k + '.' + x[0] + LL('', '?lang=en') + '">' + x[1] + ' ↓</a>').join('') + '</p>';
  function lawsPage(M) {
    const sub = lawSub(M.t10 ? 'top10' : 'laws');
    const rows = (M.rows || []).map(l => '<a class="lawrow" href="/law/' + esc(l.id) + '" data-id="' + esc(l.id) + '" data-r="' + esc(l.region) + '" data-k="' + esc(l.k) + '"' + (M.t10 ? '' : ' data-kd="' + esc(l.kind) + '" data-st="' + l.st + '" data-ai="' + (l.ai ? 1 : 0) + '" data-t="' + l.t + '" data-ro="' + l.ro + '" data-i="' + l.i + '"' + (l.st === '@lapsed' || !l.ai ? ' hidden' : '')) + '><span class="nm">' + esc(l.name) + '</span><span class="mt">' + regionTag(l.region, l.regionT) + (l.rank ? '<span class="tag g">' + LL('十大', 'Top 10') + ' No.' + l.rank + '</span>' : '') + '<span>' + esc(l.kindT || l.kind) + '</span>·' + statusTag(l.status, l.statusT) + (l.eff && l.eff !== '—' ? '<span>' + esc(dT(String(l.eff).slice(0, 10))) + '</span>' : '') + '</span>' + ICO.chev + '</a>').join('');
    if (M.t10) return sub + '<p class="intro">' + LL('按约束力、影响范围和可操作性排序，只收国家（联邦）、欧盟与国际层面。', 'Ranked by binding force and effect, reach, direct relevance to AI security, timeliness and practicability. National (federal), EU and international level only.') + '</p><div class="listcard">' + rows + '</div>';
    /* 法规向导入口（2026-12-09）：法规库第一屏一行，点进 /guide */
    return sub + '<a class="gd-entry" href="/guide"><b>' + LL('我该看哪些法规？', 'Which laws apply?') + '</b><span>' + LL('3 个问题，30 秒', '3 questions, 30 seconds') + '</span><em aria-hidden="true">›</em></a>' + lawChg(M.chg) + '<label class="search">' + ICO.search + '<span class="sr">' + LL('搜索法规', 'Search laws') + '</span><input id="lawQ" type="search" placeholder="' + LL('搜法规、标准、关键词', 'Search laws, standards, keywords') + '" value="' + esc(M.q || '') + '" autocomplete="off" enterkeyhint="search"></label>' +
      '<div class="chips" id="lawR" role="group" aria-label="' + LL('按地区', 'By region') + '">' + [[LL('全部', 'All'), M.nAi == null ? M.n : M.nAi]].concat(M.regions || []).map(([r, n, lb], i) => '<button class="chip" type="button" aria-pressed="' + (i === 0) + '" data-r="' + (i === 0 ? '' : esc(r)) + '">' + esc(lb || r) + '<em>' + n + '</em></button>').join('') + '</div>' +
      /* 更多筛选（同电脑版法规库的类型、状态、只看 AI 专门、含已失效 / 搁置、排序；在已经写好的列表里过滤） */
      '<details class="acc bx" id="lawMore"><summary>' + LL('更多筛选：类型、状态、排序', 'More filters: type, status, order') + '</summary><div class="lf">' +
        '<label>' + LL('类型', 'Type') + '<select id="lawKd"><option value="">' + LL('全部类型', 'All types') + '</option>' + (M.kinds || []).map(([v, t, n]) => '<option value="' + esc(v) + '">' + esc(t) + PN(n) + '</option>').join('') + '</select></label>' +
        '<label>' + LL('状态', 'Status') + '<select id="lawSt"><option value="">' + LL('全部状态', 'All statuses') + '</option>' + (M.stages || []).map(([v, t, n]) => '<option value="' + esc(v) + '">' + esc(t) + PN(n) + '</option>').join('') + '</select></label>' +
        '<label>' + LL('排序', 'Order') + '<select id="lawSort"><option value="">' + LL('默认排序（按法域）', 'Default (by jurisdiction)') + '</option><option value="new">' + LL('最新发布在前', 'Newest first') + '</option></select></label>' +
        '<label class="ck"><input type="checkbox" id="lawAi" checked> ' + LL('只看 AI 专门<small>（不看因在 AI 场景中被直接援引而收录的通用数据、网络安全与产品法规）</small>', 'AI-specific only<small> (hides general data, cybersecurity and product laws listed because they are cited directly in AI cases)</small>') + '</label>' +
        '<label class="ck"><input type="checkbox" id="lawLp"> ' + LL('含已失效 / 搁置', 'Include lapsed / shelved') + '</label>' +
        '<script type="application/json" id="lawGroups">' + JSON.stringify(M.groups || {}) + '</script></div></details>' +
      /* 默认同电脑版：只看 AI 专门、不列已失效 / 搁置；被「只看 AI 专门」挡住的相关基础法在列表上方提示「另有 N 部相关基础法…一起显示」（同电脑版 #aiHidden）。
         2026-12-19 LB1219 起默认列表也提示，由服务器写好（M.hid），筛选变了 m.js 照旧重算 */
      '<div class="count"><span id="lawN" aria-live="polite">' + LL('共 ' + (M.nAi == null ? M.n : M.nAi) + ' 部', (M.nAi == null ? M.n : M.nAi) + ' laws') + '</span><span id="lawNote">' + LL('只看 AI 专门，不含已失效', 'AI-specific, lapsed not shown') + '</span></div>' + aiHid(M.hid) + '<div class="listcard" id="lawList">' + rows + '</div><p class="empty" id="lawNone" hidden>' + LL('没有找到，换个词试试', 'Nothing found. Try another word.') + '</p>' + expLine('laws');
  }

  /* ---------- 法规详情（整页；手机上不单独做「演进」「处罚」「关系」，它们在一部法规上的内容就是这里的关键日期、处罚条款、关联法规） ---------- */
  function lawPage(M) {
    let h = '<div class="d-head"><div class="d-tags">' + regionTag(M.region, M.regionT) + '<span class="tag">' + esc(M.kindT || M.kind || M.type) + '</span>' + statusTag(M.status, M.statusT) + (M.rank ? '<span class="tag g">' + LL('十大', 'Top 10') + ' No.' + M.rank + '</span>' : '') + '</div>' +
      '<h1 class="d-h">' + esc(M.name) + '</h1>' + (M.en ? '<p class="d-en"' + LL('', ' lang="zh-CN"') + '>' + esc(M.en) + '</p>' : '') + '</div>';
    if (M.why) h += '<div class="why"><b>' + LL('为什么重要　', 'Why it matters ') + '</b>' + esc(M.why) + '</div>';
    /* 一图看懂（2026-12-03，同电脑版）：关键日期时间线 + 管谁 / 现在 / 最高罚；原来单独的「关键日期」「适用对象」两节、关键信息里的「下一个日期」并进这里
       （同一天还有别的法规时，选中那个日期的说明下面给合规日历的入口）。核心要点挪到概述前面（同电脑版），只放前 5 条，其余折叠 */
    const S = (z, e) => '<div class="sec">' + LL(z, e) + '</div>', row = (z, e, v) => '<dt>' + LL(z, e) + '</dt><dd>' + v + '</dd>';
    const gl = M.gl && GL ? GL.html(M.gl, { m: true, penHref: '#pen', extra: M.next && M.next.more && M.next.raw ? { d: M.next.raw, html: '<a class="lk" href="/calendar">' + LL('同一天还有 ' + M.next.more + ' 部 ›', M.next.more + ' more law' + (M.next.more === 1 ? '' : 's') + ' that day ›') + '</a>' } : null }) : '';
    h += gl + (M.bg || '');
    const li = p => '<li>' + esc(p) + '</li>', pts = M.points || [];
    if (pts.length) h += S('核心要点', 'Key points') + '<ul class="pts">' + pts.slice(0, 5).map(li).join('') + '</ul>' +
      (pts.length > 5 ? '<details class="acc pts-more"><summary>' + LL('还有 ' + (pts.length - 5) + ' 条要点', (pts.length - 5) + ' more key point' + (pts.length === 6 ? '' : 's')) + '</summary><ul class="pts">' + pts.slice(5).map(li).join('') + '</ul></details>' : '');
    if (M.desc) h += S('概述', 'Overview') + '<p class="prose">' + esc(M.desc) + '</p>';
    h += S('关键信息', 'Key facts') + '<dl class="kv">' + row('地区', 'Region', esc(M.regionT || M.region)) + row('类型', 'Type', esc(M.typeT || M.type || M.kind)) + row('状态', 'Status', esc(M.statusT || M.status)) + (M.eff && M.eff !== '—' ? row('生效', 'Effective', esc(EN ? ED.enDates(M.eff) : M.eff)) : '') + (M.authority ? row('发布机构', 'Issued by', esc(M.authority)) : '') +
      /* 下一个关键日期（同电脑版 calNext，取自合规日历）与核对日期（同 lrReviewedDay） */
      (!EN && M.next && !gl ? '<dt>下一个日期</dt><dd><b>' + esc(M.next.d) + '</b> <span class="tag a">' + esc(M.next.when) + '</span> ' + esc(M.next.e) + (M.next.more ? ' · <a class="lk" href="/calendar">同一天还有 ' + M.next.more + ' 部 ›</a>' : '') + ' · <a class="lk" href="/calendar">全部日期</a></dd>' : '') +
      (M.reviewed ? row('核对日期', 'Checked', esc(dT(M.reviewed)) + '<small class="dim" style="font-weight:500">' + LL('（对照官方原文人工复核）', ' (by hand, against the official text)') + '</small>') : '') + '</dl>';
    if (!gl && (M.dates || []).length) h += S('关键日期', 'Key dates') + '<div class="tl">' + M.dates.map(x => '<div' + (x.fut ? ' class="fut"' : '') + '><b>' + esc(dT(x.d)) + '</b>' + (x.fut ? ' <span class="tag a">' + LL('将来', 'Upcoming') + '</span>' : '') + '<p>' + esc(x.e) + '</p></div>').join('') + '</div>';
    if (!gl && M.scope) h += S('适用对象', 'Who it applies to') + '<p class="prose">' + esc(M.scope) + '</p>';
    if ((M.duties || []).length) h += S('主要义务', 'Main obligations') + '<ul class="pts">' + M.duties.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul>';
    if (M.penEn) h += '<div class="sec" id="pen">Penalties' + (M.penEn.prop ? ' · bill, not in force' : '') + '</div><div class="pen-en">' + GL.penEn(M.penEn) + '<p><a class="lk" href="/penalty#' + esc(M.id) + '">Compare with other laws ›</a></p></div>';
    if (M.pen) h += '<div class="sec" id="pen">处罚条款 · ' + M.pen.n + ' 档</div>' + (M.pen.max ? '<div class="pen-max">' + esc(M.pen.max) + '</div>' : '') +
      '<details class="acc"><summary>看各档</summary>' + M.pen.tiers.map(t => '<div class="ref"><b>' + esc(t.v) + '</b>' + (t.art ? '<code>' + esc(t.art) + '</code>' : '') + (t.fine ? '<span>' + esc(t.fine) + '</span>' : '') + '</div>').join('') + '</details>';
    if (M.qa && M.qa.n) h += '<div class="sec">相关问答 · ' + M.qa.n + ' 道</div>' + M.qa.list.map(q => '<a class="rel" href="/qa/' + esc(q.slug) + '"><span class="q">问</span><span>' + esc(q.q) + (q.lv ? ' <span class="tag ' + ({ '初级': 'g', '中级': 'b', '高级': 'a' }[q.lv] || 'b') + '" style="vertical-align:1px">' + esc(q.lv) + '</span>' : '') + '</span>' + ICO.chev + '</a>').join('') + (M.qa.n > M.qa.list.length ? '<a class="rel" href="/qa?law=' + encodeURIComponent(M.id) + '&amp;rel=1" style="color:var(--g2);font-size:15px">全部 ' + M.qa.n + ' 道相关问答 ›</a>' : '');
    if ((M.inc || []).length) h += S('相关 AI 安全事件 · ' + M.inc.length + ' 起', 'Related AI incidents · ' + M.inc.length) + M.inc.map(x => '<a class="rel" href="/incidents/' + esc(x.id) + '"><span class="q i">' + LL('事', '!') + '</span><span>' + esc(x.t) + '<small class="dim" style="display:block;font-weight:500;font-size:13px">' + esc(x.d) + '</small></span>' + ICO.chev + '</a>').join('');
    /* 关联法规：本法规写的，加关联到本法规的（同电脑版 mdRelIn：下位法 / 配套标准、参照、上位法、修订版本） */
    if ((M.rel || []).length || (M.relIn || []).length) h += S('关联法规', 'Related laws') + ((M.rel || []).length ? '<div class="relw">' + M.rel.map(r => '<a class="chip" href="/law/' + esc(r.id) + '">' + esc(r.name) + '</a>').join('') + '</div>' : '') +
      (M.relIn || []).map(g => '<p class="relin">' + esc(g.t) + '</p><div class="relw">' + g.list.map(r => '<a class="chip" href="/law/' + esc(r.id) + '">' + esc(r.name) + '</a>').join('') + '</div>').join('');
    h += exLine(M.ex);
    if ((M.src || []).length) h += S('官方原文', 'Official texts') + M.src.map(s => '<a class="src"' + extA(s.u) + '>' + ICO.ext + '<span>' + esc(s.t) + '</span></a>').join('');
    /* 近期重要进展（同电脑版 lrModalSec 公开站点的写法）、相关动态（同 lnModalSec，近 90 天按标题匹配的报道，带 RSS） */
    const newsLi = e => '<li>' + (e.tag ? '<span class="tag ' + (e.tag === '新' ? 'r' : '') + '">' + (e.tag === '新' ? LL('新', 'New') : LL(e.tag, 'Checked')) + '</span> ' : '') + (e.off ? '<span class="tag g">' + LL('官方', 'Official') + '</span> ' : '') + '<a' + extA(e.u, e.src, 'law') + '>' + esc(e.t) + '</a><span class="m">' + esc(dT(e.d) + ' · ' + (e.srcT || e.src) + (e.also ? LL(' · 另有 ' + e.also + ' 家报道', ' · ' + e.also + ' more report' + (e.also === 1 ? '' : 's')) : '') + (e.orig ? ' · 原题：' + e.orig : '')) + '</span></li>';
    if (M.review && M.review.items.length) h += S('🔔 近期重要进展（近 ' + M.review.days + ' 天）', 'Recent developments (last ' + M.review.days + ' days)') + '<ul class="lnews">' + M.review.items.map(newsLi).join('') + '</ul><p class="bnote">' + LL('按标题自动找出的通过、生效、修订、推迟、判决等进展，仅供参考，当前状态以官方原文为准。「新」是本站上次核对这部法规（' + esc(M.reviewed) + '）之后出现的。', 'Found automatically from headlines; for reference only, the official text prevails. “New” means it appeared after we last checked this law (' + esc(dT(M.reviewed)) + ').') + '</p>';
    if (M.news) h += S('📰 相关动态（近 ' + M.news.days + ' 天 ' + M.news.items.length + ' 条）<a class="lk" href="/rss/law/' + esc(M.id) + '.xml" target="_blank" rel="noopener" style="margin-left:8px">RSS</a>', 'Related news (last ' + M.news.days + ' days, ' + M.news.items.length + ')<a class="lk" href="/rss/en/law/' + esc(M.id) + '.xml" target="_blank" rel="noopener" style="margin-left:8px">RSS</a>') +
      (M.news.items.length ? '<ul class="lnews">' + M.news.items.map(newsLi).join('') + '</ul>' : '<p class="prose dim" style="font-size:15px">' + LL('近 ' + M.news.days + ' 天暂无标题直接提到这部法规的报道。', 'No English-language headline in the last ' + M.news.days + ' days mentions this law.') + '</p>') + '<p class="bnote">' + LL('按标题自动匹配法规名称，可能有遗漏或误配，仅供跟踪参考。', 'Matched automatically on law names in headlines; there may be omissions or mismatches.') + '</p>';
    h += wishLine('/law/' + M.id) + shareRow('/law/' + M.id);
    return h;
  }
  /* 评论过这部法规 / 这起事件的海外专家（同电脑版 exRefFill：同一人只列一次，点名字进他的观点主页） */
  const exLine = list => (list || []).length ? '<p class="exline">💬 ' + LL('海外观点：', 'Expert views: ') + list.map(x => '<a href="/experts/u/' + esc(encodeURIComponent(x.who)) + '">' + esc(x.name + (!EN && x.zh && x.zh !== x.name ? '（' + x.zh + '）' : '')) + '</a>').join(J) + '</p>' : '';
  /* 「内容有误或想补充？去许愿 →」（同电脑版 wishLine，带上来源页） */
  const wishLine = from => '<p class="wishline">' + LL('内容有误或想补充？', 'Spotted an error or have something to add? ') + '<a href="/wish?from=' + esc(encodeURIComponent(from)) + '">' + LL('去许愿 →', 'Tell us →') + '</a></p>';

  /* ---------- 更多 ---------- */
  function morePage(M) {
    const I = p => '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
    const row = (href, ico, b, s, ext) => '<a class="mrow" href="' + href + '"' + (ext || '') + '><span class="mi">' + ico + '</span><div><b>' + b + '</b><span>' + s + '</span></div>' + ICO.chev + '</a>';
    const W = M.weekly;
    return '<div style="height:4px"></div><div class="listcard">' +
      row('/weekly', I('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/>'), LL('每周要点', 'Weekly Brief'), W ? LL('第 ' + W.no + ' 期 · ' + W.from.slice(5) + ' 至 ' + W.to.slice(5), 'Issue ' + W.no + ' · ' + ED.enRg(W.from, W.to)) : LL('每周一期', 'One issue a week')) +
      row('/mine', I('<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/>'), LL('和我有关', 'My Stack'), LL('勾选你用的 AI 工具，看相关漏洞、事件和法规日期', 'Tick the AI tools you use to see related vulnerabilities, incidents and law dates')) +
      row('/attacks', I('<circle cx="5.5" cy="6" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="18" r="2"/><path d="m7 7.5 3.5 3.2M13.5 13.5l3.5 3.2"/>'), LL('攻击手法地图', 'AI Attack Technique Map'), LL('大事记里的事件用了哪些手法、怎么防', 'How the logged incidents were carried out and how to defend')) +
      row('/wish', I('<path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z"/>'), LL('许愿池', 'Wish list'), LL('想要什么功能，写下来', 'Tell us what you would like to see')) +
      row('/connect', I('<path d="M8 9 4 12l4 3M16 9l4 3-4 3M13.5 6l-3 12"/>'), LL('Agent 接入', 'Agent access'), LL('给 AI 助手用的提示词、接口和订阅地址', 'Prompts, API and feeds for AI assistants')) +
      row('/about', I('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>'), LL('关于本站', 'About'), LL('收录口径、核对方法、订阅与免责声明', 'What we cover, how we check it, feeds and disclaimer')) +
      (M.github ? row(esc(M.github), '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" style="fill:currentColor;stroke:none"><path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2 0 1.9 1.2 1.9 1.2 1 1.8 2.8 1.3 3.5 1 0-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.3-3.1-.2-.4-.6-1.6 0-3.2 0 0 1-.3 3.4 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.6.2 2.8 0 3.2.9.8 1.3 1.9 1.3 3.2 0 4.6-2.8 5.6-5.5 5.9.5.4.9 1 .9 2.2v3.3c0 .3.1.7.8.6A12 12 0 0 0 12 .3"/></svg>', 'GitHub', LL('网站的开源代码', 'The open-source code of this site'), ' target="_blank" rel="noopener"') : '') +
      row(LL('/?lang=en', '/?lang=zh'), I('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.8 2.5 14.2 0 17M12 3.5c-2.5 2.8-2.5 14.2 0 17"/>'), LL('English', '中文'), LL('英文版（只有有英文的页面）', 'Chinese version, with calendar, Q&amp;A and penalties')) +
      row('/?m=0', I('<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>'), LL('电脑版', 'Desktop site'), LL('在手机上看电脑版的布局', 'Use the desktop layout on this phone')) +
      '</div>' + a2h() + LL('<p class="pc-only"><b>只在电脑版提供：</b>法规演进、处罚量化两页和法规关系对照表（每部法规的详情里有关键日期、处罚条款、关联法规），3D 地球和世界地图，源健康。在手机上打开这些页面时显示电脑版，右下角有「回到手机版」。</p>', '');
  }

  /* ---------- 动态 · 安全动态（含并入的治理动态；分组、标题取法同电脑版 scxCardHtml） ---------- */
  const G_TONE = { '治理与监管': 'k k-gov', '智能体安全': 'k k-agent', '漏洞与事件': 'k k-vuln', '模型安全与评估': 'k k-model' };   // 类别颜色同首页、电脑版（2026-12-27 TC1227；原来治理黄、智能体绿，和首页对不上）
  const TIER = EN ? { gov: 'Official', org: 'Institution', media: 'Media' } : { gov: '官方', org: '机构', media: '媒体' };   // 同电脑版 TIER_TEXT
  const G_KEY = { '治理与监管': 'gov', '智能体安全': 'agent', '漏洞与事件': 'vuln', '模型安全与评估': 'model' };
  const G_SHORT = EN ? { '治理与监管': 'Policy', '智能体安全': 'AI agents', '漏洞与事件': 'Incidents', '模型安全与评估': 'Model safety' } : { '治理与监管': '治理', '智能体安全': '智能体', '漏洞与事件': '漏洞与事件', '模型安全与评估': '模型安全' }, G_MODEL = G_SHORT['模型安全与评估'];
  const hm = v => { if (EN) return ED.at(v, 't'); const b = BJ(v); return p2(b.h) + ':' + p2(b.mi); };
  const dayKey = v => { const b = BJ(v); return b.y + '-' + p2(b.m) + '-' + p2(b.d); };
  const dayLabel = (k, today) => k === today ? LL('今天', 'Today') : k === new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10) ? LL('昨天', 'Yesterday') : LL(+k.slice(5, 7) + ' 月 ' + +k.slice(8) + ' 日', MD(k));
  const dynSub = cur => '<nav class="subnav" aria-label="' + LL('动态', 'News') + '">' + [['safety', '/safety', LL('安全动态', 'News')], ['incidents', '/incidents', LL('大事记', 'Incidents')], ['wp', '/wp', LL('白皮书', 'Reports')], ['board', '/recboard', LL('榜单', 'Rankings')]].map(([k, h, n]) => '<a href="' + h + '"' + (k === cur ? ' aria-current="page"' : '') + '>' + n + '</a>').join('') + '</nav>';
  /* 放到手机主屏幕：按手机和浏览器各写一份步骤，按钮画出来；m.js 的 a2hPick 只留用得上的那份。
     Safari 的「共享」每版位置不同：27 在地址栏左边的页面菜单里，26 在「···」里，更早的直接在工具栏上，Chrome 按谷歌帮助（地址栏右边的共享）。iPhone 不许网页自己弹出添加窗口，所以没有按钮 */
  function a2h() {
    const I = d => '<i class="a2-i" aria-hidden="true"><svg viewBox="0 0 24 24">' + d + '</svg></i>';
    const share = I('<path d="M12 14.5V3.5M8.2 7 12 3.2 15.8 7M8 10H6.5v10.5h11V10H16"/>'), page = I('<path d="M4 7h16M4 12h16M4 17h10"/>'), dots = I('<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>'), dotsV = I('<path d="M12 5v.01M12 12v.01M12 19v.01" stroke-width="3"/>');
    const steps = (k, h, L, n) => '<div class="a2-s" data-a2="' + k + '"><h3>' + h + '</h3><ol>' + L.map(x => '<li><span>' + x + '</span></li>').join('') + '</ol>' + (n ? '<p>' + n + '</p>' : '') + '</div>';
    const last = [LL('往下滑，点「添加到主屏幕」', 'Scroll down and tap “Add to Home Screen”'), LL('点右上角「添加」', 'Tap “Add”')], sh = share + LL('「共享」', ' “Share”');
    const old = LL('第 2 步没看到时，先点「更多」再找。工具栏上直接有 ' + share + ' 的，点它就行。', 'Not in the list? Tap “More” first. If ' + share + ' is already in the bar, tap it directly.');
    return '<div class="a2h"><div class="a2-t"><img src="/icon-192.png" width="52" height="52" alt="" loading="lazy"><div><b>' + LL('放到手机主屏幕', 'Add to your home screen') + '</b><span>' + LL('像 App 一样一点就开，没有浏览器地址栏', 'Opens like an app, without the browser bar') + '</span></div></div>' +
      steps('ios27', 'iPhone · Safari', [LL('点地址栏左边的 ' + page + '，再点 ' + sh, 'Tap ' + page + ' left of the address, then ' + sh)].concat(last), old) +
      steps('ios26', 'iPhone · Safari', [LL('点地址栏旁边的 ' + dots + '，再点 ' + sh, 'Tap ' + dots + ' next to the address, then ' + sh)].concat(last), old) +
      steps('ios', 'iPhone · Safari', [LL('点屏幕底部的 ' + sh, 'Tap ' + sh + ' at the bottom')].concat(last), LL('看不到底部那一条时，把页面往下拉一点。', 'If the bar is hidden, pull the page down a little.')) +
      steps('crios', 'iPhone · Chrome', [LL('点地址栏右边的 ' + share, 'Tap ' + share + ' at the right of the address bar')].concat(last)) +
      steps('app', LL('先换到浏览器', 'Open it in your browser first'), [LL('点右上角的 ' + dots, 'Tap ' + dots + ' at the top right'), LL('选「在浏览器打开」', 'Choose “Open in browser”'), LL('在浏览器里再打开「更多」页，按提示添加', 'Open the More page there and follow the steps')], LL('微信、飞书这类 App 里打开的网页不能放到主屏幕。', 'Pages opened inside apps such as WeChat or Lark cannot be added.')) +
      steps('and', LL('安卓', 'Android'), [LL('点浏览器的菜单 ' + dotsV, 'Tap the browser menu ' + dotsV), LL('点「添加到主屏幕」或「安装应用」', 'Tap “Add to Home screen” or “Install app”')]) +
      '<button class="btn" type="button" id="a2hGo" hidden>' + LL('现在添加', 'Add now') + '</button></div>';
  }
  /** 一条：x = { k, url, t, tr（机器翻译）, pick（AIHOT 精选）, src, date, g（分组）, sum, reason, also:[{n,u}], laws:[{id,name}], sc（推荐度）, sb, n（报道家数） }；
   *  focus：从今日看点或分享链接点进来的这条，展开并高亮。 */
  /* 展开后的顺序：AI 综述（第一句是结论，其余几条，出处在句尾）→ 受影响版本 → 对合规意味着什么、相关法规
     → 报道来源（本条在最前，带标题与时间；原文摘要收起）→ 来源数与推荐度、按钮。没有综述的先放摘要。相关法规标「AI 生成，仅供参考」，没配过的照旧显示关键词关联的「涉及」。
     data-aigc 是 GB 45438 附录 E 的隐式标识 */
  const aiTime = v => v ? dayKey(v) + ' ' + hm(v) : '', aiTm = v => EN ? (v ? ED.at(v, 'dt') : '') : esc(aiTime(v).slice(5));
  /* 译文标记：中文页「译」；英文页写明是机器译还是本站译（tr = 'm' 机器、'h' 本站） */
  const trMark = x => !x.tr ? '' : EN ? '<i class="trm en">' + (x.tr === 'h' ? 'Translated from Chinese' : 'Machine-translated from Chinese') + '</i>' : '<i class="trm" title="标题和摘要为机器翻译，以原文为准">译</i>';
  const evH = (t, s) => '<p class="ev-hd"><b>' + t + '</b>' + (s ? '<span>' + s + '</span>' : '') + '</p>';
  const saySrc = p => esc(p.t) + (p.c ? ' <cite>' + esc(p.c) + '</cite>' : '');
  const cnNote = () => EN ? '' : '<small class="cn-no">' + LL('国内可能打不开', 'May be blocked in China') + '</small>';
  /* 内容概述（2026-12-30 OV1230）：原文国内可能打不开、摘要又太短的，AI 读原文写的 3–4 句；有它就不再放那段短摘要 */
  const outBlock = x => '<div class="ev-ai" data-aigc="' + esc(x.ou.g) + '">' + evH('内容概述', 'AI 生成 · 根据 ' + esc(x.src) + ' 的原文') + '<p class="ov">' + esc(x.ou.t) + '</p></div>';
  function aiBlock(x) {
    const a = x.ai;
    if (!a && x.ou) return outBlock(x);
    if (!a) return (x.sum ? '<p>' + esc(x.sum) + '</p>' : '');
    return '<div class="ev-ai" data-aigc="' + esc(a.g) + '">' + evH(LL('AI 综述', 'AI summary'), LL('根据 ' + esc(a.n) + ' 篇报道 · ', 'From ' + esc(a.n) + ' report' + (a.n === 1 ? '' : 's') + ' · ') + aiTm(a.at)) +
      '<p class="ld">' + saySrc(a.p[0]) + '</p>' + (a.p.length > 1 ? '<ul>' + a.p.slice(1).map(s => '<li>' + saySrc(s) + '</li>').join('') + '</ul>' : '') +
      (a.lt ? '<p class="new"><b>' + LL('最新进展 ', 'Latest ') + esc(EN ? ED.enMD(a.lt.d) : a.lt.d) + '</b>' + saySrc(a.lt) + '</p>' : '') + '</div>';
  }
  function aiLaws(x) {
    const l = x.al;
    if (!l) return ((x.laws || []).length ? '<p class="ev-l">' + LL('涉及：', 'Related laws: ') + x.laws.map(l => '<a href="/law/' + esc(l.id) + '">' + esc(l.name) + '</a>').join(J) + '</p>' : '');
    if (!(l.laws || []).length) return '';
    return '<div class="ev-cp" data-aigc="' + esc(l.g) + '">' + evH(l.note ? LL('对合规意味着什么', 'What it means for compliance') : LL('相关法规', 'Related laws'), LL('AI 生成，仅供参考', 'AI-generated, for reference only')) + (l.note ? '<p>' + esc(l.note) + '</p>' : '') +
      '<p class="ev-l">' + (l.note ? LL('相关法规：', 'Related laws: ') : '') + l.laws.map(w => '<a href="/law/' + esc(w.id) + '"' + (w.why ? ' title="' + esc(w.why) + '"' : '') + '>' + esc(w.name) + '</a>').join(J) + '</p></div>';
  }
  /* 报道来源：有综述或不止一家时才列；本条在最前（有综述时标题换成了 AI 标题，原文标题在这里），第 4 家起收起 */
  function srcList(x) {
    const al = x.also || [];
    if (!x.ai && !al.length) return '';
    const row = (u, n, d, t, tr) => '<li><a' + extA(u, n[0], 'safety') + '><span>' + esc(n[1]) + (d ? ' · ' + aiTm(d) : '') + '</span>' + (t ? esc(t) + tr : '') + '</a></li>';
    const tm = '<i class="trm" title="标题为机器翻译，以原文为准">译</i>';
    const rows = [row(x.go || x.url, [x.src, x.srcT || x.src], x.date, x.t, trMark(x))].concat(al.map(a => row(a.u, [a.n, a.nT || a.n], a.d, a.t, a.tr ? (EN ? '' : tm) : '')));
    const rest = rows.slice(3), more = (x.n || 1) - rows.length;
    return '<div class="ev-sc">' + evH(LL('报道来源', 'Sources'), LL((x.n || 1) + ' 家，点标题看原文', (x.n || 1) + ', tap a title to read')) + '<ul>' + rows.slice(0, 3).join('') + '</ul>' +
      (rest.length ? '<details><summary>' + LL('再看 ' + rest.length + ' 家', rest.length + ' more') + '</summary><ul>' + rest.join('') + '</ul>' + (more > 0 ? '<p class="ev-n">' + LL('只列最新的几家，另有 ' + more + ' 家', 'Latest only; ' + more + ' more not listed') + '</p>' : '') + '</details>' : '') +
      (x.ai && x.sum ? '<details><summary>' + LL('原文摘要', 'Original summary') + '</summary><p class="ev-o">' + esc(x.sum) + '</p></details>' : '') + '</div>';
  }
  /* 漏洞「怎么办」（2026-12-23，x.fx 见 mobile.js fxOf）：标题下一行（不收起），标签 + 单行 + 官方公告 / CVE 记录 / 已被利用链接；展开区「受影响版本」 */
  const fxLinks = l => (l || []).map(a => '<a href="' + esc(a.u) + '" target="_blank" rel="noopener"' + (/KEV/.test(a.t) ? ' class="kev"' : '') + '>' + esc(a.t) + '</a>').join(' · ');
  function fxLine(f) { return f ? '<p class="ev-fx"><b>' + LL('怎么办', 'What to do') + '</b>' + esc(f.s) + (f.l.length ? ' · ' + fxLinks(f.l) : '') + '</p>' : ''; }
  function fxMore(f) {
    if (!f) return '';
    const one = y => (y.b.length > 1 || y.n ? '<ul>' + y.b.map(b => '<li>' + esc(b) + '</li>').join('') + '</ul>' + (y.n ? '<p class="n">' + esc(y.n) + '</p>' : '') : '');
    if (f.m.length) return '<div class="ev-fxv"><b>' + LL('受影响版本', 'Affected versions') + '</b>' + f.m.map(y => '<p>' + esc(y.s) + (y.l.length ? ' · ' + fxLinks(y.l) : '') + '</p>' + one(y)).join('') + '</div>';
    const h = one(f); return h ? '<div class="ev-fxv"><b>' + LL('受影响版本', 'Affected versions') + '</b>' + h + '</div>' : '';
  }
  /* 英文卡片（2027-01-01 EN0102，同电脑版英文新闻页）：类别、标题、一句话、来源和时间；其余点开看 */
  const enBy = (x, f) => '<span class="ev-s">' + esc(x.srcT || x.src) + (x.n > 1 ? ' and ' + (x.n - 1) + (x.n === 2 ? ' other' : ' others') : '') + ' · ' + ED.at(x.date, f) + (x.ai ? ' · AI-written' + (x.lo ? ' from Chinese reports' : ' summary') : x.tr ? ' · ' + (x.lo ? 'Translated from Chinese' : 'Translated summary') : '') + '</span>';
  const enTop = (x, t) => '<span class="ev-k ' + (G_TONE[x.g] || 'k k-model').slice(2) + '">' + (G_SHORT[x.g] || G_MODEL) + '</span><span class="ev-t">' + esc(t) + '</span>' + (x.one && x.one !== t ? '<span class="ev-one">' + esc(x.one) + '</span>' : '');
  function safetyCard(x, focus) {
    return '<article class="ev' + (focus ? ' is-flash' : '') + '"' + (EN && x.lo ? ' data-lo="1"' : '') + ' data-g="' + (G_KEY[x.g] || 'model') + '"' + (x.en ? ' data-en="' + esc(x.en) + '"' : '') + (x.x ? ' data-x="' + esc(x.x) + '"' : '') + (focus ? ' id="focus"' : '') +
      '>' +
      (EN ? '<button class="ev-h" type="button" aria-expanded="' + !!focus + '">' + enTop(x, x.ai ? x.ai.t : x.t) + enBy(x, 't') + '</button>' :
      '<button class="ev-h" type="button" aria-expanded="' + !!focus + '"><span class="ev-m"><span class="tag ' + (G_TONE[x.g] || 'k k-model') + '">' + (G_SHORT[x.g] || G_MODEL) + '</span>' + (x.ai ? '<span class="tag ai">' + LL('AI 生成', 'AI-generated') + '</span>' : '') + (x.pick ? '<span class="tag a">' + LL('精选', 'Featured') + '</span>' : '') +
        /* 来源级别（同电脑版 tierChip：官方 = 政府、监管、立法与标准机构的原文；机构 = 企业与研究机构的自家发布；媒体 = 新闻媒体、个人博客、社交账号与转载） */
        (TIER[x.tier] ? '<span class="tier t-' + x.tier + '">' + TIER[x.tier] + '</span>' : '') + '<span class="ev-s">' + esc(x.srcT || x.src) + ' · ' + hm(x.date) + '</span></span>' +
        '<span class="ev-t">' + (x.ai ? esc(x.ai.t) : esc(x.t) + trMark(x)) + '</span></button>') + fxLine(x.fx) +
      '<div class="ev-b"' + (focus ? '' : ' hidden') + '>' +
        aiBlock(x) + fxMore(x.fx) + aiLaws(x) + (x.reason ? '<p class="ev-r"><b>' + LL('推荐理由', 'Why recommended') + '</b>' + esc(x.reason) + '</p>' : '') + srcList(x) +
        /* 报道家数与推荐度（同电脑版 scxMetaHtml；来源级别与来源名已在标题上方） */
        '<p class="ev-n">' + (x.n || 1) + LL(' 个来源', (x.n || 1) === 1 ? ' source' : ' sources') + (x.sc != null ? ' · ' + (x.sb === 'benchmark' ? LL('基准分 ', 'Benchmark ') : LL('推荐度 ', 'Score ')) + esc(x.sc) : '') + '</p>' +
        '<div class="ev-x"><a class="mini"' + extA(x.go || x.url, x.src, 'safety') + '>' + LL('看原文', 'Read original') + ' ↗</a><button class="mini" type="button" data-copy="/safety?item=' + esc(encodeURIComponent(x.url)) + '">' + LL('复制链接', 'Copy link') + '</button><button class="mini ev-up" type="button">' + LL('收起', 'Close') + '</button></div>' + (x.cn && !EN ? '<p class="ev-cn">' + LL('原文国内可能打不开', 'The original may be blocked in China') + (x.alt ? '<a' + extA(x.alt.u, x.alt.n, 'safety') + '>' + LL('看其他报道：', 'Another report: ') + esc(x.alt.n) + ' ↗</a>' : '') + '</p>' : '') + '</div></article>';
  }
  /** 按天分组的列表（「看更早的」接着往下加时，last 传上一页最后一天，同一天不重复写日期） */
  function safetyList(items, today, focusKey, last) {
    let h = '';
    for (const x of items) { const k = dayKey(x.date); if (k !== last) { h += '<div class="day" data-day="' + k + '">' + dayLabel(k, today) + (EN ? (dayLabel(k, today) === MD(k) ? '' : '<span>' + MD(k) + '</span>') : '<span>' + k.slice(5).replace('-', '/') + '</span>') + '</div>'; last = k; } h += safetyCard(x, !!focusKey && x.k === focusKey); }
    return h;
  }
  /* 页尾两个按钮：复制这一页的链接、分享图（服务器 /poster/<类别>/<编号>.png 现画带二维码的长图，同电脑版 posterOpen；点了才生成） */
  const shareRow = p => '<div class="btn2"><button class="btn ghost" type="button" data-copy>' + LL('复制链接', 'Copy link') + '</button><button class="btn ghost" type="button" data-poster="' + esc(p) + '">' + LL('分享图', /^\/qa\//.test(p) ? 'Share image (Chinese)' : 'Share image') + '</button></div>';
  /* 安全动态的今日头条：点卡片在下面的列表里展开这一条（没有程序时打开 ?item= 定位）；有原图时放图，图下写「图：出处」，点出处打开那篇报道 */
  /* 今日头条（安全动态页顶）：有 AI 综述的多一个「AI 生成」标签，右边还有配图时来源名会被挤没，这时标签行折行、来源名放第二行（2026-12-09 复审截图） */
  function headCard(x) {
    if (!x) return '';
    if (EN) return '<div class="sx-lead en ' + (G_TONE[x.g] || 'k k-model').slice(2) + (x.img ? ' im' : '') + '"><a class="sx-a" href="/safety?item=' + esc(encodeURIComponent(x.k)) + '" data-k="' + esc(x.k) + '">' + enTop(x, x.t) +
      (x.img ? '<span class="sx-pic"><img src="' + esc(x.img.src) + '" width="240" height="136" alt="" loading="lazy" fetchpriority="low" decoding="async"></span>' : '') + enBy(x, 'r') + '</a>' + (x.img ? '<p class="sx-by">Image: <a' + extA(x.img.page, x.img.by, 'safety') + '>' + esc(x.img.byT || x.img.by || 'source') + '</a></p>' : '') +
      '<button class="sx-m" type="button" aria-expanded="false"><span>More</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>';
    return '<div class="sx-lead ' + (G_TONE[x.g] || 'k k-model').slice(2) + (x.img ? ' im' : '') + '"><a class="sx-a" href="/safety?item=' + esc(encodeURIComponent(x.k)) + '" data-k="' + esc(x.k) + '"><span class="sx-tx">' +
      '<span class="ev-m' + (x.ai ? ' wrap' : '') + '"><span class="tag now">' + esc(x.badge) + '</span><span class="tag ' + (G_TONE[x.g] || 'k k-model') + '">' + (G_SHORT[x.g] || G_MODEL) + '</span>' + (x.ai ? '<span class="tag ai">' + LL('AI 生成', 'AI-generated') + '</span>' : '') + '<span class="ev-s">' + esc(x.srcT || x.src) + ' · ' + hm(x.date) + '</span></span>' +
      '<span class="sx-t">' + esc(x.t) + '</span></span>' + (x.img ? '<span class="sx-pic"><img src="' + esc(x.img.src) + '" width="240" height="136" alt="" loading="lazy" fetchpriority="low" decoding="async"></span>' : '') + '</a>' + (x.img ? '<p class="sx-by">' + LL('图：', 'Image: ') + '<a' + extA(x.img.page, x.img.by, 'safety') + '>' + esc(x.img.byT || x.img.by || LL('原文', 'source')) + '</a></p>' : '') +
      '<button class="sx-m" type="button" aria-expanded="false"><span>' + LL('展开', 'More') + '</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>';
  }
  /** 整页：M = { today, tag, focusKey, counts, items, more, oldest } */
  function safetyPage(M) {
    const C = M.counts || {};
    const chips = [['', LL('全部', 'All'), C.all], ['gov', G_SHORT['治理与监管'], C.gov], ['agent', G_SHORT['智能体安全'], C.agent], ['vuln', G_SHORT['漏洞与事件'], C.vuln], ['model', G_MODEL, C.model]];
    if (EN) chips.splice(1, 4, chips[3], chips[2], chips[4], chips[1]);   // 事件在前，政策在后
    const mine = '<a class="pl-entry" href="/mine"><b>' + LL('和我有关', 'My Stack') + '</b><span>' + LL('勾选你用的工具，列出相关的', 'Tick your tools, see what matters') + '</span><em aria-hidden="true">›</em></a>';
    return dynSub('safety') +

      (EN ? headCard(M.head) + mine : mine + headCard(M.head)) +
      /* 搜索（标题、摘要、推荐理由、来源、类别，同电脑版）（2026-12-02 逐页对照补） */
      '<label class="search">' + ICO.search + '<span class="sr">' + LL('搜索安全动态', 'Search security news') + '</span><input id="dynQ" type="search" placeholder="' + LL('搜标题、摘要（如：越狱、智能体、漏洞）', 'Search titles and summaries') + '" autocomplete="off" enterkeyhint="search"></label>' +
      '<div class="chips" id="dynF" role="group" aria-label="' + LL('按类别', 'By category') + '">' + chips.map(([k, n, c]) => '<button class="chip" type="button" data-g="' + k + '" aria-pressed="' + (k === (M.tag || '')) + '">' + n + '<em>' + (c || 0) + '</em></button>').join('') + '</div>' +
      /* 找某个来源用搜索框（搜得到来源名） */
      /* 点进来的这条已移到往期：单独钉在列表上方（文案同电脑版 focusArchItem） */
      (M.pin ? '<div class="pin" id="dynPin"><p class="pin-h"><span>📌 ' + LL('你打开的这一条不在近 7 天的列表里（已移到往期），单独显示在这里。', 'The item you opened is older than the 7-day list, so it is shown here on its own.') + '</span><button type="button" class="pin-x">' + LL('收起', 'Hide') + '</button></p>' + safetyList([M.pin], M.today, M.pin.k) + '</div>' : '') +
      '<div id="dynList">' + safetyList(M.items, M.today, M.focusKey) + '</div>' +
      '<p class="empty" id="dynNone" hidden>' + LL('这一类近 7 天没有', 'Nothing here in the last 7 days') + '</p>' +
      (M.more ? '<button class="btn ghost" type="button" id="dynMore"' + (M.rest ? ' data-rest="' + M.rest + '"' : '') + ' data-before="' + esc(M.oldest) + '" data-last="' + esc(M.items.length ? dayKey(M.items[M.items.length - 1].date) : '') + '">' + LL('看更早的', 'Show earlier') + '</button>' : '');
  }

  /* ---------- 动态 · AI 安全大事记（类别、颜色、详情四块的标题同电脑版 IC_CATS、IC_X） ---------- */
  const IC_CATS = [['attack', 'AI 用于攻击', '#d92211'], ['vuln', '模型与应用漏洞', '#e8ab1c'], ['leak', '数据泄露', '#8823fd'], ['fake', '深度伪造与诈骗', '#21834f'], ['agent', '智能体失控', '#a7118b'], ['supply', '供应链与基础设施', '#2760b7']]; const IC_INK = { vuln: '#7a5200' };
  const icCat = id => IC_CATS.find(c => c[0] === id) || [id, id, '#55655c'];
  const IC_EN = { attack: 'AI used in attacks', vuln: 'Model & app vulnerabilities', leak: 'Data leaks', fake: 'Deepfakes & fraud', agent: 'Agents out of control', supply: 'Supply chain & infrastructure' }, icName = c => LL(c[1], IC_EN[c[0]] || c[1]);
  const icTag = id => { const c = icCat(id); return '<span class="tag ic" style="--c:' + c[2] + (IC_INK[c[0]] ? ';--ci:' + IC_INK[c[0]] : '') + '">' + esc(icName(c)) + '</span>'; };
  /** 列表：M = { n, cat, counts:{cat:n}, items:[{ id, d, reg, cat, t, s, note, srcN, relN, exN }] }（最新在前，按年份分组）
   *  每起同电脑版时间线卡片：摘要（手机上先显示三行，全文在详情页）、待官方确认的注记、底部「N 个来源 · 关联 N 部法规 · 💬 N 位海外专家评论」，最新一起标「最新」 */
  function incidentsPage(M) {
    const chips = [['', LL('全部', 'All'), M.n]].concat(IC_CATS.filter(c => M.counts[c[0]]).map(c => [c[0], icName(c), M.counts[c[0]]]));
    let h = dynSub('incidents') + '<p class="intro">' + LL('共收录 ' + M.n + ' 起 AI 安全事件，都附一手来源。', M.n + ' AI security incidents, newest first, each with what happened, impact, response, safeguards and first-hand sources.') + '</p>' +
      '<a class="pl-entry" href="/attacks"><b>' + LL('攻击手法地图', 'Attack map') + '</b><span>' + LL('这些事件用了哪些手法', 'How the incidents happened') + '</span><em aria-hidden="true">›</em></a>' +
      '<div class="chips" id="icF" role="group" aria-label="' + LL('按类别', 'By category') + '">' + chips.map(([k, n, c]) => '<button class="chip" type="button" data-c="' + k + '" aria-pressed="' + (k === (M.cat || '')) + '">' + esc(n) + '<em>' + c + '</em></button>').join('') + '</div><div id="icList">';
    let y = '';
    M.items.forEach((x, i) => {
      if (x.d.slice(0, 4) !== y) { y = x.d.slice(0, 4); h += '<div class="day yr" data-y="' + y + '">' + y + LL(' 年', '') + '</div>'; }
      const foot = [x.srcN ? x.srcN + LL(' 个来源', x.srcN === 1 ? ' source' : ' sources') : '', x.relN ? LL('关联 ' + x.relN + ' 部法规', x.relN + ' related law' + (x.relN === 1 ? '' : 's')) : '', x.exN ? '💬 ' + x.exN + LL(' 位海外专家评论', ' expert comment' + (x.exN === 1 ? '' : 's')) : ''].filter(Boolean).join(' · ');
      h += '<a class="inc" href="/incidents/' + esc(x.id) + '" data-c="' + esc(x.cat) + '"><span class="inc-d">' + esc(EN ? MD(x.d) : x.d.slice(5).replace('-', '/')) + '</span><span class="inc-b"><span class="inc-m">' + icTag(x.cat) + '<span>' + esc(x.regT || x.reg) + '</span>' + (i === 0 ? '<span class="tag r">' + LL('最新', 'Latest') + '</span>' : '') + '</span><span class="inc-t">' + esc(x.t) + '</span>' +
        (x.s ? '<span class="inc-s">' + esc(x.s) + '</span>' : '') + (x.note ? '<span class="inc-n">⚠ ' + (x.unv || /^未核实/.test(x.note) ? LL('部分数字未核实', 'Some figures unverified') : esc(x.note) + LL('，待官方确认', ' (awaiting official confirmation)')) + '</span>' : '') + (foot ? '<span class="inc-f">' + foot + '</span>' : '') + '</span>' + ICO.chev + '</a>';
    });
    return h + '</div><p class="empty" id="icNone" hidden>' + LL('这一类还没有收录', 'None logged in this category yet') + '</p>' + expLine('incidents');
  }
  /** 单起事件（整页）：M = { id, d, reg, cat, t, s, note, src:[{t,u}], x:{how,hit,resp,tips}, rel:[{id,name,qa}], sib:[{id,d,t}] } */
  function incidentPage(M) {
    const X = [['how', LL('事件经过', 'What happened')], ['hit', LL('影响', 'Impact')], ['resp', LL('处置与后续', 'Response and follow-up')], ['tips', LL('防范要点', 'Lessons and safeguards')]], S = (z, e) => '<div class="sec">' + LL(z, e) + '</div>';
    const paras = a => [].concat(a || []).map(p => '<p>' + esc(p) + '</p>').join('');
    const x = M.x || {}, hasX = X.some(([k]) => x[k] && [].concat(x[k]).length);
    let h = '<div class="d-head"><div class="d-tags">' + icTag(M.cat) + '<span class="tag">' + esc(M.regT || M.reg) + '</span><span class="tag">' + esc(dT(M.d)) + '</span></div><h1 class="d-h">' + esc(M.t) + '</h1></div>';
    if (M.pic) h += '<figure class="pic"><a' + extA(M.pic.url, M.pic.by, 'incidents') + '><img src="' + esc(M.pic.src) + '" width="240" height="136" alt="' + esc(M.t) + '" loading="lazy" fetchpriority="low" decoding="async"></a><figcaption>' + LL('图：', 'Image: ') + esc(M.pic.byT || M.pic.by) + '<br><span class="dim">' + LL('点图看这篇报道', 'Tap to open the report') + '</span></figcaption></figure>';
    h += '<p class="prose">' + esc(M.s) + '</p>' + (M.note ? '<p class="prose dim" style="font-size:13px">' + (M.unv || /^未核实/.test(M.note) ? '⚠ ' : LL('注：', 'Note: ')) + esc(M.note) + '</p>' : '') + exLine(M.ex);
    if (M.ac) h += '<div class="ac-w">' + M.ac + '</div>';   // 这起事件的攻击手法（2026-12-29，atlas.chain）
    if ((M.src || []).length) h += S('来源', 'Sources') + M.src.map(s => '<a class="src"' + extA(s.u, s.t, 'incidents') + '>' + ICO.ext + '<span>' + esc(s.t) + '</span>' + (s.cn ? cnNote() : '') + '</a>').join('');
    if (hasX) h += '<div class="icx">' + X.filter(([k]) => x[k] && [].concat(x[k]).length).map(([k, n]) => '<div class="sec">' + n + '</div>' + (k === 'tips' ? '<ul class="pts">' + [].concat(x.tips).map(p => '<li>' + esc(p) + '</li>').join('') + '</ul>' : '<div class="prose">' + paras(x[k]) + '</div>')).join('') +
      '<p class="prose dim" style="font-size:13px">' + LL('据上方列出的来源整理；各家报道的数字略有出入时取约数，以原文为准。', 'Compiled from the sources above; where reports differ slightly, figures are approximate and the originals prevail.') + '</p></div>';
    if ((M.rel || []).length) h += S('相关法规', 'Related laws') + M.rel.map(r => '<a class="rel" href="/law/' + esc(r.id) + '"><span class="q" style="background:var(--gl);color:var(--g)">' + LL('法', '§') + '</span><span>' + esc(r.name) + (r.qa && !EN ? '<small class="dim" style="display:block;font-weight:500;font-size:13px">相关合规问答 ' + r.qa + ' 道</small>' : '') + '</span>' + ICO.chev + '</a>').join('');
    if ((M.sib || []).length) h += S('同类事件（' + esc(icCat(M.cat)[1]) + '）', 'Similar incidents (' + esc(icName(icCat(M.cat))) + ')') + M.sib.map(s => '<a class="rel" href="/incidents/' + esc(s.id) + '"><span class="q i">' + LL('事', '!') + '</span><span>' + esc(s.t) + '<small class="dim" style="display:block;font-weight:500;font-size:13px">' + esc(dT(s.d)) + '</small></span>' + ICO.chev + '</a>').join('');
    return h + wishLine('/incidents/' + M.id) + shareRow('/incidents/' + M.id);
  }

  /* ---------- 动态 · AI 安全白皮书（书名、机构、日期、类型、按钮与说明的写法同电脑版 wpxBook / wpxOrg / wpxDay / wpxKind 与详情页） ---------- */
  /** 一份：x = { k, book, org, day, kind, reg, sum, pick, href, hrefLabel, mirror, mirrorNote, page, extra:[{u,n}], noPdf, linkNote, laws:[{id,name}] } */
  function wpCard(x, focus) {
    return '<article class="ev' + (focus ? ' is-flash' : '') + '" data-w="' + (x.reg === '国内' ? 'cn' : 'intl') + (x.pick ? ' pick' : '') + '"' + ' data-ty="' + esc(x.ty || '') + '" data-ot="' + esc(x.ot || '') + '" data-cy="' + esc(x.cy || '') + '" data-yr="' + esc(x.yr || '') + '" data-k="' + esc(x.hay || '') + '"' + (focus ? ' id="focus"' : '') + '>' +
      '<button class="ev-h" type="button" aria-expanded="' + !!focus + '"><span class="ev-m"><span class="tag ' + (x.reg === '国内' ? 'r' : 'b') + '">' + esc(x.kind) + '</span>' + (x.pick ? '<span class="tag a">' + LL('精选', 'Pick') + '</span>' : '') + '<span class="ev-s">' + esc(x.org) + ' · ' + esc(x.day) + '</span></span>' +
        '<span class="ev-t">' + esc(x.book) + '</span></button>' +
      '<div class="ev-b"' + (focus ? '' : ' hidden') + '>' + (x.sum ? '<p>' + esc(x.sum) + '</p>' : '') +
        '<div class="ev-x" style="flex-wrap:wrap">' + (x.href ? '<a class="mini pri"' + extA(x.href, x.org, 'wp') + '>' + esc(x.hrefLabel) + '</a>' + (x.cn ? cnNote() : '') : '') + (x.mirror ? '<a class="mini" href="' + esc(x.mirror) + '" target="_blank" rel="noopener">' + LL('本站备份 PDF', 'Backup copy (PDF)') + ' ↗</a>' : '') +
          (x.page ? '<a class="mini"' + extA(x.page, x.org, 'wp') + '>' + LL('报告页面', 'Report page') + ' ↗</a>' : '') + '<button class="mini" type="button" data-copy="/wp?item=' + esc(encodeURIComponent(x.k)) + '">' + LL('复制链接', 'Copy link') + '</button></div>' +
        ((x.extra || []).length ? '<p class="ev-a">' + LL('同一系列的其他文件：', 'Other files in this set: ') + x.extra.map(e => '<a' + extA(e.u, x.org, 'wp') + '>' + esc(e.n) + ' ↗</a>').join(J) + '</p>' : '') +
        (x.mirrorNote ? '<p class="dim" style="font-size:13px">' + esc(x.mirrorNote) + '</p>' : '') + (x.noPdf ? '<p class="dim" style="font-size:13px">' + LL('没有公开的 PDF：', 'No public PDF: ') + esc(x.noPdf) + LL('。', '.') + '</p>' : x.linkNote ? '<p class="dim" style="font-size:13px">' + esc(x.linkNote) + '</p>' : '') +
        ((x.laws || []).length ? '<p class="ev-l">' + LL('关联法规：', 'Related laws: ') + x.laws.map(l => '<a href="/law/' + esc(l.id) + '">' + esc(l.name) + '</a>').join(J) + '</p>' : '') +
      '</div></article>';
  }
  /** 整页：M = { n, counts:{pick,intl,cn}, items, focusKey } */
  function wpPage(M) {
    const C = M.counts || {}, lb = v => (M.lb && M.lb[v]) || v, chips = [['', LL('全部', 'All'), M.n], ['pick', LL('精选', 'Picks'), C.pick], ['intl', LL('国际', 'International'), C.intl], ['cn', LL('国内', 'China'), C.cn]].filter(c => c[2]);
    return dynSub('wp') + '<p class="intro">' + LL('点开看摘要、原文与本站备份。', M.n + ' AI security white papers, guides, frameworks and reports, newest first. Tap one for the summary and the original.') + '</p>' +
      /* 搜索（标题、摘要、机构）与按类别、发布方、国家 / 地区、年份筛选（同电脑版 wpxFacets：组内任一、组间同时满足，数字按其他几组已选的条件算；2026-12-02 逐页对照补） */
      '<label class="search">' + ICO.search + '<span class="sr">' + LL('搜索白皮书', 'Search white papers') + '</span><input id="wpQ" type="search" placeholder="' + LL('搜标题、摘要、机构（如：NIST、治理）', 'Search titles, summaries, publishers') + '" autocomplete="off" enterkeyhint="search"></label>' +
      '<div class="chips" id="wpF" role="group" aria-label="' + LL('筛选', 'Filter') + '">' + chips.map(([k, n, c]) => '<button class="chip" type="button" data-w="' + k + '" aria-pressed="' + (k === '') + '">' + n + '<em>' + c + '</em></button>').join('') + '</div>' +
      ((M.facets || []).length ? '<details class="acc bx" id="wpMore"><summary>' + LL('更多筛选：类别、发布方、国家 / 地区、年份', 'More filters: category, publisher, country, year') + '</summary><div class="wpf">' +
        M.facets.map(([k, t, vs]) => '<p>' + esc(t) + '</p><div class="wpf-g" data-f="' + k + '">' + vs.map(v => '<button class="chip" type="button" data-v="' + esc(v) + '" aria-pressed="false">' + esc(lb(v)) + '<em></em></button>').join('') + '</div>').join('') +
        '<button class="mini" type="button" id="wpClr" hidden>' + LL('清除筛选', 'Clear filters') + '</button></div></details>' : '') +
      '<div class="count"><span id="wpN" aria-live="polite">' + LL('共 ' + M.n + ' 份', M.n + ' reports') + '</span><span></span></div>' +
      '<div id="wpList" class="evl">' + M.items.map(x => wpCard(x, !!M.focusKey && x.k === M.focusKey)).join('') + '</div><p class="empty" id="wpNone" hidden>' + LL('没有', 'No matches') + '</p>';
  }

  return { LL, J, MON, esc, BJ, heat, statusShort, lawsPage, lawPage, morePage, safetyPage, safetyList, incidentsPage, incidentPage, wpPage,
    /* 服务器拼其他页面时共用的小件（_dev/collector/mobile.js） */
    H: { ICO, regionTag, statusTag, extA, dynSub, lawSub, icTag, p2, WD, shareRow, fxLine } };
  }
});
