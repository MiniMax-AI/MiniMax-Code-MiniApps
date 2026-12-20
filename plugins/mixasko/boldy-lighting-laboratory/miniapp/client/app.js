// Boldy Lighting Laboratory — Mini App client (WSH-46 isolated prototype, research only).
// Three.js r170 lab on the pinned Boldy LOD1 asset, wrapped in the MiniMax Code Mini App shell with
// a "saved lighting recipes" store owned by the Node service (context.dataDir).
import * as THREE from 'three';
import { OrbitControls } from './lib/addons/controls/OrbitControls.js';
import { GLTFLoader } from './lib/addons/loaders/GLTFLoader.js';
import { PRESETS, GROUND_COLOR, MATERIAL, CAMERA_VIEWS } from './presets.js';
import { MORPH_DATA, MORPH_NOTE } from './morph-data.js';

const DEG = Math.PI / 180;
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r4 = (v) => +Number(v).toFixed(4);
const vec = (v) => [r4(v.x), r4(v.y), r4(v.z)];
const hex = (c) => '#' + c.getHexString();
const params = new URLSearchParams(location.search);

const SHADOW_BIAS_DEFAULT = -0.0005;
const SHADOW_NORMALBIAS_DEFAULT = 0.025;
const ASSET_URL = new URL('./boldy/boldy-lod1.glb', import.meta.url).href;
const PREFS_KEY = 'boldy-lighting-laboratory:view-v1';

