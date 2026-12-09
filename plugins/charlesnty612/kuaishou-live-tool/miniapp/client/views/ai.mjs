// views/ai.mjs：AI 自动回复（使用 MiniMax Code Host 内置订阅模型，无需外部 API Key）
const aiUi = {
  catalog: [],
  dirty: false,
  refreshTimer: null,
};

function aiModelKey(m) {
  return m && m.providerId && m.modelId ? m.providerId + '::' + m.modelId : '';
}

function aiModelLabel(sel) {
  if (!sel || !sel.providerId || !sel.modelId) return 'Host 默认';
  const hit = aiUi.catalog.find((m) => m.providerId === sel.providerId && m.modelId === sel.modelId);
  return (hit && (hit.displayName || hit.modelId)) || (sel.providerId + '/' + sel.modelId);
}

function aiSelectedModel() {
  const sel = $('ai-model');
  const v = String((sel && sel.value) || '');
  const idx = v.indexOf('::');
  if (idx <= 0) return null;
  const next = { providerId: v.slice(0, idx), modelId: v.slice(idx + 2) };
  // 下拉只编码 providerId::modelId，但 Host 的 model 选择还带 variant / thinking.effort
  // （variant:'' 表示明确关闭思考，不能当未指定丢弃）。保存时必须把当前生效档位一起带上，
  // 否则点一次「保存配置」就会静默把思考档位清掉。
  const cur = (state && state.data && state.data.ai && state.data.ai.model) || null;
  if (cur && cur.providerId === next.providerId && cur.modelId === next.modelId) {
    if (typeof cur.variant === 'string') next.variant = cur.variant;
    if (cur.thinking && typeof cur.thinking.effort === 'string') next.thinking = { effort: cur.thinking.effort };
  }
  return next;
}

function ensureAiModelOption(model, { apply = true } = {}) {
  const sel = $('ai-model');
  if (!sel) return;
  const want = aiModelKey(model);
  if (!want) {
    if (apply && [...sel.options].some((o) => o.value === '')) sel.value = '';
    return;
  }
  const keys = [...sel.options].map((o) => o.value);
  if (!keys.includes(want)) {
    const opt = document.createElement('option');
    opt.value = want;
    opt.textContent = aiModelLabel(model) + '（已保存）';
    sel.appendChild(opt);
  }
  if (apply) sel.value = want;
}

