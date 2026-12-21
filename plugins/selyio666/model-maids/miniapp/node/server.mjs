import {advisorRoute} from './advisor-meta.mjs';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function start(context) {
  const root = join(context.pluginRoot,'miniapp','client');
  const routes = new Map();
  for (const [file, mime] of [['ready.png','image/png'],['task.png','image/png'],['index.html','text/html'],['art.js','text/javascript'],['playback.js','text/javascript'],['motions.js','text/javascript'],['advisor.js','text/javascript'],['shift.js','text/javascript'],['style.css','text/css']]) {
    routes.set('/'+file,[mime, await readFile(join(root,file))]);
  }
  routes.set('/shift',routes.get('/index.html'));
  routes.set('/',routes.get('/index.html'));
  const server = createServer(async (req,res)=>{
    const path=req.url.split('?')[0];
    if(path==='/advisor-model')return advisorRoute(context,req,res);
    if ((/^\/motions\/[0-2]-(?:0[1-9]|1[0-9]|20)(?:-loop)?\.webp$/.test(path) || /^\/duets\/[0-2]-[0-2]\.webp$/.test(path)) && ['GET','HEAD'].includes(req.method)) {
      try {
        const data=await readFile(join(root,path.slice(1)));
        res.writeHead(200,{'Content-Type':'image/webp','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'});
        res.end(req.method==='HEAD'?undefined:data);
      } catch {res.writeHead(404);res.end()}
      return;
    }
    const page=routes.get(path);
    if (!page || !['GET','HEAD'].includes(req.method)) {res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':page[0]+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'"});
    res.end(req.method==='HEAD'?undefined:page[1]);
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(context.listen.port,context.listen.host,ok)});
  let closing;
  function dispose(){
    if(!closing) closing=new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    return closing;
  }
  context.signal.addEventListener('abort',dispose,{once:true});
  if(context.signal.aborted)await dispose();
  return {dispose};
}
