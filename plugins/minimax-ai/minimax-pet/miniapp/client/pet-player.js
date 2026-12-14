// Codex-compatible atlas player. Zero dependencies; no DOM access at import time.
// Desktop playback: three action cycles, then slow idle; explicit loop is for previews.

export const CELL = { width: 192, height: 208, columns: 8 };

export const STATES = ['idle', 'running-right', 'running-left', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review'];

const frames = (count, ms, last) => [...Array(count - 1).fill(ms), last];

/** @type {Record<string, { row: number, durations: number[] }>} */
export const ANIMATIONS = {
  idle: { row: 0, durations: [1680, 660, 660, 840, 840, 1920] },
  'running-right': { row: 1, durations: frames(8, 120, 220) },
  'running-left': { row: 2, durations: frames(8, 120, 220) },
  waving: { row: 3, durations: frames(4, 140, 280) },
  jumping: { row: 4, durations: frames(5, 140, 280) },
  failed: { row: 5, durations: frames(8, 140, 240) },
  waiting: { row: 6, durations: frames(6, 150, 260) },
  running: { row: 7, durations: frames(6, 120, 220) },
  review: { row: 8, durations: frames(6, 150, 280) },
};

const ATLAS_WIDTH = CELL.width * CELL.columns; // 1536
const ROWS = { 1: 9, 2: 11 };
const LOOK_ROW = 9;
const ALPHA_THRESHOLD = 24;
const FAST_BLINK = [42, 55, 48];
const CHAO_YIN_IDLE = [1700, 850, 1670, ...FAST_BLINK];
const CHAO_YIN_EYES = { x: 63, y: 69, width: 70, height: 25 };
const CHAO_YIN_IDS = new Set(['chao-yin-soundwave-teacher-smooth', 'octopus-chao-yin']);
const ACTIVITY_COLUMNS = 12;
const ACTIVITY_ROWS = 11;
const BASE_POSES = { thinking: 'running', typing: 'running', held: 'idle' };
const IDLE_ACTIONS = ['coffee', 'doze', 'music'];
const IDLE_AFTER = { coffee: 'idle', doze: 'sleeping', sleeping: 'stretch', wake: 'stretch', music: 'idle' };
const WORK_STATES = new Set(['thinking', 'typing', 'waiting', 'running']);
const SLEEP_ROUNDS = 24; // 24 breathing cycles of 2.5 seconds.
const MUSIC_NOD_COUNT = 6;
const MUSIC_NODS = Array.from({ length: MUSIC_NOD_COUNT }, () => [4, 5, 6, 5]).flat();
const MUSIC_NOD_TIMES = Array.from({ length: MUSIC_NOD_COUNT }, () => [175, 165, 175, 165]).flat();
const ACTIVITY_ANIMATIONS = {
  thinking: { row: 0, durations: [470, 390, 450, 430] },
  glance: { row: 1, durations: [85, 95, 95, 100] },
  typing: { row: 2, durations: [105, 110, 105, 110] },
  coffee: { row: 3, durations: [160, 210, 250, 330, 550, 280, 550, 300, 250, 650, 250, 180] },
  doze: { row: 4, durations: [230, 330] },
  review: { row: 5, durations: [135, 150, 220, 175] },
  held: { row: 6, durations: Array(ACTIVITY_COLUMNS).fill(72) },
  sleeping: { row: 7, durations: [208, 208, 209, 208, 208, 209, 208, 208, 209, 208, 208, 209] },
  stretch: { row: 8, durations: [130, 145, 175, 180, 210, 220, 285, 450, 415, 360, 235, 195] },
  music: {
    row: 9,
    sequence: [0, 1, 2, 3, ...MUSIC_NODS, 8, 9, 10, 11],
    durations: [105, 110, 120, 135, ...MUSIC_NOD_TIMES, 145, 130, 100, 75],
  },
  wake: { row: 10, durations: [36, 50, 58, 64, 75, 75, 78, 75] },
};

/** 1536×1872 → 1, 1536×2288 → 2, otherwise null. */
export function atlasVersionFromSize(width, height) {
  if (width !== ATLAS_WIDTH) return null;
  if (height === ROWS[1] * CELL.height) return 1;
  if (height === ROWS[2] * CELL.height) return 2;
  return null;
}

function petError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const isNonEmptyString = (v) => typeof v === 'string' && v.length > 0;

function validatePetJson(petJson) {
  if (!petJson || typeof petJson !== 'object' || Array.isArray(petJson)) {
    throw petError('pet_json_invalid', 'pet.json must be a JSON object');
  }
  for (const key of ['id', 'displayName', 'spritesheetPath']) {
    if (!isNonEmptyString(petJson[key])) throw petError('pet_json_invalid', `pet.json "${key}" must be a non-empty string`);
  }
  if (petJson.description !== undefined && typeof petJson.description !== 'string') {
    throw petError('pet_json_invalid', 'pet.json "description" must be a string');
  }
  const v = petJson.spriteVersionNumber;
  if (v !== undefined && v !== 1 && v !== 2) {
    throw petError('pet_json_invalid', `pet.json "spriteVersionNumber" must be 1 or 2 (got ${JSON.stringify(v)})`);
  }
  return v === 2 ? 2 : 1;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(petError('sprite_unreadable', `Could not load spritesheet: ${url}`));
    image.src = url;
  });
}

