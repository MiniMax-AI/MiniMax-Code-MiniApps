// @ts-check

/**
 * 托管 MCP 端点：让 **Agent** 也能指挥悬浮球。
 *
 * 工具：
 *   bunny_ball_say(text)      —— 在小球上弹一句话（纯本地，不投递）
 *   bunny_ball_send(text)     —— 借小球把话投递给目标会话并取回真实回复
 *   bunny_ball_status()       —— 读投递目标、投递方式、最近一次投递结果
 *   bunny_ball_target(sessionId) —— 固定/更换投递目标会话（空串 = 回到自动发现）
 *   bunny_ball_float(mode?)      —— 查桌面浮窗现状 + 给出把它拉回来的宿主动作
 *
 * 协议要点（照 mmx-octopus 的实现）：
 *   - initialize 交换协议版本；
 *   - 没有 id 的通知只回 202；
 *   - Accept 带 text/event-stream 时用 SSE 回，否则 application/json；
 *   - 工具执行失败用 isError + 文本表达，协议层错误才用 JSON-RPC error。
 *
 * @module miniapp/node/mcp
 */

import { MOODS, isValidMood, moodRef } from './mood.mjs';
// 认「发起这次工具调用的会话」（答案要回到它那儿）+ 答案独立回灌。
import { detectCallerSessionId } from './answer-delivery.mjs';
// 只读任务清单（宿主 todowrite 快照）—— 只读本机会话记录，不写任何东西。
import { readTaskPayload } from './tasks.mjs';

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-06-18';

const TOOLS = [
  {
    name: 'bunny_ball_say',
    description:
      '让桌面上的 Bunny 悬浮球说一句话（只在本地小窗里弹气泡，不投递到任何会话）。适合任务完成通知、进度汇报。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要让悬浮球说的话，一到两句，不超过 120 字。' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'bunny_ball_send',
    description:
      '借悬浮球把一句话投递给目标 Bunny 会话，并取回 Bunny 的真实回复。返回投递到的会话 id、turn id、投递方式和回复原文。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要投递的话。' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'bunny_ball_reply',
    description:
      '把一条回复写进悬浮球的对话列表（带投递来源标记）。适合 Agent 把自己这一轮的回复同步到小球上。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '回复正文。' },
        sessionId: { type: 'string', description: '这条回复来自哪个会话；留空 = 当前目标会话。' },
        turnId: { type: 'string', description: '这一轮的 turn id；可选。' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'bunny_ball_ask',
    description:
      '在桌面上的 Bunny 悬浮球里发一张**可点的选择题卡片**。'
      + '⚠️ **发卡即返回**：这个工具**不等**用户点选 —— 卡挂上浮窗就立刻返回，'
      + '返回卡片 id、标题、过期时间，以及「答案会回到哪个会话」。'
      + '用户点完提交后，答案会**作为一条消息**回到发起这次调用的会话，那一轮接着推进。'
      + '⇒ **不要假设答案已经到手**，也别在同一个动作里等它；'
      + '需要答案的那一轮，等那条消息进来再继续。'
      + '⚠️ **想让答案回到「你这个会话」，就把 sessionId 传成你自己的会话 id**'
      + '（宿主发来的调用请求里通常读不出调用方，不传就退回「当前投递目标会话」）。'
      + '⚠️ 这跟宿主主对话里 ask_user 那张卡是**两张不同的卡**：'
      + '宿主那张只画在宿主聊天页里，浮窗收不到；'
      + '要用这个工具在**浮窗里另画一张**，让用户在小球这边答。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要问用户的那件事，一句话，说清楚要他定什么。' },
        options: {
          type: 'array',
          description: '给用户挑的 2–4 个互斥选项。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '选项 id（a / b / c…）。' },
              label: { type: 'string', description: '选项正文，一句话。' },
              description: { type: 'string', description: '补充说明（可省）。' },
            },
            required: ['label'],
          },
        },
        title: { type: 'string', description: '卡片标题（可省）。' },
        timeoutMs: { type: 'number', description: '这张卡在浮窗里挂多久，毫秒；默认 3600000（1 小时）。过期后自动撤。' },
        sessionId: {
          type: 'string',
          description:
            '答案回到哪个会话（**想让答案回到你自己就填你自己的会话 id**）。'
            + '不传 = 当前投递目标会话；能从这次调用认出调用方时以调用方为准。',
        },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'bunny_ball_mood',
    description:
      '切换悬浮球的状态轨道。idle=待机，thinking=思考中，working=工作中，celebrate=这一轮结束（短暂播放后自动回待机）。状态平时由宿主会话事件自动驱动，这个工具用于手动指定。',
    inputSchema: {
      type: 'object',
      properties: {
        mood: { type: 'string', enum: MOODS, description: '目标状态。' },
      },
      required: ['mood'],
      additionalProperties: false,
    },
  },
  {
    name: 'bunny_ball_status',
    description:
      '读取悬浮球当前状态：被镜像/投递的目标会话 id、投递方式（continue-host-session = 直接续跑目标会话；bunny-agent-session = 另开的 Bunny 会话）、最近一次投递结果与失败原因、时间线条数。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'bunny_ball_float',
    description:
      '检查桌面浮窗并给出把它拉回来的办法。运行时/宿主重启后，宿主保留浮窗窗口，'
      + '但窗口里那一页的令牌过期（会看到空白）。插件自己请不动宿主（宿主内置 miniapp 工具对插件不可达），'
      + '所以本工具返回 status.needsHostReload 与 hostAction：为 true 时请调用宿主内置 miniapp 工具的 open'
      + '（参数 pluginId=bunny-ball）——宿主会原地重载那一页并换发新令牌，浮窗当场复活（零点击、不弹确认框）。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['status', 'relaunch'], description: 'status=只查现状（默认）；relaunch=顺带再探一次（仍需宿主 open 才能复活）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bunny_ball_target',
    description:
      '固定或更换投递目标会话 id。传空字符串表示取消固定，回到自动发现（默认是用户当前正在用的那条 Bunny 会话）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标会话 id；空串 = 取消固定。' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'bunny_ball_tasks',
    description:
      '只读：读一个会话当前的任务清单（宿主 todowrite 快照），返回 JSON —— 总数/已完成/进行中/待开始/百分比，以及每一条任务的内容与状态。'
      + '缺省读当前投递目标会话。读不到就返回 available=false（不报错、不猜）。'
      + 'updatedAt 是这份清单的真实写入时刻（面板靠它判新旧，避免用陈旧快照覆盖更新的清单）；shape 是落盘形态（toolCall/ptc/toolResult/reminder）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 id；留空 = 当前投递目标会话。' },
      },
      additionalProperties: false,
    },
  },
];

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {unknown} payload
 */
