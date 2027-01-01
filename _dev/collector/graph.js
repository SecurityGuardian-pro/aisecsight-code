'use strict';
/**
 * 安全洞察图谱的数据与 3D 布局
 * 输出：data/graph.json（节点与关系，结构同设计包 graph-sample-trim-v2.json）、data/graph-layout.json（3D 坐标）。
 * 前端 graph/aisec-graph.min.js 读这两份；服务器生成，部署包不带（deploy/pack.js 排除）。
 *
 * 规则 = 设计包 知识图谱设计需求_2026-12-12/工具/export-graph-sample.js（导出）+ trim-graph-sample-v2.js，写进 meta：
 *   · 内容：法规（页面 LAWS）、合规问答、大事记、白皮书、近 30 天动态（安全动态 + AI 治理，当前 + 往期）、法规近期报道、近 30 天海外观点；
 *   · 精简：内容条目至少有 1 条非归属（belong）关系才放；例外：今日头条、近期热点、上周要点即使没有关系也放，挂在动态类别下；
 *     归属点只留法域 6、主题 6、动态类别 4（不要模型、厂商、专家、白皮书机构、大事记类别）；
 *   · 闪烁（glow，一个点只有一种，优先级 headline > hot > lawChange > weekly）：
 *     headline = 近日看点第 1 条（daily.json hot[0]）；hot = 第 2–5 条；
 *     lawChange = 过去 7 天新收录（LAWS.added），或 LAW_DETAIL 里过去 7 天、已经发生的日期；
 *     weekly = 最新一期每周要点的头条（lead）；
 *     近日看点、每周要点的条目不在图里时，补成动态点挂到它的动态类别下，链接 /safety?item=<原文网址>；
 *   · brief：网站上现成的中文文字（法规 desc、问答 conclusion、大事记简介、白皮书和动态的中文摘要）截到 60 字以内，不用 AI 写的综述；
 *   · 动态的 id = 'news:' + api.js 的 urlKey（与 Agent 接口、页面定位同一套）。
 * 布局：vendor/d3-force-3d.cjs（本地打包，见 _dev/graph-build/build.js）。已有节点沿用上次坐标、固定不动，只给新节点找位置；
 *   同一份数据算两次结果相同（初始位置由 id 哈希决定，模拟用 d3 自带的确定性随机数）。
 * 触发：worker.js 采集进程启动时、dailyRun（近日看点重算后，含 AIHOT 刷新）、链接检查按结果重算近日看点后（dailyLinks）、每周要点生成后调 run()。
 *   输入没变时直接跳过；近日看点和每周要点只看图谱用到的字段（名次、网址、标题、来源、日期、类型、摘要），
 *   只换配图（thumbs.js 回写 img）、只换选中的链接（linkcheck 的 link）、只改 updated 都不算变，不重算。
 *   输入签名记在 state/graph-sig.json，不写进 graph.json：内容没变时 graph.json 不重写（ETag 不变，浏览器缓存照用）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const api = require('./api');

const VERSION = 2;          // 规则改了就加 1（会重新生成 graph.json；布局沿用已有坐标）
const LAYOUT_V = 2;         // 布局算法改了就加 1（会整张重排）。2：2026-12-13 用户验收「星云中间大一些、四周离中心近一些」，各层收紧（最外半径约 386 → 260 以内）、法规间距加大
const DAY = 864e5;
const WINDOW_DAYS = 30;
const LAW_CHANGE_DAYS = 7;
const HOT_N = 5;
const BRIEF_MAX = 60;

const REGION = { intl: '国际 / 多边', cn: '中国', us: '美国', eu: '欧盟', apac: '亚太其他', other: '其他国家' };
const NEWS_GROUP = { gov: '治理与监管', agent: '智能体安全', vuln: '漏洞与事件', model: '模型安全与评估' };
const SAFETY_GROUP = { '越狱与对抗': 'model', '对齐与可控': 'model', '模型安全': 'model', '红队与评估': 'model', '智能体安全': 'agent', '漏洞与事件': 'vuln', '数据隐私': 'vuln' };
const CX_KIND_LV = { '国际文件': 0, '法律': 1, '法规与规章': 2, '政策与行政令': 2, '框架与指南': 3, '标准': 3 };
const TD_PUB = /签署|公布|发布|印发|通过|签发/;
const GLOW_RANK = { headline: 4, hot: 3, lawChange: 2, weekly: 1 };

const bjDay = t => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);   // 北京日期
const ymd = d => String(d || '').slice(0, 10);
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const zh = t => /[一-鿿]/.test(t || '');

/* brief：网站现成文字，截到 60 字以内（优先整句）；没有中文的不给 */
function brief(t) {
  t = String(t || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^原创\S{0,20}\s*\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}\s*(?:北京|上海|广东|浙江|江苏|四川|湖北|香港|天津|山东|福建)?\s*/, '');
  if (!t || !zh(t)) return null;
  if (t.length <= BRIEF_MAX) return t;
  const cut = t.slice(0, BRIEF_MAX), k = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
  if (k >= 24) { const r = cut.slice(0, k + 1); return r.endsWith('；') ? r.slice(0, -1) + '…' : r; }
  const c = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf(' '));
  return (c >= 30 ? cut.slice(0, c) : cut.slice(0, BRIEF_MAX - 1)) + '…';
}

