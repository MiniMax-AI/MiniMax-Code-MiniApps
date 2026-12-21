import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createCompactPetView } from '../miniapp/client/compact-pet-view.mjs';
import { createReminderStore } from '../miniapp/client/activity-reminders.mjs';

let JSDOM;
try { ({ JSDOM } = createRequire(import.meta.url)('jsdom')); } catch { /* Use the existing workspace DOM runtime. */ }
const domTest = JSDOM ? test : test.skip;
const task = (n, displayStatus = 'running') => ({ sessionId: `task-${n}`, title: `任务 ${n}`, displayStatus });
const selection = (n, text = `任务 ${n} 的回复`) => ({ availability: 'ready', selectedSessionId: `task-${n}`, session: task(n),
  detailLoading: false, detail: { sessionId: `task-${n}`, lastAssistantText: text } });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function harness(t, callbacks = {}) {
  const dom = new JSDOM('<!doctype html><div id="compact"></div>');
  const container = dom.window.document.getElementById('compact');
  const calls = [];
  const view = createCompactPetView({ container,
    onClose: () => { calls.push(['close']); },
    onSelectTask: (...args) => { calls.push(['select', ...args]); },
    ...callbacks,
  });
  t.after(() => { view.dispose(); dom.window.close(); });
  const button = (name, scope = container) => [...scope.querySelectorAll('button')].find((node) => node.textContent === name);
  const update = (patch = {}) => view.update({ reminders: { items: [] }, ...patch });
  return { dom, container, calls, view, button, update };
}

domTest('default opens task notifications with the chat forms hidden', (t) => {
  const h = harness(t, { onSubmit: () => assert.fail('No free request'), onDraftChange: () => assert.fail('No free draft') });
  assert.equal(h.view.opened, false); assert.equal(h.container.hidden, true);
  h.update({ draft: '旧的自由问答草稿', agentSnapshot: { text: '旧的独立聊天回复' } }); h.view.open();
  assert.equal(h.view.opened, true); assert.equal(h.view.view, 'tasks');
  assert.ok([...h.container.querySelectorAll('textarea, input, form')].every((node) => node.closest('[hidden]')));
  assert.deepEqual([...h.container.querySelectorAll('.compact-tasks .compact-footer button:not([hidden])')].map((node) => node.textContent), ['全部任务']);
  assert.equal(h.container.textContent.includes('旧的独立聊天回复'), false);
  for (const label of ['发送', '提问', '新对话', '主窗口', '点评这条会话', '查看点评详情', '停止点评']) assert.equal(h.button(label), undefined);
  assert.equal(h.view.open('agent'), false); assert.equal(h.view.open('review'), false); assert.equal(h.view.view, 'tasks');
  assert.deepEqual(h.calls, []);
});

domTest('tasks show the latest three reminders and selection stays beside the pet', async (t) => {
  const h = harness(t);
  h.update({ reminders: { items: [task(4, 'completed'), task(3, 'error'), task(2), task(1)] } }); h.view.open();
  assert.equal(h.container.querySelectorAll('.compact-task').length, 3);
  assert.deepEqual([...h.container.querySelectorAll('.compact-task-title')].map((node) => node.textContent), ['任务 4', '任务 3', '任务 2']);
  assert.deepEqual([...h.container.querySelectorAll('.compact-task-status')].map((node) => node.textContent), ['已完成', '异常', '进行中']);
  h.container.querySelectorAll('.compact-task-title')[1].click();
  await tick(); assert.deepEqual(h.calls, [['select', 'task-3']]);
  assert.equal(h.view.opened, true); assert.equal(h.view.view, 'tasks');
});

domTest('all tasks use the full supplied visible list and return from detail without opening Host', (t) => {
  const h = harness(t), allSessions = [task(6), task(5), task(4), task(3), task(2), task(1)];
  h.update({ reminders: { items: [task(6)] }, allSessions }); h.view.open(); h.button('全部任务').click();
  assert.equal(h.view.view, 'allTasks'); assert.equal(h.container.querySelectorAll('.compact-task').length, 6);
  assert.equal(h.container.querySelector('.compact-dismiss'), null);
  h.container.querySelectorAll('.compact-task-title')[5].click(); h.view.open('detail');
  assert.deepEqual(h.calls, [['select', 'task-1']]);
  h.button('返回任务', h.container.querySelector('.compact-detail')).click();
  assert.equal(h.view.view, 'allTasks'); assert.equal(h.view.opened, true);
  assert.deepEqual(h.calls, [['select', 'task-1']]);
});

