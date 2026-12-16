import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { stagePackage } from './package.mjs';

const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const tests = path.join(sourceRoot, 'tests');
const files = (await readdir(tests)).sort();
const moduleTests = files.filter((name) => name.endsWith('.test.mjs'));
const typeScriptTests = files.filter((name) => name.endsWith('.test.ts'));
const temporary = await mkdtemp(path.join(tmpdir(), 'miniapp-market-test-'));

try {
  const packageRoot = path.join(temporary, 'miniapp-market');
  await stagePackage(packageRoot);

  const compiled = path.join(temporary, 'compiled-tests');
  if (typeScriptTests.length) {
    await build({
      absWorkingDir: sourceRoot,
      entryPoints: typeScriptTests.map((name) => `tests/${name}`),
      outdir: compiled,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      sourcemap: 'inline',
    });
  }

  const testPaths = [
    ...moduleTests.map((name) => path.join(tests, name)),
    ...typeScriptTests.map((name) => path.join(compiled, name.replace(/\.ts$/, '.mjs'))),
  ];
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--enable-source-maps', '--test', ...testPaths], {
    cwd: sourceRoot,
    env: { ...process.env, MINIAPP_MARKET_PACKAGE_ROOT: packageRoot },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
