/**
 * 首页「今日看点」：过去一天的热点动态与榜单名次变化，写 data/daily.json。每次发布视图（至少每小时）与每次重算榜单后更新。
 *   - 热点：AI 治理动态、AI 安全动态两个视图里（含只因栏目名额没选进去的近期条目，2026-11-16）过去 HOT_HOURS 小时（多家报道的按最新一篇算）、标题与 AI 相关的条目（AI_TITLE；两个视图里也有不涉及 AI 的通用安全或数字政策新闻，
 *     如 Linux 内核漏洞、智慧城市博览会，首页不放），按热度取前 HOT_TOP 条，不足时放宽到 72 小时（hours 字段写明实际窗口）。
 *     热度 = 推荐分 + 每多一家报道 ALSO_BONUS 分（最多 ALSO_MAX）+ 官方或机构信源（tier gov / org）3 分 + 安全事件 INCIDENT_BONUS 分（2026-11-28，见 isIncident）
 *     + 海外专家评论 EXPERT_BONUS 分 / 人（最多 EXPERT_MAX 人，2026-11-28，见 expertsOf）：
 *     报道家数占大头，多家在报的排在单一来源的前面。
 *     报道家数：我们自己合并的同一事件报道（also），与 AIHOT 公开热点接口（/api/v1/hot-topics，refreshAihot 每 AIHOT_GAP 读一次，存 state/aihot-hot.json）
 *     里同一件事的来源数取大；同一件事 = 原文链接相同，或标题里至少 2 个相同的专有英文词（如 Gemini、Carbon）。只给已收录的条目加数，不从 AIHOT 引入新条目。
 *     几条对上 AIHOT 同一个话题的（标题写法不同、我们没合并的同一件事，如 11-01 恶意 Claude Code 扩展三家各一条占了前三）合并成一条（mergeSameTopic）。
 *     aihotUsed：有条目的家数是 AIHOT 给的（比我们自己合并的多）时为 true，页面据此注明「报道数含 AIHOT 统计」。
 *     每条附：看点（point：有编辑推荐语用推荐语，没有就从摘要里摘一句，去掉「近日」「随着……」之类的开头和复述标题的分句，最多 POINT_MAX 字）、
 *     来源（src：聚合检索的条目写原文网站）、同一件事的其他报道来源（also，最多 3 个名字）与报道总数（n）、官方或机构发布（official），
 *     涉及的法规（laws，页面换成法规名，没有看点时显示）、摘要（sum，悬停提示）。
 *     仿 AIHOT「当前热点」：每条写热度（heat：就是排序用的分，hb 拆成 [推荐分, 多家报道加分, 官方加分, 安全事件加分, 专家评论加分]）与名次走势（trend：与约 1 小时前的快照比，
 *     new 新上榜 / up / down / same；还没有那么早的快照时不写）。快照里同时记当时热点的网址顺序（hot）。
 *   - 榜单：各榜当前前 3 名（top3）；每次运行（间隔至少 SNAP_GAP）把四个榜单前 10 名记一份快照（state/daily-boards.json，保留 3 天），
 *     与约 24 小时前的那份比较；刚部署、还没有满 24 小时的快照时，用最早的一份（since 字段写明对比时刻），只有当前一份时不比较。
 * build / run 只读已发布的数据文件与 AIHOT 热点缓存；只有 refreshAihot 访问外部服务（AIHOT 公开接口，失败时沿用缓存，缓存超过 AIHOT_MAX_AGE 不用）。
 */
'use strict';
const path = require('path');
const store = require('./store');
const { boardTops, diffBoard, algoOf, sameAlgo } = require('./digest');

const FILE = path.join(store.DATA_DIR, 'daily.json');
const SNAP = path.join(store.STATE_DIR, 'daily-boards.json');
const HOT_TOP = 5;
const TREND_BACK = 55 * 60e3;   // 名次走势与至少这么久之前的最近一份快照比（快照每 SNAP_GAP 记一份，约 1 小时前）
const DAY = 24 * 3600e3;
const KEEP_MS = 3 * DAY;
const SNAP_GAP = 30 * 60e3;
/* 2026-12-13：补「超级智能 / 带上下文的 SI」（第 14434 号行政令后美国联邦文件改称 SI，见 parse.js AI_RE 注释） */
const AI_TITLE = /super ?intelligence|超级智能|\bSI (RMF|risks?|risk management|data security|security|safety|framework|governance)\b|\bAI\b|A\.I\.|AGI|人工智能|模型|LLM|GPT|OpenAI|Anthropic|Claude|Gemini|DeepMind|Llama|Mistral|DeepSeek|Qwen|智能体|\bagents?\b|agentic|机器学习|machine learning|深度学习|生成式|generative|chatbot|聊天机器人|算法|Copilot|prompt|提示词|越狱|jailbreak|深度合成|deepfake|深度伪造|数字人/i;
const OFFICIAL_BONUS = 3;
/* 安全事件。
   热度主要看报道家数，政策、标准新闻常被多家中文门户转载同一篇通稿（11-28 的 ISO/IEC 5259-4 推荐分 50、6 家报道 +100 排第一），
   安全事件多半只有一两家专业安全媒体报道，又因「只有一家报道须是官方或机构」进不来（同日瑞士证实 AI 协助攻破关键基础设施，The Hacker News 一家，推荐分 72）。
   改为：安全动态栏目里、标题写明发生了攻击 / 入侵 / 泄露 / 漏洞被利用等的条目（不含周报合集、论文教程、技术解析）——
   ① 热度加 INCIDENT_BONUS；② 只有一家报道、来源是 SEC_NEWS 里的专业安全新闻媒体的也可以进（只补第 4、5 名：前 3 名仍从多家报道的事件里选）。
   只看标题：摘要里顺带提到 attack 的观点文章（「The AI Threat Horizon」）不算；40 分按 11-28 的数据定，上线后看几天再调
   转载编译为主的「互联网安全内参 / 安全内参」仍不算（11-28 定）。
   事件词补「恶意软件 / 恶意代码 / 后门 / 木马」与 malware、backdoor（Hugging Face 上 5 个藏恶意软件的 GGUF 模型，原来认不出是事件） */
const INCIDENT_BONUS = 40;
/* 主流媒体单独报道：
   卫报、BBC、路透社、美联社、联合早报（sources.js 的主流媒体源）单独报道、过了对题检查的 AI 安全或治理新闻，
   在正常入选的热点不足 HOT_TOP 条时排在它们后面补位，最多 MS_MAX 条；不进前 3 名的多家报道优先规则，也不挤掉任何正常入选的条目 */
const MAINSTREAM_SINGLE = /^(The Guardian|Guardian|BBC( Technology| News)?|Reuters|AP News|Associated Press|联合早报)$/;
const MS_MAX = 2;
const SEC_NEWS = new Set(['The Hacker News', 'BleepingComputer', 'SecurityWeek', 'Dark Reading', 'CyberScoop', 'Infosecurity Magazine', 'CSO Online', 'Cybersecurity Dive',
  '公众号：安全牛', '安全客', '公众号：代码卫士']);
const SAFETY_TYPE_RE = /漏洞与事件|智能体安全|越狱与对抗|模型安全|数据隐私|红队与评估/;
const INCIDENT_RE = /攻击|入侵|泄露|被利用|遭利用|零日|勒索|窃取|劫持|投毒|失陷|攻破|恶意软件|恶意代码|后门|木马|\bbreach(es|ed)?\b|\bhack(ed|ers?)\b|\bexploit(ed|s)?\b|\battack(s|ed|ers?)?\b|\bcompromis(e|ed|es)\b|zero-day|\b0-day\b|ransomware|\bstole(n)?\b|\bleak(s|ed)?\b|\bhijack(s|ed)?\b|\bpoison(ed|ing)?\b|\bmalware\b|\bbackdoor(s|ed)?\b/i;
/* 2026-12-20 CC1220b：加 In Other News 与译名「其他新闻：」——SecurityWeek 综合周报 12-18 那期（几件事拼在一起）
   安全栏已按 SEV_ROUNDUP_RE 降成「中」，今日看点不看严重程度，原来照样当单篇安全新闻（secNewsSingle）进了第 4 */
