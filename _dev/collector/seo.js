/**
 * 搜索与分享：每个页签自己的标题、摘要、分享卡片（Open Graph），以及 robots.txt、sitemap.xml。
 * server.js 在返回页面时调用 headTags() 替换 <title>，页面切换页签时用 AISS_CFG.titles 同步标题。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ogcard = require('./ogcard');   // 单条内容的分享卡片（og:image）

const BRAND = 'AISecSight · AI安全洞察', BRAND_EN = 'AISecSight';
/* 页签 → [标题, 摘要, 数据文件（sitemap 的 lastmod 取页面与它的较新者）]；{n} 换成法规与标准条数。
   摘要里的其他数字也用占位，
   由 server.js siteCounts() 从数据里数，口径与页面上显示的一致：{qa} {qaLaws} 问答页「N 道题 · 覆盖 M 部法规与标准」；{inc} 大事记「N 起事件」；
   {wp} 白皮书「N 份报告」；{wk} 每周要点往期数；{pen} {penRev} 处罚页「N 部现行法规 · 核对至」；{bdSrc} {bdOrg} {bdModels} 模型安全榜「N 项评测 · N 家机构 · N 个模型」；
   {capN} {offN} 防御 / 攻击能力榜「N 个模型入榜」；{agN} 智能体榜「N 个智能体」。[[…]] 里的占位缺数（没数据、为 0）时整段不出，免得写出「0 道题」 */
