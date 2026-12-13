// @ts-check

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { factRootPaths, assertInsideRealpath, stationReadAllowed } from './paths.mjs';
import { writeJsonAtomic, readJson } from './audit.mjs';
import { validateAgainstSchema } from './schema.mjs';

/**
 * 船舱层：舱型卡目录、舱声明的校验与安装、对接描述（dock）、系绳体检。
 * 为什么单独成文件：舱有自己的 schema 与生命周期，与事实/行动项的数据流不同路。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 舱型卡目录：直接读包内副本，代码里不抄一份题目文案。 */
export async function loadPodArchetypes() {
  const raw = await fs.readFile(path.join(HERE, 'pod-archetypes.json'), 'utf8');
  const parsed = JSON.parse(raw);
  const questions = parsed && parsed.core_question_set && Array.isArray(parsed.core_question_set.questions)
    ? parsed.core_question_set.questions
    : [];
  const archetypes = parsed && Array.isArray(parsed.archetypes) ? parsed.archetypes : [];
  return { questions, archetypes };
}

async function loadSchema(fileName) {
  const raw = await fs.readFile(path.join(HERE, fileName), 'utf8');
  return JSON.parse(raw);
}

/** 舱声明 id 规则：小写字母数字开头，只含 [a-z0-9._-]。 */
const POD_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * 预检/安装共用的规范化：补齐必填项、裁掉空值。
 * 规范化只改内存对象，绝不落盘 —— 预检必须零写入。
 */
export function normalizePod(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const pod = {
    schema: 'space-pod/v1',
    id: typeof raw.id === 'string' ? raw.id.trim() : '',
    label: typeof raw.label === 'string' ? raw.label.trim() : '',
    entry_shape: raw.entry_shape,
    types: Array.isArray(raw.types) ? raw.types.map((t) => String(t).trim()).filter(Boolean) : [],
    id_prefixes: Array.isArray(raw.id_prefixes) ? raw.id_prefixes.map((t) => String(t).trim()).filter(Boolean) : [],
    flow: Array.isArray(raw.flow) ? raw.flow : [],
    deliverables: Array.isArray(raw.deliverables) ? raw.deliverables : [],
    maturity: raw.maturity || 'draft',
  };
  for (const key of ['industry', 'summary', 'dir', 'entry_doc']) {
    if (typeof raw[key] === 'string' && raw[key].trim()) pod[key] = raw[key].trim();
  }
  if (raw.evidence && typeof raw.evidence === 'object') pod.evidence = raw.evidence;
  if (Array.isArray(raw.instruments)) pod.instruments = raw.instruments;
  if (raw.archive && typeof raw.archive === 'object') pod.archive = raw.archive;
  if (raw.collaboration && typeof raw.collaboration === 'object') pod.collaboration = raw.collaboration;
  if (raw.provenance && typeof raw.provenance === 'object') pod.provenance = raw.provenance;
  return pod;
}

/** 舱声明必须符合 pod.schema.json（space-pod/v1）。 */
export async function validatePodShape(pod) {
  const schema = await loadSchema('pod.schema.json');
  return validateAgainstSchema(schema, pod, { root: schema });
}

/**
 * 列出已装船舱。一个舱一个文件：00_入口/船舱/<id>.pod.json。
 * installed_at 取文件修改时间：pod.schema.json 不允许加自定义字段，所以时间不入舱文件。
 */
