import {randomUUID} from 'node:crypto';
import {readSchema,drawSchema,validate,SceneError,vacant} from '../client/scene.mjs';

import {library} from '../client/library.mjs';
const tools=[
  {name:'read_template',description:'列出数学、物理、化学、生物、地理图例。提供目录中的完整 title 可读取可编辑 diagram。按题设修改标注与图形后用 draw_figure 新增。',inputSchema:{type:'object',properties:{title:{type:'string',maxLength:80,minLength:1}},required:[],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:'read_board',description:'读取数理透镜画板目录。传入 id 查看单图当前坐标、标注、图元和版本。修改前读取，保留手工调整。',inputSchema:readSchema,annotations:{readOnlyHint:true}},
  {name:'draw_figure',description:'把当前对话的数学、物理、化学、生物、地理题或扫描图重绘到数理透镜。可先用 read_template 取图例。仅画题设，保留原标注和虚实线，不加答案或解题辅助线。有歧义先确认。新增省略 id 和 version，修改传回 id、version 和完整 diagram。点默认无标记、无文字，顶点名请填 label；axes 打开坐标轴，ticks 打开刻度。',inputSchema:drawSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}}
];
const result = data=>({content:[{type:'text',text:JSON.stringify(data)}]});
export async function rpc(msg,store) {
  const id=msg?.id??null;
  const fail=(code,message)=>({jsonrpc:'2.0',id,error:{code,message}});
  const ok=result=>({jsonrpc:'2.0',id,result});
  if(msg?.jsonrpc!=='2.0'||typeof msg.method!=='string') return fail(-32600,'Invalid request');
  if(!Object.hasOwn(msg,'id')) return null;
  switch(msg.method) {
    case 'initialize': {
      const v=msg.params?.protocolVersion;
      return ok({protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(v)?v:'2025-11-25',
        capabilities:{tools:{}},serverInfo:{name:'math-lens',version:'2.0.0'}});
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({tools});
    case 'tools/call': break;
    default: return fail(-32601,'Method not found');
  }
  const tool=tools.find(t=>t.name===msg.params?.name);
  if(!tool) return fail(-32602,'Unknown tool');
  try {
    const args=msg.params.arguments??{};
    validate(tool.inputSchema,args);
    if(tool.name==='read_template') {
      if(!args.title) return ok(result(library.map(({subject,topic,title})=>({subject,topic,title}))));
      const entry=library.find(t=>t.title===args.title);
      if(!entry) throw new SceneError('未找到图例，请先读取图例目录');
      return ok(result({diagram:entry.build()}));
    }
    if(tool.name==='read_board') {
      const {version,items}=await store.read();
      if(!args.id) return ok(result({version,items:items.map(({id,diagram})=>({id,title:diagram.title}))}));
      const item=items.find(i=>i.id===args.id);
      if(!item) throw new SceneError('未找到该图，请重新读取目录');
      return ok(result({version,...item}));
    }
    if(args.id && args.version===undefined) throw new SceneError('修改需要先读取当前版本');
    const key=args.id??randomUUID();
    const state=await store.commit(args.version,items=>{
      if(!args.id) return [...items,{id:key,...vacant(items),diagram:args.diagram}];
      if(!items.some(i=>i.id===key)) throw new SceneError('未找到该图，请重新读取目录');
      return items.map(i=>i.id===key?{...i,diagram:args.diagram}:i);
    },key);
    return ok(result({id:key,version:state.version,title:args.diagram.title,count:state.items.length}));
  } catch(e) {
    return ok({isError:true,content:[{type:'text',text:e instanceof SceneError?e.message:'画板读写失败，请检查本地存储'}]});
  }
}
