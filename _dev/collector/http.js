/**
 * 出站 HTTP（零依赖）：GET/POST、手动跟随跳转、整体超时（含 DNS、每次跳转与读包体）、包体上限、按声明编码解码。
 * 参照 AIHOT lib/http-fetch.ts：一次请求一个总预算，避免单个慢源长时间占住并发位。
 */
'use strict';
const http = require('http');
const https = require('https');
const zlib = require('zlib');

const UA = 'Mozilla/5.0 (compatible; AISecSight/1.0; +local)';
const UA_AIHOT = 'aihot-api/1.0 aihot-actor/df274b22-f297-45e9-87bd-356041b01a65';
/* AIHOT 的接口与 RSS 自 2026-11-29 起只发压缩内容：请求不带 Accept-Encoding 就回 406（compression_required），5 个 AIHOT 源因此停了一天多。decompress 会按响应头解开 */
const AIHOT_ENCODING = 'gzip, br';

class FetchError extends Error {
  constructor(message, status) { super(message); this.status = status == null ? null : status; }
}

/**
 * @returns {Promise<{status:number, url:string, headers:object, body:Buffer, ms:number, text:()=>string}>}
 *          网络层失败（超时、连接重置、过大）时 reject FetchError
 */
function request(input, opts) {
  opts = opts || {};
  const timeoutMs = opts.timeoutMs || 30000;
  const maxBytes = opts.maxBytes || 4 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects == null ? 4 : opts.maxRedirects;
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let done = false, req = null;
    const fail = (msg, status) => { if (done) return; done = true; clearTimeout(timer); try { req && req.destroy(); } catch (e) {} reject(new FetchError(msg, status)); };
    const timer = setTimeout(() => fail('超时 ' + Math.round(timeoutMs / 1000) + 's'), timeoutMs);
    const go = (url, hop) => {
      let u;
      try { u = new URL(url); } catch (e) { return fail('无效地址'); }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail('不支持的协议 ' + u.protocol);
      const headers = Object.assign({ 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', Accept: '*/*' }, opts.headers || {});
      const method = opts.method || 'GET';
      if (opts.body != null) headers['Content-Length'] = Buffer.byteLength(opts.body);
      try {
        req = (u.protocol === 'http:' ? http : https).request(u, { method, headers }, res => {
          const loc = res.headers.location;
          if (res.statusCode >= 300 && res.statusCode < 400 && res.statusCode !== 304 && loc && !opts.noFollow) {   // noFollow：把跳转原样返回，由调用方逐跳检查（缩略图下载不访问内网）
            res.resume();
            if (hop >= maxRedirects) return fail('跳转次数过多');
            let next;
            try { next = new URL(loc, url).href; } catch (e) { return fail('无效跳转地址'); }
            return go(next, hop + 1);
          }
          const chunks = []; let size = 0;
          res.on('data', d => {
            size += d.length;
            if (size > maxBytes) { res.destroy(); return fail('响应超过 ' + Math.round(maxBytes / 1048576) + 'MB'); }
            chunks.push(d);
          });
          res.on('end', () => {
            if (done) return;
            done = true; clearTimeout(timer);
            const body = decompress(Buffer.concat(chunks), res.headers['content-encoding']);
            resolve({ status: res.statusCode, url, headers: res.headers, body, ms: Date.now() - t0, text: () => decodeBody(body, res.headers['content-type']) });
          });
          res.on('error', e => fail(e.code || e.message || '读取失败'));
        });
        req.on('error', e => fail(e.code || e.message || '网络错误'));
        req.end(opts.body != null ? opts.body : undefined);
      } catch (e) { fail(e.message || '请求失败'); }
    };
    go(input, 0);
  });
}

/** 按 Content-Type / XML 声明 / meta 解码；gb2312 视作 gbk（国内站常见） */
/* 压缩包体：以声明的 Content-Encoding 为准；部分站点（如 deepmind.google）不声明却返回 gzip，按开头的 gzip 特征字节 1f 8b 识别。
   解压后上限 32MB（防异常压缩数据）；解压失败则原样交给后续解析 */
const MAX_INFLATED = 32 * 1024 * 1024;
function decompress(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  const o = { maxOutputLength: MAX_INFLATED };
  try {
    if (enc === 'gzip' || enc === 'x-gzip' || (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b)) return zlib.gunzipSync(buf, o);
    if (enc === 'deflate') { try { return zlib.inflateSync(buf, o); } catch (e) { return zlib.inflateRawSync(buf, o); } }
    if (enc === 'br') return zlib.brotliDecompressSync(buf, o);
  } catch (e) { /* 不是有效的压缩数据 */ }
  return buf;
}

function decodeBody(body, contentType) {
  const m = /charset=([\w-]+)/i.exec(contentType || '');
  let charset = m ? m[1].toLowerCase() : 'utf-8';
  if (!m) {
    const head = body.subarray(0, 2048).toString('latin1');
    const meta = /encoding=["']([\w-]+)["']/i.exec(head) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head);
    if (meta) charset = meta[1].toLowerCase();
  }
  try { return new TextDecoder(charset === 'gb2312' ? 'gbk' : charset).decode(body); }
  catch (e) { return body.toString('utf8'); }
}

module.exports = { request, decodeBody, FetchError, UA, UA_AIHOT, AIHOT_ENCODING };
