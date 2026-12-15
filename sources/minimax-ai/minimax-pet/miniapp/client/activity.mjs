// Public Page Agent adapter. No Host activity projection, private IPC or inferred asks/unread state.
import { t } from './i18n.mjs';
export const STATUS_ANIM = Object.freeze({ idle: 'idle', running: 'running', error: 'failed', aborted: 'idle', completed: 'review' });
const RAW_STATUSES = new Set(['idle', 'running', 'error', 'aborted']);
const PRIORITY = ['error', 'completed', 'running', 'aborted', 'idle'];
const codeOf = (error) => {
  const raw = error?.code || error?.message;
  return typeof raw === 'string' && raw ? raw.toLowerCase() : 'runtime_unavailable';
};
// Host 3.1.20+ rejects revoked reads with PERMISSION_DENIED; older Hosts use not_permitted.
const PERMISSION_CODES = new Set(['not_permitted', 'permission_denied']);
export const isPermissionError = (error) => PERMISSION_CODES.has(codeOf(error));
const invalid = () => Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
const displayStatus = (row) => row.liveCompleted ? 'completed' : row.status;
const emptyCounts = () => ({ total: 0, idle: 0, running: 0, error: 0, aborted: 0, completed: 0 });
const idOf = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;

/**
 * Public session API (`window.miniapp.session`) with the 3.1.6 `window.mcode.miniapp.agent`
 * fallback. Both expose the same sessions/session/observe/cancel shape to the activity source.
 * Defaults to the page's Host bridges; tests inject their own.
 */
export function createSessionAgentAdapter({ miniapp = globalThis.miniapp, legacyMiniapp = globalThis.mcode?.miniapp } = {}) {
  if (typeof miniapp?.session?.list !== 'function') return legacyMiniapp?.agent ?? null;
  return {
    sessions: () => miniapp.session.list(),
    session: (id) => id === undefined ? miniapp.session.get() : miniapp.session.get(id),
    observe: (target, opts) => miniapp.session.observe(target, opts),
    cancel: (requestId) => (miniapp.agent ?? legacyMiniapp?.agent)?.cancel?.(requestId),
  };
}

export function normalizeSession(raw, { detail = false } = {}) {
  if (!raw || typeof raw !== 'object' || !idOf(raw.sessionId) || !RAW_STATUSES.has(raw.status) || !Number.isSafeInteger(raw.updatedAtMs) || raw.updatedAtMs < 0 || (raw.title !== undefined && typeof raw.title !== 'string')) throw invalid();
  const session = { sessionId: raw.sessionId, title: (raw.title || t('desk.untitled')).slice(0, 1000), status: raw.status, updatedAtMs: raw.updatedAtMs };
  if (detail) {
    if (typeof raw.error?.message === 'string') session.error = raw.error.message;
    if (typeof raw.lastAssistantText === 'string') session.lastAssistantText = raw.lastAssistantText;
  } else if (typeof raw.workspaceDir === 'string') {
    session.projectPath = raw.isDefaultWorkspace ? '' : raw.workspaceDir;
  }
  return session;
}