function paths(o) {
  o = o || {};
  const dataDir = o.dataDir || store.DATA_DIR;
  return {
    dataDir,
    pageFile: o.pageFile || path.join(store.ROOT, 'ai-law-explorer.html'),
    digestDir: o.digestDir || path.join(dataDir, 'digest'),
    out: o.outFile || path.join(dataDir, 'graph.json'),
    outLayout: o.layoutFile || path.join(dataDir, 'graph-layout.json'),
    sig: o.sigFile || (o.outFile ? String(o.outFile).replace(/\.json$/, '') + '.sig.json' : path.join(store.STATE_DIR, 'graph-sig.json')),
  };
}
const INPUTS = ['qa-data.json', 'white-paper-data.json', 'experts-data.json', 'ai-news-data.json', 'ai-news-archive.json', 'model-safety-data.json', 'model-safety-archive.json', 'law-news.json', 'penalties.json', 'law-tags.json', 'incidents-en.json', 'laws-en.json', 'daily.json'];

/* 输入签名（都没变就不用重算）：其余输入文件的修改时间 + 页面 + 北京日期 + 规则版本；
   近日看点（daily.json 前 5 条）和最新一期每周要点（lead）只看 hotNode 用到的字段，配图 img、选中的链接 link、updated 不算 */
const HOT_FIELDS = ['url', 'card', 'title', 'titleZh', 'source', 'date', 'type', 'n', 'summaryZh'];
const hotSig = list => crypto.createHash('sha1').update(JSON.stringify((Array.isArray(list) ? list : []).map(it => HOT_FIELDS.map(k => (it && it[k] != null) ? it[k] : null)))).digest('hex').slice(0, 16);
function inputSig(o, now) {
  const P = paths(o);
  const mt = f => { try { return Math.round(fs.statSync(f).mtimeMs); } catch (e) { return 0; } };
  const rd = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
  const parts = INPUTS.filter(f => f !== 'daily.json').map(f => mt(path.join(P.dataDir, f)));
  const daily = rd(path.join(P.dataDir, 'daily.json')), idx = rd(path.join(P.digestDir, 'index.json'));
  const week = idx && Array.isArray(idx.weeks) ? idx.weeks[0] : null, dg = week && week.id ? rd(path.join(P.digestDir, week.id + '.json')) : null;
  parts.push('d' + hotSig(daily && Array.isArray(daily.hot) ? daily.hot.slice(0, HOT_N) : []),
    'w' + (week ? [week.id, week.from, week.to].join(':') : '') + ':' + hotSig(dg && dg.lead), mt(P.pageFile), bjDay(now), 'v' + VERSION, 'l' + LAYOUT_V);   // 布局版本也算进来：只改 LAYOUT_V 时不能当成「输入没变」跳过（2026-12-13）
  return parts.join('|');
}

