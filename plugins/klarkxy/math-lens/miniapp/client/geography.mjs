import {sheet} from './sheet.mjs';

function example(title,topic,draw) {
  return {title,topic,build:()=>{
    const s=sheet(title);
    draw(s);
    return s.diagram;
  }};
}
const arrow={arrow:true}, dashed={dashed:true}, fill={fill:true};

export default [
  example('夏至日太阳光照图','地球运动',s=>{
    const a=23.44*Math.PI/180, r=112;
    const at=t=>[281+r*Math.cos(t),180+r*Math.sin(t)];
    s.poly(Array.from({length:25},(_,i)=>at((i-12)*Math.PI/24)),fill);
    s.circle(281,180,r);
    s.line([at(a+Math.PI/2),at(a-Math.PI/2)]);
    s.line([at(a),at(a+Math.PI)],dashed);
    s.text(226,313,'北极'); s.text(336,47,'南极');
    s.text(416,242,'赤道');
    s.text(222,205,'昼'); s.text(337,148,'夜');
    for(const y of [110,180,250]) s.line([[40,y],[281-Math.sqrt(r*r-(y-180)**2)-5,y]],arrow);
    s.text(99,293,'太阳光');
  }),
  example('太阳直射点的周年移动','地球运动',s=>{
    for(const [y,label] of [[270,'23°26′N'],[180,'0°'],[90,'23°26′S']]) {
      s.text(79,y,label); s.line([[137,y],[445,y]],y===180?arrow:dashed);
    }
    s.line(Array.from({length:33},(_,i)=>[146+i*9,180+90*Math.sin(i*Math.PI/16)]));
    ['春分','夏至','秋分','冬至','春分'].forEach((name,i)=>{
      const x=146+i*72, y=[180,270,180,90,180][i];
      s.point(x,y,'','dot'); s.text(x,i===3?50:y+38,name);
    });
  }),
  example('等高线与河谷流向','地形判读',s=>{
    for(let i=0;i<4;i++) {
      const y=62+i*58;
      s.line([[40,y],[118,y+13],[166,y+7],[222,y+58],[284,y+7],[337,y+15],[380,y]]);
      s.text(416,y,String(100+i*100));
    }
    s.line([[222,316],[222,36]],arrow);
    s.line([[61,262],[61,304]],arrow); s.text(94,294,'北');
    s.text(381,304,'单位：米');
  }),
  example('褶皱构造与岩层新老','地质构造',s=>{
    const bed=y=>Array.from({length:25},(_,i)=>[48+16*i,y+48*Math.sin(i*Math.PI/12)]);
    s.poly([...bed(206),...bed(151).reverse()],fill);
    s.line(bed(261)); s.line(bed(96));
    s.text(144,159,'老'); s.text(336,205,'新');
    s.text(144,83,'背斜'); s.text(336,278,'向斜');
  }),
  example('白天的海陆热力环流','大气运动',s=>{
    s.poly([[38,92],[219,92],[219,48],[38,48]],fill);
    s.line([[219,92],[260,100],[310,98],[365,110],[440,103]]);
    s.text(123,69,'海洋'); s.text(337,69,'陆地');
    s.line([[102,143],[363,143]],arrow); s.text(231,174,'海风');
    s.line([[380,151],[380,268]],arrow); s.text(338,216,'上升');
    s.line([[363,277],[102,277]],arrow); s.text(230,309,'高空');
    s.line([[85,268],[85,151]],arrow); s.text(127,216,'下沉');
  }),
  example('冷锋过境剖面','天气系统',s=>{
    s.line([[38,76],[442,76]]);
    s.poly([[38,76],[38,280],[127,231],[204,171],[277,76]],fill);
    s.text(116,162,'冷气团'); s.text(369,165,'暖气团');
    s.line([[72,111],[218,111]],arrow);
    s.line([[319,105],[240,202],[158,266],[88,305]],arrow);
    s.text(276,281,'暖空气抬升');
    s.line([[274,49],[412,49]],arrow); s.text(185,49,'锋面移动');
  }),
  example('海陆间水循环','水文过程',s=>{
    s.poly([[36,112],[182,112],[182,42],[36,42]],fill);
    s.line([[182,112],[249,129],[296,150],[358,187],[444,124]]);
    s.text(98,72,'海洋'); s.text(397,65,'陆地');
    s.line([[65,124],[65,278]],arrow); s.text(114,200,'蒸发');
    s.line([[82,287],[356,287]],arrow); s.text(223,318,'水汽输送');
    s.line([[358,274],[358,195]],arrow); s.text(402,241,'降水');
    s.line([[315,178],[266,155],[186,132]],arrow); s.text(231,198,'地表径流');
    s.line([[350,160],[350,84]],arrow); s.text(397,119,'下渗');
    s.line([[338,81],[190,61]],arrow); s.text(262,104,'地下径流');
  }),
  example('城市化前后的洪峰变化','流域水文',s=>{
    s.line([[64,64],[64,316]],arrow); s.line([[64,64],[445,64]],arrow);
    s.text(107,304,'流量'); s.text(407,38,'时间');
    s.line([[65,90],[99,92],[126,122],[151,235],[166,290],[181,253],[204,164],[237,115],[307,94],[433,90]]);
    s.line([[65,90],[128,91],[167,101],[204,134],[252,170],[273,175],[299,164],[350,125],[395,103],[433,95]],dashed);
    s.line([[239,294],[293,294]]); s.text(366,294,'城市化后');
    s.line([[239,250],[293,250]],dashed); s.text(366,250,'城市化前');
  }),
  example('地中海气候的气温与降水','气候判读',s=>{
    s.text(94,312,'气温/℃'); s.text(375,312,'降水量/mm');
    s.line([[88,275],[88,70],[392,70],[392,275]]);
    for(let i=0;i<=3;i++) {
      const y=70+i*66;
      s.text(58,y,String(i*10)); s.text(423,y,String(i*40));
      if(i) s.line([[88,y],[392,y]],dashed);
    }
    const x=i=>102+25*i;
    [98,83,62,43,26,11,3,6,28,61,91,108].forEach((mm,i)=>{
      const l=x(i)-9, h=70+mm*1.65;
      s.poly([[l,70],[l,h],[l+18,h],[l+18,70]],fill);
      if(i%2===0) s.text(x(i),42,String(i+1));
    });
    s.text(399,42,'月');
    s.line([10,11,13,16,20,24,27,27,24,20,15,11].map((t,i)=>[x(i),70+t*6.6]));
  }),
  example('扩张型人口年龄金字塔','人口结构',s=>{
    s.text(134,312,'男'); s.text(240,312,'年龄'); s.text(346,312,'女');
    const ages=['0–14','15–29','30–44','45–59','60–74','75+'];
    // Each bar is a share of the total population. Both sexes together sum to 100%.
    [[16,15],[13,12],[10,10],[7,7],[3,4],[1,2]].forEach(([m,f],i)=>{
      const y=76+i*36;
      s.text(240,y+18,ages[i]);
      for(const [x,w] of [[198,-9*m],[282,9*f]]) {
        s.poly([[x,y],[x+w,y],[x+w,y+36],[x,y+36]],x===198?fill:{});
      }
    });
    for(const x of [198,282]) {
      const step=x===198?-72:72;
      [0,8,16].forEach((v,i)=>s.text(x+i*step,48,v+'%'));
    }
  }),
  example('城市土地利用与竞租曲线','城市区位',s=>{
    s.line([[60,68],[60,323]],arrow); s.line([[60,68],[444,68]],arrow);
    s.text(124,317,'地租'); s.text(346,39,'距市中心距离'); s.text(85,39,'市中心');
    s.line([[60,280],[219,68]]);
    s.line([[60,208],[340,68]],dashed);
    s.line([[60,144],[440,68]]);
    s.line([[90,240],[161,266]]); s.text(201,270,'商业');
    s.line([[207,134.5],[248,196]]); s.text(287,205,'住宅');
    s.line([[352,85.6],[381,133]]); s.text(408,150,'工业');
  }),
  example('工业选址与运输成本','工业区位',s=>{
    const a=s.point(95,96,'','dot'), b=s.point(385,96,'','dot');
    const market=s.point(240,278,'','dot'), factory=s.point(211,164,'','open');
    s.line([a,market,b,a],dashed);
    for(const site of [a,b,market]) s.line([site,factory]);
    s.text(94,60,'原料地甲'); s.text(386,60,'原料地乙');
    s.text(240,313,'市场'); s.text(211,124,'厂址');
    s.text(176,168,'3 吨'); s.text(290,166,'2 吨'); s.text(254,220,'1 吨');
  }),
];
