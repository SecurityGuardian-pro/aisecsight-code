/**
 * 海外观点：海外 AI 安全与网络安全专家在博客、Newsletter、Bluesky 上的发言。
 * 名单与身份说明在 sources.js 的 EXPERTS；信源带 expert 字段（只进这里的 views 为空，已在安全动态的三家照常进安全动态）。
 *
 * 收录规则：
 *   - 近 WINDOW_DAYS 天；只要本人发的（Bluesky 的转发、回复在解析时已去掉）；
 *   - 讲安全：网络安全方向的人，正文带安全词（SEC_RE）；AI 安全方向的人，带安全词，或带 AI 词 + AI 安全词（AISAFE_RE）；
 *     专做 AI 安全的机构（Redwood、CAIS）不过滤；
 *   - 不收：政治与涉华话题（POL_RE，站点在境外、没有备案，宁可少收）、广告与活动推广（PROMO_RE）、太短的帖子（不带链接且不到 100 字）；
 *   - 每人每天（北京时间）最多 PER_DAY 条，全栏最多 MAX 条，按时间新→旧。
 * 挂到事件：帖子里带的链接（ref）或原文链接与安全动态 / 治理动态某条的链接相同，或按标题判断是同一件事（events.sameEvent，3 天内），
 *   这条观点记 about（那件事），那件事记 experts（谁评论了，最多 5 人）。
 */
'use strict';
const events = require('./events');
const { EXPERTS, SOURCES } = require('./sources');
const { normalizeUrl } = require('./parse');
const P = require('./parse');

/*
   限速实测手机版观点页首屏不变，电脑版慢网 +0.45 秒，见 README 同日一条） */
const WINDOW_DAYS = 14, PER_DAY = 2, MAX = 250, EV_WINDOW = 3 * 86400e3, MIN_LEN = 100;   // 不带链接卡片的帖子正文至少 100 字
const SEC_RE = /\b(secur\w*|vulnerab\w*|exploit\w*|malware|ransomware|phish\w*|breach\w*|hack(s|ed|er|ers|ing)?|attack(s|ed|er|ers)?|threat\w*|CVE-\d+|zero[- ]?days?|0-?days?|backdoor\w*|spyware|stalkerware|botnet\w*|DDoS|exfiltrat\w*|leak(s|ed)?|infostealer\w*|APT\d*|incident response|red[- ]?team\w*|pentest\w*|bug bount\w*|disclos(ure|ed)|encrypt\w*|cryptograph\w*|E2EE|surveillance|privacy|authenticat\w*|passkey\w*|passwords?|credential\w*|patch(ed|es)?|prompt injection|jailbreak\w*|sandbox\w*|supply[- ]chain|CISA|NCSC|scam\w*|fraud\w*|deepfake\w*|cybercrim\w*|cyber(?!truck|cab|taxi)\w*|infosec|OT security|ICS|SCADA)\b/i;
const AI_RE = /\b(AI|LLMs?|GPT[-\w.]*|Claude|Gemini|Grok|Llama|chatbots?|agents?|agentic|models?|frontier|OpenAI|Anthropic|DeepMind|machine learning|neural)\b/i;
const AISAFE_RE = /\b(AI safety|safety|alignment|misalign\w*|catastroph\w*|existential|x-risk|loss of control|scheming|deceptive|deception|sabotage|oversight|interpretab\w*|evals?|evaluations?|bioweapons?|biosecurity|misuse|guardrails?|AI control|superintelligen\w*|risks?|system cards?|preparedness|responsible scaling|reward hacking)\b/i;
const POL_RE = /\b(elections?|electoral|midterms?|ballots?|voters?|Trump|Biden|Harris|Vance|MAGA|Republicans?|Democrats?|GOP|Gaza|Israel\w*|Palestin\w*|Hamas|Netanyahu|abortion|immigra\w*|ICE agents?|China|Chinese|Beijing|PRC|CCP|Taiwan\w*|Tibet\w*|Xinjiang|Uyghur\w*|Hong Kong|Xi Jinping|Tiananmen|Falun)\b|中国|中共|台湾|习近平|新疆|西藏|香港|天安门|特朗普|拜登|万斯|选举|中期选|民主党|共和党|移民|以色列|加沙|巴勒斯坦|哈马斯/i;   // 中文：AIHOT 收录的 X 帖子标题与摘要是中文
const PROMO_RE = /\b(sponsored|webinar|giveaway|discount|promo code|coupon|I'?m (speaking|hiring)|we'?re hiring|job (opening|posting)s?|pre-?order|subscribe (now|today)|livestream|merch|tickets? (are )?(on sale|available))\b/i;
/* 只对 Bluesky 帖子：自我推广（创业路演、播客或视频预告、「本周更新已发布」） */
const SELF_RE = /\b(podcast|episode|recording|demo day|my startup|pitched|going live|weekly vid(eo)?|weekly update is (up|out)|newsletter is (up|out)|in this week[’']?s newsletter|I[’']?ll be (at|speaking)|join me|register (now|here)|out now|I was quoted|quoted me|(quote|quoting|screenshot(ting)?) my own|my own (toot|post|skeet|tweet|thread)|interviewed me|I spoke (to|with))\b/i;   // 「I was quoted in a recent TechTarget article」「screenshot my own toot」（2026-11-19）
/* 2026-11-19 内容体检 6：
   软件版本发布（Simon Willison「llm 0.37.2」「datasette-apps 0.4a0」：标题只有「名称 版本号」）、固定栏目（Schneier「Friday Squid Blogging」）、
   书评（「The Web Is More Than Enough, by Paul Ford」）、播客单集预告（「Smashing Security podcast #493」）、金融话题（Gary Marcus 谈 Anthropic IPO） */
const RELEASE_RE = /^[\w.@/-]+\s+v?\d+(\.\d+)+[\w.-]*$/i;
/* 2026-11-20 健康检查 8 加：
   「PostgreSQL 19 Released」这类带 released / is out 的版本发布；
   同一个词尾刷屏的段子（Catalin「Can2shell we2shell stop2shell…」，五个以上的词带同样的词尾）；
   推荐别人账号（「Follow her for more expert insights」）；
   个人动态（「宣布不再担任 AI 公司顾问」、加入 / 离开某公司）；
   业界人物转发自家公司的产品发布（Brockman「OpenAI 发布两款网络安全产品」、Suleyman「Microsoft 发布 MAI Cyber 2 Flash」）。
   */
