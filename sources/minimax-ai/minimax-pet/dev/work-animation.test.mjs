import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { createActivitySource, STATUS_ANIM } from '../miniapp/client/activity.mjs';
import { createReminderStore } from '../miniapp/client/activity-reminders.mjs';
import { createAnimationGate } from '../miniapp/client/pet-presentation.mjs';
import { SpritePlayer } from '../miniapp/client/pet-player.js';

const page = await readFile(new URL('../miniapp/client/pet-app.js', import.meta.url), 'utf8');
const activityCode = page.slice(page.indexOf('function activity()'), page.indexOf('function renderVisibleActivity()'));
const gazeCode = page.slice(page.indexOf('function followPointer()'), page.indexOf('function stopLook()'));
const gestureConstants = page.match(/^const (?:LOOK_DEAD_ZONE|LOOK_MARGIN|HOLD_DELAY) = \d+;$/gmu).join('\n');
const hoverStart = page.indexOf('function resetHoverJump()');
const hoverCode = hoverStart < 0 ? '' : page.slice(hoverStart, page.indexOf('function followPointer()'));
const dragCode = page.slice(page.indexOf('function onSpritePointerDown('), page.indexOf('function showTransient('));

async function openPet(t, { refreshCatalog, allowSession = () => true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const previousDocument = globalThis.document;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  const classes = new Set();
  const sprite = { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
    setPointerCapture() {}, hasPointerCapture: () => false, classList: { add: (name) => classes.add(name), remove: (...names) => names.forEach((name) => classes.delete(name)) } };
  const player = new SpritePlayer(sprite, {
    idleVariety: true,
    onStretchEnd: () => { if (player.pose === 'idle') context.updateHoverJump(); },
  });
  player.setPet({ id: 'fixture', version: 2, spriteUrl: '/fixture.png', activityAtlas: { spriteUrl: '/fixture-activity.png' } });
  t.after(() => { player.destroy(); globalThis.document = previousDocument; });

  const app = { source: 'real', mode: 'window', sessions: [], pet: {}, pointer: null };
  const reminders = createReminderStore();
  let opened = 0;
  const context = vm.createContext({
    app, player, reminders, STATUS_ANIM, els: { sprite }, document: globalThis.document,
    animationGate: createAnimationGate(player, (error) => assert.fail(error)),
    reducedMotion: { matches: false }, petNod: undefined,
    renderVisibleActivity() {}, stopLook: () => player.look(null),
    DRAG_THRESHOLD: 4, DIRECTION_HYSTERESIS: 12, WINDOWS_DESKTOP: true, disposed: false, noteInteraction() {},
    requestDesktopDrag: async () => true, renderDeskShortcuts() {}, refreshInteractivity() {},
    logError: () => (error) => assert.fail(error),
    win: { getState: async () => ({}) }, callBridge: (fn) => fn(), onWindowState() {},
    setTimeout, clearTimeout,
    pointInRect: (rect, x, y) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
    isOverPet: (x, y) => x >= 0 && x <= 100 && y >= 0 && y <= 100,
    openWorkbench: () => { opened++; },
  });
  vm.runInContext(`${gestureConstants}\n${activityCode}\n${hoverCode}\n${gazeCode}\n${dragCode}`, context);

  let receive, closeObserver;
  const activity = createActivitySource({
    agent: {
      sessions: async () => ({ sessions: [] }),
      session: async () => null,
      observe: (_request, { onEvent }) => { receive = onEvent; return new Promise((resolve) => { closeObserver = resolve; }); },
      cancel: async () => closeObserver(),
    },
    makeRequestId: () => 'fixture-observer',
    pollingEnabled: false,
    refreshCatalog, allowSession,
    onChange(snapshot) {
      app.availability = snapshot.availability;
      app.sessions = snapshot.sessions.filter((row) => allowSession(row.sessionId));
      reminders.update(app.sessions);
      context.applyActivity();
    },
  });
  t.after(() => activity.dispose());
  await activity.start();

  const pointer = (x) => ({ pointerId: 1, button: 0, clientX: x, clientY: 50, screenX: x, preventDefault() {} });
  return {
    app, player, reminders, apply: context.applyActivity,
    classes, get opened() { return opened; },
    hover(x) { app.pointer = { x, y: 50 }; context.updateHoverJump?.(); },
    press() {
      context.onSpritePointerDown(pointer(20));
      return { move: (x) => context.onSpritePointerMove(pointer(x)), release: (x = 20) => context.finishDrag(pointer(x), false) };
    },
    event(type, sessionId, status, turnId = `turn-${sessionId}`) { receive({ type, sessionId, turnId, status }); },
    drag() {
      context.onSpritePointerDown(pointer(20));
      context.onSpritePointerMove(pointer(50));
      return () => context.finishDrag(pointer(50), false);
    },
    advanceCycles(cycles) {
      for (let i = 0; i < cycles; i++) {
        for (const duration of player._durations()) t.mock.timers.tick(duration);
      }
    },
  };
}

test('working animation continues without any text until the host ends the turn', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'search');
  assert.equal(pet.player.pose, 'thinking');
  pet.event('tool.started', 'search');
  pet.advanceCycles(75);
  assert.equal(pet.player.pose, 'thinking');
  pet.event('tool.finished', 'search');
  assert.equal(pet.player.pose, 'thinking');
  pet.event('turn.finished', 'search', 'finished');
  assert.equal(pet.player.pose, 'review');
  assert.equal(pet.player.frame.row, 5);
  assert.match(pet.player._el.style.backgroundImage, /fixture-activity/u);
});