domTest('an observed completed turn has the same status in reminders, all tasks and its detail', (t) => {
  const h = harness(t), session = { sessionId: 'task-1', title: '完成的任务', status: 'idle', liveCompleted: true, updatedAtMs: 1000 };
  const reminders = createReminderStore({ now: () => 1000 }).update([session]);
  h.update({ reminders, allSessions: [session], taskSelection: { availability: 'ready', selectedSessionId: session.sessionId, session,
    detail: { sessionId: session.sessionId, status: 'idle', lastAssistantText: '完整回复' } } });
  for (const pane of ['tasks', 'allTasks']) {
    h.view.open(pane);
    assert.equal(h.container.querySelector('.compact-task-status').textContent, '已完成');
    assert.equal(h.container.querySelector('.compact-task-status').dataset.status, 'completed');
  }
  h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '已完成');
  assert.equal(h.container.querySelector('.compact-detail-status').dataset.status, 'completed');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '完整回复');
});

domTest('raw task facts override stale completion hints and only observed idle completion is promoted', (t) => {
  const h = harness(t);
  const cases = [
    [{ status: 'idle', liveCompleted: false, displayStatus: 'completed' }, '空闲', 'idle'],
    [{ status: 'idle' }, '空闲', 'idle'],
    [{ status: 'running', liveCompleted: true, displayStatus: 'completed' }, '进行中', 'running'],
    [{ status: 'error', liveCompleted: true, displayStatus: 'completed' }, '异常', 'error'],
    [{ status: 'aborted', liveCompleted: true, displayStatus: 'completed' }, '已停止', 'aborted'],
    [{ status: 'idle', liveCompleted: true, needsAnswer: true }, '需要你回答', 'needs_answer'],
    [{ status: 'running', needsAnswer: true }, '需要你回答', 'needs_answer'],
    [{ status: 'error', needsAnswer: true }, '需要你回答', 'needs_answer'],
  ];
  for (const [facts, label, status] of cases) {
    const session = { sessionId: 'task-1', title: '任务', ...facts };
    h.update({ allSessions: [session], taskSelection: { availability: 'ready', selectedSessionId: session.sessionId, session,
      detail: { sessionId: session.sessionId, status: 'idle', lastAssistantText: '旧回复' } } });
    h.view.open('allTasks');
    assert.equal(h.container.querySelector('.compact-task-status').textContent, label);
    assert.equal(h.container.querySelector('.compact-task-status').dataset.status, status);
    h.view.open('detail');
    assert.equal(h.container.querySelector('.compact-detail-status').textContent, label);
    assert.equal(h.container.querySelector('.compact-detail-status').dataset.status, status);
    if (facts.needsAnswer) assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '需要你回答');
  }
});

domTest('duplicate and malformed task rows do not create duplicate controls', (t) => {
  const h = harness(t);
  h.update({ reminders: { items: [{ title: '无ID' }, task(1), task(1), task(2)] } }); h.view.open();
  assert.equal(h.container.querySelectorAll('.compact-task').length, 2);
  assert.deepEqual([...h.container.querySelectorAll('.compact-task-title')].map((node) => node.textContent), ['任务 1', '任务 2']);
});

domTest('task preview preserves all inert text so CSS can show five lines without data truncation', (t) => {
  const h = harness(t), previewText = '<script>not executable</script>\n第二行\n第三行\n第四行\n第五行\n第六行';
  h.update({ reminders: { items: [{ ...task(1), previewText }] } }); h.view.open();
  const preview = h.container.querySelector('.compact-task-preview');
  assert.equal(preview.textContent, previewText); assert.equal(preview.hidden, false); assert.equal(h.container.querySelector('script'), null);
  h.update({ reminders: { items: [{ ...task(1), previewText }] } }); assert.equal(h.container.querySelector('.compact-task-preview'), preview);
  h.update({ reminders: { items: [task(1)] } }); assert.equal(preview.hidden, true);
});

domTest('live ask overrides task status and old preview without losing its session target', (t) => {
  const h = harness(t);
  h.update({ reminders: { items: [{ ...task(1), needsAnswer: true, previewText: '旧回复' }] } }); h.view.open();
  assert.equal(h.container.querySelector('.compact-task-status').textContent, '需要你回答');
  assert.equal(h.container.querySelector('.compact-task-preview').textContent, '需要你回答');
  h.container.querySelector('.compact-task-title').click(); assert.deepEqual(h.calls, [['select', 'task-1']]);
  h.update({ reminders: { items: [{ ...task(1), needsAnswer: false, previewText: '回答后的新回复' }] } });
  assert.equal(h.container.querySelector('.compact-task-status').textContent, '进行中');
  assert.equal(h.container.querySelector('.compact-task-preview').textContent, '回答后的新回复');
});

