// @ts-check

/**
 * 宿主能力探针 —— **只读**，用来把「宿主到底给了什么」摊开看清楚。
 *
 * ⚠️ **为什么要单独一个模块**：投递链路要回答的问题是
 *   「宿主到底让不让 Mini App 在**别人的会话**上跑一轮」——
 *   这不能靠文档猜，必须**在真机上打一发**看宿主怎么说。
 *   探针把每一步的真实返回/报错原样记下来（不加工、不吞掉）。
 *
 * ⚠️ **探针不写任何东西**：除了第 5 步会真的发一条消息（那是投递测试本身）。
 *
 * @module miniapp/node/probe
 */

import { runTurn, describeError } from './delivery.mjs';

/**
 * @param {{context: any, targetSessionId?: string, probeText?: string, signal?: AbortSignal}} params
 * @returns {Promise<Record<string, unknown>>}
 */
export async function probeHost({ context, targetSessionId, probeText, signal }) {
  const agent = context.agent;
  /** @type {any[]} */
  const steps = [];

  // ① 宿主给了哪些 Agent 能力
  steps.push({
    name: 'agent 能力清单',
    ok: true,
    detail: {
      run: typeof agent?.run === 'function',
      answer: typeof agent?.answer === 'function',
      create: typeof agent?.create === 'function',
      sessions: typeof agent?.sessions === 'function',
      session: typeof agent?.session === 'function',
      agents: typeof agent?.agents === 'function',
      models: typeof agent?.models === 'function',
    },
  });

  // ② 宿主列了哪些 agent
  if (typeof agent?.agents === 'function') {
    try {
      const listed = await agent.agents();
      steps.push({
        name: 'agents()',
        ok: true,
        detail: (listed?.agents || []).map((item) => String(item?.name ?? '')),
      });
    } catch (error) {
      steps.push({ name: 'agents()', ok: false, detail: describeError(error) });
    }
  }

  // ③ 会话列表里有没有目标会话
  if (typeof agent?.sessions === 'function') {
    try {
      const listed = await agent.sessions();
      const rows = (listed?.sessions || []).map((item) => ({
        sessionId: String(item?.sessionId ?? ''),
        title: String(item?.title ?? ''),
        status: String(item?.status ?? ''),
        agent: String(item?.agent ?? ''),
      }));
      steps.push({ name: 'sessions()', ok: true, detail: rows });
    } catch (error) {
      steps.push({ name: 'sessions()', ok: false, detail: describeError(error) });
    }
  }

  // ④ 目标会话的详情（agent 名 / 可见性）
  const target = String(targetSessionId ?? '').trim();
  if (target && typeof agent?.session === 'function') {
    try {
      const detail = await agent.session(target);
      steps.push({ name: 'session(' + target.slice(0, 8) + '…)', ok: true, detail });
    } catch (error) {
      steps.push({ name: 'session(' + target.slice(0, 8) + '…)', ok: false, detail: describeError(error) });
    }
  }

  // ⑤ 真打一发：在目标会话上续跑一轮（这才是「接没接上」的真判据）
  if (target && typeof agent?.run === 'function') {
    try {
      const run = await runTurn({
        context,
        text: probeText || '（自检）Bunny 悬浮球插件的连通性测试：收到请回一句。',
        sessionId: target,
        signal,
      });
      steps.push({
        name: 'run({ sessionId: 目标会话 })',
        ok: run.ok,
        detail: {
          status: run.status,
          sessionId: run.sessionId,
          turnId: run.turnId,
          reply: String(run.text || '').slice(0, 600),
          error: run.error,
        },
      });
    } catch (error) {
      steps.push({
        name: 'run({ sessionId: 目标会话 })',
        ok: false,
        detail: describeError(error),
      });
    }
  }

  return { steps };
}
