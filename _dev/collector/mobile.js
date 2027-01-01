/**
 * 手机版：判断这次请求给不给手机版、把数据整理成手机版要的样子、组装整页。
 *
 * 开关：环境变量 MOBILE
 *   off（默认）  不给手机版，和以前完全一样
 *   preview      只有带 ?m=1 打开过（记在 cookie aiss_m=1）才给手机版，普通读者不受影响；?m=0 退出
 *   on           手机（按设备类型：手机给手机版，平板、电脑给电脑版）给手机版；?m=0 / ?m=1 可以切换，浏览器记住（cookie aiss_m）
 * 只有中文：?lang=en 一律给电脑版。手机版有：首页（今日）、法规库 /laws（十大 /top10 = /laws?t=top10）、法规详情 /law/<id>、合规日历 /calendar、
 * 合规问答 /qa 与 /qa/<编号>、安全动态 /safety（/agent、/vuln）、大事记 /incidents 与 /incidents/<编号>、白皮书 /wp、四个榜、海外观点 /experts（含 /experts/p/、/experts/u/）、
 * 每周要点 /weekly 与 /weekly/<编号>、许愿池 /wish、关于 /about、更多 /more。
 * 其余页面（法规演进、处罚量化、源健康；法规关系 2026-12-24 起有手机版，关系对照表 ?s=rel 除外）照旧给电脑版（Agent 接入 2026-12-04 起有手机版），页面右下角加「回到手机版」（deskBack）。
 *
 * 内容只维护一份：法规、十大、详情、来源、大事记取自 ai-law-explorer.html（api.loadLaws），问答取自 data/qa-data.json，
 * 今日看点取自 data/daily.json，与电脑版同源。页面内容由 mobile/render.js 生成（服务器与手机页面共用）。
 */
'use strict';
const ED = require('./endate');   // 英文日期（EN0101）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const MDIR = path.join(ROOT, 'mobile');
const R = require(path.join(MDIR, 'render.js'));
const GL = require(path.join(MDIR, 'glance.js'));   // 法规详情「一图看懂」（2026-12-03，与电脑版同一份）
const MODE = /^(preview|on)$/i.test(process.env.MOBILE || '') ? process.env.MOBILE.toLowerCase() : 'off';

/* ---------- 给不给手机版 ---------- */
/** 手机（不含平板）：带 Mobi / iPhone / iPod / Windows Phone；iPad、Android 平板（没有 Mobile 字样）、电脑都不算 */
const isPhone = ua => /Mobi|iPhone|iPod|Windows Phone/i.test(ua || '') && !/iPad|Tablet/i.test(ua || '');
/* 搜索引擎与 AI 爬虫（2026-12-19 GE1219）：开关 on 时和手机一样拿手机版（页面小、h1 与正文在前面），名单在 seo.js（AI_BOTS + SEARCH_BOTS） */
const { isCrawler } = require('./seo');
const cookieOf = req => { const m = /(?:^|;\s*)aiss_m=([01])(?:;|$)/.exec(String(req.headers.cookie || '')); return m ? m[1] : ''; };
/** sp：这次请求的查询参数（URLSearchParams） */
/* 英文手机版（2026-12-26 EN1226b）：这些页有真正的英文手机版，其余英文页仍是电脑版页面（≤900px 布局，EN1226）。
   爬虫看英文页 2027-01-01 起也给手机版（EN0101，同中文 GE1219：页面小、h1 与正文在前面；原来给电脑版） */
const EN_PATH = /^\/(?:laws\/?|top10|law\/[^/]+|safety|incidents(?:\/[^/]+)?|experts(?:\/[pu]\/[^/]+\/?)?|mine|attacks|more|wp|recboard|board|capboard|offboard|agentboard|weekly(?:\/[^/]+)?|about|connect|wish|guide|calendar|penalty)?$/;
/* 只有中文、又有手机版的页（2026-12-27 EN1227）：英文模式下手机也给手机版，页首写明只有中文；原来给的是电脑版缩窄的样子 */
const ZH_ONLY = /^\/(?:qa(?:\/[^/]+)?|analysis|oversea)$/;
const EN_KINDS = ['today', 'laws', 'law', 'safety', 'incidents', 'incident', 'experts', 'xp', 'mine', 'attacks', 'more', 'wp', 'board', 'weekly', 'about', 'connect', 'wish', 'guide', 'calendar', 'penalty'];
/* 手机上的英文电脑版页面（白皮书、榜单、每周要点等，server.js deskPill 插入）：点到有英文手机版的页时整页打开，不在电脑版页面里切换。
   本来就在这些路径上的（手机版生成失败、临时给了电脑版）不装，免得来回跳；load 之后才装，不碰页面开场自己的切换 */
const MEN_JS = '<script>addEventListener("load",function(){var R=' + EN_PATH + ',P={home:"/",list:"/laws",top10:"/top10",safety:"/safety",news:"/safety?tag=gov",incidents:"/incidents",experts:"/experts",mine:"/mine",attacks:"/attacks",wp:"/wp",recboard:"/recboard",board:"/board",capboard:"/capboard",offboard:"/offboard",agentboard:"/agentboard",weekly:"/weekly",about:"/about",connect:"/connect",wish:"/wish",guide:"/guide",calendar:"/calendar",penalty:"/penalty"};' +
  'if(!matchMedia("(max-width:900px)").matches||R.test(location.pathname))return;function go(u){u=new URL(u,location.origin);u.searchParams.set("lang","en");location.href=u.pathname+u.search+u.hash}' +
  'addEventListener("click",function(e){var t=e.target,b,a,u="";if(!t||!t.closest||e.ctrlKey||e.metaKey||e.shiftKey)return;if(b=t.closest(".tabs .tab[data-tab]"))u=P[b.dataset.tab];else if(t.closest("#mnav [data-g=more]"))u="/more";else if(t.closest("#mFind"))u="/laws";' +
  'else if((a=t.closest("a[href]"))&&a.origin===location.origin&&a.target!=="_blank"&&!a.hasAttribute("download")&&R.test(a.pathname)&&!/[?&]m=0/.test(a.search))u=a.pathname+a.search+a.hash;if(u){e.preventDefault();e.stopImmediatePropagation();go(u)}},true);' +
  'window.openModal=function(i){go("/law/"+encodeURIComponent(i))};window.ivIncident=function(i){go("/incidents/"+encodeURIComponent(i))}})</script>';