export function createActivitySource({ agent, onChange, onSettled, onSessionMissing, extraSessionIds, openSessionId, refreshCatalog, allowSession = () => true, pollIntervalMs = 5000, pollingEnabled = true, now = Date.now, makeRequestId = () => `pet-observe-${globalThis.crypto.randomUUID()}` }) {
  let generation = 0;
  let sequence = 0;
  let detailSequence = 0;
  let inFlight = null;
  let catalogRefresh = null;
  let observer = null;
  let started = false;
  let disposed = false;
  let timer = null;
  let desiredId = null;
  let rows = new Map();
  const activity = new Map();
  // The newest Host timestamp seen per session. It outlives a reconnect, which forgets every
  // observed turn, so a completion can still tell a Host record of its own turn from an older one.
  const knownHostUpdatedAtMs = new Map();
  // The Host time seen before each session's current turn started, and a causal clock of finished
  // turns, so a completion and a detail read can tell whether they predate a finish. Both outlive
  // reconnects too.
  const preTurnHostUpdatedAtMs = new Map();
  const settledClockBySession = new Map();
  const activityClockBySession = new Map();
  let causalClock = 0;
  const noteHostUpdatedAtMs = (id, updatedAtMs) => knownHostUpdatedAtMs.set(id, Math.max(knownHostUpdatedAtMs.get(id) ?? 0, updatedAtMs));
  const removedAt = new Map();
  const latestSuccessRpc = new Map();
  let rpcSequence = 0;
  let pendingRevalidate = false;
  let snapshotIds = new Set();
  let verifiedOutside = new Map();
  let cardOwnerGen = 0;
  let cardTicket = 0;
  let cardState = { sessionId: null, ownerGen: 0, detail: null, fallback: null, loading: false, reading: false, error: null };
  const resetCard = () => {
    cardOwnerGen++;
    cardTicket++;
    cardState = { sessionId: null, ownerGen: cardOwnerGen, detail: null, fallback: null, loading: false, reading: false, error: null };
  };
  let state = { availability: 'connecting', sessions: [], originSession: null, selectedSessionId: null, detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null, error: null };
  const releaseWaiters = new Set();
  const current = (epoch) => !disposed && generation === epoch;
  const eventSequence = (id) => activity.get(id)?.eventSequence ?? 0;
  const order = (a, b) => b.updatedAtMs - a.updatedAtMs || eventSequence(b.sessionId) - eventSequence(a.sessionId) || a.sessionId.localeCompare(b.sessionId);

  function meta(id) {
    if (!activity.has(id)) activity.set(id, { revision: 0, eventSequence: 0, turnId: null, outcome: null, retiredTurns: [], retainOutsideList: false, minHostUpdatedAtMs: knownHostUpdatedAtMs.get(id) ?? 0, polledTurnGeneration: 0 });
    return activity.get(id);
  }
  function withIdentity(row) {
    const value = meta(row.sessionId);
    return { ...row, observedTurnId: value.turnId, polledTurnGeneration: value.polledTurnGeneration, activityRevision: value.revision, minHostUpdatedAtMs: value.minHostUpdatedAtMs, animationKey: JSON.stringify([generation, row.sessionId, value.turnId, value.revision, displayStatus(row)]) };
  }
  function aggregate(sessions) {
    const counts = emptyCounts();
    for (const row of sessions) { counts.total++; counts[displayStatus(row)]++; }
    const status = state.availability === 'ready' ? PRIORITY.find((name) => counts[name] > 0) ?? 'idle' : null;
    const primarySession = status ? sessions.find((row) => displayStatus(row) === status) ?? null : null;
    return { status, primarySession, counts, animationKey: primarySession?.animationKey ?? JSON.stringify([generation, status]) };
  }
  function emit(patch) {
    if (disposed) return;
    state = { ...state, ...patch, sessions: [...rows.values()].sort(order).map(withIdentity) };
    const combined = aggregate(state.sessions);
    onChange({ ...state, sessions: state.sessions.map((s) => ({ ...s })), originSession: state.originSession ? { ...state.originSession } : null, detail: state.detail ? { ...state.detail } : null, aggregate: { ...combined, counts: { ...combined.counts }, primarySession: combined.primarySession ? { ...combined.primarySession } : null } });
  }
  function advanceGeneration() {
    generation++;
    for (const stop of [...releaseWaiters]) stop();
    return generation;
  }
  function cancelObserver() {
    const previous = observer;
    if (previous && (!previous.cancelled || previous.cancelFailed)) {
      previous.cancelled = true;
      previous.cancelFailed = false;
      try { Promise.resolve(agent.cancel(previous.requestId)).catch(() => { previous.cancelFailed = true; }); }
      catch { previous.cancelFailed = true; /* Keep its slot occupied until observe settles. */ }
    }
    return previous;
  }
  function waitForObserver(previous, epoch) {
    return new Promise((resolve) => {
      const finish = (released) => { releaseWaiters.delete(stop); resolve(released && current(epoch)); };
      const stop = () => finish(false);
      releaseWaiters.add(stop);
      previous.done.then(() => finish(true));
    });
  }
  function clear(availability, error = null) {
    rows.clear(); activity.clear(); removedAt.clear(); latestSuccessRpc.clear(); pendingRevalidate = false; snapshotIds.clear(); verifiedOutside.clear(); detailSequence++; resetCard();
    emit({ availability, originSession: null, selectedSessionId: null, detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null, error });
  }
  function fail(error, epoch) {
    if (!current(epoch)) return;
    advanceGeneration();
    cancelObserver();
    if (isPermissionError(error)) { knownHostUpdatedAtMs.clear(); preTurnHostUpdatedAtMs.clear(); settledClockBySession.clear(); activityClockBySession.clear(); }
    clear(isPermissionError(error) ? 'not_permitted' : 'unavailable', codeOf(error));
  }
  function removeRow(id) { rows.delete(id); activity.delete(id); }
  const OFF_LIST_VERIFY_TTL_MS = 15_000;
  const OFF_LIST_VERIFY_SKIPS = 2;
  const isFreshVerified = (id) => {
    const entry = verifiedOutside.get(id);
    return Boolean(entry && entry.remainingSkips > 0 && (now() - entry.verifiedAtMs) < OFF_LIST_VERIFY_TTL_MS);
  };
  function mergeSnapshot(row) {
    const previous = rows.get(row.sessionId) ?? verifiedOutside.get(row.sessionId)?.row;
    const liveCompleted = row.status === 'idle' && previous?.liveCompleted === true;
    const value = meta(row.sessionId);
    if (previous && (previous.status !== row.status || previous.liveCompleted !== liveCompleted)) value.revision++;
    // Observing `running` in a snapshot proves a newer turn has started since any prior idle completion,
    // without inventing a fake `observedTurnId` that `ask-observer` would forward to the Host.
    if (row.status === 'running' && previous?.status !== 'running') {
      value.polledTurnGeneration++;
      activityClockBySession.set(row.sessionId, ++causalClock);
      if (cardState.sessionId === row.sessionId) cardState = { ...cardState, fallback: null };
    }
    // A listed or directly read row carries the Host's own timestamp; later Host reads are never older.
    value.minHostUpdatedAtMs = Math.max(value.minHostUpdatedAtMs, row.updatedAtMs);
    noteHostUpdatedAtMs(row.sessionId, row.updatedAtMs);
    return { ...row, liveCompleted, hostUpdatedAtMs: row.updatedAtMs };
  }
  function attachDetailMeta(id, detail, row) {
    const value = meta(id);
    value.minHostUpdatedAtMs = Math.max(value.minHostUpdatedAtMs, detail.updatedAtMs);
    noteHostUpdatedAtMs(id, detail.updatedAtMs);
    return { ...detail, hostStatus: detail.status, hostUpdatedAtMs: detail.updatedAtMs,
      minHostUpdatedAtMs: value.minHostUpdatedAtMs, observedTurnId: value.turnId, polledTurnGeneration: value.polledTurnGeneration, activityRevision: value.revision,
      ...(row ? { title: row.title, status: row.status, updatedAtMs: row.updatedAtMs } : {}) };
  }
  async function readCard(id, { showLoading = true } = {}, epoch = generation, ownerGen = cardState.ownerGen) {
    if (disposed || !current(epoch) || state.availability !== 'ready' || !idOf(id) || id.startsWith('pet:') || !allowSession(id)) return;
    if (cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
    const ticket = ++cardTicket;
    const requestClock = causalClock;
    const previous = cardState.detail;
    cardState = { ...cardState, detail: previous, loading: Boolean(showLoading && !previous), reading: true, error: null };
    emit({});
    try {
      let callSeq = ++rpcSequence;
      let raw = await agent.session(id);
      if (!current(epoch) || ticket !== cardTicket || cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
      if (requestClock < (settledClockBySession.get(id) ?? 0)) {
        callSeq = ++rpcSequence;
        raw = await agent.session(id);
        if (!current(epoch) || ticket !== cardTicket || cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
      }
      if (!raw) {
        cardTicket++;
        removedAt.set(id, ++sequence);
        verifiedOutside.delete(id);
        cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, error: 'session_not_found' };
        onSessionMissing?.(id);
        emit({});
        return;
      }
      const row = normalizeSession(raw);
      const detail = normalizeSession(raw, { detail: true });
      if (row.sessionId !== id) throw invalid();
      latestSuccessRpc.set(id, Math.max(latestSuccessRpc.get(id) ?? 0, callSeq));
      const merged = mergeSnapshot(row);
      if (!rows.has(id) && !snapshotIds.has(id)) verifiedOutside.set(id, { row: withIdentity(merged), verifiedAtMs: now(), remainingSkips: OFF_LIST_VERIFY_SKIPS });
      cardState = { ...cardState, detail: attachDetailMeta(id, detail), loading: false, reading: false, error: null };
      emit({});
    } catch (error) {
      if (!current(epoch) || ticket !== cardTicket || cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
      const code = codeOf(error);
      if (isPermissionError(error) || code === 'runtime_unavailable') { fail(error, epoch); return; }
      if (code === 'session_not_found') {
        cardTicket++;
        removedAt.set(id, ++sequence);
        verifiedOutside.delete(id);
        cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, error: code };
        onSessionMissing?.(id);
      } else {
        cardState = { ...cardState, detail: null, loading: false, reading: false, error: code };
      }
      emit({});
    }
  }
  async function readDetail(epoch = generation) {
    const id = state.selectedSessionId;
    const ticket = ++detailSequence;
    if (!id || !current(epoch) || !allowSession(id)) return;
    // A background refresh of the same visible task must not replace its long
    // reply with a short loading placeholder, which collapses native scrollTop.
    // Selection changes and visibility/error paths still clear the old detail.
    const previous = rows.has(id) && state.detail?.sessionId === id ? state.detail : null;
    emit({ detail: previous, detailLoading: true, detailError: null, detailErrorSessionId: null });
    // The read is only as new as the activity seen when it started.
    const { turnId: observedTurnId, revision: activityRevision } = meta(id);
    try {
      const requestClock = causalClock;
      const raw = await agent.session(id);
      if (!current(epoch) || ticket !== detailSequence || state.selectedSessionId !== id) return;
      if (!raw) throw Object.assign(new Error('session_not_found'), { code: 'session_not_found' });
      const detail = normalizeSession(raw, { detail: true });
      if (detail.sessionId !== id) throw invalid();
      const row = rows.get(id);
      if (!row) return;
      // Activity changed during the read: its answer may predate that change, so read again.
      const value = meta(id);
      // A finish arrived during the read, even across a reconnect: its answer may predate it.
      if (value.revision !== activityRevision || requestClock < (settledClockBySession.get(id) ?? 0)) { void readDetail(epoch); return; }
      value.minHostUpdatedAtMs = Math.max(value.minHostUpdatedAtMs, detail.updatedAtMs);
      noteHostUpdatedAtMs(id, detail.updatedAtMs);
      emit({ detail: { ...detail, hostStatus: detail.status, hostUpdatedAtMs: detail.updatedAtMs, minHostUpdatedAtMs: value.minHostUpdatedAtMs, observedTurnId, activityRevision,
        title: row.title, status: row.status, updatedAtMs: row.updatedAtMs }, detailLoading: false, detailError: null, detailErrorSessionId: null });
    } catch (error) {
      if (!current(epoch) || ticket !== detailSequence) return;
      if (codeOf(error) === 'session_not_found') {
        if (cardState.sessionId === id) cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, error: 'session_not_found' };
        onSessionMissing?.(id);
        removeRow(id);
        removedAt.set(id, ++sequence);
        if (desiredId === id) desiredId = null;
        emit({ selectedSessionId: null, detail: null, detailLoading: false, detailError: 'session_not_found', detailErrorSessionId: id, ...(state.originSession?.sessionId === id ? { originSession: null } : {}) });
      } else if (isPermissionError(error) || codeOf(error) === 'runtime_unavailable') fail(error, epoch);
      else emit({ detail: null, detailLoading: false, detailError: codeOf(error), detailErrorSessionId: id });
    }
  }
  function onEvent(event, epoch) {
    if (!current(epoch) || !event || !idOf(event.sessionId)) return;
    if (!['turn.started', 'turn.finished'].includes(event.type)) return; // Never retain message text from observer events.
    if (event.type === 'turn.finished' && !['finished', 'error', 'aborted'].includes(event.status)) return;
    const value = meta(event.sessionId);
    const turnId = idOf(event.turnId);
    const outcome = event.type === 'turn.started' ? 'running' : event.status;
    if (turnId && value.retiredTurns.includes(turnId)) return;
    if (turnId && value.turnId === turnId && value.outcome && value.outcome !== 'running') return;
    // A delayed terminal event from another turn cannot finish the current running turn.
    if (event.type === 'turn.finished' && turnId && value.turnId && value.turnId !== turnId && value.outcome === 'running') return;
    if (value.turnId === turnId && value.outcome === outcome) return;
    if (turnId !== value.turnId && value.turnId) {
      value.retiredTurns.push(value.turnId);
      if (value.retiredTurns.length > 8) value.retiredTurns.shift();
    }
    value.turnId = turnId;
    value.outcome = outcome;
    value.revision++;
    value.eventSequence = ++sequence;
    value.retainOutsideList = true;
    removedAt.delete(event.sessionId);
    const previous = rows.get(event.sessionId);
    // Every Host record of a new turn is newer than the last Host timestamp seen before it.
    if (event.type === 'turn.started') {
      const before = Math.max(previous?.hostUpdatedAtMs ?? 0, value.minHostUpdatedAtMs);
      if (before > 0) value.minHostUpdatedAtMs = before + 1;
    }
    const status = outcome === 'finished' ? 'idle' : outcome;
    rows.set(event.sessionId, { ...previous, sessionId: event.sessionId, title: typeof event.title === 'string' && event.title ? event.title.slice(0, 1000) : previous?.title || t('desk.untitled'), status, updatedAtMs: now(), liveCompleted: outcome === 'finished' });
    activityClockBySession.set(event.sessionId, ++causalClock);
    if (event.type === 'turn.started') {
      value.polledTurnGeneration = 0;
      preTurnHostUpdatedAtMs.set(event.sessionId, knownHostUpdatedAtMs.get(event.sessionId) ?? null);
    }
    if (event.type === 'turn.finished') {
      value.polledTurnGeneration = 0;
      settledClockBySession.set(event.sessionId, ++causalClock);
      onSettled?.(event);
      // A later finish whose start was missed while disconnected has no known baseline.
      preTurnHostUpdatedAtMs.delete(event.sessionId);
    }
    // The selected reply belongs to the previous turn; a new turn starts without it.
    let promotedCard = false;
    if (cardState.sessionId === event.sessionId) {
      cardTicket++;
      const nextFallback = event.type === 'turn.started' || (turnId && cardState.fallback?.turnId && cardState.fallback.turnId !== turnId)
        ? null : cardState.fallback;
      // Once an observer event places the open card's session into `rows`, promote it to selected-detail ownership.
      cardState = { ...cardState, detail: null, fallback: nextFallback, loading: false, reading: false, error: null };
      if (state.selectedSessionId !== event.sessionId) {
        desiredId = event.sessionId;
        promotedCard = true;
      }
    }
    emit({
      ...(promotedCard ? { selectedSessionId: event.sessionId, detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null } : {}),
      ...(event.type === 'turn.started' && state.selectedSessionId === event.sessionId ? { detail: null } : {}),
    });
    if (event.type === 'turn.started' && !allowSession(event.sessionId) && refreshCatalog && !catalogRefresh) {
      // A newly created desktop chat may not be in the last sidebar snapshot.
      catalogRefresh = Promise.resolve().then(refreshCatalog);
      void catalogRefresh.then(() => {
        catalogRefresh = null;
        if (current(epoch)) emit({});
      }, () => { catalogRefresh = null; });
    }
    if (state.selectedSessionId === event.sessionId) void readDetail(epoch);
  }
  function startObserver(epoch) {
    const next = { requestId: makeRequestId(), cancelled: false, done: null };
    observer = next;
    let subscription;
    try { subscription = agent.observe({ all: true, requestId: next.requestId }, { onEvent: (event) => onEvent(event, epoch) }); }
    catch (error) { if (observer === next) observer = null; fail(error, epoch); return false; }
    const ended = (error) => {
      if (observer === next) observer = null;
      if (!next.cancelled) fail(error, epoch);
    };
    next.done = Promise.resolve(subscription).then(
      () => ended({ code: 'runtime_unavailable' }),
      (error) => ended(error),
    );
    return true;
  }
  // The SDK list is only the latest 50. Revalidate previously observed off-list roots with
  // session(id), which checks current visibility/deletion. Never retain its reply text here.
  async function readOutsideList(ids, epoch, softIds = new Set(), openId = null) {
    const results = new Map();
    let cursor = 0;
    async function worker() {
      while (current(epoch) && cursor < ids.length) {
        const id = ids[cursor++];
        const before = eventSequence(id);
        const callSeq = ++rpcSequence;
        try {
          const raw = await agent.session(id);
          if (!current(epoch)) return;
          if (!raw) { results.set(id, { row: null, detail: null, missing: true, before, callSeq }); continue; }
          const row = normalizeSession(raw);
          if (row.sessionId !== id) throw invalid();
          latestSuccessRpc.set(id, Math.max(latestSuccessRpc.get(id) ?? 0, callSeq));
          const detail = id === openId ? normalizeSession(raw, { detail: true }) : null;
          results.set(id, { row, detail, missing: false, before, callSeq });
        } catch (error) {
          if (!current(epoch)) return;
          if (codeOf(error) === 'session_not_found') results.set(id, { row: null, detail: null, missing: true, before, callSeq });
          else if (softIds.has(id) && !isPermissionError(error) && codeOf(error) !== 'runtime_unavailable') {
            // An isolated failure on a restored off-list record hides only that record, not the healthy snapshot.
            results.set(id, { row: null, detail: null, missing: false, before, callSeq });
          } else throw error;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    return results;
  }
  async function readSnapshot(epoch) {
    const before = sequence;
    try {
      const [result, originRaw] = await Promise.all([agent.sessions(), agent.session().catch((error) => {
        if (codeOf(error) === 'session_not_found') return null;
        throw error;
      }), refreshCatalog?.()]);
      if (!current(epoch)) return;
      if (!result || !Array.isArray(result.sessions)) throw invalid();
      const incoming = result.sessions.map((raw) => normalizeSession(raw));
      if (new Set(incoming.map((s) => s.sessionId)).size !== incoming.length) throw invalid();
      const origin = originRaw ? normalizeSession(originRaw) : null;
      if (origin && !incoming.some((s) => s.sessionId === origin.sessionId)) incoming.push(origin);
      const incomingIds = new Set(incoming.map((row) => row.sessionId));
      const retainedIds = [...rows.keys()].filter((id) => !incomingIds.has(id) && allowSession(id) && activity.get(id)?.retainOutsideList);
      const retainedSet = new Set(retainedIds);
      const openId = idOf(openSessionId?.());
      if (cardState.sessionId && cardState.sessionId !== openId) resetCard();
      // An intentionally retained open card reacquires a fresh empty owner generation on reconnect
      // without restoring any old reply before the Host verifies it.
      if (openId && !openId.startsWith('pet:') && !cardState.sessionId && allowSession(openId)) {
        cardOwnerGen++;
        cardTicket++;
        cardState = { sessionId: openId, ownerGen: cardOwnerGen, detail: null, fallback: null, loading: false, reading: false, error: null };
      }
      const dispatchedCardOwner = cardState.sessionId === openId ? cardState.ownerGen : -1;
      const dispatchedCardTicket = cardTicket;
      const freshAtDispatch = new Set([...verifiedOutside.keys()].filter(isFreshVerified));
      const monitorOpen = openId && !openId.startsWith('pet:') && !incomingIds.has(openId) && !retainedSet.has(openId) && allowSession(openId) ? [openId] : [];
      const unverifiedExtra = (extraSessionIds?.() ?? []).filter((id) => idOf(id) && !id.startsWith('pet:') && !incomingIds.has(id) && !retainedSet.has(id) && !freshAtDispatch.has(id) && allowSession(id));
      const softIds = new Set([...monitorOpen, ...unverifiedExtra]);
      const outsideIds = [...retainedIds, ...softIds];
      const outside = await readOutsideList(outsideIds, epoch, softIds, monitorOpen[0] ?? null);
      if (!current(epoch)) return;
      const latestOpenId = idOf(openSessionId?.());
      if (cardState.sessionId && cardState.sessionId !== latestOpenId) resetCard();
      const cardUnchanged = (id) => id === latestOpenId && cardState.sessionId === id
        && cardState.ownerGen === dispatchedCardOwner && cardTicket === dispatchedCardTicket;
      const next = new Map();
      const nextVerifiedOutside = new Map();
      for (const [id, entry] of verifiedOutside) {
        if ((removedAt.get(id) ?? 0) > before) continue;
        if (!incomingIds.has(id) && !outside.has(id) && freshAtDispatch.has(id)) {
          nextVerifiedOutside.set(id, { ...entry, remainingSkips: Math.max(0, entry.remainingSkips - 1) });
        }
      }
      for (const row of incoming) {
        if ((removedAt.get(row.sessionId) ?? 0) > before) continue;
        const previous = rows.get(row.sessionId);
        next.set(row.sessionId, eventSequence(row.sessionId) > before && previous ? { ...row, ...previous } : mergeSnapshot(row));
      }
      for (const [id, checked] of outside) {
        if ((removedAt.get(id) ?? 0) > before) continue;
        if (eventSequence(id) > checked.before) {
          if (rows.has(id)) next.set(id, rows.get(id));
          if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
          continue;
        }
        // If this read was dispatched for the open card, discard its result if the card was closed,
        // reopened, or refreshed by a newer request while the poll was in flight, without dropping rows.
        if (monitorOpen[0] === id && !cardUnchanged(id)) {
          if (rows.has(id)) next.set(id, rows.get(id));
          if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
          continue;
        }
        if (checked.row) {
          const merged = mergeSnapshot(checked.row);
          // Only lightweight summary metadata is retained in verifiedOutside; full reply text lives solely
          // on cardState while `id` remains the active open card.
          nextVerifiedOutside.set(id, { row: withIdentity(merged), verifiedAtMs: now(), remainingSkips: OFF_LIST_VERIFY_SKIPS });
          if (rows.has(id) && activity.get(id)?.retainOutsideList) next.set(id, merged);
          if (checked.detail && cardUnchanged(id)) {
            cardTicket++;
            cardState = { ...cardState, detail: attachDetailMeta(id, checked.detail), loading: false, reading: false, error: null };
          }
        } else if (checked.missing && (rows.has(id) || softIds.has(id))) {
          if ((checked.callSeq ?? 0) < (latestSuccessRpc.get(id) ?? 0)) {
            if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
            continue;
          }
          removedAt.set(id, ++sequence);
          if (id === latestOpenId && cardState.sessionId === id) {
            cardTicket++;
            cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, error: 'session_not_found' };
          }
          // Gone with no newer event since the check: the Host no longer has it.
          onSessionMissing?.(id);
        }
      }
      // Events that arrived after the list was requested may introduce entirely new roots.
      for (const [id, row] of rows) if (eventSequence(id) > before && !incomingIds.has(id) && !outside.has(id)) next.set(id, row);
      rows = next;
      snapshotIds = incomingIds;
      verifiedOutside = nextVerifiedOutside;
      for (const id of activity.keys()) if (!rows.has(id) && !verifiedOutside.has(id)) activity.delete(id);
      for (const [id, serial] of removedAt) if (serial <= before) removedAt.delete(id);
      if (desiredId && !rows.has(desiredId)) desiredId = null;
      // An open card whose session entered `rows` (listed or observer-retained) transfers to selected-detail ownership.
      if (cardState.sessionId && rows.has(cardState.sessionId)) {
        cardTicket++;
        cardState = { ...cardState, detail: null, loading: false, reading: false, error: null };
        desiredId = cardState.sessionId;
      }
      const selected = desiredId ?? (origin && rows.has(origin.sessionId) ? origin.sessionId : null);
      const matchingDetail = selected && state.detail?.sessionId === selected;
      emit({ availability: 'ready', originSession: origin && rows.has(origin.sessionId) ? rows.get(origin.sessionId) : null, selectedSessionId: selected, error: null,
        ...(!matchingDetail ? { detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null } : {}) });
      if (selected) void readDetail(epoch);
      else { detailSequence++; emit({ detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null }); }
    } catch (error) { fail(error, epoch); }
  }
  function refresh() {
    if (disposed) return Promise.resolve();
    if (!agent || ['sessions', 'session', 'observe', 'cancel'].some((name) => typeof agent[name] !== 'function')) {
      advanceGeneration(); cancelObserver(); clear('unavailable', 'unsupported'); return Promise.resolve();
    }
    if (inFlight?.epoch === generation) {
      // A later refresh can retry a failed cancel, while preserving the release barrier.
      if (observer?.cancelled && observer.cancelFailed) cancelObserver();
      return inFlight.promise;
    }
    const reconnect = state.availability !== 'ready';
    let previous = null;
    if (reconnect) {
      advanceGeneration();
      previous = cancelObserver();
      clear('connecting');
    }
    const epoch = generation;
    const operation = { epoch, promise: null };
    operation.promise = (async () => {
      // cancel() acknowledges a request, not release of the Host observer slot.
      // Admit the global observer before publishing ready to detailed followers.
      if (previous && !await waitForObserver(previous, epoch)) return;
      if (!current(epoch) || (reconnect && !startObserver(epoch))) return;
      // A synchronously failing observer must not be followed by a reviving snapshot.
      if (!observer) return;
      await readSnapshot(epoch);
    })().finally(() => {
      if (inFlight === operation) inFlight = null;
      if (pendingRevalidate && !disposed && state.availability === 'ready' && !inFlight) {
        pendingRevalidate = false;
        void refresh();
      }
    });
    inFlight = operation;
    return operation.promise;
  }
  function syncTimer() {
    clearInterval(timer);
    timer = started && !disposed && pollingEnabled && pollIntervalMs > 0
      ? setInterval(() => { void refresh(); }, pollIntervalMs) : null;
  }

  return {
    start() { if (started || disposed) return inFlight?.promise ?? Promise.resolve(); started = true; emit({}); syncTimer(); return refresh(); },
    setPollingEnabled(enabled) {
      if (disposed || pollingEnabled === enabled) return;
      pollingEnabled = enabled;
      syncTimer();
      if (started && enabled) void refresh();
    },
    refresh,
    preTurnHostUpdatedAtMs: (id) => preTurnHostUpdatedAtMs.get(id) ?? null,
    clock: () => causalClock,
    sequence: () => sequence,
    settledClock: (id) => settledClockBySession.get(id) ?? 0,
    activityClock: (id) => activityClockBySession.get(id) ?? 0,
    verifiedSession: (id) => rows.has(id) ? withIdentity(rows.get(id)) : verifiedOutside.get(id)?.row ?? null,
    isVerifiedSession: (id) => rows.has(id) || snapshotIds.has(id) || verifiedOutside.has(id),
    revalidateOffList() {
      if (disposed) return;
      for (const [id, entry] of verifiedOutside) verifiedOutside.set(id, { ...entry, remainingSkips: 0 });
      if (state.availability !== 'ready') return;
      if (inFlight?.epoch === generation) { pendingRevalidate = true; return; }
      void refresh();
    },
    card: (id) => cardState.sessionId === id ? cardState : null,
    openCard(id, { showLoading = true, fallback = null } = {}) {
      if (disposed) return Promise.resolve();
      cardOwnerGen++;
      cardTicket++;
      cardState = { sessionId: id, ownerGen: cardOwnerGen, detail: null, fallback: fallback ?? null, loading: false, reading: false, error: null };
      if (!idOf(id) || id.startsWith('pet:') || state.availability !== 'ready') { emit({}); return Promise.resolve(); }
      if (rows.has(id)) {
        desiredId = id;
        emit({ selectedSessionId: id, detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null });
        return readDetail();
      }
      return readCard(id, { showLoading }, generation, cardOwnerGen);
    },
    noteCardFallback(id, completion) {
      if (disposed || !completion || cardState.sessionId !== id) return;
      if (!cardState.fallback || cardState.fallback.turnId !== completion.turnId || completion.text.length > cardState.fallback.text.length) {
        cardState = { ...cardState, fallback: completion };
      }
    },
    clearCardFallback(id) {
      if (!disposed && cardState.sessionId === id && cardState.fallback) cardState = { ...cardState, fallback: null };
    },
    readCard: (id, options) => readCard(id, options),
    closeCard() { if (!disposed && cardState.sessionId) { resetCard(); emit({}); } },
    /** A read the page made directly was refused: drop everything now, before any refresh answers. */
    revoke(error = { code: 'permission_denied' }) { if (!disposed) fail(error, generation); },
    selectSession(id) {
      if (state.availability !== 'ready' || !rows.has(id)) throw Object.assign(new Error('session_not_found'), { code: 'session_not_found' });
      desiredId = id;
      emit({ selectedSessionId: id, detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null });
      return readDetail();
    },
    clearCompleted() {
      if (disposed) return;
      const selected = state.selectedSessionId;
      const reread = Boolean(selected && rows.get(selected)?.liveCompleted);
      for (const [id, row] of rows) {
        if (!row.liveCompleted) continue;
        const value = meta(id);
        value.revision++;
        value.retainOutsideList = false;
        if (snapshotIds.has(id)) rows.set(id, { ...row, liveCompleted: false });
        else removeRow(id);
      }
      if (state.selectedSessionId && !rows.has(state.selectedSessionId)) {
        desiredId = null;
        detailSequence++;
        emit({ selectedSessionId: null, detail: null, detailLoading: false, detailError: null, detailErrorSessionId: null });
      } else {
        emit({});
        // Its revision moved, so the shown detail no longer counts as current until read again.
        if (reread) void readDetail();
      }
    },
    dispose() { if (disposed) return; disposed = true; pendingRevalidate = false; advanceGeneration(); detailSequence++; resetCard(); clearInterval(timer); cancelObserver(); rows.clear(); activity.clear(); removedAt.clear(); latestSuccessRpc.clear(); snapshotIds.clear(); verifiedOutside.clear(); knownHostUpdatedAtMs.clear(); preTurnHostUpdatedAtMs.clear(); settledClockBySession.clear(); activityClockBySession.clear(); },
  };
}
