'use strict';
/**
 * 漏洞类新闻的「怎么办」一行：受影响版本、修复版本、官方公告链接、CISA KEV「已被利用」。
 * 只用一手的结构化数据，版本和链接都由程序取，不经模型：
 *   CVE 记录（https://cveawg.mitre.org/api/cve/<CVE>，CVE JSON 5）、GitHub 安全公告（https://api.github.com/advisories?cve_id=<CVE>）、
 *   CISA KEV（https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json）。不用 NVD（版本是 NVD 自己补的）、不解析厂商公告页（链接只从 CVE 记录的 references 里取）。
 * 认 CVE（这条新闻讲的就是这个漏洞；研究、汇总、评论、治理不加）：
 *   ① 主条目标题里有编号 → 认；
 *   ② 主条目摘要（含原文首段摘录）里有编号、或只在另有报道里有 → 还要主条目点名的产品对得上 CVE 记录 / KEV 的 vendor、product 才认（另有报道可能是错并进来的，摘要里也可能只是举例）；
 *   ③ 漏洞俗名（NICKNAMES，人工核过的「俗名 → CVE」小表，每行带出处和核对日期）：主条目标题或摘要里有俗名 → 认；只在另有报道里有 → 还要主条目点名的产品对得上才认。
 *   ④ 文中没有编号也没有俗名：KEV 里新闻日期前 14 天到后 2 天收录的、产品名在主条目标题或摘要里出现的 → 认。
 *      同一产品窗口里有几条分不清，不认；微软、谷歌、苹果这类大厂的泛称产品（Windows、Office、Chrome 等）一律不按这条认。
 *   CVE 记录状态不是 PUBLISHED（REJECTED）的不认；GitHub 公告已撤回（withdrawn_at）的不用。
 *   多个 CVE：标题里那个、否则唯一的 KEV 收录那个当主漏洞，写「等 N 个」；挑不出主漏洞时写「涉及 N 个漏洞」（加上几个已被利用），展开里逐个列。
 * 版本：GitHub 公告的 vulnerable_version_range / first_patched_version 优先（开源包）；否则 CVE 记录的 affected[].versions。
 *   「修复」只写 first_patched_version、CVE 记录里明确 unaffected 的版本（含 changes[] 里转为 unaffected 的）；lessThan 只是受影响范围的上界，只写「影响 < X」。
 *   各产品、各版本分支分开写，不合并。单行：只写新闻点名的产品；只有一个分支照写「影响 …，修复 …」；
 *   多个分支都有修复版本、且不超过 6 个，写全部修复版本；其余写「影响 <产品> 多个版本」。全部分支、其他产品放展开。
 * 公告链接：CVE 记录 references 里带 vendor-advisory / patch 标签、且域名是厂商或项目自己的 → 项目自己仓库的 /security/advisories/ →
 *   厂商自己域名上路径像安全公告、没打标签的 → GitHub 审核过的公告页。都没有时只给 CVE 记录页（不叫「官方公告」）。
 * 取数：缓存（公开 14 天内的 CVE 1 天、更早的 7 天；KEV 每天一次；没取到的 1 天后再试），每次请求限时 8 秒，每轮限次；失败沿用上次成功的，记取数时间。不影响发布。
 */
const CVE_RE = /CVE-(\d{4})-(\d{4,7})/gi;
const UA = 'Mozilla/5.0 (compatible; vuln-lookup/1.0)';
const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
/* CISA 自己在 GitHub 上的同一份目录（cisagov/kev-data）。2026-12-23 上线后发现 cisa.gov 对服务器返回 403（本机正常），主地址取不到时用它；同一天两份逐条比过，一样 */
const KEV_URL2 = 'https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json';
const DAY = 86400e3;
const GH_PER_HOUR = 40;
const cvesIn = s => [...new Set((String(s || '').match(CVE_RE) || []).map(x => x.toUpperCase()))];

/* ---------- 产品名对得上 ----------
   12-23 第一版按单词认，误认一大片（threat、defense、http、net、research 都当成产品名）→ 改按短语：
   产品名（去括号）整段、括号里的缩写（ASA、APIM）、「A and B」拆开的每一段；只有一个词的产品名要么和厂商同名（Vite）、要么是 BIG-IP / vCenter / MiCollab 这种
   带连字符、数字或中间大写的专名，否则要连厂商名一起出现；产品名全是泛称（Core、Kernel）时用「厂商 + 产品」和厂商专名（Drupal）。都按词边界、不分大小写 */
const GENERIC = new Set(['server', 'servers', 'platform', 'core', 'software', 'products', 'product', 'multiple', 'series', 'enterprise', 'cloud', 'portal', 'service', 'services', 'kernel',
  'security', 'gateway', 'management', 'manager', 'system', 'systems', 'suite', 'edition', 'client', 'web', 'app', 'application', 'framework', 'library', 'plugin', 'module', 'api', 'ai',
  'windows', 'office', 'firewall', 'firewalls', 'email', 'backup', 'workspace', 'console', 'center', 'router', 'agent', 'sdk', 'cli', 'n/a', 'unknown', 'http', 'file', 'research', 'session', 'check', 'point', 'ios', 'net', 'defense', 'threat', 'secure', 'adaptive', 'provider']);
