import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = path.join(os.tmpdir(), 'editor-e2e', 'draft.md');
fs.mkdirSync(path.dirname(file), { recursive: true });
const response = await fetch('http://127.0.0.1:4173/api/doc/open', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    path: file,
    createIfMissing: true,
    initialMarkdown: '# 标题\n\n第一段。\n',
  }),
});
const result = await response.json();
process.stdout.write(JSON.stringify({ status: result.status, docPath: result.docPath, docId: result.docId }) + '\n');
