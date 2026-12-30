'use strict';
/**
 * 页面打开时用的两份小数据（2026-12-26 PF1226 提速），server.js 按需生成、源文件变了才重算：
 *   /data/arch-week.json    安全动态页「近 7 天」用：两份往期里近 16 天的条目。近 8 天、又不在当前列表里的带全部内容（f:1，时间线要显示，UN1230），
 *                           其余只留计数要的几项（算上周对比）（原来一打开就下载两份 90 天往期，共约 860KB）。
 *                           页面仍用同一段 scxPool / scxCount 去重和计数，结果与下载整份往期一致；搜索、按链接定位往期卡片时照旧取整份
 *   /data/experts-ref.json  法规详情、大事记里「💬 N 位海外专家评论」用：只留提到法规或大事记的条目（原来取整份 experts-data.json）
 */
const FULL = 8;    // 时间线放近 7 个北京日的全部条目（UN1230），多留一天
const DAYS = 16;   // 页面数近 7 天和上一个 7 天，按新加坡/北京时间的日期算，多留两天
const list = j => (j && Array.isArray(j.items) ? j.items : []);
const recent = (i, cut) => { const t = new Date(i.date || i.publishedAt || i.discoveredAt || 0).getTime(); return t >= cut; };
const also = i => { const a = (i.also || []).map(x => x && (x.url || (typeof x === 'string' ? x : ''))).filter(Boolean); return a.length ? { also: a.map(url => ({ url })) } : {}; };
const base = i => Object.assign({ url: i.url || (i.links && (i.links.original || i.links.aihot)) || '', date: i.date || i.publishedAt || i.discoveredAt || '' }, i.aihotUrl ? { aihotUrl: i.aihotUrl } : {}, also(i));
/** cur：当前两份列表（安全动态、治理动态），已在里面的不用再带内容；shown：治理条目页面显不显示（mobile.js 的 govShown），不显示的不带内容 */
function archWeek(safety, news, now, cur, shown) {
  const t0 = now || Date.now(), cut = t0 - DAYS * 864e5, fcut = t0 - FULL * 864e5, have = new Set((cur || []).flatMap(list).map(i => i.url).filter(Boolean));
  const full = i => { const o = Object.assign({}, i, { f: 1 }); for (const k of ['lastShown', 'dateBing', 'aiid']) delete o[k]; return o; }, show = i => i.url && (i.title || i.titleZh) && !have.has(i.url) && recent(i, fcut);
  return {
    days: DAYS,
    safety: list(safety).filter(i => recent(i, cut)).map(i => show(i) ? full(i) : Object.assign(base(i), { type: i.type }, i.url ? {} : { title: i.title })),
    /* 治理条目显不显示由页面的 govShown 判断：官方来源、精选、分数；55–64 分的还要看标题里有没有监管机构的动作，所以只有这些带标题 */
    news: list(news).filter(i => !i.inSafety && recent(i, cut)).map(i => show(i) && (shown ? shown(i) : i.tier === 'gov' || i.selected || i.score >= 55) ? full(i) : Object.assign(base(i), i.tier === 'gov' ? { tier: 'gov' } : {}, i.selected ? { selected: true } : {}, { score: i.score },
      !i.url || (i.tier !== 'gov' && !i.selected && i.score >= 50 && i.score < 65) ? { title: i.title, titleZh: i.titleZh } : {})),
  };
}
function expertsRef(d) {
  return { updated: (d && d.updated) || '', items: list(d).filter(i => i.who && i.name && ((i.laws || []).length || i.incident)).map(i => Object.assign({ who: i.who, name: i.name },
    i.zh ? { zh: i.zh } : {}, (i.laws || []).length ? { laws: i.laws.filter(Boolean).map(l => ({ id: l.id })) } : {}, i.incident ? { incident: { id: i.incident.id } } : {})) };
}
module.exports = { archWeek, expertsRef, DAYS };
