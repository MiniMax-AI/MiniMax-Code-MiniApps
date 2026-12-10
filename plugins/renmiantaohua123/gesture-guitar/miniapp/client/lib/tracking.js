// 摄像头 + MediaPipe 手部追踪封装。
// 模型和 wasm 都放在本地 vendor/ 目录，断网也能跑。

import { FilesetResolver, HandLandmarker } from '../vendor/vision_bundle.mjs';
import { analyzeHand, OpenCloseDetector, FingerStrumDetector } from './gestures.js';

export async function openCamera(video) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前环境不支持摄像头采集（需要 https 或 localhost）');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: 'user' },
    audio: false
  });
  video.srcObject = stream;
  await video.play();
  return stream;
}

export class HandTracker {
  constructor() {
    this.landmarker = null;
    // 每只手两套判定器：整手开合 / 单指拨动，运行时按设置切换
    this.detectors = {
      left: { palm: new OpenCloseDetector(), finger: new FingerStrumDetector() },
      right: { palm: new OpenCloseDetector(), finger: new FingerStrumDetector() }
    };
    this.delegate = null;
  }

  async load() {
    const fileset = await FilesetResolver.forVisionTasks(new URL('../vendor/wasm', import.meta.url).href);
    const modelAssetPath = new URL('../vendor/hand_landmarker.task', import.meta.url).href;
    const make = (delegate) => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath, delegate },
      numHands: 2,
      runningMode: 'VIDEO',
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5
    });
    try {
      this.landmarker = await make('GPU');
      this.delegate = 'GPU';
    } catch (err) {
      console.warn('[tracker] GPU 不可用，回退 CPU：', err);
      this.landmarker = await make('CPU');
      this.delegate = 'CPU';
    }
    return this.delegate;
  }

  // 返回 { hands: [{side, analysis, score}], events: [{side, direction}] }
  // gesture: 'finger' 单指拨动（默认）| 'palm' 整手开合
  detect(video, now, swapHands, gesture = 'finger') {
    const res = this.landmarker.detectForVideo(video, now);
    const hands = [];
    const events = [];
    const lms = res.landmarks || [];
    const handed = res.handedness || res.handednesses || [];

    for (let i = 0; i < lms.length; i++) {
      const cat = handed[i] && handed[i][0];
      let side = cat ? String(cat.categoryName || '').toLowerCase() : '';
      if (side !== 'left' && side !== 'right') side = 'right';
      if (swapHands) side = side === 'left' ? 'right' : 'left';

      const analysis = analyzeHand(lms[i]);
      const det = this.detectors[side][gesture] || this.detectors[side].finger;
      const ev = det.update(analysis, now);
      if (ev) events.push({ side, direction: ev.direction });

      hands.push({ side, analysis, score: cat ? cat.score : 0 });
    }
    return { hands, events };
  }
}
