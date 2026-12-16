const SVG_NS = 'http://www.w3.org/2000/svg';

type Attribute = string | number | boolean | null | undefined;
type Attributes = Record<string, Attribute | Record<string, Attribute> | ((event: Event) => unknown)>;
type Child = Node | string | number | false | null | undefined | readonly Child[];

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Attributes | null, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (typeof value === 'object') {
      if (key === 'dataset') {
        for (const [name, data] of Object.entries(value)) node.dataset[name] = String(data);
      } else if (key === 'style') {
        Object.assign(node.style, value);
      }
    } else if (key === 'text') {
      node.textContent = String(value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  append(node, children);
  return node;
}

export function append(node: Node, children: readonly Child[]) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (child instanceof Node) node.appendChild(child);
    else if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else append(node, child);
  }
}

export function icon(name: string, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

export function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing page element: ${id}`);
  return element;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : {};
}

export function readStore(key: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(key);
    return raw ? asRecord(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function writeStore(key: string, value: object) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Optional preference. */ }
}

function initialsFor(title: string, id: string) {
  const source = (title || id || '?').trim();
  if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(source)) return source.slice(0, 2);
  const words = source.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
}

export type LoadIcon = (id: string, signal: AbortSignal) => Promise<Blob>;

export function createIcons() {
  let controller = new AbortController();
  let observer: IntersectionObserver | undefined;
  let loader: LoadIcon | undefined;
  const cache = new Map<string, Promise<Blob>>();
  const pending = new WeakMap<Element, () => void>();

  function reset(next?: LoadIcon) {
    controller.abort();
    controller = new AbortController();
    loader = next;
    cache.clear();
    observer?.disconnect();
    observer = undefined;
  }

  function iconBox(id: string, title: string, className: string, remote = false) {
    let hue = 0;
    for (const character of id || title) hue = (hue * 31 + character.charCodeAt(0)) % 360;
    const fallback = h('span', { class: 'monogram', text: initialsFor(title, id), 'aria-hidden': 'true' });
    fallback.style.background = `linear-gradient(135deg, hsl(${hue} 58% 52%), hsl(${(hue + 38) % 360} 62% 38%))`;
    const box = h('div', { class: className }, fallback);
    const load = loader;
    const { signal } = controller;
    if (!remote || !load) return box;
    const start = async () => {
      if (signal.aborted || !box.isConnected) return;
      try {
        let job = cache.get(id);
        if (!job) {
          job = load(id, signal);
          cache.set(id, job);
        }
        const blob = await job;
        if (signal.aborted || !box.isConnected) return;
        const url = URL.createObjectURL(blob);
        const img = h('img', { alt: '', decoding: 'async' });
        img.addEventListener('load', () => {
          URL.revokeObjectURL(url);
          if (!signal.aborted && box.isConnected && img.naturalWidth) box.replaceChildren(img);
        }, { once: true });
        img.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
        img.src = url;
      } catch {
        // The text icon remains visible when the remote icon is unavailable.
      }
    };
    if ('IntersectionObserver' in window) {
      observer ??= new IntersectionObserver((entries, instance) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          instance.unobserve(entry.target);
          pending.get(entry.target)?.();
        }
      });
      pending.set(box, start);
      observer.observe(box);
    } else queueMicrotask(start);
    return box;
  }

  return { reset, iconBox };
}