export async function listInstalledPods(factRoot) {
  const { podsDir } = factRootPaths(factRoot);
  let names = [];
  try {
    names = await fs.readdir(podsDir);
  } catch {
    return [];
  }
  const pods = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.pod.json')) continue;
    const file = path.join(podsDir, name);
    const raw = await readJson(file);
    if (!raw || typeof raw !== 'object') continue;
    let installedAt = null;
    try {
      installedAt = (await fs.stat(file)).mtime.toISOString();
    } catch {
      installedAt = null;
    }
    pods.push({
      id: raw.id || name.replace(/\.pod\.json$/, ''),
      label: raw.label || raw.id || name,
      summary: raw.summary || null,
      dir: raw.dir || null,
      entry_shape: raw.entry_shape || null,
      types: Array.isArray(raw.types) ? raw.types : [],
      id_prefixes: Array.isArray(raw.id_prefixes) ? raw.id_prefixes : [],
      flow: Array.isArray(raw.flow) ? raw.flow : [],
      deliverables: Array.isArray(raw.deliverables) ? raw.deliverables : [],
      maturity: raw.maturity || 'draft',
      installed_at: installedAt,
    });
  }
  return pods;
}

/**
 * 冲突检测：与已装舱比 id、编号前缀、舱区目录名。
 * 为什么冲突而不是报错：装舱是用户资产操作，能提示就提示，不能默默拦死。
 */
export async function detectPodConflicts(factRoot, pod) {
  const conflicts = [];
  const existing = await listInstalledPods(factRoot);
  for (const other of existing) {
    if (other.id === pod.id) {
      conflicts.push({ type: 'id', message: '编号 ' + pod.id + ' 已经有一个舱了，换一个或先改既有舱' });
    }
    const sharedPrefix = (other.id_prefixes || []).filter((p) => (pod.id_prefixes || []).includes(p));
    if (sharedPrefix.length) {
      conflicts.push({
        type: 'id_prefix',
        message: '编号前缀 ' + sharedPrefix.join('、') + ' 与已装舱「' + other.label + '」重了',
      });
    }
    if (pod.dir && other.dir && pod.dir === other.dir) {
      conflicts.push({
        type: 'dir',
        message: '舱区目录 ' + pod.dir + ' 与已装舱「' + other.label + '」是同一个',
      });
    }
  }
  return conflicts;
}

/**
 * 预检：只读。返回错误、冲突与规范化后的舱声明，绝不落盘。
 */
export async function precheckPod(factRoot, input) {
  const pod = normalizePod(input);
  const shape = await validatePodShape(pod);
  const errors = shape.errors.slice();
  if (!POD_ID_RE.test(pod.id)) {
    if (!errors.some((e) => e.path === 'id')) {
      errors.push({ path: 'id', message: '编号只能是小写字母数字开头，可含 . _ -' });
    }
  }
  const conflicts = await detectPodConflicts(factRoot, pod);
  return { ok: errors.length === 0 && conflicts.length === 0, errors, conflicts, normalized: pod };
}

/**
 * 工作空间口径是否齐全。口径来自用户填的偏好，缺一项就不生成对接描述。
 * 为什么不猜：对接描述是给工作空间核心舱读的契约，猜出来的口径会误导下游。
 */
export function stationLedgerReady(prefs) {
  const missing = [];
  const ledger = (prefs && prefs.station_ledger) || {};
  if (!ledger.path) missing.push('台账路径');
  if (!ledger.spec) missing.push('口径文件');
  if (!Number.isInteger(ledger.status_column) || ledger.status_column < 1) missing.push('状态列号');
  if (!Number.isInteger(ledger.columns) || ledger.columns < 1) missing.push('总列数');
  const states = Array.isArray(ledger.states) ? ledger.states : [];
  if (states.length < 3) missing.push('状态取值（至少 3 个）');
  return { ready: missing.length === 0, missing, ledger };
}

/**
 * 生成对接描述对象（space-dock/v1）。
 * station.root 是工作空间根、station.fact_root 是事实根，两个都用正斜杠。
 */
