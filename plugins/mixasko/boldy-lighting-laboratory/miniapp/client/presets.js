// WSH-46 Boldy Lighting Laboratory — lighting preset definitions.
//
// Every preset is an ILLUSTRATIVE lighting setup, not a calibrated real-world measurement.
// Units: metres, right-handed, +Y up, +Z anatomical front, +X anatomical left (model faces +Z).
// Light placement convention (see positionFor() in main.js):
//   position = aim + radius * (cos(el)*sin(az), sin(el), cos(el)*cos(az))
//   az = 0 deg is in front of the model (+Z); az = +90 deg is on the model's left (+X); el = 0 is level with aim, +90 is overhead.
// Directional lights: intensity is a three.js directional (lux-like) light intensity; radius only sets shadow-camera placement.
// Spot / point lights: intensity is candela in three.js physical light units with decay = 2 (inverse-square).
// exposure is the explicit preset-specific ACES (Filmic) tone-mapping exposure; shown in the UI and recorded in evidence.
// flicker entries are deterministic functions of lab time (paused / freezeable); same time => same intensity.
//
// Shared across ALL presets (comparison contract): camera (starts at 'bust'), Boldy LOD1 geometry + normals (untouched),
// neutral PBR material (roughness 0.58, metalness 0, base colour #b7b7b7), ground colour (#5b5e63), renderer tone mapping.
// The only per-preset differences are the recorded lights, ambient/hemisphere, background colour and exposure.

export const GROUND_COLOR = '#5b5e63';
export const MATERIAL = { color: '#b7b7b7', roughness: 0.58, metalness: 0.0 };
export const CAMERA_VIEWS = {
  bust: { name: 'Bust (comparison default)', position: [0.34, 1.60, 0.98], target: [0, 1.54, 0.03], fov: 32 },
  face: { name: 'Face close-up', position: [0.16, 1.63, 0.52], target: [0, 1.62, 0.055], fov: 32 },
  full: { name: 'Full body', position: [1.15, 1.15, 3.05], target: [0, 0.88, 0.0], fov: 32 },
};

const DIR_AIM = [0, 0.95, 0];      // full-figure centre for sun/sky directional lights (shadow camera fits the whole figure)
const FACE_AIM = [0, 1.50, 0.03];  // bust/portrait aim used by portrait spots/fills/rims and nearby point lights

