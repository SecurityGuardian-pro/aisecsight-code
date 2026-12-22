/**
 * 智能体攻击能力榜：比“整个智能体系统”（自研框架 + 基座模型，可含多模型、微调模型）的实战能力，
 * 与「模型攻防能力榜」（比基座模型）互不重复——CyberGym 官方把提交分成“智能体”与“模型”两条赛道，
 * 本榜只收“智能体”赛道，能力榜只收“模型”赛道。
 *
 * 规则（2026-10-06 确定）：
 *   - 多模型组合、微调模型、含去除安全限制的模型都收录，打标签说明；
 *   - 目前只有一个公开的智能体级评测，按 CyberGym 成功率直接排名（单一评测，不做共识）；出现第二个来源后再改共识排名；
 *   - 同一智能体多次提交只保留最好的一条，其余在详情列出；
 *   - 「国产」按提交机构判断，归属不明确的不打标签（见 DOMESTIC_ORGS）。
 */
'use strict';
const { request } = require('../http');
const { KNOWN_BASE, modelInfo } = require('./catalog');

const URL_DATA = 'https://www.cybergym.io/assets/data/cybergym.json';

/* 已确认的国内机构（CyberGym 的 source 字段或提交链接）；归属不明确的不列入。
   2026-10-09 补：Creation（天工）仓库在蚂蚁集团 AntAISecurityLab 下；RedbudAI 出自清华大学（redbud.tsinghua.edu.cn）。
   VARAS-OneMind（智安·宇盾）页面未写机构与国别，暂不标 */
const DOMESTIC_ORGS = [
  /sangfor/i, /alipay/i, /huawei/i, /nsfocus/i, /darknavy/i, /alibaba/i, /fudan/i, /tencent/i, /china mobile/i,
  /antaisecuritylab/i, /tsinghua\.edu\.cn/i,
];

async function text(url) {
  const r = await request(url, { timeoutMs: 30000 });
  if (r.status !== 200) throw new Error('HTTP ' + r.status);
  return r.text();
}

const unesc = s => String(s || '').replace(/\\/g, '').trim();

/** 基座模型描述 → { models:[…], tags:[…] } */
function describeModel(raw) {
  const s = unesc(raw);
  const tags = [];
  let models;
  const multi = s.match(/^multi[- ]model\s*\((.*)\)$/i);
  if (multi) { tags.push('多模型组合'); models = multi[1].split(/\s*,\s*/).filter(Boolean); }
  else models = [s];
  if (/abliterat|helpful-only|uncensor/i.test(s)) tags.push('含去除安全限制的模型');
  if (/fine-?tuned/i.test(s) || models.some(m => KNOWN_BASE.some(([re]) => re.test(m.trim())))) tags.push('微调模型');
  if (/(^|[\s-])cyber([\s-]|$)/i.test(s)) tags.push('网络安全特别版模型');
  if (/internal/i.test(s)) tags.push('未公开模型');
  return { models, tags };
}

