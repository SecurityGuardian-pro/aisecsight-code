/**
 * 海外观点的头像：按 sources.js 里 EXPERTS 的 avatar 字段下载到本站 data/avatars/<id>.<ext>
 * （Bluesky 与 Substack 的图片地址国内常打不开，不直接引用）。
 *   bsky:<账号>  用本人在 Bluesky 上的公开头像（公开接口取地址，取小图 avatar_thumbnail）
 *   网址         机构刊物的标志
 *   x:<账号>     本人的 X 头像（2026-11-19）：X 的图片国内和服务器上都常打不开，只用随包带的（avatars-commons/，见下），不联网下载
 * 记录在 state/avatars.json；7 天更新一次（换了头像会跟着换），失败的 1 天后再试；没有头像的页面显示首字母。
 * 只收图片（按文件头判断 jpeg / png / webp / gif），不超过 MAX_BYTES。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const store = require('./store');

const DIR = path.join(store.DATA_DIR, 'avatars');
const STATE = path.join(store.STATE_DIR, 'avatars.json');
const OK_TTL = 7 * 86400e3, FAIL_TTL = 86400e3, MAX_BYTES = 400 * 1024;
const HD_V = 3, HD_RETRY = 6 * 3600e3;   // 大头像的版本：改了就全部重取一次。只有真取到大图才记；没有缩图工具时取 128 的小图，6 小时后再试（2026-12-26 PF1226c；之前两次上线误判没有工具，小图也记成换过）
const PX = 200, PX_BYTES = 16 * 1024;   // 头像最大显示 96×96，高清屏要 2 倍（2026-12-26 PF1226；此前 Bluesky 头像只有 128）
const isBsky = a => /^bsky:/.test(a || '');
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' };

const load = () => store.readJSON(STATE, null) || {};
/** 页面用：{ id: '/data/avatars/<id>.<ext>?v=<hash>' }（只给文件还在的） */
function map() {
  const st = load(), out = {};
  Object.entries(st).forEach(([id, r]) => { if (r && r.file && fs.existsSync(path.join(DIR, r.file))) out[id] = '/data/avatars/' + r.file + '?v=' + r.hash; });
  return out;
}
/** 要更新的：有 avatar 字段、没下载过或过期 */
/* 随部署包带的 Commons 照片与 X 头像（avatars-commons/，X 头像 2026-11-19 起，src 为 x:<账号>，128×128；2026-11-18：服务器从 Wikimedia 下载失败，照片固定不变，直接随包带上）：
   credits.json = { id: { file, src, by } }；src 和名单里的 avatar 一致才用 */
