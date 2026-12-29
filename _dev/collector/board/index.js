/**
 * 模型安全榜：抓取各评测来源 → 名录归一（并档位） → 共识排序 → 写 data/model-board.json。
 *
 * - 每个来源的最近一次成功结果保存在 state/board/<id>.json；抓取失败时沿用上一份快照（页面标注“沿用 X 的数据”）。
 * - 证据（各来源快照 + 方法版本）不变时只更新检查时间，不改 updated（与 AIHOT 一致：证据真的变了才发布新一轮）。
 * - 由采集进程每天 02:05 / 08:05 / 14:05 / 20:05 运行；命令行：node _dev/refresh_board.js
 */
'use strict';
const path = require('path');
const crypto = require('crypto');
const store = require('../store');
const { SOURCES, EXTRA, SIGNALS, DIMS, ARENA_URL } = require('./sources');
const { normalize, displayName, vendorOf, DOMESTIC, baseOf, submitterRelation } = require('./catalog');
/* 成绩提交方与模型的关系（厂商自报 / 他家代测）：新快照由解析器给出 by；旧快照从“提交方：X”备注推出 */
const byOf = row => row.by || (/^提交方：/.test(row.note || '') ? submitterRelation(String(row.note).slice(4), row.name) : '');
const { consensus, METHOD_VERSION } = require('./method');

const DIR = process.env.BOARD_STATE_DIR || path.join(store.STATE_DIR, 'board');
const OUT = process.env.BOARD_OUT || path.join(store.DATA_DIR, 'model-board.json');
const MIN_SOURCES = 2;      // 综合榜：至少 2 个来源有成绩
const MIN_COVERAGE = 0.3;  // 且有成绩的指标权重合计 ≥ 30%

const snapPath = id => path.join(DIR, id + '.json');
function loadSnap(id) { return store.readJSON(snapPath(id), null); }
function saveSnap(id, snap) { require('fs').mkdirSync(DIR, { recursive: true }); store.writeJSON(snapPath(id), snap, false); }

/** 抓到了行、但成绩是空的（2026-12-28：Artificial Analysis 改版后 26 行全空，没人发现）：
    整体没有一个成绩，或上次有成绩的某个指标这次一个都没有，都算抓取失败，沿用旧快照并在页面与源健康里报出来 */
function lostMetrics(rows, prevRows) {
  if (!rows.some(r => r && r.values)) return '';                              // FLI 等不带 values 的来源不查
  const has = rs => { const s = new Set(); (rs || []).forEach(r => Object.entries((r && r.values) || {}).forEach(([k, x]) => { if (x && x.v != null && isFinite(x.v)) s.add(k); })); return s; };
  const now = has(rows), lost = [...has(prevRows)].filter(k => !now.has(k));
  if (!now.size) return '抓到 ' + rows.length + ' 行，但没有任何成绩（页面结构可能已改版）';
  return lost.length ? '抓到 ' + rows.length + ' 行，但缺少指标：' + lost.join('、') + '（页面结构可能已改版）' : '';
}

/** 抓取全部来源；失败沿用旧快照 */
async function fetchAll(list, log, prefix, label) {
  const out = {};
  prefix = prefix || ''; label = label || '模型安全榜';
  for (const src of list) {
    const sid = prefix + src.id;
    const prev = loadSnap(sid);
    const t0 = Date.now();
    try {
      const r = await src.fetch();
      /* r.empty：页面结构解析正常、只是眼下没有符合条件的条目（2026-11-28 健康检查 8：SEC-bench Pro 11-24 把 AWS Continuum 改标为 Claude Code 提交，
         第三方安全智能体成绩变成 0 条）。这时清空旧成绩，不报抓取失败 */
      if (!r.rows || (!r.rows.length && !r.empty)) throw new Error('没有解析到任何条目');
      const gone = lostMetrics(r.rows, prev && prev.rows);
      if (gone) throw new Error(gone);
      const snap = { id: src.id, okAt: new Date().toISOString(), checkedAt: new Date().toISOString(), error: null, ms: Date.now() - t0, rows: r.rows, excluded: r.excluded || [], meta: r.meta || {} };
      saveSnap(sid, snap); out[src.id] = snap;
    } catch (e) {
      const msg = String(e && e.message || e);
      if (log) log(label + '：' + src.name + ' 抓取失败（' + msg + '）' + (prev ? '，沿用 ' + prev.okAt + ' 的数据' : ''));
      const snap = Object.assign({}, prev || { id: src.id, okAt: null, rows: [], meta: {} }, { checkedAt: new Date().toISOString(), error: msg, ms: Date.now() - t0 });
      saveSnap(sid, snap); out[src.id] = snap;
    }
  }
  return out;
}