export function buildDock(options) {
  const { stationRoot, factRoot, prefs, pods, generatedAt } = options;
  const ledger = (prefs && prefs.station_ledger) || {};
  const zones = (prefs && prefs.station_zones) || {};
  const fmt = (p) => String(p || '').replace(/\\/g, '/');
  return {
    schema: 'space-dock/v1',
    station: {
      id: 'bunny-space-station',
      label: 'Bunny空间站',
      root: fmt(stationRoot),
      fact_root: fmt(factRoot),
      generated_at: generatedAt || new Date().toISOString(),
      generator: 'bunny-space-station/miniapp',
    },
    core: {
      zones: {
        entry: zones.entry || '00_入口',
        index: zones.index || '01_台账索引',
        runtime: zones.runtime || '_运行时',
        archive: zones.archive || '_归档',
        scratch: zones.scratch || '_过程物',
      },
      ledger: {
        path: ledger.path || '',
        spec: ledger.spec || '',
        status_column: Number.isInteger(ledger.status_column) ? ledger.status_column : 1,
        columns: Number.isInteger(ledger.columns) ? ledger.columns : 1,
      },
      state_model: {
        states: Array.isArray(ledger.states) ? ledger.states : [],
        terminal_states: Array.isArray(ledger.terminal_states) ? ledger.terminal_states : [],
        types: Array.isArray(ledger.types) ? ledger.types : [],
        id_prefixes: Array.isArray(ledger.id_prefixes) ? ledger.id_prefixes : [],
      },
      manual: [],
      instruments: {
        check: { path: 'miniapp://api/health', invocation: 'GET /api/health' },
        search: { path: 'miniapp://api/search', invocation: 'GET /api/search?q=' },
      },
    },
    pods: (pods || []).map((pod) => ({
      id: pod.id,
      label: pod.label || pod.id,
      dir: pod.dir || '',
      entry_shape: pod.entry_shape || 'no_entry',
      types: Array.isArray(pod.types) ? pod.types : [],
      id_prefixes: Array.isArray(pod.id_prefixes) ? pod.id_prefixes : [],
      flow: (Array.isArray(pod.flow) ? pod.flow : []).map((step) => {
        if (typeof step === 'string') return step;
        return step && step.name ? step.name : '';
      }).filter(Boolean),
      deliverables: (Array.isArray(pod.deliverables) ? pod.deliverables : []).map((item) => {
        if (typeof item === 'string') return item;
        return item && item.pattern ? item.pattern : '';
      }).filter(Boolean),
      instruments: (Array.isArray(pod.instruments) ? pod.instruments : []).map((item) => {
        if (typeof item === 'string') return item;
        return item && item.name ? item.name : '';
      }).filter(Boolean),
    })),
    notes: [],
  };
}

/** 对接描述是否合规（space-dock/v1）。 */
export async function validateDockShape(dock) {
  const schema = await loadSchema('space-dock.schema.json');
  return validateAgainstSchema(schema, dock, { root: schema });
}

/**
 * 写对接描述。工作空间已绑定且台账口径齐全时才生成。
 * 返回 written：true=本次写了，false=条件不足或内容未变。
 */
export async function writeDockFile(factRoot, options) {
  const { dockFile } = factRootPaths(factRoot);
  const dock = buildDock(options);
  const existing = await readJson(dockFile);
  if (existing && JSON.stringify(existing) === JSON.stringify(dock)) {
    return { written: false, dock, reason: '对接描述已经是最新，未重复写入' };
  }
  await assertInsideRealpath(factRoot, dockFile);
  await writeJsonAtomic(dockFile, dock);
  return { written: true, dock, reason: '已生成对接描述' };
}

/**
 * 读对接描述。不存在时 present=false，并说清缺什么。
 * 为什么仍回 pods：舱清单是既成事实，工作空间没绑好不该让页面以为没装舱。
 */
