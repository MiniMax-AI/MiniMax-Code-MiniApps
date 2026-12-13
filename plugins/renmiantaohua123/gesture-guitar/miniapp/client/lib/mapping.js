// 音高映射：右手姿势 -> 要发声的音。
// 映射规则做成可切换的四种模式，界面右上角可以随时换，方便比较哪种顺手。

export const STRINGS = [
  { idx: 0, n: 1, note: 'E4', midi: 64, freq: 329.63, name: '1弦 高音E' },
  { idx: 1, n: 2, note: 'B3', midi: 59, freq: 246.94, name: '2弦 B' },
  { idx: 2, n: 3, note: 'G3', midi: 55, freq: 196.00, name: '3弦 G' },
  { idx: 3, n: 4, note: 'D3', midi: 50, freq: 146.83, name: '4弦 D' },
  { idx: 4, n: 5, note: 'A2', midi: 45, freq: 110.00, name: '5弦 A' },
  { idx: 5, n: 6, note: 'E2', midi: 40, freq: 82.41, name: '6弦 低音E' }
];

export const PITCH_MODES = {
  leftScale: '左手姿势 = 音阶：伸 1/2/3/4/5 根手指 = Do/Re/Mi/Fa/Sol，拇指+小拇指张开 = La（无名指带起也算），五指全闭 = Si',
  count: '（旧）右手伸出的手指数（含拇指）= 6 根空弦',
  finger: '（旧）右手伸出哪根手指 = 固定弦',
  chord: '（旧）右手手指组合 = 和弦',
  height: '（旧）右手在画面里的高度 = 音高'
};

// 自然大调七个音：Do Re Mi Fa Sol La Si，对应 C4 D4 E4 F4 G4 A4 B4
// describe 是「左手摆出这个音的样子」，给界面提示用。
export const SCALE = [
  { sol: 'Do', name: 'C4', midi: 60, freq: 261.63, describe: '伸出 1 根手指' },
  { sol: 'Re', name: 'D4', midi: 62, freq: 293.66, describe: '伸出 2 根手指' },
  { sol: 'Mi', name: 'E4', midi: 64, freq: 329.63, describe: '伸出 3 根手指' },
  { sol: 'Fa', name: 'F4', midi: 65, freq: 349.23, describe: '伸出 4 根手指' },
  { sol: 'Sol', name: 'G4', midi: 67, freq: 392.00, describe: '伸出 5 根手指' },
  { sol: 'La', name: 'A4', midi: 69, freq: 440.00, describe: '拇指+小拇指张开（无名指带起也算）' },
  { sol: 'Si', name: 'B4', midi: 71, freq: 493.88, describe: '五指全闭' }
];

// 左手姿势 -> 音阶级（0..6，对应 SCALE 下标）
// 规则（按优先级）：
//   1. 拇指和小拇指都伸直、食指与中指收起     -> La（无名指允许带起）
//   2. 一根手指都不伸直（握拳 / 五指全闭）    -> Si
//   3. 伸出 1~5 根手指                       -> Do Re Mi Fa Sol
export function scaleDegreeFrom(analysis) {
  if (!analysis) return null;
  const f = analysis.fingers || {};
  const count = analysis.fingerCount ?? analysis.extendedCount ?? 0;
  // La（拇指+小指张开）只要求拇指和小指伸直、且食指与中指明确收起。
  // 无名指会跟着小指一起抬起，不能当否决条件，否则这个手势实际做不出来。
  const shakaCore = f.thumb && f.pinky && !f.index && !f.middle;
  if (shakaCore) return 5;   // La
  if (count <= 0) return 6;                            // Si
  if (count >= 1 && count <= 5) return count - 1;      // Do..Sol
  return 6;
}


export function getScaleNotes() {
  return SCALE.map((s) => ({ midi: s.midi, freq: s.freq, name: s.name }));
}

export const STRUM_SCOPES = {
  single: '只拨右手选中的那一个音',
  all: '扫一整组音（随方向上下扫）',
  chord: '拨当前和弦的全部音'
};

export const TRIGGER_HANDS = {
  both: '左手或右手开合都触发',
  left: '只有左手开合触发',
  right: '只有右手开合触发'
};

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function midiToName(midi) {
  return NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}

