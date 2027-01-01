'use strict';
/**
 * 打开页面的第一帧（2026-12-30 FF1230）
 * 页面文件里写的初始状态是首页（没有顶栏、侧栏高亮首页）。原来每个页签都先按首页画出来，程序跑起来才切到要看的那页，
 * 整页往下跳一截，合规问答的侧栏还会再收一次。这里由服务器直接把这一页的框架写对：<body> 的 class、侧栏高亮、侧栏收没收起；
 * 脚本启动时按 <html data-ff> 接手（syncSection），第一次路由完成后去掉 ff。
 * bodyClass 与页面 syncSection 里的那几行 toggle 一致（测试 FF1230 逐页核对）。
 */
const FULL = ['home', 'attacks', 'mine', 'oversea'];
const LANGHEAD = ['experts', 'weekly', 'wp', 'safety', 'incidents', 'list', 'top10', 'guide', 'attacks', 'mine', 'calendar', 'penalty'];
function bodyClass(tab) {
  const c = [], add = (n, on) => { if (on) c.push(n); };
  add('on-langpage', /^(about|connect|wish)$/.test(tab));
  add('on-list', tab === 'list');
  add('on-board', /^(recboard|board|capboard|offboard|agentboard)$/.test(tab));
  add('on-experts', tab === 'experts');
  add('on-langhead', LANGHEAD.includes(tab));
  add('on-about', /^(about|connect|wish|health)$/.test(tab));
  add('on-home', tab === 'home');
  add('on-tab-home', tab === 'home');
  add('on-tab-attacks', tab === 'attacks');
  add('on-full', FULL.includes(tab));
  add('on-qa', tab === 'qa');
  return c.join(' ');
}
/* 侧栏收没收起存在读者浏览器里（问答页单独记），英文界面、法规库的地图收没收起（ff-mc）也是：都要在画出来之前定 */
const BOOT = "<script>(function(b,h){try{var L=localStorage,q=h.dataset.ff==='qa';if(q?L.getItem('qaSideOpen')!=='1':L.getItem('sideCollapsed')==='1')b.classList.add('side-collapsed');if(/[?&]lang=en(&|$)/.test(location.search)||(!/[?&]lang=/.test(location.search)&&L.getItem('aiss-board-lang')==='en'))h.classList.add('ff-en');if(L.getItem('lawMapClosed')==='1')h.classList.add('ff-mc')}catch(e){}})(document.body,document.documentElement)</script>";
/** head：到 <title> 为止的一段，mid：<title> 之后到 <body …>（含）。认不出来就原样返回，页面照旧能用 */
function apply(head, mid, tab) {
  tab = String(tab || 'home');
  if (tab === 'home' || !/^[a-z0-9]+$/.test(tab)) return { head, mid };
  const h2 = head.replace(/<html([^>]*?) class="pf-wait"/, (m, a) => '<html' + a + ' class="pf-wait ff" data-ff="' + tab + '"');
  const m2 = mid.replace(/<body class="on-home on-tab-home on-full"([^>]*)>$/, (m, a) => '<body class="' + bodyClass(tab) + '"' + a + '>');
  return h2 === head || m2 === mid ? { head, mid } : { head: h2, mid: m2 };
}
/* 侧栏里没有自己位置的页，高亮它的上级（同页面 TAB_PARENT；测试逐页核对） */
const PARENT = { board: 'recboard', capboard: 'recboard', offboard: 'recboard', agentboard: 'recboard', top10: 'list', guide: 'list', attacks: 'incidents', health: 'about', wish: 'about', calendar: 'timeline', penalty: 'analysis' };
/** <noscript> 之后的那一段：先放 BOOT（<noscript> 要紧跟 <body> 给爬虫看，所以不放在 <body> 后面），侧栏先高亮这一页（只管第一帧的样子，class ffa；真正的当前页仍由程序切） */
const OWN_EN = ['calendar', 'penalty'];   // 英文侧栏里有自己的位置（上级只有中文，EN0103）
const side = (tail, tab, en) => { if (tab === 'home') return tail; const own = en && OWN_EN.includes(tab);
  return BOOT + tail.replace(own ? '<div class="tab tab-hidden" data-tab="' + tab + '"' : '<div class="tab" data-tab="' + (PARENT[tab] || tab) + '"', m => m.replace('"tab', '"tab ffa')); };
module.exports = { apply, bodyClass, side, PARENT };
