import{S as e,_ as t,c as n,d as r,f as i,g as a,h as o,i as s,m as c,n as l,o as u,p as d,r as f,s as p,u as m,v as h,w as g,y as _}from"./index-BCldaSJM.js";var v=g(e(),1),y={release(){}};function b(){return typeof CSSStyleSheet==`function`&&typeof CSSStyleSheet.prototype.replaceSync==`function`&&document.adoptedStyleSheets!=null}function x(e){let t=new CSSStyleSheet;return t.replaceSync(e),document.adoptedStyleSheets=[...document.adoptedStyleSheets,t],{release(){document.adoptedStyleSheets=document.adoptedStyleSheets.filter(e=>e!==t)}}}function S(e,t,n){let r=document.createElement(`style`);return r.setAttribute(t,``),r.textContent=e,n?document.head.insertBefore(r,document.head.firstChild):document.head.appendChild(r),{release(){r.remove()}}}function C(e,t){return typeof document>`u`?y:b()?x(e):S(e,t,!1)}var w=Symbol.for(`ramka.vt.adoptedMarkers`);function ee(e){return e[w]??(e[w]=new Set)}function T(e,t,n=!1){if(typeof document<`u`){if(b()){let n=ee(document);if(n.has(e))return;n.add(e),x(t())}else document.head.querySelector(`style[${e}]`)||S(t(),e,n)}}var E=1e3,D=50,O=0,k=0,A=!1,j=!1,M,N=!1,te=-1/0,P,F=!1,I=``;function L(){O===0&&!j&&M===void 0&&ie()}function R(){j=!0}function z(e){e.cancelable&&e.preventDefault()}function B(e){e.touches.length>0||(j=!1,L())}function ne(e){N!==e&&(N=e,document.removeEventListener(`wheel`,V,{capture:!0}),document.addEventListener(`wheel`,V,{capture:!0,passive:e}))}function V(e){clearTimeout(M),M=setTimeout(H,E);let t=e.timeStamp-te;te=e.timeStamp,P!==void 0&&(e.timeStamp-P<D&&(F=!0),P=void 0),N||(O===0&&e.target!==document.documentElement&&(!F||t>=D)?ne(!0):(e.cancelable&&e.preventDefault(),e.stopPropagation()))}function H(){M=void 0,L()}function re(){if(A)return;A=!0,j=!1;let e=document.documentElement;I=e.style.overscrollBehaviorX,e.style.overscrollBehaviorX=`none`,document.addEventListener(`touchstart`,R,{capture:!0,passive:!0}),document.addEventListener(`touchmove`,z,{capture:!0,passive:!1}),document.addEventListener(`touchend`,B,{capture:!0,passive:!0}),document.addEventListener(`touchcancel`,B,{capture:!0,passive:!0}),document.addEventListener(`wheel`,V,{capture:!0,passive:!1})}function ie(){A&&(A=!1,N=!1,P=void 0,F=!1,clearTimeout(M),M=void 0,document.documentElement.style.overscrollBehaviorX=I,document.removeEventListener(`touchstart`,R,{capture:!0}),document.removeEventListener(`touchmove`,z,{capture:!0}),document.removeEventListener(`touchend`,B,{capture:!0}),document.removeEventListener(`touchcancel`,B,{capture:!0}),document.removeEventListener(`wheel`,V,{capture:!0}))}function ae(e){if(typeof document>`u`)return()=>{};O+=1,re(),e===`close`&&(P=performance.now()),ne(!1);let t=k,n=!1;return()=>{n||t!==k||(n=!0,--O,L())}}var oe=e=>Number(e.toFixed(4)),se=(e,t,n)=>e+(t-e)*n;function ce(e){let[t=0,n=t,r=t,i=n]=e.trim().split(/\s+/).map(e=>Number.parseFloat(e)).filter(e=>Number.isFinite(e)&&e>=0);return[t,n,r,i]}function le(e,t){return t>0?e/t:0}function ue(e,t,n,r){let{w0:i,h0:a,w:o,h:s,w1:c,h1:l}=r,u=Math.min(i,a),d=Math.min(c,l),f=Math.min(o,s),p=o>0?o:1,m=s>0?s:1,h=e.map((e,r)=>se(le(e,u),le(t[r],d),n)*f),g=h.map(e=>oe(e*c/p)),_=h.map(e=>oe(e*l/m));return`${g.map(e=>`${e}px`).join(` `)} / ${_.map(e=>`${e}px`).join(` `)}`}var U=`data-ramka-vt-composited`,W=`data-ramka-vt-composited-css`,G={group:`ramka-vt-cm-group`,radius:`ramka-vt-cm-radius`,old:`ramka-vt-cm-old`,new:`ramka-vt-cm-new`},de=16;function K(e,t){return`${e}-${t}`}var q=null,fe=0,J=null,pe=null;function me(){if(fe=0,q)for(;q.cssRules.length>0;)q.deleteRule(q.cssRules.length-1)}function he(){typeof document<`u`&&b()&&(J!=null&&(clearTimeout(J),J=null),q?fe>=de&&me():(q=new CSSStyleSheet,document.adoptedStyleSheets=[...document.adoptedStyleSheets,q],fe=0))}function ge(){return fe>=de&&me(),fe++}function _e(){q&&q.cssRules.length!==0&&(J!=null&&clearTimeout(J),J=setTimeout(()=>{J=null,document.documentElement.hasAttribute(W)||document.documentElement.hasAttribute(p.viewTransition)||me()},1500))}function ve(e){if(b()){q||he();for(let t of e)q.insertRule(t,q.cssRules.length)}else pe?.release(),pe=C(e.join(`
`),`data-ramka-vt-composited-css`)}var ye=`inset: 0 auto auto 0 !important;`,Y=`::view-transition-group(${m})`,be=`::view-transition-old(${m})`,xe=`::view-transition-new(${m})`;function Se(){return typeof window<`u`&&window.__RAMKA_VT_COMPOSITED__!==!1}function Ce(){return typeof window<`u`&&`GestureEvent`in window}function we(e,t,n,r){let i=n===`borderRadius`?`border-radius`:`transform`;return`@keyframes ${e} {
${t.map((e,a)=>{let o=r&&(a===0||a===t.length-1)?` ${r}`:``;return`${(e.offset*100).toFixed(3)}% { ${i}: ${String(e[n])};${o} }`}).join(`
`)}
}`}function Te(){T(`data-ramka-vt-composited-style`,()=>`
:root[${U}]${Y} {
  animation: none !important;
  transform-origin: 0 0 !important;
}
:root[${U}]:not([${p.crossfade}])${be},
:root[${U}]:not([${p.crossfade}])${xe} {
  width: auto !important;
  height: auto !important;
  ${ye}
  transform-origin: 0 0 !important;
  animation: none !important;
}
`)}function Ee(){let e=`
  animation-duration: var(${u.vtDuration}, ${l.default.duration}ms) !important;
  animation-timing-function: linear !important;
  animation-delay: 0s !important;
  animation-fill-mode: both !important;`,t=e=>{let t=`:root[${W}="${e}"]`,n=`${t}:not([${p.crossfade}])`;return`
${t}${Y} {
  animation-name: ${K(G.group,e)}, ${K(G.radius,e)} !important;
}
${n}${be} {
  animation-name: ${K(G.old,e)} !important;
}
${n}${xe} {
  animation-name: ${K(G.new,e)} !important;
}`};T(`data-ramka-vt-composited-css-static`,()=>`
:root[${W}]${Y} {
  transform-origin: 0 0 !important;${e}
}
:root[${W}]:not([${p.crossfade}])${be},
:root[${W}]:not([${p.crossfade}])${xe} {
  ${ye}
  transform-origin: 0 0 !important;${e}
}
${Array.from({length:de},(e,n)=>t(n)).join(`
`)}
`)}var X=.001;function De(e){if(typeof e!=`string`)return null;let t=e.trim(),n=/^matrix\(([^)]+)\)$/.exec(t);if(n){let e=n[1].split(`,`).map(e=>Number.parseFloat(e));if(e.length!==6||e.some(e=>!Number.isFinite(e)))return null;let[t,r,i,a,o,s]=e;return Math.abs(r)>X||Math.abs(i)>X||t<=0||a<=0?null:{sx:t,sy:a,tx:o,ty:s}}if(n=/^matrix3d\(([^)]+)\)$/.exec(t)){let e=n[1].split(`,`).map(e=>Number.parseFloat(e));return e.length!==16||e.some(e=>!Number.isFinite(e))||[e[1],e[2],e[3],e[4],e[6],e[7],e[8],e[9],e[11],e[14]].some(e=>Math.abs(e)>X)||Math.abs(e[10]-1)>X||Math.abs(e[15]-1)>X||e[0]<=0||e[5]<=0?null:{sx:e[0],sy:e[5],tx:e[12],ty:e[13]}}return null}function Z(e){if(typeof e!=`string`)return null;let t=Number.parseFloat(e);return Number.isFinite(t)&&t>0?t:null}var Oe=1.5;function ke(e,t,n,r){if(!r.isConnected||Math.abs(e.sx-1)>X||Math.abs(e.sy-1)>X)return null;let i;try{i=r.getBoundingClientRect()}catch{return null}return!(i.width>0&&i.height>0)||Math.abs(i.width-t)>Oe||Math.abs(i.height-n)>Oe||Math.abs(i.left-e.tx)<=Oe&&Math.abs(i.top-e.ty)<=Oe?null:{sx:1,sy:1,tx:i.left,ty:i.top}}var Q=e=>Number(e.toFixed(4));function Ae(e,t,n){Se()&&e.ready&&e.ready.then(()=>je(e,t,n??null)).catch(()=>{})}function je(e,n,r){let i=document.documentElement,a=i.hasAttribute(p.crossfade);if(typeof document.getAnimations!=`function`)return;let o=document.getAnimations().filter(e=>e.effect?.pseudoElement===Y).find(e=>(e.animationName??``).startsWith(`-ua-view-transition-group-anim`));if(!o||!o.effect)return;let c=o.effect,l=[];try{l=c.getKeyframes()}catch{l=[]}let u=l.find(e=>(e.computedOffset??e.offset??0)===0);if(!u)return;let d=De(u.transform),f=Z(u.width),m=Z(u.height);if(!d||f==null||m==null)return;let h=c.getComputedTiming(),g=typeof h.duration==`number`?h.duration:NaN;if(!Number.isFinite(g)||g<=0)return;let{duration:_,ease:v}=s(),y=o.currentTime,b=typeof y==`number`&&Number.isFinite(y)?Math.max(0,Math.min(y,g)):0,x=l.find(e=>(e.computedOffset??e.offset)===1),S=x?De(x.transform):null,C=x?Z(x.width):null,w=x?Z(x.height):null;if(!S||C==null||w==null){o.pause(),o.currentTime=g;let e=getComputedStyle(i,Y);if(S=De(e.transform),C=Z(e.width),w=Z(e.height),!S||C==null||w==null){o.currentTime=0,o.play();return}}if(r&&Ce()){let e=i.getAttribute(p.viewTransition);e===`opening`?d=ke(d,f,m,r)??d:e===`closing`&&(S=ke(S,C,w,r)??S)}let ee=getComputedStyle(i,Y),T=ee.transformOrigin.split(` `).map(e=>Number.parseFloat(e)),E=Number.parseFloat(ee.width),D=Number.parseFloat(ee.height),O=Number.isFinite(T[0])&&Number.isFinite(E)&&E>0?T[0]/E:.5,k=Number.isFinite(T[1])&&Number.isFinite(D)&&D>0?T[1]/D:.5;o.cancel();let A=Ce();A||(Te(),i.setAttribute(U,``));let j=ce(n?.from??``),M=ce(n?.to??``),N=[...j,...M].some(e=>e>0),te=Math.min(120,Math.max(24,Math.round(_/8))),P=[],F=[],I=[],L=[],R=(e,t,n)=>e+(t-e)*n,z=d,B=S,ne=e=>{let t=R(f,C,e),n=R(m,w,e),r=R(z.sx,B.sx,e),i=R(z.sy,B.sy,e),a=R(z.tx,B.tx,e),o=R(z.ty,B.ty,e),s=t*r,c=n*i,l=a+O*t*(1-r),u=o+k*n*(1-i),d=null;N&&(d=ue(j,M,e,{w0:f,h0:m,w:t,h:n,w1:C,h1:w}));let p=(e,r)=>{let i=Math.max(t/e,n/r),a=(t-i*e)/2*C/t,o=(n-i*r)/2*w/n;return`translate(${Q(a)}px, ${Q(o)}px) scale(${Q(i*C/t)}, ${Q(i*w/n)})`};return{group:`translate(${Q(l)}px, ${Q(u)}px) scale(${Q(s/C)}, ${Q(c/w)})`,radius:d,old:p(f,m),new:p(C,w)}};for(let e=0;e<=te;e++){let t=e/te,n=ne(v(t));P.push({offset:t,transform:n.group}),N&&F.push({offset:t,borderRadius:n.radius}),a||(I.push({offset:t,transform:n.old}),L.push({offset:t,transform:n.new}))}let V=e=>({duration:_,easing:`linear`,fill:`both`,pseudoElement:e}),H=[];if(A){Ee();let e=ge(),t=[we(K(G.group,e),P,`transform`),we(K(G.radius,e),N?F:[],`borderRadius`)];a||t.push(we(K(G.old,e),I,`transform`,`width: ${Q(f)}px; height: ${Q(m)}px;`),we(K(G.new,e),L,`transform`,`width: ${Q(C)}px; height: ${Q(w)}px;`)),ve(t),i.setAttribute(W,String(e))}else{try{H.push(i.animate(P,V(Y))),N&&H.push(i.animate(F,V(Y))),a||(H.push(i.animate(I,V(be))),H.push(i.animate(L,V(xe))))}catch{for(let e of H)e.cancel();i.removeAttribute(U),o.currentTime=0,o.play();return}let e=document.timeline?.currentTime,n=t()&&typeof e==`number`;for(let t of H)n?t.startTime=e-b:b>0&&(t.currentTime=b)}e.finished.finally(()=>{for(let e of H)e.cancel();i.removeAttribute(U),i.removeAttribute(W),_e()})}function Me(e){let t=e.trim();return t!==``&&t.toLowerCase()!==`none`}function Ne(e){let t=e.style;if(t&&Me(t.getPropertyValue(`view-transition-name`)))return!0;let n=e.styleSheet;if(n&&Pe(n))return!0;let r=e.cssRules;if(r){for(let e of Array.from(r))if(Ne(e))return!0}return!1}function Pe(e){let t;try{t=e.cssRules}catch{return!1}for(let e of Array.from(t))if(Ne(e))return!0;return!1}function Fe(e){for(let t of e)if(Pe(t))return!0;return!1}var Ie=null;function Le(e){return`${e.styleSheets.length}/${e.adoptedStyleSheets?.length??0}`}function Re(e=document){if(e.querySelector(`[style*="view-transition-name"]`))return!0;let t=Le(e);if(Ie&&Ie.key===t)return Ie.result;let n=Fe(Array.from(e.styleSheets))||Fe(e.adoptedStyleSheets??[]);return Ie={key:t,result:n},n}function ze(e){return document.startViewTransition(e)}var Be=8,Ve=1e3;function He(){let e=typeof window<`u`?window.visualViewport:null;return{innerW:window.innerWidth,innerH:window.innerHeight,vvH:e?.height??null,scrollX:Math.round(window.scrollX),scrollY:Math.round(window.scrollY)}}function Ue(e){return`${e.innerW}x${e.innerH}|vv:${e.vvH??`n`}|s:${e.scrollX},${e.scrollY}`}function We(e){return e.vvH==null||Math.abs(e.innerH-e.vvH)<=1}function Ge(){return typeof navigator<`u`&&/jsdom/i.test(navigator.userAgent)?Promise.resolve():new Promise(e=>{let t=performance.now(),n=Ue(He()),r=0,i=()=>{let a=He(),o=Ue(a),s=We(a),c=performance.now()-t;o===n&&s?r+=1:(n=o,r=0),r>=Be||c>=Ve&&s||c>=Ve*1.5?e():requestAnimationFrame(i)};requestAnimationFrame(i)})}function Ke(){return typeof navigator<`u`&&/jsdom/i.test(navigator.userAgent)?!1:a()}function qe(e,t=200){if(!e)return Promise.resolve();let n=e.tagName===`IMG`?e:e.querySelector(`img`);return!n||!(`decode`in n)||n.complete&&n.naturalWidth>0?Promise.resolve():new Promise(e=>{let r=!1,i=()=>{r||(r=!0,e())};n.decode().then(i,i),setTimeout(i,t)})}function Je(e){if(!e)return null;let t=e.tagName===`IMG`?e:e.querySelector(`img`);return!t||!(`decode`in t)||t.complete&&t.naturalWidth>0?null:t}function Ye(e){if(!e)return!1;let t=e.getBoundingClientRect();return t.width>0&&t.height>0}function Xe(e,t){return e===`both`?!0:t===`opening`?e===`open`:e===`close`}function Ze(e){let t=[],n=``,r=0;for(let i of e)i===`(`?r+=1:i===`)`&&(r=Math.max(0,r-1)),/\s/.test(i)&&r===0?(n&&t.push(n),n=``):n+=i;return n&&t.push(n),t}var Qe=1e9;function $e(e,t,n){let r=e.trim().toLowerCase();if(!r)return 0;if(/infinity/i.test(r))return Qe;if(r.endsWith(`%`)){let e=Number.parseFloat(r);return Number.isFinite(e)?Math.max(0,n*e/100):Qe}let i=Number.parseFloat(r);if(!Number.isFinite(i))return Qe;if(r.endsWith(`rem`)){let e=Number.parseFloat(getComputedStyle(document.documentElement).fontSize)||16;return Math.max(0,i*e)}if(r.endsWith(`em`)){let e=Number.parseFloat(getComputedStyle(t).fontSize)||16;return Math.max(0,i*e)}return Math.max(0,i)}function et(e){return Math.round(e*100)/100}function tt(e){let t=getComputedStyle(e).borderRadius.trim();if(!t)return`0px`;let{width:n,height:r}=e.getBoundingClientRect();if(!(n>0&&r>0))return`0px`;let i=Ze(t.split(`/`)[0].trim());if(i.length===0)return`0px`;let[a,o=a,s=a,c=o]=i,[l,u,d,f]=[a,o,s,c].map(t=>$e(t,e,n)),p=Math.min(1,n/(l+u),n/(f+d),r/(u+d),r/(l+f)),[m,h,g,_]=[l,u,d,f].map(e=>et(e*p)),v;return v=_===h?g===m?h===m?[m]:[m,h]:[m,h,g]:[m,h,g,_],v.map(e=>`${e}px`).join(` `)}function nt(e,t){e.setAttribute(p.viewTransitionPreset,f(t)?t:`default`)}var rt=.5,it=1;function at(e){let t=e.offsetWidth,n=e.offsetHeight;if(!(t>0&&n>0))return{horizontal:!1,vertical:!1};let r=document.documentElement.clientWidth,i=document.documentElement.clientHeight;return{horizontal:t>=r-rt,vertical:n>=i-rt}}var ot=new WeakMap;function st(e){if(!t())return null;let r=at(e);if(!r.horizontal&&!r.vertical)return null;let i=e.closest(`[${n.slide}]`)??e;ot.get(i)?.();let a=i.style.paddingLeft,o=i.style.paddingRight,s=i.style.paddingTop,c=i.style.paddingBottom,l=getComputedStyle(i),u=it;r.horizontal&&(i.style.paddingLeft=`${(parseFloat(l.paddingLeft)||0)+u}px`,i.style.paddingRight=`${(parseFloat(l.paddingRight)||0)+u}px`),r.vertical&&(i.style.paddingTop=`${(parseFloat(l.paddingTop)||0)+u}px`,i.style.paddingBottom=`${(parseFloat(l.paddingBottom)||0)+u}px`),e.offsetWidth;let d=()=>{ot.get(i)===d&&(ot.delete(i),i.style.paddingLeft=a,i.style.paddingRight=o,i.style.paddingTop=s,i.style.paddingBottom=c)};return ot.set(i,d),d}var ct=0,$=null;function lt(e,t,n){let r=Re();return e.setAttribute(p.viewTransition,t),nt(e,n.preset),n.useCrossfade&&e.setAttribute(p.crossfade,``),r&&e.setAttribute(p.viewTransitionIsolate,``),he(),++ct}function ut(e,t){t===ct&&($&&$.el!==e&&$.el.style.removeProperty(`view-transition-name`),e.style.setProperty(`view-transition-name`,m,`important`),$={el:e,owner:t})}function dt(e,t){$?.el===e&&$.owner===t&&(e.style.removeProperty(`view-transition-name`),$=null)}function ft(e,t){t===ct&&(e.removeAttribute(p.viewTransition),e.removeAttribute(p.crossfade),e.removeAttribute(p.viewTransitionPreset),e.removeAttribute(p.viewTransitionIsolate))}function pt(e){let n=null,a=()=>{if(!n)return;let t=n.namedTarget();if(!t)return;let r=e();d(r.activeItemElementRef.current,r.itemMorphElementsRef.current,r.destinationMorphElementRef.current)!==t&&n.transition.skipTransition?.()},s=async()=>{let{decodeMaxWait:t,onBeforeOpenRef:a,beforeOpenAbortRef:s,triggerAt:l,triggerMorphElementsRef:u,activeItemElementRef:f,itemMorphElementsRef:p,openingTriggerIndexRef:m,openingTriggerElementRef:h,closeGenRef:g,commitPrepare:_,commitReveal:y,commitAbortPrepare:b}=e(),x=document.documentElement,S=g.current,C=ae(`open`),w=new AbortController;s.current=w;let ee=m.current,T=h.current??l(ee)?.element,E=T?o(T,u.current):null,D=Xe(T?.dataset.crossfade,`opening`),O=E?tt(E):null;(0,v.flushSync)(_);let k=!1;if(t>0){let n=f.current,r=n?c(n,p.current):null;if(Je(r)&&(await qe(r,t),k=!0,e().closeGenRef.current!==S)){s.current===w&&(s.current=null),C();return}}let A=a.current;if(A){let t=f.current,n=d(t,p.current,e().destinationMorphElementRef.current);try{await A({destination:n,signal:w.signal}),k=!0}catch{s.current===w&&(s.current=null),e().closeGenRef.current===S&&(0,v.flushSync)(b),C();return}if(s.current===w&&(s.current=null),e().closeGenRef.current!==S){C();return}if(w.signal.aborted){(0,v.flushSync)(b),C();return}}else s.current===w&&(s.current=null);if(Ke()&&(await Ge(),k=!0,e().closeGenRef.current!==S)||i()&&(await r(k?1:2),e().closeGenRef.current!==S)){C();return}let j=f.current,M=d(j,p.current,e().destinationMorphElementRef.current),N=!!E&&Ye(M),te=N?tt(M):null,P=lt(x,`opening`,{useCrossfade:!N||D,preset:e().transitionPreset});N&&ut(E,P);let F=null,I=null,L=ze(()=>{N&&dt(E,P),(0,v.flushSync)(y);let t=f.current;if(N&&ct===P){let n=d(t,p.current,e().destinationMorphElementRef.current);n&&(ut(n,P),I=n,F=st(n))}t&&t.setAttribute(`data-skip-fade`,``)});N&&Ae(L,{from:O,to:te},E);let R={transition:L,namedTarget:()=>I};n=R,L.finished.finally(()=>{if(n===R&&(n=null),C(),F?.(),F=null,I&&dt(I,P),ft(x,P),e().closeGenRef.current!==S)return;let t=e();t.scrollTriggerOnOpenComplete(),t.onOpenComplete()})},l=()=>{let t=e().closeGenRef.current,n=ae(`close`);i()?requestAnimationFrame(()=>{e().closeGenRef.current===t?u(t,n):n()}):u(t,n)},u=(n,r)=>{let{scrollTriggerIntoView:i,triggerAt:a,resolveCloseTriggerIndex:s,triggerMorphElementsRef:c,activeItemElementRef:l,itemMorphElementsRef:u,destinationMorphElementRef:f,commitClose:p}=e(),m=document.documentElement,g=l.current,y=d(g,u.current,f.current),b=a(s()),x=b?.element,S=x?o(x,c.current):null,C=!!S&&!!y,w=!C||b?.standIn||Xe(x?.dataset.crossfade,`closing`),ee=C?tt(y):null,T=C?tt(S):null,E=lt(m,`closing`,{useCrossfade:w,preset:e().transitionPreset});if(t()){let t=e().activeZoomRef.current;t&&t.getZoom()>1&&t.reset(!0)}let D=null;C&&(D=st(y),ut(y,E));let O=ze(()=>{D?.(),D=null,C&&dt(y,E),(0,v.flushSync)(p);let e=h(i,`onClose`);e&&_(x,e),C&&ut(S,E)});C&&Ae(O,{from:ee,to:T},S),O.finished.finally(()=>{r(),D?.(),D=null,C&&dt(S,E),ft(m,E),e().closeGenRef.current===n&&e().onCloseComplete(x)})};return{open:s,close:l,skipOpenIfActiveItemChanged:a}}var mt=`data-ramka-lightbox-vt-styles`;function ht(){let e=p.viewTransition,t=p.viewTransitionIsolate,n=p.crossfade,r=u,i=l.default,a=`::view-transition-group(${m})`,o=`::view-transition-old(${m})`,s=`::view-transition-new(${m})`,c=`var(${r.vtDuration}, ${i.duration}ms)`,d=`var(${r.vtEasing}, ${i.cssEasing})`,f=`var(${r.vtCrossfadeCloseEasing}, ${i.cssCrossfadeCloseEasing})`,h=`var(${r.vtRootEasing}, ${i.cssRootEasing})`,g=`calc(${c} * 0.48)`;return`
/* Isolate the lightbox morph from the rest of the page. startViewTransition
   captures the WHOLE document, so any consumer element carrying its own
   view-transition-name would be lifted into a separate group and painted on
   the VT layer over the backdrop. Neutralize every name while the morph runs;
   the morph target re-declares its name inline with !important, which
   outranks this author-!important rule on specificity.

   Armed via its own attribute \u2014 NOT ${e} \u2014 and only when the page actually
   declares foreign names (see vt-name-isolation.ts). Flipping a root
   attribute that a universal descendant rule keys on invalidates style for
   the entire document \u2014 at 20k elements that's a ~120ms restyle at capture
   and another ~60ms at teardown, in every engine. Pages with no names to
   neutralize (the overwhelmingly common case) skip that bill entirely. */
:root[${t}] * {
  view-transition-name: none !important;
}

${Object.entries(l).map(([e,t])=>`
:root[${p.viewTransitionPreset}="${e}"]::view-transition {
  ${r.vtDuration}: ${t.duration}ms;
  ${r.vtEasing}: ${t.cssEasing};
  ${r.vtCrossfadeCloseEasing}: ${t.cssCrossfadeCloseEasing};
  ${r.vtRootEasing}: ${t.cssRootEasing};
}`).join(`
`)}

/* Hard-cut snapshot opacities, by phase (see the hard-cut rules below and
   applyMorphState for the rationale). Published on the ::view-transition
   pseudo instead of inline on <html> \u2014 see the preset-timing comment above.
   Under crossfade the opacity vars are inert anyway (the crossfade rules
   override the consuming 'opacity' declarations with 'revert !important'),
   so they can be keyed on the phase attribute alone. */
:root[${e}]::view-transition {
  ${r.morphOldOpacity}: 1;
}

:root[${e}="opening"]::view-transition {
  ${r.morphNewOpacity}: 1;
}

:root[${e}="closing"]::view-transition {
  ${r.morphNewOpacity}: 0;
}

/* The morph-target hide rule (opacity zero plus its during-VT transition
   kill) is NOT in this sheet: it must exist before any morph runs \u2014 a page
   that server-renders an open lightbox has a morph target but no transition
   yet \u2014 so Lightbox.Trigger delivers it eagerly. See morph-target-hide.ts. */

@media (prefers-reduced-motion: no-preference) {
  /* Root snapshot cross-fade \u2014 the page-behind transition. Kept as a SINGLE
     root group: WebKit rasterizes each named group on the CPU. Lightbox
     chrome (thumbnails, zoom controls) fades with this snapshot \u2014 never as
     its own fullscreen named group. */
  :root[${e}]::view-transition-old(root),
  :root[${e}]::view-transition-new(root) {
    animation-duration: ${c};
    animation-timing-function: ${h};
  }

  /* The group owns clipping for the whole transition. Its border-radius is
     animated only by the composited morph (passed in as values, never via
     vars on <html> \u2014 those restyle the whole document in WebKit); the stock
     fallback morph keeps square corners. */
  ${a} {
    overflow: hidden;
    animation-duration: ${c};
    animation-timing-function: ${d};
    animation-fill-mode: both;
    z-index: 2;
  }

  /* Hard-cut default (Trigger omits crossfade). Cover keeps same-image crops
     coherent; kill the UA dissolve and drive opacity from library vars. */
  ${o},
  ${s} {
    object-fit: cover;
    width: 100%;
    height: 100%;
    animation: none !important;
    mix-blend-mode: normal;
  }

  ${o} {
    opacity: var(${r.morphOldOpacity}, 1);
  }

  ${s} {
    opacity: var(${r.morphNewOpacity}, 0);
  }

  /* Dissolve path (Trigger crossfade): restore the UA fade, plus-lighter
     blend, fill so circular triggers don't balloon under cover. Re-timed to
     the preset vars so the dissolve runs on the morph's clock (the UA
     default would end at 250ms, mid-morph). Open uses the morph ease-out so
     the destination appears promptly while the group grows; close uses a
     modest ease-out (not the morph curve \u2014 that flashes a stretched trigger
     in the first frames, and a strong ease-in holds the item too long).
     Both phases share one complementary 1\u21920 / 0\u21921 pair on a shorter window
     so the outgoing snapshot is gone before the size settle (a face or +N
     overlay must not ghost until t=1). Do not delay one snapshot relative
     to the other \u2014 that leaves a window where opacities no longer sum to 1.

     Fill-mode both: the UA fades run with fill none, so a finished fade
     snaps the old snapshot back to its base opacity of 1 \u2014 and the
     composited group replacement can outlive the fades by a frame (its
     animations attach one style flush later), which painted a fully-opaque
     trigger snapshot blended over the item for that frame. Holding the end
     state closes the gap. */
  :root[${n}]${o},
  :root[${n}]${s} {
    object-fit: fill;
    mix-blend-mode: plus-lighter;
    animation: revert !important;
    animation-duration: ${g} !important;
    animation-timing-function: ${d} !important;
    animation-fill-mode: both !important;
    opacity: revert;
  }

  :root[${e}="closing"][${n}]${o},
  :root[${e}="closing"][${n}]${s} {
    animation-timing-function: ${f} !important;
  }
}
`}function gt(){T(mt,ht,!0)}var _t=8,vt=2;function yt(e,t,n){let r=0,i=0,a=null,o=()=>{if(t.aborted)return;r+=1;let s=e()?.getBoundingClientRect();s&&(i=a&&s.top===a.top&&s.left===a.left&&s.width===a.width&&s.height===a.height?i+1:0,a=s),i>=vt||r>=_t?n():requestAnimationFrame(o)};requestAnimationFrame(o)}export{pt as createViewTransitionMorph,gt as ensureVtStructuralStyles,yt as waitForStableTrigger};