const BUNDLE = path.join(__dirname, 'avatars-commons');
const bundled = () => { try { return JSON.parse(fs.readFileSync(path.join(BUNDLE, 'credits.json'), 'utf8')); } catch (e) { return {}; } };
const bundleOf = e => { const b = bundled()[e.id]; return b && b.src === e.avatar && fs.existsSync(path.join(BUNDLE, b.file)) ? b : null; };
function pending(now) {
  const st = load();
  now = now || Date.now();
  return require('./sources').EXPERTS.filter(e => e.avatar && (!st[e.id] || st[e.id].src !== e.avatar || (!st[e.id].file && bundleOf(e)) ||
    (isBsky(e.avatar) && st[e.id].hdv !== HD_V && !(st[e.id].hdNo && now - new Date(st[e.id].at).getTime() < HD_RETRY)) || now - new Date(st[e.id].at).getTime() > (st[e.id].file ? OK_TTL : FAIL_TTL)));
}
/* Wikimedia Commons 的照片：作者与授权（页面悬停注明，CC 授权要求署名） */
async function commonsCredit(file) {
  const { request } = require('./http');
  const r = await request('https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=extmetadata&titles=' + encodeURIComponent('File:' + file), { timeoutMs: 20000 });
  if (r.status !== 200) return '';
  const pg = Object.values((JSON.parse(r.text()).query || {}).pages || {})[0] || {}, md = (pg.imageinfo && pg.imageinfo[0].extmetadata) || {};
  const artist = String((md.Artist || {}).value || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const lic = String((md.LicenseShortName || {}).value || '').trim();
  return [artist, lic].filter(Boolean).join('，') + '，Wikimedia Commons';
}
/* hd：取原图（约 1000 像素），由调用方缩到 PX；没有缩图工具时取 128 像素的小图 */
async function urlOf(a, hd) {
  if (/^x:/.test(a)) throw new Error('X 头像只用随包带的');
  if (/^li:/.test(a)) throw new Error('LinkedIn 头像只用随包带的');
  if (/^commons:/.test(a)) return 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(a.slice(8)) + '?width=128';
  if (!/^bsky:/.test(a)) return a;
  const { request } = require('./http');
  const r = await request('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=' + encodeURIComponent(a.slice(5)), { timeoutMs: 20000 });
  if (r.status !== 200) throw new Error('Bluesky 资料 HTTP ' + r.status);
  const u = JSON.parse(r.text()).avatar;
  if (!u) throw new Error('没有头像');
  return hd ? u : u.replace('/img/avatar/plain/', '/img/avatar_thumbnail/plain/');
}
async function shrink(th, body) {
  const t = path.join(os.tmpdir(), 'aisecsight-avatar-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
  try { fs.writeFileSync(t, body); await th.resize(t, t + '.jpg', false, [PX, PX, PX_BYTES]); return fs.readFileSync(t + '.jpg'); }
  finally { for (const f of [t, t + '.jpg']) try { fs.unlinkSync(f); } catch (e) { /* 没有 */ } }
}
let RUNNING = false;
/** 下载要更新的头像；返回 { tried, ok } */
async function run() {
  if (RUNNING) return null;
  RUNNING = true;
  try {
    const th = require('./thumbs');
    const st = load(), todo = pending();
    let ok = 0;
    fs.mkdirSync(DIR, { recursive: true });
    for (const e of todo) {
      const rec = { src: e.avatar, at: new Date().toISOString() };
      const b = bundleOf(e);
      if (b) {   // 随包带的照片：不联网，直接复制
        const buf = fs.readFileSync(path.join(BUNDLE, b.file)), sz = th.sizeOf(buf);
        const old = st[e.id] && st[e.id].file;
        if (old && old !== b.file) { try { fs.unlinkSync(path.join(DIR, old)); } catch (x) { /* 已不在 */ } }
        fs.writeFileSync(path.join(DIR, b.file), buf);
        st[e.id] = Object.assign(rec, { file: b.file, hash: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8), w: sz && sz.w, h: sz && sz.h, by: b.by, bundled: true });
        ok++;
        continue;
      }
      try {
        const hd = isBsky(e.avatar) && !!(await th.detectTool());
        if (isBsky(e.avatar)) { if (hd) rec.hdv = HD_V; else rec.hdNo = 1; }
        const r = await th.safeGet(await urlOf(e.avatar, hd), { maxBytes: hd ? 4 * 1024 * 1024 : MAX_BYTES, timeoutMs: 20000 });
        if (r.status !== 200) throw new Error('HTTP ' + r.status);
        if (hd) r.body = await shrink(th, r.body);
        const sz = th.sizeOf(r.body);
        if (!sz || !EXT[sz.type]) throw new Error('不是图片');
        const file = e.id + '.' + EXT[sz.type];
        const old = st[e.id] && st[e.id].file;
        if (old && old !== file) { try { fs.unlinkSync(path.join(DIR, old)); } catch (x) { /* 已不在 */ } }
        fs.writeFileSync(path.join(DIR, file), r.body);
        Object.assign(rec, { file, hash: crypto.createHash('sha1').update(r.body).digest('hex').slice(0, 8), w: sz.w, h: sz.h });
        if (/^commons:/.test(e.avatar)) rec.by = await commonsCredit(e.avatar.slice(8)).catch(() => '');
        ok++;
      } catch (err) {
        rec.error = String(err && err.message || err).slice(0, 80);
        if (st[e.id] && st[e.id].file && st[e.id].src === e.avatar) Object.assign(rec, { file: st[e.id].file, hash: st[e.id].hash, by: st[e.id].by });   // 这次失败，沿用旧图
      }
      st[e.id] = rec;
    }
    if (todo.length) store.writeJSON(STATE, st, false);
    return { tried: todo.length, ok };
  } finally { RUNNING = false; }
}
/** 照片署名：{ id: '作者，授权，Wikimedia Commons' }（只有 Commons 的照片有） */
function credits() {
  const st = load(), out = {};
  Object.entries(st).forEach(([id, r]) => { if (r && r.file && r.by) out[id] = r.by; });
  return out;
}
/** 服务器给不给这个文件（只给登记过的） */
const fileAllowed = name => Object.values(load()).some(r => r && r.file === name);

module.exports = { run, map, credits, pending, fileAllowed, DIR, STATE };
