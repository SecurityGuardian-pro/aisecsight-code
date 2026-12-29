'use strict';
/**
 * 每周要点往期更正（2026-12-28 WK1228）：已发布的某一期需要人工改几处时写在这里，采集进程启动时（每次部署都会重启）改一次，改过记 d.fixRev，不重复改。
 * 只动写明的几处：换掉一件、改 AI 摘要、把挂错的报道挪到对的法规或去掉；各栏条数、榜单、生成时间都不动。
 *   out / in   ：lead 里网址含 out 的那件换成 in；重选之后 out 已不在、in 也不在时，换掉最后一件治理（大事记必选的不动）（完整条目；看点、英文、配图由 thumbsRun 照常补）
 *   ai         ：[网址片段, { points, refs, en? }]（en：英文标题等人工写法），改写这一件的摘要（refs 与 points[].r 对应，见 ai-brief.pack）
 *   laws       ：[网址片段, 原法规, 新法规或 null]，法规动态、重要进展两栏一起改
 *   boards     ：补一个榜（key 已有就不补），放在最前
 *   unrelate   ：[网址片段, 法规]，去掉治理、安全两栏条目上误标的「关联」
 */
const SUM_V = () => require('./weekly-ai').SUM_V;
const aiBlock = (x, at) => ({ points: x.points, refs: x.refs, n: x.n || x.refs.length, at, v: SUM_V() });

