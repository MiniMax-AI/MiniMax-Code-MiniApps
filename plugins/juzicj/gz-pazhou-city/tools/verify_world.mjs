import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildWorld } from '../miniapp/client/src/world.js';
import { createCollisionIndex } from '../miniapp/client/src/collision.js';
import { createPlayer, createTerrainQueries, insidePolygon } from '../miniapp/client/src/player.js';
import { PerspectiveCamera } from '../miniapp/client/vendor/three.module.js';
import * as THREE from '../miniapp/client/vendor/three.module.js';
import { buildCityLayout, createCityLife, samplePath } from '../miniapp/client/src/city-life.js';
import { createMaterials, createSky } from '../miniapp/client/src/materials.js';
import { createTimeOfDay, createSunShadow } from '../miniapp/client/src/time-of-day.js';
import { createHud } from '../miniapp/client/src/hud.js';

const data = JSON.parse(await readFile(new URL('../miniapp/client/data/scene.json', import.meta.url), 'utf8'));
const world = buildWorld(data);
const chunks = [...world.buildingChunks, ...world.infillChunks];
const geometries = [world.ground, world.roads, world.sidewalks, world.roadEdges, world.bridgePillars, world.water, world.green,
  world.cantonTower, ...chunks.map(c => c.geometry)];
const triangles = geometries.reduce((sum, g) => sum + (g.index?.count ?? g.getAttribute('position').count) / 3, 0);
assert.equal(world.stats.buildings, data.buildings.filter(b => b.src === 'osm').length);
assert.equal(world.stats.infillBuildings, data.buildings.filter(b => b.src === 'infill').length);
assert.equal(triangles, world.stats.triangles);
assert(triangles > 0 && triangles <= 1_500_000, 'triangle budget');
// Baseline world geometry was 279169 triangles; props and sky have no added triangles.
assert(triangles - 279169 <= 150000, 'T-513 visual triangle increment stays within 150000');
console.log(`VISUAL TRIANGLE INCREMENT OK ${triangles - 279169} / 150000`);
assert.equal(world.stats.chunks, world.buildingChunks.length);
assert.equal(world.stats.infillChunks, world.infillChunks.length);
for (const geometry of geometries) {
  assert(geometry.isBufferGeometry);
  for (const value of geometry.getAttribute('position').array) assert(Number.isFinite(value), 'finite vertex');
  for (const name of ['color', 'uv', 'normal']) {
    const attribute = geometry.getAttribute(name);
    assert.equal(attribute.count, geometry.getAttribute('position').count);
    for (const value of attribute.array) assert(Number.isFinite(value), `finite ${name}`);
  }
}
for (const { geometry, bbox } of chunks) {
  geometry.computeBoundingBox();
  assert(bbox.equals(geometry.boundingBox), 'chunk bbox matches geometry');
  assert(bbox.min.x >= -3200 && bbox.max.x <= 3200 && bbox.min.z >= -1700 && bbox.max.z <= 1700, 'building bounds');
}
assert.equal(world.ground.boundingBox.min.x, -12000);
assert.equal(world.ground.boundingBox.max.x, 12000);
assert.equal(world.ground.boundingBox.min.z, -8000);
assert.equal(world.ground.boundingBox.max.z, 8000);
assert.equal(world.ground.boundingBox.min.y, 0);
assert.equal(world.ground.boundingBox.max.y, 0);
assert(world.cantonTower.getAttribute('position').count > 0, 'tower exists');
assert(world.cantonTower.boundingBox.max.y - world.cantonTower.boundingBox.min.y >= 590, 'tower height');
assert(world.cantonTower.boundingBox.min.x >= -3200 && world.cantonTower.boundingBox.max.x <= 3200 &&
  world.cantonTower.boundingBox.min.z >= -1700 && world.cantonTower.boundingBox.max.z <= 1700, 'tower bounds');
const tower = data.landmarks.find(b => b.name === '广州塔');
assert(tower, 'tower landmark');
for (const [height, radius] of [[0, 60], [280, 22], [454, 45], [600, 4]]) {
  const positions = world.cantonTower.getAttribute('position');
  let maxRadius = 0;
  for (let i = 0; i < positions.count; i++) {
    if (Math.abs(positions.getY(i) - height) < 0.001) maxRadius = Math.max(maxRadius,
      Math.hypot(positions.getX(i) - tower.x, positions.getZ(i) - tower.z));
  }
  assert(Math.abs(maxRadius - radius) < 0.01, `tower radius at ${height}m`);
}
const spawn = { x: tower.x, y: 0, z: tower.z + 120 };
const collision = createCollisionIndex(data.buildings);
assert(!collision.isBlocked(spawn.x, spawn.z, 0.5), 'spawn outside buildings');
function pointSegmentDistance(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = dx === 0 && dz === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
}
let nearestRoad = Infinity;
for (const road of data.roads.filter(r => !r.tunnel)) {
  for (let i = 1; i < road.pts.length; i++) nearestRoad = Math.min(nearestRoad,
    pointSegmentDistance(spawn.x, spawn.z, road.pts[i - 1], road.pts[i]));
}
assert(nearestRoad < 80, 'spawn near a road');

