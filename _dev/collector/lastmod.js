/**
 * sitemap 里单条内容（/law/、/qa/、/incidents/、/weekly/）的 lastmod（2026-12-07 搜索检查）。
 *   - 以前法规、大事记都用页面文件的修改时间：每部署一次，107 部法规和全部大事记都显示「刚更新」。
 *     Google 只在 lastmod 一直准确时才参考它，所以改成每条用自己的日期。
 *   - 记下每个网址的内容签名（同 IndexNow：indexnow.signature）是什么时候变成现在这样的。
 *     状态存 state/lastmod.json：{ at: { 路径: [签名, 毫秒或 null] } }（部署包不含 state/，服务器上的会保留）。
 *   - 第一次运行（还没有状态文件）：用条目自带的可信日期 e.at（法规的 reviewed、每周要点的 generated）；
 *     没有可信日期的记成 null，sitemap 就不写这一条的 lastmod，宁缺不写错。
 *   - 之后新出现的网址、签名变了的网址，记成当时。
 *   - 不在清单里的网址也不删：问答数据偶尔读不到时，不至于把 97 道题都当成新的。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { signature } = require('./indexnow');

let MEM = null;   // { file, first, at }：同一进程里只读一次状态文件

function load(file) {
  let o = null;
  try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* 还没有，或坏了：当第一次 */ }
  const ok = o && o.at && typeof o.at === 'object';
  return { file, first: !ok, at: ok ? o.at : {} };
}
function save(m) {
  const tmp = m.file + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(path.dirname(m.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ at: m.at }));
    fs.renameSync(tmp, m.file);
  } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) { /* 没写出来 */ } }   // 写不进去也照常出 sitemap，下次再写
}

/**
 * @param entries  [{path, at, sig}]：at 是可信日期（毫秒）或 null；没有 sig 的条目（页签）原样返回
 * @param stateDir 状态目录；为空时不记，只用可信日期（本地预览、测试）
 * @param now      当前时间（毫秒），测试用
 * @returns 同样的条目，at 换成这一条内容最近一次变化的时间（不知道就是 null）
 */
function track(entries, stateDir, now) {
  if (!stateDir) return entries;
  const file = path.join(stateDir, 'lastmod.json');
  if (!MEM || MEM.file !== file) MEM = load(file);
  const t = now || Date.now();
  let dirty = false;
  const out = entries.map(e => {
    if (e.sig == null) return e;
    const h = signature(e), r = MEM.at[e.path];
    if (r && r[0] === h) return Object.assign({}, e, { at: r[1] });
    const at = !r && MEM.first ? (e.at || null) : t;
    MEM.at[e.path] = [h, at];
    dirty = true;
    return Object.assign({}, e, { at });
  });
  if (dirty) { MEM.first = false; save(MEM); }
  return out;
}
/* 测试用：丢掉进程里缓存的状态 */
function reset() { MEM = null; }

module.exports = { track, reset };