/* ---------- 1. 生成节点与关系 ---------- */
function build(o) {
  o = o || {};
  const P = paths(o);
  const now = o.now != null ? o.now : Date.now();
  const today = bjDay(now);
  const dayAdd = k => bjDay(Date.parse(today + 'T12:00:00+08:00') + k * DAY);
  const J = (f, def) => { try { return JSON.parse(fs.readFileSync(path.join(P.dataDir, f), 'utf8')); } catch (e) { if (def !== undefined) return def; throw new Error('读不到 ' + f + '：' + (e && e.message)); } };
  const urlKey = api.urlKey;

  const L = api.loadLaws(P.pageFile);
  if (!L || !L.laws || !L.laws.length || L.file !== P.pageFile) throw new Error('页面里读不到法规库：' + P.pageFile);
  const LAWS = L.laws, LAW_DETAIL = L.detail || {}, INCIDENTS = L.incidents || [], RELS = L.rels || [], TOP10 = L.top10 || [];
  const TOP10_RANK = {}; TOP10.forEach((t, i) => { TOP10_RANK[t.id] = i + 1; });
  const pubOf = l => { const ds = (LAW_DETAIL[l.id] || {}).dates || []; return ds.find(x => TD_PUB.test(x.e)) || ds[0]; };
  const lawYear = l => { const p = pubOf(l); const m = String((p && p.d) || '').match(/(?:19|20)\d\d/) || String(l.eff || '').match(/(?:19|20)\d\d/); return m ? +m[0] : null; };
  const lawPubDate = l => { const p = pubOf(l); return p && p.d ? String(p.d) : null; };
  const gone = l => { const m = String(l.status || '').match(/^(已失效|已撤回|已撤销|已废止)/); return m ? m[1] : null; };

  const qa = J('qa-data.json', { items: [] }), wp = J('white-paper-data.json', { items: [] }), ex = J('experts-data.json', { people: {}, items: [] });
  const gov = J('ai-news-data.json', { items: [] }), govA = J('ai-news-archive.json', { items: [] }), saf = J('model-safety-data.json', { items: [] }), safA = J('model-safety-archive.json', { items: [] });
  const lawNews = J('law-news.json', { laws: {} }), pen = J('penalties.json', { laws: [] }), tags = J('law-tags.json', { enum: { topics: {} }, items: {} });
  const daily = J('daily.json', { hot: [] });
  /* 英文首页的图谱（2026-12-25）：en 是英文名，没有就不给，英文图谱里不放这个点；法规另给英文状态 */
  const lawEn = api.lawsEnAt(J('laws-en.json', { items: {} })).items || {}, incEn = require('./endate').incEn(J('incidents-en.json', { items: {} })).items || {};
  const enOf = (...it) => { for (const x of it) { const t = x && (x.titleEn || (x.title && !zh(x.title) ? x.title : '')); if (t) return String(t).slice(0, 160); } return undefined; };
  let week = null, dg = null;
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(P.digestDir, 'index.json'), 'utf8'));
    week = (idx.weeks || [])[0] || null;
    if (week) dg = JSON.parse(fs.readFileSync(path.join(P.digestDir, week.id + '.json'), 'utf8'));
  } catch (e) { week = null; dg = null; }

  const nodes = [], edges = [], byId = new Map(), seenE = new Set();
  const node = n => { if (!byId.has(n.id)) { byId.set(n.id, n); nodes.push(n); } return byId.get(n.id); };
  const edge = (s, t, type, extra) => {
    if (!byId.has(s) || !byId.has(t) || s === t) return false;
    const k = s + '>' + t + '>' + type; if (seenE.has(k)) return false;
    seenE.add(k); edges.push(Object.assign({ s, t, type }, extra || {})); return true;
  };

  /* 归属点：法域、主题、动态类别 */
  Object.entries(REGION).forEach(([k, v]) => node({ id: 'region:' + k, type: 'hub', hub: 'region', label: v, url: '/laws' }));
  Object.entries((tags.enum && tags.enum.topics) || {}).forEach(([k, v]) => node({ id: 'topic:' + k, type: 'hub', hub: 'topic', label: v[0], labelEn: v[1] }));
  Object.entries(NEWS_GROUP).forEach(([k, v]) => node({ id: 'newsgroup:' + k, type: 'hub', hub: 'newsgroup', label: v, url: '/safety?tag=' + k }));

  /* 法规 */
  const penIds = new Set((pen.laws || []).map(x => x.id));
  const shortName = qa.short || {};
  LAWS.forEach(l => {
    node({ id: 'law:' + l.id, type: 'law', label: shortName[l.id] || l.name, full: l.name, en: l.en, statusEn: (lawEn[l.id] || {}).status || undefined, region: REGION[l.group] ? l.group : 'other',
      kind: l.kind, level: l.lv != null ? l.lv : CX_KIND_LV[l.kind], year: lawYear(l), date: lawPubDate(l), status: l.status,
      lapsed: gone(l), top10: TOP10_RANK[l.id] || null, penalty: penIds.has(l.id), url: '/law/' + l.id });
  });
  LAWS.forEach(l => edge('law:' + l.id, 'region:' + (REGION[l.group] ? l.group : 'other'), 'belong'));
  Object.entries(tags.items || {}).forEach(([id, t]) => (t.topics || []).forEach(tp => edge('law:' + id, 'topic:' + ((tp && tp.t) || tp), 'belong')));
  RELS.forEach(r => edge('law:' + r.source, 'law:' + r.target, r.type, { label: r.label, directed: r.type === 'der' || r.type === 'inf' }));

  /* 合规问答 */
  (qa.items || []).forEach(q => {
    node({ id: 'qa:' + q.id, type: 'qa', label: q.q, cat: q.cat, url: '/qa/' + String(q.id).replace(/^q-/, '') });
    (q.laws || (q.law ? [q.law] : [])).forEach(id => edge('qa:' + q.id, 'law:' + id, 'cite'));
  });

  /* 大事记（编号同页面与 seo.incidentIds：日期，同一天多起加 b、c…） */
  const incId = require('./seo').incidentIds(INCIDENTS);   // 有几起自带短编号（如 2024-02），不能自己拼（2026-12-30）
  INCIDENTS.forEach((x, i) => {
    const id = incId[i];
    node({ id: 'inc:' + id, type: 'incident', label: x.t, en: (incEn[id] || {}).t || undefined, date: x.d, year: +String(x.d).slice(0, 4), region: x.reg, cat: x.cat, url: '/incidents/' + id, _b: x.s });
    (x.rel || []).forEach(r => edge('inc:' + id, 'law:' + r, 'about'));
  });

  /* 白皮书 */
  (wp.items || []).forEach(w => {
    const id = 'wp:' + w.url;
    node({ id, type: 'wp', label: w.titleZh || w.title, en: enOf(w), org: w.orgShort || w.org || w.source, date: ymd(w.date), year: +String(w.date).slice(0, 4), pick: w.pick || null,
      url: '/wp?item=' + encodeURIComponent(w.url), _b: w.summaryZh || (zh(w.summary) ? w.summary : '') });
    (w.related || []).forEach(r => edge(id, 'law:' + r, 'ref'));
  });

  /* 动态（安全动态 + AI 治理）：近 30 天，当前列表 + 往期 */
  const groupOf = (kind, it) => kind === 'gov' ? 'gov' : (it.type === '治理与监管' ? 'gov' : SAFETY_GROUP[it.type] || 'model');
  const newsByUrl = new Map(), newsIdx = new Map(), primary = new Set(), alsoAll = new Map();   // alsoAll：另有报道的网址 → 列了它的所有卡片（同一篇报道可能挂在两张卡片下）
  /* 某个网址对应的站内卡片：是卡片本身就只有这张；是「另有报道」就是列了它的每一张（近期报道、观点引用都连过去；闪烁只给第一张，见 hotNode） */
  const cardsOf = k => (!k ? [] : primary.has(k) ? [newsByUrl.get(k)] : (alsoAll.get(k) || []));
  for (const d of [saf, gov, safA, govA]) for (const it of (d.items || [])) { const k = urlKey(it.url); if (k && !newsIdx.has(k)) newsIdx.set(k, it); }
  const ageOf = t => Math.max(0, Math.floor((now - t) / DAY));
  function addNews(kind, it, archived) {
    const t = Date.parse(it.date); if (!(t >= now - WINDOW_DAYS * DAY)) return;
    const key = urlKey(it.url); if (!key || newsByUrl.has(key)) return;
    const id = 'news:' + key, g = groupOf(kind, it);
    if (byId.has(id)) return;
    node({ id, type: 'news', label: it.titleZh || it.title, en: enOf(it), source: it.source, date: ymd(it.date), year: +String(it.date).slice(0, 4),
      age: ageOf(t), group: g, archived: !!archived, reports: 1 + ((it.also || []).length),
      url: (kind === 'gov' && typeof it.inSafety === 'string') ? '/safety?item=' + encodeURIComponent(it.inSafety) : '/safety?item=' + encodeURIComponent(it.url),
      _b: it.summaryZh || (zh(it.summary) ? it.summary : '') });
    newsByUrl.set(key, id); primary.add(key);
    (it.also || []).forEach(a => { const k2 = urlKey(a && a.url); if (!k2) return; if (!newsByUrl.has(k2)) newsByUrl.set(k2, id); const l = alsoAll.get(k2) || []; if (!l.includes(id)) l.push(id); alsoAll.set(k2, l); });
    edge(id, 'newsgroup:' + g, 'belong');
    (it.related || []).forEach(r => edge(id, 'law:' + r, 'news'));
    ((it.aiLaws && it.aiLaws.ids) || []).forEach(r => edge(id, 'law:' + r, 'news', { ai: true }));   // 页面上「相关法规」（DeepSeek 生成，带 AI 生成标识）
  }
  (saf.items || []).forEach(it => addNews('safety', it, false));
  (gov.items || []).forEach(it => addNews('gov', it, false));
  (safA.items || []).forEach(it => addNews('safety', it, true));
  (govA.items || []).forEach(it => addNews('gov', it, true));
  /* 法规详情里的「近期报道」（law-news.json）：能对上站内卡片的连到那张卡片，对不上的单独成点（链到法规页） */
  Object.entries(lawNews.laws || {}).forEach(([lid, arr]) => (arr || []).forEach(it => {
    if (!byId.has('law:' + lid)) return;
    const hits = cardsOf(urlKey(it.url));
    if (hits.length) { hits.forEach(h => edge(h, 'law:' + lid, 'news')); return; }
    const t = Date.parse(it.date); if (!(t >= now - WINDOW_DAYS * DAY)) return;
    const id = 'news:' + urlKey(it.url);
    if (!byId.has(id)) {
      node({ id, type: 'news', label: it.titleZh || it.title, en: enOf(it), source: it.source, date: ymd(it.date), year: +String(it.date).slice(0, 4),
        age: ageOf(t), group: 'gov', lawNews: true, reports: 1, url: '/law/' + lid });
      edge(id, 'newsgroup:gov', 'belong');
    }
    edge(id, 'law:' + lid, 'news');
  }));

  /* 海外观点：近 30 天的观点（专家点不放；观点链到专家页） */
  (ex.items || []).forEach(p => {
    const t = Date.parse(p.date); if (!(t >= now - WINDOW_DAYS * DAY) || !(ex.people || {})[p.who]) return;
    const id = 'post:' + (p.id || p.url);
    node({ id, type: 'post', label: p.titleZh || p.title || String(p.summaryZh || p.summary || '').slice(0, 60), en: enOf(p), who: p.who, channel: p.channel, date: ymd(p.date), year: +String(p.date).slice(0, 4),
      age: ageOf(t), url: '/experts/u/' + encodeURIComponent(p.who) });
    (p.laws || []).forEach(r => edge(id, 'law:' + ((r && r.id) || r), 'say'));
    if (p.incident && p.incident.id) edge(id, 'inc:' + p.incident.id, 'say');
    if (p.ref && p.ref.url) cardsOf(urlKey(p.ref.url)).forEach(h => edge(id, h, 'say'));
    (p.same || []).forEach(s => cardsOf(urlKey((s && s.url) || s)).forEach(h => edge(id, h, 'say')));
  });

  /* ---------- 闪烁名单 ---------- */
  const glow = new Map();   // id -> {kind, note}
  const setGlow = (id, kind, note) => { const g = glow.get(id); if (!g || GLOW_RANK[kind] > GLOW_RANK[g.kind]) glow.set(id, { kind, note }); };
  const groupOfAny = it => { const t = it.type || ''; if (/治理/.test(t)) return 'gov'; if (/智能体/.test(t)) return 'agent'; if (/漏洞|事件|数据隐私/.test(t)) return 'vuln'; if (/模型|越狱|对齐|红队/.test(t)) return 'model'; return 'gov'; };
  const extra = [];
  function hotNode(it, kind, note) {
    if (!it || !it.url) return;
    const k = urlKey(it.card || it.url), k2 = urlKey(it.url);
    const hit = (byId.has('news:' + k) && 'news:' + k) || (byId.has('news:' + k2) && 'news:' + k2) || newsByUrl.get(k) || newsByUrl.get(k2);
    if (hit) { setGlow(hit, kind, note); return; }
    const id = 'news:' + k, src = newsIdx.get(k) || newsIdx.get(k2) || {};
    const date = ymd(it.date || src.date), t = Date.parse(date);
    const n = { id, type: 'news', label: it.titleZh || src.titleZh || it.title || src.title, en: enOf(it, src), source: it.source || src.source, date, year: +date.slice(0, 4) || null,
      age: Number.isFinite(t) ? ageOf(t) : 0, group: groupOfAny(it.type ? it : src), archived: false, reports: it.n || 1,
      url: '/safety?item=' + encodeURIComponent(it.card || it.url), _b: it.summaryZh || src.summaryZh || '' };
    node(n); extra.push(n); newsByUrl.set(k, id);
    edge(id, 'newsgroup:' + n.group, 'belong');
    setGlow(id, kind, note);
  }
  (daily.hot || []).slice(0, HOT_N).forEach((it, i) => hotNode(it, i ? 'hot' : 'headline', i ? '近日看点第 ' + (i + 1) + ' 条' : '今日头条（近日看点第 1 条）'));
  if (dg && week) (dg.lead || []).forEach((it, i) => hotNode(it, 'weekly', '每周要点 ' + String(week.from || '').slice(5) + '–' + String(week.to || '').slice(5) + ' 头条第 ' + (i + 1) + ' 条'));
  const from7 = dayAdd(-LAW_CHANGE_DAYS);
  for (const l of LAWS) {
    const id = 'law:' + l.id;
    if (isDay(l.added) && l.added >= from7 && l.added <= today) setGlow(id, 'lawChange', l.added.slice(5) + ' 新收录');
    for (const x of ((LAW_DETAIL[l.id] || {}).dates || [])) if (isDay(x.d) && x.d >= from7 && x.d <= today) setGlow(id, 'lawChange', x.d.slice(5) + ' ' + String(x.e || '').replace(/<[^>]+>/g, '').slice(0, 30));
  }

  /* ---------- 精简 ---------- */
  const real = new Map();
  for (const e of edges) if (e.type !== 'belong') for (const k of [e.s, e.t]) real.set(k, (real.get(k) || 0) + 1);
  let keep = nodes.filter(n => n.type === 'hub' ? true : (real.get(n.id) || glow.has(n.id)));
  let ids = new Set(keep.map(n => n.id));
  let kept = edges.filter(e => ids.has(e.s) && ids.has(e.t));
  const deg = new Map(); for (const e of kept) for (const k of [e.s, e.t]) deg.set(k, (deg.get(k) || 0) + 1);
  keep = keep.filter(n => deg.get(n.id));   // 没有任何连线的归属点（例如没有法规的主题）不放
  ids = new Set(keep.map(n => n.id));
  kept = kept.filter(e => ids.has(e.s) && ids.has(e.t));

  const lawIdx = new Map(LAWS.map(l => [l.id, l])), qaIdx = new Map((qa.items || []).map(q => [q.id, q]));
  const briefOf = n => {
    if (n.type === 'law') { const l = lawIdx.get(n.id.slice(4)); return brief(l && l.desc); }
    if (n.type === 'qa') { const q = qaIdx.get(n.id.slice(3)); return brief(q && q.conclusion); }
    if (n.type === 'incident' || n.type === 'wp' || n.type === 'news') return brief(n._b);
    return null;
  };
  const outNodes = keep.map(n => {
    const m = Object.assign({}, n);
    m.degree = deg.get(n.id) || 0; m.defaultOn = true;
    const g = glow.get(n.id); if (g) { m.glow = g.kind; m.glowNote = g.note; }
    if (n.type !== 'hub') { const b = briefOf(n); if (b) m.brief = b; }
    delete m._b;
    for (const k of Object.keys(m)) if (m[k] === undefined) delete m[k];
    return m;
  });
  const cnt = (arr, f) => arr.reduce((acc, x) => { const k = f(x); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  const years = outNodes.filter(n => n.type === 'law' && n.year).map(n => n.year);
  return {
    meta: {
      what: 'AISecSight 安全洞察图谱数据：只放和别的内容有真实关系的条目，外加今日头条、近期热点、上周要点。服务器按下面的规则自动生成（_dev/collector/graph.js）。',
      version: VERSION, generated: new Date(now).toISOString(), today,
      window: '动态与观点取近 ' + WINDOW_DAYS + ' 天；全部默认显示',
      urls: 'url 是站内相对地址',
      rule: '内容条目至少有 1 条非 belong 关系才保留；例外：glow 为 headline / hot / weekly 的条目即使没有关系也保留，挂在动态类别（newsgroup）下。归属点保留法域、主题、动态类别；模型、厂商、专家、白皮书机构、大事记类别去掉。全部默认显示。'
        + '一篇报道是某张动态卡片的「另有报道」时，按网站上显示它的那张卡片连线；同一篇报道列在几张卡片下时，每张都连（近日看点、每周要点、法规近期报道、海外观点引用同此）。',
      glow: 'headline = 今日头条（首页近日看点第 1 条）；hot = 近期热点（近日看点第 2–5 条）；lawChange = 法规变更（过去 7 天新收录，或过去 7 天有公布、生效、转化截止等节点；只算已发生的，不算预告）；weekly = 上周要点（最新一期每周要点的头条）。一个点只有一种，优先级 headline > hot > lawChange > weekly。glowNote 是悬停时可显示的一句说明。',
      brief: 'brief = 网站上现成的文字截到 ' + BRIEF_MAX + ' 字以内（法规 desc、问答 conclusion、大事记简介、白皮书和动态的中文摘要），没有中文摘要的不给；不是 AI 另写的。',
      ids: '动态 id = news: + 原文网址的 urlKey（同 Agent 接口：去掉协议、www 与末尾斜杠，保留查询串）；大事记 id 同页面编号；问答 /qa/ 地址去掉 q- 前缀。',
      digestWeek: week ? week.from + '–' + week.to : null, hotUpdated: daily.updated || null,   // 近日看点的生成时间（图谱内容最后一次变化时那份；只有它变了不重写 graph.json）
      trimmedFrom: 'full export',
    },
    types: {
      law: { name: '法规与标准', page: '/law/<id>' }, qa: { name: '合规问答', page: '/qa/<编号>' }, incident: { name: 'AI 安全大事记', page: '/incidents/<编号>' },
      wp: { name: '白皮书', page: '/wp?item=' }, news: { name: '动态（安全动态 + AI 治理）', page: '/safety?item=' }, post: { name: '海外观点（单条）', page: '/experts/u/<id>' },
      hub: { name: '归属点：region 法域 / topic 主题 / newsgroup 动态类别' },
    },
    edgeTypes: {
      der: { name: '上位法→下位法 / 配套', strong: true, directed: true }, inf: { name: '影响 / 借鉴', strong: true, directed: true },
      con: { name: '冲突 / 预占', strong: true }, co: { name: '共同签署', strong: true }, fam: { name: '同源 / 关联', strong: true },
      cite: { name: '问答引用法规', strong: true }, about: { name: '大事记涉及法规', strong: true }, ref: { name: '白皮书关联法规', strong: true },
      news: { name: '动态涉及法规（ai:true = 页面上 DeepSeek 生成的「相关法规」，带 AI 生成标识）', strong: true },
      say: { name: '观点涉及法规 / 大事记 / 动态', strong: true },
      belong: { name: '归属（法规→法域 / 主题，动态→类别），画得很淡', strong: false },
    },
    stats: {
      nodes: outNodes.length, edges: kept.length, nodesByType: cnt(outNodes, n => n.type === 'hub' ? 'hub:' + n.hub : n.type),
      edgesByType: cnt(kept, e => e.type === 'news' && e.ai ? 'news(AI)' : e.type), strongEdges: kept.filter(e => e.type !== 'belong').length,
      glow: cnt(outNodes.filter(n => n.glow), n => n.glow), briefs: outNodes.filter(n => n.brief).length, contentNodes: outNodes.filter(n => n.type !== 'hub').length,
      isolated: outNodes.filter(n => !n.degree).length, lawYears: years.length ? [Math.min(...years), Math.max(...years)] : null, extraNodes: extra.filter(n => ids.has(n.id)).length,
    },
    nodes: outNodes, edges: kept,
  };
}

/* ---------- 2. 3D 布局（同设计包 reference/tools/build-layout.mjs；已有节点沿用上次坐标） ---------- */
function hash(str) { let h = 2166136261 >>> 0; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rand3(id) { let s = hash(id) || 1; const r = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; }; return [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]; }
const deg2rad = d => d * Math.PI / 180;
/* 各层半径（布局 v2，2026-12-13 用户验收「星云中间大一些、四周离中心近一些」）：法规核心 155 以内（法规之间碰撞半径 8.5 → 14，核心不挤）→ 主题约 150（上下 ±30°，原来 ±40°）/ 问答壳 166 →
   大事记 / 白皮书壳 188 / 198 → 四团动态星云中心约 210–214、贴近赤道（±4°，原来 ±8–12°）、团内 5–25。v1 依次是 140 / 180 / 205 / 240 / 262 / 360–370、团内 6–46。
   镜头一直绕竖轴转，转到正面的星云和主题点离赤道越远，越会落到画面上下边，所以都放平一些（镜头拉近后才装得下） */
const LAYER = { ng: [214, 210, 212], ngPhi: [-3, 3, 4, -4], topic: 160, topicPhi: [30, -28], qa: 166, incident: 188, wp: 198, news: 212, post: 214, ngSpread: [5, 20], lawCollide: 14, core: 155 };
const sph = (r, theta, phi) => [r * Math.cos(deg2rad(phi)) * Math.cos(deg2rad(theta)), r * Math.sin(deg2rad(phi)), r * Math.cos(deg2rad(phi)) * Math.sin(deg2rad(theta))];
const REGION_AT = { intl: sph(88, 90, 40), eu: sph(100, 20, 6), cn: sph(104, 160, -4), us: sph(100, 270, 10), apac: sph(92, 215, -32), other: sph(86, 330, -28) };
const NEWSGROUP_AT = { gov: sph(LAYER.ng[0], 120, LAYER.ngPhi[0]), agent: sph(LAYER.ng[1], 30, LAYER.ngPhi[1]), vuln: sph(LAYER.ng[1], 210, LAYER.ngPhi[2]), model: sph(LAYER.ng[2], 300, LAYER.ngPhi[3]) };
const TOPIC_R = LAYER.topic;
const STRONG_LAW = new Set(['der', 'inf', 'con', 'co', 'fam']);
const TICKS = 420;

function layout(g, prev, o) {
  o = o || {};
  const { forceSimulation, forceLink, forceManyBody, forceCollide } = require('./vendor/d3-force-3d.cjs');
  const fresh = !prev || !prev.meta || prev.meta.layoutVersion !== LAYOUT_V || o.fresh;
  const prevPos = fresh ? {} : (prev.pos || {});
  const RADIAL = { qa: LAYER.qa, incident: LAYER.incident, wp: LAYER.wp };
  const nodes = g.nodes.filter(n => n.degree > 0).map(n => ({ id: n.id, type: n.type, hub: n.hub, region: n.region }));
  if (!nodes.some(n => n.hub === 'newsgroup')) { RADIAL.news = LAYER.news; RADIAL.post = LAYER.post + 12; }
  RADIAL.post = RADIAL.post || LAYER.post;   // 没有专家点：观点放在外层壳上
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = g.edges.filter(e => byId.has(e.s) && byId.has(e.t));
  const topics = nodes.filter(n => n.type === 'hub' && n.hub === 'topic');
  const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

  let fixed = 0;
  for (const n of nodes) {
    const j = rand3(n.id);
    let a = null, k = 0;
    if (n.type === 'hub') {
      if (n.hub === 'region') { const r = REGION_AT[n.id.split(':')[1]] || REGION_AT.other; a = r.map(v => v * 1.5); k = 0.5; }
      else if (n.hub === 'topic') { const i = topics.indexOf(n); a = sph(TOPIC_R, i * 60 + 50, i % 2 ? LAYER.topicPhi[0] : LAYER.topicPhi[1]); k = 0.35; }
      else if (n.hub === 'newsgroup') { a = NEWSGROUP_AT[n.id.split(':')[1]] || NEWSGROUP_AT.gov; k = 0.9; }
    } else if (n.type === 'law') { a = REGION_AT[n.region] || REGION_AT.other; k = 0.06; }
    n._anchor = a; n._k = k;
    const base = a || [0, 0, 0], spread = n.type === 'hub' ? 4 : 30;
    n.x = base[0] + j[0] * spread; n.y = base[1] + j[1] * spread; n.z = base[2] + j[2] * spread;
    const p = prevPos[n.id];
    if (p && p.length === 3 && p.every(Number.isFinite)) { n.x = n.fx = p[0]; n.y = n.fy = p[1]; n.z = n.fz = p[2]; n._placed = true; fixed++; }
  }
  /* 没有锚的新内容点：先放在已放好的邻居旁边 */
  const nb = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) { nb.get(e.s).push(e.t); nb.get(e.t).push(e.s); }
  for (let pass = 0; pass < 3; pass++) {
    for (const n of nodes) {
      if (n._anchor || n._placed) continue;
      const ns = nb.get(n.id).map(id => byId.get(id)).filter(m => m._anchor || m._placed);
      if (!ns.length) continue;
      const j = rand3(n.id + '#');
      const c = ns.reduce((acc, m) => add(acc, [m.x, m.y, m.z], 1 / ns.length), [0, 0, 0]);
      n.x = c[0] + j[0] * 14; n.y = c[1] + j[1] * 14; n.z = c[2] + j[2] * 14; n._placed = true;
    }
  }
  const moving = nodes.length - fixed;
  if (moving > 0) {
    const forceAnchor = () => { let ns; const f = alpha => { for (const n of ns) { if (!n._anchor) continue; n.vx += (n._anchor[0] - n.x) * n._k * alpha; n.vy += (n._anchor[1] - n.y) * n._k * alpha; n.vz += (n._anchor[2] - n.z) * n._k * alpha; } }; f.initialize = _ => { ns = _; }; return f; };
    const forceShell = () => { let ns; const f = alpha => { for (const n of ns) { const r0 = RADIAL[n.type]; if (!r0) continue; const r = Math.hypot(n.x, n.y, n.z) || 1, k = (r0 - r) / r * 0.08 * alpha; n.vx += n.x * k; n.vy += n.y * k * 1.4; n.vz += n.z * k; n.vy -= n.y * 0.012 * alpha; } }; f.initialize = _ => { ns = _; }; return f; };
    const forceCore = () => { let ns; const f = alpha => { for (const n of ns) { if (n.type !== 'law') continue; const r = Math.hypot(n.x, n.y, n.z); if (r > LAYER.core) { const k = (LAYER.core - r) / r * 0.3 * alpha; n.vx += n.x * k; n.vy += n.y * k; n.vz += n.z * k; } } }; f.initialize = _ => { ns = _; }; return f; };
    const hubOf = id => byId.get(id).hub, typeOf = id => byId.get(id).type, idOf = x => (x && x.id) || x;
    const links = edges.map(e => ({ source: e.s, target: e.t, type: e.type }));
    const sim = forceSimulation(nodes, 3)
      .force('link', forceLink(links).id(d => d.id)
        .distance(l => {
          if (STRONG_LAW.has(l.type)) return 28;
          if (l.type === 'belong') {
            const h = hubOf(idOf(l.target));
            if (h === 'region') return 46;
            if (h === 'topic') return 60;
            if (h === 'newsgroup') return LAYER.ngSpread[0] + (hash(idOf(l.source)) % 1000) / 1000 * LAYER.ngSpread[1];   // 星云内由密到疏
            if (typeOf(idOf(l.target)) === 'expert') return 7;
            return 14;
          }
          if (l.type === 'cite') return 60;
          if (l.type === 'news') return 120;
          return 50;
        })
        .strength(l => {
          if (STRONG_LAW.has(l.type)) return 0.22;
          if (l.type === 'belong') { const h = hubOf(idOf(l.target)); if (h === 'topic') return 0.012; if (h === 'region') return 0.08; if (h === 'newsgroup') return 0.5; return 0.35; }
          if (l.type === 'news' || l.type === 'say') return 0.015;
          if (l.type === 'cite') return 0.06;
          return 0.05;
        }))
      .force('charge', forceManyBody().strength(n => (n.type === 'law' ? -14 : n.type === 'hub' ? -30 : -5)).distanceMax(90).theta(0.9))
      .force('collide', forceCollide(n => (n.type === 'law' ? LAYER.lawCollide : n.type === 'hub' ? 7 : 2.6)).strength(0.7))
      .force('anchor', forceAnchor())
      .force('shell', forceShell())
      .force('core', forceCore())
      .stop();
    for (let i = 0; i < TICKS; i++) sim.tick();
  }
  const pos = {};
  let maxR = 0;
  for (const n of nodes) {
    if (![n.x, n.y, n.z].every(Number.isFinite)) throw new Error('布局算出了非数字坐标：' + n.id);
    pos[n.id] = [+n.x.toFixed(1) || 0, +n.y.toFixed(1) || 0, +n.z.toFixed(1) || 0];   // -0.04 舍入成 -0，沿用时又成 0：统一成 0（JSON 里本来都写 0；2026-12-13 布局 v2 撞上）
    maxR = Math.max(maxR, Math.hypot(n.x, n.y, n.z));
  }
  return {
    meta: {
      what: 'AISecSight 安全洞察图谱 3D 坐标（服务器生成，_dev/collector/graph.js）',
      algorithm: 'd3-force-3d：结构锚点（法域 / 主题 / 动态类别）+ 关联连线 + 斥力 + 碰撞 + 壳层约束，' + TICKS + ' 次迭代；初始位置由 id 哈希决定，同一数据得到同一形状；已有节点沿用上次坐标、固定不动，只给新节点找位置',
      layoutVersion: LAYOUT_V, source: g.meta && g.meta.generated, nodes: nodes.length, kept: fixed, placed: moving, maxRadius: +maxR.toFixed(1),
    },
    pos,
  };
}

