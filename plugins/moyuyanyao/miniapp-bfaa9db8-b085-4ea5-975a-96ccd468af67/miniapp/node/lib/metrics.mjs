// Pixel-level metrics computed on raw RGB24 buffers. The same algorithm runs in
// the Client so region-of-interest numbers stay interactive and consistent.

export function analyzeRgb(buffer, width, height, roi) {
  const region = normalizeRoi(roi, width, height);
  const { x0, y0, x1, y1 } = region;
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 1 || h <= 1) {
    return { sharpness: 0, detailRatio: 0, ringingRatio: 0, clippingRatio: 0, edgeStrength: 0, meanLuma: 0, pixels: 0 };
  }

  const luma = new Float32Array(w * h);
  let sum = 0;
  let clipped = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const si = ((y0 + y) * width + (x0 + x)) * 3;
      const yv = 0.299 * buffer[si] + 0.587 * buffer[si + 1] + 0.114 * buffer[si + 2];
      luma[y * w + x] = yv;
      sum += yv;
      if (yv <= 1 || yv >= 254) clipped += 1;
    }
  }

  let lapSum = 0;
  let detailSum = 0;
  let ringing = 0;
  const gradients = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const lap = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - w] - luma[i + w];
      lapSum += Math.abs(lap);
      gradients[i] = Math.abs(luma[i + 1] - luma[i - 1]) + Math.abs(luma[i + w] - luma[i - w]);
      const blur = (luma[i] * 4
        + luma[i - 1] + luma[i + 1] + luma[i - w] + luma[i + w]
        + luma[i - 1 - w] + luma[i - 1 + w] + luma[i + 1 - w] + luma[i + 1 + w]) / 12;
      detailSum += Math.abs(luma[i] - blur);
      // Halo lobe: a spike inside an otherwise flat neighbourhood. A real edge
      // spans a wide range and is skipped; a sharpening overshoot next to an
      // edge does not.
      let min = Infinity;
      let max = -Infinity;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const v = luma[(y + dy) * w + (x + dx)];
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      if (max - min < 8) {
        const over = Math.max(luma[i] - max, min - luma[i]);
        if (over > 2) ringing += 1;
      }
    }
  }

  const samples = Math.max(1, (w - 2) * (h - 2));
  const edgeStrength = topGradientMean(gradients);

  const meanLuma = sum / (w * h);
  return {
    sharpness: round(lapSum / samples),
    detailRatio: round(detailSum / samples / (meanLuma + 1)),
    ringingRatio: round((ringing / samples) * 100),
    clippingRatio: round((clipped / (w * h)) * 100),
    edgeStrength: round(edgeStrength),
    meanLuma: round(meanLuma),
    pixels: w * h,
  };
}

function normalizeRoi(roi, width, height) {
  if (!roi) return { x0: 0, y0: 0, x1: width, y1: height };
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(roi.x0 ?? 0)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(roi.y0 ?? 0)));
  const x1 = Math.max(x0 + 2, Math.min(width, Math.floor(roi.x1 ?? width)));
  const y1 = Math.max(y0 + 2, Math.min(height, Math.floor(roi.y1 ?? height)));
  return { x0, y0, x1, y1 };
}

function round(value) {
  return Number.isFinite(value) ? Number(value.toFixed(4)) : 0;
}

// Histogram estimate of the mean gradient over the strongest 10% of pixels.
// Avoids sorting a multi-megapixel array on every recomputation.
function topGradientMean(gradients) {
  const bins = new Uint32Array(512);
  let count = 0;
  for (let i = 0; i < gradients.length; i += 1) {
    const value = gradients[i];
    if (value <= 0) continue;
    bins[Math.min(511, Math.round(value))] += 1;
    count += 1;
  }
  if (!count) return 0;
  const topCount = Math.max(1, Math.floor(count * 0.1));
  let acc = 0;
  let threshold = 0;
  for (let b = bins.length - 1; b >= 0; b -= 1) {
    acc += bins[b];
    if (acc >= topCount) {
      threshold = b;
      break;
    }
  }
  let sum = 0;
  let picked = 0;
  for (let b = threshold; b < bins.length; b += 1) {
    sum += b * bins[b];
    picked += bins[b];
  }
  return picked ? sum / picked : 0;
}
