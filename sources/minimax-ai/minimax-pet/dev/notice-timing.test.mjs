import assert from 'node:assert/strict';
import test from 'node:test';
import { noticeRemaining, visibleNotices } from '../miniapp/client/pet-presentation.mjs';

test('each completed round has its own five-second window regardless of the error setting or hover pause', () => {
  const first = { sessionId: 'a', reminderKey: 'a:1', displayStatus: 'completed' };
  const second = { sessionId: 'b', reminderKey: 'b:1', displayStatus: 'completed' };
  const shownAt = new Map([['a:1', 1000], ['b:1', 2200]]);
  const options = { shownAt, timeoutSeconds: 30, pausedAt: 3600 };
  assert.deepEqual(visibleNotices([first, second], { ...options, now: 5999 }), [first, second]);
  assert.deepEqual(visibleNotices([first, second], { ...options, now: 6000 }), [second]);
  assert.equal(noticeRemaining(second, { ...options, now: 6000 }), 1200);
  assert.deepEqual(visibleNotices([first, second], { ...options, now: 7200 }), []);
  assert.equal(noticeRemaining({ ...first, reminderKey: 'a:2' }, { ...options, now: 7200 }), 5000);
});

test('an error can still pause and an ask stays until handled', () => {
  const error = { sessionId: 'a', reminderKey: 'a:1', displayStatus: 'error' };
  const ask = { sessionId: 'b', reminderKey: 'b:1', displayStatus: 'running', needsAnswer: true };
  const options = { shownAt: new Map([['a:1', 1000], ['b:1', 1000]]), now: 15_000, timeoutSeconds: 10 };
  assert.deepEqual(visibleNotices([error, ask], options), [ask]);
  assert.equal(noticeRemaining(error, { ...options, pausedAt: 4000 }), 7000);
});
