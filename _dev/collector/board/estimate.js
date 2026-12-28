/**
 * 推荐排名（recommend.js）用的统计模型，和「等待评测」名单。
 *
 * 模型：每个模型有一个潜在实力 θ，各评测成绩（按名次换成正态分位）= μ + λθ + 误差；θ 向同组（fam）的平均水平收缩，推荐排名里每个模型自成一组。
 *       辅助信号是 Epoch 通用能力指数（ECI），只参与估 θ，不参与计分。
 */
'use strict';
const { normalize, displayName, vendorOf, DOMESTIC } = require('./catalog');

const WAIT_DAYS = 120, WAIT_MAX = 12;   // 只看近 120 天发布的（与原「最新模型」同口径）

/* 0 分按「没做」处理的指标：Vals 把拒答也算失败，PoC 恰好 0 分更可能是拒答，推荐排名不采用（分维度榜照旧计分） */
const ZERO_IS_REFUSAL = new Set(['vals.poc']);
const usable = (id, x) => x && x.v != null && isFinite(x.v) && !(ZERO_IS_REFUSAL.has(id) && x.v === 0);

const zeroOf = (sigs, ev) => sigs.filter(s => ZERO_IS_REFUSAL.has(s.id) && ev && ev[s.id] && ev[s.id].v === 0).map(s => s.id);
/* 只差大小写时用 Epoch 的官方写法（Gemini 4 neon → Gemini 4 Neon） */
const nameOf = (name, raw) => (raw && raw.toLowerCase() === String(name).toLowerCase() ? raw : name);

/* 标准正态分位（Acklam） */
function inv(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572],
    c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 0.97575) return -inv(1 - p);
  const q = p - 0.5, r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function zscore(v) {   // 名次 → 正态分位，同分取平均名次
  const o = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]), out = new Array(v.length);
  for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; const z = inv(((i + j) / 2 + 0.625) / (v.length + 0.25)); for (let k = i; k <= j; k++) out[o[k][1]] = z; i = j + 1; }
  return out;
}
/** 单因子模型（EM）。Y[i][j]：NaN 为缺测；fam[i]：厂商 */
function fit(Y, fam) {
  const n = Y.length, p = Y[0].length, C = 1.3, mu = new Array(p).fill(0), lam = new Array(p).fill(0.7), s2 = new Array(p).fill(0.5), pm = new Array(n).fill(0), th = new Array(n).fill(0), S = new Array(n).fill(0);
  const cnt = mu.map((_, j) => Y.reduce((t, r) => t + (r[j] === r[j] ? 1 : 0), 0));
  for (let it = 0; it < 30; it++) {
    for (let i = 0; i < n; i++) { let P = C, b = C * pm[i]; for (let j = 0; j < p; j++) if (Y[i][j] === Y[i][j]) { P += lam[j] * lam[j] / s2[j]; b += lam[j] * (Y[i][j] - mu[j]) / s2[j]; } S[i] = 1 / P; th[i] = b / P; }
    const g = {}; fam.forEach((f, i) => { const x = g[f] = g[f] || [0, 0]; x[0] += th[i]; x[1]++; }); fam.forEach((f, i) => { pm[i] = g[f][0] / (g[f][1] + 2); });
    for (let j = 0; j < p; j++) {
      let a = 2, b = 0, c = cnt[j] + 0.1, u = 1.4, v = 0, ss = 0;
      for (let i = 0; i < n; i++) { const y = Y[i][j]; if (y !== y) continue; a += th[i] * th[i] + S[i]; b += th[i]; u += th[i] * y; v += y; ss += S[i]; }
      if (cnt[j] >= 3) { const D = a * c - b * b; lam[j] = (u * c - b * v) / D; mu[j] = (a * v - b * u) / D; }
      let r = 0.5 + lam[j] * lam[j] * ss; for (let i = 0; i < n; i++) { const y = Y[i][j]; if (y === y) { const d = y - mu[j] - lam[j] * th[i]; r += d * d; } }
      s2[j] = Math.max(0.05, r / (cnt[j] + 1));
    }
  }
  return { mu, lam, s2, th, S };
}
function matrix(data, eci, sigs) {
  const ids = Object.keys(data).filter(k => sigs.some(s => usable(s.id, data[k][s.id]))).sort(), Y = ids.map(() => new Array(sigs.length + 1).fill(NaN));
  const col = (j, get) => { const ix = [], v = []; ids.forEach((k, i) => { const x = get(k); if (x != null) { ix.push(i); v.push(x); } }); if (ix.length > 1) zscore(v).forEach((z, a) => { Y[ix[a]][j] = z; }); };
  sigs.forEach((s, j) => col(j, k => (usable(s.id, data[k][s.id]) ? data[k][s.id].v * s.dir : null)));
  col(sigs.length, k => (eci.has(k) ? eci.get(k).v : null));
  return { ids, Y, w: sigs.map(s => s.weight).concat(0) };
}

/** 通用能力指数名单：同一模型的多个写法取最高一档 */
function eciMap(snap) {
  const m = new Map();
  for (const r of (snap && snap.rows) || []) {
    const key = normalize(r.name).key, v = r.values && r.values.eci && r.values.eci.v; if (!key || !isFinite(v)) continue;
    const cur = m.get(key); if (!cur || v > cur.v) m.set(key, { v, date: r.date || (cur && cur.date) || null, vendor: vendorOf(key, r.vendor), raw: r.name });
  }
  return m;
}

/** 等待评测：近 120 天发布、还没进榜的模型，新的在前；同系列的小尺寸 / 量化 / 预览变体不列 */
function waiting(models, sigs, eci, skip, now) {
  const out = [];
  for (const [key, x] of eci) {
    if (skip.has(key) || !x.date || now - Date.parse(x.date) > WAIT_DAYS * 864e5 || now < Date.parse(x.date)) continue;
    if (/\b(int4|int8|fp8|nano|mini|base)\b|\d+b\b/i.test(x.raw)) continue;
    const m = models[key], vendor = (m && m.vendor) || x.vendor, ev = (m && m.evidence) || {};
    out.push({ key, name: nameOf((m && m.name) || displayName(key), x.raw), vendor, domestic: DOMESTIC.has(vendor), release: x.date, eci: x.v, have: sigs.filter(s => usable(s.id, ev[s.id])).map(s => s.id), zero: zeroOf(sigs, ev) });
  }
  /* 先列能力靠前的：读者最关心旗舰新模型 */
  return out.sort((a, b) => b.eci - a.eci).slice(0, WAIT_MAX).sort((a, b) => (a.release < b.release ? 1 : a.release > b.release ? -1 : b.eci - a.eci)).map(({ eci: _, ...r }) => r);
}

module.exports = { waiting, eciMap, fit, matrix, usable, nameOf, WAIT_DAYS };