// Small fixtures verify holes, bridge transitions, UV tiling and swept collision.
const roadCases = [
  { pts: [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]], w: 6, cls: 'primary' },
  { pts: [[0, 40], [0, 40], [20, 40], [20, 40], [20, 60]], w: 6, cls: 'primary' },
  { pts: [[0, 80], [0, 80], [0, 80]], w: 6, cls: 'primary' },
];
for (const road of roadCases) {
  const roadWorld = buildWorld({ roads: [road] });
  for (const geometry of [roadWorld.ground, roadWorld.roads, roadWorld.bridgePillars,
    roadWorld.water, roadWorld.green, roadWorld.cantonTower]) {
    for (const name of ['position', 'normal', 'color', 'uv']) {
      for (const value of geometry.getAttribute(name).array) assert(Number.isFinite(value), `road fixture finite ${name}`);
    }
  }
  const positions = roadWorld.roads.getAttribute('position');
  if (road === roadCases[0]) {
    assert(positions.count > 0, 'closed road produces geometry');
    for (const [first, last] of [[0, positions.count - 5], [5, positions.count - 4]]) {
      assert.deepEqual([positions.getX(first), positions.getZ(first)],
        [positions.getX(last), positions.getZ(last)], 'closed road seam shares offsets');
    }
  } else if (road === roadCases[1]) assert(positions.count > 0, 'duplicate points retain nonzero segments');
  else assert.equal(positions.count, 0, 'all-zero segments produce no road vertices');
}
console.log('CLOSED/ZERO-LENGTH ROAD FIXTURES OK');
// Each renderable road must have both sidewalk strips; wide roads also have both edge lines.
let checkedRoads = 0;
for (const road of data.roads.filter(road => !road.tunnel)) {
  const points = road.pts.filter((p, i) => !i || p[0] !== road.pts[i - 1][0] || p[1] !== road.pts[i - 1][1]);
  const visual = buildWorld({ roads: [road] });
  const sides = visual.sidewalks.getAttribute('position'), edges = visual.roadEdges.getAttribute('position');
  if (points.length < 2) { assert.equal(sides.count, 0); assert.equal(edges.count, 0); continue; }
  assert(sides.count >= (points.length - 1) * 12, 'each road segment has a quad on each sidewalk side');
  assert.equal(sides.count % 12, 0, 'sidewalks occur in pairs');
  assert.equal(edges.count, road.w >= 11 ? sides.count : 0, 'only wide roads have two edge strips');
  for (const p of [sides, edges]) {
    for (const v of p.array) assert(Number.isFinite(v), 'finite visual strip vertices');
  }
  checkedRoads++;
}
for (const width of [6, 10.99, 11, 18]) {
  const visual = buildWorld({ roads: [{ pts: [[0, 0], [20, 0]], w: width, cls: 'primary' }] });
  const checkStrip = (geometry, expected, y) => {
    const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
    assert.equal(p.count, 12, 'two strips, one quad per side');
    for (let side = 0; side < 2; side++) {
      const zs = Array.from({ length: 6 }, (_, i) => p.getZ(side * 6 + i));
      assert(Math.abs(Math.min(...zs) - expected[side][0]) < 1e-5, 'strip inner/outer boundary');
      assert(Math.abs(Math.max(...zs) - expected[side][1]) < 1e-5, 'strip width');
    }
    for (let i = 0; i < p.count; i++) {
      assert(Math.abs(p.getY(i) - y) < 1e-6, 'strip height');
      assert(n.getY(i) > 0.99, 'strip faces up');
    }
  };
  checkStrip(visual.sidewalks, [[-width / 2 - 1.6, -width / 2], [width / 2, width / 2 + 1.6]], 0.14);
  if (width >= 11) checkStrip(visual.roadEdges,
    [[-width / 2, -width / 2 + 0.15], [width / 2 - 0.15, width / 2]], 0.126);
  else assert.equal(visual.roadEdges.getAttribute('position').count, 0);
}
console.log(`SIDEWALKS BOTH SIDES / 1.6m / 0.14m AND WIDE ROAD EDGES / 0.15m OK (${checkedRoads} roads)`);
const footprint = { src: 'osm', kind: 'office', h: 12, minH: 0,
  ring: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [[[3, 3], [7, 3], [7, 7], [3, 7]]] };
const fixture = buildWorld({ buildings: [footprint], water: [footprint], green: [footprint],
  roads: [{ pts: [[0, 20], [100, 20]], w: 12, bridge: true, cls: 'primary' },
    { pts: [[0, 40], [100, 40]], w: 6, tunnel: true, cls: 'primary' }], landmarks: [] });
for (const [geometry, expectedHeight] of [[fixture.water, 0.05], [fixture.green, 0.08]]) {
  const p = geometry.getAttribute('position');
  let area = 0;
  for (let i = 0; i < p.count; i += 3) {
    area += Math.abs((p.getX(i + 1) - p.getX(i)) * (p.getZ(i + 2) - p.getZ(i)) -
      (p.getZ(i + 1) - p.getZ(i)) * (p.getX(i + 2) - p.getX(i))) / 2;
  }
  assert.equal(area, 84, 'polygon hole is not filled');
  assert(Math.abs(geometry.boundingBox.min.y - expectedHeight) < 1e-6);
  assert(Math.abs(geometry.boundingBox.max.y - expectedHeight) < 1e-6);
}
assert.equal(fixture.stats.roads, 1, 'tunnel excluded');
assert.equal(fixture.stats.bridgePillars, 3, 'pillars every 30m');
assert(Math.abs(fixture.roads.boundingBox.min.y - 0.12) < 1e-6);
assert(Math.abs(fixture.roads.boundingBox.max.y - 6) < 1e-6);
const rp = fixture.roads.getAttribute('position');
for (const value of fixture.roads.getAttribute('normal').array.filter((_, i) => i % 3 === 1)) {
  assert(value > 0, 'road faces upward');
}
for (let i = 0; i < rp.count; i++) {
  const x = rp.getX(i);
  assert(Math.abs(rp.getY(i) - (0.12 + 5.88 * Math.min(1, x / 30, (100 - x) / 30))) < 1e-5, 'bridge slope');
}
for (const [geometry, lift] of [[fixture.sidewalks, 0.02], [fixture.roadEdges, 0.006]]) {
  const positions = geometry.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const deck = 0.12 + 5.88 * Math.min(1, x / 30, (100 - x) / 30);
    assert(Math.abs(positions.getY(i) - deck - lift) < 1e-5, 'visual strips follow bridge slope');
  }
}
const buildingUV = fixture.buildingChunks[0].geometry.getAttribute('uv');
assert([...buildingUV.array].some(v => v > 1), 'wall UVs tile');
const ci = createCollisionIndex([footprint]);
assert(ci.isBlocked(1, 1, 0));
assert(!ci.isBlocked(5, 5, 0.5), 'courtyard free');
assert(ci.isBlocked(3.1, 5, 0.2), 'courtyard boundary');
assert(ci.isBlocked(-0.25, 5, 0.5), 'circle intersects wall');
assert(!ci.isBlocked(-1, 5, 0.5));
const escape = ci.resolveMove(1, 1, -4, 1, 0.4);
assert([escape.x, escape.z].every(Number.isFinite), 'escape returns finite coordinates');
assert(!insidePolygon(escape.x, escape.z, footprint) && !ci.isBlocked(escape.x, escape.z, 0.4),
  '5m move from inside a building escapes its footprint and collision margin');
