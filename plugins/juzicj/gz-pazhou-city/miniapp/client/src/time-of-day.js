import * as THREE from '../vendor/three.module.js';

export const TIME_LABELS = { day: '白天', dusk: '黄昏', night: '夜晚' };

export function createSunShadow({ scene, sun, buildingMeshes }) {
  sun.castShadow = true;
  const camera = sun.shadow.camera;
  Object.assign(camera, { left: -120, right: 120, top: 120, bottom: -120, near: 1, far: 1200 });
  camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.00015;
  sun.shadow.normalBias = 0.12;
  scene.add(sun.target);
  const offset = new THREE.Vector3(), origin = new THREE.Vector3();
  const basis = new THREE.Matrix4(), axis = new THREE.Vector3(), snapped = new THREE.Vector3();
  const texel = (camera.right - camera.left) / sun.shadow.mapSize.x;
  return { update(position) {
    offset.subVectors(sun.position, sun.target.position).normalize().multiplyScalar(600);
    basis.lookAt(offset, origin, camera.up);
    snapped.copy(position);
    // Snap in light space: world x/z rounding alone still lets the shadow image crawl.
    for (let i = 0; i < 3; i++) {
      axis.setFromMatrixColumn(basis, i);
      const coordinate = position.dot(axis);
      snapped.addScaledVector(axis, Math.round(coordinate / texel) * texel - coordinate);
    }
    sun.target.position.copy(snapped);
    sun.position.copy(snapped).add(offset);
    for (const mesh of buildingMeshes) {
      const box = mesh.geometry.boundingBox;
      const dx = Math.max(box.min.x - position.x, 0, position.x - box.max.x);
      const dz = Math.max(box.min.z - position.z, 0, position.z - box.max.z);
      mesh.castShadow = sun.castShadow && dx * dx + dz * dz <= 120 * 120;
    }
  } };
}

const PRESETS = {
  day: { zenith: '#3f86c9', horizon: '#b9d4e6', sun: 0xfff1d9, strength: 1.9,
    sky: 0xd9efff, ground: 0x626d58, ambient: 2.4, glow: 0, clouds: '#ffffff', offset: [-1400, 2400, 900] },
  dusk: { zenith: '#454573', horizon: '#efa67d', sun: 0xffad72, strength: 1.1,
    sky: 0xa899ce, ground: 0x574b54, ambient: 1, glow: 0.35, clouds: '#ffc5a0', offset: [-2300, 700, 1100] },
  night: { zenith: '#050e25', horizon: '#233552', sun: 0xa8c7ff, strength: 0.24,
    sky: 0x6d86b3, ground: 0x263747, ambient: 0.5, glow: 1.4, clouds: '#30415f', offset: [-1400, 2400, 900] },
};

export function createTimeOfDay({ scene, sky, sun, hemisphere, materials, cityLife, renderer }) {
  let current = 'day';
  const environmentScene = new THREE.Scene();
  const environmentSky = new THREE.Mesh(sky.geometry, sky.material);
  environmentScene.add(environmentSky);
  const pmrem = renderer ? new THREE.PMREMGenerator(renderer) : null;
  let environmentTarget, environmentTime;
  function setTimeOfDay(name) {
    // Support both the API names and the labels shown in the interface.
    const key = Object.keys(TIME_LABELS).find(key => key === name || TIME_LABELS[key] === name);
    if (!key) throw new RangeError('time of day must be day/dusk/night or 白天/黄昏/夜晚');
    const preset = PRESETS[key];
    sky.material.uniforms.zenith.value.set(preset.zenith);
    sky.material.uniforms.horizon.value.set(preset.horizon);
    const uniforms = sky.material.uniforms;
    uniforms.cloudColor.value.set(preset.clouds);
    uniforms.sunColor.value.set(preset.sun);
    uniforms.daylight.value = key === 'night' ? 0 : 1;
    uniforms.night.value = key === 'night' ? 1 : 0;
    sun.position.copy(sun.target.position).add(new THREE.Vector3(...preset.offset).normalize().multiplyScalar(600));
    uniforms.sunDir.value.subVectors(sun.target.position, sun.position).normalize();
    materials.waterHorizon.value.copy(uniforms.horizon.value);
    materials.waterSunDir.value.copy(uniforms.sunDir.value);
    materials.waterSunColor.value.copy(uniforms.sunColor.value);
    materials.waterDaylight.value = uniforms.daylight.value;
    scene.fog.color.copy(uniforms.horizon.value);
    if (renderer) renderer.toneMappingExposure = { day: 0.92, dusk: 1.0, night: 1.25 }[key];
    sun.color.set(preset.sun);
    sun.intensity = preset.strength;
    sun.castShadow = key !== 'night';
    hemisphere.color.set(preset.sky);
    hemisphere.groundColor.set(preset.ground);
    hemisphere.intensity = preset.ambient;
    materials.buildings.emissive.set(0xffd699);
    materials.buildings.emissiveIntensity = preset.glow;
    materials.tower.emissive.set(0x358cb7);
    materials.tower.emissiveIntensity = key === 'night' ? 0.8 : 0;
    cityLife.setNight(key === 'night');
    materials.buildings.envMapIntensity = { day: 0.35, dusk: 0.3, night: 0.12 }[key];
    materials.tower.envMapIntensity = 0.6;
    materials.water.envMapIntensity = 0.8;
    if (pmrem && environmentTime !== key) {
      const next = pmrem.fromScene(environmentScene, 0, 1, 30000);
      for (const material of [materials.buildings, materials.tower, materials.water]) {
        const firstEnvironment = !material.envMap;
        material.envMap = next.texture;
        if (firstEnvironment) material.needsUpdate = true;
      }
      environmentTarget?.dispose();
      environmentTarget = next;
      environmentTime = key;
    }
    current = key;
    return current;
  }
  setTimeOfDay('day');
  return { setTimeOfDay, get current() { return current; },
    cycle() { const names = Object.keys(PRESETS); return setTimeOfDay(names[(names.indexOf(current) + 1) % names.length]); } };
}
