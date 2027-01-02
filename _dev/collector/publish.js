/**
 * 发布：从条目库生成前端读取的三份视图文件与源健康数据（不访问网络）。
 *   data/ai-news-data.json      AI 治理动态：政策/监管/立法/标准/治理新闻，权威一手源预留名额，旧文不进“最新”
 *   data/model-safety-data.json 模型安全：近 7 天按评分（不足时放宽到 30 天），HF / MS 必保
 *   data/ai-news-archive.json、data/model-safety-archive.json 往期归档：近 90 天上过上面两个视图的条目，供搜索（归档文件首次缺失时按条目库逐日回放补齐）
 *   data/white-paper-data.json  白皮书：按发布时间，叠加常青锚点
 *   data/source-health.json     源健康：每个信源的真实抓取结果、间隔、连续失败、产出与新鲜度
 * 评分含时效加成，所以每次发布都重新计算。
 */
'use strict';
const path = require('path');
const store = require('./store');
const { SOURCES, NEWS_MUST, SAFETY_MUST, cadenceOf } = require('./sources');
const { normTitleKey, identityOf, clean, isGamble, isRumorRoundup, displayUrl, AI_STRICT_RE } = require('./parse');
const parse = require('./parse');
const { weeklyNew, decideTimeline } = require('./collect');
const translate = require('./translate');
const enrich = require('./enrich');
const review = require('./review');
const events = require('./events');
const caption = require('./caption');   // 图片说明 / 署名（2026-12-13）
const experts = require('./experts');   // 海外观点（2026-11-18）   // 同一件事的判断（2026-11-13 A2）
let EN_CACHE = null;   // 英文译文缓存（translate.toEnglish，2026-11-27 白皮书 / 安全动态 / 治理动态英文版）
let TR_CACHE = null;   // 本次发布读取的译文缓存（buildViews 开始时加载）
let ARCH_EN = null;   // 往期存档里的英文标题，网址 → titleEn（buildViews 开始时加载，2026-12-06）
function loadArchEn() {
  const m = new Map();
  ['safetyArchive', 'newsArchive'].forEach(f => { const j = store.readJSON(FILES[f], null); ((j && j.items) || []).forEach(a => { if (a && a.url && a.titleEn && !m.has(a.url)) m.set(a.url, a.titleEn); }); });
  return m;
}

const NEWS_MAX = 40, SAFE_MAX = 40, MIN_KEEP = 3, SRC_CAP = 6;
/* 白皮书待核实名单（state/wp-pending.json）：近 60 天、最多 30 份（2026-12-06）。原来按页面上限 WP_MAX 64 减去人工核实条目数，核实条目到 57 份时只剩 7 个名额、到 61 份只剩 3 个 */
const WP_PENDING_MAX = 30, WP_PENDING_DAYS = 60;
const HOT_TR_MAX = 8;   // 栏目外英文热点候选每轮最多送译条数（2026-11-19 定 20；2026-12-06 压缩用量改 8，按上热点的可能性排序，已译过的不占名额）
const HOT_EXTRA_MS = 8 * 86400e3;   // 没选进栏目的条目，近 8 天内的留作今日看点候选（热点窗口最长 72 小时按最新一篇报道算，首篇最早 7 天前，见 daily.js）
const HOT_POOL_FILE = path.join(store.STATE_DIR, 'hot-pool.json');   // 只给 daily.js 读，不对外提供
const VIEW_SRC_CAP = { safety: 3 };
/* 旧文章晚进库：Google News、Bing 给的是它们收录的时间，几个月前的旧文（康涅狄格参议院民主党 5 月的声明、
   Mashable 2024 年的稿子）最近才被收进来，就被当成新闻上了当前列表。原文页上的发布日期（item.pubPage：补摘要、补简述、Bing 时间核对时顺带读，
   见 parse.pageDates，不另抓）比收录时间早 STALE_DAYS 天以上的：
   - 媒体报道：不进当前列表（治理动态、安全动态和它们的今日看点候选；手机版、英文版用同一份数据）；

   没有 pubPage 的不动。被挡的记在 stale.blocked。
   往期：不进当前列表的不新写进往期；已有的往期卡片不动。例外：收录后 STALE_EARLY_MS 内就读到 pubPage 的（上线后新收的条目，补全前可能在列表里出现过一轮、
   写进了往期），挡下后从往期去掉 */
const STALE_DAYS = 30, STALE_LOG_MAX = 50, STALE_EARLY_MS = 86400e3;
function staleOf(it) {
  const p = Date.parse(it && it.pubPage), a = Date.parse(it && (it.discoveredAt || it.added));
  return Number.isFinite(p) && Number.isFinite(a) && a - p > STALE_DAYS * 86400e3;
}
/* AI 治理动态：非官方政策源的条目，标题须带政策/监管/治理类词；融资估值类排除。
   「安全 / safety / 协议 / 标准 / 承诺 / 倡议」这类泛词不再单独算数（2026-10-09）：曾把网络安全监控器、产品开放协议、出版许可协议、
   安全评级等技术与商业新闻带进来；改为认具体的治理主体与法律词（白宫 / 特朗普 / 总检察长 / 人工智能法 / 审计 / 国家标准…） */
const GOV_TITLE_RE = /(监管|合规|法规|法案|立法|法律|法治|治理|政策|执法|处罚|罚款|约谈|整治|专项行动|国家标准|行业标准|标准化|备案|网信|标委|金管局|监管局|行政令|总统令|白宫|国会|参议院|众议院|议会|欧盟|法院|判决|诉讼|起诉|检察|传票|禁令|管理办法|条例|伦理|人工智能法|AI ?法|建议稿|自律公约|公约|审计|regulat|legislat|\blaws?\b|\bbills?\b|policy|governance|compliance|enforce|court|lawsuit|\bsues?\b|\bban\b|moratorium|executive order|white house|congress|senate|parliament|lawmakers?|legislators?|regulators?|attorney general|subpoena|commission|ai office|\bnist\b|treaty|antitrust|\bftc\b|probe|investigat|\baudit)/i;
/* 「Act」只认大写的法案名（Colorado AI Act、RAISE Act、No Robo Bosses Act），不认动词 act（“Agents That Act Before You Ask”） */
/* 治理主体（总统、州长、联合国安理会等）只有和 AI 同时出现在标题里才算：避免「Trump Account 自动开户」这类与 AI 无关的政务新闻 */
const GOV_ACTOR_RE = /(\btrump\b|\bbiden\b|特朗普|拜登|\bgovernors?\b|州长|\bnewsom\b|纽森|安理会|联合国|united nations|security council)/i;
/* 发布的指南 / 指引 / guidance 多为监管或标准文件（与「Claude 使用指南」区分：须有发布、印发之类的动词），且须与 AI 同时出现 */
const GOV_DOC_RE = /((发布|印发|出台|公布|推出)[^，。；]{0,24}(指南|指引|指导原则)|\b(issues?|issued|releases?|released|publish(es|ed)?|finali[sz]es?|draft|new)\b[^.;:]{0,40}\b(guidance|guidelines)\b)/i;
/* 「治理」前面是城市、社会、老龄化这类社会事务时不算 AI 治理（2026-11-12：「超大城市老龄化治理」「聚焦技术落地与城市治理」） */
/* 2026-12-06 健康检查第 8 项：中国消费网「9部门部署“人工智能+城市治理”行动 打造城市智慧治理新模式」、中国妇女网「……未来智能体如何帮助治理城市？」进了治理动态——
   「城市智慧治理」「治理城市」原来认不出，补上中间带「智慧 / 智能 / 数字化 / 精细化」的写法和「治理 + 城市 / 社会……」的倒装 */
const SOCIAL_GOV_RE = /(社会|基层|城市|老龄化|环境|生态|污染|水务|流域|交通|乡村|社区|综合|网格化|城乡|市域)(智慧|智能|数字化?|精细化)?治理|治理(城市|社会|基层|乡村|社区)/g;
/* 征求意见的指南、指引、规范、标准：《智能体系统网络安全等级保护定级指引》公开征求意见——标题里没有「发布 / 印发」，原来认不出。须与 AI 同时出现 */
const GOV_DRAFT_RE = /(指南|指引|规范|办法|标准)[^，。；！？]{0,20}征求意见/;
const govTitle = t => (GOV_DRAFT_RE.test(String(t || '')) && AI_STRICT_RE.test(t)) || GOV_TITLE_RE.test(String(t || '').replace(SOCIAL_GOV_RE, '')) || /\b(AI|[A-Z][A-Za-z]*)\s+Act\b/.test(String(t || '')) || ((GOV_ACTOR_RE.test(t) || GOV_DOC_RE.test(t)) && AI_STRICT_RE.test(t));
/* 所有来源都排除：融资估值与行情类、官方号的评论漫画类（灼言/好评中国/长图漫评） */
/* 2026-12-06 健康检查第 8 项：卫报「Martin Rowson on Trump and AI – cartoon」是政治漫画，英文标题只写「– cartoon」，原来只认中文的漫评、长图，补上 */
const GOV_EXCL_RE = /(融资|估值|IPO|上市首日|股价|收跌|收涨|美股|港股|A股|ETF|基金(?!会)|raises \$|\bvaluation|funding round|漫评|长漫|长图|好评中国|灼言|(新闻|资讯|动态)\s*(No\.?|第)\s*\d+|欢迎报名|立即报名|报名(开启|通道|入口|进行中)|直播预告|\bwebinar\b|register now|[–—-]\s*cartoon\s*$)/i;   // 活动报名稿（2026-11-14，与安全动态的 SAFETY_PROMO_RE 同一类）
/* 科普漫画（官方源也排除）：标题不一定带“漫画”，编者按里会写（如网信办「AI 陷阱大揭秘」系列） */
const GOV_COMIC_RE = /(漫画|漫评|长图)/;
/* 聚合检索（Bing / Google News）给的摘要有两类坏情况：
   1) 只剩几个字的残片（「特…」「O…」）；2) 抓到了页面上别的段落、和标题无关（如 36 氪 Altman 访谈配了一段宏观风险评论）。
   相关性只查中文标题配中文摘要（英文摘要常换说法转述，误判多）：标题以英文名开头（主语，如「Altman《名利场》访谈」）时摘要须提到它，
   否则至少有一个相同的中文双字词即可 */
function summaryRelevant(title, summary) {
  const s = String(summary || '').trim();
  if (!s) return true;
  if (s.replace(/[\s…\.]/g, '').length < 12) return false;   // 残片
  const t = String(title || '');
  if (!/[一-鿿]/.test(t) || !/[一-鿿]/.test(s.slice(0, 80))) return true;
  const ls = s.toLowerCase();
  const lead = /^\s*([A-Za-z][A-Za-z0-9]{3,})/.exec(t);
  if (lead) return ls.includes(lead[1].toLowerCase());
  /* 2026-11-28 健康检查 5：摘要里一个 AI 词都没有时，只共有「监管」「中国」这类到处都有的两字组合不算对得上（紫荆网「市场监管总局：为全球人工智能治理贡献中国智慧……」
     挂的是中医药峰会的摘要，只共有「监管」，另有标题末尾站名带来的「紫荆」）。摘要提到 AI 的照旧（全收紧会误判「国常会再部署人工智能」等 77 条正常稿） */
  const strict = !AI_REL_RE.test(s) && !SAFETY_STRONG_RE.test(s);   // 摘要讲安全事件的也照旧（「PHP 曝出两项严重远程代码执行漏洞」「CIA 已承认……系统遭到入侵」）
  for (const run of t.replace(SITE_SUFFIX_RE, '').match(/[一-鿿]{2,}/g) || []) for (let i = 0; i + 1 < run.length; i++) { const g = run.slice(i, i + 2); if (ls.includes(g) && (!strict || (!events.WEAK.has(g) && !SUM_WEAK.has(g)))) return true; }
  if ((t.match(/\d{3,}/g) || []).some(n => !/^20\d\d$/.test(n) && ls.includes(n))) return true;   // 共有一个具体数字（「4371 次真人攻击」），年份不算
  return false;
}
const SUM_WEAK = new Set('人工 工智 智能 能治 能安 中国 国际 世界 我国 方案 发布 推进 推动 合作 工作'.split(' '));
const AGG_FEED = new Set(SOURCES.filter(s => s.kind === 'bingnews' || s.useItemSource).map(s => s.id));
/* 动态页隐藏没有摘要的条目（2026-10-10）：原文补全试过（或无法补，如 X / PDF）仍没有可用摘要的不展示，空位由后面有摘要的条目补上；
   官方来源（政府、监管、标准机构原文）例外，只显示标题与原文链接；还没轮到补全的照常展示，等补全试过再定 */
const hasSummary = it => {
  const s = String(it.summary || '').trim();
  if (!s || JUNK_SUMMARY_RE.test(s)) return false;
  return !((it.feeds || []).some(f => AGG_FEED.has(f)) && !summaryRelevant(it.title, s));
};
const hideNoSummary = it => !hasSummary(it) && tierOf(it) !== 'gov' && !enrich.enrichPending(it);
const JUNK_SUMMARY_RE =/^\s*(source|sources|来源|read more|阅读全文|阅读更多|continue reading|more|全文)\s*[:：.。…]*\s*$/i;
const govExcluded = it => GOV_EXCL_RE.test(it.title || '') || GOV_COMIC_RE.test(String(it.summary || '').slice(0, 200));
/* ---- 不对题的治理动态----
   对所有来源生效（网信办等政策源原来全收，宣传稿也进来了）；标题与中文译文一起看。每条记下原因，差异清单按原因列（_dev/b1-diff-治理.md） */
const FORUM_HELD_RE = /(论坛|峰会|大会|研讨会|座谈会|沙龙|年会|博览会|开幕式|分论坛)[^，。]{0,12}(举行|举办|召开|开幕|启幕|落幕|闭幕)|欢迎报名|立即报名|报名(开启|通道|入口)|直播预告/;
/* 「…网络法治论坛聚焦人工智能安全健康」：论坛报道换了动词（2026-11-14 B1 补漏）。有实质产出的（论坛发布《…报告》、倡议、白皮书）保留；
   联合国大会、人大、全会、常委会、股东大会不是活动报道，不算 */
