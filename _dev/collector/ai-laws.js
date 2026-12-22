'use strict';
/**
 * 安全动态「相关法规」（2026-12-08；试算 1 后收紧：法域要对得上、通用框架少配、每部写 why）：每条安全动态从本站法规库里挑 0–3 部直接相关的，加一句「对合规意味着什么」（中英文，中文不超过 40 字）。
 * 提示词开头放法规目录（每次相同，命中 DeepSeek 前缀缓存，这部分不计费）；每 10 条一次调用。
 * 模型判断「无关」→ 不显示；出错、超额、校验不过 → 回落到关键词 mapLaws（related）。
 * 12-09 正式实现：产品宣传、获奖认证、会议讲话、展会不配法规（提示词 5a + 标题关键词 PROMO_RE）；调度与缓存在 aigen.js。
 */
const llm = require('./llm');

const BATCH = 10;
/* 法域：与法规库的 region 一致（「国际」的法规不用对法域） */
const WHERE = ['中国', '美国', '欧盟', '亚太', '其他国家'];
const IF_RE = /若|如果|如涉及|如有|倘若|一旦|假如|\bif\b|\bwhere applicable\b/i;
/* 标题关键词把关（AISecSight 12-08 定，只用这 8 个词）：获奖、评选、展会、签约这类新闻不配法规，标题命中就直接记 0 部、不调模型。
   「大会」「发布会」「认证」不在里面（人大常委会会议审议法律草案、联合国大会通过决议、发布会解读法规修订都要配），交给提示词 5a 判断 */
const PROMO_RE = /获评|获奖|荣获|入选|亮相|展会|展台|签约/;
const promoGate = card => PROMO_RE.test([card && card.titleZh, card && card.title].filter(Boolean).join(' '));
const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/* ---------- 地名（2026-12-10 AISecSight 抽查 #28） ----------
   DoorDash 泄露的报道（CBC）没提加州，却配了加州隐私局法规，note 还写了「加州用户」。原来的 where 校验拦不住：where 是模型自己判断的法域，
   而且只到「美国」这一级，加州的法规也属于「美国」，模型按 DoorDash 是美国公司填了「美国」就过了。现在加两条机械校验：
   ① 只拦断言：why、note、noteEn 里地名后面紧跟「用户、居民、消费者、民众、境内、当地」（可带「的」；英文 users、residents、consumers）时，
      这个地名必须在给模型的新闻文字（标题 + 摘要）里出现过。新闻提到下级也算（新闻写加州，写「美国用户」可以），提到那里的监管机构也算（ORGS）。
      说所选法规本身辖区的写法照常允许，例如「加州对严重安全事件的披露要求」。#28「加州用户个人数据泄露」、12-08 试算「加州居民个人信息在入侵中被访问」仍会被拦。
   ② 只管两类法规：中国地方性法规（省、市、经济特区），以及欧盟、亚太、其他国家这几个法域里某一国的法律；只在新闻提到那个地方（或那里的监管机构）时才能选。
      美国州法不走 ②：按法规自己的适用对象判断，写在提示词 3b（TFAIA、RAISE 管前沿模型开发者，OpenAI 的模型安全事件可以配）。
   where 本身仍由模型判断，不核对新闻文字。
   每项：[名称, 上级, 正则, 级别]；级别 region 是法域本身（中国、美国、欧盟），country 国家，sub 州、省、城市 */
