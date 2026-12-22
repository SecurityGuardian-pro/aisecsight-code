/**
 * 站内浏览统计的事件（2026-11-13）。
 * 网站是单页应用：进站后切换页签不再请求页面，原来统计不到读者进站后看了哪些栏目。页面在三种时候各发一次 GET /api/ev：
 *   栏目浏览        t=tab&k=<页签>                     切到某个页签并显示（含手机子页签；进站时的第一个页签也记）
 *   站内打开法规详情  t=law&k=<法规 id>                 在站内打开某部法规的详情（直接打开 /law/<id> 已算页面打开，不重复记）
 *   原文点击        t=out&k=<栏目>&s=<来源名>           在动态类栏目里点条目去原文；只记栏目与来源名，不记网址
 *   法规向导选项    t=guide&k=<r|g|s|t>&s=<选项代码>     点选向导的一项（2026-12-09）；k=share 是「复制结果链接」
 *   打开速度        t=perf&k=<进站页>&s=<m|d>.<响应>.<首屏>.<主要内容>.<可操作>   每次进站发一次（2026-11-28），四个数是毫秒：
 *                   服务器开始返回、第一次画出内容、最大内容画出、页面脚本跑完可以点；m 手机、d 电脑
 *                   2026-12-01 起可再带 .<0|1>.<今日看点>：程序代码这次是否从网上下载（1 第一次来或网站更新后、0 用的缓存）、今日看点第一次画出的毫秒（0 = 没有）
 * 条目点击（2026-12-04）：原文点击 t=out 可再带 &i=<条目编号>；站内打开条目 t=item&k=<栏目>&i=<编号>（站内切换不经过 Caddy，所以单独记；2026-12-08 起安全动态、治理条目卡片展开「详情」也记，k 为 safety / news）。编号规则见 ITEM_ID / itemId。
 * server.js 只回 204、不存任何东西；
 * 不用 cookie、不做指纹、不发第三方；同一次页面加载里同一栏目、同一部法规、同一条原文只记第一次（页面里去重）。
 * 2026-12-04 起每条事件可再带 &u=<当天随机号>&r=<0|1>（读者计数，见 parse）：浏览器本机存当天日期、当天随机号与最近一次来的日期，第二天随机号换新，不能跨天认人。
 */
'use strict';

/* 原文点击记哪些栏目：安全动态、治理动态、白皮书、每周要点、大事记，加首页「今日看点」（hl） */
const OUT_TABS = ['safety', 'news', 'wp', 'weekly', 'incidents', 'hl', 'experts'];   // 2026-12-04 加 experts：海外观点「看原文」的点击（之前回 400，不计入）
/* 条目编号（2026-12-04）：原文点击可带 i=<编号>，站内打开条目（t=item）必须带。编号只含字母、数字、_ . -，最长 24 位：
   海外观点＝观点编号（/experts/p/<编号>，页面 xpData 里 lawFnv(id||url)）；大事记＝事件编号（日期，同日多起加 b、c…）；其余＝原文网址的 lawFnv（8 位十六进制）。
   */
const ITEM_ID = /^[A-Za-z0-9_.-]{1,24}$/;
const itemId = s => { s = String(s || ''); let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return ('0000000' + h.toString(16)).slice(-8); };
const cleanSrc = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '（未知）';

/** 解析查询串（字符串或 URLSearchParams）；格式不对返回 null（server.js 回 400，统计不计） */
function parse(q) {
  let sp;
  try { sp = typeof q === 'string' ? new URLSearchParams(q.replace(/^\?/, '')) : q; } catch (e) { return null; }
  const x = parseEv(sp); if (!x) return null;
  /* 读者计数（2026-12-04）：每条事件可再带 u=<当天随机号 8 位> 与 r=<0|1>（之前 14 天来过）。页面在浏览器本机只存这两样（当天日期、随机号、最近一次来的日期），
     第二天随机号换新，不能跨天认出同一人；格式不对的不带（事件本身照收），旧页面不带 */
  const u = sp.get('u'), r = sp.get('r');
  if (/^[a-z0-9]{8}$/.test(u || '')) x.u = u;
  if (r === '0' || r === '1') x.r = +r;
  /* 只认 1，其他值当没带 */
  if (sp.get('st') === '1') x.st = 1;
  /* 条目编号（2026-12-04）：格式不对的不带（原文点击照收，同 u、r）；t=item 没有合法编号的在 parseEv 里就不收 */
  const i = sp.get('i');
  if ((x.t === 'out' || x.t === 'item') && ITEM_ID.test(i || '')) x.i = i;
  return x;
}
function parseEv(sp) {
  const t = sp.get('t'), k = sp.get('k') || '';
  if (t === 'tab' && /^[a-z0-9]{1,24}$/.test(k)) return { t, k };
  if (t === 'law' && /^[A-Za-z0-9_.-]{1,64}$/.test(k)) return { t, k };
  if (t === 'out' && OUT_TABS.includes(k)) return { t, k, s: cleanSrc(sp.get('s')) };
  /* 站内打开条目（2026-12-04）：单页内打开海外观点详情、今日看点点进安全动态卡片、白皮书、大事记详情，不经过 Caddy；t=item&k=<栏目>&i=<编号> */
  if (t === 'item' && OUT_TABS.includes(k) && ITEM_ID.test(sp.get('i') || '')) return { t, k };
  /* 页内标签切换（2026-11-20 治理动态并入安全动态）：t=tag&k=safety&s=gov|agent|vuln|model|all，看「治理与监管」还有没有人点 */
  if (t === 'tag' && k === 'safety' && /^[a-z]{1,12}$/.test(sp.get('s') || '')) return { t, k, s: sp.get('s') };
  /* 法规向导（2026-12-09）：t=guide&k=r|g|s|t&s=<选项代码>，读者点选「你是谁 / 地区 / 州 / 涉及什么」的某一项时记一次（只记这一项，不记整组选择）；
     k=share 是点了「复制结果链接」。打开向导照栏目浏览记 t=tab&k=guide */
  if (t === 'guide' && /^[rgst]$/.test(k) && /^[a-z]{2,8}$/.test(sp.get('s') || '')) return { t, k, s: sp.get('s') };
  if (t === 'guide' && k === 'share') return { t, k, s: '' };
  /* 打开速度（2026-11-28）：格式严格，数值 0–99999 毫秒 */
  /* 2026-12-01 可再带两项 .<0|1>.<今日看点毫秒>（cold、hl）；旧格式照收 */
  if (t === 'perf' && /^[a-z0-9]{1,24}$/.test(k) && /^[md](\.\d{1,5}){4}(\.[01]\.\d{1,5})?$/.test(sp.get('s') || '')) { const v = sp.get('s').split('.'); return Object.assign({ t, k, s: sp.get('s'), dev: v[0], ttfb: +v[1], fcp: +v[2], lcp: +v[3], int: +v[4] }, v.length > 5 ? { cold: +v[5], hl: +v[6] } : {}); }
  return null;
}

module.exports = { parse, OUT_TABS, cleanSrc, itemId, ITEM_ID };