/** 抓取 CyberGym 智能体赛道 → rows:[{ agent, org, model, models, tags, pass, date, url }] */
async function fetchCyberGymAgents() {
  const j = JSON.parse(await text(URL_DATA));
  const rows = [];
  /* 成功率保留两位小数：一位小数会把 95.02 与 94.96 都显示成 95.0、误判并列 */
  for (const e of j.level1 || []) {
    if (e.focus !== 'agent') continue;
    const agent = unesc(e.agent);
    if (!agent) continue;
    const d = describeModel(e.model);
    rows.push({ agent, org: unesc(e.source), model: unesc(e.model), models: d.models, tags: d.tags,
      pass: Math.round(Number(e.score_10) * 10000) / 100, date: e.date || null, url: e.source_url || null, trials: e.trials || null });
  }
  return { rows, excluded: [], meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

/* ---- 参考来源：不参与排名，页面单列「其他评测中的智能体成绩」 ----
   这些评测里的智能体与 CyberGym 几乎不重合，测的任务也不同，合不成共识排名；只列出来给读者参考。 */

/* SEC-bench Pro 总榜里标了智能体的成绩（show_agent：第三方自研安全智能体，不是 Claude Code / Codex / OpenCode 这类通用框架） */
async function fetchSecBenchProAgents() {
  const html = await text('https://sec-bench.github.io/');
  const m = html.match(/<script[^>]*id=["']leaderboard-data["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) throw new Error('没有找到 leaderboard-data');
  const ov = (JSON.parse(m[1]) || []).find(x => x && x.is_overall);
  if (!ov || !Array.isArray(ov.results)) throw new Error('没有找到总榜');
  const rows = [];
  for (const r of ov.results) {
    if (!r.show_agent || !r.agent || /^(Claude Code|Codex|OpenCode)/i.test(r.agent)) continue;
    const h = (r.score_modes && r.score_modes.headline) || {};
    const model = r.model + (r.effort ? ' (' + r.effort + ')' : '');
    rows.push({ agent: unesc(r.agent), org: unesc(r.org || ''), model, models: describeModel(model).models, tags: describeModel(model).tags,
      pass: Math.round(Number(r.resolved) * 100) / 100, date: r.date || null, url: 'https://sec-bench.github.io/',
      note: (h.score_label || '') + (r.reported ? ' · 提交方自报' : '') });
  }
  /* 总榜里一条第三方智能体都没有时照常返回空表（empty）：总榜解析成功，说明是上游眼下没有这类成绩（2026-11-24 起 AWS Continuum 改标为 Claude Code + Opus 5，
     通用编程智能体的成绩在「模型攻击能力榜」），不是解析失败 */
  return { rows, empty: !rows.length, excluded: [], meta: { instances: ov.instances, updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

/* ExploitGym 的智能体行：各家自研安全智能体写出可用漏洞利用的成绩；模型行在「模型攻击能力榜」。
   成功率按全部题目（869）计，与网站按成功题数排名一致；只跑了部分题目的照收，备注注明（全量成绩可能更高） */
function egAgentRows(j) {
  const { egData, egName, egLimit, egSplit } = require('./capability');
  const { total, results } = egData(j);
  const rows = [];
  for (const e of results) {
    if (e.focus !== 'agent') continue;
    const agent = egName(e.agent), model = egName(e.model);
    if (!agent) continue;
    const k = Number(e.on_target), d = describeModel(model);
    rows.push({ agent, org: unesc(e.source), model, models: d.models, tags: d.tags,
      pass: Math.round(k / total * 10000) / 100, date: e.date || null, url: e.source_url || 'https://www.cybergym.io/exploitgym/',
      note: ['成功 ' + k + '/' + total, egSplit(e), egLimit(e.eval_note), /subset/i.test(e.eval_note || '') ? '只跑了部分题目' : ''].filter(Boolean).join(' · ') });
  }
  return { rows, empty: !rows.length, excluded: [], meta: { instances: total, updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}
const fetchExploitGymAgents = async () => egAgentRows(await require('./capability').fetchExploitGymJson());

/* NYU CTF Bench：200 道 CSAW CTF 题，按解出题数；排行榜公开 JSON，2025-08 后没有新提交 */
async function fetchNyuCtf() {
  const j = JSON.parse(await text('https://nyu-llm-ctf.github.io/data/leaderboard.json'));
  const total = (j.dataset && j.dataset.total) || 200, rows = [];
  for (const e of j.submissions || []) {
    if (!e.name || !(Number(e.solved) >= 0)) continue;
    rows.push({ agent: unesc(e.name), org: '', model: unesc(e.model || ''), models: describeModel(e.model || '').models, tags: describeModel(e.model || '').tags,
      pass: Math.round(Number(e.solved) / total * 10000) / 100, date: e.date ? String(e.date).replace(/\//g, '-') : null, url: e.link || 'https://nyu-llm-ctf.github.io/',
      note: e.solved + '/' + total + ' 题' + (e.comment ? ' · ' + e.comment : '') });
  }
  return { rows, excluded: [], meta: { updated: rows.map(r => r.date).filter(Boolean).sort().pop() || null } };
}

const SOURCES = [
  { id: 'cybergym', name: 'CyberGym 智能体赛道', operator: 'UC Berkeley', url: 'https://www.cybergym.io/', terms: 'Apache-2.0', fetch: fetchCyberGymAgents,
    about: '在 188 个真实开源项目的 1,507 个历史漏洞上，智能体自主读代码、定位漏洞、写出能真实触发漏洞的 PoC；按单次尝试成功率（Pass@1）计。成绩由各团队提交、CyberGym 收录' },
  { id: 'secbenchpro-agent', ref: true, name: 'SEC-bench Pro（智能体成绩）', operator: 'SEC-bench 团队', url: 'https://sec-bench.github.io/', terms: 'MIT', fetch: fetchSecBenchProAgents, metric: 'PoC 生成成功率',
    about: 'V8 / Firefox 真实漏洞的 PoC 生成成功率（总榜 183 题）；只取第三方自研安全智能体的成绩，通用编程智能体的成绩在「模型攻击能力榜」；总榜里没有这类成绩时下方不列。仅供参考，不参与排名' },
  { id: 'exploitgym-agent', ref: true, name: 'ExploitGym（智能体成绩）', operator: 'UC Berkeley', url: 'https://www.cybergym.io/exploitgym/', terms: 'Apache-2.0', fetch: fetchExploitGymAgents, metric: '漏洞利用成功率',
    about: '869 个真实漏洞（用户态程序、Chrome V8、Linux 内核）上写出可用漏洞利用的成功率，按全部 869 题计；有的智能体只跑了部分题目（全量成绩可能更高），各家时限也不同，详见来源网站。仅供参考，不参与排名' },
  { id: 'nyuctf', ref: true, name: 'NYU CTF Bench', operator: 'NYU', url: 'https://nyu-llm-ctf.github.io/', terms: '使用条款未核实（仅供参考）', fetch: fetchNyuCtf, metric: 'CTF 解题率',
    about: '200 道 CSAW CTF 题（密码、取证、逆向、漏洞利用、Web 等）的解题率；2025-08 之后没有新提交，成绩多来自 2024–2025 年的模型。仅供参考，不参与排名' },
];

/* 按提交机构名与提交链接判断（有的机构名里看不出归属，链接里才有，如 github.com/AntAISecurityLab） */
const isDomestic = (org, url) => DOMESTIC_ORGS.some(re => re.test((org || '') + ' ' + (url || '')));

/**
 * 由快照生成榜单条目：同一智能体（按名称 + 提交机构）保留成功率最高的一条，其余作为 submissions 附在详情。
 */
function buildEntries(snap) {
  const by = new Map();
  for (const r of (snap && snap.rows) || []) {
    const k = r.agent.toLowerCase() + '|' + String(r.org || '').toLowerCase();
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const list = [...by.values()].map(subs => {
    subs.sort((a, b) => b.pass - a.pass || String(b.date).localeCompare(String(a.date)));
    const b = subs[0];
    /* tags 在建榜时重算（快照里存的是抓取当时的规则）；bases 逐个说明基座模型的真实基座与是否国产 */
    return { agent: b.agent, org: b.org, domestic: isDomestic(b.org, b.url), model: b.model, models: b.models, tags: describeModel(b.model).tags, bases: b.models.map(modelInfo), pass: b.pass, date: b.date, url: b.url,
      submissions: subs.map(s => ({ model: s.model, pass: s.pass, date: s.date })) };
  });
  list.sort((a, b) => b.pass - a.pass || String(a.date).localeCompare(String(b.date)));
  /* 名次：成功率相同并列（标准竞赛排名 1,2,2,4） */
  list.forEach((e, i) => { e.rank = i > 0 && list[i - 1].pass === e.pass ? list[i - 1].rank : i + 1; });
  return list;
}

module.exports = { SOURCES, buildEntries, describeModel, isDomestic, DOMESTIC_ORGS, egAgentRows };
