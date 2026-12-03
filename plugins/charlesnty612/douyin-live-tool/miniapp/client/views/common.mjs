// views/common.mjs：列表渲染与筛选（从 app.js 纯拆出）
  function renderList(id, items, fmt) {
    const el = $(id); if (!el) return;
    el.innerHTML = '';
    for (const it of (items || [])) { const li = document.createElement('li'); li.textContent = fmt(it); el.appendChild(li); }
    refreshCount(id);
  }
  // 列表计数与筛选：只做隐藏与计数，绝不改动已渲染的文本（回执原文一字不改）
  function refreshCount(listId) {
    const map = LIST_FILTERS[listId]; if (!map) return;
    const ul = $(listId), input = $(map.filter), out = $(map.count), empty = $(map.empty);
    if (!ul) return;
    const q = String((input && input.value) || '').trim().toLowerCase();
    let total = 0, shown = 0;
    for (const li of ul.children) {
      total++;
      const hit = !q || (li.textContent || '').toLowerCase().includes(q);
      li.hidden = !hit;
      if (hit) shown++;
    }
    // 空态是列表之外的独立节点：不进列表，就不会被当成一条数据，也不会进 AI 作废计数
    if (empty) empty.hidden = total > 0;
    if (out) out.textContent = total ? (q ? '筛选 ' + shown + ' / ' + total : '共 ' + total + ' 条') : '无内容';
  }
  function wireFilters() {
    for (const [listId, map] of Object.entries(LIST_FILTERS)) {
      const input = $(map.filter);
      if (input) input.addEventListener('input', () => refreshCount(listId));
      refreshCount(listId);
    }
  }
