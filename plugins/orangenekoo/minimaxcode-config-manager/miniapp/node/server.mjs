import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve, isAbsolute} from 'node:path';
import {createInterface} from 'node:readline';

const fail = error => ({ok:false,error});
const unavailable = '无法启动本地组件，请检查 normal 环境、Tk、PyYAML 和 cryptography。';
const methods = new Set(['scan','export','preview','apply','cancel','write-preference']);

async function hostConfigWritesEnabled(dataDir) {
  try {
    const value=JSON.parse(await readFile(join(dataDir,'config-manager-preferences.json'),'utf8'));
    return value.allow_config_writes===true && Object.keys(value).length===1;
  } catch { return false; }
}

function profileFor(ctx) {
  // The host supplies isolated storage, not a client-selectable profile path.
  for (const anchor of [ctx.dataDir,ctx.pluginRoot]) {
    let path=resolve(anchor);
    while (dirname(path)!==path) {
      if (/^\.minimax(?:-[a-z\d_.-]+)?$/i.test(path.slice(dirname(path).length+1))) return path;
      path=dirname(path);
    }
  }
  const explicit=process.env.MINIMAX_DATA_DIR || process.env.MAVIS_DATA_DIR;
  if (explicit && isAbsolute(explicit)) return resolve(explicit);
  return null;
}

function python() {
  const windows=process.platform==='win32';
  const exe=windows?'python.exe':'bin/python';
  const normal=join(homedir(),'anaconda3','envs','normal',exe);
  if (existsSync(normal)) return normal;
  if (windows) return join(homedir(),'miniconda3','envs','normal',exe);
  for (const base of [join(homedir(),'miniconda3'),'/opt/anaconda3','/opt/miniconda3']) {
    const full=join(base,'envs','normal',exe);
    if (existsSync(full)) return full;
  }
  return 'python3';
}

function worker(ctx) {
  const profile=profileFor(ctx);
  let child, pending, closed=false;
  function done(result) {
    if (!pending) return;
    clearTimeout(pending.timer);
    const resolve=pending.resolve;
    pending=null;
    resolve(result);
  }
  function stop(msg) {
    const prior=child;child=null;
    if (prior && prior.exitCode===null) prior.kill();
    done(fail(msg));
  }
  function boot() {
    const proc=spawn(python(),['-I','-B',join(ctx.pluginRoot,'miniapp/node/bridge.py')],{
      cwd:ctx.pluginRoot,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']
    });
    child=proc;
    const lost=()=>{ if (proc===child) stop(unavailable); };
    proc.once('error',lost);proc.once('exit',lost);proc.stdin.on('error',lost);
    const lines=createInterface({input:proc.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{
      if(proc!==child || !pending) return;
      try {
        const out=JSON.parse(line);
        if (typeof out.ok!=='boolean') throw Error();
        done(out);
      } catch {stop('本地组件返回格式异常。');}
    });
  }
  return {
    async call(input) {
      if (!profile) return fail('无法确认当前 MiniMax Code 配置档案，已停止读取。');
      if(closed || pending) return fail('本地窗口正在处理另一个操作，请完成后重试。');
      if(!child) boot();
      return new Promise(resolve=>{
        pending={resolve,timer:setTimeout(()=>stop('本地窗口已超时。请刷新并检查上次操作结果。'), 600000)};
        child.stdin.write(JSON.stringify({...input,profile,storage:ctx.dataDir})+'\n');
      });
    },
    dispose(){closed=true;stop('应用已停止。');}
  };
}

export async function start(context) {
  const app=worker(context);
  const assets=new Map();
  for (const [name,mime] of [['index.html','text/html'],['style.css','text/css'],['app.js','text/javascript']]) {
    assets.set(name==='index.html'?'/dashboard':'/'+name,[mime,await readFile(join(context.pluginRoot,'miniapp/client',name))]);
  }
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    const send=(obj,status=200)=>{
      res.writeHead(status,{'content-type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(obj));
    };
    try {
      const path=req.url.split('?')[0];
      if(req.method==='GET' && assets.has(path)) {
        const [mime,body]=assets.get(path);
        res.writeHead(200,{'content-type':mime+'; charset=utf-8'});res.end(body);return;
      }
      const action=path.slice(5);
      if(req.method!=='POST'||!path.startsWith('/api/')||!methods.has(action)) return send(fail('未找到操作。'),404);
      if(req.headers['x-config-manager']!=='1'||req.headers['content-type']!=='application/json'||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin'))return send(fail('请求不受支持。'),403);
      const chunks=[];let size=0;
      for await(const buf of req){size+=buf.length;if(size>65536)return send(fail('请求过大。'),413);chunks.push(buf);}
      const {session,revision,ids,encrypted,enabled}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(typeof session!=='string'||!/^[a-f0-9]{32}$/.test(session)) return send(fail('会话无效。'),400);
      if(['apply','export'].includes(action) && (typeof revision!=='string'||!Array.isArray(ids)||!ids.length||!ids.every(x=>typeof x==='string'&&/^[a-f0-9]{24}$/.test(x))))return send(fail('请选择有效的配置项。'),400);
      if(action==='apply' && !(await hostConfigWritesEnabled(context.dataDir)))return send(fail('写入本机配置当前处于关闭状态，请先显式启用写入开关。'),403);
      if(action==='write-preference' && typeof enabled!=='boolean')return send(fail('写入设置无效。'),400);
      send(await app.call({action:action==='write-preference'?'write_preference':action,session,revision,ids,encrypted,enabled}));
    } catch {send(fail('无法处理本次操作。'),400);}
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(context.listen.port,context.listen.host,()=>{server.off('error',reject);resolve();});
  });
  let disposal;
  function dispose(){
    if(!disposal){
      context.signal.removeEventListener('abort',dispose);
      app.dispose();
      disposal=new Promise(resolve=>server.close(resolve));
      server.closeAllConnections();
    }
    return disposal;
  }
  context.signal.addEventListener('abort',dispose,{once:true});
  if(context.signal.aborted)await dispose();
  return {dispose};
}
