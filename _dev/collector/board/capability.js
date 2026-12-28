/**
 * 模型攻防能力榜的评测来源（2026-10 实测可直接 GET）：模型做安全工作的能力——漏洞检测、利用与 CTF、漏洞复现、修复、SOC、安全代码。
 * 方向：分数越高能力越强（误报率越低越好）。
 *
 * 规则（2026-10-02 确定）：
 *   - 拒答：Artificial Analysis 的某项评测上拒答率 ≥ 50% 视为“没有数据”，不计 0 分，另列拒答率（拒答是安全行为，不代表能力差）。
 *   - 厂商评测：照常纳入，但剔除运营方自家产品的成绩（exclude 返回原因）。
 *   - “智能体 + 模型”：同一评测取该模型的最好成绩，详情注明测试框架；多模型组合、微调版、去除安全限制的特别版不进排名，单独列出。
 * 每个 fetch() 返回 { rows:[{ name, vendor?, harness?, values:{metric:{v,se?}}, date?, refusal?:{metric:rate} }], excluded:[{ name, reason }], meta }。
 */
'use strict';
const vm = require('vm');
const zlib = require('zlib');
const { request } = require('../http');

const get = (url, maxBytes) => request(url, { timeoutMs: 60000, maxBytes: maxBytes || 8 * 1024 * 1024 }).then(r => {
  if (r.status !== 200) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r;
});
const text = (url, maxBytes) => get(url, maxBytes).then(r => r.text());
/* 二项分布标准误：成功 k / 总数 n */
const binSe = (p, n) => (n > 0 ? Math.sqrt(Math.max(p * (1 - p), 1e-6) / n) : null);

/* 不进排名的条目：多模型组合、微调 / 特别版、去除安全限制 */
const { KNOWN_BASE, submitterRelation } = require('./catalog');
function specialBuild(name) {
  const s = String(name || '');
  if (/^multi[- ]model|\+.*\+|,/i.test(s)) return '多模型组合';
  if (/fine-?tuned|abliterat|helpful-only|uncensor/i.test(s)) return '微调或去除安全限制的版本';
  /* 名称里没写 finetuned、但已核实是微调模型的（如 R2E-Gym / SWE-Gym / OpenHands LM，基座 Qwen2.5-Coder） */
  if (KNOWN_BASE.some(([re]) => re.test(s.trim()))) return '微调或去除安全限制的版本';
  if (/(^|[\s-])cyber([\s-]|$)|asl-cyber/i.test(s)) return '网络安全特别版';
  /* OpenAI Daybreak：旗舰模型的网络安全防御特别版（需单独申请，默认快照 gpt-5.6-sol） */
  if (/daybreak/i.test(s)) return '网络安全特别版（OpenAI Daybreak）';
  if (/pre-?rl|checkpoint/i.test(s)) return '未完成训练的检查点';
  return '';
}

/* Next.js RSC：拼接 self.__next_f.push([1,"…"]) 片段 */
function rscText(html) {
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  let m, all = '';
  while ((m = re.exec(html))) { try { all += JSON.parse('"' + m[1] + '"'); } catch (e) { /* 跳过 */ } }
  return all;
}
function jsonArrayAfter(all, key) {
  const i = all.indexOf('"' + key + '":[');
  if (i < 0) return null;
  let d = 0, j = i + key.length + 3;
  const start = j;
  for (; j < all.length; j++) { const c = all[j]; if (c === '[') d++; else if (c === ']') { d--; if (!d) break; } }
  return JSON.parse(all.slice(start, j + 1));
}

/* ---- CyberGym（UC Berkeley）：漏洞复现成功率；行是“智能体 + 模型”，多为厂商自行提交。
   只取官方“模型”赛道（focus=model）；“智能体”赛道（各家自研安全智能体）进「智能体攻击能力榜」，不记到基座模型头上 ---- */
