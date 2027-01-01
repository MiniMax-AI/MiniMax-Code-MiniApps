import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { fixtureDir, FFMPEG_SKIP } from './helpers.mjs';
import { run, tool } from '../miniapp/node/adapters/audit.mjs';
import { measurePreview } from '../miniapp/node/adapters/audit-soundcraft.mjs';
import speech from '../miniapp/node/vendor/fablecut/transcribe.js';
import clientSpeech from '../miniapp/client/transcribe.js';
import edit from '../miniapp/node/vendor/fablecut/edit-ops.js';

const dataDir = fixtureDir('audit');
const file = path.join(dataDir,'fixture.mkv');
const media = { id:'m', src:'fixture.mkv', duration:2 };
const clip = { id:'v', track:'V1', kind:'video', mediaId:'m', start:2, duration:2, in:0, props:{} };
const env = { projectId:'test', dataDir, assertCurrent() {}, mediaFile:src => src === media.src ? file : null,
  resolvePreview:id => ({ path:id === 'short' ? file : id, from:id === 'short' ? 1 : 2, to:4, revision:4,mode:id.endsWith('wav') ? 'audio' : 'video' }),
  doc:{ revision:4,width:320,height:180,media:[media],clips:[clip] }, captionTracks:() => ['V2'],
  transcript:() => ({words:[['price',0,.2],['35',.6,.8],['later',1.7,1.9]]}) };
const skip = FFMPEG_SKIP || (spawnSync('ffprobe',['-version']).status !== 0 && 'ffprobe required');

test('timeline checks broken references, cycles, bounds and disabled tracks without mutating the document', async () => {
  assert.equal(tool.name,'cutline_audit');
  const nested = { ...clip, kind:'comp',compId:'nested' };
  const doc = { ...env.doc, disabledTracks:['A1'],comps:[{ id:'nested',duration:1,clips:[{...nested,start:0}] }],
    clips:[nested,{...clip,id:'bad',mediaId:'gone'}, {...clip,id:'off',mediaId:'gone',track:'A1'},
      {...clip,id:'caption',kind:'text',track:'V2',props:{text:'outside',x:180,wordTimes:[[0,3]]}}] };
  const before = structuredClone(doc);
  const { structured:r } = await run({}, {...env,doc});
  assert.deepEqual(doc,before);
  for (const code of ['composition_cycle','composition_overrun','missing_media','caption_bounds_estimate','caption_word_outside']) assert.ok(r.findings.some(f => f.code === code),code);
  assert.equal(r.findings.filter(f => f.code === 'missing_media').length,1);
  assert.equal(r.audio.mix,null);
  assert.ok(r.notes.some(n => n.includes('No usable cached speech')));
});

test('rejects escaping preview paths, invalid ranges, cancellation and stale revisions',async () => {
  for (const previewJob of ['../outside.mov','https://example.com/clip.mp4','bad.txt']) await assert.rejects(run({previewJob},env),/inside dataDir/);
  await assert.rejects(run({previewJob:'old'},{...env,resolvePreview:() => ({...env.resolvePreview(file),revision:3})}),/current/);
  await assert.rejects(run({previewJob:file,from:1},env),/range/);
  await assert.rejects(run({previewPath:file},env),/previewJob/);
  await assert.rejects(run({from:3,to:2},env),/range/);
  await assert.rejects(run({}, {...env,signal:AbortSignal.abort()}),/abort/i);
  await assert.rejects(run({}, {...env,assertCurrent(){ throw new Error('stale'); }}),/stale/);
});

test('legacy subtitle reveals unique title 11 frames early without ASR, ambiguous or simultaneous numbers ignored', async () => {
  const cue = { id:'old',kind:'text',track:'V2',start:1,duration:2,props:{text:'只要７９元'} };
  const title = { id:'big',kind:'text',track:'V3',start:1.44,duration:1,props:{text:'79',fontSize:120} };
  async function leads(...clips) {
    const {structured:r} = await run({}, {...env,doc:{...env.doc,clips,fps:25},transcript:()=>null});
    return r.findings.filter(f => f.code === 'early_number_title');
  }
  assert.deepEqual(await leads(cue,title),[{code:'early_number_title',clip:'old',title:'big',token:'79',at:1,titleAt:1.44,deltaSeconds:.44,deltaFrames:11}]);
  assert.deepEqual(await leads(cue,title,{...title,id:'duplicate',start:1}),[]);
  assert.deepEqual(await leads(cue,title,{...cue,id:'duplicate'}),[]);
  assert.deepEqual(await leads(cue,{...title,start:1}),[]);
  assert.deepEqual(await leads({...cue,props:{text:'179元'}},title),[]);
});

