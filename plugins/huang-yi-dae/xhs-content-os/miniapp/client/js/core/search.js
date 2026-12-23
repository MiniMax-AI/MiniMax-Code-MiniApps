export function createSearchController({ delayMs = 180, request, onStateChange } = {}) {
  let timer = null;
  let activeController = null;
  let sequence = 0;

  function notify(patch) {
    if (typeof onStateChange === 'function') onStateChange(patch);
  }

  function cancel() {
    sequence += 1;
    if (timer) window.clearTimeout(timer);
    timer = null;
    activeController?.abort();
    activeController = null;
  }

  async function run(query, requestSequence) {
    const controller = new AbortController();
    activeController = controller;
    notify({ status: 'loading', error: '' });
    try {
      const response = await request('/api/search?q=' + encodeURIComponent(query), { signal: controller.signal, cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) {
        const error = new Error(payload.error || 'HTTP ' + response.status);
        error.code = payload.error || 'HTTP ' + response.status;
        throw error;
      }
      if (requestSequence !== sequence) return;
      notify({
        status: 'success',
        results: Array.isArray(payload.results) ? payload.results : [],
        count: Number(payload.count) || 0,
        index: payload.index || null,
        error: '',
      });
    } catch (error) {
      if (error?.name === 'AbortError' || requestSequence !== sequence) return;
      notify({ status: 'error', error: error?.code || error?.message || 'search_failed' });
    } finally {
      if (requestSequence === sequence) activeController = null;
    }
  }

  function schedule(rawQuery) {
    cancel();
    const query = String(rawQuery || '').trim();
    const requestSequence = sequence;
    if (!query) {
      notify({ status: 'idle', results: [], count: 0, index: null, error: '' });
      return;
    }
    notify({ status: 'waiting', error: '' });
    timer = window.setTimeout(() => {
      timer = null;
      void run(query, requestSequence);
    }, delayMs);
  }

  return { schedule, cancel };
}
