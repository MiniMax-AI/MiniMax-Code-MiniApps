/**
 * Application shell: host list wiring, session tabs, keyboard routing,
 * settings and vault dialogs.
 */

import { api } from './api.js';
import { createHostList } from './hosts.js';
import { createRdpView } from './rdp.js';
import { createRdpWasmView } from './rdp-wasm.js';
import { createSshView } from './ssh.js';
import { createVncView } from './vnc.js';
import { createReconnectController } from './reconnect.js';
import { createAskAgent } from './ask-agent.js';
import { Guacamole } from './guac.js';
import { initTheme, theme } from './theme.js';

const $ = (id) => document.getElementById(id);

// Colour scheme first, so the shell paints in the right theme before any
// session or host data arrives. Visual only; no behaviour depends on it.
initTheme();

const state = {
  hosts: [],
  sessions: new Map(),
  activeSessionId: null,
  settings: null,
  vault: { ready: true, credentialCount: 0, keyfilePresent: true },
  filters: { q: '', type: '', group: '', tag: '', sort: 'favorite' },
  clipboard: '',
  // How many SSH sessions were opened per host, for the tab labels.
  sshCounter: new Map(),
  // Session descriptors kept while the page is in the background; the gateway
  // side is released and rebuilt from these when the page comes back.
  suspended: [],
};

// --------------------------------------------------------------------- hosts

const askAgent = createAskAgent({ container: document.body, api, toast });

const hostList = createHostList({
  listEl: $('host-list'),
  emptyEl: $('host-empty'),
  countEl: $('hosts-count'),
  callbacks: {
    onConnect: (host) => connectHost(host),
    onEdit: (host) => openHostDialog(host),
    onToggleFavorite: async (host) => {
      await api.updateHost(host.id, { favorite: !host.favorite });
      await refreshHosts();
    },
    onDuplicate: async (host) => {
      const copy = {
        type: host.type,
        name: host.name + ' 副本',
        host: host.host,
        port: host.port,
        username: host.username,
        group: host.group,
        tags: host.tags ?? [],
        favorite: false,
        notes: host.notes,
        credentialRef: host.credentialRef,
      };
      await api.createHost(copy);
      await refreshHosts();
      toast('已复制主机');
    },
    onAskAgent: (host) => {
      const live = [...state.sessions.values()].find((session) => session.hostId === host.id);
      void askAgent.open({
        hostId: host.id,
        sessionId: live?.id,
        error: live?.errorText ? { message: live.errorText } : undefined,
      });
    },
    onDelete: async (host) => {
      if (!window.confirm('删除主机「' + host.name + '」？此操作不可撤销。')) return;
      await api.deleteHost(host.id);
      await refreshHosts();
      // The inventory changed; keep the credential count in step with it.
      void refreshVaultStatus();
    },
  },
});

async function refreshHosts() {
  const result = await api.hosts(state.filters);
  state.hosts = result.hosts;
  hostList.setHosts(result.hosts);
  await refreshFacets();
}

async function refreshFacets() {
  const [groups, tags] = await Promise.all([api.groups(), api.tags()]);
  const groupSelect = $('filter-group');
  const tagSelect = $('filter-tag');
  const currentGroup = groupSelect.value;
  const currentTag = tagSelect.value;

  groupSelect.replaceChildren(new Option('全部分组', ''));
  for (const group of groups.groups) {
    if (!group.name) continue;
    groupSelect.append(new Option(group.name + ' (' + group.count + ')', group.name));
  }
  groupSelect.value = currentGroup;

  tagSelect.replaceChildren(new Option('全部标签', ''));
  for (const tag of tags.tags) tagSelect.append(new Option(tag.name + ' (' + tag.count + ')', tag.name));
  tagSelect.value = currentTag;
}

let filterTimer = null;
for (const [id, key] of [
  ['filter-q', 'q'],
  ['filter-type', 'type'],
  ['filter-group', 'group'],
  ['filter-tag', 'tag'],
  ['filter-sort', 'sort'],
]) {
  $(id).addEventListener('input', () => {
    state.filters[key] = $(id).value;
    if (filterTimer) clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      refreshHosts().catch(showError);
    }, id === 'filter-q' ? 180 : 0);
  });
}

// ------------------------------------------------------------------ sessions

/**
 * A host may carry several sessions (SSH always, and any mix after a restore),
 * so the lookup is per kind: an open VNC tab must never be mistaken for the RDP
 * one, or clicking "connect" would activate the wrong kind of session.
 * @param {string} hostId
 * @param {string} kind
 */
function sessionFor(hostId, kind) {
  for (const session of state.sessions.values()) {
    if (session.hostId === hostId && session.kind === kind) return session;
  }
  return null;
}

async function connectHost(host) {
  if (host.type === 'ssh') {
    // SSH allows several parallel sessions on the same host, so every click
    // opens a new tab instead of reusing the previous one.
    await connectSshHost(host);
    return;
  }
  if (host.type === 'vnc') {
    await connectVncHost(host);
    return;
  }
  if (host.type !== 'rdp') {
    toast('不支持的主机类型：' + host.type);
    return;
  }
  const existing = sessionFor(host.id, 'rdp');
  if (existing) {
    activateSession(existing.id);
    return;
  }

  hostList.setStatus(host.id, 'connecting');
  // Ask the remote desktop for roughly the panel's size so it is readable at once.
  const box = $('screen').getBoundingClientRect();
  const wantWidth = box.width > 200 ? Math.floor(box.width) - 16 : 0;
  const wantHeight = box.height > 200 ? Math.floor(box.height) - 16 : 0;
  const engine = engineFor(host);
  let created;
  try {
    created = await api.connectRdp({ hostId: host.id, width: wantWidth, height: wantHeight, engine });
  } catch (error) {
    hostList.setStatus(host.id, 'failed', error.message);
    toast(error.message);
    return;
  }

  const session = {
    id: created.sessionId,
    hostId: host.id,
    kind: 'rdp',
    label: host.name,
    status: 'connecting',
    errorText: '',
    reconnectNote: '',
    controller: null,
    view: null,
    // The gateway answers with the engine it actually used, which is what the
    // badge shows; the request above is only a preference.
    engine: created.engine ?? engine,
    destination: host.host + ':' + host.port,
    username: host.username ?? '',
    width: created.width,
    height: created.height,
    // Stated on screen when on: guacd is then not checking the certificate.
    allowUntrustedCert: Boolean(created.allowUntrustedCert ?? host.allowUntrustedCert),
  };
  state.sessions.set(session.id, session);
  renderTabs();
  activateSession(session.id);

  const view = makeRdpView(session);
  session.view = view;

  try {
    await connectRdpTransport(session, session.view, created);
    session.status = 'connected';
    // The surface only exists after the engine has connected.
    attachRdpSurface(session);
    fitSession(session);
  } catch (error) {
    session.status = 'failed';
    hostList.setStatus(host.id, 'failed', error.message);
    view.disconnect();
  }
  renderTabs();
}

/**
 * Open one RDP transport with whichever engine this session uses.
 *
 * Neither engine receives a credential here. guacd authenticates inside the
 * gateway, and the built-in engine connects without one: CredSSP would need the
 * password in this file, which docs/security.md forbids, so the session lands on
 * the remote logon screen and the password is typed there, straight into the
 * remote session.
 * @param {any} session
 * @param {any} view
 * @param {any} created gateway response from /api/rdp/connect or /reconnect
 */
async function connectRdpTransport(session, view, created) {
  const common = {
    tunnelUrl: 'ws://' + location.host + created.tunnelPath,
    ticket: created.ticket,
    width: created.width ?? session.width,
    height: created.height ?? session.height,
  };
  if (session.engine !== 'wasm') {
    const result = await view.connect(common);
    return result;
  }
  const result = await view.connect({
    ...common,
    sessionId: session.id,
    destination: session.destination,
    // The username is inventory data, not a secret: it pre-fills the logon
    // screen. The password is simply absent - the gateway no longer has a route
    // that could hand it over, and CredSSP stays off.
    username: session.username || '',
    password: '',
    credssp: false,
  });
  return result;
}

/**
 * Open one SSH session: a ticket from the gateway, a WebSocket tunnel and a
 * dedicated xterm.js terminal. Every step is independent from the other tabs.
 */
