/**
 * 持久化状态（文件版“数据库”），全部位于项目根目录 state/（网站服务不对外提供）：
 *   items.json     条目库：按身份去重的全部已收录条目（发现时间、归属信源、旧文标记）
 *   sources.json   各信源运行状态：抓取间隔、下次抓取、连续失败、健康度、条件请求校验值、最近一次结果
 *   runs.jsonl     每次抓取的运行记录（追加写，定期截断）
 *   jobs.json      定时任务上次运行时间（错过的时段补跑一次）
 *   worker.json    采集进程心跳
 *   worker.lock    采集进程锁（同一时间只允许一个进程写状态）
 * 所有 JSON 先写临时文件再改名替换，网站读到的永远是完整文件。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const STATE_DIR = process.env.AISEC_STATE_DIR ? path.resolve(process.env.AISEC_STATE_DIR) : path.join(ROOT, 'state');   // AISEC_STATE_DIR 只给测试用（2026-12-15 WD1215：看门狗测试起真的 server.js + 假采集进程，不碰真的 state/）
const DATA_DIR = path.join(ROOT, 'data');
const F = {
  items: path.join(STATE_DIR, 'items.json'),
  sources: path.join(STATE_DIR, 'sources.json'),
  runs: path.join(STATE_DIR, 'runs.jsonl'),
  jobs: path.join(STATE_DIR, 'jobs.json'),
  worker: path.join(STATE_DIR, 'worker.json'),
  lock: path.join(STATE_DIR, 'worker.lock'),
  trigger: path.join(STATE_DIR, 'trigger.json'),
  candidates: path.join(STATE_DIR, 'candidates.json'),
};

function ensureDir() { fs.mkdirSync(STATE_DIR, { recursive: true }); }

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
/** 原子写：写临时文件再改名。Windows 上目标文件正被读取时改名可能短暂失败，重试几次后退回直接覆盖 */
function writeJSON(file, obj, pretty) {
  ensureDir();
  const text = JSON.stringify(obj, null, pretty === false ? 0 : 2);
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i === 4) { fs.writeFileSync(file, text, 'utf8'); try { fs.unlinkSync(tmp); } catch (e2) {} return; }
      const until = Date.now() + 50 * (i + 1); while (Date.now() < until) { /* 短暂等待读方释放 */ }
    }
  }
}

/* ---------- 条目库 ---------- */
function loadItems() {
  const arr = readJSON(F.items, null);
  const map = new Map();
  if (arr && Array.isArray(arr.items)) arr.items.forEach(i => map.set(i.id, i));
  /* 旧版清洗没处理“转义后的 HTML”，库里残留 <a href…> 摘要；读入时就地清洗（幂等，下次保存即落盘） */
  const { cleanSummary } = require('./parse');
  for (const it of map.values()) if (it.summary) it.summary = cleanSummary(it.summary, it.title, true);   // true：不去「继续阅读」尾巴（摘要一变译文缓存就对不上），尾巴在发布时去
  return map;
}
function saveItems(map) {
  writeJSON(F.items, { saved: new Date().toISOString(), count: map.size, items: [...map.values()] }, false);
}

/* ---------- 信源状态 ---------- */
function loadSourceState() { return readJSON(F.sources, {}) || {}; }
function saveSourceState(st) { writeJSON(F.sources, st); }

/* ---------- 运行记录 ---------- */
function appendRun(run) {
  ensureDir();
  try { fs.appendFileSync(F.runs, JSON.stringify(run) + '\n'); } catch (e) { /* 记录失败不影响采集 */ }
}
function readRuns(limit) {
  try {
    const lines = fs.readFileSync(F.runs, 'utf8').trim().split('\n');
    return lines.slice(-(limit || 500)).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
}
/** 只保留最近 maxLines 条运行记录 */
function trimRuns(maxLines) {
  try {
    const lines = fs.readFileSync(F.runs, 'utf8').trim().split('\n');
    if (lines.length > maxLines) fs.writeFileSync(F.runs, lines.slice(-maxLines).join('\n') + '\n');
    return Math.max(0, lines.length - maxLines);
  } catch (e) { return 0; }
}

/* ---------- 进程锁 ---------- */
function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
/** 读取当前持锁进程（已退出的视为无锁） */
function lockHolder() {
  const l = readJSON(F.lock, null);
  return l && alive(l.pid) ? l : null;
}
function acquireLock(role) {
  ensureDir();
  const holder = lockHolder();
  if (holder && holder.pid !== process.pid) return holder;
  fs.writeFileSync(F.lock, JSON.stringify({ pid: process.pid, role, since: new Date().toISOString() }));
  return null;
}
function releaseLock() {
  const l = readJSON(F.lock, null);
  if (l && l.pid === process.pid) { try { fs.unlinkSync(F.lock); } catch (e) {} }
}

module.exports = {
  ROOT, STATE_DIR, DATA_DIR, F, readJSON, writeJSON,
  loadItems, saveItems, loadSourceState, saveSourceState, appendRun, readRuns, trimRuns,
  alive, lockHolder, acquireLock, releaseLock,
};
