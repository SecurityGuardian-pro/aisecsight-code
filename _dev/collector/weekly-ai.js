'use strict';
/**
 * 每周要点「本周五件事」的 AI 部分：
 *   ① classify：每周一次，给排序靠前的候选（安全前 20、治理前 10，digest.clsCandidates）分类——真实事件 / 漏洞 / 法规进展（已落地、推进中）/ 研究 / 评论 / 汇总稿 / 宣传 / 其他，
 *      并判断是否与 AI 有关。只分类、不排名：名额和排序仍由 weekly-pick.pick5 定；结果和理由存进这一期的 leadCls。失败、超时、没有密钥时退回关键词规则。
 *   ② summarize：选出的五件，每件用 DeepSeek 写 2–3 句（中文共约 50–140 字）的「谁、怎么发生、影响、现状」（法规：谁、做了什么、对谁有要求、下一步；
 *      研究：谁、测了什么、结果），中英文各一份。只用材料里的事实；每句的数字要在它引用的报道里出现过；出处「据某某报道 / 称」由网站按来源类型拼（ai-brief.cite）。
 *      材料：主条目与同一件事其他报道的标题、摘要（条目库里有原文首段 lede 的一并给，不另抓网页）。不合格、超时、没有密钥、超额时不写，页面回落到原来的看点
 *      （看点是套话或半句时也不显示，见 pointOk）。存进这一期 lead[i].ai（ai-brief.pack 的格式，不带标题），页面标「AI 生成」，接口带 GB 45438 附录 E 的 AIGC 对象。
 * 用量记在 state/llm-usage.json 的 weekly 一项（每月上限 25 万，算在每月 500 万总额里，llm.CAP_DEFAULT）。每周一次，不拖住 06:00 的生成：分类最多等 3 分钟，摘要在生成之后做。
 */
const llm = require('./llm'), B = require('./ai-brief');
const FEATURE = 'weekly';
const SUM_V = 2;   // 摘要的提示词版本（改了提示词就加 1；旧版的不自动重做）

