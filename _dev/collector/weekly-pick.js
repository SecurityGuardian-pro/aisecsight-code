'use strict';
/**
 * 每周要点「本周五件事」规则 5 的选题。
 * 起因：第 12 期五件事里两篇 arXiv 论文（AdvCoT 标题带「劫持」「越狱」被当成事件，页面标「事件 高危」；红队文本预处理占了安全动态保底），
 * 治理选了评论「要建AI治理风险防范体系，安全行业有新机会吗？」，漏了有多家报道的多州起诉 OpenAI 等。
 *
 * 分类（每条候选一个类别）：
 *   - 先看模型分类（weekly-ai.classify，每周一次，结果存进这一期的 leadCls；没配密钥、超额、超时、不合格时没有）：it._cls / it._ai；
 *   - 没有模型分类时用下面的关键词规则（退路）。关键词都是类别词，不针对某一期写具体标题。
 * 类别：真实事件或漏洞（标题有「发生了」的迹象：遭攻击 / 被入侵、证实 / 披露事件、漏洞正被利用、修复漏洞、数据泄露、服务中断……；
 *   测试中真的碰到外部或真实系统的也算）、研究（论文与教程 + 机构测试）、评论（观点、展望、厂商建议、技术分析文……）、汇总稿、工具产品与招聘、
 *   治理进展（已落地：生效、签署、通过、起诉、判决、罚款、和解……；提出或推进中：法案、草案、拟议、征求意见、征集信息……，后两种 2026-12-23 由已落地改来：NIST 征集信息压过了多州起诉）、其他；另判是否与 AI 有关。
 * 选法见 pick5。判定与第 9–12 期新旧对照见 README 2026-12-22 WL1222。
 */
const daily = require('./daily');
const T = it => ((it.titleZh || '') + ' ' + (it.title || '')).replace(/\s+/g, ' ').trim();
/* 摘要里的网址不算（AI Incident Database 的摘要带 incidentdatabase.ai 链接，会被 \bAI\b 认成和 AI 有关：大学理事会、詹姆斯库克大学两条） */
const TS = it => (T(it) + ' ' + (it.summaryZh || '') + ' ' + (it.summary || '')).replace(/https?:\/\/\S+|\b[\w.-]+\.(ai|com|org|net|io)\b\S*/gi, ' ');

