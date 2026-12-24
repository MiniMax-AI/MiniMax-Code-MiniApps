// 审计编排：扫描 -> 项目画像 -> 判定 -> 语义探索 -> 对抗复核 -> 组合狩猎。每个阶段完成即落账，可中断续跑。
import { opendir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { reportable, reportSeverityRank, reportState } from './report.mjs';
import { isAbsolute, join } from 'node:path';
import { listSourceFiles, Ledger, repoId } from './ledger.mjs';
import { scanFiles, initScanner } from './scanner.mjs';
import { buildJudgePrompt, parseJudgeOutput, buildProfilePrompt, parseProfile, buildRevalidatePrompt, parseRevalidate,
  buildExplorePrompt, parseExplore, buildComposePrompt, parseCompositions, buildComposeVerifyPrompt, parseComposeVerify,
  buildImpactReviewPrompt, parseImpactReview, buildAutoLabelPrompt, parseAutoLabel,
  extractJson, normalizeFinding, IMPACT_RULE, DEEP_EVIDENCE_RULE, HIGH_RISK_RULE,
  ZH_TEXT_RULE, CATEGORY_RULE, EVIDENCE_FIELDS_RULE, FINDING_SCHEMA_JSON } from './prompts.mjs';
import { applyImpactGate, reconcileState, normalizeCategory, normalizeAutoLabel, hasCompletedRevalidation } from './quality.mjs';
import { detectScopeGaps, expandSinkSurfaces } from './rsi.mjs';
import { loadPlaybooks, selectPlaybooks } from './playbooks.mjs';
import { readEvolutionStatus, runEvolution } from './retrospective.mjs';
import { checkSourceReferences } from './source-references.mjs';
import { missingDirectoryStatements, reportedDirectories, sourceDirectory } from './coverage.mjs';
import { readBoundedSource } from './source-read.mjs';
import { MODEL_STAGES, normalizeModel, stageModel } from './model-selection.mjs';
import { fingerprintRootConfig } from './config-fingerprint.mjs';

const BATCH_FILES = 5;
const REVALIDATE_MIN_RANK = 3; // MEDIUM 及以上都复核；LOW / INFO 不挖掘、不展示、不复核
const AGENT_PERMISSION_CODES = new Set(['APPROVAL_REQUIRED', 'PERMISSION_DENIED', 'NOT_PERMITTED']);
const AGENT_TIMEOUT_MS = 10 * 60 * 1000; // 单次 Agent 调用最多 10 分钟
const JUDGE_CONCURRENCY = 12; // 判定、探索、复核、组合阶段的并发数
const EXPLORE_DIRS_PER_SESSION = 2; // 一次语义探索会话负责的目录数（拆小批次，避免单个大目录/大文件拖住整轮）
const EXPLORE_FILES_PER_SESSION = 24; // 一次语义探索会话负责的文件数上限
const EXPLORE_CONCURRENCY = 12; // 与判定阶段一致的并发数
const EXPLORE_MAX_SESSIONS = 64; // 超大仓库的探索会话上限，入口/候选目录优先进入预算
const MAX_BATCH_CANDIDATES = 12; // 单个批次里候选总数的上限，避免批次过重
const MAX_COMPOSE_CHAINS = 12; // 组合链总数上限（含第二轮追加），避免链路规划无限增长

async function requireRepositoryDirectory(root) {
  if (typeof root !== 'string' || !root.trim() || !isAbsolute(root) || root.includes('\0')) {
    throw new Error('invalid_repository_root');
  }
  try {
    const directory = await opendir(root);
    await directory.close();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error('invalid_repository_root');
    throw new Error('repository_unreadable');
  }
}

export class Auditor {
  constructor({ dataDir, agent, logger }) {
    this.dataDir = dataDir;
    this.agent = agent;
    this.logger = logger;
    this.running = new Map(); // auditId -> { cancel }
    this.listeners = new Map(); // auditId -> Set<fn>
    this.admissionTail = Promise.resolve();
    this.closing = false;
    this.writeChain = Promise.resolve(); // 账本写入队列
    this.evolutionTail = Promise.resolve();
    this.evolutionPending = new Map();
    this.backgroundTasks = new Set(); // 后台进化等不阻塞审计的任务
    this.pendingPermissions = new Map(); // 等待用户审批的 Agent 工具权限请求
  }

  onEvent(auditId, fn) {
    if (!this.listeners.has(auditId)) this.listeners.set(auditId, new Set());
    const listeners = this.listeners.get(auditId);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
      if (!listeners.size && this.listeners.get(auditId) === listeners) this.listeners.delete(auditId);
    };
  }

  emit(auditId, event) {
    for (const fn of this.listeners.get(auditId) ?? []) {
      try { fn(event); } catch { /* 监听器错误不影响审计 */ }
    }
  }

  async listAudits() {
    const { audits, skippedRecords } = await new Ledger(this.dataDir, 'x').listAuditInventory();
    return { audits: audits.map((audit) => ({ ...audit, running: this.running.has(audit.id) })), skippedRecords };
  }

  async listAuditPage({ q = '', page = 1, pageSize = 10 } = {}) {
    const { audits, skippedRecords } = await new Ledger(this.dataDir, 'x').listAuditInventory();
    const needle = String(q ?? '').trim().toLowerCase().slice(0, 200);
    const matches = audits.filter((audit) => {
      if (!needle) return true;
      const modelText = [
        audit.model?.providerId, audit.model?.modelId,
        ...Object.values(audit.models ?? {}).flatMap((m) => [m?.providerId, m?.modelId]),
      ].filter(Boolean).join(' ').toLowerCase();
      return [audit.id, audit.root, audit.stage, modelText].filter(Boolean).join(' ').toLowerCase().includes(needle);
    });
    const size = Math.max(1, Math.min(Math.floor(Number(pageSize)) || 10, 50));
    const total = matches.length;
    const totalPages = Math.ceil(total / size);
    const requested = Math.max(1, Math.floor(Number(page)) || 1);
    const current = totalPages > 0 ? Math.min(requested, totalPages) : 1;
    const rows = matches.slice((current - 1) * size, current * size)
      .map((audit) => ({ ...audit, running: this.running.has(audit.id) }));
    return { audits: rows, total, page: current, pageSize: size, totalPages, skippedRecords };
  }

  /** 页面快照：账本状态 + 运行中标记。LOW / INFO 一律不展示：快照里直接过滤掉。 */
  resolvePermission(auditId, sessionId, requestId, decision) {
    if (!['allowOnce', 'deny'].includes(decision)) throw new Error('invalid_permission_decision');
    const entry = this.pendingPermissions.get(String(sessionId) + '|' + String(requestId));
    if (!entry || entry.auditId !== auditId) return false;
    entry.resolve(decision);
    return true;
  }

  async snapshot(auditId, { includeLiveProgress = false } = {}) {
    const l = await this.openLedger(auditId);
    if (!l.state) return {};
    const active = this.running.get(auditId);
    const running = Boolean(active);
    const scanProgress = includeLiveProgress && active && !active.aborted && !l.state.cancelled && l.state.stage === 'scanning'
      ? active.scanProgress : null;
    const pendingPermissions = [...this.pendingPermissions.values()]
      .filter((p) => p.auditId === auditId)
      .map((p) => ({ sessionId: p.sessionId, requestId: p.requestId, toolName: p.toolName, reason: p.reason }));
    const pendingReviewCount = planPendingReviews(l.state.findings).count;
    const evolution = l.state.stage === 'done' ? await readEvolutionStatus(this.dataDir, auditId, l.state.evolutionQueuedAt) : null;
    return { ...reportState({ ...l.state, pendingReviewCount, running }), ...(pendingPermissions.length ? { pendingPermissions } : {}), ...(evolution ? { evolution } : {}), ...(scanProgress ? { scanProgress } : {}), running, canResume: !running && (l.state.stage !== 'done' || !l.state.composeDone || pendingReviewCount > 0) };
  }

  deleteAudit(id) { return this.admit(() => this.removeAudit(id)); }

  async removeAudit(id) {
    if (this.running.has(id)) throw new Error('audit_running');
    const ledger = await this.openLedger(id);
    if (!ledger.state) throw new Error('audit_not_found');
    const pending = [...this.evolutionPending.values()].filter((job) => job.auditId === id);
    await Promise.allSettled(pending.map((job) => job.task));
    await this.commit(() => rm(ledger.dir, { recursive: true }));
    this.emit(id, { type: 'deleted' });
    return true;
  }

  async openLedger(auditId) {
    const l = new Ledger(this.dataDir, auditId);
    await l.load();
    return l;
  }

  /** 阶段 0：估算规模。不调模型。 */
  async estimate(root) {
    await requireRepositoryDirectory(root);
    const files = await listSourceFiles(root);
    const byLang = {};
    for (const f of files) byLang[f.lang] = (byLang[f.lang] ?? 0) + 1;
    // 批次数按「有候选的文件」估算：没有候选的文件不进入 AI 判定。
    // 这里用历史比例粗估（约 8% 的源文件会产生候选），避免把全部文件都算进去误导耗时预期。
    const estimatedCandidateFiles = Math.ceil(files.length * 0.08);
    const batches = Math.ceil(estimatedCandidateFiles / BATCH_FILES);
    return { root, files: files.length, byLang, batches, estimated: true, revalidations: 0 };
  }

  /** 准备账本：保留变更摘要，但不跨源码版本继承审计结论。 */
  async prepareLedger(root, model, opts = {}) {
    const baseId = repoId(root);
    let ledger = await this.openLedger(opts.resumeId || baseId);
    if (opts.resumeId && (!ledger.state || ledger.state.root !== root)) throw new Error('audit_not_found');
    const isDone = ledger.state && ledger.state.stage === 'done' && ledger.state.composeDone;
    const retryable = isDone && planPendingReviews(ledger.state.findings).count > 0;
    let baseline = null;
    if (isDone || opts.restart) {
      try {
        const list = await new Ledger(this.dataDir, 'x').listAudits();
        for (const a of list) {
          if (a.root !== root || a.stage !== 'done') continue;
          const l = await this.openLedger(a.id);
          if (l.state?.fileHashes && (!baseline || (l.state.updatedAt ?? '') > (baseline.state.updatedAt ?? ''))) baseline = l;
        }
      } catch { /* 读不到基线则全量 */ }
    }
    const incomingModels = opts.models && typeof opts.models === 'object' ? opts.models : null;
    const unified = normalizeModel(model);
    const requested = { model: unified, models: incomingModels };
    const models = Object.fromEntries(MODEL_STAGES.map((stage) => [stage, stageModel(requested, stage)]));
    const modelSelection = Object.values(models).some(Boolean)
      ? { models, model: models.judge || models.explore || models.revalidate || models.compose || unified || null }
      : {};
    const fresh = async (files, hashes, incremental) => {
      if (this.closing) throw new Error('audit_service_closing');
      if (!files.length) throw new Error('no_supported_source_files');
      let id = baseId;
      if (ledger.state) {
        let guard = 0;
        do { id = baseId + '-' + (Date.now().toString(36) + Math.random().toString(36).slice(2, 5)).slice(-7); } while ((await this.openLedger(id)).state && guard++ < 5);
      }
      const filesForLedger = files.map((f) => ({ rel: f.rel, lang: f.lang }));
      const configFingerprint = await fingerprintRootConfig(root);
      if (this.closing) throw new Error('audit_service_closing');
      return Ledger.create(this.dataDir, { id, root, files: filesForLedger, fileHashes: hashes, configFingerprint, incremental, ...modelSelection });
    };
    if (opts.resumeId && isDone && !retryable) return { ledger, id: ledger.state.id, unchanged: true };
    if (baseline && !opts.resumeId && !opts.restart && isDone) {
      const files = await listSourceFiles(root);
      const hashes = await hashFiles(root, files);
      const oldH = baseline.state.fileHashes;
      const changed = [], added = [];
      for (const { rel } of files) {
        if (oldH[rel] == null) added.push(rel);
        else if (oldH[rel] !== hashes[rel]) changed.push(rel);
      }
      // hashFiles records an own key for every inventoried file, even when hashing fails.
      const removed = Object.keys(oldH).filter((rel) => !Object.hasOwn(hashes, rel));
      // 源文件哈希不包含部署配置、依赖锁和扫描器版本，不能证明整个审计输入未变。
      ledger = await fresh(files, hashes, { from: baseline.state.id, changed, added, removed,
        unchanged: files.length - changed.length - added.length, at: new Date().toISOString(), reusedConclusions: false });
      return { ledger, id: ledger.state.id, unchanged: false, created: true };
    } else if (!opts.resumeId && (opts.restart || !ledger.state || isDone)) {
      const files = await listSourceFiles(root);
      ledger = await fresh(files, await hashFiles(root, files));
      return { ledger, id: ledger.state.id, unchanged: false, created: true };
    }
    if (modelSelection.models) {
      if (opts.deferModelSelection === true) {
        return { ledger, id: ledger.state.id, unchanged: false, pendingModelSelection: modelSelection };
      }
      const changed = MODEL_STAGES.some((stage) =>
        JSON.stringify(stageModel(ledger.state, stage)) !== JSON.stringify(stageModel(modelSelection, stage)));
      if (changed && (ledger.state.stats?.agentRuns ?? 0) > 0) ledger.state.modelConfigurationChangedAfterCalls = true;
      Object.assign(ledger.state, modelSelection);
      await ledger.save();
    }
    return { ledger, id: ledger.state.id, unchanged: false };
  }

  /** 开始（或继续）一次审计。 */
  start(root, model, opts = {}) {
    return this.admit(() => this.startAudit(root, model, opts));
  }

  admit(fn) {
    if (this.closing) return Promise.reject(new Error('audit_service_closing'));
    const result = this.admissionTail.then(() => {
      if (this.closing) throw new Error('audit_service_closing');
      return fn();
    });
    this.admissionTail = result.catch(() => {});
    return result;
  }

  async startAudit(root, model, opts) {
    if (this.closing) throw new Error('audit_service_closing');
    await requireRepositoryDirectory(root);
    if (this.closing) throw new Error('audit_service_closing');
    const requestedId = opts.resumeId || repoId(root);
    if ((opts.resumeId || !opts.restart) && this.running.get(requestedId)?.ledger.state.root === root) {
      return { id: requestedId, status: 'running' };
    }
    const { ledger, id, unchanged, created, pendingModelSelection } = await this.prepareLedger(root, model, {
      ...opts, deferModelSelection: true,
    });
    if (created) {
      // The exclusive first save is the durable admission point for a new audit.
      if (this.closing) return { id, status: 'queued' };
      this.launchAudit(ledger);
      return { id, status: 'started' };
    }
    if (this.closing) throw new Error('audit_service_closing');
    if (unchanged) return { id, status: 'unchanged' };
    if (this.running.has(id)) return { id, status: 'running' };
    // 显式开始/继续允许恢复；关闭若抢在启动之前，则一次性恢复本次写入前的状态。
    const touched = ['cancelled', 'blocker', 'runtimeFailure'];
    if (pendingModelSelection) touched.push('models', 'model', 'modelConfigurationChangedAfterCalls');
    const previous = new Map(touched.filter((key) => Object.hasOwn(ledger.state, key))
      .map((key) => [key, ledger.state[key]]));
    for (const key of ['cancelled', 'blocker', 'runtimeFailure']) delete ledger.state[key];
    if (pendingModelSelection) {
      const changed = MODEL_STAGES.some((stage) =>
        JSON.stringify(stageModel(ledger.state, stage)) !== JSON.stringify(stageModel(pendingModelSelection, stage)));
      if (changed && (ledger.state.stats?.agentRuns ?? 0) > 0) ledger.state.modelConfigurationChangedAfterCalls = true;
      Object.assign(ledger.state, pendingModelSelection);
    }
    await ledger.save();
    if (this.closing) {
      let restored = false;
      for (const key of touched) {
        if (previous.has(key)) {
          if (ledger.state[key] !== previous.get(key)) { ledger.state[key] = previous.get(key); restored = true; }
        } else if (Object.hasOwn(ledger.state, key)) {
          delete ledger.state[key];
          restored = true;
        }
      }
      if (restored) {
        try { await ledger.save(); }
        catch {
          this.logger?.error?.('audit.resume.pause-restore-failed', { id });
          throw new Error('audit_resume_pause_not_restored');
        }
      }
      throw new Error('audit_service_closing');
    }
    this.launchAudit(ledger);
    return { id, status: 'started' };
  }

  launchAudit(ledger) {
    const { id, model, stats } = ledger.state;
    const cancel = { aborted: false, model, stats, ledger };
    this.running.set(id, cancel);
    cancel.task = Promise.resolve().then(() => this.run(ledger, cancel))
      .catch(async () => {
        if (cancel.aborted) return;
        const stage = ledger.state.stage;
        cancel.interrupted = true;
        cancel.aborted = true;
        for (const interrupt of cancel.interruptCalls ?? []) interrupt();
        this.logger?.error?.('audit.failed', { id, stage });
        try {
          await this.commit(async () => {
            const checkpoint = new Ledger(this.dataDir, id);
            await checkpoint.waitForWrites();
            await checkpoint.load();
            if (!checkpoint.state || checkpoint.state.stage === 'done' || checkpoint.state.cancelled) return;
            checkpoint.state.runtimeFailure = { stage, at: new Date().toISOString() };
            await checkpoint.save();
          });
        } catch { this.logger?.error?.('audit.failure-not-saved', { id, stage }); }
      })
      .finally(() => this.running.delete(id));
  }

  async shutdown() {
    this.closing = true;
    const active = [...this.running.values()];
    for (const c of active) {
      c.interrupted = true;
      c.aborted = true;
      for (const interrupt of c.interruptCalls ?? []) interrupt();
    }
    await Promise.allSettled([this.admissionTail, ...active.map((c) => c.task)]);
    // A finishing audit can enqueue evolution after its final ledger save.
    await Promise.allSettled([this.writeChain, this.evolutionTail]);
  }

  stop(auditId) { return this.admit(() => this.stopAudit(auditId)); }

  async stopAudit(auditId) {
    const c = this.running.get(auditId);
    if (c) { c.aborted = true; for (const interrupt of c.interruptCalls ?? []) interrupt(); }
    // Drain submitted snapshots before marking the durable checkpoint cancelled.
    const persisted = await this.commit(async () => {
      const checkpoint = new Ledger(this.dataDir, auditId);
      await checkpoint.waitForWrites();
      const state = await checkpoint.load();
      if (!state) throw new Error('audit_not_found');
      if (state.stage === 'done') return false;
      if (!state.cancelled) {
        state.cancelled = true;
        try { await checkpoint.save(); }
        catch (error) { throw new Error('audit_cancellation_not_saved', { cause: error }); }
      }
      return true;
    });
    return persisted;
  }

  /** 进程启动时调用：把所有未完成且未被用户取消的审计接着跑完。 */
  async resumeAll() {
    let inventory;
    try { inventory = await new Ledger(this.dataDir, 'x').listAuditInventory(); }
    catch {
      if (!this.closing) this.logger?.warn?.('audit.resume.inventory-unreadable');
      return [];
    }
    if (inventory.skippedRecords && !this.closing) {
      this.logger?.warn?.('audit.resume.records-skipped', { count: inventory.skippedRecords });
    }
    const out = [];
    for (const { id } of inventory.audits) {
      if (this.closing) break;
      await this.admit(async () => {
        if (this.closing || this.running.has(id)) return;
        let l;
        try { l = await this.openLedger(id); }
        catch {
          this.logger?.warn?.('audit.resume.skipped', { id });
          return;
        }
        if (this.closing || !l.state || l.state.cancelled || l.state.blocker || l.state.runtimeFailure) return;
        if (l.state.stage === 'done') {
          if (l.state.evolutionQueuedAt) this.startEvolution(l.state);
          return;
        }
        this.launchAudit(l);
        out.push(id);
      });
    }
    return out;
  }

  async run(ledger, cancel) {
    const s = ledger.state;
    const id = s.id;
    cancel.auditId ??= id;
    if (cancel.aborted) return;
    const save = () => cancel.aborted ? Promise.resolve() : ledger.save();
    // 已完成记录只补跑失败的复核、影响评估或标注。
    if (s.stage === 'done' && s.composeDone) {
      const plan = planPendingReviews(s.findings);
      if (!plan.count) return;
      s.stage = plan.revalidate.length ? 'explored' : plan.impact.length ? 'impact-reviewing' : 'labeling';
      await save();
    }
    // 旧账本停在 done 但没跑过组合狩猎：退回复核阶段入口，补跑语义探索与组合狩猎。
    if (s.stage === 'done') { s.stage = 'judged'; await save(); }
    // 已完成组合狩猎但缺少通用影响面复核或 AI 自动标注：只补跑收尾阶段。
    if (s.stage === 'impact-reviewing' || s.stage === 'labeling') {
      await this.finishAudit(s, cancel, save);
      return;
    }
    s.stats.startedAt ??= new Date().toISOString();

    // ---- 阶段 1：规则扫描 ----
    if (s.stage === 'scanning' || (s.stage === 'scanned' && !hasScanCheckpoint(s))) {
      s.stage = 'scanning';
      cancel.scanProgress = { done: 0, total: s.files.length };
      await save();
      this.emit(id, { type: 'stage', stage: 'scanning' });
      let done = 0;
      const all = s.files;
      const onProgress = () => {
        done++;
        if (cancel.aborted) return;
        cancel.scanProgress = { done, total: all.length };
        if (done % 20 === 0 || done === all.length) this.emit(id, { type: 'progress', stage: 'scanning', done, total: all.length });
      };
      if (cancel.aborted) return;
      const { candidates, stateFindings, perFile } = await scanFiles(all, {
        onProgress, shouldStop: () => cancel.aborted, loadSource: (f) => readAuditSource(s, f.rel),
      });
      if (cancel.aborted) return;
      s.candidates = candidates;
      s.stateFindings = stateFindings;
      s.perFile = perFile;
      s.stats.scanFailedFiles = 0;
      try {
        s.scopeGaps = await detectScopeGaps(s.root, all.filter((f) => Object.hasOwn(perFile, f.rel) && !perFile[f.rel].error));
      } catch {
        s.scopeGaps = [{ type: 'inventory', path: '.', state: 'unverified', reason: '无法核对子模块扫描范围' }];
      }
      if (cancel.aborted) return;
      const modSet = isModSet(s);
      for (const f of all) {
        if (!Object.hasOwn(s.perFile, f.rel)) s.perFile[f.rel] = { error: '扫描器未返回文件结果', kind: 'missing-result' };
        const scan = s.perFile[f.rel];
        // Scanner counts deduplicated candidates per file, including partial parse results.
        const c = scan.candidates ?? 0;
        f.candidates = c;
        if (scan.error) {
          s.stats.scanFailedFiles++;
          f.status = scanFailureFileStatus(scan, c);
          f.summary = '规则扫描未完成';
        } else if (modSet && !modSet.has(f.rel)) { f.status = 'analyzed'; f.summary = f.summary || '增量复用'; }
        else {
          f.status = c > 0 ? 'pending' : 'clean';
          if (f.summary === '规则扫描未完成') delete f.summary;
        }
      }
      if (cancel.aborted) return;
      s.scanCompletedAt = new Date().toISOString();
      s.stage = 'scanned';
      await save();
      this.emit(id, { type: 'stage', stage: 'scanned' });
    }
    if (cancel.aborted) return;

    // ---- 阶段 2：项目画像 ----
    if (!s.profile || (s.profile.parseError && ['scanned', 'profiling'].includes(s.stage))) {
      s.stage = 'profiling';
      await save();
      this.emit(id, { type: 'stage', stage: 'profiling' });
      const text = await this.runAgent(buildProfilePrompt(s.root), cancel, (ev) => {
        if (ev.type === 'tool.started') this.emit(id, { type: 'agent', stage: 'profiling', tool: ev.name });
      }, stageModel(s, 'judge'));
      if (cancel.aborted) return;
      const profile = text == null ? null : parseProfile(text);
      if (!profile || profile.parseError || cancel.blocker) {
        s.profile = null;
        s.stage = 'scanned';
        s.profileError = cancel.blocker ? null : text == null
          ? '项目画像失败：Agent 未返回结果'
          : '项目画像失败：返回内容无法解析或缺少摘要';
        if (cancel.blocker) s.blocker = cancel.blocker;
        await save();
        this.emit(id, { type: 'stage', stage: 'scanned' });
        return;
      }
      s.profile = profile;
      delete s.profileError;
      await save();
      this.emit(id, { type: 'profile', profile: s.profile });
    }
    if (cancel.aborted) return;

    // ---- 阶段 3：判定（按目录分批，并发） ----
    // 判定阶段可从三种状态进入：首次（scanned / profiling）和中断后续跑（judging）。
    if (s.stage === 'scanned' || s.stage === 'profiling' || s.stage === 'judging') {
      delete s.blocker;
      s.stage = 'judging';
      await save();
      this.emit(id, { type: 'stage', stage: 'judging' });
      // 续跑时，上次被标记为「未返回结果」的文件也要重新判定；
      // 本轮的失败批次自动补跑一轮（pass 1），仍失败才保留拒答记录等待下次续跑。
      let done = 0;
      const candidatesByFile = new Map();
      for (const candidate of s.candidates) {
        if (!candidatesByFile.has(candidate.file)) candidatesByFile.set(candidate.file, []);
        candidatesByFile.get(candidate.file).push(candidate);
      }
      for (let pass = 0; pass < 2; pass++) {
        const pending = pass === 0
          ? s.files.filter((f) => f.status === 'pending' || isRetryableJudgment(f))
          : s.files.filter((f) => isRetryableJudgment(f));
        const batches = makeBatches(pending, BATCH_FILES, s.candidates);
        if (batches.length === 0) break;
        s.stats.batchesTotal = pass === 0 ? batches.length : (s.stats.batchesTotal ?? 0) + batches.length;
        if (pass === 0) s.stats.batchesDone = 0;
        await save();
        const worker = async () => {
          while (!cancel.aborted) {
            const b = batches.shift();
            if (!b) return;
            const result = await this.judgeBatch(s, b, cancel, save, candidatesByFile);
            if (result == null) return;
            done++;
            s.stats.batchesDone = done;
            await save();
            this.emit(id, { type: 'progress', stage: 'judging', done, total: s.stats.batchesTotal });
          }
        };
        const workers = Array.from({ length: Math.min(JUDGE_CONCURRENCY, batches.length) }, worker);
        await Promise.all(workers);
        if (cancel.aborted || cancel.blocker) return;
      }
      s.judgeFailed = s.files.some(isRetryableJudgment);
      if (s.judgeFailed) { await save(); return; }
      s.stage = 'judged';
      delete s.blocker;
      await save();
      this.emit(id, { type: 'stage', stage: 'judged' });
    }
    if (cancel.aborted) return;

    // ---- 阶段 3.5：语义探索（规则扫描没覆盖到的目录，按假设驱动找规则看不见的问题） ----
    if (s.stage === 'judged' || s.stage === 'exploring') {
      // 续跑时，上次被标记为「未确认」的线索也要重新确认。
      s.exploreLeads ??= [];
      s.exploreLeads.filter((l) => l.status === 'unconfirmed').forEach((l) => { l.status = 'pending'; });
      s.stage = 'exploring';
      await save();
      this.emit(id, { type: 'stage', stage: 'exploring' });
      await this.explore(s, cancel, save);
      if (cancel.aborted || cancel.blocker || s.exploreFailed) return;
      reconcileState(s);
      await save();
      s.stage = 'explored';
      await save();
      this.emit(id, { type: 'stage', stage: 'explored' });
    }
    if (cancel.aborted) return;

    // ---- 阶段 4：对抗复核 ----
    // 复核阶段可能因进程被回收而中断：账本停在 revalidating 时也要能续跑。
    if (s.stage === 'judged' || s.stage === 'explored' || s.stage === 'revalidating' || s.stage === 'composing') {
      // 旧账本（没有语义探索阶段）停在 judged 时，先补跑语义探索。
      if (s.stage === 'judged') { s.stage = 'exploring'; await save(); await this.explore(s, cancel, save); if (cancel.aborted || cancel.blocker) return; reconcileState(s); await save(); s.stage = 'explored'; await save(); }
      if (s.stage === 'composing') {
        // 组合狩猎被中断：从这里续跑，不重做复核。
        await this.compose(s, cancel, save);
        if (cancel.aborted || cancel.blocker || !s.composeDone) return;
        await this.finishAudit(s, cancel, save);
        return;
      }
      s.stage = 'revalidating';
      // 旧账本里可能留有 LOW / INFO 发现：按约定不挖掘、不展示、不复核，进入复核前清掉。
      s.findings = s.findings.filter(reportable);
      reconcileState(s);
      await save();
      this.emit(id, { type: 'stage', stage: 'revalidating' });
      s.stats.revalidateTotal = planPendingReviews(s.findings).revalidate.length;
      s.stats.revalidateDone = 0;
      s.stats.revalidationChanged ??= 0;
      let done = 0;
      for (let pass = 0; pass < 2; pass++) {
        const targets = planPendingReviews(s.findings).revalidate.filter((f) => pass === 0 || f.revalidationFailed);
        if (targets.length === 0) break;
        if (pass === 1) { s.stats.revalidateTotal += targets.length; await save(); }
        const worker = async () => {
          while (!cancel.aborted) {
            const f = targets.shift();
            if (!f) return;
            const text = await this.runAgent(buildRevalidatePrompt(f, s.root), cancel, undefined, stageModel(s, 'revalidate'));
            const stopped = await this.commit(async () => {
              if (cancel.aborted) return true;
              if (text == null) {
                if (cancel.blocker) { s.blocker = cancel.blocker; s.stage = 'judged'; await save(); this.emit(s.id, { type: 'stage', stage: 'judged' }); return true; }
                f.rebuttalNotes = '复核 Agent 未返回结果，保留原结论。';
                f.revalidationFailed = true;
                f.revalidatedAt = new Date().toISOString();
                done++;
                s.stats.revalidateDone = done;
                await save();
                return false;
              }
              const v = parseRevalidate(text);
              if (v) {
                const prev = f.conclusion;
                f.previousConclusion = prev;
                f.conclusion = v.conclusion;
                f.confidence = v.confidence;
                f.rebuttalNotes = v.notes;
                if (v.rebuttals) f.rebuttals = { ...(f.rebuttals ?? {}), ...v.rebuttals };
                delete f.revalidationFailed;
                if (v.conclusion !== prev) {
                  f.revalidationChange = { from: prev, to: v.conclusion, reasoning: v.reasoning, at: new Date().toISOString() };
                  s.stats.revalidationChanged = (s.stats.revalidationChanged ?? 0) + 1;
                }
              } else {
                f.rebuttalNotes = '复核结果无法解析，保留原结论。';
                f.revalidationFailed = true;
              }
              f.revalidatedAt = new Date().toISOString();
              done++;
              s.stats.revalidateDone = done;
              await save();
              this.emit(id, { type: 'progress', stage: 'revalidating', done, total: s.stats.revalidateTotal });
              return false;
            });
            if (stopped) return;
          }
        };
        await Promise.all(Array.from({ length: Math.min(JUDGE_CONCURRENCY, targets.length) }, worker));
        if (cancel.aborted || cancel.blocker) return;
      }
      if (cancel.aborted || cancel.blocker) return;
      // 复核阶段结束：无论每条复核是否成功，都推进到组合狩猎，避免账本卡在 revalidating。
      s.stage = 'composing';
      await save();
      this.emit(id, { type: 'stage', stage: 'composing' });
      await this.compose(s, cancel, save);
      if (cancel.aborted || cancel.blocker || !s.composeDone) return;
      await this.finishAudit(s, cancel, save);
    }
  }

  /** 收尾阶段：通用影响面复核（所有 HIGH/CRITICAL）→ AI 自动标注 → done。 */
  async finishAudit(s, cancel, save) {
    const id = s.id;
    if (s.stage !== 'labeling') {
      s.stage = 'impact-reviewing';
      await save();
      this.emit(id, { type: 'stage', stage: 'impact-reviewing' });
      await this.reviewImpacts(s, cancel, save);
      if (cancel.aborted || cancel.blocker) return;
    }
    s.stage = 'labeling';
    await save();
    this.emit(id, { type: 'stage', stage: 'labeling' });
    await this.autoLabelFindings(s, cancel, save);
    if (cancel.aborted || cancel.blocker) return;
    s.stats.sourceReferences = await checkSourceReferences(s);
    if (s.configFingerprint?.complete) {
      const current = await fingerprintRootConfig(s.root);
      if (!current.complete || current.sha256 !== s.configFingerprint.sha256) s.configFingerprintChanged = true;
    }
    if (cancel.aborted || cancel.blocker) return;
    s.stage = 'done';
    delete s.blocker;
    s.stats.finishedAt = new Date().toISOString();
    s.evolutionQueuedAt = s.stats.finishedAt;
    await save();
    this.emit(id, { type: 'stage', stage: 'done' });
    // 自动进化在后台运行：不阻塞审计结束，也不回写审计状态；只写 dataDir 数据文件并留下日志。
    this.startEvolution(s);
  }

  /** 后台进化：失败只记录日志，不影响审计结果与状态。 */
  startEvolution(s) {
    const runKey = s.evolutionQueuedAt ?? null;
    const key = s.id + '|' + (runKey ?? '');
    if (this.evolutionPending.has(key)) return;
    const snapshot = {
      evolutionQueuedAt: runKey,
      id: s.id,
      root: s.root,
      scopeGaps: s.scopeGaps ?? [],
      exploreLeads: (s.exploreLeads ?? [])
        .filter((l) => l && l.channel === 'sink-expansion' && l.token)
        .map((l) => ({ channel: 'sink-expansion', token: l.token, status: l.status, file: l.file, line: l.line, originFindingId: l.originFindingId, findingId: l.findingId })),
      findings: (s.findings ?? []).map((f) => ({
        id: f.id, file: f.file, line: f.line, category: f.category, conclusion: f.conclusion, title: f.title,
        revalidationFailed: f.revalidationFailed, revalidatedAt: f.revalidatedAt, rebuttalNotes: f.rebuttalNotes,
        revalidationChange: f.revalidationChange, impactGate: f.impactGate, autoLabel: f.autoLabel,
      })),
    };
    const task = this.evolutionTail
      .then(() => runEvolution(this.dataDir, snapshot))
      .then((log) => {
        if (log.error) this.logger?.warn?.('evolution.failed', { id: s.id });
        else this.logger?.info?.('evolution.done', { id: s.id, signals: log.signals, evolved: log.evolved });
        this.emit(s.id, { type: 'evolution', at: log.at, signals: log.signals, evolved: log.evolved });
        return log;
      })
      .catch((e) => {
        this.logger?.warn?.('evolution.failed', { id: s.id, message: String(e?.message ?? e) });
        return null;
      });
    this.evolutionPending.set(key, { auditId: s.id, task });
    this.backgroundTasks.add(task);
    this.evolutionTail = task.catch(() => {});
    void this.evolutionTail.then(() => { this.backgroundTasks.delete(task); this.evolutionPending.delete(key); });
    return task;
  }

  /**
   * 组合狩猎：把已确认的发现连同它们赖以安全的假设交给 Agent，找「A 的产出喂进 B」的组合。
   * 每条组合假设再走一次确认会话；存活的组合落账为 chains，不产生新的 finding。
   */
  async compose(s, cancel, save) {
    s.chains ??= [];
    // 续跑时已经做过的组合不重做；但组合落账的发现仍需独立复核。
    if (s.composeDone) { await this.revalidateCompositionFindings(s, cancel, save); return; }
    const tps = s.findings.filter((f) => f.conclusion === 'true-positive' && (f.severityRank ?? 0) >= REVALIDATE_MIN_RANK);
    // 至少一条已确认发现；另一节点可以是待确认发现或依赖安全前提的已排除发现。
    if (tps.length === 0) { s.composeDone = true; await save(); return; }
    const makeObservation = (f, kind, safety) => ({
      id: f.id, area: f.file + ':' + f.line + ' ' + (f.sinkSymbol || ''), kind, claim: f.title,
      safety: safety + (f.impactProof?.missingLink ? ' [缺失前提] ' + f.impactProof.missingLink : ''),
      dataFlow: f.dataFlow || null, severity: f.severity, category: f.category,
      ...(Array.isArray(f.preconditions) && f.preconditions.length ? { preconditions: f.preconditions } : {}),
      ...(f.impactProof?.level ? { impactLevel: f.impactProof.level } : {}),
    });
    const buildObservations = () => [
      ...s.findings.filter((f) => f.conclusion === 'true-positive' && (f.severityRank ?? 0) >= REVALIDATE_MIN_RANK)
        .map((f) => makeObservation(f, 'TP',
          (f.reasoning || '') + (f.rebuttals?.protectedByGuard ? ' [有守卫]' : '') + (f.rebuttals?.allowed ? ' [有白名单/约束]' : ''))),
      // 待确认发现：若能与已证实能力或安全假设拼接成完整链，由确认会话独立判定。
      ...s.findings.filter((f) => f.conclusion === 'uncertain' && (f.severityRank ?? 0) >= REVALIDATE_MIN_RANK)
        .slice(0, 20)
        .map((f) => makeObservation(f, 'uncertain', f.rebuttalNotes || f.reasoning || '证据待确认')),
      // 复核排除、但依赖某个安全前提的发现：组合的价值正是击破这些前提。
      ...s.findings.filter((f) => f.conclusion === 'false-positive' && (f.severityRank ?? 0) >= REVALIDATE_MIN_RANK && (f.rebuttalNotes || f.rebuttals?.protectedByGuard || f.rebuttals?.allowed || f.rebuttals?.reachable === false))
        .slice(0, 30)
        .map((f) => makeObservation(f, 'FP-assumption',
          (f.rebuttalNotes || f.reasoning || '') + (f.rebuttals?.protectedByGuard ? ' [有守卫]' : '') + (f.rebuttals?.allowed ? ' [有白名单/约束]' : '') + (f.rebuttals?.reachable === false ? ' [被判定不可达]' : ''))),
    ];
    const observations = buildObservations();
    if (observations.length < 2) { s.composeDone = true; await save(); return; }
    // 规划会话只跑一次：续跑时直接用账本里留下的组合清单。
    if (!s.composePlanned) {
      const text = await this.runAgent(buildComposePrompt({ observations, profile: s.profile, root: s.root, existing: s.chains }), cancel, undefined, stageModel(s, 'compose'));
      if (text == null) {
        if (cancel.blocker) { s.blocker = cancel.blocker; await save(); }
        return;
      }
      if (cancel.aborted) return;
      const plan = extractJson(text);
      if (!plan || !Array.isArray(plan.compositions)) {
        s.refusals.push({ at: new Date().toISOString(), batch: [], note: '组合规划输出无法解析，等待继续审计', kind: 'failed' });
        await save(); return;
      }
      const known = new Set(observations.map((o) => o.id));
      const seen = new Set(s.chains.map((c) => c.id));
      const sequences = new Set(s.chains.map((c) => JSON.stringify(c.chain)));
      for (const c of parseCompositions(text)) {
        if (!c.id || seen.has(c.id) || !c.chain.every((x) => known.has(x))) continue;
        if (s.chains.length >= MAX_COMPOSE_CHAINS) break;
        const sequence = JSON.stringify(c.chain);
        if (sequences.has(sequence)) continue;
        sequences.add(sequence);
        seen.add(c.id);
        s.chains.push({ ...c, status: 'unconfirmed', at: new Date().toISOString() });
      }
      s.composePlanned = true;
      await save();
    }
    await this.verifyComposeChains(s, observations, cancel, save);
    if (cancel.aborted || cancel.blocker) return;
    reconcileState(s);
    await save();
    await this.revalidateCompositionFindings(s, cancel, save);
    if (cancel.aborted || cancel.blocker) return;

    // 有界追加轮：第一轮确认的新组合发现，允许再与其他观察串联一次。
    const followUpIds = s.findings
      .filter((f) => f.conclusion === 'true-positive' && (f.severityRank ?? 0) >= REVALIDATE_MIN_RANK &&
        (f.channel === 'composition' || (Array.isArray(f.compositionIds) && f.compositionIds.length > 0)))
      .map((f) => f.id);
    if (!s.composeFollowUpPlanned && followUpIds.length > 0 && s.chains.length < MAX_COMPOSE_CHAINS) {
      const fresh = buildObservations();
      const text = await this.runAgent(buildComposePrompt({
        observations: fresh, profile: s.profile, root: s.root, existing: s.chains, followUp: followUpIds,
      }), cancel, undefined, stageModel(s, 'compose'));
      if (cancel.aborted) return;
      if (cancel.blocker) { s.blocker = cancel.blocker; await save(); return; }
      const plan = text == null ? null : extractJson(text);
      if (!plan || !Array.isArray(plan.compositions)) {
        s.refusals.push({ at: new Date().toISOString(), batch: [], note: '追加组合规划未返回有效结果，等待继续审计', kind: 'failed' });
        await save();
        return;
      }
      s.composeFollowUpPlanned = true;
      const known = new Set(fresh.map((o) => o.id));
      const seen = new Set(s.chains.map((c) => c.id));
      const sequences = new Set(s.chains.map((c) => JSON.stringify(c.chain)));
      const followSet = new Set(followUpIds);
      let added = 0;
      if (plan && Array.isArray(plan.compositions)) {
        for (const c of parseCompositions(text)) {
          if (!c.id || seen.has(c.id) || !c.chain.every((x) => known.has(x)) || !c.chain.some((x) => followSet.has(x))) continue;
          if (s.chains.length >= MAX_COMPOSE_CHAINS) break;
          const sequence = JSON.stringify(c.chain);
          if (sequences.has(sequence)) continue;
          sequences.add(sequence);
          seen.add(c.id);
          s.chains.push({ ...c, status: 'unconfirmed', at: new Date().toISOString() });
          added++;
        }
      } else if (text != null) {
        this.logger?.warn?.('compose.followup.invalid', {});
      }
      await save();
      if (added > 0) {
        await this.verifyComposeChains(s, fresh, cancel, save);
        if (cancel.aborted || cancel.blocker) return;
        reconcileState(s);
        await save();
        await this.revalidateCompositionFindings(s, cancel, save);
        if (cancel.aborted || cancel.blocker) return;
      }
    }
    s.composeDone = s.chains.every((c) => c.status !== 'unconfirmed');
    await save();
  }

  /** 确认未决的组合链；失败项自动补跑一轮后标记 unresolved，避免阻塞收尾。 */
  async verifyComposeChains(s, observations, cancel, save) {
    s.stats.composeTotal = s.chains.length;
    s.stats.composeDoneCount = s.chains.filter((c) => c.status !== 'unconfirmed').length;
    for (let pass = 0; pass < 2; pass++) {
      const todo = s.chains.filter((c) => c.status === 'unconfirmed');
      if (todo.length === 0) break;
      for (let i = 0; i < todo.length; i += JUDGE_CONCURRENCY) {
        if (cancel.aborted || cancel.blocker) return;
        const slice = todo.slice(i, i + JUDGE_CONCURRENCY);
        const results = await Promise.all(slice.map((c) => this.runAgent(buildComposeVerifyPrompt(c, observations, s.root), cancel, undefined, stageModel(s, 'compose'))));
        if (cancel.aborted) return;
        if (cancel.blocker) { s.blocker = cancel.blocker; await save(); return; }
        await this.commit(async () => {
          if (cancel.aborted || cancel.blocker) return;
          for (let k = 0; k < slice.length; k++) {
            const t = results[k], c = slice[k];
            const idx = s.chains.findIndex((x) => x.id === c.id);
            if (idx < 0) continue;
            const v = t == null ? null : parseComposeVerify(t);
            const now = new Date().toISOString();
            // 只有明确 true-positive 且带有效 finding 才算确认；模型给出明确 uncertain 记为存疑；
            // 只有调用失败、解析失败或 TP 缺 finding 才保持 unconfirmed 进入补跑/未决。
            let status = 'unconfirmed';
            let findingId = c.findingId ?? null;
            if (v?.conclusion === 'false-positive') status = 'rejected';
            else if (v?.conclusion === 'true-positive' && v.finding) {
              const f = v.finding;
              status = f.conclusion === 'true-positive' ? 'confirmed' : 'uncertain';
              const existingIdx = s.findings.findIndex((x) => x.id === f.id);
              if (existingIdx >= 0) {
                const ex = s.findings[existingIdx];
                const rank = Math.max(ex.severityRank ?? 0, f.severityRank ?? 0);
                const sev = rank >= 5 ? 'CRITICAL' : rank >= 4 ? 'HIGH' : 'MEDIUM';
                s.findings[existingIdx] = {
                  ...ex, ...f, severity: sev, severityRank: rank,
                  revalidatedAt: null, compositionVerified: status === 'confirmed',
                  compositionIds: [...new Set([...(ex.compositionIds ?? []), c.id])],
                  reasoning: (ex.reasoning || '') + '\n[组合 ' + c.id + '] ' + (v.reasoning || ''),
                  updatedAt: now,
                };
                const updated = s.findings[existingIdx];
                delete updated.impactReview;
                delete updated.impactReviewedAt;
                delete updated.autoLabel;
                updated.impactReviewFailed = true;
                applyImpactGate(updated);
              } else {
                const fnew = {
                  ...f, createdAt: now, updatedAt: now, revalidatedAt: null, compositionVerified: status === 'confirmed',
                  compositionIds: [c.id],
                  reasoning: (f.reasoning || '') + (v.reasoning ? '\n[组合确认 ' + c.id + '] ' + v.reasoning : ''),
                };
                applyImpactGate(fnew);
                s.findings.push(fnew);
              }
              findingId = s.findings[existingIdx >= 0 ? existingIdx : s.findings.length - 1].id;
            } else if (v?.conclusion === 'uncertain') status = 'uncertain';
            s.chains[idx] = {
              ...c, status, findingId,
              reasoning: String(v?.reasoning ?? (t == null ? '确认会话未返回结果' : '确认结果无法解析')),
              notes: String(v?.notes ?? ''), at: now,
            };
            s.stats.composeDoneCount = s.chains.filter((x) => x.status !== 'unconfirmed').length;
          }
          await save();
        });
        if (cancel.blocker) { s.blocker = cancel.blocker; await save(); }
        if (cancel.aborted || cancel.blocker) return;
      }
    }
    const unresolved = s.chains.filter((c) => c.status === 'unconfirmed');
    for (const c of unresolved) {
      c.status = 'unresolved';
      if (!String(c.reasoning ?? '').trim()) c.reasoning = '确认会话未返回有效结果，已标记为未决';
      s.refusals.push({ at: new Date().toISOString(), batch: [c.id], note: '组合链 ' + c.id + ' 确认未返回有效结果，已标记为未决', kind: 'failed' });
    }
    s.stats.composeDoneCount = s.chains.filter((c) => c.status !== 'unconfirmed').length;
    await save();
  }

  /** 组合落账的发现走一次独立盲审复核，避免组合确认直接定论。 */
  async revalidateCompositionFindings(s, cancel, save) {
    // 失败项自动补跑一轮：pass 0 复核新落账的组合发现，pass 1 只重试失败的。
    for (let pass = 0; pass < 2; pass++) {
      const targets = planPendingReviews(s.findings).revalidate.filter((f) => (f.channel === 'composition' || f.compositionIds?.length > 0) && (pass === 0 || f.revalidationFailed));
      if (targets.length === 0) continue;
      const worker = async () => {
        while (!cancel.aborted && !cancel.blocker) {
          const f = targets.shift();
          if (!f) return;
          const text = await this.runAgent(buildRevalidatePrompt(f, s.root), cancel, undefined, stageModel(s, 'revalidate'));
          await this.commit(async () => {
            if (cancel.aborted) return;
            if (text == null) {
              if (cancel.blocker) { s.blocker = cancel.blocker; await save(); return; }
              f.revalidationFailed = true;
              f.rebuttalNotes = '组合发现复核未返回结果，保留组合确认结论。';
              f.revalidatedAt = new Date().toISOString();
              await save();
              return;
            }
            const v = parseRevalidate(text);
            if (v) {
              const prev = f.conclusion;
              f.previousConclusion = prev;
              f.conclusion = v.conclusion;
              f.confidence = v.confidence;
              f.rebuttalNotes = v.notes;
              if (v.rebuttals) f.rebuttals = { ...(f.rebuttals ?? {}), ...v.rebuttals };
              if (v.conclusion !== prev) {
                f.revalidationChange = { from: prev, to: v.conclusion, reasoning: v.reasoning, at: new Date().toISOString() };
                s.stats.revalidationChanged = (s.stats.revalidationChanged ?? 0) + 1;
              }
              delete f.revalidationFailed;
            } else {
              f.revalidationFailed = true;
              f.rebuttalNotes = '组合发现复核结果无法解析，保留组合确认结论。';
            }
            f.revalidatedAt = new Date().toISOString();
            await save();
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(JUDGE_CONCURRENCY, targets.length) }, worker));
      if (cancel.aborted || cancel.blocker) return;
    }
  }

  /** 通用影响面复核：所有 HIGH/CRITICAL 真阳性都必须验证最后一跳最终影响，而不只针对 RCE 或组合发现。 */
  async reviewImpacts(s, cancel, save) {
    let done = 0;
    for (let pass = 0; pass < 2; pass++) {
      const targets = planPendingReviews(s.findings).impact.filter((f) => pass === 0 || f.impactReviewFailed);
      if (!targets.length) break;
      if (pass === 0) {
        s.stats.impactTotal = targets.length;
        s.stats.impactDone = 0;
        done = 0;
      } else s.stats.impactTotal = (s.stats.impactTotal ?? 0) + targets.length;
      await save();
      const queue = targets.slice();
      const worker = async () => {
        while (!cancel.aborted && !cancel.blocker) {
          const f = queue.shift();
          if (!f) return;
          const text = await this.runAgent(buildImpactReviewPrompt(f, s.root), cancel, undefined, stageModel(s, 'revalidate'));
          await this.commit(async () => {
            if (cancel.aborted) return;
            const fallback = (reason) => ({ level: f.category === 'env-injection' ? 'env-injection' : 'other', proven: false, rceProven: false, severity: 'HIGH', executionPrimitive: '', evidence: [], missingLink: reason, reasoning: reason });
            if (text == null) {
              if (cancel.blocker) { s.blocker = cancel.blocker; s.stage = 'impact-reviewing'; await save(); return; }
              applyImpactGate(f, fallback('影响面复核未返回结果，最终影响保守降级为待验证。'));
              f.impactReviewFailed = true;
              done++; s.stats.impactDone = done;
              await save();
              return;
            }
            const review = parseImpactReview(text);
            applyImpactGate(f, review || fallback('影响面复核结果无法解析，最终影响保守降级为待验证。'));
            if (review) delete f.impactReviewFailed; else f.impactReviewFailed = true;
            done++; s.stats.impactDone = done;
            await save();
            this.emit(s.id, { type: 'progress', stage: 'impact-reviewing', done, total: s.stats.impactTotal });
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(JUDGE_CONCURRENCY, targets.length) }, worker));
      if (cancel.aborted || cancel.blocker) return;
    }
    for (const f of s.findings || []) applyImpactGate(f);
    await save();
  }

  /** AI 自动标注：对每条可报告发现独立给出 true-positive / false-positive / uncertain 标签与证据。 */
  async autoLabelFindings(s, cancel, save) {
    let done = 0;
    for (let pass = 0; pass < 2; pass++) {
      const targets = planPendingReviews(s.findings).label.filter((f) => pass === 0 || f.autoLabelFailed);
      if (!targets.length) break;
      if (pass === 0) {
        s.stats.autoLabelTotal = targets.length;
        s.stats.autoLabelDone = 0;
        done = 0;
      } else s.stats.autoLabelTotal = (s.stats.autoLabelTotal ?? 0) + targets.length;
      await save();
      const queue = targets.slice();
      const worker = async () => {
        while (!cancel.aborted && !cancel.blocker) {
          const f = queue.shift();
          if (!f) return;
          const model = stageModel(s, 'label');
          const text = await this.runAgent(buildAutoLabelPrompt(f, s.root), cancel, undefined, model);
          await this.commit(async () => {
            if (cancel.aborted) return;
            const reviewer = model ? 'ai:' + model.providerId + '/' + model.modelId : 'ai:runtime-default';
            if (text == null) {
              if (cancel.blocker) { s.blocker = cancel.blocker; s.stage = 'labeling'; await save(); return; }
              f.autoLabel = normalizeAutoLabel({
                label: 'uncertain', confidence: 'low', evidence: [],
                reasoning: 'AI 自动标注未返回结果，保留为不确定', reviewer, model, at: new Date().toISOString(),
              });
              f.autoLabelFailed = true;
              done++; s.stats.autoLabelDone = done;
              await save();
              return;
            }
            const parsed = parseAutoLabel(text);
            f.autoLabel = normalizeAutoLabel(parsed || {
              label: 'uncertain', confidence: 'low', evidence: [],
              reasoning: 'AI 自动标注结果无法解析，保留为不确定', reviewer, model, at: new Date().toISOString(),
            });
            if (f.autoLabel) { f.autoLabel.reviewer = reviewer; f.autoLabel.model = model || null; f.autoLabel.at = new Date().toISOString(); }
            if (parsed) delete f.autoLabelFailed; else f.autoLabelFailed = true;
            done++; s.stats.autoLabelDone = done;
            await save();
            this.emit(s.id, { type: 'progress', stage: 'labeling', done, total: s.stats.autoLabelTotal });
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(JUDGE_CONCURRENCY, targets.length) }, worker));
      if (cancel.aborted || cancel.blocker) return;
    }
    await save();
  }

  /**
   * 语义探索：把规则扫描没有产生候选的目录按大小分组，并发让 Agent 探索。
   * 探索产出的线索进入判定阶段同样的证据纪律：带完整追踪链的才落账为发现。
   */
  async explore(s, cancel, save) {
    delete s.exploreFailed;
    const covered = new Set(s.candidates.map((c) => c.file));
    const entryFiles = await findEntryFiles(s.root, s.files);
    const entrySet = new Set(entryFiles);
    s.stats.entryMode = 'entry-file-module-review';
    const recountEntryFiles = () => {
      const reviewed = reportedDirectories(s.exploreCoverage);
      s.stats.entryCovered = entryFiles.filter((rel) => reviewed.has(sourceDirectory(rel))).length;
    };
    s.stats.entryTotal = entryFiles.length;
    const byDir = new Map();
    for (const f of s.files) {
      const d = sourceDirectory(f.rel);
      if (!byDir.has(d)) byDir.set(d, []);
      byDir.get(d).push(f.rel);
    }
    // RSI：按项目画像与语言检索最多 3 条结构化经验，注入本轮探索，不增长常驻 prompt。
    const playbookLib = await loadPlaybooks(this.dataDir).catch(() => []);
    const selectedPlaybooks = selectPlaybooks(playbookLib, {
      profile: s.profile,
      languages: [...new Set(s.files.map((f) => f.lang))],
      text: [...byDir.keys()].join('\n'),
      limit: 3,
    });
    s.playbooksUsed = selectedPlaybooks.map((p) => ({ id: p.id, title: p.title }));
    const entryIn = (list) => list.filter((rel) => entrySet.has(rel)).length;
    const coveredIn = (list) => list.filter((rel) => covered.has(rel)).length;
    // 全部源文件都纳入语义探索；入口和已有候选的目录优先（候选只代表规则的数据流视角，不能当成已审过）。
    const uncovered = [...byDir.entries()].sort((x, y) => entryIn(y[1]) - entryIn(x[1]) || coveredIn(y[1]) - coveredIn(x[1]) || y[1].length - x[1].length);
    const chunks = [];
    s.exploreCompletedDirs ??= [];
    const doneDirs = new Set(s.exploreCompletedDirs);
    let cur = [], curFiles = 0;
    for (const [d, list] of uncovered) {
      if (doneDirs.has(d)) continue;
      if (cur.length > 0 && (cur.length >= EXPLORE_DIRS_PER_SESSION || curFiles + list.length > EXPLORE_FILES_PER_SESSION)) { chunks.push(cur); cur = []; curFiles = 0; }
      cur.push(d); curFiles += list.length;
    }
    if (cur.length) chunks.push(cur);
    s.stats.exploreBudgetSkippedDirs = chunks.slice(EXPLORE_MAX_SESSIONS).flat().length;
    if (chunks.length > EXPLORE_MAX_SESSIONS) {
      s.stats.exploreSkippedSessions = (s.stats.exploreSkippedSessions ?? 0) + (chunks.length - EXPLORE_MAX_SESSIONS);
      chunks.length = EXPLORE_MAX_SESSIONS;
    }
    s.stats.exploreTotal = (s.stats.exploreDone ?? 0) + chunks.length;
    s.stats.exploreDone = s.stats.exploreDone ?? 0;
    s.exploreCoverage ??= [];
    s.exploreLeads ??= [];
    await save();
    let done = s.stats.exploreDone;
    const worker = async () => {
      while (!cancel.aborted && !s.exploreFailed) {
        const dirs = chunks.shift();
        if (!dirs) return;
        // 失败批次自动补跑一轮（含输出无法解析）；两轮都失败才标记 exploreFailed。
        for (let attempt = 0; attempt < 2 && !cancel.aborted && !s.exploreFailed; attempt++) {
          if (attempt > 0) { await new Promise((r) => setTimeout(r, 1500)); if (cancel.aborted || cancel.blocker) return; }
          const text = await this.runAgent(buildExplorePrompt({ dirs, covered: [...covered], profile: s.profile, root: s.root, entryFiles: dirs.flatMap((d) => (byDir.get(d) ?? []).filter((rel) => entrySet.has(rel))).slice(0, 20), playbooks: selectedPlaybooks }), cancel, undefined, stageModel(s, 'explore'));
          const outcome = await this.commit(async () => {
            if (cancel.aborted) return 'stop';
            if (text == null) {
              if (cancel.blocker) { s.blocker = cancel.blocker; s.stage = 'judged'; await save(); this.emit(s.id, { type: 'stage', stage: 'judged' }); return 'stop'; }
              if (attempt === 0) return 'retry';
              s.refusals.push({ at: new Date().toISOString(), batch: dirs, note: '语义探索 Agent 未返回结果：' + (cancel.lastError ?? '未知原因'), kind: 'failed' });
              s.exploreFailed = true; await save();
              return 'stop';
            }
            const out = parseExplore(text);
            if (out.parseError) {
              if (attempt === 0) return 'retry';
              s.refusals.push({ at: new Date().toISOString(), batch: dirs, note: '语义探索输出无法解析', kind: 'failed' });
              s.exploreFailed = true; await save();
              return 'stop';
            }
            const assigned = new Set(dirs);
            const statements = out.coverage.filter((c) => assigned.has(c.module));
            const at = new Date().toISOString();
            s.exploreCoverage = s.exploreCoverage.filter((c) => !assigned.has(c?.module));
            for (const c of statements) s.exploreCoverage.push({ ...c, at });
            for (const x of out.findings) {
              if (!s.files.some((f) => f.rel === x.file) || !Number.isInteger(x.line) || x.line < 1) continue;
              if (!s.exploreLeads.some((l) => l.file === x.file && l.line === x.line && l.slug === x.slug)) s.exploreLeads.push({ ...x, dirs, at: new Date().toISOString(), status: 'pending' });
            }
            s.exploreCompletedDirs = [...new Set([...s.exploreCompletedDirs, ...dirs])];
            recountEntryFiles();
            done++; s.stats.exploreDone = done; await save();
            this.emit(s.id, { type: 'progress', stage: 'exploring', done, total: s.stats.exploreTotal });
            return 'ok';
          });
          if (outcome === 'ok') break;
          if (outcome === 'stop') return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(EXPLORE_CONCURRENCY, chunks.length) }, worker));
    // 有批次失败时停在探索阶段，等待用户点击「继续审计」重试，不进入线索确认。
    if (s.exploreFailed || cancel.aborted || cancel.blocker) return;
    // RSI：对判定阶段已确认的 HIGH/CRITICAL 发现做共享 sink 反向扩展，新增线索同样走确认。
    await this.addSinkExpansionLeads(s);
    s.stats.leadTotal = s.exploreLeads.length;
    s.stats.leadDone = s.exploreLeads.filter((l) => l.status === 'confirmed' || l.status === 'rejected').length;
    await save();
    // 线索确认失败自动补跑一轮：pass 0 处理 pending，pass 1 只重试未确认的（调用失败或输出无法解析）。
    for (let pass = 0; pass < 2; pass++) {
      const leads = s.exploreLeads.filter((l) => l.status === (pass === 0 ? 'pending' : 'unconfirmed'));
      if (leads.length === 0) break;
      await this.confirmLeads(s, leads, cancel, save, { finalPass: pass === 1 });
      if (cancel.aborted || cancel.blocker) return;
    }
    // RSI：新确认的高危 finding 可能暴露共享 sink，再扩展最多两轮并确认新线索。
    for (let round = 0; round < 2 && !s.exploreFailed && !cancel.aborted && !cancel.blocker; round++) {
      const added = await this.addSinkExpansionLeads(s);
      if (added === 0) break;
      for (let pass = 0; pass < 2; pass++) {
        const leads = s.exploreLeads.filter((l) => l.channel === 'sink-expansion' && l.status === (pass === 0 ? 'pending' : 'unconfirmed'));
        if (leads.length === 0) break;
        await this.confirmLeads(s, leads, cancel, save, { finalPass: pass === 1 });
        if (cancel.aborted || cancel.blocker) return;
      }
      s.stats.leadTotal = s.exploreLeads.length;
      s.stats.leadDone = s.exploreLeads.filter((l) => l.status === 'confirmed' || l.status === 'rejected').length;
      await save();
    }
    if (s.exploreFailed) { await save(); return; }
    recountEntryFiles();
    s.stats.exploreUnreportedDirs = missingDirectoryStatements(s.files, s.exploreCoverage).length;
    await save();
  }
  /** 确认一批探索/扩展线索，落账为发现或否决；失败线索留给下一轮。 */
  async confirmLeads(s, leads, cancel, save, { finalPass = false } = {}) {
    for (let i = 0; i < leads.length; i += JUDGE_CONCURRENCY) {
      if (cancel.aborted || cancel.blocker) return;
      const slice = leads.slice(i, i + JUDGE_CONCURRENCY);
      const results = await Promise.all(slice.map((l) => this.confirmLead(s, l, cancel)));
      await this.commit(async () => {
        for (let k = 0; k < slice.length; k++) {
          const r = results[k];
          const l = slice[k];
          if (r == null || r.retry) {
            l.status = 'unconfirmed';
            if (cancel.blocker) s.blocker = cancel.blocker;
            if (finalPass) s.exploreFailed = true;
            continue;
          }
          if (r.finding) {
            const existing = s.findings.find((x) => x.id === r.finding.id);
            if (existing) { Object.assign(existing, r.finding, { updatedAt: new Date().toISOString() }); l.status = 'confirmed'; l.findingId = r.finding.id; }
            else { s.findings.push({ ...r.finding, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), revalidatedAt: null, channel: 'semantic' }); l.status = 'confirmed'; l.findingId = r.finding.id; }
          } else { l.status = 'rejected'; l.reason = r.reason; }
        }
        s.stats.leadDone = s.exploreLeads.filter((l) => l.status === 'confirmed' || l.status === 'rejected').length;
        await save();
      });
    }
  }

  /** RSI：从已确认发现反向扩展共享 sink 的其他调用点，加入待确认线索。 */
  async addSinkExpansionLeads(s) {
    const added = await expandSinkSurfaces({ root: s.root, files: s.files, findings: s.findings, leads: s.exploreLeads });
    if (!added.length) return 0;
    s.exploreLeads.push(...added);
    s.stats.expandedLeads = (s.stats.expandedLeads ?? 0) + added.length;
    return added.length;
  }

  /** 确认一条探索线索：真追代码，产出与判定阶段同形状的发现。 */
  async confirmLead(s, lead, cancel) {
    const prompt = [
      '确认或否决下面这条探索线索。仓库根目录：' + s.root,
      '',
      '线索（JSON）：' + JSON.stringify({ file: lead.file, line: lead.line, slug: lead.slug, note: lead.note, snippet: lead.snippet }),
      '',
      '协议：',
      '- 用读取 / 搜索工具核对完整上下文，追调用方与被调用方，每一跳引用 file:line。',
      '- 核查三要素：sink × source × entry，三者缺一不是漏洞。',
      '- 回答六个反驳问题：是否参数化、是否可达、是否业务方法、是否有白名单、输入是否用户可控、是否有守卫。六问全部不成立才是 true-positive。',
      '- 只做静态分析。只报告 MEDIUM 及以上的问题。finding.severity 必须显式写 CRITICAL / HIGH / MEDIUM，缺失视为无效。',
      '- ' + ZH_TEXT_RULE,
      '- ' + CATEGORY_RULE,
      '- ' + EVIDENCE_FIELDS_RULE,
      '- ' + IMPACT_RULE,
      '- ' + HIGH_RISK_RULE,
      '- ' + DEEP_EVIDENCE_RULE,
      '',
      '只输出严格 JSON（不要代码块）：',
      '{"conclusion":"true-positive|false-positive|uncertain","finding":null}',
      'conclusion 为 true-positive 时 finding 不能为空，形状与判定阶段完全一致：',
      FINDING_SCHEMA_JSON,
    ].join('\n');
    const text = await this.runAgent(prompt, cancel, undefined, stageModel(s, 'explore'));
    if (text == null) return null;
    const j = extractJson(text);
    if (!j) return { finding: null, reason: '线索确认输出无法解析', retry: true };
    if (j.conclusion !== 'true-positive' || !j.finding) return { finding: null, reason: String(j.reasoning ?? '') || '线索被否决' };
    if (!['CRITICAL', 'HIGH', 'MEDIUM'].includes(String(j.finding.severity ?? '').toUpperCase())) return { finding: null, reason: '确认结果缺少明确严重度', retry: true };
    return { finding: normalizeFinding({ ...j.finding, channel: 'semantic' }) };
  }

  /** 把对账本的修改排队执行：并发调用时按顺序逐个运行，避免写入互相覆盖。 */
  async commit(fn) {
    const prev = this.writeChain;
    const next = prev.then(() => fn());
    this.writeChain = next.catch(() => {});
    return next;
  }

  async judgeBatch(s, batch, cancel, save, candidatesByFile) {
    const files = [];
    for (const f of batch) {
      if (cancel.aborted) return null;
      const input = await readAuditSource(s, f.rel);
      if (input.error) {
        return this.commit(async () => {
          if (cancel.aborted) return null;
          const reason = 'AI 判定未启动：' + input.error;
          for (const member of batch) { member.status = 'judge-failed'; member.summary = reason; }
          s.refusals.push({ at: new Date().toISOString(), batch: [f.rel], note: reason, kind: 'failed' });
          return { findings: [], refusals: [reason] };
        });
      }
      const candidates = candidatesByFile ? (candidatesByFile.get(f.rel) ?? []) : s.candidates.filter((c) => c.file === f.rel);
      files.push({ rel: f.rel, lang: f.lang, code: input.code, candidates });
    }
    const text = await this.runAgent(buildJudgePrompt({ files, profile: s.profile, root: s.root }), cancel, (ev) => {
      if (ev.type === 'tool.started') this.emit(s.id, { type: 'agent', stage: 'judging', tool: ev.name, file: batch[0]?.rel });
    }, stageModel(s, 'judge'));
    // 账本写入串行化：Agent 调用并发执行，但对账本的修改排队逐个落盘，避免互相覆盖。
    return this.commit(async () => {
      if (cancel.aborted) return null;
      if (text == null) {
        if (cancel.blocker) {
          s.blocker = cancel.blocker;
          s.stage = 'scanned'; // 回到判定前，授权后可续跑
          await save();
          this.emit(s.id, { type: 'stage', stage: 'scanned' });
          return null;
        }
        const reason = cancel.lastError ?? 'Agent 未返回结果';
        for (const f of batch) { f.status = 'judge-failed'; f.summary = reason; }
        s.refusals.push({ at: new Date().toISOString(), batch: batch.map((x) => x.rel), note: reason, kind: 'failed' });
        return { findings: [], refusals: [reason] };
      }
      const out = parseJudgeOutput(text);
      const now = new Date().toISOString();
      if (out.parseError) {
        for (const f of batch) {
          f.status = 'judge-failed';
          f.summary = '判定输出无法完整解析';
        }
        s.refusals.push({ at: now, batch: batch.map((x) => x.rel), note: '判定输出无法完整解析', kind: 'failed' });
        return out;
      }
      for (const f of out.findings) {
        const existing = s.findings.find((x) => x.id === f.id);
        if (existing) { Object.assign(existing, f, { updatedAt: now }); continue; }
        s.findings.push({ ...f, createdAt: now, updatedAt: now, revalidatedAt: null });
      }
      for (const r of out.refusals) s.refusals.push({ at: now, batch: batch.map((x) => x.rel), note: r, kind: /缺少必要字段|无法解析/.test(r) ? 'failed' : 'model' });
      for (const f of batch) {
        const n = out.findings.filter((x) => x.file === f.rel).length;
        f.status = n > 0 ? 'analyzed' : out.refusals.length > 0 ? 'refused' : 'analyzed';
        f.summary = n > 0 ? `${n} 条发现` : out.refusals.length > 0 ? '模型拒答，已留痕' : '未发现问题';
      }
      return out;
    });
  }

  /**
   * 调一次 Agent。返回文本；取消或失败返回 null。
   * 审计只需要读文件：Agent 请求执行命令或修改文件时一律拒绝，读取文件时放行。
   * 这样审计过程中不会弹出权限确认，也不会对被审计仓库做任何修改。
   */
  async runAgent(prompt, cancel, onEvent, model) {
    if (cancel.aborted) return null;
    // Agent 调用可能无响应地失败（并发下偶发）：失败时自动重试一次，仍失败才记为未返回。
    let text = await this.runAgentOnce(prompt, cancel, onEvent, model);
    if (text == null && !cancel.aborted && !cancel.blocker) {
      this.logger?.warn?.('agent.run.retry', {});
      await new Promise((r) => setTimeout(r, 1500));
      if (cancel.aborted) return null;
      cancel.lastError = null;
      text = await this.runAgentOnce(prompt, cancel, onEvent, model);
    }
    return text;
  }

  async runAgentOnce(prompt, cancel, onEvent, model) {
    if (cancel.aborted) return null;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    // 单次 Agent 调用的上限：超时按「未返回结果」处理，避免一个批次拖住整个阶段。
    const timer = setTimeout(onAbort, AGENT_TIMEOUT_MS);
    // 宿主 Agent 在个别调用上可能在 abort 后仍不 resolve：用硬超时保证编排层不会无限挂住。
    let hardTimer = null;
    const hardTimeout = new Promise((_, reject) => {
      hardTimer = setTimeout(() => {
        const err = new Error('agent hard timeout');
        err.code = 'agent_timeout';
        reject(err);
      }, AGENT_TIMEOUT_MS + 5000);
    });
    let interrupt;
    const cancelled = new Promise((resolve) => {
      interrupt = () => {
        resolve({ status: 'aborted' });
        controller.abort();
      };
    });
    cancel.interruptCalls ??= new Set();
    cancel.interruptCalls.add(interrupt);
    const permissionKeys = new Set();
    const notePermission = (ev) => {
      const sessionId = String(ev.sessionId ?? '');
      const requestId = String(ev.requestId ?? '');
      if (!sessionId || !requestId) return;
      const key = sessionId + '|' + requestId;
      if (this.pendingPermissions.has(key)) return;
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      const entry = {
        auditId: cancel.auditId ?? null, sessionId, requestId,
        toolName: String(ev.toolName ?? ''), reason: String(ev.reason ?? '').slice(0, 300),
        at: new Date().toISOString(),
        resolve: (decision) => {
          if (this.pendingPermissions.get(key) !== entry) return;
          this.pendingPermissions.delete(key);
          permissionKeys.delete(key);
          resolve(decision);
        },
      };
      this.pendingPermissions.set(key, entry);
      permissionKeys.add(key);
      promise.then((decision) => {
        if (this.agent && typeof this.agent.reply === 'function') {
          Promise.resolve(this.agent.reply({ sessionId, requestId, decision })).catch(() => {});
        }
      });
      this.emit(cancel.auditId, { type: 'permission.requested', sessionId, requestId, toolName: entry.toolName, reason: entry.reason });
    };
    try {
      if (cancel.stats) cancel.stats.agentRuns = (cancel.stats.agentRuns ?? 0) + 1;
      const result = await Promise.race([
        this.agent.run({ text: prompt, ...(model ? { model } : {}) }, {
          signal: controller.signal,
          onEvent: (ev) => {
            if (controller.signal.aborted) return;
            if (ev.type === 'permission.requested') notePermission(ev);
            if (ev.type === 'tool.started' && cancel.stats) { cancel.stats.currentTool = String(ev.name ?? ''); cancel.stats.currentToolAt = new Date().toISOString(); }
            onEvent?.(ev);
          },
        }),
        hardTimeout, cancelled,
      ]);
      if (cancel.aborted) return null;
      if (controller.signal.aborted) {
        cancel.lastError = 'Agent 调用超时，已丢弃迟到结果';
        return null;
      }
      if (result.status !== 'finished') {
        const status = result.status === 'error' || result.status === 'aborted' ? result.status : 'unknown';
        const code = status !== 'unknown' && AGENT_PERMISSION_CODES.has(result.error?.code) ? result.error.code : null;
        cancel.lastError = code ? 'Agent 调用未获授权' : 'Agent 未正常完成调用';
        this.logger?.warn?.('agent.run.unfinished', { status, ...(code ? { code } : {}) });
        if (code) cancel.blocker = { code, at: new Date().toISOString() };
        return null;
      }
      return result.text ?? null;
    } catch (e) {
      if (cancel.aborted) return null;
      if (controller.signal.aborted) {
        cancel.lastError = 'Agent 调用超时，已丢弃迟到结果';
        return null;
      }
      const code = AGENT_PERMISSION_CODES.has(e?.code) ? e.code : null;
      cancel.lastError = code ? 'Agent 调用未获授权' : 'Agent 调用失败';
      this.logger?.warn?.('agent.run.failed', code ? { code } : {});
      if (code) cancel.blocker = { code, at: new Date().toISOString() };
      return null;
    } finally {
      clearTimeout(timer);
      clearTimeout(hardTimer);
      for (const key of [...permissionKeys]) {
        const entry = this.pendingPermissions.get(key);
        if (entry) entry.resolve('deny');
      }
      if (cancel.aborted && !cancel.blocker && cancel.lastError == null) cancel.lastError = 'Agent 调用超时或被取消';
      cancel.interruptCalls.delete(interrupt);
    }
  }
}

// 入口文件启发式：常见入口命名或路由/服务/API 目录。
function isEntryFile(rel) {
  const base = rel.split('/').pop();
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  return /^(?:main|server|app|routes?|handlers?|api|cli|master|handler)\.[a-z0-9]+$/i.test(base) || /(^|\/)(routes?|handlers?|api|cli)(\/|$)/i.test(dir);
}
function dirOfRel(rel) { return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''; }
function joinRel(dir, name) { return dir ? dir + '/' + name : name; }
function normalizeRelPath(p) {
  const parts = [];
  for (const seg of String(p).split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  return parts.join('/');
}
function resolveImportFile(fromRel, spec, lang, filesSet) {
  const dir = dirOfRel(fromRel);
  if (lang === 'javascript' || lang === 'typescript') {
    if (!String(spec).startsWith('.')) return null;
    const base = normalizeRelPath(joinRel(dir, spec));
    const exts = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'];
    if (filesSet.has(base)) return base;
    for (const ext of exts) if (filesSet.has(base + ext)) return base + ext;
    for (const idx of ['index.js', 'index.jsx', 'index.ts', 'index.tsx', 'index.mjs', 'index.cjs']) {
      if (filesSet.has(base + '/' + idx)) return base + '/' + idx;
    }
    const stripped = base.replace(/\.(js|jsx|ts|tsx|mjs|cjs)$/i, '');
    for (const ext of exts) if (filesSet.has(stripped + ext)) return stripped + ext;
    return null;
  }
  if (lang === 'python') {
    const m = String(spec).match(/^(\.*)(.*)$/);
    const dots = m[1].length;
    const rest = m[2];
    let baseDir = dir;
    for (let i = 1; i < dots; i++) baseDir = baseDir ? baseDir.slice(0, Math.max(0, baseDir.lastIndexOf('/'))) : '';
    const relRest = rest.replace(/\./g, '/');
    if (dots > 0 || !relRest) {
      const base = normalizeRelPath(joinRel(baseDir, relRest));
      for (const c of [base + '.py', base + '/__init__.py']) if (filesSet.has(c)) return c;
      return null;
    }
    for (const c of [relRest + '.py', relRest + '/__init__.py']) if (filesSet.has(c)) return c;
    const suffix = '/' + relRest;
    const matches = [...filesSet].filter((r) => r.endsWith(suffix + '.py') || r.endsWith(suffix + '/__init__.py'));
    return matches.length === 1 ? matches[0] : null;
  }
  return null;
}
function parseImportsAndSymbols(rel, lang, code, filesSet, importMaps, dirSymbols, classIndex, goDirs) {
  const imports = importMaps.get(rel) || new Map();
  importMaps.set(rel, imports);
  if (lang === 'python') {
    for (const m of code.matchAll(/from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n]+)/g)) {
      const spec = m[1];
      const namesRaw = m[2].replace(/[()]/g, '').replace(/\\\s*\n/g, ' ').replace(/\n/g, ' ');
      const onlyDots = /^\.+$/.test(spec);
      const moduleFile = onlyDots ? null : resolveImportFile(rel, spec, 'python', filesSet);
      for (const item of namesRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
        const [orig, alias] = item.split(/\s+as\s+/).map((s) => s.trim());
        const local = alias || orig;
        if (!local || local === '*') continue;
        const target = onlyDots ? resolveImportFile(rel, spec + orig, 'python', filesSet) : moduleFile;
        if (target) imports.set(local, target);
      }
    }
    for (const m of code.matchAll(/^\s*import\s+([.\w]+)(?:\s+as\s+(\w+))?/gm)) {
      const spec = m[1], alias = m[2];
      const target = resolveImportFile(rel, spec, 'python', filesSet);
      if (!target) continue;
      if (alias) imports.set(alias, target);
      else {
        imports.set(spec, target);
        const head = spec.split('.')[0];
        if (head && !imports.has(head)) imports.set(head, target);
      }
    }
  } else if (lang === 'javascript' || lang === 'typescript') {
    for (const m of code.matchAll(/import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
      const clause = m[1].trim();
      const target = resolveImportFile(rel, m[2], lang, filesSet);
      if (!target) continue;
      const defaultName = clause.match(/^([A-Za-z_$][\w$]*)/);
      if (defaultName) imports.set(defaultName[1], target);
      for (const ns of clause.matchAll(/\*\s+as\s+([A-Za-z_$][\w$]*)/g)) imports.set(ns[1], target);
      const braces = clause.match(/\{([\s\S]*?)\}/);
      if (braces) {
        for (const item of braces[1].split(',')) {
          const parts = item.trim().split(/\s+as\s+/);
          const local = (parts[1] || parts[0] || '').trim();
          if (local) imports.set(local, target);
        }
      }
    }
    for (const m of code.matchAll(/import\s+['"]([^'"]+)['"]/g)) {
      const target = resolveImportFile(rel, m[1], lang, filesSet);
      if (target) imports.set('*side:' + target, target);
    }
    for (const m of code.matchAll(/(?:const|let|var)\s+([^=;]+?)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = resolveImportFile(rel, m[2], lang, filesSet);
      if (!target) continue;
      const lhs = m[1].trim();
      const destructure = lhs.match(/^\{([\s\S]*)\}$/);
      if (destructure) {
        for (const item of destructure[1].split(',')) {
          const parts = item.trim().split(/\s*:\s*/);
          const local = (parts[1] || parts[0] || '').trim();
          if (local) imports.set(local, target);
        }
      } else if (/^[A-Za-z_$][\w$]*$/.test(lhs)) imports.set(lhs, target);
    }
  } else if (lang === 'go') {
    for (const m of code.matchAll(/import\s+(?:\(([\s\S]*?)\)|"([^"]+)")/g)) {
      const block = m[1] ?? ('"' + m[2] + '"');
      for (const item of block.matchAll(/(?:(\w+)\s+)?"([^"]+)"/g)) {
        const path = item[2];
        const alias = item[1] || path.split('/').pop();
        const dir = goDirs.find((d) => d === path || path.endsWith('/' + d) || d.endsWith('/' + path));
        if (dir) imports.set(alias, 'dir:' + dir);
      }
    }
  }
  const symbols = new Set();
  if (lang === 'python') {
    for (const m of code.matchAll(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm)) symbols.add(m[1]);
    for (const m of code.matchAll(/^\s*class\s+([A-Za-z_]\w*)/gm)) symbols.add(m[1]);
  } else if (lang === 'go') {
    for (const m of code.matchAll(/\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/g)) symbols.add(m[1]);
    const dirKey = 'go:' + dirOfRel(rel);
    if (!dirSymbols.has(dirKey)) dirSymbols.set(dirKey, new Map());
    const map = dirSymbols.get(dirKey);
    for (const s of symbols) map.set(s, rel);
  } else if (lang === 'javascript' || lang === 'typescript') {
    for (const m of code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)) symbols.add(m[1]);
    for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) symbols.add(m[1]);
    for (const m of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) symbols.add(m[1]);
  } else if (lang === 'java') {
    for (const m of code.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)) symbols.add(m[1]);
    for (const s of symbols) if (!classIndex.has(s)) classIndex.set(s, rel);
  }
  return symbols;
}
function resolveRefFile(fromRel, ref, lang, importMaps, dirSymbols) {
  const cleaned = String(ref || '').trim().replace(/^this\./, '');
  if (!cleaned || !/^[A-Za-z_$]/.test(cleaned)) return null;
  const parts = cleaned.split('.');
  const head = parts[0];
  const target = importMaps.get(fromRel)?.get(head);
  if (target) {
    if (target.startsWith('dir:')) {
      return parts.length > 1 ? dirSymbols.get('go:' + target.slice(4))?.get(parts[1]) ?? null : null;
    }
    return target;
  }
  if (lang === 'go' && parts.length === 1) {
    return dirSymbols.get('go:' + dirOfRel(fromRel))?.get(head) ?? null;
  }
  return null;
}
function splitTopLevelArgs(text) {
  const out = [];
  let depth = 0, quote = '', cur = '';
  for (const ch of String(text)) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// 入口识别：文件名启发式 + 路由扫描 + 轻量导入/调用图（跨文件解析路由 handler / router 导入）。
export async function findEntryFiles(root, files) {
  const supported = new Set(['python', 'go', 'java', 'javascript', 'typescript', 'ruby', 'clojure']);
  const filesSet = new Set(files.map((f) => f.rel));
  const goDirs = [...new Set(files.filter((f) => f.lang === 'go').map((f) => dirOfRel(f.rel)))];
  const codeByRel = new Map();
  for (const f of files) {
    const lang = String(f.lang || '').toLowerCase();
    if (!supported.has(lang)) continue;
    try { codeByRel.set(f.rel, { code: (await readBoundedSource(root, f.rel)).toString('utf8'), lang }); } catch { /* 跳过 */ }
  }
  const importMaps = new Map();
  const dirSymbols = new Map();
  const classIndex = new Map();
  for (const [rel, { code, lang }] of codeByRel) {
    parseImportsAndSymbols(rel, lang, code, filesSet, importMaps, dirSymbols, classIndex, goDirs);
  }
  const out = new Set(files.filter((f) => isEntryFile(f.rel) || /(^|\/)(pages|app)\/api\/.+\.(js|jsx|ts|tsx)$/i.test(f.rel) || /(^|\/)app\/.+\/route\.(js|jsx|ts|tsx)$/i.test(f.rel)).map((f) => f.rel));
  const pyRoute = /@\w+\.(get|post|put|delete|patch|route|websocket|api_route)\s*\(|\b(add_api_route|add_url_rule|include_router|register_blueprint|APIRouter)\s*\(/i;
  const goRoute = /\b(?:http\.)?(?:HandleFunc|Handle)\s*\(|\b[A-Za-z_][\w.]*\.(?:GET|POST|PUT|DELETE|PATCH|Any|Handle|HandleFunc|Get|Post|Put|Delete)\s*\(\s*["']/;
  const javaRoute = /@(?:RestController|Controller|Get|Post|Put|Delete|Patch|Request)Mapping\b|\bRouterFunctions\.(?:route|resources)\s*\(/;
  const jsRoute = /\b[A-Za-z_$][\w$]*\.(get|post|put|delete|patch|all|use|route)\s*\(\s*['"\`]|@(?:Controller|Get|Post|Put|Delete|Patch|All|Options|Head)\s*\(/;
  const rubyRoute = /\bdef\s+(?:handleRequest|handle_request|call|serve)\b|\b(?:get|post|put|delete|patch)\s+['"][^'"]+['"]\s+do\b|\bRack::Builder\b|\bSinatra\b/;
  const cljRoute = /\(\s*(?:comidi\/|compojure\.core\/)?(?:defroutes|GET|POST|PUT|DELETE|PATCH|ANY)\s+(?:\[|['"])|\(\s*(?:comidi\/|compojure\.core\/)?context\s+(?:\[|['"])/i;
  const addRef = (fromRel, ref, lang) => {
    const target = resolveRefFile(fromRel, ref, lang, importMaps, dirSymbols);
    if (target && filesSet.has(target)) out.add(target);
  };
  for (const [rel, { code, lang }] of codeByRel) {
    let matched = false;
    if (lang === 'python') {
      matched = pyRoute.test(code);
      for (const m of code.matchAll(/\b(?:add_api_route|add_url_rule)\s*\(\s*['"][^'"]+['"]\s*,\s*([A-Za-z_][\w.]*)/g)) addRef(rel, m[1], lang);
      if (/\b(?:add_api_route|add_url_rule)\s*\(/.test(code)) {
        for (const m of code.matchAll(/\b(?:endpoint|view_func)\s*=\s*([A-Za-z_][\w.]*)/g)) addRef(rel, m[1], lang);
      }
      for (const m of code.matchAll(/\b(?:include_router|register_blueprint)\s*\(\s*([A-Za-z_][\w.]*)/g)) addRef(rel, m[1], lang);
      if (/\burlpatterns\s*=/.test(code)) matched = true;
    } else if (lang === 'go') {
      matched = goRoute.test(code);
      for (const m of code.matchAll(/\b(?:http\.)?(?:HandleFunc|Handle)\s*\(\s*["'][^"']+["']\s*,\s*([A-Za-z_][\w.]*)/g)) addRef(rel, m[1], lang);
      for (const m of code.matchAll(/\b[A-Za-z_][\w.]*\.(?:GET|POST|PUT|DELETE|PATCH|Any|Handle|HandleFunc|Get|Post|Put|Delete)\s*\(\s*["'][^"']+["']\s*,\s*([A-Za-z_][\w.]*)/g)) addRef(rel, m[1], lang);
    } else if (lang === 'java') {
      matched = javaRoute.test(code);
    } else if (lang === 'ruby') {
      matched = rubyRoute.test(code);
    } else if (lang === 'clojure') {
      matched = cljRoute.test(code);
    } else {
      matched = jsRoute.test(code);
      const receiverRe = /^(?:app|router|server|fastify|koa|hono|api|routes?|r|scope|instance|appRouter|httpServer)$/i;
      for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\.(get|post|put|delete|patch|all|use|route)\s*\(\s*['"\`][^'"\`]+['"\`]\s*,([^)]*)\)/g)) {
        if (!receiverRe.test(m[1])) continue;
        for (const arg of splitTopLevelArgs(m[3])) {
          if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(arg)) addRef(rel, arg, lang);
        }
      }
      for (const m of code.matchAll(/\.route\([^)]*\)\s*\.(?:get|post|put|delete|patch|all)\s*\(([^)]*)\)/g)) {
        for (const arg of splitTopLevelArgs(m[1])) {
          if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(arg)) addRef(rel, arg, lang);
        }
      }
    }
    if (matched) out.add(rel);
  }
  return [...out].sort();
}

function isFailedAutoLabel(f) {
  return !!(f && (f.autoLabelFailed || /未返回结果|无法解析/.test(String(f.autoLabel?.reasoning ?? ''))));
}
function isFailedImpactReview(f) {
  return !!(f && (f.impactReviewFailed || /未返回结果|无法解析/.test(String(f.impactReview?.missingLink ?? '') + ' ' + String(f.impactReview?.reasoning ?? ''))));
}
export function planPendingReviews(findings) {
  const plan = { revalidate: [], impact: [], label: [], count: 0 };
  for (const f of findings ?? []) {
    if (!f || !reportable(f)) continue;
    const revalidate = !hasCompletedRevalidation(f);
    const high = reportSeverityRank(f) >= 4;
    const impact = f.conclusion === 'true-positive' && (isFailedImpactReview(f) || (high && !f.impactReview));
    const label = !f.autoLabel || isFailedAutoLabel(f);
    if (revalidate) plan.revalidate.push(f);
    if (impact) plan.impact.push(f);
    if (label) plan.label.push(f);
    if (revalidate || impact || label) plan.count++;
  }
  return plan;
}
function isRetryableJudgment(f) {
  return f.status === 'judge-failed' || (f.status === 'refused' && /已留痕$/.test(f.summary ?? '') && f.summary !== '模型拒答，已留痕');
}
function hasScanCheckpoint(s) {
  if (Object.hasOwn(s, 'scanCompletedAt') &&
    (typeof s.scanCompletedAt !== 'string' || !Number.isFinite(Date.parse(s.scanCompletedAt)))) return false;
  // 候选本身不能证明每个文件都已处理；读取或解析失败也可以是已保存的扫描结果。
  const perFile = s.perFile;
  if (!perFile || typeof perFile !== 'object' || Array.isArray(perFile) || !s.files.length || !Array.isArray(s.candidates)) return false;
  const counts = new Map(s.files.map(({ rel }) => [rel, 0]));
  if (counts.size !== s.files.length || Object.keys(perFile).length !== counts.size) return false;
  const seenIds = new Set();
  for (const candidate of s.candidates) {
    const file = candidate?.file;
    const id = candidate?.id;
    if (!counts.has(file) || typeof id !== 'string' || !id.trim() || seenIds.has(id)) return false;
    seenIds.add(id);
    counts.set(file, counts.get(file) + 1);
  }
  return s.files.every(({ rel }) => {
    if (!Object.hasOwn(perFile, rel)) return false;
    const result = perFile[rel];
    if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
    if (Number.isSafeInteger(result.candidates) && result.candidates >= 0) {
      return result.candidates === counts.get(rel);
    }
    return !Object.hasOwn(result, 'candidates') && counts.get(rel) === 0 &&
      typeof result.error === 'string' && result.error.trim().length > 0;
  });
}
function isModSet(s) {
  const inc = s.incremental;
  if (!inc || inc.reusedConclusions !== true || !Array.isArray(inc.changed) || !Array.isArray(inc.added)) return null;
  const known = new Set(s.files.map(({ rel }) => rel));
  const changed = new Set();
  for (const list of [inc.changed, inc.added]) {
    for (const rel of list) {
      if (!known.has(rel)) return null;
      changed.add(rel);
    }
  }
  return changed;
}

export function scanFailureFileStatus(scan, candidateCount) {
  // Recovered candidates can be reviewed without clearing the separate scanner diagnostic.
  return scan?.kind === 'parse-failed' && candidateCount > 0 ? 'pending' : 'scan-failed';
}

async function readAuditSource(state, rel) {
  let bytes;
  try { bytes = await readBoundedSource(state.root, rel); }
  catch { return { error: '无法读取账本中的源文件', kind: 'read-failed' }; }
  const expected = Object.hasOwn(state.fileHashes ?? {}, rel) ? state.fileHashes[rel] : null;
  if (typeof expected !== 'string' || !/^[a-f0-9]{40}$/.test(expected)) {
    return { error: '缺少可核对的源码哈希', kind: 'missing-hash' };
  }
  if (createHash('sha1').update(bytes).digest('hex') !== expected) {
    return { error: '源码已与账本记录不符', kind: 'source-changed' };
  }
  return { code: bytes.toString('utf8') };
}

async function hashFiles(root, files) {
  const out = {};
  for (const f of files) {
    try { out[f.rel] = createHash('sha1').update(await readBoundedSource(root, f.rel)).digest('hex'); } catch { out[f.rel] = null; }
  }
  return out;
}

export function makeBatches(files, size, candidates) {
  // 按目录分组后切块：同目录的文件放一批，判定模型读上下文更方便。
  // 每批的候选总数设上限，避免一个文件有十几个候选时批次过重。
  const byDir = new Map();
  for (const f of files) {
    const d = f.rel.includes('/') ? f.rel.slice(0, f.rel.lastIndexOf('/')) : '.';
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(f);
  }
  const counts = new Map();
  for (const { file } of candidates) counts.set(file, (counts.get(file) ?? 0) + 1);
  const out = [];
  for (const [, list] of [...byDir.entries()].sort()) {
    let cur = [], curCands = 0;
    for (const f of list) {
      const n = counts.get(f.rel) ?? 0;
      if (cur.length > 0 && (cur.length >= size || curCands + n > MAX_BATCH_CANDIDATES)) { out.push(cur); cur = []; curCands = 0; }
      cur.push(f); curCands += n;
    }
    if (cur.length) out.push(cur);
  }
  return out;
}
