/**
 * Mini App 托管的 MCP 端点（Streamable HTTP，JSON-RPC 2.0）。
 *
 * 声明了 mcpEndpoints 就必须真的实现：Host 会用 initialize + tools/list 探活，
 * 探不通工具就不可用。响应一律 JSON（不升 SSE）。
 *
 * ⚠️ 刷卡确认不暴露给 Agent：resetMode=manual 时只生成待确认单，由人在面板上点确认。
 * MCP 只能读待确认状态。但 Agent 能改 dryRun / resetMode / cardApiEnabled 并调用
 * cycler_sweep —— 自动模式、演练关闭、且人已授权（授权默认 8 小时、最长 24 小时后失效）时，
 * 一轮 sweep 就可能真的核销一张卡。
 *
 * 撤销方向是对称的：cycler_config_set 把 resetMode 改成 manual 会一并撤销授权，
 * 之后手改 config.json 也复活不了。撤销自动核销永远比留着它安全。
 */
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_NAME = 'credit-cycler';
export const SERVER_VERSION = '3.7.0';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const MUTATING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };

function toolDefs() {
  return [
    {
      name: 'cycler_status',
      description:
        '读夜蹬之王当前状态：额度水位（mmx 读到的 5 小时窗口与周额度）、续跑与重置判定及阻塞原因、冷却/退避剩余、待确认刷卡、配置、任务队列。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_decide',
      description: '只判定不动作：现在能不能续跑、该不该刷卡、该用哪张卡、为什么。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_sweep',
      description:
        '立即执行一轮：重新读额度；额度够就续跑挂起任务；达到阈值且冷却已过则按 resetMode 生成待确认单，或直接核销一张重置卡（自动模式且演练关闭时不可撤销）。会写日志。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: DESTRUCTIVE,
    },
    {
      name: 'cycler_run_task',
      description: '立刻续跑一个任务（不受额度与夜间窗口限制，但仍受演练模式约束）。',
      inputSchema: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      annotations: MUTATING,
    },
    {
      name: 'cycler_config_get',
      description: '读配置及其校验结果（errors / notices）。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_config_set',
      description:
        '改配置。可写字段：autoResume、resumePrompt、dispatchModel、maxResumeAttempts、resumeQuotaThresholdPercent、nightWindow、pollSeconds、resetCardEnabled、resetMode(manual)、autoSpendGrantHours、resetThresholdPercent、resetCooldownMinutes、resetWindow、skipBeforeResetMinutes、maxLedgerAgeMinutes、maxResetAttempts、dryRun。自动核销只能由人在面板上授权开启，本工具开不了；把 resetMode 改成 manual 会一并撤销已有授权。autoSpendGrantHours 是下次授权的时长（1~24 小时，默认 8），改它不会延长已经给出的授权。执行器命令只能手改配置文件。',
      inputSchema: {
        type: 'object',
        properties: {
          autoResume: { type: 'boolean' },
          resumePrompt: { type: 'string', maxLength: 2000 },
          dispatchModel: { type: 'string' },
          maxResumeAttempts: { type: 'integer', minimum: 1, maximum: 10 },
          resumeQuotaThresholdPercent: { type: 'number', minimum: 0, maximum: 100 },
          nightWindow: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              start: { type: 'string' },
              end: { type: 'string' },
            },
            additionalProperties: false,
          },
          pollSeconds: { type: 'integer', minimum: 60, maximum: 3600, description: '例行轮询上限，单位秒（60~3600 秒，即 1~60 分钟）' },
          resetCardEnabled: { type: 'boolean' },
          resetMode: { type: 'string', enum: ['manual'], description: '只能改回人工确认（会一并撤销已有授权）；自动核销必须由人在面板上授权' },
          autoSpendGrantHours: { type: 'integer', minimum: 1, maximum: 24, description: '自动核销授权的有效期（小时），默认 8、最长 24；只影响下次授权' },
          resetThresholdPercent: { type: 'number', minimum: 0, maximum: 100 },
          resetCooldownMinutes: { type: 'integer', minimum: 0 },
          resetWindow: { type: 'string', enum: ['weekly', 'fiveHour'] },
          skipBeforeResetMinutes: { type: 'integer', minimum: 0 },
          maxLedgerAgeMinutes: { type: 'integer', minimum: 0 },
          maxResetAttempts: { type: 'integer', minimum: 1 },
          dryRun: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      annotations: MUTATING,
    },
    {
      name: 'cycler_ledger_get',
      description: '读本地账本（重置卡与赠送额度）。账本由本插件自己维护；额度水位不在账本里。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_ledger_set',
      description:
        '整体覆盖写入账本。结构：{cards:[],credits:[]}。写入会清掉连续失败计数。旧账本里的 quota 块会被丢弃。',
      inputSchema: {
        type: 'object',
        properties: { ledger: { type: 'object' } },
        required: ['ledger'],
        additionalProperties: false,
      },
      annotations: DESTRUCTIVE,
    },
    {
      name: 'cycler_enqueue_task',
      description:
        '把一个挂起任务交给夜蹬之王托管，等 5 小时额度充足时自动续跑。kind=session（默认）需要 sessionId，续跑指令缺省用配置里的默认指令；kind=command 走执行器命令（config.executor.resumeCommand），这是留给 Agent 的入口，面板不提供。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['session', 'command'] },
          title: { type: 'string', description: '任务标题' },
          sessionId: { type: 'string', description: 'kind=session 时必填：目标会话 ID' },
          prompt: { type: 'string', description: 'kind=session 时要送进会话的续跑指令' },
          note: { type: 'string', description: 'kind=command 时随续跑请求交给执行器的补充说明' },
        },
        additionalProperties: false,
      },
      annotations: MUTATING,
    },
    {
      name: 'cycler_list_tasks',
      description: '列出任务队列及其状态。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_cancel_task',
      description: '取消一个尚未续跑的任务。',
      inputSchema: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      annotations: MUTATING,
    },
    {
      name: 'cycler_journal',
      description: '读最近的动作日志：时间、类型、说明、水位、是否触发、结果。',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 500 } },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_pending_reset',
      description: '读当前待人工确认的刷卡（没有则为 null）。确认只能在面板上点。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'cycler_reset_cards',
      description:
        '读官方账号里的重置卡（只读，不核销）：卡号、到期时间、sourceType / outBizNo，以及宿主令牌通道是否可用。需要宿主通道被允许（配置里的 cardApiEnabled）。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
  ];
}

