import{T as ee,S as pe}from"./Select-P9AqjsDB.js";import{I as te}from"./Input-DS3FhrY_.js";import{d as H,o,c as s,a as r,n as j,P as w,R as N,F as E,i as S,j as W,b4 as ke,b5 as _e,b6 as xe,b7 as $e,b8 as Ae,az as Ce,a4 as re,a2 as _,a6 as X,a8 as Se,aE as ue,aa as Ee,ac as Ue,b9 as Ge,af as ge,ap as Q,ao as ze,a_ as Le,r as P,b as Xe,A as Fe,e as d,w as v,u as l,B as T,t as b,g as R,C as de,aq as Ye,f as $,D as He}from"./index-Bmcyfv7z.js";import{C as ve}from"./CheckboxGroup-iTsKmCjZ.js";import{f as K,N as F,_ as Qe}from"./_plugin-vue_export-helper-DdbJvs3T.js";import{u as Je}from"./use-message-BaVpnNbE.js";import{S as Ke}from"./Spin-CCColBh4.js";import{c as he,d as ye}from"./format-B8CnorUZ.js";import{C as Ze}from"./CloudDownloadOutline-Cwn6t3sl.js";import{S as et}from"./SearchOutline-BOYIL3j0.js";import{V as tt}from"./VideocamOutline-DoUnrAre.js";import{D as me}from"./DownloadOutline-ZlR9MTyd.js";import{R as rt}from"./RefreshOutline-CIl2qHSI.js";import"./use-compitable-CSVBov8c.js";const ot=["id"],it=["stop-color"],at=["stop-color"],st=["viewBox"],lt=["d","stroke-width"],nt=["d","stroke-width"],ct={success:(o(),S($e)),error:(o(),S(xe)),warning:(o(),S(_e)),info:(o(),S(ke))};var ut=H({name:"ProgressCircle",props:{clsPrefix:{type:String,required:!0},status:{type:String,required:!0},strokeWidth:{type:Number,required:!0},fillColor:[String,Object],railColor:String,railStyle:[String,Object],percentage:{type:Number,default:0},offsetDegree:{type:Number,default:0},showIndicator:{type:Boolean,required:!0},indicatorTextColor:String,unit:String,viewBoxWidth:{type:Number,required:!0},gapDegree:{type:Number,required:!0},gapOffsetDegree:{type:Number,default:0}},setup(t,{slots:c}){const k=W(()=>{const n="gradient",{fillColor:p}=t;return typeof p=="object"?`${n}-${Ae(JSON.stringify(p))}`:n});function I(n,p,y,u){const{gapDegree:z,viewBoxWidth:C,strokeWidth:q}=t,h=50,B=0,g=h,f=0,O=100,V=50+q/2,D=`M ${V},${V} m ${B},${g}
      a ${h},${h} 0 1 1 ${f},-100
      a ${h},${h} 0 1 1 0,${O}`,M=Math.PI*2*h;return{pathString:D,pathStyle:{stroke:u==="rail"?y:typeof t.fillColor=="object"?`url(#${k.value})`:y,strokeDasharray:`${Math.min(n,100)/100*(M-z)}px ${C*8}px`,strokeDashoffset:`-${z/2}px`,transformOrigin:p?"center":void 0,transform:p?`rotate(${p}deg)`:void 0}}}const x=()=>{const n=typeof t.fillColor=="object",p=n?t.fillColor.stops[0]:"",y=n?t.fillColor.stops[1]:"";return n&&(o(),s("defs",null,[r("linearGradient",{id:k.value,x1:"0%",y1:"100%",x2:"100%",y2:"0%"},[r("stop",{offset:"0%","stop-color":p},null,8,it),r("stop",{offset:"100%","stop-color":y},null,8,at)],8,ot)]))};return()=>{const{fillColor:n,railColor:p,strokeWidth:y,offsetDegree:u,status:z,percentage:C,showIndicator:q,indicatorTextColor:h,unit:B,gapOffsetDegree:g,clsPrefix:f}=t,{pathString:O,pathStyle:V}=I(100,0,p,"rail"),{pathString:D,pathStyle:M}=I(C,u,n,"fill"),A=100+y;return o(),s("div",{class:w(`${f}-progress-content`),role:"none"},[r("div",{class:w(`${f}-progress-graph`),"aria-hidden":!0},[r("div",{class:w(`${f}-progress-graph-circle`),style:j({transform:g?`rotate(${g}deg)`:void 0})},[(o(),s("svg",{viewBox:`0 0 ${A} ${A}`},[N(()=>x()),r("g",null,[r("path",{class:w(`${f}-progress-graph-circle-rail`),d:O,"stroke-width":y,"stroke-linecap":"round",fill:"none",style:j(V)},null,14,lt)]),r("g",null,[r("path",{class:w([`${f}-progress-graph-circle-fill`,C===0&&`${f}-progress-graph-circle-fill--empty`]),d:D,"stroke-width":y,"stroke-linecap":"round",fill:"none",style:j(M)},null,14,nt)])],8,st))],6)],2),q?(o(),s("div",{key:0},[c.default?(o(),s("div",{key:0,class:w(`${f}-progress-custom-content`),role:"none"},[N(()=>c.default())],2)):(o(),s(E,{key:1},[z!=="default"?(o(),s("div",{key:0,class:w(`${f}-progress-icon`),"aria-hidden":!0},[(o(),S(Ce,{clsPrefix:f},{default:()=>ct[z]},1032,["clsPrefix"]))],2)):(o(),s("div",{key:1,class:w(`${f}-progress-text`),style:j({color:h}),role:"none"},[r("span",{class:w(`${f}-progress-text__percentage`)},[N(()=>C)],2),r("span",{class:w(`${f}-progress-text__unit`)},[N(()=>B)],2)],6))],64))])):N(()=>null)],2)}}});const dt={success:(o(),S($e)),error:(o(),S(xe)),warning:(o(),S(_e)),info:(o(),S(ke))};var ft=H({name:"ProgressLine",props:{clsPrefix:{type:String,required:!0},percentage:{type:Number,default:0},railColor:String,railStyle:[String,Object],fillColor:[String,Object],status:{type:String,required:!0},indicatorPlacement:{type:String,required:!0},indicatorTextColor:String,unit:{type:String,default:"%"},processing:{type:Boolean,required:!0},showIndicator:{type:Boolean,required:!0},height:[String,Number],railBorderRadius:[String,Number],fillBorderRadius:[String,Number]},setup(t,{slots:c}){const k=W(()=>K(t.height)),I=W(()=>typeof t.fillColor=="object"?`linear-gradient(to right, ${t.fillColor?.stops[0]} , ${t.fillColor?.stops[1]})`:t.fillColor),x=W(()=>t.railBorderRadius!==void 0?K(t.railBorderRadius):t.height!==void 0?K(t.height,{c:.5}):""),n=W(()=>t.fillBorderRadius!==void 0?K(t.fillBorderRadius):t.railBorderRadius!==void 0?K(t.railBorderRadius):t.height!==void 0?K(t.height,{c:.5}):"");return()=>{const{indicatorPlacement:p,railColor:y,railStyle:u,percentage:z,unit:C,indicatorTextColor:q,status:h,showIndicator:B,processing:g,clsPrefix:f}=t;return o(),s("div",{class:w(`${f}-progress-content`),role:"none"},[r("div",{class:w(`${f}-progress-graph`),"aria-hidden":!0},[r("div",{class:w([`${f}-progress-graph-line`,{[`${f}-progress-graph-line--indicator-${p}`]:!0}])},[r("div",{class:w(`${f}-progress-graph-line-rail`),style:j([{backgroundColor:y,height:k.value,borderRadius:x.value},u])},[r("div",{class:w([`${f}-progress-graph-line-fill`,g&&`${f}-progress-graph-line-fill--processing`]),style:j({maxWidth:`${t.percentage}%`,background:I.value,height:k.value,lineHeight:k.value,borderRadius:n.value})},[p==="inside"?(o(),s("div",{key:0,class:w(`${f}-progress-graph-line-indicator`),style:j({color:q})},[c.default?(o(),s(E,{key:0},[N(()=>c.default())],64)):(o(),s(E,{key:1},[N(()=>`${z}${C}`)],64))],6)):N(()=>null)],6)],6)],2)],2),B&&p==="outside"?(o(),s("div",{key:0},[c.default?(o(),s("div",{key:0,class:w(`${f}-progress-custom-content`),style:j({color:q}),role:"none"},[N(()=>c.default())],6)):(o(),s(E,{key:1},[h==="default"?(o(),s("div",{key:0,role:"none",class:w(`${f}-progress-icon ${f}-progress-icon--as-text`),style:j({color:q})},[N(()=>z),N(()=>C)],6)):(o(),s("div",{key:1,class:w(`${f}-progress-icon`),"aria-hidden":!0},[(o(),S(Ce,{clsPrefix:f},{default:()=>dt[h]},1032,["clsPrefix"]))],2))],64))])):N(()=>null)],2)}}});const pt=["id"],gt=["stop-color"],vt=["stop-color"],ht=["d","stroke-width"],yt=["d","stroke-width"],mt=["viewBox"];function be(t,c,k=100){return`m ${k/2} ${k/2-t} a ${t} ${t} 0 1 1 0 ${2*t} a ${t} ${t} 0 1 1 0 -${2*t}`}var bt=H({name:"ProgressMultipleCircle",props:{clsPrefix:{type:String,required:!0},viewBoxWidth:{type:Number,required:!0},percentage:{type:Array,default:[0]},strokeWidth:{type:Number,required:!0},circleGap:{type:Number,required:!0},showIndicator:{type:Boolean,required:!0},fillColor:{type:Array,default:()=>[]},railColor:{type:Array,default:()=>[]},railStyle:{type:Array,default:()=>[]}},setup(t,{slots:c}){const k=W(()=>t.percentage.map((x,n)=>`${Math.PI*x/100*(t.viewBoxWidth/2-t.strokeWidth/2*(1+2*n)-t.circleGap*n)*2}, ${t.viewBoxWidth*8}`)),I=(x,n)=>{const p=t.fillColor[n],y=typeof p=="object"?p.stops[0]:"",u=typeof p=="object"?p.stops[1]:"";return typeof t.fillColor[n]=="object"&&(o(),s("linearGradient",{id:`gradient-${n}`,x1:"100%",y1:"0%",x2:"0%",y2:"100%"},[r("stop",{offset:"0%","stop-color":y},null,8,gt),r("stop",{offset:"100%","stop-color":u},null,8,vt)],8,pt))};return()=>{const{viewBoxWidth:x,strokeWidth:n,circleGap:p,showIndicator:y,fillColor:u,railColor:z,railStyle:C,percentage:q,clsPrefix:h}=t;return o(),s("div",{class:w(`${h}-progress-content`),role:"none"},[r("div",{class:w(`${h}-progress-graph`),"aria-hidden":!0},[r("div",{class:w(`${h}-progress-graph-circle`)},[(o(),s("svg",{viewBox:`0 0 ${x} ${x}`},[r("defs",null,[N(()=>q.map((B,g)=>I(B,g)))]),N(()=>q.map((B,g)=>(o(),s("g",{key:g},[r("path",{class:w(`${h}-progress-graph-circle-rail`),d:be(x/2-n/2*(1+2*g)-p*g,n,x),"stroke-width":n,"stroke-linecap":"round",fill:"none",style:j([{strokeDashoffset:0,stroke:z[g]},C[g]])},null,14,ht),r("path",{class:w([`${h}-progress-graph-circle-fill`,B===0&&`${h}-progress-graph-circle-fill--empty`]),d:be(x/2-n/2*(1+2*g)-p*g,n,x),"stroke-width":n,"stroke-linecap":"round",fill:"none",style:j({strokeDasharray:k.value[g],strokeDashoffset:0,stroke:typeof u[g]=="object"?`url(#gradient-${g})`:u[g]})},null,14,yt)]))))],8,mt))],2)],2),y&&c.default?(o(),s("div",{key:0},[r("div",{class:w(`${h}-progress-text`)},[N(()=>c.default())],2)])):N(()=>null)],2)}}}),wt=re([_("progress",{display:"inline-block"},[_("progress-icon",`
 color: var(--n-icon-color);
 transition: color .3s var(--n-bezier);
 `),X("line",`
 width: 100%;
 display: block;
 `,[_("progress-content",`
 display: flex;
 align-items: center;
 `,[_("progress-graph",{flex:1})]),_("progress-custom-content",{marginLeft:"14px"}),_("progress-icon",`
 width: 30px;
 padding-left: 14px;
 height: var(--n-icon-size-line);
 line-height: var(--n-icon-size-line);
 font-size: var(--n-icon-size-line);
 `,[X("as-text",`
 color: var(--n-text-color-line-outer);
 text-align: center;
 width: 40px;
 font-size: var(--n-font-size);
 padding-left: 4px;
 transition: color .3s var(--n-bezier);
 `)])]),X("circle, dashboard",{width:"120px"},[_("progress-custom-content",`
 position: absolute;
 left: 50%;
 top: 50%;
 transform: translateX(-50%) translateY(-50%);
 display: flex;
 align-items: center;
 justify-content: center;
 `),_("progress-text",`
 position: absolute;
 left: 50%;
 top: 50%;
 transform: translateX(-50%) translateY(-50%);
 display: flex;
 align-items: center;
 color: inherit;
 font-size: var(--n-font-size-circle);
 color: var(--n-text-color-circle);
 font-weight: var(--n-font-weight-circle);
 transition: color .3s var(--n-bezier);
 white-space: nowrap;
 `),_("progress-icon",`
 position: absolute;
 left: 50%;
 top: 50%;
 transform: translateX(-50%) translateY(-50%);
 display: flex;
 align-items: center;
 color: var(--n-icon-color);
 font-size: var(--n-icon-size-circle);
 `)]),X("multiple-circle",`
 width: 200px;
 color: inherit;
 `,[_("progress-text",`
 font-weight: var(--n-font-weight-circle);
 color: var(--n-text-color-circle);
 position: absolute;
 left: 50%;
 top: 50%;
 transform: translateX(-50%) translateY(-50%);
 display: flex;
 align-items: center;
 justify-content: center;
 transition: color .3s var(--n-bezier);
 `)]),_("progress-content",{position:"relative"}),_("progress-graph",{position:"relative"},[_("progress-graph-circle",[re("svg",{verticalAlign:"bottom"}),_("progress-graph-circle-fill",`
 stroke: var(--n-fill-color);
 transition:
 opacity .3s var(--n-bezier),
 stroke .3s var(--n-bezier),
 stroke-dasharray .3s var(--n-bezier);
 `,[X("empty",{opacity:0})]),_("progress-graph-circle-rail",`
 transition: stroke .3s var(--n-bezier);
 overflow: hidden;
 stroke: var(--n-rail-color);
 `)]),_("progress-graph-line",[X("indicator-inside",[_("progress-graph-line-rail",`
 height: 16px;
 line-height: 16px;
 border-radius: 10px;
 `,[_("progress-graph-line-fill",`
 height: inherit;
 border-radius: 10px;
 `),_("progress-graph-line-indicator",`
 background: #0000;
 white-space: nowrap;
 text-align: right;
 margin-left: 14px;
 margin-right: 14px;
 height: inherit;
 font-size: 12px;
 color: var(--n-text-color-line-inner);
 transition: color .3s var(--n-bezier);
 `)])]),X("indicator-inside-label",`
 height: 16px;
 display: flex;
 align-items: center;
 `,[_("progress-graph-line-rail",`
 flex: 1;
 transition: background-color .3s var(--n-bezier);
 `),_("progress-graph-line-indicator",`
 background: var(--n-fill-color);
 font-size: 12px;
 transform: translateZ(0);
 display: flex;
 vertical-align: middle;
 height: 16px;
 line-height: 16px;
 padding: 0 10px;
 border-radius: 10px;
 position: absolute;
 white-space: nowrap;
 color: var(--n-text-color-line-inner);
 transition:
 right .2s var(--n-bezier),
 color .3s var(--n-bezier),
 background-color .3s var(--n-bezier);
 `)]),_("progress-graph-line-rail",`
 position: relative;
 overflow: hidden;
 height: var(--n-rail-height);
 border-radius: 5px;
 background-color: var(--n-rail-color);
 transition: background-color .3s var(--n-bezier);
 `,[_("progress-graph-line-fill",`
 background: var(--n-fill-color);
 position: relative;
 border-radius: 5px;
 height: inherit;
 width: 100%;
 max-width: 0%;
 transition:
 background-color .3s var(--n-bezier),
 max-width .2s var(--n-bezier);
 `,[X("processing",[re("&::after",`
 content: "";
 background-image: var(--n-line-bg-processing);
 animation: progress-processing-animation 2s var(--n-bezier) infinite;
 `)])])])])])]),re("@keyframes progress-processing-animation",`
 0% {
 position: absolute;
 left: 0;
 top: 0;
 bottom: 0;
 right: 100%;
 opacity: 1;
 }
 66% {
 position: absolute;
 left: 0;
 top: 0;
 bottom: 0;
 right: 0;
 opacity: 0;
 }
 100% {
 position: absolute;
 left: 0;
 top: 0;
 bottom: 0;
 right: 0;
 opacity: 0;
 }
 `)]);const kt=["aria-valuenow","role"],_t={...Se.props,processing:Boolean,type:{type:String,default:"line"},gapDegree:Number,gapOffsetDegree:Number,status:{type:String,default:"default"},railColor:[String,Array],railStyle:[String,Array],color:[String,Array,Object],viewBoxWidth:{type:Number,default:100},strokeWidth:{type:Number,default:7},percentage:[Number,Array],unit:{type:String,default:"%"},showIndicator:{type:Boolean,default:!0},indicatorPosition:{type:String,default:"outside"},indicatorPlacement:{type:String,default:"outside"},indicatorTextColor:String,circleGap:{type:Number,default:1},height:Number,borderRadius:[String,Number],fillBorderRadius:[String,Number],offsetDegree:Number};var xt=H({name:"Progress",props:_t,setup(t){const c=W(()=>t.indicatorPlacement||t.indicatorPosition),k=W(()=>{if(t.gapDegree||t.gapDegree===0)return t.gapDegree;if(t.type==="dashboard")return 75}),{mergedClsPrefixRef:I,inlineThemeDisabled:x}=Ee(t),n=Se("Progress","-progress",wt,Ge,t,I),p=W(()=>{const{status:u}=t,{common:{cubicBezierEaseInOut:z},self:{fontSize:C,fontSizeCircle:q,railColor:h,railHeight:B,iconSizeCircle:g,iconSizeLine:f,textColorCircle:O,textColorLineInner:V,textColorLineOuter:D,lineBgProcessing:M,fontWeightCircle:A,[ge("iconColor",u)]:Y,[ge("fillColor",u)]:U}}=n.value;return{"--n-bezier":z,"--n-fill-color":U,"--n-font-size":C,"--n-font-size-circle":q,"--n-font-weight-circle":A,"--n-icon-color":Y,"--n-icon-size-circle":g,"--n-icon-size-line":f,"--n-line-bg-processing":M,"--n-rail-color":h,"--n-rail-height":B,"--n-text-color-circle":O,"--n-text-color-line-inner":V,"--n-text-color-line-outer":D}}),y=x?Ue("progress",W(()=>t.status[0]),p,t):void 0;return{mergedClsPrefix:I,mergedIndicatorPlacement:c,gapDeg:k,cssVars:x?void 0:p,themeClass:y?.themeClass,onRender:y?.onRender}},render(){const{type:t,cssVars:c,indicatorTextColor:k,showIndicator:I,status:x,railColor:n,railStyle:p,color:y,percentage:u,viewBoxWidth:z,strokeWidth:C,mergedIndicatorPlacement:q,unit:h,borderRadius:B,fillBorderRadius:g,height:f,processing:O,circleGap:V,mergedClsPrefix:D,gapDeg:M,gapOffsetDegree:A,themeClass:Y,$slots:U,onRender:oe}=this;return oe?.(),o(),s("div",{class:w([Y,`${D}-progress`,`${D}-progress--${t}`,`${D}-progress--${x}`]),style:j(c),"aria-valuemax":100,"aria-valuemin":0,"aria-valuenow":u,role:t==="circle"||t==="line"||t==="dashboard"?"progressbar":"none"},[t==="circle"||t==="dashboard"?(o(),S(ut,{key:0,clsPrefix:D,status:x,showIndicator:I,indicatorTextColor:k,railColor:n,fillColor:y,railStyle:p,offsetDegree:this.offsetDegree,percentage:u,viewBoxWidth:z,strokeWidth:C,gapDegree:M===void 0?t==="dashboard"?75:0:M,gapOffsetDegree:A,unit:h},ue(U),1032,["clsPrefix","status","showIndicator","indicatorTextColor","railColor","fillColor","railStyle","offsetDegree","percentage","viewBoxWidth","strokeWidth","gapDegree","gapOffsetDegree","unit"])):(o(),s(E,{key:1},[t==="line"?(o(),S(ft,{key:0,clsPrefix:D,status:x,showIndicator:I,indicatorTextColor:k,railColor:n,fillColor:y,railStyle:p,percentage:u,processing:O,indicatorPlacement:q,unit:h,fillBorderRadius:g,railBorderRadius:B,height:f},ue(U),1032,["clsPrefix","status","showIndicator","indicatorTextColor","railColor","fillColor","railStyle","percentage","processing","indicatorPlacement","unit","fillBorderRadius","railBorderRadius","height"])):(o(),s(E,{key:1},[t==="multiple-circle"?(o(),S(bt,{key:0,clsPrefix:D,strokeWidth:C,railColor:n,fillColor:y,railStyle:p,viewBoxWidth:z,percentage:u,showIndicator:I,circleGap:V},ue(U),1032,["clsPrefix","strokeWidth","railColor","fillColor","railStyle","viewBoxWidth","percentage","showIndicator","circleGap"])):N(()=>null)],64))],64))],14,kt)}});const $t={xmlns:"http://www.w3.org/2000/svg","xmlns:xlink":"http://www.w3.org/1999/xlink",viewBox:"0 0 512 512"},Ct=H({name:"CopyOutline",render:function(c,k){return o(),s("svg",$t,k[0]||(k[0]=[r("rect",{x:"128",y:"128",width:"336",height:"336",rx:"57",ry:"57",fill:"none",stroke:"currentColor","stroke-linejoin":"round","stroke-width":"32"},null,-1),r("path",{d:"M383.5 128l.5-24a56.16 56.16 0 0 0-56-56H112a64.19 64.19 0 0 0-64 64v216a56.16 56.16 0 0 0 56 56h24",fill:"none",stroke:"currentColor","stroke-linecap":"round","stroke-linejoin":"round","stroke-width":"32"},null,-1)]))}}),St={xmlns:"http://www.w3.org/2000/svg","xmlns:xlink":"http://www.w3.org/1999/xlink",viewBox:"0 0 512 512"},zt=H({name:"MusicalNotesOutline",render:function(c,k){return o(),s("svg",St,k[0]||(k[0]=[r("path",{d:"M192 218v-6c0-14.84 10-27 24.24-30.59l174.59-46.68A20 20 0 0 1 416 154v22",fill:"none",stroke:"currentColor","stroke-linecap":"round","stroke-linejoin":"round","stroke-width":"32"},null,-1),r("path",{d:"M416 295.94v80c0 13.91-8.93 25.59-22 30l-22 8c-25.9 8.72-52-10.42-52-38h0a33.37 33.37 0 0 1 23-32l51-18.15c13.07-4.4 22-15.94 22-29.85V58a10 10 0 0 0-12.6-9.61L204 102a16.48 16.48 0 0 0-12 16v226c0 13.91-8.93 25.6-22 30l-52 18c-13.88 4.68-22 17.22-22 32h0c0 27.58 26.52 46.55 52 38l22-8c13.07-4.4 22-16.08 22-30v-80",fill:"none",stroke:"currentColor","stroke-linecap":"round","stroke-linejoin":"round","stroke-width":"32"},null,-1)]))}}),we=t=>Q("/v1/shortvideo/parse",{text:t}),Pt=t=>Q("/v1/shortvideo/download",t),Bt=t=>Q("/v1/shortvideo/enumerate",{url:t}),Rt=t=>Q("/v1/shortvideo/batch",t),qt=()=>ze("/v1/shortvideo/tasks"),Nt=t=>Q(`/v1/shortvideo/tasks/${t}/cancel`),Dt=t=>Q(`/v1/shortvideo/tasks/${t}/retry`),It=()=>ze("/v1/shortvideo/cookie"),Ot=t=>Q("/v1/shortvideo/cookie",{cookie:t}),Tt=()=>Le("/v1/shortvideo/cookie"),Mt={class:"page"},Wt={class:"page-head"},Vt={class:"toolbar"},jt={class:"hero panel"},At={class:"hero-line"},Et={class:"hero-foot"},Ut={key:1,class:"result panel fade-up"},Gt={class:"result-main"},Lt=["src"],Xt={key:1,class:"cover placeholder"},Ft={class:"meta"},Yt={class:"title-row"},Ht={class:"sub"},Qt={class:"mono"},Jt={key:0},Kt={key:1},Zt={class:"actions"},er={class:"batch panel"},tr={class:"batch-source"},rr={class:"batch-actions"},or={key:0,class:"batch-list"},ir=["src"],ar={class:"batch-meta"},sr={class:"batch-title"},lr={class:"batch-sub"},nr={key:0},cr={key:1,class:"batch-error"},ur={class:"tasks"},dr={class:"section-head"},fr={key:0,class:"empty"},pr={class:"task-head"},gr={class:"task-title"},vr={class:"mono task-id"},hr={class:"task-actions"},yr={class:"task-progress"},mr={class:"task-numbers"},br={key:0,class:"task-error"},wr={class:"items"},kr={class:"item-label"},_r={key:0,class:"item-path mono"},xr={key:2,class:"item-error"},$r={class:"cookie-status"},Cr={key:0},Sr={class:"cookie-actions"},zr=H({__name:"ShortVideoView",setup(t){const c=Je(),k={value:!1};function I(){try{return window.sessionStorage.getItem("shortvideo_authorized")==="1"}catch{return k.value}}function x(a){k.value=a;try{a?window.sessionStorage.setItem("shortvideo_authorized","1"):window.sessionStorage.removeItem("shortvideo_authorized")}catch{}}const n=P(I()),p=P(""),y=P(!1),u=P(null),z=P(""),C=P([]),q=P(!1),h=P(!1),B=P(""),g=P(null),f=P(""),O=P([]),V=P(!1),D=P(!1),M=P(""),A=P(""),Y=P(!1);let U;const oe=W(()=>(u.value?.qualities??[]).map(a=>({label:a.bitrate>0?`${a.label} · ${Math.round(a.bitrate/1e3)} kbps`:a.label,value:a.label}))),Pe=W(()=>C.value.filter(a=>a.status==="running"||a.status==="pending")),fe=W(()=>(O.value.find(e=>e.view?.qualities.length)?.view?.qualities??[]).map(e=>({label:e.bitrate>0?`${e.label} · ${Math.round(e.bitrate/1e3)} kbps`:e.label,value:e.label})));function Be(a){n.value=a,x(a)}async function Re(){if(!n.value){c.warning("请先确认内容为本人作品或已获得授权");return}if(!p.value.trim()){c.warning("请粘贴抖音分享链接或分享文案");return}y.value=!0,u.value=null;try{const a=await we(p.value.trim());u.value=a,z.value=a.qualities[0]?.label??""}catch(a){c.error(a instanceof Error?a.message:"解析失败")}finally{y.value=!1}}async function ie(a){if(u.value){if(!n.value){c.warning("请先确认内容为本人作品或已获得授权");return}try{const e=await Pt({aweme_id:u.value.aweme_id,quality:z.value,parts:a});c.success(`已创建下载任务 #${e.task_id}`),await L(!0)}catch(e){c.error(e instanceof Error?e.message:"创建任务失败")}}}async function qe(){const a=f.value.split(/\r?\n/).map(m=>m.trim()).filter(Boolean).slice(0,20);if(!a.length){c.warning("请每行粘贴一条抖音作品链接");return}V.value=!0;const e=[];for(const m of a)try{const G=await we(m);e.push({link:m,view:G,selected:!0})}catch(G){e.push({link:m,error:G instanceof Error?G.message:"解析失败",selected:!1})}O.value=e;const i=e.find(m=>m.view?.qualities.length)?.view;i?.qualities[0]&&(M.value=i.qualities[0].label),V.value=!1}async function Ne(){if(!n.value){c.warning("请先确认内容为本人作品或已获得授权");return}if(!A.value.trim()){c.warning("请粘贴抖音主页或合集链接");return}Y.value=!0;try{const a=await Bt(A.value.trim());if(!a.items.length){c.warning("没有抓到作品，可能需要先在抖音完成登录/验证，或页面尚未加载完");return}const e=20;O.value=a.items.map((i,m)=>{const G=i.kind==="note"?"images":"video";return{link:`https://www.douyin.com/${i.kind==="note"?"note":"video"}/${i.aweme_id}`,selected:m<e,view:{aweme_id:i.aweme_id,kind:G,title:i.title||i.aweme_id,author:"",sec_uid:"",create_time:0,cover:"",duration_ms:0,qualities:[],image_count:0,has_audio:!1}}}),c.success(a.items.length>e?`已枚举 ${a.items.length} 条作品，只默认勾选前 ${e} 条（后端一次最多 20 条），其余请分批提交`:`已枚举 ${a.items.length} 条作品，请勾选后开始批量下载`)}catch(a){c.error(a instanceof Error?a.message:"自动枚举失败")}finally{Y.value=!1}}async function De(){if(!n.value){c.warning("请先确认内容为本人作品或已获得授权");return}const a=O.value.filter(e=>e.selected&&e.view).map(e=>e.link);if(!a.length){c.warning("请至少选择一条可下载的作品");return}D.value=!0;try{const e=await Rt({links:a,quality:M.value||"highest"});c.success(`已创建批量任务，共 ${e.task_ids.length} 条`),e.errors.length&&c.warning(`${e.errors.length} 条失败，见任务列表`),await L(!0)}catch(e){c.error(e instanceof Error?e.message:"批量下载失败")}finally{D.value=!1}}let ae=!1,se=!1,Z=!1;async function L(a=!1){if(!Z){if(ae){a&&(se=!0);return}ae=!0,q.value=!0;try{C.value=await qt()}catch{}finally{ae=!1,q.value=!1,se&&!Z&&(se=!1,L(!0))}}}const le=P(new Set),ne=P(new Set);async function Ie(a){if(!le.value.has(a.id)){le.value.add(a.id);try{await Nt(a.id),await L(!0)}catch(e){c.error(e instanceof Error?e.message:"取消失败")}finally{le.value.delete(a.id)}}}async function Oe(a){if(!ne.value.has(a.id)){ne.value.add(a.id);try{await Dt(a.id),await L(!0)}catch(e){c.error(e instanceof Error?e.message:"重试失败")}finally{ne.value.delete(a.id)}}}async function Te(a){if(a)try{await navigator.clipboard.writeText(a),c.success("路径已复制")}catch{c.error("复制失败，请手动选择路径")}}async function Me(){try{g.value=await It()}catch{g.value=null}}const J=P(!1);async function We(){if(!J.value){if(!B.value.trim()){c.warning("请粘贴 Cookie");return}J.value=!0;try{g.value=await Ot(B.value.trim()),B.value="",c.success("Cookie 已保存")}catch(a){c.error(a instanceof Error?a.message:"保存失败")}finally{J.value=!1}}}async function Ve(){if(!J.value){J.value=!0;try{g.value=await Tt(),c.success("Cookie 已清除")}catch(a){c.error(a instanceof Error?a.message:"清除失败")}finally{J.value=!1}}}function ce(a){switch(a){case"running":return{label:"下载中",type:"info"};case"pending":return{label:"排队中",type:"default"};case"done":return{label:"已完成",type:"success"};case"failed":return{label:"失败",type:"error"};case"cancelled":return{label:"已取消",type:"warning"};default:return{label:a,type:"default"}}}function je(a){if(!a)return"—";const e=Math.floor(a/1e3);return`${Math.floor(e/60)}:${String(e%60).padStart(2,"0")}`}return Xe(async()=>{await Promise.all([L(),Me()]),!Z&&(U=window.setInterval(()=>{document.visibilityState==="visible"&&(Pe.value.length>0||C.value.some(a=>a.status==="pending"))&&L()},2e3))}),Fe(()=>{Z=!0,U&&window.clearInterval(U)}),(a,e)=>(o(),s("div",Mt,[r("div",Wt,[e[13]||(e[13]=r("div",null,[r("h1",{class:"page-title"},"作品备份"),r("p",{class:"page-sub"},"抖音单条视频、图集、原声下载 · 仅限本人作品或已获授权的内容")],-1)),r("div",Vt,[d(l(ee),{size:"small",round:"",bordered:!1,type:g.value?.has_cookie?"success":"default"},{default:v(()=>[$(b(g.value?.has_cookie?"Cookie 已导入":"自动签名"),1)]),_:1},8,["type"]),d(l(T),{quaternary:"",size:"small",onClick:e[0]||(e[0]=i=>h.value=!0)},{default:v(()=>[...e[12]||(e[12]=[$("Cookie 设置",-1)])]),_:1})])]),r("section",jt,[r("div",At,[d(l(F),{size:18,class:"hero-icon"},{default:v(()=>[d(l(Ze))]),_:1}),e[14]||(e[14]=r("span",null,"粘贴抖音分享链接或整段分享文案",-1))]),d(l(te),{value:p.value,"onUpdate:value":e[1]||(e[1]=i=>p.value=i),type:"textarea",autosize:{minRows:2,maxRows:4},placeholder:"例如：7.43 复制打开抖音，看看【...】 https://v.douyin.com/xxxxxx/",disabled:!n.value},null,8,["value","disabled"]),r("div",Et,[d(l(ve),{checked:n.value,"onUpdate:checked":Be},{default:v(()=>[...e[15]||(e[15]=[$(" 我确认这是本人作品，或已取得权利人授权，仅用于个人备份 ",-1)])]),_:1},8,["checked"]),d(l(T),{type:"primary",loading:y.value,disabled:!n.value,onClick:Re},{icon:v(()=>[d(l(F),null,{default:v(()=>[d(l(et))]),_:1})]),default:v(()=>[e[16]||(e[16]=$(" 解析 ",-1))]),_:1},8,["loading","disabled"])])]),y.value?(o(),S(l(Ke),{key:0,size:"large",class:"loading"})):u.value?(o(),s("section",Ut,[r("div",Gt,[u.value.cover?(o(),s("img",{key:0,class:"cover",src:u.value.cover,alt:"",referrerpolicy:"no-referrer"},null,8,Lt)):(o(),s("div",Xt,[d(l(F),{size:30},{default:v(()=>[d(l(tt))]),_:1})])),r("div",Ft,[r("div",Yt,[r("h2",null,b(u.value.title),1),d(l(ee),{size:"small",bordered:!1,type:u.value.kind==="images"?"warning":"info"},{default:v(()=>[$(b(u.value.kind==="images"?`图集 ${u.value.image_count} 张`:"视频"),1)]),_:1},8,["type"])]),r("div",Ht,[r("span",null,b(u.value.author),1),r("span",Qt,b(u.value.aweme_id),1),u.value.duration_ms?(o(),s("span",Jt,"时长 "+b(je(u.value.duration_ms)),1)):R("",!0),u.value.create_time?(o(),s("span",Kt,b(l(he)(u.value.create_time*1e3)),1)):R("",!0)]),r("div",Zt,[u.value.kind==="video"?(o(),s(E,{key:0},[d(l(pe),{value:z.value,"onUpdate:value":e[2]||(e[2]=i=>z.value=i),class:"quality",options:oe.value,placeholder:"选择画质"},null,8,["value","options"]),d(l(T),{type:"primary",onClick:e[3]||(e[3]=i=>ie(["video"]))},{icon:v(()=>[d(l(F),null,{default:v(()=>[d(l(me))]),_:1})]),default:v(()=>[e[17]||(e[17]=$(" 下载视频 ",-1))]),_:1})],64)):(o(),S(l(T),{key:1,type:"primary",onClick:e[4]||(e[4]=i=>ie(["images"]))},{icon:v(()=>[d(l(F),null,{default:v(()=>[d(l(me))]),_:1})]),default:v(()=>[e[18]||(e[18]=$(" 下载全部图片 ",-1))]),_:1})),u.value.has_audio?(o(),S(l(T),{key:2,secondary:"",onClick:e[5]||(e[5]=i=>ie(["audio"]))},{icon:v(()=>[d(l(F),null,{default:v(()=>[d(l(zt))]),_:1})]),default:v(()=>[e[19]||(e[19]=$(" 下载音频 ",-1))]),_:1})):R("",!0)])])])])):R("",!0),r("section",er,[e[23]||(e[23]=r("div",{class:"section-head"},[r("h2",null,"批量链接"),r("span",{class:"batch-hint"},"一行一条，最多 20 条；主页/合集请先展开成作品链接")],-1)),r("div",tr,[d(l(te),{value:A.value,"onUpdate:value":e[6]||(e[6]=i=>A.value=i),placeholder:"粘贴抖音主页或合集链接，桌面版自动枚举",clearable:""},null,8,["value"]),d(l(T),{loading:Y.value,disabled:!n.value,onClick:Ne},{default:v(()=>[...e[20]||(e[20]=[$(" 自动枚举 ",-1)])]),_:1},8,["loading","disabled"])]),e[24]||(e[24]=r("p",{class:"batch-tip"}," 桌面版会用隐藏浏览器抓取作品；服务器部署不支持自动枚举，请直接粘贴作品链接。 ",-1)),d(l(te),{value:f.value,"onUpdate:value":e[7]||(e[7]=i=>f.value=i),type:"textarea",autosize:{minRows:3,maxRows:8},placeholder:`https://www.douyin.com/video/...
https://www.douyin.com/video/...`,disabled:!n.value},null,8,["value","disabled"]),r("div",rr,[d(l(T),{loading:V.value,disabled:!n.value,onClick:qe},{default:v(()=>[...e[21]||(e[21]=[$(" 解析链接 ",-1)])]),_:1},8,["loading","disabled"]),fe.value.length?(o(),S(l(pe),{key:0,value:M.value,"onUpdate:value":e[8]||(e[8]=i=>M.value=i),class:"quality",options:fe.value},null,8,["value","options"])):R("",!0),d(l(T),{type:"primary",loading:D.value,disabled:!n.value||!O.value.some(i=>i.selected&&i.view),onClick:De},{default:v(()=>[...e[22]||(e[22]=[$(" 开始批量下载 ",-1)])]),_:1},8,["loading","disabled"])]),O.value.length?(o(),s("div",or,[(o(!0),s(E,null,de(O.value,(i,m)=>(o(),s("label",{key:m,class:"batch-entry"},[d(l(ve),{checked:i.selected,"onUpdate:checked":G=>i.selected=G,disabled:!i.view},null,8,["checked","onUpdate:checked","disabled"]),i.view?.cover?(o(),s("img",{key:0,src:i.view.cover,alt:"",referrerpolicy:"no-referrer"},null,8,ir)):R("",!0),r("span",ar,[r("span",sr,b(i.view?.title||i.link),1),r("span",lr,[$(b(i.view?.author||"")+" ",1),i.view?.kind==="images"?(o(),s("span",nr," · 图集 "+b(i.view.image_count)+" 张 ",1)):R("",!0),i.error?(o(),s("span",cr,"· "+b(i.error),1)):R("",!0)])])]))),128))])):R("",!0)]),r("section",ur,[r("div",dr,[e[25]||(e[25]=r("h2",null,"下载任务",-1)),d(l(T),{quaternary:"",circle:"",loading:q.value,"aria-label":"刷新",onClick:e[9]||(e[9]=i=>L(!0))},{icon:v(()=>[d(l(F),null,{default:v(()=>[d(l(rt))]),_:1})]),_:1},8,["loading"])]),C.value.length===0?(o(),s("div",fr,"还没有下载任务。解析作品后点击下载即可。")):R("",!0),(o(!0),s(E,null,de(C.value,i=>(o(),s("article",{key:i.id,class:"task panel"},[r("div",pr,[r("div",gr,[r("span",vr,"#"+b(i.id),1),r("span",null,b(i.title),1),d(l(ee),{size:"tiny",type:ce(i.status).type,bordered:!1},{default:v(()=>[$(b(ce(i.status).label),1)]),_:2},1032,["type"]),i.batch_id?(o(),S(l(ee),{key:0,size:"tiny",bordered:!1},{default:v(()=>[$(b(i.batch_title||"批量"),1)]),_:2},1024)):R("",!0)]),r("div",hr,[i.status==="running"||i.status==="pending"?(o(),S(l(T),{key:0,size:"tiny",quaternary:"",onClick:m=>Ie(i)},{default:v(()=>[...e[26]||(e[26]=[$(" 取消 ",-1)])]),_:1},8,["onClick"])):R("",!0),i.status==="failed"||i.status==="cancelled"?(o(),S(l(T),{key:1,size:"tiny",quaternary:"",onClick:m=>Oe(i)},{default:v(()=>[...e[27]||(e[27]=[$(" 重试 ",-1)])]),_:1},8,["onClick"])):R("",!0)])]),r("div",yr,[d(l(xt),{type:"line",percentage:i.total?Math.round(i.done/i.total*100):0,status:i.status==="failed"?"error":i.status==="done"?"success":"default","show-indicator":!1},null,8,["percentage","status"]),r("span",mr,b(i.done)+"/"+b(i.total)+" · "+b(l(ye)(i.bytes)),1)]),i.error?(o(),s("div",br,b(i.error),1)):R("",!0),r("div",wr,[(o(!0),s(E,null,de(i.items,m=>(o(),s("div",{key:m.seq,class:"item"},[r("span",kr,b(m.label),1),r("span",{class:He(["item-status",m.status])},[$(b(ce(m.status).label)+" ",1),m.bytes?(o(),s(E,{key:0},[$(" · "+b(l(ye)(m.bytes)),1)],64)):R("",!0)],2),m.file_path?(o(),s("span",_r,b(m.file_path),1)):R("",!0),m.file_path?(o(),S(l(T),{key:1,size:"tiny",quaternary:"",onClick:G=>Te(m.file_path)},{icon:v(()=>[d(l(F),null,{default:v(()=>[d(l(Ct))]),_:1})]),default:v(()=>[e[28]||(e[28]=$(" 复制路径 ",-1))]),_:1},8,["onClick"])):R("",!0),m.error?(o(),s("span",xr,b(m.error),1)):R("",!0)]))),128))])]))),128))]),d(l(Ye),{show:h.value,"onUpdate:show":e[11]||(e[11]=i=>h.value=i),preset:"card",style:{width:"560px",maxWidth:"92vw"}},{header:v(()=>[...e[29]||(e[29]=[$("抖音 Cookie（可选）",-1)])]),default:v(()=>[e[32]||(e[32]=r("p",{class:"cookie-hint"}," 通常不需要手动导入。遇到 403、需要登录态或批量受限时，可从浏览器开发者工具复制 `www.douyin.com` 的 Cookie 粘贴到这里。Cookie 只保存在本机，不会回显。 ",-1)),r("div",$r,[r("span",null,"状态："+b(g.value?.has_cookie?"已导入":"未导入"),1),g.value?.updated_at?(o(),s("span",Cr,"更新于 "+b(l(he)(g.value.updated_at*1e3)),1)):R("",!0)]),d(l(te),{value:B.value,"onUpdate:value":e[10]||(e[10]=i=>B.value=i),type:"textarea",autosize:{minRows:4,maxRows:8},placeholder:"ttwid=...; UIFID=..."},null,8,["value"]),r("div",Sr,[d(l(T),{quaternary:"",onClick:Ve},{default:v(()=>[...e[30]||(e[30]=[$("清除 Cookie",-1)])]),_:1}),d(l(T),{type:"primary",onClick:We},{default:v(()=>[...e[31]||(e[31]=[$("保存 Cookie",-1)])]),_:1})])]),_:1},8,["show"])]))}}),Er=Qe(zr,[["__scopeId","data-v-1e0a3edb"]]);export{Er as default};