async function connectSshHost(host) {
  hostList.setStatus(host.id, 'connecting');

  let created;
  try {
    created = await api.connectSsh({ hostId: host.id });
  } catch (error) {
    hostList.setStatus(host.id, 'failed', error.message);
    toast(error.message);
    return;
  }

  const count = (state.sshCounter.get(host.id) ?? 0) + 1;
  state.sshCounter.set(host.id, count);
  const label = count === 1 ? host.name : host.name + ' (' + count + ')';

  const session = {
    id: created.sessionId,
    hostId: host.id,
    kind: 'ssh',
    label,
    status: 'connecting',
    errorText: '',
    reconnectNote: '',
    controller: null,
    view: null,
  };
  state.sessions.set(session.id, session);
  api.renameSession(session.id, label).catch(() => undefined);
  renderTabs();

  const view = createSshView({
    container: $('ssh-terminals'),
    onStatus: (kind, text) => {
      // Keep the reason a card shows until the session really recovers.
      if (kind === 'error') session.errorText = text;
      else if (kind === 'ok') session.errorText = '';
      session.status =
        kind === 'ok' ? 'connected' : kind === 'error' || kind === 'warn' ? 'failed' : 'connecting';
      refreshHostStatus(host.id);
      renderTabs();
    },
    // An established tunnel died: retry with backoff, without touching the
    // other sessions of this (or any other) host.
    onDropped: () => startReconnect(session),
    // The remote shell ended on purpose (exit / Ctrl-D): end the session and
    // drop its tab instead of reconnecting into a new one.
    onEnded: () => endSessionAtRemote(session),
  });
  session.view = view;

  // The terminal has to be visible before it can be measured and fitted.
  activateSession(session.id);

  try {
    await view.connect({
      // The tunnel URL must be the IP:port form; ws://localhost is refused.
      tunnelUrl: 'ws://' + location.host + created.tunnelPath,
      ticket: created.ticket,
    });
    session.status = 'connected';
    refreshHostStatus(host.id);
  } catch (error) {
    session.status = 'failed';
    session.errorText = error.message;
    refreshHostStatus(host.id);
  }
  renderTabs();
}

/**
 * Open a VNC session: a ticket from the gateway, a binary WebSocket tunnel and a
 * noVNC viewer. The gateway has already authenticated to the VNC server, so the
 * page never handles a password.
 *
 * One session per host, like RDP: connecting again activates the open tab rather
 * than opening a second viewer on the same desktop.
 * @param {any} host
 */
async function connectVncHost(host) {
  const existing = sessionFor(host.id, 'vnc');
  if (existing) {
    activateSession(existing.id);
    return;
  }

  hostList.setStatus(host.id, 'connecting');

  let created;
  try {
    created = await api.connectVnc({ hostId: host.id });
  } catch (error) {
    hostList.setStatus(host.id, 'failed', error.message);
    toast(error.message);
    return;
  }

  const session = {
    id: created.sessionId,
    hostId: host.id,
    kind: 'vnc',
    label: host.name,
    status: 'connecting',
    errorText: '',
    reconnectNote: '',
    controller: null,
    view: null,
    size: { width: 0, height: 0 },
  };
  state.sessions.set(session.id, session);
  renderTabs();
  activateSession(session.id);

  const view = makeVncView(session);
  session.view = view;

  try {
    await view.connect({
      tunnelUrl: 'ws://' + location.host + created.tunnelPath,
      ticket: created.ticket,
    });
    session.status = 'connected';
  } catch (error) {
    session.status = 'failed';
    session.errorText = error.message;
  }
  refreshHostStatus(host.id);
  renderTabs();
}

/** Build a VNC view with the callbacks this session needs (connect / restore / reconnect). */
function makeVncView(session) {
  const view = createVncView({
    screenEl: $('vnc-screen'),
    statusEl: $('vnc-status'),
    metaEl: $('vnc-meta'),
    onStatus: (kind, text) => {
      session.errorText = kind === 'error' ? text : '';
      // "warn" means the tunnel dropped: keep it as connecting so the tab does
      // not flash a failure right before the retry state takes over.
      session.status =
        kind === 'ok' ? 'connected' : kind === 'error' ? 'failed' : 'connecting';
      refreshHostStatus(session.hostId);
      renderTabs();
      updateReconnectBar();
    },
    onSize: (size) => {
      session.size = size;
    },
    onDropped: () => startReconnect(session),
    onClipboard: (text) => handleVncClipboard(text),
  });
  view.setActive(session.id === state.activeSessionId);
  return view;
}

/** Remote clipboard arrived from the VNC server: show it, then try the system copy. */
function handleVncClipboard(text) {
  const box = $('vnc-clip-in');
  if (box) box.value = text;
  const status = $('vnc-clip-status');
  const ok = writeSystemClipboard(text);
  if (status) {
    status.textContent = ok
      ? '已接收远端剪贴板（' + text.length + ' 字符），已写入本地剪贴板'
      : '已接收远端剪贴板（' + text.length + ' 字符），宿主拒绝写入：请从上方只读框手动复制';
  }
}

/**
 * Build an RDP view with the callbacks this session needs. Shared by the first
 * connection, tab restoration and auto-reconnect so all three behave the same.
 * @param {any} session
 */
function makeRdpView(session) {
  // Two engines, one interface: the shell only cares about status, size,
  // clipboard and teardown, so the engine choice stays inside these two views.
  const factory = session.engine === 'wasm' ? createRdpWasmView : createRdpView;
  return factory({
    screenEl: $('screen'),
    statusEl: $('rdp-status'),
    metaEl: $('rdp-meta'),
    onStatus: (kind, text) => {
      session.errorText = kind === 'error' ? text : '';
      session.status = kind === 'ok' ? 'connected' : kind === 'error' ? 'failed' : 'connecting';
      refreshHostStatus(session.hostId);
      renderTabs();
      updateReconnectBar();
    },
    onResize: () => fitSession(session),
    onDropped: () => startReconnect(session),
    onClipboard: (text) => handleRemoteClipboard(text),
  });
}

/**
 * Switch this RDP session to the fallback engine and reconnect.
 *
 * Offered when the built-in engine fails: it is the one failure mode where the
 * user can do something useful immediately, and doing it here means they do not
 * have to find the host editor while a desktop is missing.
 * @param {any} session
 * @param {'wasm' | 'guacd'} engine
 */
async function switchRdpEngine(session, engine) {
  if (!session || session.kind !== 'rdp') return;
  const host = state.hosts.find((row) => row.id === session.hostId);
  if (!host) {
    toast('主机已不存在，无法切换引擎');
    return;
  }
  session.controller?.cancel('切换引擎');
  session.controller = null;
  try {
    session.view?.disconnect();
  } catch {
    // ignore
  }
  $('screen').replaceChildren();
  session.engine = engine;
  startReconnect(session, { immediate: true });
  toast(engine === 'guacd' ? '正在改用 guacd 引擎重连' : '正在改回内建 wasm 引擎重连');
}

/**
 * Which engine this host's RDP session should use.
 *
 * Precedence mirrors the gateway (node/server.mjs resolveRdpEngine): the host
 * record can pin an engine, otherwise the application setting decides, and the
 * gateway remains the authority on what the server actually used.
 * @param {any} host
 * @returns {'wasm' | 'guacd'}
 */
function engineFor(host) {
  const pinned = host?.rdpEngine;
  if (pinned === 'wasm' || pinned === 'guacd') return pinned;
  const fallback = state.settings?.rdpEngine;
  return fallback === 'guacd' ? 'guacd' : 'wasm';
}

/** One host can carry several sessions: the card shows the best state. */
function refreshHostStatus(hostId) {
  const sessions = [...state.sessions.values()].filter((session) => session.hostId === hostId);
  if (!sessions.length) {
    hostList.clearStatus(hostId);
    return;
  }
  if (sessions.some((session) => session.status === 'connected')) {
    hostList.setStatus(hostId, 'connected');
    return;
  }
  if (sessions.some((session) => session.status === 'connecting' || session.status === 'reconnecting')) {
    hostList.setStatus(hostId, 'connecting', '重连中…');
    return;
  }
  const failed = sessions.find((session) => session.status === 'failed');
  hostList.setStatus(hostId, 'failed', failed?.errorText ?? '');
}

/**
 * Exponential-backoff reconnect for one session.
 *
 * Only this session's view and its own tunnel are touched, so other tabs (even
 * on the same host) keep their connection. The user can cancel at any time.
 * @param {any} session
 * @param {{ immediate?: boolean }} [options]
 */
