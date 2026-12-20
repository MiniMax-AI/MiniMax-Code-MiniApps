// @ts-check

import path from 'node:path';
import fs from 'node:fs/promises';

export class BoundaryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = 403;
  }
}

/**
 * 只有一个根：人绑的工作空间。空间站自己的记录就放在这个工作空间里的 `.空间站/`，
 * 所以「事情全在一处」—— 面板看不到第二个路径，Bunny 也只需要记住一个目录。
 */
export const STATION_DATA_DIR = '.空间站';

export function workspaceDataRoot(workspace) {
  return path.join(path.resolve(workspace), STATION_DATA_DIR);
}

export function isInside(root, target) {
  if (!root) return false;
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

export async function assertInsideRealpath(root, target) {
  const r = path.resolve(root);
  const t = path.resolve(target);
  if (!isInside(r, t)) throw new BoundaryError('FORBIDDEN', '目标路径越出空间站记录区');
  const realRoot = await fs.realpath(r).catch(() => r);
  const rel = path.relative(r, t);
  if (!rel) return t;
  let current = r;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch {
      break;
    }
    if (stat.isSymbolicLink()) {
      const real = await fs.realpath(current).catch(() => current);
      if (!isInside(realRoot, real)) {
        throw new BoundaryError('FORBIDDEN', '目标路径经符号链接越出空间站记录区');
      }
    }
  }
  return t;
}

/**
 * 记录区骨架。60_指令（人交办 / Bunny 回执）与 90_草稿箱/bunny（Bunny 记账兜底投递箱）。
 * 只增目录不删既有文件：记录区本体是用户资产。
 */
export const FACT_ROOT_LAYOUT = [
  '00_入口',
  '00_入口/船舱',
  '10_事实',
  '20_行动项',
  '30_复盘',
  '40_产物',
  '40_产物/素材',
  '50_审计',
  '60_指令',
  '90_草稿箱',
  '90_草稿箱/bunny',
];

export async function ensureFactRoot(factRoot) {
  for (const dir of FACT_ROOT_LAYOUT) {
    await fs.mkdir(path.join(factRoot, dir), { recursive: true });
  }
  for (const file of [factRootPaths(factRoot).insightsFile, factRootPaths(factRoot).artifactIndexFile]) {
    const handle = await fs.open(file, 'a');
    await handle.close();
  }
  return factRoot;
}

export function factRootPaths(factRoot) {
  return {
    declaration: path.join(factRoot, '00_入口', '事实根声明.json'),
    factsDir: path.join(factRoot, '10_事实'),
    actionsDir: path.join(factRoot, '20_行动项'),
    reviewsDir: path.join(factRoot, '30_复盘'),
    auditFile: path.join(factRoot, '50_审计', '审计.jsonl'),
    dockFile: path.join(factRoot, '00_入口', 'space.json'),
    podsDir: path.join(factRoot, '00_入口', '船舱'),
    groupsFile: path.join(factRoot, '00_入口', '分组配置.json'),
    mappingFile: path.join(factRoot, '00_入口', '事项映射.json'),
    insightsFile: path.join(factRoot, '30_复盘', '启示.jsonl'),
    artifactsDir: path.join(factRoot, '40_产物'),
    artifactIndexFile: path.join(factRoot, '40_产物', '产物索引.jsonl'),
    materialDir: path.join(factRoot, '40_产物', '素材'),
    directivesDir: path.join(factRoot, '60_指令'),
    directivesFile: path.join(factRoot, '60_指令', '指令.jsonl'),
    receiptsFile: path.join(factRoot, '60_指令', '回执.jsonl'),
    draftsDir: path.join(factRoot, '90_草稿箱'),
    bunnyInboxDir: path.join(factRoot, '90_草稿箱', 'bunny'),
  };
}

/** 工作空间只读白名单：仅允许读取对接描述与台账文件。 */
export function stationReadAllowed(stationRoot, target) {
  if (!stationRoot) return false;
  if (!isInside(stationRoot, target)) return false;
  const base = path.basename(target);
  return base === 'space.json' || /台账/.test(base);
}
