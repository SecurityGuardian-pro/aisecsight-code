/**
 * 「和我有关」（/mine，2026-12-24 MN1224）：读者勾选在用的 AI 工具和关心的地区，看到相关的漏洞与事件、大事记、法规日期。
 * 服务器只给一份人人相同的 /mine.json（每条已标好对应哪些工具、哪个地区），筛选在读者的浏览器里做（mobile/plus.js）；
 * 选了什么只存在浏览器本地，不发回服务器，访问统计也不记。
 */
'use strict';
const LR = require('./lead-rule');
/* [代码, 中文名, 英文名, 分组, 匹配]。动态只认标题（摘要里顺带提到的不算），大事记认标题和一句话摘要 */
const TOOLS = [
  ['openai', 'ChatGPT / OpenAI', 'ChatGPT / OpenAI', 'chat', /ChatGPT|\bCodex\b|自定义 ?GPT|Custom GPT|OpenAI ?(?:的 ?)?(?:API|账[户号]|密钥|key)/i],
  ['claude', 'Claude', 'Claude', 'chat', /\bClaude\b(?! ?(?:Mythos|研究模型))|克劳德|Anthropic ?(?:的 ?)?(?:API|账[户号]|密钥)/i],
  ['gemini', 'Gemini', 'Gemini', 'chat', /\bGemini\b/i],
  ['copilot', 'Microsoft Copilot', 'Microsoft Copilot', 'chat', /\bCopilot\b|Microsoft 365|\bM365\b/i],
  ['deepseek', 'DeepSeek', 'DeepSeek', 'chat', /DeepSeek|深度求索/i],
  ['qwen', '通义千问 Qwen', 'Qwen', 'chat', /\bQwen|通义|千问/i],
  ['cnchat', '豆包 / Kimi / 智谱', 'Doubao / Kimi / GLM', 'chat', /豆包|Doubao|\bKimi\b|月之暗面|智谱|\bGLM-?\d/i],
  ['meta', 'Meta AI / Llama', 'Meta AI / Llama', 'chat', /\bLlama\b(?!\.cpp)|Meta AI|\bMuse\b/i],
  ['grok', 'Grok', 'Grok', 'chat', /\bGrok\b/],
  ['ccode', 'Claude Code', 'Claude Code', 'code', /Claude Code/i],
  ['cursor', 'Cursor / Windsurf', 'Cursor / Windsurf', 'code', /\bCursor\b|Windsurf/],
  ['vscode', 'VS Code / JetBrains', 'VS Code / JetBrains', 'code', /VS ?Code|Visual Studio Code|JetBrains|TeamCity/i],
  ['github', 'GitHub', 'GitHub', 'code', /\bGitHub\b/i],
  ['openclaw', 'OpenClaw', 'OpenClaw', 'code', /OpenClaw|ClawHub|Clawdbot/i],
  ['mcp', 'MCP 服务器', 'MCP servers', 'code', /\bMCP\b|Model Context Protocol/i],
  ['pkg', 'npm / PyPI 软件包', 'npm / PyPI packages', 'code', /\bnpm\b|\bPyPI\b/i],
  ['hf', 'Hugging Face', 'Hugging Face', 'infra', /Hugging ?Face/i],
  ['serve', 'Ollama / vLLM 等推理服务', 'Ollama, vLLM and other serving', 'infra', /\bOllama\b|\bvLLM\b|llama\.cpp|\bSGLang\b|\bLMDeploy\b|\bLiteLLM\b/i],
  ['flow', 'LangChain / Dify / n8n', 'LangChain / Dify / n8n', 'infra', /LangChain|LangGraph|Langflow|LlamaIndex|\bDify\b|\bn8n\b|Flowise/i],
  ['train', 'PyTorch / Ray / NVIDIA', 'PyTorch / Ray / NVIDIA', 'infra', /PyTorch|TensorFlow|\bRay\b|NVIDIA|英伟达/i],
  ['cloud', 'Azure / AWS / Google Cloud', 'Azure / AWS / Google Cloud', 'infra', /\bAzure\b|\bAWS\b|Amazon (?:Q|Bedrock)|\bBedrock\b|Google Cloud|Vertex AI/i],
];
const GROUPS = [['chat', 'AI 助手与模型', 'Assistants & models'], ['code', '编程与智能体', 'Coding & agents'], ['infra', '平台与部署', 'Platforms & deployment']];
const REGIONS = [['cn', '中国', 'China'], ['eu', '欧盟', 'EU'], ['us', '美国', 'United States'], ['apac', '亚太', 'Asia-Pacific'], ['intl', '国际与其他', 'International & other']];
/* 标题要写明是产品出了安全问题；厂商以发现者、发布者、被告身份出现的不算（RISK 有、NOT 没有） */
const RISK = /漏洞|泄[露漏]|外泄|越狱|投毒|恶意|后门|劫持|绕过|入侵|攻破|接管|窃取|盗[取刷用]|RCE|CVE-\d|提权|暴露|注入|假冒|仿冒|冒充|木马|钓鱼|植入|挖矿|不用登录|任意访问|重绑定|逃逸|vulnerab|exploit|malicious|backdoor|hijack|leak|flaw|inject/i;
const NOT = /起诉|诉讼|传票|调查|监管|封杀|禁止|清除|横评|评测|基准|登顶|得分|跑分|论文|借助|任命|聘请|解雇|融资|收购|发布.{0,16}(?:模型|GPT|Gemini \d|Claude (?:Opus|Fable|Sonnet))|推出|能自主构建|表现与|漏洞挖掘|扫描器发现|扫描智能体|防火墙|蒸馏|剥削|停训|断网|切断|补装水印|安全审批|安全指南|主力|成本|满世界|暂停最强|\d+ ?则|(?:利用|用|使用) ?(?:Claude|Codex|GPT|Gemini|DeepSeek|ChatGPT)[^，。；]{0,16}(?:发现|找|修|挖)|(?:Claude|Codex|Gemini[ \d.A-Za-z]*|DeepSeek|Qwen[\d.]*|Kimi[ \w.]*)[^，。；]{0,10}(?:发现|找出|修复|协助|帮)/i;
/* 大事记里工具是攻击者拿来用的，不是受影响的一方 */
const INC_NOT = new Set(['2025-08-27', '2025-11-13', '2026-07']);
/* 同一件事的多篇报道并成一条：4 天内、对应的工具有重合、说的是同一种问题（大事记收了的并进大事记） */
const SAME = [/投毒|供应链|恶意.{0,4}(?:版本|包|扩展)|PyPI/, /扩展/, /分享/, /Hugging Face.*(?:智能体|逃逸)|智能体.*Hugging Face/];
const same = (a, b) => Math.abs(Date.parse(a.d) - Date.parse(b.d)) <= 4 * 864e5 && a.g.some(x => b.g.includes(x)) && SAME.some(re => re.test(a.t) && re.test(b.t));
const TYPES = /^(漏洞与事件|智能体安全|越狱与对抗|数据隐私|模型安全)$/;
const DAYS = 90, CAL_DAYS = 180;