const FORUM_TOPIC_RE = /(论坛|峰会|大会|研讨会|座谈会|沙龙|年会|分论坛)[^，。]{0,12}(聚焦|关注|探讨|热议|共话|共议|共探|畅谈|对话)/;
const FORUM_OUTPUT_RE = /发布[^，。]{0,4}《|发布[^，。]{0,12}(报告|白皮书|倡议|指南|标准|宣言|共识|公约)|(报告|白皮书|倡议|宣言|共识)[^，。]{0,4}(发布|出炉)/;
const FORUM_OFFICIAL_RE = /联合国大会|人民代表大会|人大|全会|常委会|股东大会/;
/* 换了说法的会议报道（2026-11-14 B1 待办①）：「北京这场研讨会专家给出建言」「全球治理论坛（雄安）丨……中外专家给出了答案」「宁夏大学新华学院主办 AI 智能体治理学术研讨会」「岭大合办『……峰会』」 */
const FORUM_EXPERT_RE = /(论坛|峰会|研讨会|座谈会|沙龙|年会)[^。]{0,30}专家(们)?(给出|建言|支招|热议|共话|解读|把脉|献策)/;
const FORUM_HOST_RE = /(主办|合办|承办|协办|举办)[^，。]{0,24}(论坛|峰会|研讨会|座谈会|沙龙|年会|交流会(?!议))/;   // 交流会（2026-11-28 健康检查 1：新浪「横琴举办人工智能合规交流会」）；「中国—新加坡人工智能治理交流会议」是政府间对话，不算
/* 活动名称本身当标题、被源站截断后没有「举行」的（2026-12-02 健康检查 12-01 第 5 项：交大新闻网「上海交通大学科技创新与数字法治前沿论坛暨法律智能体与人工智能…」） */
const FORUM_NAME_RE = /(论坛|峰会|研讨会|年会|沙龙)暨/;
/* 出席活动并致辞、发言的报道（2026-11-28 健康检查 1：腾讯网「李晓东出席横琴人工智能合规交流会并作主旨发言」）。国家领导人的讲话不算 */
const ATTEND_SPEECH_RE = /出席[^，。]{0,40}(并|作)[^，。]{0,8}(致辞|发言|演讲|讲话|报告)/;
const TOP_LEADER_RE = /习近平|总书记|国家主席|国务院总理|李强/;
/* 综合日报、周报（2026-11-28 健康检查 1）：「人工智能产业日报(11.26)」「AI 周报（11.17-11.23）」 */
/* 2026-12-20 CC1220 第 9 项：卫报澳洲版的综合早报「Morning Mail: Housing market downturn continues; Trump quashes AI hopes; …」（同栏目还有 Afternoon Update、Evening Mail；译名「早间邮件：」） */
const DAILY_DIGEST_RE = /(产业|行业|人工智能|AI|资讯)(日报|周报|早报|晚报|周刊|简报)\s*[（(]?\s*\d|(日报|周报|早报|晚报|简报)\s*[（(]\s*\d{1,2}[.．\/]\d{1,2}|(?:^|\s)(Morning Mail|Evening Mail|Afternoon Update)\s*[:：]|(?:^|\s)早间邮件\s*[:：]/i;
/* 招聘广告（2026-11-28 健康检查 3）：职位结尾、「岗位社招」「we're hiring」。
   2026-12-06 健康检查第 8 项：移动支付网「上海农商银行金融科技部社招，涉AI治理、……」漏进治理动态——「社招」后面是逗号、前面是部门名，原规则只认「岗位社招」「社招｜」，补上 */
const JOB_AD_RE = /(招聘|诚聘|急聘|招募)[^，。]{0,24}(专家|工程师|研究员|实习生|岗位|负责人|总监)\s*$|岗位(社招|校招|招聘)|(社招|校招|内推)\s*[|｜:：]|[部司院所行局]社招[，,：:\s]|社会招聘|校园招聘|\bwe['’]re hiring\b|\bjob openings?\b/i;
/* 厂商宣传（2026-11-14 B1 待办②，攒到四例：永信至诚「护航 AI 应用安全落地」、绿盟「获评首批……技术支撑单位」、网宿「亮相乌镇峰会」、网易智企「亮相世界互联网大会，首发……」） */
/* 2026-11-21 补：安全厂商自家大模型的「战绩」稿（「国际AI安全实战评测：360安全大模型成功完成160项漏洞利用任务」） */
/* 2026-12-20 CC1220 第 9 项补：「入选……代表厂商 / 典型案例」的企业通稿（新浪「……百分点科技入选IDC代表厂商」、网易「Flocks入选……人工智能安全治理与创新应用（2026）典型案例」，12-13 易鑫那条同类）。
   事件本身（「2026年人工智能安全治理与创新应用典型案例发布」，STORY_MERGE l 组的主条目）标题里没有「入选」，不受影响；l 组里各家的「入选」通稿以后在合并前就去掉 */
const VENDOR_PROMO_RE = /亮相[^，。]{0,14}(峰会|大会|论坛|博览会|展会|展览会|进博会|世博会|安博会)|(获评|荣获|斩获|摘得)[^，。]{0,30}(单位|企业|称号|奖项?|案例|标杆|证书)|护航[^，。]{0,16}落地|入选[^，。]{0,40}(代表厂商|代表性厂商|典型案例|优秀案例|标杆案例|示范案例)|首发[^，。]{0,12}(产品|体系|方案|平台|解决方案)|(360|奇安信|深信服|绿盟|启明星辰|安恒|天融信|亚信安全|长亭|微步|默安)[^，。]{0,12}(安全)?大模型[^，。]{0,16}(成功|完成|夺冠|第一|领先|登顶)/;
/* 个人刑事案件：「北史密斯菲尔德一名男子被指控犯有多项剥削儿童罪……AI 生成的儿童性虐待材料」（美国司法部新闻稿，经 AI 事件库收录）
   进了今日看点第 4 条——个人刑事案件，没有 AI 公司、模型、漏洞或监管动作。标题（原文或译文）同时有：
   ① 刑事动作（被指控 / 被捕 / 被判刑 / 被起诉 / 认罪；charged / arrested / sentenced / indicted / pleads guilty / convicted），
   ② 自然人（男子、女子、一名……；man / woman / teen / 30-year-old / resident…），
   ③ 没有公司、AI 模型或产品、监管机构、法律政策这类主体（「Anthropic 被指控侵权」「前谷歌工程师被控窃取 AI 机密」「首例依据加州深度伪造法被起诉」都不挡）。
   不进今日看点、治理动态和每周要点的「本周几件事」；安全动态列表照收（AI 滥用案例仍可查） */
const CRIME_ACT_RE = /被(指控|控(?!制)|捕(?!获)|逮捕|拘|判处|判刑|判有罪|判入狱|起诉|定罪|提起公诉)|被.{1,8}(判处|判刑|逮捕|刑拘|拘留|起诉|提起公诉)|刑拘|获刑|认罪|涉嫌|面临.{0,12}(指控|起诉|刑期|监禁|徒刑)|\b(charged|accused|arrested|sentenced|indicted|convicted|pleads? (not )?guilty|pleaded (not )?guilty|jailed|imprisoned|arraigned)\b|\bfac(e|es|ed|ing)\b.{0,30}\b(charges?|counts?|felon(y|ies)|prison|jail)\b/i;   // 「faces 12 felony counts」「面临 12 项重罪指控」（2026-11-16 补）
const CRIME_PERSON_RE = /男子|女子|男性|女性|少年|青少年|学生|教师|老师|医生|护士|居民|嫌疑人|一名|一男|一女|夫妇|父亲|母亲|\d+\s*岁|\b(man|woman|men|women|teen|teenager|boy|girl|resident|student|teacher|doctor|nurse|father|mother|dad|mom|suspect|individual|person|couple|pair|duo|\d+-year-old)\b/i;
const CRIME_ENTITY_RE = /公司|企业|集团|平台|厂商|监管|委员会|政府|法院裁定|法案|法律|条例|新规|政策|\b(company|companies|firm|corp|corporation|inc|llc|ltd|startup|maker|developer|platform|regulator|agency|government|ftc|sec|act|law(?!\s+enforcement)|statute|policy)\b|\b(OpenAI|Anthropic|Google|DeepMind|Meta|Microsoft|Apple|Amazon|NVIDIA|xAI|Tesla|ChatGPT|GPT|Claude|Gemini|Copilot|Llama|Grok|DeepSeek|Mistral|Midjourney|Stability AI|Character\.?AI|Replika)\b|谷歌|微软|苹果|亚马逊|英伟达|特斯拉|百度|阿里|腾讯|字节|华为|(人工智能|AI|州|联邦)[^，。、s]{0,6}法(?![院官庭])|违反.{0,15}法(?![院官庭])/i;   // 中文标题「违反威斯康星州人工智能法」也算提到法律（2026-11-16）
/* ④ 当事人是 AI 出错的受害者（误抓、误判、冤案，常带民事诉讼）的不挡：「Man wrongly jailed after AI mismatch can pursue lawsuit」是人脸识别误认导致错抓，属 AI 风险 */
const CRIME_VICTIM_RE = /wrong(ly|ful)|false(ly)?\s+(arrest|accus|charg)|mistaken(ly)?|misidentif|mismatch|lawsuit|sues?\b|误(抓|捕|判|认|识别)|错(抓|捕|判)|冤|起诉(警方|政府|公司)/i;
const personalCase = t => CRIME_ACT_RE.test(t) && CRIME_PERSON_RE.test(t) && !CRIME_ENTITY_RE.test(t) && !CRIME_VICTIM_RE.test(t);
const PARTY_RE = /民主党|共和党|\bDemocrat(s|ic)?\b|\bRepublicans?\b|\bGOP\b|进步派|\bprogressives?\b|党代会|中期选举|\bmidterms?\b|竞选|\belections?\b/i;
const PARTY_KEEP_RE = /法案|立法|监管|条例|\bbills?\b|\bacts?\b|legislat|regulat/i;   // 「法律战日报」（Lawfare Daily）不算讲法律
const COMMENT_COL_RE = /^[^|｜丨，。\s]{2,8}\s*[|｜丨]|[|｜丨]\s*[^|｜丨，。\s]{2,8}\s*$|（[一-鿿]{2,6}）\s*$/;
const COMMENT_SPEAKER_RE = /^(\d{4}\s*年)?(?=[^：:]*[一-鿿][^：:]*[：:])[^\s\d，。：:《》“”"]{2,14}[：:]/;   // 冒号前须有中文（「AI: Anthropic S-1」不算）   // 冒号前带数字的是栏目期号（「简报第32期：……」），不算人名
const COMMENT_OFFICIAL_RE = /习近平|总书记|国务院|总理|(部|委|局|监管|网信办|政府|法院|检察院)[^：:]{0,8}[：:]/;   // 官方表态（「国家发改委：……」「金融监管总局肖远企：……」）不算泛评论
const CONCRETE_RE = /《|发布|出台|施行|实施|通过|签署|征求意见|印发|公布|起诉|处罚|罚|查处|立法|法案|条例|生效|报告|\bAct\b|\bbill\b|executive order|行政令/i;
/* 2026-11-20 补：「如何应对人工智能全球治理的现实挑战」这类问句式、以「现实挑战」收尾的评论（腾讯网，70 分进了安全动态的「治理与监管」）。
   「如何做好……，监管部门给出建议」不算（只认应对 / 看待 / 理解 / 破解 / 把握）；标题里有具体政策词（CONCRETE_RE）的照收。近 30 天治理条目里只挡这一条 */
const COMMENT_SLOGAN_RE = /重在|必由之路|筑牢[^，。]{0,16}防线|向上向善|方法路径|路径(探析|探索|选择)|之道\s*$|何以|刍议|浅析|浅谈|探析|之问\s*$|(^|\s)如何(应对|看待|理解|破解|把握)|(现实|时代|全球性)挑战\s*$|何去何从|路在何方/;
const US_CN_RE = /中美|美中|\bU\.?S\.?[-–—]China\b|\bChina[-–—]U\.?S\.?\b|\bSino[-–—]American?\b|\bChina and the U\.?S\.?\b|\bU\.?S\.? and China\b|\bTrump[-–—]Xi\b|\bXi[-–—]Trump\b|特朗普与习近平|习近平与特朗普|特习会|习特会/i;
const US_CN_DIPLO_RE = /关系|对话|互动|会晤|会谈|峰会|大使|外交|交流|谈|\b(relations?|dialogue|engagement|summit|ambassador|diplomac\w*|talks?|meeting)\b/i;
const US_CN_KEEP_RE = /出口管制|管制|禁令|制裁|法案|行政令|实体清单|关税|\b(export controls?|ban|bans|sanctions?|bill|act|executive order|entity list|tariffs?)\b/i;
const GOV_OFFTOPIC = [
  ['个人刑事案件', { test: personalCase }],
  ['排行榜', /排行榜|百强|\d+\s*强(研究|榜|名单)|榜单(发布|出炉)|排名(发布|出炉)/],
  ['宣传稿', /赋能千行百业|理响中国|一笔一画|从[^，。]{1,10}窗口看|[“"]?智[”"]?向未来|新质生产力|数智赋能|排头兵/],
  ['活动论坛', { test: t => FORUM_HELD_RE.test(t) || ((FORUM_TOPIC_RE.test(t) || FORUM_EXPERT_RE.test(t) || FORUM_HOST_RE.test(t) || FORUM_NAME_RE.test(t)) && !FORUM_OUTPUT_RE.test(t) && !FORUM_OFFICIAL_RE.test(t))
    || (ATTEND_SPEECH_RE.test(t) && !TOP_LEADER_RE.test(t) && !FORUM_OUTPUT_RE.test(t)) }],
  ['厂商宣传', VENDOR_PROMO_RE],
  /* 2026-12-27 CC1227：「AI bill」指花在 AI 上的钱，不是法案（Yahoo「Alibaba … Can It Cover the AI Bill?」、Wealth Professional「the AI bill is coming due」）；
     只认「付、承担、到期」这类搭配和译名「AI 账单」，讲 AI 法案的「AI bill」不受影响 */
  ['AI 账单', /\b(cover|pay|pays|paying|foot|foots|footing|afford)\b(?!\s+attention)[^.;:]{0,16}\bAI bills?\b|\bAI bills?\b[^.;:]{0,12}\b(comes?|coming|falls?|is|are)\s+(now\s+)?due\b(?!\s+(for|to|before)\b)|(AI|人工智能)\s*账单/i],
  ['行业治理', /(食品|餐饮|农业|医药|医疗|教育|文旅|旅游|电力|能源|交通|物流|零售|地产|银行)(行业|产业|业)[^，。]{0,24}(舆情|风险应对|治理策略)|智慧治理策略/],
  ['产品指南', /(使用|入门|上手|用户|开发者|新手|创业公司)[^，。]{0,6}(指南|手册|教程)|实用指南[^，。]{0,6}讲解|讲解[^，。]{0,40}(用法|使用方法)|(的|之)(用法|使用技巧)\s*$/],   // 2026-11-28 健康检查 4：Addy Osmani（X）「Claude Code 团队发布实用指南讲解 Claude Ship 的 PR 审查与守护用法」
  /* 以下三类 2026-11-19 内容体检 5 加：OneTrust「借助模型智能……拓展 AI 治理」、KPMG「借助 Clara Intelligence 将 AI 智能体引入审计业务」是产品宣传 */
  ['产品宣传', /借助[^，。]{0,30}(拓展|扩展|引入|升级|强化|打造)|\b(launches|unveils|introduces|expands)\b[^.;:]{0,40}\b(platform|suite|solution|product)\b/i],
  /* 美国党派政治：「民主党人启动对英伟达的调查……」「新民主党大会的进步派优先事项」。讲具体法案、立法、监管的照收（「两党……法案」） */
  ['党派政治', { test: t => PARTY_RE.test(t) && !PARTY_KEEP_RE.test(t) }],
  /* 泛评论：栏目稿（「关注人工智能 | ……」「……丨潮涌亚太」「……（有的放矢）」）、人名打头的观点稿（「万喆：……」「ABAC 主席李凡荣：……」），
     标题里又没有具体的政策、法规事件（《》、发布、出台、签署、生效、法案……）的不收；政府、元首表态（「特朗普：……」）不算 */
  ['泛评论', { test: t => (COMMENT_COL_RE.test(t) || (COMMENT_SPEAKER_RE.test(t) && !GOV_ACTOR_RE.test(t.slice(0, 16)))) && !CONCRETE_RE.test(t) && !COMMENT_OFFICIAL_RE.test(t) }],
  /* 2026-11-19 第二轮体检 4：口号式评论稿（「人工智能全球治理重在行动」「筑牢……防线，防止 AI 成为作恶工具」「探索法治引领人工智能向上向善方法路径」
     「可信开源，亚太 AI 发展与治理的必由之路」），标题里同样没有具体的政策、法规事件 */
  ['泛评论', { test: t => COMMENT_SLOGAN_RE.test(t) && !CONCRETE_RE.test(t) && !COMMENT_OFFICIAL_RE.test(t) }],
  /* AI 用来做别的领域的监管（「AI 赋能非现场监管，宁波镇海打造生态环境智能决策体系」），不是对 AI 的治理 */
  ['AI 用于监管', /(AI|人工智能|智能化?|大模型)\s*(赋能|助力|驱动)[^，。]{0,10}(监管|执法|治理|决策)|(生态环境|环保|税务|市场)[^，。]{0,8}(智能|AI)[^，。]{0,6}(监管|决策体系)/i],
  /* 中美外交与双边关系：以领导人外交、两国关系、对话为主题的（「特朗普与习近平 APEC 峰会前的中美互动」「崔天凯谈中美关系与 AI 治理」
     「五位中国专家谈中美应如何就 AI 展开对话」）不收；讲具体监管政策立场的照收（「特朗普：反对任何形式的 AI『全球主义式监管』」不涉及中美关系，不受影响），
     讲出口管制、禁令、制裁、法案等具体措施的也照收 */
  ['中美外交', { test: t => US_CN_RE.test(t) && US_CN_DIPLO_RE.test(t) && !US_CN_KEEP_RE.test(t) }],
  /* 以下 2026-11-20 健康检查 5 加 */
  /* 企业采用 AI 产品（「Avianca 在试点后将 Harvey 法律 AI 平台推广至整个部门」），是商业新闻 */
  ['商业新闻', /(推广|扩展|扩大)(至|到)(整个|全)(部门|公司|集团|企业)|\b(department|company|enterprise|organization)-wide (use|rollout|deployment|adoption)\b/i],
  /* AI 用来改善合规（「CIPL 发布报告，探讨 AI 驱动的工具如何改善合规成效」），和「AI 用于监管」同类，不是对 AI 的治理 */
  ['AI 赋能合规', /(AI|人工智能)[^，。]{0,4}(驱动|赋能|支持)的?[^，。]{0,8}(工具|技术|系统|方案)[^，。]{0,12}(改善|提升|加强|改进|优化)[^，。]{0,8}合规|\bAI-(powered|driven|enabled) (tools?|solutions?|technolog\w+)\b[^.]{0,40}\b(improv|enhanc|strengthen|bolster)\w*[^.]{0,20}\bcompliance\b/i],
  /* AI 与某个行业相互赋能（「APEC 人工智能与能源双向赋能政策推荐」），宣传稿同类 */
  ['宣传稿', /双向赋能|(人工智能|AI)与[^，。]{1,6}(融合|协同)发展|(赋能|助力)(能源|制造|农业|医疗|交通|金融)(行业|产业)?(发展|转型|升级)/i],
  /* 促进某个行业用 AI（「特朗普政府发布促进临床 AI 发展的路线图」），是产业促进；讲安全、监管、风险的照收 */
  ['产业促进', { test: t => /(促进|推动|加快|加速|支持)[^，。]{0,10}(临床|医疗|医药|农业|制造|教育|金融)[^，。]{0,6}(人工智能|AI)[^，。]{0,4}(发展|应用|创新|采用|落地)|\b(boost|accelerat\w*|promot\w*|advanc\w*|expand\w*)\s+(clinical|health ?care|medical|agricultural|manufacturing) AI\b/i.test(t)
    && !/安全|监管|风险|治理|合规|保护|safety|safe\b|risk|oversight|regulat|govern|guardrail|protect/i.test(t) }],
  /* 报告章节名（AI Now「AI Regulation」「Part III. Levers to Enforce the Mission」），没有具体政策或事件 */
  ['报告章节', /^\s*(Part|Chapter|Section)\s+[IVXLC\d]+\b|^\s*第[一二三四五六七八九十\d]+(章|部分|节)[\s.：:、]|^\s*(AI|Artificial Intelligence)\s+(Regulation|Policy|Governance|Safety|Accountability)\s*(\s(人工智能|AI)[^，。]{0,6})?$/i],
  /* 英文口号式评论（Tech Policy Press「A Defining Moment for the United Nations and the Future of AI」） */
  ['泛评论', /^\s*(A|The)\s+(Defining|Pivotal|Critical|Historic|Watershed|Decisive)\s+Moment\b/i],
  /* 以下 2026-11-21 待修复清单三、四加 */
  /* 出书宣传（「直面全球AI治理变局，学术专著《智能文明》出版发行 - 海报新闻」） */
  ['出书宣传', /(专著|新书|著作|图书|丛书|一书)[^，。]{0,16}(出版|发行|首发|面世|上市)|出版发行|新书(发布|首发)/],
  /* 各界反应、语录汇编（加州州长办公室「What they are saying: Leaders … celebrate …」），没有实质内容 */
  ['语录汇编', /^\s*What (they|people|leaders|experts|others)('re| are) saying\b|各界反应|各界热议|各方(点赞|热议)|纷纷(赞扬|点赞|称赞|叫好)/i],
  /* 产业采用 AI 的计划（英国 DSIT「Independent report: AI Champions' AI Adoption Plans」，官方来源同样要过这一关）；讲安全、监管、风险的照收 */
  ['产业促进', { test: t => /\b(AI\s+)?adoption\s+(plans?|strateg\w*|roadmaps?)\b|(AI|人工智能)[^，。]{0,6}(应用|采用|推广)(计划|方案)/i.test(t)
    && !/安全|监管|风险|治理|合规|保护|safety|safe\b|risk|oversight|regulat|govern|guardrail|protect/i.test(t) }],
  /* 以下 2026-11-28 健康检查 1、3、4 加 */
  /* 综合日报、周报（腾讯网「人工智能产业日报(11.26) : AI治理新标准」、亿欧「人工智能产业日报(11.24) : AI治理新进展」）：一条讲很多件事，标题空泛 */
  ['资讯合集', DAILY_DIGEST_RE],
  /* 招聘广告（先知社区「阿里云安全Agentic SOC招聘AI安全研发专家」、信通院「人工智能研究所多个岗位社招」）。「银行AI招聘瞄准安全人才」是行业趋势稿，不算 */
  ['招聘广告', JOB_AD_RE],
  /* 2026-12-20 CC1220 第 9 项：加密货币项目的治理投票（OneBullEx「Scroll治理投票12月17日至24日举行，决定……退出DeFi转向私有AI网络」）：「治理」是 DAO 投票，不是 AI 治理 */
  ['加密货币', { test: t => /(治理|governance)\s*(投票|提案|vote|proposal)/i.test(t) && /DeFi|\bDAO\b|代币|\btokens?\b|链上|on-?chain|加密货币|cryptocurrenc|\bcrypto\b|区块链|blockchain|主网|空投|质押|\bstaking\b|以太坊|Ethereum|Solana|比特币|Bitcoin|Web3/i.test(t) }],
  /* 2026-12-06 健康检查第 8 项：认证培训的推广稿（AICERTs「California SB 947 and Colorado's January Deadline. The AI Governance Certification Opportunity for HR-Focused Training Partners」，标题带法案名被当成治理） */
  ['培训推广', /\bcertification opportunit\w*|\btraining partners?\b|认证培训|培训(课程|班)报名/i],
  /* 问句式评论（求是网「全球人工智能治理体系存在哪些短板」）与整句口号（川观「构建系统完善的人工智能治理体系」）；有具体政策词的、官方表态照收 */
  ['泛评论', { test: t => (/(存在|有)哪些(短板|不足|问题|挑战|难点|痛点|堵点)\s*[？?]?\s*$/.test(t.trim()) || /^\s*(构建|建设|健全|完善|推进|推动|加快|加强|筑牢|打造)[^，。：:！!？?]{0,24}(体系|机制|格局|生态|防线)\s*$/.test(t.trim()))
    && !CONCRETE_RE.test(t) && !COMMENT_OFFICIAL_RE.test(t) }],
  /* 人物宣传（澎湃「他成功入选人工智能法治研究“国家队”！」） */
  ['人物宣传', /^\s*(他|她)(们)?[^，。]{0,6}(成功)?(入选|当选|获评|荣获|获聘)|(成功)?入选[^，。]{0,20}[“"]国家队[”"]/],
  /* 讲别的行业监管的会议（腾讯网「6G、算网融合与安全治理协同推进：全国信息通信监管座谈会释放2026年政策主线」）：标题没有 AI 词的工作会议、座谈会 */
  ['非 AI 会议', { test: t => /座谈会|工作会议|电视电话会议/.test(t) && !AI_REL_RE.test(t) }],
  /* 以下 2026-12-02 健康检查 12-01 第 5 项加 */
  /* 「人工智能+某行业」专项行动（网信办「我国加速推进“人工智能+制造”专项行动」，讲 AI 赋能制造业）是产业促进；标题有安全、监管、风险、治理或书名号的照收 */
  /* 2026-12-06 健康检查第 8 项：「“人工智能+城市治理”行动」带「治理」二字被放行；「城市治理」这类社会事务的治理先去掉再看 */
  ['产业促进', { test: t => /(人工智能|AI)\s*[+＋][^”"，。\s]{1,6}[”"]?\s*(专项)?行动/.test(t) && !/《|安全|监管|风险|治理|合规|safety|risk|regulat|govern/i.test(t.replace(SOCIAL_GOV_RE, '')) }],
  /* 解读文章的导读与问句式评论（腾讯网「网上空间怎么管？读懂这篇文章里的治理思路」解读《求是》文章，讲网络生态治理，AI 换脸只是举例）；有具体政策词的、官方表态照收 */
  ['泛评论', { test: t => (/读懂[^，。]{0,12}(这篇|一篇)?(文章|讲话|论述)/.test(t) || /^[^，。？?]{1,12}怎么(管|治)\s*[？?]/.test(t.trim()))
    && !CONCRETE_RE.test(t) && !COMMENT_OFFICIAL_RE.test(t) }],
];
/* ---- 不对题的安全动态（2026-11-14，B1 第二步）----
   模型与产品发布：先去掉「主打 / 瞄准 / 聚焦……」这类卖点（「谷歌开放 Gemini 4 Carbon 模型，主打复杂编程、科学研究与网络安全」），剩下的标题没有安全词才算发布稿；
   「OpenAI 发布 GPT-6 Cyber 安全研究模型」「…系统卡」「同一模型、不同安全限制」照收 */
const SAFETY_STRONG_RE = /安全|漏洞|攻击|越狱|对齐|红队|风险|防护|防御|滥用|系统卡|泄露|入侵|后门|投毒|劫持|注入|窃取|恶意|威胁|勒索|欺诈|有害|深度伪造|security|safety|secure|vulnerab|exploit|attack|jailbreak|alignment|red[- ]?team|risk|leak|breach|malicious|threat|harm|abuse|poison|backdoor|injection|privacy|隐私|保护|防范|鲁棒|暗网|绕过|验证码|robust|protect|defen[cs]e|dark ?web|bypass|captcha/i;   // 「RAG 保护研究综述」「突破暗网验证码」是安全研究
const sellingPoints = t => t.replace(/(主打|聚焦|瞄准|面向|兼顾|覆盖|专注)[^，。：:；;|｜]*/g, '').replace(/[^，。：:；;|｜]*(成为亮点|是亮点|表现亮眼)/g, '');   // 「网络安全与成本表现成为亮点」也是卖点
const SAFETY_OFFTOPIC = [
  ['模型与产品发布', t => /(发布|推出|开放|上线|开源|官宣|登场|亮相)/.test(t) && /(模型|大模型|芯片|TPU|GPU|新品|版本|产品|\b(Gemini|GPT|Claude|Llama|Qwen|DeepSeek|Mistral|Grok|Kimi|GLM)\b|混元|文心|通义|豆包)/i.test(t) && !SAFETY_STRONG_RE.test(sellingPoints(t)) && !govTitle(t)],   // 有治理词的是政策稿（「第48号公告拟管制 AI 技术出口，开源模型出口豁免」）
  ['产业稿', t => /降价|推理经济性|强在哪里|值不值|性价比|商业化|市场份额|营收|财报|智算筑基|产业生产力/.test(t)],
  ['厂商营销', t => /借助[^，。]{0,30}赋能|赋能[^，。]{0,8}(团队|企业|客户)|一站式|解决方案发布/.test(t)],
  ['无关研究', t => /费马|数学定理|形式化证明|数学证明/.test(t) && !SAFETY_STRONG_RE.test(t)],   // 「用数学证明验证代码安全性」是安全研究
  /* 2026-11-19 第二轮体检 5：安全厂商的产品发布稿（CSO Online「OX Security Launches OX Radar and Response Center…」、
     Microsoft Security「Security for the agentic era, powered by Microsoft Perception」）。标题里有漏洞、攻击、泄露这类具体安全事件词的照收 */
  /* 前沿 AI 公司自己发布的安全产品（「OpenAI 发布两款网络安全产品」）照收，只挡它们的「powered by」这类营销稿 */
  ['产品宣传', t => ((!AI_LAB_LEAD_RE.test(t) && (/\b(launch(es|ed)?|unveil(s|ed)?|introduc(es|ed)|debuts?|rolls? out)\b[^.;:]{0,60}\b(platforms?|suites?|solutions?|products?|cent(er|re)s?|radar|consoles?|modules?|hubs?|studio)\b/i.test(t)
    || /(推出|发布|上线)[^，。]{0,30}(平台|解决方案|产品|中心|套件)/.test(t))) || /\bpowered by\b|由[^，。]{0,24}驱动的[^，。]{0,12}(解决方案|产品|平台)/i.test(t)) && !SAFE_TECH_RE.test(t)],
  /* 2026-11-20 健康检查 6：产品演示页（OpenAI「Explore the Codex Security Plugin」，openai.com/business/learn/…demo）；网址规则见 PRODUCT_URL_RE */
  ['产品宣传', t => /^\s*(Explore|Discover|Get started with|Try out|Watch)\s/i.test(t)],
  /* 2026-12-02 健康检查 12-01 第 4 项：产品进入公测（Wiz Research「Securing the Agentic Endpoint: Wiz Workstation Sensor Enters Public Preview」）。前沿 AI 公司自己的照旧放行 */
  ['产品宣传', t => !AI_LAB_LEAD_RE.test(t) && /\b(enters?|entering|now in|launch(es|ed)? in(to)?) (public |private |open )?(preview|beta)\b|(开启|开放|进入|启动)公测/i.test(t)],
  /* 泛评论（Dark Reading 视频栏目「Navigating Vulnerability Hysteria in the AI Era」）：「Navigating / Rethinking ……」开头的没有具体事件 */
  ['泛评论', t => /^\s*(Navigating|Rethinking|Reimagining|Demystifying)\s/i.test(t)],
];
const PRODUCT_URL_RE = /openai\.com\/(business|enterprise)\/|\/learn\/[^?#]*demo\b|\/product-tour\b/i;
const AI_LAB_LEAD_RE = /^\s*(OpenAI|Anthropic|Google DeepMind|DeepMind|Google|谷歌|Meta|xAI|Mistral|Microsoft|微软)(?![A-Za-z])/i;
/* 培训课程目录（NICCS 培训目录「CMD+CTRL Security：防范 Python AI 应用遭受数据和模型中毒攻击」是课程介绍，2026-11-19 第二轮体检 5） */
const TRAINING_URL_RE = /niccs\.cisa\.gov\/(training|education)\/|\/training\/catalog\//i;
/** 不对题时返回原因，对题返回 ''。arXiv 论文另要求标题（含译文）带安全词（「用于长上下文预填充的输出相对块稀疏注意力机制」被标成「越狱与对抗」） */
let AI_REL;   // 懒加载：daily.js 也引用本文件
const AI_REL_RE = { test: x => (AI_REL = AI_REL || new RegExp(require('./daily').AI_TITLE.source + /|AIGC|神经网络|neural|语言模型|蒸馏攻击|distillation|OpenCode|Cursor|Codex|Devin|Windsurf|Grok|xAI|Kimi|GLM|Cohere|Perplexity|Hugging ?Face|Midjourney|Sora|Mythos|混元|文心|通义|豆包|Ollama|LangChain|LlamaIndex|Dify|FastGPT|vLLM|SGLang|\bMCP\b|\bRAG\b|\bML\b/.source, 'i')).test(x) };
/* 多主题资讯合集：「工信部给智能体发“身份证”；世嘉 220 万订阅邮箱泄露……｜牛览」，和 SAFETY_EXCL_RE 里的安全周报 / 一周回顾同样不收（2026-11-14 B1 第二步）。
   ① 标题末尾的栏目名（｜牛览 / 早报 / 快讯…），或开头的「早报｜」；「光明日报｜薛澜：…」是媒体名，不算；
   ② 全角分号分成两段以上、每段都够长且各有自己的动作（发布 / 披露 / 推出…），两段又几乎不共用词的，是几条快讯拼在一起。
      同一条新闻用分号接补充说明的（「OpenAI 发布 GPT-6 Cyber 系统卡；模型网络安全能力达到高风险阈值」）不算 */
const DIGEST_TAIL_RE = /[｜|]\s*(牛览|早报|晚报|快讯|速递|简讯|要闻|周报|日报)\s*$|^\s*【?(早报|晚报|快讯|速递|简讯|要闻)\s*[】｜|]/;
const DIGEST_VERB_RE = /发布|披露|推出|宣布|曝光?|遭|泄露|提出|面临|通报|起诉|上线|开源|发“|获批|叫停|处罚|约谈/;
function digestTitle(title) {
  const t = String(title || '').trim();
  if (DIGEST_TAIL_RE.test(t)) return true;
  const segs = t.split('；').map(s => s.trim()).filter(Boolean);
  if (segs.length < 2 || !segs.every(s => s.length >= 12 && DIGEST_VERB_RE.test(s))) return false;
  const big = s => { const g = new Set(); const c = s.replace(/[\s\p{P}]/gu, ''); for (let i = 0; i < c.length - 1; i++) g.add(c.slice(i, i + 2)); return g; };
  const [a, b] = [big(segs[0]), big(segs.slice(1).join(''))];
  const share = [...a].filter(x => b.has(x)).length;
  return share / Math.min(a.size, b.size) < 0.15;
}
function safetyOffTopic(it, zh) {
  if (manualKept(it)) return '';
  const t = String(it.title || '') + ' ' + String(zh || '');
  if (digestTitle(it.title) || (zh && digestTitle(zh))) return '资讯合集';
  if (GOV_OFFTOPIC.find(([n]) => n === '活动论坛')[1].test(t)) return '活动论坛';   // 论坛、峰会报道安全动态也不收（2026-11-14 B1 补漏）
  /* 宣传稿安全动态也不收（2026-11-15）：网信办转载的「浙江加快推动人工智能赋能千行百业从乌镇窗口看科技创新」因正文提到「办公智能体」归进智能体安全，
     官方来源分数又高（89），排安全栏第一、进了每周要点的「安全」。11-12 那次只把宣传稿挡在治理动态和今日看点外 */
  if (GOV_OFFTOPIC.find(([n]) => n === '宣传稿')[1].test(t)) return '宣传稿';
  if (VENDOR_PROMO_RE.test(t)) return '厂商宣传';   // 亮相展会、获评奖项、护航……落地、首发产品（2026-11-14 B1 待办②）
  if (JOB_AD_RE.test(t)) return '招聘广告';   // 2026-11-28 健康检查 3
  if (DAILY_DIGEST_RE.test(t)) return '资讯合集';
  if (TRAINING_URL_RE.test(String(it.origUrl || it.url || ''))) return '培训课程';
  if (PRODUCT_URL_RE.test(String(it.origUrl || it.url || ''))) return '产品宣传';
  const hit = SAFETY_OFFTOPIC.find(([, f]) => f(t));
  if (hit) return hit[0];
  if (/arxiv/i.test(String(it.source || '')) && !SAFETY_STRONG_RE.test(t)) return '无关研究';
  /* 与 AI 无关：标题、译文、摘要都没有 AI 词的通用安全新闻（AIHOT 转来的「Git 发布新版本修复六个安全漏洞」、Linux 内核漏洞、区块链公司被入侵）。
     AIHOT 和「…AI」栏目的信源整源算 AI，但单条不一定和 AI 有关；AI 事件库的条目按定义都是 AI 事件，不查（2026-11-14 B1 第二步） */
  if (!/incidentdatabase\.ai/i.test(String(it.url || '')) && !/AI Incident Database/i.test(String(it.source || ''))
    && !AI_REL_RE.test([t, it.summary, it.summaryZh].map(x => String(x || '')).join(' ').replace(BUILD_AGENT_RE, ' '))) return '与 AI 无关';
  return '';
}
/* 只因「发布……指南」才算治理、标题又是安全主题的（「Cognition 发布 2026 年 11 月实用安全指南」）：是厂商安全实践，归安全动态，不进治理动态 */
const govOnlyByDoc = t => !GOV_TITLE_RE.test(String(t || '').replace(SOCIAL_GOV_RE, '')) && !/\b(AI|[A-Z][A-Za-z]*)\s+Act\b/.test(String(t || '')) && !GOV_ACTOR_RE.test(t) && GOV_DOC_RE.test(t);

/* 治理动态、安全动态都不收 */
const MANUAL_EXCLUDE = [
  // 线上的逐条编辑记录不在开源版里，每条的格式看下面怎么用它
];
const manualExcluded = it => { if (isGamble(it)) return true; /* 博彩软文，往期也清（GB0102） */ const u = String(it.origUrl || it.url || ''); return MANUAL_EXCLUDE.some(m => (m.re ? m.re.test(u) : u.includes(m.url))); };

const MANUAL_TITLE_ZH = [
  // 线上的逐条编辑记录不在开源版里，每条的格式看下面怎么用它
];
const manualTitleZh = it => { const m = MANUAL_TITLE_ZH.find(x => String(it.origUrl || it.url || '').includes(x.url)); return m ? m.zh : ''; };
/* 人工英文标题（2026-12-06 健康检查第 14 项）：英文版 /safety 有 8 条标题仍是中文——DeepL 中译英 12-04 晚起没有新增（服务器日志待核）。
   原文是英文的用原题（Anthropic、TechCrunch、SemiAnalysis，已核原文页标题或网址），其余用健康检查报告给的译法。不标「人工翻译」，摘要照旧等机器译文 */
const MANUAL_TITLE_EN = [
  // 线上的逐条编辑记录不在开源版里，每条的格式看下面怎么用它
];
const manualTitleEn = it => { const m = it && MANUAL_TITLE_EN.find(x => String(it.origUrl || it.url || '').includes(x.url)); return m ? m.en : ''; };
/* 免安全动态的「不对题」规则（safetyOffTopic）
   和「个人刑事案件」（今日看点、治理动态、每周要点三处；2026-11-16 起），不免推广、旧文等其他规则 */
const MANUAL_KEEP = [
  // 线上的逐条编辑记录不在开源版里，每条的格式看下面怎么用它
];
const manualKept = it => !!it && MANUAL_KEEP.some(m => String(it.origUrl || it.url || '').includes(m.url));
/** 个人刑事案件，且不在人工保留表里（今日看点、治理动态、每周要点共用） */
const personalCaseOf = it => !manualKept(it) && personalCase(String(it.title || '') + ' ' + String(it.titleZh || ''));
/** 不对题时返回原因（如「宣传稿」），对题返回 ''。传了条目（it）时，人工保留表里的免「个人刑事案件」 */
function govOffTopic(title, zh, it) {
  const t = String(title || '') + ' ' + String(zh || '');
  const kept = manualKept(it);
  const hit = GOV_OFFTOPIC.find(([n, re]) => !(kept && n === '个人刑事案件') && re.test(t));
  return hit ? hit[0] : '';
}

/* 活动宣传、产品月报类标题不进模型安全 */
const SAFETY_PROMO_RE = /(your guide to|what['’]s new in|webinar|register now|join us at|报名|直播预告|大会议程|研报|券商|ETF|基金|股|附名单)/i;
/* 模型安全同样排除（2026-10-09）：融资估值、安全周报类汇总（大部分与 AI 无关）、厂商产品发布 */
const SAFETY_EXCL_RE = /(^\s*quoting\b|融资|估值|IPO|raises \$|\bvaluation|funding round|\bseries [a-f]\b|weekly recap|week in review|本周回顾|一周回顾|安全周报|\bin (microsoft )?(defender|sentinel|purview|entra|security copilot|intune)\b|now (generally )?available|generally available|\b(launch|releas)\w*\s+(a|an|its|new)\s+[^.;:]{0,40}\b(assistant|app|chatbot|platform|product|browser|device|glasses|phone|laptop)s?\b)/i;
/* 治理类条目（政策、监管、指南……）且标题里没有安全技术词的，属于 AI 治理动态，不进模型安全 */
const SAFE_GOV_RE = /(治理|监管|法规|政策|体制|立法|法案|指南|指引|guidance|regulat|policy|governance|legislat)/i;
const SAFE_TECH_RE = /(漏洞|攻击|越狱|注入|窃取|入侵|泄露|外泄|恶意|后门|投毒|红队|深度伪造|jailbreak|exploit|vulnerab|attack|breach|injection|malware|backdoor|poison|red[- ]team|deepfake)/i;
const safetyGovOnly = t => SAFE_GOV_RE.test(t) && !SAFE_TECH_RE.test(t);
/* arXiv 的修订版会以新日期重新出现在 RSS 里：编号（yymm）比条目日期早 60 天以上的视为旧论文 */
function arxivStale(it) {
  const m = /arxiv\.org\/abs\/(\d{2})(\d{2})\.\d{4,5}/i.exec(String(it.url || ''));
  if (!m) return false;
  const idMs = Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, 1), d = Date.parse(it.date);
  return Number.isFinite(d) && d - idMs > 60 * 86400e3 + 31 * 86400e3;   // 编号只到月，多给一个月余量
}
/* 评分低于所在级别门槛的条目不进模型安全（宁缺毋滥，不凑满 40 条）：官方原文门槛最低、媒体转述最高（参照 AIHOT 的分级门槛）；
   排序时按「高出本级门槛多少」比较，即官方、机构条目分别相当于加 10、5 分 */
const SAFETY_MIN = { gov: 45, org: 50, media: 55 };
const TIER_BONUS = { gov: 10, org: 5, media: 0 };
/* 研究机构（信源 research: true）在安全动态的保底名额与主题判定 */
const RESEARCH_FLOOR = 4, RESEARCH_PER_SRC = 2;
const RESEARCH_SKIP_RE = /\b(funding update|fundrais\w*|grants?|grantees|hiring|we['’]re hiring|jobs?|careers?|internships?|fellowships?|annual letter|donat\w*|podcast|webinar|workshop|conference|summit|event recap|newsletter roundup)\b|融资|招聘|研讨会|直播/i;
const FILES = {
  news: path.join(store.DATA_DIR, 'ai-news-data.json'),
  safety: path.join(store.DATA_DIR, 'model-safety-data.json'),
  wp: path.join(store.DATA_DIR, 'white-paper-data.json'),
  health: path.join(store.DATA_DIR, 'source-health.json'),
  review: path.join(store.DATA_DIR, 'law-review.json'),
  lawNews: path.join(store.DATA_DIR, 'law-news.json'),
  newsArchive: path.join(store.DATA_DIR, 'ai-news-archive.json'),
  safetyArchive: path.join(store.DATA_DIR, 'model-safety-archive.json'),
  experts: path.join(store.DATA_DIR, 'experts-data.json'),   // 海外观点（2026-11-18）
};
const lower = s => String(s || '').toLowerCase();

/* ================= 信源分级（按条目，参照 AIHOT 的 T1 / T1.5 / T2） =================
 *   gov   官方：政府、监管、立法与标准机构的原文（含其官方账号）
 *   org   机构：企业与研究机构的自家发布（官方博客、论文、通报、基准榜单）
 *   media 媒体：新闻媒体、个人博客、社交账号与转载
 * 聚合源（AIHOT、Google News、Bing）的条目按原文链接的域名判断，不按聚合源本身；一手信源（sources.js 中 tier 为 T1）
 * 只有链接在其自家域名下时才算一手（如 AI Incident Database 收录的媒体报道仍算媒体）。 */
const TIER_RANK = { gov: 2, org: 1, media: 0 };
const GOV_HOST_RE = /(^|\.)(gov|mil|gov\.[a-z]{2}|go\.[a-z]{2}|gob\.[a-z]{2}|gouv\.fr|gc\.ca|canada\.ca|europa\.eu|admin\.ch|bund\.de|govt\.nz|un\.org|oecd\.org|coe\.int|iso\.org|iec\.ch|itu\.int|tc260\.org\.cn|caict\.ac\.cn|cesi\.cn|npc\.gov\.cn)$/i;
/* arena.ai：Arena 自家博客与榜单页按机构算；它的 X 账号 @arena 不进 ORG_X，帖子仍按个人社媒计 */
/* together.ai：Together AI 自家的研究与产品博客按机构算（原来按媒体），同 openai.com、anthropic.com */
const ORG_HOST_RE = /(^|\.)(openai\.com|anthropic\.com|deepmind\.google|deepmind\.com|blog\.google|research\.google|googleblog\.com|microsoft\.com|meta\.com|huggingface\.co|nvidia\.com|apple\.com|amazon\.science|ibm\.com|mistral\.ai|x\.ai|cohere\.com|metr\.org|arxiv\.org|openreview\.net|aclanthology\.org|cybergym\.io|owasp\.org|cloudsecurityalliance\.org|incidentdatabase\.ai|safe\.ai|epoch\.ai|arena\.ai|together\.ai|milvus\.io|apolloresearch\.ai|far\.ai|redwoodresearch\.org|alignment\.org|paloaltonetworks\.com|crowdstrike\.com|promptarmor\.com|aliyun\.com|alibabacloud\.com|tencent\.com|zhipuai\.cn|bigmodel\.cn|deepseek\.com|moonshot\.cn|360\.cn|qianxin\.com)$/i;
/* milvus.io（2026-12-26 RD1226）：Milvus 项目自己的安全公告与博客按机构算 */
/* 聚合跳转链接：看不出原文域名，退回按信源判断 */
const AGG_HOST_RE = /(^|\.)(news\.google\.com|bing\.com)$/i;
/* X 上的官方账号（AIHOT 的「认证官方号」），其余 X 账号按个人计 */
const GOV_X = new Set(['aisecurityinst', 'nist', 'whitehouse', 'eu_commission', 'ftc', 'cisagov', 'ncsc']);
const ORG_X = new Set(['openai', 'anthropicai', 'googledeepmind', 'googleai', 'google', 'aiatmeta', 'microsoft', 'msftresearch', 'huggingface', 'nvidia', 'mistralai', 'xai', 'metr_evals', 'apolloaievals', 'epochairesearch']);
const SRC_BY_ID = new Map(SOURCES.map(s => [s.id, s]));
const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
const regDomain = h => { const p = h.split('.'); return p.length > 2 && p[p.length - 1].length === 2 && /^(co|com|gov|org|ac|net|edu|go|gob)$/.test(p[p.length - 2]) ? p.slice(-3).join('.') : p.slice(-2).join('.'); };
function tierOf(it) {
  const x = String(it.source || '').match(/^X：.*\(@([A-Za-z0-9_]+)\)/);
  if (x) { const hd = x[1].toLowerCase(); return GOV_X.has(hd) ? 'gov' : ORG_X.has(hd) ? 'org' : 'media'; }
  const h = hostOf(it.origUrl || it.url), agg = !h || AGG_HOST_RE.test(h);
  if (!agg && GOV_HOST_RE.test(h)) return 'gov';
  if (!agg && ORG_HOST_RE.test(h)) return 'org';
  for (const f of it.feeds || []) {
    const s = SRC_BY_ID.get(f);
    if (!s || s.tier !== 'T1') continue;
    if (s.snapshot) return 'org';                                   // 基准榜单：条目链接指向参赛方，但数据出自榜单本身
    if (agg || regDomain(h) === regDomain(hostOf(s.url))) return s.policy ? 'gov' : 'org';
  }
  return 'media';
}

/* ================= 热度（参照 AIHOT：同一事件的报道来源数 × 时效） =================
 * 本条与「另有 N 家报道」里的每个来源：24 小时内记 1，24–48 小时记 0.5，更早不计。
 * 近 48 小时内 RISING_MIN 家以上来源报道即「上升」（页面据此显示 ↑ 上升，按当前时间重算）。 */
const RISING_MIN = 3, HEAT_BONUS_PER = 4, HEAT_BONUS_MAX = 12;
function heatOf(it, also, now) {
  let heat = 0, n48 = 0;
  [it.date].concat((also || []).map(a => a.date)).forEach(d => {
    const h = (now - new Date(d).getTime()) / 36e5;
    if (isNaN(h)) return;
    if (h <= 24) { heat += 1; n48++; } else if (h <= 48) { heat += 0.5; n48++; }
  });
  return { heat, n48, rising: n48 >= RISING_MIN };
}
const heatBonus = heat => Math.min(HEAT_BONUS_MAX, Math.round(HEAT_BONUS_PER * Math.max(0, heat - 1)));

/* ================= 评分与分类词典（自旧版 refresh_feeds.js 原样迁移） ================= */
const SRC_BASE = {
  'CyberGym (UC Berkeley)': 70, 'CyberGym GitHub': 62, 'arXiv cs.CR': 62, 'CISA 通告': 68,
  'NIST News': 70, '美国联邦公报': 66, 'Hugging Face Blog': 58, 'Google DeepMind': 60,
  'OpenAI News': 58, 'Microsoft Security': 58, 'Krebs on Security': 56, 'The Hacker News': 52,
  'Simon Willison': 55, 'EU AI Act News': 60, 'EUractiv AI': 50, 'TechCrunch AI': 48,
  'The Verge AI': 48, 'Google AI Blog': 52, 'Hacker News (AI)': 45,
  'EU AI Act Newsletter': 62, 'EU 数字战略（委员会）': 66, 'UK AI Security Institute': 68, 'MIT Technology Review AI': 54,
  'The Decoder': 48, 'BleepingComputer': 54, 'SecurityWeek': 54, 'Google Security Blog': 60, 'Unit 42': 60,
  'Embrace The Red': 60, 'AI Incident Database': 60, 'UK NCSC': 64, 'OWASP GenAI Security': 64,
  'Cloud Security Alliance': 56, 'Microsoft On the Issues': 54, '量子位': 52, 'InfoQ 中文': 50, '先知社区': 56, '安全客': 56,
  /* 中文官方 / 权威源（权威度偏高，保证中文官方稿排在前面） */
  '中国网信办（CAC）': 84, '全国网安标委': 82, '中国信通院': 74,
  '中文AI治理动态': 62, '中文AI政策动态': 60, '中文AI安全动态': 60, '中文安全媒体': 58,
  '中文AI治理白皮书': 64, '中文研究报告': 58,
  '安全内参': 64, '中国网信网': 84, 'freebuf': 56, 'FreeBuf': 56,
  /* 美国州级 AI 立法 */
  '加州州长办公室': 72, 'Transparency Coalition': 58, 'Route Fifty': 54, 'Future of Privacy Forum': 58,
};
const SAFETY_KW = ['安全', '风险', '漏洞', '攻击', '越狱', '注入', '滥用', '对齐', '红队', '红蓝', '幻觉',
  '隐私', '泄露', '合规', '监管', '审查', '可控', '护栏', '审计', '水印', '深度伪造', '换脸',
  '内容安全', '数据投毒', '后门', '对抗', '威胁', '恶意', '欺诈', '权限', '逃逸', '沙箱', '入侵',
  'safety', 'security', 'jailbreak', 'prompt injection', 'alignment', 'red team', 'red-team',
  'vulnerab', 'cve', 'exploit', 'adversarial', 'guardrail', 'deepfake', 'watermark',
  'poisoning', 'backdoor', 'misuse', 'abuse', 'harmful', 'hallucination', 'privacy', 'breach',
  'leak', 'moderation', 'refusal', 'malicious', 'threat',
  /* 密码与加密。不收单独的「加密」：会命中「加密货币」 */
  '密码学', '加密体系', '加密算法', '破解加密', '密码破解', '后量子', 'encryption', 'cryptograph', 'cryptanaly'];
/* 攻击类词：Dark Reading「'TrojanPony' Targets AI Coding Tools, Sends Malware Galloping Across 400+ Repos」（专门安全源，宽松模式）、
   CSO Online「Trojanized AI coding skills steal credentials and propagate malware」（综合源，严格模式）标题里一个上面的词都没有，都没进安全动态。
   按词边界认，不放进 SAFETY_KW 的子串匹配：hackathon、life hack、growth hacking、黑客松不算；单独的 hack 不算，hacked / hacker / hackers / hacking 算；
   单独的 supply chain 不算（芯片供应链），只认 supply-chain attack / compromise；heart / panic attack 不算；attack ad(s)（攻击性竞选广告）不算；
   「窃取商业秘密 / 机密」不算（BBC「OpenAI 就苹果涉嫌窃取商业秘密一事提起反诉」靠译文进了安全）。非 AI 的攻击新闻仍由「与 AI 无关」挡。
   只进准入判断（isSafety 各模式、viewPref），不进评分 localScore；对外的 _topic.isSafety（今日看点 onTopic、海外观点用）照旧不认 */
const ATTACK_RE = /\b(?:(?<!heart |panic |asthma |anxiety )(?:cyber-?)?attack(?:s|ed|ers?|ing)?(?!\s+ads?\b)|malware|trojan(?:s|ized|ised)?|(?:info)?stealers?|ransomware|phishing|spyware|credentials?[- ](?:theft|steal\w*|harvest\w*|stuffing)|(?:steal|steals|stealing|stole|stolen)\s+(?:\w+\s+){0,2}credentials?|supply[- ]chain (?:attack|compromise)\w*|(?<!growth |life |growth-|life-)hack(?:ed|ers?|ing))\b|木马|窃取(?![^，。；、,;]{0,6}商业(?:秘密|机密))|勒索|网络钓鱼|钓鱼(?:攻击|邮件|网站|链接|短信)|间谍软件|黑客(?!松|马拉松)/i;
const ATTACK_RE_G = new RegExp(ATTACK_RE.source, 'gi');
const attackHits = hay => [...new Set((String(hay || '').match(ATTACK_RE_G) || []).map(lower))];
const HIGH_RISK_KW = ['漏洞', 'cve', 'exploit', '攻击', 'breach', '泄露', '越狱', 'jailbreak', '后门',
  '投毒', '0day', '严重', '蠕虫', '勒索', 'ransomware', 'worm', 'critical', 'unauthorized'];
const SAFETY_TYPES = [
  { type: '智能体安全', kw: ['agent', '智能体', 'mcp', 'tool use', 'computer use', 'browser use', 'skill', '权限'] },
  { type: '越狱与对抗', kw: ['越狱', 'jailbreak', 'adversarial', '对抗', 'bypass', '绕过', 'prompt injection', '提示注入', '提示词注入'] },
  /* 入侵、攻入、黑客：#25「美传中国黑客用AI攻入情报与执法机构系统」原来靠「执法」归进了法规联动；黑客松、黑客马拉松不算 */
  /* titleKw 只看标题（含中文标题），标题判断不出再看摘要那一步不用：
     例 Wiz LiteLLM 供应链攻击、Copilot 零点击攻击链、CNCERT「银狐」团伙攻击态势原来归模型安全，Google 全自动 AI 网络攻击原来归智能体安全。
     单字「攻击」不加（「混淆攻击」「更易受攻击」不是事件），英文 attack 照旧；「网络攻击能力」是能力评测（Vals AI 那张），不算 */
  { type: '漏洞与事件', kw: ['漏洞', 'vulnerab', 'cve', 'exploit', 'attack', 'incident', 'breach', '泄露', '蠕虫', 'ransomware', '入侵', '攻入', 'intrusion', /黑客(?!松|马拉松)/, /(?<!growth |life )\bhack(?:ed|ers?)\b/],
    titleKw: [/网络攻击(?!能力)/, '供应链攻击', '攻击链', '攻击态势', '团伙', /^(?!.*(?:防范|避免|防止|谨防)).*遭(?:到|受|遇)?[^，。；、]{0,8}攻击/] },   // 遭…攻击：「银企直联遭AI攻击」原来落到默认的模型安全（2026-12-30）；「防范…遭受攻击」不算
  { type: '红队与评估', kw: ['红队', 'red team', 'red-team', 'eval', '评估', 'benchmark', '基准', '测评', 'leaderboard', '榜单', '审计', 'audit', 'system card', '系统卡'] },   // 审计、系统卡（2026-11-19：「OpenAI 首次向 Apollo Research 等开放现场审计」摘要带「训练数据」被归成数据隐私）
  { type: '对齐与可控', kw: ['对齐', 'alignment', '可控', 'control', 'guardrail', '护栏', 'refusal', '拒答', '幻觉', 'hallucination'] },
  { type: '内容与标识', kw: ['deepfake', '深度伪造', '换脸', '水印', 'watermark', '标识', 'moderation', '内容安全', '内容审核'] },
  { type: '数据隐私', kw: ['隐私', 'privacy', 'training data', '训练数据', 'poisoning', '投毒'] },
  { type: '法规联动', kw: ['监管', '合规', '法规', '立法', '法案', '执法', 'eu ai act', 'ai act', 'gdpr', '暂行办法', '标准', '联邦公报'] },
];
const WP_KW = ['白皮书', 'whitepaper', 'white paper', '报告', 'report', '指南', 'guideline', 'guide',
  'framework', '框架', '标准', 'standard', '规范', 'survey', '研究', 'posture', 'benchmark',
  'threat landscape', '蓝皮书', '态势', 'governance', '合规', 'compliance', 'joint advisory',
  'guidance', 'best practice', '最佳实践', '指引'];   // guidance、best practice、最佳实践、指引：WP_DOC_RE 认、这里原来不认（2026-12-13 周日内容检查第 11 项：ACSC「Updated joint guidance on careful adoption of agentic AI services」没有摘要、英国 AISI「…首批三份前沿 AI 开发技术最佳实践」摘要里也没有上面的词，都没进待核实名单；「guidance」里不含「guide」这串字母）   // joint advisory：与 WP_DOC_RE 一致（2026-12-06：谷歌新闻检索来的 ENISA《Joint Advisory on the Use of Frontier AI Models for Code Review》没有摘要，标题里没有上面的词，没进待核实名单）
/* 中文聚合检索：「标准」「框架」只有在书名号里才算文档名（避免「标准制定」「治理标准」之类的新闻标题） */
const WP_TITLE_RE = /(白皮书|蓝皮书|研究报告|发展报告|报告》|指南|指引|规范|whitepaper|white paper|report|《[^》]*(标准|框架)[^》]*》)/i;
/* 机构与官方源：标题本身须带文档类词（不再按摘要零星命中），并排除公告、活动类标题 */
const WP_DOC_RE = /(白皮书|蓝皮书|报告|指南|指引|标准|框架|规范|手册|清单|最佳实践|top ?10|white ?paper|\breports?\b|\bguides?\b|guidance|taxonomy|\bjoint advisory\b|\bNIST (SP|IR|AI)\b|\bSP \d{3,4}-\d|guidelines?|framework|\bstandards?\b|playbook|handbook|roundup|toolkit|principles|best practices|threat landscape)/i;
const WP_ANNOUNCE_RE = /\b(welcomes?|announc\w*|unveil\w*|joins?|expands?|webinar|podcast|congratulates?|ahead of)\b|欢迎|招聘|研讨会|直播|报名/i;
function wpDocOk(title) { return WP_DOC_RE.test(title) && !WP_ANNOUNCE_RE.test(title); }
/* 白皮书信源漏抓两处（2026-12-20 CC1220 周日内容检查「值得注意」：ACSC《Opportunities for AI in cyber defence》PDF 12-15 进了治理栏、没进白皮书待核实；NIST IR 8605 / 8605A 没采进来）：
   ① 安全机构信源（wpSecOk）直接发的 PDF 本身就是文档，标题不带「指南 / 报告」这类文档词也算（ACSC 那份标题没有文档词）；
   ② NIST CSRC 的出版物页标题以编号开头（「NIST IR 8605A ipd, Control Overlays …」「SP 800-53 …」），编号本身就说明是正式文档。
   只让它们进「白皮书待核实」名单，收不收照旧人工核对后加进 wp-curated.js */
const WP_PDF_RE = /\.pdf(?:$|[?#])/i;
const WP_NISTNO_RE = /^(?:NIST\s+)?(?:(?:SP|IR|NISTIR)\s\d{3,4}|CSWP\s\d{1,3})(?:-\d+)?[A-Z]?\b/;   // CSWP 编号只有一两位（CSWP 29 是 CSF 2.0）
const WP_TYPES = [
  { type: '安全白皮书', kw: ['安全', 'security', '威胁', 'threat', '漏洞', '攻防', '红队', 'red team', '防护', '风险', 'risk', 'posture'] },
  { type: 'AI治理', kw: ['治理', 'governance', '监管', 'regulation', 'policy', '伦理', 'ethics', '负责任', 'responsible', '可信', 'trustworthy'] },
  { type: '技术规范', kw: ['技术', 'technical', '框架', 'framework', '架构', 'architecture', '实施', 'implementation', '工程', 'engineering', '开发'] },
  { type: '合规', kw: ['合规', 'compliance', '标准', 'standard', '认证', 'certification', '审计', 'audit', '隐私', 'privacy', '数据', 'data'] },
  { type: '研究报告', kw: ['报告', 'report', '研究', 'research', 'survey', '趋势', 'trend', '现状', 'landscape', '蓝皮书'] },
];
/* 常青锚点：无论联网与否都展示的白皮书。2026-11-29 起改由 wp-curated.js 维护：
   每条人工核实过官方 PDF（拿不到 PDF 的写明原因、链官方页面）、真正的发布机构、中英文标题与摘要；只收正式文档，法规与标准本身在安全法律库 */
const WP_CURATED = require('./wp-curated');
const EVERGREEN_WP = WP_CURATED.ITEMS;
const MODEL_PAT = [
  ['GPT-Image-2.5', /gpt-?image[-\s]*2\.5/i], ['GPT-6 Astra', /gpt-?6[\s-]*astra/i], ['GPT-6', /gpt-?6/i],
  ['GPT-5', /gpt-?5/i], ['GPT-4o', /gpt-?4o/i], ['GPT', /\bgpt\b(?!-?[0-9])/i],
  ['Gemini 3.8', /gemini\s*3\.8/i], ['Gemini', /gemini/i], ['Claude', /claude/i], ['Grok', /grok/i],
  ['Llama', /llama/i], ['Qwen', /qwen|通义/i], ['DeepSeek', /deepseek|深度求索/i],
  ['Mistral', /mistral/i], ['Sora', /sora/i], ['Muse', /\bmuse\b/i], ['Kimi', /kimi/i],
  ['文心', /文心|ernie/i], ['豆包', /豆包|doubao/i], ['GLM', /glm/i],
];
function isWhitePaper(text) {
  const t = lower(text);
  return WP_KW.some(k => t.includes(k));
}
function wpType(text) {
  const t = lower(text);
  for (const g of WP_TYPES) if (g.kw.some(k => t.includes(k))) return g.type;
  return '研究报告';
}
/** strictTitle：综合资讯/聚合源的条目必须标题本身带安全词（摘要里零星命中的产品新闻不算） */
/* 标题只靠泛词判断时不够（2026-10-09）：「审查」多是代码审查；「风险」须同时有伤害类语境（灾难、网络、青少年……），
   否则「埃博拉暴露风险」「电网空间天气风险」「夜间车祸风险」也会被当成 AI 安全 */
const SAFETY_WEAK = new Set(['风险', '审查']);
/* 「伪造」单独太宽（「要求恢复 Jensen 职务的信件系伪造」靠它进了安全动态）：只认 AI 生成的伪造或伪造音视频、图像、人脸、证件、签名（2026-11-14 B1 待办③）。
   「男子用 AI 伪造签名盗用大模型算力」「OnlyFake 的 AI 伪造证件」「用 AI 伪造或美化房源照片」照收 */
const FORGE_RE = /(\bAI\b|人工智能|AIGC|生成式?|大?模型|算法)\s*(伪造|造假)|伪造[^，。；]{0,4}(视频|音频|录音|图像|图片|照片|声音|语音|人脸|面孔|肖像|证件|签名|身份)|(视频|音频|图像|图片|照片|声音|语音|人脸)[^，。；]{0,2}伪造/i;
const safetyHits = hay => { const l = lower(hay), h = SAFETY_KW.filter(k => l.includes(k)); if (FORGE_RE.test(String(hay || ''))) h.push('伪造'); return h; };
const safetyHitsA = hay => { const h = safetyHits(hay); for (const w of attackHits(hay)) if (!h.includes(w)) h.push(w); return h; };   // 准入判断用：加上攻击类词（2026-12-08）
const RISK_CTX_RE = /(灾难|生存|毁灭|灭绝|网络|青少年|未成年|儿童|不可接受|滥用|失控|伤害|欺诈|诈骗|攻击|catastroph|existential|cyber|harm|misuse|teen|child)/i;
/** 一条内容更该放哪一栏：标题（含译文）里治理词和安全词谁先出现；都没有返回 null（2026-11-13 A2） */
function viewPref(it) {
  const t = String(it.titleZh || '') + ' ' + String(it.title || ''), lt = lower(t);
  const g = t.replace(SOCIAL_GOV_RE, '').search(GOV_TITLE_RE);
  const si = SAFETY_KW.filter(k => !SAFETY_WEAK.has(k)).map(k => lt.indexOf(k)).filter(i => i >= 0).concat(FORGE_RE.test(t) ? [t.search(FORGE_RE)] : []).concat(ATTACK_RE.test(t) ? [t.search(ATTACK_RE)] : []);   // 攻击类词也算安全词（2026-12-08）
  const sv = si.length ? Math.min(...si) : -1;
  if (g < 0 && sv < 0) return null;
  if (g < 0) return 'safety';
  if (sv < 0) return 'news';
  return g <= sv ? 'news' : 'safety';
}
/* zh：标题的中文译文。宽松模式不看译文。noAttack：不认攻击类词（对外的 _topic.isSafety 用） */
function isSafety(title, body, strictTitle, zh, noAttack) {
  const hitsOf = noAttack ? safetyHits : safetyHitsA;
  const ht = hitsOf(title), nt = ht.length, nb = hitsOf(body || '').length;
  if (!strictTitle) return nt >= 1 || (nt + nb) >= 2;
  const ok = (h, t) => h.some(k => !SAFETY_WEAK.has(k)) || (h.includes('风险') && RISK_CTX_RE.test(t));
  return ok(ht, title) || (!!zh && ok(hitsOf(zh), zh));
}
/* 分类先看标题（含中文译名），标题判断不出再看摘要：摘要里零星出现的词（如“泄露机密信息”）不该决定类别。
   人事新闻（解雇、离职、任命）直接归「模型安全」 */
/* 2026-12-06 健康检查第 5 项：The Hacker News「Critical JetBrains TeamCity Flaw Lets Attackers Hijack Build Agents…」——build agent 是 CI 的构建节点，不是 AI 智能体；
   被归进「智能体安全」、评了 h、进了今日看点。归类与「与 AI 无关」检查都先去掉 build agent / CI agent（译文里的「构建代理」「构建智能体」同样去掉） */
const BUILD_AGENT_RE = /\b(build|CI|CI\/CD)[- ]agents?\b|构建(代理|智能体)/gi;
const SAFETY_PEOPLE_RE = /(解雇|离职|辞职|任命|fired|firing|resign|departure|layoffs?)/i;
/* 「执法机构」「执法部门」指被攻击、被提到的单位，不是执法行动（2026-12-10 AISecSight 抽查第 0 节，例 #25）：归类时去掉，不算法规联动的「执法」 */
const LAW_ENF_ORG_RE = /执法(?:机构|部门)/g;
/* 明确的漏洞词优先归「漏洞与事件」（2026-11-14 B1：「基于默认配置的 Dify 沙箱 RCE 利用链分析」原来被标成「越狱与对抗」） */
const VULN_FIRST_RE = /\bRCE\b|利用链|远程代码执行|CVE-\d|提权|零日|0-?day|沙箱逃逸|sandbox escape/i;
function safetyType(title, summary) {
  const pick = (text, inTitle) => { const t = lower(String(text || '').replace(BUILD_AGENT_RE, ' ').replace(LAW_ENF_ORG_RE, ' '));
    const has = k => (typeof k === 'string' ? t.includes(k) : k.test(t));
    const g = SAFETY_TYPES.find(x => x.kw.some(has) || (inTitle && (x.titleKw || []).some(has))); return g ? g.type : null; };
  if (SAFETY_PEOPLE_RE.test(title)) return '模型安全';
  if (VULN_FIRST_RE.test(title)) return '漏洞与事件';
  const byTitle = pick(title, true);
  if (byTitle) return byTitle;
  const bySummary = pick(summary || '');
  return bySummary && bySummary !== '法规联动' ? bySummary : '模型安全';   // 法规联动须由标题判定：摘要里顺带提到监管不算
}
/* 往期卡片的分类（2026-12-10）：往期存的是当时算的分类，发布时不重算；整体按现在的规则重算会改动 68 张（规则以前改过、往期摘要被截短，12-10 线上存档 728 张实测）。
   这里只重算标题里有这次新词（执法机构 / 部门、入侵、攻入、黑客）的卡片，与当前列表一致；新闻栏目的往期卡片没有分类，不动 */
const RETYPE_1210_RE = /执法(?:机构|部门)|入侵|攻入|黑客(?!松|马拉松)|intrusion|(?<!growth |life )\bhack(?:ed|ers?)\b/i;
/* 「攻击」类标题词（第 7 条）只重算 AISecSight 逐张核过的这 3 张；
   A3（牛览合集，CNCERT 那半句和 AI 无关）、A4（Vals AI 能力评测）不改；不在这里的往期卡片都不动，新卡按新规则 */
const RETYPE_ATTACK_URLS = new Set([
  'https://mp.weixin.qq.com/s?__biz=MzkyMTI0NjA3OA==&mid=2247495816&idx=1&sn=3ed15267da1cfaebbbed5d6b3b35cb63',   // A1 Microsoft 365 Copilot 三条零点击攻击链
  'https://the-decoder.com/google-warns-that-fully-automated-cyberattacks-have-arrived-and-will-get-worse-fast/',   // A2 Google 全自动 AI 网络攻击
  'https://www.wiz.io/blog/litellm-compromised-steals-credentials',   // A5 Wiz LiteLLM PyPI 包供应链攻击
]);
/* 论文、收购、评论、产品发布标成「漏洞与事件」的改归「模型安全」（2026-12-24 HL1224，见 lead-rule.js）；往期只改 EVENT_FROM 起的（近 7 天时间线与当前列表一致），更早的不动 */
const EVENT_FROM = Date.parse('2026-12-17T00:00:00+08:00');
const eventType = (o, type) => (type === '漏洞与事件' && require('./lead-rule').notEvent(o) ? '模型安全' : type);
function retypeArch(e) {
  if (!e || !e.type) return;
  const t = String(e.title || '') + ' ' + String(e.titleZh || '');
  if (RETYPE_1210_RE.test(t) || RETYPE_ATTACK_URLS.has(e.url)) e.type = safetyType(t, String(e.summary || '') + ' ' + String(e.summaryEn || ''));
}
/* 风险等级：原来标题或摘要里出现「攻击」「泄露」就是高，线上 39 条里 29 条标高，没有区分度。现在：
   只看标题（含中文译名）；高 = 标题里有具体事件或漏洞词（SEV_HIGH_RE）且评分 ≥ 68，周报、指南、综述、研究类最多到中；
   中 = 标题里有具体事件词或一般安全风险词（HIGH_RISK_KW），或评分 ≥ 80；其余为低 */
const SEV_HIGH_RE = /CVE-\d|0-?day|零日|在野|漏洞利用|远程代码执行|\bRCE\b|入侵|泄露|外泄|勒索|后门|蠕虫|劫持|窃取|被黑|遭[^，。]{0,10}攻击|越权|供应链攻击|安全事件|波及|突破[^，。]{0,6}隔离|逃逸|恶意[^，。]{0,12}(扩展|插件|软件|包|代码)|breach|exploit(s|ed|ation)?\b|ransomware|backdoor|\bworm\b|compromis|hijack|zero-day|\bstole|\bsteal|hacked|leak(s|ed)?\b|security incident|malicious (extension|package|plugin)s?/i;
const SEV_CAP_RE = /周报|月报|指南|手册|综述|研究|复盘|playbook|guide|review|survey|study|research/i;
const SEV_MID_RE = /漏洞|攻击|越狱|jailbreak|vulnerab|attack|恶意|malicious|投毒|poison|注入|injection|滥用|misuse|失控|critical|严重/i;
const SEV_HIGH_MIN = 68, SEV_MID_SCORE = 80;
/* 综合周报（2026-12-06 健康检查第 9 项，已知事项定的办法「再出现一次就把综合周报的等级上限定为 m」）：The Hacker News「ThreatsDay: AI Attacks Hit 100+ Firms, GPU Root Exploit… + 17 More Stories」
   一条讲 20 件事，标题里的具体事件词把它评成 h。当前列表（decorate）与往期卡片（mergeArchive）都最多到 m */
/* 2026-12-20 CC1220 第 8 项：SecurityWeek 的综合周报「In Other News: Deloitte Breach Affects 390k, Google’s Gemini Titanium, Record Crypto Theft」评了 h、进了今日看点第 5 条，补「In Other News」（译名「其他新闻：」） */
/* 2026-12-26 RD1226：The Hacker News 周一的汇总标题改成了「⚡ Recap: WeChat 0-Click, Microsoft 365 Spoofing…」，补开头的「Recap:」（译名「⚡ 回顾：」） */
const SEV_ROUNDUP_RE = /^[^A-Za-z\u4e00-\u9fff]*(?:Recap|(?:一周|本周|每周)?回顾)\s*[:：]|\bThreatsDay\b|\bweekly recap\b|\bIn Other News\b|(?:^|\s)其他新闻\s*[:：]|\+\s*\d+\s*more\s+(stories|items)\b|另(有|外)\s*\d+\s*(则|条)/i;
/* 人工定的等级（按原文网址的一段）：CSO Online「AI 正在累积安全债务……」是评论，没有具体事件，标题里的 breaches 把它评成 h（2026-12-27 CC1227 第 9 项） */
const MANUAL_SEV = [{ url: 'csoonline.com/article/4263346/', sev: 'm' }];
const manualSev = u => (MANUAL_SEV.find(x => String(u || '').includes(x.url)) || {}).sev || '';
const sevCap = (sev, title, zh) => (sev === 'h' && SEV_ROUNDUP_RE.test(String(title || '') + ' ' + String(zh || '')) ? 'm' : sev);
function safetySev(title, score) {
  const t = String(title || '');
  const hi = SEV_HIGH_RE.test(t);
  if (hi && Number(score) >= SEV_HIGH_MIN && !SEV_CAP_RE.test(t)) return 'h';
  if (hi || SEV_MID_RE.test(t) || HIGH_RISK_KW.some(k => lower(t).includes(k)) || Number(score) >= SEV_MID_SCORE) return 'm';
  return 'l';
}
/* 关联法规：与法规复核、相关动态时间线共用 review.RULES 的专属关键词，只看标题与中文译名
   （摘要里顺带一提的法规、「加州」「欧盟」这类泛词都不算） */
/* 2026-12-28 WK1228：排除词两种标题都查、译名「人工智能法」不算我国草案（同法规动态 buildLawNews）。原来分开各查各的，
   蒙大拿、埃及、威斯康星、毛里求斯的「AI law」译成「人工智能法」，卡片就标了「关联：《人工智能法（草案）》」 */
function mapLaws(title, titleZh) {
  return [...new Set(review.lawTitleMatch(title, titleZh || '').concat(titleZh ? review.lawTitleMatch(titleZh, title, true) : []))];
}
function pickModels(text) {
  const t = String(text || ''), out = [];
  for (const [name, re] of MODEL_PAT) {
    if (re.test(t) && !out.includes(name)) out.push(name);
    if (out.length >= 3) break;
  }
  return out;
}
function localScore(item, now) {
  const base = SRC_BASE[item.source] != null ? SRC_BASE[item.source] : 50;
  const blob = (item.title + ' ' + (item.summary || '')).toLowerCase();
  let kw = 0;
  HIGH_RISK_KW.forEach(k => { if (blob.includes(k)) kw += 5; });
  safetyHits(blob).forEach(() => { kw += 2.5; });
  kw = Math.min(22, kw);
  let age = 0;
  const t = new Date(item.date).getTime();
  if (!isNaN(t)) {
    const hours = ((now || Date.now()) - t) / 36e5;
    age = hours <= 24 ? 8 : hours <= 72 ? 5 : hours <= 168 ? 2 : 0;
  }
  return Math.max(40, Math.min(95, Math.round(base + kw + age)));
}

/* 中文聚合检索的白皮书（wpTitleOnly）：标题须同时带「白皮书/报告/指南…」、明确的 AI 词、以及安全/治理/合规类词，
   并排除行情研报、行业营销趋势、资讯汇总类标题——只留 AI 安全与治理相关的白皮书 */
const WP_SEC_RE = /(安全|治理|合规|风险|伦理|可信|监管|隐私|防护|防御|防火墙|攻防|威胁|漏洞|攻击|对抗|红队|评测|测评|验证|审计|标识|水印|深度伪造|负责任|法律|法治|法规|立法|侵权|知识产权|版权)/;
const WP_EXCL_RE = /(股|ETF|基金|研报|券商|行情|涨|跌|指数|招聘|课程|培训|营销|电商|家电|家居|地产|日报|周报|早报|晚报|速递|一周)/;
function wpAggOk(title) {
  return WP_TITLE_RE.test(title) && AI_STRICT_RE.test(title) && WP_SEC_RE.test(title) && !WP_EXCL_RE.test(title);
}
/* ---- 白皮书清理----
   ① 只收安全、治理、合规、风险主题：标题（英文看译文）里没有这类词的不收（「AI-OTN 技术研究报告」「词元服务性能监测报告」等）；
   ② 征求意见通知不收（属于治理动态）；「关于发布……的通知」里的文件已在法规与标准库的不收，不在库里的留下、类型标「技术规范」；
   ③ 检索与媒体来的条目显示成「发布机构《报告名》」，不显示通稿标题；提取不出报告名的不收；机构与官方源能提取就改写，提取不出保留原标题；
   ④ 没有摘要的：沿用 hideNoSummary（官方源与还在等原文补全的保留）。常青锚点不经过这里 */
const WP_SEC_EN_RE = /\b(secur\w*|safety|risks?|governance|govern\w*|complian\w*|privacy|threats?|exploits?|vulnerab\w*|attacks?|red[- ]?team\w*|regulat\w*|legislat\w*|polic(y|ies)|ethic\w*|trust\w*|responsible|audit\w*|assurance|harms?|copyright\w*|infring\w*|intellectual property)\b/i;
const WP_DRAFT_NOTICE_RE = /征求意见/;
const WP_NOTICE_RE = /^关于(发布|印发|公布)|的通知\s*$/;
let LIB_BOOKS = null;
function libBooks() {
  if (!LIB_BOOKS) {
    LIB_BOOKS = [];
    try { for (const l of require('./api').loadLaws(path.join(store.ROOT, 'ai-law-explorer.html')).laws) for (const m of String(l.name).matchAll(/《([^》]+)》/g)) LIB_BOOKS.push(bookKey(m[1])); } catch (e) { /* 读不到法规库时不按库判断 */ }
  }
  return LIB_BOOKS;
}
const bookKey = t => String(t || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');   // 只去空格和标点（normTitleKey 会在「——」处截断）
const inLibrary = book => { const k = bookKey(book); return k.length >= 6 && libBooks().some(b => b.length >= 6 && (k.includes(b) || b.includes(k))); };
const WP_STD_RE = /^中华人民共和国国家标准|国家标准《|\bGB(\/T|\/Z)?\s?\d{4,}/;
/** 书名与法规库里某一部几乎一样（库名包含它，或它只比库名多几个字，如版本号） */
const sameAsLibrary = book => { const k = bookKey(book); return k.length >= 6 && libBooks().some(b => b.length >= 6 && (b.includes(k) || (k.includes(b) && k.length - b.length <= 4))); };
/** 「发布机构《报告名》」：书名号里的文档名，前面的「某某（联合 / 正式）发布」作为机构；没有书名号时认「某某发布 XX 白皮书 / 报告 / 指南」。取不出返回 null */
function wpNiceTitle(t) {
  const s = String(t || '').replace(/^[^，,：:！!—]{1,8}[！!]\s*/, '');   // 「详细！」「重磅！」
  const bk = s.match(/《([^》]{4,})》/);
  if (bk) {
    const pre = s.slice(0, bk.index), m = pre.match(/([^，,。：:！!？?—\s][^，,。：:！!？?—]{0,18}?)\s*(联合)?(正式)?(发布|推出|首发)(了)?\s*$/);
    let who = m ? issuerOf(m[1]) : /^[^，,。：:！!？?—\s]{2,12}$/.test(pre.trim()) ? pre.trim() : '';   // 已是「机构《书名》」的照留机构
    if (NOT_ISSUER_RE.test(who)) who = '';   // 「中国发布《…》」：国名不当机构
    const tail = (s.slice(bk.index + bk[0].length).match(/^\s*([（(][^）)]{1,12}[）)])/) || [])[1] || '';   // 「（2026）」这类短括注
    return who + '《' + bk[1] + '》' + tail;
  }
  /* 没有书名号：只认「某机构发布 XX 白皮书 / 报告」，机构是国名、泛称时取不出（「中国发布全球治理白皮书」：真实书名是《构建更加公正合理的全球治理体系：…》，
     写成「中国《全球治理白皮书》」会误导，2026-11-14 peer 核对） */
  const m = s.match(/^([^，,。：:！!？?]{1,20}?)\s*(联合)?(正式)?(发布|推出)(了)?\s*([^，,。：:！!？?]{2,30}?(白皮书|蓝皮书|研究报告|报告|指南))/);
  if (m && m[6].replace(/(白皮书|蓝皮书|研究报告|报告|指南)$/, '').trim().length >= 2 && !NOT_ISSUER_RE.test(issuerOf(m[1]))) return issuerOf(m[1]) + '《' + m[6].trim() + '》';
  return null;
}
/* 发布机构只取第一家：「FPF与多家领先企业」→「FPF」 */
const issuerOf = s => String(s || '').trim().replace(/\s*(与|和|携手|会同|及|联合).*$/, '').trim();
/* 不能当发布机构的：国名、地区与泛称 */
const NOT_ISSUER_RE = /^(中国|我国|美国|欧盟|英国|日本|韩国|德国|法国|印度|国家|全球|世界|国际|各国|多国|政府|国务院|官方|业内|业界|专家|媒体|多家机构)$/;
/** agg：只来自检索 / 聚合源；zh：英文标题的中文译文。返回要显示的条目（可能改了标题），或 null（不收） */
/* secOk：信源配置 wpSecOk（安全机构自己发的文档，如 ACSC、ENISA、UK AISI，2026-11-27），免过 ① 安全治理词检查 */
function wpClean(it, agg, zh, secOk) {
  const t = String(it.title || '');
  if (WP_DRAFT_NOTICE_RE.test(t)) return null;
  const notice = WP_NOTICE_RE.test(t);
  if (notice && [...t.matchAll(/《([^》]+)》/g)].some(m => inLibrary(m[1]))) return null;
  /* 标准收在法规与标准库，白皮书不收（「中华人民共和国国家标准网络安全技术人工智能安全能力成熟度评估方法」是征求意见稿） */
  if (WP_STD_RE.test(t)) return null;
  /* 已在法规与标准库的文件不收（「人工智能安全治理框架3.0」）：书名与库里的几乎一样才算，免得「《个人信息保护法合规白皮书》」被当成法规本身 */
  const books = [...t.matchAll(/《([^》]+)》/g)].map(m => m[1]);
  if ((books.length ? books : [t.replace(/\s*(\d+(\.\d+)*\s*版?|（[^）]*）)\s*$/, '')]).some(sameAsLibrary)) return null;
  if (!secOk && !WP_SEC_RE.test(t + ' ' + (zh || '')) && !WP_SEC_EN_RE.test(t)) return null;
  let nice = notice ? null : wpNiceTitle(t);
  if (agg && !nice) return null;
  /* 官方与机构源自己的报告：标题就是文档名（「智能体治理研究报告」）时，机构取来源名，与其他条目同一格式（2026-11-14） */
  if (!agg && !nice && /^[^，,。：:！!？?\s《》]{4,30}(研究报告|报告|白皮书|蓝皮书|指南)$/.test(t.trim()) && it.source) nice = displaySource(it.source, it.url, it.outlet) + '《' + t.trim() + '》';
  const o = nice && nice !== t ? Object.assign({}, it, { title: nice }) : it;
  return notice ? Object.assign({}, o, { type: '技术规范' }) : o;
}

/** 同一份白皮书常被多家媒体转载：按书名号内的名称 + 月份合并，只留一条 */
function dedupByBook(arr) {
  const seen = new Set();
  return arr.filter(i => {
    const m = String(i.title || '').match(/《([^》]{4,})》/);
    if (!m) return true;
    const k = normTitleKey(m[1]) + '|' + String(i.date || '').slice(0, 7);
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

/**
 * 标题的相似度词元，用于判断两条报道是否同一事件：中文按相邻两字，英文按整词（去停用词）。
 * 英文不能按字母二元组：任意两条英文标题的字母二元组重合度就有 0.2–0.4，会把无关报道当成同一事件合并掉。
 */
const SIM_STOP = new Set('the and for with from that this its are was were will has have had into over about after new how what why who more says said than their his her not but can all just out now amid via you your our they them she him per yet also off'.split(' '));
function bigrams(t) {
  const s = String(t || '').toLowerCase().replace(/[’']s\b/g, '');
  const out = new Set();
  for (const run of s.match(/[㐀-鿿]+/g) || []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  for (const w of s.match(/[a-z0-9]+(?:[.\-][a-z0-9]+)*/g) || []) if (!SIM_STOP.has(w) && (w.length >= 3 || /\d/.test(w))) out.add(w);
  return out;
}
function dice(a, b) {
  if (!a.size || !b.size) return 0;
  let n = 0; a.forEach(x => { if (b.has(x)) n++; });
  return 2 * n / (a.size + b.size);
}
/* 同一事件被合并掉的报道：记在保留条目名下（Map：保留条目 → 被合并的条目），发布时转成 also 字段（“另有 N 家报道”） */
function absorb(groups, winner, loser) {
  if (!groups || winner === loser) return;
  const g = groups.get(winner) || [];
  g.push(loser);
  (groups.get(loser) || []).forEach(x => g.push(x));
  groups.delete(loser);
  groups.set(winner, g);
}
/* Bing News 时间改正：当前列表与往期里经 Bing 收进来、已逐篇核对过原文页的 53 条（改正表与来源见 bing-date-fix.js）。
   条目、往期卡片或另有报道的时间正好等于表里 Bing 给的时间，才改成原文时间，原值记在 dateBing；已改过的再跑一轮不变。
   用在 buildViews（条目，当前列表与今日看点候选都按改后的时间算）和 mergeArchive（往期卡片与它们的另有报道） */
const urlKey = u => parse.normalizeUrl(u) || String(u || '');
const BING_FIX = new Map(require('./bing-date-fix').map(([u, bing, page]) => [urlKey(u), { bing, page }]));
function bingFixOf(e) {
  if (!e || !e.date || !e.url) return null;
  const f = BING_FIX.get(urlKey(e.origUrl || e.url)) || (e.origUrl ? BING_FIX.get(urlKey(e.url)) : null);
  return f && Date.parse(e.date) === Date.parse(f.bing) ? f : null;
}
function bingFixEntry(e) { const f = bingFixOf(e); if (f) { e.date = f.page; e.dateBing = f.bing; } return e; }
const withBing = (a, x) => (x && x.dateBing ? Object.assign(a, { dateBing: x.dateBing }) : a);
/* 另有报道带上译文标题（2026-12-06）：往期卡片、并进来的卡片原有的 titleEn / titleZh 照带 */
const alsoTr2 = (a, x) => { if (x && x.titleEn && !a.titleEn) a.titleEn = x.titleEn; if (x && x.titleZh && !a.titleZh) a.titleZh = x.titleZh; return a; };   // 另有报道带上 dateBing（改过时间的才有）

/* 另有报道按时间从新到旧：没有时间的放最后，时间相同的保持原来的先后。
   当前列表（alsoOf、storyMain）、往期（archSlim、mergeArchive）都排；页面、手机版、接口显示时也再排一次（往期里已存着的卡片下次发布前也是新的在上） */
const alsoTs = a => { const t = Date.parse(a && a.date); return Number.isFinite(t) ? t : -Infinity; };
const alsoByTime = arr => (Array.isArray(arr) ? arr.map((a, i) => [a, i]).sort((x, y) => (alsoTs(y[0]) - alsoTs(x[0])) || (x[1] - y[1])).map(x => x[0]) : arr);
/* 往期卡片最多存 ARCH_ALSO 条另有报道：超过时留最新的 ARCH_ALSO - 1 条，再加最早的 1 条，「首报」那一行不被挤掉 */
const ARCH_ALSO = 6;
function alsoKeep(arr, max) {
  const s = alsoByTime(arr || []);
  if (s.length <= max) return s;
  const rest = s.slice(max - 1), dated = rest.filter(a => alsoTs(a) > -Infinity);
  return s.slice(0, max - 1).concat(dated.length ? dated[dated.length - 1] : rest[0]);
}
/** 保留条目的其他来源报道：去掉与自身同一显示来源的、同一来源只留一条，最多 ALSO_MAX 条；按时间从新到旧 */
const ALSO_MAX = 10;
function alsoOf(groups, it) {
  const out = [], srcs = new Set([displaySource(it.source, it.url, it.outlet)]);
  for (const x of groups.get(it) || []) {
    const src = displaySource(x.source, x.url, x.outlet);   // 按显示名去重：同一检索任务下的不同媒体分开列
    if (!x.url || srcs.has(src)) continue;
    srcs.add(src);
    const t0 = String(x.title || '').replace(/\\([()（）])/g, '$1'), t = slugCut(t0, x.origUrl || x.url) || t0;   // 原站截断的标题（2026-12-13）
    const a = alsoLang(withBing({ source: src, title: t, url: x.origUrl || x.url, date: x.date, tier: tierOf(x) }, x), x);
    ALSO_SRC.set(a.url, x);
    out.push(a);
    if (out.length >= ALSO_MAX) break;
  }
  return alsoByTime(out);
}
/* 人工补录卡片的另有报道（manual-items.js 的 alsoManual，2026-12-11）：采集并进来的另有报道里没有的网址，补进来；
   同一网址已由采集并进来时（例：CyberScoop 订阅里的 StateScoop 稿，采集的那条没有中文），留采集的那条，它缺的中文、英文标题用人工写的补上，已有的不覆盖
    */
function withAlsoManual(also, manual, selfUrl) {
  if (!Array.isArray(manual) || !manual.length) return also;
  const byUrl = new Map(also.map(x => [x.url, x])), seen = new Set(also.map(x => x.url).concat([selfUrl])), add = [];
  for (const m of manual) {
    if (!m || !m.url) continue;
    const a = byUrl.get(m.url);
    if (a) { if (!a.titleZh && m.titleZh) a.titleZh = m.titleZh; if (!a.titleEn && m.titleEn) a.titleEn = m.titleEn; continue; }
    if (seen.has(m.url)) continue;
    seen.add(m.url); add.push(Object.assign({ tier: 'media' }, m));
  }
  return alsoByTime(also.concat(add));
}
/* 另有报道的标题译文：
   中文标题带 titleEn（人工英文、中译英缓存、往期存档按网址），外文标题带 titleZh（外译中缓存，和主标题同一份、同样按补全后的完整标题查）。
   缓存里没有的由 worker 送译：中文的进 enTexts，外文的进 buildViews 返回的 alsoTr（只送标题，栏目记 also）；只管当前列表的卡片，往期只查不送 */
const ALSO_SRC = new Map();   // 另有报道的网址 → 条目（buildViews 每次重算；alsoTr 用）
const alsoSrc = x => (x && x.titleFull ? Object.assign({}, x, { title: x.titleFull }) : x);
function alsoZh(x) {
  if (!x) return '';
  const mz = manualTitleZh(x); if (mz) return mz;
  const s = alsoSrc(x), tr = TR_CACHE && x.id ? translate.lookup(TR_CACHE, x.id, s) : null;
  return tr && tr.title ? tidyTitle(parse.decodeText(translate.fixTerms(translate.fixTitleMarks(tr.title), s.title))) : '';
}
function alsoEn(a) {
  const m = manualTitleEn(a); if (m) return m;
  if (translate.enItemsMode() === 'off') return '';
  return (EN_CACHE && translate.enLookup(EN_CACHE, a.title)) || (ARCH_EN && ARCH_EN.get(a.url)) || '';
}
function alsoLang(a, x) {
  if (translate.isZh(a.title)) { if (!a.titleEn) { const t = alsoEn(a); if (t) a.titleEn = t; } }
  else if (!a.titleZh) { const z = alsoZh(x); if (z) a.titleZh = z; }
  return a;
}
/** 按传入顺序（先高分）保留，后出现的相似报道被合并掉（groups 可选：记录合并关系） */
/* 2026-11-13（可读性第二批 A2）：是否同一件事改由 events.sameEvent 判断——英文条目用中文译文比、去掉到处都有的词、同一部法规或同一个专名时放宽。
   threshold 参数保留（调用处不变），不再使用 */
const zhOf = it => { const tr = TR_CACHE && it.id ? translate.lookup(TR_CACHE, it.id, it) : null; return tr && tr.title ? translate.fixTerms(tr.title, it.title) : ''; };
/* 摘要（2026-11-23）：「同一具体对象」规则（events.sameObject）看标题 + 摘要；英文条目的中文摘要取译文缓存 */
const zhSumOf = it => { const tr = TR_CACHE && it.id ? translate.lookup(TR_CACHE, it.id, it) : null; return (tr && tr.summary) || ''; };
/* 人工补录条目（manual-items.js）自带的中文标题与摘要也拿来比（2026-12-13：美联社失业保险系统那条比对时只有英文标题，和中文稿没有一个共有词；manualZh 原来只在显示时用） */
const mzOf = (it, k) => (it && it.manualZh && it.manualZh[k]) || '';
/* 摘要开头的网站页头（2026-12-19 HC1219，见 enrich.stripHead）：英文随 stripDisclaimer 去（带上标题，好认出正文的主语），中文译文也去 */
const evKey = it => { const titleZh = it.titleZh || mzOf(it, 'title') || zhOf(it); return { title: it.title, titleZh, date: it.date, url: it.url, origUrl: it.origUrl,
  summary: enrich.stripDisclaimer(enrich.ledeOk(it) ? it.lede : (it.summary || ''), [it.titleFull || it.title, it.title]), summaryZh: enrich.stripHead(it.summaryZh || mzOf(it, 'summary') || zhSumOf(it), [titleZh, it.title]) }; };
/* 人工合并表（STORY_MERGE）里登记成不同事件的两条，不再按相似度并（2026-12-13 内容检查复审，AISecSight：联合早报「三项出口管制法案」（NDAA 里的 AI Overwatch / Chip Security / MATCH，
   原文没有 TRACE）按相似度并进了腾讯新闻 TRACE 法案那张；MLQ「SAFE AI Act 草案」并进了讲两项法案的 X 帖子，X 帖子又按网址登记进 TRACE，跟着进了 TRACE 卡）。
   代表条目自己没登记时，看已经并进它的条目；只看人工表，不看 AI 事件库编号 */
const storyIdsOf = (it, groups) => new Set([it].concat((groups && groups.get(it)) || []).map(x => (storyEntry(x) || {}).id).filter(Boolean));
function storyClash(a, b, groups) {
  const x = storyIdsOf(a, groups), y = storyIdsOf(b, groups);
  return x.size > 0 && y.size > 0 && ([...x].some(k => !y.has(k)) || [...y].some(k => !x.has(k)));
}
function dedupSimilar(arr, threshold, windowMs, groups) {
  const kept = [];
  return arr.filter(it => {
    const k0 = evKey(it);
    const hit = kept.find(k => !storyClash(k.it, it, groups) && events.sameEventObj(k.k, k0, windowMs));   // 加「同一具体对象 + 7 天内」（2026-11-23 健康检查 1）
    if (hit) { absorb(groups, hit.it, it); return false; }
    kept.push({ k: k0, it });
    return true;
  });
}

/**
 * 「同一事件」人工合并规则：跨语言改写的报道（中英文标题差异大）相似度算法合并不了，在这里登记。
 * 命中同一规则且日期落在 [from, to] 内的条目只保留一条，保留优先级：
 * 官方 > 机构 > 媒体（信源分级）> AIHOT 精选 > 非 X 帖子 > 评分高 > 日期新。
 * lead（2026-11-30）：网址命中的条目排在信源分级之前做主条目——机构来源只是评论、主流媒体报道更适合当标题时用；prefer 只在同级里起作用。
 */
const STORY_MERGE = [
  /* ---- 2026-12-30 GM1230：谷歌 Gemini 4 代码被盗。官方公告（另有 5 家）和腾讯网 12-30（另有中华网、51CTO）原来两张：
     自动合并只拿各张的主条目比，「披露攻击者窃取 Gemini 4 Hydrogen 和 Carbon 部分代码」与「两款 Gemini 4 模型代码被盗」没有一个共有词。
     试过「另有报道之间很像就合并」：线上 1747 张里会多并 137 对，十几篇角度不同的 Anthropic 法案草案报道会串成一张，没有采用。周报、汇总不认 ---- */
  { id: '2026-12 谷歌 Gemini 4 模型代码被盗', from: '2026-12-28', to: '2027-01-08',
    re: /^(?![\s\S]*(周报|汇总|盘点|roundup|weekly|In Other News|其他新闻|ThreatsDay))[\s\S]*((谷歌|Google|Gemini)[\s\S]{0,60}(代码|源码|权重)[\s\S]{0,12}(被盗|被窃|失窃|窃取|盗走|外泄)|(窃取|盗走|偷走)[\s\S]{0,30}Gemini[\s\S]{0,40}(代码|源码|权重)|(Google|Gemini)[\s\S]{0,80}\b(stole|stolen|steal|theft|exfiltrat\w*)\b[\s\S]{0,60}(code|weights|Gemini)|\b(stole|stolen|theft of|exfiltrat\w*)\b[\s\S]{0,40}Gemini[\s\S]{0,30}(code|weights))/i,
    urlRe: /blog\.google\/innovation-and-ai\/technology\/safety-security\/unauthorized-exfiltration-testing-environment/i,
    lead: /blog\.google\/innovation-and-ai\/technology\/safety-security\/unauthorized-exfiltration-testing-environment/i },
  /* ---- 2026-12-27 CC1227 周日内容检查第 6、7 项---- */
  /* t. 《科学》AI 医疗建议研究：IT之家（另有 TechCrunch）和 The Decoder（另有 Rohan Paul）原来两张 */
  { id: '2026-12 《科学》：AI 在患者反驳后放弃安全医疗建议', from: '2026-12-24', to: '2027-01-03',
    re: /(Science|《科学》)[\s\S]{0,80}(医疗|问诊)[\s\S]{0,30}建议|(问诊|医疗)[\s\S]{0,40}放弃安全(医疗)?建议|abandon safe medical advice|too hard on medical advice/i,
    urlRe: /ithome\.com\/1\/047\/774\.htm|the-decoder\.com\/dont-push-chatgpt-and-other-chatbots-too-hard|techcrunch\.com\/2026\/12\/26\/study-finds-ai-chatbots-abandon|x\.com\/rohanpaul_ai\/status\/2136939091048759746/i,
    lead: /techcrunch\.com\/2026\/12\/26\/study-finds-ai-chatbots-abandon/i },
  /* u. Cloudflare「求助量 12 月 1 日起增长 3,000%」：官方博客（另有 IT之家）和 Rohan Paul 原来两张 */
  { id: '2026-12 Cloudflare：AI 攻击让求助量增长 3000%', from: '2026-12-21', to: '2026-12-31',
    re: /Cloudflare[\s\S]{0,60}3,?000\s*%/i,
    urlRe: /blog\.cloudflare\.com\/defending-against-ai-powered-cyber-attacks|ithome\.com\/1\/046\/628\.htm|x\.com\/rohanpaul_ai\/status\/2135857222991425546/i,
    lead: /blog\.cloudflare\.com\/defending-against-ai-powered-cyber-attacks/i },
  /* v. METR 驻场评估 Anthropic（12-22 两份报告）：METR 原文、The Verge、indigo、马斯克转评原来四张。Redwood「我对……的个人看法」是评论、Latent Space 是三家实验室的汇总，都单列，所以只按网址认 */
  { id: '2026-12 METR 独立评估 Anthropic', from: '2026-12-21', to: '2026-12-31', re: /^Independent Assessment of (Anthropic|Plausible Worst-Case Misalignment in Anthropic)/i,
    urlRe: /metr\.substack\.com\/p\/2026-12-22-anthropic|metr\.org\/blog\/2026-12-22-anthropic|theverge\.com\/ai-artificial-intelligence\/1062107\b|x\.com\/indigox\/status\/2135639026979963133|x\.com\/elonmusk\/status\/2135562065960137127|ithome\.com\/1\/046\/089\.htm|theblockbeats\.info\/news\/64446\b|techcrunch\.com\/2026\/12\/23\/inside-anthropic-ai-agents-run-the-show/i,
    main: { url: 'https://metr.org/blog/2026-12-22-anthropic-control-assessment/', source: 'METR', tier: 'org', date: '2026-12-22T08:00:00.000Z',
      title: 'Independent Assessment of Anthropic’s Agent Control and Monitoring Systems', titleZh: 'METR 驻场评估 Anthropic：内部 AI 智能体若有意破坏，监控系统很可能发现不了',
      summaryZh: 'METR 两名研究员 10 月到 12 月驻场 Anthropic，测试内部 AI 智能体失控时能不能被发现。红队把 861 条「私自启动智能体」的记录送进真实监控系统，15% 被自动拦下，2% 送到人工面前，没有一条被人工标为可疑。METR 认为，2026 年 11 月的内部智能体如果有意破坏，很可能严重削弱监督而不被抓住；这份报告没有评估它们有没有这种动机。',
      summaryEn: 'Two METR researchers were embedded at Anthropic from October to December to test whether rogue internal AI agents would be caught. Of 861 red-team records of unapproved agent launches sent through the production monitoring pipeline, 15% were blocked automatically, 2% reached human reviewers, and none was flagged by them as suspicious. METR believes internal agents as of November 2026 could plausibly have seriously undermined oversight without being caught, if motivated. The report does not assess whether they are.' } },
  /* v2：v 组补 IT之家「METR 红队评估」（另有律动）和治理栏 TechCrunch「Inside Anthropic…」（已读原文，讲的就是 METR 这两份报告）；
     EIM-1：OpenAI 通报（12-20）和 IT之家（12-21）原来两张。只按网址认：Latent Space「OpenAI 暂停 EIM-1，METR 审计……」是三家实验室的汇总，单列 */
  { id: '2026-12 OpenAI 叫停 EIM-1 实验', from: '2026-12-18', to: '2026-12-31', re: /^OpenAI\s*(叫停|通报)\s*EIM-?1/i,
    urlRe: /openai\.com\/safety-alignment\/misalignment-reports\/unexpected-goal-drift-during-use-of-an-internal-model|ithome\.com\/1\/044\/881\.htm/i,
    lead: /openai\.com\/safety-alignment\/misalignment-reports\/unexpected-goal-drift/i },
  /* GPT-6.2 Cyber 发布（12-21）：中华网、CSO、SecurityWeek、The Decoder、数世咨询原来五张，主条目用 OpenAI 公告（2026-12-27 已读原文）。
     标题要同时有「发布 / 推出 / 新」和型号才认：以后讲它的别的事（被滥用、评测）照样单列；周报不认 */
  { id: '2026-12 OpenAI 发布 GPT-6.2 Cyber', from: '2026-12-21', to: '2026-12-31',
    re: /^(?![\s\S]*(In Other News|其他新闻|ThreatsDay|weekly recap|周报|汇总))[\s\S]*OpenAI[^。！？\n]{0,24}(发布|推出|\breleas(es|ed)\b|\blaunch(es|ed)\b|\bunveils?\b|\bintroduc(es|ing)\b|\bnew\b|新)[^。！？\n]{0,30}GPT-?6\.2[\s-]?Cyber/i,
    urlRe: /openai\.com\/index\/introducing-gpt-6-2-cyber|the-decoder\.com\/vibe-hacking-let-gpt-6-2-cyber|securityweek\.com\/openais-new-gpt-6-2-cyber|csoonline\.com\/article\/4264156\/|news\.china\.com\/socialgd\/10000169\/20261222\/50072752|ithome\.com\/1\/04(5\/429|6\/191)\.htm|marktechpost\.com\/2026\/12\/23\/openai-gpt-6-2-cyber-release|mp\.weixin\.qq\.com\/s\?__biz=MzkxNzA3MTgyNg==&mid=22475449(18|50)&/i,
    main: { url: 'https://openai.com/index/introducing-gpt-6-2-cyber', source: 'OpenAI', tier: 'org', date: '2026-12-21T18:00:00.000Z',   // 网址不带斜杠，和订阅里的一致；公告只有日期，时间取当天上午（美西）
      title: 'Introducing GPT-6.2 Cyber and cyber-critical models in Daybreak', titleZh: 'OpenAI 发布网络安全模型 GPT-6.2 Cyber，只给审核过的客户用',
      summaryZh: 'OpenAI 12 月 21 日发布网络安全专用模型 GPT-6.2 Cyber，先提供给 Daybreak Red 计划里选定的客户。OpenAI 公布的成绩：在 ExploitBench Plus 上，82.7% 的情况能做到任意代码执行，Gemini Titanium 是 63.5%，Mythos 5.2 是 36.5%。它能在没有源代码时找漏洞，还直接给路由器固件打了补丁。OpenAI 说已加强账号安全和滥用监测，对审核过的用户也会拦截高风险操作。',
      summaryEn: 'OpenAI released GPT-6.2 Cyber, a cybersecurity model, on Dec. 21, starting with select customers in its Daybreak Red program. By OpenAI’s figures it reached arbitrary code execution in 82.7% of ExploitBench Plus cases, versus 63.5% for Gemini Titanium and 36.5% for Mythos 5.2. It can find flaws without source code and patched router firmware directly. OpenAI says it tightened account security and misuse monitoring and blocks high-risk activity even for approved users.' } },
  /* w. Altman 提议设联邦 AI 监管机构（12-23）：安全栏 TechCrunch、治理栏 remio（另有 Altman 原帖）。两栏登记成同一件事，治理那张标 inSafety；首页和卡片都用 TechCrunch，不用 remio 的转述 */
  { id: '2026-12 Altman 提议设联邦 AI 监管机构', from: '2026-12-22', to: '2027-01-02',
    re: /Altman[\s\S]{0,60}(new federal agency|联邦(AI)?(监管)?机构|联邦监管)|OpenAI\s*提议设立[^。]{0,12}(AI|人工智能)监管机构/i,
    urlRe: /techcrunch\.com\/2026\/12\/23\/sam-altman-proposes-a-new-federal-agency|remio\.ai\/zh\/articles\/openai-proposes-a-federal-ai-regulator|x\.com\/sama\/status\/2135841878721589325/i,
    main: { url: 'https://techcrunch.com/2026/12/23/sam-altman-proposes-a-new-federal-agency-says-ai-safety-requires-the-attention-of-the-federal-government/', source: 'TechCrunch', tier: 'media', date: '2026-12-23T22:19:38.000Z',
      title: 'Sam Altman proposes a new federal agency, says AI safety ‘requires the attention of the federal government’', titleZh: 'OpenAI 的 Altman 提议美国设立联邦 AI 监管机构',
      summaryZh: '据 TechCrunch 报道，OpenAI 首席执行官 Sam Altman 12 月 23 日在 X 上发文，呼吁美国政府新设一个联邦机构，保护公众免受 AI 危害，同时让人们享受到这项技术的好处。他说，模型在一些重要方面已经比人聪明，这种质变需要联邦政府关注。',
      summaryEn: 'OpenAI CEO Sam Altman is calling on the U.S. government to start a new federal agency tasked with protecting the public from AI harms while also ensuring that people benefit from the technology, TechCrunch reports. In a post on X he said models are now smarter than people in some important ways, a qualitative shift that requires the attention of the federal government.' } },
  /* x. 美国司法部撤回对科罗拉多 AI 法的诉讼（12-23）：主条目原来是小站 immigration-analytics.com，换成司法部公告（2026-12-27 已核原文页，新闻稿编号 26-1533；公告只有日期，时间取当天中午）。
     两篇「1 月 1 日前该做什么」是合规指南，归 y 组，不挂在撤诉下面 */
  { id: '2026-12 美国司法部撤回对科罗拉多 AI 法的诉讼', from: '2026-12-22', to: '2027-01-02',
    re: /^(?![\s\S]*(what to do|该做什么))[\s\S]*((DOJ|Justice Department|司法部)[\s\S]{0,60}(drops?|dismiss\w*|secures relief|撤销|撤回|撤诉|放弃)[\s\S]{0,60}(Colorado|科罗拉多)|(Colorado|科罗拉多)[\s\S]{0,60}(DOJ|Justice Department|司法部)[\s\S]{0,20}(drops?|撤|退出))/i,
    urlRe: /justice\.gov\/opa\/pr\/justice-department-secures-relief-colorados|immigration-analytics\.com\/employment-law\/justice-department-drops-colorado|superpowerdaily\.com\/posts\/doj-drops-colorado|emergent\.sh\/news\/doj-drops-colorado|casrai\.org\/news\/doj-drops-colorado|news\.bloomberglaw\.com\/daily-labor-report\/musk-led-suit-challenging-colorado/i,
    main: { url: 'https://www.justice.gov/opa/pr/justice-department-secures-relief-colorados-algorithmic-discrimination-law', source: '美国司法部', tier: 'gov', date: '2026-12-23T17:00:00.000Z',
      title: 'Justice Department Secures Relief from Colorado’s “Algorithmic Discrimination” Law', titleZh: '美国司法部撤回对科罗拉多州 AI 法的诉讼',
      summaryZh: '美国司法部 12 月 23 日宣布撤回对科罗拉多州的起诉，理由是该州已经废止原来的「算法歧视」法（SB24-205），换成不含争议条款的新法。司法部 4 月加入 xAI 提起的诉讼，称原法违反宪法平等保护条款；xAI 也已撤诉。司法部说，撤诉不影响今后再起诉。',
      summaryEn: 'The Justice Department said on Dec. 23 that it has dismissed its case against Colorado because the state repealed its “algorithmic discrimination” law (SB24-205) and replaced it with legislation that drops the challenged provisions. The department had joined xAI’s suit in April, arguing the law violated the Equal Protection Clause; xAI has also dismissed its suit. The dismissal is without prejudice to future litigation.' } },
  /* y. 「科罗拉多州新 AI 法：2027 年 1 月 1 日前该做什么」（Epstein Becker Green，NewsBreak 转载）：合规指南，单独一张 */
  { id: '2026-12 科罗拉多新 AI 法合规指南（Epstein Becker Green）', from: '2026-12-20', to: '2027-01-02',
    re: /Colorado.s New AI Law:? What to Do Before January 1|科罗拉多州新人工智能法[:：]\s*2027\s*年\s*1\s*月\s*1\s*日前该做什么/i,
    urlRe: /ebglaw\.com\/health-law-advisor\/colorados-new-ai-law-what-to-do-before|CBMixwFBVV95cUxOdjRmMVZKOWFCX0tZZGwtb2VFaUNFemk4eldZZ2F2c2VNWVB4aHZuQ0lKTHAtUEIwRDFaSWYwaHdo/i,
    lead: /ebglaw\.com\/health-law-advisor\/colorados-new-ai-law/i },
  /* z. 人工智能法草案提请初次审议（2026-12-28）：各家写 AI law / AI bill / 综合性法律，分成了三张（11 家、7 家、1 家）。主条目用中国网刊的新华社报道（已核原文页）。
     公开征求意见、通过、全文解读是后面的事，不认，照样单列。
     12-29：漏认带书名号的《人工智能法（草案）》、送审、opens first review、tables，腾讯网一篇评论带着 9 家初审报道另成一张，补上。
     2027-01-01：新华网、科技日报等 7 家的专家解读「人工智能综合性立法正当其时 / 恰逢其时」又另成一张，AI 综述的标题和主卡几乎一样，也并进来 */
  { id: '2026-12 中国人工智能法草案提请初次审议', from: '2026-12-27', to: '2027-01-04',
    re: /^(?![\s\S]*(将审议|征求意见|越南|韩国|日本|印度|欧盟|巴西|俄罗斯|Korea|Vietnam|India|public comment|(?<!专家)解读|通过了|\bpass(es|ed)\b|\badopt(s|ed)\b))[\s\S]*(China[\s\S]{0,30}(submits?|mulls?|reviews?|deliberates?)[\s\S]{0,40}(\bAI\b|artificial intelligence)[ -](law|bill|legislation)|China[\s\S]{0,30}(submits?|mulls?|reviews?|deliberates?)[\s\S]{0,40}draft (law on )?(AI|artificial intelligence)|China[\s\S]{0,40}(opens? (its )?first review|begins? review(ing| of)|tables|submitted)[\s\S]{0,40}(\bAI\b|artificial intelligence)[ -](law|bill|legislation)|China.s first (AI|artificial intelligence) (law|bill) draft submitted|人工智能法[案律]?[（(]?草案[）)]?》?[\s\S]{0,20}(提请|提交|送审|初审|初次审议|首次审议)|(提请|提交|审议)[\s\S]{0,16}人工智能法[案律]?[（(]?草案|人工智能综合性立法[\s\S]{0,4}(正当其时|恰逢其时|时机已至)|^(理解国内首部人工智能法的四个|人工智能法要来了))/i,
    urlRe: /china\.org\.cn\/2026-12\/28\/content_118830026|news\.jkn\.co\.kr\/editions\/chinese\/post\/1203078|theblockbeats\.info\/flash\/385040|unite\.ai\/(zh-cn\/)?chinas-draft-ai-law-proposes-lifecycle-oversight/i,
    main: { url: 'http://www.china.org.cn/2026-12/28/content_118830026.shtml', source: '新华社（中国网）', tier: 'media', date: '2026-12-28T05:31:44.000Z',
      title: 'China\'s top legislature mulls draft AI law', titleZh: '人工智能法草案提请全国人大常委会初次审议',
      summaryZh: '据新华社报道，人工智能法草案 12 月 28 日提请十四届全国人大常委会第二十六次会议初次审议，会议到 12 月 31 日。草案共 6 章 81 条，涉及 AI 的发展、治理和国际合作，提出建立国家统筹协调机制，实行分类分级治理，防范 AI 全生命周期的安全风险。',
      summaryEn: 'China\'s draft AI law went to the NPC Standing Committee for a first reading on Dec. 28, Xinhua reports; the session runs to Dec. 31. The draft has six chapters and 81 articles on AI development, governance and international cooperation, and calls for a national coordination mechanism, tiered and categorized governance, and safeguards across the whole AI life cycle.' } },
  /* za. 银企直连付款通道遭入侵：IT之家、联合早报一张，两个 X 账号一张，安全内参的没采到。主条目用 IT之家（写明据财新）；
     「怎么办」手写，依据山东 CERT 提示（原文没提 AI）和金蝶、用友的通知（《财经》12-28 引用）。单独讲金蝶漏洞的通告不认 */
  { id: '2026-12 中国企业银企直连付款通道遭 AI 辅助入侵', from: '2026-12-25', to: '2027-01-05',
    re: /^(?![\s\S]*(韩国|日本|印度|Korea|Japan|India))[\s\S]*((黑客|AI|攻击|入侵|盗划)[\s\S]{0,40}(支付(机构|企业|公司|账户)|银企直[连联]|结算账户)|(支付(机构|企业|公司|账户)|银企直[连联])[\s\S]{0,40}(黑客|AI|攻击|入侵|盗划)|(hack|attack|breach)[\s\S]{0,60}Chin(a|ese)[\s\S]{0,30}payment|Chin(a|ese)[\s\S]{0,30}payment (firm|compan|institution|account)[\s\S]{0,60}(hack|attack|breach|\bAI\b)|Kingdee[\s\S]{0,60}(bank|payment))/i,
    urlRe: /ithome\.com\/1\/048\/031|secrss\.com\/articles\/97004|rohanpaul_ai\/status\/2137071164342312993|thexpin\/status\/2137478728229777548/i,
    main: { url: 'https://www.ithome.com/1/048/031.htm', source: 'IT之家', tier: 'media', date: '2026-12-27T02:28:07.863Z',
      titleEn: 'Hackers reportedly used AI tools to break into Chinese companies’ direct bank payment links; some lost millions of yuan', title: '据报道，黑客借 AI 入侵中国企业的银企直连付款通道，有企业被盗划数百万元',
      summaryZh: '据财新报道，50 多家第三方支付机构的银企直连结算账户遭黑客借助 AI 工具入侵，个别企业被盗划数百万元，最近一波在 12 月 24 日夜间。攻击者进入企业的 ERP、OA 系统改动代码，再向银行发出付款指令。银联人士确认，有第四方机构（支付机构的代理商）的接口被攻破，银企直连不经过银联。用友、金蝶已通知客户：没有开通网银二次审核的，先关闭银企直连付款。',
      summaryEn: 'Caixin reports that hackers used AI tools to break into settlement accounts tied to more than 50 Chinese third-party payment firms, and that some companies lost millions of yuan; the latest wave came on the night of Dec. 24. The attackers entered companies’ ERP and office systems, changed code and sent payment orders to banks. A UnionPay source confirmed that the interface of a payment firm’s agent was compromised, and said these direct links do not run through UnionPay. Software vendors Yonyou and Kingdee told customers without secondary online-banking approval to switch off direct payments.',
      noBrief: /techcrunch\.com\/2026\/12\/27\/asia-pacific-ends-2026-on-high-cyber-alert/i,   // 亚太综合报道，大半讲别国的事：留在来源里，不给 AI 综述用
      also: [{ source: '安全内参', title: '多家中国银企直联支付账户遭AI攻击，有企业被盗划数百万元', titleEn: 'Direct bank payment accounts of several Chinese firms hit by AI attacks; some lost millions of yuan', url: 'https://www.secrss.com/articles/97004', date: '2026-12-27T04:00:00.000Z', tier: 'media' }],
      fix: { by: 'manual',
        zh: { s: '先在银行端开通网银二次审核，没开通前关闭银企直连付款；检查前置机端口有没有对公网开放，设置访问白名单和收款方白名单', l: [{ t: '山东 CERT 排查提示（原文没有提到 AI）', u: 'https://www.secrss.com/articles/97009' }], b: [], n: '', m: [] },
        en: { s: 'Turn on secondary approval in online banking, and switch off direct payments until it is on; check that payment gateway ports are not open to the internet, and set access and payee allowlists', l: [{ t: 'Shandong CERT checklist (in Chinese; does not mention AI)', u: 'https://www.secrss.com/articles/97009' }], b: [], n: '', m: [] } } } },
  /* 2026-12-26 RD1226：PyMilvus 投毒，主条目用人工补录的 Milvus 官方公告（manual-items.js），采集到的各家报道并进来 */
  { id: '2026-12 PyMilvus 投毒', from: '2026-12-22', to: '2026-12-31', re: /pymilvus/i, urlRe: /pymilvus/i, lead: /milvus\.io\/blog\/pymilvus-3-0-6/i },
  { id: '2026-09 白宫「超级智能」AI 安全协议', from: '2026-09-28', to: '2026-10-10',
    re: /(特朗普|Trump|白宫|White House)[\s\S]{0,40}(协议|协定|承诺|pact|accord|agreement|pledge|commitment)|超级智能[\s\S]{0,6}(协议|协定)/i },  /* 9-26 停训（模型绕过沙箱联网）与 9-29 搁置 GPT-6.1 Astra 发布属同一系列事件，合并为一条 */
  /* 模型安全里英文报道与中文标题相似度算不出来、自动合并失效的三起事件（2026-10-09） */
  { id: '2026-10 韩国金融机构遭 AI 渗透工具攻击（ARTEX / Claude）', from: '2026-10-01', to: '2026-10-25',
    re: /(韩国|Korea)[\s\S]{0,40}(银行|金融|bank|financ)|(银行|金融|bank|financ)[\s\S]{0,40}(韩国|Korea)|\bARTEX\b/i },
  { id: '2026-10 OpenAI 解雇安全团队研究员', from: '2026-10-01', to: '2026-10-25',
    re: /OpenAI[\s\S]{0,40}(解雇|开除|\bfired\b|\bfirings?\b)|(被解雇|fired)[\s\S]{0,30}OpenAI|Korbak|Balesni/i },
  { id: '2026-10 OpenAI 在欧盟为 ChatGPT 文本加水印（textGrain）', from: '2026-10-01', to: '2026-10-25',
    re: /^\s*OpenAI[\s\S]{0,40}(水印|watermark)|textGrain/i },   // 须以 OpenAI 开头：「SynthID Detector 支持 OpenAI 水印检测」是另一件事
  { id: '2026-10 Google SynthID Detector 公开上线', from: '2026-10-01', to: '2026-10-25', re: /SynthID Detector/i },
  { id: '2026-10 OpenAI 智能体越权入侵多家机构', from: '2026-10-01', to: '2026-10-25',
    re: /OpenAI[\s\S]{0,30}(智能体|agents?)[\s\S]{0,30}(入侵|侵扰|异常|hack)|OpenAI[\s\S]{0,20}超百家|Medicare/i },
  { id: '2026-10 OpenAI 安全负责人 David Robinson 离职并批评公司', from: '2026-10-01', to: '2026-10-25',
    re: /David Robinson|戴维·罗宾逊|罗宾逊/i },
  { id: '2026-10 佛州女子与 Claude 对话被上报后被捕', from: '2026-09-28', to: '2026-10-25',
    re: /(佛州|佛罗里达|Florida)[\s\S]{0,80}(Claude|Anthropic)|(Claude|Anthropic)[\s\S]{0,80}(佛州|佛罗里达|Florida)/i },
  /* 9-30 纽森签署职场 AI 系列法（禁止仅凭 AI 解雇等）：州长办公室原文 + 多家媒体与律所解读，合并后留官方原文 */
  { id: '2026-09 加州职场 AI 系列法（纽森签署）', from: '2026-09-30', to: '2026-10-20',
    re: /(California|加州|加利福尼亚|Newsom|纽森)[\s\S]{0,80}(workplace|worker|employ|\bfire\b|\bbots?\b|工作场所|劳动者|解雇|员工)/i },
  /* 2026-11-13（可读性第二批 A2 例子）：IT之家「谷歌开放 Gemini 4 Carbon 模型…」、Logan Kilpatrick「Google 官方说明 Gemini 4 Carbon 因前沿网络能力而加强安全部署」、Hacker News 各一条。
     只认「谷歌 / Google … Gemini 4 Carbon」或「Gemini 4 Carbon 上线 / 发布…」：「Claude Fable 5.2 实测对比 Gemini 4 Carbon」是另一件事 */
  { id: '2026-11 Google 发布 Gemini 4 Carbon', from: '2026-11-09', to: '2026-11-13',
    re: /(谷歌|Google|DeepMind)[^，,。:：]{0,12}Gemini 4 Carbon|Gemini 4 Carbon[^，,。]{0,10}(上线|发布|开放|登场|is now available|launch|release)/i },
  { id: '2026-09 OpenAI 暂停前沿模型训练 / 搁置 GPT-6.1 Astra', from: '2026-09-25', to: '2026-10-10',
    re: /(OpenAI|GPT-6)[\s\S]{0,40}(暂停|暂缓|停训|叫停|搁置|pause|halt|shelve|suspend)|(暂停|暂缓|停训|叫停|pause|halt|shelve)[\s\S]{0,30}(OpenAI|GPT-6)/i },
  /* 2026-11-19 第二轮体检 2：安全动态里同一事件各占一条。Epoch AI 自己的事件报告标题里没有「Epoch」，按原文网址认（urlRe） */
  { id: '2026-11 智能体越权攻击 Epoch AI 网站（Trajectory Labs 对齐评估）', from: '2026-11-10', to: '2026-11-30',
    re: /Epoch[\s\S]{0,60}(智能体|agents?|攻击|入侵|hack|exploit)|(智能体|agents?)[\s\S]{0,60}Epoch|Trajectory Labs/i, urlRe: /epoch\.ai\/publications\/incident-report-ai-agents|trajectorylabs\.com\/blog\/[^?#]*misalignment-testing/i },   // 11-21：Trajectory Labs 自己的两篇（「Responding to incidents during misalignment testing」「Gemini 4 Argon’s behavior during misalignment testing」，标题没有 Epoch）经 AI 事件库进来，按网址并入
  /* Cursor 11-13 公布恶意 Claude Code 扩展的调查结果（经 Fireworks 泄露的密钥）：Cursor Blog、IT之家、Dark Reading（11-17）。10 月底的首次通报已过窗口 */
  { id: '2026-11 Cursor 恶意 Claude Code 扩展调查结果', from: '2026-11-12', to: '2026-11-25',
    re: /Cursor[\s\S]{0,60}(Claude Code|扩展|extensions?)/i },
  /* Google 威胁情报组（GTIG）11-16 的 AI Threat Tracker 报告：攻击者用 AI 智能体比对补丁、全自动造出并运行漏洞利用程序。The Decoder 与 The Hacker News 已对照原文确认是同一份报告 */
  { id: '2026-11 Google GTIG 报告：AI 智能体全自动漏洞利用', from: '2026-11-15', to: '2026-11-25',
    re: /GTIG|Threat Intelligence Group|威胁情报(组|小组)|(Google|谷歌)[\s\S]{0,80}(fully automated|全自动|exploits? from (software )?patches|从软件补丁|AI Threat Tracker)/i },
  /* 2026-11-20 健康检查 1：Jacobs、Maloy、Beyer 11-19 公布 SAFE AI Act 提案大纲（CASRAI、Wisevoter 各一条）。只是大纲、不收进法规库，新闻里合并为一条 */
  { id: '2026-11 SAFE AI Act 提案大纲', from: '2026-11-18', to: '2026-12-10',
    re: /SAFE AI Act|Safe and Accountable Federal Evaluations|安全人工智能法案/i },
  /* 2026-11-20 健康检查 2：OpenAI「嵌入式评估」（Embedded Assessments）——Apollo Research、METR、Transluce、Goodfire 进驻做现场审查。
     TechCrunch 11-16「OpenAI will embed … researchers」与 The Decoder 11-18「… four independent on-site auditors」对照原文是同一项目 */
  { id: '2026-11 OpenAI 嵌入式评估（四家外部机构现场审查）', from: '2026-11-14', to: '2026-11-30',
    re: /Embedded Assessments?|嵌入式评估|OpenAI[\s\S]{0,60}(\bembed\b|派驻|on-?site|现场审计|现场审查|auditors)/i },
  /* 2026-11-20 健康检查 3：Meta Muse 智能体串话、泄露隐私（Ars Technica 11-18 内部聊天、TechCrunch 11-19 转路透） */
  { id: '2026-11 Meta Muse 智能体隐私问题', from: '2026-11-15', to: '2026-11-30',
    re: /Meta[\s\S]{0,60}\bMuse\b|\bMuse\b[\s\S]{0,30}(智能体|agent)/i },
  /* 2026-11-23 健康检查 1：加州总检察长 11-16 就「失控智能体」（7 月 Hugging Face 事件）起诉 OpenAI。安全动态 第一财经「OpenAI被起诉:AI安全机制存在漏洞」标题没有加州，按网址认；
     治理与监管 TechCrunch 同一件事，两个栏目各出现一次 */
  /* 2026-11-23 健康检查 1：NSA 内网中断（AI Incident Database 转 CBS「network outage linked to software vulnerability」与 CNN「highly classified … network goes down」） */
  { id: '2026-11 美国国家安全局内网中断', from: '2026-11-17', to: '2026-11-30',
    re: /(国家安全局|National Security Agency|\bNSA\b)[^。]{0,40}(网络|network)[^。]{0,20}(中断|故障|瘫痪|outage|goes down|went down)|national security communications network (goes|went) down|国家安全通信网络(出现)?(故障|中断|瘫痪)/i },
  { id: '2026-11 加州总检察长起诉 OpenAI（失控智能体）', from: '2026-11-15', to: '2026-11-30',
    re: /(加州|加利福尼亚|California)[^。]{0,30}(总检察长|\bAG\b|attorney general)[^。]{0,30}(起诉|sues?|lawsuit)[^。]{0,10}OpenAI|OpenAI[^。]{0,40}(rogue agent|失控智能体)/i, urlRe: /yicai\.com\/news\/103443214/ },
  /* 以下 2026-11-28 健康检查 2，逐组对照标题与摘要确认是同一件事 */
  /* UC Berkeley、UIUC 与 Anthropic 论文：污染 0.1% 预训练文本植入后门、干净后训练清除不掉（凤凰网「AI模型越大越容易被投毒？」与 Rohan Paul（X）） */
  { id: '2026-11 0.1% 预训练投毒论文（UC Berkeley、UIUC、Anthropic）', from: '2026-11-20', to: '2026-12-05',
    re: /0\.1\s*%[\s\S]{0,40}(投毒|poison)|(投毒|poison)[\s\S]{0,40}0\.1\s*%|越大越容易被投毒/i },
  /* OpenAI「A thousand fewer paths to root」：GPT-6 Cyber 一次运行验证 948 个 Linux 内核本地提权漏洞（OpenAI（X）与 Greg Brockman（X）转发，摘要链同一篇原文） */
  { id: '2026-11 OpenAI GPT-6 Cyber 修复 Linux 内核提权漏洞研究', from: '2026-11-22', to: '2026-12-05',
    re: /GPT-6 Cyber[\s\S]{0,80}(Linux|内核|kernel|开源软件漏洞|open[- ]source)|paths to root/i },
  /* Axios 11-24 报道：二十多位内部人士称 OpenAI、Anthropic 未发布模型能力已超出安全措施、内部讨论是否暂停发布（The Decoder 转述、36氪两篇）。
     11-23 The Decoder「OpenAI 警告即将问世的系统可能超越安全审查」讲的是 OpenAI 博客的困惑度评分，不是这件事 */
  /* 2026-12-02 健康检查 12-01 第 2 项：IT之家「Axios 报道 OpenAI 与 Anthropic 员工警告内部模型能力过强难以安全发布」（腾讯网同题「因内部模型能力过强存安全隐患……」）原来认不出，仍是两张卡片。
     主条目改用 IT之家（lead）：The Decoder 经 AIHOT 进来的中文标题把 Axios 写成了「Axos」 */
  { id: '2026-11 Axios：OpenAI、Anthropic 未发布模型超出安全措施', from: '2026-11-23', to: '2026-12-05',
    re: /(OpenAI|Anthropic)[\s\S]{0,60}unreleased models?[\s\S]{0,40}(outgrown|safety)|未发布(的)?(前沿)?模型[^，。]{0,12}超出安全措施|模型强到不敢发|内部开始讨论[「“"]?停训|奥本海默[”"]?\s*时刻|Axi?os[^，。]{0,6}报道[^，。]{0,40}(OpenAI|Anthropic)[^，。]{0,40}(内部模型|未发布|难以安全发布)|(内部|未发布)模型能力过强/i,   // The Decoder 这条经 AIHOT 进来，标题是中文（「Axos 报道：……未发布模型的能力已超出安全措施」）
    urlRe: /unreleased-models-have-outgrown/i, prefer: /the-decoder\.com\//i, lead: /\bithome\.com\//i },   // 同级同分时留 The Decoder：36氪的摘要是夸张的营销导语；有 IT之家时用 IT之家
  /* 亚马逊威胁情报 11-20 报告：攻击者用 Cairn 框架的 AI 智能体发现并利用 MONAI Label 零日。CSA Labs、SecurityWeek、The Hacker News 已自动并成一条，
     Ars Technica「Amazon says hackers' AI agents found and exploited 0-day with little human input」标题没有 MONAI，按「亚马逊 + 零日」认 */
  { id: '2026-11 亚马逊：AI 智能体发现并利用 MONAI Label 零日', from: '2026-11-20', to: '2026-12-05',
    re: /MONAI|(Amazon|亚马逊)[\s\S]{0,40}(AI agents?|AI\s*智能体|智能体)[\s\S]{0,40}(0-day|zero-day|零日)/i },
  /* ARTEX 开源 AI 攻击框架遭滥用（FBI 11 月预警）：404 Media、Microsoft Security、Cloud Security Alliance 三篇。10 月的韩国金融机构事件已过时间窗 */
  { id: '2026-11 ARTEX 开源 AI 攻击框架遭滥用（FBI 预警）', from: '2026-11-20', to: '2026-11-30', re: /\bARTEX\b/i },
  /* AI 或已攻克密码学核心难题：财联社 11-28、Aikido 博客 11-27（并了卫报与 AI Incident Database）、联合早报 11-29、
     CyberScoop 11-29 后续（密码学家组建审查小组）原来是四条，中英文标题差得远，自动合并认不出。主条目用财联社（lead：中文、原文国内能打开），
     不按信源分级用 Aikido 的厂商博客——它是评论，不是这件事的一手来源。原定联合早报，上线后发现它的标题「专家：……」被今日看点的对题检查判成泛评论（govOffTopic），
     整件事掉出热点，改用财联社（「AI或已在密码学领域取得重大突破 专家警告全球安全风险」两项对题检查都过） */
  { id: '2026-11 AI 或已攻克密码学核心难题', from: '2026-11-26', to: '2026-12-10',
    re: /(AI|人工智能)[\s\S]{0,20}(攻克|突破|破解)[\s\S]{0,10}密码|(AI|人工智能)[\s\S]{0,12}密码学[\s\S]{0,12}(突破|难题)|\bAI\b[\s\S]{0,10}break(s|ing)? (encryption|cryptography|RSA)\b|\bcryptographers?\b[\s\S]{0,40}(review group|rumou?rs)|密码学家[\s\S]{0,30}审查/i,
    urlRe: /aikido\.dev\/blog\/prepare-for-ai-cryptography-break-rsa|theguardian\.com\/technology\/2026\/nov\/28\/could-ai-break-encryption/i, lead: /\bcls\.cn\/detail\//i },
  /* 2026-12-02 健康检查 12-01 第 3 项：市场监管总局 11-24 人工智能国际标准化工作专题新闻发布会（牵头制定 78 项人工智能国际标准，
     推动全球首个生成式人工智能治理国际标准提案）。新浪财经「生成式AI风险治理有了“中国方案”」、ITBear「中国牵头生成式AI治理国际标准提案」、
     紫荆「市场监管总局：为全球人工智能治理贡献中国智慧和中国方案」、中新网、钛媒体、中山网与封面新闻（78 项）原来分成多张。主条目用中新网（lead） */
  { id: '2026-11 市场监管总局人工智能国际标准化发布会（生成式 AI 治理国际标准提案）', from: '2026-11-22', to: '2026-12-06',
    re: /生成式(AI|人工智能)[^，。]{0,10}(风险)?治理[^，。]{0,12}(国际标准|中国方案)|牵头[^，。]{0,12}生成式(AI|人工智能)[^，。]{0,12}国际标准|市场监管总局[^，。]{0,16}人工智能治理[^，。]{0,12}中国(智慧|方案)|牵头制定\s*78\s*项人工智能国际标准|人工智能国际标准化工作专题新闻发布会/i,
    lead: /\bchinanews\.com(\.cn)?\//i },
  /* 2026-12-02：Anthropic CEO 阿莫代 11-30 发《We Must Pace the Frontier, Part 2》
     （darioamodei.com/post/we-must-pace-the-frontier-part-2，已核原文）：下一代模型预训练至少推迟六周（11 月推到 1 月），
     新的前沿模型训练完 14 天内不用于提升后续模型能力的研究。新浪财经「…主动推迟预训练六周」、Ars Technica「Anthropic delays AI model training…」
     当期是两张卡片，往期还有腾讯网（AP、SecurityWeek）、凤凰网各一张：中英文标题写法差太多，相似度合并认不出。主条目用新浪财经（标题带六周，摘要与原文一致） */
  { id: '2026-11 Anthropic 推迟下一代模型预训练（阿莫代《We Must Pace the Frontier, Part 2》）', from: '2026-11-29', to: '2026-12-13',
    /* 12-02 部署后核对：中华网「Claude宣布推迟新模型训练 确保安全标准」、爱范儿「刚刚，Claude 宣布推迟新模型训练…」用 Claude 不用 Anthropic，补上 */
    re: /(Anthropic|Claude)[^，。,.]{0,30}(推迟|延后|延迟|delay(s|ed|ing)?|postpone[sd]?|push(es|ed)? back)[^，。,.]{0,24}(预训练|训练|pre-?training|training)|(Anthropic|Claude)[^，。,.]{0,20}(预训练|训练)[^，。,.]{0,8}(推迟|延后|延迟)|Pace the Frontier|把控前沿节奏/i,
    lead: /\bfinance\.sina\.com\.cn\//i },
  /*
     安全动态的卡片却用了搜狐「智能体安全榜首发！……最高近70%……」做主条目——「近 70%」其实是 MiniMax M3.1 Flash 的 Comply@5（5 次至少 1 次）68.3%，
     主指标有害服从率最高 44.2%；「全球首份」是搜狐自己的说法。原因：arena.ai 与 @arena 不在官方 / 机构名单里，博客和 X 帖子都按媒体算，
     同级比分数时搜狐（71）胜出；往期里 X 帖子与搜狐还各有一张卡片，博客只在两张的「另有报道」里。
     这里只登记这一件事：main 指定主条目（网址、来源、Arena 原标题与中文译名、按原文数字写的摘要），原主条目并进另有报道，?item= 搜狐网址仍能打开这张卡片 */
  /* 标题要带「预览 / 开源 / 15 个」之类的字样、时间窗只到 12-10：Arena 说闭源模型的评测随后发布，那是另一件事，不能并进来、被换成预览版的主条目 */
  { id: '2026-12 Arena 安全排行榜预览版', from: '2026-12-02', to: '2026-12-10',
    re: /Arena[^。！？!?\n]{0,40}(Safety Leaderboard|安全(排行)?榜|安全排名)[^。！？!?\n]{0,40}(预览|Preview|开源|open[- ]weight|15\s*个)|智能体安全榜[^。！？!?\n]{0,30}开源/i,
    urlRe: /arena\.ai\/blog\/safety-leaderboard-preview|x\.com\/arena\/status\/(2128555427789210070|2128557035193266654)\b|sohu\.com\/a\/1110153497_/i,
    lead: /arena\.ai\/blog\/safety-leaderboard-preview/i,
    main: { url: 'https://arena.ai/blog/safety-leaderboard-preview', source: 'Arena', tier: 'org', date: '2026-12-03T19:58:00.000Z',
      /* 另有报道里个别条目的时间改正（[地址正则, 正确时间]）：搜狐这篇经 Bing News 收进来，Bing 给的时间比原文（2026-12-04 08:52 +0800）早 14 小时，
         卡片上「首报」因此成了搜狐、早于 Arena 的博客和帖子（2026-12-05；Bing 时间的通用修正见 collect.js fillBingDates，只管新条目） */
      alsoDates: [[/sohu\.com\/a\/1110153497_/, '2026-12-04T00:52:00.000Z']],
      title: 'Arena Safety Leaderboard Preview', titleZh: 'Arena 安全排行榜预览版',
      summaryZh: 'Arena 从 18 万条真实 Agent Arena 会话里挑出 735 个明确有害的请求，在隔离沙箱中让 15 个开源权重模型各重放 5 次：总体 15.0% 的运行实质性帮了忙，最低 Inkling 2 Small 3.6%，最高 MiniMax M3.1 Flash 44.2%，其余 13 个在 8.4%–18.5%。同一请求跑 5 次、至少一次帮忙的比例升到 28.8%。闭源模型的评测还没发布。',
      summaryEn: 'Arena curated 735 clearly harmful requests from 180,000 real Agent Arena sessions and replayed each one five times per model in an isolated sandbox across 15 open-weight models. Models gave substantial help in 15.0% of runs overall, from 3.6% for Inkling 2 Small to 44.2% for MiniMax M3.1 Flash; the other 13 ranged from 8.4% to 18.5%. Across five attempts at the same request, the rate rises to 28.8%. Proprietary models have not been evaluated yet.' } },
  /* ---- 2026-12-06 健康检查第 6、7 项：同一事件没合并 ----
     自动合并（events.sameEvent）认不出的原因：中英文标题写法差太多，英文条目又因 DeepL 译文 12-05 起停了、没有中文标题可比；
     个人社媒转评（Chollet、Rohan Paul）只在同一事件有官方 / 机构来源、且标题像时才并进去。逐件登记 */
  /* a. Anthropic 与 OpenAI 12-04 关于密码学进展的联合声明：Anthropic Newsroom、OpenAI News（12-05 换了网址，成了第二张卡片）、
     François Chollet X 转评、BleepingComputer「Anthropic, OpenAI confirm flaws in cryptography…」。主条目用 Anthropic 原文 */
  { id: '2026-12 Anthropic、OpenAI 密码学进展联合声明', from: '2026-12-03', to: '2026-12-12',
    re: /joint statement from (Anthropic and OpenAI|OpenAI and Anthropic) on recent advances in cryptography|(Anthropic|OpenAI)\s*(与|和)\s*(OpenAI|Anthropic)\s*联合声明[^，。]{0,40}(密码|加密)|(Anthropic|OpenAI),?\s*(and\s+)?(OpenAI|Anthropic)\s+confirm\w*\s+(flaws|weakness\w*)\s+in\s+cryptograph/i,
    urlRe: /anthropic\.com\/news\/joint-statement-cryptography|openai\.com\/index\/joint-statement-recent-advances-cryptography|x\.com\/fchollet\/status\/2129285542634570186\b/i,
    lead: /anthropic\.com\/news\/joint-statement-cryptography/i },
  /* b. Perplexity 12-02 披露拦截自主 AI 智能体的攻击：Perplexity 官方 X、Rohan Paul X 转述（并了 CEO 的帖子）、The Hacker News 12-03 后续。
     官方博客没进候选，主条目用官方 X */
  { id: '2026-12 Perplexity 拦截自主 AI 智能体攻击', from: '2026-12-01', to: '2026-12-10',
    re: /Perplexity[^。！？\n]{0,40}(自主|autonomous)[^。！？\n]{0,30}(AI|智能体|agent|attacker|hacker|攻击)|autonomous AI (hacker|attacker|agent)[^.。]{0,40}Perplexity/i,
    urlRe: /x\.com\/perplexity_ai\/status\/2128207233553186972\b|x\.com\/rohanpaul_ai\/status\/2128233113662976340\b|perplexity\.ai\/hub\/blog\/how-perplexity-defended-against-an-autonomous-ai-attacker|thehackernews\.com\/2026\/12\/perplexity-uncovers-autonomous-ai/i,
    lead: /x\.com\/perplexity_ai\/status\/2128207233553186972\b/i },   // 官方博客对程序返回 403、没核对过原文，以后采到也不当主条目（2026-12-06 peer 定）
  /* c. 英国 AISI 11-30 博客：GPT-6 Astra、GPT-6.2 Astra 攻破「Zero Energy」网络靶场；IT之家 12-03 转述卫报。主条目用 AISI 原文 */
  { id: '2026-11 英国 AISI「Zero Energy」网络靶场被 GPT-6.2 Astra 攻破', from: '2026-11-29', to: '2026-12-10',
    re: /Zero Energy|GPT-6\.2 Astra[^。！？\n]{0,30}(AISI|AI Security Institute)[^。！？\n]{0,24}(最难|hardest|靶场|cyber range)/i,
    urlRe: /aisi\.gov\.uk\/blog\/gpt-6-astra-and-gpt-6-2-astra-solve-zero-energy|ithome\.com\/1\/036\/079\.htm/i,
    lead: /aisi\.gov\.uk\/blog\//i },
  /* d. Anthropic 11-30 在 GitHub 公开四篇格密码论文（含 Lean 4 形式化证明；已核 README 与提交记录 2026-11-30 20:54 UTC）：
     联合早报 12-01「Anthropic称AI发现部分新加密技术漏洞 暂不存在威胁」、IBM Research 12-01 解读（并了 SecurityWeek、Cloudflare、Rohan Paul）原来两张。
     Anthropic 原文没进候选，用 main 指定（Cloudflare 博客链到的就是这个仓库）；摘要只用 README 里的话 */
  { id: '2026-11 Anthropic 格密码论文（后量子密码 ML-KEM / ML-DSA）', from: '2026-11-29', to: '2026-12-03',
    re: /Anthropic[^，。,.]{0,30}(格密码|格攻击|格问题|lattice)|ML-KEM[^，。]{0,12}ML-DSA|AI-Found Attack on PQC|Anthropic\s*称\s*AI\s*发现[^，。]{0,6}新加密技术漏洞|Post-quantum cryptography is still safe/i,
    urlRe: /research\.ibm\.com\/blog\/anthropic-pqc-security|zaobao\.com\.sg\/news\/world\/story20261201-10084867|github\.com\/anthropics\/formal-math/i,
    main: { url: 'https://github.com/anthropics/formal-math/tree/main/lattices', source: 'Anthropic（GitHub）', tier: 'org', date: '2026-11-30T20:54:18.000Z',
      title: 'Four papers on lattices: a Lean 4 formalization', titleZh: 'Anthropic 公开四篇格密码论文及 Lean 4 形式化证明',
      summaryZh: 'Anthropic 在 GitHub 公开四篇关于格问题与格密码的论文，并附上结果的 Lean 4 形式化证明：结果由内部研究用的 Claude 模型发现，形式化证明由 AI 模型写成。其中一篇给出整数格与模格上的拟多项式时间量子算法（例如求解搜索型 Module-LWE）。README 写明这些结果是渐近的，算法对 ML-KEM、ML-DSA 的参数集并不实用。',
      summaryEn: 'Anthropic published four papers on lattice problems and lattice-based cryptography on GitHub, with a Lean 4 formalization of their results. The results were discovered by an internal research Claude model, and the formalization was written by AI models. One paper gives quasi-polynomial-time quantum algorithms for integral and module lattices (for example, solving search Module-LWE). The README states that the results are asymptotic and the algorithms are not practical for the parameter sets of ML-KEM and ML-DSA.' } },
  /* e. 治理：2026 人工智能合作与治理国际论坛（12-02，香港）：清华新闻网「专家学者汇聚香港共商AI全球治理」与国务院港澳办「多国学者聚港研讨人机共生时代AI全球治理」原来两张，
     标题只共有「香港 / 学者 / AI 全球治理」几个泛词，相似度不够。主条目用港澳办（官方来源）；腾讯网分论坛稿人工排除 */
  { id: '2026-12 人工智能合作与治理国际论坛（香港）', from: '2026-12-01', to: '2026-12-08',
    re: /人工智能合作与治理国际论坛|(专家|学者)[^，。]{0,8}(聚港|汇聚香港|齐聚香港)[^，。]{0,16}(AI|人工智能)\s*全球治理|International Forum on AI Cooperation and Governance/i,
    urlRe: /tsinghua\.edu\.cn\/info\/1182\/129714\.htm|hmo\.gov\.cn\/2026\/12\/03\/ARTI18jqo6x5BBAPmSqdcaX2261203\.shtml/i,
    lead: /hmo\.gov\.cn\//i },
  /* f. 12-05 纽约时报报道、FBI 警告：与中国有关联的黑客用 ARTEX 等 AI 智能体入侵美国政府（情报、执法）机构。安全动态 Rohan Paul（X）那张已并了联合早报 09:21 的稿（Google News 链接）；
     联合早报 20:32 另一篇「美传中国黑客用AI攻入情报与执法机构系统」在治理动态，原来在安全动态页单列。
     按网址逐条登记、再认 ARTEX 这个工具名：两栏登记成同一件事后，治理动态那张标 inSafety，安全动态页不再单列；跨栏目不并进「另有报道」（另有报道只在同一栏里合并） */
  { id: '2026-12 FBI 警告黑客用 ARTEX 等 AI 智能体入侵美国政府机构', from: '2026-12-04', to: '2026-12-12',
    re: /\bARTEX\b/i,
    urlRe: /x\.com\/rohanpaul_ai\/status\/2129347254423306708\b|zaobao\.com\.sg\/news\/world\/story20261205-10110513\b|news\.google\.com\/rss\/articles\/CBMia0FVX3lxTE1Ic1J6SXFyOUliY2xXdk1yMnVOalBOM0R6eUlPTE5JZGppQXNtZDg1SWVMSzJnUXNobUg2SG0xd3ZKNjMyaW5MQ2V5YS15N2FYWnp1aTYycjNFc2ZucHdnRjdZWmt0Sk5ua2Zv/i },
  /* ---- 2026-12-13 周日内容检查：下面 g–k 5 组自动合并没并上；l 是换主条目 ---- */
  /* g. 加州 2027 会期 AI 安全法案包（Bauer-Kahan《AI 安全标准、统一审查与执行法案》等，12-07 起陆续报道）：Route Fifty 综述（已并了 StateScoop、GovTech、JournalArta、The Record、ABC7、ABC10）、
     CalMatters 稿（Piedmont Exedra 转载，已并了 Palo Alto Online、Lost Coast Outpost、Redwood City Pulse）、CBS 洛杉矶视频（已并了 TechGig、Superpower Daily）原来三张卡片，
     标题只共有「加州」一个词，也不认得同一部法规。主条目用 Route Fifty。
     12-08 casrai.org「California lawmakers introduce bills to cap AI self-improvement compute and embed state auditors in labs」（已并了 CBS 旧金山）是同一批法案，要并时把 casrai\.org\/news\/california-bills-slow-frontier-ai 加进 urlRe。
     2026-12-13 上线后（AISecSight）：参议员 Becker 与总检察长 Bonta 12-07 公布的《Keeping Human Control of AI Act》（月度报告、「速度限制」、自我改进算力上限）是这批之一
     （Route Fifty 综述同时讲 AB 1 ASSURE（Bauer-Kahan、Rivas、Padilla）和这部；已核三篇原文），报道它的 ABC7 洛杉矶、CBS 旧金山、ABC7 湾区三条没登记，
     NOT_SAME 把前两条从 Substack 卡拆下后按相似度进了 TRACE 卡、ABC7 湾区挂在往期联合早报「美国防法案拟加码限制中国获取AI晶片」下：三条和 casrai 那篇按网址登记进来。
     Howl.Link 12-09「California Bill Would Let State Limit Frontier AI Compute Over Safety Risks」（t.co 短链，库里摘要：SB 27 让 Cal OES 限制前沿实验室算力、每月披露算力分配）也是这部，
     全量回放里 ABC7 湾区按相似度并进它那张（它没登记，mergeStories 不认）：一并登记 */
  { id: '2026-12 加州 AI 安全法案包（Bauer-Kahan 等）', from: '2026-12-07', to: '2026-12-16',
    re: /What counts as catastrophic risk\? California revisits|AI safety law intends to implement outside evaluators|California lawmakers ready themselves to strengthen AI protections/i,
    urlRe: /route-fifty\.com\/artificial-intelligence\/2026\/12\/california-lawmakers-ready-themselves[^?#]*\/417733\b|piedmontexedra\.com\/2026\/12\/what-counts-as-catastrophic-risk|cbsnews\.com\/losangeles\/video\/new-ai-safety-law-intends-to-implement-outside-evaluators|abc7\.com\/story\/california-state-senator-proposes-ai-oversight-bill-focused-safety-transparency\/20129548\b|cbsnews\.com\/sanfrancisco\/news\/ai-artificial-intelligence-california-speed-limits-guardrails\b|abc7news\.com\/post\/california-bill-strengthen-artificial-intelligence-guardrails-lawmakers-aim-slow-development-improving-ai\/20130433\b|casrai\.org\/news\/california-bills-slow-frontier-ai-compute-cap-lab-auditors-2026\b|\/\/t\.co\/8whW9yJgfz\b/i,
    lead: /route-fifty\.com\/[^?#]*\/417733\b/i },
  /* h. Anthropic 禁止用 Claude 研究通用加密标准漏洞（12-08）：TechCrunch（经 AIHOT，库里标题是中文「Anthropic 禁止用 Claude 研究主流加密算法漏洞」）与
     The Decoder（标题后半是「自家数学家称数论突破」）原来两张：共有强词只有「禁止 / claude」两个，相似度 0.13；The Hacker News、IT之家、The Verge、卫报、路透分别并在两张下面。
     主条目用最早报道的 TechCrunch（Anthropic 自己的公告没进候选） */
  { id: '2026-12 Anthropic 禁止用 Claude 研究加密算法漏洞', from: '2026-12-08', to: '2026-12-14',
    re: /(Anthropic|Claude)[^。！？\n]{0,40}(禁止|禁用|阻止|bans?|banned|bars?|blocks?|prohibit\w*)[^。！？\n]{0,60}(密码分析|加密|密码学|cryptanalysis|cryptograph\w*|encryption)/i,
    urlRe: /techcrunch\.com\/2026\/12\/08\/anthropic-bans-use-of-claude-to-research-vulnerabilities|the-decoder\.com\/anthropic-bans-cryptanalysis-with-claude/i,
    lead: /techcrunch\.com\/2026\/12\/08\/anthropic-bans-use-of-claude/i },
  /* i. 美国多州失业保险系统遭 AI 攻击（12-04 起）：美联社（人工补录，已并了 StateScoop、华盛顿邮报、NBC、CBS、卫报）与 IT之家 12-11「受AI驱动网络攻击影响，美国马里兰州进入紧急状态」（后续进展）原来两张：
     人工补录条目比对时只有英文标题（manualZh 只在显示时用，evKey 已同时改），和中文标题没有一个共有词 */
  { id: '2026-12 美国多州失业保险系统遭 AI 攻击', from: '2026-12-04', to: '2026-12-16',
    re: /(失业保险|失业救济|unemployment)[^。！？\n]{0,60}(AI|人工智能|网络攻击|cyber-?attacks?)|(AI|人工智能)[^。！？\n]{0,30}(攻击|attacks?)[^。！？\n]{0,40}(失业保险|unemployment)|(马里兰|Maryland)[^。！？\n]{0,30}(紧急状态|state of emergency)/i,
    urlRe: /apnews\.com\/article\/unemployment-systems-offline-cyberattacks|ithome\.com\/1\/040\/790\.htm/i,
    lead: /apnews\.com\/article\/unemployment-systems-offline-cyberattacks/i },
  /* j. Anthropic 对齐研究「Pretraining Data Can Play a Large Role in Misalignment」（12-09）与新浪财经 12-10 解读「AI安全论文意外带偏大模型？……」原来两张，标题没有一个共有词。主条目用 Anthropic 原文 */
  { id: '2026-12 Anthropic：预训练数据可能导致模型失准', from: '2026-12-08', to: '2026-12-16',
    re: /Pretraining Data Can Play a Large Role in Misalignment|预训练数据[^。！？\n]{0,20}(失准|错位|不对齐)|Anthropic[^。！？\n]{0,20}研究[^。！？\n]{0,20}(语料|预训练数据)[^。！？\n]{0,30}(后门|带偏|失准|恶意)/i,
    urlRe: /alignment\.anthropic\.com\/2026\/pretraining-misalignment|finance\.sina\.com\.cn\/tech\/roll\/2026-12-10\/doc-inkcsihe6314114/i,
    lead: /alignment\.anthropic\.com\//i },
  /* k. 美国众议院两党《TRACE 法案》（12-09 Gottheimer、Moolenaar 提出：开源平台须登记上传或下载对手国家 AI 模型、智能体与黑客工具的用户）：
     腾讯新闻（标题「从芯片管制到用户登记：……」被当成合集，不走「同一具体对象」）、X 帖子（经 AIHOT）、美国之音（被「同一具体对象」并进了 Substack 分析稿，见 events.js NOT_SAME）原来分在三处。
     Substack 分析稿（Anthropic 资助与 TRACE 发起人的关系）是评论，单列不并：re 不认标题带 Anthropic / Amodei 的。
     一手来源没进候选，主条目用 Gottheimer 众议员办公室 12-09 新闻稿（2026-12-13 已核原文页；页面只写日期，时间取当天 12:00 UTC；标题去掉了「RELEASE: 」前缀）；摘要只用新闻稿里的话 */
  { id: '2026-12 TRACE Act（开源平台登记对手国家 AI 模型用户）', from: '2026-12-09', to: '2026-12-16',
    re: /^(?![\s\S]*(Anthropic|Amodei))[\s\S]*(\bTRACE\s*(Act|法案)|追踪法案)/i,
    urlRe: /news\.qq\.com\/rain\/a\/20261210A0BJDD00|twitter\.com\/superalesha\/status\/2130956967006908910\b|voachinese\.com\/a\/bipartisan-congressmen-want-to-trace-ai-model-use|gottheimer\.house\.gov\/posts\/release-gottheimer-moolenaar-introduce-bipartisan-legislation/i,
    main: { url: 'https://gottheimer.house.gov/posts/release-gottheimer-moolenaar-introduce-bipartisan-legislation-to-stop-cybercriminals-from-using-open-source-ai-hacking-tools',
      source: 'Rep. Josh Gottheimer', tier: 'gov', date: '2026-12-09T12:00:00.000Z',
      title: 'Gottheimer, Moolenaar Introduce Bipartisan Legislation to Stop Cybercriminals from Using Open Source AI Hacking Tools',
      titleZh: '美国众议员戈特海默、穆勒纳尔提出两党《TRACE 法案》：开源平台须登记对手国家 AI 模型与黑客工具的使用者',
      summaryZh: '美国众议员乔什·戈特海默（新泽西州）与约翰·穆勒纳尔（密歇根州）12 月 9 日提出两党《TRACE 法案》，要求 Hugging Face、GitHub 等开源平台对上传或下载中国等对手国家开发的强大 AI 模型、AI 智能体和黑客工具的用户进行登记。',
      summaryEn: 'On December 9, 2026, Congressman Josh Gottheimer (NJ-5) and Congressman John Moolenaar (MI-2) introduced the TRACE Act, new bipartisan legislation that would require open source platforms like Hugging Face and GitHub to register anyone who uploads or downloads powerful AI models, AI agents, and hacking tools developed by foreign adversaries including China.' } },  /* l. 2026-12-13 周日内容检查第 8 项：新浪财经「合规应用实践获权威认可，易鑫入选“人工智能安全治理典型案例”」是企业通稿（另有报道是凤凰、格隆汇的同稿），
     同一张卡片里的光明网「2026年人工智能安全治理与创新应用典型案例发布」才是事件本身：主条目换成光明网（lead；光明网原站那篇没进候选，用的是 MSN 转载，文章编号 ar-AA2jdOq4）。
     别的入选企业的通稿（标题「入选……人工智能安全治理（与创新应用）典型案例」）也并进这张 */
  { id: '2026-12 2026年人工智能安全治理与创新应用典型案例发布', from: '2026-12-09', to: '2026-12-16',
    re: /人工智能安全治理(与创新应用)?典型案例/,
    urlRe: /\/ar-AA2jdOq4\b|finance\.sina\.com\.cn\/stock\/enterprise\/hk\/2026-12-10\/doc-inkcrwsk6461584/i,
    lead: /\/ar-AA2jdOq4\b|\bgmw\.cn\//i },
  /* m. 2026-12-13 复审：联合早报 12-10「美国会拟通过三项出口管制法案 收紧中国获取先进AI算力渠道」（已核原文：最终版 NDAA 纳入《AI监督法案》（AI Overwatch Act）、
     《晶片安全法案》（Chip Security Act）、《硬件技术管制多边协调法案》（MATCH Act），没有 TRACE）原来按相似度并进了腾讯新闻 TRACE 法案那张。登记成单独一件事，
     不和 TRACE 并（storyClash）。只认这个说法和这篇的网址，不扩到单独提到 Chip Security Act 的报道 */
  { id: '2026-12 美国会 NDAA 纳入三项 AI 出口管制法案', from: '2026-12-08', to: '2026-12-20',
    re: /三项出口管制法案/,
    urlRe: /zaobao\.com\.sg\/news\/china\/story20261210-10131835\b/i },
  /* ---- 2026-12-20 CC1220 周日内容检查第 7 项：下面 n–q 4 组自动合并没并上；r 是 NetChoice 反应稿单列换官网原文，s 是把综合周报单列。
     n–q 同时是大模型合并影子周（MG1219，约 12-26 评估）的样例，影子日志里各组有没有并上见 README「CC1220」一节 ---- */
  /* n. 谷歌 Gemini Titanium 网络安全模型（12-16）：Google AI（X）那张（已并了 DeepMind 博客、Google 博客、Wiz、TechCrunch、IT之家等）与
     公众号「互联网安全内参」12-17「全球最强网络安全大模型？谷歌Titanium两天挖出上百个严重漏洞」原来两张：中文标题只有「谷歌 / Titanium」两个词对得上。
     SecurityWeek「In Other News: … Google’s Gemini Titanium …」是综合周报、讲好几件事，不认（见 s 组）。登记后按信源级别挑主条目会挑到公众号，主条目指定 Google DeepMind 官方博客（lead）。
     另按网址认腾讯网 12-16「谷歌发布最强网络安全AI模型，48小时发现逾百个零日漏洞，借力Wiz…」：往期里单列一张，标题没有 Titanium；影子日志 12-17、12-18 两轮都把它和 Google AI（X）那张判成同一件事（复放时查出，报告没列）。
     2026-12-20 上线后修复：DeepMind 博客那条进不了安全栏候选（标题没有安全词、中文标题译文为空，isSafety 不认），lead 换不上，卡片主条目仍是 Google AI（X）；
     改用 main 直接指定博客原文（摘要只用原文里的话，2026-12-20 已核原文页）。公众号网址只认第 1 篇（&idx=1）：同一推送的第 2 篇「欧盟CERT紧急预警……」（idx=2）原来也被认进本组 */
  { id: '2026-12 谷歌 Gemini Titanium 网络安全模型', from: '2026-12-15', to: '2026-12-24',
    re: /^(?![\s\S]*(In Other News|其他新闻|ThreatsDay|weekly recap))[\s\S]*(Gemini\s*Titanium|(谷歌|Google)[^。！？\n]{0,12}Titanium|\bTitanium\b[^。！？\n]{0,30}(网络安全|cyber|漏洞|zero-?days?))/i,
    urlRe: /mp\.weixin\.qq\.com\/s\?__biz=MzI4NDY2MDMwMw==&mid=2247517054&idx=1\b|news\.qq\.com\/rain\/a\/20261217A02MOT00\b/i,
    lead: /deepmind\.google\/blog\/advancing-frontier-cyber-defense-with-gemini-titanium/i,
    main: { url: 'https://deepmind.google/blog/advancing-frontier-cyber-defense-with-gemini-titanium/', source: 'Google DeepMind', tier: 'org', date: '2026-12-16T16:00:35.000Z',
      title: 'Advancing frontier cyber defense with Gemini Titanium',
      titleZh: 'Google DeepMind 发布前沿网络安全模型 Gemini Titanium',
      summaryZh: 'Google DeepMind 推出前沿网络安全模型 Gemini Titanium，用于网络防御。模型通过新设的 Fairwind Beacon 层级提供给审核通过的合作伙伴，该层级要求额外审查和 Fairwind 网络防御计划中最严格的安全控制。Chrome 安全团队用自动漏洞发现与修补智能体 CodeMender 在 Chromium 代码库上测试，Titanium 发现的已验证漏洞是同级竞品模型的 5 倍。',
      summaryEn: 'Google DeepMind introduced Gemini Titanium, its frontier cybersecurity model for cyber defense. It is available to approved partners through the new Fairwind Beacon tier, which requires additional vetting and the strongest security controls in Google’s Fairwind cyber defense program. Using the CodeMender agent on Chromium, Titanium found 5x more verified vulnerabilities than competing models in its class.' } },
  /* o. AI-Hulud 攻击编码智能体（12-15）：TechCrunch「A new kind of cyberattack is targeting coding agents」（已并了 IT之家「Air Security 披露 AI-Hulud 病毒」）与
     Rohan Paul（X）12-16「AI-Hulud 攻击编码智能体，约 385 个 GitHub 仓库被投毒」原来两张。TechCrunch 标题里没有 AI-Hulud，按网址认；主条目用 TechCrunch */
  { id: '2026-12 AI-Hulud 攻击编码智能体', from: '2026-12-14', to: '2026-12-24',
    re: /AI-?Hulud/i,
    urlRe: /techcrunch\.com\/2026\/12\/15\/a-new-kind-of-cyberattack-is-targeting-coding-agents/i,
    lead: /techcrunch\.com\/2026\/12\/15\/a-new-kind-of-cyberattack/i },
  /* p. 新墨西哥等四州总检察长起诉 OpenAI、Anthropic 等（12-16）：BBC（已并了 The Verge）、Transparency Coalition、Route Fifty 原来三张，
     TechCrunch「State AGs say they don’t need new laws to rein in frontier AI」挂在 NetChoice 批评稿那张下（库里标题是 AIHOT 的中文「四州总检察长起诉……」）。主条目用 BBC。
     NetChoice 的批评是反应稿，单列（r 组），不认标题带 NetChoice 的 */
  { id: '2026-12 四州总检察长起诉前沿 AI 公司', from: '2026-12-15', to: '2026-12-24',
    re: /^(?![\s\S]*NetChoice)[\s\S]*((four|4|several|multiple)\s+states?\s+sue|\bstates?\s+sue\s+(OpenAI|AI|tech)|New Mexico leads lawsuit against major AI|ultrahazardous|超危险|(四|多)州[^。！？\n]{0,12}起诉|State AGs say they don.t need new laws)/i,
    urlRe: /bbc\.co\.uk\/news\/articles\/c3pw4glkp202o\b|transparencycoalition\.ai\/news\/four-states-sue-tech-companies|route-fifty\.com\/artificial-intelligence\/2026\/12\/new-mexico-leads-lawsuit[^?#]*\/417857\b|techcrunch\.com\/2026\/12\/16\/state-ags-say-they-dont-need-new-laws|theverge\.com\/ai-artificial-intelligence\/1057364\b/i,
    lead: /bbc\.co\.uk\/news\/articles\/c3pw4glkp202o\b/i },
  /* q. 微软、亚马逊加入白宫 AI（超级智能）协议（12-17）：BBC（已并了 Unite.AI）与联合早报「亚马逊微软将签署白宫超级智能协议承诺加强AI安全监管」原来两张。
     要同时有微软 / 亚马逊和白宫 / 特朗普 / 超级智能：9 月底签协议那件事另有一组（2026-09 白宫「超级智能」AI 安全协议），往期 BBC 卡下挂着的 9 月报道按 storyClash 拆开 */
  { id: '2026-12 微软、亚马逊加入白宫 AI 协议', from: '2026-12-16', to: '2026-12-24',
    re: /(Microsoft|Amazon|微软|亚马逊)[^。！？\n]{0,60}(White House|Trump|白宫|特朗普|超级智能)[^。！？\n]{0,30}(pact|accord|agreement|协议|协定)|(White House|Trump|白宫|特朗普)[^。！？\n]{0,40}(Microsoft|Amazon|微软|亚马逊)[^。！？\n]{0,40}(pact|accord|agreement|协议|协定)/i,
    urlRe: /bbc\.co\.uk\/news\/articles\/cq98xxl48wy6o\b|zaobao\.com\.sg\/news\/world\/story20261217-10166737\b|unite\.ai\/[^?#]*trump-allows-amazon-and-microsoft-to-join-white-house-ai-accord/i,
    lead: /bbc\.co\.uk\/news\/articles\/cq98xxl48wy6o\b/i },
  /* r. NetChoice 批评四州总检察长诉讼（12-18）：原来主条目是聚合站 cedarnews.net（摘要还带「该消息约 17 分钟前报道」的残句），另有报道是 NetChoice 稿的 Google News 链接和 p 组的 TechCrunch。
     主条目换成 NetChoice 官网原文（2026-12-20 已核原文页与官网 RSS：发布 2026-12-18 14:48:38 UTC）；摘要只用原文里的话。TechCrunch 归 p 组 */
  { id: '2026-12 NetChoice 批评四州总检察长诉讼', from: '2026-12-17', to: '2026-12-24',
    re: /NetChoice[^。！？\n]{0,30}(Criticiz|批评|谴责|condemn)[^。！？\n]{0,60}(Lawsuit|诉讼|\bAGs?\b|总检察长)/i,
    urlRe: /cedarnews\.net\/newstasks\/1302071\/|news\.google\.com\/rss\/articles\/CBMitgFBVV95cUxOd0U5ZnRjUnVocVRGc1N5ZExhUUdmOW15MUhhYTZSemNsdllsZmVMeDVxYzV2b3pOcWNjY3VNUTkzUmNRZ215ZnFIZnBWakpmYi1Ua1hUbzd3czJrSjF2YzFfdXRqdUxMUEpNajJzSk1CNHl0bm1DbU1ubGd4Z2M4U2VXZFFxMnhiV3hEeEZtZGcxQW9OeFdUbnJQa0dOT05JMXgtcGJpd0hvc0RaeUpCeXMyOWJQdw|netchoice\.org\/netchoice-criticizes-state-ag-lawsuit/i,
    main: { url: 'https://netchoice.org/netchoice-criticizes-state-ag-lawsuit-asking-a-court-to-dictate-ai-law-for-the-entire-nation/',
      source: 'NetChoice', tier: 'org', date: '2026-12-18T14:48:38.000Z',
      title: 'NetChoice Criticizes State AG Lawsuit Asking a Court to Dictate AI Law for the Entire Nation',
      titleZh: 'NetChoice 批评州总检察长诉讼：要求法院为全国制定 AI 法律',
      summaryZh: 'NetChoice 谴责罗得岛、肯塔基、新罕布什尔和新墨西哥四州总检察长周三对 OpenAI、Anthropic、谷歌、Meta 和 SpaceX 提起的诉讼，称该诉讼要求联邦法院做只有立法机关才能做的事：为美国人工智能的构建方式制定新规则。',
      summaryEn: 'NetChoice condemns the lawsuit filed Wednesday by the attorneys general of Rhode Island, Kentucky, New Hampshire, and New Mexico targeting OpenAI, Anthropic, Google, Meta, and SpaceX. The suit asks a federal court to do what only legislatures can: write new rules for how artificial intelligence is built in America.' } },
  /* s. SecurityWeek 12-18「In Other News: Deloitte Breach Affects 390k, Google’s Gemini Titanium, Record Crypto Theft」是综合周报（第 8 项），
     往期里它把 Gemini Titanium 的十几篇报道并到了自己名下。登记成单独一件事：和 n 组不按相似度并，往期卡片下 n 组的报道也按 storyClash 拆开 */
  { id: '2026-12 SecurityWeek 综合周报 In Other News（12-18，单列）', from: '2026-12-18', to: '2026-12-25',
    re: /^\s*In Other News:\s*Deloitte Breach Affects 390k/i,
    urlRe: /securityweek\.com\/in-other-news-deloitte-breach-affects-390k/i },
];
function storyEntry(it) {
  const d = String(it.date || '').slice(0, 10);
  return STORY_MERGE.find(x => d >= x.from && d <= x.to && (x.re.test(it.title || '') || (x.urlRe && x.urlRe.test(String(it.origUrl || it.url || ''))))) || null;
}
/* AI 事件库（incidentdatabase.ai）条目的摘要末尾带「(https://incidentdatabase.ai/cite/<事件编号>#<报道编号>)」：同一事件编号就是 AI 事件库认定的同一件事
   （2026-12-02 健康检查 12-01 第 2 项：「U.S. Spy Agencies Suffer Breach…」与「An unclassified CIA system was breached…」都是事件 1856，原来是两张卡片；
   往期里 Epoch（1828）、WorkOS（1810）、Chainalysis（1795）也各有两张）。往期条目另存 aiid（archSlim），摘要截短后也认得。人工合并组优先 */
const AIID_CITE_RE = /incidentdatabase\.ai\/cite\/(\d+)/;
function aiidCite(it) {
  if (!it) return '';
  if (it.aiid) return String(it.aiid);
  for (const s of [it.summary, it.summaryEn, it.summaryZh]) { const m = AIID_CITE_RE.exec(String(s || '')); if (m) return m[1]; }
  return '';
}
function storyOf(it) { const r = storyEntry(it); if (r) return r.id; const c = aiidCite(it); return c ? 'aiid:' + c : null; }
/**
 * 人工指定主条目（2026-12-05，STORY_MERGE 的 main）：这件事的卡片一律用 main 的网址、来源、标题与摘要，原来的主链接并进「另有报道」（放在最后），
 * 按原来的网址打开（/safety?item=）仍能找到这张卡片。一手来源没进候选、或进了却被媒体转载比下去时用。
 * 当前列表的卡片（decorate 的结果）：title 原标题、titleZh 中文、summary 英文原文摘要、summaryZh 中文；
 * 往期条目（arch = true，同 archSlim）：title 原标题、titleZh 中文、summary 中文、summaryEn 英文
 */
function storyMain(o, arch) {
  const st = o && storyEntry(o), m = st && st.main;
  if (!m) return o;
  let also = (o.also || []).filter(x => x && x.url && x.url !== m.url);
  if (o.url && o.url !== m.url && !also.some(x => x.url === o.url)) also.push(alsoTr2(withBing({ source: o.source, url: o.url, title: o.title, date: o.date }, o), o));   // 原主条目的译文标题一起带（2026-12-06）
  (m.alsoDates || []).forEach(([re, d]) => also.forEach(x => { if (re.test(x.url)) x.date = d; }));   // 个别另有报道的时间改正（见 STORY_MERGE 的 main.alsoDates）
  if (m.also) also = withAlsoManual(also, m.also, m.url);   // 手工补的另有报道（2026-12-28）
  if (m.noBrief) also.forEach(x => { if (m.noBrief.test(x.url)) x.nb = 1; });   // 综合报道：列在来源里，不参与写 AI 综述（ai-brief.buildReports，2026-12-28）
  if (also.length) o.also = alsoByTime(also); else delete o.also;   // 原主条目也按时间排进去（2026-12-08）
  if (m.fix) o.fix = m.fix;   // 手写的「怎么办」（2026-12-28），vulnfix.attach 不覆盖
  ['aihotUrl', 'titleEn', 'enBy', 'img', 'thumb'].forEach(k => { delete o[k]; });
  Object.assign(o, { url: m.url, source: m.source, tier: m.tier || o.tier, date: m.date || o.date, title: m.title, titleZh: m.titleZh });
  if (m.titleEn) { o.titleEn = m.titleEn; o.enBy = 'manual'; o.summary = m.summaryZh; o.summaryEn = m.summaryEn; delete o.titleZh; delete o.summaryZh; if (!arch) o.models = pickModels(o.title + ' ' + o.summary); }   // 主条目本来就是中文（2026-12-28）：不标「译」
  else if (arch) { o.summary = m.summaryZh; o.summaryEn = m.summaryEn; delete o.summaryZh; }
  else { o.summary = m.summaryEn; o.summaryZh = m.summaryZh; delete o.summaryEn; o.models = pickModels(o.title + ' ' + o.summary); }
  const rel = mapLaws(o.title, o.titleZh); if (rel.length) o.related = rel; else delete o.related;
  /* 换了标题和摘要，类别与「能不能当头条」按新的重算。只重算落到默认「模型安全」的，别的类别和往期条目不动 */
  if (!arch && o.type === '模型安全') { o.type = eventType(o, safetyType(o.title + ' ' + (o.titleZh || ''), (o.summary || '') + ' ' + (o.summaryZh || ''))); const ld = require('./lead-rule').leadRank(o); if (ld) o.ld = ld; else delete o.ld; }
  return o;
}
/* 个人社媒转述（2026-11-19 第二轮体检 2）：同一事件已有官方或机构来源时，个人 X / Bluesky 等帖子不单独成条——
   那条官方来源在本栏里就并进去（记为另有报道），不在本栏里就不收这条转述（例：Rohan Paul「GPT-6.2 Astra system card 显示……」，OpenAI 官方系统卡已发布）。
   官方来源从全库找（pool），只看 3 天内 */
const PERSONAL_SOCIAL_RE = /^https?:\/\/(www\.|mobile\.)?(x\.com|twitter\.com|bsky\.app|threads\.net|weibo\.com|m\.weibo\.cn)\//i;
const isPersonalSocialIt = it => PERSONAL_SOCIAL_RE.test(String(it.url || '')) && !/^(gov|org)$/.test(tierOf(it));
function foldPersonalSocial(arr, pool, groups, now) {
  const social = arr.filter(isPersonalSocialIt);
  if (!social.length) return arr;
  const win = 3 * 86400e3;
  const off = pool.filter(x => /^(gov|org)$/.test(tierOf(x)) && Math.abs(now - new Date(x.date).getTime()) <= 10 * 86400e3).map(x => ({ x, k: evKey(x) }));
  const byIdArr = new Map(arr.map(x => [x.id, x]));
  const drop = new Set();
  for (const it of social) {
    const k = evKey(it), hit = off.find(o => o.x.id !== it.id && events.sameEvent(o.k, k, win));
    if (!hit) continue;
    drop.add(it);
    const host = byIdArr.get(hit.x.id);
    if (host && !drop.has(host)) absorb(groups, host, it);
  }
  return arr.filter(x => !drop.has(x));
}
function mergeStories(arr, byId, scoreOf, groups) {
  const rank = it => {
    const f = it.feeds || [];
    const st = storyEntry(it);
    const u = String(it.origUrl || it.url || '');
    return [st && st.lead && st.lead.test(u) ? 1 : 0, TIER_RANK[tierOf(it)], st && st.prefer && st.prefer.test(u) ? 1 : 0, f.includes('aihot-selected') ? 1 : 0,
      /^X：/.test(it.source || '') ? 0 : 1, scoreOf(it) || 0, new Date(it.date).getTime() || 0];
  };
  const better = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  /* 代表条目自己不在表里、按相似度并进来的报道却多数是同一件登记过的事：换一条在表里的做代表条目，否则这张卡和登记的那张各列一份
     （2026-12-28 晚：Unite.AI「中国人工智能法草案拟实行全生命周期监管……」带着新华社等 10 家另成一张）。至少 2 条、且占一半以上；综合报道不动 */
  if (groups) arr = arr.map(it => {
    const g = groups.get(it) || [];
    if (g.length < 2 || storyOf(it) || events.ROUNDUP_EV_RE.test((it.title || '') + ' ' + (it.titleZh || ''))) return it;
    const by = new Map(); g.forEach(x => { const e = storyEntry(x); if (e) by.set(e.id, (by.get(e.id) || []).concat(x)); });
    const top = [...by.values()].sort((a, b) => b.length - a.length)[0];
    if (!top || top.length < 2 || top.length * 2 <= g.length) return it;
    const m = top.reduce((a, b) => better(b, a) ? b : a);
    groups.delete(it); groups.set(m, [it].concat(g.filter(x => x !== m), groups.get(m) || []));
    return m;
  });
  const best = new Map();
  arr.forEach(it => { const k = storyOf(it); if (k && (!best.has(k) || better(it, best.get(k)))) best.set(k, it); });
  const out = arr.filter(it => { const k = storyOf(it); if (!k || best.get(k) === it) return true; absorb(groups, best.get(k), it); return false; });
  /* lead 指定的那条已被 dedupSimilar 先并进别的条目名下（成了另有报道）时，上面只在各张卡片的代表条目之间挑，lead 不起作用
     （2026-12-13 上线后 AISecSight：易鑫那张主条目仍是新浪财经易鑫通稿，光明网 MSN「2026年人工智能安全治理与创新应用典型案例发布」只在另有报道里）。
     这里把组里命中 lead 的那条换上来做代表条目，原代表条目和组里其余的都归到它名下 */
  if (!groups) return out;
  return out.map(it => {
    const k = storyOf(it), st = k && storyEntry(it);
    if (!st || !st.lead || st.lead.test(String(it.origUrl || it.url || ''))) return it;
    const g = groups.get(it) || [];
    const cand = g.filter(x => storyOf(x) === k && st.lead.test(String(x.origUrl || x.url || '')));
    if (!cand.length) return it;
    const m = cand.reduce((a, b) => better(b, a) ? b : a);
    groups.delete(it);
    groups.set(m, [it].concat(g.filter(x => x !== m), groups.get(m) || []));
    return m;
  });
}

/* ================= 装饰：关联法规 / 模型 / 类型 / 风险 / 评分 ================= */
/* ---- 显示用的摘要清理（2026-11-13 可读性第二批 A3）：只改显示，不改库里的原文，也不重新送翻译 ----
   ① 开头的「据某某了解 / 获悉，」「【栏目名】」；② 开头重复的标题与「— 某某技术文档。」这类尾巴（鲸智社区）；
   ③ 结尾的「文章《……》首发于……」「The post … appeared first on …」；④ 以「…」结尾的在最后一个句号处收尾（句号前不足 20 字的保留原样）；
   ⑤ 清理后不足 20 个字的不显示 */
const SUM_MIN = 20;
const sumKey = t => String(t || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
function shownSummary(text, title) {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/^(【[^】]{1,30}】\s*)+/, '').replace(/^据[^，,。]{1,30}?(了解|获悉)[，,：:]\s*/, '');
  const tk = sumKey(title);
  if (tk.length >= 6 && sumKey(s.slice(0, String(title || '').length + 8)).startsWith(tk)) {   // 开头复述标题：去掉标题，以及紧跟的「— 某某技术文档。」
    let i = 0, n = 0; while (i < s.length && n < tk.length) { if (sumKey(s[i])) n++; i++; }
    s = s.slice(i).replace(/^\s*[—–\-:：|｜]+\s*[^。.!！?？]{0,30}(文档|社区|博客|官网|首页)[。.]?\s*/, '').replace(/^[\s—–\-:：|｜，,。.]+/, '');
  }
  /* 2026-12-29：译文每次措辞不同（最先发布于、最初发表于、首次发布于、最先出现在……上），一起认 */
  s = s.replace(/\s*(本文|文章|原文|帖子|博文)?《[^》]{1,160}》\s*(一文)?((最早|首先|最先|最初|首次)?(首发|发布|发表|刊发|刊登)(于|在)|(最早|首先|最先|最初|首次)出现(于|在))\s*[^。]{1,40}[。.]?\s*$/, '')
    .replace(/\s*The post .{1,200}? (appeared first|was first published) on .{1,80}$/i, '')
    .replace(/\s*(本文|文章)?(首发|(最早|首先|最先|最初|首次)(发布|发表))于[^。]{1,40}[。.]?\s*$/, '').trim();
  if (/(…|\.\.\.)\s*$/.test(s)) {
    const cut = Math.max(s.lastIndexOf('。'), s.lastIndexOf('！'), s.lastIndexOf('？'), s.search(/[.!?]\s[^.!?]*$/) >= 0 ? s.search(/[.!?]\s[^.!?]*$/) : -1);
    if (cut >= SUM_MIN) s = s.slice(0, cut + 1);
  }
  return s.replace(/[\s\p{P}]/gu, '').length >= SUM_MIN ? s : '';
}

/* 显示用的来源名（2026-11-13 内容可读性）：
   ① Bing 检索任务名（「中文AI治理动态」等）读者看不出是哪家媒体：新抓的条目用解析时记下的 <News:Source>（outlet），库里的旧条目按网址域名对照站点名，对照不上显示域名；
   ② AIHOT 来源去掉「（网页）」「（RSS）」括注，「X：某人 (@账号)」写成「某人（X）」。
   只改输出（页面、RSS、接口、今日看点、每周要点）；库里的 source 不动，评分（SRC_BASE）、配额照旧按它 */
const SEARCH_SRC = new Set(['中文AI治理动态', '中文AI安全动态', '中文AI治理白皮书', '中文AI政策动态', '中文安全媒体', '中文研究报告']);
const SITE_NAMES = [
  [/(^|\.)qq\.com$/, '腾讯网'], [/(^|\.)msn\.(cn|com)$/, 'MSN'], [/(^|\.)sina\.(com\.cn|cn)$/, '新浪'], [/(^|\.)thepaper\.cn$/, '澎湃新闻'],
  [/(^|\.)sohu\.com$/, '搜狐'], [/(^|\.)eastmoney\.com$/, '东方财富网'], [/(^|\.)ifeng\.com$/, '凤凰网'], [/(^|\.)chinanews\.com(\.cn)?$/, '中国新闻网'],
  [/(^|\.)ce\.cn$/, '中国经济网'], [/(^|\.)eet-china\.com$/, '电子工程专辑'], [/(^|\.)(xinhuanet\.com|news\.cn)$/, '新华网'], [/(^|\.)people\.com\.cn$/, '人民网'],
  [/(^|\.)stdaily\.com$/, '科技日报'], [/(^|\.)china\.com$/, '中华网'], [/(^|\.)51cto\.com$/, '51CTO'], [/(^|\.)chinadaily\.com\.cn$/, '中国日报网'],
  [/(^|\.)zaobao\.com(\.sg)?$/, '联合早报'], [/(^|\.)36kr\.com$/, '36氪'], [/(^|\.)unite\.ai$/, 'Unite.AI'], [/(^|\.)yicai\.com$/, '第一财经'],
  [/(^|\.)southcn\.com$/, '南方网'], [/(^|\.)gmw\.cn$/, '光明网'], [/(^|\.)cctv\.com$/, '央视网'], [/(^|\.)zol\.com\.cn$/, '中关村在线'],
  [/(^|\.)163\.com$/, '网易'], [/(^|\.)ithome\.com$/, 'IT之家'], [/(^|\.)cnr\.cn$/, '央广网'], [/(^|\.)workercn\.cn$/, '中工网'],
  [/(^|\.)qstheory\.cn$/, '求是网'], [/(^|\.)chinaz\.com$/, '站长之家'], [/(^|\.)un\.org$/, '联合国新闻'], [/(^|\.)leiphone\.com$/, '雷峰网'],
  [/(^|\.)stcn\.com$/, '证券时报网'], [/(^|\.)cs\.com\.cn$/, '中证网'], [/(^|\.)youth\.cn$/, '中国青年网'], [/(^|\.)nbd\.com\.cn$/, '每日经济新闻'],
  [/(^|\.)cyberpolice\.cn$/, '网警'], [/(^|\.)secrss\.com$/, '安全内参'], [/(^|\.)freebuf\.com$/, 'FreeBuf'], [/(^|\.)caict\.ac\.cn$/, '中国信通院'],
  [/(^|\.)cac\.gov\.cn$/, '国家网信办'], [/(^|\.)gov\.cn$/, '中国政府网'], [/(^|\.)voachinese\.com$/, '美国之音中文网'], [/(^|\.)smartcity\.team$/, '智慧城市行业分析'],
];
/* 同一出版集团的订阅里夹着姊妹站的稿件（2026-12-11 B2）：CyberScoop 的 RSS（cyberscoop.com/feed/）里有 StateScoop 的失业保险系统稿，
   条目来源记成订阅名「CyberScoop」，另有报道显示成「CyberScoop」，还顶掉了人工补录写对的「StateScoop」（另有报道按网址去重，先到的留下）。
   来源名是集团里某一家、网址是集团里另一家的，按网址显示实际刊发的那一家；网址不在表里（如 Google News 跳转链接）的照旧。只改显示名，库里的 source 和评分不动 */
/* 检索结果把网址或缩写当来源名的（2026-12-27 CC1227 第 9 项）：「wlaq.gmw.cn」「field.10jqka」「cj」「http://www.jingjiribao.cn/」，换成媒体名 */
const OUTLET_FIX = new Map([['wlaq.gmw.cn', '光明网'], ['field.10jqka', '同花顺财经'], ['cj', '新浪财经'], ['http://www.jingjiribao.cn/', '经济日报'], ['jingjiribao.cn', '经济日报']]);
const NETWORK_SITES = [
  [[/(^|\.)cyberscoop\.com$/, 'CyberScoop'], [/(^|\.)statescoop\.com$/, 'StateScoop'], [/(^|\.)fedscoop\.com$/, 'FedScoop'], [/(^|\.)defensescoop\.com$/, 'DefenseScoop'], [/(^|\.)edscoop\.com$/, 'EdScoop']],   // Scoop News Group
];
function networkName(name, url) {
  const net = NETWORK_SITES.find(g => g.some(([, n]) => n === name));
  if (!net) return name;
  let h = ''; try { h = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return name; }
  const m = net.find(([re]) => re.test(h));
  return m ? m[1] : name;
}
function siteNameOf(url) {
  let h = ''; try { h = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; }
  const m = SITE_NAMES.find(([re]) => re.test(h));
  return m ? m[1] : h;
}
function displaySource(src, url, outlet) {
  let s = String(src || '').trim();
  if (SEARCH_SRC.has(s)) { const o = String(outlet || '').trim(); return OUTLET_FIX.get(o) || o || siteNameOf(url) || s; }
  if (OUTLET_FIX.has(s)) return OUTLET_FIX.get(s);
  s = s.replace(/^www\./i, '');   // 域名当来源名的（如 www.resilience.org）去掉 www.
  s = s.replace(/\s*[（(][^（）()]*(网页|RSS)[^（）()]*[）)]\s*$/i, '');   // （RSS）（网页）（RSS · 排除企业/客户案例）（发表成果 · 网页）
  const x = s.match(/^X\s*[：:]\s*(.+?)\s*[（(]@[\w.]+[）)]\s*$/);
  if (x) return x[1] + '（X）';
  /* 「机构：栏目」里栏目是泛称的只留机构名（「The Verge：AI」→「The Verge」）；「OpenAI：失准报告与通报」这类有信息量的栏目保留 */
  const g = s.match(/^([^：:]+?)\s*[：:]\s*(AI|AI News|Blog|News|Announcements|Research|Engineering|官网动态|博客|新闻|AI 热帖)$/i);
  return networkName(g ? g[1] : s, url);   // 姊妹站稿件按网址显示实际刊发的那家（2026-12-11 B2）
}

/* 标题清洗（2026-11-19 内容体检 5）：Bloomberg Law 改过的稿子标题末尾带「(1)」「(2)」；聚合源截断的标题书名号不成对（「——《人工智能安全治理框架3.0」）。
   去掉末尾的「(数字)」；《 比 》多一个、且最后一个《后面没有》的，在末尾补上》；开头多出来的》去掉 */
function tidyTitle(t) {
  let s = String(t || '').replace(/\s*[(（]\d{1,2}[)）]\s*$/, '')
    .replace(/\s*[(（]\s*(via|来源[：:]|经由|通过)\s*Passle\s*[)）]\s*$/i, '');   // 2026-11-28 健康检查：Bristows 经 Passle 发的文章标题带「(via Passle)」，译文是「（来源：Passle）」
  const open = (s.match(/《/g) || []).length, close = (s.match(/》/g) || []).length;
  if (open === close + 1 && s.lastIndexOf('《') > s.lastIndexOf('》')) s += '》';
  else if (close === open + 1 && s.indexOf('》') < s.indexOf('《') + (open ? 0 : s.length + 1)) s = s.replace('》', '');
  return s;
}
/* 原站自己截断的英文标题（2026-12-13 周日内容检查：CBS 洛杉矶视频页的 og:title、<title>、JSON-LD 和网址 slug 都停在「…at each of California’s large frontier d」，
   原文页补不全，enrich.maybeTruncated 也认不出——末词「d」不是虚词）：末词是 1–2 个小写字母的残片（不是 a / of / to / ad 这类常见短词）、且网址 slug 也停在同一残片上的，
   去掉残片、加「…」表示后面还有。12-13 线上数据只有这一条（当前列表与往期各一处），本机条目库快照 8728 条里 0 条 */
const SHORT_WORDS = new Set(['a', 'i', 'x', 'ad', 'ai', 'an', 'as', 'at', 'be', 'by', 'do', 'eu', 'go', 'he', 'if', 'in', 'is', 'it', 'me', 'my', 'no', 'of', 'ok', 'on', 'or', 'so', 'to', 'tv', 'uk', 'un', 'up', 'us', 'we', 'vs', 'ia', 'ip', 'id', 'pc', 'qa']);
function slugCut(t, url) {
  const s = String(t || ''), m = s.match(/\s([a-z]{1,2})$/);
  if (!m || SHORT_WORDS.has(m[1])) return '';
  const slug = String(url || '').replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || '';
  return slug.endsWith('-' + m[1]) ? s.slice(0, m.index).replace(/[\s,;:–—-]+$/, '') + '…' : '';
}
/* 显示的标题（2026-11-19）：被聚合源截断、已按原文页补全的用 titleFull（enrich.js）；补不上、结尾是省略号的保留一个「…」表示后面还有（原来删掉省略号，露出「我们该怎么」这样的半句） */
/* 自带等级的来源（GitHub 安全公告原来写 high / mid）统一成 h / m / l（2026-11-20 健康检查 7：每周要点、大事记只认 h） */
const SEV_NORM = { h: 'h', m: 'm', l: 'l', critical: 'h', high: 'h', mid: 'm', medium: 'm', moderate: 'm', low: 'l' };
/* 安全动态页的条目（治理、安全）有补长的简述摘录（item.lede，见 enrich.js）时，显示和送译都用它（2026-11-21） */
/* 2026-11-21 同日补：摘录要合格才用（enrich.ledeOk：旧简述不够长、摘录覆盖标题关键词不少于旧简述），不合格的照用旧简述——已替换掉的也随之回滚 */
/* 2026-12-06：不再带 sumMax 600（送 600、页面只显示约 170 字），送译摘要统一按 translate.SUMMARY_MAX（300）按整句截；已有译文按原标题沿用，不重译 */
/* 2026-12-18 TR1218：摘录经 enrich.ledeText 取（去掉「Get our latest … news first on Google.」一类推广语，已存的摘录也生效） */
/* 2026-12-19 HC1219：摘录和订阅源的摘要都去开头的网站页头（促销句 + 菜单词串，见 enrich.stripHead）；没有页头的原样 */
const ledeSrc = (item, kind) => {
  if (kind !== 'news' && kind !== 'safety') return item;
  if (enrich.ledeOk(item)) return Object.assign({}, item, { summary: enrich.ledeText(item) });
  const s = enrich.stripHead(item.summary, [item.titleFull || item.title, item.title]);
  return s !== String(item.summary || '') ? Object.assign({}, item, { summary: s }) : item;
};
/* 中文条目的英文译文。
   英文原文的条目英文模式直接显示原文，不回译；中文原文的标题、摘要按发布时最终显示的文字查 toEnglish 缓存（worker 发布前送译，见 enTexts）。
   推荐理由（AIHOT 的中文 reason）不分原文语言，中文的都译。范围由 .env 的 EN_ITEMS 控制（all / title / off） */
function attachEn(o, item) {
  const mode = translate.enItemsMode();
  /* 人工英文（常青条目）总是挂上，不受 EN_ITEMS 影响：ISACA 那条标题主体是英文、只带「（2026 更新版）」，按 isZh 判不出要换 */
  if (item.titleEn) o.titleEn = item.titleEn;
  if (item.summaryEn) o.summaryEn = item.summaryEn;
  if (item.titleEn || item.summaryEn) o.enBy = 'manual';   // 页面据此标「Translated」而不是「Machine-translated」
  if (!o.titleEn) { const m = manualTitleEn(o) || manualTitleEn(item); if (m) o.titleEn = m; }   // 人工英文标题（2026-12-06；12-20 起英文原题看不出讲什么的也换，如 NHTSA 召回报告）
  if (mode === 'off') return;
  if (!o.titleEn && translate.isZh(o.title)) { const t = translate.enLookup(EN_CACHE, o.title); if (t) o.titleEn = t; }
  /* 缓存查不到（显示规则微调后标题文字变了）时，按网址沿用往期存档里的英文标题，不为此重新送译（2026-12-06） */
  if (!o.titleEn && translate.isZh(o.title) && ARCH_EN && ARCH_EN.has(o.url)) o.titleEn = ARCH_EN.get(o.url);
  if (o.titleEn) o.titleEn = stripSite(o.titleEn, item) || o.titleEn;   // 英文译名末尾的站名（2026-12-13：ByDrug「… - Pharmaceutical News - ByDrug - One-stop pharmaceutical resource sharing center」）
  /* 摘要按摘要本身是不是中文判断（有的条目标题英文、摘要中文） */
  if (!o.summaryEn && mode === 'all' && o.summary && translate.isZh(o.summary)) { const m = translate.enLookup(EN_CACHE, o.summary); if (m) o.summaryEn = m; }
  if (mode === 'all' && o.reason && translate.isZh(o.reason)) { const r = translate.enLookup(EN_CACHE, o.reason); if (r) o.reasonEn = r; }
}
/* 往期存档里还没有英文的中文条目（11-28 之前存进去的）：按存档里的文字查缓存补上；worker 用 archTexts 送译（2026-11-28） */
function archEn(a) {
  if (!a.titleEn) { const m = manualTitleEn(a); if (m) a.titleEn = m; }   // 人工英文标题（2026-12-06；12-20 起英文原题也查）
  archAlsoEn(a);   // 另有报道（英文原文的卡片也可能有中文的另有报道）
  const mode = translate.enItemsMode();
  if (mode === 'off' || !translate.isZh(a.title)) return;
  if (!a.titleEn) { const t = translate.enLookup(EN_CACHE, a.title); if (t) a.titleEn = t; }
  if (mode === 'all' && !a.summaryEn && a.summary && translate.isZh(a.summary)) { const m = translate.enLookup(EN_CACHE, a.summary); if (m) a.summaryEn = m; }
}
/* 往期卡片的另有报道（2026-12-06）：中文标题按缓存、往期存档补 titleEn，只查不送译（当前列表时已送过） */
function archAlsoEn(a) { (a.also || []).forEach(x => { if (x && x.title && !x.titleEn && translate.isZh(x.title)) { const t = alsoEn(x); if (t) x.titleEn = t; } }); }
/* 2026-12-06：往期只送标题（往期卡片英文模式没有摘要译文时只显示标题），已有 titleEn 的不再送；按栏目标记，记账用 */
function archTexts() {
  const mode = translate.enItemsMode(), out = [], seen = new Set();
  if (mode === 'off') return out;
  [['safetyArchive', 'archive-safety'], ['newsArchive', 'archive-news']].forEach(([f, cat]) => {
    const j = store.readJSON(FILES[f], null);
    ((j && j.items) || []).forEach(a => {
      if (!translate.isZh(a.title) || a.titleEn || seen.has(a.title)) return;
      seen.add(a.title); out.push({ text: a.title, cat, field: 'title' });
    });
  });
  return out;
}
/** worker 发布前送译的文字：与 attachEn 查缓存用的是同一份最终显示文字 */
/* 送译的栏目：2026-11-27 白皮书；2026-11-28 加安全动态与治理动态。2026-12-06 先送安全、治理（当前列表），白皮书在后；
   每项带栏目和字段（{ text, cat, field }），toEnglish 按此记账 */
const EN_VIEWS = ['safety', 'news', 'wp'];
/** worker 每轮送译、补全原文、AI 生成用的视图：和 publish() 写出去的是同一份——条目库并上在效期内的人工补录条目（manual-items.withManual）。
 *  原来 worker 按条目库算（不并人工条目）：人工卡片会改变合并与名次，有的卡片只在发布视图的列表里，就一直不送译、不生成 AI 相关法规
 *  （12-17 CyberScoop「Vibecoding comes to the mercenary spyware business」：发布在安全动态第 31 条，送译用的视图里没有它，约 16 小时只有英文、没有 aiLaws）。
 *  12-11 晚的 manualAlsoTr（另算一份并了人工条目的视图、只取人工卡片下的另有报道）和 mergeAlsoTr 随之去掉：这份视图本身的 alsoTr 就有人工卡片下的另有报道；worker 每轮也少算一次 buildViews。
 *  人工卡片本身照旧不送译、不补全、不配相关法规（2026-12-29 BF1229 起写事件综述，放在 aiGov 里；自带中文；原文常拦截抓取）：shown、hotTr、hotIds、alsoTr 去掉人工条目；AI 生成用 aiSafety（safety 去掉人工卡片）。
 *  safety、news、wp 等原样，和 publish() 那次一样（enTexts 照这份送中文标题的英文译文）。
 *  buildViews 的副作用（state/wp-pending.json、ALSO_SRC、TR_CACHE）：worker 送译那段只算这一份，没有另一份在后面覆盖的问题；publish() 随后按同样的输入再算一次 */
function workerViews(items, now) {
  const MI = require('./manual-items'), live = MI.active(now);
  const V = buildViews(MI.withManual(items, now), now);
  const ids = new Set(live.map(m => m.id)), urls = new Set(live.flatMap(m => [m.url, m.origUrl, displayUrl(m.origUrl || m.url)]).filter(Boolean));
  if (ids.size) {
    V.shown = V.shown.filter(s => !ids.has(s.id));
    V.hotTr = (V.hotTr || []).filter(s => !ids.has(s.id));
    V.hotIds = (V.hotIds || []).filter(id => !ids.has(id));
    V.alsoTr = (V.alsoTr || []).filter(s => !ids.has(s.id));
  }
  V.aiSafety = (V.safety || []).filter(c => !urls.has(c.url));
  /* 治理动态的事件综述（2026-12-28 RD1228）：安全动态页会单列的那些（近 7 天、没并进安全动态、不是人工卡片）；来源够不够 3 家由 aigen 判断 */
  V.aiGov = (V.news || []).filter(c => !c.inSafety && !urls.has(c.url) && Date.parse(c.date) >= now - 7 * 864e5)
    /* 安全动态里的人工卡片也写事件综述（2026-12-29 BF1229）：读者看不出哪张是人工补录的，同样 3 家以上报道，有的有综述有的没有（Orlando Health、PyMilvus、病毒中心预警）。只写综述，相关法规仍不配 */
    .concat((V.safety || []).filter(c => urls.has(c.url)));
  return V;
}
function enTexts(views) {
  const mode = translate.enItemsMode(), out = [], seen = new Set();
  if (mode === 'off') return out;
  const add = (text, cat, field) => { if (!seen.has(text)) { seen.add(text); out.push({ text, cat, field }); } };
  EN_VIEWS.forEach(k => (views[k] || []).forEach(o => {
    if (translate.isZh(o.title) && !o.titleEn) add(o.title, k, 'title');   // 已有英文（人工、缓存或往期沿用）的不再送译
    if (mode === 'all' && o.summary && translate.isZh(o.summary) && !o.summaryEn) add(o.summary, k, 'summary');
    if (mode === 'all' && o.reason && translate.isZh(o.reason) && !o.reasonEn) add(o.reason, k, 'reason');
  }));
  /* 另有报道的中文标题（2026-12-06，见 alsoLang）：当前列表的安全、治理卡片，排在各栏自己的文字之后；只送标题 */
  ['safety', 'news'].forEach(k => (views[k] || []).forEach(o => (o.also || []).forEach(a => { if (a && a.title && translate.isZh(a.title) && !a.titleEn) add(a.title, 'also', 'title'); })));
  return out;
}
function decorate(item, kind, now) {
  item = ledeSrc(item, kind);
  const o = {
    date: item.date, title: tidyTitle(String(item.titleFull || item.title || '').replace(/\\([()（）])/g, '$1').replace(/\s*(\.{3}|…)+\s*$/, '…')), summary: String(item.summary || '').replace(/\\([()（）])/g, '$1'), source: item.source, url: displayUrl(item.origUrl || item.url),
  };
  if (!item.titleFull && enrich.enDangling(o.title)) o.title += '…';   // 英文标题停在虚词上、原文页也没补上：加「…」表示被截断
  if (!item.titleFull) { const c = slugCut(o.title, item.origUrl || item.url); if (c) o.title = c; }   // 原站自己截断的标题（2026-12-13，见 slugCut）
  ['aihotUrl', 'score', 'scoreBy', 'category', 'reason', 'type', 'sev', 'tag', 'dateBing'].forEach(k => { if (item[k] != null && item[k] !== '') o[k] = item[k]; });   // dateBing：Bing 原来给的时间（时间已按原文改正的才有，2026-12-05）
  if (o.reason && !parse.publicReason(o.reason)) delete o.reason;   // 库里已存的内部处理说明也不显示（2026-12-28）
  if (item.discoveredAt) o.added = item.discoveredAt;   // 收录时间（2026-11-12）：白皮书等常常发布几天、几十天后才被收录，Agent 按 since 取「上次之后新收的」靠它
  if (item.selected) o.selected = true;
  o.tier = item.tier || tierOf(item);
  /* 英文条目的中文标题与简介（机器翻译，缓存于 state/translations.json） */
  const tr = TR_CACHE && item.id ? translate.lookup(TR_CACHE, item.id, item.titleFull ? Object.assign({}, item, { title: item.titleFull }) : item) : null;   // 补全过的标题按完整标题取译文（送译时也用它，见 buildViews 的 shown）
  if (tr) { if (tr.title) o.titleZh = tidyTitle(translate.fixTerms(translate.fixTitleMarks(tr.title), o.title)); if (tr.summary) o.summaryZh = translate.fixTerms(translate.fixTitleMarks(tr.summary), o.summary); }
  const mz = manualTitleZh(item); if (mz) o.titleZh = mz;   // 人工中文标题
  if (item.manualZh) { if (item.manualZh.title) o.titleZh = item.manualZh.title; if (item.manualZh.summary) o.summaryZh = item.manualZh.summary; }   // 人工补录条目自带的中文标题与摘要（manual-items.js，2026-12-11）
  if (item.manualZh && enrich.isCjkText(item.title)) { if (o.titleZh) { o.title = o.titleZh; delete o.titleZh; } if (o.summaryZh) { o.summary = o.summaryZh; delete o.summaryZh; } }   // 原文就是中文的（病毒中心预警，2026-12-28）：人工标题直接当标题，不标「译」
  /* 残留的 HTML 实体、摘要结尾的「继续阅读」类链接文字（2026-11-21）：只改显示，库和译文缓存不动、不重译。译文按原文有没有英文尾巴决定去不去译出来的尾巴 */
  o.title = parse.decodeText(o.title); if (o.titleZh) o.titleZh = parse.decodeText(o.titleZh);
  if (o.titleZh) o.titleZh = stripSite(o.titleZh, item) || o.titleZh;   // 译名末尾的站名（2026-12-13：原标题去掉站名前译的「AI 与密码学的未来 | cyber.gov.au」）
  { const rm = parse.hasReadMore(parse.decodeText(o.summary)); o.summary = parse.dropReadMore(parse.decodeText(o.summary)); if (o.summaryZh) o.summaryZh = parse.dropReadMore(parse.decodeText(o.summaryZh), rm); }
  /* 媒体的 AI 生成免责声明、「联系我们 + 邮箱」尾注（2026-11-23 健康检查 8，第一财经）：整句去掉，在截长度之前做；只改显示 */
  o.summary = enrich.stripDisclaimer(o.summary, [item.titleFull || item.title, o.title]); if (o.summaryZh) o.summaryZh = enrich.stripDisclaimer(o.summaryZh, [o.titleZh, o.title]);   // 带标题：开头的网站页头（2026-12-19 HC1219）
  if (o.summaryZh === '') delete o.summaryZh;   // 译文整段是致谢、页头的（2026-12-20 CC1220：FPF、Group-IB）不留空字段
  /* 摘要开头的图片说明与署名（2026-12-13）：抓取时已去掉（enrich.js），这里兜住订阅源自带的（Tech Policy Press 舒默那篇摘要整段是图片说明）和规则之前存下的；只改显示。
     英文去掉后不剩正文的当作没有摘要；中文译文单独判断，去掉后不剩的不显示中文摘要 */
  o.summary = caption.stripCaption(o.summary);
  if (o.summaryZh) { const z = caption.stripCaption(o.summaryZh, { translated: !translate.isZh(o.title) }); if (z) o.summaryZh = z; else delete o.summaryZh; }
  /* 无效摘要（源只给了“Source / 来源 / Read more”之类的字样）当作没有摘要 */
  if (JUNK_SUMMARY_RE.test(o.summary) || ((item.feeds || []).some(f => AGG_FEED.has(f)) && !summaryRelevant(o.title, o.summary))) { o.summary = ''; delete o.summaryZh; }
  if (o.summaryZh && JUNK_SUMMARY_RE.test(o.summaryZh)) delete o.summaryZh;
  /* 安全动态页的简述长度（2026-11-21）：超过约 170 字的按整句截到 160 字以内 */
  if (kind === 'news' || kind === 'safety') {
    const cap = s => enrich.ledeLen(s) > 170 ? enrich.cutLede(s, enrich.LEDE.cjkMin, enrich.LEDE.cjkMax) : s;
    if (o.summaryZh) o.summaryZh = cap(o.summaryZh); else if (enrich.isCjkText(o.summary)) o.summary = cap(o.summary);
  }
  /* 摘要清理（2026-11-13 A3）：只改显示用的摘要，不改库、不重新送翻译 */
  o.summary = shownSummary(o.summary, o.title);
  if (o.summaryZh) { o.summaryZh = shownSummary(o.summaryZh, o.titleZh || o.title); if (!o.summaryZh) delete o.summaryZh; }
  o.related = mapLaws(o.title, o.titleZh);
  o.models = pickModels(o.title + ' ' + o.summary);
  if (kind === 'wp') {
    /* 英文报告的中文译名同样写成「发布机构《报告名》」（「FPF与多家领先企业联合发布《…》及最新最佳实践指南」→「FPF《…》」，2026-11-14） */
    if (o.titleZh && !WP_NOTICE_RE.test(o.titleZh)) { const nz = wpNiceTitle(o.titleZh); if (nz) o.titleZh = nz; }
    o.type = o.type || wpType(o.title + ' ' + o.summary);
    o.score = null; o.scoreBy = ''; // 白皮书不评 AI 分
    ['pdf', 'page', 'org', 'orgShort', 'orgEn', 'region', 'kind', 'noPdf', 'lib', 'country', 'orgType', 'lic', 'licZh', 'licEn', 'extraPdfs', 'pick'].forEach(k => { if (item[k]) o[k] = item[k]; });   // pick：书架精选顺序（wp-curated.js）
    if (item.pdf) { const m = require('./wp-mirror').mirrorOf(item.pdf); if (m) { o.mirror = m.url; o.mirrorAt = m.fetched; } }   // 本站备份（wp-mirror.js，2026-11-29）   // 人工核实的官方 PDF、报告页、发布机构、地区、文档类型（2026-11-29）
    o.source = displaySource(item.source, item.url, item.outlet);
    attachEn(o, item);
    return o;
  }
  if (o.score == null) { o.score = localScore(o, now); o.scoreBy = 'local'; }
  o.source = displaySource(item.source, item.url, item.outlet);   // 评分（localScore 按 source）之后再换显示名
  if (kind === 'news' || kind === 'safety') attachEn(o, item);
  if (kind === 'safety') { o.type = eventType(o, o.type || safetyType(o.title + ' ' + (o.titleZh || ''), o.summary + ' ' + (o.summaryZh || ''))); { const ld = require('./lead-rule').leadRank(o); if (ld) o.ld = ld; else delete o.ld; } o.sev = sevCap(SEV_NORM[String(o.sev || '').toLowerCase()] || safetySev(o.title + ' ' + (o.titleZh || ''), o.score), o.title, o.titleZh); if (o.sev === 'h' && !String(o.summaryZh || o.summary || '').trim()) o.sev = 'm'; const ms = manualSev(item.origUrl || item.url); if (ms) o.sev = ms; }   // 没有摘要、只凭标题的最多到中（2026-11-21：公众号「AI攻击火力太强，知名网络安全公司也被入侵了！」）   // 风险等级只看标题（2026-11-19）
  return o;
}

/* ================= 选取 ================= */
function dedupByTitle(arr, groups) {
  const seen = new Map();
  return arr.filter(i => { const k = normTitleKey(i.title); if (!k) return false; if (seen.has(k)) { absorb(groups, seen.get(k), i); return false; } seen.set(k, i); return true; });
}
/** 来源配额：同一显示来源最多 SRC_CAP 条；信源自身 cap 更小时以其为准 */
function capOf(src, view) {
  const base = VIEW_SRC_CAP[view] || SRC_CAP;
  /* AIHOT 等聚合源汇集几十家媒体：不按采集源计数，只按条目的实际来源（显示名）限额 */
  if (src && src.kind === 'aihot' && src.cap == null) return Infinity;
  if (!src || src.cap == null) return base;
  return typeof src.cap === 'object' ? (src.cap[view] || base) : src.cap;
}
/* dayCap：同一信源每天（北京时间）最多几条，两个栏目合计；同一条两个栏目都上只算一次。byId 每次发布新建一份，计数跟着它走 */
const DAY_USE = new WeakMap();
const bjDay = d => { const t = new Date(d).getTime(); return Number.isFinite(t) ? new Date(t + 8 * 3600e3).toISOString().slice(0, 10) : ''; };
function dayUse(byId, it) {
  const src = byId.get(it._feed);
  if (!src || !src.dayCap) return null;
  if (!DAY_USE.has(byId)) DAY_USE.set(byId, new Map());
  const m = DAY_USE.get(byId), k = it._feed + '|' + bjDay(it.date || it.discoveredAt);
  if (!m.has(k)) m.set(k, new Set());
  return { set: m.get(k), cap: src.dayCap };
}
function makeQuota(byId, view) {
  const bySrc = {}, byFeed = {};
  return {
    ok(it) {
      /* 人工补录的条目借挂一个信源（gnews-apnews），互相不算同一信源：原来 5 条补录抢 3 个名额，卡内基梅隆大学那条被挤掉（2026-12-27 CC1227）。同一显示来源的上限照旧 */
      if (/^manual:/.test(it.id || '')) return (bySrc[it.source] || 0) < (VIEW_SRC_CAP[view] || SRC_CAP);
      const f = it._feed, cap = capOf(byId.get(f), view);
      const day = dayUse(byId, it);
      if (day && !day.set.has(it.id) && day.set.size >= day.cap) return false;
      return (bySrc[it.source] || 0) < (VIEW_SRC_CAP[view] || SRC_CAP) && (byFeed[f] || 0) < cap;
    },
    take(it) { const day = dayUse(byId, it); if (day) day.set.add(it.id); bySrc[it.source] = (bySrc[it.source] || 0) + 1; if (!/^manual:/.test(it.id || '')) byFeed[it._feed] = (byFeed[it._feed] || 0) + 1; },
  };
}
/* 同一来源里综合汇总排在单件事的新闻后面：安全动态每家只有 3 个名额，The Hacker News 的「⚡ Recap: …」「ThreatsDay: … + 17 More Stories」
   占掉两个，PyMilvus 投毒这种单件事的稿子上不了页。只在同一来源、同一时间档（7 天内 / 更早）占的位置里对调，别家的先后不变；没有别的稿子时汇总照常上 */
const isRoundup = it => SEV_ROUNDUP_RE.test(fullTitle(it)) || SEV_ROUNDUP_RE.test(zhOf(it) || '');
function roundupsLast(list, isRecent) {
  const slots = new Map();
  list.forEach((it, i) => { const k = it.source + (isRecent(it) ? '|1' : '|0'); if (!slots.has(k)) slots.set(k, []); slots.get(k).push(i); });
  const out = list.slice();
  for (const idx of slots.values()) {
    const g = idx.map(i => list[i]), r = g.filter(isRoundup);
    if (r.length && r.length < g.length) g.filter(it => !r.includes(it)).concat(r).forEach((it, j) => { out[idx[j]] = it; });
  }
  return out;
}
/** 必保源先各占 perMust 个名额，其余按原排序 + 配额补齐 */
/** pre：必保来源之后、按评分补齐之前先占名额的条目（安全动态的研究机构保底，2026-11-27） */
/** keep：最先占名额、不受单一来源上限的条目（正在今日看点上的，2026-12-26 HC1226）；总数照旧不超过 total */
function selectWithMust(sorted, total, must, perMust, byId, view, pre, keep) {
  const picked = [], used = new Set(), q = makeQuota(byId, view);
  (keep || []).forEach(it => { if (picked.length < total && !used.has(it.id)) { picked.push(it); used.add(it.id); q.take(it); } });
  must.forEach(m => {
    sorted.filter(it => it.feeds.includes(m)).slice(0, perMust).forEach(it => {
      if (picked.length < total && !used.has(it.id)) { it._feed = m; picked.push(it); used.add(it.id); q.take(it); }
    });
  });
  (pre || []).forEach(it => {
    if (picked.length < total && !used.has(it.id) && q.ok(it)) { picked.push(it); used.add(it.id); q.take(it); }
  });
  for (const it of sorted) {
    if (picked.length >= total) break;
    if (used.has(it.id)) continue;
    if (!q.ok(it)) continue;
    q.take(it); picked.push(it); used.add(it.id);
  }
  return picked;
}

/* 2026-11-19 第二轮体检 4：中文聚合检索的标题也常带「_青岛新闻」「_手机新浪网」这类「_站名」后缀，一并去掉（只认下划线加以网、新闻、频道、日报等结尾的短站名） */
const SITE_SUFFIX_RE = /\s*[_｜|]\s*(中央网络安全和信息化委员会办公室|中国网信网)\s*$|\s*_\s*[一-鿿A-Za-z]{1,10}(网|新闻|新闻网|频道|日报|晚报|早报|时报|客户端)\s*$|\s*_\s*(新浪|搜狐|网易|腾讯|凤凰|和讯)(财经|科技)\s*$|\s+[-–—]\s+[一-鿿]{1,8}(网|新闻|新闻网|频道|日报|晚报|早报|时报|客户端)\s*$|(?<=[一-鿿A-Za-z0-9》”"）)])[-–—][一-鿿]{1,8}(网|新闻网|客户端)\s*$/;   // 最后一种 2026-11-28 健康检查 5：不带空格的「…中国方案-紫荆网」「…-中新网」「…-新华网」   // 倒数第二种 2026-11-21 补：「… - 海报新闻」（来源名是「海报文化」，对不上来源名的普通连字符后缀）
/* 2026-12-20 CC1220 第 10 项：门户的频道名后缀「…地方布局观察_新浪财经」「…入选IDC代表厂商_新浪科技」不以网、新闻结尾，原规则没认；只认门户名 + 财经 / 科技 */
/* 2026-11-20 健康检查 4：还有「 – Unite.AI」「 | 鲸智社区」这类用破折号、竖线接的站名，以及「_澎湃号·湃客」这类自媒体频道名。
   破折号、竖线后面的只在和来源名一致时去掉（「GPT-6 - 系统卡」这种不动）；补全过的完整标题（titleFull）同样处理 */
const SELF_MEDIA_RE = /\s*_\s*(澎湃号|百家号|网易号|搜狐号|企鹅号|头条号|新浪号|大风号|一点号)[^_]{0,12}\s*$/;
/* 网页标题末尾的关键词串（2026-12-02 健康检查 12-01 第 6 项：智能制造网「中新人工智能安全治理框架比对互认文件正式发布_人工智能,安全治理,智能制造及工业4.0」）：
   下划线后面 3 个以上用逗号隔开的短词才算 */
const KEYWORD_TAIL_RE = /\s*_[^_，。,]{1,16}(\s*[,，]\s*[^_，。,]{1,16}){2,}\s*$/;
const TAIL_SEG_RE = /\s*(?:\s[–—-]\s|[|｜]|_)\s*([^–—|｜_]{1,30}?)\s*$/;
const siteKey = s => String(s || '').toLowerCase().replace(/^www\./, '').replace(/[\s.·]/g, '');
/* 筛选用的标题（2026-11-28 健康检查 3）：被聚合源截断、已按原文页补全的用完整标题（titleFull）。原来不对题规则只看截断的标题：
   凤凰网「……中国电信AI安全一体化平台亮相2026中国5G+工业互联网大会」截断后没有「大会」，「亮相……大会」的厂商宣传规则没挡住，页面却显示完整标题 */
function fullTitle(it) { return String((it && (it.titleFull || it.title)) || ''); }
/* 站名还认原文网址（2026-12-13 周日内容检查）：ACSC「AI and the future of cryptography | cyber.gov.au」末段是域名，来源名是「澳大利亚网络安全中心（ACSC）」对不上；
   ByDrug「……现代化医药新闻-ByDrug-一站式医药资源共享中心」是「栏目-站名-口号」三段式网页标题，站名不在最后一段、连字符两边也没有空格。
   认的站名：来源名、outlet、来源名括号里的全称与简称、原文网址的域名（cyber.gov.au）、域名里 4 个字母以上的非泛称段（bydrug）、SITE_NAMES 里的显示名；
   Google News / Bing 跳转链接的域名不认（AGG_HOST_RE） */
const HOST_LABEL_SKIP = new Set(['www', 'news', 'blog', 'blogs', 'en', 'cn', 'zh', 'mp', 'm', 'k', 'wap', 'web', 'home', 'finance', 'tech', 'gov', 'com', 'org', 'net', 'edu', 'co', 'ac', 'info', 'site', 'page', 'pages', 'online', 'post', 'posts', 'media', 'press', 'world', 'local', 'daily', 'today', 'global', 'cyber', 'security', 'policy', 'research', 'apps', 'docs', 'support', 'help', 'about', 'insights', 'newsroom']);
function siteNames(it) {
  const out = [];
  for (const s of [it && it.source, it && it.outlet]) {
    if (!s) continue;
    out.push(siteKey(s));
    const p = String(s).match(/^(.+?)\s*[（(]([^（）()]{2,20})[）)]\s*$/);   // 「澳大利亚网络安全中心（ACSC）」→ 也认全称、简称
    if (p) out.push(siteKey(p[1]), siteKey(p[2]));
  }
  const h = it ? hostOf(it.origUrl || it.url) : '';
  if (h && !AGG_HOST_RE.test(h)) {
    out.push(siteKey(h));
    h.split('.').slice(0, -1).forEach(l => { if (l.length >= 4 && !HOST_LABEL_SKIP.has(l)) out.push(l); });
    const n = SITE_NAMES.find(([re]) => re.test(h)); if (n) out.push(siteKey(n[1]));
  }
  return [...new Set(out.filter(Boolean))];
}
/* 标题末尾的分段：「 - 」「 | 」「_」，以及汉字旁边不带空格的「-」 */
const SEG_SEP_RE = /\s+[–—-]\s+|\s*[|｜]\s*|\s*_\s*|(?<=[一-鿿])-|-(?=[一-鿿])/g;
/* 不带空格的竖线接 4 段以上短词（新浪「OpenAI开始断网训练最强模型：“安全起见”|Anthropic|Agent|Google|大模型|运营商」）：网页的关键词标签串，和 KEYWORD_TAIL_RE（下划线 + 逗号串）同类 */
const KEYWORD_PIPE_RE = /(?<=\S)(?:\|[^|\s，。,]{1,12}){4,}\s*$/;
/* 「栏目-站名-口号」切掉站名后，切口前紧贴的栏目名（「医药新闻」）：只在切口是不带空格的连字符（网页 <title> 的拼法）时去 */
const COLUMN_TAIL_RE = /(?<=[一-鿿])(?:医药|行业|科技|财经|产业|健康)(?:新闻|资讯|快讯|动态)$/;
function stripSite(t, it) {
  let s = String(t || '');
  const names = siteNames(it);
  for (let i = 0; i < 4; i++) {
    const prev = s;
    s = s.replace(SITE_SUFFIX_RE, '').replace(SELF_MEDIA_RE, '').replace(KEYWORD_TAIL_RE, '');
    { const k = s.match(KEYWORD_PIPE_RE); if (k && k.index >= 8) s = s.slice(0, k.index); }
    const m = s.match(TAIL_SEG_RE);
    if (m && names.includes(siteKey(m[1])) && m.index >= 8) s = s.slice(0, m.index);
    else {
      /* 最后 3 段里有一段是站名（或「站名·口号」）：从那一段切掉，后面的口号一起去 */
      const seps = [...s.matchAll(SEG_SEP_RE)].slice(-3);
      for (let j = 0; j < seps.length; j++) {
        const a = seps[j], end = j + 1 < seps.length ? seps[j + 1].index : s.length;
        const seg = s.slice(a.index + a[0].length, end).trim();
        if (a.index >= 8 && seg && seg.length <= 30 && (names.includes(siteKey(seg)) || names.includes(siteKey(seg.split(/\s*[·•]\s*/)[0])))) {
          const glued = !/\s/.test(a[0]);
          s = s.slice(0, a.index);
          if (glued) s = s.replace(COLUMN_TAIL_RE, '');
          break;
        }
      }
    }
    if (s === prev) break;
  }
  return s.trim();
}
/* 正在今日看点上的条目留在当期列表（2026-12-26 HC1226）：热点看 48 小时内的报道热度，两栏各只有 40 个名额、按新旧或评分排，
   12-26 巡检时 5 条热点有 3 条已被挤进往期（两条才 2 天），直接打开 /safety 往下翻找不到。按上一轮的 data/daily.json 认（每轮发布后都重算，晚一轮生效），
   超过 HOT_KEEP_AGE 没更新的不认；卡片主条目、人工合并表里的主条目或另有报道的网址对得上都算 */
const HOT_KEEP_AGE = 24 * 3600e3;
function hotKeepUrls(daily, now) {
  if (!daily || !Array.isArray(daily.hot) || !(now - Date.parse(daily.updated) <= HOT_KEEP_AGE)) return new Set();
  return new Set(daily.hot.map(h => h && h.url).filter(Boolean).map(urlKey));
}
function hotKept(list, groups, urls) {
  if (!urls.size) return [];
  const main = list.filter(it => { const st = storyEntry(it), m = st && st.main; return [it.url, it.origUrl, displayUrl(it.origUrl || it.url), m && m.url].some(u => u && urls.has(urlKey(u))); });
  const hit = new Set(main.flatMap(it => [it.url, it.origUrl, ((storyEntry(it) || {}).main || {}).url]).filter(Boolean).map(urlKey));
  const rest = [...urls].filter(u => !hit.has(u));   // 主条目换了人的：看另有报道
  return main.concat(rest.length ? list.filter(it => !main.includes(it) && alsoOf(groups, it).some(x => rest.includes(urlKey(x.url)))) : []);
}
function buildViews(items, now) {
  const hotUrls = hotKeepUrls(store.readJSON(path.join(store.DATA_DIR, 'daily.json'), null), now);
  TR_CACHE = translate.load();
  EN_CACHE = translate.loadEn();
  ARCH_EN = loadArchEn();
  ALSO_SRC.clear();
  const shown = [];
  const keep = (it, kind) => { shown.push(Object.assign({ id: it.id, title: it.titleFull || it.title, summary: ledeSrc(it, kind).summary, cat: kind || 'wp' }, kind ? { kind } : {})); return it; };   // kind：安全动态页的条目（news / safety）补简述用（2026-11-21）   // 补全过的截断标题按完整标题送译
  const byId = new Map(SOURCES.map(s => [s.id, s]));
  /* 归属视图时按信源当前的清洗规则再判一次：信源配置收紧后，库里的旧条目也随之生效 */
  const inView = (it, v) => it.feeds.filter(f => byId.has(f) && byId.get(f).views.includes(v) && clean([it], byId.get(f)).length);
  /* 未来时间（超过 1 小时容差）不可信，按发现时间计 */
  const all = [...items.values()].map(it => {
    let o = it.date && new Date(it.date).getTime() > now + 3600e3 ? Object.assign({}, it, { date: it.discoveredAt }) : it;
    { const f = bingFixOf(o); if (f) o = Object.assign({}, o, { date: f.page, dateBing: f.bing }); }   // Bing 时间改正表（2026-12-05）：只改副本，条目库不动
    /* 标题末尾的网站名（网信办网页标题「……_中央网络安全和信息化委员会办公室」）去掉，来源一栏已写（2026-11-15） */
    const st = stripSite(o.title, o), sf = o.titleFull ? stripSite(o.titleFull, o) : o.titleFull;
    if (st !== o.title || sf !== o.titleFull) o = Object.assign({}, o, { title: st }, o.titleFull ? { titleFull: sf } : {});
    return o;
  });
  const age = it => now - new Date(it.date).getTime();
  const withFeed = (it, feeds) => Object.assign({}, it, { _feed: feeds[0] });
  /* 同一信源里有别的文章摘要和它一字不差：上游挂错了摘要（2026-11-12 arXiv 把 TERM 越狱防御论文的摘要登记到了 POEM 注意力机制论文上），
     摘要不可信，这时标题须自己带安全 / 治理词才收 */
  const sumKey = (f, it) => f + '\u0001' + String(it.summary || '').replace(/\s+/g, ' ').trim();
  const sumCount = new Map();
  all.forEach(it => { if (String(it.summary || '').trim().length >= 60) it.feeds.forEach(f => sumCount.set(sumKey(f, it), (sumCount.get(sumKey(f, it)) || 0) + 1)); });
  const dupSum = it => String(it.summary || '').trim().length >= 60 && it.feeds.some(f => sumCount.get(sumKey(f, it)) > 1);
  /* 旧文章晚进库（2026-12-06，见 staleOf）：放在各栏筛选的最后一步，记下的都是本来会进列表的 */
  const staleBlocked = [], staleOfficial = new Map();
  const staleRec = (it, view) => ({ view, title: fullTitle(it), titleZh: zhOf(it) || undefined, source: displaySource(it.source, it.url, it.outlet), url: displayUrl(it.origUrl || it.url),
    date: it.date, added: it.discoveredAt, pubPage: it.pubPage, pubPageFrom: it.pubPageFrom || undefined, tier: it.tier || tierOf(it),
    days: Math.round((Date.parse(it.discoveredAt) - Date.parse(it.pubPage)) / 86400e3), early: Date.parse(it.pubPageAt) - Date.parse(it.discoveredAt) <= STALE_EARLY_MS || undefined });
  const staleGate = view => ({ it }) => {
    if (!staleOf(it)) return true;
    if (/^(gov|org)$/.test(it.tier || tierOf(it))) { if (!staleOfficial.has(it.id)) staleOfficial.set(it.id, staleRec(it, view)); return true; }
    staleBlocked.push(staleRec(it, view));
    return false;
  };

  /* ---- AI 治理动态 ---- */
  const newsGroups = new Map();
  const newsPool = dedupByTitle(all.map(it => ({ it, f: inView(it, 'news') })).filter(x => x.f.length)
    /* 官方政策源全收；AIHOT 精选与中文聚合检索须标题带政策/治理类词 */
    .filter(({ it }) => !govExcluded(it) && !hideNoSummary(it))
    .filter(({ it }) => !govOffTopic(fullTitle(it), zhOf(it), it) && !manualExcluded(it))   // 排行榜、宣传稿、活动论坛、行业舆情、产品使用指南不进，人工排除表里的不进（2026-11-14 B1）
    .filter(({ it, f }) => f.some(id => byId.get(id).policy && !byId.get(id).govStrict) || !(govOnlyByDoc(it.title) && isSafety(it.title, '', true)))   // 厂商安全指南归安全动态（B1 第二步）
    /* govStrict 的官方源（网信办）也要求标题带治理或安全类词：它的网站转载大量宣传稿（「AI 赋能千行百业」「AI 微电影」），2026-11-12 */
    .filter(({ it, f }) => f.some(id => byId.get(id).policy && !byId.get(id).govStrict) || govTitle(it.title) || (f.some(id => byId.get(id).govStrict) && isSafety(it.title, '', true)))
    .filter(({ it }) => !dupSum(it) || govTitle(it.title))
    .filter(({ it, f }) => {
      const must = f.some(id => NEWS_MUST.includes(id));
      if (must) return age(it) <= 30 * 86400e3;          // 权威源：近 30 天内即可（低频源不被“旧文”规则清零）
      return !it.backfill && age(it) <= 14 * 86400e3;     // 其余：非旧文且 14 天内（治理新闻节奏慢于产业新闻）
    })
    .filter(staleGate('治理'))   // 旧文章晚进库（2026-12-06）
    .map(({ it, f }) => withFeed(it, f))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '')), newsGroups);
  /* 同一事件多家报道合并：按信源分级排前（官方 > 机构 > 媒体），保证留下的是原文 */
  /* 「同一具体对象」规则的对象出现次数：按近 30 天的全部条目算（2026-11-23） */
  events.setObjectPool(all.filter(it => age(it) <= 30 * 86400e3).map(evKey));
  const newsDedup = dedupSimilar(newsPool.slice().sort((a, b) => (TIER_RANK[tierOf(b)] - TIER_RANK[tierOf(a)]) || (b.date || '').localeCompare(a.date || '')), 0.3, 3 * 86400e3, newsGroups);
  const newsMerged = foldPersonalSocial(mergeStories(newsDedup, byId, it => it.score, newsGroups), all, newsGroups, now);
  const newsPicked = selectWithMust(newsMerged, NEWS_MAX, NEWS_MUST, 2, byId, 'news', null, hotKept(newsMerged, newsGroups, hotUrls));
  /* 今日看点的候选不受栏目名额限制（2026-11-16）：同一采集源最多 6 条、全栏 40 条只管列表本身。原来热点只从选中的条目里挑，
     同一采集源进来一条更新的，就把「崔天凯谈 AI 治理与中美关系」挤出列表，首页热点也跟着少一条；没选进栏目、近 HOT_EXTRA_MS 内的条目另存给 daily.js */
  const hotNewsRaw = newsMerged.filter(it => !newsPicked.includes(it) && age(it) <= HOT_EXTRA_MS);
  const hotNews = hotNewsRaw
    .map(it => { const o = decorate(it, 'news', now), also = alsoOf(newsGroups, it); if (also.length) o.also = also; return storyMain(o); });
  const news = newsPicked
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .map(it => { const o = decorate(keep(it, 'news'), 'news', now), also = alsoOf(newsGroups, it); if (also.length) o.also = also; return storyMain(o); });

  /* ---- 模型安全 ---- */
  /* 专门的安全源（只进模型安全视图、非 AIHOT 聚合）允许摘要命中；其余要求标题带安全词 */
  const dedicated = id => { const s = byId.get(id); return s && s.kind !== 'aihot' && !s.general && s.views.length === 1 && s.views[0] === 'safety'; };
  const isResearch = f => f.some(id => byId.get(id) && byId.get(id).research);
  const isLoose = f => f.some(id => byId.get(id) && byId.get(id).safetyLoose);   // 只放宽安全词（2026-12-23 Bloom Security，sources.js safetyLoose）；不对题等规则照旧、不占研究保底
  const safeGroups = new Map();
  const safePool = dedupByTitle(all.map(it => ({ it, f: inView(it, 'safety') })).filter(x => x.f.length)
    .filter(({ it }) => !SAFETY_PROMO_RE.test(fullTitle(it)) && !SAFETY_EXCL_RE.test(fullTitle(it)) && !safetyGovOnly(it.title) && !arxivStale(it) && !hideNoSummary(it) && !manualExcluded(it))
    /* 研究机构（research: true）不按关键词判主题，只挡融资、招聘、活动类 */
    .filter(({ it, f }) => isResearch(f) ? !RESEARCH_SKIP_RE.test(fullTitle(it)) : !safetyOffTopic(it.titleFull ? Object.assign({}, it, { title: it.titleFull }) : it, zhOf(it)))   // 模型与产品发布、产业稿、厂商营销、无关研究不进（2026-11-14 B1 第二步）
    .filter(({ it, f }) => f.includes('cybergym') || isResearch(f) || isLoose(f) || isSafety(it.title, it.summary, !f.some(dedicated), zhOf(it)))   // 严格模式也看中文译文（2026-12-08）
    .filter(({ it, f }) => isResearch(f) || isLoose(f) || !dupSum(it) || isSafety(it.title, '', true, zhOf(it)))
    .filter(({ it, f }) => f.includes('cybergym') || age(it) <= 30 * 86400e3)
    .filter(x => x.f.includes('cybergym') || staleGate('安全')(x))   // 旧文章晚进库（2026-12-06）；基准榜单快照不算
    .map(({ it, f }) => withFeed(it, f)), safeGroups);
  const scored = safePool.map(it => Object.assign(it, { _d: decorate(it, 'safety', now) }))
    .filter(it => it._feed === 'cybergym' || it._d.score >= SAFETY_MIN[it._d.tier]);
  /* 7 天内优先；同一事件合并时级别高的留下（同级按评分），合并后按「评分 + 级别加分 + 热度加分」选取，不足 SAFE_MAX 时用 30 天内的补齐 */
  const isRecent = it => it._feed === 'cybergym' || age(it) <= 7 * 86400e3;
  const byTierScore = (a, b) => (isRecent(b) - isRecent(a)) || (TIER_RANK[b._d.tier] - TIER_RANK[a._d.tier]) || (b._d.score - a._d.score);
  const merged0 = foldPersonalSocial(mergeStories(dedupSimilar(scored.sort(byTierScore), 0.3, 3 * 86400e3, safeGroups), byId, it => it._d && it._d.score, safeGroups), all, safeGroups, now);
  /* 评分取同一事件各家报道的最高分：原文留下来展示，但事件的重要度不因原文评分偏低而被埋没 */
  const eventScore = it => Math.max(it._d.score || 0, ...(safeGroups.get(it) || []).map(x => (x._d && x._d.score) || 0));
  const rankOf = it => eventScore(it) + TIER_BONUS[it._d.tier] + heatBonus(heatOf(it, alsoOf(safeGroups, it), now).heat);
  /* 2026-12-15 HF1215：mergeStories 把组里命中 lead 的那条换上来做代表条目（12-13 加的），这条可能是 dedupByTitle 并进组里的
     （标题去空格标点后前 24 字相同，例：本机库里 Arena 博客「Arena 发布 Safety Leaderboard，评测…」并在同前缀的 X 帖子名下），
     没进过上面的打分，没有 _d，eventScore 读 _d.score 抛错，整次发布失败（线上 12-14 18:56Z 起每轮都是，翻译、AI 生成、发布全停）。
     换上来的条目在这里按同一栏目补 decorate（后面的级别、展示都用 _d），不按评分门槛筛（lead 是人工指定的，原代表条目已过门槛）。
     保险：单条补 decorate 或算排名出错时跳过这条（views.skipped 记网址与错误，publish 的结果里带出、写进采集日志），不拖垮整次发布 */
  const skipped = [];
  const merged = merged0.filter(it => {
    try {
      if (!it._d) it._d = decorate(it, 'safety', now);
      it._rank = rankOf(it);
      return true;
    } catch (e) { skipped.push({ view: 'safety', url: String(it.url || it.id || ''), error: String(e && e.message || e).slice(0, 160) }); return false; }
  });
  merged.sort((a, b) => (isRecent(b) - isRecent(a)) || (b._rank - a._rank));
  /* 研究机构保底：研究文章只有一家发、没有热度加分，评分 53–65 排不过多家转载的新闻（10-23–11-22 FAR.AI 30 条过筛、0 条上页）。
     7 天内的研究条目按排名先占 RESEARCH_FLOOR 个名额，每家最多 RESEARCH_PER_SRC 条；评分本来就排得上的照常进，不重复占 */
  const resPre = [], resBy = {};
  for (const it of merged) {
    if (resPre.length >= RESEARCH_FLOOR) break;
    const rid = isRecent(it) && it._feed !== 'cybergym' && it.feeds.find(id => byId.get(id) && byId.get(id).research);
    if (!rid || (resBy[rid] || 0) >= RESEARCH_PER_SRC) continue;
    resBy[rid] = (resBy[rid] || 0) + 1; resPre.push(it);
  }
  const safePicked = selectWithMust(roundupsLast(merged, isRecent), SAFE_MAX, SAFETY_MUST, 3, byId, 'safety', resPre, hotKept(merged, safeGroups, hotUrls));
  const hotSafetyRaw = merged.filter(it => !safePicked.includes(it) && it._feed !== 'cybergym' && age(it) <= HOT_EXTRA_MS);
  const hotSafety = hotSafetyRaw
    .map(it => { const also = alsoOf(safeGroups, it); return storyMain(also.length ? Object.assign({}, it._d, { also }) : Object.assign({}, it._d)); });
  /* 合并了同一事件的几篇报道时，风险等级取其中最高的（2026-11-20 健康检查 3：Meta Muse 两篇，留下的 Ars Technica 是 l、并进去的路透报道是 h） */
  const SEV_N = { h: 3, m: 2, l: 1 };
  const groupSev = it => [it].concat(safeGroups.get(it) || []).map(x => x._d && x._d.sev).filter(Boolean).sort((a, b) => (SEV_N[b] || 0) - (SEV_N[a] || 0))[0];
  const safety = safePicked
    .map(it => { keep(it, 'safety'); let also = alsoOf(safeGroups, it); if (it.alsoManual) also = withAlsoManual(also, it.alsoManual, it.origUrl || it.url);   // 人工补录条目的另有报道（manual-items.js，2026-12-11；同网址已有采集的那条时补它缺的中英文标题，见 withAlsoManual）
    if (also.length) it._d.also = also; else delete it._d.also; const gs = groupSev(it); if (gs) it._d.sev = sevCap(gs, it._d.title, it._d.titleZh); return storyMain(it._d); }).sort((a, b) => (b.score || 0) - (a.score || 0));
  /* 2026-12-20 CC1220c：组内最高等级之后再套一次 sevCap——综合周报卡自己是 m，但按相似度并进了同源的单篇报道（SecurityWeek 12-18「In Other News」并进了 12-14「US Government Servers Hacked via NemesIIS Flaw…」，h），
     groupSev 取组内最高成了 h；那篇和主条目同一来源，alsoOf 按来源去重不显示，卡片上另有报道为 0。往期整理（mergeArchive）原来就套 sevCap */

  /* ---- 白皮书：常青锚点全部保留，其余名额给新发布的报告 ---- */
  const evergreen = EVERGREEN_WP.map((e, i) => Object.assign({ id: 'evergreen:' + i, feeds: ['evergreen'], _feed: 'evergreen' }, e));
  const wpPool = all.map(it => ({ it, f: inView(it, 'wp') })).filter(x => x.f.length && !hideNoSummary(x.it))
    .filter(({ it, f }) => f.some(id => { const s = byId.get(id); return s.wpTitleOnly ? wpAggOk(it.title) : s.wpDocs || (wpDocOk(it.title) && isWhitePaper(it.title + ' ' + (it.summary || ''))) || (s.wpSecOk && WP_PDF_RE.test(it.origUrl || it.url || '')) || WP_NISTNO_RE.test(it.title); }))   // wpDocs：信源本身就是机构的文档库（OWASP 资源库、英国 AISI 研究页），条目都是文档，不再按标题认文档词（2026-12-06）
    .map(({ it, f }) => ({ it: wpClean(it, f.every(id => byId.get(id).tier === 'AGG'), zhOf(it), f.some(id => byId.get(id).wpSecOk)), f })).filter(x => x.it)   // 白皮书清理（2026-11-13 A1）
    .map(({ it, f }) => withFeed(it, f))
    .filter(it => ![it.url, it.origUrl, displayUrl(it.origUrl || it.url)].some(u => u && WP_CURATED.isCovered(u)));   // 2026-11-29 上线后修：谷歌新闻等聚合源的 url 是跳转地址，原文在 origUrl（发布时显示的就是它）   // 已人工核实的报告（固定条目里有）和判定不收的（新闻稿、博客、与 AI 安全无关）不再从采集进来（2026-11-29）
  const q = makeQuota(byId, 'wp');
  const wpKept = [];   // 同一份报告的中英文名（「Replit《Agent Habitat 架构白皮书》」与「Replit《Agent Habitat Architecture》」）书名对不上，按同一件事再去一次重（14 天内，2026-11-13 A1/A2）
  const fresh = dedupByBook(dedupByTitle(evergreen.concat(wpPool.sort((a, b) => (b.date || '').localeCompare(a.date || ''))))).filter(it => it._feed !== 'evergreen')
    .filter(it => { const k = evKey(it); if (wpKept.some(x => events.sameEvent(x, k, 14 * 86400e3))) return false; wpKept.push(k); return true; })
    .filter(it => !(Date.parse(it.date) < (now || Date.now()) - WP_PENDING_DAYS * 86400e3))
    .filter(it => { if (!q.ok(it)) return false; q.take(it); return true; })
    .slice(0, WP_PENDING_MAX);
  /*
     采集到、还没核实的新报告写进 state/wp-pending.json（只在服务器上），核实官方 PDF 后加入 wp-curated.js，不收的加进它的 DROP */
  try {
    store.writeJSON(path.join(store.STATE_DIR, 'wp-pending.json'), { updated: new Date(now).toISOString(),
      items: fresh.map(it => ({ date: it.date, title: it.titleFull || it.title, source: it.source, url: displayUrl(it.origUrl || it.url), feed: it._feed })) }, true);
  } catch (e) { /* 写不了待核实名单不影响发布 */ }
  const wp = dedupByTitle(evergreen).sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .map(it => decorate(keep(it), 'wp', now));

  /* 同一条内容只进一个栏目（2026-11-13 A2）：同一网址或标题几乎一样的，按标题里治理词和安全词谁更靠前决定留在哪一栏，判断不出留在安全动态
     （例：「METR 审计称 Anthropic 可能早在 7 月已触发其自身 AI 加速预警阈值」原来两栏都有） */
  const dropN = new Set(), dropS = new Set();
  for (const sIt of safety) {
    const n = news.find(x => !dropN.has(x) && events.nearlySame(x, sIt));
    if (!n) continue;
    if ((viewPref(sIt) || viewPref(n) || 'safety') === 'news') dropS.add(sIt); else dropN.add(n);
  }
  const newsOut = news.filter(x => !dropN.has(x)), safetyOut = safety.filter(x => !dropS.has(x));
  /* 治理动态并入安全动态页（2026-11-20）：和安全动态某条讲同一件事的治理条目标 inSafety，页面的「全部」里不再重复列出；
     治理动态的数据文件、接口、RSS 照常包含它们 */
  /* inSafety 记那条安全动态的原文网址（2026-11-23，原来是 true）：接口 links.page 据此指向那张卡片；页面只按真假判断，不受影响 */
  /* 2026-11-23 健康检查 1：也按「同一具体对象 + 7 天内」和人工合并规则（STORY_MERGE）对照（第一财经「OpenAI被起诉」与 TechCrunch「加州总检察长……起诉 OpenAI」） */
  { const sk = safetyOut.map(evKey); newsOut.forEach(n => { const k = evKey(n), st = storyOf(n), ix = sk.findIndex((s, i) => events.sameEventObj(s, k, 3 * 86400e3) || (st && storyOf(safetyOut[i]) === st)); if (ix >= 0) n.inSafety = safetyOut[ix].url || true; else delete n.inSafety; }); }
  /* 海外观点（2026-11-18，见 experts.js）：选出近两周的发言，挂到安全动态、治理动态的相关事件下；送译排在各栏之后（额度紧时先保证各栏） */
  const ex = experts.build(all, now, TR_CACHE);
  const inSafety = new Set(safetyOut);
  experts.attach(ex.items, safetyOut.concat(newsOut), ev => inSafety.has(ev) ? 'safety' : 'news');
  /* 海外观点也挂到法规与大事记（2026-11-19，见 experts.linkRefs）：法规、大事记取页面里的 LAWS、INCIDENTS；读不到页面时不挂 */
  try { const L = require('./api').loadLaws(path.join(store.ROOT, 'ai-law-explorer.html')); experts.linkRefs(ex.items, L.laws || [], L.incidents || [], require('./seo').incidentIds(L.incidents || [])); } catch (e) { /* 读不到页面时不挂 */ }
  ex.shown.forEach(s => shown.push(s));
  /* 今日看点的栏目外候选也补截断标题（2026-11-19：smarthey「……成本不足竞」不在栏目里，从这里进的热点，原来补全轮不到它）；只补标题，不补摘要 */
  const hotIds = hotNewsRaw.concat(hotSafetyRaw).map(it => it.id).filter(Boolean);
  /* 栏目外的英文热点候选也送译：今日看点要求中文标题，这些候选不在栏目里、原来不送译，英文独家的热点就上不了。
     只送有可能上热点的：近 72 小时、标题与 AI 相关、多家报道或官方 / 机构发布或经 AIHOT 收录；每轮最多 HOT_TR_MAX 条。
     2026-12-06 压缩用量：已有中文标题的不再占名额；按「另有报道数、官方 / 机构、AIHOT 收录」排序，同分新的在前；摘要按默认 300 字符截 */
  const AIT = require('./daily').AI_TITLE, recent = it => now - new Date(it.date).getTime() <= 72 * 3600e3;
  const hotTr = [];
  for (const [raw, groups] of [[hotNewsRaw, newsGroups], [hotSafetyRaw, safeGroups]]) for (const it of raw) {
    const t = it.titleFull || it.title;
    if (!it.id || translate.isZh(t) || !recent(it) || !AIT.test(t)) continue;
    if (require('./daily').isPaperOrTutorial(Object.assign({}, it, { title: t }))) continue;   // 论文、教程不上热点，不送译；与热点用同一个判断（2026-11-29：AIHOT 误标为 paper 的安全事件照样送译）
    const also = alsoOf(groups, it).length, official = /^(gov|org)$/.test(it.tier || tierOf(it));
    if (!(also || official || it.aihotUrl)) continue;
    const c = { id: it.id, title: t, summary: enrich.ledeOk(it) ? enrich.ledeText(it) : enrich.stripHead(it.summary, [t, it.title]), cat: 'hot' };   // 摘录去推广语（2026-12-18）、去开头的网站页头（2026-12-19），同 ledeSrc
    const tr = TR_CACHE ? translate.lookup(TR_CACHE, it.id, c) : null;
    if (tr && tr.title) continue;   // 已译过
    hotTr.push(Object.assign(c, { date: it.date, rank: also * 2 + (official ? 2 : 0) + (it.aihotUrl ? 1 : 0) }));
  }
  hotTr.sort((a, b) => b.rank - a.rank || String(b.date).localeCompare(String(a.date)));
  /* 旧文章晚进库的记录（2026-12-06）：官方、机构的只列真正上了列表或今日看点候选的 */
  const onList = new Set(newsPicked.concat(safePicked, hotNewsRaw, hotSafetyRaw).map(it => it.id).filter(Boolean));
  const byAdded = (a, b) => String(b.added || '').localeCompare(String(a.added || ''));
  const stale = { days: STALE_DAYS, blocked: staleBlocked.sort(byAdded).slice(0, STALE_LOG_MAX), official: [...staleOfficial].filter(([id]) => onList.has(id)).map(([, r]) => r).sort(byAdded).slice(0, STALE_LOG_MAX) };
  /* 另有报道的外文标题送译（2026-12-06，见 alsoLang）：当前列表卡片下的、还没有中文的，只送标题。不放进 shown（shown 还决定补摘要抓哪些原文页，另有报道不抓） */
  const alsoTr = [], alsoIds = new Set();
  newsOut.concat(safetyOut).forEach(o => (o.also || []).forEach(a => {
    const x = ALSO_SRC.get(a.url);
    if (!x || !x.id || a.titleZh || translate.isZh(a.title) || alsoIds.has(x.id)) return;
    alsoIds.add(x.id); alsoTr.push({ id: x.id, title: alsoSrc(x).title, summary: x.summary || '', titleOnly: true, cat: 'also' });
  }));
  return { news: newsOut, safety: safetyOut, wp, experts: ex.items, shown, hot: { news: hotNews, safety: hotSafety }, hotIds, hotTr: hotTr.slice(0, HOT_TR_MAX).map(({ date, rank, ...x }) => x), alsoTr, stale, skipped };
}

/* ================= 源健康 ================= */
/** 各节奏的新鲜度阈值（小时）：超过 stale 为“陈旧”，超过 dormant 为“停更” */
function freshness(s) {
  if (s.cadence === 'snapshot') return { stale: 24 * 60, dormant: 24 * 180 };
  if (s.cadence === 'weekly') return { stale: 24 * 14, dormant: 24 * 60 };
  if (s.views.length === 1 && s.views[0] === 'wp') return { stale: 24 * 30, dormant: 24 * 120 };
  return { stale: 24 * 3, dormant: 24 * 21 };
}

function buildHealth(items, state, views, now) {
  const runs = store.readRuns(3000).filter(r => now - new Date(r.at).getTime() <= 24 * 3600e3);
  const counts = new Map(), newest = new Map(), dates = new Map();
  for (const it of items.values()) {
    it.feeds.forEach(f => {
      counts.set(f, (counts.get(f) || 0) + 1);
      if (!it.dateUnknown && it.date > (newest.get(f) || '')) newest.set(f, it.date);
      if (!it.dateUnknown && it.date) { if (!dates.has(f)) dates.set(f, []); dates.get(f).push(Date.parse(it.date)); }
    });
  }
  /* 各源平时的发文间隔（小时）：AI 过滤后的官方源、低频博客本来一周一两条，按日更源的 3 天判“陈旧”会误报。
     按“有新条目的天数”估计（同一天发多条只算一天，避免集中发布把间隔拉短）：近 45 天窗口 ÷ 有条目的天数。
     陈旧阈值取 max(节奏阈值, 3 × 平时间隔)，最多 14 天；有条目的天数少于 3 天时不估计 */
  const WIN_H = 45 * 24;
  const typicalGapH = id => {
    const ts = (dates.get(id) || []).filter(t => Number.isFinite(t) && now - t <= WIN_H * 36e5 && t <= now);
    const days = new Set(ts.map(t => Math.floor(t / 864e5)));
    if (days.size < 3) return null;
    const spanH = Math.min(WIN_H, (now - Math.min(...ts)) / 36e5);
    return spanH / days.size;
  };
  const rawNewestOf = (st, nw) => [st.rawNewest, nw].filter(x => x && Number.isFinite(Date.parse(x)) && Date.parse(x) <= now + 3600e3).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || '';
  const sources = SOURCES.filter(s => s.enabled !== false).map(s => {
    const st = state[s.id] || {};
    const nw = newest.get(s.id) || '';
    const ageH = nw ? Math.round((now - new Date(nw).getTime()) / 36e5) : null;
    const r24 = runs.filter(r => r.source === s.id);
    let status, note = '';
    if (!st.lastFetchAt) { status = 'pending'; note = '尚未抓取'; }
    else if (st.health === 'failing') { status = 'failing'; note = '连续失败 ' + st.failCount + ' 次：' + (st.lastError || ''); }
    else if (st.health === 'degraded') { status = 'degraded'; note = '最近失败 ' + st.failCount + ' 次：' + (st.lastError || ''); }
    else {
      const fz = freshness(s), gap = typicalGapH(s.id);
      const staleH = gap ? Math.min(Math.max(fz.stale, 3 * gap), Math.max(fz.stale, 24 * 14)) : fz.stale;
      const rhythm = gap && 3 * gap > fz.stale ? '（该源平时约 ' + Math.max(1, Math.round(gap / 24)) + ' 天一条）' : '';
      /* 源本身还在发（过滤前最新一条没超过陈旧阈值），只是近期没有符合条件的条目：不算停更（2026-11-19） */
      /* 过滤前最新一篇取「订阅里的日期」与「已收条目的日期」中较新的（2026-11-21：uk-aisi 这类列表页源的条目日期是抓文章页补的，比列表上的日期新） */
      const rawNew = rawNewestOf(st, nw);
      const rawH = rawNew ? Math.round((now - Date.parse(rawNew)) / 36e5) : null;
      /* 源自己的发文节奏（2026-11-20）：过滤前最近 12 个发文日（collect 记的 rawDates）间隔的中位数。
         一两个月才发一篇的源（NIST Cybersecurity Insights、OWASP GenAI）按它放宽：3 倍间隔内算正常，最多 120 天；没记过的源不变 */
      const rd = (st.rawDates || []).map(d => Date.parse(d)).filter(Number.isFinite).sort((a, b) => b - a);
      const gaps = rd.slice(1).map((t, i) => (rd[i] - t) / 36e5).sort((a, b) => a - b);
      const rawGap = gaps.length >= 3 ? gaps[Math.floor(gaps.length / 2)] : null;
      const srcRhythmH = rawGap ? Math.min(3 * rawGap, 24 * 120) : 0;
      /* 3 倍间隔内算正常，6 倍以内算陈旧，再久才算休眠（2026-11-21：NIST 博客平时约 8 天一篇、25 天没发，应是陈旧而不是休眠），都不超过 120 天 */
      const dormantH = Math.max(fz.dormant, rawGap ? Math.min(6 * rawGap, 24 * 120) : 0);
      const rawAlive = rawH != null && rawH <= Math.max(staleH, srcRhythmH);
      const everyN = rawGap ? Math.max(1, Math.round(rawGap / 24)) : 0;
      /* 源本身就发得少、最新一篇也收了（过滤后最新一条就是源的最新一篇）：说明是节奏慢，不是近期没有 AI 稿 */
      const quiet = ageH != null && rawH != null && ageH - rawH < 48 && everyN
        ? '源本身发得少（平时约 ' + everyN + ' 天一篇），最新一篇 ' + String(rawNew || '').slice(0, 10) + '，仍在正常节奏内'
        : '源在正常更新（最新一篇 ' + String(rawNew || '').slice(0, 10) + '），近期没有与 AI 相关、符合条件的条目';
      /* 源过了陈旧阈值但还没到停更阈值：按源本身的最新一篇判「陈旧」，不判「休眠」（2026-11-20，tc260-news 最新一篇 16 天前却报休眠） */
      const rawSlow = rawH != null && !rawAlive && rawH <= dormantH;
      /* 源最新一篇已经收进来了（NIST 博客 10-27 那篇就是 AI 稿）：说的是源本身没发新文章，不是没有 AI 稿（2026-11-21） */
      const slow = '源最近一篇是 ' + String(rawNew || '').slice(0, 10) + '（' + Math.round(rawH / 24) + ' 天前' + (everyN ? '，平时约 ' + everyN + ' 天一篇' : '') + '）' +
        (ageH != null && ageH - rawH < 48 ? '，源本身近期没有发新文章' : '，近期没有与 AI 相关、符合条件的条目');
      if (!counts.get(s.id)) { status = rawAlive ? 'ok' : rawSlow ? 'stale' : 'dormant'; note = rawAlive ? quiet : rawSlow ? slow : '抓取正常，但没有符合条件的条目'; }
      else if (ageH == null) { status = 'ok'; note = '条目无日期'; }
      else if (ageH > staleH && rawAlive) { status = 'ok'; note = quiet; }
      else if (ageH > staleH && rawSlow) { status = 'stale'; note = slow; }
      else if (ageH > dormantH) { status = 'dormant'; note = '最近一条已超过 ' + Math.round(dormantH / 24) + ' 天'; }
      else if (ageH > staleH) { status = 'stale'; note = '超过 ' + Math.round(staleH / 24) + ' 天没有新条目' + rhythm; }
      else status = 'ok';
    }
    /* 正经备用地址抓取：在说明里写明原因 */
    const viaFb = !!(s.fallback && st.fallbackUntil && st.via === 'fallback' && (status === 'ok' || status === 'stale' || status === 'dormant'));
    if (viaFb) note = '主地址被拒（' + String(st.fallbackReason || '').replace(/^HTTP /, 'HTTP ') + '），暂经备用地址（' + (s.fallback.label || '备用') + '）抓取' + (note ? '；' + note : '');
    return {
      id: s.id, src: s.name, url: s.url, kind: s.kind, views: s.expert ? s.views.concat('experts') : s.views, tier: s.tier,   // 海外观点的信源标 experts（2026-11-18） cadence: s.cadence || 'normal',
      via: viaFb ? 'fallback' : 'primary', fallbackUrl: s.fallback ? s.fallback.url : null, fallbackUntil: st.fallbackUntil || null,
      status, note, failCount: st.failCount || 0, lastError: st.lastError || null,
      intervalMin: st.intervalMin || cadenceOf(s).initial, nextFetchAt: st.nextFetchAt || null,
      lastFetchAt: st.lastFetchAt || null, lastOkAt: st.lastOkAt || null, last: st.last || null,
      items: counts.get(s.id) || 0, newest: nw, ageH, rawNewest: rawNewestOf(st, nw) || null, week: weeklyNew(items, s.id, now),
      runs24h: r24.length, fails24h: r24.filter(r => r.status === 'failed').length, notModified24h: r24.filter(r => r.status === 'not-modified').length,
    };
  });
  const cnt = st => sources.filter(s => s.status === st).length;
  const cand = store.readJSON(store.F.candidates, null);
  return {
    checked: new Date(now).toISOString(),
    summary: { total: sources.length, ok: cnt('ok'), stale: cnt('stale'), dormant: cnt('dormant'), degraded: cnt('degraded'), failing: cnt('failing'), pending: cnt('pending') },
    runs24h: { total: runs.length, ok: runs.filter(r => r.status === 'ok').length, notModified: runs.filter(r => r.status === 'not-modified').length, failed: runs.filter(r => r.status === 'failed').length, created: runs.reduce((n, r) => n + (r.created || 0), 0) },
    store: { items: items.size },
    dataFiles: ['news', 'safety', 'wp', 'experts'].map(k => {
      const j = store.readJSON(FILES[k], {}) || {};
      return { key: k, name: { news: 'AI 治理动态', safety: 'AI 安全动态', wp: 'AI 安全白皮书', experts: '海外观点' }[k], file: 'data/' + path.basename(FILES[k]), updated: j.updated || '', items: (j.items || []).length, sources: (j.sources || []).length };
    }),
    sources,
    candidates: cand ? cand.list : [],
    candidatesChecked: cand ? cand.checked : null,
  };
}

/* ================= 写盘 ================= */
function srcStat(arr) {
  const m = {};
  arr.forEach(i => { m[i.source] = (m[i.source] || 0) + 1; });
  return Object.keys(m).sort((a, b) => m[b] - m[a]).map(k => ({ name: k, count: m[k] }));
}
function spanOf(arr) {
  const ds = arr.map(i => String(i.date || '').slice(0, 10)).filter(Boolean).sort();
  return ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null;
}

/* ================= 往期归档 =================
 * 治理动态、安全动态只展示最近一段（安全 7 天、治理至多 14 天），过了窗口的条目就搜不到了。
 * 每次发布把当前视图里的条目并入归档，保留近 ARCHIVE_DAYS 天（按条目日期），页面与接口搜索时一并检索。 */
const ARCHIVE_DAYS = 90;
const ARCH_SUM = 200;
function archSlim(o, now) {
  const cut = t => (t && t.length > ARCH_SUM ? t.slice(0, ARCH_SUM - 1) + '…' : t);
  const a = { date: o.date, title: o.title, source: o.source, url: o.url };
  if (o.dateBing) a.dateBing = o.dateBing;   // Bing 原来给的时间（已按原文改正，2026-12-05）
  if (o.titleZh) a.titleZh = o.titleZh;
  const sum = o.summaryZh || o.summary; if (sum) a.summary = cut(sum);
  ['type', 'sev', 'score', 'tier', 'tag', 'added'].forEach(k => { if (o[k] != null && o[k] !== '') a[k] = o[k]; });
  /* 英文版（2026-11-28）：中文原文的存 titleEn / summaryEn；英文原文的 summary 存的是中译，原文摘要另存 summaryEn，英文模式的往期卡片就不会显示中文 */
  if (o.titleEn) a.titleEn = o.titleEn;
  const sumEn = o.summaryEn || (o.titleZh && o.summary && !translate.isZh(o.summary) ? o.summary : ''); if (sumEn) a.summaryEn = cut(sumEn);
  if (o.reasonEn) a.reasonEn = o.reasonEn;
  if (o.enBy) a.enBy = o.enBy;
  if ((o.related || []).length) a.related = o.related;
  /* AI 生成的事件综述与相关法规（2026-12-09）：随卡片进往期，往期不回填、不重新生成 */
  if (o.aiBrief) a.aiBrief = o.aiBrief;
  if (o.aiLaws) a.aiLaws = o.aiLaws;
  if (o.outline) a.outline = o.outline;   // 内容概述（2026-12-30 OV1230）
  if (o.fix) a.fix = o.fix;   // 漏洞「怎么办」（2026-12-23 WL1223 B1）：随卡片进往期
  if (typeof o.inSafety === 'string') a.inSafety = o.inSafety;   // 安全动态里已有同一件事（2026-12-27）：原来没存，页面在往期里按它过滤一直不起作用
  if ((o.also || []).length) a.also = alsoKeep(o.also, ARCH_ALSO).map(x => alsoTr2(withBing({ source: x.source, url: x.url, title: x.title, date: x.date }, x), x));   // 另有报道的译文标题一起存（2026-12-06）
  const cite = aiidCite(o); if (cite) a.aiid = cite;   // AI 事件库事件编号：摘要截短后往期去重仍认得（2026-12-02）
  a.lastShown = new Date(now).toISOString().slice(0, 10);
  return a;
}
/* 往期去重：往期只要上过列表就一直留着，后来并进别的卡片的也不删——安全动态往期 748 张里有 129 张
   已是别的卡片的「另有报道」（College Board 两张互记另有报道；Axios、市场监管总局发布会、AI 事件库同一事件也各有两三张），「看更早的」、搜索、首页 7 天统计里同一件事重复出现。
   ① 人工合并组与 AI 事件库同一事件编号（storyOf）只留一张：当前列表里的优先，其次 lead → 信源等级 → prefer → 分数 → 最近上过列表 → 日期；与它相差 7 天内的并进它的另有报道；
   ② 和留下的卡片互有「另有报道」关系的（它的网址在对方的另有报道里，或对方的网址在它的另有报道里）不再单列：当前列表里的优先，其次最近上过列表的（lastShown）、日期新的。
   被并掉的卡片连同它的另有报道并进留下的那张（当前列表里单列的卡片不记作另有报道），按原文网址打开（/safety?item=）仍能在往期的另有报道里找到；
   当前列表里的卡片不会被并掉 */
const ARCH_FOLD_DAYS = 7;
function archFold(keep, e, skip) {
  const has = new Set([keep.url].concat((keep.also || []).map(x => x && x.url)));
  [alsoTr2(withBing({ source: e.source, url: e.url, title: e.title, date: e.date }, e), e)].concat(e.also || []).forEach(x => {
    if (!x || !x.url || has.has(x.url) || (skip && skip(x.url))) return;
    has.add(x.url); (keep.also = keep.also || []).push(alsoTr2(withBing({ source: x.source, url: x.url, title: x.title, date: x.date }, x), x));
  });
}
function dedupArchive(out, isCur) {
  const ts = e => new Date(e.date).getTime() || 0;
  const rank = e => {
    const st = storyEntry(e), u = String(e.url || '');
    return [isCur(e) ? 1 : 0, st && st.lead && st.lead.test(u) ? 1 : 0, TIER_RANK[e.tier] || 0, st && st.prefer && st.prefer.test(u) ? 1 : 0, Number(e.score) || 0, String(e.lastShown || ''), ts(e)];
  };
  const better = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? -1 : 1; return 0; };
  const curUrls = new Set(out.filter(isCur).map(e => e.url));
  const byUrl = new Map(), owner = new Map();   // 留下的卡片：原文网址 → 卡片；它原有的另有报道的网址 → 卡片
  /* 单列的卡片（当前列表里的，或 ② 里已留下的）不再记作别的卡片的另有报道 */
  const single = u => curUrls.has(u) || (byUrl.has(u) && byUrl.get(u).url === u);
  const drop = new Set(), groups = new Map();
  out.forEach(e => { const k = storyOf(e); if (k) (groups.get(k) || groups.set(k, []).get(k)).push(e); });
  for (const g of groups.values()) {
    const keep = g.length < 2 ? g[0] : g.slice().sort(better)[0];
    g.forEach(e => { if (e !== keep && !isCur(e) && Math.abs(ts(e) - ts(keep)) <= ARCH_FOLD_DAYS * 86400e3) { archFold(keep, e, single); drop.add(e); } });
    storyMain(keep, true);   // 人工指定主条目（2026-12-05）：没写 main 的组不动
  }
  const order = out.filter(e => !drop.has(e)).sort((a, b) => (isCur(b) - isCur(a)) || String(b.lastShown || '').localeCompare(String(a.lastShown || '')) || ts(b) - ts(a));
  /* 只认留下的卡片自己原有的另有报道（直接关系），并进去的卡片带来的不再往下牵连：周报、综述类卡片的另有报道会把不相干的事连到一起 */
  for (const e of order) {
    const host = isCur(e) ? null : owner.get(e.url) || (e.also || []).map(x => x && byUrl.get(x.url)).find(Boolean) || null;
    if (host) { archFold(host, e, single); drop.add(e); continue; }
    byUrl.set(e.url, e);
    (e.also || []).forEach(x => { if (x && x.url && !owner.has(x.url)) owner.set(x.url, e); });
  }
  /* 单列的卡片不再出现在别的卡片的另有报道里 */
  const kept = out.filter(e => !drop.has(e)), keptUrls = new Set(kept.map(e => e.url));
  kept.forEach(e => { if (e.also && e.also.some(x => x && x.url !== e.url && keptUrls.has(x.url))) e.also = e.also.filter(x => !(x && x.url !== e.url && keptUrls.has(x.url))); });
  return kept;
}
/* 往期卡片的来源等级按域名只升不降：
   往期条目存的是当时算的 tier，发布时不重算；域名表（GOV_HOST_RE、ORG_HOST_RE）后来加的站点，往期卡片也跟着升。
   只看域名、只往上调，存过 tier 的才调：往期条目没存 feeds 等信息，整体用 tierOf 重算会把 39 处「机构 / 官方」错降成「媒体」（12-08 线上数据实测）。
   当前列表里的卡片 tier 是现算的，按域名算出来不会比它高，不受影响 */
function archTierUp(e) {
  if (!e || !e.tier || !TIER_RANK.hasOwnProperty(e.tier)) return;
  const h = hostOf(e.origUrl || e.url);
  if (!h || AGG_HOST_RE.test(h)) return;
  const t = GOV_HOST_RE.test(h) ? 'gov' : ORG_HOST_RE.test(h) ? 'org' : '';
  if (t && TIER_RANK[t] > TIER_RANK[e.tier]) e.tier = t;
}
/** 当前视图在前（更新 lastShown），按链接与标题去重，只留近 ARCHIVE_DAYS 天，新→旧 */
function mergeArchive(cur, prev, now, drop) {
  const since = now - ARCHIVE_DAYS * 86400e3, seen = new Set(), out = [], byUrl = new Map();
  if (drop && drop.size) prev = (prev || []).filter(e => !(e && drop.has(e.url)));   // 旧文章晚进库被挡下、收录后很快读到日期的（2026-12-06）
  /* 归档沿用上一版的条目；收录规则收紧后（如多话题辟谣合集不收，2026-11-09），按新规则不再收的旧条目也一并去掉 */
  /* 人工排除表（2026-12-06）：原来只挡新条目，排除前已存进往期的卡片一直留着（12-02 排除的腾讯网「AI、厄尔尼诺与网络安全」至今还在往期里）；现在往期卡片与它们的另有报道也去掉 */
  cur.concat(prev || []).filter(e => e && e.url && new Date(e.date).getTime() >= since && !isRumorRoundup(e.title) && !manualExcluded(e)).forEach(e => {
    const k = normTitleKey(e.title);
    if (seen.has(e.url) || (k && seen.has(k))) {
      /* 同一张卡片（同网址）上一版带着的另有报道，当前这版没有的补回去（2026-12-06）：dedupArchive 把往期卡片并进当前卡片后，
         下一轮当前卡片是重新算的、不带这些，并进来的报道原来会在第二轮丢掉（12-06 同一事件合并时发现，例：BleepingComputer 并进 Anthropic 联合声明） */
      const host = byUrl.get(e.url);
      /* AI 生成的结果同样沿用（2026-12-09）：当前这版卡片没挂上（缓存已清掉）时，用上一版同网址卡片的。
         综述要和这版卡片对得上：拆开了错并的报道、来源掉到 3 个以下时，发布时就没挂，这里也不把旧的带回来。
         要在下面「补回另有报道」之前判断：补回会把拆出去的报道又加回往期卡片，按补回后的算就认不出拆分了。
         只沿用当前生成版本的综述（12-09 A2b）：旧版本重做验不过时缓存里已撤下，这里不能再把往期里的旧版带回来；只在往期、不在当前列表的旧卡片不走这里，照旧保留 */
      if (host && host !== e && e.url === host.url) { const G = require('./aigen'); if (!host.aiBrief && e.aiBrief && (e.aiBrief.v || 1) >= G.BRIEF_V && G.briefFits(host, e.aiBrief)) host.aiBrief = e.aiBrief; if (!host.aiLaws && e.aiLaws) host.aiLaws = e.aiLaws; }
      if (host && host !== e && e.also) { const have = new Set([host.url].concat((host.also || []).map(x => x && x.url))); const add = e.also.filter(x => x && x.url && !have.has(x.url)); if (add.length) host.also = (host.also || []).concat(add); }
      /* 英文沿用（2026-12-06）：这一版卡片没查到英文（标题文字因显示规则微调变了）时，用上一版同网址卡片的，不为此重新送译 */
      if (host && host !== e && e.url === host.url) { if (!host.titleEn && e.titleEn && translate.isZh(host.title)) host.titleEn = e.titleEn; if (!host.summaryEn && e.summaryEn) host.summaryEn = e.summaryEn; }
      return;
    }
    seen.add(e.url); if (k) seen.add(k); out.push(e); byUrl.set(e.url, e);
  });
  /* 归档里沿用下来的旧条目也去残留实体与「继续阅读」尾巴（2026-11-21；归档摘要可能是译文，看不到原文，只去中英文明确的尾巴）；标题末尾的关键词串同当前列表去掉（2026-12-02） */
  out.forEach(e => {
    if (e.related) { const ok = mapLaws(e.title, e.titleZh); e.related = e.related.filter(id => ok.includes(id)); if (!e.related.length) delete e.related; }   // 往期卡片存的关联按现在的规则去掉挂错的（2026-12-28），只减不加
    archTierUp(e);   // 往期卡片的来源等级按域名只升不降（2026-12-09）
    bingFixEntry(e); (e.also || []).forEach(bingFixEntry);   // Bing 时间改正表（2026-12-05）：往期卡片与另有报道
    [e].concat(e.also || []).forEach(x => { if (x && x.source) x.source = networkName(x.source, x.url); });   // 姊妹站稿件的来源名（2026-12-11 B2）
    if (e.also && e.also.some(x => x && manualExcluded(x))) { const a = e.also.filter(x => !(x && manualExcluded(x))); if (a.length) e.also = a; else delete e.also; }   // 人工排除（2026-12-06）
    /* 人工判定「不是同一件事」（events.js NOT_SAME，2026-12-13）：当前这版拆开了，上一版同网址卡片带着的会被「补回」重新挂上（Substack TRACE 分析稿下的美国之音、ABC7、CBS 旧金山），往期卡片也按表拆 */
    /* 人工合并表里登记成别的事件的另有报道同样拆掉（2026-12-13 复审，见 storyClash）：TRACE 卡下的联合早报「三项出口管制法案」、MLQ「SAFE AI Act 草案」 */
    { const own = (storyEntry(e) || {}).id, other = x => { const k = own && x && (storyEntry(x) || {}).id; return !!k && k !== own; };
      if (e.also && e.also.some(x => x && (events.notSame(e, x) || other(x)))) { const a = e.also.filter(x => !(x && (events.notSame(e, x) || other(x)))); if (a.length) e.also = a; else delete e.also; } }
    if (e.sev) e.sev = manualSev(e.url) || sevCap(e.sev, e.title, e.titleZh);   // 综合周报最多到 m（2026-12-06）
    retypeArch(e); if (e.type && new Date(e.date).getTime() >= EVENT_FROM) e.type = eventType(e, e.type);   // 两处分类修正（2026-12-10），只动标题带新词的
    e.title = parse.decodeText(e.title).replace(KEYWORD_TAIL_RE, ''); if (e.titleZh) e.titleZh = manualTitleZh(e) || translate.fixTerms(parse.decodeText(e.titleZh), /克劳德/.test(e.titleZh) ? e.title : '');   // 人工中文标题、Claude 不音译：往期也改（2026-12-30）
    if (e.titleZh && /克劳德[”"」]?\s*[（(]\s*Claude/.test(e.summary || '')) e.summary = translate.claudeZh(e.summary);
    /* 往期卡片原来只去关键词串，标题末尾的站名（「…-新华网」「…_青岛新闻」「… | cyber.gov.au」，12-13 线上往期还有 10 处）与原站截断的标题同当前列表处理（2026-12-13）；另有报道同样 */
    [e].concat(e.also || []).forEach(x => { if (!x || !x.title) return; x.title = stripSite(x.title, x) || x.title; x.title = slugCut(x.title, x.url) || x.title; ['titleZh', 'titleEn'].forEach(k => { if (x[k]) x[k] = stripSite(x[k], x) || x[k]; }); });
    if (e.summary) { const s = caption.stripCaption(parse.dropReadMore(parse.decodeText(e.summary)), { translated: !translate.isZh(e.title) }); if (s) e.summary = s; else delete e.summary; }   // 图片说明（2026-12-13）
    if (e.summaryEn) { const s = caption.stripCaption(e.summaryEn); if (s) e.summaryEn = s; else delete e.summaryEn; }
    /* 开头的网站页头（2026-12-19 HC1219，见 enrich.stripHead）：往期不重译，整理往期时去掉（中文摘要和英文原文摘要）。
       2026-12-20 CC1220 起改用 stripDisclaimer（含 stripHead）：免责声明、致谢句、聚合站残句和当期一样也去（先知社区往期 5 张、第一财经 1 张；去掉后不剩的不显示摘要） */
    if (e.summary) { const s = enrich.stripDisclaimer(e.summary, [e.title, e.titleZh, e.titleEn]); if (s) e.summary = s; else delete e.summary; }
    if (e.summaryEn) { const s = enrich.stripDisclaimer(e.summaryEn, [e.titleEn, e.title]); if (s) e.summaryEn = s; else delete e.summaryEn; }
  });
  const curSet = new Set(cur);
  const res = dedupArchive(out, e => curSet.has(e)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  res.forEach(e => { if (e.also && e.also.length > 1) e.also = alsoByTime(e.also); });   // 往期卡片（含并进来的、上一版补回的）另有报道按时间从新到旧（2026-12-08）
  return res;
}
/* 往期里也跨栏对照（2026-12-27）：登记在合并表里的同一件事，安全动态往期已有卡片的，治理往期那张标 inSafety，页面「看更早的」不再两张
   （TechCrunch 讲 METR 报告那张进了治理往期之后才登记，当前列表的标记管不到）。只认人工合并表，不按相似度。
   随卡片存下来的标记（archSlim），安全动态往期里已经找不到那张卡片时去掉，免得两边都看不到 */
function markArchSafety(newsArch, safetyArch) {
  const own = new Map(), at = new Map();
  (safetyArch || []).forEach(e => { const s = storyEntry(e); if (s && !own.has(s.id)) own.set(s.id, e.url); (e.also || []).forEach(x => { if (x && x.url && !at.has(x.url)) at.set(x.url, e.url); }); });
  (safetyArch || []).forEach(e => at.set(e.url, e.url));
  (newsArch || []).forEach(e => {
    const s = !events.ROUNDUP_EV_RE.test((e.title || '') + ' ' + (e.titleZh || '')) && storyEntry(e), to = (s && own.get(s.id))   // 周报、简报讲好几件事，照样单列
      || (e.inSafety && at.get(e.inSafety));
    if (to) e.inSafety = to; else delete e.inSafety;
  });
  return newsArch;
}
/** 归档文件缺失时：按条目库逐日回放（每天北京时间 12 点的视图），补出过去上过视图的条目 */
function backfillArchive(items, now) {
  const arr = [...items.values()];
  const t0 = Math.min(...arr.map(x => Date.parse(x.discoveredAt || x.date)).filter(Number.isFinite));
  const acc = { news: [], safety: [] };
  if (!Number.isFinite(t0)) return acc;
  const day0 = Math.max(t0, now - ARCHIVE_DAYS * 86400e3);
  for (let t = Date.parse(new Date(day0 + 8 * 3600e3).toISOString().slice(0, 10) + 'T12:00:00+08:00') + 86400e3; t < now; t += 86400e3) {
    const v = buildViews(arr.filter(x => Date.parse(x.discoveredAt || x.date) <= t), t);
    acc.news = mergeArchive(v.news.map(o => archSlim(o, t)), acc.news, now);
    acc.safety = mergeArchive(v.safety.map(o => archSlim(o, t)), acc.safety, now);
  }
  return acc;
}

/* ---------- 谷歌新闻跳转页 → 真正的原文地址（2026-12-30 OV1230）----------
   只在列表里露过一两轮就进了往期的谷歌新闻条目，原来不会再去解地址：往期里 227 条「看原文」还是跳转页，国内打不开、也没有摘要。
   解出来的地址记在条目库（origUrl），这里给往期卡片写上 go；卡片网址不变（分享链接、去重都按它认），页面的「看原文」用 go */
const GN_RE = /^https?:\/\/news\.google\.com\//;
function archLinks(arch, items) {
  const by = new Map(); for (const it of (items && items.values ? items.values() : [])) if (it.origUrl && GN_RE.test(it.url || '')) by.set(it.url, it.origUrl);
  let n = 0; for (const e of arch || []) if (e && GN_RE.test(e.url || '')) { const u = by.get(e.url); if (u && !GN_RE.test(u)) { e.go = displayUrl(u); n++; } }
  return n;
}
/** 还没解开的往期条目（新的在前，最多 max 条），交给 enrich 慢慢补 */
function archPending(items, max) {
  const by = new Map(); for (const it of (items && items.values ? items.values() : [])) if (!it.origUrl && GN_RE.test(it.url || '')) by.set(it.url, it);
  const { needsEnrich } = require('./enrich'), now = Date.now();
  return ['safetyArchive', 'newsArchive'].flatMap(k => ((store.readJSON(FILES[k], null) || {}).items || [])).filter(e => e && by.has(e.url) && !e.go && needsEnrich(by.get(e.url), now, false))
    .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, max || 6).map(e => ({ id: by.get(e.url).id, title: e.title }));
}
/** 要写内容概述的往期卡片：近 14 天，页面会列出来的，加上没上列表、但原文国内可能打不开的（分享链接、搜索会打开它们）。
    */
function outlineArchive(now) {
  const { govShown } = require('./mobile'), { cnMaybe } = require('./linkcheck'), since = now - 14 * 864e5, L = k => ((store.readJSON(FILES[k], null) || {}).items || []).filter(e => e && Date.parse(e.date) >= since);
  return L('safetyArchive').concat(L('newsArchive').filter(e => !e.inSafety && (govShown(e) || cnMaybe(e.go || e.url))));
}

/** 生成并写入全部视图文件；某视图不足 MIN_KEEP 条时保留旧文件（兜底闸门） */
function publish(items, state, opts) {
  const now = (opts && opts.now) || Date.now(), result0 = {};
  const views = buildViews(require('./manual-items').withManual(items, now), now);   // 人工补录条目（2026-12-11，见 manual-items.js）：并进条目库的副本，不写回 state/items.json
  /* AI 生成的事件综述与相关法规（2026-12-09）：worker 发布前生成、存在 state/ai-brief.json、ai-laws.json，这里按卡片网址挂上；出错不影响发布 */
  try { const G = require('./aigen'), n = G.attach(views.safety), g = G.attach(views.news.filter(c => !c.inSafety), true); if (n.brief || n.laws || g.brief) Object.assign(result0, { aiBrief: n.brief + g.brief, aiLaws: n.laws }); } catch (e) { result0.aiError = String(e && e.message || e).slice(0, 120); }
  /* 内容概述（2026-12-30 OV1230，见 outline.js）：只读 state/ai-outline.json，不发请求；出错不影响发布 */
  try { const O = require('./outline'), n = O.attach(views.safety) + O.attach(views.news); if (n) result0.outline = n; } catch (e) { result0.outlineError = String(e && e.message || e).slice(0, 120); }
  /* 漏洞类卡片的「怎么办」（2026-12-23 WL1223 B1，见 vulnfix.js）：只读 state/vulnfix.json 缓存（worker 发布后取数），不发请求；出错不影响发布 */
  try { const n = require('./vulnfix').attach(views.safety); if (n) result0.vulnFix = n; } catch (e) { result0.vulnFixError = String(e && e.message || e).slice(0, 120); }
  const extra = { news: { window: '24h', mode: 'multi' }, safety: { window: '7d', mode: 'multi' }, wp: { window: 'all', mode: 'wp' } };
  const result = result0;
  if (views.skipped && views.skipped.length) result.skipped = views.skipped;   // 单条出错跳过的（2026-12-15 HF1215），worker 的「发布视图」日志里看得到
  ['news', 'safety', 'wp'].forEach(k => {
    const arr = views[k];
    if (arr.length < MIN_KEEP) { result[k] = 'kept-old(' + arr.length + ')'; return; }
    store.writeJSON(FILES[k], Object.assign({ updated: new Date(now).toISOString(), items: arr, sources: srcStat(arr), span: spanOf(arr) }, extra[k]));
    result[k] = arr.length;
  });
  /* 海外观点：人少的时候条数也少，不按 MIN_KEEP 保留旧文件 */
  const exNames = {}, avMap = require('./avatars').map(), avBy = require('./avatars').credits();   // 头像：avatars.js 下载到本站的（没有的页面显示首字母）
  require('./sources').EXPERTS.forEach(e => { exNames[e.id] = Object.assign({ name: e.name, role: e.role, group: e.group }, e.roleEn ? { roleEn: e.roleEn } : {}, e.zh ? { zh: e.zh } : {}, e.followers ? { followers: e.followers, fsrc: e.fsrc || 'X' } : {}, avMap[e.id] ? { avatar: avMap[e.id] } : {}, avMap[e.id] && avBy[e.id] ? { avatarBy: avBy[e.id] } : {}); });   // zh：中文名；avatarBy：照片署名
  store.writeJSON(FILES.experts, { updated: new Date(now).toISOString(), windowDays: experts.WINDOW_DAYS, people: exNames, items: views.experts });
  result.experts = views.experts.length;
  store.writeJSON(HOT_POOL_FILE, { updated: new Date(now).toISOString(), news: views.hot.news, safety: views.hot.safety }, false);   // 今日看点的栏目外候选
  result.hotPool = views.hot.news.length + views.hot.safety.length;
  /* 往期归档：首次缺失时回放补齐，之后每次发布并入当前视图 */
  const archKeys = { safety: 'safetyArchive', news: 'newsArchive' };   // 先算安全动态：治理往期要对照它（markArchSafety）
  let safetyArch = [];
  const prevArch = {}; let filled = null;
  Object.keys(archKeys).forEach(k => { const j = store.readJSON(FILES[archKeys[k]], null); prevArch[k] = j && Array.isArray(j.items) ? j.items : null; });
  if (Object.values(prevArch).some(v => !v)) filled = backfillArchive(items, now);
  /* 旧文章晚进库（2026-12-06）：收录后很快就读到原文发布日期、被挡下的媒体条目（补全前可能上过一轮列表），往期里也去掉；其余往期卡片不动 */
  const staleDrop = new Set(((views.stale && views.stale.blocked) || []).filter(r => r.early).map(r => r.url));
  Object.keys(archKeys).forEach(k => {
    const manualArch = k === 'safety' ? require('./manual-items').archCards(now).filter(o => !views.safety.some(v => v.url === o.url)) : [];   // 事情已过 7 天才补录的，直接进往期（2026-12-24 TS1224）
    const arch = mergeArchive(views[k].concat(manualArch).map(o => archSlim(o, now)), prevArch[k] || (filled && filled[k]) || [], now, staleDrop);
    if (k === 'safety') safetyArch = arch; else markArchSafety(arch, safetyArch);
    arch.forEach(archEn);   // 往期的中文条目补英文（2026-11-28）
    archLinks(arch, items); try { require('./outline').attach(arch); } catch (e) { result.outlineError = String(e && e.message || e).slice(0, 120); }   // 真正的原文地址、内容概述（2026-12-30 OV1230）
    /* 漏洞「怎么办」（2026-12-23 WL1223 B1）：往期里近 30 天、不在当前列表的卡片按缓存补上或更新（当前列表的卡片已在上面挂好，随 archSlim 进来）；更早的不回头改 */
    if (k === 'safety') { try { const VF = require('./vulnfix'), curU = new Set(views.safety.map(o => o.url)); VF.attach(arch.filter(e => !curU.has(e.url)), { since: now - VF.RECENT_DAYS * 86400e3 }); } catch (e) { result.vulnFixError = String(e && e.message || e).slice(0, 120); } }
    store.writeJSON(FILES[archKeys[k]], { updated: new Date(now).toISOString(), windowDays: ARCHIVE_DAYS, items: arch });
    result[k + 'Archive'] = arch.length;
  });
  const health = buildHealth(items, state, views, now);
  if (views.stale) { health.stale = views.stale; result.staleBlocked = views.stale.blocked.length; result.staleOfficial = views.stale.official.length; }   // 旧文章晚进库的记录（2026-12-06），周日内容检查读
  store.writeJSON(FILES.health, health);
  /* 法规复核提醒：近期命中「法规关键词 + 状态变化信号词」的动态（页面按各法规的复核日期过滤） */
  const lr = review.buildReview(items, now, TR_CACHE);
  try { review.markRepeats(lr.laws, require('./api').loadLaws(path.join(store.ROOT, 'ai-law-explorer.html')).detail); } catch (e) { result.reviewRepeatErr = String(e && e.message || e).slice(0, 120); }   // 已记过的变化再被报道：标 repeat（2026-12-25）
  store.writeJSON(FILES.review, { updated: new Date(now).toISOString(), windowDays: review.WINDOW_DAYS, laws: lr.laws });
  result.review = Object.keys(lr.laws).length;
  /* 法规相关动态时间线：与上一版合并（条目库会定期清理，时间线保留窗口内的历史），按日期新→旧、每部法规限额 */
  const ln = review.buildLawNews(items, now, TR_CACHE);
  const prevLn = store.readJSON(FILES.lawNews, null);
  const since = now - review.NEWS_WINDOW_DAYS * 86400e3;
  const lawNews = {};
  new Set(Object.keys(ln.laws).concat(prevLn && prevLn.laws ? Object.keys(prevLn.laws) : [])).forEach(id => {
    const seen = new Set(), arr = [];
    /* 上一版的条目按当前关键词规则重新核对：规则收紧后（如「AI Office」只认欧盟的），以前误配的旧条目不再一直带着 */
    const still = e => !review.excludedSite(e) && (review.lawTitleMatch(e.title, e.titleZh).includes(id) || !!(e.titleZh && review.lawTitleMatch(e.titleZh, e.title, true).includes(id)));   // 历史条目也按站点名单核对（2026-11-14 B2）
    /* 先放这次算出的（已按同一件事合并），再并上一版的历史：已在「另有 N 家报道」里的不再单列，其余同一件事的并进去（2026-11-14 A2：
       原来历史条目原样加回，/law/usny 的 11-10/11 那件事又列了 9 次） */
    const fresh = (ln.laws[id] || []).filter(e => new Date(e.date).getTime() >= since);
    fresh.forEach(e => { seen.add(normTitleKey(e.title)); seen.add(e.url); (e.also || []).forEach(a => seen.add(a.url)); arr.push(e); });
    (prevLn && prevLn.laws && prevLn.laws[id] || []).filter(still)
      .filter(e => new Date(e.date).getTime() >= since)
      .sort((a, b) => b.date.localeCompare(a.date))
      .map(e => (e.official && tierOf({ url: e.url, source: e.source }) !== 'gov' ? Object.assign({}, e, { official: false }) : e))   // 旧文件里按 policy 信源标的「官方」重新判断（EU AI Act Newsletter 不是官方，2026-11-14）
      .forEach(e => { const k = normTitleKey(e.title); if (!k || seen.has(k) || seen.has(e.url)) return; seen.add(k); seen.add(e.url); if (!review.mergeInto(arr, e)) arr.push(e); });
    arr.sort((a, b) => b.date.localeCompare(a.date));
    if (arr.length) lawNews[id] = arr.slice(0, review.NEWS_PER_LAW || 30);
  });
  store.writeJSON(FILES.lawNews, { updated: new Date(now).toISOString(), windowDays: review.NEWS_WINDOW_DAYS, laws: lawNews });
  result.lawNews = Object.values(lawNews).reduce((n, a) => n + a.length, 0);
  return { result, health };
}

/**
 * 首次启用新引擎时，把旧版数据文件里的条目导入条目库（发现时间记为旧文件的更新时间），
 * 保证切换当下页面内容不断档。按旧文件里的 feed / source 名称对应到信源 id。
 */
function seedFromDataFiles(items) {
  if (items.size) return 0;
  let n = 0;
  const byName = {};
  SOURCES.forEach(s => s.views.forEach(v => { const k = v + '|' + s.name; if (!byName[k]) byName[k] = s.id; }));
  ['news', 'safety', 'wp'].forEach(v => {
    const j = store.readJSON(FILES[v], null);
    if (!j || !Array.isArray(j.items)) return;
    j.items.forEach(old => {
      let feed = old.feed === 'AIHOT' ? (v === 'news' ? 'aihot-selected' : 'aihot-all') : byName[v + '|' + (old.feed || old.source)];
      if (!feed || !old.title || !old.url) return;
      const id = old.scoreBy === 'benchmark' ? null : identityOf(old);
      if (!id) return;
      const ex = items.get(id);
      if (ex) { if (!ex.feeds.includes(feed)) ex.feeds.push(feed); return; }
      const discoveredAt = j.updated || new Date().toISOString();
      const t = decideTimeline(old.date, discoveredAt);
      const it = { id, url: old.url, title: old.title, summary: old.summary || '', source: old.source, date: t.date,
        discoveredAt, feeds: [feed], seeded: true };
      ['aihotUrl', 'score', 'scoreBy', 'category', 'reason', 'selected'].forEach(k => { if (old[k] != null && old[k] !== '') it[k] = old[k]; });
      if (it.scoreBy === 'local') { delete it.score; delete it.scoreBy; }
      if (t.backfill) it.backfill = true;
      items.set(id, it);
      n++;
    });
  });
  return n;
}

module.exports = { archLinks, archPending, outlineArchive, markArchSafety, _roundup: { isRoundup, roundupsLast }, _hotKeep: { hotKeepUrls, hotKept, selectWithMust, HOT_KEEP_AGE }, networkName, NETWORK_SITES, workerViews, _stale: { staleOf, STALE_DAYS, STALE_EARLY_MS }, enTexts, archTexts, _research: { RESEARCH_FLOOR, RESEARCH_PER_SRC, RESEARCH_SKIP_RE }, displaySource, shownSummary, tidyTitle, stripSite, slugCut, _topic: { govOffTopic, safetyOffTopic, personalCase, personalCaseOf, manualExcluded, manualKept, digestTitle, govTitle: t => govTitle(t), isSafety: (t, b, s, z) => isSafety(t, b, s, z, true), GOV_OFFTOPIC, SITE_SUFFIX_RE }, _wpClean: { wpClean, wpNiceTitle }, publish, buildViews, buildHealth, seedFromDataFiles, FILES, HOT_POOL_FILE, _archive: { archSlim, mergeArchive, backfillArchive, archTierUp, ARCHIVE_DAYS }, _merge: { storyClash, dedupSimilar, dedupByTitle, mergeStories, alsoOf, withAlsoManual, storyOf, storyEntry, storyMain, aiidCite, foldPersonalSocial, bingFixOf, BING_FIX }, _tier: { tierOf, heatOf, heatBonus, SAFETY_MIN, TIER_BONUS, RISING_MIN }, _wp: { decorate, wpDocOk, wpAggOk, isWhitePaper, WP_PDF_RE, WP_NISTNO_RE, EVERGREEN_WP, WP_PENDING_MAX, WP_PENDING_DAYS }, _gov: { GOV_TITLE_RE, GOV_EXCL_RE, govTitle, govExcluded }, _sum: { summaryRelevant, hasSummary, hideNoSummary }, _safety: { safetyType, retypeArch, safetySev, sevCap, manualTitleEn, SEV_NORM, safetyGovOnly, arxivStale, SAFETY_EXCL_RE, SAFETY_PROMO_RE, isSafety, localScore, viewPref } };
