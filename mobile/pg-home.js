/* 首页「夜空一体」（2026-12-25 P31225，Claude Design 定稿移植）。render(data, lang, open) 是纯函数，服务器直出和浏览器用同一份；mount() 只在浏览器用。
   数据由 _dev/collector/pages.js 的 home() 生成（/pg/home.json），电脑版、手机版同一份。颜色：分类四色同安全动态页（红 = 漏洞与事件），琥珀只给 14 天内到期 */
(function(){'use strict';
const N='target="_blank" rel="noopener"';
const T={
 brand:['全球 AI 安全洞察','Global AI Security Insight'],h1:['近 {n} 小时最受关注','Most covered in the past {n} hours'],by:['图：','Image: '],outlets:['{n} 家报道','{n} outlets'],detail:['看详情','Details'],more5:['查看全部安全动态 ›','All AI safety news ›'],
 hint:['点一条新闻，图谱飞过去','Pick a story, the map flies to it'],toAll:['回到全景','Whole map'],exk:['海外关注','Expert views'],exT:['{x} 评论了这件事，点开看','{x} commented on this. Open'],etc:[' 等',' and others'],hintLoad:['图谱加载中','Loading the map'],hintFail:['图谱没有加载出来，其他内容不受影响','The map did not load. Everything else still works'],hintNo:['这台设备没有启用 3D，显示静态图','3D is off here, showing a still image'],openMap:['打开全图','Open full map'],mapAlt:['安全洞察图谱：法规、事件和观点之间的关系','Security insight map: how laws, incidents and views connect'],
 days:['天后','days'],lawsMany:['{x}法规到期或生效','{k} laws due or in force: {x}'],lawK:['{r} {k} 部','{r} {k}'],more:[' 等 {k} 部',' and {k} more'],
 exp:['海外专家在说什么','What experts abroad are saying'],all:['看全部','See all'],exP:['上一位','Previous expert'],exN:['下一位','Next expert'],on:['{c}','on {c}'],
 week:['安全动态','Security news'],weekS:['近 7 天 {n} 条','{n} in 7 days'],cal:['合规日历','Law calendar'],calS:['最近一个还有 {n} 天','Next in {n} days'],calNone:['近期没有日期','None upcoming'],lib:['法规与标准库','Laws & standards'],libS:['{n} 部','{n} in total'],mine:['和我有关','Relevant to me'],mineS:['{n} 类工具有高风险','{n} tools with high risk'],inc:['安全大事记','Incident log'],incS:['{y} 年以来 {n} 起','{n} since {y}'],att:['攻击手法地图','Attack map'],attS:['{n} 起事件走过哪几步','{n} incidents by step'],
 due14:['14 天内到期','Due within 14 days'],today:['今天','Today'],hiKey:['近 90 天高风险件数','High-risk items, 90 days'],before:['{y} 及以前','{y} and earlier'],year:['{y} 年 {n}','{y}: {n}'],
 bAll:['四个榜单，前 10 名都没有变化','Four leaderboards, no change in any top 10'],bCh:['四个榜单，{x}名次有变','Four leaderboards, changes in {x}'],safe:['安全类','Safety'],safeS:['名次越靠前，越安全','higher rank means safer'],atk:['攻击类','Offense'],atkS:['名次越靠前，攻击力越强，不代表安全','higher rank means stronger attacks, not safer'],
 g_board:['1 = 最安全','1 = safest'],g_capboard:['1 = 防御最强','1 = best defense'],g_atk:['1 = 攻击力最强','1 = strongest attacker'],same:['前 10 名没有变化','No change in top 10'],upN:['↑ {n} 个','↑ {n}'],downN:['↓ {n} 个','↓ {n}'],newN:['新进 {n}','{n} new'],isNew:['新进','New'],show:['看连线','Show chart'],hide:['收起连线','Hide chart'],
 rose:['{a} 从第 {p} 升到第 {r}','{a} rose from {p} to {r}'],fell:['{a} 从第 {p} 降到第 {r}','{a} fell from {p} to {r}'],newIn:['有新名字进入前 10','New names in the top 10'],out:['掉出前 10：{x}','Left the top 10: {x}'],chartAlt:['左边是之前的名次，右边是现在的','Previous rank on the left, current on the right']};
const CATS=[['漏洞与事件','漏洞','Incidents'],['智能体安全','智能体','Agents'],['模型安全','模型','Models'],['治理与监管','治理','Governance']];
const RG={cn:['中国','China'],us:['美国','US'],eu:['欧盟','EU'],apac:['亚太','APAC'],intl:['其他','Other']};
const STEP=[['准备','Prepare'],['进入','Get in'],['执行','Execute'],['凭据','Creds'],['取数据','Take'],['损失','Harm']],GRP={chat:['助手','Chat'],code:['编程','Code'],infra:['平台','Infra']};
const C={cat:['#b42318','#7c3aed','#1d4ed8','#15803d'],catN:['#ff9a8a','#c3a5ff','#8db9ff','#7fe0a8'],rg:{cn:'#dc2626',us:'#0d9488',eu:'#2563eb',apac:'#16a34a',intl:'#64748b'},yr:['#0e3a24','#2f9e69','#7d978a'],due:'#b45309',high:'#b42318',mut:'#53625a',ink:'#14201a'};
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const day=864e5,num=d=>Date.parse(d.slice(0,10));
/* 法规日期条「地平线」（2026-12-25 HZ1225，Claude Design 定稿）：数字和名字在上，弧线和刻度在下；日期等距排开，中间的刻度说明隔多久。
   弧是抛物线，SVG 只横向拉伸，所以圆点横向用百分比、纵向用像素，任何宽度都落在弧上，不用量尺寸 */
const LS=(()=>{
const T={nav:['接下来的法规日期','Upcoming law dates'],days:['天后','days'],day:['天后','day'],today:['今天','Today'],soon:['14 天以内','Within 14 days'],tick:['短刻度一天，长刻度一周','Short tick: a day. Long tick: a week'],
 many:['{x}法规','{k} laws: {x}'],one:['{r} {k} 部','{r} {k}'],more:[' 等 {k} 部',' and {k} more'],mixed:['到期或生效','Due or in force'],pick:['选一个日期','Pick a date']};
const RG={cn:['中国','China'],us:['美国','US'],eu:['欧盟','EU'],apac:['亚太','APAC'],intl:['其他','Other']},MON='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),f1=x=>+x.toFixed(1),ms=d=>Date.parse(String(d).slice(0,10)),PAD=.033;
/* 估算文字宽度（字号的倍数）：只用来决定说明能不能占两行，估大不估小 */
const em=s=>[...s].reduce((a,c)=>a+(c>'\u2e80'?1:c===' '?.3:/[A-Zmw@%]/.test(c)?.78:.6),0);
/* 弧的颜色：14 天内的点都是琥珀，过了最后一个才开始变绿，到下一个点之前变完。中间几个色按 OKLab 算，避免发灰 */
const MIX={n:['#ffb86b','#e9c579','#cfd188','#acda98','#7fe0a8'],d:['#b45309','#965a18','#745f26','#4c6330','#17663a']};
/* 同一天的合成一条；最多 5 条 */
function group(laws,today,L){const by={},rg=r=>RG[r]?RG[r][L]:'',sep=L?', ':'、',t=(k,o)=>T[k][L].replace(/\{(\w+)\}/g,(m,x)=>o[x]);
 (laws||[]).forEach(l=>{const n=l.d?Math.round((ms(l.d)-ms(today))/864e5):l.n;if(!(n>=0))return;(by[n]=by[n]||[]).push(l)});
 return Object.keys(by).map(Number).sort((a,b)=>a-b).slice(0,5).map(n=>{const a=by[n].slice().sort((p,q)=>(q.k||1)-(p.k||1)),o=a[0],k=a.reduce((s,l)=>s+(l.k||1),0),c=String(o.t||'').split('：');
  /* name / what 还没补上时，退回旧字段 t（「名字：做什么」）和 en */
  const what=l=>L?l.whatEn||'':l.what||String(l.t||'').split('：').slice(1).join('：');let name=L?o.nameEn||o.en||o.name||c[0]:o.name||c[0],w=what(o);
  if(a.length>1){const m={};a.forEach(l=>{m[l.r]=(m[l.r]||0)+(l.k||1)});name=t('many',{k,x:Object.keys(m).filter(rg).map(r=>t('one',{r:rg(r),k:m[r]})).join(sep)||(L?k:k+' 部')});w=a.every(l=>what(l)===w)?w:T.mixed[L]}
  else if(k>1&&!(L?/\b(more|laws)\b/i:/\d+ ?部/).test(name))name+=t('more',{k:L?k-1:k});
  return{n,k,name,what:w,d:o.d||new Date(ms(today)+n*864e5).toISOString().slice(0,10),id:a.length>1?'':o.id,where:[...new Set(a.map(l=>rg(l.r)).filter(Boolean))].join(sep),soon:n<=14}})}
/* 弧和刻度。w：画布宽，h：高，top：弧顶，s：弧高，day：相隔多少天以内按天画 */
function arc(I,X,o){const Y=x=>o.top+o.s*(2*x/o.w-1)**2,sl=x=>4*o.s*(2*x/o.w-1)/o.w,last=I.reduce((m,i,j)=>i.soon?j:m,-1),end=I.length-1,p=x=>(x/o.w).toFixed(4);let d='',g='';
 const cell=(a,b,n)=>{for(let j=n<=o.day?1:7;j<n;j+=n<=o.day?1:7){const x=a+(b-a)*j/n,h=j%7?4:o.day>14?7.5:6,q=sl(x);d+=`M${f1(x-q*5)} ${f1(Y(x)+5)}L${f1(x-q*(5+h))} ${f1(Y(x)+5+h)}`}};
 if(o.from!=null&&I[0].n>0)cell(o.from+8,X[0]-o.gap,I[0].n);I.slice(1).forEach((i,j)=>cell(X[j]+o.gap,X[j+1]-o.gap,i.n-I[j].n));
 const C=MIX[o.c],st=(x,c,op)=>`<stop offset="${p(x)}" stop-color="${c}"${op===0?' stop-opacity="0"':''}/>`,a=last<0?C[4]:C[0],z=last===end?C[0]:C[4],f=o.w*(o.from!=null?PAD:.05);
 g=st(0,a,0)+st(f,a);if(last>=0&&last<end){const x0=X[last],l=(X[last+1]-x0);C.forEach((c,j)=>{g+=st(x0+l*(.12+.16*j),c)})}g+=st(o.w-Math.max(f,o.w*.08),z)+st(o.w,z,0);
 return{Y,svg:`<svg class="hm-ha" viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="hm-hg-${o.c}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${o.w}" y2="0">${g}</linearGradient></defs><path class="hm-hk" d="${d}"/><path class="hm-hc" stroke="url(#hm-hg-${o.c})" d="M0 ${o.top+o.s}Q${o.w/2} ${o.top-o.s} ${o.w} ${o.top+o.s}"/></svg>`}}
function strip(laws,today,lang){const L=lang==='en'?1:0,Q=L?'?lang=en':'',CAL=L?'/laws?lang=en':'/calendar',I=group(laws,today,L),n=I.length;if(!n)return'<nav class="hm-rise hm-hz" hidden></nav>';
 const yr=d=>+d.slice(0,4),date=(i,j)=>{const y=yr(i.d),m=+i.d.slice(5,7),q=+i.d.slice(8,10),ny=y!==(j?yr(I[j-1].d):yr(today));return L?`${MON[m-1]} ${q}${ny?', '+y:''}`:`${ny?y+' 年 ':''}${m} 月 ${q} 日`};
 const big=i=>i.n?`<b>${i.n}</b><small>${T[i.n===1?'day':'days'][L]}</small>`:`<b class="hm-hz0">${T.today[L]}</b>`,href=i=>i.id?'/law/'+encodeURIComponent(i.id)+Q:CAL,full=i=>i.name+(i.what?(L?': ':'：')+i.what:''),say=(i,j)=>esc(`${i.n?i.n+(L?' ':' ')+T[i.n===1?'day':'days'][L]:T.today[L]}${L?', ':'，'}${date(i,j)}${L?'. ':'，'}${full(i)}`);
 const at=(w,j)=>w*(PAD+(1-2*PAD)*(j+.5)/n),soon=I.some(i=>i.soon),key=soon?`<span class="hm-hs"><i></i>${T.soon[L]}</span>`:'',head=k=>`<p class="hm-hh"><a href="${CAL}">${T.nav[L]} ›</a><span>${k}</span></p>`;
 /* 电脑：画布 1200 宽。只有 1 个日期时弧顶低一点，给正中的大字让位 */
 const X=I.map((i,j)=>at(1200,j)),A=arc(I,X,{w:1200,h:200,top:n===1?158:150,s:26,gap:18,from:1200*PAD,day:30,c:'n'});
 /* 三档容器宽度下，名字确定只占一行的，说明可以占两行（hm-a / hm-b / hm-c） */
 const two=(i,j)=>[[1130,18,14],[860,16,14],[600,15,13]].map((q,k)=>em(i.name)*(j?q[2]:q[1])<Math.min(520,q[0]*(1-2*PAD)/n-(j?[44,24,12][k]:0))?' hm-'+'abc'[k]:'').join('');
 const desk=I.map((i,j)=>`<a class="hm-hi${j?'':' hm-h0'}${i.soon?' hm-hs':''}${two(i,j)}" href="${href(i)}" title="${esc(full(i))}" aria-label="${say(i,j)}" style="--y:${f1(A.Y(X[j]))}px"><span class="hm-hn">${big(i)}</span><span class="hm-hm">${esc(i.name)}</span><span class="hm-hw">${esc(i.what)}</span><i class="hm-ho"></i><span class="hm-hd2">${date(i,j)}</span></a>`).join('');
 const now=I[0].n?`<span class="hm-ht" style="--y:${f1(A.Y(1200*PAD))}px">${T.today[L]}</span>`:'';
 /* 手机：画布 390 宽，点弧上的点或下面的天数，上面的大字换成那一个 */
 const XM=I.map((i,j)=>at(390,j)),M=arc(I,XM,{w:390,h:34,top:8,s:13,gap:9,day:14,c:'d'});
 const pan=I.map((i,j)=>`<a class="hm-hp${j?'':' hm-hv'}${i.soon?' hm-hs':''}" href="${href(i)}" title="${esc(full(i))}"><span class="hm-hn">${big(i)}</span><span><span class="hm-hm">${esc(i.name)}</span><span class="hm-hw">${date(i,j)}${i.what?(L?', ':'，')+esc(i.what):''}</span></span></a>`).join('');
 const dots=I.map((i,j)=>`<button type="button" class="hm-hb${i.soon?' hm-hs':''}" aria-pressed="${!j}" data-law="${j}" aria-label="${say(i,j)}" style="--y:${f1(M.Y(XM[j]))}px"><i class="hm-ho"></i><span class="hm-hn">${big(i)}</span><span class="hm-hd2">${esc(i.where)||date(i,j)}</span></button>`).join('');
 return`<nav class="hm-rise hm-hz" aria-label="${T.nav[L]}"><div class="hm-hx" style="--n:${n}" title="${T.tick[L]}">${A.svg}${head(key)}${now}<div class="hm-hl">${desk}</div></div><div class="hm-hy" style="--n:${n}">${head(key)}<div class="hm-hps" aria-live="polite">${pan}</div>${n>1?`<div class="hm-hz1">${M.svg}<div class="hm-hl" role="group" aria-label="${T.pick[L]}">${dots}</div></div>`:''}</div></nav>`}
return{strip}})();
function render(d,lang,open){
 const L=lang==='en'?1:0,Q=L?'?lang=en':'',CAL=L?'/laws?lang=en':'/calendar',t=(k,o)=>T[k][L].replace(/\{(\w+)\}/g,(m,x)=>o&&o[x]!=null?o[x]:''),rg=r=>RG[r][L],sep=L?', ':'、';
 const MON='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
 /* 同一天的法规合成一条 */
 const lm={};d.laws.forEach(l=>{const n=Math.round((num(l.d)-num(d.today))/day);if(n<0)return;(lm[l.d]=lm[l.d]||{n,k:0,a:[]}).a.push(l);lm[l.d].k+=l.k});
 const laws=Object.values(lm).sort((a,b)=>a.n-b.n).map(x=>{const a=x.a.slice().sort((p,q)=>q.k-p.k),one=a[0];return{...x,a,soon:x.n<=14,where:a.map(l=>rg(l.r)).join(sep),t:a.length>1?t('lawsMany',{k:x.k,x:a.map(l=>t('lawK',{r:rg(l.r),k:l.k})).join(sep)}):L?(one.en||one.t)+(one.k>1?t('more',{k:one.k-1}):''):one.t}});
 /* 第一屏 */
 /* 每条新闻下面一行：类型、几家在报（来源首字圆标，悬停看全名）、评论过这件事的海外专家 */
 const meta=h=>{const sr=(L?h.srEn:h.sr)||[],ex=h.ex||[],who=ex.map(e=>L?e.e:e.z).join(sep);
  return`<div class="hm-mt"><span style="color:${C.catN[h.cat]}">${CATS[h.cat][L?2:0]}</span><span class="hm-sr" title="${esc(sr.join(sep)+(h.n>sr.length&&sr.length?t('etc'):''))}">${sr.length?`<span class="hm-ci" aria-hidden="true">${sr.slice(0,4).map(s=>`<i>${esc([...s][0].toUpperCase())}</i>`).join('')}</span>`:''}${t('outlets',{n:h.n})}</span>${ex.length?`<a class="hm-xk" href="/experts/u/${encodeURIComponent(ex[0].w)}${Q}" title="${esc(t('exT',{x:who}))}">${ex.filter(e=>e.a).slice(0,2).map(e=>`<img src="${esc(e.a)}" alt="" width="20" height="20">`).join('')}${t('exk')}</a>`:''}</div>`};
 const news=d.hot.map((h,i)=>{const sr=(L?h.srEn:h.sr)||[];const p=L?h.pEn:h.p||h.s,ti=L?h.tEn||h.t:h.t;
  return`<li class="hm-it${i?'':' hm-on'}"><button type="button" class="hm-tt" aria-expanded="${!i}" data-news="${i}" title="${esc(ti)}"><svg viewBox="0 0 18 26" aria-hidden="true"><circle cx="9" cy="13" r="${Math.min(8.5,2+Math.sqrt(h.n)*2).toFixed(1)}" fill="${C.catN[h.cat]}"/></svg><span>${esc(ti).replace(/[A-Za-z]+-\d[\w.]*/g,'<u class="hm-nb">$&</u>')}</span></button>${meta(h)}<div class="hm-bd">${p?`<p>${esc(p)}</p>`:''}<div class="hm-fig">${h.img?`<figure><img src="${esc(h.img.src)}" alt="" width="160" height="91"></figure>`:''}<div>${sr.length?esc(sr.slice(0,3).join(sep))+(h.n>3?t('etc'):'')+'<br>':''}${h.img&&(L?h.img.byEn:h.img.by)?`<small>${t('by')}${esc(L?h.img.byEn:h.img.by)}</small><br>`:''}<a href="${esc(h.u)}${L&&h.u[0]==='/'?'&amp;lang=en':''}"${h.u[0]==='/'?'':' '+N}>${t('detail')}</a></div></div></div></li>`}).join('');
 const hero=`<section class="hm-hero"><div class="hm-news"><h1 class="h1x hm-h1" data-h1="home"><b>${t('brand')}</b> ${t('h1',{n:d.hours||48})}</h1><ol>${news}</ol><a class="hm-more" href="/safety${Q}">${t('more5')}</a></div>
<div class="hm-map"><div class="hm-bar"><span class="hm-hint" role="status">${t('hint')}</span><button type="button" class="hm-btn hm-all" data-all hidden>${t('toAll')}</button><button type="button" class="hm-btn" data-open>${t('openMap')}</button></div><div class="hm-pane"><picture><source media="(max-width:820px)" srcset="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="><img src="${d.poster[0]}"${d.poster[2]?` srcset="${d.poster[2]} 1040w, ${d.poster[0]} 1680w" sizes="56vw"`:""} alt="${t('mapAlt')}" width="950" height="760"></picture><div class="hm-live"></div></div></div>
${LS.strip(d.laws,d.today,lang)}</section>`;
 /* 海外专家：英文页只列有英文原文的 */
 const md=x=>L?['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+x.slice(5,7)-1]+' '+ +x.slice(8):+x.slice(5,7)+' 月 '+ +x.slice(8)+' 日';
 const xs=d.experts.filter(e=>!L||e.lineEn).slice(0,12),ex=xs.map(e=>`<a class="hm-ex" href="/experts${e.who?'/u/'+encodeURIComponent(e.who):''}${Q}"><img src="${esc(e.avatar)}" alt="" width="96" height="96" loading="lazy"><span><b>${esc(L?e.lineEn:e.line)}</b><span class="hm-mut">${L?esc(e.nameEn)+', '+t('on',{c:e.ch==='博客'?'blog':esc(e.ch)}):esc(e.name)+(e.role?'，'+esc(e.role):'')}</span>${e.d?`<time class="hm-xd" datetime="${e.d}">${e.d===d.today?t('today'):md(e.d)}</time>`:''}</span></a>`).join('');
 const arw=(k,p)=>`<button type="button" class="hm-xa" data-ex="${k}" aria-label="${t(k<0?'exP':'exN')}" title="${t(k<0?'exP':'exN')}" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${p}"/></svg></button>`;
 const experts=!ex?'':`<section class="hm-sec hm-exs"><div class="hm-hd"><h2>${t('exp')}</h2><span class="hm-xr">${arw(-1,'M15 5l-7 7 7 7')}${arw(1,'M9 5l7 7-7 7')}<a href="/experts${Q}">${t('all')}</a></span></div><div class="hm-faces" style="--n:${Math.min(4,xs.length)}">${ex}</div></section>`;
 return`${hero}${experts}<section class="hm-sec hm-tiles">${tiles(d,laws,t,L,CAL,Q)}</section>${boards(d,t,L,open,Q)}`}
/* 六个入口小图，宽 320 画，跟着格子放大 */
function tiles(d,laws,t,L,CAL,Q){const W=320,X=d.tiles,tx=(x,y,s,c,a,w)=>`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${c||C.mut}" text-anchor="${a||'middle'}"${w?` font-weight="${w}"`:''}>${s}</text>`,ci=(x,y,r,f,s,w)=>`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${f}"${s?` stroke="${s}" stroke-width="${w}"`:''}/>`;
 const tile=(u,h,s,svg,key)=>`<a class="hm-tile" href="${u[0]==='/'?u:'/'+u+Q}"><span class="hm-th"><b>${h}</b><span>${s}</span></span><svg viewBox="0 0 ${W} 118" role="img" aria-label="${h}, ${s}">${svg}</svg><span class="hm-key">${(key||[]).map(k=>`<span><i style="background:${k[0]}"></i>${k[1]}</span>`).join('')}</span></a>`;
 let a='';const dw=W/Math.max(1,X.week.length),mx=Math.max(1,...X.week.map(w=>w.c.reduce((p,q)=>p+q)));
 X.week.forEach((w,i)=>{let y=94;const cx=dw*(i+.5),s=w.c.reduce((p,q)=>p+q);[3,2,1,0].forEach(k=>{const h=w.c[k]/mx*70;if(h){a+=`<path d="M${(cx-12).toFixed(1)} ${y.toFixed(1)}h24v${(1-h).toFixed(1)}h-24Z" fill="${C.cat[k]}"/>`;y-=h}});a+=tx(cx,y-5,s,C.ink)+tx(cx,112,+w.d.slice(5,7)+'/'+ +w.d.slice(8))});
 const sum=k=>X.week.reduce((s,w)=>s+w.c[k],0),wk=tile('safety',t('week'),t('weekS',{n:[0,1,2,3].reduce((s,k)=>s+sum(k),0)}),a,[0,1,2,3].map(k=>[C.cat[k],CATS[k][L?2:1]+' '+sum(k)]));
 const lx=n=>10+Math.sqrt(Math.min(n,130)/130)*(W-26);let b=`<path d="M10 24H${lx(14).toFixed(1)}V94H10Z" fill="#fcf1e0"/><path d="M10 94H${W}" stroke="#9fb0a6" stroke-width="1.5"/>`+tx(10,112,t('today'),C.ink,'start'),la=46,used={};
 laws.forEach(l=>{let y=94;const x=lx(l.n);l.a.forEach(q=>{const r=4.5+Math.sqrt(q.k)*1.6;used[q.r]=1;y-=r+1;b+=ci(x,y,r,C.rg[q.r],l.soon?C.due:'',2);y-=r+1});if(l.soon)b+=tx(x,y-4,l.n,C.due,'middle',700);else if(x-la>24){b+=tx(x,112,l.n);la=x}});
 const cal=tile(CAL,t('cal'),laws.length?t('calS',{n:laws[0].n}):t('calNone'),b,(laws.some(l=>l.soon)?[[C.due,t('due14')]]:[]).concat(Object.keys(C.rg).filter(r=>used[r]).map(r=>[C.rg[r],RG[r][L]])));
 const rs=['cn','us','eu','apac','intl'],lm=Math.max(1,...rs.map(r=>X.library[r]));
 const lib=tile('laws',t('lib'),t('libS',{n:X.library.total}),rs.map((r,i)=>{const y=14+i*22,w=X.library[r]/lm*(W-82);return`<path d="M48 ${y-7}h${w.toFixed(1)}v14H48Z" fill="${C.rg[r]}"/>`+tx(0,y+5,RG[r][L],C.ink,'start')+tx(55+w,y+5,X.library[r],C.ink,'start')}).join(''));
 let m='';['chat','code','infra'].forEach((g,j)=>{const y=17+j*37,row=X.mine.filter(q=>q.g===g),st=Math.min(30,(W-64)/Math.max(1,row.length));m+=tx(0,y+5,GRP[g][L],C.ink,'start');row.forEach((q,i)=>{const x=56+i*st;m+=ci(x,y,q.high?11:q.all?5:4,q.high?C.high:q.all?'#7f988a':'none',q.high||q.all?'':'#9fb0a6',1.5)+(q.high?tx(x,y+5,q.high,'#fff','middle',700):'')})});
 const mi=tile('mine',t('mine'),t('mineS',{n:X.mine.filter(q=>q.high).length}),m,[[C.high,t('hiKey')]]);
 const ys=Object.keys(X.incidents).sort().slice(-4),top=+ys[ys.length-1],yc=y=>C.yr[Math.min(2,top-y)],per=Math.max(5,Math.ceil(Math.max(...ys.map(y=>X.incidents[y]))/6)),cols=y=>Math.max(3.2,Math.ceil(X.incidents[y]/per)),st=(W-(ys.length-1)*18)/ys.reduce((s,y)=>s+cols(y),0),vs=Math.min(17,84/per);let gx=0,c='';
 ys.forEach(y=>{const n=X.incidents[y];for(let i=0;i<n;i++)c+=ci(gx+7+Math.floor(i/per)*Math.min(st,18),86-(i%per)*vs,Math.min(6.3,vs*.38),yc(y));c+=tx(gx,112,t('year',{y,n}),C.ink,'start');gx+=cols(y)*st+18});
 const all=Object.values(X.incidents).reduce((p,q)=>p+q,0),inc=tile('incidents',t('inc'),t('incS',{y:Object.keys(X.incidents).sort()[0],n:all}),c);
 const S=X.attacks.stages.map(s=>{const o=[0,0,0];Object.entries(s.years).forEach(([y,n])=>o[Math.min(2,top-y)]+=n);return o}),tt=S.map(s=>s[0]+s[1]+s[2]),k=72/Math.max(1,...tt),sx=i=>W/6*(i+.5);let r='';
 [0,1,2].forEach(z=>{const lo=i=>80-k*S[i].slice(0,z).reduce((p,q)=>p+q,0),hi=i=>lo(i)-k*S[i][z],f=(g,p,q)=>{const m=((sx(p)+sx(q))/2).toFixed(1);return`C${m} ${g(p).toFixed(1)} ${m} ${g(q).toFixed(1)} ${sx(q).toFixed(1)} ${g(q).toFixed(1)}`};let p=`M0 ${lo(0)}V${hi(0).toFixed(1)}H${sx(0).toFixed(1)}`;for(let i=1;i<6;i++)p+=f(hi,i-1,i);p+=`H${W}V${lo(5).toFixed(1)}H${sx(5).toFixed(1)}`;for(let i=5;i>0;i--)p+=f(lo,i,i-1);r+=`<path d="${p}Z" fill="${C.yr[z]}"/>`});
 S.forEach((s,i)=>r+=tx(sx(i),96,tt[i],C.ink,'middle',700)+tx(sx(i),113,STEP[i][L]));
 const at=tile('attacks',t('att'),t('attS',{n:X.attacks.mapped}),r,[[C.yr[2],t('before',{y:top-2})],[C.yr[1],top-1],[C.yr[0],top]]);
 return[X.week.length?wk:'',cal,lib,X.mine.length?mi:'',ys.length?inc:'',ys.length?at:''].join('')}
/* 四个榜 */
const mag=x=>Math.abs((x.prev||0)-(x.rank||0)),mv=b=>b.changes.filter(x=>x.kind==='up'||x.kind==='down').sort((p,q)=>mag(q)-mag(p)),big=b=>b.changes.length?1+(mv(b)[0]?mag(mv(b)[0]):0):0;
function boards(d,t,L,open,Q){
 if(!d.boards.length)return'';
 const nm=b=>L?b.nameEn:b.name,ch=d.boards.filter(b=>b.changes.length).sort((p,q)=>big(q)-big(p)||q.changes.length-p.changes.length),op=open||(ch[0]?[ch[0].key]:[]);
 const tag=x=>x.kind==='new'?t('isNew'):x.kind==='up'?'↑'+mag(x):x.kind==='down'?'↓'+mag(x):'';
 const row=b=>{const cnt=k=>b.changes.filter(x=>x.kind===k).length,has=b.changes.length>0,o=has&&op.includes(b.key);
  const three=b.top3.map(r=>{const m=r.name.match(/^(.*?)（(.*)）$/),c=b.changes.find(x=>x.name===r.name&&x.rank);return`<span class="hm-bi${r.rank===1?' hm-r1':''}" title="${esc(r.name)}"><b>${r.rank}</b>${r.m?r.m.u?`<i class="hm-vl${r.m.k?' hm-vk':''}"><img src="${esc(r.m.u)}" alt="" width="18" height="18" loading="lazy" decoding="async"></i>`:`<i class="hm-vl" style="background:${esc(r.m.c)}">${esc(r.m.t)}</i>`:''}<span class="hm-nm">${esc(m?m[1]:r.name)}</span><span class="hm-by">${esc(r.vendor||(m?m[2]:''))}${c?` <b class="hm-${c.kind}">${tag(c)}</b>`:''}</span></span>`}).join('');
  return`<div class="hm-br"><a class="hm-bm" href="/${b.tab}${Q}"><span class="hm-bn"><b>${nm(b)} ›</b><span class="hm-gl">${t(b.kind==='attack'?'g_atk':'g_'+b.tab)}</span></span><span class="hm-b3">${three}</span></a><div class="hm-bs${has?'':' hm-eq'}">${has?`<span class="hm-sts">${['up','down','new'].filter(cnt).map(k=>`<b class="hm-${k}">${t(k+'N',{n:cnt(k)})}</b>`).join('')}</span><button type="button" aria-expanded="${o}" aria-controls="hm-c-${b.key}" data-board="${b.key}" data-show="${t('show')}" data-hide="${t('hide')}">${t(o?'hide':'show')}</button>`:t('same')}</div>${has?`<div class="hm-bg" id="hm-c-${b.key}"${o?'':' hidden'}>${bump(b)}</div>`:''}</div>`};
 const bump=b=>{const hot=new Set(mv(b).slice(0,3).map(x=>x.name)),cur=new Set(b.changes.map(x=>x.name)),rows=b.top3.filter(r=>!cur.has(r.name)).map(r=>({name:r.name,rank:r.rank,prev:r.rank,kind:'same'})).concat(b.changes),n=Math.max(3,...rows.map(x=>Math.max(x.rank||0,x.prev||0))),out=rows.filter(x=>x.kind==='out'),H=n*30+(out.length?26:0),y=r=>(r-.5)*30;
  const ln=rows.slice().sort((p,q)=>hot.has(p.name)-hot.has(q.name)).map(x=>{const c=hot.has(x.name)||x.kind==='new'?'hm-l-'+x.kind:'hm-l-same';return x.kind==='new'?`<path class="${c}" d="M84 ${y(x.rank)}H100"/>`:x.kind==='out'?`<path class="hm-l-out" d="M0 ${y(x.prev)}C42 ${y(x.prev)} 42 ${H-12} 84 ${H-12}"/>`:`<path class="${c}" d="M0 ${y(x.prev)}C50 ${y(x.prev)} 50 ${y(x.rank)} 100 ${y(x.rank)}"/>`}).join('');
  const u=mv(b)[0],say=u?t(u.kind==='up'?'rose':'fell',{a:esc(u.name),p:u.prev,r:u.rank}):t('newIn');
  return`<div class="hm-bt"><h3>${say}</h3>${out.length?`<p>${t('out',{x:out.map(x=>esc(x.name)).join(L?', ':'、')})}</p>`:''}</div><div class="hm-bp" role="img" aria-label="${say}. ${t('chartAlt')}" style="height:${H}px"><div class="hm-pv">${rows.filter(x=>x.prev).map(x=>`<i style="top:${(x.prev-1)*30}px">${x.prev}</i>`).join('')}</div><svg viewBox="0 0 100 ${H}" preserveAspectRatio="none">${ln}</svg><div class="hm-nw">${rows.filter(x=>x.rank).map(x=>`<div class="hm-k-${x.kind}${hot.has(x.name)||x.kind==='new'?' hm-hot':''}" style="top:${(x.rank-1)*30}px"><u></u><i>${x.rank}</i><span>${esc(x.name)}</span><b class="hm-${x.kind}">${tag(x)}</b></div>`).join('')}</div></div>`};
 const ico={safe:'<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',attack:'<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>'};
 const band=(k,a,b)=>!d.boards.some(q=>q.kind===k)?'':`<div class="hm-bl${k==='attack'?' hm-atk':''}"><p class="hm-bh"><svg viewBox="0 0 24 24" aria-hidden="true">${ico[k]}</svg><b>${a}</b><span>${b}</span></p>${d.boards.filter(q=>q.kind===k).map(row).join('')}</div>`;
 return`<section class="hm-sec hm-bds"><div class="hm-hd"><h2>${ch.length?t('bCh',{x:ch.map(nm).join(L?', ':'、')}):t('bAll')}</h2></div>${band('safe',t('safe'),t('safeS'))}${band('attack',t('atk'),t('atkS'))}</section>`}
/* ---------- 浏览器部分 ----------
   mount(el, data, { lang, graph:{css,js,data,layout}, onStats, onGraph })；同一个 el 可以重复 mount（换语言），上一次的监听先撤掉 */
const add=(tag,o)=>new Promise((ok,no)=>{const s=Object.assign(document.createElement(tag),o);s.onload=ok;s.onerror=()=>{s.remove();no(new Error(tag))};document.head.append(s)});
const MOD={};
function mount(el,data,o){
 if(el._pg)el._pg.off();
 const lang=o.lang==='en'?'en':'zh',L=lang==='en'?1:0,calm=matchMedia('(prefers-reduced-motion: reduce)'),small=matchMedia('(max-width:820px)'),ac=new AbortController(),sg={signal:ac.signal},gu=o.graph;
 let G=null,job=null,dead=false,want='';   /* want：图谱现在对着哪个点，空 = 全景 */
const obs=[];
 const vis=()=>el.offsetParent!==null||el.getClientRects().length>0;
 /* 图没取到（被屏蔽、已换掉）：新闻图整块不放，头像位置留空，不出破图标记 */
 const noImg=i=>{const f=i.closest('figure');if(f){const c=f.parentElement.querySelector('small');if(c){c.nextElementSibling.remove();c.remove()}f.remove()}else if(i.closest('.hm-xk'))i.remove();else if(i.closest('.hm-ex'))i.style.visibility='hidden'};
 el.querySelectorAll('.hm-fig img,.hm-ex img,.hm-xk img').forEach(i=>{if(i.complete&&i.src&&!i.naturalWidth&&i.loading!=='lazy')noImg(i)});el.addEventListener('error',e=>{if(e.target.tagName==='IMG')noImg(e.target)},{capture:true,signal:ac.signal});
 /* 海外专家一排：电脑每 5 秒左移一位、循环；鼠标停在上面、键盘焦点在里面、刚手动翻过、切到别的标签、这一排不在屏幕里时不动；
    系统设了减少动画时不自己动，箭头照用。手机只能左右滑（浏览器自带的横向滚动）。到头时把第一张挪到最后再走，所以没有「倒带」 */
 let exBusy=0,exHold=0;
 const exTrack=()=>el.querySelector('.hm-faces');
 const exStep=tr=>tr.children.length>1?tr.children[1].getBoundingClientRect().left-tr.children[0].getBoundingClientRect().left:0;
 const exFit=()=>{const tr=exTrack();if(tr){const on=!small.matches&&tr.scrollWidth>tr.clientWidth+4;el.querySelectorAll('[data-ex]').forEach(b=>{b.hidden=!on})}};
 const exGo=k=>{const tr=exTrack();if(!tr||exBusy)return;const w=exStep(tr),max=tr.scrollWidth-tr.clientWidth;if(!w||max<4)return;
  tr.style.scrollSnapType='none';
  if(k>0&&tr.scrollLeft+w>max+2){const x=tr.scrollLeft;tr.append(tr.firstElementChild);tr.scrollLeft=x-w}
  else if(k<0&&tr.scrollLeft<w-2){const x=tr.scrollLeft;tr.prepend(tr.lastElementChild);tr.scrollLeft=x+w}
  const a=tr.scrollLeft,b=Math.round((a+k*w)/w)*w,T0=performance.now(),D=calm.matches?1:700,id=exBusy=Math.random();
  const f=n=>{if(dead||exBusy!==id)return;const p=Math.min(1,(n-T0)/D);tr.scrollLeft=a+(b-a)*(1-Math.pow(1-p,3));if(p<1)requestAnimationFrame(f);else{exBusy=0;tr.style.scrollSnapType=''}};requestAnimationFrame(f)};
 /* 用户自己滚：停下动画，10 秒内不自己动 */
 const exMine=e=>{const tr=exTrack();if(!tr||!tr.contains(e.target))return;exHold=Date.now()+1e4;if(exBusy){exBusy=0;tr.style.scrollSnapType=''}};
 ['wheel','touchstart','pointerdown'].forEach(n=>el.addEventListener(n,exMine,{passive:true,signal:ac.signal}));
 addEventListener('resize',exFit,sg);
 const exT=setInterval(()=>{const s=el.querySelector('.hm-exs');if(!s||document.hidden||small.matches||calm.matches||Date.now()<exHold||s.matches(':hover')||s.querySelector(':focus-visible')||!vis())return;const r=s.getBoundingClientRect();if(r.bottom>80&&r.top<innerHeight-80)exGo(1)},5000);
 /* 没有 WebGL：留着静态星空图，不换成模块自带的示意图，也不给「打开全图」 */
 const no3d=(()=>{try{const c=document.createElement('canvas');return!(c.getContext('webgl2')||c.getContext('webgl'))}catch(e){return true}})();
 const hint=k=>{const h=el.querySelector('.hm-hint');if(h)h.textContent=k?T[k][L]:''};
 /* 离开全景时给「回到全景」；再点同一条新闻、点新闻栏空白处，也回全景 */
 const aim=id=>{want=id||'';const b=el.querySelector('[data-all]'),h=el.querySelector('.hm-hint');if(b)b.hidden=!want||small.matches;if(h)h.hidden=!!want};
 const home=()=>{aim('');if(G)G.reset()};
 const json=u=>fetch(u,{cache:'no-cache'}).then(r=>{if(!r.ok)throw new Error(u+' '+r.status);return r.json()});
 function loadMap(){if(no3d)return Promise.resolve(null);return job||(job=(async()=>{hint('hintLoad');
  const work=(async()=>{MOD[lang]=MOD[lang]||Promise.all([add('link',{rel:'stylesheet',href:gu.css}),add('script',{src:gu.js})].concat(L?add('script',{src:gu.en}):[])).catch(e=>{MOD[lang]=null;throw e});
   const[,gd,ly]=await Promise.all([MOD[lang],json(gu.data),json(gu.layout).catch(()=>null)]);if(dead)return null;const g2=L?window.AISS_GEN.data(gd,data.hot):gd;
   const box=el.querySelector('.hm-live');G=window.AisecGraph.mount(box,g2,{layout:ly,linkBase:'',linkTarget:'_self',analysisUrl:'/analysis',onStats:o.onStats||null,onSelect:n=>aim(n&&n.id),onFullscreen:on=>{document.body.classList.toggle('hm-full',on);if(!on)el.classList.remove('hm-deep')}});if(L)obs.push(window.AISS_GEN.watch(box));if(calm.matches&&G.setAutoRotate)G.setAutoRotate(false);return G})();
  const g=await Promise.race([work,new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),20000))]);if(!g)return null;el.querySelector('.hm-pane').classList.add('hm-up');hint(small.matches?'':'hint');if(o.onGraph)o.onGraph(g);return g})().catch(e=>{console.warn('安全洞察图谱没有加载出来',e);job=null;hint('hintFail');return null}))}
 /* 手机首页不放图谱：只有从分享链接 /#graph 进来时才显示，关掉全图就收起 */
 const full=()=>{if(small.matches&&!no3d)el.classList.add('hm-deep');return loadMap().then(g=>{if(g&&!dead&&!document.body.classList.contains('hm-full')){document.body.classList.add('hm-full');g.enterFullscreen()}else if(!g)el.classList.remove('hm-deep');return g})};
 /* 分享链接 /#graph=<点>：打开全图并选中这个点；/#graph（短链 /graph）只打开全图 */
 const goHash=()=>setTimeout(()=>{const m=/^#graph(?:=([^&]+))?$/.exec(location.hash);if(!m||dead||!vis())return;let id='';try{id=decodeURIComponent(m[1]||'')}catch(e){}full().then(g=>{if(g&&id&&(!g.nodeById||g.nodeById(id)))g.select(id)})},0);
 addEventListener('hashchange',goHash,sg);
 const key=data.v+lang;if(el.dataset.v!==key){el.innerHTML=render(data,lang);el.dataset.v=key}
 exFit();
 el.addEventListener('click',e=>{const xa=e.target.closest('[data-ex]');if(xa){exHold=Date.now()+1e4;exGo(+xa.dataset.ex);return}const lw=e.target.closest('[data-law]');if(lw){const nv=lw.closest('.hm-hz'),k=+lw.dataset.law;nv.querySelectorAll('[data-law]').forEach((x,j)=>x.setAttribute('aria-pressed',j===k));nv.querySelectorAll('.hm-hp').forEach((x,j)=>x.classList.toggle('hm-hv',j===k));return}const mt=!e.target.closest('a')&&e.target.closest('.hm-mt'),n=mt?mt.previousElementSibling:e.target.closest('[data-news]'),b=e.target.closest('[data-board]');
  if(n){const i=+n.dataset.news;el.querySelectorAll('.hm-it').forEach((li,j)=>{li.classList.toggle('hm-on',i===j);li.firstElementChild.setAttribute('aria-expanded',i===j)});const id=data.hot[i].g;if(small.matches)return;if(want&&(want===id||!id))home();else if(id){want=id;loadMap().then(g=>{if(g&&want===id&&(!g.nodeById||g.nodeById(id)))g.select(id);else if(want===id)aim('')})}}
  else if(e.target.closest('[data-all]')||(want&&e.target.closest('.hm-news')&&!e.target.closest('a,button')&&!String(getSelection())))home();
  else if(b){const c=document.getElementById(b.getAttribute('aria-controls')),op=c.hidden;c.hidden=!op;b.setAttribute('aria-expanded',op);b.textContent=op?b.dataset.hide:b.dataset.show}
  else if(e.target.closest('[data-open]'))full()},sg);
 /* 电脑：文字和静态图先出来，页面空闲了再加载图谱。手机（不放图谱）、省流量、减少动画、首页没在显示：等点了或切过来再加载 */
 const auto=()=>{const c=navigator.connection;if(dead||job||no3d||small.matches||calm.matches||(c&&c.saveData)||!vis())return;(window.requestIdleCallback||(f=>setTimeout(f,600)))(()=>{if(!dead&&vis())loadMap()},{timeout:2500})};
 document.readyState==='complete'?auto():addEventListener('load',auto,sg);goHash();if(no3d){hint('hintNo');el.querySelectorAll('.hm-btn').forEach(b=>{b.hidden=true})}
 return el._pg={auto,loadMap,full,get g(){return G},
  /* 换新数据：图谱不动，其余几块换掉 */
  refresh(d){if(d.v===data.v)return;data=d;const x=document.createElement('div');x.innerHTML=render(d,lang);['.hm-news','.hm-rise','.hm-exs','.hm-tiles','.hm-bds'].forEach(q=>{const a=el.querySelector(q),b=x.querySelector(q);if(a&&b){if(q==='.hm-rise')b.classList.add('hm-still');a.replaceWith(b)}});exBusy=0;exFit();el.dataset.v=d.v+lang},
  off(){dead=true;clearInterval(exT);ac.abort();obs.forEach(m=>m.disconnect());if(G&&G.destroy)try{G.destroy()}catch(e){}document.body.classList.remove('hm-full');el._pg=null}}}
const api={render,mount,T};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.AISS_PG=Object.assign(window.AISS_PG||{},{home:api});
})();