console.log('BLOCKED START ESCAPE (5m) OK');
const move = ci.resolveMove(-5, 5, 15, 5, 0.5);
assert(move.x < -0.5 && !ci.isBlocked(move.x, move.z, 0.5), 'swept move stops before wall');
const longMove = ci.resolveMove(-100, 5, 100, 5, 0.5);
assert([longMove.x, longMove.z].every(Number.isFinite), '200m move returns finite coordinates');
assert(longMove.x < -0.5 && !ci.isBlocked(longMove.x, longMove.z, 0.5), '200m move stops before building');
assert.deepEqual(ci.resolveMove(-100, -20, 100, -20, 0.5), { x: 100, z: -20 }, '200m unobstructed move reaches target');
console.log('200m COLLISION FIXTURE OK');
assert.deepEqual(ci.resolveMove(-5, -5, -3, -3, 0.5), { x: -3, z: -3 });
const thin = createCollisionIndex([{ ring: [[47.99, -5], [48.01, -5], [48.01, 5], [47.99, 5]] }]);
assert(thin.resolveMove(0, 0, 100, 0, 0).x < 47.99, 'thin wall across grid boundary');
console.log('GEOMETRY/COLLISION FIXTURES OK');

const terrain = createTerrainQueries(data, world.roads);
const bridge = data.roads.find(road => road.bridge && !road.tunnel && road.name === '琶洲大桥');
assert(bridge, 'scene has a Pazhou bridge road');
let underBridge;
for (let i = 1; i < bridge.pts.length && !underBridge; i++) {
  const a = bridge.pts[i - 1], b = bridge.pts[i];
  for (let step = 1; step < 100; step++) {
    const x = a[0] + (b[0] - a[0]) * step / 100, z = a[1] + (b[1] - a[1]) * step / 100;
    const surface = terrain.surface(x, z);
    if (surface.bridgeY > 2.5 && data.water.some(p => p.kind === 'river' && insidePolygon(x, z, p))) {
      underBridge = { x, z, ...surface };
      break;
    }
  }
}
assert(underBridge, 'query point lies in both a scene bridge projection and Pearl River water');
assert.equal(underBridge.y, -0.35, 'under-bridge query retains water height');
assert.equal(underBridge.water, true, 'under-bridge query retains water slowdown');
assert(underBridge.bridgeY > underBridge.y, 'bridge height is returned separately');
console.log(`UNDER-BRIDGE WATER OK ${JSON.stringify(underBridge)}`);

// Exercise the caller's walking/teleport decisions and the infill toggle without a browser renderer.
const playerData = { buildings: [{ ...footprint, src: 'infill', holes: [] }], landmarks: [],
  roads: [{ pts: [[0, 20], [100, 20]], w: 12, bridge: true, cls: 'primary' }],
  water: [{ ring: [[40, 10], [60, 10], [60, 30], [40, 30]] }] };
const playerWorld = buildWorld(playerData);
const keyListeners = new Map();
const savedWindow = globalThis.window, savedDocument = globalThis.document;
try {
  globalThis.window = { addEventListener(type, callback) { keyListeners.set(type, callback); } };
  globalThis.document = { addEventListener() {} };
  const scenePlayer = createPlayer({ data: { buildings: [], landmarks: [] }, terrain,
    camera: new PerspectiveCamera(), canvas: { addEventListener() {} } });
  scenePlayer.position.set(2722.7, -0.35, -65.7);
  const cameraSurface = scenePlayer.walkingSurface(scenePlayer.position.x, scenePlayer.position.z);
  assert.equal(cameraSurface.y, -0.35, 'camera surface query uses water height below the scene bridge');
  assert(cameraSurface.bridgeY > cameraSurface.y, 'camera surface query does not select the scene bridge deck');
  scenePlayer.position.y = cameraSurface.bridgeY;
  assert.equal(scenePlayer.walkingSurface(scenePlayer.position.x, scenePlayer.position.z).y,
    cameraSurface.bridgeY, 'camera surface query uses the bridge deck for a player on the deck');
  const playerCamera = new PerspectiveCamera();
  const player = createPlayer({ data: playerData, terrain: createTerrainQueries(playerData, playerWorld.roads),
    camera: playerCamera, canvas: { addEventListener() {} } });
  player.group.traverse(part => { if (part.isMesh) assert.equal(part.castShadow, true, 'all player parts cast shadows'); });
  const keyDown = code => keyListeners.get('keydown')({ code, target: { tagName: 'CANVAS' }, preventDefault() {} });
  const keyUp = code => keyListeners.get('keyup')({ code });
  player.teleport(50, 13.95);
  keyDown('KeyS');
  player.update(0.05);
  keyUp('KeyS');
  const cameraLanding = player.walkingSurface(playerCamera.position.x, playerCamera.position.z);
  assert.equal(cameraLanding.y, -0.35, 'camera landing below the bridge selects water');
  assert.equal(cameraLanding.bridgeY, 6, 'camera is inside the bridge projection');
  assert(playerCamera.position.y < 6, 'camera remains below the bridge deck while wading');
  console.log('UNDER-BRIDGE CAMERA SURFACE OK');
  player.teleport(50, 26.05);
  keyDown('KeyW');
  player.update(0.05);
  assert(player.position.z < 26, 'walk enters the bridge projection from the side');
  assert.equal(player.position.y, -0.35, 'walking below the bridge stays at water height');
  assert(Math.abs(player.speedKmh - 3.2 * 0.5 * 3.6) < 1e-8, 'walking below the bridge uses half speed');
  player.teleport(50, 20);
  assert.equal(player.position.y, 6, 'teleport onto a bridge lands on the deck');
  player.update(0.05);
  assert.equal(player.position.y, 6, 'walking on the deck stays on the deck');
  assert(Math.abs(player.speedKmh - 3.2 * 3.6) < 1e-8, 'walking on the deck uses full speed');
  keyUp('KeyW');
  player.teleport(-0.05, 20);
  keyDown('KeyD');
  for (let i = 0; i < 250; i++) player.update(0.05);
  assert.equal(player.position.y, 6, 'walking up the ramp reaches the deck');
  player.setInfillVisible(false);
  player.teleport(1, 1);
  player.setInfillVisible(true);
  assert.equal(player.infillCollisionDeferred, true, 'infill collision is deferred inside a footprint');
  player.update(0.05);
  assert(player.position.x > 1, 'player can move after showing overlapping infill');
  const escapeStart = player.position.x;
  for (let i = 0; i < 200; i++) player.update(30 / 3.2 / 200);
  assert(Math.abs(player.position.x - escapeStart - 30) < 1e-8, 'walk 30m out of overlapping infill');
  assert.equal(player.infillCollisionDeferred, false, 'infill collision automatically resumes after leaving the footprint');
  assert(createCollisionIndex(playerData.buildings).isBlocked(1, 1, 0.4), 'same infill footprint is blocked');
  keyUp('KeyD');
  keyDown('KeyA');
  for (let i = 0; i < 240; i++) player.update(0.05);
  assert(player.position.x > 10.4 && player.position.x < 10.6, 'restored collision stops re-entry into the same infill building');
  keyUp('KeyA');
  console.log('INFILL COLLISION RESTORED AFTER 30m OK');
  player.teleport(-0.25, 1);
  player.setInfillVisible(true);
  assert.equal(player.infillCollisionDeferred, true, 'infill collision is deferred within the 0.4m margin');
  player.teleport(-1, 1);
  player.setInfillVisible(true);
  assert.equal(player.infillCollisionDeferred, false, 'infill collision can be enabled at a clear location');
  keyUp('KeyD');
} finally {
  if (savedWindow === undefined) delete globalThis.window;
  else globalThis.window = savedWindow;
  if (savedDocument === undefined) delete globalThis.document;
  else globalThis.document = savedDocument;
}
console.log('PLAYER BRIDGE/WATER/RAMP/TELEPORT AND INFILL TOGGLE OK');