/**
 * @typedef {{ spriteUrl: string, image: HTMLImageElement }} Atlas
 * @typedef {Atlas & { id: string, displayName: string, description: string, version: 1|2, activityAtlas: Atlas|null }} LoadedPet
 * @param {any} petJson parsed pet.json object
 * @param {string} spriteUrl directly loadable image URL (http(s):, blob:, data:)
 * @returns {Promise<LoadedPet>}
 */
export async function loadPetFromParts(petJson, spriteUrl) {
  const declared = validatePetJson(petJson);
  const image = await loadImage(spriteUrl);
  const { naturalWidth: w, naturalHeight: h } = image;
  const actual = atlasVersionFromSize(w, h);
  if (actual === null) {
    throw petError('sprite_size_invalid', `Spritesheet is ${w}×${h}; expected 1536×1872 (v1) or 1536×2288 (v2)`);
  }
  if (actual !== declared) {
    throw petError('sprite_version_mismatch', `pet.json declares v${declared} but spritesheet size ${w}×${h} is v${actual}`);
  }
  let activityAtlas = null;
  if (CHAO_YIN_IDS.has(petJson.id)) {
    const url = new URL('./pets/chao-yin-activity.png', import.meta.url).href;
    const activityImage = await loadImage(url);
    if (activityImage.naturalWidth !== ACTIVITY_COLUMNS * CELL.width ||
        activityImage.naturalHeight !== ACTIVITY_ROWS * CELL.height) {
      throw petError('sprite_size_invalid', 'Chao Yin activity spritesheet has invalid dimensions');
    }
    activityAtlas = { spriteUrl: url, image: activityImage };
  }
  return {
    id: petJson.id,
    displayName: petJson.displayName,
    description: petJson.description ?? '',
    spriteUrl,
    version: actual,
    image,
    activityAtlas,
  };
}

/** @param {string} petJsonUrl @returns {Promise<LoadedPet>} */
export async function loadPet(petJsonUrl) {
  const absolute = new URL(petJsonUrl, globalThis.document?.baseURI ?? globalThis.location?.href).href;
  let text;
  try {
    const res = await fetch(absolute);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch (cause) {
    throw petError('pet_json_unreadable', `Could not fetch ${absolute}: ${cause.message}`);
  }
  let petJson;
  try {
    petJson = JSON.parse(text);
  } catch (cause) {
    throw petError('pet_json_invalid', `pet.json is not valid JSON: ${cause.message}`);
  }
  validatePetJson(petJson);
  return loadPetFromParts(petJson, new URL(petJson.spritesheetPath, absolute).href);
}

// One ImageData per sprite image, shared across players. Value null = sampling unavailable (tainted etc.).
const pixelCache = new WeakMap();

function pixelsFor(image) {
  if (!pixelCache.has(image)) {
    let pixels = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      pixels = null;
    }
    pixelCache.set(image, pixels);
  }
  return pixelCache.get(image);
}

