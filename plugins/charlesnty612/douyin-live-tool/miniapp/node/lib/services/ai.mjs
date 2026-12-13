// ai 服务：AI 回复编排（配置落盘 / 启停 / 候选确认拒绝 / 模型目录）。
// 纯搬迁——函数体逐字取自 domain.mjs，install 装回 domain 实例，所有 this.X 仍指向同一份状态。
// 服务之间不互相 import；只依赖 ports / 纯工具（result / identity）。
import { ok, fail, isOk } from '../result.mjs';
import { requireIdentityDef } from '../identity.mjs';

  // ===== AI 自动回复（内置订阅 Agent 优先）=====
  async function persistAi() {
    const snap = this.ai.snapshot();
    this.state.configs = { ...this.state.configs, ai: {
      enabled: snap.enabled, autoSend: snap.autoSend, model: snap.model, prompt: snap.prompt,
      triggerKeywords: snap.triggerKeywords, excludeKeywords: snap.excludeKeywords,
      keywordReply: snap.keywordReply,
      perMinute: snap.perMinute, maxConcurrent: snap.maxConcurrent,
      bind: this.ai.bind || null,
    } };
    await this.publish();
    this.emit('ai-config', { config: snap });
  }
  async function aiSetConfig(patch) {
    // 剥离 enabled：保存配置绝不能绕过 aiStart()/aiStop() 的身份/会话/绑定校验。
    const safe = { ...(patch || {}) };
    delete safe.enabled;
    try { this.ai.setConfig(safe); }
    catch (e) { return this.failResult(e?.message || 'AI 配置无效'); }
    await this.persistAi();
    return ok(this.ai.snapshot());
  }
  // 独立启动：必须绑定到一条已连接的中控台，AI 只对该身份+账号的评论生效
  async function aiStart(identity, accountId) {
    let def;
    try { def = requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult(`请先连接${def.fullLabel}中控台，再启动 AI 回复`);
    try {
      this.ai.start({ identity, accountId });
    } catch (e) {
      // 已在运行且绑定另一路中控台：拒绝静默改绑
      return this.failResult(e?.message || 'AI 回复正在运行，请先停止', 'AI_RUNNING');
    }
    await this.persistAi();
    return ok(this.ai.snapshot());
  }
  async function aiStop() {
    this.ai.stop();
    await this.persistAi();
    return ok(this.ai.snapshot());
  }
  // 确认发送：按候选回复自带的身份+账号解析会话，绝不使用当前绑定或全局指针
  async function aiConfirm(id) {
    const r = await this.ai.confirm(String(id));
    // code 必须透传：前端要靠 SEND_UNCONFIRMED 把结果显示成「待人工核查」而不是普通失败
    return isOk(r) ? ok(r.value) : this.failResult(r.error.message, r.error.code);
  }
  async function aiReject(id) { this.ai.reject(String(id)); return ok(true); }
  async function aiModels() {
    if (!this.agent || typeof this.agent.models !== 'function') return fail(new Error('当前 Host 未提供模型目录'));
    try { const m = await this.agent.models(); return ok(m); } catch (e) { return this.failResult(e?.message || '读取模型目录失败'); }
  }



export function installAiService(domain) {
  Object.assign(domain, { persistAi, aiSetConfig, aiStart, aiStop, aiConfirm, aiReject, aiModels });
  return domain;
}
