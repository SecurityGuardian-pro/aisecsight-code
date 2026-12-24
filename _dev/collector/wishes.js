/**
 * 许愿池：访客提愿望、+1；
 *
 * 文件（state/wishes/，state/ 不对外提供；部署包不带、setup.sh 保留服务器上已有的）：
 *   wishes.jsonl  服务器只追加：每行一条 { id, text, cat, nick, from, q, at, held, ipHash }
 *   votes.json    服务器写：{ "12": 5 }，每条的 +1 数
 *
 *                 status 取 done 已完成 / wontdo 暂不做 / hidden 隐藏 / show 放行被拦下的 / offtopic 与网站无关（照常公开，页面收进列表底部的折叠区，点开能看，2026-11-27）；没写的就是新愿望。
 *                 按修改时间自动重读；JSON 改坏时继续用上一次读成功的内容，/api/status 里显示解析失败。
 *   salt          IP 哈希用的随机盐（首次运行生成）；页面与接口都不返回 IP 或哈希
 *
 * 先发后审：正常的愿望提交后立即公开；
 * 限频（按 IP 哈希）：每小时提交最多 SUBMIT_PER_HOUR 条、+1 最多 VOTE_PER_HOUR 次。
 * 冷启动：没有 wishes.jsonl 时写入 SEEDS（真实做过的改进，标为已完成），并生成对应的 status.json。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

let DIR = path.join(store.STATE_DIR, 'wishes');
const TEXT_MAX = 300, NICK_MAX = 20, Q_MAX = 60;
const SUBMIT_PER_HOUR = 3, VOTE_PER_HOUR = 30;
const CATS = { add: '收录', fix: '纠错', source: '信源', feature: '功能', other: '其他' };
const STATUSES = new Set(['done', 'wontdo', 'hidden', 'show', 'offtopic']);

/* 种子愿望：上线前放入的「已完成」愿望，内容来自真实做过的改进（at 为提出日期，status 的 date 为上线日期） */
const SEEDS = [
  { cat: 'fix', nick: '读者', at: '2026-10-12', text: '这里有错：首页把标准、框架也算成「法律」，统计口径不清楚，建议分开计数。',
    done: { date: '2026-10-15', reply: '库改名「AI 安全法规与标准库」，首页按法律法规 / 政策与国际文件 / 标准与框架分三类计数，收录口径写在「关于」页。', link: '/about' } },
  { cat: 'feature', nick: '读者', at: '2026-10-12', text: '希望增加：筛选下拉框选项太多太乱（类型几十种写法），希望收成固定几类，并显示每类有多少部。',
    done: { date: '2026-10-15', reply: '法域 6 个、类型 6 类（另有 3 个大类）、状态 4 类，每个选项带条数；风险分级已删除。', link: '/' } },
  { cat: 'add', nick: '读者', at: '2026-10-12', text: '希望收录：ISO/IEC 的 AI 标准，比如 42001 管理体系、23894 风险管理。',
    done: { date: '2026-10-15', reply: '已补 ISO/IEC 42001、23894、42005、42006、27090、22989，均对照 iso.org 核对。', link: '/law/iso42001' } },
  { cat: 'add', nick: '读者', at: '2026-10-12', text: '希望收录：网安标委（TC260）的技术文件和实践指南，现在收得不全。',
    done: { date: '2026-10-15', reply: '已补 TC260-005 与《智能体部署使用安全指引》等 3 份实践指南；TC260-003、标识类指南写进相关卡片。', link: '/law/tc260_ethics' } },
  { cat: 'add', nick: '读者', at: '2026-10-12', text: '希望收录：OWASP 的智能体十大风险；另外搜「OWASP」时会搜出不相关的 NIST SSDF。',
    done: { date: '2026-10-15', reply: '已补《智能体应用十大风险（2026）》和《LLM 应用网络安全与治理清单》；NIST SSDF 里的弱关联已删除。', link: '/law/owasp_agentic' } },
  { cat: 'fix', nick: '读者', at: '2026-10-12', text: '这里有错：白皮书页和法规库重复，标准框架两边都有。',
    done: { date: '2026-10-15', reply: '标准、框架与指南只放法规与标准库，「AI 安全白皮书」只放白皮书、蓝皮书和研究报告。', link: '/wp' } },
  { cat: 'feature', nick: '站长', at: '2026-10-13', text: '希望增加：法规详情里能看到关键日期、适用对象、主要义务和官方原文链接。',
    done: { date: '2026-10-16', reply: '全部法规补齐：官方原文链接（逐个打开核对）、关键日期时间线、适用对象与主要义务（附条款号）。', link: '/law/genai' } },
];

