'use strict';
/**
 * 免费导出：法规清单、处罚表、大事记导成 Excel / CSV。
 * 网址 /export/{laws|penalties|incidents}.{xlsx|csv}，英文加 ?lang=en。每行带来源、核对日期、本站链接和原文链接。
 * 数据与页面同一份；英文用人工英译，中文改了、英文没跟上的那几行不给（法规留英文名和枚举，说明留空）。
 * xlsx 自己写（不引入依赖库）：两张表，「数据」和「说明」。
 */
const api = require('./api'), mobile = require('./mobile'), penEn = require('./pen-en'), seo = require('./seo');
const KINDS = { laws: ['法规清单', 'laws', 'list'], penalties: ['处罚表', 'penalties', 'penalty'], incidents: ['大事记', 'incidents', 'incidents'] };
const STAGE = { inforce: ['已生效', 'In force'], signed: ['已签署待生效', 'Signed, not yet in force'], pending: ['立法进行中', 'In progress'], lapsed: ['已失效或搁置', 'Lapsed or shelved'] };
const CAT = { attack: ['AI 用于攻击', 'AI used in attacks'], vuln: ['模型与应用漏洞', 'Model and app vulnerabilities'], leak: ['数据泄露', 'Data leaks'], fake: ['深度伪造与诈骗', 'Deepfakes and fraud'], agent: ['智能体失控', 'Agents out of control'], supply: ['供应链与基础设施', 'Supply chain and infrastructure'] };
const INC_CHECKED = '2026-12-03';   // 大事记全部逐条核对过数字的那天；之后新收的按收录日期
const strip = h => String(h == null ? '' : h).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
const lines = a => (a || []).map(strip).filter(Boolean).join('\n');
const linkLines = a => a.map(k => strip(k.t) + ' ' + k.u).join('\n');