// ---------- theme (prefers-color-scheme; optional ?theme=light|dark override) ----------
const themeQuery = params.get('theme');
const themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function applyTheme() {
  const t = themeQuery === 'dark' || themeQuery === 'light' ? themeQuery : (themeMedia && themeMedia.matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = t;
}
applyTheme();
if (themeMedia && themeMedia.addEventListener) themeMedia.addEventListener('change', () => { if (!themeQuery) applyTheme(); });

// ---------- renderer / scene / camera ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#141821');

const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;
controls.minDistance = 0.22;
controls.maxDistance = 9;
controls.maxPolarAngle = Math.PI * 0.96;
controls.enablePan = true;
controls.screenSpacePanning = true;

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(2.4, 72),
  new THREE.MeshStandardMaterial({ color: GROUND_COLOR, roughness: 0.95, metalness: 0.0 })
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = 0;
ground.receiveShadow = true;
scene.add(ground);

const lightRoot = new THREE.Group();
const markerRoot = new THREE.Group();
scene.add(lightRoot);
scene.add(markerRoot);

// ---------- state ----------
let currentPreset = PRESETS[0];
const state = {
  presetId: null,
  exposure: 1.0,
  ambient: { color: '#ffffff', ground: '#444444', intensity: 1.0 },
  key: { azimuth: 0, elevation: 45, intensity: 1.0, color: '#ffffff' },
  fillIntensity: 0.3,
  paused: false,
  flickerEnabled: true,
  shadowsEnabled: true,
  markers: true,
  shadowBias: SHADOW_BIAS_DEFAULT,
  shadowNormalBias: SHADOW_NORMALBIAS_DEFAULT,
  head: { yaw: 0, pitch: 0 },
  morphs: {},
  selectedMorph: 24,
  view: 'bust',
  time: 0,
  frame: 0,
};

let skinned = null;
let bodyMat = null;
let headBone = null;
let headRestQ = new THREE.Quaternion();
let headParentQ = new THREE.Quaternion();
let geometryFacts = null;
let assetNote = '';

let rig = { hemi: null, key: null, fill: null, accents: [], entries: [], flickers: [], keyEntry: null, fillEntry: null };

function posFor(spec) {
  const aim = spec.aim;
  const a = (spec.azimuth ?? 0) * DEG;
  const e = (spec.elevation ?? 0) * DEG;
  const r = spec.radius ?? 3;
  return new THREE.Vector3(
    aim[0] + r * Math.cos(e) * Math.sin(a),
    aim[1] + r * Math.sin(e),
    aim[2] + r * Math.cos(e) * Math.cos(a)
  );
}

function clearRoot(root) {
  for (let i = root.children.length - 1; i >= 0; i--) {
    const c = root.children[i];
    root.remove(c);
    if (c.isMesh) {
      if (c.geometry) c.geometry.dispose();
      if (c.material) c.material.dispose();
    }
  }
}

function addLight(role, spec, id, index) {
  let light;
  const baseIntensity = spec.intensity;
  const color = new THREE.Color(spec.color);
  if (spec.type === 'directional') {
    light = new THREE.DirectionalLight(color, baseIntensity);
    light.position.copy(posFor(spec));
    light.target.position.set(spec.aim[0], spec.aim[1], spec.aim[2]);
    lightRoot.add(light.target);
    if (spec.castShadow && state.shadowsEnabled) {
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      const c = light.shadow.camera;
      c.left = -1.25; c.right = 1.25; c.top = 1.35; c.bottom = -1.35; c.near = 0.05; c.far = 9.0;
      c.updateProjectionMatrix();
      light.shadow.radius = spec.shadowRadius ?? 2;
    }
  } else if (spec.type === 'spot') {
    light = new THREE.SpotLight(color, baseIntensity, 0, spec.angle ?? 0.5, spec.penumbra ?? 0.5, 2);
    light.position.copy(posFor(spec));
    light.target.position.set(spec.aim[0], spec.aim[1], spec.aim[2]);
    lightRoot.add(light.target);
    if (spec.castShadow && state.shadowsEnabled) {
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      light.shadow.camera.near = 0.2; light.shadow.camera.far = 12;
      light.shadow.focus = 1;
      light.shadow.radius = spec.shadowRadius ?? 3;
    }
  } else if (spec.type === 'point') {
    light = new THREE.PointLight(color, baseIntensity, 0, 2);
    light.position.copy(posFor(spec));
    if (spec.castShadow && state.shadowsEnabled) {
      light.castShadow = true;
      const ms = spec.shadowMapSize ?? 512;
      light.shadow.mapSize.set(ms, ms);
      light.shadow.camera.near = 0.05; light.shadow.camera.far = 12;
      light.shadow.radius = spec.shadowRadius ?? 2;
    }
  } else {
    throw new Error('unsupported light type ' + spec.type);
  }
  if (light.castShadow) {
    light.shadow.bias = state.shadowBias;
    light.shadow.normalBias = state.shadowNormalBias;
  }
  light.name = role + (id ? ':' + id : '');
  lightRoot.add(light);

  if (spec.type === 'point' || spec.type === 'spot') {
    const rad = spec.type === 'point' ? 0.009 : 0.016;
    const m = new THREE.Mesh(new THREE.SphereGeometry(rad, 12, 10), new THREE.MeshBasicMaterial({ color: spec.color }));
    m.position.copy(light.position);
    markerRoot.add(m);
  }

  const entry = { role, id: id ?? null, index: index ?? null, spec, light, baseIntensity, castShadowWanted: !!spec.castShadow };
  rig.entries.push(entry);
  return entry;
}

function buildRig() {
  clearRoot(lightRoot);
  clearRoot(markerRoot);
  rig = { hemi: null, key: null, fill: null, accents: [], entries: [], flickers: [], keyEntry: null, fillEntry: null };

  const hemi = new THREE.HemisphereLight(state.ambient.color, state.ambient.ground, state.ambient.intensity);
  lightRoot.add(hemi);
  rig.hemi = hemi;

  const keySpec = { ...currentPreset.key, azimuth: state.key.azimuth, elevation: state.key.elevation, intensity: state.key.intensity, color: state.key.color };
  rig.keyEntry = addLight('key', keySpec);
  rig.key = rig.keyEntry.light;

  const fillSpec = { ...currentPreset.fill, type: currentPreset.fill.type || 'directional', intensity: state.fillIntensity };
  rig.fillEntry = addLight('fill', fillSpec);
  rig.fill = rig.fillEntry.light;

  (currentPreset.accents || []).forEach((a, i) => {
    const e = addLight('accent', a, a.id ?? ('accent-' + i), i);
    rig.accents.push(e.light);
  });

  for (const f of (currentPreset.flicker || [])) {
    let entry = null;
    if (f.target === 'key') entry = rig.keyEntry;
    else if (typeof f.target === 'string' && f.target.startsWith('accent:')) {
      const idx = Number(f.target.split(':')[1]);
      entry = rig.entries.find((e) => e.role === 'accent' && e.index === idx) || null;
    }
    if (entry) rig.flickers.push({ entry, spec: f });
  }
  markerRoot.visible = state.markers;
  renderer.shadowMap.needsUpdate = true;
}

// Deterministic flicker: same t => same factor (no Math.random anywhere).
function flickerFactor(t, f) {
  const p = f.phase || 0;
  const s = f.speed || 1;
  const w =
    Math.sin(t * 12.9 * s + p) * 0.45 +
    Math.sin(t * 7.1 * s + p * 1.7 + 1.3) * 0.35 +
    Math.sin(t * 23.3 * s + p * 0.6 + 2.1) * 0.20;
  return Math.max(0, 1 + (f.amplitude ?? 0.15) * w);
}

function applyFlicker(t) {
  if (!rig.flickers) return;
  for (const f of rig.flickers) {
    const entry = f.entry;
    const factor = state.flickerEnabled ? flickerFactor(t, f.spec) : 1;
    entry.light.intensity = entry.baseIntensity * factor;
  }
}

// ---------- camera views ----------
function applyCameraView(name) {
  const v = CAMERA_VIEWS[name];
  if (!v) return false;
  camera.fov = v.fov;
  camera.updateProjectionMatrix();
  camera.position.set(v.position[0], v.position[1], v.position[2]);
  controls.target.set(v.target[0], v.target[1], v.target[2]);
  controls.update();
  state.view = name;
  return true;
}

function syncCameraOut() {
  const el = $('camera-out');
  if (!el) return;
  const label = state.view === 'custom' ? 'custom camera' : ((CAMERA_VIEWS[state.view] && CAMERA_VIEWS[state.view].name) || state.view);
  el.textContent = 'Camera: ' + label + ' · pos ' + vec(camera.position).join(', ') + ' → ' + vec(controls.target).join(', ');
}

// ---------- head / morphs ----------
function applyHead() {
  if (!headBone) return;
  const yaw = state.head.yaw * DEG;
  const pitch = state.head.pitch * DEG;
  const qWorld = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
  const dq = headParentQ.clone().invert().multiply(qWorld).multiply(headParentQ);
  headBone.quaternion.copy(dq).multiply(headRestQ);
  headBone.updateMatrixWorld(true);
}

function setMorph(index, weight) {
  if (!skinned || !skinned.morphTargetInfluences) return;
  if (index < 0 || index >= skinned.morphTargetInfluences.length) return;
  const w = clamp(weight, 0, 1);
  skinned.morphTargetInfluences[index] = w;
  if (w === 0) delete state.morphs[index]; else state.morphs[index] = r4(w);
}

function clearMorphs() {
  if (skinned && skinned.morphTargetInfluences) {
    for (let i = 0; i < skinned.morphTargetInfluences.length; i++) skinned.morphTargetInfluences[i] = 0;
  }
  state.morphs = {};
}

// ---------- state mutations ----------
function renderNow() { renderer.render(scene, camera); }

function applyPreset(id, opts = {}) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error('unknown preset: ' + id);
  currentPreset = p;
  state.presetId = id;
  state.exposure = p.exposure;
  renderer.toneMappingExposure = state.exposure;
  state.ambient = { color: p.ambient.color, ground: p.ambient.ground, intensity: p.ambient.intensity };
  state.key = { azimuth: p.key.azimuth, elevation: p.key.elevation, intensity: p.key.intensity, color: p.key.color };
  state.fillIntensity = p.fill.intensity;
  state.time = typeof opts.time === 'number' ? opts.time : 0;
  if (opts.freeze) state.paused = true;
  scene.background = new THREE.Color(p.background);
  buildRig();
  applyFlicker(state.time);
  syncUI();
  renderNow();
  schedulePrefs();
  return snapshot();
}

function setKeyLight(patch) {
  if ('azimuth' in patch) state.key.azimuth = clamp(Number(patch.azimuth), -180, 180);
  if ('elevation' in patch) state.key.elevation = clamp(Number(patch.elevation), -30, 90);
  if ('intensity' in patch) state.key.intensity = clamp(Number(patch.intensity), 0, 500);
  if ('color' in patch) state.key.color = hex(new THREE.Color(patch.color));
  const entry = rig.keyEntry;
  if (entry) {
    entry.spec = { ...entry.spec, azimuth: state.key.azimuth, elevation: state.key.elevation };
    entry.light.position.copy(posFor(entry.spec));
    entry.light.color.set(state.key.color);
    entry.baseIntensity = state.key.intensity;
    entry.light.intensity = state.key.intensity;
  }
  applyFlicker(state.time);
  renderNow();
  syncUI();
}