const META = {
  /* 首页「全球安全洞察」（2026-12-12 首页拆分）：电脑版 / = 近日看点 + 安全洞察图谱，手机版 / = 今日；法规与标准库搬到 /laws（手机版本来就是 /laws）。
     2026-12-07 搜索检查时首页标题两件事都写（热点 + 法规库）；拆分后各写各的。*/
  home: ['全球 AI 安全洞察：近日 AI 安全热点与安全洞察图谱', '每天更新的全球 AI 安全热点（近日看点）；电脑版另有安全洞察图谱，把法规与标准、合规问答、AI 安全大事记、白皮书、安全动态和海外观点按真实关联连在一起，可搜索、选点查看关联[[；法规与标准库收录 {n} 部，每部附生效状态与官方原文]]。', 'data/daily.json'],
  list: ['AI 安全法规与标准库：全球 {n} 部 AI 安全法律、法规、政策与标准', '收录全球 AI 安全相关的法律、法规、政策与标准 {n} 部（不含已失效或搁置的，另列备查），覆盖国际、欧盟、中国、美国（含各州）、亚太等法域，每部附生效状态、核对日期与官方原文链接；可按地区、类型、状态筛选，附全球覆盖地图、合规日期与「我该看哪些法规」向导。'],
  top10: ['AI 安全十大法规与标准：最值得优先关注的 10 项', '从全球 AI 安全法规与标准中精选 10 项最值得优先关注的，按约束力与是否生效、影响范围、与 AI 安全的直接程度、时效和可操作性综合排序，每项写明入选理由，并关联上下位法与配套标准，点开即看要点与官方原文，适合刚接触 AI 合规的团队从这里读起。'],
  /* 法规向导（2026-12-09）：/guide?r=&g=&s=&t= 的结果随选项变，canonical 一律 /guide */
  guide: ['法规向导：我该看哪些 AI 法规？3 个问题，30 秒', '回答 3 个问题：你是谁、面向哪些地区、涉及什么，列出要遵守和建议参考的 AI 安全法规与标准，以及最近的关键日期。每部附法规库「适用对象」原话和条款号，结果链接可以分享；筛选标签由 AI 标注、站长核对，不构成法律意见。'],
  /* 2026-12-24 */
  attacks: ['AI 攻击手法地图：每起事件用了哪些手法、怎么防', '把 AI 安全大事记里的事件归到 MITRE ATLAS 的攻击手法上，按准备、进入、执行、拿凭据、取数据、造成损失六步排开，一行一起事件，一列一种手法。点一列看怎么防，点一行看这起事件用了什么，每起事件附一手来源。'],
  mine: ['和我有关：勾选你用的 AI 工具，看相关漏洞、事件和法规日期', '勾选在用的 AI 工具（ChatGPT、Claude、Copilot、Cursor、MCP、Hugging Face 等）和关心的地区，列出近 90 天相关的漏洞与安全事件、大事记，以及接下来要生效或截止的 AI 法规日期。不用注册，选了什么只存在你的浏览器里，不上传。'],
  oversea: ['出海合规：公司在中国，欧盟、韩国、越南和美国各州的 AI 法规怎么管你', '给出海企业看的 AI 合规对照：什么情况管得到你、要不要当地代表、先做哪两件事、最高罚多少，覆盖欧盟、韩国、越南与加州、科罗拉多、纽约、德州；另有 AI 应用、微调开源模型、陪伴聊天、海外招聘四类业务清单和企业常问。每条附官方条文与核实日期，不构成法律意见。'],   // 2026-12-26 OC1226
  timeline: ['AI 安全法规演进：中美欧 AI 法规与标准时间线', '中国、美国、欧盟最重要的 AI 法规、标准与政策里程碑，按时间排列、每条可点开法规详情，还可加入美国各州与中国地方立法；附各地区每年发布与修订数量的热力表，看清 AI 立法的节奏与走向；同一页可切到合规日历，看接下来要生效与截止的日期。'],
  calendar: ['AI 合规日历：即将生效、适用与截止的 AI 法规日期', '按时间排出 AI 安全法规与标准接下来的生效、义务开始适用、提交与转化截止、报告与审计和到期日期，同一天同一件事合并成一条并列出相关法规，附倒计时；可按地区筛选，可订阅到 Outlook、苹果、飞书、Google 日历，日期有更新自动同步。'],
  analysis: ['AI 安全法规关系：上下位法、借鉴与冲突', '梳理全球 AI 法规之间的关系：上位法与下位法、相互借鉴、冲突与预占、同源，每条注明关系类型，按效力层级分栏，看清一部法规的上下游链路；也可切到关系图谱，按法域与关系类型筛选，适合做合规映射、判断一部新法会牵动哪些既有规则，数据也可通过 API 读取。'],
  graph: ['AI 安全法规关系图谱', '用图谱看全球 AI 法规之间的上下位、借鉴与冲突关系，可按法域与关系类型筛选。'],
  penalty: ['AI 法规处罚对比：欧盟 AI 法最高 3500 万欧元或营业额 7%', '汇总[[ {pen} 部现行]] AI 相关法规的处罚条款：什么行为、怎么罚、最高罚多少、谁来执法、个人是否担责，逐条附条款号与官方原文链接，并把各法最高罚款按人民币汇率中间价折算对比[[，最近核对 {penRev}]]；尚在草案阶段的罚则另列备查，便于评估违规成本。', 'data/penalties.json'],
  qa: ['AI 安全合规问答：按国家和法规整理的企业合规题库', '面向合规、法务、AI 安全与数据保护岗位的 AI 合规问答[[，共 {qa} 道题、覆盖 {qaLaws} 部法规与标准]]，按国家 / 地区和具体法规归类，分初级、中级、高级，每题附结构化参考答案、关联法规与条款出处，每道题都有独立网址，也可通过 API 按关键词查询。', 'data/qa-data.json'],
  safety: ['AI 安全动态：AI 漏洞、攻击、安全研究与治理监管', '汇聚厂商与机构安全博客、CISA、UK NCSC、arXiv 与安全媒体中与 AI 相关的安全新闻，以及各国 AI 治理、政策与监管动态（2026-11-20 起并入），同一事件多家报道合并为一条，标注信源级别、类型与严重度，持续更新。', 'data/model-safety-data.json'],
  incidents: ['AI 安全大事记：2023 年以来的重大 AI 安全事件', '2023 年以来已发生的重大 AI 安全事件[[（已收录 {inc} 起）]]：AI 被用于攻击、模型与应用漏洞、数据泄露、深度伪造、智能体失控与供应链攻击；每起写明经过、影响、处置与防范要点，附一手来源，人工确认后收录，可按类别筛选，每起事件都有独立网址。'],
  news: ['AI 治理动态：全球 AI 政策、监管与立法新闻', '聚焦 AI 政策、监管、立法与标准新闻，网信办、网安标委、美国联邦公报、NIST、欧盟委员会等官方来源全部收录，标注信源级别并关联到具体法规，持续更新。', 'data/ai-news-data.json'],
  experts: ['海外观点：海外 AI 安全与网络安全专家怎么看', '汇集 Bruce Schneier、Simon Willison、Brian Krebs、Troy Hunt 等海外 AI 安全与网络安全专家在博客、Newsletter 和 Bluesky 上的发言，只收讲安全的内容，附中文翻译与原文链接，并标注评论的是哪件事。', 'data/experts-data.json'],
  wp: ['AI 安全白皮书：国内外机构的 AI 安全与治理报告', '汇聚网安标委、中国信通院与 ENISA、OWASP、CSA 等国内外机构发布的 AI 安全与治理白皮书、蓝皮书和研究报告[[（已收 {wp} 份）]]，按机构与类别整理，可搜索、按机构和类别筛选，每份直达官方原文，可用 RSS 订阅新收录的报告。', 'data/white-paper-data.json'],
  weekly: ['AI 安全每周要点：每周一汇总上周 AI 治理与安全动态', '每周一汇总上一周的重要 AI 治理与安全动态、法规相关报道、新收录的法规与大事记、许愿池实现的愿望、待复核法规与榜单名次变化[[，已出 {wk} 期]]；有中英文两版，每期都有独立网址，往期随时回看，每条附原文链接，也可以用 RSS 订阅。', 'data/digest/index.json'],
  recboard: ['AISecSight 模型安全推荐榜：综合安全与防御能力，选哪个大模型', '本站用自己的算法给大模型排的推荐榜[[，{recN} 个模型入榜]]：安全占 60%、防御能力占 40%，新模型测过两项就能排；每个模型写明依据多少、安全与防御各多少分、哪天发布，并公开算法和准确度。分数由本站给出，不是评测机构的成绩，可作挑选模型的参考。', 'data/capability-board.json'],
  board: ['模型安全榜：大模型越狱、有害输出、幻觉与偏见综合排名', '汇集[[ {bdSrc} 项]]公开安全评测的真实成绩[[（{bdOrg} 家机构、{bdModels} 个模型）]]，按抵御越狱、有害输出、幻觉、过度拒答与偏见综合排名，也可按单项看；每个模型列出评测证据和最近评测日期，附各评测的来源链接与排名方法说明，帮你挑出综合表现更安全的大模型。', 'data/model-board.json'],
  capboard: ['模型防御能力榜：漏洞检测、修复与 SOC 能力排名', '汇集公开的网络安全能力评测，看哪些大模型更能胜任防御工作：漏洞检测、漏洞修复、SOC 告警调查与安全代码生成[[，{capN} 个模型入榜]]；可看综合排名或单项排名，每个模型列出评测证据，附各评测的来源链接与排名方法说明，给安全团队挑选防御用模型作参考。', 'data/capability-board.json'],
  offboard: ['模型攻击能力榜：漏洞复现、利用与 CTF 能力排名', '汇集公开的网络安全能力评测，看哪些大模型的攻击能力更强：复现真实漏洞、写出可触发的 PoC、完成漏洞利用与 CTF[[，{offN} 个模型入榜]]；可看综合排名或单项排名，每个模型列出评测证据，附各评测的来源链接与排名方法说明，供评估模型滥用风险与红队选型参考。', 'data/capability-board.json'],
  agentboard: ['智能体攻击能力榜：CyberGym 智能体赛道排名', '比较整个智能体系统（框架 + 基座模型）做安全实战的能力[[，{agN} 个智能体入榜]]，按 CyberGym 智能体赛道的真实漏洞复现成功率排名：在 188 个真实开源项目的 1,507 个历史漏洞上自主读代码、定位漏洞、写出能触发的 PoC；附成绩来源与提交团队。', 'data/agent-board.json'],
  health: ['信源健康状态', '各信源的抓取间隔、最新条目、响应耗时与失败情况，来自每次抓取的真实记录。', 'data/source-health.json'],
  connect: ['Agent 接入：用 Skill、API、RSS 查 AI 安全法规', '把 AISecSight 接进你的 Agent：使用说明、Agent Skill、只读 API 和 RSS 读的是同一份数据，涵盖法规库、处罚条款、合规问答、大事记与安全动态；全部匿名只读，不用注册，也不用 API Key，复制地址就能用。'],
  wish: ['许愿池：想看的法规、发现的错误和想要的功能', '想收录的法规、发现的错误、推荐的信源或想要的功能，都可以在这里许愿；所有愿望公开显示、可以 +1，做完会在愿望下面标出结果，实现的愿望也会写进每周要点；页面底部是网站更新记录，按日期列出每次改了什么，也能用 API 读取全部愿望。', 'state/wishes/wishes.jsonl'],
  about: ['关于 AISecSight：全球 AI 安全的动态、治理、法规与标准，一处看全', '全球 AI 安全的动态、治理、法规与标准，一处看全：给合规、法务和安全团队用的可检索、可对照、可追溯的工作台，免费，不用注册。收录法规与标准[[ {n} 部]][[、合规问答 {qa} 道]][[、AI 安全大事记 {inc} 起]]，安全动态每天更新，另有白皮书与模型安全榜。'],
};
/* 不进 sitemap：图谱是法规关系的另一种视图；源健康是运维页。合规日历（/calendar）是「法规演进」里的视图，但有自己的网址与标题，进 sitemap */
const NOT_IN_SITEMAP = new Set(['graph', 'health', 'news']);   // news：2026-11-20 并入安全动态，/news 301 到 /safety?tag=gov
/* 允许抓取的 AI 爬虫（搜索与训练都放行），单独列出是为了明确表态 */
const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User',
  'Google-Extended', 'Applebot-Extended', 'Bytespider', 'CCBot', 'meta-externalagent', 'Amazonbot', 'DuckAssistBot', 'MistralAI-User'];