const text = (payload, isError = false) => ({
  content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
  isError,
});

/**
 * @param {{ service: ReturnType<import('./lib/service.mjs').createService> }} deps
 */
export function createMcpHandler({ service }) {
  async function callTool(name, args) {
    switch (name) {
      case 'cycler_status':
        return text(service.status());
      case 'cycler_decide': {
        const status = service.status();
        return text({
          tsMs: status.tsMs,
          evaluation: status.evaluation,
          decision: status.decision,
          ledgerError: status.ledgerError,
          pendingReset: status.pendingReset,
        });
      }
      case 'cycler_sweep': {
        const report = await service.sweep({ source: 'mcp' });
        return text(report, !report.ok);
      }
      case 'cycler_run_task':
        return text(await service.runTask(String(args?.taskId ?? '')));
      case 'cycler_config_get': {
        const { config, errors, notices } = service.readConfig();
        return text({ config, errors, notices }, errors.length > 0);
      }
      case 'cycler_config_set': {
        if (!args || Object.keys(args).length === 0) return text('没有提供任何配置项', true);
        return text({ config: await service.setConfig(args) });
      }
      case 'cycler_ledger_get':
        return text(service.getLedger());
      case 'cycler_ledger_set':
        return text({ ledger: await service.setLedger(args.ledger) });
      case 'cycler_enqueue_task':
        return text(await service.addTask(args ?? {}));
      case 'cycler_list_tasks': {
        const status = service.status();
        return text({ tasks: status.tasks, tasksError: status.tasksError });
      }
      case 'cycler_cancel_task':
        return text(await service.cancelTask(String(args?.taskId ?? '')));
      case 'cycler_journal':
        return text(service.journalTail(args?.limit ?? 50));
      case 'cycler_pending_reset':
        return text({ pendingReset: service.status().pendingReset });
      case 'cycler_reset_cards': {
        const status = service.status();
        const cards = await service.listUpstreamCards();
        return text({ api: status.cards, cards }, !cards.ok);
      }
      default: {
        const error = new Error(`未知工具：${name}`);
        error.code = 'UNKNOWN_TOOL';
        throw error;
      }
    }
  }

  async function handleRpc(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;
    try {
      let result;
      switch (method) {
        case 'initialize': {
          const requested = params?.protocolVersion;
          result = {
            protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            instructions:
              '夜蹬之王：额度水位监控与任务续跑。cycler_status 看状态，cycler_decide 只判定，' +
              'cycler_sweep 执行一轮，cycler_reset_cards 读官方账号里的重置卡（只读）。' +
              '刷卡默认需要人在面板确认；但 Agent 可以改 dryRun / resetMode / cardApiEnabled，' +
              '自动模式、演练关闭、且人已授权（授权默认 8 小时、最长 24 小时后失效）时，cycler_sweep 会真的核销一张重置卡（不可撤销）。' +
              '把 resetMode 改成 manual 会撤销已有授权，这是安全的。',
          };
          break;
        }
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools: toolDefs() };
          break;
        case 'tools/call': {
          const name = params?.name;
          if (typeof name !== 'string') {
            return { jsonrpc: '2.0', id, error: { code: -32602, message: 'params.name 缺失' } };
          }
          const args = params?.arguments ?? {};
          if (typeof args !== 'object' || Array.isArray(args)) {
            return { jsonrpc: '2.0', id, error: { code: -32602, message: 'params.arguments 必须是对象' } };
          }
          try {
            result = await callTool(name, args);
          } catch (error) {
            result = text(`${error.code || 'ERROR'}: ${error.message}`, true);
          }
          break;
        }
        default:
          if (isNotification) return undefined;
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `未实现的方法：${method}` } };
      }
      return isNotification ? undefined : { jsonrpc: '2.0', id, result };
    } catch (error) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: error.message || String(error) } };
    }
  }

  return async function handleMcp(request, response, body) {
    const messages = Array.isArray(body) ? body : body ? [body] : [];
    if (messages.length === 0) {
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'empty request' }));
      return;
    }
    const out = [];
    for (const message of messages) {
      const result = await handleRpc(message);
      if (result !== undefined) out.push(result);
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify(out.length === 1 ? out[0] : out));
  };
}

export { toolDefs, PROTOCOL_VERSIONS };
