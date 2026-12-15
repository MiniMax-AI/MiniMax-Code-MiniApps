// 前端行为测试基建：在 Node vm 沙箱里真正执行拼接后的前端源码，
// 用轻量 DOM / fetch / EventSource / window 替身驱动交互，补足静态正则测试盲区。
// 只做「让源码能跑起来 + 暴露内部符号供断言」，不改变被测代码语义。
import vm from 'node:vm';
import { clientSource } from './_client-source.mjs';

// 在拼接源码末尾追加导出：用 typeof 保护，兼容修复前（符号不存在）与修复后两种状态。
const EXPOSE = `
;globalThis.__probe = {
  state: typeof state !== 'undefined' ? state : undefined,
  live: typeof live !== 'undefined' ? live : undefined,
  follow: typeof follow !== 'undefined' ? follow : undefined,
  catalog: typeof catalog !== 'undefined' ? catalog : undefined,
  collect: typeof collect !== 'undefined' ? collect : undefined,
  addPickToCart: typeof addPickToCart === 'function' ? addPickToCart : undefined,
  removePickFromCart: typeof removePickFromCart === 'function' ? removePickFromCart : undefined,
  settleCart: typeof settleCart === 'function' ? settleCart : undefined,
  readCartNow: typeof readCartNow === 'function' ? readCartNow : undefined,
  shelveSelected: typeof shelveSelected === 'function' ? shelveSelected : undefined,
  renderFieldMsgs: typeof renderFieldMsgs === 'function' ? renderFieldMsgs : undefined,
  saveFieldMsgs: typeof saveFieldMsgs === 'function' ? saveFieldMsgs : undefined,
  renderFollowAccounts: typeof renderFollowAccounts === 'function' ? renderFollowAccounts : undefined,
  renderCart: typeof renderCart === 'function' ? renderCart : undefined,
  renderJobs: typeof renderJobs === 'function' ? renderJobs : undefined,
  setConn: typeof setConn === 'function' ? setConn : undefined,
  fetchCart: typeof fetchCart === 'function' ? fetchCart : undefined,
  pruneCartPicked: typeof pruneCartPicked === 'function' ? pruneCartPicked : undefined,
  ensureSameCatalogLiveAccount: typeof ensureSameCatalogLiveAccount === 'function' ? ensureSameCatalogLiveAccount : undefined,
  aiSelectedModel: typeof aiSelectedModel === 'function' ? aiSelectedModel : undefined,
};
`;

class El {
  constructor(id = '', tag = 'div') {
    this.id = id;
    this.tag = tag;
    this._text = '';
    this._html = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.dataset = {};
    this.files = null;
    this.children = [];
    this._listeners = {};
    this._classes = new Set();
    const self = this;
    this.classList = {
      add: (...c) => c.forEach((x) => self._classes.add(x)),
      remove: (...c) => c.forEach((x) => self._classes.delete(x)),
      toggle: (c, force) => { if (force === undefined) { self._classes.has(c) ? self._classes.delete(c) : self._classes.add(c); } else if (force) self._classes.add(c); else self._classes.delete(c); },
      contains: (c) => self._classes.has(c),
    };
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v ?? ''); this.children = []; }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v ?? '').split(/\s+/).filter(Boolean)); }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) { this._listeners[t] = (this._listeners[t] || []).filter((f) => f !== fn); }
  appendChild(n) { this.children.push(n); return n; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getAttribute(n) { return n in this ? this[n] : (this.dataset[n] ?? null); }
  setAttribute(n, v) { this[n] = v; }
  closest() { return null; }
  focus() {}
  fire(t, ev) { for (const fn of this._listeners[t] || []) fn(ev || { target: this }); }
}

export function createClientEnv({ route = () => ({ ok: true, data: {} }), confirm = () => true } = {}) {
  const elements = new Map();
  const docListeners = {};
  const winListeners = {};
  const eventSources = [];
  const fetchCalls = [];
  const el = (id) => { if (!elements.has(id)) elements.set(id, new El(id)); return elements.get(id); };

  const document = {
    getElementById: el,
    createElement: (tag) => new El('', tag),
    querySelectorAll: () => [],
    addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
    body: new El('body'),
  };
  const window = {
    confirm,
    addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
    location: { href: '' },
  };
  class FakeEventSource {
    constructor(url) { this.url = url; this.readyState = 0; eventSources.push(this); }
    close() { this.closed = true; }
    addEventListener() {}
  }
  const fetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    let payload;
    try { payload = await route(String(url), init); } catch (e) { payload = { ok: false, error: e?.message || String(e) }; }
    const status = payload && payload.status ? payload.status : 200;
    const json = payload && Object.prototype.hasOwnProperty.call(payload, 'json') ? payload.json : payload;
    return { ok: status >= 200 && status < 300 && json?.ok !== false, status, json: async () => json };
  };
  const timers = [];
  const sandbox = {
    document, window, fetch, EventSource: FakeEventSource,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {}, setInterval: () => timers.length + 1, clearInterval: () => {},
    console: { log() {}, warn() {}, error() {} },
    Date, JSON, Math, Promise, Set, Map, Array, Object, Number, String, Boolean, RegExp, Error,
    encodeURIComponent, decodeURIComponent, isNaN, parseInt, parseFloat,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(clientSource() + EXPOSE, ctx, { filename: 'app.js' });

  const fire = (id, type, ev) => el(id).fire(type, ev);
  const calls = (prefix) => fetchCalls.filter((c) => c.url.startsWith(prefix));
  return { ctx, probe: ctx.__probe, el, fire, eventSources, fetchCalls, calls, docListeners, winListeners };
}

export async function flush(n = 12) { for (let i = 0; i < n; i++) await Promise.resolve(); }