function startReconnect(session, options = {}) {
  if (!session || !session.view || state.sessions.get(session.id) !== session) return;
  if (session.controller?.isRunning) return;

  const tune = state.settings ?? {};
  const controller = createReconnectController({
    options: {
      baseDelayMs: options.immediate ? 200 : Number(tune.reconnectBaseDelayMs) || 1000,
      maxDelayMs: Number(tune.reconnectMaxDelayMs) || 30000,
      maxAttempts: Number(tune.reconnectMaxAttempts) || 6,
    },
    attempt: async ({ attempt }) => {
      // SSH: the session id survives and reattaches to a new tunnel, so the
      // terminal keeps its scrollback.
      if (session.kind === 'ssh' || session.kind === 'vnc') {
        // Both keep their session id: the gateway rebuilds the transport behind
        // it (for VNC that means a fresh RFB handshake and a fresh password
        // lookup server-side), so the tab, its label and the panel survive.
        const res = await api.reconnectSession(session.id, {});
        await session.view.reattach({
          tunnelUrl: 'ws://' + location.host + res.tunnelPath,
          ticket: res.ticket,
        });
      } else {
        // RDP: reusing a tunnel after a drop leaves guacd connected but silent
        // (the canvas stays black - measured), so the session is rebuilt and the
        // view reconnects exactly like a first connection. The tab keeps its
        // label and position, so the user just sees "重连中…" then the desktop.
        const current = session.view?.size ?? {};
        const width = current.width || session.width;
        const height = current.height || session.height;
        const created = await api.connectRdp({ hostId: session.hostId, width, height, engine: session.engine });
        const previousId = session.id;
        state.sessions.delete(previousId);
        session.id = created.sessionId;
        session.engine = created.engine ?? session.engine;
        session.width = created.width;
        session.height = created.height;
        state.sessions.set(session.id, session);
        if (state.activeSessionId === previousId) state.activeSessionId = session.id;
        await api.closeSession(previousId).catch(() => undefined);
        // Both engines are rebuilt rather than reused: a Guacamole client that
        // keeps its socket stops painting, and a wasm session is one-shot. This
        // is the exact path a first connection takes.
        try {
          session.view?.disconnect();
        } catch {
          // ignore
        }
        $('screen').replaceChildren();
        const view = makeRdpView(session);
        session.view = view;
        await connectRdpTransport(session, view, created);
        fitSession(session);
      }
      session.status = 'connected';
      session.errorText = '';
      session.reconnectNote = '';
      session.controller?.connected();
      refreshHostStatus(session.hostId);
      renderTabs();
      console.info('[reconnect] session ' + session.id + ' restored after ' + attempt + ' attempt(s)');
    },
    onState: ({ state, attempts, delay, message }) => {
      if (state === 'failed' && message && /认证失败|私钥|凭据库不可用|主机已不存在|已被删除|上限/.test(message)) {
        // Permanent failure: stop retrying and show it as a normal failure.
        session.status = 'failed';
        session.errorText = message;
        session.reconnectNote = message;
        session.controller?.cancel(message);
        return;
      }
      if (state === 'waiting') {
        session.status = 'reconnecting';
        const waitMs = delay ?? 0;
        const waitLabel =
          waitMs < 1000 ? waitMs + ' 毫秒' : (waitMs / 1000).toFixed(waitMs % 1000 === 0 ? 0 : 1) + ' 秒';
        session.reconnectNote = '第 ' + attempts + ' 次重连将在 ' + waitLabel + '后';
      } else if (state === 'connecting') {
        session.status = 'reconnecting';
        session.reconnectNote = '正在重连（第 ' + attempts + ' 次）…';
      } else if (state === 'failed') {
        session.status = 'reconnecting';
        session.reconnectNote = '重连失败：' + (message ?? '未知错误');
      } else if (state === 'gaveup') {
        session.status = 'failed';
        session.errorText = message ?? '自动重连已停止';
        session.reconnectNote = session.errorText;
      } else if (state === 'cancelled') {
        session.status = 'failed';
        session.errorText = message ?? '已取消重连';
        session.reconnectNote = session.errorText;
      } else if (state === 'connected') {
        session.status = 'connected';
        session.reconnectNote = '';
      }
      refreshHostStatus(session.hostId);
      renderTabs();
      updateReconnectBar();
    },
  });

  session.controller = controller;
  controller.start();
  updateReconnectBar();
}

/** Show the cancel button only while the active session is retrying. */
function updateReconnectBar() {
  const session = activeSession();
  const bar = $('reconnect-bar');
  if (!bar) return;
  const running = Boolean(session?.controller?.isRunning);
  bar.hidden = !running;
  if (running) {
    $('reconnect-note').textContent =
      (session.label ?? '') + ' · ' + (session.reconnectNote || '正在自动重连…');
  }
}

// ------------------------------------------------------------ host identity

/**
 * A connection is waiting for the user to accept (or refuse) the identity of the
 * machine it reached. Nothing has been authenticated yet at this point: both
 * engines pause before sending credentials.
 *
 * The question arrives over SSE because it is the only channel both engines
 * share - the SSH view could read a JSON frame on its own tunnel, but the wasm
 * RDP client owns its socket and would read anything injected there as RDP data.
 * @type {{ sessionId: string, informational: boolean } | null}
 */
let trustPrompt = null;

/**
 * @param {any} payload
 */
function handleTrustEvent(payload) {
  if (!payload?.sessionId) return;
  // Only one question can be on screen; a second connection's question keeps
  // waiting server-side and is answered after this one.
  if (trustPrompt) return;
  showTrustDialog(payload);
}

/**
 * @param {any} info
 */
function showTrustDialog(info) {
  const informational = info.kind === 'mismatch';
  trustPrompt = { sessionId: info.sessionId, informational };

  $('trust-title').textContent = informational ? '主机身份已变更' : '确认主机身份';
  $('trust-lead').textContent = informational
    ? '指纹与之前记录的不一致，这次连接已被拒绝。'
    : '这是第一次连接这台主机，先确认它的' +
      (info.label ?? '身份') +
      '。确认之前不会发送任何账号或口令。';
  $('trust-host').textContent = (info.host ?? '') + (info.endpoint ? '（' + info.endpoint + '）' : '');
  $('trust-algorithm').textContent = info.algorithm ?? '';
  $('trust-fingerprint').textContent = info.fingerprint ?? '';
  $('trust-previous-label').hidden = !informational;
  $('trust-previous').hidden = !informational;
  $('trust-previous').textContent = informational
    ? String(info.previous?.algorithm ?? '') + ' ' + String(info.previous?.fingerprint ?? '')
    : '';

  const warning = $('trust-warning');
  if (informational) {
    warning.hidden = false;
    warning.textContent =
      info.message ??
      '可能是中间人攻击，也可能是服务器重装或换了证书。确认是后者后，在主机编辑里重置该主机的指纹再连。';
  } else if (info.authorized === true) {
    warning.hidden = false;
    warning.textContent = '该证书由系统信任的 CA 签发（' + (info.issuer ?? '未知签发者') + '）。';
  } else if (info.identity === 'rdp') {
    warning.hidden = false;
    warning.textContent =
      '证书主体：' + (info.subject ?? '—') + '；签发者：' + (info.issuer ?? '—') + (info.validTo ? '；有效期至 ' + info.validTo : '');
  } else {
    warning.hidden = true;
    warning.textContent = '';
  }

  $('btn-trust-accept').hidden = informational;
  $('btn-trust-reject').hidden = informational;
  $('btn-trust-close').hidden = !informational;

  // The connect() promise on the page has its own 20 s deadline; while the
  // question is open that clock is meaningless, so it is held.
  for (const session of state.sessions.values()) {
    if (session.id === info.sessionId) session.view?.hold?.(true);
  }
  openDialog('dialog-trust');
}

/**
 * @param {boolean} accept
 */
async function answerTrust(accept) {
  const current = trustPrompt;
  if (!current) return;
  const { sessionId } = current;
  trustPrompt = null;
  closeDialog('dialog-trust');

  if (!current.informational) {
    try {
      await api.answerTrust(sessionId, accept);
    } catch (error) {
      // 409: the question expired server-side (the connection is already gone).
      toast(error.message || '这次确认已失效，请重新连接');
    }
  }

  for (const session of state.sessions.values()) {
    if (session.id === sessionId) session.view?.hold?.(false);
  }
}

$('btn-trust-accept')?.addEventListener('click', () => void answerTrust(true));
$('btn-trust-reject')?.addEventListener('click', () => void answerTrust(false));
$('btn-trust-close')?.addEventListener('click', () => void answerTrust(false));

/**
 * Show which engine the active RDP session uses, and offer the fallback when the
 * built-in engine is the thing that failed.
 */
function renderEngineBadge() {
  const badge = $('rdp-engine-badge');
  const button = $('btn-switch-engine');
  if (!badge || !button) return;
  const session = activeSession();
  if (!session || session.kind !== 'rdp') {
    badge.textContent = '引擎：—';
    button.hidden = true;
    return;
  }
  const engine = session.engine === 'guacd' ? 'guacd' : '内建 wasm';
  badge.textContent = '引擎：' + engine;
  // The certificate warning is about this host's setting, so it follows the
  // active session; the built-in engine pins the certificate instead.
  const certNote = $('rdp-cert-note');
  if (certNote) certNote.hidden = !(session.engine === 'guacd' && session.allowUntrustedCert);
  // The switch button is the actionable half of a wasm failure: it only shows
  // when the built-in engine is in use and the session is not alive.
  const failed = session.status === 'failed';
  button.hidden = !(session.engine !== 'guacd' && failed);
  button.textContent = '改用 guacd 重试';
  button.title = session.engine === 'guacd' ? '' : '内建引擎连不上时，可改用外部 guacd 再试';
}