function sendJson(res, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {unknown} payload
 */
function sendSse(res, payload) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function describeError(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  return 'unknown_error';
}

/**
 * @param {{context: any, state: any, mirror: any, deliver: Function, logger: any, snapshot: () => Promise<any>,
 *   deliverExtra?: Record<string, unknown>}} deps
 * @returns {(req: any, res: any) => Promise<void>}
 */
export function createMcpHandler({ context, state, mirror, deliver, logger, snapshot, onMessage, setMood, floatStatus, floatRelaunch, ask, askRelay, detectAskRequest, deliverExtra }) {
  /**
   * @param {any} message
   */
  const publish = (message) => {
    try {
      onMessage?.(message);
    } catch {
      /* 广播失败不影响记录本身 */
    }
  };
  /**
   * @param {string} name
   * @param {Record<string, unknown>} args
   * @param {{headers?: Record<string, any>, params?: any}} [callMeta] 这次调用的现场
   *   （请求头 + JSON-RPC params）—— 用来认「发起这次调用的会话」。
   */
  async function runTool(name, args, callMeta) {
    switch (name) {
      case 'bunny_ball_say': {
        const text = String(args.text ?? '').trim();
        if (!text) throw new Error('text 不能为空');
        // 纯本地气泡：不进时间线，只在球旁边弹一下。
        const message = await mirror.append('bunny', text, { origin: 'main', bubble: true });
        publish(message);
        return {
          text: `悬浮球已经说了：「${text}」`,
          message,
        };
      }
      case 'bunny_ball_send': {
        const text = String(args.text ?? '').trim();
        if (!text) throw new Error('text 不能为空');
        // ⚠️ **「/问 …」⇒ 先问后转**：这条**不直接投递**，
        //   先在中继会话里用 ask_user 问用户（浮窗里出可点卡），拿到答案再投。
        //   ⇒ 主对话那一轮因此可以在**浮窗里**收答案，而不是卡在宿主聊天页那张卡上。
        if (typeof detectAskRequest === 'function' && typeof askRelay === 'function') {
          const detected = detectAskRequest(text);
          if (detected.isAsk) {
            const asked = await askRelay(text);
            if (!asked.ok) {
              return {
                text: [
                  '没能把问题送到悬浮球。',
                  '原因：' + (asked.reason || asked.error || '未知原因'),
                ].join('\n'),
                asked: false,
              };
            }
            return {
              text: [
                '问题已经送到悬浮球了（浮窗里出一张可点的卡）。',
                '用户在浮窗里点完，答案会自动回到目标会话。',
                '卡片 id：' + String(asked.card?.cardId || ''),
              ].join('\n'),
              asked: true,
              cardId: String(asked.card?.cardId || ''),
            };
          }
        }
        const userMessage = await mirror.append('user', text, { origin: 'ball' });
        // ⚠️ **deliverExtra 里带着 hostHome / dataDir**（2026-11-26 多用户适配）：
        //   自动发现要读宿主库才能找到**用户自己**的 Bunny 会话；
        //   没有它，MCP 这条路会「找不到目标」。
        const result = await deliver({ context, state, mirror, text, logger, ...(deliverExtra || {}) });
        // ⚠️ **降级必须带在返回值和文案里**（2026-11-26）：
        //   实测终态是 degraded=true，界面却只写「投递成功」⇒ **假成功读感**。
        //   ⇒ 顶层字段（degraded / degradedReason / reason / fallback）都带上，
        //     文案在降级时**不许**再写「投递成功」。
        const degraded = result.degraded === true || result.target?.degraded === true;
        const degradedReason = String(result.degradedReason || result.target?.degradedReason || '');
        const fallback = result.fallback === true || result.target?.fallback === true;
        const reason = String(result.reason || result.target?.reason || '');
        const record = {
          ok: result.ok,
          mode: result.mode,
          sessionId: result.sessionId,
          turnId: result.turnId,
          attempts: result.attempts,
          target: result.target,
          degraded,
          degradedReason,
          fallback,
          reason,
          at: Date.now(),
        };
        await state.setLastDelivery(record);
        if (result.ok) {
          const lines = [
            degraded
              ? `投递完成，但**没投进你的主对话**（降级投递，方式：${result.mode}）`
              : `投递成功（方式：${result.mode}）`,
            `目标会话：${result.sessionId}`,
            `turn id：${result.turnId}`,
            `Bunny 回复：${result.text}`,
          ];
          if (degraded) {
            lines.push(`⚠️ ${degradedReason || reason || '这次没投进你的 Bunny 主对话，而是另开了一条 Bunny 会话。'}`);
          } else if (fallback) {
            lines.push(`↩︎ ${reason || '原目标会话投不进去，已改投自动发现的那条会话。'}`);
          }
          return {
            text: lines.join('\n'),
            delivery: record,
          };
        }
        // ⚠️⚠️ **对外只说人话**（2026-11-28 · izzy 现场 bug 修）：
        //   内部策略名与宿主错误体**只进日志**，MCP 文本里不再出现。
        //   （要排障：结构化的 delivery.attempts 里还有完整明细，日志里也有。）
        const issue = classifyDeliveryAttempts(result.attempts);
        return {
          text: ['投递失败。', issue.title + ' ' + issue.action].join('\n'),
          delivery: record,
        };
      }
      case 'bunny_ball_reply': {
        const text = String(args.text ?? '').trim();
        if (!text) throw new Error('text 不能为空');
        // ⚠️⚠️ **目标会话要和 status 读同一份**（2026-11-27 修）：
        //   原来这里读的是 `state.data.targetSessionId`（**存档里的原始字段**），
        //   而 status 读的是 snapshot 里的 **effectiveTarget**（自动发现的结果）。
        //   新装机器上存档里那条是空的 ⇒ status 说「有目标会话」，
        //   这个工具却说「没投递目标会话」⇒ 两个读的不是同一份状态。
        const snapReply = await snapshot();
        const sessionId =
          String(args.sessionId ?? '').trim()
          || String(snapReply?.target?.sessionId ?? '').trim()
          || String(state.data.targetSessionId ?? '').trim();
        // ⚠️ **turn id 要真的用上**：Agent 常常不传。那就回填最近一次投递的 turn id，
        //   这样「Agent 手动推」与「Hook 自动回收」落到同一个 turn 上，
        //   小球侧按 turn 去重 ⇒ 同一条回复只显示一遍。
        let turnId = String(args.turnId ?? '').trim();
        if (!turnId) {
          const last = state.data.lastDelivery || {};
          if (last.turnId && String(last.sessionId ?? '') === sessionId) {
            turnId = String(last.turnId);
          }
        }
        const message = await mirror.append('bunny', text, {
          origin: 'main',
          sessionId,
          turnId,
          fromSession: true,
          delivery: { mode: 'peer-relay', sessionId, turnId },
        });
        publish(message);
        return { text: '回复已经写进悬浮球的对话列表。', message };
      }
      case 'bunny_ball_ask': {
        const question = String(args.question ?? '').trim();
        const options = Array.isArray(args.options) ? args.options : [];
        if (!question) throw new Error('question 不能为空');
        if (!options.length) throw new Error('options 不能为空（至少给一个选项）');
        if (typeof ask !== 'function') throw new Error('宿主没有提供问询能力');
        const result = await ask({
          question,
          options,
          title: args.title,
          timeoutMs: args.timeoutMs,
          sessionId: args.sessionId,
          // ⚠️ **认出「发起这次调用的会话」**：答案要回到它那儿。
          originSessionId: detectCallerSessionId(callMeta),
          source: 'mcp',
        });
        if (!result.ok) {
          return {
            text: '卡片没发出去（' + (result.error || '未知原因') + '）——换个方式继续。',
          };
        }
        // ⚠️ **发卡即返回**：这里**没有**答案，也**不**等用户点选。
        //   答案走独立回灌通道（answer-delivery.mjs），用户点完后
        //   作为一条消息回到发起会话 —— 那时那一轮会接着推进。
        const expiresText = Number(result.expiresAt) > 0
          ? new Date(Number(result.expiresAt)).toLocaleString('zh-CN')
          : '（不设过期）';
        return {
          text: [
            '卡片已经画在浮窗里了（**发卡即返回**，没有等用户点选）。',
            '卡片 id：' + String(result.cardId || ''),
            '卡片标题：' + String(result.title || '（无）'),
            '过期时间：' + expiresText,
            '答案会回到：' + String(result.originSessionId || '（没认出发起会话）')
              + '（等待方式：' + String(result.waitMode || 'deliver-on-submit') + '）',
            '⚠️ **答案不在你手里**：用户点完提交后，答案会作为一条消息回到上面那个会话，'
              + '那一轮会接着推进。**不要**假设答案已到手，也**不要**在同一个动作里等它。',
          ].join('\n'),
          cardId: String(result.cardId || ''),
          expiresAt: Number(result.expiresAt) || 0,
          originSessionId: String(result.originSessionId || ''),
          originSource: String(result.originSource || ''),
          waitMode: String(result.waitMode || 'deliver-on-submit'),
        };
      }
      case 'bunny_ball_mood': {
        const mood = String(args.mood ?? '').trim();
        if (!isValidMood(mood)) {
          throw new Error('mood 只能是 ' + MOODS.join(' / '));
        }
        if (typeof setMood !== 'function') {
          throw new Error('这个运行时没有接上状态轨道');
        }
        const result = await setMood(mood, 'agent');
        return {
          text: `悬浮球状态已切到：${result.key}（${moodRef(result.key).color}）`,
          mood: result,
        };
      }
      case 'bunny_ball_status': {
        const snap = await snapshot();
        const last = snap.state.lastDelivery;
        const mood = snap.state.mood || { key: 'idle' };
        const lines = [
          `当前轨道：${mood.key}（${moodRef(mood.key).color}${mood.source ? ' · 来源 ' + mood.source : ''}）`,
          `未读：${(snap.state.unread || {}).count || 0}`,
          `被镜像/投递的目标会话：${snap.target.sessionId || '(未定出)'}`,
          `目标来源：${snap.target.source}`,
          `目标 agent：${snap.target.agentName || '(读不到)'}`,
          `宿主 Agent 通道：${snap.agentReady ? '可用' : '不可用'}`,
          `时间线条数：${snap.mirror.length}`,
          `最近一次投递：${last ? `${last.mode} / ${last.ok ? '成功' : '失败'}` : '(还没有)'}`,
        ];
        if (last && last.attempts) {
          for (const item of last.attempts) {
            lines.push(`  · ${item.strategy}: ${item.ok ? 'ok' : item.error || 'failed'}`);
          }
        }
        return { text: lines.join('\n') };
      }
      case 'bunny_ball_float': {
        const mode = String(args.mode ?? 'status').trim() || 'status';
        if (typeof floatStatus !== 'function') {
          throw new Error('这个运行时没有接上浮窗状态');
        }
        let probe = null;
        if (mode === 'relaunch' && typeof floatRelaunch === 'function') {
          probe = await floatRelaunch();
        }
        const status = await floatStatus();
        const lines = [
          '桌面浮窗窗口：' + (status.desktopWindow === true
            ? '还在（' + status.desktopWindows.length + ' 个）'
            : (status.desktopWindow === false ? '没了' : '不知道（这台机器没有窗口枚举能力）')),
          '浮窗页面：' + (status.livePage ? '活着' : '已过期（会看到空白）'),
          '是否要常驻桌面：' + (status.desired ? '是' : '否'),
          '要不要请宿主重载：' + (status.needsHostReload ? '要（' + status.reason + '）' : '不要（' + status.reason + '）'),
        ];
        if (status.needsHostReload) {
          lines.push('请调用宿主内置 miniapp 工具：action=open，pluginId=' + status.hostAction.pluginId);
          lines.push('（宿主会原地重载那一页并换发新令牌，浮窗当场复活；零点击、不弹确认框）');
        }
        return { text: lines.join('\n'), float: status, probe };
      }
      case 'bunny_ball_target': {
        const sessionId = String(args.sessionId ?? '').trim();
        await state.setTargetSession(sessionId);
        return {
          text: sessionId
            ? `投递目标已固定为 ${sessionId}`
            : '已取消固定，回到自动发现',
        };
      }
      case 'bunny_ball_tasks': {
        // ⚠️ 只读：只调 tasks.mjs 的读会话记录能力，不碰投递链路/权限/状态机。
        // ⚠️ 绝不抛错（除非调用方压根没给会话 id —— 那是调用错误，要让人看见）。
        // ⚠️⚠️ **目标会话要和 status 读同一份**（2026-11-27 修 —— 现场读数）：
        //   原来这里读的是 `state.data.targetSessionId`（**存档里的原始字段**），
        //   而 status 读的是 snapshot 里的 **effectiveTarget**（自动发现的结果）。
        //   新装机器上存档里那条是空的 ⇒ status 显示「有目标会话」，
        //   tasks 却报「没有投递目标会话」⇒ 两者读的不是同一份状态。
        //   现在：**先用 effectiveTarget，再回落存档字段**。
        const snapTasks = await snapshot();
        const sessionId =
          String(args.sessionId ?? '').trim()
          || String(snapTasks?.target?.sessionId ?? '').trim()
          || String(state.data.targetSessionId ?? '').trim();
        if (!sessionId) {
          throw new Error('没有指定 sessionId，且当前没有投递目标会话');
        }
        const payload = await readTaskPayload(sessionId);
        const body = {
          sessionId,
          available: payload.available === true,
          tasks: payload.tasks || null,
          items: payload.items || [],
          // ⚠⚠ **统一工作项**（含来源标记 / 阶段序号 / 起止时刻 / 变更历史）。
          //   面板层按这一种形状渲染与计数，不再为每种来源各写一套。
          workItems: payload.workItems || [],
          // ⚠⚠ **这一轮的进度**（面板顶部那个百分比）：
          //   equal     —— 等权平均（每条任务会话一票）
          //   weighted  —— 剩余时间加权（长任务权重大）
          //   completion—— 完成率（已完成数÷总数，与上两者**并列**，不替换）
          roundProgress: payload.roundProgress || null,
          // ⚠️ 对照口径（工作段 + 事项收敛）的那一套进度。
          compareRoundProgress: payload.compareRoundProgress || null,
          // ⚠⚠ **本轮范围标记**：
          //   · 'dispatch-batch'   —— ⚠⚠ **默认口径**：一次派工 = 一个批次
          //     （批次起点 = 根会话里最后一次派出任务的那个轮次；在飞任务永远显示；
          //      批次全回传后收工、不回灌更早的历史批次）
          //   · 'session-batch'    —— 对照口径：工作段 + 当前事项收敛
          //   · 'session-todowrite' —— 会话自己的 todowrite 清单（天然就是本轮）
          //   · 'fallback-window'  —— ⚠⚠ **退路口径**（拿不到轮次时间轴，退到最近 24 小时）
          scope: payload.scope || null,
          // ⚠⚠ **对照口径**（工作段 + 事项收敛）：面板的开关切到它时用这一份。
          compareScope: payload.compareScope || null,
          compareWorkItems: payload.compareWorkItems || [],
          // ⚠⚠ 默认口径标记（面板按它决定初始显示哪一套）。
          metricMode: 'dispatch-batch',
          // ⚠️ **出处与时刻**：面板端靠 updatedAt 判「来的一份是不是更旧」，
          //   避免 turn.complete 用陈旧快照覆盖更新的清单（数字倒退）。
          updatedAt: Number(payload.updatedAt) || 0,
          shape: String(payload.shape || ''),
          cleared: payload.cleared === true,
        };
        return { text: JSON.stringify(body) };
      }
      default:
        throw new Error(`未知工具：${name}`);
    }
  }

  /**
   * @param {any} message
   * @returns {Promise<any | undefined>}
   */
  async function dispatch(message, req) {
    if (!message || typeof message !== 'object') return undefined;
    const { method, id, params } = message;
    const isNotification = id === undefined || id === null;

    switch (method) {
      case 'initialize': {
        const requested = String(params?.protocolVersion ?? '');
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested)
          ? requested
          : DEFAULT_PROTOCOL;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'bunny_ball', version: '1.0.0' },
            instructions:
              '这些工具控制用户桌面上的 Bunny 悬浮球。bunny_ball_say 让小球在本地弹一句话；' +
              'bunny_ball_send 把一句话投递给目标 Bunny 会话并取回真实回复（返回会话 id 与 turn id）；' +
              'bunny_ball_status 读投递目标与最近一次投递结果；bunny_ball_target 固定投递目标会话；'
              + 'bunny_ball_float 查桌面浮窗现状，并在浮窗页面过期时给出宿主要执行的那一步；'
              + 'bunny_ball_tasks 只读某个会话的任务清单（todowrite 快照），返回 JSON；'
              + 'bunny_ball_ask 在浮窗对话框里发一张可点选择题卡，**发卡即返回**（不等用户点选），'
              + '用户点完后答案作为一条消息回到发起这次调用的会话。',
          },
        };
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return undefined;
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      case 'tools/call': {
        const name = String(params?.name ?? '');
        const args =
          params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        try {
          // ⚠️ **把这次调用的现场带进去**：请求头/params 里认得出调用方会话，
          //   答案就能精确回到**发起这次工具调用的那个会话**。
          const result = await runTool(name, args, { headers: req?.headers || {}, params, url: req?.url || '' });
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: result.text }], isError: false },
          };
        } catch (error) {
          const reason = describeError(error);
          logger.error?.('bunny_ball.mcp.tool_failed', { tool: name, reason });
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: reason }], isError: true },
          };
        }
      }
      default:
        if (isNotification) return undefined;
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  }

  /**
   * @param {any} req
   * @param {any} res
   */
  return async function handleMcp(req, res) {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' });
      res.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }

    const body = await readJsonBody(req);
    if (body === undefined) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'invalid_json' }));
      return;
    }

    const accept = String(req.headers.accept ?? '');
    const wantsSse = accept.includes('text/event-stream');
    const batch = Array.isArray(body);
    const messages = batch ? body : [body];
    const responses = [];
    for (const message of messages) {
      const response = await dispatch(message, req);
      if (response) responses.push(response);
    }

    if (!responses.length) {
      res.writeHead(202);
      res.end();
      return;
    }
    const payload = batch ? responses : responses[0];
    if (wantsSse) sendSse(res, payload);
    else sendJson(res, payload);
  };
}