test('a new desktop chat enters the work pose without waiting for the periodic catalog refresh', async (t) => {
  const listed = new Set(['existing-chat']);
  let refreshes = 0;
  const pet = await openPet(t, {
    allowSession: (id) => listed.has(id),
    refreshCatalog: async () => { if (++refreshes === 2) listed.add('new-chat'); },
  });
  pet.event('turn.started', 'existing-chat');
  assert.equal(pet.player.pose, 'thinking');
  assert.equal(refreshes, 1);
  pet.event('turn.finished', 'existing-chat', 'aborted');
  pet.event('turn.started', 'new-chat');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(refreshes, 2);
  assert.equal(pet.player.pose, 'thinking');
});

test('completion, reminder dismissal and passive hover do not hide another active turn', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'first');
  pet.event('turn.started', 'second');
  pet.event('turn.finished', 'second', 'finished');
  assert.equal(pet.player.pose, 'thinking');
  pet.reminders.mute('first');
  pet.app.hovered = true;
  pet.app.pointer = { x: 110, y: 52 };
  pet.apply();
  assert.equal(pet.player.pose, 'thinking');
  pet.app.hovered = false;
  pet.app.pointer = null;
  pet.event('turn.finished', 'first', 'aborted');
  assert.equal(pet.player.pose, 'review');
});

test('only the first output of each turn plays the glance, even after a tool pauses output', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'reply');
  const row = pet.app.sessions[0];
  const outputTurn = { sessionId: row.sessionId, turnId: row.observedTurnId };
  row.outputTurn = outputTurn;
  pet.apply();
  assert.equal(pet.player.pose, 'glance');
  assert.match(pet.player._el.style.backgroundImage, /fixture-activity/u);
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'typing');
  pet.apply();
  pet.advanceCycles(30);
  assert.equal(pet.player.pose, 'typing');
  row.outputTurn = undefined;
  pet.apply();
  assert.equal(pet.player.pose, 'thinking');
  row.outputTurn = outputTurn;
  pet.apply();
  assert.equal(pet.player.pose, 'typing');
  pet.event('turn.finished', 'reply', 'finished');
  assert.equal(pet.player.pose, 'review');

  pet.event('turn.started', 'reply', undefined, 'next-turn');
  assert.equal(pet.player.pose, 'thinking');
  pet.app.sessions[0].outputTurn = { sessionId: 'reply', turnId: 'next-turn' };
  pet.apply();
  assert.equal(pet.player.pose, 'glance');
});

