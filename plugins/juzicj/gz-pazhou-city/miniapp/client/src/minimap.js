export function createMinimap(canvas, data) {
  const size = 220;
  // At 96 CSS pixels/inch, 1:4000 corresponds to 1.0583 metres per CSS pixel.
  const scale = 96 / (0.0254 * 4000);
  const style = getComputedStyle(document.documentElement);
  const theme = Object.fromEntries(['ink', 'paper', 'mute', 'signal', 'water'].map(name =>
    [name, style.getPropertyValue(`--hud-${name}`).trim()]));
  canvas.parentElement.style.setProperty('--map-scale-width', `${100 * scale}px`);
  const polygonPath = polygon => {
    const path = new Path2D();
    for (const ring of [polygon.ring, ...(polygon.holes ?? [])]) {
      ring.forEach(([x, z], i) => i ? path.lineTo(x, z) : path.moveTo(x, z));
      path.closePath();
    }
    return path;
  };
  const bounds = points => ({ minX: Math.min(...points.map(p => p[0])), maxX: Math.max(...points.map(p => p[0])),
    minZ: Math.min(...points.map(p => p[1])), maxZ: Math.max(...points.map(p => p[1])) });
  const water = data.water.map(p => ({ path: polygonPath(p), ...bounds(p.ring) }));
  const buildings = data.buildings.map(b => ({ path: polygonPath(b), src: b.src, ...bounds(b.ring) }));
  const roads = data.roads.filter(r => !r.tunnel).map(r => {
    const path = new Path2D();
    r.pts.forEach(([x, z], i) => i ? path.lineTo(x, z) : path.moveTo(x, z));
    return { path, ...bounds(r.pts) };
  });
  const ctx = canvas.getContext('2d');
  return {
    draw(player, infillVisible) {
      if (canvas.hidden) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr; canvas.height = size * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.translate(size / 2, size / 2);
      ctx.scale(scale, scale);
      ctx.translate(-player.position.x, -player.position.z);
      const half = size / (2 * scale);
      const visible = b => b.maxX >= player.position.x - half && b.minX <= player.position.x + half &&
        b.maxZ >= player.position.z - half && b.minZ <= player.position.z + half;
      ctx.fillStyle = theme.water;
      for (const w of water) if (visible(w)) ctx.fill(w.path, 'evenodd');
      ctx.strokeStyle = theme.paper;
      ctx.lineWidth = 1 / scale;
      for (const road of roads) if (visible(road)) ctx.stroke(road.path);
      ctx.lineWidth = 0.8 / scale;
      for (const b of buildings) {
        if (!visible(b) || (b.src === 'infill' && !infillVisible)) continue;
        ctx.fillStyle = theme.mute;
        ctx.strokeStyle = theme.mute;
        ctx.globalAlpha = b.src === 'infill' ? 0.35 : 0.55;
        ctx.fill(b.path, 'evenodd');
        ctx.stroke(b.path);
      }
      ctx.restore();
      ctx.save();
      ctx.translate(size / 2, size / 2);
      ctx.rotate(-player.heading);
      ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(7, 8); ctx.lineTo(0, 4); ctx.lineTo(-7, 8); ctx.closePath();
      ctx.fillStyle = theme.signal; ctx.strokeStyle = theme.ink; ctx.lineWidth = 2;
      ctx.fill(); ctx.stroke();
      ctx.restore();
    },
  };
}
