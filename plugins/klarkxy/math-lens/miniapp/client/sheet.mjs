// Compile subject illustrations to the same editable primitives as chat drawings.
export function sheet(title) {
  const diagram = {title, bounds:[0,480,0,360], points:[], shapes:[]};
  function point(x,y,label='',mark='none',dx=0,dy=0) {
    const id = `p${diagram.points.length}`;
    const p = {id,x,y};
    if (label) Object.assign(p,{label,dx,dy,size:15});
    if (mark !== 'none') p.mark = mark;
    diagram.points.push(p);
    return id;
  }
  function shape(type,coords,options) {
    const refs = coords.map(p => Array.isArray(p) ? point(...p) : p);
    diagram.shapes.push({type,refs,...options});
  }
  return {diagram,point,text:(x,y,label)=>point(x,y,label),
    line:(coords,options)=>shape('path',coords,options),
    poly:(coords,options)=>shape('polygon',coords,options),
    circle:(x,y,radius,options)=>shape('circle',[[x,y]],{radius,...options})};
}