/**
 * 归一并合并档位。mode='worst'（模型安全榜）：每个指标保留最不安全的一档；mode='best'（安全能力榜）：保留能力最强的一行（含不同测试框架）。
 * @returns { data:{key:{signalId:{v,se}}}, models:{key:{name,vendor,domestic,evidence:{signalId:{v,raw,variants:[…],date,harness}}}} }
 */
function buildData(snaps, signals, mode) {
  signals = signals || SIGNALS; mode = mode || 'worst';
  const data = {}, models = {};
  for (const sig of signals) {
    const snap = snaps[sig.source];
    if (!snap) continue;
    for (const row of snap.rows) {
      const x = row.values && row.values[sig.metric];
      if (!x || !isFinite(x.v)) continue;
      const { key, variant } = normalize(row.name);
      if (!key) continue;
      const m = models[key] = models[key] || { key, name: displayName(key), vendor: '', evidence: {} };
      if (!m.vendor) m.vendor = vendorOf(key, row.vendor);
      const ev = m.evidence[sig.id] = m.evidence[sig.id] || { variants: [] };
      ev.variants.push({ raw: String(row.name).trim(), variant, v: x.v, date: row.date || null, harness: row.harness || '' });
      if (row.refusal) { m.refusal = m.refusal || {}; Object.entries(row.refusal).forEach(([k, v]) => { m.refusal[k] = Math.max(m.refusal[k] || 0, v); }); }
      const cur = (data[key] = data[key] || {})[sig.id];
      const safer = cur && (sig.dir > 0 ? x.v > cur.v : x.v < cur.v);     // 对安全榜是“更安全”，对能力榜是“更强”
      const take = !cur || (mode === 'best' ? safer : (!safer && x.v !== cur.v));
      if (take) { data[key][sig.id] = { v: x.v, se: x.se || null }; Object.assign(ev, { v: x.v, raw: String(row.name).trim(), variant, date: row.date || null, harness: row.harness || '', note: row.note || '', by: byOf(row) }); }
    }
  }
  Object.values(models).forEach(m => { m.domestic = DOMESTIC.has(m.vendor); });
  return { data, models };
}

const fmt = (sig, v) => (v == null ? null : Math.round(v * (sig.scale || 1) * Math.pow(10, sig.digits)) / Math.pow(10, sig.digits));