const cityLife = createCityLife(data);
assert(cityLife.stats.vehicles > 0 && cityLife.stats.vehicles <= 400, 'vehicle cap');
assert(cityLife.stats.lamps > 0 && cityLife.stats.lamps <= 1500, 'lamp cap');
assert(cityLife.stats.trees > 0 && cityLife.stats.trees <= 3000, 'tree cap');
const addedTriangles = cityLife.group.children.filter(mesh => mesh.isInstancedMesh).reduce((n, mesh) =>
  n + mesh.count * (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3, 0);
assert.equal(addedTriangles, cityLife.stats.addedTriangles);
assert(addedTriangles <= 600_000, 'added triangle budget');
for (const mesh of cityLife.group.children) {
  if (mesh.isInstancedMesh) {
    assert.equal(mesh.castShadow, true, 'trees, lamps and cars cast shadows');
    assert.equal(mesh.frustumCulled, false, 'instances cannot be culled using stale bounds');
    for (const value of mesh.instanceMatrix.array) assert(Number.isFinite(value), 'finite instance transform');
  }
  for (const value of mesh.geometry.getAttribute('position').array) assert(Number.isFinite(value), 'finite added geometry');
}
for (const point of [...cityLife.layout.lamps, ...cityLife.layout.trees]) {
  assert(!data.water.some(polygon => insidePolygon(point.x, point.z, polygon)), 'roadside props avoid water');
}
for (const [kind, minimum, limit, eligible] of [
  ['lamps', 40, 1500, road => !road.tunnel && road.w >= 11],
  ['trees', 25, 3000, road => !road.tunnel && road.w >= 7 && !road.bridge],
]) {
  const roads = data.roads.map((road, index) => ({ road, index,
    length: road.pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - road.pts[i][0], p[1] - road.pts[i][1]), 0),
  })).filter(({ road }) => eligible(road));
  const spacing = Math.max(minimum, roads.reduce((sum, road) => sum + road.length, 0) / limit);
  const covered = new Set(cityLife.layout[kind].map(point => point.roadIndex));
  assert(cityLife.layout[kind].length <= limit, `${kind} stay within global cap`);
  for (const { index, length } of roads) {
    if (length >= spacing) assert(covered.has(index), `${kind} cover eligible road ${index} at least one global spacing long`);
  }
  const ratio = roads.filter(({ index }) => covered.has(index)).length / roads.length;
  assert(ratio >= 0.9, `${kind} cover at least 90% of eligible roads`);
  console.log(`ROADSIDE GLOBAL COVERAGE OK ${kind}: ${covered.size}/${roads.length} (${(ratio * 100).toFixed(1)}%); spacing: ${spacing.toFixed(3)}m`);
}
const grid = cityLife.group.children.find(mesh => mesh.isLineSegments);
assert(grid.geometry.getAttribute('position').count > 0, 'tower diagonal grid exists');
assert.equal(grid.material.color.getHex(), 0x526f82, 'daytime diagonal grid is darker');
{
  const positions = world.cantonTower.getAttribute('position'), colors = world.cantonTower.getAttribute('color');
  const valuesAt = height => Array.from({ length: positions.count }, (_, i) => i)
    .filter(i => Math.abs(positions.getY(i) - height) < 0.001).map(i => colors.getX(i));
  assert(Math.max(...valuesAt(454)) > Math.max(...valuesAt(0)), 'tower is brighter at the top');
  for (let height = 30; height <= 450; height += 30) {
    const values = valuesAt(height);
    assert(Math.min(...values) < Math.max(...values) * 0.7, `dark tower ring at ${height}m`);
  }
}
{
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight();
  sun.position.set(-1400, 2400, 900);
  const boxes = [0, 120, 150, 1000].map(x => {
    const geometry = new THREE.BoxGeometry(1, 10, 1).translate(x, 5, 0);
    geometry.computeBoundingBox();
    return new THREE.Mesh(geometry);
  });
  const shadows = createSunShadow({ scene, sun, buildingMeshes: boxes });
  assert.equal(sun.target.parent, scene, 'sun target belongs to scene');
  assert.deepEqual(sun.shadow.mapSize.toArray(), [2048, 2048]);
  const camera = sun.shadow.camera;
  assert.deepEqual([camera.left, camera.right, camera.top, camera.bottom, camera.near, camera.far], [-120, 120, 120, -120, 1, 1200]);
  const position = new THREE.Vector3();
  shadows.update(position);
  assert.deepEqual(boxes.map(mesh => mesh.castShadow), [true, true, false, false], 'only chunks intersecting nearby 120m cast');
  const basis = new THREE.Matrix4().lookAt(sun.position, sun.target.position, camera.up);
  const axis = new THREE.Vector3().setFromMatrixColumn(basis, 0), texel = 240 / 2048;
  const previous = sun.target.position.clone();
  shadows.update(position.clone().addScaledVector(axis, texel * 0.1));
  assert(sun.target.position.distanceTo(previous) < 1e-9, 'sub-texel movement keeps light-space anchor stable');
  position.set(995.23, 12, 10.37);
  shadows.update(position);
  assert(sun.target.position.distanceTo(position) <= texel, 'sun target follows the player');
  assert(Math.abs(sun.position.distanceTo(sun.target.position) - 600) < 1e-9);
  for (let i = 0; i < 3; i++) {
    axis.setFromMatrixColumn(basis, i);
    const gridCoordinate = sun.target.position.dot(axis) / texel;
    assert(Math.abs(gridCoordinate - Math.round(gridCoordinate)) < 1e-7, 'sun target aligns with light-space texels');
  }
  assert.equal(boxes[0].castShadow, false);
  assert.equal(boxes[3].castShadow, true, 'nearby chunks refresh after teleport');
  sun.castShadow = false;
  shadows.update(position);
  assert(boxes.every(mesh => !mesh.castShadow), 'night disables chunk shadows');
}
console.log('TOWER GRADIENT/30m RINGS AND LOCAL 2048 SHADOWS/LIGHT-SPACE SNAPPING OK');
const laneCounts = new Map();
for (const car of cityLife.layout.vehicles) laneCounts.set(car.lane.id, (laneCounts.get(car.lane.id) ?? 0) + 1);
for (const count of laneCounts.values()) assert(count <= 3, 'per-lane vehicle cap');
const car = cityLife.layout.vehicles[0], oldDistance = car.distance, seconds = 12345;
cityLife.update(seconds);
const expectedDistance = ((oldDistance + car.lane.direction * car.lane.speed * seconds) % car.lane.length + car.lane.length) % car.lane.length;
assert(Math.abs(car.distance - expectedDistance) < 1e-8, 'vehicles wrap at constant speed');