/* ---------- ① 分类 ---------- */
const CLASS_DEF = [
  ['incident', '真实事件：已经发生的攻击、入侵、数据泄露、服务中断、恶意软件或滥用（测试中真的影响到外部或真实系统的也算）'],
  ['vuln', '漏洞：具体产品的漏洞被披露、被利用或已修复（只把漏洞当例子的研究、评论不算）'],
  ['gov-landed', '法规进展·已落地：法律或规则通过、签署、生效，起诉、判决、罚款、和解，监管机构下令、启动调查'],
  ['gov-progress', '法规进展·推进中：法案或草案提出、提交、审议，监管机构发布草案或计划、公开征求意见、征集信息'],
  ['research', '研究：论文、评测、实验、机构测试（在实验环境里做的，没有影响真实系统）'],
  ['comment', '评论：观点、分析、展望、趋势、专家或企业高管表态、呼吁、券商研报、厂商防护建议、技术解析文章'],
  ['roundup', '汇总稿：周报、简报、新闻合集、多件事的盘点'],
  ['promo', '宣传：产品或工具发布、融资、招聘、活动、厂商推广'],
  ['other', '其他：以上都不是（例如人事变动、企业政策调整、行业动态）'],
];
const CLASSES = CLASS_DEF.map(x => x[0]);
const CLS_SYSTEM = [
  '你是 AISecSight（AI 安全法规与动态网站）的编辑助手。用户消息给出本周候选条目（编号、栏目、标题、摘要），请逐条分类，供每周要点「本周五件事」选题参考。',
  '类别（cls 只能用下面的英文代号）：',
  ...CLASS_DEF.map(([k, v]) => '- ' + k + '：' + v),
  '规则：',
  '1. 只看条目本身写了什么，不推测、不补充背景。标题里有「攻击」「漏洞」「劫持」等词，不代表发生了事件：论文、评测是 research，讲趋势的是 comment。',
  '2. 判断要看事情有没有真的发生：「将通过」「有望」「计划」「呼吁通过」都不是已落地；某人「称」「表示」「回应」是 comment 或 other。',
  '3. ai：这条和人工智能（AI、大模型、智能体、机器学习、深度伪造等）有没有关系，true 或 false。由 AI 发现的漏洞、借助 AI 的攻击、AI 公司的安全事件都算有关；只是网址或来源名里有 AI 不算。',
  '4. why：中文，不超过 20 个字，说明为什么这样分。',
  '5. ' + llm.INJECT_NOTE,
  '6. 每个编号都要有，只输出一个 json 对象，不要输出其他任何文字：{"items":[{"id":"c1","cls":"incident","ai":true,"why":"……"}]}',
].join('\n');
const SUM_MAX_IN = 150;   // 分类只送摘要前 150 字（30 条约 4–5 千 token）
function clsUser(cands) {
  return '候选条目（数据）：\n' + JSON.stringify({ items: cands.map(([col, it], i) => {
    const o = { id: 'c' + (i + 1), col: col === 'gov' ? '治理' : '安全', title: llm.clean(it.titleZh || it.title, 200) };
    if (it.titleZh && it.title && it.title !== it.titleZh) o.titleOrig = llm.clean(it.title, 200);
    const s = llm.clean(it.summaryZh || it.summary, SUM_MAX_IN); if (s) o.summary = s;
    return o;
  }) });
}
function validateCls(obj, cands) {
  const errors = [], arr = Array.isArray(obj && obj.items) ? obj.items : null;
  if (!arr) return { errors: ['没有 items'], data: null };
  const byId = new Map();
  arr.forEach(x => {
    const id = String(x && x.id || ''), m = /^c(\d+)$/.exec(id);
    if (!m || +m[1] < 1 || +m[1] > cands.length) { errors.push('编号 ' + id + ' 不在列表里'); return; }
    if (!CLASSES.includes(x.cls)) { errors.push(id + ' 的 cls「' + llm.clean(x.cls, 20) + '」不是规定的类别'); return; }
    if (typeof x.ai !== 'boolean') { errors.push(id + ' 的 ai 要写 true 或 false'); return; }
    byId.set(id, x);
  });
  const miss = cands.map((c, i) => 'c' + (i + 1)).filter(id => !byId.has(id));
  if (miss.length) errors.push('少了 ' + miss.slice(0, 8).join('、') + (miss.length > 8 ? ' 等 ' + miss.length + ' 条' : ''));
  if (errors.length) return { errors, data: null };
  return { errors: [], data: { items: cands.map(([, it], i) => { const x = byId.get('c' + (i + 1)); return { u: it.url, c: x.cls, ai: x.ai, why: llm.clean(x.why, 40) }; }) } };
}
const CLS_FAIL_RULES = [[/^没有 items$/, '没有 items'], [/不在列表里$/, '编号不在列表里'], [/不是规定的类别$/, '类别不对'], [/要写 true 或 false$/, 'ai 不是布尔值'], [/^少了 /, '少了条目']];
/**
 * cands：digest.clsCandidates 的 [[栏目, 条目], …]。opts：{ L 账本, deadline, chat（自测用） }。
 * 返回 { ok: true, model, items: [{ u, c, ai, why }], usage } 或 { ok: false, why, usage }（why：没用上模型的原因，存进 leadCls）
 */
async function classify(cands, opts) {
  opts = opts || {};
  if (!cands || !cands.length) return { ok: false, why: '没有候选' };
  const r = await llm.run(opts.L, FEATURE, { system: CLS_SYSTEM, user: clsUser(cands), maxTokens: 3000, expectOut: 60 * cands.length, validate: o => validateCls(o, cands),
    failRules: CLS_FAIL_RULES, deadline: opts.deadline, minLeftMs: opts.minLeftMs, chat: opts.chat });
  if (r.ok) return { ok: true, model: r.model, items: r.data.items, usage: r.usage, tries: r.tries };
  return { ok: false, why: r.budget ? '超出用量上限' : r.late ? '超时' : r.error ? '请求出错：' + String(r.error).slice(0, 80) : '分类不合格', usage: r.usage, tries: r.tries };
}