$('btn-switch-engine')?.addEventListener('click', () => {
  const session = activeSession();
  if (!session || session.kind !== 'rdp') return;
  void switchRdpEngine(session, 'guacd').catch(showError);
});

/**
 * Put this session's picture into the shared #screen box.
 *
 * Only one RDP surface can be on screen at a time, and the two engines produce
 * different elements: the wasm view owns a wrapper div around its canvas (it
 * appends itself at construction), while the guacd view only has an element
 * once Guacamole has built its display - which happens on connect, *after*
 * activateSession() has already run for a brand-new session. Without the
 * re-attach after connecting, a second RDP tab stayed invisible behind the
 * first one's canvas (measured).
 * @param {any} session
 */
function attachRdpSurface(session) {
  if (!session?.view || session.kind !== 'rdp') return;
  const element = session.view.displayElement ?? session.view.element;
  if (!element) return;
  if (element.parentElement === $('screen')) return;
  $('screen').replaceChildren(element);
}

function renderTabs() {
  renderEngineBadge();
  const tabsEl = $('tabs');
  tabsEl.replaceChildren();
  for (const session of state.sessions.values()) {
    const tab = document.createElement('div');
    tab.className = 'tab';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(session.id === state.activeSessionId));
    tab.tabIndex = 0;

    if (session.renaming) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tab-rename';
      input.value = session.label;
      input.maxLength = 64;
      input.setAttribute('aria-label', '重命名标签');
      input.dataset.sessionId = session.id;
      const commit = (save) => {
        const text = input.value.trim().slice(0, 64);
        session.renaming = false;
        if (save && text && text !== session.label) {
          session.label = text;
          api.renameSession(session.id, text).catch(() => undefined);
        }
        renderTabs();
      };
      input.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          commit(false);
        }
      });
      input.addEventListener('blur', () => {
        if (session.renaming) commit(true);
      });
      input.addEventListener('click', (event) => event.stopPropagation());
      const dot0 = document.createElement('span');
      dot0.className = 'tab-dot ' + session.status;
      tab.append(dot0, input);
      tabsEl.append(tab);
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
      continue;
    }

    const dot = document.createElement('span');
    dot.className = 'tab-dot ' + session.status;
    const label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = session.label;
    if (session.status === 'reconnecting') {
      const badge = document.createElement('span');
      badge.className = 'tab-badge';
      badge.textContent = '重连' + (session.controller?.attemptCount ? ' ' + session.controller.attemptCount : '');
      badge.title = session.reconnectNote || '正在自动重连';
      label.append(' ', badge);
    }
    // Double-click renames the tab inline. The edit state lives on the session,
    // not in the DOM, because rendering the tab list replaces its children.
    label.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      session.renaming = true;
      renderTabs();
    });
    label.title = session.label + '（双击重命名）';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.setAttribute('aria-label', '关闭 ' + session.label);
    close.textContent = '×';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      closeSession(session.id);
    });

    tab.append(dot, label, close);
    tab.addEventListener('click', () => activateSession(session.id));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activateSession(session.id);
      }
    });
    tabsEl.append(tab);
  }
}

function activateSession(id) {
  const session = state.sessions.get(id);
  if (!session) return;
  state.activeSessionId = id;
  $('session-placeholder').hidden = true;

  const kind = session.kind;
  $('rdp-view').hidden = kind !== 'rdp';
  $('ssh-view').hidden = kind !== 'ssh';
  $('vnc-view').hidden = kind !== 'vnc';

  // Only the visible session is fitted; the others keep their buffer/canvas.
  for (const other of state.sessions.values()) {
    if (other.kind === 'ssh' || other.kind === 'vnc') other.view?.setActive(other.id === id);
  }

  if (kind === 'rdp') attachRdpSurface(session);
  renderTabs();
  fitSession(session);
  updateReconnectBar();
}

/**
 * The page went to the background. Browsers throttle and eventually freeze a
 * hidden page, so a live tunnel silently rots (and the gateway keeps the
 * connection open). Keep a descriptor of every open session, release both
 * sides, and rebuild on return.
 */
async function suspendSessions() {
  if (state.suspended.length) return;
  const rows = [...state.sessions.values()];
  if (!rows.length) return;
  state.suspended = rows.map((session) => ({
    id: session.id,
    hostId: session.hostId,
    type: session.kind,
    label: session.label,
    width: session.width,
    height: session.height,
    // No live session survives this: rebuild means "create a fresh one".
    rebuilt: true,
  }));
  for (const row of rows) {
    // closeSession cancels any retry, disposes the view and frees the gateway
    // session, so nothing keeps running while the page is hidden.
    await closeSession(row.id);
  }
}

/** The page is visible again: rebuild what was open before it went away. */
async function resumeSessions() {
  if (!state.suspended.length) return;
  const entries = state.suspended;
  state.suspended = [];
  toast('已从休眠恢复');
  for (const entry of entries) {
    try {
      await restoreSession(entry);
    } catch (error) {
      toast('恢复「' + (entry.label ?? '会话') + '」失败：' + (error?.message ?? error));
    }
  }
}

/**
 * The remote shell exited by itself (exit / Ctrl-D / EOF). That is a normal end
 * of the session: close the tab and say why, instead of auto-reconnecting and
 * leaving a fresh session behind.
 */
function endSessionAtRemote(session) {
  toast('「' + (session.label ?? '会话') + '」远端已关闭会话');
  void closeSession(session.id);
}

async function closeSession(id) {
  const session = state.sessions.get(id);
  if (!session) return;
  const startedAt = Date.now();
  try {
    // Stop any pending retry so it cannot resurrect a session being closed.
    session.controller?.cancel('会话已关闭');
    session.controller = null;
    if (session.kind === 'ssh') session.view?.dispose();
    else session.view?.disconnect();
  } catch {
    // ignore
  }
  await api.closeSession(id).catch(() => undefined);
  state.sessions.delete(id);
  refreshHostStatus(session.hostId);
  if (state.activeSessionId === id) {
    state.activeSessionId = [...state.sessions.keys()][0] ?? null;
    if (state.activeSessionId) activateSession(state.activeSessionId);
    else {
      $('rdp-view').hidden = true;
      $('ssh-view').hidden = true;
      $('vnc-view').hidden = true;
      $('session-placeholder').hidden = false;
      $('screen').replaceChildren();
    }
  }
  renderTabs();
  console.info('[cleanup] session closed in ' + (Date.now() - startedAt) + ' ms');
}

// ---------------------------------------------------------------- key routing

// One Keyboard instance for the whole page maps real key events to X11 keysyms;
// the active session receives them.
const keyboard = new Guacamole.Keyboard(document);

function activeSession() {
  return state.activeSessionId ? state.sessions.get(state.activeSessionId) ?? null : null;
}

function typingInForm() {
  const element = document.activeElement;
  if (!element) return false;
  const tag = element.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable;
}

if (keyboard) {
  keyboard.onkeydown = (keysym) => {
    const session = activeSession();
    // SSH terminals handle their own keys, and so does the built-in RDP engine
    // (it sends scancodes from its own canvas listeners); the Guacamole
    // keyboard is only for the guacd engine.
    if (!session || session.kind !== 'rdp' || !session.view || typingInForm()) return true;
    if (session.view.ownsInput) return true;
    // Numeric press flag: guacd reads this field with atoi(), so a boolean would
    // arrive as 0 and be treated as a key release.
    session.view.sendKey(1, keysym);
    return false;
  };
  keyboard.onkeyup = (keysym) => {
    const session = activeSession();
    if (!session || session.kind !== 'rdp' || !session.view || typingInForm()) return true;
    if (session.view.ownsInput) return true;
    session.view.sendKey(0, keysym);
    return false;
  };
}

$('screen').addEventListener('mousedown', () => $('screen').focus());


// ------------------------------------------------------------------ resizing

function fitSession(session) {
  if (!session?.view) return;
  if (session.kind === 'ssh') {
    session.view.fit();
    return;
  }
  if (session.kind === 'vnc') {
    // noVNC scales the picture itself, so there is no geometry to compute here.
    // "原始尺寸" is a sticky user choice, so it is re-applied, not overridden.
    if (session.view.scaleToFit) session.view.fit();
    else session.view.originalSize();
    return;
  }
  const box = $('screen').getBoundingClientRect();
  if (box.width < 100 || box.height < 100) return;
  // Scale the picture into the panel first, so the whole desktop is visible.
  session.view.fitToBox(box.width - 16, box.height - 16);
  session.view.resize(Math.floor(box.width) - 16, Math.floor(box.height) - 16);
}

