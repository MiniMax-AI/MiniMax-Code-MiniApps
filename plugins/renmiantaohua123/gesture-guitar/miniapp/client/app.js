// 手势吉他主程序：输入源（摄像头 / 视频文件 / 演示）-> 手势 -> 音高映射 -> 发声 -> 界面反馈
//
// 当前默认规则：
//   左手姿势 = 音高：伸 1~5 根 = Do..Sol，拇指+小拇指张开 = La，五指全闭 = Si
//   右手单指拨动（有手指落下） = 一次拨弦；整手张开再合拢同样能触发
//   选曲后进入跟弹模式：应用自动演奏旋律并给谱面/歌词，你跟着弹，应用实时判定

import { openCamera, HandTracker } from './lib/tracking.js';
import { GuitarEngine } from './lib/audio.js';
import {
  resolvePitch, analysisForScale, scaleDegreeFrom,
  STRINGS, SCALE, getScaleNotes,
  PITCH_MODES, STRUM_SCOPES, TRIGGER_HANDS
} from './lib/mapping.js';
import { SONGS, flattenSong } from './lib/songs.js';
import { SongPlayer } from './lib/song-player.js';

const $ = (id) => document.getElementById(id);

const ui = {
  cam: $('cam'), overlay: $('overlay'), stage: $('stage'),
  startBtn: $('startBtn'), stopBtn: $('stopBtn'),
  status: $('status'), runtimePill: $('runtimePill'),
  stageEmpty: $('stageEmpty'), emptyText: $('emptyText'), dropHint: $('dropHint'),
  fileInput: $('fileInput'), pickFileBtn: $('pickFileBtn'), muteBtn: $('muteBtn'),
  demoPanel: $('demoPanel'), demoString: $('demoString'),
  fpsText: $('fpsText'), lastStrum: $('lastStrum'),
  note: $('note'), noteSub: $('noteSub'), handL: $('handL'), handR: $('handR'),
  pitchMode: $('pitchMode'), strumScope: $('strumScope'), triggerHand: $('triggerHand'),
  strumGesture: $('strumGesture'), swapHands: $('swapHands'),
  volume: $('volume'), volumeVal: $('volumeVal'),
  sustain: $('sustain'), sustainVal: $('sustainVal'),
  helpRule: $('helpRule'), segmented: document.querySelector('.segmented'),
  // 曲目
  songSelect: $('songSelect'), songPlay: $('songPlay'), songStop: $('songStop'),
  songSpeed: $('songSpeed'), songGuide: $('songGuide'), songBpm: $('songBpm'), songPill: $('songPill'),
  tabStrip: $('tabStrip'), lyricStrip: $('lyricStrip'),
  hitCount: $('hitCount'), totalCount: $('totalCount'), comboCount: $('comboCount'),
  judgeTip: $('judgeTip')
};

const STRUM_GESTURES = {
  finger: '单指拨动（有一根手指落下就算一次拨弦）',
  palm: '整手开合（张开后握拳算一次拨弦）'
};

const engine = new GuitarEngine();
const tracker = new HandTracker();
const player = new SongPlayer(engine);
// 播放器回调 -> 界面刷新：谱面高亮 / 歌词逐字 / 命中计数 / 判定提示
player.onUpdate = (st) => renderSong(st);
player.onJudge = (res) => showJudge(res);

let mode = 'camera';
let running = false;
let stream = null;
let fileUrl = null;
let leftNow = null;
let leftStable = null;
let rightNow = null;
let rightStable = null;
let demoScaleIdx = 0;
let frameCount = 0;
let lastFpsAt = performance.now();
let lastDetectAt = 0;
let tabChips = [];
let lyricSpans = [];
let lyricPhrase = -1;
let judgeTimer = 0;

const settings = {
  pitchMode: 'leftScale',
  strumScope: 'single',
  triggerHand: 'right',
  strumGesture: 'finger',
  swapHands: true
};

