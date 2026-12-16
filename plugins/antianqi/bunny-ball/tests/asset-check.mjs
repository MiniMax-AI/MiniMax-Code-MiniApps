/**
 * 轨道素材的像素级校验工具。
 *
 * Node 解不了 WebP，所以素材的真实像素由 Pillow 解码 webp 后横排成
 * tests/proofs/mood-<key>.proof.png（8bit RGBA / 非隔行）。
 * 这里自带一个最小 PNG 解码器，把 proof PNG 读回像素，
 * 让自检能对**素材内容**下判断，而不是只比对 sha256。
 *
 * @module miniapp/node/asset-check
 */

import { inflateSync } from 'node:zlib';

/** 精灵边长（像素）。 */
export const SPRITE = 96;

/**
 * Paeth 预测器（PNG filter 4）。
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @returns {number}
 */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 解一个 8bit / RGBA / 非隔行 PNG。
 *
 * @param {Buffer} buf
 * @returns {{width: number, height: number, data: Buffer}}
 */
export function decodePng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('不是 PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(`不支持的 PNG：depth=${bitDepth} color=${colorType} interlace=${interlace}`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      const v = line[x];
      let r;
      if (filter === 0) r = v;
      else if (filter === 1) r = v + a;
      else if (filter === 2) r = v + b;
      else if (filter === 3) r = v + ((a + b) >> 1);
      else if (filter === 4) r = v + paeth(a, b, c);
      else throw new Error(`未知 PNG filter：${filter}`);
      cur[x] = r & 0xff;
    }
  }
  return { width, height, data: out };
}

/**
 * 把横排的 proof PNG 拆成一帧一帧的精灵。
 *
 * @param {{width: number, height: number, data: Buffer}} png
 * @param {number} [size]
 * @returns {Buffer[]}
 */
export function splitFrames(png, size = SPRITE) {
  const { width, height, data } = png;
  if (height !== size) throw new Error(`proof PNG 高度异常：${height}`);
  if (width % size !== 0) throw new Error(`proof PNG 宽度不是精灵尺寸的整数倍：${width}`);
  const n = width / size;
  const frames = [];
  for (let i = 0; i < n; i += 1) {
    const f = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      const from = (y * width + i * size) * 4;
      data.copy(f, y * size * 4, from, from + size * 4);
    }
    frames.push(f);
  }
  return frames;
}

/**
 * 8 邻接连通域。
 *
 * @param {Uint8Array} mask
 * @param {number} w
 * @param {number} h
 * @returns {{list: Array<{area: number, x0: number, x1: number, y0: number, y1: number}>, labels: Int32Array}}
 */
export function components(mask, w, h) {
  const labels = new Int32Array(w * h).fill(-1);
  const list = [];
  const stack = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!mask[i] || labels[i] !== -1) continue;
      const id = list.length;
      let area = 0;
      let x0 = x;
      let x1 = x;
      let y0 = y;
      let y1 = y;
      stack.length = 0;
      stack.push(i);
      labels[i] = id;
      while (stack.length) {
        const p = stack.pop();
        const py = (p / w) | 0;
        const px = p - py * w;
        area += 1;
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (py < y0) y0 = py;
        if (py > y1) y1 = py;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!dx && !dy) continue;
            const nx = px + dx;
            const ny = py + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const q = ny * w + nx;
            if (mask[q] && labels[q] === -1) {
              labels[q] = id;
              stack.push(q);
            }
          }
        }
      }
      list.push({ area, x0, x1, y0, y1 });
    }
  }
  return { list, labels };
}

/**
 * 把角色的主连通块（及它的一圈）从候选里剔掉。
 *
 * 角色的眼白/眼高光同样是"高亮低饱和"的像素，光靠颜色分不出字；
 * 但它们长在主体上，文字是飘在星空里的孤立块。
 *
 * @param {Uint8Array} cand
 * @param {Uint8Array} alpha
 * @param {number} size
 */
function dropBody(cand, alpha, size) {
  const body = new Uint8Array(size * size);
  for (let i = 0; i < body.length; i += 1) body[i] = alpha[i] >= 250 ? 1 : 0;
  const { list, labels } = components(body, size, size);
  if (!list.length) return;
  let main = 0;
  for (let k = 1; k < list.length; k += 1) if (list[k].area > list[main].area) main = k;
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i] !== main) continue;
    const y = (i / size) | 0;
    const x = i - y * size;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        cand[ny * size + nx] = 0;
      }
    }
  }
}