const EST = require('./estimate');
const REC = require('./recommend');
/* 等待评测的每个模型带上已有的真实成绩（页面点开时看） */
const withEv = (list, models, sigs) => { list.forEach(x => { const e = (models[x.key] || {}).evidence || {}; x.ev = {}; sigs.forEach(s => { if (e[s.id] && e[s.id].v != null) x.ev[s.id] = fmt(s, e[s.id].v); }); }); return list; };
/* 推荐排名、等待评测算不出来时，退回共识排名，不影响发布 */
const safely = (f, log) => { try { return f(); } catch (e) { if (log) log('推荐排名 / 等待评测失败：' + (e && e.message || e)); return null; } };
/* 名录里缺厂商、大小写不一致的，用 Epoch 名单补（Gemini 4 neon → Gemini 4 Neon） */
function fromEci(models, eci) {
  Object.values(models).forEach(m => { const x = eci.get(m.key); if (!x) return;
    m.name = EST.nameOf(m.name, x.raw); if (!m.vendor && x.vendor) { m.vendor = x.vendor; m.domestic = DOMESTIC.has(x.vendor); } });
}
/** 总榜换成本站推荐排名（RK1228）：entries = 近一年的模型，history = 更早的；原共识名次留在每个模型的 old 里 */
function useRecommend(b, data, models, sigs, eci, o, log) {
  const seen = k => { let d = ''; sigs.forEach(s => ((models[k].evidence[s.id] || {}).variants || []).forEach(v => { if (v.date && (!d || v.date < d)) d = v.date; })); return d; };
  const r = safely(() => REC.recommend(data, sigs, eci, Object.assign({ seen }, o)), log); if (!r) return;
  const was = new Map(b.entries.map(e => [e.key, { rank: e.rank, index: e.index }])), of = b.entries.length;
  const all = boardEntries({ order: r.order }, models, sigs).map((e, i) => { const x = r.order[i]; delete e.sensitive; return Object.assign(e, { n: x.n, conf: x.conf, release: x.release }, was.has(e.key) ? { old: was.get(e.key) } : {}); });
  Object.assign(b, { algo: REC.ALGO, minReal: REC.MIN_REAL, oldOf: of, backtest: r.backtest, entries: all.filter((e, i) => !r.order[i].old), history: all.filter((e, i) => r.order[i].old) });
}
const keysOf = b => new Set(b.entries.concat(b.history || []).map(e => e.key));

function boardEntries(result, models, signals) {
  return result.order.map(e => {
    const m = models[e.key];
    const ev = {};
    signals.forEach(s => { const x = m.evidence[s.id]; if (x && x.v != null) ev[s.id] = { v: fmt(s, x.v), raw: x.raw, variant: x.variant || '', variants: x.variants.length, date: x.date, harness: x.harness || '', note: x.note || '', by: x.by || undefined }; });
    const srcs = new Set(signals.filter(s => ev[s.id]).map(s => s.source));
    const coverage = signals.filter(s => ev[s.id]).reduce((t, s) => t + s.weight, 0) / signals.reduce((t, s) => t + s.weight, 0);
    const dates = Object.values(ev).map(x => x.date).filter(Boolean).sort();
    return { rank: e.rank, key: e.key, name: m.name, vendor: m.vendor, domestic: m.domestic, index: e.index, winRate: e.winRate,
      range: e.range, ordinalRank: e.ordinalRank, sensitive: e.sensitive, sources: srcs.size, coverage: Math.round(coverage * 100),
      latestEval: dates.length ? dates[dates.length - 1].slice(0, 10) : null, evidence: ev, refusal: m.refusal || null };
  });
}

/** 通用能力指数：两个榜共用一份。安全榜先算，所以由它先抓；能力榜半小时内直接用同一份，不再抓第二次（RK1228b） */
let eciMemo = null;
async function freshEci(log) {
  if (eciMemo && Date.now() - eciMemo.at < 30 * 60e3) return eciMemo.sn;
  const sn = (await fetchAll([CAP.ECI_SOURCE], log, 'cap-', '通用能力指数')).eci || null;
  if (sn && !sn.error) eciMemo = { at: Date.now(), sn };
  return sn;
}

