const CELL_SIZE = 48;

function pointSegmentDistanceSquared(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const lengthSquared = dx * dx + dz * dz;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / lengthSquared));
  return (x - a[0] - t * dx) ** 2 + (z - a[1] - t * dz) ** 2;
}

function insideRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function insideBuilding(x, z, building) {
  return insideRing(x, z, building.ring) && !(building.holes ?? []).some(ring => insideRing(x, z, ring));
}

function segmentDistanceSquared(a, b, c, d) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) && Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) &&
      Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) && Math.max(c[1], d[1]) >= Math.min(a[1], b[1]) &&
      cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return 0;
  return Math.min(pointSegmentDistanceSquared(...a, c, d), pointSegmentDistanceSquared(...b, c, d),
    pointSegmentDistanceSquared(...c, a, b), pointSegmentDistanceSquared(...d, a, b));
}

function validate(radius, ...coordinates) {
  if (radius < 0 || ![radius, ...coordinates].every(Number.isFinite)) throw new RangeError('Collision coordinates and radius must be finite; radius must be nonnegative');
}

/** Index building footprints (including courtyard holes). resolveMove returns { x, z }. */
export function createCollisionIndex(buildings) {
  const grid = new Map();
  for (const building of buildings) {
    if (building.ring.length < 3) continue;
    const xs = building.ring.map(p => p[0]), zs = building.ring.map(p => p[1]);
    for (let x = Math.floor(Math.min(...xs) / CELL_SIZE); x <= Math.floor(Math.max(...xs) / CELL_SIZE); x++) {
      for (let z = Math.floor(Math.min(...zs) / CELL_SIZE); z <= Math.floor(Math.max(...zs) / CELL_SIZE); z++) {
        const key = `${x},${z}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(building);
      }
    }
  }
  const candidates = (minX, minZ, maxX, maxZ) => {
    const result = new Set();
    for (let x = Math.floor(minX / CELL_SIZE); x <= Math.floor(maxX / CELL_SIZE); x++) {
      for (let z = Math.floor(minZ / CELL_SIZE); z <= Math.floor(maxZ / CELL_SIZE); z++) {
        for (const building of grid.get(`${x},${z}`) ?? []) result.add(building);
      }
    }
    return result;
  };
  const edgesHit = (building, predicate) => [building.ring, ...(building.holes ?? [])].some(ring =>
    ring.some((a, i) => predicate(a, ring[(i + 1) % ring.length])));
  const isBlocked = (x, z, radius = 0) => {
    validate(radius, x, z);
    for (const building of candidates(x - radius, z - radius, x + radius, z + radius)) {
      if (insideBuilding(x, z, building) || edgesHit(building,
        (a, b) => pointSegmentDistanceSquared(x, z, a, b) <= radius ** 2 + 1e-10)) return true;
    }
    return false;
  };
  const resolveStep = (fromX, fromZ, toX, toZ, radius) => {
    const from = { x: fromX, z: fromZ }, target = { x: toX, z: toZ };
    // Let a trapped player move until clear; resume swept collision after escaping.
    if (isBlocked(fromX, fromZ, radius)) return target;
    const nearby = candidates(Math.min(fromX, toX) - radius, Math.min(fromZ, toZ) - radius,
      Math.max(fromX, toX) + radius, Math.max(fromZ, toZ) + radius);
    const clear = (a, b) => {
      for (const building of nearby) {
        if (insideBuilding(b.x, b.z, building) || edgesHit(building, (c, d) =>
          segmentDistanceSquared([a.x, a.z], [b.x, b.z], c, d) <= radius ** 2 + 1e-10)) return false;
      }
      return true;
    };
    const advance = (a, b) => {
      if (clear(a, b)) return b;
      let low = 0, high = 1;
      for (let i = 0; i < 40; i++) {
        const t = (low + high) / 2;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        if (clear(a, p)) low = t;
        else high = t;
      }
      const t = Math.max(0, low - 1e-7);
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    };
    // Sweep the circle path for this bounded step, including thin walls.
    const contact = advance(from, target);
    const xFirst = advance(advance(contact, { x: toX, z: contact.z }), target);
    const zFirst = advance(advance(contact, { x: contact.x, z: toZ }), target);
    return Math.hypot(toX - xFirst.x, toZ - xFirst.z) <= Math.hypot(toX - zFirst.x, toZ - zFirst.z) ? xFirst : zFirst;
  };
  const resolveMove = (fromX, fromZ, toX, toZ, radius = 0) => {
    validate(radius, fromX, fromZ, toX, toZ);
    const dx = toX - fromX, dz = toZ - fromZ, length = Math.hypot(dx, dz);
    if (length <= 24) return resolveStep(fromX, fromZ, toX, toZ, radius);
    const steps = Math.ceil(length / 8);
    let position = { x: fromX, z: fromZ };
    for (let i = 0; i < steps; i++) {
      // Advance from the resolved position so contact cannot accumulate a long sweep.
      position = resolveStep(position.x, position.z, position.x + dx / steps,
        position.z + dz / steps, radius);
    }
    return position;
  };
  return { isBlocked, resolveMove };
}
