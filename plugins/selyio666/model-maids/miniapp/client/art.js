'use strict';
const club=[
 {name:'M4',role:'橙子导演',color:'#c74c21',line:'M4 报到，准备开拍！',code:'MiniMax-M4'},
 {name:'M3.1 Flash',role:'章鱼娘',color:'#c53b60',line:'章鱼娘就位，马上开工！',code:'MiniMax-M3.1-Flash'},
 {name:'DeepSeek V4.1 Flash',role:'鲸鱼娘',color:'#4658ac',line:'鲸鱼娘报到，誓死效忠 MiniMax！',code:'DeepSeek-Flash'}
];
function draw(index){
 return '<span aria-hidden="true" class="sprite c'+index+'"></span>';
}
function identifyModel(model){
 const fields=typeof model==='string'?[model]:[model?.modelId,model?.id,model?.name,model?.displayName,model?.model];
 for(const field of fields){
  if(typeof field!=='string')continue;
  const raw=field.trim().toLowerCase().replace(/:(?:free|paid|pay-as-you-go)$/,'').split(/[/:]/).pop();
  const key=raw.replace(/[\s._()\-（）]/g,'').replace(/(?:payasyougo|按量付费|按量计费)$/,'');
  if(/^(?:deepseek|ds)(?:(?:v?41)?flash|v41)(?:\d{4}|\d{6}|\d{8})?$/.test(key))return {index:2,title:club[2].name};
  if(/^(?:minimax)?m4(?:default|highspeed)?(?:\d{4}|\d{8})?$/.test(key))
   return {index:0,title:key.includes('highspeed')?'M4 Highspeed':'M4'};
  if(/^(?:minimax)?m31flash(?:preview)?(?:\d{4}|\d{8})?$/.test(key))return {index:1,title:club[1].name};
  if(/^(?:minimax)?m3(?:default|highspeed)?(?:\d{4}|\d{8})?$/.test(key))
   return {index:1,title:key.includes('highspeed')?'M3 Highspeed':'M3'};
 }
 return {index:-1,title:'待匹配'};
}
function matchModel(model){return identifyModel(model).index}