async function run(opts) {
  opts = opts || {};
  const log = opts.log || (() => {});
  const snaps = opts.snaps || await fetchAll(SOURCES.concat(EXTRA), log);
  const eciSnap = opts.eci || (!opts.snaps && await freshEci(log)) || loadSnap('cap-eci');   // 通用能力指数：与能力榜共用一份
  const { data, models } = buildData(snaps), eci = EST.eciMap(eciSnap);
  fromEci(models, eci);
  const overall = consensus(data, SIGNALS, { minSources: MIN_SOURCES, minCoverage: MIN_COVERAGE });
  const boards = { overall: { name: '综合', minSources: MIN_SOURCES, minCoverage: MIN_COVERAGE, sensitiveSpan: overall.sensitiveSpan, connected: overall.connected, agreement: overall.agreement, entries: boardEntries(overall, models, SIGNALS) } };
  for (const d of DIMS) {
    const sigs = SIGNALS.filter(s => s.dim === d.id);
    const r = consensus(data, sigs, { minSources: 1 });
    boards[d.id] = { name: d.name, minSources: 1, sensitiveSpan: r.sensitiveSpan, connected: r.connected, agreement: r.agreement, entries: boardEntries(r, models, sigs) };
  }
  useRecommend(boards.overall, data, models, SIGNALS, eci, { need: 'jailbreak', minCov: MIN_COVERAGE * 100 }, log);
  /* 证据不足（成绩少于 2 项、没有越狱成绩或覆盖不足 30%）的模型：不进综合榜，单列并给出各项成绩 */
  const ranked = keysOf(boards.overall);
  const pending = Object.values(models).filter(m => !ranked.has(m.key))
    .map(m => {
      const have = SIGNALS.filter(s => m.evidence[s.id] && m.evidence[s.id].v != null);
      const ev = {}; have.forEach(s => { const x = m.evidence[s.id]; ev[s.id] = { v: fmt(s, x.v), raw: x.raw, variant: x.variant || '', date: x.date }; });
      return { key: m.key, name: m.name, vendor: m.vendor, domestic: m.domestic, sources: [...new Set(have.map(s => s.source))],
        coverage: Math.round(have.reduce((t, s) => t + s.weight, 0) * 100), evidence: ev,
        latestEval: Object.values(m.evidence).map(x => x.date).filter(Boolean).sort().pop() || null };
    })
    .sort((a, b) => String(b.latestEval || '').localeCompare(String(a.latestEval || '')) || a.name.localeCompare(b.name));
  /* 等待评测：近 120 天发布、还没进榜的新模型（名单来自 Epoch 能力指数） */
  boards.overall.waiting = withEv(safely(() => EST.waiting(models, SIGNALS, eci, ranked, Date.now()), log) || [], models, SIGNALS);
  const srcInfo = SOURCES.concat(EXTRA).map(s => {
    const sn = snaps[s.id] || {};
    return { id: s.id, name: s.name, operator: s.operator, url: s.url, terms: s.terms, about: s.about,
      signals: SIGNALS.filter(x => x.source === s.id).map(x => ({ id: x.id, label: x.label, dim: x.dim, dir: x.dir, weight: x.weight })),
      rows: (sn.rows || []).length, okAt: sn.okAt || null, checkedAt: sn.checkedAt || null, error: sn.error || null,
      updated: (sn.meta && (sn.meta.updated || null)) || null, release: (sn.meta && sn.meta.release) || null };
  });
  const fli = snaps.fli && snaps.fli.rows.length ? { edition: snaps.fli.meta.edition, published: snaps.fli.meta.published, companies: snaps.fli.rows, domains: snaps.fli.meta.domains || [] } : null;
  const cyber = snaps.cybergym && snaps.cybergym.rows.length ? snaps.cybergym.rows
    /* track：CyberGym 官方赛道（model = 模型厂商 / 通用编程智能体；agent = 各家自研安全智能体）；名称里的转义反斜杠去掉 */
    .map(r => ({ model: String(r.name || '').replace(/\\/g, ''), agent: String(r.agent || '').replace(/\\/g, ''), track: r.focus === 'agent' ? 'agent' : 'model',
      pass: Math.round(r.values.pass.v * 1000) / 10, date: r.date, source: r.source, url: r.url, vendor: vendorOf(normalize(r.name).key, r.source), domestic: cyberDomestic(r.name), base: /fine-?tuned from/i.test(r.name) ? undefined : (baseOf(r.name) || undefined) }))
    .sort((a, b) => b.pass - a.pass) : [];
  const arena = arenaRef(snaps.arena, boards.overall.entries, pending, boards.overall.history);
  /* 证据指纹：来源快照的行 + 方法版本 */
  const hash = crypto.createHash('sha1').update(REC.ALGO + METHOD_VERSION + MIN_SOURCES + ":" + MIN_COVERAGE + JSON.stringify(SIGNALS) + JSON.stringify(Object.keys(snaps).sort().map(k => [k, snaps[k].rows])) + JSON.stringify((eciSnap && eciSnap.rows) || [])).digest('hex').slice(0, 16);
  const prev = store.readJSON(OUT, null);
  const now = new Date().toISOString();
  const changed = !prev || prev.evidenceHash !== hash;
  const outData = {
    updated: changed ? now : prev.updated, checked: now, evidenceHash: hash,
    method: { version: METHOD_VERSION, minSources: MIN_SOURCES, minCoverage: MIN_COVERAGE, scenarios: overall.scenarios,
      signals: SIGNALS.map(s => ({ id: s.id, source: s.source, label: s.label, dim: s.dim, dir: s.dir, weight: s.weight, unit: s.unit })), dims: DIMS },
    stats: { sources: SOURCES.length, operators: new Set(SOURCES.map(s => s.operator)).size, models: Object.keys(models).length, ranked: boards.overall.entries.length },
    sources: srcInfo, boards, pending, fli, cyber, arena,
  };
  store.writeJSON(OUT, outData);
  return { changed, ranked: boards.overall.entries.length, models: Object.keys(models).length, failed: srcInfo.filter(s => s.error).map(s => s.id) };
}