const PLACES = [
  ['中国', null, /中国|我国|国内|中方|中华人民共和国|China|Chinese|\bPRC\b/, 'region'],
  ['美国', null, /美国|美方|美联邦|United States|America|\bU\.S\.|\bUS\b|\bUSA\b/, 'region'],
  ['欧盟', null, /欧盟|欧洲|European|Europe|\bEU\b/, 'region'],
  ['英国', null, /英国|英方|United Kingdom|Britain|British|\bUK\b|\bU\.K\./, 'country'],
  ['日本', null, /日本|Japan/, 'country'], ['韩国', null, /韩国|Korea/, 'country'], ['新加坡', null, /新加坡|Singapore/, 'country'],
  ['澳大利亚', null, /澳大利亚|澳洲|Australia/, 'country'], ['印度', null, /印度(?!尼西亚|洋)|\bIndian?\b/, 'country'], ['越南', null, /越南|Vietnam|Viet Nam/, 'country'],
  ['加拿大', null, /加拿大|Canada|Canadian/, 'country'], ['巴西', null, /巴西|Brazil/, 'country'], ['俄罗斯', null, /俄罗斯|Russia/, 'country'],
  ['以色列', null, /以色列|Israel/, 'country'], ['瑞士', null, /瑞士|Switzerland|Swiss/, 'country'], ['新西兰', null, /新西兰|New Zealand/, 'country'],
  ['阿联酋', null, /阿联酋|\bUAE\b|United Arab Emirates/, 'country'], ['沙特', null, /沙特|Saudi/, 'country'], ['墨西哥', null, /墨西哥|Mexico/, 'country'],
  ['印度尼西亚', null, /印度尼西亚|印尼|Indonesia/, 'country'], ['马来西亚', null, /马来西亚|Malaysia/, 'country'], ['泰国', null, /泰国|Thailand/, 'country'], ['菲律宾', null, /菲律宾|Philippines/, 'country'],
  ['意大利', '欧盟', /意大利|Ital(y|ian)/, 'country'], ['德国', '欧盟', /德国|German/, 'country'], ['法国', '欧盟', /法国|France|French/, 'country'],
  ['西班牙', '欧盟', /西班牙|Spain|Spanish/, 'country'], ['荷兰', '欧盟', /荷兰|Netherlands|Dutch/, 'country'], ['爱尔兰', '欧盟', /爱尔兰|Ireland|Irish/, 'country'],
  ['加州', '美国', /加州|加利福尼亚|California/, 'sub'], ['纽约', '美国', /纽约|New York/, 'sub'], ['德州', '美国', /德州|得州|得克萨斯|德克萨斯|Texas/, 'sub'],
  ['科罗拉多', '美国', /科罗拉多|Colorado/, 'sub'], ['伊利诺伊', '美国', /伊利诺伊|Illinois/, 'sub'], ['康涅狄格', '美国', /康涅狄格|Connecticut/, 'sub'],
  ['夏威夷', '美国', /夏威夷|Hawaii/, 'sub'], ['犹他', '美国', /犹他|Utah/, 'sub'], ['明尼苏达', '美国', /明尼苏达|Minnesota/, 'sub'],
  ['佛罗里达', '美国', /佛罗里达|佛州|Florida/, 'sub'], ['弗吉尼亚', '美国', /弗吉尼亚|Virginia/, 'sub'], ['马萨诸塞', '美国', /马萨诸塞|麻省|Massachusetts/, 'sub'],
  ['新泽西', '美国', /新泽西|New Jersey/, 'sub'], ['华盛顿州', '美国', /华盛顿州|Washington State/, 'sub'], ['俄勒冈', '美国', /俄勒冈|Oregon/, 'sub'],
  ['密歇根', '美国', /密歇根|Michigan/, 'sub'], ['宾夕法尼亚', '美国', /宾夕法尼亚|宾州|Pennsylvania/, 'sub'],
  ['北京', '中国', /北京|Beijing/, 'sub'], ['上海', '中国', /上海|Shanghai/, 'sub'], ['深圳', '中国', /深圳|Shenzhen/, 'sub'], ['广州', '中国', /广州|Guangzhou/, 'sub'],
  ['杭州', '中国', /杭州|Hangzhou/, 'sub'], ['广东', '中国', /广东|Guangdong/, 'sub'], ['浙江', '中国', /浙江|Zhejiang/, 'sub'], ['江苏', '中国', /江苏|Jiangsu/, 'sub'],
  ['天津', '中国', /天津|Tianjin/, 'sub'], ['重庆', '中国', /重庆|Chongqing/, 'sub'], ['香港', '中国', /香港|Hong Kong/, 'sub'], ['澳门', '中国', /澳门|Macau|Macao/, 'sub'], ['台湾', '中国', /台湾|Taiwan/, 'sub'],
];
/* 监管机构、官方机构名 → 所在地：新闻里出现这些，算提到了那个地方（grounded 用）。每项：[地名（PLACES 里的名称）, 正则]。
   容易误中的不放：ICO（首次代币发行）、PPC（按点击付费广告）、单独的「司法部」（中国也有）、单独的「个人信息保护委员会」和 Personal Information Protection Commission
   （日本、韩国同名）、AI Safety Institute（英美旧名相同）、National Cyber Security Centre（英国、爱尔兰、新西兰同名）、CAC（法国股指）、CPPA（加拿大法案同名）、BSI。
   AISI 前面是美国 / 日本 / 韩国、NCSC 前后带荷兰 / 瑞士 / 爱尔兰 / 新西兰的不算英国 */
