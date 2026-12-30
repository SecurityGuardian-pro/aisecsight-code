'use strict';
/**
 * 首屏内容由服务器写好（2026-12-30 FF1230）
 * 电脑版页面原来要等 1 MB 左右的程序下载、跑完才写出第一条内容（安全动态约 1 秒、合规问答约 1.2–1.5 秒，这是在本机）。
 * 这里从页面程序里按名字取出那几个「只算不画」的函数（连同它们用到的），在服务器上跑一遍，把结果直接放进 HTML；
 * 浏览器里跑的是同一份代码，写出来的一样，接手时不重画、不跳动。
 * 任何一步出错都返回 null：页面照旧等程序画，不影响使用。
 */
const vm = require('vm');
const ROOTS = ['scxBentoModel', 'scxBentoHtml', 'scxDockHtml', 'scxStatText', 'safetyMerged', 'dynHotTake', 'secText', 'boardPageName', 'isI18nTab', 'QA_KBD', 'BOARD_I18N',
  'qaTreeHtml', 'qaListHtml', 'qaArticle', 'qaRowsNow', 'qaCrumbHtml', 'qaSelName', 'qaOpenSet', 'icIdMap'];
const NEXT = /^(?:$|\/[/*]|(?:async|function|const|let|var|if|for|try|class)\b|[{(\[]|[A-Za-z_$][\w$.]*\s*[=(.[])/;
const QA_ROWS = 14;   // 题目列表首屏放得下的条数（1300 像素高的窗口约 12 条），其余等程序补上

/** 从页面程序里取出 roots 以及它们用到的全部顶层声明，按原来的先后拼成一段代码 */
function extract(code, roots) {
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
  const out = new Map(), seen = new Set(), q = roots.slice();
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

/** code：页面程序；parts：拆出的页面数据（qa、inc）。返回 { safety, qa, title }，各自出错时返回 null */
function create(code, parts, log) {
  const none = () => {}, el = { classList: { contains: () => false, add: none, remove: none, toggle: none }, dataset: {}, style: {} };
  const box = { console: { log: none, warn: none, error: none }, setTimeout: none, clearTimeout: none, requestAnimationFrame: none, URL, URLSearchParams,
    location: { pathname: '/', search: '', hash: '', origin: '', href: '' }, history: {}, navigator: { language: 'zh-CN', userAgent: '' }, localStorage: { getItem: () => null, setItem: none },
    document: { documentElement: el, body: el, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener: none, createElement: () => ({ style: {}, classList: el.classList }) },
    matchMedia: () => ({ matches: false, addEventListener: none }), addEventListener: none, performance: { now: () => 0 }, AISS_CFG: { routes: true } };
  box.window = box; box.self = box;
  const C = vm.createContext(box), run = s => vm.runInContext(s, C, { timeout: 5000 });
  run(extract(code, ROOTS));
  run('var __en = false; uiEn = function(){ return __en; }; boardLangIsEn = uiEn;');
  if (parts && parts.qa) { run(parts.qa); run('QA = (QA_SEED && QA_SEED.items) || []; QA_SHORT = (QA_SEED && QA_SEED.short) || {};'); }
  if (parts && parts.inc) { run(parts.inc); run('IC_ID = icIdMap();'); }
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
        SCX.wk = __d.week; DYN_DATA.safety = safetyMerged();
        SCX.lth = new Map(); Object.entries((__d.thumbs && __d.thumbs.items) || {}).forEach(([u, v]) => { if(v && v.src) SCX.lth.set(dynUrlKey(u), v); });
        const m = scxBentoModel(), stat = scxStatText(); SCX.bigVal = m.tn;
        const html = scxBentoHtml(m, false).replace('scx-tile scx-week', 'scx-tile scx-week on').replace(/<img /, '<img fetchpriority="high" '), dock = scxDockHtml(DYN_DATA.safety);
        DYN_RAW.safety = []; DYN_GOV = []; DYN_DATA.safety = []; SCX.wk = undefined; SCX.lth = null;
        return { html, dock, stat, sig: m.sig, img: (/<img [^>]*src="([^"]+)"/.exec(html) || [])[1] || '' };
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
    /** 标题栏：{ name, sub, hint, dot }，都已是可直接放进 HTML 的文字 */
    title: (tab, en, fallback) => safe('标题 ' + tab, () => {
      setLang(en); box.__t = String(tab);
      return Object.assign({ name: '' }, run(`(() => { const i = isI18nTab(__t), s = secText(__t, i), d = /^·\\s*/.test(s.sub || ''), h = x => String(x || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
        return { name: i ? h(boardPageName(__t)) : '', sub: h(String(s.sub || '').replace(/^·\\s*/, '')), dot: d, hint: __t === 'qa' ? QA_KBD : h(s.hint) }; })()`));
    }),
  };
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
module.exports = { create, into, extract, ROOTS };