/* 汇总稿：周报、简报、其他新闻、案例分析合集……（五件事不收；大事记必选的除外） */
const ROUNDUP_RE = /(阅读推荐|推荐阅读|每日推荐|周报|周刊|周回顾|简报|早报|晚报|日报|月报|速览|速递|汇总|合集|精选|一周|本周|上周|其他新闻|新闻摘要|要闻|案例分析|盘点|回顾|weekly|roundup|round-up|recap|digest|newsletter|this week|week in|in brief|news brief)/i;
/* 评论、观点、展望、厂商建议：限定位置或搭配，免得误伤「对话 / 是否 / 如何」出现在新闻里的 */
const COMMENT_RE = new RegExp([
  '[？?]', '吗[？?]?\\s*$', '专家[：:]', '(挑战|对策|建议|启示)$|与建议', '\\bcalls? for\\b', '^(如何|为何|为什么|怎样|怎么)', '[：:]\\s*(如何|为何|为什么|怎样|怎么)', '你(未曾|不知道|需要知道|应该知道|可能不知道)', '(能否|会否|谁将|何去何从|何时)[^，。]{0,20}[？?]?\\s*$',
  '(新|迎来|带来|有)[^，。]{0,4}(机会|机遇)', '透视', '展望', '前瞻', '有望', '观点', '评论', '社论', '专栏', '^解读|解读[：:]|深度解读|[^法规]解读$',
  '的(思考|启示|反思)$', '^(思考|启示|反思)', '始末', '一文(看懂|读懂|了解)', '访谈', '专访', '对话[：:]|^对话',
  '(专家|学者|分析师|CEO|首席执行官|高管|负责人|创始人)[^，。]{0,8}(称|表示|认为|建议|呼吁|警告|指出|提出)', '警告$', '敲响警钟', '经验|教训', '趋势', '产业空间|市场空间',
  '预测|预计|将面临|将成为', '呼吁', '分析称', '^[^：:，。]{2,10}(证券|建投|中金|研究所|研究院|智库)[：:]', '研报', '(大摩|小摩|高盛|摩根|券商)[^，。]{0,6}(调研|认为|称|预计)',
  '(打响|吹响)[^，。]{0,10}(战|号角)', '利器', '新(挑战|形势|阶段|常态|格局)', '(这事|这件事|离我们|给我们|对我们)[^，。]{0,10}$',
  '分析$|分析[（(]|(详解|浅析|浅谈|复现|剖析|深度解析|机制分析|原理分析|技术分析|漏洞分析)', 'write-?up|deep dive',
  '(保护|守护)你的', '应对[^，。]{0,10}(之道|策略|指南)', '防御(指南|建议|之道)', '超越[^，。]{0,6}(补丁|打补丁)',
  '\\bopinion\\b', 'op-ed', 'commentary', 'outlook', 'perspective', 'lessons', '^why\\b', '^how\\b', '\\?\\s*$', 'experts? (say|warn|urge)', 'predict', 'forecast', 'trends?\\b', 'what .* means',
].join('|'), 'i');
/* 工具、产品、指南发布（不是事件，也不是治理进展） */
const TOOL_RE = /(招聘|招募|诚聘|\bhiring\b|开源|推出|上线|发布了?[^，。]{0,16}(工具|平台|产品|功能|插件|技能|skill|版本|服务|方案|指南|手册|框架|模型)|使用指南|实用指南|最佳实践|open-?sources?|launch(es|ed)?|releases?\b|introduces?\b|unveil)/i;
/* 「发生了」：谁遭攻击 / 被入侵、证实 / 披露事件、漏洞正被利用、厂商修复漏洞、数据泄露、服务中断 */
const HAPPEN_RE = new RegExp([
  '遭(到|遇)?[^，。]{0,12}(攻击|网攻|网袭|入侵|黑客|勒索|窃取|泄露|利用|篡改|劫持|投毒|植入|渗透)', '未经授权', '被(黑|攻击|入侵|盗|窃|利用|植入|劫持|篡改|泄露|攻破)',
  '(证实|确认|披露|通报|承认|曝光|曝出|复盘|调查)[^，。]{0,24}(事件|攻击|入侵|泄露|漏洞|后门|恶意|被黑)', '(安全|数据)事件', '事件$', '数据泄露|泄露[^，。]{0,10}(数据|信息|密钥|凭据|凭证|代码|记录)',
  '(正|已)(被|遭)?[^，。]{0,12}利用', '在野|积极利用|野外利用', '利用[^，。]{0,24}漏洞', '(修复|修补)[^，。]{0,12}(漏洞|缺陷|CVE)|补丁|发布[^，。]{0,6}(安全)?更新', '零日|0-?day|CVE-\\d{4}-\\d+',
  '(黑客|攻击者|威胁行为者|攻击团伙|犯罪团伙|APT\\d*|勒索团伙)[^，。]{0,24}(利用|入侵|窃取|攻击|植入|部署|发起|瞄准|针对|滥用|投放|传播|运行|执行)',
  '(攻击|入侵|勒索)[^，。]{0,10}(波及|影响|导致|瞄准|针对|下线|瘫痪|中断)', '(下线|瘫痪|中断|停摆)', '恶意(软件|包|代码|插件|扩展|模型|镜像|技能)', '供应链攻击', '拦截[^，。]{0,16}攻击', '越权访问',
  '\\b(hit|hacked|breached|compromised|exploited|leak(ed|s)?|stolen|ransomware|zero-day|patch(es|ed)|fix(es|ed)|disclos|in the wild|CVE-\\d)',
  'attack(ed|s)? (on|against|hits?)', 'targets?\\b',
].join('|'), 'i');
/* 测试或实验中真的影响到外部、真实系统的，算事件（「ExploitGym 评测中智能体越权访问内部研究基础设施」「Claude Mythos 5 在网络测试中攻击真实 GitHub 项目的事件」） */
const REALWORLD_RE = /(越权访问[^，。]{0,12}(内部|真实|外部|生产)|真实(的)?(系统|项目|环境|用户|网站|仓库)|外部(系统|服务)|逃逸|内部[^，。]{0,8}基础设施|事件)/;
const STUDY_RE = /(报告[：:]|研究报告|实测|测试(显示|发现|表明|中)|评测中|研究(人员)?(发现|显示|表明|证明|演示)|实验(显示|发现|表明|中)|评测|基准测试|论文|新研究|研究：|researchers? (found|find|show|demonstrat)|stud(y|ies) (finds?|shows?)|new (paper|study|research)|benchmark)/i;
/* 讲对漏洞研究的禁令、限制（政策动态，不是漏洞或事件） */
const POLICY_RE = /(禁止|禁用|限制|叫停|\bbans?\b|\bbanned\b|restrict)/i;

