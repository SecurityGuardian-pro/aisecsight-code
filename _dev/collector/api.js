/**
 * 给 Agent 与程序的只读接口（由 server.js 在请求时生成，不落盘）：匿名、只读、无需 Key，返回 JSON（UTF-8）。
 *   /llms.txt                 给大模型读的站点说明
 *   /api/v1                   接口索引
 *   /api/v1/agent             给 Agent 的使用说明（Markdown：按问题列出该请求的地址与回答要求）
 *   /api/v1/skill             Agent Skill（开放格式的 SKILL.md：带 name / description 头的使用说明，装进支持 Skill 的 Agent 后遇到相关问题自动调用）
 *   /api/v1/skill.zip         同一份 SKILL.md 打成 aisecsight/SKILL.md 的压缩包（网页版 Agent 在设置里上传用）
 *   /api/v1/laws              法规检索（q 关键词、region 法域、type 类型、limit）
 *   /api/v1/laws/<id>         单部法规：要点、关联法规、处罚条款、近期报道
 *   /api/v1/penalties         各法规处罚条款与最高处罚、汇率
 *   /api/v1/relations         法规关系（与页面「安全法规关系 / 图谱」同一份 RELS）
 *   /api/v1/top10             AI 安全十大法规与标准 Top 10
 *   /api/v1/qa                合规问答（答案由 HTML 转成纯文本）
 *   /api/v1/news              动态（type=governance / safety / agent / vuln / whitepaper；q、law、category、sort、limit）
 *   /api/v1/health            源健康
 *   /api/v1/weekly            每周要点往期列表；/weekly/latest 最新一期；/weekly/<YYYY-MM-DD> 指定一期
 * 法规库取自页面内嵌的 LAWS（页面改了才重新读）；其余取自 data/ 下已发布的文件。
 * 不提供：榜单数据（授权未完成）、动态原文全文（只给标题、摘要和原文链接）。
 */
'use strict';
const enDate = require('./endate');   // 英文日期写法（EN0101）
const fs = require('fs');
const path = require('path');
const store = require('./store');

const VERSION = '1.6.0';   // 1.6.0（2026-12-30）：新增 /api/v1/oversea（出海合规），大事记带攻击手法 techniques、可按 technique 筛；1.5.0（2026-12-30）：每周要点列表与单期加 pdf（中英文 PDF 地址），/weekly/latest.pdf 是最新一期；1.4.0（2026-11-23）：问答、处罚、许愿池条目加 links.page，各处引用的法规加 page，法规详情的近期报道和每周要点条目加 links.page；说明要求回答里每条内容都附本站链接；1.3.1（2026-11-23）：往期条目（archived）也给 links.page，页面从往期归档里找出来显示；说明开头加「说明更新」提示；1.3.0（2026-11-23）：动态与白皮书条目加 links.page（本站对应卡片，打开后高亮该条）；1.2.0（2026-11-12）：动态与白皮书条目加收录时间 added，news 接口加 since（按收录时间筛选）与 sort=added；1.1.0（2026-11-05）：大事记加 id、links、详情正文（detail）、单起事件接口与 q 关键词
const NOTICE = '仅供研究与合规参考，不构成法律意见；具体以官方原文和专业法律意见为准。引用请注明 AISecSight 及原始来源。';
const GROUPS = { intl: '国际', eu: '欧盟', cn: '中国', us: '美国', apac: '亚太', other: '其他国家' };
/* 标准与框架已按发布方归入各法域；旧参数 region=org 仍可用，等同 kind=标准 + 框架与指南 */
const KINDS = ['法律', '法规与规章', '政策与行政令', '标准', '框架与指南', '国际文件'];
/* 动态条目在本站的卡片地址：
   页面打开 /safety?item=<原文网址>（白皮书 /wp?item=）会清筛选、翻到该条、高亮并滚过去。
   治理条目和安全动态某条讲同一件事时（publish.js 在 inSafety 里记了那条的网址），指向那张安全动态卡片；
   已移出当前列表的往期（archived）：页面从近 90 天往期归档里找出来单独显示（同日起也给，原来不给）；白皮书页没有往期归档，往期不给 */
function newsPageLink(base, type, it) {
  if (!it.url || (it.archived && type === 'whitepaper')) return undefined;
  const target = type === 'governance' && typeof it.inSafety === 'string' ? it.inSafety : it.url;
  return { page: base + (type === 'whitepaper' ? '/wp' : '/safety') + '?item=' + encodeURIComponent(target) };
}
/* 按原文网址找这条报道在本站的卡片（2026-11-23，法规详情的近期报道、每周要点用）：安全 / 治理动态的当前列表与近 90 天往期（含「另有报道」的网址）、白皮书。
   网址比对规则与页面 dynUrlKey 相同（去 www、去末尾斜杠，保留查询串）；找不到返回 undefined，由调用处给法规页或每周要点页 */
const urlKey = u => { try { const x = new URL(String(u)); return x.hostname.replace(/^www\./i, '').toLowerCase() + x.pathname.replace(/\/+$/, '') + x.search; } catch (e) { return String(u || '').replace(/\/+$/, ''); } };
function siteNewsIndex(base) {
  /* 先登记各卡片自己的原文网址，再登记「另有报道」的网址（2026-12-02）：一篇报道自己有卡片时指向它自己那张，
     不再被排在前面、把它记作另有报道的别的卡片先占（同页面定位与 daily.hlCards 的顺序） */
  const map = new Map(), put = (u, v) => { const k = u && urlKey(u); if (k && !map.has(k)) map.set(k, v); };
  const files = [['model-safety-data.json', '/safety'], ['ai-news-data.json', '/safety'], ['white-paper-data.json', '/wp'], ['model-safety-archive.json', '/safety'], ['ai-news-archive.json', '/safety']]
    .map(([f, tab]) => [((rd(f) || {}).items) || [], tab]);
  const target = (it, tab) => tab + '?item=' + encodeURIComponent(tab === '/safety' && typeof it.inSafety === 'string' ? it.inSafety : it.url);
  files.forEach(([items, tab]) => items.forEach(it => put(it.url, target(it, tab))));
  files.forEach(([items, tab]) => items.forEach(it => (it.also || []).forEach(a => put(a && a.url, target(it, tab)))));
  return u => { const v = u && map.get(urlKey(u)); return v ? { page: base + v } : undefined; };
}
const STD_KINDS = ['标准', '框架与指南'];
const GUIDE_UPDATED = '2026-12-30';   // 使用说明有 Agent 需要重读的变化时改这里，Agent 接入页顶部的提示同步改
/* 与页面 lawStage() 一致：已生效 / 已签署待生效 / 立法进行中 / 已失效或搁置 */
function lawStage(l) {
  const st = String(l.status || '');
  if (/失效|搁置|撤销|撤回|废止/.test(st)) return 'lapsed';
  if (/征求意见|制定中|讨论稿|列入|审议/.test(st)) return 'pending';
  const m = String(l.eff || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  const t = m ? new Date(+m[1], (+m[2] || 1) - 1, +m[3] || 1).getTime() : 0;
  if (/未生效/.test(st) || t > Date.now()) return 'signed';
  return 'inforce';
}
/* 法规数量的统一写法：只数现行的（与页面统计一致），已失效或搁置的另行注明 */
const activeLawCount = laws => laws.filter(l => lawStage(l) !== 'lapsed').length;
const lawCountText = laws => { const n = activeLawCount(laws), x = laws.length - n; return n + ' 部' + (x ? '（另有 ' + x + ' 部已失效或搁置，保留备查）' : ''); };
/* 「全面复核 X；之后逐条核对到 Y」：llms.txt、Agent 说明里用 */
const reviewedText = L => !L.reviewedAt ? (L.lastReviewedAt || null) : L.lastReviewedAt && L.lastReviewedAt > L.reviewedAt ? L.reviewedAt + '，此后逐部核对至 ' + L.lastReviewedAt : L.reviewedAt;
const NOTICE_EN = 'For research and compliance reference only, not legal advice. Rely on the official text and professional legal advice. When citing, credit AISecSight and the original source.';
const KIND_EN = { '法律':'statute', '法规与规章':'regulations and rules', '政策与行政令':'policy and executive order', '标准':'standard', '框架与指南':'framework and guidance', '国际文件':'international instrument' };
const lawCountTextEn = laws => { const n = activeLawCount(laws), x = laws.length - n; return n + ' laws and standards' + (x ? ' (plus ' + x + ' repealed or shelved, kept for reference)' : ''); };
const reviewedTextEn = L => !L.reviewedAt ? (L.lastReviewedAt || null) : L.lastReviewedAt && L.lastReviewedAt > L.reviewedAt ? L.reviewedAt + ', with later line-by-line reviews through ' + L.lastReviewedAt : L.reviewedAt;
const wantEn = qs => String((qs && qs.get && qs.get('lang')) || '').toLowerCase() === 'en';
const rd = f => store.readJSON(path.join(store.DATA_DIR, f), null);

const REL_TYPES = { der: '上位法→下位法 / 配套', con: '冲突 / 预占', inf: '影响 / 借鉴', co: '共同签署 / 参与', fam: '同源 / 关联' };
const QA_COUNTRY = { intl: '国际', cn: '中国', us: '美国', eu: '欧盟', apac: '亚太', other: '其他' };   // 2026-11-09 起「标准与组织」组的题按标准所属法域归入各地区，不再单列 org
/* 动态类接口：type → [数据文件, 页签, 名称, 子视图类别（与页面 DYN_VIEW.preset 一致）] */
const NEWS_FILES = {
  governance: ['ai-news-data.json', 'news', 'AI 治理动态'],
  safety: ['model-safety-data.json', 'safety', 'AI 安全动态'],
  agent: ['model-safety-data.json', 'agent', '智能体安全', '智能体安全'],
  vuln: ['model-safety-data.json', 'vuln', '漏洞与事件', '漏洞与事件'],
  whitepaper: ['white-paper-data.json', 'wp', 'AI 安全白皮书'],
};

/* 页面内嵌的 LAWS、RELS（法规关系，由页面里的规则从 LAWS 推断）、TOP10 与核对日期（按修改时间缓存）。
   直接执行页面里这几段代码，结果与页面显示一致 */
let LAWS_CACHE = { at: 0, file: '', day: '', laws: [], rels: [], top10: [], sources: {}, detail: {}, reviewedAt: null };
function loadLaws(pageFile) {
  try {
    const st = fs.statSync(pageFile);
    const day = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);   // 北京时间换了一天也重读：状态文字到生效日会变（2026-12-29）
    if (st.mtimeMs !== LAWS_CACHE.at || pageFile !== LAWS_CACHE.file || day !== LAWS_CACHE.day) {
      const s = fs.readFileSync(pageFile, 'utf8');
      const lit = (name, close) => {
        const a = s.indexOf('const ' + name + ' = '), b = s.indexOf(close, a);
        if (a < 0 || b < 0) throw new Error('页面里没有 ' + name);
        return s.slice(a + ('const ' + name + ' = ').length, b + close.length - 1);
      };
      const laws = new Function('return ' + lit('LAWS', '\n];'))();
      /* 状态文字到了生效日改成「已生效」：执行页面里的 LAW_STATUS_AT（原文留在 status0，英文指纹按它算）；旧页面没有时不改 */
      let statusAt = s => s; try { statusAt = new Function('return ' + lit('LAW_STATUS_AT', '\n})();'))(); } catch (e) { /* 旧页面 */ }
      laws.forEach(l => { const s = statusAt(l.status, Date.now()); if (s !== l.status) { l.status0 = l.status; l.status = s; } });
      const rels = new Function('LAWS', 'return ' + lit('RELS', '\n})();'))(laws);
      const top10 = new Function('return ' + lit('TOP10', '\n];'))();
      const sources = new Function('return ' + lit('SOURCES', '\n};'))();   // 每部法规的官方原文链接
      const detail = new Function('return ' + lit('LAW_DETAIL', '\n};'))();   // 关键日期、适用对象、主要义务
      let incidents = []; try { incidents = new Function('return ' + lit('INCIDENTS', '\n];'))(); } catch (e) { /* 旧页面没有大事记 */ }   // AI 安全大事记
      /* 法规检索（2026-11-20）：执行页面里的 LAW_SEARCH，与前端搜索框同一套逻辑；旧页面没有时退回逐词包含 */
      let search = null; try { search = new Function('return ' + lit('LAW_SEARCH', '\n})();'))(); } catch (e) { /* 旧页面 */ }
      const m = /const LAWS_REVIEWED_AT = '(\d{4}-\d{2}-\d{2})'/.exec(s);
      /* 最近一次核对（2026-11-19 内容体检 9）：全面复核日期（LAWS_REVIEWED_AT）之后单部法规又逐条核对过的，取其中最晚的一天；接口顶层 reviewedAt 用它，fullReviewAt 是全面复核日期 */
      const full = m ? m[1] : null, last = laws.reduce((a, l) => (l.reviewed && (!a || l.reviewed > a) ? l.reviewed : a), full);
      LAWS_CACHE = { at: st.mtimeMs, file: pageFile, day, statusAt, laws, rels, top10, sources, detail, incidents, search, reviewedAt: full, lastReviewedAt: last };
    }
  } catch (e) { /* 沿用上次结果 */ }
  return LAWS_CACHE;
}
/* 页面里的 HTML 片段（问答答案、Top 10 理由）转成 Markdown 风格的纯文本，方便 Agent 直接引用 */
function htmlToText(h) {
  return String(h || '')
    .replace(/<h\d[^>]*>/gi, '\n### ').replace(/<\/h\d>/gi, '\n').replace(/<li[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|ul|ol|div)>/gi, '\n')
    .replace(/<\/?(b|strong)>/gi, '**').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const intParam = (v, def, max) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def; };
