/**
 * 图片说明 / 图片署名的识别与去除（2026-12-13 内容检查：Piedmont Exedra 转载 CalMatters 的加州 AI 法案稿，简述开头是图片说明
 * 「Demonstrators gather for the “Ban RSI” rally … Photograph by José Luis Villegas by CalMatters」，中文译成「2026年12月7日，示威者在萨克拉门托州议会大厦聚集……」）。
 * 用在三处：enrich.js 抓正文段落时跳过整段图片说明、已存摘录开头是图片说明的重抓；translate.js 旧摘要译文是图片说明的重译；publish.js 显示时兜底去掉。
 * 规则在 2026-12-13 线上数据（当前列表 + 往期 + 白皮书，2221 段摘要）上验过：命中 7 段 / 5 篇，误伤 0。
 * 同日复审加「上图：」「下图：」开头（只认开头）：本机全部数据快照去重后 10712 段，含「上图 / 下图」的只有 House.gov 那 1 段，命中 1、误伤 0。
 * 不认：单独的「Getty Images」（也是公司名）、句中插入的「——图为他……——」、AI 事件库摘录（incidentdatabase.ai/cite/）。
 */
'use strict';
const MON = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';
const NAME = "(?!(?:At|The|In|On|A|An|As|For|With|This|That|It|During|Earlier|Previously|Recently|Source)\\b)\\p{Lu}[\\p{L}\\p{M}'’.\\-]*";   // 人名、机构名里的一个词（首字母大写，可带重音字母：José）
/* 英文署名：Photo by 人名（最多 4 个词）[by / for / via / / 机构（1 个词，可带 Images / Photo / News）] [(Xinhua)]；(Photo: …)；Photo credit: …；句首 Credit: …；
   via Getty Images / / Getty Images / (Getty Images)；AP Photo/人名。单独的「Getty Images」不算（也是公司名：「Getty Images 在英国对 Stability AI 的版权上诉中败诉」） */
const EN_CREDIT = '(?:Photo(?:graph)?s?|Image|Picture|Illustration|Video)\\s+(?:by|courtesy of)\\s+(?:' + NAME + '\\s*){1,4}(?:(?:by|for|via|/)\\s*' + NAME + '(?:\\s+(?:Images|Photo|News|Press))?)?(?:\\s*\\([^)]{1,30}\\))?'
  + '|\\(\\s*(?:Photo|Image|Picture|Credit)s?\\s*[:：][^)]{0,80}\\)'
  + '|\\[\\s*(?:Photo|Image|Picture)s?\\s*(?:[:：/]|by\\b|courtesy\\b)[^\\]]{0,80}\\]'   // 方括号署名：China.org.cn、China Daily 的「[Photo/Xinhua]」（2026-12-28）
  + '|(?:Photo|Image|Picture)\\s+credits?\\s*[:：]\\s*(?:' + NAME + '\\s*){1,4}'
  + '|(?:^|(?<=[.!?]\\s))Credit\\s*:\\s*(?:' + NAME + '\\s*){1,4}'
  + '|(?:via|/)\\s*(?:Getty Images|Shutterstock|iStock(?:photo)?)\\b|\\(\\s*(?:Getty Images|Shutterstock|iStock(?:photo)?)\\s*\\)|\\bAP Photo(?:\\s*/\\s*(?:' + NAME + '\\s*){1,3})?';   // 单独的 Shutterstock 也是公司名（AI 训练数据授权新闻），同 Getty Images 只认「via / 斜杠 / 括号」署名写法
/* 中文署名：图片来源：视觉中国 / 图源：… / 摄影：… / 题图：…（后面只认常见署名，或到标点 / 空白为止的 1–8 个字）、某某供图、（图：…）、
   「（某某/POLITICO 经美联社图片）」、「新华社记者某某摄」、跟在句末后面的「视觉中国」 */
const ZH_CREDIT = '(?:图片来源|图源|摄影|题图)\\s*[:：／/]\\s*(?:视觉中国|新华社|中新社|人民视觉|东方IC|IC ?photo|Getty Images|受访者供图|网络|资料图|AI ?生成|[^。；;\\s，,]{1,8}?(?=[。；;\\s，,]|$))'
  + '|[^\\s。，,（(]{0,12}(?<![提可])供图(?=[\\s。，,；;）)]|$)|（图\\s*[:：][^）]{0,30}）|[（(][^（）()]{0,40}(?:经|via)\\s*(?:美联社|路透社|法新社|盖蒂|Getty)[^（）()]{0,6}图片[）)]'
  + '|(?:新华社|中新社|人民日报|人民网|央视|本报)?记者\\s*[\\p{Script=Han}·]{2,8}\\s*摄(?=[\\s。，,；;）)]|$)|(?<=[。：:）)]\\s*)视觉中国(?=[\\s。）)]|$)';   // 「供图 / 摄 / 视觉中国」后面要是标点、空白或结尾：不认「提供图像」「记者调查发现摄像头」「视觉中国发布公告」（2026-12-13 收紧）
