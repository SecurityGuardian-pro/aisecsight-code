/**
 * 「同一件事」的判断。
 * 发布（治理动态、安全动态里的合并与跨栏目去重）、今日看点、每周要点、法规相关动态共用。
 *
 * 原来只按原文标题的字符两两组合（bigram）算相似度，英文报道和中文报道永远比不上；OpenAI、Anthropic 这类到处出现的名字又会把两件不同的事
 * 拉到一起（「纽约州 AI 安全法生效」和「非营利组织起诉 OpenAI」相似度 0.35，比真正同一件事的中英文两条还高）。现在：
 *   ① 英文条目用中文译文比（没有译文才用原文）；
 *   ② 中文按两字组合、英文按整词比；比之前去掉到处都有的词（OpenAI、谷歌、人工智能、模型、发布……），同义词归一（诉讼 / 起诉、暂停 / 叫停、登记 / 注册……）；
 *   ③ 两条都提到同一部已收录法规（review.js 的法规名规则）时放宽阈值。
 *   （试过「共有少见专名就放宽」，会把「Claude Fable 5.2 发布」和「用 Claude Fable 5.2 复现费马大定理」并成一条，已去掉。）
 * 只在时间窗内（默认 3 天）比较。
 */
'use strict';
const lawTitleMatch = (...a) => require('./review').lawTitleMatch(...a);   // 用到时再取：review.js 也引用本文件

const hasCJK = s => /[一-龥]/.test(s || '');
/* 到处都有、不能说明是哪件事的词：中文的去掉后把句子断开，英文的不当成词 */
const CN_STOP_RE = /谷歌|微软|英伟达|苹果|亚马逊|人工智能|智能体|大模型|模型|公司|发布|推出|宣布|表示|显示|称|等|和|与|及|的|了|在|对|将|已|为|是|新/g;
const EN_STOP = new Set(['openai', 'anthropic', 'google', 'microsoft', 'meta', 'nvidia', 'apple', 'amazon', 'ai', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into',
  'its', 'are', 'was', 'has', 'have', 'how', 'why', 'what', 'new', 'says', 'said', 'will', 'can', 'more', 'over', 'after', 'about', 'than', 'via', 'amid', 'now', 'just']);
