import * as THREE from '../vendor/three.module.js';
import { buildWorld } from './world.js';
import { createMaterials, createSky, createLandmarkLabel } from './materials.js';
import { createPlayer, createTerrainQueries, insidePolygon } from './player.js';
import { createMinimap } from './minimap.js';
import { createHud } from './hud.js';
import { createCityLife } from './city-life.js';
import { createTimeOfDay, createSunShadow } from './time-of-day.js';

const hud = createHud();

async function main() {
  const response = await fetch('./data/scene.json');
  if (!response.ok) throw new Error(`scene.json HTTP ${response.status}`);
  const data = await response.json();
  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xb9d4e6, 0.00065);
  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 30000);
  const sky = createSky();
  scene.add(sky);
  const sun = new THREE.DirectionalLight(0xfff1d9, 1.9);
  sun.position.set(-1400, 2400, 900);
  const hemisphere = new THREE.HemisphereLight(0xd9efff, 0x626d58, 2.4);
  scene.add(sun, hemisphere);
  const materials = createMaterials(renderer);
  const world = buildWorld(data);
  const cityLife = createCityLife(data);
  scene.add(cityLife.group);
  const timeOfDay = createTimeOfDay({ scene, sky, sun, hemisphere, materials, cityLife, renderer });
  for (const [geometry, material] of [[world.ground, materials.surface], [world.roads, materials.surface],
    [world.sidewalks, materials.surface], [world.roadEdges, materials.surface],
    [world.bridgePillars, materials.surface], [world.green, materials.surface], [world.cantonTower, materials.tower]]) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  // Retain buildWorld's triangulation and holes, tinting each water triangle by its source polygon.
  const waterPositions = world.water.getAttribute('position'), colors = world.water.getAttribute('color');
  const rivers = data.water.filter(p => p.kind === 'river').map(p => ({ ...p,
    minX: Math.min(...p.ring.map(v => v[0])), maxX: Math.max(...p.ring.map(v => v[0])),
    minZ: Math.min(...p.ring.map(v => v[1])), maxZ: Math.max(...p.ring.map(v => v[1])) }));
  for (let i = 0; i < waterPositions.count; i += 3) {
    const x = (waterPositions.getX(i) + waterPositions.getX(i + 1) + waterPositions.getX(i + 2)) / 3;
    const z = (waterPositions.getZ(i) + waterPositions.getZ(i + 1) + waterPositions.getZ(i + 2)) / 3;
    const river = rivers.some(p => x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ && insidePolygon(x, z, p));
    const color = new THREE.Color(river ? 0x236b91 : 0x549eb9);
    for (let j = 0; j < 3; j++) colors.setXYZ(i + j, color.r, color.g, color.b);
  }
  colors.needsUpdate = true;
  scene.add(new THREE.Mesh(world.water, materials.water));
  const infill = new THREE.Group();
  infill.name = 'infillChunks';
  const buildingMeshes = [];
  for (const [chunks, parent] of [[world.buildingChunks, scene], [world.infillChunks, infill]]) {
    for (const chunk of chunks) {
      const mesh = new THREE.Mesh(chunk.geometry, materials.buildings);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      buildingMeshes.push(mesh);
    }
  }
  scene.add(infill);
  for (const landmark of data.landmarks) {
    if (!landmark.name) continue;
    const label = createLandmarkLabel(landmark.name);
    label.position.set(landmark.x, landmark.h + 12, landmark.z);
    scene.add(label);
  }
  const terrain = createTerrainQueries(data, world.roads);
  const player = createPlayer({ data, terrain, camera, canvas });
  scene.add(player.group);
  const shadows = createSunShadow({ scene, sun, buildingMeshes });
  const minimap = createMinimap(hud.mapCanvas, data);
  let fps = 0;
  const frameTimes = [];
  const getState = () => ({
    player: { x: player.position.x, y: player.position.y, z: player.position.z,
      lon: data.meta.origin[0] + player.position.x / data.meta.metersPerDegLon,
      lat: data.meta.origin[1] - player.position.z / data.meta.metersPerDegLat,
      speedKmh: player.speedKmh, road: terrain.nearestRoad(player.position.x, player.position.z) },
    fps, triangles: renderer.info.render.triangles,
    buildings: world.stats.buildings + (infill.visible ? world.stats.infillBuildings : 0),
    infillVisible: infill.visible,
    infillCollisionDeferred: player.infillCollisionDeferred,
    vehicles: cityLife.stats.vehicles, lamps: cityLife.stats.lamps, trees: cityLife.stats.trees,
    timeOfDay: timeOfDay.current,
  });
  function refreshHud() {
    hud.update(getState());
    minimap.draw(player, infill.visible);
  }
  function setInfillVisible(visible) {
    infill.visible = Boolean(visible);
    player.setInfillVisible(infill.visible);
    hud.setInfillVisible(infill.visible);
    refreshHud();
  }
  hud.bindInfill(() => setInfillVisible(!infill.visible));
  function setTimeOfDay(name) {
    timeOfDay.setTimeOfDay(name);
    refreshHud();
  }
  hud.bindTimeOfDay(() => { timeOfDay.cycle(); refreshHud(); });
  window.__gzCity = {
    getState,
    teleport(x, z) { player.teleport(x, z); refreshHud(); },
    setInfillVisible,
    setTimeOfDay,
  };
  function resize() {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();
  hud.ready();
  refreshHud();
  let previous = performance.now(), hudElapsed = 0;
  renderer.setAnimationLoop(now => {
    try {
      const elapsed = Math.max(0.0001, (now - previous) / 1000);
      previous = now;
      const dt = Math.min(elapsed, 0.05);
      player.update(dt);
      shadows.update(player.position);
      cityLife.update(elapsed);
      materials.waterTime.value = now / 1000;
      sky.position.copy(camera.position);
      renderer.render(scene, camera);
      frameTimes.push(now);
      while (frameTimes.length && frameTimes[0] <= now - 1000) frameTimes.shift();
      fps = frameTimes.length;
      hudElapsed += elapsed;
      if (hudElapsed >= 0.2) { refreshHud(); hudElapsed = 0; }
    } catch (error) {
      renderer.setAnimationLoop(null);
      hud.error(error);
    }
  });
}

main().catch(error => {
  hud.error(error);
});
