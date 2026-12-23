// Settings channel: the host builds one object, the add-on applies it and answers
// with `settings_ack`. Everything here is shared contract — the schema literal is
// generated from contracts/source/protocol.json so host and add-on cannot drift.
//
// Two rules that the rest of the transport relies on:
//   * the manifest describes the *layout* (`<domain>/<module>.py` or
//     `<domain>/<module>/__init__.py`, hashed over raw bytes) — it is not an
//     authentication mechanism;
//   * a settings ack that did not apply `runtime` never becomes ready.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePkgRoot, resolvePyRoot } from '../config/defaults.js';
import { captureDefaults, diagnosticsDefaults, engineDefault, featuresList, } from '../settings-values.js';
import { SETTINGS_SCHEMA } from './gateway-schema.generated.js';
/** `<plugin>/blender/python/dsh_blender_runtime` — manifest keys are relative to this directory. */
const PKG_ROOT = resolvePkgRoot(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
export const PY_PACKAGE_DIR = path.join(resolvePyRoot(PKG_ROOT), 'dsh_blender_runtime');
export function settingsFormOf(root) {
    if (/^[A-Za-z]:[\\/]/.test(root))
        return 'drive';
    if (root.startsWith('\\\\'))
        return 'unc';
    return 'posix';
}
const VERSION_RE = /^__version__\s*=\s*["']([^"'\s]+)["']\s*$/m;
function readVersion(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    }
    catch {
        return '';
    }
    const match = VERSION_RE.exec(text);
    return match ? match[1] : '';
}
function hashFile(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
/** Every shipped `.py` file under `packageDir`, keyed by relative `/` path. */
function walkPython(packageDir) {
    const out = [];
    const visit = (dir, prefix) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === '__pycache__')
                continue;
            const rel = prefix ? prefix + '/' + entry.name : entry.name;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory())
                visit(full, rel);
            else if (entry.isFile() && entry.name.endsWith('.py'))
                out.push(rel);
        }
    };
    visit(packageDir, '');
    return out.sort();
}
/**
 * Hash every shipped `.py` file under `packageDir`. Keys are relative paths with
 * `/` separators; `__pycache__` and non-`.py` files are excluded. There is no
 * The digest describes the tree, not a registry file.
 */
