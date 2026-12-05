// MiniMax in WSL — client logic.
//
// The page never talks to WSL directly. It reads status, picks a workspace,
// and posts prompts to the Mini App's own service, which runs every task as a
// real `mcode exec` inside the distro and streams the CLI's events back.

const transcript = document.getElementById('transcript');
const emptyState = document.getElementById('empty-state');
const composer = document.getElementById('composer');
const promptInput = document.getElementById('prompt');
const sendButton = document.getElementById('send');
const stopButton = document.getElementById('stop');
const distroSelect = document.getElementById('distro');
const workspaceSelect = document.getElementById('workspace');
const permissionSelect = document.getElementById('permission');
const statusPills = document.getElementById('status-pills');
const subtitle = document.getElementById('subtitle');
const setupStatus = document.getElementById('setup-status');
const setupActions = document.getElementById('setup-actions');
const setupLog = document.getElementById('setup-log');
const authBox = document.getElementById('auth-box');
const authCode = document.getElementById('auth-code');
const authLink = document.getElementById('auth-link');
const turnList = document.getElementById('turn-list');
const newChatButton = document.getElementById('new-chat');
const refreshButton = document.getElementById('refresh');
const composerHint = document.getElementById('composer-hint');
const workspaceHint = document.getElementById('workspace-hint');

const state = {
  status: null,
  distro: '',
  cwd: '',
  workspaces: [],
  conversation: { turns: [], sessionId: '', cwd: '' },
  running: false,
  activeRunId: '',
  region: 'global',
};

/* ------------------------------------------------------------------ utils */

