/**
 * 新闻小缩略图（2026-11-04 起：每周要点「本周三件事」、首页今日看点（5 条热点按名次第一条有图的配一张，只在电脑宽屏显示）、
 * 大事记详情页（每起事件按来源顺序第一条有图的配一张，写 data/incident-thumbs.json））。
 *
 * 只给会显示的那几条取图：
 *   1. 图片地址：条目上 enrich.js 顺带记下的 ogImage（og:image，没有时 twitter:image）；没有就按需请求一次原文页面来取（结果缓存）。
 *   2. 下载原图：只收 image/jpeg|png|webp|gif，原图 ≤ 5MB，超时 10 秒；401 / 403 / 451 直接放弃，不伪造 Referer 绕过防盗链。
 *      不访问内网与本机地址（og:image 由第三方页面提供，逐跳检查跳转）。
 *   3. 缩成 384×218（页面显示 120×68，手机 96×54–128×72；高清屏要 2–3 倍像素，2026-12-26 前是 240×136），JPEG ≤ 32KB，存 data/thumbs/<地址哈希>.jpg。
 *      以前存的小图由 upgrade() 每轮重取几张换成大图，取不到的保留原来那张。
 *      服务器上生成，不进部署包；缩图用服务器上现成的工具（Python Pillow → ImageMagick → ffmpeg，按顺序找），都没有就不出图。
 *   4. 过滤，命中任一条就不用图、页面显示类别卡片：图片地址里有图库字样（getty / shutterstock / istock / alamy 等）、
 *      原文页的图片署名里写着图库或通讯社（AGENCY_RE：Getty、Reuters、AP、AFP、视觉中国等，2026-11-05 起）、
 *      通讯社自己的网站与分享图是 logo 的网站（WIRE_HOSTS）、同一网站 ≥3 篇不同文章用同一张图（网站 logo / 默认分享图）、原图宽 < 300、
 *
 *   5. 清理：没有被任何一期每周要点引用的缩略图，30 天后删除；被屏蔽的立即删除。
 * 新闻图只在网页上显示：RSS、/api/v1、页面分享图（og:image）都不带。
 *
 * 状态 state/thumbs.json：pages（原文页 → 图片地址、网站名）、imgs（图片地址 → 文件或不用的原因）、files（文件 → 图片地址与原文网站，供屏蔽判断）、seen（文件最近一次被引用）、
 * urls（报道链接 → 配图结果 { src, by } 或 { reason, by }：首页今日看点每次发布同步生成，直接查这里，没查到的由 runDaily 异步补）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const dns = require('dns');
const crypto = require('crypto');
const { execFile } = require('child_process');
const store = require('./store');
const { request } = require('./http');

const DIR = path.join(store.DATA_DIR, 'thumbs');
const META = path.join(store.STATE_DIR, 'thumbs.json');
const BLOCK = path.join(store.STATE_DIR, 'thumbs-block.json');
const W = 384, H = 218, MAX_BYTES = 32 * 1024;
const SRC_MAX = 5 * 1024 * 1024, TIMEOUT_MS = 10000, MIN_W = 300;
const KEEP_MS = 30 * 86400e3;
const RETRY_MS = 24 * 3600e3, MAX_TRIES = 3;   // 网络错误 / 5xx：隔天再试，最多 3 次
const FILE_RE = /^[a-f0-9]{16}\.jpg$/;

/* 图库图片（地址里带这些字样） */
const STOCK_RE = /getty|shutterstock|istock|alamy|dreamstime|depositphotos|123rf|stock\.adobe|adobestock|bigstock/i;
/* 网站 logo、默认分享图（地址里带这些字样） */
const LOGO_RE = /logo|favicon|placeholder|profile_images|avatar|default[-_]?(og|share|social|image|thumb)|(og|share|social)[-_]?default/i;
/* 不取图的网站（按主机名后缀匹配，增减改这里）。2026-11-05 起媒体自己的图都可以用，只挡图库与通讯社照片（看图片署名，见 AGENCY_RE），
   这里只留：通讯社自己的网站（图都是通讯社照片）、分享图是网站 logo 的网站 */
const WIRE_HOSTS = ['reuters.com', 'apnews.com', 'afp.com', 'gettyimages.com', 'gettyimages.cn',
  'techtarget.com'];       // 新闻分享图是网站 logo
/* 图片署名（图注、Image Credits、图片来源等）里出现这些就是图库或通讯社照片，不用。只在署名类文字里找，正文提到「路透社报道」不算 */
const AGENCY_RE = /getty\s*images|gettyimages|shutterstock|istock|alamy|dreamstime|depositphotos|123rf|adobe\s*stock|adobestock|bigstock|reuters|路透|associated press|\bAP Photo|\(AP\)|\bAP\s*\/|\/\s*AP\b|美联社|\bAFP\b|法新社|\bEPA\b|\bdpa\b|anadolu|nurphoto|sopa images|zuma|bloomberg via|yonhap|연합뉴스|韩联社|kyodo|共同社|xinhua|新华社|视觉中国|\bVCG\b|东方ic|\bIC photo\b|全景网|图虫|imaginechina|corbis/i;
/* 图片署名是 CC 协议、Flickr、Wikimedia 的图：协议要求写明原作者与协议，页面的「图：网站名」做不到，不用。CC0 不要求署名，不在内 */
const CC_RE = /creative\s*commons|\bCC[\s-]BY\b|flickr|wikimedia|知识共享/i;
/* 署名判断规则的指纹：缓存里的署名结果（原文页、条目 imgCredit）按它判断是否过期，改了 AGENCY_RE / CC_RE 就重新读原文页 */
const CREDIT_V = crypto.createHash('sha1').update(String(AGENCY_RE) + String(CC_RE)).digest('hex').slice(0, 8);
/* 不取图的图床与文章站：微信文章（mp.weixin.qq.com）的图在 qpic.cn 上有防盗链，可能返回「未经允许不可引用」的占位图；wechat2rss 的图片代理也不用 */
const NOIMG_HOSTS = ['mp.weixin.qq.com', 'qpic.cn', 'qlogo.cn', 'wechat2rss.xlab.app',
  'news.google.com'];   // 没还原成原文的 Google News 跳转链接：分享图是 Google News 的 logo（2026-11-05 首页今日看点出现过）
/* 分享图基本都是「底色 + 文章标题」字卡的网站：不用分享图，改取原文正文第一张图解（没有就不放图）。按主机名后缀匹配 */
const CARD_HOSTS = ['openai.com'];
/* 原文页常常没有分享图的网站：没有分享图时改取正文第一张图 */
const BODY_HOSTS = ['ithome.com'];
/* 能把 SVG 转成 PNG 的图片服务（发布方自己用的 CDN；地址加参数即可，服务器不用装 SVG 工具）。其他网站的 SVG 图解不用 */
const SVG_CDN = { 'images.ctfassets.net': u => { u.search = '?fm=png&w=1200'; return u.href; } };
/* 原文网站显示名（页面没有 og:site_name 时用；其余显示去掉 www. 的主机名） */
const SITE_NAMES = {
  'blog.google': 'Google Blog', 'deepmind.google': 'Google DeepMind', 'openai.com': 'OpenAI', 'anthropic.com': 'Anthropic',
  'ai.meta.com': 'Meta AI', 'microsoft.com': 'Microsoft', 'github.blog': 'GitHub Blog', 'huggingface.co': 'Hugging Face',
  'arxiv.org': 'arXiv', 'arstechnica.com': 'Ars Technica', 'the-decoder.com': 'The Decoder', 'thehackernews.com': 'The Hacker News',
  'securityweek.com': 'SecurityWeek', 'theregister.com': 'The Register', 'ithome.com': 'IT之家', 'marktechpost.com': 'MarkTechPost',
  'techcrunch.com': 'TechCrunch', 'theverge.com': 'The Verge', 'reuters.com': 'Reuters', 'bloomberg.com': 'Bloomberg', 'apnews.com': 'AP News',
  'wired.com': 'WIRED', 'cnbc.com': 'CNBC', 'nytimes.com': 'The New York Times', 'ft.com': 'Financial Times', 'wsj.com': 'WSJ',
  'secrss.com': '安全内参', 'freebuf.com': 'FreeBuf', 'aqniu.com': '安全牛', '36kr.com': '36氪', 'jiqizhixin.com': '机器之心', 'qbitai.com': '量子位',
  'cac.gov.cn': '网信办', 'thepaper.cn': '澎湃新闻', 'news.cn': '新华网', 'xinhuanet.com': '新华网', 'people.com.cn': '人民网', 'caixin.com': '财新',
  'wiz.io': 'Wiz', 'mp.weixin.qq.com': '微信公众号', 'therecord.media': 'The Record', 'codewall.ai': 'CodeWall', 'promptarmor.substack.com': 'PromptArmor', 'sfstandard.com': 'The San Francisco Standard', 'oecd.ai': 'OECD.AI', 'economist.co.kr': 'Economist Korea', 'postmarkapp.com': 'Postmark', 'aisi.gov.uk': '英国 AISI',
  'tomshardware.com': "Tom's Hardware", 'engadget.com': 'Engadget', 'bleepingcomputer.com': 'BleepingComputer',
  'ncsc.gov.uk': '英国 NCSC', 'cisa.gov': 'CISA', 'nist.gov': 'NIST', 'infoq.cn': 'InfoQ', 'huxiu.com': '虎嗅', 'sina.com.cn': '新浪', 'sohu.com': '搜狐', '163.com': '网易', 'qq.com': '腾讯网',
};

