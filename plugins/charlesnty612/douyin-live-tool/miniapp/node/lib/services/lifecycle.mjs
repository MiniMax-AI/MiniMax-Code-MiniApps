// lifecycle 服务：停止/清理与配置落盘（stopTask / stopAllFor / stopAllTasks / saveConfig /
// configBackupExport / configBackupImport / dispose）。
// 前五个纯搬迁——函数体逐字取自 domain.mjs，install 装回 domain 实例，所有 this.X 仍指向同一份状态。
// 配置备份（导出/导入）归在这里：它属于「配置落盘」这条职责，与 saveConfig 共用同一段配置语义；
// 字段白名单、schemaVersion 与字段校验在 lib/config-backup.mjs（单一事实源），本服务只管
// 「谁在什么状态下可以应用」与「怎么原子地应用」，不复制任何字段清单或校验规则。
// 服务之间不互相 import；只依赖 ports / 纯工具（result / identity / config-backup）。
import { ok, fail } from '../result.mjs';
import { requireIdentityDef } from '../identity.mjs';
import {
  buildBackup, parseBackup, summarizeBackup, deepMergeConfig, BACKUP_SCHEMA_VERSION,
} from '../config-backup.mjs';

// 任务类型中文标签：从 domain 模块级常量随 stopTask 一并迁入，值未变。
const TASK_LABELS = { popup: '商品讲解', comment: '自动发言', listener: '评论监听' };

  // ===== 通用停止 / 清理 =====
  // 停止必须显式给身份：缺身份一律拒绝，绝不按 accountId 猜归属
  // 返回值是真实结果：stopped / already-stopped / not-found / stop-failed。
  // 「未命中」绝不能返回成功——那会让用户以为安全刹车生效了，任务却还在别的账号上跑。
  async function stopTask(identity, accountId, type) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const KNOWN_TASK_TYPES = ['popup', 'comment', 'listener'];
    if (!type) return this.failResult('请指定要停止的任务类型');
    if (!KNOWN_TASK_TYPES.includes(type)) return this.failResult(`未知的任务类型：${String(type)}（只支持 popup / comment / listener）`);
    const scope = this.accountScopeError(identity, accountId);
    if (scope) return fail(Object.assign(new Error(scope), { code: 'ACCOUNT_MISMATCH' }));
    const label = TASK_LABELS[type] || type;
    const k = this.key(identity, accountId, type);
    const cleanupKey = `${k}:cleanup`;
    const cleanup = this.stopFns.get(cleanupKey);
    let outcome = 'not-found';
    let detail = null;
    const task = this.tasks.get(k);
    if (task) {
      const wasRunning = task.isRunning();
      const r = await task.stop();
      this.tasks.delete(k);
      if (r && r.stopCleanupFailed) { outcome = 'stop-failed'; detail = r.stopCleanupFailed; }
      else if (r && r.idle === false) { outcome = 'stop-failed'; detail = '在途执行未在限定时间内收尾，清理未完成'; }
      else outcome = wasRunning ? 'stopped' : 'already-stopped';
    }
    if (cleanup) {
      try { cleanup(); this.stopFns.delete(cleanupKey); if (outcome === 'not-found') outcome = 'stopped'; }
      catch (e) { this.stopFns.delete(cleanupKey); outcome = 'stop-failed'; detail = e?.message || String(e); }
    }
    // 只有真正停下才把任务状态写成 stopped；未命中时保留原状态，避免伪造「已停」
    if (outcome === 'stopped' || outcome === 'already-stopped') {
      this.setTaskState(identity, accountId, type, 'stopped', { reason: 'manual' });
    }
    // 任务全停后立刻停止遮挡轮询：空闲页面不许继续点击
    this.refreshObstacle(identity, accountId);
    await this.publish();
    if (outcome === 'stopped') return ok({ identity, accountId, type, status: 'stopped', found: true });
    if (outcome === 'already-stopped') {
      return fail(Object.assign(new Error(`${label}当前并没有在运行（可能已被熔断或已停止）`), { code: 'TASK_ALREADY_STOPPED', status: outcome }));
    }
    if (outcome === 'stop-failed') {
      return fail(Object.assign(new Error(`${label}停止未确认：${detail || '清理失败'}`), { code: 'STOP_FAILED', status: outcome }));
    }
    if (this.stoppedTaskKeys.has(k)) {
      return fail(Object.assign(new Error(`${label}刚刚已经停止，当前没有在运行的任务`), { code: 'TASK_ALREADY_STOPPED', status: 'already-stopped' }));
    }
    return fail(Object.assign(
      new Error(`没有找到${label}任务：当前身份/账号下没有在运行的任务（请确认账号标识与活动账号一致）`),
      { code: 'TASK_NOT_FOUND', status: outcome },
    ));
  }
  // 只停「本身份+本账号」的任务、订阅与开播探测
  async function stopAllFor(identity, accountId) {
    const prefix = `${this.sessionKey(identity, accountId)}:`;
    for (const [k, task] of [...this.tasks.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { await task.stop(); } catch {}
      this.tasks.delete(k);
    }
    for (const [k, fn] of [...this.stopFns.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { fn(); } catch {}
      this.stopFns.delete(k);
    }
    // 任务停了但探测器还在每 30 秒读状态，等于没停干净：一并停掉
    this.stopLiveWatcherKey(this.sessionKey(identity, accountId));
    // 无任务后遮挡轮询必须立即停，不能留在空闲页面上继续点
    this.refreshObstacle(identity, accountId);
  }
  // 停全部（断开 / 全部清除 / dispose 用）
  async function stopAllTasks() {
    for (const [k, task] of [...this.tasks.entries()]) { try { await task.stop(); } catch {} this.tasks.delete(k); }
    for (const [k, fn] of [...this.stopFns.entries()]) { try { fn(); } catch {} this.stopFns.delete(k); }
    // 任务全停 = 不再需要遮挡轮询；同时作废未使用的红包预览
    this.stopAllObstacles();
    this.discardRedPackets('tasks-stopped');
  }
  // 停单个「身份::账号」的开播探测（断开/清除/换账号/停任务都要收干净）
  // 只 delete 引用不够：必须 stop(key) 让定时器真的停，再清去重表、最近动作与持久化记录，
  // 否则重连后 watcher 会凭旧记录自己恢复轮询 —— 等于绕过用户重新点「开始探测」
  // 配置按「身份::账号」存并合并：启动弹窗不再抹掉同账号的发言配置
  async function saveConfig(identity, accountId, config) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const key = this.configKey(identity, accountId);
    this.state.configs[key] = { ...(this.state.configs[key] || {}), ...(config || {}) };
    await this.publish();
    return ok(true);
  }
  // ===== 配置备份：导出 / 导入 =====
  // 导出：只读，不因任务在跑而拒绝（备份本身不改任何配置）。
  // 返回的信封严格是 { schemaVersion, exportedAt, data }——多一个字段都会变成文件内容，
  // 所以「谁导出的」只进事件/日志，不进备份文件。
  function configBackupExport(identity) {
    const backup = buildBackup(this.state, { aiConfig: this.ai && this.ai.config, now: Date.now() });
    this.emit('config-backup', {
      phase: 'export',
      identity: identity || null,
      scopes: Object.keys(backup.data.configs).length,
      at: Date.now(),
    });
    return ok(backup);
  }
  // 导入前的前置条件：有任务在跑时拒绝。
  // 依据既有语义「运行中的任务仍使用旧配置」——导入会改写配置，若允许在跑时导入，
  // 新配置会在下一次启动时突然生效，用户无从判断当前跑的是哪一版。
  function runningTaskLabels(domain) {
    const out = [];
    for (const [key, task] of domain.tasks.entries()) {
      if (!task || typeof task.isRunning !== 'function' || !task.isRunning()) continue;
      const type = key.slice(key.lastIndexOf(':') + 1);
      out.push(TASK_LABELS[type] || type);
    }
    if (domain.ai && domain.ai.config && domain.ai.config.enabled === true) out.push('AI 自动回复');
    // 开播探测守卫：探测运行期间不允许导入覆写 autoStart 编排配置。
    // 判据与 watcher 自己的 stateOf(key).watching 一致（stopLiveWatch 同口径），
    // 只数 Map 条目会把残留但未在探测的 watcher 误当成运行中。
    if (domain.liveWatchers) {
      for (const [key, w] of domain.liveWatchers.entries()) {
        try { if (w && typeof w.stateOf === 'function' && w.stateOf(key).watching) { out.push('开播探测'); break; } } catch {}
      }
    }
    return [...new Set(out)];
  }
  /**
   * 导入：dryRun=true 只做校验与预览，不写任何状态。
   * 返回 { dryRun, applied, scopes, totalFields, ignored } 或 fail(带 code)
   * code：BACKUP_VERSION_MISMATCH / BACKUP_INVALID / TASK_RUNNING / BACKUP_APPLY_FAILED
   */
  async function configBackupImport(identity, rawBackup, { dryRun = false } = {}) {
    // 1) 整体校验（纯函数）：版本、字段类型与字段级规则全部检查完再动手
    const parsed = parseBackup(rawBackup);
    if (!parsed.ok) {
      return fail(Object.assign(new Error(parsed.errors.join('；')), {
        code: parsed.code || 'BACKUP_INVALID', errors: parsed.errors,
      }));
    }
    const summary = summarizeBackup(parsed.value, parsed.ignored);

    // 2) 运行态守卫：有任务在跑时拒绝导入（导出不受影响）
    const running = runningTaskLabels(this);
    if (running.length) {
      return fail(Object.assign(new Error(
        '有任务正在运行（' + running.join('、') + '）：导入会改写配置，运行中的任务仍会使用旧配置，请先停止再导入',
      ), { code: 'TASK_RUNNING' }));
    }

    const receipt = {
      dryRun: Boolean(dryRun),
      schemaVersion: BACKUP_SCHEMA_VERSION,
      scopes: summary.scopes,
      totalFields: summary.totalFields,
      ignored: summary.ignored,
      operator: identity || null,
      applied: false,
    };
    if (dryRun) return ok(receipt);

    // 3) 应用：先算出完整的新配置，再一次性替换；失败整体回滚（内存与磁盘保持一致）
    const prevConfigs = this.state.configs;
    const prevAi = this.ai ? { ...this.ai.config } : null;
    // setConfig 会按 perMinute 重建 limiter：回滚必须连实例一起恢复，
    // 否则「配置回滚了、限频桶却还是新配置的」——内存与磁盘不一致。
    const prevLimiter = this.ai ? this.ai.limiter : null;
    // 空 ai 段视为「这份备份不含 AI 配置」：空配置导入必须是真正的无操作
    const aiPatch = parsed.value.ai && Object.keys(parsed.value.ai).length ? parsed.value.ai : null;
    try {
      const nextConfigs = { ...prevConfigs };
      for (const [scopeKey, patch] of Object.entries(parsed.value.configs || {})) {
        nextConfigs[scopeKey] = deepMergeConfig(prevConfigs[scopeKey], patch);
      }
      this.state.configs = nextConfigs;
      // 复用 AI 引擎自己的配置校验与限频重建（此处已先整体校验，正常不会再抛）
      if (aiPatch && this.ai) this.ai.setConfig(aiPatch);
      // 一次落盘：persistAi 同时写入 ai 段（含 bind/enabled 等运行态）并广播
      if (aiPatch && this.ai) await this.persistAi();
      else await this.publish();
    } catch (e) {
      this.state.configs = prevConfigs;
      if (this.ai && prevAi) {
        this.ai.config = prevAi;
        this.ai.limiter = prevLimiter;
      }
      return fail(Object.assign(new Error('导入失败，配置未写入：' + (e && e.message ? e.message : String(e))), {
        code: 'BACKUP_APPLY_FAILED',
      }));
    }

    this.emit('config-backup', {
      phase: 'import',
      identity: identity || null,
      scopes: Object.keys(parsed.value.configs || {}).length + (aiPatch ? 1 : 0),
      fields: summary.totalFields,
      ignored: summary.ignored.length,
      at: Date.now(),
    });
    return ok({ ...receipt, applied: true });
  }

  async function dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    try { this.cancelAllAuth(); } catch {} // 中止在途扫码，别让它 dispose 后回写账号
    // 探测器/遮挡轮询/红包快照必须最先停：它们都持有页面句柄，页面关掉后再停会空转或报错
    try { this.stopAllLiveWatchers(); } catch {}
    try { this.stopAllObstacles(); } catch {}
    try { this.discardRedPackets('disposed'); } catch {}
    // 先停全部任务与订阅（含 response 监听、WS），再关浏览器进程
    for (const [k, task] of [...this.tasks.entries()]) { try { await task.stop(); } catch {} }
    this.tasks.clear();
    for (const fn of this.stopFns.values()) { try { fn(); } catch {} }
    this.stopFns.clear();
    try { this.ai?.stop?.(); } catch {}
    try { await this.persist(); } catch {}
    await this.runtime.dispose();
    this.logger.info('领域服务已释放');
  }

export function installLifecycleService(domain) {
  Object.assign(domain, { stopTask, stopAllFor, stopAllTasks, saveConfig, configBackupExport, configBackupImport, dispose });
  return domain;
}