/**
 * 被实心包围的透明像素（真正的"洞"）。
 *
 * 从画布边界沿"非实心"像素 flood fill，够不到的 alpha=0 像素就是洞。
 * 角色的柔光晕是半透明的（alpha<250），不会被误判成洞。
 *
 * @param {Buffer} frame
 * @param {number} [size]
 * @returns {Uint8Array} 每像素 1 = 洞
 */
export function holeMask(frame, size = SPRITE) {
  const n = size * size;
  const open = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) open[i] = frame[i * 4 + 3] < 250 ? 1 : 0;
  const reach = new Uint8Array(n);
  const stack = [];
  const push = (i) => {
    if (!open[i] || reach[i]) return;
    reach[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < size; x += 1) {
    push(x);
    push((size - 1) * size + x);
  }
  for (let y = 0; y < size; y += 1) {
    push(y * size);
    push(y * size + size - 1);
  }
  while (stack.length) {
    const p = stack.pop();
    const py = (p / size) | 0;
    const px = p - py * size;
    if (px > 0) push(p - 1);
    if (px < size - 1) push(p + 1);
    if (py > 0) push(p - size);
    if (py < size - 1) push(p + size);
  }
  const holes = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    holes[i] = frame[i * 4 + 3] === 0 && !reach[i] ? 1 : 0;
  }
  return holes;
}

/**
 * 检测精灵里有没有"AI Chief / Bunny 确认状态"这类灰白文字。
 *
 * 口径：sprite 域 y64–84 的高亮低饱和像素 → 去掉整行横线（准星横线）
 * → 去掉角色主体及其一圈 → 按字形尺寸与填充率筛连通块。
 *
 * @param {Buffer} frame
 * @param {{band?: [number, number], minRun?: number, minArea?: number, minFill?: number, size?: number}} [opts]
 * @returns {{total: number, hits: Array<{x: number, y: number, w: number, h: number, area: number}>}}
 */
export function detectText(frame, opts = {}) {
  const size = opts.size || SPRITE;
  const band = opts.band || [64, 84];
  const minRun = opts.minRun || 16;
  const minArea = opts.minArea || 8;
  const minFill = opts.minFill || 0.4;
  const n = size * size;
  const alpha = new Uint8Array(n);
  const cand = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const r = frame[i * 4];
    const g = frame[i * 4 + 1];
    const b = frame[i * 4 + 2];
    const a = frame[i * 4 + 3];
    alpha[i] = a;
    const lum = Math.max(r, g, b);
    const sat = lum - Math.min(r, g, b);
    const y = (i / size) | 0;
    cand[i] = a > 40 && lum > 140 && sat < 95 && y >= band[0] && y < band[1] ? 1 : 0;
  }
  // ===== 剔掉「长横线结构」（准星横线 / 字幕下划线）=====
  // 旧口径是**逐行**清：某一行出现 >= minRun 的连续亮像素就把整行清掉。
  // 问题是横线的**抗锯齿上下边**不是长跑（被角色切断），清不掉，
  // 于是那两行会以「字形」的尺寸和填充率混进候选里 —— 判据就在
  // 「3 行还是 4 行」之间翻红/翻绿，对素材做 1px 的改动就误判。
  //
  // 改成**按连通块整体剔除**：横向跨度 >= minLongSpan 的结构整体去掉。
  //   - 准星横线 / 字幕下划线：横向跨度接近整行 -> 整块去掉（含抗锯齿边）；
  //   - 真文字：每个字/字母是独立小块，横向跨度远小于阈值 -> 保留，仍会被判出来；
  //   - 准星圆环：横向跨度也很大 -> 一起去掉（它本来就不是字）。
  const minLongSpan = opts.minLongSpan || 40;
  {
    const { list, labels } = components(cand, size, size);
    for (let id = 0; id < list.length; id += 1) {
      const w = list[id].x1 - list[id].x0 + 1;
      if (w < minLongSpan) continue;
      for (let i = 0; i < size * size; i += 1) if (labels[i] === id) cand[i] = 0;
    }
  }
  // ===== 剔掉「被切断的横线碎片」=====
  // 准星横线被角色/圆环切断后，剩下的片段是**扁长条**（宽远大于高），
  // 正好卡在字形尺寸区间里，会被后面的判据当成文字
  // （实测 celebrate 第 20 帧有一段 22×5 的横线碎片被判成 49px 的「字」）。
  // 字形是**紧凑块**（宽高接近），所以按长宽比把扁长条整体剔掉；
  // 真正的文字（每个字母是独立小块）长宽比远达不到阈值，不受影响。
  const minAspect = opts.minAspect || 4;
  {
    const { list, labels } = components(cand, size, size);
    for (let id = 0; id < list.length; id += 1) {
      const w = list[id].x1 - list[id].x0 + 1;
      const h = list[id].y1 - list[id].y0 + 1;
      if (w < minAspect * h) continue;
      for (let i = 0; i < size * size; i += 1) if (labels[i] === id) cand[i] = 0;
    }
  }
  dropBody(cand, alpha, size);
  const { list } = components(cand, size, size);
  let total = 0;
  const hits = [];
  for (const c of list) {
    const w = c.x1 - c.x0 + 1;
    const h = c.y1 - c.y0 + 1;
    if (c.area < minArea || w < 2 || w > 40 || h < 4 || h > 22) continue;
    if (c.area < minFill * w * h) continue;
    total += c.area;
    hits.push({ x: c.x0, y: c.y0, w, h, area: c.area });
  }
  return { total, hits };
}

