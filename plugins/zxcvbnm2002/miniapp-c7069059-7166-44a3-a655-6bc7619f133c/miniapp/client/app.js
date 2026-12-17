(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var INTERVALS = [500, 1000, 2000, 5000];
  var VIEW_STORAGE_KEY = 'iphone-interface.view.v1';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    rescanBtn: $('rescanBtn'),
    sidebarNotice: $('sidebarNotice'),
    listPhysical: $('listPhysical'),
    listSimBooted: $('listSimBooted'),
    listSimIdle: $('listSimIdle'),
    emptyPhysical: $('emptyPhysical'),
    emptySimBooted: $('emptySimBooted'),
    emptySimIdle: $('emptySimIdle'),
    countPhysical: $('countPhysical'),
    countSimBooted: $('countSimBooted'),
    countSimIdle: $('countSimIdle'),
    scanInfo: $('scanInfo'),
    deviceNav: document.querySelector('.device-nav'),
    deviceName: $('deviceName'),
    deviceBadge: $('deviceBadge'),
    deviceMeta: $('deviceMeta'),
    autoToggle: $('autoToggle'),
    intervalSelect: $('intervalSelect'),
    refreshBtn: $('refreshBtn'),
    emptyState: $('emptyState'),
    emptyTitle: $('emptyTitle'),
    emptyText: $('emptyText'),
    phoneWrap: $('phoneWrap'),
    phoneFrame: $('phoneFrame'),
    screenImg: $('screenImg'),
    frameOverlay: $('frameOverlay'),
    overlayText: $('overlayText'),
    overlayDetail: $('overlayDetail'),
    retryBtn: $('retryBtn'),
    statusText: $('statusText'),
    liveStatus: $('liveStatus')
  };

  var app = {
    loaded: false,
    devices: [],
    activeId: null,
    settings: { autoRefresh: true, intervalMs: 1000 },
    phase: 'idle',
    error: null,
    frame: { url: null, capturedAt: 0, elapsedMs: 0, width: 0, height: 0 },
    fetching: false,
    bootingId: null,
    notice: null,
    scanIssue: null,
    scanning: false
  };

  var loopToken = 0;
  var loopRunning = false;
  var frameAbort = null;
  var noticeTimer = 0;
  var overviewTimer = 0;
  var fastPollTimer = 0;
  var announceTimer = 0;
  var themeActive = false;
  var themeSub = null;

  var timeFmt = new Intl.DateTimeFormat('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function icon(name, extraClass) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', extraClass ? 'icon ' + extraClass : 'icon');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  function h(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    for (var i = 2; i < arguments.length; i += 1) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        child.forEach(function (nested) {
          if (nested === null || nested === undefined || nested === false) return;
          node.append(nested.nodeType ? nested : document.createTextNode(String(nested)));
        });
      } else {
        node.append(child.nodeType ? child : document.createTextNode(String(child)));
      }
    }
    return node;
  }

  function activeDevice() {
    for (var i = 0; i < app.devices.length; i += 1) {
      if (app.devices[i].id === app.activeId) return app.devices[i];
    }
    return null;
  }

  function requestJson(url, options) {
    var opts = options || {};
    var init = { method: opts.method || 'GET', cache: 'no-store' };
    if (opts.body !== undefined) {
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      init.headers = { 'content-type': 'application/json' };
    }
    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.ok) return data;
        var info = (data && data.error) || {};
        var failure = new Error(info.message || '操作失败，请稍后重试');
        failure.code = info.code || 'request_failed';
        failure.detail = info.detail || '';
        throw failure;
      });
    });
  }

  function announce(text) {
    clearTimeout(announceTimer);
    els.liveStatus.textContent = '';
    announceTimer = setTimeout(function () { els.liveStatus.textContent = text; }, 60);
  }

  /* ---------- theme ---------- */

  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.dataset.theme = theme;
    }
  }

  function setupTheme() {
    var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    var syncSystem = function () {
      if (themeActive) return;
      applyTheme(mq && mq.matches ? 'dark' : 'light');
    };
    syncSystem();
    if (mq && mq.addEventListener) mq.addEventListener('change', syncSystem);

    var hostUi = window.miniapp && window.miniapp.host && window.miniapp.host.ui;
    if (!hostUi) return;
    try {
      if (typeof hostUi.getState === 'function') {
        hostUi.getState().then(function (snapshot) {
          if (snapshot && (snapshot.theme === 'light' || snapshot.theme === 'dark')) {
            themeActive = true;
            applyTheme(snapshot.theme);
          }
        }).catch(function () {});
      }
      if (typeof hostUi.subscribe === 'function') {
        themeSub = hostUi.subscribe(function (snapshot) {
          if (snapshot && (snapshot.theme === 'light' || snapshot.theme === 'dark')) {
            themeActive = true;
            applyTheme(snapshot.theme);
          }
        }, { onError: function () {} });
      }
    } catch (err) {
      /* fall back to prefers-color-scheme */
    }
  }

  /* ---------- notice ---------- */

  function showNotice(kind, text) {
    app.notice = { kind: kind, text: text };
    clearTimeout(noticeTimer);
    renderNotice();
    noticeTimer = setTimeout(function () {
      app.notice = null;
      renderNotice();
    }, 7000);
  }

  function clearNotice() {
    app.notice = null;
    clearTimeout(noticeTimer);
    renderNotice();
  }

  function renderNotice() {
    var n = app.notice;
    if (!n) {
      els.sidebarNotice.hidden = true;
      els.sidebarNotice.textContent = '';
      els.sidebarNotice.className = 'notice';
      els.sidebarNotice.setAttribute('role', 'status');
      return;
    }
    els.sidebarNotice.hidden = false;
    els.sidebarNotice.className = 'notice notice-' + n.kind;
    els.sidebarNotice.setAttribute('role', n.kind === 'error' ? 'alert' : 'status');
    els.sidebarNotice.textContent = n.text;
  }

  /* ---------- rendering ---------- */

  function renderSidebar() {
    var physical = [];
    var simBooted = [];
    var simIdle = [];
    app.devices.forEach(function (device) {
      if (device.kind === 'physical') physical.push(device);
      else if (device.viewable) simBooted.push(device);
      else simIdle.push(device);
    });
    var byName = function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh-CN'); };
    physical.sort(function (a, b) { return Number(b.viewable) - Number(a.viewable) || byName(a, b); });
    simBooted.sort(byName);
    simIdle.sort(byName);

    els.countPhysical.textContent = String(physical.length);
    els.countSimBooted.textContent = String(simBooted.length);
    els.countSimIdle.textContent = String(simIdle.length);

    els.listPhysical.replaceChildren.apply(els.listPhysical, physical.map(deviceRow));
    els.emptyPhysical.hidden = physical.length > 0;
    els.emptyPhysical.textContent = app.scanIssue && physical.length === 0 && app.devices.length === 0
      ? '暂时无法读取真机列表'
      : '未检测到真机，请用数据线连接 iPhone';

    els.listSimBooted.replaceChildren.apply(els.listSimBooted, simBooted.map(deviceRow));
    els.emptySimBooted.hidden = simBooted.length > 0;
    els.emptySimBooted.textContent = app.scanIssue && app.devices.length === 0
      ? '暂时无法读取模拟器列表'
      : '没有已启动的模拟器';

    els.listSimIdle.replaceChildren.apply(els.listSimIdle, simIdle.map(idleSimRow));
    els.emptySimIdle.hidden = simIdle.length > 0;
    els.emptySimIdle.textContent = app.scanIssue && app.devices.length === 0
      ? '暂时无法读取模拟器列表'
      : '没有可启动的 iPhone 模拟器';
  }

  function deviceRow(device) {
    var active = device.id === app.activeId;
    var metaParts = [device.model || 'iPhone'];
    if (device.kind === 'physical' && device.osVersion) metaParts.push('iOS ' + device.osVersion);
    if (device.kind === 'simulator' && device.runtime) metaParts.push(device.runtime);
    if (device.kind === 'physical' && device.transport) metaParts.push(device.transport);

    var viewable = Boolean(device.viewable);
    var statusText = device.kind === 'physical'
      ? (viewable ? '已连接' : '未连接')
      : (viewable ? '已启动' : (device.stateLabel || '未启动'));

    var content = [
      h('span', { class: 'device-item-icon' }, icon(device.kind === 'physical' ? 'phone' : 'sim')),
      h('span', { class: 'device-item-body' },
        h('span', { class: 'device-item-name', text: device.name, title: device.name }),
        h('span', { class: 'device-item-meta', text: metaParts.join(' · ') }),
        h('span', { class: 'device-status ' + (viewable ? 'device-status-ok' : 'device-status-off') },
          h('span', { class: 'status-dot', 'aria-hidden': 'true' }),
          statusText
        )
      )
    ];

    if (viewable) {
      return h('li', null,
        h('button', {
          type: 'button',
          class: 'device-item' + (active ? ' is-active' : ''),
          'aria-pressed': active ? 'true' : 'false',
          'aria-label': device.name + '，' + metaParts.join('，') + '，' + statusText,
          dataset: { deviceId: device.id },
          onclick: function () { selectDevice(device.id); }
        }, content)
      );
    }

    return h('li', null,
      h('div', { class: 'device-item is-disabled', 'aria-disabled': 'true' },
        h('span', { class: 'device-item-icon' }, icon(device.kind === 'physical' ? 'phone' : 'sim')),
        content[1]
      )
    );
  }

  function idleSimRow(device) {
    var booting = app.bootingId === device.id;
    var transitional = device.state === 'Booting' || device.state === 'Shutting Down' || device.state === 'Creating';
    var statusText = booting
      ? '正在启动'
      : device.state === 'Booting'
        ? '正在启动'
        : device.state === 'Shutting Down'
          ? '正在关闭'
          : device.state === 'Creating'
            ? '正在创建'
            : '未启动';
    var meta = [device.model || 'iPhone', device.runtime].filter(Boolean).join(' · ');
    var bootBtn = h('button', {
      type: 'button',
      class: 'btn-boot',
      dataset: { bootId: device.id },
      disabled: booting || transitional || !device.canBoot,
      'aria-label': '启动模拟器 ' + device.name,
      onclick: function () { bootSimulator(device.id); }
    }, booting ? h('span', { class: 'spinner spinner-sm', 'aria-hidden': 'true' }) : null, booting ? '启动中…' : '启动');

    return h('li', { class: 'device-row-idle' },
      h('div', { class: 'device-item is-static' },
        h('span', { class: 'device-item-icon' }, icon('sim')),
        h('span', { class: 'device-item-body' },
          h('span', { class: 'device-item-name', text: device.name, title: device.name }),
          h('span', { class: 'device-item-meta', text: meta }),
          h('span', { class: 'device-status device-status-off' },
            h('span', { class: 'status-dot', 'aria-hidden': 'true' }),
            statusText
          )
        )
      ),
      bootBtn
    );
  }

  function renderHeader() {
    var dev = activeDevice();
    if (!dev) {
      els.deviceName.textContent = app.loaded ? '未选择设备' : '正在扫描设备…';
      els.deviceBadge.hidden = true;
      els.deviceMeta.textContent = app.loaded
        ? (app.scanIssue && app.devices.length === 0 ? app.scanIssue : '在左侧选择一个已连接的 iPhone 设备即可查看画面')
        : '';
      return;
    }
    els.deviceName.textContent = dev.name;
    els.deviceBadge.hidden = false;
    els.deviceBadge.textContent = dev.kind === 'physical' ? '真机 · 已连接' : '模拟器 · 已启动';
    var parts = [dev.model || 'iPhone'];
    if (dev.kind === 'physical') {
      if (dev.osVersion) parts.push('iOS ' + dev.osVersion);
      if (dev.transport) parts.push(dev.transport);
    } else if (dev.runtime) {
      parts.push(dev.runtime);
    }
    els.deviceMeta.textContent = parts.join(' · ');
  }

  function renderToolbar() {
    els.autoToggle.disabled = !app.loaded;
    var on = Boolean(app.settings.autoRefresh);
    els.autoToggle.setAttribute('aria-checked', on ? 'true' : 'false');
    els.autoToggle.classList.toggle('is-on', on);
    els.intervalSelect.disabled = !app.loaded || !on;
    var value = INTERVALS.indexOf(app.settings.intervalMs) >= 0 ? String(app.settings.intervalMs) : '1000';
    els.intervalSelect.value = value;
    els.refreshBtn.disabled = !app.activeId;
    els.refreshBtn.classList.toggle('is-busy', app.fetching);
  }

  function renderScanInfo(scannedAt) {
    if (app.scanIssue) {
      els.scanInfo.textContent = app.scanIssue;
      els.scanInfo.classList.add('is-warning');
      return;
    }
    els.scanInfo.classList.remove('is-warning');
    if (!app.loaded) {
      els.scanInfo.textContent = '正在扫描设备…';
      return;
    }
    var connected = 0;
    app.devices.forEach(function (d) { if (d.viewable) connected += 1; });
    var stamp = scannedAt ? ' · 更新于 ' + timeFmt.format(new Date(scannedAt)) : '';
    els.scanInfo.textContent = '可查看设备 ' + connected + ' 台' + stamp;
  }

  function renderFrameState() {
    var dev = activeDevice();
    if (!dev) {
      els.phoneWrap.hidden = true;
      els.emptyState.hidden = false;
      var listFailed = Boolean(app.scanIssue) && app.devices.length === 0;
      els.emptyTitle.textContent = listFailed ? '无法读取设备列表' : '未检测到已连接的设备';
      els.emptyText.textContent = listFailed
        ? app.scanIssue
        : '连接 iPhone 真机，或在左侧「模拟器 · 未启动」里启动一台模拟器，然后选择它查看界面。';
      return;
    }
    els.emptyState.hidden = true;
    els.phoneWrap.hidden = false;
    els.screenImg.alt = dev.name + ' 的屏幕画面';

    var hasFrame = Boolean(app.frame.url);
    els.screenImg.hidden = !hasFrame;
    if (app.phase === 'error' && app.error) {
      els.frameOverlay.dataset.kind = 'error';
      els.overlayText.textContent = app.error.message || '截屏失败，请稍后重试';
      els.overlayDetail.textContent = app.error.detail || '';
      els.overlayDetail.hidden = !app.error.detail;
      els.retryBtn.hidden = false;
    } else if (hasFrame) {
      els.frameOverlay.dataset.kind = 'hidden';
      els.overlayDetail.hidden = true;
      els.retryBtn.hidden = true;
    } else {
      els.frameOverlay.dataset.kind = 'loading';
      els.overlayText.textContent = '正在获取画面…';
      els.overlayDetail.hidden = true;
      els.retryBtn.hidden = true;
    }
  }

  function renderStatus() {
    if (!app.loaded) {
      els.statusText.textContent = '正在准备…';
      return;
    }
    if (!app.activeId) {
      els.statusText.textContent = '没有可查看的设备';
      return;
    }
    if (app.phase === 'error') {
      els.statusText.textContent = app.settings.autoRefresh ? '画面更新失败，稍后自动重试' : '画面更新失败，可点击「重试」或「刷新画面」';
      return;
    }
    if (app.phase === 'loading' || !app.frame.url) {
      els.statusText.textContent = '正在获取首帧画面…';
      return;
    }
    var time = timeFmt.format(new Date(app.frame.capturedAt));
    var size = app.frame.width && app.frame.height ? ' · ' + app.frame.width + '×' + app.frame.height : '';
    var cost = app.frame.elapsedMs ? ' · 截屏耗时 ' + (app.frame.elapsedMs / 1000).toFixed(1) + ' 秒' : '';
    if (app.fetching) {
      els.statusText.textContent = '正在更新画面… 最近更新 ' + time + size + cost;
    } else if (!app.settings.autoRefresh) {
      els.statusText.textContent = '已暂停自动刷新 · 最近更新 ' + time + size + cost;
    } else {
      els.statusText.textContent = '最近更新 ' + time + size + cost;
    }
  }

  /* ---------- overview ---------- */

  function applyOverview(data) {
    app.loaded = true;
    app.devices = Array.isArray(data.devices) ? data.devices : [];
    var prevActive = app.activeId;
    var prevSettings = app.settings;
    var state = data.state || {};
    app.settings = {
      autoRefresh: state.autoRefresh !== false,
      intervalMs: Number.isFinite(state.intervalMs) ? state.intervalMs : 1000
    };
    app.activeId = state.activeId || null;

    var issues = [];
    if (data.sources && data.sources.simulators && !data.sources.simulators.ok) {
      issues.push(data.sources.simulators.message || '无法读取模拟器列表');
    }
    if (data.sources && data.sources.physical && !data.sources.physical.ok) {
      issues.push(data.sources.physical.message || '无法读取真机列表');
    }
    app.scanIssue = issues.length ? issues.join('；') : null;

    renderSidebar();
    renderHeader();
    renderToolbar();
    renderScanInfo(data.scannedAt);

    if (app.activeId !== prevActive) {
      switchActiveDevice();
    } else if (!app.activeId) {
      renderFrameState();
      renderStatus();
    } else if (app.settings.autoRefresh !== prevSettings.autoRefresh || app.settings.intervalMs !== prevSettings.intervalMs) {
      if (app.settings.autoRefresh) startLoop();
      else stopLoop(false);
      renderToolbar();
      renderStatus();
    }
  }

  function loadOverview(options) {
    var opts = options || {};
    if (app.scanning) return Promise.resolve();
    app.scanning = true;
    if (!opts.silent) els.rescanBtn.classList.add('is-spinning');
    return requestJson('/api/overview').then(function (data) {
      applyOverview(data);
    }).catch(function () {
      if (!app.loaded) {
        app.loaded = true;
        app.devices = [];
        app.activeId = null;
        app.scanIssue = '无法读取设备列表，请稍后重试';
        renderSidebar();
        renderHeader();
        renderToolbar();
        renderScanInfo(0);
        renderFrameState();
        renderStatus();
      } else if (!opts.silent) {
        showNotice('error', '刷新设备列表失败，请稍后重试');
      }
    }).finally(function () {
      app.scanning = false;
      els.rescanBtn.classList.remove('is-spinning');
    });
  }

  /* ---------- frame loop ---------- */

  function stopLoop(abortInFlight) {
    loopToken += 1;
    loopRunning = false;
    app.fetching = false;
    if (abortInFlight && frameAbort) {
      try { frameAbort.abort(); } catch (err) { /* ignore */ }
    }
    frameAbort = null;
  }

  function startLoop() {
    stopLoop(true);
    if (!app.activeId) return;
    if (document.visibilityState === 'hidden') return;
    var token = loopToken;
    loopRunning = true;
    (async function () {
      while (token === loopToken) {
        await loadFrame(token);
        if (token !== loopToken) return;
        if (!app.settings.autoRefresh) return;
        var wait = app.phase === 'error' ? Math.max(app.settings.intervalMs, 3000) : app.settings.intervalMs;
        await sleep(wait);
        if (token !== loopToken) return;
        if (document.visibilityState === 'hidden') return;
        if (!app.settings.autoRefresh) return;
      }
    })();
  }

  function preloadImage(url) {
    return new Promise(function (resolve, reject) {
      var probe = new Image();
      probe.onload = function () {
        resolve({ width: probe.naturalWidth || 0, height: probe.naturalHeight || 0 });
      };
      probe.onerror = function () { reject(new Error('image decode failed')); };
      probe.src = url;
    });
  }

  function applyFrameAspect() {
    var w = (app.frame.width > 0 ? app.frame.width : 1206);
    var h = (app.frame.height > 0 ? app.frame.height : 2622);
    els.phoneFrame.style.setProperty('--frame-w', String(w));
    els.phoneFrame.style.setProperty('--frame-h', String(h));
  }

  async function loadFrame(token) {
    var deviceId = app.activeId;
    if (!deviceId) return;
    var ctrl = new AbortController();
    frameAbort = ctrl;
    app.fetching = true;
    if (app.phase !== 'error' || app.frame.url) renderToolbar();
    renderStatus();

    try {
      var res = await fetch('/api/devices/' + encodeURIComponent(deviceId) + '/frame?t=' + Date.now(), {
        signal: ctrl.signal,
        cache: 'no-store'
      });
      if (token !== loopToken || deviceId !== app.activeId) return;
      if (!res.ok) {
        var info = { code: 'http_' + res.status, message: '截屏失败，请稍后重试', detail: '' };
        try {
          var body = await res.json();
          if (body && body.error && body.error.message) info = body.error;
        } catch (err) { /* ignore */ }
        var failure = new Error(info.message);
        failure.code = info.code;
        failure.detail = info.detail || '';
        throw failure;
      }
      var blob = await res.blob();
      if (token !== loopToken || deviceId !== app.activeId) return;
      var objectUrl = URL.createObjectURL(blob);
      var probe;
      try {
        probe = await preloadImage(objectUrl);
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        var bad = new Error('画面数据无法显示，请重试');
        bad.code = 'bad_image';
        throw bad;
      }
      if (token !== loopToken || deviceId !== app.activeId) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      var headerW = Number(res.headers.get('x-screen-width')) || 0;
      var headerH = Number(res.headers.get('x-screen-height')) || 0;
      var prevUrl = app.frame.url;
      app.frame = {
        url: objectUrl,
        capturedAt: Number(res.headers.get('x-captured-at')) || Date.now(),
        elapsedMs: Number(res.headers.get('x-capture-ms')) || 0,
        width: headerW || probe.width,
        height: headerH || probe.height
      };
      els.screenImg.src = objectUrl;
      var dev = activeDevice();
      if (dev) els.screenImg.alt = dev.name + ' 的屏幕画面';
      applyFrameAspect();
      if (prevUrl && prevUrl !== objectUrl) URL.revokeObjectURL(prevUrl);
      app.phase = 'ready';
      app.error = null;
    } catch (err) {
      if ((err && err.name === 'AbortError') || token !== loopToken || deviceId !== app.activeId) return;
      var wasError = app.phase === 'error';
      app.phase = 'error';
      app.error = {
        code: (err && err.code) || 'network_error',
        message: (err && err.message) || '截屏失败，请稍后重试',
        detail: (err && err.detail) || ''
      };
      if (!wasError) {
        announce('画面更新失败：' + app.error.message);
      }
      if (app.error.code === 'device_disconnected' || app.error.code === 'device_not_booted' || app.error.code === 'device_not_found') {
        loadOverview({ silent: true });
      }
    } finally {
      if (frameAbort === ctrl) frameAbort = null;
      if (token === loopToken) {
        app.fetching = false;
        renderFrameState();
        renderToolbar();
        renderStatus();
      }
    }
  }

  /* ---------- actions ---------- */

  function switchActiveDevice() {
    stopLoop(true);
    if (app.frame.url) URL.revokeObjectURL(app.frame.url);
    app.frame = { url: null, capturedAt: 0, elapsedMs: 0, width: 0, height: 0 };
    app.error = null;
    app.fetching = false;
    els.screenImg.hidden = true;
    els.screenImg.removeAttribute('src');
    els.phoneFrame.style.removeProperty('--frame-w');
    els.phoneFrame.style.removeProperty('--frame-h');
    app.phase = app.activeId ? 'loading' : 'idle';
    renderFrameState();
    renderToolbar();
    renderStatus();
    var dev = activeDevice();
    if (dev) announce('已切换到 ' + dev.name);
    if (app.activeId) startLoop();
  }

  function selectDevice(deviceId) {
    if (deviceId === app.activeId && app.phase !== 'error') return;
    requestJson('/api/selection', { method: 'POST', body: { deviceId: deviceId } }).then(function (data) {
      clearNotice();
      applyOverview(data);
    }).catch(function (err) {
      showNotice('error', err.message || '切换设备失败');
      loadOverview({ silent: true });
    });
  }

  function scheduleFastPoll() {
    clearTimeout(fastPollTimer);
    var remaining = 10;
    var tick = function () {
      if (remaining <= 0 || document.visibilityState === 'hidden') return;
      remaining -= 1;
      loadOverview({ silent: true }).then(function () {
        if (remaining > 0) fastPollTimer = setTimeout(tick, 2000);
      });
    };
    fastPollTimer = setTimeout(tick, 2000);
  }

  function bootSimulator(deviceId) {
    if (app.bootingId) return;
    app.bootingId = deviceId;
    renderSidebar();
    showNotice('info', '正在启动模拟器，首次启动可能需要十几秒…');
    requestJson('/api/devices/' + encodeURIComponent(deviceId) + '/boot', { method: 'POST', body: {} }).then(function (data) {
      app.bootingId = null;
      if (data && data.pending) {
        showNotice('info', '模拟器仍在启动中，稍后会自动出现在「模拟器 · 已启动」里');
        scheduleFastPoll();
      } else {
        clearNotice();
      }
      applyOverview(data);
    }).catch(function (err) {
      app.bootingId = null;
      showNotice('error', err.message || '启动模拟器失败');
      renderSidebar();
      loadOverview({ silent: true });
    });
  }

  function updateSettings(patch) {
    return requestJson('/api/settings', { method: 'POST', body: patch }).then(function (data) {
      applyOverview(data);
      if (patch.autoRefresh === true) announce('已开启自动刷新');
      else if (patch.autoRefresh === false) announce('已暂停自动刷新');
      else if (patch.intervalMs) announce('刷新间隔已更新');
    }).catch(function (err) {
      showNotice('error', err.message || '保存刷新设置失败');
      loadOverview({ silent: true });
    });
  }

  function manualRefresh() {
    if (!app.activeId) return;
    announce('正在刷新画面');
    startLoop();
  }

  /* ---------- view state ---------- */

  function saveViewState() {
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify({
        sidebarScroll: els.deviceNav ? els.deviceNav.scrollTop : 0
      }));
    } catch (err) { /* ignore */ }
  }

  function restoreViewState() {
    try {
      var raw = localStorage.getItem(VIEW_STORAGE_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (els.deviceNav && saved && Number.isFinite(saved.sidebarScroll)) {
        els.deviceNav.scrollTop = saved.sidebarScroll;
      }
    } catch (err) { /* ignore */ }
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      stopLoop(false);
      saveViewState();
      return;
    }
    restoreViewState();
    loadOverview({ silent: true }).then(function () {
      if (app.activeId && app.settings.autoRefresh && !loopRunning) startLoop();
    });
  }

  function bindEvents() {
    els.rescanBtn.addEventListener('click', function () {
      loadOverview({ silent: false });
    });
    els.autoToggle.addEventListener('click', function () {
      updateSettings({ autoRefresh: !app.settings.autoRefresh });
    });
    els.intervalSelect.addEventListener('change', function () {
      var value = Number(els.intervalSelect.value);
      if (Number.isFinite(value)) updateSettings({ intervalMs: value });
    });
    els.refreshBtn.addEventListener('click', manualRefresh);
    els.retryBtn.addEventListener('click', manualRefresh);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', function () {
      saveViewState();
      stopLoop(false);
      if (themeSub && typeof themeSub.dispose === 'function') {
        try { themeSub.dispose(); } catch (err) { /* ignore */ }
      }
    }, { once: true });
    window.addEventListener('resize', function () { /* container queries handle layout */ });
  }

  function init() {
    setupTheme();
    bindEvents();
    restoreViewState();
    renderNotice();
    renderSidebar();
    renderHeader();
    renderToolbar();
    renderFrameState();
    renderStatus();
    loadOverview({ silent: false });
    overviewTimer = setInterval(function () {
      if (document.visibilityState === 'visible') loadOverview({ silent: true });
    }, 6000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
