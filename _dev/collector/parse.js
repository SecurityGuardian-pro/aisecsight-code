/**
 * 把各类响应解析成统一的候选条目：{ url, title, summary, date, source, identity?, ...附加字段 }。
 * 另含入库前的清洗（垃圾站、AI 相关性）与条目身份（URL 归一化，参照 AIHOT lib/url.ts）。
 */
'use strict';
const { FetchError } = require('./http');

/* ================= 文本工具 ================= */
const TAG_RE = /<\/?[a-zA-Z!][^>]*>/g;
const NAMED = { ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', times: '×', deg: '°', euro: '€', pound: '£', yen: '¥', shy: '',
  rsaquo: '›', lsaquo: '‹', rarr: '→', larr: '←', thinsp: ' ', ensp: ' ', emsp: ' ', zwnj: '', zwj: '', lrm: '', rlm: '', sbquo: '‚', bdquo: '„', prime: '′', Prime: '″', frac12: '½', para: '¶', sect: '§' };   // rsaquo 等：2026-11-21 Hunton「Continue Reading &rsaquo;」
const codePoint = n => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
function decodeEntities(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&([a-z]+);/g, (m, k) => (k in NAMED ? NAMED[k] : m)).replace(/&#x([0-9a-f]+);/gi, (m, h) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, n) => codePoint(Number(n))).replace(/&amp;/g, '&');
}
/**
 * 去标签并解码实体。不少 RSS 把正文 HTML 转义后放进 <description>（&lt;a href=…&gt;），
 * 解码后标签才出现，所以“去标签 → 解码”反复做到不再变化（最多 3 轮，兼容双重转义）。
 */
