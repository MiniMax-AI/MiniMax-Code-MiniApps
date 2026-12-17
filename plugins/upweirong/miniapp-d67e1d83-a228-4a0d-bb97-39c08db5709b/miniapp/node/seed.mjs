import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

/**
 * @param {Buffer} buffer
 * @returns {number}
 */
function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

/**
 * @param {string} type
 * @param {Buffer} data
 * @returns {Buffer}
 */
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

/**
 * Encode 8 bit RGB pixels as a PNG buffer using the Sub filter for gradients.
 * @param {number} width
 * @param {number} height
 * @param {Buffer} rgb
 * @returns {Buffer}
 */
export function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const base = y * (stride + 1);
    raw[base] = 1;
    for (let x = 0; x < stride; x += 1) {
      const current = rgb[y * stride + x];
      const left = x >= 3 ? rgb[y * stride + x - 3] : 0;
      raw[base + 1 + x] = (current - left) & 0xff;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * @param {number} seed
 * @returns {number}
 */
function hash01(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} value
 * @returns {number}
 */
function smoothstep(edge0, edge1, value) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

const DAY_PALETTE = {
  zenith: [26, 74, 148],
  horizon: [206, 224, 240],
  groundNear: [86, 96, 74],
  groundFar: [150, 160, 140],
  silhouette: [92, 104, 120],
  sunColor: [255, 246, 214],
  sunLongitude: 0.75,
  sunLatitude: 0.34,
  sunSigma: 0.16,
  sunStrength: 1,
  ridgeStrength: 0.075,
  ridgeSharp: 0.4,
  ringStrength: 0.06,
};

const DUSK_PALETTE = {
  zenith: [30, 28, 66],
  horizon: [240, 148, 86],
  groundNear: [46, 34, 28],
  groundFar: [120, 78, 56],
  silhouette: [38, 30, 44],
  sunColor: [255, 196, 118],
  sunLongitude: -1.15,
  sunLatitude: 0.08,
  sunSigma: 0.22,
  sunStrength: 1.15,
  ridgeStrength: 0.16,
  ridgeSharp: 0.72,
  ringStrength: 0.03,
};

/**
 * Render a stylised equirectangular panorama as raw RGB pixels.
 * @param {number} width
 * @param {number} height
 * @param {typeof DAY_PALETTE} palette
 * @returns {Buffer}
 */
function renderPanorama(width, height, palette) {
  const rgb = Buffer.alloc(width * height * 3);
  const halfPi = Math.PI / 2;
  const ridgeBuckets = 64;

  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / height;
    const latitude = (0.5 - v) * Math.PI;
    for (let x = 0; x < width; x += 1) {
      const u = (x + 0.5) / width;
      const longitude = (u - 0.5) * Math.PI * 2;

      let r;
      let g;
      let b;

      if (latitude >= 0) {
        const t = Math.pow(latitude / halfPi, 0.72);
        r = lerp(palette.horizon[0], palette.zenith[0], t);
        g = lerp(palette.horizon[1], palette.zenith[1], t);
        b = lerp(palette.horizon[2], palette.zenith[2], t);

        const wave =
          Math.sin(longitude * 2.3 + 1.1) * Math.sin(latitude * 8.5 + 0.4) +
          0.6 * Math.sin(longitude * 5.7 - 2.2) * Math.sin(latitude * 14 + 1.9);
        const cloudNoise = 0.5 + (0.5 * wave) / 1.6;
        const cloud = smoothstep(0.58, 0.96, cloudNoise) * smoothstep(0.02, 0.42, latitude);
        r = lerp(r, 246, cloud * 0.72);
        g = lerp(g, 248, cloud * 0.72);
        b = lerp(b, 252, cloud * 0.72);

        const sunCos =
          Math.sin(latitude) * Math.sin(palette.sunLatitude) +
          Math.cos(latitude) * Math.cos(palette.sunLatitude) * Math.cos(longitude - palette.sunLongitude);
        const angle = Math.acos(clamp(sunCos, -1, 1));
        const disc = smoothstep(palette.sunSigma * 0.55, palette.sunSigma * 0.12, angle);
        const glow = Math.exp(-(angle * angle) / (2 * palette.sunSigma * palette.sunSigma));
        const warmth = smoothstep(1.5, 0.05, angle) * 0.35;
        r = Math.min(255, r + palette.sunColor[0] * (disc * 0.95 + glow * 0.32 + warmth * 0.4) * palette.sunStrength);
        g = Math.min(255, g + palette.sunColor[1] * (disc * 0.95 + glow * 0.28 + warmth * 0.3) * palette.sunStrength);
        b = Math.min(255, b + palette.sunColor[2] * (disc * 0.95 + glow * 0.2 + warmth * 0.2) * palette.sunStrength);
      } else {
        const depth = Math.pow(-latitude / halfPi, 0.55);
        r = lerp(palette.groundFar[0], palette.groundNear[0], depth);
        g = lerp(palette.groundFar[1], palette.groundNear[1], depth);
        b = lerp(palette.groundFar[2], palette.groundNear[2], depth);

        const radius = Math.tan(-latitude);
        const ring = 0.5 + 0.5 * Math.sin(radius * 16);
        const spoke = 0.5 + 0.5 * Math.sin(longitude * 12);
        const pattern = (ring * 0.65 + spoke * 0.35) * palette.ringStrength;
        r *= 1 + pattern;
        g *= 1 + pattern;
        b *= 1 + pattern;

        const sunCos =
          Math.sin(latitude) * Math.sin(palette.sunLatitude) +
          Math.cos(latitude) * Math.cos(palette.sunLatitude) * Math.cos(longitude - palette.sunLongitude);
        const angle = Math.acos(clamp(sunCos, -1, 1));
        const glow = Math.exp(-(angle * angle) / (2 * 0.34 * 0.34));
        r = Math.min(255, r + palette.sunColor[0] * glow * 0.16);
        g = Math.min(255, g + palette.sunColor[1] * glow * 0.12);
        b = Math.min(255, b + palette.sunColor[2] * glow * 0.08);
      }

      const bucket = Math.floor(((longitude / (Math.PI * 2) + 0.5) * ridgeBuckets) % ridgeBuckets);
      const ridgeNoise = hash01(bucket * 3.17 + 0.5);
      const ridgeFine = hash01(bucket * 11.3 + 7.1);
      const ridgeHeight =
        palette.ridgeStrength * (0.35 + ridgeNoise * 1.3) * (1 - palette.ridgeSharp * ridgeFine * 0.5);
      if (latitude > -0.004 && latitude < ridgeHeight) {
        const shade = 0.86 + 0.14 * smoothstep(0, ridgeHeight, latitude);
        r = lerp(r, palette.silhouette[0] * shade, 0.94);
        g = lerp(g, palette.silhouette[1] * shade, 0.94);
        b = lerp(b, palette.silhouette[2] * shade, 0.94);
      }

      const offset = (y * width + x) * 3;
      rgb[offset] = Math.max(0, Math.min(255, Math.round(r)));
      rgb[offset + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgb[offset + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return rgb;
}

const DEMO_ALBUM_TITLE = '示例专辑 · 城市与山谷';
const DEMO_DAY_TITLE = '城市天台 · 日景';
const DEMO_DUSK_TITLE = '山谷 · 黄昏';

const DEMO_DAY = {
  initialYaw: 0,
  initialPitch: 0.28,
  hotspotYaw: 0.35,
  hotspotPitch: 0.28,
  hotspotLabel: '前往黄昏山谷',
};

const DEMO_DUSK = {
  initialYaw: -1.15,
  initialPitch: 0.05,
  hotspotYaw: -1.05,
  hotspotPitch: 0.05,
  hotspotLabel: '返回城市天台',
};

/**
 * Keep the shipped demo album in sync with this file, without touching albums
 * the user created. The update is idempotent so it never loops on a read.
 * @param {any} library
 */
export async function ensureDemoLibrary(library) {
  const existing = library.albums.find((album) => album.title === DEMO_ALBUM_TITLE);
  if (existing) return refreshDemoAlbum(library, existing);
  if (library.albums.length > 0) return null;
  return createDemoAlbum(library);
}

/**
 * @param {any} library
 */
async function createDemoAlbum(library) {
  const album = await library.createAlbum({
    title: DEMO_ALBUM_TITLE,
    description: '两个程序化生成的等距柱状投影场景，用于演示 720° 环视、场景切换与热点跳转。',
  });

  const dayBytes = encodePng(2048, 1024, renderPanorama(2048, 1024, DAY_PALETTE));
  const duskBytes = encodePng(2048, 1024, renderPanorama(2048, 1024, DUSK_PALETTE));
  const dayThumb = encodePng(512, 256, renderPanorama(512, 256, DAY_PALETTE));
  const duskThumb = encodePng(512, 256, renderPanorama(512, 256, DUSK_PALETTE));

  const dayScene = await library.createScene(album.id, {
    title: DEMO_DAY_TITLE,
    description: '正午时分的城市天台视野，拖动画面可以环视一周。',
    bytes: dayBytes,
    mime: 'image/png',
    width: 2048,
    height: 1024,
    source: { kind: 'demo' },
    initialYaw: DEMO_DAY.initialYaw,
    initialPitch: DEMO_DAY.initialPitch,
  });

  const duskScene = await library.createScene(album.id, {
    title: DEMO_DUSK_TITLE,
    description: '日落时分的山谷轮廓，适合观察天光过渡。',
    bytes: duskBytes,
    mime: 'image/png',
    width: 2048,
    height: 1024,
    source: { kind: 'demo' },
    initialYaw: DEMO_DUSK.initialYaw,
    initialPitch: DEMO_DUSK.initialPitch,
  });

  await library.setSceneThumb(dayScene.id, { bytes: dayThumb, mime: 'image/png', width: 512, height: 256 });
  await library.setSceneThumb(duskScene.id, { bytes: duskThumb, mime: 'image/png', width: 512, height: 256 });
  await library.updateScene(dayScene.id, {
    hotspots: [
      {
        label: DEMO_DAY.hotspotLabel,
        yaw: DEMO_DAY.hotspotYaw,
        pitch: DEMO_DAY.hotspotPitch,
        targetSceneId: duskScene.id,
      },
    ],
  });
  await library.updateScene(duskScene.id, {
    hotspots: [
      {
        label: DEMO_DUSK.hotspotLabel,
        yaw: DEMO_DUSK.hotspotYaw,
        pitch: DEMO_DUSK.hotspotPitch,
        targetSceneId: dayScene.id,
      },
    ],
  });

  return album;
}

/**
 * @param {any} library
 * @param {any} album
 */
async function refreshDemoAlbum(library, album) {
  const day = album.scenes.find((scene) => scene.title === DEMO_DAY_TITLE);
  const dusk = album.scenes.find((scene) => scene.title === DEMO_DUSK_TITLE);
  if (!day || !dusk) return null;

  if (!matchesDemoSpec(day, DEMO_DAY, dusk.id)) {
    await library.updateScene(day.id, {
      initialYaw: DEMO_DAY.initialYaw,
      initialPitch: DEMO_DAY.initialPitch,
      hotspots: [
        {
          label: DEMO_DAY.hotspotLabel,
          yaw: DEMO_DAY.hotspotYaw,
          pitch: DEMO_DAY.hotspotPitch,
          targetSceneId: dusk.id,
        },
      ],
    });
  }
  if (!matchesDemoSpec(dusk, DEMO_DUSK, day.id)) {
    await library.updateScene(dusk.id, {
      initialYaw: DEMO_DUSK.initialYaw,
      initialPitch: DEMO_DUSK.initialPitch,
      hotspots: [
        {
          label: DEMO_DUSK.hotspotLabel,
          yaw: DEMO_DUSK.hotspotYaw,
          pitch: DEMO_DUSK.hotspotPitch,
          targetSceneId: day.id,
        },
      ],
    });
  }
  return album;
}

/**
 * @param {any} scene
 * @param {any} spec
 * @param {string} targetSceneId
 * @returns {boolean}
 */
function matchesDemoSpec(scene, spec, targetSceneId) {
  if (Math.abs((scene.initialYaw ?? 0) - spec.initialYaw) > 1e-6) return false;
  if (Math.abs((scene.initialPitch ?? 0) - spec.initialPitch) > 1e-6) return false;
  const hotspots = Array.isArray(scene.hotspots) ? scene.hotspots : [];
  if (hotspots.length !== 1) return false;
  const hotspot = hotspots[0];
  return (
    hotspot.targetSceneId === targetSceneId &&
    hotspot.label === spec.hotspotLabel &&
    Math.abs(hotspot.yaw - spec.hotspotYaw) < 1e-6 &&
    Math.abs(hotspot.pitch - spec.hotspotPitch) < 1e-6
  );
}
