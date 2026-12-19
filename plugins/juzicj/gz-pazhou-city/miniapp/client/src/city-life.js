import * as THREE from '../vendor/three.module.js';
import { insidePolygon } from './player.js';

const SPEEDS = { motorway: 60, trunk: 60, primary: 45, secondary: 35, tertiary: 30, residential: 20 };
const PAINT = [0xe6e8e5, 0x255b94, 0xc64638, 0xd5aa48, 0x35484e, 0x6c8290];
const hash = text => [...text].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);

function path(points) {
  const distances = [0];
  for (let i = 1; i < points.length; i++) distances.push(distances.at(-1) + points[i].distanceTo(points[i - 1]));
  return { points, distances, length: distances.at(-1) };
}

/** Sample by arc length, including the last endpoint when distance === length. */
export function samplePath(route, distance) {
  const s = THREE.MathUtils.clamp(distance, 0, route.length);
  let low = 1, high = route.points.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (route.distances[mid] < s) low = mid + 1;
    else high = mid;
  }
  const a = route.points[low - 1], b = route.points[low];
  const direction = b.clone().sub(a).normalize();
  return { position: a.clone().lerp(b, (s - route.distances[low - 1]) /
    (route.distances[low] - route.distances[low - 1])), direction };
}

function roadPath(road) {
  const points = road.pts.filter((p, i) => !i || p[0] !== road.pts[i - 1][0] || p[1] !== road.pts[i - 1][1]);
  if (points.length < 2) return null;
  const route = path(points.map(([x, z]) => new THREE.Vector3(x, 0, z)));
  const closed = points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1];
  const normals = points.slice(1).map((p, i) => {
    const a = points[i], length = Math.hypot(p[0] - a[0], p[1] - a[1]);
    return new THREE.Vector2(-(p[1] - a[1]) / length, (p[0] - a[0]) / length);
  });
  const offsets = points.map((_, i) => {
    const a = normals[closed && !i ? normals.length - 1 : Math.max(0, i - 1)];
    const b = normals[closed && i === points.length - 1 ? 0 : Math.min(i, normals.length - 1)];
    const denominator = 1 + a.dot(b);
    return denominator < 0.25 ? b.clone() : a.clone().add(b).divideScalar(denominator);
  });
  const height = s => road.bridge ? 0.12 + 5.88 * Math.min(1, s / 30, (route.length - s) / 30) : 0.12;
  const at = (s, offset) => {
    const sample = samplePath(route, s);
    let i = 1;
    while (i < route.distances.length - 1 && route.distances[i] < s) i++;
    const t = (s - route.distances[i - 1]) / (route.distances[i] - route.distances[i - 1]);
    const normal = offsets[i - 1].clone().lerp(offsets[i], t);
    sample.position.x += normal.x * offset;
    sample.position.z += normal.y * offset;
    sample.position.y = height(s);
    return sample.position;
  };
  return { ...route, at };
}

