/**
 * 信源目录：每个信源只定义一次、只抓一次，按 views 进入一个或多个视图。
 *
 * 字段：
 *   id         稳定主键（状态、入库条目都按它记账，改名不影响历史）
 *   name       显示名（条目 source 的默认值；聚合检索源用条目自带媒体名，见 useItemSource）
 *   kind       rss | bingnews | aihot | fedreg | cybergym | htmllist（网安标委的列表页格式）| pagelist（通用文章列表页）| ghsa（GitHub 安全公告接口）
 *   url        抓取地址
 *   views      进入哪些视图：news（AI 治理动态）/ safety（模型安全）/ wp（白皮书）
 *   policy     官方政策源：条目全部进入 AI 治理动态（其余来源须标题带政策/治理类词）
 *   general    通用科技媒体/厂商博客：进入模型安全时标题必须带安全词（不按摘要零星命中收录）
 *   tier       T1 官方一手 / T2 媒体与个人 / AGG 聚合检索
 *   cadence    fast（AIHOT 等，30 分钟起）/ normal（默认）/ slow（检索类，2 小时起）/ weekly（官方低频源）/ snapshot（榜单）
 *   aiOnly / aiStrict   入库前只留 AI 相关条目（aiStrict 不认“网络安全/数据安全”等泛安全词）
 *   aiTitle            只看标题（与译文）判断是否 AI 相关，摘要里顺带提到 AI 的不算（综合安全媒体与技术社区，2026-11-19）
 *   excludeTitle        标题命中这个正则的条目不收（厂商博客的营销稿、月度资源汇总等）
 *   safetyLoose         进安全动态时不要求标题 / 摘要带安全词（publish.js isSafety）；其余规则（不对题、推广、排除词、评分、配额）照旧，也不占研究机构保底（2026-12-23，Bloom Security）
 *   sourceName          站内检索源固定显示的机构名（不用 Google News 给的媒体名）
 *   maxBytes            订阅体积上限（默认 4MB），个别超大订阅按源放宽
 *   linkRe / dateIn / descRe / monthRe / detail   kind 为 pagelist（没有 RSS 的官网文章列表页，见 parse.js 的 parsePageList）时用
 *   useItemSource       Google News 等聚合源：用条目自带 <source> 当媒体名
 *   wpTitleOnly         白皮书视图只收标题带“白皮书/报告/指南/标准…”的条目
 *   cap        每个视图里该源最多展示几条（默认 6）；可按视图分别给，如 { wp: 2 }
 *   dayCap     这个源每天（北京时间）最多上几条，治理动态与安全动态合计（2026-12-28，安全内参网站）
 *   excludeBody         订阅里的全文命中这个正则的条目不收（只对 rss 生效；转载站按原作者排除用）
 *   dateOffsetHours     时间校正：源把北京时间标成 GMT 时填 -8，标成 CST（按美国中部时间解析）时填 -14
 *   snapshot   榜单类：每次抓取是完整快照，不在本次结果里的旧条目解除归属
 *   enabled    false 暂停（保留历史状态）
 *   keepMax    条目库里这个源最多留几条（默认 400，见 collect.js retention）；试采期间进库多、要留到评估日的源放宽
 */
'use strict';

const BING_NEWS = q => 'https://www.bing.com/news/search?q=' + encodeURIComponent(q) + '&format=RSS&count=30';
const GNEWS_CN = q => 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=zh-CN&gl=CN&ceid=CN:zh-Hans';
const GNEWS_US = q => 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=en-US&gl=US&ceid=US:en';
const AIHOT_API = 'https://aihot.news/api/v1/items';
/* 主流媒体（2026-11-30）不收的标题：播客、视频、直播，股市、财报、上市（「World stocks tumble as Trump tariffs rattle markets, AI rally fades」） */
const MAINSTREAM_EX = /^(PODCAST|VIDEO|LIVE)\b|【视频】|\b(stocks?|stock market|earnings|IPO)\b|股市|股价|A股|美股|港股|盘前|盘后|财报/i;
/* 微信公众号：经 wechat2rss（个人维护的免费服务，把公众号转成 RSS，只保留最近 20 篇；停了或限流时源健康页会报错）。链接指向 mp.weixin.qq.com 原文 */
const WX2RSS = id => 'https://wechat2rss.xlab.app/feed/' + id + '.xml';
const AIHOT = (mode, window, limit, q) => AIHOT_API + '?mode=' + mode + '&window=' + window + '&limit=' + limit + (q ? '&q=' + encodeURIComponent(q) : '');

const BSKY = did => 'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?filter=posts_and_author_threads&limit=60&actor=' + did;   // Bluesky 公开接口（不登录；按 DID 取，账号改名不受影响）