const road = { id: 'fixture', pts: [[0, 0], [160, 0]], w: 12, lanes: 4, cls: 'primary', tunnel: false, bridge: false };
const traffic = createCityLife({ roads: [road] });
assert.equal(traffic.layout.lanes.length, 4, 'lane count follows lanes');
assert.equal(traffic.layout.vehicles.length, 12, 'up to three cars per lane');
assert.equal(traffic.layout.lanes.filter(lane => lane.offset < 0).length, 2, 'two-way left lanes');
assert.equal(traffic.layout.lanes.filter(lane => lane.offset > 0).length, 2, 'two-way right lanes');
for (const lane of traffic.layout.lanes) {
  assert.equal(lane.speed, 45 / 3.6, 'primary speed');
  assert.equal(lane.direction, lane.offset < 0 ? 1 : -1, 'opposing two-way traffic');
  for (let s = 8; s < lane.length; s += 8) {
    assert(Math.abs(samplePath(lane, s).position.distanceTo(samplePath(lane, s - 8).position) - 8) < 1e-8,
      'equal arc-length sampling on straight lanes');
  }
  const cars = traffic.layout.vehicles.filter(car => car.lane === lane);
  const phases = cars.map(car => car.distance).sort((a, b) => a - b);
  const gaps = phases.map((s, i) => (phases[(i + 1) % phases.length] - s + lane.length) % lane.length);
  assert(gaps.every(gap => Math.abs(gap - lane.length / 3) < 1e-8), 'three cars have evenly separated phases');
}
const starts = traffic.layout.vehicles.map(car => car.distance);
traffic.update(1);
traffic.layout.vehicles.forEach((car, i) => {
  const delta = (car.distance - starts[i] + car.lane.length) % car.lane.length;
  const expected = (car.lane.direction * 12.5 + car.lane.length) % car.lane.length;
  assert(Math.abs(delta - expected) < 1e-8, 'both directions travel at 45 km/h');
});
for (const [cls, speed] of Object.entries({ motorway: 60, trunk: 60, primary: 45, secondary: 35, tertiary: 30, residential: 20 })) {
  const layout = buildCityLayout({ roads: [{ ...road, cls, oneway: true, lanes: 3 }] });
  assert.equal(layout.lanes.length, 3);
  assert(layout.lanes.every(lane => lane.offset < 0 && lane.direction === 1 && lane.speed === speed / 3.6),
    `${cls} one-way lanes and speed`);
}
const corner = buildCityLayout({ roads: [{ ...road, pts: [[0, 0], [0, 0], [80, 0], [80, 80]] }] });
assert(corner.lanes.every(lane => lane.length > 150), 'bent lanes retain the full polyline');
assert.equal(buildCityLayout({ roads: [{ ...road, tunnel: true }] }).lanes.length, 0);
assert.equal(buildCityLayout({ roads: [{ ...road, cls: 'footway' }] }).vehicles.length, 0);
assert.equal(buildCityLayout({ roads: [{ ...road, pts: [[0, 0], [0, 0]] }] }).lamps.length, 0);
assert.equal(buildCityLayout({ roads: [{ ...road, w: 6 }] }).trees.length, 0);
assert.equal(buildCityLayout({ roads: [{ ...road, w: 10 }] }).lamps.length, 0);
assert.equal(buildCityLayout({ roads: [road] }).lamps.length, 4, 'lamps spaced every 40m');
assert.equal(buildCityLayout({ roads: [road] }).trees.length, 6, 'trees spaced every 25m');
const bridgeLife = createCityLife({ roads: [{ ...road, bridge: true }] });
assert.equal(bridgeLife.stats.trees, 0, 'no trees on bridges');
assert.equal(samplePath(bridgeLife.layout.lanes[0], 80).position.y, 6, 'vehicles follow bridge deck');
const flooded = { ring: [[-20, -20], [200, -20], [200, 20], [-20, 20]],
  holes: [[[10, 6], [30, 6], [30, 10], [10, 10]]] };
