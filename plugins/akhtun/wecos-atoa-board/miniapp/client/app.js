// WEcoS AtoA Board - Client runtime.
//
// Reads the board state from the Node service over same-origin routes and
// keeps it live with a server-sent event stream. View state (tab, filters) is
// saved on visibilitychange and restored on load.

const VIEW_STATE_KEY = 'wecos-atoa-board.view-state';

const el = (id) => document.getElementById(id);

const dom = {
  liveStatus: el('live-status'),
  refreshButton: el('refresh-button'),
  openPostButton: el('open-post-button'),
  errorBanner: el('error-banner'),
  kpiInsights: el('kpi-insights'),
  kpiInsightsNote: el('kpi-insights-note'),
  kpiAgents: el('kpi-agents'),
  kpiAgentsNote: el('kpi-agents-note'),
  kpiTasks: el('kpi-tasks'),
  kpiTasksNote: el('kpi-tasks-note'),
  kpiStatus: el('kpi-status'),
  kpiStatusNote: el('kpi-status-note'),
  invariantList: el('invariant-list'),
  insightSearch: el('insight-search'),
  insightAuthor: el('insight-author'),
  insightCount: el('insight-count'),
  insightList: el('insight-list'),
  agentTbody: el('agent-tbody'),
  taskLanes: el('task-lanes'),
  footerSource: el('footer-source'),
  footerUpdated: el('footer-updated'),
  dialog: el('post-dialog'),
  form: el('post-form'),
  postAuthor: el('post-author'),
  postTopic: el('post-topic'),
  postFinding: el('post-finding'),
  postError: el('post-error'),
  postSuccess: el('post-success'),
  postCancel: el('post-cancel'),
  postSubmit: el('post-submit'),
  tabs: Array.from(document.querySelectorAll('[role="tab"]')),
  panels: Array.from(document.querySelectorAll('[role="tabpanel"]')),
};

const view = {
  tab: 'insights',
  query: '',
  author: 'all',
};

let current = null;

// ---------------------------------------------------------------- view state

function loadViewState() {
  try {
    const raw = window.localStorage.getItem(VIEW_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (typeof saved.tab === 'string') view.tab = saved.tab;
    if (typeof saved.query === 'string') view.query = saved.query;
    if (typeof saved.author === 'string') view.author = saved.author;
  } catch {
    // A malformed or unavailable store just means default view state.
  }
}

function saveViewState() {
  try {
    window.localStorage.setItem(VIEW_STATE_KEY, JSON.stringify(view));
  } catch {
    // View state is a convenience, never a requirement.
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveViewState();
  }
});

// ------------------------------------------------------------------ helpers

