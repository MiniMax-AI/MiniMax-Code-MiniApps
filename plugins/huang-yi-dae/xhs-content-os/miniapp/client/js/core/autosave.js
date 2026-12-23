export function createAutosaveController({ delayMs = 800, save, onStateChange } = {}) {
  let timer = null;
  let dirty = false;
  let saving = false;
  let pendingSnapshot = null;
  let version = 0;

  function notify(status) {
    if (typeof onStateChange === 'function') onStateChange({ status, dirty, saving, version });
  }

  async function flush() {
    if (timer) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (!dirty || saving || pendingSnapshot === null) return true;
    const snapshot = pendingSnapshot;
    const snapshotVersion = version;
    saving = true;
    notify('saving');
    try {
      await save(snapshot);
      if (version === snapshotVersion) {
        dirty = false;
        pendingSnapshot = null;
        notify('saved');
      } else {
        notify('dirty');
      }
      return true;
    } catch (error) {
      notify('error');
      throw error;
    } finally {
      saving = false;
      if (dirty && version !== snapshotVersion) schedule(pendingSnapshot);
    }
  }

  function schedule(snapshot) {
    version += 1;
    dirty = true;
    pendingSnapshot = snapshot;
    notify('dirty');
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      void flush().catch(() => {});
    }, delayMs);
  }

  function reset() {
    if (timer) {
      window.clearTimeout(timer);
      timer = null;
    }
    dirty = false;
    pendingSnapshot = null;
    notify('saved');
  }

  return {
    schedule,
    flush,
    reset,
    isDirty: () => dirty,
    isSaving: () => saving,
  };
}
