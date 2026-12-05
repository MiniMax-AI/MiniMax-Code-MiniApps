import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

async function check(directory) {
  let count = 0;
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) count += await check(url);
    else if (/\.m?js$/.test(entry.name)) {
      const filename = fileURLToPath(url);
      const result = spawnSync(process.execPath, ['--check', filename], { encoding: 'utf8' });
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error || result.status !== 0) throw result.error ?? new Error(`node --check failed: ${filename}`);
      console.log(`CHECK OK ${filename}`);
      count++;
    }
  }
  return count;
}

const count = await check(new URL('../miniapp/client/', import.meta.url)) +
  await check(new URL('../miniapp/node/', import.meta.url));
console.log(`LINT OK (${count} files)`);
