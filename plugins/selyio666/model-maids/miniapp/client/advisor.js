'use strict';
// A stored advisor is a preference. Only the live advisor tool marks a consultation.
function createAdvisor({api,pet,context}){
 const $=s=>document.getElementById(s);
 const labels=['橙子','章鱼','鲸鱼'];
 const art=new Image();
 art.alt='';art.className='motion duet';art.draggable=false;
 const local=$('advisor-local'), enabled=$('advisor-auto'), fallback=$('advisor-fallback');
 const hint=$('advisor-info'),title=$('advisor-title'),buttons=$('pairs');
 let lastCheck=0,current='',selection=null,seq=0,timer,showing=null,follow=null,serial=0;
 function load(){
  if(!api)return;
  try{
   const prefs=JSON.parse(localStorage.getItem('club-advisor')||'{}');
   enabled.checked=prefs.auto!==false;local.checked=prefs.local!==false;
   if([0,1,2].includes(prefs.fallback))fallback.value=String(prefs.fallback);
  }catch{}
 }
 function save(){
  if(api)try{localStorage.setItem('club-advisor',JSON.stringify({auto:enabled.checked,local:local.checked,fallback:Number(fallback.value)}))}catch{}
 }
 function describe(){
  const host=matchModel(selection?.model);
  title.textContent=showing?(showing.preview?'动作预览':'正在咨询')+' · '+labels[showing.advisor]+'督促'+labels[showing.worker]:
   !api?'离线预览':!enabled.checked?'自动播放已关闭':host>=0?'已选顾问 · '+labels[host]:selection?.enabled===false?'会话未选顾问':'等待顾问事件';
  hint.textContent=showing?.assumed?'宿主未提供可识别的顾问型号，暂用备选形象。':
   '左边是主力，右边是顾问。点击任意组合预览，咨询结束后恢复单人动作。';
  for(const b of buttons.children)b.setAttribute('aria-pressed',String(b.dataset.key===showing?.key));
 }
 function plate(){
  if(!showing)return;
  $('name').textContent=labels[showing.worker]+' ＋ '+labels[showing.advisor];
  $('state').textContent=showing.preview?'预览':showing.assumed?'咨询 · 备选':'咨询中';
 }
 function clear(){
  clearTimeout(timer);showing=null;art.remove();pet.classList.remove('in-duet');
  $('name').textContent=context().modelTitle;$('state').textContent=context().stateText;describe();
 }
 function play(worker,advisor,preview,assumed=false,tool=''){
  clearTimeout(timer);
  const key=worker+'-'+advisor;
  showing={worker,advisor,key,preview,assumed,tool};
  art.alt=club[worker].role+'工作，'+club[advisor].role+'当顾问';
  art.src='duets/'+key+'.webp';
  if(!art.isConnected)pet.after(art);
  pet.classList.add('in-duet');
  plate();
  describe();
  timer=setTimeout(clear,preview?4460:300000);
 }
 art.onerror=()=>{clear();hint.textContent='双人动画未能加载，已恢复单人动作。'};
 for(let i=0;i<3;i++){
  for(let j=0;j<3;j++){
   const button=document.createElement('button');
   button.type='button';button.dataset.key=i+'-'+j;
   button.textContent=labels[i]+' ＋ '+labels[j];
   button.title=club[i].role+'工作 · '+club[j].role+'当顾问';
   button.setAttribute('aria-label',button.title);
   button.onclick=()=>{if(!showing||showing.preview)play(i,j,true)};
   buttons.append(button);
  }
 }
 async function lookup(id){
  if(!local.checked||!enabled.checked||!id||!api)return null;
  try{
   const res=await fetch('advisor-model',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:id}),cache:'no-store'});
   return res.ok?await res.json():null;
  }catch{return null}
 }
 function bind(id,provided,refresh=false){
  if(id===current&&!refresh&&provided==null&&(context().working||Date.now()-lastCheck<60000))return;
  lastCheck=Date.now();
  if(id!==current){clear();selection=null}
  current=id;
  const n=++seq;
  if(provided!=null){
   selection=provided?.enabled===false?{enabled:false}:{enabled:true,model:provided?.model||provided};
   describe();return;
  }
  describe();
  lookup(id).then(result=>{
   if(n!==seq||current!==id)return;
   selection=result;describe();
   const index=matchModel(result?.model);
   if(showing&&!showing.preview&&index>=0&&(index!==showing.advisor||showing.assumed))
    play(showing.worker,index,false,false,showing.tool);
  });
 }
 function event(e){
  if(!enabled.checked||!['tool.started','tool.finished'].includes(e?.type))return;
  if(e.name!=='advisor'&&e.name!=='advisor_review')return;
  const s=context();
  if(!s.working||!e.sessionId||e.sessionId!==s.id||s.turn&&e.turnId&&s.turn!==e.turnId)return;
  if(e.type==='tool.finished'){
   if(showing&&!showing.preview&&showing.tool===e.name)clear();
   return;
  }
  const provided=e.advisorModel||e.advisor;
  if(provided!=null||!selection?.model||Date.now()-lastCheck>10000)bind(s.id,provided,true);
  const index=matchModel(selection?.model);
  play(Math.max(0,s.face),index<0?Number(fallback.value):index,false,index<0,e.name);
 }
 // In latest-task mode the global subscription omits tool events. Observe only
 // the running foreground task for those events and release it at turn end.
 let changes=Promise.resolve(),desired='';
 function followTask(id){
  desired=api&&enabled.checked?id:'';
  changes=changes.then(async()=>{
   if(follow&&follow.id===desired&&!follow.closing)return;
   if(follow){
    const old=follow;old.closing=true;
    try{await api.agent.cancel(old.requestId)}catch{if(follow===old)return}
    if(follow===old)follow=null;
   }
   if(!desired)return;
   const token=follow={id:desired,requestId:'maids-advisor-'+Date.now()+'-'+(++serial)};
   const started=Date.now();
   try{
    const pending=api.session.observe({sessionId:token.id,requestId:token.requestId},{
     onEvent:e=>{if(follow===token&&!token.closing&&desired===token.id)event(e)}
    });
    Promise.resolve(pending).then(()=>{
     if(follow===token&&(token.closing||Date.now()-started>1000))follow=null;
    },()=>{if(follow===token)follow=null});
   }catch{if(follow===token)follow=null}
  });
 }
 function stop(){clear();followTask('')}
 function refresh(){
  save();selection=null;const s=context();
  if(!enabled.checked)stop();
  bind(s.id,null,true);
  followTask(s.latest&&s.working?s.id:'');
 }
 enabled.onchange=local.onchange=fallback.onchange=refresh;
 $('advisor-refresh').onclick=refresh;
 $('advisor-stop').onclick=clear;
 $('advisor').ontoggle=()=>{if($('advisor').open&&api)bind(context().id,null,true)};
 document.addEventListener('click',e=>{
  if(showing?.preview&&e.target.closest('#roster,#auto,#motion,#reset,#full,#half,#pet,#actions,#replay'))clear();
 },true);
 window.addEventListener('pagehide',()=>{seq++;stop();current='';selection=null});
 load();describe();
 return {bind,event,stop,plate,followTask,showing:()=>showing};
}