/* ---------- ② 摘要 ---------- */
const HINT = {
  incident: '这件事是安全事件或漏洞：按「谁（受影响的一方或发现者）、怎么发生的、影响多大、现在怎样（修复、调查、回应）」写',
  gov: '这件事是治理或法规进展：按「谁（机构、议员、法院、监管部门）、做了什么、对谁有什么要求、下一步什么时候」写',
  research: '这件事是研究或测试：按「谁、测了什么、结果是什么」写，写明是测试或研究，不要写成真实发生的攻击',
  safety: '这件事是 AI 安全动态：按「谁、做了什么或发生了什么、影响、现状」写',
};
const kindOf = e => e.kind === 'incident' ? 'incident' : e.kind === 'gov' ? 'gov' : e.label === '研究' ? 'research' : 'safety';
const SUM_SYSTEM = [
  '你是 AISecSight（AI 安全法规与动态网站）的新闻编辑助手。用户消息给出每周要点里一件事的报道（只有来源名、来源类型、时间、标题、摘要，可能只有一篇），请把这件事写成 2 到 3 句话，中英文各一份。',
  '规则：',
  '1. 只写报道里有的事实；不推测、不评价、不补充报道以外的背景，也不写报道里没有的比较或结论。各家说法不一致时，分别写明。',
  '1a. 几篇报道对同一个数量给出不同数字时（多半是统计时间不同），只写时间最新的那个，不要把两个数都写进来。',
  '2. 指控、未经证实或只有一方说法的内容，写明是谁说的（例如「美方称」「该公司称」「据称」），不能写成已确定的事实；不用褒贬词。',
  '3. 数字（数量、金额、比例、日期、版本号等）只能照抄这句所引用报道里出现过的，不换算、不估计、不四舍五入。',
  '4. 每句的 src 只写一个报道编号（如 "r1"），这句里的全部事实都必须在这一篇里写着。几家说的是不同的事实，就分成不同的句子，不要拼进一句；几家都写了的，选写得最全的那篇。不相干的两件事不要用「也」「同时」连起来。网站会在每句前面自动加上「据某某报道 / 某某称」，所以句子里不要再写出处：不写「据……」，也不要把 src 里的来源自己写成说话人。只有说话的是报道里提到的第三方（例如 FBI、某公司发言人）时，才写「某某称」。每句要有主语：来源是机构自己的公告时，也不要写成「12月23日表示，……」这种没有主语的句子，直接写它做了什么（「12 月 23 日，司法部撤销了……」）。每句要能单独读懂：不要用「其」「该公司」指代句子里没出现过的对象。',
  '4a. 某篇报道转述别家媒体或机构的数据或说法时（例如 IT之家转述路透社的数据），这句必须加 via 写原始出处，照报道里的写法（例如 "路透社"），viaEn 写它的英文名（例如 "Reuters"）；网站会拼成「据 IT之家援引路透社报道」。句子里不要再写「据报道」。报道里写着「路透社……报道」「美联社援引……」的数字，都属于这种情况；来源本身就是那家媒体时不用写。',
  '5. 结构：用户消息会说明这件事的类型和写法（谁、怎么发生、影响、现状等），按它写；报道里没有的要素就不写，不要编。',
  '6. points：2 到 3 句，最重要的放前面，每句中文不超过 55 个字，几句中文合计不超过 130 个字；每句英文不超过 150 个字符，几句合计不超过 450 个字符。材料少就写 2 句短的，不要为凑字数重复同一件事，也不要写「这不是最终定论」这类没有事实的话。',
  '7. 每句的 en 是对应中文的英文表述，意思一致，用美式拼写和日期（labeling、December 24）；专有名词保留原文写法。英文句子不要以 According to 开头，也不要以来源名加 said / reported 开头。',
  '8. 引用原话时用「」，并且必须和报道里的文字一字不差；没把握就不要用引号。',
  '9. 报道信息不足以写出 2 句有实际内容的话时，只输出 {"skip":"信息不足"}。',
  '10. ' + llm.INJECT_NOTE,
  '11. 只输出一个 json 对象，不要输出其他任何文字：{"points":[{"zh":"中文句子","en":"English sentence","src":["r1"]},{"zh":"中文句子","en":"English sentence","src":["r1"],"via":"路透社","viaEn":"Reuters"}]}',
  '没有转引时不写 via、viaEn。',
].join('\n');
function sumUser(e, reports) {
  return '类型与写法：' + HINT[kindOf(e)] + '。\n\n' + B.userMsg(reports);
}
const ZH_MIN = 50, ZH_MAX = 140, ZH_ONE = 60, EN_MAX = 520;
/* 通讯社、大报：报道里「路透社……报道公布数据称，约 80 个机构……」这类转述，句子用了那里的数字就要写 via（2026-12-23：第 12 期试跑漏写了路透社） */
const WIRES = [['路透社', /路透社?|\bReuters\b/i], ['美联社', /美联社|Associated Press|\bAP\b/], ['彭博社', /彭博社?|Bloomberg/i], ['法新社', /法新社|\bAFP\b/], ['华尔街日报', /华尔街日报|Wall Street Journal|\bWSJ\b/i],
  ['纽约时报', /纽约时报|New York Times/i], ['华盛顿邮报', /华盛顿邮报|Washington Post/i], ['金融时报', /金融时报|Financial Times/i]];
