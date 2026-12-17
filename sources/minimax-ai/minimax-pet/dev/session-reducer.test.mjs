import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptLifecycleEvent,
  createSessionRecord,
  evaluateDetailResponse,
  evaluateRpcResult,
} from '../miniapp/client/session-reducer.mjs';
import { buildTaskPreviewState, projectSessionView } from '../miniapp/client/compact-task-state.mjs';

const makeRow = (sessionId, status = 'idle', updatedAtMs = 1000) => ({
  sessionId,
  title: `Task ${sessionId}`,
  status,
  updatedAtMs,
});

test('I_EVENT_DOM: lifecycle events dominate in-flight alive or missing RPCs started at an older eventSequence', () => {
  let seq = 0;
  let clock = 0;
  let rec = createSessionRecord('a', { minHostUpdatedAtMs: 1000 });

  // RPC #1 dispatched before turn B starts (startEventSeq = 0, startCausalSeq = 0)
  const startEventSeq = rec.eventSeq;
  const startCausalSeq = seq;

  const ev1 = acceptLifecycleEvent(rec, { type: 'turn.started', sessionId: 'a', turnId: 'turn-B' }, {
    previousHostUpdatedAtMs: 1000,
    knownHostUpdatedAtMs: 1000,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(ev1.accepted, true);
  assert.equal(ev1.status, 'running');
  rec = ev1.record;
  assert.equal(rec.eventSeq > startEventSeq, true);
  assert.equal(rec.minHostUpdatedAtMs, 1001);
  assert.equal(rec.preTurnHostUpdatedAtMs, 1000);

  // Delayed alive RPC from before turn-B started is rejected
  const staleAlive = evaluateRpcResult(rec, {
    kind: 'alive',
    callSeq: 1,
    startEventSeq,
    startCausalSeq,
    row: makeRow('a', 'idle', 1000),
    previousRow: makeRow('a', 'running', 1200),
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(staleAlive.decision, 'ignore_superseded_by_event');
  assert.equal(staleAlive.record.outcome, 'running');
  assert.equal(staleAlive.mergedRow, null);

  // Delayed missing RPC from before turn-B started is also rejected without setting a tombstone
  const staleMissing = evaluateRpcResult(rec, {
    kind: 'missing',
    callSeq: 2,
    startEventSeq,
    startCausalSeq,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(staleMissing.decision, 'ignore_superseded_by_event');
  assert.equal(staleMissing.record.deletedAtCausalSeq, 0);
});

test('I_RPC_MONO: older off-list poll response never overwrites a newer direct read (Round-5 P2 #2)', () => {
  let seq = 0;
  let clock = 0;
  let rec = createSessionRecord('off-a');

  // Newer direct read (callSeq = 3) finishes first, reporting turn B failed with status 'error'
  const direct = evaluateRpcResult(rec, {
    kind: 'alive',
    callSeq: 3,
    startEventSeq: rec.eventSeq,
    startCausalSeq: seq,
    row: makeRow('off-a', 'error', 1500),
    previousRow: makeRow('off-a', 'idle', 1000),
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(direct.decision, 'apply_alive');
  assert.equal(direct.mergedRow.status, 'error');
  assert.equal(direct.record.lastAppliedRpcSeq, 3);
  assert.equal(direct.record.lastAliveRpcSeq, 3);
  rec = direct.record;

  // Older off-list periodic poll (callSeq = 2) arrives late with stale 'idle' status from turn A
  const latePoll = evaluateRpcResult(rec, {
    kind: 'alive',
    callSeq: 2,
    startEventSeq: rec.eventSeq,
    startCausalSeq: 0,
    row: makeRow('off-a', 'idle', 1000),
    previousRow: direct.mergedRow,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(latePoll.decision, 'ignore_older_rpc');
  assert.equal(latePoll.mergedRow, null);
  assert.equal(latePoll.record.lastAppliedRpcSeq, 3);
  assert.equal(latePoll.record.minHostUpdatedAtMs, 1500);

  // Transient RPC error (kind: 'error') also obeys event dominance and monotonic callSeq
  const olderErr = evaluateRpcResult(rec, {
    kind: 'error',
    callSeq: 1,
    startEventSeq: rec.eventSeq,
    startCausalSeq: 0,
  });
  assert.equal(olderErr.decision, 'ignore_older_rpc');
  assert.equal(olderErr.record.lastAppliedRpcSeq, 3);

  const newerErr = evaluateRpcResult(rec, {
    kind: 'error',
    callSeq: 4,
    startEventSeq: rec.eventSeq,
    startCausalSeq: 0,
  });
  assert.equal(newerErr.decision, 'apply_error');
  assert.equal(newerErr.record.lastAppliedRpcSeq, 4);

  const evAfter = acceptLifecycleEvent(newerErr.record, { type: 'turn.started', sessionId: 'off-a', turnId: 't-live' }, {
    previousHostUpdatedAtMs: 1500,
    knownHostUpdatedAtMs: 1500,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  const preEventErr = evaluateRpcResult(evAfter.record, {
    kind: 'error',
    callSeq: 5,
    startEventSeq: 0,
    startCausalSeq: 0,
  });
  assert.equal(preEventErr.decision, 'ignore_superseded_by_event');
});

test('I_TOMBSTONE: alive watermark blocks older missing RPCs, and deletion tombstone blocks pre-deletion alive polls until a new event arrives', () => {
  let seq = 10;
  let clock = 0;

  // Case A: Newer alive poll (callSeq = 5) lands before hung direct read (callSeq = 2) rejects SESSION_NOT_FOUND
  let recA = createSessionRecord('x');
  const aliveFirst = evaluateRpcResult(recA, {
    kind: 'alive',
    callSeq: 5,
    startEventSeq: 0,
    startCausalSeq: 10,
    row: makeRow('x', 'idle', 1200),
    previousRow: null,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(aliveFirst.decision, 'apply_alive');
  recA = aliveFirst.record;

  const lateMissing = evaluateRpcResult(recA, {
    kind: 'missing',
    callSeq: 2,
    startEventSeq: 0,
    startCausalSeq: 10,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(lateMissing.decision, 'ignore_older_than_alive');
  assert.equal(lateMissing.record.deletedAtCausalSeq, 0);

  // Case B: Direct read (callSeq = 2) confirms deletion first; in-flight poll (callSeq = 3, started before tombstone) arrives later
  let recB = createSessionRecord('y');
  const pollStartCausal = seq; // started at 10
  const confirmedDelete = evaluateRpcResult(recB, {
    kind: 'missing',
    callSeq: 2,
    startEventSeq: 0,
    startCausalSeq: 10,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(confirmedDelete.decision, 'confirm_deleted');
  assert.equal(confirmedDelete.record.deletedAtCausalSeq > pollStartCausal, true);
  recB = confirmedDelete.record;

  const preDeletePoll = evaluateRpcResult(recB, {
    kind: 'alive',
    callSeq: 3,
    startEventSeq: 0,
    startCausalSeq: pollStartCausal,
    row: makeRow('y', 'idle', 1100),
    previousRow: null,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(preDeletePoll.decision, 'ignore_tombstoned');
  assert.equal(preDeletePoll.mergedRow, null);

  // A new live lifecycle event clears the tombstone
  const revived = acceptLifecycleEvent(recB, { type: 'turn.started', sessionId: 'y', turnId: 't-new' }, {
    previousHostUpdatedAtMs: 0,
    knownHostUpdatedAtMs: null,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  assert.equal(revived.accepted, true);
  assert.equal(revived.record.deletedAtCausalSeq, 0);
});

test('evaluateDetailResponse detects mid-flight revision or settled-clock advances and updates minHostUpdatedAtMs monotonically', () => {
  let seq = 0;
  let clock = 0;
  let rec = createSessionRecord('a', { minHostUpdatedAtMs: 1000 });
  const startRevision = rec.revision;
  const startClock = clock;

  const finished = acceptLifecycleEvent(rec, { type: 'turn.finished', sessionId: 'a', turnId: 't1', status: 'finished' }, {
    previousHostUpdatedAtMs: 1000,
    knownHostUpdatedAtMs: 1000,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  rec = finished.record;

  const staleCheck = evaluateDetailResponse(rec, { startRevision, startClock, detailUpdatedAtMs: 1000 });
  assert.equal(staleCheck.stale, true);

  const freshCheck = evaluateDetailResponse(rec, { startRevision: rec.revision, startClock: clock, detailUpdatedAtMs: 1500 });
  assert.equal(freshCheck.stale, false);
  assert.equal(freshCheck.record.minHostUpdatedAtMs, 1500);

  // Pending paired lifecycle outcomes ('error', 'aborted', 'finished', 'running') hold against BOTH
  // contradictory detail responses and contradictory list snapshots, then release once confirmed and superseded.
  for (const [outcome, rowStatus, badStatus] of [
    ['error', 'error', 'idle'],
    ['aborted', 'aborted', 'idle'],
    ['finished', 'idle', 'running'],
    ['running', 'running', 'idle'],
  ]) {
    let r = createSessionRecord(`obs-${outcome}`, { minHostUpdatedAtMs: 1000 });
    r = acceptLifecycleEvent(r, { type: 'turn.started', sessionId: `obs-${outcome}`, turnId: 't-obs' }, {
      batch: 1,
      previousHostUpdatedAtMs: 1000,
      knownHostUpdatedAtMs: 1000,
      nextSequence: () => ++seq,
      nextClock: () => ++clock,
    }).record;
    if (outcome !== 'running') {
      r = acceptLifecycleEvent(r, { type: 'turn.finished', sessionId: `obs-${outcome}`, turnId: 't-obs', status: outcome }, {
        batch: 1,
        previousHostUpdatedAtMs: 1000,
        knownHostUpdatedAtMs: 1000,
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      }).record;
    }
    const currentRow = { sessionId: `obs-${outcome}`, title: 'T', status: rowStatus, updatedAtMs: 1000, liveCompleted: outcome === 'finished' };
    const outDetail = evaluateDetailResponse(r, {
      callSeq: 10,
      batch: 1,
      startEventSeq: r.eventSeq,
      startCausalSeq: seq,
      startRevision: r.revision,
      startClock: clock,
      detailUpdatedAtMs: 1200,
      rawRow: makeRow(`obs-${outcome}`, badStatus, 1200),
      currentRow,
      nextClock: () => ++clock,
    });
    assert.equal(outDetail.stale, false, outcome);
    assert.equal(outDetail.decision, 'hold_observed', outcome);
    assert.equal(outDetail.mergedRow, null, outcome);
    assert.equal(outDetail.record.polledTurnGeneration, 0, outcome);

    const outList = evaluateRpcResult(outDetail.record, {
      kind: 'alive',
      callSeq: 11,
      batch: 2,
      startEventSeq: r.eventSeq,
      startCausalSeq: seq,
      row: makeRow(`obs-${outcome}`, badStatus, 1200),
      previousRow: currentRow,
      nextSequence: () => ++seq,
      nextClock: () => ++clock,
    });
    assert.equal(outList.decision, 'hold_observed', `${outcome}: list also holds pending outcome`);
    assert.equal(outList.mergedRow, null, outcome);
    assert.equal(outList.record.polledTurnGeneration, 0, outcome);

    // Agreeing Host confirmation at 1200 transitions guard to 'matched', still blocks equal-ts 1200 contradiction,
    // and allows strictly newer 1500 contradiction while keeping 't-obs' permanently retired.
    const matched = evaluateRpcResult(outList.record, {
      kind: 'alive',
      callSeq: 12,
      batch: 3,
      startEventSeq: r.eventSeq,
      startCausalSeq: seq,
      row: makeRow(`obs-${outcome}`, rowStatus, 1200),
      previousRow: currentRow,
      nextSequence: () => ++seq,
      nextClock: () => ++clock,
    });
    assert.equal(matched.decision, 'apply_alive', outcome);
    assert.equal(matched.record.observed?.guard, 'matched', outcome);

    const sameTsContra = evaluateDetailResponse(matched.record, {
      callSeq: 13,
      batch: 3,
      startEventSeq: r.eventSeq,
      startCausalSeq: seq,
      startRevision: matched.record.revision,
      startClock: clock,
      detailUpdatedAtMs: 1200,
      rawRow: makeRow(`obs-${outcome}`, badStatus, 1200),
      currentRow: matched.mergedRow,
      nextClock: () => ++clock,
    });
    assert.equal(sameTsContra.decision, 'hold_observed', `${outcome}: equal-ts contradiction cannot undo matched state`);

    const newerContra = evaluateDetailResponse(matched.record, {
      callSeq: 14,
      batch: 3,
      startEventSeq: r.eventSeq,
      startCausalSeq: seq,
      startRevision: matched.record.revision,
      startClock: clock,
      detailUpdatedAtMs: 1500,
      rawRow: makeRow(`obs-${outcome}`, badStatus, 1500),
      currentRow: matched.mergedRow,
      nextClock: () => ++clock,
    });
    assert.equal(newerContra.decision, 'apply_alive', `${outcome}: strictly newer Host state supersedes matched state`);
    assert.equal(newerContra.record.observed, null, outcome);
    assert.equal(newerContra.mergedRow?.status, badStatus, outcome);

    const firstOrDupFinish = acceptLifecycleEvent(newerContra.record, {
      type: 'turn.finished',
      sessionId: `obs-${outcome}`,
      turnId: 't-obs',
      status: outcome === 'running' ? 'finished' : outcome,
    }, {
      batch: 3,
      nextSequence: () => ++seq,
      nextClock: () => ++clock,
    });
    if (outcome === 'running') {
      // Equal-timestamp running@1500 after polled idle@1500 MUST NOT retire openTurn('t-obs') or bump polledTurnGeneration!
      const equalTsRun = evaluateRpcResult(newerContra.record, {
        kind: 'alive',
        callSeq: 15,
        batch: 4,
        startEventSeq: r.eventSeq,
        startCausalSeq: seq,
        row: makeRow(`obs-${outcome}`, 'running', 1500),
        previousRow: newerContra.mergedRow,
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(equalTsRun.decision, 'hold_current', 'running: equal-ts running@1500 cannot reverse polled idle@1500 or retire openTurn');
      assert.equal(equalTsRun.record.polledTurnGeneration, 0);
      assert.equal(equalTsRun.record.openTurn?.id, 't-obs');

      const firstFinish = acceptLifecycleEvent(equalTsRun.record, {
        type: 'turn.finished',
        sessionId: `obs-${outcome}`,
        turnId: 't-obs',
        status: 'finished',
      }, {
        batch: 4,
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(firstFinish.accepted, true, 'running: first legitimate turn.finished after polled completion must be accepted once');
      assert.equal(firstFinish.liveCompleted, true);
      assert.equal(firstFinish.record.observed?.guard, 'matched', 'running: matching pre-polled idle@1500 establishes matched guard immediately');

      // Because it inherited guard: 'matched' at hostTs=1500, strictly newer Host transitions (running@1600 -> error@1700) succeed!
      const nextRun = evaluateRpcResult(firstFinish.record, {
        kind: 'alive',
        callSeq: 16,
        batch: 5,
        startEventSeq: firstFinish.record.eventSeq,
        startCausalSeq: seq,
        row: makeRow(`obs-${outcome}`, 'running', 1600),
        previousRow: makeRow(`obs-${outcome}`, 'idle', 1500),
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(nextRun.decision, 'apply_alive', 'running: strictly newer running@1600 succeeds after poll-first finish');
      assert.equal(nextRun.record.polledTurnGeneration, 1);

      const actualDup = acceptLifecycleEvent(nextRun.record, {
        type: 'turn.finished',
        sessionId: `obs-${outcome}`,
        turnId: 't-obs',
        status: 'finished',
      }, {
        batch: 5,
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(actualDup.accepted, false, 'running: subsequent duplicate turn.finished is suppressed');

      // Mismatched terminal evidence (`idle@1500` followed by `turn.finished(error)`) stays 'pending' until an agreeing 'error' snapshot arrives
      const mismatchFinish = acceptLifecycleEvent(newerContra.record, {
        type: 'turn.finished',
        sessionId: `obs-${outcome}`,
        turnId: 't-obs',
        status: 'error',
      }, {
        batch: 4,
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(mismatchFinish.accepted, true);
      assert.equal(mismatchFinish.record.observed?.guard, 'pending', 'mismatched polled idle@1500 does not pre-confirm observed error');
      const blockedLagIdle = evaluateRpcResult(mismatchFinish.record, {
        kind: 'alive',
        callSeq: 17,
        batch: 5,
        startEventSeq: mismatchFinish.record.eventSeq,
        startCausalSeq: seq,
        row: makeRow(`obs-${outcome}`, 'idle', 1550),
        previousRow: makeRow(`obs-${outcome}`, 'error', 1500),
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(blockedLagIdle.decision, 'hold_observed');
      const confirmedErr = evaluateRpcResult(blockedLagIdle.record, {
        kind: 'alive',
        callSeq: 18,
        batch: 6,
        startEventSeq: mismatchFinish.record.eventSeq,
        startCausalSeq: seq,
        row: makeRow(`obs-${outcome}`, 'error', 1600),
        previousRow: makeRow(`obs-${outcome}`, 'error', 1500),
        nextSequence: () => ++seq,
        nextClock: () => ++clock,
      });
      assert.equal(confirmedErr.decision, 'apply_alive');
      assert.equal(confirmedErr.record.observed?.guard, 'matched');
    } else {
      assert.equal(firstOrDupFinish.accepted, false, `${outcome}: retired terminal turnId remains suppressed after observed ownership releases`);
    }
  }

  // Poll-only session (record.observed === null): newer detail reconciles status; older callSeq or older timestamp does not.
  let pollRec = createSessionRecord('poll-only');
  const basePoll = evaluateRpcResult(pollRec, {
    kind: 'alive',
    callSeq: 1,
    batch: 1,
    startEventSeq: 0,
    startCausalSeq: 0,
    row: makeRow('poll-only', 'idle', 1000),
    previousRow: null,
    nextSequence: () => ++seq,
    nextClock: () => ++clock,
  });
  pollRec = basePoll.record;
  const reconciled = evaluateDetailResponse(pollRec, {
    callSeq: 2,
    batch: 1,
    startEventSeq: 0,
    startCausalSeq: 0,
    startRevision: pollRec.revision,
    startClock: clock,
    detailUpdatedAtMs: 1200,
    rawRow: makeRow('poll-only', 'error', 1200),
    currentRow: basePoll.mergedRow,
    nextClock: () => ++clock,
  });
  assert.equal(reconciled.decision, 'apply_alive');
  assert.equal(reconciled.mergedRow?.status, 'error');
  assert.equal(reconciled.record.minHostUpdatedAtMs, 1200);
});

test('bounded exhaustive model check: arbitrary interleavings of concurrent RPCs, detail reads, and lifecycle events preserve all causal invariants', () => {
  function permutations(items) {
    if (items.length <= 1) return [items];
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const rest = [...items.slice(0, i), ...items.slice(i + 1)];
      for (const p of permutations(rest)) out.push([items[i], ...p]);
    }
    return out;
  }

  const expectedHostStatus = (outcome) => outcome === 'finished' ? 'idle' : outcome;

  for (const terminalOutcome of ['finished', 'error', 'aborted']) {
    const ops = [
      { type: 'rpc_alive', callSeq: 1, batch: 1, ts: 1100, status: 'idle' },
      { type: 'rpc_alive', callSeq: 3, batch: 2, ts: 1300, status: 'error' },
      { type: 'rpc_detail', callSeq: 4, batch: 2, ts: 1400, status: terminalOutcome === 'finished' ? 'running' : 'idle' },
      { type: 'rpc_missing', callSeq: 2 },
      { type: 'event_start', turnId: 't1' },
      { type: 'event_finish', turnId: 't1', outcome: terminalOutcome },
    ];

    const allPerms = permutations(ops);
    assert.equal(allPerms.length, 720);

    for (const schedule of allPerms) {
      for (const dispatchMode of ['pre_dispatched', 'inline_dispatched']) {
        let seq = 1;
        let clock = 1;
        let rec = createSessionRecord('s', { minHostUpdatedAtMs: 1000 });
        let appliedStatus = 'idle';
        let prevLastApplied = 0;
        let prevMinTs = 1000;
        let terminalAccepted = false;

        for (const op of schedule) {
          const startEventSeq = dispatchMode === 'pre_dispatched' ? 0 : rec.eventSeq;
          const startCausalSeq = dispatchMode === 'pre_dispatched' ? 1 : seq;
          const startRevision = dispatchMode === 'pre_dispatched' ? 0 : rec.revision;
          const startClock = dispatchMode === 'pre_dispatched' ? 1 : clock;

          if (op.type === 'event_start') {
            const res = acceptLifecycleEvent(rec, { type: 'turn.started', sessionId: 's', turnId: op.turnId }, {
              batch: 1,
              previousHostUpdatedAtMs: rec.hostTs ?? 0,
              knownHostUpdatedAtMs: rec.hostTs,
              nextSequence: () => ++seq,
              nextClock: () => ++clock,
            });
            if (terminalAccepted) assert.equal(res.accepted, false, 'retired terminal turnId can never restart');
            rec = res.record;
            if (res.accepted) appliedStatus = res.status;
          } else if (op.type === 'event_finish') {
            const res = acceptLifecycleEvent(rec, { type: 'turn.finished', sessionId: 's', turnId: op.turnId, status: op.outcome }, {
              batch: 1,
              previousHostUpdatedAtMs: rec.hostTs ?? 0,
              knownHostUpdatedAtMs: rec.hostTs,
              nextSequence: () => ++seq,
              nextClock: () => ++clock,
            });
            if (terminalAccepted) assert.equal(res.accepted, false);
            rec = res.record;
            if (res.accepted) {
              terminalAccepted = true;
              appliedStatus = res.status;
            }
          } else if (op.type === 'rpc_alive' || op.type === 'rpc_detail') {
            const beforeObs = rec.observed;
            const beforeHostTs = rec.hostTs;
            const beforePolledGen = rec.polledTurnGeneration;
            const curRow = appliedStatus === 'deleted' ? null : makeRow('s', appliedStatus, rec.hostTs ?? 1000);
            const res = op.type === 'rpc_alive'
              ? evaluateRpcResult(rec, {
                  kind: 'alive',
                  callSeq: op.callSeq,
                  batch: op.batch,
                  startEventSeq,
                  startCausalSeq,
                  row: makeRow('s', op.status, op.ts),
                  previousRow: curRow,
                  nextSequence: () => ++seq,
                  nextClock: () => ++clock,
                })
              : evaluateDetailResponse(rec, {
                  callSeq: op.callSeq,
                  batch: op.batch,
                  startEventSeq,
                  startCausalSeq,
                  startRevision,
                  startClock,
                  detailUpdatedAtMs: op.ts,
                  rawRow: makeRow('s', op.status, op.ts),
                  currentRow: curRow,
                  nextClock: () => ++clock,
                });

            if (beforeObs?.guard === 'pending' && op.status !== expectedHostStatus(beforeObs.outcome)) {
              assert.equal(res.mergedRow, null, 'pending paired lifecycle outcome dominates contradictory RPCs');
              assert.equal(res.record.polledTurnGeneration, beforePolledGen);
            }
            if (beforeObs?.guard === 'matched' && op.status !== expectedHostStatus(beforeObs.outcome) && beforeHostTs !== null && op.ts <= beforeHostTs) {
              assert.equal(res.mergedRow, null, 'matched lifecycle outcome dominates equal-or-older contradictions');
            }
            if (res.decision === 'apply_alive') {
              assert.ok(op.callSeq >= prevLastApplied);
              assert.ok(startEventSeq === rec.eventSeq);
              assert.ok(rec.deletedAtCausalSeq === 0 || startCausalSeq >= rec.deletedAtCausalSeq);
              appliedStatus = res.mergedRow.status;
            }
            rec = res.record;
          } else if (op.type === 'rpc_missing') {
            const beforeAlive = rec.lastAliveRpcSeq;
            const res = evaluateRpcResult(rec, {
              kind: 'missing',
              callSeq: op.callSeq,
              startEventSeq,
              startCausalSeq,
              nextSequence: () => ++seq,
              nextClock: () => ++clock,
            });
            if (res.decision === 'confirm_deleted') {
              assert.ok(op.callSeq >= beforeAlive);
              assert.ok(startEventSeq === rec.eventSeq);
              appliedStatus = 'deleted';
            }
            rec = res.record;
          }

          if (terminalAccepted) {
            assert.equal(rec.retiredTurns.includes('t1'), true, 'retired terminal turnId is never lost across any subsequent transition');
          }
          assert.ok(rec.lastAppliedRpcSeq >= prevLastApplied, 'lastAppliedRpcSeq is monotonic');
          assert.ok(rec.minHostUpdatedAtMs >= prevMinTs, 'minHostUpdatedAtMs is monotonic');
          prevLastApplied = rec.lastAppliedRpcSeq;
          prevMinTs = rec.minHostUpdatedAtMs;
        }
      }
    }
  }
});

test('projectSessionView enforces unified truth table across unavailable, needs_answer, running, error, aborted, readError, and idle states', () => {
  // 1. Unavailable / connecting / not_permitted hides all stale replies
  for (const availability of ['connecting', 'unavailable', 'not_permitted']) {
    const v = projectSessionView({
      availability,
      id: 'a',
      session: { sessionId: 'a', status: 'idle', liveCompleted: true },
      detail: { sessionId: 'a', status: 'idle', lastAssistantText: 'Secret' },
    });
    assert.equal(v.available, false);
    assert.equal(v.phase, 'unavailable');
    assert.equal(v.replyText, '');
  }

  // 2. Live needs_answer overrides previous reply and loading indicator
  const askView = projectSessionView({
    availability: 'ready',
    id: 'a',
    session: { sessionId: 'a', status: 'running', needsAnswer: true },
    detail: { sessionId: 'a', status: 'running', lastAssistantText: 'Reply A' },
    loading: true,
  });
  assert.equal(askView.phase, 'needs_answer');
  assert.equal(askView.replyText, '');
  assert.equal(askView.showLoading, false);

  // 3. Running turn: steps-only shows loading with empty replyText; streaming shows live stream
  const runSteps = projectSessionView(buildTaskPreviewState({
    task: { sessionId: 'a' },
    sessions: [{ sessionId: 'a', status: 'running', updatedAtMs: 2000, observedTurnId: 't-B', activityRevision: 2 }],
    availability: 'ready',
    selectedSessionId: 'a',
    appDetail: { sessionId: 'a', status: 'running', hostStatus: 'running', updatedAtMs: 2000, observedTurnId: 't-B', activityRevision: 2, lastAssistantText: 'Reply A' },
    detailLoading: false,
    detailError: null,
    observedProgress: { turnId: 't-B', steps: ['Reading'], text: '' },
  }));
  assert.equal(runSteps.phase, 'running');
  assert.equal(runSteps.replyText, '');
  assert.deepEqual(runSteps.steps, ['Reading']);

  const runStream = projectSessionView(buildTaskPreviewState({
    task: { sessionId: 'a' },
    sessions: [{ sessionId: 'a', status: 'running', updatedAtMs: 2000, observedTurnId: 't-B', activityRevision: 2 }],
    availability: 'ready',
    selectedSessionId: 'a',
    appDetail: { sessionId: 'a', status: 'running', hostStatus: 'running', updatedAtMs: 2000, observedTurnId: 't-B', activityRevision: 2, lastAssistantText: 'Reply A' },
    detailLoading: false,
    detailError: null,
    observedProgress: { turnId: 't-B', steps: ['Writing'], text: 'Streaming B' },
  }));
  assert.equal(runStream.phase, 'running');
  assert.equal(runStream.replyText, 'Streaming B');

  // 4. Failed turn B after successful turn A (F-0cad81 & Review Focus #1 & #2):
  // Never exposes stale Reply A; preserves turnError verbatim (or empty string so view falls back to status.errorText)
  for (const errText of ['Quota exceeded <deliver-assets><media src="a.md"/></deliver-assets>', '']) {
    const errView = projectSessionView({
      availability: 'ready',
      id: 'a',
      session: { sessionId: 'a', status: 'error' },
      detail: { sessionId: 'a', status: 'error', error: errText, lastAssistantText: 'Reply A' },
    });
    assert.equal(errView.phase, 'error');
    assert.equal(errView.replyText, '', 'failed turn B hides previous successful Reply A');
    assert.equal(errView.turnError, errText);
    assert.equal(errView.isEmptyIdle, false);
  }

  // 5. Aborted turn ("Hi" stopped on real Electron, with or without earlier Reply A):
  // Never classified as isEmptyIdle!
  const abortedEmpty = projectSessionView({
    availability: 'ready',
    id: 'a',
    session: { sessionId: 'a', status: 'aborted' },
    detail: { sessionId: 'a', status: 'aborted', lastAssistantText: '' },
  });
  assert.equal(abortedEmpty.phase, 'aborted');
  assert.equal(abortedEmpty.isAborted, true);
  assert.equal(abortedEmpty.isEmptyIdle, false);
  assert.equal(abortedEmpty.replyText, '');

  const abortedWithHistory = projectSessionView({
    availability: 'ready',
    id: 'a',
    session: { sessionId: 'a', status: 'aborted' },
    detail: { sessionId: 'a', status: 'aborted', lastAssistantText: 'Reply A' },
  });
  assert.equal(abortedWithHistory.phase, 'aborted');
  assert.equal(abortedWithHistory.isAborted, true);
  assert.equal(abortedWithHistory.replyText, 'Reply A');

  // 6. Dual read_failed split (I_READ_FAIL_SPLIT):
  // Background read failure without unconfirmed settled reply clears replyText and exposes readError;
  // Unconfirmed settled reply masks transient read failure via buildTaskPreviewState.
  const bareReadFail = projectSessionView({
    availability: 'ready',
    id: 'a',
    session: { sessionId: 'a', status: 'idle' },
    detail: null,
    error: { code: 'read_failed' },
  });
  assert.equal(bareReadFail.readError, 'read_failed');
  assert.equal(bareReadFail.replyText, '');
  assert.equal(bareReadFail.isEmptyIdle, false);

  const maskedReadFail = projectSessionView(buildTaskPreviewState({
    task: { sessionId: 'a' },
    completion: { sessionId: 'a', turnId: 't-B', text: 'Settled B', updatedAtMs: 2000, exactPrefix: true },
    sessions: [{ sessionId: 'a', status: 'idle', updatedAtMs: 2000, observedTurnId: 't-B', liveCompleted: true }],
    availability: 'ready',
    selectedSessionId: 'a',
    appDetail: null,
    detailLoading: false,
    detailError: 'read_failed',
    observedProgress: null,
  }));
  assert.equal(maskedReadFail.readError, null);
  assert.equal(maskedReadFail.replyText, 'Settled B');

  // 7. Legitimate empty idle turn sets isEmptyIdle = true
  const emptyIdle = projectSessionView({
    availability: 'ready',
    id: 'a',
    session: { sessionId: 'a', status: 'idle', liveCompleted: true },
    detail: { sessionId: 'a', status: 'idle', lastAssistantText: '' },
  });
  assert.equal(emptyIdle.phase, 'completed');
  assert.equal(emptyIdle.isEmptyIdle, true);
  assert.equal(emptyIdle.isAborted, false);
});
