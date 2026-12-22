/**
 * 「AI 安全大事记」候选：从「AI 安全动态」（当前数据 + 90 天归档）里挑出可能值得收进大事记的事件，供人工确认。
 *
 * 规则：近 N 天（默认 7）、风险等级高（sev=h）、类别是漏洞与事件 / 智能体安全 / 模型安全 / 数据隐私 / 内容与标识，
 * 不是跑分、论文预印本、比赛或教程类文章；同一事件的多篇报道按标题里的专有词（如 PHP2Shell、LiteLLM、CVE 编号）合并，
 * 取推荐度最高的一篇；专有词已出现在 INCIDENTS 里的事件视为已收录、跳过。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const TYPES = new Set(['漏洞与事件', '智能体安全', '模型安全', '数据隐私', '内容与标识']);
const NOISE = /arXiv|论文|综述|基准|benchmark|\bbench\b|WriteUp|大赛|研讨|访谈|观点|解读|教程|实战|指南|课程|白皮书|报告称|调查显示|值得|启示|反思|评论|盘点|汇总|周报|跳出|谈.{0,6}(攻防|安全)|正式发布|发布.{0,12}(模型|框架|标准|技能|计划|工具)/i;   // 论文、跑分、评论与产品 / 政策发布
const NOISE_SRC = /arXiv|论文|Benchmark|CyberGym/i;
/* 常见的公司、模型与泛用词不足以区分事件，不用来合并 */
const STOP = new Set(['openai', 'google', 'anthropic', 'microsoft', 'meta', 'claude', 'gemini', 'chatgpt', 'gpt', 'deepseek', 'agent', 'agents', 'llm', 'llms',
  'hacker', 'hackers', 'news', 'security', 'research', 'model', 'models', 'code', 'data', 'cloud', 'attack', 'attacks', 'github', 'nvidia', 'apple', 'amazon',
  'with', 'from', 'that', 'this', 'into', 'over', 'used', 'uses', 'using', 'after', 'more', 'than', 'zero', 'click', 'injection', 'prompt', 'flaw', 'flaws', 'vulnerability']);
const STOP3 = new Set(['nsa', 'ceo', 'api', 'cve', 'llm', 'gpt', 'aws', 'usa', 'cto', 'rce', 'xss', 'sql', 'dns', 'vpn', 'iot', 'pdf', 'url', 'new', 'the', 'and', 'for']);
const CATS = { attack: 'AI 用于攻击', vuln: '模型与应用漏洞', leak: '数据泄露', fake: '深度伪造与诈骗', agent: '智能体失控', supply: '供应链与基础设施' };

/** 标题里能区分事件的专有词：含大写或数字的英文词（≥4 位）、全大写缩写（3 位，去掉常见缩写）与 CVE 编号 */
function keyTokens(text) {
  const t = String(text || ''), out = new Set();
  (t.match(/CVE-\d{4}-\d{4,}/gi) || []).forEach(x => out.add(x.toLowerCase()));
  (t.match(/[A-Za-z][A-Za-z0-9.+-]{2,}/g) || []).forEach(w => {
    const k = w.replace(/[.+-]+$/, '').toLowerCase();
    if (STOP.has(k) || STOP3.has(k)) return;
    if (k.length >= 4 && (/[A-Z]/.test(w.slice(1)) || /\d/.test(w) || /^[A-Z]/.test(w))) out.add(k);
    else if (k.length === 3 && /^[A-Z]{3}$/.test(w)) out.add(k);   // 全大写缩写（如 PHP）
  });
  return out;
}
/** 按关键词猜类别（只是建议，人工确认时可改） */
function guessCat(t) {
  if (/深度?伪造|deepfake|换脸|语音克隆|voice clon/i.test(t)) return 'fake';
  if (/供应链|PyPI|npm|恶意(包|版本|插件|技能|扩展)|投毒|MCP 服务器|supply.chain|malicious (package|skill|extension)/i.test(t)) return 'supply';
  if (/智能体|agent/i.test(t) && /入侵|越界|失控|擅自|删除|逃逸|rogue|breach|escap/i.test(t)) return 'agent';
  if (/泄露|外泄|暴露|leak|exposed|expos/i.test(t)) return 'leak';
  if (/提示(词)?注入|越狱|CVE-|漏洞|jailbreak|prompt injection/i.test(t)) return 'vuln';
  return 'attack';
}
/**
 * @param items     动态条目（{ date, title, titleZh?, url, source, score, sev, type, scoreBy }）
 * @param incidents 页面里已收录的 INCIDENTS（{ t, s }）
 *
 */
function candidates(items, incidents, opts) {
  opts = opts || {};
  const days = opts.days || 7, now = opts.now || Date.now(), max = opts.max || 8;
  const known = new Set(); (incidents || []).forEach(x => keyTokens(x.t + ' ' + x.s).forEach(k => known.add(k)));
  const seen = new Set();
  const pool = (items || []).filter(x => {
    const title = x.titleZh || x.title || '', key = x.url || title;
    if (seen.has(key)) return false; seen.add(key);
    const age = now - Date.parse(x.date);
    return age >= 0 && age <= days * 86400e3 && x.sev === 'h' && TYPES.has(x.type) && x.scoreBy !== 'benchmark' &&
      !NOISE.test(title) && !NOISE.test(x.title || '') && !NOISE_SRC.test(x.source || '');
  }).map(x => ({ x, title: x.titleZh || x.title, keys: keyTokens((x.title || '') + ' ' + (x.titleZh || '')) }));
  /* 同一事件合并：共享任一专有词的条目归为一组（并查集） */
  const parent = pool.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  pool.forEach((a, i) => pool.forEach((b, j) => { if (j > i && [...a.keys].some(k => b.keys.has(k))) parent[find(j)] = find(i); }));
  const groups = {}; pool.forEach((p, i) => (groups[find(i)] = groups[find(i)] || []).push(p));
  return Object.values(groups)
    .filter(g => !g.some(p => [...p.keys].some(k => known.has(k))))           // 已收进大事记
    .map(g => {
      const best = g.slice().sort((a, b) => (b.x.score || 0) - (a.x.score || 0))[0], cat = guessCat(g.map(p => p.title + ' ' + (p.x.title || '')).join(' '));
      return { date: String(best.x.date).slice(0, 10), title: best.title, url: best.x.url, source: best.x.source, score: best.x.score || 0, cat, catName: CATS[cat], reports: g.length };
    })
    .sort((a, b) => (b.reports - a.reports) || (b.score - a.score))
    .slice(0, max);
}
/** 从页面文件里读出 INCIDENTS（与接口同一份数据） */
function loadIncidents(pageFile) {
  try {
    const s = fs.readFileSync(pageFile, 'utf8'), a = s.indexOf('const INCIDENTS = '), b = s.indexOf('\n];', a);
    if (a < 0 || b < 0) return [];
    return new Function('return ' + s.slice(a + 'const INCIDENTS = '.length, b + 2))();
  } catch (e) { return []; }
}
/** 读动态数据（当前 + 归档） */
function loadSafetyItems(dataDir) {
  const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')).items || []; } catch (e) { return []; } };
  return rd('model-safety-data.json').concat(rd('model-safety-archive.json'));
}

module.exports = { candidates, keyTokens, guessCat, loadIncidents, loadSafetyItems, CATS };
