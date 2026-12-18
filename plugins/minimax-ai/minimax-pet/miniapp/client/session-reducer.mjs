// Pure causal session-state reducer: zero I/O, zero timers, zero DOM.
// Separates three orthogonal responsibilities:
// 1. Historical turn deduplication (`retiredTurns` + `openTurn`)
// 2. Temporary lifecycle display authority (`observed`: 'pending' | 'matched' | 'orphan')
// 3. Unified Host RPC status reconciliation (`reconcileAlive`) shared across list/poll and detail reads.

const idOf = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
const MAX_RETIRED_TURNS = 16;

function retireTurnId(retiredTurns, turnId) {
  if (!turnId || retiredTurns.includes(turnId)) return retiredTurns;
  const next = [...retiredTurns, turnId];
  if (next.length > MAX_RETIRED_TURNS) next.shift();
  return Object.freeze(next);
}

const hostStatusOf = (outcome) => outcome === 'finished' ? 'idle' : (outcome ?? null);

export function createSessionRecord(sessionId, {
  minHostUpdatedAtMs = 0,
  hostTs = undefined,
  retiredTurns = null,
  activityClock = 0,
  settledClock = 0,
} = {}) {
  const floor = Number.isFinite(minHostUpdatedAtMs) ? Math.max(0, minHostUpdatedAtMs) : 0;
  const resolvedHostTs = hostTs !== undefined
    ? (Number.isFinite(hostTs) ? hostTs : null)
    : (floor > 0 ? floor : null);
  return Object.freeze({
    sessionId,
    revision: 0,
    eventSeq: 0,
    lastAppliedRpcSeq: 0,
    lastAppliedBatch: 0,
    lastAliveRpcSeq: 0,
    deletedAtCausalSeq: 0,
    turnId: null,
    outcome: null,
    openTurn: null,
    observed: null,
    retiredTurns: Array.isArray(retiredTurns) ? Object.freeze([...retiredTurns]) : Object.freeze([]),
    retainOutsideList: false,
    hostTs: resolvedHostTs,
    minHostUpdatedAtMs: floor,
    preTurnHostUpdatedAtMs: null,
    polledTurnGeneration: 0,
    activityClock,
    settledClock,
  });
}

