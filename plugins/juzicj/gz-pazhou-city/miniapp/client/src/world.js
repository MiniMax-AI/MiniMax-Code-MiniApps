import { BufferGeometry, Color, Float32BufferAttribute, ShapeUtils, Vector2 } from '../vendor/three.module.js';

const FLOOR_HEIGHT = 3;
const PALETTE = {
  unknown: [0.66, 0.68, 0.69], public: [0.78, 0.71, 0.61], office: [0.52, 0.65, 0.73],
  retail: [0.76, 0.65, 0.57], residential: [0.77, 0.75, 0.69],
  tower: [0.72, 0.75, 0.8], industrial: [0.59, 0.62, 0.63],
};

function meshBuilder() {
  const positions = [], colors = [], uvs = [];
  const vertex = (p, color, uv = [p[0] / FLOOR_HEIGHT, p[2] / FLOOR_HEIGHT]) => {
    positions.push(...p);
    colors.push(...(typeof color === 'function' ? color(p) : color));
    uvs.push(...uv);
  };
  const triangle = (a, b, c, color, uv) => {
    vertex(a, color, uv?.[0]); vertex(b, color, uv?.[1]); vertex(c, color, uv?.[2]);
  };
  const quad = (a, b, c, d, color, uv) => {
    triangle(a, b, c, color, uv && [uv[0], uv[1], uv[2]]);
    triangle(a, c, d, color, uv && [uv[0], uv[2], uv[3]]);
  };
  return {
    triangle, quad,
    finish() {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
      geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
      geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
      geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      return geometry;
    },
  };
}

function cleanRing(ring = []) {
  const points = ring.filter((p, i) => i === 0 || p[0] !== ring[i - 1][0] || p[1] !== ring[i - 1][1]);
  if (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) {
    points.pop();
  }
  return points;
}

function polygonRings(polygon) {
  return [cleanRing(polygon.ring), ...(polygon.holes ?? []).map(cleanRing).filter(ring => ring.length >= 3)];
}

function surface(builder, rings, height, color) {
  const [outer, ...holes] = rings.map(ring => ring.map(([x, z]) => new Vector2(x, z)));
  const points = [outer, ...holes].flat();
  for (const face of ShapeUtils.triangulateShape(outer, holes)) {
    const p = face.map(i => [points[i].x, height, points[i].y]);
    // Positive Y is up; x/z triangle winding is the reverse of x/y winding.
    if ((p[1][0] - p[0][0]) * (p[2][2] - p[0][2]) -
        (p[1][2] - p[0][2]) * (p[2][0] - p[0][0]) > 0) [p[1], p[2]] = [p[2], p[1]];
    builder.triangle(...p, color);
  }
}

