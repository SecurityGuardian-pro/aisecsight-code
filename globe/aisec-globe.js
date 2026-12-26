/*!
 * AISecSight · 3D globe map module
 * Real-colour rotatable Earth with law cards pinned to countries, US states and cities.
 * Framework-free. Needs d3 (d3-geo is enough) and topojson-client, passed in or on window.
 *
 *   const globe = AISecGlobe.mount(el, { regions, places, laws, intl, assets, ... });
 *   globe.focusRegion('CN'); globe.focusPlace('us-ny'); globe.setCards(false); globe.destroy();
 *
 * See README.md for every option and the data shape.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AISecGlobe = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var GROUPS = ['cn', 'us', 'eu', 'apac', 'other', 'intl'];
  var GROUP_NAMES = { cn: '中国', us: '美国', eu: '欧盟', apac: '亚太', other: '其他国家', intl: '国际' };
  var CARD_W = 196, GAP = 10, SPIN_DEG_PER_MS = 0.006, TILT = -24;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function rgba(hex, a) {
    var h = String(hex).trim().replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    var n = parseInt(h.slice(0, 6), 16);
    if (isNaN(n)) return 'rgba(128,128,128,' + a + ')';
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function hexRGB(hex) { var h = String(hex).trim().replace('#', ''); if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join(''); var n = parseInt(h.slice(0, 6), 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function getJSON(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }); }

  function mount(container, opt) {
    opt = opt || {};
    var d3 = opt.d3 || window.d3, topo = opt.topojson || window.topojson;
    if (!d3 || !d3.geoOrthographic) throw new Error('AISecGlobe: d3 (d3-geo) is required');
    if (!topo || !topo.feature) throw new Error('AISecGlobe: topojson-client is required');
    var assets = opt.assets || {};
    var height = opt.height || 640;
    var destroyed = false, raf = 0, cleanups = [];
    function on(t, ev, fn, o) { t.addEventListener(ev, fn, o); cleanups.push(function () { t.removeEventListener(ev, fn, o); }); }

    /* ---------- data ---------- */
    var regions = opt.regions || [], places = opt.places || [], laws = opt.laws || [];
    var intlInfo = opt.intl || { name: '国际', total: 0 };
    var groupNames = Object.assign({}, GROUP_NAMES, opt.groupNames || {});
    /* 界面文字可由宿主替换（opt.text，2026-11-28 网站英文版）；{n}、{t} 是数字与标题 */
    var tx = opt.text || {};
    function T(k, zh, v) { var s = tx[k] || zh; return v ? s.replace(/\{(\w+)\}/g, function (_, x) { return v[x] == null ? '' : v[x]; }) : s; }
    var regionById = {}; regions.forEach(function (r) { regionById[r.id] = r; });
    regionById.INTL = { id: 'INTL', name: intlInfo.name || '国际', group: 'intl', total: intlInfo.total || 0 };
    var placeById = {}; places.forEach(function (p) { placeById[p.id] = p; });
    var lawById = {}, lawsByRegion = {}, lawsByPlace = {};
    laws.forEach(function (l) {
      lawById[l.id] = l;
      var rid = l.region || 'INTL', pid = l.place || (rid === 'INTL' ? '__intl' : null);
      (lawsByRegion[rid] = lawsByRegion[rid] || []).push(l);
      if (pid) (lawsByPlace[pid] = lawsByPlace[pid] || []).push(l);
    });
    places.forEach(function (p) { if (p.state && regionById[p.region]) regionById[p.region].hasStates = true; });
    function groupOfRegion(rid) { return (regionById[rid] || {}).group || 'other'; }
    function placeLabel(l) {
      var r = regionById[l.region || 'INTL'] || { name: '' }, p = l.place && placeById[l.place];
      if (!p || p.name === r.name || p.national) return r.name;
      return r.name + ' · ' + p.name;
    }

    /* ---------- DOM ---------- */
    container.innerHTML = '';
    var rootEl = document.createElement('div');
    rootEl.className = 'aisg-root';
    if (opt.theme) rootEl.dataset.theme = opt.theme;
    rootEl.style.height = height + 'px';
    rootEl.innerHTML =
      '<canvas role="img" aria-label="' + esc(opt.ariaLabel || '可左右拖动旋转的地球，标出已收录 AI 安全法规的国家、州和城市') + '"></canvas>' +
      '<svg class="aisg-leaders" aria-hidden="true"><defs></defs><g></g></svg>' +
      '<div class="aisg-callouts"></div><div class="aisg-tip"></div>' +
      (opt.legend ? '<div class="aisg-legend"></div>' : '') +
      (opt.hint !== false ? '<div class="aisg-hint">' + esc(opt.hint || '左右拖动旋转 · 点叠卡下沿展开') + '</div>' : '') +
      (opt.controls !== false ? '<div class="aisg-ctrls"><button type="button" class="aisg-ctrl" data-c="spin" aria-pressed="true">' + esc(T('spinOn', '自转 开')) + '</button>' +
        '<button type="button" class="aisg-ctrl" data-c="cards" aria-pressed="true">' + esc(T('cardsOn', '卡片 开')) + '</button><button type="button" class="aisg-ctrl" data-c="reset">' + esc(T('reset', '复位')) + '</button></div>' : '');
    container.appendChild(rootEl);
    var canvas = rootEl.querySelector('canvas'), ctx = canvas.getContext('2d');
    var svg = rootEl.querySelector('svg'), defs = svg.querySelector('defs'), leaderG = svg.querySelector('g');
    var layer = rootEl.querySelector('.aisg-callouts'), tip = rootEl.querySelector('.aisg-tip');

    /* ---------- colours from CSS variables ---------- */
    var C = {};
    function readColors() {
      var cs = getComputedStyle(rootEl);
      ['ocean', 'land', 'atmosphere', 'cn', 'us', 'eu', 'apac', 'other', 'intl'].forEach(function (k) {
        C[k] = cs.getPropertyValue('--aisg-' + k).trim() || '#888888';
      });
      defs.innerHTML = GROUPS.map(function (g) {
        return '<marker id="aisg-arr-' + g + '-' + uid + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + C[g] + '"/></marker>';
      }).join('');
      texKey = '';
    }
    var uid = Math.random().toString(36).slice(2, 8);

    /* ---------- geometry state ---------- */
    var compact = false, W = 0, H = 0, R = 0, cx = 0, cy = 0, dpr = 1, colL = 0, colR = 0, colTop = 0, colBot = 0;
    var proj = d3.geoOrthographic().clipAngle(90).precision(0.4), path = d3.geoPath(proj, ctx);
    var graticule = d3.geoGraticule10(), sphere = { type: 'Sphere' };
    var countries = [], regionFeatures = {}, stateFeature = {}, stateMesh = null;
    var HOME = [opt.homeLongitude != null ? -opt.homeLongitude : -60, opt.tilt != null ? -opt.tilt : TILT, 0];
    var rot = HOME.slice();

    /* ---------- Earth texture, sampled per pixel by inverse orthographic projection ---------- */
    var TEX = null, TW = 0, TH = 0, texKey = '';
    var buf = document.createElement('canvas'), bctx = buf.getContext('2d');
    /* AISecSight 改（2026-12-26 PF1226）：原来按 1 倍像素画地球再放大，高清屏上发糊；现在按屏幕像素画（最高 2 倍），贴图取相邻 4 点平均。
       地轴倾角不变，转动只改经度，所以每个像素对应的贴图行、经度差、明暗、雾色都先算好，每帧只查表。连续几帧画得慢（> 13ms）就降低倍数 */
    var bImg = null, bN = 0, bCnt = 0, bK, bRow, bFy, bU, bM, bHz, bTilt = null, bQ = 2, bSlow = 0;
    function prepBuffer() {
      bN = Math.max(2, Math.round(2 * R * Math.min(dpr, bQ)));
      buf.width = buf.height = bN; bImg = bctx.createImageData(bN, bN); bTilt = null; texKey = '';
    }
    function prepTable() {
      bTilt = rot[1];
      var n = bN * bN, phi0 = -rot[1] * Math.PI / 180, sp = Math.sin(phi0), cp = Math.cos(phi0), hz = hexRGB(C.atmosphere), d = bImg.data;
      bK = new Uint32Array(n); bRow = new Uint32Array(n); bFy = new Float32Array(n); bU = new Float32Array(n); bM = new Float32Array(n); bHz = new Float32Array(n * 3); bCnt = 0;
      var L = [-0.42, 0.48, 0.77], ll = Math.hypot(L[0], L[1], L[2]); L = L.map(function (v) { return v / ll; });
      for (var j = 0; j < bN; j++) for (var i = 0; i < bN; i++) {
        var x = (i + .5) / bN * 2 - 1, y = 1 - (j + .5) / bN * 2, rr = x * x + y * y;
        if (rr > 1) continue;
        var z = Math.sqrt(1 - rr), h = Math.pow(1 - z, 2.2) * 0.55, c = bCnt++, o = (j * bN + i) * 4;
        var v = Math.max(0, Math.min(TH - 1.001, (0.5 - Math.asin(Math.max(-1, Math.min(1, z * sp + y * cp))) / Math.PI) * TH - .5)), r0 = v | 0;
        bK[c] = o; bRow[c] = r0 * TW; bFy[c] = v - r0;
        bU[c] = Math.atan2(x, z * cp - y * sp) / (2 * Math.PI);
        bM[c] = (0.42 + 0.78 * Math.max(0, x * L[0] + y * L[1] + z * L[2])) * (1 - h);
        bHz[c * 3] = hz[0] * h; bHz[c * 3 + 1] = hz[1] * h; bHz[c * 3 + 2] = hz[2] * h;
        d[o + 3] = 255;
      }
    }
    function renderTexture() {
      var key = rot[0].toFixed(2) + ',' + rot[1].toFixed(2) + ',' + bN;
      if (key === texKey) return;
      if (bTilt !== rot[1] || texKey === '') prepTable();
      texKey = key;
      var t0 = performance.now(), d = bImg.data, T = TEX, w = TW, u0 = -rot[0] / 360 + .5; u0 = u0 - Math.floor(u0) + 1;
      for (var c = 0; c < bCnt; c++) {
        var u = bU[c] + u0, fx = (u - (u | 0)) * w - .5; if (fx < 0) fx += w;
        var x0 = fx | 0, x1 = x0 + 1 === w ? 0 : x0 + 1, ax = fx - x0, ay = bFy[c], r0 = bRow[c], r1 = r0 + w;
        var a = (r0 + x0) * 4, b = (r0 + x1) * 4, e = (r1 + x0) * 4, f = (r1 + x1) * 4, m = bM[c];
        var wd = ax * ay * m, wc = ay * m - wd, wb = ax * m - wd, wa = m - wb - wc - wd, o = bK[c], q = c * 3;
        d[o] = T[a] * wa + T[b] * wb + T[e] * wc + T[f] * wd + bHz[q];
        d[o + 1] = T[a + 1] * wa + T[b + 1] * wb + T[e + 1] * wc + T[f + 1] * wd + bHz[q + 1];
        d[o + 2] = T[a + 2] * wa + T[b + 2] * wb + T[e + 2] * wc + T[f + 2] * wd + bHz[q + 2];
      }
      bctx.putImageData(bImg, 0, 0);
      bSlow = performance.now() - t0 > 13 ? bSlow + 1 : Math.max(0, bSlow - 1);
      if (bSlow > 12 && bQ > 1) { bQ = Math.max(1, bQ - .5); bSlow = 0; prepBuffer(); prepTable(); renderTexture(); }
    }

    function layout() {
      var w0 = rootEl.getBoundingClientRect().width, h0 = w0 < (opt.compactBelow || 860) ? Math.min(height, Math.round(w0 + 70)) : height;
      if (rootEl.style.height !== h0 + 'px') rootEl.style.height = h0 + 'px';
      var rect = rootEl.getBoundingClientRect();
      W = rect.width; H = rect.height; dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      var padTop = opt.paddingTop != null ? opt.paddingTop : 20, padBot = (opt.controls === false && opt.hint === false && !opt.legend) ? 20 : 56;
      compact = W < (opt.compactBelow || 860);   // too narrow for two card columns: pins only
      rootEl.classList.toggle('is-compact', compact);
      // cards and globe never overlap the bottom bar (legend / hint / buttons): measured, so wrapped text pushes them up
      var barTop = H - 20;
      rootEl.querySelectorAll('.aisg-ctrls, .aisg-hint, .aisg-legend').forEach(function (el) {
        if (el.offsetParent !== null) barTop = Math.min(barTop, el.getBoundingClientRect().top - rect.top);
      });
      padBot = Math.max(padBot, Math.round(H - barTop + 8));
      R = compact ? Math.max(80, Math.min((H - padTop - padBot) / 2 - 10, W / 2 - 24))
                  : Math.max(80, Math.min((H - padTop - padBot) / 2 - 18, (W - 2 * (CARD_W + 110)) / 2));
      rootEl.classList.toggle('is-compact', compact);
      cx = W / 2; cy = padTop + (H - padTop - padBot) / 2;
      colL = Math.max(12, cx - R - 96 - CARD_W); colR = Math.min(W - CARD_W - 12, cx + R + 96);
      colTop = padTop; colBot = Math.min(H - padBot, Math.round(barTop - 14));
      layer.style.setProperty('--aisg-open-max', Math.max(160, colBot - colTop - 52) + 'px');
      prepBuffer();
      callouts.forEach(function (o) { o.fullH = 0; });
    }

    /* ---------- interaction state ---------- */
    var spin = opt.autoRotate !== false, showCards = true, dragging = false, hoverPause = 0, resumeAt = 0;
    var anim = null, activeRegion = null, hoverRegion = null, hoverPlace = null, openCallout = null;

    /* ---------- callouts ---------- */
    function cardHTML(l, n, k) {
      return '<button class="aisg-card" type="button" data-law="' + esc(l.id) + '"' + (k != null ? ' style="--k:' + k + '"' : '') + '>' +
        '<span class="aisg-card__place"><span class="aisg-dot"></span><span>' + esc(placeLabel(l)) + '</span>' +
        (n > 1 ? '<span class="aisg-card__n">' + esc(T('n', '{n} 部', { n: n })) + '</span>' : (l.rank ? '<span class="aisg-chip aisg-chip--rank" style="height:18px">No.' + l.rank + '</span>' : '')) + '</span>' +
        '<span class="aisg-card__title">' + esc(l.name) + '</span>' +
        '<span class="aisg-card__meta"><span class="aisg-chip aisg-chip--' + esc(l.tone || 'draft') + '" title="' + esc(l.status) + '">' + esc(l.status) + '</span>' +
        (l.date ? '<span class="aisg-card__date">' + esc(l.date) + '</span>' : '') + '</span></button>';
    }
    var callouts = [];
    function makeCallout(place, list, group, title, fixed) {
      var el = document.createElement('div');
      el.className = 'aisg-callout'; el.dataset.region = group; el.style.opacity = 0;
      var n = list.length, depth = Math.min(n - 1, 2);
      el.innerHTML =
        '<div class="aisg-stack" data-depth="' + depth + '">' +
          (depth >= 2 ? '<span class="aisg-layer"></span>' : '') + (depth >= 1 ? '<span class="aisg-layer"></span>' : '') +
          cardHTML(list[0], n) +
          (n > 1 ? '<button class="aisg-fold" type="button" aria-expanded="false" aria-label="' + esc(T('foldAria', '展开{t}全部 {n} 部', { t: title, n: n })) + '"><span>' + esc(T('fold', '展开 {n} 部 ▾', { n: n })) + '</span></button>' : '') +
        '</div>' +
        (n > 1 ? '<div class="aisg-open"><div class="aisg-open__head"><span class="aisg-dot"></span><span>' + esc(title) + ' · ' + esc(T('n', '{n} 部', { n: n })) + '</span>' +
          '<button class="aisg-close" type="button">' + esc(T('close', '收起 ▴')) + '</button></div><div class="aisg-open__list">' +
          list.map(function (l, k) { return cardHTML(l, 0, k); }).join('') + '</div></div>' : '') +
        '<button class="aisg-pill" type="button"><span class="aisg-dot"></span>' + esc(place.name) + (n > 1 ? '<b>' + n + '</b>' : '') + '</button>';
      layer.appendChild(el);
      var lp = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      lp.setAttribute('fill', 'none'); lp.setAttribute('stroke-width', '1.5'); lp.setAttribute('marker-end', 'url(#aisg-arr-' + group + '-' + uid + ')');
      if (fixed) lp.setAttribute('stroke-dasharray', '3 4');
      var dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); dot.setAttribute('r', '3');
      leaderG.appendChild(lp); leaderG.appendChild(dot);
      var o = { place: place, list: list, n: n, group: group, el: el, path: lp, dot: dot, y: null, side: fixed ? 'left' : null, mode: 'full', vis: 0, h: 0, fullH: 0, fixed: !!fixed };
      if (fixed) el.dataset.side = 'left';
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (t.closest('.aisg-fold')) return setOpen(o);
        if (t.closest('.aisg-close')) return setOpen(null);
        if (t.closest('.aisg-pill')) return n > 1 ? setOpen(o) : openLaw(list[0].id, t.closest('.aisg-pill'));
        var card = t.closest('[data-law]'); if (card) openLaw(card.dataset.law, card);
      });
      el.addEventListener('mouseenter', function () { hoverPause++; hoverPlace = place.id; });
      el.addEventListener('mouseleave', function () { hoverPause = Math.max(0, hoverPause - 1); hoverPlace = null; resumeAt = performance.now() + 600; });
      return o;
    }
    places.forEach(function (p) {
      var list = lawsByPlace[p.id] || []; if (!list.length) return;
      var r = regionById[p.region] || { name: '', group: 'other' };
      callouts.push(makeCallout(p, list, r.group, r.name + (p.national || p.name === r.name ? '' : ' · ' + p.name)));
    });
    var intl = (lawsByPlace.__intl || []).length ? makeCallout({ id: '__intl', name: regionById.INTL.name, region: 'INTL' }, lawsByPlace.__intl, 'intl', regionById.INTL.name + T('intlSuffix', ' · 不属于单一国家'), true) : null;
    var all = intl ? callouts.concat(intl) : callouts;

    function setOpen(o) {
      if (openCallout && openCallout !== o) openCallout.el.classList.remove('is-open');
      openCallout = o;
      layer.classList.toggle('is-dim', !!o);
      if (o) { o.el.classList.add('is-open'); var c = o.el.querySelector('.aisg-close'); if (c) c.focus({ preventScroll: true }); }
      all.forEach(function (c) { var b = c.el.querySelector('.aisg-fold'); if (b) b.setAttribute('aria-expanded', String(c === o)); });
    }
    on(document, 'pointerdown', function (e) {
      if (openCallout && !openCallout.el.contains(e.target) && !(modal && modal.contains(e.target))) setOpen(null);
    });

    /* ---------- detail (built-in "click to enlarge") ---------- */
    var modal = null, lastSource = null;
    function openLaw(id, src) {
      var l = lawById[id]; if (!l) return;
      if (opt.onOpenLaw && opt.onOpenLaw(l, src) === true) return;   // host handled it
      showDetail(l, src);
    }
    function detailHTML(l) {
      var r = regionById[l.region || 'INTL'] || { name: '', total: 0 };
      var dateLabel = l.tone === 'live' ? '生效 / 施行' : l.tone === 'soon' ? '发布 / 生效' : '最新进展';
      var sib = (lawsByPlace[l.place || '__intl'] || []).filter(function (x) { return x.id !== l.id; });
      if (sib.length < 3) sib = sib.concat((lawsByRegion[l.region || 'INTL'] || []).filter(function (x) { return x.id !== l.id && sib.indexOf(x) < 0; })).slice(0, 6);
      var href = opt.detailHref ? opt.detailHref(l) : l.url;
      return '<span class="aisg-detail__band"></span><button class="aisg-x" type="button" data-close aria-label="关闭">×</button>' +
        '<div class="aisg-detail__juris"><span class="aisg-dot"></span>' + esc(placeLabel(l)) + (r.total ? ' · 该法域共 ' + r.total + ' 部' : '') + '</div>' +
        '<h2 class="aisg-detail__title">' + esc(l.name) + '</h2>' +
        (l.en ? '<p class="aisg-detail__en">' + esc(l.en) + '</p>' : '') +
        '<div class="aisg-detail__chips">' + (l.rank ? '<span class="aisg-chip aisg-chip--rank">十大 No.' + l.rank + '</span>' : '') +
        (l.type ? '<span class="aisg-chip">' + esc(l.type) + '</span>' : '') + '<span class="aisg-chip aisg-chip--' + esc(l.tone || 'draft') + '">' + esc(l.status) + '</span></div>' +
        (l.summary ? '<p class="aisg-detail__summary">' + esc(l.summary) + '</p>' : '') +
        '<h3 class="aisg-detail__h">关键日期</h3><ul class="aisg-detail__dates">' +
        (l.date ? '<li><time>' + esc(l.date) + '</time><span>' + dateLabel + '</span></li>' : '') +
        (l.checked ? '<li><time>' + esc(l.checked) + '</time><span>最近核对</span></li>' : '') + '</ul>' +
        (l.related || l.qa ? '<div class="aisg-detail__stats"><span><b>' + (l.related || 0) + '</b>关联法规</span><span><b>' + (l.qa || 0) + '</b>合规问答</span></div>' : '') +
        '<div class="aisg-detail__actions">' +
          (href ? '<a class="aisg-btn aisg-btn--primary" href="' + esc(href) + '">查看详情 ›</a>' : '') +
          (l.source ? '<a class="aisg-btn" href="' + esc(l.source) + '" target="_blank" rel="noopener">官方原文 ↗</a>' : '') +
          (l.place ? '<button class="aisg-btn aisg-btn--ghost" type="button" data-goto="' + esc(l.place) + '">在地球上定位 ›</button>' : '') + '</div>' +
        (sib.length ? '<h3 class="aisg-detail__h" style="margin-top:20px">同地区</h3><div class="aisg-detail__sib">' +
          sib.map(function (s) { return '<button class="aisg-chip" type="button" data-law="' + esc(s.id) + '">' + esc(s.name.length > 22 ? s.name.slice(0, 21) + '…' : s.name) + '</button>'; }).join('') + '</div>' : '');
    }
    function showDetail(l, src) {
      closeDetail(true);
      lastSource = src;
      modal = document.createElement('div');
      modal.className = 'aisg-modal';
      var themed = rootEl.closest('[data-theme]'), theme = themed && themed.dataset.theme;
      if (theme) modal.dataset.theme = theme;
      modal.innerHTML = '<div class="aisg-modal__scrim" data-close></div><article class="aisg-detail" role="dialog" aria-modal="true"></article>';
      var panel = modal.querySelector('.aisg-detail');
      panel.dataset.region = groupOfRegion(l.region || 'INTL'); panel.innerHTML = detailHTML(l);
      document.body.appendChild(modal);
      hoverPause++;
      if (src && panel.animate) {
        var from = src.getBoundingClientRect(), to = panel.getBoundingClientRect();
        panel.animate([
          { transformOrigin: 'top left', transform: 'translate(' + (from.left - to.left) + 'px,' + (from.top - to.top) + 'px) scale(' + (from.width / to.width) + ',' + (from.height / to.height) + ')', opacity: .4 },
          { transformOrigin: 'top left', transform: 'none', opacity: 1 }
        ], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      panel.querySelector('[data-close]').focus({ preventScroll: true });
      modal.addEventListener('click', function (e) {
        if (e.target.closest('[data-close]')) return closeDetail();
        var c = e.target.closest('[data-law]');
        if (c) { var n = lawById[c.dataset.law]; panel.dataset.region = groupOfRegion(n.region || 'INTL'); panel.innerHTML = detailHTML(n); return; }
        var g = e.target.closest('[data-goto]');
        if (g) { closeDetail(); setOpen(null); api.focusPlace(g.dataset.goto); rootEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      });
    }
    function closeDetail(silent) {
      if (!modal) return false;
      modal.remove(); modal = null;
      hoverPause = Math.max(0, hoverPause - 1); resumeAt = performance.now() + 800;
      if (!silent && lastSource && document.contains(lastSource)) lastSource.focus({ preventScroll: true });
      return true;
    }
    on(document, 'keydown', function (e) { if (e.key === 'Escape') { if (!closeDetail()) setOpen(null); } });

    /* ---------- globe pointer interaction (horizontal rotation only) ---------- */
    var down = null;
    function center() { return [-rot[0], -rot[1]]; }
    function pinR(n) { return n > 1 ? 7 + 1.7 * Math.sqrt(n) : 5; }
    function placeAt(x, y) {
      var c = center(), best = null, bd = 1e9;
      places.forEach(function (p) {
        var n = (lawsByPlace[p.id] || []).length; if (!n || d3.geoDistance(p.at, c) > Math.PI / 2 - .05) return;
        var q = proj(p.at), d = Math.hypot(q[0] - x, q[1] - y);
        if (d < pinR(n) + 5 && d < bd) { bd = d; best = p; }
      });
      return best;
    }
    function regionAt(x, y) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > R * R) return null;
      var ll = proj.invert([x, y]); if (!ll) return null;
      for (var id in regionFeatures) { var fs = regionFeatures[id]; for (var i = 0; i < fs.length; i++) if (d3.geoContains(fs[i], ll)) return id; }
      return null;
    }
    function local(e) { var b = rootEl.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
    on(canvas, 'pointerdown', function (e) { down = { x: e.clientX, y: e.clientY, rot0: rot[0], moved: false, id: e.pointerId }; anim = null; });
    on(canvas, 'pointermove', function (e) {
      var m = local(e);
      if (down) {
        var dx = e.clientX - down.x;
        if (!down.moved && Math.abs(dx) > 4) { down.moved = true; dragging = true; canvas.classList.add('is-dragging'); try { canvas.setPointerCapture(down.id); } catch (er) {} }
        if (down.moved) rot[0] = down.rot0 + dx * (90 / R);
        return;
      }
      var hp = placeAt(m[0], m[1]), hit = hp ? hp.region : regionAt(m[0], m[1]);
      hoverPlace = hp ? hp.id : null; hoverRegion = hit;
      canvas.style.cursor = hit ? 'pointer' : '';
      if (hp) { var r = regionById[hp.region] || { name: '' }; tip.textContent = r.name + (hp.national || hp.name === r.name ? '' : ' · ' + hp.name) + ' · ' + T('n', '{n} 部', { n: (lawsByPlace[hp.id] || []).length }); }
      else if (hit) { var rr = regionById[hit]; tip.textContent = rr.name + (rr.total ? T('total', ' · 共 {n} 部', { n: rr.total }) : ''); }
      if (hit) { tip.style.left = m[0] + 'px'; tip.style.top = m[1] + 'px'; tip.classList.add('on'); } else tip.classList.remove('on');
    });
    on(canvas, 'pointerleave', function () { tip.classList.remove('on'); if (!down) { hoverRegion = null; hoverPlace = null; } });
    function endDrag(e) {
      if (!down) return;
      if (!down.moved && e.type === 'pointerup') {
        var m = local(e), hp = placeAt(m[0], m[1]);
        if (hp) {
          var o = callouts.filter(function (c) { return c.place === hp; })[0];
          if (o && o.n > 1 && !compact) setOpen(o); else if (o) openLaw(o.list[0].id, compact ? null : o.el.querySelector('.aisg-card'));
          activeRegion = hp.region;
        } else {
          var hit = regionAt(m[0], m[1]);
          if (hit) { api.focusRegion(hit); if (opt.onRegionClick) opt.onRegionClick(hit, regionById[hit]); }
          else activeRegion = null;
        }
      }
      down = null; dragging = false; canvas.classList.remove('is-dragging');
      resumeAt = performance.now() + 2500;
    }
    on(canvas, 'pointerup', endDrag); on(canvas, 'pointercancel', endDrag);

    function rotateTo(lon, ms) {
      var from = rot[0], target = -lon + 28, dl = ((target - from) % 360 + 540) % 360 - 180;
      anim = { from: from, to: from + dl, t0: performance.now(), ms: ms || 1000 };
    }

    /* ---------- controls / legend ---------- */
    var ctrls = rootEl.querySelector('.aisg-ctrls');
    function syncCtrls() {
      if (!ctrls) return;
      var s = ctrls.querySelector('[data-c="spin"]'), c = ctrls.querySelector('[data-c="cards"]');
      s.setAttribute('aria-pressed', String(spin)); s.textContent = spin ? T('spinOn', '自转 开') : T('spinOff', '自转 关');
      c.setAttribute('aria-pressed', String(showCards)); c.textContent = showCards ? T('cardsOn', '卡片 开') : T('cardsOff', '卡片 关');
    }
    if (ctrls) ctrls.addEventListener('click', function (e) {
      var b = e.target.closest('[data-c]'); if (!b) return;
      if (b.dataset.c === 'spin') spin = !spin;
      if (b.dataset.c === 'cards') api.setCards(!showCards);
      if (b.dataset.c === 'reset') api.reset();
      syncCtrls();
    });
    var legend = rootEl.querySelector('.aisg-legend');
    if (legend) {
      var totals = {}; regions.forEach(function (r) { totals[r.group] = (totals[r.group] || 0) + (r.total || 0); }); totals.intl = regionById.INTL.total;
      legend.innerHTML = GROUPS.map(function (g) { return '<button type="button" data-region="' + g + '" data-g="' + g + '"><span class="aisg-dot"></span>' + groupNames[g] + (totals[g] ? ' ' + totals[g] : '') + '</button>'; }).join('');
      legend.addEventListener('click', function (e) {
        var b = e.target.closest('[data-g]'); if (!b) return;
        var first = regions.filter(function (r) { return r.group === b.dataset.g; }).sort(function (a, c) { return (c.total || 0) - (a.total || 0); })[0];
        if (first) api.focusRegion(first.id);
        if (opt.onGroupClick) opt.onGroupClick(b.dataset.g);
      });
    }

    /* ---------- drawing ---------- */
    var INTL_T = Math.PI * 0.86;
    function orbitPt(t) {
      var ORX = R * 1.2, ORY = R * .26, TL = -0.32, x = Math.cos(t) * ORX, y = Math.sin(t) * ORY;
      return [cx + x * Math.cos(TL) - y * Math.sin(TL), cy + x * Math.sin(TL) + y * Math.cos(TL) + R * .5];
    }
    function drawOrbit(front) {
      if (!intl) return;
      ctx.save(); ctx.beginPath();
      for (var i = 0; i <= 96; i++) { var p = orbitPt((front ? 0 : Math.PI) + Math.PI * i / 96); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }
      ctx.setLineDash([3, 5]); ctx.strokeStyle = rgba(C.intl, front ? .85 : .35); ctx.lineWidth = 1.4; ctx.stroke(); ctx.setLineDash([]);
      if (front) {
        var sp = orbitPt(INTL_T);
        ctx.beginPath(); ctx.arc(sp[0], sp[1], 9, 0, 7); ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.beginPath(); ctx.arc(sp[0], sp[1], 6.5, 0, 7); ctx.fillStyle = C.intl; ctx.fill();
      }
      ctx.restore();
    }
    function draw(now) {
      proj.scale(R).translate([cx, cy]).rotate(rot);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);

      var g = ctx.createRadialGradient(cx, cy, R * .9, cx, cy, R * 1.32);
      g.addColorStop(0, rgba(C.atmosphere, .45)); g.addColorStop(.3, rgba(C.atmosphere, .14)); g.addColorStop(1, rgba(C.atmosphere, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.32, 0, 7); ctx.fill();
      var sy = cy + R * 1.02, sh = ctx.createRadialGradient(cx, sy, R * .1, cx, sy, R * .95);
      sh.addColorStop(0, 'rgba(20,50,40,0.16)'); sh.addColorStop(1, 'rgba(20,50,40,0)');
      ctx.save(); ctx.translate(cx, sy); ctx.scale(1, .16); ctx.translate(-cx, -sy); ctx.fillStyle = sh; ctx.beginPath(); ctx.arc(cx, sy, R * .95, 0, 7); ctx.fill(); ctx.restore();

      drawOrbit(false);
      if (TEX) { renderTexture(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(buf, cx - R, cy - R, 2 * R, 2 * R); }
      else { ctx.fillStyle = C.ocean; ctx.beginPath(); path(sphere); ctx.fill(); ctx.beginPath(); countries.forEach(function (f) { path(f); }); ctx.fillStyle = C.land; ctx.fill(); }
      ctx.beginPath(); path(graticule); ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = .6; ctx.stroke();

      regions.forEach(function (r) {
        var fs = regionFeatures[r.id]; if (!fs) return;
        var col = C[r.group] || C.other, hot = r.id === hoverRegion || r.id === activeRegion;
        ctx.beginPath(); fs.forEach(function (f) { path(f); });
        ctx.save(); ctx.fillStyle = rgba(col, hot ? .32 : (r.hasStates ? .1 : .2)); ctx.fill();
        if (hot) { ctx.shadowColor = col; ctx.shadowBlur = 14; }
        ctx.strokeStyle = col; ctx.lineWidth = hot ? 2 : 1.3; ctx.stroke(); ctx.restore();
      });
      if (stateMesh) {
        ctx.beginPath(); path(stateMesh); ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.lineWidth = .6; ctx.stroke();
        places.forEach(function (p) {
          if (!p.state || !stateFeature[p.state] || !(lawsByPlace[p.id] || []).length) return;
          var col = C[groupOfRegion(p.region)], hot = p.id === hoverPlace || (openCallout && openCallout.place === p);
          ctx.beginPath(); path(stateFeature[p.state]);
          ctx.save(); ctx.fillStyle = rgba(col, hot ? .55 : .32); ctx.fill();
          if (hot) { ctx.shadowColor = col; ctx.shadowBlur = 12; }
          ctx.strokeStyle = col; ctx.lineWidth = hot ? 2 : 1.2; ctx.stroke(); ctx.restore();
        });
      }
      ctx.beginPath(); path(sphere); ctx.strokeStyle = rgba(C.atmosphere, .7); ctx.lineWidth = 1.2; ctx.stroke();

      var c = center();
      places.forEach(function (p) {
        var n = (lawsByPlace[p.id] || []).length; if (!n) return;
        var d = d3.geoDistance(p.at, c); if (d > Math.PI / 2 - .05) return;
        var q = proj(p.at), col = C[groupOfRegion(p.region)], br = pinR(n);
        ctx.save(); ctx.globalAlpha = Math.min(1, (Math.PI / 2 - d) / .35);
        if (p.id === hoverPlace || (openCallout && openCallout.place === p)) {
          var pulse = (now % 1600) / 1600;
          ctx.beginPath(); ctx.arc(q[0], q[1], br + 4 + pulse * 14, 0, 7); ctx.strokeStyle = rgba(col, .9 * (1 - pulse)); ctx.lineWidth = 2; ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(q[0], q[1], br, 0, 7); ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.beginPath(); ctx.arc(q[0], q[1], br - 2, 0, 7); ctx.fillStyle = col; ctx.fill();
        if (n > 1) { ctx.fillStyle = '#ffffff'; ctx.font = '600 11px ' + getComputedStyle(rootEl).getPropertyValue('--aisg-mono'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(n, q[0], q[1] + .5); }
        ctx.restore();
      });
      drawOrbit(true);
    }

    function setLeader(o, ax, ay, ex, ey, ux, uy, sgn) {
      o.path.setAttribute('d', 'M' + ax + ',' + ay + ' C' + (ax + sgn * 46) + ',' + ay + ' ' + (ex + ux * 50) + ',' + (ey + uy * 50) + ' ' + ex + ',' + ey);
      o.dot.setAttribute('cx', ax); o.dot.setAttribute('cy', ay);
      o.path.setAttribute('stroke', C[o.group]); o.dot.setAttribute('fill', C[o.group]);
    }
    /* AISecSight 改（2026-11-26，卡片与小标签互相压住）：按看得见的范围量高度——卡片下面露出的叠层和「展开 N 部」按钮都算进去，
       原来只量卡片本身（offsetHeight），下一张卡或小标签会钻到叠层底下。+4 是悬停时叠层再往下错开的余量 */
    function visH(el) {
      var r = el.getBoundingClientRect(), b = r.bottom;
      el.querySelectorAll('*').forEach(function (k) { var q = k.getBoundingClientRect(); if (q.height && q.bottom > b) b = q.bottom; });
      return Math.ceil(b - r.top) + 4;
    }
    function placeCallouts() {
      var c = center(), intlH = intl ? (visH(intl.el) || 100) : 0;
      var sides = { left: [], right: [] };
      callouts.forEach(function (o) {
        var d = d3.geoDistance(o.place.at, c);
        o.p = proj(o.place.at); o.front = Math.cos(d);
        o.want = showCards && !compact && o.front > .12;
        if (o === openCallout && !o.want) setOpen(null);
        if (!o.want) return;
        var dx = o.p[0] - cx, side = o.side;
        if (!side || (side === 'left' && dx > 24) || (side === 'right' && dx < -24)) side = dx < 0 ? 'left' : 'right';
        if (side !== o.side) { o.y = null; o.side = side; o.el.dataset.side = side; }
        o.prio = o.n * 2 + o.front * 3 + (o.place.id === hoverPlace || o.place.region === activeRegion ? 50 : 0) + (o === openCallout ? 100 : 0);
        sides[side].push(o);
      });
      ['left', 'right'].forEach(function (side) {
        var list = sides[side], bot = side === 'left' && intl && showCards ? colBot - intlH - GAP * 2 : colBot;
        list.sort(function (a, b) { return b.prio - a.prio; });
        var budget = bot - colTop, used = 0;
        /* 改：先按优先级放整卡，放不下改小标签，小标签也放不下就先不显示（地球上的图钉还在，转过来、或别的地点转走后再出现）。
           原来小标签不检查空间，一侧地点多时会叠在一起 */
        list.forEach(function (o) {
          if (!o.fullH && o.mode === 'full') o.fullH = visH(o.el);
          if (!o.pillH && o.mode === 'pill') o.pillH = visH(o.el);
          var full = o.fullH || 112, ph = o.pillH || 30;
          var mode = o === openCallout || used + full <= budget * .82 ? 'full' : used + ph <= budget ? 'pill' : 'hide';   // 整卡最多占 82%，留位置给小标签
          o.hide = mode === 'hide'; if (o.hide) { o.want = false; return; }
          if (o.mode !== mode) { o.mode = mode; o.el.classList.toggle('is-pill', mode === 'pill'); }
          o.h = mode === 'full' ? full : ph; used += o.h + GAP;
        });
        list = list.filter(function (o) { return !o.hide; });
        list.sort(function (a, b) { return a.p[1] - b.p[1]; });
        var t = list.map(function (o) { return o.p[1] - 14; }), i;
        for (i = 0; i < list.length; i++) { t[i] = Math.max(t[i], colTop); if (i) t[i] = Math.max(t[i], t[i - 1] + list[i - 1].h + GAP); }
        for (i = list.length - 1; i >= 0; i--) t[i] = Math.min(t[i], i === list.length - 1 ? bot - list[i].h : t[i + 1] - GAP - list[i].h);
        for (i = 0; i < list.length; i++) t[i] = Math.max(t[i], colTop);
        list.forEach(function (o, k) { o.y = o.y == null ? t[k] : o.y + (t[k] - o.y) * .22; });
        /* 改：缓动中的位置也不许重叠（原来卡片滑向新位置的途中会互相压住）：从上往下推开，再从下往上收回到底线以内 */
        for (i = 0; i < list.length; i++) { list[i].y = Math.max(list[i].y, i ? list[i - 1].y + list[i - 1].h + GAP : colTop); }
        for (i = list.length - 1; i >= 0; i--) { list[i].y = Math.min(list[i].y, i === list.length - 1 ? bot - list[i].h : list[i + 1].y - GAP - list[i].h); }
      });
      callouts.forEach(function (o) {
        o.vis += ((o.want ? Math.min(1, (o.front - .12) / .22) : 0) - o.vis) * .25;
        if (o.hide) o.vis = 0;   // 改：因空间不够而不显示的，立即隐藏（慢慢淡出时还停在旧位置，会压住别的卡）
        if (o.vis < .02 && !o.want) { o.el.style.visibility = 'hidden'; o.path.style.display = 'none'; o.dot.style.display = 'none'; return; }
        o.el.style.visibility = 'visible'; o.path.style.display = ''; o.dot.style.display = '';
        if (o.y == null) return;
        var x = o.side === 'left' ? colL : colR, y = o.y, isOpen = o === openCallout, pill = o.mode === 'pill' && !isOpen;
        if (isOpen) y = Math.max(colTop, Math.min(o.p[1] - 14, colBot - o.el.offsetHeight));
        o.el.style.transform = 'translate(' + x + 'px,' + y + 'px)'; o.el.style.opacity = o.vis;
        var ax = o.side === 'left' ? x + CARD_W : x, ay = y + (pill ? 12 : 16);
        var p = o.p, ux = p[0] - cx, uy = p[1] - cy, ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
        var br = pinR(o.n) + 3, vx = ax - p[0], vy = ay - p[1], vl = Math.hypot(vx, vy) || 1;
        setLeader(o, ax, ay, p[0] + vx / vl * br, p[1] + vy / vl * br, ux, uy, o.side === 'left' ? 1 : -1);
        var dim = openCallout && !isOpen ? .2 : 1;
        o.path.style.opacity = o.vis * (pill ? .6 : .9) * dim; o.dot.style.opacity = o.vis * dim;
        o.el.classList.toggle('is-active', o.place.id === hoverPlace);
      });
      if (intl) {
        var showI = showCards && !compact;
        var sp = orbitPt(INTL_T), iy = intl === openCallout ? Math.max(colTop, colBot - intl.el.offsetHeight) : colBot - intlH;
        intl.el.style.transform = 'translate(' + colL + 'px,' + iy + 'px)';
        intl.el.style.opacity = showI ? 1 : 0; intl.el.style.visibility = showI ? 'visible' : 'hidden';
        intl.path.style.display = intl.dot.style.display = showI ? '' : 'none';
        var dimI = openCallout && openCallout !== intl ? .2 : 1;
        intl.path.style.opacity = .9 * dimI; intl.dot.style.opacity = dimI;
        var iax = colL + CARD_W, iay = iy + 16;
        intl.path.setAttribute('d', 'M' + iax + ',' + iay + ' C' + (iax + 60) + ',' + iay + ' ' + (sp[0] - 40) + ',' + (sp[1] - 10) + ' ' + (sp[0] - 11) + ',' + (sp[1] - 2));
        intl.path.setAttribute('stroke', C.intl); intl.dot.setAttribute('fill', C.intl); intl.dot.setAttribute('cx', iax); intl.dot.setAttribute('cy', iay);
      }
    }

    var last = 0, visible = true;
    function frame(now) {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      if (!visible) { last = now; return; }
      var dt = last ? Math.min(64, now - last) : 16; last = now;
      if (anim) {
        var t = Math.min(1, (now - anim.t0) / anim.ms), e = t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        rot[0] = anim.from + (anim.to - anim.from) * e; if (t >= 1) anim = null;
      } else if (spin && !dragging && !hoverPause && !openCallout && !modal && now > resumeAt && !reduceMotion) {
        rot[0] += dt * SPIN_DEG_PER_MS;
      }
      draw(now); placeCallouts();
    }
    /* AISecSight 改（2026-11-26）：opt.reducedMotion === false 时系统开着「减弱动态效果」也自转 */
    var reduceMotion = opt.reducedMotion !== false && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ---------- public API ---------- */
    var api = {
      focusRegion: function (id) {
        var r = regionById[id]; if (!r || !r.at) return;
        activeRegion = id; spin = false; syncCtrls(); rotateTo(r.at[0]);
      },
      focusPlace: function (id) {
        var p = placeById[id]; if (!p) return;
        activeRegion = p.region; spin = false; syncCtrls(); rotateTo(p.at[0]);
      },
      openPlace: function (id) { var o = callouts.filter(function (c) { return c.place.id === id; })[0]; if (o) { api.focusPlace(id); if (o.n > 1) setOpen(o); } },
      setCards: function (v) { showCards = !!v; if (!showCards) setOpen(null); syncCtrls(); },
      setAutoRotate: function (v) { spin = !!v; syncCtrls(); },
      reset: function () { activeRegion = null; setOpen(null); var f = rot[0], dl = ((HOME[0] - f) % 360 + 540) % 360 - 180; anim = { from: f, to: f + dl, t0: performance.now(), ms: 900 }; spin = opt.autoRotate !== false; syncCtrls(); },
      setTheme: function (t) { if (t) rootEl.dataset.theme = t; else delete rootEl.dataset.theme; readColors(); },
      destroy: function () {
        destroyed = true; cancelAnimationFrame(raf); closeDetail(true);
        cleanups.forEach(function (f) { f(); }); if (ro) ro.disconnect(); if (io) io.disconnect();
        container.innerHTML = '';
      }
    };

    /* ---------- boot ---------- */
    readColors();
    var ro = window.ResizeObserver ? new ResizeObserver(function () { layout(); }) : null;
    if (ro) { ro.observe(rootEl); rootEl.querySelectorAll('.aisg-ctrls, .aisg-hint, .aisg-legend').forEach(function (el) { ro.observe(el); }); }
    else on(window, 'resize', layout);
    var io = window.IntersectionObserver ? new IntersectionObserver(function (es) { visible = es[0].isIntersecting; }) : null;
    if (io) io.observe(rootEl);
    var themeHost = rootEl.closest('[data-theme]') || document.documentElement;
    var mo = new MutationObserver(readColors); mo.observe(themeHost, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    cleanups.push(function () { mo.disconnect(); });

    var worldP = opt.world ? Promise.resolve(opt.world) : getJSON(assets.world);
    var statesP = opt.usStates ? Promise.resolve(opt.usStates) : (assets.usStates ? getJSON(assets.usStates).catch(function () { return null; }) : Promise.resolve(null));
    Promise.all([worldP, statesP]).then(function (res) {
      if (destroyed) return;
      var world = res[0], us = res[1];
      countries = topo.feature(world, world.objects.countries).features;
      var regionOfIso = {}; regions.forEach(function (r) { (r.iso || []).forEach(function (i) { regionOfIso[String(i)] = r.id; }); });
      countries.forEach(function (f) { var rid = regionOfIso[f.id]; if (rid) (regionFeatures[rid] = regionFeatures[rid] || []).push(f); });
      if (us) {
        topo.feature(us, us.objects.states).features.forEach(function (f) { stateFeature[f.id] = f; });
        stateMesh = topo.mesh(us, us.objects.states, function (a, b) { return a !== b; });
      }
      layout(); syncCtrls();
      raf = requestAnimationFrame(frame);
      if (opt.onReady) opt.onReady(api);
    }).catch(function (err) { console.error('AISecGlobe: map data failed to load', err); if (opt.onError) opt.onError(err); });

    if (assets.earth) {
      var img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = function () {
        var c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        var x = c.getContext('2d'); x.drawImage(img, 0, 0);
        try { TEX = x.getImageData(0, 0, c.width, c.height).data; TW = c.width; TH = c.height; texKey = ''; } catch (e) { TEX = null; }
      };
      img.src = assets.earth;
    }
    return api;
  }

  return { mount: mount, version: '1.0.0' };
});
