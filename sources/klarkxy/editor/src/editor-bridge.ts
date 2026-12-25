import { createMarkdownMedia } from './markdown-media';
import { createPatchApplier } from './patch-apply';

type Patch = {
  patchId: string;
  docId?: string;
  expectInsert?: Array<{ bnId: string; markdown: string }>;
  kind: 'replace' | 'insert' | 'edit' | 'restore' | 'restore-window' | 'remove';
  bnId?: string | null;
  bnIds?: string[];
  blocks?: string[];
  expect?: string[];
  start?: number;
  count?: number;
  markdown?: string;
  before?: string | null;
  position?: string;
  edits?: Array<{ bnId: string; oldText: string; newText: string }>;
  befores?: Array<{ bnId: string; markdown: string }>;
};

export function createEditorBridge(editor: any, options: any) {
  let docId = '';
  let docPath = '';
  let activeWorkspace = '';
  let connectedWorkspace: string | null = null;
  let edited = false;
  let editSeq = 0;
  let openReqSeq = 0;
  const markDirty = () => {
    edited = true;
    editSeq += 1;
  };
  let composing = false;
  let foldedIds: string[] | null = null;
  let mirrorTimer: any = null;
  let heartbeat: any = null;
  let source: EventSource | null = null;
  const lastTypedAt = new Map<string, number>();
  const pending = new Map<string, Patch>();
  const shortIds = new Map<string, string>();
  const media = createMarkdownMedia(editor, () => docId);
  const toEditor = media.toEditor;
  const markdownOf = media.markdownOf;

  const setDocIdentity = (nextId: string, nextPath: string) => {
    docId = nextId;
    docPath = nextPath;
    options.onDocIdChange?.(docId);
  };

  const post = async (url: string, body: any) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(url + ' ' + response.status);
    return response.json();
  };

  const blocks = () =>
    editor.document.map((block: any) => ({
      bnId: block.id,
      type: block.type,
      level: block.type === 'heading' ? Number(block.props?.level ?? 1) : 0,
      markdown: markdownOf(block),
    }));
  const ids = () => editor.document.map((block: any) => block.id);

  const ack = async (patchId: string, status: string, extra: any = {}) => {
    try {
      await post('/api/doc/patch-ack', {
        patchId,
        status,
        workspaceDir: activeWorkspace || undefined,
        ...extra,
      });
    } catch {
      // the owning turn is gone
    }
  };

  const defer = (patch: Patch) => {
    if (composing) return true;
    const targets = patch.bnIds?.length ? patch.bnIds : patch.bnId ? [patch.bnId] : [];
    if (!targets.length) return false;
    const active = editor.getTextCursorPosition?.()?.block?.id;
    if (active && targets.includes(active)) return true;
    return targets.some((id) => Date.now() - (lastTypedAt.get(id) ?? 0) < 1200);
  };

  const applier = createPatchApplier({ editor, toEditor, markdownOf });
  const applyNow = (patch: Patch) => applier.apply(patch);
  const apply = async (patch: Patch) => {
    if (patch.kind === 'insert' && patch.docId && patch.docId !== docId) throw new Error('VERSION_STALE');
    const beforeBlocks = blocks();
    const before = new Set(ids());
    applyNow(patch);
    const newBlockIds = ids().filter((id: string) => !before.has(id));
    await ack(patch.patchId, 'APPLIED', { blocks: blocks(), beforeBlocks, newBlockIds });
    markDirty();
    schedule();
    options.onPatched?.(patch, newBlockIds);
  };

  const handlePatch = async (patch: Patch) => {
    if (defer(patch)) {
      pending.set(patch.patchId, patch);
      options.onPending?.(Array.from(pending.values()));
      await ack(patch.patchId, 'APPLIED_DEFERRED');
      return;
    }
    try {
      await apply(patch);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      await ack(patch.patchId, patch.kind === 'insert' &&
        (message === 'VERSION_STALE' || message === 'BLOCK_MODIFIED_BY_USER') ? message : 'REJECTED');
    }
  };

  const mirror = async () => {
    if (!docId) return null;
    const dirty = edited;
    const seq = editSeq;
    const payload: any = {
      clientId: 'page',
      docId,
      workspaceDir: activeWorkspace || undefined,
      edited: dirty,
      activeBlockId: options.activeBlockId?.() ?? null,
      isComposing: composing,
      selection: options.selection?.() ?? { blockId: null, text: '' },
      blocks: blocks(),
      documentMarkdown: dirty ? media.documentMarkdown() : '',
    };
    if (foldedIds) payload.foldedBnIds = foldedIds;
    try {
      const result = await post('/api/doc/mirror', payload);
      if (result?.ok !== true) {
        options.onMirrorError?.(result?.error ?? 'MIRROR_FAILED');
        return result;
      }
      for (const block of result.blocks ?? []) shortIds.set(block.bnId, block.shortId);
      options.onMirrored?.(result);
      if (dirty && seq === editSeq) edited = false;
      return result;
    } catch {
      return null;
    }
  };

  const schedule = () => {
    if (mirrorTimer) clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(() => {
      mirrorTimer = null;
      void mirror();
    }, 150);
  };

  let connected = false;
  const connect = (workspaceDir?: string) => {
    if (workspaceDir !== undefined) {
      const next = String(workspaceDir ?? '').trim();
      if (next !== activeWorkspace) openReqSeq += 1;
      activeWorkspace = next;
    }
    if (connected && connectedWorkspace === activeWorkspace) return;
    if (source) {
      source.close();
      source = null;
    }
    connected = true;
    connectedWorkspace = activeWorkspace;
    const eventsUrl = activeWorkspace
      ? '/api/events?workspaceDir=' + encodeURIComponent(activeWorkspace)
      : '/api/events';
    source = new EventSource(eventsUrl);
    source.addEventListener('patch', (event: any) => {
      void handlePatch(JSON.parse(event.data).patch);
    });
    source.addEventListener('doc-open', (event: any) => {
      void options.onOpenRequest?.(JSON.parse(event.data).request);
    });
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = setInterval(() => {
      void mirror();
    }, 10000);
  };

  const setWorkspace = (workspaceDir: string) => {
    const next = String(workspaceDir ?? '').trim();
    if (next === activeWorkspace && connected && connectedWorkspace === next) return;
    if (next !== activeWorkspace) openReqSeq += 1;
    activeWorkspace = next;
    if (connected) {
      connect(activeWorkspace);
    }
  };

  const start = (doc: { docId: string; docPath: string }) => {
    setDocIdentity(doc.docId, doc.docPath);
    edited = false;
    connect();
    return mirror();
  };

  const openDocument = async (filePath: string, createIfMissing = false, workspaceDir?: string) => {
    const reqSeq = ++openReqSeq;
    const effectiveWorkspace = String(workspaceDir || activeWorkspace || '').trim();
    const response = await post('/api/doc/open', {
      path: filePath,
      createIfMissing,
      workspaceDir: effectiveWorkspace || undefined,
    });
    if (reqSeq !== openReqSeq) return null;
    if (response.status !== 'OPENED') throw new Error(response.status);
    // Update docId synchronously BEFORE editor.replaceBlocks so BlockNote's resolveFileUrl reads the new docId.
    setDocIdentity(response.docId, response.docPath);
    foldedIds = null;
    pending.clear();
    options.onPending?.([]);
    edited = false;
    const parsed = editor.tryParseMarkdownToBlocks(toEditor(response.body ?? ''));
    applier.suppress(() => {
      editor.replaceBlocks(editor.document, parsed.length ? parsed : [{ type: 'paragraph' }]);
    });
    return response;
  };

  const clearDocument = () => {
    openReqSeq += 1;
    if (mirrorTimer) {
      clearTimeout(mirrorTimer);
      mirrorTimer = null;
    }
    setDocIdentity('', '');
    foldedIds = null;
    pending.clear();
    shortIds.clear();
    edited = false;
    options.onPending?.([]);
    applier.suppress(() => {
      editor.replaceBlocks(editor.document, [{ type: 'paragraph' }]);
    });
  };

  const applyPending = async (patchId: string) => {
    const patch = pending.get(patchId);
    if (!patch) return;
    pending.delete(patchId);
    options.onPending?.(Array.from(pending.values()));
    try {
      await apply(patch);
    } catch {
      await ack(patchId, 'REJECTED');
    }
  };

  const dismiss = (patchId: string) => {
    pending.delete(patchId);
    options.onPending?.(Array.from(pending.values()));
    void ack(patchId, 'DISMISSED');
  };

  const dispose = () => {
    if (mirrorTimer) clearTimeout(mirrorTimer);
    if (heartbeat) clearInterval(heartbeat);
    mirrorTimer = null;
    heartbeat = null;
    connected = false;
    connectedWorkspace = null;
    source?.close();
    source = null;
  };

  return {
    connect,
    setWorkspace,
    start,
    dispose,
    schedule,
    mirror,
    openDocument,
    clearDocument,
    applyPending,
    dismiss,
    markdownOf,
    setComposing: (value: boolean) => {
      composing = value;
    },
    setFolded: (ids: string[]) => {
      foldedIds = ids;
    },
    markEdit: () => {
      if (applier.inside()) return;
      markDirty();
      schedule();
    },
    markTyped: () => {
      const block = editor.getTextCursorPosition?.()?.block;
      if (block) lastTypedAt.set(block.id, Date.now());
    },
    shortIdOf: (bnId: string) => shortIds.get(bnId) ?? bnId,
    async undo(patchId: string) {
      await post('/api/doc/undo-patch', {
        patchId,
        workspaceDir: activeWorkspace || undefined,
      }).catch(() => {});
    },
    get docId() {
      return docId;
    },
    get docPath() {
      return docPath;
    },
    get workspaceDir() {
      return activeWorkspace;
    },
  };
}
