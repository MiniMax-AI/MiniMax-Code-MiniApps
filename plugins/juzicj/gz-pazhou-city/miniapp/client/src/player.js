import * as THREE from '../vendor/three.module.js';
import { createCollisionIndex } from './collision.js';

function insideRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function insidePolygon(x, z, polygon) {
  return insideRing(x, z, polygon.ring) && !(polygon.holes ?? []).some(ring => insideRing(x, z, ring));
}

export function createTerrainQueries(data, roadGeometry) {
  const segments = [];
  for (const road of data.roads ?? []) {
    if (road.tunnel) continue;
    for (let i = 1; i < road.pts.length; i++) segments.push({ a: road.pts[i - 1], b: road.pts[i], road });
  }
  // Use actual ramp triangles, including mitered corners, rather than a constant bridge height.
  const bridges = [], p = roadGeometry.getAttribute('position');
  for (let i = 0; i < p.count; i += 3) {
    if (Math.max(p.getY(i), p.getY(i + 1), p.getY(i + 2)) <= 0.120001) continue;
    const a = [p.getX(i), p.getY(i), p.getZ(i)];
    const b = [p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)];
    const c = [p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)];
    bridges.push({ a, b, c, minX: Math.min(a[0], b[0], c[0]), maxX: Math.max(a[0], b[0], c[0]),
      minZ: Math.min(a[2], b[2], c[2]), maxZ: Math.max(a[2], b[2], c[2]) });
  }
  return {
    surface(x, z) {
      let height = -Infinity;
      for (const t of bridges) {
        if (x < t.minX || x > t.maxX || z < t.minZ || z > t.maxZ) continue;
        const { a, b, c } = t;
        const denominator = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
        if (Math.abs(denominator) < 1e-10) continue;
        const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / denominator;
        const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / denominator;
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) height = Math.max(height, u * a[1] + v * b[1] + (1 - u - v) * c[1]);
      }
      const water = (data.water ?? []).some(polygon => insidePolygon(x, z, polygon));
      return { y: water ? -0.35 : 0, water, bridgeY: Number.isFinite(height) ? height : null };
    },
    nearestRoad(x, z) {
      let distance = Infinity, name = '未知道路';
      for (const { a, b, road } of segments) {
        const dx = b[0] - a[0], dz = b[1] - a[1], length = dx * dx + dz * dz;
        const t = length ? THREE.MathUtils.clamp(((x - a[0]) * dx + (z - a[1]) * dz) / length, 0, 1) : 0;
        const d = (x - a[0] - dx * t) ** 2 + (z - a[1] - dz * t) ** 2;
        if (d < distance) { distance = d; name = road.name || '未知道路'; }
      }
      return name;
    },
  };
}

