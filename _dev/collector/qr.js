'use strict';
/**
 * 二维码（PDF1229，2026-12-29）：每周要点 PDF 页尾用。只做需要的部分：字节模式、纠错 M、版本 3–6（最多 106 字节，够放本站网址），不引依赖。
 * matrix(text) → 二维数组（1 = 黑）；svg(text) → 带 4 格留白的 SVG 文字。太长返回 null。
 */
const V = { 3: { d: [44], e: 26, a: 22 }, 4: { d: [32, 32], e: 18, a: 26 }, 5: { d: [43, 43], e: 24, a: 30 }, 6: { d: [27, 27, 27, 27], e: 16, a: 34 } };
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0;
function ecc(data, n) {   // Reed–Solomon 纠错码
  let g = [1];
  for (let i = 0; i < n; i++) { const h = new Array(g.length + 1).fill(0); g.forEach((c, j) => { h[j] ^= c; h[j + 1] ^= mul(c, EXP[i]); }); g = h; }
  const r = data.concat(new Array(n).fill(0));
  for (let i = 0; i < data.length; i++) { const k = r[i]; if (k) for (let j = 0; j < g.length; j++) r[i + j] ^= mul(g[j], k); }
  return r.slice(data.length);
}
const MASK = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + (c / 3 | 0)) % 2, (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];
function matrix(text) {
  const b = [...Buffer.from(String(text), 'utf8')], ver = [3, 4, 5, 6].find(v => V[v].d.reduce((x, y) => x + y, 0) - 2 >= b.length);
  if (!ver) return null;
  const S = V[ver], cap = S.d.reduce((x, y) => x + y, 0), n = 17 + ver * 4;
  /* 数据：0100 + 8 位长度 + 内容 + 0000，补 EC、11 */
  let bits = '0100' + b.length.toString(2).padStart(8, '0') + b.map(x => x.toString(2).padStart(8, '0')).join('') + '0000';
  const cw = bits.match(/.{8}/g).map(x => parseInt(x, 2)); for (let i = 0; cw.length < cap; i++) cw.push(i % 2 ? 0x11 : 0xec);
  let at = 0; const blocks = S.d.map(k => cw.slice(at, at += k)), ec = blocks.map(x => ecc(x, S.e)), all = [];
  for (let i = 0; i < S.d[0]; i++) blocks.forEach(x => all.push(x[i]));
  for (let i = 0; i < S.e; i++) ec.forEach(x => all.push(x[i]));
  bits = all.map(x => x.toString(2).padStart(8, '0')).join('');
  /* 固定图形 */
  const M = Array.from({ length: n }, () => new Array(n).fill(0)), F = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) { M[r][c] = v ? 1 : 0; F[r][c] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) set(r0 + r, c0 + c, r >= 0 && c >= 0 && r < 7 && c < 7 && (r % 6 === 0 || c % 6 === 0 || (r > 1 && r < 5 && c > 1 && c < 5)));
  for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) set(S.a + r, S.a + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  const fmt = k => {   // 格式信息：纠错 M = 00，掩码 k
    let x = k << 10; for (let i = 14; i >= 10; i--) if (x >> i & 1) x ^= 0x537 << (i - 10);
    const f = ((k << 10) | x) ^ 0x5412, q = i => f >> i & 1;
    for (let i = 0; i < 6; i++) { set(i, 8, q(i)); set(8, 5 - i, q(9 + i)); }
    set(7, 8, q(6)); set(8, 8, q(7)); set(8, 7, q(8));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, q(i));
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, q(i));
    set(n - 8, 8, 1);
  };
  fmt(0);
  const cells = [];
  for (let c = n - 1, up = true; c > 0; c -= 2, up = !up) { if (c === 6) c--; for (let i = 0; i < n; i++) { const r = up ? n - 1 - i : i; for (const x of [c, c - 1]) if (!F[r][x]) cells.push([r, x]); } }
  let best = null;
  for (let k = 0; k < 8; k++) {
    cells.forEach(([r, c], i) => { M[r][c] = (bits[i] === '1' ? 1 : 0) ^ (MASK[k](r, c) === 0 ? 1 : 0); }); fmt(k);
    let p = 0, dark = 0;   // 扣分：同色连排、2×2 同色、黑白比例
    for (let r = 0; r < n; r++) for (const at2 of [i => M[r][i], i => M[i][r]]) { let run = 1; for (let i = 1; i <= n; i++) { if (i < n && at2(i) === at2(i - 1)) run++; else { if (run >= 5) p += run - 2; run = 1; } } }
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { dark += M[r][c]; if (r && c && M[r][c] === M[r - 1][c] && M[r][c] === M[r][c - 1] && M[r][c] === M[r - 1][c - 1]) p += 3; }
    p += Math.floor(Math.abs(dark / n / n - 0.5) * 20) * 10;
    if (!best || p < best.p) best = { p, m: M.map(x => x.slice()) };
  }
  return best.m;
}
function svg(text, color) {
  const m = matrix(text); if (!m) return null;
  const n = m.length; let d = '';
  m.forEach((row, r) => { for (let c = 0; c < n; c++) if (row[c]) { const s = c; while (c + 1 < n && row[c + 1]) c++; d += 'M' + (s + 4) + ' ' + (r + 4) + 'h' + (c - s + 1) + 'v1h-' + (c - s + 1) + 'z'; } });
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 8) + ' ' + (n + 8) + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path fill="' + (color || '#0b1a24') + '" d="' + d + '"/></svg>';
}
module.exports = { matrix, svg };