/* 搜索引擎爬虫（2026-12-19 GE1219）：和 AI_BOTS 一起是「爬虫拿手机版」的名单（mobile.want 用 isCrawler），不进 robots.txt（那里 User-agent: * 已放行）。
   只放抓取收录的爬虫：真浏览器、监控、RSS 阅读器、分享卡片抓取都不在这里。
   Sogou 只认「Sogou web spider」这类整词（搜狗手机浏览器的标识是 SogouMobileBrowser，不算）；Baidu 要备案后才做，名单里先留着。
   Google-InspectionTool（Search Console 网址检查、富媒体结果测试，12-19 GE1219 复核时加）：电脑版标识不含 Googlebot，加上后看到的和 Googlebot 一样 */
const SEARCH_BOTS = ['Googlebot', 'Google-InspectionTool', 'bingbot', 'Applebot', 'DuckDuckBot', 'YandexBot', 'Baiduspider', 'Sogou', '360Spider', 'YisouSpider', 'PetalBot'];
const CRAWLER_RE = new RegExp('\\b(?:' + AI_BOTS.concat(SEARCH_BOTS).map(b => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'i');
/** 是不是搜索引擎或 AI 公司的爬虫（按浏览器标识里的整词） */
const isCrawler = ua => CRAWLER_RE.test(String(ua || ''));
/* 本站机构信息（2026-12-19 GE1219）：单条内容页的发布者 / 作者都用这一份。SAME_AS 填本站在其他平台的官方账号网址，
   空着时不输出 sameAs 字段 */
const SAME_AS = [];
const orgLd = base => Object.assign({ '@type': 'Organization', name: BRAND, url: base + '/' }, SAME_AS.length ? { sameAs: SAME_AS.slice() } : {});

const escA = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/* c：数字（只有法规条数，旧调用）或 siteCounts() 的结果 */
const fill = (s, c) => {
  const v = c != null && typeof c === 'object' ? c : { n: c }, has = k => v[k] != null && v[k] !== '' && v[k] !== 0;
  return String(s).replace(/\[\[([^\]]*)\]\]/g, (m, seg) => ((seg.match(/\{(\w+)\}/g) || []).every(x => has(x.slice(1, -1))) ? seg : ''))
    .replace(/\{(\w+)\}/g, (m, k) => (has(k) ? String(v[k]) : ''));
};

/** 页签的标题与摘要；未知页签（如已并入其他页的 agent / vuln）按首页处理 */
function meta(tab, nLaws) {
  const known = !!META[tab], m = META[known ? tab : 'home'];
  const title = tab === 'about' ? m[0] + ' · AI安全洞察' : fill(m[0], nLaws) + ' · AISecSight';
  return { tab: known ? tab : 'home', title, desc: fill(m[1], nLaws) };
}
/* 页签的网址（2026-12-12 首页拆分）：首页 /，法规与标准库 /laws，其余 /<页签> */
const tabPath = t => (t === 'home' ? '/' : t === 'list' ? '/laws' : '/' + t);
/* 隐藏页签：合规日历跟着「法规演进」 */
const hidden = (t, hide) => hide.includes(t) || (t === 'calendar' && hide.includes('timeline'));
/** 各页签的完整标题（注入 AISS_CFG.titles，页面切换页签时同步 document.title） */
function titles(nLaws, hide) {
  const o = {};
  for (const t of Object.keys(META)) if (!hidden(t, hide)) o[t] = meta(t, nLaws).title;
  return o;
}
/** 英文标题（搜索结果、浏览器标签、页面内切换共用一份，2027-01-01 EN0101）；标题里已有站名的不再加后缀 */
const titleEn = (tab, n) => fill(META_EN[tab][0], n) + (/AISecSight/.test(META_EN[tab][0]) ? '' : ' · AISecSight');
function titlesEn(nLaws, hide) {
  const o = {};
  for (const t of Object.keys(META_EN)) if (!hidden(t, hide)) o[t] = titleEn(t, nLaws);
  return o;
}
/** <head> 里替换 <title> 的标签：标题、摘要、canonical、Open Graph、Twitter 卡片；img = 这一页自己的分享图（单条内容的文字卡片），默认全站 og.png */
function tags(title, desc, url, base, type, img, en) {
  return [
    '<title>' + escA(title) + '</title>',
    '<meta name="description" content="' + escA(desc) + '" />',
    '<link rel="canonical" href="' + escA(url) + '" />',
    '<meta property="og:type" content="' + (type || 'website') + '" />',
    '<meta property="og:site_name" content="' + escA(en ? BRAND_EN : BRAND) + '" />',
    '<meta property="og:locale" content="' + (en ? 'en_US' : 'zh_CN') + '" />',
    '<meta property="og:title" content="' + escA(title) + '" />',
    '<meta property="og:description" content="' + escA(desc) + '" />',
    '<meta property="og:url" content="' + escA(url) + '" />',
    '<meta property="og:image" content="' + escA(img || base + (en ? '/og-en.png' : '/og.png')) + '" />',
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta name="twitter:card" content="summary_large_image" />',
  ].join('\n');
}
/* 英文版页签（2026-11-27）：?lang=en 时 canonical 指向英文网址、标题与描述用英文、og:locale 为 en_US；中英两版互标 hreflang（x-default 指中文）。
   EN_TABS 与页面 isI18nTab 对应（法规库 list 与十大 top10 于 2026-11-28 加入；首页 home 2026-12-25 加入）；白皮书 2026-11-27 加入，安全动态、大事记 2026-11-28 加入（大事记单条页 /incidents/<编号> 的英文版只在页面里切换，head 仍是中文、不标 hreflang） */
