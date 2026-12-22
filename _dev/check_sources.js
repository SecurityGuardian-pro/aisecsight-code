/**
 * 候选源探测：对尚未启用的候选信源各请求一次，记录 HTTP 状态、耗时、可解析条目数、最新条目时间，
 * 写入 state/candidates.json，由发布步骤并入 data/source-health.json 的「候选与备查源」。
 * 已启用信源的健康度来自采集进程的真实抓取记录，不在这里重复探测。
 *
 * 用法：node _dev/check_sources.js（采集进程每周一 09:00 也会自动运行一次）
 */
'use strict';
const store = require('./collector/store');
const { request, UA_AIHOT } = require('./collector/http');
const { parse, clean } = require('./collector/parse');

const CANDIDATES = [
  // 候选信源：填在这里会定期试抓，结果显示在「源健康」页
];

/** 候选源状态：ok 可用 / stale 更新慢 / dormant 停更 / error 不可用 */
async function probe(c) {
  const rec = { src: c.src, url: c.url, views: [c.view], why: c.why || '', status: 'error', http: null, ms: null, items: 0, newest: '', ageH: null, note: '' };
  const src = { id: 'candidate', name: c.src, kind: c.kind === 'json' ? 'json' : 'rss', aiOnly: false };
  const t0 = Date.now();
  try {
    const res = await request(c.url, { headers: c.kind === 'aihot' ? { 'User-Agent': UA_AIHOT } : {}, timeoutMs: 30000 });
    rec.http = res.status; rec.ms = Date.now() - t0;
    if (res.status !== 200) { rec.note = 'HTTP ' + res.status; return rec; }
    let items;
    if (c.kind === 'json') {
      const j = JSON.parse(res.text());
      items = (j.vulnerabilities || j.items || []).map(v => ({ title: v.vulnerabilityName || v.title || v.cveID, date: v.dateAdded ? new Date(v.dateAdded).toISOString() : '' }));
    } else items = clean(parse(src, res.text()), src);
    rec.items = items.length;
    rec.newest = items.map(i => i.date).filter(Boolean).sort().pop() || '';
    if (rec.newest) rec.ageH = Math.round((Date.now() - new Date(rec.newest).getTime()) / 36e5);
    const slow = c.view === 'wp' ? 24 * 30 : 24 * 3, dead = c.view === 'wp' ? 24 * 120 : 24 * 21;
    if (!items.length) rec.note = '没有可解析的条目';
    else if (rec.ageH != null && rec.ageH > dead) { rec.status = 'dormant'; rec.note = '最近一条已超过 ' + Math.round(dead / 24) + ' 天'; }
    else if (rec.ageH != null && rec.ageH > slow) { rec.status = 'stale'; rec.note = '超过 ' + Math.round(slow / 24) + ' 天没有新条目'; }
    else rec.status = 'ok';
  } catch (e) {
    rec.ms = Date.now() - t0;
    rec.note = String(e && e.message || e);
  }
  return rec;
}

async function run(opts) {
  opts = opts || {};
  const list = [];
  let i = 0;
  await Promise.all(new Array(6).fill(0).map(async () => { while (i < CANDIDATES.length) { const k = i++; list[k] = await probe(CANDIDATES[k]); } }));
  const out = { checked: new Date().toISOString(), list };
  store.writeJSON(store.F.candidates, out);
  if (!opts.quiet) {
    list.forEach(r => console.log([r.status.padEnd(8), String(r.http).padEnd(4), String(r.ms + 'ms').padEnd(8), String(r.items).padEnd(4), (r.ageH == null ? '-' : r.ageH + 'h').padEnd(7), r.src, r.note ? ' — ' + r.note : ''].join(' ')));
    console.log('WROTE ' + store.F.candidates + '（发布后显示在源健康页；采集进程运行时最迟 1 小时内）');
  }
  return out;
}

module.exports = { run, CANDIDATES };
if (require.main === module) run().catch(e => { console.error('FATAL', e && e.message); process.exit(1); });