// ---------- 设置项 ----------
function fillSelect(el, obj) {
  for (const [k, v] of Object.entries(obj)) {
    const opt = document.createElement('option');
    opt.value = k; opt.textContent = v;
    el.appendChild(opt);
  }
}
fillSelect(ui.pitchMode, PITCH_MODES);
fillSelect(ui.strumScope, STRUM_SCOPES);
fillSelect(ui.triggerHand, TRIGGER_HANDS);
fillSelect(ui.strumGesture, STRUM_GESTURES);
for (const s of SONGS) {
  const opt = document.createElement('option');
  opt.value = s.id; opt.textContent = s.title + ' · ' + s.subtitle;
  ui.songSelect.appendChild(opt);
}
// 跟弹速度：慢一点更容易跟上
const SPEEDS = { 1: '原速', 0.75: '慢速 75%', 0.5: '慢速 50%' };
fillSelect(ui.songSpeed, SPEEDS);
ui.songSpeed.value = '1';
ui.pitchMode.value = settings.pitchMode;
ui.strumScope.value = settings.strumScope;
ui.triggerHand.value = settings.triggerHand;
ui.strumGesture.value = settings.strumGesture;

function syncSettings() {
  settings.pitchMode = ui.pitchMode.value;
  settings.strumScope = ui.strumScope.value;
  settings.triggerHand = ui.triggerHand.value;
  settings.strumGesture = ui.strumGesture.value;
  settings.swapHands = ui.swapHands.checked;
  ui.helpRule.textContent =
    `音高：${PITCH_MODES[settings.pitchMode]}。拨弦：${STRUM_SCOPES[settings.strumScope]}；${STRUM_GESTURES[settings.strumGesture]}。触发：${TRIGGER_HANDS[settings.triggerHand]}。`;
}
[ui.pitchMode, ui.strumScope, ui.triggerHand, ui.strumGesture].forEach((el) => el.addEventListener('change', syncSettings));
ui.swapHands.addEventListener('change', syncSettings);
ui.volume.addEventListener('input', () => {
  engine.setVolume(Number(ui.volume.value));
  ui.volumeVal.textContent = Math.round(Number(ui.volume.value) * 100) + '%';
});
// 余音时长：立刻改，之后拨的音按新时长衰减
ui.sustain.addEventListener('input', () => {
  const v = engine.setSustain(ui.sustain.value);
  ui.sustainVal.textContent = v + ' 秒';
});
engine.setSustain(ui.sustain.value);
ui.sustainVal.textContent = engine.sustain + ' 秒';
syncSettings();

function setStatus(text, kind) {
  ui.status.textContent = text;
  ui.status.classList.toggle('err', kind === 'err');
  ui.status.classList.toggle('ok', kind === 'ok');
}
function setRuntime(text, kind) {
  ui.runtimePill.textContent = text;
  ui.runtimePill.className = 'pill' + (kind ? ' ' + kind : '');
}

// ---------- 拨弦 ----------
// 新规则默认：左手取音高，右手做触发；旧规则（count/finger 等）依然读右手。
function pickAnalysis(triggerSide) {
  if (settings.pitchMode === 'leftScale') {
    return leftNow || leftStable;
  }
  if (triggerSide === 'right' && rightNow && rightNow.closed) {
    return rightStable || rightNow;
  }
  return rightNow || rightStable;
}

// 左手当前处在第几档音阶（0..6 = Do..Si）
function currentDegree() {
  const a = leftNow || leftStable;
  if (!a) return null;
  const deg = scaleDegreeFrom(a);
  return deg == null ? null : Math.max(0, Math.min(6, deg));
}

