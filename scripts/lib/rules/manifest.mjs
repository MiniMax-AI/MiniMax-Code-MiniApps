import path from 'node:path';

import {
  AGENT_PATH,
  APP_PATH,
  APP_FIELDS,
  CATEGORIES,
  CONNECTOR_PROVIDER,
  HOOK_PATH,
  HOST_BINDING_PATH,
  ICON_PATH,
  MANIFEST_FIELDS,
  MCP_PATH,
  PLUGIN_NAME,
  PLUGIN_NAME_MAX_LENGTH,
  REFERENCE_MAX_LENGTH,
  SEMVER,
  SKILL_PATH,
  VERSION_MAX_LENGTH,
} from '../contract.mjs';
import { isRecord, pathExists, readJsonFile } from '../fs.mjs';
import { normalizePluginPath } from '../paths.mjs';

const FILE = '.minimax-plugin/plugin.json';

/**
 * The MCP server names a plugin declares.
 *
 * `plugin.json.mcpServers` names the files; the server names live inside them, under each file's
 * `mcpServers` map. The Host resolves `mcpEndpoints[].server` against exactly those names and
 * refuses an endpoint that names a server the plugin does not declare, so the checker needs the
 * names too.
 *
 * `undefined` means "not known": a file is missing, unreadable, or shaped differently. The
 * reference error is already reported in that case, and guessing an empty list here would turn
 * every endpoint of that package into a false positive.
 *
 * @param {string} packageDir
 * @param {string[] | undefined} files
 * @returns {Promise<string[] | undefined>}
 */
export async function readMcpServerNames(packageDir, files) {
  if (files === undefined) return undefined;
  const names = new Set();
  for (const item of new Set(files)) {
    const portable = normalizePluginPath(item);
    if (!portable.ok || !MCP_PATH.test(portable.value)) return undefined;
    const absolutePath = path.join(packageDir, ...portable.value.split('/'));
    if (!(await pathExists(absolutePath, 'file'))) return undefined;
    const file = await readJsonFile(absolutePath);
    if (!file.ok || !isRecord(file.value) || !isRecord(file.value.mcpServers)) return undefined;
    for (const name of Object.keys(file.value.mcpServers)) names.add(name);
  }
  return [...names];
}

export async function checkManifest(report, { packageDir, manifest }) {
  if (!isRecord(manifest)) {
    report.error('MANIFEST_NOT_OBJECT', 'plugin.json must be a JSON object', FILE);
    return {};
  }
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_FIELDS.has(key)) report.error('MANIFEST_UNKNOWN_FIELD', `unknown field "${key}"`, FILE);
  }
  if (manifest.$schema !== undefined && typeof manifest.$schema !== 'string') {
    report.error('MANIFEST_FIELD_INVALID', '$schema must be a string', FILE);
  }
  if (manifest.schemaVersion !== 1) report.error('MANIFEST_SCHEMA_VERSION', 'schemaVersion must be 1', FILE);

  const name = requiredString(report, manifest, 'name');
  if (name !== undefined && (name.length > PLUGIN_NAME_MAX_LENGTH || !PLUGIN_NAME.test(name))) {
    report.error('MANIFEST_FIELD_INVALID', `name "${name}" must match ${PLUGIN_NAME.source} and be at most ${PLUGIN_NAME_MAX_LENGTH} characters`, FILE);
  }
  const version = requiredString(report, manifest, 'version');
  if (version !== undefined && (version.length > VERSION_MAX_LENGTH || !SEMVER.test(version))) {
    report.error('MANIFEST_FIELD_INVALID', `version "${version}" must be SemVer`, FILE);
  }
  optionalString(report, manifest, 'displayName');
  requiredString(report, manifest, 'description');
  requiredString(report, manifest, 'author');

  const icon = imagePath(report, manifest.icon, 'icon', true);
  const darkIcon = imagePath(report, manifest.darkIcon, 'darkIcon', false);

  if (typeof manifest.category !== 'string' || !CATEGORIES.includes(manifest.category)) {
    report.error('MANIFEST_FIELD_INVALID', `category must be one of: ${CATEGORIES.join(', ')}`, FILE);
  }

  const queries = stringArray(report, manifest.exampleQueries, 'exampleQueries');
  if (queries) {
    if (queries.some((q) => !q.trim())) report.error('MANIFEST_FIELD_INVALID', 'exampleQueries entries must not be blank', FILE);
    else if (queries.length === 0) {
      report.warning('MANIFEST_EXAMPLE_QUERIES_EMPTY', 'exampleQueries is empty; add at least one so the Agent can open the Mini App by name', FILE);
    }
  }

  const apps = await references(report, packageDir, manifest.apps, 'apps', APP_PATH, { required: true, mustExist: true });
  if (apps) await checkApps(report, packageDir, apps);
  await references(report, packageDir, manifest.mcpServers, 'mcpServers', MCP_PATH, { required: true, mustExist: true });
  await references(report, packageDir, manifest.skills, 'skills', SKILL_PATH, { required: true, mustExist: true });
  await references(report, packageDir, manifest.hooks, 'hooks', HOOK_PATH, { required: false, mustExist: true });
  await references(report, packageDir, manifest.hostBindings, 'hostBindings', HOST_BINDING_PATH, { required: false, mustExist: true });
  await references(report, packageDir, manifest.agents, 'agents', AGENT_PATH, { required: false, mustExist: true });

  const identity = { features: manifest.agents === undefined ? [] : ['agents'] };
  if (name !== undefined) identity.name = name;
  if (icon !== undefined) identity.icon = icon;
  if (darkIcon !== undefined) identity.darkIcon = darkIcon;
  return identity;
}

