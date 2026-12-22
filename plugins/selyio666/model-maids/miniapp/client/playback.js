'use strict';
function createPlayback(pet, options, save, speak) {
  const get = id => document.getElementById(id);
  const picker = get('motion');
  const forms = [get('half'), get('full')];
  const image = new Image();
  image.className = 'motion';
  image.alt = '';
  image.draggable = false;
  let current = -1, task = 0, timer, sleepTimer, clickTimer, pointer, dragged = false;
  let ticket = 0, sleeping = false;
  function drawForm() {
    forms.forEach((button, index) => button.setAttribute('aria-pressed',String(Boolean(index) === options.full)));
    picker.replaceChildren(new Option('选择动作预览', ''));
    for (let n=1;n<=20;n++) {
      if ((n>12) !== options.full) continue;
      const entry=motionLibrary['0-'+String(n).padStart(2,'0')];
      if (entry) picker.add(new Option(entry[0],String(n)));
    }
  }
  function base() {
    return (options.full ? [13,15,16,13] : [1,4,6,7])[task];
  }
  function play(n, next, hold=false) {
    clearTimeout(timer);
    clearTimeout(sleepTimer);
    clearTimeout(clickTimer);
    const token=++ticket;
    if(current<0)return;
    const key=current+'-'+String(n).padStart(2,'0');
    const entry=motionLibrary[key];
    if (!entry) return;
    const [name,ms,loop]=entry;
    sleeping = n===8;
    pet.dataset.motion=key;
    pet.setAttribute('aria-label',club[current].role+' · '+name);
    const show=part=>{
      if (token!==ticket) return;
      const src='motions/'+key+part+'.webp';
      const buffer=new Image();
      buffer.onload=()=>{
        if(token!==ticket)return;
        image.src=src;
        if(!pet.contains(image))pet.replaceChildren(image);
        if(part)return;
        if(next) timer=setTimeout(next,ms);
        else if(loop)timer=setTimeout(()=>show('-loop'),ms);
      };
      buffer.onerror=()=>{
        if(token!==ticket)return;
        if(part && (n===4 || n===15))return;
        pet.innerHTML=draw(current);
        speak('动作未能载入，已切回静态图');
      };
      buffer.src=src;
    };
    show('');
    if (!hold && !task && !options.full && n===1) {
      sleepTimer=setTimeout(()=>play(8),300000);
    }
  }
  function resume() {play(base())}
  function welcome() {play(options.full?14:2,resume)}
  function select(index) {current=index; welcome()}
  function state(n) {
    const previous=task;
    task=n;
    if(n===1&&previous!==1&&!options.full) play(3,resume);
    else resume();
  }
  forms.forEach((button,index)=>button.onclick=()=>{
    options.full=Boolean(index);
    save();drawForm();resume();
  });
  function preview() {
    const n=Number(picker.value);
    if(n) play(n, [1,4,8,13,15,17,18].includes(n)?null:resume,true);
    else resume();
  }
  picker.onchange=preview;
  get('replay').onclick=preview;
  get('reset').onclick=()=>{picker.value='';resume()};
  pet.addEventListener('click',event=>{
    if(dragged){dragged=false;return}
    clearTimeout(clickTimer);
    if(event.detail>1){if(!options.full) play(12,resume);else welcome();return}
    const box=image.getBoundingClientRect();
    const pat=event.detail && event.clientY < box.top+box.height*.45;
    clickTimer=setTimeout(()=>{
      if(sleeping)play(11,resume);
      else if(!options.full&&pat)play(9,resume);
      else {speak(club[current].line);welcome()}
    },event.detail?240:0);
  });
  // Use screen coordinates because client coordinates move with the pet window.
  const hostWindow=window.miniapp?.window;
  let pending=null, writing=false, frame=0, generation=0;
  const previewFrame=get('pop').closest('main');
  function schedule(){
    if(!frame&&!writing&&pending)frame=requestAnimationFrame(flush);
  }
  async function flush(){
    frame=0;
    const job=pending;
    pending=null;
    if(!job||job.seq!==generation||!document.body.classList.contains('float'))return;
    writing=true;
    try {
      const state=await hostWindow.update({x:job.x,y:job.y});
      if(state?.mode==='window'&&job.seq===generation){
        const {x,y}=state.window;
        const handle=document.querySelector('.grab');
        handle.title='拖动窗口 · '+x+', '+y;
        handle.setAttribute('aria-label',handle.title);
      }
    } catch(error){
      if(job.seq===generation && !pending){
        speak(error?.code==='NOT_PERMITTED'?'请把桌宠留在屏幕内':'暂时无法移动，请拖底部铭牌');
      }
    } finally {
      writing=false;
      schedule();
    }
  }
  function move(d){
    if(!d.origin||d.seq!==generation||!d.moved)return;
    const x=Math.round(d.origin.x+d.dx),y=Math.round(d.origin.y+d.dy);
    if(d.demo){
      previewFrame.style.transform='translate('+Math.max(40-innerWidth/2,Math.min(innerWidth/2-40,x))+'px,'+
        Math.max(40-innerHeight/2,Math.min(innerHeight/2-40,y))+'px) translate(-50%,-50%)';
      return;
    }
    pending={x,y,seq:d.seq};
    schedule();
  }
  pet.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||pointer)return;
    clearTimeout(clickTimer);
    dragged=false;
    const floating=document.body.classList.contains('float');
    const d=pointer={x:e.screenX,y:e.screenY,dx:0,dy:0,id:e.pointerId,moved:false,
      floating,demo:floating&&!hostWindow,seq:++generation};
    pet.setPointerCapture(e.pointerId);
    if(!floating)return;
    if(d.demo){
      const box=previewFrame.getBoundingClientRect();
      d.origin={x:box.left+(box.width-innerWidth)/2,y:box.top+(box.height-innerHeight)/2};
      return;
    }
    hostWindow.getState().then(s=>{
      if(d.seq!==generation||s?.mode!=='window')return;
      if(Number.isFinite(s.window?.x)&&Number.isFinite(s.window?.y)){
        d.origin=s.window;
        move(d);
      }
    },()=>{if(d.moved&&d.seq===generation)speak('读取位置失败，请拖底部铭牌')});
  });
  function track(e){
    const d=pointer;
    if(!d||e.pointerId!==d.id)return;
    d.dx=e.screenX-d.x; d.dy=e.screenY-d.y;
    if(!d.moved){
      if(Math.hypot(d.dx,d.dy)<6)return;
      d.moved=dragged=true;
      pet.classList.add('moving');
      if(!d.floating)speak('先点「放到桌面」，再拖角色移动');
      play(options.full?19:10,null,true);
    }
    move(d);
  }
  pet.addEventListener('pointermove',track);
  function release(event){
    if(!pointer||event.pointerId!==pointer.id)return;
    if(event.type==='pointerup'&&pointer.moved)track(event);
    pointer=null;
    pet.classList.remove('moving');
    if(dragged){
      if(options.full)play(20,resume);
      else resume();
    }
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture'])pet.addEventListener(event,release);
  window.addEventListener('pagehide',()=>{generation++;pending=null;cancelAnimationFrame(frame);frame=0});
  drawForm();
  return {select,state,welcome};
}


