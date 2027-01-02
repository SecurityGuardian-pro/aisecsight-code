/**
 * 法规复核提醒：法规状态（草案→通过→生效、修订、推迟、废止……）是人工维护的静态数据，不会自动更新。
 * 这里从条目库里找出近 WINDOW_DAYS 天发布、标题同时命中「某部法规的专属关键词」与「状态变化信号词」的动态，
 * 写入 data/law-review.json；页面再与每部法规的复核日期比较，只提示复核之后出现的动态。
 *
 * - 只看标题（含中文译名），不看摘要：摘要里顺带一提的法规名太多，容易误报。
 * - 关键词按法规逐条登记（id 与页面 LAWS 一致），刻意写得具体（法规全称、编号、法域 + AI 立法词），
 *   避免「欧盟」「标识」这类泛词把无关新闻都算进来。
 * - 只提醒、不改数据：是否真的需要改状态，由人工核对官方原文后决定。
 */
'use strict';
const { SOURCES, LAW_NEWS_EXCLUDE_SITES } = require('./sources');
const { normTitleKey, clean } = require('./parse');
const translate = require('./translate');
const events = require('./events');   // 同一件事只列一条（2026-11-13 A2）；events 也引用本文件的 lawTitleMatch，在函数里用时两边都已加载

const WINDOW_DAYS = 14;
const PER_LAW = 6;
/* 学术论文源不反映法规状态（且 preemption 等词在论文里另有含义） */
const SKIP_FEED_RE = /^arxiv/;

/* 状态变化信号词（标题须至少命中一个） */
const SIGNAL_RE = /(通过|生效|施行|实施|发布|印发|公布|出台|修订|修正|修改|征求意见|草案|审议|签署|批准|废止|撤销|撤回|推迟|延期|延后|暂缓|搁置|叫停|否决|立法|起诉|诉讼|裁定|判决|裁决|新版|正式|落地|细则|配套|指南|指引|备案|执法|处罚|罚款|表决|提交|宣布|启动|调整|简化|加强|豁免|过渡期|时间表|截止|in effect|now law|kicks? in|pass(es|ed)?\b|sign(s|ed)?\b|enact|effective|takes? effect|in force|enters? into force|amend|revis|repeal|rescind|revok|delay|postpone|paus|veto|withdr[ae]w|draft|consult|publish|releas|adopt|approv|ratif|implement|guidance|guideline|code of practice|\bvotes?\b|introduc|propos|update|final|launch|enforce|\bfines?\b|lawsuit|\bsues?\b|court|violat|complaint|investigat|违反|违规|调查|block|strike down|struck down|moratorium|preempt|deadline|timeline|simplif|exempt|grace period|strengthen|urges?\b)/i;
/* 与法规状态无关的标题（融资、行情、招聘、会议广告等） */
const NOISE_RE = /(融资|估值|股价|美股|港股|A股|ETF|基金|招聘|课程|培训|报名|直播|webinar|register now|podcast|播客)/i;

