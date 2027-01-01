/**
 * app.js — Artex Mini App client.
 *
 * Talks only to the Mini App's own Node service over same-origin routes. It
 * never sees a credential, an internal port, or a provider body it did not
 * explicitly ask for.
 */

const state = {
  view: 'dashboard',
  mindsQuery: { q: '', species: '', status: '', enabled: '', sort: 'id', order: 'asc', limit: 50, offset: 0 },
  mindsTotal: 0,
  selectedMindId: '',
  mindDetail: null,
  chat: { alias: '', mindId: '', messages: [], timer: null },
  cases: [],
  activeCase: null,
  analysis: null,
};

const ICONS = {
  dashboard: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  minds: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.2"/><path d="M5 19a7 7 0 0 1 14 0"/></svg>',
  chat: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a7 7 0 0 1-7 7H8l-4 3v-4.5A7 7 0 0 1 5 12a7 7 0 0 1 7-7h1a7 7 0 0 1 7 7z"/></svg>',
  cases: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16v12H4z"/><path d="M4 10h16"/><path d="M9 14h6"/></svg>',
  circles: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="9" cy="9" r="3"/><circle cx="15" cy="15" r="3"/><path d="M11.5 11.5 12.5 12.5"/></svg>',
  raw: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m8 8-4 4 4 4"/><path d="m16 8 4 4-4 4"/><path d="M13 5 11 19"/></svg>',
  settings: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5l2.6-1.5M17.2 9l2.6-1.5"/></svg>',
};

const VIEWS = {
  dashboard: { title: 'Dashboard', desc: 'Live counts, credits and graph state for the platform you own.', render: renderDashboard },
  minds: { title: 'Minds', desc: 'Search, inspect and administer individual Minds.', render: renderMinds },
  chat: { title: 'Chat', desc: 'Talk to a Mind over the platform messaging surface.', render: renderChat },
  cases: { title: 'Cases', desc: 'Offline reverse-engineering bench: analyse a sample, then send the evidence to a Mind.', render: renderCases },
  circles: { title: 'Circles & audit', desc: 'Circle membership for a Mind and the owner audit trail.', render: renderCircles },
  raw: { title: 'Raw API', desc: 'Fire any platform route the active transport exposes.', render: renderRaw },
  settings: { title: 'Settings', desc: 'Transport, platform base URL and credential handling.', render: renderSettings },
};

/* ---------------- helpers ---------------- */

function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function num(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString();
}

async function api(path, options = {}) {
  const init = { method: options.method || 'GET', headers: {} };
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, init);
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.message || `Request failed (HTTP ${response.status})`);
    error.payload = payload;
    throw error;
  }
  return payload;
}

