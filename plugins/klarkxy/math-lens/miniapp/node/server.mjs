import {readFile,writeFile,rename} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {SceneError,validateState} from '../client/scene.mjs';
import {rpc} from './mcp.mjs';

const assets=new Map(['index.html','app.css','app.mjs','scene.mjs','plot.mjs','d3.min.js',
  'library.mjs','sheet.mjs','physics.mjs','chemistry.mjs','biology.mjs','geography.mjs']
  .map(file=>[file==='index.html'?'/board':'/'+file,file]));
const types={html:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript'};
const limit=4*1024*1024;
class Conflict extends SceneError {}
async function parse(req) {
  const chunks=[];
  let size=0;
  for await(const chunk of req) {
    if((size+=chunk.length)>limit) throw new SceneError('画板数据过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function storage(file,notify) {
  let cache,queue=Promise.resolve();
  async function load() {
    if(!cache) {
      try { cache=validateState(JSON.parse(await readFile(file,'utf8'))); }
      catch(e) {
        if(e.code!=='ENOENT') throw new Error('storage unavailable');
        cache={version:0,items:[]};
      }
    }
    return cache;
  }
  function serial(fn) {
    const job=queue.then(fn);
    queue=job.catch(()=>{});
    return job;
  }
  return {
    read:()=>serial(load),drain:()=>queue,
    commit:(version,update,focus)=>serial(async()=>{
      const current=await load();
      if(version!==undefined && version!==current.version) throw new Conflict('画板已变化，请重新读取后修改');
      const next=validateState({version:current.version+1,items:update(current.items)});
      const json=JSON.stringify(next);
      if(Buffer.byteLength(json)>limit-128) throw new SceneError('画板容量已满');
      await writeFile(file+'.tmp',json,'utf8');
      await rename(file+'.tmp',file);
      cache=next;
      notify({version:next.version,focus});
      return next;
    })
  };
}
/** @param {import('./miniapp-api.js').MiniAppContext} context */
export async function start(context) {
  const streams=new Set();
  const event=data=>`data: ${JSON.stringify(data)}\n\n`;
  const store=storage(join(context.dataDir,'canvas-v2.json'),data=>{
    for(const res of streams) if(!res.write(event(data))) res.end();
  });
  const server=createServer(async(req,res)=>{
    const send=(status,data,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'"});
      res.end(type==='application/json'?JSON.stringify(data):data);
    };
    try {
      const path=(req.url||'').split('?')[0],asset=assets.get(path);
      if(req.method==='GET' && asset) return send(200,await readFile(join(context.pluginRoot,'miniapp','client',asset)),types[asset.split('.').pop()]);
      if(path==='/events' && req.method==='GET') {
        const state=await store.read();
        if(res.destroyed) return;
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform'});
        streams.add(res);
        res.on('close',()=>streams.delete(res));
        res.write(event({version:state.version}));
        return;
      }
      if(path==='/state' && req.method==='GET') return send(200,await store.read());
      if(path!=='/mcp/math-lens' && path!=='/state') return send(404,{});
      const mcp=path==='/mcp/math-lens';
      if(req.method!==(mcp?'POST':'PUT')) {res.setHeader('Allow',mcp?'POST':'GET, PUT');return send(405,{});}
      if(req.headers['content-type']?.split(';')[0]!=='application/json') return send(415,{});
      let body;
      try { body=await parse(req); } catch {return send(400,mcp?{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}:{});}
      if(mcp) {
        const reply=await rpc(body,store);
        return reply?send(200,reply):send(202);
      }
      if(!Number.isSafeInteger(body?.version)) return send(400,{});
      const next=await store.commit(body.version,()=>body.items);
      send(200,{version:next.version});
    } catch(e) {
      if(!res.headersSent) send(e instanceof Conflict?409:e instanceof SceneError?400:500,{error:e instanceof SceneError?e.message:'本地存储不可用'});
    }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(context.listen.port,context.listen.host,()=>{server.off('error',reject);resolve();});
  });
  let closing;
  function dispose() {
    context.signal.removeEventListener('abort',dispose);
    return closing??=Promise.all([store.drain(),new Promise(resolve=>{
      for(const res of streams) res.end();
      server.close(resolve);
      server.closeAllConnections();
    })]).then(()=>{});
  }
  context.signal.addEventListener('abort',dispose,{once:true});
  if(context.signal.aborted) await dispose();
  return {dispose};
}