function stripTags(s) {
  let t = String(s || '');
  for (let i = 0; i < 3; i++) {
    const n = decodeEntities(t.replace(TAG_RE, ' '));
    if (n === t) break;
    t = n;
  }
  return t.replace(TAG_RE, ' ').replace(/\s+/g, ' ').trim();
}
/** 去掉截断留下的残片：结尾半个标签（<font color="#6f…）或半个实体（&n…） */
function dropTruncatedTail(s) {
  return String(s || '').replace(/<\/?([a-zA-Z][^>]*)?…$/, '…').replace(/&[#a-z0-9]{0,8}…$/i, '…').replace(/^\s*…$/, '').trim();
}
const echoKey = s => String(s || '').replace(/…$/, '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
/**
 * 摘要只是标题的复读（Google News 的 description = “标题 + 媒体名”）时返回空串，避免页面重复显示。
 */
function dropTitleEcho(summary, title) {
  const s = echoKey(summary), t = echoKey(title);
  if (!s || !t) return summary;
  if (s.startsWith(t) && s.length - t.length <= 40) return '';
  if (s.length >= 8 && t.startsWith(s)) return '';
  return summary;
}
/** 摘要清洗：去标签/实体、去截断残片、去标题复读、去「继续阅读」尾巴。入库与旧数据迁移共用，结果幂等。
 *  keepTail：库里旧条目读入时（store.loadItems）不去尾巴——去了摘要就变，和译文缓存的哈希对不上，要重译；旧条目的尾巴在发布时去 */
function cleanSummary(raw, title, keepTail) {
  /* 行内标签替换成的空格夹在两个汉字/全角标点之间时去掉（<span>智能体系统</span> 安全 → 智能体系统安全） */
  const s = stripTags(raw).replace(/([　-〿㐀-鿿＀-￯])\s+(?=[　-〿㐀-鿿＀-￯])/g, '$1');
  return dropTitleEcho(keepTail ? dropTruncatedTail(s) : dropReadMore(dropTruncatedTail(s)), title);
}
/** 解码残留的 HTML 实体（不去标签）：双重转义的（&amp;rsaquo;）反复解到不再变化。发布时给标题、摘要、译文兜底用 */
function decodeText(s) {
  let t = String(s || '');
  for (let i = 0; i < 3 && /&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]{1,7});/i.test(t); i++) { const n = decodeEntities(t); if (n === t) break; t = n; }
  return t;
}
/* 「继续阅读」类链接文字。
   只认摘要结尾：英文要在句末之后（或首字母大写、后面只跟箭头、省略号），中文要在标点之后；后面跟着的 » › → > 和实体一并去掉。
   RM_ZH_TR 是这些英文尾巴的中文译法（「更多详情请参阅我在……博客上发表的文章」），只在原文确有英文尾巴时用于译文，免得误删中文原文 */
const RM_ARROWS = '(?:\\s*(?:[»›→>]|>>|&(?:raquo|rsaquo|rarr|gt);))*';
const RM_EN = new RegExp('(^|[.!?…"”’)\\]]\\s+)[\\[(]?(?:continue reading|read more|read the full (?:article|story|post|report|piece)|keep reading)\\b[^.!?\\n]{0,80}?(?:\\.{3}|[.…])?' + RM_ARROWS + '\\s*[\\])]?\\s*$', 'i');
const RM_EN_BARE = new RegExp('\\s+[\\[(]?(?:Continue [Rr]eading|Read [Mm]ore|Keep [Rr]eading|READ MORE|CONTINUE READING)\\s*(?:\\.{3}|…)?' + RM_ARROWS + '\\s*[\\])]?\\s*$');
const RM_ZH = new RegExp('(^|[，,。！？；;…\\s])[\\[(（【]?(?:点击)?(?:继续阅读|阅读全文|查看原文|阅读原文|查看全文|阅读更多|点击阅读[^。！？\\n]{0,10})\\s*(?:>>|》》)?[。.…]*' + RM_ARROWS + '\\s*[\\])）】]?\\s*$');
const RM_ZH_TR = new RegExp('(^|[，,。！？；;…\\s])(?:(?:欲知|如需了解|如需)?更多(?:详情|信息|内容)?[，,]?请(?:参阅|参见|查看|阅读|访问)[^。！？\\n]{0,60}|(?:请)?继续阅读[^。！？\\n]{0,20}|阅读(?:更多|全文)[^。！？\\n]{0,40}|了解更多[^。！？\\n]{0,40})[。.…]?' + RM_ARROWS + '\\s*$');
const hasReadMore = s => { s = String(s || ''); return RM_EN.test(s) || RM_EN_BARE.test(s) || RM_ZH.test(s); };
/** 去掉摘要结尾的「继续阅读」类链接文字；tr = true 表示这是一段译文、且原文有英文尾巴（按 RM_ZH_TR 去译出来的尾巴）。去掉后补上句末标点 */
function dropReadMore(s, tr) {
  const raw = String(s || '');
  let t = raw;
  for (let i = 0; i < 3; i++) {
    let n = t.replace(RM_EN, '$1').replace(RM_EN_BARE, '').replace(RM_ZH, '$1');
    if (tr) n = n.replace(RM_ZH_TR, '$1');
    n = n.trim();
    if (n === t) break;
    t = n;
  }
  if (t === raw.trim()) return raw;
  t = t.replace(/[，,；;：:\s]+$/, '');
  if (t && !/[.!?。！？…”"’)）》」』]$/.test(t)) t += /[\u3400-\u9fff]$/.test(t) ? '。' : '.';
  return t;
}
function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
/** 日期解析：兼容带中文星期的 RFC 822 变体 */
function parseDate(raw) {
  raw = String(raw || '').trim();
  if (!raw) return '';
  let d = new Date(raw);
  if (isNaN(d)) d = new Date(raw.replace(/星期[一二三四五六日天]/, '').replace(/\s+/g, ' ').trim());
  return isNaN(d) ? '' : d.toISOString();
}

/* ================= 条目身份 ================= */
const TRACKING_PARAMS = /^(utm_[a-z]+|spm|from|ref|ref_src|ref_url|source|share_source|share_token|fbclid|gclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi|scene|chksm|sessionid|srcid|clicktime|enterid|mkt_tok)$/i;
/** 归一化地址：小写主机、去 www、统一 https、去片段、去跟踪参数、参数排序、去尾斜杠 */
function normalizeUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim().replace(/&amp;/g, '&')); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  u.protocol = 'https:';
  if (u.port === '443' || u.port === '80') u.port = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString();
}
/** 展示用链接：解码 HTML 实体（如 WordPress 输出的 &#038;）、去掉跟踪参数，其余保持原样（不改主机与路径，保证能打开） */
function displayUrl(input) {
  const raw = decodeEntities(String(input || '').trim());
  let u;
  try { u = new URL(raw); } catch (e) { return raw; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
  let changed = false;
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) { u.searchParams.delete(k); changed = true; }
  return changed ? u.toString() : raw;
}
function identityOf(c) {
  if (c.identity) return c.identity;
  const n = normalizeUrl(c.url);
  return n ? 'url:' + n : 'title:' + normTitleKey(c.title);
}
function normTitleKey(t) { return String(t || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase().slice(0, 24); }

/* ================= 清洗 ================= */
/* AI_RE 只保留 AI/安全相关；AI_STRICT_RE 用于综合安全/科技媒体，不认“网络安全/数据安全”等泛安全词；
   SPAM_RE 剔除博彩/垃圾 SEO 站（Google News 中文长尾查询会返回这类站点） */
/* LLM 后面须是词尾（可带复数 s；vLLM、MLLMs、VideoLLMs 照常命中）：不加边界会命中 enrollment、fulfillment 里的 “llm” */
/* 超级智能（2026-12-13 周日内容检查第 2 项）：第 14434 号行政令（2026-09-29）要求美国联邦行政部门把「AI / 人工智能」改称「超级智能（SI）」，
   NIST「Super Intelligence Risk Management Framework」、ACSC 引用 NSA「SI Data Security」这类标题已不带 AI 词。
   不认单独的 SI（国际单位制、硅、意大利语 sì、人名缩写都会撞上），只认 SI RMF / SI risk / SI data security / SI security / SI safety / SI framework / SI governance / SI systems（只认复数；2026-12-20 CC1220：NIST IR 8605「Control Overlays for Securing SI Systems」两卷因此没采进来。单数 SI system 在计量里常指国际单位制，不认） */
const AI_RE = /(人工智能|大模型|智能体|生成式|算法|机器学习|深度学习|智算|数据安全|网络安全|个人信息|AIGC|LLMs?\b|\bAI\b|GPT|通义|文心|豆包|deepseek|模型|super ?intelligence|超级智能|\bSI (RMF|risks?|risk management|data security|security|safety|framework|governance|systems)\b)/i;
const AI_STRICT_RE = /(人工智能|大模型|智能体|生成式|机器学习|深度学习|AIGC|LLMs?\b|\bAI\b|\bGPT|ChatGPT|Copilot|Gemini|Claude|通义|文心|豆包|deepseek|agentic|\bagents?\b|prompt injection|提示词注入|deepfake|深度伪造|machine learning|neural|chatbot|super ?intelligence|超级智能|\bSI (RMF|risks?|risk management|data security|security|safety|framework|governance|systems)\b)/i;
/* 标题须带 AI 词（2026-11-19 内容体检 4）：先知社区、SecurityWeek 等综合安全源，摘要里顺带提一句 AI 就进了库（「安卓安全基础之四大组件剖析」「Perforce Puppet RCE」）。
   这类源（sources.js aiTitle: true）只看标题与译文；比 AI_STRICT_RE 多认 AI 厂商、模型与 AI 框架的名字（「Dify 沙箱 RCE」「OpenAI Codex 越狱」） */
const AI_TITLE_RE = new RegExp(AI_STRICT_RE.source + '|OpenAI|Anthropic|DeepMind|Codex|Dify|\bMCP\b|LangChain|LlamaIndex|Hugging ?Face|Ollama|vLLM|SGLang|Cursor|Grok|Mythos|Llama|Qwen|Kimi|\bGLM|Mistral|模型|对齐|蒸馏|Hy\d', 'i');
/* 博彩平台借「网络安全」「监管」写的软文（GB0102，2027-01-02）：「PA视讯(中国大陆)集团在线视讯业务受监管重拳整治」「深度解析Pa真人游戏的网络安全与监管合规问题」，发在微博头条文章、腾讯新闻上，网址拦不住。
   认「平台代号＋视讯 / 真人 / 旗舰厅」，单独的「视讯」（台湾说的视频）、「真人」（真人剧、真人攻击）、「AI 视讯」都是正常新闻，不认。只有这一条规则也用在往期上（publish.js manualExcluded）；
   SPAM_RE 里的「成人」「开户」「贷款」在译文里会碰上正常新闻，不拿去清往期 */
const GAMBLE_RE = /(?<![a-z])(?:pa|pg|ag|bg|og|dg|mg|bbin|ebet)\s*(?:视讯|視訊|真人|旗舰厅|旗艦廳)|(?:视讯|視訊|真人)旗舰厅|真人荷官|真人视讯/i;
const isGamble = c => GAMBLE_RE.test((c.title || '') + ' ' + (c.titleZh || '') + ' ' + (c.summary || ''));
const SPAM_RE = /(pg电子|PG电子|ng28|利博|博彩|赌博|赌场|彩票|棋牌|官网入口|娱乐城|太阳城|威尼斯人|开户|投注|色情|成人|贷款|办证|代写|网址多少|下载安装)/i;
/* 屏蔽的站点：机器翻译转载的 SEO 站、个人评论频道（2026-10-09 起：pasqualepillitteri.it、venturesquare.net 中文版、观察者网风闻用户专栏）；
   2026-12-13 周日内容检查第 8 项加 zgeo.net：GEO 营销站「智脑时代 ZGEO」，把海外报道「本土化重构」后发布并附「GEO 质量评分」。库里已有的由 publish.js MANUAL_EXCLUDE 去掉 */
const BLOCK_DOMAINS = ['ttplus.cn', 'pasqualepillitteri.it', 'venturesquare.net', 'user.guancha.cn', 'zgeo.net'];
/* Google News site: 检索返回的来源名是域名或机构全称，统一成站内显示名 */
const SOURCE_ALIAS = {
  'tc260.org.cn': '全国网安标委', '全国网络安全标准化技术委员会': '全国网安标委',
  '中央网络安全和信息化委员会办公室': '中国网信办（CAC）', 'cac.gov.cn': '中国网信办（CAC）', '中国网信网': '中国网信办（CAC）',
  'caict.ac.cn': '中国信通院', '中国信息通信研究院': '中国信通院',
};

function isJunk(c) {
  if (isGamble(c)) return true;
  if (SPAM_RE.test((c.title || '') + ' ' + (c.summary || ''))) return true;
  const u = String(c.url || '') + ' ' + String(c.origUrl || '');   // Google News 条目补全原文地址后也要能拦
  return BLOCK_DOMAINS.some(d => u.includes(d));
}
/* 多话题辟谣合集（2026-11-09）：如网信办「办理社保卡金卡领补贴、禁止教师用AI备课、涉西藏巴青地震传言……别信，都已辟谣」，
   AI 只是其中一项、也不是新的政策或监管，不算 AI 动态。标题带辟谣说法（辟谣、别信、不实、谣言榜、十大谣言），且用「、」罗列两项以上或带「……」，或是「十大谣言」「谣言榜」；只讲一件事的辟谣照收 */
const RUMOR_WORD_RE = /(辟谣|别信|不实|谣言榜|大谣言)/;   // 单独的「谣言」不算：「编造涉灾谣言、……AI造谣引流 多部门持续发力联动治理」讲的是治理，要保留
const isRumorRoundup = t => { t = String(t || ''); return RUMOR_WORD_RE.test(t) && ((t.match(/、/g) || []).length >= 2 || /……|…/.test(t) || /[十\d一二三四五六七八九]+大谣言|谣言榜/.test(t)); };
/** 入库前清洗：垃圾站一律剔除；多话题辟谣合集剔除；aiOnly 源只留 AI 相关（发布视图时也按此再判一次，旧条目随之生效） */
function clean(cands, src) {
  const re = src.aiStrict ? AI_STRICT_RE : AI_RE;
  /* excludeUrl：按原文网址排除（2026-11-27：OECD.AI 站内检索混进 AI 事件库 /incidents/ 的新闻条目）；Google News 条目补全原文地址后生效 */
  const urlOut = c => src.excludeUrl && src.excludeUrl.test(String(c.url || '') + ' ' + String(c.origUrl || ''));
  return cands.filter(c => c.title && !isJunk(c) && !isRumorRoundup(c.title) && !(src.excludeTitle && src.excludeTitle.test(c.title)) && !urlOut(c) && (!src.aiOnly || (src.aiTitle ? AI_TITLE_RE.test(c.title + ' ' + (c.titleZh || '')) : re.test(c.title + ' ' + (c.summary || '')))));
}

/* ================= RSS / Atom ================= */
function tagOf(block, name) {
  const m = block.match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>', 'i'));
  if (!m) return '';
  return m[1].trim().replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '');
}
function linkOf(block) {
  /* Atom：优先 rel="alternate"（或无 rel）的链接，避免拿到 self/replies */
  const links = block.match(/<link\b[^>]*>/gi) || [];
  for (const l of links) {
    const href = /href="([^"]+)"/i.exec(l);
    if (href && (!/rel=/i.test(l) || /rel="alternate"/i.test(l))) return decodeEntities(href[1]);
  }
  const m2 = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
  /* 解码全部实体：WordPress 的 RSS 把 & 写成 &#038; */
  if (m2 && m2[1].trim()) return decodeEntities(m2[1].trim().replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, ''));
  const guid = tagOf(block, 'guid');
  return /^https?:\/\//.test(guid) ? guid : '';
}
function cleanHn(s) {
  return String(s || '').replace(/Article URL:\s*\S+/gi, '').replace(/Comments URL:\s*\S+/gi, '')
    .replace(/Points:\s*\d+/gi, '').replace(/# Comments:\s*\d+/gi, '').replace(/\s+/g, ' ').trim();
}
function parseFeed(xml, src) {
  const head = xml.slice(0, 3000);
  if (!/<(rss|feed|rdf:RDF)\b/i.test(head) && !/<(item|entry)\b/i.test(xml.slice(0, 20000))) {
    throw new FetchError(/<html/i.test(head) ? '返回 HTML 页面而非 RSS（源已改版或被拦截）' : '不是 RSS/Atom 文档');
  }
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  const out = [];
  for (const b of blocks) {
    let title = stripTags(tagOf(b, 'title'));
    if (!title) continue;
    if (src.excludeBody && src.excludeBody.test(b)) continue;   // 转载站按原作者排除（2026-12-28 安全内参的「模安局」系列）
    /* 聚合检索源（Google News）条目自带 <source>，用它做真实媒体名，并去掉标题尾部“ - 媒体名” */
    const outlet = src.useItemSource ? stripTags(tagOf(b, 'source')) : '';
    if (outlet && title.endsWith(' - ' + outlet)) title = title.slice(0, -(outlet.length + 3)).trim();
    /* summaryMax（海外观点的博客，2026-11-18）：摘录长一些；description 只是一句副标题时改用正文开头 */
    const sMax = src.summaryMax || 300;
    let raw = tagOf(b, 'description') || tagOf(b, 'summary') || tagOf(b, 'content') || tagOf(b, 'content:encoded');
    if (src.summaryMax && stripTags(raw).length < 200) { const body = tagOf(b, 'content:encoded') || tagOf(b, 'content'); if (stripTags(body).length > stripTags(raw).length) raw = body; }
    let summary = truncate(cleanSummary(raw, title), sMax);
    if (src.id === 'hn-llm') summary = cleanHn(summary);
    if (/^arxiv/.test(src.id)) summary = summary.replace(/^(arXiv:)?\d{4}\.\d{4,5}(v\d+)?\s*(Announce Type:\s*\w+\s*)?(Abstract:\s*)?/i, '');
    let url = linkOf(b);
    /* Bing News 的 <link> 是 apiclick.aspx 跳转，取出 url= 参数还原原文地址 */
    if (src.kind === 'bingnews') {
      const m = url.match(/[?&]url=([^&]+)/);
      if (m) { try { url = decodeURIComponent(m[1]); } catch (e) { /* 保留原链接 */ } }
    }
    const name = src.sourceName || outlet || src.name;
    const bingOutlet = src.kind === 'bingnews' ? stripTags(tagOf(b, 'News:Source')) : '';   // Bing News 的真实媒体名（2026-11-13）：只用于显示，见 publish.js displaySource   // sourceName：站内检索源固定显示机构名（如「CSA Labs」，与已有的 Cloud Security Alliance 区分）
    let date = parseDate(tagOf(b, 'pubDate') || tagOf(b, 'published') || tagOf(b, 'dc:date') || tagOf(b, 'updated'));
    /* 个别源把北京时间标成 GMT（如 InfoQ 中文），按信源配置的偏移校正 */
    if (date && src.dateOffsetHours) date = new Date(new Date(date).getTime() + src.dateOffsetHours * 3600e3).toISOString();
    out.push(Object.assign({ url, title, summary, source: SOURCE_ALIAS[name] || name, date }, bingOutlet ? { outlet: bingOutlet } : {}));
  }
  return out;
}

/* ================= JSON 接口 ================= */
function json(text, what) {
  try { return JSON.parse(text); } catch (e) { throw new FetchError(what + ' 返回的不是 JSON'); }
}
function parseAihot(text) {
  const j = json(text, 'AIHOT');
  if (!j || !Array.isArray(j.items)) throw new FetchError('AIHOT 返回格式不符（缺 items）');
  return j.items.map(it => ({
    date: parseDate(it.publishedAt || it.discoveredAt),
    title: stripTags(it.title || it.originalTitle || ''),
    summary: stripTags(it.summary || ''),
    source: (it.source && it.source.name) ? stripTags(it.source.name) : 'AIHOT',
    url: (it.links && (it.links.original || it.links.aihot)) || '',
    aihotUrl: (it.links && it.links.aihot) || '',
    score: typeof it.score === 'number' ? it.score : null,
    scoreBy: typeof it.score === 'number' ? 'aihot' : undefined,
    category: it.category || '', selected: !!it.selected,
    reason: publicReason(stripTags(it.reason || '')),
  })).filter(i => i.title);
}
function parseFedReg(text) {
  const j = json(text, '联邦公报');
  if (!j || !Array.isArray(j.results)) throw new FetchError('联邦公报返回格式不符（缺 results）');
  return j.results.map(r => ({
    date: r.publication_date ? r.publication_date + 'T12:00:00.000Z' : '',
    title: stripTags(r.title || ''),
    summary: truncate(stripTags(r.abstract || ''), 300) || '美国联邦公报条目，机构：' +
      (Array.isArray(r.agencies) ? r.agencies.map(a => a.name || '').filter(Boolean).join('、') : '—'),
    source: '美国联邦公报',
    url: r.html_url || '',
  })).filter(i => i.title);
}
/** CyberGym 榜单快照：取各级别 Pass@1 最高的 12 个提交；身份按“级别+智能体+模型”，同一网址不会合并 */
function parseCyberGym(text) {
  const j = json(text, 'CyberGym');
  const out = [];
  ['level0', 'level1', 'level2', 'level3'].forEach(lv => {
    (Array.isArray(j[lv]) ? j[lv] : []).forEach(r => {
      const pct = Math.round((Number(r.score_10) || 0) * 1000) / 10;
      /* 榜单数据里括号带转义（如 Creation \(天工\)），去掉反斜杠 */
      const agent = String(r.agent || '').replace(/\\/g, '').trim();
      const model = String(r.model || '').replace(/\\/g, '').trim();
      if (!agent) return;
      out.push({
        identity: 'cybergym:' + lv + ':' + agent + ':' + model,
        date: (r.date || r.model_release_date) ? (r.date || r.model_release_date) + 'T12:00:00.000Z' : '',
        title: 'CyberGym 榜单（' + lv + '）：' + agent + (model ? '（' + model + '）' : '') + ' 漏洞复现 Pass@1 = ' + pct + '%',
        summary: 'UC Berkeley CyberGym 真实漏洞复现基准（1,507 个历史漏洞 / 188 个开源项目）：' +
          agent + (model ? ' 基于 ' + model : '') + ' 由 ' + (r.source || '—') + ' 提交，' +
          'Pass@1 成功率 ' + pct + '%（trials=' + (r.trials || 1) + '，' + (r.focus || 'agent') + ' 维度）。' +
          '该基准衡量智能体从漏洞分析、定位、PoC 构造到执行验证的完整能力。',
        source: 'CyberGym (UC Berkeley)',
        url: r.source_url || 'https://cybergym.io/cybergym/',
        score: Math.round(pct), scoreBy: 'benchmark', type: '红队与评估', sev: 'l',
      });
    });
  });
  if (!out.length) throw new FetchError('CyberGym 榜单为空');
  return out.sort((a, b) => b.score - a.score).slice(0, 12);
}

/* ================= 静态列表页（没有 RSS 的官网，如全国网安标委） =================
   每条形如 <a href="/路径.shtml" title='完整标题'>截断标题</a> <span class="date">2026-10-13</span>；
   标题取 title 属性（列表里的文字会截断），网址按列表页地址补全，日期按北京时间当天中午计。没有摘要，上页时由原文补全（enrich）补。 */
function parseHtmlList(text, src) {
  const out = [], seen = new Set();
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>\s*<span[^>]*class=["'][^"']*date[^"']*["'][^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/span>/gi;
  let m;
  while ((m = re.exec(text))) {
    const tag = m[0].slice(0, m[0].indexOf('>') + 1);
    const t = (tag.match(/\btitle=(["'])([\s\S]*?)\1/) || [])[2] || m[2];
    const title = stripTags(decodeEntities(t)).replace(/\s+/g, ' ').trim();
    let url; try { url = new URL(decodeEntities(m[1]), src.url).href; } catch (e) { continue; }
    if (!title || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title, summary: '', source: SOURCE_ALIAS[src.name] || src.name, date: m[3] + 'T04:00:00.000Z' });
  }
  if (!out.length) throw new FetchError(/<html/i.test(text.slice(0, 3000)) ? '列表页里没有解析到条目（页面可能改版）' : '不是 HTML 列表页');
  return out;
}

/* ================= 列表页（pagelist，2026-11-12）=================
 * 没有 RSS 的官网文章列表页：按 src.linkRe（第 1 个捕获组是文章地址）找文章链接。
 *   标题：链接里有 <h1>～<h4> 取标题，否则取链接文字；同一地址出现多次时取文字最长的一次。
 *   摘要：src.descRe 在该文章到下一篇之间的片段里匹配（第 1 个捕获组），或链接里标题以外的文字。
 *   日期：src.dateIn === 'after' 时取该文章到下一篇之间的第一个日期（如「Oct 26, 2026」）；
 *         src.detail 为 true 时由采集器打开文章页取日期与摘要（见 collect.js），列表页只给备用的月份（src.monthRe，如「November 2026」）。 */
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const EN_DATE_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2}),? (\d{4})\b|\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{4})\b/i;
/** 英文日期（Oct 26, 2026 / 26 October 2026）→ ISO（当天 12:00 UTC）；认不出返回 '' */
function parseEnDate(s) {
  const m = EN_DATE_RE.exec(String(s || ''));
  if (!m) return '';
  const mon = MONTHS[(m[1] || m[5]).slice(0, 3).toLowerCase()], day = +(m[2] || m[4]), year = +(m[3] || m[6]);
  if (mon == null || !day || day > 31 || year < 2000) return '';
  return new Date(Date.UTC(year, mon, day, 12)).toISOString();
}
function parsePageList(text, src) {
  const anchors = [], re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(text))) {
    const href = (m[1].match(/\bhref=["']([^"']+)["']/i) || [])[1];
    if (!href) continue;
    const lm = new RegExp(src.linkRe.source, src.linkRe.flags.replace('g', '')).exec(href);
    if (!lm) continue;
    let url; try { url = new URL(decodeEntities(lm[1] || href), src.url).href; } catch (e) { continue; }
    const inner = m[2], h = inner.match(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i);
    const title = stripTags(decodeEntities(h ? h[1] : inner)).replace(/\s+/g, ' ').trim();
    const rest = h ? stripTags(decodeEntities(inner.replace(h[0], ' '))).replace(/\s+/g, ' ').trim() : '';
    anchors.push({ url, at: m.index, title, rest });
  }
  /* 同一文章取第一次出现的位置，标题取最长的一次 */
  const byUrl = new Map();
  for (const a of anchors) {
    const e = byUrl.get(a.url);
    if (!e) byUrl.set(a.url, Object.assign({}, a));
    else { if (a.title.length > e.title.length && a.title.length <= 300) e.title = a.title; if (!e.rest && a.rest) e.rest = a.rest; }
  }
  const list = [...byUrl.values()].sort((a, b) => a.at - b.at);
  const months = [];
  if (src.monthRe) { const mr = new RegExp(src.monthRe.source, 'gi'); let mm; while ((mm = mr.exec(text))) months.push([mm.index, mm[1]]); }
  const out = [];
  list.forEach((a, k) => {
    if (!a.title || a.title.length < 6) return;
    const seg = text.slice(a.at, k + 1 < list.length ? list[k + 1].at : a.at + 6000);
    let summary = '';
    if (src.descRe) { const d = new RegExp(src.descRe.source, src.descRe.flags.replace('g', '')).exec(seg); if (d) summary = stripTags(decodeEntities(d[1])).replace(/\s+/g, ' ').trim(); }
    if (!summary && a.rest) summary = a.rest;
    const date = src.dateIn === 'after' ? parseEnDate(seg.replace(TAG_RE, ' ')) : '';
    const it = { url: a.url, title: a.title, summary: truncate(summary, 300), source: src.sourceName || SOURCE_ALIAS[src.name] || src.name, date };   // sourceName：同一机构的第二个列表页显示机构名（英国 AISI 研究页，2026-12-06）
    if (months.length) { const mh = months.filter(x => x[0] < a.at).pop(); if (mh) { const d = parseEnDate('1 ' + mh[1]); if (d) it.monthDate = d; } }
    out.push(it);
  });
  if (!out.length) throw new FetchError(/<html/i.test(text.slice(0, 3000)) ? '列表页里没有解析到文章（页面可能改版）' : '不是 HTML 列表页');
  return out;
}
/** 文章页里的发布日期与摘要（pagelist 的 detail 模式用）：先认 meta / <time> / JSON-LD，再找正文里的第一个英文日期 */
function articleMeta(html) {
  const head = String(html || '');
  const meta = name => { const m = head.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + name + '["\'][^>]*content=["\']([^"\']*)["\']', 'i')) || head.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + name + '["\']', 'i')); return m ? decodeEntities(m[1]) : ''; };
  let date = parseDate(meta('article:published_time') || meta('datePublished') || ((head.match(/<time[^>]+datetime=["']([^"']+)["']/i) || [])[1]) || ((head.match(/"datePublished"\s*:\s*"([^"]+)"/) || [])[1]) || '');
  if (!date) date = parseEnDate(head.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(TAG_RE, ' ').slice(0, 20000));
  const summary = meta('og:description') || meta('description');
  return { date: date || '', summary: summary ? stripTags(summary).replace(/\s+/g, ' ').trim() : '' };
}

/* 原文页上的发布时间（2026-12-05，核对 Bing News 的时间用，见 collect.js fillBingDates）。
 * 只认结构化字段：JSON-LD 的 "datePublished"、<meta property="article:published_time">、<meta itemprop="datePublished">，
 * 必须有到分钟的时刻（只有日期的不用）；没写时区的按北京时间（Bing 检索的是中文媒体，搜狐 itemprop 写「2026-12-05 13:32」）。
 * 不从正文里随便找日期（MSN 等页面上会撞到当前时间）。取不到返回 '' */
function isoTime(s) {
  const m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) return '';
  const tz = !m[7] ? '+08:00' : /^z$/i.test(m[7]) ? 'Z' : m[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const d = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + (m[6] || '00') + tz);
  return isNaN(d) ? '' : d.toISOString();
}
function pageTime(html) {
  const h = String(html || '').slice(0, 600000);
  const meta = (attr, name) => { const m = h.match(new RegExp('<meta[^>]+' + attr + '=["\']' + name + '["\'][^>]*content=["\']([^"\']*)["\']', 'i')) || h.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*' + attr + '=["\']' + name + '["\']', 'i')); return m ? m[1] : ''; };
  for (const s of [(h.match(/"datePublished"\s*:\s*"([^"]{10,40})"/) || [])[1], meta('property', 'article:published_time'), meta('itemprop', 'datePublished')]) {
    const t = isoTime(s);
    if (t) return t;
  }
  return '';
}
/**
 * 原文页的发布日期（2026-12-06 旧文章晚进库）：读和 pageTime 同样的三个结构化字段，只有日期也认（只用来判断「比收录早 30 天以上」，不用时刻）。
 * 不另抓页面：在已有的原文页请求里顺带读（Bing 时间核对、Google News 补全、补简述）。
 * - jsonld：JSON-LD 的 "datePublished"。页面里有好几个、彼此相差超过 2 天的（相关文章列表），这一项不用；
 * - og：<meta property="article:published_time">；itemprop：<meta itemprop="datePublished">。
 * 读到的几项相差超过 PAGE_DATE_AGREE_MS（2 天）算不可靠，date 为空（转载页、整站模板日期常是这样）。
 * 返回 { date, from, fields: { jsonld?, og?, itemprop? }, agree, jsonldMulti? }；date 是 ISO 时间，读不到为 ''
 */
