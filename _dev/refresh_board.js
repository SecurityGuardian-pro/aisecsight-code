/**
 * 模型榜命令行：抓取各评测来源并重新计算排名，写入 data/model-board.json（模型安全榜）、data/capability-board.json（模型攻防能力榜）
 * 与 data/agent-board.json（智能体攻击能力榜）。
 * 日常由采集进程每天 02:05 / 08:05 / 14:05 / 20:05 运行；本命令用于手动刷新与排查。
 *
 * 用法：
 *   node _dev/refresh_board.js             三个榜都抓取并发布
 *   node _dev/refresh_board.js --safety    只刷新模型安全榜
 *   node _dev/refresh_board.js --cap       只刷新模型攻防能力榜
 *   node _dev/refresh_board.js --agent     只刷新智能体攻击能力榜
 *   node _dev/refresh_board.js --offline   不联网，用 state/board/ 里的快照重新计算（调整方法后验证用）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const board = require('./collector/board');
const SAFE = require('./collector/board/sources');
const CAP = require('./collector/board/capability');
const AG = require('./collector/board/agents');
const has = f => process.argv.includes(f);
const only = ['--safety', '--cap', '--agent'].filter(has);
const want = f => !only.length || only.includes(f);

function offlineSnaps(list, prefix) {
  const snaps = {};
  for (const s of list) {
    try { snaps[s.id] = JSON.parse(fs.readFileSync(path.join(board.DIR, prefix + s.id + '.json'), 'utf8')); } catch (e) { /* 没有快照 */ }
  }
  return snaps;
}

async function main() {
  const offline = has('--offline');
  const log = m => console.log(m);
  if (want('--safety')) {
    const t0 = Date.now();
    const r = await board.run({ snaps: offline ? offlineSnaps(SAFE.SOURCES.concat(SAFE.EXTRA), '') : undefined, log });
    const j = JSON.parse(fs.readFileSync(board.OUT, 'utf8'));
    console.log('模型安全榜：' + (r.changed ? '证据有变化，已发布新一轮' : '证据未变化，只更新检查时间') + '；综合榜 ' + r.ranked + ' 个模型，名录 ' + r.models + ' 个' +
      (r.failed.length ? '；抓取失败（沿用旧快照）：' + r.failed.join('、') : '') + '（' + (Date.now() - t0) + 'ms）');
    j.boards.overall.entries.slice(0, 5).forEach(e => console.log('  ' + String(e.rank).padStart(2) + '  ' + e.name.padEnd(22) + String(e.index).padStart(6) + '  ' + e.sources + ' 项评测' + (e.sensitive ? ' · 证据敏感' : '')));
  }
  if (want('--cap')) {
    const t0 = Date.now();
    const r = await board.runCapability({ snaps: offline ? offlineSnaps(CAP.SOURCES.concat(CAP.ECI_SOURCE), 'cap-') : undefined, log });
    const j = JSON.parse(fs.readFileSync(board.CAP_OUT, 'utf8'));
    console.log('模型攻防能力榜：' + (r.changed ? '证据有变化，已发布新一轮' : '证据未变化，只更新检查时间') + '；防御能力 ' + r.defense + ' 个、攻击能力 ' + r.offense + ' 个模型，名录 ' + r.models + ' 个' +
      (r.failed.length ? '；抓取失败（沿用旧快照）：' + r.failed.join('、') : '') + '（' + (Date.now() - t0) + 'ms）');
    for (const g of ['defense', 'offense']) {
      console.log('  [' + j.boards[g].name + ']');
      j.boards[g].entries.slice(0, 5).forEach(e => console.log('  ' + String(e.rank).padStart(2) + '  ' + e.name.padEnd(22) + String(e.index).padStart(6) + '  ' + e.sources + ' 项评测' + (e.sensitive ? ' · 证据敏感' : '')));
    }
  }
}
async function agents(offline, log) {
  const t0 = Date.now();
  const r = await board.runAgents({ snaps: offline ? offlineSnaps(AG.SOURCES, 'agent-') : undefined, log });
  const j = JSON.parse(fs.readFileSync(board.AG_OUT, 'utf8'));
  console.log('智能体攻击能力榜：' + (r.changed ? '证据有变化，已发布新一轮' : '证据未变化，只更新检查时间') + '；' + r.agents + ' 个智能体' +
    (r.failed.length ? '；抓取失败（沿用旧快照）：' + r.failed.join('、') : '') + '（' + (Date.now() - t0) + 'ms）');
  Object.values(j.boards)[0].entries.slice(0, 5).forEach(e => console.log('  ' + String(e.rank).padStart(2) + '  ' + e.agent.padEnd(22) + String(e.pass).padStart(6) + '%  ' + e.org + (e.tags.length ? ' · ' + e.tags.join('、') : '')));
}
main().then(() => (want('--agent') ? agents(has('--offline'), m => console.log(m)) : null)).catch(e => { console.error(e); process.exit(1); });