domTest('detail loads complete inert text and retains the pet without additional actions', async (t) => {
  const h = harness(t), taskSelection = { ...selection(1), detail: null, detailLoading: true };
  h.update({ taskSelection }); h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-title').textContent, '任务 1');
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '进行中');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '正在读取任务…');
  assert.equal(h.container.querySelector('.compact-detail').getAttribute('aria-busy'), 'true');
  assert.deepEqual(h.calls, []);
  const text = '<img src=x onerror=alert(1)>\n第一行\n第二行\n第三行\n第四行\n第五行\n最后一行';
  h.update({ taskSelection: selection(1, text) });
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, text); assert.equal(h.container.querySelector('img'), null);
  assert.equal(h.container.querySelector('.compact-detail').getAttribute('aria-busy'), 'false');
  assert.deepEqual([...h.container.querySelector('.compact-detail .compact-footer').children].filter((node) => !node.hidden).map((node) => node.textContent), ['返回任务']);
  assert.deepEqual(h.calls, []); assert.equal(h.view.opened, true);
});

domTest('matching details preserve scroll but mismatched late details clear it and reset for the new task', (t) => {
  const h = harness(t); h.update({ taskSelection: selection(1, '任务一旧回复') }); h.view.open('detail');
  const reply = h.container.querySelector('.compact-detail-reply'); reply.scrollTop = 50;
  for (let n = 0; n < 20; n++) h.update({ taskSelection: selection(1, '任务一旧回复') });
  assert.equal(reply.scrollTop, 50);
  h.update({ taskSelection: { ...selection(2), detail: { sessionId: 'task-1', lastAssistantText: '迟到的任务一回复' } } });
  assert.equal(reply.textContent, '正在读取任务…'); assert.equal(reply.scrollTop, 0);
  assert.equal(h.container.querySelector('.compact-detail-title').textContent, '任务 2');
  h.update({ taskSelection: selection(2, '任务二最新回复') }); assert.equal(reply.textContent, '任务二最新回复');
  assert.deepEqual(h.calls, []);
});

domTest('same-session background loading retains complete reply DOM and reading position', (t) => {
  const h = harness(t), text = Array.from({ length: 30 }, (_, n) => `第 ${n + 1} 行完整正文`).join('\n');
  const taskSelection = selection(1, text); h.update({ taskSelection }); h.view.open('detail');
  const reply = h.container.querySelector('.compact-detail-reply'), textNode = reply.firstChild;
  reply.scrollTop = 90;
  for (let n = 0; n < 5; n++) {
    h.update({ taskSelection: { ...taskSelection, detailLoading: true } });
    assert.equal(reply.textContent, text); assert.equal(reply.firstChild, textNode); assert.equal(reply.scrollTop, 90);
    assert.equal(h.container.querySelector('.compact-detail').getAttribute('aria-busy'), 'true');
    h.update({ taskSelection }); assert.equal(reply.firstChild, textNode); assert.equal(reply.scrollTop, 90);
  }
  h.update({ taskSelection: { ...selection(2), detail: null, detailLoading: true } });
  assert.equal(reply.textContent, '正在读取任务…'); assert.equal(reply.scrollTop, 0);
});

domTest('disconnect and removal clear prior task replies and stale ask indicators', (t) => {
  const h = harness(t), taskSelection = { ...selection(1), session: { ...task(1), needsAnswer: true } };
  h.update({ taskSelection }); h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '需要你回答');
  h.update({ taskSelection: { ...taskSelection, availability: 'disconnected' } });
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '暂不可用');
  assert.match(h.container.querySelector('.compact-detail-reply').textContent, /重新连接/);
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent.includes('需要你回答'), false);
  h.update({ taskSelection: { availability: 'ready', selectedSessionId: null, detailError: 'session_not_found' } });
  assert.match(h.container.querySelector('.compact-detail-reply').textContent, /session_not_found/);
  assert.equal(h.view.opened, true); assert.deepEqual(h.calls, []);
});

domTest('a live detail ask beats old replies and its completion clears the exact prompt', (t) => {
  const h = harness(t), taskSelection = { ...selection(1, '旧回复不得盖住提问'), detailLoading: true, session: { ...task(1), needsAnswer: true } };
  h.update({ taskSelection }); h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '需要你回答');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '需要你回答');
  assert.equal(h.container.querySelector('.compact-detail').getAttribute('aria-busy'), 'false');
  h.update({ taskSelection: { ...taskSelection, detailLoading: false, session: { ...task(1), needsAnswer: false } } });
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '进行中');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '旧回复不得盖住提问');
});

domTest('read failures and actual task errors replace old successful output', (t) => {
  const h = harness(t), taskSelection = { ...selection(1), session: task(1, 'error'),
    detail: { sessionId: 'task-1', status: 'error', error: '实际错误 <img src=x>', lastAssistantText: '前一轮成功回复' } };
  h.update({ taskSelection }); h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '实际错误 <img src=x>'); assert.equal(h.container.querySelector('img'), null);
  h.update({ taskSelection: { ...taskSelection, detailError: 'request_failed' } });
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '无法读取任务（request_failed）。');
});

