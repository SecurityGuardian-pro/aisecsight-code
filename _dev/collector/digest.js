/**
 * 每周要点：每周一 06:00（本机时区，2026-11-15 起；此前 08:30）为上一自然周（周一 00:00 ～ 下周一 00:00）生成一期，写入 data/digest/。
 *   - 本周重要动态：AI 治理动态、模型安全两个视图里落在本周的条目，按评分取前 DIGEST_TOP 条；
 *     治理动态视图对官方来源（网信办等）全部收录、官方信源分数又高，宣传与活动稿（AI 微电影、嘉年华、智慧城市博览会）曾占满前几条，
 *     所以周报的治理条目只取标题与 AI 相关（daily.AI_TITLE）、且涉及治理 / 监管 / 立法 / 诉讼 / 安全 / 风险等（GOV_RE）的，关联了法规的直接算（weeklyNews）；
 *   - 法规动态：data/law-news.json 中本周有新报道的法规，按报道数排序；
 *   - 待复核：data/law-review.json 中本周出现的状态变化线索；
 *   - 榜单变化：三个榜单前 BOARD_TOP 名与上一期快照（state/digest-boards.json）比较，列出新进、退出与名次升降。
 * 只读已发布的数据文件，不调用任何外部服务；同一周重复生成会覆盖该期（快照对比仍以上一期为准）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');

const DIR = path.join(store.DATA_DIR, 'digest');
const INDEX = path.join(DIR, 'index.json');
const SNAP = path.join(store.STATE_DIR, 'digest-boards.json');
const DIGEST_TOP = 8;
const BOARD_TOP = 10;
const KEEP = 104;   // 索引保留两年

/* 周报治理条目要涉及的内容：政策、监管、立法、标准、执法与诉讼、安全与风险、伦理与治理 */
const GOV_RE = /治理|监管|立法|法规|法案|法律|条例|办法|规定|规范|标准|合规|备案|执法|处罚|罚款|罚单|诉讼|起诉|判决|法院|调查|禁令|禁止|限制|安全|风险|伦理|隐私|版权|政策|行政令|指南|框架|白皮书|意见|通知|征求|审查|审计|监督|评估|认证|问责|透明|标识|未成年|deepfake|深度伪造|regulat|legislat|\blaws?\b|\bacts?\b|\bbills?\b|polic|governance|lawsuit|\bsue[sd]?\b|court|compliance|safety|risk|standard|\bban|privacy|copyright|executive order|guidance|framework|enforce|fine[sd]?\b|probe|audit|oversight|investigat|ethic|accountab|transparen/i;
/* 宣传与活动稿：即使标题带「人工智能」也不收（第二道保险；会议、圆桌这类可能是真正的治理新闻，不在此列） */
const PROMO_RE = /微电影|嘉年华|抢先看|博览会|宣传片|短视频|作品征集|大赛/;
const weeklyNews = it => {
  const t = (it.titleZh || '') + ' ' + (it.title || '');
  return (require('./daily').AI_TITLE.test(t) || /前沿(模型|模式|人工智能)|frontier (ai|model)/i.test(t)) && !PROMO_RE.test(t) && ((it.related || []).length > 0 || GOV_RE.test(t));
};
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
/** 上一自然周：[上周一 00:00, 本周一 00:00) */
function lastWeek(now) {
  const end = new Date(now); end.setHours(0, 0, 0, 0);
  while (end.getDay() !== 1) end.setDate(end.getDate() - 1);
  const start = new Date(end); start.setDate(start.getDate() - 7);
  return { start, end };
}
const inWeek = (date, w) => { const t = new Date(date).getTime(); return t >= w.start.getTime() && t < w.end.getTime(); };
const POINT_WEEKLY = 80;   // 周报的一句话看点比首页（48 字）长：一行放得下，编辑推荐语多半能整句保留
/* Hacker News 热帖：链接本来就是原文；来源写原文网站（「Google Blog，经 Hacker News」），看点用原文摘要 */
const HN_RE = /^Hacker News/i;
const brief = it => {
  const daily = require('./daily'), th = require('./thumbs');
  const hn = HN_RE.test(it.source || '');
  const o = { date: it.date, title: it.title, source: hn ? th.siteName(it.url, it.siteName) + '，经 Hacker News' : it.source || '', url: it.url };
  /* type、sev：三件事选「事件或漏洞」用（relead 重选旧期时也靠它） */
  ['titleZh', 'summaryZh', 'score', 'tier', 'related', 'type', 'sev'].forEach(k => { if (it[k] != null && it[k] !== '' && !(Array.isArray(it[k]) && !it[k].length)) o[k] = it[k]; });
  if (!o.summaryZh && it.summary) o.summary = String(it.summary).slice(0, 200);
  if (it.also && it.also.length) o.alsoCount = it.also.length;
  /* 一句话看点（标题下显示），与首页「今日看点」同一规则；只用中文（外文摘要由 polishLead 送翻译，译不出就不显示） */
  const point = daily.pointOf(it, POINT_WEEKLY, { summaryFirst: true });
  if (point) o.point = point;
  o.site = th.siteName(it.url, it.siteName);   // 原文网站名：缩略图的「图：…」与没有图时的类别卡片用
  return o;
};

/* ---- 本周几件事的选题----
   此前是「安全第一、治理第一、两边第二名里分高的」，三件里常没有真正的事件（两件研究、一件评论）。
   事件或漏洞：模型安全里归类为「漏洞与事件」或标题带漏洞、泄露、入侵、攻击、投毒、后门、CVE 等的；
   预测、评论、产业分析（「将面临」「敲响警钟」「经验教训」「市场空间」）不算事件。高危（sev h）优先，再按排序分。 */
/* 规则版本（lead 按哪版规则选的）：1 = 2026-11-13 以前；2 = 事件或漏洞 + 安全 + 治理 各一件（三件事）；
   构成：
       保底 事件或漏洞 1 + 安全动态 1 + 治理动态 1，另 2 件不限类别、从剩下的条目里按排序分取最高的；哪一类本周没有也由这 2 个名额按分数补，不凑数。
   已发布的期不按规则 3 重选（第 1–6 期保持三件事），见 relead */