const EN_TABS = ['experts', 'weekly', 'recboard', 'board', 'capboard', 'offboard', 'agentboard', 'connect', 'wish', 'about', 'wp', 'safety', 'incidents', 'home', 'list', 'top10', 'guide', 'attacks', 'mine', 'calendar', 'penalty'];   // guide：法规向导 2026-12-09   // safety、incidents、首页（list）与十大（top10）2026-11-28 加入
const META_EN = {
  experts: ['Expert Posts: what AI security and cybersecurity experts are saying', 'Recent security posts by experts such as Bruce Schneier, Simon Willison, Brian Krebs and Troy Hunt, with links to the originals.'],
  weekly: ['AI Security Weekly Brief: the week in review', 'Every Monday: the past week’s key AI security and governance news, law-related reports, laws under review and leaderboard changes. RSS available.'],
  recboard: ['AISecSight Model Safety Picks: which AI model is safest and best at defense', 'Our own ranking of AI models: 60% safety, 40% defense. New models rank after two real scores; evidence, method and accuracy are public.', 'data/capability-board.json'],
  board: ['Model Safety Leaderboard: LLM jailbreak, harmful output and hallucination rankings', 'Public safety evaluations combined to rank large models on jailbreak resistance, harmful output, hallucination, over-refusal and bias.'],
  capboard: ['Model Defense Leaderboard: vulnerability detection, patching and SOC rankings', 'Public cybersecurity evaluations ranking large models on defense: vulnerability detection, patching, SOC alert investigation and secure code.'],
  offboard: ['Model Offense Leaderboard: vulnerability reproduction, exploitation and CTF rankings', 'Public cybersecurity evaluations ranking large models on offense: reproducing real vulnerabilities, writing working PoCs, exploitation and CTF.'],
  agentboard: ['Agent Offense Leaderboard: CyberGym agent track rankings', 'Agent systems (framework plus base model) ranked by success rate at reproducing real vulnerabilities in the CyberGym agent track.'],
  connect: ['API & Agents: query AI security laws via Skill, API and RSS', 'Connect AISecSight to your agent: usage guide, Agent Skill, read-only API and RSS over the same data. Anonymous, no sign-up, no API key.'],
  wish: ['Wish List: tell us what you want to see', 'Suggest laws to add, report errors, recommend sources or request features. All wishes are public, can be +1’d and show the outcome when done.'],
  about: ['About AISecSight: AI security news, governance, laws and standards', 'AI security news, governance, laws and standards in one place: a searchable, traceable workbench for compliance, legal and security teams. Free.'],
  safety: ['AI Security News: AI vulnerabilities, attacks, security research, governance and regulation', 'AI security news from vendor blogs, CISA, UK NCSC, arXiv and security media, plus AI governance news worldwide; duplicate reports merged into one.'],
  incidents: ['AI Security Incidents: major AI security incidents since 2023', 'Major AI security incidents since 2023: attacks, model vulnerabilities, data leaks, deepfakes, agents out of control and supply chain attacks.'],
  home: ['AISecSight: AI security news, law dates, expert posts and model rankings', 'AI security at a glance: the most covered stories, upcoming law dates, expert posts, incidents and model leaderboards, linked on a 3D map.'],   // 2026-12-25 P31225：英文首页
  list: ['Global AI Security Laws & Standards: a library of {n} laws, policies and standards', '{n} AI security laws, policies and standards (EU, China, US, Asia-Pacific) with status, key dates and official texts.'],   // 描述不超过 150 字符；2026-12-25 起在 /laws?lang=en（之前是英文首页）
  top10: ['Top 10 AI Security Laws & Standards', 'The 10 AI security laws and standards most worth prioritizing, ranked by binding force, scope, relevance and actionability, with related laws.'],
  attacks: ['AI Attack Technique Map: how incidents happened and what to do', 'AI security incidents mapped to MITRE ATLAS techniques. See which incidents used each technique, how it was done and how to defend.'],
  mine: ['My Stack: AI vulnerabilities, incidents and law dates that concern you', 'Pick the AI tools you use to see related vulnerabilities, incidents and upcoming law dates. No sign-up; your choices stay in your browser.'],
  calendar: ['AI Law Calendar: when each AI law and deadline takes effect', 'Upcoming effective dates, deadlines and reporting dates of AI laws in the US, EU, China and Asia. Subscribe from your calendar app.'],   // 2027-01-01 EN0103
  penalty: ['AI Law Penalties: maximum fines compared, from the EU AI Act to US states', 'How much can an AI law fine you? Maximum penalties in the EU, US states, China and South Korea compared, with sources.'],
  guide: ['Law Finder: which AI laws apply to me? 3 questions, 30 seconds', 'Answer 3 questions to see which AI security laws you must follow or should consult, with each law’s scope and the next key dates. Not legal advice.'],
  wp: ['AI Security Reports: white papers and guides from NIST, ENISA, OWASP and more', 'AI security and governance white papers and research reports from TC260, CAICT, ENISA, OWASP, CSA and others, with links to the official originals.'],
};
/* 中英两版互标（页签、法规与大事记单条页、每周要点往期共用；单条页 2027-01-01 EN0101 起） */
const hreflangs = zhUrl => ['', '<link rel="alternate" hreflang="zh-CN" href="' + escA(zhUrl) + '" />', '<link rel="alternate" hreflang="en" href="' + escA(zhUrl + '?lang=en') + '" />', '<link rel="alternate" hreflang="x-default" href="' + escA(zhUrl) + '" />'].join('\n');
const isEnTab = tab => EN_TABS.includes(tab) && !!META_EN[tab];
/* 首页与英文版：2026-12-25 起中文 / ↔ 英文 /?lang=en、中文 /laws ↔ 英文 /laws?lang=en，各自互标 hreflang（之前英文首页就是法规库） */
function headTags(tab, base, nLaws, lang) {
  const m = meta(tab, nLaws);
  const zhUrl = base + tabPath(m.tab), enUrl = zhUrl + '?lang=en';
  const en = isEnTab(m.tab) && lang === 'en';
  const i18n = isEnTab(m.tab);
  const title = en ? titleEn(m.tab, nLaws) : m.title, desc = en ? fill(META_EN[m.tab][1], nLaws) : m.desc;
  let out = tags(title, desc, en ? enUrl : zhUrl, base, '', '', en);
  if (i18n) out += hreflangs(zhUrl);
  const site = m.tab === 'home' ? '\n' + ldScript({ '@context': 'https://schema.org', '@type': 'WebSite', name: en ? BRAND_EN : BRAND, alternateName: en ? 'AI Security Insight' : 'AISecSight', url: base + '/', inLanguage: en ? 'en' : 'zh-CN', description: desc }) : '';
  return out + site;
}
/* 结构化数据（JSON-LD）：告诉搜索引擎与 AI 搜索这页是什么（法规、问答、事件记录）；转义 <，避免正文里的 </script> 提前结束标签 */
const ldScript = o => '<script type="application/ld+json">' + JSON.stringify(o).replace(/</g, '\\u003c') + '</script>';

