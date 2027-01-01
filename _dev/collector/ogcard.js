/**
 * 单条内容的分享卡片（og:image，1200×630 PNG）：/og/law/<id>.png、/og/qa/<编号>.png、/og/incidents/<编号>.png。
 *
 * 显示的是这一条自己的标题，而不是全站同一张图。我们照这个思路，样式沿用全站分享图 og.png（绿色渐变、天平 logo），
 * 卡片上只有文字，不放新闻图片（站规：og:image 不放新闻图）。
 *
 * 用服务器上已有的 Python Pillow 画（与新闻缩略图同一工具，不引 npm 依赖）；中文字体用系统里的（deploy/setup.sh 装 fonts-noto-cjk，
 * 本机 Windows 用微软雅黑）。第一次请求时画，按内容哈希缓存在 state/og/<类别>-<编号>-<哈希>.png，内容改了换一张、旧的删掉；
 * 画不出（没有 Pillow 或中文字体）时返回 null，server.js 改给全站的 og.png。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = process.env.OG_CARD_DIR || path.join(ROOT, 'state', 'og');
const BASE_PNG = path.join(ROOT, 'og.png');   // 取左上角的 logo
const TEMPLATE_V = 1;                          // 改了卡片样式就加一，所有卡片重画（网址上的 ?v= 跟着变，平台不会用旧缓存）
const IC_CAT = { attack: 'AI 用于攻击', vuln: '模型与应用漏洞', leak: '数据泄露', fake: '深度伪造与诈骗', agent: '智能体失控', supply: '供应链与基础设施' };
const strip = h => String(h || '').replace(/<\/?(b|i|a|em|strong|span|code|sup|sub|u|mark|small)\b[^>]*>/gi, '').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const cut = (s, n) => { const a = [...s]; return a.length > n ? a.slice(0, n - 1).join('') + '…' : s; };
const qaSlug = id => String(id).replace(/^q-/, '');

/** 卡片上的文字：kicker（类别一行）、title、sub（摘要）、path（网址）、tag（右下角小标签） */
function cardData(kind, it) {
  if (kind === 'law') {
    return { kicker: ['AI 安全法规与标准', it.region, it.kind].filter(Boolean).join(' · '), title: strip(it.name),
      sub: cut(strip((it.points || [])[0] || it.desc), 90), path: '/law/' + it.id, tag: cut(strip(it.status), 24) };   // 状态里已写生效 / 发布时间
  }
  if (kind === 'qa') {
    /* 答案开头是小标题（<h5>核心区别</h5>），去掉再取摘要；法规名只取到书名号为止（「欧盟《人工智能法》Reg. (EU) 2024/1689」→「欧盟《人工智能法》」） */
    const a = String(it.a || '').replace(/^\s*<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/i, ''), ln = strip(it.lawName), lm = ln.match(/^[^《]{0,12}《[^》]{1,24}》/);
    return { kicker: ['AI 安全合规问答', it.country, it.cat].filter(Boolean).join(' · '), title: strip(it.q),
      sub: cut(strip(a), 90), path: '/qa/' + qaSlug(it.id), tag: lm ? lm[0] : cut(ln, 22) };
  }
  return { kicker: ['AI 安全大事记', it.d, IC_CAT[it.cat]].filter(Boolean).join(' · '), title: strip(it.t),
    sub: cut(strip(it.s), 90), path: '/incidents/' + it._id, tag: it.reg || '' };
}
/* 英文分享卡片（2027-01-01 EN0101）：E 同英文长图（人工英译，见 mobile.itemEn） */
function cardEn(kind, it, E) {
  const e = E.e, c = kind === 'law'
    ? { kicker: ['AI security law', E.region, E.kind].filter(Boolean).join(' · '), title: strip(E.name), sub: cutW((p => p.length >= 60 ? p : strip(e.desc) || p)(strip((e.points || [])[0] || '')), 170), path: '/law/' + it.id, tag: cutW(strip(e.status), 44) }
    : { kicker: ['AI security incident', require('./seo').dayEn(it.d), IC_CAT_EN[it.cat]].filter(Boolean).join(' · '), title: strip(e.t), sub: cutW(strip(e.s), 170), path: '/incidents/' + it._id, tag: E.region || '' };
  return plainQ(Object.assign({ en: true }, c));
}
/* 缓存键里带画图脚本的指纹（scriptV）：改了版式不用记得加版本号，部署后自动重画（网址上的 ?v= 也跟着变） */
const scriptV = src => crypto.createHash('sha1').update(src).digest('hex').slice(0, 8);
const cardOf = (kind, it, E) => E && kind !== 'qa' ? cardEn(kind, it, E) : cardData(kind, it);
const cardHash = (kind, it, E) => crypto.createHash('sha1').update(JSON.stringify([TEMPLATE_V, scriptV(PY), kind, cardOf(kind, it, E)])).digest('hex').slice(0, 10);
/** 页面 <head> 里写的分享图地址 */
const cardUrl = (base, kind, it, E) => base + '/og/' + kind + '/' + (kind === 'qa' ? qaSlug(it.id) : kind === 'law' ? it.id : it._id) + '.png?' + (E ? 'lang=en&v=' : 'v=') + cardHash(kind, it, E);