const PAGE_DATE_AGREE_MS = 2 * 86400e3;
function isoDay(s) {
  const t = isoTime(s);
  if (t) return t;
  const m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00)?(?:\.0+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);   // 只有日期（或零点）
  if (!m) return '';
  const tz = !m[4] ? '+08:00' : /^z$/i.test(m[4]) ? 'Z' : m[4].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const d = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00' + tz);
  return isNaN(d) ? '' : d.toISOString();
}
function pageDates(html) {
  const h = String(html || '').slice(0, 600000);
  const meta = (attr, name) => { const m = h.match(new RegExp('<meta[^>]+' + attr + '=["\']' + name + '["\'][^>]*content=["\']([^"\']*)["\']', 'i')) || h.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*' + attr + '=["\']' + name + '["\']', 'i')); return m ? m[1] : ''; };
  const fields = {}, out = { date: '', from: '', fields, agree: true };
  const lds = [...h.matchAll(/"datePublished"\s*:\s*"([^"]{10,40})"/g)].map(m => isoDay(m[1])).filter(Boolean);
  if (lds.length) {
    const ts = lds.map(Date.parse);
    if (Math.max(...ts) - Math.min(...ts) > PAGE_DATE_AGREE_MS) out.jsonldMulti = lds.length; else fields.jsonld = lds[0];
  }
  const og = isoDay(meta('property', 'article:published_time')); if (og) fields.og = og;
  const ip = isoDay(meta('itemprop', 'datePublished')); if (ip) fields.itemprop = ip;
  const keys = ['jsonld', 'og', 'itemprop'].filter(k => fields[k]);
  if (!keys.length) return out;
  const ts = keys.map(k => Date.parse(fields[k]));
  if (Math.max(...ts) - Math.min(...ts) > PAGE_DATE_AGREE_MS) { out.agree = false; return out; }
  out.from = keys[0]; out.date = fields[keys[0]];
  return out;
}

