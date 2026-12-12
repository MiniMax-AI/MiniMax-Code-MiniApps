/** Thin fetch wrapper: JSON in, JSON out, readable errors. */
export async function request(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: options.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: 'no-store',
  });

  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text };
  }

  if (!response.ok) {
    const error = new Error(payload?.message || payload?.error || '请求失败（' + response.status + '）');
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export const api = {
  settings: () => request('/api/settings'),
  saveSettings: (patch) => request('/api/settings', { method: 'PATCH', body: patch }),

  hosts: (query = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    const suffix = params.toString();
    return request('/api/hosts' + (suffix ? '?' + suffix : ''));
  },
  createHost: (host) => request('/api/hosts', { method: 'POST', body: host }),
  updateHost: (id, patch) => request('/api/hosts/' + encodeURIComponent(id), { method: 'PATCH', body: patch }),
  deleteHost: (id) => request('/api/hosts/' + encodeURIComponent(id), { method: 'DELETE' }),
  groups: () => request('/api/groups'),
  tags: () => request('/api/tags'),
  importHosts: (payload) => request('/api/hosts/import', { method: 'POST', body: payload }),
  exportHosts: () => request('/api/hosts/export'),

  vaultStatus: () => request('/api/vault/status'),
  setCredential: (body) => request('/api/credentials', { method: 'POST', body }),

  sessions: () => request('/api/sessions'),
  connectRdp: (body) => request('/api/rdp/connect', { method: 'POST', body }),
  // One-shot hand-over of the credential for the built-in RDP engine (the
  // gateway clears it on read). Empty values mean the host has no password.
  rdpAuth: (sessionId) =>
    request('/api/rdp/auth/' + encodeURIComponent(sessionId), { method: 'POST', body: {} }),
  connectSsh: (body) => request('/api/ssh/connect', { method: 'POST', body }),
  connectVnc: (body) => request('/api/vnc/connect', { method: 'POST', body }),
  clearRestoredSessions: () => request('/api/sessions/clear-restored', { method: 'POST' }),
  closeSession: (id) => request('/api/sessions/' + encodeURIComponent(id) + '/close', { method: 'POST' }),
  reconnectSession: (id, body = {}) =>
    request('/api/sessions/' + encodeURIComponent(id) + '/reconnect', { method: 'POST', body }),
  renameSession: (id, label) => request('/api/sessions/' + encodeURIComponent(id), { method: 'PATCH', body: { label } }),
  resizeSession: (id, width, height) =>
    request('/api/sessions/' + encodeURIComponent(id) + '/resize', { method: 'POST', body: { width, height } }),

  health: () => request('/api/health'),

  askContext: (body) => request('/api/ask/context', { method: 'POST', body }),
  sshTail: (sessionId, lines = 50) =>
    request('/api/ssh/' + encodeURIComponent(sessionId) + '/tail?lines=' + lines),
};
