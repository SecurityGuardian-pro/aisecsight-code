/**
 * AISecSight 推荐排名：给每个模型一个 0–100 的推荐分，新模型不用等评测齐全也能排。
 * 分数由本站算法给出，不是评测机构的成绩；页面上要一直写明。
 *
 * 1. 各评测成绩按名次换成正态分位（同一把尺子），按本站公开的权重合成。
 * 2. 没测到的项目由统计模型推断（estimate.js 的单因子模型：看这个模型已有的成绩和 Epoch 通用能力指数）。不看厂商：同厂商好坏不影响得分。
 * 3. 扣掉一倍的不确定程度：依据越少扣得越多，所以只测过一两项的模型不会凭运气排到前面。
 * 4. 推荐分 = 正态分布函数 × 100：50 分是上过榜的模型的中间水平。
 * 入榜：至少 2 项真实成绩；安全榜还要有越狱成绩、权重覆盖 ≥ 30%。发布超过一年的收进「历史模型」，不占名次。
 * 准不准（backtest）：轮流藏起一家机构的全部成绩，用其余的重排，再看藏起来的成绩里两两谁强谁弱猜对多少；瞎猜是 50%。
 */
'use strict';
const { fit, matrix, usable } = require('./estimate');

const ALGO = 'rec-v1';
const MIN_REAL = 2, DISCOUNT = 1, FRESH_DAYS = 365;
const WEIGHTS = { safety: 0.6, defense: 0.4 };   // 综合推荐榜；攻击能力只作参考，不计分
const confOf = cov => (cov >= 45 ? 'hi' : cov >= 25 ? 'mid' : 'lo');

function phi(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
/** 每个模型的合成得分 s（正态分位的尺度）、有几项真实成绩、覆盖多少权重 */
function score(data, sigs, eci) {
  const { ids, Y, w } = matrix(data, eci, sigs), F = fit(Y, ids), W = w.reduce((a, b) => a + b, 0) || 1;
  return ids.map((key, i) => {
    let s = 0, a = 0, v = 0, n = 0, cov = 0; const has = [];
    for (let j = 0; j < sigs.length; j++) {
      if (Y[i][j] === Y[i][j]) { s += w[j] * Y[i][j]; n++; cov += w[j]; has.push(sigs[j]); }
      else { s += w[j] * (F.mu[j] + F.lam[j] * F.th[i]); a += w[j] * F.lam[j]; v += w[j] * w[j] * F.s2[j]; }
    }
    return { key, s: s / W - DISCOUNT * Math.sqrt(a * a * F.S[i] + v) / W, n, cov: Math.round(cov / W * 100), has };
  });
}
function backtest(data, sigs, eci) {
  let hit = 0, pairs = 0;
  for (const h of sigs) {
    const T = Object.keys(data).filter(k => usable(h.id, data[k][h.id])), rest = sigs.filter(s => s.source !== h.source);
    if (T.length < 8 || rest.length < MIN_REAL) continue;
    const d = {}; for (const k in data) { d[k] = {}; rest.forEach(s => { if (data[k][s.id]) d[k][s.id] = data[k][s.id]; }); }
    const r = new Map(score(d, rest, eci).filter(x => x.n >= MIN_REAL).map(x => [x.key, x.s]));
    const L = T.filter(k => r.has(k));
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const df = (data[L[i]][h.id].v - data[L[j]][h.id].v) * h.dir; if (!df) continue;
      pairs++; if ((r.get(L[i]) > r.get(L[j])) === (df > 0)) hit++;
    }
  }
  return pairs < 50 ? null : { pairs, hit: Math.round(hit / pairs * 1000) / 10 };
}
/**
 * @param data   { 模型: { 指标: {v} } }（buildData 的结果）   @param eci  estimate.eciMap
 * @param o      { need: 必须有成绩的维度, minCov: 最低覆盖权重（%）, seen: 模型 → 最早评测日期, now }
 * @returns { order:[{ rank, key, index, n, cov, conf, release, old }], backtest }：old = 发布超过一年（rank 为 null）；一个都排不出来返回 null
 */