const RELEASE2_RE = /^[\w.@/+ -]{1,40}?\s+v?\d+(\.\d+)*[\w.-]*\s+(released|is (out|here)|now available)\s*$/i;
const FOLLOW_RE = /\b(follow (her|him|them)( for| on|\b)|give (her|him|them) a follow)\b/i;
const PERSONAL_RE = /不再担任|卸任|离职|出任|加入[^，。]{0,12}(担任|任职)|\b(no longer (advising|serving|working)|stepping down|stepped down|leaving [A-Z]\w+|joined [A-Z]\w+ as|joining [A-Z]\w+ as)\b/i;
const LAB_RE = /^\s*(OpenAI|Anthropic|Google DeepMind|DeepMind|Google|谷歌|Microsoft AI|Microsoft|微软|Meta|xAI)\s*(正式)?\s*(发布|推出|上线|宣布推出|launches|releases|introduces|unveils|announces)/i;
const LAB_KEEP_RE = /漏洞|发现|披露|研究|攻击|事件|评估|审查|vulnerab|exploit|disclos|research|attack|incident|evaluat|audit/i;
function suffixSpam(title) {
  const w = String(title || '').split(/\s+/).filter(x => x.length > 5);
  const c = new Map();
  w.forEach(x => { const s = x.toLowerCase().replace(/[^a-z0-9]+$/, '').slice(-6); c.set(s, (c.get(s) || 0) + 1); });
  return [...c.values()].some(n => n >= 5);
}
const COLUMN_RE = /^(Friday Squid Blogging|Upcoming Speaking Engagements)\b/i;
const BOOK_RE = /,\s+by\s+[A-Z][\w.'-]+(\s+[A-Z][\w.'-]+){0,3}\s*$|\bbook review\b/i;
const EPISODE_RE = /\bpodcast\s*#?\s*\d+|\bepisode\s*#?\s*\d+|\bep\.?\s*\d+\b/i;
const FIN_RE = /\b(IPO|valuation|investors?|stock (price|market)|share price|funding round|market cap)\b|上市|估值|股价|融资/i;
/* 选举舞弊一类的说法（Matt Blaze「the people who were assuring me that 2024 was hacked…」），POL_RE 没有 election 字样时也算政治 */
/* 涉华话题补漏（2026-11-19 第二轮体检 3）：Thomas Roccia「A new jailbreak plugin for DeepSeek Harness called "富江破甲"…」没写 China / Chinese，POL_RE 挡不住。
   ① 讲中国 AI 公司、模型的；② 外文帖子（Bluesky、博客）里夹着汉字的（引用中文工具名、中文内容）。X 帖子的标题和摘要是 AIHOT 改写的中文，不适用②。
   中国公司名用全称或英文名，「阿里」「腾讯」这类简称在中文摘要里另有含义的少，也一并认 */
const CN_AI_RE = /\b(DeepSeek|Qwen|Kimi|Moonshot AI|Zhipu|GLM-?\d|ChatGLM|Baidu|ERNIE|Alibaba|Tencent|Hunyuan|ByteDance|Doubao|Huawei|MiniMax|SenseTime|iFlytek|Manus)\b|深度求索|通义|千问|月之暗面|智谱|百度|文心|阿里巴巴|阿里云|腾讯|混元|字节跳动|豆包|华为|稀宇|商汤|科大讯飞/i;
const ELECT_RE = /\b(19|20)\d\d\s+(was|were|got)\s+(hacked|stolen|rigged)\b|\b(rigged|stolen) (election|vote)s?\b|\bvoting machines?\b|\bvote (count|tall)\w*\b|\bpolling (place|station)s?\b/i;
const RUDE_RE = /\b(fuck\w*|shit\w*|bullshit|asshole\w*)\b/i;   // 粗口（2026-11-18 试跑时有一条）
const NO_FILTER = new Set(['redwood', 'cais']);   // 专做 AI 安全的机构
/* 跑题帖：Jake Williams「The guard has a gun… *armed security* to police that laundry detergent」讲超市的持枪保安，
   只因带 security 被当成讲安全。① HIDDEN_URLS：按网址下架（经 normalizeUrl 比较；订阅源条目在 excluded 里挡，experts-manual 补充条目在 manualCands 里挡）；
   ② NONCYBER_SEC_RE：判断讲不讲安全之前先去掉非网络安全的 security 说法（持枪保安、保安、押金、实体安保、社保、工作稳定、粮食安全），
   其余安全词照常认（email security、security breach 不受影响）；「Social Security number(s)」（社保号泄露）不去掉；national security 不动 */
/* 健康检查点名的漏网帖。
   只收 14 天窗口里的（11-18 以后）；点名在 11-18 以前的（Schneier 豪华酒店 11-16 等）已经出了窗口，不再加 */