function setAmbient(patch) {
  if ('intensity' in patch) state.ambient.intensity = clamp(Number(patch.intensity), 0, 10);
  if ('color' in patch) state.ambient.color = hex(new THREE.Color(patch.color));
  if ('ground' in patch) state.ambient.ground = hex(new THREE.Color(patch.ground));
  if (rig.hemi) {
    rig.hemi.color.set(state.ambient.color);
    rig.hemi.groundColor.set(state.ambient.ground);
    rig.hemi.intensity = state.ambient.intensity;
  }
  renderNow();
  syncUI();
}

function setFillIntensity(v) {
  state.fillIntensity = clamp(Number(v), 0, 100);
  if (rig.fillEntry) {
    rig.fillEntry.baseIntensity = state.fillIntensity;
    rig.fillEntry.light.intensity = state.fillIntensity;
  }
  renderNow();
  syncUI();
}

function setExposure(v) {
  state.exposure = clamp(Number(v), 0.05, 8);
  renderer.toneMappingExposure = state.exposure;
  renderNow();
  syncUI();
}

function setPaused(b) { state.paused = !!b; syncUI(); }

function setFlicker(b) {
  state.flickerEnabled = !!b;
  applyFlicker(state.time);
  renderNow();
  syncUI();
}

function setShadows(b) {
  state.shadowsEnabled = !!b;
  buildRig();
  applyFlicker(state.time);
  renderNow();
  syncUI();
}

function setMarkers(b) {
  state.markers = !!b;
  markerRoot.visible = state.markers;
  renderNow();
  syncUI();
}

function setShadowParams(patch) {
  if ('bias' in patch) state.shadowBias = +Number(patch.bias).toFixed(5);
  if ('normalBias' in patch) state.shadowNormalBias = +Number(patch.normalBias).toFixed(4);
  for (const e of rig.entries) {
    if (e.light.castShadow) {
      e.light.shadow.bias = state.shadowBias;
      e.light.shadow.normalBias = state.shadowNormalBias;
      e.light.shadow.needsUpdate = true;
    }
  }
  renderNow();
  syncUI();
}

function setHead(patch) {
  if ('yaw' in patch) state.head.yaw = clamp(Number(patch.yaw), -90, 90);
  if ('pitch' in patch) state.head.pitch = clamp(Number(patch.pitch), -60, 60);
  applyHead();
  renderNow();
  syncUI();
}

function setTime(t) {
  state.time = Math.max(0, Number(t) || 0);
  applyFlicker(state.time);
  renderNow();
  return state.time;
}

function setCamera(pos, target) {
  camera.position.set(pos[0], pos[1], pos[2]);
  controls.target.set(target[0], target[1], target[2]);
  controls.update();
  state.view = 'custom';
  renderNow();
  syncUI();
}

function setViewName(name) {
  if (!applyCameraView(name)) return false;
  renderNow();
  syncUI();
  schedulePrefs();
  return true;
}

function resetAll() {
  state.paused = false;
  state.flickerEnabled = true;
  state.shadowsEnabled = true;
  state.markers = true;
  state.shadowBias = SHADOW_BIAS_DEFAULT;
  state.shadowNormalBias = SHADOW_NORMALBIAS_DEFAULT;
  state.head = { yaw: 0, pitch: 0 };
  applyHead();
  clearMorphs();
  state.selectedMorph = 24;
  applyCameraView('bust');
  applyPreset(currentPreset.id, { freeze: false, time: 0 });
  renderNow();
  schedulePrefs();
  return snapshot();
}

// ---------- introspection ----------
function materialSummary() {
  if (!skinned || !bodyMat) return null;
  return {
    name: 'MeshStandardMaterial (lab-supplied neutral PBR)',
    color: hex(bodyMat.color), roughness: bodyMat.roughness, metalness: bodyMat.metalness,
    meshes: 1, skinned: skinned.isSkinnedMesh === true, vertexColors: !!bodyMat.vertexColors, map: bodyMat.map ? 'texture' : null,
  };
}

function geometryCheck() { return geometryFacts ? JSON.parse(JSON.stringify(geometryFacts)) : null; }

function gpuInfo() {
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    vendor: gl.getParameter(gl.VENDOR), renderer: gl.getParameter(gl.RENDERER), version: gl.getParameter(gl.VERSION),
    shading: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    unmaskedVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    unmaskedRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    devicePixelRatio: window.devicePixelRatio,
    canvas: [renderer.domElement.width, renderer.domElement.height],
  };
}

function renderInfo() {
  const i = renderer.info;
  return {
    triangles: i.render.triangles, calls: i.render.calls, geometries: i.memory.geometries, textures: i.memory.textures,
    programs: i.programs ? i.programs.length : null,
    shadowMapEnabled: renderer.shadowMap.enabled, shadowMapType: 'PCFSoftShadowMap', toneMapping: 'ACESFilmicToneMapping', threeRevision: THREE.REVISION,
  };
}

function snapshot() {
  return {
    preset: state.presetId, presetName: currentPreset.name,
    exposure: r4(state.exposure), presetExposure: currentPreset.exposure,
    exposureModified: Math.abs(state.exposure - currentPreset.exposure) > 1e-9,
    background: hex(scene.background),
    ambient: { ...state.ambient },
    fillIntensity: r4(state.fillIntensity),
    key: {
      azimuth: state.key.azimuth, elevation: state.key.elevation, intensity: r4(state.key.intensity), color: state.key.color,
      type: currentPreset.key.type, position: rig.key ? vec(rig.key.position) : null, aim: currentPreset.key.aim,
      modified: state.key.azimuth !== currentPreset.key.azimuth || state.key.elevation !== currentPreset.key.elevation || state.key.intensity !== currentPreset.key.intensity || state.key.color.toLowerCase() !== currentPreset.key.color.toLowerCase(),
    },
    lights: rig.entries.map((e) => ({
      role: e.role, id: e.id, type: e.spec.type, color: hex(e.light.color),
      intensity: r4(e.light.intensity), baseIntensity: r4(e.baseIntensity), position: vec(e.light.position),
      castShadow: e.light.castShadow,
    })),
    flicker: {
      active: rig.flickers.length > 0, enabled: state.flickerEnabled, paused: state.paused, time: r4(state.time),
      entries: rig.flickers.map((f) => ({ target: f.spec.target, amplitude: f.spec.amplitude, speed: f.spec.speed, phase: f.spec.phase })),
    },
    shadowsEnabled: state.shadowsEnabled, shadowBias: state.shadowBias, shadowNormalBias: state.shadowNormalBias,
    markers: state.markers, paused: state.paused,
    head: { yaw: state.head.yaw, pitch: state.head.pitch, bone: headBone ? headBone.name : null, quaternion: headBone ? [r4(headBone.quaternion.x), r4(headBone.quaternion.y), r4(headBone.quaternion.z), r4(headBone.quaternion.w)] : null },
    morphs: { ...state.morphs },
    camera: { view: state.view, position: vec(camera.position), target: vec(controls.target), quaternion: [r4(camera.quaternion.x), r4(camera.quaternion.y), r4(camera.quaternion.z), r4(camera.quaternion.w)], fov: camera.fov, aspect: r4(camera.aspect) },
    material: materialSummary(),
    renderer: { three: THREE.REVISION, toneMapping: 'ACESFilmicToneMapping', shadowMapType: 'PCFSoftShadowMap' },
  };
}