function handleStrum(triggerSide) {
  const scope = settings.strumScope;
  const pitch = resolvePitch(pickAnalysis(triggerSide), settings.pitchMode);

  let notes;
  if (scope === 'all') {
    notes = settings.pitchMode === 'leftScale'
      ? getScaleNotes()
      : STRINGS.map((s) => ({ freq: s.freq, name: s.note }));
  } else if (scope === 'chord') {
    notes = pitch.notes;
  } else {
    notes = pitch.notes.slice(0, 1);
  }
  if (!notes.length) return;

  engine.strum(notes, 'down', { amp: scope === 'all' ? 0.36 : 0.55, keyPrefix: triggerSide + 'down' });

  ui.lastStrum.textContent = `${triggerSide === 'left' ? '左手' : '右手'}拨弦 · ${pitch.label}`;
  if (scope !== 'all') {
    ui.note.textContent = pitch.label;
    ui.noteSub.textContent = pitch.detail;
  }
  ui.note.classList.add('pulse');
  setTimeout(() => ui.note.classList.remove('pulse'), 260);

  // 跟弹判定
  if (player.playing) {
    const deg = currentDegree();
    if (deg !== null) {
      const res = player.judge(deg);
      // judge() 命中/错音时会自己回调 onJudge；'off'（没踩在拍子上）这里补一次
      if (res && res.result === 'off') showJudge(res);
    }
  }
}

function maybeStrum(side) {
  if (settings.triggerHand === 'both' || settings.triggerHand === side) handleStrum(side);
}

// ---------- 曲目 / 跟弹 ----------
function currentSong() {
  return SONGS.find((s) => s.id === ui.songSelect.value) || SONGS[0];
}

// 实际使用的 BPM：慢速档把 BPM 按比例降下来，音符间隔变长，好跟
function currentBpm(song) {
  const speed = Number(ui.songSpeed.value) || 1;
  return Math.max(30, Math.round(song.bpm * speed));
}

function buildSongUI(song) {
  const flat = flattenSong(song, player.bpm);
  ui.tabStrip.innerHTML = '';
  tabChips = flat.notes.map((n) => {
    const el = document.createElement('div');
    el.className = 'tab-note';
    el.innerHTML = '<span class="n">' + n.jianpu + '</span><span class="s">' + SCALE[n.deg].sol + '</span>';
    ui.tabStrip.appendChild(el);
    return el;
  });
  lyricPhrase = -1;
  lyricSpans = [];
  ui.lyricStrip.innerHTML = '';
  ui.totalCount.textContent = String(flat.notes.length);
  ui.hitCount.textContent = '0';
  ui.comboCount.textContent = '0';
  ui.judgeTip.textContent = '';
  ui.songBpm.textContent = player.bpm + ' BPM · ' + flat.notes.length + ' 个音';
}

function renderLyrics(note) {
  if (!note) {
    if (lyricPhrase !== -1) { ui.lyricStrip.innerHTML = ''; lyricPhrase = -1; lyricSpans = []; }
    return;
  }
  const song = player.song;
  if (!song) return;
  if (note.phrase !== lyricPhrase) {
    lyricPhrase = note.phrase;
    const ph = song.phrases[note.phrase];
    ui.lyricStrip.innerHTML = '';
    lyricSpans = ph.lyrics.map((ch) => {
      const s = document.createElement('span');
      s.textContent = ch;
      ui.lyricStrip.appendChild(s);
      return s;
    });
  }
  lyricSpans.forEach((s, i) => {
    s.className = i < note.pos ? 'done' : i === note.pos ? 'cur' : '';
  });
}

function renderSong(st) {
  if (!player.flat) return;
  ui.songPill.textContent = st.playing ? '演奏中' : (st.song ? '已停止' : '未开始');
  ui.songPill.className = 'pill' + (st.playing ? ' run' : '');
  ui.hitCount.textContent = String(st.hits);
  ui.comboCount.textContent = String(st.combo);
  ui.totalCount.textContent = String(st.total);

  const cur = st.current;
  for (let i = 0; i < tabChips.length; i++) {
    const el = tabChips[i];
    const n = player.flat.notes[i];
    el.className = 'tab-note'
      + (i === (cur ? cur.index : -1) ? ' cur' : '')
      + (player.hitSet.has(n.index) ? ' hit' : '')
      + (!player.hitSet.has(n.index) && player.wrong.has(n.index) ? ' miss' : '');
  }
  if (cur) {
    const chip = tabChips[cur.index];
    if (chip && ui.tabStrip.scrollWidth > ui.tabStrip.clientWidth) {
      ui.tabStrip.scrollLeft = chip.offsetLeft - ui.tabStrip.clientWidth / 2 + chip.offsetWidth / 2;
    }
  }
  renderLyrics(cur);
}