domTest('stable task updates retain focused controls and removal shows empty state', (t) => {
  const h = harness(t), items = [task(2), task(1)]; h.update({ reminders: { items } }); h.view.open();
  const control = h.container.querySelectorAll('.compact-task-title')[1]; control.focus();
  h.update({ reminders: { items: structuredClone(items) } });
  assert.equal(h.dom.window.document.activeElement, control); assert.equal(h.container.querySelectorAll('.compact-task-title')[1], control);
  h.update(); assert.equal(h.container.querySelectorAll('.compact-task').length, 0); assert.match(h.container.querySelector('.compact-empty').textContent, /暂无/);
});

domTest('legacy review state and callback arguments never create an entry or render results', (t) => {
  const noCall = () => assert.fail('Removed review callbacks must not be used.');
  const h = harness(t, { onReviewTask: noCall, onCancelReview: noCall, onOpenReview: noCall });
  h.update({ taskSelection: selection(1), reviewSnapshot: { target: { sessionId: 'task-1', title: '任务 1' }, text: '旧点评结果', busy: true, canOpen: true, canCancel: true } });
  h.view.open();
  assert.ok([...h.container.querySelectorAll('[class]')].every((node) => ![...node.classList].some((name) => /(?:^|-)review(?:-|$)/u.test(name))));
  assert.equal(h.container.textContent.includes('点评'), false); assert.equal(h.container.textContent.includes('旧点评结果'), false);
  assert.equal(h.view.open('review'), false); assert.equal(h.view.view, 'tasks');
  h.view.open('detail');
  assert.equal(h.container.textContent.includes('点评'), false); assert.ok([...h.container.querySelectorAll('textarea, input, form')].every((node) => node.closest('[hidden]')));
  assert.deepEqual(h.calls, []);
});

domTest('close callbacks are explicit and reopening defaults to tasks without hiding the pet owner', (t) => {
  const h = harness(t); h.update({ taskSelection: selection(1) }); h.view.open('detail'); h.view.close();
  assert.equal(h.view.opened, false); assert.deepEqual(h.calls, []);
  h.view.open(); assert.equal(h.view.view, 'tasks'); h.container.querySelector('.compact-close').click();
  assert.deepEqual(h.calls, [['close']]);
  h.view.close(); assert.equal(h.view.opened, false);
  h.view.open(); assert.equal(h.view.opened, true); assert.equal(h.container.parentNode, h.dom.window.document.body);
});

domTest('disposal ignores detached controls, late callbacks, updates and all future opens', async (t) => {
  const request = deferred();
  const h = harness(t, { onSelectTask: () => request.promise });
  h.update({ reminders: { items: [task(1)] }, taskSelection: selection(1) }); h.view.open();
  const select = h.container.querySelector('.compact-task-title');
  select.click(); h.view.dispose(); request.reject(new Error('late')); await tick(); select.click();
  h.view.update({ taskSelection: selection(2) }); assert.equal(h.view.open(), false);
  assert.equal(h.container.childElementCount, 0); assert.equal(h.view.opened, false); assert.deepEqual(h.calls, []);
});


domTest('reminders and all tasks have no mark-as-seen action or callback', (t) => {
  const h = harness(t, { onDismissTask: () => assert.fail('The removed action must never run.') });
  const items = [task(1, 'completed'), { ...task(2), needsAnswer: true }];
  h.update({ reminders: { items }, allSessions: [...items, task(3, 'idle')] });
  for (const view of ['tasks', 'allTasks']) {
    h.view.open(view);
    assert.equal(h.container.querySelector('.compact-dismiss'), null);
    assert.equal([...h.container.querySelectorAll('button')].some((n) => /已看过/.test(n.textContent + n.getAttribute('aria-label'))), false);
    assert.equal(h.container.querySelectorAll('.compact-task').length, view === 'tasks' ? 2 : 3);
  }
  assert.deepEqual(h.calls, []);
});