const DIGEST_RE = /周报|月报|日报|合集|汇总|案例分析|盘点|\bweekly\b|round-?up|\brecap\b|\bdigest\b|newsletter|this week in|\bin other news\b|(?:^|\s)其他新闻\s*[:：]/i;
const ALSO_BONUS = 20, ALSO_MAX = 200;
const OTHERS_MAX = 4;   // 每条热点最多借几篇同事件报道的图
/* 官方原文（2026-11-17）：政府行动类热点，标题优先链到官方原文（一手来源；境外媒体在国内常打不开），媒体报道留在来源说明里。
   同一件事的报道里有官方（tier gov）的直接用；采集源没有这家官方网站的，手工登记在这里：
   match = 这件事任一篇报道链接里的一段（原文或 also），url = 官方原文，source = 来源名 */
const OFFICIAL_LINKS = [

  { match: 'theverge.com/ai-artificial-intelligence/1034815/', url: 'https://oag.ca.gov/news/press-releases/it%E2%80%99s-golden-state-not-wild-west-attorney-general-bonta-sues-openai-over', source: '加州总检察长办公室' },
];
/** 这件事的官方原文 { url, source }；条目本身就是官方发布的不用另找，返回 null */
function officialOf(it) {
  if (it.tier === 'gov') return null;
  const urls = [it.url].concat((it.also || []).map(a => a && a.url)).filter(Boolean).map(String);
  const m = OFFICIAL_LINKS.find(o => urls.some(u => u.includes(o.match)));
  if (m) return { url: m.url, source: m.source };
  const g = (it.also || []).find(a => a && a.tier === 'gov' && /^https?:\/\//.test(a.url || ''));
  return g ? { url: g.url, source: srcName(g) } : null;
}
const HOT_HOURS = 48;
const HOT_FIRST_MAX = 7 * 86400e3;   // 热点窗口按最新一篇报道算时，首篇最早 7 天前
const HOT_POOL_MAX_AGE = 6 * 3600e3;   // 栏目外候选（publish.js 写的 state/hot-pool.json）超过 6 小时没更新就不用
const AIHOT_FILE = path.join(store.STATE_DIR, 'aihot-hot.json');
const AIHOT_HOT_URL = 'https://aihot.news/api/v1/hot-topics';
const AIHOT_GAP = 30 * 60e3, AIHOT_MAX_AGE = 3 * 3600e3;
const POINT_MAX = 48;

/* 来源显示名：去掉末尾的括注（「（RSS）」「（安全研究）」）；聚合检索的来源（「中文AI安全动态」等）不是真正的出处，写原文网站 */
const srcName = it => {
  let s = String(it.source || '').replace(/\s*[（(][^（）()]*[）)]\s*$/, '').trim();
  if (!s || /^中文/.test(it.source)) { try { s = new URL(it.url).hostname.replace(/^www\./, ''); } catch (e) { /* 留原名 */ } }
  return s;
};
/* 看点句：有编辑推荐语直接用；否则从摘要里摘一句。逐句看，句首的时间、「据……报道」「随着……」等铺垫分句和复述标题的分句去掉，
   余下的分句拼到 POINT_MAX 字以内；不带中文、带网址或太短（作者署名、广告语）的不用；一句都摘不出时不写 */
const LEAD_RE = /^(近日|日前|近期|此前|目前|日前消息|据.{0,24}(报道|消息|介绍|获悉)|当地时间.*|北京时间.*|\d{4}\s*年.*|\d{1,2}\s*月\s*\d{1,2}\s*日.*|随着.*|在.{0,30}(中|期间|之际|背景下)|作为.*)$/;
const bigrams = t => { const o = new Set(); t = String(t).replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase(); for (let i = 0; i < t.length - 1; i++) o.add(t.slice(i, i + 2)); return o; };
const overlap = (a, title) => { const A = bigrams(a), B = bigrams(title); if (!A.size) return 1; let n = 0; A.forEach(x => { if (B.has(x)) n++; }); return n / A.size; };
/* 截断到 max 字以内：优先落在句末（。！？，英文 . ! ? 后跟空格）——整句保留、不加省略号；其次分号、逗号处加省略号；
   实在没有标点时在词边界加省略号，不把英文单词截成两半（如「OpenAI Mode…」） */
function cut(t, max) {
  max = max || POINT_MAX;
  t = String(t).trim();
  if (t.length <= max) return t;
  const min = Math.floor(max * 0.4), s = t.slice(0, max);
  let end = -1;
  s.replace(/[。！？]|[.!?](?=\s)/g, (m, i) => { if (i >= min && !/\d/.test(s[i - 1] + (s[i + 1] || ''))) end = i; return m; });
  if (end >= 0) return s.slice(0, end + 1);
  const r = t.slice(0, max - 1);
  let at = -1;
  r.replace(/[；;]/g, (m, i) => { if (i >= min) at = i; return m; });
  if (at < 0) r.replace(/[，,、：:](?=\s?\S)/g, (m, i) => { if (i >= min) at = i; return m; });
  if (at >= 0) return r.slice(0, at).replace(/[\s，、：:,;；]+$/, '') + '…';
  let w = r;
  if (/[A-Za-z0-9]$/.test(r) && /^[A-Za-z0-9]/.test(t.slice(max - 1))) w = r.replace(/[A-Za-z0-9][\w.+\-’']*$/, '');   // 截在英文单词中间：退到词首
  w = w.replace(/[\s，、：:,;；\-–—(（]+$/, '');
  return (w.length >= min ? w : r) + '…';
}
/* 推荐语里写给读者的分句（「，读者可以看到……」「可据此了解……」）有机器腔，也没说这件事本身：去掉（2026-11-13 A5） */
const READER_RE = /(读者|大家|用户)(可以|可|能够|能|将)|可据此|据此可|借此可|可以据此|值得(读者)?关注|对.{0,8}(有|具有).{0,4}(参考|借鉴)(价值|意义)/;
function factOf(reason) {
  const out = [];
  for (const sent of String(reason || '').replace(/\s+/g, ' ').split(/(?<=[。！？])/)) {
    const cl = sent.split(/(?=[，,；;])/);
    const i = cl.findIndex(c => READER_RE.test(c));
    const keep = (i < 0 ? cl : cl.slice(0, i)).join('').replace(/^[，,；;\s]+|[，,；;\s]+$/g, '');
    if (keep) out.push(/[。！？]$/.test(keep) ? keep : keep + '。');
  }
  const s = out.join('');
  return s.replace(/[\s\p{P}]/gu, '').length >= 12 ? s : '';
}
/* 常见英文缩写第一次出现时带中文（每周要点用）：没收进来的保持原样 */
const ABBR = [['CoT', '思维链'], ['RAG', '检索增强生成'], ['MCP', '模型上下文协议'], ['RLHF', '基于人类反馈的强化学习'], ['SOC', '安全运营中心'], ['LLM', '大语言模型']];
const withAbbr = s => ABBR.reduce((t, [a, zh]) => (t.includes(zh) ? t : t.replace(new RegExp('\\b' + a + '\\b(?![（(])\\s?'), a + '（' + zh + '）')), s);   // 括号后不留空格
/** 一句话看点。opts.summaryFirst：先用摘要的第一句（每周要点，2026-11-13 A5「写事实：谁、做了什么、结果」）；默认先用编辑推荐语（首页今日看点） */
function pointOf(it, max, opts) {
  max = max || POINT_MAX;
  const fromReason = () => { const f = factOf(require('./parse').publicReason(it.reason)); return f ? cut(f, max) : ''; };
  if (!(opts && opts.summaryFirst) && it.reason) { const r = fromReason(); if (r) return r; }
  const s = pointFromSummary(it, max) || (opts && opts.summaryFirst && it.reason ? fromReason() : '');
  return s && opts && opts.summaryFirst ? withAbbr(s) : s;
}
/* 2026-12-06 健康检查第 11 项：① 摘要开头的署名（「《Infosecurity Magazine》副主编：」）先去掉，原来要点只剩署名；
   ② 不从「以及 / 并且 / 同时……」开头的半句起头（Microsoft「了解……如何加速了……入侵，以及防御者如何检测、遏制和缓解此类活动」原来去掉前半句、只剩后半句） */
const BYLINE_HEAD_RE = /^\s*《[^》]{1,30}》\s*(副主编|主编|编辑|记者|撰稿人|特约撰稿人|通讯员)\s*[：:]\s*|^\s*[^，。：:]{1,20}(副主编|主编|记者|撰稿人|通讯员)\s*[：:]\s*/;
const CONJ_HEAD_RE = /^(以及|并且|而且|同时|此外|另外|及|和|并|而|但|但是|或者|或)/;
function pointFromSummary(it, max) {
  const title = (it.titleZh || '') + ' ' + (it.title || '');
  const sents = String(it.summaryZh || it.summary || '').replace(/\s+/g, ' ').replace(/^(引言|导读|摘要|编者按)[：:\s]*/, '').replace(BYLINE_HEAD_RE, '').split(/[。！？；|]|…{1,2}|\.\.\./);
  for (const sent of sents) {
    let cl = sent.replace(/^[^，。]{0,12}?\d{1,2}\s*月\s*\d{1,2}\s*日电[—\-－\s]*/, '').split(/[，,]/).map(c => c.trim()).filter(Boolean);
    /* 铺垫分句去掉；与标题大半重合的分句，后面还有像样的分句（12 字以上）时也去掉；后一分句是连词开头的半句时不去 */
    while (cl.length > 1 && !CONJ_HEAD_RE.test(cl[1]) && (LEAD_RE.test(cl[0]) || overlap(cl[0], title) >= 0.7 || (overlap(cl[0], title) >= 0.4 && cl[1].length >= 12))) cl.shift();
    if (cl.length === 1 && overlap(cl[0], title) >= 0.75) continue;   // 整句是标题的复述
    if (CONJ_HEAD_RE.test(cl[0] || '')) continue;   // 连词开头的半句不单独做要点
    let out = cl[0] || '';
    for (let i = 1; i < cl.length && out.length + 1 + cl[i].length <= max; i++) out += '，' + cl[i];
    out = out.replace(/^(我们|研究人员|研究者)(?=发现|表示|指出|认为)/, '').trim();
    if (out.length >= 12 && /[一-鿿]{4}/.test(out) && !/https?:|www\.|\[|\d{4}\s*年\s*\d{1,2}\s*月$/.test(out)) return cut(out, max);
  }
  return '';
}
/* AIHOT 热点与我们条目的对应：原文链接相同（忽略协议、www、末尾斜杠与查询串），或标题里至少 2 个相同的专有英文词 */
const normUrl = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '').toLowerCase() + x.pathname.replace(/\/+$/, ''); } catch (e) { return ''; } };
const TOKEN_STOP = new Set(['openai', 'google', 'anthropic', 'microsoft', 'meta', 'nvidia', 'apple', 'amazon', 'model', 'models', 'agent', 'agents', 'the', 'and', 'for', 'with', 'from', 'new', 'api', 'llm', 'llms', 'ai']);
const tokens = t => new Set((String(t).toLowerCase().match(/[a-z][a-z0-9.+-]{2,}|[a-z]+-?\d[\w.-]*/g) || []).map(w => w.replace(/[.-]+$/, '')).filter(w => w.length >= 3 && !TOKEN_STOP.has(w)));
function aihotOf(it, topics) {
  if (!topics || !topics.length) return null;
  const urls = new Set([it.url].concat((it.also || []).map(a => a.url)).map(normUrl).filter(Boolean));
  const tk = tokens((it.title || '') + ' ' + (it.titleZh || ''));
  return topics.find(t => (t.url && urls.has(normUrl(t.url))) || [...tokens(t.title)].filter(w => tk.has(w)).length >= 2) || null;
}
/* 对上 AIHOT 同一个话题的几条合并成一条：留热度最高的（arr 已按热度排好），其余条目连同它们合并的报道并入它的 also（按链接去重） */
function mergeSameTopic(arr) {
  const by = new Map(), out = [];
  for (const it of arr) {
    const k = it._ah && (it._ah.aihot || it._ah.url || it._ah.title);
    const keep = k && by.get(k);
    if (!keep) { const c = k ? Object.assign({}, it, { also: (it.also || []).slice() }) : it; if (k) by.set(k, c); out.push(c); continue; }
    const have = new Set([keep.url].concat(keep.also.map(a => a.url)));
    [{ source: it.source, url: it.url, date: it.date, tier: it.tier }].concat(it.also || []).forEach(a => { if (a.url && !have.has(a.url)) { have.add(a.url); keep.also.push(a); } });
  }
  return out;
}
/* 同一件事合并（events.sameEvent）：arr 已按热度排好，留排在前面的，其余条目和它们的 also 并进它的 also（按链接去重） */
function mergeEvents(arr) {
  return require('./events').groupEvents(arr).map(x => {
    const dups = x._dups; delete x._dups;
    if (!dups.length) return x;
    const have = new Set([x.url].concat((x.also || []).map(a => a.url))), also = (x.also || []).slice();
    for (const d of dups) [{ source: d.source, url: d.url, date: d.date, tier: d.tier, title: d.title }].concat(d.also || [])
      .forEach(a => { if (a.url && !have.has(a.url)) { have.add(a.url); also.push(a); } });
    return Object.assign(x, { also });
  });
}
/* 进热点必须对题（2026-11-14 B1）：不能只因为多家报道就上榜（「专栏：智能体时代的创新与治理 |《2026中国银行业排行榜200强研究」曾排第 1）。
   标题（含译文）须带治理词或安全词，且不是排行榜、宣传稿、活动论坛、行业舆情、产品使用指南（publish.js GOV_OFFTOPIC） */
function onTopic(it) {
  const T = require('./publish')._topic, t = (it.titleZh || '') + ' ' + (it.title || '');
  return !T.govOffTopic(it.title, it.titleZh, it) && !T.safetyOffTopic(it, it.titleZh) && !T.manualExcluded(it) && (T.govTitle(t) || T.isSafety(t, '', true));   // 安全动态的四类不对题（B1 第二步）也不上热点；人工排除表里的也不上（2026-11-16）
}
/* 论文和教程不进热点（2026-11-13 A4）：它们可以留在安全动态里。
   category 是 AIHOT 给的分类，偶尔把安全事件标成 paper（2026-11-29：「Hugging Face 上 5 个含隐藏恶意软件的 GGUF 模型」，malspark 博客）：
   标题有事件词、又没有研究类词（研究、论文、评测、基准……）的不按 AIHOT 的 paper / tip 算；arXiv 与教程类标题照旧算 */
const RESEARCH_RE = /研究|论文|基准|评测|评估|测试|实验|\bstud(y|ies)\b|\bpapers?\b|research|benchmark|evaluat/i;
const aihotPaper = it => { if (!/^(paper|tip)$/.test(it.category || '')) return false; const t = (it.titleZh || '') + ' ' + (it.title || ''); return !(INCIDENT_RE.test(t) && !RESEARCH_RE.test(t)); };
const isPaperOrTutorial = it => aihotPaper(it) || /arxiv/i.test(it.source || '') || /(^|\.)arxiv\.org\//.test(String(it.url || '').replace(/^https?:\/\//, ''))
  || /教程|入门|手把手|速成|tutorial|how[- ]to|guide to|walkthrough|cookbook/i.test((it.titleZh || '') + ' ' + (it.title || ''));
/* 单一来源的技术文章：技术社区与博客平台、漏洞分析与复现类标题 */
const TECH_SRC_RE = /先知社区|鲸智社区|CSDN|看雪|博客园|掘金|知乎专栏|SegmentFault|51CTO博客|Medium/i;
const TECH_TITLE_RE = /详解|浅析|浅谈|复现|实战|源码|代码审计|利用链|分析|原理|剖析|踩坑|deep dive|write-?up|\bPoC\b/i;
const isTechSingle = it => TECH_SRC_RE.test(it.source || '') || TECH_TITLE_RE.test((it.titleZh || '') + ' ' + (it.title || ''));
/* 安全事件（见 INCIDENT_BONUS）：安全动态的六类之一、标题有事件词，且不是周报合集、论文教程、技术解析 */
const isIncident = it => { const t = (it.titleZh || '') + ' ' + (it.title || ''); return SAFETY_TYPE_RE.test(it.type || '') && INCIDENT_RE.test(t) && !DIGEST_RE.test(t) && !isPaperOrTutorial(it) && !isTechSingle(it) && !/收购|并购|\bto (?:buy|acquire)\b|\bacquir(?:e|es|ed|ing)\b|\bacquisition\b/i.test(t); };   // 收购不算事件（2026-12-24 HL1224，同 lead-rule.js BIZ_RE）
const secNewsSingle = it => isIncident(it) && SEC_NEWS.has(String(it.source || '').trim());
/* 海外专家评论加分：海外观点里直接引用了这件事（帖子链接到这条或同一事件的其他报道，
   experts-data.json 的 about.url / ref）的专家，每人 EXPERT_BONUS 分，最多 EXPERT_MAX 人；同一人发多条算一次。
   只算「AI 安全」「网络安全」两组（group ai / cyber）：「AI 业界」多是公司负责人，给自家产品发帖不算。按标题关键词「同一对象」对上的（experts.attachHot 的 sameObj）
   照常显示「观点」，但可能误配，不加分。专家转发同一网站上的文章（帖子与报道同站，如自己博客）也不算。11-28 的数据：ARTEX（Karthik H R 引用）139 → 154 排第 1，
   瑞士 AI 协助攻破关键基础设施（Pawan Chawla 引用）112 → 127 */
const EXPERT_BONUS = 15, EXPERT_MAX = 3;
const EXPERT_GROUP_RE = /^(ai|cyber)$/;
function expertsOf(it, posts) {
  if (!Array.isArray(posts) || !posts.length) return [];
  const { normalizeUrl } = require('./parse'), norm = u => normalizeUrl(u) || u;
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
  const urls = new Set([it.url].concat((it.also || []).map(a => a && a.url)).filter(Boolean).map(norm));
  const hosts = new Set([...urls].map(host).filter(Boolean));
  const got = new Map();
  for (const o of posts) {
    if (!o || !o.who || got.has(o.who) || !EXPERT_GROUP_RE.test(o.group || '')) continue;
    if (urls.has(norm(o.url)) || hosts.has(host(o.url))) continue;   // 帖子就是这篇报道，或与报道同站（自家内容）
    const refs = [o.about && o.about.url, o.ref].filter(Boolean).map(norm);
    if (refs.some(r => urls.has(r))) got.set(o.who, o);
  }
  return [...got.values()];
}
const expertBonus = (it, posts) => Math.min(EXPERT_MAX, expertsOf(it, posts).length) * EXPERT_BONUS;
/* 个人社媒转述不当头条（2026-11-19 内容体检 3）：X、Bluesky 等个人账号（信源级别不是官方 / 机构）不能做热点的主条目。
   同一件事里有官方或机构的报道，就换成它当主条目（标题、链接用它的，原条目并入 also）；没有就不上热点 */
const SOCIAL_RE = /^https?:\/\/(www\.|mobile\.)?(x\.com|twitter\.com|bsky\.app|threads\.net|weibo\.com|m\.weibo\.cn)\//i;
const isPersonalSocial = it => SOCIAL_RE.test(it.url || '') && !/^(gov|org)$/.test(it.tier || '');
function firstHand(it, byUrl) {
  if (!isPersonalSocial(it)) return it;
  const off = (it.also || []).map(a => Object.assign({}, byUrl.get(a && a.url) || {}, a)).find(a => /^(gov|org)$/.test(a.tier || '') && a.title && /^https?:\/\//.test(a.url || ''));
  if (!off) return null;
  const full = byUrl.get(off.url) || off;
  const also = [{ source: it.source, url: it.url, date: it.date, tier: it.tier, title: it.title }].concat((it.also || []).filter(a => a && a.url !== off.url));
  const o = Object.assign({}, it, { title: full.title || off.title, url: off.url, source: full.source || off.source, tier: off.tier, date: full.date || off.date || it.date, also });
  if (full.titleZh) o.titleZh = full.titleZh; else delete o.titleZh;
  return o;
}
/* 热点标题必须是中文（2026-11-19 内容体检 2）：没有译文的英文标题不上 */
const zhTitle = it => /[一-鿿]{2}/.test(it.titleZh || it.title || '');
const ahUsed = it => !!it._ah && (it._ah.sourceCount || 0) > 1 + (it.also || []).length;   // 家数用的是 AIHOT 的数
const nOf = it => Math.max(1 + (it.also || []).length, it._ah ? it._ah.sourceCount || 0 : 0);
/* 来源名单按报道时间从新到旧取（2026-12-08，同安全动态卡片「另外 N 家也报道了」）：没有时间的放最后，同一时间保持原来的先后 */
const alsoTs = a => { const t = Date.parse(a && a.date); return Number.isFinite(t) ? t : -Infinity; };
const alsoByTime = arr => (arr || []).map((a, i) => [a, i]).sort((x, y) => (alsoTs(y[0]) - alsoTs(x[0])) || (x[1] - y[1])).map(x => x[0]);
const brief = (it, links) => {
  const src = srcName(it), names = [];
  alsoByTime(it.also).forEach(a => { const n = srcName(a); if (n && n !== src && !names.includes(n)) names.push(n); });
  if (it._ah) (it._ah.sourceNames || []).forEach(nm => { const n = srcName({ source: nm }); if (n && n !== src && !names.includes(n)) names.push(n); });
  const o = { date: it.date, title: it.title, source: it.source || '', url: it.url, src, n: nOf(it) };
   // 家数取两边较大的，不按名字并集算（同一家在两边写法可能不同）
  names.splice(o.n - 1);
  if (it._ah) o.aihot = { n: it._ah.sourceCount || 0, url: it._ah.aihot || '', used: ahUsed(it) };
  ['titleZh', 'score', 'tier'].forEach(k => { if (it[k] != null && it[k] !== '') o[k] = it[k]; });
  /* 类别（2026-11-29 今日看点改版）：安全动态的类型（漏洞与事件、智能体安全……），页面按它定头条视觉的配色和列表里的类别名；治理条目没有 */
  if (SAFETY_TYPE_RE.test(it.type || '')) o.type = it.type;
  if (names.length) o.also = names.slice(0, 7);
  /* 同一件事其他报道的链接（[来源名, 链接]，官方 / 机构发布在前，最多 OTHERS_MAX 条）：这条自己没有可用的图时，先借它们的图（参照 AIHOT 日报头图），
     再往下一条找——免得图和标题对不上（2026-11-06 GPT-6 Cyber 没图，第 2 条以后的图配到了第 1 条旁边） */
  const others = [], seenU = new Set([it.url]);
  (it.also || []).slice().sort((a, b) => Number(/^(gov|org)$/.test(b.tier)) - Number(/^(gov|org)$/.test(a.tier)))
    .forEach(a => { if (a && /^https?:\/\//.test(a.url || '') && !seenU.has(a.url) && others.length < OTHERS_MAX) { seenU.add(a.url); others.push([srcName(a) || '', a.url]); } });
  if (others.length) o.others = others;
  if (it.tier === 'gov') o.official = '官方发布'; else if (it.tier === 'org') o.official = '机构发布';
  /* 标题链接（2026-11-17）：官方原文优先；原文国内打不开（CN_BLOCKED）或查出失效时，换同一件事国内能打开的报道（见 linkcheck.choose）。
     url 不变（配图、走势仍按原文链接算）；只有选中的不是原文、或原文有问题时才写 link */
  const off = officialOf(it), lk = require('./linkcheck').choose({ url: it.url, src: o.src, off: off && off.url !== it.url ? off : null, others: o.others, aihot: o.aihot && o.aihot.url }, links);
  if (lk.url !== it.url || lk.note) o.link = lk;
  /* 海外观点（2026-11-18）：有海外专家评论这件事的，带上是谁（页面在来源说明里写「海外观点」） */
  if (Array.isArray(it.experts) && it.experts.length) o.experts = it.experts.slice(0, 5).map(x => Object.assign({ who: x.who, name: x.name, url: x.url }, x.zh ? { zh: x.zh } : {}));
  const point = pointOf(it); if (point) o.point = point;
  if (it.related && it.related.length) o.laws = it.related.slice(0, 2);
  const sum = String(it.summaryZh || it.summary || '').replace(/\s+/g, ' ').trim();
  /* 2026-11-21：简述补长到约 150 字后，按整句截到 160 字以内（原来硬截 140 字加「…」） */
  if (sum) { const E = require('./enrich'); o.sum = E.ledeLen(sum) > 170 ? E.cutLede(sum, E.LEDE.cjkMin, E.LEDE.cjkMax) : sum; }
  return o;
};

/**
 * 由数据算出今日看点（不读写文件，便于自测）。
 * @param pool  两个视图的条目；tops 四个榜单当前前 10 名（digest.boardTops）；snaps 已有快照（旧的在前）
 * @returns { out: data/daily.json 的内容, snaps: 更新后的快照 }
 */
const tierOfHot = it => it.tier || require('./publish')._tier.tierOf(it);   // 数据文件里的条目带 tier；没有的按信源现算
const heatParts = (it, posts) => [it.score || 0, Math.min(ALSO_MAX, ALSO_BONUS * (nOf(it) - 1)), /^(gov|org)$/.test(it.tier) ? OFFICIAL_BONUS : 0, isIncident(it) ? INCIDENT_BONUS : 0, expertBonus(it, posts)];
/* 经一篇共同报道桥接的同一件事合并（2026-11-29）：日本 AI 法修正草案，Startup Fortune（热点第 1）合并了 Superpower Daily，
   Superpower Daily 又合并了 Tech Times，但 Startup Fortune 与 Tech Times 标题差得远（罚款 / 核实用户身份），两条各算各的。
   bridge：网址 → 这篇报道自己合并的报道网址（当前视图、栏目外候选与往期归档里各条目的 also）。arr 已按热度排好：
   排前面的条目，其网址、also 里的网址，以及 also 里每篇报道自己合并的网址（只跨一层，不再往下传，免得连成一大串）都归它；
   后面只有一家报道的条目，网址落在里面的并进来 */
function bridgeMerge(arr, bridge, extra) {
  if (!bridge || !bridge.size) return arr;
  const owner = new Map(), out = [];
  /* extra：已出热点窗口、但首篇还在 HOT_FIRST_MAX 内的单一来源条目——只并入，自己不当热点（2026-11-29 上线后：
     Tech Times 11-26 14:15 发，11-29 14:15 满 72 小时出了窗口，14:34 那次日本法案又从 5 家掉回 4 家；直接合并的 also 不论新旧都算，桥接的也应一样） */
  for (const it of arr.concat((extra || []).map(x => Object.assign({ _absorbOnly: true }, x)))) {
    if (it._absorbOnly && (it.also || []).length) continue;
    const own = [it.url].concat((it.also || []).map(a => a && a.url)).filter(Boolean);
    /* 只并入单一来源的条目：两条各自已有多家报道的，发布时就判定为两件事，不靠桥接合并
       （用 11-27 线上数据回放：「我国牵头制定78项人工智能国际标准」这类综述同时并了「生成式 AI 治理国际标准提案」与「ISO/IEC 5259-4」，两件事曾被并成一条） */
    const keep = own.length === 1 ? owner.get(it.url) : null;
    if (!keep) {
      if (it._absorbOnly) continue;
      const c = Object.assign({}, it, { also: (it.also || []).slice() });
      out.push(c);
      for (const u of own) { if (!owner.has(u)) owner.set(u, c); for (const v of bridge.get(u) || []) if (!owner.has(v)) owner.set(v, c); }
      continue;
    }
    const have = new Set([keep.url].concat(keep.also.map(a => a && a.url)));
    [{ source: it.source, url: it.url, date: it.date, tier: it.tier, title: it.title }].concat(it.also || [])
      .forEach(a => { if (a && a.url && !have.has(a.url)) { have.add(a.url); keep.also.push(a); } });
  }
  return out;
}
/** 由条目列表（含往期归档）建 bridgeMerge 用的表：网址 → also 里的网址 */
function bridgeOf(items) {
  const m = new Map();
  for (const it of items || []) {
    if (!it || !it.url || !(it.also || []).length) continue;
    const s = m.get(it.url) || new Set();
    it.also.forEach(a => { if (a && a.url && a.url !== it.url) s.add(a.url); });
    m.set(it.url, s);
  }
  return new Map([...m].map(([k, s]) => [k, [...s]]));
}
/** @param aihot AIHOT 热点（refreshAihot 存的 topics；可省略）  @param exPosts 海外观点帖子（experts-data.json 的 items；可省略，省略时没有专家评论加分）
 *  @param bridge bridgeOf() 建的表（可省略，省略时只用 pool 里各条目的 also） */
function build(now, pool, tops, snaps, aihot, links, exPosts, bridge) {
  bridge = bridge || bridgeOf(pool);
  links = links || { urls: {} };   // 链接检查结果（linkcheck.load()）；自测不传时只按 CN_BLOCKED 判断
  const rk = it => heatParts(it, exPosts).reduce((a, b) => a + b, 0);
  const seen = new Set();
  pool = pool.filter(it => it.url && !seen.has(it.url) && seen.add(it.url) && AI_TITLE.test((it.titleZh || '') + ' ' + (it.title || '')) && !isPaperOrTutorial(it) && onTopic(it))
    .map(it => { const ah = aihotOf(it, aihot); return ah ? Object.assign({}, it, { _ah: ah }) : it; });
  const byUrl = new Map(pool.map(it => [it.url, it]));
  const order = (a, b) => rk(b) - rk(a) || String(b.date).localeCompare(String(a.date));
  /* 两个栏目里同一件事（网址不同）合并成一条，报道家数才准（2026-11-13 A2/A4） */
  /* 多家报道的事件按最新一篇报道的时间算窗口（2026-11-16）：「Cursor 披露恶意 Claude Code 扩展调查结果」首篇 11-13 20:00，IT之家 11-14 还在跟进，
     原来按首篇算，满 72 小时就掉出热点。首篇超过 HOT_FIRST_MAX 的不再算（防止旧事被零星转载一直挂着） */
  const lastOf = it => (it.also || []).reduce((t, a) => { const x = new Date(a && a.date).getTime(); return x > t && x <= now + 5 * 60e3 ? x : t; }, new Date(it.date).getTime());
  const inFirst = it => { const t = new Date(it.date).getTime(); return t <= now + 5 * 60e3 && now - t <= HOT_FIRST_MAX; };
  const cands = h => bridgeMerge(mergeEvents(mergeSameTopic(pool.filter(it => inFirst(it) && now - lastOf(it) < h * 3600e3).sort(order)).sort(order)).sort(order), bridge,
    pool.filter(it => inFirst(it) && now - lastOf(it) >= h * 3600e3)).sort(order)   // 出了窗口的只供桥接并入（见 bridgeMerge 的 extra）
    .map(it => firstHand(it, byUrl)).filter(it => it && zhTitle(it))
    .filter(it => nOf(it) >= 2 || !isTechSingle(it));   // 只有一家的技术文章（漏洞解析、复现、教程类博客）不拿来凑数
  const regular = it => nOf(it) >= 2 || /^(gov|org)$/.test(tierOfHot(it)) || secNewsSingle(it);
  const within = h => cands(h).filter(regular);   // 例外（2026-11-28）：专业安全新闻媒体单独报道的安全事件可进，只补第 4、5 名（前 3 名下面从多家报道的里选）   // 只有一家报道的，来源须是官方或机构；媒体单一来源不进（「自变量 GreatWall 完成备案」厂商宣传稿，2026-11-14 B1 补漏）。不足 5 条就少放
  let hours = HOT_HOURS, hot = within(HOT_HOURS);
  if (hot.length < HOT_TOP) { hours = 72; hot = within(72); }

  /* 多家报道的事件优先（2026-11-13 A4）：有的话前 3 名从这些事件里选；
     其余名额按热度补，不足 5 条就少放 */
  const multi = hot.filter(it => nOf(it) >= 2), lead = multi.slice(0, 3);
  hot = lead.concat(hot.filter(it => !lead.includes(it)).sort(order)).slice(0, HOT_TOP);
  /* 不足 HOT_TOP 条：主流媒体单独报道的补在后面（见 MAINSTREAM_SINGLE） */
  if (hot.length < HOT_TOP) hot = hot.concat(cands(hours).filter(it => !regular(it) && MAINSTREAM_SINGLE.test(String(it.source || '').trim()) && !hot.some(h => h.url === it.url))
    .slice(0, Math.min(MS_MAX, HOT_TOP - hot.length)));
  snaps = (snaps || []).filter(s => now - new Date(s.at).getTime() <= KEEP_MS);
  const prev = snaps.filter(s => s.hot && now - new Date(s.at).getTime() >= TREND_BACK).pop();
  const trendOf = (it, i) => { if (!prev) return null; const j = prev.hot.indexOf(it.url); return j < 0 ? 'new' : j > i ? 'up' : j < i ? 'down' : 'same'; };
  const last = snaps[snaps.length - 1];
  if ((tops.length || hot.length) && (!last || now - new Date(last.at).getTime() >= SNAP_GAP)) {
    snaps.push({ at: new Date(now).toISOString(), algo: algoOf(tops), boards: Object.fromEntries(tops.map(b => [b.key, b.top])), hot: hot.map(it => it.url) });
  }
  const older = snaps.filter(s => now - new Date(s.at).getTime() >= DAY);
  const base = older.length ? older[older.length - 1] : (snaps.length > 1 ? snaps[0] : null);

  const out = {
    updated: new Date(now).toISOString(), hours, trendSince: prev ? prev.at : null, aihotUsed: hot.some(ahUsed),
    hot: hot.map((it, i) => { const xs = (!Array.isArray(it.experts) || !it.experts.length) ? expertsOf(it, exPosts) : [];
      if (xs.length) it = Object.assign({}, it, { experts: xs.slice(0, 5).map(o => Object.assign({ who: o.who, name: o.name, url: o.url }, o.zh ? { zh: o.zh } : {})) });
      return Object.assign(brief(it, links), { heat: rk(it), hb: heatParts(it, exPosts), trend: trendOf(it, i) }); }),
    since: base ? base.at : null,
    boards: tops.map(b => ({ key: b.key, name: b.name, tab: b.tab, top3: b.top.slice(0, 3), top: b.top.slice(0, 10), changes: base && base.boards && base.boards[b.key] && sameAlgo(base, b) ? diffBoard(b.top, base.boards[b.key]) : null })),
  };
  return { out, snaps };
}

/* ---- 首页「海外观点」一行：从 data/experts-data.json 里每天挑 1 条，挑法全在服务器，页面只管显示 ----
   候选：近 EX_HOURS 小时、有中文标题的观点（experts-data.json 已按 experts.js 的规则去掉政治、广告、自我推广）。
   排序：① 评论的正是今天前 5 条热点之一（热点那行同时标头像）；② 机构账号（AISI / NCSC / CISA）；③ AI 安全方向（ai）> AI 业界（industry）> 网络安全（cyber）；
   再按一句话能说清（X / LinkedIn 的「某某：观点」标题）、挂到了动态 / 法规 / 大事记、粉丝数、新旧加减分。周报、播客、合集类往后放。
   同一个人不连续两天出现（按北京时间的日期；只剩他一个候选时照放，不让这一行空着）；当天已选的那条有小幅加分，免得每小时换来换去。
   近 EX_HOURS 小时一条都没有时不写 expert，页面整行不显示，不放旧内容。 */
const EX_FILE = path.join(store.DATA_DIR, 'experts-data.json');
const EX_STATE = path.join(store.STATE_DIR, 'daily-expert.json');
const EX_HOURS = 24;
const EX_MORE = 7;   // 首页：第一条之外最多再放几条（共 8 条；电脑上按右栏剩余高度放得下几条放几条，平板手机轮播）
const EX_FILL_HOURS = 72, EX_TOTAL = 12, EX_CYBER_MIN = 3;   // 首页横向移动的一排（2026-12-25）：近 24 小时的不够 EX_TOTAL 位时，用近 72 小时的补（每人一条、要有头像），补的人里至少 EX_CYBER_MIN 位网络安全专家（按分数他们不加分，容易全排在后面），页面标日期
const EN_MAX = 160;  // 英文版观点一句的最长字数（超出按词截断加省略号）
const EX_ORGS = new Set(['aisi', 'ncsc', 'cisagov']);
const EX_GROUP = { ai: 200, industry: 150, cyber: 0 };
const EX_ROUNDUP = /周报|周刊|周末|每周|本周|播客|合集|汇总|Weekly|Newsletter|Podcast|Roundup|Episode|Edition|第\s*\d+\s*期/i;
const cnDay = t => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);   // 北京时间的日期
const hasZh = s => /[一-鿿]{2}/.test(s || '');
/** 显示的一句话：X / LinkedIn 标题本身就是「某某：观点」；博客、Bluesky 用中文标题或正文第一句，前面补上中文姓 */
function exLine(i, p) {
  const raw = String(i.titleZh || (hasZh(i.title) ? i.title : '') || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if ((i.channel === 'X' || i.channel === 'LinkedIn') && /^[^：:]{1,14}：/.test(raw)) return raw;   // 博客标题里的「第531期周报：」不是人名
  const m = raw.match(/^.*?[。！？!?](?=.)/);
  const s = (m && m[0].length >= 12 ? m[0] : raw).replace(/[。]$/, '');
  const zh = String((p && p.zh) || i.zh || '').replace(/（.*$/, '');
  const short = zh ? zh.split('·').pop() : String(i.name || '').replace(/（.*$/, '');
  return short ? short + '：' + s : s;
}
const exCrisp = i => (i.channel === 'X' || i.channel === 'LinkedIn') && /^[^：:]{1,14}：/.test(String(i.titleZh || i.title || ''));
/** 由数据挑一条（不读写文件，便于自测）。ex = experts-data.json；hot = daily.json 的 hot；st = 上次的状态 { day, who, url, prev } */
function expertPick(now, ex, hot, st) {
  const today = cnDay(now);
  st = st && st.day ? Object.assign({}, st) : {};
  if (st.day !== today) { st = { day: today, prev: st.day ? st.who || '' : (st.prev || '') }; }
  const ppl = (ex && ex.people) || {};
  const items = ((ex && ex.items) || []).filter(i => {
    const t = new Date(i.date).getTime();
    return i && i.who && i.url && t <= now + 5 * 60e3 && now - t <= EX_HOURS * 3600e3 && exLine(i, ppl[i.who]);
  });
  /* 首页那一排不够 EX_TOTAL 位时的补位：近 EX_FILL_HOURS 小时、不在 used 里的人，按同样的分数排 */
  const fill = used => {
    const seen = new Set(used), all = [], left = Math.max(0, EX_TOTAL - used.length), cy = i => (i.group || (ppl[i.who] || {}).group) === 'cyber';
    const pool = ((ex && ex.items) || []).filter(i => { const t = new Date(i && i.date).getTime(); return i && i.who && i.url && t <= now + 5 * 60e3 && now - t <= EX_FILL_HOURS * 3600e3 && exLine(i, ppl[i.who]) && (ppl[i.who] || {}).avatar; });
    for (const i of pool.sort((a, b) => score(b) - score(a) || String(b.date).localeCompare(String(a.date)))) { if (seen.has(i.who)) continue; seen.add(i.who); all.push(i); }
    const keep = new Set(all.filter(cy).slice(0, Math.min(EX_CYBER_MIN, left)));   // 先给网络安全留位，其余按分数填满
    for (const i of all) { if (keep.size >= left) break; keep.add(i); }
    return all.filter(i => keep.has(i)).map(card);
  };
  if (!items.length) { st.who = ''; st.url = ''; }
  /* 评论的是哪条热点：热点条目上挂的海外观点（publish 时 experts.attach 挂的），或观点自己写的相关动态网址对得上 */
  const hotIdx = i => (hot || []).findIndex(h => (h.experts || []).some(e => e && e.url === i.url) ||
    (i.about && i.about.url && [h.url, h.link && h.link.url].concat((h.others || []).map(o => Array.isArray(o) ? o[1] : o && o.url)).includes(i.about.url)));
  const score = i => {
    const p = ppl[i.who] || {}, hrs = (now - new Date(i.date).getTime()) / 3600e3, line = String(i.titleZh || i.title || '');
    return (hotIdx(i) >= 0 ? 1000 : 0) + (EX_ORGS.has(i.who) ? 300 : 0) + (EX_GROUP[i.group || p.group] || 0) +
      (exCrisp(i) ? 100 : 0) + (i.about || (i.laws || []).length || i.incident ? 80 : 0) +
      Math.min(100, Math.log10((p.followers || 0) + 1) * 15) + Math.max(0, EX_HOURS - hrs) * 2 -
      (EX_ROUNDUP.test(line) ? 250 : 0) + (st.url && i.url === st.url ? 120 : 0);
  };
  const ranked = items.slice().sort((a, b) => score(b) - score(a) || String(b.date).localeCompare(String(a.date)));
  const best = ranked.find(i => !st.prev || i.who !== st.prev) || ranked[0];
  if (best) { st.who = best.who; st.url = best.url; }
  /* 一条观点的显示字段；lineEn：英文版首页用的一句——博客等用英文原题，X / LinkedIn / Bluesky 帖子用「姓名: 原帖第一行」（title 是中文概括）；
     都没有英文时不写，英文版就不放这条 */
  const cutEn = s => s.length > EN_MAX ? s.slice(0, EN_MAX - 1).replace(/\s+\S*$/, '') + '…' : s;
  const card = i => {
    const p = ppl[i.who] || {}, hi = hotIdx(i), raw = String(i.title || '').replace(/\s+/g, ' ').trim();
    const post = String(i.textEn || '').split(/\n/).map(s => s.replace(/\s+/g, ' ').trim()).find(s => s.length >= 12 && !hasZh(s) && !/^https?:\/\/\S+$/.test(s)) || '';
    const o = { who: i.who, name: i.name, line: exLine(i, p), channel: i.channel, date: i.date };
    if (raw && !hasZh(raw)) o.lineEn = cutEn(raw);
    else if (post) o.lineEn = cutEn(String(i.name || '').replace(/（.*$/, '').trim() + ': ' + post);
    if (p.zh || i.zh) o.zh = p.zh || i.zh;
    if (i.role || p.role) o.role = i.role || p.role;
    if (/^\/data\/avatars\/[a-z0-9]+\.(jpg|png|webp|gif)(\?v=[a-f0-9]+)?$/.test(p.avatar || '')) o.avatar = p.avatar;
    if (hi >= 0) o.hot = hi;
    return o;
  };
  if (!best) return { pick: null, st, recent: fill([]) };
  const pick = Object.assign(card(best), { n: items.length, people: new Set(items.map(i => i.who)).size });
  /* 首页再放 EX_MORE 条（2026-11-29 今日看点改版）：按同样的排序往下取，每人一条，不与第一条同一人 */
  const more = [], seen = new Set([best.who]);
  for (const i of ranked) { if (more.length >= EX_MORE) break; if (seen.has(i.who)) continue; seen.add(i.who); more.push(card(i)); }
  if (more.length) pick.more = more;
  return { pick, st, recent: fill([best.who].concat(more.map(m => m.who))) };
}
/** 热点条目上的海外观点补头像（页面在热点那行标头像用） */
function exAvatars(hot, ex) {
  const ppl = (ex && ex.people) || {};
  (hot || []).forEach(h => (h.experts || []).forEach(e => { const a = (ppl[e.who] || {}).avatar; if (/^\/data\/avatars\/[a-z0-9]+\.(jpg|png|webp|gif)(\?v=[a-f0-9]+)?$/.test(a || '')) e.avatar = a; }));
}

/* 今日看点链到站内安全动态卡片、英文标题（2026-12-01 手机提速）：原来页面取完 daily.json 还要依次取 model-safety-data.json、ai-news-data.json
   （压缩后约 54 KB、多两轮排队请求）现场对应，才画得出今日看点；改为这里算好写进每条：card（对应的安全动态卡片网址，没有为空串）、
   titleEn（英文标题，没有为空串），顶层 hlMap: 1 表示已算好，页面见到就直接用。
   规则与页面 loadHighlights 的 hlAdd / hlCard / hlTitleEn 一致（改一处要同步改另一处）：安全动态全部条目，加治理动态近 HL_GOV_DAYS 天、
   没并入安全动态（inSafety）的条目；条目的原文、AIHOT、also 网址与热点的原文、选中链接、其他报道网址按 hlUrlKey（去 www、去末尾斜杠）对应，先到先得 */
const HL_GOV_DAYS = 7;   // 同页面 GOV_DAYS
function hlUrlKey(u) {
  if (!u) return '';
  try { const x = new URL(String(u), 'https://aisecsight.com/'); return x.hostname.replace(/^www\./i, '').toLowerCase() + (x.pathname || '').replace(/\/+$/, '') + (x.search || ''); }
  catch (e) { return String(u).replace(/\/+$/, ''); }
}
const hlIsZh = s => /[\u4e00-\u9fff]/.test(String(s || ''));
/* arch：两个往期归档 { safety, news }。安全动态列表最多 40 条，持续几天的热点
   常已被挤进往期，只查当前列表就对不上、只能链外部原文；当前列表查完再查往期（安全动态往期全部，治理动态往期同上面的规则），
   对上的给 /safety?item=<那条的网址>，电脑版与手机版的安全动态页都会把往期的这一条单独钉在列表上方（电脑版 focusArchItem、手机版 safetyModel 的 pin） */
function hlCards(hot, newsItems, safetyItems, now, arch) {
  /* 对应顺序（2026-12-02）：原文网址相同的卡片（当前列表 → 往期）→ 把它记作「另有报道」/ AIHOT 的卡片（当前列表 → 往期）；各档内先到先得。
     原文就是这一篇的卡片优先（原来取第一张提到它的卡片，会落到把这篇记作另有报道的别的报道上）；页面定位（电脑版 focusDynItem、手机版 safetyModel）同一顺序 */
  const T = [{ own: new Map(), any: new Map() }, { own: new Map(), any: new Map() }], enT = new Map();
  const add = (it, t) => {
    const lk = it.links || {};
    const url = it.url || lk.original || lk.aihot || '';
    if (!url) return;
    const title = it.title || '', te = it.titleEn || (!hlIsZh(title) ? title : '');
    const k0 = hlUrlKey(url); if (k0 && !T[t].own.has(k0)) T[t].own.set(k0, url);
    const us = [url, it.aihotUrl || lk.aihot || ''];
    (Array.isArray(it.also) ? it.also : []).forEach(a => us.push(a && (a.url || (typeof a === 'string' ? a : ''))));
    us.filter(Boolean).forEach(u => { const k = hlUrlKey(u); if (k && !T[t].any.has(k)) T[t].any.set(k, url); if (k && te && !enT.has(k)) enT.set(k, te); });
  };
  (safetyItems || []).forEach(i => add(i, 0));
  const cut = now - HL_GOV_DAYS * 864e5;
  (newsItems || []).forEach(i => { if (!i.inSafety && new Date(i.date).getTime() >= cut) add(i, 0); });
  if (arch) {
    (arch.safety || []).forEach(i => add(i, 1));
    (arch.news || []).forEach(i => { if (!i.inSafety && new Date(i.date).getTime() >= cut) add(i, 1); });
  }
  const order = [T[0].own, T[1].own, T[0].any, T[1].any];
  for (const x of hot || []) {
    const us = [x.url, x.link && x.link.url];
    (x.others || []).forEach(p => us.push(Array.isArray(p) ? p[1] : (p && p.url)));
    const hs = us.filter(u => /^https?:\/\//.test(u || '')).map(hlUrlKey);
    x.card = ''; x.titleEn = '';
    for (const m of order) { const k = hs.find(h => m.has(h)); if (k) { x.card = m.get(k); break; } }
    for (const k of hs) { const t = enT.get(k); if (t) { x.titleEn = t; break; } }
  }
  return hot;
}

function run(now) {
  now = now || Date.now();
  const rd = f => store.readJSON(path.join(store.DATA_DIR, f), null) || {};
  /* 候选 = 两个栏目的条目 + 因栏目名额（同一采集源最多 6 条、全栏 40 条）没选进去的近期条目（2026-11-16）；同一网址只算一次，栏目里的在前 */
  const hp = store.readJSON(require('./publish').HOT_POOL_FILE, null);
  const extra = hp && now - new Date(hp.updated).getTime() <= HOT_POOL_MAX_AGE ? (hp.news || []).concat(hp.safety || []) : [];
  const newsItems = rd('ai-news-data.json').items || [], safetyItems = rd('model-safety-data.json').items || [];
  const pool = newsItems.concat(safetyItems, extra);
  const ah = store.readJSON(AIHOT_FILE, null);
  const topics = ah && now - new Date(ah.at).getTime() <= AIHOT_MAX_AGE ? ah.topics : null;
  const exData = store.readJSON(EX_FILE, null);   // 海外观点：专家评论加分要在排名前用（2026-11-28）
  /* 桥接合并用的 also 表（2026-11-29，见 bridgeMerge）：候选本身加两个往期归档里近 HOT_FIRST_MAX + 3 天的条目（桥接的那篇常已不在栏目里） */
  const recentArch = f => (rd(f).items || []).filter(it => now - new Date(it.date).getTime() <= HOT_FIRST_MAX + 3 * DAY);
  const bridge = bridgeOf(pool.concat(recentArch('ai-news-archive.json'), recentArch('model-safety-archive.json')));
  const { out, snaps } = build(now, pool, boardTops(), (store.readJSON(SNAP, null) || {}).snaps, topics, require('./linkcheck').load(), exData && exData.items, bridge);
  /* 热点配新闻小图（只配一张）：取已有的配图结果（state/thumbs.json）；还没取过的由采集进程异步补（thumbs.runDaily），补好后写回 daily.json */
  const pick = require('./thumbs').dailyChoice(out.hot);   // 按名次第一条有可用图的配一张；前面还有没取过的就先不放，等采集进程取完写回
  if (pick.index >= 0) out.hot[pick.index].img = pick.img;
  hlCards(out.hot, newsItems, safetyItems, now, { safety: rd('model-safety-archive.json').items || [], news: rd('ai-news-archive.json').items || [] }); out.hlMap = 1;   // 每条对应的安全动态卡片与英文标题，页面不用再取两份数据（2026-12-01）
  /* 海外观点一行（2026-11-26）：读不到 experts-data.json 时不写，页面不显示这一行 */
  try {
    const ex = store.readJSON(EX_FILE, null);
    if (ex) {
      /* 栏目外进热点的条目也找海外观点（2026-11-27，见 experts.attachHot）；对象词频按这批候选另算，不动发布用的全局词频 */
      try { const E = require('./events'); require('./experts').attachHot(out.hot, ex.items, E.objectDf(pool.map(it => ({ url: it.url, title: it.title, titleZh: it.titleZh, summary: it.summary, summaryZh: it.summaryZh, date: it.date })))); } catch (e) { /* 出错时照旧 */ }
      exAvatars(out.hot, ex);
      const r = expertPick(now, ex, out.hot, store.readJSON(EX_STATE, null));
      if (r.pick) out.expert = r.pick;
      if (r.recent.length) out.expertRecent = r.recent;   // 首页那一排的补位（2026-12-25）
      store.writeJSON(EX_STATE, r.st, false);
    }
  } catch (e) { /* 海外观点出错不影响今日看点 */ }
  store.writeJSON(SNAP, { snaps }, false);
  store.writeJSON(FILE, out);
  return out;
}

/** 读 AIHOT 公开热点接口，存 state/aihot-hot.json；返回话题数。失败时抛错（调用方记日志，沿用旧缓存） */
async function refreshAihot() {
  const { request, UA_AIHOT, AIHOT_ENCODING } = require('./http');
  const r = await request(AIHOT_HOT_URL, { timeoutMs: 20000, maxBytes: 1024 * 1024, headers: { 'User-Agent': UA_AIHOT, Accept: 'application/json', 'Accept-Encoding': AIHOT_ENCODING } });   // 只发压缩内容（2026-11-29 起，见 http.js）
  if (r.status !== 200) throw new Error('HTTP ' + r.status);
  const j = JSON.parse(r.text());
  const topics = (j.items || []).map(t => ({
    title: String(t.title || ''), url: (t.links && t.links.original) || '', aihot: (t.links && t.links.aihot) || '',
    sourceCount: Number(t.sourceCount) || 0, sourceNames: (t.sourceNames || []).map(String).slice(0, 12), latestAt: t.latestAt || null,
  })).filter(t => t.title);
  store.writeJSON(AIHOT_FILE, { at: new Date().toISOString(), topics }, false);
  return topics.length;
}

module.exports = { hlCards, hlUrlKey, MAINSTREAM_SINGLE, MS_MAX, EX_MORE, isIncident, isPaperOrTutorial, SEC_NEWS, bridgeMerge, bridgeOf, INCIDENT_BONUS, expertsOf, EXPERT_BONUS, EXPERT_MAX, run, build, expertPick, exLine, refreshAihot, FILE, SNAP, AIHOT_FILE, AIHOT_GAP, AI_TITLE, pointOf, cut, srcName, officialOf, OFFICIAL_LINKS };
