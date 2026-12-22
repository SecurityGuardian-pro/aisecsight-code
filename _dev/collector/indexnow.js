/**
 * IndexNow：网页新增或改动后主动通知搜索引擎（Bing、Yandex、Naver、Seznam 等共享同一份通知），不必等它们来抓 sitemap。
 *   - 密钥首次运行时随机生成，存 state/indexnow-key.txt（部署包不含 state/，服务器上的会保留）；
 *     server.js 在 /<密钥>.txt 返回同一串，供搜索引擎核对网站归属。
 *   - 每个网址记一个内容签名：单条内容（法规、问答、大事记）取其数据的摘要，页签取 sitemap 的 lastmod 日期；
 *     只提交签名变了或新出现的网址，首次运行全部提交一次。提交成功才记下签名，失败的下一轮重试。
 *   - 状态存 state/indexnow.json：{ sigs: {路径: 签名}, last: {at, count, status} }。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { request } = require('./http');

const ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_URLS = 10000;   // 协议规定单次最多 1 万条

function loadKey(stateDir) {
  const f = path.join(stateDir, 'indexnow-key.txt');
  try { const k = fs.readFileSync(f, 'utf8').trim(); if (/^[a-f0-9]{32}$/.test(k)) return k; } catch (e) { /* 还没有，生成一个 */ }
  const k = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(f, k + '\n');
  return k;
}

const day = ms => new Date(ms || 0).toISOString().slice(0, 10);
/* 条目（sitemapEntries 的一项）的内容签名：带 sig 的取其摘要，否则取 lastmod 日期 */
function signature(e) {
  if (e.sig == null) return day(e.at);
  return crypto.createHash('sha1').update(typeof e.sig === 'string' ? e.sig : JSON.stringify(e.sig)).digest('hex').slice(0, 16);
}

function readState(stateDir) {
  try { return JSON.parse(fs.readFileSync(path.join(stateDir, 'indexnow.json'), 'utf8')); } catch (e) { return {}; }
}
function writeState(stateDir, st) {
  const f = path.join(stateDir, 'indexnow.json'), tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, f);
}

/**
 * 跑一轮：对比签名，提交有变化的网址。
 * @param base     站点根地址（https://aisecsight.com）
 * @param entries  [{path, at, sig?}]，与 sitemap 同一份清单
 * @param opts     {stateDir, key, endpoint?}
 * @returns 没有变化时 null；否则 {count, status, ok}
 */
async function run(base, entries, opts) {
  const st = readState(opts.stateDir), prev = st.sigs || {};
  const cur = entries.map(e => ({ path: e.path, sig: signature(e) }));
  const changed = cur.filter(e => prev[e.path] !== e.sig).slice(0, MAX_URLS);
  if (!changed.length) return null;
  const res = await request(opts.endpoint || ENDPOINT, {
    method: 'POST', timeoutMs: 30000, maxRedirects: 0,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(base).host, key: opts.key, keyLocation: base + '/' + opts.key + '.txt', urlList: changed.map(e => base + e.path) }),
  });
  const ok = res.status === 200 || res.status === 202;
  const sigs = {}, live = new Set(cur.map(e => e.path));
  for (const p of Object.keys(prev)) if (live.has(p)) sigs[p] = prev[p];   // 已删掉的网址不再记
  if (ok) changed.forEach(e => { sigs[e.path] = e.sig; });
  writeState(opts.stateDir, { sigs, last: { at: new Date().toISOString(), count: changed.length, status: res.status } });
  return { count: changed.length, status: res.status, ok };
}

/* 上一次提交的结果（/api/status 用） */
function lastRun(stateDir) { return readState(stateDir).last || null; }

module.exports = { loadKey, signature, run, lastRun, ENDPOINT };
