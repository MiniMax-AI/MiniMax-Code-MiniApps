// Directory traversal. Symbolic links are recorded and never followed, `.git` is not entered, and
// every path the walker opens stays under the scan root.

import path from 'node:path';

import { compareStrings } from './text.mjs';

/**
 * @param {object} options
 * @param {string} options.root absolute real path of the scan root
 * @param {object} options.io
 * @param {object} options.limits
 * @returns {{ files: object[], skipped: object[], truncated: boolean }}
 */
export function collectDirectory({ root, io, limits }) {
  const files = [];
  const skipped = [];
  let visited = 0;
  let truncated = false;
  const queue = [{ absolute: root, relative: '' }];
  let cursor = 0;

  while (cursor < queue.length && !truncated) {
    const directory = queue[cursor];
    cursor += 1;
    let names;
    try {
      names = io.readdirSync(directory.absolute);
    } catch {
      skipped.push({
        file: directory.relative,
        reason: 'unreadable',
        detail: '目录读不出来，已跳过。',
      });
      continue;
    }
    names.sort(compareStrings);
    for (const name of names) {
      if (truncated) break;
      visited += 1;
      if (visited > limits.maxEntries) {
        truncated = true;
        skipped.push({
          file: directory.relative,
          reason: 'limit-entries',
          detail: `条目数超过上限 ${limits.maxEntries}，其余内容没有读取。`,
        });
        break;
      }
      const absolute = path.join(directory.absolute, name);
      const relativePath = directory.relative ? `${directory.relative}/${name}` : name;
      let info;
      try {
        info = io.lstatSync(absolute);
      } catch {
        skipped.push({ file: relativePath, reason: 'unreadable', detail: '文件状态读不出来，已跳过。' });
        continue;
      }
      if (info.isSymbolicLink()) {
        let target = '';
        try {
          target = io.readlinkSync(absolute);
        } catch {
          target = '';
        }
        files.push({ relativePath, kind: 'symlink', target });
        continue;
      }
      if (info.isDirectory()) {
        if (name === '.git') {
          skipped.push({ file: relativePath, reason: 'ignored-directory', detail: '版本控制目录，没有扫描。' });
          continue;
        }
        queue.push({ absolute, relative: relativePath });
        continue;
      }
      if (!info.isFile()) {
        skipped.push({ file: relativePath, reason: 'special-file', detail: '不是普通文件（设备、管道或套接字），已跳过。' });
        continue;
      }
      files.push({ relativePath, kind: 'file', size: Number(info.size) });
    }
  }

  files.sort((a, b) => compareStrings(a.relativePath, b.relativePath));
  skipped.sort((a, b) => compareStrings(a.file, b.file) || compareStrings(a.reason, b.reason));
  return { files, skipped, truncated };
}
