'use strict';
/**
 * 英文罚则（2027-01-01 EN0103）：data/penalties-en.json 是人工写的英文，和 data/penalties.json 逐档对应。
 * 中文那一部改过（金额、档数、执法机关变了）指纹就对不上，英文先不显示，免得英文页上留着旧金额；测试会报出来。
 * model() 把两份合成页面要的一份：英文处罚页 /penalty?lang=en、法规详情里的「Penalties」、「At a glance」的最高罚共用。
 */
const crypto = require('crypto');
const fp = l => crypto.createHash('sha1').update(JSON.stringify([l.tiers.map(t => [t.violation, t.article, t.fine && t.fine.text, t.individual, t.applies_from]), l.max_summary, l.enforcer, l.proposed])).digest('hex').slice(0, 8);
const usd = (v, cur, fx) => { const r = (fx && fx.rates) || {}; return v != null && r[cur] && r.USD ? v * r[cur] / r.USD : null; };
/** 约合美元，两到三位有效数字：39605624 → $39.6 million */
function usdText(v) {
  if (v == null) return '';
  const n = (x, d) => x.toFixed(d).replace(/\.0+$/, '');
  return v >= 999500 ? '$' + n(v / 1e6, v < 1e8 ? 1 : 0) + ' million' : '$' + Math.round(v >= 1e5 ? Math.round(v / 1e3) * 1e3 : v >= 1e3 ? Math.round(v / 100) * 100 : v).toLocaleString('en-US');
}
/** pen：penalties.json；en：penalties-en.json；byId：法规库（Map：id → 法规）。对不上指纹的不列 */
function model(pen, en, byId) {
  const E = (en && en.laws) || {}, laws = [];
  for (const l of (pen && pen.laws) || []) {
    const e = E[l.id], L = byId.get(l.id); if (!e || !L || e.h !== fp(l)) continue;
    const m = l.max_summary || {}, v = usd(m.max_amount, m.currency, pen.fx);
    laws.push({ id: l.id, name: L.en || L.name, reg: L.group, g: e.g, skip: e.skip ? 1 : 0, prop: l.proposed ? 1 : 0, max: e.max, or: e.or, per: e.per, sum: e.sum, enf: e.enf, chk: l.checked || '', usd: v == null ? null : Math.round(v), usdT: m.currency === 'USD' ? '' : usdText(v),
      t: l.tiers.map((t, i) => ({ v: e.t[i].v, f: e.t[i].f, ind: e.t[i].ind || '', art: e.t[i].art || t.article, from: /^\d{4}-\d\d-\d\d$/.test(t.applies_from || '') ? t.applies_from : '', u: /^https?:\/\//.test(t.source_url || '') ? t.source_url : '' })) });
  }
  return { reviewed: (pen && pen.reviewed) || '', fx: (pen && pen.fx && pen.fx.date) || '', laws };
}
module.exports = { fp, usdText, model };
