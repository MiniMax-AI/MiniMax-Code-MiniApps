const call = async (name, args) => {
  const response = await fetch('http://127.0.0.1:4173/mcp/editor', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = await response.json();
  return body.result?.content?.[0]?.text ?? JSON.stringify(body);
};

const before = await call('doc_status', {});
const opened = await call('doc_open', { path: 'T:/Caches/Temp/editor-e2e/draft.md' });
const after = JSON.parse(await call('doc_status', {}));
const target = after.activeBlockId === 'b1' ? 'b2' : 'b1';
const insert = await call('doc_insert', { markdown: '最终验证段落。', targetBlockId: target, position: 'after' });
process.stdout.write(JSON.stringify({ before: JSON.parse(before).status, opened: JSON.parse(opened).status, active: after.activeBlockId, outline: after.outline?.length, target, insert }) + '\n');