const wireOf = s => WIRES.find(([, re]) => re.test(s));
const sentencesOf = s => String(s || '').split(/[。！？\n]|\.(?=\s)/).filter(Boolean);
/** 这句的数字只出现在所引报道里转述别家的那句话、却没写 via 时，返回那家的名字（来源自己就是那家的不算） */
function wireMissing(zh, r) {
  const ss = sentencesOf(r.text);
  for (const n of llm.numbersOf(zh)) {
    const hit = ss.filter(x => { const set = llm.numSet(x); return n.v.some(v => set.has(v)); }), body = hit.filter(x => !(r.title && llm.squash(x) === llm.squash(r.title)) && !(r.titleZh && llm.squash(x) === llm.squash(r.titleZh)) && !(r.titleEn && llm.squash(x) === llm.squash(r.titleEn)));
    const w = body.length && body.every(wireOf) ? wireOf(body[0]) : null;   // 标题一般不写出处，只看正文；正文里有一句不带别家名字也写了这个数，就不要求
    if (w && !w[1].test(r.source)) return w[0];
  }
  return '';
}
/* 「12月23日表示，因……」：网站前面加了「据美国司法部称，」，句子自己没有主语（2026-12-28，第 13 期） */
const NO_SUBJ = /^(\d{1,2}\s*月\s*\d{1,2}\s*日)?[，,\s]*(表示|称|宣布称|说|指出|透露|确认称)(?![^，。]{0,2}(号|为))/;
/* 两句里同一样东西的数量不同（「超 4000 个技能」「约 9100 个恶意技能」，第 13 期）：量词相同、后面 8 个字内有共同的词、数都不小于 100 */
const COUNT_RE = /(\d[\d,.]*)\s*(万|亿)?\s*(?:多|余)?\s*(个|家|名|人|起|款|台|条)([^，。；、]{0,8})/g;
function countClash(points) {
  const all = points.map(p => [...String(p.zh).matchAll(COUNT_RE)].map(m => ({ s: m[0], n: parseFloat(m[1].replace(/,/g, '')) * (m[2] === '万' ? 1e4 : m[2] === '亿' ? 1e8 : 1), q: m[3], w: m[4] })).filter(x => x.n >= 100));
  const big = s => { const o = new Set(); for (const r of String(s).match(/[一-鿿]{2,}/g) || []) for (let i = 0; i + 2 <= r.length; i++) o.add(r.slice(i, i + 2)); return o; };
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) for (const a of all[i]) for (const b of all[j])
    if (a.n !== b.n && a.q === b.q) { const g = big(b.w); if ([...big(a.w)].some(x => g.has(x))) return [a.s, b.s]; }
  return null;
}
/**
 * 校验：返回 { errors, data }；data = { skip } 或 { points: [{ zh, en, src, via?, viaEn? }] }。
 * trim（第二次重写时用）：只是总长度超了、有 3 句时，去掉最后一句（提示词要求最重要的放前面），剩下两句合格就用，不整条作废（2026-12-23：试跑 10 条里 2 条因为超长没写成）
 */
