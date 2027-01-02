/* 英文处罚页（/penalty?lang=en，2027-01-01 EN0103）：各法最高罚多少，一眼比出来。中文处罚量化页是另一套（renderPenalty），这里只有英文。
   render(data) 是纯函数，服务器和浏览器同一份；每一行是 <details>，不靠脚本也能点开。数据由 _dev/collector/pen-en.js 的 model() 给。
   封顶的和按次算的分开比：按次的会随人数、天数叠加，和总额封顶的放一起比会误导。分享链接：#euact 打开那一部 */
(function(){'use strict';
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],day=d=>{const m=/^(\d{4})-(\d\d)-(\d\d)$/.exec(d||'');return m?MON[m[2]-1]+' '+ +m[3]+', '+m[1]:d||''};
const RG=[['','All'],['us','US'],['eu','EU'],['cn','China'],['apac','Asia-Pacific']],TOP=5;
/* 一部法规的罚则正文：和法规详情同一份（glance.js 的 penEn；电脑版页面里有全局的 GL，手机版这一页由服务器写好） */
const body=p=>(typeof module!=='undefined'&&module.exports?require('./glance.js'):GL).penEn(p);
const row=(p,max,k)=>'<details class="pe-r" id="'+p.id+'" data-r="'+p.reg+'"'+(k>=TOP?' data-more hidden':'')+'><summary><span class="pe-n">'+esc(p.short)+'</span><span class="pe-b">'+(p.usd&&max?'<i style="width:'+Math.max(.6,p.usd/max*100).toFixed(2)+'%"></i>':'')+'</span><span class="pe-m"><b>'+esc(p.max)+(p.per?' <em>'+esc(p.per)+'</em>':'')+'</b>'+
 (p.or||p.usdT?'<small>'+esc([p.or,p.usdT?'about '+p.usdT:''].filter(Boolean).join(' · '))+'</small>':'')+'</span></summary><div class="pe-d">'+body(p)+'<p><a href="/law/'+p.id+'?lang=en">Open this law ›</a></p></div></details>';
const MORE=n=>'Show all '+n;
function group(id,h,s,L,bar){if(!L.length)return'';const max=bar?Math.max(...L.map(p=>p.usd||0)):0;
 return'<section class="pe-g" data-g="'+id+'"><h2>'+h+'</h2><p>'+s+'</p><div>'+L.map((p,k)=>row(p,max,k)).join('')+'</div><button type="button" class="pe-all"'+(L.length>TOP?'':' hidden')+'>'+MORE(L.length)+'</button></section>'}
const split=d=>{const live=d.laws.filter(p=>!p.skip&&!p.prop),by=(a,b)=>(b.usd||0)-(a.usd||0);return{cap:live.filter(p=>p.g==='cap').sort(by),per:live.filter(p=>p.g==='per').sort(by),none:live.filter(p=>p.g==='none'),prop:d.laws.filter(p=>p.prop)}};
function render(d){const S=split(d),all=S.cap.concat(S.per,S.none),a=S.cap[0],b=S.per[0],tie=S.per.filter(p=>p.usd===b.usd).length>1;
 const lead=a?'<p class="pe-lead">The highest cap is '+esc(a.max)+' '+esc(a.or.split(', whichever')[0])+', under the EU AI Act. Most US state laws charge per violation instead, '+(b?'up to '+esc(b.max)+(tie?' in New York and Illinois':'')+', ':'')+'so the total can keep growing.</p>':'';
 return'<div class="pe-top">'+lead+'<div class="pe-rg" role="group" aria-label="Region">'+RG.map(r=>{const n=r[0]?all.filter(p=>p.reg===r[0]).length:all.length;return n?'<button type="button" data-rg="'+r[0]+'" aria-pressed="'+!r[0]+'">'+r[1]+' <span>'+n+'</span></button>':''}).join('')+'</div></div>'+
 group('cap','Fines with a cap','The most a company can be fined for one case. For large companies, the percentage of turnover (annual revenue) can push it higher.',S.cap,1)+
 group('per','Fines per violation','Counted for each violation, person or day, so they add up.',S.per,1)+
 group('none','No fine amount of their own','Breaches are handled under other laws, or the amount is not set yet.',S.none,0)+
 group('prop','Bills that are not law','What these bills proposed. Neither is in force.',S.prop,0)+
 '<p class="expl"><span>Export all</span><a class="mini" rel="nofollow" data-pdf download href="/export/penalties.xlsx?lang=en">Excel ↓</a><a class="mini" rel="nofollow" data-pdf download href="/export/penalties.csv?lang=en">CSV ↓</a></p>'+
 '<p class="pe-ft">Each entry shows the date its amounts were last checked against the official text. The latest check was on '+day(d.reviewed)+'. Dollar figures use exchange rates of '+day(d.fx)+'. For reference only, not legal advice.</p>'}
/* 交互：地区筛选（每组重新取前 5 条）、显示全部、分享链接 */
function mount(el,d,o){if(el._pg)el._pg.off();const ac=new AbortController(),sg={signal:ac.signal};if(!el.querySelector('.pe-g'))el.innerHTML=render(d);
 let rg='';const open=new Set();
 function draw(){el.querySelectorAll('.pe-g').forEach(g=>{const R=[...g.querySelectorAll('.pe-r')],M=R.filter(r=>!rg||r.dataset.r===rg),all=open.has(g.dataset.g);R.forEach(r=>{r.hidden=true});M.forEach((r,i)=>{r.hidden=!all&&i>=TOP});g.hidden=!M.length;const b=g.querySelector('.pe-all');b.hidden=all||M.length<=TOP;b.textContent=MORE(M.length)});
  el.querySelectorAll('.pe-rg button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.rg===rg))}
 el.addEventListener('click',e=>{const b=e.target.closest('.pe-rg button,.pe-all');if(!b)return;if(b.classList.contains('pe-all'))open.add(b.closest('.pe-g').dataset.g);else rg=b.dataset.rg;draw()},sg);
 function go(){if(location.pathname!=='/penalty')return;const r=/^#[\w-]+$/.test(location.hash)&&el.querySelector('.pe-r'+location.hash);if(!r)return;rg='';open.add(r.closest('.pe-g').dataset.g);draw();r.open=true;requestAnimationFrame(()=>r.scrollIntoView({block:'center'}))}
 addEventListener('hashchange',go,sg);go();
 return el._pg={go,off(){ac.abort();el._pg=null}}}
const api={render,mount,split};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.AISS_PG=Object.assign(window.AISS_PG||{},{penalty:api});
})();