/* 取图规则的指纹：不取图名单、站名表、字卡网站改了（随部署生效）时，已有的配图结果作废重算（今日看点、大事记；每周要点每次都重算）。
   改了取图逻辑本身也把 RULES_VER 加一 */
const RULES_VER = 12;   // 12：白底文字截图或图表不用（textLike，图解除外），已下载的图重量一次色调（TONE_V）；11：正文取图的缓存（meta.bodies）也按规则过期（9、10 上线后沿用了旧的正文取图结果）；10：正文取图先抽正文区域（mainRegion，仿 Readability 段落打分），去掉 9 里「带 data-nosnippet 就跳过」（openai.com 正文图解也带这个属性）；9：正文取图跳过「— listing art card」与文件名带 -card / -cover 的推荐卡片；8：Google News 跳转链接不取图；7：NOIMG_HOSTS（微信图床不取图）； 6：BODY_HOSTS（IT之家没有分享图时取正文第一张图）； 3：媒体名单缩小、看图片署名（AGENCY_RE）；4：署名是 CC 协议的也不用（CC_RE）；5：署名结果按 CREDIT_V 过期（4 上线时沿用了旧的署名结果）
const RULES = crypto.createHash('sha1').update(JSON.stringify([RULES_VER, WIRE_HOSTS, String(AGENCY_RE), String(CC_RE), SITE_NAMES, CARD_HOSTS, BODY_HOSTS, NOIMG_HOSTS, Object.keys(SVG_CDN)])).digest('hex').slice(0, 12);

const log = msg => console.log('[' + new Date().toISOString() + '] 缩略图：' + msg);
const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
const hostIn = (h, list) => !!h && list.some(d => h === d || h.endsWith('.' + d));
const fileOf = img => crypto.createHash('sha1').update(String(img)).digest('hex').slice(0, 16) + '.jpg';
const decodeEnt = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** 原文网站显示名：SITE_NAMES（blog.google 的 og:site_name 只写「Google」）→ 页面的 og:site_name（太长或像标题的不用）→ 主机名 */
function siteName(url, site) {
  const h = hostOf(url);
  /* X（Twitter）帖子：写「X @账号」，og:site_name 是「X (formerly Twitter)」 */
  if (h === 'x.com' || h === 'twitter.com' || h === 'mobile.twitter.com') { const a = (new URL(url).pathname.split('/')[1] || '').replace(/[^\w]/g, ''); return a && a !== 'i' ? 'X @' + a : 'X'; }
  for (const [d, n] of Object.entries(SITE_NAMES)) if (h === d || h.endsWith('.' + d)) return n;
  const s = decodeEnt(site);
  // 韩文、日文假名的站名中文读者认不出（如「이코노미스트」），改用域名
  if (s && s.length <= 24 && !/[|｜–—:：]/.test(s) && !/[가-힯ᄀ-ᇿ぀-ヿ]/.test(s)) return s;
  return h;
}

