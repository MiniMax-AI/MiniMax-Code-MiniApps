import {join} from 'node:path';
import {homedir} from 'node:os';

// Compatibility fallback for MiniMax Code 3.1.x. Host storage layout is not a public API.
// Do not read the user's configuration, messages, prompts or tool results.
export async function selectedAdvisor(context, id, home=homedir()){
 if(!/^[a-zA-Z0-9_:-]{1,180}$/.test(id))return null;
 const session=await context.session.get(id);
 if(session?.sessionId!==id)return null;
 if(session.advisor?.enabled===false)return {enabled:false};
 const hostModel=session.advisor?.modelId||session.advisor?.model?.modelId||session.advisor?.model;
 if(typeof hostModel==='string')return {enabled:true,model:hostModel.split('/').pop()};
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(join(home,'.minimax','v2','sqlite','runtime-state.sqlite'),{readOnly:true,allowExtension:false});
 try{
  const row=db.prepare("SELECT json_extract(extra_data_json, '$.advisor.enabled') AS enabled, json_extract(extra_data_json, '$.advisor.model') AS model FROM local_runtime_sessions WHERE session_id = ? LIMIT 1").get(id);
  if(!row)return null;
  if(row.enabled===0||row.enabled==null)return {enabled:false};
  if(row.enabled!==1||typeof row.model!=='string')return null;
  const model=row.model.split('/').pop();
  return /^[a-zA-Z0-9 _.-]{1,100}$/.test(model)?{enabled:true,model}:null;
 }finally{db.close()}
}

export async function advisorRoute(context,req,res){
 res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 try{
  if(req.method!=='POST'||req.headers['content-type']!=='application/json')return res.end('null');
  let data='';
  for await(const chunk of req){
   data+=chunk;
   if(data.length>512)return res.end('null');
  }
  const id=JSON.parse(data)?.sessionId;
  if(typeof id!=='string')return res.end('null');
  res.end(JSON.stringify(await selectedAdvisor(context,id)));
 }catch{res.end('null')}
}
