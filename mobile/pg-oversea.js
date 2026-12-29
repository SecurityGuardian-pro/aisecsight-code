/* 出海合规（/oversea，2026-12-26 OC1226）。按地方看：一行一个地方，点开看依据；按业务看：四类业务，每类最多 5 步；下面是日期轴和企业常问。只有中文。
   render(data) 是纯函数，服务器和浏览器同一份；两个视图、四份清单都直接写在页面里，切换只改显示，不重画。
   天数、折算金额、几个地方都从数据算。数据由 _dev/collector/oversea.js 给。分享链接：#vn 展开越南，#biz-chat 打开陪伴聊天清单，#q-go-3 打开某一题 */
(function(){'use strict';
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),DAY=864e5,ms=s=>Date.parse(s+'T00:00:00Z');
const A=(u,t,x)=>u[0]==='/'?`<a href="${esc(u)}"${x||''}>${t}</a>`:`<a href="${esc(u)}" target="_blank" rel="noopener"${x||''}>${t}</a>`;
const cny=v=>v>=1e8?(v/1e8).toFixed(1)+' 亿元':v>=1e4?(v/1e4).toFixed(v<1e5?1:0)+' 万元':Math.round(v)+' 元';
const GL={some:'<circle cx="10" cy="10" r="8" fill="none" stroke="#a15c07" stroke-width="2"/><path d="M10 2a8 8 0 0 0 0 16z" fill="#a15c07"/>',none:'<circle cx="10" cy="10" r="8" fill="none" stroke="#1f8a4c" stroke-width="2"/><path d="m6.5 10.2 2.4 2.4 4.6-5" fill="none" stroke="#1f8a4c" stroke-width="2"/>',unk:'<circle cx="10" cy="10" r="8" fill="none" stroke="#66746c" stroke-width="2" stroke-dasharray="3 3"/>'};
const GRP=[['a','欧盟和亚洲'],['u','美国各州']];

/** 还没过的日期，由近到远 */
const upcoming=d=>d.rows.flatMap(r=>r.dates.map(x=>({r,d:x[0],t:x[1],h:x[2],n:Math.round((ms(x[0])-ms(d.today))/DAY)}))).filter(x=>x.n>=0).sort((a,b)=>a.n-b.n);

function row(r,max){const f=r.fine;return`<div class="os-r" style="--c:${r.color}" data-row="${r.id}"><div class="os-rh">
<h3 class="os-nm"><b>${esc(r.name)}</b><small>${esc(r.law)}</small></h3>
<div class="os-c os-x"><span class="os-lb">什么情况管得到你</span><p>${esc(r.reach[0])}</p><small>${esc(r.reach[1])}</small></div>
<div class="os-c os-x"><span class="os-lb">要不要当地代表</span><div class="os-rep"><svg viewBox="0 0 20 20" aria-hidden="true">${GL[r.rep.s]}</svg><div><p>${esc(r.rep.t)}</p><small>${esc(r.rep.d)}</small></div></div></div>
<div class="os-c"><span class="os-lb">先做这两件</span><ol class="os-f">${r.first.map(x=>`<li>${esc(x)}</li>`).join('')}</ol></div>
<div class="os-c os-fine"><span class="os-lb">没告知、没标识，最高罚</span>${f.cny?`<p>约 ${cny(f.cny)}</p><i class="os-bar"><i style="width:${(f.cny/max*100).toFixed(2)}%"></i></i><small>${esc(f.t)}，${esc(f.d).replace(/\d{4}-\d\d-\d\d( 起)?/g,'<span class="os-nw">$&</span>')}</small>`:`<p class="os-nof">${esc(f.t)}</p><small>${esc(f.d)}</small>`}</div>
<button type="button" class="os-tg" aria-expanded="false" aria-controls="os-m-${r.id}" aria-label="${esc(r.name)}的条文依据"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>
<div class="os-m" id="os-m-${r.id}" hidden><ul>${r.more.map(m=>`<li><b>${esc(m[0])}</b><span>${esc(m[1])}</span><span>${m[4]?A(m[3],esc(m[2]))+`，${m[4].slice(5)} 核实`:'<em>未核实</em>'}</span></li>`).join('')}</ul><p>${A('/qa/'+r.qa,'看完整问答')}${A('/law/'+r.lawId,'看这部法规')}</p></div></div>`}

function steps(d,b){return`<ol class="os-st">${b.steps.map((s,i)=>{const due=s[2]&&s[2]>=d.today;return`<li${due?' class="os-due"':''}><span class="os-no">${i+1}</span><div><h3>${esc(s[0])}</h3><p>${esc(s[1])}</p></div><div class="os-ch">${s[3].map(c=>{const P=d.places[c[0]];return A(c[2],`<b>${esc(P[0])}</b><span>${esc(c[1])}</span>${c[4]&&c[4]>=d.today?`<em>${c[4]} ${c[5]||'起'}</em>`:''}`,` style="--c:${P[1]}" title="${c[3]} 核实"`)}).join('')}</div></li>`}).join('')}</ol>`}

/** 日期轴：从今天到最后一个日期之后半年；刻度是每年 1 月和 7 月 */
function axis(d,up){if(!up.length)return'';const a=ms(d.today),z=ms(up[up.length-1].d)+183*DAY,pos=s=>((typeof s==='string'?ms(s):s)-a)/(z-a)*100,tk=[];
 for(let y=+d.today.slice(0,4);;y++){const q=[y+'-01-01',y+'-07-01'].filter(s=>ms(s)>=a&&pos(s)<92);tk.push(...q);if(ms(y+'-12-31')>z)break}
 return`<section class="os-tl"><h2>接下来的日期</h2><div class="os-ax" aria-hidden="true">${tk.map(s=>`<span style="left:${pos(s).toFixed(2)}%">${s.slice(0,4)} 年 ${+s.slice(5,7)} 月</span>`).join('')}</div>
${d.rows.map(r=>{const E=up.filter(x=>x.r===r);return E.length||r.done?`<div class="os-ln" style="--c:${r.color}"><b>${esc(r.name)}</b><div class="os-tk">${E.length?'':`<span class="os-dn">${esc(r.done)}</span>`}${E.map(x=>`<span class="os-pt${x.h?' os-h':''}" style="left:${pos(x.d).toFixed(2)}%"><i></i><b><em>${x.d.slice(0,4)}-</em>${x.d.slice(5)}</b>${esc(x.t)}</span>`).join('')}</div></div>`:''}).join('')}</section>`}

function render(d){const up=upcoming(d),nx=up[0],who=nx?[...new Set(up.filter(x=>x.n===nx.n).map(x=>x.r.name))]:[],max=Math.max(1,...d.rows.map(r=>r.fine.cny||0)),top=d.rows.find(r=>r.fine.cny===max);
 return`<header class="os-top"><h1 class="h1x" data-h1="oversea">公司在中国，这 ${d.rows.length} 个地方也管得到你</h1><p>以「生成式 AI 应用」为例。${top?esc(top.name)+'罚得最重。':''}${nx?`<b>${nx.n?nx.n+' 天后':'今天'}</b>，${esc(who.join('、'))}${who.length>1?'都':''}有新规。`:''}</p></header>
<div class="os-sw" role="tablist" aria-label="怎么看"><button type="button" role="tab" id="os-t-place" data-v="place" aria-controls="os-v-place" aria-selected="true">按地方看</button><button type="button" role="tab" id="os-t-biz" data-v="biz" aria-controls="os-v-biz" aria-selected="false" tabindex="-1">按业务看</button></div>
<div id="os-v-place" role="tabpanel" aria-labelledby="os-t-place"><div class="os-bd"><svg class="os-arc" aria-hidden="true"></svg><div class="os-hd" aria-hidden="true"><span>卖到哪里</span><span>什么情况管得到你</span><span>要不要当地代表</span><span>先做这两件</span><span>没告知、没标识，最高罚</span></div>${GRP.map(g=>`<h2 class="os-gh">${g[1]}</h2>${d.rows.filter(r=>r.g===g[0]).map(r=>row(r,max)).join('')}`).join('')}</div>
<section class="os-soft"><h2>这 ${d.soft.length} 个地方暂时没有硬性要求</h2><div>${d.soft.map(s=>`<article><h3>${esc(s.name)}<span>${esc(s.t)}</span></h3><p>${esc(s.d)}</p><p class="os-sr"><span>${A(s.u,esc(s.src))}，${s.ok.slice(5)} 核实</span>${A('/qa/'+s.qa,'看问答')}</p></article>`).join('')}</div></section></div>
<div id="os-v-biz" role="tabpanel" aria-labelledby="os-t-biz" hidden><div class="os-bt" role="group" aria-label="你做的是哪类业务">${d.biz.map((b,i)=>`<button type="button" data-b="${b.id}" aria-pressed="${!i}">${esc(b.name)}</button>`).join('')}</div>${d.biz.map((b,i)=>`<section data-biz="${b.id}"${i?' hidden':''}><h2 class="os-sro">${esc(b.name)}</h2>${steps(d,b)}</section>`).join('')}</div>
${axis(d,up)}
<section class="os-qs"><h2>企业常问</h2><div>${d.qa.map(g=>`<div><h3>${esc(g.g)}</h3>${g.items.map(x=>`<details id="${x.id}"><summary>${esc(x.q)}</summary><p class="os-an">${esc(x.c)}</p><ul>${x.p.map(y=>`<li>${esc(y)}</li>`).join('')}</ul><p class="os-sr">${x.r.map(y=>A(y[1],esc(y[0]),` title="${y[2]} 核实"`)).join('')}</p></details>`).join('')}</div>`).join('')}</div></section>
<footer class="os-ft"><p>${up.some(x=>x.h)?'空心点是推算的日期。':''}人民币按 ${esc(d.fxDate)} 中间价折算。仅供参考，不构成法律意见，以官方原文为准。</p><p>还没覆盖中东、印尼等地。想看哪里，<a href="/wish">到许愿池告诉我们</a>。</p></footer>`}

/* ---------- 浏览器部分 ---------- */
function mount(el,d,o){if(el._pg)el._pg.off();const ac=new AbortController(),sg={signal:ac.signal},$=s=>el.querySelector(s),$$=s=>[...el.querySelectorAll(s)];
 el.innerHTML=render(d);
 /* 左侧连线：「中国」在表头，一条主干往下，再分到每一行，不经过任何文字 */
 function arcs(){const b=$('.os-bd'),s=$('.os-arc');if(!b||!b.offsetWidth||getComputedStyle(s).display==='none')return;const t=b.getBoundingClientRect().top,mid=e=>{const k=e.getBoundingClientRect();return k.top+k.height/2-t},y0=mid($('.os-hd span')),R=$$('.os-r').map(e=>[mid(e.querySelector('.os-nm b')),e.style.getPropertyValue('--c')]);
  s.innerHTML=`<path d="M20 ${y0}V${R[R.length-1][0]-16}" stroke="#c9d6ce" stroke-width="2"/>`+R.map(([y,c])=>`<path d="M20 ${y-16}Q20 ${y} 36 ${y}H56" fill="none" stroke="${c}" stroke-width="2"/><circle cx="57" cy="${y}" r="3.5" fill="${c}"/>`).join('')+`<circle cx="20" cy="${y0}" r="7" fill="#dc2626"/><text x="31" y="${y0+4.5}">中国</text>`}
 const url=h=>{if(location.pathname==='/oversea')history.replaceState(history.state,'',location.pathname+location.search+(h?'#'+h:''))};
 /* 日期轴（OD1229）：同一地方两个日期挨得近时文字会叠住，后面那个的字往下挪一行，这一行跟着加高；手机上是列表，不用挪 */
 function dates(){$$('.os-ln').forEach(l=>{const P=[...l.querySelectorAll('.os-pt')],end=[];l.style.height='';P.forEach(p=>{p.querySelector('i').style.marginBottom=''});if(P.length<2||getComputedStyle(P[0]).position==='static')return;
  P.forEach(p=>{const r=p.getBoundingClientRect();if(!r.width)return;let k=0;while(end[k]>r.left-10)k++;end[k]=r.right;p.dataset.k=k});
  P.forEach(p=>{const k=+p.dataset.k||0;if(k)p.querySelector('i').style.marginBottom=3+k*17+'px'});if(end.length>1)l.style.height=46+(end.length-1)*17+'px'})}
 const lay=()=>{arcs();requestAnimationFrame(dates)};
 function view(v){$$('.os-sw button').forEach(b=>{const on=b.dataset.v===v;b.setAttribute('aria-selected',on);b.tabIndex=on?0:-1});$('#os-v-place').hidden=v!=='place';$('#os-v-biz').hidden=v!=='biz';if(v==='place')arcs()}
 function biz(id){$$('.os-bt button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.b===id));$$('[data-biz]').forEach(s=>{s.hidden=s.dataset.biz!==id})}
 const curBiz=()=>$('.os-bt [aria-pressed=true]').dataset.b;
 function open(r,on){const b=r.querySelector('.os-tg');b.setAttribute('aria-expanded',on);r.querySelector('.os-m').hidden=!on;arcs()}
 el.addEventListener('click',e=>{const t=e.target.closest('.os-sw button,.os-bt button');
  if(t){if(t.dataset.v){view(t.dataset.v);url(t.dataset.v==='biz'?'biz-'+curBiz():'')}else{biz(t.dataset.b);url('biz-'+t.dataset.b)}return}
  const h=e.target.closest('.os-rh');if(!h||e.target.closest('a')||String(getSelection()))return;const r=h.parentNode,on=r.querySelector('.os-m').hidden;open(r,on);url(on?r.dataset.row:'')},sg);
 el.addEventListener('keydown',e=>{const t=e.target.closest('.os-sw button');if(!t||!/^Arrow(Left|Right)$/.test(e.key))return;e.preventDefault();const n=$$('.os-sw button').find(b=>b!==t);n.click();n.focus()},sg);
 el.addEventListener('toggle',e=>{const x=e.target;if(x.tagName==='DETAILS'&&x.id){if(x.open)url(x.id);else if(location.hash==='#'+x.id)url('')}},{capture:true,signal:ac.signal});
 /* 分享链接：打开对应的那一块并滚过去 */
 function go(){if(location.pathname!=='/oversea')return;const h=location.hash.slice(1),b=/^biz-(\w+)$/.exec(h);let to=null;
  if(b&&d.biz.some(x=>x.id===b[1])){view('biz');biz(b[1])}
  else if(d.rows.some(r=>r.id===h)){view('place');to=$(`[data-row="${h}"]`);open(to,true)}
  else if(d.qa.some(g=>g.items.some(x=>x.id===h))){to=$('#'+h);to.open=true}
  if(to)requestAnimationFrame(()=>to.scrollIntoView({block:'center'}))}
 addEventListener('hashchange',go,sg);
 let ro=null;if(window.ResizeObserver){ro=new ResizeObserver(lay);ro.observe($('.os-bd'));if($('.os-tl'))ro.observe($('.os-tl'))}else addEventListener('resize',lay,sg);
 lay();go();
 return el._pg={off(){ac.abort();if(ro)ro.disconnect();el._pg=null},auto:lay}}
const api={render,mount,upcoming};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.AISS_PG=Object.assign(window.AISS_PG||{},{oversea:api});
})();