/* 治理：已落地（+10）与提出 / 推进中（+5） */
const GOV_LANDED_RE = /((国会|议会|参议院|众议院|议院|委员会|人大|常委会|州议会|立法会)[^，。]{0,6}(通过|批准)|下令|责令|生效|施行|正式实施|签署|(获|正式|投票|表决|已)通过|颁布|印发|起诉|诉讼|判决|裁定|裁决|驳回|罚款|罚单|处罚|和解|立案|(启动|展开|发起|开展|宣布)[^，。]{0,10}(调查|审查)|约谈|下架|禁令(?![^，。]{0,4}草案)|行政令|executive order|\bsigned\b|enacted|takes? effect|in(to)? (force|effect)|\bsue[sd]?\b|lawsuit|\bruling\b|\bruled\b|\bfined?\b|penalt|settle(d|ment)|\bprobe\b|investigat)/i;
const GOV_PROG_RE = /(征求意见|征集(信息|意见)|request for (comment|information)|consultation|拟议|法案|草案|提出[^，。]{0,16}(法案|草案|议案|立法|规则|条例)|推进[^，。]{0,16}(法案|草案|立法|规则|条例)|提交|审议|出台|发布[^，。]{0,12}(条例|办法|规定|规则|标准|草案|意见|法)|\bbill\b|\bact\b|proposal|\bdraft\b|introduc)/i;
const GOV_NOT_RE = /(希望|计划|打算|承认|CEO|首席执行官|创始人|回应|游说|资助|批评|反对|支持|分析称|呼吁|评论|解读|指南|指引|^[^，。：:]{2,24}称)/;


const NOT_HAPPEN_RE = /(想|希望|计划|打算|如何|怎样)(要)?[^，。]{0,4}(修复|修补|阻止|防止|应对)/;
/* 有中文标题时只看中文（英文 bill 既是法案也是账单：「AI 账单到期之际……」的原标题 AI bill comes due）；没有中文才看英文原标题 */
const cjk = s => (String(s || '').match(/[一-鿿]/g) || []).length;
const govText = it => { const z = cjk(it.titleZh) >= 4 ? it.titleZh : cjk(it.title) >= 4 ? it.title : ''; return z || T(it); };
/* 将 / 相信 / 有望 / 预计 / 可能 / 拟 / 准备……通过：还没发生，最多算推进 */
const FUTURE_RE = /(将|相信|有望|预计|可能|或将|拟|准备|计划|希望|争取|力争|即将)[^，。]{0,14}(通过|签署|生效|施行|实施|批准)/;

/* ---- 关键词判定（退路） ---- */
const kw = {
  paper: it => daily.isPaperOrTutorial(it),
  roundup: it => ROUNDUP_RE.test(T(it)),
  comment: it => COMMENT_RE.test(T(it)),
  tool: it => TOOL_RE.test(T(it)),
  happened: it => HAPPEN_RE.test(T(it)) && !NOT_HAPPEN_RE.test(T(it)),
  ai: it => daily.AI_TITLE.test(TS(it)),
};
kw.study = it => !kw.paper(it) && STUDY_RE.test(T(it)) && !(kw.happened(it) && REALWORLD_RE.test(T(it)));
kw.inc = it => kw.happened(it) && !kw.paper(it) && !kw.study(it) && !kw.comment(it) && !kw.roundup(it) && !kw.tool(it) && !POLICY_RE.test(T(it));
kw.gov = it => { const t = govText(it); if (kw.comment(it) || GOV_NOT_RE.test(t) || kw.roundup(it)) return 0;
  if (GOV_LANDED_RE.test(t) && !FUTURE_RE.test(t)) return 2; return GOV_PROG_RE.test(t) ? 1 : 0; };

