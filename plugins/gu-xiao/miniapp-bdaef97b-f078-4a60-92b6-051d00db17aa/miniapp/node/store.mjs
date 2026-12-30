import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { isValidDate, scanProjectChangelog } from './changelog.mjs';

export class AppError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
  }
}

// The community package starts with an empty board. Users add their own projects and
// optionally point each project at a relative changelog file inside its directory.
export const DEFAULT_PROJECTS = [];

const COLOR_KEYS = new Set(['blue', 'amber', 'green', 'violet', 'rose', 'teal', 'orange', 'indigo']);
const UPDATE_TYPES = new Set(['feature', 'fix', 'improve']);
const SOURCE_KEYS = /^cl_[a-f0-9]{24}$/;
const MAX_IMPORT_KEYS = 3000;

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return prefix + randomUUID().replace(/-/g, '').slice(0, 12);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function normalizeChangelogFile(raw) {
  if (raw === undefined || raw === null) return 'CHANGELOG.md';
  if (typeof raw !== 'string') throw new AppError('INVALID_CHANGELOG_FILE', '日志文件名称格式不正确');
  const value = raw.trim().replace(/\\/g, '/');
  const file = value || 'CHANGELOG.md';
  if (file.length > 120) throw new AppError('INVALID_CHANGELOG_FILE', '日志文件路径不能超过 120 个字符');
  if (file.startsWith('/') || /^[A-Za-z]:/.test(file)) {
    throw new AppError('INVALID_CHANGELOG_FILE', '日志文件请填写项目目录内的相对路径，例如 CHANGELOG.md');
  }
  const segments = file.split('/').filter((segment) => segment && segment !== '.');
  if (!segments.length || segments.some((segment) => segment === '..') || segments.length > 4) {
    throw new AppError('INVALID_CHANGELOG_FILE', '日志文件路径必须位于项目目录内');
  }
  const normalized = segments.join('/');
  if (!/\.(md|markdown|txt)$/i.test(normalized)) {
    throw new AppError('INVALID_CHANGELOG_FILE', '日志文件需为 .md、.markdown 或 .txt 文件');
  }
  return normalized;
}

function normalizeFolder(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new AppError('INVALID_FOLDER', '项目目录格式不正确');
  const text = raw.trim();
  if (!text) return '';
  if (text.length > 500 || text.includes('\0')) {
    throw new AppError('INVALID_FOLDER', '项目目录不能超过 500 个字符');
  }
  if (!isAbsolute(text)) {
    throw new AppError('INVALID_FOLDER', '项目目录需要填写绝对路径，例如 C:/projects/my-app');
  }
  return resolve(text);
}

function normalizeProjectName(raw) {
  if (typeof raw !== 'string') throw new AppError('INVALID_PROJECT_NAME', '请填写项目名称');
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name) throw new AppError('INVALID_PROJECT_NAME', '请填写项目名称');
  if (name.length > 40) throw new AppError('INVALID_PROJECT_NAME', '项目名称不能超过 40 个字符');
  return name;
}

function normalizeProjectInput(input, partial) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('INVALID_INPUT', '请求内容格式不正确');
  }
  const out = {};
  if (!partial || hasOwn(input, 'name')) out.name = normalizeProjectName(input.name);
  if (!partial || hasOwn(input, 'color')) {
    const color = input.color === undefined ? 'blue' : input.color;
    if (typeof color !== 'string' || !COLOR_KEYS.has(color)) {
      throw new AppError('INVALID_COLOR', '请选择有效的项目颜色');
    }
    out.color = color;
  }
  if (!partial || hasOwn(input, 'folder')) out.folder = normalizeFolder(input.folder);
  if (!partial || hasOwn(input, 'changelogFile')) {
    out.changelogFile = normalizeChangelogFile(input.changelogFile);
  }
  return out;
}

function normalizeUpdateType(raw) {
  if (typeof raw !== 'string' || !UPDATE_TYPES.has(raw)) {
    throw new AppError('INVALID_UPDATE_TYPE', '更新类型不正确');
  }
  return raw;
}

function normalizeUpdateTitle(raw) {
  if (typeof raw !== 'string') throw new AppError('INVALID_UPDATE_TITLE', '请填写更新标题');
  const title = raw.replace(/\s+/g, ' ').trim();
  if (!title) throw new AppError('INVALID_UPDATE_TITLE', '请填写更新标题');
  if (title.length > 80) throw new AppError('INVALID_UPDATE_TITLE', '更新标题不能超过 80 个字符');
  return title;
}

