/**
 * Human-confirmed download of the fixed YOLOv5 v7.0 presets (DNN design).
 * Rules: fixed verified pins only; single concurrency; `.part` then atomic
 * rename; idempotent existing model; append manifest keys without overwrite.
 * The worker never downloads; this host module is the only network path.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readProcessStartedAt, selfProcessStartedAt } from '../../host/process-start.js';
import { dnnPaths, getDnnHome } from './home.js';
import { DNN_PINS, pinById, pinIsVerified } from './pins.js';
export const MODELS_YML_HEADER = '%YAML:1.0\n---\n';
export const COCO80_LABELS = [
    'person',
    'bicycle',
    'car',
    'motorcycle',
    'airplane',
    'bus',
    'train',
    'truck',
    'boat',
    'traffic light',
    'fire hydrant',
    'stop sign',
    'parking meter',
    'bench',
    'bird',
    'cat',
    'dog',
    'horse',
    'sheep',
    'cow',
    'elephant',
    'bear',
    'zebra',
    'giraffe',
    'backpack',
    'umbrella',
    'handbag',
    'tie',
    'suitcase',
    'frisbee',
    'skis',
    'snowboard',
    'sports ball',
    'kite',
    'baseball bat',
    'baseball glove',
    'skateboard',
    'surfboard',
    'tennis racket',
    'bottle',
    'wine glass',
    'cup',
    'fork',
    'knife',
    'spoon',
    'bowl',
    'banana',
    'apple',
    'sandwich',
    'orange',
    'broccoli',
    'carrot',
    'hot dog',
    'pizza',
    'donut',
    'cake',
    'chair',
    'couch',
    'potted plant',
    'bed',
    'dining table',
    'toilet',
    'tv',
    'laptop',
    'mouse',
    'remote',
    'keyboard',
    'cell phone',
    'microwave',
    'oven',
    'toaster',
    'sink',
    'refrigerator',
    'book',
    'clock',
    'vase',
    'scissors',
    'teddy bear',
    'hair drier',
    'toothbrush',
];
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
let active = false;
let state = { state: 'idle', ids: [], items: [], lastError: null };
export function dnnDownloadStatus() {
    return {
        state: state.state,
        ids: state.ids.slice(),
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        lastError: state.lastError ? { ...state.lastError } : null,
        items: state.items.map((item) => ({ ...item })),
    };
}
export function resetDnnDownloadForTests() {
    active = false;
    state = { state: 'idle', ids: [], items: [], lastError: null };
}
function failure(code, message, modelsDir = '') {
    state = {
        ...state,
        state: 'failed',
        finishedAt: Date.now(),
        lastError: { code, message },
    };
    return { ok: false, code, message, items: [], modelsDir };
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function yamlKeyPresent(existing, id) {
    return new RegExp('^' + escapeRegExp(id) + '\\s*:', 'm').test(existing);
}
function entryBlock(id, eol) {
    return ([
        id + ':',
        '  model: ' + id + '.onnx',
        '  mean: 0.0',
        '  scale: 0.00392',
        '  width: 640',
        '  height: 640',
        '  rgb: true',
        '  labels: coco80.txt',
        '  postprocessing: yolov5',
    ].join(eol) + eol);
}
const SHARED_LOCK_VERSION = 1;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_RETRY_MS = 25;
const DEFAULT_LOCK_MAX_RETRY_MS = 200;
class HostLockBusyError extends Error {
    code = 'vision_install_busy';
}
function validateHostLock(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const record = value;
    const allowed = ['version', 'pid', 'processStartedAt', 'hostId', 'acquiredAt'];
    if (Object.keys(record).some((key) => !allowed.includes(key)))
        return null;
    if (record.version !== SHARED_LOCK_VERSION)
        return null;
    for (const key of ['pid', 'processStartedAt', 'acquiredAt']) {
        const n = record[key];
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0)
            return null;
    }
    if (typeof record.hostId !== 'string' || !record.hostId.trim())
        return null;
    return {
        version: 1,
        pid: record.pid,
        processStartedAt: record.processStartedAt,
        hostId: record.hostId.trim(),
        acquiredAt: record.acquiredAt,
    };
}
function processAliveDefault(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        const code = error.code;
        if (code === 'ESRCH')
            return false;
        if (code === 'EPERM')
            return true;
        return null;
    }
}
/** Same lock format and fail-closed liveness rules as runtime/vision/shared-lock.ts. */
async function acquireHostVisionLock(lockPath, deps) {
    const nowFn = deps.now ?? Date.now;
    const pid = process.pid;
    let startedAt = deps.processStartedAt;
    if (startedAt === undefined) {
        try {
            startedAt = selfProcessStartedAt(pid);
        }
        catch {
            startedAt = undefined;
        }
    }
    if (!Number.isSafeInteger(startedAt) || startedAt <= 0) {
        throw new HostLockBusyError('无法读取当前进程启动时间，拒绝创建共享视觉锁');
    }
    const env = deps.env ?? process.env;
    const hostId = String(env.DSH_HOST_ID ?? 'host-' + String(pid)).trim() || 'host-' + String(pid);
    const timeoutMs = Math.max(0, deps.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
    const retryMs = Math.max(1, deps.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS);
    const maxRetryMs = Math.max(retryMs, deps.lockMaxRetryMs ?? DEFAULT_LOCK_MAX_RETRY_MS);
    const deadline = nowFn() + timeoutMs;
    const readStarted = deps.readProcessStartedAt ?? ((target) => readProcessStartedAt(target));
    const probeAlive = deps.isProcessAlive ?? processAliveDefault;
    let delay = retryMs;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    for (;;) {
        const candidate = {
            version: 1,
            pid,
            processStartedAt: startedAt,
            hostId,
            acquiredAt: nowFn(),
        };
        try {
            fs.writeFileSync(lockPath, JSON.stringify(candidate), {
                encoding: 'utf8',
                flag: 'wx',
                mode: 0o600,
            });
            let released = false;
            return {
                release() {
                    if (released)
                        return;
                    released = true;
                    try {
                        const raw = fs.readFileSync(lockPath, 'utf8');
                        const record = validateHostLock(JSON.parse(raw));
                        if (record &&
                            record.pid === candidate.pid &&
                            record.processStartedAt === candidate.processStartedAt &&
                            record.acquiredAt === candidate.acquiredAt &&
                            record.hostId === candidate.hostId) {
                            fs.unlinkSync(lockPath);
                        }
                    }
                    catch {
                        /* best effort */
                    }
                },
            };
        }
        catch (error) {
            if (error.code !== 'EEXIST') {
                throw new HostLockBusyError('无法创建共享视觉锁：' + (error instanceof Error ? error.message : String(error)));
            }
        }
        let existingRaw;
        let existing;
        try {
            existingRaw = fs.readFileSync(lockPath, 'utf8');
            existing = validateHostLock(JSON.parse(existingRaw));
        }
        catch {
            continue;
        }
        if (existing) {
            const alive = probeAlive(existing.pid);
            if (alive === false) {
                try {
                    if (fs.readFileSync(lockPath, 'utf8') === existingRaw)
                        fs.unlinkSync(lockPath);
                }
                catch {
                    /* raced */
                }
                continue;
            }
            if (alive === true) {
                const observed = readStarted(existing.pid);
                if (observed !== null && observed !== existing.processStartedAt) {
                    try {
                        if (fs.readFileSync(lockPath, 'utf8') === existingRaw)
                            fs.unlinkSync(lockPath);
                    }
                    catch {
                        /* raced */
                    }
                    continue;
                }
            }
        }
        const now = nowFn();
        if (now >= deadline) {
            throw new HostLockBusyError('共享视觉安装锁正被占用');
        }
        const wait = Math.max(1, Math.min(delay, maxRetryMs, deadline - now));
        await new Promise((resolve) => setTimeout(resolve, wait));
        delay = Math.min(delay * 2, maxRetryMs);
    }
}
function writeTextAtomic(file, data) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, '.' +
        path.basename(file) +
        '.tmp-' +
        String(process.pid) +
        '-' +
        Math.random().toString(36).slice(2, 10));
    try {
        fs.writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 });
        try {
            const fd = fs.openSync(tmp, 'r+');
            try {
                fs.fsyncSync(fd);
            }
            finally {
                fs.closeSync(fd);
            }
        }
        catch {
            /* fsync best effort */
        }
        fs.renameSync(tmp, file);
    }
    catch (error) {
        try {
            fs.unlinkSync(tmp);
        }
        catch {
            /* already gone */
        }
        throw error;
    }
}
/** Pure append: existing keys win, header only for a fresh file, EOL preserved. */
export function appendModelsYamlEntries(existing, ids) {
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const missing = ids.filter((id) => !yamlKeyPresent(existing, id));
    if (missing.length === 0)
        return existing;
    let out = existing;
    if (out.length === 0)
        out = MODELS_YML_HEADER.replace(/\n/g, eol);
    else if (!out.endsWith('\n'))
        out += eol;
    for (const id of missing)
        out += entryBlock(id, eol);
    return out;
}
function ensureCoco80(modelsDir) {
    const target = path.join(modelsDir, 'coco80.txt');
    if (fs.existsSync(target))
        return;
    writeTextAtomic(target, COCO80_LABELS.join('\n') + '\n');
}
function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}
/**
 * 外部模型下载（HuggingFace 等），**不是 Gateway HTTP**：不走 gateway-client，
 * 也不带 caller/lease header；这是设计里显式允许的例外。
 */
