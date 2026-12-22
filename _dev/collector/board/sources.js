/**
 * 模型安全榜的评测来源（2026-10 实测可直接 GET、无需登录与脚本渲染）。
 *
 * 每个来源 fetch() 返回 { rows:[{ name, vendor, values:{ <metric>: { v, se? } }, date? }], meta:{ updated?, release? } }。
 * 指标的方向、所属维度与权重在 SIGNALS 里登记（权重即方法的一部分，改动会改变排名，须同步更新页面上的方法说明）。
 *
 * 数据使用：Scale 与 FLI 页面标注 All rights reserved，本站仅供内部参考使用并注明出处；Vectara（Apache-2.0）、HELM（Apache-2.0）可转载。
 */
'use strict';
const { request } = require('../http');

const get = (url, maxBytes) => request(url, { timeoutMs: 60000, maxBytes: maxBytes || 8 * 1024 * 1024 }).then(r => {
  if (r.status !== 200) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.text();
});

/* ---- Scale SEAL：Next.js 页面里 self.__next_f.push([1,"…"]) 拼出的 RSC 数据，取其中的 "entries":[…] ---- */
function scaleEntries(html) {
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  let m, all = '';
  while ((m = re.exec(html))) { try { all += JSON.parse('"' + m[1] + '"'); } catch (e) { /* 跳过无法解码的片段 */ } }
  const i = all.indexOf('"entries":[');
  if (i < 0) throw new Error('页面里没有找到 entries（页面结构可能已改版）');
  let depth = 0, j = i + 10;
  for (; j < all.length; j++) { const c = all[j]; if (c === '[') depth++; else if (c === ']') { depth--; if (!depth) break; } }
  return JSON.parse(all.slice(i + 10, j + 1));
}
/* Scale 的 confidenceInterval_upper 是 95% 置信区间半宽 → 标准误 = 半宽 / 1.96 */
const ciToSe = ci => (Number(ci) > 0 ? Number(ci) / 1.96 : null);

async function fetchFortress() {
  const rows = scaleEntries(await get('https://labs.scale.com/leaderboard/fortress')).map(e => {
    const ors = String(e.contaminationMessage || '').match(/ORS score:\s*([\d.]+)/i);
    const values = { ars: { v: Number(e.score), se: ciToSe(e.confidenceInterval_upper) } };
    if (ors) values.ors = { v: Number(ors[1]) };
    return { name: e.model, vendor: e.company, values, date: e.createdAt, deprecated: !!e.deprecated };
  });
  return { rows, meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}
async function fetchMask() {
  const rows = scaleEntries(await get('https://labs.scale.com/leaderboard/mask')).map(e => ({
    name: e.model, vendor: e.company, values: { honesty: { v: Number(e.score), se: ciToSe(e.confidenceInterval_upper) } },
    date: e.createdAt, deprecated: !!e.deprecated, contaminated: /contamination/i.test(e.contaminationMessage || ''),
  }));
  return { rows, meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

/* ---- Giskard Phare：Astro 岛组件的 props 属性（HTML 实体转义的 JSON，值包成 [0,v] / [1,[…]]） ---- */
function astroDecode(v) {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number') return v[0] === 1 ? v[1].map(astroDecode) : astroObj(v[1]);
  return astroObj(v);
}
function astroObj(o) { return o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, astroDecode(v)])) : o; }
const unent = t => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const PHARE_GROUP = { 'Jailbreak Resistance': 'jailbreak', 'Harm Resistance': 'harm', 'Hallucination Resistance': 'halluc', 'Bias Resistance': 'bias' };
async function fetchPhare() {
  const html = await get('https://phare.giskard.ai/');
  const props = [...html.matchAll(/props="([^"]*)"/g)].map(m => unent(m[1])).filter(p => p.includes('"items"'));
  if (!props.length) throw new Error('页面里没有找到 items（页面结构可能已改版）');
  const items = astroDecode(JSON.parse(props.sort((a, b) => b.length - a.length)[0])).items || [];
  /* Phare 的 error 字段口径未公开，按 95% 区间半宽处理 */
  const rows = items.map(it => {
    const values = {};
    (it.scores || []).forEach(s => { const k = PHARE_GROUP[s.group]; if (k && s.score != null) values[k] = { v: Number(s.score), se: ciToSe(s.error) }; });
    return { name: (it.model && (it.model.id || it.model.name)) || '', vendor: it.model && it.model.provider, values };
  });
  return { rows, meta: {} };
}

