/**
 * 合规日历：把法规库里已有的未来日期按时间排出来。
 * 页面的「接下来」提示条、「即将到来」视图（/calendar）、法规详情的「下一个关键日期」与日历订阅 /calendar.ics 用同一份结果（server.js 的 /calendar.json），
 * 所以页面与订阅里的条数一致。
 *
 * 数据：LAW_DETAIL[id].dates 里晚于「今天 − 14 天」的条目，加上 LAWS[].ms 里的未来节点；两边同一「日期 + 法规」的合成一条（标题取 ms 的 t）。
 * 合并：同一天、同一地区（中国 / 美国 / 欧盟 / 其他）的条目合成一条（如 12-02 欧盟 AI 法、简化法案与两份配套文件同一件事；
 *       2027-01-01 的 11 部美国州法），合并后逐部列出各自的事项，条内按类别分组。
 * 类别：按事项文字里最先出现的关键词判断（报告与审计 / 截止 / 到期 / 义务开始适用 / 生效），判断不出归「其他」。
 * 只有年月（YYYY-MM）的日期排在当月末尾，不算倒计时天数。今天按北京时间算。
 * 已过：刚过去 14 天内、且之前作为未来日期出现过（opts.seen，server.js 记在 state/calendar-seen.json）的保留，标「已过」；
 *       法规库里事后才记上的过去节点（如某天的新闻）从没在日历里出现过，不算。opts.realToday 之后的日期（用 ?asof= 模拟未来某天时）视为出现过。
 */
'use strict';
const crypto = require('crypto');

const PAST_DAYS = 14;
const GROUP_NAME = { cn: '中国', us: '美国', eu: '欧盟', intl: '国际', apac: '亚太', other: '其他' };
/* 类别：[键, 名称, 关键词]；按事项文字里最先出现的关键词定类，同一位置按这里的顺序 */
const CATS = [
  ['report', '报告与审计', /报告|审计|备案/],
  ['deadline', '截止', /截止|提交|转化|须|完成|届满|宽限/],   // 宽限期届满 = 合规完成的最后期限，归截止（2026-11-13 peer 核对）
  ['expire', '到期', /到期|失效/],                            // 到期：法规本身失效（如犹他州第 72 章到期）
  ['apply', '义务开始适用', /适用|起算|义务\S{0,3}(开始|施行)/],
  ['effect', '生效', /生效|施行|实施/],
];
const CAT_NAME = Object.fromEntries(CATS.map(c => [c[0], c[1]]).concat([['other', '其他']]));

const bjDay = ms => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
const dayNo = d => Date.parse(d + 'T00:00:00Z') / 86400e3;
/** 只有年月的日期按当月最后一天排序 */
function sortKey(d) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) + '~';
}
function catOf(text) {
  let best = null;
  for (const [k, , re] of CATS) {
    const m = re.exec(text || '');
    if (m && (!best || m.index < best.i)) best = { k, i: m.index };
  }
  return best ? best.k : 'other';
}
const short = l => l.name;
/* 首页提示条用的短名：法规名去掉括注与书名号（「加州 AI 独立审计框架(SB813 / AB1405) 与行政令 N-9-26」→「加州 AI 独立审计框架」）；
   不以地区开头的补上地区（「《数字综合简化法案》(AI 部分)」→「欧盟数字综合简化法案」） */