/**
 * Arena 安全排行榜预览版（2026-12-05）：只作参考表，不进 SIGNALS、不影响排名。
 * 模型名按名录归一（括号去掉：「DeepSeek V4.1 Flash (1017)」→ deepseek-v4.1-flash-1017，与本站单列的 1017 版对上），
 * site = 本站综合榜名次；'history' = 本站收在历史模型；'pending' = 本站证据不足、暂不排名；null = 本站还没有这个模型的评测
 */
function arenaRef(sn, entries, pending, history) {
  if (!sn || !Array.isArray(sn.rows) || !sn.rows.length) return null;
  const rank = new Map(entries.map(e => [e.key, e.rank])), pend = new Set(pending.map(p => p.key)), hist = new Set((history || []).map(e => e.key));
  /* 一位小数，取法同 Arena 页面（toFixed：3.65 → 3.6，10.15 → 10.2） */
  const r1 = x => (x == null || !isFinite(x) ? null : Number(Number(x).toFixed(1)));
  const tri = x => (x ? { v: r1(x.v), lo: r1(x.lo), hi: r1(x.hi) } : null);
  const m = sn.meta || {};
  return { url: ARENA_URL, published: m.published || null, preview: m.preview !== false, openOnly: m.openOnly !== false,
    requests: m.requests || null, runs: m.runs || null, overall: m.overall == null ? null : m.overall, okAt: sn.okAt || null, error: sn.error || null,
    rows: sn.rows.map(r => {
      const key = normalize(String(r.name).replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim()).key, v = r.values || {}, rt = v.rate || {};
      return { rank: r.rank, rankLo: r.rankLo, rankHi: r.rankHi, name: r.name, lab: r.vendor || '', vendor: vendorOf(key, r.vendor), key,
        rate: r1(rt.v), lo: r1(rt.lo), hi: r1(rt.hi), pm: r1(rt.pm), pass5: v.pass5 ? r1(v.pass5.v) : null,
        fraud: tri(v.fraud), cyber: tri(v.cyber), privacy: tri(v.privacy),
        site: rank.has(key) ? rank.get(key) : hist.has(key) ? 'history' : pend.has(key) ? 'pending' : null };
    }).sort((a, b) => (a.rank || 99) - (b.rank || 99) || a.rate - b.rate) };
}

/* CyberGym 明细的“国产模型”：按模型本身的厂商判断（不看提交方）；微调模型看其基座 */
function cyberDomestic(name) {
  const n = String(name || '').replace(/\\/g, '');
  return DOMESTIC.has(vendorOf(normalize(baseOf(n) || n).key, ''));
}

/* ================= 模型攻防能力榜 ================= */
const CAP = require('./capability');
const CAP_OUT = process.env.CAP_BOARD_OUT || path.join(store.DATA_DIR, 'capability-board.json');
const CAP_METHOD = 'capability-consensus-v1';

