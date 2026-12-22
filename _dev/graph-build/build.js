/**
 * 安全洞察图谱：本地打包（2026-12-12）。服务器上不用 npm install，打好的文件随部署包上传。
 *
 * 准备（只需一次）：在本目录或任意站外目录装好依赖（版本见本目录 package.json：three 0.160.1、d3-force-3d 3.0.5、esbuild 0.24.0）
 *   cd _dev/graph-build && npm install            （node_modules 不进部署包；也可以装在站外目录，用 --modules 指过去）
 * 打包：
 *   node _dev/graph-build/build.js [--modules <含 node_modules 的目录>]
 * 产出：
 *   graph/aisec-graph.min.js      图谱模块 + three（esbuild iife，全局名 AisecGraph，es2019，压缩）
 *   graph/aisec-graph.css         样式（从 graph/src/ 原样复制）
 *   graph/LICENSE-three.txt       three.js 的 MIT 许可
 *   _dev/collector/vendor/d3-force-3d.cjs   服务器算布局用（d3-force-3d 及其依赖打成一个 CommonJS 文件）
 *   _dev/collector/vendor/LICENSE-<库名>.txt 各库许可
 * 同一份源文件、同一版本依赖 → 同样的输出（esbuild 输出是确定的）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const ai = process.argv.indexOf('--modules');
const MOD_BASE = path.resolve(ai > 0 ? process.argv[ai + 1] : __dirname);
const NM = path.join(MOD_BASE, 'node_modules');
if (!fs.existsSync(path.join(NM, 'esbuild'))) { console.error('找不到 ' + NM + '\\esbuild：先 npm install，或用 --modules 指向装好依赖的目录'); process.exit(1); }
const esbuild = require(path.join(NM, 'esbuild'));
const want = require('./package.json').dependencies;
const ver = (name) => require(path.join(NM, name, 'package.json')).version;
for (const name of Object.keys(want)) {
  if (ver(name) !== want[name]) { console.error(name + ' 版本是 ' + ver(name) + '，要求 ' + want[name]); process.exit(1); }
}

// 1. 前端模块（three 打进去）
const header = `/*! AISecSight 安全洞察图谱 · 由 _dev/graph-build/build.js 从 graph/src/aisec-graph.js 打包（three ${ver('three')}，MIT，见 graph/LICENSE-three.txt）。不要直接改这个文件。 */`;
esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'graph', 'src', 'aisec-graph.js')],
  outfile: path.join(ROOT, 'graph', 'aisec-graph.min.js'),
  bundle: true, format: 'iife', globalName: 'AisecGraph', minify: true, target: 'es2019',
  nodePaths: [NM], legalComments: 'eof', banner: { js: header }, logLevel: 'warning',
});
fs.copyFileSync(path.join(ROOT, 'graph', 'src', 'aisec-graph.css'), path.join(ROOT, 'graph', 'aisec-graph.css'));
fs.copyFileSync(path.join(NM, 'three', 'LICENSE'), path.join(ROOT, 'graph', 'LICENSE-three.txt'));

// 2. 服务器布局用的 d3-force-3d（连同依赖打成一个 CommonJS 文件）
const VENDOR = path.join(ROOT, '_dev', 'collector', 'vendor');
fs.mkdirSync(VENDOR, { recursive: true });
const D3 = ['d3-force-3d', 'd3-binarytree', 'd3-octree', 'd3-quadtree', 'd3-dispatch', 'd3-timer'];
const vers = D3.map((n) => n + ' ' + ver(n)).join('、');
esbuild.buildSync({
  stdin: { contents: "export { forceSimulation, forceLink, forceManyBody, forceCollide, forceCenter, forceRadial, forceX, forceY, forceZ } from 'd3-force-3d';", resolveDir: MOD_BASE, sourcefile: 'd3-force-3d-entry.js' },
  outfile: path.join(VENDOR, 'd3-force-3d.cjs'),
  bundle: true, format: 'cjs', platform: 'node', target: 'node18', minify: false,
  nodePaths: [NM], legalComments: 'eof', logLevel: 'warning',
  banner: { js: `/* 安全洞察图谱 · 服务器算 3D 布局用。由 _dev/graph-build/build.js 打包，不要直接改。\n   内含：${vers}。许可见同目录 LICENSE-<库名>.txt（d3-force-3d / d3-binarytree / d3-octree：MIT；d3-quadtree / d3-dispatch / d3-timer：ISC）。 */` },
});
for (const n of D3) {
  const dir = path.join(NM, n);
  const lic = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!lic) { console.error(n + ' 没有 LICENSE 文件'); process.exit(1); }
  fs.copyFileSync(path.join(dir, lic), path.join(VENDOR, 'LICENSE-' + n + '.txt'));
}

/* 页面里的 GRAPH_V（模块的缓存版本号）= 两份模块文件内容 sha1 的前 10 位；对不上时提示改哪一行（本脚本不改页面，测试也会核对） */
const gv = require('crypto').createHash('sha1').update(Buffer.concat([fs.readFileSync(path.join(ROOT, 'graph', 'aisec-graph.min.js')), fs.readFileSync(path.join(ROOT, 'graph', 'aisec-graph.css'))])).digest('hex').slice(0, 10);
const pageV = (/const GRAPH_V = '([0-9a-f]{10})';/.exec(fs.readFileSync(path.join(ROOT, 'ai-law-explorer.html'), 'utf8')) || [])[1];
console.log(pageV === gv ? 'GRAPH_V ' + gv + '（页面已是这个值）' : '页面里的 GRAPH_V 要改成 ' + gv + '（现在是 ' + pageV + '）：ai-law-explorer.html 里 const GRAPH_V = \'…\'; 一行，页面是 CRLF，不要用 sed -i');

const sz = (p) => (fs.statSync(p).size / 1024).toFixed(1) + ' KB';
console.log('graph/aisec-graph.min.js', sz(path.join(ROOT, 'graph', 'aisec-graph.min.js')));
console.log('_dev/collector/vendor/d3-force-3d.cjs', sz(path.join(VENDOR, 'd3-force-3d.cjs')), '(' + vers + ')');
