import { useEffect, useState } from 'react';

export type WorkspaceState = {
  ready: boolean;
  workspace: string;
  permissionDenied: boolean;
};

async function querySession(host: any): Promise<any> {
  if (typeof host?.session?.get === 'function') {
    return host.session.get();
  }
  if (typeof host?.agent?.session === 'function') {
    return host.agent.session();
  }
  return undefined;
}

export function extractWorkspace(session: any): string {
  if (!session || session.isDefaultWorkspace === true) return '';
  return typeof session.workspaceDir === 'string' ? session.workspaceDir.trim() : '';
}

export function useWorkspace(host: any): WorkspaceState {
  const hasSessionApi =
    typeof host?.session?.get === 'function' ||
    typeof host?.agent?.session === 'function';

  const [state, setState] = useState<WorkspaceState>(() => ({
    ready: !hasSessionApi,
    workspace: '',
    permissionDenied: false,
  }));

  useEffect(() => {
    if (!hasSessionApi) {
      setState((prev) =>
        prev.ready && prev.workspace === '' && !prev.permissionDenied
          ? prev
          : { ready: true, workspace: '', permissionDenied: false },
      );
      return;
    }

    let cancelled = false;
    let seq = 0;

    const refresh = () => {
      const currentSeq = ++seq;
      void Promise.resolve()
        .then(() => querySession(host))
        .then((session) => {
          if (cancelled || currentSeq !== seq) return;
          const nextWorkspace = extractWorkspace(session);
          setState((prev) =>
            prev.ready && prev.workspace === nextWorkspace && !prev.permissionDenied
              ? prev
              : { ready: true, workspace: nextWorkspace, permissionDenied: false },
          );
        })
        .catch((error: any) => {
          if (cancelled || currentSeq !== seq) return;
          const permissionDenied = error?.code === 'PERMISSION_DENIED';
          setState((prev) =>
            prev.ready && prev.workspace === '' && prev.permissionDenied === permissionDenied
              ? prev
              : { ready: true, workspace: '', permissionDenied },
          );
        });
    };

    refresh();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [host, hasSessionApi]);

  return state;
}