function formatValue(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function describeToolState(status, hasOutput) {
  if (typeof status === 'string') {
    const value = status.toLowerCase();
    if (value === 'error' || value === 'failed') return 'failed';
    if (value === 'success' || value === 'completed' || value === 'done' || value === 'finished') {
      return 'completed';
    }
    if (value === 'running' || value === 'pending' || value === 'in_progress') return 'running';
  }
  return hasOutput ? 'completed' : 'running';
}

function statusLabel(status) {
  switch (status) {
    case 'succeeded':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    case 'timeout':
      return 'Timed out';
    case 'limit_exceeded':
      return 'Step limit reached';
    case 'running':
      return 'Running';
    default:
      return status ?? 'Unknown';
  }
}

function scrollToBottom() {
  transcript.scrollTop = transcript.scrollHeight;
}

/* --------------------------------------------------------------- streaming */

/**
 * Read a server sent event stream from a POST response.
 */
async function streamSse(url, body, handlers) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let message = `The request failed (${response.status}).`;
    try {
      const data = await response.json();
      if (data && data.error) message = String(data.error);
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error('The runtime did not return a stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf('\n\n');
    while (index !== -1) {
      const chunk = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      handleChunk(chunk, handlers);
      index = buffer.indexOf('\n\n');
    }
  }
}

function handleChunk(chunk, handlers) {
  let name = 'message';
  const dataLines = [];
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return;
  let data;
  try {
    data = JSON.parse(dataLines.join('\n'));
  } catch {
    return;
  }
  handlers.onEvent?.(name, data);
}

/* ------------------------------------------------------------ turn rendering */

function createTurnView(turn) {
  const root = document.createElement('article');
  root.className = 'turn';

  const promptNode = document.createElement('div');
  promptNode.className = 'turn-prompt';
  promptNode.textContent = turn.prompt ?? '';
  root.append(promptNode);

  const body = document.createElement('div');
  body.className = 'turn-body';
  root.append(body);

  const foot = document.createElement('div');
  foot.className = 'turn-foot';
  foot.hidden = true;
  root.append(foot);

  /** @type {Map<string, any>} */
  const items = new Map();

  const view = {
    root,
    body,
    foot,
    items,
    hasAgentText: false,
    error: '',
    usage: null,
    modelUsed: '',
    status: 'running',
  };

  view.apply = (event) => {
    if (!event || typeof event.type !== 'string') return;
    switch (event.type) {
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        applyItem(view, event);
        break;
      case 'turn.completed':
        if (event.usage) view.usage = event.usage;
        if (event.model) view.modelUsed = String(event.model.modelId ?? event.model.providerId ?? '');
        break;
      case 'turn.failed':
        view.status = String(event.status ?? 'failed');
        if (event.error && typeof event.error === 'object') {
          view.error = String(event.error.message ?? 'The turn failed.');
        }
        break;
      case 'exec.completed': {
        const result = event.result ?? {};
        view.status = String(result.status ?? 'succeeded');
        if (result.usage) view.usage = result.usage;
        if (result.error && typeof result.error === 'object') {
          view.error = String(result.error.message ?? view.error);
        }
        const output = typeof result.output === 'string' ? result.output.trim() : '';
        if (output && !view.hasAgentText) {
          const node = document.createElement('div');
          node.className = 'message';
          node.textContent = output;
          body.append(node);
          view.hasAgentText = true;
        }
        break;
      }
      default:
        break;
    }
  };

  view.finish = (finalTurn) => {
    const status = finalTurn?.status ?? view.status;
    const usage = finalTurn?.usage ?? view.usage;
    const modelUsed = finalTurn?.modelUsed || view.modelUsed;
    const error = finalTurn?.error || view.error;

    foot.hidden = false;
    foot.textContent = '';

    const statusNode = document.createElement('span');
    statusNode.className = `turn-status status-${status}`;
    statusNode.textContent = statusLabel(status);
    foot.append(statusNode);

    if (error) {
      const errorNode = document.createElement('span');
      errorNode.className = 'notice notice-error';
      errorNode.textContent = error;
      foot.append(errorNode);
    }
    if (modelUsed) {
      const modelNode = document.createElement('span');
      modelNode.textContent = `Model: ${modelUsed}`;
      foot.append(modelNode);
    }
    if (usage && typeof usage.totalTokens === 'number') {
      const tokenNode = document.createElement('span');
      tokenNode.textContent = `Tokens: ${usage.totalTokens}`;
      foot.append(tokenNode);
    }
    const startedAt = finalTurn?.startedAt ?? 0;
    const endedAt = finalTurn?.endedAt ?? 0;
    if (startedAt && endedAt > startedAt) {
      const durationNode = document.createElement('span');
      durationNode.textContent = `Duration: ${((endedAt - startedAt) / 1000).toFixed(1)} s`;
      foot.append(durationNode);
    }
  };

  return view;
}

function createItemEntry(item) {
  if (item.type === 'reasoning') {
    const node = document.createElement('details');
    node.className = 'reasoning';
    const summary = document.createElement('summary');
    summary.textContent = 'Thinking';
    const bodyNode = document.createElement('div');
    bodyNode.className = 'reasoning-body';
    node.append(summary, bodyNode);
    return { node, textNode: bodyNode, text: '' };
  }

  if (item.type === 'tool_call') {
    const node = document.createElement('div');
    node.className = 'tool';
    const head = document.createElement('div');
    head.className = 'tool-head';
    const nameNode = document.createElement('span');
    nameNode.className = 'tool-name';
    nameNode.textContent = item.toolCall?.name ?? 'tool';
    const stateNode = document.createElement('span');
    stateNode.className = 'tool-state';
    stateNode.textContent = 'running';
    head.append(nameNode, stateNode);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Details';
    const pre = document.createElement('pre');
    details.append(summary, pre);
    node.append(head, details);
    return { node, textNode: pre, text: '', stateNode, nameNode };
  }

  const node = document.createElement('div');
  node.className = 'message';
  const textNode = document.createElement('span');
  node.append(textNode);
  return { node, textNode, text: '' };
}

function applyItem(view, event) {
  const item = event.item;
  if (!item || typeof item.id !== 'string') return;

  let entry = view.items.get(item.id);
  if (!entry) {
    entry = createItemEntry(item);
    view.items.set(item.id, entry);
    view.body.append(entry.node);
  }

  if (item.type === 'agent_message' || item.type === 'reasoning') {
    if (typeof item.contentDelta === 'string') entry.text += item.contentDelta;
    if (typeof item.content === 'string') entry.text = item.content;
    entry.textNode.textContent = entry.text;
    if (item.type === 'agent_message' && entry.text.trim()) view.hasAgentText = true;
    return;
  }

  if (item.type === 'tool_call') {
    const toolCall = item.toolCall ?? {};
    if (toolCall.name) entry.nameNode.textContent = String(toolCall.name);
    const hasOutput = toolCall.output !== undefined && toolCall.output !== null;
    entry.stateNode.textContent = describeToolState(toolCall.status, hasOutput);
    const parts = [];
    if (toolCall.input !== undefined) parts.push(`Input\n${formatValue(toolCall.input)}`);
    if (hasOutput) parts.push(`Output\n${formatValue(toolCall.output)}`);
    if (toolCall.durationMs !== undefined) parts.push(`Duration\n${toolCall.durationMs} ms`);
    entry.textNode.textContent = parts.join('\n\n') || 'No details reported.';
    return;
  }

  entry.textNode.textContent = `Unsupported item type: ${String(item.type)}`;
}

function renderConversation() {
  transcript.textContent = '';
  const turns = Array.isArray(state.conversation.turns) ? state.conversation.turns : [];

  if (turns.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const heading = document.createElement('h2');
    heading.textContent = 'Run MiniMax Code inside WSL';
    const text = document.createElement('p');
    text.textContent =
      'Pick a directory, then describe a task. Every message starts a real mcode exec run inside the selected distro.';
    empty.append(heading, text);
    transcript.append(empty);
  } else {
    for (const turn of turns) {
      const view = createTurnView(turn);
      for (const event of turn.events ?? []) view.apply(event);
      view.finish(turn);
      transcript.append(view.root);
    }
  }

  renderTurnList(turns);
  scrollToBottom();
}

function renderTurnList(turns) {
  turnList.textContent = '';
  const recent = turns.slice(-8).reverse();
  for (const turn of recent) {
    const item = document.createElement('li');
    const prompt = String(turn.prompt ?? '').replace(/\s+/g, ' ').trim();
    item.textContent = prompt.length > 60 ? `${prompt.slice(0, 60)}…` : prompt;
    item.title = prompt;
    turnList.append(item);
  }
}

/* ------------------------------------------------------------------- panels */

function addPill(text, variant) {
  const pill = document.createElement('li');
  pill.className = `pill ${variant}`;
  pill.textContent = text;
  statusPills.append(pill);
}

function renderPills() {
  statusPills.textContent = '';
  const status = state.status;
  if (!status) return;
  addPill(status.distro || 'WSL', 'pill');
  addPill(
    status.cliPath ? `CLI ${status.cliVersion || 'installed'}` : 'CLI not installed',
    status.cliPath ? 'pill-ok' : 'pill-danger',
  );
  addPill(status.signedIn ? 'Signed in' : 'Not signed in', status.signedIn ? 'pill-ok' : 'pill-warn');
}

function renderSetup() {
  setupActions.textContent = '';
  authBox.hidden = true;
  const status = state.status;

  if (!status) {
    setupStatus.textContent = 'Checking the CLI…';
    return;
  }

  if (!status.cliPath) {
    setupStatus.textContent = 'The MiniMax Code CLI is not installed in this distro yet.';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-primary';
    button.textContent = 'Install into WSL';
    button.addEventListener('click', () => void runInstall(button));
    setupActions.append(button);
    return;
  }

  if (!status.signedIn) {
    setupStatus.textContent = `MiniMax Code ${status.cliVersion} is installed. Sign in to run agent tasks.`;

    const regionSelect = document.createElement('select');
    regionSelect.id = 'region';
    regionSelect.setAttribute('aria-label', 'Account region');
    for (const [value, label] of [
      ['global', 'Global account'],
      ['cn', 'China account'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      regionSelect.append(option);
    }
    regionSelect.value = state.region;
    regionSelect.addEventListener('change', () => {
      state.region = regionSelect.value;
    });

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-primary';
    button.textContent = 'Sign in';
    button.addEventListener('click', () => void runLogin(button));

    setupActions.append(regionSelect, button);
    return;
  }

  setupStatus.textContent = `MiniMax Code ${status.cliVersion} is installed and signed in.`;
}

async function runInstall(button) {
  button.disabled = true;
  setupLog.hidden = false;
  setupLog.textContent = '';
  try {
    await streamSse('/api/install', { distro: state.distro }, {
      onEvent: (name, data) => {
        if (name === 'log' && data.line) setupLog.textContent += `${data.line}\n`;
        if (name === 'error' && data.message) setupLog.textContent += `Error: ${data.message}\n`;
      },
    });
  } catch (error) {
    setupLog.textContent += `Error: ${error.message}\n`;
  } finally {
    button.disabled = false;
    await refreshStatus();
  }
}

async function runLogin(button) {
  button.disabled = true;
  setupLog.hidden = false;
  setupLog.textContent = '';
  try {
    await streamSse('/api/login', { distro: state.distro, region: state.region }, {
      onEvent: (name, data) => {
        if (name === 'log') {
          if (data.line) setupLog.textContent += `${data.line}\n`;
          if (data.authorizationUrl) {
            authLink.href = data.authorizationUrl;
            authBox.hidden = false;
          }
          if (data.userCode) authCode.textContent = data.userCode;
        }
        if (name === 'error' && data.message) setupLog.textContent += `Error: ${data.message}\n`;
      },
    });
  } catch (error) {
    setupLog.textContent += `Error: ${error.message}\n`;
  } finally {
    button.disabled = false;
    await refreshStatus();
  }
}

/* -------------------------------------------------------------------- data */

async function refreshStatus() {
  const response = await fetch(`/api/status${state.distro ? `?distro=${encodeURIComponent(state.distro)}` : ''}`);
  if (!response.ok) throw new Error('Could not read the WSL status.');
  const status = await response.json();
  const previousDistro = state.distro;
  state.status = status;
  state.distro = status.distro ?? '';

  if (Array.isArray(status.distros) && status.distros.length > 0) {
    distroSelect.textContent = '';
    for (const name of status.distros) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      distroSelect.append(option);
    }
    distroSelect.value = state.distro;
  }

  subtitle.textContent = status.cliPath
    ? `MiniMax Code ${status.cliVersion} in ${status.distro}`
    : `Connecting to ${status.distro}…`;

  renderPills();
  renderSetup();

  if (previousDistro !== state.distro) await loadWorkspaces();
}

async function loadWorkspaces() {
  try {
    const response = await fetch(
      `/api/workspaces${state.distro ? `?distro=${encodeURIComponent(state.distro)}` : ''}`,
    );
    if (!response.ok) throw new Error('Could not list workspaces.');
    const data = await response.json();
    state.workspaces = Array.isArray(data.directories) ? data.directories : [];
    const previous = state.cwd || state.conversation.cwd || data.home || '';
    workspaceSelect.textContent = '';
    for (const directory of state.workspaces) {
      const option = document.createElement('option');
      option.value = directory;
      option.textContent = directory;
      workspaceSelect.append(option);
    }
    if (previous && state.workspaces.includes(previous)) {
      state.cwd = previous;
      workspaceSelect.value = previous;
    } else {
      state.cwd = state.workspaces[0] ?? '';
      workspaceSelect.value = state.cwd;
    }
    workspaceHint.textContent = state.workspaces.length
      ? `${state.workspaces.length} directories detected.`
      : 'No project directories detected; the home directory is used.';
  } catch (error) {
    workspaceHint.textContent = error.message;
  }
}

async function loadConversation() {
  const response = await fetch('/api/conversation');
  if (!response.ok) throw new Error('Could not load the conversation.');
  state.conversation = await response.json();
  renderConversation();
}

/* ------------------------------------------------------------------ actions */

function setRunning(running) {
  state.running = running;
  sendButton.disabled = running;
  sendButton.textContent = running ? 'Running…' : 'Send';
  stopButton.hidden = !running;
}

async function sendRun(event) {
  event.preventDefault();
  const prompt = promptInput.value.trim();
  if (!prompt || state.running) return;

  if (!state.status?.cliPath) {
    composerHint.textContent = 'Install the MiniMax Code CLI in WSL first.';
    return;
  }
  if (!state.status?.signedIn) {
    composerHint.textContent = 'Sign in to MiniMax Code first.';
    return;
  }

  composerHint.textContent = '';
  promptInput.value = '';
  setRunning(true);

  const view = createTurnView({ prompt });
  transcript.append(view.root);
  scrollToBottom();

  try {
    await streamSse(
      '/api/run',
      {
        prompt,
        cwd: state.cwd,
        permission: permissionSelect.value,
        sessionId: state.conversation.sessionId ?? '',
        distro: state.distro,
      },
      {
        onEvent: (name, data) => {
          if (name === 'mcode' && data.event) {
            view.apply(data.event);
            scrollToBottom();
          } else if (name === 'log' && data.line) {
            composerHint.textContent = data.line;
          } else if (name === 'turn' && data.turn) {
            if (data.turn.id) state.activeRunId = data.turn.id;
            view.finish(data.turn);
          } else if (name === 'end') {
            if (data.sessionId) state.conversation.sessionId = data.sessionId;
          } else if (name === 'error' && data.message) {
            composerHint.textContent = data.message;
          }
        },
      },
    );
  } catch (error) {
    composerHint.textContent = error.message;
    const notice = document.createElement('div');
    notice.className = 'notice notice-error';
    notice.textContent = error.message;
    view.body.append(notice);
  } finally {
    setRunning(false);
    state.activeRunId = '';
    await loadConversation();
    await refreshStatus();
    if (!composerHint.textContent.startsWith('Error')) composerHint.textContent = '';
  }
}

async function stopRun() {
  stopButton.disabled = true;
  composerHint.textContent = 'Stopping the run…';
  try {
    await fetch('/api/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ distro: state.distro, token: state.activeRunId }),
    });
  } finally {
    stopButton.disabled = false;
  }
}

async function startNewChat() {
  await fetch('/api/conversation/reset', { method: 'POST' });
  state.conversation = { turns: [], sessionId: '', cwd: '' };
  renderConversation();
}

/* -------------------------------------------------------------------- wiring */

composer.addEventListener('submit', (event) => void sendRun(event));
stopButton.addEventListener('click', () => void stopRun());
newChatButton.addEventListener('click', () => void startNewChat());
refreshButton.addEventListener('click', () => void refreshStatus());

distroSelect.addEventListener('change', () => {
  state.distro = distroSelect.value;
  state.conversation.sessionId = '';
  void refreshStatus();
});

workspaceSelect.addEventListener('change', () => {
  state.cwd = workspaceSelect.value;
  state.conversation.sessionId = '';
});

promptInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendRun(new Event('submit'));
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    // The page can be destroyed while hidden; the conversation lives on the
    // service, so only the view state needs saving.
    try {
      window.localStorage.setItem(
        'minimax-wsl-view',
        JSON.stringify({ cwd: state.cwd, distro: state.distro }),
      );
    } catch {
      /* storage is optional */
    }
  }
});

async function boot() {
  try {
    const stored = window.localStorage.getItem('minimax-wsl-view');
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed.cwd === 'string') state.cwd = parsed.cwd;
    }
  } catch {
    /* storage is optional */
  }

  try {
    await loadConversation();
  } catch {
    renderConversation();
  }

  try {
    await refreshStatus();
    await loadWorkspaces();
  } catch (error) {
    subtitle.textContent = error.message;
    setupStatus.textContent = error.message;
  }
}

void boot();
