import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const files = (await readdir('tests'))
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => `tests/${name}`);
if (!files.length) throw new Error('No backend tests found');
// Trust ONLY the checked-in localhost test CA in this child process. Production TLS verification is unchanged.
const arguments_ =
  process.argv[2] === '--package'
    ? ['--import', 'tsx', 'scripts/verify-package.ts', ...process.argv.slice(3)]
    : ['--import', 'tsx', '--test', ...files];
const result = spawnSync(process.execPath, arguments_, {
  stdio: 'inherit',
  windowsHide: true,
  env: { ...process.env, NODE_EXTRA_CA_CERTS: resolve('tests/localhost-cert.pem') },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