let resizeTimer = null;
window.addEventListener('resize', () => {
  if (resizeTimer) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => fitSession(activeSession()), 200);
});

$('btn-fit').addEventListener('click', () => fitSession(activeSession()));

// ---------------------------------------------------------------- clipboard

// Tier L1: reading the system clipboard is only possible through the paste
// event; writing it is only possible through document.execCommand('copy').
function readSystemClipboard() {
  return new Promise((resolve) => {
    const handler = (event) => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      document.removeEventListener('paste', handler);
      resolve(text);
    };
    document.addEventListener('paste', handler);
    // The paste event needs a user gesture; ask the user to press Ctrl+V.
    $('screen').focus();
    setTimeout(() => {
      document.removeEventListener('paste', handler);
      resolve(null);
    }, 8000);
  });
}

$('btn-paste').addEventListener('click', async () => {
  const session = activeSession();
  if (!session?.view) return;
  toast('请按 Ctrl+V 把系统剪贴板内容粘贴到远程');
  const text = await readSystemClipboard();
  if (text === null) {
    toast('未收到粘贴内容');
    return;
  }
  session.view.sendClipboard(text);
  toast('已发送 ' + text.length + ' 字符到远程');
});

$('btn-copy-remote').addEventListener('click', () => {
  if (!state.clipboard) {
    toast('还没有收到远程剪贴板内容');
    return;
  }
  const area = document.createElement('textarea');
  area.value = state.clipboard;
  area.setAttribute('readonly', 'readonly');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  toast(ok ? '已复制远程剪贴板' : '复制失败，请在下方手动复制');
});

// ---- two-way clipboard ---------------------------------------------------
// Host constraints measured earlier (M0-E2 / M4.5): navigator.clipboard may be
// blocked, document.execCommand('copy') may return false, and
// document.hasFocus() is always false. So every step is best-effort with a
// timeout, and the last tier is the visible read-only box in #clip-panel.
const CLIP_TIMEOUT_MS = 3000;

function clipStatus(text) {
  const el = $('clip-status');
  if (el) el.textContent = text;
}