const dryHole = buildCityLayout({ roads: [road], water: [flooded] });
assert.equal(dryHole.lamps.length, 1, 'water exclusion respects dry polygon holes');
assert.equal(dryHole.trees.length, 1, 'trees can use a dry polygon hole');
console.log('TRAFFIC LANES/SPEED/WRAP/PHASES, ROADSIDE SPACING/WATER AND INSTANCE BUDGET OK');

// Canvas textures can be exercised in Node; this checks material wiring, not WebGL rendering.
const previousDocument = globalThis.document;
const previousFromScene = THREE.PMREMGenerator.prototype.fromScene;
const captures = [], disposed = [];
try {
  globalThis.document = { createElement() {
    return { width: 0, height: 0, getContext() {
      return { fillRect() {}, createLinearGradient() { return { addColorStop() {} }; } };
    } };
  } };
  const materials = createMaterials({ capabilities: { getMaxAnisotropy: () => 8 } });
  const sky = createSky(), scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xc7dce7, 0.00065);
  const sun = new THREE.DirectionalLight(), hemisphere = new THREE.HemisphereLight();
  // Mock only GPU capture; exercise actual switching, assignments and resource disposal in Node.
  THREE.PMREMGenerator.prototype.fromScene = function(captureScene, sigma, near, far) {
    assert.notEqual(captureScene, scene);
    assert.equal(captureScene.children.length, 1, 'environment captures only the sky');
    assert.equal(captureScene.children[0].material, sky.material);
    assert.deepEqual(captureScene.children[0].position.toArray(), [0, 0, 0]);
    assert.deepEqual([sigma, near, far], [0, 1, 30000]);
    const target = { texture: new THREE.Texture(), dispose() { disposed.push(this); } };
    target.texture.mapping = THREE.CubeUVReflectionMapping;
    captures.push(target);
    return target;
  };
  const renderer = {};
  const clock = createTimeOfDay({ scene, sky, sun, hemisphere, materials, cityLife, renderer });
  const assertVisualPreset = (key, exposure, environmentIntensity, shadow) => {
    assert.equal(clock.current, key);
    assert.equal(renderer.toneMappingExposure, exposure);
    assert.equal(materials.buildings.envMapIntensity, environmentIntensity);
    assert.equal(materials.tower.envMapIntensity, 0.6);
    assert.equal(materials.water.envMapIntensity, 0.8);
    assert.equal(sun.castShadow, shadow);
    assert(scene.fog.color.equals(sky.material.uniforms.horizon.value));
    assert(materials.waterHorizon.value.equals(scene.fog.color));
    const direction = sun.target.position.clone().sub(sun.position).normalize();
    assert(direction.distanceTo(sky.material.uniforms.sunDir.value) < 1e-9);
    assert(direction.distanceTo(materials.waterSunDir.value) < 1e-9);
    assert.equal(scene.environment, null, 'no global environment whitening the ground');
    assert.equal(materials.surface.envMap, null);
    for (const material of [materials.buildings, materials.tower, materials.water]) {
      assert.equal(material.envMap, captures.at(-1).texture, 'only reflective materials receive current sky');
    }
    assert.equal(disposed.length, captures.length - 1, 'all superseded environment targets are disposed');
  };
  assertVisualPreset('day', 0.92, 0.35, true);
  assert.equal(captures.length, 1);
  clock.setTimeOfDay('白天');
  assert.equal(captures.length, 1, 'repeated setting of the same time does not recapture');
  const waterShader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  materials.water.onBeforeCompile(waterShader);
  assert.equal(materials.water.isMeshStandardMaterial, true, 'water supports CubeUV PMREM');
  assert.equal(waterShader.uniforms.horizonColor, materials.waterHorizon);
  assert.equal(waterShader.uniforms.sunDir, materials.waterSunDir);
  assert.equal(waterShader.uniforms.waterTime, materials.waterTime);
  assert(waterShader.fragmentShader.includes('fresnel * 0.6') && waterShader.fragmentShader.includes('sunGlint'));
  const geometriesBefore = cityLife.group.children.map(mesh => mesh.geometry);
  const transformsBefore = cityLife.group.children.filter(mesh => mesh.isInstancedMesh).map(mesh => Array.from(mesh.instanceMatrix.array));
  const dayFog = scene.fog.color.clone(), daySun = sun.intensity, dayAmbient = hemisphere.intensity;
  assert(materials.buildings.emissiveMap?.isCanvasTexture, 'dedicated window emission map');
  const shader = { vertexShader: '#include <begin_vertex>',
    fragmentShader: '#include <map_fragment>\n#include <emissivemap_fragment>' };
  materials.buildings.onBeforeCompile(shader);
  assert(shader.fragmentShader.includes('totalEmissiveRadiance *= 1.0 - vRoof'), 'roofs do not emit window light');
  assert.equal(clock.cycle(), 'dusk');
  assertVisualPreset('dusk', 1.0, 0.3, true);
  assert.equal(captures.length, 2);
  assert.equal(clock.cycle(), 'night');
  assertVisualPreset('night', 1.25, 0.12, false);
  assert.equal(materials.waterDaylight.value, 0, 'no night sun glint');
  assert.equal(sky.material.uniforms.night.value, 1);
  assert.equal(captures.length, 3);
  assert(!scene.fog.color.equals(dayFog) && sun.intensity < daySun && hemisphere.intensity < dayAmbient);
  assert(materials.buildings.emissiveIntensity > 0 && materials.tower.emissiveIntensity > 0);
  const lamps = cityLife.group.children.filter(mesh => mesh.material.emissiveIntensity === 2.5);
  assert.equal(lamps.length, 2, 'lamp heads and headlights emit at night');
  assert.equal(grid.material.color.getHex(), 0x6fe7ff);
  assert.equal(clock.cycle(), 'day');
  assertVisualPreset('day', 0.92, 0.35, true);
  assert.equal(captures.length, 4, 'one recapture on return to day');
  assert.equal(materials.buildings.emissiveIntensity, 0);
  assert.equal(materials.tower.emissiveIntensity, 0);
  for (const lamp of lamps) assert.equal(lamp.material.emissiveIntensity, 0);
  clock.setTimeOfDay('夜晚');
  assert.equal(clock.current, 'night');
  clock.setTimeOfDay('day');
  assert.throws(() => clock.setTimeOfDay('invalid'), RangeError);
  cityLife.group.children.forEach((mesh, i) => assert.equal(mesh.geometry, geometriesBefore[i], 'time switching retains geometry'));
  cityLife.group.children.filter(mesh => mesh.isInstancedMesh).forEach((mesh, i) =>
    assert.deepEqual(Array.from(mesh.instanceMatrix.array), transformsBefore[i], 'time switching retains instance transforms'));
} finally {
  THREE.PMREMGenerator.prototype.fromScene = previousFromScene;
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
}
console.log('DAY/DUSK/NIGHT MATERIALS/LIGHTS, WINDOW EMISSION AND GEOMETRY REUSE OK');
console.log('SKY/WATER SUN DIRECTION, FOG/EXPOSURE, PMREM SWITCH/DISPOSAL (GPU CAPTURE MOCKED) OK');

