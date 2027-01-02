/*!
 * AISecSight 安全洞察图谱模块（深色版）· 源文件 graph/src/aisec-graph.js
 * 原生 JS + three.js 0.160.1，由 _dev/graph-build/build.js 打包成 graph/aisec-graph.min.js（随站部署，不用 CDN）。
 * 对外：AisecGraph.mount(el, data, options) → 实例 API
 * data   = graph-sample.json 同结构（服务器每天生成）
 * layout = graph-layout.json（服务器每天预先算好的坐标；缺坐标的新点放在邻居旁边）
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, BufferGeometry, BufferAttribute,
  InstancedBufferGeometry, InstancedBufferAttribute, ShaderMaterial, Points, Mesh,
  LineLoop, LineSegments, Group, LineBasicMaterial, AdditiveBlending, DynamicDrawUsage,
  CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, NormalBlending,
  Vector3, Matrix4, Color, Quaternion, DataTexture, RepeatWrapping, LinearFilter, RGBAFormat, UnsignedByteType,
  OrthographicCamera,
} from 'three';

/* ======================================================================
 * 1. 常量：类型、颜色、关系
 * ==================================================================== */
const TYPE_GROUPS = [
  { key: 'law', name: '法规与标准', members: ['law'] },
  { key: 'qa', name: '合规问答', members: ['qa'] },
  { key: 'incident', name: 'AI 安全大事记', members: ['incident'] },
  { key: 'wp', name: '白皮书', members: ['wp'] },
  { key: 'news', name: '安全动态', members: ['news'] },
  { key: 'view', name: '海外观点', members: ['expert', 'post'] },
  { key: 'model', name: '模型', members: ['model'] },
];
const GROUP_OF = { law: 'law', qa: 'qa', incident: 'incident', wp: 'wp', news: 'news', expert: 'view', post: 'view', model: 'model' };
const HUB_GROUP = { region: 'law', topic: 'law', newsgroup: 'news', inccat: 'incident', org: 'wp', vendor: 'model' };
const HUB_NAME = { region: '法域', topic: '主题', newsgroup: '动态类别', inccat: '大事记类别', org: '发布机构', vendor: '模型厂商' };
const TYPE_NAME = { law: '法规与标准', qa: '合规问答', incident: 'AI 安全大事记', wp: '白皮书', news: '安全动态', expert: '海外专家', post: '海外观点', model: '模型' };
const SHELL = { law: 0, qa: 1, incident: 1, wp: 1, news: 2, expert: 2, post: 2, model: 2, region: 0, topic: 0, inccat: 1, org: 1, newsgroup: 2, vendor: 2 };
const REGIONS = [
  { key: 'intl', name: '国际' }, { key: 'eu', name: '欧盟' }, { key: 'cn', name: '中国' },
  { key: 'us', name: '美国' }, { key: 'apac', name: '亚太' }, { key: 'other', name: '其他国家' },
];
const REL = ['der', 'inf', 'con', 'co', 'fam'];
const GLOW = { headline: { code: 1, name: '今日头条', how: '最亮，每 3 秒一圈光环' }, hot: { code: 2, name: '近期热点', how: '较快闪烁' }, weekly: { code: 3, name: '上周要点', how: '较慢、柔和地闪' }, lawChange: { code: 4, name: '法规变更', how: '法规星缓慢呼吸' } };
// 动效参数：40 秒一圈；悬停减到 0.3 倍；选中停，取消选中 3 秒后恢复
const MOTION = { spinSec: 40, hoverSpin: 0.3, resumeAfterDeselect: 3000, dustSpin: [1.15, 1.25], ringSpin: [1 / 240, -1 / 300, 1 / 360], scanEvery: [8000, 12000], scanMs: 2800, scanAmp: 0.55 };
const REL_NAME = { der: '上位法 → 下位法 / 配套', inf: '影响 / 借鉴', con: '冲突 / 预占', co: '共同签署', fam: '同源 / 关联' };
// 画质档（2026-12-14 GC1214 统一）：0 全效果 / 1 降级 / 2 再降级。像素比上限、光晕倍数（乘 PAL.halo）、名字上限只在这一处；
// 手动 setQuality 和自动降级都按这张表（原来 setQuality 把光晕恢复成满值，自动降级是乘 0.6 / 0，两边不一致）
const QUALITY = [{ dpr: 2, glow: 1, labels: 34, tex: 1 }, { dpr: 1.5, glow: 0.6, labels: 22, tex: 1 }, { dpr: 1, glow: 0, labels: 14, tex: 0 }];
// 自动降级 / 恢复（2026-12-14 GC1214）。约每 win 毫秒一个窗口（至少 2 帧；帧很慢时窗口变长，最长 maxWin），窗口分类：
//   skip    不计入：页面隐藏、刚切回 / 刚进视野（backMs 内）、正在滚动（scrollMs 内有 scroll）、刚改尺寸或画质（settleMs 内）、开场舒展中；
//           或者帧之间停了 gapMs 以上、上一帧主线程没忙那么久、GPU 也不忙（浏览器暂停了动画，或主线程被页面别的事占住）
//   heavy   帧率 < lowFps，而且真是图谱带不动：主线程为这一帧忙的时间占帧间隔 cpuFrac 以上（从帧开始量到这一帧样式、绘制做完后的第一个任务，
//           含图谱的 JS 和浏览器为名字层等做的样式 / 绘制；只量图谱 JS 不够：CPU 慢 6 倍时 JS 约 50ms、整帧约 180ms），
//           或 GPU 实测（读回 1 个像素、等 GPU 画完）占 gpuFrac 以上
//   light   帧率低，但 JS 和 GPU 都很轻：浏览器在节流（省电、窗格被遮挡，常见稳定 30 帧），降了也不会更快，不降
//   pending 帧率低、JS 轻，还没有 GPU 实测：下一帧测一次（gpuReuse 内的结果复用），这个窗口不算
// heavy 累计满 heavyMs（约 3 秒，中间夹 light / ok / skip 就重新累计；pending 不打断）降一级；
// 自动降过级时 ≥ okFps 累计满 okMs（约 8 秒）升回一级；升回后 relapseMs 内又降下来，就停在低一级，这次打开页面不再自动升（不来回跳）
const DEGRADE = { win: 500, maxWin: 2000, lowFps: 48, heavyMs: 3000, cpuFrac: 0.45, gpuFrac: 0.5, gpuReuse: 2000, okFps: 55, okMs: 8000, settleMs: 1500, backMs: 1000, scrollMs: 600, gapMs: 250, relapseMs: 30000 };
// 中间不过曝（2026-12-14 GC1214）：按画面上点的拥挤程度给每个点一个系数（1 = 稀疏），光晕、星芒、白热星芯乘它；
// 拥挤度 = 附近（半径约 3 倍点半径 + 14px，18–44px）其他点的亮度加权和，系数 = 1 / (1 + k × 拥挤度)
const DENSITY = { k: 0.3, rMin: 18, rMax: 44, wLaw: 1, wHub: 0.5, wOther: 0.35 };

// 点的类型色（7 类）。法规用品牌绿；其余避开关系色（红紫橙青蓝）的饱和区，用金、莓、铜、海青、雾紫、石墨
const PAL = {
  // 法规按法域上星光色（大而亮、带星芒）；其余 5 类是小而偏淡的星，色相避开法域 6 色
  // 其他国家 2026-12-28 由近白 #eef3fa 改为玫红
  // 中国 2026-12-15 由珊瑚红 #ff7a72 改为暖橙 #ff9a2e：与处罚红 #ff5a5a、问答金 #f2d488、光点金 #ffdf9e、白皮书 #f3b68c 拉开，亮度接近国际 / 欧盟
  region: { intl: '#b89dff', eu: '#6fa9ff', cn: '#ff9a2e', us: '#4fe0d6', apac: '#86e78f', other: '#ff5fa8' },
  law: '#e8eefb', qa: '#f2d488', incident: '#f6a6c9', wp: '#f3b68c', news: '#d3ea92', view: '#e3aaf2', model: '#b8c4d4',
  topic: '#d9e2ee',
  // 轨道环 2026-12-20 GR1220 由青绿 #7fd7c4 改为冷蓝 #9fc3f2（星辰大海外观，见下面 SEA）
  penalty: '#ff5a5a', lawEdge: '#b9cdf0', belong: '#9fb6d2', neutral: '#b4c3d6', ring: '#9fc3f2', flow: '#ffdf9e',
  // 选中法规时关系线统一亮白（略暖），方向只靠沿线流动的暖金光点；关系类型只在面板里看
  relLine: '#fff3df',
  halo: 0.5,
};
// 星辰大海外观（2026-12-20 GR1220，按设计交付包 7.1 版 HANDOFF §15、§17、§17.7 移植；线上只有这一种外观）：
// 深蓝→靛紫底色 + 蓝紫星云雾 + 北极星（画布右上角，点了去关于页）+ 星轨 + 底部星海 + 首次进入视野时的星门进场；
// 动态类别画成数据星云（名字带「· N 条」）、主题归属点画成小星球（≥ 9 部法规的带环）；法域名字胶囊可点击飞入（约 2 倍）；4 颗装饰行星屏幕固定
const SEA = {
  arc: [0.663, 0.753, 1.0],                       // 轨道弧 #a9c0ff（画在背景里，见 BG_FS）
  fogA: [0.84, 0.24, 0.32, 0.16, '#5a3fb8'], fogB: [0.13, 0.76, 0.28, 0.12, '#2f4fb0'],   // 星云雾 [x, y(自下), 半径(画布高), 强度, 色]
  planets: ['#d8b27a', '#6b86c9', '#5aa6b3', '#8a8fa3', '#ffb066', '#9fb4ff', '#c9a8ff', '#d8704e', '#86c5ea'],   // 点缀的颜色：带环的金、蓝、青、灰、黑洞吸积盘、两个星系、红色岩石行星、带环的冰蓝
  // 屏幕固定的点缀 [x, y（画布比例，左上原点）, 直径（CSS px）, 种类]：0 行星 / 1 带环行星 / 2 黑洞（直径指中间的黑影）/ 3 远处的旋涡星系
  // 2026-12-22 SKY1222：行星都缩小，加一个黑洞、两个小星系；银河、星星、流星在 BG_FS
  planetAt: [[0.07, 0.22, 20, 1], [0.925, 0.30, 10, 0], [0.92, 0.75, 13, 0], [0.075, 0.79, 7, 0], [0.105, 0.55, 17, 2], [0.285, 0.10, 46, 3], [0.80, 0.60, 30, 3], [0.169, 0.315, 24, 0], [0.892, 0.385, 19, 1]],
  milky: 1.4, stars: 1,                                   // 银河、星星的亮度
  meteorEvery: [5000, 10000], meteorMs: [2300, 3300],   // 流星群：隔多久一群、每颗多长时间（毫秒）
  planetTint: ['#d8b27a', '#6b86c9', '#5aa6b3', '#a99bd8', '#c99ab4', '#8fb3a0'],           // 话题小星球在类别色上略加的色调（按关联法规数从多到少）
  trails: 0.13,
  polarisCore: '#fffaf0', polarisHalo: '#ffdf9e', polarisPx: 150, breathSec: 5,
  polarisRight: [150, 0.11], polarisTop: [64, 0.12],   // 北极星距右边 max(150px, 11% 宽)、距上边 max(64px, 12% 高)
  horizon: 0.155,                                       // 星海地平线高度（画布高的比例，自下而上）
  safe: { l: 12, r: 12, t: 12, b: 12 },                 // 画布四边留白（CSS px）；按钮和图例另按实际位置避开
  topicCap: 1.3,                                        // 话题小星球拉近后屏幕大小的上限：约为全景距离时的 1.3 倍（环跟着缩；全景时不受影响，GR1220b）
  polGap: 6,                                            // 话题小星球（含环）离北极星本体或它的名字不到 6px 时淡出（GR1220b）
};
// 2026-12-28 ST1228 星体样式「真实天体」：每类内容一种真实天体，动态四个星系各有自己的星体和星云。
// 每个点多一个种类码 aGlyph（见 glyphCode），NODE_FS 按它选画法；法规、话题仍走原来的星球画法。
const STAR = {
  // 动态四个星系的颜色。漏洞与事件 = 首页新闻列表里的珊瑚红 #ff9a8a，靠更亮的星心、彗星外形和尾巴和罚则红 / 中国橙 / 其他国家玫红 / 大事记粉 / 白皮书分开
  news: { gov: '#d4ec3c', agent: '#7dffb2', vuln: '#ff9a8a', model: '#ffc24a' },
  newsKeys: ['gov', 'agent', 'vuln', 'model'],
  newsName: { gov: '治理与监管', agent: '智能体安全', vuln: '漏洞与事件', model: '模型安全与评估' },
};
const GATE_MS = 1150;              // 星门进场总长（≤ 1.2 秒，只在第一次进入视野时放）
const REGS = ['intl', 'eu', 'cn', 'us', 'apac', 'other'];
const REG_ZOOM = 2, REG_MAIN = 3;  // 飞到法域：放大约 2 倍；把法域名字和它优先级最高的 3 部法规框进安全区

const DEFAULTS = {
  idleMs: 180000,   // 这么久没有鼠标、键盘、滚动就停在当前画面，动一下接着转
  quality: 0,       // 起始画质（QUALITY 的序号）：刚出过显卡错误时页面给 2
  onLost: null,     // 显卡上下文丢了：模块停下，页面自己决定什么时候再开
  linkBase: '',               // 站内链接前缀（站内用 ''）
  linkTarget: '_self',
  assetBase: null,            // 头像等站内资源前缀；null = 不加载头像（原型）
  analysisUrl: '/analysis',
  aboutUrl: '/about',         // 点北极星打开（关于页）
  types: null,               // 默认打开的类型；不给则按数据里的 defaultOn 推断
  newsDays: null,             // 动态时间范围；不给则按 defaultOn 推断（7 或 30）
  intro: false,               // 第一次进入视野时放「穿越星门」；
  autoRotate: true,
  onStats: null,
  onSelect: null,
  onFullscreen: null,
  calmInline: false,          // QP1228：没打开全图时，点星球只高亮连线——不开说明栏、不移动画面；打开全图后照常飞过去并显示说明栏
  autoDegrade: true,          // 帧率掉下来时自动降级
};

/* ======================================================================
 * 2. 小工具
 * ==================================================================== */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