test('real preview and source decodes measure cadence, stereo PCM, pitch changes and speech coverage', { skip }, async () => {
  const fixture = spawnSync('ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','color=black:s=160x90:r=10:d=1[blk];color=white:s=160x90:r=10:d=1[w];[blk][w]concat=n=2:v=1:a=0',
    '-f','lavfi','-i','aevalsrc=0.4*sin(2*PI*if(lt(t\\,1)\\,160\\,320)*t)|0:s=16000:d=2','-c:v','ffv1','-c:a','pcm_s16le',file]);
  assert.equal(fixture.status,0,String(fixture.stderr));
  const caption = {...clip,kind:'text',id:'caption',track:'V2',duration:1,props:{text:'price 35',caption:true}};
  const second = {...clip,kind:'audio',id:'a',track:'A1',props:{volume:.5}};
  const context = {...env,doc:{...env.doc,clips:[clip,caption,second]},transcript:()=>env.transcript()};
  const {structured:r} = await run({previewJob:file},context);
  assert.deepEqual([r.from,r.to],[2,4]);
  assert.equal(r.basis,'preview');
  assert.equal(r.video.length,1,JSON.stringify(r));
  const v = r.video[0];
  assert.equal(v.frames,20);
  assert.equal(v.duplicates,18);
  assert.equal(v.updatesPerSecond,1);
  assert.deepEqual(v.black,[[2,3]]);
  assert.deepEqual(v.freezes,[[2,3],[3,4]]);
  assert.deepEqual(v.intervals.map(b => b.motion),['static','cut_only']);
  assert.deepEqual(v.intervals.map(b => b.updatesPerSecond),[1,1]);
  assert.equal(v.sceneChanges[0].at,3);
  assert.deepEqual(r.audio.renderedLoudness.shortTermLUFS,[]);
  assert.equal(r.audio.mix.basis,'resampled_pcm_estimate');
  assert.ok(r.findings.some(f => f.code === 'early_number'));
  assert.equal(r.alignment.uncovered,2);
  const mapped = await run({from:2,to:4}, { ...context,
    doc: { ...context.doc, clips:[clip, {...caption,props:{caption:true,text:'稍后'}} ,second] },
    annotations:[{ id:'link', role:'spoken', scope:'caption', target:'caption', text:'later', tags:['voice:a'] },
      { id:'unbound', role:'spoken', scope:'caption', target:'caption', text:'later' }] });
  assert.deepEqual(mapped.structured.alignment.links.map(l=>l.match), ['unique','ambiguous']);
  assert.equal(mapped.structured.findings.find(f=>f.code==='spoken_caption_offset').startDelta,-1.7);
  assert.equal(r.audio.tracks.length,2,JSON.stringify(r));
  const mix = r.audio.mix;
  assert.ok(mix.integratedLUFS < -8 && mix.integratedLUFS > -20);
  assert.ok(Math.abs(mix.peakDbFS+8)<.1);
  assert.equal(mix.channelRmsDbFS[1],null);
  assert.ok(mix.flags.includes('channel_imbalance'));
  assert.ok(r.audio.maskingCandidates.length > 0);
  const {structured:short} = await run({from:2,previewJob:'short'},context);
  assert.equal(short.audio.mix.seconds,1);
  assert.ok(short.findings.some(f => f.code === 'short_media'));
  assert.ok(mix.changes.some(c => c.type === 'pitch' && c.at === 3));
  const {structured:s} = await run({from:2,to:4},context);
  assert.equal(s.basis,'source_estimate');
  assert.ok(Math.abs(s.audio.mix.peakDbFS+4.45)<.1);
  const {structured:part} = await run({from:3,to:4,previewJob:'fixture.mkv'},context);
  assert.equal(part.video[0].blackFrames,0);
  assert.equal(part.video[0].frames,10);
  assert.equal(part.audio.mix.medianPitchHz,320);
  const convert = spawnSync('ffmpeg',['-v','error','-y','-i',file,'-c:v','mpeg4','-c:a','aac',path.join(dataDir,'preview.mp4'),'-vn',path.join(dataDir,'preview.wav')]);
  assert.equal(convert.status,0,String(convert.stderr));
  for (const previewPath of ['preview.mp4','preview.wav']) {
    const {structured:preview} = await run({previewJob:previewPath},env);
    assert.ok(preview.audio.mix,JSON.stringify(preview.findings));
    assert.equal(preview.video.length,previewPath.endsWith('mp4') ? 1 : 0);
    assert.ok(!preview.findings.some(f => f.code === 'missing_video'));
  }
});