function optionalString(report, manifest, key) {
  const value = manifest[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    report.error('MANIFEST_FIELD_INVALID', `${key} must be a non-empty string`, FILE);
    return undefined;
  }
  return value.trim();
}

function requiredString(report, manifest, key) {
  if (manifest[key] === undefined) {
    report.error('MANIFEST_FIELD_INVALID', `${key} is required`, FILE);
    return undefined;
  }
  return optionalString(report, manifest, key);
}

function imagePath(report, value, label, required) {
  if (value === undefined) {
    if (required) report.error('MANIFEST_FIELD_INVALID', `${label} is required`, FILE);
    return undefined;
  }
  if (typeof value !== 'string' || !value.trim()) {
    report.error('MANIFEST_FIELD_INVALID', `${label} must be a non-empty string`, FILE);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length > REFERENCE_MAX_LENGTH || !ICON_PATH.test(trimmed)) {
    report.error('MANIFEST_FIELD_INVALID', `${label} must be a plugin-relative .png, .jpg, .jpeg, or .webp path`, FILE);
    return undefined;
  }
  const portable = normalizePluginPath(trimmed);
  if (!portable.ok) {
    report.error('MANIFEST_FIELD_INVALID', `${label} ${portable.reason}`, FILE);
    return undefined;
  }
  return portable.value;
}

function stringArray(report, value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    report.error('MANIFEST_FIELD_INVALID', `${label} must be a string array`, FILE);
    return undefined;
  }
  return value;
}

async function references(report, packageDir, value, label, pattern, { required, mustExist }) {
  if (value === undefined) {
    if (required) report.error('MANIFEST_FIELD_INVALID', `${label} is required (use [] when empty)`, FILE);
    return undefined;
  }
  const items = stringArray(report, value, label);
  if (!items) return undefined;
  if (new Set(items).size !== items.length) {
    report.error('MANIFEST_REFERENCE_INVALID', `${label} contains a duplicate`, FILE);
    return items;
  }
  for (const item of items) {
    if (item.length > REFERENCE_MAX_LENGTH || !pattern.test(item)) {
      report.error('MANIFEST_REFERENCE_INVALID', `${label} entry "${item}" must match ${pattern.source}`, FILE);
      continue;
    }
    const portable = normalizePluginPath(item);
    if (!portable.ok) {
      report.error('MANIFEST_REFERENCE_INVALID', `${label} entry "${item}" ${portable.reason}`, FILE);
      continue;
    }
    if (mustExist && !(await pathExists(path.join(packageDir, ...portable.value.split('/')), 'file'))) {
      report.error('MANIFEST_REFERENCE_MISSING', `${label} entry "${item}" does not exist`, item);
    }
  }
  return items;
}

// Same rule set as the Host's App reference reader, which local packages use from 3.1.9.
async function checkApps(report, packageDir, apps) {
  const providers = new Set();
  // references() already reported bad patterns, missing files, and repeated paths.
  for (const item of new Set(apps)) {
    const portable = normalizePluginPath(item);
    if (!portable.ok || !APP_PATH.test(portable.value)) continue;
    const absolutePath = path.join(packageDir, ...portable.value.split('/'));
    if (!(await pathExists(absolutePath, 'file'))) continue;
    const file = await readJsonFile(absolutePath);
    if (!file.ok) {
      report.error('MANIFEST_APP_INVALID', `${item} ${file.detail}`, item);
      continue;
    }
    const value = file.value;
    if (
      !isRecord(value) ||
      Object.keys(value).some((key) => !APP_FIELDS.has(key)) ||
      (value.$schema !== undefined && typeof value.$schema !== 'string') ||
      value.schemaVersion !== 1 ||
      typeof value.provider !== 'string' ||
      !CONNECTOR_PROVIDER.test(value.provider)
    ) {
      report.error('MANIFEST_APP_INVALID', `${item} must be { "schemaVersion": 1, "provider": "<lowercase provider id>" }`, item);
      continue;
    }
    if (providers.has(value.provider)) {
      report.error('MANIFEST_APP_INVALID', `${item} repeats provider "${value.provider}"; the Host keeps only the first`, item);
    }
    providers.add(value.provider);
  }
}
