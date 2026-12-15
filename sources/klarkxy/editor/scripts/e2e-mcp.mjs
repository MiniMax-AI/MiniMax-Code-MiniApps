const [name, args] = process.argv.slice(2);
const response = await fetch('http://127.0.0.1:4173/mcp/editor', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: JSON.parse(args ?? '{}') } }),
});
const text = await response.text();
process.stdout.write((text || 'EMPTY').slice(0, 1200) + '\n');