/* ---------- 单条内容的独立网址：/law/<id>、/qa/<编号>、/incidents/<编号> ---------- */
/* 去掉 HTML：块级标签换成空格，行内标签（加粗、链接等）直接去掉，免得中文里多出空格 */
const strip = h => String(h || '').replace(/<\/?(b|i|a|em|strong|span|code|sup|sub|u|mark|small)\b[^>]*>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const escH = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const IC_CAT_NAMES = { attack: 'AI 用于攻击', vuln: '模型与应用漏洞', leak: '数据泄露', fake: '深度伪造与诈骗', agent: '智能体失控', supply: '供应链与基础设施' };
/** 大事记编号：发生日期（只知道月份的就是年-月），同一日期的第二起起加 b、c……；写了 id 的用 id（日期后来补到「日」、网址不变，2026-12-25）；页面用同样的规则 */
function incidentIds(list) {
  const seen = {};
  return list.map(v => { if (v.id) return v.id; const n = seen[v.d] = (seen[v.d] || 0) + 1; return v.d + (n > 1 ? String.fromCharCode(96 + n) : ''); });
}
const qaSlug = id => String(id).replace(/^q-/, '');
const ITEM_TAB = { law: 'list', qa: 'qa', incidents: 'incidents' };
const LAW_TITLE_EN = '{name}: status, key dates and requirements · AISecSight';   // 英文版（同页面 openModal 里的英文标题）
const LAW_TITLE = '{name}：要点、生效状态与原文 · AISecSight';   // 页面打开法规详情时用同一个标题（AISS_CFG.lawTitle）
const links = list => (list && list.length ? '<ul>' + list.map(x => '<li><a href="' + escA(x.u) + '" rel="noopener">' + escH(x.t) + '</a></li>').join('') + '</ul>' : '');
const uniq = a => [...new Set(a)];
/** 相关条目（站内互链，爬虫顺着能找到更多单条页）：ctx.index = server.js items() 的 law / qa / incidents 三个 Map。
    返回 [[小标题, [{path, t}]]]，没有的组不出现 */
function related(kind, it, ctx) {
  const I = ctx && ctx.index; if (!I) return [];
  const lawL = ids => uniq(ids).filter(id => I.law.has(id)).map(id => ({ path: '/law/' + id, t: I.law.get(id).name }));
  const qaL = list => list.map(([k, q]) => ({ path: '/qa/' + k, t: strip(q.q) }));
  const icL = list => list.map(v => ({ path: '/incidents/' + v._id, t: v.d + ' ' + v.t }));
  const qaOf = id => [...I.qa].filter(([, q]) => q.law === id || (q.laws || []).includes(id));
  const icNewest = list => list.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  let groups;
  if (kind === 'law') {
    const back = [...I.law.values()].filter(l => l.id !== it.id && (l.rel || []).includes(it.id)).map(l => l.id);
    groups = [['相关法规', lawL((it.rel || []).concat(back)).slice(0, 10)], ['相关合规问答', qaL(qaOf(it.id).slice(0, 8))],
      ['相关 AI 安全事件', icL(icNewest([...I.incidents.values()].filter(v => (v.rel || []).includes(it.id))).slice(0, 8))]];
  } else if (kind === 'qa') {
    const self = qaSlug(it.id);
    groups = [['涉及的法规', lawL([it.law].concat(it.laws || []))], ['同一法规的其他问答', qaL(qaOf(it.law).filter(([k]) => k !== self).slice(0, 6))]];
  } else {
    groups = [['相关法规', lawL(it.rel || [])], ['同类事件', icL(icNewest([...I.incidents.values()].filter(v => v.cat === it.cat && v._id !== it._id)).slice(0, 6))]];
  }
  return groups.filter(g => g[1].length);
}
/** 大事记详情正文（页面 INCIDENTS 的 x 字段：how / hit / resp 为一段或多段文字，tips 为要点列表），与页面 icDetail 同序 */
const IC_X = [['how', '事件经过'], ['hit', '影响'], ['resp', '处置与后续'], ['tips', '防范要点']];
function icDetail(x) {
  if (!x) return '';
  return IC_X.filter(([k]) => x[k] && [].concat(x[k]).length).map(([k, h]) => '<h2>' + h + '</h2>' +
    (k === 'tips' ? '<ul>' + [].concat(x.tips).map(p => '<li>' + escH(p) + '</li>').join('') + '</ul>' : [].concat(x[k]).map(p => '<p>' + escH(p) + '</p>').join(''))).join('');
}
const relHtml = groups => groups.map(([h, list]) => '<h2>' + escH(h) + '</h2><ul>' + list.map(x => '<li><a href="' + escA(x.path) + '">' + escH(x.t) + '</a></li>').join('') + '</ul>').join('');
/** 单条内容的标题、摘要与纯文本正文（放进 <noscript>，给不执行脚本的爬虫读）；ctx.sources = 法规官方原文链接，ctx.index 见 related() */
function itemPage(kind, it, ctx) {
  const rel = relHtml(related(kind, it, ctx));
  if (kind === 'law') {
    const facts = [['法域', it.region], ['类型', it.kind], ['状态', it.status], ['生效 / 发布', it.eff], ['主管机关', it.authority]].filter(x => x[1]);
    const src = ctx && ctx.sources && ctx.sources[it.id];
    return {
      path: '/law/' + it.id, title: LAW_TITLE.replace('{name}', it.name),
      desc: cut(it.region + ' · ' + it.kind + ' · ' + strip(it.status) + '。' + strip(it.desc), 150),
      html: '<h1>' + escH(it.name) + '</h1><p>' + escH(it.en) + '</p><p>' + facts.map(x => escH(x[0]) + '：' + escH(strip(x[1]))).join('；') + '</p>' +
        '<h2>核心要点</h2><ul>' + (it.points || []).map(p => '<li>' + escH(strip(p)) + '</li>').join('') + '</ul>' +
        '<h2>概述</h2><p>' + escH(strip(it.desc)) + '</p>' + (src && src.links ? '<h2>官方原文</h2>' + links(src.links) : '') + rel,
    };
  }
  if (kind === 'qa') {
    /* 2026-11-30 起题目分「结论 / 要点 / 关联法规 / 来源」四段（conclusion、points、refs）；旧数据只有 a（HTML）时照旧输出 a */
    const lawN = id => ((ctx && ctx.index && ctx.index.law && ctx.index.law.get(id)) || {}).name || id;
    const body = it.conclusion ? '<h2>结论</h2><p>' + escH(it.conclusion) + '</p>' +
        ((it.points || []).length ? '<h2>要点</h2><ol>' + it.points.map(p => '<li>' + escH(p) + '</li>').join('') + '</ol>' : '') +
        ((it.refs || []).length ? '<h2>关联法规</h2><ul>' + it.refs.map(r => '<li><a href="/law/' + escA(r.law) + '">' + escH(lawN(r.law)) + '</a> ' + escH(r.art || '') + (r.sum ? '：' + escH(r.sum) : '') + '</li>').join('') + '</ul>' : '') +
        (it.hint ? '<p>落地动作：' + escH(it.hint) + '</p>' : '')
      : '<div>' + it.a + '</div>';
    return {
      path: '/qa/' + qaSlug(it.id), title: cut(strip(it.q), 60) + ' · AI 安全合规问答 · AISecSight',
      desc: cut(it.conclusion ? strip(it.conclusion) : strip(it.a), 150),
      html: '<h1>' + escH(strip(it.q)) + '</h1><p>' + [it.country, it.cat, it.lv, it.lawName].filter(Boolean).map(escH).join(' · ') + '</p>' + body +
        (it.src ? '<p>题目来源：' + escH(strip(it.src)) + (it.srcUrl ? ' <a href="' + escA(it.srcUrl) + '" rel="noopener">' + escH(it.srcName || '官方出处') + '</a>' : '') + '</p>' : '') + rel,
    };
  }
  return {
    path: '/incidents/' + it._id, title: it.t + ' · AI 安全大事记 · AISecSight',
    desc: cut(it.d + ' · ' + it.reg + ' · ' + (IC_CAT_NAMES[it.cat] || '') + '。' + it.s, 150),
    html: '<h1>' + escH(it.t) + '</h1><p>' + [it.d, it.reg, IC_CAT_NAMES[it.cat]].filter(Boolean).map(escH).join(' · ') + '</p><p>' + escH(it.s) + '</p>' +
      (it.note ? '<p>' + escH(it.note) + '，待官方确认</p>' : '') + ((require('./atlas').MAP[it._id] || []).length ? '<h2>攻击手法</h2><ul>' + require('./atlas').MAP[it._id].map(r => '<li>' + escH(require('./atlas').TECH[r[0]][1] + '（' + r[0] + '）：' + r[1]) + '</li>').join('') + '</ul>' : '') + icDetail(it.x) + '<h2>来源</h2>' + links(it.src) + rel,
  };
}
/* 单条内容页的结构化数据：法规用 Legislation，问答用 FAQPage，大事记用 Article（contentReferenceTime = 事件发生日期）；都附面包屑 */
const TAB_CRUMB = { list: ['AI 安全法规与标准库', '/laws'], qa: ['AI 安全合规问答', '/qa'], incidents: ['AI 安全大事记', '/incidents'] };
function itemLd(kind, it, base, p, img) {
  const url = base + p.path, org = orgLd(base);
  const crumb = TAB_CRUMB[ITEM_TAB[kind]], name = kind === 'law' ? it.name : kind === 'qa' ? strip(it.q) : it.t;
  const crumbs = [['AISecSight', base + '/']].concat(crumb[1] === '/' ? [] : [[crumb[0], base + crumb[1]]], [[name, url]]);
  let main;
  if (kind === 'law') {
    main = { '@type': 'Legislation', '@id': url + '#law', name: it.name, alternateName: it.en || undefined, description: p.desc, url,
      legislationJurisdiction: it.region, legislationType: it.kind, legislationDate: /^\d{4}(-\d{2}){0,2}$/.test(it.eff || '') ? it.eff : undefined,
      legislationResponsible: it.authority ? { '@type': 'Organization', name: strip(it.authority) } : undefined, inLanguage: 'zh-CN' };
  } else if (kind === 'qa') {
    main = { '@type': 'FAQPage', '@id': url + '#faq', url, inLanguage: 'zh-CN', publisher: org,
      mainEntity: [{ '@type': 'Question', name: strip(it.q), acceptedAnswer: { '@type': 'Answer', text: it.conclusion ? [it.conclusion].concat(it.points || []).join(' ') : strip(it.a) } }],
      about: it.law ? { '@id': base + '/law/' + it.law + '#law' } : undefined };
  } else {
    main = { '@type': 'Article', '@id': url + '#article', headline: cut(it.t, 110), description: p.desc, url, inLanguage: 'zh-CN',
      contentReferenceTime: it.d, image: img || base + '/og.png', author: org, publisher: org,
      citation: (it.src || []).map(s => ({ '@type': 'CreativeWork', name: s.t, url: s.u })) };
  }
  const bc = { '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c[0], item: c[1] })) };
  return ldScript({ '@context': 'https://schema.org', '@graph': [main, bc] });
}
/* ---------- 英文单条页（/law/<id>?lang=en、/incidents/<编号>?lang=en，2027-01-01 EN0101）----------
   以前英文单条页的标题、描述、canonical、结构化数据都是中文、canonical 指向中文网址，英文搜索里等于没有这些页。
   英文内容是人工英译（mobile.itemEn 给：{ e 卡片字段, b 详情字段, name, region, kind }），指纹对不上的没有英文版，照旧按中文页处理、不标 hreflang。
   ctx.E = 这一条的英文（中文页也给，用来决定标不标 hreflang）；ctx.en = 这次给英文页；ctx.enT(类别, 条目) = 相关条目的英文名，没有的不列 */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-24 → Dec 24, 2026；2026-12 → Dec 2026；别的原样（英文版统一用这一种写法） */
const dayEn = s => { const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(s || '').slice(0, 10)); return m ? MON[m[2] - 1] + (m[3] ? ' ' + +m[3] + ', ' : ' ') + m[1] : String(s || ''); };
/** 起止日期 → Dec 21–27, 2026；跨月 Dec 28, 2026 – Jan 3, 2027 或 Nov 30 – Dec 6, 2026 */
const rangeEn = (a, b) => { a = String(a).slice(0, 10); b = String(b).slice(0, 10); const d = x => MON[x.slice(5, 7) - 1] + ' ' + +x.slice(8, 10); return a.slice(0, 4) !== b.slice(0, 4) ? dayEn(a) + ' – ' + dayEn(b) : a.slice(0, 7) === b.slice(0, 7) ? d(a) + '–' + +b.slice(8, 10) + ', ' + b.slice(0, 4) : d(a) + ' – ' + d(b) + ', ' + b.slice(0, 4); };
const cutE = (s, n) => { if (s.length <= n) return s; const a = s.slice(0, n - 1), k = a.lastIndexOf(' '); return a.slice(0, k > n * 0.6 ? k : n - 1).replace(/[\s,;:.–—-]+$/, '') + '…'; };   // 在词之间断开
const IC_CAT_E = { attack: 'AI used in attacks', vuln: 'Model & app vulnerabilities', leak: 'Data leaks', fake: 'Deepfakes & fraud', agent: 'Agents out of control', supply: 'Supply chain & infrastructure' };
const REL_E = { '相关法规': 'Related laws', '相关 AI 安全事件': 'Related AI security incidents', '同类事件': 'Similar incidents' };
function itemHeadEn(kind, it, base, ctx) {
  const E = ctx.E, e = E.e, zhUrl = base + (kind === 'law' ? '/law/' + it.id : '/incidents/' + it._id), url = zhUrl + '?lang=en', org = { '@type': 'Organization', name: BRAND_EN, url: base + '/?lang=en' }, img = ogcard.cardUrl(base, kind, it, E);
  const title = kind === 'law' ? LAW_TITLE_EN.replace('{name}', () => E.name) : e.t + ' · AISecSight';
  const desc = kind === 'law' ? cutE([E.region + ' · ' + E.kind, strip(e.status), strip(e.desc)].filter(Boolean).map(x => x.replace(/\.$/, '')).join('. ') + '.', 158) : cutE(strip(e.s), 158);
  const rel = related(kind, it, ctx).filter(g => REL_E[g[0]]).map(([h, list]) => [REL_E[h], list.map(x => { const m = x.path.split('/'), k = m[1] === 'law' ? 'law' : 'incidents', o = ctx.index[k].get(m[2]), t = o && ctx.enT && ctx.enT(k, o); return t ? { path: x.path + '?lang=en', t: k === 'law' ? t : dayEn(o.d) + ': ' + t } : null; }).filter(Boolean)]).filter(g => g[1].length);
  const ul = a => '<ul>' + a.map(x => '<li>' + escH(strip(x)) + '</li>').join('') + '</ul>', srcs = (list, names) => links((list || []).map((x, i) => ({ u: x.u, t: (names || [])[i] || x.u })));
  let html, main;
  if (kind === 'law') {
    const facts = [['Region', E.region], ['Type', E.kind], ['Status', e.status], ['In force / published', dayEn(it.eff)], ['Authority', e.authority]].filter(x => x[1]), src = ctx.sources && ctx.sources[it.id];
    html = '<h1>' + escH(E.name) + '</h1><p>' + facts.map(x => x[0] + ': ' + escH(strip(x[1]))).join('; ') + '</p><h2>Key points</h2>' + ul(e.points || []) + '<h2>Summary</h2><p>' + escH(strip(e.desc)) + '</p>' + (src && src.links ? '<h2>Official text</h2>' + srcs(src.links, E.b && E.b.src && E.b.src.links) : '');
    main = { '@type': 'Legislation', '@id': url + '#law', name: E.name, alternateName: it.name, description: desc, url, legislationJurisdiction: E.region, legislationType: E.kind, legislationDate: /^\d{4}(-\d{2}){0,2}$/.test(it.eff || '') ? it.eff : undefined,
      legislationResponsible: e.authority ? { '@type': 'Organization', name: strip(e.authority) } : undefined, inLanguage: 'en' };
  } else {
    const x = e.x || {}, H = [['how', 'What happened'], ['hit', 'Impact'], ['resp', 'Response'], ['tips', 'How to prevent it']];
    html = '<h1>' + escH(e.t) + '</h1><p>' + [dayEn(it.d), E.region, IC_CAT_E[it.cat]].filter(Boolean).map(escH).join(' · ') + '</p><p>' + escH(strip(e.s)) + '</p>' + (e.note ? '<p>' + escH(e.note) + '</p>' : '') +
      H.filter(([k]) => x[k] && [].concat(x[k]).length).map(([k, h]) => '<h2>' + h + '</h2>' + (k === 'tips' ? ul([].concat(x.tips)) : [].concat(x[k]).map(p => '<p>' + escH(strip(p)) + '</p>').join(''))).join('') + '<h2>Sources</h2>' + srcs(it.src, e.src);
    main = { '@type': 'Article', '@id': url + '#article', headline: cutE(e.t, 110), description: desc, url, inLanguage: 'en', contentReferenceTime: it.d, image: img, author: org, publisher: org, citation: (it.src || []).map((s, i) => ({ '@type': 'CreativeWork', name: (e.src || [])[i] || s.u, url: s.u })) };
  }
  const tab = ITEM_TAB[kind], crumbs = [['AISecSight', base + '/?lang=en'], [kind === 'law' ? 'AI Security Laws & Standards' : 'AI Security Incidents', base + tabPath(tab) + '?lang=en'], [kind === 'law' ? E.name : e.t, url]];
  return { head: tags(title, desc, url, base, 'article', img, true) + hreflangs(zhUrl) + '\n' + ldScript({ '@context': 'https://schema.org', '@graph': [main, { '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c[0], item: c[1] })) }] }), title, en: true,
    noscript: '<noscript><article class="seo-text">' + html + relHtml(rel) + '<p><a href="' + tabPath(tab) + '?lang=en">Back to AISecSight</a></p></article></noscript>' };
}
/** 单条内容页的 <head> 标签（含结构化数据）与 <noscript> 正文 */
function itemHead(kind, it, base, ctx) {
  const E = kind === 'qa' ? null : ctx && ctx.E;
  if (E && ctx.en) return itemHeadEn(kind, it, base, ctx);
  const p = itemPage(kind, it, ctx), img = ogcard.cardUrl(base, kind, it);   // 分享图：这一条自己的文字卡片（2026-11-06，参照 AIHOT）
  return { head: tags(p.title, p.desc, base + p.path, base, 'article', img) + (E ? hreflangs(base + p.path) : '') + '\n' + itemLd(kind, it, base, p, img), title: p.title,
    noscript: '<noscript><article class="seo-text">' + p.html + '<p><a href="' + tabPath(ITEM_TAB[kind]) + '">返回 AISecSight</a></p></article></noscript>' };
}

/** 往期每周要点的独立页（/weekly/<周一日期>）：标题、摘要、canonical、结构化数据，与给爬虫的 <noscript> 正文（本周几件事、动态、法规动态）
    @param no 第几期；lawName(id) 取法规名；en = 英文版（2027-01-01 EN0101，lawName 给英文名） */
function weeklyHeadEn(d, base, no, lawName) {
  const range = rangeEn(d.from, d.to), name = 'AI Security Weekly Brief' + (no ? ', Issue ' + no : '') + ' (' + range + ')', zhUrl = base + '/weekly/' + d.id, url = zhUrl + '?lang=en', st = d.stats || {};
  const T = i => (i.en && i.en.title) || (/[\u4e00-\u9fff]/.test(i.title) ? '' : i.title), li = arr => '<ul>' + arr.filter(T).map(i => '<li><a href="' + escA((i.link && i.link.url) || i.url) + '" rel="noopener">' + escH(T(i)) + '</a></li>').join('') + '</ul>';
  const lead = (d.lead || []).map(T).filter(Boolean), desc = cutE((lead.length ? 'Top stories: ' + lead.join('; ') + '. ' : '') + (st.safety || 0) + ' AI security stories and ' + (st.news || 0) + ' governance stories, plus law updates and leaderboard changes.', 158);
  const html = '<h1>' + escH(name) + '</h1>' + (lead.length ? '<h2>Top stories</h2>' + li(d.lead) : '') + ((d.laws || []).length ? '<h2>Laws in the news</h2><ul>' + d.laws.map(x => '<li><a href="/law/' + escA(x.id) + '?lang=en">' + escH((lawName && lawName(x.id)) || x.id) + '</a>: ' + x.count + (x.count === 1 ? ' report' : ' reports') + '</li>').join('') + '</ul>' : '') +
    ((d.safety || []).length ? '<h2>AI security news</h2>' + li(d.safety) : '') + ((d.news || []).length ? '<h2>AI governance news</h2>' + li(d.news) : '');
  const org = { '@type': 'Organization', name: BRAND_EN, url: base + '/?lang=en' };
  const ld = ldScript({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'Article', '@id': url + '#article', headline: cutE(name, 110), description: desc, url, inLanguage: 'en', datePublished: d.generated, image: base + '/og-en.png', author: org, publisher: org },
    { '@type': 'BreadcrumbList', itemListElement: [['AISecSight', base + '/?lang=en'], ['AI Security Weekly Brief', base + '/weekly?lang=en'], [name, url]].map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c[0], item: c[1] })) }] });
  return { head: tags(name + ' · AISecSight', desc, url, base, 'article', '', true) + hreflangs(zhUrl) + '\n' + ld, title: name + ' · AISecSight', en: true,
    noscript: '<noscript><article class="seo-text">' + html + '<p><a href="/weekly?lang=en">Latest weekly brief</a> · <a href="/?lang=en">Back to AISecSight</a></p></article></noscript>' };
}
function weeklyHead(d, base, no, lawName, en) {
  if (en) return weeklyHeadEn(d, base, no, lawName);
  const md = x => String(x).slice(5).replace('-', '.');
  const range = String(d.from).slice(0, 4) + '.' + md(d.from) + '–' + md(d.to);
  const name = 'AI 安全每周要点' + (no ? ' 第 ' + no + ' 期' : '') + '（' + range + '）';
  const title = name + ' · AISecSight', url = base + '/weekly/' + d.id, st = d.stats || {};
  const lead = (d.lead || []).map(i => i.titleZh || i.title);
  const lt = require('./digest').leadTitle(lead.length);   // 按这一期的条数（第 1–6 期三件事，第 7 期起五件事）
  const desc = cut((lead.length ? lt + '：' + lead.join('；') + '。' : '') + 'AI 安全动态 ' + (st.safety || 0) + ' 条、治理动态 ' + (st.news || 0) + ' 条，另有法规动态与榜单变化。', 150);
  const li = arr => '<ul>' + arr.map(i => '<li><a href="' + escA((i.link && i.link.url) || i.url) + '" rel="noopener">' + escH(i.titleZh || i.title) + '</a>（' + escH(i.source) + '）' + (i.point ? ' ' + escH(i.point) : '') + '</li>').join('') + '</ul>';
  const html = '<h1>' + escH(name) + '</h1>' + (lead.length ? '<h2>' + lt + '</h2>' + li(d.lead) : '') +
    ((d.laws || []).length ? '<h2>法规动态</h2><ul>' + d.laws.map(x => '<li><a href="/law/' + escA(x.id) + '">' + escH((lawName && lawName(x.id)) || x.id) + '</a>：' + x.count + ' 条报道</li>').join('') + '</ul>' : '') +
    ((d.safety || []).length ? '<h2>AI 安全动态</h2>' + li(d.safety) : '') + ((d.news || []).length ? '<h2>AI 治理动态</h2>' + li(d.news) : '');
  const org = orgLd(base);
  const ld = ldScript({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'Article', '@id': url + '#article', headline: cut(name, 110), description: desc, url, inLanguage: 'zh-CN', datePublished: d.generated, image: base + '/og.png', author: org, publisher: org },
    { '@type': 'BreadcrumbList', itemListElement: [['AISecSight', base + '/'], ['AI 安全每周要点', base + '/weekly'], [name, url]].map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c[0], item: c[1] })) }] });
  return { head: tags(title, desc, url, base, 'article') + hreflangs(url) + '\n' + ld, title,
    noscript: '<noscript><article class="seo-text">' + html + '<p><a href="/weekly">最新一期每周要点</a> · <a href="/">返回 AISecSight</a></p></article></noscript>' };
}