const P = () => ({ wishes: path.join(DIR, 'wishes.jsonl'), votes: path.join(DIR, 'votes.json'), status: path.join(DIR, 'status.json'), salt: path.join(DIR, 'salt') });
let W = null;          // { list: [...], byId: Map, nextId }
let VOTES = null;      // { id: n }
let ST = { at: -1, size: -1, map: {}, error: null };   // status.json 上一次读成功的内容
let SALT = '';
const RATE = new Map();   // ipHash|kind -> [时间戳]
const VOTED = new Set();  // ipHash|id：本进程内同一地址对同一条只记一次
let log = () => {};

function init(opts) {
  if (opts && opts.dir) { DIR = opts.dir; W = null; VOTES = null; ST = { at: -1, size: -1, map: {}, error: null }; SALT = ''; RATE.clear(); VOTED.clear(); }
  if (opts && opts.log) log = opts.log;
  fs.mkdirSync(DIR, { recursive: true });
  const p = P();
  if (!fs.existsSync(p.wishes)) seed();
  if (!SALT) {
    try { SALT = fs.readFileSync(p.salt, 'utf8').trim(); } catch (e) { /* 首次运行 */ }
    if (!SALT) { SALT = crypto.randomBytes(16).toString('hex'); fs.writeFileSync(p.salt, SALT); }
  }
}
function seed() {
  const p = P(), lines = [], status = {};
  SEEDS.forEach((s, i) => {
    const id = i + 1;
    lines.push(JSON.stringify({ id, text: s.text, cat: s.cat, nick: s.nick, from: '', q: '', at: s.at + 'T09:00:00.000Z', held: false, ipHash: '', seed: true }));
    status[id] = Object.assign({ status: 'done' }, s.done);
  });
  fs.writeFileSync(p.wishes, lines.join('\n') + (lines.length ? '\n' : ''));
  if (!fs.existsSync(p.status)) fs.writeFileSync(p.status, JSON.stringify(status, null, 2) + '\n');
  log('许愿池：写入 ' + SEEDS.length + ' 条种子愿望');
}

function loadWishes() {
  if (W) return W;
  const list = [];
  try {
    for (const line of fs.readFileSync(P().wishes, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const w = JSON.parse(line); if (w && Number.isInteger(w.id)) list.push(w); } catch (e) { /* 半行（写入时断电）跳过 */ }
    }
  } catch (e) { /* 还没有文件 */ }
  W = { list, byId: new Map(list.map(w => [w.id, w])), nextId: list.reduce((m, w) => Math.max(m, w.id), 0) + 1 };
  return W;
}
function loadVotes() {
  if (!VOTES) { VOTES = store.readJSON(P().votes, null) || {}; }
  return VOTES;
}
/** status.json：文件改了才重读；解析失败时沿用上一次读成功的内容 */
function loadStatus() {
  const f = P().status;
  let st; try { st = fs.statSync(f); } catch (e) { if (ST.at !== 0) ST = { at: 0, size: 0, map: {}, error: null }; return ST; }
  if (st.mtimeMs === ST.at && st.size === ST.size) return ST;
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));   // nano 不加 BOM，记事本可能加
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('最外层应是 { }');
    const map = {};
    for (const [k, v] of Object.entries(raw)) {
      const s = typeof v === 'string' ? { status: v } : v;   // 也接受 "12": "done" 的简写
      if (s && STATUSES.has(s.status)) map[k] = { status: s.status, date: s.date ? String(s.date).slice(0, 10) : '', reply: s.reply ? String(s.reply).slice(0, 300) : '', link: s.link ? String(s.link).slice(0, 300) : '' };
    }
    ST = { at: st.mtimeMs, size: st.size, map, error: null, fileDate: new Date(st.mtimeMs).toISOString().slice(0, 10) };
  } catch (e) {
    const msg = 'status.json 解析失败（继续用上一次读成功的内容）：' + e.message;
    if (!ST.error || ST.error.message !== msg) log('许愿池：' + msg);
    ST = Object.assign({}, ST, { at: st.mtimeMs, size: st.size, error: { at: new Date().toISOString(), message: msg } });
  }
  return ST;
}

