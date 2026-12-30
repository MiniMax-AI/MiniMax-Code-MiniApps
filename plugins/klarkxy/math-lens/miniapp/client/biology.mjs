import {sheet} from './sheet.mjs';

function figure(topic,title,draw) {
  return {title,topic,build:()=>{
    const s=sheet(title);
    draw(s);
    return s.diagram;
  }};
}

function box(s,x,y,w,h,fill=false) {
  const a=w/2,b=h/2;
  s.poly([[x-a,y-b],[x+a,y-b],[x+a,y+b],[x-a,y+b]],{fill});
}

function arrow(s,...coords) { s.line(coords,{arrow:true}); }

function graph(s,yLabel,xLabel,base=76) {
  arrow(s,[84,base],[444,base]);
  arrow(s,[84,64],[84,288]);
  s.text(124,314,yLabel);
  s.text(382,base-30,xLabel);
}

export default [
  figure('细胞','成熟叶肉细胞的结构',s=>{
    box(s,159,180,236,282);
    box(s,159,180,212,258);
    box(s,145,180,132,174,true);
    s.text(145,180,'液泡');
    s.circle(238,148,19,{fill:true});
    s.circle(238,148,5);
    for(const [x,y] of [[95,288],[168,288],[239,240],[119,72],[218,72]]) {
      s.circle(x,y,13);
      for(const dy of [-4,4]) s.line([[x-7,y+dy],[x+7,y+dy]]);
    }
    for(const [x,y,label] of [[277,304,'细胞壁'],[252,240,'叶绿体'],[257,148,'细胞核'],[265,87,'细胞膜']]) {
      s.line([[x,y],[337,y]]);
      s.text(390,y,label);
    }
  }),
  figure('细胞','细胞膜的磷脂双分子层',s=>{
    for(let x=55;x<=415;x+=30) {
      for(const side of [-1,1]) {
        const y=180+side*54;
        s.circle(x,y,10,{fill:true});
        for(const dx of [-4,4]) s.line([[x+dx,y-side*10],[x+dx,180+side*7]]);
      }
    }
    s.text(116,310,'细胞外侧');
    s.text(116,50,'细胞内侧');
    s.text(325,310,'亲水头部');
    arrow(s,[325,288],[325,247]);
    s.text(325,50,'疏水尾部');
    arrow(s,[325,72],[340,102],[340,158],[330,168]);
  }),
  figure('代谢','温度与酶活性',s=>{
    graph(s,'酶活性','温度');
    s.line([[84,83],[119,92],[155,111],[188,139],[220,181],[249,221],[268,243],[283,254],[296,258],[308,255],[319,245],[330,222],[344,174],[357,123],[370,92],[384,80],[402,76],[425,76]]);
    s.line([[296,258],[296,76]],{dashed:true});
    s.text(276,46,'最适温度');
  }),
  figure('代谢','光照强度与净光合速率',s=>{
    graph(s,'净光合速率','光照强度',137);
    s.line([[84,80],[146,137],[181,168],[215,198],[249,222],[280,238],[310,246],[334,249],[429,249]]);
    s.line([[334,249],[334,137]],{dashed:true});
    s.point(146,137,'','dot');
    s.point(334,249,'','dot');
    s.text(167,104,'光补偿点');
    s.text(334,279,'光饱和点');
    s.text(59,137,'0');
    s.text(240,48,'光照为零时仍有呼吸作用');
  }),
  figure('细胞','有丝分裂周期中每个细胞的核 DNA 含量',s=>{
    graph(s,'核 DNA 含量','时间');
    for(const [y,label] of [[156,'2C'],[236,'4C']]) {
      s.text(55,y,label);
      s.line([[84,y],[392,y]],{dashed:true});
    }
    for(const x of [162,245,316,392]) s.line([[x,76],[x,265]],{dashed:true});
    s.line([[84,156],[162,156],[245,236],[392,236],[392,156],[425,156]]);
    for(const [x,label] of [[123,'G₁'],[203,'S'],[280,'G₂'],[354,'M']]) s.text(x,111,label);
  }),
  figure('遗传','一对等位基因的分离',s=>{
    s.text(240,313,'亲本  Aa × Aa');
    box(s,240,189,300,174);
    for(const x of [190,290]) s.line([[x,102],[x,276]]);
    for(const y of [160,218]) s.line([[90,y],[390,y]]);
    const cells=[['配子','A','a'],['A','AA','Aa'],['a','Aa','aa']];
    cells.forEach((row,i)=>row.forEach((label,j)=>s.text(140+j*100,247-i*58,label)));
    s.text(240,55,'子代  AA ∶ Aa ∶ aa = 1 ∶ 2 ∶ 1');
  }),
  figure('遗传','常染色体隐性遗传系谱',s=>{
    box(s,151,280,40,40);
    s.circle(329,280,20);
    s.line([[171,280],[309,280]]);
    s.line([[240,280],[240,203]]);
    s.line([[115,143],[115,203],[365,203],[365,143]]);
    s.line([[240,203],[240,143]]);
    box(s,115,123,40,40);
    s.circle(240,123,20,{fill:true});
    s.circle(365,123,20);
    s.text(57,280,'Ⅰ');
    s.text(57,123,'Ⅱ');
    s.text(240,52,'方形为男，圆形为女，阴影为患者');
  }),
  figure('稳态','血糖浓度的双向调节',s=>{
    const rows=[['血糖升高','血糖降低'],['胰岛 B 细胞','胰岛 A 细胞'],['胰岛素增加','胰高血糖素增加'],['血糖下降','血糖上升']];
    for(const [i,x] of [130,350].entries()) {
      rows.forEach((row,j)=>{
        const y=303-j*82;
        s.text(x,y,row[i]);
        if(j) arrow(s,[x,y+61],[x,y+21]);
      });
    }
    s.line([[240,41],[240,321]],{dashed:true});
  }),
  figure('稳态','缩手反射的反射弧',s=>{
    s.text(98,296,'皮肤感受器');
    s.text(98,65,'肌肉效应器');
    box(s,382,180,124,270,true);
    s.text(382,180,'脊髓');
    arrow(s,[98,273],[98,246],[377,246]);
    arrow(s,[382,236],[382,208]);
    arrow(s,[382,153],[382,114],[98,114],[98,88]);
    s.text(227,276,'传入神经');
    s.text(227,84,'传出神经');
    s.text(382,286,'神经中枢');
  }),
  figure('人体','体循环和肺循环',s=>{
    s.text(93,227,'左心室');
    s.text(93,134,'左心房');
    s.text(387,227,'右心房');
    s.text(387,134,'右心室');
    arrow(s,[93,155],[93,206]);
    arrow(s,[387,206],[387,155]);
    s.text(240,311,'全身毛细血管');
    s.text(240,49,'肺部毛细血管');
    arrow(s,[93,249],[93,311],[149,311]);
    arrow(s,[331,311],[387,311],[387,249]);
    arrow(s,[387,111],[387,49],[331,49]);
    arrow(s,[149,49],[93,49],[93,111]);
    s.text(240,227,'体循环');
    s.text(240,134,'肺循环');
    s.line([[141,180],[339,180]],{dashed:true});
  }),
  figure('生态','草原食物网',s=>{
    s.text(240,48,'草');
    s.text(103,134,'兔');
    s.text(350,134,'鼠');
    s.text(350,218,'蛇');
    s.text(166,308,'鹰');
    arrow(s,[220,60],[120,122]);
    arrow(s,[260,60],[333,122]);
    arrow(s,[350,155],[350,197]);
    arrow(s,[116,154],[158,287]);
    arrow(s,[332,150],[185,290]);
    arrow(s,[328,228],[190,300]);
  }),
  figure('生态','种群数量的 S 形增长',s=>{
    graph(s,'种群数量','时间');
    for(const [y,x,label] of [[263,427,'K'],[170,245,'K/2']]) {
      s.text(55,y,label);
      s.line([[84,y],[x,y]],{dashed:true});
    }
    s.line(Array.from({length:35},(_,i)=>{
      const x=85+i*10;
      return [x,76+187/(1+Math.exp((245-x)/32))];
    }));
    s.point(245,169.5,'','dot');
    s.line([[245,169.5],[245,76]],{dashed:true});
    s.text(343,143,'增长速率最大');
    arrow(s,[268,144],[249,165]);
  }),
];