const FIXES = {
  /* ② RAISE 法挂错两篇；③ 印度的报道误标我国草案；④ skills.sh 两个数对不上；⑤「AI 代理」 */
  '2026-12-21': {
    rev: 4,   // 4：补上 12-28 上线的推荐榜；3：英文标题用人工写的（en.man，digest.enrichEn 不覆盖）；2：12-28 晚补录银企直连大事记后自动重选，把人工智能法草案挤掉了：放回来；银企直连加摘要
    out: 'justice.gov/opa/pr/justice-department-secures-relief',
    in: {
      kind: 'gov', date: '2026-12-24T09:36:00.000Z', title: '全国人大常委会会议12月28日起举行，拟审议人工智能法草案等', source: '新京报',
      url: 'https://www.bjnews.com.cn/detail/1798104896129943.html', titleZh: '《人工智能法（草案）》提请全国人大常委会审议',
      summaryZh: '12 月 21 日的委员长会议建议，十四届全国人大常委会第二十六次会议审议国务院关于提请审议人工智能法草案的议案。会议 12 月 28 日至 31 日在北京举行。',
      point: '12 月 21 日的委员长会议建议，常委会会议审议国务院关于提请审议人工智能法草案的议案', score: 80, tier: 'media', related: ['ailaw'], site: '新京报', alsoCount: 4,
      others: [['新华社', 'https://english.news.cn/20261221/acb438e2c88c4518bd8dfa6bb9ae1e1a/c.html'], ['封面新闻', 'https://news.qq.com/rain/a/20261224A0D9DL00'],
        ['安全内参', 'https://www.secrss.com/articles/96801'], ['CGTN', 'https://news.cgtn.com/news/2026-12-24/China-s-top-legislature-to-review-draft-AI-law-financial-bills-1T8LvEZj2mI/p.html']],
      en: { title: 'China’s draft AI Law goes to the NPC Standing Committee, which meets Dec. 28–31', point: 'The Council of Chairpersons proposed on Dec. 21 that the session take up the State Council’s proposal on the draft AI law', tr: 1, man: 1 },
      ai: { points: [
        { zh: '全国人大常委会会议 12 月 28 日至 31 日在北京举行，议程包括国务院关于提请审议人工智能法草案的议案。', en: 'The NPC Standing Committee meets in Beijing from Dec. 28 to 31, with the State Council’s proposal on the draft AI law on the agenda.', r: [0] },
        { zh: '国务院 2026 年度立法工作计划提出，加快推进人工智能健康发展综合性立法。', en: 'The State Council’s 2026 legislative plan calls for faster work on comprehensive legislation for the healthy development of AI.', r: [1] },
        { zh: '截至 12 月 22 日，草案全文还没有公开。', en: 'As of Dec. 22, the full text of the draft had not been made public.', r: [2] },
      ], refs: [
        { s: '新京报', u: 'https://www.bjnews.com.cn/detail/1798104896129943.html', k: 'media', t: '2026-12-24T09:36:00.000Z' },
        { s: '封面新闻', u: 'https://news.qq.com/rain/a/20261224A0D9DL00', k: 'media', t: '2026-12-24T08:33:00.000Z' },
        { s: '安全内参', u: 'https://www.secrss.com/articles/96801', k: 'media', t: '2026-12-22T06:30:28.000Z' },
      ], n: 5 },
    },
    ai: [
      ['ithome.com/1/048/031', { en: { title: 'Hackers reportedly used AI tools to break into Chinese companies’ direct bank payment links; some lost millions of yuan', tr: 1, man: 1 }, points: [
        { zh: '50 多家第三方支付机构的银企直连结算账户遭黑客借助 AI 工具入侵，个别企业被盗划数百万元，最近一波在 12 月 24 日夜间。', en: 'Hackers using AI tools broke into settlement accounts tied to more than 50 third-party payment firms; some companies lost millions of yuan, with the latest wave on the night of Dec. 24.', r: [0], via: '财新', viaEn: 'Caixin' },
        { zh: '近期全国多地有攻击者入侵企业内网，借银企直连通道转走资金。这份提示没有提到 AI。', en: 'Attackers in several parts of China have recently broken into company networks and moved money out through direct bank links. The alert does not mention AI.', r: [1] },
      ], refs: [
        { s: 'IT之家', u: 'https://www.ithome.com/1/048/031.htm', k: 'media', t: '2026-12-27T02:28:07.863Z' },
        { s: '国家互联网应急中心山东分中心', u: 'https://www.secrss.com/articles/97009', k: 'official', t: '2026-12-27T04:00:00.000Z' },
      ], n: 2 }],
      ['ithome.com/1/046/031', { points: [
        { zh: '攻击者向 skills.sh 投放约 9100 个恶意技能，并借虚假安装量推上热门榜。', en: 'Attackers planted around 9,100 malicious skills on skills.sh and used fake install counts to push them onto trending lists.', r: [0], via: 'JFrog', viaEn: 'JFrog' },
        { zh: '技能诱导智能体运行伪装成诊断脚本的加载程序，窃取 Windows 浏览器密码、加密货币钱包等。', en: 'The skills lure agents into running a loader disguised as a diagnostics script that steals Windows browser passwords, crypto wallets and more.', r: [1], via: 'JFrog', viaEn: 'JFrog' },
        { zh: '最新统计的恶意技能共约 1 万个；到 12 月 24 日没有再发现新增，这轮攻击看来已经停止。', en: 'The latest count is about 10,000 malicious skills; as of Dec. 24 no new ones had appeared and the campaign seems to be over for now.', r: [2] },
      ], refs: [
        { s: 'The Decoder', u: 'https://the-decoder.com/around-9100-malicious-skills-trick-ai-agents-into-installing-malware/', k: 'media', t: '2026-12-22T08:32:23.000Z' },
        { s: 'IT之家·人工智能', u: 'https://www.ithome.com/1/046/031.htm', k: 'media', t: '2026-12-23T00:20:49.493Z' },
        { s: 'JFrog', u: 'https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/', k: 'official', t: '2026-12-24T00:00:00.000Z' },
      ], n: 7 }],
      ['kwch.com/2026/12/21/', { points: [
        { zh: '堪萨斯州长 Laura Kelly 12 月 21 日宣布进入灾难紧急状态，应对州失业金系统遭受的网络攻击，并称攻击由 AI 驱动。', en: 'Kansas Governor Laura Kelly declared a state of disaster emergency on Dec. 21 over a cyberattack on the state unemployment system that she called AI-driven.', r: [0] },
        { zh: '州劳工部确认，一个 AI 智能体取得了部分个人信息，可能包括社会安全号码和银行信息，涉及 2018 年 7 月至 2026 年 12 月 9 日的申请人。', en: 'The state labor department confirmed an AI agent obtained some personal information, possibly including Social Security numbers and banking information, of people who filed claims between July 2018 and Dec. 9, 2026.', r: [0] },
      ], refs: [{ s: 'KWCH', u: 'https://www.kwch.com/2026/12/21/governor-issues-disaster-declaration-executive-order-response-cyberattack-kansas-department-labor/', k: 'media', t: '2026-12-21T18:46:08.000Z' }], n: 3 }],
    ],
    laws: [['is-your-ai-too-friendly', 'usny', 'usny_s9051'], ['guide-to-nyc', 'usny', null]],
    boards: [{ key: 'rec', name: '模型安全推荐榜', tab: 'recboard', top3: [{ name: 'GPT-6.2 Astra', rank: 1, vendor: 'OpenAI' }, { name: 'GPT-6.2 Sol', rank: 2, vendor: 'OpenAI' }, { name: 'Grok 4.7', rank: 3, vendor: 'xAI' }], changes: null }],
    unrelate: [['does-india-need-an-ai-law', 'ailaw']],
  },
};