function showJudge(res) {
  clearTimeout(judgeTimer);
  if (res.result === 'hit') {
    ui.judgeTip.textContent = '命中 · 连击 ' + res.combo;
    ui.judgeTip.className = 'judge hit';
  } else if (res.result === 'miss') {
    ui.judgeTip.textContent = '应该是 ' + SCALE[res.expect].sol + '(' + SCALE[res.expect].name + ')，你弹的是 '
      + SCALE[res.got].sol + '(' + SCALE[res.got].name + ')';
    ui.judgeTip.className = 'judge miss';
  } else {
    ui.judgeTip.textContent = '没踩在拍子上';
    ui.judgeTip.className = 'judge';
  }
  judgeTimer = setTimeout(() => { ui.judgeTip.textContent = ''; }, 1600);
}

async function startSong() {
  if (!(await ensureAudio())) return;
  const song = currentSong();
  player.load(song, currentBpm(song));
  player.guide = ui.songGuide.checked;
  buildSongUI(song);
  if (player.play()) {
    renderSong(player.state());     // 立刻把状态刷成「演奏中」
    setStatus('跟弹模式：跟着谱面弹，左手摆音高、右手拨弦。', 'ok');
  } else {
    setStatus('曲目启动失败：音频还没准备好。', 'err');
  }
}

function stopSong() {
  player.stop();
  engine.muteAll();
  renderSong(player.state());
  setStatus('曲目已停止。');
}

ui.songPlay.addEventListener('click', startSong);
ui.songStop.addEventListener('click', stopSong);
ui.songGuide.addEventListener('change', () => { player.guide = ui.songGuide.checked; });
ui.songSpeed.addEventListener('change', () => {
  const song = currentSong();
  player.load(song, currentBpm(song));
  buildSongUI(song);
  ui.songPill.textContent = '已就绪';
  if (!player.playing) setStatus('速度已切换，点「播放」重新开始。');
});
ui.songSelect.addEventListener('change', () => {
  const song = currentSong();
  player.load(song, currentBpm(song));
  buildSongUI(song);
  ui.songPill.textContent = '已就绪';
});

// ---------- 画面绘制 ----------
const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]
];

function fitCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = ui.stage.clientWidth, h = ui.stage.clientHeight;
  if (!w || !h) return null;
  ui.overlay.width = Math.max(1, Math.round(w * dpr));
  ui.overlay.height = Math.max(1, Math.round(h * dpr));
  ui.overlay.style.width = w + 'px';
  ui.overlay.style.height = h + 'px';
  const ctx = ui.overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h };
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#ffffff';
}