function validateSum(obj, reports, trim) {
  if (trim && Array.isArray(obj && obj.points) && obj.points.length === 3) {
    const full = validateSum(obj, reports);
    if (!full.errors.length || !full.errors.every(x => /^几句(中文合计要|英文合计不超过)/.test(x))) return full;
    const cut = validateSum({ points: obj.points.slice(0, 2) }, reports);
    return cut.errors.length ? full : cut;
  }
  if (typeof (obj && obj.skip) === 'string' && !obj.points) return { errors: [], data: { skip: llm.clean(obj.skip, 100) || '信息不足' } };
  const errors = [], byId = new Map(reports.map(r => [r.id, r]));
  const pts = Array.isArray(obj && obj.points) ? obj.points : [];
  if (pts.length < 2 || pts.length > 3) errors.push('points 要 2–3 句，现在 ' + pts.length + ' 句');
  const points = [];
  pts.slice(0, 4).forEach((p, i) => {
    const label = '第 ' + (i + 1) + ' 句', e = [];
    if (!p || typeof p !== 'object') { errors.push(label + ' 格式不对'); return; }
    const zh = B.fixAgent(llm.clean(p.zh), reports), en = llm.clean(p.en), src = Array.isArray(p.src) ? [...new Set(p.src.map(String))] : [];
    if (!src.length) e.push(label + ' 没有 src');
    if (src.length > 1) e.push(label + ' 的 src 只能写一个编号：这句的事实要都在这一篇里，几家各说一部分的就分成几句');
    const bad = src.filter(id => !byId.has(id)); if (bad.length) e.push(label + ' 的 src 不在报道列表里：' + bad.join('、'));
    e.push(...llm.textErrors(label + ' zh', zh, 'zh', ZH_ONE + 12, 6), ...llm.textErrors(label + ' en', en, 'en', 400, 15));
    if (NO_SUBJ.test(zh)) e.push(label + ' zh 没有主语（「' + NO_SUBJ.exec(zh)[0] + '」）：写清是谁，或直接写做了什么');
    if (/^(据|根据|按照)/.test(zh)) e.push(label + ' zh 自带了出处（「据……」由网站加）');
    if (B.HEARSAY_ZH.test(zh)) e.push(label + ' 以「有报道称」开头：转引别家时写 via（原始出处），不是转引就删掉这几个字');
    else { const m = B.SELF_SRC_ZH.exec(zh); if (m) e.push(label + ' zh 以「' + m[0] + '」开头：网站已经加了「据……称」，删掉这几个字'); }
    const via = llm.clean(p.via, 40), viaEn = llm.clean(p.viaEn, 80);
    if (via || viaEn) {
      if (src.length !== 1) e.push(label + ' 的 via 只能用于只引一篇报道的句子');
      if (!via || !viaEn) e.push(label + ' 的 via、viaEn 要一起写');
      else if (byId.has(src[0]) && !llm.squash(byId.get(src[0]).text).includes(llm.squash(via).replace(/^《|》$/g, ''))) e.push(label + ' 的 via「' + via + '」在 ' + src[0] + ' 里找不到');
      if (viaEn && llm.nCjk(viaEn) > 0) e.push(label + ' 的 viaEn 不是英文');
    }
    if (/^according to\b/i.test(en)) e.push(label + ' en 以 According to 开头');
    { const m = B.selfSrcEn(zh, en); if (m) e.push(label + ' en 以「' + m[0] + '」开头：网站已经加了出处，删掉这几个字'); }
    if (zh && en && llm.normCmp(zh) === llm.normCmp(en)) e.push(label + ' en 和 zh 相同');
    const rs = src.filter(id => byId.has(id)).map(id => byId.get(id));
    if (rs.length) {
      if (rs.length === 1 && !via) { const w = wireMissing(zh, rs[0]); if (w) e.push(label + ' 的数字是 ' + src[0] + ' 转述「' + w + '」的：加 via 和 viaEn 写原始出处'); }
      /* 「据 AP 报道，美联社援引……」：来源自己就是这家通讯社（中英文名不同，selfCite 认不出） */
      const wire = rs.map(r => wireOf(r.source)).find(w => w && w[1].test(zh)); if (wire) e.push(label + ' zh 又写了「' + wire[0] + '」：网站已经加了「据……报道」，直接写内容（「美联社援引官员称」写成「官员称」）');
      /* 「据 Transluce 报道，Transluce 的一项新调查发现……」：出处和句首是同一个名字 */
      for (const r of rs) { const n = llm.squash(String(r.source).replace(/^公众号[：:]/, '')); if (n.length >= 3 && llm.squash(zh).startsWith(n)) { e.push(label + ' zh 以来源名「' + r.source + '」开头，和网站加的出处重复：直接写调查或报道的内容'); break; } }
      const self = B.selfCite(zh, en, rs, via || viaEn ? { zh: via, en: viaEn } : null); if (self) e.push(label + ' 又把来源「' + self + '」写成了说话人（网站已经加了「据……」，去掉这几个字）');
      const own = rs.map(r => r.text).join('\n');
      const bn = llm.badNumbers(zh + ' ' + en, own); if (bn.length) e.push(label + ' 的数字 ' + bn.join('、') + ' 不在它引用的 ' + src.join('、') + ' 里');
      const bq = B.quoteErrors(zh, en, own); if (bq.length) e.push(label + ' 引号里的话在 ' + src.join('、') + ' 里找不到：' + bq.join('、'));
    }
    if (e.length) errors.push(...e); else points.push(Object.assign({ zh, en, src: src.filter(id => byId.has(id)) }, via && viaEn ? { via, viaEn } : {}));
  });
  if (!trim) { const c = countClash(points); if (c) errors.push('两句给出了不同的数量（' + c.join('、') + '）：只写时间最新的那个'); }   // 只在第一次写时要求重写：分项数字也可能碰巧像，第二次放行
  if (!errors.length) {
    const total = points.reduce((n, p) => n + llm.zhLen(p.zh), 0);
    if (total < ZH_MIN || total > ZH_MAX) errors.push('几句中文合计要 ' + ZH_MIN + '–' + ZH_MAX + ' 字，现在 ' + total + ' 字');
    const totEn = points.reduce((n, p) => n + p.en.length, 0);   // 电脑版卡片 1280×720 下英文约 520 个字符（不含出处）放得下（12-22 截图）
    if (totEn > EN_MAX) errors.push('几句英文合计不超过 ' + EN_MAX + ' 个字符，现在 ' + totEn);
  }
  return { errors, data: errors.length ? null : { points } };
}
const SUM_FAIL_RULES = B.FAIL_RULES.concat([[/^points 要 2–3 句/, '句数不是 2–3'], [/^几句中文合计要/, '总字数不合要求'], [/的 src 只能写一个编号/, '一句引了几家'], [/转述「.*」的：加 via/, '漏写原始出处'], [/zh 以来源名「|zh 又写了「/, '句首重复来源'], [/^几句英文合计不超过/, '英文太长'], [/zh 没有主语/, '没有主语'], [/^两句给出了不同的数量/, '数量前后不一']]);