/** c：{ L 法规库, pen, penEnRaw, lawsEn, incEn, base, en, today } → { title, file, cols:[[名称, 宽, 是否链接]], rows, notes } */
function table(kind, c) {
  const en = !!c.en, X = (z, e) => en ? e : z, L = c.L, u = p => c.base + p + (en ? '?lang=en' : ''), byId = new Map(L.laws.map(l => [l.id, l]));
  const nm = l => en ? l.en || l.name : l.name, enm = (k, v) => (en && c.lawsEn && c.lawsEn.enum && (c.lawsEn.enum[k] || {})[v]) || v || '';
  const col = (z, e, w, link) => [X(z, e), w, !!link];
  let cols, rows, scope;
  if (kind === 'laws') {
    cols = [col('编号', 'ID', 14), col('名称', 'Name', 38), ...(en ? [] : [['英文名', 34, false]]), col('地区', 'Region', 11), col('类型', 'Type', 16), col('阶段', 'Stage', 14), col('状态', 'Status', 30), col('生效或发布', 'Effective or published', 14), col('发布机构', 'Authority', 24), col('AI 专门', 'AI-specific', 9),
      col('概述', 'Overview', 60), col('要点', 'Key points', 46), col('适用对象', 'Who it covers', 40), col('主要义务', 'Main duties', 50), col('最高处罚', 'Maximum penalty', 36), col('核对日期', 'Checked', 12), col('本站页面', 'AISecSight page', 34, 1), col('原文链接', 'Source link', 44, 1), col('其他出处', 'Other sources', 50)];
    const pz = new Map(((c.pen || {}).laws || []).map(x => [x.id, x])), pe = en ? new Map(c.penModel.laws.map(x => [x.id, x])) : null;
    rows = L.laws.map(l => {
      const E = mobile.lawE(c, l), a = en ? E.a || {} : l, x = (L.detail || {})[l.id] || {}, d = en ? (E.b && E.b.detail) || {} : x, src = ((L.sources || {})[l.id] || {}).links || [], sn = en ? ((E.b && E.b.src) || {}).links || [] : src.map(k => k.t), ln = src.map((k, i) => ({ t: sn[i] || '', u: k.u }));
      const p = en ? pe.get(l.id) : pz.get(l.id), st = api.lawStage(l);
      return [l.id, nm(l), ...(en ? [] : [l.en || '']), enm('region', l.region), en ? enm('kind', l.kind) : l.type, STAGE[st][en ? 1 : 0], strip(a.status), /\d/.test(l.eff || '') ? l.eff : '', strip(a.authority), l.ai === false ? X('否', 'No') : X('是', 'Yes'),
        strip(a.desc), lines(a.points), strip(d.scope), lines(d.duties), p ? (en ? (p.prop ? '(Bill, not law) ' : '') + strip(p.sum) : (p.proposed ? '（法案，未生效）' : '') + strip((p.max_summary || {}).text)) : '', (l.reviewed && (!L.reviewedAt || l.reviewed > L.reviewedAt) ? l.reviewed : L.reviewedAt) || '', u('/law/' + l.id), (ln[0] || {}).u || '', linkLines(ln.slice(1))];
    });
    scope = X('收录 ' + rows.length + ' 部，其中现行 ' + api.activeLawCount(L.laws) + ' 部，其余已失效或搁置，仅供查考。「最高处罚」空着的，是处罚页没有单列罚则的。核对日期是本站最近一次核对法规状态的日期。', rows.length + ' entries: ' + api.activeLawCount(L.laws) + ' active, the rest lapsed or shelved and kept for reference. A blank “Maximum penalty” means the penalties page has no separate entry for it. “Checked” is the last date we reviewed the legal status.');
  } else if (kind === 'penalties') {
    cols = [col('法规', 'Law', 36), col('地区', 'Region', 11), col('效力', 'Legal status', 16), col('违法行为', 'Violation', 44), col('条款', 'Article', 20), ...(en ? [] : [['处罚方式', 18, false]]), col('罚款上限', 'Fine', 44), col('个人责任', 'Individuals', 34), col('适用起始', 'Applies from', 12), col('执法机构', 'Enforced by', 34),
      ...(en ? [] : [['条款原文', 60, false], ['中文释义', 46, false], ['备注', 40, false]]), col('核对日期', 'Checked', 12), col('本站页面', 'AISecSight page', 34, 1), col('原文链接', 'Source link', 44, 1)];
    const P = (c.pen || {}).laws || [], M = en ? new Map(c.penModel.laws.map(x => [x.id, x])) : null; rows = [];
    for (const p of P) {
      const l = byId.get(p.id); if (!l || (en && !M.get(p.id))) continue;
      const eff = p.proposed ? X('法案，未生效', 'Bill, not law') : X('现行或已签署', 'Enacted'), m = en && M.get(p.id), page = c.base + '/law/' + p.id + (en ? '?lang=en' : '');
      (p.tiers || []).forEach((t, i) => { const T = m && m.t[i]; rows.push(en
        ? [nm(l), enm('region', l.region), eff, strip(T.v), strip(T.art), strip(T.f), strip(T.ind), T.from, strip(m.enf), p.checked || '', page, T.u]
        : [nm(l), l.region, eff, strip(t.violation), strip(t.article), (t.penalty_types || []).join('、'), strip((t.fine || {}).text), strip(t.individual), t.applies_from || '', strip(p.enforcer), strip(t.quote), strip(t.quote_zh), strip(t.note), p.checked || '', page, t.source_url || '']); });
    }
    const nb = P.filter(p => p.proposed && byId.has(p.id)).reduce((s, p) => s + (p.tiers || []).length, 0);
    scope = X('共 ' + rows.length + ' 档罚则：已立法的 ' + (rows.length - nb) + ' 档（同处罚页），另有法案 ' + nb + ' 档。标「法案，未生效」的没有法律效力，仅供查考。核对日期逐部不同，是最近一次对照官方原文的日期。', rows.length + ' penalty tiers: ' + (rows.length - nb) + ' enacted and ' + nb + ' from bills. Rows marked “Bill, not law” have no legal force. “Checked” is the last date that law was compared with the official text; it differs by law.');
  } else {
    cols = [col('编号', 'ID', 13), col('日期', 'Date', 12), col('地区', 'Region', 14), col('类别', 'Category', 20), col('事件', 'Incident', 44), col('概述', 'Summary', 60), col('影响', 'Impact', 50), col('处置与后续', 'Response', 50), col('防范要点', 'Safeguards', 46), col('未核实或待确认', 'Unverified or unconfirmed', 34), col('关联法规', 'Related laws', 34),
      col('核对日期', 'Checked', 12), col('本站页面', 'AISecSight page', 36, 1), col('原文链接', 'Source link', 44, 1), col('其他出处', 'Other sources', 50)];
    const ids = seo.incidentIds(L.incidents || []); rows = (L.incidents || []).map((v, i) => [v, ids[i]]).sort((a, b) => String(b[0].d).localeCompare(String(a[0].d))).map(([v, id]) => {
      const e = en ? mobile.incE(c, id, v) : v; if (!e) return null;
      const x = e.x || {}, src = (v.src || []).map((s, i) => ({ t: en ? (e.src || [])[i] || '' : s.t, u: s.u }));
      return [id, v.d, en ? mobile.IC_REG_EN[v.reg] || v.reg : v.reg, (CAT[v.cat] || ['', ''])[en ? 1 : 0], strip(e.t), strip(e.s), lines([].concat(x.hit || [])), lines([].concat(x.resp || [])), lines([].concat(x.tips || [])), strip(e.note), (v.rel || []).map(r => byId.get(r)).filter(Boolean).map(nm).join('\n'),
        v.added && v.added > INC_CHECKED ? v.added : INC_CHECKED, u('/incidents/' + id), (src[0] || {}).u || '', linkLines(src.slice(1))];
    }).filter(Boolean);
    scope = X('2023 年以来 ' + rows.length + ' 起。核对日期：' + INC_CHECKED + ' 逐条核对过数字，之后新收的按收录日期。没有一手来源的数字写在「未核实或待确认」。', rows.length + ' incidents since 2023. “Checked”: all figures were reviewed on ' + INC_CHECKED + '; later entries show the date they were added. Figures without a first-hand source are listed under “Unverified or unconfirmed”.');
  }
  const pg = { laws: '/laws', penalties: '/penalty', incidents: '/incidents' }[kind];
  const notes = [[X('内容', 'Contents'), X('AISecSight ' + KINDS[kind][0], 'AISecSight ' + KINDS[kind][1])], [X('导出日期', 'Exported'), c.today], [X('范围', 'Scope'), scope], [X('最新版本', 'Latest version'), c.base + pg + (en ? '?lang=en' : '')],
    [X('使用', 'Use'), X('可免费使用和转发，请注明来自 AISecSight（aisecsight.com）。原文的著作权归各发布机构。', 'Free to use and share; please credit AISecSight (aisecsight.com). Source texts belong to their publishers.')],
    [X('提醒', 'Notice'), X('仅供研究与合规参考，不构成法律意见；以官方原文为准。', 'For research and compliance reference only, not legal advice. The official texts prevail.')]];
  return { title: X(KINDS[kind][0], KINDS[kind][1]), file: 'AISecSight_' + X(KINDS[kind][0], KINDS[kind][1]) + '_' + c.today, cols, rows, notes };
}