export function createPlayer({ data, terrain, camera, canvas }) {
  const group = new THREE.Group();
  const jacket = new THREE.MeshStandardMaterial({ color: 0x176487, roughness: 0.85 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe1b493, roughness: 0.9 });
  const trousers = new THREE.MeshStandardMaterial({ color: 0x293747, roughness: 0.9 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.29, 0.5, 6, 12), jacket);
  body.position.y = 1.12;
  group.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), skin);
  head.position.y = 1.78;
  group.add(head);
  const limb = (x, y, length, material) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, length - 0.18, 4, 8), material);
    mesh.position.y = -length / 2;
    pivot.add(mesh);
    group.add(pivot);
    return pivot;
  };
  const arms = [limb(-0.39, 1.42, 0.62, jacket), limb(0.39, 1.42, 0.62, jacket)];
  const legs = [limb(-0.15, 0.74, 0.74, trousers), limb(0.15, 0.74, 0.74, trousers)];
  group.traverse(part => { if (part.isMesh) part.castShadow = true; });
  const allCollision = createCollisionIndex(data.buildings);
  const osmCollision = createCollisionIndex(data.buildings.filter(b => b.src !== 'infill'));
  const infillCollision = createCollisionIndex(data.buildings.filter(b => b.src === 'infill'));
  let collision = allCollision;
  let infillCollisionDeferred = false;
  let infillVisible = true;
  function refreshInfillCollision() {
    infillCollisionDeferred = infillVisible && infillCollision.isBlocked(position.x, position.z, 0.4);
    collision = infillVisible && !infillCollisionDeferred ? allCollision : osmCollision;
  }
  const tower = data.landmarks.find(l => l.name === '广州塔');
  const position = new THREE.Vector3(tower?.x ?? 0, 0, (tower?.z ?? 0) + 120);
  let yaw = 0, pitch = 0.32, distance = 9, jumpHeight = 0, velocityY = 0, jumpQueued = false;
  let speedKmh = 0, gait = 0, heading = 0;
  const keys = new Set();
  const movementKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space'];
  window.addEventListener('keydown', event => {
    if (!movementKeys.includes(event.code) || /INPUT|TEXTAREA|SELECT|BUTTON/.test(event.target.tagName)) return;
    event.preventDefault();
    if (event.code === 'Space' && !event.repeat) jumpQueued = true;
    keys.add(event.code);
  });
  window.addEventListener('keyup', event => keys.delete(event.code));
  const clearInput = () => { keys.clear(); jumpQueued = false; };
  window.addEventListener('blur', clearInput);
  document.addEventListener('visibilitychange', clearInput);
  document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas) clearInput(); });
  canvas.addEventListener('click', () => {
    canvas.focus();
    try { canvas.requestPointerLock?.()?.catch(() => undefined); } catch { /* Keyboard navigation remains available. */ }
  });
  document.addEventListener('mousemove', event => {
    if (document.pointerLockElement !== canvas) return;
    yaw -= event.movementX * 0.0025;
    pitch = THREE.MathUtils.clamp(pitch + event.movementY * 0.002, -0.1, 1.15);
  });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    distance = THREE.MathUtils.clamp(distance * Math.exp(event.deltaY * 0.001), 3, 32);
  }, { passive: false });
  const desiredCamera = new THREE.Vector3(), target = new THREE.Vector3();
  function landingSurface(x, z) {
    const surface = terrain.surface(x, z);
    return { ...surface, y: surface.bridgeY ?? surface.y };
  }
  function walkingSurface(x, z) {
    const surface = terrain.surface(x, z);
    // Low ramp triangles can be reached from the ground; high decks require an existing foothold.
    return surface.bridgeY !== null && Math.abs(position.y - jumpHeight - surface.bridgeY) < 2.5
      ? { ...surface, y: surface.bridgeY, water: false } : surface;
  }
  function follow(dt, snap = false) {
    target.copy(position).y += 1.3;
    desiredCamera.set(position.x + Math.sin(yaw) * Math.cos(pitch) * distance,
      target.y + Math.sin(pitch) * distance, position.z + Math.cos(yaw) * Math.cos(pitch) * distance);
    desiredCamera.y = Math.max(desiredCamera.y, walkingSurface(desiredCamera.x, desiredCamera.z).y + 0.6, 0.6);
    camera.position.lerp(desiredCamera, snap ? 1 : 1 - Math.exp(-9 * dt));
    camera.position.y = Math.max(camera.position.y, walkingSurface(camera.position.x, camera.position.z).y + 0.6, 0.6);
    camera.lookAt(target);
  }
  function teleport(x, z) {
    if (![x, z].every(Number.isFinite)) throw new TypeError('teleport(x, z) requires finite numbers');
    position.set(x, landingSurface(x, z).y, z);
    jumpHeight = velocityY = speedKmh = 0;
    jumpQueued = false;
    refreshInfillCollision();
    group.position.copy(position);
    follow(0, true);
  }
  teleport(position.x, position.z);
  return {
    group, position, teleport, walkingSurface,
    get heading() { return heading; },
    get speedKmh() { return speedKmh; },
    get infillCollisionDeferred() { return infillCollisionDeferred; },
    setInfillVisible(visible) {
      infillVisible = Boolean(visible);
      refreshInfillCollision();
    },
    update(dt) {
      const ground = walkingSurface(position.x, position.z);
      const forward = Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown'));
      const right = Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft'));
      const length = Math.hypot(forward, right);
      const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 7 : 3.2) * (ground.water ? 0.5 : 1);
      let dx = 0, dz = 0;
      if (length) {
        dx = (-Math.sin(yaw) * forward + Math.cos(yaw) * right) / length * speed * dt;
        dz = (-Math.cos(yaw) * forward - Math.sin(yaw) * right) / length * speed * dt;
        const x = position.x + dx, z = position.z + dz;
        const resolved = collision.resolveMove(position.x, position.z, x, z, 0.4);
        // The collision module sweeps the entire move. Any contact rolls this step back.
        if (Math.hypot(resolved.x - x, resolved.z - z) < 1e-6) { position.x = x; position.z = z; }
        else { dx = 0; dz = 0; }
      }
      speedKmh = dt ? Math.hypot(dx, dz) / dt * 3.6 : 0;
      const nextGround = walkingSurface(position.x, position.z);
      if (jumpQueued && jumpHeight === 0) velocityY = 5.2;
      jumpQueued = false;
      velocityY -= 14 * dt;
      jumpHeight = Math.max(0, jumpHeight + velocityY * dt);
      if (jumpHeight === 0) velocityY = 0;
      position.y = nextGround.y + jumpHeight;
      refreshInfillCollision();
      group.position.copy(position);
      if (speedKmh > 0) { heading = Math.atan2(-dx, -dz); group.rotation.y = heading; gait += dt * speed * 2.7; }
      const swing = speedKmh > 0 ? Math.sin(gait) * 0.65 : 0;
      arms[0].rotation.x = legs[1].rotation.x = swing;
      arms[1].rotation.x = legs[0].rotation.x = -swing;
      follow(dt);
    },
  };
}
