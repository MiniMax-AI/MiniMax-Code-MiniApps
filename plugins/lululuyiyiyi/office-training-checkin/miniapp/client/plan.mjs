/* 训练计划与姿势引擎。Node 服务与页面共用这一份，动作 id、顺序与打卡门槛只有这一个来源。 */
/* ============ 基础 ============ */
var NS='http://www.w3.org/2000/svg', NEAR='var(--fig-near)', FAR='var(--fig-far)', ACC='var(--fig-accent)', PROP='var(--fig-prop)';
var FLOOR=214, FOOT=4, DIM={torso:52,ua:28,fa:26,th:38,sh:38};
var GOAL=8;
var WD=['日','一','二','三','四','五','六'];
function key(d){var z=new Date(d.getTime()-d.getTimezoneOffset()*60000);return z.toISOString().slice(0,10);}

/* ============ 姿势模型 ============ */
function P(o){return Object.assign({hip:[110,null],torso:0,head:[0,-22],tilt:0,pelvis:0,belly:0,lift:0,footF:0,footB:0,armF:[8,18],armB:[-8,-4],legF:[3,-3],legB:[-3,-5]},o);}
function SEAT(o){return P(Object.assign({hip:[96,170],legF:[88,2],legB:[86,0],armF:[22,50],armB:[18,46]},o));}
function FRONT(o){return P(Object.assign({hip:[120,null],armF:[14,8],armB:[-14,-8],legF:[7,3],legB:[-7,-3]},o));}
function HIPS(o){return P(Object.assign({armF:[-20,35],armB:[-14,30]},o));}
function rad(d){return d*Math.PI/180;}
function autoY(p){var rel=function(k){return DIM.th*Math.cos(rad(k[0]))+DIM.sh*Math.cos(rad(k[1]));};return FLOOR-FOOT-Math.max(rel(p.legF),rel(p.legB))-(p.lift||0);}
function joints(p){
  var hy=(p.hip[1]!=null)?p.hip[1]:autoY(p), hip=[p.hip[0],hy];
  var limb=function(o,a,b,la,lb){var m=[o[0]+la*Math.sin(rad(a)),o[1]+la*Math.cos(rad(a))];return [m,[m[0]+lb*Math.sin(rad(b)),m[1]+lb*Math.cos(rad(b))]];};
  var t=rad(p.torso);
  var sh=[hip[0]+DIM.torso*Math.sin(t),hip[1]-DIM.torso*Math.cos(t)];
  var hx=p.head[0]*Math.cos(t)-p.head[1]*Math.sin(t), hy2=p.head[0]*Math.sin(t)+p.head[1]*Math.cos(t);
  return {hip:hip,sh:sh,head:[sh[0]+hx,sh[1]+hy2],
    legF:limb(hip,p.legF[0],p.legF[1],DIM.th,DIM.sh),legB:limb(hip,p.legB[0],p.legB[1],DIM.th,DIM.sh),
    armF:limb(sh,p.armF[0],p.armF[1],DIM.ua,DIM.fa),armB:limb(sh,p.armB[0],p.armB[1],DIM.ua,DIM.fa)};
}
var KEYS=['torso','head','tilt','pelvis','belly','lift','footF','footB','armF','armB','legF','legB'];
function lerp(a,b,s){return (typeof a==='number')?a+(b-a)*s:a.map(function(v,i){return v+(b[i]-v)*s;});}
function mix(A,B,s){
  var o={};
  KEYS.forEach(function(k){o[k]=lerp(A[k],B[k],s);});
  var ay=(A.hip[1]!=null)?A.hip[1]:autoY(A), by=(B.hip[1]!=null)?B.hip[1]:autoY(B);
  o.hip=[A.hip[0]+(B.hip[0]-A.hip[0])*s,(A.hip[1]==null&&B.hip[1]==null)?null:ay+(by-ay)*s];
  return o;
}
function ease(s){return s*s*(3-2*s);}
function poseAt(ex,t){
  var f=ex.frames;
  for(var i=0;i<f.length-1;i++){
    if(t<=f[i+1].t){var s=(t-f[i].t)/((f[i+1].t-f[i].t)||1);return {p:mix(f[i].p,f[i+1].p,ease(Math.max(0,Math.min(1,s)))),cue:(s<0.15?f[i].cue:f[i+1].cue)};}
  }
  var L=f[f.length-1];return {p:L.p,cue:L.cue};
}

/* ============ 动作库 ============ */
var deskArm={hip:[104,null],torso:10,head:[2,-21],armF:[42,62],armB:[38,58]};
function D(o){return P(Object.assign({},deskArm,o));}
var lungeA=HIPS({hip:[112,null],legB:[45,-12],legF:[-35,-40],footF:37});
var lungeB=HIPS({hip:[112,null],legF:[45,-12],legB:[-35,-40],footB:37});
var wallLoose=P({hip:[97,null],pelvis:14,torso:6,head:[15,-17],belly:9,legF:[10,5],legB:[8,4]});
var wallFlat=P({hip:[97,null],pelvis:-6,torso:-3,head:[1,-22],belly:0,legF:[10,5],legB:[8,4]});
var lrA=SEAT({torso:-10,head:[5,-21],armF:[-12,28],armB:[-8,24],legF:[112,-12],legB:[84,78],footF:20,footB:20});
var lrB=SEAT({torso:-10,head:[5,-21],armF:[-12,28],armB:[-8,24],legF:[84,78],legB:[112,-12],footF:20,footB:20});
var mA=P({legF:[45,-30],legB:[2,-2],armF:[-18,10],armB:[24,38]});
var mB=P({legB:[45,-30],legF:[2,-2],armB:[-18,10],armF:[24,38]});

