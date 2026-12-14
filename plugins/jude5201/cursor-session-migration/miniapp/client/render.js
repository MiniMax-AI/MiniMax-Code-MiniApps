export function formatTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function statusLabel(status) {
  switch (status) {
    case 'new':
      return '新的';
    case 'already-imported':
      return '已导入';
    case 'empty':
      return '无消息';
    case 'duplicate':
      return '同名重复';
    case 'ready':
      return '待迁入';
    case 'running':
      return '写入中';
    case 'imported':
      return '已迁入';
    case 'incompatible':
      return '不可迁入';
    case 'failed':
      return '失败';
    case 'completed':
      return '完成';
    case 'completed-with-errors':
      return '完成（有失败项）';
    case 'undone':
      return '已撤销';
    default:
      return status || '—';
  }
}

export function statusClass(status) {
  switch (status) {
    case 'new':
    case 'ready':
      return 'new';
    case 'imported':
    case 'completed':
      return 'new';
    case 'failed':
    case 'incompatible':
      return 'fail';
    case 'empty':
    case 'duplicate':
    case 'completed-with-errors':
      return 'warn';
    default:
      return 'done';
  }
}

export function badge(status) {
  const span = document.createElement('span');
  span.className = 'badge ' + statusClass(status);
  span.textContent = statusLabel(status);
  return span;
}

export function cell(text, className) {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text;
  return td;
}