export async function readDock(factRoot, options = {}) {
  const { dockFile } = factRootPaths(factRoot);
  const installed = await listInstalledPods(factRoot);
  const podSummary = installed.map((pod) => ({
    id: pod.id,
    label: pod.label,
    dir: pod.dir,
    entry_shape: pod.entry_shape,
    types: pod.types,
    id_prefixes: pod.id_prefixes,
    maturity: pod.maturity,
  }));
  const raw = await readJson(dockFile);
  if (!raw) {
    const ledgerState = stationLedgerReady(options.prefs);
    const missing = [];
    let reason = '还没有生成对接描述';
    if (!options.stationRoot) {
      missing.push('工作空间未绑定');
      reason = '先在站务页绑定工作空间，才谈得上对接';
    }
    for (const item of ledgerState.missing) missing.push('台账口径缺：' + item);
    if (!options.stationRoot && ledgerState.missing.length === 0) {
      missing.push('尚未安装任何船舱');
      reason = '装一个舱之后，对接描述会自动生成';
    }
    const validation = { ok: false, errors: [{ path: 'space.json', message: reason }] };
    return { present: false, missing, reason, dock: null, pods: podSummary, validation };
  }
  const validation = await validateDockShape(raw);
  return { present: true, missing: [], reason: '对接描述已在', dock: raw, pods: podSummary, validation };
}

/**
 * 安装船舱：写 00_入口/船舱/<id>.pod.json，并尝试刷新对接描述。
 * 为什么补 provenance：声明要能追到是谁在什么时候装的。
 */
export async function installPod(factRoot, input, options = {}) {
  const pod = normalizePod(input);
  const shape = await validatePodShape(pod);
  if (!shape.ok) {
    const error = new Error('舱声明不符合约定：' + shape.errors.map((e) => e.path + ' ' + e.message).join('；'));
    error.code = 'POD_SCHEMA_INVALID';
    error.status = 400;
    throw error;
  }
  const conflicts = await detectPodConflicts(factRoot, pod);
  if (conflicts.length) {
    const error = new Error('与已装舱冲突：' + conflicts.map((c) => c.message).join('；'));
    error.code = 'POD_CONFLICT';
    error.status = 400;
    throw error;
  }
  const { podsDir } = factRootPaths(factRoot);
  const file = path.join(podsDir, pod.id + '.pod.json');
  await assertInsideRealpath(factRoot, file);
  const record = {
    ...pod,
    provenance: {
      source: 'authored',
      station: 'bunny-space-station',
      generated_at: new Date().toISOString(),
      note: options.note || null,
    },
  };
  await writeJsonAtomic(file, record);
  // 对接描述的刷新交给调用方（服务端统一做，好留审计行）。
  return {
    id: pod.id,
    path: path.relative(factRoot, file).split(path.sep).join('/'),
    pod: record,
    dock: { written: false, reason: '对接描述由服务端统一刷新' },
  };
}

/**
 * 系绳体检：T-1 主缆 / T-2 台账线索 / T-3 目录名配对 / T-4 回舱线。
 * T-3 一律 unknown —— 规划 8.3 没给判定规则，不得自行发明 broken。
 */
