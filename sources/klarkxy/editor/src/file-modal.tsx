import { Fragment, useEffect, useMemo, useRef, useState } from 'react';

import {
  buildWorkspaceTree,
  collectDirKeys,
  defaultExpandedDirs,
  filterWorkspaceTree,
  findActiveAncestorDirs,
  resolveActivePathForRoot,
  sameFilePath,
  type FileTreeNode,
  type WorkspaceFileEntry,
} from './file-tree';

export interface FileModalProps {
  mode: 'open' | 'new';
  workspace: string;
  currentDocPath?: string;
  onClose: () => void;
  onOpen: (path: string, create: boolean) => void;
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className="tree-chevron"
      data-expanded={expanded ? 'true' : 'false'}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.25 2.5L7.75 6L4.25 9.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg
      className="tree-icon tree-icon-folder"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      aria-hidden="true"
    >
      {open ? (
        <path
          d="M2.25 4.25C2.25 3.56 2.81 3 3.5 3H6.2L7.45 4.5H12.5C13.19 4.5 13.75 5.06 13.75 5.75V6.75H3.95C3.38 6.75 2.88 7.14 2.74 7.7L2.25 9.7V4.25ZM2.74 7.7C2.88 7.14 3.38 6.75 3.95 6.75H13.3C14 6.75 14.5 7.42 14.31 8.1L13.45 11.35C13.3 11.9 12.8 12.25 12.23 12.25H3.25C2.56 12.25 2.04 11.61 2.2 10.94L2.74 7.7Z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M2.25 4.25C2.25 3.56 2.81 3 3.5 3H6.2L7.45 4.5H12.5C13.19 4.5 13.75 5.06 13.75 5.75V11.25C13.75 11.94 13.19 12.5 12.5 12.5H3.5C2.81 12.5 2.25 11.94 2.25 11.25V4.25Z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      className="tree-icon tree-icon-file"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4 2.25H9.25L12.5 5.5V12.5C12.5 13.19 11.94 13.75 11.25 13.75H4.75C4.06 13.75 3.5 13.19 3.5 12.5V3.5C3.5 2.81 4.06 2.25 4.75 2.25H4Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path
        d="M9.25 2.25V5.5H12.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5.75 8.5H10.25M5.75 10.75H8.75"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function renderDirLabel(name: string) {
  const parts = name.split('/');
  if (parts.length <= 1) return name;
  return parts.map((segment, index) => (
    <Fragment key={index}>
      {index > 0 ? <span className="tree-dir-sep">/</span> : null}
      <span>{segment}</span>
    </Fragment>
  ));
}

export function FileModal({
  mode,
  workspace,
  currentDocPath,
  onClose,
  onOpen,
}: FileModalProps) {
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [loading, setLoading] = useState(Boolean(workspace));
  const [root, setRoot] = useState('');
  const [filter, setFilter] = useState('');
  const [browse, setBrowse] = useState(!workspace);
  const [data, setData] = useState<any>({ dir: '', parent: null, dirs: [], files: [] });
  const [name, setName] = useState('draft.md');
  const [selectedDir, setSelectedDir] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [filterToggled, setFilterToggled] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState('');

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    setFiles([]);
    setRoot('');
    setSelectedDir('');
    setError('');
    if (!workspace) {
      setLoading(false);
      setBrowse(true);
      return;
    }
    let cancelled = false;
    setBrowse(false);
    setLoading(true);
    fetch('/api/fs/workspace?dir=' + encodeURIComponent(workspace))
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('LIST_FAILED'))))
      .then((result) => {
        if (cancelled) return;
        setRoot(result.root ?? workspace);
        setFiles(Array.isArray(result.files) ? result.files : []);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
        setError('无法读取工作区，改为手动浏览');
        setBrowse(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  const loadDir = async (target: string) => {
    const response = await fetch('/api/fs/list?dir=' + encodeURIComponent(target));
    if (!response.ok) {
      setError('无法读取该目录');
      return;
    }
    setError('');
    setData(await response.json());
  };

  useEffect(() => {
    if (browse) void loadDir('');
  }, [browse]);

  const effectiveActivePath = useMemo(
    () => resolveActivePathForRoot(currentDocPath, workspace, root),
    [currentDocPath, workspace, root],
  );
  const activePathRef = useRef(effectiveActivePath);
  activePathRef.current = effectiveActivePath;

  const tree = useMemo(() => buildWorkspaceTree(files), [files]);
  const allDirKeys = useMemo(() => collectDirKeys(tree), [tree]);
  const hasDirs = allDirKeys.size > 0;

  useEffect(() => {
    setExpandedDirs(defaultExpandedDirs(tree, files.length, activePathRef.current));
  }, [tree, files.length]);

  useEffect(() => {
    if (!effectiveActivePath) return;
    const ancestors = findActiveAncestorDirs(tree, effectiveActivePath);
    if (ancestors.size === 0) return;
    setExpandedDirs((prev) => {
      let changed = false;
      for (const key of ancestors) {
        if (!prev.has(key)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set(prev);
      for (const key of ancestors) next.add(key);
      return next;
    });
  }, [tree, effectiveActivePath]);

  const trimmedFilter = filter.trim();
  const isFiltering = trimmedFilter.length > 0;

  useEffect(() => {
    setFilterToggled(new Set());
  }, [trimmedFilter, tree]);

  const filtered = useMemo(() => filterWorkspaceTree(tree, trimmedFilter), [tree, trimmedFilter]);
  const visibleTree = isFiltering ? filtered.nodes : tree;
  const visibleDirKeys = useMemo(() => collectDirKeys(visibleTree), [visibleTree]);

  const effectiveExpanded = useMemo(() => {
    if (!isFiltering) return expandedDirs;
    const next = new Set(filtered.expandedKeys);
    for (const key of filterToggled) {
      if (next.has(key)) next.delete(key);
      else next.add(key);
    }
    return next;
  }, [isFiltering, expandedDirs, filtered.expandedKeys, filterToggled]);

  const allExpanded =
    visibleDirKeys.size > 0 &&
    Array.from(visibleDirKeys).every((key) => effectiveExpanded.has(key));

  const setDirExpanded = (rel: string, expand: boolean) => {
    if (isFiltering) {
      const defaultOpen = filtered.expandedKeys.has(rel);
      setFilterToggled((prev) => {
        const next = new Set(prev);
        if (expand === defaultOpen) next.delete(rel);
        else next.add(rel);
        return next;
      });
      return;
    }
    setExpandedDirs((prev) => {
      if (prev.has(rel) === expand) return prev;
      const next = new Set(prev);
      if (expand) next.add(rel);
      else next.delete(rel);
      return next;
    });
  };

  const toggleDirExpandOnly = (rel: string) => {
    setDirExpanded(rel, !effectiveExpanded.has(rel));
  };

  const handleDirMainClick = (rel: string) => {
    const isExpanded = effectiveExpanded.has(rel);
    if (mode !== 'new') {
      setDirExpanded(rel, !isExpanded);
      return;
    }
    if (!isExpanded) {
      setDirExpanded(rel, true);
      setSelectedDir(rel);
    } else if (selectedDir !== rel) {
      setSelectedDir(rel);
    } else {
      setDirExpanded(rel, false);
    }
  };

  const toggleAllDirs = () => {
    if (isFiltering) {
      if (allExpanded) {
        setFilterToggled(new Set(filtered.expandedKeys));
      } else {
        setFilterToggled(new Set());
      }
      return;
    }
    if (allExpanded) {
      setExpandedDirs(new Set());
    } else {
      setExpandedDirs(new Set(allDirKeys));
    }
  };

  const join = (dir: string, file: string) =>
    dir.replace(/[\\/]+$/, '') + '/' + file.replace(/^[\\/]+/, '');

  const cleanName = name.trim().replace(/^[\\/]+/, '');
  const workspaceBase = root || workspace;
  const workspaceTargetDir = selectedDir
    ? join(workspaceBase, selectedDir)
    : workspaceBase;
  const targetPath = !browse && workspaceBase
    ? join(workspaceTargetDir, cleanName)
    : data.dir
      ? join(data.dir, cleanName)
      : cleanName;
  const targetRelPath = selectedDir
    ? (cleanName ? `${selectedDir}/${cleanName}` : `${selectedDir}/`)
    : cleanName;
  const canCreate = Boolean(cleanName) && (!browse ? Boolean(workspaceBase) : Boolean(data.dir));

  const renderNodes = (nodes: readonly FileTreeNode[]) =>
    nodes.map((node) => {
      if (node.kind === 'dir') {
        const isExpanded = effectiveExpanded.has(node.rel);
        const isSelected = mode === 'new' && selectedDir === node.rel;
        return (
          <div
            className="tree-branch"
            key={`dir:${node.rel}`}
            role="treeitem"
            aria-expanded={isExpanded}
            aria-selected={mode === 'new' ? isSelected : undefined}
          >
            {mode === 'new' ? (
              <div
                className="tree-row tree-dir tree-dir-split"
                data-selected={isSelected ? 'true' : 'false'}
              >
                <button
                  type="button"
                  className="tree-chevron-btn"
                  aria-label={isExpanded ? `折叠 ${node.rel}` : `展开 ${node.rel}`}
                  title={isExpanded ? '折叠目录' : '展开目录'}
                  onClick={() => toggleDirExpandOnly(node.rel)}
                >
                  <ChevronIcon expanded={isExpanded} />
                </button>
                <button
                  type="button"
                  className="tree-dir-main"
                  title={node.rel}
                  onClick={() => handleDirMainClick(node.rel)}
                >
                  <FolderIcon open={isExpanded} />
                  <span className="tree-label">{renderDirLabel(node.name)}</span>
                  <span className="tree-count" aria-label={`${node.fileCount} 篇文稿`}>
                    {node.fileCount}
                  </span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="tree-row tree-dir"
                data-selected="false"
                title={node.rel}
                onClick={() => handleDirMainClick(node.rel)}
              >
                <ChevronIcon expanded={isExpanded} />
                <FolderIcon open={isExpanded} />
                <span className="tree-label">{renderDirLabel(node.name)}</span>
                <span className="tree-count" aria-label={`${node.fileCount} 篇文稿`}>
                  {node.fileCount}
                </span>
              </button>
            )}
            {isExpanded ? (
              <div className="tree-children" role="group">
                {renderNodes(node.children)}
              </div>
            ) : null}
          </div>
        );
      }

      const isActive = sameFilePath(node.path, effectiveActivePath);
      return (
        <button
          key={`file:${node.path}`}
          type="button"
          className="tree-row tree-file"
          role="treeitem"
          aria-current={isActive ? 'page' : undefined}
          data-active={isActive ? 'true' : 'false'}
          title={node.rel}
          onClick={() => onOpen(node.path, false)}
        >
          <span className="tree-chevron-spacer" aria-hidden="true" />
          <FileIcon />
          <span className="tree-label">{node.name}</span>
          {isActive ? <span className="tree-active-dot" aria-label="当前文稿" /> : null}
        </button>
      );
    });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <header>
          <strong>{mode === 'new' ? '新建文稿' : '打开文稿'}</strong>
          <button type="button" onClick={onClose}>关闭</button>
        </header>
        {!browse ? (
          <>
            <div className="path">工作区：{root || workspace}</div>
            <div className="filter">
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="筛选 .md 文件或目录"
              />
              {hasDirs ? (
                <button
                  type="button"
                  className="tree-toggle-all"
                  onClick={toggleAllDirs}
                  disabled={visibleDirKeys.size === 0}
                  title={allExpanded ? '折叠全部目录' : '展开全部目录'}
                >
                  {allExpanded ? '折叠' : '展开'}
                </button>
              ) : null}
            </div>
            <div className="list tree-list" role="tree" aria-label="工作区文稿">
              {loading ? (
                <div className="empty-row">正在读取工作区…</div>
              ) : files.length === 0 ? (
                <div className="empty-row">这个工作区里没有 .md 文件</div>
              ) : visibleTree.length === 0 ? (
                <div className="empty-row">没有匹配的 .md 文件</div>
              ) : (
                renderNodes(visibleTree)
              )}
            </div>
          </>
        ) : (
          <>
            <div className="path">{data.dir || '选择一个磁盘或目录'}{error ? ' · ' + error : ''}</div>
            <div className="list">
              {data.parent ? <button type="button" className="row" onClick={() => void loadDir(data.parent)}>.. 上一级</button> : null}
              {(data.dirs ?? []).map((entry: any) => (
                <button type="button" key={entry.path} className="row" onClick={() => void loadDir(entry.path)}>{'\u{1F4C1} ' + entry.name}</button>
              ))}
              {mode === 'open'
                ? (data.files ?? []).map((entry: any) => (
                    <button type="button" key={entry.path} className="row" onClick={() => onOpen(entry.path, false)}>{'\u{1F4C4} ' + entry.name}</button>
                  ))
                : null}
            </div>
          </>
        )}
        <div className="switch">
          {workspace && !browse ? <button type="button" onClick={() => setBrowse(true)}>浏览其他目录</button> : null}
          {workspace && browse ? <button type="button" onClick={() => setBrowse(false)}>返回工作区</button> : null}
        </div>
        {mode === 'new' ? (
          <footer className="modal-new-footer">
            {!browse && workspaceBase ? (
              <div className="new-target">
                <span className="new-target-label">位置</span>
                <span className="new-target-path" title={targetRelPath || '/'}>
                  {targetRelPath || '/'}
                </span>
                {selectedDir ? (
                  <button
                    type="button"
                    className="new-target-reset"
                    onClick={() => setSelectedDir('')}
                    title="重置到工作区根目录"
                  >
                    根目录
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="new-input-row">
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.isComposing && canCreate) {
                    event.preventDefault();
                    onOpen(targetPath, true);
                  }
                }}
                placeholder="文件名.md"
              />
              <button
                type="button"
                className="new-create-btn"
                onClick={() => onOpen(targetPath, true)}
                disabled={!canCreate}
              >
                创建
              </button>
            </div>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