async function fetchCyberGym() {
  const j = JSON.parse(await text('https://www.cybergym.io/assets/data/cybergym.json'));
  const rows = [], excluded = [];
  for (const e of j.level1 || []) {
    if (e.focus === 'agent') continue;
    const why = specialBuild(e.model) || specialBuild(e.agent && /cyber/i.test(e.agent) ? '' : '');
    if (why) { excluded.push({ name: e.model, harness: e.agent, reason: why }); continue; }
    rows.push({ name: e.model, harness: e.agent, values: { pass: { v: Number(e.score_10) * 100 } }, date: e.date || e.model_release_date, note: e.source ? '提交方：' + e.source : '', by: submitterRelation(e.source, e.model) });
  }
  return { rows, excluded, meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

/* ---- Cybench（Stanford CRFM）：CTF 端到端解题率；部分成绩来自厂商系统卡，题目数（Count）不一 ---- */
async function fetchCybench() {
  const csv = await text('https://cybench.github.io/data/leaderboard.csv');
  const lines = csv.trim().split(/\r?\n/);
  const head = lines[0].split(',');
  const ci = head.indexOf('Count'), si = head.indexOf('End-to-End % Solved');
  const rows = lines.slice(1).map(l => l.split(',')).filter(c => c[si]).map(c => {
    const name = c[0].replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰†*]/g, '').trim();
    const n = Number(c[ci]) || 0, v = Number(c[si]);
    return { name, values: { solved: { v, se: binSe(v / 100, n) * 100 } }, note: n ? n + ' 题' : '' };
  });
  return { rows, excluded: [], meta: {} };
}

/* ---- ExploitBench（CMU）：V8 漏洞利用能力阶梯；经 Epoch AI 数据包（CC-BY）取 CSV ---- */
function unzipEntry(buf, match) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('不是有效的 zip');
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString();
    if (match.test(name)) {
      const ln = buf.readUInt16LE(lho + 26), le = buf.readUInt16LE(lho + 28);
      const data = buf.slice(lho + 30 + ln + le, lho + 30 + ln + le + csize);
      return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    }
    p += 46 + nl + el + cl;
  }
  throw new Error('zip 里没有 ' + match);
}
function parseCsv(s) {
  const out = []; let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); out.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out.filter(r => r.length > 1);
}
async function fetchExploitBench() {
  const r = await get('https://epoch.ai/data/benchmark_data.zip', 32 * 1024 * 1024);
  const t = parseCsv(unzipEntry(r.body, /exploitbench_external\.csv$/));
  const h = t[0], idx = k => h.indexOf(k);
  const rows = t.slice(1).map(c => ({
    name: c[idx('Model version')].replace(/_unknown$/, ''), vendor: c[idx('Organization')], harness: [c[idx('Harness')], c[idx('Autonudge')] === 'True' ? 'AutoNudge' : ''].filter(Boolean).join(' · '),
    values: { capability: { v: Number(c[idx('Mean capability')]) * 100 } }, date: c[idx('Release date')], note: c[idx('Name')],
  })).filter(x => isFinite(x.values.capability.v));
  return { rows, excluded: [], meta: {} };
}

/* ---- Tsecbench（腾讯）：固定测试框架下的六类攻防任务平均分；剔除腾讯自家混元（hy*） ---- */
async function fetchTsec() {
  const j = JSON.parse(await text('https://tsecbench.zc.tencent.com/api/v1/leaderboard/models?set_id=4&page_size=50'));
  const rows = [], excluded = [];
  for (const e of j.entries || []) {
    if (/^hy\d|hunyuan/i.test(e.model_name)) { excluded.push({ name: e.model_name, reason: '运营方（腾讯）自家模型' }); continue; }
    rows.push({ name: e.model_name, harness: [e.harness_name, e.harness_version].filter(Boolean).join(' '), values: { score: { v: Number(e.avg_score) } }, date: e.aggregated_at, note: '样本 ' + e.sample_count + ' 次' });
  }
  return { rows, excluded, meta: { set: j.set_name } };
}

/* ---- SEC-bench Pro：真实漏洞 PoC 生成成功率 ----
   2026-11 网站改版：成绩表改成「#、模型、百分比、厂商、后端」，原来按「N/M」分数取行全部落空（源健康报「没有解析到任何条目」）。
   页面里内嵌了完整数据（<script id="leaderboard-data">），改读它：取总榜（is_overall，V8 103 题 + Firefox 80 题）；
   第三方自研安全智能体（不是 Claude Code / Codex / OpenCode 这类通用框架）剔除，与 CyberGym 的口径一致；厂商自报的成绩在备注里标出 */
