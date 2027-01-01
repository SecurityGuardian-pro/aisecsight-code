'use strict';
/**
 * 安全动态「事件综述」：
 *   来源 ≥3 的事件，用各篇报道的标题、摘要、来源名、时间写中立标题 + 3–5 句综述 + 最新进展（中英文）。
 *   每句引用哪几篇（src，报道编号 r1…）由模型给；「据某某报道 / 称」由网站按来源类型拼上：
 *     媒体 →「报道」/ reported；官方与机构 →「称」/ said；个人博客、公众号 →「称」/ wrote；X 等社交账号 →「在 X 上称」/ posted on X。
 *   数字按句校验：每句里的数字要在这句引用的那几篇里出现过；标题里的数字在任一篇里出现过即可。
 * 12-08 三次试算（服务器只读，合计 246,324 token）后 12-09 正式实现：调度、缓存、记账在 aigen.js；卡片上存 pack() 的成品，出处在渲染时拼（line()）；
 *   页面标「AI 生成」，接口带 GB 45438 附录 E 的 AIGC 对象（aigc()）。电脑版的出处拼法是 cite() 的移植（ai-law-explorer.html aiCite），改这里要两处一起改。
 */
const llm = require('./llm');

const SOCIAL_RE = /^https?:\/\/(www\.|mobile\.)?(x\.com|twitter\.com|bsky\.app|threads\.net|weibo\.com|m\.weibo\.cn)\//i;   // 同 publish.js PERSONAL_SOCIAL_RE
const PLATFORM = h => /bsky/.test(h) ? ['Bluesky', 'Bluesky'] : /threads/.test(h) ? ['Threads', 'Threads'] : /weibo/.test(h) ? ['微博', 'Weibo'] : ['X', 'X'];
let EXPERT = null;
const expertNames = () => { if (!EXPERT) { EXPERT = new Set(); try { for (const s of require('./sources').SOURCES) if (s.expert) EXPERT.add(s.name); } catch (e) { /* 没有信源表 */ } } return EXPERT; };

/** 来源类型：media 媒体、official 官方与机构的自家发布、personal 个人博客与公众号、social 社交账号 */
function sourceKind(r) {
  const u = String(r.url || ''), name = String(r.source || '');
  if (SOCIAL_RE.test(u) || /（X）$|\(X\)$/.test(name)) { let h = ''; try { h = new URL(u).hostname; } catch (e) { /* 坏网址 */ } return { kind: 'social', platform: PLATFORM(h) }; }
  if (r.tier === 'gov' || r.tier === 'org') return { kind: 'official' };
  if (/^公众号[：:]/.test(name) || expertNames().has(name)) return { kind: 'personal' };
  return { kind: 'media' };
}
const KIND_ZH = { media: '媒体', official: '官方或机构', personal: '个人博客或公众号', social: '社交账号' };

/* 出处里的来源名：社交账号去掉「（X）」（后面写「在 X 上称」）；公众号写成 公众号「名称」；去掉「on MSN」；英文把全角括号换成半角 */
const nameZh = r => { let n = String(r.source || '').trim().replace(/\s+on\s+MSN$/i, ''); if (r.kind === 'official') n = n.replace(/[：:]\s*(Newsroom|News|Blog|博客|新闻|官网|官方博客)$/i, ''); if (r.kind === 'social') n = n.replace(/\s*[（(](X|Twitter|Bluesky|Threads|微博)[）)]\s*$/, ''); return n.replace(/^公众号[：:]\s*(.+)$/, '公众号「$1」'); };
const nameEn = r => nameZh(r).replace(/^公众号「(.+)」$/, '$1 (WeChat)').replace(/\s*（\s*/g, ' (').replace(/\s*）\s*/g, ') ').replace(/\s+/g, ' ').trim();
const ORDER = ['media', 'official', 'personal', 'social'];
const VERB = { media: ['报道', 'reported'], official: ['称', 'said'], personal: ['称', 'wrote'], social: null };
const listEn = a => a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
/* 拼中文出处：只在片段交界处、汉字和字母数字之间加空格；来源名内部不动（「36氪」不会变成「36 氪」） */
const J = (...parts) => parts.reduce((acc, p) => { if (!p) return acc; const a = acc.slice(-1), b = p[0], need = (/[一-鿿]/.test(a) && /[A-Za-z0-9]/.test(b)) || (/[A-Za-z0-9]/.test(a) && /[一-鿿]/.test(b)); return acc + (need ? ' ' : '') + p; }, '');
/* 短写法里排第一的来源：官方 > 媒体 > 个人 > 社交，同类取最早的一篇 */
const LEAD = { official: 0, media: 1, personal: 2, social: 3 };
/**
 * 拼出处：reports 是这句引用的报道（已带 kind）。
 * 返回 { zh, en }（页面显示的短写法）和 { zhFull, enFull }（完整写法，放悬停提示）：
 *   一家：两种写法相同，如「据 A 报道，」/ 'A reported: '；
 *   多家同一类：「据 A 等 3 家报道，」/ 'A and 2 others reported: '；社交「据 A 等 2 个账号在 X 上称，」/ 'A and 1 other account posted on X: '；
 *   类型混在一起：「据 A 等 3 个来源，」/ 'A and 2 other sources: '（不能都写「报道」，否则把 X 帖子说成了报道）。
 */
