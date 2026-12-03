// views/ai.mjs：AI 自动回复（从 app.js 纯拆出）
  // ---- ⑥ AI 自动回复 ----
  // Host 契约：model 必须是选择项对象 { providerId, modelId }，不接受字符串
  // （miniapp-creator references/client-api.md：construct { providerId, modelId }）
  let aiModelCatalog = [];
  function modelLabel(sel) {
    if (!sel || !sel.providerId || !sel.modelId) return 'Host 默认';
    const hit = aiModelCatalog.find(m => m.providerId === sel.providerId && m.modelId === sel.modelId);
    return (hit && (hit.displayName || hit.modelId)) || (sel.providerId + '/' + sel.modelId);
  }
  // 模型选项值用「providerId::modelId」这类稳定键，而不是数组下标：
  // 下标依赖「本次页面是否点过读取模型」，重开页面后下标必错，保存时会静默清空已选模型。
  const modelKey = (m) => (m && m.providerId && m.modelId ? m.providerId + '::' + m.modelId : '');
  function selectedModel() {
    const v = String($('ai-model').value || '');
    const idx = v.indexOf('::');
    if (idx <= 0) return null;
    return { providerId: v.slice(0, idx), modelId: v.slice(idx + 2) };
  }
  // 保证「服务端已保存的模型」始终有一个可选项：即使本次没点过「读取可用模型」
  function ensureModelOption(model, { apply = true } = {}) {
    const sel = $('ai-model');
    if (!sel) return;
    const want = modelKey(model);
    // 服务端回到 Host 默认（model=null）：apply 时必须把选择框清空，否则无法切回。
    if (!want) { if (apply && [...sel.options].some(o => o.value === '')) sel.value = ''; return; }
    const keys = [...sel.options].map((o) => o.value);
    if (!keys.includes(want)) {
      const opt = document.createElement('option');
      opt.value = want;
      opt.textContent = modelLabel(model) + '（已保存）';
      sel.appendChild(opt);
    }
    if (apply) sel.value = want;
  }
  function aiConfig() {
    return {
      autoSend: $('ai-auto').checked,
      perMinute: Number($('ai-rate').value) || 6,
      prompt: $('ai-prompt').value.trim(),
      triggerKeywords: $('ai-trigger').value.split(',').map(s => s.trim()).filter(Boolean),
      excludeKeywords: $('ai-exclude').value.split(',').map(s => s.trim()).filter(Boolean),
      keywordReply: collectKeywordReply(),
      model: selectedModel(),
    };
  }
  $('btn-ai-save').onclick = async () => {
    setError('ai-error', ''); setStatus('ai-status', '保存中…');
    const d = await api('/api/ai/config', { config: aiConfig() });
    if (!d.ok) { setError('ai-error', d.error); setStatus('ai-status', ''); return; }
    clearDirty('ai');
    setStatus('ai-status', '配置已保存');
    renderAI(d.data);
  };
  $('btn-ai-start').onclick = async () => {
    // 缺身份的错误写 AI 自己的面板，不能跑到中控台授权告警框（P2-16）。
    const identity = activeIdentity;
    if (!identity) { setError('ai-error', '请先完成授权并连接中控台，再启用 AI 回复'); return; }
    setError('ai-error', ''); setStatus('ai-status', '启动中…');
    // AI 绑定到明确的中控台：只处理该身份+账号的评论
    const d = await api('/api/ai/start', { identity, accountId: accountId() });
    if (!d.ok) { setError('ai-error', d.error); setStatus('ai-status', ''); return; }
    renderAI(d.data);
    setStatus('ai-status', `AI 回复已启动（${identityLabel(identity)}）`, 'ok');
  };
  $('btn-ai-stop').onclick = async () => {
    setError('ai-error', '');
    const d = await api('/api/ai/stop', {});
    if (!d.ok) { setError('ai-error', d.error); return; }
    renderAI(d.data);
    setStatus('ai-status', 'AI 回复已停止（在途生成不会继续发送）');
  };
  $('btn-ai-models').onclick = async () => {
    setError('ai-error', ''); setStatus('ai-status', '读取模型目录…');
    const d = await api('/api/ai/models');
    if (!d.ok) { setError('ai-error', d.error); setStatus('ai-status', ''); return; }
    aiModelCatalog = Array.isArray(d.data.models) ? d.data.models : [];
    const sel = $('ai-model');
    const keep = sel.value;
    sel.innerHTML = '<option value="">Host 默认</option>';
    const seen = new Map();
    aiModelCatalog.forEach((m) => {
      const label = m.displayName || m.modelId || m.providerId;
      const n = (seen.get(label) || 0) + 1; seen.set(label, n);
      const opt = document.createElement('option');
      opt.value = modelKey(m);
      opt.textContent = n > 1 ? label + ' · ' + m.providerId : label;
      sel.appendChild(opt);
    });
    // 保持当前选择（用户可能正在编辑），没有则交给 renderAI 回填已保存模型
    const keys = [...sel.options].map((o) => o.value);
    if (keep && keys.includes(keep)) sel.value = keep;
    setStatus('ai-status', `已读取 ${aiModelCatalog.length} 个模型（默认 ${modelLabel(d.data.default)}）`);
  };
  // 切换身份作废待确认回复：文案与列表清空各自独立，便于页面直接核对
  // （与 window.shelfEventText 同一用意：纯映射/纯 DOM 操作，不依赖真实账号）
  function aiDiscardNotice(count) {
    const n = Number(count) || 0;
    if (n <= 0) return '';
    return `切换身份：已作废 ${n} 条待确认回复`;
  }
  function clearAiPending() {
    const ul = $('ai-pending');
    if (!ul) return 0;
    // 只数真实候选：任何空态/占位行都不算一条待确认回复，否则会报「已作废 1 条」的假消息
    const n = [...ul.children].filter(li => li.dataset.empty !== '1').length;
    ul.innerHTML = '';
    refreshCount('ai-pending');
    return n;
  }
  window.aiDiscardNotice = aiDiscardNotice;
  window.clearAiPending = clearAiPending;

  // ---- 关键词固定话术 ----
  // 规则只有一份：服务端 lib/keyword-reply.mjs（上限 / 空值 / 归一化 / 首个命中）。
  // 页面只负责增删改与启停：上限数值从快照 keywordLimits 读，不在这里写第二份规则，
  // 提交时原样上传，合规与否一律以服务端返回的提示为准。
  let keywordLimits = null;
  const keywordField = (row, name) => row.querySelector('[data-kw="' + name + '"]');
  function collectKeywordReply() {
    const ul = $('ai-keyword-list');
    if (!ul) return [];
    return [...ul.children].map((li) => {
      const on = keywordField(li, 'enabled');
      return {
        keyword: keywordField(li, 'keyword')?.value || '',
        text: keywordField(li, 'text')?.value || '',
        enabled: !on || on.checked,
      };
    });
  }
  function syncKeywordUi() {
    const ul = $('ai-keyword-list');
    if (!ul) return;
    const n = ul.children.length;
    const max = keywordLimits && Number.isFinite(keywordLimits.maxItems) ? keywordLimits.maxItems : 0;
    // 没拿到上限就不拦：宁可让服务端在保存时报错，也不在页面里猜一个数值当规则
    const add = $('btn-ai-keyword-add');
    if (add) add.disabled = max > 0 && n >= max;
    const count = $('ai-keyword-count');
    if (count) count.textContent = max > 0 ? n + '/' + max : String(n);
    const empty = $('ai-keyword-empty');
    if (empty) empty.hidden = n > 0;
  }
  function addKeywordRow(item) {
    const ul = $('ai-keyword-list');
    if (!ul) return;
    const v = item || {};
    const li = document.createElement('li');
    const wrap = document.createElement('label');
    wrap.className = 'check';
    const on = document.createElement('input');
    on.type = 'checkbox'; on.setAttribute('data-kw', 'enabled'); on.checked = v.enabled !== false;
    wrap.appendChild(on);
    wrap.appendChild(document.createTextNode('启用'));
    const kw = document.createElement('input');
    kw.setAttribute('data-kw', 'keyword'); kw.placeholder = '关键词'; kw.setAttribute('aria-label', '关键词');
    kw.value = typeof v.keyword === 'string' ? v.keyword : '';
    const tx = document.createElement('input');
    tx.setAttribute('data-kw', 'text'); tx.placeholder = '命中后发送的文本'; tx.setAttribute('aria-label', '命中后发送的文本');
    tx.value = typeof v.text === 'string' ? v.text : '';
    const del = document.createElement('button');
    del.className = 'btn-ghost'; del.setAttribute('data-kw', 'remove'); del.textContent = '删除';
    for (const el of [on, kw, tx]) el.addEventListener('input', () => window.markFormDirty('ai'));
    on.addEventListener('change', () => window.markFormDirty('ai'));
    del.onclick = () => { li.remove(); window.markFormDirty('ai'); syncKeywordUi(); };
    li.appendChild(wrap); li.appendChild(kw); li.appendChild(tx); li.appendChild(del);
    ul.appendChild(li);
  }
  function renderKeywordReply(items) {
    const ul = $('ai-keyword-list');
    if (!ul) return;
    ul.innerHTML = '';
    for (const it of Array.isArray(items) ? items : []) addKeywordRow(it);
    syncKeywordUi();
  }
  const kwAddBtn = $('btn-ai-keyword-add');
  if (kwAddBtn) kwAddBtn.onclick = () => {
    // 加一行空行也算编辑：SSE 回填不得把用户正在加的行冲掉
    window.markFormDirty('ai');
    addKeywordRow({ enabled: true });
    syncKeywordUi();
  };

  function renderAI(snap) {
    if (!snap) return;
    // 上限是服务端下发的数值，只在页面上用来禁用「添加」与显示计数
    if (snap.keywordLimits) keywordLimits = snap.keywordLimits;
    // 表单回填：未编辑时跟随服务端快照；正在编辑时只补「已保存模型」这一个选项，
    // 绝不覆盖用户已输入/已勾选的内容（P1-03 / P1-18）。
    if (!FORM_DIRTY.ai) {
      $('ai-auto').checked = snap.autoSend === true;
      const rate = Number(snap.perMinute);
      $('ai-rate').value = Number.isFinite(rate) && rate > 0 ? rate : 6;
      $('ai-prompt').value = typeof snap.prompt === 'string' ? snap.prompt : '';
      $('ai-trigger').value = Array.isArray(snap.triggerKeywords) ? snap.triggerKeywords.join(',') : '';
      $('ai-exclude').value = Array.isArray(snap.excludeKeywords) ? snap.excludeKeywords.join(',') : '';
      renderKeywordReply(snap.keywordReply);
      ensureModelOption(snap.model || null, { apply: true });
    } else {
      ensureModelOption(snap.model || null, { apply: false });
      syncKeywordUi();
    }
    const bind = snap.bind || null;
    const bindEl = $('ai-bind-state');
    if (bindEl) bindEl.textContent = bind
      ? `AI 绑定中控台：${identityLabel(bind.identity)} / ${bind.accountId}${snap.enabled ? '' : '（已停止）'}`
      : 'AI 未绑定中控台：请先完成授权与连接，再点上面的「开始自动回复」';
    $('ai-model-state').textContent = '当前生效模型：' + modelLabel(snap.model);
    const st = snap.stats || {};
    // 「待确认」必须是当前列表长度（st.pendingConfirm 只增不减，会出现「待确认 12」但列表 2 条），
    // 累计值单独标注，避免用户以为丢了候选。
    const pendingNow = Array.isArray(snap.pending) ? snap.pending.length : 0;
    $('ai-stats').textContent = `生成 ${st.generated||0} · 已发 ${st.sent||0} · 失败 ${st.failed||0} · 跳过 ${st.skipped||0} · 待确认 ${pendingNow}（累计 ${st.pendingConfirm||0}）`;
    const ul = $('ai-pending'); ul.innerHTML = '';
    for (const p of (snap.pending || [])) {
      const li = document.createElement('li');
      // 候选回复标明来源中控台：确认时只会回到这一路，不跟随当前选择
      // 候选必须标明来源「身份/账号」：同一身份多店铺时，用户要能确认「发送」会落到哪一路
      const origin = p.bind ? identityLabel(p.bind.identity) + '/' + (p.bind.accountId || '未知账号') + ' · ' : '';
      li.textContent = `${p.unconfirmed ? '［待核查］' : ''}${origin}${p.nick || '观众'}：${p.comment} → ${p.reply} `;
      const noBtn = document.createElement('button'); noBtn.textContent = '忽略';
      noBtn.onclick = async () => {
        // 请求期间禁用，杜绝重复忽略；返回后刷新列表（含服务端最终状态）。
        noBtn.disabled = true;
        try { await api('/api/ai/reject', { id: p.id }); } finally { refreshStateSoon(); }
      };
      if (p.unconfirmed) {
        // 未确认的候选绝不允许再点「发送」：再发一次可能重复对外发言，只提示去中控台核查
        const hint = document.createElement('span');
        hint.className = 'tag warn';
        hint.textContent = p.message || '发送结果未确认：请到中控台核查';
        li.appendChild(hint); li.appendChild(document.createTextNode(' '));
        li.appendChild(noBtn);
      } else {
        const okBtn = document.createElement('button'); okBtn.textContent = '发送'; okBtn.className = 'primary';
        // AI 已停止时候选不可点：点了只会被服务端拒绝，界面先说清楚
        okBtn.disabled = !snap.enabled;
        if (!snap.enabled) okBtn.title = 'AI 回复已停止：重新启用后才能发送候选';
        okBtn.onclick = async () => {
          // 待确认发送不可逆：点击后立即禁用两个按钮，返回后按服务端状态重绘。
          okBtn.disabled = true; noBtn.disabled = true;
          const d = await api('/api/ai/confirm', { id: p.id });
          refreshStateSoon();
          if (!d.ok) {
            if (d.code === 'SEND_UNCONFIRMED' || /未确认/.test(d.error || '')) {
              setError('ai-error', '待人工核查：' + d.error);
              setStatus('ai-status', '发送结果未确认，请到中控台核对', 'warn');
              return;
            }
            setError('ai-error', d.error);
            return;
          }
          setStatus('ai-status', '已发送候选回复', 'ok');
        };
        li.appendChild(okBtn); li.appendChild(document.createTextNode(' '));
        li.appendChild(noBtn);
      }
      ul.appendChild(li);
    }
    refreshCount('ai-pending');
  }

  // ---- SSE：真实状态推送 ----
  // AI 候选变化服务端只发事件不带快照：关键阶段主动拉取快照刷新列表（防抖），
  // 否则关闭自动发送后新候选不显示、确认后不重绘为待核查/禁用态。
