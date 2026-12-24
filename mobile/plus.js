/* 攻击手法地图（/attacks）与「和我有关」（/mine）的交互，电脑版、手机版同一份（2026-12-24）。页面骨架由服务器给（_dev/collector/atlas.js、mine.js）。
   「和我有关」选了什么只写进 localStorage['aissMine']，不发给服务器。 */
(function () {
  'use strict';
  if (window.PLUS) return;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAY = 864e5, KEY = 'aissMine';

  /* ---------- 攻击手法地图 ---------- */
  function pick(id, scroll) {
    const box = document.querySelector('.pl-at'), sec = box && /^T\d{4}$/.test(id) && box.querySelector('#' + id); if (!sec) return false;
    box.querySelectorAll('.pl-t').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === id ? 'true' : 'false'));
    box.querySelectorAll('.pl-d').forEach(d => { d.hidden = d !== sec; });
    if (scroll) { const r = sec.getBoundingClientRect(); if (r.top > innerHeight - 160 || r.top < 60) sec.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); }
    return true;
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('.pl-t'); if (!b) return;
    pick(b.dataset.t, 1);
    try { history.replaceState(history.state, '', location.pathname + location.search + '#' + b.dataset.t); } catch (x) { /* 地址栏没换也不影响 */ }
  });
  addEventListener('hashchange', () => { if (location.pathname === '/attacks') pick(location.hash.slice(1), 1); });   // 同一页里换了 #T0051
  function attacks() { pick(location.hash.slice(1), 0); }

  /* ---------- 和我有关 ---------- */
  let F = null, S = null, prev = 0, box = null, E = false, more = false;
  const L = (z, e) => E ? e : z;
  const load = () => { let o = null; try { o = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* 读不出：当没选过 */ } o = o && typeof o === 'object' ? o : {}; return { t: Array.isArray(o.t) ? o.t : [], r: Array.isArray(o.r) ? o.r : [], seen: +o.seen || 0, prev: +o.prev || 0 }; };
  const save = () => { try { if (S.t.length || S.r.length) localStorage.setItem(KEY, JSON.stringify(S)); else localStorage.removeItem(KEY); } catch (e) { /* 无痕模式：这次能用，下次要重选 */ } };
  const md = d => { const x = String(d).slice(0, 10).split('-'); return x.length < 3 ? x.join('-') : E ? x.join('-') : +x[1] + ' 月 ' + +x[2] + ' 日'; };
  const bj = t => new Date(Date.parse(t) + 8 * 36e5).toISOString().slice(0, 10);
  const full = d => d.length === 7 ? d + '-15' : d.length === 4 ? d + '-07-01' : d;
  const isNew = a => prev > 0 && Date.parse(a) > prev;
  const toolName = id => { const b = box.querySelector('.pl-c[data-k="t"][data-v="' + id + '"]'); return b ? b.textContent : id; };

  function strip(news, cal) {
    /* 一条时间轴：左边近 90 天出过的事，右边接下来的法规日期；同一处的点往上叠 */
    const now = Date.parse(new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10)), A = -F.days, B = cal.length ? F.calDays : 0, span = B - A, used = {};
    const x = n => Math.max(1, Math.min(99, (n - A) / span * 100)), dot = (n, cls, id, tip) => { const p = Math.round(x(n) / 2) * 2, k = used[p] = (used[p] || 0) + 1; return k > 5 ? '' : '<a class="pl-pt ' + cls + '" href="#' + id + '" style="left:' + p + '%;bottom:' + (6 + (k - 1) * 13) + 'px" title="' + esc(tip) + '" aria-label="' + esc(tip) + '"></a>'; };
    return '<div class="pl-axis" role="img" aria-label="' + L('时间轴', 'Timeline') + '"><div class="pl-pts">' + news.map((n, i) => dot(Math.round((Date.parse(bj(n.d)) - now) / DAY), n.h || n.r ? 'hi' : 'lo', 'pn' + i, md(bj(n.d)) + ' · ' + (E ? n.e : n.t))).join('') +
      cal.map((c, i) => dot(c.n, 'law', 'pc' + i, md(c.d) + ' · ' + (E ? (c.laws[0].e || '') : c.t))).join('') + '<i class="pl-now" style="left:' + x(0) + '%"></i></div>' +
      '<div class="pl-ax"><span>' + L(F.days + ' 天前', F.days + ' days ago') + '</span><b style="left:' + Math.min(x(0), 94) + '%">' + L('今天', 'Today') + '</b>' + (B ? '<span>' + L(F.calDays + ' 天后', 'in ' + F.calDays + ' days') + '</span>' : '') + '</div>' +
      '<div class="pl-key"><span><i class="hi"></i>' + L('漏洞或真实事件', 'Vulnerability or incident') + '</span><span><i class="lo"></i>' + L('其他安全消息', 'Other security news') + '</span>' + (B ? '<span><i class="law"></i>' + L('法规日期', 'Law date') + '</span>' : '') + '</div></div>';
  }
  /* 英文版没有合规日历页：列出法规英文名（最多 3 部），注明是生效还是截止 */
  const CAT = { effect: 'takes effect', apply: 'starts to apply', deadline: 'deadline', report: 'reporting or audit date' };
  const calEn = c => { const l = c.laws.filter(x => x.e), k = new Set(c.laws.map(x => x.c)), w = k.size === 1 && c.k === c.laws.length ? CAT[[...k][0]] : ''; return l.map(x => '<a href="/law/' + esc(x.id) + '?lang=en">' + esc(x.e) + '</a>').join('; ') + (c.k > l.length ? (l.length ? ' and ' : '') + (c.k - l.length) + (l.length ? ' more' : c.k > 1 ? ' laws' : ' law') : '') + (w ? ': ' + w : ''); };
  function draw() {
    box.querySelectorAll('.pl-c').forEach(b => b.setAttribute('aria-pressed', S[b.dataset.k].includes(b.dataset.v) ? 'true' : 'false'));
    const any = S.t.length || S.r.length, out = box.querySelector('#plOut'), cl = box.querySelector('#plClear'); cl.hidden = !any;
    if (!any) { out.innerHTML = '<p class="pl-wait">' + L('点上面的名字，马上看到和你有关的漏洞、事件和法规日期。', 'Pick from the names above to see the vulnerabilities, incidents and law dates that concern you.') + '</p>'; return; }
    if (!F) { out.innerHTML = '<p class="pl-wait">' + L('正在取数据…', 'Loading…') + '</p>'; return; }
    const hit = x => x.g.some(g => S.t.includes(g)), q = E ? '?lang=en' : '';
    const news = F.news.filter(hit), inc = F.inc.filter(hit), cal = F.cal.filter(c => S.r.includes(c.r));
    news.sort((a, b) => isNew(b.a) - isNew(a.a));
    const nn = news.filter(n => isNew(n.a)).length + inc.filter(n => isNew(n.a + 'T00:00:00+08:00')).length, tag = g => g.filter(v => S.t.includes(v)).map(v => '<em>' + esc(toolName(v)) + '</em>').join('');
    const nw = a => isNew(a) ? '<i class="pl-new">' + L('新', 'New') + '</i>' : '';
    let h = '<div class="pl-kpi"><div><b>' + news.length + '</b><span>' + L('条安全消息，近 ' + F.days + ' 天', 'security items, last ' + F.days + ' days') + '</span></div><div><b>' + inc.length + '</b><span>' + L('起大事记，2023 年以来', 'major incidents since 2023') + '</span></div><div><b>' + cal.length + '</b><span>' + (S.r.length ? L('个法规日期，未来 ' + F.calDays + ' 天', 'law dates, next ' + F.calDays + ' days') : L('个法规日期，先选地区', 'law dates, pick a region')) + '</span></div></div>';
    if (nn) h += '<p class="pl-since">' + L('上次来之后新增 <b>' + nn + '</b> 条，标「新」', '<b>' + nn + '</b> new since your last visit') + '</p>';
    if (news.length || cal.length) h += strip(news, cal);
    const row = (n, i) => '<li id="pn' + i + '"><a href="/safety?item=' + encodeURIComponent(n.u) + (E ? '&lang=en' : '') + '"><span class="pl-m"><time>' + md(bj(n.d)) + '</time>' + tag(n.g) + (n.h ? '<strong>' + L('高风险', 'High risk') + '</strong>' : '') + nw(n.a) + '</span><b>' + esc(E ? n.e : n.t) + '</b></a>' +
      (n.f && (n.f.z || n.f.e) ? '<p class="pl-fix"><b>' + L('怎么办', 'What to do') + '</b>' + esc(E ? n.f.e : n.f.z) + (n.f.l ? ' <a href="' + esc(n.f.l) + '" target="_blank" rel="noopener">' + L('官方公告', 'Advisory') + ' ↗</a>' : '') + '</p>' : '') + '</li>';
    h += '<div class="pl-cols"><section><h3>' + L('安全消息', 'Security news') + '</h3>';
    h += news.length ? '<ul class="pl-list">' + news.slice(0, 8).map(row).join('') + '</ul>' + (news.length > 8 ? '<details id="plMore"' + (more ? ' open' : '') + '><summary>' + L('再看 ' + (news.length - 8) + ' 条', (news.length - 8) + ' more') + '</summary><ul class="pl-list">' + news.slice(8).map((n, i) => row(n, i + 8)).join('') + '</ul></details>' : '')
      : '<p class="pl-none1">' + (S.t.length ? L('近 ' + F.days + ' 天没有收录到这些工具的安全问题。', 'No security issues recorded for these tools in the last ' + F.days + ' days.') : L('选上你用的工具，这里列出相关消息。', 'Pick the tools you use to see related news.')) + '</p>';
    h += '</section><div class="pl-side">';
    h += '<section><h3>' + L('法规日期', 'Law dates') + '</h3>' + (cal.length ? '<ul class="pl-cal">' + cal.slice(0, 6).map((c, i) => '<li id="pc' + i + '"><span><b>' + c.n + '</b>' + L('天', 'd') + '</span><div><time>' + md(c.d) + '</time><p>' + (E ? calEn(c) : c.k === 1 ? '<a href="/law/' + esc(c.laws[0].id) + '">' + esc(c.t) + '</a>' : '<a href="/calendar">' + esc(c.t) + '</a>') + '</p></div></li>').join('') + '</ul>' + (E ? '' : '<a class="pl-go" href="/calendar">看完整日历 ›</a>')
      : '<p class="pl-none1">' + (S.r.length ? L('未来 ' + F.calDays + ' 天没有要到的日期。', 'No dates in the next ' + F.calDays + ' days.') : L('选上地区，这里列出接下来的生效和截止日期。', 'Pick a region to see upcoming effective dates and deadlines.')) + '</p>') + '</section>';
    if (inc.length) h += '<section><h3>' + L('大事记', 'Incidents') + '</h3><ul class="pl-inc">' + inc.slice(0, 4).map(v => '<li><a href="/incidents/' + esc(v.id) + q + '"><time>' + esc(v.d) + '</time>' + nw(v.a + 'T00:00:00+08:00') + '<b>' + esc(E ? v.e : v.t) + '</b></a></li>').join('') + '</ul></section>';
    out.innerHTML = h + '</div></div><p class="pl-foot">' + L('按标题里的产品名自动匹配，可能有遗漏；没列出来不等于没有风险。法规日期不构成法律意见。', 'Matched automatically by product names in headlines, so some items may be missing. An empty list does not mean no risk. Law dates are not legal advice.') + '</p>';
    const d = out.querySelector('#plMore'); if (d) d.addEventListener('toggle', () => { more = d.open; });
  }
  function mine() {
    const b = document.getElementById('plMine'); if (!b || b.dataset.on) return; b.dataset.on = '1'; box = b; E = b.dataset.lang === 'en'; S = load();
    if (S.seen && Date.now() - S.seen > 6 * 36e5) S.prev = S.seen;   // 6 小时内再打开算同一次，「新」不消失
    prev = S.prev; S.seen = Date.now(); save();
    b.addEventListener('click', e => {
      const c = e.target.closest('.pl-c'), pt = e.target.closest('.pl-pt');
      if (c) { const a = S[c.dataset.k], i = a.indexOf(c.dataset.v); if (i < 0) a.push(c.dataset.v); else a.splice(i, 1); more = false; save(); draw(); }
      else if (e.target.closest('#plClear')) { S.t = []; S.r = []; more = false; save(); draw(); }
      else if (pt) {
        e.preventDefault(); const li = document.getElementById(pt.getAttribute('href').slice(1)); if (!li) return; const d = li.closest('details'); if (d) d.open = true;
        li.scrollIntoView({ block: 'center' }); li.classList.remove('pl-flash'); void li.offsetWidth; li.classList.add('pl-flash');
      }
    });
    draw();
    if (F) return;
    fetch('/mine.json').then(r => { if (!r.ok) throw 0; return r.json(); }).then(j => { F = j; draw(); }).catch(() => { if (S.t.length || S.r.length) box.querySelector('#plOut').innerHTML = '<p class="pl-wait">' + L('暂时取不到数据，刷新再试。', 'Could not load the data. Refresh to try again.') + '</p>'; });
  }
  window.PLUS = { attacks, mine };
  const init = () => { attacks(); mine(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
