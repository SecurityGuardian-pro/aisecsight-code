/* AISecSight 法规详情「一图看懂」。
   关键日期时间线（带「今天」）+ 管谁 / 现在 / 最高罚三格。数据全部来自页面里已有的 LAW_DETAIL、LAWS 与 data/penalties.json，不新增人工维护。
   一份代码两处用：
   - 手机版：服务器写好 HTML（_dev/collector/mobile.js lawModel 调 build，mobile/render.js lawPage 调 html），页面上 /m/glance.js 只做交互（bind）；
   - 电脑版：法规详情（ai-law-explorer.html openModal）里内嵌同一份，由 node _dev/glance-sync.js 同步过去（样式 mobile/glance.css 同样同步到电脑版与 m.css），
     测试（_dev/test_collector.js）核对三处一致——改这里之后跑一次同步。
   build = 数据 → 模型，html = 模型 → HTML 字符串，cells = 只要下面三格（电脑版罚则数据晚到时重画），bind = 交互（点圆点、‹ ›、方向键），
   extra = 给某个日期加一句（电脑版合规日历数据到了以后补「同一天还有 N 部」） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GL = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAY = 864e5;
  /* 日期按北京时间；只有年月的（2027-08）按当月 15 日放 */
  const tOf = d => Date.parse((String(d).length === 7 ? d + '-15' : String(d).slice(0, 10)) + 'T00:00:00+08:00');
  const CUR = { CNY: '元', EUR: '欧元', USD: '美元', KRW: '韩元', BRL: '雷亚尔', CAD: '加元' };
  const fmt = (x, d) => { let t = x.toFixed(d); if (t.includes('.')) t = t.replace(/0+$/, '').replace(/\.$/, ''); return t; };
  const money = (v, cur) => (v >= 1e8 ? fmt(v / 1e8, 2) + ' 亿' : v >= 1e4 ? fmt(v / 1e4, 1) + ' 万' : String(v)) + (CUR[cur] || ' ' + (cur || ''));   // 同电脑版 pnMoney，单位前不空格（「3500 万欧元」）
  const statusShort = s => String(s || '').split(/[（(·]/)[0].trim().slice(0, 10) || '—';   // 同手机版 statusShort
  /* 阶段：同手机版 lawStage / 电脑版的四类状态。0 草案 1 已发布待生效 2 已生效 3 已失效或搁置 */
  const effTime = eff => { const m = String(eff || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/); return m ? Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1) - 8 * 36e5 : 0; };
  const stageOf = (l, now) => /失效|搁置|撤销|撤回|废止/.test(l.status || '') ? 3 : /征求意见|制定中|讨论稿|列入|审议/.test(l.status || '') ? 0 : (/未生效/.test(l.status || '') || effTime(l.eff) > now) ? 1 : 2;

  const ZH = {
    title: '一图看懂', today: '今天', who: '管谁', now: '现在', pen: '最高罚', steps: ['立法中', '已通过', '已生效'], lapsed: '已失效 / 搁置',
    sum: (n, f) => n + ' 个关键日期' + (f ? ' · 还有 ' + f + ' 个没到' : ' · 都已过去'),
    all: n => '列出全部 ' + n + ' 个日期', prev: '上一个日期', next: '下一个日期', axis: '关键日期时间线，左右方向键切换',
    eff: (st, d) => (st >= 2 ? '生效 ' : st === 1 ? '定于 ' : '') + d,
    rank: (r, n) => '固定金额上限 第 ' + r + ' / ' + n, rankTip: '在本站有罚款金额的法规里，按固定金额上限折算人民币排序（与处罚量化页同一口径，不含拟议）',
    penAll: n => '看全部 ' + n + ' 档罚则 ›', proposed: '拟议', one: '关键日期',
    rel: (diff, partial) => diff === 0 ? '今天' : diff > 0 ? (partial ? '约 ' + Math.max(1, Math.round(diff / 30.4)) + ' 个月后' : '还有 ' + diff + ' 天')
      : -diff < 31 ? -diff + ' 天前' : -diff < 365 ? Math.floor(-diff / 30.4) + ' 个月前' : fmt(-diff / 365, 1) + ' 年前',
    date: d => d.length === 7 ? d.slice(0, 4) + ' 年 ' + (+d.slice(5, 7)) + ' 月' : d,
  };
  const usD = d => { const m = /^(\d{4})-(\d\d)(?:-(\d\d))?$/.exec(d || ''); return m ? 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[m[2] - 1] + (m[3] ? ' ' + (+m[3]) + ', ' : ' ') + m[1] : String(d || ''); };   // 英文日期（EN0101）
  const EN = Object.assign({}, ZH, {
    title: 'At a glance', today: 'Today', who: 'Who it covers', now: 'Where it stands', steps: ['In progress', 'Passed', 'In force'], lapsed: 'Lapsed / shelved',
    sum: (n, f) => n + ' key dates' + (f ? ' · ' + f + ' still to come' : ' · all passed'),
    all: n => 'List all ' + n + ' dates', prev: 'Previous date', next: 'Next date', axis: 'Key-date timeline; use the arrow keys',
    eff: (st, d) => (st >= 2 ? 'In force ' : st === 1 ? 'Due ' : '') + usD(d), one: 'Key date',
    pen: 'Maximum penalty', proposed: 'Bill', penAll: n => n > 1 ? 'See all ' + n + ' penalty levels ›' : 'See the penalty ›',
    rank: (r, n) => 'No. ' + r + ' of ' + n + ' capped fines', rankTip: 'Laws with an overall cap on fines, ranked in US dollars. Bills and per-violation fines are left out.',
    rel: (diff, partial) => diff === 0 ? 'today' : diff > 0 ? (partial ? 'in about ' + Math.max(1, Math.round(diff / 30.4)) + ' months' : 'in ' + diff + (diff === 1 ? ' day' : ' days'))
      : -diff < 31 ? -diff + ' days ago' : -diff < 365 ? Math.floor(-diff / 30.4) + ' months ago' : fmt(-diff / 365, 1) + ' years ago',
    date: d => usD(d),
  });
  /* 英文罚则正文：法规详情（电脑版、手机版）和英文处罚页的展开部分共用。p = pen-en.js model 里的一部 */
  const penEn = p => '<p class="pe-s">' + esc(p.sum) + '</p><ul class="pe-t">' + p.t.map(t => '<li><p class="pe-v">' + esc(t.v) + '</p><p class="pe-f">' + esc(t.f) + '</p>' + (t.ind ? '<p class="pe-i"><b>Individuals:</b> ' + esc(t.ind) + '</p>' : '') +
    (t.art || t.u ? '<p class="pe-a">' + (t.u ? '<a href="' + esc(t.u) + '" target="_blank" rel="noopener">' + esc(t.art || 'Official text') + '</a>' : esc(t.art)) + (t.from ? ' · from ' + usD(t.from) : '') + '</p>' : '') + '</li>').join('') + '</ul><p class="pe-e"><b>Enforced by:</b> ' + esc(p.enf) + '</p>' + (p.chk ? '<p class="pe-e"><b>Checked against the official text:</b> ' + usD(p.chk) + '</p>' : '');
  /* 中国法规的一句背景（英文版，EN0103）：给不熟悉中国法律体系的读者讲清这份文件是哪一级、管不管罚。按文件种类写，不逐部写。
     依据：《立法法》（2023）第 32、99、101 条；《行政处罚法》（2021）第 16 条；国发〔2021〕26 号（部门规章罚款上限）；《标准化法》（2017）第 2、25 条 */
  const BG = [
    [/^法律草案/, 'A bill before the National People’s Congress Standing Committee. Bills there normally go through three readings before a vote, so the text can still change.'],
    [/^基础性法律|^法律$/, 'A national law, passed by the National People’s Congress Standing Committee. Laws rank above State Council regulations, department rules and local regulations.'],
    [/^行政法规/, 'An administrative regulation from the State Council, China’s cabinet. It ranks below national laws and above department rules and local regulations.'],
    [/^部门规章/, 'Departmental rules: binding rules from national ministries and regulators. They rank below laws and State Council regulations, and their own fines are normally limited to CNY 100,000, or CNY 200,000 where lives, health or financial security are harmed.'],
    [/经济特区法规/, 'A local regulation from Shenzhen’s legislature, made under its special economic zone powers. It applies only in Shenzhen and may depart from national law where authorized.'],
    [/^地方性法规/, 'A local regulation from a city legislature. It applies only in that city and ranks below national laws and State Council regulations.'],
    [/^部门公告/, 'A draft list from two ministries. Technology listed as “prohibited” may not be exported; technology listed as “restricted” needs a license first.'],
    [/^规范性文件/, 'A “normative document” from ministries. It ranks below laws and rules and cannot create penalties of its own; breaches are punished under other laws.'],
    [/^政策文件/, 'A policy document. It sets out what the government wants to promote and creates no penalties.'],
    [/^强制性国家标准/, 'A mandatory national standard (“GB”). Products and services that do not meet it may not be made, sold or provided in China.'],
    [/^推荐性国家标准/, 'A recommended national standard: the “/T” in “GB/T” means following it is encouraged, not required.'],
    [/^推荐性通信行业标准/, 'A recommended telecom-industry standard: the “/T” in “YD/T” means following it is encouraged, not required.'],
    [/征求意见稿/, 'A draft guide from TC260, China’s national cybersecurity standards committee. Such guides are voluntary, and the text can still change.'],
    [/^(治理框架|技术文件|网络安全标准实践指南)/, 'Guidance from TC260, China’s national cybersecurity standards committee. It is voluntary and is not a law.'],
    [/^伦理规范/, 'Ethical guidelines from a national expert committee. They are not a law and carry no penalties.'],
  ];
  const bgEn = l => { const x = l && l.group === 'cn' && BG.find(b => b[0].test(l.type || '')); return x ? '<p class="gl-bg"><b>How this fits in China’s legal system</b>' + esc(x[1]) + '</p>' : ''; };
  const ICON = {
    who: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 19.5c.6-3.3 3-5.2 6-5.2s5.4 1.9 6 5.2"/><path d="M15.5 5.2a3 3 0 0 1 0 5.6M18 14.6c1.6.7 2.6 2.4 3 4.9"/></svg>',
    now: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    pen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M7 20h10M5 8h14M5 8l-2.5 5.5a2.6 2.6 0 0 0 5 0L5 8zm14 0-2.5 5.5a2.6 2.6 0 0 0 5 0L19 8z"/></svg>',
  };
  /* 适用对象里的角色词加粗（扫一眼就看到「管谁」） */
  const ROLE = /(服务提供者|提供者|部署者|开发者|运营者|使用者|进口商|分销商|雇主|处理者|平台)/g;

  /**
   * o：{ law: LAWS 里的一条, detail: LAW_DETAIL[id], pen: penalties.json（可空）, today: 'YYYY-MM-DD'（北京时间）,
   *      en: 英文模式, enDetail: 英文的 detail（日期说明与适用对象，与中文逐条对应）, statusUi: 显示用的状态（英文模式传英文） }
   */
  function build(o) {
    const l = o.law, D = o.detail || {}, E = o.en ? (o.enDetail || null) : null, today = o.today, now = tOf(today);
    const dates = (D.dates || []).map((x, i) => ({ d: String(x.d || ''), e: E && E.dates && E.dates[i] ? E.dates[i] : x.e }))
      .filter(x => /^\d{4}-\d{2}/.test(x.d)).map(x => Object.assign(x, { fut: x.d > today })).sort((a, b) => tOf(a.d) - tOf(b.d));
    let pen = null;
    const Q = o.en && o.pen && (o.pen.laws || []).find(x => x.id === l.id && x.t);   // 英文罚则（2027-01-01 EN0103，_dev/collector/pen-en.js 的 model）
    if (Q) {
      const cap = (o.pen.laws || []).filter(x => x.g === 'cap' && !x.prop && !x.skip && x.usd).map(x => ({ id: x.id, v: x.usd })).sort((a, b) => b.v - a.v), me = cap.find(x => x.id === l.id);
      pen = { head: Q.max, sub: [Q.per, Q.or].filter(Boolean).join(' · '), text: Q.sum, amt: Q.g !== 'none', cny: Q.usdT ? 'about ' + Q.usdT : '', n: Q.t.length, proposed: Q.prop,
        rank: me ? cap.filter(x => x.v > me.v).length + 1 : 0, of: cap.length, vals: me ? cap.map(x => x.v) : [] };
    }
    const P = !o.en && o.pen && (o.pen.laws || []).find(x => x.id === l.id);
    if (P) {
      const m = P.max_summary || {}, text = String(m.text || ''), rates = (o.pen.fx || {}).rates || {};
      const ranked = (o.pen.laws || []).filter(x => !x.proposed && x.max_summary && x.max_summary.max_amount != null && rates[x.max_summary.currency])
        .map(x => ({ id: x.id, v: x.max_summary.max_amount * rates[x.max_summary.currency] })).sort((a, b) => b.v - a.v);
      const me = ranked.find(x => x.id === l.id);
      let head, sub;
      if (m.max_amount != null) {
        head = money(m.max_amount, m.currency);
        const pre = (text.match(/^([^：:，；]{2,14})[：:]/) || [])[1] || '';
        /* 「每次 / 每项 / 每名…」取最高金额所在的那一句（美国州法常见：一般违规按次、另一档按受影响的人） */
        const v = m.max_amount, nt = text.replace(/(\d),(?=\d{3})/g, '$1'), cands = [String(v), fmt(v / 1e4, 1) + ' 万', fmt(v / 1e4, 1) + '万', fmt(v / 1e8, 2) + ' 亿'];
        const clause = nt.split(/[；;]/).find(s => cands.some(a => s.includes(a))) || nt;
        let per = ((clause.match(/(每[次项名日][^最，；（(\d]{0,8})最高/) || [])[1] || (clause.match(/每[次项名日][^，；（(\d]{0,8}/) || [])[0] || '').trim();
        if (/^每[次项]$/.test(per)) per += '违规';
        sub = [m.turnover_pct ? '或营业额 ' + m.turnover_pct + '%' : '', per, pre].filter(Boolean).slice(0, 2).join(' · ');
      } else {   // 没有固定金额：取第一句（「本办法自身无罚款」「标准自身无处罚」等），其余作小字
        const k = text.search(/[，；。]/);
        head = k > 0 && k <= 14 ? text.slice(0, k) : '无固定罚款金额'; sub = k > 0 && k <= 14 ? text.slice(k + 1) : text;
      }
      const cny = m.max_amount != null && m.currency !== 'CNY' && rates[m.currency] ? '≈ ' + money(Math.round(m.max_amount * rates[m.currency]), 'CNY') : '';
      pen = { head, sub, text, amt: m.max_amount != null, cny, n: (P.tiers || []).length, proposed: !!P.proposed,
        rank: me ? ranked.filter(x => x.v > me.v).length + 1 : 0, of: ranked.length, vals: me ? ranked.map(x => Math.round(x.v)) : [] };
    }
    const scope = E && E.scope ? E.scope : (D.scope || '');
    /* 阶段条只给立法（法律、法规与规章）：标准、指南、政策、国际文件的「已发布」就是现行状态，画「草案 → 生效」反而对不上 */
    const leg = /^(法律|法规与规章)$/.test(l.kind || '');
    /* 阶段按中文状态判断；显示用 statusUi（电脑版英文模式传英文状态，只取括号、「·」前那段） */
    const stUi = o.statusUi || l.status || '', short = o.en ? (String(stUi).split(/[（(·;]/)[0].trim() || '—') : statusShort(stUi);
    return { id: l.id, dates, today, stage: stageOf(l, now), leg, status: stUi, short, eff: l.eff && l.eff !== '—' ? String(l.eff).slice(0, 10) : '', scope, pen, en: !!o.en };
  }

  /* 时间线位置（百分比）：按真实时间排，太挤的往两边推开（至少 gap），「今天」也算一个点，保证先后顺序不乱；年份刻度按推开后的位置插值 */
  function layout(G, m) {
    const pad = m ? 5 : 3.5, gap = m ? 4.6 : 2.4, labGap = m ? 10.5 : 6.5, nowGap = m ? 6 : 3;
    const pts = G.dates.map((x, i) => ({ t: tOf(x.d), i }));
    const same = G.dates.findIndex(x => x.d === G.today);
    if (same < 0) pts.push({ t: tOf(G.today), i: -1 });
    pts.sort((a, b) => a.t - b.t || (a.i < 0 ? 1 : b.i < 0 ? -1 : a.i - b.i));
    let t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    const minSpan = 240 * DAY;
    if (t1 - t0 < minSpan) { const c = (t0 + t1) / 2; t0 = c - minSpan / 2; t1 = c + minSpan / 2; }
    const W = 100 - 2 * pad, P = pts.map(p => pad + (p.t - t0) / (t1 - t0) * W);
    for (let k = 1; k < P.length; k++) P[k] = Math.max(P[k], P[k - 1] + gap);
    if (P[P.length - 1] > 100 - pad) { P[P.length - 1] = 100 - pad; for (let k = P.length - 2; k >= 0; k--) P[k] = Math.min(P[k], P[k + 1] - gap); }
    if (P[0] < pad) for (let k = 0; k < P.length; k++) P[k] = pad + k * W / (P.length - 1);
    const posAt = t => {
      if (t <= pts[0].t) return P[0];
      for (let k = 1; k < pts.length; k++) if (t <= pts[k].t) { const a = pts[k - 1].t, b = pts[k].t; return b === a ? P[k] : P[k - 1] + (P[k] - P[k - 1]) * (t - a) / (b - a); }
      return P[P.length - 1];
    };
    const yOf = t => new Date(t + 8 * 36e5).getUTCFullYear();
    const ys = [{ y: yOf(pts[0].t), p: P[0], first: true }];
    for (let y = ys[0].y + 1; y <= yOf(pts[pts.length - 1].t); y++) ys.push({ y, p: posAt(Date.parse(y + '-01-01T00:00:00+08:00')) });
    const at = new Array(G.dates.length); pts.forEach((p, k) => { if (p.i >= 0) at[p.i] = P[k]; });
    const todayP = same >= 0 ? at[same] : P[pts.findIndex(p => p.i < 0)];
    /* 年份标签：彼此至少隔 labGap；落在「今天」正下方的不写（会被看成今天是那一年） */
    const years = []; ys.forEach(y => { if (Math.abs(y.p - todayP) >= nowGap && (!years.length || y.p - years[years.length - 1].p >= labGap)) years.push(y); });
    return { at, today: todayP, years };
  }

  /**
   * opt：{ m: 手机版, tight: 电脑版窄屏（时间线按手机的间距排）, penHref: 「看全部罚则」跳到的锚点（默认 #pen，页内滚动）,
   *        extra: { d: 'YYYY-MM-DD'（同 LAW_DETAIL 的日期写法）, html: 选中这个日期时说明下面加的一句（如「同一天还有 N 部」） } }
   */
  function html(G, opt) {
    opt = opt || {};
    const m = !!opt.m, L = G.en ? EN : ZH, n = G.dates.length, nf = G.dates.filter(x => x.fut).length, X = opt.extra && opt.extra.html ? opt.extra : null;
    let sel = G.dates.findIndex(x => x.fut); if (sel < 0) sel = n - 1;   // 默认选下一个日期；都过去了就选最近的一个
    const rel = x => L.rel(Math.round((tOf(x.d) - tOf(G.today)) / DAY), x.d.length === 7);
    const xOn = x => !!(X && X.d === x.d);
    let h = '<section class="gl' + (m ? ' m' : '') + '" data-gl aria-label="' + esc(L.title) + '"><div class="gl-hd"><span class="gl-ttl">' + esc(L.title) + '</span>' +
      (n > 1 ? '<span class="gl-sum">' + esc(L.sum(n, nf)) + '</span>' : '') + '</div>';
    if (n >= 2) {
      const Y = layout(G, m || !!opt.tight), s = G.dates[sel];
      h += '<div class="gl-tl"><div class="gl-ax" role="group" aria-label="' + esc(L.axis) + '"><i class="gl-base"></i><i class="gl-done" style="width:' + Y.today.toFixed(2) + '%"></i>' +
        Y.years.map(y => '<span class="gl-yr" style="left:' + y.p.toFixed(2) + '%">' + y.y + '</span>').join('') +
        '<span class="gl-now" style="left:' + Y.today.toFixed(2) + '%"><em>' + esc(L.today) + '</em></span>' +
        G.dates.map((x, i) => '<button type="button" class="gl-dot' + (x.fut ? ' fut' : '') + (i === sel ? ' on' : '') + '" style="left:' + Y.at[i].toFixed(2) + '%" data-i="' + i + '" data-t="' + esc(x.d) + '"' + (xOn(x) ? ' data-x="1"' : '') +
          ' data-d="' + esc(L.date(x.d)) + '" data-r="' + esc(rel(x)) + '" data-e="' + esc(x.e) + '" aria-pressed="' + (i === sel) + '" tabindex="' + (i === sel ? 0 : -1) + '"' +
          ' aria-label="' + esc(L.date(x.d) + '，' + rel(x) + '：' + x.e) + '"></button>').join('') + '</div>' +
        '<div class="gl-cap"><button type="button" class="gl-nav" data-k="-1" aria-label="' + esc(L.prev) + '"' + (sel === 0 ? ' disabled' : '') + '>‹</button>' +
        '<div class="gl-ct" aria-live="polite"><div class="gl-cd"><b>' + esc(L.date(s.d)) + '</b><em' + (s.fut ? ' class="fut"' : '') + '>' + esc(rel(s)) + '</em><span class="gl-ix">' + (sel + 1) + ' / ' + n + '</span></div><p>' + esc(s.e) + '</p>' +
        '<div class="gl-x"' + (xOn(s) ? '' : ' hidden') + '>' + (X ? X.html : '') + '</div></div>' +
        '<button type="button" class="gl-nav" data-k="1" aria-label="' + esc(L.next) + '"' + (sel === n - 1 ? ' disabled' : '') + '>›</button></div>' +
        '<details class="gl-all"><summary>' + esc(L.all(n)) + '</summary><ol>' + G.dates.map((x, i) => '<li' + (x.fut ? ' class="fut"' : '') + ' data-i="' + i + '"><b>' + esc(L.date(x.d)) + '</b><span>' + esc(x.e) + '</span></li>').join('') + '</ol></details></div>';
    } else if (n === 1) {
      const x = G.dates[0];
      h += '<p class="gl-one" data-t="' + esc(x.d) + '"><span>' + esc(L.one) + '</span><b>' + esc(L.date(x.d)) + '</b><em' + (x.fut ? ' class="fut"' : '') + '>' + esc(rel(x)) + '</em>' + esc(x.e) +
        '<span class="gl-x"' + (xOn(x) ? '' : ' hidden') + '>' + (xOn(x) ? X.html : '') + '</span></p>';
    }
    return h + cells(G, opt) + '</section>';
  }

  /* 三格：没有适用对象或没有罚则数据的就少一格（不写「未收录」占位） */
  function cells(G, opt) {
    opt = opt || {};
    const L = G.en ? EN : ZH, cs = [];
    if (G.scope) cs.push('<div class="gl-c gl-who"><div class="gl-k">' + ICON.who + esc(L.who) + '</div><p>' + (G.en ? esc(G.scope) : esc(G.scope).replace(ROLE, '<b>$1</b>')) + '</p></div>');
    const st = G.stage, steps = G.leg && st < 3;
    cs.push('<div class="gl-c gl-stage st' + st + '" title="' + esc(G.status) + '"><div class="gl-k">' + ICON.now + esc(L.now) + '</div>' +
      (steps ? '<ol class="gl-st">' + L.steps.map((t, k) => '<li' + (k < st ? ' class="done"' : k === st ? ' class="cur"' : '') + '>' + esc(t) + '</li>').join('') + '</ol>' : '') +
      '<b class="gl-v">' + esc(st === 3 && !G.short ? L.lapsed : G.short) + '</b>' +
      (G.eff ? '<small>' + esc(L.eff(st, G.eff)) + '</small>' : '') + '</div>');
    const p = G.pen;
    if (p) {
      const lv = p.vals.map(v => Math.log10(Math.max(v, 1))), lo = Math.min.apply(null, lv), hi = Math.max.apply(null, lv);
      const bars = p.rank ? '<div class="gl-rk" title="' + esc(L.rankTip) + '"><span class="gl-bars" aria-hidden="true">' + lv.map((v, k) => '<i' + (k === p.rank - 1 ? ' class="me"' : '') + ' style="height:' + (18 + 82 * (hi > lo ? (v - lo) / (hi - lo) : 1)).toFixed(0) + '%"></i>').join('') + '</span>' +
        '<small>' + esc(L.rank(p.rank, p.of)) + (p.cny ? ' · ' + esc(p.cny) : '') + '</small></div>' : '';
      cs.push('<div class="gl-c gl-pen" title="' + esc(p.text) + '"><div class="gl-k">' + ICON.pen + esc(L.pen) + (p.proposed ? '<span class="gl-tag">' + esc(L.proposed) + '</span>' : '') + '</div>' +
        '<b class="gl-v' + (p.amt ? '' : ' none') + '">' + esc(p.head) + '</b>' + (p.sub ? '<small class="gl-ps">' + esc(p.sub) + '</small>' : '') + bars +
        (p.n ? '<a class="gl-go" href="' + esc(opt.penHref || '#pen') + '">' + esc(L.penAll(p.n)) + '</a>' : '') + '</div>');
    }
    return '<div class="gl-cells c' + cs.length + (G.scope ? '' : ' nowho') + '">' + cs.join('') + '</div>';
  }

  /* 给某个日期加一句（d 对不上任何日期、或 h 为空时清掉）；选中那个日期时显示 */
  function extra(root, d, h) {
    (root || document).querySelectorAll('.gl[data-gl]').forEach(g => {
      const one = g.querySelector('.gl-one'), x = g.querySelector('.gl-x'); if (!x) return;
      x.innerHTML = h || '';
      if (one) { x.hidden = !(h && one.dataset.t === d); return; }
      g.querySelectorAll('.gl-dot').forEach(b => { if (h && b.dataset.t === d) b.setAttribute('data-x', '1'); else b.removeAttribute('data-x'); });
      const on = g.querySelector('.gl-dot.on'); x.hidden = !(h && on && on.hasAttribute('data-x'));
    });
  }

  /* 交互：点圆点或「‹ ›」换一个日期；电脑上鼠标移到圆点上就换；方向键在圆点之间移动（只有选中的那个在 Tab 顺序里）；点「全部日期」里的一行也换。
     「看全部 N 档罚则」在页内滚到处罚条款（不改网址，电脑版的网址另有用处） */
  function bind(root) {
    (root || document).querySelectorAll('.gl[data-gl]:not([data-b])').forEach(g => {
      g.setAttribute('data-b', '1');
      g.addEventListener('click', e => {
        const a = e.target.closest('a.gl-go'), href = a && a.getAttribute('href') || '';
        const t = href.charAt(0) === '#' && document.getElementById(href.slice(1)); if (!t) return;
        e.preventDefault();
        t.scrollIntoView({ block: 'start', behavior: window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
      const dots = Array.prototype.slice.call(g.querySelectorAll('.gl-dot')); if (!dots.length) return;
      const cap = g.querySelector('.gl-cap'), navs = cap.querySelectorAll('.gl-nav'), gx = cap.querySelector('.gl-x');
      let cur = Math.max(0, dots.findIndex(d => d.classList.contains('on')));
      const set = (i, focus) => {
        i = Math.max(0, Math.min(dots.length - 1, i));
        if (i !== cur) {
          const a = dots[cur], b = dots[i];
          a.classList.remove('on'); a.setAttribute('aria-pressed', 'false'); a.tabIndex = -1;
          b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); b.tabIndex = 0; cur = i;
          cap.querySelector('.gl-cd b').textContent = b.dataset.d;
          const em = cap.querySelector('.gl-cd em'); em.textContent = b.dataset.r; em.className = b.classList.contains('fut') ? 'fut' : '';
          cap.querySelector('.gl-ix').textContent = (i + 1) + ' / ' + dots.length;
          cap.querySelector('.gl-ct p').textContent = b.dataset.e;
          if (gx) gx.hidden = !(b.hasAttribute('data-x') && gx.innerHTML);
          navs[0].disabled = i === 0; navs[1].disabled = i === dots.length - 1;
        }
        if (focus) dots[cur].focus();
      };
      g.addEventListener('click', e => {
        const d = e.target.closest('.gl-dot'); if (d) return set(+d.dataset.i);
        const nv = e.target.closest('.gl-nav'); if (nv) return set(cur + (+nv.dataset.k));
        const li = e.target.closest('.gl-all li[data-i]'); if (li) set(+li.dataset.i);
      });
      if (window.matchMedia && matchMedia('(hover:hover) and (pointer:fine)').matches) dots.forEach(d => d.addEventListener('mouseenter', () => set(+d.dataset.i)));
      g.querySelector('.gl-ax').addEventListener('keydown', e => {
        const k = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (k) { e.preventDefault(); set(cur + k, true); }
        else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); set(e.key === 'Home' ? 0 : dots.length - 1, true); }
      });
    });
  }

  return { build, html, cells, bind, extra, layout, penEn, bgEn };
});
