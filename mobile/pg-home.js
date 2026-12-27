/* 首页「夜空一体」（2026-12-25 P31225，Claude Design 定稿移植）。render(data, lang, open) 是纯函数，服务器直出和浏览器用同一份；mount() 只在浏览器用。
   数据由 _dev/collector/pages.js 的 home() 生成（/pg/home.json），电脑版、手机版同一份。颜色：分类四色同安全动态页（红 = 漏洞与事件），琥珀只给 14 天内到期 */
(function(){'use strict';
const N='target="_blank" rel="noopener"';
const T={
 brand:['全球 AI 安全洞察','Global AI Security Insight'],h1:['近 {n} 小时最受关注','Most covered in the past {n} hours'],by:['图：','Image: '],outlets:['{n} 家报道','{n} outlets'],detail:['看详情','Details'],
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
/* 法规日期条「日出」（2026-12-27 SR1227，Claude Design 定稿）：从太空看日出，整条弧线发光，下面全黑；弧线上不放任何标记，日期是弧线下沿垂下的刻度。
   strip 是纯函数，服务器和浏览器共用；mountStrip 只在看不见时停掉动画。不量尺寸：SVG 只横向拉伸，圆点和文字 left 用百分比、top 用像素 */
const LS=(()=>{
const T={nav:['接下来的法规日期','Upcoming law dates'],days:['天后','days'],day:['天后','day'],today:['今天','Today'],soon:['14 天以内','Within 14 days'],later:['更晚','Later'],
 many:['{x}法规','{k} laws: {x}'],one:['{r} {k} 部','{r} {k}'],more:[' 等 {k} 部',' and {k} more'],mixed:['到期或生效','Due or in force'],tick:['短刻度一天，长刻度一周，最长的是每月 1 日','Short tick: a day. Long tick: a week. Longest: the 1st of a month']};
const RG={cn:['中国','China'],us:['美国','US'],eu:['欧盟','EU'],apac:['亚太','APAC'],intl:['其他','Other']},MON='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' '),DAY=864e5;
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),f1=x=>+x.toFixed(1),f2=x=>+x.toFixed(2),ms=d=>Date.parse(String(d).slice(0,10)),PAD=.033;
/* 估算文字宽度（字号的倍数），只用来决定说明能不能占两行，估大不估小 */
const em=s=>[...s].reduce((a,c)=>a+(c>'\u2e80'?1:c===' '?.3:/[A-Zmw@%]/.test(c)?.78:.6),0);
/* 同一天的合成一条；最多 5 条（和原来的规则一样） */
function group(laws,today,L){const by={},rg=r=>RG[r]?RG[r][L]:'',sep=L?', ':'、',t=(k,o)=>T[k][L].replace(/\{(\w+)\}/g,(m,x)=>o[x]);
 (laws||[]).forEach(l=>{const n=l.d?Math.round((ms(l.d)-ms(today))/DAY):l.n;if(!(n>=0))return;(by[n]=by[n]||[]).push(l)});
 return Object.keys(by).map(Number).sort((a,b)=>a-b).slice(0,5).map(n=>{const a=by[n].slice().sort((p,q)=>(q.k||1)-(p.k||1)),o=a[0],k=a.reduce((s,l)=>s+(l.k||1),0),c=String(o.t||'').split('：');
  const what=l=>L?l.whatEn||'':l.what||String(l.t||'').split('：').slice(1).join('：');let name=L?o.nameEn||o.en||o.name||c[0]:o.name||c[0],w=what(o);
  if(a.length>1){const m={};a.forEach(l=>{m[l.r]=(m[l.r]||0)+(l.k||1)});name=t('many',{k,x:Object.keys(m).filter(rg).map(r=>t('one',{r:rg(r),k:m[r]})).join(sep)||(L?k:k+' 部')});w=a.every(l=>what(l)===w)?w:T.mixed[L]}
  else if(k>1&&!(L?/\b(more|laws)\b/i:/\d+ ?部/).test(name))name+=t('more',{k:L?k-1:k});
  return{n,k,name,what:w,d:o.d||new Date(ms(today)+n*DAY).toISOString().slice(0,10),id:a.length>1?'':o.id,soon:n<=14}})}

/* ---- 日出。五层光从里到外叠起来：越靠里越短越白，越靠外越长越橙红；最外一层一直铺到左右边缘。
   动画就是从里到外依次亮起，不移动任何东西。o：w 画布宽，h 高，up 光晕往上多画多少，top 弧顶，s 弧高，k 光晕高度的倍数，id 渐变编号
   每层：g 横向多宽（占整条的比例，钟形），f 两端留多少，b 线多粗，c 线色，E 光晕多高，p 光晕 [[不透明度, 衰减距离]…] 相加，q 光晕颜色由近到远 ---- */
const LIT=[
 {g:.27,f:.92,b:2.2,c:[255,140,64],E:224,p:[[.4,12],[.52,58]],q:[[255,134,62],[232,86,48],[158,50,62],[72,34,88]]},
 {g:.23,f:.28,b:2.1,c:[255,176,90],E:224,p:[[.32,12],[.3,56]],q:[[255,172,88],[250,120,60],[190,72,68],[92,46,100]]},
 {g:.185,f:0,b:2.7,c:[255,216,148],E:220,p:[[.4,11],[.25,50]],q:[[255,212,140],[255,156,80],[222,100,72],[110,60,100]]},
 {g:.14,f:0,b:3.5,c:[255,240,206],E:200,p:[[.5,10],[.26,44]],q:[[255,234,186],[255,186,108],[240,128,80],[130,70,100]]},
 {g:.092,f:0,b:4.4,c:[255,253,244],E:160,p:[[.66,9],[.24,36]],q:[[255,251,236],[255,220,160],[255,160,100],[170,90,100]]}];
/* 弧线正中往夜空里散开的一大片光，横向一直过了左右边缘 */
const HALO={p:[[.4,.16],[.5,.46]],q:[[255,226,176],[246,140,82],[150,66,92],[56,40,110]]};
/* 弧线下沿的暖光：16px 内淡到黑 */
const WARM=[[0,.8],[2,.5],[5,.24],[9,.09],[13,.025],[16,0]];
/* 平滑的衰减：几条指数曲线相加，到外沿时连同斜率一起归零，所以没有色带和硬边。x 0–1 */
const fade=(p,x,E)=>p.reduce((a,q)=>a+q[0]*Math.exp(-x*E/q[1]),0)*(1-x*x)**2,mixc=(q,x)=>{const v=Math.sqrt(x)*(q.length-1),i=Math.min(q.length-2,v|0);return q[i].map((c,k)=>Math.round(c+(q[i+1][k]-c)*(v-i))).join()};
const FALL=[0,.008,.018,.032,.05,.075,.105,.14,.185,.24,.3,.37,.45,.54,.64,.75,.87,1];
const geo=o=>{const R=(o.w*o.w/4+o.s*o.s)/(2*o.s),cy=o.top+R;return{R,cy,Y:u=>cy-Math.sqrt(R*R-(o.w*(u-.5))**2)}};
function sun(o){const{R,cy,Y}=geo(o),W=o.w,V=`0 ${-o.up} ${W} ${o.h+o.up}`,y0=f2(Y(0)),edge=`M0 ${y0}A${f2(R)} ${f2(R)} 0 0 1 ${W} ${y0}`,all=`M0 ${-o.up}H${W}V${o.h}H0Z`;
 const st=(p,c,a)=>`<stop offset="${+p.toFixed(5)}" stop-color="${c}"${a==null?'':` stop-opacity="${+a.toFixed(3)}"`}/>`,svg=(c,d,b)=>`<svg class="${c}" viewBox="${V}" preserveAspectRatio="none" aria-hidden="true">${d?`<defs>${d}</defs>`:''}${b}</svg>`;
 const layer=(l,k)=>{const id=k+'-'+o.id,E=l.E*o.k,bell=u=>l.f+(1-l.f)*Math.exp(-(((u-.5)/l.g)**2)/2),m=[];for(let i=0;i<=24;i++){const u=i/24;m.push(st(u,'#fff',Math.max(0,bell(u)-(l.f?0:Math.exp(-((.5/l.g)**2)/2)))))}
  /* 线本身是一弯月牙：上沿就是弧线，下沿正中厚、两边薄 */
  const pt=[];for(let i=0;i<=40;i++){const u=1-i/40;pt.push(`${f1(W*u)} ${f2(Y(u)+.5+l.b*o.b*(l.f?bell(u):Math.exp(-(((u-.5)/(l.g*1.5))**2)/2)))}`)}
  const stops=WARM.slice().reverse().map(q=>st((R-q[0])/(R+E),`rgb(${l.q[0]})`,q[1]*fade(l.p,0,1))).concat(FALL.map(x=>st((R+x*E)/(R+E),`rgb(${mixc(l.q,x)})`,fade(l.p,x,l.E)))).join('');
  return svg('hm-zr hm-zr'+k,`<radialGradient id="hm-zr${id}" gradientUnits="userSpaceOnUse" cx="${W/2}" cy="${f2(cy)}" r="${f2(R+E)}">${stops}</radialGradient><linearGradient id="hm-zx${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${W}" y2="0">${m.join('')}</linearGradient><mask id="hm-zk${id}" maskUnits="userSpaceOnUse" x="0" y="${-o.up}" width="${W}" height="${o.h+o.up}"><path d="${all}" fill="url(#hm-zx${id})"/></mask>`,
   `<g mask="url(#hm-zk${id})"><path d="${all}" fill="url(#hm-zr${id})"/><path d="M0 ${f2(Y(0)-.5)}A${f2(R)} ${f2(R)} 0 0 1 ${W} ${f2(Y(0)-.5)}L${pt.join('L')}Z" fill="rgb(${l.c})"/></g>`)};
 const ry=o.top+o.up,rx=W*.66,halo=svg('hm-zg',`<radialGradient id="hm-zg-${o.id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${W/2} ${o.top}) scale(${rx} ${ry})">${FALL.map(x=>st(x,`rgb(${mixc(HALO.q,x)})`,fade(HALO.p,x,1))).join('')}</radialGradient>`,`<path d="${all}" fill="url(#hm-zg-${o.id})"/>`);
 return`<div class="hm-zs" aria-hidden="true"><div class="hm-zb">${halo}</div>${svg('hm-zv','',`<path d="${edge}V${o.h}H0Z"/><path class="hm-ze" d="${edge}"/>`)}${LIT.map((l,i)=>layer(l,5-i)).join('')}</div>`}

/* ---- 刻度（今天到第一个日期之间的单独一组 hm-zka，最窄一档不画，免得碰到大字）：短的一天，中等的是每周一，最长的是每月 1 日。相隔超过 day 天的一段不画一天一格。同时算出月份写在哪 ---- */
function scale(I,X,x0,today,o,L){const{R,cy}=geo(o),t0=ms(today),W=o.w,a=['','','','','',''],lab=[];
 const seg=(u,h,d,k)=>{const q=Math.asin(W*(u-.5)/R),p=r=>`${f1(W/2+(R-r)*Math.sin(q))} ${f1(cy-(R-r)*Math.cos(q))}`;a[k]+=`M${p(d)}L${p(d+h)}`};
 const at=n=>new Date(t0+n*DAY),mon=(u,q,j)=>lab.push({u,j,s:L?MON[q.getUTCMonth()]:q.getUTCMonth()+1+' 月'});
 I.forEach((i,j)=>{const z=j?0:3,p=j?I[j-1].n:0,m=i.n-p,A=j?X[j-1]+o.gap:x0+.005,B=X[j]-o.gap,wk=(B-A)*o.min*7/m>=3.9;/* 隔得太久时不画每周一，免得挤成一片 */
  for(let k=1;k<m;k++){const q=at(p+k),u=A+(B-A)*k/m;if(q.getUTCDate()===1){seg(u,o.t[2],o.d,2+z);if(j)mon(u,q,-1)}else if(q.getUTCDay()===1){if(wk)seg(u,o.t[1],o.d,1+z)}else if(m<=o.day)seg(u,o.t[0],o.d,z)}
  if(j&&o.mon&&at(i.n).getUTCDate()===1)mon(X[j],at(i.n),j)});
 if(I[0].n)seg(x0,o.t[1],o.d,1);
 return{svg:`<svg class="hm-zk" viewBox="0 0 ${W} ${o.h}" preserveAspectRatio="none" aria-hidden="true"><g>${[0,1,2].map(k=>`<path d="${a[k]}"/>`).join('')}</g><g class="hm-zka">${[3,4,5].map(k=>`<path d="${a[k]}"/>`).join('')}</g></svg>`,lab}}
/* 手机的刻度：正中是最近的那个日期，往两边一格一天，每周一长一些，每月 1 日最亮 */
function days(d,o){const{R,cy}=geo(o),W=o.w,a=['','',''];
 for(let k=-10;k<=10;k++){if(!k)continue;const q=new Date(ms(d)+k*DAY),c=q.getUTCDate()===1?2:q.getUTCDay()===1?1:0,w=Math.asin(W*k*.044/R),p=r=>`${f1(W/2+(R-r)*Math.sin(w))} ${f1(cy-(R-r)*Math.cos(w))}`;a[c]+=`M${p(o.d)}L${p(o.d+o.t[c])}`}
 return`<svg class="hm-zk" viewBox="0 0 ${W} ${o.h}" preserveAspectRatio="none" aria-hidden="true"><g>${a.map(x=>`<path d="${x}"/>`).join('')}</g></svg>`}
/* 月份挤不下时隔着写：按三档最窄宽度分别挑，挑中的带 hm-za / hm-zm / hm-zc */
const TIER=[[1130,'a'],[820,'m'],[600,'c']];
function months(lab,Y){const keep=TIER.map(([w])=>{const on=lab.filter(l=>l.j>=0);lab.forEach(l=>{if(l.j<0&&on.every(k=>Math.abs(k.u-l.u)*w>=(k.j<0?42:66)))on.push(l)});return on});
 return lab.map(l=>{const c=TIER.filter((t,i)=>keep[i].includes(l)).map(t=>' hm-z'+t[1]).join('');return c?`<span class="hm-zl${c}${l.j<0?'':l.u>.5?' hm-zll':' hm-zlr'}" style="--x:${f2(l.u*100)}%;--y:${f1(Y(l.u))}px">${l.s}</span>`:''}).join('')}

function strip(laws,today,lang){const L=lang==='en'?1:0,Q=L?'?lang=en':'',CAL=L?'/laws?lang=en':'/calendar',I=group(laws,today,L),n=I.length;if(!n)return'<nav class="hm-rise hm-hz" hidden></nav>';
 const yr=d=>+d.slice(0,4),date=(i,j)=>{const y=yr(i.d),m=+i.d.slice(5,7),q=+i.d.slice(8,10),ny=y!==(j?yr(I[j-1].d):yr(today));return L?`${MON[m-1]} ${q}${ny?', '+y:''}`:`${ny?y+' 年 ':''}${m} 月 ${q} 日`};
 const unit=i=>T[i.n===1?'day':'days'][L],big=i=>i.n?`<b${i.n>99?' class="hm-z3"':''}>${i.n}</b><small>${unit(i)}</small>`:`<b class="hm-z0">${T.today[L]}</b>`,href=i=>i.id?'/law/'+encodeURIComponent(i.id)+Q:CAL,full=i=>i.name+(i.what?(L?': ':'：')+i.what:'');
 const say=(i,j)=>esc(`${i.n?i.n+' '+unit(i):T.today[L]}${L?', ':'，'}${date(i,j)}${L?'. ':'，'}${full(i)}`),X=I.map((i,j)=>PAD+(1-2*PAD)*(j+.5)/n);
 const both=I.some(i=>i.soon)&&I.some(i=>!i.soon),key=both?`<span class="hm-zq"><i class="hm-zd"></i>${T.soon[L]}<i class="hm-zd hm-zo"></i>${T.later[L]}</span>`:'',head=k=>`<p class="hm-zh"><a href="${CAL}">${T.nav[L]} ›</a>${k}</p>`,dot=i=>`<i class="hm-zd${i.soon?'':' hm-zo'}"></i>`;
 /* 电脑 */
 const D={min:820,w:1200,h:224,up:224,top:36,s:60,k:1,b:1,id:'d',gap:.0175,day:30,d:6,t:[6,11,15],mon:1},g=geo(D),x0=.021,K=scale(I,X,x0,today,D,L);
 /* 名字确定只占一行的，说明可以占两行 */
 const two=(i,j)=>TIER.map(([w,c],k)=>em(i.name)*(j?[15,14,13.5]:[18,16,15])[k]<Math.min(j?360:520,w*(1-2*PAD)/n-(j?22:-4))?' hm-w'+c:'').join('');
 const desk=I.map((i,j)=>`<a class="hm-zi${j?'':' hm-zf'}${two(i,j)}" href="${href(i)}" title="${esc(full(i))}" aria-label="${say(i,j)}" style="--x:${f2(X[j]*100)}%;--y:${f1(g.Y(X[j]))}px">${dot(i)}<span class="hm-zx"><span class="hm-zn"><span>${big(i)}</span><time>${date(i,j)}</time></span><span class="hm-zm1">${esc(i.name)}</span><span class="hm-zw">${esc(i.what)}</span></span></a>`).join('');
 const now=I[0].n?`<span class="hm-zl hm-za hm-zm hm-zl0" style="--x:${x0*100}%;--y:${f1(g.Y(x0))}px">${T.today[L]}</span>`:'';
 /* 手机：只写最近的一条，点在弧线正中；其余日期点标题进合规日历 */
 const P={min:320,w:390,h:200,up:80,top:15,s:22,k:.42,b:.8,id:'p',d:5,t:[5,8,8]},i0=I[0];
 return`<nav class="hm-rise hm-hz" aria-label="${T.nav[L]}"><div class="hm-zp1" style="--n:${n}" title="${T.tick[L]}">${sun(D)}<div class="hm-zj">${K.svg}${months(K.lab,g.Y)}${now}</div>${head(key)}${desk}</div><div class="hm-zp2">${head('')}<div class="hm-za1">${sun(P)}<div class="hm-zj" aria-hidden="true">${days(i0.d,P)}<span class="hm-zu" style="--x:50%;--y:${f1(geo(P).Y(.5))}px"><i class="hm-zd"></i></span></div><a class="hm-zy" href="${href(i0)}" title="${esc(full(i0))}"><span class="hm-zn"><span>${big(i0)}</span><time>${date(i0,0)}</time></span><span class="hm-zm1">${esc(i0.name)}</span><span class="hm-zw">${esc(i0.what)}</span></a></div></div></nav>`}

/* el 是 .hm 或包着这一条的任何元素；这一条被换掉之后要先 off() 再调一次 */
function mountStrip(el){const nav=el&&(el.matches('.hm-hz')?el:el.querySelector('.hm-hz'));if(!nav||nav.hidden)return()=>{};let seen=true;
 const set=()=>nav.classList.toggle('hm-zstop',!seen||document.hidden),io=typeof IntersectionObserver==='function'?new IntersectionObserver(e=>{seen=e[e.length-1].isIntersecting;set()}):null;
 if(io)io.observe(nav);document.addEventListener('visibilitychange',set);
 return()=>{if(io)io.disconnect();document.removeEventListener('visibilitychange',set);nav.classList.remove('hm-zstop')}}
return{strip,mountStrip}})();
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
 const hero=`<section class="hm-hero"><div class="hm-news"><h1 class="h1x hm-h1" data-h1="home"><b>${t('brand')}</b> ${t('h1',{n:d.hours||48})}</h1><ol>${news}</ol></div>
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
 let offStrip=LS.mountStrip(el);
 exFit();
 el.addEventListener('click',e=>{const xa=e.target.closest('[data-ex]');if(xa){exHold=Date.now()+1e4;exGo(+xa.dataset.ex);return}const mt=!e.target.closest('a')&&e.target.closest('.hm-mt'),n=mt?mt.previousElementSibling:e.target.closest('[data-news]'),b=e.target.closest('[data-board]');
  if(n){const i=+n.dataset.news;el.querySelectorAll('.hm-it').forEach((li,j)=>{li.classList.toggle('hm-on',i===j);li.firstElementChild.setAttribute('aria-expanded',i===j)});const id=data.hot[i].g;if(small.matches)return;if(want&&(want===id||!id))home();else if(id){want=id;loadMap().then(g=>{if(g&&want===id&&(!g.nodeById||g.nodeById(id)))g.select(id);else if(want===id)aim('')})}}
  else if(e.target.closest('[data-all]')||(want&&e.target.closest('.hm-news')&&!e.target.closest('a,button')&&!String(getSelection())))home();
  else if(b){const c=document.getElementById(b.getAttribute('aria-controls')),op=c.hidden;c.hidden=!op;b.setAttribute('aria-expanded',op);b.textContent=op?b.dataset.hide:b.dataset.show}
  else if(e.target.closest('[data-open]'))full()},sg);
 /* 电脑：文字和静态图先出来，页面空闲了再加载图谱。手机（不放图谱）、省流量、减少动画、首页没在显示：等点了或切过来再加载 */
 const auto=()=>{const c=navigator.connection;if(dead||job||no3d||small.matches||calm.matches||(c&&c.saveData)||!vis())return;(window.requestIdleCallback||(f=>setTimeout(f,600)))(()=>{if(!dead&&vis())loadMap()},{timeout:2500})};
 document.readyState==='complete'?auto():addEventListener('load',auto,sg);goHash();if(no3d){hint('hintNo');el.querySelectorAll('.hm-btn').forEach(b=>{b.hidden=true})}
 return el._pg={auto,loadMap,full,get g(){return G},
  /* 换新数据：图谱不动，其余几块换掉 */
  refresh(d){if(d.v===data.v)return;data=d;const x=document.createElement('div');x.innerHTML=render(d,lang);['.hm-news','.hm-rise','.hm-exs','.hm-tiles','.hm-bds'].forEach(q=>{const a=el.querySelector(q),b=x.querySelector(q);if(a&&b){if(q==='.hm-rise')b.classList.add('hm-still');a.replaceWith(b)}});offStrip();offStrip=LS.mountStrip(el);exBusy=0;exFit();el.dataset.v=d.v+lang},
  off(){dead=true;offStrip();clearInterval(exT);ac.abort();obs.forEach(m=>m.disconnect());if(G&&G.destroy)try{G.destroy()}catch(e){}document.body.classList.remove('hm-full');el._pg=null}}}
const api={render,mount,T};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.AISS_PG=Object.assign(window.AISS_PG||{},{home:api});
})();
