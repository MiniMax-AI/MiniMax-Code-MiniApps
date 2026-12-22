'use strict';
(()=>{
const api=window.miniapp, demo=!api, $=id=>document.getElementById(id);
const pet=$('pet'), auto=$('auto'), mode=$('mode'), win=api?.window;
const names=['待命','工作中','完成','需留意'], classes=['idle','working','done','failed'];
const which=matchModel;
function label(m){return typeof m==='string'?m:m?.modelId||m?.id||m?.name||m?.displayName||''}
let config={manual:-1,latest:false,full:false};
if(!demo){try{const s=JSON.parse(localStorage.getItem('club-v1'));if(s&&Number.isInteger(s.manual)&&s.manual>=-1&&s.manual<club.length)config={manual:s.manual,latest:!!s.latest,full:!!s.full}}catch{}}
function save(){if(!demo)try{localStorage.setItem('club-v1',JSON.stringify(config))}catch{}}
let face=-1,state=0,greetTimer,doneTimer,source='',activeModel,activeId='',activeTurn='',bound='',loadSeq=0;
const automatic=()=>config.manual<0;
function speech(text,ms=2450){
 clearTimeout(greetTimer);$('say').textContent=text;greetTimer=setTimeout(()=>{$('say').textContent=''},ms);
}
const motion=createPlayback(pet,config,save,speech);
const advisor=createAdvisor({api,pet,context:()=>({
 id:activeId,turn:activeTurn,face,stateText:names[state],modelTitle:automatic()&&!demo?identifyModel(activeModel).title:club[face]?.name||"",working:state===1,latest:config.latest
})});
$('advisor-settings').hidden=demo;
function salute(){motion.welcome();speech(club[face].line)}
function status(n,announce=false){
 if(n!==1||advisor.showing()?.preview)advisor.stop();
 clearTimeout(doneTimer);if(state!==n||announce)motion.state(n);state=n;pet.classList.remove(...classes);pet.classList.add(classes[n]);$('state').textContent=names[n];advisor.plate();
 if(announce){speech(['随时待命！','正在处理，稍等一下哦。','任务完成，来验收吧！','任务遇到问题，请回会话查看。'][n])}
 if(n>=2)doneTimer=setTimeout(()=>status(0),4650);
}
function render(){
 const idx=demo?demoIndex:which(activeModel);
 const next=automatic()?Math.max(0,idx):config.manual;
 if(next!==face){
   face=next;motion.select(face);$('name').textContent=club[face].name;document.body.style.setProperty('--a',club[face].color);
   pet.classList.add('change');setTimeout(()=>pet.classList.remove('change'),410);speech(club[face].line);
 }
 for(const [i,b] of [...$('roster').children].entries())b.setAttribute('aria-pressed',String(i===face));
 $('name').textContent=automatic()&&!demo?identifyModel(activeModel).title:club[face].name;
 advisor.plate();
 auto.setAttribute('aria-pressed',String(automatic()));
 auto.textContent=demo?(cycle?'停止轮播':'轮流预览'):automatic()?'自动跟随':'恢复自动';
 mode.textContent=config.latest?'改跟绑定会话':'跟随最近任务';
 $('signal').textContent=demo?'离线演示 · 仅模拟模型与任务切换':(automatic()?'':'已固定角色 · ')+(source||'等待模型信息')+(label(activeModel)?' · '+label(activeModel):'')+(idx<0&&activeModel&&automatic()?' · 未适配，显示默认形象':'');
}
function update(m,id,via){
 if(activeId!==(id||'')){activeTurn='';if(state!==0)status(0)}
 activeModel=m;activeId=id||'';source=via;render();
}
let demoIndex=2,cycle;
club.forEach(({name,role:cn},i)=>{
 const b=document.createElement('button');b.title=cn;b.innerHTML='<span class=portrait>'+draw(i)+'</span><b>'+name+'</b><small>'+cn+'</small>';
 b.onclick=()=>{if(demo){clearInterval(cycle);cycle=null;demoIndex=i;config.manual=i;status(0)}
 else config.manual=i;
 save();if(face===i)salute();render()};$('roster').append(b);
});

auto.onclick=()=>{
 if(demo){if(cycle){clearInterval(cycle);cycle=null;config.manual=face}else{config.manual=-1;cycle=setInterval(()=>{demoIndex=(demoIndex+1)%club.length;render()},5200)}}
 else{config.manual=automatic()?face:-1;save();sync()}
 render();
};
$('demo').hidden=!demo;mode.hidden=demo;
if(demo){
 config.manual=demoIndex;
 ['待机','工作','完成','出错'].forEach((item,i)=>{const b=document.createElement('button');b.textContent=item;b.onclick=()=>status(i,true);$('actions').append(b)});
}
function setView(s){if(demo&&s?.mode!=='window')document.querySelector('main').style.removeProperty('transform');document.body.classList.toggle('preview-float',demo&&s?.mode==='window');document.body.classList.toggle('float',s?.mode==='window')}
function pop(out){
 if(demo){setView({mode:out?'window':'inline'});return}
 if(!win){speech('当前版本不支持浮窗');return}
 win.update({mode:out?'window':'inline'}).then(setView,()=>speech('未能切换窗口，请在面板重试'));
}
$('pop').textContent=demo?'预览桌宠 ↗':'放到桌面 ↗';
$('pop').onclick=()=>pop(true);$('back').onclick=()=>pop(false);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('float'))pop(false)});
if(win){win.getState().then(setView,()=>{});const s=win.onDidChangeState(setView);window.addEventListener('pagehide',()=>s?.dispose(),{once:true})}
status(0);if(demo){render();return}
// Only one observer per page. Its lifetime normally ends with agent.cancel.
let ended=false,watch=null,timer,busy=false,queued=false,retryAt=0,serial=0,lastRead=0;
let readFailed=false,watchFailed=false;
const valid=seq=>!ended&&seq===loadSeq;
function schedule(){
 clearTimeout(timer);
 if(!ended&&!document.hidden)timer=setTimeout(sync,watchFailed?15000:state===1?45000:15000);
}
function turnEvent(e){
 if(ended||!e?.sessionId||(!config.latest&&e.sessionId!==bound))return;
 if(e.type==='turn.started'){
  advisor.stop();
  const seq=++loadSeq;
  update(e.model||(activeId===e.sessionId?activeModel:null),e.sessionId,'本轮任务');
  activeTurn=e.turnId||'';status(1);schedule();
  advisor.bind(e.sessionId,e.advisor||e.advisorModel,true);
  if(config.latest)advisor.followTask(e.sessionId);
  if(!e.model)api.session.get(e.sessionId).then(s=>{
   if(valid(seq)&&s?.model)update(s.model,e.sessionId,'本轮任务');
  },()=>{});
 }else if(e.type==='turn.finished'&&e.sessionId===activeId&&(!activeTurn||!e.turnId||activeTurn===e.turnId)){
  ++loadSeq;activeTurn='';status(e.status==='aborted'?0:e.status==='error'?3:2,true);schedule();
 }
}
async function stopWatch(){
 if(!watch)return true;
 const old=watch;
 old.stopping=true;
 try{
  await api.agent.cancel(old.requestId);
  if(watch===old)watch=null;
  return true;
 }catch{
  // Keep the old handle so a failed cancellation cannot create two listeners.
  if(watch!==old)return true;
  watchFailed=true;
  return false;
 }
}
function subscribe(id,all){
 if(ended||watch||Date.now()<retryAt||(!all&&!id))return;
 const token=watch={id,all,requestId:'model-maids-'+Date.now()+'-'+(++serial)};
 const target=all?{all:true}:{sessionId:id};
 watchFailed=false;
 const started=Date.now();
 const closed=failed=>{
  if(watch!==token||ended)return;
  if(token.stopping){watch=null;return}
  // A compatibility host might resolve immediately after registration.
  // Retain that handle until confirmed cancellation, even on subsequent reads.
  if(!failed&&Date.now()-started<1000)return;
  watch=null;watchFailed=true;retryAt=Date.now()+15000;
  schedule();
 };
 try{
  const result=api.session.observe({...target,requestId:token.requestId},{
   onEvent:e=>{if(watch!==token||token.stopping||token.all!==config.latest)return;
    if(!token.all&&(e?.type==='tool.started'||e?.type==='tool.finished')){
     advisor.event(e);return;
    }
    if(e?.type!=='turn.started'&&e?.type!=='turn.finished')return;
    turnEvent({sessionId:e.sessionId||id,turnId:e.turnId,type:e.type,model:e.model,status:e.status,advisor:e.advisor||e.advisorModel})}
  });
  Promise.resolve(result).then(()=>closed(false),()=>closed(true));
 }catch{closed(true)}
}
async function sync(){
 if(ended)return;
 if(busy){queued=true;return}
 busy=true;lastRead=Date.now();
 const seq=loadSeq,latest=config.latest;
 try{
  if(watch&&(watch.all!==latest||watch.stopping)){
   if(!await stopWatch()||!valid(seq))return;
  }
  readFailed=false;
  let session,host;
  if(latest){
   const reconnect=!watch;
   subscribe('',true);
   let id=activeId;
   if(!id||reconnect||watchFailed){
    const list=await api.session.list();
    if(!valid(seq))return;
    id=list.sessions?.[0]?.sessionId;
   }
   if(id)session=await api.session.get(id);
  }else{
   const readHost=automatic()&&state!==1;
   const [a,b]=await Promise.allSettled([Promise.resolve().then(()=>api.session.get()),
    readHost?Promise.resolve().then(()=>api.agent.models()):undefined]);
   if(!valid(seq))return;
   readFailed=a.status==='rejected';
   session=a.value;host=b.value?.host;
   if(!readFailed){
    if(!session?.sessionId)watchFailed=false;
    bound=session?.sessionId||'';
    if(watch&&watch.id!==bound){
     if(!await stopWatch()||!valid(seq))return;
    }
    subscribe(bound,false);
   }else if(activeId){status(0);advisor.bind('');update(host,'','未绑定会话');bound='';await stopWatch();return}
  }
  if(!valid(seq))return;
  const id=session?.sessionId||'';
  const running=session?.status==='running';
  const same=id===activeId;
  // A live turn's model is authoritative even if the next chat model changes.
  if(!(same&&state===1&&running&&activeModel)){
   const m=running?session?.model||host:host||session?.model;
   update(m,id,latest?'最近任务':host?'聊天模型':id?'绑定会话':'未绑定会话');
  }
  advisor.bind(id,session?.advisor||session?.advisorModel);
  if(latest)advisor.followTask(running?id:'');
  if(running&&state!==1)status(1);
  else if(!running&&state===1&&session?.status){
   activeTurn='';status(session.status==='aborted'?0:session.status==='error'?3:2,true);
  }else if(!id&&state===1){activeTurn='';status(0)}
 }catch{readFailed=true}
 finally{
  busy=false;
  if(!ended){
   render();
   if(readFailed)$('signal').textContent+=' · 请检查会话读取权限';
   else if(watchFailed)$('signal').textContent+=' · 监听暂不可用，定时刷新';
   if(queued){queued=false;sync()}else schedule();
  }
 }
}
mode.onclick=()=>{
 config.latest=!config.latest;config.manual=-1;save();++loadSeq;retryAt=0;
 activeId=activeTurn=bound='';advisor.bind('');activeModel=null;source='正在匹配';status(0);render();sync();
};
const info=$('models');
info.hidden=false;
info.ontoggle=async()=>{
 if(!info.open)return;
 const box=$('aliases');
 box.textContent='正在读取模型…';
 try{
  const result=await api.agent.models();
  const rows=new Set();
  for(const m of [result.host,...(result.models||[])]){
   if(!label(m))continue;
   const idx=which(m);
   rows.add(label(m)+' → '+(club[idx]?.role||'待匹配'));
  }
  box.textContent=[...rows].join('\n')||'宿主未返回可用模型';
 }catch{box.textContent='无法读取可用模型，仍可按会话或手动选角。'}
};
window.addEventListener('focus',()=>{if(!document.hidden&&Date.now()-lastRead>1500)sync()});
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(timer);else sync()});
window.addEventListener('pagehide',()=>{ended=true;++loadSeq;clearTimeout(timer);stopWatch()});
window.addEventListener('pageshow',e=>{if(e.persisted){ended=false;sync()}});
sync();
})();