/* 4 = 规则 3 + 大事记必选：本周的大事记事件先进几件事，其余照规则 3 */
/* 5 = 规则 4 + 研究类最多 1 件、论文排最后、评论与汇总后排或不进、真实事件与治理进展加分、多家报道加权、要和 AI 有关（2026-12-22 WL1222，见 weekly-pick.js）；
   已发布的期不自动按规则 5 重选 */
const LEAD_RULE = 5;
const LEAD_N = 5;   // 每期几件
const LEAD_MIX = { 3: { incident: 1, safety: 1, gov: 1 }, 5: { incident: 1, safety: 1, gov: 1 } };   // 保底各几件；5 件时其余按分数不限类别（见 pickLead）
/** 标题按这一期 lead 的实际条数：3 → 本周三件事，5 → 本周五件事（页面、RSS、/weekly/<日期> 共用同一写法） */
const leadTitle = n => '本周' + (['', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'][n] || n) + '件事';
/* 2026-11-16（第 7 期）：「Cursor 披露安全事件调查结果，恶意 Claude Code 扩展波及最多 5000 用户」没认出来——没有「安全事件」，「恶意」和「扩展」之间隔了别的字；
   加「安全事件 / 数据事件 / 安全事故」，「恶意」后 16 字内出现软件、包、代码、插件、扩展、模型也算 */
const INC_RE = /(漏洞|CVE-\d|0-?day|零日|泄露|外泄|入侵|被黑|黑客|攻击|勒索|窃取|盗走|被盗|盗取|后门|投毒|劫持|蠕虫|木马|(安全|数据)事件|安全事故|恶意[^，。,]{0,16}(软件|包|代码|插件|扩展|模型)|供应链|越权|vulnerab|exploit|breach|leak|hack|compromis|ransomware|backdoor|stole|malware|poison|hijack|\bRCE\b|remote code)/i;
/* 研究文章里的「攻击的内部模式 / 机制 / 原理」也不算（「大模型越狱攻击的内部模式」） */
const NOT_INC_RE = /(深度解析|详解|剖析|复现|漏洞分析|技术分析|原理分析|的(内部)?(模式|机制|原理)|预测|预计|将在|将面临|将成|警告称|敲响警钟|观点|访谈|解读|经验|教训|如何|为何|为什么|趋势|报告显示|调查显示|产业空间|市场空间|融资|lessons|how to|\bwhy\b|trends?\b|predict|forecast|survey)/i;
const VULN_RE = /(漏洞|补丁|CVE-\d|0-?day|零日|vulnerab|exploit|\bRCE\b|remote code|\bpatch)/i;
const titleOf = it => (it.titleZh || '') + ' ' + (it.title || '');
const typeOf = it => it.type || require('./publish')._safety.safetyType(titleOf(it), it.summaryZh || it.summary || '');
/*
   改为标题本身要讲到漏洞、攻击、泄露等（INC_RE）才算事件；线上近 30 天分类为「漏洞与事件」而标题不带这些词的 3 条都是评论或研究框架 */
const isIncident = it => INC_RE.test(titleOf(it)) && !NOT_INC_RE.test(titleOf(it));

/* ---- 规则 5----
   选法与分类在 weekly-pick.js（研究类最多 1 件、论文排最后、评论与汇总后排或不进、真实事件与治理进展加分、多家报道每家 +5 封顶 +20、要和 AI 有关）；
   分类先看模型（weekly-ai.classify，每周一次，存进这一期的 leadCls），没有就用关键词规则。已发布的期不自动按规则 5 重选（见 healDigest、digest-relead） */
const WP = () => require('./weekly-pick');
const CLS_SAFETY = 20, CLS_NEWS = 10;   // 送模型分类、存进 leadCls 的候选：安全前 20、治理前 10（按关键词规则的排序分）
const nAlsoOf = it => (it.also && it.also.length) || it.alsoCount || 0;
/** 给候选挂上分类：cls = leadCls.items（[{ u, c, ai }]，c 是模型给的类别，没有模型时为空）；返回副本，不改原条目 */
function withCls(arr, cls) {
  const m = new Map((cls || []).filter(x => x && x.u && x.c).map(x => [x.u, x]));
  return (arr || []).map(it => { const x = m.get(it.url); return x ? Object.assign({}, it, { _cls: x.c, _ai: x.ai !== false }) : it; });
}
/** 送分类的候选（安全前 CLS_SAFETY、治理前 CLS_NEWS，按关键词规则的排序分；个人刑事案件不送） */
function clsCandidates(news, safety) {
  const wp = WP(), rk = wp.rank5(nAlsoOf), pc = require('./publish')._topic.personalCaseOf;
  const top = (arr, k, g) => arr.filter(it => !pc(it)).slice().sort((a, b) => rk(b, g) - rk(a, g)).slice(0, k);
  return top(safety, CLS_SAFETY, false).map(it => ['safety', it]).concat(top(news, CLS_NEWS, true).map(it => ['gov', it]));
}
/** 这一期的分类存档：{ by: 'model' | 'keyword', model?, at, why?（没用模型的原因）, items: [{ u, t, col, c?, ai?, kw }] }；kw 是关键词规则的分类（对照用）。
    这份文件是公开的（data/digest/<id>.json），模型写的逐条理由不存（2026-12-23） */
function clsRecord(cands, res) {
  const wp = WP(), m = new Map(((res && res.items) || []).map(x => [x.u, x]));
  const items = cands.map(([col, it]) => { const x = m.get(it.url), o = { u: it.url, t: String(it.titleZh || it.title || '').slice(0, 80), col, kw: wp.classOf(it, col) };
    if (x && x.c) { o.c = x.c; o.ai = x.ai !== false; } return o; });
  return Object.assign({ by: res && res.ok ? 'model' : 'keyword', at: new Date().toISOString() }, res && res.model ? { model: res.model } : {}, res && !res.ok && res.why ? { why: res.why } : {}, { items });
}

/* ---- 大事记必选----
   起因：第 11-23 期漏了大事记「瑞士首次确认 AI 智能体参与的网络攻击」——事件保底只有一个名额（被同周的 MONAI Label 零日占了），
   它 72 分、没有别家报道加分，按分数补的两个名额也轮不到。
   本周的大事记事件 = 页面 INCIDENTS 里发生日期 d 在本周的；或本周新收录（added 在本周）、且本周有相关报道的
   发生在上一周、这一周才公开的（谷歌 Gemini 4 代码被盗：12-24 发生、12-29 公开），条目写公开日期 pub，按 pub 归期，不去改已发布的那一期（2026-12-31 GG1231）。
   （MONAI Label 零日：9 月发生、11-24 亚马逊披露、11-28 收录；很早以前的事件本周补录、本周又没有报道的不算本周的事）。
   这些事件不按分数排，先放进几件事，算「事件或漏洞」名额；用本周条目里同一件事的报道（网址与大事记来源相同，或标题判为同一件事），
   报道照旧配图、取看点；发生在本周却没有报道进库的，用大事记自己的标题、摘要与第一条来源。几件事的条目上记 ic（大事记 id）。 */
const normUrl = u => String(u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
const urlsOf = it => [it.url, it.origUrl, it.link].concat((it.also || []).map(a => a && a.url), (it.others || []).map(o => o && o[1])).filter(Boolean).map(normUrl);   // others：已选进几件事的条目存的其他报道
/** 落在 [from, to)（YYYY-MM-DD）这一周的大事记：发生在本周的（own）与本周新收录的（added）；新发生的在前 */
function weekIncidents(from, to) {
  const inW = x => !!x && x >= from && x < to;
  let S; try { S = siteData(); } catch (e) { return []; }
  return S.incidents.map((v, i) => ({ id: S.icIds[i], t: v.t, s: v.s, d: v.d, src: v.src || [], own: inW(v.pub || v.d), added: inW(v.added) }))
    .filter(x => x.t && (x.own || x.added)).sort((a, b) => String(b.d).localeCompare(String(a.d)));
}
/** 本周条目（pool，按排序分从高到低）里讲这起大事记的那条：先比网址（条目及其「另有报道」与大事记来源），再比是不是同一件事（不限时间窗：大事记日期是发生日，报道可能晚很多天） */
function icMatch(ic, pool) {
  const src = new Set(ic.src.map(s => normUrl(s.u)).filter(Boolean));
  const hit = pool.find(it => urlsOf(it).some(u => src.has(u)));
  if (hit) return hit;
  const ev = require('./events'), q = { title: ic.t, titleZh: ic.t, date: ic.d };
  return pool.find(it => ev.sameEvent(q, it, 0)) || null;
}
/** 必选进几件事的条目（带 _ic；用大事记自己内容拼的带 _raw）。pool = 本周条目，按排序分从高到低 */
function mustLead(from, to, pool) {
  const out = [];
  weekIncidents(from, to).forEach(ic => {
    const hit = icMatch(ic, pool);
    if (hit) { if (!out.some(o => o.url === hit.url)) out.push(Object.assign({}, hit, { _ic: ic.id })); return; }
    if (!ic.own) return;   // 补录的旧事件，本周没有报道：不算本周的事
    const s0 = ic.src.find(s => /^https?:\/\//.test(s.u || '')) || {};
    out.push({ date: ic.d + 'T12:00:00+08:00', title: ic.t, titleZh: ic.t, summaryZh: ic.s, source: s0.t || '', url: s0.u || '', type: '漏洞与事件', sev: 'h', _ic: ic.id, _raw: true });
  });
  return out;
}
const nextDay = ymdStr => { const t = new Date(ymdStr + 'T12:00:00'); t.setDate(t.getDate() + 1); return ymd(t); };
/** 这一期（d.from ～ d.to）有没有该进几件事、却不在里面的大事记事件（启动自检用：healDigest 据此重选本期） */
function missingIc(d) {
  if (!d || !d.from || !d.to || (d.leadRule || 1) < 3) return [];   // 第 1–6 期（三件事）保持原样
  const have = new Set((d.lead || []).map(e => e.ic).filter(Boolean));
  /* 已在几件事里、只是没记 ic 的（规则 4 以前选上的）也算：重选时补上 ic，配图与看点保留 */
  return weekIncidents(d.from, nextDay(d.to)).filter(ic => !have.has(ic.id) && (ic.own || icMatch(ic, (d.lead || []).concat(d.safety || [], d.news || []))))
    .map(ic => ic.id);
}
/**
 * @param news    治理条目（已按排序分从高到低）
 * @param safety  安全条目（已按排序分从高到低，且不含治理里已有的）
 * @param n       选几件：5（规则 3、4，默认）；3（规则 2，只给 relead 迁移旧期用）
 * @param must    规则 4：必选的大事记事件条目（mustLead），排在最前、算事件名额；不给就是规则 3
 * @returns [[kind, item], …]，顺序：incident（事件或漏洞）→ safety（安全动态）→ gov（治理）；
 *          先按 LEAD_MIX 保底（事件或漏洞、安全、治理各 1 件）；5 件时其余名额从剩下的安全、治理条目里按排序分取最高的，不限类别
 *          （补进来的安全条目是事件或漏洞的照样标红）；3 件（旧规则）时照旧先用剩下的安全、再用剩下的治理补；
 *          整期可用条目不足 n 件时有几件给几件，不凑数。同一条（同一对象、同一网址或同一件事）只选一次
 */
function pickLead(news, safety, rk, n, must, rule) {
  n = n || LEAD_N;
  if ((rule || 0) >= 5 && n !== 3) return WP().pick5(news, safety, nAlsoOf, n, must);   // 规则 5：rk 不用（排序分见 weekly-pick.rank5）
  const mix = LEAD_MIX[n] || LEAD_MIX[LEAD_N];
  /* 个人刑事案件不进「本周几件事」：安全动态列表里照收，治理动态已由 GOV_OFFTOPIC 挡掉；这里两边都再查一次 */
  const pc = require('./publish')._topic.personalCaseOf, ok = it => !pc(it);   // 人工保留表里的放行（1.29 亿美元 AI 冒充高管案）
  news = news.filter(ok); safety = safety.filter(ok);
  /* 分到「漏洞与事件」、标题却没讲任何漏洞或攻击的（评论、研究框架，2026-11-30：「AI、厄尔尼诺与网络安全」90 分排本周第一）：
     分类错了、分数也跟着虚高，不进几件事（安全动态列表里照收） */
  safety = safety.filter(it => !(it.type === '漏洞与事件' && !INC_RE.test(titleOf(it))));
  const hi = it => (it.sev === 'h' ? 1 : 0);
  const ev = require('./events'), WEEK_MS = 7 * 86400e3;
  const out = [];
  const dup = it => out.some(([, u]) => u === it || (u.url && u.url === it.url) || ev.sameEvent(u, it, WEEK_MS));
  const count = k => out.filter(x => x[0] === k).length;
  /* 本周的大事记事件（规则 4，mustLead 给出）不按分数，先放进来，算「事件或漏洞」名额 */
  (must || []).forEach(it => { if (out.length < n && !out.some(([, u]) => u === it || (u.url && u.url === it.url))) out.push(['incident', it]); });
  const takeFrom = (kind, arr) => { for (const it of arr) { if (count(kind) >= mix[kind] || out.length >= n) break; if (!dup(it)) out.push([kind, it]); } };
  takeFrom('incident', safety.filter(isIncident).sort((a, b) => hi(b) - hi(a) || rk(b) - rk(a)));
  takeFrom('safety', n === 3 ? safety : safety.filter(i => !isIncident(i)).concat(safety.filter(isIncident)));   // 5 件：保底的安全动态优先取不是事件或漏洞的
  takeFrom('gov', news);
  /* 其余名额：5 件按排序分不限类别（同分安全在前）；3 件（规则 2 迁移）照旧安全优先 */
  const rest = safety.map(i => [isIncident(i) && n !== 3 ? 'incident' : 'safety', i]).concat(news.map(i => ['gov', i]));
  if (n !== 3) rest.sort((a, b) => rk(b[1]) - rk(a[1]));
  for (const [kind, it] of rest) {
    if (out.length >= n) break;
    if (!dup(it)) out.push([kind, it]);
  }
  const rank = { incident: 0, safety: 1, gov: 2 };
  return out.sort((a, b) => rank[a[0]] - rank[b[0]]);   // sort 是稳定的：同一类里保持选入的先后（分数高的在前）
}
/* 事件这一件的标签：标题是漏洞类的写「漏洞」，其余写「事件」（页面、RSS 共用） */
/* 几件事的备选链接（2026-11-17）：同一件事其他报道（官方 / 机构在前，最多 4 条）、AIHOT 汇总页、官方原文；
   生成后由 linkcheck.fixWeekly 查链接、原文国内打不开或失效时换成能打开的（写 link） */
const leadAlt = (o, it) => {
  const daily = require('./daily'), others = [];
  (it.also || []).slice().sort((a, b) => Number(/^(gov|org)$/.test(b && b.tier)) - Number(/^(gov|org)$/.test(a && a.tier)))
    .forEach(a => { if (a && /^https?:\/\//.test(a.url || '') && a.url !== it.url && others.length < 4 && !others.some(x => x[1] === a.url)) others.push([daily.srcName(a), a.url]); });
  if (others.length) o.others = others;
  if (it.aihotUrl && it.aihotUrl !== it.url) o.aihotUrl = it.aihotUrl;
  const off = daily.officialOf(it); if (off && off.url !== it.url) o.off = off;
  if (it.fix && it.fix.zh) o.fix = it.fix;   // 漏洞「怎么办」（2026-12-23 WL1223 B1）：几件事照抄安全动态卡片上的，第 13 期起（已发布的期不重写）
  return o;
};
/* 规则 5：标签按 weekly-pick.labelOf（看模型分类，没有就看关键词）；研究类（论文、机构测试）kind 仍是 safety，标 label「研究」
   （页面、手机版、RSS 显示「研究 / Research」，不显示严重度）。src：挂着分类（_cls）的候选条目，o 是整理后的条目（brief 不带 _cls）。
   o 里原有的 label（重选时从旧条目复制来的）按这次的判断重写 */
const leadEntry = (kind, o, rule, src) => {
  const e = Object.assign({ kind }, o);
  delete e.label; delete e._cls; delete e._ai;
  const label = (rule || 0) >= 5 ? WP().labelOf(kind, src || o) : kind === 'incident' ? (VULN_RE.test(titleOf(o)) ? '漏洞' : '事件') : '';
  if (label) e.label = label;
  return Object.assign({ kind }, e.label ? { label: e.label } : {}, e);
};
/**
 * 2026-11-13 的迁移：规则 1 选的期按规则 2（事件或漏洞 + 安全 + 治理，三件）重选（只换 lead，不动各栏与榜单）；候选取这一期里存的安全、治理两栏；
 * 原来就在三件事里的条目保留已取好的配图与看点。返回是否改动。
 * 规则 3（五件事，2026-11-15）不重选已发布的期：第 1–6 期保持三件事，只有新生成的期按五件事选
 */
function relead(d) {
  if (!d || (d.leadRule || 1) >= 2) return false;
  reselect(d, 3, 2);
  return true;
}
/**
 * 按这一期里存的安全、治理两栏重选 lead（n 件，写 leadRule = rule），各栏与榜单不动；原来就在里面的条目保留已取好的配图与看点。
 * relead 用（规则 1 → 2）；
 * 不用 digest-rebuild（那个按当时的视图重新生成整期，过了展示窗口的条目会被换掉）。返回 { before, after }（网址列表）
 */
function reselect(d, n, rule) {
  n = n || LEAD_N;
  rule = rule || LEAD_RULE;
  const rk = it => (it.score || 0) + Math.min(12, 4 * (it.alsoCount || 0));
  /* 规则 5：候选挂上这一期存的分类（leadCls，模型给的；没有就用关键词） */
  const cls = rule >= 5 && d.leadCls && d.leadCls.items;
  const byScore = arr => (arr || []).slice().sort((a, b) => rk(b) - rk(a));
  const before = (d.lead || []).map(e => e.url);
  const old = new Map((d.lead || []).map(e => [e.url, e]));
  const keep = ['img', 'imgNo', 'point', 'site', 'source', 'others', 'aihotUrl', 'off', 'link', 'en', 'ai'];   // ai：AI 摘要（WL1222，同一网址的摘要照用）
  /* 规则 4（五件事才用）：本周的大事记事件。找报道先看这一期存的两栏与原来的几件事，再看现在的视图（本周的条目；过了展示窗口的就没有了），都没有用大事记自己的内容 */
  let must = [];
  if (n === LEAD_N && rule >= 4 && d.from && d.to) {
    const to = nextDay(d.to), rd = f => store.readJSON(path.join(store.DATA_DIR, f), null) || {};
    const inW = it => { const x = String(it.date || '').slice(0, 10); return x >= d.from && x < to; };
    const view = (rd('model-safety-data.json').items || []).concat(rd('ai-news-data.json').items || []).filter(inW)
      .map(it => Object.assign({}, it, { _raw: true })).sort((a, b) => rk(b) - rk(a));
    must = mustLead(d.from, to, byScore([].concat(d.safety || [], d.news || [], (d.lead || []).filter(e => e.ic || isIncident(e)))).concat(view));
  }
  d.lead = pickLead(withCls(byScore(d.news), cls), withCls(byScore(d.safety), cls), rk, n, rule >= 5 ? withCls(must, cls) : must, rule).map(([kind, it]) => {
    const e = it._raw ? leadEntry(kind, leadAlt(brief(it), it), rule, it) : leadEntry(kind, Object.assign({}, it), rule, it), o = old.get(it.url);
    if (o) keep.forEach(k => { if (o[k] !== undefined) e[k] = o[k]; });
    delete e._ic; delete e._raw;
    if (it._ic) e.ic = it._ic; else delete e.ic;
    return e;
  });
  d.leadRule = rule;
  return { before, after: d.lead.map(e => e.url) };
}

/** 各榜单的前 BOARD_TOP 名（top）与全部上榜名字（all：周报据此区分「新上榜」与原来就在榜上、这次「升入前 10」的） */
function boardTops() {
  const rd = f => store.readJSON(path.join(store.DATA_DIR, f), null);
  /* 模型榜的条目带厂商（vendor），首页今日看点前三名轮播按它放模型 logo（2026-11-30）；比较名次仍只看 name */
  const mk = (key, name, tab, entries, nm, algo) => ({ algo: algo || '', key, name, tab, top: (entries || []).slice(0, BOARD_TOP).map(e => Object.assign({ name: nm(e), rank: e.rank }, e.vendor ? { vendor: e.vendor } : {})), all: (entries || []).map(nm) });
  const out = [];
  const mb = rd('model-board.json'), cb = rd('capability-board.json'), ag = rd('agent-board.json');
  if (mb && mb.boards && mb.boards.overall) out.push(mk('board', '模型安全榜', 'board', mb.boards.overall.entries, e => e.name, mb.boards.overall.algo));
  if (cb && cb.boards && cb.boards.defense) out.push(mk('cap-defense', '模型防御能力榜', 'capboard', cb.boards.defense.entries, e => e.name, cb.boards.defense.algo));
  if (cb && cb.boards && cb.boards.offense) out.push(mk('cap-offense', '模型攻击能力榜', 'offboard', cb.boards.offense.entries, e => e.name, cb.boards.offense.algo));
  if (ag && ag.boards && ag.sources && ag.sources[0] && ag.boards[ag.sources[0].id]) out.push(mk('agent', '智能体攻击能力榜', 'agentboard', ag.boards[ag.sources[0].id].entries, e => e.agent + (e.org && e.org !== e.agent ? '（' + e.org + '）' : '')));
  return out;
}
/* 每周要点的榜单：推荐榜（2026-12-28 上线）排第一，后面四个同今日看点。今日看点、首页另有推荐榜那一行，所以不加进 boardTops（2026-12-29） */
function weekTops() {
  const cb = store.readJSON(path.join(store.DATA_DIR, 'capability-board.json'), null), r = cb && cb.boards && cb.boards.recommend, es = (r && r.entries) || [];
  return (es.length ? [{ algo: r.algo || '', key: 'rec', name: '模型安全推荐榜', tab: 'recboard', top: es.slice(0, BOARD_TOP).map(e => Object.assign({ name: e.name, rank: e.rank }, e.vendor ? { vendor: e.vendor } : {})), all: es.map(e => e.name) }] : []).concat(boardTops());
}
/* 快照里记下各榜用的算法；算法不同的两份快照不比较 */
const algoOf = tops => Object.fromEntries(tops.map(b => [b.key, b.algo || '']));
const sameAlgo = (snap, b) => ((snap.algo || {})[b.key] || '') === (b.algo || '');
/** 与上一期快照比较：新进前 N、退出前 N、名次变化 */
function diffBoard(cur, prev) {
  if (!prev) return null;
  const pm = new Map(prev.map(e => [e.name, e.rank])), cm = new Map(cur.map(e => [e.name, e.rank]));
  const changes = [];
  cur.forEach(e => {
    if (!pm.has(e.name)) changes.push({ name: e.name, rank: e.rank, prev: null, kind: 'new' });
    else if (pm.get(e.name) !== e.rank) changes.push({ name: e.name, rank: e.rank, prev: pm.get(e.name), kind: pm.get(e.name) > e.rank ? 'up' : 'down' });
  });
  prev.forEach(e => { if (!cm.has(e.name)) changes.push({ name: e.name, rank: null, prev: e.rank, kind: 'out' }); });
  return changes;
}

/* 本站本周更新用到的页面数据：法规库与大事记（读页面里的 LAWS / INCIDENTS，与接口同一份） */
const PAGE_FILE = path.join(store.ROOT, 'ai-law-explorer.html');
const IC_LAUNCH = '2026-10-27';   // 「AI 安全大事记」上线、首批 29 起的日期；之后新增的在 INCIDENTS 里写 added
function siteData() {
  const L = require('./api').loadLaws(PAGE_FILE), inc = L.incidents || [];
  return { laws: L.laws || [], incidents: inc, icIds: require('./seo').incidentIds(inc) };
}
function siteIds() { const S = siteData(); return { laws: S.laws.map(l => l.id), incidents: S.icIds }; }
/**
 * 本周新收录的法规（added 落在本周；没写 added 的，与上一期快照里的法规 id 比较，多出来的算本周新收录）、
 * 新增的大事记（同理；首批没写 added 的按 IC_LAUNCH）、许愿池里本周标为已完成的愿望
 */
function siteUpdates(w, base) {
  const from = ymd(w.start), to = ymd(w.end), inW = d => !!d && d >= from && d < to;
  const S = siteData(), prevLaw = base && base.lawIds ? new Set(base.lawIds) : null, prevIc = base && base.icIds ? new Set(base.icIds) : null;
  const laws = S.laws.filter(l => (l.added ? inW(l.added) : prevLaw && !prevLaw.has(l.id)))
    .map(l => ({ id: l.id, name: l.name, region: l.region, kind: l.kind, date: l.added || null }));
  const incidents = S.incidents.map((v, i) => ({ id: S.icIds[i], t: v.t, d: v.d, date: v.added || (prevIc ? null : IC_LAUNCH) }))
    .filter(x => (x.date ? inW(x.date) : prevIc && !prevIc.has(x.id))).sort((a, b) => String(b.d).localeCompare(String(a.d)));   // 新发生的在前
  let wishes = [];
  try { wishes = require('./wishes').publicList().filter(x => x.status === 'done' && inW(x.doneDate)).map(x => ({ id: x.id, text: x.text, reply: x.reply, link: x.link, date: x.doneDate })); } catch (e) { /* 没有许愿池数据 */ }
  return laws.length || incidents.length || wishes.length ? { laws, incidents, wishes } : null;
}

/**
 * 整理已生成的一期「本周三件事」（不改选题）：Hacker News 热帖的来源改写原文网站；没有中文看点、摘要是外文的，
 * 经现有翻译流程（translate.js 的机器翻译，译文进同一份缓存）译成中文再摘看点；译不出（没配密钥、额度用尽、失败）就不显示看点，不显示外文。
 * 新一期生成后、每天缩略图任务前都会跑；对旧期也安全（已有中文看点的不动）。
 * @param items  条目库 Map（按链接找原条目：送译的标题与摘要要与条目一致，译文缓存才对得上）
 * @returns 改动的条数
 */
async function polishLead(id, items) {
  const f = path.join(DIR, id + '.json'), d = store.readJSON(f, null);
  if (!d || !Array.isArray(d.lead) || !d.lead.length) return 0;
  const tr = require('./translate'), daily = require('./daily'), th = require('./thumbs');
  const byUrl = new Map([...(items ? items.values() : [])].filter(it => it.url).map(it => [it.url, it]));
  const zh = s => /[一-鿿]/.test(s || '');
  let n = 0;
  d.lead.forEach(e => {
    if (HN_RE.test(e.source || '')) { e.source = th.siteName(e.url) + '，经 Hacker News'; n++; }
    if (!e.site) { e.site = th.siteName(e.url); n++; }
    /* 按现在的规则（80 字、句末 / 词边界截断）重摘看点：编辑推荐语从条目库取，摘要用这一期里存的中文 */
    const it = byUrl.get(e.url), p = daily.pointOf({ title: e.title, titleZh: e.titleZh, summaryZh: e.summaryZh, summary: e.summary, reason: it && it.reason }, POINT_WEEKLY, { summaryFirst: true });
    if (p && zh(p) && p !== e.point) { e.point = p; n++; }
  });
  const want = d.lead.filter(e => !e.point && !zh(e.summaryZh) && byUrl.has(e.url) && byUrl.get(e.url).summary && !zh(byUrl.get(e.url).summary));
  if (want.length) {
    const its = want.map(e => { const it = byUrl.get(e.url); return { id: it.id, title: it.title, summary: it.summary, cat: 'digest' }; });
    let r = null;
    try { r = await tr.translateItems(its); } catch (err) { r = { stopped: String(err && err.message || err) }; }
    const cache = tr.load();
    want.forEach((e, i) => {
      const c = tr.lookup(cache, its[i].id, its[i]);
      if (!c || !c.summary || !zh(c.summary)) return;
      e.summaryZh = tr.fixTerms(tr.fixTitleMarks(c.summary), its[i].summary);
      const p = daily.pointOf({ title: e.title, titleZh: e.titleZh, summaryZh: e.summaryZh }, POINT_WEEKLY, { summaryFirst: true });
      if (p) e.point = p;
      n++;
    });
    if (r && r.stopped) console.log('[' + new Date().toISOString() + '] 每周要点：看点翻译停止：' + r.stopped);
  }
  d.lead.forEach(e => { if (e.point && !zh(e.point)) { delete e.point; n++; } });   // 兜底：外文看点不显示
  if (n) store.writeJSON(f, d);
  return n;
}

/**
 * 英文版：给一期里的每条加 en = { title, point?, tr? }，页面英文模式读它。
 *   - 标题：原文本来是外文的直接用原标题（ai-news-data / law-news 里 title 是原文、titleZh 是中译）；中文原文送 DeepL 译成英文，标 tr: 1（页面写「Translated from Chinese」）；
 *   - 看点：外文来源用条目库里原文摘要的前一两句（不走「英 → 中 → 英」），中文来源把中文看点译成英文；
 *   - 本站本周更新：大事记标题、许愿池的愿望与回复译成英文；法规名用页面 LAWS 里已有的 en，不在这里译。
 * 译文缓存在 state/translations-en.json（translate.toEnglish）；没配密钥或译不出时保留原有的 en，没有就不写，页面回退显示中文。
 * 每天缩略图任务与新一期生成后都会跑（已译过的只查缓存，不花额度）。返回补上或改动的条数
 */
const EN_POINT_MAX = 220;
function enPointOf(summary, title) {
  const t = String(summary || '').replace(/\s+/g, ' ').replace(/^(Summary|Abstract|TL;DR)[:：\s]+/i, '').trim();
  if (!t || /[一-鿿]/.test(t)) return '';
  let out = '';
  for (const s of t.match(/(?:[^.!?]|[.!?]+(?![.!?"”’)]*(?:\s|$)))+[.!?]+["”’)]?(?=\s|$)/g) || []) { if ((out + ' ' + s.trim()).trim().length > EN_POINT_MAX) break; out = (out + ' ' + s.trim()).trim(); }   // 句子自带前导空格，trim 免得两句之间两个空格
  /* 第一句就超长时不截断加「…」：返回空，由 enrichEn 把中文看点（整句）译成英文 */
  if (!out) out = t.length > EN_POINT_MAX ? '' : t;
  if (title && out.toLowerCase().replace(/\W+/g, '') === String(title).toLowerCase().replace(/\W+/g, '')) return '';
  return out.length >= 30 ? out : '';
}
async function enrichEn(id, items) {
  const f = path.join(DIR, id + '.json'), d = store.readJSON(f, null);
  if (!d) return 0;
  const tr = require('./translate');
  const byUrl = new Map([...(items ? items.values() : [])].filter(it => it.url).map(it => [it.url, it]));
  const rows = [].concat(d.lead || [], d.news || [], d.safety || [], ...(d.laws || []).map(x => x.items || []), ...(d.review || []).map(x => x.items || []));
  const U = d.updates || {}, need = [];
  /* 中文网页标题末尾的「_网站名」（「…从乌镇窗口看科技创新_中央网络安全和信息化委员会办公室」）不译 */
  const noSite = s => { const t = String(s || '').replace(/\s*_[^_]{2,40}$/, ''); return t.length >= 8 ? t : String(s || ''); };
  const plan = rows.map(e => {
    const o0 = byUrl.get(e.url), orig = o0 && o0.title && !tr.isZh(o0.title) ? o0.title : '';   // 法规动态里存的是中译标题、条目库里有外文原标题的，用原标题
    const fromZh = (!e.title || tr.isZh(e.title)) && !orig, p = { e, fromZh, title: fromZh ? '' : (orig && tr.isZh(e.title) ? orig : e.title), point: '', zhTitle: noSite(e.title) };
    if (fromZh && e.title) need.push(p.zhTitle);
    if (e.point) {
      const o = byUrl.get(e.url), src = o && o.summary && !tr.isZh(o.summary) ? o.summary : (!fromZh && e.summary && !tr.isZh(e.summary) ? e.summary : '');
      p.point = enPointOf(src, e.title);
      if (!p.point) { p.pointZh = e.point; need.push(e.point); }
    }
    return p;
  });
  (U.incidents || []).forEach(x => x.t && need.push(x.t));
  (U.wishes || []).forEach(x => { if (x.text) need.push(x.text); if (x.reply) need.push(x.reply); });
  let r = { map: new Map() };
  try { r = await tr.toEnglish(need, { cat: 'digest' }); } catch (err) { r = { map: new Map(), stopped: String(err && err.message || err) }; }
  const T = s => (s && r.map.get(String(s).trim())) || '';
  let n = 0;
  const put = (obj, en) => {
    const old = obj.en || {}, nu = Object.assign({}, old);
    if (old.man) en = Object.assign({}, en, { title: '' });   // 人工写的英文标题（weekly-fix）不覆盖（2026-12-28）
    Object.entries(en).forEach(([k, v]) => { if (v) nu[k] = v; });   // 译不出的保留原有的，不清空
    if (en.title) { if (en.tr) nu.tr = 1; else delete nu.tr; }   // 标题这次有着落时，「译自中文」按这次的判断
    if (JSON.stringify(nu) !== JSON.stringify(old) && Object.keys(nu).length) { obj.en = nu; n++; }
  };
  plan.forEach(p => put(p.e, { title: p.title || T(p.zhTitle), point: p.point || T(p.pointZh), tr: p.fromZh ? 1 : 0 }));
  (U.incidents || []).forEach(x => put(x, { t: T(x.t) }));
  (U.wishes || []).forEach(x => put(x, { text: T(x.text), reply: T(x.reply) }));
  if (n) { d.enAt = new Date().toISOString(); store.writeJSON(f, d); }
  if (r.stopped) console.log('[' + new Date().toISOString() + '] 每周要点英文版：翻译停止：' + r.stopped);
  return n;
}
/** 全部往期（data/digest/index.json 里列的）补英文版 */
async function enrichEnAll(items) {
  const ids = ((store.readJSON(INDEX, null) || {}).weeks || []).map(w => w.id);
  let n = 0;
  for (const id of ids) n += await enrichEn(id, items);
  return { issues: ids.length, changed: n };
}

/** 这一周（lastWeek(now)）的候选：治理 newsAll、安全 safetyAll（都按排序分从高到低，同一件事已合并），safety = 去掉治理前 DIGEST_TOP 里同一件事的安全条目 */
function weekPools(now) {
  const w = lastWeek(now);
  const rd = f => store.readJSON(path.join(store.DATA_DIR, f), null) || {};
  /* 按评分排序，多家报道的事件加分（每多一家 +4，最多 +12；周报不按 48 小时衰减） */
  const rk = it => (it.score || 0) + Math.min(12, 4 * ((it.also || []).length));
  const pickTop = items => (items || []).filter(it => inWeek(it.date, w)).sort((a, b) => rk(b) - rk(a) || String(b.date).localeCompare(String(a.date)));
  /* 同一件事只列一条（2026-11-13 A2）：一周里几天后又有媒体跟进的，并进排在前面那条的「另有 N 家报道」（原来同一件事能列 3 次） */
  const ev = require('./events'), WEEK_MS = 7 * 86400e3;
  const byEvent = arr => ev.groupEvents(arr, WEEK_MS).map(x => { const dups = x._dups; delete x._dups;
    if (dups.length) x.also = (x.also || []).concat(dups.map(o => ({ source: o.source, url: o.url, title: o.title, date: o.date }))); return x; });
  /* 候选 = 当前列表 + 这一周上过列表、周一生成时已被挤下去的往期卡片（2026-12-28 WK1228：第 13 期漏了「人工智能法草案提请全国人大常委会审议」，
     12-21、12-24 都上过治理动态，6 家报道，周一早上已不在列表里）。往期只存上过列表的、按现行收录规则清过的卡片；同网址的以当前列表为准 */
  const weekOf = (cur, arch) => { const c = rd(cur).items || [], have = new Set(c.map(i => i.url)); return c.concat((rd(arch).items || []).filter(i => i && i.url && !have.has(i.url))); };
  const newsAll = byEvent(pickTop(weekOf('ai-news-data.json', 'ai-news-archive.json').filter(weeklyNews))), safetyAll = byEvent(pickTop(weekOf('model-safety-data.json', 'model-safety-archive.json')));
  /* 两个视图都有的同一件事（如政策 + 安全）只在治理动态里出现：原来只比网址，现在同一件事也算 */
  const newsTop = newsAll.slice(0, DIGEST_TOP);
  const safety = safetyAll.filter(i => !newsTop.some(n => ev.sameEvent(n, i, WEEK_MS)));
  return { w, rd, rk, newsAll, safetyAll, safety };
}
/** 规则 5 送模型分类的候选（worker 每周任务在 buildDigest 之前调 weekly-ai.classify 用）：[[栏目, 条目], …] */
function leadCandidates(now) { const P = weekPools(now || Date.now()); return clsCandidates(P.newsAll, P.safety); }
/**
 * opts.rule（可选）：按哪版规则选几件事，默认 LEAD_RULE；启动自检重做本期时传这一期原来的规则（healDigest），不借重做把已发布的期换成新规则。
 * opts.cls（可选，规则 5）：模型分类的结果（weekly-ai.classify 的返回：{ ok, model, items: [{ u, c, ai, why }] } 或 { ok: false, why }）；没有就用关键词规则
 */
function buildDigest(now, opts) {
  now = now || Date.now();
  const rule = (opts && opts.rule) || LEAD_RULE;
  const { w, rd, rk, newsAll, safetyAll, safety } = weekPools(now);

  const lnLaws = (rd('law-news.json').laws) || {};
  const laws = Object.entries(lnLaws).map(([id, arr]) => ({ id, items: arr.filter(e => inWeek(e.date, w)) }))
    .filter(x => x.items.length).sort((a, b) => b.items.length - a.items.length)
    .map(x => ({ id: x.id, count: x.items.length, items: x.items.slice(0, 3) }));
  const lrLaws = (rd('law-review.json').laws) || {};
  const review = Object.entries(lrLaws).filter(([id]) => id !== '_unlisted')
    .map(([id, arr]) => ({ id, items: arr.filter(e => !e.lowSite && inWeek(e.date, w)).slice(0, 3) })).filter(x => x.items.length);   // 低质量站点的线索不进公开的每周要点（2026-11-14 B2）

  const snap = store.readJSON(SNAP, null);
  /* 对比基准：上一期（早于本期）的快照；同一周重复生成时沿用当初的基准 */
  const base = snap && snap.week === ymd(w.start) ? snap.base : (snap && snap.boards ? { week: snap.week, algo: snap.algo, boards: snap.boards, all: snap.all, lawIds: snap.lawIds, icIds: snap.icIds } : null);
  const tops = weekTops();
  const boards = tops.map(b => {
    /* 排名算法换过（2026-12-28 总榜改用推荐排名）：和上一期没法比，这一期不列名次变化 */
    const prev = base && base.boards && sameAlgo(base, b) && base.boards[b.key], prevAll = base && base.all && base.all[b.key];
    const changes = diffBoard(b.top, prev);
    /* 新进前 10 的：上一期就在榜上（只是不在前 10）标 enter「升入前 10」，上一期没有的才是 new「新上榜」；旧快照没有全名单时都按 new */
    if (changes && prevAll) changes.forEach(c => { if (c.kind === 'new' && prevAll.includes(c.name)) c.kind = 'enter'; });
    return { key: b.key, name: b.name, tab: b.tab, top3: b.top.slice(0, 3), top: b.top.slice(0, 10), changes };   // top：排行表用（WB1230），更早的几期没有，按前三名加名次变了的排
  });
  const ids = siteIds();
  store.writeJSON(SNAP, { week: ymd(w.start), at: new Date(now).toISOString(), algo: algoOf(tops), boards: Object.fromEntries(tops.map(b => [b.key, b.top])), all: Object.fromEntries(tops.map(b => [b.key, b.all])),
    lawIds: ids.laws, icIds: ids.incidents, base });

  const id = ymd(w.start);
  const toDate = new Date(w.end.getTime() - 86400e3);
  const d = {
    id, from: ymd(w.start), to: ymd(toDate), generated: new Date(now).toISOString(), compareWith: base ? base.week : null,
    stats: { news: newsAll.length, safety: safetyAll.length, laws: laws.length, lawNews: laws.reduce((n, x) => n + x.count, 0), review: review.length },
    news: newsAll.slice(0, DIGEST_TOP).map(brief),
    safety: safety.slice(0, DIGEST_TOP).map(brief),
    laws, review, boards,
  };
  /* 本站本周更新：本周新收录的法规、新增的大事记、许愿池里做完的愿望（给回访的读者看网站这周多了什么） */
  d.updates = siteUpdates(w, base);
  /* 本周五件事（页面顶部导语，2026-11-15 起；此前三件事）：事件或漏洞、安全动态、治理各保底一件，另两件按分数不限类别（见 pickLead）；每件 = 标题 + 一句看点 */
  /* 规则 4：本周的大事记事件必进（mustLead；找报道用本周全部条目，不只前 8 条） */
  const must = mustLead(ymd(w.start), ymd(w.end), newsAll.concat(safetyAll).sort((a, b) => rk(b) - rk(a)));
  /* 规则 5：分类存进这一期（leadCls：模型给的，或关键词规则的），候选挂上分类再选；reselect 重选时用同一份 */
  const lc = rule >= 5 ? (d.leadCls = clsRecord(clsCandidates(newsAll, safety), opts && opts.cls)).items : null;
  const C = arr => (rule >= 5 ? withCls(arr, lc) : arr);
  d.lead = pickLead(C(newsAll), C(safety), rk, LEAD_N, C(must), rule).map(([kind, it]) => { const e = leadAlt(leadEntry(kind, brief(it), rule, it), it); if (it._ic) e.ic = it._ic; return e; });
  d.leadRule = rule;
  fs.mkdirSync(DIR, { recursive: true });
  store.writeJSON(path.join(DIR, id + '.json'), d);
  const idx = (store.readJSON(INDEX, null) || { weeks: [] }).weeks.filter(x => x.id !== id);
  idx.unshift({ id, from: d.from, to: d.to, generated: d.generated, stats: d.stats });
  idx.sort((a, b) => b.id.localeCompare(a.id));
  store.writeJSON(INDEX, { updated: d.generated, weeks: idx.slice(0, KEEP) });
  return d;
}

module.exports = { weekPools, leadCandidates, clsCandidates, clsRecord, withCls, leadEntry, leadAlt, buildDigest, polishLead, enrichEn, enrichEnAll, enPointOf, lastWeek, boardTops, weekTops, diffBoard, algoOf, sameAlgo, weeklyNews, brief, pickLead, relead, reselect, isIncident, weekIncidents, mustLead, missingIc, leadTitle, LEAD_RULE, LEAD_N, DIR, INDEX };
