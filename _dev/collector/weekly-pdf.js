'use strict';
/**
 * 每周要点的 PDF：/weekly/<编号>.pdf，?lang=en 是英文版。
 * 内容就是这一期的 data/digest/<编号>.json：第 1 页四个数字 + 本周几件事（AI 摘要、来源），后面是法规重要进展、更多动态、五个榜单的前三名（带厂商图标），最后是本期网页的二维码。
 * 用服务器上的 WeasyPrint（Ubuntu 软件包 weasyprint，deploy/setup.sh 安装；中文用已有的思源黑体）把网页排成 PDF，不引 npm 依赖。
 * 第一次请求时生成，按内容哈希存在 state/pdf/；这一期改过（更正、补摘要）时哈希变、自动重做，旧的删掉。
 * 没装 WeasyPrint 时 ready() 为假：页面不显示「下载 PDF」，网址返回 404。
 * 排版只用 WeasyPrint 61（Ubuntu 24.04 自带的版本）支持稳定的写法：表格与普通块，不用 flex / grid。
 */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { execFile } = require('child_process');
const QR = require('./qr'), WAI = require('./weekly-ai'), AIB = require('./ai-brief'), M = require('./mobile');
const ROOT = path.join(__dirname, '..', '..');
const DIR = process.env.WEEKLY_PDF_DIR || path.join(ROOT, 'state', 'pdf');
const TONE = { vuln: '#b42318', model: '#1d4ed8', agent: '#7c3aed', gov: '#15803d' };   // 同 mobile.js WK_TONE
const MORE_N = 6, LAW_N = 6;
const PDF_V = 1;   // 生成参数的版本：只改 WeasyPrint 的参数、没改网页内容时加 1，旧的才会重做

/** WeasyPrint 的程序：环境变量 WEASYPRINT（测试用；off = 当作没装），否则在 PATH 里找 */
let BIN;
function bin() {
  if (BIN !== undefined) return BIN;
  const e = process.env.WEASYPRINT;
  if (e) return (BIN = /^(0|off|no)$/i.test(e) || !fs.existsSync(e) ? '' : e);
  BIN = '';
  for (const d of ['/usr/bin', '/usr/local/bin'].concat(String(process.env.PATH || '').split(path.delimiter))) {
    const f = d && path.join(d, 'weasyprint' + (process.platform === 'win32' ? '.exe' : ''));
    if (f && fs.existsSync(f)) { BIN = f; break; }
  }
  return BIN;
}
const ready = () => !!bin();

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const web = u => /^https?:\/\//i.test(u || '') ? u : '';
const lk = (u, html) => web(u) ? '<a href="' + esc(u) + '">' + html + '</a>' : html;
const ED = require('./endate');
const mdZ = x => String(x || '').slice(5).replace('-', '.');
const bjDay = t => { const n = new Date(t).getTime(); return isNaN(n) ? '' : new Date(n + 288e5).toISOString().slice(0, 10); };
/* 中文字体里弯引号占一个字宽，英文版换成直引号（同 ogcard.plainQ） */
const plainQ = s => String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '&quot;');

