#!/usr/bin/env node
// @ts-check

/**
 * Hook 事件落盘 —— **出向镜像的数据入口**。
 *
 * 宿主把 Hook 事件以**一个 JSON 对象**写在 stdin 上（见 plugin-creator 的
 * local-plugin-hooks.md：公共字段有 hook_event_name / session_id / cwd /
 * transcript_path，可选 turn_id / model / permission_mode；UserPromptSubmit
 * 带 prompt，Stop 带 last_assistant_message）。
 *
 * 这个脚本只做一件事：把事件**追加**成一行 JSON，写进本插件自己的数据目录。
 * Node 侧（miniapp/node/mirror.mjs）读这个文件，把主会话里正在发生的对话
 * 推给悬浮球。
 *
 * ⚠️ **为什么不直接 HTTP 打到 Mini App 的服务端口**：
 *   宿主给每个 Mini App 的回环端口装了鉴权守卫，插件代码根本拿不到那个凭据，
 *   任何第三方请求都是 401。文件是唯一可靠的通道（两边都在本机）。
 *
 * ⚠️ **绝不能拖慢或打断宿主**：
 *   - 读 stdin 最多等宿主写完（宿主会关管道）；
 *   - 任何异常都吞掉并 exit 0（Hook 失败是 fail-open 的，但更不该刷错误）；
 *   - stdout 保持干净（Hook 的 stdout 是保留给结构化响应的通道）。
 *
 * @module hooks/scripts/emit-event
 */

import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/** 事件文件名（Node 侧按同一个名字读）。 */
export const EVENTS_FILE = 'events.jsonl';

/**
 * 读干 stdin。
 * @returns {Promise<string>}
 */
function readStdin() {
  return new Promise((resolve) => {
    let raw = '';
    try {
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        // stdin 上限 1 MiB —— 超了直接截断，别把内存吃满。
        if (raw.length < 1024 * 1024) raw += chunk;
      });
      process.stdin.on('end', () => resolve(raw));
      process.stdin.on('error', () => resolve(raw));
    } catch {
      resolve(raw);
    }
  });
}

/**
 * 本插件的可写数据目录。
 *
 * ⚠️ 宿主给 Hook 注入 PLUGIN_DATA；Mini App 的 Node 进程给 context.dataDir。
 *   两者一般是同一个目录，但**不假设**：事件行里带上 plugin_data，
 *   Node 侧读到之后会以它为准（自愈）。
 *
 * @returns {string}
 */
function resolveDataDir() {
  const fromEnv = String(process.env.PLUGIN_DATA || process.env.MINIMAX_PLUGIN_DATA || '').trim();
  return fromEnv;
}

async function main() {
  const raw = await readStdin();
  const trimmed = raw.trim();
  if (!trimmed) {
    process.exit(0);
  }

  /** @type {Record<string, unknown>} */
  let event = {};
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') event = parsed;
  } catch {
    event = { hook_event_name: 'Unparsed', raw: trimmed.slice(0, 4000) };
  }

  const dataDir = resolveDataDir();
  const line = JSON.stringify({
    at: Date.now(),
    plugin_data: dataDir,
    hook_event_name: String(event.hook_event_name ?? ''),
    session_id: String(event.session_id ?? ''),
    turn_id: event.turn_id === undefined ? '' : String(event.turn_id),
    cwd: String(event.cwd ?? ''),
    model: String(event.model ?? ''),
    permission_mode: String(event.permission_mode ?? ''),
    transcript_path: String(event.transcript_path ?? ''),
    prompt: typeof event.prompt === 'string' ? event.prompt : '',
    last_assistant_message:
      typeof event.last_assistant_message === 'string' ? event.last_assistant_message : '',
    stop_hook_active: event.stop_hook_active === true,
    source: String(event.source ?? ''),
    reason: String(event.reason ?? ''),
  });

  if (!dataDir) {
    // 没有 PLUGIN_DATA 就无处可写 —— 放弃，但**安静地**放弃（Hook 不该刷错误）。
    process.exit(0);
  }

  try {
    await mkdir(dataDir, { recursive: true });
    await appendFile(join(dataDir, EVENTS_FILE), line + '\n', 'utf8');
  } catch {
    // 写不进去就算了：Node 侧会继续用上一份状态运行。
  }
  process.exit(0);
}

await main();