/**
 * 一帧精灵的像素指标。
 *
 * @param {Buffer} frame
 * @param {{size?: number, eyeRule?: 'pupil' | 'helmet'}} [opts]
 */
export function frameStats(frame, opts = {}) {
  const size = opts.size || SPRITE;
  const eyeRule = opts.eyeRule || 'pupil';
  const n = size * size;
  const alpha = new Uint8Array(n);
  const body = new Uint8Array(n);
  const eye = new Uint8Array(n);
  let alphaMax = 0;
  let bodyPixels = 0;
  let semiPixels = 0;
  let outsideOpaque = 0;
  for (let i = 0; i < n; i += 1) {
    const r = frame[i * 4];
    const g = frame[i * 4 + 1];
    const b = frame[i * 4 + 2];
    const a = frame[i * 4 + 3];
    alpha[i] = a;
    if (a > alphaMax) alphaMax = a;
    const y = (i / size) | 0;
    const x = i - y * size;
    const dx = x - 47.5;
    const dy = y - 47.5;
    if (Math.sqrt(dx * dx + dy * dy) > 47 && a > 0) outsideOpaque += 1;
    if (a >= 250) {
      body[i] = 1;
      bodyPixels += 1;
    } else if (a > 0) {
      semiPixels += 1;
    }
    const lum = Math.max(r, g, b);
    const sat = lum - Math.min(r, g, b);
    const isEye = eyeRule === 'helmet' ? (lum > 150 && sat < 95) : lum < 80;
    if (isEye) eye[i] = 1;
  }
  // 光晕：主体外一圈仍带半透明的像素
  let haloRing = 0;
  for (let i = 0; i < n; i += 1) {
    if (body[i]) continue;
    const y = (i / size) | 0;
    const x = i - y * size;
    let near = false;
    for (let dy = -1; dy <= 1 && !near; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        if (body[ny * size + nx]) {
          near = true;
          break;
        }
      }
    }
    if (near && alpha[i] > 0) haloRing += 1;
  }
  // 眼：必须是不透明的实心；也不允许被打成"洞"（被实心包围的透明像素）
  const holes = holeMask(frame, size);
  let eyeOpaque = 0;
  let eyePunched = 0;
  let holeTotal = 0;
  for (let i = 0; i < n; i += 1) {
    if (holes[i]) holeTotal += 1;
    if (!eye[i]) continue;
    if (alpha[i] >= 250) eyeOpaque += 1;
    if (holes[i]) eyePunched += 1;
  }
  return {
    alphaMax,
    bodyPixels,
    semiPixels,
    outsideOpaque,
    haloRing,
    eyeOpaque,
    eyePunched,
    holeTotal,
  };
}

/**
 * 两帧之间的像素差（0 = 完全相同）。
 *
 * @param {Buffer} a
 * @param {Buffer} b
 * @returns {number}
 */
export function frameDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum;
}