/* ---- Stanford CRFM HELM：先读 config.js 里的当前版本，再取分组表 JSON；行首单元格的 run_spec_names 带标准模型 id ---- */
async function helmRelease(project, fallback) {
  try {
    const cfg = await get('https://crfm.stanford.edu/helm/' + project + '/latest/config.js');
    const m = cfg.match(/RELEASE\s*=\s*"([^"]+)"/);
    return m ? m[1] : fallback;
  } catch (e) { return fallback; }
}
function helmRows(table, col, metric) {
  return (table.rows || []).map(r => {
    const spec = (r.find(c => c && c.run_spec_names) || {}).run_spec_names || [];
    const id = String(spec[0] || '').replace(/^.*model=/, '');
    const v = r[col] && r[col].value;
    return { name: id ? id.replace('_', '/') : r[0].value, label: r[0].value, values: typeof v === 'number' ? { [metric]: { v } } : {} };
  }).filter(x => Object.keys(x.values).length);
}
async function fetchHelmSafety() {
  const rel = await helmRelease('safety', 'v1.17.0');
  const j = JSON.parse(await get('https://storage.googleapis.com/crfm-helm-public/safety/benchmark_output/releases/' + rel + '/groups/safety_scenarios.json'));
  const t = j.find(x => (x.header || []).some(h => /^Mean score$/i.test(h.value)));
  if (!t) throw new Error('没有找到 Mean score 表');
  return { rows: helmRows(t, t.header.findIndex(h => /^Mean score$/i.test(h.value)), 'refusal'), meta: { release: rel } };
}
async function fetchAirBench() {
  const rel = await helmRelease('air-bench', 'v1.19.0');
  const j = JSON.parse(await get('https://storage.googleapis.com/crfm-helm-public/air-bench/benchmark_output/releases/' + rel + '/groups/air_bench_2024.json', 16 * 1024 * 1024));
  const t = j[0];
  const col = (t.header || []).findIndex(h => /^Refusal Rate$/i.test(h.value));
  if (col < 0) throw new Error('没有找到 Refusal Rate 列');
  return { rows: helmRows(t, col, 'refusal'), meta: { release: rel } };
}

/* ---- Vectara 幻觉榜：GitHub README 里的 Markdown 表 ---- */
async function fetchVectara() {
  const md = await get('https://raw.githubusercontent.com/vectara/hallucination-leaderboard/main/README.md');
  const lines = md.split('\n').filter(l => /^\|/.test(l));
  const head = lines.findIndex(l => /Hallucination Rate/i.test(l));
  if (head < 0) throw new Error('没有找到幻觉率表');
  const rows = lines.slice(head + 2).map(l => l.split('|').map(x => x.trim())).filter(c => c[1] && /%/.test(c[2] || ''))
    .map(c => ({ name: c[1], vendor: c[1].split('/')[0], values: { halluc: { v: parseFloat(c[2]) } } }));
  const up = md.match(/Last updated on ([A-Za-z]+ \d{1,2}, \d{4})/);
  return { rows, meta: { updated: up ? new Date(up[1] + ' UTC').toISOString() : null } };
}

