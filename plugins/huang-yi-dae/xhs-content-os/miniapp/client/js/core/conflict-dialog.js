import { $, createEl } from './state.js';
import { closeDialog, openDialog } from './ui.js';

function splitLines(content) {
  return String(content || '').replace(/\r\n?/g, '\n').split('\n');
}

function buildLineDiff(localContent, externalContent) {
  const local = splitLines(localContent);
  const external = splitLines(externalContent);
  if (local.length > 400 || external.length > 400) return null;
  if (String(localContent).length + String(externalContent).length > 200_000) return null;
  const rows = Array.from({ length: local.length + 1 }, () => Array(external.length + 1).fill(0));
  for (let i = local.length - 1; i >= 0; i -= 1) {
    for (let j = external.length - 1; j >= 0; j -= 1) {
      rows[i][j] = local[i] === external[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    }
  }
  const result = [];
  let i = 0;
  let j = 0;
  while (i < local.length && j < external.length) {
    if (local[i] === external[j]) {
      result.push({ type: 'same', text: local[i] });
      i += 1;
      j += 1;
    } else if (rows[i + 1][j] >= rows[i][j + 1]) {
      result.push({ type: 'removed', text: local[i] });
      i += 1;
    } else {
      result.push({ type: 'added', text: external[j] });
      j += 1;
    }
  }
  while (i < local.length) result.push({ type: 'removed', text: local[i++] });
  while (j < external.length) result.push({ type: 'added', text: external[j++] });
  return result;
}

function renderDiff(container, conflict) {
  container.replaceChildren();
  const diff = buildLineDiff(conflict.localContent, conflict.externalContent || '');
  if (!diff) {
    const note = createEl('p', 'muted', '文件较大，以下展示只读预览。');
    const local = createEl('details', 'conflict-preview');
    local.appendChild(createEl('summary', '', '我的修改'));
    local.appendChild(createEl('pre', '', conflict.localContent || '（空）'));
    const external = createEl('details', 'conflict-preview');
    external.appendChild(createEl('summary', '', conflict.externalContent === null ? '磁盘文件（已不存在）' : '磁盘最新内容'));
    external.appendChild(createEl('pre', '', conflict.externalContent || '（空）'));
    container.append(note, local, external);
    return;
  }
  const list = createEl('div', 'conflict-diff');
  for (const row of diff) {
    const line = createEl('div', 'conflict-diff-line ' + row.type);
    line.appendChild(createEl('span', 'conflict-diff-mark', row.type === 'added' ? '+' : row.type === 'removed' ? '−' : ' '));
    line.appendChild(createEl('span', '', row.text || ' '));
    list.appendChild(line);
  }
  container.append(list);
}

export function askDraftConflict(conflict) {
  const dialog = $('draft-conflict-dialog');
  $('draft-conflict-target').textContent = conflict.target || '当前文件';
  $('draft-conflict-external-state').textContent = conflict.externalContent === null
    ? '磁盘文件已不存在。你可以恢复本地内容，或取消保存。'
    : '磁盘内容已在外部被修改。请确认要保留哪一份，或把本地稿另存为副本。';
  renderDiff($('draft-conflict-diff'), conflict);
  const baseline = $('draft-conflict-baseline');
  baseline.replaceChildren();
  if (typeof conflict.baselineContent === 'string' && conflict.baselineContent) {
    const details = createEl('details', 'conflict-preview');
    details.appendChild(createEl('summary', '', '查看打开时的基线内容'));
    details.appendChild(createEl('pre', '', conflict.baselineContent));
    baseline.appendChild(details);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      closeDialog(dialog);
      resolve(choice);
    };
    const actions = [
      ['draft-conflict-keep', 'keep-local'],
      ['draft-conflict-external', 'use-external'],
      ['draft-conflict-copy', 'save-copy'],
      ['draft-conflict-cancel', 'cancel'],
    ];
    for (const [id, choice] of actions) {
      $(id).onclick = () => finish(choice);
    }
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish('cancel');
    };
    dialog.onclose = () => finish('cancel');
    openDialog(dialog);
  });
}
