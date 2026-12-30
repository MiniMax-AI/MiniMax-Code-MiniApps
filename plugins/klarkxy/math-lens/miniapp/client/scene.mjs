// One data grammar for chat tools, the local editor and persisted figures.
export class SceneError extends Error {}
function check(ok, message) { if (!ok) throw new SceneError(message); }
const unary = ['sin','cos','tan','asin','acos','atan','abs','sqrt','exp','log','log10','floor','ceil','round','sign'];
const binary = ['min','max','atan2','pow','hypot'];
const ops = {'+':(a,b)=>a+b, '-':(a,b)=>a-b, '*':(a,b)=>a*b, '/':(a,b)=>a/b, '^':(a,b)=>a**b};
const precedence = {'+':1,'-':1,'*':2,'/':2,'^':4};
export function expression(source) {
  const fail = '公式有误，请使用 x、明确的乘号和括号，如 2*x^2-1';
  check(typeof source === 'string' && source.length <= 192,fail);
  const tokens = source.replaceAll('**','^').replaceAll('π','pi').replaceAll('−','-')
    .match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_]\w*|\S/g);
  check(tokens && tokens.length <= 96,fail);
  let pos = 0;
  function parse(min = 1) {
    const token = tokens[pos++];
    let left;
    if (token === '(') {
      left = parse(); check(tokens[pos++] === ')',fail);
    } else if (token === '-' || token === '+') {
      const arg = parse(3); left = token === '-' ? x => -arg(x) : arg;
    } else if (unary.includes(token) || binary.includes(token)) {
      check(tokens[pos++] === '(',fail);
      const a = parse(), fn = Math[token];
      if (binary.includes(token)) {
        check(tokens[pos++] === ',',fail);
        const b = parse(); left = x => fn(a(x),b(x));
      } else left = x => fn(a(x));
      check(tokens[pos++] === ')',fail);
    } else if (token === 'pi') left = () => Math.PI;
    else if (token === 'e') left = () => Math.E;
    else if (token === 'x') left = x => x;
    else {
      const n = Number(token); check(Number.isFinite(n),fail); left = () => n;
    }
    while (Object.hasOwn(ops,tokens[pos]) && precedence[tokens[pos]] >= min) {
      const op = tokens[pos++], a = left, b = parse(precedence[op] + (op === '^' ? 0 : 1));
      left = x => ops[op](a(x),b(x));
    }
    return left;
  }
  const fn = parse(); check(pos === tokens.length,fail); return fn;
}
const number = {type:'number',minimum:-1e6,maximum:1e6};
const flag = {type:'boolean'};
const str = maxLength => ({type:'string',maxLength});
const id = {...str(40),pattern:'^[a-zA-Z0-9_-]+$'};
const array = (items,maxItems,minItems=0) => ({type:'array',items,minItems,maxItems});
const obj = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false});
const point = obj({id,x:number,y:number,size:{type:'integer',minimum:10,maximum:36},label:{...str(64),description:'Printed text. Defaults to empty. Use a point for freestanding text.'},
  dx:{...number,description:'Label offset in pixels right (default 12)'},dy:{...number,description:'Label offset in pixels down (default -12)'},
  mark:{type:'string',enum:['dot','open','none']}},['id','x','y']);
const shape = obj({type:{type:'string',enum:['path','polygon','circle','arc','angle','right','curve']},
  refs:{...array(id,100,1),description:'Point IDs. path/poly in order. circle [center,rim] or [center]+radius. arc [center,start,end] counterclockwise. angle/right [A,vertex,B].'},
  radius:{...number,minimum:0.000001},expr:{...str(192),description:'curve y=f(x), e.g. x^2-1, sqrt(x), sin(pi*x). Use explicit *.'},
  domain:array(number,2,2),dashed:flag,fill:flag,arrow:flag},['type']);
