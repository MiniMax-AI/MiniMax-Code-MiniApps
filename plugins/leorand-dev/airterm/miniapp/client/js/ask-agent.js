/**
 * Ask-Agent (求助 Agent).
 *
 * Three entry points (session toolbar, error line, host card) all open the same
 * flow: the server assembles a whitelisted + scrubbed snapshot, the user sees and
 * edits the full text, and only then is anything sent.
 *
 * Channel order, per the plan:
 *   1. window.miniapp.agent.run({ text, model }, { onEvent })  - reply rendered in-app
 *   2. window.miniapp.host.composer.append(text)        - user sends it themselves
 *   3. selected read-only text + document.execCommand('copy')   (M0-E2 L1)
 *   4. read-only textarea the user can copy by hand
 *
 * M19 adds two things to the panel and nothing else:
 *   - a model picker fed by window.miniapp.agent.models(); the chosen catalog entry
 *     is passed as run({ model: { providerId, modelId } }). Host contract:
 *     client-api.md "miniapp.agent" - "run / answer may pass model to switch the
 *     session's model first ... the model must be one the user can see in models()".
 *   - a "运行过程" tab: a timestamped timeline built from the run's real events
 *     (run.queued / turn.started / tool.started / tool.finished / text.delta /
 *     message.committed / permission.requested / question.requested / turn.finished).
 *     tool.started carries only the tool name in the host contract, so the timeline
 *     shows the name there and the argument snippet only where the host sends one
 *     (permission.requested carries toolInput).
 *
 * Nothing is persisted: no storage, no file write. Closing the panel drops the
 * request text, the reply and the timeline.
 *
 * This module never reads the host inventory or credentials: it passes ids to
 * the Node gateway and renders what the gateway returns.
 */

const REASON = {
  NOT_PERMITTED: '本应用未声明 agent:run 权限（miniapp.json 的 permissions.agent），已改为填入输入框。',
  PERMISSION_DENIED: 'agent:run 权限已关闭：请打开「插件」→ AirTerm → 插件详情，把 Agent 权限改为允许，再点发送。已改为填入输入框。',
  APPROVAL_REQUIRED: '宿主需要你确认 agent:run 授权，但当前没有可询问的页面：请保持本应用页面在前台后重试。已改为填入输入框。',
  RUNTIME_UNAVAILABLE: 'Agent 运行时不可用（宿主未就绪或并发已满），已改为填入输入框。',
  APPROVAL_TIMEOUT: '等待授权确认超时（可能无人确认），已改为填入输入框。',
  COMPOSER_UNAVAILABLE: '输入框不可用（可能不在对话页），已改为复制到剪贴板。',
  COPY_FAILED: '复制到剪贴板也失败，请手动复制下面这段文本。',
  AGENT_ERROR: 'Agent 调用失败：',
};

function humanReason(error) {
  const code = String(error?.code ?? '');
  for (const key of Object.keys(REASON)) {
    if (code.includes(key)) return REASON[key];
  }
  return REASON.AGENT_ERROR + (error?.message ?? error?.code ?? '未知错误');
}