/** Write text to the system clipboard; returns false when the host refuses. */
function writeSystemClipboard(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', 'readonly');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/**
 * A remote desktop text copy arrived. Put it in the read-only box first (that
 * always works), then try to push it into the system clipboard. When the host
 * refuses, the box itself is the fallback the user copies from by hand.
 */
function handleRemoteClipboard(text) {
  state.clipboard = text ?? '';
  $('btn-copy-remote').disabled = !text;
  const box = $('clip-in');
  if (box) box.value = state.clipboard;
  if (!text) {
    clipStatus('远程剪贴板为空');
    return;
  }
  const ok = writeSystemClipboard(text);
  clipStatus(
    ok
      ? '已接收远程剪贴板（' + text.length + ' 字符），已写入本地剪贴板'
      : '已接收远程剪贴板（' + text.length + ' 字符），宿主拒绝写入系统剪贴板：请从上方只读框手动复制'
  );
  toast(ok ? '已同步远程剪贴板到本地' : '远程剪贴板已到达，请从只读框手动复制');
}

/** Tier 1: navigator.clipboard.readText() (may be blocked); tier 2: paste event. */
async function readSystemClipboardLayered() {
  const nav = navigator.clipboard;
  if (nav && typeof nav.readText === 'function') {
    try {
      const raced = await Promise.race([
        nav.readText(),
        new Promise((resolve) => setTimeout(() => resolve(null), CLIP_TIMEOUT_MS)),
      ]);
      if (typeof raced === 'string' && raced.length) return { text: raced, tier: 'navigator.clipboard' };
    } catch {
      // fall through to the paste event
    }
  }
  const pasted = await readSystemClipboard();
  if (pasted !== null) return { text: pasted, tier: 'paste 事件' };
  return { text: null, tier: 'none' };
}

function activeView() {
  return activeSession()?.view ?? null;
}

$('btn-clip-read').addEventListener('click', async () => {
  clipStatus('等待系统剪贴板…');
  const { text, tier } = await readSystemClipboardLayered();
  if (text === null) {
    clipStatus('读不到系统剪贴板（宿主限制）：请在左侧文本框直接粘贴或输入');
    return;
  }
  $('clip-out').value = text;
  clipStatus('已从' + tier + '读取 ' + text.length + ' 字符');
});

$('btn-clip-send').addEventListener('click', () => {
  const view = activeView();
  if (!view) {
    clipStatus('先打开一个远程桌面会话');
    return;
  }
  const text = $('clip-out').value;
  if (!text) {
    clipStatus('本地文本框是空的：先读取或在框里粘贴文本');
    return;
  }
  view.sendClipboard(text);
  clipStatus('已发送 ' + text.length + ' 字符到远端剪贴板');
  toast('已发送 ' + text.length + ' 字符到远程桌面');
});

$('btn-clip-copy').addEventListener('click', () => {
  const text = $('clip-in').value;
  if (!text) {
    clipStatus('远端还没有复制过文本');
    return;
  }
  const ok = writeSystemClipboard(text);
  clipStatus(ok ? '已复制 ' + text.length + ' 字符到本地剪贴板' : '宿主拒绝写入系统剪贴板：请手动选中上方只读框复制');
  toast(ok ? '已复制远程剪贴板' : '复制失败，请在只读框里手动复制');
});

// Entry 1: the session toolbar (RDP and SSH each have their own buttons).
function openAskForActiveSession(withError) {
  const session = activeSession();
  if (!session) {
    toast('先打开一个会话，再发起求助');
    return;
  }
  // Each kind keeps its own status line; only the RDP/VNC ones carry a desktop size.
  const statusEl =
    session.kind === 'rdp' ? $('rdp-status') : session.kind === 'vnc' ? $('vnc-status') : null;
  const errorText = session.errorText || (statusEl ? statusEl.textContent.trim() : '');
  const size = session.kind === 'rdp' || session.kind === 'vnc' ? session.view?.size : null;
  void askAgent.open({
    hostId: session.hostId,
    // The gateway uses the id only for the terminal tail / desktop size; it
    // never resolves credentials from it.
    sessionId: session.id,
    rdp: size && size.width ? { width: size.width, height: size.height } : undefined,
    error: withError && errorText ? { message: errorText } : undefined,
  });
}

for (const [id, withError] of [
  ['btn-ask-agent', false],
  ['btn-ask-error', true],
  ['btn-ask-agent-ssh', false],
  ['btn-ask-error-ssh', true],
]) {
  $(id)?.addEventListener('click', () => openAskForActiveSession(withError));
}

$('btn-disconnect').addEventListener('click', () => {
  if (state.activeSessionId) closeSession(state.activeSessionId);
});

// ---- VNC toolbar (all of it acts on the active VNC session only)
function activeVncView() {
  const session = activeSession();
  return session?.kind === 'vnc' ? session.view : null;
}

$('btn-vnc-fit')?.addEventListener('click', () => {
  const view = activeVncView();
  if (!view) return;
  view.fit();
  toast('已切换为适应窗口');
});

$('btn-vnc-original')?.addEventListener('click', () => {
  const view = activeVncView();
  if (!view) return;
  view.originalSize();
  toast('已切换为原始尺寸（超出时可在画面内滚动）');
});

$('btn-vnc-cad')?.addEventListener('click', () => {
  const view = activeVncView();
  if (!view) return;
  // Ctrl+Alt+Del never reaches the browser as a keystroke, so it needs the API.
  toast(view.sendCtrlAltDel() ? '已发送 Ctrl+Alt+Del' : '发送失败');
});

$('btn-vnc-paste')?.addEventListener('click', async () => {
  const view = activeVncView();
  if (!view) return;
  const { text, tier } = await readSystemClipboardLayered();
  if (!text) {
    toast('读不到系统剪贴板：请在下方文本框直接粘贴，再点「发送到远端」');
    return;
  }
  $('vnc-clip-out').value = text;
  view.sendClipboard(text);
  toast('已从' + tier + '读取并发送 ' + text.length + ' 字符');
});

$('btn-vnc-clip-send')?.addEventListener('click', () => {
  const view = activeVncView();
  if (!view) return;
  const text = $('vnc-clip-out').value;
  if (!text) {
    toast('文本框是空的');
    return;
  }
  view.sendClipboard(text);
  const status = $('vnc-clip-status');
  if (status) status.textContent = '已发送 ' + text.length + ' 字符到远端剪贴板';
});

$('btn-vnc-clip-copy')?.addEventListener('click', () => {
  const text = $('vnc-clip-in')?.value ?? '';
  if (!text) {
    toast('远端还没有复制过文本');
    return;
  }
  const status = $('vnc-clip-status');
  const ok = writeSystemClipboard(text);
  if (status) status.textContent = ok ? '已复制到本地剪贴板' : '宿主拒绝写入：请手动选中上方只读框复制';
});

$('btn-vnc-disconnect')?.addEventListener('click', () => {
  if (state.activeSessionId) closeSession(state.activeSessionId);
});

$('btn-vnc-ask')?.addEventListener('click', () => openAskForActiveSession(false));

// Cancel an automatic reconnect: stop the retry loop and drop the socket.
$('btn-cancel-reconnect')?.addEventListener('click', () => {
  const session = activeSession();
  if (!session) return;
  session.controller?.cancel('已取消自动重连');
  session.controller = null;
  session.view?.drop?.();
  refreshHostStatus(session.hostId);
  renderTabs();
  updateReconnectBar();
  toast('已取消自动重连');
});

$('btn-restore-all')?.addEventListener('click', () => {
  void restoreAllSessions().catch(showError);
});
$('btn-restore-close')?.addEventListener('click', () => {
  void discardRestoredSessions().catch(showError);
});

// Credential type switches which input the host form shows.
$('host-cred-kind')?.addEventListener('change', () => {
  syncTypeUi($('host-type').value);
});

// -------------------------------------------------------------------- dialogs

function openDialog(id) {
  const dialog = $(id);
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeDialog(id) {
  const dialog = $(id);
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

for (const [buttonId, dialogId] of [
  ['btn-add-host', 'dialog-host'],
  ['btn-settings', 'dialog-settings'],
  ['btn-import', 'dialog-import'],
]) {
  $(buttonId).addEventListener('click', () => {
    if (dialogId === 'dialog-host') openHostDialog(null);
    else if (dialogId === 'dialog-settings') void openSettingsDialog();
    else if (dialogId === 'dialog-import') openImportDialog();
    else openDialog(dialogId);
  });
}

for (const [buttonId, dialogId] of [
  ['btn-host-cancel', 'dialog-host'],
  ['btn-settings-cancel', 'dialog-settings'],
  ['btn-import-cancel', 'dialog-import'],
]) {
  $(buttonId).addEventListener('click', () => closeDialog(dialogId));
}

// ---- host editor

/** Well-known port per type, matching the store's own defaults. */
const TYPE_DEFAULT_PORT = { ssh: 22, rdp: 3389, vnc: 5900 };

/**
 * Keep the credential block consistent with the selected host type.
 *
 * VNC only ever uses a password, and the editor is shared with SSH/RDP, so a
 * private key selected earlier would otherwise survive a switch to VNC and only
 * fail at connect time. RFB truncates the password to 8 bytes, which is worth
 * saying *before* the user stores a long one.
 * @param {string} type
 */
function syncTypeUi(type) {
  const isVnc = type === 'vnc';
  const isRdp = type === 'rdp';
  // The engine choice only exists for RDP; a leftover value must not be saved
  // on an SSH/VNC host.
  const engineRow = $('host-engine-row');
  if (engineRow) engineRow.hidden = !isRdp;
  // Accepting an untrusted certificate is an RDP/guacd decision only.
  const certRow = $('host-cert-row');
  if (certRow) certRow.hidden = !isRdp;
  // Host identity pins exist for the two protocols that verify the peer.
  const trustGroup = $('host-trust-group');
  if (trustGroup) trustGroup.hidden = !editingHost || type === 'vnc';
  const kindSelect = $('host-cred-kind');
  const keyOption = kindSelect?.querySelector('option[value="privateKey"]');
  if (keyOption) keyOption.disabled = isVnc;
  if (isVnc && kindSelect.value === 'privateKey') kindSelect.value = 'password';
  const isKey = kindSelect.value === 'privateKey';

  $('host-secret-row').hidden = isKey;
  $('host-key-row').hidden = !isKey || isVnc;
  $('host-key-pass-row').hidden = !isKey || isVnc;
  $('host-cred-hint').textContent = isVnc
    ? 'VNC 口令会加密保存到本地凭据库；RFB 口令最多 8 个字符，超出部分服务端会忽略。服务端不设口令时留空。'
    : isKey
      ? '私钥加密保存到本地凭据库；口令登录被禁用时要先在主机上装好公钥。'
      : '口令会加密保存到本地凭据库，主机清单只保留引用。';

  const keyRow = $('host-key-row');
  if (keyRow) keyRow.placeholder = '-----BEGIN OPENSSH PRIVATE KEY-----';
}

let editingHost = null;

function openHostDialog(host) {
  editingHost = host;
  $('dialog-host-title').textContent = host ? '编辑主机' : '新增主机';
  $('host-id').value = host?.id ?? '';
  $('host-type').value = host?.type ?? 'rdp';
  $('host-name').value = host?.name ?? '';
  $('host-host').value = host?.host ?? '';
  $('host-port').value = String(host?.port ?? TYPE_DEFAULT_PORT[host?.type ?? 'rdp'] ?? 3389);
  $('host-username').value = host?.username ?? '';
  $('host-group').value = host?.group ?? '';
  $('host-tags').value = (host?.tags ?? []).join(', ');
  $('host-notes').value = host?.notes ?? '';
  $('host-favorite').checked = Boolean(host?.favorite);
  $('host-engine').value = host?.rdpEngine ?? 'auto';
  $('host-secret').value = '';
  $('host-key').value = '';
  $('host-key-pass').value = '';
  $('host-cred-kind').value = host?.credentialKind ?? 'password';
  $('host-secret-row').hidden = (host?.credentialKind ?? 'password') === 'privateKey';
  $('host-key-row').hidden = (host?.credentialKind ?? 'password') !== 'privateKey';
  $('host-key-pass-row').hidden = (host?.credentialKind ?? 'password') !== 'privateKey';
  $('host-allow-untrusted').checked = Boolean(host?.allowUntrustedCert);
  $('host-cert-warning').hidden = !Boolean(host?.allowUntrustedCert);
  $('host-form-error').hidden = true;
  $('host-cred-state').textContent = host?.credentialRef
    ? '已绑定凭据 ' + host.credentialRef + '（留空则保持不变）'
    : '未绑定凭据';
  syncTypeUi(host?.type ?? 'rdp');
  if (host?.id) void loadHostTrust(host.id);
  openDialog('dialog-host');
}

/**
 * Show what is pinned for this host's endpoint, and let the user forget it.
 *
 * Reset exists because a pin that cannot be removed turns a legitimate
 * reinstall into a permanent lockout. It is a separate click from connecting so
 * that no single action both notices a change and waves it through.
 * @param {string} hostId
 */
async function loadHostTrust(hostId) {
  const stateEl = $('host-trust-state');
  const resetButton = $('btn-host-trust-reset');
  if (!stateEl || !resetButton) return;
  stateEl.textContent = '读取中…';
  resetButton.disabled = true;
  try {
    const { endpoint, pins } = await api.hostTrust(hostId);
    /** @type {string[]} */
    const lines = [];
    for (const [kind, pin] of Object.entries(pins ?? {})) {
      if (!pin) continue;
      lines.push((kind === 'ssh' ? 'SSH 主机密钥' : 'RDP 证书') + '：' + pin.algorithm + ' ' + pin.fingerprint);
    }
    stateEl.textContent = lines.length ? endpoint + ' · ' + lines.join(' · ') : endpoint + ' · 尚未钉住（下次连接时确认）';
    resetButton.disabled = lines.length === 0;
    resetButton.dataset.endpoint = endpoint;
  } catch (error) {
    stateEl.textContent = '读取失败：' + (error.message || '未知错误');
    resetButton.disabled = true;
  }
}

$('btn-host-trust-reset')?.addEventListener('click', async () => {
  const host = editingHost;
  if (!host?.id) return;
  if (
    !window.confirm(
      '重置「' +
        host.name +
        '」的主机身份指纹？\n\n只有在确认这台服务器确实重装过或换过证书之后才这样做：重置之后，下一次连接会把任何指纹都当成首次连接来询问。',
    )
  ) {
    return;
  }
  try {
    await api.resetHostTrust(host.id);
    toast('已重置指纹，下次连接会重新询问');
    await loadHostTrust(host.id);
  } catch (error) {
    toast('重置失败：' + (error.message || '未知错误'));
  }
});

$('host-allow-untrusted')?.addEventListener('change', () => {
  const warning = $('host-cert-warning');
  if (warning) warning.hidden = !$('host-allow-untrusted').checked;
});

$('host-type').addEventListener('change', () => {
  const type = $('host-type').value;
  const port = Number($('host-port').value);
  // Only rewrite the port when it is still another type's default, so a port
  // the user typed deliberately is never overwritten.
  const otherDefaults = Object.entries(TYPE_DEFAULT_PORT)
    .filter(([key]) => key !== type)
    .map(([, value]) => value);
  if (otherDefaults.includes(port) || !port) $('host-port').value = String(TYPE_DEFAULT_PORT[type] ?? 3389);
  syncTypeUi(type);
});

$('form-host').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = $('host-form-error');
  errorEl.hidden = true;

  const payload = {
    type: $('host-type').value,
    name: $('host-name').value,
    host: $('host-host').value,
    port: Number($('host-port').value),
    username: $('host-username').value,
    group: $('host-group').value,
    tags: $('host-tags').value.split(',').map((tag) => tag.trim()).filter(Boolean),
    notes: $('host-notes').value,
    favorite: $('host-favorite').checked,
    // Empty means "follow the app setting"; the store drops the field then.
    rdpEngine: $('host-type').value === 'rdp' ? $('host-engine').value : '',
    // Per-host, off by default: only the guacd engine reads it, and only when
    // the user ticked the box for this machine.
    allowUntrustedCert: $('host-type').value === 'rdp' ? $('host-allow-untrusted').checked : false,
  };

  try {
    let hostId = editingHost?.id ?? null;
    if (editingHost) {
      await api.updateHost(editingHost.id, payload);
    } else {
      const created = await api.createHost(payload);
      hostId = created.host.id;
    }

    // A secret typed here goes straight into the encrypted vault; the inventory
    // only ever stores the resulting reference. The kind (password or private
    // key) decides how the gateway authenticates.
    const kind = $('host-cred-kind').value === 'privateKey' ? 'privateKey' : 'password';
    let secret = kind === 'privateKey' ? $('host-key').value : $('host-secret').value;
    if (kind === 'privateKey' && secret.length > 0) {
      // One vault entry holds both parts: the key material and (optionally) the
      // passphrase that unlocks it. Stored as JSON so the gateway can tell them
      // apart without guessing.
      secret = JSON.stringify({ privateKey: secret.trim(), passphrase: $('host-key-pass').value });
    }
    if (secret.length > 0 && hostId) {
      // The vault is always ready; a failure here is a real vault problem and the
      // server's message says which file to look at.
      const stored = await api.setCredential({
        kind,
        label: payload.name,
        secret,
        ref: editingHost?.credentialRef || undefined,
      });
      await api.updateHost(hostId, { credentialRef: stored.credentialRef });
      editingHost = editingHost ? { ...editingHost, credentialRef: stored.credentialRef } : editingHost;
    }

    $('host-secret').value = '';
    $('host-key').value = '';
    $('host-key-pass').value = '';
    closeDialog('dialog-host');
    // Saving a host may have written a credential, so the badge has to be
    // recomputed here: it used to be filled only at boot and in the settings
    // dialog, and showed a stale count right after "新增主机".
    await refreshHosts();
    void refreshVaultStatus();
    toast(editingHost ? '已保存' : '已新增主机');
  } catch (error) {
    errorEl.textContent = error.message || '保存失败';
    errorEl.hidden = false;
  }
});

// ---- settings

async function openSettingsDialog() {
  const { settings } = await api.settings();
  state.settings = settings;
  $('set-rdp-engine').value = settings.rdpEngine ?? 'wasm';
  $('set-guacd-host').value = settings.guacdHost;
  $('set-guacd-port').value = String(settings.guacdPort);
  $('set-rdp-width').value = String(settings.rdpWidth);
  $('set-rdp-height').value = String(settings.rdpHeight);
  $('set-rdp-depth').value = String(settings.rdpColorDepth);
  $('set-rdp-resize').value = settings.rdpResizeMethod;
  $('set-reconnect-base').value = String(settings.reconnectBaseDelayMs ?? 1000);
  $('set-reconnect-max').value = String(settings.reconnectMaxDelayMs ?? 30000);
  $('set-reconnect-attempts').value = String(settings.reconnectMaxAttempts ?? 6);
  $('set-theme').value = theme.mode();
  renderThemeHint();
  await refreshVaultPolicy();
  $('settings-error').hidden = true;
  openDialog('dialog-settings');
}

$('form-settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const { settings } = await api.saveSettings({
      rdpEngine: $('set-rdp-engine').value,
      guacdHost: $('set-guacd-host').value,
      guacdPort: Number($('set-guacd-port').value),
      rdpWidth: Number($('set-rdp-width').value),
      rdpHeight: Number($('set-rdp-height').value),
      rdpColorDepth: Number($('set-rdp-depth').value),
      rdpResizeMethod: $('set-rdp-resize').value,
      reconnectBaseDelayMs: Number($('set-reconnect-base').value),
      reconnectMaxDelayMs: Number($('set-reconnect-max').value),
      reconnectMaxAttempts: Number($('set-reconnect-attempts').value),
    });
    state.settings = settings;
    closeDialog('dialog-settings');
    renderGuacdChip();
    toast('设置已保存（新连接生效）');
  } catch (error) {
    $('settings-error').textContent = (error.payload?.details ?? [error.message]).join('；');
    $('settings-error').hidden = false;
  }
});