const hudSource = await readFile(new URL('../miniapp/client/src/hud.js', import.meta.url), 'utf8');
const pageSource = await readFile(new URL('../miniapp/client/index.html', import.meta.url), 'utf8');
const hudMarkup = hudSource.match(/root\.insertAdjacentHTML\('beforeend', `([\s\S]*?)`\);/)?.[1];
assert(hudMarkup, 'HUD markup is available for accessibility checks');
const stack = [], readingIds = new Set();
let telemetryFound = false, liveStatusFound = false;
for (const tag of hudMarkup.matchAll(/<(\/?)([\w-]+)\b([^>]*)>/g)) {
  const [, closing, name, attributes] = tag;
  if (closing) { assert.equal(stack.pop()?.name, name, 'HUD markup nesting'); continue; }
  const attribute = key => attributes.match(new RegExp(`\\b${key}="([^"]*)"`))?.[1];
  const id = attribute('id');
  const live = attribute('aria-live');
  const isLive = live !== 'off' && (live === 'polite' || live === 'assertive' ||
    ['status', 'alert', 'log'].includes(attribute('role')) || name === 'output');
  if (id === 'hud-status') {
    liveStatusFound = true;
    assert(isLive, 'key HUD state retains a dedicated live region');
  }
  if (id === 'telemetry' || id?.startsWith('reading-')) {
    assert(!stack.some(parent => parent.isLive) && !isLive,
      `${id} must be outside every live region, including the FPS reading`);
    if (id === 'telemetry') {
      telemetryFound = true;
      assert(attribute('role') !== 'status' || live === 'off', '#telemetry must not announce frequent readings');
    } else readingIds.add(id);
  }
  if (!['br', 'hr', 'img', 'input', 'meta', 'link'].includes(name)) stack.push({ name, isLive });
}
assert(telemetryFound && liveStatusFound, 'separate telemetry and key-state containers exist');
assert.equal(readingIds.size, 5, 'road, longitude, latitude, speed and FPS readings remain available');
const foldStyle = pageSource.match(/\.fold-content\s*\{([^}]+)\}/)?.[1] ?? '';
const openFoldStyle = pageSource.match(/\.fold-content\.is-open\s*\{([^}]+)\}/)?.[1] ?? '';
assert(/display:\s*grid/.test(foldStyle) && /grid-template-rows:\s*0fr/.test(foldStyle) &&
  /opacity:\s*0/.test(foldStyle), 'fold base class defines the collapsed grid and opacity');
assert(/grid-template-rows:\s*1fr/.test(openFoldStyle) && /opacity:\s*1/.test(openFoldStyle),
  'fold is-open class defines the expanded grid and opacity instead of relying on hidden');
assert(/transition:\s*grid-template-rows 150ms ease, opacity 150ms ease/.test(foldStyle),
  'fold transitions grid rows and opacity for 150ms in both directions');