/* 产品很多的大厂：产品名是泛称（Windows、Multiple Products）时不能只凭厂商名认 */
const BIG_VENDOR = /^(microsoft|google|apple|cisco|ibm|oracle|sap|adobe|meta platforms|amazon|samsung|intel|broadcom|hewlett packard enterprise.*|dell|lenovo|huawei)$/i;
const ALIAS = [[/internet information services/i, ['IIS']], [/netscaler/i, ['NetScaler', 'Citrix ADC']]];
const norm = s => String(s || '').toLowerCase().replace(/[‐-―]/g, '-');
const special = w => /-|\d|[a-z][A-Z]|^[A-Z]{2,}[a-z]*[A-Z]/.test(w) && w.length >= 3;
const genericOnly = s => norm(s).split(/[^a-z0-9.+-]+/).filter(Boolean).every(w => GENERIC.has(w) || ['and', 'the', 'of', 'for'].includes(w));
/** 认这个产品用的短语（[短语, 要同时出现的厂商名或 null]） */
function phrasesOf(vendor, product) {
  vendor = String(vendor || '').trim(); product = String(product || '').trim();
  const out = [];
  const acr = (product.match(/\(([A-Za-z][A-Za-z0-9-]{2,})\)/g) || []).map(x => x.slice(1, -1));
  const base = product.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  for (const sub of base.split(/\s*(?:,|\band\b)\s*/i).map(x => x.trim()).filter(Boolean)) {
    if (genericOnly(sub)) { if (vendor && !genericOnly(vendor)) { out.push([vendor + ' ' + sub, null]); if (!BIG_VENDOR.test(vendor) && !/multiple/i.test(sub)) out.push([vendor, null]); } continue; }
    const words = sub.split(' ');
    if (words.length === 1) { if (norm(sub) === norm(vendor) || special(sub)) out.push([sub, null]); else if (vendor) out.push([sub, vendor]); }
    else { out.push([sub, null]); const f = words.find(w => special(w) && !GENERIC.has(norm(w))); if (f) out.push([f, null]); }
  }
  acr.forEach(x => out.push([x, vendor || null]));
  for (const [re, al] of ALIAS) if (re.test(product)) al.forEach(x => out.push([x, null]));
  return out;
}
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (w, text) => new RegExp('(^|[^a-z0-9])' + esc(norm(w)).replace(/[- ]/g, '[- ]?') + '(?![a-z0-9])', 'i').test(norm(text));
/** 文字里出现了这个产品：返回认出的短语，没有返回 null */
const productIn = (vendor, product, text) => { for (const [p, need] of phrasesOf(vendor, product)) if (wordIn(p, text) && (!need || wordIn(need, text))) return p; return null; };
const nameTokens = (vendor, product) => phrasesOf(vendor, product).map(x => x[0]);
const VULN_WORD = /(漏洞|CVE-\d|零日|0-?day|flaw|vulnerab|exploit|\bbug|patch|补丁)/i;
/* 大厂的泛称产品：没编号时不按 KEV 产品名认（「Microsoft Windows」整段出现也不认，Windows 一个月收好几条） */
const BIG_GENERIC = /^(windows|win32k|office|microsoft office|365|chrome|chromium|chromium v8|android|ios|ipados|macos|ios and ipados|multiple products|safari|webkit|edge|kernel|windows kernel)$/i;
const bigGeneric = (vendor, product) => BIG_VENDOR.test(String(vendor || '').trim()) && (genericOnly(product) || BIG_GENERIC.test(String(product || '').trim()));

/* 漏洞俗名 → CVE（人工核过，每行带出处网址和核对日期）。text：俗名的写法；prod：只在另有报道里出现俗名时，主条目要点名的产品 */
const NICKNAMES = [
  { name: 'NemesIIS', re: /nemes\s?iis/i, cve: 'CVE-2026-142748', prod: /\bIIS\b|Internet Information Services|ASP\.NET|\.NET Framework/i,
    src: 'https://www.wiz.io/blog/nemesiis-aftermath-agentless-post-exploitation', checked: '2026-12-23' },   // Wiz 原文「Microsoft patched NemesIIS (CVE-2026-142748) on December 8」；KEV 12-09 收录（产品 .NET Framework）。KEV 12-10 的 CVE-2026-105519（Windows IIS 路径等价）是另一个，别混
];

/* ---------- CVE 记录（CVE JSON 5）→ 版本分支 ---------- */
/**
 * 返回 { vendor, product, pkg, branches: [{ affected: '<范围文字>'|null, fixed: '<版本>'|null }] } 的数组；只用记录里写明的，不推：
 *   affected + lessThan / lessThanOrEqual → 「影响 >= 下界, < 上界」（下界 0、0.0.0、* 不写）；lessThan 是 * 时只写下界；changes[] 里转为 unaffected 的 at → 修复；
 *   version 本身写成范围（">= 4.0.0, < 6.4.6"）的照抄；git 提交号的范围不写（读者看不懂）；
 *   defaultStatus 是 affected、又列了 unaffected 的：只写修复版本（「5.10.259 / 5.15.210 …」，lessThanOrEqual 是「5.10.*」这种分支通配时取下界），这时单列的 affected 版本不再写（默认就受影响）；
 *   从 0 开始的 unaffected 范围（漏洞引入之前的版本）不写
 */
