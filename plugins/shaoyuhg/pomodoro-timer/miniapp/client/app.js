/* 番茄钟 Mini App 的 Client 逻辑。
 * 所有写操作都经由 Node 领域服务（/api/*），页面只负责渲染与交互。
 * 倒计时以服务端返回的绝对结束时间为准，标签页休眠后依然准确。
 */
(function () {
  'use strict';

  var RING_R = 88;
  var CIRC = 2 * Math.PI * RING_R;
  var VIEW_KEY = 'pomodoro.view.v1';
  var DEFAULT_SETTINGS = { focus: 25, short: 5, long: 15, interval: 4, autoStart: false, sound: true, notify: true };

  function $(id) { return document.getElementById(id); }

  var el = {
    themeToggle: $('themeToggle'),
    settingsBtn: $('settingsBtn'),
    settingsClose: $('settingsClose'),
    settingsOverlay: $('settingsOverlay'),
    settingsForm: $('settingsForm'),
    resetDefaultsBtn: $('resetDefaultsBtn'),
    alertBar: $('alertBar'),
    alertText: $('alertText'),
    alertRetry: $('alertRetry'),
    dial: $('dial'),
    ring: $('ring'),
    time: $('timeDisplay'),
    modeLabel: $('modeLabel'),
    taskLabel: $('taskLabel'),
    startBtn: $('startBtn'),
    startLabel: $('startLabel'),
    iconPlay: $('iconPlay'),
    iconPause: $('iconPause'),
    resetBtn: $('resetBtn'),
    skipBtn: $('skipBtn'),
    sessionTag: $('sessionTag'),
    modeBtns: Array.prototype.slice.call(document.querySelectorAll('.segmented__item')),
    taskForm: $('taskForm'),
    taskInput: $('taskInput'),
    taskList: $('taskList'),
    taskCount: $('taskCount'),
    clearDoneBtn: $('clearDoneBtn'),
    resetStatsBtn: $('resetStatsBtn'),
    statSessions: $('statSessions'),
    statMinutes: $('statMinutes'),
    statTasks: $('statTasks'),
    toast: $('toast')
  };

  var state = null;
  var clockOffset = 0;
  var completing = false;
  var audioContext = null;
  var toastTimer = null;
  var lastFocus = null;

  /* ------------------------------------------------------------ 网络层 */

  function request(path, options) {
    var init = { method: (options && options.method) || 'GET', cache: 'no-store' };
    if (options && options.body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(options.body);
    }
    return fetch(path, init).then(function (response) {
      if (!response.ok) {
        var error = new Error('http_' + response.status);
        error.status = response.status;
        throw error;
      }
      return response.json();
    });
  }

  function loadState() {
    return request('/api/state').then(applyState).catch(function (error) {
      showAlert('无法连接后台服务(' + (error.status || '网络错误') + '),请重新加载页面。');
      throw error;
    });
  }

  function mutate(path, options) {
    return request(path, options).then(applyState).catch(function (error) {
      showAlert('操作未保存:' + (error.status || '网络错误') + '。');
      throw error;
    });
  }

  /* -------------------------------------------------------------- 渲染 */

  function applyState(next) {
    state = next;
    clockOffset = next.serverTime - Date.now();
    hideAlert();
    render();
  }

  function fmt(ms) {
    var total = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function render() {
    if (!state) return;
    var timer = state.timer;
    var total = timer.total || 1;

    el.dial.dataset.mode = timer.mode;
    el.modeLabel.textContent = timer.running
      ? timer.label + '中'
      : (timer.remaining >= total ? '准备开始' : '已暂停');
    el.startLabel.textContent = timer.running ? '暂停' : (timer.remaining >= total ? '开始' : '继续');
    // SVG 元素的 hidden 属性不会同步内容属性，改用 class 控制显隐。
    el.iconPlay.classList.toggle('is-hidden', timer.running);
    el.iconPause.classList.toggle('is-hidden', !timer.running);

    el.modeBtns.forEach(function (button) {
      var active = button.dataset.mode === timer.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    el.sessionTag.textContent = '本轮 ' + state.focusCount + ' / ' + state.settings.interval;

    var current = null;
    state.tasks.forEach(function (task) {
      if (task.id === state.currentTaskId && !task.done) current = task;
    });
    if (current) {
      el.taskLabel.textContent = current.text;
      el.taskLabel.classList.add('is-set');
    } else {
      el.taskLabel.textContent = '未设置任务';
      el.taskLabel.classList.remove('is-set');
    }

    el.statSessions.textContent = state.today.sessions;
    el.statMinutes.textContent = state.today.minutes;
    el.statTasks.textContent = state.today.tasks;

    renderTasks();
    paintDial(timer.running ? Math.max(0, timer.endAt - (Date.now() + clockOffset)) : timer.remaining);
  }

  function paintDial(remaining) {
    var total = state && state.timer.total ? state.timer.total : 1;
    var pct = Math.max(0, Math.min(1, remaining / total));
    el.ring.style.strokeDasharray = String(CIRC);
    el.ring.style.strokeDashoffset = String(CIRC * (1 - pct));
    el.time.textContent = fmt(remaining);
    el.time.setAttribute('datetime', 'PT' + Math.round(remaining / 1000) + 'S');
  }

  function renderTasks() {
    el.taskList.textContent = '';
    if (!state.tasks.length) {
      var empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '还没有任务，添加一项开始专注。';
      el.taskList.appendChild(empty);
    } else {
      state.tasks.forEach(function (task) {
        var row = document.createElement('li');
        row.className = 'task' + (task.done ? ' is-done' : '') + (task.id === state.currentTaskId ? ' is-current' : '');

        var check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'task__check';
        check.checked = task.done;
        check.setAttribute('aria-label', (task.done ? '标记未完成:' : '标记完成:') + task.text);
        check.addEventListener('change', function () {
          mutate('/api/tasks/' + encodeURIComponent(task.id), { method: 'POST', body: { action: 'toggle' } });
        });

        var label = document.createElement('button');
        label.type = 'button';
        label.className = 'task__label';
        label.textContent = task.text;
        label.title = '设为当前专注任务';
        label.addEventListener('click', function () {
          mutate('/api/tasks/' + encodeURIComponent(task.id), { method: 'POST', body: { action: 'current' } });
        });

        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'task__delete';
        remove.setAttribute('aria-label', '删除任务:' + task.text);
        remove.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
        remove.addEventListener('click', function () {
          mutate('/api/tasks/' + encodeURIComponent(task.id), { method: 'DELETE' });
        });

        row.appendChild(check);
        row.appendChild(label);
        row.appendChild(remove);
        el.taskList.appendChild(row);
      });
    }
    var done = state.tasks.filter(function (task) { return task.done; }).length;
    el.taskCount.textContent = done + ' / ' + state.tasks.length;
  }

  /* -------------------------------------------------------------- 计时 */

  function tick() {
    if (!state || !state.timer.running) return;
    var remaining = Math.max(0, state.timer.endAt - (Date.now() + clockOffset));
    paintDial(remaining);
    if (remaining <= 0 && !completing) {
      completing = true;
      var finishedMode = state.timer.mode;
      mutate('/api/timer', { method: 'POST', body: { action: 'complete' } })
        .then(function () { announce(finishedMode); })
        .catch(function () { completing = false; });
    }
  }

  function start() {
    resumeAudio();
    requestNotificationPermission();
    mutate('/api/timer', { method: 'POST', body: { action: 'start' } });
  }

  function pause() {
    mutate('/api/timer', { method: 'POST', body: { action: 'pause' } });
  }

  function reset() {
    mutate('/api/timer', { method: 'POST', body: { action: 'reset' } });
  }

  function skip() {
    mutate('/api/timer', { method: 'POST', body: { action: 'skip' } });
  }

  function setMode(mode) {
    mutate('/api/timer', { method: 'POST', body: { action: 'mode', mode: mode } });
  }

  /* ---------------------------------------------------------- 提示与反馈 */

  function announce(finishedMode) {
    if (!state) return;
    if (state.settings.sound) playChime();
    if (state.settings.notify) notifyUser(
      finishedMode === 'focus' ? '专注结束' : '休息结束',
      finishedMode === 'focus' ? '完成一个番茄,起来活动一下。' : '准备好开始下一段专注了吗?'
    );
  }

  function resumeAudio() {
    try {
      if (!audioContext) {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioContext = new Ctx();
      }
      if (audioContext.state === 'suspended') audioContext.resume();
    } catch (error) { /* 静默失败 */ }
  }

  function playChime() {
    try {
      resumeAudio();
      if (!audioContext) return;
      var now = audioContext.currentTime;
      [880, 1046.5, 1318.5].forEach(function (freq, index) {
        var delay = index * 0.22;
        var osc = audioContext.createOscillator();
        var gain = audioContext.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.28, now + delay + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.32);
        osc.connect(gain);
        gain.connect(audioContext.destination);
        osc.start(now + delay);
        osc.stop(now + delay + 0.36);
      });
    } catch (error) { /* 静默失败 */ }
  }

  function notificationsAvailable() {
    return typeof window.Notification === 'function';
  }

  function requestNotificationPermission() {
    if (!notificationsAvailable()) return;
    if (window.Notification.permission === 'default') {
      try { window.Notification.requestPermission(); } catch (error) { /* 静默失败 */ }
    }
  }

  function notifyUser(title, body) {
    if (!notificationsAvailable() || window.Notification.permission !== 'granted') return;
    try { new window.Notification(title, { body: body }); } catch (error) { /* 静默失败 */ }
  }

  function showAlert(message) {
    el.alertText.textContent = message;
    el.alertBar.hidden = false;
  }

  function hideAlert() {
    el.alertBar.hidden = true;
  }

  function toast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2400);
  }

  /* -------------------------------------------------------- 主题与设置 */

  function readView() {
    try {
      var raw = localStorage.getItem(VIEW_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (error) {
      return {};
    }
  }

  function writeView(patch) {
    try {
      var current = readView();
      Object.keys(patch).forEach(function (key) { current[key] = patch[key]; });
      localStorage.setItem(VIEW_KEY, JSON.stringify(current));
    } catch (error) { /* 忽略写入失败 */ }
  }

  function effectiveTheme() {
    var explicit = document.documentElement.getAttribute('data-theme');
    if (explicit === 'light' || explicit === 'dark') return explicit;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.setAttribute('data-theme', theme);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    el.themeToggle.setAttribute('aria-label', '切换到' + (effectiveTheme() === 'dark' ? '浅色' : '深色') + '主题');
  }

  function toggleTheme() {
    var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    writeView({ theme: next });
  }

  function settingInputs() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-setting]'));
  }

  function fillSettingsForm() {
    if (!state) return;
    settingInputs().forEach(function (input) {
      var key = input.dataset.setting;
      if (input.type === 'checkbox') input.checked = Boolean(state.settings[key]);
      else input.value = state.settings[key];
    });
  }

  function openSettings() {
    fillSettingsForm();
    el.settingsOverlay.hidden = false;
    lastFocus = document.activeElement;
    var first = el.settingsOverlay.querySelector('input');
    if (first) first.focus();
  }

  function closeSettings() {
    el.settingsOverlay.hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function saveSettings(event) {
    event.preventDefault();
    var patch = {};
    settingInputs().forEach(function (input) {
      var key = input.dataset.setting;
      if (input.type === 'checkbox') patch[key] = input.checked;
      else if (input.value !== '') patch[key] = Number.parseInt(input.value, 10);
    });
    if (patch.notify) requestNotificationPermission();
    mutate('/api/settings', { method: 'PUT', body: patch }).then(function () {
      closeSettings();
      toast('设置已保存');
    });
  }

  function resetDefaults() {
    settingInputs().forEach(function (input) {
      var key = input.dataset.setting;
      if (input.type === 'checkbox') input.checked = Boolean(DEFAULT_SETTINGS[key]);
      else input.value = DEFAULT_SETTINGS[key];
    });
  }

  /* ------------------------------------------------------------ 事件绑定 */

  function bind() {
    el.startBtn.addEventListener('click', function () {
      if (state && state.timer.running) pause(); else start();
    });
    el.resetBtn.addEventListener('click', reset);
    el.skipBtn.addEventListener('click', skip);
    el.modeBtns.forEach(function (button) {
      button.addEventListener('click', function () { setMode(button.dataset.mode); });
    });

    el.taskForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = el.taskInput.value.trim();
      if (!text) return;
      el.taskInput.value = '';
      mutate('/api/tasks', { method: 'POST', body: { text: text } }).then(function () {
        el.taskInput.focus();
      });
    });

    el.clearDoneBtn.addEventListener('click', function () {
      mutate('/api/tasks/clear-done', { method: 'POST' });
    });

    el.resetStatsBtn.addEventListener('click', function () {
      mutate('/api/stats/reset', { method: 'POST' }).then(function () {
        toast('今日统计已清零');
      });
    });

    el.themeToggle.addEventListener('click', toggleTheme);
    el.settingsBtn.addEventListener('click', openSettings);
    el.settingsClose.addEventListener('click', closeSettings);
    el.settingsOverlay.addEventListener('click', function (event) {
      if (event.target === el.settingsOverlay) closeSettings();
    });
    el.settingsForm.addEventListener('submit', saveSettings);
    el.resetDefaultsBtn.addEventListener('click', resetDefaults);
    el.alertRetry.addEventListener('click', function () { window.location.reload(); });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !el.settingsOverlay.hidden) { closeSettings(); return; }
      var tag = (event.target.tagName || '').toLowerCase();
      // 焦点在可交互元素上时交还给原生行为（空格应激活当前按钮，而不是劫持成计时开关）。
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a' || event.target.isContentEditable) return;
      if (event.code === 'Space') {
        event.preventDefault();
        if (state && state.timer.running) pause(); else start();
      } else if (event.key === 'r' || event.key === 'R') {
        reset();
      } else if (event.key === '1') {
        setMode('focus');
      } else if (event.key === '2') {
        setMode('short');
      } else if (event.key === '3') {
        setMode('long');
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        writeView({ theme: effectiveTheme() });
        return;
      }
      tick();
    });
  }

  /* -------------------------------------------------------------- 启动 */

  function init() {
    var view = readView();
    if (view.theme === 'light' || view.theme === 'dark') applyTheme(view.theme);
    bind();
    loadState().catch(function () { /* 已在 loadState 中提示 */ });
    setInterval(tick, 200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