const CSS = `
@page{size:A4;margin:13mm 0 17mm;@bottom-left{content:string(foot);width:88%;text-align:left;padding-left:15mm;font:7.6pt "Noto Sans CJK SC","Microsoft YaHei",sans-serif;color:#5f6e66}@bottom-right{content:counter(page) " / " counter(pages);width:12%;text-align:right;padding-right:15mm;font:7.6pt "Noto Sans CJK SC","Microsoft YaHei",sans-serif;color:#5f6e66}}
@page:first{margin-top:0}
*{box-sizing:border-box;margin:0;padding:0}
html{font-family:"Noto Sans CJK SC","Microsoft YaHei",sans-serif}
body{color:#14201a;font-size:9.4pt;line-height:1.58}
a{color:inherit;text-decoration:none}
.foot{string-set:foot content();height:0;overflow:hidden;font-size:1pt;line-height:0;color:#0b1a24}
.in{padding:0 15mm}
.hd{background:#0b1a24;color:#fff;padding:8mm 15mm 5.5mm;border-bottom:1.2mm solid #2a9d5c}
.t{display:table;width:100%;table-layout:fixed}.t>div{display:table-cell;vertical-align:top}
.br{font-size:10.5pt;font-weight:700}.br>div{vertical-align:middle}.br img{width:7mm;height:7mm;vertical-align:middle;margin-right:2.5mm}.br .no{text-align:right;font-weight:400;font-size:9pt;color:#b7c9c0}
h1{font-size:22pt;line-height:1.25;margin-top:4mm}
.sub{color:#b7c9c0;margin-top:1mm;font-size:10.5pt}
.nums{margin-top:4mm;font-size:8.4pt;color:#b7c9c0;line-height:1.45}.nums b{display:block;font-size:19pt;line-height:1.2;color:#fff}.nums>div{padding-right:4mm}
h2{font-size:13pt;line-height:1.4;margin:5.5mm 0 2.4mm;break-after:avoid}h2 small{font-weight:400;font-size:8.2pt;color:#5f6e66;margin-left:2mm}
.it{border-left:1mm solid;padding-left:4mm;margin-bottom:3.8mm;break-inside:avoid}
.k{font-size:8.2pt;color:#5f6e66;line-height:1.5}.k b{font-size:11pt;margin-right:2mm}.k span{display:inline-block;color:#fff;border-radius:1mm;padding:.5mm 1.7mm;margin-right:2mm;font-size:7.6pt;line-height:1.2}
.it h3{font-size:11.2pt;line-height:1.42;margin:.4mm 0 .7mm}.it p{color:#33423a}
.s{font-size:8pt;color:#5f6e66;margin-top:.6mm}.s a{color:#1d5fa8}
table{width:100%;border-collapse:collapse;table-layout:fixed}tr{break-inside:avoid}
td{border-top:.25mm solid #dfe8e2;padding:1.6mm 0;vertical-align:top;font-size:8.9pt;line-height:1.48}
.ln{width:60mm;padding-right:2mm;font-weight:700;color:#166534}.ln+td{padding-left:4mm;padding-right:3mm}.dt{width:14mm;text-align:right;color:#5f6e66}
.two>div:first-child{padding-right:4.5mm}.two>div:last-child{padding-left:4.5mm}
ul{list-style:none}.two li{border-top:.25mm solid #dfe8e2;padding:1.6mm 0;font-size:8.9pt;line-height:1.48;break-inside:avoid}.two small{display:block;color:#5f6e66;font-size:7.8pt}
.bds{break-inside:avoid}.nt{font-size:8.2pt;color:#5f6e66;margin-top:1.6mm}
.rec{background:#e6f3ea;border-radius:2mm;padding:3mm 3.4mm;margin-bottom:3mm}.rec .t>div{vertical-align:middle}.rec .t>div:first-child{width:27%}.rec h4{font-size:9.6pt;line-height:1.4;color:#166534}.rec h4+small{font-size:7.4pt;color:#5f6e66}.rec p{font-size:9.6pt;font-weight:700;white-space:nowrap}
.bd{padding-right:3mm}.bd:last-child{padding-right:0}.bd>div{background:#f2f7f4;border-radius:2mm;padding:2.6mm 2.8mm;height:26.5mm;overflow:hidden}.bd h4{font-size:8.5pt;line-height:1.4;margin-bottom:.8mm}.bd p{font-size:7.9pt;line-height:1.75;white-space:nowrap}.bds i{font-style:normal;color:#5f6e66;margin-right:1.4mm;font-weight:400}
.lg{display:inline-block;width:4.6mm;height:4.6mm;border-radius:1.2mm;background:#fff;text-align:center;vertical-align:middle;margin-right:1.4mm;color:#fff;font-size:6.6pt;font-weight:700;line-height:4.6mm}.lg img{width:3.4mm;height:3.4mm;margin-top:.6mm;display:block;margin-left:.6mm}
.qr{break-inside:avoid;margin-top:5mm;border-top:.25mm solid #dfe8e2;padding-top:3.5mm}.qr .t>div{vertical-align:middle}.qr .t>div:first-child{width:28mm}.qr img{width:24mm;height:24mm;display:block}.qr b{font-size:10.5pt}.qr p{color:#5f6e66;font-size:8.4pt}.qr a{color:#1d5fa8}
.en{font-size:8.6pt;line-height:1.5}.en h1{font-size:21pt}.en .it{margin-bottom:2.6mm}.en .it h3{font-size:10.2pt}.en h2{margin:4.6mm 0 2mm}.en td,.en .two li{font-size:8.1pt;padding-top:1.3mm;padding-bottom:1.3mm}.en .two small{font-size:7.2pt}.en .bd>div{height:28.5mm}.en .bd h4{font-size:7.8pt}.en .qr{margin-top:3mm;padding-top:2.5mm}`;   // 英文字多，字号小一档