/* ---------- 3. 生成并写文件 ---------- */
const sameData = (a, b) => { if (!a || !b) return false; const strip = g => JSON.stringify(Object.assign({}, g, { meta: Object.assign({}, g.meta, { generated: null, inputSig: null, hotUpdated: null }) })); return strip(a) === strip(b); };
function run(o) {
  o = o || {};
  const P = paths(o);
  const now = o.now != null ? o.now : Date.now();
  const sig = inputSig(o, now);
  const old = store.readJSON(P.out, null), oldLayout = store.readJSON(P.outLayout, null), oldSig = store.readJSON(P.sig, null);
  if (!o.force && old && oldLayout && oldSig && oldSig.inputSig === sig) return { skipped: true, nodes: old.stats && old.stats.nodes };
  const g = build(Object.assign({}, o, { now }));
  const dataChanged = !sameData(g, old);
  const ids = g.nodes.filter(n => n.degree > 0).map(n => n.id).sort().join('\n');
  const oldIds = oldLayout && oldLayout.pos ? Object.keys(oldLayout.pos).sort().join('\n') : null;
  let lay = oldLayout, layoutChanged = false;
  if (!oldLayout || ids !== oldIds || !oldLayout.meta || oldLayout.meta.layoutVersion !== LAYOUT_V) {
    lay = layout(g, oldLayout);
    layoutChanged = true;
  }
  if (dataChanged) store.writeJSON(P.out, g, false);              // 内容没变：graph.json 不动（ETag 不变）
  if (layoutChanged) store.writeJSON(P.outLayout, lay, false);
  store.writeJSON(P.sig, { inputSig: sig, at: new Date(now).toISOString() }, false);   // 记下这次的输入签名，下次直接跳过
  return { skipped: false, changed: dataChanged, layoutChanged, nodes: g.stats.nodes, edges: g.stats.edges, glow: g.stats.glow, placed: layoutChanged ? lay.meta.placed : 0 };
}

module.exports = { build, layout, run, brief, inputSig, VERSION, LAYOUT_V, BRIEF_MAX, HOT_N };

/* 手动重算：node _dev/collector/graph.js [--force]（服务器上排查用；平时由 worker 自动调用） */
if (require.main === module) {
  const r = run({ force: process.argv.includes('--force') });
  console.log(JSON.stringify(r));
}