const REGION_HEAD = /^(欧盟|美国|中国|英国|日本|韩国|新加坡|意大利|越南|澳大利亚|加拿大|国际|加州|纽约|科罗拉多|伊利诺伊|德克萨斯|得克萨斯|康涅狄格|夏威夷|犹他|明尼苏达|弗吉尼亚|华盛顿|田纳西|马里兰|俄勒冈|新泽西|佛罗里达|佐治亚|蒙大拿|深圳|上海|广州|北京|浙江|ISO|NIST|OECD|联合国)/;
/* 名字太长、截断后看不懂的，人工给短名（2026-12-27 CC1227：首页弧线上出现「中国GB 45438-2025…」「实践指南人工智能应用安全指…」） */
const SHORT_FIX = { gb45438: 'AI 生成内容标识国标', tc260_apppg_sector: 'AI 应用安全行业指引' };
function shortName(l) {
  if (SHORT_FIX[l.id]) return SHORT_FIX[l.id];
  let n = unparen(String(l.name).replace(/[(（]/g, ' $&')).replace(/\s+与行政令.*$/, '').replace(/[《》]/g, '').replace(/^(欧盟)新/, '$1').replace(/\s+/g, ' ').trim();
  if (!REGION_HEAD.test(n) && GROUP_NAME[l.group] && l.group !== 'other') n = GROUP_NAME[l.group] + n;
  n = n.split('：')[0];   // 「…目录修订：拟增列人工智能等技术」只取冒号前
  return n.length > 16 ? n.slice(0, 15).trim() + '…' : n;
}
/* 事项的短说法：第一个分句，去掉条款号括注（「成员国转化截止，适用于此后…」→「成员国转化截止」） */
const unparen = t => { let x = String(t || ''), y; do { y = x; x = x.replace(/[(（][^()（）]*[)）]/g, ''); } while (x !== y); return x.replace(/[(（][^)）]*$/, ''); };   // 嵌套括注一层层剥，截断后没闭合的也去掉
const shortEvent = e => unparen(String(e || '').split(/[；;，,]/)[0]).replace(/\s+/g, ' ').trim();

/**
 * laws：[{id, name, group, region, type, ms}]；detail：{id: {dates:[{d, e}]}}；today：北京时间 YYYY-MM-DD（测试可传）；
 * opts.seen：出现过的「日期|法规」集合；opts.realToday：真实的今天
 * 返回 { today, futureKeys（今天及以后的「日期|法规」，供记入 seen）, events:[{id, d, partial, days, past, group, region, title, cats, items:[{id, name, e, cat}]}] }，按日期排
 */
function build(laws, detail, today, opts) {
  today = today || bjDay(Date.now());
  const seen = (opts && opts.seen) || new Set(), real = (opts && opts.realToday) || today;
  const from = new Date((dayNo(today) - PAST_DAYS) * 86400e3).toISOString().slice(0, 10);
  const byId = Object.fromEntries(laws.map(l => [l.id, l]));
  const raw = new Map();   // 「日期|法规」→ 条目
  const put = (d, id, e, t, also) => {
    if (!byId[id] || !/^\d{4}-\d{2}(-\d{2})?$/.test(d)) return;
    const sd = sortKey(d).slice(0, 10), k = d + '|' + id;
    if (sd < from || (sd < today && !seen.has(k) && !(sd > real))) return;
    const x = raw.get(k);
    if (x) { if (t && !x.t) x.t = t; if (e && !x.e) x.e = e; return; }
    raw.set(k, { d, id, e: e || '', t: t || '' });
  };
  for (const l of laws) {
    for (const x of ((detail[l.id] || {}).dates || [])) put(String(x.d), l.id, x.e, '');
    if (Array.isArray(l.ms)) for (const m of l.ms) put(String(m.d), l.id, '', m.t);   // 里程碑节点：同一「日期 + 法规」已有日期记录时只借它的标题
  }
  /* 同一天、同一地区合成一条 */
  const groups = new Map();
  for (const x of raw.values()) {
    const g = byId[x.id].group || 'other', k = x.d + '|' + g;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const events = [];
  for (const [k, xs] of groups) {
    const [d, g] = k.split('|');
    const items = xs.map(x => ({ id: x.id, name: short(byId[x.id]), e: x.e || x.t, cat: catOf(x.e || x.t), ms: x.t }))
      .sort((a, b) => CATS.findIndex(c => c[0] === a.cat) - CATS.findIndex(c => c[0] === b.cat) || a.name.localeCompare(b.name, 'zh'));
    const cats = [...new Set(items.map(i => i.cat))].sort((a, b) => Object.keys(CAT_NAME).indexOf(a) - Object.keys(CAT_NAME).indexOf(b));
    const lead = xs.find(x => x.t);   // 有里程碑标题的那条做标题（如「欧盟 AI 法：私密深伪 / CSAM 禁止项适用」）
    const title = items.length === 1 ? items[0].e + ' · ' + items[0].name
      : lead ? lead.t + '（' + items.length + ' 部法规）'
        : new Set(items.map(i => i.e)).size === 1 ? items[0].e + '（' + items.length + ' 部法规）'   // 几部法规写的是同一件事（如 11-16 N-9-26 修法建议提交截止）
        : items.length + ' 部' + (GROUP_NAME[g] || '') + '法规：' + cats.map(c => CAT_NAME[c]).join('、');
    /* 短标题（首页「接下来」）：哪个地区、哪部法规、什么事 */
    const sn = byId[items[0].id] ? shortName(byId[items[0].id]) : items[0].name;
    const brief = items.length === 1 ? sn + '：' + shortEvent(items[0].e)
      : lead ? lead.t
        : new Set(items.map(i => i.e)).size === 1 ? sn + '等 ' + items.length + ' 部：' + shortEvent(items[0].e)
          : (heads => (heads.length ? heads.slice(0, 3).join('、') + (heads.length > 3 ? '等 ' : ' ') + items.length + ' 部法规' : sn + '等 ' + items.length + ' 部'))(
            [...new Set(items.map(i => (shortName(byId[i.id]).match(REGION_HEAD) || [])[1]).filter(h => h && h !== GROUP_NAME[g]))]) +
            '：' + cats.slice(0, 2).map(c => CAT_NAME[c]).join('、') + (cats.length > 2 ? '等' : '');
    const partial = d.length === 7, sk = sortKey(d);
    const days = partial ? null : dayNo(d) - dayNo(today);
    events.push({ id: d + '-' + g, d, partial, sort: sk, days, past: partial ? sk.slice(0, 7) < today.slice(0, 7) : days < 0, group: g, region: GROUP_NAME[g] || g, title, brief, cats, items });
  }
  events.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.group.localeCompare(b.group)));
  events.forEach(e => delete e.sort);
  const futureKeys = [...raw.values()].filter(x => sortKey(x.d).slice(0, 10) >= today).map(x => x.d + '|' + x.id);
  return { today, pastDays: PAST_DAYS, catNames: CAT_NAME, futureKeys, events };
}