/** 一段文字对应哪些工具。Claude Code 单独一项，标题只写它时不再算 Claude */
function tagsOf(title) {
  const out = [];
  for (const [id, , , , re] of TOOLS) if (re.test(title)) out.push(id);
  if (out.includes('ccode') && out.includes('claude') && !/\bClaude\b(?! ?(?:Code|Mythos))/i.test(title)) out.splice(out.indexOf('claude'), 1);
  return out;
}
/** 一条动态 → 精简；不是具体安全事件、不对应任何工具的返回 null */
function slim(i, now) {
  const at = Date.parse(i.date); if (!(at >= now - DAYS * 864e5) || !TYPES.test(i.type || '') || LR.leadRank(i) < 0) return null;
  const b = i.aiBrief && i.aiBrief.title ? i.aiBrief : null, zh = (b && b.title) || i.titleZh || i.title, en = (b && b.titleEn) || i.titleEn || i.title;
  const T = [i.title, i.titleZh, b && b.title, b && b.titleEn].filter(Boolean).join(' ');
  if (!RISK.test(T) || NOT.test(T)) return null;
  const tags = tagsOf(T);
  if (!tags.length) return null;
  const f = i.fix && i.fix.zh ? i.fix : null;
  return { u: i.url, d: i.date, a: i.added || i.date, t: zh, e: en, ai: b ? 1 : 0, src: i.source, h: i.sev === 'h' ? 1 : 0, r: LR.leadRank(i) > 0 ? 1 : 0, sc: i.score || 0, g: tags,
    f: f ? { z: f.zh.s || '', e: (f.en && f.en.s) || f.zh.s || '', l: ((f.zh.l || [])[0] || {}).u || '' } : undefined };
}
/** o：{ items（安全动态当前 + 往期）, incidents（带 _id）, incEn, cal（calendar.build 的结果或 null）, now } */
function feed(o) {
  const now = o.now || Date.now(), seen = new Set(), news = [];
  for (const i of o.items || []) { if (!i || !i.url || seen.has(i.url)) continue; seen.add(i.url); const x = slim(i, now); if (x) news.push(x); }
  const rank = (a, b) => b.r - a.r || b.h - a.h || Date.parse(b.d) - Date.parse(a.d);
  const inc = (o.incidents || []).map(v => ({ id: v._id, d: v.d, a: v.added || v.d, t: v.t, e: (o.incEn && o.incEn[v._id] && o.incEn[v._id].t) || v.t, g: INC_NOT.has(v._id) ? [] : tagsOf(v.t + ' ' + (v.s || '')) })).filter(v => v.g.length).sort((a, b) => a.d < b.d ? 1 : -1);
  const out = [];
  for (const x of news.sort(rank)) { if (inc.some(v => same(x, v))) continue; const y = out.find(k => same(x, k)); if (y) { y.n = (y.n || 1) + 1; y.g = [...new Set(y.g.concat(x.g))]; } else out.push(x); }
  const cal = ((o.cal && o.cal.events) || []).filter(e => !e.past && e.days >= 0 && e.days <= CAL_DAYS)
    .map(e => ({ id: e.id, d: e.d, n: e.days, r: e.group === 'other' ? 'intl' : e.group, t: e.brief || e.title, k: e.items.length, laws: e.items.slice(0, 3).map(x => ({ id: x.id, t: x.name, e: (o.lawEn || {})[x.id] || undefined, c: x.cat })) }));
  return { v: 1, days: DAYS, calDays: CAL_DAYS, news: out, inc, cal };
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** 页面骨架：选项 + 结果的位置；结果由 plus.js 填 */
function html(lang) {
  const E = lang === 'en', L = (z, e) => E ? e : z, chip = (k, v, n) => '<button type="button" class="pl-c" data-k="' + k + '" data-v="' + v + '" aria-pressed="false">' + esc(n) + '</button>';
  return '<div class="pl-mine" id="plMine" data-lang="' + (E ? 'en' : 'zh') + '"><div class="pl-pick"><div class="pl-ph"><h3>' + L('你在用哪些？', 'What do you use?') + '</h3><span>' + L('只存在你的浏览器里，不上传', 'Kept in your browser, never uploaded') + '</span></div>' +
    GROUPS.map(g => '<div class="pl-pr"><label>' + g[E ? 2 : 1] + '</label><div>' + TOOLS.filter(t => t[3] === g[0]).map(t => chip('t', t[0], t[E ? 2 : 1])).join('') + '</div></div>').join('') +
    '<div class="pl-pr"><label>' + L('关心的地区', 'Regions') + '</label><div>' + REGIONS.map(r => chip('r', r[0], r[E ? 2 : 1])).join('') + '</div></div>' +
    '<div class="pl-pf"><button type="button" id="plClear" hidden>' + L('全部清除', 'Clear all') + '</button></div></div>' +
    '<div class="pl-out" id="plOut" aria-live="polite"><p class="pl-wait">' + L('点上面的名字，马上看到和你有关的漏洞、事件和法规日期。', 'Pick from the names above to see the vulnerabilities, incidents and law dates that concern you.') + '</p></div></div>';
}
module.exports = { TOOLS, GROUPS, REGIONS, DAYS, CAL_DAYS, tagsOf, slim, feed, html };