// 手指组合 -> 近似和弦。音高直接按目标音合成，所以听到的是真正的和弦。
const CHORD_TABLE = [
  { key: [], name: 'Em', midis: [40, 47, 52], desc: 'Em 小调' },
  { key: ['index'], name: 'E', midis: [40, 47, 52, 56, 59, 64], desc: 'E 大调' },
  { key: ['index', 'middle'], name: 'Am', midis: [45, 52, 57, 60, 64], desc: 'Am 小调' },
  { key: ['index', 'ring'], name: 'D', midis: [50, 57, 62, 66], desc: 'D 大调' },
  { key: ['index', 'pinky'], name: 'C', midis: [48, 52, 55, 60, 64], desc: 'C 大调' },
  { key: ['middle', 'ring', 'pinky'], name: 'G', midis: [43, 55, 59, 62, 67], desc: 'G 大调' },
  { key: ['index', 'middle', 'ring'], name: 'G', midis: [43, 55, 59, 62, 67], desc: 'G 大调' },
  { key: ['index', 'middle', 'ring', 'pinky'], name: 'D', midis: [50, 57, 62, 66], desc: 'D 大调' }
];

// 单独一根手指伸直时对应的弦（索引 0 = 1弦 高音E）
const SINGLE_FINGER_STRING = { index: 5, middle: 4, ring: 3, pinky: 2 };
const FINGER_LABEL = { index: '食指', middle: '中指', ring: '无名指', pinky: '小指' };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 返回 { notes:[{midi,freq,name}], label, detail, stringIndex }
export function resolvePitch(analysis, mode) {
  if (!analysis) {
    return { notes: [], label: '—', detail: '未检测到对应手', stringIndex: null };
  }
  const f = analysis.fingers;
  const extFingers = ['index', 'middle', 'ring', 'pinky'].filter((k) => f[k]);

  if (mode === 'leftScale') {
    // 新规则：左手姿势 -> 音阶 Do..Si
    const deg = scaleDegreeFrom(analysis);
    if (deg == null) {
      return { notes: [], label: '—', detail: '未检测到左手', stringIndex: null };
    }
    const s = SCALE[deg];
    return {
      notes: [{ midi: s.midi, freq: s.freq, name: s.name }],
      label: s.sol,
      detail: `${s.name} · 左手${s.describe}`,
      stringIndex: null
    };
  }

  if (mode === 'finger') {
    if (extFingers.length === 0) {
      // 握拳：拇指伸出算 2弦，否则 6弦低E
      return f.thumb ? single(1, '拇指') : single(5, '握拳');
    }
    if (extFingers.length >= 4) return single(0, '五指全伸');
    if (extFingers.length === 1) {
      return single(SINGLE_FINGER_STRING[extFingers[0]], FINGER_LABEL[extFingers[0]]);
    }
    const chord = lookupChord(extFingers);
    return chord ? chordResult(chord) : single(5, '多指未匹配');
  }

  if (mode === 'chord') {
    return chordResult(lookupChord(extFingers) || CHORD_TABLE[0]);
  }

  if (mode === 'height') {
    // 手越高（y 越小）音越高，E2(40) ~ E4(64) 连续映射并吸附到半音
    const y = clamp(analysis.palmY, 0.12, 0.88);
    const t = (0.88 - y) / (0.88 - 0.12);
    const midi = Math.round(40 + t * 24);
    const nm = midiToName(midi);
    return {
      notes: [{ midi, freq: midiToFreq(midi), name: nm }],
      label: nm,
      detail: `虚拟琴颈 · 画面高度 ${Math.round(y * 100)}%`,
      stringIndex: null
    };
  }

  // 默认 count：伸出的手指数（含拇指）-> 弦序，握拳=6弦低E，全张=1弦高E
  const count = clamp(analysis.fingerCount ?? analysis.extendedCount, 0, 5);
  const s = 5 - count;
  return single(s, count === 0 ? '握拳' : count === 5 ? '五指全张' : `伸出 ${count} 根手指`);
}

function single(stringIndex, why) {
  const s = STRINGS[stringIndex];
  return {
    notes: [{ midi: s.midi, freq: s.freq, name: s.note }],
    label: s.note,
    detail: `${s.name} · ${why}`,
    stringIndex
  };
}

function lookupChord(extFingers) {
  const set = new Set(extFingers);
  for (const c of CHORD_TABLE) {
    if (c.key.length === set.size && c.key.every((k) => set.has(k))) return c;
  }
  return null;
}