test('mixed levels, nested lane routing, timed caption numbers and skipped coverage', {skip}, async () => {
  const target = path.join(dataDir,'levels.wav');
  const made = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=240:sample_rate=16000:duration=2',target]);
  assert.equal(made.status,0,String(made.stderr));
  const speech = {...clip,kind:'audio',track:'A1',start:0};
  const other = {...speech,track:'A2',id:'other'};
  const nested = {...speech,kind:'comp',track:'V1',id:'nested',compId:'inner'};
  const tracks = [{id:'A1',kind:'audio'},{id:'A2',kind:'audio',gain:-60},{id:'V1',kind:'video'}];
  const doc = {...env.doc,fps:25,clips:[speech,other,nested],tracks,comps:[{id:'inner',duration:2,clips:[other]}]};
  const ctx = {...env,mediaFile:()=>target,doc};
  const audit = async extra => (await run({}, {...ctx,doc:{...doc,...extra}})).structured;
  const base = await audit({clips:[speech]});
  const muted = await audit({});
  assert.equal(muted.audio.mix.peakDbFS,base.audio.mix.peakDbFS);
  assert.deepEqual(muted.audio.maskingCandidates,[]);
  assert.equal(muted.alignment.words,3);
  assert.deepEqual(muted.coverage.attempted,['v']);
  const bus = {tracks:[{...tracks[0],out:'B1',gain:-3},...tracks.slice(1)],buses:[{id:'B1',gain:-3}],master:{gain:-3}};
  const quieter = await audit({...bus,clips:[{...speech,props:{gain:-3,duck:-3}}]});
  assert.ok(Math.abs(quieter.audio.mix.peakDbFS-base.audio.mix.peakDbFS+15)<.02);
  for (const patch of [{...bus,buses:[{id:'B1',mute:true}]},{master:{gain:-60}},{clips:[{...speech,props:{gain:-60}}]}]) {
    const r = await audit(patch);
    assert.equal(r.audio.mix,null);
    assert.equal(r.alignment.words,0);
  }
  const cue = {id:'cue',track:'V2',kind:'text',start:0,duration:1,props:{text:'price 35',wordTimes:[[0,.2],[.6,.8]]}};
  const title = {...cue,id:'big',track:'V3',start:.6,props:{text:'35'}};
  for (const textAnim of ['word-appear','word-pop','word-slide','highlight','karaoke']) {
    const result = await audit({clips:[speech,title,{...cue,props:{...cue.props,textAnim}}]});
    const codes = result.findings.map(f=>f.code).filter(c=>c.startsWith('early_number')).sort();
    assert.deepEqual(codes,textAnim.startsWith('word-') ? [] : ['early_number','early_number_title']);
  }
  const clips = [{...speech,id:'missing',mediaId:'none'},{...speech,id:'ramp',keyframes:{speed:[{t:0,v:1}]}}];
  const source = await audit({clips});
  assert.deepEqual(source.coverage.skipped,['missing','ramp']);
  assert.ok(source.coverage.partialMix);
  const preview = await run({previewJob:'job'}, {...ctx,doc:{...doc,clips},resolvePreview:()=>({path:target,from:0,to:2,revision:4,mode:'audio'})});
  assert.equal(preview.structured.coverage.sourceComplete,false);
  assert.equal(preview.structured.coverage.previewComplete,true);
});

