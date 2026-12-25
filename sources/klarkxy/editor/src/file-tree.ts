export interface WorkspaceFileEntry {
  name: string;
  rel: string;
  path: string;
}

export interface FileTreeFileNode {
  kind: 'file';
  name: string;
  rel: string;
  path: string;
}

export interface FileTreeDirNode {
  kind: 'dir';
  name: string;
  rel: string;
  fileCount: number;
  children: FileTreeNode[];
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode;

export interface FilteredTreeResult {
  nodes: FileTreeNode[];
  expandedKeys: Set<string>;
}

const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:(?:\/|$)/;

function compareNames(a: string, b: string): number {
  const diff = a.localeCompare(b, 'en', { numeric: true });
  if (diff !== 0) return diff;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNodes(a: FileTreeNode, b: FileTreeNode): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return compareNames(a.name, b.name);
}

function isWindowsPath(norm: string): boolean {
  return WINDOWS_DRIVE_PATH.test(norm) || norm.startsWith('//');
}

function normalizePathForCompare(raw: string | null | undefined): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let slash = trimmed.replace(/\\/g, '/');
  const isUnc = slash.startsWith('//');
  if (isUnc) {
    slash = '//' + slash.slice(2).replace(/\/+/g, '/');
  } else {
    slash = slash.replace(/\/+/g, '/');
  }
  if (slash.length > 1 && !/^[a-zA-Z]:\/$/.test(slash) && slash !== '//') {
    slash = slash.replace(/\/+$/, '');
  }
  return slash;
}

export function sameFilePath(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const normA = normalizePathForCompare(a);
  const normB = normalizePathForCompare(b);
  if (!normA || !normB) return false;
  if (isWindowsPath(normA) || isWindowsPath(normB)) {
    return normA.toLowerCase() === normB.toLowerCase();
  }
  return normA === normB;
}

/**
 * Rewrites `activePath` from the raw `workspace` prefix to `resolvedRoot` when
 * the workspace is accessed through a symlink, junction, or subst drive
 * (e.g. macOS `/tmp/ws` -> `/private/tmp/ws` or Windows `Z:\ws` -> `H:\Code\ws`),
 * so comparisons against `/api/fs/workspace` realpath entries still match.
 */
export function resolveActivePathForRoot(
  activePath: string | null | undefined,
  workspace: string | null | undefined,
  resolvedRoot: string | null | undefined,
): string {
  const rawActive = String(activePath ?? '').trim();
  if (!rawActive) return '';
  const normWorkspace = normalizePathForCompare(workspace);
  const normRoot = normalizePathForCompare(resolvedRoot);
  if (!normWorkspace || !normRoot || sameFilePath(normWorkspace, normRoot)) {
    return rawActive;
  }

  const normActive = normalizePathForCompare(rawActive);
  const caseInsensitive = isWindowsPath(normActive) || isWindowsPath(normWorkspace);
  const cmpActive = caseInsensitive ? normActive.toLowerCase() : normActive;
  const cmpWorkspace = caseInsensitive ? normWorkspace.toLowerCase() : normWorkspace;
  const prefix = cmpWorkspace.endsWith('/') ? cmpWorkspace : cmpWorkspace + '/';

  if (!cmpActive.startsWith(prefix)) {
    return rawActive;
  }

  const suffix = normActive.slice(prefix.length);
  const rootBase = normRoot.endsWith('/') ? normRoot : normRoot + '/';
  return rootBase + suffix;
}

interface MutableDir {
  name: string;
  rel: string;
  dirs: Map<string, MutableDir>;
  files: FileTreeFileNode[];
}

function finalizeDir(dir: MutableDir): FileTreeDirNode {
  const dirChildren = Array.from(dir.dirs.values()).map(finalizeDir);
  const fileChildren = dir.files.slice();
  const children: FileTreeNode[] = [...dirChildren, ...fileChildren].sort(compareNodes);
  const fileCount = children.reduce(
    (sum, child) => sum + (child.kind === 'file' ? 1 : child.fileCount),
    0,
  );

  // Compact single-child directory chains (VS Code compactFolders):
  // only when the directory has exactly 1 child and that child is also a directory.
  if (children.length === 1 && children[0].kind === 'dir') {
    const only = children[0];
    return {
      kind: 'dir',
      name: `${dir.name}/${only.name}`,
      rel: only.rel,
      fileCount: only.fileCount,
      children: only.children,
    };
  }

  return {
    kind: 'dir',
    name: dir.name,
    rel: dir.rel,
    fileCount,
    children,
  };
}

