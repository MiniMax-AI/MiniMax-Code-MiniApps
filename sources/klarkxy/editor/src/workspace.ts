import { useEffect, useState } from 'react';

export function useWorkspace(host: any) {
  const [workspace, setWorkspace] = useState('');
  useEffect(() => {
    const agent = host?.agent;
    if (!agent?.session) return;
    void Promise.resolve(agent.session())
      .then((session: any) => setWorkspace(session?.workspaceDir ?? ''))
      .catch(() => setWorkspace(''));
  }, [host]);
  return workspace;
}