const strParam = v => String(v || '').trim().slice(0, 100);
const words = q => q.toLowerCase().split(/\s+/).filter(Boolean);
const hasAll = (text, ws) => { const t = text.toLowerCase(); return ws.every(w => t.includes(w)); };
/* 另有报道按时间从新到旧（2026-12-08，同页面）：发布时已排好，往期里还没重排的卡片在这里也排；没有时间的放最后 */
const alsoTs = a => { const t = Date.parse(a && a.date); return Number.isFinite(t) ? t : -Infinity; };
const alsoByTime = arr => (arr || []).map((a, i) => [a, i]).sort((x, y) => (alsoTs(y[0]) - alsoTs(x[0])) || (x[1] - y[1])).map(x => x[0]);
const json = (status, obj) => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(obj, null, 1) });
const err = (status, code, message) => json(status, { error: { code, message } });
const envelope = (extra, data) => Object.assign({ api: 'AISecSight', version: VERSION }, extra, { notice: NOTICE }, data);

/**
 * @param {string} p     请求路径（/llms.txt、/api/v1/...）
 * @param {URLSearchParams} qs 查询参数
 * @param {{base:string, pageFile:string, hideTabs?:string[]}} ctx base = 站点根地址；hideTabs 中的页签对应的接口不提供
 * @returns {{status:number, type:string, body:string}}
 */