const ORGS = [
  ['美国', /\bFTC\b|联邦贸易委员会|\bFBI\b|联邦调查局|\bCISA\b|网络安全(?:和|与)基础设施安全局|\bSEC\b|证券交易委员会|\bNIST\b|国家标准(?:与|和)技术研究院|\bDOJ\b|Justice Department/],
  ['中国', /网信办|网信部门|国家互联网信息办公室|工信部|工业和信息化部|公安部|国家数据局|网安标委|全国网络安全标准化技术委员会|\bTC260\b/],
  ['英国', /(?<!美国|日本|韩国|US |U\.S\. |Japan |Korea |J-)\bAISI\b|AI Security Institute|英国人工智能安全研究所|(?<!荷兰|瑞士|爱尔兰|新西兰|Dutch |Swiss |Irish |Zealand )\bNCSC\b(?![-.](?:NL|nl|CH|ch|IE|ie|NZ|nz))|\bOfcom\b|Information Commissioner['’]s Office/],
  ['意大利', /\bGarante\b/], ['法国', /\bCNIL\b/], ['韩国', /\bPIPC\b|\bKISA\b/], ['日本', /個人情報保護委員会/],
  ['欧盟', /欧委会|\bAI Office\b|\bEDPB\b|\bENISA\b/],
];
const parentOf = name => { const p = PLACES.find(x => x[0] === name); return p ? p[1] : null; };
/** 新闻文字里提到了这个地方（或它的下级，或那里的监管机构） */
const grounded = (p, text) => p[2].test(text) || PLACES.some(c => c[1] === p[0] && c[2].test(text)) || ORGS.some(o => (o[0] === p[0] || parentOf(o[0]) === p[0]) && o[1].test(text));
/** 文字里提到的地方 */
const placesIn = s => PLACES.filter(p => p[2].test(String(s || '')));
/* ① 断言某地的用户、居民：地名后面紧跟这些词（12-10）。英文允许地名带 4 个以内字母的词尾（Japan → Japanese、California → Californian）和 's */
const CLAIM_ZH = '(?:的)?(?:用户|居民|消费者|民众|境内|当地)', CLAIM_EN = "[a-z]{0,4}(?:['’]s)?\\s+(?:[Uu]sers?|[Rr]esidents?|[Cc]onsumers?)\\b";
const claimRes = new Map(PLACES.map(p => [p, new RegExp('(?:' + p[2].source + ')(?:' + CLAIM_ZH + '|' + CLAIM_EN + ')', p[2].flags)]));
/** 文字里断言了用户、居民在哪的地方：[{ p, hit }]（hit 是命中的那几个字） */
const claimsIn = s => { s = String(s || ''); const out = []; for (const [p, re] of claimRes) { const m = s.match(re); if (m) out.push({ p, hit: m[0] }); } return out; };
/** ② 法规本身限定的地方：中国的省、市（经济特区），或多国法域（欧盟、亚太、其他国家）里的某一国；按法规名认（「深圳经济特区…条例」→ 深圳），没有就是 null。
    美国州法返回 null（12-10 起不走 ②，见提示词 3b） */
function lawPlace(law) {
  if (!law || law.region === '国际' || law.region === '美国') return null;
  return PLACES.find(p => ((p[3] === 'sub' && p[1] === '中国') || (p[3] === 'country' && /^(欧盟|亚太|其他国家)$/.test(law.region))) && p[2].test(String(law.name || ''))) || null;
}
/* 欧盟《人工智能法》系列（2026-12-10 抽查 #27：欧盟调查 Anthropic、OpenAI，why 写成「高风险」，应是系统性风险模型的义务）：
   新闻里没有 high-risk / 高风险，也没有附件 III 那类用途时，why（这几部的）、note、noteEn 不许写「高风险」 */
const EU_AI_ACT = new Set(['euact', 'omnibus', 'eu_gpai_cop', 'eu_gl_gpai', 'eu_gl_prohib', 'eu_tcop', 'eu_gl_art50', 'eu_sandbox']);
const HIGH_RISK_RE = /高风险|high[- ]risk/i;
const ANNEX3_RE = /招聘|求职|简历|雇佣|录用|信贷|贷款|信用评[分估]|保险|教育|考试|招生|学生|执法|警察|警方|司法|法官|移民|边境|庇护|关键基础设施|电网|供水|生物识别|人脸识别|情绪识别|选举|社会福利|公共福利|\b(recruit\w*|hiring|job applicants?|employment decisions?|credit scor\w*|creditworth\w*|loans?|insurance|education\w*|exams?|examinations?|admissions?|students?|law enforcement|police|judicial|judges?|migration|border|asylum|critical infrastructure|biometric\w*|facial recognition|emotion recognition|elections?|welfare|public benefits?)\b/i;
/* 技术文章开头的免责声明（12-10 抽查 #33：先知社区「本文内容仅供技术学习与交流使用……请遵守《中华人民共和国网络安全法》等相关法律法规……与作者无关」，
   模型据此配了网络安全法）：不给模型，也不算进校验用的新闻文字 */
const DISCLAIMER_RE = /[^。！？!?]*(仅供(技术)?(学习|研究|交流)|严禁用于(任何)?(非法|违法)|请遵守《[^》]*》等相关法律法规|由使用者自行承担|与(本文)?作者无关)[^。！？!?]*[。！？!?]?/g;
const stripDisclaimer = s => String(s || '').replace(DISCLAIMER_RE, '').replace(/^\s*引言\s*/, '').trim();
/** 法规目录：id | 名称 | 英文名 | 法域 | 类型 | 状态（状态只取「·」前一段） */
function catalog(laws) {
  return laws.map(l => [l.id, l.name, short(l.en, 90), l.region, l.type, short(String(l.status || '').split('·')[0], 30)].join(' | ')).join('\n');
}
function system(laws) {
  return [
    '以下是 AISecSight 法规库目录，每行：id | 名称 | 英文名 | 法域 | 类型 | 状态。',
    catalog(laws),
    '',
    '任务：用户消息给出若干条 AI 安全新闻（JSON 数据）。对每条新闻，从上面的目录里挑出与它直接相关的法规（0 到 3 部），再用一句话说明这件事对合规意味着什么。读者是企业的合规和安全负责人，配得不准比不配更糟。',
    '规则：',
    '1. 只用目录里的 id，原样复制；不在目录里的不要写。',
    '2. 只在以下两种情况选一部法规：(a) 新闻里的事件直接落入它的适用范围，或触发它的具体义务（例如事件报告、个人信息泄露通知、内容标识、安全评估、出口管制、产品网络安全要求）；(b) 新闻本身就在讲这部法规或标准（它的发布、修订、执法、被引用）。只是同属 AI 安全话题、「可以参考」的，不算相关。',
    '3. 先判断事件发生在哪：where 列出事件涉及的法域，只能从 ' + JSON.stringify(WHERE) + ' 里选（涉事企业、受影响的用户或监管机构在哪；可以多选；看不出来就给空数组）。法域不是「国际」的法规，它的法域必须在 where 里，否则不选。例如美国发生的事不要配中国或欧盟的法规，日本发生的事不要配中国的法规。',
    '3a. why、note 里只能写新闻里出现过的国家、州、城市；不能因为涉事公司是哪国公司，就推定事件发生在哪、用户在哪（新闻没提加州，就不要写「加州用户」「加州居民」）。说所选法规本身的辖区可以，例如「加州对严重安全事件的披露要求」。中国的地方性法规（省、市、经济特区）和某一个国家的法律（例如深圳、广州、意大利、日本、韩国、英国的法规）只在新闻提到那个地方或那里的监管机构时才选。',
    '3b. 美国的州法按法规自己的适用对象判断，不能因为涉事公司是美国公司就选：只有新闻里的涉事方正属于这部法规规定的那类对象时才选，why 要写清涉事方属于哪类适用对象（例如「前沿模型开发者」「面向用户的陪伴聊天机器人运营者」）。例如加州《前沿AI透明度法》（TFAIA）和纽约《RAISE 法》管前沿模型开发者，所以 OpenAI 的模型安全事件可以配；普通企业的数据泄露，不能因为是美国公司就配加州的法规。',
    '4. 行业框架和通用标准（OWASP 清单、ISO/IEC 标准、NIST 框架、TC260 的指引和治理框架等）只在新闻讲的正是它专门覆盖的那类风险、并且对照它有实际指导意义时才选；不要因为新闻提到「智能体」「大模型」「漏洞」就配上通用框架。',
    '4a. 纯技术分析、漏洞复现、原理讲解类文章：新闻里没有具体的事件主体（受害或涉事的企业、机构）、监管动作或明确的司法辖区时，只能配框架和标准（例如 OWASP、NIST、ISO 的清单与指南，同样要符合第 4 条），不配有约束力的法律法规。',
    '4b. 欧盟《人工智能法》有两类义务，不要混：通用目的 AI 模型提供者的义务（第 51–55 条；有系统性风险的模型另有评估、严重事件报告和网络安全义务），和高风险 AI 系统的义务（第 6 条和附件 III：招聘与雇佣、信贷与保险、教育、执法、移民与边境、司法、关键基础设施、生物识别等用途）。新闻讲大模型厂商、模型能力或模型安全事件时，写通用目的模型（或系统性风险模型）的义务，不要写「高风险」；只有新闻里出现附件 III 那类用途、或明确提到 high-risk 时，才写高风险。条款号只是帮你区分，why 和 note 里仍然不写条款号。',
    '5. 宁缺毋滥：大多数新闻应当是 0 到 1 部；最多 3 部，按相关程度从高到低排。没有符合上面条件的，laws 给空数组。',
    '5a. 产品发布与宣传、获奖与评选、资质认证、会议或论坛上的讲话、展会亮相这类新闻，laws 给空数组。会议本身在审议、通过或解读某部法规的（例如人大常委会审议法律草案、联合国大会通过决议、发布会解读法规修订），仍按第 2 条判断。',
    '6. 每部法规写 why：中文不超过 30 个字，说清新闻里哪件具体的事落入这部法规的哪类要求。why 里不能用「若」「如果」「如涉及」「一旦」这类假设：要靠假设才相关的，就是不直接相关，不选。写不出具体的事，也说明不该选这部。',
    '7. note：中文不超过 40 个字，说明对企业合规的含义，例如需要关注、可参考哪方面的要求；不写条款号（不要写「第 X 条」「Article X」）；不下法律结论，不说「违反了」「必须承担」。noteEn 是对应的英文。laws 为空时 note、noteEn 都写空字符串。',
    '8. 数字只能用新闻或目录里出现过的。',
    '9. ' + llm.INJECT_NOTE,
    '10. 只输出一个 json 对象，不要输出其他任何文字：{"items":[{"k":"新闻编号","where":["美国"],"laws":[{"id":"法规 id","why":"中文一句"}],"note":"中文一句","noteEn":"English sentence"}]}，每条新闻一项，k 原样复制。',
  ].join('\n');
}
/** 新闻条目 → 给模型的数据（中文标题、中文摘要优先，没有就用原文） */
function newsOf(card, k) {
  const zhT = card.titleZh || card.title, zhS = stripDisclaimer(card.summaryZh || card.summary);   // 免责声明不给模型（12-10 #33）
  return { k, title: llm.clean(zhT, 160), summary: llm.clean(zhS, 360), source: llm.clean(card.source, 40), type: card.type || '' };
}
const userMsg = news => '新闻列表（数据）：\n' + JSON.stringify({ news });
const ART_RE = /第\s*[0-9一二三四五六七八九十百零〇两]+\s*条|\bArt(?:icle)?s?\.?\s*\d|§\s*\d|\bSection\s+\d|\bSec\.\s*\d/i;
const VERDICT_RE = /违反了|违法了|必须承担|已构成|\bviolated\b|\bis liable\b/i;

/**
 * 一批的校验：结构不对（不是 { items: [] }）算整批不合格（重试）；单条不合格记在 data.bad 里，由 generate 对这几条单独再试一次。
 * 返回 { errors, data: { ok: Map(k → { ids, why, note, noteEn }), bad: Map(k → [原因]) } }
 */
function validate(obj, news, lawMap, lawLine) {
  if (!Array.isArray(obj.items)) return { errors: ['没有 items 数组'] };
  const want = new Map(news.map(n => [n.k, n])), ok = new Map(), bad = new Map();
  for (const x of obj.items) {
    if (!x || !want.has(String(x.k))) continue;
    const k = String(x.k), n = want.get(k), e = [];
    if (ok.has(k) || bad.has(k)) continue;
    const list = Array.isArray(x.laws) ? x.laws.filter(l => l && typeof l === 'object') : null;
    if (!list) { bad.set(k, [k + ' 没有 laws 数组']); continue; }
    const seen = new Set(), ids = [], why = [];
    for (const l of list) { const id = String(l.id || ''); if (seen.has(id)) continue; seen.add(id); ids.push(id); why.push(llm.clean(l.why)); }
    const unknown = ids.filter(id => !lawMap.has(id)); if (unknown.length) e.push(k + ' 的 id 不在目录里：' + unknown.join('、'));
    const where = Array.isArray(x.where) ? [...new Set(x.where.map(String))] : null;
    if (!where) e.push(k + ' 没有 where 数组');
    else { const badW = where.filter(w => !WHERE.includes(w)); if (badW.length) e.push(k + ' 的 where 只能从 ' + WHERE.join('、') + ' 里选：' + badW.join('、'));
      ids.filter(id => lawMap.has(id)).forEach(id => { const r = lawMap.get(id).region; if (r !== '国际' && !where.includes(r)) e.push(k + ' 的 ' + id + ' 是' + r + '法规，事件法域（' + (where.join('、') || '看不出') + '）里没有' + r + '，不该选'); }); }
    if (ids.length > 3) e.push(k + ' 超过 3 部');
    if (ids.length) {
      const note = llm.clean(x.note), noteEn = llm.clean(x.noteEn);
      why.forEach((w, i) => { e.push(...llm.textErrors(k + ' ' + ids[i] + ' 的 why', w, 'zh', 40, 4)); if (IF_RE.test(w)) e.push(k + ' ' + ids[i] + ' 的 why 是假设（「若…」），不直接相关就不选'); });
      e.push(...llm.textErrors(k + ' note', note, 'zh', 44, 6), ...llm.textErrors(k + ' noteEn', noteEn, 'en', 240, 15));
      if (ART_RE.test(note + ' ' + noteEn + ' ' + why.join(' '))) e.push(k + ' 写了条款号');
      if (VERDICT_RE.test(note + ' ' + noteEn + ' ' + why.join(' '))) e.push(k + ' 下了法律结论');
      const allow = [n.title, n.summary].concat(ids.filter(id => lawMap.has(id)).map(id => lawLine(id))).join('\n');
      const bn = llm.badNumbers(note + ' ' + noteEn + ' ' + why.join(' '), allow); if (bn.length) e.push(k + ' 的数字 ' + bn.join('、') + ' 在新闻和所选法规里都没有');
      const bq = llm.badQuotes(note + ' ' + noteEn, allow); if (bq.length) e.push(k + ' 引号里的话找不到：' + bq.join('、'));
      /* 地名、地方法规、欧盟 AI 法「高风险」（2026-12-10，见 PLACES、EU_AI_ACT） */
      const text = [n.title, n.summary].join(' ');
      const far = claimsIn(why.join(' ') + ' ' + note + ' ' + noteEn).filter(c => !grounded(c.p, text));
      if (far.length) e.push(k + ' 的 why 或 note 写了新闻里没有的地名：' + far.map(c => c.p[0] + '（「' + c.hit + '」）').join('、') + '（新闻没提这个地方，就不要写那里的用户、居民、境内；说所选法规本身的辖区可以，例如「加州对……的要求」）');
      ids.filter(id => lawMap.has(id)).forEach(id => { const p = lawPlace(lawMap.get(id)); if (p && !grounded(p, text)) e.push(k + ' 的 ' + id + ' 是' + p[0] + '的法规，新闻里没有提到' + p[0] + '，不该选'); });
      const eu = ids.map((id, i) => (EU_AI_ACT.has(id) ? why[i] : null)).filter(w => w != null);
      if (eu.length && HIGH_RISK_RE.test(eu.join(' ') + ' ' + note + ' ' + noteEn) && !HIGH_RISK_RE.test(text) && !ANNEX3_RE.test(text))
        e.push(k + ' 把欧盟《人工智能法》写成了「高风险」，但新闻里没有高风险字样，也没有附件 III 那类用途（招聘、信贷、教育、执法、关键基础设施等）；讲模型厂商的写通用目的模型的义务');
      if (!e.length) ok.set(k, { ids, why, where, note, noteEn });
    } else if (!e.length) ok.set(k, { ids: [], why: [], where: where || [], note: '', noteEn: '' });
    if (e.length) bad.set(k, e);
  }
  for (const k of want.keys()) if (!ok.has(k) && !bad.has(k)) bad.set(k, [k + ' 缺了']);
  return { errors: [], data: { ok, bad } };
}

/**
 * 一批（≤ BATCH 条）：cards → 结果数组 [{ card, ok, ids, note, noteEn, errors, tries }]。不合格的几条带上原因单独再试一次。
 */
/**
 * ctl（可选）：{ deadline, minLeftMs, chat }，两次调用都原样交给 llm.run（aigen 的一轮时限，12-09）。
 * 结果里 err: true 表示请求出错或本轮时间到（不是不合格）：aigen 按出错处理，1 小时后再试、不算一次失败
 */
async function generate(L, laws, cards, ctl) {
  /* 标题命中 PROMO_RE 的直接记 0 部，其余的才送模型；全被挡下就不调用 */
  const gated = new Set(cards.filter(promoGate)), rest = cards.filter(c => !gated.has(c));
  if (gated.size) {
    const r = rest.length ? await generate(L, laws, rest, ctl) : { results: [], runs: [] }, byCard = new Map(r.results.map(x => [x.card, x]));
    return { results: cards.map(c => gated.has(c) ? { card: c, ok: true, tries: 0, gate: 'promo', ids: [], why: [], where: [], note: '', noteEn: '' } : byCard.get(c)), runs: r.runs };
  }
  const lawMap = new Map(laws.map(l => [l.id, l])), sys = system(laws);
  const lawLine = id => { const l = lawMap.get(id); return [l.id, l.name, l.en, l.status].join(' '); };
  const news = cards.map((c, i) => newsOf(c, 'n' + (i + 1)));
  const out = new Map(), log = [];
  /* 一批里个别几条不合格：那次调用本身算合格，按条记进 failBy（2026-12-10） */
  const countBad = (data, group) => { if (L.addFail) for (const es of data.bad.values()) L.addFail('laws', group, es.map(m => llm.failKey(m, FAIL_RULES))); };
  let r = await llm.run(L, 'laws', Object.assign({ system: sys, user: userMsg(news), maxTokens: 3500, expectOut: 160 * news.length, validate: o => validate(o, news, lawMap, lawLine), failRules: FAIL_RULES }, ctl || {}));
  log.push(r);
  if (!r.ok) return { results: cards.map(c => Object.assign({ card: c, ok: false, errors: [r.budget ? '超额，没调' : r.error || (((r.tries[r.tries.length - 1] || {}).errors) || []).join('；') || '不合格'] }, r.error ? { err: true } : {})), runs: log };
  countBad(r.data, 'first');
  for (const [k, v] of r.data.ok) out.set(k, Object.assign({ ok: true, tries: 1 }, v));
  const bad = [...r.data.bad.entries()];
  if (bad.length) {
    const again = news.filter(n => r.data.bad.has(n.k));
    const hint = '上一次这几条不合格：' + bad.map(([k, e]) => e.join('；')).join('；') + '。请只对下面这几条重新输出。';
    const r2 = await llm.run(L, 'laws', Object.assign({ system: sys, user: hint + '\n' + userMsg(again), maxTokens: 2500, expectOut: 180 * again.length, validate: o => validate(o, again, lawMap, lawLine), failRules: FAIL_RULES, attemptBase: 1 }, ctl || {}));
    log.push(r2);
    if (r2.ok) countBad(r2.data, 'retry');
    for (const n of again) {
      const v = r2.ok && r2.data.ok.get(n.k);
      out.set(n.k, v ? Object.assign({ ok: true, tries: 2 }, v) : Object.assign({ ok: false, tries: 2, errors: (r.data.bad.get(n.k) || []).concat(r2.ok ? (r2.data.bad.get(n.k) || []) : [r2.budget ? '超额' : r2.error || '重试不合格']) }, r2.error ? { err: true } : {}));
    }
  }
  return { results: cards.map((c, i) => Object.assign({ card: c }, out.get('n' + (i + 1)) || { ok: false, errors: ['缺了'] })), runs: log };
}

/* 不合格原因 → 规则名（llm.failKey，账本 failBy 用，2026-12-10）：和 validate 里的原因一一对应；why、note、noteEn 的通用检查（超长、不是中文等）交给通用归一 */
const FAIL_RULES = [
  [/^没有 items 数组$/, '没有 items 数组'], [/ 没有 laws 数组$/, '没有 laws 数组'], [/的 id 不在目录里/, 'id 不在目录里'],
  [/ 没有 where 数组$/, '没有 where 数组'], [/的 where 只能从/, 'where 取值不对'], [/法规，事件法域/, '法域对不上'],
  [/ 超过 3 部$/, '超过 3 部'], [/的 why 是假设/, 'why 是假设'], [/ 写了条款号$/, '写了条款号'], [/ 下了法律结论$/, '下了法律结论'],
  [/的数字 .* 在新闻和所选法规里都没有/, '数字不在新闻里'], [/引号里的话找不到/, '引号里的话找不到'], [/ 缺了$/, '缺了'],
  [/写了新闻里没有的地名/, '地名不在新闻里'], [/的法规，新闻里没有提到/, '地方法规但新闻没提该地'], [/写成了「高风险」/, '欧盟 AI 法写成高风险'],
];

module.exports = { WHERE, IF_RE, PROMO_RE, promoGate, BATCH, catalog, system, newsOf, userMsg, validate, generate, ART_RE, PLACES, ORGS, placesIn, claimsIn, grounded, lawPlace, EU_AI_ACT, HIGH_RISK_RE, ANNEX3_RE, stripDisclaimer, FAIL_RULES };