function defaultFetch(url) {
    return fetch(url).then(async (response) => {
        if (!response.ok)
            throw new Error('HTTP ' + String(response.status) + ' for ' + url);
        return new Uint8Array(await response.arrayBuffer());
    });
}
/** Fetch and verify one pin: existing byte-identical file is `already`, else download+sha256+atomic rename. */
async function fetchOnePin(pin, fetchBytes, modelsDir) {
    const finalPath = path.join(modelsDir, pin.filename);
    try {
        // Size alone proves nothing: hash an existing same-size file before claiming
        // `already`, otherwise a truncated/corrupt download is never repaired.
        if (fs.existsSync(finalPath) && fs.statSync(finalPath).size === pin.bytes) {
            const existing = fs.readFileSync(finalPath);
            if (sha256(existing) === pin.sha256) {
                return { id: pin.id, state: 'already', path: finalPath, bytes: pin.bytes };
            }
        }
        const bytes = await fetchBytes(pin.url);
        const partPath = finalPath + '.part';
        try {
            fs.writeFileSync(partPath, bytes);
            const digest = sha256(bytes);
            if (bytes.byteLength !== pin.bytes) {
                throw Object.assign(new Error('size mismatch: expected ' + String(pin.bytes) + ', got ' + String(bytes.byteLength)), { dnnCode: 'dnn_checksum_mismatch' });
            }
            if (digest !== pin.sha256) {
                throw Object.assign(new Error('sha256 mismatch: expected ' + String(pin.sha256) + ', got ' + digest), { dnnCode: 'dnn_checksum_mismatch' });
            }
            fs.renameSync(partPath, finalPath);
        }
        catch (error) {
            try {
                fs.unlinkSync(partPath);
            }
            catch {
                /* part already gone */
            }
            throw error;
        }
        return { id: pin.id, state: 'downloaded', path: finalPath, bytes: pin.bytes };
    }
    catch (error) {
        const code = error.dnnCode ?? 'dnn_download_failed';
        return {
            id: pin.id,
            state: 'failed',
            code,
            message: error instanceof Error ? error.message : String(error),
        };
    }
}
/** Write coco80.txt and append models.yml entries for every successfully fetched id; returns the yml path. */
function writeModelsIndex(modelsDir, items) {
    const ymlPath = path.join(modelsDir, 'models.yml');
    const usable = items.filter((item) => item.state !== 'failed').map((item) => item.id);
    if (usable.length === 0)
        return ymlPath;
    ensureCoco80(modelsDir);
    const before = fs.existsSync(ymlPath) ? fs.readFileSync(ymlPath, 'utf8') : '';
    const after = appendModelsYamlEntries(before, usable);
    if (after !== before)
        writeTextAtomic(ymlPath, after);
    return ymlPath;
}
export async function downloadDnnPins(ids, deps = {}) {
    const env = deps.env ?? process.env;
    const paths = dnnPaths(deps.home ?? getDnnHome(), deps.sharedRoot, env);
    const modelsDir = deps.modelsDir ?? paths.modelsDir;
    const lockPath = deps.modelsDir
        ? path.join(path.dirname(path.resolve(modelsDir)), 'install.lock')
        : paths.installLock;
    if (active) {
        return {
            ok: false,
            code: 'download_busy',
            message: '已有下载任务在进行，请等待完成后再试',
            items: [],
            modelsDir,
        };
    }
    if (ids.length === 0)
        return failure('invalid_params', '至少选择一个模型', modelsDir);
    const pins = deps.pins ?? DNN_PINS;
    const byId = new Map(pins.map((pin) => [String(pin.id), pin]));
    for (const id of ids) {
        if (!MODEL_ID_RE.test(id) || !byId.has(id) || !pinById(id)) {
            return failure('invalid_model_id', '未知模型 id: ' + JSON.stringify(id), modelsDir);
        }
    }
    const unverified = ids.filter((id) => !pinIsVerified(byId.get(id)));
    if (unverified.length > 0) {
        return failure('dnn_pin_unavailable', '预设校验值未采集，暂不能下载: ' +
            unverified.join(', ') +
            '（见 src/features/dnn/pins.ts 顶部说明）', modelsDir);
    }
    active = true;
    state = { state: 'running', ids: ids.slice(), items: [], startedAt: Date.now(), lastError: null };
    const items = [];
    let lock;
    try {
        lock = await acquireHostVisionLock(lockPath, deps);
    }
    catch (error) {
        active = false;
        const code = error instanceof HostLockBusyError ? error.code : 'vision_install_busy';
        return failure(code, error instanceof Error ? error.message : String(error), modelsDir);
    }
    try {
        fs.mkdirSync(modelsDir, { recursive: true });
        const fetchBytes = deps.fetchBytes ?? defaultFetch;
        for (const id of ids) {
            items.push(await fetchOnePin(byId.get(id), fetchBytes, modelsDir));
        }
        const modelsYml = writeModelsIndex(modelsDir, items);
        const failed = items.find((item) => item.state === 'failed');
        const ok = !failed;
        state = {
            state: ok ? 'done' : 'failed',
            ids: ids.slice(),
            items: items.map((item) => ({ ...item })),
            startedAt: state.startedAt,
            finishedAt: Date.now(),
            lastError: failed
                ? { code: failed.code ?? 'dnn_download_failed', message: failed.message ?? '' }
                : null,
        };
        return {
            ok,
            code: failed?.code,
            message: failed?.message,
            items,
            modelsDir,
            modelsYml,
        };
    }
    catch (error) {
        const code = 'dnn_download_failed';
        const message = error instanceof Error ? error.message : String(error);
        state = {
            state: 'failed',
            ids: ids.slice(),
            items: items.map((item) => ({ ...item })),
            startedAt: state.startedAt,
            finishedAt: Date.now(),
            lastError: { code, message },
        };
        return { ok: false, code, message, items, modelsDir };
    }
    finally {
        lock.release();
        active = false;
    }
}
//# sourceMappingURL=download.js.map