function readPixels(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(renderer.domElement, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

function canvasSignature() {
  const w = 160, h = 100;
  const data = readPixels(w, h);
  const n = w * h;
  let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, sc = 0;
  const lumas = new Uint8Array(n);
  let hash = 0x811c9dc5;
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    sr += r; sg += g; sb += b;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    sl += l; sl2 += l * l;
    sc += (Math.abs(r - g) + Math.abs(g - b)) / 2;
    const q = Math.min(255, Math.round(l));
    lumas[j] = q;
    hash ^= q; hash = Math.imul(hash, 0x01000193);
  }
  const sorted = Array.from(lumas).sort((a, b) => a - b);
  const mean = sl / n;
  return {
    hash: (hash >>> 0).toString(16).padStart(8, '0'),
    meanRgb: [r4(sr / n), r4(sg / n), r4(sb / n)], meanLuma: r4(mean),
    stdLuma: r4(Math.sqrt(Math.max(0, sl2 / n - mean * mean))),
    p5Luma: sorted[Math.floor(n * 0.05)], p95Luma: sorted[Math.floor(n * 0.95)], colorfulness: r4(sc / n),
  };
}

function renderCost(n = 40) {
  const gl = renderer.getContext();
  renderNow(); gl.finish();
  const t0 = performance.now();
  for (let i = 0; i < n; i++) renderNow();
  gl.finish();
  const dt = performance.now() - t0;
  return { frames: n, totalMs: r4(dt), avgMs: r4(dt / n), glError: gl.getError() };
}

function perf(ms = 2000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let frames = 0, last = t0;
    const deltas = [];
    function loop(now) {
      frames++;
      deltas.push(now - last); last = now;
      if (now - t0 < ms) requestAnimationFrame(loop);
      else {
        deltas.sort((x, y) => x - y);
        const elapsed = now - t0;
        resolve({ frames, ms: r4(elapsed), fps: r4(frames * 1000 / elapsed), frameMsAvg: r4(elapsed / frames), frameMsP95: r4(deltas[Math.floor(deltas.length * 0.95)] || 0) });
      }
    }
    requestAnimationFrame(loop);
  });
}

// ---------- recipes (Mini App addition): config capture + apply ----------
function currentRecipeConfig() {
  const cam = state.view === 'custom'
    ? { mode: 'custom', position: vec(camera.position), target: vec(controls.target) }
    : { mode: state.view };
  return {
    presetId: state.presetId,
    exposure: r4(state.exposure),
    ambient: { intensity: r4(state.ambient.intensity), color: state.ambient.color },
    fillIntensity: r4(state.fillIntensity),
    key: { azimuth: r4(state.key.azimuth), elevation: r4(state.key.elevation), intensity: r4(state.key.intensity), color: state.key.color },
    head: { yaw: r4(state.head.yaw), pitch: r4(state.head.pitch) },
    morphs: { ...state.morphs },
    camera: cam,
    flickerEnabled: state.flickerEnabled,
    flickerTime: r4(state.time),
    paused: state.paused,
    shadowsEnabled: state.shadowsEnabled,
    shadowBias: state.shadowBias,
    shadowNormalBias: state.shadowNormalBias,
    markers: state.markers,
  };
}

function applyRecipe(recipe) {
  const c = recipe.config;
  state.paused = true;
  applyPreset(c.presetId, { freeze: true, time: c.flickerTime });
  setKeyLight(c.key);
  setAmbient({ intensity: c.ambient.intensity, color: c.ambient.color });
  setFillIntensity(c.fillIntensity);
  setExposure(c.exposure);
  setFlicker(c.flickerEnabled);
  setShadows(c.shadowsEnabled);
  setShadowParams({ bias: c.shadowBias, normalBias: c.shadowNormalBias });
  setMarkers(c.markers);
  clearMorphs();
  for (const k of Object.keys(c.morphs || {})) setMorph(Number(k), c.morphs[k]);
  setHead(c.head);
  if (c.camera && c.camera.mode === 'custom') setCamera(c.camera.position, c.camera.target);
  else if (c.camera && CAMERA_VIEWS[c.camera.mode]) applyCameraView(c.camera.mode);
  setTime(c.flickerTime);
  setPaused(!!c.paused);
  activeRecipeId = recipe.id;
  renderRecipes();
  syncUI();
  renderNow();
  schedulePrefs();
  return snapshot();
}

// ---------- recipes UI + API ----------
let recipes = [];
let activeRecipeId = null;
let recipesError = '';
let pendingDelete = null;
let savingRecipe = false;
let toastTimer = null;
let prefsTimer = null;

async function apiJson(path, options = {}) {
  let res;
  try {
    res = await fetch(path, { ...options, headers: { 'content-type': 'application/json', ...(options.headers || {}) } });
  } catch (err) {
    throw Object.assign(new Error('The local service could not be reached.'), { code: 'NETWORK' });
  }
  let body = null;
  try { body = await res.json(); } catch (err) { body = null; }
  if (!res.ok || !body || body.ok !== true) {
    const message = (body && body.error && body.error.message) || ('Request failed (' + res.status + ').');
    throw Object.assign(new Error(message), { code: (body && body.error && body.error.code) || ('HTTP_' + res.status) });
  }
  return body;
}

function setRecipesError(message) {
  recipesError = message || '';
  const el = $('recipes-error');
  if (el) { el.textContent = recipesError; el.hidden = !recipesError; }
  const empty = $('recipes-empty');
  if (empty) empty.hidden = recipes.length > 0 || !!recipesError;
}