function toast(message, kind = 'ok') {
  const stack = document.getElementById('toasts');
  const node = document.createElement('div');
  node.className = `toast toast-${kind}`;
  node.textContent = message;
  stack.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

function statusPill(status) {
  const value = String(status || '').toLowerCase();
  const cls = value === 'awake' ? 'pill-ok' : value === 'asleep' ? 'pill' : value === 'awakening' ? 'pill-warn' : 'pill';
  return `<span class="pill ${cls}">${esc(value || 'unknown')}</span>`;
}

function errorBanner(error) {
  return `<div class="banner banner-bad" role="alert">${esc(error.message || String(error))}</div>`;
}

function loadingBlock(label) {
  return `<div class="card"><p class="cell-muted"><span class="spinner" aria-hidden="true"></span> ${esc(label)}</p></div>`;
}

function mindLabel(mind) {
  if (!mind) return 'unknown Mind';
  return mind.name || mind.mindId || mind.id || 'unnamed Mind';
}

/* ---------------- shell ---------------- */

function renderNav() {
  const list = document.getElementById('nav-list');
  list.innerHTML = Object.entries(VIEWS)
    .map(
      ([key, view]) => `<li><button class="nav-item" type="button" data-view="${key}" ${state.view === key ? "aria-current='page'" : ''}>${ICONS[key]}<span>${esc(view.title)}</span></button></li>`,
    )
    .join('');
}

async function refreshTransport() {
  const node = document.getElementById('transport-state');
  try {
    const data = await api('/api/status');
    const t = data.transport || {};
    const health = data.health || {};
    if (!t.configured) {
      node.innerHTML = '<span class="pill pill-warn">not configured</span>';
      return;
    }
    const reachable = health.reachable ? 'reachable' : 'unreachable';
    node.innerHTML = `<span class="pill ${health.reachable ? 'pill-ok' : 'pill-bad'}">${esc(t.mode)} · ${esc(reachable)}</span><br><span class="mono">${esc(t.base || '')}</span> <span class="mono">fp:${esc(t.fingerprint || '—')}</span>`;
  } catch {
    node.innerHTML = '<span class="pill pill-bad">unreachable</span>';
  }
}

async function render() {
  renderNav();
  const view = VIEWS[state.view];
  document.getElementById('view-title').textContent = view.title;
  document.getElementById('view-desc').textContent = view.desc;
  document.getElementById('page-actions').innerHTML = '';
  const host = document.getElementById('view');
  host.innerHTML = loadingBlock('Loading…');
  try {
    await view.render(host);
  } catch (error) {
    console.error('artex.render.failed', state.view, error);
    host.innerHTML = errorBanner(error);
  }
  void refreshTransport();
}

/* ---------------- dashboard ---------------- */

async function renderDashboard(host) {
  let overview = null;
  let overviewError = null;
  try {
    overview = (await api('/api/overview')).overview;
  } catch (error) {
    overviewError = error;
  }

  if (!overview) {
    host.innerHTML = `
      <div class="card">
        <h2>Platform overview</h2>
        <p class="card-desc">The overview route is served by the operator transport on your own deployment.</p>
        ${errorBanner(overviewError)}
      </div>`;
    return;
  }

  const counts = overview.counts || {};
  const credits = overview.credits || {};
  const species = Array.isArray(overview.species) ? overview.species : [];
  const kpis = [
    ['Minds', counts.minds, `${num(counts.named)} named`],
    ['Skills', counts.skills, `${num(counts.mindSkills)} equipped`],
    ['Apps', counts.apps, `${num(counts.mindApps)} equipped`],
    ['Tools', counts.tools, `${num(counts.mindTools)} equipped`],
    ['Circles', counts.circles, `${num(counts.circleMembers)} members`],
    ['Conversations', counts.conversations, `${num(counts.conversationMembers)} participants`],
  ];

  const creditRows = Object.entries(credits)
    .filter(([, value]) => typeof value === 'number' || typeof value === 'string')
    .slice(0, 12);

  host.innerHTML = `
    <div class="grid grid-kpi">
      ${kpis
        .map(
          ([label, value, note]) => `<div class="card kpi"><span class="kpi-label">${esc(label)}</span><span class="kpi-value">${esc(num(value))}</span><span class="kpi-note">${esc(note)}</span></div>`,
        )
        .join('')}
    </div>

    <div class="grid grid-2">
      <section class="card">
        <h2>Species</h2>
        <p class="card-desc">Mind species recorded on the platform.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th scope="col">Species</th><th scope="col">Minds</th></tr></thead>
            <tbody>
              ${species.length
                ? species
                    .map((row) => {
                      const name = row.label ?? row.name ?? row.species ?? row.key ?? 'unknown';
                      const count = row.count ?? row.minds ?? row.total ?? 0;
                      return `<tr><td class="cell-strong">${esc(name)}</td><td>${esc(num(count))}</td></tr>`;
                    })
                    .join('')
                : '<tr><td colspan="2" class="cell-muted">No species breakdown returned.</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>

      <section class="card">
        <h2>Credits</h2>
        <p class="card-desc">Platform credit state.</p>
        <dl class="kv">
          ${creditRows.length
            ? creditRows.map(([key, value]) => `<dt>${esc(key)}</dt><dd class="mono">${esc(value)}</dd>`).join('')
            : '<dt>—</dt><dd class="cell-muted">No credit counters returned.</dd>'}
        </dl>
        <p class="kpi-note" style="margin-top:12px">Generated ${esc(overview.generatedAt || 'unknown')}</p>
      </section>
    </div>

    <div class="grid grid-even">
      <section class="card">
        <h2>Top skills</h2>
        <p class="card-desc">Most equipped skills.</p>
        <ul class="list-plain">
          ${(overview.topSkills || []).length
            ? overview.topSkills
                .map((row) => `<li>${esc(row.name ?? row.skill ?? row.id ?? JSON.stringify(row))} <span class="cell-muted">${esc(num(row.count ?? row.equipped ?? 0))}</span></li>`)
                .join('')
            : '<li class="cell-muted">No skill ranking returned.</li>'}
        </ul>
      </section>
      <section class="card">
        <h2>Top apps</h2>
        <p class="card-desc">Most equipped apps.</p>
        <ul class="list-plain">
          ${(overview.topApps || []).length
            ? overview.topApps
                .map((row) => `<li>${esc(row.name ?? row.app ?? row.id ?? JSON.stringify(row))} <span class="cell-muted">${esc(num(row.count ?? row.equipped ?? 0))}</span></li>`)
                .join('')
            : '<li class="cell-muted">No app ranking returned.</li>'}
        </ul>
      </section>
    </div>

    <section class="card">
      <h2>System</h2>
      <p class="card-desc">Runtime state reported by the deployment.</p>
      <pre class="code">${esc(JSON.stringify(overview.system ?? overview.production ?? {}, null, 2))}</pre>
    </section>`;
}

/* ---------------- minds ---------------- */

function mindsToolbar() {
  const q = state.mindsQuery;
  return `
    <form class="toolbar" data-form="minds-search">
      <div class="field">
        <label for="minds-q">Search</label>
        <input id="minds-q" name="q" type="search" autocomplete="off" value="${esc(q.q)}" placeholder="name, email or id" />
      </div>
      <div class="field">
        <label for="minds-species">Species</label>
        <input id="minds-species" name="species" type="text" autocomplete="off" value="${esc(q.species)}" placeholder="any" />
      </div>
      <div class="field">
        <label for="minds-status">Status</label>
        <select id="minds-status" name="status">
          <option value="">any</option>
          ${['awake', 'asleep', 'awakening'].map((value) => `<option value="${value}" ${q.status === value ? 'selected' : ''}>${value}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="minds-enabled">Enabled</label>
        <select id="minds-enabled" name="enabled">
          <option value="">any</option>
          <option value="1" ${q.enabled === '1' ? 'selected' : ''}>yes</option>
          <option value="0" ${q.enabled === '0' ? 'selected' : ''}>no</option>
        </select>
      </div>
      <div class="field">
        <label for="minds-sort">Sort</label>
        <select id="minds-sort" name="sort">
          ${['id', 'name', 'credits', 'createdAt', 'status'].map((value) => `<option value="${value}" ${q.sort === value ? 'selected' : ''}>${value}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="minds-order">Order</label>
        <select id="minds-order" name="order">
          <option value="asc" ${q.order === 'asc' ? 'selected' : ''}>asc</option>
          <option value="desc" ${q.order === 'desc' ? 'selected' : ''}>desc</option>
        </select>
      </div>
      <button class="btn btn-primary" type="submit">Search</button>
    </form>`;
}

function mindsTable(rows) {
  if (!rows.length) {
    return '<div class="empty">No Minds matched this query.</div>';
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th scope="col">Name</th><th scope="col">Species</th><th scope="col">Status</th><th scope="col">Credits</th><th scope="col">Skills</th><th scope="col">Apps</th><th scope="col">Id</th></tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (mind) => `<tr class="clickable" data-mind="${esc(mind.id || mind.mindId || '')}">
              <td class="cell-strong">${esc(mindLabel(mind))}</td>
              <td class="cell-muted">${esc(mind.species || '—')}</td>
              <td>${statusPill(mind.status)}</td>
              <td class="mono">${esc(num(mind.credits ?? mind.creditsBalance ?? 0))}</td>
              <td class="mono">${esc(num(mind.skillCount ?? 0))}</td>
              <td class="mono">${esc(num(mind.appCount ?? 0))}</td>
              <td class="mono">${esc(mind.id || mind.mindId || '')}</td>
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
}

function mindDetailCard(detail) {
  const profile = detail.profile || {};
  const owner = detail.owner || {};
  const balance = detail.balance || {};
  const usage = detail.usage || {};
  const runway = detail.runway || {};
  const skills = Array.isArray(detail.skills) ? detail.skills : [];
  const apps = Array.isArray(detail.apps) ? detail.apps : [];
  const tools = Array.isArray(detail.tools) ? detail.tools : [];
  const privileges = Array.isArray(detail.privileges) ? detail.privileges : [];
  const payments = Array.isArray(detail.payments) ? detail.payments : [];
  const edges = detail.edges || {};
  const conversations = Array.isArray(detail.conversations) ? detail.conversations : [];
  const circles = Array.isArray(detail.circles) ? detail.circles : [];

  const list = (rows, keys) =>
    rows.length
      ? rows
          .map((row) => `<li>${esc(row[keys[0]] ?? row.id ?? JSON.stringify(row))} <span class="cell-muted">${esc(row[keys[1]] ?? '')}</span></li>`)
          .join('')
      : '<li class="cell-muted">none</li>';

  return `
    <section class="card">
      <h2>${esc(mindLabel(profile))}</h2>
      <p class="card-desc mono">${esc(detail.id)}</p>
      <div class="grid grid-kpi" style="margin-bottom:16px">
        <div class="kpi"><span class="kpi-label">Balance</span><span class="kpi-value">${esc(num(balance.balance ?? profile.credits ?? 0))}</span><span class="kpi-note">swarm ${esc(num(balance.swarm ?? 0))}</span></div>
        <div class="kpi"><span class="kpi-label">Calls (7d)</span><span class="kpi-value">${esc(num(usage.totalCalls ?? 0))}</span><span class="kpi-note">${esc(num(usage.totalTokens ?? 0))} tokens</span></div>
        <div class="kpi"><span class="kpi-label">Credits spent</span><span class="kpi-value">${esc(num(usage.creditsSpent ?? 0))}</span><span class="kpi-note">last ${esc(num(usage.periodDays ?? 0))} days</span></div>
        <div class="kpi"><span class="kpi-label">Runway</span><span class="kpi-value">${esc(runway.runwayDays ?? '—')}</span><span class="kpi-note">${esc(runway.status || 'unknown')}</span></div>
      </div>

      <dl class="kv">
        <dt>Status</dt><dd>${statusPill(profile.status || owner.status)}</dd>
        <dt>Species</dt><dd>${esc(profile.species || owner.species || '—')}</dd>
        <dt>Archetype</dt><dd>${esc(profile.archetype || owner.archetype || '—')}</dd>
        <dt>Model</dt><dd class="mono">${esc(profile.model || owner.model || '—')}</dd>
        <dt>Email</dt><dd class="mono">${esc(profile.email || owner.email || '—')}</dd>
        <dt>Wallet</dt><dd class="mono">${esc(profile.walletAddress || owner.walletAddress || '—')}</dd>
        <dt>Created</dt><dd class="mono">${esc(owner.createdAt || profile.createdAt || '—')}</dd>
        <dt>Edges</dt><dd>${esc(num((edges.outgoing || []).length))} out · ${esc(num((edges.incoming || []).length))} in</dd>
      </dl>

      <h3 class="section-title" style="margin-top:20px">Equipped</h3>
      <div class="grid grid-even">
        <div><p class="kpi-label">Skills</p><ul class="list-plain">${list(skills, ['name', 'description'])}</ul></div>
        <div><p class="kpi-label">Apps</p><ul class="list-plain">${list(apps, ['appName', 'description'])}</ul></div>
        <div><p class="kpi-label">Tools</p><ul class="list-plain">${list(tools, ['name', 'description'])}</ul></div>
        <div><p class="kpi-label">Privileges</p><ul class="list-plain">${list(privileges, ['capability', 'scope'])}</ul></div>
        <div><p class="kpi-label">Payments</p><ul class="list-plain">${list(payments, ['amount', 'status'])}</ul></div>
        <div><p class="kpi-label">Circles</p><ul class="list-plain">${list(circles, ['name', 'id'])}</ul></div>
        <div><p class="kpi-label">Conversations</p><ul class="list-plain">${list(conversations, ['alias', 'id'])}</ul></div>
      </div>

      <h3 class="section-title" style="margin-top:20px">Administer</h3>
      <form class="field-row" data-form="grant-credits" data-mind="${esc(detail.id)}">
        <div class="field">
          <label for="grant-amount">Credits</label>
          <input id="grant-amount" name="amount" type="number" min="1" step="1" value="1000" />
        </div>
        <div class="field">
          <label for="grant-mode">Mode</label>
          <select id="grant-mode" name="mode">
            <option value="add">add</option>
            <option value="set">set</option>
            <option value="deduct">deduct</option>
          </select>
        </div>
        <button class="btn btn-primary" type="submit">Grant credits</button>
        <button class="btn" type="button" data-action="toggle-status" data-mind="${esc(detail.id)}" data-enabled="${profile.isEnabled === false ? '1' : '0'}">
          ${profile.isEnabled === false ? 'Enable Mind' : 'Disable Mind'}
        </button>
      </form>

      <form class="field-row" data-form="rename-mind" data-mind="${esc(detail.id)}" style="margin-top:8px">
        <div class="field">
          <label for="rename-name">Rename</label>
          <input id="rename-name" name="name" type="text" autocomplete="off" value="${esc(profile.name || owner.name || '')}" maxlength="128" />
        </div>
        <button class="btn" type="submit">Rename</button>
      </form>

      <form class="field-row" data-form="equip" data-mind="${esc(detail.id)}" style="margin-top:8px">
        <div class="field">
          <label for="equip-ids">Skill or app ids</label>
          <input id="equip-ids" name="ids" type="text" autocomplete="off" placeholder="comma separated" />
        </div>
        <div class="field">
          <label for="equip-kind">Kind</label>
          <select id="equip-kind" name="kind">
            <option value="skills">skills</option>
            <option value="apps">apps</option>
          </select>
        </div>
        <button class="btn" type="submit">Equip</button>
        <button class="btn" type="button" data-action="unequip" data-mind="${esc(detail.id)}" data-kind="skills">Unequip</button>
      </form>

      <form class="field-row" data-form="circle" data-mind="${esc(detail.id)}" style="margin-top:8px">
        <div class="field">
          <label for="circle-name">Add to new circle</label>
          <input id="circle-name" name="name" type="text" autocomplete="off" placeholder="circle name" />
        </div>
        <button class="btn" type="submit">Add to circle</button>
      </form>

      <div style="margin-top:16px">
        <button class="btn btn-sm" type="button" data-action="load-audit" data-mind="${esc(detail.id)}">Load audit trail</button>
        <div id="mind-audit" style="margin-top:12px"></div>
      </div>
    </section>`;
}

async function renderMinds(host) {
  const params = new URLSearchParams();
  const q = state.mindsQuery;
  for (const [key, value] of Object.entries(q)) {
    if (value !== '' && value !== null && value !== undefined) params.set(key, String(value));
  }
  const data = await api(`/api/minds?${params.toString()}`);
  const rows = Array.isArray(data.minds) ? data.minds : [];
  state.mindsTotal = data.total ?? rows.length;

  host.innerHTML = `
    <section class="card">
      <h2>Find a Mind</h2>
      <p class="card-desc">${esc(num(state.mindsTotal))} Minds on the platform. Filters are applied by the platform, not in the page.</p>
      ${mindsToolbar()}
    </section>
    <section class="card">
      <h2>Results</h2>
      <p class="card-desc">Showing ${esc(rows.length)} of ${esc(num(state.mindsTotal))}.</p>
      ${mindsTable(rows)}
      <div class="field-row" style="margin-top:12px">
        <button class="btn btn-sm" type="button" data-action="page" data-offset="${Math.max(0, (q.offset || 0) - (q.limit || 50))}" ${(q.offset || 0) <= 0 ? 'disabled' : ''}>Previous</button>
        <button class="btn btn-sm" type="button" data-action="page" data-offset="${(q.offset || 0) + (q.limit || 50)}">Next</button>
        <span class="kpi-note">offset ${esc(q.offset || 0)}</span>
      </div>
    </section>
    <div id="mind-detail"></div>`;

  if (state.selectedMindId) {
    const detail = await api(`/api/minds/${encodeURIComponent(state.selectedMindId)}`);
    state.mindDetail = detail.mind;
    document.getElementById('mind-detail').innerHTML = mindDetailCard(state.mindDetail);
  }
}

/* ---------------- chat ---------------- */

async function renderChat(host) {
  const minds = await api('/api/minds?limit=50&sort=name&order=asc').catch(() => ({ minds: [] }));
  const rows = Array.isArray(minds.minds) ? minds.minds : [];
  host.innerHTML = `
    <section class="card">
      <h2>Connect to a Mind</h2>
      <p class="card-desc">A conversation is opened over the platform messaging surface. Replies are computed by the Mind itself.</p>
      <form class="field-row" data-form="chat-connect">
        <div class="field">
          <label for="chat-mind">Mind</label>
          <select id="chat-mind" name="mindId">
            <option value="">select a Mind…</option>
            ${rows.map((mind) => `<option value="${esc(mind.id || mind.mindId || '')}" ${state.chat.mindId === (mind.id || mind.mindId) ? 'selected' : ''}>${esc(mindLabel(mind))} — ${esc(mind.species || '—')}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="chat-mind-id">…or paste a Mind id</label>
          <input id="chat-mind-id" name="mindIdManual" type="text" autocomplete="off" value="${esc(state.chat.mindId || '')}" />
        </div>
        <button class="btn btn-primary" type="submit">Connect</button>
        ${state.chat.alias ? '<button class="btn" type="button" data-action="chat-disconnect">Disconnect</button>' : ''}
      </form>
      ${state.chat.alias ? `<p class="kpi-note" style="margin-top:10px">Conversation alias <span class="mono">${esc(state.chat.alias)}</span></p>` : ''}
    </section>

    <section class="card">
      <h2>Conversation</h2>
      <p class="card-desc">Messages you send and replies the Mind returns.</p>
      <div class="chat-log" id="chat-log" role="log" aria-label="Conversation messages">
        ${state.chat.messages.length
          ? state.chat.messages.map(messageHtml).join('')
          : '<p class="cell-muted">No messages yet.</p>'}
      </div>
      <form class="field-row" data-form="chat-send" style="margin-top:12px">
        <div class="field">
          <label for="chat-text">Message</label>
          <input id="chat-text" name="text" type="text" autocomplete="off" placeholder="ask the Mind something" />
        </div>
        <button class="btn btn-primary" type="submit" ${state.chat.alias ? '' : 'disabled'}>Send</button>
      </form>
    </section>`;
  startChatPolling();
}

function messageHtml(message) {
  const human = message.senderType === 1;
  return `<article class="msg ${human ? 'msg-human' : ''}">
    <div class="msg-head"><span>${esc(message.senderName || (human ? 'You' : 'Mind'))}</span><span class="mono">${esc(message.createdAt || '')}</span></div>
    <div class="msg-text">${esc(message.text || '')}</div>
  </article>`;
}

function startChatPolling() {
  if (state.chat.timer) clearInterval(state.chat.timer);
  state.chat.timer = null;
  if (!state.chat.alias) return;
  state.chat.timer = setInterval(async () => {
    if (state.view !== 'chat' || document.visibilityState === 'hidden') return;
    try {
      const data = await api(`/api/chat/history?alias=${encodeURIComponent(state.chat.alias)}&limit=50`);
      const messages = (data.history && data.history.messages) || [];
      state.chat.messages = messages;
      const log = document.getElementById('chat-log');
      if (log) log.innerHTML = messages.length ? messages.map(messageHtml).join('') : '<p class="cell-muted">No messages yet.</p>';
    } catch {
      /* keep the last view; the next poll retries */
    }
  }, 4000);
}

/* ---------------- cases ---------------- */

function analysisCard(analysis) {
  if (!analysis) return '';
  return `
    <div class="card">
      <h2>Local first pass</h2>
      <p class="card-desc">Computed offline in the Mini App runtime. Nothing was sent to the platform.</p>
      <div class="case-result" style="margin-bottom:16px">
        <div class="kpi"><span class="kpi-label">Entropy</span><span class="kpi-value">${esc(analysis.entropy ?? '—')}</span><span class="kpi-note">bits per byte</span></div>
        <div class="kpi"><span class="kpi-label">Decoded size</span><span class="kpi-value">${esc(num(analysis.lengthBytes))}</span><span class="kpi-note">bytes</span></div>
        <div class="kpi"><span class="kpi-label">Signature</span><span class="kpi-value" style="font-size:15px">${esc(analysis.magic || 'none matched')}</span><span class="kpi-note">${esc(analysis.kind)}</span></div>
        <div class="kpi"><span class="kpi-label">Strings</span><span class="kpi-value">${esc(num((analysis.strings || []).length))}</span><span class="kpi-note">printable runs</span></div>
      </div>
      ${(analysis.flags || []).length ? `<ul class="list-plain">${analysis.flags.map((flag) => `<li><span class="pill pill-warn">${esc(flag)}</span></li>`).join('')}</ul>` : ''}
      ${(analysis.notes || []).length ? `<ul class="list-plain">${analysis.notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>` : ''}
      <h3 class="section-title" style="margin-top:16px">Byte histogram</h3>
      <p class="mono">${esc((analysis.byteHistogram || []).join('  '))}</p>
      <h3 class="section-title" style="margin-top:16px">Printable strings</h3>
      <pre class="code">${esc((analysis.strings || []).join('\n') || 'none')}</pre>
      <h3 class="section-title" style="margin-top:16px">Hex preview</h3>
      <pre class="code">${esc(analysis.hexPreview || '')}</pre>
    </div>`;
}

async function renderCases(host) {
  const data = await api('/api/cases');
  state.cases = Array.isArray(data.cases) ? data.cases : [];

  host.innerHTML = `
    <section class="card">
      <h2>New sample</h2>
      <p class="card-desc">Paste a hex dump, a base64 blob or a raw capture. The bench decodes and fingerprints it locally.</p>
      <form data-form="analyze">
        <div class="field-row">
          <div class="field"><label for="case-title">Title</label><input id="case-title" name="title" type="text" autocomplete="off" placeholder="what is this sample" /></div>
          <div class="field">
            <label for="case-kind">Kind</label>
            <select id="case-kind" name="kind">
              ${['hex', 'base64', 'strings', 'protocol', 'ctf', 'binary', 'other'].map((value) => `<option value="${value}">${value}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field"><label for="case-sample">Sample</label><textarea id="case-sample" name="sample" rows="6" placeholder="7f 45 4c 46 …"></textarea></div>
        <div class="field"><label for="case-notes">Notes</label><input id="case-notes" name="notes" type="text" autocomplete="off" placeholder="context for the Mind" /></div>
        <div class="field-row">
          <button class="btn btn-primary" type="submit">Analyse locally</button>
          <button class="btn" type="button" data-action="save-case">Save case</button>
          <button class="btn" type="button" data-action="send-case">Send to Artex</button>
        </div>
      </form>
    </section>

    <div id="case-analysis">${analysisCard(state.analysis)}</div>

    <section class="card">
      <h2>Cases</h2>
      <p class="card-desc">${esc(state.cases.length)} saved in the Mini App data directory.</p>
      ${state.cases.length
        ? `<div class="table-wrap"><table>
            <thead><tr><th scope="col">Title</th><th scope="col">Kind</th><th scope="col">Size</th><th scope="col">Exchanges</th><th scope="col">Updated</th><th scope="col"></th></tr></thead>
            <tbody>
            ${state.cases
              .map(
                (record) => `<tr>
                  <td class="cell-strong">${esc(record.title)}</td>
                  <td class="cell-muted">${esc(record.kind)}</td>
                  <td class="mono">${esc(num(record.sampleLength))}</td>
                  <td class="mono">${esc(num(record.exchangeCount))}</td>
                  <td class="mono">${esc(record.updatedAt || '')}</td>
                  <td class="cell-muted">
                    <button class="btn btn-sm" type="button" data-action="open-case" data-case="${esc(record.id)}">Open</button>
                    <button class="btn btn-sm btn-danger" type="button" data-action="delete-case" data-case="${esc(record.id)}">Delete</button>
                  </td>
                </tr>`,
              )
              .join('')}
            </tbody></table></div>`
        : '<div class="empty">No cases saved yet.</div>'}
    </section>

    <div id="case-detail"></div>`;
}

/* ---------------- circles & audit ---------------- */

async function renderCircles(host) {
  const mindId = state.selectedMindId;
  host.innerHTML = `
    <section class="card">
      <h2>Circle membership</h2>
      <p class="card-desc">Pick a Mind from the Minds section, then read or extend its circles.</p>
      <form class="field-row" data-form="load-circles">
        <div class="field"><label for="circles-mind">Mind id</label><input id="circles-mind" name="mindId" type="text" autocomplete="off" value="${esc(mindId)}" placeholder="0001513e-…" /></div>
        <button class="btn btn-primary" type="submit">Load circles</button>
      </form>
      <div id="circles-result" style="margin-top:16px"></div>
    </section>

    <section class="card">
      <h2>Owner audit trail</h2>
      <p class="card-desc">Every owner-scoped write is recorded by the platform.</p>
      <button class="btn" type="button" data-action="load-audit-global">Refresh audit</button>
      <div id="audit-result" style="margin-top:12px"></div>
    </section>`;

  if (mindId) {
    await loadCircles(mindId);
  }
  await loadGlobalAudit();
}

async function loadCircles(mindId) {
  const host = document.getElementById('circles-result');
  if (!host) return;
  host.innerHTML = loadingBlock('Loading circles…');
  try {
    const detail = (await api(`/api/minds/${encodeURIComponent(mindId)}`)).mind;
    const circles = Array.isArray(detail.circles) ? detail.circles : [];
    host.innerHTML = circles.length
      ? `<div class="table-wrap"><table><thead><tr><th scope="col">Circle</th><th scope="col">Id</th></tr></thead><tbody>
          ${circles.map((circle) => `<tr><td class="cell-strong">${esc(circle.name || circle.id)}</td><td class="mono">${esc(circle.id || '')}</td></tr>`).join('')}
        </tbody></table></div>`
      : '<p class="cell-muted">This Mind is not in any circle.</p>';
  } catch (error) {
    host.innerHTML = errorBanner(error);
  }
}

async function loadGlobalAudit() {
  const host = document.getElementById('audit-result');
  if (!host) return;
  host.innerHTML = loadingBlock('Loading audit…');
  try {
    const data = await api('/api/audit?limit=50');
    const payload = data.audit || {};
    const rows = Array.isArray(payload.audit) ? payload.audit : [];
    host.innerHTML = rows.length
      ? `<div class="table-wrap"><table><thead><tr><th scope="col">At</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Mind</th><th scope="col">Detail</th></tr></thead><tbody>
          ${rows.map((row) => `<tr><td class="mono">${esc(row.at || '')}</td><td class="cell-muted">${esc(row.actor || '')}</td><td class="cell-strong">${esc(row.action || '')}</td><td class="mono">${esc(row.mindId || '')}</td><td class="mono cell-muted">${esc(row.detail || '')}</td></tr>`).join('')}
        </tbody></table></div>`
      : '<p class="cell-muted">No audit rows returned.</p>';
  } catch (error) {
    host.innerHTML = errorBanner(error);
  }
}

/* ---------------- raw api ---------------- */

async function renderRaw(host) {
  host.innerHTML = `
    <section class="card">
      <h2>Raw API console</h2>
      <p class="card-desc">Paths are restricted to the active transport prefix. The request is issued by the runtime, not the browser.</p>
      <form data-form="raw">
        <div class="field-row">
          <div class="field">
            <label for="raw-method">Method</label>
            <select id="raw-method" name="method">
              ${['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].map((value) => `<option value="${value}">${value}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label for="raw-path">Path</label><input id="raw-path" name="path" type="text" autocomplete="off" value="/operator/v1/status" /></div>
        </div>
        <div class="field"><label for="raw-body">Body (JSON)</label><textarea id="raw-body" name="body" rows="5" placeholder="{ }"></textarea></div>
        <button class="btn btn-primary" type="submit">Send</button>
      </form>
      <div id="raw-result" style="margin-top:16px"></div>
    </section>`;
}

/* ---------------- settings ---------------- */

async function renderSettings(host) {
  const data = await api('/api/settings');
  const settings = data.settings || {};
  const transport = data.transport || {};
  host.innerHTML = `
    <section class="card">
      <h2>Transport</h2>
      <p class="card-desc">Artex talks to your own deployment. The operator key is read from the platform environment file at runtime and never reaches this page.</p>
      <form data-form="settings">
        <div class="field-row">
          <div class="field">
            <label for="settings-mode">Mode</label>
            <select id="settings-mode" name="mode">
              <option value="auto" ${settings.mode === 'auto' ? 'selected' : ''}>auto</option>
              <option value="operator" ${settings.mode === 'operator' ? 'selected' : ''}>operator</option>
              <option value="builder" ${settings.mode === 'builder' ? 'selected' : ''}>builder</option>
            </select>
          </div>
          <div class="field"><label for="settings-base">Base URL</label><input id="settings-base" name="baseUrl" type="url" autocomplete="off" value="${esc(settings.baseUrl || '')}" placeholder="http://127.0.0.1:3099" /></div>
          <div class="field"><label for="settings-env">Operator environment file</label><input id="settings-env" name="operatorEnvPath" type="text" autocomplete="off" value="${esc(settings.operatorEnvPath || '')}" /></div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="settings-key">Builder API key ${data.builderKeyPresent ? '(stored — leave blank to keep)' : '(not set)'}</label>
            <input id="settings-key" name="builderKey" type="password" autocomplete="off" placeholder="${data.builderKeyPresent ? '••••••••' : 'optional fallback credential'}" />
          </div>
          <button class="btn btn-primary" type="submit">Save and verify</button>
        </div>
      </form>
    </section>

    <section class="card">
      <h2>Active transport</h2>
      <p class="card-desc">Resolved by the runtime on the last request.</p>
      <dl class="kv">
        <dt>Mode</dt><dd>${esc(transport.mode || 'none')}</dd>
        <dt>Base</dt><dd class="mono">${esc(transport.base || '—')}</dd>
        <dt>Prefix</dt><dd class="mono">${esc(transport.prefix || '—')}</dd>
        <dt>Credential</dt><dd>${esc(transport.source || '—')}</dd>
        <dt>Fingerprint</dt><dd class="mono">${esc(transport.fingerprint || '—')}</dd>
      </dl>
    </section>`;
}

/* ---------------- events ---------------- */

document.addEventListener('click', async (event) => {
  const nav = event.target.closest('[data-view]');
  if (nav) {
    state.view = nav.dataset.view;
    sessionStorage.setItem('artex.view', state.view);
    await render();
    return;
  }

  const action = event.target.closest('[data-action]');
  if (!action) return;
  const kind = action.dataset.action;

  try {
    if (kind === 'page') {
      state.mindsQuery.offset = Number(action.dataset.offset || 0);
      await render();
      return;
    }
    if (kind === 'toggle-status') {
      const mindId = action.dataset.mind;
      const enabled = action.dataset.enabled === '1';
      await api(`/api/minds/${encodeURIComponent(mindId)}/status`, { method: 'POST', body: { isEnabled: enabled } });
      toast(enabled ? 'Mind enabled' : 'Mind disabled', 'ok');
      await render();
      return;
    }
    if (kind === 'unequip') {
      const mindId = action.dataset.mind;
      const target = action.dataset.kind || 'skills';
      const idsField = document.getElementById('equip-ids');
      const ids = (idsField ? idsField.value : '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (!ids.length) {
        toast('Enter the ids to unequip first', 'bad');
        return;
      }
      await api(`/api/minds/${encodeURIComponent(mindId)}/${target}`, { method: 'DELETE', body: { ids } });
      toast('Unequipped', 'ok');
      await render();
      return;
    }
    if (kind === 'load-audit') {
      const mindId = action.dataset.mind;
      const host = document.getElementById('mind-audit');
      if (host) host.innerHTML = loadingBlock('Loading audit…');
      try {
        const data = await api(`/api/minds/${encodeURIComponent(mindId)}/audit?limit=25`);
        const rows = (data.audit && data.audit.audit) || [];
        if (host) {
          host.innerHTML = rows.length
            ? `<div class="table-wrap"><table><thead><tr><th scope="col">At</th><th scope="col">Action</th><th scope="col">Detail</th></tr></thead><tbody>
                ${rows.map((row) => `<tr><td class="mono">${esc(row.at || '')}</td><td class="cell-strong">${esc(row.action || '')}</td><td class="mono cell-muted">${esc(row.detail || '')}</td></tr>`).join('')}
              </tbody></table></div>`
            : '<p class="cell-muted">No audit rows for this Mind.</p>';
        }
      } catch (error) {
        if (host) host.innerHTML = errorBanner(error);
      }
      return;
    }
    if (kind === 'load-audit-global') {
      await loadGlobalAudit();
      return;
    }
    if (kind === 'open-case') {
      const data = await api(`/api/cases/${encodeURIComponent(action.dataset.case)}`);
      const record = data.case;
      state.activeCase = record;
      const host = document.getElementById('case-detail');
      if (host) {
        host.innerHTML = `
          <section class="card">
            <h2>${esc(record.title)}</h2>
            <p class="card-desc mono">${esc(record.id)} · ${esc(record.kind)}</p>
            <pre class="code">${esc(record.sample || '')}</pre>
            ${(record.exchanges || []).length
              ? `<h3 class="section-title" style="margin-top:16px">Mind exchanges</h3>
                 ${record.exchanges.map((exchange) => `<article class="msg"><div class="msg-head"><span>${esc(exchange.role || 'mind')}</span><span class="mono">${esc(exchange.at || '')}</span></div><div class="msg-text">${esc(exchange.text || '')}</div></article>`).join('')}`
              : '<p class="cell-muted">No Mind exchanges yet.</p>'}
          </section>`;
      }
      return;
    }
    if (kind === 'delete-case') {
      await api(`/api/cases/${encodeURIComponent(action.dataset.case)}`, { method: 'DELETE' });
      toast('Case deleted', 'ok');
      await render();
      return;
    }
    if (kind === 'save-case') {
      const form = document.querySelector('[data-form="analyze"]');
      const sample = form.elements.sample.value;
      const record = await api('/api/cases', {
        method: 'POST',
        body: { title: form.elements.title.value, kind: form.elements.kind.value, sample, notes: form.elements.notes.value },
      });
      state.activeCase = record.case;
      toast('Case saved', 'ok');
      await render();
      return;
    }
    if (kind === 'send-case') {
      const form = document.querySelector('[data-form="analyze"]');
      const sample = form.elements.sample.value;
      const created = await api('/api/cases', {
        method: 'POST',
        body: { title: form.elements.title.value, kind: form.elements.kind.value, sample, notes: form.elements.notes.value },
      });
      const prompt = (await api('/api/prompt', { method: 'POST', body: { caseId: created.case.id } })).prompt;
      const manual = document.getElementById('chat-mind-id');
      const mindId = state.chat.mindId || (manual ? manual.value.trim() : '');
      if (!mindId) {
        toast('Connect a Mind in Chat first, then send the case', 'bad');
        return;
      }
      let alias = state.chat.alias;
      if (!alias) {
        const conversation = await api('/api/chat/conversation', { method: 'POST', body: { mindId } });
        alias = conversation.conversation.alias;
        state.chat.alias = alias;
        state.chat.mindId = mindId;
      }
      await api('/api/chat/send', { method: 'POST', body: { alias, text: prompt } });
      toast('Case sent to the Mind', 'ok');
      await render();
      return;
    }
    if (kind === 'chat-disconnect') {
      state.chat.alias = '';
      state.chat.messages = [];
      if (state.chat.timer) clearInterval(state.chat.timer);
      state.chat.timer = null;
      await render();
      return;
    }
  } catch (error) {
    toast(error.message, 'bad');
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;

  try {
    if (kind === 'minds-search') {
      const data = new FormData(form);
      state.mindsQuery = {
        q: String(data.get('q') || '').trim(),
        species: String(data.get('species') || '').trim(),
        status: String(data.get('status') || ''),
        enabled: String(data.get('enabled') || ''),
        sort: String(data.get('sort') || 'id'),
        order: String(data.get('order') || 'asc'),
        limit: state.mindsQuery.limit,
        offset: 0,
      };
      await render();
      return;
    }
    if (kind === 'grant-credits') {
      const data = new FormData(form);
      const mindId = form.dataset.mind;
      await api(`/api/minds/${encodeURIComponent(mindId)}/credits`, {
        method: 'POST',
        body: { mode: String(data.get('mode')), amount: Number(data.get('amount')) },
      });
      toast('Credits updated', 'ok');
      await render();
      return;
    }
    if (kind === 'rename-mind') {
      const data = new FormData(form);
      const mindId = form.dataset.mind;
      await api(`/api/minds/${encodeURIComponent(mindId)}`, { method: 'PATCH', body: { name: String(data.get('name') || '').trim() } });
      toast('Mind renamed', 'ok');
      await render();
      return;
    }
    if (kind === 'equip') {
      const data = new FormData(form);
      const mindId = form.dataset.mind;
      const target = String(data.get('kind'));
      const ids = String(data.get('ids') || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (!ids.length) {
        toast('Enter at least one id', 'bad');
        return;
      }
      await api(`/api/minds/${encodeURIComponent(mindId)}/${target}`, { method: 'PUT', body: { ids } });
      toast('Equipped', 'ok');
      await render();
      return;
    }
    if (kind === 'circle') {
      const data = new FormData(form);
      const mindId = form.dataset.mind;
      await api(`/api/minds/${encodeURIComponent(mindId)}/circles`, { method: 'POST', body: { name: String(data.get('name') || '').trim() } });
      toast('Added to a new circle', 'ok');
      await render();
      return;
    }
    if (kind === 'analyze') {
      const data = new FormData(form);
      const result = await api('/api/analyze', { method: 'POST', body: { sample: String(data.get('sample') || ''), kind: String(data.get('kind')) } });
      state.analysis = result.analysis;
      const host = document.getElementById('case-analysis');
      if (host) host.innerHTML = analysisCard(state.analysis);
      toast('Analysed locally', 'ok');
      return;
    }
    if (kind === 'chat-connect') {
      const data = new FormData(form);
      const manual = String(data.get('mindIdManual') || '').trim();
      const selected = String(data.get('mindId') || '').trim();
      const mindId = manual || selected;
      if (!mindId) {
        toast('Choose a Mind or paste an id', 'bad');
        return;
      }
      const conversation = await api('/api/chat/conversation', { method: 'POST', body: { mindId } });
      state.chat.alias = conversation.conversation.alias;
      state.chat.mindId = mindId;
      state.chat.messages = [];
      toast('Conversation opened', 'ok');
      await render();
      return;
    }
    if (kind === 'chat-send') {
      const data = new FormData(form);
      const text = String(data.get('text') || '').trim();
      if (!text) {
        toast('Nothing to send', 'bad');
        return;
      }
      if (!state.chat.alias) {
        toast('Connect a Mind first', 'bad');
        return;
      }
      await api('/api/chat/send', { method: 'POST', body: { alias: state.chat.alias, text } });
      const history = await api(`/api/chat/history?alias=${encodeURIComponent(state.chat.alias)}&limit=50`);
      state.chat.messages = (history.history && history.history.messages) || [];
      const log = document.getElementById('chat-log');
      if (log) log.innerHTML = state.chat.messages.length ? state.chat.messages.map(messageHtml).join('') : '<p class="cell-muted">No messages yet.</p>';
      form.elements.text.value = '';
      return;
    }
    if (kind === 'load-circles') {
      const data = new FormData(form);
      const mindId = String(data.get('mindId') || '').trim();
      if (!mindId) {
        toast('Enter a Mind id', 'bad');
        return;
      }
      state.selectedMindId = mindId;
      await loadCircles(mindId);
      return;
    }
    if (kind === 'raw') {
      const data = new FormData(form);
      const result = await api('/api/raw', {
        method: 'POST',
        body: { method: String(data.get('method')), path: String(data.get('path')), body: String(data.get('body') || '') },
      });
      const host = document.getElementById('raw-result');
      if (host) {
        host.innerHTML = `<p class="kpi-label">HTTP ${esc(result.raw.status)}</p><pre class="code">${esc(typeof result.raw.body === 'string' ? result.raw.body : JSON.stringify(result.raw.body, null, 2))}</pre>`;
      }
      return;
    }
    if (kind === 'settings') {
      const data = new FormData(form);
      const body = {
        mode: String(data.get('mode')),
        baseUrl: String(data.get('baseUrl') || '').trim(),
        operatorEnvPath: String(data.get('operatorEnvPath') || '').trim(),
      };
      const key = String(data.get('builderKey') || '').trim();
      if (key) body.builderKey = key;
      await api('/api/settings', { method: 'POST', body });
      toast('Settings saved', 'ok');
      await render();
      return;
    }
  } catch (error) {
    toast(error.message, 'bad');
  }
});

document.addEventListener('click', (event) => {
  const row = event.target.closest('tr[data-mind]');
  if (!row || event.target.closest('[data-action]')) return;
  state.selectedMindId = row.dataset.mind;
  void render();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    sessionStorage.setItem('artex.view', state.view);
    sessionStorage.setItem('artex.mind', state.selectedMindId);
  }
});

const storedView = sessionStorage.getItem('artex.view');
if (storedView && VIEWS[storedView]) state.view = storedView;
const storedMind = sessionStorage.getItem('artex.mind');
if (storedMind) state.selectedMindId = storedMind;

void render();
