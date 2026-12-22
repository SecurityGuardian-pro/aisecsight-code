/**
 * 动态数据刷新命令行（引擎在 _dev/collector/，零第三方依赖）。
 *
 * 机制（参照 AIHOT 的采集调度）：每个信源有自己的抓取间隔、条件请求校验值与失败退避，
 * 抓到的条目进入持久条目库 state/items.json（按归一化地址去重、记录发现时间），
 * 再由发布步骤生成 data/ 下的三份视图文件与 source-health.json。
 * 日常由 server.js 拉起的常驻采集进程每分钟调度；本命令用于手动刷新、试抓与排查。
 *
 * 用法：
 *   node _dev/refresh_feeds.js               抓取全部信源并发布（采集进程在运行时，改为请求它立即刷新）
 *   node _dev/refresh_feeds.js --due         只抓已到期的信源
 *   node _dev/refresh_feeds.js --force       抓取全部信源，且不发条件请求头（强制重新解析）
 *   node _dev/refresh_feeds.js --publish     不抓取，只按条目库重新发布
 *   node _dev/refresh_feeds.js --source <id> 试抓一个信源并打印结果（不写入状态）
 *   node _dev/refresh_feeds.js --status      打印各信源的调度与健康状态
 *   node _dev/refresh_feeds.js --worker      常驻采集（通常由 server.js 拉起）
 */
'use strict';
const store = require('./collector/store');
const { SOURCES } = require('./collector/sources');
const args = process.argv.slice(2);
const has = f => args.includes(f);

async function main() {
  const worker = require('./collector/worker');
  if (has('--worker')) return worker.runWorker();

  if (has('--source')) {
    const id = args[args.indexOf('--source') + 1];
    const src = SOURCES.find(s => s.id === id);
    if (!src) { console.log('未知信源 id：' + id + '\n可用：' + SOURCES.map(s => s.id).join(', ')); process.exit(1); }
    const { collectSource } = require('./collector/collect');
    const state = {}, items = new Map();
    const run = await collectSource(src, state, items, { force: true });
    console.log(JSON.stringify(run, null, 2));
    [...items.values()].slice(0, 15).forEach(i => console.log('  ' + (i.date || '').slice(0, 16) + (i.backfill ? ' [旧文]' : '') + '  ' + i.source + ' | ' + i.title.slice(0, 70)));
    return;
  }

  if (has('--status')) {
    const st = store.loadSourceState();
    const pad = (s, n) => String(s == null ? '-' : s).padEnd(n);
    SOURCES.forEach(s => {
      const x = st[s.id] || {};
      const l = x.last || {};
      console.log(pad(x.health || 'pending', 9) + pad((x.intervalMin || '-') + 'min', 8) + pad((x.nextFetchAt || '').slice(5, 16), 13) +
        pad(l.status, 13) + pad(l.http, 5) + pad('+' + (l.created || 0), 5) + pad(s.id, 26) + (x.lastError ? ' — ' + x.lastError : ''));
    });
    const w = store.readJSON(store.F.worker, null);
    const h = store.lockHolder();
    console.log('\n采集进程：' + (h ? '运行中 pid ' + h.pid + '，心跳 ' + (w && w.beat) : '未运行'));
    return;
  }

  if (has('--publish')) {
    const holder = store.acquireLock('cli');
    if (holder) { console.log('采集进程正在运行（pid ' + holder.pid + '），它每小时会自动发布；如需立即刷新请去掉 --publish。'); return; }
    try {
      const { publish } = require('./collector/publish');
      const r = publish(store.loadItems(), store.loadSourceState());
      console.log('发布完成 ' + JSON.stringify(r.result) + '，源健康 ' + r.health.summary.ok + '/' + r.health.summary.total + ' 正常');
    } finally { store.releaseLock(); }
    return;
  }

  const r = await worker.runOnce({ all: !has('--due'), force: has('--force') });
  if (r.delegated) {
    store.writeJSON(store.F.trigger, { at: new Date().toISOString(), by: 'cli' });
    console.log('采集进程正在运行（pid ' + r.holder.pid + '），已请求它在 1 分钟内刷新全部信源；进度见 _dev/server.log。');
  }
}

main().catch(e => { console.error('FATAL', e && (e.stack || e.message)); process.exit(1); });