export function buildCityLayout(data) {
  const lanes = [], lamps = [], trees = [];
  const roads = (data.roads ?? []).map((road, index) => ({ road, index,
    route: road.tunnel ? null : roadPath(road) })).filter(({ route }) => route);
  const roadside = [[lamps, 40, 1500, road => road.w >= 11],
    [trees, 25, 3000, road => road.w >= 7 && !road.bridge]].map(([target, minimum, limit, eligible]) => ({
    target, minimum, limit, eligible, candidates: [],
    spacing: Math.max(minimum, roads.reduce((sum, { road, route }) => sum + (eligible(road) ? route.length : 0), 0) / limit),
  }));
  const water = (data.water ?? []).map(polygon => ({ polygon,
    minX: Math.min(...polygon.ring.map(p => p[0])), maxX: Math.max(...polygon.ring.map(p => p[0])),
    minZ: Math.min(...polygon.ring.map(p => p[1])), maxZ: Math.max(...polygon.ring.map(p => p[1])) }));
  const inWater = p => water.some(w => p.x >= w.minX && p.x <= w.maxX && p.z >= w.minZ && p.z <= w.maxZ &&
    insidePolygon(p.x, p.z, w.polygon));
  for (const { index, road, route } of roads) {
    const id = road.id ?? String(index);
    if (SPEEDS[road.cls]) {
      const count = Math.max(1, Math.floor(road.lanes ?? 1));
      const left = Math.ceil(count / 2), right = count - left;
      for (let i = 0; i < count; i++) {
        // One-way lanes occupy one half; two-way lanes divide the two halves evenly.
        const offset = road.oneway ? -(i + 0.5) * road.w / (2 * count) :
          i < left ? -(i + 0.5) * road.w / (2 * left) : (i - left + 0.5) * road.w / (2 * right);
        const cuts = new Set(route.distances);
        for (let s = 0; s < route.length; s += 4) cuts.add(s);
        if (road.bridge) for (const s of [30, route.length - 30, route.length / 2]) {
          if (s > 0 && s < route.length) cuts.add(s);
        }
        const raw = path([...cuts].sort((a, b) => a - b).map(s => route.at(s, offset)));
        const samples = Math.ceil(raw.length / 4);
        const lane = path(Array.from({ length: samples + 1 }, (_, j) => samplePath(raw, raw.length * j / samples).position));
        lanes.push({ ...lane, id: `${id}:${i}`, offset, direction: !road.oneway && i >= left ? -1 : 1,
          speed: SPEEDS[road.cls] / 3.6 });
      }
    }
    for (const { spacing, minimum, eligible, candidates } of roadside) {
      if (!eligible(road)) continue;
      const points = [];
      // Even short roads receive a midpoint candidate instead of disappearing between samples.
      for (let s = Math.min(spacing / 2, route.length / 2), i = 0; s < route.length; s += spacing, i++) {
        const offset = (i % 2 ? -1 : 1) * (road.w / 2 + 1.5);
        let p = route.at(s, offset);
        if (inWater(p)) p = route.at(s, -offset);
        if (!inWater(p)) { p.roadIndex = index; points.push(p); }
      }
      // If all global samples are over water, look for a dry verge near an approach.
      for (let s = Math.min(minimum / 2, route.length / 2); !points.length && s < route.length; s += minimum / 2) {
        for (const side of [1, -1]) {
          const p = route.at(s, side * (road.w / 2 + 1.5));
          if (!inWater(p)) { p.roadIndex = index; points.push(p); break; }
        }
      }
      candidates.push(points);
    }
  }
  for (const { target, limit, candidates } of roadside) {
    // Give every road a turn before allocating another prop to any road.
    for (let round = 0; candidates.some(points => round < points.length) && target.length < limit; round++) {
      for (const points of candidates) {
        if (round < points.length && target.length < limit) target.push(points[round]);
      }
    }
  }
  const vehicles = [];
  const ordered = [...lanes].sort((a, b) => hash(a.id) - hash(b.id));
  for (let slot = 0; slot < 3; slot++) for (const lane of ordered) {
    if (vehicles.length === 400) break;
    const count = Math.min(3, Math.floor(lane.length / 16));
    if (slot >= count) continue;
    vehicles.push({ lane, distance: lane.length * ((hash(lane.id) % 1000) / 1000 + slot / count) % lane.length,
      paint: hash(`${lane.id}:${slot}`) % PAINT.length });
  }
  return { lanes, vehicles, lamps, trees };
}

function towerGrid(location) {
  const positions = [];
  if (location) for (let strand = 0; strand < 24; strand++) for (const direction of [-1, 1]) {
    const point = y => {
      const radius = 0.7 + Math.sqrt(22 ** 2 + ((y <= 280 ? 60 ** 2 - 22 ** 2 : 45 ** 2 - 22 ** 2) /
        (y <= 280 ? 280 ** 2 : 174 ** 2)) * (y - 280) ** 2);
      const angle = strand / 24 * Math.PI * 2 + direction * y / 454 * Math.PI * 1.5;
      return [location.x + radius * Math.cos(angle), y, location.z + radius * Math.sin(angle)];
    };
    for (let y = 0; y < 454; y += 4) positions.push(...point(y), ...point(Math.min(454, y + 4)));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x526f82, toneMapped: false }));
}