async function loadRecipes() {
  try {
    const data = await apiJson('/api/recipes');
    recipes = Array.isArray(data.recipes) ? data.recipes : [];
    setRecipesError('');
  } catch (err) {
    recipes = [];
    setRecipesError('Saved recipes could not be loaded: ' + err.message);
  }
  renderRecipes();
}

function presetNameById(id) {
  const p = PRESETS.find((x) => x.id === id);
  return p ? p.name : id;
}

function formatSavedDate(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  } catch (err) { return ''; }
}

function renderRecipes() {
  const list = $('recipes-list');
  if (!list) return;
  list.textContent = '';
  const count = $('recipes-count');
  if (count) count.textContent = recipes.length ? (recipes.length + (recipes.length === 1 ? ' saved' : ' saved')) : '';
  const empty = $('recipes-empty');
  if (empty) empty.hidden = recipes.length > 0 || !!recipesError;
  for (const r of recipes) {
    const li = document.createElement('li');
    li.className = 'recipe-item' + (r.id === activeRecipeId ? ' active' : '');
    li.dataset.recipeId = r.id;
    const main = document.createElement('div'); main.className = 'recipe-main';
    const name = document.createElement('div'); name.className = 'recipe-name'; name.textContent = r.name;
    const meta = document.createElement('div'); meta.className = 'recipe-meta';
    meta.textContent = presetNameById(r.config.presetId) + ' · exposure ' + Number(r.config.exposure).toFixed(2) + ' · ' + formatSavedDate(r.createdAt) + (r.id === activeRecipeId ? ' · Active' : '');
    main.append(name, meta);
    const actions = document.createElement('div'); actions.className = 'recipe-actions';
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button'; applyBtn.className = 'btn small'; applyBtn.textContent = 'Apply';
    applyBtn.setAttribute('aria-label', 'Apply recipe ' + r.name);
    applyBtn.addEventListener('click', () => { applyRecipe(r); showToast('Applied "' + r.name + '".'); });
    const delBtn = document.createElement('button');
    delBtn.type = 'button'; delBtn.className = 'btn small ghost-danger'; delBtn.textContent = 'Delete';
    delBtn.setAttribute('aria-label', 'Delete recipe ' + r.name);
    delBtn.addEventListener('click', () => openDeleteDialog(r));
    actions.append(applyBtn, delBtn);
    li.append(main, actions);
    list.appendChild(li);
  }
}

function showToast(message) {
  const t = $('toast');
  if (!t) return;
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function openSaveDialog() {
  if (!window.LAB.readyResolved) return;
  const nameInput = $('recipe-name');
  const errEl = $('save-error');
  errEl.hidden = true; errEl.textContent = '';
  nameInput.value = currentPreset.name;
  const summary = $('save-summary');
  if (summary) {
    summary.textContent = 'Saves the current preset, light edits, ambient and fill, exposure, head pose, morphs, camera and shadow settings. Current look: ' + currentPreset.name + ' · exposure ' + state.exposure.toFixed(2) + ' · key ' + state.key.intensity.toFixed(2) + ' at ' + state.key.azimuth + '° / ' + state.key.elevation + '°.';
  }
  const dlg = $('save-dialog');
  if (dlg && typeof dlg.showModal === 'function') dlg.showModal(); else if (dlg) dlg.setAttribute('open', '');
  nameInput.focus();
  nameInput.select();
}

async function submitSave(ev) {
  ev.preventDefault();
  if (savingRecipe) return;
  const nameInput = $('recipe-name');
  const errEl = $('save-error');
  const fail = (msg) => { errEl.textContent = msg; errEl.hidden = false; };
  const name = nameInput.value.replace(/\s+/g, ' ').trim();
  if (!name) { fail('Enter a recipe name.'); nameInput.focus(); return; }
  if (name.length > 60) { fail('Recipe name must be 60 characters or fewer.'); nameInput.focus(); return; }
  const btn = $('save-submit');
  savingRecipe = true; btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const data = await apiJson('/api/recipes', { method: 'POST', body: JSON.stringify({ name, config: currentRecipeConfig() }) });
    recipes.push(data.recipe);
    activeRecipeId = data.recipe.id;
    renderRecipes();
    syncUI();
    schedulePrefs();
    const dlg = $('save-dialog');
    if (dlg && typeof dlg.close === 'function') dlg.close(); else if (dlg) dlg.removeAttribute('open');
    showToast('Saved recipe "' + data.recipe.name + '".');
  } catch (err) {
    fail('Could not save recipe: ' + err.message);
  } finally {
    savingRecipe = false; btn.disabled = false; btn.textContent = 'Save recipe';
  }
}

function openDeleteDialog(recipe) {
  pendingDelete = recipe;
  $('delete-name').textContent = '"' + recipe.name + '"';
  const errEl = $('delete-error');
  errEl.hidden = true; errEl.textContent = '';
  const dlg = $('delete-dialog');
  if (dlg && typeof dlg.showModal === 'function') dlg.showModal(); else if (dlg) dlg.setAttribute('open', '');
  const cancel = $('delete-cancel'); if (cancel) cancel.focus();
}

async function confirmDelete() {
  if (!pendingDelete) return;
  const target = pendingDelete;
  const errEl = $('delete-error');
  const btn = $('delete-confirm');
  btn.disabled = true;
  try {
    await apiJson('/api/recipes/' + encodeURIComponent(target.id), { method: 'DELETE' });
    recipes = recipes.filter((r) => r.id !== target.id);
    if (activeRecipeId === target.id) activeRecipeId = null;
    pendingDelete = null;
    renderRecipes();
    syncUI();
    schedulePrefs();
    const dlg = $('delete-dialog');
    if (dlg && typeof dlg.close === 'function') dlg.close(); else if (dlg) dlg.removeAttribute('open');
    showToast('Deleted recipe "' + target.name + '".');
  } catch (err) {
    errEl.textContent = 'Could not delete recipe: ' + err.message;
    errEl.hidden = false;
  } finally {
    btn.disabled = false;
  }
}

function closeDialog(id) {
  const dlg = $(id);
  if (!dlg) return;
  if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
}

