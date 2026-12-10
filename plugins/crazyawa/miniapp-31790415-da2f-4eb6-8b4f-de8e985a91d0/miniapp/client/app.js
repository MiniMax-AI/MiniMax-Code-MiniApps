(() => {
  'use strict';

  const SAMPLE_TEXT = [
    '① 匿名内部类是什么',
    '② String 是引用数据类型吗',
    '③ 接口是继承还是依赖接口',
    '④ 这种向上转型的对象，方法是用谁的'
  ].join('\n');

  const VIEW_KEY = 'java-review-board:view';

  const dom = {
    sourceText: document.getElementById('sourceText'),
    reviewTarget: document.getElementById('reviewTarget'),
    locateBtn: document.getElementById('locateBtn'),
    previewBtn: document.getElementById('previewBtn'),
    importBtn: document.getElementById('importBtn'),
    replaceBtn: document.getElementById('replaceBtn'),
    parsePreview: document.getElementById('parsePreview'),
    importStatus: document.getElementById('importStatus'),
    statTotal: document.getElementById('statTotal'),
    statMastered: document.getElementById('statMastered'),
    statReview: document.getElementById('statReview'),
    searchInput: document.getElementById('searchInput'),
    itemList: document.getElementById('itemList'),
    emptyState: document.getElementById('emptyState'),
    sampleBtn: document.getElementById('sampleBtn'),
    themeToggle: document.getElementById('themeToggle'),
    startReviewBtn: document.getElementById('startReviewBtn'),
    appError: document.getElementById('appError'),
    reviewOverlay: document.getElementById('reviewOverlay'),
    reviewBody: document.getElementById('reviewBody'),
    reviewProgress: document.getElementById('reviewProgress'),
    reviewClose: document.getElementById('reviewClose'),
    reviewToggle: document.getElementById('reviewToggle'),
    reviewMastered: document.getElementById('reviewMastered'),
    reviewNeedReview: document.getElementById('reviewNeedReview'),
    reviewPrev: document.getElementById('reviewPrev'),
    reviewNext: document.getElementById('reviewNext'),
  };

  const view = {
    items: [],
    stats: { total: 0, mastered: 0, review: 0, unmarked: 0 },
    warning: '',
    filter: 'all',
    search: '',
    expanded: new Set(),
    editing: new Set(),
    busy: new Set(),
    questionnaires: new Map(),
    targetId: null,
    theme: 'system',
    review: null,
  };

  const STATUS_LABELS = { unmarked: '未标记', mastered: '已掌握', review: '需复习' };
  const SOURCE_LABELS = { kb: '内置讲解库', agent: '本机 Agent 生成', manual: '手动编辑', none: '暂无讲解' };

  function statusLabel(status) {
    return STATUS_LABELS[status] || STATUS_LABELS.unmarked;
  }

  function statusPillClass(status) {
    if (status === 'mastered') return 'pill--success';
    if (status === 'review') return 'pill--warning';
    return 'pill--muted';
  }

  function setStatus(message) {
    dom.importStatus.textContent = message || '';
  }

  function setError(message) {
    if (!message) {
      dom.appError.hidden = true;
      dom.appError.textContent = '';
      return;
    }
    dom.appError.hidden = false;
    dom.appError.textContent = message;
  }

  async function api(path, options) {
    const opts = options || {};
    const response = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }
    if (!response.ok) {
      const message = payload && payload.error && payload.error.message
        ? payload.error.message
        : '请求失败（' + response.status + '）';
      throw new Error(message);
    }
    return payload || {};
  }

  function applyState(state) {
    if (!state) return;
    view.items = state.items || [];
    view.stats = state.stats || view.stats;
    view.warning = state.warning || '';
    renderStats();
    renderList();
  }

  async function loadState() {
    try {
      const state = await api('/api/state');
      applyState(state);
      if (state.warning) setError(state.warning);
    } catch (error) {
      setError('读取本地学习记录失败：' + error.message);
    }
  }

  function renderStats() {
    dom.statTotal.textContent = String(view.stats.total || 0);
    dom.statMastered.textContent = String(view.stats.mastered || 0);
    dom.statReview.textContent = String(view.stats.review || 0);
  }

  function visibleItems() {
    const keyword = view.search.trim().toLowerCase();
    return view.items.filter((item) => {
      if (view.filter !== 'all' && item.status !== view.filter) return false;
      if (!keyword) return true;
      return (item.title + ' ' + item.body).toLowerCase().includes(keyword);
    });
  }

  function renderRichText(container, text) {
    const parts = String(text || '').split(/```[a-zA-Z0-9]*\n?/);
    parts.forEach((part, index) => {
      if (index % 2 === 1) {
        const pre = document.createElement('pre');
        pre.className = 'code-block';
        const code = document.createElement('code');
        code.textContent = part.replace(/\n?```\s*$/, '');
        pre.appendChild(code);
        container.appendChild(pre);
        return;
      }
      const trimmed = part.trim();
      if (!trimmed) return;
      const paragraph = document.createElement('p');
      paragraph.textContent = trimmed;
      container.appendChild(paragraph);
    });
  }

  function makeButton(label, className, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function renderList() {
    const scrollY = window.scrollY;
    dom.itemList.textContent = '';

    const items = visibleItems();
    if (!items.length) {
      dom.emptyState.hidden = false;
      const heading = dom.emptyState.querySelector('h2');
      const paragraph = dom.emptyState.querySelector('p');
      if (view.items.length) {
        heading.textContent = '没有符合条件的条目';
        paragraph.textContent = '换一个筛选条件或搜索词试试。';
        dom.sampleBtn.hidden = true;
      } else {
        heading.textContent = '还没有条目';
        paragraph.textContent = '粘贴一段带编号的 Java 学习内容，或先载入一份示例内容开始复盘。';
        dom.sampleBtn.hidden = false;
      }
      return;
    }

    dom.emptyState.hidden = true;
    items.forEach((item) => dom.itemList.appendChild(renderItemCard(item)));
    window.scrollTo(0, scrollY);
  }

  function renderItemCard(item) {
    const card = document.createElement('article');
    card.className = 'item-card';
    card.id = 'item-' + item.id;
    if (view.targetId === item.id) card.classList.add('item-card--target');

    const head = document.createElement('div');
    head.className = 'item-card__head';

    const badge = document.createElement('span');
    badge.className = 'item-badge';
    badge.textContent = item.number;
    head.appendChild(badge);

    const title = document.createElement('h3');
    title.className = 'item-title';
    title.tabIndex = -1;
    title.textContent = item.title || '(未命名条目)';
    head.appendChild(title);

    const pill = document.createElement('span');
    pill.className = 'pill ' + statusPillClass(item.status);
    pill.textContent = statusLabel(item.status);
    head.appendChild(pill);

    const expanded = view.expanded.has(item.id);
    const toggle = makeButton(expanded ? '收起讲解' : '讲解', 'btn btn-secondary btn-small', () => {
      if (view.expanded.has(item.id)) view.expanded.delete(item.id);
      else view.expanded.add(item.id);
      saveView();
      renderList();
    });
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-controls', 'explain-' + item.id);
    head.appendChild(toggle);

    card.appendChild(head);

    if (item.body) {
      const bodyBox = document.createElement('div');
      bodyBox.className = 'item-body';
      renderRichText(bodyBox, item.body);
      card.appendChild(bodyBox);
    }

    if (expanded) {
      const explainBox = document.createElement('div');
      explainBox.className = 'explain';
      explainBox.id = 'explain-' + item.id;
      renderExplain(explainBox, item, true);
      card.appendChild(explainBox);
    }

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    actions.appendChild(makeButton('标为已掌握', 'btn btn-secondary btn-small', () => setItemStatus(item.id, 'mastered')));
    actions.appendChild(makeButton('标为需复习', 'btn btn-secondary btn-small', () => setItemStatus(item.id, 'review')));
    actions.appendChild(makeButton('清除标记', 'btn btn-secondary btn-small', () => setItemStatus(item.id, 'unmarked')));

    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    actions.appendChild(spacer);

    const deleteButton = makeButton('删除', 'btn btn-danger btn-small', () => deleteItem(item));
    deleteButton.setAttribute('aria-label', '删除条目 ' + item.number);
    actions.appendChild(deleteButton);

    card.appendChild(actions);
    return card;
  }

  function renderExplain(container, item, allowEdit) {
    const explanation = item.explanation;

    const meta = document.createElement('div');
    meta.className = 'explain__meta';
    meta.textContent = '讲解来源：' + (SOURCE_LABELS[item.source] || SOURCE_LABELS.none);
    container.appendChild(meta);

    if (!explanation || (!explanation.summary && !explanation.code && !(explanation.pitfalls || []).length)) {
      const hint = document.createElement('p');
      hint.className = 'explain__text';
      hint.textContent = '这条还没有讲解。内置讲解库没有覆盖它，点「AI 讲解」让本机 Agent 生成一份简明解释、示例代码和易错点。';
      container.appendChild(hint);
    } else {
      if (explanation.summary) {
        const block = document.createElement('div');
        block.className = 'explain__block';
        const heading = document.createElement('h4');
        heading.textContent = '简明解释';
        const text = document.createElement('p');
        text.className = 'explain__text';
        text.textContent = explanation.summary;
        block.appendChild(heading);
        block.appendChild(text);
        container.appendChild(block);
      }

      if (explanation.code) {
        const block = document.createElement('div');
        block.className = 'explain__block';
        const heading = document.createElement('h4');
        heading.textContent = '示例代码';
        const pre = document.createElement('pre');
        pre.className = 'code-block';
        const code = document.createElement('code');
        code.textContent = explanation.code;
        pre.appendChild(code);
        block.appendChild(heading);
        block.appendChild(pre);
        container.appendChild(block);
      }

      const pitfalls = explanation.pitfalls || [];
      if (pitfalls.length) {
        const block = document.createElement('div');
        block.className = 'explain__block';
        const heading = document.createElement('h4');
        heading.textContent = '易错点';
        const list = document.createElement('ul');
        list.className = 'explain__list';
        pitfalls.forEach((point) => {
          const entry = document.createElement('li');
          entry.textContent = point;
          list.appendChild(entry);
        });
        block.appendChild(heading);
        block.appendChild(list);
        container.appendChild(block);
      }
    }

    const questionnaire = view.questionnaires.get(item.id);
    if (questionnaire) {
      container.appendChild(renderQuestionnaire(item, questionnaire));
    }

    if (view.editing.has(item.id)) {
      container.appendChild(renderEditor(item));
    } else {
      const actions = document.createElement('div');
      actions.className = 'explain__actions';

      const generateButton = makeButton(view.busy.has(item.id) ? '生成中…' : 'AI 讲解', 'btn btn-secondary btn-small', () => generate(item.id));
      generateButton.disabled = view.busy.has(item.id);
      if (view.busy.has(item.id)) {
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.setAttribute('aria-hidden', 'true');
        generateButton.prepend(spinner);
      }
      actions.appendChild(generateButton);

      if (allowEdit) {
        actions.appendChild(makeButton('编辑讲解', 'btn btn-secondary btn-small', () => {
          view.editing.add(item.id);
          renderList();
        }));
      }
      container.appendChild(actions);
    }
  }

  function renderEditor(item) {
    const form = document.createElement('form');
    form.className = 'explain-editor';

    const summary = document.createElement('textarea');
    summary.setAttribute('aria-label', '简明解释');
    summary.value = (item.explanation && item.explanation.summary) || '';

    const code = document.createElement('textarea');
    code.setAttribute('aria-label', '示例代码');
    code.value = (item.explanation && item.explanation.code) || '';

    const pitfalls = document.createElement('textarea');
    pitfalls.setAttribute('aria-label', '易错点，每行一条');
    pitfalls.value = ((item.explanation && item.explanation.pitfalls) || []).join('\n');

    const actions = document.createElement('div');
    actions.className = 'explain__actions';
    actions.appendChild(makeButton('保存讲解', 'btn btn-primary btn-small', async () => {
      await saveManualExplanation(item.id, {
        summary: summary.value,
        code: code.value,
        pitfalls: pitfalls.value,
      });
    }));
    actions.appendChild(makeButton('取消', 'btn btn-secondary btn-small', () => {
      view.editing.delete(item.id);
      renderList();
    }));

    form.appendChild(summary);
    form.appendChild(code);
    form.appendChild(pitfalls);
    form.appendChild(actions);
    return form;
  }

  function renderQuestionnaire(item, questionnaire) {
    const form = document.createElement('form');
    form.className = 'questionnaire';

    const heading = document.createElement('p');
    heading.className = 'questionnaire__question';
    heading.textContent = (questionnaire.request.title || '助手需要你确认一下');
    form.appendChild(heading);

    const selections = new Map();

    questionnaire.request.steps.forEach((step) => {
      const stepBox = document.createElement('div');
      stepBox.className = 'questionnaire__step';

      const question = document.createElement('p');
      question.className = 'questionnaire__question';
      question.textContent = step.question;
      stepBox.appendChild(question);

      const state = { selected: new Set(), other: false, otherText: '' };
      selections.set(step.id, state);

      const options = document.createElement('div');
      options.className = 'questionnaire__options';
      const chips = [];

      (step.options || []).forEach((option) => {
        const chip = makeButton(option.label || option.id, 'option-chip', () => {
          if (step.selectionMode === 'multiple') {
            if (state.selected.has(option.id)) state.selected.delete(option.id);
            else state.selected.add(option.id);
          } else {
            state.selected.clear();
            state.selected.add(option.id);
          }
          chips.forEach((entry) => entry.chip.setAttribute('aria-pressed', String(state.selected.has(entry.id))));
        });
        chip.setAttribute('aria-pressed', 'false');
        chips.push({ chip: chip, id: option.id });
        options.appendChild(chip);
      });
      stepBox.appendChild(options);

      const other = document.createElement('input');
      other.type = 'text';
      other.placeholder = '其他（可选）';
      other.setAttribute('aria-label', '其他答案');
      other.addEventListener('input', () => {
        state.other = other.value.trim().length > 0;
        state.otherText = other.value;
      });
      stepBox.appendChild(other);

      form.appendChild(stepBox);
    });

    const submit = makeButton('提交并继续生成', 'btn btn-primary btn-small', async () => {
      const answers = questionnaire.request.steps.map((step) => {
        const state = selections.get(step.id);
        const otherText = (state.otherText || '').trim();
        return {
          stepId: step.id,
          selectedOptionIds: Array.from(state.selected),
          selectedOther: state.other,
          otherText: otherText,
          skipped: state.selected.size === 0 && !otherText,
        };
      });
      await submitQuestionnaire(item.id, answers);
    });
    form.appendChild(submit);

    return form;
  }

  async function setItemStatus(id, status) {
    try {
      const payload = await api('/api/items/' + id, { method: 'PATCH', body: { status: status } });
      applyState(payload.state);
      setStatus('已标记为「' + statusLabel(status) + '」。');
    } catch (error) {
      setError(error.message);
    }
  }

  async function deleteItem(item) {
    if (!window.confirm('删除这条条目？此操作不可撤销。')) return;
    try {
      const payload = await api('/api/items/' + item.id, { method: 'DELETE' });
      view.expanded.delete(item.id);
      applyState(payload.state);
      setStatus('已删除条目 ' + item.number + '。');
    } catch (error) {
      setError(error.message);
    }
  }

  async function generate(itemId) {
    if (view.busy.has(itemId)) return;
    view.busy.add(itemId);
    view.expanded.add(itemId);
    setStatus('正在生成讲解，请稍候…');
    renderList();
    try {
      const payload = await api('/api/items/' + itemId + '/explain', { method: 'POST' });
      if (payload.ok) {
        view.questionnaires.delete(itemId);
        setStatus('讲解已生成。');
      } else if (payload.questionnaire) {
        view.questionnaires.set(itemId, payload.questionnaire);
        setStatus('助手需要你确认一个问题后才能继续生成。');
      } else {
        setError(payload.error ? payload.error.message : '生成失败，请重试。');
      }
      if (payload.state) applyState(payload.state);
    } catch (error) {
      setError(error.message);
    } finally {
      view.busy.delete(itemId);
      renderList();
    }
  }

  async function submitQuestionnaire(itemId, answers) {
    view.busy.add(itemId);
    renderList();
    try {
      const payload = await api('/api/items/' + itemId + '/explain/answer', { method: 'POST', body: { answers: answers } });
      if (payload.ok) {
        view.questionnaires.delete(itemId);
        setStatus('讲解已生成。');
      } else if (payload.questionnaire) {
        view.questionnaires.set(itemId, payload.questionnaire);
        setStatus('助手还有一个问题需要确认。');
      } else {
        setError(payload.error ? payload.error.message : '生成失败，请重试。');
      }
      if (payload.state) applyState(payload.state);
    } catch (error) {
      setError(error.message);
    } finally {
      view.busy.delete(itemId);
      renderList();
    }
  }

  async function saveManualExplanation(id, payload) {
    try {
      const result = await api('/api/items/' + id + '/explanation', { method: 'PATCH', body: payload });
      view.editing.delete(id);
      applyState(result.state);
      setStatus('讲解已保存。');
    } catch (error) {
      setError(error.message);
    }
  }

  async function previewParse() {
    const text = dom.sourceText.value;
    if (!text.trim()) {
      dom.parsePreview.hidden = true;
      setStatus('请先粘贴或输入内容。');
      return;
    }
    try {
      const payload = await api('/api/parse', { method: 'POST', body: { text: text } });
      dom.parsePreview.textContent = '';
      dom.parsePreview.hidden = false;
      if (!payload.count) {
        dom.parsePreview.textContent = '没有解析到带编号的条目。';
        setStatus('没有解析到条目。');
        return;
      }
      payload.items.forEach((entry) => {
        const row = document.createElement('div');
        row.className = 'parse-preview__row';
        const number = document.createElement('span');
        number.textContent = entry.number;
        const title = document.createElement('span');
        title.textContent = entry.title + (entry.matched ? '（内置讲解库已覆盖）' : '');
        row.appendChild(number);
        row.appendChild(title);
        dom.parsePreview.appendChild(row);
      });
      setStatus('解析到 ' + payload.count + ' 条条目。');
    } catch (error) {
      setError(error.message);
    }
  }

  async function importItems(mode) {
    const text = dom.sourceText.value;
    if (!text.trim()) {
      setError('请先粘贴或输入要复习的内容。');
      return;
    }
    if (mode === 'replace' && !window.confirm('替换全部会清空现有条目与标记，确定继续吗？')) return;
    dom.importBtn.disabled = true;
    dom.replaceBtn.disabled = true;
    try {
      const payload = await api('/api/import', { method: 'POST', body: { text: text, mode: mode } });
      if (!payload.ok) {
        setError(payload.error ? payload.error.message : '导入失败。');
        return;
      }
      applyState(payload.state);
      setStatus('导入完成：新增 ' + payload.added + ' 条，更新 ' + payload.updated + ' 条。');
    } catch (error) {
      setError(error.message);
    } finally {
      dom.importBtn.disabled = false;
      dom.replaceBtn.disabled = false;
    }
  }

  async function locateTarget() {
    const target = dom.reviewTarget.value.trim();
    if (!target) {
      setError('请先输入要复习的条目编号，例如 ④。');
      return;
    }
    try {
      const payload = await api('/api/resolve-target', { method: 'POST', body: { target: target } });
      const matches = payload.matches || [];
      const hit = matches.find((match) => match.itemId);
      if (!hit) {
        view.targetId = null;
        renderList();
        setError('没有找到编号 ' + target + ' 对应的条目。');
        return;
      }
      view.targetId = hit.itemId;
      view.expanded.add(hit.itemId);
      saveView();
      renderList();
      const card = document.getElementById('item-' + hit.itemId);
      if (card) {
        card.scrollIntoView({ block: 'center' });
        const title = card.querySelector('.item-title');
        if (title) title.focus();
      }
      setStatus('已定位到 ' + hit.number + '（' + (hit.matchedBy === 'position' ? '按位置匹配' : '按编号匹配') + '），点「开始复盘」从这条开始。');
    } catch (error) {
      setError(error.message);
    }
  }

  function reviewOrder(startId) {
    const priority = { review: 0, unmarked: 1, mastered: 2 };
    const sorted = view.items.slice().sort((left, right) => {
      const lp = priority[left.status] === undefined ? 1 : priority[left.status];
      const rp = priority[right.status] === undefined ? 1 : priority[right.status];
      if (lp !== rp) return lp - rp;
      return (left.numeric === null ? 999 : left.numeric) - (right.numeric === null ? 999 : right.numeric);
    });
    if (startId) {
      const index = sorted.findIndex((item) => item.id === startId);
      if (index > 0) sorted.unshift(sorted.splice(index, 1)[0]);
    }
    return sorted;
  }

  function startReview() {
    const order = reviewOrder(view.targetId);
    if (!order.length) {
      setError('还没有条目，先导入内容再开始复盘。');
      return;
    }
    view.review = { ids: order.map((item) => item.id), index: 0, showExplain: false };
    dom.reviewOverlay.hidden = false;
    renderReview();
    dom.reviewToggle.focus();
  }

  function closeReview() {
    view.review = null;
    dom.reviewOverlay.hidden = true;
    dom.reviewBody.textContent = '';
    dom.startReviewBtn.focus();
  }

  function currentReviewItem() {
    if (!view.review) return null;
    return view.items.find((item) => item.id === view.review.ids[view.review.index]) || null;
  }

  function renderReview() {
    const item = currentReviewItem();
    if (!item) {
      closeReview();
      return;
    }
    dom.reviewBody.textContent = '';
    dom.reviewProgress.textContent =
      '第 ' + (view.review.index + 1) + ' / ' + view.review.ids.length + ' 条 · 当前状态：' + statusLabel(item.status);

    const head = document.createElement('div');
    head.className = 'item-card__head';

    const badge = document.createElement('span');
    badge.className = 'item-badge';
    badge.textContent = item.number;
    head.appendChild(badge);

    const title = document.createElement('h3');
    title.className = 'item-title';
    title.textContent = item.title || '(未命名条目)';
    head.appendChild(title);

    const pill = document.createElement('span');
    pill.className = 'pill ' + statusPillClass(item.status);
    pill.textContent = statusLabel(item.status);
    head.appendChild(pill);
    dom.reviewBody.appendChild(head);

    if (item.body) {
      const bodyBox = document.createElement('div');
      bodyBox.className = 'item-body';
      renderRichText(bodyBox, item.body);
      dom.reviewBody.appendChild(bodyBox);
    }

    if (view.review.showExplain) {
      const explainBox = document.createElement('div');
      explainBox.className = 'explain';
      renderExplain(explainBox, item, false);
      dom.reviewBody.appendChild(explainBox);
    } else {
      const hint = document.createElement('p');
      hint.className = 'field-hint';
      hint.textContent = '讲解已隐藏：先自己回忆，再点「显示讲解」对照。';
      dom.reviewBody.appendChild(hint);
    }

    dom.reviewToggle.textContent = view.review.showExplain ? '隐藏讲解' : '显示讲解';
    dom.reviewToggle.setAttribute('aria-expanded', String(view.review.showExplain));
  }

  function gotoReview(delta) {
    if (!view.review) return;
    const next = view.review.index + delta;
    if (next < 0) return;
    if (next >= view.review.ids.length) {
      setStatus('这一轮复盘完成了，共 ' + view.review.ids.length + ' 条。');
      closeReview();
      return;
    }
    view.review.index = next;
    view.review.showExplain = false;
    renderReview();
  }

  function toggleReviewExplain() {
    if (!view.review) return;
    view.review.showExplain = !view.review.showExplain;
    renderReview();
  }

  async function reviewMark(status) {
    const item = currentReviewItem();
    if (!item) return;
    view.review.showExplain = false;
    await setItemStatus(item.id, status);
    gotoReview(1);
  }

  function restoreView() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null');
    } catch (error) {
      saved = null;
    }
    if (!saved) return;
    if (saved.filter) view.filter = saved.filter;
    if (typeof saved.search === 'string') view.search = saved.search;
    if (saved.theme) view.theme = saved.theme;
    if (Array.isArray(saved.expanded)) view.expanded = new Set(saved.expanded);
    if (typeof saved.target === 'string') dom.reviewTarget.value = saved.target;
    if (typeof saved.search === 'string') dom.searchInput.value = saved.search;
  }

  function saveView() {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({
        filter: view.filter,
        search: view.search,
        theme: view.theme,
        expanded: Array.from(view.expanded),
        target: dom.reviewTarget.value,
      }));
    } catch (error) {
      /* view state is optional */
    }
  }

  function applyTheme() {
    const root = document.documentElement;
    if (view.theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', view.theme);
    const label = view.theme === 'dark' ? '浅色模式' : view.theme === 'light' ? '深色模式' : '跟随系统';
    dom.themeToggle.textContent = label;
    dom.themeToggle.setAttribute('aria-label', '切换主题（当前：' + label + '）');
  }

  function updateSegmented() {
    document.querySelectorAll('.segmented button').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.filter === view.filter));
    });
  }

  dom.locateBtn.addEventListener('click', locateTarget);
  dom.previewBtn.addEventListener('click', previewParse);
  dom.importBtn.addEventListener('click', () => importItems('append'));
  dom.replaceBtn.addEventListener('click', () => importItems('replace'));
  dom.startReviewBtn.addEventListener('click', startReview);
  dom.sampleBtn.addEventListener('click', async () => {
    dom.sourceText.value = SAMPLE_TEXT;
    await importItems('append');
  });
  dom.themeToggle.addEventListener('click', () => {
    view.theme = view.theme === 'dark' ? 'light' : view.theme === 'light' ? 'system' : 'dark';
    applyTheme();
    saveView();
  });
  dom.searchInput.addEventListener('input', () => {
    view.search = dom.searchInput.value;
    saveView();
    renderList();
  });
  dom.reviewTarget.addEventListener('change', saveView);

  document.querySelectorAll('.segmented button').forEach((button) => {
    button.addEventListener('click', () => {
      view.filter = button.dataset.filter;
      updateSegmented();
      saveView();
      renderList();
    });
  });

  dom.reviewClose.addEventListener('click', closeReview);
  dom.reviewToggle.addEventListener('click', toggleReviewExplain);
  dom.reviewPrev.addEventListener('click', () => gotoReview(-1));
  dom.reviewNext.addEventListener('click', () => gotoReview(1));
  dom.reviewMastered.addEventListener('click', () => reviewMark('mastered'));
  dom.reviewNeedReview.addEventListener('click', () => reviewMark('review'));

  document.addEventListener('keydown', (event) => {
    if (!view.review) return;
    const tag = event.target && event.target.tagName ? event.target.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeReview();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      gotoReview(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      gotoReview(-1);
    } else if (event.key === ' ') {
      event.preventDefault();
      toggleReviewExplain();
    } else if (event.key === '1') {
      event.preventDefault();
      reviewMark('mastered');
    } else if (event.key === '2') {
      event.preventDefault();
      reviewMark('review');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveView();
  });

  restoreView();
  applyTheme();
  updateSegmented();
  loadState();
})();
