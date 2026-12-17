import { toMarketApiError } from './api.ts';
import type { MarketApi } from './api.ts';
import type { ResourceState } from './types.ts';

function createLocalResource<T>(read: (signal: AbortSignal) => Promise<T>, onChange: () => void) {
  let state: ResourceState<T> = { phase: 'idle', data: null, error: null, requestId: 0 };
  let active: { controller: AbortController; promise: Promise<void> } | null = null;
  let disposed = false;

  function publish(next: ResourceState<T>) {
    state = next;
    onChange();
  }

  function load(force = false): Promise<void> {
    if (disposed) return Promise.resolve();
    if (!force && active) return active.promise;
    if (!force && state.phase === 'ready') return Promise.resolve();

    active?.controller.abort();
    const controller = new AbortController();
    const requestId = state.requestId + 1;
    const promise = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      try {
        const data = await read(controller.signal);
        if (state.requestId !== requestId || disposed) return;
        publish({ phase: 'ready', data, error: null, requestId });
      } catch (cause) {
        if (state.requestId !== requestId || disposed) return;
        const error = toMarketApiError(cause);
        const { data } = state;
        publish(data === null
          ? { phase: 'error', data: null, error, requestId }
          : { phase: 'stale', data, error, requestId });
      } finally {
        if (state.requestId === requestId) active = null;
      }
    });

    active = { controller, promise };
    publish({ phase: 'loading', data: state.data, error: null, requestId });
    return promise;
  }

  function invalidate(transform?: (data: T) => T) {
    if (disposed) return;
    active?.controller.abort();
    active = null;
    const { data } = state;
    const requestId = state.requestId + 1;
    publish(data === null
      ? { phase: 'idle', data: null, error: null, requestId }
      : { phase: 'stale', data: transform ? transform(data) : data, error: null, requestId });
  }

  function dispose() {
    disposed = true;
    active?.controller.abort();
    active = null;
  }

  return { get state() { return state; }, load, invalidate, dispose };
}

export function createLocalResources(api: Pick<MarketApi, 'installed' | 'backups'>, onChange: () => void) {
  const installed = createLocalResource(api.installed, onChange);
  const backups = createLocalResource(api.backups, onChange);
  return {
    installed,
    backups,
    forgetBackup(pluginId: string, backupId: string) {
      backups.invalidate((data) => ({
        ...data,
        backups: data.backups.filter((backup) => backup.pluginId !== pluginId || backup.backupId !== backupId),
      }));
    },
    dispose() {
      installed.dispose();
      backups.dispose();
    },
  };
}

export type LocalResources = ReturnType<typeof createLocalResources>;