// ---------- view preferences (browser storage: view prefs only, no domain data) ----------
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ presetId: state.presetId, view: state.view === 'custom' ? 'bust' : state.view, activeRecipeId }));
  } catch (err) { /* storage unavailable: view prefs are best-effort */ }
}
function schedulePrefs() {
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(savePrefs, 200);
}
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch (err) { return null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') savePrefs(); });
window.addEventListener('pagehide', savePrefs);

function noteUserEdit() {
  if (activeRecipeId !== null) { activeRecipeId = null; renderRecipes(); }
  schedulePrefs();
}

// ---------- UI ----------
function buildPresetsUI() {
  const wrap = $('preset-list');
  PRESETS.forEach((p, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'preset-btn'; b.dataset.preset = p.id; b.title = p.desc;
    b.setAttribute('aria-pressed', 'false');
    const num = document.createElement('span'); num.className = 'num'; num.textContent = String(i + 1).padStart(2, '0');
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = p.background;
    const nm = document.createElement('span'); nm.textContent = p.name;
    b.append(num, sw, nm);
    b.addEventListener('click', () => { noteUserEdit(); applyPreset(p.id); renderNow(); });
    wrap.appendChild(b);
  });
}

function buildMorphUI() {
  const sel = $('morph-select');
  for (const m of MORPH_DATA) {
    const o = document.createElement('option');
    o.value = String(m.i);
    o.textContent = '#' + String(m.i).padStart(2, '0') + ' · ' + m.maxMm.toFixed(1) + ' mm · ' + m.moved + ' v · y ' + (m.cy == null ? '–' : m.cy.toFixed(2));
    sel.appendChild(o);
  }
  sel.value = String(state.selectedMorph);
}

function modifiedSummary() {
  const p = currentPreset;
  const mods = [];
  if (Math.abs(state.exposure - p.exposure) > 1e-9) mods.push('exposure');
  if (state.key.azimuth !== p.key.azimuth || state.key.elevation !== p.key.elevation) mods.push('light direction');
  if (Math.abs(state.key.intensity - p.key.intensity) > 1e-9) mods.push('key intensity');
  if (state.key.color.toLowerCase() !== p.key.color.toLowerCase()) mods.push('key colour');
  if (state.ambient.intensity !== p.ambient.intensity || state.ambient.color.toLowerCase() !== p.ambient.color.toLowerCase()) mods.push('ambient');
  if (Math.abs(state.fillIntensity - p.fill.intensity) > 1e-9) mods.push('fill');
  return mods;
}

function syncUI() {
  if (!currentPreset) return;
  const idx = PRESETS.findIndex((p) => p.id === currentPreset.id);
  const pi = $('preset-index'); if (pi) pi.textContent = (idx + 1) + ' / ' + PRESETS.length;
  document.querySelectorAll('.preset-btn').forEach((b) => b.setAttribute('aria-pressed', b.dataset.preset === currentPreset.id ? 'true' : 'false'));
  const desc = $('preset-desc'); if (desc) desc.textContent = currentPreset.desc;
  const kt = $('key-type'); if (kt) kt.textContent = currentPreset.key.type;

  const mods = modifiedSummary();
  const ec = $('edited-chip'); if (ec) ec.hidden = mods.length === 0;

  const ka = $('key-azimuth'); if (ka) ka.value = state.key.azimuth;
  const ke = $('key-elevation'); if (ke) ke.value = state.key.elevation;
  const ki = $('key-intensity');
  if (ki) {
    const max = Math.max(10, Math.ceil(currentPreset.key.intensity * 2.5));
    if (+ki.max !== max) ki.max = String(max);
    ki.step = currentPreset.key.type === 'directional' ? '0.01' : '0.1';
    ki.value = state.key.intensity;
  }
  const kc = $('key-color'); if (kc) kc.value = state.key.color.length === 7 ? state.key.color : '#ffffff';
  const kaO = $('key-azimuth-out'); if (kaO) kaO.textContent = state.key.azimuth + '°';
  const keO = $('key-elevation-out'); if (keO) keO.textContent = state.key.elevation + '°';
  const kiO = $('key-intensity-out'); if (kiO) kiO.textContent = state.key.intensity.toFixed(2);
  const kcO = $('key-color-out'); if (kcO) kcO.textContent = state.key.color;
  const kpo = $('key-pos-out');
  if (kpo && rig.key) kpo.textContent = 'Position ' + vec(rig.key.position).join(', ') + ' · aim ' + currentPreset.key.aim.join(', ') + ' · ' + currentPreset.key.type + ' (' + (currentPreset.key.type === 'directional' ? 'directional' : 'candela, decay 2') + ').';

  const ai = $('amb-intensity'); if (ai) ai.value = state.ambient.intensity;
  const aiO = $('amb-intensity-out'); if (aiO) aiO.textContent = state.ambient.intensity.toFixed(2);
  const ac = $('amb-color'); if (ac) ac.value = state.ambient.color;
  const acO = $('amb-color-out'); if (acO) acO.textContent = state.ambient.color;
  const fi = $('fill-intensity'); if (fi) fi.value = state.fillIntensity;
  const fiO = $('fill-intensity-out'); if (fiO) fiO.textContent = state.fillIntensity.toFixed(2);

  const ex = $('exposure'); if (ex) ex.value = state.exposure;
  const exO = $('exposure-out'); if (exO) exO.textContent = state.exposure.toFixed(2);
  const exN = $('exposure-note');
  if (exN) {
    const diff = state.exposure - currentPreset.exposure;
    exN.textContent = 'Preset default ' + currentPreset.exposure.toFixed(2) + (Math.abs(diff) > 1e-9 ? ' · modified (' + (diff >= 0 ? '+' : '') + diff.toFixed(2) + ')' : '') + ' · ACES filmic tone mapping.';
  }

  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === state.view ? 'true' : 'false'));
  syncCameraOut();

  const hy = $('head-yaw'); if (hy) hy.value = state.head.yaw;
  const hp = $('head-pitch'); if (hp) hp.value = state.head.pitch;
  const hyO = $('head-yaw-out'); if (hyO) hyO.textContent = state.head.yaw + '°';
  const hpO = $('head-pitch-out'); if (hpO) hpO.textContent = state.head.pitch + '°';

  const ms = $('morph-select'); if (ms) ms.value = String(state.selectedMorph);
  const mw = $('morph-weight');
  const w = state.morphs[state.selectedMorph] || 0;
  if (mw) mw.value = w;
  const mwO = $('morph-weight-out'); if (mwO) mwO.textContent = w.toFixed(2);

  const pb = $('pause-btn');
  if (pb) { pb.textContent = state.paused ? 'Resume time' : 'Freeze time'; pb.classList.toggle('active', state.paused); }
  const fc = $('flicker-chk'); if (fc) { fc.checked = state.flickerEnabled && rig.flickers.length > 0; fc.disabled = rig.flickers.length === 0; }
  const sc = $('shadows-chk'); if (sc) sc.checked = state.shadowsEnabled;
  const mc = $('markers-chk'); if (mc) mc.checked = state.markers;
  const sb = $('shadow-bias'); if (sb) sb.value = state.shadowBias;
  const sbO = $('shadow-bias-out'); if (sbO) sbO.textContent = state.shadowBias.toFixed(4);
  const snb = $('shadow-normalbias'); if (snb) snb.value = state.shadowNormalBias;
  const snbO = $('shadow-normalbias-out'); if (snbO) snbO.textContent = state.shadowNormalBias.toFixed(3);

  const hp2 = $('hud-preset'); if (hp2) hp2.textContent = (idx + 1) + '/' + PRESETS.length + ' · ' + currentPreset.name;
  const he = $('hud-exp');
  if (he) he.textContent = 'exposure ' + state.exposure.toFixed(2) + (Math.abs(state.exposure - currentPreset.exposure) > 1e-9 ? ' (preset ' + currentPreset.exposure.toFixed(2) + ')' : '') + (mods.length ? ' · edited' : '');
  const ht = $('hud-three'); if (ht) ht.textContent = 'three r' + THREE.REVISION;
  updateLiveText();
}

