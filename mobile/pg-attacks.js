/* 攻击手法地图「逐案对照」。一行一起事件，一列一种手法；手机另排。
   render(data, lang, state) 是纯函数，服务器和浏览器同一份；列数、列位、分组、起数都从数据算，没有写死的坐标。
   颜色按步骤分，年份只用分组标题。日期格的底色是事件类别，和安全大事记同一套颜色。数据由 _dev/collector/atlas.js 的 data() 给 */
(function(){'use strict';
const N='target="_blank" rel="noopener"',AI=['T0116','T0117'];/* 「AI 自己动手」= 用过其中任何一个手法 */
const CAT={attack:['AI 用于攻击','AI used in attacks'],vuln:['模型与应用漏洞','Model & app flaws'],leak:['数据泄露','Data leaks'],fake:['深度伪造与诈骗','Deepfakes & fraud'],agent:['智能体失控','Agents out of control'],supply:['供应链与基础设施','Supply chain & infra']};/* 颜色在 pg-attacks.css 的 .at-k-*，同电脑版 IC_CATS */
const T={
 say:['{a} 起事件，最多从「{t}」进来，{n} 起','{a} incidents. Top way in: {t} ({n})'],
 route:['最常一起出现：{x}，各 {n} 起。','Most often together: {x} ({n} each).'],
 legend:['一行是一起事件。连线只表示它用到了这些手法，不代表先后。日期的底色是事件类别，和安全大事记一致。标题变淡的，没有用到所选的手法。','One row is one incident. The line shows techniques used, not their order in time. The date color is the incident category, as in the incident log. Faded titles did not use the selected technique.'],
 legendM:['圆点表示这起事件用到了这一步，数字是用了几个手法，不代表先后。日期的底色是事件类别。','A dot means the incident used that step. A number is how many techniques. Not an order in time. The date color is the category.'],
 map:['事件与手法对照表','Incidents by technique'],cols:['手法','Techniques'],steps:['攻击步骤','Attack steps'],
 filter:['筛选事件','Filter incidents'],byCat:['按类别','By category'],byTime:['按时间','By time'],all:['全部','All'],before:['{y} 及以前','{y} and earlier'],ai:['AI 自己动手','AI acting alone'],
 nInc:['{n} 起','{n} incidents'],colN:['{t}，{n} 起事件','{t}, {n} incidents'],used:['用到 {n} 个手法','{n} techniques'],
 step:['{s}这一步，{n} 起事件用过','Step: {s}. Used in {n} incidents'],stepF:['{s}这一步，{n} 起事件用过（{f}）','Step: {s}. Used in {n} incidents ({f})'],
 how:['怎么防','How to defend'],which:['哪些事件用过','Incidents that used it'],list:['事件','Incidents'],more:['再看 {n} 起','{n} more'],
 none:['「{f}」里没有事件用过这个手法。','No incidents under “{f}” used this technique.'],seeAll:['看全部 {n} 起','See all {n} incidents'],
 allT:['全部事件','All incidents'],allW:['点一列看这个手法怎么防，点一行看这起事件用了什么。','Pick a column to see how to defend, or a row to see what an incident used.'],
 allM:['点一个手法，看它是什么、怎么防。','Pick a technique to see what it is and how to defend.'],
 back:['返回','Back'],order:['按步骤归类，不代表确切的先后。','Grouped by step, not an exact timeline.'],page:['看大事记原文','Open in incident log'],
 atlas:['ATLAS 收录','In ATLAS'],link:['这个手法的链接','Link to this technique'],
 usedBy:['用过「{t}」的事件','Incidents that used {t}'],
 un:['另外 {n} 起没有归入手法','{n} more incidents have no technique'],un_bug:['程序缺陷、配置失误或误用','Bugs, misconfiguration or misuse'],un_self:['智能体自己闯祸','Agents causing damage on their own'],un_find:['研究发现','Research findings'],un_todo:['还没归类','Not mapped yet'],
 src:['手法名称与定义来自 {a}，中文为本站翻译。标「ATLAS 收录」的事件照官方归类，其余由本站按大事记正文归类。防护建议参考 ATLAS 缓解措施，本站改写并补充。','Technique names and definitions come from {a}. Incidents marked "In ATLAS" follow its mapping; we mapped the rest from our incident log. Defense tips adapt ATLAS mitigations.'],
 /* 步骤短名：格子窄时和手机上用。没有短名的步骤用全名 */
 s_prep:['准备','Prepare'],s_entry:['进入','Get in'],s_run:['执行','Execute'],s_cred:['凭据','Keys'],s_take:['取数据','Steal'],s_harm:['损失','Harm']};
// 竖排列名里的英文字母正着放，一个字母占一格，和汉字对齐
const upr=s=>esc(s).replace(/ ?\b([A-Z]{2,5})\b ?/g,(m,w)=>w.replace(/./g,'<i class="at-up">$&</i>'));
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const qs=L=>L?'?lang=en':'';
function tools(lang){const L=lang==='en'?1:0;return{L,t:(k,o)=>T[k][L].replace(/\{(\w+)\}/g,(m,x)=>o&&o[x]!=null?o[x]:'').replace(/\b1 (incident|technique)s\b/g,'1 $1')}}

/* ---- 数据整理：手法里的事件清单 → 事件列表、步骤、列位 ---- */
function model(d,L){const by={},inc={},t=tools(L?'en':'zh').t;
 d.techniques.forEach(x=>{if(!x.incidents.length)return;by[x.id]={id:x.id,s:x.stage,name:L?x.en:x.zh,what:L?x.whatEn:x.what,def:L?x.defendEn:x.defend,n:x.incidents.length};
  x.incidents.forEach(i=>{const e=inc[i.id]=inc[i.id]||{id:i.id,d:i.date,k:CAT[i.cat]?i.cat:'',t:L?i.titleEn:i.title,T:[],why:{},atlas:i.officialAtlasCase};if(!e.why[x.id]&&!e.T.includes(x.id)){e.T.push(x.id);e.why[x.id]=L?i.whyEn:i.why}})});
 const list=Object.values(inc).sort((a,b)=>a.d<b.d?1:a.d>b.d?-1:0),top=list.length?+list[0].d.slice(0,4):0;
 list.forEach(e=>{e.y=Math.min(2,top-(+e.d.slice(0,4)));e.ai=e.T.some(x=>AI.includes(x))});
 let u=0;const st=d.stages.map((s,g)=>({id:s.id,g:g%6,name:L?s.en:s.zh,short:T['s_'+s.id]?t('s_'+s.id):(L?s.en:s.zh),tech:Object.values(by).filter(x=>x.s===s.id).sort((a,b)=>b.n-a.n)})).filter(s=>s.tech.length);
 st.forEach((s,i)=>{s.w=Math.max(2,s.tech.length);s.u=u;s.i=i;s.tech.forEach((x,j)=>{x.g=s.g;x.c=u+(s.w-s.tech.length)/2+j+.5;x.si=i});u+=s.w});
 return{by,list,top,st,units:u,en:(st.find(s=>s.id==='entry')||{tech:[]}).tech}}
const yname=(M,k,t)=>k===2?t('before',{y:M.top-2}):String(M.top-k);
const filters=(M,t)=>[['all',t('all'),M.list]].concat([0,1,2].map(k=>[String(k),yname(M,k,t),M.list.filter(e=>e.y===k)]),[['ai',t('ai'),M.list.filter(e=>e.ai)]],Object.keys(CAT).map(k=>['k-'+k,CAT[k][t('all')==='All'?1:0],M.list.filter(e=>e.k===k),k])).filter(g=>g[2].length);
const day=(e,L,s)=>`<span class="at-dt${e.k?' at-k-'+e.k:''}"${e.k?` title="${esc(CAT[e.k][L])}"`:''}>${dd(e.d,L,s)}</span>`;
const first=(M,s,F)=>s.tech.slice().sort((a,b)=>cnt(F,b.id)-cnt(F,a.id)||b.n-a.n);
const cnt=(F,id)=>F.filter(e=>e.T.includes(id)).length;
/* 补全并校正状态 */
function fix(M,S){S=Object.assign({t:M.en[0]?M.en[0].id:null,e:null,f:'all',all:false,un:false,st:null},S);if(S.t===undefined||S.t&&!M.by[S.t])S.t=M.en[0]?M.en[0].id:null;return S}

/* ---- 说明：手法 / 事件 / 全部 三种，电脑和手机共用零件 ---- */
const stepsOf=(M,ev)=>`<ul class="at-steps">${M.st.map(s=>{const a=ev.T.filter(x=>M.by[x].s===s.id);return`<li class="at-g${s.g}${a.length?'':' at-off'}"><span class="at-mut">${esc(s.name)}</span><span>${a.map(x=>`<button type="button" data-k="t:${x}">${esc(M.by[x].name)}</button><span class="at-why">${esc(ev.why[x])}</span>`).join('')}</span></li>`}).join('')}</ul>`;
const orderP=(ev,L,t)=>`<p class="at-mut at-od">${t('order')} <a href="/incidents/${ev.id}${qs(L)}">${t('page')}</a></p>`;
const links=(x,L,t)=>`<p class="at-mut at-lk"><a href="https://atlas.mitre.org/techniques/AML.${x.id}" ${N}>MITRE ATLAS ${x.id}</a><a href="/attacks${qs(L)}#${x.id}">${t('link')}</a></p>`;
const MO=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],dd=(d,L,s)=>{const m=L&&/^(\d{4})-(\d\d)(?:-(\d\d))?$/.exec(d);return!m?(s?d.slice(5):d):MO[m[2]-1]+(m[3]?' '+ +m[3]:'')+(s&&m[3]?'':(m[3]?', ':' ')+m[1])};/* 日期：英文 Dec 24, 2026 */
const meta=(ev,L,t)=>dd(ev.d,L)+(L?', ':'，')+t('used',{n:ev.T.length})+(ev.atlas?(L?', ':'，')+t('atlas'):'');
function stepLine(M,x,n,fl,S,t){const s=M.st[x.si].name;return t(S.f==='all'?'step':'stepF',{s:esc(s),n,f:fl})}
function panel(M,S,F,ev,x,fl,L,t){
 if(ev)return`<button type="button" class="at-tx" data-k="back">← ${x?esc(x.name):t('back')}</button>${ev.k?`<p class="at-kt at-k-${ev.k}">${esc(CAT[ev.k][L])}</p>`:''}<h2 class="at-h3">${esc(ev.t)}</h2><p class="at-mut">${meta(ev,L,t)}</p>${stepsOf(M,ev)}${orderP(ev,L,t)}`;
 const a=x?F.filter(e=>e.T.includes(x.id)):F,cut=S.all?a.length:4-L;
 return`<h2>${x?esc(x.name):S.f==='all'?t('allT'):fl}</h2><p class="at-mut">${x?stepLine(M,x,a.length,fl,S,t):t('nInc',{n:a.length})}</p><p class="at-what">${x?esc(x.what):t('allW')}</p>${x?`<h3 class="at-how">${t('how')}</h3><p class="at-def">${esc(x.def)}</p>`:''}<h3 class="at-lh">${t(x?'which':'list')}</h3>${a.length?`<ul class="at-evs">${a.slice(0,cut).map(e=>`<li><button type="button" data-k="p:${e.id}" title="${esc(e.t)}"><b>${esc(e.t)}</b><span class="at-mut">${dd(e.d,L)}　${x?esc(e.why[x.id]):t('used',{n:e.T.length})}</span></button></li>`).join('')}</ul>`:empty(x,fl,t)}${a.length>cut?`<button type="button" class="at-tx" data-k="all">${t('more',{n:a.length-cut})}</button>`:''}${x?links(x,L,t):''}`}
const empty=(x,fl,t)=>`<p class="at-none">${t('none',{f:fl})}</p><button type="button" class="at-tx" data-k="f:all">${t('seeAll',{n:x.n})}</button>`;

/* ---- 电脑：对照表。横向位置 = 第几格（--c）+ 前面隔了几个步骤（--s），由 CSS 换算，所以能随宽度伸缩 ---- */
const pos=x=>`--c:${x.c};--s:${x.si}`;
function matrix(M,S,F,ev,x,L,t){const hot=x&&!ev?F.filter(e=>e.T.includes(x.id)).length:0,on=e=>ev?e===ev:!hot||e.T.includes(x.id),lit=s=>ev?ev.T.some(k=>M.by[k].s===s.id):x&&x.s===s.id;
 const band=M.st.map(s=>`<i class="at-bd at-g${s.g}" style="--c:${s.u};--s:${s.i};--w:${s.w}"></i>`).join('')+(x&&!ev?`<i class="at-hl at-g${x.g}${hot?'':' at-zero'}" style="${pos(x)}"></i>`:'');
 const fk=F.findIndex(on),G=filters(M,t),cols=M.st.flatMap(s=>s.tech),tab=x?x.id:cols[0].id;let y=-1;
 const rowTab=ev?ev.id:(F[fk<0?0:fk]||{}).id;
 return`<div class="at-mx" style="--n:${M.units};--k:${M.st.length-1}" role="group" aria-label="${t('map')}">
<div class="at-hd"><div class="at-fil" role="group" aria-label="${t('filter')}">${[G.filter(g=>!g[3]),G.filter(g=>g[3])].map(a=>`<div>${a.map(g=>`<button type="button"${g[3]?` class="at-k-${g[3]}"`:''} aria-pressed="${S.f===g[0]}" data-k="f:${g[0]}"><span>${esc(g[1])}</span><b>${g[2].length}</b></button>`).join('')}</div>`).join('')}</div>
<div class="at-tr"><div class="at-bars" role="list" aria-label="${t('steps')}">${M.st.map(s=>`<span role="listitem" class="at-sb at-g${s.g}${lit(s)?' at-lit':''}${s.i?'':' at-s0'}" style="--c:${s.u};--s:${s.i};--w:${s.w}" title="${esc(s.name)}">${esc(s.w<3?s.short:s.name)}</span>`).join('')}</div>
<div class="at-cols" role="group" aria-label="${t('cols')}">${M.st.map(s=>`<i class="at-bd at-g${s.g}" style="--c:${s.u};--s:${s.i};--w:${s.w}"></i>`).join('')}${cols.map(c=>{const n=cnt(F,c.id),p=!ev&&S.t===c.id;return`<button type="button" class="at-cn at-g${c.g}${n?'':' at-nil'}${ev&&ev.T.includes(c.id)?' at-in':''}${c.c>M.units*.6?' at-rt':''}" style="${pos(c)}" aria-pressed="${p}" tabindex="${c.id===tab?0:-1}" data-k="c:${c.id}" data-full="${esc(t('colN',{t:c.name,n}))}" aria-label="${esc(t('colN',{t:c.name,n}))}"><span>${L?esc(c.name):upr(c.name)}</span><b>${n}</b></button>`}).join('')}</div></div></div>
<div class="at-bdy"><div class="at-bg" aria-hidden="true"><div class="at-tr">${band}</div></div>${F.map(e=>{const xs=e.T.map(k=>M.by[k]).sort((a,b)=>a.c-b.c),a=xs[0],b=xs[xs.length-1],h=e.y!==y?`<h2 class="at-yr">${yname(M,y=e.y,t)}</h2>`:'';
  return`${h}<button type="button" class="at-r${on(e)?' at-on':''}" aria-pressed="${e===ev}" tabindex="${e.id===rowTab?0:-1}" data-k="e:${e.id}" data-full="${esc(e.t)}" aria-label="${esc(dd(e.d,L)+' '+(e.k?CAT[e.k][L]+(L?': ':'：'):'')+e.t+(L?', ':'，')+xs.map(q=>q.name).join(L?', ':'、'))}">${day(e,L,1)}<span class="at-nm">${esc(e.t)}</span><span class="at-tr">${xs.length>1?`<i class="at-ln" style="${pos(a)};--w:${b.c-a.c};--v:${b.si-a.si}"></i>`:''}${xs.map(q=>`<i class="at-d at-g${q.g}${x===q&&!ev?' at-big':''}" style="${pos(q)}"></i>`).join('')}</span></button>`}).join('')}</div></div>`}

/* ---- 手机：先看哪种手法最多、怎么防，再看事件走到了哪几步 ---- */
function phone(M,S,F,ev,x,fl,L,t){const G=filters(M,t),cs=M.st.find(s=>s.id===(x?x.s:S.st))||M.st[0],mx=Math.max(...Object.values(M.by).map(q=>q.n)),a=x?F.filter(e=>e.T.includes(x.id)):F,cut=S.all?a.length:5,shown=a.slice(0,cut);
 if(ev&&a.includes(ev)&&!shown.includes(ev))shown.push(ev);
 return`<div class="at-pick"><label class="at-sel"><span>${t('filter')}</span><select data-k="sel">${[['byTime',G.filter(g=>!g[3])],['byCat',G.filter(g=>g[3])]].map(o=>`<optgroup label="${t(o[0])}">${o[1].map(g=>`<option value="${g[0]}"${S.f===g[0]?' selected':''}>${esc(g[1])}${L?' (':'（'}${g[2].length}${L?')':'）'}</option>`).join('')}</optgroup>`).join('')}</select></label>
<div class="at-tabs" role="group" aria-label="${t('steps')}">${M.st.map(s=>`<button type="button" class="at-g${s.g}" aria-pressed="${s===cs}" data-k="s:${s.id}" aria-label="${esc(s.name)}">${esc(s.short)}</button>`).join('')}</div>
<ul class="at-bl">${first(M,cs,F).map(q=>{const E=F.filter(e=>e.T.includes(q.id)).reverse(),o=q===x;return`<li class="at-g${q.g}${o?' at-open':''}"><button type="button" aria-expanded="${o}" data-k="t:${q.id}"><span>${esc(q.name)}</span><b>${E.length}</b><span class="at-dots" style="--m:${mx}">${E.map(()=>'<i></i>').join('')}</span></button>${o?`<div class="at-ans"><h3 class="at-how">${t('how')}</h3><p class="at-def">${esc(q.def)}</p><p class="at-what">${esc(q.what)}</p>${links(q,L,t)}</div>`:''}</li>`}).join('')}</ul>
${x?'':`<p class="at-mut">${t('allM')}</p>`}</div>
<section class="at-ml"><h2>${x?t('usedBy',{t:esc(x.name)}):S.f==='all'?t('allT'):fl}</h2>${a.length?`<div class="at-mh" aria-hidden="true">${M.st.map(s=>`<span>${esc(s.short)}</span>`).join('')}</div><ul>${shown.map(e=>{const n=M.st.map(s=>e.T.filter(k=>M.by[k].s===s.id).length),i=n.findIndex(Boolean),j=n.length-1-n.slice().reverse().findIndex(Boolean),o=e===ev,W=100/n.length;return`<li><button type="button" aria-expanded="${o}" data-k="m:${e.id}"><b>${esc(e.t)}</b><span class="at-mut">${o?day(e,L)+(e.k?'　'+esc(CAT[e.k][L]):'')+(L?', ':'，')+meta(e,L,t).slice(dd(e.d,L).length+(L?2:1)):day(e,L)+(x?'　'+esc(e.why[x.id]):'')}</span><span class="at-sx" aria-hidden="true">${j>i?`<i class="at-ln" style="left:${(W*(i+.5)).toFixed(2)}%;width:${(W*(j-i)).toFixed(2)}%"></i>`:''}${n.map((q,k)=>`<i class="at-g${M.st[k].g} ${q?'at-f':'at-o'}">${q>1?q:''}</i>`).join('')}</span></button>${o?stepsOf(M,e)+orderP(e,L,t):''}</li>`}).join('')}</ul>${a.length>shown.length?`<button type="button" class="at-tx" data-k="all">${t('more',{n:a.length-shown.length})}</button>`:''}<p class="at-mut at-leg">${t('legendM')}</p>`:empty(x,fl,t)}</section>`}

function render(d,lang,state){const{L,t}=tools(lang),M=model(d,L);if(!M.list.length)return`<header class="at-top"><h1 class="h1x" data-h1="attacks">${t('nInc',{n:0})}</h1></header>`;const S=fix(M,state),top=M.en[0],g=filters(M,t).find(q=>q[0]===S.f)||filters(M,t)[0];S.f=g[0];
 const F=g[2],fl=g[1],ev=F.find(e=>e.id===S.e)||null,x=S.t?M.by[S.t]:null,pr={};
 M.list.forEach(e=>e.T.forEach((a,i)=>e.T.slice(i+1).forEach(b=>{if(M.by[a].s!==M.by[b].s)pr[a+'|'+b]=(pr[a+'|'+b]||0)+1})));
 const ps=Object.entries(pr).sort((a,b)=>b[1]-a[1]),best=ps.filter(q=>q[1]===ps[0][1]).slice(0,2),un=d.notMapped||{},ks=['bug','self','find','todo'].filter(k=>(un[k]||[]).length),nu=ks.reduce((s,k)=>s+un[k].length,0);
 const n=x?cnt(F,x.id):F.length,pk=ev?`<b>${esc(ev.t)}</b><span>${ev.T.map(k=>esc(M.by[k].name)).join(' · ')}</span>`:x?`<b>${esc(x.name)} ${n}</b><span>${t('how')}${L?': ':'：'}${esc(x.def)}</span>`:`<b>${S.f==='all'?t('allT'):fl} ${n}</b><span>${t('allW')}</span>`;
 return`<header class="at-top"><h1 class="h1x" data-h1="attacks">${top?t('say',{a:M.list.length,t:esc(top.name),n:top.n}):t('nInc',{n:M.list.length})}</h1>${best.length?`<p class="at-sub">${t('route',{n:best[0][1],x:best.map(q=>q[0].split('|').map(k=>esc(M.by[k].name)).join(' + ')).join(L?'; ':'；')})}</p>`:''}</header>
<p class="at-live" aria-live="polite"></p>
<div class="at-desk"><div class="at-lft">${matrix(M,S,F,ev,x,L,t)}<p class="at-mut at-leg">${t('legend')}</p></div><button type="button" class="at-peek" data-k="peek">${pk}</button><aside class="at-pan" tabindex="-1">${panel(M,S,F,ev,x,fl,L,t)}</aside></div>
<div class="at-mob">${phone(M,S,F,ev,x,fl,L,t)}</div>
<footer class="at-ft">${nu?`<details${S.un?' open':''}><summary>${t('un',{n:nu})}</summary>${ks.map(k=>`<h3>${t('un_'+k)} ${un[k].length}</h3><ul>${un[k].map(q=>`<li><span>${q.d}</span><a href="/incidents/${q.id}${qs(L)}">${esc(L&&q.titleEn||q.t)}</a></li>`).join('')}</ul>`).join('')}</details>`:''}<p>${t('src',{a:`<a href="https://atlas.mitre.org/" ${N}>${esc(d.source)}</a>`})}</p></footer>`}

/* ---------- 浏览器部分 ---------- */
function mount(el,d,o){if(el._pg)el._pg.off();
 const lang=o.lang==='en'?'en':'zh',{L,t}=tools(lang),M=model(d,L),ac=new AbortController(),sg={signal:ac.signal},end=el._pg={off(){ac.abort();el._pg=null}};
 el.innerHTML=render(d,lang,{});if(!M.list.length)return end;
 const hash=()=>{const h=location.hash.slice(1);return M.by[h]?h:null},$=s=>el.querySelector(s);let S=fix(M,{t:hash()||undefined});
 const vis=k=>[...el.querySelectorAll('[data-k]')].find(n=>n.dataset.k===k&&n.getClientRects().length);
 /* 重画两种排法；按过的按钮留在原来的屏幕位置，焦点也留在它上面 */
 function draw(k){const old=k&&vis(k),y=old&&old.getBoundingClientRect().top,b=document.createElement('template');b.innerHTML=render(d,lang,S);['.at-desk','.at-mob'].forEach(s=>$(s).replaceWith(b.content.querySelector(s)));
  const now=k&&vis(k);if(now){now.focus({preventScroll:true});const dy=now.getBoundingClientRect().top-y;if(Math.abs(dy)>1)scrollBy({top:dy,behavior:'instant'})}
  const ev=M.list.find(e=>e.id===S.e),x=M.by[S.t],F=filters(M,t).find(g=>g[0]===S.f);$('.at-live').textContent=ev?ev.t+(L?', ':'，')+t('used',{n:ev.T.length}):x?t('colN',{t:x.name,n:cnt(F[2],x.id)}):F[1]+' '+t('nInc',{n:F[2].length})}
 const url=()=>history.replaceState(history.state,'',location.pathname+location.search+(S.t?'#'+S.t:''));
 function go(k){const i=k.indexOf(':'),a=i<0?k:k.slice(0,i);let v=k.slice(i+1);
  if(a==='c'||a==='t'){const same=S.t===v&&!S.e;S.st=M.by[v].s;S.t=same?null:v;S.e=null;S.all=false;url()}
  else if(a==='s'){const F=filters(M,t).find(g=>g[0]===S.f)[2];S.st=v;S.t=first(M,M.st.find(s=>s.id===v),F)[0].id;S.e=null;S.all=false;url()}
  else if(a==='e'||a==='p'||a==='m')S.e=S.e===v?null:v;
  else if(a==='back')S.e=null;else if(a==='all')S.all=true;
  else if(a==='f'){if(S.f===v&&v.startsWith('k-'))v='all';S.f=v;S.all=false;const F=filters(M,t).find(g=>g[0]===v)[2];if(!F.some(e=>e.id===S.e))S.e=null}
 }
 el.addEventListener('click',e=>{const b=e.target.closest('[data-k]');if(!b||b.tagName==='SELECT')return;const k=b.dataset.k,inP=!!b.closest('.at-pan'),inS=!!b.closest('.at-steps');
  if(k==='peek'){const p=$('.at-pan');p.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth',block:'start'});p.focus({preventScroll:true});return}
  const was=S.e;go(k);
  if(k==='all'){const i=b.closest('.at-pan')?'.at-pan .at-evs button':'.at-ml>ul>li>button',c=el.querySelectorAll(i).length;draw();const q=el.querySelectorAll(i)[c];if(q)q.focus({preventScroll:true})}
  else if(inP){draw();const q=$(k==='back'?'.at-pan [data-k="p:'+was+'"]':'.at-pan button')||$('.at-pan');q.focus({preventScroll:true})}
  else if(inS){draw();const q=vis(k);if(q){q.focus({preventScroll:true});q.scrollIntoView({block:'center'})}}
  else draw(k)},sg);
 el.addEventListener('change',e=>{if(e.target.dataset.k==='sel'){go('f:'+e.target.value);draw('sel')}},sg);
 el.addEventListener('toggle',e=>{if(e.target.tagName==='DETAILS')S.un=e.target.open},{capture:true,signal:ac.signal});
 /* 列名用左右键、事件行用上下键移动，Home / End 到头尾；Esc 取消选中的事件 */
 el.addEventListener('keydown',e=>{const c=e.target.closest('.at-cn,.at-r');if(e.key==='Escape'&&S.e){const k='e:'+S.e;S.e=null;draw(vis(k)?k:'m:'+k.slice(2));return}if(!c)return;
  const col=c.classList.contains('at-cn'),A=[...el.querySelectorAll(col?'.at-cn':'.at-r')],i=A.indexOf(c),j={[col?'ArrowRight':'ArrowDown']:i+1,[col?'ArrowLeft':'ArrowUp']:i-1,Home:0,End:A.length-1}[e.key];
  if(j==null||!A[j])return;e.preventDefault();c.tabIndex=-1;A[j].tabIndex=0;A[j].focus()},sg);
 const cut=e=>{const r=e.target.closest&&e.target.closest('.at-r');if(r){const n=r.querySelector('.at-nm');r.classList.toggle('at-cut',n.scrollWidth>n.clientWidth)}};el.addEventListener('pointerover',cut,sg);el.addEventListener('focusin',cut,sg);
 addEventListener('hashchange',()=>{if(location.pathname!=='/attacks')return;const h=hash();if(h){S=fix(M,{t:h,un:S.un});draw()}},sg);if(hash())draw();return end}
const api={render,mount,T,model,CAT};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.AISS_PG=Object.assign(window.AISS_PG||{},{attacks:api});
})();
