// 跟弹播放器：按拍调度自动演奏，并在用户拨弦时做「跟弹」判定。
// 走 AudioContext 时钟，音符提前 0.25s 排程，避免 setTimeout 的抖动。

import { flattenSong } from './songs.js';
import { SCALE } from './mapping.js';

const LOOKAHEAD = 0.25;   // 提前排程窗口（秒）
const TOL_MIN = 0.30;     // 判定容差下限（秒）

export class SongPlayer {
  constructor(engine) {
    this.engine = engine;
    this.song = null;
    this.flat = null;
    this.bpm = 92;
    this.startTime = 0;
    this.nextIndex = 0;
    this.timer = null;
    this.playing = false;
    this.guide = true;          // 是否播放引导音
    this.onUpdate = null;       // 每帧回调
    this.onJudge = null;        // 判定结果回调
    this.hits = 0;
    this.missed = 0;
    this.combo = 0;
    this.bestCombo = 0;
    this.judged = new Set();    // 用户已弹对的音符
    this.hitSet = new Set();    // 弹对的音符
    this.passed = new Set();    // 已经过去的音符
    this.wrong = new Set();     // 弹错过但还允许重弹的音符
  }

  load(song, bpm) {
    this.stop();
    this.song = song;
    this.bpm = bpm || song.bpm;
    this.flat = flattenSong(song, this.bpm);
    this.resetStats();
    return this.flat;
  }

  resetStats() {
    this.hits = 0;
    this.missed = 0;
    this.combo = 0;
    this.bestCombo = 0;
    this.judged = new Set();
    this.hitSet = new Set();
    this.passed = new Set();
    this.wrong = new Set();
  }

  play() {
    if (!this.flat || !this.engine.ready) return false;
    this.stopTimer();
    this.nextIndex = 0;
    this.resetStats();
    this.startTime = this.engine.ctx.currentTime + 0.35;
    this.playing = true;
    this.timer = setInterval(() => this.tick(), 45);
    return true;
  }

  stop() {
    this.stopTimer();
    this.playing = false;
    if (this.onUpdate) this.onUpdate(this.state());
  }

  stopTimer() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  get position() {
    if (!this.playing || !this.engine.ctx) return 0;
    return Math.max(0, this.engine.ctx.currentTime - this.startTime);
  }

  tick() {
    if (!this.playing) return;
    const now = this.engine.ctx.currentTime;
    const notes = this.flat.notes;
    while (this.nextIndex < notes.length && notes[this.nextIndex].time <= now + LOOKAHEAD) {
      const n = notes[this.nextIndex];
      if (this.guide) {
        this.engine.pluck(SCALE[n.deg].freq, {
          delay: this.startTime + n.time - now,
          key: 'guide' + n.index,
          amp: 0.40,
          // 引导音余音压到 1 秒以内：密集音符才不会叠成一片回音
          sustain: Math.min(this.engine.sustain, 1.0)
        });
      }
      this.nextIndex++;
    }
    // 结算已经过去、用户又没弹对的音符
    const t = this.position;
    for (const n of notes) {
      if (t > n.time + n.dur && !this.passed.has(n.index)) {
        this.passed.add(n.index);
        if (!this.judged.has(n.index)) {
          if (!this.wrong.has(n.index)) {
            this.wrong.add(n.index);
            this.missed++;
          }
          this.combo = 0;
        }
      }
    }
    if (this.onUpdate) this.onUpdate(this.state());
  }

  // 当前该弹的音符：时间落在它的区间里（界面上高亮的就是这个）
  currentNote() {
    if (!this.flat) return null;
    const t = this.position;
    for (const n of this.flat.notes) {
      if (t >= n.time - 0.02 && t < n.time + n.dur) return n;
    }
    return null;
  }

  // 用户拨弦时判定：deg 是用户左手当前档位
  judge(deg) {
    if (!this.flat || !this.playing) return { result: 'idle' };
    const t = this.position;

    // 1) 优先判定「界面上正高亮的那个音」——用户看到啥就弹啥，判定必须和显示一致
    const cur = this.currentNote();
    if (cur && !this.judged.has(cur.index)) {
      if (cur.deg === deg) {
        this.judged.add(cur.index);
        this.hits++;
        this.hitSet.add(cur.index);
        this.combo++;
        this.bestCombo = Math.max(this.bestCombo, this.combo);
        const res = { result: 'hit', note: cur, combo: this.combo };
        if (this.onJudge) this.onJudge(res);
        return res;
      }
      // 音弹错了不占用这个音：还能再弹一次纠正过来
      this.combo = 0;
      if (!this.wrong.has(cur.index)) {
        this.wrong.add(cur.index);
        this.missed++;
      }
      const res = { result: 'miss', note: cur, expect: cur.deg, got: deg };
      if (this.onJudge) this.onJudge(res);
      return res;
    }

    // 2) 还没进到高亮音的区间：退一步找最近的、还没判过的音
    let target = null;
    let bestDiff = Infinity;
    for (const n of this.flat.notes) {
      if (this.judged.has(n.index)) continue;
      const diff = Math.abs(t - n.time);
      const tol = Math.max(TOL_MIN, n.dur * 0.5);
      if (diff <= tol && diff < bestDiff) { target = n; bestDiff = diff; }
    }
    if (!target) return { result: 'off' };
    if (target.deg === deg) {
      this.judged.add(target.index);
      this.hits++;
      this.hitSet.add(target.index);
      this.combo++;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      const res = { result: 'hit', note: target, combo: this.combo };
      if (this.onJudge) this.onJudge(res);
      return res;
    }
    this.combo = 0;
    if (!this.wrong.has(target.index)) {
      this.wrong.add(target.index);
      this.missed++;
    }
    const res = { result: 'miss', note: target, expect: target.deg, got: deg };
    if (this.onJudge) this.onJudge(res);
    return res;
  }

  state() {
    const cur = this.currentNote();
    return {
      playing: this.playing,
      song: this.song,
      bpm: this.bpm,
      position: this.position,
      current: cur,
      hits: this.hits,
      missed: this.missed,
      combo: this.combo,
      bestCombo: this.bestCombo,
      total: this.flat ? this.flat.notes.length : 0
    };
  }
}