const HIDDEN_URLS = new Set([
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3i5jdqxwk2x',   // Jake Williams 持枪保安看守洗衣粉（2026-11-30）
  // 11-21 健康检查
  'https://x.com/DanielMiessler/status/2123088030244495520',   // Miessler 上线 AI 黑客事件追踪网站（11-18，自我宣传；11-23 再报）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n2obhgasqs2a',   // Jake Williams「It's a solo day since we all had things on」（11-19，节目闲聊；11-23 再报）
  // 11-23 健康检查
  'https://x.com/NeelNanda5/status/2123889182301139248',   // Nanda 腾讯发布 Hy4 前请第三方评估（11-20，涉华）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n2t7kpn5m22z',   // Jake Williams FBI 局长 Kash（11-21，党派政治）
  'https://www.schneier.com/blog/archives/2026/11/france-is-blaming-iran-for-the-fridge-cyberattack.html',   // Schneier 法国指责伊朗冰箱攻击（11-18，与 AI 无关）
  'https://bsky.app/profile/hacks4pancakes.com/post/3n2u7teypsc2d',   // Carhart「seeing ARTEX in our sleep」（11-21，闲聊）
  // 11-28 健康检查
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n2wncvkiyk2d',   // Jake Williams *Hero* 补丁广告（11-22，闲聊；11-23 也报过）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n2yhlz7eks2a',   // Jake Williams 陆军叠氮化铅（11-23，离题）
  'https://x.com/fr0gger_/status/2124768666806006078',   // Roccia 发布 PromptIntel（11-23，自我宣传；12-01 再报）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3345nkqqk2d',   // Jake Williams「your FBI has been hacked twice」（11-24，政治嘲讽；12-01 再报）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n32zw4ypic2a',   // Jake Williams「In today's @breachplease-fm」（11-24，宣传自己的节目；12-01 再报）
  // 12-01 健康检查
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3jydy4fmc2a',   // Jake Williams 空军一号云平台被黑（11-30，宣传自己的节目）
  'https://x.com/deanwball/status/2125745575152976367',   // Dean Ball 科技右翼与美国创新基金会（11-26，政治）
  'https://bsky.app/profile/doublepulsar.com/post/3n3khqiht3c2f',   // Beaumont MindsEye 开发商起诉 YouTuber（11-30，八卦）
  'https://www.schneier.com/blog/archives/2026/11/recent-outages-have-economic-causes.html',   // Schneier 近期停电的经济原因（11-27，与 AI 无关）
  // 12-06 健康检查第 12 项
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3niw4mqos2i',   // Jake Williams 英伟达循环融资、违反出口管制（12-02，金融、涉华）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3ukvinckk2m',   // Jake Williams「这是一场很有趣的讨论…」（12-04，节目宣传）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3tlb7fyk22o',   // Jake Williams「网络安全领域很多人的贡献不为人知…」（12-04，闲聊）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n3rgp4z4fc2i',   // Jake Williams HPE 产品仍有硬编码凭据（12-03，与 AI 无关，加节目）
  'https://simonwillison.net/2026/Dec/4/november/',   // Simon Willison November sponsors-only newsletter（12-04，自我宣传）
  'https://bsky.app/profile/troyhunt.com/post/3n3u5bjrwrk2v',   // Troy Hunt HIBP 13 周年（12-04，自我宣传，与 AI 无关）
  'https://grahamcluley.com/preview-the-crypto-crack-that-wasnt-a-plus-bonus/',   // Graham Cluley 付费节目预告（12-03）
  'https://risky.biz/SRB193/',   // Risky Business「Musk’s good business is bad politics」（12-03，伊朗、星链，政治）
  'https://bsky.app/profile/doublepulsar.com/post/3n3mtulxixc25',   // Kevin Beaumont「our manhole has been penetrated…」（12-01，玩笑帖）
  'https://www.bitdefender.com/en-us/blog/hotforsecurity/data-breach-woolworths-australia-14-million-customers-exposed',   // Graham Cluley Woolworths 数据泄露（12-05，与 AI 无关）
  'https://x.com/Miles_Brundage/status/2128310941146288536',   // Miles Brundage 头部 AI 公司放慢与中国竞争（12-03，提到中国，按涉华口径）
  'https://x.com/deanwball/status/2127960961155842344',   // Dean W. Ball「交易成本更高的蒸馏」（12-02，涉华）
  'https://x.com/elonmusk/status/2129028018085810201',   // Elon Musk「Grok Build 助评估并提升安全性」（12-05，推广自家产品）
  'https://bsky.app/profile/k8em0.bsky.social/post/3n3sge6ahkk25',   // Katie Moussouris 联合声明玩笑帖（12-03）
  // 12-13 周日内容检查第 10 项
  'https://simonwillison.net/2026/Dec/12/sign-in-with-bluesky/',   // Simon Willison 用 Bluesky 登录 Datasette（12-12，Advent 第 12 天，自家软件功能发布；还进了今日看点的海外观点框）
  'https://simonwillison.net/2026/Dec/6/datasette-apps/',   // Simon Willison Datasette Apps（12-06，Datasette Advent，同类）
  'https://bsky.app/profile/k8em0.bsky.social/post/3n4elhrvv4k2w',   // Katie Moussouris 报名 12-16 直播聊天（12-11，活动推广）
  'https://bsky.app/profile/troyhunt.com/post/3n4evor65rn2w',   // Troy Hunt 维也纳现场报道本周数据泄露（12-11，直播宣传，与 AI 无关）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n4dp44y2es2a',   // Jake Williams 感谢 @secitup 讨论 #NemesIIS（12-10，节目宣传）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n436yzr7rk2e',   // Jake Williams「我们今天讨论了…凭据被用于自动化流程」（12-07，节目宣传）
  'https://bsky.app/profile/campuscodi.risky.biz/post/3n4g4jmpyc22b',   // Catalin Cimpanu 欧盟通用旅行应用临时协议（12-11，与 AI、安全无关）
  'https://yoshuabengio.org/en',   // Yoshua Bengio 博客「Current AI agents have a motive to escape our control… Part 2」（12-08）：链接只是首页，内容与他 12-10 的 X 帖重复（X 帖保留）
  'https://bsky.app/profile/campuscodi.risky.biz/post/3n4janqacvc2o',   // Catalin Cimpanu：Gaijin 关闭 War Thunder 论坛
  // 12-20 周日内容检查第 11 项
  'https://bsky.app/profile/simonwillison.net/post/3n4qw6gbmgk2j',   // Simon Willison 用 Fly Sprites 2.0 给 Datasette Agent 加沙箱代码执行（12-16，自家软件功能发布，与下一条重复）
  'https://simonwillison.net/2026/Dec/15/fly-sprites-datasette-agent/',   // Simon Willison 同上，Advent 第 15 天
  'https://simonwillison.net/2026/Dec/15/hn-50906511/',   // Simon Willison「Ask HN：我怎样才能不再变笨」（12-15，编程学习建议，与 AI、安全无关）
  'https://bsky.app/profile/troyhunt.com/post/3n4ptlqjukk2a',   // Troy Hunt rewind.haveibeenpwned.com 小项目（12-15，自家产品宣传）
  'https://www.troyhunt.com/introducing-pwned-rewind-your-data-breach-history-in-review/',   // Troy Hunt「推出 Pwned Rewind」博客（12-15，同上，重复）
  'https://www.troyhunt.com/weekly-update-534/',   // Troy Hunt Weekly Update 534 维也纳直播（12-15，上周已下架的那场直播本身，直播宣传）
  'https://bsky.app/profile/malwarejake.bsky.social/post/3n4uiwikeb22c',   // Jake Williams Oracle 整数下溢、@ 节目嘉宾（12-17，节目宣传，与 AI 无关）
  'https://bsky.app/profile/hacks4pancakes.com/post/3n4jati4nps27',   // Lesley Carhart「Hopital 之于 Police」梗图（12-13，生活吐槽）
  // 12-27 周日内容检查第 11 项
  'https://bsky.app/profile/mattblaze.org/post/3n5bmwaxug22s',   // Matt Blaze 谈电影《圣诞故事》里的密码（12-22，与 AI、当前安全无关）
  'https://x.com/dawnsongtweets/status/2135042614973878302',   // Dawn Song「补丁发布如今已近乎等同于漏洞利用发布」（12-21，与 12-22「补丁日已成利用日」讲同一项研究，留 12-22 那条）
].map(u => normalizeUrl(u) || u));
/* 摘要里混进的配图路径和站内目录（2026-12-27 CC1227，Daniel Miessler「/images/predictions-2027.webp?v=db141174」「happen/predictions/ in 2027」）；译文把 images 也译成了「图像」。只改显示 */
const IMG_PATH_RE = /(?:\/(?:images?|img|图像|图片))?\/[\w-]+\.(?:webp|png|jpe?g|gif|svg)(?:\?v=\w+)?/gi;
const dropPaths = s => { const t = String(s || ''); if (!IMG_PATH_RE.test(t)) { IMG_PATH_RE.lastIndex = 0; return t; } IMG_PATH_RE.lastIndex = 0;
  return t.replace(IMG_PATH_RE, '\u0001').replace(/\u0001[\u0001\s]*/g, /[\u4e00-\u9fff]/.test(t) ? '。' : '. ').replace(/([A-Za-z\u4e00-\u9fff])\/[a-z-]+\/(?=[\s，。,.]|$)/g, '$1').replace(/。{2,}/g, '。').trim(); };
const isHidden = u => HIDDEN_URLS.has(normalizeUrl(u) || String(u || ''));
const NONCYBER_SEC_RE = /\b(armed|unarmed) security\b|\bsecurity (guards?|deposits?)\b|\bphysical security\b|\bsocial security(?! numbers?\b)\b|\b(job|food) security\b/gi;