var EX=[
{id:'chin',tag:'颈椎',name:'收下巴（颈椎后缩）',view:'side',props:['chair'],
 target:'10 次 · 每次保持 3 秒',mode:'reps',reps:10,dur:5,preview:5,
 why:'久坐看屏幕最容易头前伸，后颈肌肉被长期拉长而僵硬。收下巴把头放回肩膀正上方。',
 how:['坐直，肩膀放松下沉，眼睛平视','下巴水平向后收（像挤出双下巴），不是低头','保持 3 秒，后颈被拉长，再慢慢放松'],
 avoid:'低头、仰头、耸肩；出现头晕或手麻立即停止',
 glow:function(j){return [j.sh[0]-3,j.sh[1]-7];},
 frames:[
  {t:0,cue:'起始：头略微前伸',p:SEAT({torso:7,head:[16,-17]})},
  {t:.3,cue:'下巴水平后收',p:SEAT({torso:1,head:[-1,-22]})},
  {t:.8,cue:'保持 3 秒，后颈拉长',p:SEAT({torso:1,head:[-1,-22]})},
  {t:1,cue:'放松回到起始',p:SEAT({torso:7,head:[16,-17]})}]},

{id:'neckside',tag:'颈椎',name:'颈部侧屈拉伸',view:'front',props:[],
 target:'每侧 20 秒',mode:'timed',seconds:44,dur:44,preview:9,
 why:'放松上斜方肌和肩胛提肌，缓解脖子"僵住"、转头费劲的感觉。',
 how:['坐直或站直，对侧手自然下垂（放到身后更有拉伸感）','头向一侧倾斜，耳朵找肩膀，停留 20 秒','缓慢回正，换另一侧'],
 avoid:'不要用手猛拽头部；不要耸肩；不做快速绕环',
 glow:function(j){return [j.sh[0],j.sh[1]-6];},
 frames:[
  {t:0,cue:'头摆正，肩膀放松',p:FRONT({})},
  {t:.05,cue:'向右侧屈，停留 20 秒',p:FRONT({tilt:24,head:[8,-21]})},
  {t:.45,cue:'向右侧屈，停留 20 秒',p:FRONT({tilt:24,head:[8,-21]})},
  {t:.5,cue:'缓慢回正',p:FRONT({})},
  {t:.55,cue:'向左侧屈，停留 20 秒',p:FRONT({tilt:-24,head:[-8,-21]})},
  {t:.95,cue:'向左侧屈，停留 20 秒',p:FRONT({tilt:-24,head:[-8,-21]})},
  {t:1,cue:'缓慢回正',p:FRONT({})}]},

{id:'tiltseat',tag:'骨盆',name:'坐姿骨盆前后倾',view:'side',props:['chair'],
 target:'12 次',mode:'reps',reps:12,dur:5,preview:5,
 why:'先找到骨盆"中立位"的控制感，这是改善骨盆前倾的第一步。',
 how:['坐稳，双脚平放，双手轻放大腿','前倾：挺肚子、塌腰，腰离开椅背','后倾：呼气收腹、卷尾骨，让腰背贴向椅背，再回正'],
 avoid:'靠整个上身前后晃来代偿；动作小而慢',
 glow:function(j){return [j.hip[0]-9,j.hip[1]-16];},
 frames:[
  {t:0,cue:'骨盆前倾：挺肚子、塌腰',p:SEAT({pelvis:14,torso:-6,head:[2,-21],belly:9})},
  {t:.3,cue:'骨盆后倾：收腹、卷尾骨',p:SEAT({pelvis:-10,torso:7,head:[9,-18],belly:0})},
  {t:.75,cue:'保持 2 秒，腰背贴椅',p:SEAT({pelvis:-10,torso:7,head:[9,-18],belly:0})},
  {t:1,cue:'回到前倾',p:SEAT({pelvis:14,torso:-6,head:[2,-21],belly:9})}]},

{id:'march',tag:'循环',name:'原地踏步',view:'side',props:[],
 target:'60 秒',mode:'timed',seconds:60,dur:1.6,preview:1.6,
 why:'每小时起身活动 1 分钟，能打断久坐对代谢和腰背的持续压力。',
 how:['站直，腹部微收','原地交替抬膝踏步，手臂自然摆动','保持 60 秒，速度以微喘为准'],
 avoid:'低头看手机；耸肩',
 glow:null,
 frames:[
  {t:0,cue:'交替抬膝，手臂自然摆动',p:mA},
  {t:.5,cue:'交替抬膝，手臂自然摆动',p:mB},
  {t:1,cue:'交替抬膝，手臂自然摆动',p:mA}]},

{id:'calf',tag:'循环',name:'站姿提踵',view:'side',props:[],
 target:'20 次 · 每次停 1 秒',mode:'reps',reps:20,dur:3,preview:3,
 why:'久坐让小腿"肌肉泵"停工，提踵能促进下肢静脉回流，顺便活动踝关节。',
 how:['站直，手扶椅背或双手放髋部','缓慢踮起脚尖，停留 1 秒','缓慢放下，脚跟轻触地面'],
 avoid:'弹震式快起快落；膝盖锁死',
 glow:function(j){return [j.legF[0][0]-3,j.legF[0][1]+18];},
 frames:[
  {t:0,cue:'站直',p:HIPS({})},
  {t:.4,cue:'踮起脚尖',p:HIPS({lift:8,footF:35,footB:35})},
  {t:.6,cue:'停留 1 秒',p:HIPS({lift:8,footF:35,footB:35})},
  {t:1,cue:'缓慢放下',p:HIPS({})}]},

{id:'tiltstand',tag:'骨盆',name:'站姿骨盆后倾 + 夹臀',view:'side',props:[],
 target:'10 次 · 每次保持 3 秒',mode:'reps',reps:10,dur:5,preview:5,
 why:'训练腹横肌和臀大肌一起把骨盆"拉回来"，是针对骨盆前倾最直接的动作。',
 how:['站立，双脚与髋同宽，双手放髋部','呼气，夹紧臀部、收腹，尾骨向下内收（像把裤腰往下拉）','保持 3 秒，骨盆回到中立，吸气放松'],
 avoid:'憋气；靠挺胸或后仰代偿；膝盖锁死',
 glow:function(j){return [j.hip[0]+8,j.hip[1]-14];},
 frames:[
  {t:0,cue:'起始：腰塌、肚子挺出',p:HIPS({pelvis:14,torso:-4,head:[4,-21],belly:10})},
  {t:.3,cue:'呼气：夹臀、收腹、尾骨内收',p:HIPS({pelvis:-8,torso:2,head:[0,-22],belly:0})},
  {t:.8,cue:'保持 3 秒',p:HIPS({pelvis:-8,torso:2,head:[0,-22],belly:0})},
  {t:1,cue:'吸气放松',p:HIPS({pelvis:14,torso:-4,head:[4,-21],belly:10})}]},

{id:'legback',tag:'臀肌',name:'站姿后抬腿',view:'side',props:['desk'],
 target:'每侧 12 次',mode:'reps',reps:12,dur:6,preview:6,
 why:'久坐让臀肌"睡着"、髋前侧紧张，骨盆被向前拉。唤醒臀肌是纠正前倾的关键。',
 how:['双手扶稳桌面或椅背，上身微微前倾，腹部收住','一条腿向后抬起（膝盖微屈），臀部主动发力，停留 1 秒','缓慢放下，换另一侧'],
 avoid:'靠塌腰或后仰来抬腿；幅度不用大；脚落地时不要砸地',
 glow:function(j){return [j.hip[0]-10,j.hip[1]-6];},
 frames:[
  {t:0,cue:'扶稳桌面，收腹',p:D({})},
  {t:.12,cue:'后抬腿：臀肌发力',p:D({legB:[-28,-45],footB:35})},
  {t:.38,cue:'停留 1 秒',p:D({legB:[-28,-45],footB:35})},
  {t:.5,cue:'缓慢放下',p:D({})},
  {t:.62,cue:'换另一侧：臀肌发力',p:D({legF:[-28,-45],footF:35})},
  {t:.88,cue:'停留 1 秒',p:D({legF:[-28,-45],footF:35})},
  {t:1,cue:'缓慢放下',p:D({})}]},

{id:'legraise',tag:'核心',name:'坐姿交替抬腿',view:'side',props:['chair'],
 target:'16 次（左右交替）',mode:'reps',reps:16,dur:4,preview:4,
 why:'在椅子上也能练下腹和髋屈肌的控制，配合收腹改善"小肚子"的外观。',
 how:['坐在椅子前半部，上身略后倾，腹部收紧','一腿屈膝抬起，另一腿向前伸直，双脚都不落地','缓慢交替，腹部始终保持收紧'],
 avoid:'弓背、憋气；腰不舒服就减小幅度或只抬膝',
 glow:function(j){return [j.hip[0]+5,j.hip[1]-8];},
 frames:[
  {t:0,cue:'一腿抬起，一腿前伸',p:lrA},
  {t:.5,cue:'缓慢交替',p:lrB},
  {t:1,cue:'缓慢交替',p:lrA}]},

{id:'scap',tag:'上背',name:'坐姿肩胛后缩（扩胸）',view:'side',props:['chair'],
 target:'12 次 · 每次保持 2 秒',mode:'reps',reps:12,dur:4.5,preview:4.5,
 why:'圆肩驼背会加重头前伸和颈僵。把肩胛骨"收回"能打开胸椎、给颈椎减负。',
 how:['坐直，双臂在体前屈肘','呼气，肩胛骨向脊柱夹紧，手肘向后下方拉，胸口打开','保持 2 秒，缓慢回到起始'],
 avoid:'耸肩；用手臂后甩代替肩胛夹紧；头向前伸',
 glow:function(j){return [j.sh[0]-10,j.sh[1]+8];},
 frames:[
  {t:0,cue:'起始：含胸，手在体前',p:SEAT({torso:9,head:[12,-17],armF:[22,80],armB:[18,76]})},
  {t:.3,cue:'肩胛夹紧，胸口打开',p:SEAT({torso:-4,head:[0,-22],armF:[-38,48],armB:[-34,44]})},
  {t:.75,cue:'保持 2 秒',p:SEAT({torso:-4,head:[0,-22],armF:[-38,48],armB:[-34,44]})},
  {t:1,cue:'缓慢回到起始',p:SEAT({torso:9,head:[12,-17],armF:[22,80],armB:[18,76]})}]},

{id:'angel',tag:'上背',name:'靠墙天使',view:'front',props:['wallbg'],
 target:'10 次',mode:'reps',reps:10,dur:5,preview:5,
 why:'墙面限制腰的代偿，专门训练上背和肩部，让肩膀回到正确位置。',
 how:['背靠墙，臀、上背、后脑勺贴墙，收腹让腰尽量贴墙','双臂贴墙成 W 形，手肘和手背尽量贴墙','缓慢上举成 Y 形，再回到 W，全程不耸肩'],
 avoid:'腰拱起离开墙面；耸肩；脖子前伸',
 glow:function(j){return [j.sh[0],j.sh[1]+6];},
 frames:[
  {t:0,cue:'W 形：手肘贴墙',p:FRONT({armF:[35,178],armB:[-35,-178]})},
  {t:.35,cue:'上举成 Y 形',p:FRONT({armF:[150,152],armB:[-150,-152]})},
  {t:.7,cue:'保持 1 秒',p:FRONT({armF:[150,152],armB:[-150,-152]})},
  {t:1,cue:'缓慢回到 W',p:FRONT({armF:[35,178],armB:[-35,-178]})}]},

{id:'hipflex',tag:'髋部',name:'站姿髋屈肌拉伸',view:'side',props:[],
 target:'每侧 30 秒',mode:'timed',seconds:64,dur:64,preview:10,
 why:'久坐让髂腰肌缩短，直接把骨盆往前拉，是骨盆前倾最常见的推手之一。',
 how:['一脚向后撤一大步，前腿屈膝，后腿伸直','重心前移，臀部收紧，后侧大腿根部前方有拉伸感','保持 30 秒，换另一侧；后脚可用脚尖点地'],
 avoid:'腰部后仰、塌腰；膝盖不适就减小步幅',
 glow:function(j){return [j.hip[0]+9,j.hip[1]-8];},
 frames:[
  {t:0,cue:'站直，手放髋部',p:HIPS({})},
  {t:.04,cue:'后撤步：前腿屈膝，收臀、重心前移',p:lungeA},
  {t:.46,cue:'保持 30 秒',p:lungeA},
  {t:.5,cue:'换另一侧',p:HIPS({})},
  {t:.54,cue:'后撤步：前腿屈膝，收臀、重心前移',p:lungeB},
  {t:.96,cue:'保持 30 秒',p:lungeB},
  {t:1,cue:'回到站直',p:HIPS({})}]},

{id:'wallstand',tag:'体态',name:'靠墙收腹站立',view:'side',props:['wall'],
 target:'60 秒',mode:'timed',seconds:60,dur:60,preview:8,
 why:'用墙面做参照，把骨盆、胸椎、头颈一起"对齐"回中立位，是 1 分钟的体态重置。',
 how:['背靠墙，脚跟离墙约 10 厘米','收腹、卷尾骨，让腰慢慢贴向墙面（只留一掌厚）','后脑勺、肩、臀贴墙，保持 60 秒，自然呼吸'],
 avoid:'憋气、挺胸、仰头；腰不必完全贴死墙面',
 glow:function(j){return [j.hip[0]-10,j.hip[1]-16];},
 frames:[
  {t:0,cue:'臀贴墙，肩和腰离开墙面',p:wallLoose},
  {t:.08,cue:'收腹、卷尾骨，肩和后脑勺依次贴墙',p:wallFlat},
  {t:.92,cue:'保持 60 秒，自然呼吸',p:wallFlat},
  {t:1,cue:'放松',p:wallLoose}]},

{id:'walk',tag:'加分',name:'快走 20 分钟（或 8000 步）',view:'side',props:[],
 target:'每日 1 次',mode:'check',dur:1.2,preview:1.2,
 why:'减少内脏脂肪只能靠整体活动，局部动作无法减脂。',
 how:['午休或下班快走 20 分钟（可拆成 2×10 分钟）','步频略快，微喘但还能说话','把时长记在"今日备注"里'],
 avoid:'饭后立刻快走（先休息 15–20 分钟）',
 glow:null,
 frames:[
  {t:0,cue:'快走：微喘但还能说话',p:mA},
  {t:.5,cue:'快走：微喘但还能说话',p:mB},
  {t:1,cue:'快走：微喘但还能说话',p:mA}]},

{id:'catcow',tag:'上背',name:'坐姿猫牛式（脊柱屈伸）',view:'side',props:['chair'],
 target:'12 次',mode:'reps',reps:12,dur:5,preview:5,
 why:'久坐让整条脊柱僵在一个姿势里。坐姿猫牛式给胸椎和腰椎做一次完整的屈伸，唤醒躯干控制。',
 how:['坐在椅子前半部，双脚平放，双手轻放大腿','吸气：挺胸、沉肩、上背微微后伸','呼气：含胸、拱背、低头（像猫伸懒腰），再回到中立'],
 avoid:'靠前后晃屁股来代偿；幅度以舒适为准，不追求极限',
 glow:function(j){return [j.sh[0]-6,j.sh[1]+14];},
 frames:[
  {t:0,cue:'中立位：坐直',p:SEAT({torso:0,head:[0,-22]})},
  {t:.25,cue:'吸气：挺胸、沉肩',p:SEAT({torso:-7,head:[3,-21],belly:4})},
  {t:.35,cue:'吸气：挺胸、沉肩',p:SEAT({torso:-7,head:[3,-21],belly:4})},
  {t:.65,cue:'呼气：含胸、拱背、低头',p:SEAT({torso:14,head:[14,-16],belly:0})},
  {t:.8,cue:'呼气：含胸、拱背、低头',p:SEAT({torso:14,head:[14,-16],belly:0})},
  {t:1,cue:'回到中立',p:SEAT({torso:0,head:[0,-22]})}]},

{id:'thrext',tag:'上背',name:'坐姿胸椎伸展（手抱头后仰）',view:'side',props:['chair'],
 target:'8 次 · 每次保持 3 秒',mode:'reps',reps:8,dur:6,preview:6,
 why:'胸椎一僵，肩膀和脖子就得代偿。用椅背当支点把上背打开，是改善圆肩驼背最直接的动作。',
 how:['坐直，双手抱住后脑勺，肘部朝前','吸气，上背向后靠过椅背上沿，胸口向上打开','保持 3 秒，呼气缓慢回到坐直；腰不要跟着后仰'],
 avoid:'靠腰后仰或憋气；脖子不要用力后甩；椅背过高就减小幅度',
 glow:function(j){return [j.sh[0]-9,j.sh[1]+8];},
 frames:[
  {t:0,cue:'坐直，双手抱住后脑勺',p:SEAT({torso:4,head:[4,-21],armF:[134,-98],armB:[128,-104]})},
  {t:.3,cue:'上背向后伸展，胸口打开',p:SEAT({torso:-22,head:[0,-22],armF:[167,-79],armB:[161,-85]})},
  {t:.75,cue:'保持 3 秒，不要憋气',p:SEAT({torso:-22,head:[0,-22],armF:[167,-79],armB:[161,-85]})},
  {t:1,cue:'缓慢回到坐直',p:SEAT({torso:4,head:[4,-21],armF:[134,-98],armB:[128,-104]})}]},

{id:'handsback',tag:'上背',name:'站姿背后扣手后伸',view:'side',props:[],
 target:'8 次 · 每次保持 3 秒',mode:'reps',reps:8,dur:6,preview:6,
 why:'把肩膀"拉回"背后的经典动作：一边拉长胸肌，一边唤醒菱形肌和中下斜方肌。',
 how:['站立，双手在背后十指交叉扣住，收腹','吸气，手臂向后上方抬起，胸口打开，肩胛骨向中间靠','保持 3 秒，呼气缓慢放下；全程不耸肩、不仰头'],
 avoid:'靠后仰腰部来抬手；扣不到手就先抓毛巾或衣角；手别抬到疼痛',
 glow:function(j){return [j.sh[0]-8,j.sh[1]+6];},
 frames:[
  {t:0,cue:'双手在背后扣住',p:P({torso:3,head:[2,-21],armF:[-15,-10],armB:[-11,-6]})},
  {t:.35,cue:'手臂向后上方抬起，胸口打开',p:P({torso:-3,head:[0,-22],armF:[-60,-70],armB:[-56,-66]})},
  {t:.75,cue:'保持 3 秒',p:P({torso:-3,head:[0,-22],armF:[-60,-70],armB:[-56,-66]})},
  {t:1,cue:'缓慢放下',p:P({torso:3,head:[2,-21],armF:[-15,-10],armB:[-11,-6]})}]},

{id:'wallchest',tag:'上背',name:'扶墙扩胸（胸肌拉伸）',view:'side',props:['wallR'],
 target:'保持 20 秒 × 2 组',mode:'timed',seconds:52,dur:26,preview:6,
 why:'胸大肌和胸小肌紧张会把肩膀往前拽。扶墙前倾让胸口沉下去，是给胸肌最直接的拉伸。',
 how:['面对墙站立，双手扶墙，与肩同高同宽','一脚向后撤半步，身体前倾，让胸口向下沉','保持 20 秒，感受胸口和肩膀前方被拉开；腰部不要塌'],
 avoid:'塌腰、耸肩、脖子前伸；肘关节不要锁死；肩前侧刺痛就减小幅度',
 glow:function(j){return [j.sh[0]+9,j.sh[1]+10];},
 frames:[
  {t:0,cue:'双手扶墙，与肩同高',p:P({hip:[126,null],torso:3,head:[0,-22],armF:[82,88],armB:[78,84]})},
  {t:.12,cue:'身体前倾，让胸口沉下去',p:P({hip:[110,null],torso:20,head:[-8,-21],tilt:-20,armF:[80,88],armB:[76,84],legF:[12,12],legB:[8,10]})},
  {t:.88,cue:'保持 20 秒',p:P({hip:[110,null],torso:20,head:[-8,-21],tilt:-20,armF:[80,88],armB:[76,84],legF:[12,12],legB:[8,10]})},
  {t:1,cue:'缓慢回到起始',p:P({hip:[126,null],torso:3,head:[0,-22],armF:[82,88],armB:[78,84]})}]},

{id:'extrot',tag:'上背',name:'站姿肩外旋',view:'front',props:[],
 target:'12 次 · 每次保持 2 秒',mode:'reps',reps:12,dur:5,preview:5,
 why:'圆肩的人往往肩内旋肌紧、外旋肌弱。肘贴身体做外旋，直接训练冈下肌和小圆肌。',
 how:['站立或坐直，肘贴身体两侧，掌心相对，手在腹前','呼气，前臂向外打开（像开门），肩胛骨向下沉','保持 2 秒，缓慢回到腹前；肩膀不要耸起'],
 avoid:'耸肩；靠甩手臂代偿；肘离开身体两侧',
 glows:2,
 glow:function(j){return [[j.sh[0]+13,j.sh[1]+3],[j.sh[0]-13,j.sh[1]+3]];},
 frames:[
  {t:0,cue:'肘贴身体，手在腹前',p:FRONT({armF:[7,12],armB:[-7,-12]})},
  {t:.3,cue:'前臂向外打开，肩胛下沉',p:FRONT({armF:[7,88],armB:[-7,-88]})},
  {t:.75,cue:'保持 2 秒',p:FRONT({armF:[7,88],armB:[-7,-88]})},
  {t:1,cue:'缓慢回到腹前',p:FRONT({armF:[7,12],armB:[-7,-12]})}]},

{id:'sideleg',tag:'骨盆',name:'站姿侧抬腿（臀中肌）',view:'front',props:[],
 target:'每侧 12 次',mode:'reps',reps:12,dur:6,preview:6,
 why:'臀中肌无力时骨盆会左右晃、向前倾。侧抬腿训练骨盆的"稳定器"，帮骨盆回到中立位。',
 how:['站立，腹部微收，重心放在支撑腿上','另一条腿向侧方抬起（脚尖朝前，不外翻），臀部外侧发力','停留 1 秒，缓慢放下；上身保持直立，不向对侧歪'],
 avoid:'身体向对侧倾斜来借力；抬腿时塌腰；幅度不用大',
 glows:2,
 glow:function(j){return [[j.hip[0]+11,j.hip[1]-5],[j.hip[0]-11,j.hip[1]-5]];},
 frames:[
  {t:0,cue:'站直，腹部微收',p:FRONT({})},
  {t:.12,cue:'右腿向侧抬起，臀外侧发力',p:FRONT({legF:[40,15]})},
  {t:.38,cue:'停留 1 秒',p:FRONT({legF:[40,15]})},
  {t:.5,cue:'缓慢放下',p:FRONT({})},
  {t:.62,cue:'左腿向侧抬起，臀外侧发力',p:FRONT({legB:[-40,-15]})},
  {t:.88,cue:'停留 1 秒',p:FRONT({legB:[-40,-15]})},
  {t:1,cue:'缓慢放下',p:FRONT({})}]},

{id:'quad',tag:'骨盆',name:'站姿股四头肌拉伸',view:'side',props:['desk'],
 target:'每侧 20 秒',mode:'timed',seconds:50,dur:50,preview:10,
 why:'大腿前侧和髋前侧一起紧张，会把骨盆往前拉。拉伸股四头肌给骨盆"松绑"。',
 how:['一手扶稳桌面，收腹站直','另一侧腿屈膝，脚跟向臀部靠拢，膝盖朝下','保持 20 秒，换另一侧；骨盆保持中立，不要塌腰'],
 avoid:'塌腰或身体前倾；膝盖不适或弹响明显就跳过这个动作',
 glow:function(j){return [j.hip[0]+8,j.hip[1]+12];},
 frames:[
  {t:0,cue:'扶稳桌面，收腹站直',p:D({torso:4})},
  {t:.05,cue:'屈膝，脚跟找臀部',p:D({torso:4,legF:[-8,-115],footF:80})},
  {t:.45,cue:'保持 20 秒',p:D({torso:4,legF:[-8,-115],footF:80})},
  {t:.5,cue:'换另一侧',p:D({torso:4})},
  {t:.55,cue:'屈膝，脚跟找臀部',p:D({torso:4,legB:[-8,-115],footB:80})},
  {t:.95,cue:'保持 20 秒',p:D({torso:4,legB:[-8,-115],footB:80})},
  {t:1,cue:'缓慢放下',p:D({torso:4})}]},

{id:'halfsquat',tag:'骨盆',name:'站姿半蹲（髋铰链）',view:'side',props:[],
 target:'12 次 · 每次保持 2 秒',mode:'reps',reps:12,dur:5,preview:5,
 why:'学会"屁股向后坐"而不是"腰向后仰"，在日常动作里都能守住骨盆中立位。',
 how:['站立，双脚与髋同宽，收腹','屁股向后坐、膝盖微屈，上身前倾但腰背保持平直','臀部发力站起；膝盖朝脚尖方向，不要内扣'],
 avoid:'腰背拱起或塌腰；膝盖内扣；蹲太深导致大腿前侧代偿',
 glow:function(j){return [j.hip[0]-10,j.hip[1]-4];},
 frames:[
  {t:0,cue:'站直，收腹',p:P({})},
  {t:.3,cue:'屁股向后坐，上身前倾',p:P({hip:[92,null],torso:40,head:[-14,-17],tilt:-40,legF:[40,-10],legB:[38,-12],armF:[55,80],armB:[50,76]})},
  {t:.6,cue:'保持 2 秒，臀部发力',p:P({hip:[92,null],torso:40,head:[-14,-17],tilt:-40,legF:[40,-10],legB:[38,-12],armF:[55,80],armB:[50,76]})},
  {t:1,cue:'臀部发力站起',p:P({})}]},

{id:'splitsquat',tag:'骨盆',name:'原地分腿蹲',view:'side',props:[],
 target:'每侧 8 次',mode:'reps',reps:8,dur:8,preview:8,
 why:'在拉伸髋前侧的同时强化臀腿，把"骨盆前倾 + 髋前侧紧"这个组合一起改善。',
 how:['一脚向前、一脚向后站成弓步，手放髋部，收腹','重心垂直下沉，前腿屈膝，后腿膝盖向下接近地面','前腿臀部发力站起；上身保持直立，不要前倾或后仰'],
 avoid:'膝盖内扣；后脚跟落地（后脚用脚尖点地）；腰塌或后仰',
 glow:function(j){return [j.hip[0]-8,j.hip[1]+2];},
 frames:[
  {t:0,cue:'站直，手放髋部',p:HIPS({})},
  {t:.2,cue:'弓步下沉：前腿屈膝，后膝向下',p:HIPS({hip:[112,null],legF:[60,-10],legB:[-5,-60],footB:18})},
  {t:.4,cue:'保持 1 秒，前腿臀部发力',p:HIPS({hip:[112,null],legF:[60,-10],legB:[-5,-60],footB:18})},
  {t:.5,cue:'站起，换另一侧',p:HIPS({})},
  {t:.7,cue:'弓步下沉：前腿屈膝，后膝向下',p:HIPS({hip:[112,null],legB:[60,-10],legF:[-5,-60],footF:18})},
  {t:.9,cue:'保持 1 秒，前腿臀部发力',p:HIPS({hip:[112,null],legB:[60,-10],legF:[-5,-60],footF:18})},
  {t:1,cue:'站起',p:HIPS({})}]}
];