function building(builder, data) {
  const base = data.src === 'infill' ? [0.52, 0.59, 0.66] : PALETTE[data.kind] ?? PALETTE.unknown;
  const hash = [...String(data.id ?? data.ring[0])].reduce((n, c) =>
    Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
  const brightness = 0.92 + (hash & 65535) / 65535 * 0.16;
  const hue = ((hash >>> 16) / 65535 - 0.5) * 0.016;
  const color = new Color().fromArray(base).offsetHSL(hue, 0, 0).multiplyScalar(brightness).toArray();
  const bottom = data.minH ?? 0;
  const top = data.h;
  const rings = polygonRings(data);
  for (let i = 0; i < rings.length; i++) {
    let ring = rings[i];
    const vectors = ring.map(([x, z]) => new Vector2(x, z));
    // Outer walls face outwards; courtyard walls face into the hole.
    if (ShapeUtils.isClockWise(vectors) !== (i === 0)) ring = [...ring].reverse();
    let u = 0;
    for (let j = 0; j < ring.length; j++) {
      const a = ring[j], b = ring[(j + 1) % ring.length];
      const nextU = u + Math.hypot(b[0] - a[0], b[1] - a[1]) / FLOOR_HEIGHT;
      builder.quad([a[0], bottom, a[1]], [b[0], bottom, b[1]],
        [b[0], top, b[1]], [a[0], top, a[1]], color,
        [[u, bottom / FLOOR_HEIGHT], [nextU, bottom / FLOOR_HEIGHT],
          [nextU, top / FLOOR_HEIGHT], [u, top / FLOOR_HEIGHT]]);
      u = nextU;
    }
  }
  surface(builder, rings, top, color.map(c => Math.min(1, c * 1.08)));
}

function addBox(builder, x, z, width, height, depth, color) {
  const a = [x - width / 2, 0, z - depth / 2], b = [x + width / 2, 0, z - depth / 2];
  const c = [x + width / 2, 0, z + depth / 2], d = [x - width / 2, 0, z + depth / 2];
  const top = p => [p[0], height, p[2]];
  for (const [p, q] of [[b, a], [c, b], [d, c], [a, d]]) builder.quad(p, q, top(q), top(p), color);
  builder.quad(top(a), top(d), top(c), top(b), color);
  builder.quad(a, b, c, d, color);
}

function roadGeometry(road, builder, pillars, sidewalks, edges) {
  // Skip zero-length segments before computing normals, retaining any closing segment.
  const points = road.pts.filter((p, i) => i === 0 ||
    p[0] !== road.pts[i - 1][0] || p[1] !== road.pts[i - 1][1]);
  if (points.length < 2) return 0;
  const closed = points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1];
  const distances = [0], normals = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0], dz = points[i][1] - points[i - 1][1];
    const length = Math.hypot(dx, dz);
    distances.push(distances.at(-1) + length);
    normals.push([-dz / length, dx / length]);
  }
  const total = distances.at(-1);
  const offsets = points.map((_, i) => {
    const a = normals[closed && i === 0 ? normals.length - 1 : Math.max(0, i - 1)];
    const b = normals[closed && i === points.length - 1 ? 0 : Math.min(i, normals.length - 1)];
    const denominator = 1 + a[0] * b[0] + a[1] * b[1];
    if (denominator < 0.25) return b; // Bound the miter at sharp bends.
    return [(a[0] + b[0]) / denominator, (a[1] + b[1]) / denominator];
  });
  const height = s => road.bridge ? 0.12 + 5.88 * Math.min(1, s / 30, (total - s) / 30) : 0.12;
  const pedestrian = ['footway', 'pedestrian', 'steps', 'cycleway'].includes(road.cls);
  const color = pedestrian ? [0.77, 0.76, 0.7] : [0.28, 0.3, 0.32];
  const wide = road.w >= 11;
  let pillarCount = 0, nextPillar = 30;
  for (let i = 1; i < points.length; i++) {
    const start = distances[i - 1], end = distances[i], length = end - start;
    const at = (s, offset = 0) => {
      const t = (s - start) / length;
      return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t +
        (offsets[i - 1][0] + (offsets[i][0] - offsets[i - 1][0]) * t) * offset,
      height(s), points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t +
        (offsets[i - 1][1] + (offsets[i][1] - offsets[i - 1][1]) * t) * offset];
    };
    const cuts = [start, end];
    const decorCuts = [start, end];
    if (road.bridge) for (const s of [30, total - 30, total / 2]) {
      if (s > start && s < end) decorCuts.push(s);
    }
    decorCuts.sort((a, b) => a - b);
    const strip = (target, a, b, left, right, lift, tint) => {
      const point = (s, offset) => { const p = at(s, offset); p[1] += lift; return p; };
      target.quad(point(a, right), point(b, right), point(b, left), point(a, left), tint);
    };
    for (let j = 1; j < decorCuts.length; j++) {
      const a = decorCuts[j - 1], b = decorCuts[j];
      if (b - a < 1e-8) continue;
      for (const side of [-1, 1]) {
        const curb = side * road.w / 2, outside = curb + side * 1.6;
        strip(sidewalks, a, b, Math.min(curb, outside), Math.max(curb, outside), 0.02, [0.55, 0.56, 0.54]);
        if (wide) {
          const inner = curb - side * 0.15;
          strip(edges, a, b, Math.min(curb, inner), Math.max(curb, inner), 0.006, [0.95, 0.95, 0.95]);
        }
      }
    }
    if (wide) for (let s = (Math.floor(start / 6) + 1) * 6; s < end; s += 6) cuts.push(s);
    if (road.bridge) for (const s of [30, total - 30, total / 2]) if (s > start && s < end) cuts.push(s);
    cuts.sort((a, b) => a - b);
    const lanes = wide ? [-road.w / 2, -0.15, 0.15, road.w / 2] : [-road.w / 2, road.w / 2];
    for (let j = 1; j < cuts.length; j++) {
      const a = cuts[j - 1], b = cuts[j];
      if (b - a < 1e-8) continue;
      for (let k = 1; k < lanes.length; k++) {
        const stripColor = wide && k === 2 && Math.floor((a + b) / 12) % 2 === 0 ? [0.9, 0.88, 0.73] : color;
        builder.quad(at(a, lanes[k]), at(b, lanes[k]), at(b, lanes[k - 1]), at(a, lanes[k - 1]), stripColor);
      }
    }
    if (road.bridge) {
      while (nextPillar <= end && nextPillar < total) {
        const p = at(nextPillar);
        addBox(pillars, p[0], p[2], Math.min(2, road.w * 0.4), p[1], 2, [0.57, 0.58, 0.57]);
        pillarCount++;
        nextPillar += 30;
      }
    }
  }
  return pillarCount;
}

