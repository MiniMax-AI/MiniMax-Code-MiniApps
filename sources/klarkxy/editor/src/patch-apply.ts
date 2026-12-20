type Patch = {
  kind: 'replace' | 'insert' | 'edit' | 'restore' | 'restore-window' | 'remove';
  bnId?: string | null;
  bnIds?: string[];
  expectInsert?: Array<{ bnId: string; markdown: string }>;
  blocks?: string[];
  expect?: string[];
  start?: number;
  count?: number;
  markdown?: string;
  position?: string;
  edits?: Array<{ bnId: string; oldText: string; newText: string }>;
  befores?: Array<{ bnId: string; markdown: string }>;
};

// Programmatic document changes (open, patch, restore) share one gate so the
// page can tell them apart from typing when it decides to persist.
export function createPatchApplier({ editor, toEditor, markdownOf }: any) {
  let depth = 0;
  const suppress = (run: () => void) => {
    depth += 1;
    try {
      run();
    } finally {
      depth -= 1;
    }
  };
  const body = (patch: Patch) => {
    if (patch.kind === 'remove') {
      const live = (patch.bnIds ?? []).filter((id) => editor.document.some((block: any) => block.id === id));
      if (live.length) editor.removeBlocks(live);
      return;
    }
    if (patch.kind === 'replace') {
      const target = editor.document.find((block: any) => block.id === patch.bnId);
      if (!target) throw new Error('BLOCK_NOT_FOUND');
      if (!String(patch.markdown ?? '').trim()) {
        editor.removeBlocks([target.id]);
        return;
      }
      editor.replaceBlocks([target.id], editor.tryParseMarkdownToBlocks(toEditor(String(patch.markdown ?? ''))));
      return;
    }
    if (patch.kind === 'insert') {
      const expected = patch.expectInsert;
      const doc = editor.document;
      const matches = (block: any, before: { bnId: string; markdown: string }) =>
        block?.id === before.bnId && markdownOf(block) === before.markdown;
      if (expected) {
        const anchor = patch.bnId;
        if (anchor ? expected.length !== 1 || !matches(doc.find((block: any) => block.id === anchor), expected[0])
          : doc.length !== expected.length || expected.some((before, i) => !matches(doc[i], before))) {
          throw new Error(anchor ? 'BLOCK_MODIFIED_BY_USER' : 'VERSION_STALE');
        }
      }
      const parsed = editor.tryParseMarkdownToBlocks(toEditor(String(patch.markdown ?? '')));
      if (!parsed.length) return;
      if (!editor.document.length) {
        editor.replaceBlocks(editor.document, parsed);
        return;
      }
      if (patch.position === 'end' || !patch.bnId) {
        editor.insertBlocks(parsed, editor.document[editor.document.length - 1].id, 'after');
        return;
      }
      editor.insertBlocks(parsed, patch.bnId, patch.position === 'before' ? 'before' : 'after');
      return;
    }
    if (patch.kind === 'restore') {
      for (const entry of patch.befores ?? []) {
        const target = editor.document.find((block: any) => block.id === entry.bnId);
        if (!target) continue;
        const parsed = editor.tryParseMarkdownToBlocks(toEditor(entry.markdown));
        editor.replaceBlocks([target.id], parsed.length ? parsed : [{ type: 'paragraph' }]);
      }
      return;
    }
    if (patch.kind === 'restore-window') {
      const start = Math.max(0, Number(patch.start ?? 0));
      const count = Math.max(0, Number(patch.count ?? 0));
      const parsed = (patch.blocks ?? []).flatMap((markdown: string) =>
        editor.tryParseMarkdownToBlocks(toEditor(String(markdown))),
      );
      const doc = editor.document;
      const current = doc.slice(start, start + count);
      const expected = patch.expect ?? [];
      if (expected.length !== count || current.some((block: any, index: number) => markdownOf(block) !== expected[index])) {
        throw new Error('WINDOW_STALE');
      }
      const targets = current.map((block: any) => block.id);
      if (targets.length) {
        if (parsed.length) editor.replaceBlocks(targets, parsed);
        else editor.removeBlocks(targets);
        return;
      }
      if (!parsed.length) return;
      const anchor = doc[start];
      if (anchor) editor.insertBlocks(parsed, anchor.id, 'before');
      else if (doc.length) editor.insertBlocks(parsed, doc[doc.length - 1].id, 'after');
      else editor.replaceBlocks(editor.document, parsed);
      return;
    }
    if (patch.kind === 'edit') {
      const groups = new Map<string, Array<{ oldText: string; newText: string }>>();
      for (const edit of patch.edits ?? []) {
        const list = groups.get(edit.bnId) ?? [];
        list.push({ oldText: edit.oldText, newText: edit.newText });
        groups.set(edit.bnId, list);
      }
      for (const [bnId, edits] of groups) {
        const target = editor.document.find((block: any) => block.id === bnId);
        if (!target) continue;
        let markdown = markdownOf(target);
        let applied = true;
        for (const edit of edits) {
          const count = edit.oldText ? markdown.split(edit.oldText).length - 1 : 0;
          if (count !== 1) {
            applied = false;
            break;
          }
          markdown = markdown.replace(edit.oldText, () => edit.newText);
        }
        if (!applied) continue;
        editor.replaceBlocks([target.id], editor.tryParseMarkdownToBlocks(toEditor(markdown)));
      }
    }
  };
  return {
    apply: (patch: Patch) => suppress(() => body(patch)),
    suppress,
    inside: () => depth > 0,
  };
}