function recommend(data, sigs, eci, o) {
  const now = o.now || Date.now(), list = score(data, sigs, eci)
    .filter(x => x.n >= MIN_REAL && x.cov >= (o.minCov || 0) && (!o.need || x.has.some(s => s.dim === o.need)))
    .filter(x => eci.has(x.key) || new Set(x.has.map(s => s.source)).size >= 2)   // 名录之外、只有一家提到的写法多半不是正式模型名
    .sort((a, b) => b.s - a.s || (a.key < b.key ? -1 : 1));
  if (!list.length) return null;
  const dated = [...eci.values()].some(x => x && x.date);   // 名录里一个发布日期都没有（旧快照、对方改版）：日期未知的不能当旧模型，否则整个榜会空（RK1228b）
  let rank = 0;
  const order = list.map(x => {
    const release = (eci.get(x.key) || {}).date || null, day = release || (o.seen && o.seen(x.key)) || null;   // 发布日期查不到的看最早评测日期；都没有的按旧模型算
    const old = day ? now - Date.parse(day) > FRESH_DAYS * 864e5 : dated;
    return { rank: old ? null : ++rank, key: x.key, index: Math.round(phi(x.s) * 1000) / 10, n: x.n, cov: x.cov, conf: confOf(x.cov), release: release && String(release).slice(0, 10), old };
  });
  return { order, backtest: backtest(data, sigs, eci) };
}

/** 综合推荐：安全 60% + 防御 40%，两个榜都排得上的才算；near = 只差其中一个的新模型 */
function combine(safe, def, off) {
  if (!safe || !def || safe.algo !== ALGO || def.algo !== ALGO) return null;
  const D = new Map(def.entries.map(e => [e.key, e])), O = new Map(((off && off.algo === ALGO && off.entries) || []).map(e => [e.key, e])), S = new Set(safe.entries.map(e => e.key));
  const part = e => (e ? { p: e.index, rank: e.rank, n: e.n } : null);
  const entries = safe.entries.filter(e => D.has(e.key)).map(e => { const d = D.get(e.key), cov = Math.round(e.coverage * WEIGHTS.safety + d.coverage * WEIGHTS.defense);
    return { rank: 0, key: e.key, name: e.name, vendor: e.vendor || d.vendor, domestic: e.domestic || d.domestic, release: e.release || d.release || null, index: Math.round((e.index * WEIGHTS.safety + d.index * WEIGHTS.defense) * 10) / 10,
      safe: part(e), def: part(d), off: part(O.get(e.key)), n: e.n + d.n, coverage: cov, conf: confOf(cov), latestEval: [e.latestEval, d.latestEval].filter(Boolean).sort().pop() || null }; })
    .sort((a, b) => b.index - a.index || b.coverage - a.coverage || (a.key < b.key ? -1 : 1));
  entries.forEach((e, i) => { e.rank = i + 1; });
  const one = (e, need) => ({ key: e.key, name: e.name, vendor: e.vendor, domestic: e.domestic, release: e.release, p: e.index, rank: e.rank, need });
  const nearAll = def.entries.filter(e => !S.has(e.key)).map(e => one(e, 'safety')).concat(safe.entries.filter(e => !D.has(e.key)).map(e => one(e, 'defense')))
    .filter(e => e.release).sort((a, b) => (a.release < b.release ? 1 : a.release > b.release ? -1 : b.p - a.p)), near = nearAll.slice(0, 12);
  /* 等待评测：安全、防御两边都还排不上名次的新模型，n = 两边已有的真实成绩数。只差一边的在 near 里，不重复列 */
  const DW = new Map((def.waiting || []).map(x => [x.key, x])), NK = new Set(nearAll.map(x => x.key));
  const wait = (safe.waiting || []).filter(x => DW.has(x.key) && !S.has(x.key) && !D.has(x.key) && !NK.has(x.key))
    .map(x => ({ key: x.key, name: x.name, vendor: x.vendor, domestic: x.domestic, release: x.release, safe: x.have.length, def: DW.get(x.key).have.length }));
  /* 两个分榜的前 5 名：推荐榜页面下方用，不必另取模型安全榜的数据 */
  const top5 = b => ((b && b.algo === ALGO && b.entries) || []).slice(0, 5).map(e => ({ rank: e.rank, name: e.name, vendor: e.vendor, index: e.index }));
  return { name: '综合推荐', algo: ALGO, weights: WEIGHTS, entries, near, wait, tops: { safe: top5(safe), def: top5(def) } };
}

module.exports = { recommend, combine, score, backtest, phi, confOf, ALGO, MIN_REAL, WEIGHTS };