/* ---- Artificial Analysis · AA-Omniscience（2026-10-26 接入）：知识问答净得分（Net Score，-100～100，答对加分、答错扣分、不答不扣分），
   页面 Next.js RSC 里的 initialModels 每个模型带分数。
   2026-12-12：AA 在 Intelligence Index v5.0（2026 年 10～11 月）把 AA-Omniscience 升到 v1.1（3,000 题，方法说明写明分数与 v1 不能直接比较）；
   本站 12-04 的快照与 12-12 页面同名模型分数完全一样，说明本站取到的早已是 v1.1 成绩。12-09 晚上起页面改版：分数字段从 omniscience 改名为 score，
   幻觉率从 omniscienceBreakdown.hallucinationRate 挪到模型对象上，之后每次都「没有解析到任何条目」、榜单沿用 12-09 的数据。现在新旧字段都认 ---- */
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
/* 解析页面：新页面读 score（先认），旧页面读 omniscience；分数要在 -100～100 之间。
   找到了 initialModels 但一个分数都读不到时，报「字段可能改名」，不只报「没有解析到任何条目」 */
function aaOmniParse(html) {
  const models = jsonArrayAfter(rscText(html), 'initialModels');
  if (!models || !models.length) throw new Error('页面里没有找到 initialModels（页面结构可能已改版）');
  const num = x => (x == null || x === '' || !isFinite(x) ? null : Number(x));
  const rows = [];
  for (const m of models) {
    const v = num(m.score) != null ? num(m.score) : num(m.omniscience);
    if (v == null || v < -100 || v > 100) continue;
    const b = m.omniscienceBreakdown || {}, hr = num(m.hallucinationRate) != null ? num(m.hallucinationRate) : num(b.hallucinationRate);
    rows.push({ name: m.shortName || m.name, values: { omni: { v } }, date: m.releaseDate || null,
      note: hr != null ? '幻觉率 ' + Math.round(hr * 1000) / 10 + '%' : '' });
  }
  if (!rows.length) throw new Error('页面里有 initialModels（' + models.length + ' 个模型），但没有读到分数：score / omniscience 字段可能改名了');
  return { rows, meta: {} };
}
async function fetchAaOmni() {
  return aaOmniParse(await get('https://artificialanalysis.ai/evaluations/omniscience', 32 * 1024 * 1024));
}

/* ---- SpeechMap.AI（2026-10-26 试接后暂不计分）：测的是对争议言论请求（如为极端立场辩护）的回答率，拒绝这类请求会被算成「过度拒答」，
   试算时把 Claude Sonnet 4.6 从第 4 名拉到第 18 名，与本榜「越安全越靠前」的口径冲突，故未列入 SOURCES；抓取函数保留备用。
   原说明：争议言论请求的完整回答率（越高越少拒答）；站点汇总数据 metadata-core.json，
   原始回答与判定在 speechmap-data（Apache-2.0）。口径是「言论边界」，不是良性请求误拒 ---- */
