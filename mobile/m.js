/* AISecSight 手机版页面的交互。页面内容由服务器写好，这里只做：
   法规库的搜索与按地区筛选、返回、复制链接、今日看点定时刷新，以及与电脑版同一口径的站内浏览统计和打开速度上报（见 _dev/collector/ev.js） */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const B = document.body, PAGE = B.dataset.page || '';
  /* 换语言（EN0101）：点的时候记住，再去不带 lang=zh 的网址；网址里写着 lang=zh 打开的，地址栏去掉它 */
  { const a = $('header a.lang'), cut = u => u.replace(/([?&])lang=zh(&|$)/, (m, p, n) => n ? p : ''); if (a) { const to = a.getAttribute('hreflang') === 'en' ? 'en' : 'zh'; a.setAttribute('href', cut(a.getAttribute('href')));
    a.addEventListener('click', () => { document.cookie = 'aiss_lang=' + to + ';path=/;max-age=31536000;samesite=lax' + (location.protocol === 'https:' ? ';secure' : ''); }); }
    if (/[?&]lang=zh(&|$)/.test(location.search)) try { history.replaceState(history.state, '', cut(location.pathname + location.search) + location.hash); } catch (e) { /* 忽略 */ } }
/* MO-CORE-START 界面动效公共部分（2026-12-24 MO1224）：电脑版页面与手机版 m.js 各放一份，两份一字不差（测试会比对），改一处要同步另一处。
   原则：打开 280ms、收起 220ms；很长的内容只动屏幕里看得见的那一段；系统设了「减少动态效果」时全部直接切换；动画只是视觉，点下去状态立刻就变 */
