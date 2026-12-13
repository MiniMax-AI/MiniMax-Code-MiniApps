type Patch = {
  kind: 'replace' | 'insert' | 'edit' | 'restore' | 'remove';
  bnId?: string | null;
  markdown?: string;
  position?: string;
  edits?: Array<{ bnId: string; oldText: string; newText: string }>;
  befores?: Array<{ bnId: string; markdown: string }>;
  bnIds?: string[];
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
    if (patch.kind === 'edit') {
      for (const edit of patch.edits ?? []) {
        const target = editor.document.find((block: any) => block.id === edit.bnId);
        if (!target) continue;
        const markdown = markdownOf(target);
        const count = edit.oldText ? markdown.split(edit.oldText).length - 1 : 0;
        if (count !== 1) continue;
        editor.replaceBlocks(
          [target.id],
          editor.tryParseMarkdownToBlocks(toEditor(markdown.replace(edit.oldText, edit.newText))),
        );
      }
    }
  };
  return {
    apply: (patch: Patch) => suppress(() => body(patch)),
    suppress,
    inside: () => depth > 0,
  };
}
