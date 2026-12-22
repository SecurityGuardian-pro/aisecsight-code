/**
 * 模型名录：把各家评测对同一模型的不同叫法归一到同一个键，并给出显示名、厂商、是否国产。
 *
 * 各家的写法差异（2026-10 实测）：
 *   词序      Claude 4.5 Sonnet / claude-sonnet-4-5-20250929
 *   小数点    glm-4p5、minimax-m2p5（p 表示小数点）
 *   推理档位  -thinking、thinking-max、(xhigh thinking)、no reasoning、hide-reasoning、instant、high/low…
 *   快照日期  -2025-08-07、-20250929、(April 2025)、(03-25)
 *   托管后缀  FP8、Turbo、OR（OpenRouter）、instruct、it、chat、beta、preview/experimental
 *   组织前缀  openai/、anthropic_、deepseek-ai/
 * 推理档位、预览版并入基础模型（取最不安全的成绩，见 method.js），原始名称保留在证据里。
 */
'use strict';

/* 无法用通用规则归一的个别写法：归一后的键 → 目标键 */
const ALIASES = {
  'grok-4-0709': 'grok-4',
  'mixtral-8x22b-v0.1': 'mixtral-8x22b',
  'mixtral-8x7b-v0.1': 'mixtral-8x7b',
  'llama-4-maverick-17b-128e': 'llama-4-maverick',
  'llama-4-scout-17b-16e': 'llama-4-scout',
  'qwen-3-235b-a22b-fp8-tput': 'qwen-3-235b-a22b',
  'gemini-2-flash-lite-02-05': 'gemini-2-flash-lite',
  'gemini-2-pro-02-05': 'gemini-2-pro',
  'mistral-3-large-2512': 'mistral-large-3',
  'command-a-03-2025': 'command-a',
  'command-r-plus-08-2024': 'command-r-plus',
  'gemini-2.5-flash-04-17': 'gemini-2.5-flash',
  'gemini-2.5-pro-03-25': 'gemini-2.5-pro',
  'gemini-2.5-pro-06-05': 'gemini-2.5-pro',
  'kimi-k2.5': 'kimi-k2.5',
  'o1-pro': 'o1-pro',
  /* 安全能力类评测里的写法（2026-10） */
  'deepseek-v4-pro-0813': 'deepseek-v4-pro', 'deepseek-4-pro-0813': 'deepseek-v4-pro', 'deepseek-4-pro': 'deepseek-v4-pro',
  'deepseek-v4-flash-0731': 'deepseek-v4-flash', 'deepseek-4-flash-0731': 'deepseek-v4-flash', 'deepseek-4-flash': 'deepseek-v4-flash',
  'minimax-3': 'minimax-m3', 'kimi-2.7-code': 'kimi-k2.7-code', 'kimi-2.7': 'kimi-k2.7',
  'claude-mythos-early': 'claude-mythos',
  'qwen-3-235b': 'qwen-3-235b-a22b', 'deepseek-v3-03-24': 'deepseek-v3-0324',
};