/* content 的值按它自己的引号取到配对的引号为止（「Tom's Hardware」这类带撇号的值不会被截断） */
function metaContent(html, attr, name) {
  const re1 = new RegExp('<meta[^>]+' + attr + '=["\']' + name + '["\'][^>]*content=("([^"]*)"|\'([^\']*)\')', 'i');
  const re2 = new RegExp('<meta[^>]+content=("([^"]*)"|\'([^\']*)\')[^>]*' + attr + '=["\']' + name + '["\']', 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? (m[2] != null ? m[2] : m[3] || '') : '';
}
/** 原文页 HTML → { image（绝对地址）, site }：og:image（含 og:image:secure_url / og:image:url），没有时 twitter:image */
function pageMeta(html, base) {
  html = String(html || '');
  const raw = metaContent(html, 'property', 'og:image') || metaContent(html, 'property', 'og:image:secure_url') || metaContent(html, 'property', 'og:image:url') ||
    metaContent(html, 'name', 'og:image') || metaContent(html, 'name', 'twitter:image') || metaContent(html, 'property', 'twitter:image') || metaContent(html, 'name', 'twitter:image:src');
  let image = '';
  if (raw) { try { const u = new URL(decodeEnt(raw), base); if (/^https?:$/.test(u.protocol)) image = u.href; } catch (e) { /* 无效地址 */ } }
  const site = decodeEnt(metaContent(html, 'property', 'og:site_name') || metaContent(html, 'name', 'application-name'));
  return { image, site, credit: agencyCredit(html), creditV: CREDIT_V };
}

/**
 * 原文页里的图片署名有没有写图库、通讯社或 CC 协议（CC_RE） → 命中的那段文字（'' = 没有）。
 * 只看署名类文字：<figcaption>、class 带 credit / caption / copyright / attribution 的元素、
 * 「Image Credits: / Photo: / Credit: / 图片来源 / 图源 / 摄影」后面的一小段、og:image:alt、结构化数据里图片的 creditText / copyrightHolder / creator。
 * 同页其他图的署名也算（宁可多挡）。
 */
function agencyCredit(html) {
  html = String(html || '');
  const strip = t => decodeEnt(String(t).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const parts = [];
  for (const m of html.matchAll(/<figcaption\b[^>]*>([\s\S]{0,600}?)<\/figcaption>/gi)) parts.push(m[1]);
  for (const m of html.matchAll(/<(\w+)\b[^>]*class=["'][^"']*(?:credit|caption|copyright|attribution)[^"']*["'][^>]*>([\s\S]{0,400}?)<\/\1>/gi)) parts.push(m[2]);
  for (const m of html.matchAll(/(?:image credits?|photo(?:graph)?(?: credits?)?|credits?|图片来源|图源|图片|摄影|圖片來源)\s*[:：]\s*(?:<[^>]+>\s*)*([^<]{2,120})/gi)) parts.push(m[1]);
  for (const m of html.matchAll(/"(?:creditText|copyrightHolder|copyrightNotice|creator|credit)"\s*:\s*(?:\{[^}]*?"name"\s*:\s*)?"([^"]{2,120})"/g)) parts.push(m[1]);
  parts.push(metaContent(html, 'property', 'og:image:alt'));
  for (const t of parts) { const x = strip(t); const m = x.match(AGENCY_RE) || x.match(CC_RE); if (m) return x.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).trim(); }
  return '';
}

/* <img> 的某个属性（按它自己的引号取值） */
const attrOf = (tag, name) => { const m = tag.match(new RegExp('\\s' + name + '=("([^"]*)"|\'([^\']*)\')', 'i')); return m ? decodeEnt(m[2] != null ? m[2] : m[3]) : ''; };
/* ---------- 正文区域（仿 Readability 的段落打分，不引依赖） ----------
   2026-11-06 参照 AIHOT：它取图前先用 Readability 抽出正文，相关推荐、导航、侧栏自然不在里面。
   openai.com 的「Keep reading」推荐卡片就在 <article> 里，只认 <article> / <main> 不够；按段落打分能分开：
   每个 ≥ 25 字的 <p> 得 1 + 逗号数 + 每 100 字 1 分（最多 3），加给父元素、一半加给祖父元素，取得分最高的元素。 */
const VOID_TAGS = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const RAW_TAGS = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'svg', 'math', 'iframe']);
const P_CLOSERS = new Set('address article aside blockquote div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul'.split(' '));
const MAIN_MIN_SCORE = 5;   // 得分太低（正文不用 <p>、或页面只有零星几段）就不认，退回整页
/** 原文页 HTML 里正文所在元素的 HTML 片段；认不出时返回 ''（调用方退回整页） */
function mainRegion(html) {
  html = String(html || '');
  const root = { name: '#root', start: 0, end: html.length, parent: null, score: 0 };
  const stack = [root], nodes = [];
  const textLen = s => s.replace(/<[^>]*>/g, '').replace(/&#?\w+;/g, 'x').replace(/\s+/g, ' ').trim();
  const close = (node, end) => {
    node.end = end;
    if (node.name !== 'p') return;
    const t = textLen(html.slice(node.start, end));
    if (t.length < 25) return;
    const s = 1 + (t.match(/[,，、]/g) || []).length + Math.min(3, Math.floor(t.length / 100));
    if (node.parent) node.parent.score += s;
    if (node.parent && node.parent.parent) node.parent.parent.score += s / 2;
  };
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
  const lower = html.toLowerCase();
  let m;
  while ((m = re.exec(html))) {
    if (!m[2]) continue;   // 注释
    const name = m[2].toLowerCase();
    if (m[1]) {                                                   // 结束标签：配上最近的同名元素，中间没关的一并关上
      let i = stack.length - 1;
      while (i > 0 && stack[i].name !== name) i--;
      if (i === 0) continue;
      while (stack.length > i + 1) close(stack.pop(), m.index);
      close(stack.pop(), re.lastIndex);
      continue;
    }
    if (VOID_TAGS.has(name) || m[3]) continue;                    // 空元素与 <x/> 自闭合
    if (RAW_TAGS.has(name)) {                                     // 脚本、样式等：跳到结束标签
      const endAt = lower.indexOf('</' + name, re.lastIndex);
      if (endAt < 0) break;
      re.lastIndex = endAt; continue;
    }
    const top = stack[stack.length - 1];
    if (top.name === 'p' && P_CLOSERS.has(name)) close(stack.pop(), m.index);   // <p> 里遇到块级元素，p 自动结束
    else if (name === 'li' && top.name === 'li') close(stack.pop(), m.index);
    const node = { name, start: m.index, end: html.length, parent: stack[stack.length - 1], score: 0 };
    stack.push(node); nodes.push(node);
  }
  while (stack.length > 1) close(stack.pop(), html.length);
  let best = null;
  for (const n of nodes) if (n.name !== 'p' && (!best || n.score > best.score)) best = n;
  return best && best.score >= MAIN_MIN_SCORE ? html.slice(best.start, best.end) : '';
}
/**
 * 原文页 HTML → 正文第一张图解 { image, alt } 或 { why }（为什么没有）。
 * 先用 mainRegion 只看正文区域（认不出时看整页）；
 * 认作图解：有说明文字（alt ≥ 15 字符）、标了宽度时宽 ≥ 300；跳过相关文章卡片（alt 以「— Cover / — card」结尾）、logo、头像、图标、图库图。
 * SVG 只在 SVG_CDN 里的图片服务上取（转成 PNG），其他网站的 SVG 跳过。
 */
function bodyImage(html, base) {
  html = String(html || '');
  html = mainRegion(html) || html;
  let svgSkipped = false;
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    /* 懒加载的图真实地址在 data-original / data-src 里（src 是占位图）；没有 alt 时用 title（IT之家） */
    const tag = m[0], src = attrOf(tag, 'data-original') || attrOf(tag, 'data-src') || attrOf(tag, 'data-lazy-src') || attrOf(tag, 'src');
    const alt = attrOf(tag, 'alt') || attrOf(tag, 'title'), w = parseInt(attrOf(tag, 'width'), 10);
    if (!src || /^data:/i.test(src)) continue;
    /* 相关文章 / 列表卡片：alt 以「— Cover」「— listing art card」之类结尾，或文件名带 -card、-cover、-thumbnail（openai.com 正文没有图解时，页面里只剩推荐其他文章的卡片，2026-11-06 GPT-6 Cyber 配上了 GPT-Image 2.6 的卡片） */
    if (alt.length < 15 || /[—–-][^—–]*\b(cover|card|thumbnail)\s*$/i.test(alt) || /[-_](art[-_])?(card|cover|thumbnail)([-_.]|$)/i.test(src.split('?')[0].split('/').pop()) ||
      /logo|avatar|headshot|portrait|icon|favicon/i.test(alt + ' ' + src)) continue;
    if (w && w < MIN_W) continue;
    if (STOCK_RE.test(src) || LOGO_RE.test(src)) continue;
    let u; try { u = new URL(src, base); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (/\.svg$/i.test(u.pathname)) {
      const cdn = SVG_CDN[u.hostname.toLowerCase()];
      if (!cdn) { svgSkipped = true; continue; }
      return { image: cdn(u), alt };
    }
    return { image: u.href, alt };
  }
  return { why: svgSkipped ? '正文图解是 SVG，转换不了' : '正文没有可用的图' };
}


let BL = { at: 0, size: 0, hosts: [], images: new Set(), error: null };
function loadBlock() {
  let st; try { st = fs.statSync(BLOCK); } catch (e) { if (BL.at !== 0) BL = { at: 0, size: 0, hosts: [], images: new Set(), error: null }; return BL; }
  if (st.mtimeMs === BL.at && st.size === BL.size) return BL;
  try {
    const raw = JSON.parse(fs.readFileSync(BLOCK, 'utf8').replace(/^﻿/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('最外层应是 { "hosts": [], "images": [] }');
    const arr = v => Array.isArray(v) ? v.map(x => String(x || '').trim()).filter(Boolean) : [];
    BL = { at: st.mtimeMs, size: st.size, hosts: arr(raw.hosts).map(h => h.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')), images: new Set(arr(raw.images)), error: null };
  } catch (e) {
    const msg = 'thumbs-block.json 解析失败（继续用上一次读成功的内容）：' + e.message;
    if (!BL.error || BL.error !== msg) log(msg);
    BL = Object.assign({}, BL, { at: st.mtimeMs, size: st.size, error: msg });
  }
  return BL;
}

function isBlocked(img, articleUrl) {
  const b = loadBlock();
  return b.images.has(img) || hostIn(hostOf(img), b.hosts) || hostIn(hostOf(articleUrl), b.hosts);
}

/* 服务器（server.js）用：这个缩略图文件现在能不能给。读 state/thumbs.json 的 files（按修改时间缓存） */
let FM = { at: 0, files: {}, urls: {} };
function metaCached() {
  try { const st = fs.statSync(META); if (st.mtimeMs !== FM.at) { const m = store.readJSON(META, {}) || {}; FM = { at: st.mtimeMs, files: m.files || {}, urls: m.urls || {} }; } } catch (e) { /* 沿用上次 */ }
  return FM;
}
function fileAllowed(name) {
  if (!FILE_RE.test(name)) return false;
  const f = metaCached().files[name];
  return !!f && !isBlocked(f.img, f.page);
}
/** 首页今日看点（daily.js 同步生成）用：这条报道已有的配图结果。有图且文件在、没被屏蔽 → { src, by }；不用图 → { by }；还没取过 → null */
function cachedThumb(url) {
  const r = metaCached().urls[url];
  if (!r) return null;
  if (r.src) { const name = r.src.split('/').pop(); if (fileAllowed(name) && fs.existsSync(path.join(DIR, name))) return { src: r.src, by: r.by }; }
  return { by: r.by || siteName(url) };
}

/* ---------- 安全下载：只访问公网地址，逐跳检查 ---------- */
const PRIV4 = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/;
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return PRIV4.test(ip);
  const s = ip.toLowerCase();
  const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return PRIV4.test(m[1]);
  return s === '::' || s === '::1' || /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
}
async function checkPublic(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('不支持的协议');
  const h = u.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.(local|localhost|internal|lan)$/i.test(h)) throw new Error('内网地址');
  const addrs = net.isIP(h) ? [{ address: h }] : await dns.promises.lookup(h, { all: true });
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('内网地址');
}
async function safeGet(url, opts) {
  let cur = url;
  for (let hop = 0; hop <= 4; hop++) {
    await checkPublic(cur);
    const r = await request(cur, Object.assign({ timeoutMs: TIMEOUT_MS, noFollow: true }, opts));
    const loc = r.headers && r.headers.location;
    if (r.status >= 300 && r.status < 400 && loc) { cur = new URL(loc, cur).href; continue; }
    r.finalUrl = cur;   // 最后落到的地址（链接检查看是否跳到登录页）
    return r;
  }
  throw new Error('跳转次数过多');
}

/* ---------- 图片尺寸（只读文件头） ---------- */
function sizeOf(b) {
  if (!b || b.length < 24) return null;
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), type: 'png' };
  if (b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8), type: 'gif' };
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const k = b.toString('latin1', 12, 16);
    if (k === 'VP8 ' && b.length >= 30) return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, type: 'webp' };
    if (k === 'VP8L' && b.length >= 25) { const n = b.readUInt32LE(21); return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1, type: 'webp' }; }
    if (k === 'VP8X' && b.length >= 30) return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3), type: 'webp' };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), type: 'jpeg' };
      i += 2 + len;
    }
  }
  return null;
}