function cite(reports, via, enOf) {
  const EN = r => { let n = enOf ? String(enOf(r) || '').replace(/\s+on\s+MSN$/i, '').trim() : ''; if (n && r.kind === 'social') n = n.replace(/\s*[（(](X|Twitter|Bluesky|Threads|微博|Weibo)[）)]\s*$/, ''); return n || nameEn(r); };   // 英文模式的来源名：页面传 srcName（SRC_EN）、接口传 aigen.srcEn；没有的照中文名
  const seen = new Set(), rs = reports.filter(r => { const k = nameZh(r); if (seen.has(k)) return false; seen.add(k); return true; });
  const groups = [];
  for (const kind of ORDER) {
    const g = rs.filter(r => r.kind === kind);
    if (!g.length) continue;
    if (kind === 'social') {
      const byP = new Map(); g.forEach(r => { const p = (r.platform || ['X', 'X']); const k = p[0]; if (!byP.has(k)) byP.set(k, { p, rs: [] }); byP.get(k).rs.push(r); });
      for (const { p, rs: pr } of byP.values()) groups.push({ zh: J(pr.map(nameZh).join('、'), '在', p[0], '上称'), en: listEn(pr.map(EN)) + ' posted on ' + p[1] });
    } else groups.push({ zh: J(g.map(nameZh).join('、'), VERB[kind][0]), en: listEn(g.map(EN)) + ' ' + VERB[kind][1] });
  }
  const zhFull = J('据', groups.map(g => g.zh).join('、'), '，'), enFull = listEn(groups.map(g => g.en)) + ': ';
  if (rs.length === 1 && via && via.zh) {
    const r = rs[0], k = r.kind, p = r.platform || ['X', 'X'];
    const zh = k === 'social' ? J('据', nameZh(r), '在', p[0], '上援引', via.zh, '称，') : J('据', nameZh(r), '援引', via.zh, VERB[k][0] + '，');
    const en = EN(r) + ', citing ' + via.en + ', ' + (k === 'social' ? 'posted on ' + p[1] : VERB[k][1]) + ': ';
    return { zh, en, zhFull: zh, enFull: en, n: 1 };
  }
  if (rs.length <= 1) return { zh: zhFull, en: enFull, zhFull, enFull, n: rs.length };
  const lead = rs.slice().sort((a, b) => (LEAD[a.kind] - LEAD[b.kind]) || ((a.t || 0) - (b.t || 0)))[0];
  const n = rs.length, others = n - 1, kinds = new Set(rs.map(r => r.kind)), plats = new Set(rs.map(r => (r.platform || ['X'])[0]));
  let zh, en;
  if (kinds.size === 1 && lead.kind === 'social' && plats.size === 1) {
    const p = lead.platform || ['X', 'X'];
    zh = J('据', nameZh(lead), '等 ' + n + ' 个账号在', p[0], '上称，'); en = EN(lead) + ' and ' + others + ' other account' + (others > 1 ? 's' : '') + ' posted on ' + p[1] + ': ';
  } else if (kinds.size === 1 && lead.kind !== 'social') {
    zh = J('据', nameZh(lead), '等 ' + n + ' 家' + VERB[lead.kind][0] + '，'); en = EN(lead) + ' and ' + others + ' other' + (others > 1 ? 's' : '') + ' ' + VERB[lead.kind][1] + ': ';
  } else {
    zh = J('据', nameZh(lead), '等 ' + n + ' 个来源，'); en = EN(lead) + ' and ' + others + ' other source' + (others > 1 ? 's' : '') + ': ';
  }
  return { zh, en, zhFull, enFull, n };
}