/**
 * 这一期的网页（排版用）。d = data/digest/<编号>.json（隐藏页签的榜单已去掉）；
 * o = { no 期号, en 英文版, base 站点根地址, law: Map(编号 → 法规), bt 榜单英文名词典（mobile.boardText） }
 */
function html(d, o) {
  const en = !!o.en, md = x => en ? ED.enMD(String(x || '')) : mdZ(x), X = (z, e) => en ? e : z, law = o.law || new Map(), st = d.stats || {}, page = o.base + '/weekly/' + d.id + (en ? '?lang=en' : '');
  const ttl = i => (en && i.en && i.en.title) || i.titleZh || i.title || '';
  const src = (s, u) => en ? M.srcT(s, u) : String(s || '');
  const lawNm = id => law.has(id) ? M.lawNm({ en }, law.get(id)) : id;
  const pt = i => {   // 看点：没有 AI 摘要时用；规则 5 起的期套话、半句不显示（同 mobile.js lpt）
    const z = i.point || (/[\u4e00-\u9fff]/.test(i.summaryZh || '') ? String(i.summaryZh) : '').replace(/\s+/g, ' ').split(/[。！？]/)[0].slice(0, 90), p = en ? (i.en && i.en.point) || '' : z;
    return !p || p === ttl(i) || ((d.leadRule || 0) >= 5 && !WAI.pointOk(z, i.titleZh || i.title)) ? '' : p;
  };
  const rank = k => k === 'incident' ? 0 : k === 'safety' ? 1 : 2;
  const lead = (d.lead || [['gov', (d.news || [])[0]], ['safety', (d.safety || [])[0]], ['gov', (d.news || [])[1]]].filter(x => x[1]).map(([kind, it]) => Object.assign({ kind }, it))).slice().sort((a, b) => rank(a.kind) - rank(b.kind));
  const tone = i => { if (i.kind === 'incident') return 'vuln'; if (i.kind === 'gov') return 'gov'; const g = M.sGroup(i.type); return g === '智能体安全' ? 'agent' : g === '漏洞与事件' ? 'vuln' : 'model'; };
  const kind = i => i.kind === 'incident' ? (i.label === '漏洞' ? X('漏洞', 'Vulnerability') : X('事件', 'Incident')) : i.kind === 'gov' ? X('治理', 'Governance') : i.label === '研究' ? X('研究', 'Research') : X('安全', 'Security');
  const sev = i => i.kind === 'gov' || i.label === '研究' ? '' : i.sev === 'h' ? X('高危', 'High severity') : i.sev === 'm' ? X('中危', 'Medium severity') : '';
  const enSrc = r => { const n = M.srcT(r.source, r.url); return n !== r.source ? n : ''; };
  const href = i => (i.link && web(i.link.url)) || i.url;
  let ai = false;
  const items = lead.map((i, k) => {
    const b = WAI.aiOf(d, i), c = TONE[tone(i)], tx = b ? WAI.textOf(b, en ? 'en' : 'zh', en ? enSrc : undefined) : pt(i); if (b) ai = true;
    const refs = b ? b.refs.map(r => lk(r.u, esc(src(r.s, r.u)))) : i.source ? [lk(href(i), esc(src(i.source, i.url)))] : [], n = b ? b.n : (i.alsoCount || 0) + 1;
    return '<div class="it" style="border-color:' + c + '"><div class="k"><b style="color:' + c + '">' + (k + 1) + '</b><span style="background:' + c + '">' + kind(i) + '</span>' + [md(bjDay(i.date)), sev(i)].filter(Boolean).join(' · ') + '</div>' +
      '<h3>' + lk(href(i), esc(ttl(i))) + '</h3>' + (tx ? '<p>' + esc(tx) + '</p>' : '') +
      (refs.length ? '<div class="s">' + X('来源：', 'Sources: ') + refs.join(X('、', ', ')) + (n > refs.length ? X('　共 ' + n + ' 篇报道', ' · ' + n + ' reports in total') : '') + '</div>' : '') + '</div>';
  }).join('');
  /* 后面各栏不重复前面出现过的条目（按网址和标题） */
  const used = new Set(), mark = i => { used.add(i.url); used.add(ttl(i)); }, seen = i => used.has(i.url) || used.has(ttl(i));
  lead.forEach(mark);
  const revAll = (d.review || []).filter(r => (r.items || []).length), laws = revAll.slice(0, LAW_N).map(r => { const i = r.items[0]; mark(i);
    return '<tr><td class="ln">' + lk(o.base + '/law/' + r.id + (en ? '?lang=en' : ''), esc(lawNm(r.id))) + '</td><td>' + lk(i.url, esc(ttl(i))) + '</td><td class="dt">' + md(bjDay(i.date)) + '</td></tr>'; }).join('');
  const list = arr => (arr || []).filter(i => !seen(i)).slice(0, en ? 3 : MORE_N).map(i => '<li>' + lk(i.url, esc(ttl(i))) + '<small>' + esc([md(bjDay(i.date)), src(i.source, i.url) + (i.alsoCount ? X(' 等 ' + (i.alsoCount + 1) + ' 家', ' + ' + i.alsoCount + ' more') : '')].filter(Boolean).join(' · ')) + '</small></li>').join('');
  const sa = list(d.safety), nw = list(d.news), none = '<p class="nt">' + X('本周没有更多条目。', 'Nothing more this week.') + '</p>';
  /* 榜单：推荐榜单独一行放最前，其余四个一排；厂商图标与网页同一套（没有图标的用首字母，智能体榜取括号里的机构，同首页） */
  const bd = (d.boards || []).filter(b => (b.top3 || []).length), bn = b => esc(en && o.bt && b.tab && o.bt.en['page.' + b.tab] || b.name), rec = bd.find(b => b.tab === 'recboard');
  const logoTag = e => { const bt = o.bt, v = bt && bt.wkVendor ? bt.wkVendor(e) : e.vendor || (/（([^（）]*)）$/.exec(e.name) || [])[1] || e.name; if (!bt) return ''; const k = bt.logoOf[v], lg = k && bt.logos[k];
    return lg ? '<span class="lg"' + (bt.logoDark.has(k) ? ' style="background:#14201a"' : '') + '><img src="data:image/svg+xml;base64,' + lg.buf.toString('base64') + '" alt=""></span>' : '<span class="lg" style="background:' + esc(bt.colors[v] || '#64748b') + '">' + esc(M.vendorMark(bt, v).t) + '</span>'; };
  const one = e => '<p><i>' + e.rank + '</i>' + logoTag(e) + esc(e.name.replace(/（[^（）]*）$/, '')) + '</p>';
  const recRow = rec ? '<div class="rec"><div class="t"><div><h4>' + bn(rec) + '</h4><small>' + X('安全 60% + 防御 40%', '60% safety + 40% defense') + '</small></div>' + rec.top3.slice(0, 3).map(e => '<div>' + one(e) + '</div>').join('') + '</div></div>' : '';
  const rest = bd.filter(b => b !== rec).slice(0, 4).map(b => '<div class="bd"><div><h4>' + bn(b) + '</h4>' + b.top3.slice(0, 3).map(one).join('') + '</div></div>').join(''), boards = recRow + (rest ? '<div class="t">' + rest + '</div>' : '');
  const qs = QR.svg(page), qrBox = qs ? '<div class="qr"><div class="t"><div><img src="data:image/svg+xml;base64,' + Buffer.from(qs).toString('base64') + '" alt=""></div><div><b>' + X('扫码看本期网页版', 'Scan for the web version of this issue') + '</b><p>' + X('更多条目、名次变化和往期都在网页上，免费，不用注册。', 'More items, rank changes and past issues. Free, no sign-up.') + '</p><p>' + lk(page, esc(page.replace(/^https?:\/\//, '').split('?')[0])) + '</p></div></div></div>' : '';
  const num = (n, t) => '<div><b>' + (n == null ? '—' : n) + '</b>' + t + '</div>';
  const name = X('AI 安全每周要点', 'AI Security Weekly Brief'), noT = o.no ? X('第 ' + o.no + ' 期', 'Issue ' + o.no) : '', span = X(String(d.from).replace(/-/g, '.') + ' – ' + mdZ(d.to), ED.enRg(d.from, d.to));
  const logo = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(ROOT, 'favicon.svg')).toString('base64');
  const out = '<!doctype html><html lang="' + X('zh-CN', 'en') + '"><head><meta charset="utf-8"><title>' + esc([name, noT, span].filter(Boolean).join(' ') + ' · AISecSight') + '</title><meta name="author" content="AISecSight">' +
    (ai ? '<meta name="AIGC" content="' + esc(JSON.stringify(AIB.aigc(page, d.generated).AIGC)) + '">' : '') +   // GB 45438 附录 E 的隐式标识，写进 PDF 的文档信息（--custom-metadata）
    '<style>' + CSS + '</style></head><body' + X('', ' class="en"') + '><div class="hd"><div class="foot">' + X('标题和来源可点开原文 · 内容仅供参考，不构成法律意见 · ', 'Links are clickable · Chinese-language items are machine-translated · Not legal advice · ') + esc(page.replace(/^https?:\/\//, '').split('?')[0]) + '</div>' +
    '<div class="t br"><div><img src="' + logo + '" alt="">AISecSight</div><div class="no">' + noT + '</div></div><h1>' + name + '</h1><div class="sub">' + span + '</div>' +
    '<div class="t nums">' + num(st.safety, X('条 AI 安全动态', 'AI security items')) + num(st.news, X('条 AI 治理动态', 'AI governance items')) + num(st.laws, X('部法规有新报道', 'laws in the news')) + num(st.review, X('部法规有重要进展', 'major law updates')) + '</div></div>' +
    '<div class="in"><h2>' + X('本周 ' + lead.length + ' 件事', lead.length + ' thing' + (lead.length === 1 ? '' : 's') + ' this week') + (ai ? '<small>' + X('摘要由 AI 根据报道生成，事实以原报道为准', 'Summaries are AI-generated from the reports; the original reports prevail') + '</small>' : '') + '</h2>' +
    (items || '<p class="nt">' + X('本周暂无重大事件。', 'No major events this week.') + '</p>') +
    (laws ? '<h2>' + X('法规重要进展', 'Major law developments') + '<small>' + X('以官方原文为准', 'The official text prevails') + '</small></h2><table>' + laws + '</table>' + (revAll.length > LAW_N ? '<p class="nt">' + X('另有 ' + (revAll.length - LAW_N) + ' 部，见网页版。', (revAll.length - LAW_N) + ' more on the web page.') + '</p>' : '') : '') +
    (sa || nw ? '<div class="t two"><div><h2>' + X('更多安全动态', 'More security news') + '</h2>' + (sa ? '<ul>' + sa + '</ul>' : none) + '</div><div><h2>' + X('更多治理动态', 'More governance news') + '</h2>' + (nw ? '<ul>' + nw + '</ul>' : none) + '</div></div>' : '') +
    (boards ? '<div class="bds"><h2>' + X('榜单前三', 'Leaderboard top 3') + '</h2>' + boards + '</div>' : '') + qrBox +
    '</div></body></html>';
  return en ? plainQ(out) : out;
}
/* WeasyPrint 把自定义的文档信息字段名改成小写；GB 45438 附录 E 的字段名是大写 AIGC，等长改回来（不影响 PDF 里的偏移）。
   生成时指定 PDF 1.4：1.5 起文档信息放在压缩的对象流里，改不到，也读不出 */
const fixKey = buf => { const i = buf.indexOf('/aigc ('); if (i >= 0) buf.write('/AIGC', i, 'latin1'); return buf; };
const hashOf = s => crypto.createHash('sha1').update(PDF_V + '|' + s).digest('hex').slice(0, 10);

let RUN = '';
const runDir = () => { if (!RUN || !fs.existsSync(RUN)) RUN = fs.mkdtempSync(path.join(os.tmpdir(), 'aisecsight-pdf-')); return RUN; };
let CHAIN = Promise.resolve();   // 一次只做一份
const FAILED = new Map(), FAIL_MS = 10 * 60e3;   // 做不出的：10 分钟内不再试
/** 这一期的 PDF 文件路径；没装 WeasyPrint 或做不出返回 null */
function render(d, o) {
  if (!ready()) return Promise.resolve(null);
  const h = html(d, o), key = d.id + (o.en ? '-en' : ''), name = key + '-' + hashOf(h) + '.pdf', file = path.join(DIR, name);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (Date.now() - (FAILED.get(name) || 0) < FAIL_MS) return Promise.resolve(null);
  const job = CHAIN.then(async () => {
    if (fs.existsSync(file)) return file;
    if (Date.now() - (FAILED.get(name) || 0) < FAIL_MS) return null;
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = path.join(runDir(), process.pid + '-' + crypto.randomBytes(4).toString('hex')), part = file + '.part';
    fs.writeFileSync(tmp + '.html', h);
    const r = await new Promise(ok => execFile(bin(), ['-q', '-e', 'utf-8', '--custom-metadata', '--pdf-version', '1.4', tmp + '.html', tmp + '.pdf'], { cwd: runDir(), timeout: 90000, windowsHide: true, maxBuffer: 1 << 20 }, (err, so, se) => ok({ err, se: String(se || '') })));
    let good = false;
    try {
      const buf = r.err ? Buffer.alloc(0) : fs.readFileSync(tmp + '.pdf'); good = buf.subarray(0, 5).toString() === '%PDF-';
      if (good) { fixKey(buf); fs.writeFileSync(part, buf); fs.renameSync(part, file); }
    } catch (e) { good = false; r.err = r.err || e; }
    for (const x of ['.html', '.pdf']) try { fs.unlinkSync(tmp + x); } catch (e) { /* 没有 */ }
    if (!good) { FAILED.set(name, Date.now()); console.error('[pdf] 每周要点 ' + key + ' 做不出 PDF：' + (r.se.trim().split('\n').pop() || (r.err && r.err.message) || '未知').slice(0, 200)); return null; }
    const mine = new RegExp('^' + key + '-[0-9a-f]{10}\\.pdf$');   // 同一期同一语言的旧版删掉
    for (const n of fs.readdirSync(DIR)) if (mine.test(n) && n !== name) try { fs.unlinkSync(path.join(DIR, n)); } catch (e) { /* 已删 */ }
    return file;
  });
  CHAIN = job.catch(() => null);
  return job.catch(e => { console.error('[pdf] ' + e.message); return null; });
}
/** 下载时的文件名：ASCII 一份，中文版另给中文名（RFC 5987） */
function disposition(d, o) {
  const a = 'AISecSight-weekly-' + (o.no ? o.no + '-' : '') + d.id + (o.en ? '-en' : '') + '.pdf';
  return 'attachment; filename="' + a + '"' + (o.en ? '' : "; filename*=UTF-8''" + encodeURIComponent('AI安全每周要点' + (o.no ? '_第' + o.no + '期' : '') + '_' + d.id + '.pdf'));
}
module.exports = { ready, html, fixKey, render, disposition, hashOf, DIR };