export function acceptLifecycleEvent(record, event, {
  batch = 0,
  previousHostUpdatedAtMs = 0,
  knownHostUpdatedAtMs = null,
  nextSequence = () => record.eventSeq + 1,
  nextClock = () => record.activityClock + 1,
} = {}) {
  const rejected = () => ({ accepted: false, record, outcome: null, status: null, liveCompleted: false });
  if (!record || !event || !['turn.started', 'turn.finished'].includes(event.type)) return rejected();
  if (event.type === 'turn.finished' && !['finished', 'error', 'aborted'].includes(event.status)) return rejected();

  const turnId = idOf(event.turnId);
  const isStart = event.type === 'turn.started';
  const outcome = isStart ? 'running' : event.status;
  const open = record.openTurn;

  // 1. Historical deduplication is independent of current display ownership (`observed`).
  if (turnId && record.retiredTurns.includes(turnId)) return rejected();
  if (isStart && open && open.id === turnId && turnId !== null) return rejected();
  // A delayed terminal event from another turn cannot finish the currently open running turn.
  if (!isStart && turnId && open?.id && open.id !== turnId && record.observed?.outcome === 'running') {
    return rejected();
  }
  // Best-effort duplicate suppression for anonymous (ID-less) lifecycle edges.
  if (!turnId && record.observed && record.observed.id === null && record.observed.outcome === outcome) {
    return rejected();
  }

  const effectiveHostTs = record.hostTs !== null
    ? record.hostTs
    : Number.isSafeInteger(knownHostUpdatedAtMs)
      ? knownHostUpdatedAtMs
      : (Number.isFinite(previousHostUpdatedAtMs) && previousHostUpdatedAtMs > 0 ? previousHostUpdatedAtMs : null);

  let retiredTurns = record.retiredTurns;
  let minHostUpdatedAtMs = record.minHostUpdatedAtMs;
  let nextOpen = null;
  const paired = !isStart && Boolean(open && (!open.id || !turnId || open.id === turnId));
  const status = hostStatusOf(outcome);
  const matchedByPoll = Boolean(paired && open.terminal && open.terminal.status === status);

  if (isStart) {
    if (open?.id) retiredTurns = retireTurnId(retiredTurns, open.id);
    nextOpen = Object.freeze({ id: turnId, beforeHostTs: effectiveHostTs, terminal: null });
    if (effectiveHostTs !== null && effectiveHostTs > 0) {
      minHostUpdatedAtMs = Math.max(minHostUpdatedAtMs, effectiveHostTs + 1);
    }
  } else {
    // Archive terminal turn ID immediately so releasing `observed` later never allows duplicate replay.
    retiredTurns = retireTurnId(retiredTurns, turnId ?? open?.id ?? null);
    if (open?.id && open.id !== turnId) retiredTurns = retireTurnId(retiredTurns, open.id);
  }

  const orphan = !isStart && !paired;
  const observed = Object.freeze({
    id: turnId,
    outcome,
    guard: orphan ? 'orphan' : matchedByPoll ? 'matched' : 'pending',
    orphanBatch: orphan ? batch : null,
  });

  const eventSeq = nextSequence();
  const activityClock = nextClock();
  const settledClock = isStart ? record.settledClock : nextClock();
  const liveCompleted = outcome === 'finished';

  const nextRecord = Object.freeze({
    ...record,
    turnId,
    outcome,
    openTurn: nextOpen,
    observed,
    retiredTurns,
    revision: record.revision + 1,
    eventSeq,
    deletedAtCausalSeq: 0,
    retainOutsideList: true,
    hostTs: effectiveHostTs,
    minHostUpdatedAtMs,
    preTurnHostUpdatedAtMs: isStart ? effectiveHostTs : null,
    polledTurnGeneration: 0,
    activityClock,
    settledClock,
  });

  return { accepted: true, record: nextRecord, outcome, status, liveCompleted };
}

