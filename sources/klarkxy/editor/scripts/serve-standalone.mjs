import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { start } from '../../../../plugins/klarkxy/editor/miniapp/node/server.mjs';

const pluginRoot = fileURLToPath(new URL('../../../../plugins/klarkxy/editor', import.meta.url));
const dataDir = path.join(os.tmpdir(), 'editor-standalone-data');
fs.mkdirSync(dataDir, { recursive: true });
const controller = new AbortController();
const app = await start({
  pluginRoot,
  dataDir,
  listen: { host: '127.0.0.1', port: 4173 },
  logger: {
    debug() {},
    info() {},
    warn() {},
    error() {},
  },
  signal: controller.signal,
});
process.stdout.write('editor standalone on http://127.0.0.1:4173' + '\n');
process.on('SIGINT', () => {
  void app.dispose().then(() => process.exit(0));
});
setInterval(() => {}, 1 << 30);