export function buildManifest(packageDir = PY_PACKAGE_DIR) {
    const started = Date.now();
    const manifest = {};
    const versions = {};
    let files;
    try {
        files = walkPython(packageDir);
    }
    catch {
        // A missing tree is reported as an empty manifest; the add-on side then
        // reports the mismatch instead of failing the handshake.
        return { manifest, versions, manifest_ms: Date.now() - started };
    }
    for (const key of files) {
        const file = path.join(packageDir, ...key.split('/'));
        try {
            manifest[key] = hashFile(file);
        }
        catch {
            continue;
        }
        const version = readVersion(file);
        if (version) {
            const parts = key.split('/');
            const name = parts[parts.length - 1] === '__init__.py' && parts.length > 1
                ? parts[parts.length - 2]
                : parts[parts.length - 1].slice(0, -3);
            versions[name] = version;
        }
    }
    return { manifest, versions, manifest_ms: Date.now() - started };
}
/** Build the slice-1 payload: `runtime` plus the path facts (3.1 `settings.env`). */
/** Unset capture keys are omitted so the add-on keeps its own built-in default. */
function compactCapture(value) {
    const out = {};
    if (value.overlays !== null)
        out.overlays = value.overlays;
    if (value.shading !== null)
        out.shading = value.shading;
    out.background = value.background;
    out.color_management = value.color_management;
    return out;
}
export function buildSettings(runtime) {
    const root = runtime.paths.PY_ROOT;
    const built = buildManifest(path.join(root, 'dsh_blender_runtime'));
    const mapped = runtime.paths.toBlenderPath(root);
    const settings = {
        runtime: {
            root: mapped,
            form: settingsFormOf(mapped),
            manifest: built.manifest,
            versions: built.versions,
            manifest_ms: built.manifest_ms,
        },
        env: runtime.paths.ENV_SETTINGS,
        engine: { default: engineDefault(runtime.config) },
        capture: compactCapture(captureDefaults(runtime.config)),
        diagnostics: diagnosticsDefaults(runtime.config),
        features: featuresList(runtime.config),
    };
    return { settings, packageDir: root };
}
function typeOf(value) {
    if (value === null)
        return 'null';
    if (Array.isArray(value))
        return 'array';
    return typeof value;
}
function nodeOf(schema) {
    return schema && typeof schema === 'object' && !Array.isArray(schema)
        ? schema
        : {};
}
function matchesPattern(pattern, value) {
    if (typeof pattern !== 'string')
        return true;
    try {
        return new RegExp(pattern).test(value);
    }
    catch {
        return false;
    }
}
/** Minimal JSON-Schema walker for the subset contracts/source/protocol.json uses. */
function checkNode(schema, value, at) {
    const node = nodeOf(schema);
    const type = node.type;
    if (typeof type === 'string' && typeOf(value) !== type)
        return { path: at, message: at + ' 必须是 ' + type + '（收到 ' + typeOf(value) + '）' };
    if (Array.isArray(node.enum) && !node.enum.some((item) => item === value))
        return { path: at, message: at + ' 必须是 ' + node.enum.map(String).join(' / ') + ' 之一' };
    if (typeof value === 'string') {
        if (typeof node.minLength === 'number' && value.length < node.minLength)
            return { path: at, message: at + ' 长度必须 ≥ ' + String(node.minLength) };
        if (!matchesPattern(node.pattern, value))
            return { path: at, message: at + ' 不匹配 ' + String(node.pattern) };
        return null;
    }
    if (typeof value === 'number') {
        if (typeof node.minimum === 'number' && value < node.minimum)
            return { path: at, message: at + ' 必须 ≥ ' + String(node.minimum) };
        return null;
    }
    if (Array.isArray(value)) {
        const items = node.items;
        if (typeof node.minItems === 'number' && value.length < node.minItems)
            return { path: at, message: at + ' 至少要有 ' + String(node.minItems) + ' 项' };
        if (items && typeof items === 'object') {
            for (let i = 0; i < value.length; i += 1) {
                const error = checkNode(items, value[i], at + '[' + String(i) + ']');
                if (error)
                    return error;
            }
        }
        return null;
    }
    if (value && typeof value === 'object') {
        const record = value;
        const required = Array.isArray(node.required)
            ? node.required.filter((k) => typeof k === 'string')
            : [];
        for (const key of required) {
            if (!Object.prototype.hasOwnProperty.call(record, key))
                return { path: at + '.' + key, message: at + ' 缺少字段 ' + key };
        }
        const properties = nodeOf(node.properties);
        const patternProperties = nodeOf(node.patternProperties);
        const additional = node.additionalProperties;
        for (const [key, item] of Object.entries(record)) {
            const declared = Object.prototype.hasOwnProperty.call(properties, key)
                ? properties[key]
                : null;
            if (declared !== null) {
                const error = checkNode(declared, item, at + '.' + key);
                if (error)
                    return error;
                continue;
            }
            const patterns = Object.keys(patternProperties);
            if (patterns.length) {
                const matching = patterns.filter((pattern) => matchesPattern(pattern, key));
                if (matching.length) {
                    for (const pattern of matching) {
                        const error = checkNode(patternProperties[pattern], item, at + '.' + key);
                        if (error)
                            return error;
                    }
                    continue;
                }
            }
            if (additional === false)
                return { path: at + '.' + key, message: at + ' 不允许字段 ' + key };
            if (additional && typeof additional === 'object') {
                const error = checkNode(additional, item, at + '.' + key);
                if (error)
                    return error;
            }
        }
    }
    return null;
}
const SETTINGS_FIX = '升级 Blender 中的 DSH Blender Bridge 扩展到 2.1.1（protocol 13），或在 contracts/source/protocol.json 修正 settings.schema 后重新生成。';
/** Validate an outgoing payload (and a handshake that claims to be one). */
export function validateSettings(value) {
    const error = checkNode(SETTINGS_SCHEMA, value, 'settings');
    if (error) {
        return {
            ok: false,
            code: error.message.includes('缺少字段') ? 'missing_field' : 'invalid_field',
            key: error.path,
            message: error.message,
            fix: SETTINGS_FIX,
        };
    }
    return { ok: true, settings: value };
}
/** Non-negative integer, or undefined when the field is absent/not a number. */
function numberField(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function stringArray(value) {
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
        return null;
    return value.slice();
}
function staleEntries(value) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value))
        return null;
    const out = [];
    for (const item of value) {
        if (!item || typeof item !== 'object')
            return null;
        const row = item;
        if (typeof row.key !== 'string' ||
            typeof row.disk !== 'string' ||
            typeof row.loaded !== 'string') {
            return null;
        }
        if (!row.key)
            return null;
        out.push({ key: row.key, disk: row.disk, loaded: row.loaded });
    }
    return out;
}
function recordOfStrings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (typeof item !== 'string')
            return null;
        out[key] = item;
    }
    return out;
}
function failuresOf(value) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value))
        return null;
    const out = [];
    for (const item of value) {
        if (!item || typeof item !== 'object')
            return null;
        const record = item;
        if (typeof record.key !== 'string' || typeof record.error !== 'string')
            return null;
        out.push({ key: record.key, error: record.error });
    }
    return out;
}
/** Validate a `settings_ack`; the add-on is the only producer and may be buggy. */
export function validateSettingsAck(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return { ok: false, message: 'settings_ack 必须是 JSON 对象。' };
    const raw = value;
    const applied = stringArray(raw.applied);
    const pending = stringArray(raw.pending);
    const loaded = recordOfStrings(raw.loaded_versions);
    const failed = failuresOf(raw.failed);
    const runtime = raw.runtime;
    if (!applied)
        return { ok: false, message: 'settings_ack.applied 必须是字符串数组。' };
    if (!pending)
        return { ok: false, message: 'settings_ack.pending 必须是字符串数组。' };
    if (!loaded)
        return { ok: false, message: 'settings_ack.loaded_versions 必须是字符串表。' };
    if (!failed)
        return { ok: false, message: 'settings_ack.failed 必须是 {key,error} 数组。' };
    if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime))
        return { ok: false, message: 'settings_ack.runtime 必须是对象。' };
    const rt = runtime;
    if (typeof rt.root !== 'string' || rt.root.trim() === '')
        return { ok: false, message: 'settings_ack.runtime.root 必须是非空字符串。' };
    if (rt.form !== 'posix' && rt.form !== 'drive' && rt.form !== 'unc')
        return { ok: false, message: 'settings_ack.runtime.form 必须是 posix / drive / unc。' };
    const stale = staleEntries(rt.stale_tree);
    if (stale === null) {
        return { ok: false, message: 'settings_ack.runtime.stale_tree 必须是 {key,disk,loaded} 表。' };
    }
    const mismatch = stringArray(rt.manifest_mismatch);
    if (!mismatch)
        return { ok: false, message: 'settings_ack.runtime.manifest_mismatch 必须是字符串数组。' };
    if (typeof rt.manifest_ms !== 'number' || rt.manifest_ms < 0)
        return { ok: false, message: 'settings_ack.runtime.manifest_ms 必须是 ≥ 0 的数字。' };
    if (typeof rt.import_ms !== 'number' || rt.import_ms < 0)
        return { ok: false, message: 'settings_ack.runtime.import_ms 必须是 ≥ 0 的数字。' };
    const ignoredRaw = raw.ignored === undefined ? [] : raw.ignored;
    const blockedRaw = raw.blocked === undefined ? [] : raw.blocked;
    if (!Array.isArray(ignoredRaw))
        return { ok: false, message: 'settings_ack.ignored 必须是数组。' };
    if (!Array.isArray(blockedRaw))
        return { ok: false, message: 'settings_ack.blocked 必须是数组。' };
    const ignored = [];
    for (const item of ignoredRaw) {
        const record = item;
        if (!record || typeof record.key !== 'string' || typeof record.reason !== 'string')
            return { ok: false, message: 'settings_ack.ignored 项必须是 {key,reason}。' };
        ignored.push({ key: record.key, reason: record.reason });
    }
    const blocked = [];
    for (const item of blockedRaw) {
        const record = item;
        if (!record || typeof record.key !== 'string' || typeof record.by !== 'string')
            return { ok: false, message: 'settings_ack.blocked 项必须是 {key,by}。' };
        blocked.push({ key: record.key, by: record.by });
    }
    return {
        ok: true,
        ack: {
            applied,
            pending,
            ignored,
            failed,
            blocked,
            runtime: {
                root: rt.root,
                form: rt.form,
                manifest_mismatch: mismatch,
                ...(stale.length ? { stale_tree: stale } : {}),
                manifest_ms: rt.manifest_ms,
                import_ms: rt.import_ms,
            },
            loaded_versions: loaded,
        },
    };
}
export function validateSettingsUpdateAck(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return { ok: false, message: 'settings_update_ack 必须是 JSON 对象。' };
    const raw = value;
    const applied = stringArray(raw.applied);
    if (!applied)
        return { ok: false, message: 'settings_update_ack.applied 必须是字符串数组。' };
    const failed = failuresOf(raw.failed);
    if (!failed)
        return { ok: false, message: 'settings_update_ack.failed 必须是 {key,error} 数组。' };
    let loaded;
    if (raw.loaded_versions !== undefined) {
        const parsed = recordOfStrings(raw.loaded_versions);
        if (!parsed)
            return { ok: false, message: 'settings_update_ack.loaded_versions 必须是字符串表。' };
        loaded = parsed;
    }
    // An ack from an older add-on carries no revision/epoch; treat them as 0 so
    // the update is still applied (task 5.5's compatibility rule) instead of lost.
    const settingsRev = numberField(raw.settings_rev) ?? 0;
    const epoch = numberField(raw.epoch) ?? 0;
    return {
        ok: true,
        ack: {
            applied,
            failed,
            settings_rev: settingsRev,
            epoch,
            ...(loaded ? { loaded_versions: loaded } : {}),
        },
    };
}
//# sourceMappingURL=settings.js.map