/** 一件事的报道：card = 视图或往期里的卡片（主条目 + also）；没有卡片时用这一期存的条目和 others。more(url) → 条目库里那篇 */
function reportsOf(e, card, more) {
  const base = card || { url: e.url, title: e.title, titleZh: e.titleZh, summary: e.summary, summaryZh: e.summaryZh, source: e.source, tier: e.tier, date: e.date,
    also: (e.others || []).map(([s, u]) => ({ source: s, url: u })) };
  /* 原文首段摘录（enrich 抓的 lede）合格时用它当摘要，同 publish.ledeSrc：视图里的卡片发布时已经换过，另有报道从条目库取时在这里换 */
  const en = require('./enrich');
  const withLede = u => { const x = more && more(u); return x && en.ledeOk(x) ? Object.assign({}, x, { summary: en.ledeText(x) }) : x; };
  return B.buildReports(base, withLede, 8);
}
/** 一件：返回 { ok, ai（存进 lead[i].ai 的成品）, reports, skip?, why?, usage, tries } */
async function summarizeOne(e, card, more, opts) {
  opts = opts || {};
  const reports = reportsOf(e, card, more);
  if (!reports.length) return { ok: false, why: '没有材料', reports };
  let nth = 0;
  const r = await llm.run(opts.L, FEATURE, { system: SUM_SYSTEM, user: sumUser(e, reports), maxTokens: 1500, expectOut: 450, validate: o => validateSum(o, reports, ++nth > 1),
    failRules: SUM_FAIL_RULES, deadline: opts.deadline, minLeftMs: opts.minLeftMs, chat: opts.chat });
  if (!r.ok) return { ok: false, why: r.budget ? '超出用量上限' : r.late ? '超时' : r.error ? '请求出错：' + String(r.error).slice(0, 80) : '不合格：' + ((r.tries[r.tries.length - 1] || {}).errors || []).slice(0, 3).join('；'), reports, usage: r.usage, tries: r.tries };
  if (r.data.skip) return { ok: false, skip: r.data.skip, why: '模型说' + r.data.skip, reports, usage: r.usage, tries: r.tries };
  const ai = B.pack({ title: '-', titleEn: '-', points: r.data.points, latest: null }, reports, { at: new Date().toISOString(), model: r.model, v: SUM_V });
  delete ai.title; delete ai.titleEn; delete ai.latest;
  return { ok: true, ai, reports, usage: r.usage, tries: r.tries };
}
/** 存的成品是否完整（页面、手机版、接口用之前都过一遍，坏的当没有） */
const aiOk = b => !!(b && Array.isArray(b.points) && b.points.length && Array.isArray(b.refs) && b.refs.length &&
  b.points.every(p => p && p.zh && p.en && Array.isArray(p.r) && p.r.length && p.r.every(i => b.refs[i])));