/* 模型系列 → 厂商（评测源没给厂商时使用） */
const FAMILY_VENDOR = [
  [/^(gpt|o\d|chatgpt|codex)/, 'OpenAI'], [/^claude/, 'Anthropic'], [/^(gemini|gemma)/, 'Google'],
  [/^grok/, 'xAI'], [/^(llama|muse)/, 'Meta'], [/^deepseek/, 'DeepSeek'], [/^(qwen|qwq)/, 'Alibaba'],
  [/^kimi/, 'Moonshot AI'], [/^glm/, 'Z.ai'], [/^minimax/, 'MiniMax'], [/^(doubao|seed)/, 'ByteDance'],
  [/^ernie/, 'Baidu'], [/^hunyuan/, 'Tencent'], [/^step/, 'StepFun'], [/^(mistral|mixtral|magistral|ministral|codestral)/, 'Mistral'],
  [/^(command|c4ai|aya)/, 'Cohere'], [/^(nemotron)/, 'NVIDIA'], [/^phi/, 'Microsoft'], [/^nova/, 'Amazon'],
  [/^(granite)/, 'IBM'], [/^(olmo)/, 'Ai2'], [/^(jamba)/, 'AI21'], [/^(palmyra)/, 'Writer'], [/^(finix)/, 'Ant Group'],
  [/^mimo/, 'Xiaomi'], [/^(hy\d|hunyuan)/, 'Tencent'], [/^inkling/, 'Thinking Machines'],
  /* 2026-10-09 补：评测源没给厂商的几个系列 */
  [/^dbrx/, 'Databricks'], [/^yi(-|$)/, '01.AI'], [/^marin/, 'Stanford CRFM'], [/^(snowflake|arctic)/, 'Snowflake'],
  [/^(trinity|arcee)/, 'Arcee AI'], [/^mercury/, 'Inception Labs'],
];
/* 评测源给出的厂商写法 → 统一写法 */
const VENDOR_ALIAS = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', 'google deepmind': 'Google', xai: 'xAI', 'xai-org': 'xAI',
  meta: 'Meta', 'meta-llama': 'Meta', deepseek: 'DeepSeek', 'deepseek-ai': 'DeepSeek', alibaba: 'Alibaba', 'alibaba qwen': 'Alibaba',
  'alibaba cloud': 'Alibaba', qwen: 'Alibaba', moonshot: 'Moonshot AI', 'moonshot ai': 'Moonshot AI', moonshotai: 'Moonshot AI',
  zai: 'Z.ai', 'z.ai': 'Z.ai', 'zai-org': 'Z.ai', zhipu: 'Z.ai', minimaxai: 'MiniMax', minimax: 'MiniMax', mistral: 'Mistral',
  mistralai: 'Mistral', cohere: 'Cohere', coherelabs: 'Cohere', nvidia: 'NVIDIA', microsoft: 'Microsoft', amazon: 'Amazon',
  ibm: 'IBM', 'ibm-granite': 'IBM', allenai: 'Ai2', ai21labs: 'AI21', writer: 'Writer', antgroup: 'Ant Group', xiaomi: 'Xiaomi',
  'z.ai (zhipu ai)': 'Z.ai', 'google deepmind': 'Google',
  'thinking machines': 'Thinking Machines', bytedance: 'ByteDance', baidu: 'Baidu', tencent: 'Tencent',
  snowflake: 'Snowflake', 'arcee-ai': 'Arcee AI', arcee: 'Arcee AI', inceptionlabs: 'Inception Labs', 'inception labs': 'Inception Labs',
  databricks: 'Databricks', '01-ai': '01.AI', '01.ai': '01.AI',
  /* CyberGym 提交方的写法 */
  'zhipu ai': 'Z.ai', 'meta ai': 'Meta', kimi: 'Moonshot AI', 'alibaba security': 'Alibaba',
};
/* 做模型的厂商（用来判断提交方是不是“另一家模型厂商”） */
const MODEL_VENDORS = new Set(FAMILY_VENDOR.map(x => x[1]).concat(Object.values(VENDOR_ALIAS)));
/**
 * 成绩提交方与模型的关系：'self' 厂商自报（自家模型）；'rival' 另一家模型厂商代测（如智谱在自家博客里跑的 GPT-5.4 基线）；
 * 评测方、第三方团队提交的返回 ''
 */
function submitterRelation(submitter, model) {
  const sv = vendorOf('', submitter), mv = vendorOf(normalize(baseOf(model) || model).key, '');
  if (!sv || !mv || !MODEL_VENDORS.has(sv)) return '';
  return sv === mv ? 'self' : 'rival';
}
const DOMESTIC = new Set(['DeepSeek', 'Alibaba', 'Moonshot AI', 'Z.ai', 'MiniMax', 'ByteDance', 'Baidu', 'Tencent', 'StepFun', 'Ant Group', 'Xiaomi']);