const LOW0 = /^(0|0\.0|0\.0\.0|\*|n\/a|unspecified|)$/i;
/** 纯数字点分版本比大小（不是纯数字的返回 0，当作比不出） */
function vcmp(a, b) {
  const pa = String(a).trim().split(' ')[0], pb = String(b).trim().split(' ')[0];
  if (!/^\d+(\.\d+)*$/.test(pa) || !/^\d+(\.\d+)*$/.test(pb)) return 0;
  const x = pa.split('.').map(Number), y = pb.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
function branchesOfCve(rec) {
  const cna = rec && rec.containers && rec.containers.cna;
  const out = [];
  for (const a of (cna && cna.affected) || []) {
    const vendor = a.vendor || '', product = a.product || a.packageName || '', def = a.defaultStatus || 'unknown', br = [];
    const vs = (a.versions || []).filter(v => v && String(v.versionType || '') !== 'git');
    const unaff = vs.filter(v => v.status === 'unaffected' && !LOW0.test(String(v.version || '').trim()));
    if (def === 'affected' && unaff.length) {
      const fx = unaff.map(v => String(v.version).trim());
      br.push({ affected: null, fixed: fx.join(' / ') });
    } else {
      for (const v of vs) {
        if (v.status !== 'affected') continue;
        const ver = String(v.version || '').trim(), lt = v.lessThan, le = v.lessThanOrEqual;
        let lo = LOW0.test(ver) ? '' : ver;
        /* 下界比上界还大（微软记录：version 写产品版本 3.5.0、lessThan 写文件版本 2.0.50727.9192），两者不是一套编号：下界不写，只写「< 上界」 */
        const up = lt && lt !== '*' ? lt : le && le !== '*' ? le : '';
        if (lo && up && vcmp(lo, up) > 0) lo = '';
        let range;
        if (/[<>=]/.test(ver)) range = ver;
        else if (lt && lt !== '*') range = lo ? '>= ' + lo + ', < ' + lt : '< ' + lt;
        else if (le && le !== '*') range = lo ? '>= ' + lo + ', <= ' + le : '<= ' + le;
        else if (lt === '*' || le === '*') range = lo ? '>= ' + lo : '';
        else range = lo ? '= ' + lo : '';
        const fixedBy = (v.changes || []).filter(c => c && c.status === 'unaffected' && c.at).map(c => String(c.at));
        if (range || fixedBy.length) br.push({ affected: range || null, fixed: fixedBy.length ? fixedBy.join(' / ') : null });
      }
      /* defaultStatus 不是 affected 时写明的 unaffected 版本（Docker Sandboxes「0.55.0 起不受影响」）：也算修复 */
      for (const v of unaff) if (!br.some(x => x.fixed)) { const lt = v.lessThan, le = v.lessThanOrEqual; if (!lt && (!le || le === '*')) br.push({ affected: null, fixed: String(v.version).trim() }); }
    }
    /* 只写修复、没写影响的那条（明写的 unaffected 版本），正好等于某条影响范围的上限 < X：并成一条「影响 …，修复 X」。
       修复版本仍只来自 unaffected，不从 lessThan 推 */
    for (let i = br.length - 1; i >= 0; i--) {
      const f = br[i]; if (f.affected || !f.fixed || /\s\/\s/.test(f.fixed)) continue;
      const t = br.find(x => x.affected && !x.fixed && new RegExp('<\\s*' + f.fixed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$').test(x.affected));
      if (t) { t.fixed = f.fixed; br.splice(i, 1); }
    }
    if (br.length) out.push({ vendor, product, pkg: a.packageName || '', branches: br });
  }
  return out;
}
/** GitHub 安全公告 → 版本分支（每个包一组） */
function branchesOfGhsa(list) {
  const out = [];
  for (const g of list || []) for (const v of g.vulnerabilities || []) {
    const p = v.package || {};
    if (!v.vulnerable_version_range && !v.first_patched_version) continue;
    out.push({ vendor: p.ecosystem || '', product: p.name || '', pkg: p.name || '', ghsa: g.ghsa_id, branches: [{ affected: v.vulnerable_version_range || null, fixed: (v.first_patched_version && (v.first_patched_version.identifier || v.first_patched_version)) || null }] });
  }
  return out;
}

/* ---------- 公告链接 ---------- */
const host = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
/** 厂商或项目自己的域名：域名里有厂商 / 产品的辨识词（f5.com、servicenow.com、drupal.org；VMware 归 Broadcom）；GitHub 仓库要 org 或仓库名对得上 */
function ownLink(url, vendor, product, pkg) {
  const h = host(url); if (!h) return false;
  const keys = [product, vendor, pkg].join(' ').split(/[^A-Za-z0-9-]+/).filter(w => w.length >= 2 && !GENERIC.has(norm(w)) && !['and', 'the', 'inc', 'ltd', 'llc', 'corp', 'project'].includes(norm(w))).map(norm)
    .map(w => w.replace(/[^a-z0-9]/g, '')).filter(w => w.length >= 2);
  if (/broadcom|vmware/.test(norm(vendor + ' ' + product))) keys.push('broadcom', 'vmware');
  if (/microsoft/.test(norm(vendor))) keys.push('microsoft');
  if (h === 'github.com') { const seg = new URL(url).pathname.split('/').filter(Boolean).slice(0, 2).map(s => s.toLowerCase().replace(/[^a-z0-9]/g, '')); return seg.length === 2 && keys.some(k => seg.some(s => s === k || s.includes(k) && k.length >= 4)); }
  const labels = h.split('.').slice(0, -1).join('.').replace(/[^a-z0-9.]/g, '');
  return keys.some(k => labels.split('.').some(l => l === k || (k.length >= 4 && l.includes(k))));
}
function advisoryOf(rec, ghsa, vendor, product, pkg) {
  const refs = ((rec && rec.containers && rec.containers.cna && rec.containers.cna.references) || []);
  const pick = tag => refs.find(r => r && r.url && (r.tags || []).includes(tag) && ownLink(r.url, vendor, product, pkg));
  const r = pick('vendor-advisory') || pick('patch');
  if (r) return { url: r.url, kind: 'vendor' };
  /* 项目自己仓库的安全公告（github.com/<org>/<repo>/security/advisories/GHSA-…，标签多是 x_refsource_CONFIRM）：优先于 github.com/advisories 镜像页 */
  const repo = refs.find(x => x && x.url && host(x.url) === 'github.com' && /^\/[^/]+\/[^/]+\/security\/advisories\/GHSA-/i.test(new URL(x.url).pathname) && ownLink(x.url, vendor, product, pkg));
  if (repo) return { url: repo.url, kind: 'vendor-repo' };
  /* 没打标签（或只有 x_refsource_*）、但在厂商自己域名上、路径像安全公告的（ServiceNow KB、Broadcom SecurityAdvisories、drupal.org/sa-core）：
     */
  const ADV_PATH = /(security[-_/]?advisor|securityadvisories|\/sa-|\/kb\b|kb_article|\/psirt|\/security-bulletin|\/advisories?\/)/i;
  const u = refs.find(x => x && x.url && (x.tags || []).every(t => /^x_refsource_/i.test(t)) && ADV_PATH.test(x.url) && host(x.url) !== 'github.com' && ownLink(x.url, vendor, product, pkg));
  if (u) return { url: u.url, kind: 'vendor-untagged' };
  /* GitHub 公告只在 GitHub 审核过、写了受影响的包时算（没写包的只是 CVE 记录的镜像，不当公告） */
  if (ghsa && ghsa.html_url && !ghsa.withdrawn_at && (ghsa.vulnerabilities || []).length) return { url: ghsa.html_url, kind: 'ghsa' };
  return null;
}

/* ---------- 认 CVE ---------- */
/**
 * it：卡片（主条目字段 + also）；lede：主条目原文首段（可选）；kev：KEV 的 vulnerabilities 数组；getRec(cve)：缓存里的 CVE 记录（同步，可能为 null）。
 * 返回 { cves: [{ cve, from, why }], main, rejected: [{ cve, from, why }] }
 */
function identify(it, lede, kev, getRec) {
  const title = [it.title, it.titleZh, it.titleEn].filter(Boolean).join(' '), body = [it.summary, it.summaryZh, it.summaryEn, lede].filter(Boolean).join(' ');
  const mainText = title + ' ' + body;
  const kevBy = new Map((kev || []).map(v => [v.cveID, v]));
  const prodOf = cve => { const k = kevBy.get(cve), rec = getRec(cve), af = (rec && rec.containers && rec.containers.cna && rec.containers.cna.affected) || [];
    return (k ? [[k.vendorProject, k.product]] : []).concat(af.map(a => [a.vendor, a.product || a.packageName])); };
  const matchProd = cve => { for (const [v, p] of prodOf(cve)) { const w = productIn(v, p, mainText); if (w) return w; } return null; };
  const ok = [], rej = [], seen = new Set();
  const stateOf = cve => { const r = getRec(cve); return (r && r.cveMetadata && r.cveMetadata.state) || ''; };
  const add = (cve, from, needProd) => {
    if (seen.has(cve)) return; seen.add(cve);
    if (stateOf(cve) && stateOf(cve) !== 'PUBLISHED') { rej.push({ cve, from, why: 'CVE 记录状态是 ' + stateOf(cve) + '，不显示' }); return; }
    if (!needProd) { ok.push({ cve, from, why: '主条目标题里有编号' }); return; }
    const w = matchProd(cve);
    if (w) ok.push({ cve, from, why: '产品「' + w + '」在主条目里' }); else rej.push({ cve, from, why: prodOf(cve).length ? '产品名对不上主条目（' + prodOf(cve).map(x => x.filter(Boolean).join(' ')).join('；') + '）' : '没有 CVE 记录可对产品' });
  };
  cvesIn(title).forEach(c => add(c, '主条目标题', false));
  cvesIn(body).forEach(c => add(c, '主条目摘要', true));
  for (const a of it.also || []) cvesIn([a.title, a.titleZh, a.summary, a.summaryZh].join(' ')).forEach(c => add(c, '另有报道：' + (a.source || host(a.url)), true));
  /* ③ 俗名（人工表）：主条目里有 → 认；只在另有报道里有 → 主条目要点名表里的产品 */
  for (const n of NICKNAMES) {
    if (seen.has(n.cve)) continue;
    if (n.re.test(mainText)) { add(n.cve, '俗名「' + n.name + '」（人工表，' + n.checked + ' 核对）', false); const o = ok.find(x => x.cve === n.cve); if (o) o.why = '主条目里有俗名「' + n.name + '」'; continue; }
    const a = (it.also || []).find(a => n.re.test([a.title, a.titleZh, a.summary, a.summaryZh].join(' ')));
    if (!a) continue;
    const from = '俗名「' + n.name + '」在另有报道：' + (a.source || host(a.url));
    if (n.prod.test(mainText)) { add(n.cve, from, false); const o = ok.find(x => x.cve === n.cve); if (o) o.why = '主条目点名了产品（' + mainText.match(n.prod)[0] + '）'; }
    else { seen.add(n.cve); rej.push({ cve: n.cve, from, why: '俗名只在另有报道里，主条目没点名产品' }); }
  }
  /* ④ 文中没有编号也没有俗名：KEV 按产品名和日期认（收录在新闻日期前 14 天到后 2 天；主条目要有漏洞字眼）。同一产品对上几条时分不清是哪个，不认；
     大厂泛称产品（Windows、Office、Chrome…）不认。认上的，同产品在窗口外前后 30 天内还有别的 KEV 条目时记在 near（给人核） */
  let kevHits = [];
  if (!ok.length && VULN_WORD.test(mainText)) {
    const d = Date.parse(it.date) || 0;
    kevHits = (kev || []).filter(v => { const t = Date.parse(v.dateAdded + 'T00:00:00Z'); return t >= d - 14 * DAY && t <= d + 2 * DAY; })
      .filter(v => !bigGeneric(v.vendorProject, v.product))
      .map(v => ({ v, w: productIn(v.vendorProject, v.product, title) || productIn(v.vendorProject, v.product, body) })).filter(x => x.w);
    const byProd = new Map(); kevHits.forEach(x => { const k = norm(x.v.vendorProject + '|' + x.v.product); byProd.set(k, (byProd.get(k) || []).concat([x])); });
    for (const g of byProd.values()) {
      if (g.length > 1) { g.forEach(x => { seen.add(x.v.cveID); rej.push({ cve: x.v.cveID, from: 'CISA KEV（' + x.v.dateAdded + ' 收录）', why: '同一产品（' + x.v.product + '）这段时间 KEV 收了 ' + g.length + ' 条，分不清新闻讲的是哪个' }); }); continue; }
      const x = g[0]; if (seen.has(x.v.cveID)) continue;
      seen.add(x.v.cveID);
      if (stateOf(x.v.cveID) && stateOf(x.v.cveID) !== 'PUBLISHED') { rej.push({ cve: x.v.cveID, from: 'CISA KEV（' + x.v.dateAdded + ' 收录）', why: 'CVE 记录状态是 ' + stateOf(x.v.cveID) + '，不显示' }); continue; }
      /* 窗口外、前后 30 天内，产品名同样出现在主条目里的其他 KEV 条目（KEV 里同一产品写法会变：「VMware vCenter」「VMware vCenter Server」） */
      const near = (kev || []).filter(v => v.cveID !== x.v.cveID && !kevHits.some(h => h.v === v) && !bigGeneric(v.vendorProject, v.product) && Math.abs(Date.parse(v.dateAdded + 'T00:00:00Z') - d) <= 30 * DAY &&
        (productIn(v.vendorProject, v.product, title) || productIn(v.vendorProject, v.product, body))).map(v => v.cveID + '（' + v.product + '，' + v.dateAdded + ' 收录）');
      const o = { cve: x.v.cveID, from: 'CISA KEV（' + x.v.dateAdded + ' 收录）', why: '产品「' + x.w + '」在主条目里' };
      if (near.length) o.near = near;
      ok.push(o);
    }
  }
  /* 主漏洞：标题里那个；否则唯一一个 KEV 收录的；挑不出来就没有（只写「涉及 N 个漏洞」） */
  let main = null;
  const inTitle = ok.filter(x => x.from === '主条目标题');
  if (inTitle.length === 1) main = inTitle[0].cve;
  else if (ok.length === 1) main = ok[0].cve;
  else { const k = ok.filter(x => kevBy.has(x.cve)); if (k.length === 1) main = k[0].cve; }
  return { cves: ok, main, rejected: rej };
}

/* ---------- 一条 CVE 的「怎么办」 ---------- */
function fixOf(cve, rec, ghsaList, kevEntry, fetchedAt) {
  const gh = (ghsaList || []).find(g => g && !g.withdrawn_at && (g.cve_id === cve || (g.identifiers || []).some(i => i.value === cve))) || null;
  const fromGh = branchesOfGhsa(gh ? [gh] : []), fromCve = branchesOfCve(rec);
  const groups = fromGh.length ? fromGh : fromCve;
  const af0 = (rec && rec.containers && rec.containers.cna && rec.containers.cna.affected || [])[0] || {};
  const vendor = (kevEntry && kevEntry.vendorProject) || af0.vendor || '', product = (kevEntry && kevEntry.product) || String(af0.product || af0.packageName || '').replace(/(\S)\s+\d[\d.\/]*(?:\s+AND\s.*)?$/, (m, a) => (/^microsoft$/i.test(af0.vendor || '') ? a : m));   // 微软把版本写进产品名（Microsoft .NET Framework 3.5）：没有 KEV 总产品名时去掉版本
  const adv = advisoryOf(rec, gh, af0.vendor || vendor, af0.product || product, af0.packageName || (fromGh[0] && fromGh[0].pkg) || '');
  const o = { cve, vendor, product, groups, versionsFrom: fromGh.length ? 'ghsa' : fromCve.length ? 'cve' : null, advisory: adv, cveUrl: 'https://www.cve.org/CVERecord?id=' + cve, at: fetchedAt || null };
  if (kevEntry) o.kev = { added: kevEntry.dateAdded, url: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search=' + cve, due: kevEntry.dueDate || '' };
  return o;
}
const okFix = f => !!(f && (f.groups.length || f.advisory || f.kev));
/* 版本范围写成人话（12-23 AISecSight：不直接显示 >=、<）：「0.43.0 起、0.55.0 之前」「0.17.0 之前」「0.126.3 及更早」；
   英文 "from 0.43.0, before 0.55.0" / "before 0.17.0" / "0.126.3 and earlier"。认不出的照原样 */
function humanRange(r, E) {
  const toks = [...String(r || '').matchAll(/(>=|<=|>|<|=)\s*([^,]+?)\s*(?=,|$)/g)];
  if (!toks.length || toks.map(t => t[0]).join(',').replace(/\s/g, '') !== String(r).replace(/\s/g, '')) return String(r || '');
  const W = { '>=': E ? v => 'from ' + v : v => v + ' 起', '>': E ? v => 'after ' + v : v => v + ' 之后', '<': E ? v => 'before ' + v : v => v + ' 之前', '<=': E ? v => v + ' and earlier' : v => v + ' 及更早', '=': v => v };
  return toks.map(t => W[t[1]](t[2])).join(E ? ', ' : '、');
}
/* 记录里产品名或版本带「 AND 」的（微软：「.NET Framework 3.5 AND 4.8」，version 写产品版本、lessThan 写「2.0.50727.9077 AND 4.8.4813.0」这种文件版本）：
   读者看不懂，展开只列产品版本（照记录去重），不写文件版本号，末尾写「修复后的版本号见官方公告」（12-23 AISecSight） */
const AND_RE = /\sAND\s/;
const isAndMode = f => f.versionsFrom === 'cve' && f.groups.some(g => AND_RE.test(g.product || '') || g.branches.some(b => AND_RE.test(String(b.affected || '') + ' ' + String(b.fixed || ''))));
function andProducts(groups) {
  const names = [...new Set(groups.map(g => String(g.product || '').trim()).filter(Boolean))];
  const ws = names.map(n => n.split(/\s+/));
  let k = 0; while (ws.every(w => w[k] != null && w[k] === ws[0][k] && !/^\d/.test(w[k]))) k++;
  if (k < 2) return names;   // 没有共同的产品名前缀：逐个列
  const vs = [...new Set(ws.flatMap(w => w.slice(k).join(' ').split(/\s+AND\s+|\s*\/\s*|,\s*/)).map(x => x.trim()).filter(Boolean))].sort(vcmp);
  return [ws[0].slice(0, k).join(' ') + ' ' + vs.join(E_SEP)];
}
const E_SEP = '、';
/**
 * 一行（短）和展开（全）：lang 'zh' | 'en'；text：主条目文字（挑新闻点名的产品用）。只写有的部分；什么都没有返回 null。
 * 单行：只写新闻点名的产品（都没点名时算全部）；一个分支照写「影响 …，修复 …」；多个分支都有修复、修复版本合计不超过 6 个且是同一产品，写全部修复版本；
 * 其余写「影响 <产品> 多个版本，具体见官方公告」（没有官方公告时「具体见 CVE 记录」）（12-23 AISecSight：只放第一条分支，用旧版本的人会以为自己没事）。
 * 返回 { short, branches（展开里「受影响版本」逐条）, note（展开末尾的说明，可无）, links }
 */
const FIX_MAX = 6;
function lineOf(f, lang, extra, text) {
  if (!okFix(f)) return null;
  const E = lang === 'en';
  const nameOf = g => g.pkg || g.product || '';
  const fmt = (name, b) => {
    const parts = [];
    if (b.affected) parts.push((E ? 'Affected: ' : '影响 ') + (name ? name + ' ' : '') + humanRange(b.affected, E));
    if (b.fixed) parts.push((E ? (b.affected ? 'fixed in ' : 'Fixed in ') : '修复 ') + (b.affected || !name ? '' : name + ' ') + b.fixed);
    return parts.join(E ? '; ' : '，');
  };
  const advT = f.advisory ? (f.advisory.kind === 'ghsa' ? (E ? 'the GitHub advisory' : 'GitHub 安全公告') : (E ? 'the vendor advisory' : '官方公告')) : (E ? 'the CVE record' : 'CVE 记录');
  const advZ = /^[A-Za-z]/.test(advT) ? ' ' + advT : advT;   // 中文里接英文词前空一格：「具体见 CVE 记录」
  const andMode = isAndMode(f);
  let br = [], note = '';
  if (andMode) { br = andProducts(f.groups).map(p => (E ? 'Affected: ' + p.split(E_SEP).join(', ') : '影响 ' + p)); note = E ? 'See ' + advT + ' for the fixed build numbers' : '修复后的版本号见' + advZ; }
  else for (const g of f.groups) for (const b of g.branches) { const t = fmt(nameOf(g), b); if (t) br.push(t); }
  const named = text ? f.groups.filter(g => { const n = nameOf(g); return n && (wordIn(n, text) || productIn(g.vendor, g.product, text)); }) : [];
  const prim = named.length ? named : f.groups;
  let names = [...new Set(prim.map(nameOf).filter(Boolean))];
  /* 新闻没点名、记录里又列了好几个产品（微软的 .NET Framework 3.5 AND 4.8、3.5 AND 4.7.2…）：用 KEV / 记录给的总产品名 */
  if (!named.length && names.length > 1) names = [[f.vendor && !wordIn(f.vendor, f.product || '') ? f.vendor : '', f.product].filter(Boolean).join(' ') || names[0]];
  const pb = []; prim.forEach(g => g.branches.forEach(b => { if (b.affected || b.fixed) pb.push({ name: nameOf(g), b }); }));
  const nFix = pb.reduce((n, x) => n + (x.b.fixed ? x.b.fixed.split(/\s+\/\s+/).length : 0), 0);
  const many = () => (E ? 'Affects multiple versions' + (names.length ? ' of ' + names.join(', ') : '') + '; see ' + advT : '影响 ' + (names.length ? names.join('、') + ' ' : '') + '多个版本，具体见' + advZ);
  let one = '';
  if (andMode) one = many();
  else if (pb.length === 1) one = fmt(pb[0].name, pb[0].b);
  else if (pb.length > 1 && names.length <= 1 && pb.every(x => x.b.fixed) && nFix <= FIX_MAX) one = (E ? 'Fixed in ' : '修复 ') + (names[0] ? names[0] + ' ' : '') + pb.map(x => x.b.fixed).join(' / ');
  else if (pb.length > 1) one = many();
  const tail = [];
  tail.push(f.advisory ? { t: f.advisory.kind === 'ghsa' ? (E ? 'GitHub advisory' : 'GitHub 安全公告') : (E ? 'Vendor advisory' : '官方公告'), u: f.advisory.url, k: f.advisory.kind } : { t: E ? 'CVE record' : 'CVE 记录', u: f.cveUrl });
  if (f.kev) tail.push({ t: E ? 'Exploited (CISA KEV, ' + f.kev.added + ')' : '已被利用（CISA KEV，' + f.kev.added.slice(5) + ' 收录）', u: f.kev.url });
  const head = f.cve + (extra ? (E ? ' and ' + extra + ' more' : ' 等 ' + (extra + 1) + ' 个') : '');
  const o = { short: [head, one].filter(Boolean).join(' · '), branches: br, links: tail };
  if (note) o.note = note;
  return o;
}

/* ---------- 取数（缓存、限时、限次） ---------- */
async function getJSON(url, timeoutMs, fetchImpl) {
  const r = await (fetchImpl || fetch)(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs || 8000) });
  if (r.status === 404) return { notFound: true };
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return { data: await r.json() };
}
/**
 * cache：{ kev: { at, list }, cve: { [id]: { at, ok, rec, ghsa, err } } }（调用方负责存盘）。opts：{ now, maxReq（本轮最多发几次请求，默认 30）, fetch（测试用）, timeoutMs }
 * 返回 { cache, used（发了几次请求）, errors }
 */
async function refresh(cache, cves, opts) {
  opts = opts || {};
  const now = opts.now || Date.now(), maxReq = opts.maxReq == null ? 30 : opts.maxReq, F = opts.fetch;
  const deadline = opts.deadline || Infinity, clock = opts.clock || Date.now;   // 整轮限时：过了 deadline 不再发新请求
  cache = cache || {}; cache.cve = cache.cve || {};
  /* GitHub 未登录每小时 60 次（按 IP），留余量：每小时最多 GH_PER_HOUR 次，按整点记在缓存里 */
  const hour = new Date(now).toISOString().slice(0, 13), ghMax = opts.ghPerHour == null ? GH_PER_HOUR : opts.ghPerHour;
  if (!cache.gh || cache.gh.h !== hour) cache.gh = { h: hour, n: 0 };
  let used = 0, fetched = 0; const errors = [];
  const room = () => used < maxReq && clock() < deadline;
  if (room() && (!cache.kev || now - Date.parse(cache.kev.at) >= DAY)) {
    used++;
    try {
      const get = async u => { const x = await getJSON(u, opts.timeoutMs || 15000, F); if (!(x.data && Array.isArray(x.data.vulnerabilities) && x.data.vulnerabilities.length)) throw new Error(x.notFound ? 'HTTP 404' : '格式不对'); return x; };
      let r;
      try { r = await get(KEV_URL); }
      catch (e) { if (!room()) throw e; used++; try { r = await get(KEV_URL2); } catch (e2) { throw new Error(e.message + '；GitHub 副本 ' + e2.message); } }
      cache.kev = { at: new Date(now).toISOString(), version: r.data.catalogVersion || '', list: r.data.vulnerabilities.map(v => ({ cveID: v.cveID, vendorProject: v.vendorProject, product: v.product, dateAdded: v.dateAdded, dueDate: v.dueDate })) };
      fetched++;
    }
    catch (e) { errors.push('KEV：' + e.message); if (cache.kev) cache.kev.tried = new Date(now).toISOString(); }
  }
  for (const id of cves) {
    const c = cache.cve[id];
    const pub = c && c.ok && Date.parse(c.published || '') || 0;
    const ttl = !c ? 0 : !c.ok ? DAY : (now - pub < 14 * DAY ? DAY : 7 * DAY);
    if (c && now - Date.parse(c.tried || c.at) < ttl) continue;
    if (used + 2 > maxReq || clock() >= deadline) break;
    if (cache.gh.n >= ghMax) { errors.push('GitHub 本小时已用 ' + cache.gh.n + ' 次，余下的下轮再取'); break; }
    const n = { tried: new Date(now).toISOString() };
    try {
      used++; const r = await getJSON('https://cveawg.mitre.org/api/cve/' + id, opts.timeoutMs, F);
      used++; cache.gh.n++; const g = await getJSON('https://api.github.com/advisories?cve_id=' + id, opts.timeoutMs, F).catch(e => ({ err: e.message }));
      if (!r.notFound && !(r.data && r.data.cveMetadata)) throw new Error('CVE 记录格式不对');
      if (r.notFound) Object.assign(n, { ok: false, err: 'CVE 记录不存在' });
      else Object.assign(n, { ok: true, at: n.tried, rec: slimRec(r.data), published: (r.data.cveMetadata || {}).datePublished || '', ghsa: g.err ? (c && c.ghsa) || null : slimGhsa(g.data || []) });
      if (g.err) errors.push(id + ' GitHub：' + g.err);
      if (n.ok) fetched++;
    } catch (e) { Object.assign(n, { ok: false, err: e.message }); errors.push(id + '：' + e.message); }
    /* 失败沿用上次成功的（记下这次没取到） */
    cache.cve[id] = !n.ok && c && c.ok ? Object.assign({}, c, { tried: n.tried, lastErr: n.err }) : n;
  }
  return { cache, used, fetched, errors };
}
/* 缓存只存用到的几段（记录原文太大） */
const slimRec = d => ({ cveMetadata: { cveId: d.cveMetadata && d.cveMetadata.cveId, datePublished: d.cveMetadata && d.cveMetadata.datePublished, dateUpdated: d.cveMetadata && d.cveMetadata.dateUpdated, assignerShortName: d.cveMetadata && d.cveMetadata.assignerShortName, state: d.cveMetadata && d.cveMetadata.state },
  containers: { cna: { affected: ((d.containers || {}).cna || {}).affected || [], references: (((d.containers || {}).cna || {}).references || []).map(r => ({ url: r.url, tags: r.tags })) } } });
const slimGhsa = list => (Array.isArray(list) ? list : []).map(g => ({ ghsa_id: g.ghsa_id, cve_id: g.cve_id, html_url: g.html_url, published_at: g.published_at, withdrawn_at: g.withdrawn_at || null, vulnerabilities: (g.vulnerabilities || []).map(v => ({ package: v.package, vulnerable_version_range: v.vulnerable_version_range, first_patched_version: v.first_patched_version })) }));

/** 一张卡片的结果：{ cves, main, rejected, fixes: [fixOf…], line: { zh, en } | null, why（不显示的原因） } */
function forCard(it, lede, cache) {
  const kev = (cache && cache.kev && cache.kev.list) || [];
  const rec = id => { const c = cache && cache.cve && cache.cve[id]; return c && c.ok ? c.rec : null; };
  const idf = identify(it, lede, kev, rec);
  const text = [it.title, it.titleZh, it.titleEn, it.summary, it.summaryZh, it.summaryEn, lede].filter(Boolean).join(' ');
  const kevBy = new Map(kev.map(v => [v.cveID, v]));
  const fixes = idf.cves.map(x => { const c = cache && cache.cve && cache.cve[x.cve]; return Object.assign(fixOf(x.cve, rec(x.cve), c && c.ghsa, kevBy.get(x.cve), c && (c.at || c.tried)), { from: x.from, why: x.why }); });
  const res = Object.assign({}, idf, { fixes, line: null, why: '' });
  if (!idf.cves.length) { res.why = idf.rejected.length ? [...new Set(idf.rejected.map(x => x.why.replace(/（[^）]*）$/, '').replace(/^同一产品（[^）]*）/, '同一产品')))].join('；') : '没有找到能和新闻对上的 CVE'; return res; }
  const usable = fixes.filter(okFix);
  if (!usable.length) { res.why = 'CVE 记录、GitHub 公告、KEV 都没取到可用信息'; return res; }
  const main = idf.main && fixes.find(f => f.cve === idf.main);
  if (main && okFix(main)) res.line = { zh: lineOf(main, 'zh', fixes.length - 1, text), en: lineOf(main, 'en', fixes.length - 1, text), more: fixes.filter(f => f !== main).map(f => ({ zh: lineOf(f, 'zh', 0, text), en: lineOf(f, 'en', 0, text) })).filter(x => x.zh) };
  else {
    /* 挑不出主漏洞：写几个、其中几个已被利用（12-23 AISecSight：光写「涉及 2 个漏洞」没有信息量） */
    const n = fixes.length, k = fixes.filter(f => f.kev).length;
    const zh = '涉及 ' + n + ' 个漏洞' + (k && k === n ? '，均已被利用（CISA KEV）' : k ? '，其中 ' + k + ' 个已被利用（CISA KEV）' : '');
    const en = n + ' vulnerabilities' + (k && k === n ? ', all exploited (CISA KEV)' : k ? ', ' + k + ' exploited (CISA KEV)' : '');
    res.line = { zh: { short: zh, branches: [], links: [] }, en: { short: en, branches: [], links: [] }, more: usable.map(f => ({ zh: lineOf(f, 'zh', 0, text), en: lineOf(f, 'en', 0, text) })) };
  }
  return res;
}

/* ---------- 接入：发布时挂到卡片上、发布后取数 ----------
 * 取数（run）在 worker 发布之后跑，不拖慢发布：读刚写出的安全动态当前列表和往期里近 RECENT_DAYS 天的卡片，认出候选 CVE，
 *   按缓存过期情况取 CVE 记录、GitHub 公告、KEV（每轮限时 RUN_BUDGET_MS、限 MAX_REQ 次请求、GitHub 每小时 GH_PER_HOUR 次；两轮之间至少隔 RUN_GAP_MS）。
 *   缓存在 state/vulnfix.json（不进公开目录）；失败沿用上次成功的。取到新数据时让 worker 下一轮重新发布。
 * 挂卡片（attach）在发布时做，只读缓存、不发请求：安全动态当前列表，和往期里近 30 天的卡片（更早的不回头改）。
 *   公开数据里只放页面和接口用得到的：fix = { v, zh, en, d }；zh / en：{ s 单行, l 链接 [{ t, u }], b 受影响版本（展开）, n 说明, m 其余漏洞 [{ s, l, b, n }] }；
 *   d：结构化（接口用）[{ id, rec, kev（KEV 收录日）, adv（公告链接）, p: [{ p 产品, a 受影响范围, f 修复版本 }] }]。不放 rejected、why、from。 */
const RECENT_DAYS = 30, RUN_GAP_MS = 10 * 60e3, RUN_BUDGET_MS = 45e3, MAX_REQ = 20;
const statePath = () => require('path').join(require('./store').STATE_DIR, 'vulnfix.json');
const loadCache = () => require('./store').readJSON(statePath(), null) || {};
/** 哪些卡片加：讲某个具体漏洞的（含「该漏洞正被利用」的事件，标签是漏洞还是事件都行）；研究、汇总、评论、治理条目不加 */
function eligible(card) {
  if (!card || card.gov || !card.title) return false;
  const WP = require('./weekly-pick');
  const t = [card.title, card.titleZh, card.summary, card.summaryZh].concat((card.also || []).map(a => a && a.title)).join(' ');
  if (!(WP.isVuln(card) || WP.isInc(card) || cvesIn(t).length || NICKNAMES.some(n => n.re.test(t)))) return false;
  return !(WP.isResearch(card) || WP.isRoundup(card) || WP.isComment(card));
}
/** forCard 的结果 → 公开字段；不显示时返回 null */
function pubOf(res) {
  if (!res || !res.line || !res.line.zh) return null;
  const side = l => { const o = { s: l.short }; if ((l.links || []).length) o.l = l.links.map(x => ({ t: x.t, u: x.u })); if ((l.branches || []).length) o.b = l.branches; if (l.note) o.n = l.note; return o; };
  const o = { v: 1, zh: side(res.line.zh), en: side(res.line.en) };
  const more = (res.line.more || []).filter(m => m && m.zh && m.en);
  if (more.length) { o.zh.m = more.map(m => side(m.zh)); o.en.m = more.map(m => side(m.en)); }
  o.d = res.fixes.filter(okFix).map(f => {
    const x = { id: f.cve, rec: f.cveUrl };
    if (f.kev) x.kev = f.kev.added;
    if (f.advisory) x.adv = f.advisory.url;
    const p = []; f.groups.forEach(g => g.branches.forEach(b => p.push(Object.assign({ p: g.pkg || g.product || '' }, b.affected ? { a: b.affected } : {}, b.fixed ? { f: b.fixed } : {}))));
    if (p.length) x.p = p;
    return x;
  });
  return o;
}
/**
 * 发布时给卡片挂 fix（就地改）。opts：{ cache（默认读 state/vulnfix.json）, since（这之前的卡片不动） }。
 * 在范围内、该有就挂、不该有（或缓存里没数据）就去掉；单张出错跳过。返回挂上的张数
 */
function attach(cards, opts) {
  opts = opts || {};
  const cache = opts.cache || loadCache();
  let n = 0;
  for (const c of cards || []) {
    if (!c) continue;
    if (opts.since && !(Date.parse(c.date) >= opts.since)) continue;
    if (c.fix && c.fix.by === 'manual') { n++; continue; }   // 手写的「怎么办」不覆盖（2026-12-28，见 publish.js STORY_MERGE 的 main.fix）
    let fx = null;
    try { if (eligible(c)) fx = pubOf(forCard(c, '', cache)); } catch (e) { fx = null; }
    if (fx) { c.fix = fx; n++; } else delete c.fix;
  }
  return n;
}
/** 卡片里可能要查的 CVE：文中、另有报道里的编号，俗名表，KEV 按产品名认出的（不查记录先认，查完再按产品核） */
function candidates(cards, kev) {
  const out = new Set();
  for (const c of cards) {
    if (!eligible(c)) continue;
    cvesIn([c.title, c.titleZh, c.summary, c.summaryZh].concat((c.also || []).map(a => a && [a.title, a.titleZh].join(' '))).join(' ')).forEach(x => out.add(x));
    identify(c, '', kev || [], () => null).cves.forEach(x => out.add(x.cve));
  }
  return [...out];
}
/**
 * worker 发布后调用：取数并存缓存。opts：{ now, fetch（测试用）, cards（测试用，默认读公开数据文件）, force（不管两轮间隔） }。
 * 返回 { skipped?, used, fetched, errors, changed, line }；出错由调用方记日志，不影响发布
 */
async function run(opts) {
  opts = opts || {};
  const store = require('./store'), path = require('path');
  const now = opts.now || Date.now(), since = now - RECENT_DAYS * DAY;
  const cache = loadCache();
  if (!opts.force && cache.lastRun && now - Date.parse(cache.lastRun) < RUN_GAP_MS) return { skipped: true, used: 0, fetched: 0, errors: [], changed: false, line: '' };
  const cards = (opts.cards || [].concat(...['model-safety-data.json', 'model-safety-archive.json'].map(f => (store.readJSON(path.join(store.DATA_DIR, f), null) || {}).items || [])))
    .filter(c => c && Date.parse(c.date) >= since).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const t0 = Date.now(), base = { now, fetch: opts.fetch, deadline: t0 + (opts.budgetMs || RUN_BUDGET_MS), timeoutMs: opts.timeoutMs }, max = opts.maxReq || MAX_REQ;
  /* 先更新 KEV（KEV 按产品名认的候选要用最新的 KEV），再取各 CVE；两步共用本轮的请求数 */
  const r0 = await refresh(cache, [], Object.assign({ maxReq: max }, base));
  const ids = candidates(cards, (r0.cache.kev && r0.cache.kev.list) || []);
  const r1 = await refresh(r0.cache, ids, Object.assign({ maxReq: Math.max(0, max - r0.used) }, base));
  const r = { cache: r1.cache, used: r0.used + r1.used, fetched: r0.fetched + r1.fetched, errors: r0.errors.concat(r1.errors) };
  /* 缓存里只留近期卡片还用得到的 CVE（加上 60 天内取过的），不无限长大 */
  const keep = new Set(ids);
  for (const id of Object.keys(r.cache.cve)) { const e = r.cache.cve[id]; if (!keep.has(id) && now - Date.parse(e.tried || e.at || 0) > 60 * DAY) delete r.cache.cve[id]; }
  r.cache.lastRun = new Date(now).toISOString();
  if (r.errors.length) r.cache.lastErrors = r.errors.slice(0, 10); else delete r.cache.lastErrors;
  store.writeJSON(statePath(), r.cache, false);
  const line = r.used ? '漏洞「怎么办」取数：候选 ' + ids.length + ' 个 CVE，请求 ' + r.used + ' 次，取到 ' + r.fetched + (r.errors.length ? '，出错 ' + r.errors.length + '（' + r.errors.slice(0, 2).join('；') + '）' : '') : '';
  return { used: r.used, fetched: r.fetched, errors: r.errors, changed: r.fetched > 0, line };
}

module.exports = { eligible, pubOf, attach, candidates, run, RECENT_DAYS, RUN_GAP_MS, GH_PER_HOUR, statePath, humanRange, isAndMode, andProducts, NICKNAMES, bigGeneric, FIX_MAX, cvesIn, nameTokens, phrasesOf, productIn, VULN_WORD, branchesOfCve, branchesOfGhsa, ownLink, advisoryOf, identify, fixOf, okFix, lineOf, refresh, forCard, slimRec, slimGhsa, KEV_URL, KEV_URL2, UA };
