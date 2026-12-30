import { randomUUID } from 'node:crypto';

// Ask on demand. Never persist selections or trust a page to identify the
// project: the caller supplies the expected identity from the live document.
export function editorView(upstream) {
  const pending = new Map();
  function request(projectId, revision) {
    if (!upstream.hasEditors() || pending.size >= 16) return Promise.resolve(null);
    const id = randomUUID();
    return new Promise(resolve => {
      const candidates = [];
      const finish = () => {
        clearTimeout(timer);
        pending.delete(id);
        const focused = candidates.filter(c => c.focused);
        const views = focused.length ? focused : candidates;
        const view = views.length === 1 ? views[0] : null;
        if (!view) return resolve(null);
        const { at, ...snapshot } = view;
        resolve({ ...snapshot, ageMs: Date.now() - at });
      };
      const timer = setTimeout(finish, 250);
      pending.set(id, { projectId, revision, candidates, finish });
      upstream.broadcast('cutline-view', id);
    });
  }
  function dispose() {
    for (const entry of pending.values()) entry.finish();
  }
  const validId = value => typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f]/.test(value);
  async function receive(req, res) {
    const end = status => { res.writeHead(status); res.end(); };
    const type = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
    if (req.method !== 'POST' || type !== 'application/json' ||
        req.headers['sec-fetch-site'] !== 'same-origin') return end(403);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) return end(413);
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const entry = pending.get(data.id);
      if (!entry || entry.candidates.length >= 16 || data.projectId !== entry.projectId || data.revision !== entry.revision) return end(204);
      const { time, selected, sequence, compPath, revision, focused } = data;
      if (!Number.isFinite(time) || time < 0 || !validId(sequence) || !Array.isArray(selected) || selected.length > 256 ||
          !selected.every(validId) || !Array.isArray(compPath) || compPath.length > 32 || !compPath.every(validId)) return end(400);
      const selectedTotal = data.selectedTotal ?? selected.length;
      if (!Number.isSafeInteger(selectedTotal) || selectedTotal < selected.length) return end(400);
      entry.candidates.push({ time, selected, selectedTotal, sequence, compPath, revision, focused: focused === true, at: Date.now() });
      end(204);
    } catch { if (!res.destroyed) end(400); }
  }
  return { request, receive, dispose };
}
