import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  useCreateBlockNote,
  SuggestionMenuController,
  LinkToolbarController,
  getDefaultReactSlashMenuItems,
} from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { filterSuggestionItems } from '@blocknote/core';

import { createEditorBridge } from './editor-bridge';
import { onFoldChange, seedFolded } from './folding';
import { createEditorOptions } from './editor-options';
import { FileModal } from './file-modal';
import { AiBanner } from './diff-overlay';
import { SelectionMenu } from './selection-menu';
import { Toolbar } from './toolbar';
import { useAppearance } from './appearance';
import { useWorkspace } from './workspace';
import { classifyLink, findHeadingBlockId } from './links';
import { createCustomLinkToolbar } from './link-toolbar';

const host: any = (window as any).miniapp ?? (window as any).mcode?.miniapp;

export function App() {
  const docIdRef = useRef('');
  const docPathRef = useRef('');
  const linkNavRef = useRef<(rawUrl: string) => Promise<void>>(async () => {});
  const editorHost = useRef<HTMLDivElement | null>(null);
  const bridgeRef = useRef<any>(null);
  const editor = useCreateBlockNote(
    createEditorOptions(
      () => docIdRef.current || bridgeRef.current?.docId || '',
      (event: MouseEvent) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
        if (!anchor) return false;
        event.preventDefault();
        if (event.metaKey || event.ctrlKey) {
          event.stopPropagation();
          const rawHref = anchor.getAttribute('href') ?? '';
          void linkNavRef.current(rawHref);
          return true;
        }
        // Returning false suppresses BlockNote's default window.open while letting
        // ProseMirror place the cursor inside the link so CustomLinkToolbar appears.
        return false;
      },
    ),
  );
  const [docPath, setDocPath] = useState('');
  docPathRef.current = docPath;
  const [words, setWords] = useState(0);
  const { settings, setSettings, resolvedTheme } = useAppearance();
  const [modal, setModal] = useState<'open' | 'new' | null>(null);
  const { ready: workspaceReady, workspace, permissionDenied } = useWorkspace(host);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const [dismissedPermNotice, setDismissedPermNotice] = useState(false);
  const [menu, setMenu] = useState<any>(null);
  const [pending, setPending] = useState<any[]>([]);
  const [banner, setBanner] = useState<any>(null);
  const [toast, setToast] = useState('');

  const count = useCallback(() => {
    const view = (editor as any).prosemirrorView;
    const text = view ? view.state.doc.textBetween(0, view.state.doc.content.size, '\n') : '';
    setWords(text.replace(/\s+/g, '').length);
  }, [editor]);

  const countTimer = useRef<any>(null);
  const countLater = useCallback(() => {
    if (countTimer.current) clearTimeout(countTimer.current);
    countTimer.current = setTimeout(() => count(), 250);
  }, [count]);

  const cursorId = useCallback(() => {
    try {
      return editor.getTextCursorPosition()?.block?.id ?? null;
    } catch {
      return null;
    }
  }, [editor]);

  const markChanged = useCallback((ids: string[]) => {
    const root = editorHost.current;
    if (!root) return;
    for (const id of ids) {
      const node = root.querySelector('[data-id="' + CSS.escape(id) + '"]');
      const outer = node?.closest('.bn-block-outer');
      outer?.setAttribute('data-ai-changed', 'true');
    }
  }, []);

  const scrollToHeading = useCallback(
    (hash: string) => {
      const blockId = findHeadingBlockId(editor.document, hash);
      if (!blockId) {
        setToast('未找到对应标题：#' + hash);
        return false;
      }
      const root = editorHost.current;
      const node = root?.querySelector('[data-id="' + CSS.escape(blockId) + '"]');
      const target = (node?.closest('.bn-block-outer') ?? node) as HTMLElement | null;
      if (!target) {
        setToast('未找到对应标题：#' + hash);
        return false;
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return true;
    },
    [editor],
  );

  const clearView = useCallback(() => {
    bridgeRef.current?.clearDocument();
    setDocPath('');
    docPathRef.current = '';
    setBanner(null);
    seedFolded([]);
    count();
  }, [count]);

  const openPath = useCallback(
    async (path: string, create: boolean, workspaceDir?: string) => {
      const bridge = bridgeRef.current;
      if (!bridge) return false;
      const effectiveWorkspace = workspaceDir !== undefined ? workspaceDir : workspaceRef.current;
      try {
        const opened = await bridge.openDocument(path, create, effectiveWorkspace || undefined);
        if (!opened) return false;
        setDocPath(opened.docPath);
        docPathRef.current = opened.docPath;
        const mirrored = await bridge.start({
          docId: opened.docId,
          docPath: opened.docPath,
        });
        const folded = (mirrored?.blocks ?? [])
          .filter((block: any) => block.folded)
          .map((block: any) => block.bnId);
        seedFolded(folded);
        bridge.setFolded(folded);
        count();
        return true;
      } catch (error) {
        setToast('打开失败：' + String(error));
        return false;
      }
    },
    [count],
  );

  const handleLinkNavigation = useCallback(
    async (rawUrl: string) => {
      const target = classifyLink(
        rawUrl,
        docPathRef.current || bridgeRef.current?.docPath || '',
        workspaceRef.current,
        window.location.origin,
      );
      if (target.kind === 'ignore') return;
      if (target.kind === 'external') {
        window.open(target.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (target.kind === 'anchor') {
        scrollToHeading(target.hash);
        return;
      }
      if (target.kind === 'markdown') {
        const ok = await openPath(target.path, false, workspaceRef.current);
        if (ok && target.hash) {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              scrollToHeading(target.hash);
            });
          });
        }
        return;
      }
      if (target.kind === 'local-file') {
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(target.path);
            setToast('非 Markdown 文件暂不支持在编辑器中打开（已复制路径）');
            return;
          }
        } catch {
          // Clipboard write unavailable or denied; fall back to filename toast
        }
        setToast('暂不支持打开非 Markdown 文件：' + target.displayName);
        return;
      }
      setToast('暂不支持打开此链接');
    },
    [openPath, scrollToHeading],
  );

  linkNavRef.current = handleLinkNavigation;
  const CustomLinkToolbar = useMemo(
    () => createCustomLinkToolbar((url: string) => void linkNavRef.current(url)),
    [],
  );

  const handleOpenRequest = useCallback(
    async (request: any) => {
      const reqWorkspace = request.workspaceDir || workspaceRef.current || undefined;
      const ok = await openPath(request.path, request.createIfMissing === true, reqWorkspace);
      await fetch('/api/doc/open-ack', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: request.requestId,
          status: ok ? 'OPENED' : 'FAILED',
          docPath: request.path,
          workspaceDir: reqWorkspace,
        }),
      }).catch(() => {});
    },
    [openPath],
  );

  useEffect(() => {
    const bridge = createEditorBridge(editor, {
      activeBlockId: cursorId,
      selection: () => {
        const text = window.getSelection?.()?.toString() ?? '';
        return { blockId: cursorId(), text: text.slice(0, 400) };
      },
      onDocIdChange: (id: string) => {
        docIdRef.current = id;
      },
      onPending: (list: any[]) => setPending(list),
      onMirrorError: () => setToast('当前文档与工作区状态不同步，请重新打开文档'),
      onPatched: (patch: any, ids: string[]) => {
        setBanner({ patchId: patch.patchId, count: Math.max(1, ids.length) });
        markChanged(ids);
      },
      onOpenRequest: handleOpenRequest,
    });
    bridgeRef.current = bridge;
    onFoldChange((ids) => {
      bridge.setFolded(ids);
      void bridge.mirror();
    });

    const flush = () => {
      void bridgeRef.current?.mirror();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      if (countTimer.current) clearTimeout(countTimer.current);
      bridge.dispose();
      bridgeRef.current = null;
    };
  }, [editor, cursorId, handleOpenRequest, markChanged]);

  useEffect(() => {
    if (!workspaceReady) return;
    const bridge = bridgeRef.current;
    if (!bridge) return;

    let cancelled = false;
    bridge.connect(workspace);

    void (async () => {
      const url = workspace
        ? '/api/doc/current?workspaceDir=' + encodeURIComponent(workspace)
        : '/api/doc/current';
      const current = await fetch(url)
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null);
      if (cancelled) return;

      if (
        (current?.status === 'OPEN' || current?.status === 'RECENT' || current?.status === 'AUTO') &&
        current?.docPath
      ) {
        setModal(null);
        const ok = await openPath(current.docPath, false, workspace);
        if (cancelled || ok) return;
      }

      if (cancelled) return;
      clearView();
      if (workspace) setModal('open');
    })();

    return () => {
      cancelled = true;
    };
  }, [workspaceReady, workspace, openPath, clearView]);

  useEffect(() => {
    if (!permissionDenied) setDismissedPermNotice(false);
  }, [permissionDenied]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  const slashItems = async (query: string) => {
    const items = getDefaultReactSlashMenuItems(editor).filter(
      (item: any) => !/toggle/i.test(String(item.title) + ' ' + (item.aliases ?? []).join(' ')),
    );
    return filterSuggestionItems(items, query);
  };

  const sendQuote = async (text: string) => {
    const block = cursorId();
    const shortId = block ? bridgeRef.current?.shortIdOf(block) ?? block : '?';
    const quote =
      '> [文档: ' + (bridgeRef.current?.docPath ?? '') + ' | 块: ' + shortId + ']\n> ' +
      text.split('\n').join('\n> ') + '\n\n';
    try {
      if (host?.host?.composer?.append) await host.host.composer.append(quote);
      else if (host?.message?.append) await host.message.append(quote);
      else await navigator.clipboard.writeText(quote);
      setToast('已加入对话输入框');
    } catch {
      setToast('加入失败，可以手动复制引文');
    }
  };

  const handleEditorClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href') ?? '';
    // Always prevent browser navigation on anchors inside the editor so relative links
    // never resolve to http://127.0.0.1:<port>/... or navigate the Mini App page.
    event.preventDefault();
    const isNonEditable = Boolean(anchor.closest('[contenteditable="false"]'));
    const isEditableBlockNoteLink =
      anchor.getAttribute('data-inline-content-type') === 'link' && !isNonEditable;
    // Editable BlockNote links are handled by links.onClick in createEditorOptions
    // (avoiding double-firing on Ctrl/Cmd+click while still handling non-editable anchors).
    if (isEditableBlockNoteLink) return;
    if (event.metaKey || event.ctrlKey || isNonEditable) {
      event.stopPropagation();
      void linkNavRef.current(rawHref);
    }
  }, []);

  const handleEditorAuxClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 1) return;
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href') ?? '';
    event.preventDefault();
    event.stopPropagation();
    void linkNavRef.current(rawHref);
  }, []);

  const name = docPath ? docPath.split(/[\\/]/).filter(Boolean).pop() : '';

  return (
    <div className="editor-shell">
      <Toolbar
        name={name}
        words={words}
        appearance={settings}
        onAppearance={setSettings}
        onOpen={() => setModal('open')}
        onNew={() => setModal('new')}
      />
      <div
        className="canvas"
        onCompositionStart={() => bridgeRef.current?.setComposing(true)}
        onCompositionEnd={() => bridgeRef.current?.setComposing(false)}
        onContextMenu={(event) => {
          const text = window.getSelection?.()?.toString().trim() ?? '';
          if (!text) return;
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, text });
        }}
      >
        <div
          className="editor-host"
          ref={editorHost}
          onClick={handleEditorClick}
          onAuxClick={handleEditorAuxClick}
        >
          <BlockNoteView
            editor={editor}
            theme={resolvedTheme}
            slashMenu={false}
            linkToolbar={false}
            onChange={() => {
              bridgeRef.current?.markTyped();
              bridgeRef.current?.markEdit();
              countLater();
            }}
          >
            <SuggestionMenuController triggerCharacter="/" getItems={slashItems} />
            <LinkToolbarController linkToolbar={CustomLinkToolbar} />
          </BlockNoteView>
        </div>
      </div>
      {pending.length ? (
        <div className="pending-bar">
          <span className="count">AI 有 {pending.length} 处改动在等你</span>
          {pending.map((patch) => (
            <span key={patch.patchId} className="pending-item">
              <button onClick={() => void bridgeRef.current?.applyPending(patch.patchId)}>应用</button>
              <button onClick={() => bridgeRef.current?.dismiss(patch.patchId)}>忽略</button>
            </span>
          ))}
        </div>
      ) : null}
      {banner ? (
        <AiBanner
          patchId={banner.patchId}
          count={banner.count}
          onUndo={async (patchId: string) => {
            await bridgeRef.current?.undo(patchId);
            setBanner(null);
          }}
          onClose={() => setBanner(null)}
        />
      ) : null}
      {modal ? (
        <FileModal
          mode={modal}
          workspace={workspace}
          currentDocPath={docPath}
          onClose={() => setModal(null)}
          onOpen={(path: string, create: boolean) => {
            setModal(null);
            void openPath(path, create, workspace);
          }}
        />
      ) : null}
      <SelectionMenu
        menu={menu}
        onPick={(text: string) => {
          setMenu(null);
          void sendQuote(text);
        }}
        onClose={() => setMenu(null)}
      />
      {permissionDenied && !dismissedPermNotice ? (
        <div className="ai-banner">
          <span>会话读取权限已关闭，无法自动同步当前工作区；可在插件设置中重新开启以恢复多工作区隔离。</span>
          <button onClick={() => setDismissedPermNotice(true)}>知道了</button>
        </div>
      ) : null}
      {toast ? <div className="ai-banner">{toast}</div> : null}
    </div>
  );
}