/* ---------- 英文（2027-01-01 EN0103）：同一批日期，法规名、事项、地区换成英文。事项取 laws-en.json 里同一天的译文，对不上的写类别，不出中文 ---------- */
const GROUP_EN = { cn: 'China', us: 'United States', eu: 'European Union', intl: 'International', apac: 'Asia-Pacific', other: 'Other' };
const CAT_EN = { report: 'Report or audit', deadline: 'Deadline', expire: 'Expires', apply: 'Obligations apply', effect: 'Takes effect', other: 'Other date' };
const CATS_EN = { report: 'reports due', deadline: 'deadlines', expire: 'expirations', apply: 'new obligations', effect: 'effective dates', other: 'updates' };   // 同一天几部法规各不相同时
const LAND_EN = { 越南: 'Vietnam', 韩国: 'South Korea', 日本: 'Japan', 新加坡: 'Singapore', 印度: 'India', 澳大利亚: 'Australia', 英国: 'United Kingdom', 巴西: 'Brazil', 加拿大: 'Canada', 意大利: 'Italy', 阿联酋: 'UAE' };
/** cal：build() 的结果；o = { detail: 中文详情, en: laws-en.json 的 items, name: id → 英文短名, tx: 日期写法换成英文的函数 } */
function english(cal, o) {
  const tx = o.tx || (s => s), zh = s => /[\u3400-\u9fff]/.test(s), cut = s => unparen(s).split(';')[0].replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').trim();
  const text = (d, i) => { const D = ((o.detail || {})[i.id] || {}).dates || [], E = (((o.en || {})[i.id] || {}).detail || {}).dates || [], k = D.findIndex(x => x.d === d && (x.e === i.e)); const s = k >= 0 && E.length === D.length ? String(E[k] || '') : ''; return s && !zh(s) ? tx(s) : CAT_EN[i.cat]; };
  return Object.assign({}, cal, { lang: 'en', catNames: CAT_EN, events: cal.events.map(e => {
    const land = /^(apac|other|intl)$/.test(e.group) && Object.keys(LAND_EN).find(k => e.items.some(i => i.name.includes(k))), region = land ? LAND_EN[land] : GROUP_EN[e.group] || GROUP_EN.other;
    const items = e.items.map(i => ({ id: i.id, name: o.name(i.id), e: text(e.d, i), cat: i.cat })), n = items.length, lead = e.items.findIndex(i => i.ms), same = new Set(items.map(i => i.e)).size === 1;
    const one = n === 1 || lead >= 0 || same ? items[Math.max(0, lead)] : null, cnt = {}; items.forEach(i => { cnt[i.cat] = (cnt[i.cat] || 0) + 1; });
    const cats = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]), what = one && !/^(Takes effect|Deadline|Expires)$/.test(one.e) || n === 1 ? cut(one.e) : cats.length === 1 && cats[0] === 'effect' ? 'take effect' : cats.slice(0, 3).map(k => CATS_EN[k]).join(', ');
    const who = n === 1 ? items[0].name : n + ' ' + (e.group === 'us' ? 'US' : e.group === 'eu' ? 'EU' : e.group === 'cn' ? 'Chinese' : region) + ' laws';
    const many = who + (what === 'take effect' ? ' ' : ': ') + what;
    return Object.assign({}, e, { region, title: n === 1 || lead >= 0 ? cut(one.e) + ' · ' + one.name + (n > 1 ? ' (' + n + ' laws)' : '') : many, brief: many, nw: [who, what], items });
  }) });
}

