'use strict';
/**
 * 首屏内容由服务器写好（2026-12-30 FF1230）
 * 电脑版页面原来要等 1 MB 左右的程序下载、跑完才写出第一条内容（安全动态约 1 秒、合规问答约 1.2–1.5 秒，这是在本机）。
 * 这里从页面程序里按名字取出那几个「只算不画」的函数（连同它们用到的），在服务器上跑一遍，把结果直接放进 HTML；
 * 浏览器里跑的是同一份代码，写出来的一样，接手时不重画、不跳动。
 * 任何一步出错都返回 null：页面照旧等程序画，不影响使用。
 */
const vm = require('vm');
const GL = require('../../mobile/glance.js');   // 法规详情的「一图看懂」：页面里内嵌的就是这一份（glance-sync.js 同步）
const ROOTS = ['scxBentoModel', 'scxBentoHtml', 'scxDockHtml', 'scxStatText', 'safetyMerged', 'dynHotTake', 'secText', 'boardPageName', 'isI18nTab', 'QA_KBD', 'BOARD_I18N',
  'lawBodyHtml', 'lawTitleUi', 'lawSubUi', 'LAW_STATUS_AT', 'LAW_EN', 'IC_EN', 'PN_D', 'PN_E', 'ivKey', 'ivBar', 'ivWishHtml', 'ivLawMore', 'ivIncMore', 'incHead', 'incBodyHtml', 'icPicHtml', 't', 'lcModel', 'lcHtml', 'LR',
  'qaTreeHtml', 'qaListHtml', 'qaArticle', 'qaRowsNow', 'qaCrumbHtml', 'qaSelName', 'qaOpenSet', 'icIdMap'];
/* 只在浏览器里用得着的几个（数据到了再重画）：不跟着取，换成空函数 */
const SKIP = ['lawModalRedraw', 'icEnLoad'];
const NEXT = /^(?:$|\/[/*]|(?:async|function|const|let|var|if|for|try|class)\b|[{(\[]|[A-Za-z_$][\w$.]*\s*[=(.[])/;
const QA_ROWS = 14;   // 题目列表首屏放得下的条数（1300 像素高的窗口约 12 条），其余等程序补上

/** 从页面程序里取出 roots 以及它们用到的全部顶层声明，按原来的先后拼成一段代码 */
function extract(code, roots, skip) {
  const L = code.split(/\r?\n/), at = new Map();
  L.forEach((s, i) => {
    const f = /^(?:async )?function\s+([\w$]+)/.exec(s);
    if (f) { if (!at.has(f[1])) at.set(f[1], i); return; }
    if (/^(?:const|let|var)\s/.test(s)) for (const m of s.matchAll(/(?:^(?:const|let|var)\s+|,\s*)([A-Za-z_$][\w$]*)\s*=(?!=|>)/g)) if (!at.has(m[1])) at.set(m[1], i);
  });
  /* 一条声明从第 i 行起，到下一条顶格写的语句之前；能解析就算取全 */
  const chunk = i => {
    let s = L[i];
    for (let j = i; j - i < 1500; s += '\n' + L[++j]) {
      const nx = L[j + 1];
      if (j > i && nx !== undefined && !NEXT.test(nx)) continue;   // 下一行不像新语句的开头，不用试
      try { new vm.Script(s); return s; } catch (e) { /* 还没到头 */ }
      if (nx === undefined) break;
    }
    throw new Error('取不全：' + L[i].slice(0, 60));
  };
  const out = new Map(), seen = new Set(skip || []), q = roots.slice();
  while (q.length) {
    const n = q.pop(); if (seen.has(n)) continue; seen.add(n);
    if (!at.has(n)) throw new Error('页面里没有 ' + n);
    const i = at.get(n); if (out.has(i)) continue;
    const c = chunk(i); out.set(i, c);
    const bare = c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:\\.|[^'\\\n])*'/g, "''");
    for (const m of bare.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)/g)) if (at.has(m[1]) && !seen.has(m[1])) q.push(m[1]);
  }
  return [...out].sort((a, b) => a[0] - b[0]).map(x => x[1]).join('\n');
}