function updateLiveText() {
  const to = $('time-out');
  if (to) to.textContent = 'Time t = ' + state.time.toFixed(2) + ' s · ' + (state.paused ? 'frozen' : 'running') + ' · flicker ' + (rig.flickers.length ? (state.flickerEnabled ? 'on' : 'off') : 'not used by this preset.');
  const fs = $('foot-status');
  if (fs) {
    const g = gpuInfo();
    fs.textContent = 'three r' + THREE.REVISION + ' · ' + (g.unmaskedRenderer || g.renderer) + ' · ' + canvas.width + '×' + canvas.height + (assetNote ? ' · ' + assetNote : '');
  }
}

function bindUI() {
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  on('key-azimuth', 'input', (e) => { noteUserEdit(); setKeyLight({ azimuth: +e.target.value }); });
  on('key-elevation', 'input', (e) => { noteUserEdit(); setKeyLight({ elevation: +e.target.value }); });
  on('key-intensity', 'input', (e) => { noteUserEdit(); setKeyLight({ intensity: +e.target.value }); });
  on('key-color', 'input', (e) => { noteUserEdit(); setKeyLight({ color: e.target.value }); });
  on('amb-intensity', 'input', (e) => { noteUserEdit(); setAmbient({ intensity: +e.target.value }); });
  on('amb-color', 'input', (e) => { noteUserEdit(); setAmbient({ color: e.target.value }); });
  on('fill-intensity', 'input', (e) => { noteUserEdit(); setFillIntensity(+e.target.value); });
  on('exposure', 'input', (e) => { noteUserEdit(); setExposure(+e.target.value); });
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { noteUserEdit(); setViewName(b.dataset.view); }));
  controls.addEventListener('start', () => { noteUserEdit(); state.view = 'custom'; syncUI(); schedulePrefs(); });
  on('head-yaw', 'input', (e) => { noteUserEdit(); setHead({ yaw: +e.target.value }); });
  on('head-pitch', 'input', (e) => { noteUserEdit(); setHead({ pitch: +e.target.value }); });
  on('head-reset', 'click', () => { noteUserEdit(); setHead({ yaw: 0, pitch: 0 }); });
  on('morph-select', 'change', (e) => { state.selectedMorph = +e.target.value; syncUI(); });
  on('morph-weight', 'input', (e) => { noteUserEdit(); setMorph(state.selectedMorph, +e.target.value); renderNow(); syncUI(); });
  on('morph-clear', 'click', () => { noteUserEdit(); clearMorphs(); renderNow(); syncUI(); });
  on('pause-btn', 'click', () => { setPaused(!state.paused); schedulePrefs(); });
  on('flicker-chk', 'change', (e) => { noteUserEdit(); setFlicker(e.target.checked); });
  on('shadows-chk', 'change', (e) => { noteUserEdit(); setShadows(e.target.checked); });
  on('markers-chk', 'change', (e) => { noteUserEdit(); setMarkers(e.target.checked); });
  on('shadow-bias', 'input', (e) => { noteUserEdit(); setShadowParams({ bias: +e.target.value }); });
  on('shadow-normalbias', 'input', (e) => { noteUserEdit(); setShadowParams({ normalBias: +e.target.value }); });
  on('reset-all', 'click', () => {
    activeRecipeId = null;
    resetAll();
    renderRecipes();
    showToast('Reset to preset defaults.');
  });
}

function bindRecipeUI() {
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  on('save-recipe-btn', 'click', openSaveDialog);
  on('save-form', 'submit', submitSave);
  on('save-cancel', 'click', () => closeDialog('save-dialog'));
  on('delete-cancel', 'click', () => { pendingDelete = null; closeDialog('delete-dialog'); });
  on('delete-confirm', 'click', confirmDelete);
  for (const id of ['save-dialog', 'delete-dialog']) {
    const dlg = $(id);
    if (dlg) dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDialog(id); });
  }
}

// ---------- animation loop ----------
let lastNow = performance.now();
let fpsWin = { t0: performance.now(), frames: 0 };
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
  lastNow = now;
  if (!state.paused) {
    state.time += dt;
    applyFlicker(state.time);
  }
  controls.update();
  renderNow();
  state.frame++;
  fpsWin.frames++;
  if (now - fpsWin.t0 >= 500) {
    const fps = fpsWin.frames * 1000 / (now - fpsWin.t0);
    fpsWin = { t0: now, frames: 0 };
    const f = $('hud-fps'); if (f) f.textContent = '~' + fps.toFixed(0) + ' fps live';
    if (state.frame % 12 < 2) updateLiveText();
  }
}

function resize() {
  const stage = $('stage-card');
  if (!stage) return;
  const w = Math.max(1, stage.clientWidth), h = Math.max(1, stage.clientHeight);
  const pr = renderer.getPixelRatio();
  const bw = Math.round(w * pr), bh = Math.round(h * pr);
  if (canvas.width === bw && canvas.height === bh) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderNow();
}

