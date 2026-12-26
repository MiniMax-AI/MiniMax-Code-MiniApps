import type { BlockNoteEditor } from '@blocknote/core';

const NON_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/api\/doc\/asset(?:[?#]|$))/i;
const ASSET = /\/api\/doc\/asset\?docId=[^&)\s"']+&rel=([^)\s"']+)/g;

export function isRelativeMediaUrl(url: string): boolean {
  const trimmed = String(url ?? '').trim();
  if (!trimmed) return false;
  return !NON_RELATIVE.test(trimmed);
}

export function resolveAssetUrl(url: string, docId: string): string {
  const trimmed = String(url ?? '').trim();
  if (!docId || !isRelativeMediaUrl(trimmed)) return url;
  return '/api/doc/asset?docId=' + encodeURIComponent(docId) + '&rel=' + encodeURIComponent(trimmed);
}

export function decodeAssetUrls(markdown: string): string {
  return String(markdown).replace(ASSET, (_match, rel) => {
    try {
      return decodeURIComponent(rel);
    } catch {
      return rel;
    }
  });
}

export function createMarkdownMedia(editor: BlockNoteEditor<any, any, any>, _getDocId?: () => string) {
  const cache = new WeakMap<object, string>();

  // Keep relative media URLs untouched in both Markdown ![alt](src) and HTML <img src="...">;
  // BlockNote's resolveFileUrl resolves them at render time without mutating block.props.url.
  const toEditor = (markdown: string) => String(markdown);

  const fromEditor = (markdown: string) => decodeAssetUrls(markdown);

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