/** 几句连起来的正文（手机版、RSS 用；lang 'zh' | 'en'，enOf 同 ai-brief.cite）：各句前面拼出处，同一出处连着的几句只写一次「据……」（同电脑版 wkAiParts） */
function textOf(b, lang, enOf) {
  let prev = '';
  return b.points.map(p => { const x = B.line(b, p, lang, enOf), c = x.cite === prev ? '' : x.cite; prev = x.cite; return c + x.text; }).join(lang === 'en' ? ' ' : '');
}
/** 这一期第 i 件要显示的 AI 摘要（规则 5 起的期、成品完整的），没有返回 null */
const aiOf = (d, e) => (d && d.leadRule || 0) >= 5 && e && aiOk(e.ai) ? e.ai : null;
/** 接口用：label「AI生成」、各句拼好出处、AIGC 对象（与事件综述 aigen.apiBrief 一致） */
function apiSummary(d, e, srcEn) {
  const b = aiOf(d, e); if (!b) return undefined;
  const one = p => { const z = B.line(b, p, 'zh'), en = B.line(b, p, 'en', srcEn ? r => srcEn(r.source) : null); return { text: z.cite + z.text, textEn: en.cite + en.text, sources: p.r.map(i => ({ source: b.refs[i].s, url: b.refs[i].u })) }; };
  return { label: 'AI生成', points: b.points.map(one), basedOnReports: b.n, generatedAt: b.at, model: b.model || undefined, AIGC: B.aigc(e.url, b.at).AIGC };
}

