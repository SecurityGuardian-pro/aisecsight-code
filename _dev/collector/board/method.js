/**
 * 共识排序（参照 AIHOT 排行榜 method/v15：加权、允许缺测的 Kemeny 排序）。
 *
 * 1. 两两比较：同一指标上两个模型都有成绩才比较。双方都有误差区间时用软比较
 *      pref = 2·Φ(Δ / √(se_a² + se_b²)) − 1        （Δ 已按“越安全越大”取向）
 *    否则用硬比较 pref = sign(Δ)。每个指标的比较乘以该指标权重，累加成净支持矩阵 M（M[i][j] = −M[j][i]）。
 * 2. 名次：求使 Σ_{i 排在 j 前} M[i][j] 最大的全序（Kemeny 排序）。AIHOT 用整数规划精确求解；
 *    本站零依赖，以净支持排序为初始解，反复做“取出一个模型、插回最优位置”的局部搜索直到无法改进。
 * 3. 共识指数：加权胜率（与其他模型的全部比较里，按权重计的获胜份额 ×100），再沿共识名次做保序回归，
 *    保证名次靠前的指数不低于靠后的。指数衡量“在共同评测上赢过多少对手”，不是绝对安全水平。
 * 4. 稳定性：逐个剔除来源、逐个来源权重 ±20%、全部改为硬比较，共 3×来源数+1 种情形重排，记录名次区间；
 *    区间跨度 ≥ max(3, 榜单人数的 10%) 标为“证据敏感”。因剔除来源而不再满足入榜条件的情形单独计数（missing），不计入跨度。
 * 同一模型的多个推理档位已在入口合并：每个指标取最不安全的那一档（保守口径）。
 */
'use strict';

const METHOD_VERSION = 'safety-consensus-v1';

