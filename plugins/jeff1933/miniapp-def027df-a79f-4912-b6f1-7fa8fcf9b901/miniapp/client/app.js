(function () {
  'use strict';

  var STORAGE_KEY = 'totp2fa.activeAccountId';

  var els = {
    form: document.getElementById('code-form'),
    input: document.getElementById('secret-input'),
    clearBtn: document.getElementById('clear-btn'),
    resultCard: document.querySelector('.result-card'),
    resultSource: document.getElementById('result-source'),
    resultEmpty: document.getElementById('result-empty'),
    resultLoading: document.getElementById('result-loading'),
    resultError: document.getElementById('result-error'),
    resultCode: document.getElementById('result-code'),
    codeValue: document.getElementById('code-value'),
    progress: document.getElementById('code-progress'),
    countdownText: document.getElementById('countdown-text'),
    codeMeta: document.getElementById('code-meta'),
    copyBtn: document.getElementById('copy-btn'),
    copyStatus: document.getElementById('copy-status'),
    saveBtn: document.getElementById('save-btn'),
    saveForm: document.getElementById('save-form'),
    saveName: document.getElementById('save-name'),
    saveSubmit: document.getElementById('save-submit'),
    saveCancel: document.getElementById('save-cancel'),
    saveError: document.getElementById('save-error'),
    accountsCount: document.getElementById('accounts-count'),
    accountsEmpty: document.getElementById('accounts-empty'),
    accountsList: document.getElementById('accounts-list'),
    accountsError: document.getElementById('accounts-error')
  };

  var state = {
    source: null,
    result: null,
    clockOffset: 0,
    refreshing: false,
    accounts: [],
    activeAccountId: null,
    pendingDeleteId: null,
    deleteTimer: null,
    statusTimer: null,
    requestSeq: 0,
    lastCountdownText: '',
    lastEnding: null,
    saving: false,
    deleting: false
  };

  /* ----------------------------- small helpers ---------------------------- */

  function callApi(path, options) {
    options = options || {};
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, 10000);
    var headers = { accept: 'application/json' };
    if (options.body) headers['content-type'] = 'application/json';
    return fetch(path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body,
      signal: controller.signal,
      cache: 'no-store'
    }).then(
      function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            clearTimeout(timer);
            if (res.ok && data && data.ok === true) return data;
            var info = (data && data.error) || {};
            var err = new Error(info.message || '请求失败（' + res.status + '），请稍后重试。');
            err.code = info.code || 'HTTP_' + res.status;
            throw err;
          });
      },
      function () {
        clearTimeout(timer);
        var err = new Error('无法连接到本机服务，请稍后重试。');
        err.code = 'NETWORK_ERROR';
        throw err;
      }
    );
  }

  function readStoredActive() {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return null;
    }
  }

  function storeActive(id) {
    try {
      if (id) window.localStorage.setItem(STORAGE_KEY, id);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      /* storage may be unavailable; selection still works for this page */
    }
  }

  function formatCode(code) {
    var digits = code.length;
    if (digits === 6) return code.slice(0, 3) + ' ' + code.slice(3);
    if (digits === 8) return code.slice(0, 4) + ' ' + code.slice(4);
    if (digits === 7) return code.slice(0, 4) + ' ' + code.slice(4);
    return code;
  }

  function setResultView(view) {
    els.resultEmpty.hidden = view !== 'empty';
    els.resultLoading.hidden = view !== 'loading';
    els.resultError.hidden = view !== 'error';
    els.resultCode.hidden = view !== 'code';
  }

  function setCopyStatus(text, isError) {
    if (state.statusTimer) {
      clearTimeout(state.statusTimer);
      state.statusTimer = null;
    }
    els.copyStatus.textContent = text || '';
    els.copyStatus.classList.toggle('is-error', !!isError);
    if (text) {
      state.statusTimer = setTimeout(function () {
        els.copyStatus.textContent = '';
        els.copyStatus.classList.remove('is-error');
        state.statusTimer = null;
      }, 3200);
    }
  }

  function markInputInvalid(invalid) {
    if (invalid) els.input.setAttribute('aria-invalid', 'true');
    else els.input.removeAttribute('aria-invalid');
  }

  /* ------------------------------ result flow ----------------------------- */

  function requestCode(source, opts) {
    opts = opts || {};
    var isAuto = !!opts.auto;
    var seq = ++state.requestSeq;
    state.source = source;
    if (!isAuto) {
      state.result = null;
      state.refreshing = false;
      markInputInvalid(false);
      els.saveForm.hidden = true;
      els.saveError.hidden = true;
      setResultView('loading');
      setCopyStatus('', false);
    }
    var body = source.kind === 'account' ? { accountId: source.id } : { input: source.input };
    callApi('/api/code', { method: 'POST', body: JSON.stringify(body) }).then(
      function (data) {
        if (seq !== state.requestSeq) return;
        applyResult(data.result, source);
      },
      function (err) {
        if (seq !== state.requestSeq) return;
        showResultError(err.message || '生成验证码失败，请稍后重试。', err.code, source);
      }
    );
  }

  function applyResult(res, source) {
    state.result = res;
    state.refreshing = false;
    state.clockOffset = res.serverNow - Date.now();
    state.lastCountdownText = '';
    state.lastEnding = null;

    var name = '';
    if (source.kind === 'account') {
      name = res.accountName || '';
      if (!name) {
        var found = state.accounts.filter(function (item) {
          return item.id === source.id;
        })[0];
        if (found) name = found.name;
      }
    } else if (res.issuer || res.account) {
      name = [res.issuer, res.account].filter(Boolean).join(' · ');
    }
    if (name) {
      els.resultSource.textContent = name;
      els.resultSource.title = name;
      els.resultSource.hidden = false;
    } else {
      els.resultSource.hidden = true;
      els.resultSource.textContent = '';
    }

    els.resultError.hidden = true;
    els.resultError.textContent = '';
    els.codeValue.textContent = formatCode(res.code);

    var metaParts = [];
    if (res.issuer) metaParts.push(res.issuer);
    if (res.account) metaParts.push(res.account);
    metaParts.push(res.algorithm + ' · ' + res.digits + ' 位 · ' + res.period + ' 秒');
    els.codeMeta.textContent = metaParts.join(' · ');

    var savedId = res.savedAccountId || null;
    els.saveBtn.hidden = !(source.kind === 'manual' && !savedId);
    els.saveBtn.disabled = false;
    if (source.kind === 'manual') {
      els.saveForm.hidden = true;
      els.saveError.hidden = true;
    }

    state.activeAccountId = source.kind === 'account' ? source.id : null;
    storeActive(state.activeAccountId);
    renderAccounts();
    setResultView('code');
    updateCountdown(res.expiresAt - (Date.now() + state.clockOffset), res.periodMs);
  }

  function showResultError(message, code, source) {
    state.result = null;
    state.refreshing = false;
    els.resultSource.hidden = true;
    els.saveForm.hidden = true;
    els.saveError.hidden = true;
    els.resultError.textContent = message || '生成验证码失败，请稍后重试。';
    setResultView('error');
    setCopyStatus('', false);
    if (source && source.kind === 'manual' && /^(INPUT_|SECRET_|URI_|PARAMS_)/.test(String(code || ''))) {
      markInputInvalid(true);
    }
  }

  function updateCountdown(remainingMs, periodMs) {
    if (remainingMs < 0) remainingMs = 0;
    var totalSec = remainingMs / 1000;
    var showSec = Math.max(0, Math.ceil(totalSec));
    var periodSec = Math.max(1, Math.round(periodMs / 1000));
    if (Number(els.progress.max) !== periodSec) els.progress.max = periodSec;
    els.progress.value = Math.min(periodSec, totalSec);
    var ending = showSec <= 5;
    if (ending !== state.lastEnding) {
      state.lastEnding = ending;
      els.progress.classList.toggle('is-ending', ending);
      els.countdownText.classList.toggle('is-ending', ending);
    }
    var text = '剩余 ' + showSec + ' 秒';
    if (text !== state.lastCountdownText) {
      state.lastCountdownText = text;
      els.countdownText.textContent = text;
    }
  }

  function tick() {
    if (!state.result) return;
    var now = Date.now() + state.clockOffset;
    var remainingMs = state.result.expiresAt - now;
    if (remainingMs <= 0) {
      if (!state.refreshing) {
        state.refreshing = true;
        els.countdownText.textContent = '正在更新验证码…';
        els.countdownText.classList.remove('is-ending');
        els.progress.classList.remove('is-ending');
        state.lastCountdownText = '';
        state.lastEnding = null;
        if (state.source) requestCode(state.source, { auto: true });
      }
      return;
    }
    updateCountdown(remainingMs, state.result.periodMs);
  }

  /* --------------------------------- copy --------------------------------- */

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return legacyCopy(text);
        }
      );
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    try {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.setAttribute('aria-hidden', 'true');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(area);
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  /* -------------------------------- accounts ------------------------------ */

  function loadAccounts() {
    return callApi('/api/accounts').then(
      function (data) {
        state.accounts = Array.isArray(data.accounts) ? data.accounts : [];
        els.accountsError.hidden = true;
        els.accountsError.textContent = '';
        renderAccounts();
        return state.accounts;
      },
      function (err) {
        els.accountsError.textContent = err.message || '账户列表加载失败，请稍后重试。';
        els.accountsError.hidden = false;
        return null;
      }
    );
  }

  function resetPendingDelete() {
    state.pendingDeleteId = null;
    if (state.deleteTimer) {
      clearTimeout(state.deleteTimer);
      state.deleteTimer = null;
    }
  }

  function renderAccounts() {
    resetPendingDelete();
    var list = state.accounts;
    els.accountsCount.textContent = String(list.length);
    if (!list.length) {
      els.accountsEmpty.hidden = false;
      els.accountsList.hidden = true;
      els.accountsEmpty.textContent = '还没有保存的账户。生成验证码后点击“保存到本机”，下次打开就可以直接查看。';
      els.accountsList.textContent = '';
      return;
    }
    els.accountsEmpty.hidden = true;
    els.accountsList.hidden = false;
    els.accountsList.textContent = '';

    list.forEach(function (acc) {
      var isActive = acc.id === state.activeAccountId;
      var li = document.createElement('li');
      li.className = 'account-item' + (isActive ? ' is-active' : '');
      li.dataset.id = acc.id;
      if (isActive) li.setAttribute('aria-current', 'true');

      var main = document.createElement('div');
      main.className = 'account-main';
      var name = document.createElement('p');
      name.className = 'account-name';
      name.textContent = acc.name;
      var meta = document.createElement('p');
      meta.className = 'account-meta';
      if (isActive) {
        var mark = document.createElement('span');
        mark.className = 'current-mark';
        mark.textContent = '当前 · ';
        meta.appendChild(mark);
      }
      var metaParts = [];
      if (acc.issuer) metaParts.push(acc.issuer);
      if (acc.account) metaParts.push(acc.account);
      metaParts.push(acc.algorithm + ' · ' + acc.digits + ' 位 · ' + acc.period + ' 秒');
      meta.appendChild(document.createTextNode(metaParts.join(' · ')));
      main.appendChild(name);
      main.appendChild(meta);

      var actions = document.createElement('div');
      actions.className = 'account-actions';
      var selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'btn btn-secondary btn-sm';
      selectBtn.dataset.action = 'select';
      selectBtn.textContent = '查看验证码';
      selectBtn.setAttribute('aria-label', '查看验证码：' + acc.name);
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-ghost btn-sm btn-danger';
      delBtn.dataset.action = 'delete';
      delBtn.textContent = '删除';
      delBtn.setAttribute('aria-label', '删除：' + acc.name);
      actions.appendChild(selectBtn);
      actions.appendChild(delBtn);

      li.appendChild(main);
      li.appendChild(actions);
      els.accountsList.appendChild(li);
    });
  }

  function confirmDelete(button, id) {
    resetPendingDelete();
    state.pendingDeleteId = id;
    button.textContent = '确认删除';
    button.classList.remove('btn-ghost', 'btn-danger');
    button.classList.add('btn-danger-confirm');
    var acc = state.accounts.filter(function (a) {
      return a.id === id;
    })[0];
    button.setAttribute('aria-label', '确认删除：' + (acc ? acc.name : '该账户'));
    state.deleteTimer = setTimeout(function () {
      renderAccounts();
    }, 4000);
  }

  function deleteAccount(id) {
    if (state.deleting) return;
    state.deleting = true;
    els.accountsError.hidden = true;
    callApi('/api/accounts/' + encodeURIComponent(id), { method: 'DELETE' }).then(
      function () {
        state.deleting = false;
        state.accounts = state.accounts.filter(function (item) {
          return item.id !== id;
        });
        if (state.activeAccountId === id) {
          state.activeAccountId = null;
          storeActive(null);
        }
        if (state.source && state.source.kind === 'account' && state.source.id === id) {
          state.requestSeq++;
          state.source = null;
          state.result = null;
          state.refreshing = false;
          els.resultSource.hidden = true;
          setResultView('empty');
        }
        renderAccounts();
      },
      function (err) {
        state.deleting = false;
        renderAccounts();
        els.accountsError.textContent = err.message || '删除失败，请稍后重试。';
        els.accountsError.hidden = false;
      }
    );
  }

  /* -------------------------------- events -------------------------------- */

  els.form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var value = els.input.value.trim();
    markInputInvalid(false);
    if (!value) {
      showResultError('请先输入 2FA 密钥。', 'INPUT_EMPTY', { kind: 'manual' });
      markInputInvalid(true);
      els.input.focus();
      return;
    }
    requestCode({ kind: 'manual', input: value }, { auto: false });
  });

  els.input.addEventListener('input', function () {
    if (els.input.getAttribute('aria-invalid') === 'true') markInputInvalid(false);
  });

  els.input.addEventListener('keydown', function (ev) {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      if (typeof els.form.requestSubmit === 'function') els.form.requestSubmit();
      else els.form.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  });

  els.clearBtn.addEventListener('click', function () {
    els.input.value = '';
    markInputInvalid(false);
    els.input.focus();
    if (state.source && state.source.kind === 'manual') {
      state.requestSeq++;
      state.source = null;
      state.result = null;
      state.refreshing = false;
      els.resultSource.hidden = true;
      setResultView('empty');
      setCopyStatus('', false);
    }
  });

  els.copyBtn.addEventListener('click', function () {
    if (!state.result) return;
    var code = state.result.code;
    copyText(code).then(function (ok) {
      if (ok) setCopyStatus('已复制验证码 ' + formatCode(code), false);
      else setCopyStatus('复制失败，请手动选中验证码复制。', true);
    });
  });

  els.saveBtn.addEventListener('click', function () {
    if (!state.result || !state.source || state.source.kind !== 'manual') return;
    var res = state.result;
    var suggested = [res.issuer, res.account].filter(Boolean).join(' · ');
    if (!suggested) suggested = '我的账户';
    els.saveName.value = suggested.slice(0, 40);
    els.saveError.hidden = true;
    els.saveError.textContent = '';
    els.saveForm.hidden = false;
    els.saveName.focus();
    els.saveName.select();
  });

  els.saveCancel.addEventListener('click', function () {
    els.saveForm.hidden = true;
    els.saveError.hidden = true;
    els.saveBtn.focus();
  });

  els.saveForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (state.saving || !state.source || state.source.kind !== 'manual') return;
    var name = els.saveName.value.trim();
    state.saving = true;
    els.saveSubmit.disabled = true;
    els.saveError.hidden = true;
    callApi('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({ name: name, input: state.source.input })
    }).then(
      function (data) {
        state.saving = false;
        els.saveSubmit.disabled = false;
        els.saveForm.hidden = true;
        if (state.result) state.result.savedAccountId = data.account && data.account.id ? data.account.id : 'saved';
        els.saveBtn.hidden = true;
        setCopyStatus('已保存到本机', false);
        loadAccounts();
      },
      function (err) {
        state.saving = false;
        els.saveSubmit.disabled = false;
        els.saveError.textContent = err.message || '保存失败，请稍后重试。';
        els.saveError.hidden = false;
      }
    );
  });

  els.accountsList.addEventListener('click', function (ev) {
    var target = ev.target;
    var button = target && target.closest ? target.closest('button[data-action]') : null;
    if (!button) return;
    var item = button.closest('.account-item');
    if (!item) return;
    var id = item.dataset.id;
    var action = button.dataset.action;
    if (action === 'select') {
      var acc = state.accounts.filter(function (a) {
        return a.id === id;
      })[0];
      if (!acc) return;
      els.accountsError.hidden = true;
      requestCode({ kind: 'account', id: acc.id }, { auto: false });
      if (els.resultCard && typeof els.resultCard.scrollIntoView === 'function') {
        els.resultCard.scrollIntoView({ block: 'nearest' });
      }
    } else if (action === 'delete') {
      if (state.pendingDeleteId === id) {
        deleteAccount(id);
      } else {
        confirmDelete(button, id);
      }
    }
  });

  /* --------------------------------- theme -------------------------------- */

  function initTheme() {
    var hostUi = null;
    try {
      hostUi = window.miniapp && window.miniapp.host && window.miniapp.host.ui;
    } catch (e) {
      hostUi = null;
    }
    function apply(theme) {
      if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
      else document.documentElement.removeAttribute('data-theme');
    }
    if (hostUi && typeof hostUi.getState === 'function') {
      try {
        hostUi.getState().then(
          function (snapshot) {
            apply(snapshot && snapshot.theme);
          },
          function () {}
        );
        if (typeof hostUi.subscribe === 'function') {
          try {
            hostUi.subscribe(function (snapshot) {
              apply(snapshot && snapshot.theme);
            });
          } catch (e) {
            /* ignore subscription failures */
          }
        }
      } catch (e) {
        /* fall back to prefers-color-scheme in CSS */
      }
    }
  }

  /* ---------------------------------- init -------------------------------- */

  function init() {
    initTheme();
    setResultView('empty');
    setInterval(tick, 200);
    loadAccounts().then(function (accounts) {
      if (!accounts) return;
      var savedId = readStoredActive();
      var target = accounts.filter(function (a) {
        return a.id === savedId;
      })[0];
      if (target) {
        requestCode({ kind: 'account', id: target.id }, { auto: false });
      } else if (savedId) {
        storeActive(null);
      }
    });
  }

  init();
})();