test('carry-over captions, typewriter reveal timing and incomplete PCM coverage', {skip}, async () => {
  const target = path.join(dataDir,'boundary.wav');
  const made = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=220:sample_rate=16000:duration=2',target]);
  assert.equal(made.status,0,String(made.stderr));
  const voice = {...clip,kind:'audio',track:'A1',start:0};
  const cue = {id:'cue',track:'V2',kind:'text',start:0,duration:1,props:{text:'price 35'}};
  const title = {...cue,id:'title',track:'V3',start:.6,props:{text:'35'}};
  const audit = async (clips,args={}) => (await run(args,{...env,doc:{...env.doc,fps:25,clips},mediaFile:()=>target,
    transcript:()=>({words:[['price',0,.2],['35',.6,.8]]})})).structured;
  const crossing = [voice,cue].map(c=>({...c,start:59.5}));
  const first = await audit(crossing), second = await audit(crossing,first.next);
  assert.equal(second.from,60);
  assert.deepEqual([first.alignment.words,second.alignment.words],[1,1]);
  assert.ok(!second.findings.some(f=>f.code==='caption_offset'));
  for (const textAnim of ['typewriter','unknown']) {
    const typed = {...cue,props:{...cue.props,textAnim,wordRate:.4}};
    const result = await audit([voice,typed,title]);
    assert.ok(!result.findings.some(f=>f.code.startsWith('early_number')));
  }
  const early = await audit([voice,{...cue,duration:1.5,props:{...cue.props,textAnim:'typewriter',wordRate:.4}},{...title,start:1.1}]);
  assert.equal(early.findings.find(f=>f.code==='early_number_title').at,.7);
  for (const [start,code] of [[0,'short_audio'],[3,'empty_pcm']]) {
    const r = await audit([{...voice,in:start,duration:4}]);
    assert.ok(r.findings.some(f=>f.code===code),JSON.stringify(r.findings));
    assert.equal(r.coverage.sourceComplete,false);
    assert.equal(r.coverage.partialMix,true);
  }
});

test('range and input paging include later clips, unique transcripts and reused sources exactly once', {skip}, async () => {
  const target = path.join(dataDir,'paged.wav');
  const made = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=240:sample_rate=16000:duration=1',target]);
  assert.equal(made.status,0,String(made.stderr));
  const media = Array.from({length:65},(_,i)=>({id:String(i),src:`file${i}`}));
  const earlier = Array.from({length:5000},(_,i)=>({...clip,id:`early${i}`,kind:'shape',start:0,duration:1}));
  const sources = [...media,media[0]].map((m,i)=>({...clip,id:`voice${i}`,kind:'audio',track:'A1',mediaId:m.id,duration:1}));
  const ctx = {...env,doc:{...env.doc,media,clips:[...earlier,...sources]},mediaFile:()=>target,transcript:()=>({words:[['ok',0,.4]]})};
  const perPage = [];
  let args = {from:2};
  do {
    const {structured:r} = await run(args,ctx);
    assert.ok(r.coverage.timelineComplete);
    perPage.push(r.alignment.words);
    args = r.next;
  } while (args);
  assert.deepEqual(perPage,[24,24,18]);
});

test('short repeated runs cannot hide a later long freeze after speed mapping', {skip}, async () => {
  const target = path.join(dataDir,'holds.mkv');
  const made = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=s=160x90:r=12:d=2,fps=24,tpad=stop_mode=clone:stop_duration=1','-c:v','ffv1',target]);
  assert.equal(made.status,0,String(made.stderr));
  const {structured:r} = await run({}, {...env,mediaFile:()=>target,doc:{...env.doc,clips:[{...clip,start:0,duration:1.5,props:{speed:2}}]}});
  assert.ok(r.video[0].duplicates > 40);
  assert.equal(r.video[0].freezes.length,1);
  assert.ok(r.video[0].freezes[0][0] > .9);
});

