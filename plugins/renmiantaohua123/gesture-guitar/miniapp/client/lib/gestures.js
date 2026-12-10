// 手部姿态分析：把 MediaPipe 的 21 个关键点转成
//   1) 哪几根手指是伸直的
//   2) 整只手处于「张开」还是「握拳」
// 关键点索引遵循 MediaPipe Hand Landmarker 官方定义。

export const LM = {
  WRIST: 0,
  THUMB_CMC: 1, THUMB_MCP: 2, THUMB_IP: 3, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_DIP: 7, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_DIP: 11, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_DIP: 15, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_DIP: 19, PINKY_TIP: 20
};

// 判定阈值
export const OPEN_MIN_EXTENDED = 3;   // 食指~小指中伸直 >= 3 根 => 张开
export const CLOSED_MAX_EXTENDED = 1; // <= 1 根 => 握拳
export const HOLD_MS = 110;           // 状态需稳定保持这么久才认可，避免边缘抖动误触

const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

function angleDeg(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y, v1z = (a.z || 0) - (b.z || 0);
  const v2x = c.x - b.x, v2y = c.y - b.y, v2z = (c.z || 0) - (b.z || 0);
  const n1 = Math.hypot(v1x, v1y, v1z), n2 = Math.hypot(v2x, v2y, v2z);
  if (n1 < 1e-6 || n2 < 1e-6) return 0;
  let cos = (v1x * v2x + v1y * v2y + v1z * v2z) / (n1 * n2);
  cos = Math.max(-1, Math.min(1, cos));
  return (Math.acos(cos) * 180) / Math.PI;
}

// 手指是否伸直。
// 主判据是「伸展比」：指尖到掌指关节的距离 / 第二关节到掌指关节的距离。
// 伸直时约等于 2，握拳折叠时指尖折回掌指关节附近，比值会掉到 1 以下。
// 用三维距离而不是二维，透视压缩（手指正对镜头）时比例依然正确。
// 角度只做辅助：完全伸直时关节角接近 180°，明显弯折则不算伸直。
const EXTEND_RATIO = 1.4;
const EXTEND_MIN_ANGLE = 120;
const THUMB_RATIO = 1.2;
const THUMB_MIN_ANGLE = 130;

function isExtended(lm, mcp, pip, tip) {
  const base = dist3(lm[pip], lm[mcp]);
  if (base < 1e-6) return false;
  const ratio = dist3(lm[tip], lm[mcp]) / base;
  const angle = angleDeg(lm[mcp], lm[pip], lm[tip]);
  return ratio > EXTEND_RATIO && angle > EXTEND_MIN_ANGLE;
}

// 拇指单独判：握拳时拇指横搭在掌心，指尖离掌指关节依然很远，伸展比会失效；
// 但拇指根节(IP)一定是弯的，用关节角度才可靠。
function isThumbExtended(lm) {
  const base = dist3(lm[LM.THUMB_IP], lm[LM.THUMB_MCP]);
  if (base < 1e-6) return false;
  const ratio = dist3(lm[LM.THUMB_TIP], lm[LM.THUMB_MCP]) / base;
  const angle = angleDeg(lm[LM.THUMB_MCP], lm[LM.THUMB_IP], lm[LM.THUMB_TIP]);
  return ratio > THUMB_RATIO && angle > THUMB_MIN_ANGLE;
}