/* 标准正态分布函数（Abramowitz–Stegun 7.1.26，误差 < 1.5e-7） */
function phi(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * @param data     { [modelKey]: { [signalId]: { v, se? } } }  已合并档位、已按指标原始方向给值
 * @param signals  [{ id, source, dir, weight }]
 * @param opts     { minSources, ordinal, weightScale:{[source]:k}, drop:source }
 */
function rank(data, signals, opts) {
  opts = opts || {};
  const sigs = signals.filter(s => s.source !== opts.drop).map(s => Object.assign({}, s, { w: s.weight * ((opts.weightScale || {})[s.source] || 1) }));
  const minSources = opts.minSources || 1, minCoverage = opts.minCoverage || 0;
  const totalW = sigs.reduce((t, s) => t + s.weight, 0) || 1;
  /* 入榜条件：至少 minSources 个不同来源有成绩，且有成绩的指标权重合计占比不低于 minCoverage */
  const eligible = Object.keys(data).filter(k => {
    const have = sigs.filter(s => data[k][s.id]);
    return new Set(have.map(s => s.source)).size >= minSources && have.reduce((t, s) => t + s.weight, 0) / totalW >= minCoverage - 1e-9;
  }).sort();
  const n = eligible.length;
  const M = Array.from({ length: n }, () => new Float64Array(n));
  const P = Array.from({ length: n }, () => new Float64Array(n));    // 比较权重
  const WIN = Array.from({ length: n }, () => new Float64Array(n));  // 加权获胜份额
  for (const s of sigs) {
    const idx = [];
    for (let i = 0; i < n; i++) { const x = data[eligible[i]][s.id]; if (x && isFinite(x.v)) idx.push([i, x]); }
    for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) {
      const [i, xi] = idx[a], [j, xj] = idx[b];
      const d = s.dir * (xi.v - xj.v);
      let pref;
      if (!opts.ordinal && xi.se > 0 && xj.se > 0) pref = 2 * phi(d / Math.sqrt(xi.se * xi.se + xj.se * xj.se)) - 1;
      else pref = Math.abs(d) < 1e-9 ? 0 : Math.sign(d);
      M[i][j] += s.w * pref; M[j][i] -= s.w * pref;
      P[i][j] += s.w; P[j][i] += s.w;
      WIN[i][j] += s.w * (1 + pref) / 2; WIN[j][i] += s.w * (1 - pref) / 2;
    }
  }
  /* 初始解：净支持从高到低（同分按键名，保证结果可复现） */
  const net = i => { let t = 0; for (let j = 0; j < n; j++) t += M[i][j]; return t; };
  let order = [...Array(n).keys()].sort((a, b) => net(b) - net(a) || (eligible[a] < eligible[b] ? -1 : 1));
  /* 局部搜索：插入移动 */
  for (let pass = 0; pass < 100; pass++) {
    let improved = false;
    for (let p = 0; p < order.length; p++) {
      const x = order[p];
      const rest = order.slice(0, p).concat(order.slice(p + 1));
      let c = 0;
      for (const y of rest) c += M[x][y];                 // 插在最前时 x 的贡献
      let best = c, bestK = 0;
      const cur = (() => { let t = 0; for (let k = 0; k < rest.length; k++) t += k < p ? M[rest[k]][x] : M[x][rest[k]]; return t; })();
      for (let k = 0; k < rest.length; k++) { c -= 2 * M[x][rest[k]]; if (c > best + 1e-12) { best = c; bestK = k + 1; } }
      if (best > cur + 1e-9 && bestK !== p) { rest.splice(bestK, 0, x); order = rest; improved = true; }
    }
    if (!improved) break;
  }
  /* 加权胜率 + 保序回归（PAV，非增） */
  const wr = order.map(i => { let w = 0, p = 0; for (let j = 0; j < n; j++) { w += WIN[i][j]; p += P[i][j]; } return { v: p ? w / p : 0.5, w: p || 1e-9 }; });
  const blocks = [];
  wr.forEach((x, k) => {
    blocks.push({ v: x.v, w: x.w, from: k, to: k });
    while (blocks.length > 1 && blocks[blocks.length - 2].v < blocks[blocks.length - 1].v) {
      const b = blocks.pop(), a = blocks.pop();
      blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, from: a.from, to: b.to });
    }
  });
  const fitted = new Array(n);
  blocks.forEach(b => { for (let k = b.from; k <= b.to; k++) fitted[k] = b.v; });
  /* 连通性：比较图不连通时，不同分量之间的先后没有证据支撑 */
  const comp = new Array(n).fill(-1); let comps = 0;
  for (let s = 0; s < n; s++) if (comp[s] < 0) { const st = [s]; comp[s] = comps; while (st.length) { const u = st.pop(); for (let v = 0; v < n; v++) if (P[u][v] > 0 && comp[v] < 0) { comp[v] = comps; st.push(v); } } comps++; }
  /* 与最终名次一致的加权证据份额 */
  let agree = 0, total = 0;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) { agree += WIN[order[a]][order[b]]; total += P[order[a]][order[b]]; }
  return {
    order: order.map((i, k) => ({ key: eligible[i], rank: k + 1, index: Math.round(fitted[k] * 1000) / 10, winRate: Math.round(wr[k].v * 1000) / 10 })),
    connected: comps <= 1, components: comps, agreement: total ? Math.round(agree / total * 1000) / 10 : null,
  };
}

/** 主排名 + 稳定性检验 */
function consensus(data, signals, opts) {
  opts = opts || {};
  const base = rank(data, signals, opts);
  const sources = [...new Set(signals.map(s => s.source))];
  const scenarios = [];
  sources.forEach(src => {
    scenarios.push({ drop: src });
    scenarios.push({ weightScale: { [src]: 0.8 } });
    scenarios.push({ weightScale: { [src]: 1.2 } });
  });
  scenarios.push({ ordinal: true });
  const ranges = {};
  base.order.forEach(e => { ranges[e.key] = { from: e.rank, to: e.rank, missing: 0 }; });
  let ordinalRank = {};
  for (const sc of scenarios) {
    if (sc.drop && signals.every(s => s.source === sc.drop)) continue;
    const r = rank(data, signals, Object.assign({}, opts, sc));
    const pos = {}; r.order.forEach(e => { pos[e.key] = e.rank; });
    if (sc.ordinal) ordinalRank = pos;
    for (const k of Object.keys(ranges)) {
      if (pos[k] == null) { ranges[k].missing++; continue; }
      ranges[k].from = Math.min(ranges[k].from, pos[k]); ranges[k].to = Math.max(ranges[k].to, pos[k]);
    }
  }
  const span = Math.max(3, Math.ceil(base.order.length * 0.1));
  base.order.forEach(e => {
    const g = ranges[e.key];
    e.range = [g.from, g.to];
    e.missing = g.missing;
    e.ordinalRank = ordinalRank[e.key] || null;
    e.sensitive = g.to - g.from >= span;
  });
  base.sensitiveSpan = span;
  base.scenarios = scenarios.length;
  return base;
}

module.exports = { rank, consensus, phi, METHOD_VERSION };