const byExpert = new Map(EXPERTS.map(e => [e.id, e]));
const srcById = new Map(SOURCES.map(s => [s.id, s]));
/** 条目来自哪位作者（取第一个带 expert 的信源）；不是海外观点的信源的返回 null */
/* AI 业界人物（EXPERTS 里带 x 的）：经 AIHOT 收录的 X 帖子，按链接里的账号名认人（2026-11-18） */
const byX = new Map(EXPERTS.filter(e => e.x).map(e => [e.x.toLowerCase(), e]));
const byLi = new Map(EXPERTS.filter(e => e.li).map(e => [String(e.li).toLowerCase(), e]));
const X_SRC = { kind: 'x' };
const MANUAL = require('./experts-manual');
/* X 帖子的英文原帖：AIHOT 只给中文标题和摘要，
   原帖正文按帖子编号存在 x-originals.json（{ 编号: { x: 账号, en: 正文 } }，随部署包带上，每次发布重新读，改了不用重启）；
   补充条目直接写在 experts-manual.js 的 en 字段。页面字段 textEn，最多 EN_MAX 字 */
const ORIG_FILE = require('path').join(__dirname, 'x-originals.json'), EN_MAX = 2000;
const loadOriginals = () => { try { return JSON.parse(require('fs').readFileSync(ORIG_FILE, 'utf8')) || {}; } catch (e) { return {}; } };
const statusId = u => { const m = String(u || '').match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]+\/status\/(\d+)/); return m ? m[1] : ''; };
/* 摘要里有、英文原帖却丢掉的附链（2026-11-21）：AIHOT 原文区的链接常是单独的 <a>，只取可见文字时会留下「Read their story:」这类残句。
   把摘要里已有的完整网址补回；textEn 里若以 t.co 结尾，换成摘要里的展开地址。不编造正文。 */