var SLOTS=[
 {id:'am',group:'base',title:'上午 · 到岗后（约 3 分钟）',desc:'先唤醒颈椎和骨盆，再进入工作',items:['chin','neckside','tiltseat']},
 {id:'hourly',group:'base',title:'每小时起身（1 分钟）',desc:'久坐每 45–60 分钟起身一次，这一条对腰和代谢最关键',items:['march','calf']},
 {id:'noon',group:'base',title:'午饭后（约 4 分钟）',desc:'激活臀肌和核心，改善骨盆前倾',items:['tiltstand','legback','legraise']},
 {id:'pm',group:'base',title:'下班前（约 4 分钟）',desc:'打开胸椎、拉伸髋屈肌、让腰回到中立位',items:['scap','angel','hipflex','wallstand']},
 {id:'plusA',group:'plus',title:'加强 A · 圆肩驼背（约 5 分钟）',desc:'打开胸椎、拉长胸肌、唤醒上背；基础组做完后加练，或和 B 组隔天轮换',items:['catcow','thrext','handsback','wallchest','extrot']},
 {id:'plusB',group:'plus',title:'加强 B · 骨盆前倾（约 5 分钟）',desc:'松解髋前侧与大腿前侧、强化臀肌；动作宁慢勿快、宁少勿猛',items:['sideleg','quad','halfsquat','splitsquat']},
 {id:'extra',group:'base',title:'每日加分项',desc:'有氧活动帮助减少内脏脂肪',items:['walk']}
];
var byId={},ITEMS=[],PLUS=[];
EX.forEach(function(e){byId[e.id]=e;});
SLOTS.forEach(function(s){s.items.forEach(function(id){(s.group==='plus'?PLUS:ITEMS).push(id);});});