export async function computeTether(options) {
  const { factRoot, stationRoot, prefs } = options;
  const lines = {};

  // T-1 主缆：对接描述在不在。
  if (!stationRoot) {
    lines.t1 = { state: 'unknown', detail: '工作空间还没绑定，主缆无处可写' };
  } else {
    const candidates = [];
    if (factRoot) candidates.push(path.join(factRootPaths(factRoot).dockFile));
    candidates.push(path.join(stationRoot, '00_入口', 'space.json'));
    let found = null;
    for (const file of candidates) {
      const raw = await readJson(file);
      if (raw) { found = file; break; }
    }
    lines.t1 = found
      ? { state: 'ok', detail: '对接描述已存在：' + found }
      : { state: 'broken', detail: '工作空间已绑定，但没有对接描述（00_入口/space.json），装一个舱就会生成' };
  }

  // T-2 台账线索：台账里有没有一行指向工作空间。
  const ledger = (prefs && prefs.station_ledger) || {};
  if (!stationRoot || !ledger.path) {
    lines.t2 = { state: 'unknown', detail: '还没填台账路径，无从查线索' };
  } else {
    const ledgerFile = path.isAbsolute(ledger.path)
      ? ledger.path
      : path.join(stationRoot, ledger.path);
    /* 工作空间只读：台账路径必须落在工作空间内、文件名符合台账白名单，
       否则连读都不做 —— 既防 ../ 穿越，也防符号链接逃逸。 */
    let allowed = false;
    try {
      allowed = stationReadAllowed(stationRoot, ledgerFile);
      if (allowed) await assertInsideRealpath(stationRoot, ledgerFile);
    } catch {
      allowed = false;
    }
    let content = null;
    if (allowed) {
      try {
        content = await fs.readFile(ledgerFile, 'utf8');
      } catch {
        content = null;
      }
    }
    if (content === null) {
      lines.t2 = allowed
        ? { state: 'unknown', detail: '台账读不到：' + ledger.path }
        : { state: 'unknown', detail: '台账路径不在工作空间可读白名单内：' + ledger.path };
    } else {
      const needle = String(stationRoot).replace(/\\/g, '/');
      const rows = content.split(/\r?\n/).filter((line) => line.trim());
      const hit = rows.find((line) => line.includes(needle) || line.includes(String(stationRoot)));
      lines.t2 = hit
        ? { state: 'ok', detail: '台账有一行指向这个工作空间' }
        : { state: 'broken', detail: '台账读得到，但没有任何一行指向这个工作空间' };
    }
  }

  // T-3 目录名配对：规则未给，一律 unknown。
  lines.t3 = { state: 'unknown', detail: '规划没给判定规则，按规划一律记 unknown' };

  // T-4 回舱线：事实根声明里的工作空间指针。
  if (!factRoot) {
    lines.t4 = { state: 'unknown', detail: '事实根还没绑定' };
  } else {
    const declaration = await readJson(factRootPaths(factRoot).declaration);
    const pointer = declaration && declaration.station_root ? String(declaration.station_root) : '';
    if (!pointer) {
      lines.t4 = { state: 'broken', detail: '事实根声明里的工作空间指针是空的' };
    } else {
      let ok = false;
      try {
        ok = (await fs.stat(pointer)).isDirectory();
      } catch {
        ok = false;
      }
      lines.t4 = ok
        ? { state: 'ok', detail: '工作空间指针有效' }
        : { state: 'broken', detail: '工作空间指针指向的目录不存在' };
    }
  }

  const values = Object.values(lines).map((line) => line.state);
  let overall = 'ok';
  if (values.includes('broken')) overall = 'broken';
  else if (values.every((state) => state === 'unknown')) overall = 'unknown';
  return { ...lines, overall };
}

/**
 * 改成熟度。draft→trial 是试运行通过；升 stable 需要显式确认（第二次确认）。
 */
export async function setPodMaturity(factRoot, id, maturity, confirmed) {
  if (!['draft', 'trial', 'stable'].includes(maturity)) {
    const error = new Error('成熟度只能是 draft / trial / stable');
    error.code = 'MATURITY_INVALID';
    error.status = 400;
    throw error;
  }
  if (maturity === 'stable' && !confirmed) {
    const error = new Error('升到 stable 需要显式确认：确认后无法再退回 draft');
    error.code = 'MATURITY_CONFIRM_REQUIRED';
    error.status = 400;
    throw error;
  }
  const { podsDir } = factRootPaths(factRoot);
  const file = path.join(podsDir, String(id) + '.pod.json');
  const raw = await readJson(file);
  if (!raw) {
    const error = new Error('找不到这个舱：' + id);
    error.code = 'POD_NOT_FOUND';
    error.status = 404;
    throw error;
  }
  const next = { ...raw, maturity };
  await assertInsideRealpath(factRoot, file);
  await writeJsonAtomic(file, next);
  return { id: raw.id, maturity };
}