export function createCityLife(data) {
  const layout = buildCityLayout(data), group = new THREE.Group();
  const standard = color => new THREE.MeshStandardMaterial({ color, roughness: 0.75 });
  const carMaterial = standard(0xffffff), roofMaterial = standard(0xffffff);
  const lampMaterial = standard(0xffedb8), headlightMaterial = standard(0xfff4d5);
  const instance = (geometry, material, count) => {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };
  const body = instance(new THREE.BoxGeometry(1.7, 0.85, 4.1), carMaterial, layout.vehicles.length);
  const roof = instance(new THREE.BoxGeometry(1.45, 0.65, 2), roofMaterial, layout.vehicles.length);
  const headlights = instance(new THREE.BoxGeometry(0.4, 0.22, 0.08), headlightMaterial, layout.vehicles.length * 2);
  for (const mesh of [body, roof, headlights]) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const pole = instance(new THREE.CylinderGeometry(0.1, 0.15, 8, 6), standard(0x626d74), layout.lamps.length);
  const lamp = instance(new THREE.BoxGeometry(1.2, 0.3, 0.7), lampMaterial, layout.lamps.length);
  const trunk = instance(new THREE.CylinderGeometry(0.18, 0.3, 3, 6), standard(0x735238), layout.trees.length);
  const crown = instance(new THREE.IcosahedronGeometry(2.1, 1), standard(0x3f7247), layout.trees.length);
  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion();
  const dummy = new THREE.Object3D();
  for (const [points, meshes] of [[layout.lamps, [[pole, 4], [lamp, 8]]],
    [layout.trees, [[trunk, 1.5], [crown, 4]]]]) {
    points.forEach((p, i) => meshes.forEach(([mesh, y]) => {
      dummy.position.copy(p).y += y;
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }));
    for (const [mesh] of meshes) mesh.instanceMatrix.needsUpdate = true;
  }
  layout.vehicles.forEach((car, i) => {
    const color = new THREE.Color(PAINT[car.paint]);
    body.setColorAt(i, color);
    roof.setColorAt(i, color.clone().multiplyScalar(0.8));
  });
  const grid = towerGrid((data.landmarks ?? []).find(l => l.name === '广州塔'));
  group.add(grid);
  const stats = { vehicles: layout.vehicles.length, lamps: layout.lamps.length, trees: layout.trees.length,
    addedTriangles: group.children.filter(c => c.isInstancedMesh).reduce((n, mesh) =>
      n + mesh.count * (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3, 0) };
  const localZ = new THREE.Vector3(0, 0, 1), unit = new THREE.Vector3(1, 1, 1);
  function update(dt) {
    layout.vehicles.forEach((car, i) => {
      car.distance = (car.distance + car.lane.direction * car.lane.speed * dt) % car.lane.length;
      if (car.distance < 0) car.distance += car.lane.length;
      const { position, direction } = samplePath(car.lane, car.distance);
      direction.multiplyScalar(car.lane.direction);
      quaternion.setFromUnitVectors(localZ, direction);
      const place = (mesh, index, x, y, z) => {
        const p = new THREE.Vector3(x, y, z).applyQuaternion(quaternion).add(position);
        mesh.setMatrixAt(index, matrix.compose(p, quaternion, unit));
      };
      place(body, i, 0, 0.55, 0);
      place(roof, i, 0, 1.3, -0.15);
      place(headlights, i * 2, -0.55, 0.65, 2.09);
      place(headlights, i * 2 + 1, 0.55, 0.65, 2.09);
    });
    for (const mesh of [body, roof, headlights]) mesh.instanceMatrix.needsUpdate = true;
  }
  // Keep emissive properties allocated from the start so switching never rebuilds meshes.
  function setNight(night) {
    for (const material of [lampMaterial, headlightMaterial]) {
      material.emissive.set(0xffe4ac);
      material.emissiveIntensity = night ? 2.5 : 0;
    }
    grid.material.color.set(night ? 0x6fe7ff : 0x526f82);
  }
  update(0);
  setNight(false);
  return { group, layout, stats, update, setNight };
}