function drawHands(hands) {
  const ctx = ui.overlay.getContext('2d');
  const size = fitCanvas();
  if (!size) return;
  const { w, h } = size;
  ctx.clearRect(0, 0, w, h);
  if (!hands.length) return;

  const vw = ui.cam.videoWidth || 640, vh = ui.cam.videoHeight || 480;
  const scale = Math.min(w / vw, h / vh);
  const ox = (w - vw * scale) / 2;
  const oy = (h - vh * scale) / 2;
  const px = (x) => ox + x * vw * scale;
  const py = (y) => oy + y * vh * scale;

  const colorLeft = cssVar('--mcode-hand-left');
  const colorRight = cssVar('--mcode-hand-right');

  for (const hand of hands) {
    const lm = hand.analysis.landmarks;
    if (!lm) continue;
    const color = hand.side === 'left' ? colorLeft : colorRight;
    const isPitchHand = settings.pitchMode === 'leftScale' && hand.side === 'left';
    const isStrumHand = settings.triggerHand === 'both' || settings.triggerHand === hand.side;
    const roleLabel = isPitchHand ? '左手 · 音高'
      : isStrumHand ? (hand.side === 'left' ? '左手 · 拨弦' : '右手 · 拨弦')
        : (hand.side === 'left' ? '左手' : '右手');

    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.globalAlpha = 0.9;
    for (const [a, b] of CONNECTIONS) {
      ctx.beginPath();
      ctx.moveTo(px(lm[a].x), py(lm[a].y));
      ctx.lineTo(px(lm[b].x), py(lm[b].y));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    for (let i = 0; i < lm.length; i++) {
      ctx.beginPath();
      ctx.arc(px(lm[i].x), py(lm[i].y), i % 4 === 0 ? 4.2 : 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    const wx = px(lm[0].x), wy = py(lm[0].y);
    ctx.save();
    ctx.translate(wx, wy);
    ctx.scale(-1, 1);
    ctx.font = '600 13px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    const tw = ctx.measureText(roleLabel).width;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(-tw / 2 - 7, -30, tw + 14, 21);
    ctx.fillStyle = color;
    ctx.fillText(roleLabel, 0, -15);
    ctx.restore();

    // 手腕状态点 + 左手档位数字
    ctx.beginPath();
    ctx.arc(wx, wy, 9, 0, Math.PI * 2);
    ctx.fillStyle = hand.analysis.open ? '#7CFF9B' : hand.analysis.closed ? '#FF6B6B' : '#9aa0a6';
    ctx.fill();
    if (isPitchHand) {
      ctx.fillStyle = '#0c0e13';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(hand.analysis.fingerCount), wx, wy + 0.5);
    }
  }
}

function handStateText(a) {
  if (!a) return '未检测到';
  const map = { thumb: '拇', index: '食', middle: '中', ring: '无名', pinky: '小' };
  const names = Object.keys(map).filter((k) => a.fingers[k]).map((k) => map[k]);
  const st = a.open ? '张开' : a.closed ? '握拳' : '半开';
  return `${st} · ${a.fingerCount} 根${names.length ? '（' + names.join('·') + '）' : ''}`;
}

function refreshUiFromPose() {
  const pitch = resolvePitch(pickAnalysis(settings.triggerHand), settings.pitchMode);
  if (pitch.notes.length) {
    ui.note.textContent = pitch.label;
    ui.noteSub.textContent = pitch.detail;
  }
  if (mode === 'demo') {
    ui.handL.textContent = handStateText(leftNow);
    ui.handL.className = leftNow ? 'left' : '';
  }
}

// ---------- 主循环 ----------
function loop() {
  if (!running) return;
  const now = performance.now();

  if (mode !== 'demo' && tracker.landmarker && ui.cam.readyState >= 2 && now - lastDetectAt > 8) {
    lastDetectAt = now;
    try {
      const { hands, events } = tracker.detect(ui.cam, now, settings.swapHands, settings.strumGesture);
      drawHands(hands);

      const L = hands.find((h) => h.side === 'left');
      const R = hands.find((h) => h.side === 'right');
      ui.handL.textContent = handStateText(L ? L.analysis : null);
      ui.handL.className = L ? 'left' : '';
      ui.handR.textContent = handStateText(R ? R.analysis : null);
      ui.handR.className = R ? 'right' : '';

      if (L) leftNow = L.analysis;
      else leftNow = null;
      if (R) {
        rightNow = R.analysis;
        if (!R.analysis.closed) rightStable = R.analysis;
      } else {
        rightNow = null;
      }
      for (const ev of events) maybeStrum(ev.side);

      const pitch = resolvePitch(pickAnalysis('right'), settings.pitchMode);
      if (pitch.notes.length) {
        ui.note.textContent = pitch.label;
        ui.noteSub.textContent = pitch.detail;
      }
    } catch (err) {
      console.error('[detect]', err);
      setStatus('识别出错：' + err.message, 'err');
    }
  }

  frameCount++;
  if (now - lastFpsAt > 500) {
    ui.fpsText.textContent = Math.round((frameCount * 1000) / (now - lastFpsAt)) + ' fps';
    frameCount = 0;
    lastFpsAt = now;
  }
  requestAnimationFrame(loop);
}

// ---------- 模式与控制 ----------
function setMode(next) {
  if (mode === next) return;
  stop();
  mode = next;
  for (const b of ui.segmented.querySelectorAll('button')) {
    b.setAttribute('aria-selected', String(b.dataset.mode === next));
  }
  if (next === 'camera') {
    ui.emptyText.textContent = '点击「开始演奏」授权摄像头。默认规则：左手摆出 Do..Si 的姿势选音，右手单指拨动 = 一次拨弦。';
  } else if (next === 'file') {
    ui.emptyText.textContent = '点击「选择视频文件」或把视频拖进画面区。视频会按帧实时识别手势并发出声音。';
  } else {
    ui.emptyText.textContent = '演示模式不需要摄像头：数字键 1-7 选左手音阶，空格拨弦。';
  }
  ui.demoPanel.hidden = next !== 'demo';
}

ui.segmented.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (btn) setMode(btn.dataset.mode);
});

