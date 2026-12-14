#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverPackages, inspectCatalog } from './lib/repo.mjs';
import { refreshCatalog } from './lib/catalog.mjs';
import { formatReport } from './lib/report.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const check = args.length === 1 && args[0] === '--check';

try {
  if (args.length && !check) throw new Error('Usage: npm run catalog -- [--check]');
  const { entries, diagnostics } = await inspectCatalog(await discoverPackages(root));
  if (diagnostics.length) throw new Error(formatReport('catalog', diagnostics));
  const changed = await refreshCatalog(root, entries, { check });
  if (check && changed.length) throw new Error('Catalog is stale; run npm run catalog: ' + changed.join(', '));
  console.log(changed.length ? 'Updated catalog in ' + changed.join(', ') : 'Catalog is up to date.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