// ---- appearance (client-side only: nothing here reaches the server)

const THEME_SOURCE_TEXT = {
  host: '宿主主题',
  system: '系统偏好（未检测到宿主主题信号）',
  manual: '手动指定',
};

function renderThemeHint() {
  // Keeps the select honest while the dialog is open: the host can change
  // the theme at any moment, and the control must follow it.
  const select = $('set-theme');
  if (select && select.value !== theme.mode()) select.value = theme.mode();
  const hint = $('set-theme-hint');
  if (!hint) return;
  const current = theme.current() === 'light' ? '浅色' : '深色';
  const from = THEME_SOURCE_TEXT[theme.source()] ?? '系统偏好';
  hint.textContent = '当前生效：' + current + '（来源：' + from + '）';
}

$('set-theme').addEventListener('change', (event) => {
  theme.setMode(event.target.value);
  renderThemeHint();
});

theme.subscribe(() => renderThemeHint());

// ---- vault

/**
 * The vault has no lock state (user decision 2026-12-12): it opens itself at
 * startup from a key file in the data directory, so there is no unlock dialog,
 * no password and no "locked" rendering anywhere. The chip only shows readiness
 * and the number of stored credentials.
 */
async function refreshVaultStatus() {
  try {
    state.vault = await api.vaultStatus();
  } catch (error) {
    state.vault = { ready: false, credentialCount: 0, message: error.payload?.message || error.message };
  }
  renderVaultChip();
  return state.vault;
}

// ---- import / export

$('btn-export').addEventListener('click', async () => {
  const payload = await api.exportHosts();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'hosts-export.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

function openImportDialog() {
  $('import-json').value = '';
  $('import-result').textContent = '';
  openDialog('dialog-import');
}

$('form-import').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const payload = JSON.parse($('import-json').value);
    const result = await api.importHosts(payload);
    $('import-result').textContent =
      '新增 ' + result.added + '，跳过重复 ' + result.skipped + '，失败 ' + result.failed.length +
      (result.failed.length ? '（' + result.failed.map((item) => '#' + item.index + ' ' + item.reason).join('；') + '）' : '');
    await refreshHosts();
  } catch (error) {
    $('import-result').textContent = '导入失败：' + error.message;
  }
});

// ------------------------------------------------------------------ chrome

function renderGuacdChip() {
  const settings = state.settings;
  $('guacd-label').textContent = settings ? settings.guacdHost + ':' + settings.guacdPort : '未配置';
}

function renderVaultChip() {
  const chip = $('btn-vault');
  const status = state.vault || {};
  // A chip only ever states the truth: how many credentials are stored, or that
  // the vault file itself cannot be read (a real problem, not a lock).
  if (status.ready !== false) {
    chip.textContent = '凭据库：' + (status.credentialCount || 0) + ' 条';
    chip.classList.add('chip-ok', 'chip-static');
    chip.classList.remove('chip-warn');
    chip.removeAttribute('title');
    return;
  }
  chip.textContent = '凭据库：不可用';
  chip.classList.add('chip-warn', 'chip-static');
  chip.classList.remove('chip-ok');
  chip.title = status.message || '凭据库文件无法读取';
}

// ---- vault block in the settings panel (read-only description)

/**
 * The block explains where the key lives and how many credentials are stored.
 * It has no controls: there is no password to change and no mode to switch.
 */
async function refreshVaultPolicy() {
  const status = await refreshVaultStatus();
  const line = $('vault-mode-line');
  if (line) {
    line.textContent = status.ready === false
      ? '凭据库：不可用'
      : '凭据库：已就绪，共 ' + (status.credentialCount || 0) + ' 条凭据';
  }
  const warning = $('vault-mode-warning');
  if (warning) {
    // Only shown when the vault file cannot be opened, with the file to look at.
    warning.hidden = status.ready !== false;
    warning.textContent = status.message || '';
  }
  const note = $('vault-policy-status');
  if (note && status.ready !== false) {
    note.textContent = '密钥文件：' + (status.keyfilePresent ? 'vault.key 存在于数据目录' : '尚未生成（下次写入凭据时创建）');
  }
  return status;
}

