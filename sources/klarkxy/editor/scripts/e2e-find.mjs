const endpoint = 'http://127.0.0.1:52322/mcp/editor';
const call = async (method, params) => {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};
const textOf = (result) => result?.result?.content?.[0]?.text ?? JSON.stringify(result);

const list = await call('tools/list', {});
const names = (list.result?.tools ?? []).map((tool) => tool.name).sort();

const find = await call('tools/call', { name: 'doc_find', arguments: { query: 'client.md', workspaceDir: 'H:/Code/MiniMax-Code-MiniApps' } });
const opened = await call('tools/call', { name: 'doc_open', arguments: { path: 'README.zh-CN.md', workspaceDir: 'H:/Code/MiniMax-Code-MiniApps' } });
const status = await call('tools/call', { name: 'doc_status', arguments: { workspaceDir: 'H:/Code/MiniMax-Code-MiniApps' } });

process.stdout.write(JSON.stringify({
  names,
  find: JSON.parse(textOf(find)),
  opened: JSON.parse(textOf(opened)),
  status: (() => { const s = JSON.parse(textOf(status)); return { status: s.status, docPath: s.docPath, active: s.activeBlockId, files: s.workspaceFiles?.length, sample: s.workspaceFiles?.slice(0, 4) }; })(),
}) + '\n');