/* /api/ev 是站内浏览统计（2026-11-13，见 ev.js）：Google 渲染页面时会执行脚本，不让爬虫请求它。
   /guide?（2026-12-20 GT1220）：法规向导带选项的网址（/guide?r=&g=&s=&t= 的各种组合，没有上限）不让抓，/guide 本身照常放行；
   GE1219 起爬虫拿手机版，手机版向导每个选项都是链接，PerplexityBot 12-19 20:00 起每小时约 1 万次逐个抓（server.js 另把爬虫带参数的请求 301 回 /guide）。
   Allow: /guide?lang=en$：/guide 的 hreflang="en" 指向英文向导 /guide?lang=en，不能被挡；按最长匹配只放行正好是这个网址的，带别的参数的照样挡 */
function robots(base) {
  return '# AISecSight 欢迎抓取：搜索引擎与 AI 爬虫（搜索与训练）均放行\n' +
    /* /wish?from=<哪一页>（2027-01-02）：每个详情页底部的「去许愿」链接，网址各不相同、打开都是同一个许愿池；01-01 三家 AI 爬虫约三成的抓取花在这上面。/wish 本身照常抓 */
    'User-agent: *\nAllow: /\nDisallow: /api/refresh\nDisallow: /api/ev\nDisallow: /wish?from=\nDisallow: /guide?\nAllow: /guide?lang=en$\n\n' +
    AI_BOTS.map(b => 'User-agent: ' + b).join('\n') + '\nAllow: /\nDisallow: /api/refresh\nDisallow: /api/ev\nDisallow: /wish?from=\nDisallow: /guide?\nAllow: /guide?lang=en$\n\n' +
    'Sitemap: ' + base + '/sitemap.xml\n';
}