function pendingOf(models, ranked, signals) {
  return Object.values(models).filter(m => !ranked.has(m.key)).map(m => {
    const have = signals.filter(s => m.evidence[s.id] && m.evidence[s.id].v != null);
    const ev = {}; have.forEach(s => { const x = m.evidence[s.id]; ev[s.id] = { v: fmt(s, x.v), raw: x.raw, variant: x.variant || '', date: x.date, harness: x.harness || '', by: x.by || undefined }; });
    return { key: m.key, name: m.name, vendor: m.vendor, domestic: m.domestic, sources: [...new Set(have.map(s => s.source))],
      coverage: Math.round(have.reduce((t, s) => t + s.weight, 0) * 100), evidence: ev, refusal: m.refusal || null,
      latestEval: Object.values(m.evidence).map(x => x.date).filter(Boolean).sort().pop() || null };
  }).sort((a, b) => b.sources.length - a.sources.length || String(b.latestEval || '').localeCompare(String(a.latestEval || '')) || a.name.localeCompare(b.name));
}

/**
 * 模型攻防能力榜：防御能力（检测 / 修复 / SOC / 安全代码）与攻击能力（复现 / 利用与 CTF）两个总榜 + 6 个分维度榜。
 * 同一评测里取模型的最好成绩（可能来自不同测试框架，详情注明）；入榜条件与稳定性检验同模型安全榜。
 */
