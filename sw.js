/* 手机版：网络慢时先给上次存下的那一页。
   只管两样：手机版的网页（响应头带 X-Aiss-V 的）和 /m/ 下带版本号的程序文件；电脑版、数据、图片、统计一律不碰。
   打开网页时照常去服务器取；0.6 秒还没回应、手机里又存过这一页，就先给存下的，并在 <body> 上写 data-old=存下的时刻，页面（m.js UP1230）接着问新版本，连上后自己换成最新的。
   取回来的新页随手存下。没存过的页、第一次打开，和没有这个文件时完全一样。
   要停用：把这个文件换成「安装即注销」的版本再部署（不要直接删，删了已装上的手机不会自己清掉）：
     self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.map(n=>caches.delete(n)))).then(()=>self.registration.unregister()))); */
'use strict';
const PAGES = 'aiss-pages-1', FILES = 'aiss-files-1';
const WAIT = 600, WAIT_RELOAD = 3000;      // 等网络多久才改给存下的；读者自己点刷新时多等一会儿（旧页面还在屏幕上，不会白）
const MAX_PAGES = 24, MAX_FILES = 24;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== PAGES && k !== FILES).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url); if (u.origin !== self.location.origin) return;
  if (r.mode === 'navigate') {
    if (u.searchParams.has('m')) { e.waitUntil(caches.delete(PAGES)); return; }   // 换手机版 / 电脑版：存下的作废，照常去取
    if (u.searchParams.has('staff')) return;
    e.respondWith(page(e, r, u)); return;
  }
  if (/^\/m\/[\w-]+\.js$/.test(u.pathname) && u.searchParams.get('v')) e.respondWith(file(e, r, u));
});

const keyOf = u => u.pathname + u.search;
async function trim(c, max) { const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - max))) await c.delete(k); }   // 先存的先删

async function save(u, res) {
  const c = await caches.open(PAGES), k = keyOf(u);
  if (res.type === 'opaqueredirect' || res.status >= 500) return;
  await c.delete(k);
  if (!res.ok || res.redirected || !res.headers.get('X-Aiss-V')) return;   // 不是手机版网页（电脑版、404）：不留旧的
  const h = new Headers(res.headers); h.set('X-Aiss-At', String(Date.now())); ['Content-Encoding', 'Content-Length'].forEach(n => h.delete(n));
  await c.put(k, new Response(await res.blob(), { status: 200, headers: h })); await trim(c, MAX_PAGES);
}

async function page(e, r, u) {
  const net = fetch(r);
  e.waitUntil(net.then(res => save(u, res.clone())).catch(() => {}));   // 先给了存下的那份，网络回来后也照样存
  let old = null; try { old = await (await caches.open(PAGES)).match(keyOf(u)); } catch (err) { /* 读不到存下的：照常等网络 */ }
  if (!old) return net;
  const first = await Promise.race([net.catch(() => null), new Promise(f => setTimeout(f, r.cache === 'default' || r.cache === 'force-cache' ? WAIT : WAIT_RELOAD, null))]);
  if (first && first.status < 500) return first;
  const html = (await old.text()).replace('<body ', '<body data-old="' + (+old.headers.get('X-Aiss-At') || 0) + '" ');
  return new Response(html, { status: 200, headers: old.headers });
}

async function file(e, r, u) {
  const c = await caches.open(FILES), k = keyOf(u), hit = await c.match(k); if (hit) return hit;
  const res = await fetch(r);
  if (res.ok) { const cp = res.clone(); e.waitUntil(c.put(k, cp).then(() => trim(c, MAX_FILES)).catch(() => {})); }
  return res;
}