function handle(p, qs, ctx) {
  const base = ctx.base, hide = ctx.hideTabs || [];
  const L = loadLaws(ctx.pageFile), laws = L.laws;
  const byId = {}; laws.forEach(l => { byId[l.id] = l; });
  const aigen = require('./aigen');   // AI 生成的字段（2026-12-09）
  const lawRef = id => byId[id] ? { id, name: byId[id].name, page: base + '/law/' + id } : null;   // page：本站法规页（2026-11-23 起，各处引用的法规都带）
  const lawLinks = id => ({ page: base + '/law/' + id, api: base + '/api/v1/laws/' + id, rss: base + '/rss/law/' + id + '.xml' });
  const brief = l => ({
    id: l.id, name: l.name, en: l.en, region: l.region, group: l.group, kind: l.kind, type: l.type, status: l.status, stage: lawStage(l),
    aiSpecific: l.ai !== false, aiNote: l.ai === false ? (l.aiNote || undefined) : undefined,   // false：因在 AI 场景中被直接援引而收录的通用数据 / 网络安全 / 产品法规
    effective: l.eff, reviewed: (l.reviewed && (!L.reviewedAt || l.reviewed > L.reviewedAt)) ? l.reviewed : L.reviewedAt, authority: l.authority, risk: l.risk, summary: l.desc, links: lawLinks(l.id),
  });
  const on = t => !hide.includes(t);
  const avail = { penalties: on('penalty'), governance: on('news'), safety: on('safety'), agent: on('agent'), vuln: on('vuln'), whitepaper: on('wp'), weekly: on('weekly'),
    relations: on('analysis') || on('graph'), top10: on('top10'), incidents: on('incidents'), qa: on('qa'), health: on('health'), wish: on('wish'),
    weeklyPdf: on('weekly') && require('./weekly-pdf').ready(), calendar: on('calendar'), oversea: on('oversea'), attacks: on('attacks'), mine: on('mine'), experts: on('experts'), recboard: on('recboard') };
  const pdfOf = id => avail.weeklyPdf ? { zh: base + '/weekly/' + id + '.pdf', en: base + '/weekly/' + id + '.pdf?lang=en' } : undefined;   // 每周要点的 PDF（2026-12-30）；服务器上没装 WeasyPrint 时不给
  const relOut = r => ({ source: lawRef(r.source), target: lawRef(r.target), type: r.type, label: r.label });
  let m;

  if (p === '/llms.txt') return { status: 200, type: 'text/plain; charset=utf-8', body: llmsTxt(base, lawCountText(laws), reviewedText(L), avail) };
  if (p === '/api/v1' || p === '/api/v1/') return json(200, envelope({}, { docs: base + '/api/v1/agent', page: base + '/connect', endpoints: endpoints(base, avail) }));
  const langEn = wantEn(qs);
  const nLawsTxt = langEn ? lawCountTextEn(laws) : lawCountText(laws);
  const reviewedTxt = langEn ? reviewedTextEn(L) : reviewedText(L);
  if (p === '/api/v1/agent') return { status: 200, type: 'text/markdown; charset=utf-8', body: langEn ? agentGuideEn(base, nLawsTxt, reviewedTxt, avail) : agentGuide(base, nLawsTxt, reviewedTxt, avail) };
  if (p === '/api/v1/skill') return { status: 200, type: 'text/markdown; charset=utf-8', body: langEn ? skillMdEn(base, nLawsTxt, reviewedTxt, avail) : skillMd(base, nLawsTxt, reviewedTxt, avail) };
  if (p === '/api/v1/skill.zip') {
    const md = langEn ? skillMdEn(base, nLawsTxt, reviewedTxt, avail) : skillMd(base, nLawsTxt, reviewedTxt, avail);
    const fname = langEn ? 'aisecsight-skill-en.zip' : 'aisecsight-skill.zip';
    return { status: 200, type: 'application/zip', headers: { 'Content-Disposition': 'attachment; filename="' + fname + '"' },
      body: zipStore([['aisecsight/SKILL.md', Buffer.from(md, 'utf8')]]) };
  }

  if (p === '/api/v1/laws') {
    const qRaw = strParam(qs.get('q')), ws = words(qRaw), region = strParam(qs.get('region')).toLowerCase(), type = strParam(qs.get('type')), kind = strParam(qs.get('kind'));
    const stage = strParam(qs.get('stage')).toLowerCase(), scope = strParam(qs.get('scope')).toLowerCase();
    if (scope && !['ai', 'base'].includes(scope)) return err(400, 'bad_scope', 'scope 只接受 ai（AI 专门）/ base（相关基础法）');
    if (kind && !KINDS.includes(kind)) return err(400, 'bad_kind', 'kind 只接受 ' + KINDS.join(' / '));
    if (stage && !['inforce', 'signed', 'pending', 'lapsed', 'all'].includes(stage)) return err(400, 'bad_stage', 'stage 只接受 inforce / signed / pending / lapsed / all');
    if (region && region !== 'org' && !GROUPS[region] && !Object.values(GROUPS).includes(region)) return err(400, 'bad_region', 'region 只接受 ' + Object.keys(GROUPS).join(' / ') + '（或对应中文：' + Object.values(GROUPS).join(' / ') + '）');
    const regName = GROUPS[region] || region;
    const list = laws.filter(l =>
      (!region || (region === 'org' ? STD_KINDS.includes(l.kind) : (l.group === region || l.region === regName))) &&
      (!type || String(l.type).includes(type) || l.kind === type) && (!kind || l.kind === kind) &&
      (stage === 'all' || (stage ? lawStage(l) === stage : true)) &&
      (!scope || (scope === 'ai') === (l.ai !== false)) &&
      (!ws.length || (L.search ? L.search.match(l, qRaw) : hasAll([l.id, l.name, l.en, l.region, l.type, l.status, l.authority, l.risk, l.desc].concat(l.points || []).join(' '), ws))));   // 与前端搜索框同一套（页面里的 LAW_SEARCH，2026-11-20）
    const limit = intParam(qs.get('limit'), 100, 100);
    return json(200, envelope({ reviewedAt: L.lastReviewedAt || L.reviewedAt, fullReviewAt: L.reviewedAt }, { total: list.length, active: activeLawCount(list), lapsed: list.length - activeLawCount(list), count: Math.min(list.length, limit), regions: GROUPS, kinds: KINDS, laws: list.slice(0, limit).map(brief) }));
  }
  if ((m = p.match(/^\/api\/v1\/laws\/([a-z0-9_]+)$/))) {
    const l = byId[m[1]];
    if (!l) return err(404, 'law_not_found', '没有这部法规；id 请从 ' + base + '/api/v1/laws 的返回里取，不要猜');
    const pd = avail.penalties ? rd('penalties.json') : null;
    const pen = pd ? (pd.laws || []).find(x => x.id === l.id) : null;
    const ln = rd('law-news.json');
    const find = siteNewsIndex(base);
    const news = ((ln && ln.laws && ln.laws[l.id]) || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 10)
      .map(e => ({ date: e.date, title: e.titleZh || e.title, titleOriginal: e.titleZh ? e.title : undefined, source: e.source, official: !!e.official, url: e.url,
        links: find(e.url) || { page: base + '/law/' + l.id } }));   // 本站链接：在安全 / 治理动态里的给卡片，否则给法规页（「相关动态」一栏）
    return json(200, envelope({}, { law: Object.assign(brief(l), {
      points: l.points || [],
      officialSources: (((L.sources || {})[l.id] || {}).links || []).map(x => ({ title: x.t, url: x.u })),
      keyDates: ((L.detail || {})[l.id] || {}).dates || [],
      scope: ((L.detail || {})[l.id] || {}).scope || null,
      obligations: ((L.detail || {})[l.id] || {}).duties || [],
      related: L.rels.filter(r => r.source === l.id || r.target === l.id).map(r => Object.assign(lawRef(r.source === l.id ? r.target : r.source),
        { relation: r.label, relationType: r.type, direction: r.source === l.id ? 'out' : 'in' })),
      /* 附上外币折算汇率：Agent 答罚款折合人民币时不必再读整份处罚数据 */
      penalty: pen ? Object.assign(penaltyOut(pen), { fx: pd.fx }) : null,
      recentNews: { windowDays: (ln && ln.windowDays) || 90, items: news },
    }) }));
  }
  if (p === '/api/v1/penalties') {
    if (!avail.penalties) return err(404, 'not_available', '本站未开放处罚数据');
    const d = rd('penalties.json');
    if (!d) return err(503, 'not_ready', '处罚数据尚未生成');
    /* 「其余 N 部未单列」按法规库现算（2026-11-28 健康检查 7，与页面一致） */
    const penIds = new Set((d.laws || []).map(x => x.id)), penRest = laws.filter(l => lawStage(l) !== 'lapsed' && !penIds.has(l.id)).length;
    return json(200, envelope({ reviewed: d.reviewed }, { fx: d.fx, note: String(d.noPenaltyNote || '').replace(/其余\s*\d+\s*部/, '其余 ' + penRest + ' 部'),
      laws: (d.laws || []).map(x => Object.assign({ id: x.id, name: (byId[x.id] || {}).name || x.id, page: base + '/penalty',
        links: { page: byId[x.id] ? base + '/law/' + x.id : base + '/penalty', penalty: base + '/penalty' } }, penaltyOut(x))) }));   // links.page：这部法规的本站页（处罚量化页没有单部法规的地址）
  }
  if (p === '/api/v1/news') {
    const type = strParam(qs.get('type')) || 'governance';
    if (!NEWS_FILES[type]) return err(400, 'bad_type', 'type 只接受 ' + Object.keys(NEWS_FILES).map(k => k + '（' + NEWS_FILES[k][2] + '）').join('、'));
    if (!avail[type]) return err(404, 'not_available', '本站未开放这类动态');
    const [file, tab, label, preset] = NEWS_FILES[type], d = rd(file);
    if (!d || !Array.isArray(d.items)) return err(503, 'not_ready', '动态尚未生成');
    const ws = words(strParam(qs.get('q'))), law = strParam(qs.get('law')), cat = strParam(qs.get('category'));
    /* since：只要这个时间之后收录的（按收录时间 added，不是发布日期 date）；只写日期按北京时间当天 0 点。每天跑的 Agent 记下上次运行时间传进来，晚到的白皮书也不会漏（2026-11-12） */
    const sinceRaw = strParam(qs.get('since')), sinceMs = !sinceRaw ? null : /^\d{4}-\d{2}-\d{2}$/.test(sinceRaw) ? Date.parse(sinceRaw + 'T00:00:00+08:00') : Date.parse(sinceRaw);
    if (sinceRaw && !Number.isFinite(sinceMs)) return err(400, 'bad_since', 'since 只接受日期（2026-11-12，按北京时间当天 0 点）或 ISO 时间（2026-11-12T08:00:00Z）');
    const sortQ = qs.get('sort'), sort = sortQ === 'score' ? 'score' : sortQ === 'added' || (sinceRaw && sortQ !== 'date') ? 'added' : 'date';
    const addedMs = it => Date.parse(it.added || it.date) || 0;
    if (law && !byId[law]) return err(404, 'law_not_found', '没有这部法规；id 请从 ' + base + '/api/v1/laws 的返回里取');
    const match = it => (!preset || it.type === preset) && (!cat || it.type === cat) &&
      (!law || (it.related || []).includes(law)) && (sinceMs == null || addedMs(it) >= sinceMs) &&
      (!ws.length || hasAll([it.title, it.titleZh, it.summary, it.summaryZh, it.source].join(' '), ws));
    const bySort = (a, b) => sort === 'score' ? (b.score || 0) - (a.score || 0) : sort === 'added' ? addedMs(b) - addedMs(a) : String(b.date).localeCompare(String(a.date));
    /* 带 q 或 law 检索时，一并检索近 90 天往期（已移出当前列表的条目，标 archived），排在当前条目之后 */
    const arch = (ws.length || law || sinceRaw) && qs.get('archive') !== '0' ? rd(file.replace(/-data\.json$/, '-archive.json')) : null;
    const curUrls = new Set(d.items.map(it => it.url));
    const list = d.items.filter(match).sort(bySort)
      .concat(arch && Array.isArray(arch.items) ? arch.items.filter(it => !curUrls.has(it.url) && match(Object.assign({}, it, { summary: [it.summary].concat((it.also || []).map(x => x.title)).join(' ') }))).sort(bySort).map(it => Object.assign({ archived: true }, it)) : []);
    const limit = intParam(qs.get('limit'), 20, 50);
    const cats = {}; d.items.forEach(it => { if (it.type && (!preset || it.type === preset)) cats[it.type] = (cats[it.type] || 0) + 1; });
    return json(200, envelope({ updated: d.updated }, { type, label, page: base + '/' + tab, categories: Object.keys(cats).length > 1 ? cats : undefined, total: list.length, count: Math.min(list.length, limit),
      items: list.slice(0, limit).map(it => ({
        date: it.date, added: it.added || undefined, title: it.titleZh || it.title, titleOriginal: it.titleZh ? it.title : undefined,
        summary: it.summaryZh || it.summary || '', machineTranslated: !!(it.titleZh || it.summaryZh) || undefined,
        source: it.source, sourceType: it.tier, category: it.type, url: it.go || it.url, mayBeBlockedInChina: require('./linkcheck').cnMaybe(it.go || it.url) || undefined, recommend: it.score,
        relatedLaws: (it.related || []).map(lawRef).filter(Boolean), alsoReportedBy: it.also && it.also.length ? alsoByTime(it.also).map(a => ({ source: a.source, url: a.url })) : undefined,
        aiBrief: aigen.apiBrief(it), aiRelatedLaws: aigen.apiLaws(it, lawRef), aiOutline: aigen.apiOutline(it),   // AI 生成的事件综述、相关法规（2026-12-09，带 label 与 AIGC 标识）
        vulnFix: apiFix(it),   // 漏洞类条目的受影响版本、修复版本、公告、是否已被利用（2026-12-23，程序从 CVE 记录、GitHub 安全公告、CISA KEV 取，不经 AI）
        archived: it.archived || undefined,
        links: newsPageLink(base, type, it),
      })) }));
  }
  /* 漏洞「怎么办」（2026-12-23 WL1223 B1，卡片上的 fix.d，见 vulnfix.js）：每个漏洞的 CVE 编号、CVE 记录、公告链接、KEV 收录日、各产品受影响范围与修复版本（原样，不改写）。
     没有的条目不给这个字段 */
  function apiFix(it) { const d = it && it.fix && Array.isArray(it.fix.d) ? it.fix.d : null; if (!d || !d.length) return undefined;
    return { by: 'program', sources: ['CVE record (cve.org)', 'GitHub Security Advisories', 'CISA KEV'], vulnerabilities: d.map(x => ({ cve: x.id, record: x.rec, advisory: x.adv || undefined,
      exploited: x.kev ? { catalog: 'CISA KEV', added: x.kev } : undefined, versions: (x.p || []).map(v => ({ product: v.p || undefined, affected: v.a || undefined, fixed: v.f || undefined })) })) }; }   // function 声明（提升）：新闻接口在它前面就用到
  /* 本周几件事（WL1222 2026-12-22 起给出）：kind incident / safety / gov，label 事件 / 漏洞 / 研究；point 一句话看点（规则 5 起的期，看点是套话或半句的不给）；
     aiSummary：AI 摘要（规则 5 起的期才有，带 label「AI生成」与 AIGC 标识，同 aiBrief） */
  const weeklyLead = (d, item) => { const WAI = require('./weekly-ai');
    return (d.lead || []).map(e => Object.assign({ kind: e.kind, label: e.label || undefined }, item(e), {
      point: e.point && ((d.leadRule || 0) < 5 || WAI.pointOk(e.point, e.titleZh || e.title)) ? e.point : undefined, aiSummary: WAI.apiSummary(d, e, aigen.srcEn), vulnFix: apiFix(e) })); };
  if (p === '/api/v1/weekly' || (m = p.match(/^\/api\/v1\/weekly\/(latest|\d{4}-\d{2}-\d{2})$/))) {
    if (!avail.weekly) return err(404, 'not_available', '本站未开放每周要点');
    const idx = rd('digest/index.json'), weeks = (idx && idx.weeks) || [];
    if (!m) return json(200, envelope({ updated: idx && idx.updated }, { weeks: weeks.map(w => ({ id: w.id, from: w.from, to: w.to, generated: w.generated, stats: w.stats, api: base + '/api/v1/weekly/' + w.id, page: base + '/weekly/' + w.id, pdf: pdfOf(w.id) })) }));
    const id = m[1] === 'latest' ? (weeks[0] || {}).id : m[1];
    const d = id && /^\d{4}-\d{2}-\d{2}$/.test(id) ? rd('digest/' + id + '.json') : null;
    if (!d) return err(404, 'issue_not_found', '没有这一期；往期列表见 ' + base + '/api/v1/weekly');
    /* 每条带本站链接（2026-11-23）：在安全 / 治理动态（含往期）里的给那张卡片，否则给这一期每周要点页；法规栏目的条目找不到卡片时给法规页 */
    const find = siteNewsIndex(base), wkPage = base + '/weekly/' + d.id;
    const item = (i, fb) => ({ date: i.date, title: i.titleZh || i.title, summary: i.summary, source: i.source, sourceType: i.tier, url: i.url, recommend: i.score, alsoCount: i.alsoCount,
      links: find(i.url) || { page: fb || wkPage } });
    return json(200, envelope({}, { issue: {
      id: d.id, from: d.from, to: d.to, generated: d.generated, stats: d.stats, page: wkPage, pdf: pdfOf(d.id),
      lead: weeklyLead(d, item),
      governance: (d.news || []).map(i => item(i)), safety: (d.safety || []).map(i => item(i)),
      laws: (d.laws || []).map(x => ({ id: x.id, name: (byId[x.id] || {}).name || x.id, page: byId[x.id] ? base + '/law/' + x.id : undefined, count: x.count, items: (x.items || []).map(i => item(i, byId[x.id] && base + '/law/' + x.id)) })),
      review: (d.review || []).map(x => ({ id: x.id, name: (byId[x.id] || {}).name || x.id, page: byId[x.id] ? base + '/law/' + x.id : undefined, items: (x.items || []).map(i => item(i, byId[x.id] && base + '/law/' + x.id)) })),
    } }));
  }
  if (p === '/api/v1/relations') {
    if (!avail.relations) return err(404, 'not_available', '本站未开放法规关系');
    const law = strParam(qs.get('law')), type = strParam(qs.get('type'));
    if (law && !byId[law]) return err(404, 'law_not_found', '没有这部法规；id 请从 ' + base + '/api/v1/laws 的返回里取');
    if (type && !REL_TYPES[type]) return err(400, 'bad_type', 'type 只接受 ' + Object.keys(REL_TYPES).map(k => k + '（' + REL_TYPES[k] + '）').join('、'));
    const list = L.rels.filter(r => (!law || r.source === law || r.target === law) && (!type || r.type === type));
    return json(200, envelope({}, { types: REL_TYPES, direction: 'der（上位法→下位法 / 配套）与 inf（影响 / 借鉴）有方向：source 是上位或施加影响的一方；其余类型不分方向',
      page: base + '/analysis', total: list.length, relations: list.map(relOut) }));
  }
  const mi = p.match(/^\/api\/v1\/incidents\/([0-9a-z-]{4,16})$/);
  if (p === '/api/v1/incidents' || mi) {
    if (!avail.incidents) return err(404, 'not_available', '本站未开放 AI 安全大事记');
    const IC_CAT = { attack: 'AI 用于攻击', vuln: '模型与应用漏洞', leak: '数据泄露', fake: '深度伪造与诈骗', agent: '智能体失控', supply: '供应链与基础设施' };
    /* 编号与单条页地址：直接用 seo.js 的 incidentIds（日期，同一天多起加 b、c…；有几起自带短编号，如 2024-02）。2026-12-30 前这几起在接口里按日期编号，页面链接打不开；旧编号照样能查 */
    const all = L.incidents || [], ids = require('./seo').incidentIds(all);
    /* 详情正文（2026-11-05 起每起都有）：事件经过 / 影响 / 处置与后续 / 防范要点；正文按段落给数组 */
    const arr = v => v == null ? undefined : [].concat(v), atlas = avail.attacks ? require('./atlas') : null;   // 攻击手法（AP1230）；攻击手法地图下架时不给
    const item = (x, i, full) => ({ id: ids[i], date: x.d, region: x.reg, category: x.cat, categoryName: IC_CAT[x.cat], title: x.t, summary: x.s, note: x.note || undefined,
      detail: full && x.x ? { how: arr(x.x.how), impact: arr(x.x.hit), response: arr(x.x.resp), tips: arr(x.x.tips) } : undefined,
      ...(atlas ? atlas.apiOf(ids[i], base, full) : null),
      sources: (x.src || []).map(y => ({ name: y.t, url: y.u })), related: (x.rel || []).map(lawRef).filter(Boolean), links: { page: base + '/incidents/' + ids[i], api: base + '/api/v1/incidents/' + ids[i] } });
    if (mi) {
      const at = ids.indexOf(mi[1]), i = at < 0 ? all.findIndex(v => v.id && v.d === mi[1]) : at;
      if (i < 0) return err(404, 'incident_not_found', '没有这起事件；全部事件见 ' + base + '/api/v1/incidents');
      return json(200, envelope({}, { categories: IC_CAT, incident: item(all[i], i, true) }));
    }
    const cat = strParam(qs.get('cat')).toLowerCase(), ws = words(strParam(qs.get('q'))), full = qs.get('detail') === '1';
    const tech = atlas ? strParam(qs.get('technique')).toUpperCase().replace(/^AML\./, '') : '';
    if (tech && !Object.prototype.hasOwnProperty.call(atlas.TECH, tech)) return err(400, 'bad_technique', 'technique 只接受 ' + Object.keys(atlas.TECH).map(k => k + '（' + atlas.TECH[k][1] + '）').join('、'));
    if (cat && !IC_CAT[cat]) return err(400, 'bad_cat', 'cat 只接受 ' + Object.keys(IC_CAT).join(' / '));
    const hit = x => { const t = [x.t, x.s, x.reg, IC_CAT[x.cat], ...(x.src || []).map(y => y.t)].join(' ').toLowerCase(); return ws.every(w => t.includes(w)); };
    const list = all.map((x, i) => [x, i]).filter(([x, i]) => (!cat || x.cat === cat) && (!tech || (atlas.MAP[ids[i]] || []).some(r => r[0] === tech)) && hit(x)).sort((a, b) => String(b[0].d).localeCompare(String(a[0].d)));
    return json(200, envelope({}, { title: 'AI 安全大事记（2023 年以来已发生的重大 AI 安全事件，人工确认、附一手来源）', page: base + '/incidents', categories: IC_CAT, total: list.length,
      hint: full ? undefined : '每起事件的详情正文（事件经过、影响、处置与后续、防范要点）见 links.api，或加 detail=1 一并返回',
      items: list.map(([x, i]) => item(x, i, full)) }));
  }
  /* 出海合规：与 /oversea 页同一份数据；place、biz 只取其中一块 */
  if (p === '/api/v1/oversea') {
    if (!avail.oversea) return err(404, 'not_available', '本站未开放出海合规');
    const O = require('./oversea'), place = strParam(qs.get('place')).toLowerCase(), biz = strParam(qs.get('biz')).toLowerCase();
    const d = O.apiData({ fx: (rd('penalties.json') || {}).fx, base, today: new Date(Date.now() + 288e5).toISOString().slice(0, 10), lawRef });
    if (place && !d.places.some(x => x.id === place)) return err(400, 'bad_place', 'place 只接受 ' + d.places.map(x => x.id + '（' + x.name + '）').join('、'));
    if (biz && !d.businesses.some(x => x.id === biz)) return err(400, 'bad_biz', 'biz 只接受 ' + d.businesses.map(x => x.id + '（' + x.name + '）').join('、'));
    const one = place || biz;
    return json(200, envelope({}, { title: '出海合规：公司在中国、产品给海外用户用，要守哪些 AI 规定', page: base + '/oversea', language: '只有中文',
      hint: 'places 按地方看，businesses 按业务看（每步附条文），qa 是企业常问；checked 是核实日期，null 为未核实；人民币按 fxDate 的中间价折算', fxDate: d.fxDate,
      places: place ? d.places.filter(x => x.id === place) : one ? undefined : d.places, businesses: biz ? d.businesses.filter(x => x.id === biz) : one ? undefined : d.businesses,
      noHardRulesYet: one ? undefined : d.noHardRulesYet, qa: one ? undefined : d.qa }));
  }
  if (p === '/api/v1/wishes') {
    if (!avail.wish) return err(404, 'not_available', '本站未开放许愿池');
    const W = require('./wishes'), status = strParam(qs.get('status')).toLowerCase(), sort = strParam(qs.get('sort')).toLowerCase();
    if (status && !/^(new|done|wontdo)$/.test(status)) return err(400, 'bad_status', 'status 只接受 new / done / wontdo');
    let list = W.publicList().filter(w => !status || w.status === status);
    if (sort === 'votes') list = list.slice().sort((a, b) => b.votes - a.votes || b.id - a.id);
    return json(200, envelope({}, { title: '许愿池：访客提出的收录、纠错、信源与功能愿望，以及处理结果', page: base + '/wish', categories: W.CATS, total: list.length,
      items: list.slice(0, intParam(qs.get('limit'), 100, 200)).map(w => Object.assign({}, w, { from: w.from ? base + w.from : undefined, link: w.link && w.link[0] === '/' ? base + w.link : w.link, links: { page: base + '/wish' } })) }));
  }
  if (p === '/api/v1/top10') {
    if (!avail.top10) return err(404, 'not_available', '本站未开放 Top 10');
    return json(200, envelope({ reviewedAt: L.lastReviewedAt || L.reviewedAt, fullReviewAt: L.reviewedAt }, { title: 'AI 安全十大法规与标准 Top 10（按约束力、影响范围、与 AI 安全的直接程度、时效、可操作性综合排序）', page: base + '/top10',
      items: L.top10.filter(t => byId[t.id]).map((t, i) => Object.assign({ rank: i + 1 }, lawRef(t.id), { why: htmlToText(t.why), status: byId[t.id].status, links: lawLinks(t.id) })) }));
  }
  if (p === '/api/v1/qa') {
    if (!avail.qa) return err(404, 'not_available', '本站未开放合规问答');
    const d = rd('qa-data.json');
    if (!d || !Array.isArray(d.items)) return err(503, 'not_ready', '问答数据尚未生成');
    const ws = words(strParam(qs.get('q'))), law = strParam(qs.get('law')), cat = strParam(qs.get('category')), level = strParam(qs.get('level'));
    const cq = strParam(qs.get('country')), country = QA_COUNTRY[cq.toLowerCase()] || cq;
    if (country && !Object.values(QA_COUNTRY).includes(country)) return err(400, 'bad_country', 'country 只接受 ' + Object.keys(QA_COUNTRY).map(k => k + '（' + QA_COUNTRY[k] + '）').join('、'));
    const list = d.items.filter(i => (!country || i.country === country) && (!law || i.law === law || (i.laws || []).includes(law)) &&
      (!cat || i.cat === cat) && (!level || i.lv === level) && (!ws.length || hasAll([i.q, i.a, i.lawName, i.src, i.cat].join(' '), ws)));
    const limit = intParam(qs.get('limit'), 20, 100), cats = {}; d.items.forEach(i => { cats[i.cat] = (cats[i.cat] || 0) + 1; });
    return json(200, envelope({ updated: d.updated }, { page: base + '/qa', categories: cats, levels: ['初级', '中级', '高级'], total: list.length, count: Math.min(list.length, limit),
      items: list.slice(0, limit).map(i => ({
        id: i.id, question: i.q, answer: htmlToText(i.a), country: i.country, laws: [...new Set([i.law].concat(i.laws || []))].map(lawRef).filter(Boolean),
        category: i.cat, level: i.lv, source: i.src, sourceUrl: i.srcUrl, hint: i.hint ? htmlToText(i.hint) : undefined,
        conclusion: i.conclusion || undefined, points: Array.isArray(i.points) ? i.points : undefined,   // 2026-11-30 起每题分结论 / 要点 / 关联条款
        provisions: Array.isArray(i.refs) ? i.refs.map(r => Object.assign({ law: lawRef(r.law) || { id: r.law } }, { article: r.art || undefined, summary: r.sum || undefined })) : undefined,
        links: { page: base + '/qa/' + String(i.id).replace(/^q-/, '') },   // 本站单条问答页（与 seo.qaSlug 同一规则）
      })) }));
  }
  if (p === '/api/v1/health') {
    if (!avail.health) return err(404, 'not_available', '本站未开放源健康');
    const d = rd('source-health.json');
    if (!d) return err(503, 'not_ready', '源健康尚未生成');
    const status = strParam(qs.get('status'));
    return json(200, envelope({ checked: d.checked }, { page: base + '/health', summary: d.summary, runs24h: d.runs24h,
      statuses: { ok: '正常', stale: '陈旧（抓取成功但对方近期没有新内容）', dormant: '休眠', degraded: '波动（最近失败、仍在重试）', failing: '失败', pending: '待首次抓取' },
      sources: (d.sources || []).filter(x => !status || x.status === status).map(x => ({
        id: x.id, name: x.src, url: x.url, kind: x.kind, views: x.views, cadence: x.cadence, status: x.status, note: x.note || undefined,
        via: x.via, lastFetchAt: x.lastFetchAt, lastOkAt: x.lastOkAt, newest: x.newest, items: x.items, runs24h: x.runs24h, fails24h: x.fails24h,
      })) }));
  }
  return err(404, 'not_found', '没有这个接口；接口列表见 ' + base + '/api/v1');
}