/* ---- 模型分类优先（it._cls：CLASSES 之一；it._ai：是否与 AI 有关） ---- */
const CLASSES = ['incident', 'vuln', 'gov-landed', 'gov-progress', 'research', 'comment', 'roundup', 'promo', 'other'];
const CLASS_ZH = { incident: '真实事件', vuln: '漏洞', 'gov-landed': '法规进展·已落地', 'gov-progress': '法规进展·推进中', research: '研究', comment: '评论', roundup: '汇总稿', promo: '宣传', other: '其他' };
const has = it => !!(it && it._cls && CLASSES.includes(it._cls));
const isPaper = it => kw.paper(it);   // arXiv 等论文与教程不论模型怎么分都算研究
const aiRelated = it => (it && typeof it._ai === 'boolean') ? it._ai : kw.ai(it);
const isRoundup = it => has(it) ? it._cls === 'roundup' : kw.roundup(it);
const isComment = it => has(it) ? it._cls === 'comment' : kw.comment(it);
const isTool = it => has(it) ? it._cls === 'promo' : kw.tool(it);
const isStudy = it => !isPaper(it) && (has(it) ? it._cls === 'research' : kw.study(it));
const isResearch = it => isPaper(it) || isStudy(it);
const isInc = it => !isPaper(it) && (has(it) ? (it._cls === 'incident' || it._cls === 'vuln') : kw.inc(it));
/* 我国《人工智能法》的立法节点（提请审议、审议、通过、公布……）：排在其他治理进展前面。
   标题要同时有我国或全国人大的字样、法名和立法动作；评论、汇总稿不算；别国的（「越南最高立法机关……人工智能法」）不算 */
const CN_AILAW_RE = /(中国|我国|全国人大|人大常委会|委员长会议|最高立法机关|国务院)[^。]{0,30}人工智能法(?![院案治学律规])/;
const CN_AILAW_ACT = /(审议|提请|提交|通过|表决|公布|施行|生效|征求意见)/;
const CN_AILAW_NOT = /(韩国|日本|越南|印度|欧盟|欧洲|意大利|巴西|美国|英国|加拿大|哈萨克斯坦|马来西亚|建议稿)/;
const milestone = it => { const t = govText(it); return CN_AILAW_RE.test(t) && CN_AILAW_ACT.test(t) && !CN_AILAW_NOT.test(t) && !kw.comment(it) && !kw.roundup(it); };
/** 治理进展档：3 我国《人工智能法》立法节点、2 已落地、1 提出或推进中、0 其他 */
const govLevel = it => { const g = has(it) ? (it._cls === 'gov-landed' ? 2 : it._cls === 'gov-progress' ? 1 : 0) : kw.gov(it); return g && milestone(it) ? 3 : g; };
const VULN_RE = /(漏洞|补丁|CVE-\d|0-?day|零日|vulnerab|exploit|\bRCE\b|remote code|\bpatch)/i;
const isVuln = it => has(it) ? it._cls === 'vuln' : VULN_RE.test(T(it));
/** 分类名（对照、存档、抽查用；kind 'gov' = 治理栏） */
const classOf = (it, kind) => {
  if (!aiRelated(it)) return '与AI无关';
  if (isRoundup(it)) return '汇总';
  if (kind === 'gov' || govLevel(it)) { const g = govLevel(it); if (g || kind === 'gov') return g >= 2 ? '进展·落地' : g === 1 ? '进展·推进' : isComment(it) ? '评论' : '治理·其他'; }
  if (isPaper(it)) return '研究·论文';
  if (isStudy(it)) return '研究·机构测试';
  if (isInc(it)) return isVuln(it) ? '漏洞' : '事件';
  if (isComment(it)) return '评论';
  if (isTool(it)) return '工具产品';
  return '安全·其他';
};