/* 同义词归一：中英文报道、不同媒体对同一件事的说法 */
const SYN = [
  [/提起诉讼|诉讼|起诉|\bsues?\b|\blawsuits?\b/gi, '起诉'],
  [/暂停|叫停|停止|冻结|暂缓|\bhalt\b|\bpause\b|moratorium/gi, '叫停'],
  [/登记|注册|\bregist(er|ration)\b/gi, '注册'],
  [/上报|通报/g, '上报'],
  [/泄露|暴露|外泄|\bleak(s|ed)?\b|\bexpos(ed|es)\b/gi, '泄露'],
  [/纽约州|纽约|new york/gi, '纽约'],
  [/加利福尼亚州|加利福尼亚|加州|\bcalifornia\b/gi, '加州'],   // 2026-11-19：Tech Times「加利福尼亚州……起诉 OpenAI」与 The Decoder「加州总检察长……起诉 OpenAI」没并上
  [/总检察长|\battorney general\b/gi, '总检察长'],
  [/\bsystem cards?\b|系统卡/gi, '系统卡'],   // 2026-11-19 第二轮体检 2：Rohan Paul「GPT-6.2 Astra system card 显示……」与 OpenAI「发布 GPT-6.2 Astra 与 GPT-6.2 Sol 系统卡」
  [/\bsecur(e|ing)\b/gi, 'secure'],
  [/网络安全|\bcyber(security)?\b/gi, ' cyber '],
  [/金丝雀|诱饵|\bcanar(y|ies)\b|\bhoneytokens?\b/gi, '诱饵'],   // 2026-11-23 健康检查 1：Ars「200 万个金丝雀」与 IT之家「200 万条诱饵请求」   // 「GPT-6 网络安全模型」与「GPT-6 Cyber」
];
/** 比对用的词：中文按两字组合（去掉到处都有的词后断句），英文与数字按整词（与 publish.js 原来的 bigrams 同一思路） */
function grams(t) {
  let s = String(t || '').toLowerCase().replace(/[’']s\b/g, '');
  for (const [re, r] of SYN) s = s.replace(re, r);
  const out = new Set();
  for (const run of s.replace(CN_STOP_RE, ' ').match(/[㐀-鿿]+/g) || []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  /* 带数字的英文型号名（Gemini 4 Carbon、Claude Fable 5.2、GPT-6 Cyber）当一个词：拆开的话「Gemini 4 Flash」与「Gemini 4 Carbon」共有 gemini、4 两个词，会被当成同一件事 */
  const W = '[a-z0-9]+(?:[.\\-][a-z0-9]+)*';
  s = s.replace(new RegExp(W + '(?:[ \\t]+' + W + '){1,3}', 'g'), run => {
    const ws = run.split(/[ \t]+/), i = ws.findIndex(w => /\d/.test(w) && /^(\d|[a-z]+-?\d)/.test(w));
    if (i < 0) return run;
    const a = Math.max(0, i - 1), b = Math.min(ws.length, i + 2), name = ws.slice(a, b);   // 数字词与前后各一个词
    if (name.length < 2 || EN_STOP.has(name[0])) return run;
    out.add('型号:' + name.join(' '));
    return ws.filter((w, j) => j < a || j >= b).join(' ');
  });
  for (const w of s.match(new RegExp(W, 'g')) || []) if (!EN_STOP.has(w) && (w.length >= 3 || /\d/.test(w))) out.add(w);
  return out;
}
function dice(A, B) { if (!A.size || !B.size) return 0; let n = 0; A.forEach(x => { if (B.has(x)) n++; }); return 2 * n / (A.size + B.size); }
/* 没有区分度的词：两条只共有这些（「安全」「研究」「表现」……）不能说明是同一件事。
   2026-11-13 实测：「METR 报告称 Anthropic 模型改进速度翻倍，引发安全研究者担忧」与「OpenAI 发布 GPT-6 Cyber 安全研究模型」相似度 0.30，只共有「安全 全研 研究」 */
const WEAK = new Set(('安全 全研 研究 网络 络安 数据 表现 漏洞 风险 监管 治理 技术 能力 应用 系统 平台 行业 产业 企业 国家 全球 中国 美国 欧盟 政策 法规 报告 发展 创新 用户 '
  + '信息 服务 管理 标准 合规 问题 相关 提升 推动 加强 实现 开发 开放 部署 使用 工具 代码 编程 测试 评估 攻击 防御 隐私 保护 要求 面临 引发 担忧 可能 '
  + '远程 程代 码执 执行 高危 入侵 窃取 '   // 「远程代码执行」等漏洞通用说法（SGLang 与 PHP2Shell 两件事只共有它）
  + 'safety security research data model models agent agents report study risk risks policy').split(/\s+/));
const strongShared = (A, B) => { let n = 0; A.forEach(x => { if (B.has(x) && !WEAK.has(x)) n += x.startsWith('型号:') ? 2 : 1; }); return n; };   // 完整型号名算两个

/* 两边都有「公开征求意见」这句套话时，它拆出来的词不算共有词（2026-12-28 SX1228：上海的等保定级指引和 NIST 的风险管理框架只共有它，被当成一件事）。
   不放进 WEAK：相似度的分母会变小，备案公告和仲裁政策反而并到一起 */
const CONSULT = ['公开', '开征', '征求', '求意', '意见'];
const consultShared = (A, B) => A.has('征求') && B.has('征求') ? CONSULT.filter(x => A.has(x) && B.has(x)).length : 0;

/* 每条算一次的特征（按标题与译文缓存） */
const FEAT = new Map();
function feat(it) {
  const title = String(it.title || ''), zh = String(it.titleZh || '');
  const key = title + '\n' + zh;
  let f = FEAT.get(key);
  if (!f) {
    const text = !hasCJK(title) && zh ? zh : title;
    let laws = [];
    try { laws = lawTitleMatch(title, zh); } catch (e) { /* 没有法规规则时不按法规比 */ }
    const g = grams(text);
    f = { g, s: strong(g), laws: new Set(laws), roundup: ROUNDUP_EV_RE.test(title + ' ' + zh) };   // 周期性的周报、简报、汇总（sameEvent 用，见 ROUNDUP_EV_RE）
    if (FEAT.size > 20000) FEAT.clear();
    FEAT.set(key, f);
  }
  return f;
}
const timeOf = it => new Date(it.date || it.discoveredAt || 0).getTime();

/* 阈值按 2026-11-13 线上例子定（_dev/test_collector.js「同一件事」19 组正反例）：相似度只按有区分度的词算（泛词不进分子也不进分母） */
const DICE = 0.3, DICE_LOW = 0.23, DICE_LAW = 0.05, WINDOW = 3 * 86400e3, LAW_WINDOW = 2 * 86400e3;
const strong = g => new Set([...g].filter(x => !WEAK.has(x)));
/*
   2026-11-23：只共有「超级智能」一个四字词（拆成超级 / 级智 / 智能三个两字组合，凑够了「三个共有词」）就并成一条，
   Tech Policy Press 讲特朗普政府改称「超级智能」的治理稿因此在安全动态页消失、卡片链接跳到 Paul Christiano 访谈 */
const NOT_SAME = [
  // 线上的逐条编辑记录不在开源版里，每条的格式看下面怎么用它
];
const urlOf = it => String(it.origUrl || it.url || '');
const notSame = (a, b) => { const ua = urlOf(a), ub = urlOf(b); return NOT_SAME.some(([x, y]) => (ua.includes(x) && ub.includes(y)) || (ua.includes(y) && ub.includes(x))); };
/** 两条是不是同一件事。it 需要 title、date，有中文译文时带 titleZh */
function sameEvent(a, b, windowMs) {
  const w = windowMs == null ? WINDOW : windowMs;
  if (w && Math.abs(timeOf(a) - timeOf(b)) > w) return false;
  if (notSame(a, b)) return false;
  if (a.url && a.url === b.url) return true;
  const A = feat(a), B = feat(b), d = dice(A.s, B.s), k = strongShared(A.s, B.s) - consultShared(A.s, B.s);
  /* 2026-12-10：周报、简报、汇总这类一条讲好几件事的，不和别的条目算同一件事（sameObject 已这样做）。
     例：绿盟「AI与云安全事件案例分析周报」与 Together AI 通报相似度 0.242 就并进了 Together 卡。
     只有几乎同一篇（相似度 ≥ ROUNDUP_SAME，同一篇月度盘点换个标题转载）仍算同一件事 */
  if ((A.roundup || B.roundup) && d < ROUNDUP_SAME) return false;
  if (d >= DICE && k >= 2) return true;                 // 相似，且至少两个有区分度的共有词
  if (d >= DICE_LOW && k >= 3) return true;             // 稍不那么相似，但共有三个以上有区分度的词（如 Grok Build / SpaceXSI / 泄露）
  if (d >= DICE_LAW && k >= 1 && Math.abs(timeOf(a) - timeOf(b)) <= LAW_WINDOW && [...A.laws].some(x => B.laws.has(x))) return true;   // 两天内讲同一部已收录法规
  return false;
}
/* ---------------- 同一具体对象 + 7 天内 ----------------
   标题写法差得远、相似度算不上的同一件事（MONAI Label 零日：SecurityWeek「亚马逊：与中国有关联的黑客利用人工智能体攻击了医疗软件的零日漏洞」
   与 CSA Labs「MONAI Label Zero-Day：AI 智能体利用医学影像研究服务器」），看标题 + 摘要里点名的具体对象：产品、项目、漏洞编号、机构、具体数字。
   「具体」= 在这批条目里少见（出现的条目数 ≤ OBJ_RARE，或这批条目数的 OBJ_RARE_RATIO（线上近 30 天约 5000 条 → 30）；OpenAI、Claude 这类到处都有的名字自然排除），没有这批条目的统计时不用这条规则。
   连在一起的名字算一个对象（「MONAI Label」「Claude Fable 5.2」各算一个），避免一个多词名字凑出好几个共有对象。
   判定：7 天内，共有的具体对象里至少一个出现在某一条的标题里（是这条讲的对象，不是顺带提到），并且满足其一：两条标题都点了同样两个以上对象；
   共有两个以上对象且相似度 ≥ OBJ_SIM2；共有一个（不只是型号名）且相似度 ≥ OBJ_SIM。
   综合周报、简报（一条讲很多件事）不用这条规则。只共有一个模型型号（Claude Fable 5.2、Hy4）时不算：同一型号常有好几件事（发布、实测、评估），要再共有一个别的对象。 */
const OBJ_WINDOW = 7 * 86400e3, OBJ_RARE = 4, OBJ_RARE_RATIO = 0.006, OBJ_SIM = 0.15, OBJ_SIM2 = 0.08;   // 2026-11-23 部署后按线上 5000 条复核：0.12 / 0.05 会把只共有一个工具名（ARTEX）或顺带提到 Cursor、SSH 的文章并进来
/* 中英文写法不同的同一对象 */
const OBJ_ALIAS = [
  [/北约|北大西洋公约组织|\bNATO\b/gi, ' NATO '],
  [/(美国)?国家安全局|\bNational Security Agency\b|\bNSA\b/gi, ' NSA '],
  [/联邦调查局|\bFBI\b/gi, ' FBI '],
  [/网络安全和基础设施安全局|网络安全与基础设施安全局|\bCISA\b/gi, ' CISA '],
  [/欧盟网络安全局|\bENISA\b/gi, ' ENISA '],
  [/欧盟委员会|欧洲委员会|\bEuropean Commission\b/gi, ' EuropeanCommission '],
  [/抱抱脸|\bHugging\s*Face\b/gi, ' HuggingFace '],
  [/月之暗面|\bMoonshot( AI)?\b/gi, ' Moonshot '],
  [/智谱|\bZhipu\b|\bZ\.ai\b/gi, ' Zhipu '],
  [/金丝雀|诱饵(请求|密钥|令牌)?|\bcanar(y|ies)\b|\bhoneytokens?\b/gi, ' Canary '],
  [/加利福尼亚州|加利福尼亚|加州|\bCalifornia\b/gi, ' California '],
  [/总检察长|\battorneys? general\b/gi, ' AttorneyGeneral '],
  [/\bModel Context Protocol\b/gi, ' MCP '],
];
/* 句首大写的普通词、到处都有的名字：不当对象 */
const OBJ_COMMON = new Set([...EN_STOP, 'claude', 'gemini', 'gpt', 'chatgpt', 'copilot', 'llm', 'llms', 'cve', 'api', 'apis', 'us', 'usa', 'uk', 'eu', 'china', 'chinese', 'america', 'american',
  'a', 'an', 'in', 'on', 'of', 'to', 'by', 'at', 'as', 'is', 'it', 'or', 'if', 'but', 'not', 'no', 'yes', 'we', 'our', 'you', 'your', 'they', 'their', 'he', 'she', 'his', 'her', 'i',
  'researcher', 'researchers', 'research', 'report', 'reports', 'study', 'exclusive', 'breaking', 'update', 'analysis', 'opinion', 'how', 'why', 'when', 'where', 'who', 'which', 'while',
  'zero-day', 'zero', 'day', 'ai-powered', 'agentic', 'security', 'cybersecurity', 'privacy', 'data', 'model', 'models', 'agent', 'agents', 'attack', 'attacks', 'hackers', 'hacker',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'congress', 'house', 'senate', 'senator', 'senators', 'committee', 'parliament', 'governor', 'secretary', 'homeland', 'administration', 'court', 'judge', 'lawmakers', 'gop', 'republican', 'republicans', 'democrat', 'democrats', 'white',
  'mcp', 'rag', 'nov', 'oct', 'dec', 'u.s', 'policy', 'framework', 'python', 'github', 'threat', 'detection', 'information', 'united', 'institute', 'personal', 'requests', 'these', 'ai-assisted', 'authority', 'medical',
  'state', 'government', 'federal', 'department', 'office', 'agency', 'company', 'inc', 'ltd', 'llc', 'corp', 'news', 'sources', 'source', 'according', 'also', 'however', 'meanwhile']);
/** 一条的具体对象：[[对象, …], …]，每个内层数组是连在一起的一段名字 */
/* 英文标题常是每个词首字母大写（Title Case）：这种字段里的普通大写词（Vulnerable、Malicious）不算名字，除非同一条的正文句中也大写出现过 */
const W_RE = /[A-Za-z][A-Za-z0-9]*(?:[.\-+][A-Za-z0-9]+)*/g;
const SEG_RE = /[\n。！？!?；;，,、：:（）()「」“”"《》\[\]|｜]+|\.\s/;
const isTitleCase = f => { const ws = (f.match(/\b[A-Za-z]{4,}\b/g) || []); const cjk = (f.match(/[㐀-鿿]/g) || []).length; return ws.length >= 3 && cjk < ws.length * 2 && ws.filter(w => /^[A-Z]/.test(w)).length >= ws.length * 0.6; };
const ALIAS_NAMES = new Set(OBJ_ALIAS.map(([, r]) => r.trim().toLowerCase()));   // 别名换成的名字总算名字
const plainCap = w => /^[A-Z][a-z]+$/.test(w);
function objRuns(it, titleOnly) {
  const all = [it.title, it.titleZh, it.summary, it.summaryZh].map(x => String(x || ''));
  const prep = f => {
    for (const [re, r] of OBJ_ALIAS) f = f.replace(re, r);
    return f;
  };
  const fields = all.map(prep);
  /* 句中大写出现过的普通词（不在句首、不在 Title Case 字段里）：这些才是名字 */
  const capSeen = new Set();
  fields.forEach(f => {
    if (isTitleCase(f)) return;
    for (const part of f.split(SEG_RE)) {
      let m; W_RE.lastIndex = 0;
      while ((m = W_RE.exec(part))) if (plainCap(m[0]) && part.slice(0, m.index).trim()) capSeen.add(m[0].toLowerCase());
    }
  });
  const runs = [], nums = [];
  (titleOnly ? fields.slice(0, 2) : fields).forEach(f0 => {
    /* 带单位的数字：200 万 / 200万 / 2m / 2 million → 数:2000000（只认 ≥ 1000 的，年份、版本号不算） */
    let f = f0.replace(/(\d+(?:\.\d+)?)\s*(万|亿|million\b|billion\b|m\b|bn\b|k\b)/gi, (m, n, u) => {
      const v = parseFloat(n) * ({ '万': 1e4, '亿': 1e8, million: 1e6, billion: 1e9, m: 1e6, bn: 1e9, k: 1e3 }[u.toLowerCase()] || 1);
      if (v >= 1000) nums.push(['数:' + Math.round(v)]);
      return ' ';
    });
    (f.match(/CVE-\d{4}-\d{4,}/gi) || []).forEach(c => runs.push([c.toLowerCase()]));
    /* 拉丁字母的名字：全大写、带数字或中间有大写的词，以及句中大写出现过的普通词；连续出现的算一段（中间只隔空格） */
    for (const part of f.split(SEG_RE)) {
      let cur = [], last = -1, m;
      W_RE.lastIndex = 0;
      while ((m = W_RE.exec(part))) {
        const w = m[0], k = w.toLowerCase();
        const named = ALIAS_NAMES.has(k) || (plainCap(w) ? capSeen.has(k) : (/^[A-Z]/.test(w) || /\d/.test(w) || /[a-z][A-Z]/.test(w)));
        const gapOk = last >= 0 && /^\s+$/.test(part.slice(last, m.index));
        const ok = named && !OBJ_COMMON.has(k) && !/^cve-/.test(k) && (k.length >= 3 || /\d/.test(k) || /^[A-Z]{2}$/.test(w));
        if (ok && cur.length && gapOk) cur.push(k);
        else { if (cur.length) runs.push(cur); cur = ok ? [k] : []; }
        last = m.index + w.length;
      }
      if (cur.length) runs.push(cur);
    }
  });
  return runs.concat(nums);
}
/* 综合周报、简报、汇总，以及讲好几件事的指南、复盘（2026-11-23：MarkTechPost「四支柱安全事件响应指南：从 Fireworks AI 到 Klue 的实践复盘」把 Cursor 事件并了进去）：一条讲很多件事 */
/* 2026-11-30：下面的 guide 前后原来存成了退格符（0x08，应为词边界），11-27 起「guide」从没被当成合集词；改正。近 90 天只有 3 条标题带 guide（透明联盟的「Bill Guide」法案解读），都已不在栏目里 */
/* sameEvent 用的周报判断（2026-12-10）：只认周期性的周报、简报、汇总，不含下面 ROUNDUP_RE 里的「指南 / 复盘 / 回顾 / 从…到…」——
   这几类在 sameEvent 里多数确是讲一件事（线上往期存档 4 处里 3 处：Claude Mythos 5 事件复盘、PHP2Shell 全景复盘、网易智企「从…到…」首发），按 ROUNDUP_RE 会拆错。
   简报会是记者会，不算。ROUNDUP_SAME：线上存档里周报和别的条目被并的 10 对，同一篇转载的相似度 0.48、0.833，不是同一篇的最高 0.37 */
const ROUNDUP_EV_RE = /周报|简报(?!会)|周刊|月报|速递|早报|晚报|周记|汇总|盘点|第\s*\d+\s*期|roundup|round-up|weekly|newsletter|digest|this week in|week in review|threatsday/i;
const ROUNDUP_SAME = 0.45;
const ROUNDUP_RE = /周报|简报|周刊|月报|速递|早报|晚报|周记|汇总|盘点|第\s*\d+\s*期|roundup|round-up|weekly|newsletter|digest|this week in|week in review|threatsday|指南|复盘|回顾|手册|速查|从[^，。：:]{1,24}到|\bguide\b|lessons learned|playbook|cheat ?sheet/i;
const OBJ = new Map();
function objectsOf(it) {
  const key = urlOf(it) + '\n' + (it.title || '') + '\n' + String(it.summary || '').length + '\n' + String(it.summaryZh || '').length;
  let o = OBJ.get(key);
  if (!o) {
    const runs = objRuns(it), set = new Set(runs.flat()), inTitle = new Set(objRuns(it, true).flat());
    /* 型号名：带数字的词（Hy4、GPT-6），紧挨版本号前后的词（Fable 5.2、6.2 Astra） */
    const txt = [it.title, it.titleZh, it.summary, it.summaryZh].map(x => String(x || '')).join(' \n '), models = new Set([...set].filter(k => /\d/.test(k)));
    for (const m of txt.matchAll(/([A-Za-z][A-Za-z0-9.\-]*)\s+v?\d+(?:\.\d+)*(?![\d万亿])/g)) models.add(m[1].toLowerCase());
    for (const m of txt.matchAll(/\d+(?:\.\d+)*\s+([A-Z][A-Za-z0-9\-]*)/g)) models.add(m[1].toLowerCase());
    o = { runs, set, inTitle, models, roundup: ROUNDUP_RE.test(String(it.title || '') + ' ' + String(it.titleZh || '')) };
    if (OBJ.size > 20000) OBJ.clear();
    OBJ.set(key, o);
  }
  return o;
}
/** 一批条目里每个对象出现在几条里（同一网址算一条） */
function objectDf(items) {
  const df = new Map(), seen = new Set();
  for (const it of items || []) {
    const u = urlOf(it) || it.title;
    if (seen.has(u)) continue;
    seen.add(u);
    objectsOf(it).set.forEach(k => df.set(k, (df.get(k) || 0) + 1));
  }
  df.n = seen.size;   // 这批有几条：少见的门槛按条数放大（线上近 30 天约 5000 条，一件事常有十几二十家报道）
  return df;
}
let OBJ_DF = null;
/** 发布时传入这一批条目（publish.js），之后 sameEventObj 才用「同一具体对象」规则 */
function setObjectPool(items) { OBJ_DF = items ? objectDf(items) : null; }
/** 共有的具体对象（同一段名字里的算一个）与标题 + 摘要相似度；debug 时返回明细 */
function sameObject(a, b, df, debug) {
  df = df || OBJ_DF;
  if (!df) return debug ? null : false;
  if (Math.abs(timeOf(a) - timeOf(b)) > OBJ_WINDOW) return debug ? null : false;
  const A = objectsOf(a), B = objectsOf(b);
  if (A.roundup || B.roundup) return debug ? { ok: false, shared: [], n: 0, sim: 0, roundup: true } : false;
  const rare = Math.max(OBJ_RARE, Math.ceil((df.n || 0) * OBJ_RARE_RATIO));
  const shared = [...A.set].filter(k => B.set.has(k) && (df.get(k) || 0) <= rare);
  if (!shared.length) return debug ? { ok: false, shared: [], n: 0, sim: 0 } : false;
  /* 连在一起的算一个：在任一边同一段里出现的共有对象归成一组 */
  const parent = new Map(shared.map(k => [k, k]));
  const find = k => { while (parent.get(k) !== k) k = parent.get(k); return k; };
  for (const run of A.runs.concat(B.runs)) { const ks = run.filter(k => parent.has(k)); for (let i = 1; i < ks.length; i++) parent.set(find(ks[i]), find(ks[0])); }
  const n = new Set(shared.map(find)).size;
  const subj = shared.some(k => A.inTitle.has(k) || B.inTitle.has(k));   // 至少一个共有对象出现在标题里
  const isModel = k => !k.startsWith('数:') && (A.models.has(k) || B.models.has(k));
  const nonModel = new Set(shared.filter(k => !isModel(k)).map(find)).size;   // 不是型号名的共有对象（组）
  /* 两条的标题都点了同样两个以上具体对象（不是型号名）：不看相似度（Ars「200 万个金丝雀」与 IT之家「200 万条诱饵请求」，一条摘要很长、相似度被稀释） */
  const bothTitle = new Set(shared.filter(k => !isModel(k) && A.inTitle.has(k) && B.inTitle.has(k)).map(find)).size;
  /* 相似度只看摘要开头（中文约 160 字、英文约 400 字符，和页面显示的简述一样长）：发布时用的是补长的原文摘录（可到 600 字以上），越长越稀释 */
  const head = s => { s = String(s || ''); return s.slice(0, hasCJK(s) ? 160 : 400); };
  const text = it => [hasCJK(it.title) || !it.titleZh ? it.title : it.titleZh, head(it.summaryZh || it.summary)].join(' ');
  const sim = dice(strong(grams(text(a))), strong(grams(text(b))));
  const ok = subj && (bothTitle >= 2 || (n >= 2 && sim >= OBJ_SIM2) || (nonModel >= 1 && sim >= OBJ_SIM));
  return debug ? { ok, shared, n, nonModel, bothTitle, sim, subj } : ok;
}
/** sameEvent 加上「同一具体对象 + 7 天内」（发布时的栏目内合并与跨栏目对照用；调用方的时间窗短于 7 天时，这条规则仍按 7 天） */
function sameEventObj(a, b, windowMs, df) {   // df：可选的对象词频（今日看点另算一份，不动发布用的全局词频）
  if (notSame(a, b)) return false;
  return sameEvent(a, b, windowMs) || sameObject(a, b, df);
}

/** 几乎就是同一条（跨栏目去重用，比 sameEvent 严）：同一网址，或标题相似度 ≥ 0.5 */
function nearlySame(a, b, windowMs) {
  if (a.url && a.url === b.url) return true;
  const w = windowMs == null ? WINDOW : windowMs;
  if (w && Math.abs(timeOf(a) - timeOf(b)) > w) return false;
  return dice(feat(a).g, feat(b).g) >= 0.5;
}
/** 相似度（只按有区分度的词；调试与测试用） */
const similarity = (a, b) => dice(feat(a).s, feat(b).s);

/**
 * 按「同一件事」分组：arr 按优先级排好（排在前面的留下），返回留下的条目，每条的 _dups 是并进来的其余条目（原样）。
 * 不改原对象。
 */
function groupEvents(arr, windowMs) {
  const kept = [];
  for (const it of arr) {
    const k = kept.find(x => sameEvent(x.it, it, windowMs));
    if (k) k.dups.push(it); else kept.push({ it, dups: [] });
  }
  return kept.map(k => Object.assign({}, k.it, { _dups: k.dups }));
}

module.exports = { ROUNDUP_EV_RE, ROUNDUP_SAME, sameEvent, sameEventObj, sameObject, objectsOf, objectDf, setObjectPool, objectPool: () => OBJ_DF, notSame, nearlySame, groupEvents, similarity, grams, WEAK, WINDOW, OBJ_WINDOW };