/* 处罚条款：原文引文、中文释义与官方出处一并给出，便于核对 */
function penaltyOut(x) {
  return {
    binding: x.binding, proposed: x.proposed, enforcer: x.enforcer, max: x.max_summary ? x.max_summary.text : null,
    tiers: (x.tiers || []).map(t => ({
      violation: t.violation, article: t.article, penaltyTypes: t.penalty_types, fine: t.fine ? t.fine.text : null, individual: t.individual,
      appliesFrom: t.applies_from, quote: t.quote, quoteZh: t.quote_zh, source: t.source_url, note: t.note,
    })),
    notes: x.notes, checkedAt: x.checked,
  };
}

/* 接口列表：按网站页面对应（page = 页面名称、pageUrl = 页面地址）；隐藏的页签对应的接口不列出 */
function endpoints(base, avail) {
  const newsTypes = Object.keys(NEWS_FILES).filter(k => avail[k]);
  return [
    ['/api/v1/agent', '—', '', '给 Agent 的使用说明（Markdown；?lang=en 为英文）', true],
    ['/api/v1/skill', 'Agent 接入', '/connect', 'Agent Skill（开放格式的 SKILL.md），装进支持 Skill 的 Agent 后遇到相关问题自动调用；/api/v1/skill.zip 为压缩包；?lang=en 为英文', true],
    ['/api/v1/laws', 'AI 安全法规与标准库', '/laws', '法规检索：q 关键词（空格分隔，需全部命中）、region 法域（' + Object.keys(GROUPS).join('/') + '）、kind 类型（' + KINDS.join('/') + '）、stage 状态（inforce/signed/pending/lapsed）、scope（ai 只看 AI 专门 / base 只看相关基础法；返回的 aiSpecific 字段同义）、limit（≤100）；risk 字段不再维护', true],
    ['/api/v1/laws/{id}', 'AI 安全法规与标准库 · 法规详情', '/laws', '单部法规：要点、关联法规（带关系类型）、处罚条款、近 90 天相关报道', true],
    ['/api/v1/relations', 'AI 安全法规关系', '/analysis', '法规之间的关系：law（法规 id）、type（' + Object.keys(REL_TYPES).join('/') + '）', avail.relations],
    ['/api/v1/penalties', 'AI 安全处罚量化', '/penalty', '各法规处罚条款、最高处罚与外币折算汇率', avail.penalties],
    ['/api/v1/top10', 'AI 安全十大法规与标准', '/top10', '重点法规 Top 10 与入选理由', avail.top10],
    ['/api/v1/incidents', 'AI 安全大事记', '/incidents', '2023 年以来的重大 AI 安全事件：cat 类别（attack / vuln / leak / fake / agent / supply）、q 关键词，附一手来源；detail=1 一并返回详情正文' + (avail.attacks ? '；每起带攻击手法 techniques，technique=T0051 只看用过这个手法的' : ''), avail.incidents],
    ['/api/v1/incidents/{id}', 'AI 安全大事记 · 单起事件', '/incidents', '单起事件：摘要、详情正文（事件经过 how、影响 impact、处置与后续 response、防范要点 tips）、来源与相关法规；id 从列表返回里取（如 2026-10-26）', avail.incidents],
    ['/api/v1/oversea', '出海合规', '/oversea', '公司在中国、产品给海外用户用：7 个地方管不管得到、要不要当地代表、先做什么、最高罚多少，4 类业务的步骤清单，企业常问；place（eu/kr/vn/ca/co/ny/tx）或 biz（saas/tune/chat/hire）只取一块；只有中文', avail.oversea],
    ['/api/v1/qa', 'AI 安全合规问答', '/qa', '合规问答：q 关键词、country（' + Object.keys(QA_COUNTRY).join('/') + '）、law、category、level（初级/中级/高级）、limit（≤100）', avail.qa],
    ['/api/v1/weekly', '每周要点', '/weekly', '往期列表；/api/v1/weekly/latest 为最新一期，/api/v1/weekly/{YYYY-MM-DD} 为指定一期' + (avail.weeklyPdf ? '；返回里的 pdf 是中英文 PDF 的下载地址，最新一期的 PDF 固定在 ' + base + '/weekly/latest.pdf' : ''), avail.weekly],
    ['/api/v1/news?type=' + (newsTypes[0] || 'governance'), '动态视角', '/news', 'type 取 ' + newsTypes.map(k => k + '（' + NEWS_FILES[k][2] + '）').join('、') + '；可加 since（只要这个时间之后收录的，按收录时间 added，如 since=2026-11-12）、q、law（法规 id）、category（类别）、sort=score（按推荐度）/ added（按收录时间）、limit（≤50）；带 q 或 law 时一并检索近 90 天往期（archived: true，archive=0 关闭）', newsTypes.length > 0],
    ['/api/v1/health', '源健康', '/health', '每个信源的抓取状态、最近成功时间与最新条目；status 可筛选（ok/stale/degraded/failing…）', avail.health],
    ['/api/v1/wishes', '许愿池', '/wish', '访客提出的愿望（收录 / 纠错 / 信源 / 功能）、+1 数与处理结果：status（new 新愿望 / done 已完成 / wontdo 暂不做）、sort=votes（按 +1 数）、limit（≤200）', avail.wish],
  ].filter(e => e[4]).map(([pathq, page, pagePath, desc]) => ({ url: base + pathq, page, pageUrl: pagePath ? base + pagePath : undefined, desc }));
}

