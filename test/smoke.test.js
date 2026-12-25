'use strict';
const test = require('node:test'), assert = require('node:assert'), http = require('http'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const PORT = Number(process.env.TEST_PORT) || 8196, ROOT = path.join(__dirname, '..');
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const get = (p, ua) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port: PORT, path: p, headers: ua ? { 'User-Agent': ua } : {} }, r => { let b = ''; r.setEncoding('utf8'); r.on('data', d => b += d); r.on('end', () => ok({ status: r.statusCode, body: b })); }).on('error', no));
let srv;
test.before(async () => {
  srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore', env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', COLLECT: 'off', MOBILE: 'on', PUBLIC_MODE: '1', HIDE_TABS: '', LOG_FILE: path.join(os.tmpdir(), 'aisecsight-smoke.log') }) });
  for (let i = 0; i < 100; i++) { try { if ((await get('/api/status')).status === 200) return; } catch (e) { /* 还没起来 */ } await new Promise(r => setTimeout(r, 100)); }
  throw new Error('网站没有启动');
});
test.after(() => srv.kill());

test('电脑版页面都能打开', async () => {
  for (const p of ['/', '/laws', '/timeline', '/calendar', '/analysis', '/penalty', '/qa', '/safety', '/mine', '/incidents', '/attacks', '/experts', '/wp', '/weekly', '/board', '/connect', '/wish', '/about', '/law/pipl']) assert.strictEqual((await get(p)).status, 200, p);
});
test('手机版页面都能打开（没有采集数据时也不报错）', async () => {
  for (const p of ['/', '/laws', '/law/pipl', '/safety', '/mine', '/incidents', '/attacks', '/wp', '/qa', '/calendar', '/analysis', '/more', '/about', '/connect', '/wish']) { const r = await get(p, PHONE); assert.strictEqual(r.status, 200, p); assert.ok(r.body.includes('m.js?v='), p + ' 是手机版'); }
});
test('只读接口', async () => {
  const r = await get('/api/v1/laws'); assert.strictEqual(r.status, 200);
  assert.ok(JSON.stringify(JSON.parse(r.body)).includes('pipl'));
});
test('攻击手法地图、和我有关：内容、样式和脚本都在', async () => {
  const j = JSON.parse((await get('/pg/attacks.json')).body); assert.ok(Array.isArray(j.data.nodes || j.data.groups || Object.values(j.data)));
  assert.ok(Array.isArray(JSON.parse((await get('/pg/mine.json')).body).data.news));
  for (const f of [j.css, j.js]) assert.strictEqual((await get(f)).status, 200, f);
});
test('信源表：编号不重复，网址是 https', () => {
  const { SOURCES } = require('../_dev/collector/sources');
  assert.ok(SOURCES.length >= 20); assert.strictEqual(new Set(SOURCES.map(s => s.id)).size, SOURCES.length);
  for (const s of SOURCES) assert.match(s.url, /^https:\/\//, s.id);
});
test('采集、筛选、发布各模块能加载', () => { for (const m of ['worker', 'publish', 'collect', 'daily', 'digest', 'experts', 'graph', 'aigen', 'llm-merge']) assert.ok(require('../_dev/collector/' + m), m); });
