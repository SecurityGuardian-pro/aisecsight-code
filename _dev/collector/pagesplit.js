'use strict';
/**
 * 发页面时的拆分（server.js 用；单独成文件便于测试，见 _dev/test_collector.js「页面拆分」）。
 * 源文件 ai-law-explorer.html 不动、直接打开（file://）照常能用；任何一步拆不了就返回 null，server.js 退回整页内嵌。
 */
const crypto = require('crypto');

/* 页面数据拆分（2026-11-05，手机打开慢）：页面里 6 块大数据约占一半体积，首页用不到（地图除外）。发页面时把它们切出来放进 /page-data.js，
   页面里换成 let X = null（页面的 pageData() 启动时在后台加载、用到的入口等它到）。页面源文件不动：接口、SEO 与各脚本照旧按「const X = 」从源文件取。
   结尾：'\n};' / '\n];' 为多行字面量的收尾，'EOL' 为整段在一行。任何一块找不到、不唯一或解析不了就整页不拆（照旧内嵌） */
const PD_BLOCKS = [['SOURCES', '\n};'], ['LAW_DETAIL', '\n};'], ['INCIDENTS', '\n];'], ['MB_LOGOS', '\n};'], ['QA_SEED', 'EOL'], ['LM_MAP', 'EOL']];
/* 分份（2026-11-15 首次打开提速）：6 块按用途分成 5 份，/page-data-<份>.js；页面按入口只等要的那几份（AISS_CFG.pdParts / pdTab / pdItem）。
   整份 /page-data.js 仍保留，给部署前打开、还没刷新的旧页面用 */
const PD_PARTS = { law: ['SOURCES', 'LAW_DETAIL'], qa: ['QA_SEED'], inc: ['INCIDENTS'], map: ['LM_MAP'], logo: ['MB_LOGOS'] };
/* 各页签要的几份（页面脚本的切页签、进站与这里的预加载共用）。用法见页面脚本：law 详情与法规演进 / 关系用 LAW_DETAIL、SOURCES；
   问答页的题目带关联大事记；大事记卡片带问答题数；榜单只用图标。没列的页签（以后新加的）等全部，不会缺数据 */
const PD_TAB = { home: [], list: [], top10: [], guide: [], news: [], safety: [], wp: [], weekly: [], penalty: [], wish: [], about: [], connect: [], health: [],
  recboard: ['logo'], board: ['logo'], capboard: ['logo'], offboard: ['logo'], agentboard: ['logo'], qa: ['qa', 'inc'], incidents: ['inc', 'qa'],
  timeline: ['law', 'qa', 'inc'], calendar: ['law', 'qa', 'inc'], analysis: ['law'], graph: ['law'] };   // calendar：侧栏「合规日历」入口（2026-11-20），同法规演进
