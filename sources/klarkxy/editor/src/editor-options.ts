import { zh } from '@blocknote/core/locales';

import { foldExtension } from './folding';
import { resolveAssetUrl } from './markdown-media';

export const editorOptions = {
  extensions: [foldExtension],
  dictionary: zh,
  placeholders: {
    default: '开始写，或按 / 插入块',
    heading: '标题',
    bulletListItem: '列表',
    numberedListItem: '列表',
    checkListItem: '待办',
    quote: '引用',
    codeBlock: '代码',
  },
};

export function createEditorOptions(
  getDocId: () => string,
  onLinkClick?: (event: MouseEvent, editor: any) => boolean | void,
) {
  return {
    ...editorOptions,
    resolveFileUrl: async (url: string) => resolveAssetUrl(url, getDocId()),
    ...(onLinkClick ? { links: { onClick: onLinkClick } } : {}),
  };
}