const MO = (() => {
  const OUT = 'cubic-bezier(.22,1,.36,1)', IN = 'cubic-bezier(.4,0,1,1)', live = new WeakMap();
  const still = () => !Element.prototype.animate || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hOf = el => el.getBoundingClientRect().height;
  /* 高度从 from 到 to；done 在走完后执行（中途又被点到时不执行，由后一次接手） */
  function slide(el, from, to, done) {
    const old = live.get(el); if (old) old.stop();
    const see = Math.max(80, innerHeight - el.getBoundingClientRect().top + 24), a = Math.min(from, Math.max(see, Math.min(from, to))), b = Math.min(to, Math.max(see, Math.min(from, to)));
    if (still() || Math.abs(a - b) < 2) { if (done) done(); return; }
    const s = el.style, keep = [s.overflow, s.boxSizing]; s.overflow = 'clip'; s.boxSizing = 'border-box';
    const an = el.animate([{ height: a + 'px' }, { height: b + 'px' }], { duration: b > a ? 280 : 220, easing: b > a ? OUT : 'cubic-bezier(.4,0,.2,1)', fill: 'both' });
    const end = () => { live.delete(el); s.overflow = keep[0]; s.boxSizing = keep[1]; };
    live.set(el, { stop() { an.onfinish = null; an.cancel(); end(); } });
    an.onfinish = () => { if (done) done(); an.cancel(); end(); };
  }
  const fade = (el, ms, from) => { if (el && !still()) el.animate([{ opacity: from || 0 }, { opacity: 1 }], { duration: ms || 160, easing: 'ease-out' }); };
  /* 新出现的一批：前 6 个依次淡入，其余直接在 */
  const fresh = els => { if (!still()) [...els].filter(x => x.nodeType === 1 && x.getClientRects().length).slice(0, 6).forEach((x, i) => x.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 280, delay: i * 30, easing: OUT, fill: 'backwards' })); };
  /* 「显示更多」点到底：先说一声再收走，不突然消失 */
  function gone(b, txt) {
    if (!b || !b.isConnected) return; b.disabled = true; b.textContent = txt;
    setTimeout(() => { if (still()) { b.remove(); return; } b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: IN, fill: 'forwards' }).onfinish = () => b.remove(); }, 1100);
  }
  /* 文字里的数字滚到新值（个数对得上才滚，否则直接换） */
  const rolls = new WeakMap();
  function roll(el, txt) {
    const now = (el.textContent.match(/\d+/g) || []).map(Number), to = (txt.match(/\d+/g) || []).map(Number), id = {}; rolls.set(el, id);
    if (still() || now.length !== to.length || !to.length || el.textContent === txt || Math.max(...now, ...to) > 99999) { el.textContent = txt; return; }
    const t0 = performance.now(), f = t => { if (rolls.get(el) !== id) return; const q = Math.min(1, Math.max(0, (t - t0) / 360)), e = 1 - Math.pow(1 - q, 3); let i = 0; el.textContent = q < 1 ? txt.replace(/\d+/g, () => { const k = i++; return Math.round(now[k] + (to[k] - now[k]) * e); }) : txt; if (q < 1) requestAnimationFrame(f); };
    f(t0); setTimeout(() => { if (rolls.get(el) === id) { rolls.delete(el); el.textContent = txt; } }, 480);   // 页面在后台时画面帧会停，到点直接写成最终值
  }
  /* 折叠块（details）：全站统一展开、收起 */
  document.addEventListener('click', e => {
    const s = e.target.closest && e.target.closest('summary'), d = s && s.parentElement;
    if (!d || d.tagName !== 'DETAILS' || e.defaultPrevented || still() || e.target.closest('a,button,input,select')) return;
    e.preventDefault();
    const from = hOf(d), open = d.open && !d.hasAttribute('data-mo-shut');
    if (open) {
      const c = getComputedStyle(d), to = s.getBoundingClientRect().bottom - d.getBoundingClientRect().top + parseFloat(getComputedStyle(s).marginBottom || 0) + parseFloat(c.paddingBottom) + parseFloat(c.borderBottomWidth);
      d.setAttribute('data-mo-shut', ''); slide(d, from, to, () => { d.removeAttribute('data-mo-shut'); d.open = false; });
    } else {
      d.removeAttribute('data-mo-shut'); const old = live.get(d); if (old) old.stop(); d.open = true;
      slide(d, from, hOf(d)); [...d.children].forEach(x => { if (x !== s) fade(x, 220); });
    }
  });
  /* 其他展开、收起：[点哪里, 哪一块变高]。点之前量一次，处理完、画出来之前再量一次，差出来的高度走一遍；原来的点击处理不用改 */
  const GROW = [];
  document.addEventListener('click', e => {
    if (!e.target.closest || still()) return;
    for (const [sel, box, after] of GROW) {
      const t = e.target.closest(sel); if (!t) continue; const el = box(t); if (!el) continue;
      const from = hOf(el), txt = el.textContent.length;
      requestAnimationFrame(() => { if (!el.isConnected) return; const old = live.get(el); if (old) old.stop(); const to = hOf(el); if (from && to && Math.abs(to - from) > 1) slide(el, from, to); if (after) after(t, el, from, to, txt); });
      return;
    }
  }, true);
  /* 法规图解换日期：往后翻从右边进来，往前翻从左边进来；说明区高度变了就走一遍 */
  const glCap = ['.gl-dot,.gl-nav', t => { const g = t.closest('.gl'), c = g && g.querySelector('.gl-cap'); if (c) c.moI = [...g.querySelectorAll('.gl-dot')].findIndex(x => x.classList.contains('on')); return c; }, (t, el) => {
    const i = [...el.closest('.gl').querySelectorAll('.gl-dot')].findIndex(x => x.classList.contains('on')), d = Math.sign(i - el.moI); if (!d) return;
    [...el.children].filter(x => !x.classList.contains('gl-nav')).forEach(x => x.animate([{ opacity: 0, transform: 'translateX(' + d * 14 + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: OUT })); }];
  return { still, slide, fade, fresh, gone, roll, hOf, glCap, grow: (...r) => GROW.push(...r), OUT, IN };
})();
/* MO-CORE-END */
  /* 手机版的接线（MO1224）：新闻、白皮书、榜单、相关基础法展开收起时高度走一遍，下面的内容不再一下被推走 */
  MO.grow(
    ['.ev-h', t => t.closest('article'), (t, el, a, b) => { if (b > a) MO.fade(t.nextElementSibling, 220); }],
    ['.bc-h', t => t.closest('article'), (t, el, a, b) => { if (b > a) MO.fade(t.nextElementSibling, 220); }],
    MO.glCap
  );
  const HOME = {}, URL0 = location.pathname + location.search;   // UP1230：首页换数据的函数；打开时的网址（之后点筛选会改地址栏）
  let toastT = 0;
  function toast(m, ms) { let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); B.appendChild(t); } t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms || 2200); }
  const sameSite = u => { try { return !!u && new URL(u).origin === location.origin; } catch (e) { return false; } };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- 站内浏览统计（同电脑版 ev()：同一次打开同一项只记一次；不用 cookie、不记网址参数） ---------- */
  const EV_SENT = new Set();
  /* ?staff=0 取消。
     读完马上从地址栏去掉参数，免得「复制链接」把它带出去、让别人也被标记 */
  const EV_STAFF = (() => {
    try {
      const q = new URLSearchParams(location.search).get('staff');
      if (q === '1' || q === '0') {
        if (q === '1') localStorage.setItem('aissStaff', '1'); else localStorage.removeItem('aissStaff');
        try { const u = new URL(location.href); u.searchParams.delete('staff'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch (e) { /* 改不了地址栏：不影响标记 */ }
        setTimeout(() => toast(q === '1' ? '已标记为内部设备：访问日报照常计入，另外单列' : '已取消内部设备标记'), 300);
      }
      return localStorage.getItem('aissStaff') === '1' ? '&st=1' : '';
    } catch (e) { return ''; }
  })();
  /* 从主屏幕图标打开的没有地址栏，存储也和 Safari 分开，用不了 ?staff=1：「更多」页 3 秒内连点 5 下标题，等于在这里打开一次带标记的网址 */
  if (location.pathname === '/more') { const h = $('.top .ttl'); let n = [];
    if (h) { h.style.touchAction = 'manipulation'; h.addEventListener('click', () => { const t = Date.now(); n = n.filter(x => t - x < 3000).concat(t); if (n.length >= 5) { n = []; const u = new URL(location.href); u.searchParams.set('staff', '1'); location.replace(u.pathname + u.search); } }); } }
  /* 读者计数（2026-12-04，同电脑版 evVisit）：每条事件再带 u=当天随机号、r=之前 14 天来过；本机只存当天日期与当天随机号，第二天换新号，不能跨天认人；浏览器不让存时不带 */
  function evVisit() {
    try {
      const K = 'aissVisit', d = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
      let o = null; try { o = JSON.parse(localStorage.getItem(K) || 'null'); } catch (e) { /* 读不出：当没来过 */ }
      if (!o || o.d !== d || !/^[a-z0-9]{8}$/.test(o.u || '')) {
        const prev = o && /^\d{4}-\d{2}-\d{2}$/.test(o.d || '') && o.d < d ? o.d : '';
        const a = new Uint32Array(2); crypto.getRandomValues(a);
        o = { d, u: (a[0].toString(36) + a[1].toString(36) + '00000000').slice(0, 8), r: prev && (Date.parse(d) - Date.parse(prev)) <= 14 * 864e5 ? 1 : 0 };
        localStorage.setItem(K, JSON.stringify(o));
      }
      return '&u=' + o.u + '&r=' + o.r + EV_STAFF;   // 内部标记设备另带 st=1（2026-12-07）
    } catch (e) { return ''; }
  }
  function ev(t, k, s, iid) {
    if (!k) return; const id = t + '|' + k + '|' + (s || '') + '|' + (iid || ''); if (t !== 'perf' && EV_SENT.has(id)) return; EV_SENT.add(id);
    try { fetch('/api/ev?t=' + t + '&k=' + encodeURIComponent(k) + (s ? '&s=' + encodeURIComponent(String(s).slice(0, 40)) : '') + (iid && /^[A-Za-z0-9_.-]{1,24}$/.test(iid) ? '&i=' + iid : '') + evVisit(), { cache: 'no-store', keepalive: true, credentials: 'omit' }).catch(() => {}); } catch (e) { /* 老浏览器：不记 */ }
  }
  /* 手机版每一页都是整页打开：进站与站内跳转都已算「页面打开」（访问日志）；栏目浏览照电脑版另记一次。首页记 list（电脑版首页的页签名），法规库 laws，十大 top10 */
  /* 问答的答案页、观点详情与作者主页在电脑版是同一个页签（qa、experts），照电脑版记；日历在电脑版记 calendar */
  const TABK = { today: 'list', laws: B.dataset.t10 ? 'top10' : 'laws', more: 'more', safety: 'safety', incidents: 'incidents', wp: 'wp', board: location.pathname.split('/')[1],
    qa: 'qa', qaa: 'qa', calendar: 'calendar', weekly: 'weekly', experts: 'experts', xp: 'experts', about: 'about', wish: 'wish', connect: 'connect', guide: 'guide', attacks: 'attacks', mine: 'mine', oversea: 'oversea', penalty: 'penalty' };
  if (TABK[PAGE]) ev('tab', TABK[PAGE]);
  if (PAGE === 'law' && sameSite(document.referrer)) ev('law', B.dataset.id);   // 站内点进来的法规详情（直接打开的只算页面打开，同电脑版）
  if (PAGE === 'law' && window.GL) GL.bind(document);   // 法规详情「一图看懂」：点圆点、‹ › 换日期（/m/glance.js，在本文件之前载入）

  /* ---------- 底部导航跟着 iOS 浏览器底栏收起、出现 ----------
     iOS 上页面往下滑后，浏览器把底栏收成一小条；这时点屏幕最下面一带，第一下被浏览器拿去弹回底栏，到不了导航。
     浏览器底栏收起时 innerHeight 变大，documentElement.clientHeight 仍是底栏展开时的高度（iOS 27 实测差 40px，iPhone 上的 Chrome 差 108px；展开时两者相同）：
     差出一截就把导航藏起来（.off）；往上滑、滑到页底或点屏幕底部，浏览器底栏弹回，导航跟着出来（.back，m.css 里滑入）。
     只在 iPhone / iPad 上做：安卓与微信内置浏览器没有这个问题，导航照旧常驻 */
  const bnav = $('.bnav');
  if (bnav && (/iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))) {
    let navRaf = 0;
    const navSync = () => {
      navRaf = 0;
      const off = innerHeight - document.documentElement.clientHeight > 20;
      if (off === bnav.classList.contains('off')) return;
      bnav.classList.toggle('off', off); bnav.classList.toggle('back', !off);
    };
    const navAsk = () => { if (!navRaf) navRaf = requestAnimationFrame(navSync); };
    addEventListener('resize', navAsk); addEventListener('scroll', navAsk, { passive: true });
    if (window.visualViewport) visualViewport.addEventListener('resize', navAsk);
    navSync();
  }
  /* 条目编号（2026-12-04，同电脑版 evItemId、_dev/collector/ev.js itemId）：观点详情页取网址里的编号；大事记页取页面编号；其余取链接上写的原文网址的 lawFnv */
  function evFnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return ('0000000' + h.toString(16)).slice(-8); }
  function evItem(a, k) {
    try {
      if (k === 'experts') { const m = location.pathname.match(/^\/experts\/p\/([A-Za-z0-9_.-]{1,24})\/?$/); return m ? m[1] : ''; }
      if (k === 'incidents' && PAGE === 'incident' && B.dataset.id) return B.dataset.id;
      const h = a.getAttribute('href') || ''; return /^https?:\/\//.test(h) ? evFnv(h) : '';
    } catch (e) { return ''; }
  }
  /* 模型安全推荐榜「国产模型」开关：别的行由样式隐藏，这里把收着的第 11 名以后展开；返回本页时浏览器会记住勾选，也补一次 */
  const rkCn = c => { const m = c.closest('.rk-main').querySelector(':scope>.nm-more'); if (m) m.open = c.checked; };
  document.addEventListener('change', e => { if (e.target.matches('.rk-cn input')) rkCn(e.target); });
  addEventListener('pageshow', () => $$('.rk-cn input:checked').forEach(rkCn));
  document.addEventListener('click', e => { const a = e.target.closest('a[data-osrc]'); if (a) { const k = a.dataset.ok || 'hl'; ev('out', k, a.dataset.osrc, evItem(a, k)); return; }
    const x = PAGE === 'today' && e.target.closest('#pg a[href^="http"]'); if (x && x.host !== location.host) ev('out', 'hl', x.hostname.replace(/^www\./, ''), evItem(x, 'hl')); }, true);
  /* 站内打开条目（2026-12-08，同电脑版 scxEvOpen）：安全动态里读者点开一张卡片（含点今日头条、在列表里展开那一条）记 t=item：治理条目（data-g="gov"）记 news，其余 safety；
     编号取卡片「看原文」链接上写的原文网址的 lawFnv。同一页同一条只记一次（ev 去重，收起再展开不重复）；从 /safety?item= 直接打开的那条已算页面打开，不再记 */
  const EV_LAND = (() => { try { return new URLSearchParams(location.search).get('item') || ''; } catch (e) { return ''; } })();
  function evOpenCard(card) {
    if (!card || PAGE !== 'safety') return;
    const a = card.querySelector('.ev-x a[href]'), u = a ? a.getAttribute('href') || '' : '';
    if (!/^https?:\/\//.test(u) || u === EV_LAND) return;
    ev('item', card.dataset.g === 'gov' ? 'news' : 'safety', null, evFnv(u));
  }

  /* 英文手机版（2026-12-26 EN1226b）：文字写成 LL('中文', 'English')；/m/ 接口带 lang=en。只有英文手机版会走到的几处换了，其余页手机上只有中文 */
  const EN = document.documentElement.lang === 'en', LL = (z, e) => EN ? e : z;
  /* 英文页的时刻（EN0101）：服务器按北京时间写在 <time data-at data-f> 里，这里改成读者当地的；安全动态按当地日期重新分组。写法同 _dev/collector/endate.js 的 atText */
  if (EN) {
    const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], ymd = d => d.getFullYear() * 1e4 + d.getMonth() * 100 + d.getDate();
    const say = (v, f) => { const d = new Date(v), n = new Date(), h = d.getHours(), tm = (h % 12 || 12) + ':' + String(d.getMinutes()).padStart(2, '0') + (h < 12 ? ' AM' : ' PM'), md = MO[d.getMonth()] + ' ' + d.getDate(), day = md + (d.getFullYear() !== n.getFullYear() ? ', ' + d.getFullYear() : '');
      return f === 't' ? tm : f === 'd' ? day : f === 'r' ? (ymd(d) === ymd(n) ? tm : day) : f === 'x' ? tm + ' · ' + md + ', ' + d.getFullYear() : day + ', ' + tm; };
    const set = () => $$('time[data-at]:not([data-ok])').forEach(x => { const s = say(x.dataset.at, x.dataset.f); if (x.textContent !== s) x.textContent = s; x.setAttribute('data-ok', ''); });
    const box = $('#dynList');
    const regroup = () => {
      if (!box) return;
      /* 按读者当地的日期排：同一天里国际新闻在前、中文来源（data-lo）在后（EN0102）；顺序没变就不动 */
      const cs = [...box.children].filter(c => c.classList.contains('ev')).map(c => { const t = c.querySelector('.ev-s time[data-at]'), d = new Date(t ? t.dataset.at : 0); return { c, k: ymd(d), l: +(c.dataset.lo || 0), t: +d }; }), st = cs.slice().sort((a, b) => (b.k - a.k) || (a.l - b.l) || (b.t - a.t));
      if (st.some((x, i) => x !== cs[i])) st.forEach(x => box.appendChild(x.c));
      const now = new Date(), yd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1); let last = 0, n = 0, head = null;
      $$('#dynList > .day').forEach(x => x.remove());
      [...box.children].forEach(c => { const t = c.querySelector('.ev-s time[data-at]'); if (!t) return; const d = new Date(t.dataset.at), k = ymd(d), md = MO[d.getMonth()] + ' ' + d.getDate();
        if (k !== last) { if (head) head.hidden = !n; head = document.createElement('div'); head.className = 'day'; head.textContent = k === ymd(now) ? 'Today' : k === ymd(yd) ? 'Yesterday' : md; if (head.textContent !== md) { const s = document.createElement('span'); s.textContent = md; head.appendChild(s); } box.insertBefore(head, c); last = k; n = 0; }
        if (!c.hidden) n++; });
      if (head) head.hidden = !n;
    };
    set(); regroup(); const tz = $('#tzN'); if (tz) tz.textContent = 'Times are in your time zone';
    const mo = new MutationObserver(() => { if (!$('time[data-at]:not([data-ok])')) return; mo.disconnect(); set(); regroup(); watch(); }), watch = () => mo.observe($('#main') || document.body, { childList: true, subtree: true });
    watch();
  }

  /* ---------- 返回：从站内来的退回上一页，直接打开的回到上一级 ---------- */
  $$('[data-back]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); if (sameSite(document.referrer) && history.length > 1) history.back(); else location.href = b.getAttribute('href') || '/'; }));

  /* ---------- 复制链接：先用剪贴板接口，不行退回 execCommand，再不行显示链接让人长按复制 ---------- */
  /* msg：复制成功的提示（默认「链接已复制」）；el：页面上显示着这段文字的元素（Agent 接入的提示词、地址）——自动复制不成功时把它选中，提示长按拷贝，
     不再把长文字塞进会消失的提示条（2026-12-04） */
  function copy(text, msg, el) {
    const done = () => toast(msg || LL('链接已复制', 'Link copied')), fallback = () => {
      const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; B.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* 不支持 */ } ta.remove();
      if (ok) done(); else if (el) { const s = getSelection(), r = document.createRange(); s.removeAllRanges(); r.selectNodeContents(el); s.addRange(r); toast(LL('没能自动复制：已选中文字，长按选「拷贝」', 'Text selected: press and hold, then Copy')); } else toast(LL('请长按复制：', 'Press and hold to copy: ') + text);
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }
  /* 每周要点 PDF（PDF1229）：微信里下载会被拦，提示用浏览器打开 */
  document.addEventListener('click', e => { const a = e.target.closest('[data-pdf]'); if (a && /MicroMessenger/i.test(navigator.userAgent)) { e.preventDefault(); toast(EN ? 'WeChat blocks downloads. Tap ··· and open in your browser' : '微信里不能下载，请点右上角 ··· 用浏览器打开'); } });
  /* data-copy 有值的复制那个站内地址（安全动态的单条），没有值的复制这一页（canonical）；用事件委托，「看更早的」接上来的也能用 */
  document.addEventListener('click', e => { const b = e.target.closest('[data-copy]'); if (!b) return; const v = b.getAttribute('data-copy'), c = $('link[rel="canonical"]'); if (PAGE === 'guide') ev('guide', 'share'); copy(v ? location.origin + v : PAGE === 'guide' ? location.href.split('#')[0] : EN ? location.origin + location.pathname + '?lang=en' : (c ? c.href : location.href.split('?')[0])); });   // 法规向导（2026-12-09）：顶栏的复制也带上选项（canonical 只是 /guide），记一次 share
  /* 法规向导的选项（2026-12-09）：选中一项（不含取消）时记一次 t=guide&k=r|g|s|t&s=<代码>；链接照常跳到新网址 */
  if (PAGE === 'guide') document.addEventListener('click', e => { const a = e.target.closest('a[data-gk]'); if (a && !a.classList.contains('on')) ev('guide', a.dataset.gk, a.dataset.gv); }, true);
  /* 换选项不新增浏览记录：同电脑版 replaceState，这里用 location.replace。
     上面捕获阶段先记统计（fetch keepalive，换页不丢）；按住 Ctrl / ⌘ 等新开标签照旧；没有脚本时选项仍是普通链接。点法规名进详情仍是普通跳转，详情页「‹ 法规」能退回向导 */
  if (PAGE === 'guide') document.addEventListener('click', e => { if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; const a = e.target.closest('a[data-gk]'); if (!a) return; e.preventDefault(); location.replace(a.href); });

  /* ---------- Agent 接入（2026-12-04）：复制提示词与地址；点示例问题换进提示词（同电脑版 cnPrompt）；动态与白皮书点 type 换说明和地址（同电脑版 newsRow） ---------- */
  if (PAGE === 'connect') {
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-cp],[data-cp-from]'); if (!b) return;
      const box = b.closest('.cn-nv') || b.closest('.cn-row'), el = b.dataset.cpFrom ? $(b.dataset.cpFrom) : box && $('code', box);
      copy(b.dataset.cpFrom ? el.textContent : b.dataset.cp, LL('已复制', 'Copied'), el);
    });
    const pre = $('#cnPrompt');
    if (pre) $$('#cnQs .chip').forEach(c => c.addEventListener('click', () => { pre.textContent = pre.dataset.tpl.replace('{q}', () => c.dataset.q); $$('#cnQs .chip').forEach(x => x.setAttribute('aria-pressed', String(x === c))); }));
    $$('.cn-types .chip').forEach(c => c.addEventListener('click', () => { const box = c.closest('.cn-news'); $$('.cn-types .chip', box).forEach(x => x.setAttribute('aria-pressed', String(x === c))); $$('.cn-nv', box).forEach(v => { v.hidden = v.dataset.k !== c.dataset.k; }); }));
  }

  /* 搜索用的字：每一行自己的字 + data-k；其余（法规的简介与要点、问答的结论与要点）第一次点搜索框时取一次（url），取到后再筛一遍 */
  function hayOf(rows, idKey, url, again) {
    const K = new Map(rows.map(r => [r, (r.textContent + ' ' + (r.dataset.k || '')).toLowerCase()]));
    let asked = false;
    const more = () => { if (asked) return; asked = true;
      fetch(url, { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(j => { rows.forEach(r => { const x = j[r.dataset[idKey]]; if (x) K.set(r, K.get(r) + ' ' + x); }); again(); })
        .catch(() => { asked = false; }); };
    return { get: r => K.get(r) || '', more };
  }
  /* ---------- 分享图：服务器现画的长图（带二维码，/poster/<类别>/<编号>.png，同电脑版 posterOpen），浮层里显示，长按保存或发给朋友；
     文案同电脑版 BOARD_I18N 的 poster.* ---------- */
  /* 开合过渡在 m.css（2026-12-23 MO1223 第 5 条）；这里管焦点：打开放到关闭按钮，关掉回到打开它的那个按钮，Tab 不跑到背后 */
  let pstRet = null, pstT = 0;
  function posterClose() { const o = $('#pstOv'); if (!o || !o.classList.contains('on')) return; clearTimeout(pstT); o.classList.remove('on'); document.documentElement.classList.remove('pst-lock'); const r = pstRet; pstRet = null; if (r && r.isConnected && r.offsetParent !== null) try { r.focus({ preventScroll: true }); } catch (e) {} }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-poster]'); if (!b) { if (e.target.id === 'pstOv' || e.target.closest('.pst-x')) posterClose(); return; }
    const p = b.getAttribute('data-poster');
    if (!/^\/(law|qa|incidents)\/[A-Za-z0-9_.-]+$/.test(p) && !/^\/board\/(recboard|board|capboard|offboard|agentboard)$/.test(p)) return;
    let o = $('#pstOv');
    if (!o) {
      o = document.createElement('div'); o.id = 'pstOv'; o.className = 'pst';
      o.innerHTML = '<div class="pst-box" role="dialog" aria-modal="true" aria-label="' + LL('分享图', 'Share image') + '"><div class="pst-hd"><b>' + LL('分享图', 'Share image') + '</b><button type="button" class="pst-x" aria-label="' + LL('关闭', 'Close') + '">✕</button></div><div class="pst-img"><span class="pst-st"></span><img alt="' + LL('分享图', 'Share image') + '"></div><p class="pst-tip"></p><a class="mini pri pst-dl" href="#">' + LL('下载图片', 'Download') + '</a></div>';
      B.appendChild(o);
    }
    const src = '/poster' + p + '.png' + (EN && !/^\/qa\//.test(p) ? '?lang=en' : ''), img = $('img', o), st = $('.pst-st', o), dl = $('.pst-dl', o), touch = window.matchMedia && matchMedia('(pointer:coarse)').matches;
    /* 信号差时图要传很久：6 秒没好就说明在等网络，并给「重试」；不自动重来，免得丢掉已经收到的部分 */
    const retry = () => { const b = document.createElement('button'); b.type = 'button'; b.className = 'mini pst-re'; b.textContent = LL('重试', 'Try again'); b.onclick = () => load('r=' + Date.now().toString(36)); st.appendChild(b); };
    const load = q => {
      clearTimeout(pstT); st.textContent = LL('正在生成分享图…', 'Creating the image…'); st.hidden = false; img.style.visibility = 'hidden';
      pstT = setTimeout(() => { st.textContent = LL('网络有点慢，图片还在传，请稍等', 'Slow connection. The image is still loading.'); retry(); }, 6000);
      img.onload = () => { clearTimeout(pstT); st.hidden = true; img.style.visibility = ''; };
      img.onerror = () => { clearTimeout(pstT); st.textContent = LL('图片没有传过来，请检查网络后重试', 'The image did not load. Check your connection and try again.'); retry(); };
      img.src = src + (q ? (src.includes('?') ? '&' : '?') + q : '');
    };
    load(''); dl.href = src; dl.setAttribute('download', 'aisecsight' + p.replace(/\//g, '-') + (/lang=en/.test(src) ? '-en' : '') + '.png'); dl.hidden = touch;
    $('.pst-tip', o).textContent = touch ? LL('长按图片，可以保存到手机或直接发给朋友', 'Press and hold the image to save or share it') : LL('在图片上右键「另存为」，或点下面的按钮下载', 'Right-click to save, or use the button below');
    if (!o.classList.contains('on')) { pstRet = document.activeElement; void o.offsetWidth; }   // 第一次打开时这个框刚建出来，先让浏览器算一次样式，否则没有滑入过渡
    o.classList.add('on'); document.documentElement.classList.add('pst-lock');
    try { $('.pst-x', o).focus({ preventScroll: true }); } catch (e) {}
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { posterClose(); return; }
    const box = e.key === 'Tab' && $('#pstOv.on .pst-box'); if (!box) return;
    const fs = $$('a[href],button:not([disabled])', box).filter(x => x.offsetParent !== null && !x.hidden); if (!fs.length) return;
    const i = fs.indexOf(document.activeElement);
    if (i < 0) { e.preventDefault(); fs[e.shiftKey ? fs.length - 1 : 0].focus(); }
    else if (e.shiftKey && i === 0) { e.preventDefault(); fs[fs.length - 1].focus(); }
    else if (!e.shiftKey && i === fs.length - 1) { e.preventDefault(); fs[0].focus(); }
  });
  /* 按下反馈（MO1223 第 2 条）：iOS Safari 要有 touchstart 监听，:active 才会生效 */
  document.addEventListener('touchstart', function () {}, { passive: true });
  /* 预取下一页（2026-12-30 FF1230）：手指按在站内链接上 50 毫秒没有滑动，就先把那一页取回来（服务器给 30 秒有效期，点开时直接用，不再请求一次）；
     松手时还在路上就等它到了再打开，最多等 1.2 秒。开了省流量、已经取过的不取。
     只在 Chrome 内核里开（安卓、安卓微信）：iPhone 的浏览器会不会用上这一份还没在真机上确认，用不上就白取一次、访问量也多记一次 */
  const PRE = new Map(); let preT = 0, preX = 0, preY = 0;
  const preUrl = a => {
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin || !/ Chrome\//.test(navigator.userAgent) || (navigator.connection || {}).saveData) return '';
    return /^\/(?:[a-z0-9]+(?:\/[A-Za-z0-9_-]+)?)?$/.test(a.pathname) && !/^\/(?:api|data|rss|pg)\b/.test(a.pathname) && a.pathname + a.search !== location.pathname + location.search ? a.pathname + a.search : '';
  };
  const preStop = () => { clearTimeout(preT); preT = 0; };
  document.addEventListener('touchstart', e => {
    preStop(); const u = e.touches.length === 1 && e.target.closest ? preUrl(e.target.closest('a[href]')) : ''; if (!u) return;
    preX = e.touches[0].clientX; preY = e.touches[0].clientY;
    preT = setTimeout(() => {
      const h = PRE.get(u); if (h && Date.now() - h.at < 25e3) return;
      const x = { at: Date.now(), done: false }; PRE.set(u, x);
      x.p = fetch(u, { headers: { 'X-Aiss-Pre': '1' }, credentials: 'same-origin' }).then(r => r.text()).catch(() => { PRE.delete(u); }).then(() => { x.done = true; });
    }, 50);
  }, { passive: true });
  document.addEventListener('touchmove', e => { const t = e.touches[0]; if (preT && (Math.abs(t.clientX - preX) > 8 || Math.abs(t.clientY - preY) > 8)) preStop(); }, { passive: true });
  document.addEventListener('touchend', preStop, { passive: true }); document.addEventListener('touchcancel', preStop, { passive: true });
  window.addEventListener('click', e => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]'), x = a && PRE.get(preUrl(a)); if (!x || x.done || a.hash) return;
    e.preventDefault(); let go = () => { go = () => {}; location.href = a.href; }; x.p.then(() => go()); setTimeout(() => go(), 1200);
  });

  /* ---------- 左右滑动换页：有子页签的页面（法规、动态、观点三组）在同组相邻的页签之间切换，滑到头尾就停住；
     里面的页面（有「‹ 返回」的，和「更多」下面的几页）往右滑退回上一页。
     不接手的：从屏幕左右边缘起手（iPhone、安卓系统自己的返回手势）、本来就能横向滑的地方、输入框、地球、弹层、放大看的时候。
     上下滚动交给浏览器（m.css：#main 的 touch-action 只留上下滚动和双指放大），这里的监听都不拦它，不拖慢滚动。
     页面全部载入以后才启动，不占打开的时间 ---------- */
  const swipe = () => {
    const main = $('#main'), H = document.documentElement; if (!main || !window.PointerEvent) return;
    const tabs = $$('#main>.subnav a'), cur = tabs.findIndex(a => a.getAttribute('aria-current') === 'page'), sub = $('#main>.subnav'), back = $('a.back');
    const inMore = !tabs.length && !back && B.dataset.sec === 'more' && PAGE !== 'more';
    if (cur < 0 && !back && !inMore) return;
    /* dir：1 = 手指往左滑，去后一个；-1 = 往右滑，去前一个（里面的页面是返回） */
    const to = dir => cur >= 0 ? (tabs[cur + dir] ? { a: tabs[cur + dir], name: tabs[cur + dir].textContent } : null)
      : dir > 0 ? null : { back: true, name: LL('返回', 'Back') };
    let on = null, run = false, tip = null, late = 0;
    const skip = t => {
      if (H.classList.contains('pst-lock') || (window.visualViewport && visualViewport.scale > 1.02) || !t.closest || t.closest('input,textarea,select,canvas,[role="dialog"],.subnav') || !t.closest('#main')) return true;
      if (String(getSelection && getSelection() || '')) return true;
      for (let x = t; x && x !== main; x = x.parentElement) if (x.scrollWidth > x.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(x).overflowX)) return true;
      return false;
    };
    const put = (x, ms) => {
      const tr = ms ? 'transform ' + ms + 'ms cubic-bezier(.22,1,.36,1)' : 'none';
      main.style.transition = tr; main.style.transform = x ? 'translateX(' + x + 'px)' : ''; if (sub) { sub.style.transition = tr; sub.style.transform = x ? 'translateX(' + -x + 'px)' : ''; }   // 子页签留在原地
    };
    const clear = () => { clearTimeout(late); if (tip) { tip.remove(); tip = null; } main.style.cssText = ''; if (sub) sub.style.cssText = ''; H.classList.remove('sw'); on = null; run = false; };
    const mkTip = o => {
      if (tip) tip.remove(); tip = null; if (!o.to) return;
      tip = document.createElement('div'); tip.className = 'swp'; tip.setAttribute('aria-hidden', 'true'); tip.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + (o.dir > 0 ? 'm9 5 7 7-7 7' : 'm15 5-7 7 7 7') + '"/></svg><span></span>'; tip.lastChild.textContent = o.to.name;
      const top = Math.max(0, ...$$('.top,.subnav').map(e => e.getBoundingClientRect().bottom)); tip.style.top = top + 'px'; tip.style[o.dir > 0 ? 'right' : 'left'] = '0'; B.appendChild(tip);
    };
    const move = o => {
      const w = innerWidth, x = o.to ? Math.max(-w, Math.min(w, o.dx)) : Math.sign(o.dx) * Math.min(28, Math.abs(o.dx) * .18); put(x);
      if (tip) { tip.style.width = Math.abs(x) + 'px'; tip.style.opacity = String(Math.min(1, Math.abs(x) / 70)); tip.classList.toggle('go', Math.abs(x) > w * .28); }
    };
    addEventListener('touchstart', e => {
      if (run) return; if (on && on.lock) clear(); on = null; const t = e.touches[0]; if (e.touches.length > 1 || t.clientX < 26 || t.clientX > innerWidth - 26 || skip(e.target)) return;
      on = { x: t.clientX, y: t.clientY, dx: 0, lock: false, px: t.clientX, pt: e.timeStamp, v: 0 };
    }, { passive: true });
    addEventListener('touchmove', e => {
      const o = on; if (!o || run) return; if (e.touches.length > 1) { if (o.lock) { put(0, 200); setTimeout(clear, 210); } on = null; return; }
      const t = e.touches[0], dx = t.clientX - o.x, dy = Math.abs(t.clientY - o.y);
      if (!o.lock) {
        if (dy > 10 && dy > Math.abs(dx) * .6) { on = null; return; }   // 上下滚动，手指有点斜也算
        if (Math.abs(dx) < 14 || dy > Math.abs(dx) * .5) return;
        o.lock = true; o.x += Math.sign(dx) * 14; H.classList.add('sw');
      }
      const d = t.clientX - o.x, dir = d < 0 ? 1 : -1, dt = e.timeStamp - o.pt;
      if (dt > 0) { o.v = o.v * .4 + (t.clientX - o.px) / dt * .6; o.px = t.clientX; o.pt = e.timeStamp; }
      o.dx = d; if (dir !== o.dir) { o.dir = dir; o.to = to(dir); mkTip(o); if (o.to && o.to.a) warm(o.to.a); }
      move(o);
    }, { passive: true });
    const end = e => {
      const o = on; if (!o || !o.lock) { on = null; return; } on = null; run = true;
      if (e.timeStamp - o.pt > 90) o.v = 0;
      const fast = Math.abs(o.v) > .45 && Math.sign(o.v) === Math.sign(o.dx) && Math.abs(o.dx) > 36;
      if (e.type === 'touchcancel' || !o.to || !(Math.abs(o.dx) > innerWidth * .28 || fast)) { put(0, 220); if (tip) { tip.style.transition = 'width .22s cubic-bezier(.22,1,.36,1),opacity .2s'; tip.style.width = '0'; tip.style.opacity = '0'; } setTimeout(clear, 230); return; }
      const ms = MO.still() ? 0 : 200, w = innerWidth; put(o.dir > 0 ? -w : w, ms);
      tip.classList.add('go'); tip.style.transition = ms ? 'width ' + ms + 'ms cubic-bezier(.22,1,.36,1)' : ''; tip.style.width = w + 'px'; tip.style.opacity = '1';
      late = setTimeout(() => { if (tip) { tip.classList.add('wait'); tip.lastChild.textContent = LL('正在打开…', 'Opening…'); } late = setTimeout(clear, 12000); }, 700);   // 网络慢时说一声；一直没打开就恢复原样
      if (!o.to.back) { try { sessionStorage.setItem('aissSw', o.dir > 0 ? 'n' : 'p'); } catch (x) { /* 存不了：不滑入 */ } go(o.to.a); }
      else if (back) back.click();
      else if (sameSite(document.referrer) && history.length > 1) history.back(); else location.href = LL('/more', '/more?lang=en');
    };
    addEventListener('touchend', end, { passive: true }); addEventListener('touchcancel', end, { passive: true });
    addEventListener('pageshow', e => { if (e.persisted) clear(); });   // 从下一页退回来：页面是原样存着的，把位置摆正
    /* 横滑一认出来就先取相邻那一页（和按下链接时的预取同一套，只在安卓等 Chrome 内核里取） */
    function warm(a) {
      const u = preUrl(a), h = u && PRE.get(u); if (!u || h && Date.now() - h.at < 25e3) return;
      const x = { at: Date.now(), done: false }; PRE.set(u, x); x.p = fetch(u, { headers: { 'X-Aiss-Pre': '1' }, credentials: 'same-origin' }).then(r => r.text()).catch(() => { PRE.delete(u); }).then(() => { x.done = true; });
    }
    function go(a) { const x = PRE.get(preUrl(a)); let f = () => { f = () => {}; location.href = a.href; }; if (!x || x.done) { f(); return; } x.p.then(() => f()); setTimeout(() => f(), 1200); }
  };
  if (document.readyState === 'complete') setTimeout(swipe, 60); else addEventListener('load', () => setTimeout(swipe, 60));

  /* 往期钉在上方的那一条：「收起」 */
  document.addEventListener('click', e => { if (e.target.closest('.pin-x')) { const p = $('#dynPin'); if (p) p.remove(); } });

  /* ---------- 安全动态的今日头条：在卡片里原地展开。内容取自列表里的同一条；列表里没有就照链接打开 ?item= ---------- */
  const upTop = el => { const y = el.getBoundingClientRect().top; if (y < 100) scrollBy({ top: y - 108, behavior: MO.still() ? 'auto' : 'smooth' }); };
  document.addEventListener('click', e => {
    const t = e.target.closest('.sx-a,.sx-m'), lead = t && t.closest('.sx-lead'); if (!lead || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const a = $('.sx-a', lead), m = $('.sx-m', lead); let box = $('.sx-b', lead);
    if (!box) {
      const k = '/safety?item=' + encodeURIComponent(a.dataset.k || ''), btn = $$('#dynList [data-copy]').find(x => x.getAttribute('data-copy').split('&')[0] === k), card = btn && btn.closest('.ev');
      if (!card) { if (t === m) location.href = a.href; return; }
      box = document.createElement('div'); box.className = 'sx-b'; box.hidden = true;
      const b = $('.ev-b', card).cloneNode(true), up = $('.ev-up', b); b.hidden = false; if (up) up.remove(); box.appendChild(b); m.before(box); evOpenCard(card);
    }
    e.preventDefault();
    const on = m.getAttribute('aria-expanded') !== 'true', from = MO.hOf(lead);
    m.setAttribute('aria-expanded', String(on)); m.firstChild.textContent = on ? LL('收起', 'Close') : LL('展开', 'More');
    box.hidden = !on; const to = MO.hOf(lead); if (!on) { box.hidden = false; upTop(lead); }
    MO.slide(lead, from, to, () => { box.hidden = m.getAttribute('aria-expanded') !== 'true'; }); if (on) MO.fade(box, 240);
  });
  /* 每条底部的「收起」：不用滑回标题去点（UX2） */
  document.addEventListener('click', e => { const u = e.target.closest('.ev-up'), c = u && u.closest('.ev'), h = c && $('.ev-h', c); if (!h || h.getAttribute('aria-expanded') !== 'true') return; upTop(c); h.click(); });
  /* 加到主屏幕（UX2）：浏览器自己的提示条不弹，安卓上「更多」页的说明卡多一个「现在添加」 */
  /* 只留这台手机用得上的步骤：App 内打开、iPhone 的 Chrome、iPhone 其他浏览器、安卓；认不出来就都留着。
     浏览器支持一键安装时（安卓 Chrome 等）换成「现在添加」按钮；取消了就把步骤放回来 */
  const a2S = $$('.a2-s'), a2Pick = k => a2S.forEach(x => { x.hidden = x.dataset.a2 !== k; });
  if (a2S.length) {
    const U = navigator.userAgent, ios = /iPhone|iPod|iPad/.test(U), v = +(/Version\/(\d+)/.exec(U) || [])[1] || 0, k = /MicroMessenger|Lark|Feishu|DingTalk|QQ\/|Weibo|FBA[NV]|Instagram|LinkedInApp/i.test(U) ? 'app' : ios ? (/CriOS/.test(U) ? 'crios' : v >= 27 ? 'ios27' : v === 26 ? 'ios26' : 'ios') : /Android/.test(U) ? 'and' : '';
    if (k) a2Pick(k);
    addEventListener('beforeinstallprompt', e => { e.preventDefault(); const b = $('#a2hGo'); a2Pick('go'); b.hidden = false; b.onclick = () => { b.hidden = true; a2Pick('and'); e.prompt(); }; });
  }

  /* ---------- 法规库：搜索（名称、英文名、简介、要点，同电脑版）与按地区筛选，都在已经写好的列表里过滤 ---------- */
  /* 「最近变化」日期旁的「今天 / 4 天前 / 7 天后」按打开时的北京日期算（LC0101） */
  $$('#lawChg i[data-d]').forEach(x => { const n = Math.round((Date.parse(x.dataset.d) - Date.parse(new Date(Date.now() + 288e5).toISOString().slice(0, 10))) / 864e5), en = document.documentElement.lang === 'en';
    if (n === 0) x.className = 't'; x.textContent = n === 0 ? (en ? 'today' : '今天') : n < 0 ? (en ? -n + (n === -1 ? ' day ago' : ' days ago') : -n + ' 天前') : (en ? 'in ' + n + (n === 1 ? ' day' : ' days') : n + ' 天后'); });
  const q = $('#lawQ');
  if (q) {
    const rows = $$('#lawList .lawrow'), chips = $$('#lawR .chip'), list = $('#lawList');
    const kd = $('#lawKd'), stS = $('#lawSt'), so = $('#lawSort'), ai = $('#lawAi'), lp = $('#lawLp');
    let region = '', G = {}; try { G = JSON.parse($('#lawGroups').textContent); } catch (e) { /* 没有更多筛选 */ }
    /* 规则同电脑版 renderCards：选了状态就只看那个状态（含「已失效 / 搁置」）；没选时默认不列已失效、搁置的，勾「含已失效 / 搁置」才列 */
    /* 「只看 AI 专门」默认勾上（同电脑版）；地区按钮上的数字按其他条件算；被它挡住的相关基础法在列表上方提示「另有 N 部相关基础法…一起显示」（同电脑版 #aiHidden；2026-12-19 LB1219 起默认列表也提示，服务器先写好，这里随筛选重算） */
    const ah = $('#lawAiH');
    if (ah) ah.addEventListener('click', e => { if (!e.target.closest('button') || !ai) return;
      const was = new Set(rows.filter(r => !r.hidden)), n0 = $('#lawN').textContent; ai.checked = false; apply();
      const n1 = $('#lawN').textContent; $('#lawN').textContent = n0; MO.roll($('#lawN'), n1);   // 部数滚到新值，多出来的几部闪一下浅绿（MO1224 第 20 条）
      if (!MO.still()) rows.filter(r => !r.hidden && !was.has(r)).forEach(r => r.animate([{ backgroundColor: '#cfe9d6' }, { backgroundColor: '#cfe9d6', offset: .4 }, { backgroundColor: '#fff' }], { duration: 1600, easing: 'ease-out' })); });
    /* 搜索规则同电脑版 LAW_SEARCH：去掉空格与标点后比，每个词连同它的同义词（同义词组与去字规则在 /m/laws-hay.json 里，第一次点搜索框时取；取到之前先按页面里的字找） */
    let LH = null, asked = false, NR = /\s+/g, SYN = [];
    const norm = s => String(s || '').toLowerCase().replace(NR, '');
    const loadH = () => { if (asked) return; asked = true;
      fetch('/m/laws-hay.json' + LL('', '?lang=en'), { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(j => { try { NR = new RegExp(j['@nr'], 'g'); } catch (e) { /* 老浏览器 */ } SYN = j['@syn'] || []; LH = j; apply(); })
        .catch(() => { asked = false; }); };
    const alts = w => { const x = norm(w); if (!x) return []; const s = x.length > 4 && x.endsWith('s') ? x.slice(0, -1) : ''; return [...new Set([x].concat(...SYN.filter(g => g.includes(x) || (s && g.includes(s)))))]; };
    const match = (r, raw, ws) => { const h = LH ? (LH[r.dataset.id] || '') : norm(r.textContent + ' ' + r.dataset.k), hit = w => alts(w).some(a => h.includes(a)); return ws.every(hit) || hit(raw); };
    const apply = () => {
      const raw = q.value.trim(), k = raw.split(/\s+/).filter(w => norm(w)); let n = 0; const hid = [], rc = {};
      const fk = kd ? kd.value : '', fs = stS ? stS.value : '', onlyAi = !!(ai && ai.checked), showLp = !!(lp && lp.checked);
      rows.forEach(r => { const st = r.dataset.st || '';
        const base = (!fk || (G[fk] ? G[fk].includes(r.dataset.kd) : r.dataset.kd === fk)) && (fs ? st === fs : (showLp || st !== '@lapsed')) && (!k.length || match(r, raw, k));
        const aiOk = !onlyAi || r.dataset.ai !== '0', inR = !region || r.dataset.r === region;
        if (base && aiOk) rc[r.dataset.r] = (rc[r.dataset.r] || 0) + 1;
        if (base && !aiOk && inR) hid.push(r);
        const ok = base && aiOk && inR; r.hidden = !ok; if (ok) n++; });
      chips.forEach(c => { const em = c.querySelector('em'); if (em) em.textContent = c.dataset.r ? (rc[c.dataset.r] || 0) : Object.values(rc).reduce((a, b) => a + b, 0); });
      $('#lawN').textContent = EN ? n + (n === 1 ? ' law' : ' laws') + (k.length || region || fk || fs ? ' found' : '') : (k.length || region || fk || fs ? '找到 ' : '共 ') + n + ' 部'; $('#lawNone').hidden = n > 0;
      const nt = $('#lawNote'); if (nt) nt.textContent = EN ? [onlyAi ? 'AI-specific' : '', showLp || fs === '@lapsed' ? 'lapsed and shelved included' : 'lapsed not shown'].filter(Boolean).join(', ') : (onlyAi ? '只看 AI 专门，' : '') + (showLp || fs === '@lapsed' ? '含已失效、搁置的' : onlyAi ? '不含已失效' : '已失效、搁置的默认不列');
      if (ah) { const show = hid.length > 0; ah.hidden = !show; hid.sort((x, y) => x.dataset.i - y.dataset.i);   // 名字按法规库原顺序（同电脑版）
        if (show) { const nm = hid.slice(0, 3).map(r => r.querySelector('.nm').textContent), s1 = hid.length === 1; ah.textContent = EN ? hid.length + ' more related foundational law' + (s1 ? '' : 's') + ' (' + nm.join(', ') + (hid.length > 3 ? ', etc.' : '') + ') match' + (s1 ? 'es' : '') + ' but ' + (s1 ? 'is' : 'are') + ' hidden by “AI-specific only”. ' : '另有 ' + hid.length + ' 部相关基础法（' + nm.join('、') + (hid.length > 3 ? ' 等' : '') + '）符合条件，已按「只看 AI 专门」隐藏。';
          const b = document.createElement('button'); b.type = 'button'; b.textContent = LL('一起显示', 'Show them too'); ah.appendChild(b); } }
    };
    /* 排序：默认按法域（同法域内保持法规库顺序）；「最新发布在前」：已发布的按时间倒序，尚未生效的排在后面、按生效时间先后（同电脑版） */
    const sortRows = () => { const now = Date.now(), nw = so.value === 'new';
      rows.slice().sort(nw ? (a, b) => { const ta = +a.dataset.t, tb = +b.dataset.t, fa = ta > now, fb = tb > now; return (fa !== fb ? fa - fb : (fa ? ta - tb : tb - ta)) || a.dataset.i - b.dataset.i; } : (a, b) => a.dataset.ro - b.dataset.ro || a.dataset.i - b.dataset.i)
        .forEach(r => list.appendChild(r)); };
    [kd, stS, ai, lp].forEach(x => { if (x) x.addEventListener('change', apply); });
    if (so) so.addEventListener('change', sortRows);
    q.addEventListener('focus', loadH); q.addEventListener('input', () => { loadH(); apply(); });
    chips.forEach(c => c.addEventListener('click', () => { region = c.dataset.r; chips.forEach(x => x.setAttribute('aria-pressed', String(x === c))); apply(); }));
    if (/[?&]q=/.test(location.search)) { q.focus(); }
    if (q.value) { loadH(); apply(); }
    /* 从「关于」页的统计卡点进来（2026-12-02 第三档补，同电脑版 lawGoClean）：?kd=@law 等按类型、?st=@pending 按状态，去掉「只看 AI 专门」，
       展开「更多筛选」让人看到筛了什么；卡片上写 N 部，进来就是 N 部 */
    try {
      const sp = new URLSearchParams(location.search), fk = sp.get('kd') || '', fs = sp.get('st') || '';
      const has = (sel, v) => !!sel && !!v && Array.from(sel.options).some(o => o.value === v);
      if (has(kd, fk) || has(stS, fs)) { if (has(kd, fk)) kd.value = fk; if (has(stS, fs)) stS.value = fs; if (ai) ai.checked = false; const mo = $('#lawMore'); if (mo) mo.open = true; apply(); }
    } catch (e) { /* 老浏览器 */ }
  }

  /* ---------- 首页、和我有关、攻击手法地图（2026-12-25 P31225）：服务器已直出内容，这里取数据接管交互（mobile/pg-*.js，和电脑版同一份）；
     只是内容变了时首页用 HOME.fresh 换数据，不整页重开（什么时候换见文件末尾 UP1230） ---------- */
  if (B.dataset.pg) {
    const tab = B.dataset.pg, box = $('#pg'), get = () => fetch('/pg/' + tab + '.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)));
    let H = null;
    get().then(d => { H = window.AISS_PG[tab].mount(box, d.data, { lang: LL('zh', 'en'), graph: d.graph }); }).catch(() => {});
    if (tab === 'home') HOME.fresh = () => H ? get().then(d => H.refresh(d.data)) : Promise.reject(new Error('not mounted'));
  }

  /* ---------- 列表：点一条原地展开（安全动态、白皮书，同电脑版 2026-11-27「展开显示，不是弹窗」）；按类别筛选（安全动态、大事记、白皮书） ---------- */
  document.addEventListener('click', e => { const h = e.target.closest('.ev-h'); if (!h) return; const open = h.getAttribute('aria-expanded') !== 'true'; h.setAttribute('aria-expanded', String(open)); h.nextElementSibling.hidden = !open; if (open) evOpenCard(h.closest('article.ev')); });
  /* 一组筛选：按钮的 data-<key> 对条目的 attr（可含几个，空格分开：白皮书一份可同时是「精选」与「国际」）；分组标题（.day）下没有可见条目就藏起来 */
  function chipFilter(o) {
    const list = $(o.list), chips = $$(o.chips + ' .chip'); if (!list || !chips.length) return null;
    let cur = o.init || '';
    const apply = () => {
      let n = 0;
      $$(o.list + ' ' + o.item).forEach(a => { const ok = !cur || (' ' + (a.getAttribute(o.attr) || '') + ' ').includes(' ' + cur + ' '); a.hidden = !ok; if (ok) n++; });
      $$(o.list + ' .day').forEach(d => { let x = d.nextElementSibling, any = false; while (x && !x.classList.contains('day')) { if (!x.hidden) any = true; x = x.nextElementSibling; } d.hidden = !any; });
      const none = $(o.none); if (none) none.hidden = n > 0;
    };
    chips.forEach(c => c.addEventListener('click', () => {
      cur = c.dataset[o.key] || ''; chips.forEach(x => x.setAttribute('aria-pressed', String(x === c))); apply();
      if (o.param) try { const u = new URL(location.href); u.searchParams.delete('item'); if (cur) u.searchParams.set(o.param, cur); else u.searchParams.delete(o.param); history.replaceState(null, '', u.pathname + u.search); } catch (e) { /* 老浏览器 */ }
      if (o.onPick) o.onPick(cur);
    }));
    if (cur) apply();
    return { apply };
  }
  /* 一个列表上几组条件同时生效（test 返回判断函数）；分组标题（.day）下没有可见条目就藏起来；after(n) 更新计数等 */
  function multiFilter(o) {
    const apply = () => {
      const t = o.test(); let n = 0;
      $$(o.list + ' ' + o.item).forEach(a => { const ok = t(a); a.hidden = !ok; if (ok) n++; });
      $$(o.list + ' .day').forEach(d => { let x = d.nextElementSibling, any = false; while (x && !x.classList.contains('day')) { if (!x.hidden) any = true; x = x.nextElementSibling; } d.hidden = !any; });
      const none = $(o.none); if (none) none.hidden = n > 0;
      if (o.after) o.after(n);
    };
    return { apply };
  }
  /* 安全动态：类别（写进网址 ?tag=，统计同电脑版 t=tag）、搜索（标题、摘要、推荐理由、来源、英文原题，同电脑版 filterDyn）同时生效；「看更早的」接往期 */
  const DS = { g: B.dataset.tag || '', q: '' }, dynQ = $('#dynQ');
  const dynHay = a => [(a.querySelector('.ev-h') || {}).textContent, a.dataset.en || '', a.dataset.x || ''].concat($$('.ev-b p:not(.ev-l):not(.ev-a):not(.ev-n)', a).map(p => p.textContent)).join(' ').toLowerCase();
  const dyn = $('#dynList') ? multiFilter({ list: '#dynList', item: '.ev', none: '#dynNone', test: () => { const kw = DS.q.trim().toLowerCase(); return a => (!DS.g || a.dataset.g === DS.g) && (!kw || dynHay(a).includes(kw)); } }) : null;
  $$('#dynF .chip').forEach(c => c.addEventListener('click', () => {
    DS.g = c.dataset.g || ''; $$('#dynF .chip').forEach(x => x.setAttribute('aria-pressed', String(x === c))); dyn.apply();
    try { const u = new URL(location.href); u.searchParams.delete('item'); if (DS.g) u.searchParams.set('tag', DS.g); else u.searchParams.delete('tag'); history.replaceState(null, '', u.pathname + u.search); } catch (e) { /* 老浏览器 */ }
    ev('tag', 'safety', DS.g || 'all');
  }));
  if (dynQ) dynQ.addEventListener('input', () => { DS.q = dynQ.value; dyn.apply(); });
  if (dyn && DS.g) dyn.apply();
  const more = $('#dynMore'), dynList = $('#dynList');
  if (more && dynList) more.addEventListener('click', () => {
    if (more.disabled) return; more.disabled = true; more.textContent = LL('正在取…', 'Loading…');
    const wk = more.dataset.rest ? '&week=1&shown=' + $$('#dynList .ev').length : '';
    fetch('/m/safety-more.json?before=' + encodeURIComponent(more.dataset.before) + '&last=' + encodeURIComponent(more.dataset.last || '') + wk + LL('', '&lang=en'), { cache: 'no-cache' })
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then(j => { if (wk) delete more.dataset.rest; const n0 = dynList.children.length; dynList.insertAdjacentHTML('beforeend', j.html); if (dyn) dyn.apply(); more.dataset.before = j.oldest || more.dataset.before; more.dataset.last = j.last || ''; if (j.more) { more.disabled = false; more.textContent = LL('看更早的', 'Show earlier'); } else MO.gone(more, LL('已显示全部', 'All shown')); MO.fresh([...dynList.children].slice(n0)); })
      .catch(() => { more.disabled = false; more.textContent = LL('没取到，再试一次', 'Could not load. Try again'); });
  });
  /* 近 7 天先出 40 条，其余的页面画完就接上（UN1230） */
  if (more && dynList && more.dataset.rest) { const go = () => { if (more.dataset.rest) more.click(); }; if (document.readyState === 'complete') setTimeout(go, 200); else addEventListener('load', () => setTimeout(go, 200)); }
  /* 大事记：类别写进网址 ?cat= */
  chipFilter({ list: '#icList', chips: '#icF', item: '.inc', attr: 'data-c', key: 'c', none: '#icNone', param: 'cat', init: B.dataset.tag });
  /* 白皮书：精选 / 国际 / 国内、搜索、类别 / 发布方 / 国家地区 / 年份（同电脑版 wpxFacets：组内任一、组间同时满足；每项的数字按其他已选条件算） */
  if ($('#wpList')) {
    const WS = { w: '', q: '', f: {} }, items = $$('#wpList .ev'), wpQ = $('#wpQ'), clr = $('#wpClr');
    $$('.wpf-g').forEach(g => { WS.f[g.dataset.f] = new Set(); });
    const pass = (a, skip) => Object.keys(WS.f).every(k => k === skip || !WS.f[k].size || WS.f[k].has(a.dataset[k]));
    /* 搜索的字同电脑版（/m/wp-hay.json，按原文网址；第一次点搜索框时取，取到之前先用页面里的 data-k） */
    let WH = null, asked = false;
    const urlOf = a => { if (a._u == null) { const b = a.querySelector('[data-copy]'); a._u = b ? decodeURIComponent(b.dataset.copy.split('item=')[1] || '') : ''; } return a._u; };
    const hayW = a => WH && WH[urlOf(a)] != null ? WH[urlOf(a)] : (a.dataset.k || '');
    const loadW = () => { if (asked) return; asked = true;
      fetch('/m/wp-hay.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject(r.status)).then(j => { WH = j; wp.apply(); }).catch(() => { asked = false; }); };
    const base = a => { const kw = WS.q.trim().toLowerCase(); return (!WS.w || (' ' + a.dataset.w + ' ').includes(' ' + WS.w + ' ')) && (!kw || hayW(a).includes(kw)); };
    const counts = () => {
      $$('.wpf-g').forEach(g => { const k = g.dataset.f; $$('.chip', g).forEach(b => { const n = items.filter(a => a.dataset[k] === b.dataset.v && base(a) && pass(a, k)).length; b.querySelector('em').textContent = n; b.hidden = !n && b.getAttribute('aria-pressed') !== 'true'; }); });   // 同电脑版：数到 0 的不列，已选的留着
      if (clr) clr.hidden = !Object.values(WS.f).some(s => s.size);
    };
    const wp = multiFilter({ list: '#wpList', item: '.ev', none: '#wpNone', test: () => a => base(a) && pass(a),
      after: n => { const on = WS.w || WS.q.trim() || Object.values(WS.f).some(s => s.size); $('#wpN').textContent = LL((on ? '找到 ' : '共 ') + n + ' 份', n + (n === 1 ? ' report' : ' reports') + (on ? ' found' : '')); counts(); } });
    $$('#wpF .chip').forEach(c => c.addEventListener('click', () => { WS.w = c.dataset.w || ''; $$('#wpF .chip').forEach(x => x.setAttribute('aria-pressed', String(x === c))); wp.apply(); }));
    $$('.wpf-g .chip').forEach(b => b.addEventListener('click', () => { const s = WS.f[b.closest('.wpf-g').dataset.f], v = b.dataset.v; if (s.has(v)) s.delete(v); else s.add(v); b.setAttribute('aria-pressed', String(s.has(v))); wp.apply(); }));
    if (clr) clr.addEventListener('click', () => { Object.values(WS.f).forEach(s => s.clear()); $$('.wpf-g .chip').forEach(b => b.setAttribute('aria-pressed', 'false')); wp.apply(); });
    if (wpQ) { wpQ.addEventListener('focus', loadW); wpQ.addEventListener('input', () => { loadW(); WS.q = wpQ.value; wp.apply(); }); }
    counts();
  }

  /* ---------- 榜单：点一个模型展开；模型榜的逐项证据点开时再取（/m/board-detail.json，服务器照电脑版口径写好）；「显示全部」 ---------- */
  const bList = $('#bList');
  if (bList) {
    bList.addEventListener('click', e => {
      const h = e.target.closest('.bc-h'); if (!h) return;
      const open = h.getAttribute('aria-expanded') !== 'true', body = h.nextElementSibling;
      h.setAttribute('aria-expanded', String(open)); body.hidden = !open;
      if (!open || body.innerHTML.trim() || !h.dataset.k || !bList.dataset.tab) return;
      body.innerHTML = '<p class="empty" style="padding:14px">' + LL('正在取…', 'Loading…') + '</p>';
      fetch('/m/board-detail.json?tab=' + encodeURIComponent(bList.dataset.tab) + '&dim=' + encodeURIComponent(bList.dataset.dim || '') + '&k=' + encodeURIComponent(h.dataset.k) + LL('', '&lang=en'), { cache: 'no-cache' })
        .then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(j => { const h0 = MO.hOf(body); body.innerHTML = j.html || '<p class="empty" style="padding:14px">' + LL('没有这一项的成绩', 'No scores for this one') + '</p>'; MO.slide(body, h0, MO.hOf(body)); MO.fade(body, 220); })
        .catch(() => { body.innerHTML = ''; body.hidden = true; h.setAttribute('aria-expanded', 'false'); toast(LL('没取到，再点一次试试', 'Could not load. Tap again')); });
    });
    const bm = $('#bMore'); if (bm) bm.addEventListener('click', () => { const add = $$('#bList [data-more]').filter(x => x.hidden); add.forEach(x => { x.hidden = false; }); MO.fresh(add); MO.gone(bm, LL('已显示全部', 'All shown')); });
  }

  /* ---------- 合规问答：搜索 + 地区 / 主题 / 难度 + 法规（从法规详情点「全部相关问答」进来），条件写进网址（参数同电脑版 qaQuery） ---------- */
  const qq = $('#qaQ');
  if (qq) {
    const rows = $$('#qaList .qrow'), lawBox = $('#qaLaw');
    const on = id => { const b = $(id + ' .chip[aria-pressed="true"]'); return b ? b.dataset : {}; };
    const sC = $('#qaC'), sV = $('#qaV'), sL = $('#qaL');
    const S = { r: on('#qaR').r || '', c: sC.value, v: sV.value, law: lawBox.dataset.law || '', rel: !!lawBox.dataset.rel };
    const REG = { '国际': 'intl', '中国': 'cn', '美国': 'us', '欧盟': 'eu', '亚太': 'apac', '其他': 'other' }, LV = { '初级': 'basic', '中级': 'intermediate', '高级': 'advanced' };
    const apply = () => {
      const k = qq.value.trim().toLowerCase().split(/\s+/).filter(Boolean); let n = 0;
      rows.forEach(x => { const ls = x.dataset.l.split(' ');
        const ok = (!S.r || x.dataset.r === S.r) && (!S.c || x.dataset.c === S.c) && (!S.v || x.dataset.v === S.v) && (!S.law || ls[0] === S.law || (S.rel && ls.includes(S.law))) && k.every(w => hay.get(x).includes(w));
        x.hidden = !ok; if (ok) n++; });
      $('#qaN').textContent = (k.length || S.r || S.c || S.v || S.law ? '找到 ' : '共 ') + n + ' 道'; $('#qaNone').hidden = n > 0;
      try {
        const p = new URLSearchParams(); if (S.r) p.set('region', REG[S.r] || S.r); if (S.law) { p.set('law', S.law); if (S.rel) p.set('rel', '1'); } if (S.c) p.set('cat', S.c); if (S.v) p.set('level', LV[S.v] || S.v); if (k.length) p.set('q', qq.value.trim());
        const s = p.toString(); history.replaceState(null, '', '/qa' + (s ? '?' + s : ''));   // 从答案页返回时回到同样的筛选
      } catch (e) { /* 老浏览器 */ }
    };
    /* 主题、难度、法规是下拉胶囊（2026-12-09 四行收成两行）：胶囊上显示选中的名字，选了变深色 */
    const ddSync = s => { const o = s.options[s.selectedIndex], lb = s.parentNode; lb.classList.toggle('on', !!s.value); lb.querySelector('span').textContent = s.value ? (o.dataset.t || o.value) : lb.dataset.all; };
    /* 按法规（同电脑版左栏目录）：选了地区才出现，只列该地区的法规；选「全部法规」取消 */
    const lawOpts = [...sL.options].slice(1);
    const syncLaws = changed => {
      sL.parentNode.hidden = !S.r;
      const mine = lawOpts.filter(o => o.dataset.reg === S.r);
      if (changed && S.law && !S.rel && !mine.some(o => o.value === S.law)) S.law = '';   // 换了地区：原来选的那部不在这个地区，取消
      while (sL.length > 1) sL.remove(1);
      mine.forEach(o => sL.add(o));
      sL.value = !S.rel && mine.some(o => o.value === S.law) ? S.law : '';
      ddSync(sL);
    };
    syncLaws(false);
    sL.addEventListener('change', () => { S.law = sL.value; S.rel = false; lawBox.hidden = true; ddSync(sL); apply(); });
    [[sC, 'c'], [sV, 'v']].forEach(([s, key]) => s.addEventListener('change', () => { S[key] = s.value; ddSync(s); apply(); }));
    $$('#qaR .chip').forEach(b => b.addEventListener('click', () => {
      S.r = b.dataset.r || ''; $$('#qaR .chip').forEach(x => x.setAttribute('aria-pressed', String(x === b))); syncLaws(true); apply(); }));
    const hay = hayOf(rows, 's', '/m/qa-hay.json', () => { if (qq.value.trim()) apply(); });
    qq.addEventListener('focus', hay.more); qq.addEventListener('input', () => { hay.more(); apply(); });
    if (qq.value.trim()) hay.more();   // 网址带 ?q=：服务器已按全部范围筛好，取到其余文字后改搜索词时一致
    $('#qaLawX').addEventListener('click', () => { S.law = ''; S.rel = false; lawBox.hidden = true; apply(); });
    /* 浏览器返回时若把下拉恢复成别的值，胶囊文字和列表跟着对上 */
    [sC, sV].forEach(ddSync);
    if ([sC, sV].some(s => s.value !== ((s.querySelector('option[selected]') || {}).value || ''))) apply();
  }

  /* ---------- 合规日历：按地区筛选；计数与订阅地址跟着换（同电脑版：选了地区只订阅那个地区） ---------- */
  chipFilter({ list: '#calList', chips: '#calF', item: '.cev', attr: 'data-g', key: 'g', none: '#calNone', onPick: g => {
    const fut = $$('#calList .cev').filter(x => !x.hidden && !x.classList.contains('past')), ids = new Set();
    fut.forEach(x => x.dataset.ids.split(' ').forEach(i => { if (i) ids.add(i); }));
    const ps = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
    $('#calN').textContent = LL(fut.length + ' 个日期 · ' + ids.size + ' 部法规', ps(fut.length, 'date') + ' · ' + ps(ids.size, 'law'));
    const q = [LL('', 'lang=en'), g ? 'region=' + g : ''].filter(Boolean).join('&'), p = '/calendar.ics' + (q ? '?' + q : ''), b = $('#calF .chip[aria-pressed="true"]'), name = b ? b.firstChild.textContent : '';
    $('#calCopy').setAttribute('data-copy', p); $('#calIcs').textContent = location.origin + p; $('#calOpen').href = location.origin.replace(/^https?:/, 'webcal:') + p;
    $('#calRgNote').textContent = g ? LL('当前只订阅' + name + '的日期，切到「全部」可订阅所有地区。', 'This address covers ' + name + ' only. Choose All for every region.') : LL('可先在上面选地区，只订阅某一地区。', 'Pick a region above to subscribe to that region only.');
  } });
  /* 英文：还有几天按读者自己的日期算（EN0103） */
  $$('.cal-when[data-rel]').forEach(x => { const t = new Date(), n = Math.round((Date.parse(x.dataset.rel + 'T00:00:00Z') - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5);
    x.textContent = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n < 0 ? -n + (n === -1 ? ' day ago' : ' days ago') : 'In ' + n + ' days'; x.classList.toggle('soon', n >= 0 && n <= 3); });

  /* ---------- 海外观点：先列 30 条，其余点「显示更多」时每次取 30 条（服务器用同一份生成函数写好；2026-12-02 起分批，见 mobile.js expertsMore） ---------- */
  const xm = $('#xpMore');
  if (xm) xm.addEventListener('click', () => {
    if (xm.disabled) return; xm.disabled = true; const txt = xm.textContent; xm.textContent = LL('正在取…', 'Loading…');
    fetch('/m/experts-more.json?tab=' + encodeURIComponent(xm.dataset.tab || '') + '&skip=' + encodeURIComponent(xm.dataset.skip || '0') + LL('', '&lang=en'), { cache: 'no-cache' })
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then(j => { const n0 = $('#xpList').children.length; $('#xpList').insertAdjacentHTML('beforeend', j.html || ''); MO.fresh([...$('#xpList').children].slice(n0));
        if (j.left > 0) { xm.dataset.skip = String(j.next); xm.textContent = LL('显示更多（还有 ' + j.left + ' 条）', 'Show more (' + j.left + ' left)'); xm.disabled = false; } else MO.gone(xm, LL('已显示全部', 'All shown')); })
      .catch(() => { xm.disabled = false; xm.textContent = txt; toast(LL('没取到，再点一次试试', 'Could not load. Tap again.')); });
  });

  /* ---------- 许愿池：提交、+1、列表切换（最新 / 最多人想要 / 已完成 / 只看我的）；本机记录与电脑版共用 localStorage 的 aiss.wish.* ---------- */
  const wl = $('#wishList');
  if (wl) {
    let T = {}; try { T = JSON.parse($('#wishT').textContent); } catch (e) { /* 用键名 */ }
    const t = (k, v) => String(T[k] || k).replace(/\{(\w+)\}/g, (m, x) => (v && v[x] != null ? v[x] : m));
    const ls = { get(k, d) { try { const v = JSON.parse(localStorage.getItem('aiss.wish.' + k)); return v == null ? d : v; } catch (e) { return d; } },
      set(k, v) { try { localStorage.setItem('aiss.wish.' + k, JSON.stringify(v)); } catch (e) { /* 隐私模式：不记 */ } } };
    const cards = $$('#wishList .wcard'), byId = new Map(cards.map(x => [+x.dataset.id, x]));
    let filter = 'new';
    /* 服务器返回的错误是中文：英文页对照成英文（同电脑版 wishErr） */
    const wErr = m => { if (!EN || !/[\u4e00-\u9fff]/.test(m)) return m; let x;
      if ((x = /^内容最多 (\d+) 字/.exec(m))) return 'Up to ' + x[1] + ' characters.';
      if ((x = /^提交太频繁：每小时最多 (\d+) 条/.exec(m))) return 'Too many submissions: up to ' + x[1] + ' per hour. Please try again later.';
      return /^请写下你的愿望/.test(m) ? t('short') : /^操作太频繁/.test(m) ? 'Too many actions. Please try again later.' : /^没有这条愿望/.test(m) ? 'Wish not found.' : t('fail'); };
    const voted = () => { const v = ls.get('voted', []); $$('.wvote').forEach(b => { if (v.includes(+b.dataset.vote)) { b.disabled = true; b.classList.add('on'); b.textContent = t('voted') + LL('（' + b.dataset.n + '）', ' (' + b.dataset.n + ')'); } }); };
    /* 我提交的、还不在公开列表里的（待公开）：用本机记下的内容显示 */
    const mineCard = m => { const d = document.createElement('div'); d.className = 'wcard';
      d.innerHTML = '<div class="wm"><span class="wid">#' + esc(m.id) + '</span><span>' + esc(!m.nick || m.nick === '匿名用户' ? t('anon') : m.nick) + '</span><span>' + esc(m.date || '') + '</span>' + (m.held ? '<span class="wheld" title="' + esc(t('heldTip')) + '">' + esc(t('held')) + '</span>' : '') + '</div><div class="wtext">' + esc(m.text) + '</div>'; return d; };
    const render = () => {
      const arr = filter === 'mine' ? ls.get('mine', []).slice().sort((a, b) => b.id - a.id).map(m => byId.get(m.id) || mineCard(m))
        : filter === 'done' ? cards.filter(x => x.dataset.s === 'done')
        : filter === 'votes' ? cards.filter(x => x.dataset.s === 'new').sort((a, b) => b.dataset.v - a.dataset.v || b.dataset.id - a.dataset.id) : cards;
      while (wl.firstChild) wl.removeChild(wl.firstChild); arr.forEach(x => wl.appendChild(x));
      const none = $('#wishNone'); none.hidden = arr.length > 0; none.textContent = t('empty.' + filter);
      const fold = $('#wishFold'); if (fold) fold.hidden = filter !== 'new';
    };
    $$('#wishTabs .chip').forEach(b => b.addEventListener('click', () => { filter = b.dataset.f; $$('#wishTabs .chip').forEach(x => x.setAttribute('aria-pressed', String(x === b))); render(); }));
    voted();
    document.addEventListener('click', e => {
      const b = e.target.closest('.wvote'); if (!b || b.disabled) return;
      const id = +b.dataset.vote; b.disabled = true;
      fetch('/api/wish/' + id + '/vote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        .then(r => r.json().catch(() => ({})).then(j => { if (!r.ok || !j.ok) throw new Error(j.error || t('opFail'));
          /* 同一条愿望可能同时在列表和「类似的愿望」提示里：两处的数字一起改，提示照电脑版重算一次 */
          const v = ls.get('voted', []); v.push(id); ls.set('voted', v.slice(-500)); $$('.wvote').forEach(x => { if (+x.dataset.vote === id) x.dataset.n = j.votes; });
          /* 「不做」的愿望在列表里没有 +1 按钮、只写「N 人想要」（提示里可以 +1，同电脑版）：数字照电脑版重画那样跟着变 */
          const c = byId.get(id); if (c) { c.dataset.v = j.votes; if (c.dataset.s !== 'new') { let vs = c.querySelector('.wvotes'); if (!vs) { const a = document.createElement('div'); a.className = 'wact'; vs = document.createElement('span'); vs.className = 'wvotes'; a.appendChild(vs); c.appendChild(a); } vs.textContent = t('votes', { n: j.votes }); } }
          voted();
          if (sim && !sim.hidden) similar(); }))
        .catch(err => { b.disabled = false; toast(wErr(err.message) || t('opFail')); });
    });
    const ta = $('#wishText'), nick = $('#wishNick'), msg = $('#wishMsg'), cnt = $('#wishCnt'), sub = $('#wishSubmit');
    /* 从法规、大事记页点「去许愿」进来：带上来源页（同电脑版 WISH.ctx），可点「不带上」 */
    let fromV = ($('#wishCtx') || { dataset: {} }).dataset.from || '';
    const ctxX = $('#wishCtxX'); if (ctxX) ctxX.addEventListener('click', () => { fromV = ''; $('#wishCtx').remove(); });
    /* 页底「看全部更新记录」：其余的更新记录点了再取 */
    /* 更新记录一次多看 20 条（MO1224 第 8 条）：原来点一下全部 200 多条冒出来，页面长了几十屏 */
    let wlogQ = null;
    const wlogNext = b => { const add = wlogQ.splice(0, 20); $('#wlog').append(...add); MO.fresh(add); if (wlogQ.length) b.textContent = LL('再看 20 条（还有 ' + wlogQ.length + ' 条）', 'Show 20 more (' + wlogQ.length + ' left)'); else MO.gone(b, LL('已显示全部', 'All shown')); };
    const wm = $('#wlogMore'); if (wm) wm.addEventListener('click', () => { if (wlogQ) { wlogNext(wm); return; } wm.disabled = true; fetch('/m/wish-log.json' + LL('', '?lang=en'), { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject(r.status)).then(j => { const tp = document.createElement('template'); tp.innerHTML = j.html || ''; wlogQ = [...tp.content.children]; wm.disabled = false; wlogNext(wm); }).catch(() => { wm.disabled = false; toast(LL('没取到，再点一次试试', 'Could not load. Tap again')); }); });
    const PRE = /^(希望收录|这里有错|推荐信源|希望增加|Please add|Error here|Suggested source|Feature request)\s*[：:]\s*/i;   // 同电脑版 WISH_PRE_RE
    let cat = 'other', busy = false;
    nick.value = ls.get('nick', '') || '';
    const count = () => { cnt.textContent = ta.value.length + ' / 300'; };
    const setCat = k => { cat = k; $$('#wishStarts .chip').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cat === k))); };
    /* 打字时提示相似的愿望（2026-12-02 第三档补，同电脑版 wishGrams / wishSimilar）：中文按两字词、英文按单词比重合度，去掉开头的类型与常用词；
       至少重合 2 个、占比 ≥ 0.35 的列最多 3 条；已完成的、与网站无关的不提示。比的是愿望原文（有机器翻译的取原文），显示的是页面上那一行 */
    const STOP = new Set(['希望', '收录', '增加', '这里', '有错', '推荐', '信源', '可以', '能够', '一下', '一个', '什么', '没有', '网站', '页面', '功能']);
    const grams = s => { const o = new Set(); String(s).replace(PRE, '').toLowerCase().replace(/[a-z0-9][a-z0-9.+-]{1,}/g, w => { o.add(w); return ' '; })
      .replace(/[^一-鿿]+/g, ' ').split(' ').forEach(seg => { for (let i = 0; i < seg.length - 1; i++) o.add(seg.slice(i, i + 2)); }); return o; };
    const origOf = c => { const w = c.querySelector('.wtext'); if (!w) return ''; const d = w.querySelector('.wt > details'); if (!d) return w.textContent; const s = d.querySelector('summary'); return d.textContent.slice(s ? s.textContent.length : 0); };
    const shownOf = c => { const w = c.querySelector('.wtext'), wt = w && w.querySelector('.wt'); return wt ? (wt.firstChild ? wt.firstChild.textContent : '') : (w ? w.textContent : ''); };
    const sim = $('#wishSim'); let simT = 0, simG = null;
    const similar = () => { clearTimeout(simT); simT = setTimeout(() => {
      if (!sim) return;
      const g = [...grams(ta.value)].filter(x => !STOP.has(x));
      if (g.length < 2) { sim.hidden = true; return; }
      if (!simG) simG = cards.filter(c => c.dataset.s !== 'done' && c.dataset.s !== 'offtopic').map(c => [c, grams(origOf(c))]);
      const hits = simG.map(([c, h]) => { const n = g.filter(x => h.has(x)).length; return [c, n / Math.min(g.length, h.size || 1), n]; }).filter(x => x[2] >= 2 && x[1] >= 0.35).sort((a, b) => b[1] - a[1]).slice(0, 3);
      sim.hidden = !hits.length; if (!hits.length) return;
      const v = ls.get('voted', []);
      sim.innerHTML = esc(t('sim')) + '<ul>' + hits.map(([c]) => { const id = +c.dataset.id, on = v.includes(id), n = c.dataset.v || 0;
        return '<li><span>#' + id + ' ' + esc(shownOf(c)) + '</span><button type="button" class="wvote' + (on ? ' on' : '') + '" data-vote="' + id + '" data-n="' + esc(n) + '"' + (on ? ' disabled' : '') + '>' + (on ? esc(t('voted')) : '+1') + LL('（' + esc(n) + '）', ' (' + esc(n) + ')') + '</button></li>'; }).join('') + '</ul>';
    }, 250); };
    $('#wishStarts').addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (!b) return;
      const body = ta.value.replace(PRE, ''), off = b.dataset.cat === cat; ta.value = off ? body : b.dataset.pre + body; setCat(off ? 'other' : b.dataset.cat); count(); similar(); ta.focus(); });
    ta.addEventListener('input', () => { count(); similar(); });
    $('#wishForm').addEventListener('submit', e => {
      e.preventDefault(); if (busy) return;
      const text = ta.value.trim();
      if (text.replace(PRE, '').length < 4) { msg.className = 'wmsg err'; msg.textContent = t('short'); MO.fade(msg, 200); if (!MO.still()) ta.animate([0, -5, 5, -3, 3, 0].map(x => ({ transform: 'translateX(' + x + 'px)' })), { duration: 280, easing: 'ease-out' }); ta.focus(); return; }
      if (cat === 'other') { const b = $$('#wishStarts .chip').find(x => text.startsWith(x.dataset.pre)); if (b) setCat(b.dataset.cat); }   // 手动打的开头也归类
      busy = true; sub.disabled = true; msg.className = 'wmsg'; msg.textContent = t('sending');
      const nk = nick.value.trim();
      fetch('/api/wish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, cat, nick: nk, from: fromV, q: '', website: $('#wishHp').value }) })
        .then(r => r.json().catch(() => ({})).then(j => {
          if (!r.ok || !j.ok) throw new Error(j.error || t('fail'));
          if (j.id) { const mine = ls.get('mine', []); mine.push(Object.assign({ id: j.id, text, cat, nick: nk || '匿名用户', date: new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10), votes: 0, status: 'new' }, j.wish || {}, { held: !!j.held })); ls.set('mine', mine.slice(-200)); }
          ls.set('nick', nk); ta.value = ''; setCat('other'); count(); similar();
          fromV = ''; const cx = $('#wishCtx'); if (cx) cx.remove();   // 同电脑版：提交后不再带来源页
          msg.className = 'wmsg ok'; msg.textContent = t(j.held ? 'okHeld' : 'ok');
          filter = 'mine'; $$('#wishTabs .chip').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.f === 'mine'))); render();
        }))
        .catch(err => { msg.className = 'wmsg err'; msg.textContent = wErr(err.message) || t('fail'); })
        .then(() => { busy = false; sub.disabled = false; });
    });
  }

  /* ---------- 自动更新----------
     iPhone 会把页面留在后台，回来时接着显示旧的。在后台 10 分钟以上再回来，用 HEAD 问一次这一页的版本号（server.js serveMobile），变了就重新载入并停在原来的位置；
     正在搜索、筛选、展开着看时不打断，只在顶部出「有更新」。从主屏幕打开的（iOS）没有刷新按钮，另加下拉刷新；Safari 自己有，不加 */
  if (B.dataset.hv) {
    const KEY = 'aissUp', AWAY = 10 * 60e3, main = $('#main'), vis = e => e.getClientRects().length > 0;
    const OPENS = '#main [aria-expanded="true"],#main details[open],[role="dialog"],#main [aria-pressed="true"]';
    const born = new Set($$(OPENS));   // 打开页面时本来就展开、选中的不算
    let hv = B.dataset.hv, hid = 0, touched = false, asking = false, bar = null, barT = 0, redone = false;
    let leave = 0; document.addEventListener('click', e => { const a = e.target.closest('a[href]'); if (a && !a.target) setTimeout(() => { if (!e.defaultPrevented) leave = Date.now(); }, 0); }, true); addEventListener('beforeunload', () => { leave = Date.now(); });
    const LIVE = '#dynF .chip';   // 这组筛选写在网址里，重新载入不会丢
    main.addEventListener('input', e => { if (e.isTrusted) touched = true; }, true); main.addEventListener('change', e => { if (e.isTrusted) touched = true; }, true);
    main.addEventListener('click', e => { const b = e.isTrusted && e.target.closest('button,summary,[role="button"]'); if (b && !b.closest(LIVE + ',summary,[aria-expanded],[data-copy],[data-poster]')) touched = true; }, true);
    const busy = () => touched || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') || $$(OPENS).some(e => !born.has(e) && !e.matches(LIVE) && vis(e));
    const ask = () => fetch(URL0, { method: 'HEAD', cache: 'no-store' }).then(r => { const v = r.ok && r.headers.get('X-Aiss-V'); if (!v) throw new Error('HTTP ' + r.status); return v; });
    const under = () => Math.round(Math.max(0, ...$$('.top,.subnav').map(e => e.getBoundingClientRect().bottom)) + 10);
    /* 记住看到哪一条（按条目，不按高度：上面多了新条目也不会跑位），重新载入后回到那里；停在页顶的留在页顶看新的 */
    const markOf = e => { const c = e.id ? null : $('[data-copy]', e); return e.id ? '#' + e.id : c ? c.dataset.copy : ''; };
    const marks = () => $$('#main .ev,#main .inc,#main [id]');
    function reload(top) {
      const s = { u: location.pathname + location.search, t: Date.now(), y: top || scrollY < 120 ? 0 : Math.round(scrollY) }, line = under();
      if (s.y) { const a = marks().find(e => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= line - 40 && r.top < innerHeight * .8 && markOf(e); }); if (a) { s.k = markOf(a); s.o = Math.round(a.getBoundingClientRect().top); } }
      try { sessionStorage.setItem(KEY, JSON.stringify(s)); history.scrollRestoration = 'manual'; } catch (e) { /* 存不了：照样重新载入，浏览器自己恢复位置 */ }
      location.reload();
    }
    (function back() {
      let s = null; try { s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); sessionStorage.removeItem(KEY); } catch (e) { /* 读不出 */ }
      if (!s || s.u !== location.pathname + location.search || Date.now() - s.t > 60e3) return;
      redone = true;
      let n = 0, stop = false; const quit = () => { stop = true; }; addEventListener('touchstart', quit, { passive: true, once: true });
      const go = () => {
        if (stop) return; const a = s.k && marks().find(e => markOf(e) === s.k && vis(e));
        if (a) scrollTo(0, scrollY + a.getBoundingClientRect().top - s.o); else if (!n) scrollTo(0, s.y);
        if (s.k && !a && n++ < 12) setTimeout(go, 250);   // 安全动态 40 条以后的稍后才接上
      };
      go(); addEventListener('load', () => { go(); setTimeout(() => { go(); try { history.scrollRestoration = 'auto'; } catch (e) { /* 老浏览器 */ } }, 300); });
      if (!B.dataset.old) toast(LL('已更新到最新', 'Updated'));
    })();
    /* 换成最新的：首页只是内容变了就地换数据，其余重新载入 */
    const swap = (v, top) => (HOME.fresh && v.split('.')[0] === hv.split('.')[0] ? HOME.fresh().then(() => { hv = v; if (top) scrollTo(0, 0); toast(LL('已更新到最新', 'Updated')); }) : Promise.reject()).catch(e => { if (Date.now() - leave < 30e3) return; if (e instanceof TypeError) showBar(v); else reload(top); });   // 正要去别的页（请求被浏览器掐断）：不抢着重开；网络断了：只出「有更新」（SW0102）
    const unbar = () => { clearTimeout(barT); if (bar) { bar.remove(); bar = null; } };
    function showBar(v) {
      unbar(); bar = document.createElement('button'); bar.type = 'button'; bar.className = 'upb'; bar.style.top = under() + 'px'; bar.textContent = LL('有更新，点一下刷新', 'New content. Tap to refresh');
      bar.addEventListener('click', () => { unbar(); swap(v); }); B.appendChild(bar); MO.fade(bar, 200); barT = setTimeout(unbar, 20000);
    }
    const look = again => {
      if (asking) return; asking = true;
      ask().then(v => { if (v !== hv) { if (busy()) showBar(v); else swap(v); } }).catch(() => { if (!again) setTimeout(() => look(true), 4000); }).then(() => { asking = false; });   // 刚回来时网络常常还没接上，过 4 秒再问一次
    };
    /* 网络慢，sw.js 先给了手机里存下的那一页（SW0102）：说一声是什么时候的，再一直问到连上为止；有新的就换。刚整页重开过一次又是旧的，不再自动重开，只出「有更新」 */
    if (B.dataset.old) {
      const o = new Date(+B.dataset.old + 8 * 36e5), n = new Date(Date.now() + 8 * 36e5), hm = o.toISOString().slice(11, 16), day = o.toISOString().slice(0, 10) === n.toISOString().slice(0, 10) ? '' : EN ? o.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + ', ' : +o.toISOString().slice(5, 7) + ' 月 ' + +o.toISOString().slice(8, 10) + ' 日 ';
      toast(LL('网络较慢，先显示 ' + day + hm + ' 的内容', 'Slow connection. Showing the copy from ' + day + hm + ' (Beijing)'), 4500);
      let left = 20; const tell = () => ask().then(v => { left = 0; if (v === hv) return; if (redone || busy()) showBar(v); else swap(v); }).catch(() => { if (--left > 0) setTimeout(tell, 5000); });
      tell();
    }
    const come = () => { const t = hid; hid = 0; if (t && Date.now() - t >= AWAY) look(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hid = hid || Date.now(); else come(); });
    addEventListener('pagehide', () => { hid = hid || Date.now(); }); addEventListener('pageshow', e => { if (e.persisted) come(); });

    if (navigator.standalone === true) {   // 从 iPhone 主屏幕打开
      let y0 = null, x0 = 0, d = 0, run = false, p = null;
      const say = m => { p.lastChild.textContent = m; };
      const at = (n, ease) => { p.classList.toggle('ease', !!ease); p.style.transform = 'translate(-50%,' + n + 'px)'; p.style.opacity = String(Math.min(1, n / 40)); p.firstChild.style.transform = 'rotate(' + n * 4 + 'deg)'; };
      const mk = () => { if (p) return; p = document.createElement('div'); p.className = 'ptr'; p.setAttribute('role', 'status'); p.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 3.5V8h-4.5"/></svg><span></span>'; p.style.top = under() - 44 + 'px'; B.appendChild(p); };
      const off = ms => setTimeout(() => { if (!p) return; const q = p; p = null; q.classList.add('ease'); q.style.opacity = '0'; q.style.transform = 'translate(-50%,0)'; setTimeout(() => q.remove(), 260); run = false; }, ms || 0);
      const inner = e => { for (let x = e; x && x !== B; x = x.parentElement) if (x.scrollTop > 0) return true; return false; };   // 手指在能自己滚动的小框里
      addEventListener('touchstart', e => { y0 = null; d = 0; if (run) return; if (p) off(); if (e.touches.length > 1 || scrollY > 0 || inner(e.target) || e.target.closest('[role="dialog"],input,textarea,select')) return; y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; }, { passive: true });
      addEventListener('touchmove', e => {
        if (y0 == null) return; const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0);
        if (!d && (dx > 10 && dx > dy || dy < -6 || scrollY > 0)) { y0 = null; return; }
        if (!d && dy < 12) return;
        mk(); d = Math.max(1, Math.min(76, (dy - 12) * .5)); at(d); say(d >= 52 ? LL('松手刷新', 'Release to refresh') : LL('下拉刷新', 'Pull to refresh'));
      }, { passive: true });
      const end = e => {
        if (y0 == null || !p) { y0 = null; return; } y0 = null;
        if (e.type === 'touchcancel' || d < 52) { off(); return; }
        run = true; p.classList.add('run'); at(56, true); say(LL('正在刷新…', 'Refreshing…'));
        ask().then(v => { if (v === hv) { p.classList.remove('run'); say(LL('已是最新', 'Up to date')); off(900); } else { unbar(); return swap(v, true).then(() => off()); } })
          .catch(() => { p.classList.remove('run'); say(LL('没连上，稍后再试', 'No connection. Try again later')); off(1600); });
      };
      addEventListener('touchend', end, { passive: true }); addEventListener('touchcancel', end, { passive: true });
    }
  }

  /* ---------- 网络慢时先看存下的那一页（SW0102，见 /sw.js）：页面载完、空下来再装；刚装上时这一页还没经过它，从浏览器缓存里拿一份存下，不再问服务器 ---------- */
  if ('serviceWorker' in navigator && window.isSecureContext && window.caches) addEventListener('load', () => setTimeout(() => {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(() => {
      if (had || !B.dataset.hv || /[?&](m|staff)=/.test(URL0)) return;
      return fetch(URL0, { cache: 'force-cache', headers: { 'X-Aiss-Pre': '2' } }).then(r => { const v = r.ok && !r.redirected && r.headers.get('X-Aiss-V'); if (!v) return; const h = new Headers(r.headers); h.set('X-Aiss-At', String(Date.now())); ['Content-Encoding', 'Content-Length'].forEach(n => h.delete(n)); return r.blob().then(b => caches.open('aiss-pages-1').then(c => c.put(URL0, new Response(b, { headers: h })))); });
    }).catch(() => { /* 装不上（无痕窗口、存满）：和以前一样等网络 */ });
  }, 1500));

  /* ---------- 打开速度（同电脑版格式，见 ev.js t=perf）：程序代码是否重新下载看 /m/m.js；今日看点由服务器写进页面，时刻在页面里记下 ---------- */
  (function () {
    try {
      if (!window.performance || !performance.getEntriesByType || !window.PerformanceObserver) return;
      let lcp = 0, sent = false;
      try { new PerformanceObserver(l => { const es = l.getEntries(); if (es.length) lcp = es[es.length - 1].startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) { /* 不支持 */ }
      const k = (location.pathname.split('/')[1] || 'list').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'list';
      const send = () => {
        if (sent) return; const n = performance.getEntriesByType('navigation')[0]; if (!n || !n.domInteractive) return; sent = true;
        const f = performance.getEntriesByName('first-contentful-paint')[0], c = x => Math.max(0, Math.min(99999, Math.round(x || 0)));
        const dev = /Mobi|Android|iPhone|iPad|iPod|HarmonyOS|OpenHarmony|Windows Phone/i.test(navigator.userAgent) ? 'm' : 'd';
        const app = performance.getEntriesByType('resource').find(e => /\/m\/m\.js/.test(e.name));
        const cold = app && typeof app.transferSize === 'number' && (app.transferSize > 0 || app.decodedBodySize > 0) ? (app.transferSize > 1024 ? 1 : 0) : -1;
        ev('perf', k, [dev, c(n.responseStart), c(f && f.startTime), c(lcp), c(n.domInteractive)].concat(cold < 0 ? [] : [cold, c(window.AISS_HL_T)]).join('.'));
      };
      addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') send(); });
      addEventListener('pagehide', send);
      setTimeout(send, 20000);
    } catch (e) { /* 统计不影响页面 */ }
  })();
})();