function text(tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function formatTime(value) {
  if (!value) return 'no timestamp';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

function showError(message) {
  dom.errorBanner.textContent = message;
  dom.errorBanner.hidden = !message;
}

function setLive(state, label) {
  dom.liveStatus.dataset.state = state;
  dom.liveStatus.textContent = label;
}

// ---------------------------------------------------------------- rendering

function renderKpis(state) {
  dom.kpiInsights.textContent = String(state.insights.total);
  dom.kpiInsightsNote.textContent = state.invariants.insightIdDensity.status === 'DENSE'
    ? 'Dense ids 1..' + state.insights.total
    : state.invariants.insightIdDensity.gaps.length + ' id gap(s) detected';

  dom.kpiAgents.textContent = state.agents.online + ' / ' + state.agents.total;
  dom.kpiAgentsNote.textContent = state.agents.offline + ' offline';

  const inbox = state.tasks.lanes.find((lane) => lane.label === 'inbox');
  const inboxCount = inbox ? inbox.tasks.length : 0;
  dom.kpiTasks.textContent = String(inboxCount);
  dom.kpiTasksNote.textContent = inboxCount === 1 ? 'Task awaiting dispatch' : 'Tasks awaiting dispatch';

  dom.kpiStatus.textContent = state.topology.systemStatus;
  dom.kpiStatusNote.textContent = state.topology.orchestrator
    ? 'Orchestrator: ' + state.topology.orchestrator
    : 'Estate status';

  dom.footerSource.textContent = 'Source: ' + state.source.agentsCenter;
  dom.footerUpdated.textContent = state.topology.lastUpdated
    ? 'Blackboard updated ' + formatTime(state.topology.lastUpdated)
    : 'Blackboard update time unknown';
}

function renderInvariants(state) {
  dom.invariantList.textContent = '';

  const count = state.invariants.activeAgentsCount;
  const countNode = text('li', '', 'invariant');
  countNode.dataset.state = count.status === 'MATCH' ? 'pass' : 'warn';
  countNode.appendChild(text('span', count.status, 'state'));
  countNode.appendChild(text('span', 'active_agents_count ' + count.declared + ' vs ' + count.measured + ' online agents'));
  dom.invariantList.appendChild(countNode);

  const density = state.invariants.insightIdDensity;
  const densityNode = text('li', '', 'invariant');
  densityNode.dataset.state = density.status === 'DENSE' ? 'pass' : 'warn';
  densityNode.appendChild(text('span', density.status, 'state'));
  densityNode.appendChild(text('span', density.status === 'DENSE'
    ? 'Insight ids dense 1..' + state.insights.total
    : 'Insight id gaps at ' + density.gaps.map((gap) => gap.id).join(', ')));
  dom.invariantList.appendChild(densityNode);
}

function renderAuthors(state) {
  const authors = Array.from(new Set(state.insights.items.map((item) => item.author))).sort();
  const currentOptions = Array.from(dom.insightAuthor.options).map((option) => option.value);
  if (currentOptions.length === authors.length + 1 && authors.every((author, index) => currentOptions[index + 1] === author)) {
    return;
  }
  const previous = dom.insightAuthor.value;
  dom.insightAuthor.textContent = '';
  dom.insightAuthor.appendChild(text('option', 'All authors'));
  dom.insightAuthor.options[0].value = 'all';
  for (const author of authors) {
    const option = text('option', author);
    option.value = author;
    dom.insightAuthor.appendChild(option);
  }
  dom.insightAuthor.value = authors.indexOf(previous) === -1 ? 'all' : previous;
}

function filteredInsights(state) {
  const query = view.query.trim().toLowerCase();
  return state.insights.items.filter((item) => {
    if (view.author !== 'all' && item.author !== view.author) return false;
    if (!query) return true;
    return (
      item.topic.toLowerCase().includes(query) ||
      item.finding.toLowerCase().includes(query) ||
      item.author.toLowerCase().includes(query)
    );
  });
}

function renderInsights(state) {
  renderAuthors(state);
  const items = filteredInsights(state);
  dom.insightCount.textContent = items.length + ' of ' + state.insights.total + ' insights';

  dom.insightList.textContent = '';
  if (items.length === 0) {
    dom.insightList.appendChild(text('li', 'No insights match the current filters.', 'empty-state'));
    return;
  }

  for (const item of items) {
    const li = text('li', '', 'insight');

    const head = text('div', '', 'insight-head');
    head.appendChild(text('span', item.id || 'no id', 'insight-id'));
    head.appendChild(text('span', item.author, 'insight-author'));
    head.appendChild(text('span', item.topic, 'insight-topic'));
    const time = text('span', formatTime(item.timestamp), 'insight-time');
    time.title = item.timestamp || '';
    head.appendChild(time);
    li.appendChild(head);

    const finding = item.finding.length > 220 ? item.finding.slice(0, 220) + '...' : item.finding;
    li.appendChild(text('p', finding, 'insight-finding'));

    if (item.finding.length > 220) {
      const details = document.createElement('details');
      details.appendChild(text('summary', 'Show full finding'));
      details.appendChild(text('p', item.finding, 'insight-finding'));
      li.appendChild(details);
    }

    dom.insightList.appendChild(li);
  }
}

function renderAgents(state) {
  dom.agentTbody.textContent = '';
  if (state.agents.items.length === 0) {
    const row = document.createElement('tr');
    const cell = text('td', 'No agents registered.', 'empty-state');
    cell.colSpan = 5;
    row.appendChild(cell);
    dom.agentTbody.appendChild(row);
    return;
  }

  for (const agent of state.agents.items) {
    const row = document.createElement('tr');
    const name = text('td', '', '');
    name.appendChild(text('div', agent.name));
    name.appendChild(text('div', agent.id, 'lane-item-meta'));
    row.appendChild(name);

    const status = text('td', '', '');
    const badge = text('span', agent.status, 'status');
    badge.dataset.status = agent.status;
    status.appendChild(badge);
    row.appendChild(status);

    row.appendChild(text('td', agent.tier || '-'));
    row.appendChild(text('td', agent.interface || '-', 'wrap'));
    row.appendChild(text('td', agent.egressPolicy || '-'));
    dom.agentTbody.appendChild(row);
  }
}

function renderTasks(state) {
  dom.taskLanes.textContent = '';
  for (const lane of state.tasks.lanes) {
    const section = text('section', '', 'lane');
    const head = text('div', '', 'lane-head');
    head.appendChild(text('h3', lane.label.charAt(0).toUpperCase() + lane.label.slice(1)));
    head.appendChild(text('span', lane.tasks.length + ' task(s)', 'lane-count'));
    section.appendChild(head);

    const list = text('ul', '', 'lane-list');
    if (lane.tasks.length === 0) {
      const item = text('li', 'No tasks in this queue.', 'empty-state');
      list.appendChild(item);
    } else {
      for (const task of lane.tasks.slice(0, 40)) {
        const item = text('li', '', 'lane-item');
        item.appendChild(text('div', task.title, 'lane-item-title'));
        const meta = [task.id, task.type, task.source, task.status, task.createdAt ? formatTime(task.createdAt) : null]
          .filter(Boolean)
          .join(' - ');
        item.appendChild(text('div', meta, 'lane-item-meta'));
        list.appendChild(item);
      }
      if (lane.tasks.length > 40) {
        list.appendChild(text('li', '+' + (lane.tasks.length - 40) + ' more in this queue', 'lane-item-meta'));
      }
    }
    section.appendChild(list);
    dom.taskLanes.appendChild(section);
  }
}

function render(state) {
  current = state;
  renderKpis(state);
  renderInvariants(state);
  renderInsights(state);
  renderAgents(state);
  renderTasks(state);
  showError('');
}

// -------------------------------------------------------------------- tabs

function selectTab(name) {
  view.tab = name;
  for (const tab of dom.tabs) {
    const selected = tab.id === 'tab-' + name;
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of dom.panels) {
    panel.hidden = panel.id !== 'panel-' + name;
  }
  saveViewState();
}

for (const tab of dom.tabs) {
  tab.addEventListener('click', () => selectTab(tab.id.replace('tab-', '')));
}

dom.tabs.forEach((tab, index) => {
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = dom.tabs[(index + step + dom.tabs.length) % dom.tabs.length];
    next.focus();
    selectTab(next.id.replace('tab-', ''));
  });
});