function clock(at) {
  const date = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function shortId(value) {
  const id = String(value ?? '');
  return id ? id.slice(0, 8) : '（未知）';
}

/**
 * @param {{ container: HTMLElement, api: any, toast: (message: string) => void }} deps
 */
export function createAskAgent({ container, api, toast }) {
  /** @type {any} */
  let lastRequest = null;
  /** Model catalog from agent.models(); null until the host answered. */
  let catalog = null;
  /** Timeline rows still waiting for their tool.finished, keyed by tool name. */
  const openTools = new Map();
  /** The text row currently receiving text.delta chunks. */
  let streamRow = null;
  let traceCount = 0;

  const overlay = document.createElement('div');
  overlay.className = 'ask-overlay';
  overlay.hidden = true;
  overlay.innerHTML =
    '<div class="ask-panel" role="dialog" aria-modal="true" aria-labelledby="ask-title">' +
    '  <header class="ask-head">' +
    '    <h2 id="ask-title">求助 Agent</h2>' +
    '    <label class="ask-model" id="ask-model-wrap" hidden>' +
    '      <span class="muted small">模型</span>' +
    '      <select id="ask-model" class="ask-select" aria-label="选择模型"></select>' +
    '    </label>' +
    '  </header>' +
    '  <p class="muted small">下面是将要发送的全文。你可以先修改，再决定发送；其中不含口令、私钥与凭据引用。</p>' +
    '  <textarea id="ask-text" class="ask-text" spellcheck="false"></textarea>' +
    '  <p class="ask-meta muted small" id="ask-meta"></p>' +
    '  <p class="ask-reason" id="ask-reason" role="status" aria-live="polite" hidden></p>' +
    '  <div class="ask-tabs" id="ask-tabs" role="tablist" hidden>' +
    '    <button type="button" class="ask-tab is-active" id="ask-tab-reply" role="tab" aria-selected="true">回复</button>' +
    '    <button type="button" class="ask-tab" id="ask-tab-trace" role="tab" aria-selected="false">运行过程<span class="ask-tab-count" id="ask-trace-count"></span></button>' +
    '  </div>' +
    '  <section class="ask-view" id="ask-view-reply">' +
    '    <p class="muted small" id="ask-reply-empty">等待 Agent 回复…</p>' +
    '    <div class="ask-reply" id="ask-reply" hidden></div>' +
    '  </section>' +
    '  <ol class="ask-trace" id="ask-trace" aria-label="运行过程" hidden></ol>' +
    '  <div class="ask-fallback" id="ask-fallback" hidden>' +
    '    <p class="muted small">以下文本可手动复制：</p>' +
    '    <textarea class="ask-text" id="ask-manual" readonly></textarea>' +
    '  </div>' +
    '  <menu class="ask-actions">' +
    '    <button type="button" class="btn" id="ask-cancel">关闭</button>' +
    '    <button type="button" class="btn" id="ask-copy">复制文本</button>' +
    '    <button type="button" class="btn btn-primary" id="ask-send">发送给 Agent</button>' +
    '  </menu>' +
    '</div>';
  container.append(overlay);

  const $ = (id) => /** @type {any} */ (overlay.querySelector('#' + id));

  function show(mode) {
    overlay.hidden = false;
    $('ask-send').disabled = mode === 'sending';
    $('ask-send').textContent = mode === 'sending' ? '发送中…' : '发送给 Agent';
  }

  function reason(text, { append = false } = {}) {
    const el = $('ask-reason');
    el.textContent = append && el.textContent ? el.textContent + ' ' + text : text;
    el.hidden = false;
  }

  function setTab(name) {
    const reply = name !== 'trace';
    $('ask-view-reply').hidden = !reply;
    $('ask-trace').hidden = reply;
    $('ask-tab-reply').classList.toggle('is-active', reply);
    $('ask-tab-trace').classList.toggle('is-active', !reply);
    $('ask-tab-reply').setAttribute('aria-selected', reply ? 'true' : 'false');
    $('ask-tab-trace').setAttribute('aria-selected', reply ? 'false' : 'true');
  }

  function showReply(text) {
    const box = $('ask-reply');
    box.hidden = !text;
    box.textContent = text;
    $('ask-reply-empty').hidden = Boolean(text);
    box.scrollTop = box.scrollHeight;
  }

  // ------------------------------------------------------------- 运行过程

  function traceRow(kind, label, body, at = Date.now()) {
    traceCount += 1;
    $('ask-trace-count').textContent = String(traceCount);
    const row = document.createElement('li');
    row.className = 'trace-row trace-' + kind;
    const time = document.createElement('time');
    time.className = 'trace-time';
    time.textContent = clock(at);
    const badge = document.createElement('span');
    badge.className = 'trace-badge';
    badge.textContent = label;
    row.append(time, badge);
    if (body) {
      const text = document.createElement('div');
      text.className = 'trace-body';
      text.textContent = body;
      row.append(text);
    }
    const list = $('ask-trace');
    list.append(row);
    list.scrollTop = list.scrollHeight;
    return row;
  }

  function appendToRow(row, className, text) {
    const node = document.createElement('div');
    node.className = className;
    node.textContent = text;
    row.append(node);
    return node;
  }

  function openStreamRow(at) {
    const row = traceRow('text', '流式文本', '', at);
    const body = appendToRow(row, 'trace-body trace-stream', '');
    return { row, body, text: '' };
  }

  function scrollStream() {
    const list = $('ask-trace');
    list.scrollTop = list.scrollHeight;
    if (streamRow?.body) streamRow.body.scrollTop = streamRow.body.scrollHeight;
  }

  function modelLabel(selection) {
    if (!selection) return '宿主默认';
    const hit = Array.isArray(catalog)
      ? catalog.find((item) => item.providerId === selection.providerId && item.modelId === selection.modelId)
      : null;
    return hit?.displayName ? hit.displayName : selection.modelId;
  }

  function permissionRow(event, at) {
    const name = event.toolName || '未知工具';
    const row = traceRow('permission', '等待授权', name + (event.reason ? '：' + event.reason : ''), at);
    if (event.toolInput) appendToRow(row, 'trace-body trace-input', clip(event.toolInput, 300));
    const actions = document.createElement('div');
    actions.className = 'trace-actions';
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'btn btn-sm';
    allow.textContent = '允许一次';
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'btn btn-sm btn-danger';
    deny.textContent = '拒绝';
    const decide = async (decision) => {
      actions.remove();
      const note = appendToRow(row, 'trace-body', decision === 'allowOnce' ? '已选择：允许一次' : '已选择：拒绝');
      try {
        await window.miniapp?.agent?.reply({
          sessionId: event.sessionId,
          requestId: event.requestId,
          decision,
        });
      } catch (error) {
        note.textContent += '（提交失败：' + (error?.code ?? error?.message ?? error) + '）';
      }
    };
    allow.addEventListener('click', () => void decide('allowOnce'));
    deny.addEventListener('click', () => void decide('deny'));
    actions.append(allow, deny);
    row.append(actions);
  }

  function questionRow(event, at) {
    const mode = event.mode || event.request?.steps?.length ? event.mode || 'questionnaire' : 'questionnaire';
    const row = traceRow('question', '需要你回答', '回合停在问卷上（' + mode + '），宿主没有把问卷交给本页渲染。', at);
    const first = event.request?.steps?.[0]?.question;
    if (first) appendToRow(row, 'trace-body trace-input', clip(first, 200));
    const actions = document.createElement('div');
    actions.className = 'trace-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn btn-sm';
    open.textContent = '打开会话回答';
    const note = document.createElement('span');
    note.className = 'muted small';
    open.addEventListener('click', async () => {
      note.textContent = '';
      try {
        await window.miniapp?.agent?.open(event.sessionId);
        note.textContent = '已在宿主侧栏打开该会话。';
      } catch (error) {
        note.textContent = '打不开（' + (error?.code ?? error?.message ?? error) + '），请在宿主会话列表里手动打开。';
      }
    });
    actions.append(open, note);
    row.append(actions);
  }

  function handleEvent(event) {
    const at = Date.now();
    const type = event?.type;
    if (type === 'run.queued') {
      traceRow('state', '排队中', '前面还有 ' + (event.position ?? '?') + ' 个回合，正在等待调度。', at);
      return;
    }
    if (type === 'turn.started') {
      traceRow('state', '回合开始', '模型 ' + modelLabel(event.model) + ' · 会话 ' + shortId(event.sessionId), at);
      reason('Agent 正在回复…');
      return;
    }
    if (type === 'message.pending' || type === 'message.steered') {
      traceRow('state', type === 'message.pending' ? '消息待读取' : '消息已交给运行中的回合', '', at);
      return;
    }
    if (type === 'tool.started') {
      const name = event.name || '未知工具';
      const row = traceRow('tool', '工具 · ' + name, '已开始…', at);
      const entry = { row, at };
      const queue = openTools.get(name);
      if (queue) queue.push(entry);
      else openTools.set(name, [entry]);
      return;
    }
    if (type === 'tool.finished') {
      const name = event.name || '未知工具';
      const queue = openTools.get(name);
      const entry = queue && queue.shift();
      if (!entry) {
        traceRow(event.ok === false ? 'fail' : 'ok', '工具 · ' + name, event.ok === false ? '失败' : '完成', at);
        return;
      }
      entry.row.classList.add(event.ok === false ? 'is-fail' : 'is-ok');
      const badge = entry.row.querySelector('.trace-badge');
      if (badge) badge.textContent = '工具 · ' + name + (event.ok === false ? ' ✗' : ' ✓');
      const body = entry.row.querySelector('.trace-body');
      if (body) body.textContent = (event.ok === false ? '失败' : '完成') + '，用时 ' + ((at - entry.at) / 1000).toFixed(1) + ' 秒';
      return;
    }
    if (type === 'text.delta') {
      const text = typeof event.text === 'string' ? event.text : '';
      if (!text) return;
      if (!streamRow) streamRow = openStreamRow(at);
      streamRow.text += text;
      streamRow.body.textContent = streamRow.text;
      scrollStream();
      return;
    }
    if (type === 'message.committed') {
      const text = typeof event.text === 'string' ? event.text : '';
      if (streamRow) {
        streamRow.text = text;
        streamRow.body.textContent = text;
        const badge = streamRow.row.querySelector('.trace-badge');
        if (badge) badge.textContent = '消息 · 已提交';
        streamRow = null;
        scrollStream();
      } else if (text) {
        const row = traceRow('text', '消息', '', at);
        appendToRow(row, 'trace-body trace-stream', text);
      }
      return;
    }
    if (type === 'permission.requested') {
      permissionRow(event, at);
      reason('Agent 请求工具授权：' + (event.toolName || '') + '（可在「运行过程」里直接处理）', { append: true });
      return;
    }
    if (type === 'question.requested') {
      questionRow(event, at);
      return;
    }
    if (type === 'turn.finished') {
      streamRow = null;
      const status = String(event.status ?? '');
      const bits = ['状态 ' + status];
      if (event.error?.code) bits.push(event.error.code + ' ' + (event.error.message || ''));
      if (typeof event.text === 'string') bits.push('回复 ' + event.text.length + ' 字符');
      traceRow(status === 'error' ? 'fail' : 'state', '回合结束', bits.join(' · '), at);
    }
  }

  function resetTrace() {
    streamRow = null;
    openTools.clear();
    traceCount = 0;
    $('ask-trace').innerHTML = '';
    $('ask-trace-count').textContent = '';
  }

  // ------------------------------------------------------------ model list

  function selectedModel() {
    const value = $('ask-model').value;
    if (!value) return null;
    const option = Array.isArray(catalog) ? catalog[Number(value)] : null;
    if (!option) return null;
    return { providerId: option.providerId, modelId: option.modelId };
  }

  /** Fill the picker from agent.models(). Silent when the host has no such call. */
  async function loadModels() {
    const agent = window.miniapp?.agent;
    const wrap = $('ask-model-wrap');
    if (!agent || typeof agent.models !== 'function') {
      wrap.hidden = true;
      return;
    }
    if (catalog) {
      wrap.hidden = catalog.length === 0;
      return;
    }
    try {
      const answer = await agent.models();
      catalog = Array.isArray(answer?.models) ? answer.models : [];
      const select = $('ask-model');
      select.innerHTML = '';
      const follow = document.createElement('option');
      follow.value = '';
      follow.textContent = '跟随宿主默认' + (answer?.host ? '（' + modelLabel(answer.host) + '）' : '');
      select.append(follow);
      catalog.forEach((option, index) => {
        const item = document.createElement('option');
        item.value = String(index);
        item.textContent = option.displayName || option.modelId;
        select.append(item);
      });
      select.value = '';
      wrap.hidden = catalog.length === 0;
      if (catalog.length === 0) reason('宿主没有返回可用模型清单，本次使用宿主默认模型。');
    } catch (error) {
      catalog = null;
      wrap.hidden = true;
      reason('模型清单不可用（' + (error?.code ?? error?.message ?? error) + '），本次使用宿主默认模型。');
    }
  }

  // ------------------------------------------------------------------ flow

  function close() {
    overlay.hidden = true;
    overlay.querySelector('.ask-panel')?.classList.remove('is-running');
    $('ask-reason').hidden = true;
    $('ask-reason').textContent = '';
    $('ask-reply').hidden = true;
    $('ask-reply').textContent = '';
    $('ask-reply-empty').hidden = true;
    $('ask-fallback').hidden = true;
    $('ask-manual').value = '';
    $('ask-tabs').hidden = true;
    $('ask-model').value = '';
    resetTrace();
  }

  /**
   * Open the dialog for a host / session.
   * @param {{ hostId?: string, sessionId?: string, error?: {code?:string,message?:string}, question?: string }} target
   */
  async function open(target = {}) {
    $('ask-text').value = '正在组装上下文…';
    $('ask-send').disabled = true;
    $('ask-meta').textContent = '';
    $('ask-reason').hidden = true;
    $('ask-reply').hidden = true;
    $('ask-reply-empty').hidden = true;
    $('ask-fallback').hidden = true;
    $('ask-tabs').hidden = true;
    resetTrace();
    show('loading');

    let result;
    try {
      result = await api.askContext({
        hostId: target.hostId,
        sessionId: target.sessionId,
        rdp: target.rdp,
        error: target.error,
        question: target.question ?? '',
      });
    } catch (error) {
      close();
      toast('无法组装求助上下文：' + (error?.message ?? error));
      return;
    }

    lastRequest = { ...target, text: result.text };
    $('ask-text').value = result.text;
    $('ask-meta').textContent =
      '上下文 ' + result.meta.units + ' 字符 / ' + result.meta.bytes + ' 字节' +
      (result.meta.lines ? '，终端尾行 ' + result.meta.lines + ' 行' : '') +
      '（已脱敏）';
    $('ask-send').disabled = false;
    show('ready');
    void loadModels();
    $('ask-text').focus();
    $('ask-text').setSelectionRange($('ask-text').value.length, $('ask-text').value.length);
  }

  /** Step 3/4 of the fallback chain. */
  function copyText(text) {
    $('ask-manual').value = text;
    $('ask-fallback').hidden = false;
    const area = $('ask-manual');
    area.focus();
    area.select();
    let ok = false;
    try {
      // M0-E2: the page may only write the clipboard through execCommand.
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    if (ok) {
      reason(REASON.COMPOSER_UNAVAILABLE + '已复制到剪贴板，粘贴到对话里发送即可。', { append: true });
      return true;
    }
    reason(REASON.COPY_FAILED, { append: true });
    return false;
  }

  async function send() {
    const text = $('ask-text').value.trim();
    if (!text) {
      reason('内容为空，未发送。');
      return;
    }
    const host = window.miniapp;
    const agent = host?.agent;
    resetTrace();
    overlay.querySelector('.ask-panel')?.classList.add('is-running');
    $('ask-tabs').hidden = false;
    setTab('reply');
    showReply('');
    $('ask-reply-empty').textContent = '等待 Agent 回复…';
    $('ask-reply-empty').hidden = false;
    const model = selectedModel();
    show('sending');

    // ---- 1) agent.run
    if (agent && typeof agent.run === 'function') {
      try {
        let streamed = '';
        const runPromise = agent.run(
          model ? { text, model } : { text },
          {
            onEvent: (event) => {
              handleEvent(event);
              // Host 3.1.x event names: text.delta carries the next chunk,
              // message.committed a whole assistant message. 'agent.reply' is
              // not an event type at all.
              if (event?.type === 'text.delta' && event.text) {
                streamed += event.text;
                showReply(streamed);
              } else if (event?.type === 'message.committed' && event.text) {
                streamed = event.text;
                showReply(streamed);
              }
            },
          },
        );
        // A real Agent turn takes far longer than a request round-trip, so the
        // only thing to guard here is the button staying disabled forever. Do
        // NOT abandon the run on a short timer: that used to turn a working
        // slow turn into "授权超时" plus a pointless fallback chain.
        let settled = false;
        void runPromise.finally(() => { settled = true; });
        const watchdog = setTimeout(() => {
          if (!settled) {
            reason('Agent 仍在处理，可点「运行过程」看它进行到哪一步。');
            show('ready');
          }
        }, 240000);
        const result = await runPromise;
        clearTimeout(watchdog);
        // Run result field is text (not lastAssistantText, which only exists on
        // a session detail). status:error is a failed turn, not a rejection.
        const reply = (typeof result?.text === 'string' && result.text) || streamed;
        if (reply) {
          showReply(reply);
          reason(result?.status === 'error' ? 'Agent 回合失败：' + (result?.error?.code || '') + ' ' + (result?.error?.message || '') : '已发送给 Agent，回复见上方。');
          show('ready');
          return;
        }
        if (result?.status === 'error') {
          reason('Agent 回合失败：' + (result?.error?.code || '') + ' ' + (result?.error?.message || ''));
          show('ready');
          return;
        }
        if (result?.status === 'aborted') {
          reason('Agent 回合已中止（宿主侧停止），可在「运行过程」查看结束状态。');
          show('ready');
          return;
        }
        if (result?.pendingQuestion) {
          reason('Agent 需要你先回答问题（可在宿主侧栏查看），本次未取得回复。');
          show('ready');
          return;
        }
        reason('Agent 没有返回内容，已改为填入输入框。');
      } catch (error) {
        // Fall through to the composer with the reason on screen.
        reason(humanReason(error));
      }
    } else {
      reason(REASON.RUNTIME_UNAVAILABLE);
    }

    // ---- 2) composer
    const composer = host?.host?.composer;
    if (composer && typeof composer.append === 'function') {
      try {
        // The composer bridge can also wait on a host-side approval that nobody
        // answers, which used to stall the whole fallback chain on "发送中…"
        // forever. Cap it so the local copy fallback is always reachable.
        await Promise.race([
          composer.append(text),
          new Promise((_, reject) =>
            setTimeout(() => {
              const error = new Error('composer timeout');
              error.code = 'STEP_TIMEOUT';
              reject(error);
            }, 8000),
          ),
        ]);
        reason('已填入输入框，请确认后自己发送。', { append: true });
        show('ready');
        return;
      } catch (error) {
        reason('填入输入框失败：' + (error?.message ?? error), { append: true });
      }
    }

    // ---- 3/4) clipboard, then manual copy
    copyText(text);
    show('ready');
  }

  overlay.querySelector('#ask-cancel')?.addEventListener('click', close);
  overlay.querySelector('#ask-send')?.addEventListener('click', () => {
    void send();
  });
  overlay.querySelector('#ask-copy')?.addEventListener('click', () => {
    copyText($('ask-text').value);
  });
  overlay.querySelector('#ask-tab-reply')?.addEventListener('click', () => setTab('reply'));
  overlay.querySelector('#ask-tab-trace')?.addEventListener('click', () => setTab('trace'));
  overlay.querySelector('#ask-model')?.addEventListener('change', () => {
    const option = catalog?.[Number($('ask-model').value)];
    if (option) reason('本次将用模型：' + (option.displayName || option.modelId) + '（新建会话时生效）');
    else $('ask-reason').hidden = true;
  });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });

  return { open, close, get lastRequest() { return lastRequest; } };
}
