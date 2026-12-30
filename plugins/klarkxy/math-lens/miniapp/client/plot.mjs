import {WIDTH as W,HEIGHT as H,expression} from './scene.mjs';
const ns='http://www.w3.org/2000/svg';
const ink='#151515';
function element(parent,name,attrs={},content) {
  const node=document.createElementNS(ns,name);
  for(const [k,v] of Object.entries(attrs)) node.setAttribute(k,v);
  if(content!==undefined) node.textContent=content;
  parent.append(node);
  return node;
}
export function projection({bounds:[a,b,c,d]}) {
  const k=Math.min((W-72)/(b-a),(H-68)/(d-c));
  const X=x=>W/2+(x-(a+b)/2)*k, Y=y=>H/2-(y-(c+d)/2)*k;
  return {X,Y,k};
}
// Break the sampled line at undefined values and opposite off-screen branches.
export function sample(shape,bounds,count=1200) {
  const [a,b,c,d]=bounds, f=expression(shape.expr);
  const lo=Math.max(a,shape.domain?.[0]??a), hi=Math.min(b,shape.domain?.[1]??b);
  const values=[];
  if(lo>hi) return values;
  let last;
  for(let i=0;i<=count;i++) {
    const x=i===count?hi:lo+i*(hi-lo)/count,y=f(x);
    if(!Number.isFinite(y)) {values.push(null);last=undefined;continue;}
    if((last<c && y>d)||(last>d && y<c)) {
      const mid=f(x-(hi-lo)/(2*count));
      if(!Number.isFinite(mid)||Math.abs(mid-(last+y)/2)>(d-c)/4) values.push(null);
    }
    values.push([x,Math.max(c-10*(d-c),Math.min(d+10*(d-c),y))]);
    last=y;
  }
  return values;
}
function polar([x,y],angle,r) {return [x+Math.cos(angle)*r,y+Math.sin(angle)*r];}
function direction([x,y],[u,v]) {return Math.atan2(v-y,u-x);}
function arrow(parent,p,q) {
  const angle=direction(p,q);
  element(parent,'polygon',{points:[q,polar(q,angle+2.84,10),polar(q,angle-2.84,10)].join(' '),fill:ink,stroke:'none'});
}
export function render(svg,item,edit=false) {
  svg.replaceChildren();
  svg.setAttribute('viewBox',`0 0 ${W} ${H}`);
  svg.setAttribute('width',W);svg.setAttribute('height',H);
  svg.setAttribute('aria-label',item.diagram.title);
  const d=item.diagram,{X,Y,k}=projection(d),[a,b,c,h]=d.bounds;
  const point=p=>[X(p.x),Y(p.y)];
  const points=new Map(d.points.map(p=>[p.id,point(p)]));
  const root=element(svg,'g',{fill:'none',stroke:ink,'stroke-width':1.85,'stroke-linejoin':'round','stroke-linecap':'round'});
  const line=(p,q,attrs={})=>element(root,'line',{x1:p[0],y1:p[1],x2:q[0],y2:q[1],...attrs});
  function text(x,y,value,size=20,attrs={}) {
    return element(root,'text',{x,y,'text-anchor':'middle','dominant-baseline':'central',stroke:'white','stroke-width':3,'paint-order':'stroke',fill:ink,
      'font-family':'Times New Roman, SimSun, serif','font-style':/^[a-zA-Z][′'₀-₉]*$/.test(value)?'italic':'normal','font-size':size,...attrs},value);
  }
  const xAxis=c<=0&&h>=0,yAxis=a<=0&&b>=0;
  if(d.grid||d.axes) {
    const step=d3.tickStep(0,Math.max(b-a,h-c),Math.max(X(b)-X(a),Y(c)-Y(h))/48);
    const ticks=(lo,hi)=>d3.ticks(lo,hi,Math.max(1,Math.round((hi-lo)/step)));
    const grid={stroke:'#dadada','stroke-width':.8};
    for(const x of ticks(a,b)) {
      if(d.grid) line([X(x),Y(c)],[X(x),Y(h)],grid);
      if(d.axes&&d.ticks&&xAxis&&x!==0) {
        line([X(x),Y(0)],[X(x),Y(0)-5],{'stroke-width':1.2});text(X(x),Y(0)+14,String(x),15);
      }
    }
    for(const y of ticks(c,h)) {
      if(d.grid) line([X(a),Y(y)],[X(b),Y(y)],grid);
      if(d.axes&&d.ticks&&yAxis&&y!==0) {
        line([X(0),Y(y)],[X(0)+5,Y(y)],{'stroke-width':1.2});text(X(0)-8,Y(y),String(y),15,{'text-anchor':'end'});
      }
    }
    if(d.axes) {
      const axis=(p,q)=>{line(p,q,{'stroke-width':1.3});arrow(root,p,q);};
      if(xAxis) {axis([X(a),Y(0)],[X(b)+10,Y(0)]);text(X(b)+16,Y(0)+13,'x');}
      if(yAxis) {axis([X(0),Y(c)],[X(0),Y(h)-10]);text(X(0)+14,Y(h)-12,'y');}
      if(xAxis&&yAxis&&!d.points.some(p=>p.x===0&&p.y===0&&p.label)) text(X(0)-12,Y(0)+14,'O',17);
    }
  }
  const clip='curve-'+item.id;
  element(element(svg,'clipPath',{id:clip}),'rect',{x:X(a),y:Y(h),width:X(b)-X(a),height:Y(c)-Y(h)});
  for(const s of d.shapes) {
    const refs=(s.refs||[]).map(id=>points.get(id)),[p,q,r]=refs;
    const attr=s.dashed?{'stroke-dasharray':'6 5'}:{};
    if(s.fill) Object.assign(attr,{fill:'#111','fill-opacity':.09});
    if(s.type==='curve') {
      const path=d3.line().defined(v=>v!==null).x(v=>X(v[0])).y(v=>Y(v[1]))(sample(s,d.bounds));
      if(path) element(root,'path',{d:path,'clip-path':`url(#${clip})`,...attr});
    } else if(s.type==='polygon'||s.type==='path') {
      element(root,s.type==='path'?'polyline':'polygon',{points:refs.join(' '),...attr});
      if(s.arrow) arrow(root,refs.at(-2),refs.at(-1));
    } else if(s.type==='circle') {
      element(root,'circle',{cx:p[0],cy:p[1],r:q?Math.hypot(p[0]-q[0],p[1]-q[1]):s.radius*k,...attr});
    } else {
      const arc=s.type==='arc', center=arc?p:q, start=arc?q:p;
      const a1=direction(center,start), a2=direction(center,r);
      const radius=arc?Math.hypot(p[0]-q[0],p[1]-q[1]):s.type==='right'?12:22;
      const u=polar(center,a1,radius),v=polar(center,a2,radius);
      if(s.type==='right') {
        element(root,'polyline',{points:[u,polar(u,a2,radius),v].join(' '),'stroke-width':1.4,...attr});
      } else {
        const delta=(a1-a2+Math.PI*2)%(Math.PI*2);
        element(root,'path',{d:`M${u} A${radius},${radius} 0 ${+(arc&&delta>Math.PI)} ${+(!arc&&delta>Math.PI)} ${v}`,...attr});
      }
    }
  }
  for(const p of d.points) {
    const [x,y]=point(p);
    if(p.mark==='open'||p.mark==='dot') element(root,'circle',{cx:x,cy:y,r:3.35,fill:p.mark==='open'?'white':ink});
    if(edit) element(root,'circle',{cx:x,cy:y,r:7,class:'handle','data-point':p.id});
  }
  for(const p of d.points) if(p.label) {
    const [x,y]=point(p);
    text(x+(p.dx??12),y+(p.dy??-12),p.label,p.size??20,edit?{'data-label':p.id}:{});
  }
  return svg;
}
export async function prepareExport(item,canvas) {
  const svg=render(document.createElementNS(ns,'svg'),item);
  const source=new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml;charset=utf-8'});
  const url=URL.createObjectURL(source);
  try {
    const img=new Image();img.src=url;await img.decode();
    const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,W*4,H*4);ctx.drawImage(img,0,0,W*4,H*4);
    const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!png) throw new Error('PNG');
    return format=>{
      const link=document.createElement('a');
      link.download=(item.diagram.title.replace(/[\\/:*?"<>|]/g,'_')||'figure')+'.'+format;
      link.href=URL.createObjectURL(format==='png'?png:source);
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    };
  } finally {URL.revokeObjectURL(url);}
}