domTest('the detail can open its conversation in the Host only when a handler is supplied', async (t) => {
  const opened = [];
  const h = harness(t, { onOpenSession: (id) => { opened.push(id); return { kind: 'ok', text: '已打开' }; } });
  h.update({ taskSelection: selection(1) }); h.view.open('detail');
  const open = h.container.querySelector('.compact-open'), hint = h.container.querySelector('.compact-detail .compact-hint');
  assert.equal(open.hidden, false); assert.equal(open.textContent, '打开对话'); assert.equal(hint.hidden, true);
  open.click();
  assert.deepEqual(opened, ['task-1'], 'the Host call starts inside the click');
  assert.equal(open.disabled, true); assert.equal(hint.textContent, '正在打开对话…');
  await tick();
  assert.equal(open.disabled, false); assert.equal(hint.textContent, '已打开'); assert.equal(hint.dataset.kind, 'ok');
  assert.equal(h.view.opened, true); assert.equal(h.view.view, 'detail'); assert.deepEqual(h.calls, []);
  h.update({ taskSelection: { ...selection(1), session: { ...task(1), needsAnswer: true } } });
  assert.equal(open.textContent, '去回答'); assert.match(open.getAttribute('aria-label'), /去回答：任务 1/);
  h.update({ taskSelection: { ...selection(1), availability: 'disconnected' } }); assert.equal(open.hidden, true);
  h.update({ taskSelection: { availability: 'ready', selectedSessionId: null } }); assert.equal(open.hidden, true);
  const plain = harness(t); plain.update({ taskSelection: selection(1) }); plain.view.open('detail');
  assert.equal(plain.container.querySelector('.compact-open').hidden, true);
});

domTest('switching tasks clears a pending open result and a throwing handler reports its code', async (t) => {
  const request = deferred();
  const h = harness(t, { onOpenSession: () => request.promise });
  h.update({ taskSelection: selection(1) }); h.view.open('detail');
  const open = h.container.querySelector('.compact-open'), hint = h.container.querySelector('.compact-detail .compact-hint');
  open.click(); h.update({ taskSelection: selection(2) });
  assert.equal(open.disabled, false); assert.equal(hint.hidden, true);
  request.resolve({ kind: 'ok', text: '迟到的结果' }); await tick();
  assert.equal(hint.hidden, true);
  const failing = harness(t, { onOpenSession: () => { throw { code: 'host_unavailable' }; } });
  failing.update({ taskSelection: selection(1) }); failing.view.open('detail');
  failing.container.querySelector('.compact-open').click(); await tick();
  const failedHint = failing.container.querySelector('.compact-detail .compact-hint');
  assert.match(failedHint.textContent, /host_unavailable/); assert.equal(failedHint.dataset.kind, 'error');
});

domTest('clicking a deliverable card in detail or chat opens the conversation in Host and surfaces failures in compact-hint', async (t) => {
  const reply = '交付如下\n\n<deliver-assets>\n<media type="file" src="out/report.md" />\n</deliver-assets>';
  const failures = [
    [() => Promise.resolve({ ok: false, kind: 'error', text: '无法跳转' }), /^无法跳转$/u],
    [() => { throw { code: 'host_unavailable' }; }, /host_unavailable/u],
  ];
  for (const pane of ['detail', 'chat']) {
    for (const [fail, expected] of failures) {
      const opened = [];
      const h = harness(t, { onOpenSession: (id) => { opened.push(id); return fail(); } });
      h.update({ taskSelection: selection(1, reply), chatSessions: [{ ...task(1), projectId: 'home' }], projects: [{ id: 'home', path: '' }] });
      h.view.open(pane);
      const scope = h.container.querySelector(pane === 'detail' ? '.compact-detail' : '.compact-chat .chat-content');
      const card = scope.querySelector('button.md-delivery-file');
      assert.ok(card, `${pane} renders a clickable deliverable`);
      card.click();
      assert.deepEqual(opened, ['task-1'], `${pane} calls the Host inside the click`);
      await tick();
      const hint = scope.querySelector('.compact-hint:not([hidden])');
      assert.equal(hint.hidden, false, `${pane} shows the failure`);
      assert.equal(hint.dataset.kind, 'error');
      assert.match(hint.textContent, expected);
    }
  }
});

function showChat(h, n, status, turnId) {
  const session = { ...task(n), projectId: 'home', status, observedTurnId: turnId };
  h.update({ projects: [{ id: 'home', path: '' }], chatSessions: [session],
    taskSelection: { ...selection(n), session, detail: { ...session, lastAssistantText: '', error: status === 'error' ? '失败 B' : '' } } });
  h.view.open('chat');
  return h.container.querySelector('.chat-content');
}

