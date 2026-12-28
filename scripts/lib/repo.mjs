import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { SECTIONS, hasBilingualConcatenatedTitle, readCatalogEntry } from './catalog.mjs';
import { readPackageName } from './package.mjs';
import { createReport } from './report.mjs';

export async function discoverPackages(rootDir) {
  const packages = [];
  for (const author of await listDirs(path.join(rootDir, 'plugins'))) {
    for (const id of await listDirs(path.join(rootDir, 'plugins', author))) {
      packages.push({ dir: path.join(rootDir, 'plugins', author, id), kind: 'plugin', label: `plugins/${author}/${id}` });
    }
  }
  for (const id of await listDirs(path.join(rootDir, 'examples'))) {
    packages.push({ dir: path.join(rootDir, 'examples', id), kind: 'example', label: `examples/${id}` });
  }
  return packages;
}

export async function validateRepository(rootDir, packages) {
  const report = createReport();
  const owners = new Map();
  for (const pkg of packages) {
    const name = await readPackageName(pkg.dir);
    if (name === undefined) continue;
    const owner = owners.get(name);
    if (owner !== undefined && owner !== pkg.label) {
      report.error('REPO_DUPLICATE_NAME', `plugin name "${name}" is used by both ${owner} and ${pkg.label}; plugin IDs must be unique across the repository`);
    } else {
      owners.set(name, pkg.label);
    }
  }
  const { diagnostics } = await inspectCatalog(packages);
  return [...report.diagnostics, ...diagnostics];
}

export async function inspectCatalog(packages) {
  const report = createReport();
  const entries = [];
  const order = new Map();
  const featured = new Map();
  for (const pkg of packages) {
    if (pkg.kind !== 'plugin') continue;
    const filename = pkg.label + '/catalog.json';
    try {
      const entry = await readCatalogEntry(pkg);
      if (entry.featured !== undefined) {
        const previous = featured.get(entry.featured);
        if (previous) throw new Error('duplicate featured; first used by ' + previous);
        featured.set(entry.featured, pkg.label);
      }
      if (entry.legacyOrder !== undefined) {
        const previous = order.get(entry.legacyOrder);
        if (previous) throw new Error('duplicate legacyOrder; first used by ' + previous);
        order.set(entry.legacyOrder, pkg.label);
      }
      if (!entry.sectionExplicit) {
        report.warning(
          'REPO_CATALOG_SECTION_MISSING',
          `add "section" (${SECTIONS.map((s) => s.id).join(', ')}) to catalog.json; falling back to "${entry.section}"`,
          filename,
        );
      }
      if (hasBilingualConcatenatedTitle(entry.en.title, entry['zh-CN'].title)) {
        report.warning(
          'REPO_CATALOG_BILINGUAL_TITLE',
          'put the English title in en.title and the Chinese title in zh-CN.title instead of concatenating both (use the same title in both fields if the app has only one name)',
          filename,
        );
      }
      entries.push(entry);
    } catch (error) {
      report.error('REPO_CATALOG_ENTRY_INVALID', error.message, filename);
    }
  }
  return { entries, diagnostics: report.diagnostics };
}

async function listDirs(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
}