/* 单条内容页：法规详情只等法规数据（相关问答、相关大事记两节等数据到了再补，见页面 openModal）；问答带关联大事记；大事记卡片带问答题数 */
const PD_ITEM = { law: ['law'], qa: ['qa', 'inc'], incidents: ['inc', 'qa'] };
const PD_ALIAS = { calendar: 'timeline', agent: 'safety', vuln: 'safety', laws: 'list' };   // laws：法规与标准库的网址 /laws（2026-12-12 首页拆分）
function splitPageData(html, log = () => {}) {
  let bundle = '';
  const lits = {};
  for (const [name, close] of PD_BLOCKS) {
    const k = 'const ' + name + ' = ', a = html.indexOf(k);
    if (a < 0 || html.indexOf(k, a + k.length) >= 0) { log('页面数据拆分跳过：' + name + ' 找不到或不唯一'); return null; }
    let lit, end;
    if (close === 'EOL') { const e = html.indexOf('\n', a); if (e < 0) return null; lit = html.slice(a + k.length, e).replace(/;\s*$/, ''); end = e; }
    else { const b = html.indexOf(close, a); if (b < 0) return null; lit = html.slice(a + k.length, b + close.length - 1); end = b + close.length; }
    try { new Function('return ' + lit); } catch (e) { log('页面数据拆分跳过：' + name + ' 解析失败 ' + e.message); return null; }
    bundle += name + ' = ' + lit + ';\n';
    lits[name] = lit;
    html = html.slice(0, a) + 'let ' + name + ' = null;' + html.slice(end);
  }
  const parts = {};
  for (const [p, names] of Object.entries(PD_PARTS)) parts[p] = names.map(n => n + ' = ' + lits[n] + ';\n').join('');
  /* 首页法规卡片上的「合规问答 N 道」：服务器按内嵌问答算好，首页不用等问答数据（页面 qaCountOf 同一算法） */
  let qaN = null;
  try {
    const q = new Function('return ' + lits.QA_SEED)();
    qaN = {};
    ((q && q.items) || []).forEach(x => new Set([x.law, ...(x.laws || [])].filter(Boolean)).forEach(id => { qaN[id] = (qaN[id] || 0) + 1; }));
  } catch (e) { qaN = null; }
  return { html, bundle, parts, qaN };
}
/* 程序代码拆分（2026-11-15 首次打开提速）：页面末尾的内嵌脚本（约 450KB，压缩后约 130KB）切到 /page-app.js?v=页面版本，长期缓存；
   单条内容页、各页签共用一份，第二个页面不再重下。源文件只有一个 <script>（在 <body> 末尾）才拆；不是就照旧内嵌 */
function splitPageApp(html, log = () => {}) {
  const a = html.indexOf('<script>');
  if (a < 0 || html.lastIndexOf('<script', a - 1) >= 0) return null;
  const b = html.indexOf('</script>', a);
  if (b < 0 || html.indexOf('<script', b) >= 0) return null;
  const code = html.slice(a + 8, b);
  try { new Function(code); } catch (e) { log('程序代码拆分跳过：解析失败 ' + e.message); return null; }
  return { before: html.slice(0, a), code, after: html.slice(b + 9) };
}
/* 内嵌图片（2026-11-15 首次打开提速）：「关于」页的头像和公众号二维码是 base64 内嵌（源文件直接打开也能显示），约占页面压缩后 25KB、
   每个页面都带。发页面时换成 /page-img/<内容哈希>.<扩展名>（长期缓存）并延迟加载。只处理脚本之前的静态标记、2KB 以上的图 */
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
function splitPageImgs(html) {
  const s = html.indexOf('<script'), head = s < 0 ? html : html.slice(0, s), imgs = new Map();
  const out = head.replace(/(<img\b[^>]*?\s)src="data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)"/g, (m, pre, type, b64) => {
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 2048) return m;
    const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12) + '.' + IMG_EXT[type];
    imgs.set(name, { type, buf });
    /* 地址先放在 data-pimg，页面打开「关于」页（或每周要点用到二维码）时才设成 src（页面 pimg()）：
       只靠 loading="lazy" 不保险，不支持它的浏览器（旧版 iOS、部分内置浏览器）会在首页就下载（2026-11-15） */
    return pre + 'data-pimg="/page-img/' + name + '"' + (/\sloading=/.test(pre) ? '' : ' loading="lazy"') + (/\sdecoding=/.test(pre) ? '' : ' decoding="async"');
  });
  return { html: out + (s < 0 ? '' : html.slice(s)), imgs };
}
/* 版本对不上（部署前打开的旧页面在部署后才请求程序代码）：程序和页面标记可能对不上，先让页面重新载入一次拿新版；
   同一个标签页已经重载过还对不上，就照常运行新程序（不白屏） */
const appStale = ver => '/* 页面版本已更新：重新载入一次 */\nvar AISS_STALE=false;try{var k="aiss-reload-' + ver + '";if(!sessionStorage.getItem(k)){sessionStorage.setItem(k,"1");AISS_STALE=true;}}catch(e){}\n' +
  'if(AISS_STALE){location.reload();throw new Error("AISecSight: page updated, reloading");}\n';

module.exports = { PD_BLOCKS, PD_PARTS, PD_TAB, PD_ITEM, PD_ALIAS, IMG_EXT, splitPageData, splitPageApp, splitPageImgs, appStale };