/** [法规 id, 标题须命中的正则, 命中则排除的正则（可选）] */
const RULES = [
  ['coe', /框架公约|Framework Convention on (AI|Artificial)|Council of Europe.{0,40}(\bAI\b|artificial)|欧洲委员会.{0,10}(人工智能|AI)/i],
  ['un', /联合国.{0,15}(人工智能|AI).{0,10}(决议|科学小组|全球对话|治理)|\bUN\b.{0,30}(\bAI\b|artificial intelligence).{0,30}(resolution|scientific panel|global dialogue)|A\/RES\/78\/265/i],
  ['oecd', /OECD.{0,20}(\bAI\b|人工智能|artificial)|经合组织.{0,10}(人工智能|AI)/i, /亚太经合组织|\bAPEC\b|Asia-Pacific Economic/i],   // 「亚太经合组织峰会前的中美互动」不是 OECD（2026-11-14 B2）
  ['g7', /广岛.{0,6}(AI|人工智能)|Hiroshima AI|\bG7\b.{0,30}(\bAI\b|人工智能|artificial)/i],
  ['bletchley', /布莱奇利|Bletchley|\bAI (Safety|Action|Impact) Summit|人工智能(安全|行动|影响)峰会/i],
  ['gggi', /全球人工智能治理(倡议|行动计划)|Global AI Governance (Initiative|Action Plan)|世界人工智能合作组织/i,
    /^(?!.*(发布|提出|修订|更新|印发|\blaunch|\breleas|\bunveil|\bpublish|\brevis)).*(出席[^，。]{0,40}(会议|论坛|理事会|峰会|大会|开幕式)|\battend(s|ed|ing)?\b.{0,60}\b(meeting|forum|council|summit|conference)\b)/i],   // 2026-12-20 CC1220：领导人「出席…会议 / 论坛 / 理事会」的外交活动稿只是讲话里提到倡议，倡议本身没变（使馆稿「王毅出席世界人工智能合作组织理事会全体会议」触发横幅）；标题同时写了发布、修订倡议的照常算
  ['euact', /EU AI Act|European AI Act|AI Act.{0,40}(\bEU\b|Europe|Brussels|Commission)|(\bEU\b|Europe|Brussels|Commission).{0,40}AI Act|欧盟.{0,8}(AI|人工智能)\s*法|\bthe AI Act\b|\bGPAI\b|通用目的人工智能|通用人工智能.{0,6}行为准则|(\bEU\b|European|Europe's|欧盟|欧洲)\s*(AI Office|人工智能办公室)|\bthe (European )?AI Office\b/i],
  ['omnibus', /Digital Omnibus|AI Omnibus|数字综合|数字(简化)?一揽子|简化一揽子/i],
  /* 数据 / GDPR 部分（COM(2025) 837）：要同时提到一揽子和数据类法规；复核提醒里命中它时不再重复报 gdpr、omnibus（见 matchLaws 的 SUPERSEDE） */
  ['omnibus_data', /COM\(2025\)\s?837|2025\/0360|Omnibus VII|(Digital Omnibus|数字综合|数字(简化)?一揽子|简化一揽子)[\s\S]{0,40}(GDPR|ePrivacy|Data Act|数据法|数据保护|个人数据|NIS2|Cookie)|(GDPR|ePrivacy|Data Act|数据法|数据保护|个人数据|NIS2|Cookie)[\s\S]{0,40}(Digital Omnibus|数字综合|数字(简化)?一揽子|简化一揽子)/i],
  ['eu_gpai_cop', /(GPAI|General[- ]Purpose AI) Code of Practice|通用目的人工智能行为准则|通用人工智能.{0,6}行为准则/i],
  /* 2026-12-06 健康检查第 4 项：禁止类 AI 实践指南原先没有规则，委员会 12-02「Consultation on the draft guidelines on prohibited practices for AI systems generating…」没进复核提醒 */
  ['eu_gl_prohib', /guidelines? on (the )?prohibit(ed|ion)[^.]{0,60}practices|prohibited (AI |artificial intelligence )?practices[^.]{0,20}guidelines?|guidelines?[^.]{0,30}prohibited (AI |artificial intelligence )?practices|禁止(类|性|的)?\s*(AI|人工智能)?\s*(实践|做法|行为)[^，。]{0,6}指南/i],
  ['eu_tcop', /Code of Practice on (the )?(marking|labell?ing|transparency)|transparency code of practice|AI[- ]generated content.{0,30}Code of Practice|生成内容.{0,8}(透明度)?行为准则/i],
  ['eu_cra', /Cyber Resilience Act|网络韧性法/i],
  ['eu_pld', /Product Liability Directive|产品责任指令/i],
  ['eu_sandbox', /(AI|人工智能)\s*监管沙盒.{0,4}实施(条例|细则|法规)|监管沙盒实施条例|(AI )?regulatory sandbox(es)?.{0,40}implementing (act|regulation)|implementing (act|regulation).{0,80}(AI )?regulatory sandbox|\b2026\/2487\b/i],   // 2026-11-16 收录
  /* GDPR 被大量报道顺带提及：只认讲它本身修改 / 简化 / 推迟的标题（第 4 项：必须同时命中） */
  ['gdpr', /\bGDPR\b|通用数据保护条例/i, /不提\s*(GDPR|通用数据保护条例)|without mentioning GDPR|not (to )?mention GDPR/i, /amend|revis|reform|omnibus|simplif|repeal|delay|postpone|overhaul|修订|修改|修正|简化|改革|一揽子|推迟|废止/i],
  ['csl', /网络安全法|China'?s? Cybersecurity Law/i],
  ['dsl', /数据安全法|Data Security Law/i],
  ['pipl', /个人信息保护法|\bPIPL\b/i, /韩国|Korea|PIPA/i],
  ['algo', /算法推荐|算法备案|Algorithm(ic)? Recommendation/i],
  ['deep', /深度合成|deep synthesis/i, /深度合成工具安全指南|YD\/T\s?7630/i],
  ['genai', /生成式人工智能服务管理(暂行)?办法|生成式人工智能服务.{0,10}备案|Interim Measures.{0,40}Generative AI/i],
  ['ndsr', /网络数据安全管理条例|Network Data Security Management/i],
  ['gbt45654', /GB\/T\s*45654|生成式人工智能(服务)?安全基本要求/i],
  ['gbt45652', /GB\/T\s*45652|生成式人工智能.{0,8}(预训练|优化训练数据).{0,10}安全规范/i],
  ['gbt45674', /GB\/T\s*45674|生成式人工智能.{0,8}数据标注.{0,10}安全规范/i],
  ['agent', /智能体规范应用|智能体.{0,10}(实施意见|创新发展.{0,4}意见)/i],
  ['cn_techexp', /禁止出口限制出口技术目录|技术出口.{0,6}(临时)?登记|中国\s?AI\s?禁令|Catalogue of Technologies Prohibited/i],   // 2026-11-13 收录
  ['cn_incident_report', /网络安全事件报告管理办法|网络安全事件分级指南|(Cyber ?security|Network Security) Incident Report(ing)? (Management )?Measures|Measures for (the Administration|Management) of (National )?Cyber ?security Incident Report/i],   // 2026-12-01 收录
  ['anthro', /拟人化互动|拟人化.{0,8}(服务|办法)|anthropomorphic/i],
  ['cnsz', /深圳.{0,12}人工智能产业促进条例/i],
  ['cnsh', /上海.{0,12}促进人工智能产业发展条例/i],
  ['cngz', /广州.{0,12}人工智能发展促进条例|Guangzhou.{0,40}Regulations? on Promoting (the )?Development of (Artificial Intelligence|AI)/i],   // 2026-12-09 收录
  ['ailaw', /人工智能法(?![案治学律规])|China\b.{0,60}(\bAI\b|artificial intelligence)( \(AI\))?[ -](law|legislation)\b(?! (enforcement|firm))/i, /建议稿|AI Act|\bEU\b|Europe|Official Journal|协调标准|官方公报|欧盟|欧洲|韩国|日本|意大利|越南|美国|英国|加州|加利福尼亚|科罗拉多|德州|德克萨斯|得克萨斯|伊利诺伊|纽约|康涅狄格|夏威夷|犹他|州议会|州长|巴西|加拿大|马来西亚|印度|尼日利亚|非洲|蒙大拿|哈萨克|埃及|\bEU\b|Europe|Korea|Japan|Italy|Colorado|Texas|California|Brazil|Canada|India\b|Nigeria|Africa|Montana|Kazakh|Egypt|American|Basic Act/i],   // 2026-12-28：「印度需要人工智能法吗」「蒙大拿州依据新人工智能法首次定罪」「非洲人工智能法律会议」被关联到我国草案
  ['cn_aiplan', /新一代人工智能发展规划|国发〔2017〕35号|New Generation (AI|Artificial Intelligence) Development Plan/i],   // 2026-12-04 收录
  ['cn_aiethics', /新一代人工智能伦理规范|Ethical Norms for (the )?New Generation (AI|Artificial Intelligence)/i],   // 2026-12-04 收录
  ['cn_aiplus', /深入实施[“"]?人工智能\+[”"]?行动的意见|国发〔2025〕11号|Opinions on (Deepening|Further Implementing) the [“"]?AI ?(\+|Plus)[”"]? (Initiative|Action)/i],   // 2026-12-04 收录
  ['cn_ethreview', /人工智能科技伦理(审查与服务|管理服务)办法|工信部联科〔2026〕75号|(AI|Artificial Intelligence) (S&T |Science and Technology )?Ethics Review and Services/i],   // 2026-12-04 收录
  ['eu_hleg_ethics', /Ethics Guidelines for Trustworthy (AI|Artificial)|可信(AI|人工智能)伦理指南|\bALTAI\b|Assessment List for Trustworthy/i],   // 2026-12-04 收录
  ['eo13859', /13859\s*号|(\bEO|E\.O\.|Executive Order)\s*(No\.\s*)?13859|Maintaining American Leadership in (AI|Artificial)/i],   // 2026-12-04 收录
  ['ustakeitdown', /TAKE IT DOWN Act|TAKE IT DOWN\s*法|TakeItDown\.ftc\.gov/i],   // 2026-12-04 收录
  ['eobiden', /\b14110\b|拜登.{0,12}(AI|人工智能).{0,8}行政令|Biden.{0,30}(\bAI\b|artificial intelligence).{0,10}(executive )?order/i],
  ['eotrump', /\b14179\b|Removing Barriers to American Leadership in (AI|Artificial)/i],
  ['usplan', /America'?s AI Action Plan|(\bUS\b|U\.S\.|White House|美国|白宫).{0,20}(\bAI\b|人工智能)\s*行动计划|美国(AI|人工智能)行动计划/i],
  ['eo14409', /14409\s*号|(\bEO|E\.O\.|Executive Order)\s*(No\.\s*)?14409|Promoting Advanced (AI|Artificial Intelligence) Innovation and Security|促进先进(AI|人工智能)创新与安全|covered frontier models?|(\bAI\b|\bSI\b|人工智能|超级智能)\s*(cybersecurity|网络安全)\s*(clearinghouse|清算所)|Gold Eagle.{0,60}(clearinghouse|清算所|vulnerab|漏洞|\bCISA\b|cyber|网络安全)|(clearinghouse|清算所|vulnerab|漏洞|\bCISA\b|cyber|网络安全).{0,60}Gold Eagle/i],   // 2026-12-04 收录
  ['uspre', /\b14365\b|National Policy Framework for (AI|Artificial)|preempt.{0,40}(state|州)|(state|federal).{0,40}preempt|联邦.{0,8}(优先|取代|压倒).{0,8}州|州.{0,8}(AI|人工智能).{0,8}(法|立法).{0,10}(暂停|禁令|冻结)|(state|states').{0,20}(\bAI\b).{0,20}(law|regulation).{0,20}moratorium|moratorium.{0,30}(state|states').{0,20}\bAI\b/i],
  ['usnist', /AI RMF|AI Risk Management Framework|人工智能风险管理框架|NIST AI 100-1|SI RMF|Super ?Intelligence Risk Management Framework|超级智能风险管理框架|SP 2400-101/i],   // 2026-12-13：AI RMF 的后续版本改名《超级智能风险管理框架》2.0（SI RMF 2.0，NIST SP 2400-101 初稿，12-09 征求意见），原规则只认 AI RMF
  ['usgreat', /Great American AI Act|伟大美国(AI|人工智能)法|\b(CREATE|LIFT) AI (Act\b|法)|H\.?R\.? ?(2385|5584)\b/i],   // 2026-12-20 CC1220：CREATE AI 法（H.R. 2385）、LIFT AI 法（H.R. 5584）是 usgreat 已记的 10 项法案之二，进展归到 usgreat，不再落进「可能尚未收录」
  ['usco', /Colorado AI Act|Colorado.{0,20}(\bAI\b|artificial intelligence).{0,15}(law|act|bill|regulat|rule)|科罗拉多.{0,12}(AI|人工智能).{0,8}(法|规则|监管)|SB ?24-?205|SB ?26-?189/i],
  ['usca_tfaia', /\bSB ?53\b|\bTFAIA\b|Transparency in Frontier (AI|Artificial)|前沿(AI|人工智能)透明|California'?’?s? (frontier )?AI safety (law|bill)|(加州|加利福尼亚州?).{0,12}(AI|人工智能)安全法|(California|加州|加利福尼亚|Bauer-Kahan|鲍尔-卡汉)[^。]{0,60}(\bAB ?1\b(?![\d.])|\bASSURE\b)|(\bAB ?1\b(?![\d.])|\bASSURE Act\b)[^。]{0,60}(California|加州|加利福尼亚|Bauer-Kahan|鲍尔-卡汉)|(\bAI\b|frontier|人工智能|前沿)[^。]{0,40}\bASSURE Act\b|\bASSURE Act\b[^。]{0,40}(\bAI\b|frontier|人工智能|前沿)|AI Safety Standards, Uniform Review/i],   // 2026-12-13：AB 1《AI 安全标准、统一审查与执行法》（ASSURE，12-07 提出，拟扩大 SB 53 覆盖范围）。AB 1 要有加州上下文，不认 AB 1018、AB 1405 等；11-03：「OpenAI 希望加利福尼亚州加强其新通过的 AI 安全法」（Mashable）说的就是 SB 53，原规则没认出、误报为「可能尚未收录」
  ['usca_ab2013', /\bAB ?2013\b|Training Data Transparency/i, /New York|Hochul|纽约|霍楚尔|霍赫尔|\bA ?6578/i],   // 2026-12-25：纽约的同名法是 usny_a6578
  ['usca_sb942', /\bSB ?942\b|California AI Transparency Act|加州.{0,8}(AI|人工智能)透明度法/i],
  ['usca_sb243', /\bSB ?243\b|Companion Chatbot|伴侣(聊天)?机器人.{0,8}法/i],
  ['usca_ab1609', /\bAB ?1609\b|Right to Human Customer Service|人工客服权利法|(human customer service|customer[- ]service chatbots?|客服聊天机器人|人工客服).{0,40}(\blaw\b|\bact\b|\bbill\b|法案|法律|立法|新法)/i],   // 2026-12-11 收录（州长 2026-09-28 签署，2027-01-01 生效）
  ['ustx', /\bTRAIGA\b|\bHB ?149\b|Texas Responsible (AI|Artificial Intelligence)|(Texas|德州|得克萨斯|德克萨斯).{0,20}(\bAI\b|artificial intelligence|人工智能).{0,12}(law|act|bill|governance|法)/i],
  ['usil', /\bHB ?3773\b|Illinois.{0,40}(\bAI\b|artificial intelligence).{0,30}(hiring|employment|employer|Human Rights Act)|伊利诺伊.{0,12}(AI|人工智能).{0,8}(就业|招聘)/i],
  ['usil_sb315', /\bSB ?315\b|Artificial Intelligence Safety Measures Act|Illinois.{0,25}(\bAI\b|artificial intelligence).{0,15}(law|act|bill|regulat|safety)|伊利诺伊.{0,12}(AI|人工智能).{0,8}(安全)?(法|监管)/i, /hiring|employment|employer|就业|招聘/i],
  ['usca_sb947', /\bSB ?947\b|No Robo Bosses|机器人老板/i],
  ['usca_cppa', /\bCPPA\b|California Privacy Protection Agency|CalPrivacy|加州隐私保护局|\bADMT\b.{0,20}(rule|regulation)/i],
  ['usca_audit', /\bSB ?813\b|\bAB ?1405\b|N-9-26|independent verification organi[sz]ation|AI auditor registry|California.{0,40}kill switch|kill switch.{0,40}California|加州.{0,12}(关停开关|紧急关闭|独立审计)/i],
  /* 「纽约新 AI 法禁止机器人对未成年人…」这类标题讲的是 S9051-B（AI 陪伴），不算 RAISE（2026-11-07 误报） */
  ['usny', /RAISE Act|\bS ?8828\b|\bS ?6953|New York.{0,30}(frontier|AI safety|AI law|AI Act)|纽约.{0,12}(RAISE|前沿|人工智能(安全)?法)|纽约.{0,6}(AI|人工智能)\s*(监管|安全)\s*新规/i, /minors?\b|children|\bkids?\b|teens?\b|chatbots?|\bbots?\b|companion|deepfakes?|provenance|training data|未成年|儿童|青少年|聊天机器人|陪伴|深度伪造|内容来源|训练数据|\bNYC\b|New York City|纽约市|Local Law 144|\bAEDT\b|\b(employers?|hiring)\b|雇主|招聘|too friendly|sycophan|过于友好|谄媚/i],   // 2026-12-28：纽约市的招聘算法法（Local Law 144）、讲第 48 条「AI 太友好」的不算 RAISE；2026-12-25：标注深度伪造、公开训练数据的是另外两部（usny_s6954、usny_a6578）
  ['usny_s6954', /\bS ?6954|\bA ?6540|Stop Deepfakes Act|Digital Content Provenance Act|(New York|Hochul).{0,60}(deepfakes?|provenance)|(纽约|霍楚尔|霍赫尔).{0,30}(深度伪造|内容来源|来源标记)|阻止深度伪造法|数字内容来源法/i, /election|political ad|sexual|intimate|nudif|选举|竞选|色情|私密/i],
  ['usny_a6578', /\bA ?6578|\bS ?6955|(New York|Hochul).{0,60}training data|(纽约|霍楚尔|霍赫尔).{0,30}训练数据/i],
  ['usct', /\bCART Act\b|Connecticut.{0,30}(\bAI\b|artificial intelligence|online safety).{0,20}(law|act|bill)|康涅狄格.{0,12}(AI|人工智能|在线安全)/i],
  ['ushi', /Hawaii.{0,30}(\bAI\b|artificial intelligence|chatbot)|夏威夷.{0,12}(AI|人工智能)/i],
  ['usny_art47', /(一般商业法|General Business Law|\bGBL\b|\bGBS\b).{0,8}(第\s*47\s*条|Art(icle|\.)?\s*47\b)|AI Companion Models? (law|safeguards?)|AI ?陪伴模型/i],   // 2026-12-09 收录（纽约 2025 年第 58 章第 U 部分）
  ['usny_s9051', /too friendly.{0,40}New York|过于友好.{0,20}纽约|\bS ?9051\b|\bA ?10379\b|New York.{0,40}(chatbot|AI companion)|New York.{0,30}AI (law|bill).{0,60}(minors?\b|children|\bkids?\b|teens?\b)|纽约.{0,20}(人工智能|AI).{0,10}法.{0,30}(未成年|儿童|青少年)|Hochul.{0,40}(chatbot|AI companion)|纽约.{0,20}(聊天机器人|AI ?陪伴|人工智能陪伴)/i, /\btoys?\b|玩具|\bS ?9408\b|\bA ?11144\b|^(?!.*(\bS ?9051|\bA ?10379|第\s*48\s*条|Art(icle|\.)?\s*48\b)).*((一般商业法|General Business Law|\bGBL\b|\bGBS\b).{0,8}(第\s*47\s*条|Art(icle|\.)?\s*47\b)|AI Companion Models?\b|AI ?陪伴模型)/i],   // 2026-12-01：S9408-A AI 聊天机器人玩具暂停令是另一部法律，排除；2026-12-09：只讲第 47 条（AI 陪伴模型，usny_art47）、没提 S9051 / 第 48 条的不算
  /* 犹他：须指向这部法本身（人工智能政策法 / AI 法案 / SB149·226·332）；州长的 AI 行政令等其他文件不算（2026-10-09） */
  ['usut', /Utah.{0,30}(\bAI\b|artificial intelligence).{0,20}(policy|law|act)|\bUtah\b.{0,40}\bSB ?(149|226|332)\b|犹他.{0,12}(AI|人工智能)(政策)?法|犹他.{0,20}SB ?(149|226|332)/i],
  ['usmn_nudify', /Minnesota.{0,40}(nudif|\bAI\b.{0,12}\blaw)|nudif\w*.{0,40}Minnesota|\bHF ?1606\b|325E\.91|明尼苏达.{0,15}(AI|人工智能|脱衣|裸)/i],
  ['kr', /(Korea|韩国).{0,30}(\bAI\b|人工智能).{0,12}(Basic Act|Framework Act|基本法)|AI Basic Act|人工智能基本法/i],
  ['jp', /(Japan|日本).{0,30}(\bAI\b|人工智能).{0,20}(\bAct\b|\bLaw\b|法|基本计划|Basic Plan)|AI Promotion Act/i],
  ['it_ai', /(意大利|Italy|Italian|Italia).{0,30}(\bAI\b|人工智能|intelligenza artificiale|artificial intelligence).{0,20}(法|\blaw\b|legge)|legge\s*(n\.?\s*)?132\/2025|\bn\.\s*132\/2025\b/i],   // 2026-11-19 收录
  ['vn_ai', /(越南|Vietnam|Viet Nam).{0,30}(\bAI\b|人工智能|artificial intelligence|trí tuệ nhân tạo).{0,20}(法|\blaw\b|luật)|134\/2025\/QH15/i],   // 2026-11-19 收录
  ['sg', /Singapore.{0,30}(\bAI\b|artificial intelligence).{0,20}(framework|governance)|新加坡.{0,12}(AI|人工智能).{0,12}(框架|治理)|Model AI Governance Framework|AI Verify/i],
  ['au', /Australia.{0,30}(\bAI\b|artificial intelligence).{0,30}(guardrail|regulat|\blaw|plan)|澳大利亚.{0,12}(AI|人工智能)|National AI Plan/i],
  ['in', /India.{0,30}(\bAI\b|artificial intelligence).{0,30}(guideline|governance|regulat|\blaw|rules)|印度.{0,12}(AI|人工智能).{0,12}(治理|指南|监管|规则)|IT Rules.{0,30}(synthetic|\bAI\b)|(\bAI\b|artificial intelligence) (law|bill|act)\b.{0,25}India|(Vaishnaw|MeitY).{0,60}(\bAI\b|artificial intelligence)|印度.{0,12}人工智能法/i],
  ['uk', /(\bUK\b|U\.K\.|Britain|British|英国).{0,30}(\bAI\b|artificial intelligence|人工智能).{0,30}(bill|regulat|\blaw|white paper|法案|监管|立法|白皮书)|英国.{0,6}(AI|人工智能)安全研究所|UK AI Securi?ty Institute/i],
  ['ca', /\bAIDA\b|Bill C-27|\bC-27\b|(Canada|加拿大).{0,30}(\bAI\b|artificial intelligence|人工智能).{0,30}(\bact\b|bill|\blaw|regulat|法|立法|监管)/i],
  ['br', /PL ?2338|(Brazil|巴西).{0,30}(\bAI\b|artificial intelligence|人工智能)/i],
  ['iso42001', /(ISO|IEC)[\/\s]*(IEC\s*)?42001|GB\/T\s*45081/i],
  ['iso23894', /(ISO|IEC)[\/\s]*(IEC\s*)?23894/i],
  ['iso42005', /(ISO|IEC)[\/\s]*(IEC\s*)?42005/i],
  ['iso42006', /(ISO|IEC)[\/\s]*(IEC\s*)?42006/i],
  ['iso27090', /(ISO|IEC)[\/\s]*(IEC\s*)?27090/i],
  ['iso22989', /(ISO|IEC)[\/\s]*(IEC\s*)?22989/i],
  ['tc260_ethics', /TC260-005|人工智能应用伦理安全指引/i],
  ['tc260_agentpg', /智能体部署使用安全指引|TC260-PG-20266A/i],
  ['tc260_apppg_sector', /人工智能应用安全.{0,6}(教育|卫生健康|广播电视)|TC260-PG-2026(9|10|11)A/i],   // 2026-12-27：教育技术文件 12-25 征求意见
  ['tc260_apppg', /人工智能应用安全指引|TC260-PG-20268A/i],
  ['tc260_irpg', /生成式人工智能服务安全应急响应|TC260-PG-202515A/i],
  ['owasp_checklist', /(Cybersecurity|Security) (and|&) Governance Checklist|OWASP.{0,30}治理清单/i],
  ['owasp_agentic', /OWASP.{0,40}(Agentic|智能体)|Top 10 for Agentic/i],
  ['owasp_llm', /OWASP.{0,30}(LLM|GenAI|Top 10|Agentic)|LLM Top 10|Top 10 for (LLM|Agentic)/i],
  ['nist_genai', /AI 600-1|Generative AI Profile|生成式(AI|人工智能)概况/i],
  ['nist_ssdf', /\bSSDF\b|800-218/i],
  ['nist_syn', /AI 100-4|NIST.{0,40}synthetic content|synthetic content.{0,40}NIST/i],
  /* 排除：2026-11-27「中新人工智能安全治理框架比对互认文件正式发布」讲的是 YD/T 7173 与新加坡 AI Verify 的比对，不是 TC260 这部框架 */
  ['tc260_aigov', /安全治理框架|AI Safety Governance Framework|AI Security Governance Framework/i, /比对|互认|mapping|crosswalk|AI Verify|YD\/T\s?7173/i],
  ['tc260_govllm', /政务大模型.{0,6}安全规范|TC260-004/i],
  ['gb45438', /45438|生成合成内容标识方法|标识.{0,4}强制性国家标准|YD\/T\s?7287|生成合成音视频标识技术指南/i],
  ['ydt7630', /YD\/T\s?7630|深度合成工具安全指南/i],
  ['ydt7173', /YD\/T\s?7173|系统风险管理能力要求|(AI Verify|新加坡|中新).{0,30}(比对|互认|mapping)|(比对|互认|mapping).{0,30}(AI Verify|新加坡)/i],   // 2026-11-27 收录
  ['ydt7290', /YD\/T\s?72(89|90)|生成合成服务方安全管理/i],   // 2026-11-27 收录；YD/T 7289 是配套评估指南
  ['cnlabel', /生成合成内容标识(办法)?(?!方法)|内容标识办法|AIGC.{0,6}标识(?!方法)/i],
  ['gbt45958', /45958|计算平台安全框架/i],
  ['gbt42888', /42888|机器学习算法安全评估/i],
];

/* ---- 法规相关动态配错（2026-11-14 B2）----
   第 1 项：只靠「国家 / 地区名 + AI」配上的不算，标题（原文或译文任一）还须有这部法规的名称、简称或编号；
   一个法域只收录一部的（巴西、澳大利亚、英国、印度……），「法域 + 法案 / 法律 / 立法 / 监管」视同简称（「巴西 AI 法案」「澳大利亚拟议 AI 安全法案」）。
   这些法规的关键词原来只要「法域 + AI」：「巴西两名律师……操纵法院 AI 被罚」「印尼-新加坡启动 NUSA 项目促进人工智能治理」「英国人工智能安全研究所的基准评估」都配了上去 */
const LAWWORD = /(法案|法律|立法|条例|监管|规则|规定|法(?![院官学律典理务规])|\bbills?\b|\blaws?\b|\bacts?\b|regulat|legislat|\brules?\b)/.source;
/* 法域名与法规词在 40 字以内（前后都算）：「政府对制定新的人工智能法律持开放态度？……向 NDTV 透露印度的人工智能治理路线图」 */
const near = (place, extra) => { const w = '(' + LAWWORD + (extra ? '|' + extra : '') + ')'; return new RegExp('(' + place + ')[^。]{0,40}' + w + '|' + w + '[^。]{0,40}(' + place + ')', 'i'); };
const LAW_NAME_NEED = {
  usny_s6954: [/S ?6954|A ?6540|Digital Content Provenance Act|数字内容来源法/i, near('纽约|New York|Hochul|霍楚尔|霍赫尔')],
  usny_a6578: [near('纽约|New York|Hochul|霍楚尔|霍赫尔')],
  br: [/PL ?2338/i, near('巴西|Brazil')],
  au: [/National AI Plan|国家\s*(AI|人工智能)\s*计划/i, near('澳大利亚|Australia', 'guardrail|护栏')],
  uk: [/white paper|白皮书/i, near('英国|\bUK\b|U\.K\.|Britain|British')],
  sg: [/Model AI Governance Framework|AI Verify|治理(模型)?框架|governance framework/i, near('新加坡|Singapore', '框架|framework')],
  un: [/A\/RES|决议|resolution|科学小组|scientific panel|全球对话|global dialogue/i],
  in: [/IT Rules/i, near('印度|India', '指南|guidelines?')],
  oecd: [/原则|Principles?|Recommendation|建议书|OECD\.AI|观察站|Observatory|报告框架|Reporting Framework/i],
  g7: [/广岛|Hiroshima|行为准则|Code of Conduct|指导原则|Guiding Principles/i],
  coe: [/框架公约|Framework Convention|公约|convention|treaty|条约/i],
  ushi: [/SB ?3001|Act 248|第\s*248\s*号/i, near('夏威夷|Hawaii')],
  usmn_nudify: [/HF ?1606|325E|nudif|脱衣/i, near('明尼苏达|Minnesota')],
  /* 联邦优先：须有联邦 / 各州层面的说法；「针对 xAI 的禁令使明尼苏达州人工智能法的执行暂停」是单个州法被法院暂停，不是联邦优先 */
  uspre: [/14365|National Policy Framework|国家(AI|人工智能)?政策框架|preempt|联邦|federal|Congress|国会|各州|州级|moratorium/i],
  /* 「纽约金融监管机构与加利福尼亚州和伊利诺伊州在 AI 安全领域展开合作」：只有「伊利诺伊 + AI 安全」不算 */
  usil_sb315: [/SB ?315|Safety Measures Act|安全措施法/i, near('伊利诺伊|Illinois')],
  /* 「十二个州刚刚制定了聊天机器人配套规则手册」：泛指各州，不是加州 SB 243 */
  usca_sb243: [/SB ?(243|1119|867)|加州|加利福尼亚|California/i],
  /* 别州也有 AB 1609；「客服聊天机器人法」须是加州的 */
  usca_ab1609: [/加州|加利福尼亚|California|Newsom|纽森|Zbur/i],
};
const nameOk = (id, t, c) => !LAW_NAME_NEED[id] || LAW_NAME_NEED[id].some(re => re.test(t) || re.test(c));
/* 第 2 项：厂商「获得某某认证」「助力某某合规」的通稿不算法规动态（「Aikido Security achieves ISO 42001:2023 certification」「……DYXnet SASE 助力外企安全调用智能体」） */
const VENDOR_CERT_RE = /(获得|取得|通过|荣获|斩获)[^，。]{0,24}(认证|certification)|achiev\w* [^.]{0,40}certification|\bcertified\b|助力[^，。]{0,24}(合规|安全调用|满足|落地)|helps? [^.]{0,30}comply/i;
/* 厂商自己完成 / 通过备案的消息也算通稿（「自变量通用具身大模型 GreatWall 完成『广东省生成式人工智能服务备案』」）；
   网信办等官方发布的备案公告（「关于发布生成式人工智能服务已备案信息的公告」）、「已有 N 款通过备案」这类统计照收 */
const VENDOR_FILING_RE = /(完成|通过|获得)[“"「『]?[^，。]{0,20}备案/;
const FILING_STAT_RE = /已有|累计|共有|\d+\s*(款|个|家|项)|公告|通知/;
const vendorCert = (...ts) => ts.some(t => t && (VENDOR_CERT_RE.test(t) || (VENDOR_FILING_RE.test(t) && !FILING_STAT_RE.test(t))));
/* 第 3 项：加密货币站与内容转载站（名单在 sources.js 的 LAW_NEWS_EXCLUDE_SITES） */
function excludedSite(it) {
  const s = [it.source, it.outlet, it.url, it.origUrl].map(x => String(x || '').toLowerCase()).join(' ');
  return LAW_NEWS_EXCLUDE_SITES.some(x => (x.host && s.includes(x.host.toLowerCase())) || (x.name && s.includes(x.name.toLowerCase())));
}

/* 没有命中任何已收录法规、但标题明确说某部 AI 法律/法案被通过、签署、生效或否决：可能是尚未收录的新法规 */
/* 中文法名多以「…法」结尾（如「人工智能安全法」）：「法」前排除算法、方法、执法、违法等常用词，后排除法规、法院、法律（已单列）等 */
const UNLISTED_RE = /(\bsign|\bpass|enact|enforc|in effect|takes? effect|vetoe[sd]|通过|签署|施行|生效).{0,60}(\bAI\b|artificial intelligence|chatbots?|人工智能|super ?intelligence|超级智能).{0,25}(\blaws?\b|\bbills?\b|\bacts?\b|\bmeasures?\b|法案|法律|条例|(?<![方办做说算想手语文看用写司执守违合非宪民刑])法(?![规院官学律典理务]))|(\bsign|\bpass|enact|vetoe[sd]).{0,30}(\blaws?\b|\bbills?\b|\bmeasures?\b).{0,25}(\bAI\b|artificial intelligence|chatbots?|super ?intelligence)|(\bAI\b|artificial intelligence|chatbots?|人工智能|super ?intelligence|超级智能).{0,40}(\blaws?\b|\bbills?\b|\bacts?\b|法案|法律|条例|(?<![方办做说算想手语文看用写司执守违合非宪民刑])法(?![规院官学律典理务])).{0,40}(\bsign|\bpass|enact|enforc|in effect|takes? effect|veto|通过|签署|施行|生效)/i;
const UNLISTED = '_unlisted';
const UNLISTED_MAX = 12;
/* 同一件事标题写法差得远、相似度认不出来的，按对象归成一条（2026-12-25：AI 芯片出口管制法案 S. 6088 一件事占了 9 条）。S. 6088 签署后收录，收录后从这里删掉 */
const UNLISTED_SAME = [/(?=.*(芯片|晶片|\bchips?\b|\bNvidia\b|英伟达))(?=.*(出口|\bexports?\b|\bAI bill\b|AI 法案))|\bS\. ?6088\b|Export Controls Modernization/i];
const unlistedSame = (a, b) => { const T = e => (e.titleZh || '') + ' ' + (e.title || ''); return UNLISTED_SAME.some(re => re.test(T(a)) && re.test(T(b))); };
/* 「可能尚未收录」专用的排除：读者来信 / 观点汇总栏目，以及不具法律约束力的自愿协议（不是法规）。
   只用于未收录判断，不影响已收录法规的动态匹配（如「AI law enforcement」= 某部 AI 法的执行，仍算线索） */
/* 2026-11-20：「通过评估 / pass evaluations」里的「通过」不是法案通过；「概述 / outlines」的是还没提交的提案大纲（SAFE AI Act 只发了两页大纲，被误列） */
const UNLISTED_NOISE_RE = /(通过(?![^，。]{0,20}(法案|法律|条例))[^，。《》法]{0,12}(评估|测评|测试|审查|审核|考核|认证|检测|验收)|\bpass(es|ing)?\s+((?!bills?\b|acts?\b|laws?\b|measures?\b|legislation\b)[\w-]+\s+){0,3}(evaluations?|tests?|audits?|reviews?|inspections?)\b|\boutlines?\b|概述|大纲|蓝图|readers? (sound off|write|respond)|letters? to the editor|op-?ed\b|读者来信|读者.{0,12}(看法|观点|来信)|non-?binding|not legally binding|voluntary (commitments?|pledges?|agreements?|framework)|不具(有)?法律约束力|无法律约束力|自愿(承诺|协议|准则)|拒绝.{0,8}立法|行业自律)/i;
function isUnlistedLaw(title) {
  const t = String(title || '');
  return !!t && !NOISE_RE.test(t) && !UNLISTED_NOISE_RE.test(t) && UNLISTED_RE.test(t);
}
const unlistedNoise = (...ts) => ts.some(t => t && UNLISTED_NOISE_RE.test(t));

/** 一条标题命中的法规 id（可多部）。ctx 为同一条目另一种语言的标题：排除词与第 4 项必需词在两种标题里都查，
    避免中文译名「《人工智能法》」把欧盟 AI Act 的报道认成中国综合性立法 */
/* 只认原文标题、不认机器译名的法规：「人工智能法」是各国 AI 法的通用译名（印度、埃及、欧盟等），译名命中不能说明是中国综合性立法 */
const ORIG_ONLY = new Set(['ailaw']);
/* ---- 复核提醒收紧----
   SIGNAL_RE 一百多个词，「发布、宣布、启动、加强、备案、正式、launch、update、urges、court」都算，几乎任何相关新闻都触发「待复核」。
   现在分两档：强信号（法规本身的状态变了：通过、签署、生效、修订、推迟、废止、叫停、判决、禁令、征求意见、草案……）才触发；
   弱信号（发布、宣布、启动、备案、指南、调查、起诉、呼吁……）不触发，这些条目照常留在法规详情的相关动态（law-news）里。
   拿不准的词：「拟修订」算强（修订）；「表决」「审议」「批准」算强（立法程序的一步）；「立法」「提交」「出台」「起诉 / 诉讼」算弱
   （泛谈立法、提交新法案、介绍已出台的法、刚起诉还没有裁定）；「公布 / 印发」只在后面紧跟书名号时算强（「国务院公布《……条例》」，不含「OpenAI 公布 EU AI Act 下的方案」）；
   「实施」只认「正式 / 开始 / 起 / 将 / 全面 / 即将实施」（不含「实施报告」「实施细则解读」）；设立监管机构算强（「澳大利亚计划设立拥有处罚权的 AI 安全监管机构」）。
   官方来源（tierOf 为 gov）的条目不看信号词，照常触发。 */
const STRONG_SIGNAL_RE = new RegExp([
  /通过|签署|生效|施行|(正式|开始|起|将|将于|全面|即将|已)实施|废止|撤销|撤回|修订|修正|修改|推迟|延期|延后|暂缓|搁置|叫停|否决|裁定|判决|裁决|(法院|法官|临时|初步|上诉)[^，。]{0,8}禁令|征求意见|草案|新版|(开放|开始|启动)[^，。]{0,12}注册|实施[^，。]{0,12}(法(?![院官学律典理务规])|条例|规定|办法)|暂停(实施|执行|适用)|表决|审议|批准|(公布|印发|发布)[^，。]{0,6}(《|20\d\d\s*年?版|\d\.\d)|》[^，。]{0,8}(正式)?(发布|公布|印发)|\d\.\d\s*版?\s*(正式)?(发布|出炉)/.source,   // 新版本：「《人工智能安全治理框架》3.0 发布」「发布 2026 年版」
  /(设立|成立|组建)[^，。]{0,16}监管(机构|局|部门|机关)/.source,
  /\bpass(es|ed)?\b|\bsign(s|ed)?\b(?! up)|\benact|takes? effect|took effect|go(es)? into effect|went into effect|\bin effect\b|effective (date|on|from|immediately|january|february|march|april|may|june|july|august|september|october|november|december)|\bin force\b|enters? into force|\bamend|\brepeal|\brescind|\brevok|\bdelay|\bpostpone|\bpaus(e|es|ed|ing) (enforcement|implementation)|\bveto|\bwithdr[ae]w|struck down|strike down|injunction|\bblock(s|ed)?\b|preempt|moratorium|\bdraft\b|consultation|\bratif|\badopt(s|ed)?\b|\bapprov(es|ed)\b|\bvotes?\b|\bvoted\b|\bruling\b|\bruled\b|(begin|begins|start|starts) enforc|enforcement (begins|starts|date)|\bto (be )?enforce\b|enforc\w* (from|starting|beginning)\b|\benforces\b|registration (opens|is open|portal)|opens registration/.source,
  /\b(create|creates|establish|establishes|set up|sets up|plans?)\b[^.]{0,40}\bregulator\b/.source,
].join('|'), 'i');
/* 2026-11-28 健康检查 6：标准之间的比对、互认文件（鲸智社区「中新人工智能安全治理框架比对互认文件正式发布」，官方来源不看信号词）不是法规状态变化，
   不进复核提醒（RSS、每周要点的「重要进展」）；照常留在 ydt7173 的相关动态里 */
/* 不触发：法案解读、游说与呼吁、厂商通稿（第 3 项；通稿沿用 B2 的 vendorCert）。「联邦上诉法院被敦促叫停……」是诉讼程序，「被敦促 / urged to」不算游说。
   经济测算（2026-12-02 健康检查 12-01 第 1 项：CCIA「Federal Preemption Boosts GDP By $100 Billion Per Month Of AI Acceleration」是行业协会的游说测算，
   靠「preempt」触发了 uspre 横幅）：标题（或译名）讲 GDP、经济测算的不触发，照常留在相关动态里 */
const REVIEW_EXCL_RE = /(比对|对照|互认)(文件|报告|清单|结果)|比对互认|\bcrosswalk\b|\bmapping (document|report|exercise)\b|Bill Guide|法案指南|解读|是怎么回事|一文读懂|如何理解|^\s*what (is|are)\b|\bQ&A\b|what (it|the (law|act|bill)) requires|\bexplained\b|\bexplainer\b|\burges\b|\bcalls on\b|\bwants\b[^.]{0,40}\bto\b|呼吁|游说|(?<!被)敦促|致信|希望[^，。]{0,20}(加强|扩大|修改|放宽|收紧)|\bGDP\b|经济(测算|效益)/i;
/* 2026-11-21 待修复清单二：首页「近期有重要进展」横幅误报。
   ① 官方来源的例行公告（网信办「关于发布生成式人工智能服务已备案信息的公告」）不看信号词也会触发——例行的备案、登记、名单公告不触发，只进法规详情的相关动态；
   ② 「修订后的《……法》」「X's Updated AI Law」是在介绍已有的修订（Legal 500 评论触发了科罗拉多 SB26-189），整句只有这层意思的不触发 */
const ROUTINE_RE = /已备案信息|备案信息的公告|备案(情况|公告|名单|结果)|登记(公告|信息|名单)|(公示|公布|发布)[^，。]{0,12}名单|名单(的)?公告|白名单|榜单/;
const DESCRIBED_RE = /修订后的|更新后的|修改后的|\b(updated|amended|revised)\s+(?=(\w+\s+){0,2}(law|act|statute|rules?)\b)/gi;
/* 去掉「修订后的 / updated」这类修饰语后，标题里还有没有状态变化信号（「州长签署修订后的 AI 法」仍算） */
const stillSignal = s => STRONG_SIGNAL_RE.test(String(s || '').replace(DESCRIBED_RE, ' '));
function matchLaws(title, ctx, translated, official) {
  const t = String(title || ''), c = String(ctx || '');
  if (!t || NOISE_RE.test(t) || !((official && !ROUTINE_RE.test(t)) || STRONG_SIGNAL_RE.test(t))) return [];
  if (REVIEW_EXCL_RE.test(t) || REVIEW_EXCL_RE.test(c)) return [];
  if (!(official && !ROUTINE_RE.test(t)) && !stillSignal(t)) return [];
  if (vendorCert(t, c)) return [];
  const ids = RULES.filter(([id, re, not, need]) => !(translated && ORIG_ONLY.has(id)) && re.test(t) && !(not && (not.test(t) || not.test(c))) && (!need || need.test(t) || need.test(c)) && nameOk(id, t, c)).map(([id]) => id);
  return ids.filter(id => !SUPERSEDE.some(([win, lose, keepIf]) => ids.includes(win) && id === lose && !(keepIf && keepIf.test(t))));
}
/* 复核提醒去重（2026-11-22）：命中前者时不再报后者；第三项是「标题含这些词时后者照报」 */
const SUPERSEDE = [['omnibus_data', 'gdpr'], ['omnibus_data', 'omnibus', /\bAI\b|人工智能|AI Act/i]];
/** 标题提到了某部已收录法规（不看状态信号词）：这类条目不再算「可能尚未收录」 */
const mentionsListed = (...ts) => ts.some(t => t && RULES.some(([, re, not]) => re.test(t) && !(not && not.test(t))));

/* 译文（2026-12-06 压缩用量）：法规复核、法规动态只用中文标题，候选只送标题（titleOnly）；标题按补全后的完整标题（与安全动态送译同一份，缓存共用） */
const trSrc = it => (it.titleFull && it.titleFull !== it.title ? Object.assign({}, it, { title: it.titleFull }) : it);
const trOf = (trCache, it) => (trCache && it.id ? translate.lookup(trCache, it.id, trSrc(it)) || (it.titleFull ? translate.lookup(trCache, it.id, it) : null) : null);
const trCand = (it, cat) => ({ id: it.id, title: trSrc(it).title, summary: it.summary, titleOnly: true, cat });
/**
 * 从条目库生成复核线索。
 * @returns { laws: { [id]: [{ date, title, titleZh?, source, url, official }] }, candidates: [{id,title,summary}] }
 *          candidates 是命中的英文条目，供翻译补中文标题。
 */
function buildReview(items, now, trCache) {
  const byId = new Map(SOURCES.filter(s => s.enabled !== false).map(s => [s.id, s]));
  const since = now - WINDOW_DAYS * 86400e3;
  const laws = {}, seen = {}, candidates = [];
  const all = [...items.values()]
    /* 不排除“旧文”（首次导入时已发布超过 48 小时）：复核看的是发布日期是否在窗口内，新信源导入的近期报道同样是线索 */
    .filter(it => it.title && it.url)
    .map(it => ({ it, t: new Date(it.date && new Date(it.date).getTime() <= now + 3600e3 ? it.date : it.discoveredAt).getTime() }))
    .filter(x => x.t >= since && x.t <= now + 3600e3)
    .sort((a, b) => b.t - a.t);
  for (const { it, t } of all) {
    /* 至少一个信源按其当前清洗规则仍接收这条（信源停用或收紧后，旧条目不再算数） */
    const feeds = (it.feeds || []).filter(f => byId.has(f) && !SKIP_FEED_RE.test(f) && byId.get(f).views.length && clean([it], byId.get(f)).length);   // views 为空的（海外观点专用的博客、Bluesky 等）不算：评论与简报目录不是法规动态（2026-11-18 Catalin 的简报目录被当成「可能尚未收录」）
    if (!feeds.length) continue;
    /* 加密货币站、内容转载站：复核提醒照常收（真实的状态变化也可能只有这类站点报道，漏一次代价大），但打 lowSite 标记，
       公开页面、RSS、每周要点不显示，本地维护模式与 law-review.json 保留 */
    const low = excludedSite(it);
    const tr = trOf(trCache, it);
    const titleZh = tr && tr.title ? translate.fixTerms(translate.fixTitleMarks(tr.title), it.title) : '';
    const gov = require('./publish')._tier.tierOf(it) === 'gov';   // 官方来源不看信号词（2026-11-14 复核收紧）
    let ids = [...new Set(matchLaws(it.title, titleZh, false, gov).concat(titleZh ? matchLaws(titleZh, it.title, true, gov) : []))];
    /* 中英任一标题是误报类型、或标题提到已收录法规（如「加州 AI 安全法」= SB 53）就不算未收录 */
    if (!ids.length && !unlistedNoise(it.title, titleZh) && !mentionsListed(it.title, titleZh) && (isUnlistedLaw(it.title) || isUnlistedLaw(titleZh))) ids = [UNLISTED];
    if (!ids.length) continue;
    if (translate.needs(it) && !titleZh) candidates.push(trCand(it, 'review'));
    const key = normTitleKey(it.title);
    for (const id of ids) {
      seen[id] = seen[id] || new Set();
      if (seen[id].has(key)) continue;
      seen[id].add(key);
      const arr = laws[id] = laws[id] || [];
      const e = { date: new Date(t).toISOString(), title: require('./publish').stripSite(it.titleFull || it.title, it), source: require('./publish').displaySource(it.source, it.url, it.outlet), url: it.origUrl || it.url,
        official: require('./publish')._tier.tierOf(it) === 'gov' };
      if (titleZh) e.titleZh = titleZh;
      if (low) e.lowSite = true;
      RANK.set(e, low ? 0.5 : tierRank(it, e));   // 低质量站点排在所有正常来源之后：同一件事有正常来源报道时由正常来源代表
      if (mergeInto(arr, e, id === UNLISTED ? unlistedSame : null)) continue;   // 同一件事只列一条（2026-11-13 A2；2026-12-25 起「可能尚未收录」也合并）
      if (arr.length >= (id === UNLISTED ? UNLISTED_MAX : PER_LAW)) continue;
      arr.push(e);
    }
  }
  return { laws, candidates };
}

/**
 * 每部法规的「相关动态」时间线（data/law-news.json）：与复核提醒共用法规关键词，但不要求状态变化信号词，
 * 窗口更长（NEWS_WINDOW_DAYS），每部最多 NEWS_PER_LAW 条。只看标题（含中文译名），同题去重。
 * @returns { laws: { [id]: [{ date, title, titleZh?, source, url, official }] }, candidates }
 */
const NEWS_WINDOW_DAYS = 90;
const NEWS_PER_LAW = 30;
function lawTitleMatch(title, ctx, translated) {
  const t = String(title || ''), c = String(ctx || '');
  if (!t || NOISE_RE.test(t)) return [];
  if (vendorCert(t, c)) return [];
  return RULES.filter(([id, re, not]) => !(translated && ORIG_ONLY.has(id)) && re.test(t) && !(not && (not.test(t) || not.test(c))) && nameOk(id, t, c)).map(([id]) => id);   // 相关动态只要提到即可，不用第 4 项必需词
}
/* ---- 同一件事只列一条（2026-11-13 A2）：复核提醒、法规相关动态与发布时合并历史共用 ----
   留哪条（与动态栏目一致）：官方 > 机构 > 媒体；同级留更早的那篇（多是首发报道）。其余记进 also（来源与链接，按链接去重），alsoCount = also 的条数 */
const RANK = new WeakMap();   // 条目 → 来源级别（官方 3 / 机构 2 / 媒体 1）；历史条目没有记录时按 official 算
const TIER_N = { gov: 3, org: 2, media: 1 };
const tierRank = (it, e) => (e.official ? 3 : TIER_N[require('./publish')._tier.tierOf(it)] || 1);
const rankOf = e => RANK.get(e) || (e.official ? 3 : 1);
const ALSO_MAX = 30;
/** arr 里已有同一件事时把 e 并进去，返回 true；否则返回 false（调用方再决定要不要加进 arr） */
function mergeInto(arr, e, same) {   // same：额外的「同一件事」判断
  const dup = arr.find(x => events.sameEvent(x, e) || (same && same(x, e)));
  if (!dup) return false;
  const urls = new Set([dup.url].concat((dup.also || []).map(a => a.url)));
  const add = [{ source: e.source, url: e.url }].concat(e.also || []);
  if (rankOf(e) > rankOf(dup) || (rankOf(e) === rankOf(dup) && String(e.date) < String(dup.date))) {   // 换成 e 留下，原来那条记进 also
    const old = { source: dup.source, url: dup.url }, keep = (dup.also || []).filter(a => a.url !== e.url), r = rankOf(e);
    Object.keys(dup).forEach(k => { delete dup[k]; });
    Object.assign(dup, e, { also: keep });
    RANK.set(dup, r);
    add[0] = old;
    urls.delete(old.url); urls.add(e.url);
  }
  dup.also = dup.also || [];
  for (const a of add) if (a && a.url && !urls.has(a.url) && dup.also.length < ALSO_MAX) { urls.add(a.url); dup.also.push({ source: a.source, url: a.url }); }
  if (dup.also.length) dup.alsoCount = dup.also.length; else { delete dup.also; delete dup.alsoCount; }
  return true;
}

function buildLawNews(items, now, trCache) {
  const byId = new Map(SOURCES.filter(s => s.enabled !== false).map(s => [s.id, s]));
  const since = now - NEWS_WINDOW_DAYS * 86400e3;
  const laws = {}, seen = {}, candidates = [];
  const all = [...items.values()]
    .filter(it => it.title && it.url)
    .map(it => ({ it, t: new Date(it.date && new Date(it.date).getTime() <= now + 3600e3 ? it.date : it.discoveredAt).getTime() }))
    .filter(x => x.t >= since && x.t <= now + 3600e3)
    .sort((a, b) => b.t - a.t);
  for (const { it, t } of all) {
    const feeds = (it.feeds || []).filter(f => byId.has(f) && !SKIP_FEED_RE.test(f) && byId.get(f).views.length && clean([it], byId.get(f)).length);   // views 为空的（海外观点专用的博客、Bluesky 等）不算：评论与简报目录不是法规动态（2026-11-18 Catalin 的简报目录被当成「可能尚未收录」）
    if (!feeds.length) continue;
    if (excludedSite(it)) continue;   // 加密货币站、内容转载站（2026-11-14 B2）
    const tr = trOf(trCache, it);
    const titleZh = tr && tr.title ? translate.fixTerms(translate.fixTitleMarks(tr.title), it.title) : '';
    const ids = [...new Set(lawTitleMatch(it.title, titleZh).concat(titleZh ? lawTitleMatch(titleZh, it.title, true) : []))];
    if (!ids.length) continue;
    const key = normTitleKey(it.title);
    let added = false;
    for (const id of ids) {
      seen[id] = seen[id] || new Set();
      if (seen[id].has(key)) continue;
      seen[id].add(key);
      const arr = laws[id] = laws[id] || [];
      const e = { date: new Date(t).toISOString(), title: require('./publish').stripSite(it.titleFull || it.title, it), source: require('./publish').displaySource(it.source, it.url, it.outlet), url: it.origUrl || it.url,
        official: require('./publish')._tier.tierOf(it) === 'gov' };   // 来源名显示真实媒体（2026-11-13，原来这里显示「中文AI治理动态」这类检索名）
      if (titleZh) e.titleZh = titleZh;
      /* 同一件事只列一条（2026-11-13 A2）：其余记进「另有 N 家报道」；官方来源优先留下 */
      RANK.set(e, tierRank(it, e));
      if (mergeInto(arr, e)) continue;   // 同一件事只列一条（2026-11-13 A2）
      if (arr.length >= NEWS_PER_LAW) continue;
      arr.push(e); added = true;
    }
    if (added && translate.needs(it) && !titleZh) candidates.push(trCand(it, 'lawnews'));
  }
  return { laws, candidates };
}

/* 重复报道：标题说的那类变化（公布、签署、生效、撤诉……）这部法规前后 30 天的关键日期里都已记过，标 repeat，
   公开页面不算新进展。标题里只要有一类没记过的变化（比如新出现「推迟」「征求意见」）就仍算。条目照留，周日内容检查照旧逐条核。
   detail = api.loadLaws().detail */
const KINDS = [/发布|公布|印发|\bpublish|\breleas|\bissue[sd]?\b/i, /通过|\bpass(es|ed)?\b|\benact/i, /签署|\bsign(s|ed)?\b/i, /生效|施行|实施|takes? effect|in effect|in force|effective/i, /草案|审议|\bdraft/i, /征求意见|\bconsult|\bcomments?\b/i,
  /撤诉|撤回|撤销|\bdrop(s|ped)?\b|\bdismiss|\bwithdr/i, /修订|修正|修改|\bamend|\brevis/i, /推迟|延期|延后|暂缓|\bdelay|\bpostpone|\bpaus/i, /判决|裁定|裁决|禁令|\binjunction|\bruling|\bruled\b|struck down|\bblock(s|ed)?\b/i, /废止|废除|\brepeal|\brescind/i, /否决|\bveto/i,
  /二审|三审|[二三]次审议|表决|\b(second|third) reading|\bfinal vote/i];   // 后一轮审议和表决是新的一步（2027-01-02：初审刚记过时，二审会被当成重复）
const kindsOf = t => KINDS.map((re, i) => (re.test(t) ? i : -1)).filter(i => i >= 0);
function isRepeat(e, dates) {
  const ks = kindsOf((e.titleZh || '') + ' ' + (e.title || '')), t = new Date(e.date).getTime();
  if (!ks.length) return false;
  const had = new Set(kindsOf((dates || []).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.d) && Math.abs(new Date(x.d + 'T12:00:00+08:00').getTime() - t) <= 30 * 864e5).map(x => x.e).join(' ')));
  return ks.every(k => had.has(k));
}
function markRepeats(laws, detail) {
  for (const id of Object.keys(laws)) if (id !== UNLISTED) for (const e of laws[id]) { if (isRepeat(e, ((detail || {})[id] || {}).dates)) e.repeat = true; else delete e.repeat; }
  return laws;
}

module.exports = { markRepeats, isRepeat, unlistedSame, buildReview, buildLawNews, mergeInto, matchLaws, lawTitleMatch, isUnlistedLaw, excludedSite, vendorCert, LAW_NAME_NEED, STRONG_SIGNAL_RE, REVIEW_EXCL_RE, SIGNAL_RE, RULES, WINDOW_DAYS, NEWS_WINDOW_DAYS, NEWS_PER_LAW, UNLISTED };
