import assert from 'node:assert/strict';
import test from 'node:test';
import { createAskObserver } from '../miniapp/client/ask-observer.mjs';

test('observes the selected idle chat before a turn and filters old or foreign progress', (t) => {
  const subscriptions = new Map();
  const events = [];
  const agent = {
    observe(target, { onEvent }) {
      return new Promise((resolve) => subscriptions.set(target.sessionId, { onEvent, resolve, requestId: target.requestId }));
    },
    cancel(requestId) {
      [...subscriptions.values()].find((item) => item.requestId === requestId)?.resolve();
    },
  };
  const observer = createAskObserver({ agent, onProgress: (event) => events.push(event) });
  t.after(() => observer.dispose());
  observer.update({ availability: 'ready', selectedSessionId: 'selected', trackSelected: true,
    sessions: [{ sessionId: 'selected', status: 'idle', observedTurnId: 'old' }] });
  assert.equal(observer.getState().runningCount, 0);
  assert.deepEqual(observer.getState().watchingIds, ['selected']);
  const listener = subscriptions.get('selected').onEvent;
  const push = (type, fields = {}) => listener({ type, sessionId: 'selected', turnId: 'next', ...fields });
  push('turn.started');
  push('text.delta', { text: 'active reply' });
  push('tool.started', { name: 'Shell' });
  push('tool.finished', { name: 'Shell', ok: true });
  push('message.committed', { text: 'final reply' });
  push('text.delta', { sessionId: 'other', text: 'foreign' });
  push('text.delta', { turnId: 'old', text: 'late' });
  push('turn.finished', { status: 'finished' });
  push('text.delta', { text: 'late after finish' });
  assert.deepEqual(events.map((event) => event.type),
    ['turn.started', 'text.delta', 'tool.started', 'tool.finished', 'message.committed', 'turn.finished']);
});