/* ============ 绘制 ============ */
function mk(tag,attrs,parent){var e=document.createElementNS(NS,tag);for(var k in attrs){var v=attrs[k];if((k==='stroke'||k==='fill')&&typeof v==='string'&&v.indexOf('var(')===0)e.style.setProperty(k,v);else e.setAttribute(k,v);}parent.appendChild(e);return e;}
function lineEl(parent,color,w){return mk('line',{stroke:color,'stroke-width':w,'stroke-linecap':'round'},parent);}
function buildFigure(svg,ex){
  svg.setAttribute('viewBox','0 0 240 240');
  while(svg.firstChild)svg.removeChild(svg.firstChild);
  var front=(ex.view==='front'), far=(front?NEAR:FAR);
  if(ex.props.indexOf('wallbg')>=0)mk('rect',{x:56,y:30,width:128,height:184,rx:6,fill:'var(--fig-wall)',stroke:'var(--fig-line)'},svg);
  mk('line',{x1:20,y1:FLOOR,x2:220,y2:FLOOR,stroke:'var(--fig-line)','stroke-width':2},svg);
  if(ex.props.indexOf('chair')>=0)mk('path',{d:'M80 124 L78 182 L138 182 M86 182 L86 214 M134 182 L134 214',fill:'none',stroke:PROP,'stroke-width':5,'stroke-linecap':'round','stroke-linejoin':'round'},svg);
  if(ex.props.indexOf('wall')>=0)mk('line',{x1:84,y1:26,x2:84,y2:FLOOR,stroke:PROP,'stroke-width':6,'stroke-linecap':'round'},svg);
  if(ex.props.indexOf('wallR')>=0)mk('line',{x1:181,y1:26,x2:181,y2:FLOOR,stroke:PROP,'stroke-width':6,'stroke-linecap':'round'},svg);
  if(ex.props.indexOf('desk')>=0)mk('path',{d:'M142 116 L212 116 M148 116 L148 214 M206 116 L206 214',fill:'none',stroke:PROP,'stroke-width':5,'stroke-linecap':'round'},svg);
  var gFar=mk('g',{},svg),gBody=mk('g',{},svg),gNear=mk('g',{},svg),gAcc=mk('g',{},svg);
  var f={};
  f.legB=[lineEl(gFar,far,13),lineEl(gFar,far,13),lineEl(gFar,far,7)];
  f.armB=[lineEl(gFar,far,11),lineEl(gFar,far,10)];
  f.handB=mk('circle',{r:5.5,fill:far},gFar);
  f.torso=lineEl(gBody,NEAR,22);
  f.neck=lineEl(gBody,NEAR,10);
  f.head=mk('circle',{r:13,fill:NEAR},gBody);
  f.nose=null;f.eyeL=null;f.eyeR=null;
  if(front){f.eyeL=mk('circle',{r:2.2,fill:'var(--fig-eye)'},gBody);f.eyeR=mk('circle',{r:2.2,fill:'var(--fig-eye)'},gBody);}
  else{f.nose=lineEl(gBody,NEAR,5);}
  f.legF=[lineEl(gNear,NEAR,13),lineEl(gNear,NEAR,13),lineEl(gNear,NEAR,7)];
  f.armF=[lineEl(gNear,NEAR,11),lineEl(gNear,NEAR,10)];
  f.handF=mk('circle',{r:5.5,fill:NEAR},gNear);
  f.belt=lineEl(gAcc,ACC,5);
  f.belly=front?null:mk('path',{fill:'none',stroke:ACC,'stroke-width':4,'stroke-linecap':'round'},gAcc);
  f.glows=[];
  if(ex.glow){for(var gi=0;gi<(ex.glows||1);gi++)f.glows.push(mk('circle',{r:10,fill:ACC,opacity:.3},gAcc));}
  return f;
}
function setL(e,a,b){e.setAttribute('x1',a[0].toFixed(1));e.setAttribute('y1',a[1].toFixed(1));e.setAttribute('x2',b[0].toFixed(1));e.setAttribute('y2',b[1].toFixed(1));}
function setC(e,c){e.setAttribute('cx',c[0].toFixed(1));e.setAttribute('cy',c[1].toFixed(1));}
function toe(a,d){return [a[0]+13*Math.cos(rad(d)),a[1]+13*Math.sin(rad(d))];}
function drawFig(f,ex,p,time){
  var j=joints(p),br=Math.sin(time*1.6);
  setL(f.legB[0],j.hip,j.legB[0]);setL(f.legB[1],j.legB[0],j.legB[1]);setL(f.legB[2],j.legB[1],toe(j.legB[1],p.footB));
  setL(f.armB[0],j.sh,j.armB[0]);setL(f.armB[1],j.armB[0],j.armB[1]);setC(f.handB,j.armB[1]);
  setL(f.torso,j.hip,j.sh);setL(f.neck,j.sh,j.head);setC(f.head,j.head);
  var a=rad(p.torso+(p.tilt||0)),ca=Math.cos(a),sa=Math.sin(a);
  if(f.nose)setL(f.nose,[j.head[0]+9*ca,j.head[1]+9*sa],[j.head[0]+17*ca,j.head[1]+17*sa]);
  if(f.eyeL){setC(f.eyeL,[j.head[0]+(-4.5*ca-(-1.5)*sa),j.head[1]+(-4.5*sa+(-1.5)*ca)]);setC(f.eyeR,[j.head[0]+(4.5*ca-(-1.5)*sa),j.head[1]+(4.5*sa+(-1.5)*ca)]);}
  setL(f.legF[0],j.hip,j.legF[0]);setL(f.legF[1],j.legF[0],j.legF[1]);setL(f.legF[2],j.legF[1],toe(j.legF[1],p.footF));
  setL(f.armF[0],j.sh,j.armF[0]);setL(f.armF[1],j.armF[0],j.armF[1]);setC(f.handF,j.armF[1]);
  var pr=rad(p.pelvis),bx=Math.cos(pr)*11,by=Math.sin(pr)*11;
  setL(f.belt,[j.hip[0]-bx,j.hip[1]-by],[j.hip[0]+bx,j.hip[1]+by]);
  if(f.belly){
    var dx=j.sh[0]-j.hip[0],dy=j.sh[1]-j.hip[1],nx=-dy/52,ny=dx/52,bl=(p.belly||0)+0.8*br;
    var A=[j.hip[0]+.22*dx+nx*11.5,j.hip[1]+.22*dy+ny*11.5],B=[j.hip[0]+.72*dx+nx*11.5,j.hip[1]+.72*dy+ny*11.5],C=[j.hip[0]+.45*dx+nx*(11.5+bl*1.7),j.hip[1]+.45*dy+ny*(11.5+bl*1.7)];
    f.belly.setAttribute('d','M'+A[0].toFixed(1)+' '+A[1].toFixed(1)+' Q'+C[0].toFixed(1)+' '+C[1].toFixed(1)+' '+B[0].toFixed(1)+' '+B[1].toFixed(1));
  }
  if(f.glows.length){var g=ex.glow(j);if(typeof g[0]==='number')g=[g];var gr=(10+1.5*Math.sin(time*3)).toFixed(1);for(var gi=0;gi<f.glows.length;gi++){setC(f.glows[gi],g[gi]||g[0]);f.glows[gi].setAttribute('r',gr);}}
}


export { GOAL, WD, key, joints, poseAt, EX, SLOTS, byId, ITEMS, PLUS, buildFigure, drawFig };