async function ensureAudio() {
  try {
    await engine.init();
    return true;
  } catch (err) {
    setStatus('音频初始化失败：' + err.message, 'err');
    return false;
  }
}

async function start() {
  if (mode === 'file') { ui.fileInput.click(); return; }
  if (running) return;
  if (!(await ensureAudio())) return;
  setStatus('正在加载手部模型…');
  try {
    if (!tracker.landmarker) {
      const delegate = await tracker.load();
      setStatus('模型已加载（' + delegate + '），正在准备输入源…');
    }
  } catch (err) {
    setStatus('手部模型加载失败：' + err.message, 'err');
    setRuntime('模型不可用', 'err');
    return;
  }
  if (mode === 'demo') {
    running = true;
    // 演示模式：先给左手一个默认档位，否则空格拨弦没有音高可取
    leftNow = analysisForScale(demoScaleIdx);
    leftStable = leftNow;
    ui.demoString.textContent = (demoScaleIdx + 1) + ' = ' + SCALE[demoScaleIdx].sol
      + ' (' + SCALE[demoScaleIdx].name + ') · ' + SCALE[demoScaleIdx].describe;
    refreshUiFromPose();
    ui.stageEmpty.hidden = true;
    ui.startBtn.disabled = true;
    ui.stopBtn.disabled = false;
    setRuntime('演示模式', 'run');
    setStatus('演示模式：数字键 1-7 选左手音阶，空格拨弦。', 'ok');
    requestAnimationFrame(loop);
    return;
  }
  try {
    setStatus('正在请求摄像头权限…');
    stream = await openCamera(ui.cam);
    running = true;
    ui.stageEmpty.hidden = true;
    ui.startBtn.disabled = true;
    ui.stopBtn.disabled = false;
    setRuntime('摄像头运行中', 'run');
    setStatus('已开启。左手摆出 Do..Si 的姿势选音，右手单指拨动就是一次拨弦。', 'ok');
    requestAnimationFrame(loop);
  } catch (err) {
    const name = err && err.name;
    let msg = err.message || String(err);
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      msg = '摄像头被拒绝。请在该 Mini App 的插件详情里打开「使用摄像头」开关，并在系统弹窗里允许摄像头；也可以切到「视频文件」或「演示」。';
    } else if (name === 'NotFoundError') msg = '没有找到摄像头设备。';
    else if (name === 'NotReadableError') msg = '摄像头被其它程序占用。';
    setStatus('启动失败：' + msg, 'err');
    setRuntime('摄像头不可用', 'err');
  }
}

