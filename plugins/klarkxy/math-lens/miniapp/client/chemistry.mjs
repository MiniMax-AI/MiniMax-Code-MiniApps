import {sheet} from './sheet.mjs';

function example(title,topic,draw) {
  return {title,topic,build:()=>{
    const s=sheet(title);
    draw(s);
    return s.diagram;
  }};
}

function axes(s,y,x) {
  const origin=s.point(78,76);
  s.line([origin,[78,304]],{arrow:true});
  s.line([origin,[442,76]],{arrow:true});
  s.text(108,320,y);
  s.text(370,44,x);
}

function beaker(s,left,right) {
  s.line([[left,202],[left,66],[right,66],[right,202]]);
  s.poly([[left,166],[left,66],[right,66],[right,166]],{fill:true});
}

function electrode(s,x) {
  s.poly([[x-10,225],[x+10,225],[x+10,115],[x-10,115]],{fill:true});
}

export default [
  example('二氧化碳的制取与收集','实验装置',s=>{
    s.line([[105,234],[105,186],[50,80],[50,68],[230,68],[230,80],[175,186],[175,234]]);
    s.poly([[101,245],[179,245],[175,225],[105,225]],{fill:true});
    s.poly([[79,136],[50,80],[50,68],[230,68],[230,80],[201,136]],{fill:true});
    s.line([[92,320],[92,302],[118,277],[118,110]]);
    s.line([[154,320],[154,302],[128,277],[128,110]]);
    s.line([[156,202],[156,280],[352,280],[352,90]]);
    s.line([[166,202],[166,270],[342,270],[342,90]]);
    for(const x of [74,109,144,179]) s.poly([[x,68],[x-4,81],[x+14,91],[x+25,77],[x+22,68]],{fill:true});
    s.line([[321,232],[321,212],[286,190],[286,68],[408,68],[408,190],[373,212],[373,232]]);
    s.line([[206,298],[290,298]],{arrow:true});
    s.line([[389,216],[389,270]],{arrow:true});
    s.text(187,111,'稀盐酸');s.text(140,43,'石灰石');s.text(347,43,'CO₂');s.text(418,292,'空气');
  }),
  example('洗气瓶除去二氧化碳中的氯化氢','气体净化',s=>{
    s.line([[176,242],[176,213],[123,180],[123,60],[357,60],[357,180],[304,213],[304,242]]);
    s.poly([[170,252],[310,252],[304,230],[176,230]],{fill:true});
    s.poly([[123,151],[123,60],[357,60],[357,151]],{fill:true});
    s.line([[46,284],[196,284],[196,87]]);s.line([[46,274],[186,274],[186,87]]);
    s.line([[280,194],[280,284],[434,284]]);s.line([[290,194],[290,274],[434,274]]);
    s.line([[61,259],[134,259]],{arrow:true});s.line([[344,259],[417,259]],{arrow:true});
    s.text(112,311,'CO₂、HCl');s.text(386,311,'CO₂');
    for(const [x,y,r] of [[183,80,4],[165,96,6],[172,120,4],[156,138,6]]) s.circle(x,y,r);
    s.line([[300,106],[407,106],[407,75]]);s.text(324,43,'饱和 NaHCO₃ 溶液');
  }),
  example('钠原子核外电子排布','原子结构',s=>{
    s.circle(240,184,33,{fill:true});s.text(240,184,'+11');
    for(const [r,n,offset] of [[60,2,0],[96,8,Math.PI/8],[135,1,Math.PI/2]]) {
      s.circle(240,184,r);
      for(let i=0;i<n;i++) {
        const a=offset+2*Math.PI*i/n;
        s.point(240+r*Math.cos(a),184+r*Math.sin(a),'','dot');
      }
    }
    s.text(69,285,'Na');s.text(392,54,'2，8，1');
  }),
  example('苯环与六个碳氢键','有机结构',s=>{
    const ring=[];
    for(let i=0;i<6;i++) {
      const a=i*Math.PI/3, at=r=>[240+r*Math.cos(a),180+r*Math.sin(a)];
      const vertex=s.point(...at(94));
      ring.push(vertex);s.line([vertex,at(137)]);s.text(...at(158),'H');
    }
    s.poly(ring);s.circle(240,180,53);
  }),
  example('氢气燃烧的微观示意图','质量守恒',s=>{
    function atom(x,y,oxygen=false) {s.circle(x,y,oxygen?22:14,{fill:oxygen});}
    for(const y of [145,257]) {
      atom(65,y);atom(93,y);
      atom(365,y,true);atom(336.5,y-22);atom(393.5,y-22);
    }
    atom(161,223,true);atom(161,179,true);
    s.line([[202,201],[290,201]],{arrow:true});s.text(246,232,'点燃');
    atom(90,65);s.text(159,65,'氢原子');atom(268,65,true);s.text(346,65,'氧原子');
  }),
  example('硝酸钾与氯化钠的溶解度','溶液与结晶',s=>{
    axes(s,'溶解度 / g','t / ℃');
    for(const t of [0,20,40,60,80]) {
      const x=78+3*t;
      s.line([[x,76],[x,82]]);s.text(x,48,String(t));
    }
    for(const v of [40,80,120,160]) {
      const y=76+1.25*v;
      s.line([[78,y],[85,y]]);s.text(52,y,String(v));
    }
    for(const data of [[13.3,20.9,31.6,45.8,63.9,85.5,110,138,169],[35.7,35.8,36,36.3,36.6,37,37.3,37.8,38.4]]) {
      s.line(data.map((v,i)=>[78+i*30,76+1.25*v]));
    }
    s.text(365,282,'KNO₃');s.text(364,125,'NaCl');
  }),
  example('向氯化铝溶液中滴加氢氧化钠','两性氢氧化物',s=>{
    axes(s,'沉淀量 / mol','n(NaOH) / mol');
    const peak=s.point(222,256,'','dot'),end=s.point(270,76,'','dot');
    s.line([[78,76],peak,end]);s.line([[78,256],peak,[222,76]],{dashed:true});
    s.text(53,256,'1');s.text(58,54,'0');s.text(222,48,'3');s.text(270,48,'4');
    s.text(362,277,'Al(OH)₃');
  }),
  example('催化剂与放热反应的能量变化','反应热',s=>{
    axes(s,'能量','反应进程');
    const start=s.point(148,170),end=s.point(345,108);
    s.line([[90,170],start]);s.line([end,[414,108]]);
    s.line([start,[166,176],[186,209],[210,266],[228,289],[244,294],[260,286],[278,259],[309,159],[329,119],end]);
    s.line([start,[170,174],[203,208],[222,221],[240,225],[261,214],[295,167],[321,125],end],{dashed:true});
    s.text(128,197,'反应物');s.text(379,133,'生成物');
    s.text(338,299,'无催化剂');s.text(362,224,'有催化剂');s.line([[297,224],[269,212]]);
    s.line([[148,170],[148,108]],{arrow:true});s.line([[148,108],end],{dashed:true});s.text(218,138,'ΔH < 0');
  }),
  example('锌铜原电池与盐桥','电化学',s=>{
    beaker(s,42,213);beaker(s,267,438);
    electrode(s,86);electrode(s,394);
    s.line([[86,225],[86,285],[217,285]]);s.circle(240,285,23);s.text(240,285,'G');
    s.line([[263,285],[394,285],[394,225]]);
    s.line([[129,285],[180,285]],{arrow:true});s.text(154,310,'e⁻');
    s.line([[164,133],[164,230],[316,230],[316,133]]);
    s.line([[184,133],[184,210],[296,210],[296,133]]);
    s.text(240,251,'盐桥');s.text(124,201,'Zn');s.text(353,201,'Cu');
    s.text(128,91,'ZnSO₄ 溶液');s.text(352,91,'CuSO₄ 溶液');
    s.text(128,42,'负极');s.text(352,42,'正极');
  }),
  example('石墨电极电解氯化铜溶液','电解池',s=>{
    beaker(s,77,403);electrode(s,139);electrode(s,341);
    s.line([[139,225],[139,279],[205,279]]);s.line([[275,279],[341,279],[341,225]]);
    s.poly([[205,255],[205,303],[275,303],[275,255]]);s.text(240,279,'直流');
    s.text(178,300,'＋');s.text(302,300,'−');s.text(139,249,'阳极');s.text(341,249,'阴极');
    for(const [x,y] of [[118,130],[160,142],[112,157],[168,169],[119,186]]) s.circle(x,y,5);
    s.poly([[325,165],[331,165],[331,115],[325,115],[321,126],[326,140],[320,152]],{fill:true});
    s.text(208,196,'Cl₂');s.text(286,196,'Cu');
    s.line([[210,122],[171,122]],{arrow:true});s.line([[269,122],[310,122]],{arrow:true});
    s.text(199,95,'Cl⁻');s.text(280,95,'Cu²⁺');s.text(240,42,'CuCl₂ 溶液');
  }),
  example('正逆反应速率与动态平衡','化学平衡',s=>{
    axes(s,'反应速率','时间');
    const eq=s.point(296,164);
    s.line([[78,287],[99,248],[126,214],[155,191],[192,176],[238,167],eq]);
    s.line([[78,76],[99,104],[126,128],[155,145],[192,156],[238,162],eq]);
    s.line([eq,[418,164]]);s.line([eq,[296,76]],{dashed:true});
    s.text(173,251,'正反应');s.text(188,110,'逆反应');s.text(361,193,'达到平衡');s.text(296,49,'t₁');
  }),
  example('强碱滴定强酸的 pH 曲线','酸碱滴定',s=>{
    axes(s,'pH','V(NaOH) / mL');
    // 25 ℃，用 0.100 mol/L NaOH 滴定 20.00 mL 等浓度盐酸。
    const volumes=[0,5,10,15,18,19,19.5,19.9,19.99,19.999,19.9999,20,20.0001,20.001,20.01,20.1,20.5,21,22,25,30,35,40];
    s.line(volumes.map(v=>{
      const excess=0.1*Math.abs(20-v)/(20+v);
      const pH=v===20?7:v<20?-Math.log10(excess):14+Math.log10(excess);
      return [78+8.5*v,76+15*pH];
    }));
    s.line([[78,181],[248,181],[248,76]],{dashed:true});s.point(248,181,'','dot');
    for(const n of [1,7,13]) s.text(53,76+15*n,String(n));
    s.text(78,48,'0');s.text(248,48,'20');s.text(349,185,'化学计量点');s.text(151,285,'25 ℃');
  })
];