function agentGuide(base, nLaws, reviewedAt, avail) {
  const rows = [
    ['某个主题或关键词有哪些法规', '/api/v1/laws?q=深度伪造'],
    ['某个国家或地区的法规', '/api/v1/laws?region=cn', 'region 取 intl 国际、eu 欧盟、cn 中国、us 美国、apac 亚太、other 其他国家；标准与框架按发布方归入各法域'],
    ['某类法规（如美国州法、中国国家标准）', '/api/v1/laws?region=us&type=州法', 'kind 取 ' + KINDS.join(' / ') + '，如 /api/v1/laws?region=cn&kind=标准；stage 取 inforce 已生效 / signed 已签署待生效 / pending 立法进行中 / lapsed 已失效或搁置'],
    ['某部法规的要点、处罚条款和近期报道', '/api/v1/laws/{id}', 'id 先用 laws?q= 查到'],
  ];
  if (avail.relations) rows.push(['某部法规和哪些法规有关、是什么关系（上下位、冲突、影响、同源）', '/api/v1/relations?law={id}']);
  if (avail.penalties) rows.push(['各法规的最高处罚、按条款的罚则', '/api/v1/penalties']);
  if (avail.qa) rows.push(['具体的合规问题（义务、处罚、跨境适用、标识等）', '/api/v1/qa?q=标识', '已整理的问答带条款出处，可按 country、law、category 筛选']);
  if (avail.top10) rows.push(['最重要的 AI 法规和标准有哪些', '/api/v1/top10']);
  if (avail.incidents) rows.push(['2023 年以来真实发生的重大 AI 安全事件', '/api/v1/incidents', 'cat 取 attack 用于攻击 / vuln 漏洞 / leak 数据泄露 / fake 深度伪造 / agent 智能体失控 / supply 供应链，可加 q 关键词，每条附一手来源']);
  if (avail.incidents) rows.push(['某起安全事件的经过、影响、处置和防范要点', '/api/v1/incidents/{id}', 'id 从 incidents 列表里取，如 2026-10-26' + (avail.attacks ? '；techniques 是用到的攻击手法、依据和怎么防' : '')]);
  if (avail.incidents && avail.attacks) rows.push(['哪些事件用过某个攻击手法（如提示注入、供应链投毒）', '/api/v1/incidents?technique=T0051', '编号从事件的 techniques 里取，出自 MITRE ATLAS']);
  if (avail.oversea) rows.push(['中国公司的 AI 产品卖到海外，要守哪些规定、先做什么、最高罚多少', '/api/v1/oversea', '某个地方加 place=eu / kr / vn / ca / co / ny / tx，某类业务加 biz=saas（应用、SaaS）/ tune（微调开源模型）/ chat（陪伴聊天）/ hire（海外招聘）']);
  if (avail.governance) rows.push(['最近的 AI 政策、监管、立法动态', '/api/v1/news?type=governance&limit=10']);
  if (avail.safety) rows.push(['最近的大模型安全事件与研究', '/api/v1/news?type=safety&limit=10']);
  if (avail.agent) rows.push(['智能体（Agent）安全', '/api/v1/news?type=agent']);
  if (avail.vuln) rows.push(['AI 相关漏洞与安全事件', '/api/v1/news?type=vuln']);
  if (avail.whitepaper) rows.push(['AI 安全白皮书、报告与技术规范', '/api/v1/news?type=whitepaper']);
  rows.push(['每天取一次「上次之后新收录的」动态或白皮书', '/api/v1/news?type=whitepaper&since={上次运行时间}', 'since 按收录时间 added 筛选，不是发布日期 date：白皮书常在发布几天到几十天后才收录，按 date 取会漏；只写日期按北京时间当天 0 点，type 也可取 governance、safety']);
  if (avail.governance) rows.push(['和某部法规有关的动态', '/api/v1/news?law={id}']);
  if (avail.weekly) rows.push(['上一周的重点', '/api/v1/weekly/latest']);
  if (avail.weeklyPdf) rows.push(['把每周要点下载成 PDF（用户说「周报 PDF」「下载周报」时）', '/weekly/latest.pdf', '最新一期，英文版加 ?lang=en；指定一期用 /api/v1/weekly 返回里的 pdf.zh / pdf.en。返回的是 PDF 文件，不是 JSON']);
  if (avail.wish) rows.push(['访客希望本站补充什么、哪些已经做了', '/api/v1/wishes?status=done', '想提愿望请让用户到 ' + base + '/wish 页面提交']);
  return '# AISecSight · 给 Agent 的使用说明\n\n' +
    'AISecSight（' + base + '）整理全球 AI 安全相关的法律法规与标准、处罚条款、合规问答、AI 安全大事记（2023 年以来的重大事件，含经过、影响、处置与防范要点）、AI 治理动态、AI 安全动态（大模型与智能体安全事件）和每周要点。' +
    '法规库目前 ' + nLaws + '，法规状态核对至 ' + (reviewedAt || '—') + '（单部法规的 reviewed 字段更晚的，以该字段为准）。\n\n' +
    '下面的接口全部匿名只读、不需要 API Key，用 GET 请求，返回 JSON（UTF-8）。\n\n' +
    '> 说明更新于 ' + GUIDE_UPDATED + '：回答和推送里引用的每一条内容（法规、合规问答、大事记、处罚、动态、白皮书、每周要点）都必须附 AISecSight 本站链接，即返回里的 `links.page`（引用到的法规是 `page`）；动态和白皮书的 `links.page` 打开后自动定位并高亮这一条。原文链接附在后面。之前读过旧版说明、或把旧说明存进了提示词和 Skill 的，以这一版为准。\n\n' +
    '## 按问题选地址\n\n| 想知道 | 请求 |\n|---|---|\n' + rows.map(r => '| ' + r[0] + ' | `' + base + r[1] + '`' + (r[2] ? '（' + r[2] + '）' : '') + ' |').join('\n') + '\n\n' +
    '参数：q 是关键词，多个词用空格分隔、需全部命中，中英文都可以；limit 是条数上限。完整接口列表见 `' + base + '/api/v1`。\n\n' +
    '## 回答时请这样做\n\n' +
    '- 先查再答：法规状态、生效日期、罚款金额都以接口返回为准，不要凭记忆补充。\n' +
    '- 注明时间：说明法规核对日期（reviewed）或动态的发布日期（date）。\n' +
    '- 必须附 AISecSight 链接：回答里提到的每一部法规、每一条问答、每一起大事记、每一条动态或白皮书、每一期每周要点，都把名称或标题链到返回里的本站地址——条目的 `links.page`；嵌在别的返回里的法规（`relatedLaws`、`laws`、`related`、关系的 `source` / `target`）用它的 `page`；每周要点一期用 `page`。不要只给原文链接，也不要自己拼地址。\n' +
    '- 再给原始出处：动态注明来源名称（source），原文链接（url）附在后面；法规可附官方原文（officialSources）；大事记可附一手来源（sources）。个别没有本站地址的，链到原文。\n' +
    '- 处罚金额以 `tiers` 里的条款和原文引文（quote）为准；外币按 `penalty.fx`（单部法规里已附上，与 `/api/v1/penalties` 的 fx 相同）的汇率折算，并注明汇率日期。\n' +
    '- 带 `titleOriginal` 或 `machineTranslated` 的动态是机器翻译，涉及具体措辞时以原文为准。\n' +
    '- 安全动态里的 `aiBrief` 是 AI 根据多篇报道生成的事件综述（来源较多的事件才有），`aiRelatedLaws` 是 AI 从本站法规库里挑的相关法规与合规提示（`laws` 为空表示 AI 判断没有直接相关的法规）。两者都带 `label: "AI生成"` 和 GB 45438 附录 E 格式的 `AIGC` 标识：转述时注明是 AI 生成，事实以每句 `sources` 里的原报道为准；相关法规仅供参考，不构成法律意见。\n' +
    '- `mayBeBlockedInChina: true` 表示原文网站在中国大陆可能打不开；这类条目摘要太短时带 `aiOutline`，是 AI 读原文写的几句中文概述，同样带 AI 生成标识，以原文为准。\n' +
    '- 漏洞类动态（及每周要点里对应的那件事）带 `vulnFix`：每个漏洞的 CVE 编号、CVE 记录、厂商公告链接（`advisory`）、是否已被利用（`exploited`，CISA KEV 收录日）和各产品的受影响范围、修复版本（`versions`，照 CVE 记录或 GitHub 安全公告原样给出）。由程序从这三处一手数据取，不经 AI；只有受影响范围、没有 `fixed` 的，修复版本以厂商公告为准。\n' +
    '- 每周要点一期里的 `lead` 是本周几件事；其中的 `aiSummary` 是 AI 根据这件事的报道写的 2–3 句摘要，同样带 `label: "AI生成"` 和 `AIGC` 标识，转述时注明是 AI 生成，事实以 `sources` 里的原报道为准。\n' +
    (avail.weeklyPdf ? '- 用户要每周要点的 PDF 时：能保存文件的，把 PDF 原样存下来交给用户（文件名用响应头里的，或 `AISecSight-weekly-日期.pdf`）；不能保存文件的，直接给出 PDF 链接请用户点开下载。不要自己重新排版生成一份。\n' : '') +
    '- id 只从接口返回里取，不要猜；查不到就如实说明没有收录。\n' +
    '- 结尾提醒：' + NOTICE + '\n\n' +
    '## 用得省\n\n' +
    '- 响应带 ETag，下次带 If-None-Match，没有变化时返回 304。\n' +
    '- 动态大约每小时更新；法规库人工核对后更新；每周要点每周一生成。\n' +
    '- 单个 IP 每分钟最多 60 次，超出返回 429，请按 Retry-After 等待，不要并发重试。\n\n' +
    '## 目前不提供\n\n' +
    '- 模型与智能体榜单、海外观点的数据接口；用户问到时给出网页地址（见 ' + base + '/llms.txt）。\n- 动态的原文全文：只有标题、摘要和原文链接，原文版权归各来源所有。\n- 写入、推送和 MCP。\n';
}