let toastTimer = null;
function toast(message) {
  const el = $('session-toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('visible');
    el.textContent = '';
  }, 4000);
  console.info('[ui] ' + message);
}

function showError(error) {
  console.error(error);
  toast(error?.message ?? String(error));
}

// ------------------------------------------------------------ tab restoration

/**
 * After a page reload the gateway may still hold sessions opened by the earlier
 * page. They are dead from the page's point of view, so offer to rebuild them
 * instead of silently dropping the tabs.
 */
function renderRestoreBanner() {
  const banner = $('restore-banner');
  if (!banner) return;
  const restorable = (state.restorable ?? []).filter((entry) => !state.sessions.has(entry.id));
  if (!restorable.length) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  $('restore-text').textContent =
    '上次有 ' + restorable.length + ' 个未关闭的会话：' + restorable.map((entry) => entry.label).join('、');
}

/** Rebuild one session from the gateway's record (connection is re-established). */
async function restoreSession(entry) {
  // Consume the entry first, so the banner shrinks as tabs come back.
  state.restorable = (state.restorable ?? []).filter((row) => row.id !== entry.id);
  const host = state.hosts.find((row) => row.id === entry.hostId) ?? null;
  if (!host) {
    toast('主机已删除，无法恢复「' + entry.label + '」');
    await api.closeSession(entry.id).catch(() => undefined);
    return;
  }
  // A persisted entry has no live session behind it: create a fresh one on the
  // same host, keeping the label the user had.
  let created = null;
  if (entry.rebuilt) {
    try {
      created =
        entry.type === 'ssh'
          ? await api.connectSsh({ hostId: entry.hostId })
          : entry.type === 'vnc'
            ? await api.connectVnc({ hostId: entry.hostId })
            : await api.connectRdp({
                hostId: entry.hostId,
                engine: engineFor(host),
              });
    } catch (error) {
      toast('无法恢复「' + (entry.label || host.name) + '」：' + error.message);
      await discardRestoredEntry(entry);
      return;
    }
    if (entry.label) api.renameSession(created.sessionId, entry.label).catch(() => undefined);
  }

  const session = {
    id: created ? created.sessionId : entry.id,
    hostId: entry.hostId,
    kind: entry.type,
    label: entry.label || host.name,
    status: 'connecting',
    errorText: '',
    reconnectNote: '',
    controller: null,
    view: null,
    engine: entry.type === 'rdp' ? created?.engine ?? engineFor(host) : undefined,
    destination: host.host + ':' + host.port,
    username: host.username ?? '',
    width: created?.width ?? entry.width,
    height: created?.height ?? entry.height,
  };
  state.sessions.set(session.id, session);

  if (session.kind === 'ssh') {
    session.view = createSshView({
      container: $('ssh-terminals'),
      onStatus: (kind, text) => {
        session.errorText = kind === 'error' ? text : '';
        session.status =
          kind === 'ok' ? 'connected' : kind === 'error' || kind === 'warn' ? 'failed' : 'connecting';
        refreshHostStatus(session.hostId);
        renderTabs();
        updateReconnectBar();
      },
      onDropped: () => startReconnect(session),
      // The remote shell ended on purpose (exit / Ctrl-D): end the session and
      // drop its tab instead of reconnecting into a new one.
      onEnded: () => endSessionAtRemote(session),
    });
  } else if (session.kind === 'vnc') {
    session.view = makeVncView(session);
  } else {
    session.view = makeRdpView(session);
  }

  activateSession(session.id);

  if (created) {
    // Freshly created session: connect directly with the ticket just issued.
    try {
      const url = 'ws://' + location.host + created.tunnelPath;
      if (session.kind === 'ssh') {
        await session.view.connect({ tunnelUrl: url, ticket: created.ticket });
      } else if (session.kind === 'vnc') {
        await session.view.connect({ tunnelUrl: url, ticket: created.ticket });
      } else {
        await connectRdpTransport(session, session.view, created);
        fitSession(session);
      }
      session.status = 'connected';
      refreshHostStatus(session.hostId);
    } catch (error) {
      session.status = 'failed';
      session.errorText = error.message;
      refreshHostStatus(session.hostId);
    }
    renderTabs();
    return;
  }

  // Live session from a page reload: reuse its id and retry immediately.
  startReconnect(session, { immediate: true });
}

/** Remove one restored entry from the banner (after a failed rebuild). */
async function discardRestoredEntry(entry) {
  state.restorable = (state.restorable ?? []).filter((row) => row.id !== entry.id);
  if (!entry.rebuilt) await api.closeSession(entry.id).catch(() => undefined);
  renderRestoreBanner();
}

async function restoreAllSessions() {
  const restorable = (state.restorable ?? []).filter((entry) => !state.sessions.has(entry.id));
  for (const entry of restorable) {
    await restoreSession(entry);
  }
  renderRestoreBanner();
}

async function discardRestoredSessions() {
  const restorable = (state.restorable ?? []).filter((entry) => !state.sessions.has(entry.id));
  for (const entry of restorable) {
    // Only live sessions exist server-side; persisted-only rows just vanish.
    if (!entry.rebuilt) await api.closeSession(entry.id).catch(() => undefined);
  }
  state.restorable = [];
  // Remove the persisted tab list too, otherwise the banner returns next reload.
  await api.clearRestoredSessions().catch(() => undefined);
  renderRestoreBanner();
  toast('已清理上次的会话记录');
}

// --------------------------------------------------------------- bootstrap

async function boot() {
  try {
    const [{ settings }, sessionsResponse, vaultStatus] = await Promise.all([
      api.settings(),
      api.sessions(),
      api.vaultStatus(),
    ]);
    state.settings = settings;
    state.vault = vaultStatus;
    renderGuacdChip();
    renderVaultChip();

    await refreshHosts();

    // Two differentrestore cases share one banner:
    //  - page reload: the gateway still holds the session, so the id is reusable
    //  - service restart: only sessions.json survived, so the tab has to be
    //    rebuilt as a brand-new session on the same host
    const live = sessionsResponse.sessions ?? [];
    const persisted = sessionsResponse.restored ?? [];
    state.restorable = live
      .map((entry) => ({ ...entry, rebuilt: false }))
      .concat(persisted.filter((entry) => !live.some((s) => s.id === entry.id)).map((entry) => ({ ...entry, rebuilt: true })));
    renderRestoreBanner();

    // Session status events keep cards and tabs in sync with the backend.
    const events = new EventSource('/api/events');
    events.addEventListener('session', (event) => {
      const payload = JSON.parse(event.data);
      const session = state.sessions.get(payload.session.id);
      if (session && payload.session.status) {
        session.status = payload.session.status;
        if (payload.session.error?.message) session.errorText = payload.session.error.message;
        refreshHostStatus(session.hostId);
        renderTabs();
      }
    });

    // A host identity question (SSH host key / RDP certificate) raised by the
    // gateway while the connection is paused.
    events.addEventListener('trust', (event) => {
      try {
        handleTrustEvent(JSON.parse(event.data));
      } catch {
        // A malformed frame must not break the event stream.
      }
    });
  } catch (error) {
    showError(error);
  }
}

/**
 * Debug/test affordance: drop the active session's tunnel the way a network
 * failure would, so auto-reconnect can be exercised without unplugging cables.
 * Also handy when a connection looks wedged.
 */
window.__airterm = {
  dropActive() {
    const session = activeSession();
    if (!session?.view) return false;
    if (typeof session.view.simulateDrop === 'function') session.view.simulateDrop();
    else session.view.drop?.();
    return true;
  },
  dumpActive(maxLines = 300) {
    const session = activeSession();
    return session?.view?.dumpBuffer?.(maxLines) ?? '';
  },
  theme: {
    mode: () => theme.mode(),
    set: (mode) => theme.setMode(mode),
    current: () => theme.current(),
    source: () => theme.source(),
    host: () => theme.hostTheme(),
    hasHostSignal: () => theme.hasHostSignal(),
    bridge: () => theme.bridge(),
  },
  suspend: () => suspendSessions(),
  resume: () => resumeSessions(),
  suspended: () => state.suspended.length,
  sessions() {
    return [...state.sessions.values()].map((session) => ({
      id: session.id,
      kind: session.kind,
      label: session.label,
      status: session.status,
      note: session.reconnectNote,
      attempts: session.controller?.attemptCount ?? 0,
      engine: session.engine ?? null,
    }));
  },
  /** Counters of the active session's view (keys/mouse actually sent). */
  viewDebug() {
    const session = activeSession();
    return session?.view?.debug ?? null;
  },
};

// A hidden page rots: throttled timers, frozen renderer, dead-looking tunnel.
// Release both sides on the way out and rebuild on the way back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void suspendSessions();
  else void resumeSessions();
});

void boot();