function collectAiConfig() {
  return {
    autoSend: Boolean($('ai-auto') && $('ai-auto').checked),
    perMinute: Number($('ai-rate') && $('ai-rate').value) || 6,
    prompt: String(($('ai-prompt') && $('ai-prompt').value) || '').trim(),
    triggerKeywords: String(($('ai-trigger') && $('ai-trigger').value) || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    excludeKeywords: String(($('ai-exclude') && $('ai-exclude').value) || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    model: aiSelectedModel(),
  };
}

function setAiNote(text, bad = false) {
  const el = $('ai-note');
  if (!el) return;
  if (!text) { el.textContent = ''; el.classList.add('hidden'); el.classList.remove('note-bad'); return; }
  el.textContent = text;
  el.classList.remove('hidden');
  el.classList.toggle('note-bad', Boolean(bad));
}

function accountDisplayLabel(data, accountId) {
  const list = (data && data.accounts) || [];
  const hit = list.find((a) => String(a.id) === String(accountId));
  return hit ? (hit.nickname || hit.label || hit.id) : String(accountId || '未知账号');
}

function refreshAiSoon() {
  if (aiUi.refreshTimer) clearTimeout(aiUi.refreshTimer);
  aiUi.refreshTimer = setTimeout(() => {
    aiUi.refreshTimer = null;
    void api('/api/ai').then((snap) => {
      if (state.data) state.data.ai = snap;
      renderAI(state.data || { ai: snap });
    }).catch(() => {});
  }, 150);
}

function renderAI(data) {
  const snap = data && data.ai;
  if (!snap || !$('ai-state')) return;
  const pill = $('ai-state');
  pill.textContent = snap.running ? '运行中' : '未启用';
  pill.className = 'pill ' + (snap.running ? 'pill-ok' : 'pill-wait');

  if (!aiUi.dirty) {
    if ($('ai-auto')) $('ai-auto').checked = snap.autoSend === true;
    const rate = Number(snap.perMinute);
    if ($('ai-rate')) $('ai-rate').value = Number.isFinite(rate) && rate > 0 ? rate : 6;
    if ($('ai-prompt')) $('ai-prompt').value = typeof snap.prompt === 'string' ? snap.prompt : '';
    if ($('ai-trigger')) $('ai-trigger').value = Array.isArray(snap.triggerKeywords) ? snap.triggerKeywords.join(',') : '';
    if ($('ai-exclude')) $('ai-exclude').value = Array.isArray(snap.excludeKeywords) ? snap.excludeKeywords.join(',') : '';
    ensureAiModelOption(snap.model || null, { apply: true });
  } else {
    ensureAiModelOption(snap.model || null, { apply: false });
  }

  const bindEl = $('ai-bind-state');
  if (bindEl) {
    bindEl.textContent = snap.bind && snap.bind.accountId
      ? '绑定账号：' + accountDisplayLabel(data, snap.bind.accountId) + (snap.running ? '' : '（已停止）')
      : '未绑定账号：先选择账号并开启弹幕监听（或探测直播间），再点「开启 AI 回复」';
  }
  if ($('ai-model-state')) $('ai-model-state').textContent = '当前生效模型：' + aiModelLabel(snap.model);
  // 失败原因（权限被拒 / 超时 / 回合未完成）要让人看见：只在非编辑态覆盖提示，
  // 免得冲掉用户刚点保存时留下的反馈。
  if (snap.lastError && !aiUi.dirty) setAiNote(snap.lastError.message, true);

  const st = snap.stats || {};
  const list = Array.isArray(snap.pending) ? snap.pending : [];
  if ($('ai-stats')) {
    $('ai-stats').textContent = '生成 ' + (st.generated || 0)
      + ' · 已发 ' + (st.sent || 0)
      + ' · 失败 ' + (st.failed || 0)
      + ' · 跳过 ' + (st.skipped || 0)
      + ' · 待确认 ' + list.length + '（累计 ' + (st.pendingConfirm || 0) + '）';
  }

  const ul = $('ai-pending');
  if (!ul) return;
  ul.innerHTML = '';
  if (!list.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = '暂无待确认候选。关闭「自动发送」时，AI 生成的回复会出现在这里等待确认。';
    ul.appendChild(empty);
    return;
  }
  for (const p of list) {
    const li = document.createElement('li');
    li.className = 'ai-pending-item';
    const text = document.createElement('div');
    text.className = 'ai-pending-text';
    const origin = p.bind && p.bind.accountId ? accountDisplayLabel(data, p.bind.accountId) + ' · ' : '';
    text.textContent = (p.unconfirmed ? '［待核查］' : '') + origin + (p.nick || '观众') + '：' + p.comment + ' → ' + p.reply;
    li.appendChild(text);

    const ops = document.createElement('div');
    ops.className = 'row gap';
    const noBtn = document.createElement('button');
    noBtn.type = 'button';
    noBtn.className = 'btn ghost';
    noBtn.textContent = '忽略';
    noBtn.addEventListener('click', async () => {
      noBtn.disabled = true;
      try { await api('/api/ai/reject', { method: 'POST', body: { id: p.id } }); }
      catch (e) { toast(e.message, 'bad'); }
      finally { refreshAiSoon(); }
    });

    if (p.unconfirmed) {
      const hint = document.createElement('span');
      hint.className = 'tag tag-warn';
      hint.textContent = p.message || '发送结果未确认：请到直播间核查';
      ops.appendChild(hint);
      ops.appendChild(noBtn);
    } else {
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'btn primary';
      okBtn.textContent = '发送';
      okBtn.disabled = !snap.running;
      if (!snap.running) okBtn.title = 'AI 回复已停止：重新启用后才能发送候选';
      okBtn.addEventListener('click', async () => {
        okBtn.disabled = true;
        noBtn.disabled = true;
        try {
          await api('/api/ai/confirm', { method: 'POST', body: { id: p.id } });
          setAiNote('');
          toast('已发送 AI 候选回复', 'ok');
        } catch (e) {
          if (e.code === 'SEND_UNCONFIRMED' || /未确认/.test(e.message || '')) {
            setAiNote('待人工核查：' + e.message, true);
            toast('发送结果未确认，请到直播间核对', 'bad');
          } else {
            setAiNote(e.message, true);
            toast(e.message, 'bad');
          }
        } finally {
          refreshAiSoon();
        }
      });
      ops.appendChild(okBtn);
      ops.appendChild(noBtn);
    }
    li.appendChild(ops);
    ul.appendChild(li);
  }
}

function bindAI() {
  for (const id of ['ai-auto', 'ai-rate', 'ai-prompt', 'ai-trigger', 'ai-exclude', 'ai-model']) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener('input', () => { aiUi.dirty = true; });
    el.addEventListener('change', () => { aiUi.dirty = true; });
  }
  $('btn-ai-save')?.addEventListener('click', async () => {
    setAiNote('');
    await withButtonsDisabled(['btn-ai-save'], async () => {
      try {
        const snap = await api('/api/ai/config', { method: 'POST', body: { config: collectAiConfig() } });
        aiUi.dirty = false;
        if (state.data) state.data.ai = snap;
        renderAI(state.data || { ai: snap });
        toast('AI 回复配置已保存', 'ok');
      } catch (e) { setAiNote(e.message, true); toast(e.message, 'bad'); }
    });
  });
  $('btn-ai-start')?.addEventListener('click', async () => {
    setAiNote('');
    const accountId = followAccount();
    if (!accountId) { setAiNote('请先选择账号并完成授权', true); return; }
    await withButtonsDisabled(['btn-ai-start'], async () => {
      try {
        const snap = await api('/api/ai/start', { method: 'POST', body: { accountId } });
        if (state.data) state.data.ai = snap;
        renderAI(state.data || { ai: snap });
        toast('AI 自动回复已开启', 'ok');
      } catch (e) { setAiNote(e.message, true); toast(e.message, 'bad'); }
    });
  });
  $('btn-ai-stop')?.addEventListener('click', async () => {
    setAiNote('');
    await withButtonsDisabled(['btn-ai-stop'], async () => {
      try {
        const snap = await api('/api/ai/stop', { method: 'POST', body: {} });
        if (state.data) state.data.ai = snap;
        renderAI(state.data || { ai: snap });
        toast('AI 自动回复已停止', 'ok');
      } catch (e) { setAiNote(e.message, true); toast(e.message, 'bad'); }
    });
  });
  $('btn-ai-models')?.addEventListener('click', async () => {
    setAiNote('');
    await withButtonsDisabled(['btn-ai-models'], async () => {
      try {
        const d = await api('/api/ai/models');
        aiUi.catalog = Array.isArray(d && d.models) ? d.models : [];
        const sel = $('ai-model');
        const keep = sel ? sel.value : '';
        if (sel) {
          sel.innerHTML = '<option value="">Host 默认</option>';
          const seen = new Map();
          for (const m of aiUi.catalog) {
            const label = m.displayName || m.modelId || m.providerId;
            const n = (seen.get(label) || 0) + 1;
            seen.set(label, n);
            const opt = document.createElement('option');
            opt.value = aiModelKey(m);
            opt.textContent = n > 1 ? label + ' · ' + m.providerId : label;
            sel.appendChild(opt);
          }
          const keys = [...sel.options].map((o) => o.value);
          if (keep && keys.includes(keep)) sel.value = keep;
        }
        toast('已读取 ' + aiUi.catalog.length + ' 个可用模型（默认 ' + aiModelLabel(d && d.default) + '）', 'ok');
      } catch (e) { setAiNote(e.message, true); toast(e.message, 'bad'); }
    });
  });
}
