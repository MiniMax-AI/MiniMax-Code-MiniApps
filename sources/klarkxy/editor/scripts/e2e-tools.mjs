const call = async (name, args) => {
  const response = await fetch('http://127.0.0.1:4173/mcp/editor', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = await response.json();
  return body.result?.content?.[0]?.text ?? JSON.stringify(body);
};

process.stdout.write('STATUS ' + (await call('doc_status', {})).slice(0, 700) + '\n');
process.stdout.write('INSERT ' + (await call('doc_insert', { markdown: 'AI 插入的段落。', position: 'end' })) + '\n');
process.stdout.write('READ ' + (await call('doc_read', {})).slice(0, 700) + '\n');
