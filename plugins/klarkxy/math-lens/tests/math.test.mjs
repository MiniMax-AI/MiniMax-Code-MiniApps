import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {start} from '../miniapp/node/server.mjs';
import {validateDiagram,expression,vacant} from '../miniapp/client/scene.mjs';
import {sample,projection} from '../miniapp/client/plot.mjs';
const pluginRoot=fileURLToPath(new URL('../',import.meta.url));
const triangle={title:'直角三角形',bounds:[-1,5,-1,4],points:[{id:'A',x:0,y:3,label:'A'},{id:'B',x:0,y:0,label:'B'},{id:'C',x:4,y:0,label:'C'}],shapes:[{type:'polygon',refs:['A','B','C']},{type:'right',refs:['A','B','C']}]};
const parabola={title:'函数图',bounds:[-3,3,-2,6],axes:true,points:[],shapes:[{type:'curve',expr:'x^2-1',domain:[-1,2]}]};
test('expressions preserve mathematical precedence and restrict syntax',()=>{
  assert.equal(expression('-x^2+2^3^2')(3),503);
  assert.equal(expression('sqrt(4)+sin(pi/2)')(0),3);
  for(const s of ['x.constructor','globalThis','sin(','x=0','1;2','']) assert.throws(()=>expression(s));
});
test('geometry uses equal units and named references',()=>{
  const {X,Y}=projection(validateDiagram(triangle));
  assert.ok(Math.abs(X(1)-X(0)-(Y(0)-Y(1)))<1e-9);
  assert.throws(()=>validateDiagram({...triangle,points:triangle.points.slice(1)}));
  assert.throws(()=>validateDiagram({...triangle,points:[...triangle.points,triangle.points[0]]}));
  assert.throws(()=>validateDiagram({...triangle,steps:[]}));
  assert.throws(()=>validateDiagram({...triangle,bounds:[0,0,-1,2]}));
});
test('curves respect endpoints and discontinuities',()=>{
  const line=sample(parabola.shapes[0],parabola.bounds);
  assert.deepEqual(line[0],[-1,0]);assert.deepEqual(line.at(-1),[2,3]);
  assert.ok(sample({expr:'1/x'},[-1,1,-2,2],121).includes(null));
  assert.throws(()=>validateDiagram({...parabola,shapes:[{type:'curve',expr:'x',domain:[2,1]}]}));
});
test('placement leaves moved figures alone',()=>{
  assert.deepEqual(vacant([{x:100,y:0}]),{x:1072,y:0});
});
test('no agent, session, connector or tool permissions',async()=>{
  const m=JSON.parse(await readFile(join(pluginRoot,'miniapp/miniapp.json'),'utf8'));
  assert.equal(m.permissions,undefined);assert.equal(m.mcpEndpoints[0].server,'math-lens');
});
async function run(t) {
  const dataDir=await mkdtemp(join(pluginRoot,'tests','.board-'));
  const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  const ctx={dataDir,pluginRoot,signal:new AbortController().signal,listen:{host:'127.0.0.1',port}};
  let server=await start(ctx);
  t.after(async()=>{await server.dispose();await rm(dataDir,{recursive:true,force:true});});
  const request=(path,body,method='POST')=>fetch(`http://127.0.0.1:${port}${path}`,{method:body?method:'GET',headers:{'Content-Type':'application/json',Connection:'close'},body:body?JSON.stringify(body):undefined});
  const rpc=async(method,params={},id=1)=>{
    const r=await request('/mcp/math-lens',{jsonrpc:'2.0',method,params,...(id===null?{}:{id})});
    if(id===null) {assert.equal(r.status,202);return;}
    assert.equal(r.status,200);return (await r.json()).result;
  };
  const call=async(name,args={})=>{
    const r=await rpc('tools/call',{name,arguments:args});
    if(r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  return {request,rpc,call,dataDir,restart:async()=>{await server.dispose();server=await start(ctx);}};
}
test('MCP handshake, discovery and notifications precede data initialization',async t=>{
  const {rpc,request,dataDir}=await run(t);
  await writeFile(join(dataDir,'canvas-v2.json'),'bad');
  assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).protocolVersion,'2025-06-18');
  await rpc('notifications/initialized',{},null);
  assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name),['read_template','read_board','draw_figure']);
  assert.equal((await request('/mcp/math-lens')).status,405);
  assert.equal((await request('/state')).status,500);
  assert.equal((await request('/agent.mjs')).status,404);
  assert.equal((await request('/state',{version:0,items:[]},'PUT')).status,500);
  assert.equal(await readFile(join(dataDir,'canvas-v2.json'),'utf8'),'bad');
});
test('chat add → page edit → chat correction → restart, keeping old records and positions',async t=>{
  const {call,request,dataDir,restart}=await run(t);
  await writeFile(join(dataDir,'board.json'),'legacy');
  assert.deepEqual(await call('read_board'),{version:0,items:[]});
  const stream=(await request('/events')).body.getReader();await stream.read();
  const {id}=await call('draw_figure',{diagram:triangle});
  assert.match(new TextDecoder().decode((await stream.read()).value),new RegExp(id));
  const next=await call('draw_figure',{diagram:parabola});assert.equal(next.count,2);
  const page=await (await request('/state')).json();
  page.items[0].x=700;page.items[0].diagram.points[0].dx=26;
  assert.equal((await request('/state',page,'PUT')).status,200);
  assert.equal((await request('/state',page,'PUT')).status,409);
  await assert.rejects(call('draw_figure',{id,diagram:triangle,version:2}),/变化/);
  const current=await call('read_board',{id});assert.equal(current.diagram.points[0].dx,26);
  current.diagram.points[2].label='D';
  await call('draw_figure',{id,version:current.version,diagram:current.diagram});
  await restart();
  const saved=await call('read_board',{id});assert.equal(saved.version,4);
  assert.equal(saved.x,700);assert.equal(saved.diagram.points[2].label,'D');assert.equal(saved.diagram.points[0].dx,26);
  assert.equal(await readFile(join(dataDir,'board.json'),'utf8'),'legacy');
});
test('subject templates are editable independent copies and survive restart',async t=>{
  const {call,request,restart}=await run(t);
  for(const name of ['sheet','library','physics','chemistry','biology','geography']) {
    assert.equal((await request(`/${name}.mjs`)).status,200);
  }
  const index=await call('read_template');
  assert.equal(new Set(index.map(e=>e.title)).size,index.length);
  for(const subject of ['物理','化学','生物','地理']) assert.ok(index.filter(e=>e.subject===subject).length>=10);
  await assert.rejects(call('read_template',{title:'unknown'}),/未找到/);
  const ids=[];
  for(const {title} of index) {
    const {diagram}=await call('read_template',{title});
    assert.equal(validateDiagram(diagram).title,title);
    diagram.title+=' (copy)';
    ids.push((await call('draw_figure',{diagram})).id);
    assert.equal((await call('read_template',{title})).diagram.title,title);
  }
  await restart();
  assert.deepEqual((await call('read_board')).items,ids.map((id,i)=>({id,title:index[i].title+' (copy)'})));
});
test('parallel adds and invalid edits are isolated',async t=>{
  const {call}=await run(t);
  const [a,b]=await Promise.all([triangle,parabola].map(diagram=>call('draw_figure',{diagram})));
  assert.notEqual(a.id,b.id);
  await assert.rejects(call('draw_figure',{id:a.id,diagram:triangle}),/版本/);
  await assert.rejects(call('draw_figure',{diagram:{...triangle,points:[]}}),/引用/);
  assert.equal((await call('read_board')).items.length,2);
});