function enterSleep(pet) {
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'coffee');
  assert.equal(pet.player._durations().length, 12);
  assert.ok(pet.player._durations().reduce((sum, ms) => sum + ms, 0) >= 3000);
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'idle');
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'doze');
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'sleeping');
}

test('a natural nap lasts a minute, then stretches and resumes the idle rotation with music', async (t) => {
  const pet = await openPet(t);
  enterSleep(pet);
  const cycle = pet.player._durations();
  const cycleMs = cycle.reduce((sum, ms) => sum + ms, 0);
  const rounds = 60_000 / cycleMs;
  assert.ok(Number.isInteger(rounds));
  pet.advanceCycles(rounds - 1);
  for (const duration of cycle.slice(0, -1)) t.mock.timers.tick(duration);
  t.mock.timers.tick(cycle.at(-1) - 1);
  assert.equal(pet.player.pose, 'sleeping');
  t.mock.timers.tick(1);
  assert.equal(pet.player.pose, 'stretch');
  finishAfter(t, pet, 'stretch', 3000);
  assert.equal(pet.player.pose, 'idle');
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'music');
  finishAfter(t, pet, 'music', 5000);
  assert.equal(pet.player.pose, 'idle');
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'coffee');
});

function finishAfter(t, pet, pose, expectedMs) {
  const durations = pet.player._durations();
  assert.equal(durations.reduce((sum, ms) => sum + ms, 0), expectedMs);
  for (const duration of durations.slice(0, -1)) t.mock.timers.tick(duration);
  t.mock.timers.tick(durations.at(-1) - 1);
  assert.equal(pet.player.pose, pose);
  t.mock.timers.tick(1);
}

test('direct hover triggers one wake and a full stretch before jumping under a stationary pointer', async (t) => {
  const pet = await openPet(t);
  enterSleep(pet);
  pet.hover(130);
  pet.apply();
  assert.equal(pet.player.pose, 'sleeping');
  pet.hover(50);
  assert.equal(pet.player.pose, 'wake');
  t.mock.timers.tick(pet.player._durations()[0]);
  const frame = pet.player.frame.col;
  pet.hover(51);
  assert.equal(pet.player.pose, 'wake');
  assert.equal(pet.player.frame.col, frame);
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'stretch');
  pet.hover(52);
  assert.equal(pet.player.pose, 'stretch');
  finishAfter(t, pet, 'stretch', 3000);
  assert.equal(pet.player.pose, 'jumping');
});

test('a click or drag can interrupt a stretch from a nap', async (t) => {
  const pet = await openPet(t);
  enterSleep(pet);
  pet.hover(50);
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'stretch');
  pet.hover(130);
  pet.press().release();
  assert.equal(pet.player.pose, 'idle');
  assert.equal(pet.opened, 1);
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'music');
  pet.advanceCycles(1);
  enterSleep(pet);
  pet.hover(50);
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'stretch');
  pet.hover(250);
  const release = pet.drag();
  assert.equal(pet.player.pose, 'running-right');
  release();
  assert.equal(pet.player.pose, 'idle');
});

test('a MiniMax Code turn wakes the pet before working and preserves the first output glance', async (t) => {
  const pet = await openPet(t);
  enterSleep(pet);
  pet.event('turn.started', 'interruption');
  assert.equal(pet.player.state, 'thinking');
  assert.equal(pet.player.pose, 'wake');
  t.mock.timers.tick(pet.player._durations()[0]);
  const frame = pet.player.frame.col;
  pet.app.sessions[0].outputTurn = { sessionId: 'interruption', turnId: 'turn-interruption' };
  pet.apply();
  assert.equal(pet.player.state, 'typing');
  assert.equal(pet.player.pose, 'wake');
  assert.equal(pet.player.frame.col, frame);
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'stretch');
  finishAfter(t, pet, 'stretch', 3000);
  assert.equal(pet.player.pose, 'glance');
  pet.advanceCycles(1);
  assert.equal(pet.player.pose, 'typing');
});