function normalizeUpdateDetail(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new AppError('INVALID_UPDATE_DETAIL', '更新详情格式不正确');
  const detail = raw.replace(/\r\n?/g, '\n').replace(/\0/g, '').trim();
  if (detail.length > 4000) throw new AppError('INVALID_UPDATE_DETAIL', '更新详情不能超过 4000 个字符');
  return detail;
}

function normalizeUpdateVersion(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new AppError('INVALID_UPDATE_VERSION', '版本号格式不正确');
  let version = raw.trim();
  if (/^v(?=\d)/i.test(version)) version = version.slice(1);
  if (version.length > 30) throw new AppError('INVALID_UPDATE_VERSION', '版本号不能超过 30 个字符');
  return version;
}

function normalizeUpdateInput(input, partial) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('INVALID_INPUT', '请求内容格式不正确');
  }
  const out = {};
  if (!partial || hasOwn(input, 'projectId')) {
    if (typeof input.projectId !== 'string' || !input.projectId.trim()) {
      throw new AppError('INVALID_PROJECT', '请选择所属项目');
    }
    out.projectId = input.projectId.trim();
  }
  if (!partial || hasOwn(input, 'date')) {
    if (!isValidDate(input.date)) throw new AppError('INVALID_DATE', '请选择有效的更新日期');
    out.date = input.date;
  }
  if (!partial || hasOwn(input, 'type')) out.type = normalizeUpdateType(input.type);
  if (!partial || hasOwn(input, 'title')) out.title = normalizeUpdateTitle(input.title);
  if (!partial || hasOwn(input, 'detail')) out.detail = normalizeUpdateDetail(input.detail);
  if (!partial || hasOwn(input, 'version')) out.version = normalizeUpdateVersion(input.version);
  return out;
}

function createInitialState() {
  const stamp = nowIso();
  return {
    schemaVersion: 1,
    revision: 0,
    createdAt: stamp,
    updatedAt: stamp,
    projects: DEFAULT_PROJECTS.map((project) => ({
      id: project.id,
      name: project.name,
      color: project.color,
      folder: project.folder,
      changelogFile: project.changelogFile,
      createdAt: stamp,
    })),
    updates: [],
  };
}

function normalizeLoadedState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_state');
  if (raw.schemaVersion !== 1) throw new Error('unsupported_state_version');
  if (!Array.isArray(raw.projects) || !Array.isArray(raw.updates)) throw new Error('invalid_state_shape');
  const stamp = nowIso();
  const projects = raw.projects.map((project) => {
    if (!project || typeof project !== 'object') throw new Error('invalid_project');
    if (typeof project.id !== 'string' || !project.id) throw new Error('invalid_project_id');
    if (typeof project.name !== 'string' || !project.name) throw new Error('invalid_project_name');
    if (typeof project.color !== 'string' || !COLOR_KEYS.has(project.color)) throw new Error('invalid_project_color');
    const folder = typeof project.folder === 'string' ? project.folder : '';
    const changelogFile = normalizeChangelogFile(project.changelogFile);
    return {
      id: project.id,
      name: project.name,
      color: project.color,
      folder,
      changelogFile,
      createdAt: typeof project.createdAt === 'string' ? project.createdAt : stamp,
    };
  });
  const projectIds = new Set(projects.map((project) => project.id));
  if (projectIds.size !== projects.length) throw new Error('duplicate_project_id');
  const updates = raw.updates.map((update) => {
    if (!update || typeof update !== 'object') throw new Error('invalid_update');
    if (typeof update.id !== 'string' || !update.id) throw new Error('invalid_update_id');
    if (!projectIds.has(update.projectId)) throw new Error('orphan_update');
    if (!isValidDate(update.date)) throw new Error('invalid_update_date');
    if (!UPDATE_TYPES.has(update.type)) throw new Error('invalid_update_type');
    if (typeof update.title !== 'string' || !update.title) throw new Error('invalid_update_title');
    const source = update.source === 'changelog' ? 'changelog' : 'manual';
    return {
      id: update.id,
      projectId: update.projectId,
      date: update.date,
      type: update.type,
      title: update.title,
      detail: typeof update.detail === 'string' ? update.detail : '',
      version: typeof update.version === 'string' ? update.version : '',
      source,
      sourceKey: source === 'changelog' && typeof update.sourceKey === 'string' ? update.sourceKey : null,
      createdAt: typeof update.createdAt === 'string' ? update.createdAt : stamp,
      updatedAt: typeof update.updatedAt === 'string' ? update.updatedAt : stamp,
    };
  });
  return {
    schemaVersion: 1,
    revision: Number.isInteger(raw.revision) && raw.revision > 0 ? raw.revision : 1,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : stamp,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : stamp,
    projects,
    updates,
  };
}

