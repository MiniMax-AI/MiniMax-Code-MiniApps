import { t } from './i18n.mjs';
import { createCompletionInbox } from './completion-inbox.mjs';

const textOf = (value) => typeof value === 'string' ? value : '';
const commandTool = /(?:^|[_.:-])(?:bash|shell|terminal|powershell|command|exec|runshellcommand|run_shell_command|run_command|execute_command)(?:$|[_.:-])/i;
const MAX_TEXT = 24_000;
const MAX_SETTLED_TEXT = 200_000;
const joinText = (committed, delta) => [committed, delta].filter(Boolean).join('\n\n');

function toolLabel(event) {
  const action = event.type === 'tool.started' ? 'working' : event.ok ? 'done' : 'error';
  return commandTool.test(event.name) ? t(`live.command.${action}`) : t(`live.tool.${action}`, { name: event.name });
}

export function createLiveProgress({ button, onChange, onRestored, isVisibleSession, isPinnedSession }) {
  const badge = button.querySelector('.desk-bell-badge');
  const conversations = new Map();
  // Current-epoch completed turns (untruncated, independent of bell mute/persistence) so Compact
  // Chat can bridge `turn.finished -> session.get` without losing >6000-char tails or resurrecting
  // pre-restart `/api/completions` records.
  const settled = new Map();
  // Only per-session ordered detailed stream activity (`turn.started`, `text.delta`, `message.committed`, `tool.*`)
  // establishes intra-session turn ordering; `complete()` and `turn.finished` never append here so late global finishes
  // or synthetic `observed-...` IDs can never mark an active newer turn superseded.
  const detailedTurns = new Map();
  const pendingFinals = new Map();
  function recordDetailedTurn(sessionId, turnId) {
    if (!sessionId || !turnId) return;
    let list = detailedTurns.get(sessionId);
    if (!list) {
      list = [];
      detailedTurns.set(sessionId, list);
      if (detailedTurns.size > 64) detailedTurns.delete(detailedTurns.keys().next().value);
    }
    if (!list.includes(turnId)) {
      list.push(turnId);
      if (list.length > 16) list.shift();
    }
  }
  function isSupersededByDetailed(sessionId, turnId) {
    if (!sessionId || !turnId) return false;
    const list = detailedTurns.get(sessionId);
    return Boolean(list && list.includes(turnId) && list.at(-1) !== turnId);
  }
  let writes = Promise.resolve();
  const inbox = createCompletionInbox({ onChange(change) {
    writes = writes.catch(() => {}).then(async () => {
      const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change), keepalive: true };
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if ((await fetch('/api/completions', options)).ok) return;
        } catch { /* Retry a transient connection failure below. */ }
        await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      }
      console.warn('[pet] completion_store_write_failed');
    });
  } });
  let running = false, active = false, disposed = false, timer = null;
  const unread = () => inbox.rows.filter((row) => isVisibleSession(row.sessionId, row));

  function paint() {
    if (disposed) return;
    const count = unread().length;
    button.hidden = !active || (!count && !running);
    button.title = count ? t('live.unreadCount', { count }) : t('live.show');
    button.setAttribute('aria-label', button.title);
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
  }
  function schedule() {
    if (disposed) return;
    paint();
    if (timer === null) timer = setTimeout(() => { timer = null; if (!disposed) onChange?.(); }, 85);
  }

  function receive(event) {
    if (disposed || !event?.sessionId) return;
    if (event.turnId && isSupersededByDetailed(event.sessionId, event.turnId)) return;
    if (event.type === 'turn.started') {
      const prior = settled.get(event.sessionId);
      if (!event.turnId || (prior && prior.turnId !== event.turnId)) settled.delete(event.sessionId);
    } else if (event.type === 'turn.finished' && event.status && event.status !== 'finished') {
      const prior = settled.get(event.sessionId);
      if (!event.turnId || (prior && prior.turnId === event.turnId)) settled.delete(event.sessionId);
      if (!event.turnId) conversations.delete(event.sessionId);
    }
    if (!event.turnId) return;
    if (!['turn.started', 'turn.finished', 'tool.started', 'tool.finished', 'text.delta', 'message.committed'].includes(event.type)) return;
    let progress = conversations.get(event.sessionId);
    const alreadyCompleted = settled.get(event.sessionId)?.turnId === event.turnId || inbox.turnOf(event.sessionId) === event.turnId;
    if (event.type === 'turn.finished') {
      const matchProgress = progress && progress.turnId === event.turnId ? progress : null;
      const pendingKey = `${event.sessionId}\0${event.turnId}`;
      if (event.status && event.status !== 'finished') {
        if (matchProgress) conversations.delete(event.sessionId);
        pendingFinals.delete(pendingKey);
        const prior = settled.get(event.sessionId);
        if (!prior || prior.turnId === event.turnId) settled.delete(event.sessionId);
      } else if (textOf(event.text)) {
        const sliced = event.text.slice(0, MAX_SETTLED_TEXT);
        const finalClipped = event.text.length > MAX_SETTLED_TEXT;
        if (matchProgress) {
          matchProgress.finalText = sliced;
          matchProgress.finalClipped = finalClipped;
          matchProgress.committed = event.text.slice(-MAX_TEXT);
          matchProgress.delta = '';
          matchProgress.clipped = event.text.length > MAX_TEXT;
        }
        const priorSettled = settled.get(event.sessionId);
        if (priorSettled && priorSettled.turnId === event.turnId) {
          settled.set(event.sessionId, { ...priorSettled, title: event.title || priorSettled.title,
            text: sliced, truncated: finalClipped,
            exactPrefix: true, updatedAtMs: Math.max(priorSettled.updatedAtMs, Date.now()) });
          if (matchProgress) conversations.delete(event.sessionId);
        }
        const existing = inbox.rows.find((row) => row.sessionId === event.sessionId && row.turnId === event.turnId);
        if (existing) {
          inbox.complete({ ...existing, title: event.title || existing.title, text: event.text,
            truncated: event.text.length > 6000, exactPrefix: true, updatedAtMs: Math.max(existing.updatedAtMs, Date.now()) }, { upgrade: true });
          if (matchProgress) conversations.delete(event.sessionId);
          pendingFinals.delete(pendingKey);
        } else if (!alreadyCompleted) {
          pendingFinals.delete(pendingKey);
          pendingFinals.set(pendingKey, { text: sliced, clipped: finalClipped });
          if (pendingFinals.size > 16) pendingFinals.delete(pendingFinals.keys().next().value);
        }
      }
      if (timer === null) timer = setTimeout(() => { timer = null; if (!disposed) onChange?.(); }, 85);
      return;
    }
    recordDetailedTurn(event.sessionId, event.turnId);
    if (alreadyCompleted) return;
    if (!progress || progress.turnId !== event.turnId) {
      progress = { turnId: event.turnId, steps: [], committed: '', delta: '', finalText: '', finalClipped: false, clipped: false, commitCount: 0 };
      conversations.delete(event.sessionId);
      conversations.set(event.sessionId, progress);
      if (conversations.size > 4) conversations.delete(conversations.keys().next().value);
      const prior = settled.get(event.sessionId);
      if (prior && prior.turnId !== event.turnId) settled.delete(event.sessionId);
    }
    // `clipped` marks text that lost its start; `commitCount` tells a single final message apart.
    if (event.type === 'text.delta') {
      const delta = progress.delta + textOf(event.text);
      if (delta.length > MAX_TEXT) progress.clipped = true;
      progress.delta = delta.slice(-MAX_TEXT);
    } else if (event.type === 'message.committed') {
      const committed = joinText(progress.committed, textOf(event.text));
      if (committed.length > MAX_TEXT) progress.clipped = true;
      progress.committed = committed.slice(-MAX_TEXT);
      progress.delta = '';
      progress.commitCount++;
    } else if (event.type === 'tool.started' || event.type === 'tool.finished') {
      const name = textOf(event.name).slice(0, 120);
      if (!name) return;
      const previous = progress.steps.at(-1);
      if (event.type === 'tool.finished' && previous?.type === 'tool.started' && previous.name === name) progress.steps.pop();
      progress.steps.push({ type: event.type, name, ok: event.ok === true });
      if (progress.steps.length > 6) progress.steps.shift();
    }
    if (timer === null) timer = setTimeout(() => { timer = null; if (!disposed) onChange?.(); }, 85);
  }

  async function refresh() {
    try {
      const response = await fetch('/api/completions', { cache: 'no-store' });
      if (!response.ok) return;
      const { records } = await response.json();
      if (!disposed && Array.isArray(records)) {
        inbox.restore(records);
        if (inbox.rows.length) onRestored?.();
        schedule();
      }
    } catch { /* The in-memory inbox can still receive new completions. */ }
  }

  void refresh();
  return {
    receive, refresh,
    get unread() { return unread(); },
    get unviewedRows() { return inbox.rows; },
    get unviewedSessionIds() { return inbox.rows.map((row) => row.sessionId); },
    settled: (sessionId) => settled.get(sessionId) ?? null,
    retireSettled(sessionId, turnId) {
      const prior = settled.get(sessionId);
      if (prior && (!turnId || prior.turnId === turnId)) settled.delete(sessionId);
    },
    confirmSettled(sessionId, turnId, { hostHasText = false } = {}) {
      const prior = settled.get(sessionId);
      if (!prior || (turnId && prior.turnId !== turnId)) return;
      if (hostHasText || !prior.text) settled.delete(sessionId);
      else if (!prior.confirmedEmptyHost) settled.set(sessionId, { ...prior, confirmedEmptyHost: true });
    },
    progress(sessionId) {
      const progress = conversations.get(sessionId);
      return progress && { turnId: progress.turnId, text: progress.finalText || joinText(progress.committed, progress.delta), steps: progress.steps.map(toolLabel) };
    },
    complete(row, viewed = false) {
      const matchTurnId = row.syntheticTurnId ? '' : row.turnId;
      const pendingKey = row.sessionId && matchTurnId ? `${row.sessionId}\0${matchTurnId}` : '';
      const pendingFinal = pendingKey ? pendingFinals.get(pendingKey) : null;
      if (pendingKey) pendingFinals.delete(pendingKey);
      const list = detailedTurns.get(row.sessionId);
      const superseded = Boolean(matchTurnId && isSupersededByDetailed(row.sessionId, matchTurnId));
      const rawProgress = conversations.get(row.sessionId);
      const olderThanActive = Boolean(rawProgress && rawProgress.turnId && matchTurnId && rawProgress.turnId !== matchTurnId);
      const olderThanDetailed = superseded || olderThanActive;
      const progress = rawProgress && (!matchTurnId || !rawProgress.turnId || rawProgress.turnId === matchTurnId) ? rawProgress : null;
      const fromEvent = typeof row.text === 'string' && row.text.length > 0;
      const detText = progress?.finalText || pendingFinal?.text || '';
      const detClipped = Boolean(progress?.finalText ? progress.finalClipped : pendingFinal?.clipped);
      const fromDetailedFinish = Boolean(!fromEvent && detText);
      const text = fromEvent ? row.text : fromDetailedFinish ? detText : progress ? joinText(progress.committed, progress.delta) : '';
      // The final event text, or one unclipped single-message stream (either 1 committed message with no
      // trailing second-message delta, or 0 committed messages with only unclipped delta), is the start
      // of the Host's last reply; multi-message concatenations are provisional until Host confirms.
      const singleStreamPrefix = Boolean(progress && !progress.clipped && text &&
        (progress.commitCount === 0 || (progress.commitCount === 1 && !progress.delta)));
      const exactPrefix = row.exactPrefix === true || fromEvent || fromDetailedFinish || singleStreamPrefix;
      const truncated = row.truncated === true || text.length > 6000 || (fromDetailedFinish && detClipped) || (!fromEvent && !fromDetailedFinish && Boolean(text));
      const settledTruncated = row.truncated === true || text.length > MAX_SETTLED_TEXT || (fromDetailedFinish && detClipped) || (!fromEvent && !fromDetailedFinish && Boolean(text));
      const { syntheticTurnId: _synthetic, ...storedRow } = row;
      if (!viewed && storedRow.sessionId && storedRow.turnId && !olderThanDetailed) {
        settled.delete(storedRow.sessionId);
        settled.set(storedRow.sessionId, {
          ...storedRow,
          title: typeof storedRow.title === 'string' ? storedRow.title : '',
          text: text.slice(0, MAX_SETTLED_TEXT),
          truncated: settledTruncated,
          exactPrefix,
        });
        if (settled.size > 8) {
          const victim = [...settled.keys()].find((id) => !isPinnedSession?.(id));
          if (victim !== undefined) settled.delete(victim);
        }
      }
      const inboxTurnId = olderThanDetailed ? inbox.turnOf(storedRow.sessionId) : null;
      const inboxIdx = inboxTurnId && list ? list.indexOf(inboxTurnId) : -1;
      const rowIdx = matchTurnId && list ? list.indexOf(matchTurnId) : -1;
      const inboxHasNewerTurn = Boolean(olderThanDetailed && inboxIdx !== -1 && (rowIdx === -1 || inboxIdx > rowIdx));
      if (!inboxHasNewerTurn) inbox.complete({ ...storedRow, text, truncated, exactPrefix }, { viewed });
      if (progress) conversations.delete(storedRow.sessionId);
      schedule();
    },
    viewed(sessionId, turnId) { if (inbox.view(sessionId, turnId)) schedule(); },
    update(hasRunning, show) {
      running = hasRunning; active = show;
      paint();
    },
    clear() { conversations.clear(); settled.clear(); detailedTurns.clear(); pendingFinals.clear(); schedule(); },
    translate: paint,
    dispose() { disposed = true; clearTimeout(timer); conversations.clear(); settled.clear(); detailedTurns.clear(); pendingFinals.clear(); inbox.clear(); },
  };
}