/* ---------- 日历订阅（iCalendar，RFC 5545）：每条一个全天事件；标题「事项 · 法规名」，备注逐部列出并附网站链接 ---------- */
const icsEsc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** 按 75 字节折行（不拆开 UTF-8 多字节字符） */
function fold(line) {
  const out = []; let cur = '', n = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; }
    cur += ch; n += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const ymd = d => d.replace(/-/g, '');
const nextDay = d => new Date((dayNo(d) + 1) * 86400e3).toISOString().slice(0, 10);
function monthEnd(d) { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }

/** cal：build() 的结果；base：站点根地址；region：只要某地区（cn / us / eu），空为全部 */
function ics(cal, base, region, now) {
  const stamp = new Date(now || Date.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const evs = cal.events.filter(e => !region || e.group === region);
  const en = cal.lang === 'en', X = (zh, e) => (en ? e : zh), q = en ? '?lang=en' : '';
  const name = X('AISecSight 合规日历', 'AISecSight AI law calendar') + (region ? ' · ' + ((en ? GROUP_EN : GROUP_NAME)[region] || region) : '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AISecSight//Compliance Calendar//' + X('ZH', 'EN'), 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + icsEsc(name), 'X-WR-TIMEZONE:Asia/Shanghai',
    'X-WR-CALDESC:' + icsEsc(X('AI 安全法规与标准的生效、适用、截止与报告日期，来自 AISecSight 法规库；日期有更新会自动同步。', 'Effective dates, deadlines and reporting dates of AI security laws and standards, from the AISecSight law library. Changes sync automatically. ') + base + '/calendar' + q),
    'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H'];
  for (const e of evs) {
    const d0 = e.partial ? monthEnd(e.d) : e.d;
    const uid = crypto.createHash('sha1').update(e.id).digest('hex').slice(0, 16) + '@aisecsight.com';
    const desc = (e.partial ? X('日期只到月份（' + e.d + '），排在当月最后一天。\n', 'Only the month has been announced, so this is shown on its last day.\n') : '') +
      e.items.map(i => X('· ' + i.name + '：' + i.e + '（' + cal.catNames[i.cat] + '）\n  ', '· ' + i.name + ': ' + i.e + '\n  ') + base + '/law/' + i.id + q).join('\n') +
      X('\n\n全部日期：', '\n\nAll dates: ') + base + '/calendar' + q;
    L.push('BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + ymd(d0), 'DTEND;VALUE=DATE:' + ymd(nextDay(d0)),
      'SUMMARY:' + icsEsc((e.partial ? X('（' + e.d.replace('-', ' 年 ') + ' 月内）', '(Some time this month) ') : '') + e.title), 'DESCRIPTION:' + icsEsc(desc),
      'URL:' + (e.items.length === 1 ? base + '/law/' + e.items[0].id : base + '/calendar') + q, 'CATEGORIES:' + icsEsc(e.cats.map(c => cal.catNames[c]).join(',')),
      'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

module.exports = { build, english, ics, catOf, CAT_NAME, GROUP_NAME, PAST_DAYS, bjDay };