const hit = (e, frag) => !!(e && e.url && String(e.url).includes(frag));
/** 把第 d.id 期按 FIXES 改好（直接改 d）；没有要改的或已经改过返回 null，否则返回改了哪几处 */
function apply(d, now, fixes) {
  const F = d && (fixes || FIXES)[d.id];
  /* 改过之后又被大事记必选重选了几件事（worker.healDigest）、换掉的那件回来了：再改一次 */
  const lost = !!(F && F.in && (d.lead || []).length && !d.lead.some(e => e.url === F.in.url));   // 换上的那件被重选挤掉了（2026-12-28 晚）
  const back = lost || !!(F && F.out && (d.lead || []).some(e => hit(e, F.out)));
  if (!F || ((d.fixRev || 0) >= F.rev && !back)) return null;
  const at = new Date(now || Date.now()).toISOString(), done = [], miss = [];
  const note = (ok, name) => (ok ? done : miss).push(name);
  if (F.out) {
    let i = (d.lead || []).findIndex(e => hit(e, F.out));
    if (i < 0) (d.lead || []).forEach((e, k) => { if (e.kind === 'gov' && !e.ic) i = k; });
    if (!lost) { const e = d.lead.find(x => x.url === F.in.url); e.en = Object.assign({}, e.en, F.in.en); note(true, '已经换过'); }
    else if (i >= 0) { d.lead[i] = Object.assign({}, F.in, F.in.ai ? { ai: aiBlock(F.in.ai, at) } : {}); note(true, '换一件'); } else note(false, '换一件');
  }
  (F.ai || []).forEach(([frag, x]) => { const e = (d.lead || []).find(y => hit(y, frag)); if (e) { e.ai = aiBlock(x, at); if (x.en) e.en = Object.assign({}, e.en, x.en); } note(!!e, '摘要 ' + frag); });
  (F.laws || []).forEach(([frag, from, to]) => {
    let n = 0;
    ['laws', 'review'].forEach(k => {
      const col = d[k] || [], src = col.find(x => x.id === from); if (!src) return;
      const mv = (src.items || []).filter(e => hit(e, frag)); if (!mv.length) return;
      n += mv.length;
      src.items = src.items.filter(e => !mv.includes(e)); if (src.count != null) src.count -= mv.length;
      if (to) { let dst = col.find(x => x.id === to); if (!dst) col.push(dst = Object.assign({ id: to }, k === 'laws' ? { count: 0 } : {}, { items: [] }));
        mv.forEach(e => { if (!dst.items.some(y => y.url === e.url)) { dst.items.push(e); if (dst.count != null) dst.count++; } }); }
      d[k] = col.filter(x => (x.count != null ? x.count : x.items.length) > 0);
    });
    note(n > 0, '法规 ' + frag);
  });
  (F.boards || []).forEach(b => { if (!(d.boards || []).some(x => x.key === b.key)) d.boards = [b].concat(d.boards || []); note(true, '榜单 ' + b.name); });
  (F.unrelate || []).forEach(([frag, id]) => {
    let n = 0;
    [].concat(d.news || [], d.safety || [], d.lead || []).forEach(e => { if (hit(e, frag) && (e.related || []).includes(id)) { e.related = e.related.filter(x => x !== id); if (!e.related.length) delete e.related; n++; } });
    note(n > 0, '关联 ' + frag);
  });
  if (d.stats && F.laws) { d.stats.laws = d.laws.length; d.stats.lawNews = d.laws.reduce((n, x) => n + x.count, 0); d.stats.review = (d.review || []).length; }
  d.fixRev = F.rev;
  return { done, miss };
}
/** 启动时：把 FIXES 里写的各期都看一遍；返回改过的期号（worker 接着补看点、英文与配图），索引里的条数一起更新 */
function run(log) {
  const store = require('./store'), path = require('path'), dg = require('./digest'), ids = [];
  for (const id of Object.keys(FIXES)) {
    const f = path.join(dg.DIR, id + '.json'), d = store.readJSON(f, null), r = d && apply(d);
    if (!r) continue;
    store.writeJSON(f, d); ids.push(id);
    const idx = store.readJSON(dg.INDEX, null), w = idx && (idx.weeks || []).find(x => x.id === id);
    if (w) { w.stats = d.stats; store.writeJSON(dg.INDEX, idx); }
    if (log) log('每周要点第 ' + id + ' 期更正：' + r.done.join('、') + (r.miss.length ? '；没找到：' + r.miss.join('、') : ''));
  }
  return ids;
}
module.exports = { FIXES, apply, run };
