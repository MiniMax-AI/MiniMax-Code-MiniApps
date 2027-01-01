(() => {
  'use strict';
  const api = window.miniapp;
  const subscriptions = [];
  let queue = Promise.resolve();
  let started = false;
  const zh = () => document.documentElement.lang.startsWith('zh');
  const key = () => `cutline:view:${runtime.projectId}:${project.sequence || 'main'}`;
  async function post(route, body, signal) {
    const response = await fetch('/api/cutline/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Cutline request failed');
    return data;
  }
  function notify(message) {
    if (!api || !document.hidden || !window.Notification) return;
    const denied = () => toast(zh() ? '可在插件设置中开启 Cutline 通知' : 'Enable Cutline notifications in plugin settings.');
    try {
      if (Notification.permission !== 'granted') return denied();
      const body = zh() ? (message === 'Export complete' ? '导出完成' : '转录完成') : message;
      const notice = new Notification('Cutline', { body });
      notice.addEventListener('error', denied);
      notice.addEventListener('click', () => api.window?.focus?.().catch(() => {}));
    } catch { denied(); }
  }
  window.cutlineTranscribe = async ({ src, language, signal }) => {
    const result = await post('transcribe', { src, language }, signal);
    if (!result.words.length) throw new Error(zh() ? '没有识别到语音' : 'No speech detected');
    return result;
  };
  function confirmReplacement(name) {
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      const question = document.createElement('p');
      question.textContent = zh() ? `用「${name}」替换当前序列的已有字幕？` : `Replace this sequence’s captions with “${name}”?`;
      dialog.append(question);
      for (const [value, label] of [['cancel', zh() ? '取消' : 'Cancel'], ['replace', zh() ? '替换字幕' : 'Replace captions']]) {
        const button = document.createElement('button');
        button.className = 'btn';
        button.textContent = label;
        button.onclick = () => dialog.close(value);
        dialog.append(button);
      }
      dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'replace'); }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  async function accept(file, pid) {
    if (!await flushSaveBeforeSwitch()) return;
    if (pid !== runtime.projectId) throw new Error('Project changed');
    const stillCurrent = captureCaptionTarget();
    const data = await post('open', { path: file.path, project: pid });
    if (pid !== runtime.projectId) throw new Error('Project changed');
    if (typeof data.text === 'string') {
      const C = FableCutCaptions, style = C.DEFAULT_STYLE;
      const { chars, lines } = C.metrics(style, project.width, project.height);
      const list = C.parse(data.text);
      if (!list.length || list.length > 10000) throw new Error('Expected 1–10000 subtitle cues');
      if (!stillCurrent()) throw new Error(T('Caption destination changed. Please import again.'));
      if (project.clips.some(C.isCaption) && !await confirmReplacement(file.name)) return;
      if (!stillCurrent()) throw new Error(T('Caption destination changed. Please import again.'));
      placeCaptions(C.fit(list, chars, lines), style, file.name);
    } else if (data.imported) {
      await syncFromServer(false, { now: true });
      toast((zh() ? '已导入 ' : 'Imported ') + file.name);
    }
  }
  function start() {
    if (!api || started) return;
    started = true;
    const error = e => toast(e?.code === 'PERMISSION_DENIED'
      ? (zh() ? '请在插件设置中开启对应权限' : 'Enable the permission in plugin settings.')
      : e?.message || 'Cutline could not open this file');
    try {
      const view = JSON.parse(sessionStorage.getItem(key()));
      if (view && Number.isFinite(view.time) && Number.isFinite(view.pps)) {
        setZoom(view.pps);
        setTime(view.time);
        ensurePlayheadVisible();
      }
    } catch { /* Storage may be disabled. */ }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      void flushSave().catch(error);
      try { sessionStorage.setItem(key(), JSON.stringify({ time: state.time, pps: state.pps })); } catch { }
    });
    try {
      subscriptions.push(api.host?.ui?.subscribe?.(({ theme, language }) => {
        document.documentElement.dataset.theme = theme;
        if (!localStorage.getItem('fablecut-locale')) window.I18n?.setLocale(language.startsWith('zh') ? 'zh-CN' : 'en', { persist: false });
      }, { onError: error }));
      if (api.capabilities?.has('files.subscribe') !== false) {
        subscriptions.push(api.files?.subscribe?.(({ files }) => {
          const pid = runtime.projectId;
          for (const file of files) queue = queue.then(() => accept(file, pid)).catch(error);
        }, { onError: error }));
      }
    } catch (e) { error(e); }
    addEventListener('pagehide', () => subscriptions.forEach(sub => sub?.dispose()), { once: true });
  }
  window.cutlineHost = { start, notify };
})();