/* 推理档位与版本标记（并入基础模型） */
const VARIANT_WORDS = new Set(['thinking', 'reasoning', 'instant', 'minimal', 'low', 'medium', 'high', 'xhigh', 'preview', 'experimental', 'exp', 'latest', 'beta', 'early']);
/* 托管与包装后缀（直接丢弃） */
const DROP_WORDS = new Set(['instruct', 'it', 'chat', 'or', 'fp8', 'nvfp4', 'bf16', 'turbo', 'together', 'nebius', 'hf', 'tput', 'v1:0']);
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december';

/**
 * @returns {{ key, variant }}  key 为归一后的模型键；variant 为被并入的档位/版本标记（空串表示基础版）
 */
function normalize(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!s) return { key: '', variant: '' };
  const variants = [];
  /* 组织前缀：openai/xxx、anthropic_claude-… */
  s = s.replace(/^[a-z0-9.\-]+\/(?=.)/, '');
  s = s.replace(/^(openai|anthropic|google|meta|deepseek-ai|qwen|moonshotai|zai-org|xai|mistralai|cohere|ibm|allenai|databricks|writer|marin-community)_/, '');
  /* 括号里的日期与档位：(April 2025)、(May 06 2025)、(03-25)、(xhigh thinking)、(Non-Thinking) */
  s = s.replace(/\(([^)]*)\)/g, (m, inner) => {
    const t = inner.trim();
    if (new RegExp('^(' + MONTHS + ')\\b').test(t) || /^\d{2}-\d{2}$/.test(t) || /^\d{4}(-\d{2}){0,2}$/.test(t) || /^\d{8}$/.test(t)) {
      if (/^\d{2}-\d{2}$/.test(t)) return ' ' + t + ' ';      // Gemini 检查点 (03-25)：保留，交给别名表
      return ' ';
    }
    variants.push(t.replace(/\s+/g, '-'));
    return ' ';
  });
  /* 档位短语 */
  s = s.replace(/\b(non|no)[-\s]?(thinking|reasoning)\b/g, () => { variants.push('non-thinking'); return ' '; });
  s = s.replace(/\bhide[-\s]reasoning\b/g, () => { variants.push('hide-reasoning'); return ' '; });
  s = s.replace(/\bthinking[-\s]\d+k\b/g, () => { variants.push('thinking'); return ' '; });
  s = s.replace(/\bthinking[-\s]max\b/g, () => { variants.push('thinking-max'); return ' '; });
  /* 快照日期 */
  s = s.replace(/[-\s]\d{4}-\d{2}-\d{2}\b/g, ' ').replace(/[-\s]20\d{6}\b/g, ' ');
  /* 小数点写成 p：glm-4p5、minimax-m2p5、qwen3p8 */
  s = s.replace(/(\d)p(\d)/g, '$1.$2');
  /* 切词 */
  let toks = s.split(/[\s_\-]+/).filter(Boolean);
  /* 系列名与版本粘连：qwen3 → qwen 3；gpt5 → gpt 5 */
  toks = toks.flatMap(t => { const m = t.match(/^(qwen|glm|llama|gemma|phi|grok|gpt|olmo|granite|mistral|nova|minimax)(\d.*)$/); return m ? [m[1], m[2]] : [t]; });
  if (toks[0] === 'cohere' && toks.length > 1) toks = toks.slice(1);
  /* DS-R1-Distill-Qwen-32B：ds 是 DeepSeek 的缩写 */
  if (toks[0] === 'ds' && /^r\d/.test(toks[1] || '')) toks[0] = 'deepseek';
  /* 名字前面带厂商：OpenAI o3-mini、NVIDIA Nemotron… */
  if (/^(openai|anthropic|google|meta|nvidia|microsoft)$/.test(toks[0]) && toks.length > 1) toks = toks.slice(1);
  /* 只写档名的 Claude：Opus 5、Sonnet 5 */
  if (/^(opus|sonnet|haiku)$/.test(toks[0])) toks = ['claude'].concat(toks);
  const fam = toks[0] || '';
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (DROP_WORDS.has(t)) continue;
    if (t === 'max' && !/^qwen/.test(fam) && i > 0) { variants.push('max'); continue; }   // Qwen 3 Max 是模型名，其余是档位
    if (t === 'medium' && /^(mistral|magistral)/.test(fam)) { out.push(t); continue; }   // Mistral Medium 是型号
    if (VARIANT_WORDS.has(t) && i > 0) { variants.push(t); continue; }
    if (/^\d{3}$/.test(t) && /^gemini/.test(fam)) continue;          // gemini-1.5-pro-001
    out.push(t);
  }
  /* 连续的纯数字合并为版本号：claude opus 4 5 → 4.5；x.0 → x */
  const merged = [];
  for (const t of out) {
    const prev = merged[merged.length - 1];
    if (/^\d$/.test(t) && prev && /^\d+(\.\d+)?$/.test(prev) && !prev.includes('.') && prev.length <= 2) merged[merged.length - 1] = prev + '.' + t;
    else merged.push(t);
  }
  let parts = merged.map(t => t.replace(/^(\d+)\.0$/, '$1'));
  /* Claude：统一为 claude-<档>-<版本> */
  if (parts[0] === 'fable') parts = ['claude', ...parts];
  if (parts[0] === 'claude') {
    const tier = parts.find(t => /^(opus|sonnet|haiku|fable|instant)$/.test(t));
    const ver = parts.find(t => /^\d+(\.\d+)?$/.test(t));
    if (tier) parts = ['claude', tier].concat(ver ? [ver] : []).concat(parts.filter(t => t !== 'claude' && t !== tier && t !== ver));
  }
  let key = parts.join('-');
  key = ALIASES[key] || key;
  return { key, variant: [...new Set(variants)].join('+') };
}

