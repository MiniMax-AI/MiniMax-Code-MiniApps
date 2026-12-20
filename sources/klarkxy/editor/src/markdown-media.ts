import type { BlockNoteEditor } from '@blocknote/core';

const IMAGE = /(!\[[^\]]*\]\()([^)\s]+)(\))/g;
const ASSET = /\/api\/doc\/asset\?docId=[^&)]+&rel=([^)]+)/g;

export function createMarkdownMedia(editor: BlockNoteEditor<any, any, any>, getDocId: () => string) {
  const cache = new WeakMap<object, string>();

  const toEditor = (markdown: string) =>
    String(markdown).replace(IMAGE, (match, head, target, tail) => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) return match;
      return head + '/api/doc/asset?docId=' + encodeURIComponent(getDocId()) + '&rel=' + encodeURIComponent(target) + tail;
    });

  const fromEditor = (markdown: string) =>
    String(markdown).replace(ASSET, (_match, rel) => decodeURIComponent(rel));

  const markdownOf = (block: any) => {
    const cached = cache.get(block);
    if (cached !== undefined) return cached;
    const markdown = fromEditor(editor.blocksToMarkdownLossy([block]));
    cache.set(block, markdown);
    return markdown;
  };

  const documentMarkdown = () => fromEditor(editor.blocksToMarkdownLossy(editor.document));

  return { toEditor, fromEditor, markdownOf, documentMarkdown };
}