function chordResult(chord) {
  return {
    notes: chord.midis.map((m) => ({ midi: m, freq: midiToFreq(m), name: midiToName(m) })),
    label: chord.name,
    detail: `${chord.name} · ${chord.desc}`,
    stringIndex: null
  };
}

// 演示模式用：造一个「假装是第 deg 档音阶」的左手姿态（deg 0..6）
//   0..4 = 伸出 1~5 根手指（Do..Sol）
//   5    = 拇指 + 小拇指张开（La）
//   6    = 五指全闭（Si）
export function analysisForScale(deg) {
  const d = clamp(deg, 0, 6);
  const fingers = { thumb: false, index: false, middle: false, ring: false, pinky: false };
  if (d === 5) {
    // La：拇指 + 小拇指张开
    fingers.thumb = true;
    fingers.pinky = true;
  } else if (d === 6) {
    // Si：五指全闭
  } else if (d === 4) {
    // Sol：五指全伸（含拇指，共 5 根）
    fingers.thumb = true;
    fingers.index = true;
    fingers.middle = true;
    fingers.ring = true;
    fingers.pinky = true;
  } else {
    // Do..Fa：伸出 d+1 根手指（食指起）
    const order = ['index', 'middle', 'ring', 'pinky'];
    for (let i = 0; i <= d; i++) fingers[order[i]] = true;
  }
  const extendedCount = ['index', 'middle', 'ring', 'pinky'].filter((k) => fingers[k]).length;
  const fingerCount = extendedCount + (fingers.thumb ? 1 : 0);
  return {
    fingers,
    extendedCount,
    fingerCount,
    scaleDeg: d,
    state: extendedCount >= 3 ? 'open' : extendedCount <= 1 ? 'closed' : 'neutral',
    open: extendedCount >= 3,
    closed: extendedCount <= 1,
    palmY: 0.5,
    landmarks: null
  };
}

// 演示模式用：造一个「假装伸出 N 根手指（包含拇指）」的左手姿态（旧版保留）
export function analysisForCount(count) {
  const c = clamp(count, 0, 5);
  const fingers = { thumb: false, index: false, middle: false, ring: false, pinky: false };
  const order = ['index', 'middle', 'ring', 'pinky'];
  for (let i = 0; i < Math.min(4, c); i++) fingers[order[i]] = true;
  if (c >= 5) fingers.thumb = true;
  const extendedCount = ['index', 'middle', 'ring', 'pinky'].filter((k) => fingers[k]).length;
  return {
    fingers,
    extendedCount,
    fingerCount: c,
    state: extendedCount >= 3 ? 'open' : extendedCount <= 1 ? 'closed' : 'neutral',
    open: extendedCount >= 3,
    closed: extendedCount <= 1,
    palmY: 0.5,
    landmarks: null
  };
}

// 演示模式用：造一个「假装是某根弦」的手势对象（兼容旧调用）
export function analysisForString(stringIndex, mode) {
  const fingers = { thumb: false, index: false, middle: false, ring: false, pinky: false };
  const order = ['index', 'middle', 'ring', 'pinky'];
  let fingerCount = 0;

  if (mode === 'finger') {
    if (stringIndex === 0) {
      fingers.thumb = true; fingers.index = true; fingers.middle = true;
      fingers.ring = true; fingers.pinky = true;
      fingerCount = 5;
    } else if (stringIndex === 1) {
      fingers.thumb = true;
      fingerCount = 1;
    } else {
      const inv = { 5: 'index', 4: 'middle', 3: 'ring', 2: 'pinky' };
      fingers[inv[stringIndex]] = true;
      fingerCount = 1;
    }
  } else {
    fingerCount = 5 - stringIndex;
    for (let i = 0; i < Math.min(4, fingerCount); i++) fingers[order[i]] = true;
    if (fingerCount >= 5) fingers.thumb = true;
  }

  const extendedCount = ['index', 'middle', 'ring', 'pinky'].filter((k) => fingers[k]).length;
  return {
    fingers,
    extendedCount,
    fingerCount,
    state: extendedCount >= 3 ? 'open' : extendedCount <= 1 ? 'closed' : 'neutral',
    open: extendedCount >= 3,
    closed: extendedCount <= 1,
    palmY: 0.2 + (stringIndex / 5) * 0.6, // 虚拟琴颈：1弦在画面上方，6弦在下方
    landmarks: null
  };
}