function urlsOf(s) {
  const out = [], seen = new Set();
  const add = u => {
    u = String(u || '').replace(/[.,;:。，、]+$/, '');
    if (!u) return;
    const k = u.replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(u);
  };
  for (const m of String(s || '').matchAll(/https?:\/\/[^\s)）\]>"']+/g)) add(m[0]);
  for (const m of String(s || '').matchAll(/(?:^|[\s:：])((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s)）\]>"']+))/gi)) {
    let u = m[1];
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    add(u);
  }
  return out;
}

function completeEn(en, summary) {
  let t = String(en || '').trim();
  for (const u of urlsOf(summary)) {
    const bare = u.replace(/^https?:\/\//i, '');
    if (t.includes(u) || t.includes(bare)) continue;
    const m = t.match(/https?:\/\/t\.co\/\w+\s*$/);
    if (m) t = t.slice(0, t.length - m[0].length).replace(/\s+$/, '') + '\n' + u;
    else t = t ? t + '\n' + u : u;
  }
  return t;
}
function enOf(url, manualEn, orig, summary) {
  let t = String(manualEn || '').trim();
  if (!t) { const r = (orig || {})[statusId(url)]; t = String((r && (typeof r === 'string' ? r : r.en)) || '').trim(); }
  if (!t) return '';   // 没有原帖正文就不写 textEn（2026-11-26：以前只剩摘要里的一个网址也写进去，页面当成英文原文显示，Brockman、Hendrycks 各有一条）
  t = completeEn(t, summary);
  return t.length > EN_MAX ? t.slice(0, EN_MAX).replace(/\s+\S*$/, '') + '…' : t;
}
/** 英文原文是否没放全（2026-12-31 CT1231）：发布时超过 EN_MAX 被截，或采集时就只存了前约 2000 字（结尾是「…」）。
    页面在原文后面加一句「原文较长，余下部分请看原帖」。短帖自己以省略号结尾的不算 */
function enCut(url, manualEn, orig, summary) {
  let t = String(manualEn || '').trim();
  if (!t) { const r = (orig || {})[statusId(url)]; t = String((r && (typeof r === 'string' ? r : r.en)) || '').trim(); }
  return !!t && (completeEn(t, summary).length > EN_MAX || (t.length >= EN_MAX - 100 && /(…|\.{3})$/.test(t)));
}
/* 同一人删帖重发（2026-12-02 健康检查 12-01 第 9 项：Max Tegmark、Daniel Miessler 11-25 各两条，Marcus Hutchins 11-30 两条，几分钟内重发，原文只改了标点或一个词）：
   同一人、同一渠道、6 小时内、原文前 60 个词重合 90% 以上的只留后发的那条（先发的多半已删）。试跑线上与本机数据：重发的重合度都是 1，不同的帖子都不到 0.5 */
const REPOST_WINDOW = 6 * 3600e3, REPOST_SIM = 0.9;
const repostWords = s => String(s || '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[‘’`]/g, "'").replace(/[^a-z0-9一-鿿']+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 60);
function sameRepost(a, b) {
  if (a.length < 8 || b.length < 8) return false;
  const A = new Set(a), B = new Set(b);
  let n = 0; A.forEach(w => { if (B.has(w)) n++; });
  return n / new Set([...A, ...B]).size >= REPOST_SIM;
}
function manualCands(now, cut) {
  const out = [];
  for (const m of MANUAL) {
    const e = (m.who && byExpert.get(m.who)) || (m.x && byX.get(String(m.x).toLowerCase())) || (m.li && byLi.get(String(m.li).toLowerCase()));
    if (!e || !m.url || !m.title || isHidden(m.url)) continue;   // 下架的网址（2026-11-30）
    const t = new Date(m.date).getTime();
    if (!(t >= cut && t <= now + 3600e3)) continue;
    out.push({
      it: Object.assign({ id: 'url:' + m.url, date: m.date, url: m.url, title: m.title, summary: m.summary || '' }, m.en ? { en: m.en } : {}),
      e, s: (m.li || /(?:linkedin\.com|lnkd\.in)/i.test(m.url || '')) ? { kind: 'linkedin' } : X_SRC, t, ready: true
    });
  }
  return out;
}
function expertOf(it) {
  for (const f of it.feeds || []) { const s = srcById.get(f); if (s && s.expert && byExpert.has(s.expert)) return { e: byExpert.get(s.expert), s }; }
  const m = String(it.url || '').match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\//);
  if (m && byX.has(m[1].toLowerCase()) && (it.feeds || []).some(f => /^aihot-/.test(f))) return { e: byX.get(m[1].toLowerCase()), s: X_SRC };
  return null;
}
const textOf = it => String(it.title || '') + ' ' + String(it.summary || '').slice(0, 600);
/** 讲不讲安全（按人的方向） */
function relevant(it, e, kind) {
  if (NO_FILTER.has(e.id)) return true;
  const t = textOf(it).replace(NONCYBER_SEC_RE, ' ');   // 持枪保安、社保这类不算（2026-11-30）
  if (SEC_RE.test(t)) return true;
  /* 经 AIHOT 收录的 X 帖子（标题和摘要已改写成中文，2026-11-19 起各方向的人都可能有）与 AI 业界人物：按安全动态的规则，标题要带安全词 */
  if (kind === 'x' || e.group === 'industry') return (AI_RE.test(t) && AISAFE_RE.test(t)) || require('./publish')._topic.isSafety(it.title, it.summary, true);
  return e.group === 'ai' && AI_RE.test(t) && AISAFE_RE.test(t);
}
/** 不收的原因（没有则返回 ''） */
/* 人工中文标题（2026-11-20 健康检查）：Zvi「Fable and Mythos 5.2: The System Card」是模型名，不该加书名号；
   Roccia「Check Point found a Codex jailbreak…」是「针对 Codex 的越狱」，不是「名为 Codex」 */
/* 2026-12-06 健康检查第 12 项：DeepL 译文 12-05 起没有新增，Catalin Cimpanu、Zvi 12-05 两条只有英文；sum 是人工中文摘要（只在没有机器译文时用） */
const MANUAL_ZH = [
  // 线上的逐条编辑记录不在开源版里，每条的格式看下面怎么用它
];
function excluded(it, kind, e) {
  if (isHidden(it.url)) return '站长下架';   // 2026-11-30
  const t = textOf(it);
  if (POL_RE.test(t) || ELECT_RE.test(t)) return '政治或涉华话题';
  if (CN_AI_RE.test(t) || (kind !== 'x' && /[一-龥]/.test(t))) return '政治或涉华话题';
  const title = String(it.title || '').trim();
  if (RELEASE_RE.test(title) || RELEASE2_RE.test(title)) return '软件版本发布';
  if (suffixSpam(title)) return '段子';
  if (FOLLOW_RE.test(t)) return '推荐账号';
  if (PERSONAL_RE.test(title)) return '个人动态';
  if (e && e.group === 'industry' && LAB_RE.test(title) && !LAB_KEEP_RE.test(title)) return '自家产品发布';
  if (COLUMN_RE.test(title)) return '固定栏目';
  if (BOOK_RE.test(title)) return '书评';
  if (EPISODE_RE.test(title)) return '播客预告';
  if (FIN_RE.test(title)) return '金融话题';
  if (PROMO_RE.test(t)) return '广告或活动推广';
  if (RUDE_RE.test(t)) return '粗口';
  if (kind === 'bsky') {
    if (SELF_RE.test(t)) return '自我推广';
    if ((String(it.title || '').match(/(^|\s)-\s?[A-Z]/g) || []).length >= 4) return '简报目录';   // 「-Hackers accessed… -Germany grounds…」一串标题（Catalin 的新闻简报目录，连帖合并后出现）
    /* 去掉链接、话题标签和 @ 之后的正文：只剩一个链接的不收；不带链接卡片的要够长 */
    const body = String(it.title || '').replace(/https?:\/\/\S+|\b[\w.-]+\.(com|org|net|social|io|app|me)\/\S*|[#@][\w.-]+/g, '').replace(/\s+/g, ' ').trim();
    if (body.length < 20 || (body.length < MIN_LEN && !it.ref)) return '太短';
  }
  return '';
}
/* 摘录的译文收在整句上（2026-11-18：原文按字数截断，译文停在「（第」这样的半句）：
   不是句末标点结尾的，截到最后一个句号（不少于全文四成），否则截到最后一个逗号或分号；都加「……」表示后面还有 */
function tidyEnd(s) {
  s = String(s || '').trim().replace(/(…|\.\.\.)+$/, '').trim();
  if (!s || /[。！？」”』）)]$/.test(s)) return s;
  const end = Math.max(s.lastIndexOf('。'), s.lastIndexOf('！'), s.lastIndexOf('？'));
  if (end >= s.length * 0.4) return s.slice(0, end + 1) + '……';
  const comma = Math.max(s.lastIndexOf('，'), s.lastIndexOf('；'), s.lastIndexOf('：'));
  return (comma >= s.length * 0.4 ? s.slice(0, comma) : s) + '……';
}
/* 文字主要是中文（2026-11-26）：与页面 exIsZh 同一规则。去掉网址后数汉字与英文字母，汉字数 ×4 不少于字母数算中文。
   经 AIHOT 收录的 X 帖子标题、摘要都是中文，英文要靠 textEn（x-originals.json）；页面英文模式遇到中文且没有 textEn 时只显示「暂无英文版」 */
function isZhText(s) {
  const x = String(s || '').replace(/https?:\/\/\S+/g, ''), c = (x.match(/[\u3400-\u9fff]/g) || []).length, l = (x.match(/[A-Za-z]/g) || []).length;
  return c > 0 && c * 4 >= l;
}
/** textEn 里有英文正文（去掉网址后还有英文字母） */
const hasRealEn = s => /[A-Za-z]/.test(String(s || '').replace(/https?:\/\/\S+/g, ''));
/** 英文模式下拿不到英文的条目：标题是中文、又没有英文原帖正文（textEn 为空或只有网址）。返回 [{ url, channel, name, statusId }]，供 _dev/fill-x-originals.js 补原帖 */
function missingEn(items) {
  return (items || []).filter(o => !hasRealEn(o.textEn) && isZhText(o.title)).map(o => ({ url: o.url, channel: o.channel, name: o.name, statusId: statusId(o.url) }));
}
const bjDay = d => new Date(new Date(d).getTime() + 8 * 3600e3).toISOString().slice(0, 10);

/**
 * 选出海外观点（不读写文件）。
 * @param all   条目库（已按 publish 的规则处理过日期的数组）
 * @param tr    译文缓存（translate.load()）；lookup 取中文
 * @returns { items: 页面数据, shown: 要翻译的 [{id,title,summary}] }
 */
function build(all, now, tr) {
  const lookup = require('./translate').lookup;
  const cut = now - WINDOW_DAYS * 86400e3;
  const cands = [];
  for (const it of all) {
    const x = expertOf(it);
    if (!x) continue;
    const t = new Date(it.date).getTime();
    if (!(t >= cut && t <= now + 3600e3)) continue;
    if (!relevant(it, x.e, x.s.kind) || excluded(it, x.s.kind, x.e)) continue;
    cands.push({ it, e: x.e, s: x.s, t });
  }
  const seenUrl = new Set(cands.map(c => c.it.url));
  for (const c of manualCands(now, cut)) {
    if (seenUrl.has(c.it.url)) continue;
    seenUrl.add(c.it.url);
    cands.push(c);
  }
  cands.sort((a, b) => b.t - a.t);
  const perDay = new Map(), items = [], shown = [], orig = loadOriginals(), posted = [];
  for (const c of cands) {
    /* 删帖重发只留后发的那条（cands 新→旧，先遇到的是后发的），不占当天的条数 */
    const xk = c.s.kind === 'x' || c.s.kind === 'linkedin';
    const words = repostWords(xk ? enOf(c.it.url, c.it.en, orig, c.it.summary) : c.it.title + ' ' + (c.it.summary || ''));
    if (posted.some(p => p.who === c.e.id && p.kind === c.s.kind && Math.abs(p.t - c.t) <= REPOST_WINDOW && sameRepost(p.words, words))) continue;
    const k = c.e.id + '|' + bjDay(c.it.date);
    if ((perDay.get(k) || 0) >= PER_DAY) continue;
    perDay.set(k, (perDay.get(k) || 0) + 1);
    posted.push({ who: c.e.id, kind: c.s.kind, t: c.t, words });
    const it = c.it, bsky = c.s.kind === 'bsky', xp = c.s.kind === 'x', li = c.s.kind === 'linkedin';
    const o = { id: it.id, date: it.date, who: c.e.id, name: c.e.name, role: c.e.role, group: c.e.group, channel: bsky ? 'Bluesky' : xp ? 'X' : li ? 'LinkedIn' : '博客', url: it.url, title: it.title };
    if (c.e.zh) o.zh = c.e.zh;   // 中文名
    if (xp && it.aihotUrl) o.aihot = it.aihotUrl;   // X 国内打不开：给 AIHOT 的中文页
    if (xp || li) { const en = enOf(it.url, it.en, orig, it.summary); if (en) { o.textEn = en; if (enCut(it.url, it.en, orig, it.summary)) o.enCut = true; } }   // 英文原帖（X、LinkedIn）；摘要里的附链一并补上
    /* 博客摘录：海外观点专用的信源取 700 字（summaryMax）；送译 2026-12-06 起最多 400 字（按整句截，原来译到 700 字）；和安全动态共用的三家仍是 300 字 */
    const sMax = c.s.summaryMax || 300;
    /* Bluesky 帖子的 summary 只能是帖子里外部链接的卡片（有 ref 时）；没有 ref 的 summary 是后台补全摘要抓网页得来的（「did:plc:… 正文」，2026-11-18 Kevin Beaumont 那条），不用 */
    const sum = bsky && !it.ref ? '' : String(it.summary || '');
    const rmTail = P.hasReadMore(P.decodeText(sum));   // 摘要结尾的「Read more in my article on …」（2026-11-21）：只改显示，送译与查缓存仍用原摘要
    if (sum) o.summary = P.dropReadMore(P.decodeText(sum.slice(0, sMax)));
    if (it.ref) o.ref = it.ref;
    if (require('./linkcheck').cnBlocked(it.url)) o.abroad = true;   // 原帖网站国内常打不开（Bluesky、Substack 等），页面标「境外」
    const req = Object.assign({ id: it.id, title: it.title, summary: sum, expert: true, cat: 'experts' }, sMax > 300 ? { sumMax: Math.min(sMax, 400) } : {});   // expert：后台补全摘要（worker.startEnrich）跳过
    if (!c.ready) {
      const zh = tr && lookup(tr, it.id, req);
      const T = require('./translate');
      if (zh && zh.title) o.titleZh = T.fixTerms(T.fixTitleMarks(zh.title), it.title);
      const mz = MANUAL_ZH.find(m => String(it.url || '').includes(m.url));
      if (mz) o.titleZh = mz.zh;
      if (zh && zh.summary) o.summaryZh = P.dropReadMore(P.decodeText(tidyEnd(T.fixTerms(T.fixTitleMarks(zh.summary), sum))), rmTail);
      else if (mz && mz.sum && o.summary) o.summaryZh = mz.sum;   // 人工中文摘要（2026-12-06）
      if (o.summary) o.summary = dropPaths(o.summary);
      if (o.summaryZh) o.summaryZh = dropPaths(o.summaryZh);
      shown.push(req);
    }
    items.push(o);
  }
  /* 先合并同一事件的博客，再截到 MAX 条（2026-11-21：原来先截 100 再合并，页面只剩 98 条）；送译只留页面上用得到的（显示的条目和并进 same 的） */
  const out = foldSame(items).slice(0, MAX);
  const used = new Set();
  out.forEach(o => { used.add(o.url); (o.same || []).forEach(x => used.add(x.url)); });
  const idUrl = new Map(items.map(o => [o.id, o.url]));
  return { items: out, shown: shown.filter(r => used.has(idUrl.get(r.id))) };
}
/* 同一事件多人各发一条（2026-11-19 第二轮体检 3）：「法国指责伊朗攻击超市冷冻柜」Schneier、Risky Business、Graham Cluley 各一条，
   Optimizely 被劫持 Krebs、Risky Business 各一条。博客文章多是转述新闻，同一件事（events.sameEvent，10 天内）只留最新的一条，
   其余记在它的 same 里（页面显示「同一件事另有……也谈到」并给原文链接）。X 帖子是各人的看法，不合并；Bluesky 帖子按整段正文比，
   长帖之间容易误判成同一件事（测试里两条不同的帖子因结尾相同被并到一起），也不合并 */
const SAME_WINDOW = 10 * 86400e3;
function foldSame(items) {
  const keyOf = o => ({ title: o.title, titleZh: o.titleZh || '', date: o.date, url: o.url });
  const kept = [], out = [];
  for (const o of items) {
    if (o.channel === '博客') {
      const host = kept.find(h => h.who !== o.who && events.sameEvent(keyOf(h), keyOf(o), SAME_WINDOW));
      if (host) {
        (host.same = host.same || []).push({ who: o.who, name: o.name, zh: o.zh, channel: o.channel, url: o.url, title: o.titleZh || o.title, date: o.date });
        continue;
      }
      kept.push(o);
    }
    out.push(o);
  }
  return out;
}

/**
 * 观点挂到事件：events 是安全动态、治理动态的条目（页面数据，带 url、also、title、titleZh、date）。
 * 就地改：观点记 about { title, url, view }，事件记 experts [{ who, name, url }]（同一人只记一次，最多 5 人）。返回挂上的观点条数。
 */
/* 按「同一具体对象」认评论的是哪件事。
   用 events.sameObject：帖子标题 + 正文（X、LinkedIn 的英文原文在 textEn，summary 是中文）与事件共有少见的具体对象，且至少一个在标题里点名。 */
function postKey(o) {
  const zhSum = isZhText(o.summary || '');
  return { url: o.url, date: o.date, title: o.title, titleZh: o.titleZh || '',
    summary: o.textEn || (zhSum ? '' : o.summary || ''), summaryZh: o.summaryZh || (zhSum ? o.summary : '') };
}
/* 另一条：观点行和新闻标题点了同一个具体名字（ARTEX、MONAI Label）。events.sameObject 要求对象在近 30 天少见（新闻去重怕把同一工具的不同报道并成一条），
   ARTEX 近 30 天 17 篇报道就不算少见了；挂观点不怕这个——评论的就是这件事，挂到哪篇报道下都对。
   机构、系统这类名字（FBI、Linux）一个名字底下事情太多，不算（试跑：「FBI 被黑两次」挂到 ARTEX 预警、Linux 运行时挂到 GPT-6 Cyber 提权漏洞） */
const TOPIC_EXTRA = ['fbi', 'nsa', 'cisa', 'ncsc', 'enisa', 'nato', 'nist', 'linux', 'windows', 'android', 'apple', 'amazon', 'meta', 'aws', 'azure',
  'europeancommission', 'california', 'doj', 'ftc', 'sec', 'dhs', 'justicedepartment', 'departmentofjustice', 'europol', 'interpol', 'whitehouse',   /* 2026-12-25 HC1225：Krebs 写 ShinyHunters 起诉书，只因都提到 DOJ 就挂到「司法部撤销对科罗拉多 AI 法的挑战」 */
   'attorneygeneral', 'pentagon', 'congress', 'senate', 'xai', 'grok', 'llama', 'mistral'];
let TOPIC_GENERIC = null;   // 用到时才建（IC_GENERIC 在文件后面定义）
const TOPIC_CAP = 0.03;     // 近 30 天超过 3% 的条目都提到的名字不算具体
const titleNames = it => {
  TOPIC_GENERIC = TOPIC_GENERIC || new Set([...IC_GENERIC, ...TOPIC_EXTRA]);
  const x = events.objectsOf(it);
  return [...x.inTitle].filter(k => !x.models.has(k) && !k.startsWith('数:') && !TOPIC_GENERIC.has(k));
};
function sameName(o, ev, df) {
  const dt = new Date(o.date) - new Date(ev.date);
  if (!(dt <= EV_WINDOW && dt >= -86400e3)) return false;   // 观点在新闻前一天到后三天
  if (events.notSame(o, ev)) return false;
  const A = titleNames(postKey(o));
  if (!A.length) return false;
  const B = new Set(titleNames(ev)), pool = df || events.objectPool();
  const cap = pool && pool.n ? Math.max(4, Math.ceil(pool.n * TOPIC_CAP)) : Infinity;
  return A.some(x => B.has(x) && (!pool || (pool.get(x) || 0) <= cap));
}
const evKey = ev => ({ url: ev.url, date: ev.date, title: ev.title, titleZh: ev.titleZh, summary: ev.summary || ev.sum, summaryZh: ev.summaryZh });
/* 共有的只是政府机构（「DOJ」和「Justice」还会被算成两个对象）时不算同一件事（2026-12-25 HC1225） */
const AGENCY = new Set(['fbi', 'nsa', 'cisa', 'ncsc', 'enisa', 'nato', 'nist', 'doj', 'justice', 'ftc', 'sec', 'dhs', 'justicedepartment', 'departmentofjustice', 'europol', 'interpol', 'whitehouse', 'pentagon', 'congress', 'senate', 'europeancommission']);
const sameThing = (a, b, df) => { if (events.notSame(a, b)) return false; const r = events.sameObject(a, b, df, true); return !!(r && r.ok && r.shared.some(k => !AGENCY.has(k))); };
const sameObj = (o, ev, df) => { const e = evKey(ev), p = postKey(o); return events.sameEvent(p, e, EV_WINDOW) || sameThing(p, e, df) || sameName(o, e, df); };

/**
 * 今日看点的热点行补海外观点（2026-11-27）：栏目外进热点的条目（hot pool）不经过 attach，原来永远不带观点。
 * 就地改 hot：没有 experts 的行，按 原文 / 其他报道网址对上观点的 about，或 sameObj 认出同一件事，记 experts（同一人一次，最多 5 人）。
 * df：对象词频（events.objectDf(候选条目)）；没有时只按网址对。返回补上的行数。
 */
function attachHot(hot, posts, df) {
  const norm = u => normalizeUrl(u) || u;
  let n = 0;
  for (const h of hot || []) {
    if (Array.isArray(h.experts) && h.experts.length) continue;
    const urls = new Set([h.url, h.link && h.link.url].concat((h.others || []).map(x => Array.isArray(x) ? x[1] : x && x.url)).filter(Boolean).map(norm));
    const ev = { url: h.url, date: h.date, title: h.title, titleZh: h.titleZh, sum: h.sum };
    const got = [];
    for (const o of posts || []) {
      if (!o || !o.who || urls.has(norm(o.url)) || got.some(x => x.who === o.who) || got.length >= 5) continue;
      if ((o.about && o.about.url && urls.has(norm(o.about.url))) || (o.ref && urls.has(norm(o.ref))) || (df && sameObj(o, ev, df))) {
        got.push(Object.assign({ who: o.who, name: o.name, url: o.url }, o.zh ? { zh: o.zh } : {}));
      }
    }
    if (got.length) { h.experts = got; n++; }
  }
  return n;
}

function attach(items, evs, viewOf) {
  const norm = u => normalizeUrl(u) || u;
  const urlsOf = ev => new Set([ev.url].concat((ev.also || []).map(a => a && a.url)).filter(Boolean).map(norm));
  const evUrls = evs.map(ev => ({ ev, urls: urlsOf(ev) }));
  evs.forEach(ev => { delete ev.experts; });
  let n = 0;
  for (const o of items) {
    /* 这篇本身就在动态栏目里（Redwood、Embrace The Red 等也是安全动态的信源）：不算评论了一件事，那一条不挂、也不拿它比 */
    const self = norm(o.url), others = evUrls.filter(x => !x.urls.has(self));
    const ref = o.ref ? norm(o.ref) : '';
    const same = (t, z) => others.find(x => events.sameEvent({ title: t, titleZh: z, date: o.date }, { title: x.ev.title, titleZh: x.ev.titleZh, date: x.ev.date }, EV_WINDOW));
    /* 帖子带链接时，再用链接卡片的标题（被链接文章的标题，写法和新闻标题接近）比一次 */
    /* 卡片标题末尾的网站或栏目名（「… | Threat Intel」）去掉：泛词「威胁情报」「网络攻击」曾让 GravityRAT 的帖子挂到 Google 威胁情报组那条（2026-11-18 试跑）；
       用卡片标题比对时相似度要求也更高（≥ 0.35，平时的门槛是 0.23–0.3） */
    const noSite = s => String(s || '').split('：')[0].replace(/\s*[|｜]\s*[^|｜]{1,40}$/, '').replace(/(…|\.\.\.)+$/, '').trim();
    const card = o.ref && o.summary ? noSite(o.summary) : '';
    const cardZh = card && o.summaryZh ? noSite(o.summaryZh) : '';
    const sameCard = () => others.find(x => { const a = { title: card, titleZh: cardZh, date: o.date }, b = { title: x.ev.title, titleZh: x.ev.titleZh, date: x.ev.date };
      return events.sameEvent(a, b, EV_WINDOW) && events.similarity(a, b) >= 0.35; });
    const hit = (ref && others.find(x => x.urls.has(ref))) || same(o.title, o.titleZh) || (card.length >= 12 && sameCard()) ||
      others.find(x => sameObj(o, x.ev));
    if (!hit) { delete o.about; continue; }
    const ev = hit.ev;
    o.about = Object.assign({ title: ev.titleZh || ev.title, url: ev.url, view: (viewOf && viewOf(ev)) || '' }, ev.titleZh && ev.title && !isZhText(ev.title) ? { titleEn: ev.title } : ev.titleEn && !isZhText(ev.titleEn) ? { titleEn: ev.titleEn } : {});   // AIHOT 收录的条目原题就是中文，英文题在 titleEn（2026-12-27 CC1227，Latent Space「OpenAI 暂停 EIM-1……」）
      // titleEn：英文模式显示事件的英文原题（2026-11-26）
    ev.experts = ev.experts || [];
    if (!ev.experts.some(x => x.who === o.who) && ev.experts.length < 5) ev.experts.push(Object.assign({ who: o.who, name: o.name, url: o.url }, o.zh ? { zh: o.zh } : {}));
    n++;
  }
  return n;
}

/* ---- 观点挂到法规与大事记----
   宁可漏挂，不要挂错：
   - 法规：只看标题（含中文标题），用法规相关动态同一套专属关键词（review.lawTitleMatch，与 publish.mapLaws 一致）；
     一条命中 3 部以上的多是综述，不挂；
   - 大事记：只认事件的专有代号——大事记标题里的 PHP2Shell、EchoLeak、s1ngularity、postmark-mcp 这类词，和事件里写到的 CVE 编号；
     公司、产品名（OpenAI、ChatGPT、OpenClaw、LiteLLM……）不算；代号只属于一起事件才挂；帖子要在事件发生后 60 天内（之前 3 天起算）；
   - experts-manual.js 的条目可带 laws: [法规 id]、incident: '大事记编号'（每天同步时判断帖子讲的是哪部法规、哪起事件），
     按页面里真实的 id 核对，不存在的丢掉，再与自动匹配合并；写 laws: [] 表示不要自动挂法规。
   输出：观点记 laws [{ id, name }]、incident { id, title }；页面按这两项在法规详情、大事记详情列出谁评论过。 */
const IC_GENERIC = new Set(['chatgpt', 'openai', 'deepseek', 'github', 'gitlab', 'pypi', 'npm', 'openclaw', 'clawhub', 'opencode', 'litellm', 'huggingface', 'copilot',
  'anthropic', 'claude', 'gemini', 'google', 'microsoft', 'nvidia', 'youtube', 'linkedin', 'whatsapp', 'iphone', 'macos', 'ios', 'pan-os', 'mcp']);
const IC_WINDOW = 60 * 86400e3, IC_BEFORE = 3 * 86400e3;
/** 大事记里能认出这起事件的专有代号（小写）：标题里字母数字混排（PHP2Shell）、驼峰（EchoLeak）、连字符小写（postmark-mcp）的词，加上事件里写到的 CVE 编号 */
function incidentCodes(v) {
  const out = new Set();
  for (const w of String(v.t || '').match(/[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/g) || []) {
    const k = w.toLowerCase();
    if (IC_GENERIC.has(k) || k.length < 5) continue;
    if ((/\d/.test(w) && (w.match(/[A-Za-z]/g) || []).length >= 4 && !/^(gpt|cve|claude|gemini|llama|mythos)/i.test(w)) || /[a-z][A-Z]/.test(w) || /^[a-z]{3,}-[a-z]{3,}$/.test(w)) out.add(k);
  }
  const all = [v.t, v.s].concat(v.x ? [].concat(v.x.how || [], v.x.hit || [], v.x.resp || []) : []).join(' ');
  (all.match(/CVE-\d{4}-\d{4,}/gi) || []).forEach(c => out.add(c.toLowerCase()));
  return out;
}
const dayStart = d => Date.parse(String(d || '').length === 7 ? d + '-01T00:00:00+08:00' : d + 'T00:00:00+08:00');
/** 按页面里的真实 id 核对补充条目带的 laws / incident；不存在的丢掉 */
function validHints(m, lawIds, incIds) {
  const laws = [...new Set([].concat(m && m.laws || []).map(String))].filter(id => lawIds.has(id));
  const incident = m && m.incident && incIds.has(String(m.incident)) ? String(m.incident) : '';
  return { laws, incident };
}
/**
 * 就地改：给每条观点记 laws、incident（没有的不写）。返回 { laws: 挂上法规的条数, incidents: 挂上大事记的条数 }。
 * @param laws       页面 LAWS（[{ id, name }]）
 * @param incidents  页面 INCIDENTS（[{ d, t, s, x }]）
 * @param incIds     与 incidents 一一对应的编号（seo.incidentIds）
 */
function linkRefs(items, laws, incidents, incIds) {
  const review = require('./review');
  const lawById = new Map((laws || []).map(l => [l.id, l])), lawIds = new Set(lawById.keys());
  const ics = (incidents || []).map((v, i) => ({ v, id: incIds[i], codes: incidentCodes(v), t0: dayStart(v.d) }));
  const icById = new Map(ics.map(x => [x.id, x])), icIds = new Set(icById.keys());
  /* 代号只属于一起事件才用（同一个词出现在两起事件里就不能区分） */
  const owners = new Map(); ics.forEach(x => x.codes.forEach(c => owners.set(c, (owners.get(c) || 0) + 1)));
  const hintOf = new Map(MANUAL.filter(m => m && m.url).map(m => [m.url, m]));
  const n = { laws: 0, incidents: 0 };
  for (const o of items) {
    delete o.laws; delete o.incident;
    const m = hintOf.get(o.url);
    const h = validHints(m, lawIds, icIds);
    let auto = [...new Set(review.lawTitleMatch(o.title, o.titleZh).concat(o.titleZh ? review.lawTitleMatch(o.titleZh, o.title, true) : []))].filter(id => lawIds.has(id));
    if (auto.length > 2) auto = [];   // 一条提到三部以上的多是综述
    /* 补充条目写 laws: [] 表示不要自动挂法规（2026-11-27） */
    const skipAutoLaws = !!(m && Array.isArray(m.laws) && m.laws.length === 0);
    const ids = [...new Set(h.laws.concat(skipAutoLaws ? [] : auto))];
    if (ids.length) { o.laws = ids.map(id => ({ id, name: lawById.get(id).name })); n.laws++; }
    let ic = h.incident;
    if (!ic) {
      const text = [o.title, o.titleZh, o.summary, o.summaryZh].filter(Boolean).join(' ').toLowerCase(), t = new Date(o.date).getTime();
      const has = c => new RegExp('(^|[^a-z0-9])' + c.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&') + '(?![a-z0-9])').test(text);
      const hit = ics.filter(x => t >= x.t0 - IC_BEFORE && t <= x.t0 + IC_WINDOW && [...x.codes].some(c => owners.get(c) === 1 && has(c)));
      if (hit.length === 1) ic = hit[0].id;
    }
    if (ic) { o.incident = { id: ic, title: icById.get(ic).v.t }; n.incidents++; }
  }
  return n;
}

module.exports = { dropPaths, repostWords, sameRepost, isZhText, hasRealEn, missingEn, build, attach, attachHot, postKey, linkRefs, foldSame, validHints, incidentCodes, tidyEnd, expertOf, relevant, excluded, isHidden, HIDDEN_URLS, NONCYBER_SEC_RE, SEC_RE, AISAFE_RE, POL_RE, PROMO_RE, SELF_RE, WINDOW_DAYS, PER_DAY, MAX, statusId, enOf, enCut, urlsOf, completeEn, ORIG_FILE };