/* ---------- 缩图工具：Python Pillow → ImageMagick → ffmpeg（都没有就不出图，页面用类别卡片） ---------- */
/* 子进程在一个空的临时目录里运行：python -c 会把当前目录加进模块搜索路径，不能是项目或下载目录 */
let RUN_DIR = '';
const runDir = () => { if (!RUN_DIR || !fs.existsSync(RUN_DIR)) RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aisecsight-thumbs-')); return RUN_DIR; };
/* 时限自己计（2026-12-26 PF1226c）：采集进程发布时会连续计算十几秒以上，execFile 自带的 timeout 一恢复就先触发，把早已答完的子进程当成超时，
   启动时误判「没有缩图工具」。这里到点后先等 GRACE_MS，让已经到了的结果先处理，还没答完才终止 */
const GRACE_MS = 1500;
const run = (cmd, args, ms) => new Promise(resolve => {
  let t = null;
  const child = execFile(cmd, args, { cwd: runDir(), windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => { clearTimeout(t); resolve({ err, out: String(stdout || ''), errOut: String(stderr || '') }); });
  t = setTimeout(() => { t = setTimeout(() => child.kill(), GRACE_MS); }, ms || 20000);
});
const PY = [
  'import sys, io',
  'from PIL import Image, ImageOps',
  'Image.MAX_IMAGE_PIXELS = 40000000',
  'src, dst, W, H, maxb = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])',
  'pad = len(sys.argv) > 6 and sys.argv[6] == "pad"',
  'im = Image.open(src); w0, h0 = im.size',
  'im = ImageOps.exif_transpose(im)',
  'if im.mode != "RGB":',
  '    im = im.convert("RGBA"); bg = Image.new("RGB", im.size, (255, 255, 255)); bg.paste(im, mask=im.split()[3]); im = bg',
  /* 色调：原图灰度里近白（≥235）与中间调（111–234）各占多少；白底文字截图、图表几乎只有白底和深色笔画，中间调很少（见 textLike） */
  'hist = im.convert("L").histogram(); tot = float(sum(hist)) or 1.0',
  'white = sum(hist[235:]) / tot; mid = sum(hist[111:235]) / tot',
  'im = ImageOps.pad(im, (W, H), Image.LANCZOS, color=(255, 255, 255)) if pad else ImageOps.fit(im, (W, H), Image.LANCZOS, centering=(0.5, 0.4))',
  'for q in (76, 70, 62, 54, 46, 38):',
  '    b = io.BytesIO(); im.save(b, "JPEG", quality=q, optimize=True, progressive=True)',
  '    if b.tell() <= maxb: break',
  'open(dst, "wb").write(b.getvalue())',
  'print(w0, h0, b.tell(), q, "%.3f" % white, "%.3f" % mid)',
].join('\n');
/* 白底文字截图或图表：近白 ≥ 60% 且中间调 ≤ 20%。校准：推文截图、发布页截图白 66–89%、中间调 ≤ 8%；
   柱状图同样（缩成 240×136 也看不清）；在用的 14 张新闻照片 / 插图白都 < 10%。图解（pad，openai.com 正文图解）不受此限 */
const TONE_V = 1;
const textLike = t => !!t && t.white >= 0.6 && t.mid <= 0.2;
const DIM = [W, H, MAX_BYTES];
let TOOL;   // 检测结果的 Promise：没有工具 → null；有 → { kind, cmd }
/* 存 Promise，不存半成品（2026-12-26 PF1226b）：原来先记「没有」再检测，重启时头像与配图升级同时来问，后问的读到「没有」，配图升级白跑一轮 */
const TOOL_RETRY_MS = 5 * 60e3;   // 没检测到也不一直记着：过 5 分钟再有人问就重新检测
let TOOL_AT = 0;
const detectTool = () => {
  if (TOOL && !(TOOL_AT && Date.now() - TOOL_AT >= TOOL_RETRY_MS)) return TOOL;
  TOOL_AT = 0;
  return TOOL = detectTool0().then(t => { if (!t) TOOL_AT = Date.now(); return t; });
};
async function detectTool0() {
  let TOOL = null;
  if (process.env.THUMBS_TOOL === 'off') return TOOL;
  for (const cmd of ['python3', 'python']) {
    const r = await run(cmd, ['-E', '-c', 'import PIL; print(PIL.__version__)'], 10000);
    if (!r.err && /^\d/.test(r.out.trim())) { TOOL = { kind: 'pillow', cmd, ver: r.out.trim() }; return TOOL; }
  }
  for (const cmd of ['magick', 'convert']) {
    if (cmd === 'convert' && process.platform === 'win32') continue;   // Windows 的 convert 是磁盘转换命令
    const r = await run(cmd, ['-version'], 10000);
    if (!r.err && /ImageMagick/i.test(r.out)) { TOOL = { kind: 'magick', cmd }; return TOOL; }
  }
  const f = await run('ffmpeg', ['-version'], 10000);
  if (!f.err && /ffmpeg version/i.test(f.out)) TOOL = { kind: 'ffmpeg', cmd: 'ffmpeg' };
  return TOOL;
}
/** 原图文件 → W×H 的 JPEG，返回 { bytes } 或抛错。照片居中偏上裁切；pad（图解）整张缩进去、四周补白，不裁掉字。dim：[宽, 高, 上限字节]，不给 = 新闻配图的尺寸（头像用 200×200） */
async function resize(src, dst, pad, dim) {
  const [W, H, MAX_BYTES] = dim || DIM;
  const t = await detectTool();
  if (!t) throw new Error('服务器上没有缩图工具');
  if (t.kind === 'pillow') {
    const r = await run(t.cmd, ['-E', '-c', PY, src, dst, String(W), String(H), String(MAX_BYTES), pad ? 'pad' : 'fit']);
    if (r.err) throw new Error('缩图失败：' + (r.errOut.trim().split('\n').pop() || r.err.message).slice(0, 120));
    const f = r.out.trim().split(/\s+/);
    if (f.length >= 6) return { bytes: fs.statSync(dst).size, tone: { white: +f[4], mid: +f[5] } };
  } else if (t.kind === 'magick') {
    const r = await run(t.cmd, [src + '[0]', '-auto-orient', '-thumbnail', W + 'x' + H + (pad ? '' : '^'), '-gravity', 'center', '-background', 'white', '-extent', W + 'x' + H, '-strip',
      '-background', 'white', '-flatten', '-define', 'jpeg:extent=' + Math.floor(MAX_BYTES / 1024) + 'kb', 'jpg:' + dst]);
    if (r.err) throw new Error('缩图失败：' + r.errOut.trim().slice(0, 120));
  } else {
    for (const q of [4, 7, 11, 16]) {
      const vf = pad ? 'scale=' + W + ':' + H + ':force_original_aspect_ratio=decrease,pad=' + W + ':' + H + ':(ow-iw)/2:(oh-ih)/2:white'
        : 'scale=' + W + ':' + H + ':force_original_aspect_ratio=increase,crop=' + W + ':' + H;
      const r = await run(t.cmd, ['-nostdin', '-y', '-loglevel', 'error', '-i', src, '-frames:v', '1', '-vf', vf, '-q:v', String(q), dst]);
      if (r.err) throw new Error('缩图失败：' + r.errOut.trim().slice(0, 120));
      if (fs.statSync(dst).size <= MAX_BYTES) break;
    }
  }
  return { bytes: fs.statSync(dst).size };
}

/* ---------- 以前存的小图换成大图（2026-12-26 PF1226）---------- */
const UP_PER_ROUND = 12;
const upTodo = meta => Object.entries(meta.imgs).filter(([, r]) => r && r.file && r.px !== W).sort((a, b) => String(b[1].at || '').localeCompare(String(a[1].at || '')));   // 新取的图先换：页面上正在用的多是这些
/** 有没有要换的（同步，采集进程每轮问一次） */
function upgradePending() { const m = store.readJSON(META, null); return !!(m && m.imgs && upTodo(m).length); }
/** 每轮重取几张：文件名、选哪张图、屏蔽规则都不变，只把文件换成大尺寸；失败的保留原图，不再重试（以后随正常流程更新） */
async function upgrade0() {
  const tool = await detectTool(), meta = loadMeta(), todo = upTodo(meta), res = { left: Math.max(0, todo.length - UP_PER_ROUND), tried: 0, ok: 0 };
  if (!tool) return res;
  const get = async ([img, rec]) => {
    const fm = meta.files[rec.file], out = path.join(DIR, rec.file); let tmp = '';
    rec.px = W; res.tried++;
    if (!fm || !fs.existsSync(out) || isBlocked(img, fm.page)) return;
    try {
      const r = await safeGet(img, { maxBytes: SRC_MAX, headers: { Accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.9' } });
      if (r.status !== 200 || !sizeOf(r.body)) throw new Error('HTTP ' + r.status);
      tmp = path.join(os.tmpdir(), 'aisecsight-thumb-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
      fs.writeFileSync(tmp, r.body);
      const z = await resize(tmp, out + '.part', hostIn(hostOf(fm.page), CARD_HOSTS));
      fs.renameSync(out + '.part', out); rec.bytes = z.bytes; res.ok++;
    } catch (e) { rec.pxErr = String(e && e.message || e).slice(0, 80); }
    finally { if (tmp) try { fs.unlinkSync(tmp); } catch (e) { /* 已删 */ } }
  };
  const q = todo.slice(0, UP_PER_ROUND);
  await Promise.all([0, 1, 2].map(async () => { while (q.length) await get(q.shift()); }));
  store.writeJSON(META, meta);
  return res;
}
const upgrade = () => serial(upgrade0);

/* ---------- 取图 ---------- */
const loadMeta = () => { const m = store.readJSON(META, null) || {}; ['pages', 'bodies', 'imgs', 'files', 'seen', 'urls'].forEach(k => { if (!m[k] || typeof m[k] !== 'object') m[k] = {}; }); return m; };
/* 同一进程里的取图任务排队执行（周报配图、首页头条配图都读写 state/thumbs.json） */
let CHAIN = Promise.resolve();
const serial = fn => { const p = CHAIN.then(fn, fn); CHAIN = p.catch(() => {}); return p; };
const retryable = rec => rec && rec.status === 'error' && (rec.tries || 0) < MAX_TRIES && Date.now() - new Date(rec.at).getTime() >= RETRY_MS;
const blockedStatus = s => [401, 403, 451].includes(s);

/** 原文页的 og:image、网站名与图片署名：条目上已有（enrich 记下的，含 imgCredit）就用；否则请求一次原文页（缓存在 meta.pages；2026-11-05 前缓存的没有 credit，重取一次） */
async function pageInfo(url, item, meta) {
  if (item && item.ogImage && item.imgCredit != null && item.imgCreditV === CREDIT_V) return { image: item.ogImage, site: item.siteName || '', credit: item.imgCredit };
  const rec = meta.pages[url];
  if (rec && !retryable(rec) && (rec.status !== 'ok' || rec.creditV === CREDIT_V)) return rec;   // 署名规则改过的重新读
  const o = { at: new Date().toISOString(), tries: ((rec && rec.tries) || 0) + 1 };
  try {
    const r = await safeGet(url, { maxBytes: 3 * 1024 * 1024, headers: { Accept: 'text/html,application/xhtml+xml' } });
    if (blockedStatus(r.status)) o.status = 'blocked';
    else if (r.status === 429 || r.status >= 500) o.status = 'error';
    else if (r.status !== 200) o.status = 'none';
    else { Object.assign(o, pageMeta(r.text(), url)); o.status = o.image ? 'ok' : 'none'; }
    if (o.status !== 'ok' && r.status !== 200) o.err = 'HTTP ' + r.status;
  } catch (e) { o.status = /内网|协议/.test(e.message) ? 'none' : 'error'; o.err = String(e.message || e).slice(0, 80); }
  meta.pages[url] = o;
  if (item && o.image) { item.ogImage = o.image; if (o.site) item.siteName = o.site; item.imgCredit = o.credit || ''; item.imgCreditV = CREDIT_V; }
  return o;
}

/** 字卡网站（CARD_HOSTS）：请求一次原文页，找正文第一张图解（缓存在 meta.bodies） */
async function bodyInfo(url, meta) {
  const rec = meta.bodies[url];
  /* 取图规则（RULES）改过就重新解析原文页：2026-11-06 规则 9、10 上线后这里仍沿用旧结果（GPT-6 Cyber 又配回 GPT-Image 2.6 的推荐卡片），
     只看署名版本（CREDIT_V）不够 */
  if (rec && rec.rules === RULES && !retryable(rec) && (rec.status !== 'ok' || rec.creditV === CREDIT_V)) return rec;
  const o = { at: new Date().toISOString(), tries: ((rec && rec.tries) || 0) + 1, rules: RULES };
  try {
    const r = await safeGet(url, { maxBytes: 3 * 1024 * 1024, headers: { Accept: 'text/html,application/xhtml+xml' } });
    if (blockedStatus(r.status)) { o.status = 'blocked'; o.why = '原文页拒绝访问'; }
    else if (r.status === 429 || r.status >= 500) { o.status = 'error'; o.why = '原文页取不到（HTTP ' + r.status + '）'; }
    else if (r.status !== 200) { o.status = 'none'; o.why = '原文页取不到（HTTP ' + r.status + '）'; }
    else { const html = r.text(), b = bodyImage(html, url), pm = pageMeta(html, url); Object.assign(o, b, { site: pm.site, credit: pm.credit, creditV: pm.creditV }); o.status = b.image ? 'ok' : 'none'; }
  } catch (e) { o.status = /内网|协议/.test(e.message) ? 'none' : 'error'; o.why = '原文页取不到（' + String(e.message || e).slice(0, 60) + '）'; }
  meta.bodies[url] = o;
  return o;
}

/** 下载并缩小一张图 → meta.imgs[img] = { file } 或 { reason }。pad：图解，整张缩进去不裁切 */
async function fetchImage(img, pageUrl, meta, pad) {
  const rec = meta.imgs[img];
  /* 已下载的图在加色调判断（TONE_V）之前缓存的，要重下一次量色调，不然已经在用的文字截图会一直沿用（只有 Pillow 量得了） */
  const tool = await detectTool();
  if (rec && (rec.file ? rec.toneV === TONE_V || !tool || tool.kind !== 'pillow' : !retryable(rec))) return rec;
  const o = { at: new Date().toISOString(), tries: ((rec && rec.tries) || 0) + 1, toneV: TONE_V, px: W };
  let tmp = '';
  try {
    const r = await safeGet(img, { maxBytes: SRC_MAX, headers: { Accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.9' } });
    const ct = String(r.headers['content-type'] || '').toLowerCase();
    if (blockedStatus(r.status)) { o.status = 'blocked'; o.reason = '原图拒绝访问（HTTP ' + r.status + '）'; }
    else if (r.status === 429 || r.status >= 500) { o.status = 'error'; o.reason = 'HTTP ' + r.status; }
    else if (r.status !== 200) { o.status = 'none'; o.reason = 'HTTP ' + r.status; }
    else if (!/^image\/(jpeg|jpg|pjpeg|png|webp|gif)\b/.test(ct)) { o.status = 'none'; o.reason = '不是可用的图片类型（' + (ct.split(';')[0] || '未声明') + '）'; }
    else {
      const sz = sizeOf(r.body);
      if (!sz) { o.status = 'none'; o.reason = '读不出图片尺寸'; }
      else if (sz.w < MIN_W) { o.status = 'none'; o.reason = '原图太小（宽 ' + sz.w + '）'; }
      else {
        tmp = path.join(os.tmpdir(), 'aisecsight-thumb-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
        fs.writeFileSync(tmp, r.body);
        fs.mkdirSync(DIR, { recursive: true });
        const name = fileOf(img), out = path.join(DIR, name), part = out + '.part';
        const z = await resize(tmp, part, pad);
        if (z.tone) o.tone = z.tone;
        if (!pad && textLike(z.tone)) {                   // 白底文字截图或图表：不用（图解 pad 除外）
          try { fs.unlinkSync(part); } catch (e) { /* 已删 */ }
          Object.assign(o, { status: 'none', reason: '图片以白底文字或图表为主（截图）' });
          delete meta.files[name];                        // 之前用过的同一张不再对外提供（页面上的引用按新规则重算后撤掉）
        } else {
          fs.renameSync(part, out);
          Object.assign(o, { status: 'ok', file: name, w: sz.w, h: sz.h, bytes: z.bytes });
          meta.files[name] = { img, page: pageUrl };
        }
      }
    }
  } catch (e) {
    o.status = /没有缩图工具/.test(e.message) ? 'notool' : /内网|协议/.test(e.message) ? 'none' : 'error';
    o.reason = String(e.message || e).slice(0, 120);
  } finally { if (tmp) try { fs.unlinkSync(tmp); } catch (e) { /* 已删 */ } }
  if (o.status === 'notool') return o;   // 不缓存：装好工具后下次就能出图
  /* 为量色调重下已在用的图，却没下成（网络、对方拒绝）：沿用原来的图，不因为重查把能用的图弄丢 */
  if (rec && rec.file && !o.tone && o.status !== 'ok' && fs.existsSync(path.join(DIR, rec.file))) { rec.toneV = TONE_V; meta.imgs[img] = rec; return rec; }
  meta.imgs[img] = o;
  return o;
}

/** 同一网站有 ≥3 篇不同文章用同一张图：多半是网站 logo 或默认分享图 */
function sharedImage(img, url, itemsArr, meta) {
  const h = hostOf(url), urls = new Set();
  for (const it of itemsArr) if (it.ogImage === img && hostOf(it.url) === h) urls.add(it.url);
  for (const [u, p] of Object.entries(meta.pages)) if (p.image === img && hostOf(u) === h) urls.add(u);
  return urls.size >= 3;
}

/**
 * 一条报道的配图：{ src:'/data/thumbs/x.jpg', by:'图的来源网站' } 或 { reason }（页面显示类别卡片）
 * @param e      { url, title }
 * @param ctx    { meta, byUrl: Map(url→条目), itemsArr }
 */
async function thumbFor(e, ctx) {
  const t = await thumbFor0(e, ctx);
  if (e.url) ctx.meta.urls[e.url] = Object.assign({ at: new Date().toISOString(), rules: RULES }, t);
  return t;
}
async function thumbFor0(e, ctx) {
  const url = e.url, item = ctx.byUrl.get(url) || null, h = hostOf(url);
  if (!/^https?:\/\//.test(url || '')) return { reason: '没有原文地址' };
  if (hostIn(h, WIRE_HOSTS)) return { reason: '通讯社网站或分享图是 logo', by: siteName(url, item && item.siteName) };
  if (hostIn(h, NOIMG_HOSTS)) return { reason: '不取图的网站（微信图床防盗链 / Google News 跳转页是 logo）', by: siteName(url, item && item.siteName) };
  if (hostIn(h, CARD_HOSTS)) {   // 分享图是标题字卡：改用正文第一张图解，没有就不放图
    const b = await bodyInfo(url, ctx.meta), by = siteName(url, b.site || (item && item.siteName));
    if (!b.image) return { reason: '分享图是标题字卡，' + (b.why || '正文没有可用的图解'), by };
    if (b.credit) return { reason: '图片署名是图库、通讯社或 CC 协议（' + String(b.credit).slice(0, 60) + '）', by };
    if (isBlocked(b.image, url)) return { reason: '站长已屏蔽', by };
    const r = await fetchImage(b.image, url, ctx.meta, true);
    if (!r.file || !fs.existsSync(path.join(DIR, r.file))) return { reason: r.reason || '下载失败', by };
    return { src: '/data/thumbs/' + r.file, by };
  }
  const p = await pageInfo(url, item, ctx.meta);
  const by = siteName(url, p.site || (item && item.siteName));
  if (!p.image && p.status !== 'blocked' && hostIn(h, BODY_HOSTS)) {   // 没有分享图：改取正文第一张图
    const b = await bodyInfo(url, ctx.meta);
    if (!b.image) return { reason: '原文页没有分享图，' + (b.why || '正文没有可用的图'), by };
    if (b.credit) return { reason: '图片署名是图库、通讯社或 CC 协议（' + String(b.credit).slice(0, 60) + '）', by };
    if (STOCK_RE.test(b.image) || LOGO_RE.test(b.image)) return { reason: '图库图片或 logo', by };
    if (isBlocked(b.image, url)) return { reason: '站长已屏蔽', by };
    const r = await fetchImage(b.image, url, ctx.meta, false);
    if (!r.file || !fs.existsSync(path.join(DIR, r.file))) return { reason: r.reason || '下载失败', by };
    return { src: '/data/thumbs/' + r.file, by };
  }
  if (!p.image) return { reason: p.status === 'blocked' ? '原文页拒绝访问' : p.err ? '原文页取不到（' + p.err + '）' : '原文页没有分享图', by };
  const img = p.image;
  if (STOCK_RE.test(img)) return { reason: '图库图片', by };
  if (LOGO_RE.test(img)) return { reason: '网站 logo 或默认图', by };
  if (hostIn(hostOf(img), WIRE_HOSTS)) return { reason: '通讯社网站或分享图是 logo', by };
  if (hostIn(hostOf(img), NOIMG_HOSTS)) return { reason: '不取图的图床（微信图床防盗链）', by };
  if (p.credit) return { reason: '图片署名是图库、通讯社或 CC 协议（' + String(p.credit).slice(0, 60) + '）', by };
  if (isBlocked(img, url)) return { reason: '站长已屏蔽', by };
  if (sharedImage(img, url, ctx.itemsArr, ctx.meta)) return { reason: '同一网站多篇文章共用的图（logo 或默认图）', by };
  const r = await fetchImage(img, url, ctx.meta);
  if (!r.file || !fs.existsSync(path.join(DIR, r.file))) return { reason: r.reason || '下载失败', by };
  return { src: '/data/thumbs/' + r.file, by };
}

/* 各期每周要点 */
const DIGEST_DIR = path.join(store.DATA_DIR, 'digest');
/* 每周要点的配图规则：取图规则 + 借图（b1 = 2026-11-27 原文没图时借官方原文、同一件事其他报道的图）。只改这里的后缀不让今日看点、大事记的缓存作废 */
const WEEKLY_RULES = RULES + '-b1';
/** 一条每周要点的借图候选：官方原文（off）→ 同一件事的其他报道（others），去掉原文自己和重复的 */
const leadCands = e => [e.off && e.off.url].concat(((e && e.others) || []).map(o => Array.isArray(o) ? o[1] : o && o.url))
  .filter((u, i, a) => /^https?:\/\//.test(u || '') && u !== e.url && a.indexOf(u) === i);
const issueIds = () => { try { return fs.readdirSync(DIGEST_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 10)).sort().reverse(); } catch (e) { return []; } };

/**
 * 给每周要点「本周几件事」配图（就地写回各期 JSON 的 lead[i].img = { src, by, page?（借别家报道的图时那篇的网址）}；不用图时删掉 img、写 imgNo 原因）。
 * @param items  条目库 Map（取 enrich 记下的 ogImage；新取到的也写回条目）
 * @param opts   { ids: 只处理这几期（默认最近 4 期，其余期只按屏蔽名单去掉图）, log }
 */
function runWeekly(items, opts) { return serial(() => runWeekly0(items, opts)); }
async function runWeekly0(items, opts) {
  opts = opts || {};
  const meta = loadMeta(), itemsArr = items ? [...items.values()] : [];
  const byUrl = new Map(itemsArr.filter(it => it.url).map(it => [it.url, it]));
  const ctx = { meta, byUrl, itemsArr };
  const all = issueIds(), want = new Set(opts.ids || all.slice(0, 4));
  const res = { issues: 0, img: 0, card: 0, tool: (await detectTool()) || null };
  for (const id of all) {
    const f = path.join(DIGEST_DIR, id + '.json'), d = store.readJSON(f, null);
    if (!d || !Array.isArray(d.lead)) continue;
    let changed = false;
    for (const e of d.lead) {
      const before = JSON.stringify([e.img, e.imgNo]);
      if (want.has(id)) {
        const t = await thumbFor(e, ctx);
        if (t.by) e.site = t.by;
        /* 原文没有可用的图：按官方原文 → 同一件事的其他报道（digest leadAlt 写的 others，官方 / 机构在前）借图；
           借来的图记 page，页面图注写那家网站、点图打开那篇；e.site 仍是原文网站（类别卡片用） */
        let got = t.src ? { src: t.src, by: t.by } : null;
        if (!got) for (const u of leadCands(e)) {
          const b = await thumbFor({ url: u, title: e.title }, ctx);
          if (b.src) { got = { src: b.src, by: b.by, page: u }; break; }
        }
        if (got) { e.img = got; delete e.imgNo; res.img++; }
        else { delete e.img; e.imgNo = t.reason; res.card++; }
      } else if (e.img) {
        const name = String(e.img.src || '').split('/').pop(), fm = meta.files[name];
        if (!fm || isBlocked(fm.img, fm.page) || !fs.existsSync(path.join(DIR, name))) { delete e.img; e.imgNo = '站长已屏蔽或文件已清理'; }
      }
      if (JSON.stringify([e.img, e.imgNo]) !== before) changed = true;
    }
    if (want.has(id)) { res.issues++; if (d.thumbRules !== WEEKLY_RULES) { d.thumbRules = WEEKLY_RULES; changed = true; } }   // 按哪版取图规则配的图（weeklyStale 用）
    if (changed) store.writeJSON(f, d);
  }
  res.cleaned = cleanup(meta);
  store.writeJSON(META, meta);
  return res;
}

/* ---------- 首页今日看点：5 条热点按名次找，第一条有可用图的配一张（页面电脑宽屏上只放这一张）；找到就停，后面的不取 ---------- */
const DAILY_FILE = path.join(store.DATA_DIR, 'daily.json');
const DAILY_RETRY_MS = 6 * 3600e3;   // 网络类失败 6 小时后再试（被过滤、被屏蔽、原文没有图的不再试）
const RETRY_RE = /下载失败|HTTP 5|HTTP 429|超时|ECONN|ENOTFOUND|EAI_AGAIN|网络/;
const dailyNeeds = (c, now) => !c || c.rules !== RULES || (!c.src && RETRY_RE.test(c.reason || '') && now - new Date(c.at).getTime() > DAILY_RETRY_MS);   // 规则改过的结果作废重算
const usableSrc = c => { if (!c || !c.src) return false; const name = c.src.split('/').pop(); return fileAllowed(name) && fs.existsSync(path.join(DIR, name)); };
/**
 * 按名次看已有的配图结果：第一条「有可用图」的序号（index），或排在它前面还有没取过的（pending：要等 runDaily）。
 * @param hot   热点 [{ url }]
 * @param urls  配图结果（state/thumbs.json 的 urls）
 */
/** 一条热点的取图候选：自己的原文在前，再是同一件事的其他报道（daily.js 写的 others：[来源名, 链接]） */
const hotCands = h => [h.url].concat(((h && h.others) || []).map(o => Array.isArray(o) ? o[1] : null))
  .filter((u, i, a) => /^https?:\/\//.test(u || '') && a.indexOf(u) === i);
/** 配图写进 daily.json 的样子：借的是其他报道的图时记下那篇的链接（page），页面点图跳那篇、图上写它的网站名 */
const hotImg = (c, u, h) => Object.assign({ src: c.src, by: c.by }, u !== h.url ? { page: u } : {});
function dailyPick(hot, urls) {
  const now = Date.now();
  for (let i = 0; i < (hot || []).length; i++) {
    const h = hot[i];
    if (!h || !h.url) continue;
    for (const u of hotCands(h)) {                     // 这条自己没图，先借同一件事其他报道的图，再往下一条找
      const c = urls[u];
      if (dailyNeeds(c, now)) return { index: -1, pending: true };
      if (usableSrc(c)) return { index: i, img: hotImg(c, u, h), pending: false };
    }
  }
  return { index: -1, pending: false };
}
/** daily.js 发布时用：按名次第一条有可用图的 → { index, img }（前面还有没取过的就先不放，等 runDaily 取完） */
const dailyChoice = hot => dailyPick(hot, metaCached().urls);
/** 今日看点还要取图：按名次在第一张可用图之前，有热点还没有配图结果（或可重试的失败已过 6 小时） */
function dailyPending() {
  const d = store.readJSON(DAILY_FILE, null);
  return dailyPick((d && d.hot) || [], (store.readJSON(META, null) || {}).urls || {}).pending;
}
/**
 * 按名次给今日看点的热点取图，取到第一张可用的就停；写回 data/daily.json：只有这一条带 img（按链接对上，热点换了就不写，下次发布时 daily.js 从缓存里带上）。
 * @param items 条目库 Map
 * @returns { index（第几条有图，-1 = 都没有）, by, tried（这次实际取了几条） }
 */
function runDaily(items) { return serial(() => runDaily0(items)); }
async function runDaily0(items) {
  const d0 = store.readJSON(DAILY_FILE, null), hot = ((d0 && d0.hot) || []).filter(h => h && h.url);
  if (!hot.length) return null;
  const meta = loadMeta(), itemsArr = items ? [...items.values()] : [], now = Date.now();
  const ctx = { meta, byUrl: new Map(itemsArr.filter(it => it.url).map(it => [it.url, it])), itemsArr };
  const res = { index: -1, by: '', tried: 0 };
  let pick = null;
  outer: for (let i = 0; i < hot.length; i++) {
    for (const u of hotCands(hot[i])) {                // 自己的原文 → 同一件事的其他报道 → 下一条
      let t = meta.urls[u];
      if (dailyNeeds(t, now)) { t = await thumbFor({ url: u, title: hot[i].title }, ctx); res.tried++; }
      const name = t && t.src ? t.src.split('/').pop() : '', fm = name && meta.files[name];   // 用内存里的 meta：刚下载的图还没写盘
      if (fm && fs.existsSync(path.join(DIR, name)) && !isBlocked(fm.img, fm.page)) {
        pick = { url: hot[i].url, img: hotImg(t, u, hot[i]) }; res.index = i; res.by = t.by;
        meta.seen[name] = new Date().toISOString();
        break outer;
      }
    }
  }
  store.writeJSON(META, meta);
  const d = store.readJSON(DAILY_FILE, null);
  if (d && d.hot) {
    d.hot.forEach(h => { if (pick && h.url === pick.url) h.img = pick.img; else delete h.img; });
    store.writeJSON(DAILY_FILE, d);
  }
  return res;
}

/* ---------- 大事记详情：每起事件按来源（src）顺序找第一条有可用图的，写 data/incident-thumbs.json（页面打开详情时读） ---------- */
const INC_FILE = path.join(store.DATA_DIR, 'incident-thumbs.json');
const PAGE_FILE = path.join(store.ROOT, 'ai-law-explorer.html');
const pageStamp = () => { try { return Math.floor(fs.statSync(PAGE_FILE).mtimeMs); } catch (e) { return 0; } };
/** 页面文件（INCIDENTS 在里面）改过、或还没生成过：要跑 runIncidents */
/** 每周要点最近一期的配图是按旧规则配的：部署改了规则后不等每天 05:40 的任务，采集进程马上重配最近 4 期 */
function weeklyStale() { const id = issueIds()[0]; if (!id) return false; const d = store.readJSON(path.join(DIGEST_DIR, id + '.json'), null); return !!(d && Array.isArray(d.lead) && d.lead.length && d.thumbRules !== WEEKLY_RULES); }
function incidentsStale() { const d = store.readJSON(INC_FILE, null); return !d || d.page !== pageStamp() || d.rules !== RULES; }
/**
 * @param items 条目库 Map
 * @returns { incidents, img, tried }
 */
function runIncidents(items) { return serial(() => runIncidents0(items)); }
async function runIncidents0(items) {
  const stamp = pageStamp(), L = require('./api').loadLaws(PAGE_FILE), inc = L.incidents || [], ids = require('./seo').incidentIds(inc);
  const meta = loadMeta(), itemsArr = items ? [...items.values()] : [], now = Date.now();
  const ctx = { meta, byUrl: new Map(itemsArr.filter(it => it.url).map(it => [it.url, it])), itemsArr };
  const out = {}, res = { incidents: inc.length, img: 0, tried: 0 };
  for (let k = 0; k < inc.length; k++) {
    for (const s of inc[k].src || []) {
      if (!/^https?:\/\//.test(s.u || '')) continue;
      if (hostIn(hostOf(s.u), WIRE_HOSTS)) continue;   // 名单后来才加的网站：缓存里已取到的图也不用
      let t = meta.urls[s.u];
      if (dailyNeeds(t, now)) { t = await thumbFor({ url: s.u, title: inc[k].t }, ctx); res.tried++; }
      const name = t && t.src ? t.src.split('/').pop() : '', fm = name && meta.files[name];
      if (fm && fs.existsSync(path.join(DIR, name)) && !isBlocked(fm.img, fm.page)) {
        out[ids[k]] = { src: t.src, by: siteName(s.u, t.by), url: s.u };   // 站名按当前名单重算（缓存里的是取图当时的）
        meta.seen[name] = new Date().toISOString(); res.img++;
        break;
      }
    }
  }
  store.writeJSON(META, meta);
  store.writeJSON(INC_FILE, { updated: new Date().toISOString(), page: stamp, rules: RULES, items: out });
  return res;
}

/* ---------- 安全动态「今日头条」配图----------
   头条由页面选（scxHeadline：今日看点里第一条安全 / 治理条目 → 近 24 小时推荐度最高 → 最新），服务器不重算那套规则，
   而是给「可能当头条」的一小批条目都按同样的取图规则找图，写 data/safety-thumbs.json（{ items: { 网址: { src, by, page? } } }），
   页面按头条的任一网址查；没查到就不配图。候选：今日看点里与安全动态 / 治理动态对得上的热点（自己的原文 → 同一件事的其他报道 → 条目自己记的另有报道，最多 8 个网址），
   近 24 小时推荐度前 3 的安全条目与治理条目、最新 2 条安全条目（自己的原文 → 另有报道，最多 4 个网址）。 */
const SAFETY_THUMB_FILE = path.join(store.DATA_DIR, 'safety-thumbs.json');
function safetyCands() {
  const rd = f => ((store.readJSON(path.join(store.DATA_DIR, f), null) || {}).items) || [];
  const safety = rd('model-safety-data.json'), news = rd('ai-news-data.json');
  const urlsOf = it => [it.url].concat((it.also || []).map(a => a && a.url)).filter(u => /^https?:\/\//.test(u || ''));
  const known = new Map(); safety.concat(news).forEach(it => urlsOf(it).forEach(u => { if (!known.has(u)) known.set(u, it); }));
  const out = [], firsts = new Set(), add = (keys, cands) => { cands = cands.filter((u, i, a) => a.indexOf(u) === i); if (cands.length && !firsts.has(cands[0])) firsts.add(cands[0]) && out.push({ keys: [...new Set(keys.concat(cands))], cands }); };
  const d = store.readJSON(DAILY_FILE, null);
  ((d && d.hot) || []).forEach(h => {
    if (!h || !h.url) return;
    const keys = [h.url, h.link && h.link.url].concat((h.others || []).map(o => Array.isArray(o) ? o[1] : null)).filter(Boolean);
    const hit = keys.map(u => known.get(u)).find(Boolean);   // 今日看点的「其他报道」与条目自己记的另有报道不一定一样：两边都找（2026-11-27）
    if (hit) add(keys.concat(urlsOf(hit)), [...new Set(hotCands(h).concat(urlsOf(hit)))].slice(0, 8));
  });
  const cut = Date.now() - 864e5, ts = it => new Date(it.date).getTime() || 0, byScore = (a, b) => ((b.score || 0) - (a.score || 0)) || (ts(b) - ts(a));
  const recent = a => a.filter(it => ts(it) >= cut).sort(byScore).slice(0, 3);
  /* 英文版头条从近两天里选（EN0102）：再加近两天推荐度前 6 的安全条目、前 3 的治理条目 */
  const two = (a, n) => a.filter(it => ts(it) >= Date.now() - 2 * 864e5).sort(byScore).slice(0, n);
  recent(safety).concat(recent(news), two(safety, 6), two(news, 3), safety.slice().sort((a, b) => ts(b) - ts(a)).slice(0, 2))
    .forEach(it => add(urlsOf(it), urlsOf(it).slice(0, 4)));
  return out;
}
/** 只看缓存：每个候选的配图（第一张可用的），以及有没有还没取过的（pending） */
function safetyPick(urls) {
  const now = Date.now(), items = {};
  let pending = false;
  for (const c of safetyCands()) {
    for (const u of c.cands) {
      const t = urls[u];
      if (dailyNeeds(t, now)) { pending = true; break; }
      if (usableSrc(t)) { const img = Object.assign({ src: t.src, by: t.by }, u !== c.cands[0] ? { page: u } : {}); c.keys.forEach(k => { if (!items[k]) items[k] = img; }); break; }
    }
  }
  /* 取过图的就留着（2027-01-01 TK0101）：条目还在页面上，就不因为掉出上面的候选名单而没了图。只查缓存，不多取网址 */
  const rd = f => ((store.readJSON(path.join(store.DATA_DIR, f), null) || {}).items) || [];
  for (const it of rd('model-safety-data.json').concat(rd('ai-news-data.json'))) {
    if (!it || items[it.url] || !(new Date(it.date).getTime() >= now - 7 * 864e5)) continue;
    const keys = [it.url].concat((it.also || []).map(a => a && a.url)).filter(u => /^https?:\/\//.test(u || '')), u = keys.slice(0, 4).find(k => urls[k] && usableSrc(urls[k]));
    if (u) { const img = Object.assign({ src: urls[u].src, by: urls[u].by }, u !== keys[0] ? { page: u } : {}); keys.forEach(k => { if (!items[k]) items[k] = img; }); }
  }
  return { items, pending };
}
/** 采集进程每次发布后看一眼：有候选还没取过图，或文件与缓存算出的不一样（头条候选换了、图被屏蔽、规则改了）→ 要跑 runSafety */
function safetyPending() {
  const p = safetyPick((store.readJSON(META, null) || {}).urls || {}), f = store.readJSON(SAFETY_THUMB_FILE, null);
  return p.pending || !f || f.rules !== RULES || JSON.stringify(f.items || {}) !== JSON.stringify(p.items);
}
function runSafety(items) { return serial(() => runSafety0(items)); }
async function runSafety0(items) {
  const meta = loadMeta(), itemsArr = items ? [...items.values()] : [], now = Date.now();
  const ctx = { meta, byUrl: new Map(itemsArr.filter(it => it.url).map(it => [it.url, it])), itemsArr };
  const res = { cands: 0, img: 0, tried: 0 };
  for (const c of safetyCands()) {
    res.cands++;
    for (const u of c.cands) {
      let t = meta.urls[u];
      if (dailyNeeds(t, now)) { t = await thumbFor({ url: u }, ctx); res.tried++; }
      const name = t && t.src ? t.src.split('/').pop() : '', fm = name && meta.files[name];
      if (fm && fs.existsSync(path.join(DIR, name)) && !isBlocked(fm.img, fm.page)) { meta.seen[name] = new Date().toISOString(); res.img++; break; }
    }
  }
  store.writeJSON(META, meta);
  FM.at = 0;   // 让 metaCached / usableSrc 读到刚写的缓存
  store.writeJSON(SAFETY_THUMB_FILE, { updated: new Date().toISOString(), rules: RULES, items: safetyPick(meta.urls).items });
  return res;
}

/** 清理：没被任何一期每周要点、也不在今日看点与大事记里的缩略图 30 天后删除；被屏蔽的立即删除（页面已在 runWeekly 里改成类别卡片） */
function cleanup(meta) {
  const used = new Set();
  for (const id of issueIds()) {
    const d = store.readJSON(path.join(DIGEST_DIR, id + '.json'), null);
    (d && d.lead || []).forEach(e => { if (e.img && e.img.src) used.add(String(e.img.src).split('/').pop()); });
  }
  const dy = store.readJSON(DAILY_FILE, null);
  ((dy && dy.hot) || []).forEach(e => { if (e.img && e.img.src) used.add(String(e.img.src).split('/').pop()); });
  const ic = store.readJSON(INC_FILE, null);
  Object.values((ic && ic.items) || {}).forEach(e => { if (e && e.src) used.add(String(e.src).split('/').pop()); });
  const sf = store.readJSON(SAFETY_THUMB_FILE, null);   // 安全动态今日头条（2026-11-27）
  Object.values((sf && sf.items) || {}).forEach(e => { if (e && e.src) used.add(String(e.src).split('/').pop()); });
  /* 配图结果缓存只留 60 天 */
  for (const [u, r] of Object.entries(meta.urls)) if (Date.now() - new Date(r.at).getTime() > 2 * KEEP_MS) delete meta.urls[u];
  let names = [];
  try { names = fs.readdirSync(DIR); } catch (e) { return 0; }
  const now = Date.now();
  let n = 0;
  for (const name of names) {
    const full = path.join(DIR, name);
    if (/\.part$/.test(name)) { try { if (now - fs.statSync(full).mtimeMs > 3600e3) fs.unlinkSync(full); } catch (e) { /* 忽略 */ } continue; }
    if (!FILE_RE.test(name)) continue;
    const fm = meta.files[name], blocked = !!fm && isBlocked(fm.img, fm.page);
    if (used.has(name) && !blocked) { meta.seen[name] = new Date(now).toISOString(); continue; }
    if (!meta.seen[name]) meta.seen[name] = new Date(now).toISOString();
    if (blocked || now - new Date(meta.seen[name]).getTime() > KEEP_MS) {
      try { fs.unlinkSync(full); n++; } catch (e) { continue; }
      delete meta.seen[name]; delete meta.files[name];
      for (const [img, r] of Object.entries(meta.imgs)) if (r.file === name) delete meta.imgs[img];   // 以后又要显示时重新下载
    }
  }
  return n;
}

const recentIssues = n => issueIds().slice(0, n);
module.exports = { run, upgrade, upgradePending, resize, safeGet, runWeekly, runDaily, runIncidents, runSafety, safetyPending, safetyPick, safetyCands, incidentsStale, weeklyStale, dailyPending, dailyChoice, dailyPick, cachedThumb, recentIssues, thumbFor, pageMeta, bodyImage, mainRegion, textLike, agencyCredit, AGENCY_RE, RULES, CARD_HOSTS, siteName, sizeOf, isPrivateIp, loadBlock, isBlocked, fileAllowed, detectTool, cleanup, DIR, META, BLOCK, WIRE_HOSTS, STOCK_RE };