function reconcileAlive(record, {
  callSeq = 0,
  batch = 0,
  row,
  previousRow = null,
  nextClock = () => record.activityClock + 1,
}) {
  const ts = row.updatedAtMs;
  const lastAliveRpcSeq = Math.max(record.lastAliveRpcSeq, callSeq);
  const withAlive = () => lastAliveRpcSeq === record.lastAliveRpcSeq
    ? record
    : Object.freeze({ ...record, lastAliveRpcSeq });

  // 1. Monotonic RPC call ordering and reply-freshness floor.
  if (callSeq < record.lastAppliedRpcSeq || (previousRow && ts < record.minHostUpdatedAtMs)) {
    return { decision: 'ignore_older_rpc', record: withAlive(), mergedRow: null };
  }

  const obs = record.observed;
  const expected = hostStatusOf(obs?.outcome);
  const agrees = Boolean(obs && row.status === expected);
  const orphanReleased = Boolean(obs && obs.guard === 'orphan' && batch > (obs.orphanBatch ?? 0));

  // 2. Temporary lifecycle guard:
  // - 'pending' paired events hold against contradictory statuses regardless of Host timestamp.
  // - 'orphan' terminal events hold within their originating batch and yield on a subsequent snapshot batch.
  // - 'matched' events hold against contradictions at or below the confirmed Host timestamp (`ts <= hostTs`),
  //   and release once the Host advances strictly past `hostTs` (`ts > hostTs`).
  if (obs && !agrees && !orphanReleased) {
    if (obs.guard !== 'matched' || (record.hostTs !== null && ts <= record.hostTs)) {
      return { decision: 'hold_observed', record: withAlive(), mergedRow: null };
    }
  }

  // 3. Poll-observed terminal guard while `openTurn` awaits its observer `turn.finished`:
  // Once an accepted non-running poll released `running` display authority and recorded `openTurn.terminal`,
  // an equal-or-older `running` observation (`ts <= max(terminal.ts, hostTs)`) cannot reverse completion,
  // bump `polledTurnGeneration`, or retire the undelivered `openTurn`.
  const openTerminal = record.openTurn?.terminal ?? null;
  const terminalWatermark = openTerminal
    ? Math.max(openTerminal.ts, record.hostTs ?? openTerminal.ts)
    : null;
  if (openTerminal && row.status === 'running' && ts <= terminalWatermark) {
    return { decision: 'hold_current', record: withAlive(), mergedRow: null };
  }

  // 4. Equal-timestamp tie-breaking for poll-only sessions (`!obs`):
  // Within the same snapshot batch, do not downgrade a non-idle status to idle at an identical timestamp.
  if (!obs && previousRow && record.hostTs !== null && ts === record.hostTs && row.status !== previousRow.status) {
    const independentBatch = batch > record.lastAppliedBatch;
    const strongerFact = previousRow.status === 'idle' && row.status !== 'idle';
    if (!independentBatch && !strongerFact) {
      return { decision: 'hold_current', record: withAlive(), mergedRow: null };
    }
  }

  const nextObserved = agrees ? Object.freeze({ ...obs, guard: 'matched' }) : null;
  let openTurn = record.openTurn;
  let retiredTurns = record.retiredTurns;
  // A poll seeing completion (`idle`/`error`/`aborted`) releases temporary `running` display ownership
  // (`nextObserved = null`) and records terminal confirmation evidence on `openTurn` without retiring it:
  // the observer's first legitimate `turn.finished` may still be in flight and will immediately inherit
  // `guard: 'matched'` if its outcome matches `openTurn.terminal.status`. Only a strictly newer polled
  // `running` turn (`ts > terminalWatermark`) supersedes and retires an unclosed `openTurn`.
  if (!agrees && openTurn) {
    if (row.status === 'running') {
      if (openTurn.id) retiredTurns = retireTurnId(retiredTurns, openTurn.id);
      openTurn = null;
    } else {
      openTurn = Object.freeze({
        ...openTurn,
        terminal: Object.freeze({ status: row.status, ts }),
      });
    }
  }

  const liveCompleted = row.status === 'idle' && previousRow?.liveCompleted === true;
  let revision = record.revision;
  if (previousRow && (previousRow.status !== row.status || previousRow.liveCompleted !== liveCompleted)) {
    revision++;
  }
  const enteredRunning = row.status === 'running' && previousRow?.status !== 'running';
  const polledTurnGeneration = record.polledTurnGeneration + (enteredRunning ? 1 : 0);
  const activityClock = enteredRunning ? nextClock() : record.activityClock;
  const hostTs = record.hostTs === null ? ts : Math.max(record.hostTs, ts);
  const minHostUpdatedAtMs = Math.max(record.minHostUpdatedAtMs, ts);
  const lastAppliedRpcSeq = Math.max(record.lastAppliedRpcSeq, callSeq);
  const lastAppliedBatch = Math.max(record.lastAppliedBatch, batch);

  const nextRecord = Object.freeze({
    ...record,
    turnId: nextObserved?.id ?? null,
    outcome: nextObserved?.outcome ?? null,
    openTurn,
    observed: nextObserved,
    retiredTurns,
    revision,
    lastAliveRpcSeq,
    lastAppliedRpcSeq,
    lastAppliedBatch,
    polledTurnGeneration,
    activityClock,
    hostTs,
    minHostUpdatedAtMs,
  });
  const mergedRow = {
    ...row,
    ...(previousRow?.projectPath !== undefined && row.projectPath === undefined ? { projectPath: previousRow.projectPath } : {}),
    liveCompleted,
    hostUpdatedAtMs: ts,
  };
  return { decision: 'apply_alive', record: nextRecord, mergedRow };
}