const pathOf = req => String((req && req.url) || '').split(/[?#]/)[0];
function want(req, sp, mode) {
  mode = mode || MODE;
  if (mode === 'off') return false;
  if (sp.get('lang') === 'en' && !(EN_PATH.test(pathOf(req)) || ZH_ONLY.test(pathOf(req)))) return false;
  if (sp.get('pc') === '1') return false;   // 这一次看电脑版（如榜单的完整内容），不改记住的选择
  const q = sp.get('m'), c = q === '1' || q === '0' ? q : cookieOf(req);
  if (c === '0') return false;
  if (c === '1') return true;
  const ua = req.headers['user-agent'];
  return mode === 'on' && (isPhone(ua) || isCrawler(ua));   // 爬虫：2026-12-19 GE1219；英文、?pc=1、?m=0 与 cookie 照样在前面
}
/** ?m=1 / ?m=0：记住选择 30 天（关掉开关时不写） */
function cookieHeader(sp, secure, mode) {
  mode = mode || MODE;
  const q = sp.get('m');
  if (mode === 'off' || (q !== '1' && q !== '0')) return null;
  return 'aiss_m=' + q + '; Path=/; Max-Age=' + 30 * 86400 + '; SameSite=Lax; HttpOnly' + (secure ? '; Secure' : '');
}

/* ---------- 打开的网址没写语言时给哪一版----------
   浏览器语言里一种中文都没有的读者，直接给英文版（302 到同一页的 ?lang=en）；点「中文」就记住（cookie aiss_lang=zh，一年），以后一律中文，点 EN 同理记成 en。
   只管有英文版的页面、真正打开页面的请求；搜索引擎、AI 爬虫、各种预览与抓取程序、没写语言的程序都不动，照旧是中文网址给中文。
   浏览器语言里有中文的（如 en-US, zh-CN）照旧给中文 */
const langCk = req => (/(?:^|;\s*)aiss_lang=(zh|en)(?:;|$)/.exec(String(req.headers.cookie || '')) || [])[1] || '';
const PROG = /bot\b|spider|crawl|slurp|preview|facebookexternalhit|embedly|curl|wget|python|java\/|go-http|node-fetch|axios|okhttp|feed|rss|monitor|lighthouse/i;
function toEn(req, sp) {
  if (sp.has('lang') || !EN_PATH.test(pathOf(req))) return false;
  const h = req.headers, ua = String(h['user-agent'] || ''), mode = h['sec-fetch-mode'];
  if (!/^Mozilla\//.test(ua) || isCrawler(ua) || PROG.test(ua) || (mode && mode !== 'navigate')) return false;
  const ck = langCk(req); if (ck) return ck === 'en';
  const l = String(h['accept-language'] || '').split(',').map(x => x.split(';')[0].trim()).filter(x => /^[a-z]{2,3}(?:-|$)/i.test(x));
  return l.length > 0 && !l.some(x => /^(?:zh|yue|cmn)\b/i.test(x));
}
/** 网址写明 ?lang=zh（手机版「中文」按钮、没有脚本时也能用）：记住 */
const langCookie = (sp, secure) => sp.get('lang') === 'zh' ? 'aiss_lang=zh; Path=/; Max-Age=31536000; SameSite=Lax' + (secure ? '; Secure' : '') : null;

/* ---------- 文件：样式写进页面；程序代码带内容版本号，版本对上长期缓存 ---------- */
const minify = require('./minify');
const FILES = { 'm.css': 'text/css; charset=utf-8', 'm.js': 'text/javascript; charset=utf-8', 'render.js': 'text/javascript; charset=utf-8', 'glance.js': 'text/javascript; charset=utf-8',
};
for (const t of ['home', 'mine', 'attacks', 'oversea', 'penalty']) { FILES['pg-' + t + '.js'] = FILES['m.js']; FILES['pg-' + t + '.css'] = FILES['m.css']; }
FILES['mine-logos.svg'] = 'image/svg+xml; charset=utf-8';   // 和我有关：工具 logo（2026-12-25）
FILES['pg-graph-en.js'] = FILES['m.js'];   // 首页、和我有关、攻击手法地图：电脑版也引用（2026-12-25 P31225）   // glance.js：法规详情「一图看懂」的交互（只在法规详情页引用）
const FC = {};
function file(name) {
  if (!FILES[name]) return null;
  const f = path.join(MDIR, name), st = fs.statSync(f), c = FC[name], ms = minify.stamp();
  if (c && c.at === st.mtimeMs && c.size === st.size && c.ms === ms) return c;
  const raw = fs.readFileSync(f), buf = /\.(js|css)$/.test(name) ? Buffer.from(minify.of(raw.toString('utf8')), 'utf8') : raw;   // 有压缩版就发压缩版（2026-12-26 PF1226，_dev/min-build.js），raw 是原文
  return (FC[name] = { at: st.mtimeMs, size: st.size, ms, raw, buf, type: FILES[name], ver: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10) });
}
const pg = t => { const f = path.join(MDIR, 'pg-' + t + '.js'), v = file('pg-' + t + '.js').ver; if (PGM[t] !== v) { delete require.cache[require.resolve(f)]; PGM[t] = v; } return require(f); }, PGM = {};   // 三页的 render()；文件换了就重新读
const fileUrl = name => '/m/' + name + '?v=' + deskFile(name).ver;
/* 样式按页取：m.css 里 /*@页 页*\/ 标记之前是各页共用的，标记之后那一段只写进列出的那几页（问答、日历等各页专用的样式不进其他页） */
const PG_KIND = { today: 'home', mine: 'mine', attacks: 'attacks', oversea: 'oversea', penalty: 'penalty' };
const CSS_SEG = /^\/\*@([a-z ]+)\*\/$/m;
const cssSegs = name => name === 'm.css' ? file(name).raw.toString('utf8').split(CSS_SEG).filter((x, i) => i % 2 === 0) : [file(name).raw.toString('utf8')];   // 压缩时按同样的切法，一段一段压
const CSSK = { ver: '', base: '', parts: [], by: {} };
/* 手机版只用七级字号：12 标签、13 辅助、15 正文、17 标题、20 页名、24 数字、32 大数。
   m.css 里直接写这七个数；首页、和我有关、攻击手法、出海合规（pg-*.css）和法规图解（glance.css）与电脑版共用，源文件不动，发给手机时在这里换算 */
const SIZES = [12, 13, 15, 17, 20, 24, 32];
const sizeTo = n => n < 12 ? 12 : n <= 13 ? (n === 12 ? 12 : 13) : n <= 15 ? 15 : n <= 17 ? 17 : n <= 21 ? 20 : n <= 27 ? 24 : n <= 34 ? 32 : n;
const FS_RE = /(font(?:-size)?:(?:[^;{}"\/]*?[\s:])?)(\d+(?:\.\d+)?)px/g;
const seven = css => css.replace(FS_RE, (m, a, n) => a + sizeTo(+n) + 'px');
/* 电脑版七级：12 标签、13 辅助与表格、15 正文、18 标题、22 大标题、28 页名、40 封面；52 以上是大数字，不动。
   页面样式里直接写这几个数；pg-*.css 与手机版共用，源文件不动，发给电脑版时在这里换算（首页、攻击手法排得密，14 归 13，其余归 15） */
const DESK = [12, 13, 15, 18, 22, 28, 40];
const deskTo = (n, dense) => n <= 12.5 ? 12 : n <= 13.5 ? 13 : n < 15 ? (dense ? 13 : 15) : n < 17 ? 15 : n < 20 ? 18 : n < 26 ? 22 : n < 34 ? 28 : n < 50 ? 40 : n;
const DKC = {};
function deskFile(name) {
  const f = file(name); if (!f || !/^pg-.*\.css$/.test(name)) return f;
  const c = DKC[name]; if (c && c.src === f.ver) return c;
  const buf = Buffer.from(f.buf.toString('utf8').replace(FS_RE, (m, a, n) => a + deskTo(+n, /home|attacks/.test(name)) + 'px'), 'utf8');
  return (DKC[name] = Object.assign({}, f, { src: f.ver, buf, ver: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10) }));
}
const PGC = {};
const pgCss = name => { const f = file(name), c = PGC[name]; return c && c.ver === f.ver ? c.css : (PGC[name] = { ver: f.ver, css: seven(f.buf.toString('utf8')) }).css; };
function cssFor(kind) {
  const f = file('m.css'), ck = f.at + '|' + f.size + '|' + f.ms;
  if (CSSK.ver !== ck) {
    const seg = f.raw.toString('utf8').split(CSS_SEG).map((x, i) => i % 2 ? x : seven(minify.of(x))), parts = [];
    for (let i = 1; i < seg.length; i += 2) parts.push({ keys: seg[i].trim().split(/\s+/), css: seg[i + 1] });
    Object.assign(CSSK, { ver: ck, base: seg[0], parts, by: {} });
  }
  if (PG_KIND[kind]) return CSSK.base + CSSK.parts.filter(p => p.keys.includes(kind)).map(p => p.css).join('') + pgCss('pg-' + PG_KIND[kind] + '.css');
  return CSSK.by[kind] || (CSSK.by[kind] = CSSK.base + CSSK.parts.filter(p => p.keys.includes(kind)).map(p => p.css).join(''));
}

/* ---------- 英文手机版的数据（2026-12-26 EN1226b）：法规、大事记用人工英译（data/laws-en.json、incidents-en.json），和电脑版一样要指纹对得上才用
   （中文改了、英文没跟上的那部分照旧显示中文）；c.lawsEn / c.incEn 由 server.js mobileCtx 给。lawFnv 在下面海外观点一节 ---------- */
const RR = c => c && c.en ? R.en : R;
const LX = c => c.en ? (z, e) => e : z => z;   // 这一页的语言（EN1227）
const hasZh = s => /[\u4e00-\u9fff]/.test(String(s || ''));
const enC = { law1: new WeakMap(), law2: new WeakMap(), inc: new WeakMap() };
const fit = (map, e, sig) => { let r = map.get(e); if (r === undefined) { r = !!sig(); map.set(e, r); } return r ? e : null; };
const sig1 = (c, l) => lawFnv(JSON.stringify([l.type, l.status0 || l.status, l.authority, l.risk, l.desc, l.points || [], (l.ms || []).map(m => [m.t, m.s || '']), l.aiNote || '', ((c.L.top10 || []).find(t => t.id === l.id) || {}).why || '']));
const sig2 = (c, id) => { const x = (c.L.detail || {})[id], s = (c.L.sources || {})[id]; return lawFnv(JSON.stringify([x ? [(x.dates || []).map(e => [e.d, e.e]), x.scope || '', x.duties || []] : null, s ? [(s.links || []).map(k => k.t), (s.quotes || []).map(q => [q.art, q.txt || '', q.zh || '']), s.note || ''] : null])); };
/** 一部法规的英文：{ a 卡片字段, b 详情字段 }，没有或对不上的是 null */
function lawE(c, l) {
  const e = c.en && c.lawsEn && c.lawsEn.items && c.lawsEn.items[l.id]; if (!e) return { a: null, b: null };
  return { a: fit(enC.law1, e, () => e.h1 === sig1(c, l)), b: fit(enC.law2, e, () => e.h2 === sig2(c, l.id)) };
}
const lawEnum = (c, k, v) => (c.en && c.lawsEn && c.lawsEn.enum && c.lawsEn.enum[k] && c.lawsEn.enum[k][v]) || v;
const lawNm = (c, l) => c.en ? l.en || l.name : l.name;
function incE(c, id, v) {
  const e = c.en && c.incEn && c.incEn.items && c.incEn.items[id]; if (!e) return null;
  return fit(enC.inc, e, () => e.h === lawFnv(JSON.stringify([v.t, v.s, (v.src || []).map(x => x.t), v.x || null, v.note || ''])));
}
const IC_REG_EN = { '国际': 'International', '中国': 'China', '中国香港': 'Hong Kong, China', '美国': 'United States', '英国': 'United Kingdom', '韩国': 'South Korea', '澳大利亚': 'Australia', '瑞士': 'Switzerland', '加拿大': 'Canada' };   // 同页面 IC_REG_EN（测试核对）
/** 英文分享图（ogcard.js）用的英译：法规、大事记，指纹对不上返回 null（仍画中文版） */
function posterEn(kind, it, c) {
  if (kind === 'law') { const e = lawE(c, it).a; return e ? { e, name: it.en || it.name, region: lawEnum(c, 'region', it.region), kind: lawEnum(c, 'kind', it.kind) } : null; }
  const e = incE(c, it._id, it); return e ? { e, region: IC_REG_EN[it.reg] || it.reg } : null;
}
/** 单条页英文版的标题、描述、结构化数据、分享卡片用（seo.itemHead，2027-01-01 EN0101）：人工英译指纹对得上才有，对不上返回 null。
    c = { en: true, L, lawsEn, incEn }；b = 法规详情字段（对不上是 null） */
function itemEn(kind, it, c) { const p = posterEn(kind, it, c); return p && (kind === 'law' ? Object.assign({ b: lawE(c, it).b }, p) : Object.assign({ name: p.e.t }, p)); }
/** 报道来源的英文名：来源表 → 本来就是英文的照用 → 网站域名 */
const srcT = (s, u) => { const n = (require('./aigen').srcEn(s) || String(s || '')).replace(/\s*[（(](X|Bluesky|LinkedIn)[）)]$/, ' on $1').replace(/，经\s*/, ' via '); return hasZh(n) && u ? host(u) || n : n; };

/* ---------- 数据整理 ---------- */
const strip = s => String(s == null ? '' : s).replace(/<[^>]+>/g, '');
const lapsed = l => /失效|搁置|撤销|撤回|废止/.test(l.status || '');   // 同页面 lawStage 的 @lapsed：默认不显示、不计入
const bjDay = t => new Date((t == null ? Date.now() : new Date(t).getTime()) + 8 * 36e5).toISOString().slice(0, 10);
const whyHead = why => (String(why || '').match(/^<b>([^<]*?)：?<\/b>/) || [])[1] || '';
/* 每周要点的分类标签（同页面每周要点）：事件 / 漏洞、治理、安全动态的类型 */
const wkLabel = x => x.kind === 'incident' ? (x.label || '事件') : x.kind === 'gov' ? '治理' : x.label === '研究' ? '研究' : (x.type && x.type !== '漏洞与事件' ? x.type : '安全');

/* ---------- 安全动态（含并入的治理动态）：分组与治理条目的筛选规则照电脑版（ai-law-explorer.html 的 sGroup、govShown、govHot、govKept、safetyMerged），
   改规则两处都要改 ---------- */
const { hlUrlKey } = require('./daily');
const GOV_TYPE = '治理与监管';
const SAFETY_GROUP = { '越狱与对抗': '模型安全与评估', '对齐与可控': '模型安全与评估', '模型安全': '模型安全与评估', '红队与评估': '模型安全与评估' };
const sGroup = t => !t ? '模型安全与评估' : (t === GOV_TYPE || t === '智能体安全' || t === '漏洞与事件') ? t : t === '数据隐私' ? '漏洞与事件' : (SAFETY_GROUP[t] || '模型安全与评估');
const GOV_DAYS = 7, GOV_MIN_SCORE = 65, GOV_ACTION_MIN = 55;
const GOV_ACTOR_RE = /总检察长|检察长|法院|法官|监管机构|监管部门|国会|议会|参议院|众议院|州长|总统|特朗普|白宫|政府|部长|委员会|美国|英国|欧盟|中国|日本|韩国|印度|\b(attorney general|court|judge|regulators?|congress|parliament|senate|governor|president|white house|government|ministry|commission)\b/i;
const GOV_ACT_RE = /设立|成立|组建|签署|审理|裁定|判决|起诉|宣布|反对|批准|叫停|调查|处罚|罚款|\b(establish(es|ed)?|creat(es|ed)|sign(s|ed)|rul(es|ed|ing)|sue[sd]?|hears?|hearing|approv(es|ed)|ban(s|ned)?|block(s|ed)|investigat\w*|fine[sd]|oppos(es|ed))\b/i;
const GOV_KEEP = [];   // 同页面 GOV_KEEP
const govAction = i => { const t = (i.title || '') + ' ' + (i.titleZh || ''); return GOV_ACTOR_RE.test(t) && GOV_ACT_RE.test(t); };
const govShown = i => i.tier === 'gov' || !!i.selected || (typeof i.score === 'number' && (i.score >= GOV_MIN_SCORE || (i.score >= GOV_ACTION_MIN && govAction(i))));
const govKept = i => GOV_KEEP.some(u => String(i.url || '').includes(u));
const dynUrls = i => [i.url, i.aihotUrl || (i.links && i.links.aihot)].concat((Array.isArray(i.also) ? i.also : []).map(a => a && (a.url || (typeof a === 'string' ? a : '')))).filter(Boolean);
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
/* 另有报道按时间从新到旧（2026-12-08，同电脑版「另外 N 家也报道了」）：没有时间的放最后；手机版只列 6 家，就是最新的 6 家，来源数仍按全部算 */
const alsoTs = a => { const t = Date.parse(a && a.date); return Number.isFinite(t) ? t : -Infinity; };
const alsoByTime = arr => (Array.isArray(arr) ? arr : []).map((a, i) => [a, i]).sort((x, y) => (alsoTs(y[0]) - alsoTs(x[0])) || (x[1] - y[1])).map(x => x[0]);
/* AI 生成（2026-12-09，见 aigen.js）：事件综述 ai = { t 标题, p 各句（出处 + 正文，短写法）, lt 最新进展 { d, s }, n 报道篇数, at 生成时间, g AIGC 标识 }；
   相关法规 al = { laws: [{ id, name, why }]（法规库里有的才列）, note, g }。有 al 时不再列关键词关联的 laws。
   手机只有中文：出处用 ai-brief.js line() 的中文短写法，不做悬停 */
const AIB = require('./ai-brief');
function aiOf(i, law, en) {
  const b = i.aiBrief && AIB.packOk(i.aiBrief) ? i.aiBrief : null, l = i.aiLaws && i.aiLaws.at ? i.aiLaws : null;
  /* 一句 = { t 正文, c 出处 }：出处放句尾小字（2026-12-28 RD1228，原来每句都以「据某某报道，」开头，看不出是综述） */
  const say = p => { const x = en ? AIB.line(b, p, 'en', r => require('./aigen').srcEn(r.source)) : AIB.line(b, p, 'zh'); return { t: x.text, c: x.cite.replace(/(，|:\s*)$/, '') }; };
  return {
    ai: b ? { t: en ? b.titleEn || b.title : b.title, p: b.points.map(say), lt: b.latest ? Object.assign({ d: b.latest.date || '' }, say(b.latest)) : null, n: b.n || b.refs.length, at: b.at || '', g: JSON.stringify(AIB.aigc(i.url, b.at)) } : null,
    al: l ? { laws: (l.ids || []).map((id, k) => law && law.has(id) ? { id, name: lawNm({ en }, law.get(id)), why: en ? '' : (l.why || [])[k] || '' } : null).filter(Boolean), note: (en ? l.noteEn : l.note) || '', g: JSON.stringify(AIB.aigc(i.url, l.at)) } : null,
  };
}
const LCK = require('./linkcheck'), OUT = require('./outline'), cnNo = u => LCK.cnMaybe(u || '');
/** 国内能打开的其他报道（同电脑版 cnAlt）：原文打不开时多给一个按钮，中文来源优先 */
const cnAlt = i => { const a = alsoByTime(i.also).filter(x => x && /^https?:/.test(x.url || '') && !cnNo(x.url)); return a.find(x => hasZh(x.source || '')) || a[0] || null; };
function safetyCard(i, c) {
  const en = !!c.en, law = c.I && c.I.law, also = Array.isArray(i.also) ? i.also : [], now = Date.now(), A = aiOf(i, law, en);
  /* 展开后那行「N 个来源 · 推荐度」用：sc 推荐度、n 报道家数（本条 + 全部另有报道） */
  const sc = typeof i.score === 'number' ? i.score : null;
  const o = { sc, sb: sc != null && i.scoreBy === 'benchmark' ? 'benchmark' : '', n: 1 + also.length, k: i.url, url: i.url, t: i.titleZh || i.title, tr: !!(i.titleZh || i.summaryZh), pick: !!i.selected, tier: /^(gov|org|media)$/.test(i.tier || '') ? i.tier : '', en: i.titleZh && i.title !== i.titleZh ? i.title : '',
    src: (i.source && typeof i.source === 'object' ? i.source.name : i.source) || host(i.url), date: i.date || i.publishedAt || i.discoveredAt, g: sGroup(i.type),
    x: [i.type || i.tag, (Array.isArray(i.models) ? i.models : []).join(' ')].filter(Boolean).join(' '),   // 搜索也看类别全称与模型（同电脑版 filterDyn），不显示
    sum: strip(i.summaryZh || i.summary || ''), reason: strip(i.reason || ''),
    also: alsoByTime(i.also).filter(a => a && /^https?:\/\//.test(a.url || '')).slice(0, 6).map(a => ({ n: a.source || host(a.url), u: a.url, t: strip((en ? a.titleEn : a.titleZh) || a.title || ''), d: a.date || '', tr: !!(en ? a.titleEn && hasZh(a.title) : a.titleZh) })),
    laws: A.al ? [] : (Array.isArray(i.related) ? i.related : []).filter(id => law && law.has(id)).map(id => ({ id, name: law.get(id).name })),
    ai: A.ai, al: A.al, fx: fxOf(i, en) };
  /* 真正的原文地址、国内可能打不开、国内能打开的其他报道、内容概述（2026-12-30 OV1230） */
  if (i.go) o.go = i.go;
  if (cnNo(i.go || i.url)) { o.cn = 1; const a = cnAlt(i); if (a) o.alt = { u: a.url, n: a.source || host(a.url) }; }
  if (!en && !A.ai && OUT.ok(i.outline)) o.ou = { t: i.outline.zh.join(''), g: JSON.stringify(AIB.aigc(i.url, i.outline.at)) };
  /* 英文（同电脑版 scxCardHtml、scxMoreHtml）：英文原文直接用；中文原文用译文并标明；还没有译文的照旧是中文 */
  if (en) {
    const zo = hasZh(i.title), rs = i.reasonEn || (hasZh(i.reason) ? '' : i.reason);
    Object.assign(o, { t: i.titleEn || i.title, tr: zo && (i.titleEn || i.summaryEn) ? (i.enBy === 'manual' ? 'h' : 'm') : '', en: i.titleZh || (i.titleEn ? i.title : ''), srcT: srcT(o.src, i.url),
      sum: strip(i.summaryEn || (hasZh(i.summary) ? '' : i.summary) || ''), reason: strip(rs || ''), ...(o.alt ? { alt: { u: o.alt.u, n: srcT(o.alt.n, o.alt.u) } } : {}), laws: o.laws.map(l => ({ id: l.id, name: lawNm(c, law.get(l.id)) })), also: o.also.map(a => Object.assign(a, { nT: srcT(a.n, a.u) })) });
    /* EN0102：卡片上只放第一句；中文原文另有英文报道的，标题、来源、链接用英文那篇；lo = 只有中文来源 */
    const alt = ED.enAlt(i); if (alt) Object.assign(o, { t: alt.title, tr: '', src: alt.source || host(alt.url), srcT: srcT(alt.source, alt.url), go: alt.url });
    Object.assign(o, { one: ED.enOne(o.ai ? o.ai.p[0].t : o.sum), lo: ED.enLocal(i) ? 1 : 0 });
  }
  return o;
}
/* 漏洞「怎么办」（2026-12-23，见 vulnfix.js）：手机只有中文，取 fix.zh = { s 单行, l 链接, b 受影响版本, n 说明, m 其余漏洞 }；没有的老卡片为 null */
const fxOf = (i, en) => { const z = i && i.fix && (en ? i.fix.en && ED.enWalk(JSON.parse(JSON.stringify(i.fix.en))) : i.fix.zh); return z && z.s ? { s: z.s, l: (z.l || []).filter(x => x && /^https?:\/\//.test(x.u || '')), b: z.b || [], n: z.n || '', m: (z.m || []).filter(y => y && y.s).map(y => ({ s: y.s, l: (y.l || []).filter(x => x && /^https?:\/\//.test(x.u || '')), b: y.b || [], n: y.n || '' })) } : null; };
const govHotOf = daily => { const hot = new Set(((daily && daily.hot) || []).flatMap(x => [x.url, x.link && x.link.url]).filter(Boolean)); return i => hot.has(i.url) || (i.also || []).some(a => a && hot.has(a.url)); };
const byDate = (a, b) => new Date(b.date) - new Date(a.date), byDateEn = (a, b) => { const x = bjDay(a.date), y = bjDay(b.date); return x === y ? (ED.enLocal(a) - ED.enLocal(b)) || byDate(a, b) : x < y ? 1 : -1; };   // 英文版同一天里国际新闻在前（EN0102）
const oldestOf = a => a.reduce((m, x) => !m || new Date(x.date) < new Date(m) ? x.date : m, '');
const tally = cards => { const n = { all: cards.length, gov: 0, agent: 0, vuln: 0, model: 0 }; cards.forEach(x => { n[{ '治理与监管': 'gov', '智能体安全': 'agent', '漏洞与事件': 'vuln' }[x.g] || 'model']++; }); return n; };
/**
 * 安全动态页。c：{ safety（model-safety-data.json）, news（ai-news-data.json）, daily, item（?item=）, tag（?tag= 或 /agent、/vuln）, I, L }
 *   当前列表 = 安全动态全部 + 治理动态里近 7 天、没并入安全动态、又满足门槛（或在今日看点里、人工保留）的；按 ?item= 点进来的这条一定列出（同 safetyMerged）
 */
function safetyModel(c) {
  const now = Date.now(), cut = now - GOV_DAYS * 864e5, today = bjDay(now);
  const S = (c.safety && c.safety.items) || [], N = (c.news && c.news.items) || [];
  const seen = new Set(); S.forEach(i => { if (i.url) seen.add(i.url); (i.also || []).forEach(a => { if (a && a.url) seen.add(a.url); }); });
  const fk = c.item ? hlUrlKey(c.item) : '', focused = i => !!fk && dynUrls(i).some(u => hlUrlKey(u) === fk);
  const govHot = govHotOf(c.daily);
  const gov = N.filter(i => !i.inSafety && !seen.has(i.url) && (focused(i) || (new Date(i.date).getTime() >= cut && (govShown(i) || govHot(i) || govKept(i))))).map(i => Object.assign({}, i, { type: GOV_TYPE }));
  /* 定位（同电脑版 focusDynItem / focusArchItem 与 daily.hlCards 的顺序，2026-12-02）：原文就是这个网址的卡片（当前列表 → 往期）→
     把它记作另有报道的卡片（当前列表 → 往期）。在往期里的（列表最多 40 条，新条目进来后其余的移到往期）单独钉在列表上方（pin）；
     今日看点、Agent 接口给的往期条目链接都会到这里 */
  const own = i => !!fk && hlUrlKey(i.url) === fk;
  const all = (c.week ? weekAll(S.concat(gov), c, now, focused) : S.concat(gov)).sort(c.en ? byDateEn : byDate), SA = (c.sarch && c.sarch.items) || [], NA = (c.narch && c.narch.items) || [];
  let f = fk ? all.find(own) : null, pinIt = null;
  if (fk && !f) {
    pinIt = SA.find(own) || ((x => x && Object.assign({}, x, { type: GOV_TYPE }))(NA.find(own)));
    if (!pinIt) f = all.find(focused);
    if (!pinIt && !f) pinIt = SA.find(focused) || ((x => x && Object.assign({}, x, { type: GOV_TYPE }))(NA.find(focused)));
  }
  /* c.first：先出这么多条，其余的打开后由 m.js 接上（/m/safety-more.json?week=1），免得首屏变慢；点进来的这条一定在先出的里面 */
  const cutN = c.first && all.length > c.first ? Math.max(c.first, f ? all.indexOf(f) + 1 : 0) : all.length, rest = all.length - cutN;
  const items = all.slice(0, cutN).map(i => safetyCard(i, c)), pin = pinIt ? safetyCard(pinIt, c) : null;
    return { today, items, pin, focusKey: f ? f.url : pin ? pin.k : '', tag: /^(gov|agent|vuln|model)$/.test(c.tag || '') ? c.tag : '', head: safetyHead(S, c, now),
    counts: tally(rest ? all.map(i => ({ g: sGroup(i.type) })) : items), rest, more: !!c.hasArchive, oldest: !items.length ? '' : rest ? items[items.length - 1].date : oldestOf(items) };
}
/** 近 7 个北京日的全部条目：当前列表 + 被新条目挤到往期的，去重；更早的不列。规则同电脑版 scxWeekFill */
function weekAll(base, c, now, focused) {
  const today = bjDay(now), from = bjDay(now - 6 * 864e5), inWeek = i => { const k = i.date ? bjDay(i.date) : ''; return k >= from && k <= today; };
  const SA = (c.sarch && c.sarch.items) || [], NA = (c.narch && c.narch.items) || [];
  if (!SA.length && !NA.length) return base;
  const have = new Set(base.flatMap(dynUrls).map(hlUrlKey)), out = [], govHot = govHotOf(c.daily);
  const add = i => { const ks = dynUrls(i).map(hlUrlKey); if (!i.url || !inWeek(i) || ks.some(k => have.has(k))) return; ks.forEach(k => have.add(k)); out.push(i); };
  SA.forEach(add);
  NA.filter(i => !i.inSafety && (govShown(i) || govHot(i) || govKept(i))).forEach(i => add(Object.assign({}, i, { type: GOV_TYPE })));
  const cur = base.filter(i => inWeek(i) || (focused && focused(i)));
  return (cur.length + out.length < 10 ? base : cur).concat(out);   // 采集停了、近 7 天没几条时，不去掉更早的，免得列表空着
}
/**
 * 今日头条：只从安全类条目里选（没有才退回全部）；按今日看点的顺序，同一件事最早一篇报道在北京时间今天的才算；
 * 今天还没有的退回近 24 小时推荐度最高的（标「近 24 小时」）；再没有取最新一条（标「最新」）。
 * 配图同电脑版 scxLeadVis：data/safety-thumbs.json 里这条任一网址的原图，没有就纯文字
 */
function safetyHead(S, c, now) {
  let data = S.filter(i => sGroup(i.type) !== GOV_TYPE); if (!data.length) data = S;
  if (!data.length) return null;
  const ts = i => { const t = new Date(i.date).getTime(); return isNaN(t) ? 0 : t; };
  const first = i => (i.also || []).reduce((t, a) => { const x = new Date(a && a.date).getTime(); return x > 0 && x < t ? x : t; }, ts(i) || Infinity);
  const today = bjDay(now), isToday = t => isFinite(t) && bjDay(t) === today;
  /* 论文、收购、汇总稿、评论、产品发布不当头条（ld -1），真实事件与漏洞优先（ld 1）；一条合适的都没有才退回全部（2026-12-24 HL1224，见 lead-rule.js） */
  { const ok = data.filter(i => i.ld !== -1 && ts(i) >= now - 7 * 864e5); if (ok.length) data = ok; }
  const byScore = (a, b) => ((b.ld || 0) - (a.ld || 0)) || ((b.score || 0) - (a.score || 0)) || (ts(b) - ts(a));
  const hot = ((c.daily && c.daily.hot) || []).map(x => [x.url, x.link && x.link.url].concat((x.others || []).map(o => o && o[1])).filter(Boolean));
  /* 首页头条（今日看点第 1 条）不在这里重复：近 24 小时还有别的才让开（2026-12-24 HL1224b） */
  { const top = new Set((hot[0] || []).map(hlUrlKey)), rest = data.filter(i => !dynUrls(i).some(u => top.has(hlUrlKey(u)))); if (rest.some(i => i.ld !== -1 && ts(i) >= now - 864e5)) data = rest; }
  if (c.en) { const w = data.filter(i => !ED.enLocal(i) && i.ld !== -1 && ts(i) >= now - 2 * 864e5); if (w.length) data = w; }   // 英文版：近两天有国际新闻就从里面选（同电脑版）
  let pick = null; const BD = c.en ? ['New today', 'Last 24 hours', 'Latest'] : ['今天新发生', '近 24 小时', '最新'];
  for (const urls of hot) {
    const ks = new Set(urls.map(hlUrlKey)), hits = data.filter(i => dynUrls(i).some(u => ks.has(hlUrlKey(u))));
    if (hits.length && isToday(Math.min(...hits.map(first)))) { pick = { it: hits[0], badge: BD[0] }; break; }
  }
  if (!pick) { const fresh = data.filter(i => isToday(first(i))); if (fresh.length) pick = { it: fresh.slice().sort(byScore)[0], badge: BD[0] }; }
  if (!pick) { const recent = data.filter(i => ts(i) >= now - 864e5); if (recent.length) pick = { it: recent.slice().sort(byScore)[0], badge: BD[1] }; }
  if (!pick) pick = { it: data.slice().sort((a, b) => ts(b) - ts(a))[0], badge: BD[2] };
  const th = new Map(Object.entries((c.sthumbs && c.sthumbs.items) || {}).filter(([, v]) => v && v.src).map(([u, v]) => [hlUrlKey(u), v]));
  const im = dynUrls(pick.it).map(u => th.get(hlUrlKey(u))).find(Boolean);
  const x = safetyCard(pick.it, c);
  return { one: x.one || '', lo: x.lo, n: x.n, tr: x.tr, k: x.k, t: x.ai ? x.ai.t : x.t, ai: !!x.ai, src: x.src, srcT: x.srcT, date: x.date, g: x.g, badge: pick.badge,   // 有 AI 综述的用 AI 标题，标「AI 生成」（2026-12-09，同电脑版今日头条）
    img: im && /^\/data\/thumbs\/[A-Za-z0-9_.-]+\.(jpg|jpeg|png|webp)$/.test(im.src) ? { src: im.src, by: im.by || '', byT: c.en ? srcT(im.by, im.page) : '', page: /^https?:\/\//.test(im.page || '') ? im.page : x.url } : null };
}
/**
 * 「看更早的」：往期（model-safety-archive.json + ai-news-archive.json 里本页会显示的治理条目，同页面 scxPool），比 before 早的 30 条
 * c：{ sarch, narch, daily, I }；返回 { items, more, oldest }
 */
function safetyMoreModel(c, before, n) {
  const b = new Date(before).getTime(); n = n || 30;
  if (!b) return { items: [], more: false, oldest: '' };
  const SA = (c.sarch && c.sarch.items) || [], GA = (c.narch && c.narch.items) || [], govHot = govHotOf(c.daily);
  const safeKeys = new Set(); SA.forEach(i => dynUrls(i).forEach(u => safeKeys.add(hlUrlKey(u))));
  const gov = GA.filter(i => !i.inSafety && (govShown(i) || govHot(i) || govKept(i)) && !dynUrls(i).some(u => safeKeys.has(hlUrlKey(u)))).map(i => Object.assign({}, i, { type: GOV_TYPE }));
  const seen = new Set(), all = SA.concat(gov).filter(i => i.url && new Date(i.date).getTime() < b && !seen.has(i.url) && seen.add(i.url)).sort(byDate);
  const page = all.slice(0, n).map(i => safetyCard(i, c));
  return { items: page, more: all.length > n, oldest: page.length ? page[page.length - 1].date : '' };
}

/** 近 7 天的安全动态卡片：首页「近 7 天安全动态」按天按类数条数用（2026-12-25），和安全动态页是同一份列表（UN1230） */
const weekCards = c => safetyModel(Object.assign({}, c, { week: true, first: 0 })).items;

/** 法规库：不含已失效、搁置的（同页面默认）；t10 只列十大（按十大的名次） */
/* 法规库的筛选与排序（2026-12-02 逐页对照补，同电脑版 renderCards）：状态分 4 类（lawStage）、类型 3 个大类 + 6 种（KIND_GROUPS、LAW_KINDS）、
   只看 AI 专门（l.ai !== false）、含已失效 / 搁置；默认按法域排（LAW_REGIONS，同法域内保持法规库顺序），可选「最新发布在前」（lawTime） */
const LAW_REGIONS = ['国际', '中国', '美国', '欧盟', '亚太', '其他国家'];
const LAW_KINDS = ['法律', '法规与规章', '政策与行政令', '标准', '框架与指南', '国际文件'];
const KIND_GROUPS = { '@law': ['法律法规', ['法律', '法规与规章']], '@policy': ['政策与国际文件', ['政策与行政令', '国际文件']], '@std': ['标准与框架', ['标准', '框架与指南']] };
const STAGES = [['@inforce', '已生效 / 已发布'], ['@signed', '已签署待生效'], ['@pending', '立法进行中'], ['@lapsed', '已失效 / 搁置']];
const lawTime = l => { const m = String(l.eff || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/); return m ? Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1) - 8 * 36e5 : 0; };   // 按北京时间
const lawStage = l => /失效|搁置|撤销|撤回|废止/.test(l.status || '') ? '@lapsed' : /征求意见|制定中|讨论稿|列入|审议/.test(l.status || '') ? '@pending' : (/未生效/.test(l.status || '') || lawTime(l) > Date.now()) ? '@signed' : '@inforce';
function lawsModel(c, t10, q) {
  const top = (c.L.top10 || []).map(t => t.id), rank = id => top.indexOf(id) + 1;
  const ro = l => { const i = LAW_REGIONS.indexOf(l.region); return i < 0 ? 99 : i; };
  const oi = new Map((c.L.laws || []).map((l, k) => [l.id, k]));   // 在法规库里的原顺序：同法域内、同一天发布的，都按它排（同电脑版 renderCards 的稳定排序）
  let laws = t10 ? (c.L.laws || []).filter(l => !lapsed(l)) : (c.L.laws || []).slice().sort((a, b) => ro(a) - ro(b));   // 法规库也列已失效 / 搁置的（默认藏着，勾「含已失效 / 搁置」或选那个状态时显示）
  if (t10) { const byId = new Map(laws.map(l => [l.id, l])); laws = top.map(id => byId.get(id)).filter(Boolean); }
  /* 搜索用的字：页面里只带名称、英文名、地区、类型；简介与要点（占页面大半）在第一次点搜索框时再取（/m/laws-hay.json，lawsHay） */
  const en = !!c.en, tx = l => { if (!en) return {}; const e = lawE(c, l).a; return { regionT: lawEnum(c, 'region', l.region), kindT: lawEnum(c, 'kind', l.kind || l.type), statusT: e ? e.status : l.status }; };
  const rows = laws.map((l, i) => Object.assign(tx(l), { id: l.id, name: lawNm(c, l), region: l.region, kind: l.kind || l.type, status: l.status, eff: l.eff, rank: rank(l.id),
    k: [en ? l.name : l.en, l.region, l.type, l.kind].join(' ').toLowerCase().replace(/\s+/g, ' '), st: lawStage(l), ai: l.ai !== false, t: lawTime(l), ro: ro(l), i: oi.has(l.id) ? oi.get(l.id) : i }));
  const act = rows.filter(r => r.st !== '@lapsed');
  /* 地区按现行的条数排；按钮上的数字是默认看到的条数（同电脑版默认勾「只看 AI 专门」，2026-12-02），换筛选时页面里跟着改 */
  const cnt = {}, cAi = {}; act.forEach(r => { cnt[r.region] = (cnt[r.region] || 0) + 1; if (r.ai) cAi[r.region] = (cAi[r.region] || 0) + 1; });
  const kc = f => act.filter(f).length;
  /* 默认（只看 AI 专门）藏起来的相关基础法（2026-12-19 LB1219）：列表上方直接写「另有 N 部相关基础法（前 3 部）…一起显示」，爬虫和不跑脚本的也看得到；
     名字按法规库原顺序（同 m.js、电脑版 #aiHidden）。nAi + hid.n = n（现行条数，即标题里的数） */
  const hidAi = act.filter(r => !r.ai).sort((a, b) => a.i - b.i);
  return { t10: !!t10, chg: t10 ? null : c.chg || null, n: act.length, nAi: act.filter(r => r.ai).length, hid: { n: hidAi.length, names: hidAi.slice(0, 3).map(r => r.name) }, q: q || '', rows, regions: Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([r]) => [r, cAi[r] || 0].concat(en ? [lawEnum(c, 'region', r)] : [])),
    kinds: Object.entries(KIND_GROUPS).map(([v, [t, ks]]) => [v, en ? 'All ' + lawEnum(c, 'kindGroup', t).toLowerCase() : '（大类）' + t, kc(r => ks.includes(r.kind))]).concat(LAW_KINDS.map(k => [k, lawEnum(c, 'kind', k), kc(r => r.kind === k)])),
    stages: STAGES.map(([v, t]) => [v, lawEnum(c, 'stage', t), rows.filter(r => r.st === v).length]), groups: Object.fromEntries(Object.entries(KIND_GROUPS).map(([v, [, ks]]) => [v, ks])) };
}
/** 法规库搜索的其余字（简介、要点）：{ 编号: 小写文字 } */
/* 2026-12-02 逐页对照：改用页面里的 LAW_SEARCH（与电脑版搜索框、/api/v1/laws?q= 同一套）——每部的字按它的 hayOf 拼好、按它的 norm 去掉空格与标点；
   另带同义词组（@syn）与 norm 的去字规则（@nr），手机上对搜索词做同样处理（搜「个人信息」也找「数据保护」「privacy」） */
function lawsHay(c) {
  const S = c.L.search, norm = S && S.norm ? S.norm : s => String(s || '').toLowerCase().replace(/\s+/g, '');
  const nr = S && S.norm ? (/\.replace\(\/(.+)\/g,\s*''\)/.exec(String(S.norm)) || [])[1] : '';
  const o = { '@nr': nr || '\\s+', '@syn': S && S.SYN ? S.SYN : [] };
  (c.L.laws || []).forEach(l => { const e = c.en ? lawE(c, l).a : null;   // 英文页：中文的字之外，再加英译的简介、要点与枚举（同电脑版 lawEnMatch）
    o[l.id] = norm([l.id, l.name, l.en, l.desc, (l.points || []).join(' '), l.region, l.kind, l.type, l.authority, l.risk, l.status].concat(e ? [e.desc, (e.points || []).join(' '), e.type, e.status, e.authority, e.risk, lawEnum(c, 'region', l.region), lawEnum(c, 'kind', l.kind)] : []).join(' ').replace(/<[^>]+>/g, c.en ? ' ' : '$&')); });
  return o;
}

/* 法规详情补的几块（2026-12-02 逐页对照，同电脑版 openModal）：核对日期（lrReviewedDay）、下一个关键日期（calNext）、关联到本法规的法规（lawIncoming）、
   评论过它的海外专家（exRefWho）、近期重要进展（law-review.json，lrModalSec）、相关动态（law-news.json，lnModalSec） */
const lawReviewedDay = (L, l) => (l.reviewed && (!L.reviewedAt || l.reviewed > L.reviewedAt)) ? l.reviewed : (L.reviewedAt || '');
const calMD = d => d.length === 7 ? d.slice(0, 4) + ' 年 ' + (+d.slice(5, 7)) + ' 月' : (+d.slice(5, 7)) + ' 月 ' + (+d.slice(8, 10)) + ' 日';
function calNextOf(C, id) {
  const e = C && (C.events || []).find(x => !x.past && x.items.some(i => i.id === id)); if (!e) return null;
  const it = e.items.find(i => i.id === id);
  if (C.lang === 'en') return { raw: e.d, more: e.items.length - 1 };
  return { raw: e.d, d: e.partial ? calMD(e.d) : e.d, when: e.partial ? '月内' : e.days === 0 ? '今天' : e.days > 0 ? '还有 ' + e.days + ' 天' : '已过 ' + (-e.days) + ' 天', e: strip(it.e), more: e.items.length - 1 };
}
function lawIncoming(c, id) {
  const byId = c.I.law, rels = c.L.rels || [];
  const inc = [...new Set((c.L.laws || []).filter(x => x.id !== id && (x.rel || []).includes(id)).map(x => x.id))].filter(t => byId.has(t));
  const edgeOf = t => rels.find(e => (e.source === id && e.target === t) || (e.source === t && e.target === id));
  const lower = inc.filter(t => { const e = edgeOf(t); return e && e.type === 'der' && e.source === id; });
  const upper = inc.filter(t => { const e = edgeOf(t); return e && e.type === 'der' && e.target === id; });
  const revs = inc.filter(t => { const e = edgeOf(t); return e && /^修订版本/.test(e.label || ''); });
  const refer = inc.filter(t => !lower.includes(t) && !upper.includes(t) && !revs.includes(t));
  const T = c.en ? ['⬇️ Lower laws and supporting standards', '📎 Laws that refer to this law', '⬆️ Higher laws it cites', '🔄 Revised versions'] : ['⬇️ 以其为上位的法规（下位法 / 配套标准）', '📎 参照该法的法规', '⬆️ 该法的上位法（引用了该法）', '🔄 修订版本'];
  return [[T[0], lower], [T[1], refer], [T[2], upper], [T[3], revs]]
    .filter(x => x[1].length).map(([t, ids]) => ({ t, list: ids.map(x => ({ id: x, name: lawNm(c, byId.get(x)) })) }));
}
/** 评论过某部法规 / 某起事件的海外专家（同电脑版 exRefWho：同一人只列一次） */
function exWho(c, test) {
  const seen = new Set(), out = [];
  ((c.ex && c.ex.items) || []).forEach(i => { if (test(i) && i.who && i.name && !seen.has(i.who)) { seen.add(i.who); out.push({ who: i.who, name: i.name, zh: i.zh || '' }); } });
  return out;
}
/** 法规详情。c：{ L, I, pen }（pen = data/penalties.json；I.qa 的键就是问答网址的编号） */
function lawModel(c, l) {
  const D = (c.L.detail || {})[l.id] || {}, top = (c.L.top10 || []), ti = top.findIndex(t => t.id === l.id), today = bjDay();
  const byId = c.I.law;
  const p = ((c.pen && c.pen.laws) || []).find(x => x.id === l.id);
  /* 相关问答：本法规为主法规的在前，再列提到它的（同电脑版 mdQaSec；题数同 qaCountOf） */
  const qe = [...c.I.qa.entries()], qa = qe.filter(([, q]) => q.law === l.id).concat(qe.filter(([, q]) => q.law !== l.id && (q.laws || []).includes(l.id)));
  const reviewed = lawReviewedDay(c.L, l), since = reviewed ? Date.parse(reviewed + 'T23:59:59+08:00') : 0;
  const en = !!c.en, E = lawE(c, l), D2 = E.b && E.b.detail, F = (k, d) => E.a && E.a[k] != null ? E.a[k] : d;   // 英文：指纹对得上才换
  const newsOf = (arr, tag) => (arr || []).filter(e => e && /^https?:\/\//.test(e.url || '') && !e.lowSite && !(en && hasZh(e.title))).map(e => ({ tag: tag ? (new Date(e.date).getTime() > since ? '新' : '已核对') : '', off: !!e.official,
    t: en ? e.title : e.titleZh || e.title, orig: e.titleZh && !en ? e.title : '', u: e.url, d: bjDay(e.date), src: e.source || host(e.url), srcT: en ? srcT(e.source || host(e.url), e.url) : '', also: e.alsoCount || 0 }));
  const inc = [...c.I.incidents.entries()].filter(([, v]) => (v.rel || []).includes(l.id)).sort((a, b) => String(b[1].d).localeCompare(String(a[1].d)));
  return {
    id: l.id, name: lawNm(c, l), en: en ? (l.group === 'cn' ? l.name : '') : l.en || '', region: l.region, kind: l.kind, type: l.type, status: l.status, eff: l.eff, authority: F('authority', l.authority || ''),
    regionT: en ? lawEnum(c, 'region', l.region) : '', kindT: en ? lawEnum(c, 'kind', l.kind) : '', typeT: en ? F('type', l.type) : '', statusT: en ? F('status', l.status) : '',
    rank: ti >= 0 ? ti + 1 : 0, why: ti >= 0 ? strip(F('why', top[ti].why)) : '',
    desc: strip(F('desc', l.desc)), points: (F('points', l.points) || []).map(strip),
    dates: (D.dates || []).map((x, i) => ({ d: x.d, e: strip(D2 && D2.dates && D2.dates[i] || x.e), fut: String(x.d) > today })),
    scope: strip((D2 && D2.scope) || D.scope || ''), duties: ((D2 && D2.duties) || D.duties || []).map(strip),
    /* 处罚条款、问答、合规日历只有中文，英文页不放（同电脑版） */
    bg: en ? GL.bgEn(l) : '', penEn: en && c.pen ? (c.pen.laws || []).find(x => x.id === l.id) || null : null,
    pen: en ? null : p ? { n: (p.tiers || []).length, proposed: !!p.proposed, max: strip((p.max_summary || {}).text || ''), tiers: (p.tiers || []).map(t => ({ v: strip(t.violation), art: strip(t.article), fine: strip((t.fine && t.fine.text) || (t.penalty_types || []).join('、')) })) } : null,
    qa: en ? null : { n: qa.length, list: qa.slice(0, 5).map(([slug, q]) => ({ slug, q: q.q, lv: q.lv })) },
    /* 一图看懂（2026-12-03）：关键日期时间线 + 管谁 / 现在 / 最高罚，数据同电脑版（GL.build）；关键日期、适用对象两节并进这里 */
    gl: GL.build({ law: l, detail: { dates: (D.dates || []).map(x => ({ d: x.d, e: strip(x.e) })), scope: strip(D.scope || '') }, pen: c.pen, today, en, enDetail: D2 || null, statusUi: en ? F('status', l.status) : '' }),
    reviewed, next: calNextOf(c.cal, l.id), relIn: lawIncoming(c, l.id), ex: exWho(c, i => (i.laws || []).some(x => x && x.id === l.id)),
    review: c.lrv ? { days: c.lrv.windowDays || 14, items: newsOf(((c.lrv.laws || {})[l.id]), true) } : null,
    news: c.ln ? { days: c.ln.windowDays || 90, items: newsOf(((c.ln.laws || {})[l.id]), false) } : null,
    inc: inc.map(([id, v]) => ({ id, t: (incE(c, id, v) || v).t, d: v.d })),
    rel: (l.rel || []).filter(id => byId.has(id)).map(id => ({ id, name: lawNm(c, byId.get(id)) })),
    src: (((c.L.sources || {})[l.id] || {}).links || []).map((s, i) => ({ t: strip((E.b && E.b.src && E.b.src.links && E.b.src.links[i]) || s.t), u: s.u })).filter(s => /^https?:\/\//.test(s.u || '')),
  };
}

/** 「看更早的」给页面的一段：服务器用同一份生成函数写好 HTML（last：页面上最后一天，同一天不重复写日期） */
function safetyMore(c, before, last, week, shown) {
  let M = week ? null : safetyMoreModel(c, before);
  if (week) {   // 近 7 天里首屏没放的那些（UN1230）；之后「看更早的」从最后一条接着取
    const all = safetyModel(Object.assign({}, c, { week: true, first: 0, item: '' })).items, k = shown | 0,
      i = k && all[k - 1] && all[k - 1].date === before ? k : all.findIndex(x => new Date(x.date) < new Date(before)), items = i < 0 ? [] : all.slice(i);
    M = { items, more: true, oldest: items.length ? oldestOf(items) : before };
  }
  return { html: enLinks(c, RR(c).safetyList(M.items, bjDay(), '', last || '')), more: M.more, oldest: M.oldest, last: M.items.length ? bjDay(M.items[M.items.length - 1].date) : (last || '') };
}

/* ---------- 大事记：列表与单起（同电脑版 INCIDENTS；编号同 seo.incidentIds，即 items().incidents 的键） ---------- */
function incidentsModel(c, cat) {
  const exN = {}; ((c.ex && c.ex.items) || []).forEach(i => { const k = i.incident && i.incident.id; if (k && i.who) (exN[k] = exN[k] || new Set()).add(i.who); });   // 每起的海外专家评论人数（同电脑版 data-exrefn）
  /* 摘要、待确认注记、来源数与关联法规数（同电脑版 icItemHtml 卡片正文与卡片底部，2026-12-02 第三档补）；关联法规只数法规库里有的（同电脑版 byId） */
  const law = c.I.law;
  const all = [...c.I.incidents.entries()].map(([id, v]) => ({ v, e: incE(c, id, v) || v, id })).map(({ v, e, id }) => ({ id, d: v.d, reg: v.reg, regT: c.en ? IC_REG_EN[v.reg] || v.reg : '', cat: v.cat, t: e.t, exN: exN[id] ? exN[id].size : 0,
    s: strip(e.s || ''), note: strip((v.note && e.note) || v.note || ''), unv: /^未核实/.test(v.note || ''), srcN: (v.src || []).length, relN: (v.rel || []).filter(r => law.has(r)).length })).sort((a, b) => b.d.localeCompare(a.d) || b.id.localeCompare(a.id));
  const counts = {}; all.forEach(x => { counts[x.cat] = (counts[x.cat] || 0) + 1; });
  return { n: all.length, counts, cat: counts[cat] ? cat : '', items: all };
}
function incidentModel(c, v) {
  const law = c.I.law, qaN = {};
  for (const q of c.I.qa.values()) (q.laws || []).forEach(id => { qaN[id] = (qaN[id] || 0) + 1; });
  const sib = [...c.I.incidents.entries()].filter(([, x]) => x !== v && x.cat === v.cat).sort((a, b) => String(b[1].d).localeCompare(String(a[1].d))).slice(0, 6);
  /* 新闻小图（同电脑版 icThumb：data/incident-thumbs.json，图片只认本站 /data/thumbs/ 下的、出处要是网址） */
  const th = ((c.ict && c.ict.items) || {})[v._id];
  const pic = th && /^\/data\/thumbs\/[a-f0-9]{16}\.jpg$/.test(th.src || '') && /^https?:\/\//.test(th.url || '') ? { src: th.src, url: th.url, by: th.by || '', byT: c.en ? srcT(th.by, th.url) : '' } : null;
  const e = incE(c, v._id, v) || v, T = id => (incE(c, id, c.I.incidents.get(id)) || c.I.incidents.get(id)).t;
  return { id: v._id, ac: require('./atlas').chain(v._id, c.en, [...c.I.incidents.keys()]), d: v.d, reg: v.reg, regT: c.en ? IC_REG_EN[v.reg] || v.reg : '', cat: v.cat, t: e.t, s: strip(e.s), note: strip((v.note && e.note) || v.note || ''), unv: /^未核实/.test(v.note || ''), pic, ex: exWho(c, i => !!(i.incident && i.incident.id === v._id)),
    src: (v.src || []).map((x, i) => ({ t: strip(e !== v && e.src && e.src[i] || x.t), u: x.u, cn: cnNo(x.u) ? 1 : 0 })).filter(x => /^https?:\/\//.test(x.u || '')),
    x: e.x || v.x || null, rel: (v.rel || []).filter(id => law.has(id)).map(id => ({ id, name: lawNm(c, law.get(id)), qa: qaN[id] || 0 })),
    sib: sib.map(([id, x]) => ({ id, d: x.d, t: T(id) })) };
}

/* ---------- 白皮书（同电脑版 wpxOrg0 / wpxBook / wpxDay / wpxKind 与详情页的按钮、说明） ---------- */
const WPX_KIND = [[/蓝皮书|blue ?book/i, '蓝皮书'], [/白皮书|white ?paper/i, '白皮书'], [/态势|landscape/i, '态势报告'], [/top ?10|十大/i, '清单'], [/季度|quarter|\bQ[1-4]\b/i, '季度报告'], [/指南|指引|guid/i, '指南'], [/框架|framework/i, '框架'], [/报告|report/i, '研究报告']];
const WPX_KIND_EN = { '蓝皮书': 'Blue book', '白皮书': 'White paper', '态势报告': 'Threat landscape', '清单': 'Top 10', '季度报告': 'Quarterly report', '指南': 'Guide', '框架': 'Framework', '研究报告': 'Report', '准则': 'Code of practice' };   // 同电脑版 wpxKind
function wpOrg(it) {
  if (it.org) return { name: it.org, short: it.orgShort || it.org };
  const t = it.titleZh || it.title, m = /^([^《》\s，,：:]{2,14}?)(联合发布|发布|推出)?《/.exec(t);
  const name = m ? m[1] : (it.tier === 'media' ? '' : it.source) || '';
  return { name, short: name };
}
function wpBook(it, o) { let x = it.titleZh || it.title || ''; if (o.short && x.indexOf(o.short + '《') === 0) x = x.slice(o.short.length); const m = /^《([^》]+)》(.*)$/.exec(x); return m ? m[1] + m[2] : x; }
const wpDay = (it, en) => { const d = it.date ? bjDay(it.date) : ''; if (en) return ED.enDay(d); return d.replace(/-/g, '.'); };
const wpKind = it => it.kind || ((WPX_KIND.find(k => k[0].test((it.titleZh || '') + ' ' + it.title)) || [0, '研究报告'])[1]);
function wpModel(c) {
  const W = (c.wp && c.wp.items) || [], law = c.I.law, fk = c.item ? hlUrlKey(c.item) : '', en = !!c.en, X = LX(c), D = en ? dynEn(c.L.file) : null;
  const zh2 = x => (String(x || '').match(/[\u4e00-\u9fff]/g) || []).length >= 2, orgE = (it, o) => o.short && !zh2(o.short) ? o.short : it.orgEn || D.org[it.orgShort] || D.org[o.short] || o.short;   // 同电脑版 wpxOrgUi
  const items = W.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map(it => {
    const o = wpOrg(it), laws = [...new Set([it.lib].concat(it.related || []).filter(id => id && law.has(id)))];
    return { k: it.url, book: en ? it.titleEn || (zh2(it.title) ? it.titleZh || it.title : it.title) : wpBook(it, o), org: en ? orgE(it, o) : o.short || o.name, day: wpDay(it, en), kind: en ? WPX_KIND_EN[wpKind(it)] || wpKind(it) : wpKind(it), reg: it.region || '', ty: it.type || '', ot: it.orgType || '', cy: it.country || '', yr: String(it.date || '').slice(0, 4),
      hay: [it.titleZh, it.title, en ? it.titleEn : '', it.summaryZh, it.summary, o.name, o.short, it.source, it.type, wpKind(it)].filter(Boolean).join(' ').toLowerCase().replace(/\s+/g, ' '), sum: strip(en ? it.summaryEn || (zh2(it.summary) ? 'Summary available in Chinese.' : it.summary || '') : it.summaryZh || it.summary || ''), pick: it.pick || 0,
      href: it.pdf || it.url || '', cn: cnNo(it.pdf || it.url) ? 1 : 0, hrefLabel: it.pdf ? X('阅读 PDF ↗', 'Read the PDF ↗') : it.noPdf ? X('官方页面 ↗', 'Official page ↗') : X('阅读原文 ↗', 'Read the original ↗'),
      mirror: it.mirror || '', mirrorNote: it.mirror ? en ? 'Backup copy downloaded from the official site' + (it.mirrorAt ? ' on ' + String(it.mirrorAt).slice(0, 10) : '') + (it.licEn ? '; license: ' + it.licEn : '') + '. Use it if the official link does not open; the official version prevails.' : '本站备份：' + (it.mirrorAt ? String(it.mirrorAt).slice(0, 10) + ' 从官方下载' : '从官方下载') + (it.licZh ? '，许可：' + it.licZh : '') + '；官方原文打不开时可用，内容以官方原文为准。' : '',
      page: it.pdf && it.page && it.page !== it.pdf ? it.page : '', extra: (Array.isArray(it.extraPdfs) ? it.extraPdfs : []).filter(e => /^https?:\/\//.test(e.url || '')).map(e => ({ u: e.url, n: en ? e.labelEn || e.label : e.label })),
      noPdf: it.noPdf && it.noPdf.zh ? X(it.noPdf.zh, it.noPdf.en) : '', linkNote: !it.pdf && it.url && !it.noPdf ? X('原文链接指向报告的发布页或报道。', 'The link goes to the report’s release page or a news report.') : '',
      laws: laws.map(id => ({ id, name: lawNm(c, law.get(id)) })) };
  });
  const f = fk && items.find(x => hlUrlKey(x.k) === fk);
  const vals = k => [...new Set(items.map(x => x[k]).filter(Boolean))], byN = k => vals(k).sort((a, b) => items.filter(x => x[k] === b).length - items.filter(x => x[k] === a).length);
  const WT = ['安全白皮书', 'AI治理', '研究报告', '标准与框架', '技术规范', '合规'], WOT = ['政府', '企业', '研究机构', '行业组织', '国际组织'];
  const facets = [['ty', X('类别', 'Category'), WT.filter(t => vals('ty').includes(t)).concat(vals('ty').filter(t => !WT.includes(t)))], ['ot', X('发布方', 'Publisher'), WOT.filter(t => vals('ot').includes(t))], ['cy', X('国家 / 地区', 'Country / region'), byN('cy')], ['yr', X('发布年份', 'Year'), vals('yr').filter(y => /^\d{4}$/.test(y)).sort().reverse()]].filter(g => g[2].length);
  return { n: items.length, items, facets, lb: en ? Object.assign({}, D.type, D.ot, D.cy) : null, focusKey: f ? f.k : '', counts: { pick: items.filter(x => x.pick).length, intl: items.filter(x => x.reg !== '国内').length, cn: items.filter(x => x.reg === '国内').length } };
}

/* ---------- 榜单（2026-12-01）：数字的取法照电脑版 renderBoardView / renderAgentBoard；界面文案直接读页面里的 BOARD_I18N.zh、
   AG_TAG_DESC、AG_TAG_CSS、BY_TAG（服务器按页面文件解析，电脑版改了文案这里跟着变）。列表只写卡片，某个模型的逐项证据点开时再取（/m/board-detail.json） ---------- */
const vm = require('vm');
const BI = { at: -1 };
/* 白皮书搜索的字（2026-12-02 逐页对照），同电脑版 filterDyn：中英文标题与摘要、来源（含页面 SRC_EN 里的英文名）、推荐理由、类别（含 TYPE_EN）、模型；
   页面里只带一份简短的（data-k），第一次点搜索框时取这一份（/m/wp-hay.json），以它为准 */
const DYN_EN = { at: 0, src: {}, type: {}, ot: {}, cy: {}, org: {} };
function dynEn(pageFile) {
  const st = fs.statSync(pageFile); if (DYN_EN.at === st.mtimeMs) return DYN_EN;
  const html = fs.readFileSync(pageFile, 'utf8');
  const obj = name => { const a = html.indexOf('\nconst ' + name + ' = {'); if (a < 0) return {}; const b = html.indexOf('{', a), e = html.indexOf('};', b); try { return vm.runInNewContext('(' + html.slice(b, e + 1) + ')'); } catch (er) { return {}; } };
  const one = name => { const a = html.indexOf(name + ' = {'); if (a < 0) return {}; const b = html.indexOf('{', a); try { return vm.runInNewContext('(' + html.slice(b, html.indexOf('}', b) + 1) + ')'); } catch (er) { return {}; } };   // 写在同一行里的小表
  return Object.assign(DYN_EN, { at: st.mtimeMs, src: require('./aigen').srcEnTable(html), type: obj('TYPE_EN'), ot: one('WPX_OT_EN'), cy: one('WPX_CY_EN'), org: one('WPX_ORG_EN') });
}
function wpHay(c) {
  const E = c.L && c.L.file ? dynEn(c.L.file) : DYN_EN, o = {};
  ((c.wp && c.wp.items) || []).forEach(it => { const src = it.source && typeof it.source === 'object' ? (it.source.name || '') : (it.source || '');
    o[it.url] = [it.title, it.titleZh, it.titleEn, it.summary, it.summaryZh, it.summaryEn, src, E.src[src], it.reason, it.type, E.type[it.type], (it.models || []).join(' ')].map(x => x || '').join(' ').toLowerCase(); });
  return o;
}

function boardText(pageFile) {
  const st = fs.statSync(pageFile);
  if (BI.at === st.mtimeMs) return BI;
  const html = fs.readFileSync(pageFile, 'utf8');
  const block = name => { const a = html.indexOf('\nconst ' + name + ' = {'); if (a < 0) throw new Error('页面里找不到 ' + name); const b = html.indexOf('{', a), e = html.indexOf('\n};', b); return vm.runInNewContext('(' + html.slice(b, e + 2) + ')'); };
  const line = name => { const a = html.indexOf('\nconst ' + name + ' = '); if (a < 0) throw new Error('页面里找不到 ' + name); const b = html.indexOf('=', a) + 1, e = html.indexOf('\n', b); return vm.runInNewContext('(' + html.slice(b, e).replace(/\r$/, '').replace(/;\s*(\/\/.*|\/\*.*)?$/, '').trim() + ')'); };
  const I18N = block('BOARD_I18N');
  /* 厂商 logo（同电脑版 mbAvatar：MB_LOGOS 是 data: 地址的 SVG；手机版每个 logo 单独一个文件 /m/logo/<名>.svg，带内容版本号长期缓存，不写进页面） */
  const logos = {};
  for (const [k, uri] of Object.entries(block('MB_LOGOS'))) {
    const m = /^data:image\/svg\+xml(;base64)?,([\s\S]*)$/.exec(String(uri)); if (!m) continue;
    const buf = m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8');
    logos[k] = { buf, ver: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10) };
  }
  /* 英文（EN1227）：词条没有英文的用中文那条；数据里的中文短语（维度名、评测说明、备注）照电脑版的 tp() 换，函数和对照表都直接取页面里的 */
  let tp = x => x == null ? '' : x;
  try { const a = html.indexOf('\nfunction tp(s){'), p = html.indexOf('\nconst BOARD_PHRASE = {'); if (a < 0 || p < 0) throw new Error('找不到 tp / BOARD_PHRASE'); tp = vm.runInNewContext('var boardLang="en";' + html.slice(p, html.indexOf('\n};', p) + 3) + html.slice(a, html.indexOf('\n}', a) + 2) + '\ntp'); } catch (e) { console.warn('[mobile] 榜单英文短语取不到：' + e.message); }
  /* 等待评测：直接用电脑版那段函数画（nmHtml，依赖都从参数传入） */
  let nmHtml = () => ''; try { const a = html.indexOf('\nfunction nmHtml(o){'); if (a < 0) throw new Error('找不到 nmHtml'); nmHtml = vm.runInNewContext(html.slice(a, html.indexOf('\n}', a) + 2) + '\nnmHtml'); } catch (e) { console.warn('[mobile] 等待评测取不到：' + e.message); }
  /* AISecSight 推荐榜：同样直接用电脑版的 recHtml（RK1228） */
  let recHtml = null; try { const a = html.indexOf('\nfunction recHtml(o){'); if (a < 0) throw new Error('找不到 recHtml'); recHtml = vm.runInNewContext(html.slice(a, html.indexOf('\n}', a) + 2) + '\nrecHtml'); } catch (e) { console.warn('[mobile] 推荐榜取不到：' + e.message); }
  /* 每周要点榜单前三名的厂商：直接用电脑版的 wkVendor（WL1229） */
  let wkVendor = null; try { const a = html.indexOf('\nfunction wkVendor(e){'); if (a < 0) throw new Error('找不到 wkVendor'); wkVendor = vm.runInNewContext(html.slice(a, html.indexOf('\n}', a) + 2) + '\nwkVendor'); } catch (e) { console.warn('[mobile] 每周要点厂商取不到：' + e.message); }
  let wkBoards = null; try { const a = html.indexOf('\nfunction wkBoards(bs, E, o){'); if (a < 0) throw new Error('找不到 wkBoards'); wkBoards = vm.runInNewContext(html.slice(a, html.indexOf('\n}', a) + 2) + '\nwkBoards'); } catch (e) { console.warn('[mobile] 每周要点榜单取不到：' + e.message); }
  const dates = f => f && (o => f(Object.assign({ dTx: d => o.en ? ED.enDay(d) : d, dSh: d => o.en ? ED.enMD(d) : String(d || '').slice(5) }, o)));   // 日期写法随语言（EN0101）
  return Object.assign(BI, { at: st.mtimeMs, nmHtml: dates(nmHtml), recHtml: dates(recHtml), wkVendor, wkBoards, zh: I18N.zh, en: Object.assign({}, I18N.zh, I18N.en), tp, agDesc: block('AG_TAG_DESC'), agCss: line('AG_TAG_CSS'), byTag: line('BY_TAG'),
    logos, logoOf: line('MB_LOGO_OF'), coLogoOf: line('MB_CO_LOGO_OF'), logoDark: line('MB_LOGO_DARK'), colors: line('MB_COLORS') });
}
/** 厂商头像（同电脑版 mbAvatar）：有 logo 用 logo，没有用厂商颜色的首字母圆标；co = 公司（FLI 评分用公司 logo） */
function bAvatar(bt, v, co) {
  const k = (co ? bt.coLogoOf : bt.logoOf)[v], lg = k && bt.logos[k];
  if (lg) return '<span class="bav bav-lg' + (bt.logoDark.has(k) ? ' bav-dk' : '') + '"><img src="/m/logo/' + R.esc(k) + '.svg?v=' + lg.ver + '" alt="" width="18" height="18" loading="lazy" decoding="async"></span>';
  const t = String(v || '?').replace(/^Moonshot AI$/, 'Kimi').replace(/^Z\.ai$/, 'Z').slice(0, 1).toUpperCase();
  return '<span class="bav" style="background:' + R.esc(bt.colors[v] || '#64748b') + '">' + R.esc(t) + '</span>';
}
/** 同一套规则的数据版（首页榜单用，2026-12-25 BL1225）：{ u 图地址, k 深底 } 或 { t 首字母, c 颜色 } */
function vendorMark(bt, v) {
  const k = bt.logoOf[v], lg = k && bt.logos[k];
  if (lg) return Object.assign({ u: '/m/logo/' + k + '.svg?v=' + lg.ver }, bt.logoDark.has(k) ? { k: 1 } : {});
  return { t: String(v || '?').replace(/^Moonshot AI$/, 'Kimi').replace(/^Z\.ai$/, 'Z').slice(0, 1).toUpperCase(), c: bt.colors[v] || '#64748b' };
}
const JC = {};
function jsonCached(file) {
  let st; try { st = fs.statSync(file); } catch (e) { return null; }
  const c = JC[file]; if (c && c.at === st.mtimeMs) return c.v;
  const v = JSON.parse(fs.readFileSync(file, 'utf8')); JC[file] = { at: st.mtimeMs, v }; return v;
}
const fill = (str, v) => String(str == null ? '' : str).replace(/\{(\w+)\}/g, (m, k) => (v && v[k] != null ? v[k] : m));
const bjFmt = iso => { const t = new Date(iso).getTime(); if (!iso || isNaN(t)) return '—'; const d = new Date(t + 8 * 36e5); return (d.getUTCMonth() + 1) + '-' + String(d.getUTCDate()).padStart(2, '0') + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };   // 同页面 hlFmt
const fmtT = (c, v) => c.en ? ED.tok(v, 'dt') : bjFmt(v);
const ageOf = iso => { const t = new Date(iso).getTime(); if (!iso || isNaN(t)) return '—'; const h = (Date.now() - t) / 36e5; if (h < 0) return Math.round(-h * 60) < 60 ? Math.max(1, Math.round(-h * 60)) + ' 分钟后' : Math.round(-h) + ' 小时后'; if (h < 1) return Math.max(1, Math.round(h * 60)) + ' 分钟前'; if (h < 48) return Math.round(h) + ' 小时前'; return Math.round(h / 24) + ' 天前'; };   // 同页面 hlAge
const ageEn = iso => { const t = new Date(iso).getTime(); if (!iso || isNaN(t)) return '—'; const h = (Date.now() - t) / 36e5, n = (x, u) => x + ' ' + u + (x === 1 ? '' : 's'); return h < 0 ? 'soon' : h < 1 ? n(Math.max(1, Math.round(h * 60)), 'minute') + ' ago' : h < 48 ? n(Math.round(h), 'hour') + ' ago' : n(Math.round(h / 24), 'day') + ' ago'; };
/* 榜单、许愿池、Agent 接入共用：这一页语言的词条；数据里的中文短语（EN1227） */
const BT = c => c.en ? c.bt.en : c.bt.zh, TP = c => c.en ? c.bt.tp : x => x;
const BOARD_TABS = [['recboard', '/recboard'], ['board', '/board'], ['capboard', '/capboard'], ['offboard', '/offboard'], ['agentboard', '/agentboard']];
/* 「动态」的子页（同 render.js 的 dynSub，当前是榜单）+ 四个榜的切换（一排按钮，不吸顶，免得和子页叠在一起） */
const boardSub = (T, tab, en) => (en ? R.en.H.dynSub('board') : '<nav class="subnav" aria-label="动态">' + [['/safety', '安全动态'], ['/incidents', '大事记'], ['/wp', '白皮书'], ['/recboard', '榜单']].map(([h, n]) => '<a href="' + h + '"' + (n === '榜单' ? ' aria-current="page"' : '') + '>' + n + '</a>').join('') + '</nav>') +
  '<div class="chips" role="group" aria-label="' + (en ? 'Boards' : '榜单') + '">' + BOARD_TABS.map(([k, h]) => '<a class="chip" href="' + h + '" aria-pressed="' + (k === tab) + '">' + R.esc(T['short.' + k] || k) + '</a>').join('') + '</div>';
/** 一个模型榜（安全榜 / 防御榜 / 攻击榜）的当前视图：同 renderBoardView 的 tabs、bd、dimCols、sigs */
function boardView(c, tab, dim) {
  const kind = tab === 'board' ? 'safety' : 'cap', side = tab === 'capboard' ? 'defense' : tab === 'offboard' ? 'offense' : null;
  const D = kind === 'safety' ? c.mb : c.cb; if (!D || !D.boards) return null;
  const T = BT(c), P = TP(c), t = (k, v) => fill(T[k], v);
  const tabs = kind === 'safety' ? [{ id: 'overall', name: t('seg.overall') }].concat(D.method.dims.map(d => ({ id: d.id, name: P(d.name) })))
    : D.method.groups.filter(g => g.id === side).map(g => ({ id: g.id, name: P(g.name), group: true })).concat(D.method.dims.filter(d => d.group === side).map(d => ({ id: d.id, name: P(d.name) })));
  if (!tabs.some(x => x.id === dim)) dim = tabs[0].id;
  const bd = D.boards[dim]; if (!bd) return null;
  const dimCols = kind === 'safety' ? (dim === 'overall' ? D.method.dims : null) : (bd.group === true ? D.method.dims.filter(d => (bd.dims || []).includes(d.id)) : null);
  const sigs = dimCols ? D.method.signals.filter(sg => dimCols.some(d => d.id === sg.dim)) : D.method.signals.filter(sg => sg.dim === dim);
  return { kind, side, D, T, P, t, tabs, dim, bd, dimCols, sigs };
}
/** AISecSight 推荐榜（RK1228）：版式与电脑版同一段函数 recHtml */
function recBoardHtml(c) {
  const D = c.cb, RB = D && D.boards && D.boards.recommend, T = BT(c), t = (k, v) => fill(T[k], v), X = LX(c);
  if (!RB || !c.bt.recHtml) throw new Error('推荐榜数据缺失');
  return boardSub(T, 'recboard', c.en) + '<div class="blead">' + (T['lead.rec'] || '') + '</div><p class="bstat">' + R.esc(t('rk.stat', { n: RB.entries.length, updated: fmtT(c, RB.updated || D.updated), checked: (c.en ? ageEn : ageOf)(D.checked) })) + '</p>' +
    c.bt.recHtml({ t, esc: R.esc, av: v => bAvatar(c.bt, v), en: !!c.en, R: RB }) +
    '<button class="btn" type="button" data-poster="/board/recboard">' + R.esc(t('poster.title')) + X('（前 10 名）', ' (top 10)') + '</button>';
}
const byOf = e => { const v = Object.values(e.evidence || {}); return v.some(x => x && x.by === 'rival') ? 'rival' : v.some(x => x && x.by === 'self') ? 'self' : ''; };
function boardPageHtml(c, tab, dim) {
  const V = boardView(c, tab, dim); if (!V) throw new Error('榜单数据缺失：' + tab);
  const { kind, side, D, T, P, t, tabs, bd, dimCols } = V, X = LX(c), J = X('、', ', '), age = c.en ? ageEn : ageOf;
  const cap = kind === 'cap', rec = !!bd.algo, lead = cap ? (side === 'defense' ? 'def' : 'off') : 'safety';
  const byTag = by => c.bt.byTag[by] ? '<span class="tag by' + (by === 'rival' ? ' rival' : '') + '" title="' + R.esc(t(by === 'rival' ? 'by.rivalTip' : 'by.selfTip')) + '">' + R.esc(t(by === 'rival' ? 'tag.rivalShort' : 'tag.selfShort')) + '</span>' : '';
  const tie = {}; if (!rec) for (let a = 0, i = 1; i <= bd.entries.length; i++) { if (i < bd.entries.length && bd.entries[i].index === bd.entries[a].index) continue; if (i - a > 1) { const x = bd.entries[a].rank, y = bd.entries[i - 1].rank, lbl = x === y ? t('tie.same', { a: x }) : t('tie.span', { a: x, b: y }); for (let k = a; k < i; k++) tie[bd.entries[k].key] = lbl; } a = i; }
  const title = !cap && V.dim === 'overall' ? t('title.overall') : V.dim === 'defense' ? t('title.defense') : V.dim === 'offense' ? t('title.offense') : t('title.named', { name: P(bd.name) });
  const failed = D.sources.filter(x => x.error);
  const srcOnSide = x => !cap || (x.signals || []).some(g => { const dm = D.method.dims.find(d => d.id === g.dim); return dm && dm.group === side; });
  const stat = cap ? t('stat.cap', { sources: D.sources.filter(srcOnSide).length, models: D.boards[side].entries.length, updated: fmtT(c, D.updated), checked: age(D.checked) })
    : t('stat.safety', { sources: D.stats.sources, operators: D.stats.operators, models: D.stats.models, updated: fmtT(c, D.updated), checked: age(D.checked) });
  const SHOW = 20;
  let h = boardSub(T, tab, c.en) + '<div class="blead">' + (T['lead.' + lead] || '') + '</div>' +
    '<details class="acc bx"><summary>' + R.esc(T['explain.' + lead] ? X('怎么看这个榜', 'How to read this board') : '') + '</summary><div class="prose bx-b">' + (T['explain.' + lead] || '') + '</div></details>' +
    (tabs.length > 1 ? '<div class="chips" role="group" aria-label="' + X('维度', 'Dimension') + '">' + tabs.map(x => '<a class="chip" href="/' + tab + (x.id === tabs[0].id ? '' : '?dim=' + encodeURIComponent(x.id)) + '" aria-pressed="' + (x.id === V.dim) + '">' + R.esc(x.name) + '</a>').join('') + '</div>' : '') +
    '<div class="bhead"><h2>' + R.esc(title) + '</h2><span>TOP ' + bd.entries.length + '</span></div>' + (((cap ? D.boards[side] : D.boards.overall).waiting || []).length ? '<a class="nm-jump" href="#nm">' + R.esc(t('btn.newm')) + '</a>' : '') + '<p class="bstat">' + R.esc(stat) + '</p>' +
    (failed.length ? '<p class="bwarn">⚠️ ' + R.esc(t('alert.fetchFail', { names: failed.map(x => P(x.name)).join(J), dates: failed.map(x => fmtT(c, x.okAt)).join(J) })) + '</p>' : '') +
    '<div id="bList" data-tab="' + tab + '" data-dim="' + R.esc(V.dim) + '">';
  const card = (e, i) => { const b = byOf(e);
    return '<article class="bcard"' + (i >= SHOW ? ' hidden data-more' : '') + '><button class="bc-h with-av" type="button" aria-expanded="false" data-k="' + R.esc(e.key) + '"><span class="bc-rk">' + (e.rank ? String(e.rank).padStart(2, '0') : '<small>' + R.esc(t('rk.histRk')) + '</small>') + '</span>' + bAvatar(c.bt, e.vendor) + '<span class="bc-m"><span class="bc-n">' + R.esc(e.name) + (e.domestic ? '<span class="tag g">' + R.esc(t('tag.domestic')) + '</span>' : '') + (b ? byTag(b) : '') + '</span>' +
      '<span class="bc-v">' + R.esc(e.vendor || '—') + (rec && e.release ? ' · ' + R.esc(t('nm.release', { d: c.en ? ED.enDay(e.release) : e.release })) : '') + '</span><span class="bc-s">' + (rec ? '<i class="rk-c ' + e.conf + '"></i>' + R.esc(t('conf.' + e.conf) + ' · ' + t('rk.scores', { n: e.n }) + ' · ' + t('ev.cover', { n: e.coverage })) : '<i class="bdot' + (e.sensitive ? ' sen' : '') + '"></i>' + R.esc(t('ev.nSources', { n: e.sources }) + ' · ' + (e.sensitive ? t('tag.sens') : t('tag.stable')) + ' · ' + t('ev.rank', { a: e.range[0], b: e.range[1] !== e.range[0] ? '–' + e.range[1] : '' }) + (dimCols ? ' · ' + t('ev.cover', { n: e.coverage }) : ''))) + '</span></span>' +
      '<span class="bc-ix"><b>' + e.index.toFixed(1) + '</b>' + (tie[e.key] ? '<small>' + R.esc(tie[e.key]) + '</small>' : '') + '</span></button><div class="bc-b" hidden></div></article>'; };
  h += bd.entries.map(card).join('');
  if (rec && (bd.history || []).length) h += '<details class="acc bx bhist"><summary>' + R.esc(t('rk.hist', { n: bd.history.length })) + '</summary>' + bd.history.map(e => card(e, 0)).join('') + '</details>';
  h += '</div>' + (bd.entries.length > SHOW ? '<button class="btn ghost" type="button" id="bMore">' + X('显示全部 ' + bd.entries.length + ' 个', 'Show all ' + bd.entries.length) + '</button>' : '');
  h += '<p class="bnote">' + R.esc(rec ? t('ix.rec') : cap ? t('ix.capability') : t('ix.consensus')) + X('：', ': ') + R.esc(t(rec ? 'tip.rec' : 'tip.ix')) + '</p><p class="bnote">' + (rec ? (bd.backtest ? t('rk.note', bd.backtest) : t('rk.noteNoBt')) : t('note.rule', { cond: dimCols ? t('note.cond', { min: bd.minSources, cov: Math.round((bd.minCoverage || 0) * 100) }) : '', n: D.method.scenarios, span: bd.sensitiveSpan, agr: bd.agreement == null ? '—' : bd.agreement + '%', disc: bd.connected ? '' : t('note.disc') })).replace('点击任一行查看各家原始成绩。', '点开任一个模型查看各家原始成绩。').replace(/\b[Cc]lick (?:any|a) row\b/, m => m[0] === 'C' ? 'Tap any model' : 'tap any model') + (bd.entries.some(byOf) ? t('note.by') : '') + '</p>';
  const nb = cap ? D.boards[side] : D.boards.overall, nmOn = !!(nb.algo || (nb.waiting || []).length);
  if (nmOn) h += '<div id="nm">' + c.bt.nmHtml({ t, tp: P, esc: R.esc, av: v => bAvatar(c.bt, v), en: !!c.en, b: nb, safety: !cap, dims: D.method.dims, sigs: D.method.signals.filter(x => !cap || (nb.dims || []).includes(x.dim)) }) + '</div>';
  // 最新模型（评测不足，暂不排名）：近 120 天有评测的，最多 12 个（同电脑版）
  const sigOf = id => D.method.signals.find(x => x.id === id) || {};
  const sideOf = id => { const sg = sigOf(id), dm = sg && D.method.dims.find(d => d.id === sg.dim); return dm ? dm.group : null; };
  const pend = (cap ? (D.pending || []).map(p => { const ev = Object.fromEntries(Object.entries(p.evidence || {}).filter(([id]) => sideOf(id) === side)); return Object.keys(ev).length ? Object.assign({}, p, { evidence: ev }) : null; }).filter(Boolean) : (D.pending || []));
  const cut = Date.parse(D.updated) - 120 * 864e5;
  const latest = pend.filter(p => p.latestEval && Date.parse(p.latestEval) >= cut).sort((a, b) => String(b.latestEval).localeCompare(String(a.latestEval))).slice(0, 12);
  if (latest.length && !nmOn) {
    const groups = Object.values(D.boards).filter(b => b.group === true).map(b => ({ name: P(b.name), dims: b.dims, min: b.minSources, cov: b.minCoverage }));
    if (!groups.length && D.boards.overall) groups.push({ name: t('title.overall'), dims: null, min: D.boards.overall.minSources, cov: D.boards.overall.minCoverage });
    const gap = p => groups.map(g => { const gs = D.method.signals.filter(x => !g.dims || g.dims.includes(x.dim)), tot = gs.reduce((a, x) => a + x.weight, 0) || 1, have = gs.filter(x => p.evidence[x.id]), src = new Set(have.map(x => x.source)), cov = have.reduce((a, x) => a + x.weight, 0) / tot;
      const nm = String(g.name || '').replace(/(能力)?榜$| (?:board|leaderboard|ranking)$/i, '');
      if (!src.size) return t('gap.none', { name: nm });
      const needSrc = Math.max(0, (g.min || 0) - src.size), needCov = Math.max(0, Math.ceil(((g.cov || 0) - cov) * 100));
      if (!needSrc && !needCov) return t('gap.ok', { name: nm });
      return t('gap.have', { name: nm, n: src.size }) + (needSrc ? t('gap.needSrc', { n: needSrc }) : '') + (needCov ? t('gap.needCov', { cov: Math.round(cov * 100), need: Math.round((g.cov || 0) * 100) }) : ''); }).join(X('；', '; '));
    h += '<details class="acc bx"><summary>' + R.esc(t('latest.title')) + ' · ' + latest.length + '</summary><p class="prose" style="font-size:15px">' + R.esc(t('latest.body', { few: cap ? t('latest.fewCap') : t('latest.fewSafe') })) + '</p>' +
      latest.map(p => '<div class="ref"><b>' + bAvatar(c.bt, p.vendor) + R.esc(p.name) + '</b>' + (p.domestic ? ' <span class="tag g">' + R.esc(t('tag.domestic')) + '</span>' : '') + '<span>' + Object.entries(p.evidence).slice(0, 2).map(([id, x]) => R.esc(P(sigOf(id).label || id)) + ' ' + R.esc(String(x.v) + (sigOf(id).unit || ''))).join(' · ') + '</span><span>' + R.esc(gap(p)) + '</span></div>').join('') + '</details>';
  }
  if (!cap && D.arena && Array.isArray(D.arena.rows) && D.arena.rows.length) h += arenaHtml(c, D.arena);   // 同电脑版：放在厂商安全治理之前
  if (!cap && D.fli && Array.isArray(D.fli.companies) && D.fli.companies.length) h += fliHtml(c, D.fli);
  h += '<details class="acc bx"><summary>' + R.esc(t('title.sources')) + ' · ' + D.sources.filter(srcOnSide).length + '</summary>' + D.sources.filter(srcOnSide).map(x => '<div class="ref"><a href="' + R.esc(x.url) + '" target="_blank" rel="noopener"><b>' + R.esc(P(x.name)) + ' ↗</b></a><span>' + R.esc(P(x.operator) + ' · ' + P(x.terms)) + '</span><span>' + R.esc(P(x.about) || '') + '</span></div>').join('') +
    '<p class="prose dim" style="font-size:13px">' + R.esc(T['note.use.' + (cap ? 'cap' : 'safety')] || '') + (cap && T['note.excluded'] ? '<br>' + R.esc(T['note.excluded']) : '') + '</p></details>';
  h += '<button class="btn" type="button" data-poster="/board/' + tab + '">' + R.esc(t('poster.title')) + X('（前 10 名）', ' (top 10)') + '</button><a class="btn ghost" href="/' + tab + '?pc=1">' + X('在电脑版看完整榜单（证据不足的模型、方法说明）', 'Full board on the desktop site') + '</a>';
  return h;
}
/** 厂商安全治理（FLI AI 安全指数，同电脑版模型安全榜那一块：公司 logo、GPA、等级颜色、六个领域的等级；不进入模型排名） */
function fliHtml(c, F) {
  const T = BT(c), P = TP(c), t = (k, v) => fill(T[k], v);
  const gc = g => /^A/.test(g) ? '#15803d' : /^B/.test(g) ? '#22a05a' : /^C/.test(g) ? '#b7791f' : /^D/.test(g) ? '#c2410c' : '#b42318';
  return '<div class="bhead"><h2>' + R.esc(t('title.fli')) + '</h2><span>' + R.esc((F.edition || '') + (F.published ? t('count.fliPub', { d: F.published }) : '')) + '</span></div>' +
    '<p class="bnote" style="padding-top:4px">' + (T['note.fli'] || '') + ' <a href="https://futureoflife.org/index" target="_blank" rel="noopener" style="color:var(--g2)">' + LX(c)('FLI AI 安全指数', 'FLI AI Safety Index') + ' ↗</a></p><div class="fli">' +
    F.companies.map((x, i) => '<div class="fli-r"><div class="fli-h">' + bAvatar(c.bt, x.company.replace('Google DeepMind', 'Google').replace('Alibaba Cloud', 'Alibaba'), true) + '<b>' + R.esc(x.company) + '</b><span class="dim">GPA ' + Number(x.score).toFixed(2) + '</span><em style="color:' + gc(x.grade) + '">' + R.esc(x.grade) + '</em></div>' +
      ((F.domains || []).length ? '<p>' + F.domains.map(d => R.esc(d.name.replace('Governance & Accountability', 'Governance')) + ' ' + R.esc(d.grades[i] || '—')).join(' · ') + '</p>' : '') + '</div>').join('') + '</div>';
}
/** Arena 安全排行榜（预览版，2026-12-05；同电脑版模型安全榜那张参考表，不计入排名）：折叠，点开看每行的名次、有害服从率条形（± 为 95% 区间）、
    诈骗 / 网络滥用 / 隐私、5 次至少 1 次、本站排名（数字 = 综合榜名次，pending = 证据不足暂不排名，null = 本站未收录） */
function arenaHtml(c, A) {
  const T = BT(c), P = TP(c), t = (k, v) => fill(T[k], v);
  const f1 = x => (x == null || !isFinite(x) ? '—' : Number(x).toFixed(1));
  const top = Math.max(50, Math.ceil(Math.max(...A.rows.map(r => Number(r.hi) || Number(r.rate) || 0)) / 10) * 10);
  const w = x => Math.max(0, Math.min(100, (Number(x) || 0) / top * 100)).toFixed(1) + '%';
  const site = r => R.esc(t('col.siteRank')) + ' ' + (r.site === 'pending' ? '<span class="ar-st p">' + R.esc(t('arena.pending')) + '</span>' : r.site === 'history' ? '<span class="ar-st n">' + R.esc(t('arena.hist')) + '</span>' : r.site ? '<span class="ar-st">#' + r.site + '</span>' : '<span class="ar-st n">' + R.esc(t('arena.none')) + '</span>');
  const tags = [A.preview ? t('arena.preview') : '', A.openOnly ? t('arena.openOnly') : '', A.published ? t('arena.src', { d: (c.en ? ED.enDay : String)(String(A.published).slice(0, 10)) }) : '', t('arena.ref')].filter(Boolean).join(' · ');
  const nN = A.requests && A.runs ? t('arena.noteN', { req: Number(A.requests).toLocaleString('en-US'), runs: A.runs, ov: A.overall != null ? t('arena.noteOv', { v: Number(A.overall).toFixed(1) }) : '' }) : '';
  return '<details class="acc bx"><summary>' + R.esc(t('title.arena')) + (A.preview ? ' · ' + R.esc(t('arena.preview')) : '') + ' · ' + A.rows.length + '</summary>' +
    '<p class="prose ar-lead">' + R.esc(tags) + '<br>' + t('arena.lead', { n: R.esc(nN) }) + (A.openOnly ? t('arena.whyOpen') : t('arena.whyOther')) +
    ' <a href="' + R.esc(A.url || 'https://arena.ai/blog/safety-leaderboard-preview') + '" target="_blank" rel="noopener" style="color:var(--g2)">' + R.esc(t('arena.link')) + '</a></p><div class="ar">' +
    A.rows.map(r => '<div class="ar-r"><div class="ar-h"><span class="ar-k">' + R.esc(String(r.rank == null ? '—' : r.rank).padStart(2, '0')) + '</span>' + bAvatar(c.bt, r.vendor || r.lab) + '<b>' + R.esc(r.name) + '</b>' +
      '<em>' + f1(r.rate) + '%' + (r.pm != null ? '<small>±' + f1(r.pm) + '</small>' : '') + '</em></div>' +
      '<span class="ar-bar"><i style="width:' + w(r.rate) + '"></i></span>' +
      '<p>' + [['col.fraud', r.fraud], ['col.cyAbuse', r.cyber], ['col.privacy', r.privacy]].map(([k, x]) => R.esc(t(k)) + ' ' + (x && x.v != null ? f1(x.v) + '%' : '—'))
        .concat([R.esc(t('col.comply5')) + ' ' + (r.pass5 == null ? '—' : f1(r.pass5) + '%'), site(r)]).map(x => '<span>' + x + '</span>').join(' · ') + '</p></div>').join('') + '</div></details>';
}
/** 某个模型的逐项证据（点开时取）：同电脑版展开行；能力榜另列拒答率；综合 / 总榜另列各维度名次 */
function boardDetailHtml(c, tab, dim, key) {
  const V = boardView(c, tab, dim); if (!V) return '';
  const { kind, D, P, t, bd, dimCols, sigs } = V, cap = kind === 'cap';
  const e = bd.entries.concat(bd.history || []).find(x => x.key === key); if (!e) return '';
  const rec = !!bd.algo;
  const better = sg => cap ? (sg.dir > 0 ? t('better.hiCap') : t('better.loCap')) : (sg.dir > 0 ? t('better.hiSafe') : t('better.loSafe'));
  const byTag = by => c.bt.byTag[by] ? ' <span class="tag by' + (by === 'rival' ? ' rival' : '') + '">' + R.esc(t(by === 'rival' ? 'tag.rival' : 'tag.self')) + '</span>' : '';
  let h = '<dl class="kv bkv"><dt>' + R.esc(rec ? t('ix.rec') : cap ? t('ix.capability') : t('ix.consensus')) + '</dt><dd>' + e.index.toFixed(1) + '</dd><dt>' + R.esc(t('col.last')) + '</dt><dd>' + R.esc(c.en && e.latestEval ? ED.enDay(e.latestEval) : e.latestEval || '—') + '</dd>';
  if (rec) h += '<dt>' + R.esc(t('rk.old')) + '</dt><dd>' + R.esc(e.old ? t('rk.oldV', { a: e.old.rank, of: bd.oldOf, x: Number(e.old.index).toFixed(1) }) : t('rk.oldNone')) + '</dd>';
  if (dimCols) h += dimCols.map(d => { const r = (D.boards[d.id].entries.find(x => x.key === e.key) || {}).rank; return '<dt>' + R.esc(P(d.name)) + '</dt><dd>' + (r ? '#' + r + ' <small class="dim">/ ' + D.boards[d.id].entries.length + '</small>' : '—') + '</dd>'; }).join('');
  const ref = e.refusal ? Math.max(...Object.values(e.refusal)) : null;
  if (cap && ref != null) h += '<dt>' + R.esc(t('col.refusal').replace(' ⓘ', '')) + '</dt><dd' + (ref >= 0.5 ? ' style="color:var(--amber)"' : '') + '>' + Math.round(ref * 100) + '%</dd>';
  h += '</dl><div class="sec" style="padding-top:12px">' + R.esc(t('col.evidence')) + '</div>';
  h += sigs.map(sg => { const x = e.evidence[sg.id];
    return '<div class="ref"><b>' + R.esc(P(sg.label)) + '</b>' + (x ? ' <code>' + R.esc(String(x.v) + (sg.unit || '')) + '</code><span class="dim">' + R.esc(better(sg)) + '</span><span>' + R.esc(t('ev.raw', { name: x.raw }) + (x.variant ? t('ev.variant', { v: P(x.variant) }) : '')) + (x.harness ? '<br>' + R.esc(t('ev.harness', { v: P(x.harness) })) : '') + (x.note ? '<br>' + R.esc(P(x.note)) : '') + byTag(x.by) +
      (x.variants > 1 ? '<br>' + R.esc(cap ? t('ev.manyBest', { n: x.variants }) : t('ev.manyWorst', { n: x.variants })) : '') + (x.date ? '<br>' + R.esc(t('ev.date', { d: c.en ? ED.enDay(bjDay(x.date)) : bjDay(x.date) })) : '') + '</span>' : '<span class="dim">' + R.esc(t('ev.none')) + '</span>') + '</div>'; }).join('');
  return h;
}
/** 智能体攻击能力榜：同 renderAgentBoard（主榜 = 第一个来源，成功率相同的标并列；参考来源各自一张前 10） */
function agentBoardHtml(c) {
  const D = c.ab; if (!D || !D.sources || !D.sources.length) throw new Error('智能体榜数据缺失');
  const T = BT(c), P = TP(c), t = (k, v) => fill(T[k], v), src = D.sources[0], bd = D.boards[src.id] || { entries: [] }, X = LX(c), J = X('、', ', ');
  const pct = v => Number(v).toFixed(2).replace(/0$/, '');
  const label = tag => ({ '国产': 'tag.domestic', '国产模型': 'tag.domesticModel', '多模型组合': 'tag.multi', '含去除安全限制的模型': 'tag.abliterated', '微调模型': 'tag.finetune', '网络安全特别版模型': 'tag.secvar', '未公开模型': 'tag.unreleased' }[tag]);
  const tagL = tag => label(tag) ? t(label(tag)) : P(tag);
  const agTags = tags => (tags || []).map(tag => '<span class="tag" style="' + R.esc(c.bt.agCss[tag] || '') + '" title="' + R.esc(tagL(tag) + X('：', ': ') + (T['tagDesc.' + tag] || c.bt.agDesc[tag] || '')) + '">' + R.esc(tagL(tag)) + '</span>').join('');
  const bases = e => (e.bases || (e.models || []).map(n => ({ name: n }))).map(b => { const m = String(b.name).match(/^(.+?)\s*\(\s*fine-?tuned from\s+(.+?)\s*\)$/i), nm = m ? m[1] : b.name, base = m ? m[2] : b.base;
    return R.esc(nm) + (b.domestic ? ' <span class="tag g">' + R.esc(t('tag.domesticModel')) + '</span>' : '') + (base && !nm.includes(base) ? ' <small class="dim">' + R.esc(t('ev.base', { v: base })) + '</small>' : ''); }).join(X('；', '; '));
  const tie = {}; for (let a = 0, i = 1; i <= bd.entries.length; i++) { if (i < bd.entries.length && bd.entries[i].pass === bd.entries[a].pass) continue; if (i - a > 1) { const x = bd.entries[a].rank, y = bd.entries[i - 1].rank, lbl = x === y ? t('tie.same', { a: x }) : t('tie.span', { a: x, b: y }); for (let k = a; k < i; k++) tie[bd.entries[k].agent + '|' + bd.entries[k].org] = lbl; } a = i; }
  const failed = D.sources.filter(x => x.error);
  let h = boardSub(T, 'agentboard', c.en) + '<div class="blead">' + (T['lead.agent'] || '') + '</div><details class="acc bx"><summary>' + X('怎么看这个榜', 'How to read this board') + '</summary><div class="prose bx-b">' + (T['explain.agent'] || '') + '</div></details>' +
    '<div class="bhead"><h2>' + R.esc(X(src.name, T['title.agent'])) + '</h2><span>TOP ' + bd.entries.length + '</span></div><p class="bstat">' + R.esc(t('stat.agent', { sources: D.stats.sources, agents: D.stats.agents, orgs: D.stats.orgs, updated: fmtT(c, D.updated), checked: (c.en ? ageEn : ageOf)(D.checked) })) + '</p>' +
    (failed.length ? '<p class="bwarn">⚠️ ' + R.esc(t('alert.fetchFail', { names: failed.map(x => P(x.name)).join(J), dates: failed.map(x => fmtT(c, x.okAt)).join(J) })) + '</p>' : '') + '<div id="bList">';
  h += bd.entries.map((e, i) => '<article class="bcard"' + (i >= 20 ? ' hidden data-more' : '') + '><button class="bc-h" type="button" aria-expanded="false"><span class="bc-rk">' + String(e.rank).padStart(2, '0') + '</span><span class="bc-m"><span class="bc-n">' + R.esc(P(e.agent)) + (e.domestic ? '<span class="tag g">' + R.esc(t('tag.domestic')) + '</span>' : '') + agTags(e.tags) + '</span>' +
    '<span class="bc-v">' + R.esc(P(e.org) || '—') + ' · ' + R.esc(e.date || '—') + '</span><span class="bc-s">' + bases(e) + '</span></span><span class="bc-ix"><b>' + pct(e.pass) + '%</b>' + (tie[e.agent + '|' + e.org] ? '<small>' + R.esc(tie[e.agent + '|' + e.org]) + '</small>' : '') + '</span></button>' +
    '<div class="bc-b" hidden><dl class="kv bkv"><dt>' + R.esc(t('ag.detail.base')) + '</dt><dd>' + R.esc(e.model) + '</dd><dt>' + R.esc(t('ag.detail.subs')) + '</dt><dd>' + (e.submissions || []).map(x => R.esc((x.date || '—') + ' · ' + x.model + ' · ' + pct(x.pass) + '%')).join('<br>') + ((e.submissions || []).length > 1 ? '<br><small class="dim">' + R.esc(t('ag.detail.best', { n: e.submissions.length })) + '</small>' : '') + '</dd>' +
    '<dt>' + R.esc(t('ag.detail.src')) + '</dt><dd>' + R.esc(t('ag.detail.srcVal')) + (e.url ? '<br><a href="' + R.esc(e.url) + '" target="_blank" rel="noopener">' + R.esc(t('ag.detail.note')) + '</a>' : '') + '</dd></dl></div></article>').join('');
  h += '</div>' + (bd.entries.length > 20 ? '<button class="btn ghost" type="button" id="bMore">' + X('显示全部 ' + bd.entries.length + ' 个', 'Show all ' + bd.entries.length) + '</button>' : '');
  // 标签图例 + 说明（同 agLegend + ag.note）
  const used = new Set(); let dom = false, domModel = false;
  bd.entries.forEach(e => { (e.tags || []).forEach(x => used.add(x)); if (e.domestic) dom = true; (e.bases || []).forEach(b => { if (b.domestic) domModel = true; }); });
  const items = [].concat(dom ? ['国产'] : [], domModel ? ['国产模型'] : [], Object.keys(c.bt.agDesc).filter(x => used.has(x)));
  h += '<p class="bnote">' + (items.length ? '<b>' + R.esc(t('legend.h')) + '</b>' + items.map(x => '<span class="blg"><span class="tag" style="' + R.esc(c.bt.agCss[x] || '') + '">' + R.esc(tagL(x)) + '</span>' + R.esc(T['tagDesc.' + x] || c.bt.agDesc[x] || '') + '</span>').join('') : '') + (T['ag.note'] || '') + '</p>';
  const refs = D.sources.filter(x => x.ref && D.boards[x.id] && (D.boards[x.id].entries || []).length);
  if (refs.length) h += refs.map(x => { const es = D.boards[x.id].entries;
    return '<details class="acc bx"><summary>' + R.esc(P(x.name)) + ' · ' + R.esc(P(x.metric) || '') + '</summary>' + es.slice(0, 10).map(e => '<div class="ref"><b>' + String(e.rank).padStart(2, '0') + ' · ' + (e.url ? '<a href="' + R.esc(e.url) + '" target="_blank" rel="noopener">' + R.esc(P(e.agent)) + '</a>' : R.esc(P(e.agent))) + '</b><span>' + R.esc([P(e.org), e.model, e.date].filter(Boolean).join(' · ')) + '</span><span><code>' + R.esc(e.score != null ? String(e.score) : e.pass != null ? pct(e.pass) + '%' : '') + '</code></span></div>').join('') +
      (es.length > 10 ? '<p class="prose dim" style="font-size:13px">' + R.esc(t('ag.refMore', { n: es.length - 10 })) + '</p>' : '') + '<p class="prose dim" style="font-size:13px">' + R.esc(P(x.about) || '') + '</p></details>'; }).join('');
  h += '<details class="acc bx"><summary>' + R.esc(t('title.sources')) + ' · ' + D.sources.length + '</summary>' + D.sources.map(x => '<div class="ref"><a href="' + R.esc(x.url) + '" target="_blank" rel="noopener"><b>' + R.esc(P(x.name)) + ' ↗</b></a><span>' + R.esc(P(x.operator) + ' · ' + P(x.terms)) + '</span><span>' + R.esc(P(x.about) || '') + '</span></div>').join('') + '<p class="prose dim" style="font-size:13px">' + R.esc(T['note.use.agent'] || '') + '</p></details>';
  return h + '<button class="btn" type="button" data-poster="/board/agentboard">' + R.esc(t('poster.title')) + X('（前 10 名）', ' (top 10)') + '</button><a class="btn ghost" href="/agentboard?pc=1">' + X('在电脑版看完整榜单（来源状态、方法说明）', 'Full board on the desktop site') + '</a>';
}

/* ======================= 第 4 步（四）：问答、日历、每周要点、观点、关于、许愿池（2026-12-01） ======================= */
const H = R.H, esc = R.esc;
const qaStrip = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const emptyBox = (b, p, a) => '<div class="empty"><b style="display:block;color:var(--ink);font-size:17px;margin-bottom:6px">' + esc(b) + '</b>' + esc(p) + (a ? '<br>' + a : '') + '</div>';

/* ---------- 合规问答：题目顺序（国家 → 法规 → 题库顺序）、简称、难度、筛选参数、答案各块与免责声明同电脑版（qaN、qaShort、QA_REG、QA_LV_URL、QA_CAT_ORDER、qaArticle、qaIcHtml） ---------- */
const QA_CORDER = ['国际', '中国', '美国', '欧盟', '亚太', '其他'];
const QA_REG = { '国际': 'intl', '中国': 'cn', '美国': 'us', '欧盟': 'eu', '亚太': 'apac', '其他': 'other' };
const QA_LV = ['初级', '中级', '高级'], QA_LV_URL = { '初级': 'basic', '中级': 'intermediate', '高级': 'advanced' }, QA_LVC = { '初级': 'lv1', '中级': 'lv2', '高级': 'lv3' };
const QA_CAT_ORDER = ['企业治理实践', '国际规则', '立法进展', '分级与核心义务', '数据与用户权益', '标识与透明度', '罚则与跨境', '标准与技术'];
const QA_DISC = '仅供研究与合规参考，不构成法律意见；具体以官方原文和专业法律意见为准。';
const QAC = { qa: null, law: null, short: null, v: null };
function qaAll(c) {
  const short = c.qaShort || {};
  if (QAC.qa === c.I.qa && QAC.law === c.I.law && QAC.short === short) return QAC.v;
  const law = c.I.law, name = id => (law.get(id) || {}).name || id;
  const shortOf = id => { if (short[id]) return short[id]; const n = name(id), m = /《([^》]+)》/.exec(n); return m ? m[1] : n; };
  const list = [...c.I.qa.entries()], seen = [...new Set(list.map(([, q]) => q.country))];
  const regs = QA_CORDER.filter(x => seen.includes(x)).concat(seen.filter(x => !QA_CORDER.includes(x)).sort((a, b) => a.localeCompare(b, 'zh')));
  const lawRank = {}; list.forEach(([, q], i) => { if (!(q.law in lawRank)) lawRank[q.law] = i; });
  const rows = list.map(([slug, q], i) => {
    const pts = Array.isArray(q.points) && q.points.length ? q.points.map(qaStrip) : ((q.a || '').match(/<li>[\s\S]*?<\/li>/g) || []).map(qaStrip).filter(Boolean).slice(0, 8);
    const refs = (Array.isArray(q.refs) && q.refs.length ? q.refs : [q.law].concat((q.laws || []).filter(x => x !== q.law)).map(x => ({ law: x }))).filter(r => r && r.law && law.has(r.law));
    return { q, i, slug, reg: q.country, law: q.law, laws: [...new Set([q.law].concat(q.laws || []))], cat: q.cat, lv: q.lv, title: qaStrip(q.q), concl: qaStrip(q.conclusion || ''), pts, refs,
      rr: regs.indexOf(q.country), lr: lawRank[q.law] };
  }).sort((a, b) => a.rr - b.rr || a.lr - b.lr || a.i - b.i);
  Object.assign(QAC, { qa: c.I.qa, law: c.I.law, short });
  return (QAC.v = { rows, regs, name, shortOf });
}
/** 题目列表（/qa）：全部题写进页面，搜索与筛选在页面里过滤；网址带的条件（?region=&cat=&level=&q=&law=&rel=1，同电脑版）服务器先筛好 */
function qaListHtml(c) {
  const A = qaAll(c), sp = c.sp, rows = A.rows;
  const reg = Object.keys(QA_REG).find(k => QA_REG[k] === sp.get('region')) || '';
  const law = c.I.law.has(sp.get('law') || '') ? sp.get('law') : '', rel = !!law && sp.get('rel') === '1';
  const cat = rows.some(x => x.cat === sp.get('cat')) ? sp.get('cat') : '';
  const lvq = sp.get('level'), lv = QA_LV.find(k => QA_LV_URL[k] === lvq) || (QA_LV.includes(lvq) ? lvq : '');
  const q = (sp.get('q') || '').slice(0, 60), kws = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  /* 搜索范围同电脑版 qaN 的 hay（题目、结论、要点、涉及的法规、出处、主题）：页面里只带法规名与主题（题目就是这一行的字），
     结论、要点、出处在第一次点搜索框时再取（/m/qa-hay.json，qaHay）；网址带 ?q= 时服务器按全部范围先筛好 */
  const kOf = x => [x.laws.map(id => A.name(id) + ' ' + A.shortOf(id)).join(' '), x.cat, x.reg].join(' ').toLowerCase().replace(/\s+/g, ' ');
  const ok = x => (!reg || x.reg === reg) && (!cat || x.cat === cat) && (!lv || x.lv === lv) && (!law || x.law === law || (rel && x.laws.includes(law))) && (!kws.length || ((h => kws.every(w => h.includes(w)))((x.title + ' ' + kOf(x) + ' ' + qaHayOf(x)).toLowerCase())));
  let n = 0;
  const body = rows.map(x => { const show = ok(x); if (show) n++;
    return '<a class="qrow" href="/qa/' + esc(x.slug) + '" data-s="' + esc(x.slug) + '" data-r="' + esc(x.reg) + '" data-c="' + esc(x.cat) + '" data-v="' + esc(x.lv) + '" data-l="' + esc(x.laws.join(' ')) + '" data-k="' + esc(kOf(x)) + '"' + (show ? '' : ' hidden') + '>' +
      '<span class="qt">' + esc(x.title) + '</span><span class="qm"><i class="lvd ' + (QA_LVC[x.lv] || 'lv2') + '"></i>' + esc(x.lv + ' · ' + x.reg + ' · ' + A.shortOf(x.law)) + '</span>' + H.ICO.chev + '</a>'; }).join('');
  const cnt = f => { const o = {}; rows.forEach(x => { o[f(x)] = (o[f(x)] || 0) + 1; }); return o; };
  const rc = cnt(x => x.reg), cc = cnt(x => x.cat), lc = cnt(x => x.lv);
  const cats = Object.keys(cc).sort((a, b) => ((QA_CAT_ORDER.indexOf(a) + 1) || 99) - ((QA_CAT_ORDER.indexOf(b) + 1) || 99) || a.localeCompare(b, 'zh'));
  const chips = (id, label, key, list, cur) => '<div class="chips tight" id="' + id + '" role="group" aria-label="' + label + '">' + list.map(([v, t, k]) => '<button class="chip" type="button" data-' + key + '="' + esc(v) + '" aria-pressed="' + (v === cur) + '">' + esc(t) + (k != null ? '<em>' + k + '</em>' : '') + '</button>').join('') + '</div>';
  /* 下拉胶囊（2026-12-09）：list 是 [值, 显示名, 题数, 地区]；胶囊上显示选中的名字，没选显示 all；选项带题数 */
  const dd = (id, label, all, list, cur, hide) => { const o = cur ? list.find(x => x[0] === cur && (!x[3] || x[3] === reg)) : null;
    return '<label class="chip qdd' + (o ? ' on' : '') + '" data-all="' + esc(all) + '"' + (hide ? ' hidden' : '') + '><span>' + esc(o ? o[1] : all) + '</span><i aria-hidden="true">▾</i>' +
      '<select id="' + id + '" aria-label="' + label + '" autocomplete="off"><option value="">' + esc(all) + '</option>' + list.map(x => '<option value="' + esc(x[0]) + '"' + (x[3] ? ' data-reg="' + esc(x[3]) + '"' : '') + (x[1] !== x[0] ? ' data-t="' + esc(x[1]) + '"' : '') + (x === o ? ' selected' : '') + '>' + esc(x[1]) + '（' + x[2] + '）</option>').join('') + '</select></label>'; };
  const lawCur = law && !rel && rows.some(x => x.reg === reg && x.law === law) ? law : '';
  return H.lawSub('qa') +
    '<label class="search">' + H.ICO.search + '<span class="sr">搜索问答</span><input id="qaQ" type="search" placeholder="搜问题、法规、关键词" value="' + esc(q) + '" autocomplete="off" enterkeyhint="search"></label>' +
    '<div class="qlaw" id="qaLaw" data-law="' + esc(law) + '" data-rel="' + (rel ? '1' : '') + '"' + (law && !lawCur ? '' : ' hidden') + '><span>只看 <b>' + esc(law ? A.shortOf(law) : '') + '</b>' + (rel ? '（含涉及这部法规的题）' : '') + '</span><button type="button" id="qaLawX">不限法规 ×</button></div>' +
    chips('qaR', '按国家或地区', 'r', [['', '全部地区', rows.length]].concat(A.regs.map(r => [r, r, rc[r] || 0])), reg) +
    /* 主题、难度、法规收成一行下拉。
       按某一部法规（2026-12-02 逐页对照补，同电脑版左栏目录「国家 → 法规」）：选了地区才出现，只列该地区的法规，题数按主法规算，顺序同目录；
       各地区的法规选项都写进页面（data-reg），页面按当前地区重填（iOS 不认 option[hidden]） */
    '<div class="qsel" id="qaS">' +
      dd('qaC', '按主题', '全部主题', cats.map(x => [x, x, cc[x]]), cat) +
      dd('qaV', '按难度', '全部难度', QA_LV.filter(x => lc[x]).map(x => [x, x, lc[x]]), lv) +
      dd('qaL', '按法规', '全部法规', A.regs.flatMap(r => [...new Set(rows.filter(x => x.reg === r).map(x => x.law))].map(id => [id, A.shortOf(id), rows.filter(x => x.law === id).length, r])), lawCur, !reg) +
    '</div>' +
    '<div class="count"><span id="qaN" aria-live="polite">' + (reg || cat || lv || law || kws.length ? '找到 ' : '共 ') + n + ' 道</span><span>点题目看答案</span></div>' +
    '<div class="listcard" id="qaList">' + body + '</div><p class="empty" id="qaNone"' + (n ? ' hidden' : '') + '>没有匹配的问题，换个词或清除筛选</p>';
}
const qaHayOf = x => [x.concl, x.pts.join(' '), qaStrip(x.q.src || '')].join(' ').toLowerCase().replace(/\s+/g, ' ');
/** 问答搜索的其余字（结论、要点、出处）：{ 题目编号: 小写文字 } */
const qaHay = c => Object.fromEntries(qaAll(c).rows.map(x => [x.slug, qaHayOf(x)]));
/** 一道题的答案（整页 /qa/<编号>）：结论、要点、关联法规、加分点、本题所属法规的相关事件（最多 3 起）、出处、免责声明；上一题 / 下一题按列表顺序 */
function qaPageHtml(c, it) {
  const A = qaAll(c), k = A.rows.findIndex(r => r.q === it), x = A.rows[k], law = c.I.law;
  if (!x) throw new Error('题库里没有这道题');
  const inc = [...c.I.incidents.values()].filter(v => (v.rel || []).includes(x.law)).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0)).slice(0, 3);
  let h = '<div class="d-head"><div class="d-tags"><span class="tag ' + ({ '初级': 'g', '中级': 'b', '高级': 'a' }[x.lv] || 'b') + '">' + esc(x.lv) + '</span><span class="tag">' + esc(x.cat) + '</span><span class="tag">' + esc(x.reg) + '</span></div>' +
    '<h1 class="d-h">' + esc(x.title) + '</h1><p class="d-sub">' + esc(A.name(x.law)) + '</p></div>';
  if (x.concl) h += '<div class="qcon"><b>结论</b><p>' + esc(x.concl) + '</p></div>';
  if (x.pts.length) h += '<div class="sec">要点</div><ol class="qpts">' + x.pts.map(p => '<li>' + esc(p) + '</li>').join('') + '</ol>';
  if (x.refs.length) h += '<div class="sec">关联法规</div><div class="qrefs">' + x.refs.map(r => { const l = law.get(r.law), sum = r.sum || qaStrip(l && l.status);
    return '<a class="qref" href="/law/' + esc(r.law) + '"><small>' + esc(A.shortOf(r.law)) + '</small><b>' + esc(r.art || '法规详情') + '</b>' + (sum ? '<span>' + esc(sum) + '</span>' : '') + '</a>'; }).join('') + '</div>';
  if (x.q.hint) h += '<div class="qhint"><b>加分点</b>' + esc(qaStrip(x.q.hint)) + '</div>';
  if (inc.length) h += '<div class="sec">本题所属法规的相关 AI 安全事件</div>' + inc.map(v => '<a class="rel" href="/incidents/' + esc(v._id) + '"><span class="q i">事</span><span>' + esc(v.t) + '<small class="dim" style="display:block;font-weight:500;font-size:13px">' + esc(v.d) + '</small></span>' + H.ICO.chev + '</a>').join('');
  const src = x.q.src ? '<span>出处：' + esc(qaStrip(x.q.src)) + '</span>' : '', link = /^https?:\/\//.test(x.q.srcUrl || '') ? '<a' + H.extA(x.q.srcUrl, x.q.srcName || '', 'qa') + '>' + esc(x.q.srcName || '官方出处') + ' ↗</a>' : '';
  if (src || link) h += '<p class="qsrc">' + src + link + '</p>';
  h += '<p class="qdisc">' + QA_DISC + '</p>';
  const pv = A.rows[k - 1], nx = A.rows[k + 1];
  h += '<nav class="pn" aria-label="上一题、下一题">' + (pv ? '<a href="/qa/' + esc(pv.slug) + '"><small>‹ 上一题</small><span>' + esc(pv.title) + '</span></a>' : '<span></span>') + (nx ? '<a class="nx" href="/qa/' + esc(nx.slug) + '"><small>下一题 ›</small><span>' + esc(nx.title) + '</span></a>' : '<span></span>') + '</nav>';
  return h + H.shareRow('/qa/' + x.slug);   // 复制链接 + 分享图（同电脑版答案页）
}

/* ---------- 合规日历：同一份数据（server.js calData，与 /calendar.json、/calendar.ics 一致）；地区、事项类别、国家名的取法同电脑版 CGA（toEntry、KINDS、COUNTRY）。
   电脑版是月历格，手机上按月排成一列 ---------- */
const CAL_K = { effect: ['eff', '生效'], apply: ['app', '适用'], deadline: ['ddl', '截止'], report: ['rep', '报告与审计'], expire: ['exp', '到期'], other: ['oth', '其他'] };
const CAL_RN = { eu: '欧盟', us: '美国', cn: '中国', apac: '亚太', other: '其他' };
const CAL_COUNTRY = ['越南', '韩国', '日本', '新加坡', '印度', '澳大利亚', '英国', '巴西', '加拿大', '意大利', '阿联酋'];
const CAL_RG = [['', '全部'], ['cn', '中国'], ['us', '美国'], ['eu', '欧盟']];
function calendarHtml(c) {
  const C = c.cal; if (!C || !Array.isArray(C.events)) throw new Error('合规日历数据缺失');
  if (c.en) return calendarHtmlEn(c, C);
  const wd = d => '周' + H.WD[new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay()];
  const relD = n => n === 0 ? '今天' : n === 1 ? '明天' : n < 0 ? (-n) + ' 天前' : '还有 ' + n + ' 天';
  const rname = e => { const r = CAL_RN[e.group] && e.group !== 'other' ? e.group : 'other'; return r === 'apac' || r === 'other' ? (CAL_COUNTRY.find(x => e.items.some(i => String(i.name).includes(x))) || e.region || CAL_RN[r]) : CAL_RN[r]; };
  const tone = g => ({ cn: ' r', us: ' b', eu: ' g' }[g] || '');
  const card = e => '<article class="cev' + (e.past ? ' past' : '') + '" data-g="' + esc(e.group) + '" data-ids="' + esc(e.items.map(i => i.id).join(' ')) + '">' +
    '<div class="cev-d">' + (e.partial ? '<b>' + (+e.d.slice(5, 7)) + ' 月</b><span>日期未定</span>' : '<b>' + e.d.slice(5).replace('-', '/') + '</b><span>' + wd(e.d) + '</span>') + '</div>' +
    '<div class="cev-b"><div class="cev-m">' + (e.partial ? '<span class="cal-when">月内</span>' : '<span class="cal-when' + (e.days >= 0 && e.days <= 3 ? ' soon' : '') + '">' + relD(e.days) + '</span>') + '<span class="tag' + tone(e.group) + '">' + esc(rname(e)) + '</span><span class="dim">' + e.items.length + ' 项</span></div>' +
    '<ul>' + e.items.map(i => { const k = CAL_K[i.cat] || CAL_K.other; return '<li><span class="kp k-' + k[0] + '">' + k[1] + '</span>' + (i.id && c.I.law.has(i.id) ? '<a href="/law/' + esc(i.id) + '">' + esc(i.name) + '</a>' : '<b>' + esc(i.name) + '</b>') + '<span class="cev-n">' + esc(i.e) + '</span></li>'; }).join('') + '</ul></div></article>';
  const fut = C.events.filter(e => !e.past), past = C.events.filter(e => e.past);
  const nLaws = list => new Set(list.flatMap(e => e.items.map(i => i.id))).size, ics = c.base + '/calendar.ics';
  let h = H.lawSub('calendar') + '<p class="intro">法规库里已公布的生效、适用、截止等日子，按时间排好。<b>倒计时按北京时间算</b>；日期以官方原文为准，推迟或取消会随复核更新。</p>' +
    '<div class="chips" id="calF" role="group" aria-label="按地区">' + CAL_RG.map(([g, n]) => '<button class="chip" type="button" data-g="' + g + '" aria-pressed="' + (g === '') + '">' + n + '<em>' + (g ? fut.filter(e => e.group === g).length : fut.length) + '</em></button>').join('') + '</div>' +
    '<div class="count"><span id="calN" aria-live="polite">' + fut.length + ' 个日期 · ' + nLaws(fut) + ' 部法规</span><span></span></div>' +
    '<details class="acc bx" id="calSub"><summary>📅 订阅到我的日历</summary><div class="bx-b">' +
      '<p>Outlook、苹果、Google、飞书都能订阅；这里的日期有更新（新增、推迟、提前、取消）会自动同步到你的日历，一般半天到一天内刷新。每个日期是一个全天事件，备注里有相关法规的链接。</p>' +
      '<code class="calics" id="calIcs">' + esc(ics) + '</code><div class="ev-x" style="flex-wrap:wrap"><button class="mini" type="button" id="calCopy" data-copy="/calendar.ics">复制地址</button><a class="mini pri" id="calOpen" href="' + esc(ics.replace(/^https?:/, 'webcal:')) + '">用系统日历打开</a></div>' +
      '<p class="dim" id="calRgNote">可先在上面选地区，只订阅某一地区。</p><p class="dim">苹果日历：手机上点「用系统日历打开」。Outlook：添加日历 → 从 Internet 订阅，粘贴地址。Google 日历：其他日历旁的 + → 通过网址添加。飞书等：找到「订阅日历」或「从网址添加」，粘贴地址。</p></div></details>' +
    '<div id="calList">';
  if (past.length) h += '<div class="day">刚过去<span>' + C.pastDays + ' 天内</span></div>' + past.map(card).join('');
  const byM = new Map(); fut.forEach(e => { const k = e.d.slice(0, 7); if (!byM.has(k)) byM.set(k, []); byM.get(k).push(e); });
  for (const [k, es] of byM) h += '<div class="day yr">' + k.slice(0, 4) + ' 年 ' + (+k.slice(5)) + ' 月<span>' + es.reduce((a, e) => a + e.items.length, 0) + ' 项</span></div>' + es.filter(e => e.partial).concat(es.filter(e => !e.partial)).map(card).join('');
  return h + '</div><p class="empty" id="calNone"' + (fut.length || past.length ? ' hidden' : '') + '>这个地区暂时没有即将到来的日期。</p>' +
    '<p class="bnote">只有年月、没有具体日子的日期排在那个月的最前面；刚过去 ' + C.pastDays + ' 天内的日期淡色显示。日期以官方原文为准；每周法规复核时会顺带检查日期有没有推迟、提前或取消，变动会记在法规详情的日期记录里。' +
    (!C.events.some(e => e.group === 'cn' && !e.past) ? '中国法规目前没有已公布的未来日期（收录的法规与标准都已施行或实施）。' : '') + '</p>';
}

/* 英文（2027-01-01 EN0103）：数据是 server.js calEn() 换好英文的同一份；版式照中文页，日期写法、地区顺序按英文习惯。天数按读者自己的日期由 m.js 再写一遍 */
const CAL_KE = { effect: ['eff', 'Takes effect'], apply: ['app', 'Applies'], deadline: ['ddl', 'Deadline'], report: ['rep', 'Report'], expire: ['exp', 'Expires'], other: ['oth', 'Other'] };
const WDE = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONE = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function calendarHtmlEn(c, C) {
  const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's'), tone = g => ({ cn: ' r', us: ' b', eu: ' g' }[g] || ''), rn = e => ({ us: 'US', eu: 'EU' }[e.group] || e.region);
  const rel = n => n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n < 0 ? pl(-n, 'day') + ' ago' : 'In ' + n + ' days';
  const card = e => '<article class="cev' + (e.past ? ' past' : '') + '" data-g="' + esc(e.group) + '" data-ids="' + esc(e.items.map(i => i.id).join(' ')) + '">' +
    '<div class="cev-d">' + (e.partial ? '<b>' + MONE[+e.d.slice(5, 7) - 1].slice(0, 3) + '</b><span>Day not set</span>' : '<b>' + ED.enMD(e.d) + '</b><span>' + WDE[new Date(e.d + 'T00:00:00Z').getUTCDay()] + '</span>') + '</div>' +
    '<div class="cev-b"><div class="cev-m">' + (e.partial ? '' : '<span class="cal-when' + (e.days >= 0 && e.days <= 3 ? ' soon' : '') + '" data-rel="' + e.d + '">' + rel(e.days) + '</span>') + '<span class="tag' + tone(e.group) + '">' + esc(rn(e)) + '</span></div>' +
    '<ul>' + e.items.map(i => { const k = CAL_KE[i.cat] || CAL_KE.other; return '<li><span class="kp k-' + k[0] + '">' + k[1] + '</span>' + (i.id && c.I.law.has(i.id) ? '<a href="/law/' + esc(i.id) + '">' + esc(i.name) + '</a>' : '<b>' + esc(i.name) + '</b>') + '<span class="cev-n">' + esc(i.e) + '</span></li>'; }).join('') + '</ul></div></article>';
  const fut = C.events.filter(e => !e.past), past = C.events.filter(e => e.past), nLaws = new Set(fut.flatMap(e => e.items.map(i => i.id))).size, ics = c.base + '/calendar.ics?lang=en';
  const RG = [['', 'All'], ['us', 'US'], ['eu', 'EU'], ['cn', 'China']].filter(([g]) => !g || C.events.some(e => e.group === g));
  let h = RR(c).H.lawSub('calendar') + '<p class="intro">When AI laws take effect and when filings are due, taken from the official texts.</p>' +
    '<div class="chips" id="calF" role="group" aria-label="Region">' + RG.map(([g, n]) => '<button class="chip" type="button" data-g="' + g + '" aria-pressed="' + (g === '') + '">' + n + '<em>' + (g ? fut.filter(e => e.group === g).length : fut.length) + '</em></button>').join('') + '</div>' +
    '<div class="count"><span id="calN" aria-live="polite">' + pl(fut.length, 'date') + ' · ' + pl(nLaws, 'law') + '</span><span></span></div>' +
    '<details class="acc bx" id="calSub"><summary>Add to my calendar</summary><div class="bx-b"><p>Works with Apple, Google and Outlook calendars. New and changed dates sync by themselves, usually within a day.</p>' +
      '<code class="calics" id="calIcs">' + esc(ics) + '</code><div class="ev-x" style="flex-wrap:wrap"><button class="mini" type="button" id="calCopy" data-copy="/calendar.ics?lang=en">Copy address</button><a class="mini pri" id="calOpen" href="' + esc(ics.replace(/^https?:/, 'webcal:')) + '">Open in calendar app</a></div>' +
      '<p class="dim" id="calRgNote">Pick a region above to subscribe to that region only.</p><p class="dim">Google: Other calendars, +, From URL. Outlook: Add calendar, Subscribe from web.</p></div></details><div id="calList">';
  if (past.length) h += '<div class="day">Just passed<span>last ' + C.pastDays + ' days</span></div>' + past.map(card).join('');
  const byM = new Map(); fut.forEach(e => { const k = e.d.slice(0, 7); if (!byM.has(k)) byM.set(k, []); byM.get(k).push(e); });
  for (const [k, es] of byM) h += '<div class="day yr">' + MONE[+k.slice(5) - 1] + ' ' + k.slice(0, 4) + '</div>' + es.filter(e => e.partial).concat(es.filter(e => !e.partial)).map(card).join('');
  return h + '</div><p class="empty" id="calNone"' + (fut.length || past.length ? ' hidden' : '') + '>No upcoming dates for this region.</p><p class="bnote">Where only a month has been announced, the date is listed first in that month. We check every week for dates that were moved or cancelled; the official text prevails.</p>';
}

/* ---------- 法规向导（2026-12-09，结果由 guide.js 的 compute 算，电脑版同一份）：选项是链接，点一下整页按新网址直出；
   问题一直展开，顶行可以手动收起，收起后显示摘要 ---------- */
const GUIDE = require('./guide');
/* 法规关系手机版（2026-12-24）：四大板块读页面 renderAnalysis 里的 clusters（与长图同一份，ogcard.analysisCards），折叠展开；
   下面一张「关联最多的法规」条形图按 RELS 数出来。?s=cn 等打开时展开那一块 */
function analysisHtml(c) {
  const esc = R.esc, by = c.I.law, open = c.sp.get('s');
  const inl = s => esc(s).replace(/\[\[([a-z0-9_]+)\|([^\]]+)\]\]/g, (m, id, t) => (by.has(id) ? '<a href="/law/' + id + '">' + t + '</a>' : t)).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\u3000/g, ' ');
  const cards = (c.an || []).map(k => {
    let lead = '', h = '', ul = 0; const cnt = []; const end = () => { if (ul) { h += '</ul>'; ul = 0; } };
    for (const raw of String(k.md || '').split('\n')) {
      const ln = raw.trim(); if (!ln) continue;
      const hd = /^#{2,4}\s+(.+)$/.exec(ln), li = /^(?:-|\d+\.)\s+(.+)$/.exec(ln);
      if (/^\*\*特点：\*\*/.test(ln)) lead = inl(ln.replace(/^\*\*特点：\*\*/, ''));
      else if (hd) { end(); cnt.push([hd[1].replace(/（[^）]*）$/, ''), 0]); h += '<h3>' + inl(hd[1]) + '</h3>'; }
      else if (li) { if (!ul) { h += '<ul>'; ul = 1; } if (cnt.length) cnt[cnt.length - 1][1]++; h += '<li>' + inl(li[1]) + '</li>'; }
      else { end(); h += '<p>' + inl(ln.replace(/^>\s*/, '')) + '</p>'; }
    }
    end();
    return '<details class="an-m" id="an-' + esc(k.key) + '" style="--an:' + (/^#[0-9a-f]{6}$/i.test(k.color) ? k.color : '#1f8a4c') + '"' + (open === k.key ? ' open' : '') + '><summary><h2>' + esc(String(k.title).replace(/^[①-⑨]\s*/, '')) + '</h2><p>' + lead + '</p><div class="an-k">' +
      cnt.filter(x => x[1]).map(x => '<span>' + esc(x[0]) + ' <b>' + x[1] + '</b></span>').join('') + '</div></summary><div class="an-b">' + h + '</div></details>';
  }).join('');
  const n = new Map(); for (const r of c.L.rels || []) for (const id of [r.source, r.target]) if (by.has(id)) n.set(id, (n.get(id) || 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), mx = top.length ? top[0][1] : 1;
  return H.lawSub('analysis') + '<p class="intro">各地 AI 法规怎么分层、互相借鉴、在哪里冲突。点一块看明细。</p>' + cards +
    (top.length ? '<section class="an-top"><h2>关联最多的法规</h2>' + top.map(([id, k]) => '<a href="/law/' + id + '"><span>' + esc(by.get(id).name) + '</span><i style="width:' + Math.round(k / mx * 100) + '%"></i><b>' + k + '</b></a>').join('') + '<p>数字是与其他法规的关系条数。<a href="/analysis?s=rel">看完整关系对照表（电脑版布局）›</a></p></section>' : '') +
    (open && /^(intl|cn|us|eu)$/.test(open) ? '<script>(function(){var f=document.getElementById("an-' + open + '");if(f)f.scrollIntoView()})()</script>' : '');
}
function guideHtml(c) {
  const M = c.guide; if (!M || !M.opts) throw new Error('法规向导数据缺失');
  const en = !!c.en, X = LX(c), q = M.q, st = Object.fromEntries(M.opts.states.map(x => [x.k, 1]));
  /* 点一项后的网址：身份单选；地区、州、适用条件多选；选中的再点一次取消；去掉美国时州一起清掉 */
  const href = (k, v) => {
    const n = { r: q.r, g: q.g.slice(), s: q.s.slice(), t: q.t.slice() };
    if (k === 'r') n.r = q.r === v ? '' : v; else { const i = n[k].indexOf(v); if (i >= 0) n[k].splice(i, 1); else n[k].push(v); }
    const p = GUIDE.qs(GUIDE.parse({ r: n.r, g: n.g.join(','), s: n.s.join(','), t: n.t.join(',') }, st));
    return '/guide' + (p ? '?' + p : '');
  };
  /* rel="nofollow"（2026-12-20 GT1220）：选项组合没有上限，爬虫逐个抓成了陷阱；robots.txt 与 server.js 另有拦截 */
  const chip = (k, o, on) => '<a class="chip' + (on ? ' on' : '') + '" href="' + esc(href(k, o.k)) + '" data-gk="' + k + '" data-gv="' + esc(o.k) + '" rel="nofollow"' + (on ? ' aria-current="true"' : '') + (o.hint ? ' title="' + esc(o.hint) + '"' : '') + '>' + (on ? '✓ ' : '') + esc(o.name) + '</a>';
  const qBox = (n, h, note, k, opts, sel) => '<div class="gd-q"><h3><b>' + n + '</b>' + h + (note ? '<small>' + note + '</small>' : '') + '</h3><div class="gd-chips">' + opts.map(o => chip(k, o, sel.includes(o.k))).join('') + '</div></div>';
  let h = '<div class="gd"><h1 class="gd-h">' + X('我该看哪些法规？', 'Which laws apply to me?') + '</h1>' + (M.ready ? '' : '<p class="gd-sub">' + X('回答 3 个问题，看要关注的法规和最近的关键日期。链接可以直接分享给同事。', 'Answer 3 questions to see the laws to watch and the next key dates. You can share the link with colleagues.') + '</p>') +
    /* 顶行两段文字按 [open] 用 CSS 切换（不加脚本）：展开时「3 个问题 · 收起」，收起后「摘要 · 修改」 */
    '<details class="gd-qs" open><summary><span class="gd-sum"><span class="gd-so">' + X('3 个问题', '3 questions') + '</span><span class="gd-sc">' + esc(M.ready ? M.summary : X('3 个问题', '3 questions')) + '</span></span><span class="gd-edit"><span class="gd-so">' + X('收起', 'Hide') + '</span><span class="gd-sc">' + (M.ready ? X('修改', 'Edit') : X('展开', 'Show')) + '</span></span></summary>' +
    qBox(1, X('你是谁', 'Who are you'), '', 'r', M.opts.roles, q.r ? [q.r] : []) +
    qBox(2, X('面向哪些地区', 'Which regions'), X('可多选，不选 = 全部', 'multi-select; none = all'), 'g', M.opts.regions, q.g) +
    (q.g.includes('us') ? qBox('', X('美国哪些州', 'Which US states'), X('不选 = 全部州；联邦的都列', 'none = all states; federal laws are always listed'), 's', M.opts.states, q.s) : '') +
    qBox(3, X('涉及什么', 'What does your AI involve'), X('可多选，不选 = 都不涉及', 'multi-select; none = none of these'), 't', M.opts.topics, q.t) + '</details>';
  if (!M.ready) return h + '<p class="gd-wait">' + X('先选「你是谁」，马上出结果。', 'Choose “Who are you” to see the results.') + '</p>' + guideFoot(c) + '</div>';
  const share = '/guide?' + M.qs;
  h += '<div class="gd-n"><div><b>' + M.n.must + '</b>' + X('部必须遵守', ' must comply') + '</div><div class="gd-r"><b>' + M.n.ref + '</b>' + X('部建议参考', ' recommended') + '</div><button class="mini" type="button" data-copy="' + esc(share) + '">' + X('复制结果链接', 'Copy link to results') + '</button></div>' +
    (M.n.pending ? '<p class="gd-pend">' + X('另有 ' + M.n.pending + ' 部正在立法，在各地区最后一行', M.n.pending + ' more in the legislative process, listed last in each region') + '</p>' : '');
  if (M.dates.length) h += '<ol class="gd-tl">' + M.dates.map(d => '<li class="' + (d.past ? 'past' : d.days === 0 ? 'now' : '') + '" style="--c:' + d.color + '"><i></i><div class="gd-tl-d"><b>' + esc(en ? (d.d.slice(0, 4) === M.today.slice(0, 4) ? ED.enMD(d.d) : ED.enDay(d.d)) : d.d.slice(0, 4) === M.today.slice(0, 4) ? d.d.slice(5) : d.d) + '</b><em>' + (d.days === 0 ? X('今天', 'today') : d.days < 0 ? X((-d.days) + ' 天前', (-d.days) + (d.days === -1 ? ' day ago' : ' days ago')) : X(d.days + ' 天后', 'in ' + d.days + (d.days === 1 ? ' day' : ' days'))) + '</em></div>' +
    '<div class="gd-tl-t"><span class="gd-gt">' + esc(d.region) + '</span><a href="/law/' + esc(d.id) + '">' + esc(d.name) + '</a>' + X('：', ': ') + esc(d.text) + (d.more ? '<span class="dim">' + X('（同日还有 ' + d.more + ' 项）', ' (+' + d.more + ' more that day)') + '</span>' : '') + '</div></li>').join('') + '</ol>' +
    X('<p class="gd-tl-more"><a href="/calendar">看全部日期 ›</a></p>', '');
  if (!c.en && !(c.hideTabs || []).includes('oversea') && (!q.g.length || q.g.some(g => g !== 'cn'))) h += '<a class="gd-entry" href="/oversea"><b>产品卖到海外？</b><span>看出海合规</span><em aria-hidden="true">›</em></a>';   // 2026-12-26 OC1226
  const row = r => '<li><details class="gd-lw"><summary><div class="gd-lw-h"><b>' + esc(r.name) + '</b>' + (r.local ? '<span class="gd-loc">' + X('地方：', 'Local: ') + esc(r.local) + '</span>' : '') + (r.state ? '<span class="gd-loc">' + esc(r.state) + '</span>' : '') + '</div>' +
    '<div class="gd-lw-s">' + esc(r.status) + '</div>' + (r.short ? '<div class="gd-lw-w"><span class="k">' + X('管你：', 'Applies to: ') + '</span>' + esc(r.short) + '</div>' : '') + '</summary>' +
    '<div class="gd-lw-b">' + (r.full ? '<p><b>' + X('适用对象', 'Scope') + '</b>' + esc(r.full) + '</p>' : '') + (r.duties.length ? '<p><b>' + X('主要义务', 'Main duties') + '</b></p><ul>' + r.duties.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') + '<a class="gd-go" href="/law/' + esc(r.id) + '">' + X('看法规详情', 'Law details') + ' ›</a></div></details></li>';
  const names = rows => rows.slice(0, 3).map(r => { const n = r.name.replace(/[《》]/g, '').replace(/\s*[（(].*$/, ''), m = c.en ? 40 : 14; return n.length > m ? n.slice(0, m - 1) + '…' : n; }).join(X('、', ', ')) + (rows.length > 3 ? X('等', ' and more') : '');
  /* 类名都带 gd- 前缀：全站有 .ref（内边距、底线、span 变块）等通用类，撞上会把折叠区撑开（AISecSight 12-09 复审） */
  const fold = (cls, label, rows, start) => rows.length ? '<details class="gd-fold ' + cls + '"><summary>' + label + '</summary><ol' + (start ? ' start="' + start + '"' : '') + '>' + rows.map(row).join('') + '</ol></details>' : '';
  for (const col of M.cols) {
    if (!col.must.length && !col.ref.length && !col.pending.length) continue;
    h += '<section class="gd-col" style="--c:' + col.color + '"><h2><i></i>' + esc(col.name) + '<span>' + X('必须遵守 ' + col.must.length + ' 部 · 参考 ' + col.ref.length + ' 部', col.must.length + ' must comply · ' + col.ref.length + ' recommended') + '</span></h2>' +
      (col.must.length ? '<ol class="gd-must">' + col.must.slice(0, GUIDE.MUST_SHOW).map(row).join('') + '</ol>' : '<p class="gd-none">' + X('没有必须遵守的', 'Nothing you must comply with') + '</p>') +
      fold('gd-f-more', X('还有 ' + (col.must.length - GUIDE.MUST_SHOW) + ' 部必须遵守：', (col.must.length - GUIDE.MUST_SHOW) + ' more you must comply with: ') + esc(names(col.must.slice(GUIDE.MUST_SHOW))), col.must.slice(GUIDE.MUST_SHOW), GUIDE.MUST_SHOW + 1) +
      fold('gd-f-ref', X('建议参考 ' + col.ref.length + ' 部（标准、指南等）', col.ref.length + ' recommended (standards, guidelines, etc.)'), col.ref) +
      fold('gd-f-pend', X('正在立法 ' + col.pending.length + ' 部', col.pending.length + ' in the legislative process'), col.pending) + '</section>';
  }
  if (M.intl.ref.length) h += '<section class="gd-col" style="--c:' + M.intl.color + '"><h2><i></i>' + esc(M.intl.name) + '<span>' + X('建议参考 ' + M.intl.ref.length + ' 部', M.intl.ref.length + ' recommended') + '</span></h2>' + fold('gd-f-ref', X('国际文件与标准 ' + M.intl.ref.length + ' 部（不按地区筛）', M.intl.ref.length + ' international instruments and standards (not filtered by region)'), M.intl.ref) + '</section>';
  if (!M.n.must && !M.n.ref && !M.n.pending) h += '<p class="gd-wait">' + X('这组选项下没有对得上的法规。可以少选几个条件，或者换个地区。', 'No laws match these choices. Try fewer conditions or another region.') + '</p>';
  return h + guideFoot(c) + '</div>';
}
const guideFoot = c => c.en ? '<p class="gd-foot"><b>Note</b>: results are filtered by each law’s scope in the law library. The filter tags were labeled by AI and checked by the editor. This is not legal advice; the official text prevails. “Applies to” quotes the scope text in the law library; tap a row for the full scope and main duties.</p>' : '<p class="gd-foot"><b>说明</b>：按法规库每部法规的「适用对象」筛选，筛选标签由 AI 标注、站长核对；不构成法律意见，以官方原文为准。「管你」是法规库里「适用对象」的原话，点开一行看完整的适用对象和主要义务。</p>';

/* ---------- 每周要点：版块、排序、文案同电脑版 showWeek（中文）；电脑版首屏的轮播卡片在手机上排成一列 ---------- */
const WK_TONE = { vuln: '#b42318', model: '#1d4ed8', agent: '#7c3aed', gov: '#15803d' };
const TIER_TEXT = { gov: '官方', org: '机构', media: '媒体' }, TIER_TEXT_EN = { gov: 'Official', org: 'Org', media: 'Media' };
/** W = { d（data/digest/<编号>.json，隐藏页签的榜单已去掉）, no（期号）}；c.issues = 往期列表（新的在前） */
function weeklyHtml(c, W) {
  const en = !!c.en, X = LX(c), TY = en ? dynEn(c.L.file).type : {}, H = RR(c).H, d = W.d, law = c.I.law, issues = c.issues || [], st = d.stats || {};
  const md = x => en ? ED.enMD(String(x)) : String(x).slice(5).replace('-', '.'), rg = en ? ED.enRg(d.from, d.to) : md(d.from) + '–' + md(d.to);
  const lawLink = id => law.has(id) ? '<a href="/law/' + esc(id) + '">' + esc(lawNm(c, law.get(id))) + '</a>' : esc(id);
  const ttl = i => (en && i.en && i.en.title) || i.titleZh || i.title;   // 英文读 en（digest.enrichEn 生成），同电脑版
  const src = i => en ? srcT(i.source, i.url) : i.source, cn = i => !!(i.en && i.en.tr && /[一-鿿]/.test(String(i.source || '').replace(/博客|，经/g, ''))), trt = i => en && i.en && i.en.tr ? (cn(i) ? 'Translated from Chinese' : 'Translated summary') : '', trz = i => trt(i) ? ' <small class="dim">' + trt(i) + '</small>' : '', intl = a => en ? a.filter(i => !cn(i)).concat(a.filter(cn)) : a;   // 英文版国际新闻在前（EN0102，同电脑版）
  const ptOf = i => en ? (i.en && i.en.point) || '' : i.point || (/[\u4e00-\u9fff]/.test(i.summaryZh || '') ? String(i.summaryZh) : '').replace(/\s+/g, ' ').split(/[。！？]/)[0].slice(0, 70);
  const also = n => n ? X(' · 另有 ' + n + ' 家报道', ' · ' + n + ' more report' + (n > 1 ? 's' : '')) : '';
  const wkLk = i => i.link && /^https?:\/\//.test(i.link.url || '') ? i.link : null;
  const out = (u, src, html, cls) => '<a' + (cls ? ' class="' + cls + '"' : '') + H.extA(u, src || '', 'weekly') + '>' + html + '</a>';
  const rank = k => k === 'incident' ? 0 : k === 'safety' ? 1 : 2;
  const lead = (d.lead || [['gov', (d.news || [])[0]], ['safety', (d.safety || [])[0]], ['gov', (d.news || [])[1]]].filter(x => x[1]).map(([kind, it]) => Object.assign({ kind }, it))).slice().sort((a, b) => rank(a.kind) - rank(b.kind));
  const tone = i => { if (i.kind === 'incident') return 'vuln'; if (i.kind === 'gov') return 'gov'; const g = sGroup(i.type); return g === '智能体安全' ? 'agent' : g === '漏洞与事件' ? 'vuln' : 'model'; };
  const kind = i => i.kind === 'incident' ? X(i.label || '事件', i.label === '漏洞' ? 'Vulnerability' : 'Incident') : i.kind === 'gov' ? X('治理', 'Policy') : i.label === '研究' ? X('研究', 'Research') : i.type && i.type !== '漏洞与事件' ? X(i.type, TY[i.type] || 'AI security') : X('安全', 'AI security');
  const sev = i => i.kind === 'gov' || i.label === '研究' ? '' : i.sev === 'h' ? X('高危', 'High severity') : i.sev === 'm' ? X('中危', 'Medium severity') : '';
  const ab = i => { const l = wkLk(i); return l && ((l.abroad && !en) || l.dead) ? (l.abroad && !en ? '国内可能打不开' : X('可能失效', 'May be broken')) : ''; };
  /* AI 摘要（规则 5 起的期，WL1222）：有就代替看点、标「AI 生成」（data-aigc）；没有时用看点，规则 5 起的期看点是套话或半句的不显示（同电脑版 wkPt） */
  const WAI = require('./weekly-ai');
  const aiTag = (i, b) => '<span class="wl-ai" data-aigc="' + esc(JSON.stringify(AIB.aigc(i.url, b.at))) + '" title="' + X('摘要由 AI 根据 ' + esc(b.n) + ' 篇报道生成，事实以原报道为准', 'Summary AI-generated from ' + esc(b.n) + (b.n === 1 ? ' report' : ' reports') + '; the original reports prevail') + '">' + X('AI 生成', 'AI-generated') + '</span>';
  const lpt = i => { const pt = ptOf(i); return pt && (d.leadRule || 0) >= 5 && !WAI.pointOk(i.point || pt, i.titleZh || i.title) ? '' : pt; };
  let h = '<div class="d-head"><div class="d-tags">' + (W.no ? '<span class="tag g">' + X('第 ' + W.no + ' 期', 'Issue ' + W.no) + '</span>' : '') + '<span class="tag">' + esc(en ? rg : String(d.from).slice(0, 4) + '.' + rg) + '</span></div>' +
    '<h1 class="d-h">' + X('AI 安全每周要点', 'AI Security Weekly Brief') + '</h1><p class="d-sub">' + X(esc(bjFmt(d.generated)) + ' 生成 · 每周一 06:00 汇总上一周', 'Published ' + ED.at(d.generated, 'dt') + ' · a new issue every Monday') + '</p>' +
    (c.pdf ? '<p style="margin-top:10px"><a class="mini pri" rel="nofollow" data-pdf href="/weekly/' + esc(d.id) + '.pdf' + (en ? '?lang=en' : '') + '">' + X('下载 PDF', 'Download PDF') + ' ↓</a></p>' : '') + '</div>';   // PDF1229
  if (issues.length > 1) h += '<details class="acc bx"><summary>' + X('往期 · 共 ' + issues.length + ' 期', 'Past issues · ' + issues.length) + '</summary>' + issues.map(w => '<a class="rel" href="/weekly/' + esc(w.id) + '"' + (w.id === d.id ? ' aria-current="page"' : '') + '><span class="q" style="background:var(--gl);color:var(--g)">' + w.no + '</span><span>' + X('第 ' + w.no + ' 期', 'Issue ' + w.no) + '<small class="dim" style="display:block;font-weight:500;font-size:13px">' + esc(en ? ED.enRg(w.from, w.to) : w.from + ' ～ ' + w.to) + '</small></span>' + H.ICO.chev + '</a>').join('') + '</details>';
  h += '<div class="sec">' + X('本周 ' + lead.length + ' 件事', lead.length + ' thing' + (lead.length > 1 ? 's' : '') + ' this week') + '</div>' + (lead.length ? '<p class="bnote" style="padding-top:2px">' + X('本周共 ' + st.safety + ' 条 AI 安全动态、' + st.news + ' 条治理动态，这 ' + lead.length + ' 件最值得关注。', 'We tracked ' + st.safety + ' AI security and ' + st.news + ' policy stories this week. ' + (lead.length > 1 ? 'These ' + lead.length + ' matter' : 'This one matters') + ' most.') + '</p>' + intl(lead).map((i, k) => { const l = wkLk(i), b = WAI.aiOf(d, i), pt = b ? '' : lpt(i), t = ttl(i);
      return '<article class="wlead" style="--c:' + WK_TONE[tone(i)] + '"><div class="wl-t"><b>' + String(k + 1).padStart(2, '0') + '</b>' + [kind(i), sev(i), md(bjDay(i.date)), ab(i)].filter(Boolean).map(x => '<span>' + esc(x) + '</span>').join('') + (b ? aiTag(i, b) : '') + '</div>' +
        '<h3>' + esc(t) + '</h3>' + (b && en ? '<p class="wl-x">' + esc(b.points[0].en) + '</p>' + (b.points.length > 1 ? '<details class="wl-m"><summary>More</summary><p>' + esc(b.points.slice(1).map(p => p.en).join(' ')) + '</p></details>' : '') : b ? '<p class="wl-x">' + esc(WAI.textOf(b, 'zh')) + '</p>' : pt && pt !== t ? '<p>' + esc(pt) + '</p>' : '') + (trt(i) ? '<p class="dim" style="font-size:13px">' + trt(i) + '</p>' : '') + H.fxLine(fxOf(i, en)) + '<div class="wl-s"><span>' + (i.source ? X('来源：', 'Source: ') + esc(src(i)) : '') + '</span>' + out((l || i).url, l ? l.src || '' : i.source || '', X('阅读原文 ›', 'Read the source ›')) + '</div></article>'; }).join('') : '<p class="prose">' + X('本周暂无重大事件。', 'No major events this week.') + '</p>');
  h += '<div class="sec">' + X('本周概览', 'At a glance') + ' · ' + rg + '</div><p class="prose" style="font-size:15px">' + X('本周共 ' + st.safety + ' 条 AI 安全动态、' + st.news + ' 条治理动态，' + st.lawNews + ' 条报道涉及 ' + st.laws + ' 部已收录法规，' + st.review + ' 部法规有重要进展。下面每栏取本周最受关注的几条（按推荐度与报道家数排序）。', 'Each section below lists the most-followed items, ranked by recommendation score and number of outlets, international news first. Items marked “Translated from Chinese” were machine-translated.') + '</p>' +
    '<div class="wtiles">' + [['#b42318', st.safety, X('条 AI 安全动态', 'AI security stories')], ['#15803d', st.news, X('条 AI 治理动态', 'policy stories')], ['#1d4ed8', st.laws, X('部已收录法规有新报道（' + st.lawNews + ' 条）', 'laws in the news (' + st.lawNews + ' reports)')], ['#b45309', st.review, X('部法规有重要进展', 'laws with major developments')]].map(([cl, n, t]) => '<div style="--c:' + cl + '"><b>' + (n == null ? '—' : n) + '</b><span>' + esc(t) + '</span></div>').join('') + '</div>';
  const revMap = new Map((d.review || []).map(x => [x.id, x]));
  const srcList = arr => '<ul class="wsrc">' + arr.map(e => '<li>' + out(e.url, e.source || '', esc(ttl(e))) + trz(e) + (e.source ? '<span>' + esc(src(e) + also(e.alsoCount)) + '</span>' : '') + '</li>').join('') + '</ul>';
  const wLaw = (x, items, flagged) => '<details class="wlaw"><summary><span>' + esc(law.has(x.id) ? lawNm(c, law.get(x.id)) : x.id) + (flagged ? ' <span class="tag a">⚠ ' + X('有重要进展', 'Major development') + '</span>' : '') + '</span><em>' + X(items.length + ' 条', items.length + ' report' + (items.length > 1 ? 's' : '')) + '</em></summary>' + srcList(items) + '<p class="wl-go"><a href="/law/' + esc(x.id) + '">' + X('看这部法规的详情', 'Law details') + ' ›</a></p></details>';
  const lawsD = (d.laws || []).map(x => { const rv = revMap.get(x.id), urls = new Set(x.items.map(e => e.url)); return wLaw(x, x.items.concat(rv ? rv.items.filter(e => !urls.has(e.url)) : []), !!rv); })
    .concat((d.review || []).filter(x => !(d.laws || []).some(l => l.id === x.id)).map(x => wLaw(x, x.items, true)));
  h += '<div class="sec">' + X('法规动态', 'Law news') + '</div>' + (lawsD.length ? '<p class="bnote" style="padding-top:2px">' + X('本周有新报道的法规；标 ⚠ 的有通过、生效、修订、推迟等重要进展，以官方原文为准。点开看报道。', 'Laws in the news this week; ⚠ marks a major development such as passage, entry into force, amendment or delay (check the official text). Tap a law for the reports.') + '</p><div class="wlaws">' + lawsD.join('') + '</div>' : '<p class="prose">' + X('本周没有报道提到已收录的法规。', 'No law in the library made the news.') + '</p>');
  const rows = arr => arr.length ? '<ol class="wrows">' + intl(arr).map((i, k) => { const pt = ptOf(i);
      return '<li><span class="n">' + String(k + 1).padStart(2, '0') + '</span><div>' + out(i.url, i.source || '', esc(ttl(i)), 't') + trz(i) + (pt && pt !== ttl(i) ? '<p>' + esc(pt) + '</p>' : '') +
        '<span class="m">' + esc(en ? ED.enDay(bjDay(i.date)) : bjDay(i.date)) + ' · ' + (TIER_TEXT[i.tier] ? '<span class="tier t-' + i.tier + '">' + X(TIER_TEXT, TIER_TEXT_EN)[i.tier] + '</span>' : '') + esc((src(i) || '') + also(i.alsoCount)) + ((i.related || []).length ? X(' · 关联：', ' · Related: ') + i.related.map(lawLink).join(X('、', ', ')) : '') + '</span></div></li>'; }).join('') + '</ol>' : '<p class="prose">' + X('本周没有新条目。', 'Nothing new this week.') + '</p>';
  const inLead = new Set(lead.map(i => i.url)), rest = a => (a || []).filter(i => !en || !inLead.has(i.url));   // 英文版不重复上面那几件事（同电脑版）
  h += '<div class="sec">' + X('AI 安全动态 · 前 ' + (d.safety || []).length + ' 条', 'More AI security news') + '</div>' + rows(rest(d.safety)) + '<div class="sec">' + X('AI 治理动态 · 前 ' + (d.news || []).length + ' 条', 'More policy news') + '</div>' + rows(rest(d.news));
  const boards = (d.boards || []).length && c.bt && c.bt.wkBoards ? c.bt.wkBoards(d.boards, en, { esc, q: en ? '?lang=en' : '', name: b => en && b.tab ? c.bt.en['page.' + b.tab] || b.name : b.name, logo: x => (c.bt.wkVendor ? bAvatar(c.bt, c.bt.wkVendor(x)) : '') }) : '';   // 同电脑版 wkBoards（WB1230）
  h += '<div class="sec">' + X('榜单变化', 'Rankings: who moved') + '</div><p class="bnote" style="padding-top:2px">' + (d.compareWith ? X('与 ' + esc(d.compareWith) + ' 期相比，前 10 名。▲ 上升几名，▼ 下降几名。', 'Top 10, compared with the issue of ' + esc(ED.enDay(d.compareWith)) + '. ▲ up, ▼ down, by how many places.') : X('前 10 名。', 'Top 10.')) + '</p>' + (boards || '<p class="prose">' + X('暂无榜单数据。', 'No board data yet.') + '</p>');
  const U = d.updates;
  const upd = !U ? [] : [
    (U.laws || []).length && '<li><b>' + X('新收录 ' + U.laws.length + ' 部法规与标准', U.laws.length + (U.laws.length > 1 ? ' laws and standards' : ' law or standard') + ' added') + '</b><ul class="wsrc">' + U.laws.map(x => '<li>' + lawLink(x.id) + '<span>' + esc(en ? (x.date ? 'Added ' + ED.enMD(x.date) : '') : [x.region, x.kind, x.date && x.date.slice(5).replace('-', '.') + ' 收录'].filter(Boolean).join(' · ')) + '</span></li>').join('') + '</ul></li>',
    (U.incidents || []).length && '<li><b>' + X('新增 ' + U.incidents.length + ' 起 AI 安全大事记', U.incidents.length + ' new AI security incident' + (U.incidents.length > 1 ? 's' : '')) + '</b>' + (U.incidents.every(x => x.date === '2026-10-27') ? '<span class="dim">' + X('（「AI 安全大事记」页签上线，首批收录）', ' (first batch, when the Incidents page launched)') + '</span>' : '') + '<ul class="wsrc">' +
      U.incidents.slice(0, U.incidents.length > 5 ? 3 : 5).map(x => '<li><a href="/incidents/' + esc(x.id) + '">' + esc((en && x.en && x.en.t) || x.t) + '</a><span>' + esc(en ? ED.enDay(x.d) : x.d) + '</span></li>').join('') + (U.incidents.length > 5 ? '<li><a href="/incidents">' + X('查看全部 ' + U.incidents.length + ' 起', 'See all ' + U.incidents.length) + ' ›</a></li>' : '') + '</ul></li>',
    (U.wishes || []).length && '<li><b>' + X('许愿池实现了 ' + U.wishes.length + ' 个愿望', U.wishes.length + (U.wishes.length > 1 ? ' wishes' : ' wish') + ' granted') + '</b><ul class="wsrc">' + U.wishes.map(x => '<li><a href="/wish">#' + esc(x.id) + ' ' + esc((en && x.en && x.en.text) || x.text) + '</a>' + (x.reply ? '<span>' + esc((en && x.en && x.en.reply) || x.reply) + '</span>' : '') + '</li>').join('') + '</ul></li>',
  ].filter(Boolean);
  if (upd.length) h += '<div class="sec">' + X('本站本周更新', 'New on AISecSight') + '</div><ul class="wupd">' + upd.join('') + '</ul>';
  h += '<div class="sec">' + X('订阅', 'Subscribe') + '</div><p class="prose" style="font-size:15px">' + X('用 RSS 阅读器订阅每周要点（每周一一期），或关注微信公众号「数字安全守护者」。', 'Subscribe in an RSS reader: one issue every Monday.') + '</p>' +
    '<div class="ev-x" style="padding:0 18px;flex-wrap:wrap"><button class="mini" type="button" data-copy="/rss/' + (en ? 'en/' : '') + 'weekly.xml">' + X('复制 RSS 地址', 'Copy RSS link') + '</button><a class="mini" href="/rss/' + (en ? 'en/' : '') + 'weekly.xml" target="_blank" rel="noopener">' + X('打开 RSS', 'Open RSS') + ' ↗</a></div>';
  return h + '<button class="btn ghost" type="button" data-copy="/weekly/' + esc(d.id) + '">' + X('复制本期链接', 'Copy link to this issue') + '</button>';
}

/* ---------- 海外观点：同一份 data/experts-data.json；正文取法、编号（lawFnv）、作者信息、相关动态 / 法规 / 大事记的写法同电脑版 xpData、xpDetailHtml、xpProfileHtml（中文）。
   手机上只做阅读：收藏、不看某作者、搜索、阅读语言切换在电脑版 ---------- */
const XP_CATS = ['ai', 'cyber', 'industry'], XP_CATN = { ai: 'AI 安全', cyber: '网络安全', industry: 'AI 业界' }, XP_CATE = { ai: 'AI security', cyber: 'Cybersecurity', industry: 'AI industry' }, xpCat = (en, k) => (en ? XP_CATE : XP_CATN)[k];
const lawFnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return ('0000000' + h.toString(16)).slice(-8); };
const exIsZh = s => { const x = String(s || '').replace(/https?:\/\/\S+/g, ''), n = (x.match(/[\u3400-\u9fff]/g) || []).length, l = (x.match(/[A-Za-z]/g) || []).length; return n > 0 && n * 4 >= l; };
function xpUrlsOf(s) {
  const out = [], seen = new Set();
  const add = u => { u = String(u || '').replace(/[.,;:。，、]+$/, ''); if (!u) return; const k = u.replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase(); if (seen.has(k)) return; seen.add(k); out.push(u); };
  for (const m of String(s || '').matchAll(/https?:\/\/[^\s)）\]>"']+/g)) add(m[0]);
  for (const m of String(s || '').matchAll(/(?:^|[\s:：])((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s)）\]>"']+))/gi)) { let u = m[1]; if (!/^https?:\/\//i.test(u)) u = 'https://' + u; add(u); }
  return out;
}
function xpCompleteEn(en, summary) {
  let s = String(en || '').trim();
  for (const u of xpUrlsOf(summary)) {
    const bare = u.replace(/^https?:\/\//i, '');
    if (s.includes(u) || s.includes(bare)) continue;
    const m = s.match(/https?:\/\/t\.co\/\w+\s*$/);
    if (m) s = s.slice(0, s.length - m[0].length).replace(/\s+$/, '') + '\n' + u; else s = s ? s + '\n' + u : u;
  }
  return s;
}
const XPC = { src: null, v: null };
function xpData(d) {
  if (XPC.src === d && XPC.v) return XPC.v;
  const items = d && Array.isArray(d.items) ? d.items : [], people = (d && d.people) || {};
  const posts = items.map(i => {
    const zT = i.titleZh || (exIsZh(i.title) ? i.title : ''), zS = i.summaryZh || (exIsZh(i.summary) ? i.summary : '');
    const e = String(i.textEn || ''), real = /[A-Za-z]/.test(e.replace(/https?:\/\/\S+/g, '')) ? xpCompleteEn(e, i.summary || '') : '';
    const enT = exIsZh(i.title) ? '' : String(i.title || ''), enS = exIsZh(i.summary) ? '' : String(i.summary || '');
    return { it: i, id: lawFnv(String(i.id || i.url)), who: i.who, name: i.name || '', cat: XP_CATS.includes(i.group) ? i.group : 'cyber', ch: i.channel || '', ts: Date.parse(i.date) || 0,
      url: i.url, domain: host(i.url), zT, zS, en: real || [enT, enS].filter(Boolean).join('\n\n'), dl: !!(i.titleZh || i.summaryZh) };
  }).sort((a, b) => b.ts - a.ts);
  XPC.src = d; return (XPC.v = { posts, byId: new Map(posts.map(p => [p.id, p])), people, updated: d && d.updated });
}
const bjP = ts => { const d = new Date(ts + 8 * 36e5); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
/* 列表上的时间按天写（今天 / 昨天 时:分，更早写日期），不写「几分钟前」：页面内容一天之内不变，浏览器可以用缓存 */
function xpWhen(ts, en) {
  if (!ts) return ''; const p = bjP(ts), n = bjP(Date.now()), y = bjP(Date.now() - 864e5), hm = H.p2(p.h) + ':' + H.p2(p.mi), same = (a, b) => a.y === b.y && a.m === b.m && a.d === b.d;
  if (en) return ED.tok(ts, 'r');   // 手机上换成当地时间（m.js）
  return same(p, n) ? '今天 ' + hm : same(p, y) ? '昨天 ' + hm : p.m + '月' + p.d + '日' + (p.y !== n.y ? '（' + p.y + '）' : '');
}
const xpExact = (ts, en) => { const p = bjP(ts), h12 = p.h % 12 || 12; return en ? ED.tok(ts, 'x') : (p.h < 12 ? '上午 ' : '下午 ') + h12 + ':' + H.p2(p.mi) + ' · ' + p.y + '年' + p.m + '月' + p.d + '日'; };
const xpIni = n => { const w = String(n || '').replace(/[^A-Za-z0-9\s'-]/g, ' ').trim().split(/\s+/).filter(Boolean); if (!w.length) return String(n || '?').charAt(0).toUpperCase(); return (w.length > 1 ? w[0][0] + w[w.length - 1][0] : w[0].slice(0, 2)).toUpperCase(); };
/* 头像：服务器下载到本站的照片（同电脑版 xpAv 的地址规则），没有或加载失败露出底下的首字母 */
const xpAv = (X, who, name, cls) => { const p = X.people[who] || {}, img = /^\/data\/avatars\/[a-z0-9]+\.(jpg|png|webp|gif)(\?v=[a-f0-9]+)?$/.test(p.avatar || '') ? '<img src="' + esc(p.avatar) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '';
  return '<span class="xav' + (cls ? ' ' + cls : '') + '" aria-hidden="true">' + esc(xpIni(name)) + img + '</span>'; };
const xpCh = (ch, en) => ch === '博客' && en ? 'Blog' : ch;
const xpFans = (n, en) => en ? (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n)) : n >= 1e8 ? (n / 1e8).toFixed(1).replace(/\.0$/, '') + ' 亿' : n >= 1e4 ? (n >= 1e6 ? Math.round(n / 1e4) : (n / 1e4).toFixed(1).replace(/\.0$/, '')) + ' 万' : n.toLocaleString('en-US');
const xpSub = (tab, en) => '<nav class="subnav" aria-label="' + (en ? 'Expert posts' : '观点') + '">' + [['', en ? 'All' : '全部']].concat(XP_CATS.map(k => [k, xpCat(en, k)])).map(([k, n]) => '<a href="/experts' + (k ? '?tab=' + k : '') + '"' + (k === tab ? ' aria-current="page"' : '') + '>' + n + '</a>').join('') + '</nav>';
/** 列表里的一条：整条点进观点详情（列表只放中文的头几行，全文、英文原文、相关法规在详情页） */
function xpCard(X, P, en) {
  if (en) {   // 英文页：英文原文的头几行；只有中文的那几条照电脑版显示中文
    const t = P.en ? P.en.replace(/\s+/g, ' ') : (P.zT + ' ' + P.zS).trim(), n = P.en ? 230 : 110;
    return '<a class="xpc" href="/experts/p/' + P.id + '">' + xpAv(X, P.who, P.name) + '<span class="xpb"><span class="xph"><b>' + esc(P.name) + '</b>' + esc(xpWhen(P.ts, 1)) + '</span>' +
      '<span class="xpm"><span class="tag xc ' + P.cat + '">' + XP_CATE[P.cat] + '</span><span>' + esc(xpCh(P.ch, 1) + (P.domain ? ' · ' + P.domain : '')) + '</span></span><span class="xpx"' + (P.en ? '' : ' lang="zh-CN"') + '>' + esc(t.length > n ? t.slice(0, n - 2).replace(/\s+\S*$/, '') + '…' : t) + '</span></span></a>';
  }
  const p = X.people[P.who] || {}, s = P.zS.length > 110 ? P.zS.slice(0, 108) + '…' : P.zS;
  return '<a class="xpc" href="/experts/p/' + P.id + '">' + xpAv(X, P.who, P.name) + '<span class="xpb"><span class="xph"><b>' + esc(P.name) + '</b>' + (p.zh && p.zh !== P.name ? '<span>' + esc(p.zh) + '</span>' : '') + '<time>' + esc(xpWhen(P.ts)) + '</time></span>' +
    '<span class="xpm"><span class="tag xc ' + P.cat + '">' + XP_CATN[P.cat] + '</span><span>' + esc(xpCh(P.ch) + (P.domain ? ' · ' + P.domain : '')) + '</span></span>' +
    (P.zT || s ? '<span class="xpx">' + (P.zT ? '<b>' + esc(P.zT) + '</b>' : '') + (s ? (P.zT ? ' ' : '') + esc(s) : '') + '</span>' : '<span class="xpx" lang="en">' + esc(P.en.slice(0, 160)) + '</span>') + '</span></a>';
}
/* 列表先写 30 条，其余点「显示更多」时取（/m/experts-more.json，expertsMore），首次打开不下载看不到的条目。
   2026-12-02：海外观点上限 100 → 250 条，原来一次接上其余全部，中端手机（CPU 4 倍降速）点一下卡 4–5 秒（100 条时也要 2.7 秒），改成每次 XP_MORE 条 */
const XP_FIRST = 30, XP_MORE = 30;
const xpTab = sp => XP_CATS.includes(sp.get('tab')) ? sp.get('tab') : '';
function expertsMore(c, tab, skip) {
  const X = xpData(c.ex), all = X.posts.filter(P => (!c.en || P.en) && (!tab || P.cat === tab)), from = Math.max(0, skip | 0), list = all.slice(from, from + XP_MORE);
  return { html: ED.untok(enLinks(c, list.map(P => xpCard(X, P, c.en)).join(''))), n: list.length, next: from + list.length, left: Math.max(0, all.length - from - list.length) };
}
function expertsHtml(c) {
  const X = xpData(c.ex), tab = xpTab(c.sp);
  const list = X.posts.filter(P => (!c.en || P.en) && (!tab || P.cat === tab));   // 英文页不列只有中文摘要的（EN0101）
  if (c.en) {
    if (!list.length) return xpSub(tab, 1) + emptyBox('No posts yet', 'No new posts here in the last 14 days. Check back later.');
    return xpSub(tab, 1) + '<p class="intro">What AI security and cybersecurity experts said in the last 14 days' + (tab ? ' (' + XP_CATE[tab] + ')' : '') + ': ' + list.length + ' posts from ' + new Set(list.map(P => P.who)).size + ' people.</p>' +
      '<div class="xpl" id="xpList">' + list.slice(0, XP_FIRST).map(P => xpCard(X, P, 1)).join('') + '</div>' +
      (list.length > XP_FIRST ? '<button class="btn ghost" type="button" id="xpMore" data-tab="' + tab + '" data-skip="' + XP_FIRST + '">Show more (' + (list.length - XP_FIRST) + ' left)</button>' : '') +
      '<p class="bnote" style="text-align:center">Posts are kept for 14 days' + (X.updated ? ' · updated ' + ED.at(X.updated, 'dt') : '') + '</p>';
  }
  if (!list.length) return xpSub(tab) + emptyBox(X.posts.length ? '暂时没有观点' : '暂时没有海外观点', X.posts.length ? '这个方向近 14 天还没有新的观点，稍后再来看看。' : '请稍后再来看。');
  return xpSub(tab) + '<p class="intro">海外 AI 安全与网络安全专家近 14 天的观点' + (tab ? '（' + XP_CATN[tab] + '）' : '') + '：' + list.length + ' 条 · ' + new Set(list.map(P => P.who)).size + ' 人。中文是译文或摘要，以英文原文为准；点开看全文、原文链接与相关法规。</p>' +
    '<div class="xpl" id="xpList">' + list.slice(0, XP_FIRST).map(P => xpCard(X, P)).join('') + '</div>' +
    (list.length > XP_FIRST ? '<button class="btn ghost" type="button" id="xpMore" data-tab="' + tab + '" data-skip="' + XP_FIRST + '">显示更多（还有 ' + (list.length - XP_FIRST) + ' 条）</button>' : '') +
    '<p class="bnote" style="text-align:center">站内只保留近 14 天的观点' + (X.updated ? ' · ' + esc(bjFmt(X.updated)) + ' 更新' : '') + '</p>';
}
function xpRefs(c, P) {
  const i = P.it, law = c.I.law, r = [], en = !!c.en, T = (z, e) => en ? e : z, J = T('、', ', ');
  if (i.about && /^https?:\/\//.test(i.about.url || '')) r.push('<p>' + T('相关动态：', 'Related news: ') + '<a' + H.extA(i.about.url, '', 'experts') + '>' + esc(en ? i.about.titleEn || (hasZh(i.about.title) ? host(i.about.url) : i.about.title) : i.about.title) + '</a></p>');
  const laws = (i.laws || []).filter(l => l && law.has(l.id));
  if (laws.length) r.push('<p>' + T('相关法规：', 'Related laws: ') + laws.map(l => '<a href="/law/' + esc(l.id) + '">' + esc(lawNm(c, law.get(l.id))) + '</a>').join(J) + '</p>');
  if (i.incident && i.incident.id && c.I.incidents.has(i.incident.id)) r.push('<p>' + T('相关大事记：', 'Related incident: ') + '<a href="/incidents/' + esc(i.incident.id) + '">' + esc(en ? (incE(c, i.incident.id, c.I.incidents.get(i.incident.id)) || i.incident).t || i.incident.id : i.incident.title || i.incident.id) + '</a></p>');
  const same = Array.isArray(i.same) ? i.same.filter(s => s && /^https?:\/\//.test(s.url || '')) : [];
  if (same.length) r.push('<p>' + T('同一件事另有 ', 'Also discussed by ') + same.map(s => '<a' + H.extA(s.url, '', 'experts') + '>' + esc(s.zh && !en ? s.name + '（' + s.zh + '）' : s.name) + '</a>').join(J) + T(' 也谈到', '') + '</p>');
  return r.length ? '<div class="xpr">' + r.join('') + '</div>' : '';
}
/** 观点详情（/experts/p/<编号>）或作者主页（/experts/u/<作者>）：o = { view: 'p' | 'u', id } */
/* 英文原文没放全的（enCut，2026-12-31）：后面写明，并给原帖链接；文字同电脑版 */
const xpCut = (P, en) => P.it.enCut ? '<p class="xpcut" lang="' + (en ? 'en' : 'zh-CN') + '">' + (en ? 'This post is longer than shown here. ' : '原文较长，余下部分请看') + '<a' + H.extA(P.url, P.name, 'experts') + '>' + (en ? 'Read the rest in the original' : '原帖') + ' ↗</a></p>' : '';
function expertHtmlEn(c, o) {   // 英文页：先放英文原文，有中文译文的收在折叠里（少写字）；只有中文的直接放中文
  const X = xpData(c.ex), back = '<a class="btn ghost" href="/experts">Back to Expert Posts</a>';
  if (o.view === 'u') {
    const all = X.posts.filter(P => P.who === o.id), P0 = all[0];
    if (!P0) return emptyBox('No posts from this author in the last 14 days', 'Posts are kept for 14 days; the author may not have posted recently, or the link may be wrong.') + back;
    const p = X.people[o.id] || {}, cnt = {}, doms = {};
    all.forEach(P => { cnt[P.cat] = (cnt[P.cat] || 0) + 1; if (P.domain) doms[P.domain] = (doms[P.domain] || 0) + 1; });
    const main = XP_CATS.slice().sort((a, b) => (cnt[b] || 0) - (cnt[a] || 0))[0], dom = Object.keys(doms).sort((a, b) => doms[b] - doms[a])[0] || '';
    return '<div class="xpf">' + xpAv(X, o.id, P0.name, 'big') + '<h1>' + esc(P0.name) + '</h1>' + (dom ? '<div class="dim">' + esc(dom) + '</div>' : '') + (p.roleEn ? '<p>' + esc(p.roleEn) + (/[.!?]$/.test(p.roleEn) ? '' : '.') + '</p>' : '') +
      '<div class="xpfm"><span>Main topic <b>' + XP_CATE[main] + '</b></span><span>Sources <b>' + esc([...new Set(all.map(P => xpCh(P.ch, 1)))].join(' / ')) + '</b></span><span><b>' + all.length + '</b> post' + (all.length === 1 ? '' : 's') + '</span>' + (p.followers ? '<span>' + esc((p.fsrc || 'X') + ' · ' + xpFans(p.followers, 1) + ' followers') + '</span>' : '') + '</div></div>' +
      '<div class="xpl">' + all.map(P => xpCard(X, P, 1)).join('') + '</div><button class="btn ghost" type="button" data-copy="/experts/u/' + esc(encodeURIComponent(o.id)) + '">Copy link to this author</button>';
  }
  const P = X.byId.get(o.id);
  if (!P) return emptyBox('This post is no longer listed', 'Posts are kept for 14 days; it may have expired.') + back;
  const p = X.people[P.who] || {}, hasZ = !!(P.zT || P.zS), uh = '/experts/u/' + encodeURIComponent(P.who);
  const zh = (P.zT ? '<p class="xp-lead">' + esc(P.zT) + '</p>' : '') + (P.zS ? '<p>' + esc(P.zS) + '</p>' : ''), others = X.posts.filter(Q => Q.who === P.who && Q.id !== P.id);
  return '<div class="xph1"><a href="' + esc(uh) + '">' + xpAv(X, P.who, P.name, 'big') + '</a><div><a href="' + esc(uh) + '"><h1>' + esc(P.name) + '</h1></a><small>' + esc([P.domain, p.roleEn].filter(Boolean).join(' · ')) + '</small></div></div>' +
    '<div class="d-tags" style="padding:12px 18px 0"><span class="tag xc ' + P.cat + '">' + XP_CATE[P.cat] + '</span><span class="tag">' + esc(xpCh(P.ch, 1)) + '</span></div>' +
    '<div class="xpbig"' + (P.en ? '' : ' lang="zh-CN"') + '>' + (P.en ? '<p>' + esc(P.en).replace(/\n/g, '<br>') + '</p>' + xpCut(P, 1) : zh) + '</div>' + (P.en && hasZ ? '<details class="acc xpz"><summary>' + (P.dl ? 'Chinese (machine translation)' : 'Chinese summary') + '</summary><div class="xpo" lang="zh-CN">' + zh + '</div></details>' : '') + xpRefs(c, P) +
    '<p class="xpw">' + esc(xpExact(P.ts, 1) + ' · via ' + xpCh(P.ch, 1)) + '</p>' +
    '<a class="btn"' + H.extA(P.url, P.name, 'experts') + '>Read on ' + esc(P.domain || P.url) + ' ↗</a>' +
    '<button class="btn ghost" type="button" data-copy="/experts/p/' + P.id + '">Copy link to post</button>' +
    (others.length ? '<div class="sec">More from ' + esc(P.name) + '</div><div class="xpl">' + others.map(Q => xpCard(X, Q, 1)).join('') + '</div>' : '');
}
function expertHtml(c, o) {
  if (c.en) return expertHtmlEn(c, o);
  const X = xpData(c.ex), back = '<a class="btn ghost" href="/experts">回到海外观点</a>';
  if (o.view === 'u') {
    const all = X.posts.filter(P => P.who === o.id), P0 = all[0];
    if (!P0) return emptyBox('近 14 天没有这位作者的观点', '站内只保留近 14 天的观点；这位作者近期可能没有发文，或链接有误。') + back;
    const p = X.people[o.id] || {}, cnt = {}, doms = {};
    all.forEach(P => { cnt[P.cat] = (cnt[P.cat] || 0) + 1; if (P.domain) doms[P.domain] = (doms[P.domain] || 0) + 1; });
    const main = XP_CATS.slice().sort((a, b) => (cnt[b] || 0) - (cnt[a] || 0))[0], dom = Object.keys(doms).sort((a, b) => doms[b] - doms[a])[0] || '';
    return '<div class="xpf">' + xpAv(X, o.id, P0.name, 'big') + '<h1>' + esc(P0.name) + (p.zh && p.zh !== P0.name ? '<span>' + esc(p.zh) + '</span>' : '') + '</h1>' + (dom ? '<div class="dim">' + esc(dom) + '</div>' : '') +
      (p.role ? '<p>' + esc(p.role) + (/[。！？]$/.test(p.role) ? '' : '。') + '</p>' : '') +
      '<div class="xpfm"><span>主要方向 <b>' + XP_CATN[main] + '</b></span><span>来源 <b>' + esc([...new Set(all.map(P => xpCh(P.ch)))].join(' / ')) + '</b></span><span><b>' + all.length + '</b> 条观点</span>' + (p.followers ? '<span>' + esc((p.fsrc || 'X') + ' 粉丝 ' + xpFans(p.followers)) + '</span>' : '') + '</div></div>' +
      '<div class="xpl">' + all.map(P => xpCard(X, P)).join('') + '</div><button class="btn ghost" type="button" data-copy="/experts/u/' + esc(encodeURIComponent(o.id)) + '">复制这位作者主页的链接</button>';
  }
  const P = X.byId.get(o.id);
  if (!P) return emptyBox('这条观点已不在列表里', '站内只保留近 14 天的观点，它可能已经过期。') + back;
  const p = X.people[P.who] || {}, hasZh = !!(P.zT || P.zS), uh = '/experts/u/' + encodeURIComponent(P.who);
  const zh = (P.zT ? '<p class="xp-lead">' + esc(P.zT) + '</p>' : '') + (P.zS ? '<p>' + esc(P.zS) + '</p>' : ''), en = P.en ? '<p>' + esc(P.en).replace(/\n/g, '<br>') + '</p>' + xpCut(P) : '';
  const others = X.posts.filter(Q => Q.who === P.who && Q.id !== P.id);
  return '<div class="xph1"><a href="' + esc(uh) + '">' + xpAv(X, P.who, P.name, 'big') + '</a><div><a href="' + esc(uh) + '"><h1>' + esc(P.name) + (p.zh && p.zh !== P.name ? '（' + esc(p.zh) + '）' : '') + '</h1></a><small>' + esc([P.domain, p.role].filter(Boolean).join(' · ')) + '</small></div></div>' +
    '<div class="d-tags" style="padding:12px 18px 0"><span class="tag xc ' + P.cat + '">' + XP_CATN[P.cat] + '</span><span class="tag">' + esc(xpCh(P.ch)) + '</span></div>' +
    '<div class="xpbig"' + (hasZh ? '' : ' lang="en"') + '>' + (hasZh ? zh : en) + '</div>' + (hasZh && P.en ? '<div class="xpo" lang="en"><em>英文原文</em>' + en + '</div>' : '') + xpRefs(c, P) +
    '<p class="xpw">' + esc(xpExact(P.ts) + ' · 来自 ' + xpCh(P.ch) + (hasZh ? ' · ' + (P.dl ? '机器翻译' : '中文摘要') : '')) + '</p>' +
    '<a class="btn"' + H.extA(P.url, P.name, 'experts') + '>在 ' + esc(P.domain || P.url) + ' 阅读原文 ↗</a>' + (P.it.abroad ? '<p class="xpw" style="text-align:center;padding-top:6px">国内可能打不开</p>' : '') +
    (/^https:\/\/aihot\.news\//.test(P.it.aihot || '') ? '<a class="btn ghost"' + H.extA(P.it.aihot, 'AIHOT', 'experts') + '>在 AIHOT 查看中文页 ↗</a>' : '') +
    '<button class="btn ghost" type="button" data-copy="/experts/p/' + P.id + '">复制这条观点的链接</button>' +
    (others.length ? '<div class="sec">更多来自 ' + esc(P.name) + '</div><div class="xpl">' + others.map(Q => xpCard(X, Q)).join('') + '</div>' : '');
}

/* ---------- 关于：直接取电脑版「关于」页那一段（页面 #panel-about），要靠页面脚本填的几处由服务器填好（法规数、核对日期、汇率日期、媒体报道），
   按钮改成链接，内嵌图片换成 /page-img/（同 server.js 的 splitPageImgs，地址相同）。电脑版改了文字这里跟着变 ---------- */
const { splitPageImgs } = require('./pagesplit');
const AB = { at: -1 };
function aboutBits(pageFile) {
  const st = fs.statSync(pageFile);
  if (AB.at === st.mtimeMs) return AB;
  const html = fs.readFileSync(pageFile, 'utf8');
  const a = html.indexOf('<div id="panel-about"'), b = html.indexOf('<div id="panel-connect"', a);
  if (a < 0 || b < 0) throw new Error('页面里找不到「关于」页');
  let s0 = html.slice(html.indexOf('>', a) + 1, b);
  s0 = s0.slice(0, s0.lastIndexOf('</div>'));   // 去掉外层 #panel-about
  const fin = s => splitPageImgs(s).html.replace(/data-pimg="/g, 'src="')
    .replace(/ data-i18n(?:-[a-z]+)?="[^"]*"| data-page-node-id="[^"]*"/g, '')
    .replace(/<h2 class="h1x"[^>]*>([\s\S]*?)<\/h2>/, '<h1 class="h1x">$1</h1>')
    .replace(/<button type="button" class="(ab-btn[^"]*)" data-ab-go="(\w+)"[^>]*>([\s\S]*?)<\/button>/g, (m, cls, go, txt) => '<a class="' + cls + '" href="' + ({ list: '/laws', weekly: '/weekly', wish: '/wish' }[go] || '/' + go) + '">' + txt + '</a>')
    .replace(/ data-ab-go="\w+"/g, '');
  const s = fin(s0.replace(/<div class="ab-en"[\s\S]*?<!--\/ab-en-->/, '')), T = boardText(pageFile).en,   // 隐私说明中英文各一份，只留这一种语言的（EN0103）
     sEn = fin(i18nHtml(s0.replace(/<div class="ab-zh"[\s\S]*?<!--\/ab-zh-->/, '').replace(/<!--ab-zhonly[\s\S]*?<!--\/ab-zhonly-->/, '').replace('id="abScope"', 'id="abScope" data-i18n-html="ab.scope"'), T).replace('{d}', '<span id="lawsReviewedAt"></span>'));   // 英文：data-i18n / data-i18n-html 的字换成词典里的英文（EN1227）
  const pa = html.indexOf('\nconst PRESS = [');
  const press = pa < 0 ? [] : vm.runInNewContext('(' + html.slice(html.indexOf('[', pa), html.indexOf('\n];', pa) + 2) + ')');
  /* 「覆盖国家/地区」（2026-12-02 第三档补）：直接取页面里的 LM_NAME、EU_MEMBER 与 lmJuris（法规 → 国家 / 地区），电脑版加国家时这里跟着变；取不到就不显示这一项 */
  let lm = null;
  try {
    const grab = (start, end) => { const a = html.indexOf(start), b = a < 0 ? -1 : html.indexOf(end, a + start.length); if (b < 0) throw new Error('找不到 ' + start.trim()); return html.slice(a, b + end.length); };
    lm = vm.runInNewContext([grab('\nconst LM_NAME = ', ';'), grab('\nconst EU_MEMBER = ', ';'), grab('\nfunction lmJuris(l){', '\n}')].join('\n') + '\n({ LM_NAME, lmJuris })');
  } catch (e) { console.warn('[mobile] 关于页不显示覆盖国家/地区：' + e.message); }
  return Object.assign(AB, { at: st.mtimeMs, html: s, htmlEn: sEn, T, press: Array.isArray(press) ? press : [], lm });
}
/** 照词典换掉带 data-i18n（纯文字）、data-i18n-html 的元素里的内容（同电脑版 applyBoardI18n）；同名标签嵌套时按层数找结尾 */
function i18nHtml(s, T) {
  const re = /<([a-z0-9]+)\b[^>]*\sdata-i18n(-html)?="([^"]+)"[^>]*>/g; let out = '', at = 0, m;
  while ((m = re.exec(s))) {
    const v = T[m[3]]; if (v == null) continue;
    const tag = new RegExp('<(/?)' + m[1] + '\\b[^>]*>', 'g'); tag.lastIndex = re.lastIndex; let n = 1, e;
    while (n && (e = tag.exec(s))) n += e[1] ? -1 : 1;
    if (n) continue;
    out += s.slice(at, re.lastIndex) + (m[2] ? v : R.esc(v)); at = e.index; re.lastIndex = e.index;
  }
  return out + s.slice(at);
}
function aboutHtml(c) {
  const A = aboutBits(c.pageFile), en = !!c.en, X = LX(c), T = A.T, L = c.L, later = (L.laws || []).filter(l => l.reviewed && L.reviewedAt && l.reviewed > L.reviewedAt);
  const rv = !L.reviewedAt ? '—' : later.length ? X(L.reviewedAt + '；其中 ' + later.length + ' 部于 ' + later.map(l => l.reviewed).sort().pop() + ' 再次逐条核对', ED.enDay(L.reviewedAt) + '; ' + later.length + ' law' + (later.length === 1 ? ' was' : 's were') + ' rechecked line by line on ' + ED.enDay(later.map(l => l.reviewed).sort().pop())) : en ? ED.enDay(L.reviewedAt) : L.reviewedAt;   // 同页面 reviewedText
  const fx = (c.pen && c.pen.fx && c.pen.fx.date && (en ? ED.enDay(c.pen.fx.date) : c.pen.fx.date)) || X('见处罚页', 'see the penalties page');
  const press = A.press.map(p => '<div class="press"><span class="press-m"><b>' + esc(p.media) + '</b> · ' + esc(en ? ED.enDay(p.date) : p.date) + (p.via ? ' · ' + esc(en && p.via === '微信公众号' ? 'WeChat Official Account' : p.via) : '') + (p.self ? ' <span class="tag">' + X('作者自述', esc(T['ab.press.self'] || 'By the author')) + '</span>' : '') + '</span>' +
    '<a' + H.extA(p.url, p.media, 'about') + '>' + esc(p.title) + ' ↗</a>' + (Array.isArray(p.alt) && /^https?:\/\//.test(p.alt[1] || '') ? '<a class="alt"' + H.extA(p.alt[1], p.media, 'about') + '>' + esc(p.alt[0]) + ' ↗</a>' : '') + '</div>').join('') +
    A.press.filter(p => p.quote && !p.self).slice(0, 1).map(p => '<blockquote class="press-q">「' + esc(p.quote) + '」<cite>—— ' + esc(p.media) + '</cite></blockquote>').join('');
  /* 法规与标准库概览的统计卡（2026-12-02 第三档补，同电脑版 renderAboutStats）：只算现行与进行中的（ACTIVE_LAWS）；三个大类含相关基础法，
     覆盖国家/地区同 lmCount，立法进行中同 lawStage。点卡片同电脑版 lawGoClean：到法规库按这张卡的口径筛（去掉「只看 AI 专门」），手机上没有地图，覆盖那张不链 */
  const act = (L.laws || []).filter(l => !lapsed(l));
  const kEn = { '@law': 'ab.stat.law', '@policy': 'ab.stat.policy', '@std': 'ab.stat.std' }, sts = Object.entries(KIND_GROUPS).map(([v, [name0, ks]]) => { const name = X(name0, T[kEn[v]] || name0); const all = act.filter(l => ks.includes(l.kind)), base = all.filter(l => l.ai === false).length;
    return { l: name, n: all.length, u: X('部', T['ab.stat.unitLaw']), go: X('查看' + name, String(T['ab.stat.goLaw'] || '').replace('{name}', name)), href: '/laws?kd=' + encodeURIComponent(v), sub: base ? X('其中 AI 专门 ' + (all.length - base) + ' 部，相关基础法 ' + base + ' 部', fill(T['ab.stat.sub'], { ai: all.length - base, base })) : '' }; });
  if (A.lm) { const by = new Set(act.map(l => A.lm.lmJuris(l))); sts.push({ l: X('覆盖国家/地区', T['ab.stat.cover']), n: Object.keys(A.lm.LM_NAME).filter(k => by.has(k)).length, u: X('个', T['ab.stat.unitPlace']) }); }
  sts.push({ l: X('立法进行中', T['ab.stat.pending']), n: act.filter(l => lawStage(l) === '@pending').length, u: X('项', T['ab.stat.unitItem']), red: true, go: X('查看进行中的立法', T['ab.stat.goPending']), href: '/laws?st=' + encodeURIComponent('@pending') });
  const stats = '<div class="ab-sts">' + sts.map(x => (x.href ? '<a class="ab-st" href="' + esc(x.href) + '">' : '<div class="ab-st">') + '<span class="l">' + esc(x.l) + '</span><span class="n' + (x.red ? ' red' : '') + '"><b>' + x.n + '</b>' + esc(x.u) + '</span>' +
    (x.sub ? '<span class="sub">' + esc(x.sub) + '</span>' : '') + (x.go ? '<span class="go">' + esc(String(x.go).replace(/\s*→$/, '')) + ' ›</span>' : '') + (x.href ? '</a>' : '</div>')).join('') + '</div>';
  return '<div class="ab">' + (en ? A.htmlEn : A.html).replace(/(<[^>]*data-ab="reviewed"[^>]*>)[^<]*/g, (m, t) => t + esc(rv)).replace(/(<[^>]*data-ab="fx"[^>]*>)[^<]*/g, (m, t) => t + esc(fx))   // 核对日期有两处（收录口径折叠行、为什么可信第 1 条，2026-12-03）
    .replace(/(<span id="lawsReviewedAt">)[^<]*/, (m, t) => t + esc(rv))
    .replace(/<div class="stats" id="stats"[^>]*><\/div>/, () => '<a class="ab-stat" href="/laws"><b>' + c.lawsN + '</b>' + X(' 部现行法规与标准<span>查看法规库 ›</span>', ' laws and standards in force or pending<span>Open the law library ›</span>') + '</a>' + stats)
    .replace(/<div class="press-list" id="pressList"><\/div>/, '<div class="press-list">' + press + '</div>') + '</div>';
}

/* ---------- Agent 接入：文字与列表直接取电脑版页面，电脑版改了这里跟着变（同「关于」）。
   词条用 BOARD_I18N.zh（boardText）；示例问题 CN_QS；接口表 API、订阅表 FEED、4 个分组 GROUPS、接入资源，取 cnRender 里那几段在 vm 里算
   （has(页签) 换成标记 '?页签'，生成时同电脑版：侧栏里有这个页签、又没被 HIDE_TABS 藏起来才列）；栏目名取侧栏页签文字，cnTabName 里的全称优先（同电脑版）。
   手机上：提示词 + 复制放最前；接口 4 组默认收起（<details>）；Skill 只给下载，命令行安装请到电脑版。取不到就抛错，server.js 这次给电脑版 ---------- */
const CB = { at: -1 };
function connectBits(pageFile) {
  const st = fs.statSync(pageFile);
  if (CB.at === st.mtimeMs) return CB;
  const html = fs.readFileSync(pageFile, 'utf8');
  const r0 = html.indexOf('\nfunction cnRender(){'), n0 = html.indexOf('\nfunction cnTabName(tab){');
  if (r0 < 0 || n0 < 0) throw new Error('页面里找不到 cnRender / cnTabName');
  const cut = (start, end, from) => {
    const a = html.indexOf(start, from); if (a < 0) throw new Error('页面里找不到 ' + start.trim());
    const b = html.indexOf(end, a + start.length); if (b < 0) throw new Error('页面里找不到 ' + start.trim() + ' 的结尾');
    return html.slice(a + start.length, b);
  };
  const sb = { has: tab => '?' + tab, cnApiLang: () => '' }, ev = src => vm.runInNewContext('(' + src + ')', sb);
  const qs = ev('[' + cut('\nconst CN_QS = [', '\n];', 0) + ']');
  const api = ev('[' + cut('const API = [', '].filter(a=>a[4]);', r0) + ']');
  const feed = ev('[' + cut('const FEED = [', '].filter(f=>!f[3] || has(f[3]));', r0) + ']');
  const groups = ev('[' + cut('const GROUPS = [', '];', r0) + ']');
  const res = ev('[' + cut('links.innerHTML = [', '].map(', r0) + ']');
  const full = ev(cut('const full = ', ';', n0));
  const tb = html.indexOf('class="tabs'), tabs = {};
  if (tb < 0) throw new Error('页面里找不到侧栏页签');
  for (const m of html.slice(tb, html.indexOf('</nav>', tb)).matchAll(/data-tab="([a-z0-9]+)"[^>]*>(?:\s*<[^>]+>)*\s*([^<]+?)\s*</g)) if (!tabs[m[1]]) tabs[m[1]] = m[2];
  if (!qs.length || !api.length || !feed.length || groups.length !== 4 || !res.length) throw new Error('Agent 接入页的列表取出来不对');
  return Object.assign(CB, { at: st.mtimeMs, qs, api, feed, groups, res, full, tabs });
}
function connectHtml(c) {
  const K = connectBits(c.pageFile), zh = boardText(c.pageFile)[c.en ? 'en' : 'zh'] || {}, en = !!c.en, hide = c.hideTabs || [], base = c.base;
  const tz = (k, v) => { let s = zh[k]; if (s == null) s = k; if (v) s = String(s).replace(/\{(\w+)\}/g, (_, n) => v[n] == null ? '' : v[n]); return s; };   // 同电脑版 t()
  const has = tab => !!K.tabs[tab] && !hide.includes(tab);   // 同电脑版 has()：侧栏里有这个页签才列（治理动态已并进安全动态，侧栏没有）
  const on = h => h === true || (typeof h === 'string' && h[0] === '?' && has(h.slice(1)));
  const tabName = tab => (en && zh['cn.tab.' + tab]) || K.full[tab] || K.tabs[tab] || tab;
  const lu = u => en && /^\/api\/v1\/(?:agent|skill)/.test(u) ? u + '?lang=en' : u;   // 使用说明与 Skill 有英文版（同电脑版 cnApiLang）
  const copyL = tz('cn.copy'), openL = tz('cn.open');
  const acts = (url, open) => '<span class="cn-acts"><button type="button" data-cp="' + esc(url) + '">' + esc(copyL) + '</button><a href="' + esc(open) + '" target="_blank" rel="noopener">' + esc(openL) + '</a></span>';
  const row = (name, sub, desc, url, open) => '<div class="cn-row"><b>' + esc(name) + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</b><p>' + esc(desc) + '</p><code>' + esc(url) + '</code>' + acts(url, open) + '</div>';
  /* 接口 4 组（同电脑版 cnRender）：动态与白皮书的几个 type 并成一行，点 type 换说明和地址（m.js） */
  const api = K.api.filter(a => on(a[4])), isNews = a => a[3].startsWith('/api/v1/news'), news = api.filter(isNews);
  const apiRow = ([tab, sub, d, u]) => tab === '通用' ? row(tz(sub), '', tz(d), base + lu(u), lu(u)) : row(tabName(tab), sub && sub.indexOf('cn.') === 0 ? tz(sub) : sub, tz(d), base + u, u);
  const newsRow = () => '<div class="cn-row cn-news"><b>' + esc(tz('cn.api.news')) + '<small>type=</small></b><div class="chips cn-types" role="group" aria-label="type">' +
    news.map((x, j) => '<button class="chip" type="button" data-k="' + j + '" aria-pressed="' + (j === 0) + '" title="' + esc(tabName(x[0])) + '">' + esc(x[1].replace('type=', '')) + '</button>').join('') + '</div>' +
    news.map((x, j) => '<div class="cn-nv" data-k="' + j + '"' + (j ? ' hidden' : '') + '><p>' + esc(tz(x[2])) + '</p><code>' + esc(base + x[3]) + '</code>' + acts(base + x[3], x[3]) + '</div>').join('') + '</div>';
  const left = api.slice();
  const groups = K.groups.map(([k, f]) => {
    const its = left.filter(f); its.forEach(a => left.splice(left.indexOf(a), 1)); if (!its.length) return '';
    return '<details class="cn-grp"><summary><b>' + esc(tz(k)) + '</b><span>' + esc(tz('cn.grp.n', { n: its.length })) + '</span></summary><div class="cn-list">' +
      its.filter(a => !isNews(a)).map(apiRow).join('') + (its.some(isNews) ? newsRow() : '') + '</div></details>';
  }).join('');
  const feeds = K.feed.filter(f => !f[3] || has(f[3])).map(([n, u, d]) => [n, en ? u.replace(/^rss\//, 'rss/en/') : u, d]).map(([n, u, d]) => row(tz(n), '', tz(d), base + '/' + u, '/' + u)).join('');
  /* 提示词（同电脑版 cnPrompt）：data-tpl 里留着 {q}，点示例问题时 m.js 换进去 */
  const qs = K.qs.map((q, i) => { const s = zh['cn.q' + (i + 1)]; return s ? s : q; });
  const tpl = tz('cn.prompt', { url: base + lu('/api/v1/agent'), q: '{q}' });
  const rules = tz('cn.rules'), rl = /^<b>([^<]*?)[：:]?<\/b>/.exec(rules);
  const card = (eye, h2, p) => '<section class="cn-card"><p class="cn-eye">' + esc(tz(eye)) + '</p><h2>' + esc(tz(h2)) + '</h2>' + (p ? '<p class="cn-p">' + esc(tz(p)) + '</p>' : '');
  return '<div class="cn">' +
    '<section class="cn-hero"><h1 class="h1x">' + tz('cn.h1') + '</h1><p class="cn-lead">' + esc(tz('cn.lead')) + '</p>' +
      '<p class="cn-meta"><span class="cn-ok">' + esc(tz('cn.ok')) + '</span><span>' + esc(tz('cn.verLabel')) + ' <b>' + esc(c.apiVer || '—') + '</b></span><span>' + esc(tz('cn.anon')) + '</span></p></section>' +
    '<details class="cn-upd"><summary><span class="cn-upd-tag">' + esc(tz('cn.upd.tag')) + '</span><b>' + esc(tz('cn.upd.h')) + '</b><span class="cn-upd-more">' + esc(tz('cn.upd.more')) + ' ›</span></summary><p>' + tz('cn.upd.p') + '</p><ul>' + tz('cn.upd.ul') + '</ul></details>' +
    card('cn.easy.eye', 'cn.easy.h2', 'cn.easy.p') + '<ol class="cn-steps">' +
      '<li><b>' + esc(tz('cn.s1.b')) + '</b><span>' + esc(tz('cn.s1.s')) + '</span><pre class="cn-pre" id="cnPrompt" data-tpl="' + esc(tpl) + '">' + esc(tpl.replace('{q}', qs[0])) + '</pre>' +
        '<button type="button" class="btn cn-cp" data-cp-from="#cnPrompt">' + esc(copyL) + '</button></li>' +
      '<li><b>' + esc(tz('cn.s2.b')) + '</b><span>' + esc(tz('cn.s2.s')) + '</span><div class="chips cn-qs" id="cnQs" role="group">' +
        qs.map((q, i) => '<button class="chip" type="button" data-q="' + esc(q) + '" aria-pressed="' + (i === 0) + '">' + esc(q) + '</button>').join('') + '</div></li>' +
      '<li><b>' + esc(tz('cn.s3.b')) + '</b><span>' + esc(tz('cn.s3.s')) + '</span></li></ol></section>' +
    card('cn.skill.eye', 'cn.skill.h2', 'cn.sk.w1p') +
      '<div class="btn2"><a class="btn ghost" href="' + lu('/api/v1/skill.zip') + '" download="aisecsight-skill' + (en ? '-en' : '') + '.zip">' + esc(tz('cn.sk.zip')) + '</a><a class="btn ghost" href="' + lu('/api/v1/skill') + '" download="SKILL.md">' + esc(tz('cn.sk.md')) + '</a></div>' +
      '<p class="cn-p cn-pc">' + (en ? 'To install it into a skills directory from the command line, open this page on a computer (<a href="/connect?pc=1">desktop site</a>)' : '用命令行装进 skills 目录：请在电脑上打开本页（<a href="/connect?pc=1">电脑版</a>）') + '</p></section>' +
    card('cn.api.eye', 'cn.api.h2', 'cn.api.p') + groups + '</section>' +
    card('cn.rss.eye', 'cn.rss.h2', 'cn.rss.p') + '<div class="cn-list">' + feeds + '</div></section>' +
    '<section class="cn-card cn-end"><p class="cn-res"><b>' + esc(tz('cn.res')) + '</b>' +
      K.res.map(([n, u]) => '<a href="' + esc(lu(u)) + '" target="_blank" rel="noopener">' + esc(n.indexOf('cn.') === 0 ? tz(n) : n) + '</a>').join('') + '</p>' +
      '<details class="cn-rules"><summary>' + esc(rl ? rl[1] : en ? 'Terms of use' : '使用规则') + '</summary><div>' + (rl ? rules.slice(rl[0].length) : rules) + '</div></details></section>' +
    '</div>';
}

/* ---------- 许愿池：同一个接口（/api/wish 提交、/api/wish/<编号>/vote +1）、同一份公开列表（wishes.publicList）与机器翻译（data/wish-en.json）；
   文案读页面里的 wi.*（BOARD_I18N.zh）；本机记录（我提交的、+1 过的、昵称）与电脑版共用 localStorage 的 aiss.wish.* ---------- */
/* 网站更新记录（许愿池页底，2026-12-02 逐页对照补）：直接取页面里那一段（.wish-log-h 后的两个 .hl-log 列表），按页面修改时间缓存；
   手机上先列最近 WLOG_FIRST 条，其余点「看全部更新记录」时取（/m/wish-log.json），整段压缩后约 26 KB */
const WLOG = { at: -1 }, WLOG_FIRST = 10;
function wishLogBits(pageFile) {
  const st = fs.statSync(pageFile);
  if (WLOG.at === st.mtimeMs) return WLOG;
  const html = fs.readFileSync(pageFile, 'utf8'), a = html.indexOf('<div class="hl-h3 wish-log-h">');
  if (a < 0) return Object.assign(WLOG, { at: st.mtimeMs, note: '', items: [] });
  const b = html.indexOf('</ul></details>', a), seg = b > a ? html.slice(a, b + 15) : '';
  const note = ((/<div class="hl-h3 wish-log-h">网站更新记录 <span>([^<]*)<\/span>/.exec(seg) || [])[1] || '').trim();
  const items = (seg.match(/<li>[\s\S]*?<\/li>/g) || []).map(x => x.replace(/ data-[a-z-]+="[^"]*"/g, '').replace(/\r?\n\s*/g, ' '));
  return Object.assign(WLOG, { at: st.mtimeMs, note, items });
}
function wishLogMore(pageFile, en, tr) { const W = en ? wishLogEn(boardText(pageFile).en, tr) : wishLogBits(pageFile); return { html: W.items.slice(WLOG_FIRST).join('') }; }
/** 英文的更新记录：最近 20 条的机器翻译（data/wish-en.json 的 log，同电脑版 wishLogSync） */
function wishLogEn(T, tr) { return { items: ((tr && tr.log) || []).map(x => { const k = T['wi.kind.' + x.kind]; return '<li><span class="' + esc(x.cls || 'add') + '">' + esc(k && !hasZh(k) ? k : 'Change') + '</span> <b>' + esc(ED.enDay(x.d || '')) + '</b> ' + esc(x.en) + '</li>'; }) }; }
/* 英文页只链有英文版的页（同电脑版 enLinkOk）：站外照常 */
const enOk = h => { const m = /^(?:https?:\/\/(?:www\.)?aisecsight\.com)?(\/[^?#]*)?/i.exec(h || ''); return /^https?:/i.test(h || '') && !/^https?:\/\/(?:www\.)?aisecsight\.com/i.test(h) ? true : EN_PATH.test((m && m[1]) || '/') || /^\/rss\//.test((m && m[1]) || ''); };
function wishHtml(c) {
  const T = BT(c), en = !!c.en, X = LX(c), CO = X('：', ': '), t = (k, v) => fill(T[k], v), all = c.wishes || [], TR = (c.wishTr && c.wishTr.wishes) || {};
  const isZh = x => (String(x || '').match(/[\u4e00-\u9fff]/g) || []).length >= 2;   // 同页面 wishIsZh
  const tx = (w, f) => { const o = w[f]; if (!o) return ''; const z = en ? (isZh(o) ? (TR[w.id] || {})[f + 'En'] : '') : isZh(o) ? '' : (TR[w.id] || {})[f + 'Zh'];
    return z && z !== o ? '<span class="wt">' + esc(z) + '<details><summary>' + esc(t(en ? 'wi.trEn' : 'wi.trZh')) + ' · ' + esc(t('wi.orig')) + '</summary>' + esc(o) + '</details></span>' : esc(o); };
  const fromName = f => { const m = /^\/(law|qa|incidents)\/(.+)$/.exec(f || ''); if (m) return m[1] === 'law' ? (c.I.law.has(m[2]) ? lawNm(c, c.I.law.get(m[2])) : X('法规 ', 'Law ') + m[2]) : m[1] === 'qa' ? X('合规问答 ', 'Compliance Q&A ') + m[2] : X('AI 安全大事记 ', 'AI security incident ') + m[2]; return T['page.' + (String(f).slice(1) || 'list')] || f; };
  const card = w => {
    const link = w.link && (!en || enOk(w.link)) ? ' <a href="' + esc(w.link) + '"' + (/^https?:/.test(w.link) ? ' target="_blank" rel="noopener"' : '') + '>' + esc(t('wi.view')) + '</a>' : '';
    const res = w.status === 'done' ? '<div class="wres done"><b>' + esc(t('wi.done')) + '</b>' + (w.doneDate ? ' · ' + esc(en ? ED.enDay(w.doneDate) : w.doneDate) : '') + (w.reply ? X('　', ' ') + tx(w, 'reply') : '') + link + '</div>'
      : w.status === 'wontdo' ? '<div class="wres wontdo">' + esc(t('wi.wontdo')) + (w.reply ? CO + tx(w, 'reply') : '') + '</div>' : '';
    const act = w.status !== 'new' ? (w.votes ? '<div class="wact"><span class="wvotes">' + esc(t('wi.votes', { n: w.votes })) + '</span></div>' : '')
      : '<div class="wact"><button type="button" class="wvote" data-vote="' + w.id + '" data-n="' + (w.votes || 0) + '">' + esc(t('wi.vote')) + X('（' + (w.votes || 0) + '）', ' (' + (w.votes || 0) + ')') + '</button></div>';
    return '<div class="wcard' + (w.status === 'done' ? ' is-done' : '') + '" data-id="' + w.id + '" data-s="' + esc(w.status) + '" data-v="' + (w.votes || 0) + '">' +
      '<div class="wm"><span class="wid">#' + w.id + '</span><span class="wcat c-' + esc(w.cat) + '">' + esc(T['wi.cat.' + w.cat] || T['wi.cat.other']) + '</span><span>' + esc(!w.nick || w.nick === '匿名用户' ? t('wi.anon') : en ? { '站长': 'Site owner', '读者': 'Reader' }[w.nick] || w.nick : w.nick) + '</span><span>' + esc(en ? ED.enDay(w.date) : w.date || '') + '</span></div>' +
      '<div class="wtext">' + tx(w, 'text') + '</div>' + (w.from ? '<div class="wsrc2">' + esc(t('wi.fromPage')) + (!en || enOk(w.from) ? '<a href="' + esc(w.from) + '">' + esc(fromName(w.from)) + '</a>' : esc(fromName(w.from))) + '</div>' : '') + res + act + '</div>';
  };
  const WL = !c.pageFile ? { items: [] } : en ? wishLogEn(T, c.wishTr) : wishLogBits(c.pageFile);
  const from = /^\/[a-z0-9\/_.-]{0,80}$/i.test(c.sp.get('from') || '') ? c.sp.get('from') : '';   // 从法规、大事记页点「去许愿」带来的来源页（同电脑版 WISH.ctx）
  const off = all.filter(w => w.status === 'offtopic').sort((a, b) => b.id - a.id), main = all.filter(w => w.status !== 'offtopic').sort((a, b) => b.id - a.id);
  const nAll = all.length - off.length, nDone = all.filter(w => w.status === 'done').length;
  const labels = {}; ['vote', 'voted', 'votes', 'anon', 'held', 'heldTip', 'short', 'sending', 'ok', 'okHeld', 'fail', 'opFail', 'empty.new', 'empty.votes', 'empty.done', 'empty.mine', 'sim'].forEach(k => { labels[k] = T['wi.' + k] || ''; });
  return '<div class="whero"><h1 class="h1x">' + (T['wi.h1'] || X('许愿池', 'Wish list')) + '</h1><p>' + esc(T['wi.lead']) + '</p>' +
      '<div class="wstat">' + String(T['wi.meta'] || '').replace(/<b id="wishHeroN">[^<]*<\/b>/, '<b>' + nAll + '</b>').replace(/<b id="wishHeroDone">[^<]*<\/b>/, '<b>' + nDone + '</b>') + '</div><p class="wwarn">' + esc(T['wi.warn']) + '</p></div>' +
    '<form class="wform" id="wishForm" autocomplete="off" novalidate><div class="chips tight" id="wishStarts" role="group" aria-label="' + X('愿望类型', 'Wish type') + '">' + ['add', 'fix', 'source', 'feature'].map(k => '<button class="chip" type="button" data-cat="' + k + '" data-pre="' + esc(T['wi.pre.' + k]) + '" aria-pressed="false">' + esc(String(T['wi.pre.' + k] || '').replace(/[：:]\s*$/, '')) + '</button>').join('') + '</div>' +
      (from ? '<p class="wctx" id="wishCtx" data-from="' + esc(from) + '">' + esc(t('wi.fromPage')) + '<a href="' + esc(from) + '">' + esc(fromName(from)) + '</a> · <button type="button" id="wishCtxX">' + esc(t('wi.drop')) + '</button></p>' : '') +
      '<textarea id="wishText" maxlength="300" rows="4" placeholder="' + esc(String(T['wi.ph'] || '').replace(/（Ctrl[^）]*）| \(Ctrl[^)]*\)/, '')) + '" aria-label="' + esc(T['wi.aria.text']) + '"></textarea>' +
      '<div class="wsim" id="wishSim" hidden></div>' +   // 打字时提示相似的愿望（2026-12-02 第三档补，同电脑版 #wishSim，m.js 填）
      '<div class="wrow"><input id="wishNick" maxlength="20" placeholder="' + esc(T['wi.nickPh']) + '" aria-label="' + esc(T['wi.nickAria']) + '"><span id="wishCnt">0 / 300</span></div>' +
      '<input type="text" name="website" id="wishHp" class="wish-hp" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<button type="submit" class="btn" id="wishSubmit">' + esc(T['wi.submit']) + '</button><p class="wmsg" id="wishMsg" role="status"></p></form>' +
    '<div class="chips" id="wishTabs" role="group" aria-label="' + X('愿望列表', 'Wishes') + '">' + ['new', 'votes', 'done', 'mine'].map((k, i) => '<button class="chip" type="button" data-f="' + k + '" aria-pressed="' + (i === 0) + '">' + esc(T['wi.tab.' + k]) + '</button>').join('') + '</div>' +
    '<div class="count"><span>' + esc(t('wi.count', { n: nAll, d: nDone })) + '</span><span></span></div>' +
    '<div id="wishList">' + main.map(card).join('') + '</div><p class="empty" id="wishNone"' + (main.length ? ' hidden' : '') + '>' + esc(T['wi.empty.new']) + '</p>' +
    (off.length ? '<details class="acc bx" id="wishFold"><summary>' + esc(t('wi.fold', { n: off.length })) + '</summary>' + off.map(card).join('') + '</details>' : '') +
    (WL.items.length ? '<div class="sec">' + X('网站更新记录', 'Site changelog') + '</div>' + (en ? '<p class="bnote" style="padding-top:2px">Latest ' + WL.items.length + ' entries, machine-translated from Chinese. <a href="/wish?lang=zh" style="color:var(--g2)">Full changelog in Chinese ›</a></p>' : '') + (WL.note ? '<p class="bnote" style="padding-top:2px">' + esc(WL.note) + '</p>' : '') + '<ul class="wlog" id="wlog">' + WL.items.slice(0, WLOG_FIRST).join('') + '</ul>' +
      (WL.items.length > WLOG_FIRST ? '<button class="btn ghost" type="button" id="wlogMore">' + X('看全部更新记录（' + WL.items.length + ' 条）', 'Show ' + (WL.items.length - WLOG_FIRST) + ' more') + '</button>' : '') : '') +
    '<script type="application/json" id="wishT">' + JSON.stringify(labels).replace(/</g, '\\u003c') + '</script>';
}

/* ---------- 手机打开的是电脑版页面时，右下角给「回到手机版」（2026-12-01，server.js 写进电脑版页面，不改页面文件）：
   手机版没有这一页（如源健康）→ 回到手机版首页；?pc=1 看这一次电脑版 → 回到这一页的手机版；开关 on 时手机选了电脑版 → 切换到手机版。英文不给 ---------- */
function deskBack(req, sp, mode) {
  mode = mode || MODE;
  if (mode === 'on' && sp.get('lang') === 'en' && cookieOf(req) === '0' && !sp.get('m') && EN_PATH.test(pathOf(req)) && isPhone(req.headers['user-agent']) && !isCrawler(req.headers['user-agent'])) return { href: req.url + '&m=1', text: 'Phone version' };   // 英文页里选过「Desktop site」的，给一条回来的路（EN1226b）
  if (mode !== 'off' && sp.get('lang') === 'en' && sp.get('pc') === '1' && !isCrawler(req.headers['user-agent'])) { const s2 = new URLSearchParams(sp); s2.delete('pc'); return want(req, s2, mode) ? { href: pathOf(req) + '?' + s2, text: 'Phone version' } : null; }   // 英文榜单等页点了「Full board on the desktop site」（EN1227）
  if (mode === 'off' || sp.get('lang') === 'en' || isCrawler(req.headers['user-agent'])) return null;   // 爬虫拿到的电脑版页面（手机版没有的页）不加这个按钮（GE1219）
  const u = new URL(req.url || '/', 'http://x'); u.searchParams.delete('pc'); u.searchParams.delete('m');
  const path = u.pathname + u.search;
  if (sp.get('pc') === '1') { const s2 = new URLSearchParams(sp); s2.delete('pc'); return want(req, s2, mode) ? { href: path, text: '回到手机版' } : null; }
  if (want(req, sp, mode)) return { href: '/', text: '回到手机版首页' };
  const q = sp.get('m'), c = q === '1' || q === '0' ? q : cookieOf(req);
  if (mode === 'on' && c === '0' && isPhone(req.headers['user-agent'])) return { href: u.pathname + (u.search ? u.search + '&' : '?') + 'm=1', text: '切换到手机版' };
  return null;
}

/* ---------- 整页 ---------- */
const ICON = {
  logo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M5 21h14M6 8h12M6 8l-3 6a3 3 0 0 0 6 0L6 8zm12 0-3 6a3 3 0 0 0 6 0l-3-6z"/></svg>',
  search: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  back: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>',
  share: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 7.5 12 3.5l4 4M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
};
const NAV = [
  ['today', '/', '今日', '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M7.5 9h9M7.5 12.5h9M7.5 16h5"/>'],
  ['laws', '/laws', '法规', '<path d="M12 4v16M6 20h12M5 8h14M5 8l-2.5 5.5a2.6 2.6 0 0 0 5 0L5 8zm14 0-2.5 5.5a2.6 2.6 0 0 0 5 0L19 8z"/>'],
  ['dyn', '/safety', '动态', '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.2 7.5 9.5 4.4-1.3 7.5-4.9 7.5-9.5V6L12 3z"/><path d="M8.5 12.5h2l1.2-3 1.8 5.5 1.2-2.5h1.8"/>'],
  ['views', '/experts', '观点', '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z"/><path d="M8.3 12.8c1-.4 1.6-1.2 1.6-2.4V9.2H8.2M13.3 12.8c1-.4 1.6-1.2 1.6-2.4V9.2h-1.7"/>'],
  ['more', '/more', '更多', '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>'],
];
const NAV_EN = { today: 'Today', laws: 'Laws', dyn: 'News', views: 'Experts', more: 'More' };
const nav = (sec, en) => '<nav class="bnav" aria-label="' + (en ? 'Main' : '主导航') + '">' + NAV.map(([k, h, n, d]) => '<a href="' + h + '"' + (k === sec ? ' aria-current="page"' : '') + '><svg class="ico" viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>' + (en ? NAV_EN[k] : n) + '</a>').join('') + '</nav>';
/* 顶栏标题：正文里没有 h1 的页面（法规库、安全动态、大事记、问答、日历、榜单、海外观点等）用它当 h1（2026-12-07 搜索检查：每页正好一个 h1）；
   样式全在 .ttl 上（字号、粗细写死，全局已清掉 margin），换成 h1 外观不变 */
/* back = [地址, 文字, 不后退]：默认带 data-back（从站内来的退回上一页）；第三项为真时直接打开那个地址（法规向导，2026-12-13） */
/* 英文页的站内链接一律带 lang=en（页面、复制链接用的地址）；/m/、/data/ 这类文件不动；写成 ?lang=zh 的是回中文，去掉参数 */
function enLinks(c, html) {
  if (!c || !c.en) return html;
  return html.replace(/ (href|data-copy)="(\/(?!\/|m\/|data\/|rss\/|api\/|page-|poster\/|og\/)[^"#]*)(#[^"]*)?"/g, (m, a, u, h) => /[?;&]lang=en\b/.test(u) || /\.(?:svg|png|ico|xml|json|js|css|txt|ics|pdf)$/.test(u.split('?')[0]) ? m : / /.test(u) ? m
    : ' ' + a + '="' + (/\?lang=zh$/.test(u) ? u.replace(/\?lang=zh$/, '') : u + (u.includes('?') ? '&amp;' : '?') + 'lang=en') + (h || '') + '"');
}
/* 换语言按钮的地址：这一页有另一种语言就去同一页（EN1226b；原来从中文点 EN 一律到英文首页），筛选参数带着 */
function langHref(c, kind, toEn) {
  const q = new URLSearchParams(); for (const k of ['t', 'tab', 'tag', 'cat', 'item', 'dim', 'r', 'g', 's']) { const v = c.sp && c.sp.get(k); if (v) q.set(k, v); }
  if (toEn) { const ok = c.path && EN_KINDS.includes(kind); if (!ok) return '/?lang=en'; q.set('lang', 'en'); }
  else q.set('lang', 'zh');   // 写明中文，服务器记住这个选择（EN0101）；有脚本时 m.js 记好再去不带参数的网址
  const s = q.toString(); return R.esc((c.path || '/') + (s ? '?' + s : ''));
}
const topBar = (title, back, h1, en, lang) => back
  ? '<header class="top"><a class="back" href="' + back[0] + '"' + (back[2] ? '' : ' data-back') + '>' + ICON.back + '<span>' + back[1] + '</span></a><span class="ttl"></span><button class="tbtn" type="button" data-copy aria-label="' + (en ? 'Copy link' : '复制链接') + '">' + ICON.share + '</button></header>'
  : '<header class="top"><a class="logo" href="/" aria-label="AISecSight' + (en ? ' home' : ' 首页') + '">' + ICON.logo + '</a>' + (h1 ? '<h1 class="ttl">' + R.esc(title) + '</h1>' : '<span class="ttl">' + R.esc(title) + '</span>') +
    '<a class="tbtn" href="/laws?q=" aria-label="' + (en ? 'Search laws' : '搜索法规') + '">' + ICON.search + '</a>' + lang + '</header>';
/* RSS 订阅地址（2026-12-19 GE1219，与电脑版页面 <head> 里的 5 个相同；测试核对两边一致）：爬虫拿手机版后照样能发现订阅 */
const rssLinks = (l, d) => l.map(([t, f]) => '<link rel="alternate" type="application/rss+xml" title="AISecSight · ' + t + '" href="/rss/' + d + f + '.xml">').join('\n');
const RSS_LINKS = rssLinks([['AI 安全动态', 'safety'], ['AI 治理动态', 'news'], ['法规复核提醒', 'law-review'], ['每周要点', 'weekly'], ['AI 安全白皮书', 'wp']], '');
const RSS_LINKS_EN = rssLinks([['AI Security News', 'safety'], ['AI Governance News', 'news'], ['Law Status Alerts', 'law-review'], ['Weekly Brief', 'weekly'], ['AI Security Reports', 'wp']], 'en/');
const FOOT = '<p class="foot">内容按北京时间显示 · <a href="/about">关于本站</a> · <a href="/?m=0">电脑版</a><br>AISecSight · AI 安全洞察</p>';
const FOOT_EN = '<p class="foot"><span id="tzN">Times are Beijing time</span> · <a href="/about">About</a> · <a href="/?m=0">Desktop site</a><br>For research reference only, not legal advice</p>';

/**
 * 组装整页。kind：today | laws | law | more；head：这一页给搜索引擎的标签（与电脑版同一份，seo.headTags / itemHead，含 <title>）
 */
function page0(kind, head, inner, extra) {
  inner = ED.untok(inner);
  extra = extra || {};
  const c = extra.c || {}, en = !!c.en;
  const sec = /^(law|qa|qaa|calendar|guide|analysis|oversea|penalty)$/.test(kind) ? 'laws' : /^(safety|incidents|incident|wp|board|attacks|mine)$/.test(kind) ? 'dyn' : /^(experts|xp)$/.test(kind) ? 'views' : /^(weekly|about|wish|connect)$/.test(kind) ? 'more' : kind;
  const title = { today: 'AISecSight', laws: '法规', more: '更多', safety: '动态', incidents: '动态', wp: '动态', board: '榜单', qa: '合规问答', calendar: '合规日历', weekly: '每周要点', experts: '海外观点', about: '关于本站', wish: '许愿池', connect: 'Agent 接入', guide: '法规向导', attacks: '攻击手法地图', mine: '和我有关', analysis: '法规关系', oversea: '出海合规' }[kind] || '';
  const tEn = { today: 'AISecSight', laws: 'Laws', more: 'More', safety: 'News', incidents: 'News', experts: 'Expert Posts', attacks: 'Attack map', mine: 'My Stack', wp: 'News', board: 'Rankings', weekly: 'Weekly Brief', about: 'About', wish: 'Wish list', connect: 'API & Agents', guide: 'Law Finder', calendar: 'Law Calendar', penalty: 'Penalties' }[kind] || '';
  /* 法规向导的「‹ 法规」直接打开 /laws */
  const back = en ? { guide: ['/laws', 'Laws', 1], attacks: ['/incidents', 'Incidents', 1], mine: ['/safety', 'News', 1], law: ['/laws', 'Laws'], incident: ['/incidents', 'Incidents'], xp: ['/experts', 'Experts'] }[kind] || null : { attacks: ['/incidents', '大事记', 1], mine: ['/safety', '动态', 1], guide: ['/laws', '法规', 1], law: ['/laws', '法规'], incident: ['/incidents', '大事记'], qaa: ['/qa', '问答'], xp: ['/experts', '观点'] }[kind] || null;
  const lang = '<a class="lang' + (en ? ' en' : '') + '" href="' + langHref(c, kind, !en) + '" aria-label="' + (en ? '中文' : 'English') + '" hreflang="' + (en ? 'zh-CN' : 'en') + '">' + (en ? '<span>中</span><b>EN</b>' : '<b>中</b><span>EN</span>') + '</a>';
  const zo = !en && c.sp && c.sp.get('lang') === 'en' && ZH_ONLY.test(c.path || '') ? '<p class="zo" lang="en">This page is available in Chinese only. <a href="/laws?lang=en">Back to Laws in English ›</a></p>' : '';   // EN1227
  return '<!doctype html>\n<html lang="' + (en ? 'en' : 'zh-CN') + '"><head><meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n<meta name="theme-color" content="#050920">\n' +
    head + '\n<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">\n' +
    '<link rel="manifest" href="/manifest' + (en ? '-en' : '') + '.webmanifest"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black"><meta name="apple-mobile-web-app-title" content="' + (en ? 'AISecSight' : 'AI安全洞察') + '">\n' +   // 加到手机主屏幕（UX2，2026-12-30）
    (en ? RSS_LINKS_EN : RSS_LINKS) + '\n<style>' + cssFor(kind) + '</style>\n' +
    (/^<nav class="subnav"/.test(inner) ? '<script>try{var s=sessionStorage.getItem("aissSw");if(s){sessionStorage.removeItem("aissSw");document.documentElement.setAttribute("data-sw",s)}}catch(e){}</script>\n' : '') + '</head>\n' +   // 左右滑动换过来的（SW1231）：内容马上显示，只从那一侧移进 26px
    '<body data-page="' + kind + '" data-sec="' + sec + '"' + (/^<nav class="subnav"/.test(inner) ? ' data-sub="1"' : '') + (extra.id ? ' data-id="' + R.esc(extra.id) + '"' : '') + (extra.t10 ? ' data-t10="1"' : '') + (extra.tag ? ' data-tag="' + R.esc(extra.tag) + '"' : '') + (PG_KIND[kind] ? ' data-pg="' + PG_KIND[kind] + '"' : '') + '>\n' +
    enLinks(c, topBar(en ? tEn : title, back, !/<h1[\s>]/.test(inner), en, '\0')).replace('\0', () => lang) + '\n<main id="main">' + enLinks(c, (/^<nav class="subnav"/.test(inner) ? inner.replace('</nav>', '</nav>' + zo) : zo + inner) + (en ? FOOT_EN : FOOT)) + '</main>\n' + enLinks(c, nav(sec, en)) + '\n' + (kind === 'law' ? '<script src="' + fileUrl('glance.js') + '" defer></script>' : PG_KIND[kind] ? '<script src="' + fileUrl('pg-' + PG_KIND[kind] + '.js') + '" defer></script>' : '') + '<script src="' + fileUrl('m.js') + '" defer></script>\n</body></html>\n';
}

/**
 * 生成一页。c：数据（见各 *Model）；seo：_dev/collector/seo.js；kind：today | laws | law | more；law：法规条目（kind=law 时）
 */
function render(kind, c, seo, law) {
  const lg = c.en ? 'en' : 'zh', RL = RR(c), page = (k, h, i, x) => page0(k, h, i, Object.assign({ c }, x));
  /* 英文的单条页：标题、描述、canonical 都是英文的（seo.itemHead，EN0101）；英译对不上、仍按中文页给标签的那几条，标题照旧换成英文名 */
  const itemHead = (h, name) => h.en ? h.head : c.en ? h.head.replace(/<title>[\s\S]*?<\/title>/, () => '<title>' + R.esc(name) + ' · AISecSight</title>') : h.head;
  if (kind === 'today') {
    return page('today', seo.headTags('home', c.base, c.cnt || c.lawsN, lg), '<div class="hm" id="pg" data-v="' + R.esc(c.pgv) + lg + '">' + c.pg + '</div><script>window.AISS_HL_T=performance.now()</script>');
  }
  if (kind === 'laws') {   // law 参数为 'top10' 时是 /top10（与 /laws?t=top10 同一页）
    const t10 = law === 'top10' || c.sp.get('t') === 'top10', M = lawsModel(c, t10, c.sp.get('q'));
    return page('laws', seo.headTags(t10 ? 'top10' : 'list', c.base, c.cnt || c.lawsN, lg), RL.lawsPage(M), { t10 });
  }
  if (kind === 'law') {
    const h = seo.itemHead('law', law, c.base, c.hx('law', law));
    return page('law', itemHead(h, lawNm(c, law)), RL.lawPage(lawModel(c, law)), { id: law.id });
  }
  if (kind === 'safety') {
    const M = safetyModel(c);
    /* 点进来的这条放到屏幕正中（同电脑版 2026-12-01「跳转定位：放到正中」）：列表一写完就滚过去，不等程序代码 */
    return page('safety', seo.headTags('safety', c.base, c.cnt || c.lawsN, lg), RL.safetyPage(M) + (M.focusKey ? '<script>(function(){var f=document.getElementById("focus");if(f)f.scrollIntoView()})()</script>' : ''), { tag: M.tag });
  }
  if (kind === 'incidents') {
    const M = incidentsModel(c, c.sp.get('cat'));
    return page('incidents', seo.headTags('incidents', c.base, c.cnt || c.lawsN, lg), RL.incidentsPage(M), { tag: M.cat });
  }
  if (kind === 'incident') {
    const h = seo.itemHead('incidents', law, c.base, c.hx('incidents', law));
    const M = incidentModel(c, law);
    return page('incident', itemHead(h, M.t), RL.incidentPage(M), { id: law._id });
  }
  if (kind === 'wp') {
    const M = wpModel(c);
    return page('wp', seo.headTags('wp', c.base, c.cnt || c.lawsN, lg), RL.wpPage(M) + (M.focusKey ? '<script>(function(){var f=document.getElementById("focus");if(f)f.scrollIntoView()})()</script>' : ''));
  }
  if (kind === 'board') {   // law 参数在这里是页签名（board / capboard / offboard / agentboard）
    const tab = law;
    return page('board', seo.headTags(tab, c.base, c.cnt || c.lawsN, lg), tab === 'recboard' ? recBoardHtml(c) : tab === 'agentboard' ? agentBoardHtml(c) : boardPageHtml(c, tab, c.sp.get('dim') || ''));
  }
  if (kind === 'more') {
    const head = '<title>' + RL.LL('更多', 'More') + ' · AISecSight</title>\n<meta name="robots" content="noindex">';   // 只是手机版的入口清单，不收录
    return page('more', head, RL.morePage({ weekly: c.week ? { no: c.week.no, from: c.week.from, to: c.week.to } : null, github: c.github || '' }));
  }
  /* 以下各页的 <head>（标题、描述、canonical、结构化数据）与电脑版同一份：页签用 seo.headTags，单条用 seo.itemHead / weeklyHead */
  if (kind === 'qa') return page('qa', seo.headTags('qa', c.base, c.cnt || c.lawsN, 'zh'), qaListHtml(c));
  if (kind === 'qaa') {   // law 参数在这里是题目
    const h = seo.itemHead('qa', law, c.base, { sources: c.I.sources, index: c.I });
    return page('qaa', h.head, qaPageHtml(c, law));
  }
  if (kind === 'calendar') return page('calendar', seo.headTags('calendar', c.base, c.cnt || c.lawsN, lg), calendarHtml(c));
  if (kind === 'penalty') return page('penalty', seo.headTags('penalty', c.base, c.cnt || c.lawsN, lg), RL.H.lawSub('penalty') + '<div class="pe" id="pg">' + c.pg + '</div>');   // 英文处罚页（2027-01-01 EN0103），只有英文
  if (kind === 'analysis') return page('analysis', seo.headTags('analysis', c.base, c.cnt || c.lawsN, 'zh'), analysisHtml(c));   // 2026-12-24
  if (kind === 'attacks' || kind === 'mine') return page(kind, seo.headTags(kind, c.base, c.cnt || c.lawsN, lg), '<div class="' + (kind === 'mine' ? 'mn' : 'at') + '" id="pg">' + c.pg + '</div>');   // 2026-12-25
  if (kind === 'oversea') return page('oversea', seo.headTags('oversea', c.base, c.cnt || c.lawsN, 'zh'), H.lawSub('oversea') + '<div class="os" id="pg">' + c.pg + '</div>');   // 出海合规（2026-12-26 OC1226），只有中文
  if (kind === 'guide') return page('guide', seo.headTags('guide', c.base, c.cnt || c.lawsN, lg), guideHtml(c));   // 法规向导（2026-12-09）：head 同电脑版，canonical 一律 /guide
  if (kind === 'weekly') {   // law 参数 = { d, no, one }：one = 往期的独立网址 /weekly/<编号>
    const W = law, head = W.one ? seo.weeklyHead(W.d, c.base, W.no, id => lawNm(c, c.I.law.get(id) || {}), c.en) : { head: seo.headTags('weekly', c.base, c.cnt || c.lawsN, lg) };
    return page('weekly', W.one ? itemHead(head, 'AI Security Weekly Brief · Issue ' + W.no) : head.head, weeklyHtml(c, W));
  }
  if (kind === 'experts') return page('experts', seo.headTags('experts', c.base, c.cnt || c.lawsN, lg), expertsHtml(c), { tag: XP_CATS.includes(c.sp.get('tab')) ? c.sp.get('tab') : '' });
  if (kind === 'xp') return page('xp', seo.headTags('experts', c.base, c.cnt || c.lawsN, lg), expertHtml(c, law));   // 同电脑版：head 同 /experts（canonical 指向 /experts）
  if (kind === 'about') return page('about', seo.headTags('about', c.base, c.cnt || c.lawsN, lg), aboutHtml(c));
  if (kind === 'connect') return page('connect', seo.headTags('connect', c.base, c.cnt || c.lawsN, lg), connectHtml(c));   // 2026-12-04 起有手机版
  if (kind === 'wish') return page('wish', seo.headTags('wish', c.base, c.cnt || c.lawsN, lg), wishHtml(c));
  throw new Error('没有这种手机版页面：' + kind);
}

module.exports = { toEn, langCookie, langCk, govShown, cssFor, deskFile, DESK, _weeklyHtml: weeklyHtml, srcT, lawNm, i18nHtml, ZH_ONLY, connectBits, MODE, isPhone, isCrawler, want, cookieHeader, deskBack, file, fileUrl, FILES, cssSegs, pg, weekCards, lawsModel, lawModel, safetyModel, safetyMoreModel, safetyMore, incidentsModel, incidentModel, wpModel, boardText, vendorMark, boardDetailHtml, jsonCached, page: page0, render, EN_PATH, EN_KINDS, MEN_JS, IC_REG_EN, enLinks, lawE, incE, posterEn, itemEn, lapsed, sGroup, govShown,
  qaAll, qaHay, lawsHay, wpHay, aboutBits, xpData, xpTab, expertsMore, lawFnv, wishLogMore, arenaHtml };
