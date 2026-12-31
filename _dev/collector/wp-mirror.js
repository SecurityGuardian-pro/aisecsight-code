/**
 * 白皮书 PDF 本站备份。
 *
 * 范围：wp-curated.js 里有官方 PDF、许可不是「明确不许转载」（lic !== 'no'）、核查时大小不超过 MAX 的条目。
 * 文件：data/wp-pdf/<网址哈希 16 位>.pdf（只在服务器上生成，部署包不带）；记录：state/wp-mirror.json
 *   files[pdf 网址] = { ok, file, bytes, sha256, etag, lastMod, fetched, checked, why? }
 * 频率：新条目随发布在后台下载；已有的每 RECHECK（7 天）带 If-None-Match / If-Modified-Since 核对一次，官方改版就换新文件；
 *       下载失败的隔 RETRY（1 天）再试；失败时旧文件照用（官方暂时打不开正是备份的用处）。
 * 校验：HTTP 200、文件头 %PDF、不超过 MAX；不符的不存。不再需要的文件（条目删了、许可改成不许转载）在下一次运行时删除。
 *
 *       条件是许可写明可以转载。服务器没有备份、或随包的更新时放进 data/wp-pdf/；之后照样每周核对，官网不让访问就继续用这份。
 *       要换新就换 wp-seed/ 里的文件并改这里的 sha256、fetched。
 * 页面：发布时 publish.js 给条目写 mirror（/data/wp-pdf/xxx.pdf?v=内容哈希前 8 位）与许可标签，详情面板显示「本站备份」。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { request } = require('./http');

const DIR = path.join(store.DATA_DIR, 'wp-pdf');
const STATE = path.join(store.STATE_DIR, 'wp-mirror.json');
const MAX = 10 * 1024 * 1024;
const RECHECK = 7 * 864e5, RETRY = 864e5, PER_RUN = 12;

const SEED_DIR = path.join(__dirname, 'wp-seed');
const SEED = {
  'https://www.cyber.gov.au/sites/default/files/2026-11/Careful%20adoption%20of%20agentic%20AI%20services.pdf': { sha256: 'ec112a82a85ebd4b7b51a12158c7fd4ed25cdd73dee2ebde0c6bf424063f9fa8', fetched: '2026-12-31T12:24:31.764Z' }   // CC BY 4.0
};

const fileOf = u => crypto.createHash('sha1').update(String(u)).digest('hex').slice(0, 16) + '.pdf';
const load = () => { const s = store.readJSON(STATE, null); return s && s.files ? s : { files: {} }; };
const save = st => store.writeJSON(STATE, st, true);
/** 应当备份的 PDF 网址 */
function wanted() {
  const C = require('./wp-curated');
  return [...new Set(C.ITEMS.filter(i => /^https?:\/\//.test(i.pdf || '') && i.lic !== 'no' && !(i.bytes > MAX)).map(i => i.pdf))];
}
/** 随包带的这一份该不该用：文件在，而且服务器上没有备份、备份文件丢了、或备份比随包的旧 */
function seedFor(u, f) {
  const s = SEED[u];
  if (!s || !fs.existsSync(path.join(SEED_DIR, fileOf(u)))) return null;
  if (f && f.ok && fs.existsSync(path.join(DIR, f.file)) && (f.sha256 === s.sha256 || !(Date.parse(f.fetched) < Date.parse(s.fetched)))) return null;
  return s;
}
function due(f, now, u) {
  if (!f || seedFor(u, f)) return true;
  if (f.ok && !fs.existsSync(path.join(DIR, f.file))) return true;   // 搬家后（--with-state）文件不在：重新下载
  return now - (Date.parse(f.checked) || 0) > (f.ok ? RECHECK : RETRY);
}
function pending(now) { const st = load(); now = now || Date.now(); return wanted().filter(u => due(st.files[u], now, u)); }

/** 下载或核对一批；返回 { tried, ok, updated, failed } */
async function run(opts) {
  opts = opts || {};
  const now = Date.now(), st = load(), list = pending(now).slice(0, opts.max || PER_RUN);
  fs.mkdirSync(DIR, { recursive: true });
  let ok = 0, updated = 0, failed = 0;
  for (const u of list) {
    const seed = seedFor(u, st.files[u]);
    if (seed) {
      const body = fs.readFileSync(path.join(SEED_DIR, fileOf(u))), sha256 = crypto.createHash('sha256').update(body).digest('hex');
      if (sha256 === seed.sha256 && body.slice(0, 5).toString('latin1') === '%PDF-' && body.length <= MAX) {
        const file = fileOf(u), tmp = path.join(DIR, file + '.tmp');
        fs.writeFileSync(tmp, body); fs.renameSync(tmp, path.join(DIR, file));
        st.files[u] = { ok: true, file, bytes: body.length, sha256, etag: '', lastMod: '', fetched: seed.fetched, checked: new Date().toISOString(), seed: true };
        ok++; updated++; continue;
      }
    }
    const f = st.files[u], have = f && f.ok && fs.existsSync(path.join(DIR, f.file));
    const headers = { Accept: 'application/pdf,*/*' };
    if (have && f.etag) headers['If-None-Match'] = f.etag;
    if (have && f.lastMod) headers['If-Modified-Since'] = f.lastMod;
    try {
      const r = await request(u, { timeoutMs: 180000, maxBytes: MAX, headers });
      if (r.status === 304 && have) { f.checked = new Date().toISOString(); ok++; continue; }
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      if (r.body.slice(0, 5).toString('latin1') !== '%PDF-') throw new Error('不是 PDF');
      const sha256 = crypto.createHash('sha256').update(r.body).digest('hex');
      const file = fileOf(u), tmp = path.join(DIR, file + '.tmp');
      if (!have || f.sha256 !== sha256) { fs.writeFileSync(tmp, r.body); fs.renameSync(tmp, path.join(DIR, file)); updated++; }
      st.files[u] = { ok: true, file, bytes: r.body.length, sha256, etag: r.headers.etag || '', lastMod: r.headers['last-modified'] || '', fetched: have && f.sha256 === sha256 ? f.fetched : new Date().toISOString(), checked: new Date().toISOString() };
      ok++;
    } catch (e) {
      failed++;
      const why = String(e && e.message || e).slice(0, 120);
      st.files[u] = have ? Object.assign(f, { checked: new Date().toISOString(), why }) : { ok: false, file: fileOf(u), checked: new Date().toISOString(), why };   // 有旧文件就照用
    }
  }
  /* 不再需要的：记录和文件一起删 */
  const keep = new Set(wanted());
  for (const u of Object.keys(st.files)) if (!keep.has(u)) { try { fs.unlinkSync(path.join(DIR, st.files[u].file)); } catch (e) {} delete st.files[u]; }
  const known = new Set(Object.values(st.files).map(f => f.file));
  for (const n of fs.readdirSync(DIR)) if (!known.has(n)) { try { fs.unlinkSync(path.join(DIR, n)); } catch (e) {} }
  save(st);
  return { tried: list.length, ok, updated, failed };
}
/** 发布时用：有备份文件就返回页面地址（带内容哈希，可长期缓存），否则 null */
function mirrorOf(u, st) {
  const f = (st || load()).files[u];
  if (!f || !f.ok || !fs.existsSync(path.join(DIR, f.file))) return null;
  return { url: '/data/wp-pdf/' + f.file + '?v=' + f.sha256.slice(0, 8), bytes: f.bytes, fetched: f.fetched };
}
module.exports = { SEED, SEED_DIR, run, pending, wanted, mirrorOf, fileOf, MAX, load };
