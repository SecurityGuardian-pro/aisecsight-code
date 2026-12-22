/**
 * 许愿池英文版的译文。
 *
 * 没公开的愿望不送翻译。
 * - 网站更新记录：页面里「网站更新记录」最近 LOG_N 条译成英文（英文模式只显示这些，另给完整中文记录的链接）。
 * - 结果写 data/wish-en.json：{ updated, wishes: { <id>: { textEn?, replyEn?, textZh?, replyZh? } }, log: [{ d, kind, en }] }。
 *   译文都有缓存（translate.toEnglish / toChinese），没配密钥或额度用尽时只写已有的，页面回退显示原文。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const tr = require('./translate');
const wishes = require('./wishes');

const OUT = path.join(store.DATA_DIR, 'wish-en.json');
const PAGE = path.join(store.ROOT, 'ai-law-explorer.html');
const LOG_N = 20;

const decode = s => String(s).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const text = html => decode(String(html).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** 页面里「网站更新记录」的前 n 条：[{ d, kind, cls, zh }]（kind 是「新增 / 改进」这类标签原文） */
function changelog(html, n) {
  const h = html.indexOf('class="hl-h3 wish-log-h"');   // 类名本身在 CSS 里先出现，要找页面上的那个标题
  if (h < 0) return [];
  const a = html.indexOf('<ul class="hl-log">', h), b = html.indexOf('</ul>', a);
  if (a < 0 || b < 0) return [];
  const out = [];
  for (const m of html.slice(a, b).matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const li = m[1];
    const k = li.match(/<span class="(\w+)">([^<]*)<\/span>/), d = li.match(/<b>(\d{4}-\d{2}-\d{2})<\/b>/);
    const body = text(li.replace(/<span class="\w+">[^<]*<\/span>/, '').replace(/<b>\d{4}-\d{2}-\d{2}<\/b>/, ''));
    if (body) out.push({ d: d ? d[1] : '', kind: k ? k[2].trim() : '', cls: k ? k[1] : '', zh: body });
    if (out.length >= (n || LOG_N)) break;
  }
  return out;
}

/* 愿望与回复很短、常夹标准编号（「已收录 CEN/CLC/TR 18115:2024 与 ISO/IEC TR 24368:2022」英文词多于汉字），
   不用新闻的 tr.isZh：含 2 个以上汉字就算中文（2026-11-27 上线后 #8 的回复被当成英文）。页面 wishIsZh 同一规则 */
const isZhWish = s => (String(s || '').match(/[一-鿿]/g) || []).length >= 2;

function fixReplyEn(zh, en) {
  if (!/^已(收录|补|补充|新增|加)/.test(zh)) return en;
  return en.replace(/^(Includes|Included|Contains|Has been included|Have been included)[:：]?\s+/i, 'Added: ');
}

async function run() {
  const list = wishes.publicList();
  const toEn = [], toZh = [];
  const want = s => { if (!s) return; (isZhWish(s) ? toEn : toZh).push(s); };
  list.forEach(w => { want(w.text); want(w.reply); });
  let log = [];
  try { log = changelog(fs.readFileSync(PAGE, 'utf8'), LOG_N); } catch (e) { /* 读不到页面时只做愿望 */ }
  const toEnT = toEn.map(text => ({ text, cat: 'wish', field: 'text' })).concat(log.map(x => ({ text: x.zh, cat: 'changelog', field: 'text' })));
  const en = await tr.toEnglish(toEnT), zh = await tr.toChinese(toZh, { cat: 'wish' });
  const W = {};
  list.forEach(w => {
    const o = {};
    for (const f of ['text', 'reply']) {
      const s = w[f]; if (!s) continue;
      const k = String(s).trim();
      if (isZhWish(s)) { const v = en.map.get(k); if (v && v !== k) o[f + 'En'] = f === 'reply' ? fixReplyEn(k, v) : v; }
      else { const v = zh.map.get(k); if (v && v !== k) o[f + 'Zh'] = v; }   // 译文与原文一样的不写（页面就不标「译自」）
    }
    if (Object.keys(o).length) W[w.id] = o;
  });
  const L = log.map(x => ({ d: x.d, kind: x.kind, cls: x.cls, en: en.map.get(x.zh) || '' })).filter(x => x.en);
  store.writeJSON(OUT, { updated: new Date().toISOString(), wishes: W, log: L });
  const pend = en.pending + zh.pending;
  return '愿望 ' + list.length + ' 条，译文 ' + Object.keys(W).length + ' 条；更新记录 ' + L.length + ' / ' + log.length + ' 条' +
    (en.translated + zh.translated ? '；本次新译 ' + (en.translated + zh.translated) + ' 段' : '') + (pend ? '；待译 ' + pend + ' 段' : '') +
    (en.stopped || zh.stopped ? '；' + (en.stopped || zh.stopped) : '') + (en.enabled ? '' : '；' + tr.blockedText(en));
}

module.exports = { run, changelog, isZhWish, fixReplyEn, OUT, LOG_N };
