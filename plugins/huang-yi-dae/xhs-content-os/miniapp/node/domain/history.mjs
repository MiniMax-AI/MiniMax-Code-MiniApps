import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';
import { xhsOsPaths } from '../lib/xhs-os-store.mjs';

// 灵感版本快照放在 <项目根>/.xhs-os/history/ideas/<灵感 ID>/v<版本号>.json，
// 与 10_Items 里的业务原件分开。快照只在保存新版本之前写入。

function ideaHistoryDir(workspaceRoot, ideaId) {
  return join(xhsOsPaths(workspaceRoot).historyDir, 'ideas', ideaId);
}

export async function writeIdeaVersionSnapshot(workspaceRoot, snapshot) {
  const directory = ideaHistoryDir(workspaceRoot, snapshot.idea_id);
  await mkdir(directory, { recursive: true });
  await writeTextAtomic(join(directory, `v${snapshot.version}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
}

export async function readIdeaHistory(workspaceRoot, ideaId) {
  const directory = ideaHistoryDir(workspaceRoot, ideaId);
  let entries;
  try {
    entries = await readdir(directory);
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  const versions = [];
  for (const name of entries.filter((entry) => /^v\d+\.json$/.test(entry)).sort()) {
    const snapshot = await readJsonFile(join(directory, name), null);
    if (snapshot && typeof snapshot === 'object') versions.push(snapshot);
  }
  return versions.sort((left, right) => Number(right.version) - Number(left.version));
}
