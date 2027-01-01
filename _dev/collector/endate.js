'use strict';
/**
 * 英文版的日期（2027-01-01 EN0101）：2026-12-24 → Dec 24, 2026。数据里照旧写 2026-12-24，显示时换。
 * enDay / enMD / enRg / enDates / enWalk 与电脑版页面里的同名函数一字不差（自测核对），改一处要一起改。
 * at(iso, f) 是手机英文页上的时刻：服务器先按北京时间写好，m.js 到读者手机上改成当地时间。
 *   f：r = 今天只写 8:05 AM、更早写 Jan 1，t = 8:05 AM，dt = Jan 1, 8:05 AM，d = Jan 1（不是今年的带年份），x = 8:05 AM · Jan 1, 2027
 */
const EN_MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const enDay = d => { const m = /^(\d{4})-(\d\d)(?:-(\d\d))?$/.exec(d || ''); return m ? EN_MON[m[2]-1]+(m[3] ? ' '+(+m[3])+', ' : ' ')+m[1] : String(d || ''); };
const enMD = d => { const m = /^\d{4}-(\d\d)-(\d\d)$/.exec(d || ''); return m ? EN_MON[m[1]-1]+' '+(+m[2]) : enDay(d); };
const enRg = (a, b) => a.slice(0,4)!==b.slice(0,4) ? enDay(a)+' – '+enDay(b) : enMD(a)+(a.slice(0,7)===b.slice(0,7) ? '–'+(+b.slice(8)) : ' – '+enMD(b))+', '+b.slice(0,4);
const enDates = s => String(s).replace(/(^|[^\w\/.=&%-])(20\d\d-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)(?![\w-]|\/\d)/g, (m, a, d) => a+enDay(d));
const enWalk = o => { for(const k in o){ const v = o[k]; if(typeof v==='string'){ if(!/^(d|u|url|h|h1|h2|id)$/.test(k)) o[k] = enDates(v); } else if(v && typeof v==='object') enWalk(v); } return o; };
/* 英文新闻的写法（EN0102）：enOne 取第一句（缩写的点不算句号）；enAlt：中文原文、另有英文报道时挑英文那篇（官方 > 机构 > 媒体，再按最早），没有返回 null */
const EN_ABBR = /(?:^|[\s(“"])(?:[A-Z]|[A-Z]\.[A-Z]|Mr|Mrs|Ms|Dr|Prof|Gov|Sen|Rep|Gen|St|Inc|Corp|Ltd|Co|No|vs|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|a\.m|p\.m|e\.g|i\.e|al|approx|est)\.$/;
const enOne = s => { s = String(s || '').replace(/#[^#]{2,90}#/g, ' ').replace(/\s+/g, ' ').trim(); const re = /[.!?]["”’)\]]*\s+(?=["“‘(\[]?[A-Z0-9])/g; let m; while((m = re.exec(s))){ const h = s.slice(0, m.index + m[0].length).trim(); if(h.length >= 45 && !EN_ABBR.test(h)) return h; } return s.replace(/\s+\S*(?:…|\.\.\.)$/, '…'); };
const enAlt = it => { const zh = x => /[一-鿿]/.test(String(x || '')), T = {gov:0, org:1, media:2}; if(!zh(it.title)) return null; return (it.also || []).filter(a => a && /^https?:\/\//.test(a.url || '') && a.title && !zh(a.title) && !zh(a.source)).sort((a, b) => ((T[a.tier] == null ? 3 : T[a.tier]) - (T[b.tier] == null ? 3 : T[b.tier])) || (new Date(a.date) - new Date(b.date)))[0] || null; };

/* 只有中文来源的（标题、来源名都是中文，也没有英文报道）：英文版排在国际新闻后面 */
const enLocal = it => { const zh = x => /[一-鿿]/.test(String(x || '')); return zh(it.title) && zh(it.source && it.source.name || it.source) && !enAlt(it); };
const DONE = new WeakSet();
/** incidents-en.json 读进来的对象：日期换一遍（同一个对象只换一次） */
const incEn = j => { if (j && j.items && !DONE.has(j)) { enWalk(j.items); DONE.add(j); } return j; };

function atText(v, f) {
  const t = new Date(v).getTime(); if (v == null || v === '' || isNaN(t)) return '—';
  const d = new Date(t + 8 * 36e5), n = new Date(Date.now() + 8 * 36e5), h = d.getUTCHours(), y = d.getUTCFullYear();
  const tm = (h % 12 || 12) + ':' + String(d.getUTCMinutes()).padStart(2, '0') + (h < 12 ? ' AM' : ' PM'), md = EN_MON[d.getUTCMonth()] + ' ' + d.getUTCDate(), day = md + (y !== n.getUTCFullYear() ? ', ' + y : '');
  if (f === 'r') return d.getTime() - d.getTime() % 864e5 === n.getTime() - n.getTime() % 864e5 ? tm : day;
  return f === 't' ? tm : f === 'd' ? day : f === 'x' ? tm + ' · ' + md + ', ' + y : day + ', ' + tm;
}
const at = (v, f) => { const t = new Date(v).getTime(); return v == null || v === '' || isNaN(t) ? '—' : '<time data-at="' + new Date(t).toISOString() + '" data-f="' + f + '">' + atText(v, f) + '</time>'; };
/* 要先经过转义或套进整句的地方：先放记号，整页拼好再换成 <time> */
const tok = (v, f) => { const t = new Date(v).getTime(); return v == null || v === '' || isNaN(t) ? '—' : '\u0001' + f + new Date(t).toISOString() + '\u0001'; };
const untok = h => h.indexOf('\u0001') < 0 ? h : h.replace(/\u0001(dt|t|d|x|r)([\dT:.Z-]+)\u0001/g, (m, f, v) => at(v, f));
module.exports = { EN_MON, enDay, enMD, enRg, enDates, enWalk, enOne, enAlt, enLocal, incEn, at, atText, tok, untok };