const assertState = (state) => {
  if (!STATES.includes(state) && !Object.hasOwn(BASE_POSES, state)) throw new RangeError(`Unknown pet state: ${state}`);
};

export class SpritePlayer {
  /** @param {HTMLElement} element empty element; player owns its width/height/background-* */
  constructor(element, { scale = 1, idleVariety = false, onStretchEnd } = {}) {
    this._el = element;
    this._pet = null;
    this._scale = clampScale(scale);
    this._reduced = false;
    this._lookIndex = null;
    this._blinkTimer = null;
    this._blinkStep = null;
    this._eyelids = null;
    this._state = 'idle'; // requested semantic state, independent of the rendered pose
    this._pose = 'idle';
    this._loop = false;
    this._repeat = 3;
    this._round = 0;
    this._idleVariety = idleVariety;
    this._onStretchEnd = onStretchEnd;
    this._nextIdleAction = 0;
    this._transientThen = null;
    this._afterStretch = null;
    this._dragTrack = null;
    this._hoverTrack = null;
    this._col = 0;
    this._resolve = null; // pending transient resolver
    this._timer = null;
    this._due = 0;
    this._remaining = null; // ms left on the current frame while paused (hidden)
    this._destroyed = false;
    this._onVisibility = () => this._handleVisibility();
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  /** @param {LoadedPet} loadedPet */
  setPet(loadedPet) {
    if (this._destroyed) return;
    this._clearBlink();
    this._hoverTrack = null;
    this._pet = loadedPet;
    if (loadedPet.version !== 2) this._lookIndex = null;
    this._restart();
  }

  get state() { return this._state; }

  /** Actual rendered pose; 'look' denotes the v2 static direction override. */
  get pose() {
    if (this._reduced) return this._state;
    return this._lookIndex === null ? this._pose : 'look';
  }

  get frame() {
    if (this._reduced) return { row: this._animation(this._state).row, col: 0 };
    if (this._lookIndex !== null) return { row: LOOK_ROW + Math.floor(this._lookIndex / 8), col: this._lookIndex % 8 };
    const { row, sequence } = this._animation(this._pose);
    return { row, col: sequence?.[this._col] ?? this._col };
  }

  get supportsLook() { return this._pet?.version === 2; }
  get isSleeping() { return this._pose === 'doze' || this._pose === 'sleeping'; }
  get _hasShortBlink() { return CHAO_YIN_IDS.has(this._pet?.id); }

  /**
   * Request a normal playback track. Non-idle actions play three cycles, then
   * render slow idle while `state` retains the request. Callers deduplicate
   * their task/event identity; an explicit repeat call intentionally restarts.
   * @returns {Promise<void>} resolves immediately
   */
  play(state, { loop = false, glance = false } = {}) {
    assertState(state);
    if (this._destroyed) return Promise.resolve();
    this._settle();
    this._hoverTrack = null;
    const nextPose = glance && state === 'typing' && this._pet?.activityAtlas && !this._reduced ? 'glance' : state;
    if (!this._dragTrack && (this._pose === 'wake' || this._pose === 'stretch')) {
      this._state = state;
      this._loop = !!loop;
      if (state !== 'typing' || this._afterStretch !== 'glance') this._afterStretch = nextPose;
      return Promise.resolve();
    }
    const wasSleeping = this.isSleeping && !this._dragTrack;
    if (wasSleeping && !WORK_STATES.has(state)) {
      this._state = state;
      this._loop = !!loop;
      return Promise.resolve();
    }
    this._setNormal(state, loop);
    if (wasSleeping) this._afterStretch = nextPose;
    this._restart(wasSleeping ? 'wake' : nextPose);
    return Promise.resolve();
  }

  wakeFromSleep() {
    if (!this.isSleeping || this._destroyed) return false;
    this._afterStretch = 'idle';
    this._restart('wake');
    return true;
  }

  playDrag(state) {
    this.stopHoverJump();
    this.skipStretch();
    this._dragTrack ??= this._captureTrack();
    return this.play(state, { loop: true });
  }

  skipStretch() {
    if (this._pose !== 'stretch') return;
    const next = this._afterStretch ?? 'idle';
    this._afterStretch = null;
    this._restart(next);
  }

  resumeAfterDrag() {
    if (!this._dragTrack || this._destroyed) return;
    this._restoreTrack(this._dragTrack);
    this._dragTrack = null;
  }

  playHoverJump() {
    if (this._destroyed || this._reduced || this._hoverTrack || this._lookIndex !== null ||
        this.isSleeping || this._pose === 'wake' || this._pose === 'stretch') return;
    this._hoverTrack = this._captureTrack();
    this._restart('jumping');
  }

  stopHoverJump() {
    if (!this._hoverTrack || this._destroyed) return;
    this._restoreTrack(this._hoverTrack);
    this._hoverTrack = null;
  }

  /**
   * Temporary action, then a normal track for `then`. Resolves when the action
   * finishes or is interrupted. Reduced motion / no loaded pet finishes it
   * immediately so callers never wait for a non-existent animation timer.
   * @returns {Promise<void>}
   */
  playTransient(state, { then = 'idle', repeat = 3 } = {}) {
    assertState(state);
    assertState(then);
    if (!Number.isSafeInteger(repeat) || repeat < 1) throw new RangeError('repeat must be a positive integer');
    if (this._destroyed) return Promise.resolve();
    this._settle();
    this._state = state;
    this._loop = false;
    this._repeat = repeat;
    this._transientThen = then;
    const done = new Promise((resolve) => { this._resolve = resolve; });
    this._restart();
    return done;
  }

  look(angleDegOrNull) {
    if (this._destroyed || !this.supportsLook) return;
    if (angleDegOrNull === null || angleDegOrNull === undefined || !Number.isFinite(angleDegOrNull)) {
      if (this._lookIndex === null) return;
      this._lookIndex = null;
      this._clearBlink();
      this._render();
      if (this._pet && !this._reduced) this._schedule(this._remaining ?? this._durations()[this._col]);
      return;
    }
    if (this.isSleeping || this._pose === 'wake' || this._pose === 'stretch') return;
    const index = ((Math.round(angleDegOrNull / 22.5) % 16) + 16) % 16;
    if (this._lookIndex === index) return;
    const wasLooking = this._lookIndex !== null;
    this._lookIndex = index;
    if (!wasLooking) {
      const remaining = this._frameTimeLeft();
      this._stopTimer();
      if (this._transientThen !== null) this._finishTransient();
      else this._remaining = remaining;
      this._scheduleBlink();
    }
    this._render();
  }

  setScale(scale) {
    this._scale = clampScale(scale);
    this._render();
  }

  setReducedMotion(enabled) {
    if (this._destroyed || this._reduced === !!enabled) return;
    this._reduced = !!enabled;
    this.stopHoverJump();
    this._restart();
  }

  isOpaqueAt(clientX, clientY) {
    if (!this._pet || this._destroyed) return false;
    const rect = this._el.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return false;
    const pixels = pixelsFor((this._displayedActivityAtlas() ?? this._pet).image);
    if (!pixels) return true; // bounding-box fallback
    const { row, col } = this.frame;
    const px = col * CELL.width + Math.min(CELL.width - 1, Math.floor((x * CELL.width) / rect.width));
    const py = row * CELL.height + Math.min(CELL.height - 1, Math.floor((y * CELL.height) / rect.height));
    return pixels.data[(py * pixels.width + px) * 4 + 3] > ALPHA_THRESHOLD;
  }

  destroy() {
    if (this._destroyed) return;
    this._clearBlink();
    this._eyelids?.remove();
    this._stopTimer();
    this._settle();
    document.removeEventListener('visibilitychange', this._onVisibility);
    const s = this._el.style;
    for (const prop of ['width', 'height', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat']) s[prop] = '';
    this._destroyed = true;
    this._pet = null;
  }

  // --- internals ---

  _settle() {
    const resolve = this._resolve;
    this._resolve = null;
    resolve?.();
  }

  _stopTimer() {
    clearTimeout(this._timer);
    this._timer = null;
    this._remaining = null;
  }

  _frameTimeLeft() { return this._timer === null ? this._remaining : Math.max(0, this._due - performance.now()); }

  _captureTrack() {
    return {
      _state: this._state, _pose: this._pose, _loop: this._loop,
      _round: this._round, _col: this._col, _repeat: this._repeat,
      _afterStretch: this._afterStretch,
      _remaining: this._frameTimeLeft(),
    };
  }

  _restoreTrack(track) {
    this._stopTimer();
    Object.assign(this, track);
    this._render();
    if (this._pet && !this._reduced && this._lookIndex === null) {
      this._schedule(this._remaining ?? this._durations()[this._col]);
    }
  }

  _setNormal(state, loop = false) {
    this._state = state;
    this._pose = state;
    this._loop = !!loop;
    this._repeat = 3;
    this._round = 0;
    this._transientThen = null;
    this._afterStretch = null;
    this._col = 0;
  }

  _finishTransient() {
    const then = this._transientThen;
    if (then === null) return;
    this._setNormal(then);
    this._settle();
  }

  /** Rebuild a track from its first frame. */
  _restart(pose = this._state) {
    this._stopTimer();
    this._pose = pose;
    this._round = 0;
    this._col = 0;
    if (!this._pet || this._reduced || this._lookIndex !== null) {
      if (this._transientThen !== null) this._finishTransient();
      if (this._reduced) this._clearBlink();
      else this._scheduleBlink();
      this._render();
      return;
    }
    this._render();
    this._schedule(this._durations()[0]);
  }

  _animation(state) {
    if (this._pet?.activityAtlas && Object.hasOwn(ACTIVITY_ANIMATIONS, state)) return ACTIVITY_ANIMATIONS[state];
    return ANIMATIONS[BASE_POSES[state] ?? state];
  }

  _displayedActivityAtlas() {
    const state = this._reduced ? this._state : this._pose;
    return (this._reduced || this._lookIndex === null) && Object.hasOwn(ACTIVITY_ANIMATIONS, state)
      ? this._pet?.activityAtlas : null;
  }

  _durations() { return this._pose === 'idle' && this._hasShortBlink ? CHAO_YIN_IDLE : this._animation(this._pose).durations; }

  _clearBlink() {
    clearTimeout(this._blinkTimer);
    this._blinkTimer = this._blinkStep = null;
    if (this._eyelids) this._eyelids.hidden = true;
  }

  _scheduleBlink(delay = 3900) {
    if (this._blinkTimer !== null || !this._hasShortBlink || this._lookIndex === null || this._reduced || document.hidden) return;
    this._blinkTimer = setTimeout(() => {
      this._blinkTimer = null;
      this._blinkStep = this._blinkStep === null ? 0 : this._blinkStep + 1;
      if (this._blinkStep === FAST_BLINK.length) this._blinkStep = null;
      this._paintBlink();
      this._scheduleBlink(this._blinkStep === null ? 3900 : FAST_BLINK[this._blinkStep]);
    }, delay);
  }

  _paintBlink() {
    if (this._blinkStep === null) {
      if (this._eyelids) this._eyelids.hidden = true;
      return;
    }
    if (!this._eyelids) {
      this._eyelids = this._el.ownerDocument.createElement('span');
      this._eyelids.className = 'pet-blink-overlay';
      this._eyelids.setAttribute('aria-hidden', 'true');
      this._el.append(this._eyelids);
    }
    const { x, y, width, height } = CHAO_YIN_EYES, scale = this._scale;
    const style = this._eyelids.style;
    style.left = `${x * scale}px`;
    style.top = `${y * scale}px`;
    style.width = `${width * scale}px`;
    style.height = `${height * scale}px`;
    style.backgroundImage = this._el.style.backgroundImage;
    style.backgroundSize = this._el.style.backgroundSize;
    style.backgroundPosition = `-${((this._blinkStep + 3) * CELL.width + x) * scale}px -${y * scale}px`;
    this._eyelids.hidden = false;
  }

  _schedule(ms) {
    if (document.hidden) {
      this._remaining = ms;
      return;
    }
    this._remaining = null;
    this._due = performance.now() + ms;
    this._timer = setTimeout(() => this._tick(), ms);
  }

  _tick() {
    this._timer = null;
    if (this._destroyed) return;
    const previousPose = this._pose;
    this._col += 1;
    if (this._col >= this._durations().length) {
      this._col = 0;
      if (!this._hoverTrack) {
        this._advanceRound();
      }
    }
    this._render();
    this._schedule(this._durations()[this._col]);
    if (previousPose === 'stretch' && this._pose !== 'stretch') this._onStretchEnd?.();
  }

  _advanceRound() {
    this._round += 1;
    if (this._pose === 'sleeping' && this._round < SLEEP_ROUNDS) return;
    const next = this._pose === 'glance' ? this._state
      : this._pose === 'stretch' ? (this._afterStretch ?? 'idle')
      : IDLE_AFTER[this._pose];
    if (next) {
      if (this._pose === 'stretch') this._afterStretch = null;
      this._pose = next;
      this._round = 0;
    } else if (this._pose === 'idle' && this._idleVariety && this._pet?.activityAtlas &&
        !WORK_STATES.has(this._state) && this._round >= 3) {
      this._pose = IDLE_ACTIONS[this._nextIdleAction++ % IDLE_ACTIONS.length];
      this._round = 0;
    } else if (this._pose !== 'idle' && !this._loop && this._round >= this._repeat) {
      if (this._transientThen !== null) this._finishTransient();
      else { this._pose = 'idle'; this._round = 0; }
    }
  }

  _handleVisibility() {
    if (this._destroyed) return;
    if (this._lookIndex !== null) {
      if (document.hidden) this._clearBlink();
      else this._scheduleBlink();
      return;
    }
    if (document.hidden) {
      this._clearBlink();
      if (this._timer === null) return;
      clearTimeout(this._timer);
      this._timer = null;
      this._remaining = Math.max(0, this._due - performance.now());
    } else if (this._remaining !== null) {
      const ms = this._remaining;
      this._remaining = null;
      this._schedule(ms);
    } else this._scheduleBlink();
  }

  _render() {
    if (!this._pet || this._destroyed) return;
    const k = this._scale;
    const { row, col } = this.frame;
    const s = this._el.style;
    const activityAtlas = this._displayedActivityAtlas();
    const columns = activityAtlas ? ACTIVITY_COLUMNS : CELL.columns;
    const rows = activityAtlas ? ACTIVITY_ROWS : ROWS[this._pet.version];
    s.width = `${CELL.width * k}px`;
    s.height = `${CELL.height * k}px`;
    s.backgroundImage = `url("${(activityAtlas ?? this._pet).spriteUrl}")`;
    s.backgroundRepeat = 'no-repeat';
    s.backgroundSize = `${columns * CELL.width * k}px ${rows * CELL.height * k}px`;
    s.backgroundPosition = `-${col * CELL.width * k}px -${row * CELL.height * k}px`;
    this._paintBlink();
  }
}

function clampScale(scale) {
  const n = Number(scale);
  return Number.isFinite(n) ? Math.min(1.5, Math.max(0.5, n)) : 1;
}
