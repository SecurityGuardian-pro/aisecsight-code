/**
 *
 * 为什么不改 data/*.json：服务器每小时按自己的条目库重算并覆盖 data/ 下的发布文件，本机改的发布文件部署后最多撑一小时。
 * 为什么不进 MANUAL_KEEP：它只放行库里已有的条目；这里的条目库里没有（或有但被「无摘要」规则藏了）。
 * 做法：publish() 每次发布前把这里的条目并进一份条目库的副本（不写回 state/items.json），之后和普通条目走同一套视图规则
 *      （评分、合并、往期归档都照常）。条目超过 MAX_AGE_DAYS 天自动不再并入。
 *
 * 字段：id / url / title / summary / source / date / discoveredAt / feeds 同采集到的条目（feeds 必须是进安全动态视图的信源 id）；
 *   manualZh { title, summary }  人工中文标题与摘要（页面中文版用，不经机器翻译）
 *   alsoManual [{ source, title, titleZh, url, date }]  「另有报道」
 *   sev / type / score  风险等级、类别、评分（可不写，按规则自动判；规则分对媒体稿偏低时手工给）
 *   archOnly: true  事情已过 7 天、进不了当期列表的，直接补进往期（2026-12-24 TS1224）：日期照实写，不为了上当期改日期；不参与当期视图、送译和 AI 生成
 * 页面不显示「手动」之类的标记。
 */
'use strict';

const MAX_AGE_DAYS = 45;

const ITEMS = [
  // 示例见上面的字段说明
];

/** 返回「条目库副本 + 仍在有效期内的人工条目」，不改传入的条目库。人工条目排在最前，并去掉库里同一篇（同原文网址、或同标题）的采集条目：
 *  采集到的那条常常没有摘要（AP 原文页拦截抓取），发布时按标题去重留先出现的那条，人工条目排后面就被它顶掉 */
const normT = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** 仍在有效期内的人工条目（withManual 并入的就是这些；worker 送译时看有没有，见 publish.alsoTrWithManual） */
function active(now) {
  const t = now == null ? Date.now() : now;
  return ITEMS.filter(m => !m.archOnly && t - new Date(m.date).getTime() <= MAX_AGE_DAYS * 86400e3);
}
/** 直接进往期的人工条目（archOnly），publish 归档时并进去；整理成当期卡片的样子，交给 archSlim */
function archCards(now) {
  const t = now == null ? Date.now() : now;
  return ITEMS.filter(m => m.archOnly && t - new Date(m.date).getTime() <= MAX_AGE_DAYS * 86400e3).map(m => ({
    date: m.date, title: m.title, titleZh: m.manualZh.title, titleEn: m.titleEn, summary: m.manualZh.summary, summaryZh: m.manualZh.summary, summaryEn: m.summaryEn,
    enBy: m.titleEn ? 'manual' : undefined, source: m.source, url: m.url, type: m.type, sev: m.sev, score: m.score, added: m.discoveredAt, also: (m.alsoManual || []).slice() }));
}
function withManual(items, now) {
  const live = active(now);
  const out = new Map(live.map(m => [m.id, Object.assign({}, m, { manual: true })]));
  const urls = new Set(live.map(m => m.url)), titles = new Set(live.map(m => normT(m.title)));
  for (const [id, it] of items) {
    if (urls.has(it.url) || urls.has(it.origUrl) || titles.has(normT(it.title))) continue;
    out.set(id, it);
  }
  return out;
}

module.exports = { ITEMS, MAX_AGE_DAYS, active, archCards, withManual };