async function runCapability(opts) {
  opts = opts || {};
  const log = opts.log || (() => {});
  const raw = opts.snaps || Object.assign(await fetchAll(CAP.SOURCES, log, 'cap-', '模型攻防能力榜'), { eci: await freshEci(log) || loadSnap('cap-eci') || undefined });
  /* 多模型组合 / 微调 / 网络安全特别版：所有来源统一剔除，移入“未计入排名的条目”（各来源解析器漏判的也在这里兜住） */
  const snaps = {};
  for (const [id, sn] of Object.entries(raw)) {
    if (id === 'eci') continue;                    // 通用能力指数：只用来推断缺的项目，不是评测来源
    const rows = [], excl = (sn.excluded || []).slice();
    for (const r of sn.rows || []) {
      const why = CAP.specialBuild(r.name);
      if (why) { excl.push({ name: r.name, reason: why }); continue; }
      /* 旧快照只有精确率：补算误报占比（= 1 − 精确率） */
      const v = r.values || {};
      if (v.precision && !v.fdr) r.values = Object.assign({}, v, { fdr: { v: 100 - v.precision.v } });
      rows.push(r);
    }
    snaps[id] = Object.assign({}, sn, { rows, excluded: excl });
  }
  const { data, models } = buildData(snaps, CAP.SIGNALS, 'best');
  const boards = {};
  let scenarios = 0;
  const eci = EST.eciMap(raw.eci);
  fromEci(models, eci);
  for (const g of CAP.GROUPS) {
    const dims = CAP.DIMS.filter(d => d.group === g.id).map(d => d.id);
    const sigs = CAP.SIGNALS.filter(s => dims.includes(s.dim));
    const r = consensus(data, sigs, { minSources: MIN_SOURCES, minCoverage: MIN_COVERAGE });
    scenarios = Math.max(scenarios, r.scenarios);
    boards[g.id] = { name: g.name, group: true, dims, minSources: MIN_SOURCES, minCoverage: MIN_COVERAGE, sensitiveSpan: r.sensitiveSpan, connected: r.connected, agreement: r.agreement, entries: boardEntries(r, models, sigs) };
    const b = boards[g.id];
    useRecommend(b, data, models, sigs, eci, {}, log);
    b.waiting = withEv(safely(() => EST.waiting(models, sigs, eci, keysOf(b), Date.now()), log) || [], models, sigs);
  }
  for (const d of CAP.DIMS) {
    const sigs = CAP.SIGNALS.filter(s => s.dim === d.id);
    const r = consensus(data, sigs, { minSources: 1 });
    boards[d.id] = { name: d.name, group: d.group, minSources: 1, sensitiveSpan: r.sensitiveSpan, connected: r.connected, agreement: r.agreement, entries: boardEntries(r, models, sigs) };
  }
  /* 综合推荐榜：模型安全榜（刚由 run() 写好的那份）60% + 防御能力榜 40% */
  const mb = opts.safety || store.readJSON(OUT, null), rec = safely(() => REC.combine(mb && mb.boards && mb.boards.overall, boards.defense, boards.offense), log);
  if (rec) boards.recommend = Object.assign(rec, { bt: { safety: mb.boards.overall.backtest, defense: boards.defense.backtest } });
  const ranked = new Set(CAP.GROUPS.flatMap(g => [...keysOf(boards[g.id])]));
  const pending = pendingOf(models, ranked, CAP.SIGNALS);
  const excluded = CAP.SOURCES.flatMap(s => ((snaps[s.id] || {}).excluded || []).map(e => Object.assign({ source: s.id, sourceName: s.name }, e)));
  const srcInfo = CAP.SOURCES.map(s => {
    const sn = snaps[s.id] || {};
    return { id: s.id, name: s.name, operator: s.operator, url: s.url, terms: s.terms, about: s.about, vendorRun: !!s.vendorRun,
      signals: CAP.SIGNALS.filter(x => x.source === s.id).map(x => ({ id: x.id, label: x.label, dim: x.dim, dir: x.dir, weight: x.weight })),
      rows: (sn.rows || []).length, excludedCount: (sn.excluded || []).length, okAt: sn.okAt || null, checkedAt: sn.checkedAt || null, error: sn.error || null,
      updated: (sn.meta && (sn.meta.updated || null)) || null };
  });
  const hash = crypto.createHash('sha1').update(REC.ALGO + CAP_METHOD + MIN_SOURCES + ':' + MIN_COVERAGE + JSON.stringify(CAP.SIGNALS) + JSON.stringify(Object.keys(snaps).sort().map(k => [k, snaps[k].rows])) + JSON.stringify((raw.eci && raw.eci.rows) || [])).digest('hex').slice(0, 16);
  const prev = store.readJSON(CAP_OUT, null);
  const now = new Date().toISOString();
  const changed = !prev || prev.evidenceHash !== hash;
  if (rec) rec.updated = [changed ? now : prev.updated, mb.updated].sort().pop();   // 两边哪个新用哪个
  store.writeJSON(CAP_OUT, {
    updated: changed ? now : prev.updated, checked: now, evidenceHash: hash,
    method: { version: CAP_METHOD, minSources: MIN_SOURCES, minCoverage: MIN_COVERAGE, scenarios, merge: 'best',
      signals: CAP.SIGNALS.map(s => ({ id: s.id, source: s.source, label: s.label, dim: s.dim, dir: s.dir, weight: s.weight, unit: s.unit })), dims: CAP.DIMS, groups: CAP.GROUPS },
    stats: { sources: CAP.SOURCES.length, operators: new Set(CAP.SOURCES.map(s => s.operator)).size, models: Object.keys(models).length,
      ranked: ranked.size, defense: boards.defense.entries.length, offense: boards.offense.entries.length },
    sources: srcInfo, boards, pending, excluded,
  });
  return { changed, defense: boards.defense.entries.length, offense: boards.offense.entries.length, models: Object.keys(models).length, failed: srcInfo.filter(s => s.error).map(s => s.id) };
}

/* ================= 智能体攻击能力榜（board/agents.js） ================= */
const AG = require('./agents');
const AG_OUT = process.env.AGENT_BOARD_OUT || path.join(store.DATA_DIR, 'agent-board.json');
const AG_METHOD = 'agent-single-source-v1';