export function createStore({ dataDir, logger }) {
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('dataDir is required');
  const statePath = join(dataDir, 'state.json');
  const backupPath = join(dataDir, 'state.bak.json');
  let state = null;
  let loadPromise = null;
  let writeChain = Promise.resolve();
  let tempCounter = 0;

  const log = (level, code, fields) => {
    try {
      const fn = logger && logger[level];
      if (typeof fn === 'function') fn.call(logger, code, fields);
    } catch {
      // Diagnostics must never break the domain service.
    }
  };

  async function readStateFile(path) {
    const text = await readFile(path, 'utf8');
    return normalizeLoadedState(JSON.parse(text));
  }

  async function persist(nextState) {
    await mkdir(dataDir, { recursive: true });
    const tempPath = join(dataDir, 'state.json.tmp-' + process.pid + '-' + Date.now() + '-' + ++tempCounter);
    const body = JSON.stringify(nextState, null, 2) + '\n';
    await writeFile(tempPath, body, { encoding: 'utf8' });
    try {
      try {
        await copyFile(statePath, backupPath);
      } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error;
      }
      try {
        await rename(tempPath, statePath);
      } catch (error) {
        if (error && (error.code === 'EPERM' || error.code === 'EEXIST' || error.code === 'EACCES')) {
          try {
            await unlink(statePath);
          } catch (removeError) {
            if (!removeError || removeError.code !== 'ENOENT') throw error;
          }
          await rename(tempPath, statePath);
        } else {
          throw error;
        }
      }
    } catch (error) {
      try {
        await unlink(tempPath);
      } catch {
        // Ignore cleanup failure.
      }
      throw error;
    }
  }

  async function ensureLoaded() {
    if (state) return state;
    if (!loadPromise) {
      loadPromise = (async () => {
        await mkdir(dataDir, { recursive: true });
        let initialError = null;
        let loaded = null;
        try {
          loaded = await readStateFile(statePath);
        } catch (error) {
          if (!error || error.code !== 'ENOENT') initialError = error;
        }
        if (!loaded && initialError) {
          try {
            loaded = await readStateFile(backupPath);
          } catch {
            // Fall through to the corruption error below.
          }
        }
        if (loaded) {
          state = loaded;
          log('info', 'updates.state.loaded', { projects: state.projects.length, updates: state.updates.length });
          return state;
        }
        if (initialError) {
          log('error', 'updates.state.corrupt', { code: (initialError && initialError.code) || 'PARSE_ERROR' });
          throw new AppError('STATE_CORRUPT', '本地数据文件无法读取，请检查数据目录', 500);
        }
        const initial = createInitialState();
        initial.revision = 1;
        await persist(initial);
        state = initial;
        log('info', 'updates.state.seeded', { projects: initial.projects.length });
        return state;
      })();
      loadPromise.catch(() => {
        loadPromise = null;
      });
    }
    return loadPromise;
  }

  async function getState() {
    await ensureLoaded();
    await writeChain;
    return state;
  }

  async function mutate(mutator) {
    const run = writeChain.then(async () => {
      const current = await ensureLoaded();
      const draft = structuredClone(current);
      const value = await mutator(draft);
      draft.revision = (current.revision || 0) + 1;
      draft.updatedAt = nowIso();
      await persist(draft);
      state = draft;
      return { value, state: draft };
    });
    writeChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function requireProject(draft, projectId) {
    const project = draft.projects.find((item) => item.id === projectId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND', '所选项目不存在', 404);
    return project;
  }

  async function addUpdate(input) {
    const fields = normalizeUpdateInput(input, false);
    const result = await mutate((draft) => {
      requireProject(draft, fields.projectId);
      const stamp = nowIso();
      const update = {
        id: newId('u_'),
        projectId: fields.projectId,
        date: fields.date,
        type: fields.type,
        title: fields.title,
        detail: fields.detail || '',
        version: fields.version || '',
        source: 'manual',
        sourceKey: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      draft.updates.push(update);
      return update;
    });
    log('info', 'updates.update.created', { revision: result.state.revision });
    return { update: result.value, state: result.state };
  }

  async function updateUpdate(id, input) {
    const patch = normalizeUpdateInput(input, true);
    const result = await mutate((draft) => {
      const index = draft.updates.findIndex((item) => item.id === id);
      if (index < 0) throw new AppError('UPDATE_NOT_FOUND', '这条更新已不存在', 404);
      if (hasOwn(patch, 'projectId')) requireProject(draft, patch.projectId);
      const next = { ...draft.updates[index], ...patch, updatedAt: nowIso() };
      draft.updates[index] = next;
      return next;
    });
    log('info', 'updates.update.edited', { revision: result.state.revision });
    return { update: result.value, state: result.state };
  }

  async function deleteUpdate(id) {
    const result = await mutate((draft) => {
      const index = draft.updates.findIndex((item) => item.id === id);
      if (index < 0) throw new AppError('UPDATE_NOT_FOUND', '这条更新已不存在', 404);
      const [removed] = draft.updates.splice(index, 1);
      return removed;
    });
    log('info', 'updates.update.deleted', { revision: result.state.revision });
    return { deletedId: id, state: result.state };
  }

  async function addProject(input) {
    const fields = normalizeProjectInput(input, false);
    const result = await mutate((draft) => {
      if (draft.projects.some((project) => project.name.toLowerCase() === fields.name.toLowerCase())) {
        throw new AppError('PROJECT_NAME_EXISTS', '已有同名项目', 409);
      }
      const project = { id: newId('p_'), ...fields, createdAt: nowIso() };
      draft.projects.push(project);
      return project;
    });
    log('info', 'updates.project.created', { revision: result.state.revision });
    return { project: result.value, state: result.state };
  }

  async function updateProject(id, input) {
    const patch = normalizeProjectInput(input, true);
    const result = await mutate((draft) => {
      const index = draft.projects.findIndex((project) => project.id === id);
      if (index < 0) throw new AppError('PROJECT_NOT_FOUND', '项目不存在', 404);
      const merged = { ...draft.projects[index], ...patch };
      if (
        draft.projects.some(
          (project, projectIndex) => projectIndex !== index && project.name.toLowerCase() === merged.name.toLowerCase()
        )
      ) {
        throw new AppError('PROJECT_NAME_EXISTS', '已有同名项目', 409);
      }
      draft.projects[index] = merged;
      return merged;
    });
    log('info', 'updates.project.edited', { revision: result.state.revision });
    return { project: result.value, state: result.state };
  }

  async function deleteProject(id) {
    const result = await mutate((draft) => {
      const index = draft.projects.findIndex((project) => project.id === id);
      if (index < 0) throw new AppError('PROJECT_NOT_FOUND', '项目不存在', 404);
      const removedUpdates = draft.updates.filter((update) => update.projectId === id).length;
      draft.updates = draft.updates.filter((update) => update.projectId !== id);
      draft.projects.splice(index, 1);
      return { removedUpdates };
    });
    log('info', 'updates.project.deleted', { revision: result.state.revision, removedUpdates: result.value.removedUpdates });
    return { deletedId: id, removedUpdates: result.value.removedUpdates, state: result.state };
  }

  async function scanImports() {
    const current = await getState();
    const existingKeys = new Set(
      current.updates
        .filter((update) => update.projectId && update.sourceKey)
        .map((update) => update.projectId + '|' + update.sourceKey)
    );
    const results = await Promise.all(
      current.projects.map(async (project) => {
        const scan = await scanProjectChangelog(project);
        if (scan.status !== 'ok') {
          return {
            projectId: project.id,
            projectName: project.name,
            color: project.color,
            status: scan.status,
            file: scan.file,
            message: scan.message || '',
            count: 0,
            importedCount: 0,
            newCount: 0,
            items: [],
          };
        }
        const seen = new Set();
        const items = [];
        for (const item of scan.items) {
          if (seen.has(item.sourceKey)) continue;
          seen.add(item.sourceKey);
          items.push({
            sourceKey: item.sourceKey,
            date: item.date,
            version: item.version,
            type: item.type,
            title: item.title,
            alreadyImported: existingKeys.has(project.id + '|' + item.sourceKey),
          });
        }
        const importedCount = items.filter((item) => item.alreadyImported).length;
        return {
          projectId: project.id,
          projectName: project.name,
          color: project.color,
          status: 'ok',
          file: scan.file,
          message: '',
          count: items.length,
          importedCount,
          newCount: items.length - importedCount,
          items,
        };
      })
    );
    const summary = {
      projects: results.length,
      ok: results.filter((result) => result.status === 'ok').length,
      missing: results.filter((result) => result.status === 'missing' || result.status === 'missing_folder').length,
      errors: results.filter((result) => result.status === 'error').length,
      totalCandidates: results.reduce((sum, result) => sum + result.count, 0),
      importedCandidates: results.reduce((sum, result) => sum + result.importedCount, 0),
      newCandidates: results.reduce((sum, result) => sum + result.newCount, 0),
    };
    log('info', 'updates.import.scanned', {
      projects: summary.projects,
      ok: summary.ok,
      candidates: summary.totalCandidates,
      pending: summary.newCandidates,
    });
    return { scannedAt: nowIso(), results, summary };
  }

  async function importUpdates(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.selections)) {
      throw new AppError('INVALID_IMPORT', '导入请求格式不正确');
    }
    const selections = new Map();
    let totalKeys = 0;
    for (const selection of payload.selections) {
      if (!selection || typeof selection !== 'object') throw new AppError('INVALID_IMPORT', '导入请求格式不正确');
      const projectId = typeof selection.projectId === 'string' ? selection.projectId.trim() : '';
      if (!projectId || !Array.isArray(selection.keys)) {
        throw new AppError('INVALID_IMPORT', '导入请求格式不正确');
      }
      let bucket = selections.get(projectId);
      if (!bucket) {
        bucket = new Set();
        selections.set(projectId, bucket);
      }
      for (const key of selection.keys) {
        if (typeof key !== 'string' || !SOURCE_KEYS.test(key)) {
          throw new AppError('INVALID_IMPORT_SELECTION', '导入条目格式不正确');
        }
        totalKeys += 1;
        if (totalKeys > MAX_IMPORT_KEYS) throw new AppError('IMPORT_TOO_LARGE', '一次导入的条目过多，请分批导入');
        bucket.add(key);
      }
    }
    if (!totalKeys) throw new AppError('EMPTY_IMPORT', '没有选中要导入的更新');

    const result = await mutate(async (draft) => {
      const existingKeys = new Set(
        draft.updates
          .filter((update) => update.projectId && update.sourceKey)
          .map((update) => update.projectId + '|' + update.sourceKey)
      );
      let imported = 0;
      let skipped = 0;
      let counter = 0;
      const baseTime = Date.now();
      const byProject = [];
      for (const [projectId, keys] of selections) {
        const project = draft.projects.find((item) => item.id === projectId);
        if (!project) {
          skipped += keys.size;
          continue;
        }
        const scan = await scanProjectChangelog(project);
        if (scan.status !== 'ok') {
          skipped += keys.size;
          byProject.push({ projectId, imported: 0, skipped: keys.size });
          continue;
        }
        const itemsByKey = new Map(scan.items.map((item) => [item.sourceKey, item]));
        let projectImported = 0;
        for (const key of keys) {
          const item = itemsByKey.get(key);
          const dedupeKey = projectId + '|' + key;
          if (!item || existingKeys.has(dedupeKey)) {
            skipped += 1;
            continue;
          }
          existingKeys.add(dedupeKey);
          const stamp = new Date(baseTime + counter).toISOString();
          counter += 1;
          draft.updates.push({
            id: newId('u_'),
            projectId,
            date: item.date,
            type: item.type,
            title: item.title,
            detail: item.detail,
            version: item.version,
            source: 'changelog',
            sourceKey: item.sourceKey,
            createdAt: stamp,
            updatedAt: stamp,
          });
          imported += 1;
          projectImported += 1;
        }
        byProject.push({ projectId, imported: projectImported, skipped: keys.size - projectImported });
      }
      return { imported, skipped, byProject };
    });
    log('info', 'updates.import.committed', {
      imported: result.value.imported,
      skipped: result.value.skipped,
      revision: result.state.revision,
    });
    return { ...result.value, state: result.state };
  }

  return {
    getState,
    addUpdate,
    updateUpdate,
    deleteUpdate,
    addProject,
    updateProject,
    deleteProject,
    scanImports,
    importUpdates,
  };
}