// ---------- public test/introspection API ----------
window.LAB = {
  version: 'boldy-lighting-laboratory-miniapp/1.0.0',
  readyResolved: false,
  readyAtMs: null,
  error: null,
  note: MORPH_NOTE,
  presets: PRESETS.map((p) => ({ id: p.id, name: p.name })),
  views: Object.fromEntries(Object.entries(CAMERA_VIEWS).map(([k, v]) => [k, { name: v.name, position: v.position, target: v.target, fov: v.fov }])),
  getPresetDef: (id) => JSON.parse(JSON.stringify(PRESETS.find((p) => p.id === id) || null)),
  getConfig: currentRecipeConfig,
  snapshot,
  canvasSignature,
  geometryCheck,
  materialSummary,
  gpuInfo,
  renderInfo,
  renderCost,
  perf,
  renderNow,
  state: () => JSON.parse(JSON.stringify({ presetId: state.presetId, exposure: state.exposure, time: state.time, paused: state.paused, selectedMorph: state.selectedMorph, activeRecipeId })),
};

// ---------- asset loading + init ----------
async function loadAsset() {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(ASSET_URL);
  gltf.scene.traverse((o) => { if (o.isSkinnedMesh) skinned = o; });
  if (!skinned) throw new Error('no SkinnedMesh found in ' + ASSET_URL);

  bodyMat = new THREE.MeshStandardMaterial({ color: MATERIAL.color, roughness: MATERIAL.roughness, metalness: MATERIAL.metalness });
  bodyMat.name = 'lab-neutral-pbr';
  skinned.material = bodyMat;
  skinned.castShadow = true;
  skinned.receiveShadow = true;
  skinned.frustumCulled = false;
  if (skinned.morphTargetInfluences) skinned.morphTargetInfluences = skinned.morphTargetInfluences.slice();

  const g = skinned.geometry;
  const pos = g.attributes.position, nor = g.attributes.normal, idx = g.index;
  const fnv = (arr) => {
    let x = 0x811c9dc5;
    const u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    for (let i = 0; i < u8.length; i++) { x ^= u8[i]; x = Math.imul(x, 0x01000193); }
    return (x >>> 0).toString(16).padStart(8, '0');
  };
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.array.length; i += 3) {
    for (let k = 0; k < 3; k++) { const v = pos.array[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  }
  geometryFacts = {
    vertices: pos.count, triangles: idx.count / 3, indexCount: idx.count, normals: nor.count,
    skinIndexAttr: !!g.attributes.skinIndex, skinWeightAttr: !!g.attributes.skinWeight,
    bones: skinned.skeleton.bones.length,
    morphTargets: skinned.morphTargetInfluences ? skinned.morphTargetInfluences.length : 0,
    morphDictionaryKeys: Object.keys(skinned.morphTargetDictionary || {}).length,
    positionHash: fnv(pos.array), normalHash: fnv(nor.array), indexHash: fnv(idx.array),
    bounds: { min: min.map(r4), max: max.map(r4), height: r4(max[1] - min[1]) },
    meshName: skinned.name,
  };

  scene.add(gltf.scene);
  scene.updateMatrixWorld(true);

  headBone = skinned.skeleton.bones.find((b) => b.name === 'bone_113') || null;
  if (headBone) {
    headRestQ.copy(headBone.quaternion);
    headBone.parent.getWorldQuaternion(headParentQ);
  }
}

function showSetupMessage(assetInfo) {
  const overlay = $('stage-overlay');
  if (!overlay) return;
  overlay.hidden = false;
  const spinner = overlay.querySelector('.spinner');
  if (spinner) spinner.hidden = true;
  const expected = assetInfo && assetInfo.expected ? assetInfo.expected : null;
  const msg = $('stage-msg');
  if (msg) {
    msg.textContent = 'Bring your own mannequin GLB. This Mini App does not redistribute the Boldy LOD1 asset. Set the BOLDY_LOD1_GLB environment variable to the path of your own authorized copy' +
      (expected ? ' (expected ' + expected.bytes.toLocaleString('en-US') + ' bytes, SHA-256 ' + expected.sha256.slice(0, 12) + '…)' : '') +
      ', or place boldy-lod1.glb in the Mini App data directory, then reopen the Mini App.';
  }
}

async function init() {
  buildPresetsUI();
  buildMorphUI();
  bindUI();
  bindRecipeUI();
  applyCameraView('bust');
  resize();
  const stage = $('stage-card');
  if (stage && typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(stage);
  window.addEventListener('resize', resize);

  // Asset-free package: the mannequin GLB is supplied by the user (see README). Ask the Node
  // service whether one is configured before trying to load it.
  let assetInfo = null;
  try {
    const res = await fetch('/api/asset-info');
    const body = await res.json();
    if (body && body.ok && body.asset) assetInfo = body.asset;
  } catch (err) { assetInfo = null; }
  window.LAB.assetInfo = assetInfo;
  if (!assetInfo || !assetInfo.configured) {
    window.LAB.error = 'ASSET_NOT_CONFIGURED';
    showSetupMessage(assetInfo);
    return;
  }
  if (!assetInfo.matchesPinned) assetNote = 'supplied GLB differs from the pinned Boldy LOD1 (SHA-256 ' + (assetInfo.sha256 || '').slice(0, 12) + '…)';

  try {
    await loadAsset();
  } catch (e) {
    window.LAB.error = String((e && e.stack) || e);
    const msg = $('stage-msg');
    if (msg) msg.textContent = 'Could not load Boldy LOD1: ' + (e && e.message ? e.message : e);
    return;
  }
  const overlay = $('stage-overlay');
  if (overlay) overlay.hidden = true;

  await loadRecipes();
  const pref = loadPrefs();
  let restored = false;
  if (pref && pref.activeRecipeId) {
    const r = recipes.find((x) => x.id === pref.activeRecipeId);
    if (r) { applyRecipe(r); restored = true; }
  }
  if (!restored) {
    const pid = pref && PRESETS.some((p) => p.id === pref.presetId) ? pref.presetId : PRESETS[0].id;
    applyPreset(pid, { freeze: false });
    if (pref && pref.view && pref.view !== 'custom' && CAMERA_VIEWS[pref.view]) applyCameraView(pref.view);
  }
  renderRecipes();
  syncUI();
  renderNow();
  lastNow = performance.now();
  requestAnimationFrame(tick);
  window.LAB.readyAtMs = +performance.now().toFixed(1);
  window.LAB.readyResolved = true;
}

init().catch((e) => {
  console.error('LAB init failed', e);
  window.LAB.error = String((e && e.stack) || e);
  const msg = $('stage-msg');
  if (msg) msg.textContent = 'Could not start the laboratory: ' + (e && e.message ? e.message : e);
});
