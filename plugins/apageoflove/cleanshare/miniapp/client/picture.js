function clamp(value, limit) {
  return Math.max(0, Math.min(value, limit));
}

function bounds(x1, y1, x2, y2, source) {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return;
  const x = clamp(Math.floor(Math.min(x1, x2)), source.width);
  const y = clamp(Math.floor(Math.min(y1, y2)), source.height);
  const width = clamp(Math.ceil(Math.max(x1, x2)), source.width) - x;
  const height = clamp(Math.ceil(Math.max(y1, y2)), source.height) - y;
  if (width && height) return { x, y, width, height };
}

// Use an opaque, source-independent pattern rather than averaging private pixels.
// Integer coordinates and an opaque base leave no gaps along tile boundaries.
export function paintMask(context, { x, y, width, height, style }) {
  context.fillStyle = style === 'white' ? '#fff' : '#000';
  context.fillRect(x, y, width, height);
  if (style !== 'mosaic') return;
  const palette = ['#a3a3a3','#c9c9c9','#959595','#b4b4b4','#dbdbdb','#c1c1c1','#828282','#bcbcbc'];
  const tile = Math.max(4, Math.min(28, Math.round(Math.min(width, height) / 3), Math.round(Math.max(width, height) / 32)));
  let seed = (x * 1009 + y * 9176 + width * 31 + height) >>> 0;
  for (let top = 0; top < height; top += tile) {
    for (let left = 0; left < width; left += tile) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      context.fillStyle = palette[seed >>> 29];
      context.fillRect(x + left, y + top, Math.min(tile, width - left), Math.min(tile, height - top));
    }
  }
}

export function pendingBoxes(item, candidates = item.candidates) {
  const pending = [];
  for (const { x, y, width, height, group } of candidates) {
    const box = bounds(x, y, x + width, y + height, item.source);
    if (box && !item.boxes.some(mask => mask.x <= box.x && mask.y <= box.y &&
      mask.x + mask.width >= box.x + box.width && mask.y + mask.height >= box.y + box.height)) {
      if (group) box.group = group;
      pending.push(box);
    }
  }
  return pending;
}

export function pictureEditor(onMask) {
  const stage = document.getElementById('image-stage');
  const frame = document.getElementById('frame');
  const canvas = document.getElementById('picture');
  const guides = document.getElementById('guides');
  const band = document.getElementById('rubberband');
  const context = canvas.getContext('2d', { alpha: false });
  let image = null;
  let drag = null;

  function fit() {
    if (!image) return;
    const scale = Math.min(1, stage.clientWidth / canvas.width, stage.clientHeight / canvas.height);
    frame.style.width = `${canvas.width * scale}px`;
    frame.style.height = `${canvas.height * scale}px`;
  }
  new ResizeObserver(fit).observe(stage);

  function place(element, { x, y, width, height }) {
    element.style.left = `${100 * x / canvas.width}%`;
    element.style.top = `${100 * y / canvas.height}%`;
    element.style.width = `${100 * width / canvas.width}%`;
    element.style.height = `${100 * height / canvas.height}%`;
  }

  function cancelDrag() {
    band.hidden = true;
    if (!drag) return;
    const { target, id } = drag;
    drag = null;
    if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
  }

  // Keep the pixels used for export separate from all temporary UI overlays.
  function show(item, pending = []) {
    cancelDrag();
    guides.replaceChildren();
    guides.hidden = !item || item.preview || !pending.length;
    image = item;
    if (!item) {
      canvas.width = canvas.height = 0;
      return;
    }
    const { source, boxes, preview } = item;
    band.dataset.style = item.style;
    if (canvas.width !== source.width) canvas.width = source.width;
    if (canvas.height !== source.height) canvas.height = source.height;
    canvas.setAttribute('aria-label', preview ? '图片脱敏预览' : '图片编辑区');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0);
    for (const box of boxes) paintMask(context, box);
    fit();
    if (preview) return;
    pending.forEach((box, i) => {
      const button = document.createElement('button');
      const lineMode = item.guides === 'lines';
      button.className = lineMode ? 'suggestion detected-line' : 'suggestion';
      button.setAttribute('aria-label', lineMode ? `遮住第 ${i + 1} 行` : `采纳第 ${i + 1} 处遮挡建议`);
      button.title = lineMode ? '遮住整行' : '点击遮挡';
      place(button, box);
      button.addEventListener('click', () => {
        if (button.isConnected && image === item && !item.preview) onMask(item, box);
      });
      guides.append(button);
    });
  }

  function selection(event) {
    const rect = canvas.getBoundingClientRect();
    const dx = Math.abs(event.clientX - drag.clientX);
    const dy = Math.abs(event.clientY - drag.clientY);
    if (!rect.width || !rect.height || !dx || !dy) return;
    if (drag.target !== canvas && Math.max(dx, dy) < 4) return;
    const sx = canvas.width / rect.width;
    const sy = canvas.height / rect.height;
    return bounds((drag.clientX - rect.left) * sx, (drag.clientY - rect.top) * sy,
      (event.clientX - rect.left) * sx, (event.clientY - rect.top) * sy, canvas);
  }

  frame.addEventListener('pointerdown', event => {
    if (!image || image.preview || drag || !event.isPrimary || event.button !== 0) return;
    const { pointerId: id, clientX, clientY, target } = event;
    target.setPointerCapture(id);
    drag = { id, clientX, clientY, target };
  });
  frame.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const box = selection(event);
    band.hidden = !box;
    if (box) place(band, box);
  });
  frame.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    const box = selection(event);
    cancelDrag();
    if (box) onMask(image, box);
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    frame.addEventListener(name, event => {
      if (event.pointerId === drag?.id) cancelDrag();
    });
  }
  window.addEventListener('blur', cancelDrag);

  function png(item) {
    if (item !== image || !image.preview || context.isContextLost?.()) throw new Error();
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  }
  return { show, png };
}
