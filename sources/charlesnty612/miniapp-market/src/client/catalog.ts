import { MarketApiError, toMarketApiError } from './api.ts';
import type { MarketApi } from './api.ts';
import type { CatalogSnapshot, PreviewInput, ResourceState, SourceRevision } from './types.ts';

const MAX_REMOTE_REQUESTS = 3;
const CACHE_TTL_MS = 15 * 60_000;
const priority = { preview: 0, detail: 1, catalog: 2, git: 2, icon: 3 };
type Kind = keyof typeof priority;

type Job = {
  kind: Kind;
  start: () => void;
  cancel: (error: MarketApiError) => void;
};

function cancelled() {
  return new MarketApiError('REQUEST_CANCELLED', 'The request was cancelled');
}

function staleCatalog() {
  return new MarketApiError('STALE_CATALOG', 'The community catalog changed. Refresh and try again.', 409);
}

function createRequestQueue() {
  const pending: Job[] = [];
  const running = new Set<Job>();
  let disposed = false;

  function pump() {
    if (disposed) return;
    while (running.size < MAX_REMOTE_REQUESTS) {
      const iconActive = [...running].some((job) => job.kind === 'icon');
      const index = pending.findIndex((job) => job.kind !== 'icon' || !iconActive);
      if (index < 0) break;
      const [job] = pending.splice(index, 1);
      running.add(job);
      job.start();
    }
  }

  function run<T>(kind: Kind, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (disposed || signal?.aborted) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let finished = false;

      function release() {
        if (finished) return false;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const index = pending.indexOf(job);
        if (index >= 0) pending.splice(index, 1);
        running.delete(job);
        pump();
        return true;
      }

      function onAbort() {
        job.cancel(cancelled());
      }

      const job: Job = {
        kind,
        cancel(error) {
          if (finished) return;
          controller.abort(error);
          if (release()) reject(error);
        },
        start() {
          timer = setTimeout(
            () => job.cancel(new MarketApiError('REQUEST_TIMEOUT', 'The request timed out')),
            kind === 'preview' ? 180_000 : 60_000,
          );
          Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return work(controller.signal);
          }).then((result) => {
            if (release()) resolve(result);
          }, (error: unknown) => {
            if (release()) reject(toMarketApiError(error));
          });
        },
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      pending.push(job);
      pending.sort((left, right) => priority[left.kind] - priority[right.kind]);
      pump();
    });
  }

  return {
    run,
    dispose() {
      disposed = true;
      for (const job of [...running, ...pending]) job.cancel(cancelled());
    },
  };
}

function withScope(scope: AbortSignal, signal?: AbortSignal) {
  return signal ? AbortSignal.any([scope, signal]) : scope;
}

function fresh(snapshot: CatalogSnapshot) {
  if (snapshot.cacheMiss || snapshot.staleWarning || !snapshot.lastSyncAt) return false;
  return Date.now() - Date.parse(snapshot.lastSyncAt) < CACHE_TTL_MS;
}

