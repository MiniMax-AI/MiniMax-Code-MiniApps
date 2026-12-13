import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const key = new PluginKey('editor-fold');

let viewRef: any = null;
let changeHandler: (ids: string[]) => void = () => {};

export function onFoldChange(handler: (ids: string[]) => void) {
  changeHandler = handler;
}

function syncLabels() {
  if (!viewRef) return;
  const folded: Set<string> = key.getState(viewRef.state)?.folded ?? new Set<string>();
  document.querySelectorAll('.fold-btn').forEach((node) => {
    const button = node as HTMLButtonElement;
    const id = button.dataset.blockId ?? '';
    const on = folded.has(id);
    button.textContent = on ? '▸' : '▾';
    button.title = on ? '展开章节' : '折叠章节';
  });
}

export function seedFolded(ids: string[]) {
  if (!viewRef || !ids.length) return;
  viewRef.dispatch(viewRef.state.tr.setMeta(key, ids));
  syncLabels();
}

type FoldState = { folded: Set<string> };

type BlockInfo = {
  id: string;
  from: number;
  to: number;
  type: string;
  level: number;
};

function collect(state: any): BlockInfo[] {
  const group = state.doc.firstChild;
  const blocks: BlockInfo[] = [];
  if (!group) return blocks;
  group.forEach((node: any, offset: number) => {
    const child = node.firstChild;
    blocks.push({
      id: String(node.attrs.id ?? ''),
      from: 1 + offset,
      to: 1 + offset + node.nodeSize,
      type: child ? child.type.name : 'paragraph',
      level: Number(child?.attrs?.level ?? 0),
    });
  });
  return blocks;
}

function positionButtons(view: any) {
  const root = view.dom as HTMLElement;
  const rootRect = root.getBoundingClientRect();
  root.querySelectorAll('.fold-btn').forEach((node: any) => {
    const id = node.dataset.blockId;
    if (!id) return;
    const block = root.querySelector('[data-id="' + CSS.escape(id) + '"]');
    const outer = block ? (block.closest('.bn-block-outer') ?? block) : null;
    if (!outer) return;
    const rect = outer.getBoundingClientRect();
    node.style.left = Math.round(rect.left - rootRect.left - 24) + 'px';
    node.style.top = Math.round(rect.top - rootRect.top + 3) + 'px';
  });
}

export const foldExtension = createExtension({
  key: 'editor-fold',
  prosemirrorPlugins: [
    new Plugin<FoldState>({
      key,
      state: {
        init: () => ({ folded: new Set<string>() }),
        apply: (tr, previous) => {
          const meta = tr.getMeta(key) as string | string[] | undefined;
          if (Array.isArray(meta)) return { folded: new Set(meta) };
          if (typeof meta !== 'string') return previous;
          const folded = new Set(previous.folded);
          if (folded.has(meta)) folded.delete(meta);
          else folded.add(meta);
          return { folded };
        },
      },
      view(editorView) {
        viewRef = editorView;
        positionButtons(editorView);
        return {
          update() {
            positionButtons(editorView);
          },
        };
      },
      props: {
        decorations(state) {
          const folded = key.getState(state)?.folded ?? new Set<string>();
          const blocks = collect(state);
          const decorations: Decoration[] = [];
          let hideLevel = 0;
          for (const block of blocks) {
            if (hideLevel && block.type === 'heading' && block.level <= hideLevel) hideLevel = 0;
            if (hideLevel) decorations.push(Decoration.node(block.from, block.to, { class: 'fold-hidden' }));
            if (block.type === 'heading' && folded.has(block.id)) hideLevel = block.level;
          }
          for (const block of blocks) {
            if (block.type !== 'heading') continue;
            decorations.push(
              Decoration.widget(
                block.from,
                (view) => {
                  const button = document.createElement('button');
                  button.type = 'button';
                  button.className = 'fold-btn';
                  button.dataset.blockId = block.id;
                  button.contentEditable = 'false';
                  button.textContent = folded.has(block.id) ? '▸' : '▾';
                  button.title = folded.has(block.id) ? '展开章节' : '折叠章节';
                  button.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    view.dispatch(view.state.tr.setMeta(key, block.id));
                    const next = key.getState(view.state)?.folded ?? new Set<string>();
                    const nowFolded = next.has(block.id);
                    button.textContent = nowFolded ? '▸' : '▾';
                    button.title = nowFolded ? '展开章节' : '折叠章节';
                    changeHandler([...next]);
                  });
                  return button;
                },
                { side: -1, key: 'fold-' + block.id },
              ),
            );
          }
          return DecorationSet.create(state.doc, decorations);
        },
      },
    }),
  ],
});