function bezier(x1, y1, x2, y2) { // 与 CSS cubic-bezier 一致
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t, sy = (t) => ((ay * t + by) * t + cy) * t;
  const dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) { const e = sx(t) - x; if (Math.abs(e) < 1e-5) break; const d = dx(t); if (Math.abs(d) < 1e-6) break; t -= e / d; }
    return sy(clamp(t, 0, 1));
  };
}
const EASE = bezier(0.22, 1, 0.36, 1);          // 站内 --ease
const EASE_FLY = bezier(0.42, 0, 0.12, 1);      // 镜头：轻缓入、长缓出
function spring01(t, w = 7.6, z = 0.72) {       // 阻尼弹簧 0→1（解析解，可任意时刻取值）
  if (t <= 0) return 0;
  const wd = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + (z * w / wd) * Math.sin(wd * t));
}
function approach(cur, target, dt, tau) { return cur + (target - cur) * (1 - Math.exp(-dt / tau)); }
function hashStr(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const h01 = (s) => (hashStr(s) % 100000) / 100000;
function hexRgb(hex) { const c = new Color(hex); return [c.r, c.g, c.b]; }
// ST1228：星体种类码（NODE_VS 的 aGlyph）。只看节点类型和类别，数据每天更新也不用改：
// 10–15 法规（按法域，仍走星球画法）/ 20 话题 / 30 合规问答 / 31 大事记 / 32 白皮书 / 33 海外观点（及其他人物类）
// 40–43 动态：治理与监管 / 智能体安全 / 漏洞与事件 / 模型安全与评估（news.group = gov / agent / vuln / model；没有类别的按治理画）
// 50 法域中心 / 51–54 动态星系中心（newsgroup:gov … newsgroup:model）
function glyphCode(n) {
  if (n.type === 'law') return 10 + Math.max(0, REGS.indexOf(n.region));
  if (n.type === 'hub') return n.hub === 'topic' ? 20 : n.hub === 'newsgroup' ? 51 + Math.max(0, STAR.newsKeys.indexOf(n.id.split(':')[1])) : 50;
  if (n.type === 'news') return 40 + Math.max(0, STAR.newsKeys.indexOf(n.ng));
  return { qa: 30, incident: 31, wp: 32, post: 33, expert: 33 }[n.type] || 30;
}
function mixRgb(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function h(tag, attrs, html) {
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs) { if (attrs[k] != null) el.setAttribute(k, attrs[k]); }
  if (html != null) el.innerHTML = html;
  return el;
}
const fmtN = (n) => n.toLocaleString('zh-CN');
const ICON = {
  search: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="7" cy="7" r="5"/><path d="M11 11l3.5 3.5" stroke-linecap="round"/></svg>',
  layers: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M8 2 1.8 5.2 8 8.4l6.2-3.2L8 2Z" stroke-linejoin="round"/><path d="m1.8 8.2 6.2 3.2 6.2-3.2M1.8 11 8 14.2l6.2-3.2" stroke-linejoin="round"/></svg>',
  globe: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M1.8 8h12.4M8 1.8c1.8 1.9 2.7 4 2.7 6.2S9.8 12.3 8 14.2C6.2 12.3 5.3 10.2 5.3 8S6.2 3.7 8 1.8Z"/></svg>',
  play: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.8v10.4a.6.6 0 0 0 .9.5l8.4-5.2a.6.6 0 0 0 0-1L5.4 2.3a.6.6 0 0 0-.9.5Z" fill="currentColor"/></svg>',
  pause: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg>',
  reset: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8" stroke-linecap="round"/><path d="M2.4 2.2v3.2h3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  expand: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9" stroke-linecap="round"/></svg>',
  plus: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke-linecap="round"/></svg>',
  minus: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 8h10" stroke-linecap="round"/></svg>',
  out: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M6 3h7v7M13 3 4 12" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  link: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6.8 9.2a3 3 0 0 0 4.2 0l2.2-2.2a3 3 0 0 0-4.2-4.2l-.9.9M9.2 6.8a3 3 0 0 0-4.2 0L2.8 9a3 3 0 0 0 4.2 4.2l.9-.9" stroke-linecap="round"/></svg>',
  table: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M2 6.5h12M6.5 6.5v7"/></svg>',
  chev: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/* ======================================================================
 * 3. 着色器
 * ==================================================================== */
const NODE_VS = /* glsl */`
attribute vec4 aCol;      // rgb + 不透明度
attribute float aSize;    // 世界尺寸（直径）
attribute vec4 aKind;     // x: 0 实心 / 1 空心环(归属点) / 2 人物 / 3 星球(法规；z = 1 的十大带环) / 4 小星球(主题) / 5 带环小星球  y: 罚则红环  z: 十大  w: 额外辉光(回放新生)
attribute vec2 aAnim;    // x: 闪烁 0 无 / 1 今日头条 / 2 近期热点 / 3 上周要点 / 4 法规变更   y: 相位
attribute float aDen;     // 拥挤系数：1 稀疏 … 越挤越小（光晕、星芒、星芯乘它，2026-12-14）
attribute float aGlyph;   // ST1228 星体种类码：10–15 法规 / 20 话题 / 30 问答 / 31 大事记 / 32 白皮书 / 33 海外观点 / 40–43 动态四星系 / 50 法域中心 / 51–54 动态星系中心
varying vec2 vGl;         // x 种类码, y 星体半径（CSS 像素）
uniform float uProj, uHalo, uFogNear, uFogFar, uMinPx, uMaxPx, uDpr, uTime, uAnimOn, uScanW, uScanA, uPlD;
uniform vec4 uScan;       // 扫描光：xyz 方向, w 当前位置
varying vec4 vCol; varying vec4 vKind; varying float vPx; varying float vFog;
varying float vMod; varying float vExt; varying float vRing; varying float vDen; varying float vSeed;
void main() {
  vDen = aDen; vSeed = aAnim.y;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dz = max(1.0, -mv.z);
  if (aKind.x > 3.5) dz = max(dz, uPlD);       // 话题小星球：距离按不近于 uPlD 算，拉近后不再变大（GR1220b，见 stepPlCap）
  float px = aSize * uProj / dz;
  px = clamp(px, uMinPx * uDpr, uMaxPx);
  vFog = 1.0 - smoothstep(uFogNear, uFogFar, -mv.z);
  float mode = aAnim.x * uAnimOn, ph = aAnim.y * 6.2832;
  float m = 1.0, ext = 1.0, sz = 1.0;
  vRing = -1.0;
  if (mode > 0.5 && mode < 1.5) {               // 今日头条：最亮 + 每 3 秒一圈向外扩散的光环
    m = 1.5; ext = 3.4; sz = 1.15; vRing = fract(uTime / 3.0 + aAnim.y);
  } else if (mode > 1.5 && mode < 2.5) {        // 近期热点：较快的一闪一闪（约 1.1 秒）
    float s = 0.5 + 0.5 * sin(uTime * 5.6 + ph); s = s * s * s;
    m = 0.68 + 0.8 * s; sz = 0.92 + 0.24 * s;
  } else if (mode > 2.5 && mode < 3.5) {        // 上周要点：较慢、较柔（约 3.3 秒）
    float s = 0.5 + 0.5 * sin(uTime * 1.9 + ph);
    m = 0.78 + 0.34 * s; sz = 0.96 + 0.08 * s;
  } else if (mode > 3.5) {                      // 法规变更：法规星本身缓慢呼吸（约 4 秒）
    float s = 0.5 + 0.5 * sin(uTime * 1.57 + ph); s = s * s * (3.0 - 2.0 * s);
    m = 0.5 + 0.7 * s; sz = 0.94 + 0.12 * s;
  }
  if (uScanA > 0.0) { float d = dot(position, uScan.xyz) - uScan.w; m *= 1.0 + 0.9 * exp(-d * d / (2.0 * uScanW * uScanW)) * uScanA; }
  if (aKind.x > 4.5) ext = max(ext, 2.0);       // 带环小星球
  px *= sz;
  // ST1228：小星体的彗尾、卫星、光束伸出星体外，方块要大一些；首页全景（星体半径 2–3.5 CSS px）时按像素长度画，要的地方更多
  float rpc = px * 0.5 / uDpr, sm = 1.0 - smoothstep(3.5, 7.0, rpc);
  vGl = vec2(aGlyph, rpc);
  if (aGlyph > 29.5 && aGlyph < 49.5) ext = max(ext, 1.12);
  if (aGlyph > 39.5 && aGlyph < 40.5) ext = max(ext, 1.15);                                   // 恒星的十字星芒
  if (aGlyph > 40.5 && aGlyph < 41.5) ext = max(ext, mix(1.12, max(1.12, 7.8 / (rpc * uHalo)), sm));   // 卫星轨道
  if (aGlyph > 41.5 && aGlyph < 42.5) ext = max(ext, mix(1.30, max(1.30, 21.0 / (rpc * uHalo)), sm));  // 彗尾
  if (aGlyph > 42.5 && aGlyph < 43.5) ext = max(ext, mix(1.10, max(1.10, 13.5 / (rpc * uHalo)), sm));  // 脉冲星光束
  vPx = px; vCol = aCol; vKind = aKind; vMod = m; vExt = ext;
  gl_PointSize = px * uHalo * ext * (1.0 + aKind.w * 0.8);
  gl_Position = projectionMatrix * mv;
  if (aCol.a < 0.004) gl_PointSize = 0.0;
}`;
// 2026-12-28 PL1228：法规、话题、普通的点都画成星球。地貌按每个点的种子定，分三种：
// 条纹气态 / 岩石 / 海陆加云；颜色都在这个点自己的类别色里深浅变化，不换色相。光从左上来，背光面压暗，慢慢自转。
// uTex：1 画地貌，0 只画明暗（最低画质档）；太小的点（半径 < 4 设备像素）也只画明暗
const NODE_FS = /* glsl */`
precision highp float;
uniform float uHalo, uGlow, uTime, uTex;
varying float vSeed; varying vec4 vKind;
float hs3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vn3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hs3(i), hs3(i + vec3(1,0,0)), f.x), mix(hs3(i + vec3(0,1,0)), hs3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hs3(i + vec3(0,0,1)), hs3(i + vec3(1,0,1)), f.x), mix(hs3(i + vec3(0,1,1)), hs3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm3(vec3 p) { return vn3(p) * 0.55 + vn3(p * 2.1 + 3.7) * 0.28 + vn3(p * 4.3 + 9.1) * 0.17; }
vec3 surf(vec3 n, vec3 col) {
  float t = (vSeed - 0.5) * 1.3, c = cos(t), s = sin(t);
  vec3 p = vec3(c * n.x + s * n.y, -s * n.x + c * n.y, n.z);          // 自转轴倾斜
  float a = uTime * (0.08 + 0.10 * vSeed) + vSeed * 40.0; c = cos(a); s = sin(a);
  p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);               // 自转
  float k = fract(vSeed * 7.31);
  vec3 o = vec3(vSeed * 31.0, vSeed * 17.0, vSeed * 53.0), hi = mix(col, vec3(1.0), 0.38), r = col;
  // 三种花纹先选好取样位置，噪声只写一处：HLSL 会把每次调用整段展开，写几处编译就慢几倍（ST1228b，画面不变）
  float w = fbm3((k < 0.36 ? p * vec3(2.2, 5.0, 2.2) : p * (k < 0.70 ? 2.7 : 2.0)) + o), g = 0.0;
  if (k >= 0.36) {
    vec3 p2 = k < 0.70 ? p * 3.4 + o.zxy : p * vec3(2.4, 5.2, 2.4) + o.yzx + vec3(uTime * 0.03, 0.0, 0.0);
    g = vn3(p2);
    if (k >= 0.70) g = g * 0.55 + vn3(p2 * 2.1 + 3.7) * 0.28 + vn3(p2 * 4.3 + 9.1) * 0.17;   // = fbm3(p2)
  }
  if (k < 0.36) {                                                     // 气态：条纹 + 一个风暴斑
    float b = sin(p.y * (8.0 + 6.0 * vSeed) + w * 3.4);
    r = mix(col * 0.58, hi, 0.5 + 0.5 * b);
    float d = length((p - normalize(vec3(0.8, -0.35, 0.5))) * vec3(1.0, 1.7, 1.0));
    r = mix(r, hi * 1.05, (1.0 - smoothstep(0.16, 0.34, d)) * 0.8);
  } else if (k < 0.70) {                                                   // 岩石：深浅斑块 + 暗的裂谷
    g = abs(g - 0.5) * 2.0;
    r = mix(col * 0.50, mix(col, hi, 0.55), smoothstep(0.30, 0.66, w)) * mix(0.66, 1.0, smoothstep(0.02, 0.22, g));
  } else {                                                            // 海陆 + 云 + 极冠
  r = mix(col * 0.52, mix(col, hi, 0.45), smoothstep(0.48, 0.55, w));
  float cl = smoothstep(0.52, 0.74, g);
  r = mix(r, mix(col, vec3(1.0), 0.62), max(cl * 0.7, smoothstep(0.80, 0.90, abs(p.y)) * 0.75));
  }
  return r;
}
uniform vec3 uPenalty, uCore;
varying vec4 vCol; varying float vPx; varying float vFog;
varying float vMod; varying float vExt; varying float vRing; varying float vDen;

// ===== ST1228 星体样式「真实天体」=====
// 小星体（问答、大事记、白皮书、海外观点、动态四星系）和中心点走这里；法规、话题仍走下面原来的星球画法。
// 首页全景时星体只有 4–7 px：彗尾、卫星、脉冲星光束按「像素长度」单独画（sm = 1），放大到直径 14 px 以上时过渡回按星体半径画（sm = 0）。
// uTex = 0（最低画质）：去掉循环和噪声（星团只画星心和一圈毛边、遗迹壳不加纹理、彗星只留一条尾、没有轨道线）。
uniform float uGT;
varying vec2 vGl;
const vec3 LD = vec3(-0.5718, 0.5241, 0.5718);          // 光从左上来
vec2 rot2(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
float disc(float r, float R, float aa) { return 1.0 - smoothstep(R - aa, R + aa, r); }
float ringL(float r, float R, float w, float aa) { return 1.0 - smoothstep(w - aa, w + aa, abs(r - R)); }
vec3 nrmOf(vec2 q, float R) { vec2 u = q / R; return vec3(u.x, -u.y, sqrt(max(0.0, 1.0 - dot(u, u)))); }
vec3 ballCol(vec2 q, float R, vec3 col, float dark) {
  vec3 n = nrmOf(q, R); float l = clamp(dot(n, LD) * 1.05 + 0.05, 0.0, 1.0);
  return col * dark + col * 1.2 * smoothstep(0.0, 0.9, l) + mix(col, vec3(1.0), 0.25) * pow(1.0 - n.z, 3.0) * (0.1 + 0.5 * l);
}
vec3 starC(float u, vec3 col) { u = clamp(u, 0.0, 1.0); return col * (0.82 + 0.45 * (1.0 - u * u)) + mix(col, vec3(1.0), 0.5) * pow(1.0 - u, 4.0) * 0.35; }   // 发光的星：中间亮
void over(inout float B, inout vec3 RB, float c, vec3 rgb) { RB = mix(RB, rgb, c); B = max(B, c); }
// B 本体覆盖度（挡住后面）/ RB 本体颜色 / AD 相加的光（尾巴、星芒、光束）
void smallGlyph(float g, vec2 q, float rp, float rpc, float aa, vec3 col, inout float B, inout vec3 RB, inout vec3 AD) {
  float r = length(q), t = uGT, sd = vSeed * 6.2832, lo = uTex;   // lo = 0：最低画质
  float sm = 1.0 - smoothstep(3.5, 7.0, rpc);                      // 1 = 首页全景的小尺寸，0 = 放大后
  vec2 qp = q * rpc;                                              // 以 CSS 像素计的坐标
  float th = max(0.12, 0.85 / rp);                                // 最细的线不细于约 0.85 个设备像素
  float cmin = mix(0.0, 1.15 / rpc, sm);                          // 小尺寸时星心至少约 1.15 CSS px 半径（只保证星心看得见，不放大整个星体）
  if (g < 30.5) {                                                 // 合规问答：卫星 · 月相（反射法规的光）
    vec3 n = nrmOf(q, 1.0);
    over(B, RB, disc(r, 1.0, aa), col * (0.07 + 1.2 * smoothstep(-0.05, 0.32, dot(n, normalize(vec3(-0.85, 0.45, 0.25))))) + mix(col, vec3(1.0), 0.2) * pow(1.0 - n.z, 4.0) * 0.25);
  } else if (g < 31.5) {                                          // AI 安全大事记：超新星遗迹，亮核 + 一圈已经散开的壳
    over(B, RB, disc(r, 0.56, aa), starC(r / 0.56, col));
    float an = atan(q.y, q.x), fil = lo > 0.5 ? 0.775 + 0.225 * sin(an * 5.0 + sd) * sin(an * 3.0 - sd * 2.0) : 0.8;
    AD += col * ringL(r, 1.55, max(0.12, th * 0.7), aa) * fil * 0.6 + col * exp(-r * 2.6) * 0.25;
  } else if (g < 32.5) {                                          // 白皮书：球状星团，很多颗小星聚成一团
    over(B, RB, disc(r, 0.55, aa * 1.6) * 0.9, starC(r / 0.55, col));
    float sp = 0.0;
    if (lo > 0.5) {
      // 每格一颗位置随机的小星，不用循环（ST1228b：循环在 Windows 的显卡程序编译里要多花好几秒）
      vec2 gp = rot2(q, sd) * 1.9 + 7.0 + vSeed * 5.0, id = floor(gp), h = fract(sin(vec2(dot(id, vec2(12.9898, 78.233)), dot(id, vec2(39.3468, 11.135)))) * 43758.55);
      float cr = max(0.10, 0.55 / rp) * 1.9;
      sp = disc(length(fract(gp) - mix(vec2(cr), vec2(1.0 - cr), h)), cr, aa * 1.9) * (0.65 + 0.35 * sin(t * (0.8 + h.y) + h.x * 14.0)) * (1.0 - smoothstep(1.15, 1.4, r));
    } else sp = exp(-r * 1.8) * 0.6;
    AD += col * (min(sp, 1.0) * 0.85 + exp(-r * 1.5) * 0.30);
  } else if (g < 33.5) {                                          // 海外观点：河外星系，远处的一小团椭圆光
    vec2 p = rot2(q, 0.22 + sd * 0.05); float e = length(vec2(p.x, p.y * 1.9));
    float arm = 0.75 + 0.25 * sin(atan(p.y * 1.9, p.x) * 2.0 - e * 4.0 + t * 0.2);
    over(B, RB, disc(e, 1.05, aa * 2.0) * 0.8, col * (0.40 + 1.0 * exp(-e * 2.4)) * mix(1.0, arm, smoothstep(5.0, 10.0, rp)));
    AD += col * exp(-e * 1.3) * 0.18;
  } else if (g < 40.5) {                                          // 治理与监管：恒星 + 四道衍射十字（稳定、给出方向）
    float cr = max(0.62, cmin); over(B, RB, disc(r, cr, aa), starC(r / cr, col));
    float w = max(0.11, 0.55 / rp), L = 2.5;
    float sx = exp(-pow(q.y / w, 2.0)) * pow(max(0.0, 1.0 - abs(q.x) / L), 1.7), sy = exp(-pow(q.x / w, 2.0)) * pow(max(0.0, 1.0 - abs(q.y) / L), 1.7);
    AD += col * (max(sx, sy) * 0.9 + exp(-r * 2.4) * 0.3);
  } else if (g < 41.5) {                                          // 智能体安全：一颗星带两颗伴飞的卫星（自己会动、成群）
    float cr = max(0.60, cmin); over(B, RB, disc(r, cr, aa), mix(ballCol(q, cr, col, 0.30), starC(r / cr, col), sm));
    // 小尺寸：卫星绕得远（约 5 px）、更扁、两颗正好对开、更亮、不被星挡住 → 一眼是「· ● ·」；放大后回到 1.75 倍半径、相位错开、会转到星后面
    float R = mix(1.75, 5.0 / rpc, sm), sq = mix(2.4, 3.3, sm), mr = mix(max(0.34, 0.8 / rp), max(0.95 / rpc, 1.05 / rp), sm);
    vec2 p = rot2(q, -0.35); float e = length(vec2(p.x, p.y * sq));
    if (lo > 0.5) AD += col * ringL(e, R, max(0.05, 0.6 / rp), aa) * mix(0.20, 0.14, sm);
    // 两颗卫星一起算（向量化，不写循环）：每个像素只会落在离它近的那颗上，颜色按近的那颗算一次
    vec2 ak = t * mix(vec2(1.05, 1.30), vec2(0.7), sm) + sd + vec2(0.0, mix(2.7, 3.1416, sm)), sa = sin(ak), px = cos(ak) * R, py = sa * R / sq;
    vec2 cx = 0.9394 * px - 0.3429 * py, cy = 0.3429 * px + 0.9394 * py;       // 转 0.35 弧度
    vec2 dx = q.x - cx, dy = q.y - cy, dd = sqrt(dx * dx + dy * dy);
    float nr = step(dd.y, dd.x); vec2 nq = mix(vec2(dx.x, dy.x), vec2(dx.y, dy.y), nr); vec2 cc = mix(vec2(cx.x, cy.x), vec2(cx.y, cy.y), nr);
    float hid = mix((mix(sa.x, sa.y, nr) > 0.0 && length(cc) < 0.62) ? 0.0 : 1.0, 1.0, sm);
    over(B, RB, disc(min(dd.x, dd.y), mr, aa) * hid, mix(ballCol(nq, mr, col, 0.35), mix(col, vec3(1.0), 0.3), sm));
    AD += col * (exp(-dd.x / mr * 1.3) + exp(-dd.y / mr * 1.3)) * 0.25 * sm;
  } else if (g < 42.5) {                                          // 漏洞与事件：彗星，尾巴背着左上的光（真实的彗尾方向）
    vec2 d = vec2(0.78, 0.62), nd = vec2(-0.62, 0.78);
    float u = dot(q, d), v = dot(q, nd), v2 = v - 0.07 * u * u;
    float tail = smoothstep(-0.3, 0.55, u) * exp(-max(u, 0.0) / 1.55) * exp(-pow(v2 / (0.24 + 0.24 * max(u, 0.0)), 2.0));
    float ion = lo > 0.5 ? smoothstep(0.0, 0.6, u) * exp(-max(u, 0.0) / 2.3) * exp(-pow(v / (0.09 + 0.04 * max(u, 0.0)), 2.0)) : 0.0;
    float shim = lo > 0.5 ? 0.85 + 0.15 * sin(u * 5.0 - t * 2.4) : 1.0;
    // 小尺寸：按像素画一条约 16 px 长、近头处约 2 px 宽、更亮的尾（不按星体半径缩）
    float up = dot(qp, d), vp = dot(qp, nd);
    float tailS = smoothstep(-0.4, 1.6, up) * exp(-max(up, 0.0) / 5.6) * exp(-pow(vp / (0.72 + 0.11 * max(up, 0.0)), 2.0));
    AD += col * (mix(tail * shim * 0.95, tailS * 1.55, sm) + exp(-r * 2.0) * 0.45) + mix(col, vec3(1.0, 0.9, 0.86), 0.5) * ion * 0.6 * (1.0 - sm);
    float cr = max(0.60, cmin); over(B, RB, disc(r, cr, aa), starC(r / cr, mix(col, vec3(1.0, 0.92, 0.88), 0.18 * sm)));   // 星心更亮一点：和其他红、粉、橙的点按明度分开
  } else {                                                        // 模型安全与评估：脉冲星，一对光束慢慢扫（定期检测）
    float cr = max(0.50, cmin); over(B, RB, disc(r, cr, aa), starC(r / cr, col));
    vec2 p = rot2(q, t * mix(1.25, 0.8, sm) + sd);
    float bm = exp(-pow(p.y / (max(0.09, 0.5 / rp) + 0.07 * abs(p.x)), 2.0)) * pow(max(0.0, 1.0 - abs(p.x) / 2.7), 1.3);
    // 小尺寸：光束按像素画，两边各约 11 px、约 0.6 px 粗（不细于 1 个设备像素）、更亮，一眼是一条穿过星的细线
    vec2 pp = p * rpc;
    float bmS = exp(-pow(pp.y / max(0.55, 0.9 * rpc / rp), 2.0)) * pow(max(0.0, 1.0 - abs(pp.x) / 12.0), 1.1) * smoothstep(0.0, 1.2, abs(pp.x));
    AD += col * (mix(bm * 0.95, bmS * 1.6, sm) + exp(-r * 2.6) * 0.35 + (lo > 0.5 ? ringL(r, 1.1, max(0.05, 0.5 / rp), aa) * 0.12 * (1.0 - sm) : 0.0));
  }
}
void glyphMain(vec2 q, float r, float rp, float aa, float a, vec3 col, float halo) {
  float g = vGl.x, rpc = vGl.y, B = 0.0; vec3 RB = col, AD = vec3(0.0);
  float gfac = 0.35;
  if (g > 49.5) {                                       // 中心点：虚线环（像星图上的标记，和实心的小星体分开）；动态星系的中心里画这个星系的星体
    float w = max(mix(0.12, 0.06, smoothstep(8.0, 30.0, rp)), 1.1 / rp), an = atan(q.y, q.x);
    float dash = mix(1.0, smoothstep(-0.35, 0.15, cos(an * 18.0 + uGT * 0.15)), smoothstep(5.0, 9.0, rp));   // 太小时画实线
    over(B, RB, ringL(r, 0.86, w, aa) * dash, col);
    if (g < 50.5) over(B, RB, disc(r, 0.18, aa), col);
    gfac = 0.7;
  }
  // smallGlyph 只调用一次：HLSL 会把函数整段展开，写两次编译时间就翻倍（ST1228b）
  if (g < 49.5 || g > 50.5) {
    float ct = g > 49.5 ? 2.4 : 1.0, B2 = 0.0; vec3 R2 = col, A2 = vec3(0.0);
    smallGlyph(g > 49.5 ? g - 11.0 : g, q * ct, rp / ct, g > 49.5 ? 99.0 : rpc, aa * ct, col, B2, R2, A2);
    over(B, RB, B2, R2); AD += A2 * (g > 49.5 ? 0.8 : 1.0);
  }
  float gg = exp(-r * 1.5) * (1.0 - smoothstep(halo * 0.6, halo * 0.95, r));     // 光晕从中心散开（星体比 r = 1 小，不能留一圈空）
  if (g > 49.5) gg = r > 0.95 ? exp(-(r - 0.95) * 3.2) * (1.0 - smoothstep(halo * 0.82, halo, r)) : 0.0;
  gg *= uGlow * (1.0 + vKind.w * 2.0) * vDen * gfac;
  AD *= 1.0 - smoothstep(halo * 0.74, halo * 0.97, max(abs(q.x), abs(q.y)));    // 尾巴、光束在方块边上淡出，不切出直边
  float ring = 0.0, hot = 0.0;
  if (vRing >= 0.0) {
    float R = 1.35 + vRing * (halo * 0.92 - 1.35), w = 0.10 + 0.14 * vRing;
    ring = (1.0 - smoothstep(w - aa, w + aa, abs(r - R))) * pow(1.0 - vRing, 1.5) * 0.95;
    hot = 1.0 - smoothstep(0.0, 0.8, r);
  }
  RB = mix(RB, mix(col, vec3(1.0), 0.45), hot * 0.4);   // 今日头条：星心更亮，但不变成白球
  float smg = 1.0 - smoothstep(3.5, 7.0, rpc), dk = (g > 39.5 && g < 43.5) ? mix(0.55, 0.8, smg) : 0.55;   // 小尺寸的尾巴、卫星、光束在拥挤处少收一点，才看得见
  float aS = vCol.a * mix(mix(0.28, 0.62, smg), 1.0, vFog);   // 小尺寸的尾巴、卫星、光束在远处少压暗一点（星体本身照常按远近变暗）
  vec3 outc = RB * B * a * 1.05 + AD * aS * mix(dk, 1.0, vDen) + col * gg * a * 0.55 + mix(col, vec3(1.0), 0.45) * ring * a;
  gl_FragColor = vec4(outc * vMod, clamp(B, 0.0, 1.0) * a * 0.8);
}
void main() {
  float halo = uHalo * (1.0 + vKind.w * 0.8) * vExt;
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  vec2 q = c * halo;
  float r = length(q);                          // 1.0 = 圆点边缘
  float rp = max(vPx * 0.5, 0.5);               // 半径（设备像素）
  float aa = 1.2 / rp;
  float fog = mix(0.28, 1.0, vFog);
  float a = vCol.a * fog;
  vec3 col = vCol.rgb;
  if (vGl.x > 29.5) { glyphMain(q, r, rp, aa, a, col, halo); return; }   // ST1228：小星体和中心点
  float body;
  if (vKind.x > 0.5 && vKind.x < 1.5) {         // 归属点：空心环
    float w = max(0.13, 1.1 / rp);
    body = 1.0 - smoothstep(w - aa, w + aa, abs(r - 0.86));
    body += (1.0 - smoothstep(0.18 - aa, 0.18 + aa, r)) * 0.9;
  } else if (vKind.x > 1.5 && vKind.x < 2.5) {  // 人物：细环 + 实心芯
    float w = max(0.10, 0.9 / rp);
    body = (1.0 - smoothstep(w - aa, w + aa, abs(r - 0.9))) + (1.0 - smoothstep(0.55 - aa, 0.55 + aa, r));
  } else {
    body = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
  }
  // 小星球（主题归属点，2026-12-20 GR1220）：明暗分界 + 边缘光；5 = 带环（环的后半圈被球挡住）
  float pring = 0.0;
  if (vKind.x > 2.5) {
    vec2 rq = vec2(q.x * 0.96 - q.y * 0.28, -q.x * 0.28 - q.y * 0.96);   // y 翻成向上，和装饰行星一个方向：环的前半圈在下
    float e = length(vec2(rq.x, rq.y * 3.4));
    if (vKind.x > 4.5 || vKind.z > 0.5) pring = smoothstep(1.32, 1.42, e) * (1.0 - smoothstep(1.78, 1.92, e)) * (0.62 + 0.38 * smoothstep(1.52, 1.58, e)) * ((rq.y < 0.0 || r > 1.0) ? (vKind.x > 3.5 ? 0.55 : 0.8) : 0.0);
  }
  body = clamp(body, 0.0, 1.0);
  float pen = 0.0;
  if (vKind.y > 0.5) { float w = max(0.06, 0.6 / rp); pen = (1.0 - smoothstep(w - aa, w + aa, abs(r - 1.32))) * 0.8; }
  float core = 0.0;
  if (vKind.z > 0.5 && vKind.x < 2.5) core = 1.0 - smoothstep(0.28 - aa, 0.28 + aa, r);
  float gl = 1.0 + vKind.w * 0.8;
  float g = r > 0.95 ? exp(-(r - 0.95) * 3.2) * (1.0 - smoothstep(uHalo * gl * 0.82, uHalo * gl, r)) : 0.0;
  g *= uGlow * (1.0 + vKind.w * 2.0) * vDen;     // 拥挤处光晕收小，不叠成白团（2026-12-14）
  // 法规原来的四道星芒和白热的星芯 2026-12-28 去掉（PL1228：挤在一起时球心叠成白色，也不像星球）
  float hot = 0.0;
  // 今日头条：扩散光环
  float ring = 0.0;
  if (vRing >= 0.0) {
    float R = 1.35 + vRing * (halo * 0.92 - 1.35);
    float w = 0.10 + 0.14 * vRing;
    ring = (1.0 - smoothstep(w - aa, w + aa, abs(r - R))) * pow(1.0 - vRing, 1.5) * 0.95;
    hot = max(hot, 1.0 - smoothstep(0.0, 0.8, r));
  }
  vec3 shaded = col;
  if (vKind.x > 2.5 || (vKind.x < 0.5 && rp > 2.5)) {
    if (r < 1.1) {
      vec3 nrm = vec3(q.x, -q.y, sqrt(max(0.0, 1.0 - r * r)));      // gl_PointCoord 的 y 向下，这里翻成向上
      float lit = clamp(dot(nrm, normalize(vec3(-0.6, 0.55, 0.6))) * 1.05 + 0.05, 0.0, 1.0);
      // 法规的球不画花纹（2026-12-28），按效力层级区分，见下面 LV1228；花纹只给话题星球
      vec3 s = vKind.x > 3.5 && uTex > 0.5 && rp > 4.0 && a > 0.02 ? mix(col, surf(nrm, col), smoothstep(4.0, 7.0, rp)) : col;
      shaded = s * (vKind.x > 3.5 ? 0.14 : 0.28) + s * 1.25 * smoothstep(0.0, 0.9, lit)
             + mix(col, vec3(1.0), 0.25) * pow(1.0 - nrm.z, 3.0) * (0.12 + 0.55 * lit);     // 边缘的大气光，向光一侧亮
    }
    // LV1228 法规按效力层级分四种样子：法律 = 实心球；法规与政策 = 一条浅色腰带；标准与指南 = 透明玻璃球；国际文件 = 白色极冠
    if (vKind.x > 2.5 && vKind.x < 3.5 && rp > 3.0 && r < 1.1) {
      float lv = floor((vKind.x - 3.0) * 10.0 + 0.5), z = sqrt(max(0.0, 1.0 - r * r)), y = -q.y * 0.93 - q.x * 0.36, e = 1.2 / rp;
      float lt = 0.45 + 0.75 * smoothstep(0.0, 0.9, dot(vec3(q.x, -q.y, z), vec3(-0.576, 0.528, 0.576)));
      if (lv > 2.5) shaded = col * (0.10 + 1.25 * pow(1.0 - z, 1.4)) + vec3(0.55) * exp(-dot(q + vec2(0.40, 0.42), q + vec2(0.40, 0.42)) * 16.0);
      else if (lv > 1.5) shaded = mix(shaded, mix(col, vec3(1.0), 0.72) * lt, 1.0 - smoothstep(0.17 - e, 0.17 + e, abs(y + 0.30 * z)));
      else if (lv < 0.5) shaded = mix(shaded, mix(col, vec3(1.0), 0.80) * lt, smoothstep(0.62 - e, 0.62 + e, y));
    }
    if (vKind.x > 3.5) g *= 0.35;
  } else if (vKind.x < 0.5 && rp > 3.0) {
    float r2 = clamp(r * r, 0.0, 1.0);
    float spec = exp(-dot(q - vec2(-0.38, 0.38), q - vec2(-0.38, 0.38)) * 9.0);
    shaded = col * mix(1.12, 0.80, r2) + vec3(spec) * 0.18;
  }
  vec3 rgb = mix(shaded, uCore, max(core * 0.85, hot * 0.55));
  rgb = mix(rgb, uPenalty, pen);
  float lum = body + pen * 0.9;
  vec3 outc = rgb * lum * a * 1.05 + col * g * a * 0.55 + uCore * core * a * 0.25
            + mix(col, vec3(1.0), 0.45) * ring * a + col * pring * a;
  // 星体本身挡住后面（点已按远到近排序）：混合是 ONE / ONE_MINUS_SRC_ALPHA，alpha = 星体覆盖度 × 0.8；
  // 光晕、星芒、光环 alpha 为 0，仍是加法发光。重叠的星体显示前面那颗的颜色，不再相加成白色（2026-12-14）
  gl_FragColor = vec4(outc * vMod, clamp(body, 0.0, 1.0) * a * 0.8);
}`;

const BG_FS = /* glsl */`
precision highp float;
uniform vec2 uRes; uniform float uDpr, uTime;
// 星辰大海底色（2026-12-20 GR1220，交付包 7.1 §15）：深空底色、星云雾、星轨、星海、星门；都在背景这一遍里画，永远在数据点下面
uniform vec3 uPole;          // 北极星屏幕位置（设备像素，左下原点） + 是否显示
uniform vec4 uGal;           // 星系屏幕中心与半径（设备像素）：星轨在星系里更淡
uniform float uTrail, uTrailRot, uSea, uShimmer, uHorizon, uWarp, uWarpPh;
uniform vec4 uGate;          // 星门光晕：圆心、半径（设备像素）、强度
uniform vec4 uFogA, uFogB; uniform vec3 uFogColA, uFogColB;
uniform sampler2D tNoise;
uniform float uMilky, uStars, uTwk;   // 银河、星星亮度，星星是否闪（SKY1222）
uniform vec4 uMet[5]; uniform vec2 uMetD; uniform float uMetN; // 流星群：每颗的头部位置（设备像素）、尾长、亮度；共同的方向；颗数
// 轨道弧（2026-12-13 用户「黑色区域加圆弧」；GR1220 改冷蓝 #a9c0ff）：悬停 / 选中时调暗，开场渐入，不能点、不计数
uniform float uDeco;
uniform vec4 uArc[3]; uniform vec3 uArcB[3]; // 半长轴（设备像素）、扁率、转角、起点；弧长、亮度、线宽（设备像素）
uniform vec3 uArcC;
float arcA(vec2 p, vec4 a, vec3 b) {
  float c = cos(a.z), s = sin(a.z);
  vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y), ab = vec2(a.x, a.x * a.y);
  float k0 = length(q / ab), k1 = length(q / (ab * ab));
  float dist = abs(k0 * (k0 - 1.0) / max(k1, 1e-6));
  float t = mod(atan(q.y / ab.y, q.x / ab.x) - a.w + 12.566371, 6.2831853) / max(b.x, 1e-3);
  if (t > 1.0) return 0.0;
  return b.y * (1.0 - smoothstep(b.z * 0.5, b.z * 0.5 + uDpr, dist)) * pow(sin(3.1415927 * t), 0.8);
}
float h1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// 星星：每格最多一颗，位置、大小、颜色、闪烁相位都由格子的哈希定
vec3 starLayer(vec2 p, float cell, float dens, float seed, float rad) {
  vec2 g = p / cell, id = floor(g), f = (fract(g) - 0.5) * cell;
  float h = h2(id + seed);
  if (h > dens) return vec3(0.0);
  float a = h2(id + seed + 17.3), b = h2(id + seed + 41.7), c = h2(id + seed + 73.1);
  vec2 d = f - (vec2(a, b) - 0.5) * cell * 0.7;
  float r = length(d), sz = rad * mix(0.55, 1.25, c * c);
  float tw = 1.0 - uTwk * 0.55 * (0.5 + 0.5 * sin(uTime * (0.7 + 2.0 * a) + b * 6.28));
  vec3 tc = c > 0.86 ? vec3(1.0, 0.80, 0.60) : mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.98, 0.94), a);
  float v = exp(-r * r / (sz * sz)) * mix(0.35, 1.0, c);
  if (rad > 1.0 && c > 0.72) v += (exp(-abs(d.x) * 2.2) * exp(-abs(d.y) * 0.55) + exp(-abs(d.y) * 2.2) * exp(-abs(d.x) * 0.55)) * 0.30 * tw;   // 亮星带很小的十字光
  return tc * v * tw;
}
vec3 fogs(vec2 fc) {
  vec2 a = (fc - uFogA.xy) / uFogA.z, b = (fc - uFogB.xy) / uFogB.z;
  float na = texture2D(tNoise, fc / uRes.y * 0.55 + vec2(0.13, 0.41)).g;
  float nb = texture2D(tNoise, fc / uRes.y * 0.55 + vec2(0.57, 0.09)).g;
  return uFogColA * exp(-dot(a, a) * 2.4) * uFogA.w * (0.45 + 1.1 * na)
       + uFogColB * exp(-dot(b, b) * 2.4) * uFogB.w * (0.45 + 1.1 * nb);
}
void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc / uRes;
  // 1. 深空底色：上深蓝 → 下靛紫，北极星附近略亮
  vec3 col = mix(vec3(0.071, 0.047, 0.176), vec3(0.039, 0.051, 0.157), smoothstep(0.10, 0.55, uv.y));
  col = mix(col, vec3(0.020, 0.035, 0.110), smoothstep(0.55, 1.0, uv.y));
  vec2 pd = (fc - uPole.xy) / uRes.y; float pr2 = dot(pd, pd);
  col += (vec3(0.10, 0.14, 0.30) * exp(-pr2 * 7.0) + vec3(0.16, 0.13, 0.08) * exp(-pr2 * 70.0)) * 0.55 * uPole.z;
  col *= 1.0 - 0.35 * smoothstep(0.55, 1.25, length((uv - vec2(0.5, 0.55)) * vec2(uRes.x / uRes.y, 1.0)));
  // 2. 星云雾（蓝紫）
  col += fogs(fc);
  // 2b. 银河和星星（SKY1222）：一条从左上斜到右下的光带，中间有暗尘；星系（数据）所在的位置压暗，不和点、名字抢
  {
    float gq = length((fc - uGal.xy) / max(uGal.zw, vec2(1.0)));
    float clear = mix(0.40, 1.0, smoothstep(0.45, 1.15, gq)) * smoothstep(uHorizon * 0.8, uHorizon * 1.7, fc.y);
    vec2 md = normalize(vec2(uRes.x / uRes.y, -0.62)), mp = (fc - uRes * vec2(0.5, 0.60)) / uRes.y;
    float mu = dot(mp, md), mv = dot(mp, vec2(-md.y, md.x));
    vec2 w1 = texture2D(tNoise, vec2(mu * 0.33 + 0.2, mv * 0.6 + 0.3)).gr - 0.5;
    mv += w1.x * 0.15;
    float core = exp(-mv * mv / 0.0060), wide = exp(-mv * mv / 0.030);
    if (uMilky > 0.0) {
      // 三层噪声叠出云团；中间一条弯曲、断续的暗缝（尘埃带），这样才认得出是银河
      float n1 = texture2D(tNoise, vec2(mu * 0.75, mv * 1.7 + 0.1)).r, n2 = texture2D(tNoise, vec2(mu * 1.9 + 0.37, mv * 3.8 + w1.y * 0.3)).g, n3 = texture2D(tNoise, vec2(mu * 4.3 + 0.11, mv * 8.5)).r;
      float cloud = clamp((n1 * 0.5 + n2 * 0.32 + n3 * 0.18 - 0.28) * 2.3, 0.0, 1.35);
      float lane = exp(-pow((mv - 0.010 - w1.y * 0.09) / (0.012 + 0.022 * n2), 2.0)) * smoothstep(0.30, 0.55, n1 * 0.6 + n3 * 0.4);
      float dust = max(lane, smoothstep(0.50, 0.68, n2) * core * 0.6);
      vec3 mc = mix(vec3(0.34, 0.44, 0.92), vec3(1.0, 0.84, 0.72), core * (0.25 + 0.75 * n1));
      col += mc * (wide * 0.10 + core * 0.36) * (0.18 + cloud) * (1.0 - 0.86 * dust) * clear * uMilky;
    }
    if (uStars > 0.0) {
      vec2 sp = fc / uDpr;
      vec3 st = starLayer(sp, 34.0, 0.42, 3.0, 1.15) * 0.95 + starLayer(sp + 11.0, 13.0, 0.20, 9.0, 0.75) * 0.55;
      st += starLayer(sp + 5.0, 5.0, 0.80 * wide * wide, 21.0, 0.62) * 0.75;      // 银河里的细碎星
      col += st * clear * uStars;
    }
  }
  // 轨道弧：以画面中心为圆心的斜椭圆弧，不闭合、两端渐隐，比数据连线细、淡
  if (uDeco > 0.0) {
    vec2 p = fc - uRes * 0.5;
    col += uArcC * (arcA(p, uArc[0], uArcB[0]) + arcA(p, uArc[1], uArcB[1]) + arcA(p, uArc[2], uArcB[2])) * uDeco;
  }
  // 3. 星轨：以北极星为圆心的同心弧（长曝光），每道 20°–120°，极淡
  if (uTrail > 0.0 && uPole.z > 0.0) {
    vec2 dv = fc - uPole.xy; float r = length(dv) / uDpr;
    float sp = 5.0, k = floor(r / sp);
    if (h1(k * 1.731 + 0.3) < 0.62 && r > 30.0) {
      float len = radians(mix(20.0, 120.0, h1(k * 7.13 + 1.1)));
      float a = mod(atan(dv.y, dv.x) - h1(k * 3.37 + 2.7) * 6.2832 - uTrailRot, 6.2832);
      if (a < len) {
        float dr = abs(r - (k + 0.5) * sp) * uDpr;
        float line = 1.0 - smoothstep(0.3 * uDpr, 0.95 * uDpr, dr);
        float along = a / len;
        float tail = smoothstep(0.0, 0.15, along) * (0.5 + 0.5 * along);
        float hw = h1(k * 5.91 + 0.6);
        vec3 tc = hw < 0.14 ? vec3(1.0, 0.85, 0.64) : mix(vec3(0.60, 0.72, 1.0), vec3(0.88, 0.93, 1.0), h1(k * 9.7));
        float br = mix(0.35, 1.0, h1(k * 2.21));
        float gd = length((fc - uGal.xy) / uGal.zw);
        float att = mix(0.28, 1.0, smoothstep(0.55, 1.15, gd));       // 星系里更淡，不和连线、名字抢
        att *= smoothstep(uHorizon * 0.7, uHorizon * 1.5, fc.y);      // 贴近星海时淡出
        att *= smoothstep(30.0, 110.0, r);
        col += tc * line * tail * br * att * uTrail;
      }
    }
  }
  // 3b. 流星：头亮、尾巴渐隐（SKY1222）
  if (uMetN > 0.5) for (int i = 0; i < 5; i++) {
    vec4 M = uMet[i]; if (M.w < 0.001) continue;
    vec2 q = (fc - M.xy) / uDpr; float al = -dot(q, uMetD), ac = abs(q.x * uMetD.y - q.y * uMetD.x), L = M.z;
    float k = clamp(al / L, 0.0, 1.0);
    float body = smoothstep(-1.5, 0.5, al) * pow(1.0 - k, 1.8) * exp(-ac * ac / mix(1.3, 0.35, k)) * step(al, L);
    float hd = exp(-dot(q, q) / 5.0) + 0.22 * exp(-dot(q, q) / 60.0);
    col += (mix(vec3(1.0, 0.97, 0.90), vec3(0.50, 0.68, 1.0), smoothstep(0.0, 0.6, k)) * body + vec3(1.0, 0.96, 0.88) * hd) * M.w * smoothstep(uHorizon, uHorizon * 1.5, fc.y);
  }
  // 4. 星海：贴着地平线的银河光带 + 下方粼粼波光，缓慢起伏
  if (uSea > 0.0) {
    float x = fc.x / uDpr, W = uRes.x / uDpr, Hc = uRes.y / uDpr;
    float hz = uHorizon / uDpr + sin(x * 0.0045 + uTime * 0.16) * 5.0 + sin(x * 0.013 - uTime * 0.11) * 2.2;
    float y = fc.y / uDpr - hz;
    vec4 nz = texture2D(tNoise, vec2(x / W * 1.6 + uTime * 0.0015, clamp(y / (0.24 * Hc), -1.0, 1.0) * 0.5 + 0.5));
    float tex = mix(0.5, 1.3, nz.r) * (1.0 - 0.6 * smoothstep(0.55, 0.85, nz.g));
    vec3 bandCol = mix(vec3(0.40, 0.45, 0.80), vec3(0.80, 0.70, 0.88), nz.b);
    float above = max(y, 0.0);
    float glow = exp(-above / (0.07 * Hc)) * 0.17 + exp(-pow(y / (0.022 * Hc), 2.0)) * 0.20;
    col += bandCol * glow * tex * uSea;
    col += vec3(0.95, 0.84, 0.70) * 0.09 * exp(-pow((x / W - 0.62) / 0.15, 2.0)) * exp(-pow(y / (0.035 * Hc), 2.0)) * uSea;
    if (y < 0.0) {
      float dep = clamp(-y / max(hz, 1.0), 0.0, 1.0);
      col = mix(col, vec3(0.030, 0.035, 0.095), smoothstep(0.0, 1.0, dep) * 0.6 * uSea);
      col += bandCol * 0.07 * exp(-dep * 3.0) * tex * uSea;
      if (uShimmer > 0.0) {
        vec2 g = vec2(x / 7.0, -y / 3.0); vec2 cell = floor(g);
        float hh = h2(cell);
        if (hh > 0.86) {
          vec2 cp = fract(g);
          float tw = pow(0.5 + 0.5 * sin(uTime * (1.1 + hh * 2.2) + hh * 40.0), 6.0);
          float gl = (1.0 - smoothstep(0.0, 0.45, abs(cp.x - 0.5))) * (1.0 - smoothstep(0.0, 0.32, abs(cp.y - 0.5)));
          col += vec3(0.72, 0.80, 1.0) * gl * tw * 0.32 * (1.0 - dep * 0.7) * uShimmer * uSea;
        }
      }
    }
  }
  // 5. 星门进场：环门的柔光（细环本身是最外圈轨道环，这里只补一圈辉光）
  if (uGate.w > 0.001) {
    float gr = length(fc - uGate.xy), gw = 7.0 * uDpr;
    col += vec3(0.62, 0.80, 1.0) * (exp(-pow((gr - uGate.z) / gw, 2.0)) * 0.55 + exp(-pow((gr - uGate.z) / (gw * 4.0), 2.0)) * 0.18) * uGate.w;
    col += vec3(1.0, 0.90, 0.72) * exp(-pow((gr - uGate.z) / (1.4 * uDpr), 2.0)) * 0.35 * uGate.w;
  }
  // 6. 星门进场：跃迁光线（只在进场的 ~0.6 秒里）
  if (uWarp > 0.001) {
    vec2 dv = (fc - 0.5 * uRes) / uDpr; float r = length(dv), ang = atan(dv.y, dv.x);
    float b = floor((ang + 3.14159) / 6.28318 * 220.0), hb = h1(b * 1.37 + 0.5);
    if (hb > 0.3) {
      float ac = (b + 0.5) / 220.0 * 6.28318 - 3.14159;
      float da = abs(ang - ac) * r;
      float R = length(uRes / uDpr) * 0.5;
      float head = fract(hb * 7.3 + uWarpPh * (0.7 + hb)) * R * 1.2 + 30.0;
      float L = mix(30.0, 240.0, uWarp) * (0.45 + hb);
      float seg = smoothstep(head - L, head, r) * (1.0 - smoothstep(head, head + 4.0, r));
      float w = 1.0 - smoothstep(0.35, 1.25, da);
      col += mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.96, 0.88), hb) * seg * w * uWarp * 0.9 * smoothstep(24.0, 110.0, r);
    }
  }
  gl_FragColor = vec4(col, 1.0);
}`;

// 数据星云（动态类别，2026-12-20 GR1220）：正对镜头的四边形，一次绘制 4 团；位置 = 类别归属点和成员的重心
const NEB_VS = /* glsl */`
attribute vec4 aN;   // xyz 中心, w 半径（世界单位）
attribute vec2 aNS;  // x 种子, y 亮度
attribute vec4 aNK;  // ST1228：rgb 星云色, w 形状（1 治理 / 2 智能体 / 3 漏洞 / 4 模型）
uniform float uTime, uDrift;
varying vec2 vQ; varying vec2 vS; varying vec4 vK;
void main() {
  vK = aNK;
  vec3 c = aN.xyz + vec3(sin(uTime * 0.11 + aNS.x * 7.0), sin(uTime * 0.07 + aNS.x * 3.0) * 0.6, cos(uTime * 0.09 + aNS.x * 5.0)) * 6.0 * uDrift;
  vec4 mv = modelViewMatrix * vec4(c, 1.0);
  mv.xy += position.xy * aN.w * 1.45;
  vQ = position.xy * 1.45; vS = aNS;
  gl_Position = projectionMatrix * mv;
}`;
const NEB_FS = /* glsl */`
precision highp float;
uniform sampler2D tNoise; uniform float uTime, uDrift; uniform vec3 uCol;
varying vec2 vQ; varying vec2 vS; varying vec4 vK;
void main() {
  float r = length(vQ); vec2 p = vQ;
  float n = texture2D(tNoise, vQ * 0.32 + vec2(vS.x * 3.1, vS.x * 1.7) + vec2(uTime * 0.004, uTime * 0.003) * uDrift).g;
  float n2 = texture2D(tNoise, vQ * 0.7 + vec2(vS.x * 1.3, 0.5)).r;
  // ST1228：四种星云形状。治理：圆、匀的发射星云；智能体：环状（卫星轨道）；漏洞：顺着彗尾方向拉长；模型：两瓣（脉冲星风）
  float base;
  if (vK.w < 1.5) base = exp(-r * r * 1.4);
  else if (vK.w < 2.5) base = exp(-pow((r - 0.62) / 0.30, 2.0)) + exp(-r * r * 7.0) * 0.25;
  else if (vK.w < 3.5) { float u = dot(p, vec2(0.78, -0.62)), v = dot(p, vec2(0.62, 0.78)); base = exp(-pow((u - 0.22) / 0.78, 2.0) - pow(v / (0.26 + 0.12 * max(u, 0.0)), 2.0)); }
  else { vec2 pr = vec2(0.8253 * p.x - 0.5646 * p.y, 0.5646 * p.x + 0.8253 * p.y); base = exp(-(pow(abs(pr.x) - 0.55, 2.0) * 6.0 + pr.y * pr.y * 9.0)) + exp(-r * r * 10.0) * 0.4; }
  float m = base * (0.35 + 1.1 * n * n2);
  m *= 1.0 - smoothstep(1.1, 1.45, r);
  gl_FragColor = vec4(mix(vK.rgb, vec3(0.75, 0.80, 1.0), 0.25) * m * 0.26 * vS.y, 1.0);
}`;

// 装饰行星：屏幕固定位置、一次绘制 4 颗（带环的金色气态行星 + 蓝 / 青 / 灰）；2026-12-20 GR1220 从背景着色器里移出来
const PLANET_VS = /* glsl */`
attribute vec4 aP;  // x,y: 画布比例(0..1, 左上原点)  z: 直径(CSS px)  w: 1 = 带环
attribute vec3 aC;
attribute float aA;   // 单颗的透明度（被话题小星球挤到、推不开时淡出）
uniform float uDpr;
varying vec4 vP; varying vec3 vC; varying float vA;
void main() {
  vP = aP; vC = aC; vA = aA;
  gl_Position = vec4(aP.x * 2.0 - 1.0, 1.0 - aP.y * 2.0, 0.0, 1.0);
  gl_PointSize = aP.z * uDpr * (aP.w > 2.5 ? 1.0 : aP.w > 1.5 ? 4.4 : aP.w > 0.5 ? 2.3 : 1.25);
}`;
const PLANET_FS = /* glsl */`
precision highp float;
uniform float uAlpha, uTime;
varying vec4 vP; varying vec3 vC; varying float vA;
// 黑洞：黑影 + 光子环 + 斜着的吸积盘（盘的背面被引力弯到上方，成一道拱；转向我们的一侧更亮）
vec4 hole(vec2 q) {
  float r = length(q);
  vec2 p = vec2(q.x * 0.956 + q.y * 0.292, -q.x * 0.292 + q.y * 0.956);
  float e = length(vec2(p.x, p.y * 4.6)), an = atan(p.y * 4.6, p.x);
  float band = smoothstep(1.35, 1.7, e) * (1.0 - smoothstep(2.3, 4.0, e));
  float streak = 0.78 + 0.22 * sin(e * 7.0 + an * 2.0 - uTime * 1.6) ;
  float dop = 1.0 + 0.55 * (-p.x / 3.6);
  float heat = 1.0 - smoothstep(1.4, 3.4, e);
  vec3 dc = mix(vec3(0.80, 0.26, 0.10), mix(vC, vec3(1.0, 0.95, 0.84), heat * 0.8), heat);
  float shadow = 1.0 - smoothstep(0.96, 1.06, r);
  float photon = exp(-pow((r - 1.13) / 0.085, 2.0));
  float arch = smoothstep(1.05, 1.25, r) * (1.0 - smoothstep(1.35, 1.95, r)) * smoothstep(-0.55, 0.5, p.y);
  float back = p.y > 0.0 ? band * (1.0 - shadow) : 0.0, front = p.y > 0.0 ? 0.0 : band;
  vec3 col = vC * exp(-r * r / 5.0) * 0.16 * (1.0 - smoothstep(3.2, 4.3, r));
  col += dc * back * streak * dop * 0.85 + vec3(1.0, 0.74, 0.44) * arch * 0.62 * dop;
  col *= 1.0 - shadow;
  col += vec3(1.0, 0.90, 0.74) * photon * 0.80 * dop;
  col += dc * front * streak * dop;
  return vec4(col, max(shadow, max(front, back) * 0.6));
}
// 远处的旋涡星系：两条旋臂、偏暖的核，慢慢转
vec4 spiral(vec2 q) {
  float t = vP.x * 9.0, c = cos(t), s = sin(t);
  vec2 p = vec2(c * q.x + s * q.y, (-s * q.x + c * q.y) * 1.9);
  float r = length(p), an = atan(p.y, p.x);
  float arm = pow(0.5 + 0.5 * cos(2.0 * an + 5.2 * log(r + 0.06) + uTime * 0.05), 1.6);
  float fall = 1.0 - smoothstep(0.55, 0.98, r);
  vec3 col = vC * (0.12 + 0.75 * arm) * exp(-r * 2.3) * fall * 0.85 + vec3(1.0, 0.88, 0.72) * (exp(-r * r / 0.012) * 0.85 + exp(-r * r / 0.05) * 0.28);
  return vec4(col * (1.0 - smoothstep(0.85, 1.0, length(q))), 0.0);
}
void main() {
  if (vP.w > 1.5) {
    vec2 c = gl_PointCoord * 2.0 - 1.0; c.y = -c.y;
    gl_FragColor = (vP.w > 2.5 ? spiral(c) : hole(c * 4.4)) * uAlpha * vA;
    return;
  }
  float ext = vP.w > 0.5 ? 2.3 : 1.25;
  vec2 q = (gl_PointCoord * 2.0 - 1.0) * ext; q.y = -q.y;
  float r = length(q);
  float body = 1.0 - smoothstep(0.96, 1.04, r);
  vec3 n = vec3(q, sqrt(max(0.0, 1.0 - r * r)));
  float lit = clamp(dot(n, normalize(vec3(-0.55, 0.5, 0.65))), 0.0, 1.0);
  vec3 pc = vC * (0.10 + 0.95 * lit) + vec3(1.0) * pow(lit, 20.0) * 0.18;
  if (vP.w < 0.5 && vP.z > 16.0) pc *= 0.86 + 0.20 * sin(q.y * 7.0 + sin(q.x * 4.0 + 1.0) * 1.3) * sin(q.x * 5.0 - q.y * 3.0 + 2.0) + 0.10 * sin(q.x * 11.0 + q.y * 9.0);   // 大一点的行星有明暗斑块
  float ringF = 0.0, ringB = 0.0;
  if (vP.w > 0.5) {
    pc *= 0.9 + 0.12 * sin(q.y * 13.0 + q.x * 2.0);
    vec2 rq = vec2(q.x * 0.96 + q.y * 0.28, -q.x * 0.28 + q.y * 0.96);
    float e = length(vec2(rq.x, rq.y * 3.6));
    float band = smoothstep(1.42, 1.52, e) * (1.0 - smoothstep(1.95, 2.08, e)) * (0.6 + 0.4 * smoothstep(1.6, 1.9, e));
    if (rq.y < 0.0) ringF = band; else ringB = band;
  }
  float atm = exp(-pow((r - 1.0) * 7.0, 2.0)) * 0.22;
  vec3 col = vC * 1.05 * ringB * 0.55;
  float a = ringB * 0.55;
  col = mix(col, pc, body); a = max(a, body);
  col += vC * 1.05 * ringF * 0.65; a = max(a, ringF * 0.65);
  col += vC * atm; a = max(a, atm);
  gl_FragColor = vec4(col * uAlpha * vA, a * uAlpha * vA);
}`;

// 北极星：固定在画布右上角，全图唯一带十字星芒；缓慢呼吸
const POLARIS_VS = /* glsl */`
uniform float uDpr, uPx, uTime, uBreath; uniform vec2 uNdc;
varying float vB; varying float vG; varying float vT;
void main() {
  gl_Position = vec4(uNdc, 0.0, 1.0);
  float s = 0.5 + 0.5 * sin(uTime * 6.28318 / uBreath); s = s * s * (3.0 - 2.0 * s);
  // 闪耀（SKY1222）：细小的明暗跳动 + 约每 4.5 秒一次光芒迸开
  float tw = sin(uTime * 5.3) * sin(uTime * 3.1 + 1.0) * 0.5 + sin(uTime * 8.7) * 0.22;
  float ph = fract(uTime / 4.5 + 0.35);
  vG = smoothstep(0.0, 0.10, ph) * exp(-max(0.0, ph - 0.10) * 9.0) * step(0.0001, uTime);
  vB = 0.90 + 0.18 * s + 0.12 * tw + 0.40 * vG; vT = uTime;
  gl_PointSize = uPx * uDpr * (0.97 + 0.06 * s);
}`;
const POLARIS_FS = /* glsl */`
precision highp float;
uniform vec3 uCore, uHalo; uniform float uAlpha;
varying float vB; varying float vG; varying float vT;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0; float r = length(q);
  float core = exp(-r * r / 0.0006), inner = exp(-r * r / 0.0040);
  float halo = exp(-r * r / 0.024) * 0.42 + exp(-r / 0.21) * 0.10 * (1.0 + 0.8 * vG);
  float pw = 3.6 - 1.7 * vG;   // 迸开时十字星芒变长
  float sx = exp(-abs(q.y) * 120.0) * pow(max(0.0, 1.0 - abs(q.x)), pw);
  float sy = exp(-abs(q.x) * 120.0) * pow(max(0.0, 1.0 - abs(q.y)), pw);
  vec2 d = vec2(q.x + q.y, q.x - q.y) * 0.7071;   // 斜向的短星芒
  float dg = (exp(-abs(d.y) * 120.0) * pow(max(0.0, 1.0 - abs(d.x)), 9.0 - 4.5 * vG) + exp(-abs(d.x) * 120.0) * pow(max(0.0, 1.0 - abs(d.y)), 9.0 - 4.5 * vG)) * (0.35 + 0.55 * vG);
  float an = atan(q.y, q.x);
  float rays = pow(0.5 + 0.5 * sin(an * 9.0 + vT * 0.35), 6.0) * pow(0.5 + 0.5 * sin(an * 5.0 - vT * 0.27), 2.0) * exp(-r / 0.17) * (0.10 + 0.45 * vG);
  float rg = exp(-pow((r - 0.10 - 0.45 * (1.0 - vG)) / 0.03, 2.0)) * vG * vG * 0.10;   // 迸开时一圈很淡的光晕
  vec3 col = uCore * (core * 1.8 + inner * 0.8) + uHalo * (halo + (sx + sy) * 0.95 + dg + rays) + vec3(0.7, 0.82, 1.0) * rg;
  gl_FragColor = vec4(col * vB * uAlpha * (1.0 - smoothstep(0.86, 1.0, r)), 1.0);
}`;

// 装饰星尘（只在深色版）：固定像素上限、无形状、无辉光，缓慢闪烁
const DUST_VS = /* glsl */`
attribute vec3 aDust; // x: 世界尺寸  y: 亮度  z: 闪烁相位
uniform float uProj, uTime, uFade, uTw;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aDust.x * uProj / max(1.0, -mv.z), 1.0, 3.0);
  vA = aDust.y * (1.0 - uTw + uTw * sin(uTime * 0.9 + aDust.z)) * uFade;
  gl_Position = projectionMatrix * mv;
}`;
const DUST_FS = /* glsl */`
precision mediump float;
varying float vA;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = (1.0 - smoothstep(0.2, 1.0, d)) * vA;
  gl_FragColor = vec4(vec3(0.78, 0.88, 1.0) * a, 1.0);
}`;

const EDGE_VS = /* glsl */`
attribute vec2 quad;            // x: 0..1 沿线, y: -1..1 横向
attribute vec3 iA; attribute vec3 iB;
attribute vec4 iCol;            // rgb + 不透明度
attribute vec4 iP;              // x: 线宽(CSS px)  y: 虚线  z: 流动光点强度  w: 画出进度(负数=从 B 端画起)
attribute vec2 iQ;              // x: 相位  y: 流速倍数
uniform vec2 uRes; uniform float uDpr, uNear, uFogNear, uFogFar, uScanW, uScanA; uniform vec4 uScan;
varying float vScan;
varying vec4 vCol; varying vec4 vP; varying vec2 vQ; varying float vT; varying float vAcross; varying float vHalfW; varying float vLen; varying float vFog;
void main() {
  vec4 va = viewMatrix * vec4(iA, 1.0);
  vec4 vb = viewMatrix * vec4(iB, 1.0);
  // 近平面裁切
  float zn = -uNear * 1.5;
  if (va.z > zn && vb.z > zn) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (va.z > zn) va = mix(va, vb, (va.z - zn) / (va.z - vb.z));
  if (vb.z > zn) vb = mix(vb, va, (vb.z - zn) / (vb.z - va.z));
  vec4 ca = projectionMatrix * va, cb = projectionMatrix * vb;
  vec2 sa = ca.xy / ca.w * uRes * 0.5, sb = cb.xy / cb.w * uRes * 0.5;
  vec2 d = sb - sa; float len = length(d);
  vec2 dir = len > 0.0001 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float halfW = max(iP.x * uDpr * 0.5, 0.5);
  float ext = halfW + 1.0;
  vec4 cp = mix(ca, cb, quad.x);
  cp.xy += nrm * quad.y * ext / (uRes * 0.5) * cp.w;
  gl_Position = cp;
  vT = quad.x; vAcross = quad.y * ext; vHalfW = halfW; vLen = len;
  float z = -mix(va.z, vb.z, quad.x);
  vFog = 1.0 - smoothstep(uFogNear, uFogFar, z);
  vCol = iCol; vP = iP; vQ = iQ;
  vec3 wp = mix(iA, iB, quad.x); float sd = dot(wp, uScan.xyz) - uScan.w;
  vScan = uScanA > 0.0 ? exp(-sd * sd / (2.0 * uScanW * uScanW)) * uScanA : 0.0;
}`;
const EDGE_FS = /* glsl */`
precision highp float;
uniform float uTime, uDpr; uniform vec3 uFlow;
varying float vScan;
varying vec4 vCol; varying vec4 vP; varying vec2 vQ; varying float vT; varying float vAcross; varying float vHalfW; varying float vLen; varying float vFog;
void main() {
  float draw = vP.w;
  float tt = draw < 0.0 ? 1.0 - vT : vT;
  if (tt > abs(draw)) discard;
  float aa = 1.0 - smoothstep(vHalfW - 0.6, vHalfW + 0.6, abs(vAcross));
  float a = vCol.a * aa * mix(0.25, 1.0, vFog) * (1.0 + 1.3 * vScan);
  float s = vT * vLen / uDpr;                      // 沿线 CSS 像素
  if (vP.y > 0.5) { float m = mod(s, 7.0); a *= 1.0 - smoothstep(3.6, 4.4, m); }
  vec3 rgb = vCol.rgb;
  float flow = 0.0;
  if (vP.z > 0.001) {
    float spacing = mix(64.0, 30.0, clamp(vP.z, 0.0, 1.0));
    float ph = fract(s / spacing - uTime * (0.55 * vQ.y) + vQ.x);
    float dl = 5.0 / spacing;                      // 光点长度约 5px
    flow = smoothstep(0.0, dl, ph) * (1.0 - smoothstep(dl, dl * 2.2, ph));
    flow *= vP.z * (1.0 - smoothstep(vHalfW + 0.2, vHalfW + 1.4, abs(vAcross) * 0.7));
    flow *= mix(0.35, 1.0, vFog) * min(1.0, vCol.a * 3.0 + 0.15);
  }
  gl_FragColor = vec4(rgb * a + uFlow * flow * 1.1, 1.0);
}`;

/* ======================================================================
 * 4. mount
 * ==================================================================== */
export function mount(host, data, options = {}) {
  const opt = { ...DEFAULTS, ...options };
  const layoutPos = (options.layout && options.layout.pos) || {};

  /* ---------------- 4.1 数据准备 ---------------- */
  const raw = data.nodes;
  const contentTotal = raw.filter((n) => n.type !== 'hub').length;
  const N = [];                       // 参与绘制的点（去掉孤点）
  const idx = new Map();
  for (const n of raw) {
    if (!(n.degree > 0)) continue;
    const o = { ...n, i: N.length };
    o.ng = n.type === 'news' ? n.group : null;   // ST1228：动态的类别（gov / agent / vuln / model），下一行会被类型组覆盖
    o.group = n.type === 'hub' ? HUB_GROUP[n.hub] : GROUP_OF[n.type];
    o.shell = n.type === 'hub' ? SHELL[n.hub] : SHELL[n.type];
    N.push(o); idx.set(n.id, o.i);
  }
  const E = [];
  for (const e of data.edges) {
    const s = idx.get(e.s), t = idx.get(e.t);
    if (s == null || t == null) continue;
    E.push({ ...e, si: s, ti: t, j: E.length, rel: REL.includes(e.type) });
  }
  const NC = N.length, EC = E.length;
  const adj = Array.from({ length: NC }, () => []);
  for (const e of E) { adj[e.si].push(e.j); adj[e.ti].push(e.j); }

  // 坐标：用预先算好的；缺的放在邻居旁边（新增点「出现在邻居旁边」）
  const base = new Float32Array(NC * 3);
  const have = new Uint8Array(NC);
  for (const n of N) { const p = layoutPos[n.id]; if (p) { base.set(p, n.i * 3); have[n.i] = 1; } }
  for (let pass = 0; pass < 3; pass++) {
    for (const n of N) {
      if (have[n.i]) continue;
      let cx = 0, cy = 0, cz = 0, k = 0;
      for (const j of adj[n.i]) { const o = E[j].si === n.i ? E[j].ti : E[j].si; if (have[o]) { cx += base[o * 3]; cy += base[o * 3 + 1]; cz += base[o * 3 + 2]; k++; } }
      if (!k && pass < 2) continue;
      const r = h01(n.id), r2 = h01(n.id + '~'), r3 = h01(n.id + '#');
      if (k) { cx /= k; cy /= k; cz /= k; } else { cx = (r - 0.5) * 600; cy = (r2 - 0.5) * 300; cz = (r3 - 0.5) * 600; }
      base[n.i * 3] = cx + (r - 0.5) * 18; base[n.i * 3 + 1] = cy + (r2 - 0.5) * 18; base[n.i * 3 + 2] = cz + (r3 - 0.5) * 18;
      have[n.i] = 1;
    }
  }

  // 尺寸（世界单位直径）：按关联数对数缩放
  const size = new Float32Array(NC);
  for (const n of N) {
    const d = n.degree || 1, L = Math.log2(1 + d);
    let s;
    if (n.type === 'law') s = 3.0 + 1.55 * L;
    else if (n.type === 'hub') s = Math.min(15, 5.2 + 1.25 * L);
    else if (n.type === 'news') s = 1.9 + 0.75 * Math.log2(1 + (n.reports || 1)) + (n.lawNews ? 0.6 : 0);
    else if (n.type === 'expert') s = 3.0 + 0.6 * L;
    else if (n.type === 'model') s = 1.8 + (n.overallRank && n.overallRank <= 10 ? 1.2 : 0);
    else s = 2.0 + 0.55 * L;
    size[n.i] = s;
  }

  // 回放用的时间刻度
  const tNode = new Float32Array(NC);
  for (const n of N) {
    if (n.date) { const [y, m, d] = n.date.split('-').map(Number); tNode[n.i] = y + ((m || 1) - 1 + ((d || 1) - 1) / 31) / 12; }
    else if (n.year) tNode[n.i] = n.year + 0.5;
    else if (n.type === 'hub' && (n.hub === 'region' || n.hub === 'topic')) tNode[n.i] = 2015.5;
    else tNode[n.i] = n.type === 'hub' ? -1 : 2027.15 + h01(n.id) * 0.4;
  }
  for (const n of N) { // 其他归属点：随它最早的成员一起出现
    if (tNode[n.i] !== -1) continue;
    let m = 9999;
    for (const j of adj[n.i]) { const o = E[j].si === n.i ? E[j].ti : E[j].si; if (tNode[o] > 0) m = Math.min(m, tNode[o]); }
    tNode[n.i] = m === 9999 ? 2027.2 : m - 0.02;
  }

  // 名字优先级（越小越先显示）
  const prio = new Float32Array(NC);
  for (const n of N) {
    let p;
    if (n.type === 'hub') p = (n.hub === 'region' || n.hub === 'newsgroup') ? 0 : n.hub === 'topic' ? 40 : n.hub === 'vendor' || n.hub === 'org' || n.hub === 'inccat' ? 70 : 90;
    else if (n.type === 'law') p = n.top10 ? n.top10 : 12 + 60 / Math.log2(2 + n.degree);
    else p = 140 - Math.log2(1 + n.degree) * 6;
    if (n.glow === 'headline') p = -1;            // 今日头条：名字优先显示
    prio[n.i] = p;
  }
  const prioOrder = [...N.keys()].sort((a, b) => prio[a] - prio[b]);

  // 搜索索引
  const expertName = new Map(N.filter((n) => n.type === 'expert').map((n) => [n.id.split(':')[1], n.label]));
  const searchText = N.map((n) => [n.label, n.full, n.en, n.name, n.source, n.org, n.vendor, n.kind].filter(Boolean).join(' ').toLowerCase());

  const counts = {};
  for (const g of TYPE_GROUPS) counts[g.key] = 0;
  for (const n of raw) if (n.type !== 'hub') counts[GROUP_OF[n.type]]++;
  const news7 = raw.filter((n) => n.type === 'news' && (n.age ?? 99) < 7).length;
  // 只显示数据里真有的类型（精简版没有模型、专家等）
  const GROUPS = TYPE_GROUPS.filter((g) => counts[g.key] > 0);
  if (!opt.types) { opt.types = {}; for (const n of raw) if (n.type !== 'hub' && n.defaultOn) opt.types[GROUP_OF[n.type]] = true; }
  if (opt.newsDays == null) opt.newsDays = raw.some((n) => n.type === 'news' && n.defaultOn && (n.age ?? 0) >= 7) ? 30 : 7;
  const trimmed = !!(data.meta && (data.meta.trimmedFrom || /精简/.test(data.meta.what || '')));
  const lawsByRegion = {};
  for (const n of raw) if (n.type === 'law') lawsByRegion[n.region] = (lawsByRegion[n.region] || 0) + 1;

  /* ---------------- 4.1b 星辰大海：法域、小星球、数据星云（2026-12-20 GR1220，全部按数据现算） ---------------- */
  const nbr = (j, i) => (E[j].si === i ? E[j].ti : E[j].si);
  // 法域：法规、法域归属点；「保持亮」的点 = 这个法域的法规 + 归属点 + 直接关联这些法规的内容（筛选只调暗、不隐藏）
  const regLaws = Object.fromEntries(REGS.map((r) => [r, N.filter((n) => n.type === 'law' && n.region === r).map((n) => n.i)]));
  const regHub = Object.fromEntries(REGS.map((r) => [r, N.findIndex((n) => n.id === 'region:' + r)]));
  const regKeep = {};
  for (const r of REGS) {
    const k = new Uint8Array(NC);
    for (const n of N) if ((n.type === 'law' && n.region === r) || n.id === 'region:' + r) k[n.i] = 1;
    for (const e of E) {
      const a = N[e.si], b = N[e.ti];
      if (a.type === 'law' && a.region === r && b.type !== 'law' && !(b.type === 'hub' && b.hub === 'region')) k[b.i] = 1;
      if (b.type === 'law' && b.region === r && a.type !== 'law' && !(a.type === 'hub' && a.hub === 'region')) k[a.i] = 1;
    }
    regKeep[r] = k;
  }
  // 话题小星球：主题归属点，大小按关联法规数（6 + 2.4·√部数），≥ 9 部的带环；按部数从多到少排（色调按这个顺序）
  const topicPl = [];
  for (const n of N) if (n.type === 'hub' && n.hub === 'topic') {
    const ls = new Set(); for (const j of adj[n.i]) { const o = nbr(j, n.i); if (N[o].type === 'law') ls.add(o); }
    topicPl.push({ i: n.i, laws: ls.size });
  }
  topicPl.sort((a, b) => b.laws - a.laws);
  for (const pl of topicPl) size[pl.i] = 6 + 2.4 * Math.sqrt(pl.laws);
  // 数据星云：动态类别归属点 + 归到它下面的动态（belong 线）；按条数从多到少，最多 4 团
  const nebs = [];
  for (const n of N) if (n.type === 'hub' && n.hub === 'newsgroup') {
    const mem = []; for (const j of adj[n.i]) { const e = E[j], o = nbr(j, n.i); if (e.type === 'belong' && N[o].type === 'news') mem.push(o); }
    nebs.push({ i: n.i, key: n.id.split(':')[1], members: mem, m: mem.length });
  }
  nebs.sort((a, b) => b.m - a.m);
  if (nebs.length > 4) nebs.length = 4;
  const nebOfHub = new Map(nebs.map((nb) => [nb.i, nb]));
  // 星云中心 = 类别归属点和全部成员的重心（成员被筛掉时也不跳）
  function nebCenter(nb, P) { const c = [0, 0, 0], n = nb.members.length + 1; for (const i of [nb.i, ...nb.members]) for (let a = 0; a < 3; a++) c[a] += P[i * 3 + a] / n; return c; }

  /* ---------------- 4.2 状态 ---------------- */
  const S = {
    theme: 'dark',
    types: Object.fromEntries(GROUPS.map((g) => [g.key, !!opt.types[g.key]])),
    newsDays: opt.newsDays,
    region: null,
    hover: -1, selected: -1, pinnedHover: -1,
    replay: { active: false, playing: false, y: 2027.7, t0: 0, y0: 2015.6 },
    full: false,
    quality: opt.quality || 0, // 0 全效果 / 1 降级 / 2 再降级
    legendOpen: false, // 图例默认收起成一行
    regFly: null,      // 飞入的法域（点法域名字；法域筛选时同 region）
  };
  const uid = 'ag' + Math.random().toString(36).slice(2, 8);
  const visT = new Float32Array(NC);     // 目标可见性 0/1
  const vis = new Float32Array(NC);      // 当前可见性（平滑）
  const emphT = new Float32Array(NC).fill(1);
  const emph = new Float32Array(NC).fill(1);
  const born = new Float32Array(NC);     // 回放时新生辉光
  const pos = new Float32Array(NC * 3);  // 当前坐标（不含开场缩放）
  const renderPos = new Float32Array(NC * 3); // 实际绘制坐标
  const posFrom = new Float32Array(NC * 3);
  const posTo = new Float32Array(NC * 3);
  let relayout = { t0: -1, dur: 600 };
  let sceneR = 400;
  let homeT = [0, 0, 0];
  let extV = 300, extH = 300;
  const eVis = new Float32Array(EC);
  const eEmph = new Float32Array(EC).fill(1);
  const eEmphT = new Float32Array(EC).fill(1);
  const eDraw = new Float32Array(EC).fill(1);
  let away = false;                  // QP1228：镜头因为选中飞离了全景（calmInline 时，没飞过就不用飞回）
  let blkAt = -1e9, blkCache = [];   // 挡住名字的界面元素的位置（见 blockers()）

  /* ---------------- 4.3 DOM ---------------- */
  host.innerHTML = '';
  const root = h('div', { class: 'ag-root', 'data-theme': S.theme, role: 'region', 'aria-label': '安全洞察图谱' });
  root.innerHTML = `
  <div class="ag-head">
    <div class="ag-titles">
      <h2 class="ag-title">安全洞察图谱</h2>
      <p class="ag-sub">${trimmed ? `<b>${fmtN(contentTotal)}</b> 条相互关联的内容 · 每天更新` : `全站 <b>${fmtN(contentTotal)}</b> 条内容 · 每天更新`}</p>
    </div>
    <div class="ag-tools">
      <div class="ag-search" role="search">
        ${ICON.search}
        <input type="search" placeholder="搜索法规、问答、动态…" aria-label="在图谱中搜索" role="combobox" aria-expanded="false" aria-controls="ag-results" aria-autocomplete="list" autocomplete="off" spellcheck="false">
        <span class="ag-kbd" aria-hidden="true">/</span>
        <div class="ag-pop" id="ag-results" role="listbox" aria-label="搜索结果"></div>
      </div>
      <div style="position:relative">
        <button class="ag-btn" data-act="types" aria-expanded="false" aria-haspopup="true" aria-label="内容类型">${ICON.layers}<span class="ag-lbl-long">内容类型</span><span class="ag-count" data-r="typecount"></span></button>
        <div class="ag-pop" data-pop="types" role="dialog" aria-label="内容类型"></div>
      </div>
      <div style="position:relative">
        <button class="ag-btn" data-act="region" aria-expanded="false" aria-haspopup="true">${ICON.globe}<span data-r="regionlbl">全部法域</span>${ICON.chev}</button>
        <div class="ag-pop" data-pop="region" role="dialog" aria-label="法域筛选" style="min-width:200px"></div>
      </div>
      <button class="ag-btn" data-act="replay" aria-pressed="false" aria-label="时间回放" title="时间回放">${ICON.play}<span class="ag-lbl-long">时间回放</span></button>
      <button class="ag-icon" data-act="reset" aria-label="复位视角" title="复位">${ICON.reset}</button>
      <button class="ag-icon ag-open-full" data-act="full" aria-label="全屏探索" title="全屏探索">${ICON.expand}</button>
      <button class="ag-btn ag-close-full" data-act="exitfull" aria-label="退出全屏">${ICON.close}<span>退出全屏</span></button>
    </div>
  </div>
  <div class="ag-stage">
    <div class="ag-labels" aria-hidden="true"></div>
    <div class="ag-regs"></div>
    <button class="ag-back" data-act="back" aria-label="返回全景（Esc）">${ICON.chev}返回全景</button>
    <div class="ag-card" aria-hidden="true"></div>
    <div class="ag-tip" aria-hidden="true"></div>
    <div class="ag-legend"></div>
    <div class="ag-zoom"><button data-act="zin" aria-label="放大">${ICON.plus}</button><hr><button data-act="zout" aria-label="缩小">${ICON.minus}</button></div>
    <div class="ag-replay" aria-hidden="true">
      <div class="ag-year"><span data-r="year">2016</span><small data-r="ycount"></small></div>
      <div class="ag-rbar">
        <button class="ag-icon" data-act="rplay" aria-label="暂停">${ICON.pause}</button>
        <div class="ag-track" role="slider" tabindex="0" aria-label="回放进度" aria-valuemin="2016" aria-valuemax="2027" aria-valuenow="2016">
          <div class="ag-rail"></div><div class="ag-fill"></div><div class="ag-ticks"></div><div class="ag-knob"></div>
        </div>
        <button class="ag-btn ag-skip" data-act="rskip">跳过</button>
        <button class="ag-icon" data-act="rclose" aria-label="结束回放">${ICON.close}</button>
      </div>
    </div>
    <aside class="ag-panel" aria-label="详情" aria-hidden="true">
      <button class="ag-panel-close" data-act="deselect" aria-label="关闭详情（Esc）">${ICON.close}</button>
      <div class="ag-panel-body"></div>
    </aside>
    <div class="ag-loading"><div class="ag-loading-in"><div class="ag-pulse"><i></i><i></i><i></i><b></b></div><span>正在展开安全洞察图谱…</span></div></div>
    <div class="ag-toast" role="status" aria-live="polite"></div>
    <p class="ag-sr" data-r="desc"></p>
  </div>`;
  host.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const stage = $('.ag-stage');
  const labelLayer = $('.ag-labels');
  const card = $('.ag-card');
  const tip = $('.ag-tip');
  const panel = $('.ag-panel');
  const panelBody = $('.ag-panel-body');
  const searchInput = $('.ag-search input');
  const results = $('#ag-results');
  const popTypes = $('[data-pop="types"]');
  const popRegion = $('[data-pop="region"]');
  const toast = $('.ag-toast');
  const legend = $('.ag-legend');
  const zoomEl = $('.ag-zoom');
  const replayEl = $('.ag-replay');
  const loading = $('.ag-loading');
  const regLayer = $('.ag-regs');
  const backBtn = $('.ag-back');
  root.dataset.sea = '1';
  // 法域名字胶囊（「中国 · 38 部」，点击飞过去）：和普通名字同一层级，位置每帧在 updateLabels() 里摆
  for (const r of REGS) if (regHub[r] >= 0) regLayer.appendChild(h('button', { class: 'ag-reg', 'data-act': 'reg', 'data-r': r, style: `--c:${PAL.region[r]}` }, ''));
  const regEl = Object.fromEntries([...regLayer.children].map((el) => [el.dataset.r, el]));
  $('[data-r="desc"]').textContent = `${trimmed ? '安全洞察图谱（只收有真实关联的内容）' : '安全洞察图谱'}，共 ${fmtN(contentTotal)} 条内容、${fmtN(data.edges.length)} 条站内关联。法规是核心，${GROUPS.filter((g) => g.key !== 'law').map((g) => g.name).join('、')}围绕法规分布。可用上方搜索框查找任何内容；文字版的法规关系见「关系对照表」${opt.analysisUrl}。`;

  /* ---------------- 4.4 WebGL ---------------- */
  let renderer, lost = false;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('tabindex', '0');
  canvas.setAttribute('aria-label', '安全洞察图谱三维视图：拖动旋转，按住 Ctrl 滚轮或双指缩放，点击查看详情');
  stage.insertBefore(canvas, stage.firstChild);
  /* 显卡上下文丢了（驱动重置、浏览器的显卡进程崩溃）：不让浏览器马上还回来。原来 three 会立刻重建并重新编译全部着色器，
     接着又崩，几分钟里连崩几次，Edge / Chrome 就把所有网站的 3D 都关掉，直到整个浏览器重启。
     要赶在 three 自己的监听前面，所以写在建渲染器之前 */
  canvas.addEventListener('webglcontextlost', (e) => {
    if (!opt.onLost || destroyed) return;
    e.stopImmediatePropagation(); cancelAnimationFrame(raf); raf = 0; lost = true; opt.onLost();
  });
  try {
    if (opt.forceFallback) throw new Error('fallback');
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  } catch (err) {
    canvas.remove();
    return mountFallback();
  }
  renderer.setClearColor(0x000000, 0);
  const gl = renderer.getContext();
  const maxPoint = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) || [1, 64])[1];

  const scene = new Scene();
  const camera = new PerspectiveCamera(38, 1, 2, 6000);
  const FOV_T = Math.tan((38 * Math.PI / 180) / 2);

  // 背景（画在 WebGL 里，叠加混合才不会在透明画布上出黑边）
  // 噪声纹理（星云雾、星海光带、数据星云用）：启动时算一次 256×128，r/g/b 三组不同尺度的 fbm，可平铺
  const noiseTex = (() => {
    const W = 256, H = 128, d = new Uint8Array(W * H * 4);
    const lat = (x, y, s, px, py) => h01('n' + s + ':' + (((x % px) + px) % px) + ',' + (((y % py) + py) % py));
    const vn = (x, y, s, px, py) => { const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
      return lerp(lerp(lat(xi, yi, s, px, py), lat(xi + 1, yi, s, px, py), u), lerp(lat(xi, yi + 1, s, px, py), lat(xi + 1, yi + 1, s, px, py), u), v); };
    const fbm = (u, v, cx, cy, s) => { let a = 0, w = 0.5, f = 1; for (let o = 0; o < 4; o++) { a += w * vn(u * cx * f, v * cy * f, s + o, cx * f, cy * f); w *= 0.5; f *= 2; } return a / 0.9375; };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4, u = x / W, v = y / H;
      d[k] = fbm(u, v, 8, 4, 1) * 255; d[k + 1] = fbm(u, v, 6, 4, 7) * 255; d[k + 2] = fbm(u, v, 4, 2, 13) * 255; d[k + 3] = 255;
    }
    const t = new DataTexture(d, W, H, RGBAFormat, UnsignedByteType);
    t.wrapS = t.wrapT = RepeatWrapping; t.magFilter = t.minFilter = LinearFilter; t.needsUpdate = true;
    return t;
  })();
  const bgUni = { uRes: { value: [1, 1] }, uDpr: { value: 1 }, uTime: { value: 0 }, uDeco: { value: 0 },
    uArc: { value: new Float32Array(12) }, uArcB: { value: new Float32Array(9) }, uArcC: { value: SEA.arc },
    uPole: { value: [0, 0, 0] }, uGal: { value: [0, 0, 1, 1] }, uTrail: { value: 0 }, uTrailRot: { value: 0 },
    uSea: { value: 0 }, uShimmer: { value: 0 }, uHorizon: { value: 0 }, uWarp: { value: 0 }, uWarpPh: { value: 0 }, uGate: { value: [0, 0, 0, 0] },
    uFogA: { value: [0, 0, 1, 0] }, uFogB: { value: [0, 0, 1, 0] }, uFogColA: { value: new Color(SEA.fogA[4]) }, uFogColB: { value: new Color(SEA.fogB[4]) },
    uMilky: { value: 0 }, uStars: { value: 0 }, uTwk: { value: 0 }, uMet: { value: new Float32Array(20) }, uMetD: { value: [1, 0] }, uMetN: { value: 0 },
    tNoise: { value: noiseTex } };
  const bgMat = new ShaderMaterial({
    uniforms: bgUni, depthTest: false, depthWrite: false,
    vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: BG_FS,
  });
  const bgGeo = new BufferGeometry();
  bgGeo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const bg = new Mesh(bgGeo, bgMat); bg.frustumCulled = false; bg.renderOrder = -10;
  scene.add(bg);

  // 装饰行星（屏幕固定位置，一次绘制）；和话题小星球挤到一起时临时让位（nudgeDeco）
  const planetAt = SEA.planetAt.map((q) => q.slice());
  const ND = planetAt.length;
  // 点缀的可见半宽、半高（CSS px）：名字避让、和小星球让位都按它算
  const decoHalf = (d, k) => (k > 2.5 ? [d * 0.36, d * 0.36] : k > 1.5 ? [d * 1.75, d * 0.95] : k > 0.5 ? [d * 1.05, d * 0.62] : [d * 0.5 + 2, d * 0.5 + 2]);
  const decoOff = new Float32Array(ND * 2); let decoT = 0;
  const topicFade = new Float32Array(NC).fill(1); let tfT = 0, plD = 1;   // 话题小星球碰到北极星时的淡出系数；屏幕大小按不近于 plD 的距离算（GR1220b）
  const plGeo = new BufferGeometry();
  plGeo.setAttribute('position', new BufferAttribute(new Float32Array(ND * 3), 3));
  plGeo.setAttribute('aP', new BufferAttribute(new Float32Array(planetAt.flat()), 4));
  const plCol = new BufferAttribute(new Float32Array(ND * 3), 3); plGeo.setAttribute('aC', plCol);
  SEA.planets.forEach((c, i) => { const q = new Color(c); plCol.array.set([q.r, q.g, q.b], i * 3); });
  const plA = new BufferAttribute(new Float32Array(ND).fill(1), 1); plGeo.setAttribute('aA', plA);
  const plUni = { uDpr: { value: 1 }, uAlpha: { value: 1 }, uTime: { value: 0 } };
  const plMat = new ShaderMaterial({ vertexShader: PLANET_VS, fragmentShader: PLANET_FS, uniforms: plUni, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true, blending: NormalBlending });
  const planets = new Points(plGeo, plMat); planets.frustumCulled = false; planets.renderOrder = -9;
  scene.add(planets);

  // 北极星（画布右上角，屏幕固定）
  const poGeo = new BufferGeometry(); poGeo.setAttribute('position', new BufferAttribute(new Float32Array(3), 3));
  const poUni = { uNdc: { value: [0.8, 0.8] }, uDpr: { value: 1 }, uPx: { value: SEA.polarisPx }, uTime: { value: 0 }, uBreath: { value: SEA.breathSec }, uAlpha: { value: 1 },
    uCore: { value: new Color(SEA.polarisCore) }, uHalo: { value: new Color(SEA.polarisHalo) } };
  const poMat = new ShaderMaterial({ vertexShader: POLARIS_VS, fragmentShader: POLARIS_FS, uniforms: poUni, transparent: true, depthTest: false, depthWrite: false, blending: AdditiveBlending });
  const polaris = new Points(poGeo, poMat); polaris.frustumCulled = false; polaris.renderOrder = 3;
  scene.add(polaris);
  const polScr = { x: -1e4, y: -1e4, on: false };
  let polHover = false;
  const polLabel = h('div', { class: 'ag-label polaris' }, 'AISecSight');
  labelLayer.appendChild(polLabel);

  // 数据星云（一次绘制，最多 4 团）
  const nbGeo = new InstancedBufferGeometry();
  nbGeo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  nbGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const nbA = new InstancedBufferAttribute(new Float32Array(4 * 4), 4).setUsage(DynamicDrawUsage), nbS = new InstancedBufferAttribute(new Float32Array(4 * 2), 2).setUsage(DynamicDrawUsage);
  const nebMax = Math.max(1, ...nebs.map((nb) => nb.m));
  const nebBase = nebs.map((nb) => 0.6 + 0.4 * Math.sqrt(nb.m / nebMax));
  const nebR = nebs.map((nb) => 18 + 6 * Math.sqrt(nb.m));
  nebs.forEach((nb, k) => nbS.array.set([h01(nb.key), 0], k * 2));
  // ST1228：每团星云自己的颜色 + 形状（1 治理 / 2 智能体 / 3 漏洞 / 4 模型），和星系里的星体同一个比喻
  const nbK = new InstancedBufferAttribute(new Float32Array(4 * 4), 4);
  nebs.forEach((nb, k) => { const c = hexRgb(STAR.news[nb.key] || PAL.news); nbK.array.set([c[0], c[1], c[2], 1 + Math.max(0, STAR.newsKeys.indexOf(nb.key))], k * 4); });
  nbGeo.setAttribute('aN', nbA); nbGeo.setAttribute('aNS', nbS); nbGeo.setAttribute('aNK', nbK); nbGeo.instanceCount = nebs.length;
  const nbUni = { tNoise: { value: noiseTex }, uTime: { value: 0 }, uDrift: { value: 1 }, uCol: { value: new Color(PAL.news) } };
  const nbMat = new ShaderMaterial({ vertexShader: NEB_VS, fragmentShader: NEB_FS, uniforms: nbUni, transparent: true, depthTest: false, depthWrite: false, blending: AdditiveBlending, side: 2 });
  const nbMesh = new Mesh(nbGeo, nbMat); nbMesh.frustumCulled = false; nbMesh.renderOrder = -1; nbMesh.visible = nebs.length > 0;
  scene.add(nbMesh);

  // 节点
  const nGeo = new BufferGeometry();
  const aPos = new BufferAttribute(renderPos, 3).setUsage(DynamicDrawUsage);
  const colArr = new Float32Array(NC * 4);
  const aCol = new BufferAttribute(colArr, 4).setUsage(DynamicDrawUsage);
  const sizeArr = new Float32Array(NC);
  const aSize = new BufferAttribute(sizeArr, 1).setUsage(DynamicDrawUsage);
  const kindArr = new Float32Array(NC * 4);
  const aKind = new BufferAttribute(kindArr, 4).setUsage(DynamicDrawUsage);
  const order = new Uint32Array(NC);
  for (let i = 0; i < NC; i++) order[i] = i;
  const aIndex = new BufferAttribute(order, 1).setUsage(DynamicDrawUsage);
  nGeo.setAttribute('position', aPos); nGeo.setAttribute('aCol', aCol); nGeo.setAttribute('aSize', aSize); nGeo.setAttribute('aKind', aKind);
  const animArr = new Float32Array(NC * 2);
  for (const n of N) { animArr[n.i * 2] = n.glow && GLOW[n.glow] ? GLOW[n.glow].code : 0; animArr[n.i * 2 + 1] = h01(n.id + 'g'); }
  nGeo.setAttribute('aAnim', new BufferAttribute(animArr, 2));
  const denArr = new Float32Array(NC).fill(1);   // 拥挤系数，每帧按画面位置算（density()）
  const aDen = new BufferAttribute(denArr, 1).setUsage(DynamicDrawUsage);
  nGeo.setAttribute('aDen', aDen);
  // ST1228：每个点的星体种类码（见 NODE_VS 的 aGlyph），只看类型，加载时定一次
  const glyphArr = new Float32Array(NC);
  for (const n of N) glyphArr[n.i] = glyphCode(n);
  nGeo.setAttribute('aGlyph', new BufferAttribute(glyphArr, 1));
  let glyphT = 0, nodeT = 0;   // 星体自己的时钟（卫星、光束、星团闪烁）和点的动画时钟：减少动态时都不走
  nGeo.setIndex(aIndex);
  const nUni = {
    uProj: { value: 1 }, uHalo: { value: 2 }, uFogNear: { value: 400 }, uFogFar: { value: 1600 }, uMinPx: { value: 2.2 }, uMaxPx: { value: Math.min(maxPoint, 256) }, uPlD: { value: 1 },
    uDpr: { value: 1 }, uTex: { value: 1 }, uGlow: { value: 0.2 }, uPenalty: { value: new Color() }, uCore: { value: new Color() },
    uTime: { value: 0 }, uAnimOn: { value: 0 }, uScan: { value: [1, 0, 0, 0] }, uScanW: { value: 26 }, uScanA: { value: 0 },
    uGT: { value: 0 },
  };
  const nMat = new ShaderMaterial({ vertexShader: NODE_VS, fragmentShader: NODE_FS, uniforms: nUni, transparent: true, depthTest: false, depthWrite: false });
  const points = new Points(nGeo, nMat);
  points.frustumCulled = false; points.renderOrder = 2;
  scene.add(points);
  for (const n of N) {
    const k = n.i * 4;
    kindArr[k] = n.type === 'hub' ? 1 : n.type === 'expert' ? 2 : 0;
    kindArr[k + 1] = n.type === 'law' && n.penalty ? 1 : 0;
    kindArr[k + 2] = n.type === 'law' && n.top10 ? 1 : 0;
  }

  // 连线（实例化四边形：可控线宽、虚线、流动光点、生长）
  const eGeo = new InstancedBufferGeometry();
  eGeo.setAttribute('quad', new BufferAttribute(new Float32Array([0, -1, 1, -1, 1, 1, 0, 1]), 2));
  eGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const iA = new InstancedBufferAttribute(new Float32Array(EC * 3), 3).setUsage(DynamicDrawUsage);
  const iB = new InstancedBufferAttribute(new Float32Array(EC * 3), 3).setUsage(DynamicDrawUsage);
  const iCol = new InstancedBufferAttribute(new Float32Array(EC * 4), 4).setUsage(DynamicDrawUsage);
  const iP = new InstancedBufferAttribute(new Float32Array(EC * 4), 4).setUsage(DynamicDrawUsage);
  const iQ = new InstancedBufferAttribute(new Float32Array(EC * 2), 2);
  eGeo.setAttribute('iA', iA); eGeo.setAttribute('iB', iB); eGeo.setAttribute('iCol', iCol); eGeo.setAttribute('iP', iP); eGeo.setAttribute('iQ', iQ);
  eGeo.instanceCount = EC;
  for (const e of E) { iQ.array[e.j * 2] = h01(e.s + e.t); iQ.array[e.j * 2 + 1] = 0.6 + h01(e.t) * 0.7; }
  const eUni = { uRes: { value: [1, 1] }, uDpr: { value: 1 }, uNear: { value: 2 }, uFogNear: { value: 400 }, uFogFar: { value: 1600 }, uTime: nUni.uTime, uFlow: { value: new Color() }, uScan: nUni.uScan, uScanW: nUni.uScanW, uScanA: nUni.uScanA };
  const eMat = new ShaderMaterial({ vertexShader: EDGE_VS, fragmentShader: EDGE_FS, uniforms: eUni, transparent: true, depthTest: false, depthWrite: false });
  const lines = new Mesh(eGeo, eMat);
  lines.frustumCulled = false; lines.renderOrder = 1;
  scene.add(lines);

  // 轨道参考环 + 星尘（只是氛围，不承载信息）
  const deco = [];
  const RM = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;   // 系统「减少动画」：点缀都不动（2026-12-13）
  const still = () => !!(RM && RM.matches);
  const dustTw = { value: 0.45 };
  let gateR = 212;
  function buildDeco() {
    for (const o of deco) { scene.remove(o); o.traverse((x) => { if (x.geometry) x.geometry.dispose(); if (x.material) x.material.dispose(); }); }
    deco.length = 0;
    const ringCol = new Color(PAL.ring);
    {
      // 三道轨道环 + 细刻度（每 3° 一小格、每 15° 一大格），各自缓慢转动。
      // 半径跟着布局的层次（2026-12-13 布局 v2 收紧后）：内环在主题层、中环在大事记 / 白皮书层、外环在动态星云那一层；原来写死 158 / 262 / 384。亮度约翻倍
      const medR = (f, def) => { const a = []; for (const n of N) if (f(n)) a.push(Math.hypot(base[n.i * 3], base[n.i * 3 + 1], base[n.i * 3 + 2])); a.sort((x, y) => x - y); return a.length ? a[a.length >> 1] : def; };
      const rIn = medR((n) => n.type === 'hub' && n.hub === 'topic', 150), rMid = Math.max(rIn + 16, medR((n) => n.type === 'incident' || n.type === 'wp', 172));
      const rOut = Math.max(rMid + 16, medR((n) => n.type === 'hub' && n.hub === 'newsgroup', 212));
      gateR = rOut;   // 星门进场时，最外圈轨道环先缩成画面中央的环门（交付包原型里写死 384，这里用线上外环的实际半径）
      [[rIn, 0.10, 0.30], [rMid, -0.07, 0.22], [rOut, 0.05, 0.17]].forEach(([r, tilt, a], k) => {
        const pts = [], tk = [];
        for (let i = 0; i < 240; i++) { const t = i / 240 * Math.PI * 2; pts.push(Math.cos(t) * r, 0, Math.sin(t) * r); }
        for (let d = 0; d < 360; d += 3) {
          const t = d * Math.PI / 180, L = d % 15 === 0 ? 9 : 3.5;
          tk.push(Math.cos(t) * r, 0, Math.sin(t) * r, Math.cos(t) * (r + L), 0, Math.sin(t) * (r + L));
        }
        const grp = new Group(); grp.rotation.x = tilt * 1.9; grp.rotation.z = tilt * 0.6;
        const g1 = new BufferGeometry(); g1.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
        const g2 = new BufferGeometry(); g2.setAttribute('position', new BufferAttribute(new Float32Array(tk), 3));
        const m1 = new LineBasicMaterial({ color: ringCol, transparent: true, opacity: a, depthTest: false, depthWrite: false, blending: AdditiveBlending });
        const m2 = new LineBasicMaterial({ color: ringCol, transparent: true, opacity: a * 0.85, depthTest: false, depthWrite: false, blending: AdditiveBlending });
        const l1 = new LineLoop(g1, m1), l2 = new LineSegments(g2, m2);
        for (const l of [l1, l2]) { l.renderOrder = 0; l.frustumCulled = false; grp.add(l); }
        grp.userData.ring = k; grp.userData.mats = [m1, m2]; grp.userData.restQ = grp.quaternion.clone();
        scene.add(grp); deco.push(grp);
      });
    }
    {
      // 纯装饰星尘：不是数据点——更小、无色偏的冷白、无辉光、没有十字光芒、会闪烁；不参与悬停 / 点击 / 计数。
      // 2026-12-13：亮一些、大一些（黑区有星空感）；半径随布局收紧（远层 700–2200 → 420–1320，近层 150–640 → 100–390）
      const layers = [[900, 420, 1320, 0.8, 2.0, 0.28, 0.62, 'f'], [opt.dustNear ?? 1400, 100, 390, 0.6, 1.5, 0.15, 0.42, 'n']];
      for (const [cnt, r0, r1, s0, s1, a0, a1, tag] of layers) {
        if (!cnt) continue;
        const arr = new Float32Array(cnt * 3), ph = new Float32Array(cnt * 3);
        for (let i = 0; i < cnt; i++) {
          const u = h01(tag + 'd' + i), v = h01(tag + 'e' + i), w = h01(tag + 'f' + i);
          const th = u * Math.PI * 2, pp = Math.acos(2 * v - 1), r = r0 + Math.pow(w, tag === 'n' ? 0.7 : 1) * (r1 - r0);
          arr[i * 3] = Math.sin(pp) * Math.cos(th) * r; arr[i * 3 + 1] = Math.cos(pp) * r * (tag === 'n' ? 0.42 : 0.6); arr[i * 3 + 2] = Math.sin(pp) * Math.sin(th) * r;
          ph[i * 3] = s0 + h01(tag + 'k' + i) * (s1 - s0); ph[i * 3 + 1] = a0 + h01(tag + 'h' + i) * (a1 - a0); ph[i * 3 + 2] = h01(tag + 'p' + i) * 6.283;
        }
        const g = new BufferGeometry();
        g.setAttribute('position', new BufferAttribute(arr, 3)); g.setAttribute('aDust', new BufferAttribute(ph, 3));
        const m = new ShaderMaterial({ vertexShader: DUST_VS, fragmentShader: DUST_FS, uniforms: { uProj: nUni.uProj, uTime: eUni.uTime, uFade: { value: 1 }, uTw: dustTw }, transparent: true, depthTest: false, depthWrite: false, blending: AdditiveBlending });
        const p = new Points(g, m); p.renderOrder = 0; p.frustumCulled = false; p.userData.dust = tag;
        scene.add(p); deco.push(p);
      }
    }
  }

  /* ---------------- 4.5 主题 ---------------- */
  const nodeRgb = new Float32Array(NC * 3);
  let edgeBase = []; // 每条线的基础 rgb/alpha/width/flow
  let rgbCache = null;
  const starK = new Float32Array(NC).fill(1);   // 内容点是小星，法规是大星
  function applyTheme() {
    const P = PAL;
    root.dataset.theme = S.theme;
    // 点：星体按 alpha 挡住后面、光晕仍相加（见 NODE_FS 末尾）；线仍是加法
    Object.assign(nMat, { blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor }); nMat.needsUpdate = true;
    eMat.blending = AdditiveBlending; eMat.needsUpdate = true;
    nUni.uHalo.value = 2.6;
    nUni.uGlow.value = P.halo * QUALITY[S.quality].glow; nUni.uTex.value = QUALITY[S.quality].tex;
    nUni.uPenalty.value.set(P.penalty);
    nUni.uCore.value.set('#ffffff');
    eUni.uFlow.value.set(P.flow);
    const groupRgb = {}; for (const g of TYPE_GROUPS) groupRgb[g.key] = hexRgb(P[g.key]);
    const relRgb = hexRgb(P.relLine);
    rgbCache = { group: groupRgb, rel: Object.fromEntries(REL.map((r) => [r, relRgb])) };
    nUni.uAnimOn.value = 1;
    const planetOf = new Map(topicPl.map((pl, k) => [pl.i, { pl, k }]));
    for (const n of N) {
      let c = groupRgb[n.group];
      const rc = n.type === 'law' ? P.region[n.region] : n.type === 'hub' && n.hub === 'region' ? P.region[n.id.split(':')[1]] : n.type === 'hub' && n.hub === 'topic' ? P.topic : null;
      if (rc) c = hexRgb(rc);
      const k4 = n.i * 4;
      kindArr[k4] = n.type === 'hub' ? 1 : n.type === 'expert' ? 2 : n.type === 'law' ? 3 + (n.level ?? 1) * 0.1 : 0;   // 3.0 国际文件 / 3.1 法律 / 3.2 法规与政策 / 3.3 标准与指南
      starK[n.i] = n.type === 'law' ? 1.12 : n.type === 'hub' ? 1 : 0.8;
      // ST1228：动态四星系各有自己的颜色；已失效的法规不再变灰，保留法域色相，降饱和、压暗
      if (n.type === 'news') c = hexRgb(STAR.news[n.ng] || PAL.news);
      if (n.type === 'hub' && n.hub === 'newsgroup') c = hexRgb(STAR.news[n.id.split(':')[1]] || PAL.news);
      if (n.type === 'law' && n.lapsed) { const y = c[0] * 0.3 + c[1] * 0.55 + c[2] * 0.15; c = mixRgb(c, [y, y, y], 0.45).map((v) => v * 0.62); }
      if (n.type === 'hub') c = mixRgb(c, [1, 1, 1], n.hub === 'newsgroup' ? 0.08 : 0.15);
      // 话题小星球：≥ 9 部法规的带环；颜色以各自的色调为主（GR1220 只加 0.45，看着灰白；PL1228 改 0.82）
      if (planetOf.has(n.i)) { const { pl, k } = planetOf.get(n.i); kindArr[k4] = pl.laws >= 9 ? 5 : 4; c = mixRgb(c, hexRgb(SEA.planetTint[k % SEA.planetTint.length]), 0.82); }
      nodeRgb.set(c, n.i * 3);
    }
    const lawE = hexRgb(P.lawEdge), bel = hexRgb(P.belong), neu = hexRgb(P.neutral);
    // 平时的线更淡（2026-12-14 GC1214：不透明度约减半，原 belong 0.05 / 0.07、关系 0.30、其他 0.20；流光 0.22 / 0.16 → 0.18 / 0.13，
    // 着色器里流光还乘 min(1, 线 alpha×3+0.15)，所以流光峰值仍比线暗）。悬停 / 选中时聚焦线的亮度在 writeEdges 里，不变
    edgeBase = E.map((e) => {
      if (e.type === 'belong') {
        const toNebula = N[e.ti].shell === 2;
        return { rgb: bel, a: toNebula ? 0.025 : 0.035, w: 0.8, flow: 0 };
      }
      if (e.rel) return { rgb: lawE, a: 0.15, w: 1.0, flow: 0.18 };
      const other = N[e.si].type === 'law' ? N[e.ti] : N[e.si];
      return { rgb: mixRgb(groupRgb[other.group], neu, 0.45), a: 0.10, w: 0.9, flow: 0.13 };
    });
    buildDeco();
    markDirty(true);
  }

  /* ---------------- 4.6 可见性与重排 ---------------- */
  function newsIn(n) { return S.newsDays >= 30 ? true : (n.age ?? 99) < S.newsDays; }
  function computeVisibility() {
    const on = new Uint8Array(NC);
    // 内容点（2026-12-20 GR1220：法域筛选不再隐藏，只把其他法域调暗到 12%，见 updateEmphTargets）
    for (const n of N) {
      if (n.type === 'hub') continue;
      if (!S.types[n.group]) continue;
      if (n.type === 'news' && !newsIn(n)) continue;
      on[n.i] = 1;
    }
    // 专家：有可见观点才显示
    for (const n of N) if (n.type === 'expert' && on[n.i]) {
      let ok = false;
      for (const j of adj[n.i]) { const o = E[j].si === n.i ? E[j].ti : E[j].si; if (N[o].type === 'post' && on[o]) { ok = true; break; } }
      on[n.i] = ok ? 1 : 0;
    }
    // 归属点：有可见成员才显示
    for (const n of N) {
      if (n.type !== 'hub') continue;
      let ok = false;
      for (const j of adj[n.i]) { const e = E[j]; if (e.type !== 'belong') continue; const o = e.si === n.i ? e.ti : e.si; if (on[o]) { ok = true; break; } }
      on[n.i] = ok ? 1 : 0;
    }
    // 回放：按时间
    if (S.replay.active) for (let i = 0; i < NC; i++) if (on[i] && tNode[i] > S.replay.y) on[i] = 0;
    for (let i = 0; i < NC; i++) visT[i] = on[i];
    return on;
  }

  // 壳层收拢：中层没有可见内容时，外层星云整体向内移（保持星云形状）
  function computeTargets(on) {
    const shellHas = [0, 0, 0];
    for (let i = 0; i < NC; i++) if (on[i] && N[i].type !== 'hub') shellHas[N[i].shell] = 1;
    const k2 = shellHas[1] ? 1 : (shellHas[0] ? 0.66 : 0.6);
    const k1 = shellHas[0] ? 1 : 0.8;
    // 星云中心：每个外层点跟随它的 hub / 专家整体平移
    const anchorOf = new Int32Array(NC).fill(-1);
    for (const e of E) if (e.type === 'belong') { const t = N[e.ti]; if (t.type === 'hub' || t.type === 'expert') anchorOf[e.si] = e.ti; }
    for (let i = 0; i < NC; i++) {
      const n = N[i];
      const k = n.shell === 2 ? k2 : n.shell === 1 ? k1 : 1;
      let a = i;
      if (n.shell === 2 && anchorOf[i] >= 0) a = anchorOf[i];
      const ax = base[a * 3], ay = base[a * 3 + 1], az = base[a * 3 + 2];
      posTo[i * 3] = base[i * 3] + ax * (k - 1);
      posTo[i * 3 + 1] = base[i * 3 + 1] + ay * (k - 1);
      posTo[i * 3 + 2] = base[i * 3 + 2] + az * (k - 1);
    }
    // 可见范围半径（用于镜头全景距离）
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < NC; i++) if (on[i]) for (let a = 0; a < 3; a++) { const v = posTo[i * 3 + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    if (lo[0] > hi[0]) { homeT = [0, 0, 0]; return 60; }
    homeT = [(lo[0] + hi[0]) / 2 * 0.6, (lo[1] + hi[1]) / 2 * 0.6, (lo[2] + hi[2]) / 2 * 0.6];
    let R = 60; extV = 60; extH = 60;
    for (let i = 0; i < NC; i++) if (on[i]) {
      const dx = posTo[i * 3] - homeT[0], dy = posTo[i * 3 + 1] - homeT[1], dz = posTo[i * 3 + 2] - homeT[2];
      const rh = Math.hypot(dx, dz), r = Math.hypot(rh, dy);
      if (r > R) R = r; if (rh > extH) extH = rh; if (Math.abs(dy) * 0.94 + rh * 0.2 > extV) extV = Math.abs(dy) * 0.94 + rh * 0.2;
    }
    return R;
  }
  function refresh(animate = true) {
    const on = computeVisibility();
    const R = computeTargets(on);
    sceneR = R;
    if (animate && started) {
      posFrom.set(pos); relayout.t0 = now();
    } else { pos.set(posTo); relayout.t0 = -1; }
    homeDist = fitDist();
    if (S.selected < 0 && !flight && cam.dist > 0 && animate) { if (S.regFly || S.region) flyRegion(S.regFly || S.region, true); else flyTo(homeT, homeDist, 700); }
    // 选中点被隐藏 → 取消选中
    if (S.selected >= 0 && !visT[S.selected]) deselect(false);
    updateEmphTargets();
    updateLegend(); updateTypeButton(); markDirty(true);
  }

  /* ---------------- 4.7 镜头 ---------------- */
  const cam = { yaw: -0.62, pitch: 0.36, dist: 0, tx: 0, ty: 0, tz: 0, vyaw: 0, vpitch: 0, distGoal: 0, auto: 0, shift: 0, shiftGoal: 0 };
  let homeDist = 900;
  let flight = null;
  let spinRate = 0, deselectAt = -1e9;
  let gateDist = 1;   // 星门进场时镜头距离的倍数（1.28 → 1）
  // 全景距离（2026-12-13 用户验收「中间大一些、黑色区域太大」改）：整团星云一直绕竖轴转，所以按转一整圈算——
  // 目标点放在可见点的水平中心（转起来整团不偏），竖直方向让各角度下有名字的点上下居中；
  // 有名字的点（归属点、法规、闪烁的头条 / 热点等）任何角度都在画面里、给名字留边；其余卫星点按 97% 分位装下（最外圈个别点可以贴边）。
  // 原来按当前角度装下全部点、四周再各留约 8–16%，法规核心只占画面高约 1/4
  const FIT = { yaws: 16, named: [0.95, 0.9], rest: [0.99, 0.98], restQ: 0.97 };
  const named = (n) => n.type === 'hub' || n.type === 'law' || !!n.glow;
  const fitRest = new Float64Array(NC), fitEx = new Float64Array(NC), fitEy = new Float64Array(NC);
  let fitExt = [0.6, 0.8];   // 转一圈中可见点在画面上占的最大半宽、半高（0–1），轨道弧放在这之外
  // 全景取景（2026-12-20 GR1220，交付包 §17 fitSafe）：先按下面 fitLayout() 定中心和距离，再拉远到转一整圈（12 个转角）时
  // 所有可见点、数据星云都在安全区里（四边 12px，不进放大缩小按钮和图例行，按钮按不开面板时的位置算，外扩 8px）
  function fitDist() {
    const d0 = fitLayout();
    const w = stage.clientWidth || 1000, hgt = stage.clientHeight || 520, sf = SEA.safe;
    const fy = FOV_T, fx = FOV_T * w / hgt, cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const pts = [];
    for (let i = 0; i < NC; i++) if (visT[i]) pts.push([posTo[i * 3], posTo[i * 3 + 1], posTo[i * 3 + 2], size[i] * 0.6]);
    nebs.forEach((nb, k) => { if (visT[nb.i]) { const c = nebCenter(nb, posTo); pts.push([c[0], c[1], c[2], nebR[k] * 0.75]); } });
    const keep = [];
    if (zoomEl.offsetWidth) { const zw = zoomEl.offsetWidth, zh = zoomEl.offsetHeight; keep.push([w - 14 - zw - 8, hgt - 14 - zh - 8, w - 14 + 8, hgt - 14 + 8]); }
    if (legend.offsetWidth) { const sr = stage.getBoundingClientRect(), b = legend.getBoundingClientRect(); keep.push([b.left - sr.left - 8, b.top - sr.top - 8, b.right - sr.left + 8, b.bottom - sr.top + 8]); }
    const ok = (d) => {
      for (let k = 0; k < 24; k++) {   // 固定 24 个转角（每 15°）：参考代码是从当前转角起 12 个，全景距离随算的时机差到 8%，返回全景时远近不一（GR1220）
        const yaw = k * Math.PI / 12, sy = Math.sin(yaw), cy = Math.cos(yaw);
        const f = [cp * sy, sp, cp * cy], r = [cy, 0, -sy], u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
        for (const p of pts) {
          const x = p[0] - homeT[0], y = p[1] - homeT[1], z = p[2] - homeT[2];
          const depth = d - (x * f[0] + y * f[1] + z * f[2]); if (depth < 10) return false;
          const a = (x * r[0] + z * r[2]) / (depth * fx), b = (x * u[0] + y * u[1] + z * u[2]) / (depth * fy);
          const pr = p[3] / (depth * fy) * hgt / 2;
          const sx = (a * 0.5 + 0.5) * w, syy = (0.5 - b * 0.5) * hgt;
          if (sx - pr < sf.l || sx + pr > w - sf.r || syy - pr < sf.t || syy + pr > hgt - sf.b) return false;
          for (const q of keep) if (sx + pr > q[0] && sx - pr < q[2] && syy + pr > q[1] && syy - pr < q[3]) return false;
        }
      }
      return true;
    };
    let lo = d0 * 0.8, hi = d0 * 2.2;
    if (ok(hi)) for (let it = 0; it < 22; it++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
    fitExt = [fitExt[0] * d0 / hi, fitExt[1] * d0 / hi];   // 拉远后点占的范围按距离缩小（近似）
    return hi;
  }
  function fitLayout() {
    const w = stage.clientWidth || 1000, hgt = stage.clientHeight || 700, asp = w / hgt;
    const sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch);
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, any = false, anyNamed = false;
    for (let i = 0; i < NC; i++) if (visT[i]) {
      const x = posTo[i * 3], z = posTo[i * 3 + 2]; any = true; if (named(N[i])) anyNamed = true;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    if (!any) { homeT = [0, 0, 0]; return 600; }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const isNamed = (i) => (anyNamed ? named(N[i]) : true);
    const K = FIT.yaws, cs = [], sn = [];
    for (let k = 0; k < K; k++) { const a = cam.yaw + k * Math.PI * 2 / K; cs.push(Math.cos(a)); sn.push(Math.sin(a)); }
    // 竖直中心的初值：画面竖直坐标 B = cp·(y − ty) − sp·H（H 是朝镜头的水平分量），各角度下有名字的点的 B 范围居中
    let b0 = 1e9, b1 = -1e9;
    for (let i = 0; i < NC; i++) if (visT[i] && isNamed(i)) {
      const dx = posTo[i * 3] - cx, y = posTo[i * 3 + 1], dz = posTo[i * 3 + 2] - cz;
      for (let k = 0; k < K; k++) { const H = dx * sn[k] + dz * cs[k], b = cp * y - sp * H; if (b < b0) b0 = b; if (b > b1) b1 = b; }
    }
    const need = (i, m, ty) => {   // 这个点转一圈中各角度要的最小距离
      const s = size[i] * 0.8, dx = posTo[i * 3] - cx, dy = posTo[i * 3 + 1] - ty, dz = posTo[i * 3 + 2] - cz;
      const fx = FOV_T * asp * m[0], fy = FOV_T * m[1];
      let d = 0;
      for (let k = 0; k < K; k++) {
        const A = dx * cs[k] - dz * sn[k], H = dx * sn[k] + dz * cs[k], B = cp * dy - sp * H, C = cp * H + sp * dy;
        d = Math.max(d, C + (Math.abs(A) + s) / fx, C + (Math.abs(B) + s) / fy);
      }
      return d;
    };
    const distAt = (ty) => {
      let d = 120, nr = 0;
      for (let i = 0; i < NC; i++) if (visT[i]) { if (isNamed(i)) d = Math.max(d, need(i, FIT.named, ty)); else fitRest[nr++] = need(i, FIT.rest, ty); }
      if (nr) { const r = fitRest.subarray(0, nr).sort(); d = Math.max(d, r[Math.min(nr - 1, Math.floor(nr * FIT.restQ))]); }
      return d;
    };
    // 透视下转到正面的点更占地方，上下按画面居中并不是最近：在居中的高度上下找装得下的最近距离（三分法，约 50 次）
    const t0 = (b0 + b1) / 2 / cp, span = Math.max(20, (b1 - b0) / cp * 0.35);
    let lo = t0 - span, hi = t0 + span;
    for (let it = 0; it < 24; it++) { const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3; if (distAt(m1) <= distAt(m2)) hi = m2; else lo = m1; }
    const ty = (lo + hi) / 2, d = distAt(ty);
    homeT = [cx, ty, cz];
    // 转一圈中可见点（去掉最外 3%）在这个距离上占画面的最大半宽、半高：装饰星球放在这之外的黑区
    {
      let n = 0;
      for (let i = 0; i < NC; i++) if (visT[i]) {
        const dx = posTo[i * 3] - cx, dy = posTo[i * 3 + 1] - ty, dz = posTo[i * 3 + 2] - cz; let ex = 0, ey = 0;
        for (let k = 0; k < K; k++) { const A = dx * cs[k] - dz * sn[k], H = dx * sn[k] + dz * cs[k], B = cp * dy - sp * H, C = cp * H + sp * dy, dep = Math.max(1, d - C); ex = Math.max(ex, Math.abs(A) / (dep * FOV_T * asp)); ey = Math.max(ey, Math.abs(B) / (dep * FOV_T)); }
        fitEx[n] = ex; fitEy[n] = ey; n++;
      }
      if (n) {
        const q = Math.min(n - 1, Math.floor(n * 0.97));
        const ex = fitEx.subarray(0, n).sort()[q], ey = fitEy.subarray(0, n).sort()[q];
        fitExt = [Math.min(1, ex), Math.min(1, ey)];
      }
    }
    return d;
  }
  // 背景轨道弧（画面空间）：放在转一圈中可见点占的范围（fitExt）之外的左右黑区；场景转动时跟着慢慢漂，减少动画时不动。
  // 2026-12-20 GR1220：原来背景里的 4 颗星球改成屏幕固定的装饰行星（planets，见 nudgeDeco），这里只剩轨道弧
  const ARCS = [   // pos：半长轴落在一侧黑区的哪里（0 = 可见点边上，1 = 画面边）；flat：短轴 / 长轴；tilt：倾斜；base / len：弧的起点与长度（弧度）；a：亮度
    { pos: 0.30, flat: 1.25, tilt: -0.22, base: -0.62, len: 1.15, a: 0.15, ph: 0.6 },
    { pos: 0.62, flat: 1.05, tilt: 0.18, base: 2.62, len: 1.0, a: 0.12, ph: 2.2 },
    { pos: 0.80, flat: 1.4, tilt: 0.1, base: 0.5, len: 0.7, a: 0.1, ph: 4.0 },
  ];
  const yawStart = cam.yaw;
  function bgDeco(k) {
    const W = bgUni.uRes.value[0], H = bgUni.uRes.value[1], dpr = bgUni.uDpr.value;
    bgUni.uDeco.value = k;
    const dl = still() ? 0 : cam.yaw - yawStart;
    const half = W / 2, m = Math.max(0, (1 - fitExt[0]) * half);   // 一侧黑区宽（设备像素）
    // 拉近（选中、滚轮、飞到法域）时点散开、会铺到黑区：圆弧按拉近的倍数淡出，不在点后面露出来
    const zk = homeDist / Math.max(1, cam.dist);
    const av = bgUni.uArc.value, ab = bgUni.uArcB.value, arcK = clamp((1.3 - zk) / 0.3, 0, 1);
    ARCS.forEach((a, j) => {
      av.set([half - m + m * a.pos, a.flat * H / Math.max(1, W), a.tilt + Math.sin(dl * 0.21 + a.ph) * 0.05, a.base + Math.sin(dl * 0.33 + a.ph) * 0.22], j * 4);
      ab.set([a.len, m > 12 * dpr ? a.a * arcK : 0, 0.8 * dpr], j * 3);
    });
  }
  const minDist = () => 60;
  const maxDist = () => homeDist * 2.2;
  function flyTo(target, dist, dur) {
    if (dur != null && dur <= 1) {   // 减少动态：直接切过去（GR1220；按 1ms 飞的话，帧时间戳可能早于 now()，会先在半路停一帧）
      flight = null; cam.tx = target[0]; cam.ty = target[1]; cam.tz = target[2]; cam.dist = cam.distGoal = dist;
      cam.vyaw *= 0.3; cam.vpitch *= 0.3; markDirty(); return;
    }
    const from = { tx: cam.tx, ty: cam.ty, tz: cam.tz, dist: cam.dist };
    const travel = Math.hypot(target[0] - from.tx, target[1] - from.ty, target[2] - from.tz);
    flight = { from, to: { tx: target[0], ty: target[1], tz: target[2], dist }, t0: now(), dur: dur || clamp(800 + travel * 0.75, 800, 1100), bump: Math.min(travel * 0.32, 180) };
    cam.vyaw *= 0.3; cam.vpitch *= 0.3;
    markDirty();
  }
  function stepCamera(dt, t) {
    // 飞行
    if (flight) {
      const p = clamp((t - flight.t0) / flight.dur, 0, 1), e = EASE_FLY(p);
      cam.tx = lerp(flight.from.tx, flight.to.tx, e); cam.ty = lerp(flight.from.ty, flight.to.ty, e); cam.tz = lerp(flight.from.tz, flight.to.tz, e);
      cam.dist = lerp(flight.from.dist, flight.to.dist, e) + flight.bump * Math.sin(Math.PI * e);
      cam.distGoal = cam.dist;
      if (p >= 1) flight = null;
    } else {
      // 缩放：有阻尼，越界轻微回弹
      const lo = minDist(), hi = maxDist();
      if (t - lastZoomInput > 140) {
        if (cam.distGoal < lo) cam.distGoal = approach(cam.distGoal, lo, dt, 0.09);
        if (cam.distGoal > hi) cam.distGoal = approach(cam.distGoal, hi, dt, 0.09);
      }
      cam.dist = approach(cam.dist, cam.distGoal, dt, 0.11);
    }
    // 旋转惯性（松手后约 1.2s 停下）
    if (!drag) {
      cam.yaw += cam.vyaw * dt; cam.pitch += cam.vpitch * dt;
      const k = Math.exp(-dt / 0.3); cam.vyaw *= k; cam.vpitch *= k;
      if (Math.abs(cam.vyaw) < 0.0004) cam.vyaw = 0; if (Math.abs(cam.vpitch) < 0.0004) cam.vpitch = 0;
    }
    // 俯仰越界回弹
    const PMAX = 1.25;
    if (cam.pitch > PMAX) { cam.pitch = approach(cam.pitch, PMAX, dt, 0.08); cam.vpitch = Math.min(cam.vpitch, 0); }
    if (cam.pitch < -PMAX) { cam.pitch = approach(cam.pitch, -PMAX, dt, 0.08); cam.vpitch = Math.max(cam.vpitch, 0); }
    // 整团星云持续绕竖轴转（40 秒一圈）；指针在图上只减速；选中才停，取消选中 3 秒后恢复
    {
      const MP = MOTION;
      let want = 1;
      if (!opt.autoRotate || !visible || !started || drag || S.selected >= 0 || S.regFly || S.region || t - deselectAt < MP.resumeAfterDeselect) want = 0;   // 飞到法域 / 法域筛选时也停转（GR1220）
      else if (pointerInside || S.hover >= 0 || polHover) want = MP.hoverSpin;
      cam.auto = approach(cam.auto, want, dt, want > cam.auto ? 0.6 : 0.18);
      spinRate = cam.auto * (Math.PI * 2 / MP.spinSec);
      cam.yaw += spinRate * dt;
    }
    // 详情面板打开时画面中心左移
    cam.shift = approach(cam.shift, cam.shiftGoal, dt, 0.1);

    const cp = Math.cos(cam.pitch), dd = cam.dist * gateDist;
    camera.position.set(cam.tx + dd * cp * Math.sin(cam.yaw), cam.ty + dd * Math.sin(cam.pitch), cam.tz + dd * cp * Math.cos(cam.yaw));
    camera.lookAt(cam.tx, cam.ty, cam.tz);
    const w = stage.clientWidth, hh = stage.clientHeight;
    if (Math.abs(cam.shift) > 0.5) camera.setViewOffset(w, hh, cam.shift, 0, w, hh); else camera.clearViewOffset();
    camera.near = Math.max(1, cam.dist * 0.02); camera.far = cam.dist + sceneR * 3 + 2000;
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    return !!flight || Math.abs(cam.vyaw) + Math.abs(cam.vpitch) > 0 || Math.abs(cam.dist - cam.distGoal) > 0.05 || cam.auto > 0.0005 || Math.abs(cam.shift - cam.shiftGoal) > 0.3;
  }

  /* ---------------- 4.8 交互 ---------------- */
  let drag = null, pointerInside = false, lastInteract = -1e9, lastZoomInput = -1e9;
  const pointers = new Map();
  const ptr = { x: -1, y: -1 };
  function interact() { lastInteract = now(); }
  canvas.addEventListener('pointerenter', () => { pointerInside = true; });
  canvas.addEventListener('pointerleave', () => { pointerInside = false; if (!drag) setHover(-1); setPolHover(false); tip.classList.remove('on'); });
  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    interact(); flight = null; closePops();
    if (introT0 >= 0) introT0 = now() - GATE_MS;   // 星门进场中一按就直接落到最终画面
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; drag = { pinch: Math.hypot(a.x - b.x, a.y - b.y), dist0: cam.distGoal || cam.dist }; return; }
    drag = { x: ev.clientX, y: ev.clientY, x0: ev.clientX, y0: ev.clientY, t0: now(), lt: now(), moved: 0 };
    cam.vyaw = 0; cam.vpitch = 0;
    stage.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (ev) => {
    const r = stage.getBoundingClientRect();
    ptr.x = ev.clientX - r.left; ptr.y = ev.clientY - r.top;
    interact();
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (drag && drag.pinch != null && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      cam.distGoal = drag.dist0 * drag.pinch / Math.max(20, d); lastZoomInput = now(); markDirty();
      return;
    }
    if (drag && drag.pinch == null) {
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y, t = now(), dt = Math.max(8, t - drag.lt) / 1000;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 4) {
        const k = 0.0055;
        cam.yaw -= dx * k; cam.pitch += dy * k;
        cam.vyaw = lerp(cam.vyaw, -dx * k / dt, 0.5); cam.vpitch = lerp(cam.vpitch, dy * k / dt, 0.5);
        setHover(-1);
      }
      drag.x = ev.clientX; drag.y = ev.clientY; drag.lt = t;
      markDirty();
      return;
    }
    pick();
  });
  function endDrag(ev) {
    pointers.delete(ev.pointerId);
    if (!drag) return;
    if (drag.pinch != null) { if (pointers.size === 0) drag = null; return; }
    const click = drag.moved <= 4 && now() - drag.t0 < 500;
    if (now() - drag.lt > 80) { cam.vyaw = 0; cam.vpitch = 0; } // 停住再松手：不甩
    drag = null; stage.classList.remove('dragging');
    if (click && ev.type === 'pointerup') {
      const r = stage.getBoundingClientRect();
      ptr.x = ev.clientX - r.left; ptr.y = ev.clientY - r.top;
      if (polarisHit(ptr.x, ptr.y)) { openAbout(); return; }
      const hit = hitTest(ptr.x, ptr.y);
      if (hit >= 0) select(hit, { noFly: calm() }); else if (S.selected >= 0) deselect(true);
    }
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  // 滚轮：嵌入时照常滚动页面；按住 Ctrl（含触控板双指捏合）才缩放；全屏时滚轮直接缩放
  canvas.addEventListener('wheel', (ev) => {
    if (!(ev.ctrlKey || ev.metaKey || S.full)) return;
    ev.preventDefault();
    interact(); flight = null;
    const dy = clamp(ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY, -60, 60);
    const goal = (cam.distGoal || cam.dist) * Math.exp(dy * (ev.ctrlKey ? 0.0045 : 0.0018));
    const lo = minDist(), hi = maxDist();
    cam.distGoal = goal < lo ? lo - (lo - goal) * 0.25 : goal > hi ? hi + (goal - hi) * 0.25 : goal; // 越界有阻力
    cam.distGoal = clamp(cam.distGoal, lo * 0.7, hi * 1.2);
    lastZoomInput = now(); markDirty();
  }, { passive: false });
  canvas.addEventListener('keydown', (ev) => {
    const k = ev.key; let used = true;
    if (k === 'ArrowLeft') cam.vyaw -= 1.2; else if (k === 'ArrowRight') cam.vyaw += 1.2;
    else if (k === 'ArrowUp') cam.vpitch -= 0.8; else if (k === 'ArrowDown') cam.vpitch += 0.8;
    else if (k === '+' || k === '=') zoomBy(0.75); else if (k === '-') zoomBy(1.33);
    else used = false;
    if (used) { ev.preventDefault(); interact(); markDirty(); }
  });
  function zoomBy(f) { interact(); flight = null; cam.distGoal = clamp((cam.distGoal || cam.dist) * f, minDist(), maxDist()); lastZoomInput = now(); markDirty(); }

  // 拾取：屏幕空间最近点（1,600 个点每次投影 < 0.2ms）
  const proj = new Float32Array(NC * 3); // x, y(CSS px), 深度
  const pm = new Matrix4();
  function project() {
    pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const m = pm.elements, w = stage.clientWidth, hh = stage.clientHeight;
    for (let i = 0; i < NC; i++) {
      const x = renderPos[i * 3], y = renderPos[i * 3 + 1], z = renderPos[i * 3 + 2];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0.01) { proj[i * 3 + 2] = -1; continue; }
      proj[i * 3] = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * w;
      proj[i * 3 + 1] = (1 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5 + 0.5)) * hh;
      proj[i * 3 + 2] = cw;
    }
  }
  const pxRadius = (i) => { const z = proj[i * 3 + 2]; return Math.max(nUni.uMinPx.value, size[i] * nUni.uProj.value / Math.max(1, kindArr[i * 4] > 3.5 ? Math.max(plD, z) : z)) / nUni.uDpr.value * 0.5; };
  // 话题小星球在画面上的范围（本体 + 环，CSS px；环的外缘约 1.85 倍半径、上下不超过本体），m 是外扩
  const topicBox = (i, m = 0) => { const r = pxRadius(i), hw = (kindArr[i * 4] > 4.5 ? r * 1.9 : r) + 1 + m, hv = r + 1 + m, x = proj[i * 3], y = proj[i * 3 + 1]; return [x - hw, y - hv, x + hw, y + hv]; };
  function hitTest(x, y) {
    let best = -1, bd = 1e9;
    for (let i = 0; i < NC; i++) {
      if (vis[i] < 0.5 || proj[i * 3 + 2] < 0 || topicFade[i] < 0.3) continue;
      const dx = proj[i * 3] - x, dy = proj[i * 3 + 1] - y, d = Math.hypot(dx, dy);
      const r = Math.max(7, pxRadius(i) + 4);
      if (d > r) continue;
      const score = d / r + proj[i * 3 + 2] / 20000 - (emph[i] > 0.5 ? 0.3 : 0);
      if (score < bd) { bd = score; best = i; }
    }
    return best;
  }
  // 北极星（GR1220）：悬停说明，点了去关于页
  function polarisHit(x, y) { return polScr.on && Math.hypot(x - polScr.x, y - polScr.y) < 16; }
  function setPolHover(on) {
    if (on === polHover) return;
    polHover = on; polLabel.classList.toggle('hot', on);
    tip.classList.toggle('pol', on);
    if (on) { tip.innerHTML = '<b>AISecSight · 北极星</b> —— 看清全球 AI 安全的方向'; tip.classList.add('on'); placeFloat(tip, polScr.x, polScr.y, 16); }
    else tip.classList.remove('on');
  }
  function openAbout() {
    const url = opt.linkBase + opt.aboutUrl;
    if (opt.linkTarget === '_self') location.href = url; else window.open(url, opt.linkTarget, 'noopener');
  }
  function pick() {
    if (drag || !visible) return;
    if (polarisHit(ptr.x, ptr.y)) { setHover(-1); setPolHover(true); stage.classList.add('pointing'); return; }
    setPolHover(false);
    const hit = hitTest(ptr.x, ptr.y);
    setHover(hit);
    stage.classList.toggle('pointing', hit >= 0);
    if (hit < 0) edgeTip(); else tip.classList.remove('on');
  }
  // 选中状态下，悬停到相连的线上：说明关系（AI 生成 / 关系名）
  function edgeTip() {
    const f = S.selected;
    if (f < 0) { tip.classList.remove('on'); return; }
    let best = null, bd = 6;
    for (const j of adj[f]) {
      const e = E[j];
      if (eVis[j] < 0.5 || e.type === 'belong') continue;
      const ax = proj[e.si * 3], ay = proj[e.si * 3 + 1], bx = proj[e.ti * 3], by = proj[e.ti * 3 + 1];
      const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy || 1;
      const t = clamp(((ptr.x - ax) * vx + (ptr.y - ay) * vy) / L2, 0, 1);
      const d = Math.hypot(ax + vx * t - ptr.x, ay + vy * t - ptr.y);
      if (d < bd) { bd = d; best = e; }
    }
    if (!best) { tip.classList.remove('on'); return; }
    const a = N[best.si], b = N[best.ti];
    let html;
    if (best.ai) html = `<span class="ag-chip ai">AI 生成</span> 由 DeepSeek 根据报道内容推断的「相关法规」，未经人工标注<br><span style="color:var(--ag-muted)">${esc(shortName(a, 16))} → ${esc(b.label)}</span>`;
    else if (best.rel) html = `<span class="ag-chip rel plain">${esc(best.label || REL_NAME[best.type])}</span><br><span style="color:var(--ag-muted)">${esc(a.label)} ${best.directed ? '→' : '—'} ${esc(b.label)}</span>`;
    else html = `${esc(edgeVerb(best))}<br><span style="color:var(--ag-muted)">${esc(shortName(a, 16))} → ${esc(shortName(b, 16))}</span>`;
    tip.innerHTML = html;
    placeFloat(tip, ptr.x, ptr.y, 14);
    tip.classList.add('on');
  }
  function placeFloat(el, x, y, off) {
    const w = stage.clientWidth, hh = stage.clientHeight, ew = el.offsetWidth || 260, eh = el.offsetHeight || 80;
    let px = x + off, py = y + off;
    const right = panelOpen() ? w - 364 : w;
    if (px + ew > right - 8) px = x - off - ew;
    if (py + eh > hh - 8) py = y - off - eh;
    el.style.transform = `translate(${Math.round(Math.max(8, px))}px, ${Math.round(Math.max(8, py))}px)`;
  }

  /* ---------------- 4.9 悬停 / 选中 ---------------- */
  function setHover(i) {
    if (i === S.hover) return;
    S.hover = i;
    updateEmphTargets();
    if (i >= 0) { fillCard(i); positionCard(); card.classList.add('on'); } else card.classList.remove('on');
    markDirty();
  }
  function positionCard() {
    const i = S.hover; if (i < 0) return;
    const x = proj[i * 3], y = proj[i * 3 + 1];
    placeFloat(card, x, y, Math.max(12, pxRadius(i) + 10));
  }
  function updateEmphTargets() {
    const f = S.hover >= 0 ? S.hover : S.selected;
    const dimN = 0.09;
    updateBack();
    if (f < 0 && (S.region || S.regFly)) {
      // 法域筛选 / 飞到法域：其他法域调暗（筛选 12%，飞入 40%），不隐藏（GR1220）
      const k = regKeep[S.region || S.regFly], dk = S.region ? 0.12 : 0.4;
      for (let i = 0; i < NC; i++) emphT[i] = k[i] ? 1 : dk;
      for (const e of E) eEmphT[e.j] = k[e.si] && k[e.ti] ? 1 : dk * 0.6;
      return;
    }
    if (f < 0) { emphT.fill(1); eEmphT.fill(1); return; }
    emphT.fill(dimN); eEmphT.fill(0.05);
    emphT[f] = 1;
    for (const j of adj[f]) {
      const e = E[j], o = e.si === f ? e.ti : e.si;
      emphT[o] = 1; eEmphT[j] = 1;
    }
    // NQ1229：首页画面不动，只连着自己星系的新闻几乎没有东西可亮——同一星系的新闻一起半亮，看得出它在哪
    if (calm() && N[f].type === 'news' && adj[f].every((j) => N[other(E[j], f)].type === 'hub')) for (const j of adj[f]) { const hub = other(E[j], f); for (const q of adj[hub]) { const o = other(E[q], hub); if (o !== f && N[o].type === 'news') emphT[o] = 0.55; } }
    // 悬停与选中同时存在时，选中点保持可见
    if (S.selected >= 0 && S.hover >= 0 && S.selected !== S.hover) emphT[S.selected] = Math.max(emphT[S.selected], 0.6);
  }
  const calm = () => opt.calmInline && !S.full;
  function select(i, opts = {}) {
    if (i < 0 || i >= NC) return;
    const n = N[i];
    // 被筛掉的点：先打开它的类型
    let changed = false;
    if (!S.types[n.group]) { S.types[n.group] = true; changed = true; }
    if (n.type === 'news' && !newsIn(n)) { S.newsDays = 30; changed = true; }
    if (S.region && n.type === 'law' && n.region !== S.region) { S.region = null; changed = true; updateRegionButton(); }
    if (S.replay.active) stopReplay(true);
    if (changed) { refresh(true); renderTypePop(); }
    if (!visT[i]) { S.region = null; updateRegionButton(); refresh(true); }
    S.selected = i;
    setHover(-1);
    updateEmphTargets();
    renderPanel(i);
    openPanel(true);
    if (!opts.noFly) flySelected();
    else if (calm()) { if (flight) away = true; flight = null; cam.distGoal = cam.dist; cam.vyaw = cam.vpitch = 0;   // 停在点击时的画面
      if (opts.show) project();
      if (opts.show && !(proj[i * 3 + 2] > 0 && proj[i * 3] > 0 && proj[i * 3] < stage.clientWidth && proj[i * 3 + 1] > 0 && proj[i * 3 + 1] < stage.clientHeight)) { away = false; flyTo(homeT, homeDist, 1100); } }   // NQ1229：放大、拖动后这个点不在画面里，才回到全景
    interact(); markDirty(true);
    if (opt.onSelect) opt.onSelect(n, !away);
  }
  function flySelected() {
    const i = S.selected;
    // 镜头距离：让它的大部分邻居也在画面里
    const ds = [];
    for (const j of adj[i]) { const o = other(E[j], i); if (!visT[o]) continue; ds.push(Math.hypot(posTo[o * 3] - posTo[i * 3], posTo[o * 3 + 1] - posTo[i * 3 + 1], posTo[o * 3 + 2] - posTo[i * 3 + 2])); }
    ds.sort((a, b) => a - b);
    const rr = ds.length ? ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.85))] : 30;
    const d = clamp(rr / FOV_T * 1.1 + size[i] * 6, 160, Math.max(200, homeDist * 0.95));
    away = true;
    flyTo([posTo[i * 3], posTo[i * 3 + 1], posTo[i * 3 + 2]], d);
  }
  function deselect(fly = true) {
    if (S.selected < 0) return;
    S.selected = -1;
    deselectAt = now();
    updateEmphTargets();
    openPanel(false);
    tip.classList.remove('on');
    if (fly && (away || !calm())) { if (S.regFly || S.region) flyRegion(S.regFly || S.region, true); else flyTo(homeT, homeDist, 1100); }   // 飞入法域时取消选中：回到法域视图
    away = false;
    markDirty(true);
    if (opt.onSelect) opt.onSelect(null);
  }
  function panelOpen() { return panel.classList.contains('on'); }
  function openPanel(on) {
    if (calm()) on = false;
    panel.classList.toggle('on', on);
    panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    cam.shiftGoal = on ? Math.min(182, stage.clientWidth * 0.16) : 0;
    zoomEl.style.right = on ? '366px' : '14px';
    blkAt = -1e9;
  }

  /* ---------------- 4.9b 飞到法域（2026-12-20 GR1220，交付包 §17、§17.7） ---------------- */
  // 点法域名字和法域筛选走同一个 flyRegion()：镜头距离 = 全景 ÷ 2（REG_ZOOM）。按当前转角把法域名字和它优先级前 3 部法规（REG_MAIN）
  // 连同名字宽度框进安全区（四边 12px，上边让开「返回全景」，下边让开图例和放大缩小按钮）：先平移镜头中心，放不下才一点点拉远（最多全景的 0.62 倍）。
  // Esc /「返回全景」回去；系统开了「减少动态」时直接切过去
  function updateBack() { backBtn.classList.toggle('on', !!S.regFly || !!S.region); }
  function regMain(r) { return regLaws[r].slice().sort((a, b) => prio[a] - prio[b]).slice(0, REG_MAIN); }
  function regFlyView(r) {
    const w = stage.clientWidth || 1000, hgt = stage.clientHeight || 520, sf = SEA.safe;
    const fy = FOV_T, fx = FOV_T * w / hgt, cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
    const f = [cp * sy, sp, cp * cy], rv = [cy, 0, -sy], u = [f[1] * rv[2] - f[2] * rv[1], f[2] * rv[0] - f[0] * rv[2], f[0] * rv[1] - f[1] * rv[0]];
    const sr = stage.getBoundingClientRect();
    let bot = hgt - sf.b, top = sf.t;
    for (const el of [zoomEl, legend]) { if (el && el.offsetWidth) bot = Math.min(bot, el.getBoundingClientRect().top - sr.top - 8); }
    top = Math.max(top, (backBtn.getBoundingClientRect().bottom - sr.top || 42) + 6, 48);
    const A = [sf.l + 4, top, w - sf.r - 4, bot];
    const hub = regHub[r], K = [];
    if (hub >= 0) K.push([hub, textW(N[hub].label, 'hub') + 52, 22]);           // 法域名字胶囊（含「· N 部」）
    for (const i of regMain(r)) K.push([i, textW(labelText(N[i]), 'law'), 18]);
    if (!K.length) return { t: homeT.slice(), d: homeDist };
    const t = [0, 0, 0]; for (const [i] of K) for (let a = 0; a < 3; a++) t[a] += posTo[i * 3 + a] / K.length;
    const box = (d) => {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const [i, tw, th] of K) {
        const x = posTo[i * 3] - t[0], y = posTo[i * 3 + 1] - t[1], z = posTo[i * 3 + 2] - t[2];
        const depth = Math.max(10, d - (x * f[0] + y * f[1] + z * f[2]));
        const sx = ((x * rv[0] + z * rv[2]) / (depth * fx) * 0.5 + 0.5) * w, syy = (0.5 - (x * u[0] + y * u[1] + z * u[2]) / (depth * fy) * 0.5) * hgt;
        const pr = size[i] * hgt / (2 * FOV_T) / depth / 2;
        // 名字默认放在点的下面 / 右边；放不下时会换到左边，所以左右都留出名字宽度的一半
        x0 = Math.min(x0, sx - pr - 6 - tw * 0.5); x1 = Math.max(x1, sx + pr + 6 + tw * 0.5);
        y0 = Math.min(y0, syy - pr - th); y1 = Math.max(y1, syy + pr + th);
      }
      return [x0, y0, x1, y1];
    };
    let d = homeDist / REG_ZOOM;
    for (let it = 0; it < 40; it++) {
      const b = box(d);
      if (b[2] - b[0] > A[2] - A[0] || b[3] - b[1] > A[3] - A[1]) { if (d >= homeDist * 0.62) break; d *= 1.03; continue; }
      // 把框的中心挪到安全区中心（屏幕位移换算成世界位移，按镜头距离近似）
      const dx = (b[0] + b[2]) / 2 - (A[0] + A[2]) / 2, dyy = (b[1] + b[3]) / 2 - (A[1] + A[3]) / 2;
      const inside = b[0] >= A[0] && b[2] <= A[2] && b[1] >= A[1] && b[3] <= A[3];
      if (inside && Math.abs(dx) < 2 && Math.abs(dyy) < 2) break;
      const kx = dx / w * 2 * d * fx, ky = -dyy / hgt * 2 * d * fy;
      for (let a = 0; a < 3; a++) t[a] += rv[a] * kx + u[a] * ky;
    }
    return { t, d };
  }
  function flyRegion(r, keep) {
    if (!r || !regKeep[r]) return;
    if (!keep && S.selected >= 0) deselect(false);
    S.regFly = r; updateEmphTargets();
    const v = regFlyView(r);
    flyTo(v.t, v.d, still() ? 1 : 1000);
    interact(); markDirty(true);
  }
  function backFull() {
    if (S.selected >= 0) deselect(false);
    S.regFly = null; deselectAt = now();
    if (S.region) { S.region = null; updateRegionButton(); renderRegionPop(); refresh(false); }
    updateEmphTargets();
    flyTo(homeT, homeDist, still() ? 1 : 1000);
    markDirty(true);
  }
  function applyRegion(r) {
    S.region = r || null;
    if (S.region) S.types.law = true;
    updateRegionButton(); renderRegionPop(); renderTypePop(); refresh(true);
    if (S.region) flyRegion(S.region); else backFull();
  }

  /* ---------------- 4.10 文案 ---------------- */
  const regionName = (r) => (REGIONS.find((x) => x.key === r) || {}).name || r;
  function shortName(n, max = 14) { const s = n.label || ''; return s.length > max ? s.slice(0, max - 1) + '…' : s; }
  function kindLabel(n) {
    if (n.type === 'hub') return HUB_NAME[n.hub];
    return TYPE_NAME[n.type];
  }
  function metaLine(n) {
    const parts = [];
    if (n.type === 'law') { parts.push(regionName(n.region)); if (n.kind) parts.push(n.kind); if (n.year) parts.push(n.year + ' 年'); }
    else if (n.type === 'qa') { if (n.cat) parts.push(n.cat); }
    else if (n.type === 'incident') { if (n.date) parts.push(n.date); if (n.region) parts.push(n.region); }
    else if (n.type === 'wp') { if (n.org) parts.push(n.org); if (n.date) parts.push(n.date); }
    else if (n.type === 'news') { if (n.source) parts.push(n.source); if (n.date) parts.push(n.date); if (n.reports > 1) parts.push(n.reports + ' 家报道'); }
    else if (n.type === 'expert') { if (n.name) parts.push(n.name); }
    else if (n.type === 'post') { const w = expertName.get(n.who); if (w) parts.push(w); if (n.channel) parts.push(n.channel); if (n.date) parts.push(n.date); }
    else if (n.type === 'model') { if (n.vendor) parts.push(n.vendor); if (n.overallRank) parts.push('综合榜第 ' + n.overallRank); }
    else if (n.type === 'hub') { parts.push(fmtN(n.degree) + ' 条内容'); }
    return parts.join(' · ');
  }
  function colorOf(n) {
    const P = PAL;
    if (n.type === 'law') return P.region[n.region] || P.law;
    if (n.type === 'hub' && n.hub === 'region') return P.region[n.id.split(':')[1]];
    if (n.type === 'hub' && n.hub === 'topic') return P.topic;
    return P[n.group];
  }
  function dotHtml(n) { const c = colorOf(n); return `<i class="ag-dot${n.type === 'hub' ? ' hub' : ''}${n.type === 'law' ? ' star' : ''}" style="--c:${c}"></i>`; }
  function glowChip(n) { const g = n.glow && GLOW[n.glow]; return g ? `<span class="ag-chip glow g-${n.glow}">${g.name}</span>` : ''; }
  function nameHtml(n) { return esc(n.type === 'law' ? n.label : n.label) + (n.type === 'law' && n.lapsed ? '<span class="lapsed">（已失效）</span>' : ''); }
  function fillCard(i) {
    const n = N[i];
    const strong = adj[i].filter((j) => E[j].type !== 'belong').length;
    const ai = adj[i].filter((j) => E[j].ai).length;
    const chips = [];
    if (n.top10) chips.push(`<span class="ag-chip top">十大 No.${n.top10}</span>`);
    if (n.penalty) chips.push('<span class="ag-chip pen">有罚则</span>');
    card.innerHTML = `<div class="ag-kind">${dotHtml(n)}${esc(kindLabel(n))}${chips.join('')}</div>
      <div class="ag-name">${nameHtml(n)}</div>
      <div class="ag-meta">${esc(metaLine(n))}${n.type !== 'hub' ? `<br>${strong ? strong + ' 条关联' : '只有归属关系'}` : ''}${n.type === 'law' && n.status ? `<br>${esc(n.status)}` : ''}</div>
      ${ai ? `<div class="ag-ai"><span class="ag-chip ai">AI 生成</span>含 ${ai} 条 AI 推断的相关法规（虚线）</div>` : ''}
      ${n.glow && GLOW[n.glow] ? `<div class="ag-ai">${glowChip(n)}${esc(n.glowNote || GLOW[n.glow].how)}</div>` : ''}`;
  }
  function edgeVerb(e) {
    return { cite: '问答引用法规', about: '大事记涉及法规', ref: '白皮书关联法规', news: '动态涉及法规', say: '观点提到', belong: '归属', mention: '动态提到模型' }[e.type] || e.type;
  }
  function groupKey(e, self) {
    if (e.rel) return 'rel';
    if (e.type === 'belong') return e.si === self ? 'belong-up' : 'belong-down';
    const o = e.si === self ? N[e.ti] : N[e.si];
    return 'to-' + o.type;
  }
  const GROUP_TITLE = {
    rel: '法规关系', 'belong-up': '所属类别', 'belong-down': '包含的内容',
    'to-law': '涉及法规', 'to-qa': '合规问答', 'to-incident': '大事记', 'to-wp': '白皮书', 'to-news': '相关动态', 'to-post': '海外观点', 'to-expert': '专家', 'to-model': '模型', 'to-hub': '类别',
  };
  const GROUP_ORDER = ['rel', 'to-law', 'to-qa', 'to-news', 'to-incident', 'to-wp', 'to-post', 'to-model', 'belong-down', 'belong-up'];

  /* ---------------- 4.11 详情面板 ---------------- */
  let paneSeq = 0;
  function renderPanel(i) {
    const n = N[i];
    const P = PAL;
    const url = n.url ? opt.linkBase + n.url : null;
    const groups = {};
    for (const j of adj[i]) {
      const e = E[j], k = groupKey(e, i);
      (groups[k] = groups[k] || []).push(e);
    }
    const meta = [];
    if (n.type === 'law') {
      meta.push(['法域', regionName(n.region)]);
      if (n.kind) meta.push(['类型', n.kind]);
      meta.push(['效力层级', ['国际文件', '法律', '法规与政策', '标准与指南'][n.level] ?? '—']);
      if (n.date || n.year) meta.push(['发布', n.date || n.year]);
      if (n.status) meta.push(['状态', n.status]);
      if (n.lapsed) meta.push(['效力', String(n.lapsed)]);
    } else {
      const ml = metaLine(n);
      if (ml) meta.push([n.brief ? '来源' : '信息', ml]);
    }
    if (n.glow && n.glowNote) meta.push([GLOW[n.glow] ? GLOW[n.glow].name : '提示', n.glowNote]);
    const chips = [];
    if (n.top10) chips.push(`<span class="ag-chip top">十大 No.${n.top10}</span>`);
    if (n.penalty) chips.push('<span class="ag-chip pen">有罚则</span>');
    const relCount = (groups.rel || []).length;
    let html = `
      <div class="ag-p-kind">${dotHtml(n)}${esc(kindLabel(n))}${chips.join('')}${glowChip(n)}</div>
      ${n.type === 'expert' ? `<div class="ag-avatar" style="--c:${P.view}">${n.avatar && opt.assetBase ? `<img alt="" src="${esc(opt.assetBase + n.avatar)}">` : esc((n.label || '?').slice(0, 1))}</div>` : ''}
      <h3 class="ag-p-title">${nameHtml(n)}</h3>
      ${n.brief ? `<p class="ag-p-brief">${esc(n.brief)}</p>` : ''}
      ${n.full && n.full !== n.label ? `<p class="ag-p-full">${esc(n.full)}${n.en ? '<br>' + esc(n.en) : ''}</p>` : n.role ? `<p class="ag-p-full">${esc(n.role)}</p>` : ''}
      ${meta.length ? `<dl class="ag-p-meta">${meta.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('')}</dl>` : ''}
      <div class="ag-p-actions">
        ${url ? `<a class="ag-primary" href="${esc(url)}" target="${esc(opt.linkTarget)}" rel="noopener">打开${n.type === 'hub' ? '列表' : '页面'} ${ICON.out}</a>` : ''}
        ${n.type === 'law' && relCount ? `<a class="ag-ghost" href="${esc(opt.linkBase + opt.analysisUrl + '?s=rel&cx=' + encodeURIComponent(n.id.split(':')[1]))}" target="${esc(opt.linkTarget)}" rel="noopener">${ICON.table}在关系对照表中看</a>` : ''}
        <button class="ag-ghost" data-act="copylink" aria-label="复制图谱链接">${ICON.link}复制链接</button>
      </div>`;
    for (const k of GROUP_ORDER) {
      const list = groups[k];
      if (!list || !list.length) continue;
      // 排序：AI 生成放后面，关系按类型，其他按关联数
      list.sort((a, b) => (a.ai ? 1 : 0) - (b.ai ? 1 : 0) || (REL.indexOf(a.type) - REL.indexOf(b.type)) || (N[other(b, i)].degree - N[other(a, i)].degree));
      const show = k === 'belong-down' ? 5 : 4;
      const item = (e) => {
        const o = N[other(e, i)];
        const rc = e.rel ? `<span class="ag-chip rel plain">${esc(relShort(e, i))}</span>` : '';
        const ai = e.ai ? '<span class="ag-chip ai" title="由 DeepSeek 推断的相关法规，未经人工标注">AI 生成</span>' : '';
        return `<button class="ag-item" data-go="${o.i}">${dotHtml(o)}<span class="ag-t">${nameHtml(o)}</span><span class="ag-r">${rc}${ai}</span></button>`;
      };
      const head = list.slice(0, show).map(item).join('');
      const rest = list.slice(show);
      html += `<section class="ag-p-sec"><h4>${GROUP_TITLE[k] || k}<span class="ag-n">${list.length}</span></h4>${head}
        ${rest.length ? `<div class="ag-fold"><div>${rest.slice(0, 60).map(item).join('')}${rest.length > 60 ? `<div class="ag-empty">另有 ${rest.length - 60} 条，打开页面查看全部</div>` : ''}</div></div><button class="ag-more" data-act="fold" aria-expanded="false">展开其余 ${rest.length} 条</button>` : ''}
      </section>`;
    }
    if (n.type === 'law' && relCount) {
      const present = REL.filter((r) => (groups.rel || []).some((e) => e.type === r));
      html += `<section class="ag-p-sec"><h4>关系类型</h4><div style="display:flex;flex-wrap:wrap;gap:6px">${present.map((r) => `<span class="ag-chip rel plain">${REL_NAME[r]}</span>`).join('')}</div>
        <p class="ag-p-full" style="font-size:12px">图上的关系线统一为白金色，类型以上方列表的标签为准。有方向的关系（上位法 → 下位法、影响 / 借鉴），线上的暖金光点从前者流向后者。</p></section>`;
    }
    // 交叉淡换：面板不先收再开
    const old = panelBody.querySelector('.ag-pane:not(.out)');
    const pane = h('div', { class: 'ag-pane in', 'data-seq': ++paneSeq }, html);
    panelBody.appendChild(pane);
    requestAnimationFrame(() => pane.classList.remove('in'));
    if (old) { old.classList.add('out'); setTimeout(() => old.remove(), 340); }
  }
  const other = (e, self) => (e.si === self ? e.ti : e.si);
  function relShort(e, self) {
    const t = { der: '配套', inf: '借鉴', con: '冲突', co: '共签', fam: '同源' }[e.type];
    if (!e.directed) return t;
    if (e.type === 'der') return e.si === self ? '下位 ↘' : '上位 ↗';
    return e.si === self ? '影响 →' : '受其影响 ←';
  }
  panelBody.addEventListener('click', (ev) => {
    const go = ev.target.closest('[data-go]');
    if (go) { select(+go.dataset.go); return; }
    const fold = ev.target.closest('[data-act="fold"]');
    if (fold) {
      const f = fold.previousElementSibling; const open = !f.classList.contains('open');
      f.classList.toggle('open', open); fold.setAttribute('aria-expanded', open);
      fold.textContent = open ? '收起' : `展开其余 ${f.querySelectorAll('.ag-item').length} 条`;
    }
  });
  panelBody.addEventListener('pointerover', (ev) => { const go = ev.target.closest('[data-go]'); if (go) { S.pinnedHover = +go.dataset.go; markDirty(); } });
  panelBody.addEventListener('pointerout', (ev) => { const go = ev.target.closest('[data-go]'); if (go) { S.pinnedHover = -1; markDirty(); } });

  /* ---------------- 4.12 头部控件 ---------------- */
  function closePops(except) {
    for (const [btn, pop] of [[$('[data-act="types"]'), popTypes], [$('[data-act="region"]'), popRegion]]) {
      if (pop === except) continue;
      pop.classList.remove('on'); btn.setAttribute('aria-expanded', 'false');
    }
    if (except !== results) { results.classList.remove('on'); searchInput.setAttribute('aria-expanded', 'false'); }
  }
  function togglePop(btn, pop) {
    const on = !pop.classList.contains('on');
    closePops(pop);
    pop.classList.toggle('on', on); btn.setAttribute('aria-expanded', on);
    if (on) { const f = pop.querySelector('button'); if (f) f.focus({ preventScroll: true }); }
  }
  function renderTypePop() {
    const P = PAL;
    popTypes.innerHTML = `<div class="ag-group-h">显示哪些内容</div>` + GROUPS.map((g) => `
      <button class="ag-opt" role="switch" aria-checked="${S.types[g.key]}" data-type="${g.key}">
        <i class="ag-dot" style="--c:${P[g.key]}"></i><span class="ag-t">${g.name}</span>
        <span class="ag-m">${g.key === 'news' ? fmtN(S.newsDays >= 30 ? counts.news : news7) : fmtN(counts[g.key])}</span><span class="ag-sw"></span>
      </button>${g.key === 'news' ? `<div class="ag-seg" role="group" aria-label="动态时间范围"><button data-days="7" aria-pressed="${S.newsDays < 30}">近 7 天</button><button data-days="30" aria-pressed="${S.newsDays >= 30}">近 30 天</button></div>` : ''}`).join('')
      + `<div class="ag-pop-foot">${trimmed ? '精简版：只收有真实关联的内容' : '默认只显示法规骨架和近 7 天动态'} · <button class="ag-more" data-act="alltypes" style="padding:0">全部打开</button></div>`;
  }
  function updateTypeButton() {
    const on = GROUPS.filter((g) => S.types[g.key]).length;
    $('[data-r="typecount"]').textContent = `${on}/${GROUPS.length}`;
  }
  popTypes.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-type]');
    if (t) { const k = t.dataset.type; S.types[k] = !S.types[k]; t.setAttribute('aria-checked', S.types[k]); refresh(true); return; }
    const d = ev.target.closest('[data-days]');
    if (d) { S.newsDays = +d.dataset.days; S.types.news = true; renderTypePop(); refresh(true); return; }
    if (ev.target.closest('[data-act="alltypes"]')) { for (const g of GROUPS) S.types[g.key] = true; S.newsDays = 30; renderTypePop(); refresh(true); }
  });
  function renderRegionPop() {
    popRegion.innerHTML = `<div class="ag-group-h">按法域看法规</div>` + [{ key: null, name: '全部法域' }, ...REGIONS].map((r) => `
      <button class="ag-opt" role="menuitemradio" aria-checked="${S.region === r.key}" data-region="${r.key || ''}">
        <span class="ag-t">${r.name}</span><span class="ag-m">${r.key ? fmtN(lawsByRegion[r.key] || 0) + ' 部' : fmtN(counts.law) + ' 部'}</span>
        ${S.region === r.key ? '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m3 8.5 3 3 7-7" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '<span style="width:14px"></span>'}
      </button>`).join('') + '<div class="ag-pop-foot">镜头飞到该法域，其他法域调暗（不隐藏）；Esc 返回全景</div>';
  }
  function updateRegionButton() {
    $('[data-r="regionlbl"]').textContent = S.region ? regionName(S.region) : '全部法域';
    $('[data-act="region"]').setAttribute('aria-pressed', S.region ? 'true' : 'false');
  }
  popRegion.addEventListener('click', (ev) => {
    const r = ev.target.closest('[data-region]');
    if (!r) return;
    applyRegion(r.dataset.region || null);
    closePops();
  });
  root.querySelector('.ag-head').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act;
    if (a === 'types') togglePop(b, popTypes);
    else if (a === 'region') togglePop(b, popRegion);
    else if (a === 'replay') S.replay.active ? stopReplay(false) : startReplay();
    else if (a === 'reset') reset();
    else if (a === 'full') enterFull();
    else if (a === 'exitfull') exitFull();
  });
  stage.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act;
    if (a === 'zin') zoomBy(0.72); else if (a === 'zout') zoomBy(1.38);
    else if (a === 'deselect') deselect(true);
    else if (a === 'copylink') copyLink();
    else if (a === 'rplay') { S.replay.playing ? pauseReplay() : resumeReplay(); }
    else if (a === 'rskip') seekReplay(2027.7, true);
    else if (a === 'rclose') stopReplay(false);
    else if (a === 'legend') setLegend(!S.legendOpen);
    else if (a === 'reg') { if (calm()) select(regHub[b.dataset.r], { noFly: true }); else flyRegion(b.dataset.r); }   // QP1228：首页点法域名字也只在原地高亮
    else if (a === 'back') backFull();
  });
  function setLegend(on) { S.legendOpen = !!on; updateLegend(); }
  document.addEventListener('pointerdown', onDocDown, true);
  function onDocDown(ev) { if (!root.contains(ev.target) || (!ev.target.closest('.ag-pop') && !ev.target.closest('[data-act="types"],[data-act="region"],.ag-search'))) closePops(); }
  function onKey(ev) {
    if (!root.isConnected || !root.getClientRects().length) return;   // 图谱所在区域被隐藏（切到别的页签）时不抢按键
    const inRoot = root.contains(document.activeElement) || pointerInside || S.full || visible;
    if (ev.key === 'Escape') {
      if (results.classList.contains('on') || popTypes.classList.contains('on') || popRegion.classList.contains('on')) { closePops(); return; }
      if (S.legendOpen && inRoot) { setLegend(false); return; }
      if (S.selected >= 0 && inRoot) { deselect(true); return; }
      if ((S.regFly || S.region) && inRoot) { backFull(); return; }
      if (S.replay.active && inRoot) { stopReplay(false); return; }
      if (S.full) { exitFull(); return; }
    }
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
    if (ev.key === '/' && inRoot && !typing && !ev.metaKey && !ev.ctrlKey) { ev.preventDefault(); searchInput.focus(); }
  }
  document.addEventListener('keydown', onKey);
  function copyLink() {
    const n = N[S.selected]; if (!n) return;
    const u = location.href.split('#')[0] + '#graph=' + encodeURIComponent(n.id);
    (navigator.clipboard ? navigator.clipboard.writeText(u) : Promise.reject()).then(() => showToast('已复制链接：打开后会滚到图谱并飞到这里'), () => showToast('链接：' + u));
  }
  let toastTimer;
  function showToast(s) { toast.textContent = s; toast.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('on'), 2200); }

  /* ---------------- 4.13 搜索 ---------------- */
  let resIdx = -1, resList = [];
  function runSearch(q) {
    q = q.trim().toLowerCase();
    if (!q) { results.classList.remove('on'); searchInput.setAttribute('aria-expanded', 'false'); return; }
    const hits = [];
    for (let i = 0; i < NC; i++) {
      const t = searchText[i]; const p = t.indexOf(q);
      if (p < 0) continue;
      const n = N[i]; const lab = (n.label || '').toLowerCase();
      let sc = lab.startsWith(q) ? 0 : lab.includes(q) ? 1 : 2;
      sc += n.type === 'law' ? -0.6 : n.type === 'hub' ? -0.3 : 0;
      sc -= Math.log2(1 + n.degree) * 0.05;
      hits.push([sc, i]);
    }
    hits.sort((a, b) => a[0] - b[0]);
    const byG = new Map();
    for (const [, i] of hits) {
      const n = N[i]; const g = n.type === 'hub' ? 'hub' : n.group;
      if (!byG.has(g)) byG.set(g, []);
      const arr = byG.get(g); if (arr.length < 4) arr.push(i);
    }
    const order = ['law', 'hub', 'qa', 'news', 'incident', 'wp', 'view', 'model'];
    resList = []; let html = '';
    const P = PAL;
    for (const g of order) {
      const arr = byG.get(g); if (!arr) continue;
      const total = hits.filter(([, i]) => (N[i].type === 'hub' ? 'hub' : N[i].group) === g).length;
      const gName = g === 'hub' ? '类别' : TYPE_GROUPS.find((x) => x.key === g).name;
      html += `<div class="ag-group-h"><i class="ag-dot${g === 'hub' ? ' hub' : ''}" style="--c:${g === 'hub' ? P.law : P[g]}"></i>${gName}<span style="font-weight:500">${total}</span></div>`;
      for (const i of arr) {
        const n = N[i];
        const lab = esc(n.label); const k = lab.toLowerCase().indexOf(esc(q));
        const hl = k >= 0 ? lab.slice(0, k) + '<mark>' + lab.slice(k, k + esc(q).length) + '</mark>' + lab.slice(k + esc(q).length) : lab;
        html += `<button class="ag-opt" role="option" id="ag-opt-${resList.length}" data-go="${i}" aria-selected="false"><span class="ag-t">${hl}</span><span class="ag-m">${esc(n.type === 'law' ? regionName(n.region) : n.type === 'hub' ? HUB_NAME[n.hub] : (n.date || '').slice(5) || '')}</span></button>`;
        resList.push(i);
      }
    }
    results.innerHTML = html || `<div class="ag-empty">没有找到「${esc(q)}」</div>`;
    resIdx = -1;
    results.classList.add('on'); searchInput.setAttribute('aria-expanded', 'true');
    closePops(results);
  }
  function moveRes(d) {
    if (!resList.length) return;
    resIdx = (resIdx + d + resList.length) % resList.length;
    results.querySelectorAll('.ag-opt').forEach((b, k) => b.setAttribute('aria-selected', k === resIdx));
    const el = results.querySelector(`#ag-opt-${resIdx}`); if (el) el.scrollIntoView({ block: 'nearest' });
    searchInput.setAttribute('aria-activedescendant', `ag-opt-${resIdx}`);
    S.pinnedHover = resList[resIdx]; markDirty();
  }
  searchInput.addEventListener('input', () => runSearch(searchInput.value));
  searchInput.addEventListener('focus', () => { if (searchInput.value) runSearch(searchInput.value); });
  searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); moveRes(1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveRes(-1); }
    else if (ev.key === 'Enter') { const i = resList[resIdx >= 0 ? resIdx : 0]; if (i != null) { select(i); closePops(); searchInput.blur(); S.pinnedHover = -1; } }
  });
  results.addEventListener('click', (ev) => { const b = ev.target.closest('[data-go]'); if (b) { select(+b.dataset.go); closePops(); S.pinnedHover = -1; } });
  results.addEventListener('pointerover', (ev) => { const b = ev.target.closest('[data-go]'); if (b) { S.pinnedHover = +b.dataset.go; markDirty(); } });
  results.addEventListener('pointerleave', () => { S.pinnedHover = -1; markDirty(); });

  /* ---------------- 4.14 图例 ---------------- */
  // ST1228：图例图标 = 用同一个 NODE_VS / NODE_FS 把每种星体画进一张小的离屏图（只在挂载时画一次，不占每帧绘制），
  // 黑底读回后转成透明底 PNG（光晕、彗尾这些相加的光也留下来）。失败时图例退回原来的圆点
  const LEGEND_ITEMS = [
    ['intl', 10, PAL.region.intl, 3.1, 13], ['eu', 11, PAL.region.eu, 3.1, 13], ['cn', 12, PAL.region.cn, 3.1, 13], ['us', 13, PAL.region.us, 3.1, 13],
    ['apac', 14, PAL.region.apac, 3.1, 13], ['other', 15, PAL.region.other, 3.1, 13],
    ['lv1', 12, PAL.region.cn, 3.1, 13], ['lv2', 12, PAL.region.cn, 3.2, 13], ['lv3', 12, PAL.region.cn, 3.3, 13], ['lv0', 10, PAL.region.intl, 3, 13],
    ['top10', 12, PAL.region.cn, 3.1, 10, 0, 1], ['penalty', 11, PAL.region.eu, 3.1, 10, 1], ['lapsed', 13, null, 3.1, 13], ['topic', 20, '#c9a26a', 5, 11],
    ['qa', 30, PAL.qa, 0, 10], ['incident', 31, PAL.incident, 0, 9], ['wp', 32, PAL.wp, 0, 10], ['view', 33, PAL.view, 0, 10],
    ['gov', 40, STAR.news.gov, 0, 9], ['agent', 41, STAR.news.agent, 0, 9], ['vuln', 42, STAR.news.vuln, 0, 9], ['model', 43, STAR.news.model, 0, 9],
    ['hub', 50, PAL.region.cn, 1, 15],
  ];
  function buildLegendIcons() {
    try {
      const CELL = 32, D = 2, COL = 5, n = LEGEND_ITEMS.length, W = CELL * COL, H = CELL * Math.ceil(n / COL);
      const g = new BufferGeometry(), p3 = new Float32Array(n * 3), cl = new Float32Array(n * 4), sz = new Float32Array(n), kd = new Float32Array(n * 4), an = new Float32Array(n * 2), dn = new Float32Array(n).fill(1), gy = new Float32Array(n);
      LEGEND_ITEMS.forEach((it, k) => {
        let c = it[2] ? hexRgb(it[2]) : hexRgb(PAL.region.us);
        if (it[0] === 'lapsed') { const y = c[0] * 0.3 + c[1] * 0.55 + c[2] * 0.15; c = mixRgb(c, [y, y, y], 0.45).map((v) => v * 0.62); }
        if (it[0] === 'hub') c = mixRgb(c, [1, 1, 1], 0.15);
        p3.set([(k % COL) * CELL + CELL / 2, -Math.floor(k / COL) * CELL - CELL / 2, 0], k * 3); cl.set([c[0], c[1], c[2], 1], k * 4); sz[k] = it[4];
        kd.set([it[3], it[5] ? 1 : 0, it[6] ? 1 : 0, 0], k * 4); an.set([0, 0.37 + k * 0.05], k * 2); gy[k] = it[1];
      });
      [['position', p3, 3], ['aCol', cl, 4], ['aSize', sz, 1], ['aKind', kd, 4], ['aAnim', an, 2], ['aDen', dn, 1], ['aGlyph', gy, 1]].forEach(([k, a, w]) => g.setAttribute(k, new BufferAttribute(a, w)));
      const u = {};
      for (const k in nUni) u[k] = { value: nUni[k].value };
      Object.assign(u, { uProj: { value: 10 * D }, uDpr: { value: D }, uMinPx: { value: 0 }, uMaxPx: { value: 4096 }, uFogNear: { value: 1e5 }, uFogFar: { value: 2e5 }, uPlD: { value: 1 },
        uTex: { value: 1 }, uGlow: { value: PAL.halo }, uAnimOn: { value: 0 }, uScanA: { value: 0 }, uTime: { value: 2 }, uGT: { value: 2 } });
      const mat = new ShaderMaterial({ vertexShader: NODE_VS, fragmentShader: NODE_FS, uniforms: u, transparent: true, depthTest: false, depthWrite: false,
        blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor });
      const sc = new Scene(), pts = new Points(g, mat); pts.frustumCulled = false; sc.add(pts);
      const cm = new OrthographicCamera(0, W, 0, -H, 0.1, 100); cm.position.set(0, 0, 10);
      // 直接画进还没用上的主画布再读回，不用离屏图：three 给离屏图另编一份同样的显卡程序，Windows 上要多等好几秒（ST1228b）。画布大小随后由 resize() 设好
      const prevC = new Color(), prevA = renderer.getClearAlpha(), prevP = renderer.getPixelRatio(), gl = renderer.getContext(); renderer.getClearColor(prevC);
      renderer.setPixelRatio(1); renderer.setSize(W * D, H * D, false);
      renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(sc, cm);
      const buf = new Uint8Array(W * D * H * D * 4); gl.readPixels(0, 0, W * D, H * D, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      renderer.setClearColor(prevC, prevA); renderer.clear(); renderer.setPixelRatio(prevP);
      g.dispose(); mat.dispose();
      const out = {}, cv = document.createElement('canvas'), S2 = CELL * D; cv.width = cv.height = S2;
      const cx = cv.getContext('2d'), img = cx.createImageData(S2, S2);
      LEGEND_ITEMS.forEach((it, k) => {
        for (let y = 0; y < S2; y++) for (let x = 0; x < S2; x++) {
          const si = ((H * D - 1 - Math.floor(k / COL) * S2 - y) * W * D + (k % COL) * S2 + x) * 4, di = (y * S2 + x) * 4;   // 读回的是左下原点，翻过来
          const r = buf[si], gg = buf[si + 1], b = buf[si + 2], al = Math.min(255, Math.max(r, gg, b) * 1.08);
          const f = al > 0 ? 255 / al : 0;
          img.data[di] = Math.min(255, r * f); img.data[di + 1] = Math.min(255, gg * f); img.data[di + 2] = Math.min(255, b * f); img.data[di + 3] = al;
        }
        cx.putImageData(img, 0, 0); out[it[0]] = cv.toDataURL('image/png');
      });
      return out;
    } catch (e) { return null; }
  }
  let legendIcons = null;
  function updateLegend() {
    const P = PAL;
    if (legendIcons) {
      // ST1228：新图例，图标是图谱里真正的星体；每种只写名字，不堆说明
      const ic = (k) => `<img class="ag-ico" src="${legendIcons[k]}" alt="">`;
      const hasAI = E.some((e) => e.ai && visT[e.si] && visT[e.ti]);
      const regs = REGIONS.filter((r) => lawsByRegion[r.key]).map((r) => `<span>${ic(r.key)}${r.name}</span>`).join('');
      const nws = STAR.newsKeys.map((k) => `<span style="opacity:${S.types.news ? 1 : 0.4}">${ic(k)}${STAR.newsName[k]}</span>`).join('');
      const oth = [['qa', 'qa', '合规问答'], ['incident', 'incident', 'AI 安全大事记'], ['wp', 'wp', '白皮书'], ['view', 'view', '海外观点']]
        .filter(([gk]) => GROUPS.some((x) => x.key === gk)).map(([gk, k, nm]) => `<span style="opacity:${S.types[gk] ? 1 : 0.4}">${ic(k)}${nm}</span>`).join('');
      const glows = Object.keys(GLOW).filter((k) => N.some((n) => n.glow === k)).map((k) => `<span><i class="ag-fx fx-${k}"></i>${GLOW[k].name}<em>${GLOW[k].how}</em></span>`).join('');
      legend.innerHTML = `<div class="ag-lmore" id="${uid}-lmore" ${S.legendOpen ? '' : 'hidden'}>
          <div class="ag-lrow"><b>法规 · 按效力</b><span>${ic('lv1')}法律</span><span>${ic('lv2')}法规与政策</span><span>${ic('lv3')}标准与指南</span><span>${ic('lv0')}国际文件</span></div>
          <div class="ag-lrow"><b>法规星球</b><span>${ic('top10')}十大法规</span><span>${ic('penalty')}有罚则</span><span>${ic('lapsed')}已失效</span><span>${ic('topic')}话题</span></div>
          <div class="ag-lrow"><b>动态 · 四个星系</b>${nws}</div>
          <div class="ag-lrow"><b>其他</b>${oth}<span>${ic('hub')}中心</span>${hasAI ? '<span><i class="dash"></i>AI 生成</span>' : ''}</div>
          ${glows ? `<div class="ag-lrow"><b>动效</b>${glows}</div>` : ''}
          <div class="ag-lrow"><b>关系</b><span><i class="ag-relln"></i>选中法规后，关系线统一为白金色，暖金光点指向下位 / 被影响的一方</span></div>
          <div class="ag-lrow"><b>操作</b><span>拖动旋转 · ${S.full ? '滚轮' : 'Ctrl + 滚轮'}缩放 · 点击查看 · Esc 取消选中</span></div>
        </div>
        <div class="ag-lrow ag-lmain"><b>法规 · 按法域</b>${regs}<button type="button" class="ag-lbtn" data-act="legend" aria-expanded="${S.legendOpen ? 'true' : 'false'}" aria-controls="${uid}-lmore">图例${ICON.chev}</button></div>`;
      legend.classList.toggle('open', !!S.legendOpen);
      legend.classList.add('ag-rows');
      blkAt = -1e9;
      return;
    }
    {
      const hasAI = E.some((e) => e.ai && visT[e.si] && visT[e.ti]);
      const regs = REGIONS.filter((r) => lawsByRegion[r.key]).map((r) => `<span><i class="ag-dot star" style="--c:${P.region[r.key]}"></i>${r.name}</span>`).join('');
      const types = GROUPS.filter((g) => g.key !== 'law').map((g) => `<span style="opacity:${S.types[g.key] ? 1 : 0.4}"><i class="ag-dot small" style="--c:${P[g.key]}"></i>${g.name}</span>`).join('');
      const glows = Object.keys(GLOW).filter((k) => N.some((n) => n.glow === k)).map((k) => `<span><i class="ag-fx fx-${k}"></i>${GLOW[k].name}<em>${GLOW[k].how}</em></span>`).join('');
      // 默认收起成一行（只有法域 6 色 +「图例」按钮），其余点开才显示
      legend.innerHTML = `<div class="ag-lmore" id="${uid}-lmore" ${S.legendOpen ? '' : 'hidden'}>
          <div class="ag-lrow"><b>法规星球</b><span>带环的是十大法规</span><span>外圈细环表示有罚则</span></div>
          <div class="ag-lrow"><b>其他 · 按类型</b>${types}<span><i class="ag-dot hub" style="--c:${P.topic}"></i>类别</span>${hasAI ? '<span><i class="dash"></i>AI 生成</span>' : ''}</div>
          ${glows ? `<div class="ag-lrow"><b>动效</b>${glows}</div>` : ''}
          <div class="ag-lrow"><b>关系</b><span><i class="ag-relln"></i>选中法规后，关系线统一为白金色，暖金光点指向下位 / 被影响的一方；关系类型看右侧面板</span></div>
          <div class="ag-lrow"><b>操作</b><span>拖动旋转 · ${S.full ? '滚轮' : 'Ctrl + 滚轮'}缩放 · 点击查看 · Esc 取消选中</span></div>
        </div>
        <div class="ag-lrow ag-lmain"><b>法规 · 按法域</b>${regs}<button type="button" class="ag-lbtn" data-act="legend" aria-expanded="${S.legendOpen ? 'true' : 'false'}" aria-controls="${uid}-lmore">图例${ICON.chev}</button></div>`;
      legend.classList.toggle('open', !!S.legendOpen);
      legend.classList.add('ag-rows');
      blkAt = -1e9;
    }
  }

  /* ---------------- 4.15 时间回放 ---------------- */
  const Y0 = 2015.6, Y1 = 2027.7, REPLAY_MS = 7200;
  const ticks = $('.ag-ticks');
  ticks.innerHTML = [2016, 2018, 2020, 2022, 2024, 2026].map((y) => `<span style="left:${((y - Y0) / (Y1 - Y0)) * 100}%">${y}</span>`).join('') + `<span style="left:${((2027.35 - Y0) / (Y1 - Y0)) * 100}%">无日期</span>`;
  let savedTypes = null;
  function startReplay() {
    if (S.selected >= 0) deselect(false);
    savedTypes = { ...S.types };
    S.types.law = true; S.types.incident = true; S.types.wp = true;
    renderTypePop();
    S.replay.active = true; S.replay.y = Y0;
    flyTo(homeT, homeDist * 0.92, 900);
    replayEl.classList.add('on'); replayEl.setAttribute('aria-hidden', 'false'); root.classList.add('ag-replaying'); blkAt = -1e9;
    $('[data-act="replay"]').setAttribute('aria-pressed', 'true');
    resumeReplay();
    refresh(false);
  }
  function resumeReplay() {
    if (S.replay.y >= Y1 - 0.001) S.replay.y = Y0;
    S.replay.playing = true; S.replay.t0 = now(); S.replay.y0 = S.replay.y;
    $('[data-act="rplay"]').innerHTML = ICON.pause; $('[data-act="rplay"]').setAttribute('aria-label', '暂停');
    markDirty();
  }
  function pauseReplay() {
    S.replay.playing = false;
    $('[data-act="rplay"]').innerHTML = ICON.play; $('[data-act="rplay"]').setAttribute('aria-label', '播放');
  }
  function seekReplay(y, end) {
    S.replay.y = clamp(y, Y0, Y1);
    if (end) pauseReplay();
    else if (S.replay.playing) { S.replay.t0 = now(); S.replay.y0 = S.replay.y; }
    refresh(false); updateReplayUi(); markDirty();
  }
  function stopReplay(keep) {
    if (!S.replay.active) return;
    S.replay.active = false; S.replay.playing = false;
    replayEl.classList.remove('on'); replayEl.setAttribute('aria-hidden', 'true'); root.classList.remove('ag-replaying'); blkAt = -1e9;
    $('[data-act="replay"]').setAttribute('aria-pressed', 'false');
    if (!keep && savedTypes) { /* 保留回放打开的类型，方便继续看 */ }
    born.fill(0);
    refresh(false);
  }
  function stepReplay(t) {
    const R = S.replay; if (!R.active) return false;
    if (R.playing) {
      const ny = R.y0 + (t - R.t0) / REPLAY_MS * (Y1 - Y0);
      if (ny >= Y1) { R.y = Y1; pauseReplay(); } else R.y = ny;
      // 只重算可见性（位置不变），保持 60 帧
      computeVisibility();
    }
    updateReplayUi();
    return true;
  }
  let lastYearShown = '';
  function updateReplayUi() {
    const y = S.replay.y;
    const yl = y >= 2027 ? '全部' : String(Math.max(2016, Math.floor(y)));
    if (yl !== lastYearShown) {
      lastYearShown = yl;
      $('[data-r="year"]').textContent = yl;
      let a = 0, b = 0, c = 0, d = 0;
      for (const n of N) if (visT[n.i]) { if (n.type === 'law') a++; else if (n.type === 'incident') b++; else if (n.type === 'wp') c++; else if (n.type !== 'hub') d++; }
      $('[data-r="ycount"]').textContent = `法规 ${a} · 大事记 ${b} · 白皮书 ${c}${d ? ' · 其他 ' + fmtN(d) : ''}`;
    }
    const p = (y - Y0) / (Y1 - Y0) * 100;
    $('.ag-fill').style.width = p + '%'; $('.ag-knob').style.left = p + '%';
    $('.ag-track').setAttribute('aria-valuenow', Math.floor(y));
  }
  const track = $('.ag-track');
  let scrub = false;
  function scrubTo(ev) { const r = track.getBoundingClientRect(); seekReplay(Y0 + clamp((ev.clientX - r.left) / r.width, 0, 1) * (Y1 - Y0)); }
  track.addEventListener('pointerdown', (ev) => { scrub = true; track.setPointerCapture(ev.pointerId); pauseReplay(); scrubTo(ev); });
  track.addEventListener('pointermove', (ev) => { if (scrub) scrubTo(ev); });
  track.addEventListener('pointerup', () => { scrub = false; });
  track.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') { pauseReplay(); seekReplay(Math.floor(S.replay.y) + 1); ev.preventDefault(); }
    if (ev.key === 'ArrowLeft') { pauseReplay(); seekReplay(Math.ceil(S.replay.y) - 1); ev.preventDefault(); }
    if (ev.key === ' ') { S.replay.playing ? pauseReplay() : resumeReplay(); ev.preventDefault(); }
  });

  /* ---------------- 4.16 全屏 ---------------- */
  let fullSaved = null;
  function enterFull() {
    if (S.full) return;
    const r = host.getBoundingClientRect();
    fullSaved = { scrollY: window.scrollY, overflow: document.documentElement.style.overflow, hostH: host.style.height };
    host.style.height = r.height + 'px';
    Object.assign(root.style, { top: r.top + 'px', left: r.left + 'px', width: r.width + 'px', height: r.height + 'px' });
    root.classList.add('ag-full');
    root.getBoundingClientRect();
    root.classList.add('ag-anim');
    Object.assign(root.style, { top: '0px', left: '0px', width: '100vw', height: '100vh', borderRadius: '0px' });
    document.documentElement.style.overflow = 'hidden';
    S.full = true;
    try { history.pushState({ agFull: 1 }, ''); } catch (e) { /* 沙盒里可能不允许 */ }
    setTimeout(() => { root.classList.remove('ag-anim'); rehome(700); }, 470);
    if (opt.onFullscreen) opt.onFullscreen(true);
    interact(); markDirty(true);
  }
  function exitFull(fromPop) {
    if (!S.full) return;
    S.full = false;
    if (opt.calmInline) openPanel(false);
    document.documentElement.style.overflow = fullSaved.overflow;
    window.scrollTo(0, fullSaved.scrollY);
    const r = host.getBoundingClientRect();
    root.classList.add('ag-anim');
    Object.assign(root.style, { top: r.top + 'px', left: r.left + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: '24px' });
    setTimeout(() => {
      root.classList.remove('ag-anim', 'ag-full');
      for (const k of ['top', 'left', 'width', 'height', 'borderRadius']) root.style[k] = '';
      host.style.height = fullSaved.hostH;
      rehome(600);
    }, 470);
    if (!fromPop) { try { if (history.state && history.state.agFull) history.back(); } catch (e) { /* */ } }
    if (opt.onFullscreen) opt.onFullscreen(false);
    markDirty(true);
  }
  function onPop() { if (S.full) exitFull(true); }
  // 全屏进出后重新取景；飞到法域时按新尺寸重新飞一次
  function rehome(dur) {
    homeDist = fitDist();
    if (opt.calmInline && S.selected >= 0 && !S.replay.active) {   // 带着选中的点进出全图：进去飞到它并打开说明栏，出来回到全景、连线留着
      if (S.full) { openPanel(true); flySelected(); }
      else { away = false; if (S.regFly || S.region) flyRegion(S.regFly || S.region, true); else flyTo(homeT, homeDist, dur); if (opt.onSelect) opt.onSelect(N[S.selected], true); }
      return;
    }
    if (S.selected >= 0 || S.replay.active) return;
    if (S.regFly || S.region) flyRegion(S.regFly || S.region, true); else flyTo(homeT, homeDist, dur);
  }
  window.addEventListener('popstate', onPop);

  /* ---------------- 4.17 复位 ---------------- */
  function reset() {
    if (S.replay.active) stopReplay(false);
    deselect(false);
    S.types = Object.fromEntries(GROUPS.map((g) => [g.key, !!opt.types[g.key]]));
    S.newsDays = opt.newsDays; S.region = null; S.regFly = null;
    searchInput.value = ''; closePops();
    renderTypePop(); renderRegionPop(); updateRegionButton();
    refresh(true);
    cam.vyaw = 0; cam.vpitch = 0;
    const startYaw = cam.yaw, startPitch = cam.pitch, t0 = now();
    const targetYaw = -0.62 + Math.round((startYaw + 0.62) / (Math.PI * 2)) * Math.PI * 2;
    resetAnim = { t0, startYaw, startPitch, targetYaw };
    cam.yaw = targetYaw; cam.pitch = 0.36; homeDist = fitDist(); cam.yaw = startYaw; cam.pitch = startPitch;
    flyTo(homeT, homeDist, 1000);
  }
  let resetAnim = null;

  /* ---------------- 4.18 名字层 ---------------- */
  const labelPool = [];
  const labelOn = new Map(); // nodeIdx → el
  function getLabel() { return labelPool.pop() || labelLayer.appendChild(h('div', { class: 'ag-label' })); }
  // 名字宽度用真实字体量出来（以前按字数估算会偏窄，名字会互相压住）
  const measureCtx = document.createElement('canvas').getContext('2d');
  const widthCache = new Map();
  const FAMILY = getComputedStyle(root).getPropertyValue('--ag-font') || 'system-ui, sans-serif';
  // 名字是带深色底的小胶囊（2026-12-14 GC1214）：字号各加 1px（普通 13、法规 13.5、类别 12.5、法域 / 动态类别 13.5、选中 15），
  // 左右各留 LPX，高 = 行高 16（选中 18）+ 上下各 1px；字号、行高、内边距和 aisec-graph.css 的 .ag-label 一致，改一边要改另一边
  const LPX = 5;
  const labelH = (cls) => (cls.includes('sel') ? 20 : 18);
  function textW(text, cls) {
    const key = cls + '|' + text; let w = widthCache.get(key);
    if (w == null) {
      const hub = !cls.includes('sel') && cls.includes('hub'), size = cls.includes('sel') ? 15 : cls.includes('law') || cls.includes('major') ? 13.5 : hub ? 12.5 : 13;
      measureCtx.font = cls.includes('sel') ? `700 15px ${FAMILY}` : cls.includes('law') ? `650 13.5px ${FAMILY}` : cls.includes('major') ? `600 13.5px ${FAMILY}` : hub ? `600 12.5px ${FAMILY}` : `500 13px ${FAMILY}`;
      w = Math.ceil(measureCtx.measureText(text).width + (hub ? text.length * size * 0.02 : 0)) + LPX * 2; widthCache.set(key, w);   // 类别名有 .02em 字距
    }
    return w;
  }
  // 名字不压在图例、缩放按钮、回放条、详情面板上（2026-12-14 GC1214）：按这些元素当前的实际位置量（相对画面，CSS px），
  // 图例按行分别量（收起是一行；展开时多出的说明框另算），回放时图例隐藏、改避开回放条和年份下的计数；面板打开时缩放按钮右移到 366px 也照量。
  // 最多每 100ms 量一次，面板 / 图例 / 回放 / 尺寸变化时立即重量
  function blockers() {
    const t = now(); if (t - blkAt < 100) return blkCache; blkAt = t;
    const sr = stage.getBoundingClientRect(), out = [];
    const add = (el, pad) => {
      if (!el) return; const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return;
      out.push([r.left - sr.left - pad, r.top - sr.top - pad, r.right - sr.left + pad, r.bottom - sr.top + pad]);
    };
    if (S.replay.active) { add(replayEl.querySelector('.ag-rbar'), 6); add(replayEl.querySelector('.ag-year small'), 4); }
    else for (const c of legend.children) if (!c.hidden) add(c, 6);
    add(zoomEl, 6);
    if (panelOpen()) add(panel, 6);
    blkCache = out; return out;
  }
  let labelBudget = QUALITY[0].labels;
  // 2026-12-20 GR1220（交付包 §17、§17.7）：北极星的名字最先占位；按钮、图例、「返回全景」、4 颗装饰行星都不压；名字之间多留 3px，
  // 只放在画布四边 6px 以内；520 高时名字上限按高度减少。没有焦点时先放 6 个法域名字（可点击）、再保证最重要的 3 部法规有名字；
  // 飞到 / 筛选某法域时顺序是：它的 3 部主要法规（点很密，多给候选位置）→ 这个法域的名字 → 其他法域的名字（调暗）→ 其余只标这个法域的
  function updateLabels() {
    const w = stage.clientWidth, hh = stage.clientHeight, pad = 3, M = 6;
    const blk = blockers().slice();
    if (backBtn.classList.contains('on')) { const sr = stage.getBoundingClientRect(), b = backBtn.getBoundingClientRect(); if (b.width) blk.push([b.left - sr.left - 6, b.top - sr.top - 6, b.right - sr.left + 6, b.bottom - sr.top + 6]); }
    {
      const A = plGeo.attributes.aP.array;
      for (let j = 0; j < ND; j++) {
        if (plA.array[j] < 0.3) continue;
        const [hw, hv] = decoHalf(A[j * 4 + 2], A[j * 4 + 3]);
        blk.push([A[j * 4] * w - hw, A[j * 4 + 1] * hh - hv, A[j * 4] * w + hw, A[j * 4 + 1] * hh + hv]);
      }
    }
    // 话题小星球（本体 + 环）也先占位，名字不压在小星球上；淡出的不占，它自己的名字不让自己（GR1220b）
    for (const pl of topicPl) {
      const i = pl.i; if (vis[i] < 0.5 || colArr[i * 4 + 3] < 0.3 || proj[i * 3 + 2] < 0) continue;
      const bx = topicBox(i); bx.own = i; blk.push(bx);
    }
    const placed = [];
    const want = new Map();
    // 北极星和它的名字最先占位，别的名字避开它
    if (polScr.on) {
      const pb = polBoxes(), px = pb[1][0] + 2, py = pb[1][1];
      placed.push(...pb);
      const tr = `translate(${px}px, ${py}px)`;
      if (polLabel._tr !== tr) { polLabel.style.transform = tr; polLabel._tr = tr; }
      polLabel.classList.add('on');
    } else polLabel.classList.remove('on');
    // 正在淡出的名字先占住位置，新名字不压在它上面（转动和飞行时不会出现两行字叠在一起）；法域的主要法规可以不让它
    for (const el of labelLayer.children) {
      if (!el._fading || el._node == null || el._node < 0 || !el._text) continue;
      const i = el._node; if (proj[i * 3 + 2] < 0) continue;
      const cw = textW(el._text, el._cls || ''), x = proj[i * 3] - cw / 2, y = proj[i * 3 + 1] + pxRadius(i) + 3;
      const bx = [x - 2, y - 1, x + cw + 2, y + labelH(el._cls || '') + 1]; bx.fade = true; placed.push(bx);
    }
    const f = S.hover >= 0 ? S.hover : S.selected;
    const fr0 = S.region || S.regFly;
    const focusSet = new Set();
    if (f >= 0) { focusSet.add(f); for (const j of adj[f]) focusSet.add(other(E[j], f)); }
    if (S.pinnedHover >= 0) focusSet.add(S.pinnedHover);
    const zoomK = homeDist / Math.max(1, cam.dist);
    const fogMid = cam.dist + sceneR * 0.28;
    const lawBudget = Math.round(clamp(10 * zoomK * zoomK, 8, 120));
    let lawCount = 0, total = 0;
    const budget = Math.round(labelBudget * clamp(hh / 700, 0.62, 1));
    const hitIn = (arr, lx, ly, cw, ch, skipFade, self = -1) => { for (const p of arr) { if (skipFade && p.fade) continue; if (self >= 0 && p.own === self) continue; if (lx - pad < p[2] && lx + cw + pad > p[0] && ly - pad < p[3] && ly + ch + pad > p[1]) return true; } return false; };
    const tryPlace = (i, cls, force, near, wide) => {
      if (total >= budget && !force && !near) return;
      if (proj[i * 3 + 2] < 0 || vis[i] < 0.5) return;
      const x = proj[i * 3], y = proj[i * 3 + 1];
      if (x < -40 || x > w + 40 || y < -20 || y > hh + 20) return;
      const n = N[i];
      const text = labelText(n, focusSet.has(i) && f >= 0);
      const cw = textW(text, cls), ch = labelH(cls);
      const r = pxRadius(i);
      // 远处（雾里）的点不标名字，除非是焦点相关；星云、小星球转到后面也保留名字
      if (!force && !near && proj[i * 3 + 2] > fogMid && !(n.type === 'hub' && (n.hub === 'newsgroup' || n.hub === 'topic'))) return;
      const spots = [[x - cw / 2, y + r + 3], [x - cw / 2, y - r - 3 - ch], [x + r + 5, y - ch / 2], [x - r - 5 - cw, y - ch / 2]];
      // 法域的主要法规在点很密时多找几处（斜上 / 斜下、再远一两档），离点不超过约 2.5 行或 50px，仍看得出是谁的名字
      if (wide) {
        spots.push([x + r + 3, y - r - ch], [x + r + 3, y + r], [x - r - 3 - cw, y - r - ch], [x - r - 3 - cw, y + r],
          [x - cw / 2, y + r + 5 + ch], [x - cw / 2, y - r - 5 - 2 * ch], [x + r + 16, y - ch / 2], [x - r - 16 - cw, y - ch / 2],
          [x + r + 3, y - r - 2 * ch - 4], [x + r + 3, y + r + ch + 4], [x - r - 3 - cw, y - r - 2 * ch - 4], [x - r - 3 - cw, y + r + ch + 4],
          [x + r + 48, y - ch / 2], [x - r - 48 - cw, y - ch / 2]);
        for (const dy of [-0.8, 0.8, -1.4, 1.4]) for (const dx of [5, 30, 48]) spots.push([x + r + dx, y - ch / 2 + dy * ch], [x - r - dx - cw, y - ch / 2 + dy * ch]);
      }
      // 名字不出画面：贴边的点名字往里挪（2026-12-13；GR1220 起四边留 6px）
      for (const s of spots) { s[0] = clamp(s[0], M, Math.max(M, w - cw - M)); s[1] = clamp(s[1], M, Math.max(M, hh - ch - M)); }
      // 依次试，都被占了就不显示；选中 / 搜索悬停的名字一定显示：先找不压界面元素的位置，实在没有才用第一个
      let ok = null, soft = null;
      for (const [lx, ly] of spots) {
        const onUi = hitIn(blk, lx, ly, cw, ch, false, i);
        if (!onUi && !hitIn(placed, lx, ly, cw, ch, wide)) { ok = [lx, ly]; break; }
        if (force && !onUi && !soft) soft = [lx, ly];
      }
      if (!ok && force) ok = soft || spots[0];
      if (!ok) return;
      const [lx, ly] = ok;
      placed.push([lx - 2, ly - 1, lx + cw + 2, ly + ch + 1]);
      want.set(i, { x: Math.round(lx), y: Math.round(ly), cls, text });
      total++;
    };
    // 法域名字（可点击）：「中国 · 38 部」，回放时部数跟着年份变；在法域归属点旁边找不挡别人的位置，上一帧的相对位置先试
    const regBoxes = [];
    const placeRegions = (only) => {
      for (const r of REGS) {
        if (only && !only(r)) continue;
        const el = regEl[r], i = regHub[r];
        if (!el) continue;
        if (i < 0 || vis[i] < 0.5 || proj[i * 3 + 2] < 0) { el.classList.remove('on'); continue; }
        let lawsOn = regLaws[r].length;
        if (S.replay.active) { lawsOn = 0; for (const j of regLaws[r]) if (visT[j]) lawsOn++; }
        const txt = `<b>${esc(N[i].label)}</b> · ${lawsOn} 部`;
        if (el._txt !== txt) { el.innerHTML = txt; el._txt = txt; el.setAttribute('aria-label', `飞到${N[i].label}（${lawsOn} 部法规）`); el._w = 0; }
        const ew = el._w || (el._w = el.offsetWidth || 80), eh = 22, x0 = proj[i * 3], y0 = proj[i * 3 + 1], rr = pxRadius(i);
        const rel = el._rel;
        const spots = [...(rel ? [[x0 + rel[0], y0 + rel[1]]] : []), [x0 + rr + 6, y0 - eh / 2], [x0 - rr - 6 - ew, y0 - eh / 2], [x0 - ew / 2, y0 - rr - 4 - eh], [x0 - ew / 2, y0 + rr + 4],
          [x0 + rr + 4, y0 - eh - 2], [x0 + rr + 4, y0 + 2], [x0 - rr - 4 - ew, y0 - eh - 2], [x0 - rr - 4 - ew, y0 + 2],
          [x0 + rr + 18, y0 - eh / 2], [x0 - rr - 18 - ew, y0 - eh / 2],
          [x0 - ew / 2, y0 - rr - 8 - 2 * eh], [x0 - ew / 2, y0 + rr + 8 + eh], [x0 + rr + 34, y0 - eh / 2], [x0 - rr - 34 - ew, y0 - eh / 2],
          [x0 + rr + 6, y0 - 2 * eh - 4], [x0 + rr + 6, y0 + eh + 4], [x0 - rr - 6 - ew, y0 - 2 * eh - 4], [x0 - rr - 6 - ew, y0 + eh + 4],
          [x0 + rr + 56, y0 - eh / 2], [x0 - rr - 56 - ew, y0 - eh / 2], [x0 - ew / 2, y0 - rr - 12 - 3 * eh], [x0 - ew / 2, y0 + rr + 12 + 2 * eh]];
        let ok = null;
        for (const [lx, ly] of spots) {
          if (lx < M || ly < M || lx + ew > w - M || ly + eh > hh - M) continue;
          if (hitIn(blk, lx, ly, ew, eh, false) || hitIn(placed, lx, ly, ew, eh, fr0 === r)) continue;
          ok = [lx, ly]; break;
        }
        if (!ok) { el.classList.remove('on'); el.classList.add('gone'); el._rel = null; continue; }
        el.classList.remove('gone'); el._rel = [ok[0] - x0, ok[1] - y0];
        const tr = `translate(${Math.round(ok[0])}px, ${Math.round(ok[1])}px)`;
        if (el._tr !== tr) { el.style.transform = tr; el._tr = tr; }
        el.classList.add('on');
        el.classList.toggle('cur', fr0 === r);
        el.classList.toggle('dim', !!fr0 && fr0 !== r);
        const bx = [ok[0] - 2, ok[1] - 1, ok[0] + ew + 2, ok[1] + eh + 1];
        placed.push(bx); regBoxes.push(bx);
      }
    };
    if (f < 0 && fr0) { for (const i of regMain(fr0)) tryPlace(i, 'law', false, true, true); placeRegions((r) => r === fr0); placeRegions((r) => r !== fr0); }
    if (f < 0) {
      if (!fr0) placeRegions();
      let c = 0;
      for (const i of prioOrder) {
        if (c >= 3) break;
        if (N[i].type !== 'law' || vis[i] < 0.5 || (fr0 && !regKeep[fr0][i])) continue;
        if (!want.has(i)) tryPlace(i, 'law');
        if (want.has(i)) c++;
      }
    }
    // 1) 焦点和邻居（法域归属点的名字由法域名字胶囊代替）
    if (f >= 0) {
      tryPlace(f, 'sel', true);
      const nb = [...focusSet].filter((i) => i !== f).sort((a, b) => prio[a] - prio[b]);
      for (const i of nb.slice(0, 40)) { if (N[i].type === 'hub' && N[i].hub === 'region') continue; tryPlace(i, N[i].type === 'law' ? 'law' : N[i].type === 'hub' ? 'hub' : '', false, true); }
    }
    if (S.pinnedHover >= 0 && !(f === S.pinnedHover)) tryPlace(S.pinnedHover, 'sel', true);
    if (f >= 0) placeRegions();   // 有焦点时先放焦点和邻居的名字，再放法域名字
    // 2) 常规：大类别点、法规核心、拉近时附近的点
    const dimMode = f >= 0;
    // 已经显示的名字优先保住位置，减少转动时名字来回跳
    const order2 = [...prioOrder.filter((i) => labelOn.has(i)), ...prioOrder.filter((i) => !labelOn.has(i))];
    for (const i of order2) {
      if (total >= budget) break;
      if (want.has(i) || vis[i] < 0.5) continue;
      const n = N[i];
      if (n.type === 'hub' && n.hub === 'region') continue;
      if (dimMode && !focusSet.has(i) && !(n.type === 'hub' && n.hub === 'newsgroup')) continue;
      if (!dimMode && fr0 && !regKeep[fr0][i] && !(n.type === 'hub' && n.hub === 'newsgroup')) continue;   // 飞到法域时只标这个法域的名字
      if (n.type === 'hub') {
        const major = n.hub === 'newsgroup' || n.hub === 'topic';
        if (!major && pxRadius(i) < 7) continue;
        tryPlace(i, 'hub' + (n.hub === 'newsgroup' ? ' major' : '') + (dimMode && !focusSet.has(i) ? ' dim' : ''));
      } else if (n.type === 'law') {
        if (lawCount >= lawBudget) continue;
        lawCount++; tryPlace(i, 'law');
      } else {
        if (pxRadius(i) < 6.5 && n.glow !== 'headline') continue; // 拉近到足够大才显示名字（今日头条除外）
        tryPlace(i, '');
      }
    }
    // 应用
    for (const [i, el] of labelOn) {
      if (want.has(i)) continue;
      el.classList.remove('on'); labelOn.delete(i);
      const ii = i;
      el._release = setTimeout(() => { el._node = -1; el._text = el._cls = el._tr = null; el.textContent = ''; labelPool.push(el); }, 170);
      el._node = ii;
      el._fading = true;
    }
    for (const [i, L] of want) {
      let el = labelOn.get(i);
      if (!el) {
        el = getLabel(); clearTimeout(el._release); el._fading = false; el.classList.remove('gone');
        labelOn.set(i, el);
        el.className = 'ag-label';
        requestAnimationFrame(() => el.classList.add('on'));
      }
      if (el._text !== L.text || el._cls !== L.cls) {
        el._text = L.text; el._cls = L.cls;
        el.className = 'ag-label on ' + L.cls;
        el.innerHTML = esc(L.text).replace('（已失效）', '<span class="lapsed">（已失效）</span>');
      }
      const tr = `translate(${L.x}px, ${L.y}px)`;
      if (el._tr !== tr) { el.style.transform = tr; el._tr = tr; }
    }
    // 正在淡出的名字跟着点走
    // 淡出中的名字一旦碰到留下的名字、法域名字、界面元素（或别的淡出名字），立刻隐藏，不出现叠字
    const keep = [...blk, ...regBoxes, ...placed.slice(0, polScr.on ? 2 : 0), ...[...want.values()].map((L) => [L.x - 1, L.y, L.x + textW(L.text, L.cls) + 1, L.y + labelH(L.cls)])];
    for (const el of labelLayer.children) {
      if (!el._fading || el._node == null || el._node < 0) continue;
      const i = el._node; if (proj[i * 3 + 2] < 0) { el.classList.add('gone'); continue; }
      const tw = el._text ? textW(el._text, el._cls || '') : (el.offsetWidth || 40), th = labelH(el._cls || '');
      const x = Math.round(proj[i * 3] - tw / 2), y = Math.round(proj[i * 3 + 1] + pxRadius(i) + 3);
      el.style.transform = `translate(${x}px, ${y}px)`;
      if (x < M || y < M || x + tw > w - M || y + th > hh - M || keep.some((p) => p.own !== i && x < p[2] && x + tw > p[0] && y < p[3] && y + th > p[1])) el.classList.add('gone');
      else keep.push([x, y, x + tw, y + th]);
    }
  }
  function labelText(n, focused) {
    if (n.type === 'law') return (n.label.length > 16 ? n.label.slice(0, 15) + '…' : n.label) + (n.lapsed ? '（已失效）' : '');
    if (n.type === 'hub') {
      // 数据星云：「治理与监管 · 58 条」（当前显示的条数，跟着近 7 / 30 天和回放变）
      const nb = nebOfHub.get(n.i);
      if (nb) { let c = 0; for (const i of nb.members) if (visT[i]) c++; return `${n.label} · ${c} 条`; }
      return n.label;
    }
    return shortName(n, focused ? 16 : 12);
  }

  /* ---------------- 4.19 每帧更新 GPU 数据 ---------------- */
  function writeNodes(dt, introK) {
    let any = false;
    for (let i = 0; i < NC; i++) {
      // 可见性：出现 300ms、隐藏 260ms，均为平滑曲线
      const vt = visT[i];
      if (vis[i] !== vt) {
        const nv = approach(vis[i], vt, dt, vt > vis[i] ? 0.12 : 0.09);
        if (S.replay.active && vt > vis[i] && vis[i] < 0.05) born[i] = 1;
        vis[i] = Math.abs(nv - vt) < 0.004 ? vt : nv; any = true;
      }
      const et = emphT[i] * (S.pinnedHover >= 0 ? (i === S.pinnedHover ? 1 : 0.7) : 1);
      if (emph[i] !== et) {
        const ne = approach(emph[i], et, dt, et > emph[i] ? 0.06 : 0.08); // 亮起 ~180ms，退后 ~240ms
        emph[i] = Math.abs(ne - et) < 0.003 ? et : ne; any = true;
      }
      if (born[i] > 0) { born[i] = Math.max(0, born[i] - dt / 0.9); any = true; }
      const n = N[i];
      const isSel = i === S.selected, isHov = i === S.hover || i === S.pinnedHover;
      let a = vis[i] * emph[i] * (n.type === 'law' && n.lapsed ? 0.55 : 1) * introK * topicFade[i];
      if (n.shell === 2 && n.type !== 'hub' && emphT[i] >= 1 && S.hover < 0 && S.selected < 0) a *= 0.72; // 星云更轻
      const c = n.i * 3, k = n.i * 4;
      const boost = isSel || isHov ? 0.22 : 0;
      colArr[k] = Math.min(1, nodeRgb[c] + boost * 0.4); colArr[k + 1] = Math.min(1, nodeRgb[c + 1] + boost * 0.4); colArr[k + 2] = Math.min(1, nodeRgb[c + 2] + boost * 0.4);
      colArr[k + 3] = a;
      const grow = 0.35 + 0.65 * smooth(clamp(vis[i], 0, 1));
      sizeArr[i] = size[i] * starK[i] * grow * (isSel ? 1.35 : isHov ? 1.2 : 1) * (1 + born[i] * 0.6);
      kindArr[k + 3] = born[i] + (isSel ? 0.25 : 0);
    }
    aCol.needsUpdate = true; aSize.needsUpdate = true; aKind.needsUpdate = true;
    return any;
  }
  function writePositions(t, introS) {
    let moving = false;
    if (relayout.t0 >= 0) {
      const p = clamp((t - relayout.t0) / relayout.dur, 0, 1), e = EASE(p);
      for (let k = 0; k < NC * 3; k++) pos[k] = posFrom[k] + (posTo[k] - posFrom[k]) * e;
      if (p >= 1) relayout.t0 = -1;
      moving = true;
    }
    if (introS !== 1) {
      for (let k = 0; k < NC * 3; k++) renderPos[k] = pos[k] * introS;
    } else if (moving || introWas !== 1) renderPos.set(pos);
    // 舒展刚结束的这一帧也要把坐标传给 GPU（2026-12-14 修）：原来只在 introS ≠ 1 时传；舒展期间一帧都没画上
    // （首帧慢于 1.35 秒、窗格被节流）时，GPU 里的点一直停在 0.42 倍收拢的位置，名字却在正常位置
    const upd = moving || introS !== 1 || introWas !== 1 || aPos._dirty;
    introWas = introS;
    aPos._dirty = false;
    if (upd) aPos.needsUpdate = true;
    const A = iA.array, B = iB.array;
    if (upd) {
      for (const e of E) {
        A[e.j * 3] = renderPos[e.si * 3]; A[e.j * 3 + 1] = renderPos[e.si * 3 + 1]; A[e.j * 3 + 2] = renderPos[e.si * 3 + 2];
        B[e.j * 3] = renderPos[e.ti * 3]; B[e.j * 3 + 1] = renderPos[e.ti * 3 + 1]; B[e.j * 3 + 2] = renderPos[e.ti * 3 + 2];
      }
      iA.needsUpdate = true; iB.needsUpdate = true;
    }
    return moving || introS !== 1;
  }
  let introWas = 0;
  function writeEdges(dt, introK) {
    const C = iCol.array, Pp = iP.array;
    const f = S.hover >= 0 ? S.hover : S.selected;
    const lawFocus = f >= 0 && N[f].type === 'law';
    const q = S.quality;
    for (const e of E) {
      const j = e.j;
      const v = Math.min(vis[e.si], vis[e.ti]);
      eVis[j] = v;
      const et = eEmphT[j];
      if (eEmph[j] !== et) eEmph[j] = approach(eEmph[j], et, dt, et > eEmph[j] ? 0.06 : 0.08);
      const b = edgeBase[j];
      let rgb = b.rgb, a = b.a, w = b.w, flow = q >= 1 ? 0 : b.flow;
      const focused = f >= 0 && et >= 1;
      if (focused) {
        if (e.rel && lawFocus) { rgb = rgbCache.rel[e.type]; a = 0.5; w = 1.7; flow = e.directed ? 1 : 0; }
        else if (e.type === 'belong') { a = 0.38; w = 1.0; }
        else { const o = N[other(e, f)]; rgb = rgbCache.group[o.group]; a = 0.7; w = 1.3; flow = 0; }
        if (q >= 2) flow = 0;
      } else if (f >= 0) { flow = 0; }
      if (e.ai) { flow = 0; }
      const k = j * 4;
      C[k] = rgb[0]; C[k + 1] = rgb[1]; C[k + 2] = rgb[2];
      C[k + 3] = a * v * eEmph[j] * introK;
      // 回放：线从旧点画向新点
      let draw = 1;
      if (S.replay.active) {
        const tMax = Math.max(tNode[e.si], tNode[e.ti]);
        const pr = clamp((S.replay.y - tMax) / 0.32, 0, 1);
        draw = pr <= 0 ? 0 : (tNode[e.si] > tNode[e.ti] ? -pr : pr);
      }
      Pp[k] = w; Pp[k + 1] = e.ai ? 1 : 0; Pp[k + 2] = flow; Pp[k + 3] = draw;
    }
    iCol.needsUpdate = true; iP.needsUpdate = true;
  }
  // 点按深度从远到近排序（不写深度缓冲，叠加顺序要对）
  const depth = new Float32Array(NC);
  let sortIdx = [...Array(NC).keys()];
  function sortPoints() {
    const m = camera.matrixWorldInverse.elements;
    let k = 0;
    for (let i = 0; i < NC; i++) {
      if (colArr[i * 4 + 3] < 0.004) continue;
      const x = renderPos[i * 3], y = renderPos[i * 3 + 1], z = renderPos[i * 3 + 2];
      depth[i] = m[2] * x + m[6] * y + m[10] * z + m[14];
      sortIdx[k++] = i;
    }
    const arr = sortIdx.slice(0, k).sort((a, b) => depth[a] - depth[b]);
    for (let i = 0; i < k; i++) order[i] = arr[i];
    aIndex.needsUpdate = true;
    nGeo.setDrawRange(0, k);
  }
  // 拥挤系数（2026-12-14 GC1214「中间不过曝」）：用这一帧的画面坐标（CSS px）分格子数邻居，350 个点约 0.1 ms。
  // 权重随距离平滑减到 0，转动时系数连续变化、不闪
  const denW = new Float32Array(NC), gNext = new Int32Array(NC);
  let gHead = new Int32Array(0);
  function density() {
    const w = stage.clientWidth, hh = stage.clientHeight, C = DENSITY.rMax;
    const gw = Math.ceil(w / C) + 3, gh = Math.ceil(hh / C) + 3;
    if (gHead.length < gw * gh) gHead = new Int32Array(gw * gh);
    gHead.fill(-1, 0, gw * gh);
    for (let i = 0; i < NC; i++) {
      const a = colArr[i * 4 + 3], x = proj[i * 3], y = proj[i * 3 + 1];
      if (a < 0.03 || proj[i * 3 + 2] <= 0 || x < -C || y < -C || x > w + C || y > hh + C) { denW[i] = 0; continue; }
      const n = N[i];
      denW[i] = a * (n.type === 'law' ? DENSITY.wLaw : n.type === 'hub' ? DENSITY.wHub : DENSITY.wOther);
      const c = (Math.floor(y / C) + 1) * gw + Math.floor(x / C) + 1;
      gNext[i] = gHead[c]; gHead[c] = i;
    }
    for (let i = 0; i < NC; i++) {
      if (!denW[i]) { denArr[i] = 1; continue; }
      const x = proj[i * 3], y = proj[i * 3 + 1], R = clamp(pxRadius(i) * 3 + 14, DENSITY.rMin, DENSITY.rMax), R2 = R * R, iR = 1 / R;
      const cx = Math.floor(x / C) + 1, cy = Math.floor(y / C) + 1;
      let s = 0;
      for (let gy = cy - 1; gy <= cy + 1; gy++) for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let j = gHead[gy * gw + gx]; j >= 0; j = gNext[j]) {
          const dx = proj[j * 3] - x, dy = proj[j * 3 + 1] - y, d2 = dx * dx + dy * dy;
          if (d2 < R2 && j !== i) { const u = 1 - Math.sqrt(d2) * iR; s += denW[j] * u * u; }
        }
      }
      denArr[i] = 1 / (1 + DENSITY.k * s);
    }
    aDen.needsUpdate = true;
  }

  /* ---------------- 4.20 主循环 ---------------- */
  // 星辰大海每帧（2026-12-20 GR1220）：北极星位置 → 星轨圆心；星系投影 → 星轨在星系里变淡；地平线随俯仰轻微移动；星门光晕；数据星云。
  // 降级（交付包 §15.8、§17.4；SKY1222）：1 级关星轨和星海波光，2 级再停星云飘动、关银河和星星；北极星、底色、星海光带、星云雾、行星始终保留。
  // 系统开了「减少动态」：波光、星轨转动、星云飘动停住；流星、星星、北极星闪耀照常（SKY1222）
  const _v = new Vector3(), UP = new Vector3(0, 1, 0), gateV = new Vector3(), gateT = new Vector3(), gateFace = new Quaternion();
  let curIntroS = 1;
  // 流星群：隔 5–10 秒一群，每群 3–5 颗，同一个方向，前后错开、远近长短亮度不同，从画面一侧进、另一侧出，横穿整个图谱。
  // 进场、选中内容时不放；系统开「减少动态」、降画质时也放（同地球仪自转的规矩）
  let met = null, metN = 0, nextMet = performance.now() + 2500;
  function stepMeteor(t, W, H, dpr, off) {
    const U = bgUni.uMet.value;
    const clear = () => { met = null; bgUni.uMetN.value = 0; U.fill(0); };
    if (off) { clear(); nextMet = Math.max(nextMet, t + 1200); return; }
    if (!met && t > nextMet) {
      const r = (k) => h01('met' + k + metN), left = r('s') < 0.55, n = 3 + Math.floor(r('n') * 3); metN++;
      const an = Math.atan2((0.26 + 0.22 * r('a')) * H, W), dir = [(left ? 1 : -1) * Math.cos(an), -Math.sin(an)];
      met = { t0: t, dir, end: 0, list: [] };
      for (let k = 0; k < n; k++) {
        const q = (c) => h01('ms' + c + metN + '-' + k), ms = lerp(SEA.meteorMs[0], SEA.meteorMs[1], q('m')), at = k ? k * (260 + 220 * q('d')) : 0;
        // 从画面一侧外面进、另一侧出，横穿整个图谱；高低错开，第一颗最亮
        const back = 0.03 + 0.10 * q('x');
        met.list.push({ at, ms, x: left ? -back : 1 + back, y: 1.02 - 0.085 * ((k * 2) % 5) - 0.05 * q('y'), run: 1.30 * W / dpr, len: 150 + 150 * q('t'), a: k ? 0.6 + 0.5 * q('b') : 1.15 });
        met.end = Math.max(met.end, at + ms);
      }
    }
    if (!met) return;
    const e = t - met.t0;
    if (e >= met.end) { clear(); nextMet = t + lerp(SEA.meteorEvery[0], SEA.meteorEvery[1], h01('mw' + metN)); return; }
    met.list.forEach((m, k) => {
      const p = (e - m.at) / m.ms, go = m.run * p;
      if (p <= 0 || p >= 1) { U[k * 4 + 3] = 0; return; }
      U.set([m.x * W + met.dir[0] * go * dpr, m.y * H + met.dir[1] * go * dpr, m.len * Math.min(1, 0.25 + p * 2), m.a * Math.min(1, p * 12, (1 - p) * 6)], k * 4);
    });
    bgUni.uMetN.value = met.list.length; bgUni.uMetD.value = met.dir;
  }
  function stepLook(t, G) {
    const [W, H] = bgUni.uRes.value, dpr = bgUni.uDpr.value, rm = still();
    const fa = SEA.fogA, fb = SEA.fogB;
    bgUni.uFogA.value = [fa[0] * W, fa[1] * H, fa[2] * H, fa[3]];
    bgUni.uFogB.value = [fb[0] * W, fb[1] * H, fb[2] * H, fb[3]];
    const tt = (t / 1000) % 3600;   // 星星、北极星、黑洞、星海起伏在「减少动态」下也动（SKY1222）；星轨转动、波光、星云飘动仍停
    bgUni.uTime.value = tt;
    plUni.uAlpha.value = G.on ? G.land : 1; plUni.uDpr.value = dpr;
    const cw = stage.clientWidth, ch = stage.clientHeight;
    if (!cw || !ch) { polScr.on = false; return; }
    // 北极星：画布右上角；打开详情面板时平滑左移到面板左边，不被挡住
    const rightEdge = panelOpen() ? cw - 364 : cw;
    const tx = Math.round(rightEdge - Math.max(SEA.polarisRight[0], cw * SEA.polarisRight[1])), ty = Math.round(Math.max(SEA.polarisTop[0], ch * SEA.polarisTop[1]));
    polScr.x = polScr.on && Math.abs(polScr.x - tx) > 0.5 ? polScr.x + (tx - polScr.x) * 0.16 : tx; polScr.y = ty;
    polScr.on = true;
    poUni.uNdc.value = [polScr.x / cw * 2 - 1, 1 - polScr.y / ch * 2];
    bgUni.uPole.value = [polScr.x / cw * W, (1 - polScr.y / ch) * H, 1];
    _v.set(cam.tx, cam.ty, cam.tz).project(camera);
    const gx = (_v.x * 0.5 + 0.5) * W, gy = (_v.y * 0.5 + 0.5) * H;
    const rr = (sceneR * nUni.uProj.value) / Math.max(1, cam.dist * gateDist);
    bgUni.uGal.value = [gx, gy, rr * 0.95, rr * 0.5];
    bgUni.uTrailRot.value = rm ? 0 : ((t / 600000) % 1) * Math.PI * 2;    // 星轨 10 分钟一圈
    bgUni.uTrail.value = S.quality >= 1 ? 0 : SEA.trails * (G.on ? G.land : 1) * (S.selected >= 0 ? 0.6 : 1);
    bgUni.uShimmer.value = S.quality >= 1 || rm ? 0 : 1;
    // 银河、星星（SKY1222）：选中内容时调暗；降到 2 级时关掉
    const sky = (G.on ? G.land : 1) * (S.selected >= 0 ? 0.6 : 1) * (S.quality >= 2 ? 0 : 1);
    bgUni.uMilky.value = SEA.milky * sky; bgUni.uStars.value = SEA.stars * sky; bgUni.uTwk.value = 1;
    plUni.uTime.value = tt;
    stepMeteor(t, W, H, dpr, G.on || S.selected >= 0);
    bgUni.uSea.value = G.on ? 0.25 + 0.75 * G.land : 1;
    bgUni.uHorizon.value = (SEA.horizon + clamp((0.36 - cam.pitch) * 0.12, -0.06, 0.08)) * H;
    bgUni.uWarp.value = G.on ? G.warp : 0;
    if (G.on && G.morph < 1) {
      const D = cam.dist * gateDist, s0 = 0.30 * FOV_T * D / gateR, sc = lerp(s0 * (0.82 + 0.18 * G.fade), 1, G.morph);
      bgUni.uGate.value = [gx, gy, gateR * sc * nUni.uProj.value / D, G.fade * Math.pow(1 - G.morph, 2)];
    } else bgUni.uGate.value = [0, 0, 0, 0];
    poUni.uTime.value = tt; poUni.uDpr.value = dpr;
    poUni.uAlpha.value = (G.on ? 0.35 + 0.65 * G.fade : 1) * (S.selected >= 0 ? 0.75 : 1);
    // 数据星云：中心跟着点走（开场、类型筛选时外层收拢都跟上），亮度跟着类别是否显示、聚焦时调暗、星门落地
    const land = G.on ? G.land : 1, f = S.hover >= 0 ? S.hover : S.selected, fr = S.region || S.regFly;
    nbUni.uTime.value = tt; nbUni.uDrift.value = S.quality >= 2 || rm ? 0 : 1;
    nebs.forEach((nb, k) => {
      const c = nebCenter(nb, renderPos);
      nbA.array.set([c[0], c[1], c[2], nebR[k] * curIntroS], k * 4);
      let b = nebBase[k] * 2.3 * land * vis[nb.i];
      if (fr) b *= regKeep[fr][nb.i] ? 0.7 : 0.25; else if (f >= 0) b *= 0.55;
      nbS.array[k * 2 + 1] = b;
    });
    nbA.needsUpdate = true; nbS.needsUpdate = true;
  }
  // 装饰行星是屏幕固定的，话题小星球在 3D 里跟着转 / 飞。两者在屏幕上挤到一起时，把装饰行星往外推开一点
  // （平滑移过去，最多 64px，仍留在画布安全区里）；推了还挤就先淡出，分开后慢慢回到原位（交付包 §17.7）
  // 北极星本体和它的名字在画面上的范围（CSS px）
  function polBoxes() {
    const pw = 96, LH = 18, px = Math.round(polScr.x + 15), py = Math.round(polScr.y - LH / 2);
    return [[polScr.x - 16, polScr.y - 16, polScr.x + 16, polScr.y + 16], [px - 2, py, px + pw, py + LH]];
  }
  // 话题小星球拉近后的大小上限（GR1220b）：按不近于 plD 的距离算屏幕大小。
  // plD 取「全景距离 ÷ 1.3」和「全景时它可能离镜头最近的距离」中小的那个，所以全景转动时大小一点不变，2 倍飞入、筛选和手动放大时最多约 1.3 倍
  function stepPlCap() {
    let rho = 0;
    for (const pl of topicPl) { const i = pl.i * 3; rho = Math.max(rho, Math.hypot(posTo[i] - homeT[0], posTo[i + 1] - homeT[1], posTo[i + 2] - homeT[2])); }
    plD = Math.max(1, Math.min(homeDist / SEA.topicCap, homeDist - rho));
    nUni.uPlD.value = plD;
  }
  // 话题小星球碰到北极星（本体或名字，离得不到 6px）时淡出，分开后淡回；北极星不动（GR1220b，做法同 nudgeDeco 的淡出）
  function topicPolaris(t) {
    const dt = clamp((t - (tfT || t)) / 1000, 0, 0.05); tfT = t;
    const pb = polScr.on ? polBoxes() : null;
    let moving = false;
    for (const pl of topicPl) {
      const i = pl.i;
      let at = 1;
      if (pb && vis[i] > 0.05 && proj[i * 3 + 2] > 0) {
        const b = topicBox(i, SEA.polGap);
        if (pb.some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1])) at = 0;
      }
      const a0 = topicFade[i]; let a1 = a0 + (at - a0) * Math.min(1, dt * 6);
      if (Math.abs(a1 - at) < 0.002) a1 = at;
      if (a1 !== a0) { topicFade[i] = a1; moving = true; }
    }
    if (moving) markDirty();
  }
  function nudgeDeco(t) {
    const dt = clamp((t - (decoT || t)) / 1000, 0, 0.05); decoT = t;
    const w = stage.clientWidth || 1000, hh = stage.clientHeight || 520, A = plGeo.attributes.aP.array, k = Math.min(1, dt * 5);
    const T = [];
    for (const pl of topicPl) {
      const i = pl.i; if (vis[i] < 0.5 || colArr[i * 4 + 3] < 0.05 || proj[i * 3 + 2] < 0) continue;
      T.push([proj[i * 3], proj[i * 3 + 1], pxRadius(i) * (pl.laws >= 9 ? 2 : 1.1)]);
    }
    let changed = false;
    for (let j = 0; j < ND; j++) {
      const q = planetAt[j], bx = q[0] * w, by = q[1] * hh, [hx, hy] = decoHalf(q[2], q[3]);
      let ox = 0, oy = 0;
      for (let it = 0; it < 3; it++) for (const [tx, ty, tr] of T) {
        const dx = bx + ox - tx, dy = by + oy - ty, nx = hx + tr + 6 - Math.abs(dx), ny = hy + tr + 6 - Math.abs(dy);
        if (nx > 0 && ny > 0) { if (nx < ny) ox += (dx >= 0 ? 1 : -1) * nx; else oy += (dy >= 0 ? 1 : -1) * ny; }
      }
      const m = Math.hypot(ox, oy); if (m > 64) { ox *= 64 / m; oy *= 64 / m; }
      ox = clamp(bx + ox, hx + 12, w - hx - 12) - bx; oy = clamp(by + oy, hy + 12, hh - hy - 12) - by;
      const crowd = T.some(([tx, ty, tr]) => Math.abs(bx + ox - tx) < hx + tr + 2 && Math.abs(by + oy - ty) < hy + tr + 2);
      const a0 = plA.array[j], at = crowd ? 0 : 1; let a1 = a0 + (at - a0) * Math.min(1, dt * 6);
      if (Math.abs(a1 - at) < 0.002) a1 = at;
      if (a1 !== a0) { plA.array[j] = a1; plA.needsUpdate = true; }
      const nx = decoOff[j * 2] + (ox - decoOff[j * 2]) * k, ny = decoOff[j * 2 + 1] + (oy - decoOff[j * 2 + 1]) * k;
      if (Math.abs(nx - decoOff[j * 2]) + Math.abs(ny - decoOff[j * 2 + 1]) > 0.01) changed = true;
      decoOff[j * 2] = nx; decoOff[j * 2 + 1] = ny;
      const ax = (bx + nx) / w, ay = (by + ny) / hh;
      if (Math.abs(A[j * 4] - ax) > 1e-6 || Math.abs(A[j * 4 + 1] - ay) > 1e-6) { A[j * 4] = ax; A[j * 4 + 1] = ay; changed = true; }
    }
    if (changed) plGeo.attributes.aP.needsUpdate = true;
  }
  const now = () => performance.now();
  // 扫描光：约每 8–12 秒一道很淡的光扫过星云
  let scan = null, nextScan = performance.now() + 5000, scanN = 0;
  function stepScan(t) {
    const MP = MOTION;
    if (!MP.scanMs || !started) { nUni.uScanA.value = 0; scan = null; return; }
    if (!scan && t > nextScan) {
      const a = h01('scan' + scanN++) * Math.PI * 2, d = [Math.cos(a), 0.32, Math.sin(a)], L = Math.hypot(...d);
      scan = { t0: t, d: d.map((x) => x / L), R: sceneR * 1.08 };
    }
    if (!scan) { nUni.uScanA.value = 0; return; }
    const p = (t - scan.t0) / MP.scanMs;
    if (p >= 1) { scan = null; nUni.uScanA.value = 0; nextScan = t + MP.scanEvery[0] + h01('n' + scanN) * (MP.scanEvery[1] - MP.scanEvery[0]); return; }
    nUni.uScan.value = [scan.d[0], scan.d[1], scan.d[2], lerp(-scan.R, scan.R, p)];
    nUni.uScanA.value = MP.scanAmp * Math.sin(Math.PI * p) * (S.selected >= 0 ? 0.4 : 1);
  }
  let dirty = 2, started = false, introT0 = -1, visible = false, raf = 0, lastT = now(), destroyed = false;
  function markDirty(hard) { dirty = Math.max(dirty, hard ? 2 : 1); if (!raf && !lost && visible && !document.hidden && !destroyed) raf = requestAnimationFrame(frame); }
  // 帧率窗口与自动降级状态（判据见文件开头 DEGRADE）
  // n / gap / work：本窗口的帧数、帧间隔总和、图谱自己每帧 JS 时间总和（ms，不含 GPU 实测时等 GPU 的那段；?fps=1 显示的 ms/帧）
  // busy / busyN：主线程为每帧忙的时间总和与帧数（见 DEGRADE heavy）；prevBusy：上一帧的
  // low / ok：连续 heavy / 连续 ≥ okFps 累计的毫秒；auto：自动降了几级（只有这几级会自动升回）；lockQ：自动升级最高只到这一档
  const fps = { v: 60, t: now(), n: 0, gap: 0, work: 0, busy: 0, busyN: 0, prevBusy: 0, pause: false, cpu: 0, low: 0, ok: 0, auto: 0, lockQ: 0, upAt: -1e9,
    probe: false, gpu: -1, gpuAt: -1e9, state: '' };
  // 帧结束时发一条消息：它在这一帧的样式、绘制做完后才被处理，到那时为止都算主线程为这一帧忙
  const busyMc = typeof MessageChannel === 'function' ? new MessageChannel() : null;
  let busyT0 = 0;
  if (busyMc) busyMc.port1.onmessage = () => { if (!busyT0) return; const b = now() - busyT0; busyT0 = 0; fps.busy += b; fps.busyN++; fps.prevBusy = b; };
  let quietUntil = 0;
  const quiet = (ms) => { quietUntil = Math.max(quietUntil, now() + ms); };
  const px1 = new Uint8Array(4);
  function resetWindow() { fps.t = now(); fps.n = 0; fps.gap = 0; fps.work = 0; fps.busy = 0; fps.busyN = 0; fps.pause = false; }
  function applyQuality() {
    labelBudget = QUALITY[S.quality].labels;
    nUni.uGlow.value = PAL.halo * QUALITY[S.quality].glow; nUni.uTex.value = QUALITY[S.quality].tex;
    resize();
  }
  function evalWindow(t) {
    const n = fps.n, meanInt = fps.gap / Math.max(1, n), len = t - fps.t;
    fps.v = n ? 1000 / Math.max(1, meanInt) : 0;
    const cpuFrac = (fps.busyN ? fps.busy / fps.busyN : n ? fps.work / n : 0) / Math.max(1, meanInt);
    const D = DEGRADE;
    let st;
    if (!opt.autoDegrade) st = 'off';
    else if (n < 2 || t < quietUntil || document.hidden || !visible || !started || introT0 >= 0) st = 'skip';
    else if (fps.v < D.lowFps) {
      if (cpuFrac > D.cpuFrac && !fps.pause) st = 'heavy';
      else {
        const fresh = fps.gpu >= 0 && t - fps.gpuAt < D.gpuReuse;
        if (!fresh) { st = 'pending'; if (S.quality < 2) fps.probe = true; }
        else st = fps.gpu > D.gpuFrac * meanInt ? 'heavy' : fps.pause ? 'skip' : 'light';
      }
    } else st = fps.v >= D.okFps ? 'good' : 'ok';
    fps.state = st;
    if (st === 'heavy') {
      fps.low += len; fps.ok = 0;
      if (fps.low >= D.heavyMs && S.quality < 2) {
        if (t - fps.upAt < D.relapseMs) fps.lockQ = S.quality + 1;   // 升回后又带不动：停在低一级
        S.quality++; fps.auto++; fps.low = 0; fps.ok = 0; fps.gpu = -1;
        applyQuality();
      }
    } else if (st === 'good') {
      fps.low = 0; fps.ok += len;
      if (fps.ok >= D.okMs && fps.auto > 0 && S.quality > fps.lockQ) {
        S.quality--; fps.auto--; fps.ok = 0; fps.upAt = t; fps.gpu = -1;
        applyQuality();
      }
    } else if (st !== 'pending') { fps.low = 0; fps.ok = 0; }
    resetWindow();
  }
  // 页面正在滚动（含页面里其他可滚动区域）：这段时间的窗口不计入
  const onScroll = () => quiet(DEGRADE.scrollMs);
  document.addEventListener('scroll', onScroll, { passive: true, capture: true });
  function resize() {
    const w = stage.clientWidth, hh = stage.clientHeight;
    if (!w || !hh) return;
    quiet(DEGRADE.settleMs); blkAt = -1e9;
    const dpr = Math.min(window.devicePixelRatio || 1, QUALITY[S.quality].dpr);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh; camera.updateProjectionMatrix();
    const db = renderer.getDrawingBufferSize(new Vector3());
    nUni.uProj.value = db.y / (2 * FOV_T); nUni.uDpr.value = dpr;
    eUni.uRes.value = [db.x, db.y]; eUni.uDpr.value = dpr;
    bgUni.uRes.value = [db.x, db.y]; bgUni.uDpr.value = dpr;
    if (!S.full) homeDist = fitDist();
    markDirty(true);
  }
  const ro = new ResizeObserver(() => resize());
  ro.observe(stage);
  function frame() {
    raf = 0;
    if (destroyed) return;
    const t = now();
    const gap = t - lastT;
    const dt = Math.min(0.05, gap / 1000); lastT = t;
    // 帧率与自动降级（2026-12-14 GC1214：只在真带不动时降，能升回；见 DEGRADE）
    // 前面停了很久而上一帧自己没花那么久：是浏览器暂停了动画（遮挡、节流、主线程被别的事占住），这个窗口不算
    if (gap > DEGRADE.gapMs && fps.prevBusy < gap * 0.5) fps.pause = true;
    fps.n++; fps.gap += gap;
    if (t - fps.t > DEGRADE.win && (fps.n >= 2 || t - fps.t > DEGRADE.maxWin)) {
      evalWindow(t);
      if (opt.onStats) opt.onStats(stats());
    }
    // 开场：穿越星门（2026-12-27 起默认不放，见 opt.intro；2026-12-20 GR1220，交付包 §15；≤ 1.15 秒，只在第一次进入视野时放；系统开了「减少动态」不放，直接显示最终画面）
    let introS = 1, introK = 1;
    const G = { on: false, fade: 1, warp: 0, morph: 1, land: 1 };
    if (introT0 >= 0 || (!started && opt.intro && !still())) {
      const p = introT0 >= 0 ? clamp((t - introT0) / GATE_MS, 0, 1) : 0;
      G.on = true;
      G.fade = smooth(clamp(p / 0.16, 0, 1));                        // 0–0.18s 环门亮起
      G.warp = Math.sin(Math.PI * clamp((p - 0.14) / 0.56, 0, 1));    // 0.16–0.80s 跃迁光线（约 0.6s）
      G.morph = EASE(clamp((p - 0.28) / 0.57, 0, 1));                 // 0.32–0.98s 环门转平、扩成最外圈轨道环
      G.land = EASE(clamp((p - 0.48) / 0.52, 0, 1));                  // 0.55–1.15s 落进星系
      introK = G.land; introS = 0.55 + 0.45 * G.land;
      gateDist = lerp(1.28, 1, G.land);
      if (introT0 >= 0 && p >= 1) { introT0 = -1; G.on = false; gateDist = 1; introS = 1; introK = 1; }
      bgUni.uWarpPh.value += dt * 1.6;
    } else gateDist = 1;
    curIntroS = introS;
    const gating = G.on && G.land < 0.96;
    if (gating !== root.classList.contains('ag-gating')) root.classList.toggle('ag-gating', gating);
    if (resetAnim) {
      const p = clamp((t - resetAnim.t0) / 1000, 0, 1), e = EASE_FLY(p);
      cam.yaw = lerp(resetAnim.startYaw, resetAnim.targetYaw, e); cam.pitch = lerp(resetAnim.startPitch, 0.36, e);
      if (p >= 1) resetAnim = null;
    }
    const camMoving = stepCamera(dt, t) || !!resetAnim;
    const replaying = stepReplay(t);
    const moving = writePositions(t, introS);
    const nodesAnim = writeNodes(dt, introK);
    writeEdges(dt, introK);
    const flowOn = S.quality < 2;
    // ST1228：系统设了「减少动态」时，数据点这一层整个停住：星体时钟（卫星、光束、星团闪烁）和点的动画时钟（自转、动效标记的闪烁和光环）都不走
    if (!still()) { glyphT += dt; nodeT = t / 1000; }
    nUni.uTime.value = nodeT; nUni.uGT.value = glyphT;
    stepScan(t);
    // 雾：以镜头到目标的距离为基准
    const fn = cam.dist - sceneR * 0.35, ff = cam.dist + sceneR * 1.25;
    nUni.uFogNear.value = eUni.uFogNear.value = Math.max(1, fn); nUni.uFogFar.value = eUni.uFogFar.value = ff;
    for (const d of deco) {
      const MPd = MOTION;
      if (d.userData.dust) {
        // 背景星尘：反方向、更慢地转（相对画面），形成纵深；减少动画时跟着场景转、自己不动
        d.rotation.y += still() ? dt * spinRate : dt * (MPd.dustSpin ? spinRate * MPd.dustSpin[d.userData.dust === 'f' ? 0 : 1] + 0.004 : 0.004);
        d.material.uniforms.uFade.value = (S.hover >= 0 || S.selected >= 0 ? 0.5 : 1) * (G.on ? (0.55 + 0.45 * G.land) * (1 - 0.8 * G.warp) : 1);
        continue;
      }
      if (d.userData.ring != null) {
        if (!still()) for (const c of d.children) c.rotation.y += dt * Math.PI * 2 * MPd.ringSpin[d.userData.ring];   // 绕环自身的法线转
        let k = introK;
        if (d.userData.ring === 2 && G.on) {
          // 星门：最外圈轨道环先正对镜头、缩小成画面中央的发光环门，随后转平、扩回原位
          const D = cam.dist * gateDist, s0 = 0.30 * FOV_T * D / gateR;
          gateFace.setFromUnitVectors(UP, gateV.copy(camera.position).sub(gateT.set(cam.tx, cam.ty, cam.tz)).normalize());
          d.quaternion.copy(gateFace).slerp(d.userData.restQ, G.morph);
          d.position.set(cam.tx, cam.ty, cam.tz).multiplyScalar(1 - G.morph);
          d.scale.setScalar(lerp(s0 * (0.82 + 0.18 * G.fade), 1, G.morph));
          k = G.fade * (1 + 2.6 * (1 - G.morph));
        } else if (d.userData.ring === 2 && d.scale.x !== 1) { d.quaternion.copy(d.userData.restQ); d.position.set(0, 0, 0); d.scale.setScalar(1); }
        for (const m of d.userData.mats) m.opacity = (m.userData.o ?? (m.userData.o = m.opacity)) * (S.hover >= 0 || S.selected >= 0 ? 0.45 : 1) * k;
        continue;
      }
      d.material.opacity = (d.material.userData.o ?? (d.material.userData.o = d.material.opacity)) * (S.hover >= 0 || S.selected >= 0 ? 0.45 : 1) * introK;
    }
    dustTw.value = still() ? 0 : 0.45;
    bgDeco((S.hover >= 0 || S.selected >= 0 ? 0.45 : 1) * introK);
    stepLook(t, G);
    stepPlCap();
    project();
    nudgeDeco(t);
    topicPolaris(t);
    sortPoints();
    density();
    let stall = 0;
    if (fps.probe) {
      // GPU 实测：画完后读回 1 个像素，要等 GPU 把这一帧（和排队的）画完；只在帧率低、JS 又很轻时做，2 秒内最多一次
      fps.probe = false;
      const t1 = now();
      renderer.render(scene, camera);
      const t2 = now();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1);
      const t3 = now();
      fps.gpu = t3 - t1; fps.gpuAt = t3; stall = t3 - t2;
    } else renderer.render(scene, camera);
    if (S.hover >= 0) positionCard();
    updateLabels();
    const work = now() - t - stall;
    fps.work += work; fps.prevBusy = work;
    fps.cpu = fps.cpu * 0.95 + work * 0.05;
    if (busyMc) { busyT0 = t + stall; busyMc.port2.postMessage(0); }
    animating = camMoving || replaying || moving || nodesAnim || introT0 >= 0 || dirty > 0;
    dirty = Math.max(0, dirty - 1);
    // 流动光点在显示时才需要持续绘制
    const flowing = flowOn && edgeBase.some((b) => b.flow > 0) && !document.hidden;
    // 耗电：只在视野内、标签页可见时持续渲染；滚出视野或切到后台就停，回来时从停住的角度接着转（dt 上限 50ms，不跳）
    const spinning = opt.autoRotate;
    // !raf（2026-12-14 修）：这一帧里已经有人 markDirty() 排过下一帧（如自动降级调 resize()）时不再排第二个。
    // 原来会多出一条主循环、之后每帧都画两遍（降两级就是三遍），帧率读数也跟着虚高
    // 没人操作（idleMs）：停在这一帧，省显卡；镜头还在飞、开场、回放时不停
    dozing = t - lastUser > opt.idleMs && !flight && !resetAnim && !drag && !replaying && introT0 < 0;   // 不看 camMoving：自动转动也算在里面
    if (!raf && !dozing && visible && !document.hidden && (animating || flowing || spinning || S.full)) raf = requestAnimationFrame(frame);
  }
  let lastUser = now(), dozing = false;
  const WAKE = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'touchstart', 'focus'];
  function wake() { lastUser = now(); if (dozing) { dozing = false; lastT = now(); quiet(DEGRADE.backMs); resetWindow(); markDirty(); } }
  for (const n of WAKE) window.addEventListener(n, wake, { passive: true, capture: true });
  let animating = true;

  // 进入视野：开始渲染；第一次进入时播放舒展
  const io = new IntersectionObserver((ents) => {
    for (const en of ents) {
      visible = en.isIntersecting;
      if (!visible && raf) { cancelAnimationFrame(raf); raf = 0; }
      if (visible) {
        if (!started && en.intersectionRatio >= 0.2) { started = true; introT0 = opt.intro && !still() ? now() : -1; lastInteract = now() - 2000; }
        lastT = now(); quiet(DEGRADE.backMs); resetWindow(); markDirty(true);
      }
    }
  }, { threshold: [0, 0.2, 0.5] });
  io.observe(stage);
  document.addEventListener('visibilitychange', onVis);
  // 切回来：上一个窗口作废，backMs 内的窗口不计入（刚切回来的几帧常常慢：重新合成、上传，不代表带不动）
  function onVis() { if (document.hidden) { if (raf) { cancelAnimationFrame(raf); raf = 0; } } else { lastT = now(); quiet(DEGRADE.backMs); resetWindow(); markDirty(); } }

  /* ---------------- 4.21 启动 ---------------- */
  renderTypePop(); renderRegionPop(); updateRegionButton();
  applyTheme();
  {
    const on = computeVisibility();
    sceneR = computeTargets(on);
    pos.set(posTo); renderPos.set(pos); aPos._dirty = true;
    for (let i = 0; i < NC; i++) vis[i] = visT[i];
  }
  legendIcons = buildLegendIcons();   // ST1228：图例里的星体图标（画一次）
  updateLegend();   // 图例先画出来：全景取景要避开图例行（GR1220）
  resize(); if (S.quality) applyQuality();
  homeDist = fitDist();
  cam.dist = cam.distGoal = homeDist * 1.08;
  flyTo(homeT, homeDist, 1200);
  updateLegend(); updateTypeButton();
  requestAnimationFrame(() => loading.classList.add('off'));

  // 链接直达：#graph=<id>
  const m = /[#&]graph=([^&]+)/.exec(location.hash);
  if (m) { const i = idx.get(decodeURIComponent(m[1])); if (i != null) setTimeout(() => { host.scrollIntoView({ block: 'center' }); select(i); }, 300); }

  /* ---------------- 4.22 对外 API ---------------- */
  function stats() {
    let p = 0; for (let i = 0; i < NC; i++) if (visT[i]) p++;
    let l = 0; for (const e of E) if (visT[e.si] && visT[e.ti]) l++;
    // deg：上一个帧率窗口的分类（heavy / light / pending / skip / good / ok / off，见 DEGRADE）；gpuMs：最近一次 GPU 实测（没测过为 -1）
    return { fps: Math.round(fps.v), cpuMs: +fps.cpu.toFixed(2), points: p, lines: l, quality: S.quality, dpr: renderer.getPixelRatio(), rendering: !!raf, yaw: +cam.yaw.toFixed(4),
      deg: fps.state, gpuMs: +fps.gpu.toFixed(1), autoDown: fps.auto };
  }
  const api = {
    get state() { return S; },
    stats,
    /* 只读：镜头、各可见点在画面上的位置（CSS px，取最近一帧）和当前显示名字的点；测试与验收截图用，不改任何状态 */
    view() {
      const pts = [];
      for (let i = 0; i < NC; i++) if (visT[i] && proj[i * 3 + 2] > 0) pts.push([N[i].id, Math.round(proj[i * 3]), Math.round(proj[i * 3 + 1]), +pxRadius(i).toFixed(1)]);
      return { w: stage.clientWidth, h: stage.clientHeight, yaw: +cam.yaw.toFixed(4), pitch: +cam.pitch.toFixed(4), dist: +cam.dist.toFixed(1), homeDist: +homeDist.toFixed(1),
        target: [cam.tx, cam.ty, cam.tz].map((v) => +v.toFixed(1)), quality: S.quality, labels: [...labelOn.keys()].map((i) => N[i].id), pts,
        regFly: S.regFly || S.region || null, regZoom: (S.regFly || S.region) ? +(homeDist / cam.dist).toFixed(2) : 1 };
    },
    /* 只读，测试用（GR1220）：话题小星球、装饰行星、北极星的画面位置（CSS px），飞到法域时的主要法规，这一帧的绘制次数 */
    _probe() {
      const w = stage.clientWidth, hh = stage.clientHeight, A = plGeo.attributes.aP.array, fr = S.regFly || S.region;
      return { w, h: hh,
        topics: topicPl.map((pl) => ({ id: N[pl.i].id, i: pl.i, label: N[pl.i].label, laws: pl.laws, x: proj[pl.i * 3], y: proj[pl.i * 3 + 1], r: pxRadius(pl.i) * (pl.laws >= 9 ? 2 : 1.1), pr: pxRadius(pl.i), ring: kindArr[pl.i * 4] > 4.5, box: topicBox(pl.i), vis: colArr[pl.i * 4 + 3], fade: topicFade[pl.i], kind: kindArr[pl.i * 4] })),
        polBoxes: polScr.on ? polBoxes() : [], plD,
        deco: [0, 1, 2, 3].map((j) => ({ x: A[j * 4] * w, y: A[j * 4 + 1] * hh, d: A[j * 4 + 2], ring: A[j * 4 + 3], a: plA.array[j] })),
        nebs: nebs.map((nb) => ({ id: N[nb.i].id, m: nb.m, label: labelText(N[nb.i]) })),
        polaris: { ...polScr }, regFly: fr || null, regZoom: fr ? +(homeDist / cam.dist).toFixed(2) : 1, main: fr ? regMain(fr).map((i) => N[i].id) : [],
        calls: renderer.info.render.calls, gate: introT0 >= 0 };
    },
    select(id, o) { const i = typeof id === 'number' ? id : idx.get(id); if (i != null) select(i, o); },
    deselect() { deselect(true); },
    search(q) { searchInput.value = q; searchInput.focus({ preventScroll: true }); runSearch(q); },
    setTypes(t, days) { for (const g of GROUPS) S.types[g.key] = !!t[g.key]; if (days) S.newsDays = days; renderTypePop(); refresh(true); },
    setLegend,
    setRegion(r) { applyRegion(r || null); },
    flyToRegion(r) { flyRegion(r); },
    backToFull: () => backFull(),
    replay: { start: startReplay, pause: pauseReplay, resume: resumeReplay, seek: (y) => { if (!S.replay.active) startReplay(); pauseReplay(); seekReplay(y); }, stop: () => stopReplay(false) },
    enterFullscreen: enterFull, exitFullscreen: () => exitFull(),
    reset,
    zoom: (f) => zoomBy(f),
    rotate(yaw, pitch) { cam.yaw = yaw; if (pitch != null) cam.pitch = pitch; markDirty(); },
    setAutoRotate(on) { opt.autoRotate = !!on; markDirty(); },
    replayIntro() { introT0 = now(); started = true; gateDist = 1; markDirty(true); },
    showLoading(on) { loading.classList.toggle('off', !on); },
    // 手动设画质：和自动降级用同一张表（QUALITY）；自动降级照常工作，但只会把自己降的那几级升回来
    setQuality(q) { S.quality = clamp(Math.round(q) || 0, 0, 2); fps.auto = 0; fps.lockQ = 0; fps.low = 0; fps.ok = 0; fps.gpu = -1; applyQuality(); },
    nodeById: (id) => N[idx.get(id)],
    // ST1228（可选）：镜头飞到某个点（如 'newsgroup:agent' 的星云中心），放大 k 倍；用于演示页和截图，网站不用也可以
    focusOn(id, k = 6, dur = 900) {
      const i = idx.get(id); if (i == null) return;
      const nb = nebs.find((x) => x.i === i), c = nb ? nebCenter(nb, posTo) : [posTo[i * 3], posTo[i * 3 + 1], posTo[i * 3 + 2]];
      opt.autoRotate = false; flyTo(c, homeDist / k, dur);
    },
    destroy() {
      destroyed = true; cancelAnimationFrame(raf); for (const n of WAKE) window.removeEventListener(n, wake, { capture: true }); ro.disconnect(); io.disconnect();
      document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('visibilitychange', onVis); window.removeEventListener('popstate', onPop);
      document.removeEventListener('scroll', onScroll, { capture: true }); if (busyMc) busyMc.port1.close();
      renderer.dispose(); nGeo.dispose(); eGeo.dispose(); nMat.dispose(); eMat.dispose();
      for (const o of [bgGeo, bgMat, plGeo, plMat, poGeo, poMat, nbGeo, nbMat, noiseTex]) o.dispose();
      host.innerHTML = '';
    },
  };
  return api;

  /* ---------------- 4.23 无 WebGL：静态画面 ---------------- */
  function mountFallback() {
    loading.classList.add('off');
    root.querySelector('.ag-tools').style.display = 'none';
    for (const s of ['.ag-zoom', '.ag-legend']) root.querySelector(s).style.display = 'none';
    const P = PAL;
    // 默认视图，固定角度正交投影
    const on = computeVisibility(); computeTargets(on);
    const yaw = -0.62, pitch = 0.36;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const pr = (i) => { const x = posTo[i * 3], y = posTo[i * 3 + 1], z = posTo[i * 3 + 2]; const x1 = x * cy - z * sy, z1 = x * sy + z * cy; return [x1, y * cp - z1 * sp, y * sp + z1 * cp]; };
    let R = 1; const pp = []; for (let i = 0; i < NC; i++) if (on[i]) { const q = pr(i); pp[i] = q; R = Math.max(R, Math.abs(q[0]), Math.abs(q[1]) * 1.6); }
    const W = 1200, H = 680, k = Math.min(W / 2 / R, H / 2 / (R / 1.6)) * 0.92;
    const X = (q) => (W / 2 + q[0] * k).toFixed(1), Y = (q) => (H / 2 - q[1] * k).toFixed(1);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="安全洞察图谱静态画面：法规居中，动态等内容围绕分布" preserveAspectRatio="xMidYMid meet">`;
    for (const e of E) { if (!pp[e.si] || !pp[e.ti]) continue; const a = pp[e.si], b = pp[e.ti]; svg += `<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="${e.type === 'belong' ? P.belong : P.lawEdge}" stroke-opacity="${e.type === 'belong' ? 0.12 : 0.35}" stroke-width="${e.type === 'belong' ? 0.6 : 0.9}"/>`; }
    const ord = Object.keys(pp).map(Number).sort((a, b) => pp[a][2] - pp[b][2]);
    for (const i of ord) { const n = N[i], q = pp[i], r = Math.max(1.4, size[i] * k * 0.5 * 0.9); svg += n.type === 'hub' ? `<circle cx="${X(q)}" cy="${Y(q)}" r="${r.toFixed(1)}" fill="none" stroke="${colorOf(n)}" stroke-width="1.4"/>` : `<circle cx="${X(q)}" cy="${Y(q)}" r="${r.toFixed(1)}" fill="${colorOf(n)}" fill-opacity="${n.shell === 2 ? 0.6 : 0.95}"/>`; }
    for (const i of prioOrder.filter((i) => pp[i] && (N[i].type === 'hub' ? (N[i].hub === 'region' || N[i].hub === 'newsgroup') : N[i].top10)).slice(0, 22)) { const q = pp[i]; svg += `<text x="${X(q)}" y="${(+Y(q) + size[i] * k * 0.5 + 13).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="600" fill="${N[i].type === 'hub' ? '#9fb6d2' : '#e8eefb'}" stroke="#06120d" stroke-width="3" paint-order="stroke">${esc(labelText(N[i], false))}</text>`; }
    svg += '</svg>';
    const fb = h('div', { class: 'ag-fallback' }, svg + `<div class="ag-fallback-note">当前没有启用 3D 显示，这是安全洞察图谱的静态画面。关掉所有浏览器窗口再打开，通常可以恢复<a class="ag-primary" href="${esc(opt.linkBase + opt.analysisUrl)}" target="${esc(opt.linkTarget)}">去关系对照表 ${ICON.out}</a></div>`);
    stage.appendChild(fb);
    return { fallback: true, destroy() { host.innerHTML = ''; }, stats: () => ({ fallback: true }) };
  }
}

export default { mount };
