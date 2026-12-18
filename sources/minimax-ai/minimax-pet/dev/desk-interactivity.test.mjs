import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

// Click-through and the hover animation both depend on state the page keeps in `app`.
// These tests drive the production functions with a fake bridge and record the patches.
const source = await readFile(new URL('../miniapp/client/pet-app.js', import.meta.url), 'utf8');

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `missing ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `missing ${to}`);
  return source.slice(start, end);
}

const geometry = slice('function isOverPet(', 'function isOverOverlay(');
const overlays = slice('function isOverOverlay(', 'function refreshInteractivity(');
const interactivity = slice('function refreshInteractivity()', 'function armForwardingWatchdog()');
const hover = slice('function resetHoverJump()', 'function followPointer()');

function harness({ overrides = {} } = {}) {
  const updates = [];
  const app = {
    mode: 'window', modeSwitching: false, restoringPosition: false, awaitingPointer: false,
    workbenchOpen: false, menuOpen: false, dragging: false, hovered: false, pet: {},
    pointer: null, clickThrough: null, ctForwarding: 'verified', ctSafeHold: false, ctRetryAt: 0,
    source: 'real', availability: 'ready', demoStatus: 'idle',
    ...overrides,
  };
  const elements = {
    bubble: { hidden: true, getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0 }) },
    notificationStack: { hidden: true, getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0 }) },
    quickbar: { hidden: true, getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0 }) },
    menu: { hidden: true, getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0 }) },
    workbench: { hidden: true, getBoundingClientRect: () => ({ x: 8, y: 209, width: 284, height: 147 }) },
    sprite: { getBoundingClientRect: () => ({ x: 78, y: 360, width: 144, height: 156 }) },
  };
  const player = {
    pose: 'idle',
    isOpaqueAt: (x, y) => x >= 78 && x <= 222 && y >= 360 && y <= 516,
    wakeFromSleep: () => false,
    playHoverJump() { this.pose = 'jumping'; },
    stopHoverJump() { this.pose = 'idle'; },
  };
  const context = vm.createContext({
    app, els: elements, win: { update: async (patch) => { updates.push(patch); } },
    performance: { now: () => 0 }, clearTimeout() {}, setTimeout: () => 1,
    console: { warn() {}, info() {}, error() {} }, errCode: (error) => error?.code ?? 'unknown',
    armForwardingWatchdog() {}, clearForwardingWatchdog() {},
    callBridge: (run) => Promise.resolve(run()),
    player, bellView: '', disposed: false, document: { hidden: false }, reducedMotion: { matches: false },
    pointInRect: (rect, x, y) => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height,
    stopLook() {},
  });
  vm.runInContext(`${geometry}\n${overlays}\n${interactivity}\n${hover}
    globalThis.api = { refreshInteractivity, updateHoverJump, isOverOverlay };`, context);
  return { app, elements, updates, player, api: context.api };
}

test('an open card keeps only its own pixels interactive', () => {
  const h = harness({ overrides: { workbenchOpen: true, clickThrough: false } });
  h.elements.workbench.hidden = false;
  h.app.pointer = { x: 150, y: 250 };
  h.api.refreshInteractivity();
  assert.equal(h.app.clickThrough, false, 'the card itself stays clickable');
  // Above the card is transparent: clicks there must reach whatever is behind the window.
  h.app.pointer = { x: 150, y: 40 };
  h.api.refreshInteractivity();
  assert.equal(h.app.clickThrough, true, 'the margin above an open card forwards clicks');
  assert.equal(h.api.isOverOverlay(150, 40), false);
});

test('the transparent margin forwards clicks, and the pet does not', () => {
  const h = harness({ overrides: { clickThrough: false } });
  h.app.pointer = { x: 150, y: 432 };
  h.api.refreshInteractivity();
  assert.equal(h.app.clickThrough, false, 'the pet is opaque and stays interactive');
  h.app.pointer = { x: 5, y: 5 };
  h.api.refreshInteractivity();
  assert.equal(h.app.clickThrough, true, 'empty space forwards clicks');
});

test('a card opened without a pointer sample stays clickable', () => {
  // Enter on the focused pet opens the card with no mousemove behind it.
  const h = harness({ overrides: { workbenchOpen: true, pointer: null, clickThrough: true } });
  h.api.refreshInteractivity();
  assert.equal(h.app.clickThrough, false);
});

test('a drag or an open menu keeps the whole window interactive', () => {
  for (const flag of ['dragging', 'menuOpen']) {
    const h = harness({ overrides: { [flag]: true, clickThrough: false } });
    h.app.pointer = { x: 5, y: 5 };
    h.api.refreshInteractivity();
    assert.equal(h.app.clickThrough, false, flag);
  }
});

test('opening the card does not cut the hover animation short', () => {
  const h = harness();
  h.app.pointer = { x: 150, y: 430 };
  h.api.updateHoverJump();
  assert.equal(h.player.pose, 'jumping');
  h.app.workbenchOpen = true;
  h.api.updateHoverJump();
  assert.equal(h.player.pose, 'jumping');
  h.app.menuOpen = true;
  h.api.updateHoverJump();
  assert.equal(h.player.pose, 'idle', 'the menu still owns the pet');
});

test('the card never resizes the window, and the fixed height always fits it', async () => {
  // A resize moves the native window origin; the old layout is repainted at the new
  // top-left for a frame, which is the up-and-left jump seen on every click.
  const source = await readFile(new URL('../miniapp/client/pet-app.js', import.meta.url), 'utf8');
  const open = source.slice(source.indexOf('async function openWorkbench('), source.indexOf('async function closeWorkbench('));
  const close = source.slice(source.indexOf('async function closeWorkbench('), source.indexOf('function renderReminders('));
  for (const [name, body] of [['openWorkbench', open], ['closeWorkbench', close]]) {
    assert.equal(/win\.update|setExpanded|createWorkbenchWindow/u.test(body), false, `${name} must not touch window geometry`);
  }
  const declared = source.match(/const deskHeight = \(scale\) => ([^;]+);/u);
  assert.ok(declared, 'deskHeight declares the fixed window height');
  const deskHeight = new Function('scale', `return ${declared[1]};`);
  for (const scale of [0.5, 0.75, 1]) {
    assert.ok(deskHeight(scale) >= Math.ceil(208 * scale) + 216, `scale ${scale} leaves room for the card`);
  }
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

function dragHarness({ nativeStarted = true, windows = true, hostUpdate = true } = {}) {
  const commands = [], directions = [], states = [], panels = [], errors = [], moves = [];
  const app = { mode: 'window', workbenchOpen: true, pet: {}, winPos: { x: -65, y: 178 } };
  const context = vm.createContext({
    app, DRAG_THRESHOLD: 4, DIRECTION_HYSTERESIS: 12, HOLD_DELAY: 320, disposed: false,
    WINDOWS_DESKTOP: windows, DESK_WIDTH: 400, deskHeight: () => 578, prefs: { scale: 0.75 },
    setTimeout: () => 1, clearTimeout() {},
    els: { sprite: { setPointerCapture() {}, hasPointerCapture: () => false, classList: { add() {}, remove() {} } } },
    win: {
      getState: async () => ({ mode: 'window', window: app.winPos }),
      ...hostUpdate ? { update: async (patch) => {
        assert.ok(!windows || app.drag?.hostDrag === true, 'native dragging must not write Host geometry');
        moves.push({ ...patch });
        return { mode: 'window', window: patch };
      } } : {},
    },
    requestDesktopDrag: async (action, offset) => {
      commands.push(offset ? { action, ...offset } : { action });
      return typeof nativeStarted === 'function' ? nativeStarted() : nativeStarted;
    },
    callBridge: (run) => Promise.resolve(run()), onWindowState: (state) => {
      states.push(state);
      app.winPos = { x: state.window.x, y: state.window.y };
    },
    player: {
      playDrag: async (direction) => { directions.push(direction); },
      skipStretch() {}, stopHoverJump() {}, resumeAfterDrag() {},
    },
    noteInteraction() {}, stopLook() {}, renderDeskShortcuts() {}, refreshInteractivity() {},
    applyActivity() {},
    logError: () => (error) => assert.fail(error), t: (key) => key,
    showTransient: (text) => errors.push(text), openWorkbench: (view) => panels.push(view),
  });
  vm.runInContext(`${slice('function onSpritePointerDown(', 'function showTransient(')}
    globalThis.api = { onSpritePointerDown, onSpritePointerMove, finishDrag, cancelDrag };`, context);
  const pointer = (dx, dy) => ({
    pointerId: 1, button: 0, preventDefault() {}, clientX: 50 + dx, clientY: 70 + dy,
    screenX: -50 + dx,
  });
  context.api.onSpritePointerDown(pointer(0, 0));
  return {
    app, commands, directions, states, panels, errors, moves, cancel: context.api.cancelDrag,
    press: () => context.api.onSpritePointerDown(pointer(0, 0)),
    move: (dx, dy) => context.api.onSpritePointerMove(pointer(dx, dy)),
    release: (dx, dy) => context.api.finishDrag(pointer(dx, dy), false),
  };
}

test('desktop drag starts once at the grab threshold and never sends repeated geometry', async () => {
  const h = dragHarness();
  h.move(1, 1);
  assert.deepEqual(h.commands, []);
  h.move(35, 18);
  h.move(60, 18);
  h.move(-22, -10);
  h.release(-22, -10);
  await Promise.resolve();
  assert.deepEqual(h.commands, [{ action: 'drag', dx: 35, dy: 18 }]);
  assert.deepEqual(h.directions, ['running-right', 'running-left']);
  assert.deepEqual(h.states, [{ mode: 'window', window: { x: -65, y: 178 } }]);
  assert.equal(h.app.drag, null);
  assert.deepEqual(h.panels, []);
});

test('a size change blocks drag movement and stops a running native drag', async () => {
  const h = dragHarness();
  h.app.scaleChanging = true;
  h.move(35, 18);
  assert.deepEqual(h.commands, []);
  h.app.scaleChanging = false;
  h.move(35, 18);
  await h.cancel();
  assert.deepEqual(h.commands, [{ action: 'drag', dx: 35, dy: 18 }, { action: 'stop' }]);
  assert.equal(h.app.drag, null);
  assert.equal(h.app.dragging, false);
});

test('clicking the sprite opens chat without starting a native drag', () => {
  const h = dragHarness();
  h.move(1, 1);
  h.release(1, 1);
  assert.deepEqual(h.commands, []);
  assert.deepEqual(h.panels, ['chat']);
});

test('failed native drag startup is reported during the gesture when Host geometry is unavailable', async () => {
  for (const options of [{ hostUpdate: false }, { winPos: null }]) {
    const h = dragHarness({ nativeStarted: false, hostUpdate: options.hostUpdate ?? true });
    if ('winPos' in options) h.app.winPos = options.winPos;
    h.move(35, 18);
    await Promise.resolve(); await Promise.resolve();
    assert.deepEqual(h.errors, ['mode.positionFailed'], JSON.stringify(options));
    assert.deepEqual(h.moves, [], JSON.stringify(options));
  }
});

test('failed native drag startup on Windows falls back to Host window.update geometry', async () => {
  const h = dragHarness({ nativeStarted: false });
  h.move(35, 18);
  h.move(40, 20);
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(h.errors, []);
  assert.equal(h.app.drag.hostDrag, true);
  assert.deepEqual(h.moves, [{ x: -25, y: 198, width: 400, height: 578 }], 'the latest pointer offset moves the window at once');
  await h.app.dragMove;
  assert.deepEqual(h.app.winPos, { x: -25, y: 198 });
  // The pointer is window-relative: after the move it is (10, 10) away from where it grabbed.
  h.move(10, 10);
  h.release(10, 10);
  await h.app.dragMove;
  assert.deepEqual(h.moves.at(-1), { x: -15, y: 208, width: 400, height: 578 });
  assert.deepEqual(h.commands, [{ action: 'drag', dx: 35, dy: 18 }], 'the native helper is not asked again');
  assert.deepEqual(h.errors, []);
});

test('a native drag that reports failure after the pointer was released changes nothing and the next drag is native', async () => {
  let answer;
  const h = dragHarness({ nativeStarted: () => new Promise((resolve) => { answer = resolve; }) });
  h.move(35, 18);
  h.release(35, 18);
  answer(false);
  await settle();
  assert.deepEqual([h.moves, h.errors], [[], []]);
  h.press();
  h.move(20, 10);
  assert.deepEqual(h.commands, [{ action: 'drag', dx: 35, dy: 18 }, { action: 'drag', dx: 20, dy: 10 }]);
  answer(true);
  await settle();
  h.release(20, 10);
  assert.deepEqual([h.moves, h.errors], [[], []]);
});

test('non-Windows drag uses confirmed Host geometry and sends no native commands', async () => {
  const h = dragHarness({ windows: false, nativeStarted: false });
  h.move(2, 1);
  assert.deepEqual(h.moves, []);
  h.move(35, 18);
  h.move(60, 18);
  assert.deepEqual(h.moves, [{ x: -30, y: 196, width: 400, height: 578 }]);
  await h.app.dragMove;
  h.move(10, -6);
  h.release(10, -6);
  await h.app.dragMove;
  assert.deepEqual(h.moves.at(-1), { x: -20, y: 190, width: 400, height: 578 });
  assert.deepEqual(h.app.winPos, { x: -20, y: 190 });
  assert.deepEqual(h.commands, []);
  assert.deepEqual(h.errors, []);
});

test('releasing a non-Windows drag while win.update is still in flight flushes the final position', async () => {
  const h = dragHarness({ windows: false, nativeStarted: false });
  h.move(35, 18);
  h.move(60, 25);
  h.release(60, 25);
  assert.deepEqual(h.moves, [{ x: -30, y: 196, width: 400, height: 578 }]);
  await h.app.dragMove;
  await settle();
  await h.app.dragMove;
  assert.deepEqual(h.moves, [
    { x: -30, y: 196, width: 400, height: 578 },
    { x: -5, y: 203, width: 400, height: 578 },
  ]);
  assert.deepEqual(h.app.winPos, { x: -5, y: 203 });
});