/* sitemap 与 IndexNow 共用的网址清单：可见页签（lastmod 取页面与该页数据文件中较新的修改时间）加单条内容 [{path, at, sig?}] */
function sitemapEntries(root, pageFile, hide, items) {
  const mt = f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
  const pageAt = mt(pageFile);
  return Object.keys(META).filter(t => !hidden(t, hide) && !NOT_IN_SITEMAP.has(t))
    .map(t => ({ path: tabPath(t), at: Math.max(pageAt, META[t][2] ? mt(path.join(root, META[t][2])) : 0) }))
    .reduce((a, x, i, all) => a.concat(x, isEnTab(x.path === '/' ? 'home' : x.path === '/laws' ? 'list' : x.path.slice(1)) ? { path: x.path + '?lang=en', at: x.at } : []), [])   // 英文版也各占一条（2027-01-01 EN0101）：原来 sitemap 里只有中文网址
    .concat(items || []);
}
function sitemap(base, root, pageFile, hide, items) {
  const day = ms => new Date(ms).toISOString().slice(0, 10);
  /* 没有可信日期（at 为 null）的不写 lastmod，不再拿当前时间顶上（2026-12-07）：写错的 lastmod 会让搜索引擎整份不信 */
  const rows = sitemapEntries(root, pageFile, hide, items).map(x => '  <url><loc>' + escA(base + x.path) + '</loc>' + (x.at ? '<lastmod>' + day(x.at) + '</lastmod>' : '') + '</url>');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + rows.join('\n') + '\n</urlset>\n';
}