const bjTime = t => new Date(t + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const bjDay = t => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const ts = d => Date.parse(d) || 0;
const normName = s => String(s || '').replace(/\s+/g, '').toLowerCase();

/** 事件里有几个不同来源（主条目 + 另有报道，按来源名去重） */
const distinctSources = card => new Set([card.source].concat((card.also || []).map(a => a && a.source)).filter(Boolean).map(normName)).size;

/* 社交账号是不是当事方：账号名（去掉「（X）」）或括号里的机构名（「Aravind Srinivas（Perplexity CEO）」里的 Perplexity），
   与主条目的 title / titleZh 有相同的词——拉丁词 ≥3 个字母（CEO、News 这类通用词不算），或连续 2 个以上汉字 */
const PARTY_STOP = new Set(['ceo', 'cto', 'cfo', 'coo', 'founder', 'cofounder', 'the', 'and', 'for', 'news', 'official', 'team', 'lab', 'labs', 'inc', 'ltd', 'llc', 'research', 'security', 'blog', 'says', 'said']);
const latinWords = s => new Set((String(s || '').match(/[A-Za-z][A-Za-z0-9]{2,}/g) || []).map(w => w.toLowerCase()).filter(w => !PARTY_STOP.has(w)));
function isParty(r, main) {
  const name = String(r.source || '').replace(/\s*[（(](X|Twitter|Bluesky|Threads|微博)[）)]\s*$/i, ''), t = [main.title, main.titleZh].filter(Boolean).join(' ');
  const tw = latinWords(t);
  for (const w of latinWords(name)) if (tw.has(w)) return true;
  for (const run of name.match(/[一-鿿]{2,}/g) || []) for (let i = 0; i + 2 <= run.length; i++) if (t.includes(run.slice(i, i + 2))) return true;
  return false;
}

/**
 * 一件事的报道列表：card（安全动态的卡片：主条目字段 + also）；more(url) → 条目库里的那篇（取摘要和译文）：{ summary, summaryZh, summaryEn, titleZh, titleEn } 或 null。
 * 按网址去重；卡片的非社交来源有 3 个及以上时，不给模型非当事方的社交账号（isParty；主条目本身是社交帖子时保留）；
 * 超过 max 篇时先保证每个来源一篇（最早那篇），主条目一定在；再按时间排，编号 r1、r2…
 */
function buildReports(card, more, max) {
  max = max || 10;
  const raw = [Object.assign({ main: true }, card)].concat((card.also || []).filter(a => a && a.url && !a.nb));   // nb：综合报道，不用来写综述（publish.storyMain 的 noBrief）
  const seenU = new Set();
  let all = [];
  for (const a of raw) {
    if (!a.url || seenU.has(a.url)) continue; seenU.add(a.url);
    const x = (more && more(a.url)) || {};
    /* 另有报道里存的标题可能是中文译名（原文英文）：原标题取条目库里的，译名放进 titleZh */
    const aT = String(a.title || ''), xT = String(x.title || ''), aIsZhTr = !a.main && xT && aT && aT !== xT && llm.nCjk(aT) >= 4 && llm.nCjk(xT) < 4;
    const r = {
      main: !!a.main, url: a.url, source: a.source || '', tier: a.tier || x.tier || '', t: ts(a.date || x.date),
      title: llm.clean(a.main ? (aT || xT) : (xT || aT), 300), titleZh: llm.clean(a.titleZh || x.titleZh || (aIsZhTr ? aT : ''), 200), titleEn: llm.clean(a.titleEn || x.titleEn, 300),
      summary: llm.clean(a.main ? card.summary || x.summary : x.summary, 700), summaryZh: llm.clean(a.main ? card.summaryZh || x.summaryZh : x.summaryZh, 500), summaryEn: llm.clean(a.main ? card.summaryEn || x.summaryEn : x.summaryEn, 700),
    };
    Object.assign(r, sourceKind(r));
    all.push(r);
  }
  if (new Set(all.filter(r => r.kind !== 'social').map(r => normName(r.source))).size >= 3) {
    const main = all.find(r => r.main) || all[0];
    all = all.filter(r => r.main || r.kind !== 'social' || isParty(r, main));
  }
  let pick = all;
  if (all.length > max) {
    const first = new Map();
    for (const r of all.slice().sort((a, b) => a.t - b.t)) { const k = normName(r.source); if (!first.has(k)) first.set(k, r); }
    const keep = new Set([all[0]]);
    for (const r of first.values()) { if (keep.size >= max) break; keep.add(r); }
    for (const r of all.slice().sort((a, b) => b.t - a.t)) { if (keep.size >= max) break; keep.add(r); }
    pick = all.filter(r => keep.has(r));
  }
  pick.sort((a, b) => a.t - b.t || (b.main - a.main));
  pick.forEach((r, i) => { r.id = 'r' + (i + 1); r.time = r.t ? bjTime(r.t) : ''; r.text = [r.title, r.titleZh, r.titleEn, r.summary, r.summaryZh, r.summaryEn, r.time].filter(Boolean).join('\n'); });
  return pick;
}

const SYSTEM = [
  '你是 AISecSight（AI 安全法规与动态网站）的新闻编辑助手。用户消息给出同一事件的多篇报道（只有来源名、来源类型、时间、标题、摘要），请写一份中立的事件综述，中英文各一份。',
  '规则：',
  '1. 只写报道里有的事实；不推测、不评价、不补充报道以外的背景，也不写报道里没有的比较或结论（例如「两方说法不一致」「这表明……」）。各家说法不一致时，分别写明各自的说法。',
  '2. 指控、未经证实或只有一方说法的内容，必须写明是谁说的（例如「美方称」「该公司称」「据称」），不能写成已确定的事实；不站队，不用褒贬词。标题同样如此。',
  '3. 数字（数量、金额、比例、日期、版本号等）只能照抄这句所引用报道里出现过的，不换算、不估计、不四舍五入。',
  '4. 每句的 src 列出这句依据的报道编号（如 "r1"），只能用报道列表里的编号。网站会在每句前面自动加上「据某某报道 / 某某称」，所以句子里不要再写出处：不写「据……」，也不要把 src 里的来源自己写成说话人（例如 src 是 Arena，就不要写「Arena 称」「Arena 表示」）；来源名的中文写法和它的下属部门也一样（src 是 Microsoft Security，就不要写「微软称」「微软威胁情报部门称」），也不要用「该机构称」「该公司称」指代来源自己。说话人也不要放进句子开头的分句里（src 是 Aravind Srinivas 时，不要写「Perplexity CEO Aravind Srinivas 披露，……」）。只有说话的是报道里提到的第三方（例如 FBI、亚马逊、某公司发言人）时，才写「某某称」。来源本身可以作为做事的一方来写（例如「Perplexity 拦截了所有尝试」），只是不要写成说话人。每句要能单独读懂：不要用「其」「该公司」去指代句子里没出现过的对象。',
  '4a. 选 src 时，同一内容有官方或媒体报道的，优先引用它们；社交账号（type 为「社交账号」）只在说话的就是账号本人（当事公司、当事人）时，或这条内容只有它有时，才引用。',
  '4b. 某篇报道转述别家媒体的报道（例如联合早报援引《纽约时报》）时，这句加 via 写原始出处，照报道里的写法（例如 "《纽约时报》"），viaEn 写它的英文名（例如 "The New York Times"）；网站会拼成「据联合早报援引《纽约时报》报道」。句子里不要再写「有报道称」「据报道」，也不要把原始出处写成说话人（不写「《纽约时报》报道」「《纽约时报》引述」）。via 只用于只引一篇报道的句子。',
  '5. title：概括整件事的中立标题，不照抄任何一篇的原标题，中文不超过 28 个字；titleEn 是对应的英文标题。标题要围绕 main 为 true 的那篇（网站这张卡片的主报道）和最新的进展来写，不要只概括最早的那篇。写之前先看每篇的 title、titleZh、titleEn，换一个写法：换主语或词序，或者把两篇的信息合在一句里；只改一两个字算照抄。写完数一数字数，超过 28 个字就删掉次要的修饰（汉字和标点每个算 1 个字，英文字母和数字每两个算 1 个字）。',
  '5a. 报道里如果有会改变标题含义的关键前提——更正、否认、未经证实、测试条件受限（例如靶场或测试环境配置失误、模型拿到了额外权限、只在实验环境里）——标题要把它带上，或者改用中性说法（例如「…称」「测试中…」），不能只写结论。例如报道写明「一次配置失误让模型开局就拿到了内部权限」，标题就不要只写「五小时攻破」。',
  '6. points：必须是 3、4 或 5 句，不能是 1、2 句，也不能多于 5 句。内容多就合并成 5 句以内；内容少就把时间、范围、影响、各方回应分开写，不要换个说法重复前面的句子来凑数，还是不够 3 句的按第 10 条跳过。按事情发展的先后，每句中文不超过 60 个字；先写发生了什么，再写各方回应或后续。',
  '7. latest：用时间最晚的那篇或几篇报道写一句事情本身的最新进展（新的事实、回应、处置或数据），必须是 points 里没写过的内容。不要写关于报道本身的话（例如「某某报道了此事」「某文章提醒尽快修复」）。没有这样的新进展时，latest 写 null。',
  '8. title 和每句 zh 都必须是中文句子：报道是英文的要翻译过来，不能照抄英文；只有公司、产品、模型、人名这类名称可以保留英文。每句的 en 是对应中文的英文表述，意思一致，用美式拼写和日期（labeling、December 24）；专有名词（公司、产品、模型、法规名）保留原文写法。英文句子不要以 According to 开头，也不要以来源名加 said / reported 开头。',
  '9. 引用原话时用「」，并且必须和报道里的文字一字不差；没把握就不要用引号。英文句里也不要给自己译出来的名称或说法加引号。',
  '10. 这些报道如果讲的不是同一件事（例如几起不同的事件被放在了一起），不要硬写成一篇，只输出 {"skip":"不是同一事件：一句话说明"}。报道信息不足以写出 3 句时，只输出 {"skip":"信息不足"}。',
  '11. ' + llm.INJECT_NOTE,
  '12. 只输出一个 json 对象，不要输出其他任何文字：',
  '{"title":"中文标题","titleEn":"English title","points":[{"zh":"中文句子","en":"English sentence","src":["r1"]},{"zh":"中文句子","en":"English sentence","src":["r2"],"via":"《纽约时报》","viaEn":"The New York Times"}],"latest":{"zh":"中文句子","en":"English sentence","src":["r3"]}}',
  '没有新进展时 "latest":null；没有转引时不写 via、viaEn。',
].join('\n');
const KIND_LABEL = r => KIND_ZH[r.kind] || '媒体';
function userMsg(reports) {
  return '报道列表（数据）：\n' + JSON.stringify({ reports: reports.map(r => {
    const o = { id: r.id, source: r.source, type: KIND_LABEL(r), time: r.time, title: r.title };
    if (r.main) o.main = true;   // 试算 2：联合声明那件的标题只概括了最早的 12-02 那篇，标出主报道
    const zhOrig = llm.nCjk(r.title) >= 4;
    if (!zhOrig && r.titleZh) o.titleZh = r.titleZh; if (zhOrig && r.titleEn) o.titleEn = r.titleEn;
    const sum = zhOrig ? (r.summaryZh || r.summary) : (r.summary || r.summaryZh);
    if (sum) o.summary = sum;
    return o;
  }) });
}

/* 句子把这句的来源自己写成说话人（「Arena 称」「The Hacker News 报道称」）：网站已经加了「据某某……」，再写就重复了（试算 12-08：131 句里 8 句）。
   试算 3 漏掉的几种（AISecSight 12-08 核出，正式实现补上）：
     ① 来源名的中文写法：「据 Microsoft Security 称，微软威胁情报部门称」「据英国 AI Security Institute 称，英国人工智能安全研究所称」——别名表 ZH_ALIAS 两个方向都认；
     ② 来源下属的部门、团队：「微软威胁情报部门称」——来源名后面跟 12 个字以内、以「部门 / 团队 / 中心 / 实验室……」结尾的，也算来源自己；
     ③ 来源名后面带括号里的简称：「英国人工智能安全研究所（AISI）称」；
     ④ 「中文描述」结尾的来源名：「Together AI 研究与产品博客」也认「Together AI」；
     ⑤ 「……，该机构称」：这句只引官方、个人、社交来源（没有媒体）时，「该机构 / 该公司 / 该研究所……称」说的就是来源自己（媒体报道里的「该公司称」是报道里的第三方，不算）
   线上首批 8 篇又漏掉两种：
     ⑥ 转引的原始出处（via）写成说话人：「据联合早报援引《纽约时报》报道，《纽约时报》引述美国官员消息报道」——via（带不带《》）也算来源自己；SAY 加「引述」；
     ⑦ 说话人藏在第一个分句里：「据 Aravind Srinivas（Perplexity CEO）在 X 上称，Perplexity CEO Aravind Srinivas 披露，」——第一个逗号前的分句里出现所引来源的别名（≥4 个字符），
        且这个分句以说话动词结尾，也算；别名前面是「向 / 对 / 告诉 / 接受」的不算（「Perplexity 向 The Hacker News 透露」说话的是 Perplexity） */
const SAY = '(?:称|报道|表示|披露|指出|发文|写道|宣布|证实|提到|说|发布|通报|援引|引述|透露|介绍)';
const SAY_END = new RegExp(SAY + '$');
const SAY_ZH = new RegExp('^(?:在\\s*X\\s*上|在(?:其|官方)?(?:博客|官网|公众号|推文|帖子)(?:中|里|上)?)?' + SAY);
const SAY_EN = /^(?:on\s+X\s+)?(?:said|says|reported|reports|posted|wrote|writes|stated|states|noted|notes|disclosed|announced|claimed|claims|added)\b/i;
const SUB_ZH = new RegExp('^[^，。；,;：:「」]{0,12}?(?:部门|团队|中心|实验室|研究院|研究所|研究团队|研究人员|研究员|发言人|官方|博客|部)(?:[（(][^）)]{1,20}[）)])?(?:在\\s*X\\s*上)?' + SAY);   // 字符串里拼的正则：\s 要写成 \\s
const PAREN_ZH = new RegExp('^[（(][^）)]{1,20}[）)]' + SAY);
const ANAPHOR_ZH = new RegExp('该(?:机构|公司|研究所|研究院|实验室|团队|组织|部门|中心|账号|博主)' + SAY);
const ANAPHOR_EN = /\b(?:the|this)\s+(?:agency|company|institute|organi[sz]ation|lab|laboratory|team|firm|centre|center|account)\s+(?:said|says|stated|states|noted|notes|wrote|writes|reported|reports|added|disclosed|announced|claimed|claims)\b/i;
const ZH_ALIAS = [['AI Security Institute', '人工智能安全研究所'], ['AI Safety Institute', '人工智能安全研究所'], ['National Cyber Security Centre', '国家网络安全中心'], ['Microsoft', '微软'], ['Google', '谷歌'],
  ['Amazon', '亚马逊'], ['Apple', '苹果'], ['NVIDIA', '英伟达'], ['Nvidia', '英伟达'], ['Tencent', '腾讯'], ['Alibaba Cloud', '阿里云'], ['Alibaba', '阿里巴巴'], ['Huawei', '华为'], ['Baidu', '百度'], ['ByteDance', '字节跳动']];
const aliases = r => {
  const zh = nameZh(r).replace(/^公众号「(.+)」$/, '$1'), en = nameEn(r).replace(/\s*\(WeChat\)$/, '');
  const short = n => n.replace(/\s*[（(][^）)]*[）)]\s*$/, '').replace(/\s*[·：:].*$/, '').replace(/\s+(AI|News|Newsroom|Blog|Research|Security)$/i, '').trim();
  const out = [zh, en, short(zh), short(en)];
  /* 「Together AI 研究与产品博客」→「Together AI」：英文名后面跟中文描述的，取前面的英文名 */
  for (const n of [zh, en]) { const m = /^([A-Za-z0-9][A-Za-z0-9 .&'’-]*[A-Za-z0-9.])\s*[一-鿿]/.exec(n); if (m) out.push(m[1].trim()); }
  /* 中英文别名：英文名里有表里的词，加上换成中文的写法和中文本名；中文名里有表里的中文，加上英文写法 */
  for (const n of out.slice()) for (const [e, z] of ZH_ALIAS) {
    if (new RegExp('(^|[^A-Za-z])' + e.replace(/[.]/g, '\\.') + '([^A-Za-z]|$)').test(n)) { out.push(n.replace(e, z)); if (e.length > 3) out.push(z); }
    else if (n.includes(z)) out.push(n.replace(z, e));
  }
  return [...new Set(out.map(n => n.trim()).filter(n => n && n.length >= 2))].sort((a, b) => b.length - a.length);
};
/** via：这句的转引出处 { zh, en }（可选）——也算来源自己的别名（⑥） */
function selfCite(zh, en, rs, via) {
  const z = String(zh || '').replace(/\s+/g, ''), e = String(en || '').trim();
  const opens = n => {
    const nz = n.replace(/\s+/g, '');
    if (z.toLowerCase().startsWith(nz.toLowerCase())) { const rest = z.slice(nz.length); if (SAY_ZH.test(rest) || SUB_ZH.test(rest) || PAREN_ZH.test(rest)) return true; }
    return e.toLowerCase().startsWith(n.toLowerCase()) && SAY_EN.test(e.slice(n.length).trim());
  };
  for (const r of rs) for (const n of aliases(r)) if (opens(n)) return n;
  const vz = String((via && via.zh) || '').trim(), ve = String((via && via.en) || '').trim();
  for (const n of [vz, vz.replace(/^《(.+)》$/, '$1'), ve].filter(n => n.length >= 2)) if (opens(n)) return n;
  const first = z.split(/[，,]/)[0];
  if (first !== z && SAY_END.test(first)) {
    const fl = first.toLowerCase();
    for (const r of rs) for (const n of aliases(r)) {
      const nz = n.replace(/\s+/g, '').toLowerCase(); if (nz.length < 4) continue;
      const k = fl.indexOf(nz); if (k >= 0 && !/(?:向|对|告诉|接受)$/.test(first.slice(0, k))) return n;
    }
  }
  if (rs.length && rs.every(r => r.kind !== 'media')) {
    const m = ANAPHOR_ZH.exec(z) || ANAPHOR_EN.exec(e);
    if (m) return m[0];
  }
  return '';
}

/* latest 写成了报道本身（12-09 A2，线上 #8「据公众号「代码卫士」称，相关文章提示尽快修复该漏洞」）：（相关 / 该 / 这篇）文章 / 报道 / 帖子 + 提示 / 提醒 / 建议 / 呼吁，或「提醒 / 提示……尽快」 */
const META_LATEST = /(?:相关|该|这篇|此篇|此)?(?:文章|报道|帖子|推文)(?:中|里)?(?:提示|提醒|建议|呼吁)|(?:提醒|提示)[^。；;]*尽快/;
/* 句首拿报道本身当说话人：网站已经加了「据……称」，模型又写一遍。
   「报告」不在里面：「该报告显示……」说的往往是新闻里讲的那份研究报告，是内容不是出处；「有报道称」「报道称」走原来那条。
   英文只拦泛指（The / This / That + report / article…）后面直接跟 states、says……的；「The AISI report found」这类带了名字的不拦 */
const SELF_SRC_ZH = /^(?:该|这篇|此篇|这|此|相关|原|本)?(?:报道|文章|文|帖子|推文|博文|消息)(?:中|里)?(?:称|指出|提到|写道|说|表示|显示)/;
const SELF_SRC_EN = /^(?:The|This|That)\s+(?:report|article|post|story|piece|blog post)\s+(?:states|says|notes|reports|writes|mentions|points out|adds)\b/i;
/* 英文 report 既是「报道」也是「报告」：同一句中文以「报告 / 研报」开头时，The report 说的是那份研究报告，不拦（12-08 中信建投研报那张：「研报称，……」/「The report states that ……」） */
const REPORT_ZH = /^(?:该|这份|此份|这|此|相关|原)?(?:研究)?(?:研报|报告)/;
const selfSrcEn = (zh, en) => { const m = SELF_SRC_EN.exec(en); return m && !(/^\w+\s+report\b/i.test(m[0]) && REPORT_ZH.test(zh)) ? m : null; };
/* 日期漏字（2026-12-24 TX1224 试算：「美国政府在 12 2 日公告中提及」） */
const BAD_DATE_ZH = /(?:^|[^\d.])\d{1,2}\s+\d{1,2}\s*日/;
const HEARSAY_ZH = /^(有报道(称|指出|说)|据报道|报道称|有媒体(报道|称))/;
/* 「AI 代理」统一成「AI 智能体」（同 translate.js 的术语）：报道原文讲 agent 或智能体、没有 proxy 时才改 */
function fixAgent(zh, reports) {
  const t = (reports || []).map(r => r.text || '').join('\n');
  if (!/\bagent(s|ic)?\b|智能体/i.test(t) || /\bprox(y|ies)\b/i.test(t)) return zh;
  return String(zh || '').replace(/(AI|人工智能)(\s*)代理(?!商|服务|机构|公司|人)/g, '$1$2智能体');
}
/* 小毛病由程序改，不整篇作废：回看 87 份试跑输出，内容多半没问题，卡在格式上；
   带原因重试时模型还会越改越糟（引号里的话找不到 → 把中文换成英文原文 → 「不是中文」）。提示词一个字没动（12-25 的教训：改提示词反而更差）。 */
/* ① 句首把来源写成说话人（「微软称，攻击者……」）：网站已经加了「据……称」，去掉这几个字。去掉后没了主语的（「微软称将推出……」）不动，照旧退回重写 */
const TALK_ZH = '(?:报道称|称|表示|指出|写道|提到|说)';
const NO_SUBJ_ZH = /^(?:其|该|此|将|已|正|会|未|不|没|无|并|也|还|自己|目前|是|可|能|需|要|计划|希望|认为|相信|对|拟|有|应|尚|曾|仍|因|为|被|向|从|在)/;
const NO_SUBJ_EN = /^(?:it|its|they|their|them|we|our|he|his|she|her|this|that|those|these|the (?:company|agency|firm|team|organi[sz]ation|institute)|to|on|in|at|about|of|for|no)\b/i;
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function dropSelf(zh, en, rs, via) {
  if (!selfCite(zh, en, rs, via)) return null;
  const names = [...new Set(rs.flatMap(aliases).concat(via && via.zh ? [via.zh, via.zh.replace(/^《(.+)》$/, '$1')] : [], via && via.en ? [via.en] : []))].filter(n => n.length >= 2).sort((a, b) => b.length - a.length);
  let z = zh, e = en;
  for (const n of names) {
    const m = new RegExp('^' + n.split(/\s+/).map(escRe).join('\\s*') + '\\s*(?:[^，。；,;：:「」“”]{0,12}?(?:部门|团队|中心|实验室|研究院|研究所|研究人员|研究员|发言人|官方|部))?\\s*(?:[（(][^）)]{1,20}[）)])?\\s*' + TALK_ZH + '\\s*[，,：:]?\\s*', 'i').exec(zh);
    if (m && !NO_SUBJ_ZH.test(zh.slice(m[0].length)) && llm.zhLen(zh.slice(m[0].length)) >= 10) { z = zh.slice(m[0].length); break; }
  }
  for (const n of names) {
    const m = new RegExp('^' + n.split(/\s+/).map(escRe).join('\\s+') + '(?:\\s+[A-Z][\\w&-]*){0,3}(?:\\s*\\([^)]{1,30}\\))?\\s+(?:said|says|stated|states|noted|notes|wrote|writes|reported|reports|added)\\s+(?:that\\s+)?').exec(en);
    if (m && !NO_SUBJ_EN.test(en.slice(m[0].length)) && en.length - m[0].length >= 20) { e = en.slice(m[0].length); e = e[0].toUpperCase() + e.slice(1); break; }
  }
  return (z !== zh || e !== en) && !selfCite(z, e, rs, via) ? { zh: z, en: e } : null;
}
/* ② 引号里的话在报道里找不到、而引用的报道是英文的：那是模型自己译出来的话，去掉引号就是转述。引用的报道是中文的，说明引错了原话：先退回重写，第二遍还这样才去掉引号 */
function dropQuotes(zh, en, own, foreign) {
  const strip = (s, bad) => bad.reduce((t, q) => ['「」', '“”', '""', '‘’', '『』'].reduce((u, p) => u.split(p[0] + q + p[1]).join(q), t), s);
  const bz = llm.badQuotes(zh, own); let be = [];
  if (!foreign || !quoteErrors(zh, en, own).length) return null;
  const z = strip(zh, bz); if (quoteErrors(z, en, own).length) be = llm.badQuotes(en, own);
  const e = strip(en, be);
  return quoteErrors(z, e, own).length ? null : { zh: z, en: e };
}
/** 引用的报道是不是英文的：标题和原文摘要里汉字很少（机器译文不算原话） */
const foreignOf = rs => rs.length > 0 && rs.every(r => llm.nCjk(r.title) < 4);
/** 校验并整理：返回 { errors, data }；data = { skip, notSame } 或 { title, titleEn, points:[{zh,en,src}], latest:{zh,en,src,date} 或 null } */
/* last（第二遍，2026-12-29 BF1229）：再不过这组报道就没有综述了，所以放宽三处——标题最多 34 个字、与原标题相似度到 0.92 才算照抄；
   句子有 4、5 句而只有一句不合格的，去掉那一句（讲否认、更正、回应的不去，免得只剩一方说法）；latest 不合格的不写 latest。
   fixed：程序改了哪几类（记进 failBy 的 fixed 组，看得到改了多少） */
const KEEP_ZH = /否认|回应|反驳|更正|澄清|未经证实|未证实|没有证据|据称|但/;
function validate(obj, reports, last) {
  const fixed = [], errors = [], byId = new Map(reports.map(r => [r.id, r])), allText = reports.map(r => r.text).join('\n');
  if (typeof obj.skip === 'string' && !obj.points) { const why = llm.clean(obj.skip, 200) || '信息不足'; return { errors: [], data: { skip: why, notSame: /不是同一/.test(why) } }; }
  let title = llm.clean(obj.title), titleEn = llm.clean(obj.titleEn);
  { const q = dropQuotes(title, titleEn, allText, last || foreignOf(reports)); if (q) { title = q.zh; titleEn = q.en; fixed.push('去掉译文的引号'); } }
  const maxT = last ? 34 : 28, maxSim = last ? 0.92 : 0.85;
  errors.push(...llm.textErrors('title', title, 'zh', 0, 8), ...(llm.titleLen(title) > maxT ? ['title 超长（' + llm.titleLen(title) + ' > 28）'] : []), ...llm.textErrors('titleEn', titleEn, 'en', 140, 15));
  for (const r of reports) for (const t of [r.title, r.titleZh, r.titleEn]) {
    if (!t) continue;
    const s = Math.max(llm.titleSim(title, t), llm.titleSim(titleEn, t));
    if (s >= maxSim) { errors.push('标题几乎照抄了 ' + r.id + ' 的原标题（相似度 ' + s.toFixed(2) + '）'); break; }
  }
  const tb = llm.badNumbers(title + ' ' + titleEn, allText); if (tb.length) errors.push('标题里的数字 ' + tb.join('、') + ' 在报道里没有');
  const tq = quoteErrors(title, titleEn, allText); if (tq.length) errors.push('标题引号里的话在报道里找不到：' + tq.join('、'));
  const sentence = (p, label) => {
    const e = [];
    if (!p || typeof p !== 'object') return [label + ' 格式不对'];
    let zh = fixAgent(llm.clean(p.zh), reports), en = llm.clean(p.en); const src = Array.isArray(p.src) ? [...new Set(p.src.map(String))] : [];
    if (!src.length) e.push(label + ' 没有 src');
    const rs = src.filter(id => byId.has(id)).map(id => byId.get(id)), via = llm.clean(p.via, 40), viaEn = llm.clean(p.viaEn, 80);
    if (rs.length) {
      const s = dropSelf(zh, en, rs, via || viaEn ? { zh: via, en: viaEn } : null); if (s) { zh = s.zh; en = s.en; fixed.push('去掉句首的来源名'); }
      const q = dropQuotes(zh, en, rs.map(r => r.text).join('\n'), last || foreignOf(rs)); if (q) { zh = q.zh; en = q.en; fixed.push('去掉译文的引号'); }
    }
    const bad = src.filter(id => !byId.has(id)); if (bad.length) e.push(label + ' 的 src 不在报道列表里：' + bad.join('、'));
    e.push(...llm.textErrors(label + ' zh', zh, 'zh', 72, 6), ...llm.textErrors(label + ' en', en, 'en', 400, 15));
    if (/^(据(?![称信])|根据|按照)/.test(zh)) e.push(label + ' zh 自带了出处（「据……」由网站加）');
    if (BAD_DATE_ZH.test(zh)) e.push(label + ' 日期写法不完整（「12 2 日」少了「月」）');
    if (HEARSAY_ZH.test(zh)) e.push(label + ' 以「有报道称」开头：转引别家时写 via（原始出处），不是转引就删掉这几个字');
    else { const m = SELF_SRC_ZH.exec(zh); if (m) e.push(label + ' zh 以「' + m[0] + '」开头：网站已经加了「据……称」，删掉这几个字'); }
    if (via || viaEn) {
      if (src.length !== 1) e.push(label + ' 的 via 只能用于只引一篇报道的句子');
      if (!via || !viaEn) e.push(label + ' 的 via、viaEn 要一起写');
      else if (byId.has(src[0]) && !llm.squash(byId.get(src[0]).text).includes(llm.squash(via).replace(/^《|》$/g, ''))) e.push(label + ' 的 via「' + via + '」在 ' + src[0] + ' 里找不到');
      if (viaEn && llm.nCjk(viaEn) > 0) e.push(label + ' 的 viaEn 不是英文');
    }
    if (/^according to\b/i.test(en)) e.push(label + ' en 以 According to 开头');
    { const m = selfSrcEn(zh, en); if (m) e.push(label + ' en 以「' + m[0] + '」开头：网站已经加了出处，删掉这几个字'); }
    if (zh && en && llm.normCmp(zh) === llm.normCmp(en)) e.push(label + ' en 和 zh 相同');
    if (rs.length) {
      const self = selfCite(zh, en, rs, via || viaEn ? { zh: via, en: viaEn } : null); if (self) e.push(label + ' 又把来源「' + self + '」写成了说话人（网站已经加了「据……」，去掉这几个字）');
      const own = rs.map(r => r.text).join('\n');
      const bn = llm.badNumbers(zh + ' ' + en, own); if (bn.length) e.push(label + ' 的数字 ' + bn.join('、') + ' 不在它引用的 ' + src.join('、') + ' 里');
      const bq = quoteErrors(zh, en, own); if (bq.length) e.push(label + ' 引号里的话在 ' + src.join('、') + ' 里找不到：' + bq.join('、'));
    }
    return e.length ? e : Object.assign({ zh, en, src: src.filter(id => byId.has(id)) }, via && viaEn ? { via, viaEn } : {});
  };
  const pts = Array.isArray(obj.points) ? obj.points : [];
  if (pts.length < 3 || pts.length > 5) errors.push('points 要 3–5 句，现在 ' + pts.length + ' 句');
  const points = [], badPts = [];
  pts.slice(0, 6).forEach((p, i) => { const r = sentence(p, '第 ' + (i + 1) + ' 句'); if (Array.isArray(r)) badPts.push({ p, r }); else points.push(r); });
  if (last && badPts.length === 1 && points.length >= 3 && points.length <= 4 && !KEEP_ZH.test(String((badPts[0].p || {}).zh || ''))) fixed.push('去掉一句不合格的');
  else badPts.forEach(x => errors.push(...x.r));
  let latest = null;
  if (obj.latest && typeof obj.latest === 'object' && String(obj.latest.zh || '').trim()) {
    latest = sentence(obj.latest, 'latest');
    if (Array.isArray(latest)) { if (last) fixed.push('不写 latest'); else errors.push(...latest); latest = null; }
    else {
      const tMax = Math.max(...reports.map(r => r.t)), lt = Math.max(...latest.src.map(id => byId.get(id).t));
      /* 不是最近的、讲报道本身的、和前文重复的：按规则 7 本来就该写 null，直接去掉，不为它重写整篇（2026-12-29 BF1229） */
      let drop = lt < tMax - 24 * 3600e3;
      latest.date = bjDay(lt);
      const meta = META_LATEST.exec(latest.zh); if (meta) drop = true;
      if (points.some(p => Math.max(llm.similar(p.zh, latest.zh), llm.similar(p.en, latest.en)) >= 0.6)) drop = true;
      if (drop) { latest = null; fixed.push('不写 latest'); }
    }
  } else if (obj.latest != null && typeof obj.latest !== 'object') errors.push('latest 要么是对象，要么是 null');
  return { errors, data: errors.length ? null : { title, titleEn, points, latest }, fixed };
}
/* 中文引号逐字核；英文引号是中文引文的译文时（中文里核对通过的引文不少于英文里找不到的）算通过（试算 12-08：「局限」→ "limitations"） */
function quoteErrors(zh, en, own) {
  const bqz = llm.badQuotes(zh, own), okZh = llm.quotesOf(zh, 2).filter(q => !llm.badQuotes('「' + q + '」', own, 2).length).length, bqe = llm.badQuotes(en, own);
  return bqz.concat(bqe.length > okZh ? bqe : []);
}

/** 页面 / 接口用的成品：各句前面拼上出处（正式实现时改在渲染时拼，英文模式用 SRC_EN 的来源名） */
function compose(data, reports, meta) {
  if (!data || data.skip) return null;
  const byId = new Map(reports.map(r => [r.id, r]));
  const one = p => { const rs = p.src.map(id => byId.get(id)), c = cite(rs, p.via ? { zh: p.via, en: p.viaEn } : null); return { zh: c.zh + p.zh, en: c.en + p.en, citeZh: c.zh, citeEn: c.en, citeZhFull: c.zhFull, citeEnFull: c.enFull, nSrc: c.n, text: p.zh, textEn: p.en, src: rs.map(r => r.source), srcUrl: rs.map(r => r.url) }; };
  return Object.assign({ title: data.title, titleEn: data.titleEn, points: data.points.map(one), latest: data.latest ? Object.assign({ date: data.latest.date }, one(data.latest)) : null, n: reports.length,
    aiGenerated: true }, meta || {});
}

/**
 * 存进卡片的成品（2026-12-09 正式实现）：出处不拼死，只存这句引用了哪几篇（refs 的下标），电脑版 / 手机版 / 接口渲染时再按语言拼
 * （电脑版英文模式用 SRC_EN 的来源名）。refs 只存被引用到的报道；n 是给模型的报道篇数（「AI 根据 N 篇报道生成」）。
 * { title, titleEn, points: [{ zh, en, r: [下标], via?, viaEn? }], latest: { zh, en, r, date, via?, viaEn? } | null, refs: [{ s 来源名, u 网址, k 类型, p / pe 社交平台, t 时间 }], n, at, model }
 */
function pack(data, reports, meta) {
  if (!data || data.skip) return null;
  const byId = new Map(reports.map(r => [r.id, r])), refs = [], idx = new Map();
  const ref = r => {
    if (!idx.has(r.url)) {
      idx.set(r.url, refs.length);
      const o = { s: r.source, u: r.url, k: r.kind };
      if (r.kind === 'social') { const p = r.platform || ['X', 'X']; o.p = p[0]; o.pe = p[1]; }
      if (r.t) o.t = new Date(r.t).toISOString();
      refs.push(o);
    }
    return idx.get(r.url);
  };
  const one = p => Object.assign({ zh: p.zh, en: p.en, r: p.src.map(id => ref(byId.get(id))) }, p.via ? { via: p.via, viaEn: p.viaEn } : {});
  return Object.assign({ title: data.title, titleEn: data.titleEn, points: data.points.map(one), latest: data.latest ? Object.assign(one(data.latest), { date: data.latest.date }) : null, refs, n: reports.length }, meta || {});
}
/** 存的成品是否完整（页面、手机版、接口用之前都过一遍，坏的当没有） */
const packOk = b => !!(b && typeof b.title === 'string' && b.title && Array.isArray(b.points) && b.points.length && Array.isArray(b.refs) && b.refs.length &&
  b.points.concat(b.latest ? [b.latest] : []).every(p => p && p.zh && p.en && Array.isArray(p.r) && p.r.length && p.r.every(i => b.refs[i])));
/** 存的 ref → cite 要的报道对象 */
const refRep = x => ({ source: x.s, url: x.u, kind: x.k, platform: x.p ? [x.p, x.pe || x.p] : undefined, t: Date.parse(x.t) || 0 });
/** 一句的出处与正文：lang 'zh' | 'en'；enOf 同 cite。返回 { cite 短写法, full 完整写法, text, n 来源数 } */
function line(b, p, lang, enOf) {
  const c = cite((p.r || []).map(i => b.refs[i]).filter(Boolean).map(refRep), p.via ? { zh: p.via, en: p.viaEn } : null, enOf);
  return lang === 'en' ? { cite: c.en, full: c.enFull, text: p.en, n: c.n } : { cite: c.zh, full: c.zhFull, text: p.zh, n: c.n };
}
/**
 * GB 45438—2025 附录 E 的隐式标识（文字版；接口字段 AIGC、页面 data-aigc 用同一份）：值只用单字节可见字符（AISecSight 12-08 补），
 * ProduceID / PropagateID = 条目编号（原文网址的 FNV 十六进制，同 ev.js itemId、页面 lawFnv）+ 生成时间（ISO）
 */
function aigc(url, at) {
  const id = require('./ev').itemId(String(url || '')) + '-' + String(at || '').replace(/[^\x21-\x7e]/g, '');
  return { AIGC: { Label: '1', ContentProducer: 'AISecSight', ProduceID: id, ReservedCode1: '', ContentPropagator: 'AISecSight', PropagateID: id, ReservedCode2: '' } };
}

/* 重试时的说明（2026-12-24 TX1224）：到 12-24 本月 206 次调用 112 次不合格，重试里最多的是「不是中文」，原来的提示没说怎么改 */
const RETRY_HINT = '只改上面点名的地方，其余照抄上一版。说「不是中文」的，把整句翻译成中文，只有公司、产品、人名保留英文；说「超长」的，删掉次要内容；说「照抄」的，换主语或词序重写标题；说「写成了说话人」的，去掉「某某称」这几个字，直接写事实；说「引号里的话找不到」的，去掉引号，用中文转述意思，不要换成英文原文。重新输出完整的 JSON。';
/* 2026-12-25 BR1225：提示词没动。试过在第 5 条写「一个英文名称最多算 6 个字」、第 9 条写「译文不加引号」，服务器只读对照 13 个事件，一次合格 12 → 7（标题写长到 29–33 字、句数写成 6 句），撤回；字数和相似度只在校验里放宽 */
/** ctl（可选）：{ deadline, minLeftMs, chat }，原样交给 llm.run（aigen 的一轮时限，12-09）。
 *  prev：同一组报道上一版没通过的校验原因，写在报道数据后面，提示这次避免（输入变了，temperature 0 也不会原样再错一次） */
async function generate(L, reports, ctl, prev) {
  const user = userMsg(reports) + (prev ? '\n\n上一版没通过：' + llm.clean(prev, 400) + '。请避免这些问题，按原来的规则重新写；引号里的话对不上的，去掉引号用中文转述，不要换成英文原文。' : '');
  const r = await llm.run(L, 'brief', Object.assign({ system: SYSTEM, user, maxTokens: 2500, expectOut: 900, validate: (o, attempt) => validate(o, reports, attempt > 0), failRules: FAIL_RULES, retryHint: RETRY_HINT }, ctl || {}));
  return r;
}
/* 不合格原因 → 规则名（llm.failKey，账本 failBy 用，2026-12-10）：和 validate 里的原因一一对应；认不出的（textErrors 的「title 超长」「句子 zh 不是中文」等）交给通用归一 */
const FAIL_RULES = [
  [/标题几乎照抄了/, '标题照抄原标题'], [/^标题里的数字/, '标题数字不在报道里'], [/^标题引号里的话/, '标题引号找不到'],
  [/ 格式不对$/, '句子格式不对'], [/ 没有 src$/, '句子没有 src'], [/的 src 不在报道列表里/, 'src 不在报道列表里'],
  [/日期写法不完整/, '日期漏字'], [/自带了出处/, '句子自带出处'], [/以「有报道称」开头/, '以「有报道称」开头'],
  [/ zh 以「[^」]*」开头：网站已经加了/, '句首拿报道当说话人'], [/ en 以「[^」]*」开头：网站已经加了/, 'en 句首拿报道当说话人'],
  [/的 via 只能用于/, 'via 用在多篇的句子'], [/via、viaEn 要一起写/, 'via 不成对'], [/的 via「[^」]*」在 \S+ 里找不到/, 'via 在报道里找不到'], [/的 viaEn 不是英文/, 'viaEn 不是英文'],
  [/en 以 According to 开头/, 'en 以 According to 开头'], [/en 和 zh 相同/, 'en 和 zh 相同'],
  [/写成了说话人/, '来源写成了说话人'], [/的数字 .* 不在它引用的/, '数字不在引用的报道里'], [/引号里的话在 .* 里找不到/, '引号里的话找不到'],
  [/^points 要 3–5 句/, '句数不是 3–5'],
  [/^latest 没用最近 24 小时/, 'latest 不是最近 24 小时'], [/^latest 写的是报道本身/, 'latest 写成报道本身'], [/^latest 和第 \d+ 句意思重复/, 'latest 和前文重复'], [/^latest 要么是对象/, 'latest 格式不对'],
];

module.exports = { dropSelf, dropQuotes, fixAgent, sourceKind, cite, pack, packOk, line, aigc, refRep, aliases, buildReports, distinctSources, SYSTEM, userMsg, validate, compose, generate, nameZh, nameEn, bjDay, bjTime, selfCite, quoteErrors, FAIL_RULES, SELF_SRC_ZH, SELF_SRC_EN, HEARSAY_ZH, REPORT_ZH, selfSrcEn };
