import {WIDTH,HEIGHT,validateDiagram,vacant} from './scene.mjs';
import {projection,render,prepareExport} from './plot.mjs';
const $=id=>document.getElementById(id);
const board=$('board'),world=$('world'),editor=$('editor');
const undo=[],redo=[];
let items=[],version=-1,active='',mode='select',space=false,drag=null,busy=false;
let view={x:0,y:0,k:1},notice,events,pending=-1,focusId,formVersion;
const selected=()=>items.find(i=>i.id===active);
const round=n=>+n.toFixed(6);
const clamp=k=>Math.min(16,Math.max(.01,k));
function message(s,keep=false) {
  clearTimeout(notice);$('message').textContent=s;
  if(!keep) notice=setTimeout(()=>$('message').textContent='',3600);
}
function saveView() {
  try {sessionStorage.setItem('math-lens-view',JSON.stringify({view,active,version}));} catch {}
}
function transform() {
  const {x,y,k}=view;
  world.style.transform=`translate(${x}px,${y}px) scale(${k})`;
  const spacing=20*k*2**Math.round(-Math.log2(k));
  board.style.backgroundSize=`${spacing}px ${spacing}px`;
  board.style.backgroundPosition=`${x}px ${y}px`;
  $('zoom').textContent=`${Math.round(k*100)}%`;
}
function fit(group=items) {
  if(!group.length) view={x:0,y:0,k:1};
  else {
    const left=Math.min(...group.map(i=>i.x)),top=Math.min(...group.map(i=>i.y))-26;
    const w=Math.max(...group.map(i=>i.x))+WIDTH-left,h=Math.max(...group.map(i=>i.y))+HEIGHT-top;
    const k=clamp(Math.min(1.25,(board.clientWidth-52)/w,(board.clientHeight-116)/h));
    view={x:(board.clientWidth-w*k)/2-left*k,y:(board.clientHeight-h*k)/2-top*k-20,k};
  }
  transform();saveView();
}
function zoom(k,cx=board.clientWidth/2,cy=board.clientHeight/2) {
  k=clamp(k);
  view={x:cx+(view.x-cx)*k/view.k,y:cy+(view.y-cy)*k/view.k,k};
  transform();saveView();
}
function controls() {
  $('undo').disabled=busy||!undo.length;$('redo').disabled=busy||!redo.length;
  $('edit').disabled=$('export').disabled=busy||!selected();
  $('gallery').disabled=$('add').disabled=$('start').disabled=busy||version<0;
  $('list').disabled=!items.length||busy;
  $('status').textContent=busy?'保存中…':version<0?'待连接':`${items.length} 张图 · 已保存`;
}
// Reuse unchanged SVG trees when a different sheet is moved or edited.
let sheets=new Map();
function draw() {
  const next=new Map(),fragment=document.createDocumentFragment();
  $('list').replaceChildren(new Option(`配图画板 (${items.length})`,''));
  $('empty').hidden=!!items.length||version<0;
  for(const [i,item] of items.entries()) {
    const previous=sheets.get(item.id),data=JSON.stringify(item.diagram);
    const fig=previous?.fig??document.createElement('figure');
    if(previous?.data!==data) {
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      fig.replaceChildren(document.createElement('figcaption'),render(svg,item,true));
    }
    fig.firstChild.textContent=`${i+1}  ${item.diagram.title}`;
    fig.dataset.id=item.id;fig.classList.toggle('active',active===item.id);
    fig.style.left=item.x+'px';fig.style.top=item.y+'px';
    fragment.append(fig);next.set(item.id,{fig,data});
    $('list').add(new Option(`${i+1}  ${item.diagram.title}`,item.id));
  }
  world.replaceChildren(fragment);sheets=next;
  $('list').value=active;controls();transform();
}
function select(id) {
  active=id;$('list').value=id;
  for(const fig of world.children) fig.classList.toggle('active',fig.dataset.id===id);
  controls();saveView();
}
function snapshot() {return {items,active};}
function remember(stack,s) {
  stack.push(s);
  if(stack.length>40) stack.shift();
}
async function commit(next,kind='change') {
  if(busy||version<0||drag) return false;
  busy=true;controls();
  try {
    const res=await fetch('/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({version,items:next.items})});
    const data=await res.json();
    if(!res.ok) {
      if(res.status===409) pending=Math.max(pending,version+1);
      throw new Error(data.error||'保存失败，请检查配图');
    }
    if(kind==='undo') {undo.pop();remember(redo,snapshot());}
    else {if(kind==='redo') redo.pop();else redo.length=0;remember(undo,snapshot());}
    items=next.items;active=next.active;version=data.version;
    saveView();return true;
  } catch(err) {message(err.message||'保存失败，请重试');return false;}
  finally {busy=false;draw();sync();}
}
async function refresh() {
  if(busy||drag) return;
  busy=true;controls();
  let success=false;
  try {
    const res=await fetch('/state');
    if(!res.ok) throw new Error();
    const data=await res.json();
    if(data.version>version) {
      const initial=version<0,prev=snapshot(),oldIds=new Set(items.map(i=>i.id));
      if(!initial) {remember(undo,prev);redo.length=0;}
      items=data.items;version=data.version;
      const focus=items.find(i=>i.id===focusId)||items.findLast(i=>!oldIds.has(i.id));
      let restored=false;
      if(initial) try {
        const saved=JSON.parse(sessionStorage.getItem('math-lens-view'));
        if(saved?.version===version && [saved.view.x,saved.view.y,saved.view.k].every(Number.isFinite) && saved.view.k>0) {
          view=saved.view;active=saved.active;restored=true;
        }
      } catch {}
      if(!restored && focus) {active=focus.id;fit([focus]);}
      else if(!restored && initial) fit();
      if(!selected()) active=items.at(-1)?.id||'';
      if(pending<=version) focusId=undefined;
      if(editor.open) $('error').textContent='画板有新修改，请关闭后重新编辑。';
      draw();saveView();
    }
    success=true;
  } catch {message('暂时无法读取画板，请刷新重试',true);}
  finally {busy=false;controls();if(success && pending>version) sync();}
}
function sync() {if(!busy&&!drag&&pending>version) void refresh();}
function listen() {
  events?.close();events=new EventSource('/events');
  events.onmessage=e=>{
    const data=JSON.parse(e.data);
    if(data.version>=pending) {pending=data.version;if(data.focus) focusId=data.focus;}
    sync();
  };
  events.onerror=()=>{$('status').textContent='重新连接中…';};
  events.onopen=controls;
}
function setMode(m) {
  mode=m;
  for(const name of ['pan','select']) $(name).setAttribute('aria-pressed',String(name===m));
  board.classList.toggle('pan',space||m==='pan');
}
$('select').onclick=()=>setMode('select');$('pan').onclick=()=>setMode('pan');
$('list').onchange=e=>{select(e.target.value);fit(selected()?[selected()]:items);};
$('fit').onclick=()=>fit();$('plus').onclick=()=>zoom(view.k*1.25);$('minus').onclick=()=>zoom(view.k/1.25);$('zoom').onclick=()=>zoom(1);
$('undo').onclick=()=>commit(undo.at(-1),'undo');$('redo').onclick=()=>commit(redo.at(-1),'redo');
board.onwheel=e=>{
  e.preventDefault();if(drag) return;
  const rect=board.getBoundingClientRect();
  const rate=e.deltaMode ? .07 : .002;
  zoom(view.k*Math.exp(-Math.sign(e.deltaY)*Math.min(.24,Math.abs(e.deltaY)*rate)),e.clientX-rect.left,e.clientY-rect.top);
};
board.onpointerdown=e=>{
  if(drag||busy||e.button>1||e.target.closest('section')) return;
  const fig=e.target.closest('figure');
  const pan=space||mode==='pan'||e.button===1||!fig;
  if(!pan) select(fig.dataset.id);
  const item=pan?null:selected(),shape=item?structuredClone(item):null;
  const {point,label}=e.target.dataset;
  drag={pointer:e.pointerId,x:e.clientX,y:e.clientY,view,fig,item,shape,point,label,moved:false};
  board.setPointerCapture(e.pointerId);board.classList.toggle('holding',pan);
};
board.onpointermove=e=>{
  if(!drag||e.pointerId!==drag.pointer) return;
  const {x,y,fig,item,shape,point,label}=drag;
  const dx=e.clientX-x,dy=e.clientY-y;
  if(!drag.moved && Math.hypot(dx,dy)<3) return;
  drag.moved=true;
  if(!item) {view={...drag.view,x:drag.view.x+dx,y:drag.view.y+dy};transform();return;}
  const u=dx/view.k,v=dy/view.k;
  if(point||label) {
    const index=item.diagram.points.findIndex(p=>p.id===(point||label));
    const orig=item.diagram.points[index],p=shape.diagram.points[index],{k}=projection(item.diagram);
    if(point) {p.x=round(orig.x+u/k);p.y=round(orig.y-v/k);}
    else {p.dx=round((orig.dx??12)+u);p.dy=round((orig.dy??-12)+v);}
    sheets.get(item.id).data=null;
    render(fig.querySelector('svg'),shape,true);
  } else {
    shape.x=round(item.x+u);shape.y=round(item.y+v);
    fig.style.left=shape.x+'px';fig.style.top=shape.y+'px';
  }
};
function finish(e,cancel=false) {
  if(!drag||e.pointerId!==drag.pointer) return;
  const {item,shape,moved}=drag;drag=null;board.classList.remove('holding');
  if(cancel) draw();
  else if(moved&&item) void commit({active,items:items.map(i=>i===item?shape:i)});
  else saveView();
  sync();
}
board.onpointerup=e=>finish(e);board.onpointercancel=board.onlostpointercapture=e=>finish(e,true);
window.onkeydown=e=>{
  if(document.querySelector('dialog[open]')||drag||e.target.matches('input,textarea,select')) return;
  const key=e.key.toLowerCase();
  if(e.ctrlKey||e.metaKey) {
    if(key==='z'||key==='y') {e.preventDefault();$(key==='y'||e.shiftKey?'redo':'undo').click();}return;
  }
  if(key===' '&&!e.target.closest('button')) {e.preventDefault();space=true;setMode(mode);}
  if(key==='v'||key==='h') setMode(key==='h'?'pan':'select');
  if(key==='f') fit();
  if(key==='escape') select('');
};
window.onkeyup=e=>{if(e.key===' ') {space=false;setMode(mode);}};
window.onblur=()=>{space=false;setMode(mode);};
function field(parent,label,value,set,numeric=false) {
  const wrap=document.createElement('label'),input=document.createElement('input');
  wrap.textContent=label;input.value=value;
  if(numeric) {input.type='number';input.step='any';input.required=true;}
  input.oninput=()=>{set(numeric?input.valueAsNumber:input.value);updateRaw();};
  wrap.append(input);parent.append(wrap);
}
let draft,editing;
function updateRaw() {$('json').value=JSON.stringify(draft,null,2);}
function openEditor(item) {
  if(busy||drag) return;
  formVersion=version;editing=item?.id;
  draft=item?structuredClone(item.diagram):{title:'函数图',bounds:[-4,4,-2,6],axes:true,ticks:true,points:[],shapes:[{type:'curve',expr:'x^2'}]};
  $('heading').textContent=item?'编辑配图':'新建配图';$('remove').hidden=!item;
  $('name').value=draft.title;$('name').oninput=()=>{draft.title=$('name').value;updateRaw();};
  for(const key of ['axes','ticks','grid']) {$(key).checked=!!draft[key];$(key).onchange=()=>{draft[key]=$(key).checked;updateRaw();};}
  for(const id of ['bounds','curves','points']) $(id).replaceChildren();
  draft.bounds.forEach((n,i)=>field($('bounds'),['x 最小','x 最大','y 最小','y 最大'][i],n,v=>draft.bounds[i]=v,true));
  for(const s of draft.shapes) if(s.type==='curve') field($('curves'),'y =',s.expr,v=>s.expr=v);
  for(const p of draft.points) {
    const row=document.createElement('div'),id=document.createElement('span');row.className='point';id.textContent=p.id;row.append(id);
    field(row,'x',p.x,v=>p.x=v,true);field(row,'y',p.y,v=>p.y=v,true);field(row,'标注',p.label||'',v=>p.label=v);$('points').append(row);
  }
  $('error').textContent='';$('raw').open=false;updateRaw();
  $('json').oninput=()=>{for(const input of editor.querySelectorAll('input')) input.disabled=true;};
  for(const input of editor.querySelectorAll('input')) input.disabled=false;
  editor.showModal();
}
$('add').onclick=$('start').onclick=()=>openEditor();$('edit').onclick=()=>openEditor(selected());
$('cancel').onclick=$('close').onclick=()=>editor.close();
$('form').onsubmit=async e=>{
  e.preventDefault();if(version!==formVersion||busy) return;
  try {
    const diagram=validateDiagram(JSON.parse($('json').value));
    const item=editing?{...items.find(i=>i.id===editing),diagram}:{...vacant(items),id:crypto.randomUUID(),diagram};
    const next=editing?items.map(i=>i.id===editing?item:i):[...items,item];
    if(await commit({items:next,active:item.id})) {editor.close();if(!editing) fit([item]);}
    else $('error').textContent='保存失败，请检查画板版本或容量。';
  } catch(err) {$('error').textContent=err instanceof SyntaxError?'图形数据不是有效的 JSON':err.message;}
};
$('remove').onclick=async()=>{
  if(version!==formVersion||busy) return;
  const next=items.filter(i=>i.id!==editing);
  if(await commit({items:next,active:next.at(-1)?.id||''})) {editor.close();fit();message('配图已删除，可撤销');}
};
import {library,subjects} from './library.mjs';
const gallery=$('library');
let subject=Object.keys(subjects)[0];
function showTemplates() {
  const query=$('search').value.trim().toLowerCase();
  for(const button of $('subjects').children) button.setAttribute('aria-pressed',String(!query&&subject===button.textContent));
  const matches=library.filter(entry=>query?[entry.subject,entry.topic,entry.title].join(' ').toLowerCase().includes(query):entry.subject===subject);
  const grid=$('templates');
  grid.replaceChildren();grid.scrollTop=0;
  $('count').textContent=matches.length?`${matches.length} 张 · 点击添加到画板`:'没有匹配的图例';
  for(const entry of matches) {
    const diagram=entry.build();
    if($('omit').checked) for(const p of diagram.points) delete p.label;
    const button=document.createElement('button'),title=document.createElement('span'),topic=document.createElement('small');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('aria-hidden','true');
    title.textContent=entry.title;topic.textContent=`${entry.subject} · ${entry.topic}`;
    button.append(render(svg,{id:`example-${library.indexOf(entry)}`,diagram}),title,topic);
    button.onclick=async()=>{
      if(busy) return;
      const item={id:crypto.randomUUID(),...vacant(items),diagram};
      if(await commit({items:[...items,item],active:item.id})) {gallery.close();fit([item]);}
      else $('count').textContent='添加失败，请检查画板版本和容量';
    };
    grid.append(button);
  }
}
for(const name of Object.keys(subjects)) {
  const button=document.createElement('button');button.textContent=name;
  button.onclick=()=>{subject=name;$('search').value='';showTemplates();};
  $('subjects').append(button);
}
$('search').oninput=$('omit').onchange=showTemplates;
$('gallery').onclick=()=>{showTemplates();gallery.showModal();};
$('exitLibrary').onclick=()=>gallery.close();
$('dismiss').onclick=()=>$('formats').close();
$('export').onclick=async()=>{
  $('export').disabled=true;
  try {
    const download=await prepareExport(selected(),$('preview'));
    for(const format of ['svg','png']) $(format).onclick=()=>{download(format);$('formats').close();};
    $('formats').showModal();
  } catch {message('生成预览失败，请检查图形后重试');}
  finally {controls();}
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) {saveView();events?.close();}
  else {listen();void refresh();}
});
window.addEventListener('resize',()=>{if(selected()) fit([selected()]);});
await refresh();listen();
