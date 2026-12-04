import assert from 'node:assert/strict';
import test from 'node:test';
import { SpritePlayer } from '../miniapp/client/pet-player.js';

test('the installed Chao Yin atlas closes and opens its lids in about 145 ms without changing gaze frame', (t) => {
  const previous = globalThis.document;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  t.after(() => { globalThis.document = previous; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const overlay = { setAttribute() {}, remove() {}, style: {} };
  const player = new SpritePlayer({ style: {}, append() {}, ownerDocument: { createElement: () => overlay } });
  player.setPet({ id: 'chao-yin-soundwave-teacher-smooth', version: 2, spriteUrl: '/fixture.png' });
  assert.equal(player._durations().slice(3).reduce((sum, value) => sum + value), 145);
  player.look(90);
  const frame = player.frame;
  t.mock.timers.tick(3900);
  assert.equal(overlay.hidden, false);
  for (const ms of [42, 55, 48]) t.mock.timers.tick(ms);
  assert.equal(overlay.hidden, true);
  assert.deepEqual(player.frame, frame);
  player.destroy();
});
