import {sheet} from './sheet.mjs';

function example(title,topic,draw) {
  return {title,topic,build:()=>{
    const s=sheet(title);
    draw(s);
    return s.diagram;
  }};
}

function axes(s,x,y,vertical,horizontal) {
  s.line([[x,y],[432,y]],{arrow:true});
  s.line([[x,y],[x,312]],{arrow:true});
  s.text(x-23,y-24,'O');
  s.text(x+39,312,vertical);
  s.text(412,y-28,horizontal);
}

export default [
  example('斜面上静止物块的受力','力学',s=>{
    s.poly([[50,56],[410,56],[410,236]]);
    s.poly([[206,134],[254,158],[230,206],[182,182]],{fill:true});
    const center=s.point(218,170,'','dot');
    // The normal and static friction add up to the opposite of gravity.
    s.line([center,[182,242]],{arrow:true});
    s.line([center,[254,188]],{arrow:true});
    s.line([center,[218,80]],{arrow:true});
    s.text(163,261,'N'); s.text(275,201,'f'); s.text(242,85,'G');
    s.text(145,78,'θ');
  }),
  example('杠杆平衡与力臂','力学',s=>{
    const a=s.point(70,177,'A','dot',0,-19), b=s.point(394,177,'B','dot',0,-19);
    const o=s.point(286,177,'O','dot',0,-19);
    s.line([a,o,b]);
    s.poly([o,[253,128],[319,128]],{fill:true});
    s.line([a,[70,111]],{arrow:true}); s.line([b,[394,45]],{arrow:true});
    s.text(100,108,'F₁'); s.text(364,55,'F₂');
    for(const x of [70,286,394]) s.line([[x,211],[x,276]],{dashed:true});
    s.line([[70,251],[394,251]]);
    s.text(178,278,'l₁'); s.text(340,278,'l₂');
  }),
  example('汽车加速、匀速与制动','运动学',s=>{
    axes(s,80,76,'v/(m/s)','t/s');
    const a=s.point(152,256), b=s.point(296,256);
    s.line([[80,76],a,b,[368,76]]);
    s.line([[80,256],a,[152,76]],{dashed:true});
    s.line([b,[296,76]],{dashed:true});
    s.text(52,256,'20');
    for(const t of [4,12,16]) s.text(80+18*t,49,String(t));
  }),
  example('平抛运动的速度分解','运动学',s=>{
    const start=s.point(76,270,'A','dot',-18,-9);
    s.line([start,[76,60],[420,60]],{dashed:true});
    s.line([start,[166,270]],{arrow:true}); s.text(136,298,'v₀');
    const p=s.point(256,194.4,'P','dot',-10,20);
    const path=Array.from({length:31},(_,i)=>[76+10*i,270-210*(i/30)**2]);
    path[0]=start; path[18]=p;
    s.line(path);
    const q=s.point(346,118.8);
    const vx=s.point(346,194.4), vy=s.point(256,118.8);
    s.line([vx,q,vy],{dashed:true});
    s.line([p,vx],{arrow:true}); s.line([p,q],{arrow:true});
    s.line([p,vy],{arrow:true});
    s.text(330,220,'vₓ'); s.text(229,119,'vᵧ'); s.text(367,121,'v');
  }),
  example('冰的熔化曲线','热学',s=>{
    axes(s,85,145,'温度/℃','t/min');
    s.line([[85,65],[165,145],[305,145],[385,265]]);
    for(const [x,t] of [[165,'4'],[305,'11']]) {
      s.point(x,145,'','dot'); s.text(x,117,t);
    }
    s.text(53,65,'−10'); s.text(53,265,'15');
    s.line([[85,265],[385,265],[385,145]],{dashed:true});
    s.text(235,178,'冰水共存');
  }),
  example('理想气体等温膨胀','热学',s=>{
    axes(s,74,70,'p/kPa','V/L');
    const a=s.point(144,270,'A','dot',17,-13), b=s.point(354,120,'B','dot',17,-14);
    for(const [p,x,y,v,pressure] of [[a,144,270,'1','200'],[b,354,120,'4','50']]) {
      s.line([[74,y],p,[x,70]],{dashed:true});
      s.text(48,y,pressure); s.text(x,44,v);
    }
    const path=Array.from({length:41},(_,i)=>[144+5.25*i,70+200/(1+3*i/40)]);
    path[0]=a; path[40]=b; path[16]=s.point(...path[16]);
    s.line(path.slice(0,17),{arrow:true}); s.line(path.slice(16));
    s.text(323,241,'T 恒定');
  }),
  example('光在空气与水的界面反射和折射','光学',s=>{
    s.line([[42,174],[438,174]]);
    s.line([[240,40],[240,321]],{dashed:true});
    const o=s.point(240,174,'O','dot',-19,19);
    s.line([[110,304],o],{arrow:true}); s.line([o,[370,304]],{arrow:true});
    // sin(r) = sin(45°) / (4/3).
    s.line([o,[240+120*3/Math.sqrt(23),54]],{arrow:true});
    s.text(195,281,'i'); s.text(285,281,'i′'); s.text(268,77,'r');
    s.text(85,207,'空气'); s.text(85,143,'水');
  }),
  example('凸透镜成倒立缩小实像','光学',s=>{
    s.line([[36,175],[444,175]]);
    const o=s.point(250,175,'O','none',-16,18);
    for(const y of [40,320]) s.line([o,[250,y]],{arrow:true});
    const f=s.point(320,175,'F′','dot',1,-23);
    s.point(180,175,'F','dot',0,19);
    const a=s.point(75,265,'A','none',0,-20), b=s.point(250,265);
    const image=s.point(250+350/3,115,'A′','none',0,21);
    s.line([[75,175],a],{arrow:true}); s.line([[250+350/3,175],image],{arrow:true});
    s.line([a,b,f,image]); s.line([a,o,image]);
  }),
  example('伏安法测电阻','电学',s=>{
    const a=s.point(168,193,'','dot'), b=s.point(350,193,'','dot');
    s.line([a,[212,193]]); s.poly([[212,176],[306,176],[306,210],[212,210]]);
    s.text(259,239,'R'); s.line([[306,193],b]);
    s.line([a,[168,282],[235,282]]); s.line([[283,282],[350,282],b]);
    s.circle(259,282,24); s.text(259,282,'V');
    s.circle(112,193,24); s.text(112,193,'A'); s.line([[136,193],a]);
    s.line([[88,193],[50,193],[50,78],[191,78]]);
    s.line([[191,50],[191,106]]); s.line([[211,64],[211,92]]);
    s.text(165,109,'+'); s.text(239,109,'−');
    const left=s.point(301,78,'','open'), right=s.point(371,78,'','open');
    s.line([[211,78],left,[362,113]]); s.text(329,134,'S');
    s.line([right,[422,78],[422,193],b]);
  }),
  example('正粒子在平行板间的偏转','电场',s=>{
    for(const [y,sign,dy] of [[290,'+',25],[70,'−',-25]]) {
      s.line([[110,y],[370,y]]);
      for(let x=130;x<370;x+=55) s.text(x,y+dy,sign);
    }
    s.line([[110,180],[417,180]],{dashed:true});
    s.line([[43,180],[110,180]],{arrow:true}); s.text(72,208,'v₀');
    s.line([[149,263],[149,214]],{arrow:true}); s.text(178,239,'E');
    const path=Array.from({length:27},(_,i)=>[110+10*i,180-78*(i/26)**2]);
    path[0]=s.point(110,180,'+q','dot',0,24);
    path[26]=s.point(370,102);
    s.line(path); s.line([path[26],[440,60]],{arrow:true});
  }),
  example('正粒子在匀强磁场中的圆周运动','磁场',s=>{
    s.line([[60,91],[420,91]]);
    for(const x of [75,157,239,321,403]) {
      for(const y of [128,258]) s.text(x,y,'×');
    }
    s.text(240,309,'B 垂直纸面向里');
    const a=s.point(130,91,'','dot'), b=s.point(350,91,'','dot');
    s.line([[350,36],b],{arrow:true}); s.text(388,55,'+q');
    s.line([b,[240,91]],{arrow:true}); s.text(295,62,'F');
    s.point(240,91,'O','dot',0,21);
    const path=Array.from({length:41},(_,i)=>[240+110*Math.cos(i*Math.PI/40),91+110*Math.sin(i*Math.PI/40)]);
    path[0]=b; path[20]=s.point(240,201); path[40]=a;
    s.line(path.slice(0,21),{arrow:true}); s.line(path.slice(20));
    s.line([a,[130,36]],{arrow:true});
  }),
  example('简谐横波的波形与质点振动方向','机械波',s=>{
    axes(s,76,176,'y/cm','x/m');
    const wave=Array.from({length:81},(_,i)=>[76+4*i,176+78*Math.sin(i*Math.PI/20)]);
    wave[20]=s.point(156,176,'P','dot',-15,19);
    s.line(wave);
    s.line([wave[20],[156,244]],{arrow:true});
    s.line([[274,302],[381,302]],{arrow:true}); s.text(250,302,'v');
    s.line([[76,254],[116,254]],{dashed:true});
    s.text(53,254,'5'); s.text(48,98,'−5');
    s.text(247,148,'4'); s.text(396,205,'8');
  }),
];