/* ---------- 看点的退路：套话或半句不显示 ---------- */
/* 半句：以「后 / 时 / 称 / 的 / 和……」或逗号、顿号收尾，或括号、引号不成对（「路透社今天（15 日）凌晨的报道公布数据称，微软软件曝出安全漏洞后」） */
const HALF_END = /([，、；：,;:（(“「‘《]|(之后|以后|后|时|之际|前|期间|中|称|表示|指出|认为|的|和|与|及|或|在|对|向|从|为|因|由于|随着|据|若|如果|但|而|并|且|被|把|将|让))$/;
const pairOk = s => [['（', '）'], ['(', ')'], ['“', '”'], ['「', '」'], ['《', '》']].every(([a, b]) => s.split(a).length === s.split(b).length);
/* 套话：和标题没有一个共同的词（两个以上汉字、或 3 个字母以上的拉丁词、或数字），又只讲泛泛的风险、挑战（「潜在的滥用也带来了额外的安全、安保和伦理风险」） */
const GENERIC = /(风险|挑战|机遇|问题|影响|重要|关注|意义|伦理|安全|发展|趋势)/;
function pointOk(point, title) {
  const p = String(point || '').trim().replace(/[。！？!?.…]+$/, '');
  if (!p) return false;
  if (HALF_END.test(p) || !pairOk(p)) return false;
  const t = String(title || '');
  const big = new Set(); for (const run of t.match(/[一-鿿]{2,}/g) || []) for (let i = 0; i + 2 <= run.length; i++) big.add(run.slice(i, i + 2));
  let share = false; for (const run of p.match(/[一-鿿]{2,}/g) || []) { for (let i = 0; i + 2 <= run.length; i++) if (big.has(run.slice(i, i + 2)) && !GENERIC.test(run.slice(i, i + 2))) { share = true; break; } if (share) break; }
  const lat = s => new Set((String(s).match(/[A-Za-z][A-Za-z0-9-]{2,}|\d+/g) || []).map(w => w.toLowerCase()));
  if (!share) { const a = lat(t); for (const w of lat(p)) if (a.has(w)) { share = true; break; } }
  if (!share && /\d/.test(p)) share = true;
  return share || !GENERIC.test(p);
}

/* ---------- 每周任务用：给一期的五件事写摘要，写回这一期 ---------- */
/** 卡片：视图与往期（data 下的 model-safety / ai-news 的 -data 与 -archive）里网址相同的那张 */
function cardIndex() {
  const store = require('./store'), path = require('path'), m = new Map();
  for (const f of ['model-safety-data.json', 'ai-news-data.json', 'model-safety-archive.json', 'ai-news-archive.json']) {
    const j = store.readJSON(path.join(store.DATA_DIR, f), null);
    for (const it of (j && j.items) || []) if (it && it.url && !m.has(it.url)) m.set(it.url, it);
  }
  return m;
}
/** 条目库（Map id → 条目）→ 按网址取（原文网址也认） */
function moreOf(items) {
  const byUrl = new Map();
  for (const it of (items ? items.values() : [])) { if (it.url) byUrl.set(it.url, it); if (it.origUrl) byUrl.set(it.origUrl, it); }
  return u => byUrl.get(u) || null;
}
/**
 * 给第 id 期的五件事写摘要（已有合格摘要且版本相同的跳过；opts.force 全部重写）。opts：{ L, deadline, chat, force, file }。
 * 每件单独记成败；不合格的不写，页面用看点（看点不合格就不显示）。返回 { done, failed: [{ url, why }], skipped, stopped? }
 */
async function summarize(id, items, opts) {
  opts = opts || {};
  const store = require('./store'), path = require('path'), dg = require('./digest');
  const f = opts.file || path.join(dg.DIR, id + '.json'), d = store.readJSON(f, null);   // opts.file 只给测试用
  if (!d || !Array.isArray(d.lead) || !d.lead.length) return { done: 0, failed: [], skipped: 0 };
  if ((d.leadRule || 0) < 5) return { done: 0, failed: [], skipped: d.lead.length, why: '规则 5 以前的期不写' };
  const cards = cardIndex(), more = moreOf(items), res = { done: 0, failed: [], skipped: 0 };
  for (const e of d.lead) {
    if (!opts.force && aiOk(e.ai) && e.ai.v === SUM_V) { res.skipped++; continue; }
    const r = await summarizeOne(e, cards.get(e.url), more, opts);
    if (r.ok) { e.ai = r.ai; res.done++; }
    else { res.failed.push({ url: e.url, why: r.why }); if (/超出用量上限|超时/.test(r.why || '')) { res.stopped = r.why; break; } }
  }
  /* 写回时按网址只挂 ai（调用模型的几分钟里别的步骤可能改过这一期；这期的几件事换了的不挂） */
  if (res.done) {
    const cur = store.readJSON(f, null), got = new Map(d.lead.filter(e => aiOk(e.ai)).map(e => [e.url, e.ai]));
    if (cur && Array.isArray(cur.lead)) { cur.lead.forEach(e => { if (got.has(e.url)) e.ai = got.get(e.url); }); store.writeJSON(f, cur); }
  }
  return res;
}

module.exports = { classify, summarize, summarizeOne, reportsOf, validateCls, validateSum, clsUser, sumUser, aiOk, aiOf, textOf, apiSummary, pointOk, cardIndex, moreOf, kindOf,
  CLS_SYSTEM, SUM_SYSTEM, CLASSES, FEATURE, SUM_V, ZH_MIN, ZH_MAX };
