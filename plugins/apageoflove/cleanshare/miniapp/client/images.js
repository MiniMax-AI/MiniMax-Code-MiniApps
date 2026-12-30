import { pendingBoxes, pictureEditor } from './picture.js';
import { recognize } from './ocr.js';
import { imageBands, regions } from './regions.js';
import { suggest } from './redact.js';

const $ = id => document.getElementById(id);

export function imageTools(items, terms, selected, render, updateQueue) {
  let job;
  const picture = pictureEditor((item, box) => {
    if (selected() !== item || item.preview) return;
    // Both pieces of a wrapped mention must be accepted and undone together.
    apply(item, box.group ? pendingBoxes(item).filter(part => part.group === box.group) : [box]);
  });

  function apply(item, boxes) {
    if (!boxes.length) return;
    item.undo.push(item.boxes.length);
    for (const box of boxes) item.boxes.push({ ...box, style: item.style });
    item.approval = null;
    item.preview = false;
    render();
  }
  function prepare(item) {
    Object.assign(item, {
      lines: null, bands: [], candidates: [], selectable: [], error: '', working: true,
      boxes: [], undo: [], guides: 'matches', style: 'mosaic',
    });
    queueMicrotask(next);
  }
  function match(item) {
    try {
      const hits = item.lines ? suggest(item.lines, terms) : [];
      Object.assign(item, regions(item.lines || [], item.bands, hits, item.source.width));
    } catch {
      item.candidates = [];
      item.error = '无法生成建议，请手动检查。';
    }
  }
  // Only one WASM heap at a time. A cancelled job cannot repopulate a deleted row.
  async function next() {
    if (job) return;
    const item = selected()?.working ? selected() : items.find(i => i.working);
    if (!item) return;
    const task = job = {item, controller: new AbortController()};
    if (item === selected()) render();
    try {
      try { item.bands = imageBands(item.source); } catch { item.bands = []; }
      const lines = await recognize(item.source, { signal: task.controller.signal });
      if (job === task) item.lines = lines;
    } catch {
      if (job === task) item.error = '文字识别失败，可手动画框。';
    } finally {
      if (job === task) {
        job = undefined;
        item.working = false;
        match(item);
        if (item === selected()) render();
        else updateQueue();
        queueMicrotask(next);
      }
    }
  }
  function dispose(item) {
    if (job?.item === item) {
      job.controller.abort();
      job = undefined;
      queueMicrotask(next);
    }
    item.working = false;
    item.source.close();
  }
  $('ocr').onclick = () => {
    const item = selected();
    if (!item || item.kind !== 'image' || item.working) return;
    item.approval = item.lines = null;
    item.candidates = []; item.selectable = [];
    item.working = true; item.preview = false; item.guides = 'matches'; item.error = '';
    render();
    next();
  };
  $('mask-style').onchange = () => {
    const item = selected();
    item.style = $('mask-style').value;
    // The choice applies to subsequent markings, not masks already approved.
    item.preview = false;
    render();
  };
  $('accept-all').onclick = () => {
    const item = selected();
    if (!item || item.kind !== 'image' || item.working || item.preview) return;
    item.guides = 'matches';
    apply(item, pendingBoxes(item));
  };
  $('select-lines').onclick = () => {
    const item = selected();
    item.guides = item.guides === 'lines' ? 'matches' : 'lines';
    item.preview = false;
    render();
  };
  $('manual').onclick = () => {
    const item = selected();
    item.guides = !item.preview && item.guides === 'manual' ? 'matches' : 'manual';
    item.preview = false;
    render();
  };
  $('undo').onclick = () => {
    const item = selected();
    if (!item?.undo?.length) return;
    item.boxes.length = item.undo.pop();
    item.approval = null;
    item.guides = 'matches';
    render();
  };

  function show(item) {
    if (!item) return picture.show(null);
    const picking = item.guides === 'lines';
    const manual = item.guides === 'manual';
    $('mask-style').value = item.style;
    $('ocr').disabled = item.working;
    $('ocr-label').textContent = item.working ? (job?.item === item ? '识别中' : '排队中') : '重新识别';
    $('manual').setAttribute('aria-pressed', String(manual && !item.preview));
    $('select-lines').setAttribute('aria-pressed', String(picking));
    $('select-lines').disabled = !item.selectable.length || item.working;
    $('select-lines').textContent = picking ? '返回建议' : '按行遮挡';
    $('image-preview').setAttribute('aria-pressed', String(item.preview));
    $('preview-label').textContent = item.preview ? '编辑' : '预览';
    $('undo').disabled = !item.boxes.length;
    $('image-editor').classList.toggle('preview', item.preview);
    const pending = pendingBoxes(item);
    const visible = manual ? [] : picking ? pendingBoxes(item,item.selectable) : pending;
    const count = new Set(pending.map(box => box.group || box)).size;
    $('accept-all').disabled = !count || item.working || item.preview;
    $('accept-all').textContent = count ? `全部采纳 ${count}` : '全部采纳';
    $('auto-tools').hidden = item.preview && !item.working;
    let status = '';
    if (item.working) status = job?.item === item ? '正在本机识别，可同时画框。' : '等待本机识别，可同时画框。';
    else if (!item.preview) {
      if (picking) status = visible.length ? '点击虚线框遮住整行。全部采纳只处理敏感建议。' : '已没有待选文字行。';
      else if (manual) status = '拖动画框，再点一次“手动画框”返回建议。';
      else if (pending.length) status = count < pending.length
        ? '同一个名字换行了，点任一段会一起遮挡。'
        : `${item.error}点虚线框遮住内容，也可以直接拖动画框。`;
      else if (item.error) status = item.error;
      else if (!item.lines?.length) status = '未识别到文字，可以手动画框。';
      else if (!item.candidates.length) status = `已识别 ${item.lines.length} 行文字，未命中脱敏规则。可按行遮挡或手动画框。`;
      else status = '已采纳全部建议，请核对预览。';
    }
    $('ocr-status').textContent = status;
    $('ocr-status').hidden = !status;
    picture.show(item, visible);
    return count;
  }
  return {prepare, dispose, match, show, png:picture.png};
}