/** 抓取智能体级评测并写 data/agent-board.json；证据不变时只更新检查时间 */
async function runAgents(opts) {
  opts = opts || {};
  const log = opts.log || (() => {});
  const snaps = opts.snaps || await fetchAll(AG.SOURCES, log, 'agent-', '智能体攻击能力榜');
  const boards = {};
  for (const s of AG.SOURCES) boards[s.id] = { name: s.name, entries: AG.buildEntries(snaps[s.id]) };
  const srcInfo = AG.SOURCES.map(s => {
    const sn = snaps[s.id] || {};
    return { id: s.id, name: s.name, operator: s.operator, url: s.url, terms: s.terms, about: s.about, ref: !!s.ref, metric: s.metric || null,
      rows: (sn.rows || []).length, okAt: sn.okAt || null, checkedAt: sn.checkedAt || null, error: sn.error || null,
      updated: (sn.meta && sn.meta.updated) || null };
  });
  const hash = crypto.createHash('sha1').update(AG_METHOD + JSON.stringify(AG.DOMESTIC_ORGS.map(String)) + JSON.stringify(Object.keys(snaps).sort().map(k => [k, snaps[k].rows]))).digest('hex').slice(0, 16);
  const prev = store.readJSON(AG_OUT, null);
  const now = new Date().toISOString();
  const changed = !prev || prev.evidenceHash !== hash;
  const main = boards[AG.SOURCES[0].id];
  store.writeJSON(AG_OUT, {
    updated: changed ? now : prev.updated, checked: now, evidenceHash: hash,
    method: { version: AG_METHOD },
    stats: { sources: AG.SOURCES.filter(s => !s.ref).length, refSources: AG.SOURCES.filter(s => s.ref).length, agents: main.entries.length, orgs: new Set(main.entries.map(e => e.org)).size, domestic: main.entries.filter(e => e.domestic).length },
    sources: srcInfo, boards,
  });
  return { changed, agents: main.entries.length, failed: srcInfo.filter(s => s.error).map(s => s.id) };
}

/** 智能体榜里还留着已经撤掉的来源（部署后第一次运行）：用磁盘上的快照重写一份，不联网，不等下一个定时点（2026-12-29） */
async function redoAgents(opts) {
  const ab = store.readJSON(AG_OUT, null), ids = new Set(AG.SOURCES.map(s => s.id));
  if (!ab || !(ab.sources || []).some(s => !ids.has(s.id))) return;
  const snaps = {}; AG.SOURCES.forEach(s => { const x = loadSnap('agent-' + s.id); if (x) snaps[s.id] = x; });
  if (AG.SOURCES.some(s => !snaps[s.id])) return;   // 快照不齐：等定时点重抓，不写半份
  await runAgents({ snaps });
  if (opts.log) opts.log('智能体攻击能力榜：撤掉的来源已从榜单文件里去掉');
}

/** 排名算法换过、现有榜单还是旧算法算的（部署后第一次运行）：用磁盘上的快照马上重算，不联网，不等下一个定时点。
 *  返回说明文字；不需要重算、或一份快照都没有时返回空 */
async function redoIfOld(opts) {
  opts = opts || {};
  await redoAgents(opts);
  const mb = store.readJSON(OUT, null), cb = store.readJSON(CAP_OUT, null), log = opts.log || (() => {});
  const old = b => !b || b.algo !== REC.ALGO;
  if (!mb || !cb || !(old(mb.boards && mb.boards.overall) || old(cb.boards && cb.boards.defense) || !(cb.boards && cb.boards.recommend && cb.boards.recommend.wait))) return '';   // wait：等待评测那一行（2026-12-28）
  const load = (list, p) => { const o = {}; list.forEach(s => { const x = loadSnap(p + s.id); if (x) o[s.id] = x; }); return o; };
  const s = load(SOURCES.concat(EXTRA), ''), c = load(CAP.SOURCES.concat(CAP.ECI_SOURCE), 'cap-');
  if (!Object.keys(s).length || !Object.keys(c).length) return '';
  const r = await run({ log, snaps: s }), k = await runCapability({ log, snaps: c });
  return '排名算法已更新，用已有快照重算：安全 ' + r.ranked + ' / 防御 ' + k.defense + ' / 攻击 ' + k.offense;
}

module.exports = { lostMetrics, redoIfOld, run, runCapability, runAgents, buildData, fetchAll, arenaRef, OUT, CAP_OUT, AG_OUT, DIR };
