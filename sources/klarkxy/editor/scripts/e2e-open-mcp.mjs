const response = await fetch('http://127.0.0.1:4173/mcp/editor', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'doc_open', arguments: { path: 'T:/Caches/Temp/editor-e2e/draft.md' } },
  }),
});
process.stdout.write((await response.text()).slice(0, 1200) + '\n');