export const diagram = obj({title:{...str(80),minLength:1},bounds:{...array(number,4,4),description:'[xmin,xmax,ymin,ymax], equal units, y up. Leave room around geometry.'},
  axes:flag,ticks:flag,grid:flag,points:array(point,180),shapes:array(shape,180)},['title','bounds','points','shapes']);
export const readSchema = obj({id:{...id,description:'Omit for index. Supply ID for complete editable diagram.'}});
export const drawSchema = obj({id:{...id,description:'Omit to add. To edit, provide existing id and version from read_board.'},
  version:{type:'integer',minimum:0},diagram},['diagram']);
const item = obj({id,x:number,y:number,diagram},['id','x','y','diagram']);
const stateSchema = obj({version:{type:'integer',minimum:0},items:array(item,300)},['version','items']);
export function validate(schema,value,path='参数') {
  const {type,properties,required} = schema;
  if (type === 'object') {
    check(value && typeof value === 'object' && !Array.isArray(value),`${path} 应为对象`);
    for (const k of required) check(Object.hasOwn(value,k),`${path} 缺少 ${k}`);
    for (const k of Object.keys(value)) {
      check(Object.hasOwn(properties,k),`${path} 包含未知字段`);
      validate(properties[k],value[k],`${path}.${k}`);
    }
  } else if (type === 'array') {
    check(Array.isArray(value) && value.length>=schema.minItems && value.length<=schema.maxItems,`${path} 数组长度应为 ${schema.minItems} 至 ${schema.maxItems}`);
    value.forEach((v,i)=>validate(schema.items,v,`${path}[${i}]`));
  } else if (type === 'integer' || type === 'number') {
    check((type==='integer'?Number.isSafeInteger(value):Number.isFinite(value)) && value>=schema.minimum && value<=(schema.maximum??Infinity),`${path} 数值超出范围`);
  } else {
    check(typeof value === type && (!schema.enum || schema.enum.includes(value)),`${path} 格式错误`);
    if (type==='string') check(value.length<=(schema.maxLength??Infinity) && value.trim().length>=(schema.minLength??0) &&
      !/[\x00-\x1f]/.test(value) && (!schema.pattern || new RegExp(schema.pattern).test(value)),`${path} 文本格式错误`);
  }
}
export function validateDiagram(d) {
  validate(diagram,d,'图形');
  const [a,b,c,e] = d.bounds;
  check(b-a>=.001 && e-c>=.001,'坐标范围应按 x 最小、x 最大、y 最小、y 最大填写');
  const points = new Map(d.points.map(p=>[p.id,p]));
  check(points.size===d.points.length,'点的 ID 重复');
  check(d.points.length+d.shapes.length>0,'至少需要一个点或图元');
  check(d.shapes.filter(s=>s.type==='curve').length<=16,'每图至多 16 条函数曲线');
  for (const s of d.shapes) {
    const refs = s.refs || [], n = refs.length;
    check(refs.every(r=>points.has(r)),'请先定义图元引用的点');
    if (s.type==='curve') {
      expression(s.expr);
      check(!s.domain || s.domain[0]<s.domain[1],'定义域应从小到大');
    } else if (s.type==='circle') check(n===2 || (n===1 && s.radius),'圆需要圆心和圆上一点，或圆心和半径');
    else if (s.type==='path') check(n>=2,'折线至少需要两点');
    else if (s.type==='polygon') check(n>=3,'多边形至少需要三点');
    else check(n===3,'弧或角需要三点');
  }
  return d;
}
export function validateState(state) {
  validate(stateSchema,state);
  check(new Set(state.items.map(i=>i.id)).size===state.items.length,'图形 ID 重复');
  for (const i of state.items) validateDiagram(i.diagram);
  return state;
}
export const WIDTH=480, HEIGHT=360;
export function vacant(items) {
  for (let i=0;;i++) {
    const x=(i%3)*(WIDTH+56), y=Math.floor(i/3)*(HEIGHT+84);
    if (items.every(t=>Math.abs(t.x-x)>=WIDTH+16 || Math.abs(t.y-y)>=HEIGHT+38)) return {x,y};
  }
}