const CREDIT_RE = new RegExp('(?:' + EN_CREDIT + '|' + ZH_CREDIT + ')', 'u');
/* 中文图片说明句：句首（开头、句末标点或空白之后）以「图为」开头的整句；「——图为他……——」这种句中插入语不算 */
const ZH_TUWEI = /(?:^|(?<=[。！？\s]))图为[^。！？—]{2,120}[。！？]/u;
/* 英文对应：句首「Pictured here / above is / are …」（中文稿机器译文里的「图为」） */
const EN_TUWEI = /(?:^|(?<=[.!?]\s))Pictured (?:here |above |below )?(?:is |are )?[^.!?]{2,200}[.!?](?=\s|$)/;
/* 英文图片说明句：开头 12 个词内有现在时的场景动词（gather / attends / speaks …），句末「on 月 日, 年.」——新闻正文首句一般用过去时（gathered / said） */
const SCENE_EN = new RegExp('^(?:[^.!?]{0,120}?\\b(?:gather|gathers|attend|attends|speak|speaks|listen|listens|hold|holds|stand|stands|walk|walks|pose|poses|look on|looks on|wave|waves|arrive|arrives|march|marches|rally|rallies|protest|protests|sit|sits|testif(?:y|ies)|talk|talks|deliver|delivers|watch|watches|wait|waits|demonstrate|demonstrates|interact|interacts)\\b)[^.!?]{0,200}\\bon ' + MON + ' \\d{1,2}, \\d{4}\\.(?=\\s|$)');
/* 英文图片说明句：「… is pictured / is seen at …, Sept. 7, 2025.」（2026-12-28：China.org.cn 人工智能法草案一稿，摘要成了机器人展会的图片说明） */
const PIC_EN = new RegExp('^[^.!?]{3,200}?\\b(?:is|are) (?:pictured|seen)\\b[^.!?]{0,260}?[,\\s](?:on )?' + MON + ' \\d{1,2}, \\d{4}\\.(?=\\s|$)');
/* 中文译文的图片说明：开头「YYYY年M月D日，……聚集 / 出席 / 抵达……。」、整句没有「表示 / 称 / 说」这类转述（「MI6 负责人……发表讲话时表示……」是正文导语）；只用于译自外文的条目 */
const SCENE_ZH = /^\s*(?:报道\s*双语\s*)?\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*[，,](?:(?![。！？]).){0,80}?(?:聚集|集会|出席|参加|抗议|示威|游行|合影|亮相|走过|站在|坐在|聆听|等候|挥手|抵达)(?:(?![。！？]).){0,80}[。！？]/u;
const REPORT_ZH = /表示|称|说|指出|宣布|警告|认为|强调|透露|呼吁/;
/* 中文「上图：」「下图：」开头的说明句（全角、半角冒号都算），到第一个句末标点或换行为止（2026-12-13 复审：House.gov「Gottheimer Discusses AI Policy…」的往期摘要整段是
   「上图：戈特海默在宾夕法尼亚大学与……就人工智能政策进行讨论。」）。只认摘要 / 段落开头：「如上图所示」、句中的「上图：」、单独的「图：」都不算 */
const ZH_SHANGTU = /^\s*[上下]图\s*[:：][^。！？\n]{1,150}(?:[。！？]|\n|$)/u;
const ZH_BARE = /[（(]\s*图片来源\s*[)）]/;
const sentCount = s => (String(s).match(/[.!?](?=\s|$)|[。！？]/g) || []).length;