for (const [state, fields] of [
  ['running', { status: 'running' }],
  ['waiting for an answer', { status: 'running', needsAnswer: true }],
  ['loading', { status: 'idle', detailLoading: true }],
  ['a failed read', { status: 'idle', detailError: 'read_failed' }],
]) {
  domTest(`switching projects hides ${state} from the previous chat, including on refresh`, (t) => {
    const h = harness(t, { onOpenSession: () => assert.fail('must not open the old chat') });
    const { status, needsAnswer, detailLoading, detailError } = fields;
    const session = { ...task(1), projectId: 'home', status, needsAnswer };
    const snapshot = {
      projects: [{ id: 'home', path: '' }, { id: 'other', path: '/other' }],
      chatSessions: [session, { ...task(2), projectId: 'other', status: 'idle' }],
      taskSelection: { ...selection(1), session, detail: null, detailLoading, detailError, steps: ['Read'] },
    };
    h.update(snapshot); h.view.open('chat');
    const picker = h.container.querySelector('#pet-chat-project');
    const content = h.container.querySelector('.chat-content');
    const hint = content.querySelector('.chat-status');
    const original = hint.textContent;
    assert.ok(original);
    picker.value = 'other';
    picker.dispatchEvent(new h.dom.window.Event('change'));
    assert.equal(content.hidden, true);
    h.update(snapshot);
    assert.equal(hint.textContent, '');
    assert.equal(content.querySelector('.chat-steps').children.length, 0);
    assert.equal(h.view.viewing('task-1'), false);
    picker.value = 'home';
    picker.dispatchEvent(new h.dom.window.Event('change'));
    assert.equal(hint.textContent, original);
    assert.equal(content.hidden, false);
  });
}

domTest('opening a stopped chat in Host never replaces its status or survives a panel reopen', async (t) => {
  const h = harness(t, { onOpenSession: () => ({ kind: 'ok', text: '已打开 A' }) });
  const chat = showChat(h, 1, 'aborted', 'A');
  chat.querySelector('.chat-open').click(); await tick();
  assert.match(chat.textContent, /已打开 A/u);
  assert.equal(chat.querySelector('.chat-status').textContent, '任务已停止');
  assert.equal(h.view.viewing('task-1'), false, 'a stop message is not a reply');
  h.view.close(); h.view.open('chat');
  assert.doesNotMatch(chat.textContent, /已打开 A/u);
  assert.equal(chat.querySelector('.chat-status').textContent, '任务已停止');
});

domTest('a late navigation result cannot cross a turn, selection or visit to the chat', async (t) => {
  for (const change of ['turn', 'selection', 'reopen', 'tab']) {
    const pending = deferred();
    const h = harness(t, { onOpenSession: () => pending.promise });
    const chat = showChat(h, 1, 'error', 'A');
    chat.querySelector('.chat-open').click();
    if (change === 'reopen') h.view.close();
    if (change === 'tab') h.view.open('tasks');
    showChat(h, change === 'selection' ? 2 : 1, 'error', change === 'turn' ? 'B' : 'A');
    pending.resolve({ kind: 'ok', text: '旧操作' }); await tick();
    assert.equal(chat.querySelector('.chat-status').textContent, '失败 B', change);
    assert.doesNotMatch(chat.textContent, /旧操作/u, change);
    assert.equal(chat.querySelector('.chat-open').disabled, false);
  }
});

domTest('chat only counts an empty reply as seen when its empty state is visible', async (t) => {
  const h = harness(t, { onOpenSession: () => ({ kind: 'ok', text: '已打开' }) });
  const chat = showChat(h, 1, 'idle', 'A');
  chat.querySelector('.chat-open').click(); await tick();
  assert.equal(chat.querySelector('.chat-status').textContent, '该任务暂时没有可读取的最后回复。');
  assert.equal(h.view.viewing('task-1'), true);
  h.view.open('tasks');
  assert.equal(h.view.viewing('task-1'), false);
});

domTest('a markdown reply renders as structure in the detail, previews stay flat text', (t) => {
  const h = harness(t);
  const reply = '## 结论\n\n**留存** 41%\n\n- 次周 38%\n- 四周 27%\n\n```js\nconst x = 1\n```';
  h.update({ taskSelection: selection(1, reply), reminders: { items: [{ ...task(1), previewText: reply }] } });
  h.view.open('detail');
  const node = h.container.querySelector('.compact-detail-reply');
  assert.equal(node.querySelector('.md-heading').textContent, '结论');
  assert.equal(node.querySelector('strong').textContent, '留存');
  assert.equal(node.querySelectorAll('.md-li').length, 2);
  assert.equal(node.querySelector('.md-pre code').textContent, 'const x = 1');
  h.view.open('tasks');
  assert.match(h.container.querySelector('.compact-task-preview').textContent, /留存 41%/u);
  assert.equal(h.container.querySelector('.compact-task-preview').textContent.includes('**'), false);
  h.view.open('detail');
  h.update({ taskSelection: { ...selection(1), session: { ...task(1), needsAnswer: true } } });
  assert.equal(node.textContent, '需要你回答');
  assert.equal(node.querySelector('.md-heading'), null);
  h.update({ taskSelection: selection(1, reply) });
  assert.equal(node.querySelector('.md-heading').textContent, '结论');
});