assert(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.fold-content,\s*\.fold > button::after\s*\{\s*transition:\s*none/.test(pageSource),
  'reduced motion disables fold transitions');
const focusStyle = pageSource.match(/#scene:focus-visible\s*\{([^}]+)\}/)?.[1];
assert(focusStyle, 'canvas keyboard focus style exists');
assert(!/(?:^|;)\s*(?:width|height|margin(?:-[\w-]+)?)\s*:/.test(focusStyle),
  '#scene:focus-visible must not change width, height or margin');
assert(/outline:\s*2px solid var\(--hud-signal\)/.test(focusStyle) && /outline-offset:\s*-2px/.test(focusStyle),
  'canvas focus ring uses the signal color and stays visible 2px inside the canvas');
console.log('HUD LIVE REGION SEPARATION / 150ms CLASS TRANSITIONS / CANVAS FOCUS BOX OK');

const hudWindow = globalThis.window, hudDocument = globalThis.document;
try {
  const elements = new Map(), keyListeners = [];
  let reducedMotion = false;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { text: '', writes: 0, attributes: {}, listeners: {}, hidden: false,
      get textContent() { return this.text; },
      set textContent(value) { this.text = value; this.writes++; },
      classList: { values: new Set(), add(value) { this.values.add(value); },
        remove(value) { this.values.delete(value); }, contains(value) { return this.values.has(value); } },
      get offsetHeight() { assert(!this.hidden, 'remove hidden before measuring the opening fold'); return 100; },
      insertAdjacentHTML() {}, querySelectorAll() { return [element('controls-button'), element('data-button')]; },
      addEventListener(type, callback) { this.listeners[type] = callback; },
      getAttribute(name) { return this.attributes[name]; },
      setAttribute(name, value) { this.attributes[name] = value; } });
    return elements.get(id);
  };
  for (const [id, expanded] of [['controls', true], ['data', false]]) {
    element(`${id}-button`).setAttribute('aria-controls', `${id}-content`);
    element(`${id}-button`).setAttribute('aria-expanded', String(expanded));
    element(`${id}-content`).hidden = !expanded;
    if (expanded) element(`${id}-content`).classList.add('is-open');
  }
  globalThis.document = { getElementById: element };
  globalThis.window = { matchMedia() { return { matches: reducedMotion }; },
    addEventListener(type, callback) { if (type === 'keydown') keyListeners.push(callback); } };
  const hud = createHud();
  const fold = element('controls-content'), foldButton = element('controls-button');
  const transitionEnd = (target = fold, propertyName = 'grid-template-rows') =>
    fold.listeners.transitionend({ target, propertyName });
  foldButton.listeners.click();
  assert(!fold.hidden && !fold.classList.contains('is-open'), 'closing removes class but keeps content displayed for transition');
  assert.equal(foldButton.getAttribute('aria-expanded'), 'false', 'closing updates aria-expanded');
  transitionEnd(element('child'));
  transitionEnd(fold, 'opacity');
  assert(!fold.hidden, 'unrelated transition events do not hide the fold');
  transitionEnd();
  assert(fold.hidden, 'closing hides content after its grid transition ends');
  foldButton.listeners.click();
  assert(!fold.hidden && fold.classList.contains('is-open'), 'opening removes hidden then adds the open class');
  foldButton.listeners.click();
  foldButton.listeners.click();
  transitionEnd();
  assert(!fold.hidden && fold.classList.contains('is-open'), 'reopening during close ignores stale transition completion');
  reducedMotion = true;
  foldButton.listeners.click();
  assert(fold.hidden, 'reduced motion closes immediately without waiting for transitionend');
  foldButton.listeners.click();
  assert(!fold.hidden && fold.classList.contains('is-open'), 'reduced motion can reopen');
  element('data-button').listeners.click();
  assert(!element('data-content').hidden && element('data-content').classList.contains('is-open'),
    'initially hidden data fold can open');
  console.log('HUD FOLD OPEN/CLOSE/TRANSITIONEND/REVERSAL/REDUCED MOTION OK');
  let changes = 0;
  hud.bindTimeOfDay(() => changes++);
  element('time-toggle').listeners.click();
  assert.equal(changes, 1, 'time button invokes the controller');
  const key = (code, repeat = false, tagName = 'CANVAS') => keyListeners.forEach(listener =>
    listener({ code, repeat, target: { tagName }, preventDefault() {} }));
  key('KeyT');
  assert.equal(changes, 2, 'T key invokes the controller');
  key('KeyT', true);
  key('KeyT', false, 'INPUT');
  assert.equal(changes, 2, 'held keys and typing do not switch time');
  hud.update({ player: { road: 'fixture', lon: 113, lat: 23, speedKmh: 0 }, fps: 60,
    timeOfDay: 'night', infillVisible: true });
  assert.equal(element('hud-status').textContent, '夜晚　推测建筑：显示', 'live region contains only key state');
  assert.equal(element('time-toggle').textContent, '夜晚 · T');
  const statusWrites = element('hud-status').writes;
  hud.update({ player: { road: '另一条路', lon: 114, lat: 24, speedKmh: 12 }, fps: 30,
    timeOfDay: 'night', infillVisible: true });
  assert.equal(element('hud-status').writes, statusWrites, 'fast readings never rewrite unchanged live state');
  assert.equal(element('reading-road').textContent, '另一条路');
  assert.equal(element('reading-lon').textContent, '114.00000°E');
  assert.equal(element('reading-lat').textContent, '24.00000°N');
  assert.equal(element('reading-speed').textContent, '12.0');
  assert.equal(element('reading-fps').textContent, '30');
  hud.update({ player: { road: 'fixture', lon: 113, lat: 23, speedKmh: 0 }, fps: 60,
    timeOfDay: 'day', infillVisible: false });
  assert.equal(element('hud-status').textContent, '白天　推测建筑：隐藏', 'time and infill changes update live state');
  const hudState = { player: { road: 'fixture', lon: 113, lat: 23, speedKmh: 0 }, fps: 60,
    timeOfDay: 'night', infillVisible: true, infillCollisionDeferred: true };
  hud.update(hudState);
  assert(element('hud-status').textContent.includes('当前位置与推测建筑重叠'), 'HUD announces deferred collision warning');
  assert(!/FPS|km\/h|fixture|°[EN]/.test(element('hud-status').textContent), 'live region excludes all fast readings');
  hud.update({ ...hudState, infillCollisionDeferred: false });
  assert(!element('hud-status').textContent.includes('当前位置与推测建筑重叠'), 'HUD clears warning after collision resumes');
} finally {
  if (hudWindow === undefined) delete globalThis.window;
  else globalThis.window = hudWindow;
  if (hudDocument === undefined) delete globalThis.document;
  else globalThis.document = hudDocument;
}
console.log('HUD TIME BUTTON/T KEY/STATUS OK');
console.log(`vehicles: ${cityLife.stats.vehicles} / 400`);
console.log(`lamps: ${cityLife.stats.lamps} / 1500`);
console.log(`trees: ${cityLife.stats.trees} / 3000`);
console.log(`added triangles: ${addedTriangles} / 600000`);
console.log(`triangles: ${triangles}`);
console.log(`buildings (osm): ${world.stats.buildings}`);
console.log(`buildings (infill): ${world.stats.infillBuildings}`);
console.log(`chunks (osm/infill): ${world.stats.chunks}/${world.stats.infillChunks}`);
console.log(`bridge pillars: ${world.stats.bridgePillars}`);
console.log(`spawn: ${JSON.stringify(spawn)}`);
console.log(`nearest road: ${nearestRoad.toFixed(3)} m`);
console.log('VERIFY OK');