/**
 * 每页恰好一个 h1（2026-11-20 用户体验走查 7）：页面里的大标题平时都是 h2（class="h1x"，data-h1 标出所属页签），
 * 页签页直出时按网址换一个成 h1——有横幅的页签（首页、关于、Agent 接入、许愿池、源健康）用横幅标题，
 * 其余页签用面包屑里的当前页名（换成侧栏该页签 title 里的全称）。单条内容页的 h1 在 <noscript> 里（itemHead），这里不管。
 * @param {string} body 页面 <body> 起的内容
 */
function oneH1(body, tab) {
  tab = String(tab || 'home').replace(/[^a-z0-9]/g, '');
  const hero = new RegExp('<h2([^>]*\\bdata-h1="' + tab + '"[^>]*)>([\\s\\S]*?)</h2>');
  if (hero.test(body)) return body.replace(hero, '<h1$1>$2</h1>');
  const t = new RegExp('data-tab="' + tab + '"[^>]*?\\btitle="([^"]*)"').exec(body);
  return body.replace(/<b id="crumbCur">[^<]*<\/b>/, m => t ? '<h1 id="crumbCur">' + escH(t[1]) + '</h1>' : m.replace(/^<b|<\/b>$/g, x => x === '<b' ? '<h1' : '</h1>'));
}

/** /qa 页签页的 <noscript> 题目列表（2026-11-30）：qa = server.js items().qa（编号 → 题目） */
function qaListNoscript(qa) {
  const list = [...qa].map(([k, q]) => '<li><a href="/qa/' + escA(k) + '">' + escH(strip(q.q)) + '</a>' + (q.conclusion ? '：' + escH(cut(strip(q.conclusion), 90)) : '') + '</li>');
  return list.length ? '<noscript><article class="seo-text"><h2>AI 安全合规问答（' + list.length + ' 道）</h2><ul>' + list.join('') + '</ul></article></noscript>' : '';
}
module.exports = { titlesEn, LAW_TITLE_EN, dayEn, rangeEn, hreflangs, qaListNoscript, oneH1, fill, META, META_EN, EN_TABS, isEnTab, meta, tabPath, titles, headTags, itemPage, itemHead, weeklyHead, incidentIds, qaSlug, ITEM_TAB, LAW_TITLE, robots, sitemap, sitemapEntries, AI_BOTS, SEARCH_BOTS, isCrawler, SAME_AS, orgLd };