domTest('the desktop task card caps its width and keeps its side gutters', async (t) => {
  const [html, css] = await Promise.all([
    readFile(new URL('../miniapp/client/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../miniapp/client/pet.css', import.meta.url), 'utf8'),
  ]);
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  const { document } = dom.window;
  document.documentElement.classList.add('mode-window');
  document.getElementById('desk').hidden = false;
  const card = document.getElementById('workbench');
  card.hidden = false;
  const stylesheet = document.createElement('style');
  stylesheet.textContent = css;
  document.head.append(stylesheet);

  // jsdom checks which declarations apply; it does not calculate layout dimensions.
  const style = dom.window.getComputedStyle(card);
  assert.equal(style.width, '100%');
  assert.equal(style.gridArea, '1 / 1');
  assert.equal(card.parentElement.classList.contains('desk-lower'), true);
  assert.match(css, /\.desk-lower\s*\{[^}]*width:\s*min\(100%,\s*264px\)/u);
  const desk = dom.window.getComputedStyle(document.getElementById('desk'));
  assert.equal(desk.paddingLeft, '8px');
  assert.equal(desk.paddingRight, '8px');
  assert.equal(style.boxSizing, 'border-box');
});

domTest('a long title truncates on one line and a long reply cannot push the footer out', (t) => {
  const h = harness(t);
  const longTitle = '确认 mcode-data-analytics 数据获取状态并核对安全边界与聚合口径的最终结论';
  const longReply = Array.from({ length: 40 }, (_, n) => `第 ${n + 1} 行很长的回复正文，用来把卡片撑满`).join('\n\n');
  h.update({ taskSelection: { availability: 'ready', selectedSessionId: 'task-1', session: { sessionId: 'task-1', title: longTitle, status: 'idle' },
    detail: { sessionId: 'task-1', title: longTitle, status: 'idle', lastAssistantText: longReply } } });
  h.view.open('detail');
  const title = h.container.querySelector('.compact-detail-title');
  const head = h.container.querySelector('.compact-detail-head');
  const body = h.container.querySelector('.compact-detail-body');
  const reply = h.container.querySelector('.compact-detail-reply');
  const footer = h.container.querySelector('.compact-detail .compact-footer');
  assert.equal(title.textContent, longTitle);
  assert.equal(head.contains(title) && head.contains(h.container.querySelector('.compact-detail-status')), true);
  // The title and the footer sit outside the scrolling body, and only the body scrolls.
  assert.equal(head.parentNode, h.container.querySelector('.compact-detail'));
  assert.equal(body.contains(reply), true);
  assert.equal(body.contains(footer), false);
  assert.equal(footer.parentNode, h.container.querySelector('.compact-detail'));
  assert.equal(reply.textContent.includes('第 40 行'), true);
});