test('native EBU true peak survives a frequency above the PCM downsample cutoff and motion updates are timed', {skip}, async () => {
  const target = path.join(dataDir,'native.mkv');
  const fixture = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=size=160x90:rate=12:duration=4',
    '-f','lavfi','-i','aevalsrc=0.8*sin(2*PI*12000*t+PI/4):s=48000:d=4','-c:v','ffv1','-c:a','pcm_s16le',target]);
  assert.equal(fixture.status,0,String(fixture.stderr));
  const ctx = {...env,doc:{ ...env.doc,clips:[{...clip,kind:'shape',duration:4}] },resolvePreview:()=>({...env.resolvePreview(target),to:6})};
  const {structured:r} = await run({previewJob:'native'},ctx);
  const ebu = r.audio.renderedLoudness;
  assert.equal(ebu.sampleRate,48000);
  assert.ok(ebu.truePeakDbTP > -3 && ebu.truePeakDbTP < 0, JSON.stringify(ebu));
  assert.ok(ebu.maxShortTermLUFS > -10);
  assert.deepEqual(ebu.shortTermLUFS.map(p=>p.at),[5,6]);
  assert.ok(r.audio.mix.rmsDbFS < -35);
  const meter = r.audio.soundcraftLoudness;
  assert.equal(meter.seconds,4);
  assert.equal(meter.sampleRate,48000);
  assert.ok(Number.isFinite(meter.integratedLUFS) && meter.integratedLUFS > -10,JSON.stringify(meter));
  assert.ok(Number.isFinite(meter.shortTermLUFS) && meter.shortTermLUFS > -10);
  assert.ok(meter.truePeakDbTP > -7 && meter.truePeakDbTP < 0);
  assert.ok(r.video[0].intervals.every(b => b.motion === 'moving' && b.updatesPerSecond >= 10));
  assert.equal(r.next,null);
});

test('SoundCraft reads the final partial block, reports null for silence and uses the last 3 seconds', async () => {
  const pcm = new Float32Array(48000 * 4 * 2);
  const silent = await measurePreview(Buffer.from(pcm.buffer));
  assert.deepEqual([silent.integratedLUFS,silent.shortTermLUFS,silent.truePeakDbTP],[null,null,null]);
  for (let i=0; i<pcm.length/2; i++) pcm[2*i+1] = (i < 48000 ? .5 : .05) * Math.sin(2*Math.PI*1000*i/48000);
  const measured = await measurePreview(Buffer.from(pcm.buffer));
  assert.ok(Math.abs(measured.integratedLUFS + 10) < 2,JSON.stringify(measured));
  assert.ok(Math.abs(measured.shortTermLUFS + 29) < .2);
  const tail = new Float32Array(129*2);
  tail[257] = .5;
  const short = await measurePreview(Buffer.from(tail.buffer));
  assert.equal(short.seconds,129/48000);
  assert.equal(short.integratedLUFS,null);
  assert.equal(short.shortTermLUFS,null);
  assert.ok(Math.abs(short.truePeakDbTP + 6) < .1);
});

test('a SoundCraft failure leaves the native preview and mix available and can be retried', {skip}, async t => {
  const target = path.join(dataDir,'retry.wav');
  const made = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1',target]);
  assert.equal(made.status,0,String(made.stderr));
  const ctx = {...env,doc:{...env.doc,clips:[{...clip,kind:'shape'}]}};
  const mock = t.mock.method(WebAssembly,'instantiate',() => { throw new Error('private path'); });
  const {structured:r,text} = await run({previewJob:target},ctx);
  mock.mock.restore();
  assert.equal(r.audio.soundcraftLoudness.error,'soundcraft_measurement_failed');
  assert.ok(r.findings.some(f=>f.code==='soundcraft_loudness_unavailable'));
  assert.ok(!text.includes('private path'));
  assert.ok(r.audio.mix && r.audio.renderedLoudness);
  const {structured:retry} = await run({previewJob:target},ctx);
  assert.equal(retry.audio.soundcraftLoudness.seconds,1);
  assert.equal(retry.audio.soundcraftLoudness.shortTermLUFS,null);
  assert.deepEqual(retry.audio.renderedLoudness,r.audio.renderedLoudness);
});