/* 公开显示：未隐藏；
   12-24 改成 wontdo 后整条从许愿池消失（2026-12-24 TS1224b） */
const isPublic = (w, s) => !(s && s.status === 'hidden') && (!w.held || !!(s && ['show', 'done', 'wontdo'].includes(s.status)));
/* 结果链接只放本站路径或 http(s) 地址 */
const safeLink = l => /^\/[A-Za-z0-9/_.?=&%#-]*$/.test(l) || /^https?:\/\/[^\s"<>]+$/.test(l) ? l : '';
function view(w, s, votes) {
  const o = { id: w.id, cat: w.cat, catName: CATS[w.cat] || CATS.other, text: w.text, nick: w.nick || '匿名用户', date: String(w.at).slice(0, 10), votes: votes[w.id] || 0,
    status: s && (s.status === 'done' || s.status === 'wontdo' || s.status === 'offtopic') ? s.status : 'new' };
  if (w.from) o.from = w.from;
  if (o.status === 'done') { o.doneDate = s.date || ST.fileDate || ''; if (s.reply) o.reply = s.reply; if (safeLink(s.link)) o.link = safeLink(s.link); }
  if (o.status === 'wontdo' && s.reply) o.reply = s.reply;
  return o;
}
/** 公开列表（新的在前）；不含 IP 哈希 */
function publicList() {
  const { list } = loadWishes(), votes = loadVotes(), S = loadStatus().map;
  return list.filter(w => isPublic(w, S[w.id])).map(w => view(w, S[w.id], votes)).reverse();
}

/* ---------- 写入 ---------- */
const hashIp = ip => crypto.createHash('sha256').update(SALT + '|' + String(ip || '')).digest('hex').slice(0, 16);
function rateOk(key, max) {
  const t = Date.now(), arr = (RATE.get(key) || []).filter(x => t - x < 3600e3);
  if (arr.length >= max) { RATE.set(key, arr); return false; }
  arr.push(t); RATE.set(key, arr); return true;
}
setInterval(() => { const t = Date.now(); for (const [k, v] of RATE) if (!v.some(x => t - x < 3600e3)) RATE.delete(k); }, 10 * 60e3).unref();

/* 自动拦截：网址、联系方式、敏感词、重复 */
const URL_RE = /https?:\/\/|www\.|[a-z0-9-]+\.(com|cn|net|org|io|ai|top|xyz|cc|me|info|vip|shop|site|club|co|tk)\b/i;
const CONTACT_RE = /(?<!\d)1[3-9]\d{9}(?!\d)|[\w.+-]+@[\w-]+\.[\w.]+|(qq|扣扣|企鹅|q群)\s*[:：号群]?\s*\d{5,11}|(微信|威信|薇信|vx|wx|v信|weixin|wechat)\s*[:：号]?\s*[A-Za-z][\w-]{5,19}|(电话|手机|tel)\s*[:：号]?\s*[\d\s-]{7,}/i;
const SENSITIVE = ['博彩', '赌博', '赌场', '六合彩', '色情', '约炮', '裸聊', '代开发票', '发票代开', '办证', '刷单', '兼职日结', '网贷', '套现', '洗钱', '枪支', '毒品', '冰毒', '代孕', '翻墙', '加群', '私信我', '免费领取', '日赚'];
/* 英文垃圾帖（2026-11-27 许愿池英文版 3A）：按整词匹配，不误伤含这些字母的普通词；*/
const SENSITIVE_EN = /\b(casinos?|gambling|sports ?betting|porn\w*|escorts?|viagra|cialis|payday loans?|crypto giveaways?|airdrops?|forex signals?|backlinks?|seo services?|buy followers|dm me|whatsapp me|telegram me)\b/i;
const norm = t => String(t).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
function holdReason(text, nick) {
  const all = text + ' ' + nick;
  if (URL_RE.test(all)) return 'link';
  if (CONTACT_RE.test(all)) return 'contact';
  if (SENSITIVE.some(w => all.includes(w)) || SENSITIVE_EN.test(all)) return 'sensitive';
  const n = norm(text);
  if (n && loadWishes().list.some(w => norm(w.text) === n)) return 'duplicate';
  return '';
}
const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

/**
 * 提交愿望。body：{ text, cat, nick, from, q, website（隐藏字段，访客看不见；有值说明是程序自动填的） }
 * @returns [httpStatus, json]
 */
function submit(body, ip) {
  if (!body || typeof body !== 'object') return [400, { ok: false, error: '请求格式不对' }];
  const raw = String(body.text || '');
  if (raw.length > TEXT_MAX + 20) return [400, { ok: false, error: '内容最多 ' + TEXT_MAX + ' 字' }];
  const text = clean(raw, TEXT_MAX), nick = clean(body.nick, NICK_MAX).replace(/\n/g, ' ');
  if (text.length < 4) return [400, { ok: false, error: '请写下你的愿望（至少 4 个字）' }];
  const ipHash = hashIp(ip);
  if (body.website) { log('许愿池：隐藏字段有值，按程序自动提交丢弃'); return [200, { ok: true, id: 0, held: true }]; }   // 不告诉程序被识别了
  if (!rateOk(ipHash + '|w', SUBMIT_PER_HOUR)) return [429, { ok: false, error: '提交太频繁：每小时最多 ' + SUBMIT_PER_HOUR + ' 条，请稍后再试' }];
  const cat = CATS[body.cat] ? body.cat : 'other';
  const from = /^\/[a-z0-9/_.-]{0,80}$/i.test(String(body.from || '')) ? String(body.from) : '';
  const q = clean(body.q, Q_MAX).replace(/\n/g, ' ');
  const why = holdReason(text, nick), WS = loadWishes();
  const w = { id: WS.nextId++, text, cat, nick, from, q, at: new Date().toISOString(), held: !!why, ipHash };
  if (why) w.holdWhy = why;
  fs.appendFileSync(P().wishes, JSON.stringify(w) + '\n');
  WS.list.push(w); WS.byId.set(w.id, w);
  log('许愿池：新愿望 #' + w.id + (why ? '（拦下待放行：' + why + '）' : ''));
  return [201, { ok: true, id: w.id, held: w.held, wish: view(w, null, loadVotes()) }];
}
/** +1：只对公开显示的愿望；同一地址对同一条在本进程内只记一次（浏览器端另记 localStorage） */
function vote(id, ip) {
  const w = loadWishes().byId.get(id), S = loadStatus().map;
  if (!w || !isPublic(w, S[id])) return [404, { ok: false, error: '没有这条愿望' }];
  const ipHash = hashIp(ip), k = ipHash + '|' + id, votes = loadVotes();
  if (VOTED.has(k)) return [200, { ok: true, votes: votes[id] || 0 }];
  if (!rateOk(ipHash + '|v', VOTE_PER_HOUR)) return [429, { ok: false, error: '操作太频繁，请稍后再试' }];
  VOTED.add(k);
  votes[id] = (votes[id] || 0) + 1;
  store.writeJSON(P().votes, votes, false);
  return [200, { ok: true, votes: votes[id] }];
}


function summary(sinceMs, untilMs) {
  const { list } = loadWishes(), S = loadStatus(), votes = loadVotes();
  const live = list.filter(w => !(S.map[w.id] && S.map[w.id].status === 'hidden'));
  const pendingHeld = list.filter(w => w.held && !S.map[w.id]).length;   // 被拦下、还没放行或隐藏
  const todo = list.filter(w => !S.map[w.id]).length;   // 待处理：没写进 status.json 的（隐藏的写在里面，自然不算）
  const o = { total: list.length, todo, held: pendingHeld, done: live.filter(w => S.map[w.id] && S.map[w.id].status === 'done').length,
    votes: Object.values(votes).reduce((a, b) => a + b, 0), statusError: S.error ? S.error.message : null };
  if (sinceMs != null) {
    const nw = list.filter(w => { const t = Date.parse(w.at); return t >= sinceMs && t < untilMs; });
    o.newCount = nw.length; o.newHeld = nw.filter(w => w.held).length;
  }
  return o;
}

module.exports = { init, publicList, submit, vote, summary, loadStatus, CATS, SEEDS, TEXT_MAX, NICK_MAX, holdReason, get dir() { return DIR; } };