export function createCatalogResources(
  api: Pick<MarketApi, 'catalog' | 'detail' | 'icon' | 'git' | 'preview'>,
  onChange: () => void,
) {
  const queue = createRequestQueue();
  let state: ResourceState<CatalogSnapshot> = { phase: 'idle', data: null, error: null, requestId: 0 };
  let active: { controller: AbortController; promise: Promise<void> } | null = null;
  let sourceRevision: SourceRevision | null = null;
  let sourceScope = new AbortController();
  let snapshotScope = new AbortController();
  let disposed = false;

  function setSource(source: SourceRevision | null) {
    if (source === sourceRevision) return;
    sourceScope.abort();
    sourceScope = new AbortController();
    sourceRevision = source;
  }

  function publish(next: ResourceState<CatalogSnapshot>) {
    if (next.data) setSource(next.data.sourceRevision);
    if (state.data?.sourceRevision !== next.data?.sourceRevision
      || state.data?.snapshotRevision !== next.data?.snapshotRevision) {
      snapshotScope.abort();
      snapshotScope = new AbortController();
    }
    state = next;
    onChange();
  }

  function settle(data: CatalogSnapshot, requestId: number) {
    publish({
      phase: data.staleWarning ? 'stale' : 'ready',
      data,
      error: null,
      requestId,
    });
  }

  function load(force = false): Promise<void> {
    if (disposed) return Promise.resolve();
    if (!force && active) return active.promise;
    if (!force && state.phase === 'ready' && fresh(state.data)) return Promise.resolve();

    active?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const requestId = state.requestId + 1;
    const current = () => !disposed && !signal.aborted && state.requestId === requestId;
    const read = (mode: 'cacheOnly' | 'sync' | 'refresh') =>
      queue.run('catalog', (remoteSignal) => api.catalog(mode, remoteSignal), signal);
    const promise = Promise.resolve().then(async () => {
      if (!current()) return;
      try {
        if (!force) {
          const cached = await read('cacheOnly');
          if (!current()) return;
          if (fresh(cached)) {
            settle(cached, requestId);
            return;
          }
          setSource(cached.sourceRevision);
          publish({ phase: 'loading', data: cached.cacheMiss ? null : cached, error: null, requestId });
        }
        const result = await read(force ? 'refresh' : 'sync');
        if (!current()) return;
        if (result.cacheMiss) throw new MarketApiError('INVALID_RESPONSE', 'Sync did not return a catalog');
        settle(result, requestId);
      } catch (cause) {
        if (!current()) return;
        const error = toMarketApiError(cause);
        const { data } = state;
        publish(data === null
          ? { phase: 'error', data, error, requestId }
          : { phase: 'stale', data, error, requestId });
      } finally {
        if (current()) active = null;
      }
    });

    active = { controller, promise };
    publish({ phase: 'loading', data: state.data, error: null, requestId });
    return promise;
  }

  function stopLoading() {
    active?.controller.abort();
    active = null;
    return state.requestId + 1;
  }

  function invalidate(source?: SourceRevision) {
    if (disposed || (source !== undefined && source === sourceRevision)) return;
    const requestId = stopLoading();
    setSource(source ?? null);
    publish({ phase: 'idle', data: null, error: null, requestId });
  }

  function suspend() {
    if (!active || disposed) return;
    const requestId = stopLoading();
    const { data } = state;
    publish(data === null
      ? { phase: 'idle', data, error: null, requestId }
      : { phase: 'stale', data, error: null, requestId });
  }

  async function readSnapshot<T>(
    kind: 'detail' | 'icon',
    source: SourceRevision,
    read: (snapshot: NonNullable<CatalogSnapshot['snapshotRevision']>, signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const snapshot = state.data?.snapshotRevision;
    if (source !== state.data?.sourceRevision || !snapshot) throw staleCatalog();
    const scope = withScope(snapshotScope.signal, signal);
    const result = await queue.run(kind, (remoteSignal) => read(snapshot, remoteSignal), scope);
    if (scope.aborted) throw cancelled();
    return result;
  }

  return {
    get state() { return state; },
    load,
    invalidate,
    suspend,
    detail(pluginId: string, source: SourceRevision, signal?: AbortSignal, cacheOnly = false) {
      return readSnapshot('detail', source,
        (snapshot, remoteSignal) => api.detail(pluginId, source, snapshot, remoteSignal, cacheOnly), signal);
    },
    icon(pluginId: string, source: SourceRevision, signal?: AbortSignal) {
      return readSnapshot('icon', source,
        (snapshot, remoteSignal) => api.icon(pluginId, source, snapshot, remoteSignal), signal);
    },
    git(signal?: AbortSignal) {
      return queue.run('git', api.git, signal);
    },
    preview(input: PreviewInput, signal?: AbortSignal) {
      if (input.sourceRevision !== sourceRevision) return Promise.reject(staleCatalog());
      return queue.run('preview', (remoteSignal) => api.preview(input, remoteSignal), withScope(sourceScope.signal, signal));
    },
    dispose() {
      disposed = true;
      stopLoading();
      queue.dispose();
      sourceScope.abort();
      snapshotScope.abort();
    },
  };
}

export type CatalogResources = ReturnType<typeof createCatalogResources>;
