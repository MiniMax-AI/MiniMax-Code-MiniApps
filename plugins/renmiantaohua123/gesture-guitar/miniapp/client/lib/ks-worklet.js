// Karplus-Strong 拨弦合成器，跑在 AudioWorklet 音频线程里。
// 每根弦 = 一个环形延迟线 + 二阶平均低通 + 阻尼，逐采样迭代。
// 这样能避开 Web Audio 在反馈回路里对 DelayNode 最小延迟(128采样)的限制，
// 低音弦和高音弦都能得到准确的长度。

class KSSynth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = new Map();
    this.seq = 0;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === 'pluck') {
        const id = d.id || ('v' + (++this.seq));
        this.voices.set(id, this.createVoice(d));
      } else if (d.type === 'mute') {
        const v = this.voices.get(d.id);
        if (v) v.muting = true;
      } else if (d.type === 'muteAll') {
        for (const v of this.voices.values()) v.muting = true;
      }
    };
  }

  createVoice(d) {
    const freq = Math.max(20, d.freq || 110);
    const N = Math.max(2, Math.round(sampleRate / freq));
    const buf = new Float32Array(N);
    // 激励信号：低通白噪声，模拟拨片/指尖的拨弦
    let prev = 0;
    for (let i = 0; i < N; i++) {
      const white = Math.random() * 2 - 1;
      prev = prev * 0.55 + white * 0.45;
      buf[i] = prev;
    }
    let peak = 0;
    for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(buf[i]));
    if (peak > 0) for (let i = 0; i < N; i++) buf[i] /= peak;

    // 每采样阻尼：由目标延音时间反推。
    // 前 90% 时间指数衰减，最后 10% 强制快速归零 —— 避免声音在末尾拖出一条长尾巴。
    const life = Math.max(0.2, d.sustain || 1.5);
    const decay = Math.pow(0.0004, 1 / (sampleRate * life * 0.9));

    return {
      buf, idx: 0,
      amp: d.amp == null ? 0.6 : d.amp,
      bright: d.bright == null ? 0.62 : d.bright,
      decay,
      lifeSamples: Math.round(sampleRate * life),
      age: 0,
      muting: false,
      checkCounter: 0,
      dead: false
    };
  }

  process(inputs, outputs) {
    const outL = outputs[0] && outputs[0][0];
    if (!outL) return true;
    const outR = outputs.length > 1 && outputs[0][1] ? outputs[0][1] : outL;
    outL.fill(0);
    if (outR !== outL) outR.fill(0);

    for (const [id, v] of this.voices) {
      const N = v.buf.length;
      const buf = v.buf;
      let idx = v.idx;
      const bright = v.bright;
      v.age += outL.length;
      // 末段强制归零：到寿命末端后每采样只留 0.9，声音干脆断掉，不留拖尾
      const inTail = v.age > v.lifeSamples * 0.9;
      let damp = v.muting ? v.decay * 0.992 : v.decay;
      if (inTail) damp = 0.9;
      for (let i = 0; i < outL.length; i++) {
        const cur = buf[idx];
        const nxt = buf[idx + 1 === N ? 0 : idx + 1];
        const avg = (cur + nxt) * 0.5;
        const filtered = avg * bright + cur * (1 - bright);
        buf[idx] = filtered * damp;
        idx = idx + 1 === N ? 0 : idx + 1;
        outL[i] += cur * v.amp;
        if (outR !== outL) outR[i] += cur * v.amp * 0.94; // 轻微立体声展宽
      }
      v.idx = idx;

      // 定期检查能量，能量耗尽就回收这个声部
      if ((v.checkCounter += outL.length) > 4096) {
        v.checkCounter = 0;
        let peak = 0;
        for (let i = 0; i < N; i += 8) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
        if (peak * v.amp < 1e-4) v.dead = true;
      }
      if (v.dead) this.voices.delete(id);
    }
    return true;
  }
}

registerProcessor('ks-synth', KSSynth);