export function analyzeHand(lm) {
  const fingers = {
    thumb: isThumbExtended(lm),
    index: isExtended(lm, LM.INDEX_MCP, LM.INDEX_PIP, LM.INDEX_TIP),
    middle: isExtended(lm, LM.MIDDLE_MCP, LM.MIDDLE_PIP, LM.MIDDLE_TIP),
    ring: isExtended(lm, LM.RING_MCP, LM.RING_PIP, LM.RING_TIP),
    pinky: isExtended(lm, LM.PINKY_MCP, LM.PINKY_PIP, LM.PINKY_TIP)
  };
  const four = [fingers.index, fingers.middle, fingers.ring, fingers.pinky];
  const extendedCount = four.filter(Boolean).length;
  const fingerCount = extendedCount + (fingers.thumb ? 1 : 0); // 含拇指，共 5 根
  const state = extendedCount >= OPEN_MIN_EXTENDED ? 'open'
    : extendedCount <= CLOSED_MAX_EXTENDED ? 'closed'
      : 'neutral';
  return {
    fingers,
    extendedCount,
    fingerCount,
    state,
    open: state === 'open',
    closed: state === 'closed',
    palmY: lm[LM.WRIST].y,
    landmarks: lm
  };
}

// 「单指拨动」判定器：只看手上有几根手指是伸直的。
// 手指数由多变少 = 有一根手指落下 = 一次拨弦（下拨）；由少变多只是抬起，不发声。
// 这样单根手指上下点即可演奏，整手张开再握拳同样能触发（一次收起算一次拨弦）。
// 去抖时间比整手判定短：单指一次上下点很快，整手开合本来就慢。
export const FINGER_HOLD_MS = 60;
// 两次拨弦的最小间隔：手抖时手指连续落下会连拨好几个音，听感上糊成一片回音
export const MIN_STRUM_INTERVAL_MS = 150;

export class FingerStrumDetector {
  constructor() {
    this.count = -1;       // 基准手指数，-1 表示还没初始化
    this.candidate = null;
    this.candidateSince = 0;
    this.lastStrumAt = -1e9;
  }

  // 返回 null 或 { type:'strum', direction:'down' }
  update(analysis, now) {
    const c = analysis.extendedCount;
    if (this.count < 0) { this.count = c; return null; }  // 初始姿态只做基准
    if (c === this.count) { this.candidate = null; return null; }
    if (this.candidate !== c) { this.candidate = c; this.candidateSince = now; return null; }
    if (now - this.candidateSince < FINGER_HOLD_MS) return null;

    const prev = this.count;
    this.count = c;
    this.candidate = null;
    if (c < prev) {
      if (now - this.lastStrumAt < MIN_STRUM_INTERVAL_MS) return null;  // 太密，吞掉
      this.lastStrumAt = now;
      return { type: 'strum', direction: 'down' };
    }
    return null;
  }
}

// 「张开 / 闭合」状态机：只有稳定保持 HOLD_MS 之后的状态变化才算一次拨弦。
export class OpenCloseDetector {
  constructor() {
    this.state = 'unknown';
    this.candidate = null;
    this.candidateSince = 0;
    this.lastStable = null;
    this.lastStrumAt = -1e9;
  }

  // 一次完整开合（先张开再合拢回来）算一次拨弦，所以只在「开→合」时触发；
  // 「合→开」是抬起的那一半，不发声。这样左右各一次就是一个完整的拨弦动作。
  // 返回 null 或 { type:'strum', direction:'down' }
  update(analysis, now) {
    const target = analysis.state === 'neutral' ? null : analysis.state;
    if (target === null) {
      this.candidate = null;
      return null;
    }
    if (target === this.state) {
      this.candidate = null;
      this.lastStable = analysis;
      return null;
    }
    if (this.candidate !== target) {
      this.candidate = target;
      this.candidateSince = now;
      return null;
    }
    if (now - this.candidateSince < HOLD_MS) return null;

    const prev = this.state;
    this.state = target;
    this.candidate = null;
    this.lastStable = analysis;
    if (prev === 'unknown') return null; // 首次进入状态不算一次拨弦
    if (target === 'open' || prev !== 'open') return null; // 只在「开→合」这一半触发
    if (now - this.lastStrumAt < MIN_STRUM_INTERVAL_MS) return null; // 太密，吞掉
    this.lastStrumAt = now;
    return { type: 'strum', direction: 'down' };
  }
}