export function buildWorkspaceTree(
  files: readonly WorkspaceFileEntry[] | null | undefined,
): FileTreeNode[] {
  if (!files || files.length === 0) return [];

  const rootDirs = new Map<string, MutableDir>();
  const rootFiles: FileTreeFileNode[] = [];

  for (const entry of files) {
    if (!entry) continue;
    const rawPath = String(entry.path ?? '');
    const windowsEntry =
      !rawPath ||
      WINDOWS_DRIVE_PATH.test(rawPath.replace(/\\/g, '/')) ||
      rawPath.startsWith('\\\\');
    const normalizedRelInput = windowsEntry
      ? String(entry.rel ?? '').replace(/\\/g, '/')
      : String(entry.rel ?? '');
    const rawRel = normalizedRelInput.replace(/^\/+|\/+$/g, '');
    const segments = rawRel
      .split('/')
      .filter((segment) => segment.length > 0 && segment !== '.');

    if (segments.length === 0) {
      const fallbackName = String(entry.name ?? '').trim();
      if (!fallbackName) continue;
      rootFiles.push({
        kind: 'file',
        name: fallbackName,
        rel: fallbackName,
        path: entry.path,
      });
      continue;
    }

    const fileName = String(entry.name ?? '').trim() || segments[segments.length - 1];
    const normalizedRel = segments.join('/');
    const fileNode: FileTreeFileNode = {
      kind: 'file',
      name: fileName,
      rel: normalizedRel,
      path: entry.path,
    };

    if (segments.length === 1) {
      rootFiles.push(fileNode);
      continue;
    }

    let currentMap = rootDirs;
    let currentDir: MutableDir | null = null;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      let next = currentMap.get(seg);
      if (!next) {
        next = {
          name: seg,
          rel: segments.slice(0, i + 1).join('/'),
          dirs: new Map(),
          files: [],
        };
        currentMap.set(seg, next);
      }
      currentDir = next;
      currentMap = next.dirs;
    }
    currentDir!.files.push(fileNode);
  }

  const dirs = Array.from(rootDirs.values()).map(finalizeDir);
  return [...dirs, ...rootFiles].sort(compareNodes);
}

export function collectDirKeys(nodes: readonly FileTreeNode[]): Set<string> {
  const keys = new Set<string>();
  const walk = (list: readonly FileTreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'dir') {
        keys.add(node.rel);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return keys;
}

export function findActiveAncestorDirs(
  nodes: readonly FileTreeNode[],
  activePath?: string | null,
): Set<string> {
  const expanded = new Set<string>();
  if (!activePath) return expanded;

  const walk = (list: readonly FileTreeNode[], ancestors: string[]): boolean => {
    for (const node of list) {
      if (node.kind === 'file') {
        if (sameFilePath(node.path, activePath)) {
          for (const dirRel of ancestors) {
            expanded.add(dirRel);
          }
          return true;
        }
        continue;
      }
      ancestors.push(node.rel);
      const found = walk(node.children, ancestors);
      ancestors.pop();
      if (found) return true;
    }
    return false;
  };
  walk(nodes, []);
  return expanded;
}

export function filterWorkspaceTree(
  nodes: readonly FileTreeNode[],
  query: string,
): FilteredTreeResult {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) {
    return { nodes: nodes.slice(), expandedKeys: new Set<string>() };
  }

  const expandedKeys = new Set<string>();

  const filterList = (list: readonly FileTreeNode[]): FileTreeNode[] => {
    const out: FileTreeNode[] = [];
    for (const node of list) {
      if (node.kind === 'file') {
        if (
          node.rel.toLowerCase().includes(q) ||
          node.name.toLowerCase().includes(q)
        ) {
          out.push(node);
        }
        continue;
      }

      const dirMatches =
        node.rel.toLowerCase().includes(q) ||
        node.name.toLowerCase().includes(q);
      if (dirMatches) {
        out.push(node);
        for (const key of collectDirKeys([node])) {
          expandedKeys.add(key);
        }
        continue;
      }

      const filteredChildren = filterList(node.children);
      if (filteredChildren.length > 0) {
        const fileCount = filteredChildren.reduce(
          (sum, child) => sum + (child.kind === 'file' ? 1 : child.fileCount),
          0,
        );
        out.push({
          ...node,
          fileCount,
          children: filteredChildren,
        });
        expandedKeys.add(node.rel);
      }
    }
    return out;
  };

  return { nodes: filterList(nodes), expandedKeys };
}

export function defaultExpandedDirs(
  nodes: readonly FileTreeNode[],
  totalFiles: number,
  activePath?: string | null,
): Set<string> {
  if (totalFiles <= 24) {
    return collectDirKeys(nodes);
  }

  const expanded = new Set<string>();
  for (const node of nodes) {
    if (node.kind === 'dir') {
      expanded.add(node.rel);
    }
  }

  for (const ancestor of findActiveAncestorDirs(nodes, activePath)) {
    expanded.add(ancestor);
  }

  return expanded;
}