/** code：页面程序；parts：拆出的页面数据（qa、inc）。opt：{ tabs: 侧栏里看得见的页签, hide: 隐藏的页签 }。返回 { safety, qa, title, item }，各自出错时返回 null */
function create(code, parts, log, opt) {
  const none = () => {}, el = { classList: { contains: () => false, add: none, remove: none, toggle: none }, dataset: {}, style: {} };
  const tabs = new Set((opt && opt.tabs) || []);
  const box = { GL, console: { log: none, warn: none, error: none }, setTimeout: none, clearTimeout: none, requestAnimationFrame: none, URL, URLSearchParams,
    location: { pathname: '/', search: '', hash: '', origin: '', href: '' }, history: {}, navigator: { language: 'zh-CN', userAgent: '' }, localStorage: { getItem: () => null, setItem: none },
    document: { documentElement: el, body: el, querySelector: s => { const m = /^\.tabs \.tab\[data-tab="([a-z0-9]+)"\]$/.exec(s); return m && tabs.has(m[1]) ? el : null; }, querySelectorAll: () => [], getElementById: () => null, addEventListener: none, createElement: () => ({ style: {}, classList: el.classList }) },
    matchMedia: () => ({ matches: false, addEventListener: none }), addEventListener: none, performance: { now: () => 0 }, AISS_CFG: { routes: true, public: true, hideTabs: (opt && opt.hide) || [] } };
  box.window = box; box.self = box;
  const C = vm.createContext(box), run = s => vm.runInContext(s, C, { timeout: 5000 });
  SKIP.forEach(n => { box[n] = none; });
  run(extract(code, ROOTS, SKIP));
  run('var __en = false; uiEn = function(){ return __en; }; boardLangIsEn = uiEn; EN_TZ = 480;');   // 英文首屏先按北京时间写，浏览器接手后按读者时区重画（EN0101）
  if (parts && parts.qa) { run(parts.qa); run('QA = (QA_SEED && QA_SEED.items) || []; QA_SHORT = (QA_SEED && QA_SEED.short) || {};'); }
  if (parts && parts.inc) { run(parts.inc); run('IC_ID = icIdMap();'); }
  if (parts && parts.law) run(parts.law);
  const setLang = en => run('__en = ' + (en ? 'true' : 'false') + '; boardLang = ' + (en ? "'en'" : "'zh'") + ';');
  const safe = (name, f) => { try { return f(); } catch (e) { if (log) log('首屏内容没有写进页面（' + name + '）：' + e.message); return null; } };
  /* 在同一次调用里算完就把数据放掉，不留在内存里 */
  const withData = (d, s) => { box.__d = d; try { return run(s); } finally { delete box.__d; } };
  return {
    /** 安全动态第一屏：{ html, stat, sig, img }。d = { safety, news, daily, week, thumbs }，与页面自己取的那几份数据相同 */
    safety: (d, en) => safe('安全动态', () => {
      setLang(en);
      if (!d.safety || !(d.safety.items || []).length || !d.week || !Array.isArray(d.week.safety)) return null;
      return withData(d, `(() => {
        DYN_RAW.safety = __d.safety.items; DYN_UPDATED.safety = __d.safety.updated || ''; DYN_GOV = (__d.news && __d.news.items) || []; dynHotTake(__d.daily || {});
        SCX.wk = __d.week; SCX.up = __en ? __d.up || null : null; DYN_DATA.safety = safetyMerged();
        SCX.lth = new Map(); Object.entries((__d.thumbs && __d.thumbs.items) || {}).forEach(([u, v]) => { if(v && v.src) SCX.lth.set(dynUrlKey(u), v); });
        const m = scxBentoModel(), stat = scxStatText(); SCX.bigVal = m.tn;
        const html = scxBentoHtml(m, false).replace('scx-tile scx-week', 'scx-tile scx-week on').replace(/<img /, '<img fetchpriority="high" '), dock = scxDockHtml(DYN_DATA.safety);
        DYN_RAW.safety = []; DYN_GOV = []; DYN_DATA.safety = []; SCX.wk = undefined; SCX.lth = null; SCX.up = undefined;
        return { html, dock: __en ? '' : dock, stat, sig: m.sig, img: (/<img [^>]*src="([^"]+)"/.exec(html) || [])[1] || '' };
      })()`);
    }),
    /** 合规问答第一屏：{ tree, list, art, crumb, name, i, n }。不带 slug 是全部题目 + 第一题；带 slug（/qa/<编号>）是那一题，列表留给程序（要滚到那一题的位置） */
    qa: slug => safe('合规问答', () => {
      setLang(false); box.__s = slug || '';
      return run(`(() => {
        if(!QA.length) return null;
        QS.sel = {k:'all', v:''}; QS.lv = ''; QS.kw = ''; QS.st = ''; qaOpenSet().clear(); QS.rows = qaRowsNow(); const x = __s ? QS.rows.find(r => r.slug === __s) : QS.rows[0]; if(!x) return null; QS.id = x.id; if(__s) qaOpenSet().add(x.reg);
        return { tree: qaTreeHtml(), list: __s ? '' : qaListHtml(QS.rows.slice(0, ${QA_ROWS}), ''), art: qaArticle(x), crumb: qaCrumbHtml(x), name: qaSelName(), i: QS.rows.indexOf(x) + 1, n: QS.rows.length };
      })()`);
    }),
    /** 法规、大事记的单条页（2027-01-01 IT0101）：{ key, title, sub, tl, sl, bar, wish, body, crumb }，都是可直接放进 HTML 的文字。
        d = { now, pen, lawsEn, incEn, thumb, chain }：罚则全文、两份人工英译（键 → 译文）、这一起的新闻小图、攻击手法（atlas.chain 的 HTML） */
    item: (kind, id, en, d) => safe('单条页 ' + kind + '/' + id, () => {
      setLang(en); box.__k = kind; box.__i = String(id);
      return withData(d, `(() => {
        const now = __d.now, h = x => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        LAWS.forEach(l => { const o = l.status0 || l.status, s = LAW_STATUS_AT(o, now); if(s !== o) l.status0 = o; else delete l.status0; l.status = s; });   // 状态按现在算：到生效日当天就变
        LAW_EN.data = __en ? __d.lawsEn : null; LAW_EN.ok1 = {}; IC_EN.data = __en ? __d.incEn : null; IC_EN.ok = new WeakMap(); PN_D = __en ? null : __d.pen || null; PN_E = __en ? __d.pen || null : null;
        try{
          let r;
          if(__k === 'law'){ const l = byId[__i]; if(!l || !LAW_DETAIL) return null;
            r = { title: h(lawTitleUi(l)), sub: h(lawSubUi(l)), tl: __en ? 'en' : 'zh-CN', sl: __en ? 'zh-CN' : 'en', bar: ivBar('law', ivLawMore()), body: lawBodyHtml(l, { now, tight: false }) };
          } else { const v = INCIDENTS.find(x => IC_ID.get(x) === __i); if(!v) return null; const t0 = incHead(v);
            r = { title: h(t0.title), sub: h(t0.sub), tl: t0.lang, sl: '', bar: ivBar('incidents', ivIncMore()), body: incBodyHtml(v, icPicHtml(v, __d.thumb), __d.chain) };
          }
          return Object.assign(r, { kind: __k, key: ivKey(__k, __i, __en, now, false), wish: ivWishHtml(__k, __i), crumb: h(t(__k === 'law' ? 'page.list' : 'page.incidents')) });
        } finally { LAW_EN.data = null; IC_EN.data = null; PN_D = null; PN_E = null; }
      })()`);
    }),
    /** 法规库「最近变化」日期轴（2027-01-01 LC0101）：{ m: 模型（手机版用）, html: 电脑版的 HTML }；没有可写的返回 null。d = { now, lr: law-review.json, cal: calendar.json } */
    lawChg: (d, en) => safe('最近变化', () => { setLang(en);
      return withData(d, `(() => { LR = __d.lr || null; LAW_EN.data = __en ? __d.lawsEn : null; LAW_EN.ok1 = {}; try{ const m = lcModel(__d.now, __d.cal); return m && { m, html: lcHtml(m) }; } finally { LR = null; LAW_EN.data = null; } })()`); }),
    /** 标题栏：{ name, sub, hint, dot }，都已是可直接放进 HTML 的文字 */
    title: (tab, en, fallback) => safe('标题 ' + tab, () => {
      setLang(en); box.__t = String(tab);
      return Object.assign({ name: '' }, run(`(() => { const i = isI18nTab(__t), s = secText(__t, i), d = /^·\\s*/.test(s.sub || ''), h = x => String(x || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
        return { name: i ? h(boardPageName(__t)) : '', sub: h(String(s.sub || '').replace(/^·\\s*/, '')), dot: d, hint: __t === 'qa' ? QA_KBD : h(s.hint) }; })()`));
    }),
  };
}

