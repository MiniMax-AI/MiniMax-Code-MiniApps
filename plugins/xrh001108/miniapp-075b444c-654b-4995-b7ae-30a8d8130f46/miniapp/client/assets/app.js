(() => {
  'use strict';

  /* ---------- constants ---------- */

  const TOOL_IDS = new Set(['pen', 'eraser', 'line', 'arrow', 'rect', 'ellipse']);
  const TOOL_KEYS = { b: 'pen', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', e: 'eraser' };
  const PRESET_COLORS = ['#111111', '#ffffff', '#ef4444', '#f97316', '#eab308', '#22c55e', '#2563eb', '#a855f7'];
  const HEX_RE = /^#[0-9a-fA-F]{6}$/;
  const DEFAULT_PREFS = { tool: 'pen', color: '#ef4444', size: 4, overlay: true, correct: true };
  const SIZE_MIN = 1;
  const SIZE_MAX = 24;
  const MAX_COORD = 100000;
  const AI_STYLES = [
    { id: 'anime', name: '日系赛璐璐' },
    { id: 'manga', name: '黑白漫画' },
    { id: 'watercolor', name: '水彩手绘' },
    { id: 'impasto', name: '厚涂插画' },
    { id: 'lineart', name: '精修线稿' }
  ];

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const html = document.documentElement;
  const subs = [];

  /* ---------- elements ---------- */

  const canvas = $('#board');
  const ctx = canvas.getContext('2d');
  const paper = $('#paper');
  const hint = $('#hint');
  const fatal = $('#fatal');
  const fatalText = $('#fatal-text');
  const btnRetry = $('#btn-retry');
  const toast = $('#toast');
  const toastTitle = $('#toast-title');
  const toastDetail = $('#toast-detail');
  const toastAction = $('#toast-action');
  const toolButtons = $$('[data-tool]');
  const swatchButtons = $$('.swatch[data-color]');
  const customSwatch = $('.swatch.custom');
  const colorCustom = $('#color-custom');
  const sizeRange = $('#size-range');
  const sizeDotInner = $('#size-dot-inner');
  const btnUndo = $('#btn-undo');
  const btnRedo = $('#btn-redo');
  const btnClear = $('#btn-clear');
  const btnOverlay = $('#btn-overlay');
  const btnFit = $('#btn-fit');
  const btnPin = $('#btn-pin');
  const btnTransparent = $('#btn-transparent');
  const btnCollapse = $('#btn-collapse');
  const btnCorrect = $('#btn-correct');
  const tip = $('#tip');
  const aiModal = $('#ai-modal');
  const aiClose = $('#ai-close');
  const aiStylesEl = $('#ai-styles');
  const aiPromptEl = $('#ai-prompt');
  const aiGoBtn = $('#ai-go');
  const aiStatusEl = $('#ai-status');
  const aiThumb = $('#ai-thumb');
  const aiResultEl = $('#ai-result');
  const aiResultImg = $('#ai-result-img');
  const aiResultName = $('#ai-result-name');
  const aiResultSave = $('#ai-result-save');
  const aiGalleryEl = $('#ai-gallery');

  /* ---------- state ---------- */

  let prefs = Object.assign({}, DEFAULT_PREFS);
  let strokes = [];
  let past = [];
  let future = [];
  let strokeSeq = 0;
  let active = null;
  let dpr = 1;
  let viewW = 0;
  let viewH = 0;
  let stateLoaded = false;
  let exporting = false;
  let tipTimer = 0;
  let aiGenerating = false;
  let aiJobActive = '';
  let aiStyleId = 'anime';
  let aiResultPath = '';
  let aiThumbUrl = '';
  let aiPollSeq = 0;
  let winHandle = null;
  let windowState = { mode: 'inline' };
  let pinUserChoice = null;
  let pinAutoTried = false;

  /* ---------- small utilities ---------- */

  function newId() {
    strokeSeq += 1;
    return 's' + Date.now().toString(36) + '-' + strokeSeq.toString(36) + '-' + Math.floor(Math.random() * 1679616).toString(36);
  }

  function clampSize(v) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return DEFAULT_PREFS.size;
    return Math.min(SIZE_MAX, Math.max(SIZE_MIN, n));
  }

  function round1(v) {
    return Math.round(v * 10) / 10;
  }

  function setPressed(el, on) {
    if (el) el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function isPoint(p) {
    return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= MAX_COORD && Math.abs(p[1]) <= MAX_COORD;
  }

  function isValidStroke(s) {
    if (!s || typeof s !== 'object' || !TOOL_IDS.has(s.tool)) return false;
    if (typeof s.size !== 'number' || !(s.size >= 1 && s.size <= 120)) return false;
    if (s.tool === 'pen' || s.tool === 'eraser') {
      return Array.isArray(s.pts) && s.pts.length > 0 && s.pts.every(isPoint);
    }
    if (s.tool !== 'eraser' && (typeof s.color !== 'string' || !HEX_RE.test(s.color))) return false;
    return [s.x1, s.y1, s.x2, s.y2].every(function (v) { return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD; });
  }

  /* ---------- toast ---------- */

  let toastTimer = 0;
  let toastActionHandler = null;

  function showToast(title, opts) {
    opts = opts || {};
    const isError = opts.tone === 'error';
    toast.setAttribute('role', isError ? 'alert' : 'status');
    toastTitle.textContent = title;
    if (opts.detail) {
      toastDetail.textContent = opts.detail;
      toastDetail.hidden = false;
    } else {
      toastDetail.textContent = '';
      toastDetail.hidden = true;
    }
    toastActionHandler = null;
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      toastAction.textContent = opts.actionLabel;
      toastAction.hidden = false;
      toastActionHandler = opts.onAction;
    } else {
      toastAction.textContent = '';
      toastAction.hidden = true;
    }
    toast.hidden = false;
    toast.style.animation = 'none';
    void toast.offsetWidth;
    toast.style.animation = '';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.hidden = true;
      toastActionHandler = null;
    }, opts.duration || (opts.actionLabel ? 8000 : 3200));
  }

  toastAction.addEventListener('click', function () {
    if (typeof toastActionHandler === 'function') toastActionHandler();
  });

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  /* ---------- correction tip ---------- */

  function showTip(text) {
    if (!tip) return;
    tip.textContent = text;
    tip.hidden = false;
    if (html.dataset.mode === 'window') {
      tip.style.top = '66px';
      tip.style.bottom = '';
    } else {
      const dockInner = document.querySelector('.dock-inner');
      const h = dockInner ? dockInner.getBoundingClientRect().height : 50;
      tip.style.top = '';
      tip.style.bottom = Math.round(h + 16 + 10) + 'px';
    }
    tip.style.animation = 'none';
    void tip.offsetWidth;
    tip.style.animation = '';
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(function () { tip.hidden = true; }, 1900);
  }

  /* ---------- stroke correction ---------- */

  function cumulativeLength(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    return cum;
  }

  function laplacianPass(pts) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      out.push([
        pts[i - 1][0] * 0.25 + pts[i][0] * 0.5 + pts[i + 1][0] * 0.25,
        pts[i - 1][1] * 0.25 + pts[i][1] * 0.5 + pts[i + 1][1] * 0.25
      ]);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function pointSegmentDistance(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
    t = Math.min(1, Math.max(0, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }

  function rdpSimplify(pts, eps) {
    const n = pts.length;
    if (n <= 2) return pts.slice();
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const range = stack.pop();
      const s = range[0];
      const e = range[1];
      let maxD = 0;
      let idx = -1;
      for (let i = s + 1; i < e; i++) {
        const d = pointSegmentDistance(pts[i], pts[s], pts[e]);
        if (d > maxD) {
          maxD = d;
          idx = i;
        }
      }
      if (idx !== -1 && maxD > eps) {
        keep[idx] = 1;
        stack.push([s, idx], [idx, e]);
      }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push([pts[i][0], pts[i][1]]);
    return out;
  }

  function chaikinSmooth(pts, iterations) {
    let cur = pts;
    for (let k = 0; k < iterations; k++) {
      if (cur.length < 3) return cur;
      const out = [cur[0]];
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i];
        const b = cur[i + 1];
        out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
        out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      out.push(cur[cur.length - 1]);
      cur = out;
    }
    return cur;
  }

  function isStraightStroke(pts) {
    const n = pts.length;
    if (n < 3) return false;
    const a = pts[0];
    const b = pts[n - 1];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (chord < 10) return false;
    let maxDev = 0;
    for (let i = 1; i < n - 1; i++) {
      const dev = Math.abs((b[0] - a[0]) * (pts[i][1] - a[1]) - (b[1] - a[1]) * (pts[i][0] - a[0])) / chord;
      if (dev > maxDev) maxDev = dev;
    }
    if (maxDev > Math.max(5, chord * 0.035)) return false;
    let pathLen = 0;
    for (let i = 1; i < n; i++) pathLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return pathLen <= chord * 1.3;
  }

  // Detect sharp turns on the raw stroke so polyline corners (e.g. hair spikes) survive smoothing.
  function findCorners(pts) {
    const n = pts.length;
    if (n < 5) return [];
    const cum = cumulativeLength(pts);
    const total = cum[cum.length - 1];
    const W = 7;
    if (total < W * 3) return [];
    const cosLimit = Math.cos((58 * Math.PI) / 180);
    const walk = function (from, dir, dist) {
      let i = from;
      while (i + dir >= 0 && i + dir <= n - 1 && Math.abs(cum[i] - cum[from]) < dist) i += dir;
      return i;
    };
    const cand = [];
    for (let i = 1; i < n - 1; i++) {
      if (cum[i] < W || total - cum[i] < W) continue;
      const a = walk(i, -1, W);
      const b = walk(i, 1, W);
      if (a >= i || b <= i) continue;
      const ax = pts[i][0] - pts[a][0];
      const ay = pts[i][1] - pts[a][1];
      const bx = pts[b][0] - pts[i][0];
      const by = pts[b][1] - pts[i][1];
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      if (la < 0.5 || lb < 0.5) continue;
      const cos = (ax * bx + ay * by) / (la * lb);
      if (cos <= cosLimit) cand.push({ i: i, turn: 1 - cos });
    }
    if (!cand.length) return [];
    const corners = [];
    let best = cand[0];
    for (let k = 1; k < cand.length; k++) {
      if (cum[cand[k].i] - cum[best.i] <= W * 1.7) {
        if (cand[k].turn > best.turn) best = cand[k];
      } else {
        corners.push(best.i);
        best = cand[k];
      }
    }
    corners.push(best.i);
    return corners;
  }

  function smoothRun(run) {
    if (run.length < 3) return run.map(function (pt) { return [round1(pt[0]), round1(pt[1])]; });
    let p = run.map(function (pt) { return [pt[0], pt[1]]; });
    const passes = p.length > 12 ? 3 : 1;
    for (let k = 0; k < passes; k++) p = laplacianPass(p);
    const simple = rdpSimplify(p, 2.4);
    const out = chaikinSmooth(simple, 2);
    const dedup = [];
    for (let i = 0; i < out.length; i++) {
      const pt = [round1(out[i][0]), round1(out[i][1])];
      if (!dedup.length || Math.hypot(pt[0] - dedup[dedup.length - 1][0], pt[1] - dedup[dedup.length - 1][1]) > 0.15) dedup.push(pt);
    }
    return dedup;
  }

  function smoothCurvePoints(rawPts) {
    const corners = findCorners(rawPts);
    if (!corners.length) return { pts: smoothRun(rawPts), corners: 0 };
    const result = [];
    const pushAll = function (arr) {
      for (let i = 0; i < arr.length; i++) {
        const pt = arr[i];
        if (!result.length || Math.hypot(pt[0] - result[result.length - 1][0], pt[1] - result[result.length - 1][1]) > 0.15) result.push(pt);
      }
    };
    let start = 0;
    for (let k = 0; k <= corners.length; k++) {
      const end = k < corners.length ? corners[k] : rawPts.length - 1;
      pushAll(smoothRun(rawPts.slice(start, end + 1)));
      start = end;
    }
    return { pts: result, corners: corners.length };
  }

  function polylineOfStroke(s) {
    if (!s || s.tool === 'eraser') return null;
    if (s.tool === 'pen') {
      if (!Array.isArray(s.pts) || s.pts.length < 2) return null;
      return { pts: s.pts, trimmable: true };
    }
    if (s.tool === 'line' || s.tool === 'arrow') {
      if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 0.5) return null;
      return { pts: [[s.x1, s.y1], [s.x2, s.y2]], trimmable: s.tool === 'line' };
    }
    if (s.tool === 'rect') {
      const x1 = Math.min(s.x1, s.x2);
      const y1 = Math.min(s.y1, s.y2);
      const x2 = Math.max(s.x1, s.x2);
      const y2 = Math.max(s.y1, s.y2);
      return { pts: [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]], trimmable: false };
    }
    if (s.tool === 'ellipse') {
      const cx = (s.x1 + s.x2) / 2;
      const cy = (s.y1 + s.y2) / 2;
      const rx = Math.abs(s.x2 - s.x1) / 2;
      const ry = Math.abs(s.y2 - s.y1) / 2;
      if (rx < 0.5 || ry < 0.5) return null;
      const pts = [];
      const steps = 40;
      for (let i = 0; i <= steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        pts.push([cx + rx * Math.cos(ang), cy + ry * Math.sin(ang)]);
      }
      return { pts: pts, trimmable: false };
    }
    return null;
  }

  function segmentIntersection(a, b, c, d) {
    const rX = b[0] - a[0];
    const rY = b[1] - a[1];
    const sX = d[0] - c[0];
    const sY = d[1] - c[1];
    const denom = rX * sY - rY * sX;
    if (Math.abs(denom) < 1e-9) return null;
    const qpX = c[0] - a[0];
    const qpY = c[1] - a[1];
    let t = (qpX * sY - qpY * sX) / denom;
    let u = (qpX * rY - qpY * rX) / denom;
    const eps = 1e-6;
    if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
    t = Math.min(1, Math.max(0, t));
    u = Math.min(1, Math.max(0, u));
    return { t: t, u: u };
  }

  function pointAtLength(pts, cum, d) {
    const total = cum[cum.length - 1];
    if (d <= 0) return [pts[0][0], pts[0][1]];
    if (d >= total) return [pts[pts.length - 1][0], pts[pts.length - 1][1]];
    for (let i = 1; i < pts.length; i++) {
      if (cum[i] >= d) {
        const seg = cum[i] - cum[i - 1];
        const f = seg > 1e-9 ? (d - cum[i - 1]) / seg : 0;
        return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
      }
    }
    return [pts[pts.length - 1][0], pts[pts.length - 1][1]];
  }

  function slicePolyline(pts, cum, from, to) {
    const out = [pointAtLength(pts, cum, from)];
    for (let i = 0; i < pts.length; i++) {
      if (cum[i] > from + 0.01 && cum[i] < to - 0.01) out.push([pts[i][0], pts[i][1]]);
    }
    out.push(pointAtLength(pts, cum, to));
    const dedup = [out[0]];
    for (let i = 1; i < out.length; i++) {
      const prev = dedup[dedup.length - 1];
      if (Math.hypot(out[i][0] - prev[0], out[i][1] - prev[1]) > 0.05) dedup.push(out[i]);
    }
    return dedup;
  }

  function sliceStroke(s, polyPts, from, to) {
    const cum = cumulativeLength(polyPts);
    const pts = slicePolyline(polyPts, cum, from, to);
    if (pts.length < 2) return null;
    const a = [round1(pts[0][0]), round1(pts[0][1])];
    const b = [round1(pts[pts.length - 1][0]), round1(pts[pts.length - 1][1])];
    if (s.tool === 'line') {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) return null;
      return { id: s.id, tool: 'line', color: s.color, size: s.size, x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
    }
    if (s.tool === 'pen') {
      const outPts = pts.map(function (p) { return [round1(p[0]), round1(p[1])]; });
      const sliced = { id: s.id, tool: 'pen', color: s.color, size: s.size, pts: outPts };
      if (s.smooth === true) sliced.smooth = true;
      return sliced;
    }
    return null;
  }

  function trimAtIntersections(stroke, existing) {
    const result = { stroke: stroke, updates: [], trimmed: 0 };
    const newPoly = polylineOfStroke(stroke);
    if (!newPoly || !newPoly.trimmable) return result;
    const pPts = newPoly.pts;
    const pCum = cumulativeLength(pPts);
    const pTotal = pCum[pCum.length - 1];
    if (pTotal < 4) return result;

    let minNew = Infinity;
    let maxNew = -Infinity;

    for (let si = 0; si < existing.length; si++) {
      const old = existing[si];
      const qPoly = polylineOfStroke(old);
      if (!qPoly) continue;
      const qPts = qPoly.pts;
      const qCum = qPoly.trimmable ? cumulativeLength(qPts) : null;
      const qTotal = qCum ? qCum[qCum.length - 1] : 0;
      let oldMin = Infinity;
      let oldMax = -Infinity;
      let hitCount = 0;
      for (let i = 0; i < pPts.length - 1; i++) {
        const a = pPts[i];
        const b = pPts[i + 1];
        for (let k = 0; k < qPts.length - 1; k++) {
          const hit = segmentIntersection(a, b, qPts[k], qPts[k + 1]);
          if (!hit) continue;
          hitCount += 1;
          const tNew = pCum[i] + hit.t * (pCum[i + 1] - pCum[i]);
          if (tNew < minNew) minNew = tNew;
          if (tNew > maxNew) maxNew = tNew;
          if (qCum) {
            const tOld = qCum[k] + hit.u * (qCum[k + 1] - qCum[k]);
            if (tOld < oldMin) oldMin = tOld;
            if (tOld > oldMax) oldMax = tOld;
          }
        }
      }
      if (hitCount && qCum) {
        const oldTol = Math.min(30, Math.max(14, qTotal * 0.14));
        let cutFrom = 0;
        let cutTo = qTotal;
        if (oldMin <= oldTol) cutFrom = oldMin;
        if (qTotal - oldMax <= oldTol) cutTo = oldMax;
        if (cutFrom > 0.5 || cutTo < qTotal - 0.5) {
          if (cutTo - cutFrom >= 6) {
            const replaced = sliceStroke(old, qPts, cutFrom, cutTo);
            if (replaced) {
              oldUpdatesPush(result.updates, si, replaced);
              result.trimmed += 1;
            }
          }
        }
      }
    }

    if (minNew !== Infinity) {
      const tol = Math.min(30, Math.max(14, pTotal * 0.14));
      let from = 0;
      let to = pTotal;
      let sides = 0;
      if (minNew <= tol && minNew > 0.5) {
        from = minNew;
        sides += 1;
      }
      if (pTotal - maxNew <= tol && pTotal - maxNew > 0.5) {
        to = maxNew;
        sides += 1;
      }
      if (sides > 0 && to - from >= 4) {
        const sliced = sliceStroke(stroke, pPts, from, to);
        if (sliced) {
          result.stroke = sliced;
          result.trimmed += sides;
        }
      }
    }
    return result;
  }

  function oldUpdatesPush(list, index, stroke) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].index === index) return;
    }
    list.push({ index: index, stroke: stroke });
  }

  /* ---------- theme ---------- */

  function setTheme(theme) {
    html.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  function initTheme() {
    const ui = window.miniapp && window.miniapp.host ? window.miniapp.host.ui : null;
    if (ui && typeof ui.getState === 'function') {
      ui.getState().then(function (state) {
        if (state && state.theme) setTheme(state.theme);
      }).catch(function () {});
      if (typeof ui.subscribe === 'function') {
        try {
          const sub = ui.subscribe(function (state) {
            if (state && state.theme) setTheme(state.theme);
          }, { onError: function () {} });
          if (sub && typeof sub.dispose === 'function') subs.push(function () { sub.dispose(); });
        } catch (e) { /* ignore */ }
      }
      return;
    }
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq) {
      setTheme(mq.matches ? 'dark' : 'light');
      const onChange = function (e) { setTheme(e.matches ? 'dark' : 'light'); };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        subs.push(function () { mq.removeEventListener('change', onChange); });
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(onChange);
        subs.push(function () { mq.removeListener(onChange); });
      }
    }
  }

  /* ---------- canvas rendering ---------- */

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const nextDpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    if (w === viewW && h === viewH && nextDpr === dpr) return;
    viewW = w;
    viewH = h;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    renderAll();
  }

  function clearBoard() {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  function renderAll() {
    clearBoard();
    for (let i = 0; i < strokes.length; i++) drawStroke(ctx, strokes[i]);
  }

  function applyStrokeStyle(c, s) {
    if (s.tool === 'eraser') {
      c.globalCompositeOperation = 'destination-out';
      c.strokeStyle = '#000000';
      c.fillStyle = '#000000';
    } else {
      c.globalCompositeOperation = 'source-over';
      c.strokeStyle = s.color;
      c.fillStyle = s.color;
    }
    c.lineWidth = s.size;
    c.lineCap = 'round';
    c.lineJoin = 'round';
  }

  function drawFreePath(c, pts) {
    if (!pts || !pts.length) return;
    if (pts.length === 1) {
      c.beginPath();
      c.arc(pts[0][0], pts[0][1], Math.max(0.6, c.lineWidth / 2), 0, Math.PI * 2);
      c.fill();
      return;
    }
    c.beginPath();
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      c.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const last = pts[pts.length - 1];
    c.lineTo(last[0], last[1]);
    c.stroke();
  }

  function drawArrow(c, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) return;
    const angle = Math.atan2(dy, dx);
    const head = Math.min(len * 0.6, Math.max(12, c.lineWidth * 4.2));
    const spread = Math.PI / 7;
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
    c.beginPath();
    c.moveTo(x2 - head * Math.cos(angle - spread), y2 - head * Math.sin(angle - spread));
    c.lineTo(x2, y2);
    c.lineTo(x2 - head * Math.cos(angle + spread), y2 - head * Math.sin(angle + spread));
    c.stroke();
  }

  function drawPolyline(c, pts) {
    if (!pts || !pts.length) return;
    if (pts.length === 1) {
      c.beginPath();
      c.arc(pts[0][0], pts[0][1], Math.max(0.6, c.lineWidth / 2), 0, Math.PI * 2);
      c.fill();
      return;
    }
    c.beginPath();
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
    c.stroke();
  }

  function drawStroke(c, s) {
    c.save();
    applyStrokeStyle(c, s);
    if (s.tool === 'pen' || s.tool === 'eraser') {
      // Corrected strokes carry an explicit corner-preserving polyline; raw strokes keep the soft quadratic brush.
      if (s.tool === 'pen' && s.smooth === true) drawPolyline(c, s.pts);
      else drawFreePath(c, s.pts);
    } else if (s.tool === 'line') {
      c.beginPath();
      c.moveTo(s.x1, s.y1);
      c.lineTo(s.x2, s.y2);
      c.stroke();
    } else if (s.tool === 'arrow') {
      drawArrow(c, s.x1, s.y1, s.x2, s.y2);
    } else if (s.tool === 'rect') {
      c.beginPath();
      c.rect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1));
      c.stroke();
    } else if (s.tool === 'ellipse') {
      const cx = (s.x1 + s.x2) / 2;
      const cy = (s.y1 + s.y2) / 2;
      const rx = Math.abs(s.x2 - s.x1) / 2;
      const ry = Math.abs(s.y2 - s.y1) / 2;
      if (rx < 0.01 || ry < 0.01) {
        c.beginPath();
        c.moveTo(s.x1, s.y1);
        c.lineTo(s.x2, s.y2);
        c.stroke();
      } else {
        c.beginPath();
        c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        c.stroke();
      }
    }
    c.restore();
  }

  function appendFreePoint(stroke, x, y) {
    const px = round1(x);
    const py = round1(y);
    const pts = stroke.pts;
    const n = pts.length;
    if (n === 0) {
      pts.push([px, py]);
      ctx.save();
      applyStrokeStyle(ctx, stroke);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.6, stroke.size / 2), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (n === 1) {
      pts.push([px, py]);
      ctx.save();
      applyStrokeStyle(ctx, stroke);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const p0 = pts[n - 2];
    const p1 = pts[n - 1];
    const m1x = (p0[0] + p1[0]) / 2;
    const m1y = (p0[1] + p1[1]) / 2;
    const m2x = (p1[0] + px) / 2;
    const m2y = (p1[1] + py) / 2;
    pts.push([px, py]);
    ctx.save();
    applyStrokeStyle(ctx, stroke);
    ctx.beginPath();
    ctx.moveTo(m1x, m1y);
    ctx.quadraticCurveTo(p1[0], p1[1], m2x, m2y);
    ctx.lineTo(px, py);
    ctx.stroke();
    ctx.restore();
  }

  const snap = document.createElement('canvas');
  const snapCtx = snap.getContext('2d');

  function snapshotBoard() {
    snap.width = canvas.width;
    snap.height = canvas.height;
    snapCtx.setTransform(1, 0, 0, 1, 0, 0);
    snapCtx.clearRect(0, 0, snap.width, snap.height);
    snapCtx.drawImage(canvas, 0, 0);
  }

  function restoreBoard() {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(snap, 0, 0);
    ctx.restore();
  }

  function constrainShape(tool, x1, y1, x2, y2) {
    let dx = x2 - x1;
    let dy = y2 - y1;
    if (tool === 'line' || tool === 'arrow') {
      const len = Math.hypot(dx, dy);
      if (len > 0) {
        const step = Math.PI / 4;
        const snapped = Math.round(Math.atan2(dy, dx) / step) * step;
        dx = Math.cos(snapped) * len;
        dy = Math.sin(snapped) * len;
      }
    } else {
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      dx = (dx < 0 ? -1 : 1) * m;
      dy = (dy < 0 ? -1 : 1) * m;
    }
    return { x1: x1, y1: y1, x2: x1 + dx, y2: y1 + dy };
  }

  function paintShapePreview() {
    if (!active || active.kind !== 'shape') return;
    restoreBoard();
    const s = active.stroke;
    const raw = active.raw || [s.x2, s.y2];
    let g = { x1: s.x1, y1: s.y1, x2: raw[0], y2: raw[1] };
    if (active.shift) g = constrainShape(s.tool, g.x1, g.y1, g.x2, g.y2);
    active.geom = g;
    drawStroke(ctx, { tool: s.tool, color: s.color, size: s.size, x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2 });
  }

  /* ---------- pointer drawing ---------- */

  function canvasPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function onPointerDown(e) {
    if (!stateLoaded) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (active) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const pt = canvasPoint(e);
    const x = pt[0];
    const y = pt[1];
    const tool = prefs.tool;
    if (tool === 'pen' || tool === 'eraser') {
      const stroke = {
        id: newId(),
        tool: tool,
        color: tool === 'eraser' ? '#000000' : prefs.color,
        size: clampSize(prefs.size),
        pts: []
      };
      active = { kind: 'free', stroke: stroke, pointerId: e.pointerId };
      appendFreePoint(stroke, x, y);
    } else {
      snapshotBoard();
      const stroke = {
        id: newId(),
        tool: tool,
        color: prefs.color,
        size: clampSize(prefs.size),
        x1: round1(x),
        y1: round1(y),
        x2: round1(x),
        y2: round1(y)
      };
      active = { kind: 'shape', stroke: stroke, pointerId: e.pointerId, raw: [x, y], shift: !!e.shiftKey, geom: null };
      paintShapePreview();
    }
  }

  function onPointerMove(e) {
    if (!active || e.pointerId !== active.pointerId) return;
    const pt = canvasPoint(e);
    const x = pt[0];
    const y = pt[1];
    if (active.kind === 'free') {
      const pts = active.stroke.pts;
      const last = pts[pts.length - 1];
      const dx = x - last[0];
      const dy = y - last[1];
      if (dx * dx + dy * dy < 1) return;
      appendFreePoint(active.stroke, x, y);
    } else {
      active.raw = [x, y];
      active.shift = !!e.shiftKey;
      paintShapePreview();
    }
  }

  function endActive(e, cancelled) {
    if (!active) return;
    if (e && active.pointerId !== e.pointerId) return;
    const a = active;
    active = null;
    try { if (e) canvas.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (cancelled) {
      renderAll();
      return;
    }
    if (a.kind === 'free') {
      commitFreehand(a.stroke);
    } else {
      const g = a.geom || { x1: a.stroke.x1, y1: a.stroke.y1, x2: a.stroke.x2, y2: a.stroke.y2 };
      if (Math.hypot(g.x2 - g.x1, g.y2 - g.y1) < 3) {
        renderAll();
        return;
      }
      const final = {
        id: a.stroke.id,
        tool: a.stroke.tool,
        color: a.stroke.color,
        size: a.stroke.size,
        x1: round1(g.x1),
        y1: round1(g.y1),
        x2: round1(g.x2),
        y2: round1(g.y2)
      };
      if (final.tool === 'line' && prefs.correct !== false) {
        const trim = trimAtIntersections(final, strokes);
        commitStrokeWithUpdates(trim.stroke, trim.updates);
        if (trim.trimmed > 0) showTip('已修剪线头 ' + trim.trimmed + ' 处');
      } else {
        commitStroke(final);
      }
    }
  }

  function cancelActive() {
    if (!active) return;
    const a = active;
    active = null;
    try { canvas.releasePointerCapture(a.pointerId); } catch (err) { /* ignore */ }
    renderAll();
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', function (e) { endActive(e, false); });
  canvas.addEventListener('pointercancel', function (e) { endActive(e, true); });
  canvas.addEventListener('lostpointercapture', function (e) {
    if (active && active.pointerId === e.pointerId) endActive(null, false);
  });
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  /* ---------- history & commits ---------- */

  function afterChange() {
    renderAll();
    syncUi();
    scheduleSave(80);
  }

  function commitStrokeWithUpdates(stroke, updates) {
    past.push(strokes.slice());
    if (past.length > 100) past.shift();
    future = [];
    if (updates && updates.length) {
      const next = strokes.slice();
      for (let i = 0; i < updates.length; i++) {
        if (updates[i].index >= 0 && updates[i].index < next.length) next[updates[i].index] = updates[i].stroke;
      }
      strokes = next;
    }
    strokes.push(stroke);
    afterChange();
  }

  function commitStroke(stroke) {
    commitStrokeWithUpdates(stroke, null);
  }

  function commitFreehand(stroke) {
    if (prefs.correct === false || stroke.tool !== 'pen') {
      commitStroke(stroke);
      return;
    }
    const raw = stroke.pts;
    if (!Array.isArray(raw) || raw.length < 2) {
      commitStroke(stroke);
      return;
    }
    let total = 0;
    for (let i = 1; i < raw.length; i++) total += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
    if (total < 14) {
      commitStroke(stroke);
      return;
    }
    const notes = [];
    let corrected;
    if (isStraightStroke(raw)) {
      const a = raw[0];
      const b = raw[raw.length - 1];
      corrected = {
        id: stroke.id,
        tool: 'line',
        color: stroke.color,
        size: stroke.size,
        x1: round1(a[0]),
        y1: round1(a[1]),
        x2: round1(b[0]),
        y2: round1(b[1])
      };
      notes.push('已修直为直线');
    } else {
      const smoothed = smoothCurvePoints(raw);
      if (!smoothed || !smoothed.pts || smoothed.pts.length < 2) {
        commitStroke(stroke);
        return;
      }
      corrected = {
        id: stroke.id,
        tool: 'pen',
        color: stroke.color,
        size: stroke.size,
        smooth: true,
        pts: smoothed.pts
      };
      notes.push(smoothed.corners > 0 ? '已平滑为折线 · 保留折角 ' + smoothed.corners + ' 处' : '已平滑为曲线');
    }
    const trim = trimAtIntersections(corrected, strokes);
    if (trim.trimmed > 0) notes.push('已修剪线头 ' + trim.trimmed + ' 处');
    commitStrokeWithUpdates(trim.stroke, trim.updates);
    if (notes.length) showTip(notes.join(' · '));
  }

  function undo() {
    if (!past.length) return;
    future.push(strokes.slice());
    strokes = past.pop();
    afterChange();
  }

  function redo() {
    if (!future.length) return;
    past.push(strokes.slice());
    strokes = future.pop();
    afterChange();
  }

  function clearCanvasAction() {
    if (!strokes.length) return;
    past.push(strokes.slice());
    if (past.length > 100) past.shift();
    future = [];
    strokes = [];
    afterChange();
  }

  /* ---------- preferences ---------- */

  function setTool(tool) {
    if (!TOOL_IDS.has(tool) || prefs.tool === tool) return;
    prefs.tool = tool;
    syncUi();
    scheduleSave(120);
  }

  function setColor(color, fromUser) {
    if (typeof color !== 'string' || !HEX_RE.test(color)) return;
    color = color.toLowerCase();
    let changed = false;
    if (prefs.color !== color) {
      prefs.color = color;
      changed = true;
    }
    if (fromUser && prefs.tool === 'eraser') {
      prefs.tool = 'pen';
      changed = true;
    }
    if (!changed) return;
    syncUi();
    scheduleSave(120);
  }

  function setSize(size) {
    const next = clampSize(size);
    if (prefs.size === next) return;
    prefs.size = next;
    syncUi();
    scheduleSave(120);
  }

  function toggleCorrect() {
    prefs.correct = !(prefs.correct !== false);
    syncUi();
    scheduleSave(100);
    showTip(prefs.correct ? '矫正模式：开' : '矫正模式：关');
  }

  function syncUi() {
    for (let i = 0; i < toolButtons.length; i++) {
      setPressed(toolButtons[i], toolButtons[i].dataset.tool === prefs.tool);
    }
    setPressed(btnCorrect, prefs.correct !== false);
    const lower = prefs.color.toLowerCase();
    let presetHit = false;
    for (let i = 0; i < swatchButtons.length; i++) {
      const on = swatchButtons[i].dataset.color.toLowerCase() === lower;
      if (on) presetHit = true;
      setPressed(swatchButtons[i], on);
    }
    customSwatch.classList.toggle('selected', !presetHit);
    if (colorCustom.value.toLowerCase() !== lower) colorCustom.value = lower;

    sizeRange.value = String(prefs.size);
    sizeDotInner.style.width = prefs.size + 'px';
    sizeDotInner.style.height = prefs.size + 'px';
    sizeDotInner.style.background = prefs.tool === 'eraser' ? '#9ca3af' : prefs.color;

    btnUndo.disabled = past.length === 0;
    btnRedo.disabled = future.length === 0;
    btnClear.disabled = strokes.length === 0;
    hint.hidden = strokes.length > 0;

    if (windowState.mode === 'window') {
      setPressed(btnPin, !!(windowState.window && windowState.window.alwaysOnTop));
      setPressed(btnTransparent, prefs.overlay !== false);
    } else {
      setPressed(btnPin, false);
      setPressed(btnTransparent, false);
    }
  }

  /* ---------- persistence ---------- */

  let saveTimer = 0;
  let saveChain = Promise.resolve();

  function buildStatePayload() {
    return JSON.stringify({ strokes: strokes, prefs: prefs });
  }

  function enqueueSave() {
    const body = buildStatePayload();
    const run = saveChain.then(function () {
      return fetch('/api/state', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: body
      }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      });
    });
    saveChain = run.catch(function () {});
    return run;
  }

  function saveErrorMessage(err) {
    return err && err.message ? err.message : '网络错误';
  }

  function scheduleSave(delay) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = 0;
      enqueueSave().catch(function (err) {
        showToast('保存失败：' + saveErrorMessage(err), { tone: 'error' });
      });
    }, delay === undefined ? 100 : delay);
  }

  function flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = 0;
    }
    return enqueueSave().then(function () { return true; }).catch(function (err) {
      showToast('保存失败：' + saveErrorMessage(err), { tone: 'error' });
      return false;
    });
  }

  function applyLoadedState(data) {
    const next = Object.assign({}, DEFAULT_PREFS);
    const rawPrefs = data && typeof data.prefs === 'object' && data.prefs ? data.prefs : {};
    if (TOOL_IDS.has(rawPrefs.tool)) next.tool = rawPrefs.tool;
    if (typeof rawPrefs.color === 'string' && HEX_RE.test(rawPrefs.color)) next.color = rawPrefs.color.toLowerCase();
    if (typeof rawPrefs.size === 'number' && Number.isFinite(rawPrefs.size)) next.size = clampSize(rawPrefs.size);
    if (typeof rawPrefs.overlay === 'boolean') next.overlay = rawPrefs.overlay;
    if (typeof rawPrefs.correct === 'boolean') next.correct = rawPrefs.correct;
    prefs = next;
    strokes = Array.isArray(data && data.strokes) ? data.strokes.filter(isValidStroke) : [];
    past = [];
    future = [];
  }

  async function loadState() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      applyLoadedState(data);
      stateLoaded = true;
      fatal.hidden = true;
      applyMode();
      renderAll();
      syncUi();
    } catch (err) {
      stateLoaded = false;
      fatalText.textContent = '无法连接到画板服务（' + saveErrorMessage(err) + '）。';
      fatal.hidden = false;
    }
  }

  /* ---------- export ---------- */

  async function exportPng() {
    if (exporting || !stateLoaded) return;
    if (!strokes.length) {
      showToast('画布还是空的，先画几笔再导出');
      return;
    }
    exporting = true;
    try {
      const blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
      if (!blob) throw new Error('无法生成图片');
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: blob
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data || !data.path) throw new Error('导出响应无效');
      const filePath = data.path;
      showToast('已导出 ' + data.name, {
        detail: filePath,
        actionLabel: '复制路径',
        duration: 9000,
        onAction: async function () {
          const ok = await copyText(filePath);
          if (toastAction) toastAction.textContent = ok ? '已复制' : '复制失败';
        }
      });
    } catch (err) {
      showToast('导出失败：' + saveErrorMessage(err), { tone: 'error' });
    } finally {
      exporting = false;
    }
  }

  /* ---------- notes export: page beneath the overlay + strokes ---------- */

  function nextFrame() {
    return new Promise(function (resolve) {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(function () { resolve(); });
      else setTimeout(resolve, 16);
    });
  }

  function delayMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function exportNotes() {
    if (exporting || !stateLoaded) return;
    if (windowState.mode !== 'window' || !winHandle) {
      showToast('先点「叠加到桌面」，再保存含页面的笔记图');
      return;
    }
    if (!strokes.length) {
      showToast('画布还是空的，先画几笔再保存');
      return;
    }
    exporting = true;
    let hid = false;
    try {
      let st = windowState;
      try {
        const fresh = await winHandle.getState();
        if (fresh && fresh.mode === 'window' && fresh.window) st = fresh;
      } catch (e) { /* fall back to cached window state */ }
      const win = st && st.mode === 'window' ? st.window : null;
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y) || !(win.width > 0) || !(win.height > 0)) throw new Error('拿不到窗口位置');
      const ratio = window.devicePixelRatio || 1;
      const shotReq = {
        x: Math.round(win.x * ratio),
        y: Math.round(win.y * ratio),
        width: Math.round(win.width * ratio),
        height: Math.round(win.height * ratio)
      };
      html.classList.add('capturing');
      hid = true;
      await nextFrame();
      await nextFrame();
      await delayMs(140);
      const res = await fetch('/api/capture', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(shotReq)
      });
      if (!res.ok) {
        let msg = 'HTTP ' + res.status;
        try {
          const j = await res.json();
          if (j && j.error === 'capture_unsupported') msg = '当前系统暂不支持截屏';
          else if (j && j.error === 'capture_failed') msg = '截屏失败';
        } catch (e) { /* keep status text */ }
        throw new Error(msg);
      }
      const shotBlob = await res.blob();
      html.classList.remove('capturing');
      hid = false;
      const shot = await createImageBitmap(shotBlob);
      const rect = canvas.getBoundingClientRect();
      const sx = shot.width / Math.max(1, win.width);
      const sy = shot.height / Math.max(1, win.height);
      const layer = document.createElement('canvas');
      layer.width = shot.width;
      layer.height = shot.height;
      const lc = layer.getContext('2d');
      lc.setTransform(sx, 0, 0, sy, rect.left * sx, rect.top * sy);
      lc.lineCap = 'round';
      lc.lineJoin = 'round';
      for (let i = 0; i < strokes.length; i++) drawStroke(lc, strokes[i]);
      const out = document.createElement('canvas');
      out.width = shot.width;
      out.height = shot.height;
      const oc = out.getContext('2d');
      oc.drawImage(shot, 0, 0);
      oc.drawImage(layer, 0, 0);
      if (typeof shot.close === 'function') shot.close();
      const blob = await new Promise(function (resolve) { out.toBlob(resolve, 'image/png'); });
      if (!blob) throw new Error('无法生成图片');
      const up = await fetch('/api/export?kind=notes', {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: blob
      });
      if (!up.ok) throw new Error('HTTP ' + up.status);
      const data = await up.json();
      if (!data || !data.path) throw new Error('导出响应无效');
      const filePath = data.path;
      showToast('已保存笔记图 ' + data.name, {
        detail: filePath,
        actionLabel: '复制路径',
        duration: 9000,
        onAction: async function () {
          const ok = await copyText(filePath);
          if (toastAction) toastAction.textContent = ok ? '已复制' : '复制失败';
        }
      });
    } catch (err) {
      showToast('保存笔记图失败：' + saveErrorMessage(err), { tone: 'error' });
    } finally {
      if (hid) html.classList.remove('capturing');
      exporting = false;
    }
  }

  /* ---------- H3 image generation (modal) ---------- */

  function renderSketchBlob() {
    const w = Math.max(1, viewW);
    const h = Math.max(1, viewH);
    const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const layer = document.createElement('canvas');
    layer.width = Math.round(w * scale);
    layer.height = Math.round(h * scale);
    const lc = layer.getContext('2d');
    lc.setTransform(scale, 0, 0, scale, 0, 0);
    lc.lineCap = 'round';
    lc.lineJoin = 'round';
    for (let i = 0; i < strokes.length; i++) drawStroke(lc, strokes[i]);
    const out = document.createElement('canvas');
    out.width = layer.width;
    out.height = layer.height;
    const oc = out.getContext('2d');
    oc.fillStyle = '#ffffff';
    oc.fillRect(0, 0, out.width, out.height);
    oc.drawImage(layer, 0, 0);
    return new Promise(function (resolve) { out.toBlob(resolve, 'image/png'); });
  }

  function buildStyleChips() {
    if (!aiStylesEl) return;
    aiStylesEl.textContent = '';
    for (let i = 0; i < AI_STYLES.length; i++) {
      (function (item) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ai-chip';
        b.dataset.style = item.id;
        b.textContent = item.name;
        b.setAttribute('aria-pressed', item.id === aiStyleId ? 'true' : 'false');
        b.addEventListener('click', function () {
          aiStyleId = item.id;
          syncAiStyles();
        });
        aiStylesEl.appendChild(b);
      })(AI_STYLES[i]);
    }
  }

  function syncAiStyles() {
    if (!aiStylesEl) return;
    const chips = aiStylesEl.querySelectorAll('.ai-chip');
    for (let i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-pressed', chips[i].dataset.style === aiStyleId ? 'true' : 'false');
    }
  }

  function setAiStatus(text) {
    if (aiStatusEl) aiStatusEl.textContent = text || '';
  }

  function setAiBusy(on) {
    aiGenerating = !!on;
    if (aiGoBtn) {
      aiGoBtn.disabled = !!on;
      aiGoBtn.textContent = on ? '生成中…' : '开始生成';
    }
    if (aiStylesEl) aiStylesEl.classList.toggle('disabled', !!on);
    if (aiPromptEl) aiPromptEl.disabled = !!on;
  }

  function showAiResult(result) {
    if (!aiResultEl || !aiResultImg) return;
    aiResultPath = result.path || '';
    aiResultImg.src = '/api/ai/file/' + encodeURIComponent(result.name) + '?t=' + Date.now();
    if (aiResultName) {
      aiResultName.textContent = result.name + (result.size ? ' · ' + Math.max(1, Math.round(result.size / 1024)) + ' KB' : '');
    }
    if (aiResultSave) aiResultSave.hidden = !aiResultPath;
    aiResultEl.hidden = false;
  }

  async function refreshAiGallery() {
    if (!aiGalleryEl) return;
    try {
      const res = await fetch('/api/ai/gallery', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const list = data && Array.isArray(data.images) ? data.images : [];
      aiGalleryEl.textContent = '';
      if (!list.length) {
        aiGalleryEl.hidden = true;
        return;
      }
      aiGalleryEl.hidden = false;
      for (let i = 0; i < list.length; i++) {
        (function (item) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'ai-thumb-btn';
          b.title = item.name;
          const im = document.createElement('img');
          im.alt = item.name;
          im.loading = 'lazy';
          im.src = '/api/ai/file/' + encodeURIComponent(item.name);
          b.appendChild(im);
          b.addEventListener('click', function () { showAiResult(item); });
          aiGalleryEl.appendChild(b);
        })(list[i]);
      }
    } catch (e) { /* gallery is optional */ }
  }

  async function openAiModal() {
    if (!stateLoaded || !aiModal) return;
    if (!strokes.length) {
      showToast('画布还是空的，先画几笔再生成');
      return;
    }
    if (aiThumbUrl) {
      try { URL.revokeObjectURL(aiThumbUrl); } catch (e) { /* ignore */ }
      aiThumbUrl = '';
    }
    aiModal.hidden = false;
    setAiStatus('');
    try {
      const blob = await renderSketchBlob();
      if (blob && aiThumb) {
        aiThumbUrl = URL.createObjectURL(blob);
        aiThumb.src = aiThumbUrl;
      }
    } catch (e) { /* preview is optional */ }
    refreshAiGallery();
  }

  function closeAiModal() {
    if (!aiModal || aiModal.hidden) return;
    aiModal.hidden = true;
  }

  async function aiGenerate() {
    if (aiGenerating || !stateLoaded) return;
    if (!strokes.length) {
      showToast('画布还是空的，先画几笔再生成');
      return;
    }
    try {
      const blob = await renderSketchBlob();
      if (!blob) throw new Error('无法生成草稿图');
      const userText = aiPromptEl ? aiPromptEl.value.trim() : '';
      setAiBusy(true);
      setAiStatus('正在提交草稿…');
      if (aiResultEl) aiResultEl.hidden = true;
      const res = await fetch('/api/ai/generate?style=' + encodeURIComponent(aiStyleId) + '&prompt=' + encodeURIComponent(userText), {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: blob
      });
      if (res.status === 409) throw new Error('上一张还在生成中，请稍候');
      if (!res.ok) {
        let msg = 'HTTP ' + res.status;
        try {
          const j = await res.json();
          if (j && j.error === 'invalid_style') msg = '风格无效';
          else if (j && j.error === 'invalid_png') msg = '草稿图无效';
          else if (j && j.error) msg = '服务错误';
        } catch (e) { /* keep status */ }
        throw new Error(msg);
      }
      const data = await res.json();
      if (!data || !data.jobId) throw new Error('提交没有返回任务号');
      const jobId = data.jobId;
      aiJobActive = jobId;
      const seq = ++aiPollSeq;
      setAiStatus('排队处理中…');
      while (aiJobActive === jobId && seq === aiPollSeq) {
        await delayMs(1200);
        if (aiJobActive !== jobId || seq !== aiPollSeq) break;
        let job = null;
        try {
          const jr = await fetch('/api/ai/job/' + encodeURIComponent(jobId), { cache: 'no-store' });
          if (jr.status === 404) throw new Error('生成任务已失效，请重新生成');
          if (jr.ok) job = await jr.json();
        } catch (e) {
          if (e && e.message === '生成任务已失效，请重新生成') throw e;
          continue;
        }
        if (!job) continue;
        if (job.status === 'done' && job.result) {
          aiJobActive = '';
          showAiResult(job.result);
          setAiBusy(false);
          setAiStatus('已完成');
          refreshAiGallery();
          return;
        }
        if (job.status === 'error') {
          aiJobActive = '';
          throw new Error(job.error || '生成失败');
        }
        if (job.step === 'upload') setAiStatus('上传草稿中…');
        else if (job.step === 'generate') setAiStatus('H3 模型生成中，大约需要 20 秒…');
        else if (job.step === 'download') setAiStatus('下载结果中…');
      }
    } catch (err) {
      aiJobActive = '';
      setAiBusy(false);
      setAiStatus('生成失败：' + saveErrorMessage(err));
      showToast('生成失败：' + saveErrorMessage(err), { tone: 'error' });
    }
  }

  /* ---------- window mode (desktop overlay) ---------- */

  function describeError(err) {
    const code = err && err.code ? String(err.code) : '';
    const table = {
      NOT_PERMITTED: '当前上下文不允许该操作',
      PERMISSION_DENIED: '权限已被关闭',
      BUSY: '正在处理其他窗口切换，请稍后再试',
      RESULT_UNKNOWN: '窗口状态未确认，请稍后再试',
      INLINE_MODE: '当前不在独立窗口中',
      HOST_UNAVAILABLE: '宿主暂不可用',
      INVALID_ARGUMENTS: '窗口参数无效'
    };
    if (code && table[code]) return table[code];
    return err && err.message ? err.message : '未知错误';
  }

  function initWindowMode() {
    const api = window.miniapp;
    winHandle = api && api.window && typeof api.window.update === 'function' ? api.window : null;
    if (!winHandle) {
      if (btnOverlay) {
        btnOverlay.disabled = true;
        btnOverlay.title = '当前宿主不支持桌面浮窗';
      }
      applyMode();
      return Promise.resolve();
    }
    return winHandle.getState().then(function (st) {
      if (st && st.mode) windowState = st;
    }).catch(function () {}).then(function () {
      try {
        if (typeof winHandle.onDidChangeState === 'function') {
          const sub = winHandle.onDidChangeState(function (st) {
            if (!st || !st.mode) return;
            windowState = st;
            applyMode();
            ensurePinned();
          });
          if (sub && typeof sub.dispose === 'function') subs.push(function () { sub.dispose(); });
        }
      } catch (e) { /* ignore */ }
      applyMode();
      ensurePinned();
    });
  }

  function applyMode() {
    const mode = windowState.mode === 'window' ? 'window' : 'inline';
    const overlayOn = mode === 'window' && prefs.overlay !== false;
    html.dataset.mode = mode;
    html.dataset.overlay = overlayOn ? 'on' : 'off';
    resizeCanvas();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () { resizeCanvas(); });
    }
    syncUi();
  }

  function ensurePinned() {
    if (!winHandle || windowState.mode !== 'window') return;
    const w = windowState.window;
    if (!w || w.alwaysOnTop === true) return;
    if (pinUserChoice !== null || pinAutoTried) return;
    pinAutoTried = true;
    winHandle.update({ alwaysOnTop: true }).then(function (st) {
      if (st && st.mode) {
        windowState = st;
        applyMode();
      }
    }).catch(function () {});
  }

  async function enterOverlay() {
    if (!stateLoaded) return;
    if (!winHandle) {
      showToast('当前宿主不支持桌面叠加窗口', { tone: 'error' });
      return;
    }
    if (btnOverlay.disabled) return;
    btnOverlay.disabled = true;
    try {
      prefs.overlay = true;
      pinUserChoice = null;
      pinAutoTried = false;
      const ok = await flushSave();
      if (!ok) return;
      const sw = Math.max(640, screen.availWidth || 1280);
      const sh = Math.max(480, screen.availHeight || 800);
      const width = Math.min(1280, Math.round(sw * 0.72));
      const height = Math.min(860, Math.round(sh * 0.72));
      const x = Math.max(0, Math.round((sw - width) / 2));
      const y = Math.max(0, Math.round((sh - height) / 2));
      const st = await winHandle.update({ mode: 'window', width: width, height: height, x: x, y: y, alwaysOnTop: true });
      if (st && st.mode === 'window') {
        windowState = st;
        applyMode();
        ensurePinned();
        scheduleSave(60);
      } else {
        showToast('已取消切换到桌面叠加');
      }
    } catch (err) {
      showToast('无法打开桌面叠加：' + describeError(err), { tone: 'error' });
    } finally {
      btnOverlay.disabled = !winHandle;
    }
  }

  async function fitScreen() {
    if (!winHandle || windowState.mode !== 'window') return;
    try {
      const left = Number.isFinite(screen.availLeft) ? screen.availLeft : 0;
      const top = Number.isFinite(screen.availTop) ? screen.availTop : 0;
      const w = screen.availWidth || screen.width;
      const h = screen.availHeight || screen.height;
      const st = await winHandle.update({ x: Math.round(left), y: Math.round(top), width: Math.round(w), height: Math.round(h) });
      if (st && st.mode) {
        windowState = st;
        applyMode();
      }
    } catch (err) {
      showToast('无法铺满屏幕：' + describeError(err), { tone: 'error' });
    }
  }

  async function togglePin() {
    if (!winHandle || windowState.mode !== 'window') return;
    const current = !!(windowState.window && windowState.window.alwaysOnTop);
    pinUserChoice = !current;
    pinAutoTried = true;
    try {
      const st = await winHandle.update({ alwaysOnTop: !current });
      if (st && st.mode) {
        windowState = st;
        applyMode();
      }
    } catch (err) {
      showToast('无法切换置顶：' + describeError(err), { tone: 'error' });
    }
  }

  function toggleTransparent() {
    if (windowState.mode !== 'window') return;
    prefs.overlay = !(prefs.overlay !== false);
    applyMode();
    scheduleSave(60);
  }

  async function collapseToPanel() {
    if (!winHandle || windowState.mode !== 'window') return;
    try {
      const ok = await flushSave();
      if (!ok) return;
      const st = await winHandle.update({ mode: 'inline' });
      if (st && st.mode) {
        windowState = st;
        applyMode();
      }
    } catch (err) {
      showToast('无法收回面板：' + describeError(err), { tone: 'error' });
    }
  }

  /* ---------- bindings ---------- */

  function bindUi() {
    for (let i = 0; i < toolButtons.length; i++) {
      (function (b) {
        b.addEventListener('click', function () { setTool(b.dataset.tool); });
      })(toolButtons[i]);
    }
    for (let i = 0; i < swatchButtons.length; i++) {
      (function (b) {
        b.addEventListener('click', function () { setColor(b.dataset.color, true); });
      })(swatchButtons[i]);
    }
    colorCustom.addEventListener('input', function () { setColor(colorCustom.value, true); });
    sizeRange.addEventListener('input', function () { setSize(Number(sizeRange.value)); });
    btnUndo.addEventListener('click', undo);
    btnRedo.addEventListener('click', redo);
    btnClear.addEventListener('click', clearCanvasAction);
    btnOverlay.addEventListener('click', enterOverlay);
    btnFit.addEventListener('click', fitScreen);
    btnPin.addEventListener('click', togglePin);
    btnTransparent.addEventListener('click', toggleTransparent);
    btnCollapse.addEventListener('click', collapseToPanel);
    btnCorrect.addEventListener('click', toggleCorrect);
    const noteButtons = $$('[data-action="notes"]');
    for (let i = 0; i < noteButtons.length; i++) noteButtons[i].addEventListener('click', exportNotes);
    const aiButtons = $$('[data-action="ai"]');
    for (let i = 0; i < aiButtons.length; i++) aiButtons[i].addEventListener('click', openAiModal);
    if (aiModal) {
      buildStyleChips();
      aiClose.addEventListener('click', closeAiModal);
      aiModal.addEventListener('click', function (e) { if (e.target === aiModal) closeAiModal(); });
      aiGoBtn.addEventListener('click', aiGenerate);
      aiResultSave.addEventListener('click', async function () {
        if (!aiResultPath) return;
        const ok = await copyText(aiResultPath);
        aiResultSave.textContent = ok ? '已复制路径' : '复制失败';
        setTimeout(function () { aiResultSave.textContent = '复制文件路径'; }, 1600);
      });
      aiPromptEl.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          aiGenerate();
        }
      });
    }
    btnRetry.addEventListener('click', function () {
      fatal.hidden = true;
      loadState();
    });
    const exportButtons = $$('[data-action="export"]');
    for (let i = 0; i < exportButtons.length; i++) {
      exportButtons[i].addEventListener('click', exportPng);
    }
  }

  function onKeyDown(e) {
    const t = e.target;
    const inField = !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
    if (e.key === 'Escape') {
      if (aiModal && !aiModal.hidden) {
        e.preventDefault();
        closeAiModal();
        return;
      }
      if (active) {
        e.preventDefault();
        cancelActive();
      }
      return;
    }
    if (inField) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = (e.key || '').toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if (mod && k === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (mod && k === 's') {
      e.preventDefault();
      exportPng();
      return;
    }
    if (mod || e.altKey) return;
    if (TOOL_KEYS[k]) {
      e.preventDefault();
      setTool(TOOL_KEYS[k]);
      return;
    }
    if (k === 'c') {
      e.preventDefault();
      toggleCorrect();
      return;
    }
    if (e.key === '[') {
      setSize(prefs.size - 1);
      return;
    }
    if (e.key === ']') {
      setSize(prefs.size + 1);
    }
  }

  function bindLifecycle() {
    const onVisibility = function () {
      if (document.visibilityState === 'hidden' && stateLoaded) flushSave();
    };
    document.addEventListener('visibilitychange', onVisibility);
    subs.push(function () { document.removeEventListener('visibilitychange', onVisibility); });

    const onPageHide = function () {
      if (stateLoaded) flushSave();
    };
    window.addEventListener('pagehide', onPageHide);
    subs.push(function () { window.removeEventListener('pagehide', onPageHide); });

    const onResize = function () { resizeCanvas(); };
    window.addEventListener('resize', onResize);
    subs.push(function () { window.removeEventListener('resize', onResize); });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(function () { resizeCanvas(); });
      ro.observe(paper);
      subs.push(function () { ro.disconnect(); });
    }

    window.addEventListener('keydown', onKeyDown);
    subs.push(function () { window.removeEventListener('keydown', onKeyDown); });
  }

  function teardown() {
    for (let i = 0; i < subs.length; i++) {
      try { subs[i](); } catch (err) { /* ignore */ }
    }
    subs.length = 0;
  }

  /* ---------- boot ---------- */

  async function boot() {
    initTheme();
    bindUi();
    bindLifecycle();
    window.addEventListener('pagehide', teardown);
    resizeCanvas();
    await initWindowMode();
    await loadState();
  }

  boot();
})();
