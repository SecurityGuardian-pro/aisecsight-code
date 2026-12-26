'use strict';
/**
 * 程序与样式的压缩版（2026-12-26 PF1226）：_dev/min-build.js 在本机生成 min-cache.json（键 = 原文的哈希），这里只按哈希取。
 * 原文改过、文件缺失或损坏时一律返回原文，页面照常（只是大一些）。
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const FILE = path.join(__dirname, 'min-cache.json');
const key = code => crypto.createHash('sha1').update(String(code)).digest('hex').slice(0, 20);
let C = { at: -1, items: {} };
function items() {
  let at = 0; try { at = fs.statSync(FILE).mtimeMs; } catch (e) { at = 0; }
  if (at !== C.at) { let it = {}; if (at) try { it = JSON.parse(fs.readFileSync(FILE, 'utf8')).items || {}; } catch (e) { it = {}; } C = { at, items: it }; }
  return C.items;
}
const stamp = () => { items(); return C.at + (off() ? '-off' : ''); };   // 压缩版换了就变，缓存用
const off = () => /^(0|false|no|off)$/i.test(process.env.MINIFY || '');   // MINIFY=off：排查问题时发原文
const has = code => typeof items()[key(code)] === 'string';
const of = code => { if (off()) return code; const v = items()[key(code)]; return typeof v === 'string' ? v : code; };
/** 页面里各 <style> 的内容；ofHtml：逐个换成压缩版（只处理传进来的这一段，不碰脚本） */
const STYLE_RE = /(<style[^>]*>)([\s\S]*?)(<\/style>)/g;
const styles = html => [...String(html).matchAll(STYLE_RE)].map(m => m[2]);
const ofHtml = html => String(html).replace(STYLE_RE, (m, a, css, b) => a + of(css) + b);
module.exports = { FILE, key, has, stamp, of, styles, ofHtml };