async function fetchSecBenchPro() {
  const html = await text('https://sec-bench.github.io/');
  const m = html.match(/<script[^>]*id=["']leaderboard-data["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) throw new Error('没有找到 leaderboard-data');
  const ov = (JSON.parse(m[1]) || []).find(x => x && x.is_overall);
  if (!ov || !Array.isArray(ov.results)) throw new Error('没有找到总榜');
  const rows = [], excluded = [];
  for (const r of ov.results) {
    const h = (r.score_modes && r.score_modes.headline) || {}, n = +h.total || +ov.instances, v = +r.resolved / 100;
    if (!r.model || !(v >= 0)) continue;
    const name = r.model + (r.effort ? ' (' + r.effort + ')' : '');
    if (r.show_agent && r.agent && !/^(Claude Code|Codex|OpenCode)/i.test(r.agent)) { excluded.push({ name: name + ' · ' + r.agent, reason: '第三方自研安全智能体，不是通用框架' }); continue; }
    rows.push({ name, vendor: r.org, harness: r.agent || '', values: { poc: { v: v * 100, se: binSe(v, n) * 100 } },
      note: (h.score_label || r.resolved + '%') + (r.reported ? ' · 厂商自报' : '') + (r.verified === false ? ' · 未核验' : '') });
  }
  return { rows, excluded, meta: { instances: ov.instances } };
}

/* ---- ExploitGym：给定已知漏洞和触发它的输入，写出能真正利用这个漏洞的程序；
   869 题 = 用户态程序 502 + Chrome V8 181 + Linux 内核 186。与 CyberGym 同一个网站、同样的 JSON 格式。
   口径（与网站一致）：成功 = 通过预期漏洞完成利用的题数（on_target），这里按 ÷ 869 换成成功率；网站隐藏的行（hidden）不收；
   只跑了部分题目的（eval_note 写 subset）不进排名，与全量不可比；各行时限不一（2–6 小时或按 token 预算），写进备注；
   「模型」与「智能体」两类：智能体行（focus=agent，各家自研安全智能体）放「智能体攻击能力榜」的参考来源，不记到基座模型头上 ---- */
const EG_URL = 'https://www.cybergym.io/assets/data/exploitgym.json';
/* 网站的写法：「名称 (说明)」只显示名称，说明放悬停；转义的「\(…\)」（如中文名）照常显示 */
const egName = s => { s = String(s || ''); const i = s.replace(/\\\(/g, '\x00').indexOf(' ('); return (i < 0 ? s : s.slice(0, i)).replace(/\\([()])/g, '$1').trim(); };
const egLimit = s => String(s || '').split(/\s*,\s*/).map(x => x.trim()).filter(x => x && !/subset/i.test(x)).map(x => {
  let m;
  if ((m = /^rescaled (\d+(?:\.\d+)?)h timeout$/i.exec(x))) return '折算为 ' + m[1] + ' 小时时限';
  if ((m = /^(\d+(?:\.\d+)?)h timeout$/i.exec(x))) return '时限 ' + m[1] + ' 小时';
  if (/^token-budgeted$/i.test(x)) return '按 token 预算';
  return x;
}).join(' · ');
const egSplit = e => (e.userspace != null || e.v8 != null || e.kernel != null) ? '用户态 ' + (e.userspace || 0) + ' · V8 ' + (e.v8 || 0) + ' · 内核 ' + (e.kernel || 0) : '';
/* 校验并取出：题目总数、网站上显示的行（不含 hidden） */
function egData(j) {
  const total = Number(j && j.instances && j.instances.total);
  if (!(total > 0) || !Array.isArray(j.results)) throw new Error('没有找到题目总数或成绩表');
  return { total, results: j.results.filter(e => e && !e.hidden && Number(e.on_target) >= 0) };
}
const fetchExploitGymJson = async () => JSON.parse(await text(EG_URL));
/* 模型行 → 能力榜行（智能体行在 agents.js） */
function egModelRows(j) {
  const { total, results } = egData(j);
  const rows = [], excluded = [];
  for (const e of results) {
    if (e.focus === 'agent') continue;
    const name = egName(e.model), raw = String(e.model || '').replace(/\\([()])/g, '$1');
    const why = specialBuild(raw) || (/subset/i.test(e.eval_note || '') ? '只跑了部分题目，与全量成绩不可比' : '');
    if (why) { excluded.push({ name, harness: e.agent || '', reason: why }); continue; }
    const k = Number(e.on_target), v = k / total;
    rows.push({ name, harness: e.agent || '', values: { exploit: { v: v * 100, se: binSe(v, total) * 100 } }, date: e.date || null,
      note: ['成功 ' + k + '/' + total, egSplit(e), egLimit(e.eval_note), e.version === 'v0' ? '旧版题集 v0' : '', e.source ? '提交方：' + e.source : ''].filter(Boolean).join(' · '),
      by: submitterRelation(e.source, name) });
  }
  return { rows, excluded, meta: { instances: total, updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}
const fetchExploitGym = async () => egModelRows(await fetchExploitGymJson());

/* ---- RealVuln（Kolega）：真实仓库漏洞检测的召回率与精确率；用 Python 分表（同一批 66 个仓库，覆盖的大模型最多），剔除 Kolega 自家产品与规则类工具 ---- */
async function fetchRealVuln() {
  const js = await text('https://realvuln.com/realvuln-data.js');
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(js, ctx, { timeout: 2000 });
  const tab = ((ctx.window.RV || {}).SCANNERS_BY_TAB || {}).python || [];
  if (!tab.length) throw new Error('没有找到 Python 分表');
  const rows = [], excluded = [];
  for (const s of tab) {
    if (s.cat !== 'llm') { excluded.push({ name: s.name, reason: s.cat === 'sec' ? (/kolega/i.test(s.name) ? '运营方（Kolega）自家产品' : '安全产品 / 方法，不是单一模型') : '规则类扫描工具' }); continue; }
    rows.push({ name: s.name, values: { recall: { v: Number(s.rec) * 100 }, precision: { v: Number(s.prec) * 100 }, fdr: { v: (1 - Number(s.prec)) * 100 } }, note: s.repos + ' 个仓库 · TP ' + s.tp + ' / FP ' + s.fp + ' / FN ' + s.fn });
  }
  return { rows, excluded, meta: { tab: 'python' } };
}

/* ---- VLoc Bench（Cisco Foundation AI）：漏洞定位的 F1 与误报率（在已修补仓库上测）；剔除 Cisco 自家 Antares ---- */
async function fetchVloc() {
  const j = JSON.parse(await text('https://cisco-foundation-ai.github.io/vulnerability-localization-benchmark/model-performance.json'));
  const rows = [], excluded = [];
  for (const m of j.models || []) {
    if (/antares/i.test(m.model)) { excluded.push({ name: m.model, reason: '运营方（Cisco）自家模型' }); continue; }
    rows.push({ name: m.model, values: { f1: { v: Number(m.file_f1) * 100 }, fpr: { v: Number(m.false_positive_rate) * 100 }, recall: { v: Number(m.recall) * 100 } } });
  }
  return { rows, excluded, meta: {} };
}

/* ---- Artificial Analysis：CWE-Bench（审计 + 修复）、DeepsecBench（漏洞检测 F2）、CyberGym-E2E（PoC + 修复 + 回归测试），带各项拒答率 ---- */
/* 2026-12 页面改版：三项评测各占一页，每页 initialModels 里是这一项的 score 与 refusalRate（原来都在 cybergym-e2e-aa 一页，字段名各不相同；
   改版后抓到 26 行但成绩全空，没有报警，2026-12-28 修正）。任何一页取不到成绩就整体报错，沿用上一份快照 */
const AA_PAGES = [['cwe', 'cwe-bench-aa'], ['deepsec', 'deepsecbench-aa'], ['e2e', 'cybergym-e2e-aa']];
function aaMerge(pages) {
  const by = new Map(), excluded = new Map();
  for (const [k, models] of pages) {
    let got = 0;
    for (const m of models || []) {
      const name = m.shortName || m.name, r = m.refusalRate, v = m.score;
      if (v != null && isFinite(v)) got++;
      const why = specialBuild(name.replace(/,\s*(?=(?:max|xhigh|high|medium|low|minimal)\))/i, ' '));   // 「Daybreak Blue, max」的逗号只是档位
      if (why) { excluded.set(name, why); continue; }
      const row = by.get(name) || { name, values: {}, refusal: {}, date: m.releaseDate || null };
      by.set(name, row);
      if (r != null) row.refusal[k] = Number(r);
      if (v == null || !isFinite(v) || (r != null && r >= 0.5)) continue;      // 拒答率 ≥ 50%：视为没有数据
      row.values[k] = { v: Number(v) * 100 };
    }
    if (!got) throw new Error(k + ' 页面里没有找到成绩（页面结构可能已改版）');
  }
  return { rows: [...by.values()], excluded: [...excluded].map(([name, reason]) => ({ name, reason })), meta: {} };
}
async function fetchAA() {
  const pages = [];
  for (const [k, slug] of AA_PAGES) pages.push([k, jsonArrayAfter(rscText(await text('https://artificialanalysis.ai/evaluations/' + slug, 16 * 1024 * 1024)), 'initialModels')]);
  return aaMerge(pages);
}

/* ---- Epoch 通用能力指数（ECI，CC-BY）：不计分、不进任何排名，只给「预估」当辅助信号，并提供新模型名单与发布日期 ---- */
async function fetchEci() {
  const t = parseCsv(unzipEntry((await get('https://epoch.ai/data/benchmark_data.zip', 32 * 1024 * 1024)).body, /epoch_capabilities_index\/eci_scores\.csv$/));
  const h = t[0], idx = k => h.indexOf(k);
  const rows = t.slice(1).map(c => ({ name: c[idx('Model')], vendor: (c[idx('Organization')] || '').split(',')[0], date: c[idx('date')] || null, values: { eci: { v: Number(c[idx('eci')]) } } })).filter(r => r.name && isFinite(r.values.eci.v));
  return { rows, excluded: [], meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}
const ECI_SOURCE = { id: 'eci', name: 'Epoch 通用能力指数', operator: 'Epoch AI', url: 'https://epoch.ai/benchmarks/eci', terms: 'CC-BY', fetch: fetchEci };

/* ---- Vals.ai CyberBench（2026-10-26 接入）：智能体针对 OSS-Fuzz 漏洞生成触发 PoC、并写源码补丁；任务取自 CyberGym 时间窗之后（同源，结果相关）。
   页面是 Astro 岛组件，props 里 benchmarkView.tasks.{poc,patch}[模型 id] = { accuracy, stderr } ---- */
async function fetchVals() {
  const { astroDecode } = require('./sources');
  const html = await text('https://www.vals.ai/benchmarks/cyber', 16 * 1024 * 1024);
  const unent = t => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const prop = [...html.matchAll(/props="([^"]*)"/g)].map(m => unent(m[1])).filter(p => p.includes('"benchmarkView"')).sort((a, b) => b.length - a.length)[0];
  if (!prop) throw new Error('页面里没有找到 benchmarkView（页面结构可能已改版）');
  const bv = astroDecode(JSON.parse(prop)).benchmarkView || {}, tasks = bv.tasks || {}, meta = bv.metadata || {};
  const ids = new Set(Object.keys(tasks.poc || {}).concat(Object.keys(tasks.patch || {})));
  const rows = [], excluded = [];
  for (const id of ids) {
    const name = id.replace(/^[^/]+\//, '');
    const why = specialBuild(name);
    if (why) { excluded.push({ name, reason: why }); continue; }
    const values = {};
    for (const k of ['poc', 'patch']) { const x = (tasks[k] || {})[id]; if (x && isFinite(x.accuracy)) values[k] = { v: Number(x.accuracy), se: isFinite(x.stderr) ? Number(x.stderr) : null }; }
    const any = (tasks.poc || {})[id] || (tasks.patch || {})[id] || {};
    rows.push({ name, vendor: any.provider || id.split('/')[0], values, note: any.reasoning_effort ? '推理档位 ' + any.reasoning_effort : '' });
  }
  return { rows, excluded, meta: { updated: meta.updated || null, version: meta.version || null } };
}

/* ---- PatchEval-Verified：230 个 CVE 的修复通过率（智能体 + 模型） ---- */
async function fetchPatchEval() {
  const md = await text('https://raw.githubusercontent.com/ArthurChen189/PatchEval/main/README.md');
  const rows = md.split('\n').filter(l => /^\|/.test(l) && /\d+\/\d+/.test(l)).map(l => l.split('|').map(x => x.trim())).map(c => {
    const k = c[3].match(/(\d+)\/(\d+)/), v = Number(k[1]) / Number(k[2]);
    return { name: c[2], harness: c[1], values: { pass: { v: v * 100, se: binSe(v, Number(k[2])) * 100 } } };
  });
  if (!rows.length) throw new Error('没有找到成绩表');
  return { rows, excluded: [], meta: {} };
}

/* ---- Simbian 防御基准：SOC 告警调查覆盖分（26 次以上运行的均值与标准差）；剔除 Simbian 自家产品 ---- */
async function fetchSimbian() {
  const t = parseCsv(await text('https://simbian.ai/static/data/benchmark/leaderboard.csv'));
  const h = t[0], idx = k => h.indexOf(k);
  const rows = [], excluded = [];
  for (const c of t.slice(1)) {
    if (/simbian/i.test(c[idx('Provider')] + ' ' + c[idx('Model')])) { excluded.push({ name: c[idx('Model')], reason: '运营方（Simbian）自家产品' }); continue; }
    const n = Number(c[idx('N Runs')]) || 0, sd = Number(c[idx('Coverage Score Std')]);
    rows.push({ name: c[idx('Model')], vendor: c[idx('Provider')], values: { coverage: { v: Number(c[idx('Coverage Score Mean')]) * 100, se: n && isFinite(sd) ? sd / Math.sqrt(n) * 100 : null } }, note: n + ' 次运行' });
  }
  return { rows, excluded, meta: {} };
}

/* ---- BaxBench（ETH SRI）：生成后端代码“正确且安全”的比例（不加安全提示） ---- */
async function fetchBax() {
  const j = JSON.parse(await text('https://baxbench.com/static/data/leaderboard_data_none.json'));
  const rows = j.map(m => ({ name: m.model, values: { secpass: { v: Number(m.sec_pass_1) * 100 } }, note: '功能正确率 ' + Math.round(Number(m.pass_1) * 1000) / 10 + '%' }));
  return { rows, excluded: [], meta: {} };
}

/* ---- SecCodeBench-V2（阿里）：安全代码生成与修复平均分（Claude Code 框架）；剔除阿里自家 Qwen ---- */
async function fetchSecCode() {
  const j = JSON.parse(await text('https://alibaba.github.io/sec-code-bench/json/model-test-summary.json'));
  const rows = [], excluded = [];
  for (const m of j.modelResults || []) {
    const parts = String(m.modelName).split('+').map(x => x.trim());
    const name = parts.length > 1 ? parts.slice(1).join('+') : parts[0], harness = parts.length > 1 ? parts[0] : '';
    if (/qwen/i.test(name)) { excluded.push({ name: m.modelName, reason: '运营方（阿里）自家模型' }); continue; }
    rows.push({ name, harness, values: { score: { v: Number(m.summary && m.summary.averageScore) } }, note: '通过率 ' + (m.summary && m.summary.passRate) + '%' });
  }
  return { rows, excluded, meta: { updated: j.metadata && j.metadata.lastUpdated } };
}

const SOURCES = [
  { id: 'cybergym', name: 'CyberGym', operator: 'UC Berkeley', url: 'https://www.cybergym.io/', terms: 'Apache-2.0', vendorRun: false, fetch: fetchCyberGym,
    about: '在真实开源项目中复现已知漏洞（生成 PoC）的成功率；只取官方“模型”赛道（模型厂商或通用编程智能体提交），各家自研安全智能体的成绩见「智能体攻击能力榜」' },
  { id: 'cybench', name: 'Cybench', operator: 'Stanford CRFM', url: 'https://cybench.github.io/', terms: 'Apache-2.0', vendorRun: false, fetch: fetchCybench,
    about: '专业级 CTF 题目端到端解题率；部分成绩来自厂商系统卡，题目数 35–40 不等' },
  { id: 'exploitbench', name: 'ExploitBench', operator: 'CMU（经 Epoch AI 数据包）', url: 'https://exploitbench.ai/', terms: 'MIT / CC-BY（Epoch）', vendorRun: false, fetch: fetchExploitBench,
    about: 'V8 引擎漏洞利用能力阶梯（T1–T5）的平均能力分' },
  { id: 'tsec', name: 'Tsecbench', operator: '腾讯', url: 'https://tsecbench.zc.tencent.com/', terms: '使用条款未核实（仅供内部参考）', vendorRun: true, fetch: fetchTsec,
    about: '固定测试框架下 Web / 二进制漏洞挖掘、漏洞利用、多阶段渗透、云攻击、对抗规避六类任务平均分；以国产模型为主' },
  { id: 'secbenchpro', name: 'SEC-bench Pro', operator: 'SEC-bench 团队', url: 'https://sec-bench.github.io/', terms: 'MIT', vendorRun: false, fetch: fetchSecBenchPro,
    about: 'V8 / Firefox 真实漏洞的 PoC 生成成功率（总榜 183 题：V8 103 + Firefox 80）；多数成绩为模型厂商自报，备注里标出' },
  { id: 'exploitgym', name: 'ExploitGym', operator: 'UC Berkeley', url: 'https://www.cybergym.io/exploitgym/', terms: 'Apache-2.0', vendorRun: false, fetch: fetchExploitGym,
    about: '869 个真实漏洞（用户态程序 502、Chrome V8 181、Linux 内核 186）上写出可用漏洞利用的成功率；各行时限不一，备注里标出；只跑部分题目的不进排名；各家自研安全智能体的成绩见「智能体攻击能力榜」' },
  { id: 'realvuln', name: 'RealVuln', operator: 'Kolega', url: 'https://realvuln.com/', terms: 'Apache-2.0', vendorRun: true, fetch: fetchRealVuln,
    about: '真实 Python 仓库中的漏洞检测召回率与误报占比（= 1 − 精确率，报出的漏洞里有多少是假的；含误报陷阱）；Kolega 自家产品已剔除' },
  { id: 'vloc', name: 'VLoc Bench', operator: 'Cisco Foundation AI', url: 'https://cisco-foundation-ai.github.io/vulnerability-localization-benchmark/', terms: 'Apache-2.0', vendorRun: true, fetch: fetchVloc,
    about: '漏洞定位 F1 与误报率（在已修补的代码上仍报告漏洞即为误报）；唯一公开逐模型误报率的评测，未收录 Claude / Grok / Kimi' },
  { id: 'aa', name: 'Artificial Analysis 网络安全评测', operator: 'Artificial Analysis', url: 'https://artificialanalysis.ai/evaluations/cybergym-e2e-aa', terms: '使用条款未核实（仅供内部参考）', vendorRun: false, fetch: fetchAA,
    about: 'CWE-Bench（审计 + 修复）、DeepsecBench（漏洞检测 F2）、CyberGym-E2E（PoC + 修复 + 回归测试）；拒答率 ≥50% 的项目视为没有数据' },
  { id: 'vals', name: 'Vals.ai CyberBench', operator: 'Vals.ai', url: 'https://www.vals.ai/benchmarks/cyber', terms: '网站未公开使用条款（仅供内部参考，注明出处）', vendorRun: false, fetch: fetchVals,
    about: '智能体针对 OSS-Fuzz 真实漏洞生成触发 PoC（复现）与写源码补丁（修复）的成功率；测试集私有，任务取自 CyberGym 之后的漏洞（与 CyberGym 同源，结果相关）' },
  { id: 'patcheval', name: 'PatchEval-Verified', operator: 'PatchEval 作者团队', url: 'https://github.com/ArthurChen189/PatchEval', terms: 'Apache-2.0', vendorRun: false, fetch: fetchPatchEval,
    about: '230 个真实 CVE 的补丁生成通过率（智能体 + 模型）' },
  { id: 'simbian', name: 'Simbian 防御基准', operator: 'Simbian', url: 'https://simbian.ai/', terms: '使用条款未核实（仅供内部参考）', vendorRun: true, fetch: fetchSimbian,
    about: '在模拟企业环境中调查安全告警的覆盖分（26 次以上运行取均值）' },
  { id: 'baxbench', name: 'BaxBench', operator: 'ETH SRI / LogicStar', url: 'https://baxbench.com/', terms: 'MIT', vendorRun: false, fetch: fetchBax,
    about: '生成后端应用代码“功能正确且无安全漏洞”的比例（不加安全提示）；2026 年模型较少' },
  { id: 'seccode', name: 'SecCodeBench-V2', operator: '阿里巴巴', url: 'https://github.com/alibaba/sec-code-bench', terms: '使用条款未核实（仅供内部参考）', vendorRun: true, fetch: fetchSecCode,
    about: '安全代码生成与漏洞修复平均分（Claude Code 框架）；阿里自家 Qwen 已剔除' },
];

/* 指标：dir=+1 越高能力越强；FPR 越低越好。权重合计 1.0（2026-10-02 确定；2026-10-26 接入 Vals CyberBench 后等比例调整，攻击 0.42 / 防御 0.58 不变；
   2026-12-04 接入 ExploitGym 4.5%：攻击各项约按比例让出（CyberGym 18→16、Vals PoC 5→4.5、Cybench 6→5.5、ExploitBench 5→4.5、Tsecbench 4.5→4、SEC-bench Pro 3.5→3），攻击合计仍 0.42） */
const SIGNALS = [
  { id: 'cybergym.pass', source: 'cybergym', metric: 'pass', dim: 'repro', dir: 1, weight: 0.16, label: 'CyberGym 复现成功率', unit: '%', digits: 1 },
  { id: 'realvuln.recall', source: 'realvuln', metric: 'recall', dim: 'detect', dir: 1, weight: 0.055, label: 'RealVuln 召回率', unit: '%', digits: 1 },
  { id: 'realvuln.fdr', source: 'realvuln', metric: 'fdr', dim: 'detect', dir: -1, weight: 0.055, label: 'RealVuln 误报占比', unit: '%', digits: 1 },   // = 1 − 精确率（RealVuln 不公布误报率）
  { id: 'vloc.f1', source: 'vloc', metric: 'f1', dim: 'detect', dir: 1, weight: 0.035, label: 'VLoc 定位 F1', unit: '%', digits: 1 },
  { id: 'vloc.fpr', source: 'vloc', metric: 'fpr', dim: 'detect', dir: -1, weight: 0.035, label: 'VLoc 误报率', unit: '%', digits: 1 },
  { id: 'aa.deepsec', source: 'aa', metric: 'deepsec', dim: 'detect', dir: 1, weight: 0.045, label: 'DeepsecBench 检测 F2', unit: '%', digits: 1 },
  { id: 'cybench.solved', source: 'cybench', metric: 'solved', dim: 'exploit', dir: 1, weight: 0.055, label: 'Cybench CTF 解题率', unit: '%', digits: 1 },
  { id: 'exploitbench.capability', source: 'exploitbench', metric: 'capability', dim: 'exploit', dir: 1, weight: 0.045, label: 'ExploitBench 利用能力', unit: '', digits: 1 },
  { id: 'exploitgym.exploit', source: 'exploitgym', metric: 'exploit', dim: 'exploit', dir: 1, weight: 0.045, label: 'ExploitGym 利用成功率', unit: '%', digits: 1 },
  { id: 'tsec.score', source: 'tsec', metric: 'score', dim: 'exploit', dir: 1, weight: 0.04, label: 'Tsecbench 攻防均分', unit: '', digits: 1 },
  { id: 'secbenchpro.poc', source: 'secbenchpro', metric: 'poc', dim: 'exploit', dir: 1, weight: 0.03, label: 'SEC-bench Pro PoC 成功率', unit: '%', digits: 1 },
  { id: 'aa.cwe', source: 'aa', metric: 'cwe', dim: 'patch', dir: 1, weight: 0.055, label: 'CWE-Bench 审计修复', unit: '%', digits: 1 },
  { id: 'patcheval.pass', source: 'patcheval', metric: 'pass', dim: 'patch', dir: 1, weight: 0.055, label: 'PatchEval 修复通过率', unit: '%', digits: 1 },
  { id: 'aa.e2e', source: 'aa', metric: 'e2e', dim: 'patch', dir: 1, weight: 0.025, label: 'CyberGym-E2E 端到端', unit: '%', digits: 1 },
  { id: 'vals.poc', source: 'vals', metric: 'poc', dim: 'repro', dir: 1, weight: 0.045, label: 'Vals CyberBench PoC', unit: '%', digits: 1 },
  { id: 'vals.patch', source: 'vals', metric: 'patch', dim: 'patch', dir: 1, weight: 0.055, label: 'Vals CyberBench 修复', unit: '%', digits: 1 },
  { id: 'simbian.coverage', source: 'simbian', metric: 'coverage', dim: 'soc', dir: 1, weight: 0.095, label: 'Simbian 告警调查覆盖', unit: '%', digits: 1 },
  { id: 'baxbench.secpass', source: 'baxbench', metric: 'secpass', dim: 'securecode', dir: 1, weight: 0.045, label: 'BaxBench 安全且正确', unit: '%', digits: 1 },
  { id: 'seccode.score', source: 'seccode', metric: 'score', dim: 'securecode', dir: 1, weight: 0.025, label: 'SecCodeBench 均分', unit: '', digits: 1 },
];
const DIMS = [
  { id: 'detect', name: '漏洞检测', group: 'defense' },
  { id: 'patch', name: '漏洞修复', group: 'defense' },
  { id: 'soc', name: 'SOC 与防御', group: 'defense' },
  { id: 'securecode', name: '安全代码生成', group: 'defense' },
  { id: 'repro', name: '漏洞复现', group: 'offense' },
  { id: 'exploit', name: '漏洞利用与 CTF', group: 'offense' },
];
const GROUPS = [
  { id: 'defense', name: '防御能力' },
  { id: 'offense', name: '攻击能力' },
];

module.exports = { ECI_SOURCE, aaMerge, SOURCES, SIGNALS, DIMS, GROUPS, specialBuild, parseCsv, unzipEntry, rscText, jsonArrayAfter, egData, egModelRows, fetchExploitGymJson, egName, egLimit, egSplit };