/* 海外观点（2026-11-18）：海外 AI 安全与网络安全领域的专家在博客、Newsletter、Bluesky 上的发言。
 * 每人收录前核实过：账号是本人、近期活跃、主要讲安全。X 没有公开订阅、国内也打不开，不直接接。
 *   id      人（或团队）的稳定键；信源的 expert 字段指向它
 *   name    显示名（保留原名）；role 中文一句话身份；group ai = AI 安全，cyber = 网络安全（筛选条件不同，见 experts.js）
 *   followers  粉丝数快照；海外观点按它从多到少排（知名度），约每月手动更新一次
 *   机构、节目名、匿名账号写中文说明（红木研究所、安全新闻播客、匿名安全账号）
 *   avatar  头像来源（avatars.js 下载到本站 data/avatars/）：bsky:<账号> 用本人 Bluesky 头像；commons:<文件名> 用 Wikimedia Commons 上的公开授权照片（页面悬停注明作者与授权）；网址 = 机构刊物的标志。没有的（Brian Krebs、Zvi Mowshowitz）显示首字母。
 *           Jack Clark 的 Bluesky（jackclarksf）未认证，简介写「Anthropic and Import AI. Previously OpenAI, Bloomberg, The Register」与本人经历一致 */
const EXPERTS = [   // 示例一位；名单换成你自己核实过的
  { id: 'schneier', name: 'Bruce Schneier', zh: '布鲁斯·施奈尔', role: '密码学家，安全领域知名作者', roleEn: 'Cryptographer and well-known security author', group: 'cyber', avatar: 'bsky:schneier.com', followers: 148200, fsrc: 'X', x: 'schneierblog' }
];
const ex = (id, name, kind, url, expert, extra) => Object.assign({ id, name, kind, url, views: [], tier: 'T2', expert }, kind === 'rss' ? { summaryMax: 700 } : {}, extra || {});   // 博客摘录 700 字
/* views 为空：只进海外观点（experts.js 按 expert 字段取），不进动态栏目 */
const EXPERT_SOURCES = [
  ex('ex-schneier', 'Schneier on Security', 'rss', 'https://www.schneier.com/feed/atom/', 'schneier', { cadence: 'slow' })
];

const SOURCES = [   // 示范信源：20 个公开 RSS。换成你自己的，字段见文件开头
  { id: 'openai-news', name: 'OpenAI News', kind: 'rss', url: 'https://openai.com/news/rss.xml', views: ['safety'], tier: 'T1', general: true },
  { id: 'deepmind', name: 'Google DeepMind', kind: 'rss', url: 'https://deepmind.google/blog/rss.xml', views: ['safety'], tier: 'T1', general: true },
  { id: 'google-ai', name: 'Google AI Blog', kind: 'rss', url: 'https://blog.google/technology/ai/rss/', views: ['safety'], tier: 'T1', general: true },
  { id: 'ms-security', name: 'Microsoft Security', kind: 'rss', url: 'https://www.microsoft.com/en-us/security/blog/feed/', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true },
  { id: 'nist-news', name: 'NIST News', kind: 'rss', url: 'https://www.nist.gov/news-events/news/rss.xml', views: ['news', 'wp'], tier: 'T1', aiOnly: true, aiStrict: true, policy: true },
  { id: 'nist-cyber-blog', name: 'NIST Cybersecurity Insights', kind: 'rss', url: 'https://www.nist.gov/blogs/cybersecurity-insights/rss.xml', views: ['news', 'safety', 'wp'], tier: 'T1', wpSecOk: true, aiOnly: true, aiStrict: true, policy: true, cadence: 'slow' },
  { id: 'cisa', name: 'CISA 通告', kind: 'rss', url: 'https://www.cisa.gov/cybersecurity-advisories/all.xml', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true,
    /* 官方 RSS 在云服务器机房 IP 上会被 CDN 拒绝（403）：改用 Google News 站内检索 */
    fallback: { url: GNEWS_US('site:cisa.gov (AI OR "artificial intelligence" OR LLM OR "machine learning") when:30d'), useItemSource: true, label: 'Google News 站内检索' } },
  { id: 'uk-ncsc', name: 'UK NCSC', kind: 'rss', url: 'https://www.ncsc.gov.uk/api/1/services/v1/all-rss-feed.xml', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true, cadence: 'weekly' },
  { id: 'eu-digital', name: 'EU 数字战略（委员会）', kind: 'rss', url: 'https://digital-strategy.ec.europa.eu/en/rss.xml', views: ['news'], tier: 'T1', aiOnly: true, aiStrict: true, cadence: 'weekly', policy: true },
  { id: 'arxiv-cr', name: 'arXiv cs.CR', kind: 'rss', url: 'https://rss.arxiv.org/rss/cs.CR', views: ['safety'], tier: 'T1', cap: 4, aiOnly: true, aiStrict: true },
  { id: 'mlcommons', name: 'MLCommons', kind: 'rss', url: 'https://mlcommons.org/feed/', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true, cadence: 'weekly' },
  { id: 'metr', research: true, name: 'METR', kind: 'rss', url: 'https://metr.substack.com/feed', views: ['safety'], tier: 'T1', cadence: 'weekly' },
  { id: 'unit42', name: 'Unit 42', kind: 'rss', url: 'https://unit42.paloaltonetworks.com/feed/', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true, cadence: 'weekly' },
  { id: 'trailofbits', name: 'Trail of Bits', kind: 'rss', url: 'https://blog.trailofbits.com/feed/', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true, cadence: 'weekly' },
  { id: 'talos', name: 'Cisco Talos', kind: 'rss', url: 'https://blog.talosintelligence.com/rss/', views: ['safety'], tier: 'T1', aiOnly: true, aiStrict: true },
  { id: 'embrace-the-red', name: 'Embrace The Red', kind: 'rss', url: 'https://embracethered.com/blog/index.xml', views: ['safety'], tier: 'T2', expert: 'rehberger', summaryMax: 400 },
  { id: 'thehackernews', name: 'The Hacker News', kind: 'rss', url: 'https://feeds.feedburner.com/TheHackersNews', views: ['safety'], tier: 'T2', aiOnly: true, aiStrict: true, aiTitle: true },
  { id: 'bleepingcomputer', name: 'BleepingComputer', kind: 'rss', url: 'https://www.bleepingcomputer.com/feed/', views: ['safety'], tier: 'T2', aiOnly: true, aiStrict: true, aiTitle: true,
    fallback: { url: GNEWS_US('site:bleepingcomputer.com (AI OR "artificial intelligence" OR LLM OR ChatGPT OR OpenAI OR Anthropic OR Gemini OR Copilot OR "AI agent") when:14d'), useItemSource: true, label: 'Google News 站内检索' } },
  { id: 'techcrunch-ai', name: 'TechCrunch AI', kind: 'rss', url: 'https://techcrunch.com/category/artificial-intelligence/feed/', views: ['safety'], tier: 'T2', general: true },
  { id: 'the-decoder', name: 'The Decoder', kind: 'rss', url: 'https://the-decoder.com/feed/', views: ['safety'], tier: 'T2', general: true },
  ...EXPERT_SOURCES
];

