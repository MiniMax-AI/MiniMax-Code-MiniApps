// 轻量进度反馈：顶部全局条 + 局部检索条共用同一套状态。
// 全局条带一点延迟再出现，避免快速切换页面时闪一下；较慢时每秒更新“已 N 秒”，让用户知道仍在处理。
const active = new Map();

function findParts(id) {
  const bar = document.getElementById(id);
  if (!bar) return null;
  return { bar, fill: bar.querySelector('.progress-fill'), label: bar.querySelector('.progress-label') };
}

function applyLabel(parts, label) {
  parts.bar.setAttribute('aria-valuetext', label);
  if (parts.label) parts.label.textContent = label;
}

function elapsedLabel(entry) {
  const seconds = Math.floor((performance.now() - entry.startedAt) / 1000);
  if (seconds < 1) return entry.label;
  return entry.label + '（已 ' + seconds + ' 秒）' + (seconds >= 8 ? ' · 仍在处理，请再等等' : '');
}

export function startProgress(id, label, options = {}) {
  const parts = findParts(id);
  if (!parts) return;
  const existing = active.get(id);
  if (existing) {
    window.clearTimeout(existing.delayTimer);
    window.clearInterval(existing.timer);
  }
  const entry = { label, startedAt: performance.now(), timer: 0, delayTimer: 0, shown: false, parts };
  const show = () => {
    if (active.get(id) !== entry) return;
    entry.shown = true;
    parts.bar.hidden = false;
    parts.bar.dataset.state = 'running';
    parts.bar.setAttribute('aria-valuenow', '0');
    applyLabel(parts, label);
    entry.timer = window.setInterval(() => {
      if (active.get(id) !== entry) return;
      applyLabel(parts, elapsedLabel(entry));
    }, 1000);
  };
  active.set(id, entry);
  const delay = Number(options.delay);
  if (delay > 0) entry.delayTimer = window.setTimeout(show, delay);
  else show();
}

export function setProgress(id, label, value) {
  const entry = active.get(id);
  const parts = entry ? entry.parts : findParts(id);
  if (!parts) return;
  if (label) applyLabel(parts, label);
  if (Number.isFinite(Number(value))) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(value))));
    parts.bar.setAttribute('aria-valuenow', String(clamped));
  }
}

export function finishProgress(id) {
  const entry = active.get(id);
  const parts = entry ? entry.parts : findParts(id);
  active.delete(id);
  if (!parts) return;
  if (entry) {
    window.clearTimeout(entry.delayTimer);
    window.clearInterval(entry.timer);
  }
  if (!entry || !entry.shown) {
    // 还没显示过就结束：保持隐藏，避免闪动。
    if (!entry) return;
    parts.bar.hidden = true;
    return;
  }
  parts.bar.setAttribute('aria-valuenow', '100');
  window.clearTimeout(parts.bar.hideTimer);
  parts.bar.dataset.state = 'done';
  parts.bar.hideTimer = window.setTimeout(() => {
    parts.bar.hidden = true;
    parts.bar.dataset.state = 'idle';
  }, 200);
}

export function progressElapsedSeconds(id) {
  const entry = active.get(id);
  return entry ? Math.floor((performance.now() - entry.startedAt) / 1000) : 0;
}
