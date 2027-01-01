/**
 * RSS 输出（由 server.js 在请求时生成，不落盘）：读已发布的数据文件，频道与条目链接按请求的 Host 拼成绝对地址。
 *   /rss/news.xml        AI 治理动态
 *   /rss/safety.xml      AI 安全动态（原「模型安全」）
 *   /rss/law-review.xml  法规复核提醒（近期状态变化线索）
 *   /rss/law/<id>.xml    某部法规的相关动态
 *   /rss/weekly.xml      每周要点
 *   /rss/wp.xml          AI 安全白皮书（按收录时间排序，pubDate 为收录时间：白皮书常在发布后很久才收录）
 * 条目链接指向原文；每周要点指向网站对应一期。
 *   /rss/en/<同上>.xml   英文版（2027-01-01 EN0101）：同一份数据，标题与摘要用英文原文或英译；没有英文标题的条目不列
 */
'use strict';
const path = require('path');
const store = require('./store');

const PAGE = '/';   // 站点首页；各页签是一级路径（/news、/weekly；往期为 /weekly/2026-09-28），由 server.js 返回同一页面
const MAX = 50;
const esc = s => String(s == null ? '' : s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const rfc822 = d => { const t = new Date(d); return isNaN(t) ? new Date().toUTCString() : t.toUTCString(); };
const rd = f => store.readJSON(path.join(store.DATA_DIR, f), null);

function channel(base, self, title, desc, link, items, updated, lang) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n<channel>\n' +
    '<title>' + esc(title) + '</title>\n<link>' + esc(base + link) + '</link>\n<description>' + esc(desc) + '</description>\n' +
    '<language>' + (lang || 'zh-cn') + '</language>\n<lastBuildDate>' + rfc822(updated || Date.now()) + '</lastBuildDate>\n' +
    '<atom:link href="' + esc(base + self) + '" rel="self" type="application/rss+xml"/>\n' +
    items.slice(0, MAX).map(i =>
      '<item>\n<title>' + esc(i.title) + '</title>\n<link>' + esc(i.link) + '</link>\n<guid isPermaLink="' + (i.guidLink ? 'true' : 'false') + '">' + esc(i.guid || i.link) + '</guid>\n' +
      '<pubDate>' + rfc822(i.date) + '</pubDate>\n' + (i.source ? '<category>' + esc(i.source) + '</category>\n' : '') +
      '<description>' + esc(i.html || '') + '</description>\n</item>\n').join('') +
    '</channel>\n</rss>\n';
}
/** 动态条目 → RSS 条目：标题用中文译名，正文含摘要、来源与英文原题 */
function dynItem(it, lawName) {
  const t = it.titleZh || it.title;
  const sum = it.summaryZh || it.summary || '';
  const rel = (it.related || []).map(lawName).filter(Boolean);
  return {
    title: t, link: it.url, guid: it.url, guidLink: true, date: it.date, source: it.source,
    html: (sum ? '<p>' + esc(sum) + '</p>' : '') + '<p>来源：' + esc(it.source || '') + (it.titleZh ? '｜原题：' + esc(it.title) : '') + '</p>' +
      (rel.length ? '<p>关联法规：' + rel.map(esc).join('、') + '</p>' : '') +
      (it.also && it.also.length ? '<p>另有 ' + it.also.length + ' 家报道：' + it.also.map(a => '<a href="' + esc(a.url) + '">' + esc(a.source) + '</a>').join('、') + '</p>' : ''),
  };
}

/**
 * @param {string} p   请求路径（/rss/...）
 * @param {string} base 站点根地址（http://host:port）
 * @param {object} lawNames { id: 名称 }（法规名来自页面 LAWS，由 server.js 解析后传入）
 * @returns {string|null} XML；路径不认识或数据缺失时返回 null
 */