function stop() {
  running = false;
  engine.muteAll();          // 停止时立刻掐掉正在响的弦
  player.stop();
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  ui.cam.srcObject = null;
  if (ui.cam.src) { ui.cam.removeAttribute('src'); ui.cam.load(); }
  if (fileUrl) { URL.revokeObjectURL(fileUrl); fileUrl = null; }
  const ctx = ui.overlay.getContext('2d');
  ctx.clearRect(0, 0, ui.overlay.width, ui.overlay.height);
  ui.stageEmpty.hidden = false;
  ui.startBtn.disabled = false;
  ui.stopBtn.disabled = true;
  ui.handL.textContent = '未检测到';
  ui.handR.textContent = '未检测到';
  setRuntime('待机');
}

async function loadFile(file) {
  if (!file) return;
  if (!(await ensureAudio())) return;
  if (!tracker.landmarker) {
    try { await tracker.load(); }
    catch (err) { setStatus('手部模型加载失败：' + err.message, 'err'); return; }
  }
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(file);
  ui.cam.srcObject = null;
  ui.cam.src = fileUrl;
  ui.cam.loop = true;
  try { await ui.cam.play(); }
  catch (err) { setStatus('视频播放失败：' + err.message, 'err'); return; }
  running = true;
  ui.stageEmpty.hidden = true;
  ui.startBtn.disabled = true;
  ui.stopBtn.disabled = false;
  setRuntime('视频文件', 'run');
  setStatus('已载入 ' + file.name + '，正在按帧识别手势。', 'ok');
  requestAnimationFrame(loop);
}

ui.startBtn.addEventListener('click', start);
ui.stopBtn.addEventListener('click', stop);
ui.pickFileBtn.addEventListener('click', () => ui.fileInput.click());
ui.fileInput.addEventListener('change', (e) => { loadFile(e.target.files && e.target.files[0]); e.target.value = ''; });
ui.muteBtn.addEventListener('click', () => { engine.muteAll(); setStatus('已停止所有余音。'); });

['dragenter', 'dragover'].forEach((ev) => ui.stage.addEventListener(ev, (e) => {
  e.preventDefault(); ui.dropHint.hidden = false;
}));
['dragleave', 'drop'].forEach((ev) => ui.stage.addEventListener(ev, (e) => {
  e.preventDefault(); ui.dropHint.hidden = true;
}));
ui.stage.addEventListener('drop', (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) { setMode('file'); loadFile(file); }
});

// 演示模式键盘：1-7 选左手音阶，空格拨弦
window.addEventListener('keydown', (e) => {
  if (mode !== 'demo' || !running) return;
  if (e.code === 'Space') {
    e.preventDefault();
    maybeStrum('right');
    return;
  }
  const n = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7'].indexOf(e.code);
  if (n >= 0) {
    demoScaleIdx = n;
    leftNow = analysisForScale(n);
    leftStable = leftNow;
    ui.demoString.textContent = (n + 1) + ' = ' + SCALE[n].sol + ' (' + SCALE[n].name + ') · ' + SCALE[n].describe;
    refreshUiFromPose();
  }
});

window.addEventListener('resize', fitCanvas);
fitCanvas();
setMode('camera');
{
  const s = currentSong();
  player.load(s, currentBpm(s));
  buildSongUI(s);
  ui.songPill.textContent = '已就绪';
}

// 自动化测试与调试入口
window.__guitar = {
  engine, tracker, player,
  get state() { return { running, mode, settings, leftNow, rightNow, demoScaleIdx, song: player.state() }; },
  start, stop, loadFile, startSong, stopSong,
  setMode, setDemoScale(i) {
    demoScaleIdx = i;
    leftNow = analysisForScale(i);
    leftStable = leftNow;
    refreshUiFromPose();
  },
  strum() { maybeStrum('right'); },
  setPitchMode(m) { ui.pitchMode.value = m; syncSettings(); },
  setScope(s) { ui.strumScope.value = s; syncSettings(); },
  setTriggerHand(h) { ui.triggerHand.value = h; syncSettings(); },
  setGesture(g) { ui.strumGesture.value = g; syncSettings(); }
};