test('pointer gaze after a completed turn does not replay its review animation', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'done');
  pet.event('turn.finished', 'done', 'finished');
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'idle');
  pet.app.hovered = true;
  pet.app.pointer = { x: 110, y: 52 };
  pet.apply();
  assert.equal(pet.player.pose, 'look');
  pet.app.hovered = false;
  pet.app.pointer = null;
  pet.apply();
  assert.equal(pet.player.pose, 'idle');
});

test('gaze follows up to 100 pixels outside the sprite in either direction', async (t) => {
  const pet = await openPet(t);
  for (const point of [{ x: 200, y: 50 }, { x: 50, y: 200 }, { x: -100, y: 50 }, { x: 50, y: -100 }]) {
    pet.app.pointer = point;
    pet.apply();
    assert.equal(pet.player.pose, 'look');
  }
  for (const point of [{ x: 201, y: 50 }, { x: 50, y: 201 }, { x: -101, y: 50 }, { x: 50, y: -101 }]) {
    pet.app.pointer = point;
    pet.apply();
    assert.equal(pet.player.pose, 'idle');
  }
});

test('hovering loops immediately and restores the settled pose when the pointer leaves', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'finished-turn');
  pet.event('turn.finished', 'finished-turn', 'finished');
  pet.advanceCycles(3);
  pet.hover(50);
  assert.equal(pet.player.pose, 'jumping');
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'jumping');
  pet.hover(51);
  assert.equal(pet.player.pose, 'jumping');
  pet.hover(101);
  assert.equal(pet.player.pose, 'idle');
  pet.hover(50);
  assert.equal(pet.player.pose, 'jumping');
});

test('a long press plays the dangling sprites through the drag and preserves a normal click', async (t) => {
  const pet = await openPet(t);
  const press = pet.press();
  t.mock.timers.tick(350);
  assert.ok(pet.classes.has('is-held'));
  assert.equal(pet.player.pose, 'held');
  assert.equal(pet.player.frame.row, 6);
  assert.equal(pet.player._durations().length, 12);
  assert.equal(pet.player._el.style.backgroundSize, '2304px 2288px');
  const firstFrame = pet.player.frame.col;
  t.mock.timers.tick(pet.player._durations()[firstFrame]);
  assert.notEqual(pet.player.frame.col, firstFrame);
  press.move(50);
  assert.equal(pet.player.pose, 'held');
  press.release(50);
  assert.equal(pet.classes.has('is-held'), false);
  assert.equal(pet.player.pose, 'idle');
  assert.equal(pet.opened, 0);
  pet.press().release();
  assert.equal(pet.opened, 1);
});

test('releasing a drag resumes the idle pose after an earlier review without replaying it', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'done');
  pet.event('turn.finished', 'done', 'finished');
  pet.advanceCycles(3);
  assert.equal(pet.player.pose, 'idle');
  const release = pet.drag();
  assert.equal(pet.player.pose, 'running-right');
  release();
  assert.equal(pet.player.pose, 'idle');
  pet.apply();
  assert.equal(pet.player.pose, 'idle');
});

test('a new completion received while dragging plays when the drag finishes', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'working');
  const release = pet.drag();
  pet.event('turn.finished', 'working', 'finished');
  assert.equal(pet.player.pose, 'running-right');
  release();
  assert.equal(pet.player.pose, 'review');
});

test('hovering never replaces the waiting-for-answer pose with a jump', async (t) => {
  const pet = await openPet(t);
  pet.event('turn.started', 'asking');
  pet.app.sessions = pet.app.sessions.map((row) => ({ ...row, needsAnswer: true }));
  pet.apply();
  assert.equal(pet.player.state, 'waiting');
  pet.hover(50);
  assert.notEqual(pet.player.pose, 'jumping');
  assert.equal(pet.player.state, 'waiting');
});