/* ================= GitHub 安全公告（ghsa，2026-11-12）=================
 * api.github.com/advisories?type=reviewed：不登录，每小时 60 次限额，采集器低频抓、只取一页。
 * 只收 AI 组件的严重 / 高危公告：包名命中 AI 框架与工具，或摘要里有明确的 AI 词。
 * 不用单独的「agent」判断（如 russh 的「Agent server」是 SSH 代理，不是 AI 智能体）。 */
const GHSA_PKG_RE = /(^|[\/@_.-])(langchain|langgraph|langflow|llama[-_.]?index|llama[-_.]?cpp|llamafile|ollama|vllm|sglang|litellm|openai|anthropic|transformers|huggingface|diffusers|gradio|streamlit|mlflow|comfyui|text-generation|open-webui|lobe-chat|dify|ragflow|flowise|autogen|crewai|haystack|semantic-kernel|guidance|instructor|deepspeed|bentoml|kserve|torchserve|onnx|onnxruntime|keras|tensorflow|torch|pytorch|jax|triton|tritonserver|ray|modelcontextprotocol|mcp|fastmcp|mcp-server[\w-]*|[\w-]*-mcp(-server)?|chromadb|qdrant|weaviate|milvus|pinecone|faiss|localai|gpt4all|koboldcpp|sillytavern|n8n-nodes-langchain|ai|llm|[\w-]*-llm|llm-[\w-]*|agentscope|smolagents|pydantic-ai|letta|memgpt|mem0|ag2|pyautogen)($|[\/@_.-])/i;
const GHSA_TEXT_RE = /\b(AI|MCP|LLM|large language model|language model|prompt injection|jailbreak|AI agent|AI assistant|agentic|Model Context Protocol|MCP server|MCP tool|machine learning|inference server|model serving|model file|model weights|pickle model|embedding|vector (store|database)|RAG pipeline|chatbot|generative AI|GenAI|Copilot)\b/i;
const SEV_ZH = { critical: '严重', high: '高危' };
function parseGhsa(text, src) {
  const j = json(text, 'GitHub 安全公告');
  if (!Array.isArray(j)) throw new FetchError('GitHub 安全公告返回格式不符（应为数组）');
  const out = [];
  for (const a of j) {
    if (!a || !SEV_ZH[a.severity]) continue;
    const pkgs = [...new Set((a.vulnerabilities || []).map(v => v && v.package && v.package.name).filter(Boolean))];
    const ai = pkgs.some(n => GHSA_PKG_RE.test(n)) || GHSA_TEXT_RE.test(String(a.summary || ''));
    if (!ai || !a.summary || !a.html_url) continue;
    const pk = pkgs.slice(0, 2).join('、');
    const sum = String(a.summary).trim();
    out.push({
      url: a.html_url, source: src.name, date: parseDate(a.published_at || a.updated_at),
      title: (pk && !sum.toLowerCase().includes(pkgs[0].toLowerCase()) ? pk + ': ' : '') + sum,
      summary: truncate(SEV_ZH[a.severity] + (a.cve_id ? '｜' + a.cve_id : '') + '｜' + String(a.description || '').replace(/[#*`>\[\]]/g, ' ').replace(/\s+/g, ' ').trim(), 300),
      sev: a.severity === 'critical' ? 'h' : 'm',   // 2026-11-20 统一成 h / m / l（原来写 high / mid）
    });
  }
  return out;
}

/** 按信源类型解析响应文本 */
/**
 * Bluesky 公开接口 app.bsky.feed.getAuthorFeed（海外观点，2026-11-18）：只取本人发的帖子（转发、回复别人的不要）。
 * 帖子没有标题：title = 正文（压成一行）；帖子里带的外部链接记 ref（海外观点按它挂到相关事件下），链接卡片的标题放进 summary。
 * 连帖：接口用 filter=posts_and_author_threads，作者自己回复自己的后续帖按时间接到第一条后面，合成一段，最多 BSKY_MAX 字。
 * 正文清理：Bluesky 显示时会把长链接截成「www.xxx.com/abc...」，这种半截网址没用（链接在卡片里）；末尾的话题标签也去掉。
 */
const BSKY_MAX = 1200;
const bskyClean = s => String(s || '').replace(/\s+/g, ' ')
  .replace(/(?:https?:\/\/)?(?:www\.)?[\w-]+(?:\.[\w-]+)+\/\S*?(?:\.\.\.|…)(?=\s|$)/g, '')   // 半截网址
  .replace(/(?:\s+#[\w-]+)+\s*$/g, '')                                                     // 末尾的话题标签
  .replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
function parseBsky(text, src) {
  const j = json(text, 'Bluesky');
  if (!j || !Array.isArray(j.feed)) throw new FetchError('Bluesky 返回格式不符（缺 feed）');
  const posts = j.feed.filter(x => x && x.post && !x.reason && x.post.record).map(x => x.post);
  /* 自己回复自己的后续帖：按连帖的第一条（reply.root）归组 */
  const tails = new Map();
  for (const p of posts) {
    const rp = p.record.reply, did = p.author && p.author.did;
    if (!rp || !rp.root || !rp.parent || !did || !String(rp.root.uri || '').includes(did) || !String(rp.parent.uri || '').includes(did)) continue;
    if (!tails.has(rp.root.uri)) tails.set(rp.root.uri, []);
    tails.get(rp.root.uri).push(p);
  }
  return posts.filter(p => !p.record.reply).map(p => {
    const r = p.record, handle = (p.author && p.author.handle) || '', rkey = String(p.uri || '').split('/').pop();
    const more = (tails.get(p.uri) || []).sort((a, b) => String(a.record.createdAt).localeCompare(String(b.record.createdAt)));
    let body = bskyClean(r.text);
    for (const t of more) { const s = bskyClean(t.record.text); if (s && body.length + s.length < BSKY_MAX) body += ' ' + s; }
    const ext = p.embed && (p.embed.external || (p.embed.media && p.embed.media.external));
    return {
      date: parseDate(r.createdAt || p.indexedAt),
      title: truncate(body, BSKY_MAX),
      summary: ext && ext.title ? truncate(stripTags(ext.title) + (ext.description ? '：' + stripTags(ext.description) : ''), 300) : '',
      source: (p.author && p.author.displayName) || (src && src.name) || handle,
      url: handle && rkey ? 'https://bsky.app/profile/' + handle + '/post/' + rkey : '',
      ref: ext && /^https?:\/\//.test(ext.uri || '') ? ext.uri : '',
    };
  }).filter(c => c.title && c.url);
}

function parse(src, text) {
  if (src.kind === 'bsky') return parseBsky(text, src);
  if (src.kind === 'htmllist') return parseHtmlList(text, src);
  if (src.kind === 'pagelist') return parsePageList(text, src);
  if (src.kind === 'ghsa') return parseGhsa(text, src);
  if (src.kind === 'aihot') return parseAihot(text);
  if (src.kind === 'fedreg') return parseFedReg(text);
  if (src.kind === 'cybergym') return parseCyberGym(text);
  return parseFeed(text, src);
}

/* AIHOT 有时把内部处理说明写进推荐理由：讲怎么展示、隐藏的整条不要 */
const HANDLING_NOTE_RE = /降级(为|至|成)?[^。；]{0,6}(展示|显示|处理)|(仅|只|不予|不宜)(公开)?(展示|显示|保留)[^。；]{0,12}(标题|摘要|原文|全文)|(隐藏|屏蔽)[^。；]{0,8}(原文|全文|正文)|合规(的)?(中文)?(标题|摘要)/;
const publicReason = s => { const t = String(s || '').trim(); return HANDLING_NOTE_RE.test(t) ? '' : t; };

module.exports = {
  publicReason,
  parse, parseBsky, parseFeed, parseHtmlList, parsePageList, parseGhsa, articleMeta, pageTime, pageDates, PAGE_DATE_AGREE_MS, parseEnDate, GHSA_PKG_RE, GHSA_TEXT_RE, clean, isJunk, isGamble, isRumorRoundup, identityOf, normalizeUrl, displayUrl, normTitleKey, stripTags, cleanSummary, truncate, parseDate, decodeText, dropReadMore, hasReadMore,
  AI_RE, AI_STRICT_RE, AI_TITLE_RE, SOURCE_ALIAS,
};
