(() => {
  'use strict';

  const hostApi = window.miniapp;
  const DATA = window.OUTFIT_DATA || { rules: [], occasions: [], looks: [] };
  const VIEW_KEY = 'outfit-coach:view';
  const lookById = new Map(DATA.looks.map((look) => [look.id, look]));
  const occasionById = new Map(DATA.occasions.map((occasion) => [occasion.id, occasion]));
  const bodyTypes = Array.isArray(DATA.bodyTypes) ? DATA.bodyTypes : [];
  const bodyTypeById = new Map(bodyTypes.map((type) => [type.id, type]));
  const DEFAULT_BODY_TYPE = 'none';

  function currentBodyType() {
    return bodyTypeById.get(state.profile.bodyType) || bodyTypeById.get(DEFAULT_BODY_TYPE) || null;
  }

  const PLATFORMS = [
    {
      id: 'jd',
      label: '京东',
      build: (keyword) => 'https://search.jd.com/Search?keyword=' + encodeURIComponent(keyword) + '&enc=utf-8',
    },
    {
      id: 'xhs',
      label: '小红书',
      build: (keyword) => 'https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent(keyword),
    },
    {
      id: 'tb',
      label: '淘宝',
      note: '可能需登录',
      build: (keyword) => 'https://s.taobao.com/search?q=' + encodeURIComponent(keyword),
    },
  ];

  const state = {
    profile: { height: 180, weight: 83, budget: 2000, bodyType: 'none' },
    saved: [],
    plans: [],
    occasion: DATA.occasions.length ? DATA.occasions[0].id : '',
    ai: { sessionId: '', requestId: '', busy: false, text: '', occasion: '', request: '' },
  };

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === undefined || child === null || child === false) continue;
      node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
    return node;
  }

  function money(value) {
    return '¥' + Math.round(value).toLocaleString('zh-CN');
  }

  function priceRange(price) {
    return money(price[0]) + '–' + money(price[1]);
  }

  function lookTotal(look) {
    return look.items.reduce((sum, item) => [sum[0] + item.price[0], sum[1] + item.price[1]], [0, 0]);
  }

  let toastTimer = 0;

  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      node.hidden = true;
    }, 2400);
  }

  async function copyText(text, message) {
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (error) {
      copied = false;
    }
    if (!copied) {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        copied = document.execCommand('copy');
      } catch (error) {
        copied = false;
      }
      area.remove();
    }
    toast(copied ? message : '复制失败，请手动选中关键词');
  }

  async function api(path, options) {
    const response = await fetch(path, Object.assign({ headers: { 'content-type': 'application/json' } }, options || {}));
    const raw = await response.text();
    let body = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch (error) {
        body = null;
      }
    }
    if (!response.ok) throw new Error((body && body.error) || 'http_' + response.status);
    return body;
  }

  function applyState(data) {
    if (!data || typeof data !== 'object') return;
    if (data.profile && typeof data.profile === 'object') {
      const profile = data.profile;
      if (!bodyTypeById.has(profile.bodyType)) profile.bodyType = DEFAULT_BODY_TYPE;
      state.profile = profile;
    }
    if (Array.isArray(data.saved)) state.saved = data.saved.map((entry) => entry.lookId);
    if (Array.isArray(data.plans)) state.plans = data.plans;
  }

  function renderItem(item) {
    const overBudget = item.price[1] > state.profile.budget;
    const links = PLATFORMS.map((platform) =>
      el(
        'a',
        {
          class: 'btn btn-link btn-sm',
          href: platform.build(item.keyword),
          target: '_blank',
          rel: 'noopener noreferrer',
          title: platform.note ? platform.label + '（' + platform.note + '）' : platform.label,
          'aria-label': '在' + platform.label + '搜索：' + item.keyword,
          onclick: () => {
            void copyText(item.keyword, '关键词已复制，正在打开' + platform.label);
          },
        },
        platform.label,
      ),
    );
    links.push(
      el(
        'button',
        {
          class: 'btn btn-ghost btn-sm',
          type: 'button',
          'aria-label': '复制关键词：' + item.keyword,
          onclick: () => {
            void copyText(item.keyword, '关键词已复制');
          },
        },
        '复制关键词',
      ),
    );

    return el('li', { class: 'item' }, [
      el('div', { class: 'item-main' }, [
        el('span', { class: 'slot', text: item.slot }),
        el('span', { class: 'item-name', text: item.name }),
        el('span', { class: 'item-fit', text: item.fit }),
      ]),
      el('div', { class: 'item-buy' }, [
        el('code', { class: 'keyword', text: item.keyword }),
        el('span', { class: 'price', text: priceRange(item.price) }),
        overBudget ? el('span', { class: 'pill pill-warn', text: '超出预算上限' }) : null,
        el('div', { class: 'buy-links' }, links),
      ]),
    ]);
  }

  function renderLookImage(look) {
    const figure = el('figure', { class: 'look-figure' }, [
      el('img', {
        class: 'look-image',
        src: 'images/look-' + look.id + '.jpg',
        alt: look.title + ' 的搭配示意预览',
        loading: 'lazy',
        onerror: () => {
          figure.hidden = true;
        },
      }),
      el('figcaption', { class: 'look-caption', text: 'AI 生成的虚拟模特示意，不是真实商品图；实际款式以搜索结果为准。' }),
    ]);
    return figure;
  }

  function renderLook(look) {
    const saved = state.saved.indexOf(look.id) !== -1;
    const occasion = occasionById.get(look.occasion);
    return el('article', { class: 'card look', 'data-look-id': look.id }, [
      renderLookImage(look),
      el('div', { class: 'look-head' }, [
        el('div', { class: 'look-title' }, [el('h3', { text: look.title }), el('p', { class: 'muted', text: look.summary })]),
        el('div', { class: 'look-meta' }, [
          occasion ? el('span', { class: 'pill', text: occasion.name }) : null,
          el('span', { class: 'pill', text: '整套约 ' + priceRange(lookTotal(look)) }),
          el(
            'button',
            {
              class: saved ? 'btn btn-ghost btn-sm' : 'btn btn-secondary btn-sm',
              type: 'button',
              'aria-pressed': saved ? 'true' : 'false',
              onclick: () => {
                void toggleSaved(look.id, saved);
              },
            },
            saved ? '移出清单' : '加入清单',
          ),
        ]),
      ]),
      el('ul', { class: 'why' }, look.why.map((line) => el('li', { text: line }))),
      el('ul', { class: 'items' }, look.items.map(renderItem)),
    ]);
  }

  function renderPlan(plan) {
    const occasion = occasionById.get(plan.occasion);
    const meta = (plan.request ? '需求：' + plan.request + ' · ' : '') + new Date(plan.createdAt).toLocaleString('zh-CN');
    return el('article', { class: 'card plan' }, [
      el('div', { class: 'look-head' }, [
        el('div', { class: 'look-title' }, [
          el('h3', { text: 'AI 方案 · ' + (occasion ? occasion.name : plan.occasion || '未指定场合') }),
          el('p', { class: 'muted', text: meta }),
        ]),
        el('div', { class: 'look-meta' }, [
          el(
            'button',
            {
              class: 'btn btn-ghost btn-sm',
              type: 'button',
              'aria-label': '删除这条 AI 方案',
              onclick: () => {
                void deletePlan(plan.id);
              },
            },
            '删除',
          ),
        ]),
      ]),
      el('pre', { class: 'ai-output', tabindex: '0', text: plan.text }),
    ]);
  }

  function renderOccasions() {
    const nodes = DATA.occasions.map((occasion) => {
      const current = occasion.id === state.occasion;
      return el('li', null, [
        el(
          'button',
          {
            class: 'occasion-btn',
            type: 'button',
            'aria-current': current ? 'true' : 'false',
            onclick: () => {
              state.occasion = occasion.id;
              saveView();
              renderOccasions();
              renderLooks();
            },
          },
          occasion.name,
        ),
      ]);
    });
    $('occasion-list').replaceChildren(...nodes);
  }

  function renderLooks() {
    const occasion = occasionById.get(state.occasion);
    $('looks-title').textContent = occasion ? occasion.name + '搭配' : '搭配方案';
    $('looks-desc').textContent = occasion ? occasion.desc : '';
    const list = DATA.looks.filter((look) => look.occasion === state.occasion);
    $('looks').replaceChildren(...list.map(renderLook));
  }

  function renderRules() {
    const nodes = DATA.rules.map((rule) => el('li', { text: rule }));
    const body = currentBodyType();
    if (body && body.rules.length) {
      nodes.push(el('li', { class: 'rules-group', text: '体型补充（' + body.name + '）' }));
      for (const rule of body.rules) nodes.push(el('li', { text: rule }));
    }
    $('rules-list').replaceChildren(...nodes);
  }

  function renderBodyTypeOptions() {
    $('p-body').replaceChildren(...bodyTypes.map((type) => el('option', { value: type.id, text: type.name })));
  }

  function renderBodyTypeDesc() {
    const body = currentBodyType();
    $('p-body-desc').textContent = body ? body.desc : '';
  }

  function renderProfileSummary() {
    const profile = state.profile;
    const bmi = profile.weight / Math.pow(profile.height / 100, 2);
    const body = currentBodyType();
    $('profile-summary').textContent =
      '当前：' + profile.height + ' cm / ' + profile.weight + ' kg，单件预算 ≤ ' + money(profile.budget) + '，BMI 参考值 ' + bmi.toFixed(1) + '。体型：' + (body ? body.name : '不需要特别修饰') + '。';
  }

  function renderSaved() {
    const nodes = [];
    for (const id of state.saved) {
      const look = lookById.get(id);
      if (look) nodes.push(renderLook(look));
    }
    for (const plan of state.plans) nodes.push(renderPlan(plan));
    if (!nodes.length) {
      nodes.push(
        el('div', { class: 'card empty' }, [
          el('p', { text: '清单还是空的。' }),
          el('p', { class: 'muted', text: '在上面的搭配里点「加入清单」，或把 AI 生成的方案保存到这里。' }),
        ]),
      );
    }
    $('saved-list').replaceChildren(...nodes);
    $('saved-count').textContent = String(state.saved.length + state.plans.length);
  }

  function fillProfileForm() {
    $('p-height').value = String(state.profile.height);
    $('p-weight').value = String(state.profile.weight);
    $('p-budget').value = String(state.profile.budget);
    $('p-body').value = state.profile.bodyType;
    renderBodyTypeDesc();
  }

  function refreshAiControls() {
    const ai = state.ai;
    $('ai-run').disabled = ai.busy;
    $('ai-continue').disabled = ai.busy || !ai.sessionId;
    $('ai-cancel').disabled = !ai.busy;
    $('ai-open').disabled = !ai.sessionId;
    $('ai-save').disabled = ai.busy || !ai.text.trim();
    $('ai-request').disabled = ai.busy;
  }

  function renderAll() {
    renderOccasions();
    renderLooks();
    renderRules();
    renderProfileSummary();
    renderSaved();
    refreshAiControls();
  }

  async function loadState() {
    let message = '';
    try {
      applyState(await api('/api/state'));
    } catch (error) {
      message = '读取本机数据失败，档案和清单先显示默认值。';
    }
    const banner = $('load-error');
    banner.textContent = message;
    banner.hidden = !message;
    fillProfileForm();
    renderAll();
  }

  async function saveProfile(event) {
    event.preventDefault();
    const message = $('profile-msg');
    const height = Number($('p-height').value);
    const weight = Number($('p-weight').value);
    const budget = Number($('p-budget').value);
    const bodyType = $('p-body').value;
    const fail = (text) => {
      message.textContent = text;
      message.className = 'form-msg is-error';
    };
    if (!Number.isFinite(height) || height < 120 || height > 230) return fail('身高请填 120–230 cm。');
    if (!Number.isFinite(weight) || weight < 30 || weight > 200) return fail('体重请填 30–200 kg。');
    if (!Number.isFinite(budget) || budget < 100 || budget > 20000) return fail('预算上限请填 100–20000 元。');
    if (!bodyTypeById.has(bodyType)) return fail('请选择体型特点。');
    try {
      applyState(await api('/api/profile', { method: 'PUT', body: JSON.stringify({ height, weight, budget, bodyType }) }));
      message.textContent = '档案已保存。';
      message.className = 'form-msg is-ok';
      fillProfileForm();
      renderAll();
    } catch (error) {
      fail('保存失败：' + error.message);
    }
  }

  async function toggleSaved(lookId, currentlySaved) {
    try {
      const data = currentlySaved
        ? await api('/api/saved?lookId=' + encodeURIComponent(lookId), { method: 'DELETE' })
        : await api('/api/saved', { method: 'POST', body: JSON.stringify({ lookId }) });
      applyState(data);
      renderAll();
      toast(currentlySaved ? '已移出清单' : '已加入清单');
    } catch (error) {
      toast('操作失败：' + error.message);
    }
  }

  async function deletePlan(id) {
    try {
      applyState(await api('/api/plans?id=' + encodeURIComponent(id), { method: 'DELETE' }));
      renderSaved();
      toast('已删除');
    } catch (error) {
      toast('删除失败：' + error.message);
    }
  }

  async function savePlan() {
    const text = state.ai.text.trim();
    if (!text) return;
    try {
      const data = await api('/api/plans', {
        method: 'POST',
        body: JSON.stringify({ occasion: state.ai.occasion || state.occasion, request: state.ai.request, text }),
      });
      applyState(data);
      renderSaved();
      toast('已保存到我的清单');
    } catch (error) {
      toast('保存失败：' + error.message);
    }
  }

  function setAiStatus(text, isError) {
    const node = $('ai-status');
    node.textContent = text;
    node.className = isError ? 'form-msg is-error' : 'form-msg';
  }

  function clearAsk() {
    const host = $('ai-ask');
    host.replaceChildren();
    host.hidden = true;
  }

  function showAsk(node) {
    const host = $('ai-ask');
    host.replaceChildren(node);
    host.hidden = false;
  }

  function describeError(error) {
    const code = error && typeof error === 'object' && error.code ? error.code : '';
    if (code === 'NOT_PERMITTED') return '这个 Mini App 没有获得 AI 运行权限。';
    if (code === 'PERMISSION_DENIED') return 'AI 权限已被关闭，可以在插件设置里重新打开。';
    if (code === 'BUSY') return 'AI 正在忙，请稍后再试。';
    if (code === 'RUNTIME_UNAVAILABLE') return '运行环境暂不可用，请稍后重试。';
    if (code === 'RESULT_UNKNOWN') return '结果未确认。请先在对话中查看，避免重复生成。';
    if (code === 'CANCELLED') return '已取消。';
    if (code === 'SESSION_NOT_FOUND') return '这段对话已经不存在，请重新生成一套。';
    return '生成失败：' + (code || '未知错误');
  }

  function buildPrompt(occasionName, request) {
    const profile = state.profile;
    const body = currentBodyType();
    const bodyLine = body ? body.prompt : '体型没有特别要修饰的地方；';
    const lines = [
      '你是我的穿搭顾问。请直接给出一套完整的搭配方案。',
      '不要向我提问，不要调用任何工具，不要读写文件；直接输出方案。',
      '',
      '我的情况：身高 ' + profile.height + ' cm，体重 ' + profile.weight + ' kg，正在减肥；' + bodyLine + '单件预算 ' + money(profile.budget) + ' 以内。',
      '场合：' + occasionName,
      '补充需求：' + (request || '无'),
    ];
    if (body && body.rules.length) lines.push('请遵守这些版型规则：' + body.rules.join(' '));
    lines.push(
      '',
      '请用中文纯文本输出，不要用表格，按下面顺序：',
      '1. 一句话说明这套的风格。',
      '2. 逐件列出：品类 / 建议版型与材质 / 可直接搜索的关键词 / 预算区间（元）。',
      '3. 两到三条「为什么适合我」的版型理由。',
      '4. 一句提醒：价格与库存以打开的平台为准。',
      '',
      '不要编造具体商品链接、销量或实时价格。如果需要工具权限才能继续，直接说明并结束。',
    );
    return lines.join('\n');
  }

  async function replyPermission(event, decision) {
    try {
      await hostApi.agent.reply({ sessionId: event.sessionId, requestId: event.requestId, decision });
      clearAsk();
      setAiStatus(decision === 'allowOnce' ? '已允许，AI 继续。' : '已拒绝，AI 会跳过这个工具。');
    } catch (error) {
      clearAsk();
      setAiStatus('这个请求已经失效。', true);
    }
  }

  function showPermission(event) {
    showAsk(
      el('div', { class: 'ask-card', role: 'alert' }, [
        el('p', { text: 'AI 想调用工具「' + event.toolName + '」。' }),
        event.reason ? el('p', { class: 'muted', text: event.reason }) : null,
        el('div', { class: 'ask-actions' }, [
          el(
            'button',
            {
              class: 'btn btn-secondary btn-sm',
              type: 'button',
              onclick: () => {
                void replyPermission(event, 'allowOnce');
              },
            },
            '允许一次',
          ),
          el(
            'button',
            {
              class: 'btn btn-ghost btn-sm',
              type: 'button',
              onclick: () => {
                void replyPermission(event, 'deny');
              },
            },
            '拒绝',
          ),
        ]),
      ]),
    );
  }

  function showQuestion(event) {
    const steps = event.request && Array.isArray(event.request.steps) ? event.request.steps : [];
    showAsk(
      el('div', { class: 'ask-card', role: 'alert' }, [
        el('p', { text: 'AI 想向你补充提问。' }),
        el(
          'ol',
          { class: 'ask-steps' },
          steps.map((step) =>
            el('li', null, [
              el('p', { text: step.question || '' }),
              el('p', {
                class: 'muted',
                text: (Array.isArray(step.options) ? step.options : []).map((option) => option.label).join(' / '),
              }),
            ]),
          ),
        ),
        el('div', { class: 'ask-actions' }, [
          el(
            'button',
            {
              class: 'btn btn-secondary btn-sm',
              type: 'button',
              onclick: () => {
                void openSession();
              },
            },
            '在对话侧栏回答',
          ),
        ]),
      ]),
    );
  }

  async function openSession() {
    if (!state.ai.sessionId) return;
    try {
      await hostApi.agent.open(state.ai.sessionId);
    } catch (error) {
      setAiStatus('打不开对话侧栏：' + describeError(error), true);
    }
  }

  function restorePrevious(text) {
    if (!text) return;
    state.ai.text = text;
    $('ai-output').textContent = text;
  }

  function cancelRun() {
    if (state.ai.busy && state.ai.requestId) hostApi.agent.cancel(state.ai.requestId);
  }

  async function runAgent(followUp) {
    const agent = hostApi && hostApi.agent;
    if (!agent) {
      setAiStatus('当前环境不支持 AI 调用。', true);
      return;
    }
    if (state.ai.busy) return;
    if (followUp && !state.ai.sessionId) return;

    const occasion = occasionById.get(state.occasion);
    const occasionName = occasion ? occasion.name : '日常';
    const request = $('ai-request').value.trim().slice(0, 500);
    const text = followUp
      ? '在上一套方案的基础上调整：' + (request || '换一种风格，场合、体型和预算不变') + '。同样不要提问、不要调用工具，直接给完整方案。'
      : buildPrompt(occasionName, request);

    const requestId = 'outfit-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const sessionId = followUp ? state.ai.sessionId : undefined;
    const previousText = state.ai.text;
    state.ai.busy = true;
    state.ai.requestId = requestId;
    state.ai.text = '';
    state.ai.occasion = state.occasion;
    state.ai.request = request;
    $('ai-output').textContent = '';
    clearAsk();
    setAiStatus('正在生成…');
    refreshAiControls();

    const onEvent = (event) => {
      if (event.type === 'turn.started') {
        state.ai.sessionId = event.sessionId;
        refreshAiControls();
        return;
      }
      if (event.type === 'text.delta') {
        state.ai.text += event.text || '';
        $('ai-output').textContent = state.ai.text;
        return;
      }
      if (event.type === 'permission.requested') {
        showPermission(event);
        return;
      }
      if (event.type === 'question.requested') {
        showQuestion(event);
      }
    };

    try {
      const result = await agent.run({ text, sessionId, requestId }, { onEvent });
      if (result.sessionId) state.ai.sessionId = result.sessionId;
      if (result.text && result.text !== state.ai.text) {
        state.ai.text = result.text;
        $('ai-output').textContent = result.text;
      }
      if (result.pendingQuestion) {
        showQuestion({ requestId: result.pendingQuestion.requestId, request: result.pendingQuestion.request });
        setAiStatus('AI 需要你补充信息。');
      } else if (result.status === 'error') {
        setAiStatus('生成失败：' + ((result.error && result.error.message) || '未知错误'), true);
      } else if (result.status === 'aborted') {
        restorePrevious(previousText);
        setAiStatus(previousText ? '已取消，已恢复上一套方案。' : '已取消。');
      } else {
        setAiStatus('方案已生成，可以保存或继续调整。');
      }
    } catch (error) {
      const code = error && typeof error === 'object' && error.code ? error.code : '';
      if (code === 'CANCELLED') {
        restorePrevious(previousText);
        setAiStatus(previousText ? '已取消，已恢复上一套方案。' : '已取消。');
      } else {
        setAiStatus(describeError(error), true);
      }
    } finally {
      state.ai.busy = false;
      state.ai.requestId = '';
      refreshAiControls();
    }
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  function applySystemTheme() {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    applyTheme(media.matches ? 'dark' : 'light');
    if (media.addEventListener) {
      media.addEventListener('change', (event) => applyTheme(event.matches ? 'dark' : 'light'));
    }
  }

  function watchTheme() {
    const hostUi = hostApi && hostApi.host && hostApi.host.ui;
    if (hostUi && typeof hostUi.subscribe === 'function') {
      const subscription = hostUi.subscribe(
        (snapshot) => applyTheme(snapshot && snapshot.theme),
        {
          onError: () => {
            applySystemTheme();
          },
        },
      );
      window.addEventListener(
        'pagehide',
        () => {
          if (subscription && typeof subscription.dispose === 'function') subscription.dispose();
        },
        { once: true },
      );
      return;
    }
    applySystemTheme();
  }

  function restoreView() {
    try {
      const raw = window.localStorage.getItem(VIEW_KEY);
      if (!raw) return;
      const view = JSON.parse(raw);
      if (view && occasionById.has(view.occasion)) state.occasion = view.occasion;
    } catch (error) {
      /* 视图状态损坏时用默认值 */
    }
  }

  function saveView() {
    try {
      window.localStorage.setItem(VIEW_KEY, JSON.stringify({ occasion: state.occasion }));
    } catch (error) {
      /* 存不了视图状态不影响使用 */
    }
  }

  function init() {
    restoreView();
    watchTheme();
    $('profile-form').addEventListener('submit', (event) => {
      void saveProfile(event);
    });
    $('ai-run').addEventListener('click', () => {
      void runAgent(false);
    });
    $('ai-continue').addEventListener('click', () => {
      void runAgent(true);
    });
    $('ai-cancel').addEventListener('click', cancelRun);
    $('ai-open').addEventListener('click', () => {
      void openSession();
    });
    $('ai-save').addEventListener('click', () => {
      void savePlan();
    });
    $('jump-ai').addEventListener('click', () => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      $('ai-section').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      $('ai-request').focus();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveView();
    });
    renderBodyTypeOptions();
    $('p-body').addEventListener('change', () => {
      state.profile.bodyType = $('p-body').value;
      renderBodyTypeDesc();
    });
    fillProfileForm();
    renderAll();
    void loadState();
  }

  init();
})();
