import { useCallback, useEffect, useRef, useState } from 'react';
import { useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { filterSuggestionItems } from '@blocknote/core';

import { createEditorBridge } from './editor-bridge';
import { onFoldChange, seedFolded } from './folding';
import { editorOptions } from './editor-options';
import { FileModal } from './file-modal';
import { AiBanner } from './diff-overlay';
import { SelectionMenu } from './selection-menu';
import { Toolbar } from './toolbar';
import { useAppearance } from './appearance';
import { useWorkspace } from './workspace';

const host: any = (window as any).miniapp ?? (window as any).mcode?.miniapp;

export function App() {
  const editor = useCreateBlockNote(editorOptions);
  const editorHost = useRef<HTMLDivElement | null>(null);
  const bridgeRef = useRef<any>(null);
  const [docPath, setDocPath] = useState('');
  const [words, setWords] = useState(0);
  const { settings, setSettings, resolvedTheme } = useAppearance();
  const [modal, setModal] = useState<'open' | 'new' | null>(null);
  const workspace = useWorkspace(host);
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

  const openPath = useCallback(async (path: string, create: boolean) => {
    const bridge = bridgeRef.current;
    if (!bridge) return false;
    try {
      const opened = await bridge.openDocument(path, create);
      setDocPath(opened.docPath);
      const mirrored = await bridge.start({ docId: opened.docId, docPath: opened.docPath });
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
  }, [count]);

  const handleOpenRequest = useCallback(async (request: any) => {
    const ok = await openPath(request.path, request.createIfMissing === true);
    await fetch('/api/doc/open-ack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: request.requestId, status: ok ? 'OPENED' : 'FAILED', docPath: request.path }),
    }).catch(() => {});
  }, [openPath]);

  useEffect(() => {
    const bridge = createEditorBridge(editor, {
      activeBlockId: cursorId,
      selection: () => {
        const text = window.getSelection?.()?.toString() ?? '';
        return { blockId: cursorId(), text: text.slice(0, 400) };
      },
      onPending: (list: any[]) => setPending(list),
      onPatched: (patch: any, ids: string[]) => {
        setBanner({ patchId: patch.patchId, count: Math.max(1, ids.length) });
        markChanged(ids);
      },
      onOpenRequest: handleOpenRequest,
    });
    bridgeRef.current = bridge;
    bridge.connect();
    onFoldChange((ids) => {
      bridge.setFolded(ids);
      void bridge.mirror();
    });

    void (async () => {
      const current = await fetch('/api/doc/current').then((response) => response.json()).catch(() => null);
      if (current?.status === 'OPEN') await openPath(current.docPath, false);
    })();

    const flush = () => {
      void bridgeRef.current?.mirror();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      if (countTimer.current) clearTimeout(countTimer.current);
      bridge.dispose();
      bridgeRef.current = null;
    };
  }, [editor, cursorId, handleOpenRequest, markChanged, openPath, countTimer]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 2400);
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
        <div className="editor-host" ref={editorHost}>
          <BlockNoteView
            editor={editor}
            theme={resolvedTheme}
            slashMenu={false}
            onChange={() => {
              bridgeRef.current?.markTyped();
              bridgeRef.current?.markEdit();
              countLater();
            }}
          >
            <SuggestionMenuController triggerCharacter="/" getItems={slashItems} />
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
          onClose={() => setModal(null)}
          onOpen={(path: string, create: boolean) => {
            setModal(null);
            void openPath(path, create);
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
      {toast ? <div className="ai-banner">{toast}</div> : null}
    </div>
  );
}