/* ---------- 画图（Python Pillow 子进程；在空的临时目录里运行，避免当前目录被加进模块搜索路径） ---------- */
/* 两种图共用：读参数、找中文字体、按词断行（wrap 用调用处的全局 d） */
const PY_COMMON = String.raw`
import sys, json, re
from PIL import Image, ImageDraw, ImageFont
spec = json.load(open(sys.argv[1], encoding='utf-8')); out = sys.argv[2]; base = sys.argv[3]
CANDS = [
  ('/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'),
  ('/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc', '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc'),
  ('/usr/share/fonts/truetype/wqy/wqy-microhei.ttc', '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc'),
  ('C:/Windows/Fonts/msyhbd.ttc', 'C:/Windows/Fonts/msyh.ttc'),
]
def face(path, size):
    # Noto CJK 的 .ttc 里有日、韩、简、繁几种，挑简体中文（名字带 SC）
    for i in range(10):
        try:
            f = ImageFont.truetype(path, size, index=i)
        except Exception:
            break
        if 'SC' in ' '.join(f.getname()) or i == 0 and 'Noto' not in path:
            return f
    return ImageFont.truetype(path, size)
import os
pair = next((c for c in CANDS if os.path.exists(c[0]) and os.path.exists(c[1])), None)
if not pair:
    print('nofont'); sys.exit(3)
B = lambda s: face(pair[0], s); R = lambda s: face(pair[1], s)
def wrap(text, font, width, maxlines):
    toks = re.findall(r'[("]*[A-Za-z0-9][A-Za-z0-9.,:;!?%&+\-_/()"\'’]*|\s+|.', text)
    lines, cur = [], ''
    for t in toks:
        if d.textlength(cur + t, font=font) <= width or (t in '）)」》，。、；：！？' and cur.strip()):   # 收尾标点不放到行首（宁可超出半个字）
            cur += t; continue
        if cur.strip(): lines.append(cur.rstrip())
        cur = t.lstrip()
        while d.textlength(cur, font=font) > width:          # 很长的英文词：硬断
            k = len(cur)
            while k > 1 and d.textlength(cur[:k], font=font) > width: k -= 1
            lines.append(cur[:k]); cur = cur[k:]
    if cur.strip(): lines.append(cur.rstrip())
    if len(lines) > maxlines:
        last = lines[maxlines - 1]
        while last and d.textlength(last + '…', font=font) > width: last = last[:-1]
        if spec.get('en') and len(last) < len(lines[maxlines - 1]) and ' ' in last: last = last[:last.rindex(' ')]   # 英文不从词中间断
        lines = lines[:maxlines - 1] + [last.rstrip() + '…']
    return lines
`;
const PY = PY_COMMON + String.raw`
W, H = 1200, 630
# 背景：与 og.png 一样的绿色斜向渐变，加两个淡淡的圆
g = Image.new('RGB', (120, 63)); px = g.load()                 # 先画小图再放大，比逐像素快
c0, c1 = (0x1f, 0x8a, 0x4c), (0x10, 0x52, 0x2d)
for y in range(63):
    for x in range(120):
        t = x / 120 * 0.45 + y / 63 * 0.55
        px[x, y] = tuple(int(c0[k] + (c1[k] - c0[k]) * t) for k in range(3))
img = g.resize((W, H), Image.BILINEAR)
d = ImageDraw.Draw(img, 'RGBA')                                 # RGBA 模式：半透明的圆与小标签与底色混合
d.ellipse((780, -170, 1300, 350), fill=(255, 255, 255, 16)); d.ellipse((660, 430, 1100, 870), fill=(255, 255, 255, 12))
# logo：og.png 左上角的天平方块，缩到 64px
try:
    logo = Image.open(base).convert('RGBA').crop((80, 80, 180, 180)).resize((64, 64), Image.LANCZOS)
    m = Image.new('L', (64, 64), 0); ImageDraw.Draw(m).rounded_rectangle((0, 0, 63, 63), 13, fill=255)
    img.paste(logo, (80, 62), m)
except Exception:
    pass
WHITE = (255, 255, 255); SOFT = (226, 242, 232); DIM = (196, 226, 208)
d.text((160, 58), 'AISecSight', font=B(36), fill=WHITE)
d.text((161, 100), 'AI Security Insight' if spec.get('en') else 'AI 安全洞察', font=R(22), fill=SOFT)
X, TW = 80, W - 160
# 类别：半透明小圆角条
kf = R(24); kw = d.textlength(spec['kicker'], font=kf)
d.rounded_rectangle((X, 164, X + kw + 32, 204), 20, fill=(255, 255, 255, 40)); d.text((X + 16, 169), spec['kicker'], font=kf, fill=WHITE)
# 标题：先试 56 号最多 2 行，放不下改 48 号最多 3 行
tf, tl = B(56), None
tl = wrap(spec['title'], tf, TW, 9)
if len(tl) > 2:
    tf = B(48); tl = wrap(spec['title'], tf, TW, 3)
lh = int(tf.size * 1.32); y = 226
for ln in tl:
    d.text((X, y), ln, font=tf, fill=WHITE); y += lh
# 摘要：最多 2 行（标题 3 行时 1 行）
sf = R(27); y += 14
for ln in wrap(spec.get('sub') or '', sf, TW, 1 if len(tl) >= 3 else 2):
    d.text((X, y), ln, font=sf, fill=DIM); y += 40
# 底部：网址与小标签
d.text((X, 556), spec.get('host', '') + spec['path'], font=B(26), fill=WHITE)
if spec.get('tag'):
    gf = R(24); gw = d.textlength(spec['tag'], font=gf)
    d.rounded_rectangle((W - 80 - gw - 32, 548, W - 80, 590), 21, fill=(255, 255, 255, 36)); d.text((W - 80 - gw - 16, 554), spec['tag'], font=gf, fill=WHITE)
img.save(out, 'PNG', optimize=True)
print('ok')
`;
let RUN_DIR = '';
const runDir = () => { if (!RUN_DIR || !fs.existsSync(RUN_DIR)) RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aisecsight-og-')); return RUN_DIR; };
const run = (cmd, args, ms) => new Promise(resolve => execFile(cmd, args, { cwd: runDir(), timeout: ms || 30000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => resolve({ err, out: String(stdout || ''), errOut: String(stderr || '') })));
let PYCMD;   // undefined 未检测；null 没有 Pillow
async function python() {
  if (PYCMD !== undefined) return PYCMD;
  PYCMD = null;
  for (const cmd of ['python3', 'python']) {
    const r = await run(cmd, ['-E', '-c', 'import PIL; print(PIL.__version__)'], 10000);
    if (!r.err && /^\d/.test(r.out.trim())) { PYCMD = cmd; break; }
  }
  return PYCMD;
}

/** 某一条的卡片文件名：类别-编号-10 位哈希.png（整体匹配，见 render 里删旧卡片） */
const ownRe = (kind, id) => new RegExp('^' + String(kind + '-' + id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-[0-9a-f]{10}\\.png$');
let CHAIN = Promise.resolve();                 // 一次只画一张（爬虫一下子抓很多条时不会同时起很多个 Python）
const FAILED = new Map();                      // 画不出的：10 分钟内不再试
const FAIL_MS = 10 * 60e3;
/**
 * 画一张图并缓存：state/og/<prefix>-<编号>-<哈希>.png；已有就直接用，画不出返回 null。同一条的旧图（内容改过）画好新的后删掉
 * @param prefix 文件名前缀（分享卡片 law / qa / incidents，长图 poster-law 等）；script Python 脚本；spec 交给脚本的文字
 */
function draw(prefix, id, hash, script, spec, label) {
  const file = path.join(DIR, prefix + '-' + id + '-' + hash + '.png');
  if (fs.existsSync(file)) return Promise.resolve(file);
  const f = FAILED.get(file);
  if (f && Date.now() - f < FAIL_MS) return Promise.resolve(null);
  const job = CHAIN.then(async () => {
    if (fs.existsSync(file)) return file;
    const py = await python();
    if (!py) { FAILED.set(file, Date.now()); return null; }
    fs.mkdirSync(DIR, { recursive: true });
    const sp = path.join(runDir(), 'card-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.json'), part = file + '.part';
    fs.writeFileSync(sp, JSON.stringify(spec));
    const r = await run(py, ['-E', '-c', script, sp, part, BASE_PNG], 30000);
    try { fs.unlinkSync(sp); } catch (e) { /* 已删 */ }
    if (r.err || !/ok/.test(r.out) || !fs.existsSync(part)) {
      try { fs.unlinkSync(part); } catch (e) { /* 没生成 */ }
      FAILED.set(file, Date.now());
      console.error('[og] ' + label + '画不出（' + prefix + '/' + id + '）：' + (/nofont/.test(r.out) ? '服务器上没有中文字体' : (r.errOut.trim().split('\n').pop() || (r.err && r.err.message) || '未知').slice(0, 160)));
      return null;
    }
    if (/noqr/.test(r.out)) console.error('[og] 服务器上没有 python3-qrcode，长图里的二维码位置画了占位框（' + prefix + '/' + id + '）');
    fs.renameSync(part, file);
    /* 按「前缀-编号-10 位哈希.png」整体匹配删旧图，不能只比前缀——大事记编号 2026-07 是 2026-07-16 的前缀 */
    const mine = ownRe(prefix, id);
    for (const n of fs.readdirSync(DIR)) if (mine.test(n) && n !== path.basename(file)) { try { fs.unlinkSync(path.join(DIR, n)); } catch (e) { /* 已删 */ } }
    return file;
  });
  CHAIN = job.catch(() => null);
  return job.catch(() => null);
}
const idOf = (kind, it) => cardData(kind, it).path.split('/').pop();
/**
 * 这一条的分享卡片文件路径；画不出返回 null（调用方改给 og.png）
 * @param kind 'law' | 'qa' | 'incidents'；it 该条数据（server.js items() 里的）
 */
const render = (kind, it, E) => draw(kind + (E && kind !== 'qa' ? '-en' : ''), idOf(kind, it), cardHash(kind, it, E), PY, cardOf(kind, it, E), '分享卡片');

/* ---------- 转发微信用的长图（1080×1440，带二维码）：/poster/<类别>/<编号>.png ----------
   参照 AIHOT 的海报（标题、摘要、来源、二维码），
   页面单条内容旁边「分享图」打开这张图：手机长按保存或发给朋友，电脑下载。二维码用服务器的 python3-qrcode（setup.sh 安装）；
   没有时画占位框（网址仍写在旁边）。 */
const POSTER_V = 1;
/* 法规长图：和法规详情页上半部分一致——法域、类型、状态、生效/发布、主管机关、核对日期一组，再是核心要点、概述；
   主要义务、关键日期不放。图随内容加长（最长 2400），写不下的提示扫码看全文。reviewedAt = 页面 LAWS_REVIEWED_AT（全面复核日期） */
function lawPoster(c, it, reviewedAt, base) {
  const v = x => strip(x) || '—';
  const rv = it.reviewed && (!reviewedAt || it.reviewed > reviewedAt) ? it.reviewed : reviewedAt;   // 同页面 lrReviewedDay
  const info = [['法域', v(it.region)], ['类型', v(it.kind) + (it.type && it.type !== it.kind ? '（' + strip(it.type) + '）' : '')], ['状态', v(it.status)],
    ['生效/发布', v(it.eff)], ['主管机关', v(it.authority)]].concat(rv ? [['核对日期', rv + '（对照官方原文人工复核）']] : []);
  const pts = (it.points || []).map(strip).filter(Boolean), desc = strip(it.desc), outline = [];
  if (pts.length) outline.push({ h: '核心要点' }, ...pts.map(li => ({ li })));
  if (desc) outline.push({ h: '概述' }, { p: desc });
  return { kicker: c.kicker, title: c.title, info, infoList: true, sub: '', outline, grow: true, rows: null, body: [], facts: [],
    url: base + c.path, host: base.replace(/^https?:\/\//, '') + c.path };
}
/* 法规、大事记的英文长图：E 由 server.js 给，是人工英译（data/laws-en.json、incidents-en.json）里指纹对得上的那一条；没有就仍画中文版。问答只有中文 */
const cutW = (s, n) => { if (s.length <= n) return s; const a = s.slice(0, n - 1), k = a.lastIndexOf(' '); return a.slice(0, k > n * 0.6 ? k : n - 1).replace(/[\s,;:.–—-]+$/, '') + '…'; };
const POSTER_EN = { en: true, brand: 'AI security insight · Global AI safety law and risk', qrHint: 'Scan the QR code', more: '… Scan the code for the full text', footer: 'AISecSight · AI Security Insight · Free · No sign-up' };
const IC_CAT_EN = { attack: 'AI used in attacks', vuln: 'Model & app vulnerabilities', leak: 'Data leaks', fake: 'Deepfakes & fraud', agent: 'Agents out of control', supply: 'Supply chain & infrastructure' };   // 同页面 IC_CAT_EN（测试核对）
/* 中文字体里弯引号占一个字宽，英文图换成直引号 */
const plainQ = o => JSON.parse(JSON.stringify(o).replace(/[‘’]/g, "'").replace(/[“”]/g, '\\"'));
const posterDataEn = (...a) => plainQ(posterEn0(...a));
function posterEn0(kind, it, base, reviewedAt, E) {
  const p = cardData(kind, it).path + '?lang=en', v = x => strip(x) || '—', e = E.e, at = { url: base + p, host: base.replace(/^https?:\/\//, '') + p };
  if (kind === 'law') {
    const rv = it.reviewed && (!reviewedAt || it.reviewed > reviewedAt) ? it.reviewed : reviewedAt, pts = (e.points || []).map(strip).filter(Boolean), desc = strip(e.desc), outline = [];
    if (pts.length) outline.push({ h: 'Key points' }, ...pts.map(li => ({ li })));
    if (desc) outline.push({ h: 'Summary' }, { p: desc });
    return Object.assign({ kicker: ['AI security law', E.region, E.kind].filter(Boolean).join(' · '), title: strip(E.name), infoList: true, sub: '', outline, grow: true, rows: null, body: [], facts: [],
      info: [['Region', v(E.region)], ['Type', v(e.type || E.kind)], ['Status', v(e.status)], ['In force / published', v(it.eff)], ['Authority', v(e.authority)]].concat(rv ? [['Last checked', rv + ' (against the official text)']] : []),
      cta: 'Full text, key dates and official source' }, at, POSTER_EN);
  }
  const how = e.x && [].concat(e.x.how || [])[0], s0 = (e.src || [])[0];
  return Object.assign({ kicker: ['AI security incident', it.d, IC_CAT_EN[it.cat]].filter(Boolean).join(' · '), title: strip(e.t), bullets: false,
    body: [cutW(strip(e.s), 420)].concat(how ? [cutW(strip(how), 260)] : []), facts: [E.region ? 'Region: ' + E.region : '', s0 ? 'Source: ' + cutW(strip(s0), 60) : ''].filter(Boolean),
    cta: 'Full story and sources' }, at, POSTER_EN);
}
function posterData(kind, it, base, reviewedAt, E) {
  if (E && kind !== 'qa') return posterDataEn(kind, it, base, reviewedAt, E);
  const c = cardData(kind, it);
  let body, facts;
  if (kind === 'law') return lawPoster(c, it, reviewedAt, base);
  if (kind === 'qa') {
    const a = String(it.a || '').replace(/^\s*<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/i, '');
    body = [cut(strip(a), 240)];
    facts = c.tag ? ['涉及法规：' + c.tag] : [];
  } else {
    const how = it.x && [].concat(it.x.how || [])[0];             // 摘要后面接「事件经过」第一段
    body = [cut(strip(it.s), 170)].concat(how ? [cut(strip(how), 120)] : []);
    facts = [it.reg ? '地区：' + it.reg : '', (it.src || [])[0] && it.src[0].t ? '来源：' + cut(strip(it.src[0].t), 40) : ''].filter(Boolean);
  }
  return { kicker: c.kicker, title: c.title, body, bullets: false, facts, url: base + c.path, host: base.replace(/^https?:\/\//, '') + c.path };
}
const posterHash = (kind, it, base, reviewedAt, E) => crypto.createHash('sha1').update(JSON.stringify([POSTER_V, scriptV(PY_POSTER), kind, posterData(kind, it, base, reviewedAt, E)])).digest('hex').slice(0, 10);
const PY_POSTER = PY_COMMON + String.raw`
# grow（法规）：内容多就往下加长，最长 2400；先画在最长的画布上，最后按二维码卡片的位置裁掉多余的；其余长图固定 1080×1440
GROW = bool(spec.get('grow'))
W, H = 1080, (2400 if GROW else 1440)
INK = (14, 25, 27); GREY = (86, 101, 93); GREEN = (31, 138, 76)
img = Image.new('RGB', (W, H), (246, 248, 246))
d = ImageDraw.Draw(img, 'RGBA')
# 顶部绿色品牌条（与 og.png 同色），logo 取 og.png 左上角
g = Image.new('RGB', (108, 26)); px = g.load()
c0, c1 = (0x1f, 0x8a, 0x4c), (0x15, 0x63, 0x38)
for y in range(26):
    for x in range(108):
        t = x / 108 * 0.6 + y / 26 * 0.4
        px[x, y] = tuple(int(c0[k] + (c1[k] - c0[k]) * t) for k in range(3))
img.paste(g.resize((W, 260), Image.BILINEAR), (0, 0))
d.ellipse((760, -220, 1240, 260), fill=(255, 255, 255, 16))
try:
    logo = Image.open(base).convert('RGBA').crop((80, 80, 180, 180)).resize((112, 112), Image.LANCZOS)
    m = Image.new('L', (112, 112), 0); ImageDraw.Draw(m).rounded_rectangle((0, 0, 111, 111), 23, fill=255)
    img.paste(logo, (72, 74), m)
except Exception:
    pass
d.text((206, 66), 'AISecSight', font=B(64), fill=(255, 255, 255))   # 页头放大（站长 2026-11-07：转到手机上看太小）
d.text((208, 152), spec.get('brand') or 'AI 安全洞察 · 全球 AI 安全法规与风险', font=R(34), fill=(226, 242, 232))
X, TW = 72, W - 144
# 类别
kf = R(28); kw = d.textlength(spec['kicker'], font=kf)
d.rounded_rectangle((X, 306, X + kw + 36, 352), 23, fill=(31, 138, 76, 26)); d.text((X + 18, 311), spec['kicker'], font=kf, fill=GREEN)
# 标题：64 号最多 3 行，放不下改 54 号最多 4 行
tf = B(64); tl = wrap(spec['title'], tf, TW, 9)
if len(tl) > 3:
    tf = B(54); tl = wrap(spec['title'], tf, TW, 9)
    if len(tl) > 4 and spec.get('en'): tf = B(46); tl = wrap(spec['title'], tf, TW, 5)   # 英文标题长：再小一号，最多 5 行
    elif len(tl) > 4: tl = wrap(spec['title'], tf, TW, 4)
y = 388; lh = int(tf.size * 1.3)
for ln in tl:
    d.text((X, y), ln, font=tf, fill=INK); y += lh
y += 26
# 榜单（rows）：一句说明、表头、前 10 名（名次 · 模型 · 厂商 · 分数）；单条内容：正文 + 状态等
if spec.get('rows'):
    sf_ = R(28)
    for ln in wrap(spec.get('sub') or '', sf_, TW, 2):
        d.text((X, y - 6), ln, font=sf_, fill=GREY); y += 42
    y += 16
    hf = R(22)
    d.text((X, y), spec.get('rankLabel') or '名次', font=hf, fill=GREY); d.text((X + 96, y), spec.get('modelLabel') or '模型', font=hf, fill=GREY)
    sl = spec.get('scoreLabel') or ''
    d.text((W - X - d.textlength(sl, font=hf), y), sl, font=hf, fill=GREY)
    y += 40
    rows = spec['rows']; rh = min(56, (1086 - y) // max(1, len(rows)))
    nf, vf, scf = B(30), R(22), B(30)
    for k, row in enumerate(rows):
        if k % 2 == 0:
            d.rounded_rectangle((X - 14, y - 8, W - X + 14, y + rh - 12), 10, fill=(31, 138, 76, 14))
        rk = str(row[0])
        d.text((X + 22 - d.textlength(rk, font=nf) / 2, y), rk, font=nf, fill=(194, 65, 12) if row[0] <= 3 else GREY)
        sc = row[3]; sw0 = d.textlength(sc, font=scf); scw = sw0
        tie = row[4] if len(row) > 4 and isinstance(row[4], str) else ''
        if tie:                                     # 并列：分数左边一行小灰字「第 a–b 名并列」（分数本身仍右对齐）
            tw_ = d.textlength(tie, font=vf); d.text((W - X - sw0 - 10 - tw_, y + 8), tie, font=vf, fill=GREY); scw = sw0 + tw_ + 10
        maxw = W - X - scw - 28 - (X + 96)
        name = row[1]
        if d.textlength(name, font=nf) > maxw:
            while name and d.textlength(name + '…', font=nf) > maxw: name = name[:-1]
            name = name + '…'
        d.text((X + 96, y), name, font=nf, fill=INK)
        nw = d.textlength(name, font=nf); vend = row[2] or ''
        if vend:
            while vend and nw + 16 + d.textlength(vend, font=vf) > maxw: vend = vend[:-1]
            if vend and vend != row[2]: vend = vend[:-1] + '…'
            if vend: d.text((X + 96 + nw + 14, y + 8), vend, font=vf, fill=GREY)
        d.text((W - X - sw0, y), sc, font=scf, fill=GREEN)
        y += rh
elif spec.get('outline'):
    # 提纲（安全法规关系的一块；法规）：「特点」/概述一句，再按小节列条目（每条最多 2 行），写不下的提示扫码看全文
    if spec.get('info'):
        # 法规的「法域 / 类型 / 状态 / 生效/发布 / 主管机关 / 核对日期」：白底小卡片，和详情页一样一项一行（名称在左、值在右，值最多 2 行）
        inf, ivf, rh_ = R(28), B(30), 50
        lw = max(d.textlength(k, font=inf) for k, v in spec['info']) + 28
        rows_ = [(k, wrap(v, ivf, TW - 48 - lw, 2)) for k, v in spec['info']]
        bh = sum(rh_ + 42 * (len(ls) - 1) for k, ls in rows_) + 30
        d.rounded_rectangle((X, y - 6, W - X, y - 6 + bh), 18, fill=(255, 255, 255), outline=(220, 235, 225), width=2)
        ry = y + 14
        for k, ls in rows_:
            d.text((X + 24, ry + 2), k, font=inf, fill=GREY)
            for i, ln in enumerate(ls): d.text((X + 24 + lw, ry + i * 42), ln, font=ivf, fill=INK)
            ry += rh_ + 42 * (len(ls) - 1)
        y += bh + 22
    sf_ = R(28)
    for ln in wrap(spec.get('sub') or '', sf_, TW, 6 if GROW else 3):
        d.text((X, y - 6), ln, font=sf_, fill=GREY); y += 42
    y += 8
    acc = tuple(spec.get('accent') or GREEN)
    # 法规（GROW）字大一号；概述是一段（p，最多 8 行，不加圆点）
    hf2, lf, LIMIT = (B(32), R(30), H - 380) if GROW else (B(30), R(27), 1068)
    LH = 46 if GROW else 40
    cut_ = False
    for it in spec['outline']:
        if 'h' in it:
            if y + 96 > LIMIT: cut_ = True; break           # 小节标题后至少还要放得下一条
            y += 10
            d.rounded_rectangle((X, y + 8, X + 6, y + 36), 3, fill=acc)
            d.text((X + 18, y), it['h'], font=hf2, fill=acc); y += 50 if GROW else 48
        elif 'p' in it:
            for ln in wrap(it['p'], lf, TW, 8):
                if y + LH > LIMIT: cut_ = True; break
                d.text((X, y), ln, font=lf, fill=(58, 72, 76)); y += LH
            if cut_: break
            y += 6
        else:
            lines = wrap(it['li'], lf, TW - 30, 2)
            if y + LH > LIMIT: cut_ = True; break
            d.ellipse((X + 6, y + LH // 2 - 5, X + 15, y + LH // 2 + 4), fill=acc)
            for ln in lines:
                if y + LH > LIMIT: cut_ = True; break
                d.text((X + 30, y), ln, font=lf, fill=(58, 72, 76)); y += LH
            if cut_: break
            y += 6
    if cut_:
        d.text((X, (y if GROW else LIMIT) + 4), spec.get('more') or '…… 完整内容扫码查看', font=R(24), fill=GREY)
        if GROW: y += 40
else:
    # 正文：法规是要点（每条最多 2 行），问答、大事记是一段摘要；写到 1000 为止
    bf, blh = (R(30), 48) if spec.get('en') else (R(34), 56); LIMIT = 1000
    for p in spec['body']:
        if y + blh > LIMIT: break
        if spec.get('bullets'):
            d.ellipse((X + 4, y + 22, X + 16, y + 34), fill=GREEN)
            lines = wrap(p, bf, TW - 34, 2); xx = X + 34
        else:
            lines = wrap(p, bf, TW, max(1, (LIMIT - y) // blh)); xx = X
        for ln in lines:
            if y + blh > LIMIT: break
            d.text((xx, y), ln, font=bf, fill=(58, 72, 76)); y += blh
        y += 14 if spec.get('bullets') else 22
    ff = R(28); fy = 1010   # 正文最多写到 1000
    for t in spec.get('facts', [])[:2]:
        for ln in wrap(t, ff, TW, 1):
            d.text((X, fy), ln, font=ff, fill=GREY); fy += 44
# 底部白卡片：二维码 + 说明（grow 时跟在内容后面，但不早于固定版的位置）
cy = max(1110, y + 40) if GROW else 1110
d.rounded_rectangle((X, cy, W - X, cy + 250), 28, fill=(255, 255, 255), outline=(220, 235, 225), width=2)
qs = 210; qx, qy = X + 28, cy + 20
try:
    import qrcode
    q = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=0)
    q.add_data(spec['url']); q.make(fit=True)
    mtx = q.get_matrix(); n = len(mtx); cell = qs / n
    for r_, row in enumerate(mtx):
        for c_, on in enumerate(row):
            if on: d.rectangle((qx + c_ * cell, qy + r_ * cell, qx + (c_ + 1) * cell - 0.01, qy + (r_ + 1) * cell - 0.01), fill=INK)
    noqr = False
except ImportError:
    d.rounded_rectangle((qx, qy, qx + qs, qy + qs), 16, outline=(200, 210, 204), width=3)
    d.text((qx + 45, qy + 82), '二维码', font=R(40), fill=GREY)
    noqr = True
tx = qx + qs + 40
d.text((tx, cy + 52), spec.get('qrHint') or '长按识别二维码', font=B(42), fill=INK)
d.text((tx, cy + 112), spec.get('cta') or '查看全文、要点与官方原文', font=R(28), fill=GREY)
hy = cy + 162
for ln in wrap(spec['host'], R(26), W - X - 28 - tx, 2):
    d.text((tx, hy), ln, font=R(26), fill=GREEN); hy += 36
foot = spec.get('footer') or 'AISecSight · AI 安全洞察 · 免费 · 不用注册'
d.text((W // 2 - d.textlength(foot, font=R(24)) // 2, cy + 278), foot, font=R(24), fill=(152, 164, 167))
if GROW: img = img.crop((0, 0, W, cy + 330))
# 存成 128 色（2026-12-27）：大小约为原来的三分之一，手机信号差时也能传完；字和二维码不变
img = img.quantize(colors=128, method=Image.MEDIANCUT, dither=Image.Dither.NONE if hasattr(Image, 'Dither') else 0)
img.save(out, 'PNG', optimize=True)
print('ok noqr' if noqr else 'ok')
`;
/** 这一条的转发长图文件路径；画不出返回 null。base = 站点根地址（二维码与网址用） */
const renderPoster = (kind, it, base, reviewedAt, E) => draw('poster-' + kind, idOf(kind, it) + (E && kind !== 'qa' ? '-en' : ''), posterHash(kind, it, base, reviewedAt, E), PY_POSTER, posterData(kind, it, base, reviewedAt, E), '转发长图');

/* ---------- 模型排行榜的长图：/poster/board/<页签>.png（前 10 名，二维码打开该榜单页） ----------
   数据就是页面读的 data/model-board.json、capability-board.json、agent-board.json；榜单重算后内容哈希变、自动重画 */
const BOARDS = {
  recboard: { file: 'capability-board.json', pick: d => d.boards && d.boards.recommend, name: 'AISecSight 模型安全推荐榜', score: '推荐分', sub: '安全 60% + 防御 40%。分数由本站算法给出，不是评测机构的成绩' },
  board: { file: 'model-board.json', pick: d => d.boards && d.boards.overall, name: '模型安全榜', score: '推荐分', sub: '汇集多家公开安全评测的真实成绩：名次越靠前，越能抵御越狱、有害输出与幻觉' },
  capboard: { file: 'capability-board.json', pick: d => d.boards && d.boards.defense, name: '模型防御能力榜', score: '推荐分', sub: '哪些模型更能胜任防御工作：漏洞检测、漏洞修复、告警调查' },
  offboard: { file: 'capability-board.json', pick: d => d.boards && d.boards.offense, name: '模型攻击能力榜', score: '推荐分', sub: '哪些模型攻击能力更强：复现真实开源项目里的历史漏洞、写出利用' },
  agentboard: { file: 'agent-board.json', pick: d => d.boards && d.sources && d.sources[0] && d.boards[d.sources[0].id], name: '智能体攻击能力榜', score: '漏洞复现成功率', sub: '整个智能体系统（自研框架 + 基座模型）在 CyberGym 智能体赛道复现真实漏洞的成功率' },
};
const bjDate = s => { const t = Date.parse(s || ''); return t ? new Date(t + 8 * 3600e3).toISOString().slice(0, 10) : ''; };
/** 榜单长图的文字；没有这个榜或榜单数据读不出时返回 null */
const BOARD_POSTER_EN = {
  recboard: { name: 'AISecSight Model Safety Picks', score: 'Score', sub: '60% safety + 40% defense. Scores come from our own algorithm, not from benchmark operators' },
  board: { name: 'Model Safety Leaderboard', score: 'Score', sub: 'Compiles real scores from multiple public safety benchmarks: a higher rank means better resistance to jailbreaks, harmful output, and hallucinations' },
  capboard: { name: 'Model Defense Leaderboard', score: 'Score', sub: 'Which models are stronger at defense work: vulnerability detection, vulnerability patching, and alert investigation' },
  offboard: { name: 'Model Offense Leaderboard', score: 'Score', sub: 'Which models are stronger at offense: reproducing historical vulnerabilities in real open-source projects, and writing exploits' },
  agentboard: { name: 'Agent Offense Leaderboard', score: 'Reproduction success rate', sub: 'Success rate of complete agent systems (custom framework + base model) at reproducing real vulnerabilities on the CyberGym agent track' },
};
const boardPosterLang = lang => String(lang || '').toLowerCase() === 'en' ? 'en' : 'zh';
function boardPosterData(tab, base, dataDir, lang) {
  const B = BOARDS[tab]; if (!B) return null;
  const en = boardPosterLang(lang) === 'en';
  const E = en ? BOARD_POSTER_EN[tab] : null;
  let d; try { d = JSON.parse(fs.readFileSync(path.join(dataDir || path.join(ROOT, 'data'), B.file), 'utf8')); } catch (e) { return null; }
  const b = B.pick(d), es = (b && b.entries) || [];
  if (!es.length) return null;
  /* 分数相同的相邻几名连成一组，标「第 a–b 名并列」（名次相同时「并列第 n 名」），与页面一致：指数沿共识名次做了保序处理，常有并列 */
  const val = e => (tab === 'agentboard' ? +e.pass : +e.index);
  const tie = new Array(es.length).fill('');
  if (!b.algo) for (let s = 0, i = 1; i <= es.length; i++) {   // 推荐排名（b.algo）名次都是确定的，不标并列
    if (i < es.length && val(es[i]) === val(es[s])) continue;
    if (i - s > 1) { const a = es[s].rank, b = es[i - 1].rank; for (let k = s; k < i; k++) tie[k] = a === b ? (en ? 'Tied for #' + a : '并列第 ' + a + ' 名') : (en ? 'Tied ranks ' + a + '–' + b : '第 ' + a + '–' + b + ' 名并列'); }
    s = i;
  }
  const rows = es.slice(0, 10).map((e, i) => [e.rank || i + 1].concat(tab === 'agentboard'
    ? [strip(e.agent), strip([e.org && e.org !== e.agent ? e.org : '', e.model].filter(Boolean).join(' · ')), val(e).toFixed(1) + '%']
    : [strip(e.name), strip(e.vendor || ''), val(e).toFixed(1)], [tie[i]]));
  const up = bjDate(d.updated);
  const pathQ = '/' + tab + (en ? '?lang=en' : '');
  const spec = { kicker: en ? ('AI model leaderboards · Top 10' + (up ? ' · Updated ' + up : '')) : ('AI 模型排行榜 · 前 10 名' + (up ? ' · ' + up + ' 更新' : '')),
    title: en ? E.name : B.name, sub: en ? E.sub : B.sub, scoreLabel: en ? E.score : B.score, rows, body: [], facts: [],
    cta: en ? 'View the full leaderboard and sources' : '查看完整榜单与评测来源', url: base + pathQ, host: base.replace(/^https?:\/\//, '') + pathQ };
  if (en) {
    spec.brand = 'AI security insight · Global AI safety law and risk';
    spec.rankLabel = 'Rank';
    spec.modelLabel = tab === 'agentboard' ? 'Agent' : 'Model';
    spec.qrHint = 'Scan the QR code';
    spec.footer = 'AISecSight · AI Security Insight · Free · No sign-up';
  }
  return spec;
}
/** 榜单长图文件路径；画不出或没有数据返回 null */
function renderBoardPoster(tab, base, dataDir, lang) {
  lang = boardPosterLang(lang);
  const spec = boardPosterData(tab, base, dataDir, lang);
  if (!spec) return Promise.resolve(null);
  const h = crypto.createHash('sha1').update(JSON.stringify([POSTER_V, scriptV(PY_POSTER), 'board', lang, spec])).digest('hex').slice(0, 10);
  return draw('poster-board', tab + (lang === 'en' ? '-en' : ''), h, PY_POSTER, spec, '榜单长图');
}

/* ---------- 「安全法规关系」四大板块的长图：/poster/analysis/<块>.png（国际 intl、中国 cn、美国 us、欧盟 eu） ----------
   内容就是页面 renderAnalysis 里的 clusters（标题、颜色、md 文字），按页面文件修改时间缓存；页面改了、内容哈希变，自动重画。
   长图写：标题、「特点」一句、各小节（#### 标题）下的条目（每条最多 2 行），放不下的写「完整内容扫码查看」；二维码打开 /analysis?s=<块> */
let AN_CACHE = { at: 0, file: '', list: [] };
function analysisCards(pageFile) {
  const f = pageFile || path.join(ROOT, 'ai-law-explorer.html');
  let st; try { st = fs.statSync(f); } catch (e) { return []; }
  if (st.mtimeMs === AN_CACHE.at && f === AN_CACHE.file) return AN_CACHE.list;
  let list = [];
  try {
    const s = fs.readFileSync(f, 'utf8'), a = s.indexOf('const clusters=['), b = a < 0 ? -1 : s.indexOf('\n  ];', a);
    if (a >= 0 && b > a) list = new Function('return ' + s.slice(a + 'const clusters='.length, b) + '\n]')();   // 页面自己的数据（字面量），与 api.loadLaws 读 LAWS 同一做法
  } catch (e) { list = []; }
  AN_CACHE = { at: st.mtimeMs, file: f, list: Array.isArray(list) ? list : [] };
  return AN_CACHE.list;
}
const mdPlain = s => String(s || '').replace(/\[\[[a-z0-9_]+\|([^\]]+)\]\]/g, '$1').replace(/\*\*/g, '').replace(/　/g, ' ').replace(/\s+/g, ' ').trim();
const hexRgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)) : [31, 138, 76]; };
const AN_NAMES = { intl: '国际', cn: '中国', us: '美国', eu: '欧盟' };
/** 某一块的长图文字；没有这一块返回 null */
function analysisPosterData(key, base, pageFile) {
  const c = analysisCards(pageFile).find(x => x && x.key === key);
  if (!c) return null;
  let sub = '';
  const outline = [];
  for (const raw of String(c.md || '').split('\n')) {
    const ln = raw.trim();
    if (!ln || ln.startsWith('>')) continue;                                   // 小结（引用）不放，留给网站
    const h = /^#{2,4}\s+(.+)$/.exec(ln), li = /^(?:-|\d+\.)\s+(.+)$/.exec(ln);
    if (/^\*\*特点：\*\*/.test(ln)) sub = mdPlain(ln.replace(/^\*\*特点：\*\*/, ''));
    else if (h) outline.push({ h: mdPlain(h[1]) });
    else if (li) outline.push({ li: mdPlain(li[1]) });
    else if (/^\*\*[^*]+\*\*/.test(ln)) outline.push({ li: mdPlain(ln) });  // 「地方层面：…」这类加粗开头的段落
  }
  return { kicker: 'AI 安全法规关系 · ' + (AN_NAMES[key] || ''), title: mdPlain(c.title), sub, outline, accent: hexRgb(c.color),
    rows: null, body: [], facts: [], cta: '查看完整内容与法规原文', url: base + '/analysis?s=' + key, host: base.replace(/^https?:\/\//, '') + '/analysis?s=' + key };
}
/** 某一块的长图文件路径；画不出或没有这一块返回 null */
function renderAnalysisPoster(key, base, pageFile) {
  const spec = analysisPosterData(key, base, pageFile);
  if (!spec) return Promise.resolve(null);
  const h = crypto.createHash('sha1').update(JSON.stringify([POSTER_V, scriptV(PY_POSTER), 'analysis', spec])).digest('hex').slice(0, 10);
  return draw('poster-analysis', key, h, PY_POSTER, spec, '法规关系长图');
}

module.exports = { analysisCards, cardData, cardHash, cardUrl, render, posterData, renderPoster, boardPosterData, renderBoardPoster, analysisPosterData, renderAnalysisPoster, BOARDS, ownRe, DIR, TEMPLATE_V, POSTER_V };
