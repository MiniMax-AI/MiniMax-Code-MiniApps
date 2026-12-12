// 吉他音频引擎：Web Audio + AudioWorklet(Karplus-Strong) 实时合成。
// 负责：初始化音频图、拨一个音、扫一组音、静音。

export class GuitarEngine {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.ready = false;
    this.volume = 0.9;
    this.spread = 0.032;   // 扫弦时每根弦之间的间隔（秒）
    this.sustain = 1.5;    // 单音自然延音（秒），可在界面上调
  }

  async init() {
    if (this.ready) {
      if (this.ctx.state !== 'running') await this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('当前浏览器不支持 Web Audio API');
    this.ctx = new AC({ latencyHint: 'interactive' });
    await this.ctx.audioWorklet.addModule(new URL('./ks-worklet.js', import.meta.url).href);

    this.node = new AudioWorkletNode(this.ctx, 'ks-synth', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2]
    });

    // 音色后处理：木吉他箱体共鸣 + 高频收敛 + 限幅
    const body1 = this.ctx.createBiquadFilter();
    body1.type = 'peaking'; body1.frequency.value = 120; body1.Q.value = 0.8; body1.gain.value = 4;
    const body2 = this.ctx.createBiquadFilter();
    body2.type = 'peaking'; body2.frequency.value = 250; body2.Q.value = 0.9; body2.gain.value = 2.5;
    const air = this.ctx.createBiquadFilter();
    air.type = 'lowpass'; air.frequency.value = 5200; air.Q.value = 0.5;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 5;
    comp.attack.value = 0.005; comp.release.value = 0.25;
    const master = this.ctx.createGain();
    master.gain.value = this.volume;

    this.node.connect(body1);
    body1.connect(body2);
    body2.connect(air);
    air.connect(comp);
    comp.connect(master);
    master.connect(this.ctx.destination);

    this.master = master;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.ready = true;
  }

  get time() { return this.ctx ? this.ctx.currentTime : 0; }

  // freq: 频率(Hz)，opts: {amp, bright, sustain, key, delay}
  pluck(freq, opts = {}) {
    if (!this.ready) return;
    const when = this.ctx.currentTime + (opts.delay || 0);
    this.node.port.postMessage({
      type: 'pluck',
      id: opts.key || ('n' + Math.round(when * 1000)),
      freq,
      amp: opts.amp == null ? 0.55 : opts.amp,
      bright: opts.bright == null ? 0.62 : opts.bright,
      sustain: opts.sustain == null ? this.sustain : opts.sustain
    });
  }

  // 一次拨一组音：notes = [{freq,name}]，direction 决定扫弦方向
  strum(notes, direction = 'down', opts = {}) {
    if (!this.ready || !notes.length) return;
    const order = notes.slice();
    if (direction === 'up') order.reverse();
    order.forEach((n, i) => {
      this.pluck(n.freq, {
        delay: i * this.spread,
        amp: (opts.amp == null ? 0.5 : opts.amp) * (opts.fade == null ? 1 : opts.fade),
        bright: opts.bright,
        sustain: opts.sustain,
        key: (opts.keyPrefix || 's') + (n.name || i) + '_' + i
      });
    });
  }

  muteAll() {
    if (this.ready) this.node.port.postMessage({ type: 'muteAll' });
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  // 余音时长（秒）：只影响之后新拨的音
  setSustain(v) {
    this.sustain = Math.max(0.3, Number(v) || 1.5);
    return this.sustain;
  }
}