export function evaluateRpcResult(record, {
  kind,
  callSeq = 0,
  batch = 0,
  startEventSeq = 0,
  startCausalSeq = 0,
  row = null,
  previousRow = null,
  nextSequence = () => startCausalSeq + 1,
  nextClock = () => record.activityClock + 1,
} = {}) {
  // 1. Tombstone barrier: any RPC dispatched before a confirmed deletion is obsolete unless a newer live event cleared it.
  if (record.deletedAtCausalSeq > 0 && startCausalSeq < record.deletedAtCausalSeq) {
    return { decision: 'ignore_tombstoned', record, mergedRow: null };
  }
  // 2. Event dominance: any RPC dispatched before the latest accepted lifecycle event predates live turn state.
  if (record.eventSeq > startEventSeq) {
    return { decision: 'ignore_superseded_by_event', record, mergedRow: null };
  }

  if (kind === 'missing') {
    if (callSeq < record.lastAliveRpcSeq) {
      return { decision: 'ignore_older_than_alive', record, mergedRow: null };
    }
    const deletedAtCausalSeq = nextSequence();
    const nextRecord = Object.freeze({
      ...record,
      deletedAtCausalSeq,
      lastAppliedRpcSeq: Math.max(record.lastAppliedRpcSeq, callSeq),
    });
    return { decision: 'confirm_deleted', record: nextRecord, mergedRow: null };
  }

  if (kind === 'error') {
    if (callSeq < record.lastAppliedRpcSeq) {
      return { decision: 'ignore_older_rpc', record, mergedRow: null };
    }
    const nextRecord = Object.freeze({
      ...record,
      lastAppliedRpcSeq: Math.max(record.lastAppliedRpcSeq, callSeq),
    });
    return { decision: 'apply_error', record: nextRecord, mergedRow: null };
  }

  return reconcileAlive(record, { callSeq, batch, row, previousRow, nextClock });
}

export function evaluateDetailResponse(record, {
  callSeq = 0,
  batch = 0,
  startEventSeq = record.eventSeq,
  startCausalSeq = 0,
  startRevision = record.revision,
  startClock = record.settledClock,
  detailUpdatedAtMs,
  rawRow = null,
  currentRow = null,
  nextClock = () => record.activityClock + 1,
} = {}) {
  if (record.deletedAtCausalSeq > 0 && startCausalSeq < record.deletedAtCausalSeq) {
    return { decision: 'ignore_tombstoned', stale: false, record, mergedRow: null };
  }
  if (record.eventSeq > startEventSeq || record.revision !== startRevision || startClock < record.settledClock) {
    return { decision: 'stale_reread', stale: true, record, mergedRow: null };
  }
  if (!rawRow) {
    const ts = Number.isFinite(detailUpdatedAtMs) ? detailUpdatedAtMs : 0;
    const lastAliveRpcSeq = Math.max(record.lastAliveRpcSeq, callSeq);
    const minHostUpdatedAtMs = Math.max(record.minHostUpdatedAtMs, ts);
    const hostTs = ts > 0 ? (record.hostTs === null ? ts : Math.max(record.hostTs, ts)) : record.hostTs;
    const nextRecord = (lastAliveRpcSeq === record.lastAliveRpcSeq && minHostUpdatedAtMs === record.minHostUpdatedAtMs && hostTs === record.hostTs)
      ? record
      : Object.freeze({ ...record, lastAliveRpcSeq, minHostUpdatedAtMs, hostTs });
    return { decision: 'keep_poll_metadata', stale: false, record: nextRecord, mergedRow: null };
  }
  const effectiveRow = Number.isFinite(detailUpdatedAtMs) && rawRow.updatedAtMs !== detailUpdatedAtMs
    ? { ...rawRow, updatedAtMs: detailUpdatedAtMs }
    : rawRow;
  const out = reconcileAlive(record, {
    callSeq,
    batch,
    row: effectiveRow,
    previousRow: currentRow,
    nextClock,
  });
  return { ...out, stale: false };
}