/**
 * Agent Skill：SKILL.md = name / description 头 + 什么时候用 + 与 /api/v1/agent 相同的查询说明。
 * description 决定 Agent 什么时候调用它，所以把常见问法（法规名、标准号、罚款、事件）写进去。
 */
function skillMd(base, nLaws, reviewedAt, avail) {
  const guide = agentGuide(base, nLaws, reviewedAt, avail).replace(/^# [^\n]*\n\n/, '');
  return '---\n' +
    'name: aisecsight\n' +
    'description: 查询 AISecSight（' + base.replace(/^https?:\/\//, '') + '）整理的全球 AI 安全法规与标准、处罚条款、合规问答、AI 治理与安全动态和 AI 安全大事记。' +
    '用户问到 AI 相关法律法规（如欧盟《人工智能法》、中国生成式 AI 管理办法与标识办法、美国联邦与州 AI 法）、合规义务、生效日期、罚款金额、' +
    'AI 标准（ISO/IEC 42001、NIST AI RMF、GB/T、OWASP LLM 十大风险）、大模型或智能体安全事件、最近的 AI 监管动态时使用。\n' +
    '---\n\n' +
    '# AISecSight · AI 安全法规与动态查询\n\n' +
    '## 什么时候用\n\n' +
    '- 问某部 AI 法规或标准的内容、状态、生效日期、义务、处罚。\n' +
    '- 比较不同国家或地区的 AI 监管要求，或问某类产品（生成式 AI、深度合成、前沿模型、智能体）要遵守哪些规定。\n' +
    '- 问最近的 AI 治理、监管、立法动态，或大模型与智能体安全事件。\n\n' +
    '不用安装别的东西：用你能用的网页抓取或 HTTP 请求工具（如 `curl`）对下面的地址发 GET 请求即可。\n\n' +
    guide;
}

function agentGuideEn(base, nLaws, reviewedAt, avail) {
  const kinds = KINDS.map(k => k + ' (' + (KIND_EN[k] || k) + ')').join(' / ');
  const rows = [
    ['Laws on a topic or keyword', '/api/v1/laws?q=EU%20AI%20Act', 'q accepts English or Chinese; space-separated terms must all match. Examples: q=EU AI Act, q=deepfake, or q=深度伪造'],
    ['Laws in a country or region', '/api/v1/laws?region=cn', 'region: intl (international), eu (European Union), cn (China), us (United States), apac (Asia-Pacific), other (other countries). Standards and frameworks are grouped by issuer'],
    ['A class of laws (for example U.S. state law, or Chinese national standards)', '/api/v1/laws?region=us&type=州法', 'type=州法 means state law — use this exact Chinese value. kind takes ' + kinds + ', e.g. /api/v1/laws?region=cn&kind=标准; stage takes inforce (in force) / signed (signed, not yet in force) / pending (in the legislative process) / lapsed (repealed or shelved)'],
    ['Points, penalty clauses, and recent coverage of one law', '/api/v1/laws/{id}', 'get id first from laws?q='],
  ];
  if (avail.relations) rows.push(['How a law relates to others (hierarchy, conflict, influence, same origin)', '/api/v1/relations?law={id}']);
  if (avail.penalties) rows.push(['Maximum penalties and clause-level sanctions for each law', '/api/v1/penalties']);
  if (avail.qa) rows.push(['A specific compliance question (duties, penalties, cross-border application, labeling, and similar)', '/api/v1/qa?q=标识', 'Curated Q&A with article citations. Filter with country, law, or category. English keywords often miss; prefer a Chinese term such as 标识 (labeling), or search laws first and use the law id']);
  if (avail.top10) rows.push(['The most important AI laws and standards', '/api/v1/top10']);
  if (avail.incidents) rows.push(['Major AI security incidents since 2023', '/api/v1/incidents', 'cat: attack (attacks) / vuln (vulnerabilities) / leak (data leaks) / fake (deepfakes) / agent (agent incidents) / supply (supply chain); optional q. Each item includes primary sources']);
  if (avail.incidents) rows.push(['What happened in one incident, its impact, response, and precautions', '/api/v1/incidents/{id}', 'take id from the incidents list, e.g. 2026-10-26' + (avail.attacks ? '; techniques lists the attack techniques used, the evidence, and how to defend (nameEn, evidenceEn, defenseEn are in English)' : '')]);
  if (avail.incidents && avail.attacks) rows.push(['Incidents that used a given attack technique (for example prompt injection)', '/api/v1/incidents?technique=T0051', 'take the ID from an incident\'s techniques; IDs come from MITRE ATLAS']);
  if (avail.oversea) rows.push(['Rules a China-based company must follow when its AI product serves users abroad', '/api/v1/oversea', 'Chinese only. Add place=eu / kr / vn / ca / co / ny / tx, or biz=saas / tune (fine-tuning open models) / chat (companion chat) / hire (hiring abroad)']);
  if (avail.governance) rows.push(['Recent AI policy, regulatory, and legislative news', '/api/v1/news?type=governance&limit=10']);
  if (avail.safety) rows.push(['Recent model-security incidents and research', '/api/v1/news?type=safety&limit=10']);
  if (avail.agent) rows.push(['Agent security news', '/api/v1/news?type=agent']);
  if (avail.vuln) rows.push(['AI-related vulnerabilities and security incidents', '/api/v1/news?type=vuln']);
  if (avail.whitepaper) rows.push(['AI security white papers, reports, and technical specifications', '/api/v1/news?type=whitepaper']);
  rows.push(['A daily pull of items added since the last run (news or white papers)', '/api/v1/news?type=whitepaper&since={last-run-time}', 'since filters on intake time (added), not publication date (date): white papers are often added days or weeks after publication, so filtering by date will miss them. A date-only value means 00:00 Beijing time that day. type may also be governance or safety']);
  if (avail.governance) rows.push(['News related to a given law', '/api/v1/news?law={id}']);
  if (avail.weekly) rows.push(['Highlights from the past week', '/api/v1/weekly/latest']);
  if (avail.weeklyPdf) rows.push(['Download the weekly brief as a PDF', '/weekly/latest.pdf?lang=en', 'latest issue in English; drop ?lang=en for Chinese; for a specific issue use pdf.zh / pdf.en from /api/v1/weekly. This returns a PDF file, not JSON']);
  if (avail.wish) rows.push(['What visitors have asked the site to add, and what is already done', '/api/v1/wishes?status=done', 'to submit a wish, send the user to ' + base + '/wish']);
  return '# AISecSight · Usage guide for agents\n\n' +
    'AISecSight (' + base + ') gathers global AI-security laws, regulations and standards, penalty clauses, compliance Q&A, a chronology of major AI security incidents since 2023 (what happened, impact, response, and precautions), AI governance news, AI safety news (model and agent security incidents), and a weekly brief. ' +
    'The library currently has ' + nLaws + '. Legal status was reviewed as of ' + (reviewedAt || '—') + ' (if a law\'s own reviewed field is later, use that field).\n\n' +
    'All endpoints below are anonymous and read-only. No API key. Use GET. Responses are JSON (UTF-8).\n\n' +
    '> Guide updated ' + GUIDE_UPDATED + ': every item you cite in an answer or digest (law, compliance Q&A, incident, penalty, news, white paper, weekly brief) must carry its AISecSight link, the `links.page` in the response (`page` for a law referenced inside another object). For news and white papers, `links.page` opens with that item located and highlighted. Put the original link after it. If you read an older version of this guide, or saved it in a prompt or Skill, follow this version.\n\n' +
    'The English guide is ' + base + '/api/v1/agent?lang=en (and the English Skill is ' + base + '/api/v1/skill?lang=en). Without lang, those URLs stay in Chinese.\n\n' +
    '## Choose an endpoint for the question\n\n| What you want | Request |\n|---|---|\n' + rows.map(r => '| ' + r[0] + ' | `' + base + r[1] + '`' + (r[2] ? ' (' + r[2] + ')' : '') + ' |').join('\n') + '\n\n' +
    'Parameters: q is a keyword query (space-separated, all terms must match) and accepts English or Chinese; limit is the maximum number of items. For the full list of endpoints see `' + base + '/api/v1`.\n\n' +
    '## How to answer\n\n' +
    '- Look it up first: law status, effective date, and fine amounts must come from the API, not from memory.\n' +
    '- Use `q` in English or Chinese. For a law\'s English name, prefer the object\'s `en` field. The `name` field is often the official title in the original language.\n' +
    '- Response text (summaries, Q&A answers, incident writeups) may be in Chinese even when the query is English. Translate faithfully for the user; do not invent facts; quote official names and links.\n' +
    '- Keep query-parameter values exactly as documented, including Chinese tokens such as kind and type (州法, 法律, and the others above). Do not invent English substitutes as parameter values.\n' +
    '- Answer the user in the same language they asked in.\n' +
    '- Give dates: the law review date (`reviewed`) or the news publication date (`date`).\n' +
    '- Always link to AISecSight: for every law, Q&A, incident, news item, white paper, or weekly issue you mention, link its name or title to the AISecSight URL in the response: the item\'s `links.page`; for a law nested in another object (`relatedLaws`, `laws`, `related`, a relation\'s `source` / `target`), its `page`; for a weekly issue, `page`. Do not give only the original link, and do not build URLs yourself.\n' +
    '- Then give the original source: for news, name the source (`source`) and add the original URL (`url`); for a law you may add the official text (`officialSources`); for an incident, its primary sources (`sources`). In the rare case there is no AISecSight URL, link to the original.\n' +
    '- Penalty amounts must follow the clauses and quoted official text in `tiers`. Convert foreign currency using `penalty.fx` (also attached to a single-law record, same as `/api/v1/penalties`) and state the FX date.\n' +
    '- In a weekly brief issue, `lead` lists this week\'s top items; each `aiSummary` is a 2–3 sentence AI-generated summary of that item\'s reports, also with `label: "AI生成"` and an `AIGC` object. Say it is AI-generated when you pass it on, and rely on the original reports in `sources` for facts.\n' +
    (avail.weeklyPdf ? '- When the user wants the weekly brief as a PDF: if you can save files, save the PDF as it is and hand it over (use the filename in the response header, or `AISecSight-weekly-DATE.pdf`); if you cannot, give the PDF link to open. Do not typeset your own version.\n' : '') +
    '- Items with `titleOriginal` or `machineTranslated` are machine-translated; for exact wording, rely on the original.\n' +
    '- Vulnerability news items (and the matching weekly lead item) carry `vulnFix`: for each vulnerability, the CVE ID, the CVE record, the vendor advisory link (`advisory`), whether it is known to be exploited (`exploited`, with the CISA KEV date added), and affected ranges and fixed versions per product (`versions`, as given in the CVE record or GitHub Security Advisory). A program takes these from the three primary sources; no AI is involved. Where a range has no `fixed`, rely on the vendor advisory for the fixed version.\n' +
    '- On safety items, `aiBrief` is an AI-generated event summary built from several reports (only events with many sources have one), and `aiRelatedLaws` lists laws from this site\'s library that an AI judged relevant, with a compliance note (empty `laws` means the AI found no directly relevant law). Both carry `label: "AI生成"` (AI-generated) and an `AIGC` object in the GB 45438 Appendix E format. When you pass them on, say they are AI-generated and rely on the original reports in each point\'s `sources` for facts; related laws are for reference only and are not legal advice.\n' +
    '- `mayBeBlockedInChina: true` means the original site may not open in mainland China; when the summary is too short, `aiOutline` gives an AI-written overview in Chinese based on the original article, labeled in the same way.\n' +
    '- Take ids only from API responses; do not guess. If nothing is indexed, say so.\n' +
    '- Close with this reminder: ' + NOTICE_EN + '\n\n' +
    '## Use the API lightly\n\n' +
    '- Responses include an ETag. On later requests, send If-None-Match; you get 304 when nothing has changed.\n' +
    '- News updates about once an hour; the law library updates after a human review; the weekly brief is generated on Mondays.\n' +
    '- At most 60 requests per IP per minute. 429 means wait for Retry-After; do not retry in parallel.\n\n' +
    '## Not provided\n\n' +
    '- Data endpoints for the model and agent leaderboards and expert posts; point the user to the web pages instead (listed in ' + base + '/llms.txt).\n- Full text of news items: only the title, a summary, and a link to the original, whose copyright stays with each source.\n- Writes, push, or MCP.\n';
}

function skillMdEn(base, nLaws, reviewedAt, avail) {
  const host = base.replace(/^https?:\/\//, '');
  const guide = agentGuideEn(base, nLaws, reviewedAt, avail).replace(/^# [^\n]*\n\n/, '');
  return '---\n' +
    'name: aisecsight\n' +
    'description: Look up AISecSight (' + host + ') for global AI security laws and standards, penalty clauses, compliance Q&A, AI governance and safety news, and major AI security incidents. Use when the user asks about AI laws or regulations (for example the EU AI Act, China\'s generative-AI and labeling rules, U.S. federal or state AI laws), compliance duties, effective dates, fines, AI standards (ISO/IEC 42001, NIST AI RMF, GB/T, OWASP Top 10 for LLM), model or agent security incidents, or recent AI regulatory developments.\n' +
    '---\n\n' +
    '# AISecSight · AI security laws and news\n\n' +
    '## When to use this skill\n\n' +
    '- Questions about an AI law or standard: content, status, effective date, duties, or penalties.\n' +
    '- Comparing AI rules across countries or regions, or asking which rules apply to a kind of product (generative AI, deep synthesis, frontier models, agents).\n' +
    '- Recent AI governance, regulatory, or legislative news, or model and agent security incidents.\n\n' +
    'Nothing else to install: send GET requests to the URLs below with whatever web-fetch or HTTP tool you have (for example `curl`).\n\n' +
    guide;
}

/* 最小的 ZIP 写出（只存储、不压缩）：Skill 压缩包只有一个文本文件，用不着压缩库；文件时间固定，内容不变时 ETag 也不变 */
const CRC_T = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) { let c = -1; for (const b of buf) c = CRC_T[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function zipStore(files) {
  const DOS_DATE = ((2026 - 1980) << 9) | (10 << 5) | 28;   // 2026-10-28 00:00
  const locals = [], centrals = []; let off = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);   // 本地文件头
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(DOS_DATE, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);   // 中央目录项
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(DOS_DATE, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data); centrals.push(ch, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

function llmsTxt(base, nLaws, reviewedAt, avail) {
  const feeds = [['AI 安全动态', '/rss/safety.xml', avail.safety], ['AI 治理动态', '/rss/news.xml', avail.governance],['法规复核提醒', '/rss/law-review.xml', true], ['每周要点', '/rss/weekly.xml', avail.weekly], ['AI 安全白皮书（按收录时间）', '/rss/wp.xml', avail.whitepaper]];
  return '# AISecSight\n\n' +
    '> 全球 AI 安全洞察：整理各国 AI 法律法规与标准、处罚条款、合规问答、AI 安全大事记、AI 治理动态、AI 安全动态（大模型与智能体安全事件）和每周要点，给合规、法务和安全团队用。免费，不用注册。\n\n' +
    '法规库目前 ' + nLaws + '，覆盖国际条约、欧盟、中国、美国（联邦/州）、亚太及其他主要法域，法规状态核对至 ' + (reviewedAt || '—') + '。' + NOTICE + '\n\n' +
    '## 给 Agent 的接入方式\n\n全部匿名只读，不需要 API Key。\n\n' +
    '- [给 Agent 的使用说明](' + base + '/api/v1/agent): 按问题列出该请求的地址和回答要求，Agent 读了就能查\n' +
    '- [Agent Skill](' + base + '/api/v1/skill): 开放格式的 SKILL.md，装进支持 Skill 的 Agent 后，遇到 AI 法规与安全问题会自动查询；压缩包见 ' + base + '/api/v1/skill.zip\n' +
    '- [接口索引](' + base + '/api/v1): 全部接口与参数（JSON）\n' +
    endpoints(base, avail).filter(e => !/\/(agent|skill)$/.test(e.url)).map(e => '- [' + e.url.replace(base, '') + '](' + e.url + '): ' + (e.page !== '—' ? '「' + e.page + '」页。' : '') + e.desc + '\n').join('') +
    feeds.filter(f => f[2]).map(f => '- [' + f[0] + ' RSS](' + base + f[1] + ')\n').join('') +
    '- [Agent 接入页](' + base + '/connect): 给人看的接入说明\n\n' +
    '## 网站主要页面\n\n' +
    '- [全球安全洞察（首页）](' + base + '/): 近日 AI 安全热点，以及把法规、问答、大事记、白皮书与动态按真实关联连在一起的安全洞察图谱（电脑版）\n' +
    '- [AI 安全法规与标准库](' + base + '/laws): 全部法规与标准，可按法域、类型、状态筛选；单部法规的网址是 ' + base + '/law/{id}\n' +
    '- [AI 安全法规演进](' + base + '/timeline): 中国、美国、欧盟 AI 法规与标准的里程碑时间线与各年发布 / 修订热力图（可加美国州、中国地方立法）\n' +
    (avail.calendar ? '- [AI 合规日历](' + base + '/calendar): 接下来的生效、适用、截止与报告日期；可订阅到日历，地址 ' + base + '/calendar.ics\n' : '') +
    '- 整表下载（Excel / CSV，英文加 ?lang=en，每行带核对日期和原文链接）：' + [['法规清单', 'laws', true], ['处罚表', 'penalties', avail.penalties !== false], ['大事记', 'incidents', avail.incidents]].filter(x => x[2]).map(x => x[0] + ' ' + base + '/export/' + x[1] + '.xlsx、.csv').join('；') + '\n' +
    (avail.oversea ? '- [出海合规](' + base + '/oversea): 公司在中国、产品给海外用户用，欧盟、韩国、越南和美国各州管不管得到、先做什么、最高罚多少\n' : '') +
    (avail.relations ? '- [AI 安全法规关系](' + base + '/analysis): 法规之间的影响、上下位、冲突、同源关系（按效力层级分栏的关系对照表）\n' : '') +
    (avail.penalties ? '- [处罚条款](' + base + '/penalty): 主要法规的罚则与最高处罚，外币按人民币汇率中间价折算\n' : '') +
    (avail.top10 ? '- [AI 安全十大法规与标准](' + base + '/top10): 重点法规 Top 10 与入选理由\n' : '') +
    (avail.qa ? '- [合规问答](' + base + '/qa): 按国家/地区和法规整理的问答，标注条款出处\n' : '') +
    (avail.incidents ? '- [AI 安全大事记](' + base + '/incidents): 2023 年以来的重大 AI 安全事件，每起有经过、影响、处置与防范要点和一手来源；单起事件的网址是 ' + base + '/incidents/{id}\n' : '') +
    (avail.attacks ? '- [攻击手法地图](' + base + '/attacks): 大事记里的事件逐起对照用了哪些攻击手法、怎么防\n' : '') +
    (avail.mine ? '- [和我有关](' + base + '/mine): 按你用的 AI 工具和关心的地区，列出近 90 天的安全消息与接下来的法规日期\n' : '') +
    (avail.governance ? '- [AI 治理动态](' + base + '/news): 政策、监管、立法、标准动态\n' : '') +
    (avail.safety ? '- [AI 安全动态](' + base + '/safety): 大模型与智能体安全事件、研究与评测\n' : '') +
    (avail.agent ? '- [智能体安全](' + base + '/agent): 打开 AI 安全动态 页并选中「智能体安全」类别\n' : '') +
    (avail.vuln ? '- [漏洞与事件](' + base + '/vuln): 打开 AI 安全动态 页并选中「漏洞与事件」类别\n' : '') +
    (avail.whitepaper ? '- [AI 安全白皮书](' + base + '/wp): 国内外机构的白皮书、研究报告与技术规范\n' : '') +
    (avail.experts ? '- [海外观点](' + base + '/experts): 海外 AI 安全专家公开发表的观点\n' : '') +
    (avail.recboard ? '- [模型安全推荐榜](' + base + '/recboard): 综合安全与防御能力的模型排名，本站算法，方法公开\n' : '') +
    (avail.weekly ? '- [每周要点](' + base + '/weekly): 每周一生成上一周的重点' + (avail.weeklyPdf ? '；最新一期 PDF：' + base + '/weekly/latest.pdf（英文版加 ?lang=en）' : '') + '\n' : '') +
    (avail.health ? '- [源健康](' + base + '/health): 每个信源的抓取情况\n' : '') +
    (avail.wish ? '- [许愿池](' + base + '/wish): 想收录的法规、内容纠错、推荐信源与功能建议，可 +1，做完会标出\n' : '') +
    '- [关于](' + base + '/about): 整理方法与声明\n';
}

/* 英文译文（laws-en.json 读进来的对象）里的状态同一规则换；重复执行不变 */
const ENRAW = new WeakMap();   // 每部英文状态的原文（2026-12-24 写法）：换过日期以后 LAW_STATUS_AT 认不出来，所以每次从原文算
function lawsEnAt(j) {
  const at = LAWS_CACHE.statusAt || (s => s); if (!j || !j.items) return j;
  if (!ENRAW.has(j)) { const raw = {}; for (const k of Object.keys(j.items)) raw[k] = j.items[k] && j.items[k].status; enDate.enWalk(j.items); ENRAW.set(j, raw); }
  const raw = ENRAW.get(j); for (const k of Object.keys(raw)) if (raw[k]) j.items[k].status = enDate.enDates(at(raw[k], Date.now()));
  return j;
}
module.exports = { handle, loadLaws, lawsEnAt, lawStage, activeLawCount, zipStore, VERSION, crc32, urlKey };   // urlKey：安全洞察图谱的动态 id 用同一套（graph.js，2026-12-12）