test('invalid managed media stays unmeasured, cancellation stops decoding and paths stay private', {skip}, async () => {
  const broken = path.join(dataDir,'invalid.mp4');
  writeFileSync(broken,'not a video');
  const ctx = {...env,mediaFile:()=>broken};
  const controller = new AbortController();
  const pending = run({}, {...ctx,signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,/abort/i);
  const {structured:r,text} = await run({},ctx);
  assert.deepEqual(r.coverage.failed,['v']);
  assert.equal(r.audio.mix,null);
  assert.ok(!text.includes('invalid.mp4'));
  assert.ok(r.findings.some(f => f.code === 'analysis_unavailable'));
  const bad = await run({}, {...ctx,doc:{...ctx.doc,clips:[{...clip,in:'invalid'}]}});
  assert.equal(bad.structured.findings[0].code,'invalid_clip_time');
  await assert.rejects(run({cursor:'garbage'},ctx),/cursor/);
});

test('client and server transcript times follow the editor speed limits', () => {
  for (const speed of [-2,0,.01,.1,2,8,20]) {
    const c = {...clip,props:{speed}};
    const words = [['word',edit.mediaTimeAt(c,2.5),edit.mediaTimeAt(c,3)]];
    for (const api of [speech,clientSpeech]) assert.deepEqual(api.clipWords(c,words).map(w=>[w.s,w.e]),[[2.5,3]]);
  }
});

test('timed out input is neither charged nor advanced', {skip}, async t => {
  const target = path.join(dataDir,'timeout.wav');
  writeFileSync(target,'invalid');
  const controller = new AbortController();
  t.mock.method(AbortSignal,'timeout',() => controller.signal);
  queueMicrotask(() => controller.abort());
  const {structured:r} = await run({}, {...env,mediaFile:()=>target});
  assert.deepEqual(r.coverage.attempted,[]);
  assert.equal(r.coverage.sourceSeconds,0);
  assert.equal(JSON.parse(r.next.cursor).at(-1),0);
});

test('structural findings belong to one window and leave room for media on dense preview pages', {skip}, async () => {
  const target = path.join(dataDir,'dense.wav');
  const made = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','anullsrc=r=16000:cl=mono:d=1',target]);
  assert.equal(made.status,0,String(made.stderr));
  const voices = Array.from({length:24},(_,i)=>({...clip,id:`voice${i}`,kind:'audio',track:'A1',start:0,duration:.25,props:{speed:8}}));
  const broken = Array.from({length:110},(_,i)=>({...clip,id:`missing${i}`,mediaId:'absent',start:0}));
  const clips = [...voices,...broken,{...broken[0],id:'later',start:8}];
  const ctx = {...env,doc:{...env.doc,clips},mediaFile:()=>target,resolvePreview:()=>({path:target,from:0,to:10,revision:4,mode:'audio'})};
  const {structured:a} = await run({previewJob:'dense'},ctx);
  assert.equal(a.mediaTo,7);
  assert.equal(a.findings.length,100);
  assert.ok(a.findings.some(f=>f.code==='short_media'));
  assert.ok(!a.coverage.skipped.includes('later'));
  const {structured:b} = await run(a.next,ctx);
  assert.equal(b.basis,'source_estimate');
  assert.equal(b.coverage.previewComplete,null);
  assert.ok(b.findings.some(f=>f.code==='short_media'));
  assert.ok(!b.findings.some(f=>['missing_media','track_overlap','picture_gap'].includes(f.code)));
  const {structured:c} = await run(b.next,ctx);
  assert.equal(c.basis,'preview');
  assert.ok(c.findings.some(f=>f.clip==='later'));
});

test('budget cursor drains dense pages before advancing time and rejects a changed revision', {skip}, async () => {
  const target = path.join(dataDir,'long.wav');
  const fixture = spawnSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','anullsrc=r=16000:cl=mono:d=61',target]);
  assert.equal(fixture.status,0,String(fixture.stderr));
  const make = (id,start,duration,track='A1') => ({...clip,kind:'audio',id,track,start,duration});
  const clips = [...Array.from({length:4},(_,i)=>make(`long${i}`,0,60)), ...Array.from({length:25},(_,i)=>make(`short${i}`,60,1))];
  const ctx = {...env,doc:{...env.doc,media:[{...media,duration:61}],clips},mediaFile:()=>target,transcript:()=>null};
  const seen = [], pages = [];
  let args = {};
  do {
    const {structured:r} = await run(args,ctx);
    assert.deepEqual(r.coverage.failed,[]);
    pages.push([r.from,r.mediaTo,r.coverage.attempted.length]);
    seen.push(...r.coverage.attempted);
    if (pages.length === 1) {
      assert.ok(r.coverage.partialMix);
      await assert.rejects(run(r.next,{...ctx,doc:{...ctx.doc,revision:5}}),/cursor/);
    }
    args = r.next;
    assert.ok(pages.length <= 4);
  } while (args);
  assert.deepEqual(pages,[[0,60,3],[0,60,1],[60,61,24],[60,61,1]]);
  assert.deepEqual(seen,clips.map(c=>c.id));
});