/* ---------- 英文版（EN0101）---------- */
const zhIn = s => /[\u4e00-\u9fff]/.test(String(s || ''));
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
const srcE = (s, u) => { const n = require('./aigen').srcEn(s) || String(s || ''); return zhIn(n) ? hostOf(u) || 'Chinese source' : n; };   // 同 mobile.srcT：来源表 → 英文名照用 → 网站域名
const titleE = it => it.titleEn || (it.en && it.en.title) || (zhIn(it.title) ? '' : it.title);
function dynItemE(it, lawName) {
  const zh = zhIn(it.title), sum = it.summaryEn || (zhIn(it.summary) ? '' : it.summary) || '', rel = (it.related || []).map(lawName).filter(Boolean), also = (it.also || []).filter(a => a.url);
  return { title: titleE(it), link: it.url, guid: it.url, guidLink: true, date: it.date, source: srcE(it.source, it.url),
    html: (sum ? '<p>' + esc(sum) + '</p>' : '') + '<p>Source: ' + esc(srcE(it.source, it.url)) + (zh ? ' (in Chinese; headline and summary translated by AISecSight)' : '') + '</p>' + (rel.length ? '<p>Related laws: ' + rel.map(esc).join('; ') + '</p>' : '') +
      (also.length ? '<p>Also covered by: ' + also.map(a => '<a href="' + esc(a.url) + '">' + esc(srcE(a.source, a.url)) + '</a>').join(', ') + '</p>' : '') };
}
function buildEn(p, base, names) {
  const k = p.replace(/^\/rss\/en\//, '').replace(/\.xml$/, ''), lawName = id => names[id] || '', L = 'en-us', by = f => (a, b) => String(f(b)).localeCompare(String(f(a))), q = '?lang=en';
  const chan = (title, desc, link, items, at) => channel(base, p, 'AISecSight · ' + title, desc, link, items.filter(i => i.title), at, L);
  if (k === 'safety' || k === 'news' || k === 'wp') {
    const j = rd({ safety: 'model-safety-data.json', news: 'ai-news-data.json', wp: 'white-paper-data.json' }[k]); if (!j || !Array.isArray(j.items)) return null;
    const at = k === 'wp' ? i => i.added || i.date : i => i.date, items = j.items.slice().sort(by(at)).map(it => Object.assign(dynItemE(it, lawName), { date: at(it) }));
    const T = { safety: ['AI Security News', 'Vulnerabilities, attacks, research and evaluations concerning AI models and agents. Duplicate reports are merged.', '/safety' + q], news: ['AI Governance News', 'AI policy, regulation, legislation and standards worldwide. Duplicate reports are merged.', '/safety?tag=gov&lang=en'],
      wp: ['AI Security Reports', 'White papers, research reports and technical guidance on AI security, newest additions first.', '/wp' + q] }[k];
    return chan(T[0], T[1], T[2], items, j.updated);
  }
  if (k === 'law-review') {
    const j = rd('law-review.json'); if (!j || !j.laws) return null;
    const items = [];
    Object.entries(j.laws).forEach(([id, arr]) => arr.filter(e => !e.lowSite).forEach(e => { const t = titleE(e); items.push({ title: t && (id === '_unlisted' ? 'Possibly not yet listed: ' : (lawName(id) || id) + ': ') + t, link: e.url, guid: id + '|' + e.url, date: e.date, source: srcE(e.source, e.url),
      html: '<p>' + (e.official ? 'Official release' : 'Media report') + ': ' + esc(srcE(e.source, e.url)) + '</p><p>This law has had recent significant developments (passage, entry into force, amendment, delay or ruling). The official text prevails.</p>' }); }));
    return chan('Law Status Alerts', 'News from the last ' + (j.windowDays || 14) + ' days that may change the status of an AI law: passage, entry into force, amendment, delay or litigation', '/laws' + q, items.sort(by(i => i.date)), j.updated);
  }
  const m = k.match(/^law\/([a-z0-9_]+)$/);
  if (m) {
    const id = m[1], j = rd('law-news.json'); if (!lawName(id)) return null;
    return chan(lawName(id) + ': related news', 'News about ' + lawName(id) + ' from the last ' + ((j && j.windowDays) || 90) + ' days', '/law/' + id + q, ((j && j.laws && j.laws[id]) || []).map(e => ({ title: titleE(e), link: e.url, guid: e.url, guidLink: true, date: e.date, source: srcE(e.source, e.url),
      html: '<p>' + (e.official ? 'Official release' : 'Media report') + ': ' + esc(srcE(e.source, e.url)) + '</p>' })), j && j.updated);
  }
  if (k === 'weekly') {
    const idx = rd('digest/index.json'), T = ['Weekly Brief', 'Every Monday: the past week’s key AI security and governance news, law updates and leaderboard changes', '/weekly' + q];
    if (!idx || !Array.isArray(idx.weeks)) return chan(T[0], T[1], T[2], [], Date.now());
    const WAI = require('./weekly-ai'), { rangeEn } = require('./seo'), srcN = r => srcE(r.source, r.url);
    return chan(T[0], T[1], T[2], idx.weeks.slice(0, 20).map(w => {
      const d = rd('digest/' + w.id + '.json') || {}, A = i => '<a href="' + esc(i.url) + '">' + esc(titleE(i)) + '</a> (' + esc(srcE(i.source, i.url)) + ')', has = a => (a || []).filter(titleE), li = a => '<ul>' + a.map(i => '<li>' + A(i) + '</li>').join('') + '</ul>';
      const pt = i => { const ab = WAI.aiOf(d, i); return ab ? '<br>' + esc(WAI.textOf(ab, 'en', srcN)) + ' (AI-generated)' : i.en && i.en.point ? '<br>' + esc(i.en.point) : ''; }, lead = has(d.lead), S = has(d.safety), N = has(d.news), st = w.stats || {};
      return { title: 'AI Security Weekly Brief: ' + rangeEn(w.from, w.to), link: base + '/weekly/' + w.id + q, guid: 'weekly-en-' + w.id, date: w.generated,
        html: (lead.length ? '<h3>Top stories</h3><ol>' + lead.map(i => '<li>' + A(i) + pt(i) + '</li>').join('') + '</ol>' : '') + '<p>' + (st.safety || 0) + ' AI security stories, ' + (st.news || 0) + ' governance stories and ' + (st.lawNews || 0) + ' law-related reports this week.</p>' +
          ((d.laws || []).length ? '<h3>Laws in the news</h3><ul>' + d.laws.map(x => '<li><a href="' + esc(base + '/law/' + x.id + q) + '">' + esc(lawName(x.id) || x.id) + '</a>: ' + x.count + (x.count === 1 ? ' report' : ' reports') + '</li>').join('') + '</ul>' : '') +
          (S.length ? '<h3>AI security news</h3>' + li(S) : '') + (N.length ? '<h3>AI governance news</h3>' + li(N) : '') + '<p><a href="' + esc(base + '/weekly/' + w.id + q) + '">Read this issue on AISecSight</a></p>' };
    }), idx.updated);
  }
  return null;
}
function build(p, base, lawNames, lawNamesEn) {
  lawNames = lawNames || {};
  if (/^\/rss\/en\//.test(p)) return buildEn(p, base, lawNamesEn || {});
  const lawName = id => lawNames[id] || '';
  const page = base + PAGE;
  let m;
  if (p === '/rss/news.xml' || p === '/rss/safety.xml') {
    const news = p === '/rss/news.xml';
    const j = rd(news ? 'ai-news-data.json' : 'model-safety-data.json');
    if (!j || !Array.isArray(j.items)) return null;
    const items = j.items.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).map(it => dynItem(it, lawName));
    return channel(base, p, 'AISecSight · ' + (news ? 'AI 治理动态' : 'AI 安全动态'),
      news ? 'AI 政策、监管、立法、标准与治理动态（同一事件多家报道已合并）' : 'AI 模型与智能体安全动态（同一事件多家报道已合并）',
      '/' + (news ? 'news' : 'safety'), items, j.updated);
  }
  if (p === '/rss/wp.xml') {
    const j = rd('white-paper-data.json');
    if (!j || !Array.isArray(j.items)) return null;
    const items = j.items.slice().sort((a, b) => String(b.added || b.date).localeCompare(String(a.added || a.date)))
      .map(it => Object.assign(dynItem(it, lawName), { date: it.added || it.date }));
    return channel(base, p, 'AISecSight · AI 安全白皮书', '国内外机构的 AI 安全白皮书、研究报告与技术规范（按收录时间排序）', '/wp', items, j.updated);
  }
  if (p === '/rss/law-review.xml') {
    const j = rd('law-review.json');
    if (!j || !j.laws) return null;
    const items = [];
    Object.entries(j.laws).forEach(([id, arr]) => arr.filter(e => !e.lowSite).forEach(e => items.push({
      title: (id === '_unlisted' ? '【可能尚未收录的法规】' : '【' + (lawName(id) || id) + '】') + (e.titleZh || e.title),
      link: e.url, guid: id + '|' + e.url, date: e.date, source: e.source,
      html: '<p>' + (e.official ? '官方发布' : '媒体报道') + '：' + esc(e.source) + (e.titleZh ? '｜原题：' + esc(e.title) : '') + '</p><p>这部法规近期有重要进展（通过、生效、修订、推迟、判决等），以官方原文为准。</p>',
    })));
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return channel(base, p, 'AISecSight · 法规复核提醒', '近 ' + (j.windowDays || 14) + ' 天内可能改变法规状态的动态（通过、生效、修订、推迟、诉讼等）', PAGE, items, j.updated);
  }
  if ((m = p.match(/^\/rss\/law\/([a-z0-9_]+)\.xml$/))) {
    const id = m[1], j = rd('law-news.json');
    if (!lawName(id)) return null;
    const arr = (j && j.laws && j.laws[id]) || [];
    const items = arr.map(e => ({ title: e.titleZh || e.title, link: e.url, guid: e.url, guidLink: true, date: e.date, source: e.source,
      html: '<p>' + (e.official ? '官方发布' : '媒体报道') + '：' + esc(e.source) + (e.titleZh ? '｜原题：' + esc(e.title) : '') + '</p>' }));
    return channel(base, p, 'AISecSight · ' + lawName(id) + ' 相关动态', lawName(id) + ' 近 ' + ((j && j.windowDays) || 90) + ' 天的相关报道', PAGE, items, j && j.updated);
  }
  if (p === '/rss/weekly.xml') {
    const idx = rd('digest/index.json');
    if (!idx || !Array.isArray(idx.weeks)) return channel(base, p, 'AISecSight · 每周要点', '每周一生成上一周的重要动态、法规动态、待复核与榜单变化', '/weekly', [], Date.now());
    const LEAD_RANK = k => k === 'incident' ? 0 : k === 'safety' ? 1 : 2;   // 本周几件事：事件或漏洞 → 安全动态 → 治理（2026-11-13）
    const { leadTitle } = require('./digest');
    /* 几件事的一句话：规则 5 起的期有 AI 摘要的用摘要（标「AI 生成」），没有的用看点，看点是套话或半句的不写（WL1222，同页面） */
    const WAI = require('./weekly-ai');
    const leadPt = (d, i) => { const ab = WAI.aiOf(d, i); if (ab) return '：' + esc(WAI.textOf(ab, 'zh')) + '（AI 生成）'; return i.point && ((d.leadRule || 0) < 5 || WAI.pointOk(i.point, i.titleZh || i.title)) ? '：' + esc(i.point) : ''; };   // 标题按这一期的条数（第 1–6 期三件事，第 7 期起五件事，2026-11-15）
    const items = idx.weeks.slice(0, 20).map(w => {
      const d = rd('digest/' + w.id + '.json') || {};
      const li = arr => '<ul>' + arr.map(i => '<li><a href="' + esc(i.url) + '">' + esc(i.titleZh || i.title) + '</a>（' + esc(i.source) + '）' + (i.point ? '<br>' + esc(i.point) : '') + '</li>').join('') + '</ul>';
      const html = ((d.lead || []).length ? '<h3>' + leadTitle(d.lead.length) + '</h3><ol>' + d.lead.slice().sort((a, b) => LEAD_RANK(a.kind) - LEAD_RANK(b.kind)).map(i => '<li>' + (i.kind === 'incident' ? '【' + esc(i.label || '事件') + '】' : i.label === '研究' ? '【研究】' : '') + '<a href="' + esc((i.link && i.link.url) || i.url) + '">' + esc(i.titleZh || i.title) + '</a>' + leadPt(d, i) + '（' + esc(i.source) + '）</li>').join('') + '</ol>' : '') +
        '<p>' + esc(w.from) + ' ～ ' + esc(w.to) + '：AI 安全动态 ' + w.stats.safety + ' 条、治理动态 ' + w.stats.news + ' 条、法规相关报道 ' + w.stats.lawNews + ' 条。</p>' +
        /* 与页面同序：法规动态 → 待复核 → AI 安全动态 → AI 治理动态 */
        ((d.laws || []).length ? '<h3>法规动态</h3><ul>' + d.laws.map(x => '<li>' + esc(lawName(x.id) || x.id) + '：' + x.count + ' 条报道</li>').join('') + '</ul>' : '') +
        ((d.review || []).length ? '<h3>待复核</h3><ul>' + d.review.map(x => '<li>' + esc(lawName(x.id) || x.id) + '</li>').join('') + '</ul>' : '') +
        ((d.safety || []).length ? '<h3>AI 安全动态</h3>' + li(d.safety) : '') +
        ((d.news || []).length ? '<h3>AI 治理动态</h3>' + li(d.news) : '') +
        (d.updates ? '<h3>本站本周更新</h3><ul>' +
          (d.updates.laws.length ? '<li>新收录 ' + d.updates.laws.length + ' 部法规与标准：' + d.updates.laws.map(x => '<a href="' + esc(base + '/law/' + x.id) + '">' + esc(x.name) + '</a>').join('、') + '</li>' : '') +
          (d.updates.incidents.length ? '<li><a href="' + esc(base + '/incidents') + '">新增 ' + d.updates.incidents.length + ' 起 AI 安全大事记</a></li>' : '') +
          (d.updates.wishes.length ? '<li><a href="' + esc(base + '/wish') + '">许愿池实现了 ' + d.updates.wishes.length + ' 个愿望</a></li>' : '') + '</ul>' : '') +
        '<p><a href="' + esc(base + '/weekly/' + w.id) + '">在网站查看本期</a></p>';
      return { title: '每周要点 ' + w.from + ' ～ ' + w.to, link: base + '/weekly/' + w.id, guid: 'weekly-' + w.id, date: w.generated, html };
    });
    return channel(base, p, 'AISecSight · 每周要点', '每周一生成上一周的重要动态、法规动态、待复核与榜单变化', '/weekly', items, idx.updated);
  }
  return null;
}

module.exports = { build, esc };