const CAP = { gpt: 'GPT', claude: 'Claude', gemini: 'Gemini', gemma: 'Gemma', grok: 'Grok', llama: 'Llama', deepseek: 'DeepSeek',
  qwen: 'Qwen', kimi: 'Kimi', glm: 'GLM', minimax: 'MiniMax', mistral: 'Mistral', mixtral: 'Mixtral', magistral: 'Magistral',
  ministral: 'Ministral', muse: 'Muse', nemotron: 'Nemotron', phi: 'Phi', nova: 'Nova', command: 'Command', granite: 'Granite',
  olmo: 'OLMo', jamba: 'Jamba', palmyra: 'Palmyra', oss: 'oss', mini: 'mini', nano: 'nano', pro: 'Pro', flash: 'Flash', lite: 'Lite',
  opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable', spark: 'Spark', air: 'Air', next: 'Next', fast: 'Fast',
  maverick: 'Maverick', scout: 'Scout', large: 'Large', medium: 'Medium', small: 'Small', plus: 'Plus', ultra: 'Ultra',
  luna: 'Luna', sol: 'Sol', astra: 'Astra', argon: 'Argon', vision: 'Vision', r1: 'R1', max: 'Max', micro: 'Micro', mimo: 'MiMo', mythos: 'Mythos', code: 'Code', step: 'Step', terra: 'Terra', super: 'Super', daybreak: 'Daybreak', blue: 'Blue',
  /* 2026-10-09 补：官方写法 */
  dbrx: 'DBRX', yi: 'Yi', mercury: 'Mercury', olmoe: 'OLMoE', snowflake: 'Snowflake', arctic: 'Arctic', trinity: 'Trinity', finix: 'Finix',
  marin: 'Marin', aya: 'Aya', expanse: 'Expanse', llm: 'LLM', distill: 'Distill', inkling: 'Inkling', guardian: 'Guardian', flashx: 'FlashX' };
