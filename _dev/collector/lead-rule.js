'use strict';
/**
 * 安全动态：哪些不算「漏洞与事件」、哪些不当「今日头条」（2026-12-24 HL1224）。
 * 起因：12-24 头条是一篇芯片设计论文（arXiv，1 个来源，推荐度 88，标「漏洞与事件」）；「Palo Alto Networks 将收购 Terra Security」首页标「安全事件」。
 * 判断用每周要点选题同一套关键词（weekly-pick.js kw），只看标题。
 */
const W = require('./weekly-pick'), k = W.kw;
/* 收购、并购：公司新闻 */
const BIZ_RE = /收购|并购|\bto (?:buy|acquire)\b|\bacquir(?:e|es|ed|ing)\b|\bacquisition\b/i;
/* 标题在讲一个具体的漏洞或攻击：带「分析」「详解」「警告」也还是漏洞与事件 */
const CONCRETE_RE = /CVE-\d|0-?day|零日|\bRCE\b|远程代码执行|攻击链|利用链|漏洞[^，。]{0,4}(分析|复现|详解)|漏洞发布|详解[^，。]{0,20}漏洞|打瘫|瘫痪|攻陷|攻破了/i;
const isBiz = it => BIZ_RE.test(W.T(it));
/** 归类时要从「漏洞与事件」改出来的：论文、收购、没讲具体事件的评论与产品发布 */
function notEvent(it) {
  if (isBiz(it) || k.paper(it)) return true;
  const t = W.T(it);
  return !k.happened(it) && !k.study(it) && !CONCRETE_RE.test(t) && (k.comment(it) || k.tool(it));
}
/** 当头条的先后：1 真实事件或漏洞，优先；-1 论文、收购、汇总稿、评论、产品发布，不当头条；0 其他 */
function leadRank(it) {
  if (isBiz(it) || k.paper(it) || k.roundup(it)) return -1;
  if (k.inc(it)) return 1;
  return notEvent(it) || k.comment(it) ? -1 : 0;
}
module.exports = { isBiz, notEvent, leadRank, BIZ_RE };