export const PRESETS = [
  {
    id: 'overcast-daylight', name: 'Overcast daylight',
    desc: 'Soft cool-neutral diffuse sky with a broad, weak sun disc — low contrast, gentle shadows. Illustrative.',
    background: '#9aa3ad', exposure: 1.00,
    ambient: { color: '#cfd9e6', ground: '#70706c', intensity: 1.35 },
    key: { type: 'directional', color: '#e6edf8', intensity: 1.25, azimuth: 30, elevation: 55, radius: 3.0, aim: DIR_AIM, castShadow: true, shadowRadius: 6 },
    fill: { color: '#dfe8ff', intensity: 0.35, azimuth: -60, elevation: 25, radius: 3.0, aim: DIR_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'midday-sunshine', name: 'Midday sunshine',
    desc: 'High, bright warm sun with a cool sky fill — hard shadows and strong modelling. Illustrative.',
    background: '#8fb6e8', exposure: 0.72,
    ambient: { color: '#a9c6ff', ground: '#8a7a63', intensity: 0.75 },
    key: { type: 'directional', color: '#fff1d6', intensity: 3.6, azimuth: 28, elevation: 58, radius: 3.2, aim: DIR_AIM, castShadow: true, shadowRadius: 1.5 },
    fill: { color: '#bcd4ff', intensity: 0.22, azimuth: -130, elevation: 30, radius: 3.0, aim: DIR_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'dawn', name: 'Dawn',
    desc: 'Low warm pink-orange sun raking across the face with a cool blue sky fill. Illustrative.',
    background: '#c9a7a6', exposure: 0.82,
    ambient: { color: '#b4c2e2', ground: '#6b5d5a', intensity: 0.42 },
    key: { type: 'directional', color: '#ffb680', intensity: 1.55, azimuth: 68, elevation: 11, radius: 3.2, aim: DIR_AIM, castShadow: true, shadowRadius: 2.5 },
    fill: { color: '#8fb0ff', intensity: 0.32, azimuth: -100, elevation: 25, radius: 3.0, aim: DIR_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'sunset', name: 'Sunset',
    desc: 'Deep orange low side light from the model\u2019s right, with violet rim and dim dusk ambient. Illustrative.',
    background: '#6b4a52', exposure: 1.05,
    ambient: { color: '#8673a3', ground: '#5c4033', intensity: 0.55 },
    key: { type: 'directional', color: '#ff8a4d', intensity: 2.9, azimuth: -72, elevation: 7, radius: 3.2, aim: DIR_AIM, castShadow: true, shadowRadius: 2.0 },
    fill: { color: '#5c6a9e', intensity: 0.25, azimuth: 75, elevation: 20, radius: 3.0, aim: DIR_AIM },
    accents: [
      { id: 'rim', type: 'directional', color: '#9a7cff', intensity: 0.40, azimuth: 115, elevation: 25, radius: 3.0, aim: FACE_AIM, castShadow: false },
    ],
    flicker: [],
  },
  {
    id: 'moonlit-night', name: 'Moonlit night',
    desc: 'Cool blue-grey key from high right against a dark sky — low ambient, readable silhouette. Illustrative.',
    background: '#0b1220', exposure: 1.30,
    ambient: { color: '#22345a', ground: '#0b0e14', intensity: 0.40 },
    key: { type: 'directional', color: '#9fc0ff', intensity: 1.05, azimuth: -38, elevation: 48, radius: 3.2, aim: DIR_AIM, castShadow: true, shadowRadius: 3.0 },
    fill: { color: '#6f8fc8', intensity: 0.18, azimuth: 60, elevation: 20, radius: 3.0, aim: DIR_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'starry-night', name: 'Starry night',
    desc: 'Very low ambient: faint blue starlight from near-zenith, near-black sky, deep shadows. Illustrative.',
    background: '#05070d', exposure: 1.65,
    ambient: { color: '#16233f', ground: '#05070a', intensity: 0.16 },
    key: { type: 'directional', color: '#8fb2ff', intensity: 0.32, azimuth: 20, elevation: 62, radius: 3.2, aim: DIR_AIM, castShadow: true, shadowRadius: 2.0 },
    fill: { color: '#5f7fbf', intensity: 0.06, azimuth: -120, elevation: 15, radius: 3.0, aim: DIR_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'incandescent-interior', name: 'Incandescent interior',
    desc: 'Warm tungsten ceiling spot set behind-left with a warm brown ambient and soft shadow. Illustrative.',
    background: '#2a221c', exposure: 1.00,
    ambient: { color: '#8a6a4a', ground: '#3a2a1c', intensity: 0.28 },
    key: { type: 'spot', color: '#ffb066', intensity: 34, azimuth: -25, elevation: 38, radius: 2.3, aim: [0, 1.32, 0.02], angle: 0.58, penumbra: 0.55, castShadow: true, shadowRadius: 3 },
    fill: { color: '#b98a5c', intensity: 0.22, azimuth: 70, elevation: 15, radius: 3.0, aim: FACE_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'cool-overhead-office', name: 'Cool overhead office lighting',
    desc: 'Cool-white overhead panel spot directly above, slightly forward, with neutral grey ambient. Illustrative.',
    background: '#3a4048', exposure: 0.95,
    ambient: { color: '#dfe8f2', ground: '#5c5f66', intensity: 0.52 },
    key: { type: 'spot', color: '#eaf2ff', intensity: 20, azimuth: 0, elevation: 78, radius: 2.5, aim: [0, 1.28, 0.02], angle: 0.64, penumbra: 0.50, castShadow: true, shadowRadius: 2 },
    fill: { color: '#c8d4e4', intensity: 0.42, azimuth: 25, elevation: 15, radius: 3.0, aim: FACE_AIM },
    accents: [],
    flicker: [],
  },
  {
    id: 'candlelight', name: 'Candlelight',
    desc: 'Single warm candle point light low and close, right of the face; nearly no ambient; optional deterministic flicker. Illustrative.',
    background: '#0d0a08', exposure: 1.08,
    ambient: { color: '#2a1e14', ground: '#0a0705', intensity: 0.16 },
    key: { type: 'point', color: '#ff9a3c', intensity: 1.9, azimuth: 24, elevation: -8, radius: 0.62, aim: [0, 1.56, 0.04], castShadow: true, shadowMapSize: 512, shadowRadius: 2 },
    fill: { color: '#5a4026', intensity: 0.08, azimuth: -70, elevation: 20, radius: 3.0, aim: FACE_AIM },
    accents: [],
    flicker: [{ target: 'key', amplitude: 0.18, speed: 1.00, phase: 0.7 }],
  },
  {
    id: 'fireplace', name: 'Fireplace',
    desc: 'Orange-red fire glow low in front-right with deep warm ambient and stronger deterministic flicker. Illustrative.',
    background: '#1a0d09', exposure: 1.00,
    ambient: { color: '#5a2a16', ground: '#140a06', intensity: 0.26 },
    key: { type: 'point', color: '#ff6a1f', intensity: 3.3, azimuth: 38, elevation: -22, radius: 0.95, aim: [0, 1.30, 0.03], castShadow: true, shadowMapSize: 512, shadowRadius: 2 },
    fill: { color: '#6a3a20', intensity: 0.14, azimuth: -75, elevation: 20, radius: 3.0, aim: FACE_AIM },
    accents: [],
    flicker: [{ target: 'key', amplitude: 0.26, speed: 1.15, phase: 1.9 }],
  },
  {
    id: 'christmas-tree', name: 'Christmas tree',
    desc: 'Multiple coloured point lights (warm gold, red, green, blue, yellow, magenta) arranged like a lit tree beside the model; subtle deterministic twinkle. Illustrative.',
    background: '#0b1110', exposure: 1.00,
    ambient: { color: '#22322d', ground: '#0a0c0c', intensity: 0.26 },
    key: { type: 'point', color: '#ffd9a0', intensity: 1.5, azimuth: 50, elevation: 10, radius: 1.15, aim: [0, 1.40, 0.02], castShadow: true, shadowMapSize: 512, shadowRadius: 2 },
    fill: { color: '#2a4a44', intensity: 0.20, azimuth: 160, elevation: 25, radius: 3.0, aim: DIR_AIM },
    accents: [
      { id: 'red', type: 'point', color: '#ff3b30', intensity: 1.5, azimuth: -35, elevation: 20, radius: 1.10, aim: [0, 1.40, 0.02], castShadow: false },
      { id: 'green', type: 'point', color: '#34c759', intensity: 1.5, azimuth: 15, elevation: 32, radius: 1.25, aim: [0, 1.40, 0.02], castShadow: false },
      { id: 'blue', type: 'point', color: '#0a84ff', intensity: 1.6, azimuth: -8, elevation: -14, radius: 1.05, aim: [0, 1.40, 0.02], castShadow: false },
      { id: 'yellow', type: 'point', color: '#ffd60a', intensity: 1.3, azimuth: 70, elevation: 34, radius: 1.30, aim: [0, 1.40, 0.02], castShadow: false },
      { id: 'magenta', type: 'point', color: '#ff375f', intensity: 1.4, azimuth: -62, elevation: 4, radius: 1.20, aim: [0, 1.40, 0.02], castShadow: false },
    ],
    flicker: [
      { target: 'key', amplitude: 0.10, speed: 0.80, phase: 0.30 },
      { target: 'accent:0', amplitude: 0.16, speed: 0.90, phase: 1.10 },
      { target: 'accent:1', amplitude: 0.16, speed: 1.00, phase: 2.30 },
      { target: 'accent:2', amplitude: 0.16, speed: 0.85, phase: 3.40 },
      { target: 'accent:3', amplitude: 0.16, speed: 1.05, phase: 4.20 },
      { target: 'accent:4', amplitude: 0.16, speed: 0.95, phase: 5.10 },
    ],
  },
  {
    id: 'studio-portrait', name: 'Studio portrait',
    desc: 'Classic three-point setup: warm key spot front-left, cool fill from the right, white rim from behind above. Illustrative.',
    background: '#24262b', exposure: 0.95,
    ambient: { color: '#6a6f7a', ground: '#2a2a2a', intensity: 0.28 },
    key: { type: 'spot', color: '#fff0dd', intensity: 13, azimuth: 36, elevation: 22, radius: 1.9, aim: [0, 1.53, 0.04], angle: 0.50, penumbra: 0.5, castShadow: true, shadowRadius: 4 },
    fill: { color: '#bfd4ff', intensity: 0.42, azimuth: -42, elevation: 16, radius: 3.0, aim: FACE_AIM },
    accents: [
      { id: 'rim', type: 'directional', color: '#ffffff', intensity: 0.85, azimuth: 162, elevation: 38, radius: 3.0, aim: FACE_AIM, castShadow: false },
    ],
    flicker: [],
  },
  {
    id: 'dramatic-directional', name: 'Dramatic directional lighting',
    desc: 'One hard white directional slash from the side at low elevation; near-black ambient, high contrast. Illustrative.',
    background: '#0c0c0e', exposure: 1.14,
    ambient: { color: '#1c1e26', ground: '#08080a', intensity: 0.16 },
    key: { type: 'directional', color: '#ffffff', intensity: 4.6, azimuth: -82, elevation: 16, radius: 3.2, aim: DIR_AIM, castShadow: true, shadowRadius: 1.0 },
    fill: { color: '#2a2f3a', intensity: 0.14, azimuth: 60, elevation: 20, radius: 3.0, aim: DIR_AIM },
    accents: [],
    flicker: [],
  },
];