function towerGeometry(location) {
  const builder = meshBuilder();
  if (!location) return builder.finish();
  const color = PALETTE.tower, segments = 64;
  const radius = y => Math.sqrt(22 ** 2 + ((y <= 280 ? 60 ** 2 - 22 ** 2 : 45 ** 2 - 22 ** 2) /
    (y <= 280 ? 280 ** 2 : 174 ** 2)) * (y - 280) ** 2);
  const point = (y, r, angle) => [location.x + r * Math.cos(angle), y, location.z + r * Math.sin(angle)];
  const levels = [...new Set([0, 280, 454, ...Array.from({ length: 56 }, (_, i) => i * 8),
    ...Array.from({ length: 15 }, (_, i) => [(i + 1) * 30, (i + 1) * 30 + 1.5]).flat()])].sort((a, b) => a - b);
  const tint = (y, dark = false) => color.map(c => c * (0.72 + 0.36 * y / 600) * (dark ? 0.62 : 1));
  const band = (low, high, r0, r1) => {
    const dark = low >= 30 && ((low + high) / 2) % 30 < 1.5;
    for (let j = 0; j < segments; j++) {
      const a = j / segments * Math.PI * 2, b = (j + 1) / segments * Math.PI * 2;
      builder.quad(point(low, r0, b), point(low, r0, a), point(high, r1, a), point(high, r1, b), p => tint(p[1], dark));
    }
  };
  for (let i = 1; i < levels.length; i++) band(levels[i - 1], levels[i], radius(levels[i - 1]), radius(levels[i]));
  const mastLevels = [454, 480, 481.5, 510, 511.5, 540, 541.5, 570, 571.5, 600];
  for (let i = 1; i < mastLevels.length; i++) band(mastLevels[i - 1], mastLevels[i], 4, 4);
  for (const [y, r] of [[0, 60], [454, 45], [600, 4]]) {
    for (let j = 0; j < segments; j++) {
      const a = point(y, r, j / segments * Math.PI * 2), b = point(y, r, (j + 1) / segments * Math.PI * 2);
      builder.triangle([location.x, y, location.z], ...(y === 0 ? [a, b] : [b, a]), tint(y));
    }
  }
  return builder.finish();
}

/** Build CPU-side geometries only. All distances are in metres; z points south. */
export function buildWorld(sceneData) {
  const ground = meshBuilder(), roads = meshBuilder(), pillars = meshBuilder();
  // Visual strips stay separate from the road deck used by terrain/collision queries.
  const sidewalks = meshBuilder(), roadEdges = meshBuilder();
  const water = meshBuilder(), green = meshBuilder();
  ground.quad([-12000, 0, -8000], [-12000, 0, 8000], [12000, 0, 8000], [12000, 0, -8000], [0.42, 0.43, 0.38]);
  const stats = { buildings: 0, infillBuildings: 0, triangles: 0, chunks: 0, infillChunks: 0,
    roads: 0, bridges: 0, waterPolygons: 0, greenPolygons: 0, bridgePillars: 0 };
  for (const road of sceneData.roads ?? []) {
    if (road.tunnel || road.pts.length < 2) continue;
    stats.bridgePillars += roadGeometry(road, roads, pillars, sidewalks, roadEdges);
    stats.roads++;
    if (road.bridge) stats.bridges++;
  }
  for (const [polygons, builder, y, color, key] of [
    [sceneData.water ?? [], water, 0.05, [0.25, 0.49, 0.59], 'waterPolygons'],
    [sceneData.green ?? [], green, 0.08, [0.36, 0.56, 0.35], 'greenPolygons'],
  ]) for (const polygon of polygons) {
    surface(builder, polygonRings(polygon), y, color);
    stats[key]++;
  }
  const groups = { osm: new Map(), infill: new Map() };
  const towerBuilding = (sceneData.buildings ?? []).find(b => b.src === 'osm' && b.name === '广州塔');
  let towerLocation = (sceneData.landmarks ?? []).find(b => b.name === '广州塔');
  if (!towerLocation && towerBuilding) {
    const ring = cleanRing(towerBuilding.ring);
    towerLocation = { x: ring.reduce((n, p) => n + p[0], 0) / ring.length,
      z: ring.reduce((n, p) => n + p[1], 0) / ring.length };
  }
  for (const data of sceneData.buildings ?? []) {
    if (!groups[data.src]) continue;
    stats[data.src === 'osm' ? 'buildings' : 'infillBuildings']++;
    // The tower is represented once by its dedicated curved geometry, not a 600m prism.
    if (data === towerBuilding) continue;
    const ring = cleanRing(data.ring);
    const x = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
    const z = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    const key = `${Math.floor(x / 500)},${Math.floor(z / 500)}`;
    if (!groups[data.src].has(key)) groups[data.src].set(key, meshBuilder());
    building(groups[data.src].get(key), data);
  }
  const finishChunks = group => [...group.values()].map(builder => {
    const geometry = builder.finish();
    return { geometry, bbox: geometry.boundingBox.clone() };
  });
  const world = { ground: ground.finish(), roads: roads.finish(), bridgePillars: pillars.finish(),
    sidewalks: sidewalks.finish(), roadEdges: roadEdges.finish(),
    water: water.finish(), green: green.finish(), buildingChunks: finishChunks(groups.osm),
    infillChunks: finishChunks(groups.infill), cantonTower: towerGeometry(towerLocation), stats };
  stats.chunks = world.buildingChunks.length;
  stats.infillChunks = world.infillChunks.length;
  for (const geometry of [world.ground, world.roads, world.sidewalks, world.roadEdges, world.bridgePillars, world.water, world.green,
    world.cantonTower, ...world.buildingChunks.map(c => c.geometry), ...world.infillChunks.map(c => c.geometry)]) {
    stats.triangles += (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
  }
  return world;
}