/** 开头是不是图片说明：{ kind, match, start?, end } 或 null（end = 要去掉的部分在原文里的结束位置） */
function captionWhy(text, opts) {
  const s = String(text || '');
  if (/incidentdatabase\.ai\/cite\//.test(s)) return null;   // AI 事件库的摘录（编辑摘的，含图片说明也照原样）不动
  const head = s.slice(0, 400);
  /* ⓪ 开头「上图：……。」「下图：……。」：去掉这一句和紧跟的署名 */
  const u = ZH_SHANGTU.exec(s);
  if (u) {
    let end = u[0].length;
    const inner = CREDIT_RE.exec(u[0]);   // 说明句没有句号、署名后面直接接正文（「上图：发布会现场（新华社记者张三摄）工信部发布……。」）：到署名为止，不吃掉正文
    if (inner) end = inner.index + inner[0].length;
    else { const c = new RegExp('^\\s*(?:' + ZH_CREDIT + '|' + EN_CREDIT + ')', 'u').exec(s.slice(end)); if (c) end += c[0].length; }
    return { kind: 'shangtu', match: s.slice(0, end).trim(), end };
  }
  /* ① 中文「图为……。」（句首，前 400 字内）：只去掉这一句和紧跟的署名，前面的正文保留 */
  const t = ZH_TUWEI.exec(head) || EN_TUWEI.exec(head);
  if (t) { let end = t.index + t[0].length; const c = new RegExp('^\\s*(?:' + ZH_CREDIT + '|' + EN_CREDIT + ')', 'u').exec(s.slice(end)); if (c) end += c[0].length; return { kind: 'tuwei', match: t[0], start: t.index, end }; }
  /* ② 署名在前 400 字内，署名前面最多两句（图片说明一般一两句）：去掉开头到署名结束 */
  const m = CREDIT_RE.exec(head);
  if (m && sentCount(head.slice(0, m.index)) <= 2) return { kind: 'credit', match: m[0].trim(), end: m.index + m[0].length };
  /* ③ 英文说明句在开头（往期存档的英文摘要被截短，后面的署名常常不在了） */
  const e = SCENE_EN.exec(s) || PIC_EN.exec(s);
  /* 说的是将来的事（「The law takes effect / holds … starting on Jan. 1, 2027.」）不是图片说明 */
  if (e && !/\b(?:will|would|takes? effect|effective|deadline|due|starting|begins?|scheduled|expected|plans?|set to)\b/i.test(e[0])) return { kind: 'scene', match: e[0].slice(0, 160), end: e[0].length };
  /* ④ 译文开头的说明句 */
  if (opts && opts.translated) { const z = SCENE_ZH.exec(s); if (z && !REPORT_ZH.test(z[0])) return { kind: 'sceneZh', match: z[0], end: z[0].length }; }
  const b = ZH_BARE.exec(head); if (b && sentCount(head.slice(0, b.index)) <= 2) return { kind: 'credit', match: b[0], end: b.index + b[0].length };
  return null;
}
/** 去掉开头的图片说明与署名；剩下的不足 20 个字返回 ''（调用方按没有摘要处理） */
function stripCaption(text, opts) {
  let s = String(text || '').trim(), changed = false;
  for (let i = 0; i < 3; i++) {
    const w = captionWhy(s, opts);
    if (!w) break;
    changed = true;
    s = w.start != null ? s.slice(0, w.start) + s.slice(w.end) : s.slice(w.end);
    /* 说明句之后紧跟的署名（「… on Dec. 7, 2026. The rally calls on … Photograph by …」第二句之后才是署名）也一起去掉 */
    if (w.kind === 'scene') { const c = CREDIT_RE.exec(s.slice(0, 300)); if (c && sentCount(s.slice(0, c.index)) <= 1) s = s.slice(c.index + c[0].length); }
    s = s.replace(/^[\s,，.。;；:：)）\]—–-]+/, '').trim();
  }
  if (!changed) return String(text || '');   // 没有图片说明：原样返回（短摘要不受影响）
  return s.replace(/\(?https?:\/\/\S+\)?/g, '').replace(/[\s\p{P}]/gu, '').length >= 20 ? s : '';
}
/** 整段都是图片说明（说明句 + 署名，去掉后不剩正文）：抓正文段落时跳过这一段 */
const isCaptionPara = (p, opts) => !!captionWhy(p, opts) && !stripCaption(p, opts);
const CREDIT_ANY = /photo(?:graph)?s?\s+(?:by|courtesy)|image\s+(?:by|courtesy)|photo credit|getty images|ap photo|图片来源|图源|摄影[:：]|供图|视觉中国|图为|记者\S{0,8}摄/i;
module.exports = { CREDIT_RE, EN_CREDIT, ZH_CREDIT, SCENE_EN, PIC_EN, SCENE_ZH, ZH_TUWEI, EN_TUWEI, ZH_SHANGTU, captionWhy, stripCaption, isCaptionPara, CREDIT_ANY };