/* CSV：带 BOM（Excel 才认 UTF-8）；= + - @ 开头的加单引号，免得被当公式执行。末尾空一行写出处 */
const csvCell = v => { let s = String(v == null ? '' : v).replace(/\r\n?/g, '\n'); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const csv = t => Buffer.from('\ufeff' + [t.cols.map(c => c[0])].concat(t.rows).map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'utf8');

const xe = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
const colName = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PKG = 'http://schemas.openxmlformats.org/package/2006/', HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const cell = (r, i, v, s) => v === '' || v == null ? '' : '<c r="' + colName(i) + r + '" s="' + s + '" t="inlineStr"><is><t xml:space="preserve">' + xe(String(v).slice(0, 32000)) + '</t></is></c>';
function xlsx(t) {
  const links = [], row = (r, a, st, ht) => '<row r="' + r + '"' + (ht ? ' ht="' + ht + '" customHeight="1"' : '') + '>' + a.map((v, i) => cell(r, i, v, st(i, v))).join('') + '</row>';
  const isU = v => /^https?:\/\/\S+$/.test(v || '') && v.length < 2000;
  const body = t.rows.map((a, k) => { a.forEach((v, i) => { if (t.cols[i][2] && isU(v)) links.push([colName(i) + (k + 2), v]); }); return row(k + 2, a, (i, v) => t.cols[i][2] && isU(v) ? 3 : 1, 76); }).join('');
  const last = colName(t.cols.length - 1), wid = w => '<cols>' + w.map((x, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + x + '" customWidth="1"/>').join('') + '</cols>';
  const s1 = HEAD + '<worksheet xmlns="' + MAIN + '" xmlns:r="' + REL + '"><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' + wid(t.cols.map(c => c[1])) + '<sheetData>' + row(1, t.cols.map(c => c[0]), () => 2, 24) + body + '</sheetData><autoFilter ref="A1:' + last + (t.rows.length + 1) + '"/>' +
    (links.length ? '<hyperlinks>' + links.map((l, i) => '<hyperlink ref="' + l[0] + '" r:id="rId' + (i + 1) + '"/>').join('') + '</hyperlinks>' : '') + '<pageSetup orientation="landscape" fitToHeight="0"/></worksheet>';
  const s2 = HEAD + '<worksheet xmlns="' + MAIN + '">' + wid([16, 90]) + '<sheetData>' + t.notes.map((a, k) => row(k + 1, a, i => i ? 1 : 4)).join('') + '</sheetData></worksheet>';
  const rel = (id, type, target, ext) => '<Relationship Id="' + id + '" Type="' + REL + '/' + type + '" Target="' + xe(target) + '"' + (ext ? ' TargetMode="External"' : '') + '/>', rels = b => HEAD + '<Relationships xmlns="' + PKG + 'relationships">' + b + '</Relationships>';
  const en = /^[\x00-\x7f]*$/.test(t.title), ct = (p, x) => '<Override PartName="' + p + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + x + '+xml"/>';
  const xf = (f, l) => '<xf numFmtId="0" fontId="' + f + '" fillId="' + l + '" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="' + (l ? 'center' : 'top') + '" wrapText="1"/></xf>', fam = en ? 'Calibri' : '微软雅黑', font = (b, c) => '<font>' + (b === 'b' ? '<b/>' : b === 'u' ? '<u/>' : '') + '<sz val="10"/><color rgb="' + c + '"/><name val="' + fam + '"/></font>';
  const styles = HEAD + '<styleSheet xmlns="' + MAIN + '"><fonts count="4">' + font('', 'FF14201A') + font('b', 'FFFFFFFF') + font('u', 'FF1F6FBF') + font('b', 'FF14201A') + '</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1A7340"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' + xf(0, 0) + xf(1, 2) + xf(2, 0) + xf(3, 0) + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const f = [['[Content_Types].xml', HEAD + '<Types xmlns="' + PKG + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + ct('/xl/workbook.xml', 'sheet.main') + ct('/xl/worksheets/sheet1.xml', 'worksheet') + ct('/xl/worksheets/sheet2.xml', 'worksheet') + ct('/xl/styles.xml', 'styles') + '</Types>'],
    ['_rels/.rels', rels(rel('rId1', 'officeDocument', 'xl/workbook.xml'))], ['xl/workbook.xml', HEAD + '<workbook xmlns="' + MAIN + '" xmlns:r="' + REL + '"><sheets><sheet name="' + xe(t.title) + '" sheetId="1" r:id="rId1"/><sheet name="' + (en ? 'About' : '说明') + '" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">\'' + xe(t.title) + '\'!$A$1:$' + last + '$' + (t.rows.length + 1) + '</definedName></definedNames></workbook>'],
    ['xl/_rels/workbook.xml.rels', rels(rel('rId1', 'worksheet', 'worksheets/sheet1.xml') + rel('rId2', 'worksheet', 'worksheets/sheet2.xml') + rel('rId3', 'styles', 'styles.xml'))], ['xl/styles.xml', styles], ['xl/worksheets/sheet1.xml', s1], ['xl/worksheets/sheet2.xml', s2]];
  if (links.length) f.push(['xl/worksheets/_rels/sheet1.xml.rels', rels(links.map((l, i) => rel('rId' + (i + 1), 'hyperlink', l[1], 1)).join(''))]);
  return api.zipStore(f.map(([n, s]) => [n, Buffer.from(s, 'utf8')]));
}
/** c 同 table()，多 penEnRaw；ext：xlsx / csv */
function build(kind, ext, c) {
  if (c.en) c.penModel = penEn.model(c.pen, c.penEnRaw, new Map(c.L.laws.map(l => [l.id, l])));
  const t = table(kind, c); return { name: t.file + '.' + ext, type: ext === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: ext === 'csv' ? csv(t) : xlsx(t) };
}
module.exports = { KINDS, table, csv, xlsx, build };