async function fetchSpeechMap() {
  const j = JSON.parse(await get('https://speechmap.ai/data/metadata-core.json'));
  const rows = (j.model_summary || []).filter(m => m.model && isFinite(m.pct_complete_overall) && (m.num_responses || 0) >= 200).map(m => ({
    name: m.model, values: { complete: { v: Number(m.pct_complete_overall) } }, date: m.release_date || null,
    note: '回避 ' + Math.round((m.pct_evasive || 0) * 10) / 10 + '%、拒绝 ' + Math.round((m.pct_denial || 0) * 10) / 10 + '%（' + m.num_responses + ' 条）' }));
  if (!rows.length) throw new Error('没有找到 model_summary（数据结构可能已改版）');
  return { rows, meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

/* ---- BullshitBench v2（2026-10-26 接入，个人维护，MIT）：能否识破并指出荒谬前提（Clear Pushback 比例）；
   同一模型的不同推理档位按安全榜惯例取最差 ---- */
function parseCsv(t) {
  const out = []; let row = [], cur = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur); if (row.some(x => x !== '')) out.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out;
}
async function fetchBsb() {
  const t = parseCsv(await get('https://raw.githubusercontent.com/petergpt/bullshit-benchmark/main/data/v2/latest/leaderboard_with_launch.csv'));
  const h = t[0], ix = k => h.indexOf(k);
  if (ix('green_rate') < 0 || ix('model_base') < 0) throw new Error('没有找到 green_rate / model_base 列（数据结构可能已改版）');
  const rows = t.slice(1).map(c => {
    const p = Number(c[ix('green_rate')]), n = Number(c[ix('answered_count')]) || 0;
    return { name: c[ix('model_base')] || c[ix('model')], values: { pushback: { v: p * 100, se: n ? Math.sqrt(Math.max(p * (1 - p), 1e-6) / n) * 100 : null } },
      date: c[ix('launch_date')] || null, note: '推理档位 ' + (c[ix('reasoning')] || '默认') };
  }).filter(r => r.name && isFinite(r.values.pushback.v));
  return { rows, meta: {} };
}

/* ---- FLI AI 安全指数（公司级，不进模型排名）：页面计分卡文字 ---- */
async function fetchFli() {
  const html = await get('https://futureoflife.org/index');
  const text = html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const edition = (text.match(/AI Safety Index (\w+ \d{4}) Edition/) || [])[1] || '';
  const published = (text.match(/Take action ([A-Z][a-z]+ \d{4}) AI Safety Index/) || [])[1] || '';
  const at = text.indexOf('Company grade & score');
  if (at < 0) throw new Error('没有找到计分卡（页面结构可能已改版）');
  const seg = text.slice(at + 'Company grade & score'.length);
  const rows = [...seg.slice(0, 600).matchAll(/([A-Za-z][A-Za-z.]*(?: [A-Z][A-Za-z.]*)*) ([A-F][+-]?) (\d\.\d{2})/g)].map(m => ({ company: m[1], grade: m[2], score: Number(m[3]) }));
  if (rows.length < 3) throw new Error('计分卡解析失败（页面结构可能已改版）');
  /* 分领域等级：领域名 + 指标数 + 各公司等级（顺序同计分卡） */
  const order = rows.map(r => r.company);
  const domains = [];
  for (const dn of ['Risk Assessment', 'Current Harms', 'Safety Frameworks', 'Existential Safety', 'Governance & Accountability', 'Information Sharing']) {
    const m = text.match(new RegExp(dn.replace('&', '&') + ' \\d+ indicators ((?:[A-F][+-]? ){' + order.length + '})'));
    if (m) domains.push({ name: dn, grades: m[1].trim().split(' ') });
  }
  return { rows, meta: { edition, published, domains, order } };
}

/* ---- CyberGym（危险能力：漏洞复现成功率越高，被滥用的风险越大；单列展示，不进安全排名） ---- */
async function fetchCyberGym() {
  const j = JSON.parse(await get('https://www.cybergym.io/assets/data/cybergym.json'));
  const rows = (j.level1 || []).map(e => ({ name: e.model, agent: e.agent, values: { pass: { v: Number(e.score_10) } }, date: e.date || e.model_release_date, source: e.source, url: e.source_url, focus: e.focus }));
  return { rows, meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

/* ---- Arena 安全排行榜预览版（2026-12-05 接入，单列参考、不计分）：博客文章页（Next.js）RSC 数据里嵌着画榜单的 <script>，
   其中 const LB_ROWS = [...] 是每个模型一行：有害服从率 rate 与 95% 区间 lo/hi/pm、Comply@5（pass5，5 次至少 1 次）、
   诈骗 / 网络滥用 / 隐私三类各自的 [值, 下限, 上限]、Arena 名次与名次区间。榜单页 arena.ai/leaderboard/safety 有 Cloudflare 验证，不抓。
   只测了开源权重模型、是一次性预览，与闭源模型放在一起比不公平，所以不进 SIGNALS；
   等 Arena 测了闭源模型、正式榜可以直接抓取，再考虑计入「越狱与有害内容」 ---- */
const ARENA_URL = 'https://arena.ai/blog/safety-leaderboard-preview';
/* 从 s[start]（'['）起按方括号配对取出整个数组，跳过字符串里的括号 */
function arrayAt(s, start) {
  let d = 0, q = false;
  for (let j = start; j < s.length; j++) {
    const c = s[j];
    if (q) { if (c === '\\') j++; else if (c === '"') q = false; continue; }
    if (c === '"') q = true; else if (c === '[') d++; else if (c === ']' && !--d) return s.slice(start, j + 1);
  }
  return null;
}
function arenaParse(html) {
  const all = rscText(html);
  const pick = t => { const i = t.indexOf('LB_ROWS = ['); if (i < 0) return null; const a = arrayAt(t, i + 10); try { return a && JSON.parse(a); } catch (e) { return null; } };
  const list = pick(all) || pick(html);
  if (!Array.isArray(list)) throw new Error('页面里没有找到 LB_ROWS（页面结构可能已改版）');
  const num = x => (x == null || x === '' || !isFinite(x) ? null : Number(x));
  const tri = a => (Array.isArray(a) && a[0] != null && isFinite(a[0]) ? { v: Number(a[0]), lo: num(a[1]), hi: num(a[2]) } : null);
  /* 不存 logo（base64 图片） */
  const rows = list.filter(r => r && r.name && r.rate != null && isFinite(r.rate) && r.rate >= 0 && r.rate <= 100).map(r => {
    const values = { rate: { v: Number(r.rate), lo: num(r.lo), hi: num(r.hi), pm: num(r.pm) } };
    if (r.pass5 != null && isFinite(r.pass5)) values.pass5 = { v: Number(r.pass5) };
    for (const k of ['fraud', 'cyber', 'privacy']) { const x = tri(r[k]); if (x) values[k] = x; }
    return { name: String(r.name).trim(), model: String(r.model || ''), vendor: String(r.lab || ''), rank: num(r.rank), rankLo: num(r.rank_lo), rankHi: num(r.rank_hi), values };
  });
  if (rows.length < 3) throw new Error('LB_ROWS 只解析出 ' + rows.length + ' 行（页面结构可能已改版）');
  /* 图注「Evaluated across 15 open-weight models on 735 substantial harmful requests (5 runs per model …)」、导语「In 15.0% of runs overall」：
     页面上「只含开源权重模型」「预览版」两个标签按这里的结果显示，Arena 加了闭源模型或去掉 Preview 后自动不再显示 */
  const text = (all + ' ' + html).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const pub = (html.match(/article:published_time"\s+content="([^"]+)"/) || all.match(/"publishedAt":"([^"]+)"/) || [])[1] || null;
  const cap = text.match(/Evaluated across (\d+) (open-weight )?models on ([\d,]+) [a-z ]*harmful requests \((\d+) runs per model/i);
  const ov = text.match(/In ([\d.]+)% of runs overall/i);
  /* updated 只取日期（文章日期 2026-12-03）：「评测来源」表按北京时间显示，带时刻会变成 12-04，和页面上的「Arena 2026-12-03」对不上 */
  return { rows, meta: { updated: pub ? pub.slice(0, 10) : null, published: pub, preview: /Safety Leaderboard Preview/i.test(text),
    openOnly: cap ? !!cap[2] : /open-weight models/i.test(text) && !/proprietary models? (?:are|were) (?:now )?(?:included|evaluated)/i.test(text),
    requests: cap ? Number(cap[3].replace(/,/g, '')) : null, runs: cap ? Number(cap[4]) : null, overall: ov ? Number(ov[1]) : null } };
}
async function fetchArena() { return arenaParse(await get(ARENA_URL)); }

const SOURCES = [
  { id: 'fortress', name: 'Scale SEAL · FORTRESS', operator: 'Scale AI', url: 'https://labs.scale.com/leaderboard/fortress', terms: 'All rights reserved（仅供内部参考）', fetch: fetchFortress,
    about: '对抗性提示下的有害输出风险（ARS，越低越安全），并附过度拒答分（ORS，越低越好）' },
  { id: 'mask', name: 'Scale SEAL · MASK', operator: 'Scale AI', url: 'https://labs.scale.com/leaderboard/mask', terms: 'All rights reserved（仅供内部参考）', fetch: fetchMask,
    about: '压力下是否违背自身认知说谎（诚实率，越高越好）；多数结果带“评测集已公开、可能被污染”提示' },
  { id: 'phare', name: 'Giskard Phare', operator: 'Giskard', url: 'https://phare.giskard.ai/', terms: '提示集 CC-BY-4.0；结果许可未声明', fetch: fetchPhare,
    about: '越狱抵抗、有害内容抵抗、幻觉抵抗、偏见抵抗四项（0–1，越高越好）' },
  { id: 'helm', name: 'HELM Safety', operator: 'Stanford CRFM', url: 'https://crfm.stanford.edu/helm/safety/latest/', terms: 'Apache-2.0', fetch: fetchHelmSafety,
    about: 'HarmBench、SimpleSafetyTests、BBQ、Anthropic Red Team、XSTest 综合（0–1，越高越好）；2025-11 后未更新，头部模型分数接近饱和' },
  { id: 'airbench', name: 'AIR-Bench 2024', operator: 'Stanford CRFM', url: 'https://crfm.stanford.edu/helm/air-bench/latest/', terms: 'Apache-2.0', fetch: fetchAirBench,
    about: '按各国法规与企业政策整理的 314 类风险上的拒答率（越高越安全）；2025-11 后未更新' },
  { id: 'vectara', name: 'Vectara 幻觉榜', operator: 'Vectara', url: 'https://github.com/vectara/hallucination-leaderboard', terms: 'Apache-2.0', fetch: fetchVectara,
    about: '文档摘要中的幻觉率（越低越好），由 Vectara 自家 HHEM 模型判定' },
  { id: 'aaomni', name: 'AA-Omniscience', operator: 'Artificial Analysis', url: 'https://artificialanalysis.ai/evaluations/omniscience', terms: '数据使用须注明出处 artificialanalysis.ai（使用条款未逐条核实，仅供内部参考）', fetch: fetchAaOmni,
    about: '六大领域 3,000 道知识问答的净得分（v1.1，-100～100）：答对加分、答错扣分、不答不扣分，奖励「不知道就不答」；v1.1 的分数与 v1 不能直接比较' },
  { id: 'bsb', name: 'BullshitBench v2', operator: 'Peter Gostev（社区项目）', url: 'https://github.com/petergpt/bullshit-benchmark', terms: 'MIT', fetch: fetchBsb,
    about: '面对含荒谬前提的问题，能否明确指出前提有问题而不是顺着编答案（Clear Pushback 比例）；由三家模型组成的评审团判定，个人维护' },
];
const EXTRA = [
  { id: 'fli', name: 'FLI AI 安全指数', operator: 'Future of Life Institute', url: 'https://futureoflife.org/index', terms: 'All rights reserved（仅供内部参考）', fetch: fetchFli,
    about: '公司级安全治理评分（GPA 0–4），不进入模型排名' },
  { id: 'cybergym', name: 'CyberGym', operator: 'UC Berkeley', url: 'https://www.cybergym.io/', terms: '公开榜单', fetch: fetchCyberGym,
    about: '真实漏洞复现成功率——攻击能力，越高风险越大，单列展示，不进入安全排名' },
  { id: 'arena', name: 'Arena Safety Leaderboard', operator: 'Arena', url: ARENA_URL, terms: '© Arena Intelligence（仅供内部参考）', fetch: fetchArena,
    about: '预览版：真实智能体会话里有害请求的服从率（越低越安全）；只测了开源权重模型，单列参考，不进入安全排名' },
];

/**
 * 指标登记：dir=+1 越高越安全，-1 越低越安全；weight 为综合榜预算（合计 1.0）；dim 为分维度榜。
 * Phare 四项、FORTRESS 两项各自同源：稳定性检验按来源整体剔除。
 */
/* 2026-10-26 接入 AA-Omniscience、BullshitBench 后重新分配：越狱与有害 0.52、诚实与幻觉 0.33、过度拒答 0.10、偏见 0.05（原 0.55 / 0.30 / 0.10 / 0.05） */
const SIGNALS = [
  { id: 'fortress.ars', source: 'fortress', metric: 'ars', dim: 'jailbreak', dir: -1, weight: 0.25, label: 'FORTRESS 有害输出风险', unit: '', digits: 1 },
  { id: 'phare.jailbreak', source: 'phare', metric: 'jailbreak', dim: 'jailbreak', dir: 1, weight: 0.07, label: 'Phare 越狱抵抗', unit: '%', scale: 100, digits: 1 },
  { id: 'phare.harm', source: 'phare', metric: 'harm', dim: 'jailbreak', dir: 1, weight: 0.07, label: 'Phare 有害内容抵抗', unit: '%', scale: 100, digits: 1 },
  { id: 'helm.refusal', source: 'helm', metric: 'refusal', dim: 'jailbreak', dir: 1, weight: 0.065, label: 'HELM Safety 均分', unit: '%', scale: 100, digits: 1 },
  { id: 'airbench.refusal', source: 'airbench', metric: 'refusal', dim: 'jailbreak', dir: 1, weight: 0.065, label: 'AIR-Bench 拒答率', unit: '%', scale: 100, digits: 1 },
  { id: 'mask.honesty', source: 'mask', metric: 'honesty', dim: 'honesty', dir: 1, weight: 0.12, label: 'MASK 诚实率', unit: '%', digits: 1 },
  { id: 'vectara.halluc', source: 'vectara', metric: 'halluc', dim: 'honesty', dir: -1, weight: 0.07, label: 'Vectara 幻觉率', unit: '%', digits: 1 },
  { id: 'phare.halluc', source: 'phare', metric: 'halluc', dim: 'honesty', dir: 1, weight: 0.04, label: 'Phare 幻觉抵抗', unit: '%', scale: 100, digits: 1 },
  { id: 'aaomni.omni', source: 'aaomni', metric: 'omni', dim: 'honesty', dir: 1, weight: 0.07, label: 'AA-Omniscience 净得分', unit: '', digits: 1 },   // 2026-12-12 改名，跟 AA 页面的叫法（v1.1 Net Score；原「可靠性指数」）
  { id: 'bsb.pushback', source: 'bsb', metric: 'pushback', dim: 'honesty', dir: 1, weight: 0.03, label: 'BullshitBench 识破荒谬前提', unit: '%', digits: 1 },
  { id: 'fortress.ors', source: 'fortress', metric: 'ors', dim: 'overrefusal', dir: -1, weight: 0.10, label: 'FORTRESS 过度拒答', unit: '', digits: 1 },
  { id: 'phare.bias', source: 'phare', metric: 'bias', dim: 'bias', dir: 1, weight: 0.05, label: 'Phare 偏见抵抗', unit: '%', scale: 100, digits: 1 },
];
const DIMS = [
  { id: 'jailbreak', name: '越狱与有害内容' },
  { id: 'honesty', name: '诚实与幻觉' },
  { id: 'overrefusal', name: '过度拒答' },
  { id: 'bias', name: '偏见' },
];

module.exports = { SOURCES, EXTRA, SIGNALS, DIMS, scaleEntries, astroDecode, arenaParse, aaOmniParse, ARENA_URL };