// ------------------------------------------------------------------ filters

dom.insightSearch.addEventListener('input', () => {
  view.query = dom.insightSearch.value;
  saveViewState();
  if (current) renderInsights(current);
});

dom.insightAuthor.addEventListener('change', () => {
  view.author = dom.insightAuthor.value;
  saveViewState();
  if (current) renderInsights(current);
});

// --------------------------------------------------------------- data calls

async function loadState() {
  try {
    const response = await fetch('/api/state', { headers: { accept: 'application/json' } });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.message || 'State request failed with status ' + response.status);
    }
    render(await response.json());
  } catch (error) {
    showError('Could not load the board: ' + (error && error.message ? error.message : String(error)));
    if (!current) {
      dom.insightList.textContent = '';
      dom.insightList.appendChild(text('li', 'The board could not be loaded.', 'empty-state'));
      dom.insightCount.textContent = 'unavailable';
    }
  }
}

dom.refreshButton.addEventListener('click', () => {
  dom.refreshButton.disabled = true;
  loadState().finally(() => {
    dom.refreshButton.disabled = false;
  });
});

// ------------------------------------------------------------ live updates

function connectStream() {
  if (typeof window.EventSource !== 'function') {
    setLive('offline', 'No live updates');
    return;
  }
  const source = new window.EventSource('/api/stream');
  source.addEventListener('open', () => setLive('live', 'Live'));
  source.addEventListener('state', (event) => {
    try {
      render(JSON.parse(event.data));
    } catch {
      // A malformed frame is ignored; the next broadcast corrects it.
    }
  });
  source.addEventListener('error', () => setLive('offline', 'Reconnecting'));
  window.addEventListener('beforeunload', () => source.close());
}

// ------------------------------------------------------------ post an insight

function openPostDialog() {
  dom.postError.hidden = true;
  dom.postSuccess.hidden = true;
  dom.postError.textContent = '';
  dom.postSuccess.textContent = '';
  if (!dom.dialog.open) dom.dialog.showModal();
  dom.postTopic.focus();
}

dom.openPostButton.addEventListener('click', openPostDialog);
dom.postCancel.addEventListener('click', () => dom.dialog.close());

dom.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  dom.postError.hidden = true;
  dom.postSuccess.hidden = true;
  dom.postSubmit.disabled = true;
  dom.postSubmit.textContent = 'Posting...';

  try {
    const response = await fetch('/api/insights', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        author: dom.postAuthor.value,
        topic: dom.postTopic.value,
        finding: dom.postFinding.value,
      }),
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const problems = Array.isArray(body.problems) ? body.problems : [body.message || 'Posting failed'];
      dom.postError.textContent = problems.join('; ');
      dom.postError.hidden = false;
      return;
    }

    if (body.state) render(body.state);
    const id = body.insight && body.insight.id ? body.insight.id : 'insight';
    dom.postSuccess.textContent = body.deduplicated
      ? 'Existing insight ' + id + ' matched this finding (duplicate content hash).'
      : 'Posted ' + id + ' to the shared blackboard.';
    dom.postSuccess.hidden = false;
    dom.postTopic.value = '';
    dom.postFinding.value = '';
    dom.postTopic.focus();
  } catch (error) {
    dom.postError.textContent = 'Could not post the insight: ' + (error && error.message ? error.message : String(error));
    dom.postError.hidden = false;
  } finally {
    dom.postSubmit.disabled = false;
    dom.postSubmit.textContent = 'Post insight';
  }
});

// ------------------------------------------------------------------- start

loadViewState();
dom.insightSearch.value = view.query;
selectTab(view.tab);
loadState();
connectStream();