/* ---- 排序分：评分 + 多家报道 min(COVER_MAX, COVER_PER × 另有报道数) + 加分（真实事件 +10；治理已落地 +10、推进 +5） ---- */
const COVER_PER = 5, COVER_MAX = 20, INC_BONUS = 10, GOV_BONUS = [0, 5, 10, 20], RESEARCH_MAX = 1;
/** nAlso(it) = 另有报道数（生成时是 also 的条数，重选旧期时是存的 alsoCount）；asGov：治理栏或按治理算的条目 */
const rank5 = nAlso => (it, asGov) => (it.score || 0) + Math.min(COVER_MAX, COVER_PER * nAlso(it)) + (asGov ? GOV_BONUS[govLevel(it)] : (isInc(it) ? INC_BONUS : 0));

/* ---- 同一件事（五件事里）：events.sameEvent，再加一道——3 天内、同一个已落地动作词（起诉、罚款……）、标题共有一个 4 个字母以上的拉丁词（机构名），
   或共有同一个法规名（「AI权利法案」）：「美国四州起诉 Anthropic 等 AI 巨头」与「美国多州起诉 OpenAI、Anthropic 和 Google」sameEvent 认不出 ---- */
const ACT_RE = /(起诉|诉讼|罚款|处罚|和解|裁定|判决|签署|生效|禁令|lawsuit|\bsue[sd]?\b|fined?\b|settle|ruling)/gi;
const LAW_NAME_RE = /[一-鿿A-Za-z0-9]{2,12}(法案|条例|法)(?![一-鿿])|[A-Za-z][A-Za-z ]{2,40} (Act|Bill)\b/g;
const latin = s => new Set((String(s).match(/[A-Za-z][A-Za-z0-9]{3,}/g) || []).map(w => w.toLowerCase()).filter(w => !['news', 'with', 'that', 'this', 'from', 'over', 'says', 'will'].includes(w)));
const acts = s => new Set((String(s).match(ACT_RE) || []).map(w => w.toLowerCase()));
const lawNames = s => new Set((String(s).replace(/\s+/g, '').match(LAW_NAME_RE) || []).map(w => w.toLowerCase()));
const tOf = it => Date.parse(it.date) || 0;
function sameLead(a, b, WEEK_MS) {
  if (a === b || (a.url && a.url === b.url)) return true;
  const ev = require('./events');
  if (ev.sameEvent(a, b, WEEK_MS)) return true;
  if (Math.abs(tOf(a) - tOf(b)) > 3 * 86400e3) return false;
  const ta = T(a), tb = T(b), inter = (x, y) => [...x].some(w => y.has(w));
  if (inter(lawNames(ta), lawNames(tb))) return true;
  return inter(acts(ta), acts(tb)) && inter(latin(ta), latin(tb));
}

/**
 * 规则 5 选 n 件。news / safety：治理、安全两栏的候选（不要求已排序）；nAlso 见 rank5；must：大事记必选（mustLead，最前、算事件名额）。
 * 不变的：大事记必选；个人刑事案件不进；同一件事只选一次；不足 n 件有几件给几件；按分数、可复核。
 * 规则 5：
 *   - 和 AI 无关的、汇总稿不进（大事记必选的除外）；
 *   - 安全栏里的法规进展（「美国四州起诉 Anthropic 等 AI 巨头」）按治理算：按进展档加分、标签「治理」；
 *   - 事件保底：真实事件或漏洞，高危优先；
 *   - 安全动态保底：最好的非事件条目（不是论文；评论、工具排后）排序分不低于剩下事件里最高的那条才占，否则这个名额给事件（AISecSight 12-22）；
 *   - 治理保底：我国《人工智能法》立法节点 → 已落地 → 推进中 → 其他 → 评论；
 *   - 其余名额按排序分，评论与工具排在其他候选之后、论文排在最后；
 *   - 研究类（论文 + 机构测试，大事记必选的除外）合计最多 RESEARCH_MAX 件。
 * @returns [[kind, item], …]，kind：incident / safety / gov，顺序 incident → safety → gov
 */
