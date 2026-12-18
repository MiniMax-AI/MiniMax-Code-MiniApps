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
    scanning: false,
    stream: { mode: 'idle', source: '', fps: 0, latencyMs: 0, samples: [] },
    screenshotSamples: [],
    screenshotFps: 0
  };

  var loopToken = 0;
  var loopRunning = false;
  var frameAbort = null;
  var screenshotWake = null;
  var screenshotKick = false;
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
    if (opts.keepalive) init.keepalive = true;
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
        ? (app.scanIssue && app.devices.length === 0 ? app.scanIssue : '在设备面板中选择一个已连接的 iPhone 设备即可查看画面')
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
        : '连接 iPhone 真机，或在设备面板中「模拟器 · 未启动」里启动一台模拟器，然后选择它查看界面。';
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
    } else if (!app.settings.autoRefresh) {
      els.frameOverlay.dataset.kind = 'paused';
      els.overlayText.textContent = '投屏已暂停';
      els.overlayDetail.textContent = '点击「刷新画面」获取当前画面';
      els.overlayDetail.hidden = false;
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
    var size = app.frame.width && app.frame.height ? ' · ' + app.frame.width + '×' + app.frame.height : '';
    if (!app.settings.autoRefresh) {
      if (app.fetching) {
        els.statusText.textContent = '实时投屏已暂停 · 正在刷新画面…';
      } else if (!app.frame.url) {
        els.statusText.textContent = '实时投屏已暂停 · 点击「刷新画面」获取画面';
      } else {
        var pausedTime = timeFmt.format(new Date(app.frame.capturedAt));
        var pausedCost = app.frame.elapsedMs ? ' · 截图耗时 ' + (app.frame.elapsedMs / 1000).toFixed(1) + ' 秒' : '';
        els.statusText.textContent = '实时投屏已暂停 · 最近更新 ' + pausedTime + size + pausedCost;
      }
      return;
    }
    if (app.stream.mode === 'connecting') {
      els.statusText.textContent = '正在连接 USB 实时画面…';
      return;
    }
    if (app.phase === 'loading' || !app.frame.url) {
      els.statusText.textContent = '正在获取首帧画面…';
      return;
    }
    if (app.stream.mode === 'live') {
      var source = app.stream.source === 'ffmpeg' ? 'FFmpeg MJPEG' : 'AVFoundation USB';
      var fps = app.stream.fps > 0 ? app.stream.fps.toFixed(1) + ' FPS' : '正在测帧率';
      var latency = Number.isFinite(app.stream.latencyMs) ? Math.round(app.stream.latencyMs) + ' ms' : '—';
      els.statusText.textContent = '实时投屏 · ' + source + ' · ' + fps + ' · 页面延迟 ' + latency + size;
      els.statusText.title = '页面延迟按后端收到帧到页面解码完成估算';
      return;
    }
    var time = timeFmt.format(new Date(app.frame.capturedAt));
    var cost = app.frame.elapsedMs ? ' · 截图耗时 ' + (app.frame.elapsedMs / 1000).toFixed(1) + ' 秒' : '';
    if (app.stream.mode === 'screenshot') {
      var interval = (app.settings.intervalMs / 1000).toFixed(app.settings.intervalMs % 1000 ? 1 : 0);
      var fallback = app.stream.fallback ? 'USB 视频不可用，截图回退' : '截图轮询';
      var measuredFps = app.screenshotFps > 0 ? ' · 实测 ' + app.screenshotFps.toFixed(1) + ' FPS' : '';
      els.statusText.textContent = fallback + measuredFps + ' · 等待间隔 ' + interval + ' 秒 · 最近更新 ' + time + size + cost;
    } else if (app.fetching) {
      els.statusText.textContent = '正在更新画面… 最近更新 ' + time + size + cost;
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
    } else {
      var autoChanged = app.settings.autoRefresh !== prevSettings.autoRefresh;
      var intervalChanged = app.settings.intervalMs !== prevSettings.intervalMs;
      if (autoChanged) {
        if (app.settings.autoRefresh) {
          startLoop();
        } else {
          stopLoop(true);
          app.stream = Object.assign({}, app.stream, { mode: 'paused', fps: 0, latencyMs: 0, samples: [] });
          app.error = null;
          app.fetching = false;
          if (!app.frame.url) app.phase = app.activeId ? 'paused' : 'idle';
        }
        renderFrameState();
        renderToolbar();
        renderStatus();
      } else if (intervalChanged) {
        app.screenshotSamples = [];
        app.screenshotFps = 0;
        // A live stream keeps its connection; only screenshot polling uses the interval.
        if (app.settings.autoRefresh && app.stream.mode === 'screenshot') kickScreenshotLoop();
        renderStatus();
      }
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

  function cancelScreenshotWait() {
    screenshotKick = false;
    if (!screenshotWake) return;
    var wake = screenshotWake;
    screenshotWake = null;
    wake();
  }

  function stopLoop(abortInFlight) {
    loopToken += 1;
    loopRunning = false;
    app.fetching = false;
    cancelScreenshotWait();
    if (abortInFlight && frameAbort) {
      try { frameAbort.abort(); } catch (err) { /* ignore */ }
    }
    frameAbort = null;
  }

  function waitScreenshotDelay(ms) {
    return new Promise(function (resolve) {
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (screenshotWake === finish) screenshotWake = null;
        resolve();
      };
      var timer = setTimeout(finish, ms);
      screenshotWake = finish;
    });
  }

  function kickScreenshotLoop() {
    if (!app.settings.autoRefresh || !loopRunning) return;
    screenshotKick = true;
    if (!screenshotWake) return;
    var wake = screenshotWake;
    screenshotWake = null;
    wake();
  }

  function startScreenshotLoop(token) {
    if (!app.settings.autoRefresh) return;
    (async function () {
      while (token === loopToken) {
        await loadFrame(token, { trackRate: true });
        if (token !== loopToken) return;
        if (!app.settings.autoRefresh) return;
        var wait = app.phase === 'error' ? Math.max(app.settings.intervalMs, 3000) : app.settings.intervalMs;
        // A manual refresh or completed gesture wakes the loop immediately once.
        if (!screenshotKick) await waitScreenshotDelay(wait);
        if (token !== loopToken || document.visibilityState === 'hidden' || !app.settings.autoRefresh) return;
        if (screenshotKick) screenshotKick = false;
      }
    })();
  }

  function startLoop() {
    stopLoop(true);
    if (!app.activeId || document.visibilityState === 'hidden') return;
    if (!app.settings.autoRefresh) {
      app.stream = { mode: 'paused', source: '', fps: 0, latencyMs: 0, samples: [], fallback: false, validated: false };
      app.fetching = false;
      if (!app.frame.url) app.phase = 'paused';
      renderFrameState();
      renderToolbar();
      renderStatus();
      return;
    }
    var token = loopToken;
    loopRunning = true;
    app.screenshotSamples = [];
    app.screenshotFps = 0;
    app.stream = { mode: 'connecting', source: '', fps: 0, latencyMs: 0, samples: [], fallback: false, validated: false };
    if (!app.frame.url) app.phase = 'loading';
    if (isUsbPhysical(activeDevice())) {
      startUsbStream(token);
      renderStatus();
      return;
    }
    app.stream.mode = 'screenshot';
    startScreenshotLoop(token);
  }

  function isUsbPhysical(device) {
    return Boolean(device && device.kind === 'physical' && device.transport === 'USB');
  }

  function concatBytes(left, right) {
    var joined = new Uint8Array(left.length + right.length);
    joined.set(left, 0);
    joined.set(right, left.length);
    return joined;
  }

  function indexOfBytes(buffer, pattern, from) {
    for (var i = from || 0; i <= buffer.length - pattern.length; i += 1) {
      var found = true;
      for (var j = 0; j < pattern.length; j += 1) {
        if (buffer[i + j] !== pattern[j]) { found = false; break; }
      }
      if (found) return i;
    }
    return -1;
  }

  function ascii(buffer) {
    var text = '';
    for (var i = 0; i < buffer.length; i += 1) text += String.fromCharCode(buffer[i]);
    return text;
  }

  function parseMultipartFrames(buffer) {
    var boundary = new Uint8Array([45, 45, 102, 114, 97, 109, 101, 13, 10]);
    var separator = new Uint8Array([13, 10, 13, 10]);
    var frames = [];
    while (buffer.length) {
      var start = indexOfBytes(buffer, boundary, 0);
      if (start < 0) {
        var keep = Math.max(0, buffer.length - boundary.length + 1);
        return { buffer: buffer.slice(keep), frames: frames };
      }
      if (start > 0) buffer = buffer.slice(start);
      var headerEnd = indexOfBytes(buffer, separator, boundary.length);
      if (headerEnd < 0) return { buffer: buffer, frames: frames };
      var headerText = ascii(buffer.slice(boundary.length, headerEnd));
      var headers = {};
      headerText.split('\r\n').forEach(function (line) {
        var split = line.indexOf(':');
        if (split > 0) headers[line.slice(0, split).trim().toLowerCase()] = line.slice(split + 1).trim();
      });
      var length = Number(headers['content-length']);
      var bodyStart = headerEnd + separator.length;
      if (!Number.isFinite(length) || length < 4 || length > 8 * 1024 * 1024) {
        buffer = buffer.slice(boundary.length);
        continue;
      }
      if (buffer.length < bodyStart + length + 2) return { buffer: buffer, frames: frames };
      frames.push({ data: buffer.slice(bodyStart, bodyStart + length), headers: headers });
      buffer = buffer.slice(bodyStart + length + 2);
    }
    return { buffer: buffer, frames: frames };
  }

  async function validateStreamFrame(frame, token, deviceId) {
    var response = await fetch('/api/devices/' + encodeURIComponent(deviceId) + '/frame?source-check=' + Date.now(), {
      cache: 'no-store',
      signal: frameAbort ? frameAbort.signal : undefined
    });
    if (token !== loopToken || deviceId !== app.activeId) return;
    if (!response.ok) {
      var unavailable = new Error('无法核对 USB 视频源，已切换到截图回退');
      unavailable.code = 'stream_validation_failed';
      throw unavailable;
    }

    var stillUrl = URL.createObjectURL(await response.blob());
    var streamUrl = URL.createObjectURL(new Blob([frame.data], { type: 'image/jpeg' }));
    try {
      var images;
      try {
        images = await Promise.all([preloadImage(streamUrl), preloadImage(stillUrl)]);
      } catch (decodeError) {
        var badStreamFrame = new Error('image decode failed');
        badStreamFrame.code = 'frame_decode_failed';
        throw badStreamFrame;
      }
      var streamWidth = Number(frame.headers['x-screen-width']) || images[0].width;
      var streamHeight = Number(frame.headers['x-screen-height']) || images[0].height;
      var stillWidth = Number(response.headers.get('x-screen-width')) || images[1].width;
      var stillHeight = Number(response.headers.get('x-screen-height')) || images[1].height;
      var streamAspect = streamWidth / streamHeight;
      var stillAspect = stillWidth / stillHeight;
      if (!Number.isFinite(streamAspect) || !Number.isFinite(stillAspect) || Math.abs(streamAspect / stillAspect - 1) > 0.08) {
        var wrongOrientation = new Error('USB 视频方向与手机截图不一致，已切换到截图回退');
        wrongOrientation.code = 'stream_source_mismatch';
        throw wrongOrientation;
      }

      var canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 48;
      var context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('无法核对 USB 视频画面');
      var sample = function (image) {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image.element, 0, 0, canvas.width, canvas.height);
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      var streamPixels = sample(images[0]);
      var stillPixels = sample(images[1]);
      var difference = 0;
      for (var i = 0; i < streamPixels.length; i += 4) {
        var streamLuma = streamPixels[i] * 0.299 + streamPixels[i + 1] * 0.587 + streamPixels[i + 2] * 0.114;
        var stillLuma = stillPixels[i] * 0.299 + stillPixels[i + 1] * 0.587 + stillPixels[i + 2] * 0.114;
        difference += Math.abs(streamLuma - stillLuma);
      }
      var meanDifference = difference / (canvas.width * canvas.height);
      if (meanDifference > 38) {
        var wrongContent = new Error('USB 视频画面与手机截图不一致，已切换到截图回退');
        wrongContent.code = 'stream_source_mismatch';
        throw wrongContent;
      }
      if (token === loopToken && deviceId === app.activeId) app.stream.validated = true;
    } finally {
      URL.revokeObjectURL(streamUrl);
      URL.revokeObjectURL(stillUrl);
    }
  }

  async function showStreamFrame(frame, token, deviceId) {
    if (!app.stream.validated) await validateStreamFrame(frame, token, deviceId);
    if (token !== loopToken || deviceId !== app.activeId) return;
    var objectUrl = URL.createObjectURL(new Blob([frame.data], { type: 'image/jpeg' }));
    try {
      var probe = await preloadImage(objectUrl);
      if (token !== loopToken || deviceId !== app.activeId) { URL.revokeObjectURL(objectUrl); return; }
      var headers = frame.headers;
      var width = Number(headers['x-screen-width']) || probe.width;
      var height = Number(headers['x-screen-height']) || probe.height;
      var capturedAt = Number(headers['x-captured-at']) || Date.now();
      var previousUrl = app.frame.url;
      app.frame = { url: objectUrl, capturedAt: capturedAt, elapsedMs: 0, width: width, height: height };
      els.screenImg.src = objectUrl;
      var dev = activeDevice();
      if (dev) els.screenImg.alt = dev.name + ' 的屏幕画面';
      if (typeof els.screenImg.decode === 'function') {
        try { await els.screenImg.decode(); } catch (err) { /* image probe already confirmed it */ }
      }
      if (previousUrl && previousUrl !== objectUrl) URL.revokeObjectURL(previousUrl);
      var now = performance.now();
      app.stream.samples.push(now);
      app.stream.samples = app.stream.samples.filter(function (sample) { return now - sample <= 2000; });
      var span = app.stream.samples.length > 1 ? app.stream.samples[app.stream.samples.length - 1] - app.stream.samples[0] : 0;
      app.stream.fps = span > 0 ? (app.stream.samples.length - 1) * 1000 / span : 0;
      app.stream.latencyMs = Math.max(0, Date.now() - capturedAt);
      app.stream.source = headers['x-stream-source'] || app.stream.source;
      app.stream.mode = 'live';
      app.phase = 'ready';
      app.error = null;
      app.fetching = false;
      applyFrameAspect();
      renderFrameState();
      renderToolbar();
      renderStatus();
    } catch (err) {
      URL.revokeObjectURL(objectUrl);
      if (err && err.message === 'image decode failed') err.code = 'frame_decode_failed';
      throw err;
    }
  }

  async function startUsbStream(token) {
    var deviceId = app.activeId;
    var controller = new AbortController();
    var reader = null;
    frameAbort = controller;
    app.fetching = true;
    renderToolbar();
    renderStatus();
    try {
      var response = await fetch('/api/devices/' + encodeURIComponent(deviceId) + '/stream', { signal: controller.signal, cache: 'no-store' });
      if (token !== loopToken || deviceId !== app.activeId) return;
      if (!response.ok) {
        var body = await response.json().catch(function () { return null; });
        var info = body && body.error ? body.error : {};
        var failure = new Error(info.message || 'USB 视频流不可用');
        failure.code = info.code || 'stream_unavailable';
        throw failure;
      }
      if (!response.body || typeof response.body.getReader !== 'function') throw new Error('浏览器不支持视频流读取');
      app.stream.source = response.headers.get('x-stream-source') || '';
      reader = response.body.getReader();
      var buffer = new Uint8Array(0);
      var consecutiveDecodeFailures = 0;
      while (token === loopToken && deviceId === app.activeId) {
        var next = await reader.read();
        if (next.done) throw new Error('视频流已结束');
        buffer = concatBytes(buffer, next.value);
        var parsed = parseMultipartFrames(buffer);
        buffer = parsed.buffer;
        for (var i = 0; i < parsed.frames.length; i += 1) {
          try {
            await showStreamFrame(parsed.frames[i], token, deviceId);
            consecutiveDecodeFailures = 0;
          } catch (frameError) {
            // Ignore a brief bad frame during screen transitions; fall back only
            // after several consecutive frames remain undecodable.
            if (frameError && frameError.code === 'frame_decode_failed' && ++consecutiveDecodeFailures <= 3) continue;
            throw frameError;
          }
        }
      }
    } catch (err) {
      if ((err && err.name === 'AbortError') || token !== loopToken || deviceId !== app.activeId) return;
      controller.abort();
      if (reader) { try { await reader.cancel(); } catch (ignored) { /* stream already closed */ } }
      app.stream.mode = 'screenshot';
      app.stream.source = '';
      app.stream.fps = 0;
      app.stream.latencyMs = 0;
      app.stream.samples = [];
      app.stream.fallback = true;
      app.screenshotSamples = [];
      app.screenshotFps = 0;
      app.fetching = false;
      app.phase = app.frame.url ? 'ready' : 'loading';
      app.error = null;
      var fallbackReason = err && err.code === 'stream_source_mismatch' ? err.message
        : err && err.code === 'stream_validation_failed' ? err.message
        : err && err.message === 'image decode failed' ? 'USB 视频帧解码失败，已切换到截图回退'
        : err && err.message === '视频流已结束' ? 'USB 视频流中断，已切换到截图回退'
        : err && err.name === 'TypeError' ? 'USB 视频数据读取失败，已切换到截图回退'
        : 'USB 实时画面不可用，已切换到截图回退';
      announce(fallbackReason);
      renderFrameState();
      renderToolbar();
      renderStatus();
      startScreenshotLoop(token);
    } finally {
      if (frameAbort === controller) frameAbort = null;
    }
  }

  function preloadImage(url) {
    return new Promise(function (resolve, reject) {
      var probe = new Image();
      probe.onload = function () {
        resolve({ element: probe, width: probe.naturalWidth || 0, height: probe.naturalHeight || 0 });
      };
      probe.onerror = function () { reject(new Error('image decode failed')); };
      probe.src = url;
    });
  }

  function applyFrameAspect() {
    els.phoneFrame.classList.toggle("landscape", app.frame.width > app.frame.height);
    var w = (app.frame.width > 0 ? app.frame.width : 1206);
    var h = (app.frame.height > 0 ? app.frame.height : 2622);
    els.phoneFrame.style.setProperty('--frame-w', String(w));
    els.phoneFrame.style.setProperty('--frame-h', String(h));
  }

  async function loadFrame(token, options) {
    var opts = options || {};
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
      var previousCapturedAt = app.frame.capturedAt;
      var capturedAt = Number(res.headers.get('x-captured-at')) || Date.now();
      app.frame = {
        url: objectUrl,
        capturedAt: capturedAt,
        elapsedMs: Number(res.headers.get('x-capture-ms')) || 0,
        width: headerW || probe.width,
        height: headerH || probe.height
      };
      if (opts.trackRate && previousCapturedAt && capturedAt > previousCapturedAt) {
        // Keep enough history for slow intervals whose period exceeds five seconds.
        var statsWindow = Math.max(5000, app.settings.intervalMs * 3 + 2000);
        app.screenshotSamples.push(capturedAt);
        app.screenshotSamples = app.screenshotSamples.filter(function (sampleAt) { return capturedAt - sampleAt <= statsWindow; });
        var screenshotSpan = app.screenshotSamples.length > 1 ? app.screenshotSamples[app.screenshotSamples.length - 1] - app.screenshotSamples[0] : 0;
        app.screenshotFps = screenshotSpan > 0 ? (app.screenshotSamples.length - 1) * 1000 / screenshotSpan : 0;
      }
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
    disarm();
    stopLoop(true);
    if (app.frame.url) URL.revokeObjectURL(app.frame.url);
    app.frame = { url: null, capturedAt: 0, elapsedMs: 0, width: 0, height: 0 };
    app.error = null;
    app.fetching = false;
    els.screenImg.hidden = true;
    els.screenImg.removeAttribute('src');
    els.phoneFrame.style.removeProperty('--frame-w');
    els.phoneFrame.style.removeProperty('--frame-h');
    var paused = !app.settings.autoRefresh;
    app.stream = { mode: app.activeId && paused ? 'paused' : 'idle', source: '', fps: 0, latencyMs: 0, samples: [] };
    app.screenshotSamples = [];
    app.screenshotFps = 0;
    app.phase = app.activeId ? (paused ? 'paused' : 'loading') : 'idle';
    renderFrameState();
    renderToolbar();
    renderStatus();
    var dev = activeDevice();
    if (dev) announce('已切换到 ' + dev.name);
    // While paused, selecting another device must not capture a frame automatically.
    if (app.activeId && !paused) startLoop();
  }

  function selectDevice(deviceId) {
    $('devices').hidePopover();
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

  async function refreshFrameOnce() {
    if (!app.activeId) return;
    announce('正在刷新画面');
    await loadFrame(loopToken, { trackRate: false });
  }

  function manualRefresh() {
    if (!app.activeId) return;
    if (!app.settings.autoRefresh) {
      refreshFrameOnce();
      return;
    }
    if (app.stream.mode === 'live') {
      announce('实时投屏持续更新');
      return;
    }
    if (app.stream.mode === 'connecting') {
      announce('正在连接 USB 实时画面…');
      return;
    }
    if (app.stream.mode === 'screenshot' && loopRunning) {
      if (app.stream.fallback && isUsbPhysical(activeDevice())) {
        announce('正在重试 USB 实时画面…');
        startLoop();
        return;
      }
      announce('正在刷新画面');
      kickScreenshotLoop();
      return;
    }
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
      stopLoop(true);
      saveViewState();
      return;
    }
    restoreViewState();
    loadOverview({ silent: true }).then(function () {
      if (app.activeId && app.settings.autoRefresh && !loopRunning) startLoop();
    });
  }

  let key, pending=false, drag, toast, generation=0;
  let revokeRequest = null;
  function hint(text){
    clearTimeout(toast); $('hint').hidden=false; $('hint').textContent=text;
    toast=setTimeout(()=>$('hint').hidden=true,4200);
  }
  function disarm(){
    generation++; key=null; drag=null;
    $('control').textContent='开启控制'; $('control').setAttribute('aria-pressed','false');
    els.phoneFrame.classList.remove('armed');
  }
  function revokeControl(options){
    const opts=options||{};
    const token=key;
    const deviceId=app.activeId;
    if(!token) return Promise.resolve();
    disarm();
    $('hint').hidden=true;
    const request=requestJson('/api/input',{method:'POST',keepalive:!!opts.keepalive,body:{action:'disable',deviceId,token}})
      .catch(function(){})
      .finally(function(){if(revokeRequest===request)revokeRequest=null;});
    revokeRequest=request;
    return request;
  }
  async function input(action,extra={}){
    if(action==='enable' && revokeRequest){
      try{await revokeRequest;}catch(e){/* revocation failure leaves the UI disarmed */}
    }
    if(pending || document.hidden) return;
    const gen=generation;
    const wasLive=app.stream.mode==='live';
    const beforeCapturedAt=app.frame.capturedAt;
    pending=true;
    const body={action,deviceId:app.activeId,token:key,capturedAt:app.frame.capturedAt,...extra};
    if(action==='enable') $('control').textContent='连接中…';
    else hint('正在执行…');
    try {
      const result=await requestJson('/api/input',{method:'POST',body});
      if(gen!==generation) return;
      if(action==='enable'){
        key=result.token; $('control').textContent='控制中'; $('control').setAttribute('aria-pressed','true');
        els.phoneFrame.classList.add('armed'); hint('已连接真机，可点击、拖动或滚动。再次点击「控制中」退出');
        return;
      }
      $('hint').hidden=true;
      if(wasLive || app.stream.mode==='live'){
        // Keep the same stream connection; just wait for the next real video frame.
        for(let i=0;i<40 && gen===generation && app.frame.capturedAt<=beforeCapturedAt;i++)await sleep(30);
        if(gen===generation && app.stream.mode!=='live' && app.settings.autoRefresh) kickScreenshotLoop();
      }else if(app.settings.autoRefresh){
        kickScreenshotLoop();
      }
    }catch(e){
      if(gen===generation){
        if(!e.message.includes('返回按钮'))disarm();
        hint(e.message);
      }
    }finally{pending=false;}
  }
  function bindEvents() {
    const img=els.screenImg, panel=$('devices');
    $('menu').onclick=()=>{if(!panel.matches(':popover-open')) panel.scrollTop=0;};
    $('control').onclick=()=>{
      if(key){revokeControl();return;}
      if(pending) return hint('控制请求正在执行，请稍候');
      if(activeDevice()?.kind!=='physical') return hint('请选择真机，模拟器目前仅支持查看');
      if(app.phase!=='ready') return hint('请等待真机画面加载');
      input('enable');
    };
    $('full').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{hint('当前窗口不支持全屏');}};
    $('bare').onchange=()=>document.body.classList.toggle('bare',$('bare').checked);
    const zoom=$('zoom');
    function scale(step){zoom.selectedIndex=step===0?2:Math.max(0,Math.min(zoom.options.length-1,zoom.selectedIndex+step));zoom.onchange();hint(step===0?'适应窗口':Math.round(zoom.value*100)+'%');}
    $('out').onclick=()=>scale(-1);$('plus').onclick=()=>scale(1);$('fit').onclick=()=>scale(0);
    $('refresh').onclick=manualRefresh;
    $('fold').onclick=()=>{const folded=$('rail').classList.toggle('folded');const text=folded?'展开':'收起';$('fold').querySelector('span').textContent=text;$('fold').title=text+'工具栏';$('fold').setAttribute('aria-label',$('fold').title);};
    function allowed(){if(!key){hint('请先点击右上角「开启控制」');return false;}if(pending||app.phase!=='ready'||!app.frame.url){hint('请等待画面更新');return false;}return true;}
    const vectors={left:[-.6,0],right:[.6,0],up:[0,-.6],down:[0,.6]};
    for(const name of ['back','home',...Object.keys(vectors)])$(name).onclick=()=>{if(!allowed())return;const v=vectors[name];input(v?'swipe':name,{x:.5,y:.5,shortcut:true,dx:v?.[0],dy:v?.[1]});};
    document.addEventListener('fullscreenchange',()=>{const label=document.fullscreenElement?'退出全屏':'进入全屏';$('full').title=label;$('full').setAttribute('aria-label',label);if(document.fullscreenElement)hint('按 Esc 退出全屏');});
    window.addEventListener('keydown',e=>{if(!(e.metaKey||e.ctrlKey)||!['-','=','+','0'].includes(e.key))return;e.preventDefault();scale(e.key==='0'?0:e.key==='-'?-1:1);});
    $('zoom').onchange=()=>{$('out').disabled=zoom.selectedIndex===0;$('plus').disabled=zoom.selectedIndex===zoom.options.length-1;els.phoneFrame.style.setProperty('--zoom',$('zoom').value);requestAnimationFrame(()=>{const wrap=$('phoneWrap');wrap.scrollLeft=(wrap.scrollWidth-wrap.clientWidth)/2;wrap.scrollTop=0;});};
    document.addEventListener('visibilitychange',()=>{if(document.hidden)revokeControl();});
    document.addEventListener('keydown',e=>{if(e.key==='Escape' && document.fullscreenElement)document.exitFullscreen();});
    let dismiss=false;
    document.addEventListener('pointerdown',()=>{dismiss=panel.matches(':popover-open');},true);
    function point(e){const r=img.getBoundingClientRect();const unit=v=>Math.max(0,Math.min(1,v));return {x:unit((e.clientX-r.left)/r.width),y:unit((e.clientY-r.top)/r.height)};}
    img.onpointerdown=e=>{
      if(panel.matches(':popover-open') || dismiss || !e.isPrimary || e.button!==0 || !allowed())return;
      e.preventDefault();img.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,start:point(e),time:Date.now(),x:e.clientX,y:e.clientY};
    };
    img.onpointercancel=img.onlostpointercapture=()=>drag=null;
    img.onpointerup=e=>{
      if(!drag || drag.id!==e.pointerId || !key)return;
      const d=drag,end=point(e);drag=null;
      const dist=Math.hypot(e.clientX-d.x,e.clientY-d.y);
      if(dist<7){if(Date.now()-d.time>550)return hint('当前不支持长按');input('tap',d.start);}
      else input('swipe',{...d.start,dx:end.x-d.start.x,dy:end.y-d.start.y});
    };
    let last=0;
    window.addEventListener('wheel',e=>{
      const rect=img.getBoundingClientRect();
      if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom||(!e.deltaY&&!e.deltaX))return;
      if(panel.matches(':popover-open') || e.ctrlKey)return;if(!key){if(zoom.value<=1)hint('请先点击右上角「开启控制」');return;}
      e.preventDefault();const gap=Date.now()-last;last=Date.now();
      if(gap<220 && Date.now()-(img.lastWheel||0)<650 || pending || app.phase!=='ready')return;
      img.lastWheel=Date.now();const horizontal=Math.abs(e.deltaX)>Math.abs(e.deltaY);
      input('swipe',{...point(e),dx:horizontal?-Math.sign(e.deltaX)*.45:0,dy:horizontal?0:-Math.sign(e.deltaY)*.38});
    },{capture:true,passive:false});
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
      revokeControl({ keepalive: true });
      saveViewState();
      stopLoop(true);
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