/** 把单条页（法规、大事记）放进 <body> 之后的那一段（2027-01-01 IT0101）。法规的内容放在详情弹窗的壳里，和程序接手后的结构一样：把弹窗的壳整个搬进 #ivBody。
    页面里的标题仍是 h2：给爬虫的 <noscript> 里已有 h1，程序接手时再换。找不到位置就原样返回。返回 { tail, ok } */
function intoItem(tail, r) {
  const no = { tail, ok: false }; if (!r) return no;
  let t = tail, body = r.body, hit = 0; const B = r.bar, rep = (re, f) => { t = t.replace(re, (...m) => { hit++; return f(...m); }); };
  if (r.kind === 'law') {
    let shell = null;
    t = t.replace(/(<div class="overlay" id="overlay"[^>]*>)\s*(<div class="modal"[^>]*>[\s\S]*?<div class="body" id="mBody"[^>]*>)\s*<\/div>\s*<\/div>(\s*<\/div>)/, (m, a, b, c) => { shell = b; return a + c; });
    if (!shell) return no; body = shell + body + '</div></div>';
  }
  rep(/<article class="iv" id="itemView" style="display:none">/, () => '<article class="iv ' + (r.kind === 'law' ? 'iv-law' : 'iv-ic') + '" id="itemView" data-ff="' + r.key + '">');
  rep(/(<a class="iv-back" id="ivBack") href="\/">[^<]*/, (m, a) => a + ' data-tab="' + B.tab + '" href="' + B.href + '">' + B.back);
  rep(/(id="ivPoster">)[^<]*/, (m, a) => a + B.poster); rep(/(id="ivCopy">)[^<]*/, (m, a) => a + B.copy);
  rep(/<h2 id="ivTitle" class="h1x">/, () => '<h2 id="ivTitle" class="h1x" lang="' + r.tl + '">' + r.title);
  rep(/<div class="iv-sub" id="ivSub">/, () => '<div class="iv-sub" id="ivSub"' + (r.sl ? ' lang="' + r.sl + '"' : '') + '>' + r.sub);
  rep(/<div id="ivBody">/, m => m + body); rep(/<div class="iv-more" id="ivMore">/, m => m + B.more); rep(/<div class="iv-wish" id="ivWish">/, m => m + r.wish);
  if (hit !== 9) return no;
  return { tail: t.replace(/(id="crumbCur"[^>]*>)[^<]*/, (m, a) => a + r.crumb), ok: true };
}
const put = (s, a, b) => { const i = s.indexOf(a); return i < 0 ? null : s.slice(0, i) + b + s.slice(i + a.length); };
/** 把首屏放进 <body> 之后的那一段；r = { title, safety, qa }，title.crumb 为真时面包屑也换成这个页名。找不到位置就原样返回。返回 { tail, ok } */
function into(tail, tab, r) {
  let t = tail, x;
  const show = id => put(t, '<div id="panel-' + id + '" style="display:none"', '<div id="panel-' + id + '" style="display:block"');
  if (r.title) {
    const T = r.title;
    x = t.replace(/(<h2 id="secTitle">)[^<]*(<\/h2><span class="sub)(" id="secSub">)[^<]*(<\/span><span class="hint" id="secHint">)[^<]*/, (m, a, b, c, d) => a + T.name + b + (T.dot ? ' dot' : '') + c + T.sub + d + T.hint);
    if (x === t) return { tail, ok: false }; t = x;
    if (T.crumb && T.name) t = t.replace(/(id="crumbCur"[^>]*>)[^<]*/, (m, a) => a + T.name);
  }
  if (tab === 'safety' && r.safety) {
    if (!(x = show('safety'))) return { tail, ok: false }; t = x;
    if (!(x = put(t, '<div class="scx-bento" id="scBento"></div>', '<div class="scx-bento ready ff0" id="scBento" data-ff="' + r.safety.sig.replace(/"/g, '') + '">' + r.safety.html + '</div>'))) return { tail, ok: false }; t = x;
    if (!(x = put(t, 'id="scDkc"></div>', 'id="scDkc">' + r.safety.dock + '</div>'))) return { tail, ok: false }; t = x;
    if (!(x = put(t, 'id="safetyTs"></span>', 'id="safetyTs">' + r.safety.stat + '</span>'))) return { tail, ok: false }; t = x;
  }
  if (tab === 'list' && r.chg) {   // 法规库：只先写日期轴，地图和卡片等程序
    if (!(x = show('list'))) return { tail, ok: false }; t = x;
    if (!(x = put(t, '<div class="lc" id="lawChg"></div>', '<div class="lc" id="lawChg">' + r.chg.html + '</div>'))) return { tail, ok: false }; t = x;
  }
  if (tab === 'qa' && r.qa) {
    const Q = r.qa, steps = [['<div class="qr" id="qr" data-st="loading">', '<div class="qr ff0" id="qr" data-st="" data-ff="1">'],
      ['aria-label="题库目录"></nav>', 'aria-label="题库目录">' + Q.tree + '</nav>'], ['<b id="qrMtN">全部问题</b>', '<b id="qrMtN">' + Q.name + '</b>'], ['<small id="qrMtC"></small>', '<small id="qrMtC">' + Q.n + ' 题</small>'],
      ['aria-label="题目"></ul>', 'aria-label="题目">' + Q.list + '</ul>'], ['id="qrCrumb"></div>', 'id="qrCrumb">' + Q.crumb + '</div>'], ['id="qrPos"></span>', 'id="qrPos">' + Q.i + ' / ' + Q.n + '</span>'],
      ['<section class="qr-mid"', '<section class="qr-mid more"'], ['<section class="qr-read"', '<section class="qr-read more"'], ['id="qrPrev" ', 'id="qrPrev" ' + (Q.i > 1 ? '' : 'disabled ')],
      ['id="qrArt" aria-labelledby="qrH"></article>', 'id="qrArt" aria-labelledby="qrH">' + Q.art + '</article>']];
    if (!(x = show('qa'))) return { tail, ok: false }; t = x;
    for (const [a, b] of steps) { if (!(x = put(t, a, b))) return { tail, ok: false }; t = x; }
  }
  return { tail: t, ok: true };
}
module.exports = { create, into, intoItem, extract, ROOTS };