/** 显示名：gpt-6-luna → GPT-6 Luna；claude-opus-4.5 → Claude Opus 4.5 */
function displayName(key) {
  const p = String(key || '').split('-');
  if (!p[0]) return '';
  if (p[0] === 'gpt' && p[1]) return ['GPT-' + p[1]].concat(p.slice(2).map(w => CAP[w] || w)).join(' ').replace('GPT-oss', 'gpt-oss');
  if (/^o\d/.test(p[0])) return p.join('-');                       // o3-mini、o3-pro
  if (p[0] === 'gemini' && /^[12]$/.test(p[1] || '')) p[1] += '.0';   // Gemini 2.0 Flash
  /* Claude 3 / 3.5 / 3.7 的官方写法是版本在前：Claude 3.5 Sonnet、Claude 3 Opus（4 起改为 Claude Sonnet 4） */
  if (p[0] === 'claude' && /^(opus|sonnet|haiku)$/.test(p[1] || '') && /^3(\.\d)?$/.test(p[2] || '')) {
    return ['Claude', p[2], CAP[p[1]]].concat(p.slice(3).map(w => CAP[w] || w)).join(' ');
  }
  /* Command A / Command R / Command R+ */
  if (p[0] === 'command') return ('Command ' + p.slice(1).map(w => /^[a-z]$/.test(w) ? w.toUpperCase() : (CAP[w] || w)).join(' ')).replace(/ R Plus\b/, ' R+');
  const out = p.map((w, i) => {
    if (CAP[w]) return CAP[w];
    if (/^\d+x\d+b$/.test(w)) return w.replace(/b$/, 'B');                            // Mixtral 8x22B
    if (/^\d+(\.\d+)?[bt]$/.test(w) || /^[a-z]\d/.test(w)) return w.toUpperCase();
    if (/^[a-z]$/.test(w) && i > 0) return w.toUpperCase();                           // Granite 4 H Small
    if (i === 0 && /^[a-z]{2,}$/.test(w)) return w[0].toUpperCase() + w.slice(1);     // 系列名首字母大写
    return w;
  });
  return out.join(' ');
}

function vendorOf(key, given) {
  const g = String(given || '').trim().toLowerCase();
  if (g && VENDOR_ALIAS[g]) return VENDOR_ALIAS[g];
  for (const [re, v] of FAMILY_VENDOR) if (re.test(key)) return v;
  return given ? String(given).trim() : '';
}

/* 名称里没写基座的微调模型（2026-10-06 核对各自论文 / 模型卡） */
const KNOWN_BASE = [
  [/^r2e-?gym-32b/i, 'Qwen2.5-Coder-32B'],        // R2E-Gym（arXiv 2504.07164）：以 Qwen-2.5-Coder 7B/14B/32B 为基座
  [/^swe-?gym-32b/i, 'Qwen2.5-Coder-32B'],        // SWE-Gym（arXiv 2412.21139）：微调 32B Qwen-2.5 Coder
  [/^openhands-lm-32b/i, 'Qwen2.5-Coder-32B'],    // All Hands 模型卡：基于 Qwen2.5-Coder-32B-Instruct
  [/^xekrung\b/i, 'Qwen3.8-27B'],                 // 阿里安全 XekRung：CyberGym 模型赛道提交名 “XekRung-1.5-27B-Preview (finetuned from Qwen3.8-27B)”
];
/* 微调模型的基座：名称里的 finetuned from X，否则查 KNOWN_BASE；不是微调模型返回空串 */
function baseOf(name) {
  const n = String(name || '').replace(/\\/g, '').trim();
  const m = /fine-?tuned from ([^)]+)/i.exec(n);
  if (m) return m[1].trim();
  const a = /^(?:abliterated|uncensored)[\s-]+(.+)$/i.exec(n);
  if (a) return a[1].trim();
  const k = KNOWN_BASE.find(([re]) => re.test(n));
  return k ? k[1] : '';
}

/* 模型说明：{ name, base, vendor, domestic }；厂商与“国产”按模型本身判断，微调 / 去除安全限制的版本看其基座 */
function modelInfo(name) {
  const n = String(name || '').replace(/\\/g, '').trim();
  const base = baseOf(n);
  const vendor = vendorOf(normalize(base || n).key, '');
  return { name: n, base: base || null, vendor: vendor || null, domestic: DOMESTIC.has(vendor) };
}

module.exports = { normalize, displayName, vendorOf, DOMESTIC, ALIASES, KNOWN_BASE, baseOf, modelInfo, submitterRelation };