function pick5(news, safety, nAlso, n, must) {
  const pc = require('./publish')._topic.personalCaseOf, ok = it => !pc(it) && aiRelated(it) && !isRoundup(it);
  news = news.filter(ok); safety = safety.filter(ok);
  const sGov = safety.filter(i => !isInc(i) && govLevel(i) > 0);
  safety = safety.filter(i => !sGov.includes(i)); news = news.concat(sGov);
  const rk = rank5(nAlso), rs = it => rk(it, false), rg = it => rk(it, true);
  const hi = it => (it.sev === 'h' ? 1 : 0), WEEK_MS = 7 * 86400e3, out = [], research = new Set();
  const dup = it => out.some(([, u]) => sameLead(u, it, WEEK_MS));
  const count = k => out.filter(x => x[0] === k).length;
  const add = (kind, it) => { if (isResearch(it)) { if (research.size >= RESEARCH_MAX) return false; research.add(it); } out.push([kind, it]); return true; };
  (must || []).forEach(it => { if (out.length < n && !out.some(([, u]) => u === it || (u.url && u.url === it.url))) out.push(['incident', it]); });
  const by = (arr, f) => arr.slice().sort((a, b) => f(b) - f(a));
  const firstFree = arr => arr.find(i => !dup(i) && !(isResearch(i) && research.size >= RESEARCH_MAX));
  /* 事件保底 */
  if (count('incident') < 1 && out.length < n) { const it = firstFree(safety.filter(isInc).sort((a, b) => hi(b) - hi(a) || rs(b) - rs(a))); if (it) add('incident', it); }
  /* 安全动态保底 */
  if (out.length < n) {
    const sNon = safety.filter(i => !isInc(i) && !isPaper(i)), soft = i => isComment(i) || isTool(i);
    const non = firstFree(by(sNon.filter(i => !soft(i)), rs)), inc = firstFree(by(safety.filter(isInc), rs));
    if (non && (!inc || rs(non) >= rs(inc))) add('safety', non);
    else if (inc) add('incident', inc);
    else { const c = firstFree(by(sNon.filter(soft), rs)); if (c) add('safety', c); }
  }
  /* 治理保底 */
  if (out.length < n) {
    const lv = k => by(news.filter(i => govLevel(i) === k), rg);
    const it = firstFree(lv(3).concat(lv(2), lv(1), by(news.filter(i => !govLevel(i) && !isComment(i)), rg), by(news.filter(i => !govLevel(i) && isComment(i)), rg)));
    if (it) add('gov', it);
  }
  /* 其余名额 */
  const grp = it => isPaper(it) ? 2 : (isComment(it) || isTool(it)) ? 1 : 0;
  const rest = safety.map(i => [isInc(i) ? 'incident' : 'safety', i, rs(i)]).concat(news.map(i => ['gov', i, rg(i)]))
    .sort((a, b) => grp(a[1]) - grp(b[1]) || b[2] - a[2]);
  for (const [kind, it] of rest) { if (out.length >= n) break; if (!dup(it)) add(kind, it); }
  const rank = { incident: 0, safety: 1, gov: 2 };
  return out.sort((a, b) => rank[a[0]] - rank[b[0]]);
}
/** 这一件的标签（页面、手机版、RSS 共用）：事件或漏洞写「漏洞 / 事件」，研究写「研究」，其余不写（kind 决定「治理」「安全」） */
const labelOf = (kind, it) => kind === 'incident' ? (isVuln(it) ? '漏洞' : '事件') : kind === 'safety' && isResearch(it) ? '研究' : '';

module.exports = { pick5, labelOf, classOf, rank5, sameLead, aiRelated, isRoundup, isComment, isTool, isStudy, isPaper, isResearch, isInc, isVuln, govLevel, kw, CLASSES, CLASS_ZH,
  COVER_PER, COVER_MAX, INC_BONUS, GOV_BONUS, RESEARCH_MAX, T };