domTest('aborted and errored turns render consistent status and inert error text across detail and chat without leaking stale replies', (t) => {
  const h = harness(t);
  const projects = [{ id: 'home', path: '' }, { id: 'other', path: '/work/other', name: 'other' }];

  // 1. Real Electron CU reproduction: aborted "Hi" session with empty lastAssistantText
  const abortedEmptySession = { sessionId: 'task-1', title: 'Hi', status: 'aborted', projectId: 'home' };
  h.update({
    projects,
    chatSessions: [abortedEmptySession],
    taskSelection: {
      availability: 'ready',
      selectedSessionId: 'task-1',
      session: abortedEmptySession,
      detail: { sessionId: 'task-1', title: 'Hi', status: 'aborted', lastAssistantText: '' },
    },
  });
  h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '已停止');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, '任务已停止');
  h.view.open('chat');
  assert.equal(h.container.querySelector('.compact-chat .chat-preview').hidden, true);
  assert.equal(h.container.querySelector('.compact-chat .chat-content .chat-status').textContent, '任务已停止');
  assert.equal(h.container.querySelector('.compact-chat .chat-content .chat-status').dataset.kind, 'info');

  // 2. Aborted turn after an earlier successful Reply A keeps Reply A visible AND shows stopped status in chat
  h.update({
    projects,
    chatSessions: [abortedEmptySession],
    taskSelection: {
      availability: 'ready',
      selectedSessionId: 'task-1',
      session: abortedEmptySession,
      detail: { sessionId: 'task-1', title: 'Hi', status: 'aborted', lastAssistantText: 'Reply A' },
    },
  });
  h.view.open('detail');
  assert.equal(h.container.querySelector('.compact-detail-status').textContent, '已停止');
  assert.equal(h.container.querySelector('.compact-detail-reply').textContent, 'Reply A');
  h.view.open('chat');
  assert.equal(h.container.querySelector('.compact-chat .chat-preview').hidden, false);
  assert.equal(h.container.querySelector('.compact-chat .chat-preview').textContent, 'Reply A');
  assert.equal(h.container.querySelector('.compact-chat .chat-content .chat-status').textContent, '任务已停止');

  // 3. F-0cad81 + Review Focus #1 & #2: errored turn B after Reply A hides Reply A in BOTH detail & chat,
  // renders error copy with deliverable/HTML markup as inert plain text (0 deliverable buttons / images),
  // and falls back to '任务出现异常' when detail.error is empty.
  const attackError = '失败 <img src=x onerror=1> <deliver-assets><media type="file" src="out/evil.md"/></deliver-assets>';
  const errSession = { sessionId: 'task-1', title: 'Task 1', status: 'error', projectId: 'home' };
  for (const [rawErr, expectedText] of [[attackError, attackError], ['', '任务出现异常']]) {
    h.update({
      projects,
      chatSessions: [errSession],
      taskSelection: {
        availability: 'ready',
        selectedSessionId: 'task-1',
        session: errSession,
        detail: { sessionId: 'task-1', title: 'Task 1', status: 'error', error: rawErr, lastAssistantText: 'Reply A' },
      },
    });
    h.view.open('detail');
    assert.equal(h.container.querySelector('.compact-detail-status').textContent, '异常');
    assert.equal(h.container.querySelector('.compact-detail-reply').textContent, expectedText);
    assert.equal(h.container.querySelectorAll('button.md-delivery-file, img').length, 0, 'error copy never parses deliverables or HTML');

    h.view.open('chat');
    assert.equal(h.container.querySelector('.compact-chat .chat-preview').hidden, true, 'Compact Chat hides stale Reply A on failed turn B');
    const chatStatus = h.container.querySelector('.compact-chat .chat-content .chat-status');
    assert.equal(chatStatus.hidden, false);
    assert.equal(chatStatus.dataset.kind, 'error');
    assert.equal(chatStatus.textContent, expectedText);
    assert.equal(h.container.querySelectorAll('button.md-delivery-file, img').length, 0);
  }

  // 4. Review Focus #3 & #4: viewing(id) is true for visible empty-reply idle turns, and false when hidden by project picker
  const idleSession = { sessionId: 'task-1', title: 'Idle Empty', status: 'idle', projectId: 'home' };
  h.update({
    projects,
    chatSessions: [idleSession],
    taskSelection: {
      availability: 'ready',
      selectedSessionId: 'task-1',
      session: idleSession,
      detail: { sessionId: 'task-1', title: 'Idle Empty', status: 'idle', lastAssistantText: '' },
    },
  });
  h.view.open('chat');
  assert.equal(h.container.querySelector('.compact-chat .chat-content .chat-status').textContent, '该任务暂时没有可读取的最后回复。');
  assert.equal(h.view.viewing('task-1'), true, 'visible idle session with empty reply is still viewed');
  const projectSelect = h.container.querySelector('#pet-chat-project');
  projectSelect.value = 'other';
  projectSelect.dispatchEvent(new h.dom.window.Event('change'));
  assert.equal(h.view.viewing('task-1'), false, 'switching project hides task-1 and stops viewing() acknowledgement');

  // 5. Transition from clickable <deliver-assets> card 'x.md' to an error whose textContent is also 'x.md'
  // must destroy the button element rather than skipping replacement on matching textContent.
  const hd = harness(t, { onOpenSession: () => ({ kind: 'ok', text: '' }) });
  const deliverableReply = '<deliver-assets>\n<media type="file" src="x.md" />\n</deliver-assets>';
  hd.update({
    projects,
    chatSessions: [idleSession],
    taskSelection: {
      availability: 'ready',
      selectedSessionId: 'task-1',
      session: idleSession,
      detail: { sessionId: 'task-1', title: 'Deliverable', status: 'idle', lastAssistantText: deliverableReply },
    },
  });
  hd.view.open('detail');
  assert.equal(hd.container.querySelectorAll('.compact-detail-reply button.md-delivery-file').length, 1);
  assert.equal(hd.container.querySelector('.compact-detail-reply').textContent, 'x.md');
  hd.update({
    projects,
    chatSessions: [errSession],
    taskSelection: {
      availability: 'ready',
      selectedSessionId: 'task-1',
      session: errSession,
      detail: { sessionId: 'task-1', title: 'Deliverable', status: 'error', error: 'x.md', lastAssistantText: deliverableReply },
    },
  });
  assert.equal(hd.container.querySelector('.compact-detail-reply').textContent, 'x.md');
  assert.equal(hd.container.querySelectorAll('.compact-detail-reply button.md-delivery-file').length, 0,
    'Markdown-to-error transition with identical textContent must strip clickable deliverable DOM');
});
