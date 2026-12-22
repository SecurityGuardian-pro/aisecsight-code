/* 法规详情「一图看懂」（2026-12-03）：把 mobile/glance.js、mobile/glance.css 同步到用到它们的地方，三处保持一份代码。
   - 电脑版 ai-law-explorer.html：样式写进 <style>，程序写进页面脚本（openModal 用 GL.build / GL.html / GL.bind）；
   - 手机版 mobile/m.css：样式写进法规详情段（程序由服务器 require，页面另外引用 /m/glance.js）。
   用法：node _dev/glance-sync.js          同步（只改两组标记之间的内容）
         node _dev/glance-sync.js --check  只检查，不一致时退出码 1（_dev/test_collector.js 也会检查） */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const MARK = {
  css: ['/* @@glance-css 开始（由 _dev/glance-sync.js 从 mobile/glance.css 同步，不要在这里改） */', '/* @@glance-css 结束 */'],
  js: ['/* @@glance-js 开始（由 _dev/glance-sync.js 从 mobile/glance.js 同步，不要在这里改） */', '/* @@glance-js 结束 */'],
};
const TARGETS = [
  { file: 'ai-law-explorer.html', kind: 'css' },
  { file: 'ai-law-explorer.html', kind: 'js' },
  { file: 'mobile/m.css', kind: 'css' },
];
const src = kind => fs.readFileSync(path.join(ROOT, 'mobile', kind === 'css' ? 'glance.css' : 'glance.js'), 'utf8').replace(/\r\n/g, '\n').trim();
const body = (kind, text) => ('\n' + (kind === 'js' ? ';' : '') + src(kind) + '\n').replace(/\n/g, /\r\n/.test(text) ? '\r\n' : '\n');   // 程序前加分号：前面一句没写分号时，开头的 ( 不会被当成函数调用；换行跟着目标文件（电脑版页面是 CRLF）

/** 每处是否与源文件一致：[{ file, kind, ok, why }] */
function check(root) {
  root = root || ROOT;
  return TARGETS.map(t => {
    const text = fs.readFileSync(path.join(root, t.file), 'utf8'), [a, b] = MARK[t.kind];
    const i = text.indexOf(a), j = text.indexOf(b);
    if (i < 0 || j < i) return Object.assign({ ok: false, why: '没有找到标记' }, t);
    if (text.indexOf(a, i + 1) >= 0) return Object.assign({ ok: false, why: '标记重复' }, t);
    const ok = text.slice(i + a.length, j) === body(t.kind, text);
    return Object.assign({ ok, why: ok ? '' : '内容与 mobile/glance.' + t.kind + ' 不一致，运行 node _dev/glance-sync.js' }, t);
  });
}
function sync() {
  const byFile = {};
  TARGETS.forEach(t => { (byFile[t.file] = byFile[t.file] || []).push(t.kind); });
  const changed = [];
  for (const [file, kinds] of Object.entries(byFile)) {
    const f = path.join(ROOT, file); let text = fs.readFileSync(f, 'utf8'); const before = text;
    for (const kind of kinds) {
      const [a, b] = MARK[kind], i = text.indexOf(a), j = text.indexOf(b);
      if (i < 0 || j < i) throw new Error(file + '：没有找到 ' + kind + ' 标记（先手工放好开始、结束两行）');
      text = text.slice(0, i + a.length) + body(kind, text) + text.slice(j);
    }
    if (text !== before) { fs.writeFileSync(f, text); changed.push(file); }
  }
  return changed;
}
module.exports = { check, sync, MARK };
if (require.main === module) {
  if (process.argv.includes('--check')) {
    const r = check(); r.forEach(x => console.log((x.ok ? '✓ ' : '✗ ') + x.file + ' ' + x.kind + (x.ok ? '' : '：' + x.why)));
    process.exit(r.every(x => x.ok) ? 0 : 1);
  }
  const c = sync(); console.log(c.length ? '已同步：' + c.join('、') : '都已一致');
}
