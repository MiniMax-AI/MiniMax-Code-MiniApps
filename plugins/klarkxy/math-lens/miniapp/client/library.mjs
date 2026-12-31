import physics from './physics.mjs';
import chemistry from './chemistry.mjs';
import biology from './biology.mjs';
import geography from './geography.mjs';
import {validateDiagram} from './scene.mjs';

const math = [
  {title:'二次函数与直线',topic:'函数',build:()=>({title:'二次函数与直线',bounds:[-4,4,-3,5],axes:true,ticks:true,points:[],shapes:[{type:'curve',expr:'x^2-2'},{type:'curve',expr:'x'}]})},
  {title:'圆与切线',topic:'几何',build:()=>({title:'圆与切线',bounds:[-4,6,-4,4],points:[
    {id:'O',x:0,y:0,label:'O',mark:'dot',dx:-13,dy:12},{id:'A',x:1.8,y:2.4,label:'A',dy:-16},{id:'P',x:5,y:0,label:'P',dy:12}],
    shapes:[{type:'circle',refs:['O','A']},{type:'path',refs:['O','A','P','O']},{type:'right',refs:['O','A','P']}]})}
];
export const subjects = {物理:physics,化学:chemistry,生物:biology,地理:geography,数学:math};
export const library = Object.entries(subjects).flatMap(([subject,entries])=>
  entries.map(({topic,title,build})=>({subject,topic,title,build:()=>validateDiagram(build())})));