/* AI 治理动态里给权威一手源预留名额（按 id）：低频官方源不被其他来源挤出窗口 */
const NEWS_MUST = ['cac', 'tc260', 'tc260-news', 'fedreg', 'eu-aiact-newsletter', 'nist-news'];
/* 模型安全里必保的来源（按 id）：先占名额再按评分补齐 */
/* 2026-10-09 去掉 ms-security：必保名额曾让产品发布、泛泛的 CISO 观点文章挤进来，改为和其他来源一样按评分竞争 */
/* 2026-11-27 去掉 hf-blog（已停用：30 天进库 59 条、上页 0 条，都是模型与产品发布）；研究机构的保底名额见 publish.js RESEARCH_FLOOR */
const SAFETY_MUST = [];

/**
 * 抓取间隔（分钟）：初始值与自适应上下限。
 * 参照 AIHOT 的做法：每天按近 7 天产出调整，产出多的抓得勤；免费源也不必太勤，最短 30 分钟，避免给对方添负担。
 */
const CADENCE = {
  fast: { initial: 30, min: 30, max: 120 },
  normal: { initial: 60, min: 30, max: 180 },
  slow: { initial: 120, min: 90, max: 360 },
  weekly: { initial: 240, min: 180, max: 720 },
  snapshot: { initial: 720, min: 720, max: 720 },
};
const cadenceOf = s => CADENCE[s.cadence] || CADENCE.normal;

/* 法规相关动态、每周要点的法规动态、法规复核提醒不用的站点（2026-11-14 B2 第 3 项）：加密货币站与内容转载站。
   按来源名或网址域名的一段匹配（不区分大小写），以后增减改这里即可 */
const LAW_NEWS_EXCLUDE_SITES = [
  { name: 'CSDN', host: 'csdn.net' },
  { name: 'BigGo Finance', host: 'biggo' },
  { name: 'Scary Mommy', host: 'scarymommy.com' },
  { name: 'ForkLog', host: 'forklog' },
  { name: 'FourWeekMBA', host: 'fourweekmba.com' },
  { name: 'NeoTeo', host: 'neoteo.com' },
  { name: 'UA.NEWS', host: 'ua.news' },
  { name: 'CryptoRank', host: 'cryptorank.io' },
  { name: 'Crypto Briefing', host: 'cryptobriefing.com' },
  { name: 'LatestLY', host: 'latestly.com' },
  { name: 'Forkast News', host: 'forkast.news' },
  { name: 'buzzing.cc', host: 'buzzing.cc' },   // Hacker News 等的中文机翻转载站
  { name: 'AICERTs', host: 'aicerts.ai' },   // AI 认证培训商的推广博客（2026-12-06 健康检查第 8 项：「California SB 947 and Colorado's January Deadline…Certification Opportunity…」进了 usca_sb947 的相关动态）
];

module.exports = { EXPERTS, EXPERT_SOURCES, SOURCES, NEWS_MUST, SAFETY_MUST, CADENCE, cadenceOf, AIHOT_API, LAW_NEWS_EXCLUDE_SITES };
