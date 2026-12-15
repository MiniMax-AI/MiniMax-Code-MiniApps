// @ts-check

import { createServer } from 'node:http';
import { readFile, writeFile, rename, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

/**
 * @typedef {'todo' | 'in_progress' | 'done'} TaskStatus
 * @typedef {'low' | 'medium' | 'high'} TaskPriority
 * @typedef {{ id: string, title: string, done: boolean }} Subtask
 * @typedef {'run' | 'tool' | 'text' | 'ask' | 'error' | 'note'} WorklogKind
 * @typedef {{ id: string, at: string, kind: WorklogKind, text: string, requestId?: string }} WorklogEntry
 * @typedef {{ id: string, title: string, note: string, status: TaskStatus, priority: TaskPriority, due: string, tags: string[], subtasks: Subtask[], pinned: boolean, archived: boolean, repeat: string, startsNow: boolean, folder: string, order: number, createdAt: string, updatedAt: string, worklog: WorklogEntry[], agentSession: string }} Task
 */

const STATUS_VALUES = ['todo', 'in_progress', 'done'];
const PRIORITY_VALUES = ['low', 'medium', 'high'];
const REPEAT_VALUES = ['', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
const WORKLOG_KINDS = ['run', 'tool', 'text', 'ask', 'error', 'note'];
const TITLE_MAX = 120;
const NOTE_MAX = 600;
const TAG_MAX = 24;
const TAGS_MAX = 8;
// A folder groups the tasks of one project, for example a game or a website.
const FOLDER_MAX = 40;
const FOLDERS_MAX = 30;

/**
 * The name of a folder is always written in lower case, so the page, the REST
 * API and the Agent all mean the same folder by the same name.
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalizeFolder(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().slice(0, FOLDER_MAX) : '';
}
const SUBTASKS_MAX = 20;
// The worklog is a short diary of what the Agent did, so it stays small.
const WORKLOG_MAX = 40;
const WORKLOG_TEXT_MAX = 600;
const AGENT_SESSION_MAX = 64;
const MAX_BODY_BYTES = 64 * 1024;
const HISTORY_MAX = 25;
// The undo history is also kept on disk, so that it stays small for big boards.
const HISTORY_BYTES_MAX = 2 * 1024 * 1024;
// The file is written a moment after the change, so a burst of edits costs one write.
const HISTORY_WRITE_DELAY_MS = 400;

const HTML_TYPE = 'text/html; charset=utf-8';
const CSS_TYPE = 'text/css; charset=utf-8';
const JS_TYPE = 'text/javascript; charset=utf-8';

const MCP_PATH = '/mcp/task-board';
const MCP_PROTOCOL_FALLBACK = '2025-06-18';

const MCP_TOOLS = [
  {
    name: 'list_tasks',
    title: 'List tasks',
    description:
      "Returns the tasks on the user's Task Board with their status, priority, due date, note, tags and subtask progress. Call it to see what the user is working on before answering anything about their tasks.",
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'todo', 'in_progress', 'done'],
          description: 'Filter by status. Defaults to all.',
        },
        priority: {
          type: 'string',
          enum: ['all', 'high', 'medium', 'low'],
          description: 'Filter by priority. Defaults to all.',
        },
        query: { type: 'string', description: 'Case-insensitive search in the title, note, tags and subtasks.' },
        include_done: { type: 'boolean', description: 'Include finished tasks. Defaults to true.' },
        tag: { type: 'string', description: 'Only tasks carrying this tag.' },
        pinned_only: { type: 'boolean', description: 'Only pinned tasks. Defaults to false.' },
        folder: { type: 'string', description: 'Only the tasks of that folder, for example "game".' },
        archived_only: { type: 'boolean', description: 'Only archived tasks. Defaults to false.' },
        include_archived: { type: 'boolean', description: 'Include archived tasks as well. Defaults to false.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_task',
    title: 'Create a task',
    description: 'Adds a new task to the Task Board. The task appears on the page immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title. Required.' },
        note: { type: 'string', description: 'Note: details, context, links.' },
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'done'],
          description: 'Task status. Defaults to todo.',
        },
        priority: {
          type: 'string',
          enum: ['high', 'medium', 'low'],
          description: 'Task priority. Defaults to medium.',
        },
        due: { type: 'string', description: 'Due date as YYYY-MM-DD.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: `Up to ${TAGS_MAX} short tags, for example ["work", "urgent"].`,
        },
        pinned: { type: 'boolean', description: 'Pin the task to the top of the board. Defaults to false.' },
        starts_now: {
          type: 'boolean',
          description:
            'The task has a deadline, but the work starts right now, so it goes to the top of the board. Defaults to false.',
        },
        repeat: {
          type: 'string',
          enum: ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'],
          description: 'Repeat rule. When the task is completed, the next occurrence appears automatically.',
        },
        folder: {
          type: 'string',
          description:
            'The folder of the project this task belongs to, for example "game" or "website". Create it with create_folder first.',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_task',
    title: 'Update a task',
    description:
      'Changes an existing task: title, note, status, priority, due date, tags, pinned state or subtasks. Pass only the fields that change.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
        title: { type: 'string', description: 'New task title.' },
        note: { type: 'string', description: 'New note. An empty string clears it.' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'done'], description: 'New status.' },
        priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'New priority.' },
        due: { type: 'string', description: 'New due date as YYYY-MM-DD. An empty string removes it.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Replaces the tag list.' },
        pinned: { type: 'boolean', description: 'Pin or unpin the task.' },
        starts_now: {
          type: 'boolean',
          description:
            'The task has a deadline, but the work starts right now, so it goes to the top of the board.',
        },
        folder: {
          type: 'string',
          description:
            'The folder of the project this task belongs to. An empty string takes the task out of its folder.',
        },
        subtasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              done: { type: 'boolean' },
            },
            required: ['title'],
            additionalProperties: false,
          },
          description: 'Replaces the checklist of the task.',
        },
        subtask_id: { type: 'string', description: 'Id of a single subtask to tick off or untick.' },
        subtask_done: { type: 'boolean', description: 'Completion state for subtask_id.' },
        archived: { type: 'boolean', description: 'Move the task to the archive, or bring it back.' },
        repeat: {
          type: 'string',
          enum: ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'],
          description: 'Repeat rule. An empty string removes it.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_task',
    title: 'Delete a task',
    description: 'Removes a task from the Task Board. The page keeps an undo button for a short while after.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_subtask',
    title: 'Add a checklist item',
    description: 'Adds one step to the checklist of a task.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
        title: { type: 'string', description: 'Text of the new step.' },
      },
      required: ['id', 'title'],
      additionalProperties: false,
    },
  },
  {
    name: 'complete_subtask',
    title: 'Tick off a checklist item',
    description:
      'Ticks off or unticks one step of a task checklist. The step is named by its number ("2") or by its text.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
        step: { type: 'string', description: 'Number of the step or its exact text.' },
        done: { type: 'boolean', description: 'Completion state. Defaults to true.' },
      },
      required: ['id', 'step'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tags',
    title: 'List tags',
    description: 'Returns the tags used on the board with the number of tasks carrying each of them.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'archive_task',
    title: 'Archive a task',
    description:
      'Moves a task to the archive instead of deleting it, or brings it back. The page keeps the archive in a separate view.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
        archived: { type: 'boolean', description: 'true archives the task, false brings it back. Defaults to true.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'board_stats',
    title: 'Summarise the board',
    description:
      'Returns a summary of the board: totals by status and priority, overdue tasks, tasks due this week and the tag breakdown.',
    inputSchema: {
      type: 'object',
      properties: {
        include_archived: { type: 'boolean', description: 'Count archived tasks as well. Defaults to false.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'log_work',
    title: 'Write to the worklog of a task',
    description:
      'Appends a line to the worklog of a task, so that the board shows what the Agent did while working on it. Call it after every meaningful step of a longer job.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task id from list_tasks.' },
        text: { type: 'string', description: 'What was just done, in one short line.' },
      },
      required: ['id', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_folders',
    title: 'List the folders of the board',
    description:
      'Returns the folders of the board with the number of tasks in each of them. A folder groups the tasks of one project, for example a game or a website, so one Agent can work on that group.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'create_folder',
    title: 'Create a folder',
    description:
      'Creates a new folder on the board. Put the tasks of one project into it, then hand that folder to a single Agent.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the folder, for example "game" or "website".' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  /** @type {Record<string, { body: Buffer, type: string }>} */
  const assets = {
    '/dashboard': { body: await readFile(join(clientRoot, 'index.html')), type: HTML_TYPE },
    '/assets/styles.css': { body: await readFile(join(clientRoot, 'styles.css')), type: CSS_TYPE },
    '/assets/i18n.js': { body: await readFile(join(clientRoot, 'i18n.js')), type: JS_TYPE },
    '/assets/motion.js': { body: await readFile(join(clientRoot, 'motion.js')), type: JS_TYPE },
    '/assets/app.js': { body: await readFile(join(clientRoot, 'app.js')), type: JS_TYPE },
  };

  const store = createStore(context);
  /** @type {Set<import('node:http').ServerResponse>} */
  const liveClients = new Set();

  /**
   * Sends an event to every open board.
   *
   * @param {string} event
   * @param {unknown} data
   */
  const broadcast = (event, data) => {
    if (!liveClients.size) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of liveClients) {
      try {
        client.write(payload);
      } catch {
        liveClients.delete(client);
      }
    }
  };

  const runner = createAgentRunner(context, store, broadcast);

  // Every change - from the page or from the Agent - reaches the open boards.
  store.onChange((tasks, folders) => {
    broadcast('tasks', { tasks: tasks.map(publicTask), folders });
  });

  const server = createServer((request, response) => {
    handleRequest(request, response, context, assets, store, liveClients, runner).catch((error) => {
      context.logger.error('miniapp.request.failed', { message: String((error && error.message) || error) });
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'internal_error', message: 'The request could not be completed.' });
      } else {
        response.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening', { surface: '/dashboard' });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      // A live board holds its connection open, so it has to go first.
      for (const client of liveClients) {
        try {
          client.end();
        } catch {
          /* the socket is already gone */
        }
      }
      liveClients.clear();
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {MiniAppContext} context
 * @param {Record<string, { body: Buffer, type: string }>} assets
 * @param {ReturnType<typeof createStore>} store
 * @param {Set<import('node:http').ServerResponse>} liveClients
 * @param {ReturnType<typeof createAgentRunner>} runner
 */
async function handleRequest(request, response, context, assets, store, liveClients, runner) {
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const pathname = url.pathname;
  const method = (request.method ?? 'GET').toUpperCase();

  const apiAt = pathname.indexOf('/api/');
  if (apiAt !== -1) {
    await handleApi(method, pathname.slice(apiAt), request, response, store, liveClients, runner);
    return;
  }

  if (pathname === MCP_PATH || pathname.endsWith(MCP_PATH)) {
    await handleMcp(method, request, response, store);
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(response, 405, { error: 'method_not_allowed', message: 'This method is not supported.' });
    return;
  }

  const asset = assets[pathname] || assets['/dashboard'];
  response.writeHead(200, {
    'content-type': asset.type,
    'content-length': String(asset.body.length),
    'cache-control': 'no-store',
  });
  response.end(method === 'HEAD' ? undefined : asset.body);
}

/**
 * Minimal Streamable HTTP MCP endpoint served by this Mini App runtime.
 * @param {string} method
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {ReturnType<typeof createStore>} store
 */
async function handleMcp(method, request, response, store) {
  if (method === 'DELETE') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (method !== 'POST') {
    response.writeHead(405, {
      'content-type': 'application/json; charset=utf-8',
      allow: 'POST, DELETE',
    });
    response.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'This MCP endpoint accepts POST requests only.' },
      }),
    );
    return;
  }

  const payload = await readBody(request);
  if (!payload || typeof payload !== 'object') {
    sendJson(response, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }

  const messages = Array.isArray(payload) ? payload : [payload];
  const answers = [];
  for (const message of messages) {
    const answer = await dispatchMcpMessage(message, store);
    if (answer) answers.push(answer);
  }

  if (!answers.length) {
    response.writeHead(202, { 'content-type': 'application/json; charset=utf-8' });
    response.end();
    return;
  }

  sendJson(response, 200, Array.isArray(payload) ? answers : answers[0]);
}

/**
 * @param {any} message
 * @param {ReturnType<typeof createStore>} store
 * @returns {Promise<any>}
 */
async function dispatchMcpMessage(message, store) {
  if (!message || typeof message !== 'object') return null;
  const { id, method, params } = message;
  if (id === undefined || id === null) return null;

  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion:
            params && typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_FALLBACK,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'task-board', version: '2.6.0' },
          instructions:
            "These are the user's tasks from the Task Board. Call list_tasks to see the current board before answering anything about tasks. A folder groups the tasks of one project, for example a game or a website: call list_folders to see them, filter list_tasks by folder, and set the folder of a task with create_task or update_task. Every change you make to a task is written into its worklog automatically, and the board shows that to the user. While working on a task, also call log_work after every meaningful step, so the board shows what you did and not only which tool you called.",
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'tools/call':
      return { jsonrpc: '2.0', id, result: await callMcpTool(params, store) };
    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown method: ${String(method)}` },
      };
  }
}

/**
 * @param {any} params
 * @param {ReturnType<typeof createStore>} store
 */
async function callMcpTool(params, store) {
  const name = params && typeof params.name === 'string' ? params.name : '';
  const args =
    params && params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments
      : {};

  /**
   * Every change the Agent makes to a task leaves a line in its worklog. The
   * board then shows what happened even when the Agent does not call log_work
   * itself — the diary is the default, not a favour.
   *
   * @param {string} id
   * @param {string} tool
   * @returns {Promise<void>}
   */
  const noteChange = async (id, tool) => {
    try {
      await store.appendLog(id, { kind: 'tool', text: tool });
    } catch {
      /* the diary is a nice-to-have, it must not break the tool */
    }
  };

  try {
    if (name === 'list_tasks') {
      const tasks = await store.list();
      const status = typeof args.status === 'string' ? args.status : 'all';
      const priority = typeof args.priority === 'string' ? args.priority : 'all';
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const tag = typeof args.tag === 'string' ? args.tag.trim().toLowerCase() : '';
      const includeDone = args.include_done === undefined ? true : Boolean(args.include_done);
      const pinnedOnly = args.pinned_only === undefined ? false : Boolean(args.pinned_only);
      const archivedOnly = args.archived_only === undefined ? false : Boolean(args.archived_only);
      const includeArchived = args.include_archived === undefined ? false : Boolean(args.include_archived);
      const folder = typeof args.folder === 'string' ? args.folder.trim().toLowerCase() : '';

      const filtered = tasks.filter((task) => {
        if (!includeDone && task.status === 'done') return false;
        if (pinnedOnly && !task.pinned) return false;
        if (archivedOnly && !task.archived) return false;
        if (!archivedOnly && !includeArchived && task.archived) return false;
        if (status !== 'all' && task.status !== status) return false;
        if (priority !== 'all' && task.priority !== priority) return false;
        if (tag && !task.tags.some((item) => item.toLowerCase() === tag)) return false;
        if (folder && (task.folder || '').toLowerCase() !== folder) return false;
        if (query) {
          const subtasks = task.subtasks.map((item) => item.title).join(' ');
          const haystack = `${task.title} ${task.note} ${task.tags.join(' ')} ${subtasks}`.toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      });

      const lines = filtered.map((task) => {
        const parts = [
          `- [${statusLabel(task.status)}] [Priority: ${priorityLabel(task.priority)}] ${task.title}`,
        ];
        if (task.pinned) parts.push('| pinned');
        if (task.startsNow) parts.push('| start now');
        if (task.folder) parts.push(`| folder ${task.folder}`);
        if (task.archived) parts.push('| archived');
        if (task.repeat) parts.push(`| repeats ${task.repeat}`);
        if (task.due) parts.push(`| due ${task.due}`);
        if (task.tags.length) parts.push(`| tags: ${task.tags.join(', ')}`);
        if (task.subtasks.length) {
          const done = task.subtasks.filter((item) => item.done).length;
          parts.push(`| subtasks ${done}/${task.subtasks.length}`);
        }
        if (task.worklog && task.worklog.length) {
          parts.push(`| worklog ${task.worklog.length}`);
        }
        if (task.note) parts.push(`| ${task.note}`);
        parts.push(`| id: ${task.id}`);
        return parts.join(' ');
      });
      const text = filtered.length
        ? `Tasks matching the filter: ${filtered.length} of ${tasks.length}\n${lines.join('\n')}`
        : 'No task matches the filter.';

      return {
        content: [{ type: 'text', text }],
        structuredContent: { tasks: filtered.map(publicTask), total: tasks.length },
        isError: false,
      };
    }

    if (name === 'create_task') {
      const parsed = validateTaskInput(
        {
          title: args.title,
          note: args.note === undefined ? '' : args.note,
          status: args.status === undefined ? 'todo' : args.status,
          priority: args.priority === undefined ? 'medium' : args.priority,
          due: args.due === undefined ? '' : args.due,
          tags: args.tags === undefined ? [] : args.tags,
          pinned: args.pinned === undefined ? false : args.pinned,
          startsNow: args.starts_now === undefined ? false : Boolean(args.starts_now),
          folder: args.folder === undefined ? '' : normalizeFolder(args.folder),
          repeat: args.repeat === undefined ? '' : args.repeat,
        },
        false,
      );
      if (!parsed.ok) {
        return { content: [{ type: 'text', text: parsed.message }], isError: true };
      }
      const task = await store.create(parsed.value);
      return {
        content: [
          {
            type: 'text',
            text: `Task created: "${task.title}" — ${statusLabel(task.status)}, priority ${priorityLabel(task.priority)}${task.due ? `, due ${task.due}` : ''}. id: ${task.id}`,
          },
        ],
        structuredContent: { task: publicTask(task) },
        isError: false,
      };
    }

    if (name === 'update_task') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) {
        return { content: [{ type: 'text', text: 'A task id is required.' }], isError: true };
      }
      /** @type {Record<string, unknown>} */
      const patch = {};
      if (args.title !== undefined) patch.title = args.title;
      if (args.note !== undefined) patch.note = args.note;
      if (args.status !== undefined) patch.status = args.status;
      if (args.priority !== undefined) patch.priority = args.priority;
      if (args.due !== undefined) patch.due = args.due;
      if (args.tags !== undefined) patch.tags = args.tags;
      if (args.pinned !== undefined) patch.pinned = args.pinned;
      if (args.starts_now !== undefined) patch.startsNow = Boolean(args.starts_now);
      if (args.folder !== undefined) patch.folder = normalizeFolder(args.folder);
      if (args.archived !== undefined) patch.archived = args.archived;
      if (args.repeat !== undefined) patch.repeat = args.repeat;
      if (args.subtasks !== undefined) patch.subtasks = args.subtasks;
      if (args.subtask_id !== undefined) {
        patch.subtask_id = args.subtask_id;
        patch.subtask_done = args.subtask_done === undefined ? true : Boolean(args.subtask_done);
      }

      const parsed = validateTaskInput(patch, true);
      if (!parsed.ok) {
        return { content: [{ type: 'text', text: parsed.message }], isError: true };
      }
      const result = await store.update(id, parsed.value);
      if (!result.ok) {
        return { content: [{ type: 'text', text: result.message }], isError: true };
      }
      await noteChange(id, 'update_task');
      return {
        content: [
          {
            type: 'text',
            text:
              `Task updated: "${result.task.title}" — ${statusLabel(result.task.status)}, priority ${priorityLabel(result.task.priority)}${result.task.due ? `, due ${result.task.due}` : ''}. id: ${result.task.id}` +
              (result.spawned
                ? ` The next occurrence was created${result.spawned.due ? `, due ${result.spawned.due}` : ''}. id: ${result.spawned.id}`
                : ''),
          },
        ],
        structuredContent: { task: publicTask(result.task) },
        isError: false,
      };
    }

    if (name === 'delete_task') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) {
        return { content: [{ type: 'text', text: 'A task id is required.' }], isError: true };
      }
      const removed = await store.remove(id);
      if (!removed) {
        return { content: [{ type: 'text', text: 'The task was not found.' }], isError: true };
      }
      return {
        content: [{ type: 'text', text: `Task deleted. id: ${id}` }],
        structuredContent: { id },
        isError: false,
      };
    }

    if (name === 'add_subtask') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!id || !title) {
        return { content: [{ type: 'text', text: 'A task id and the text of the step are required.' }], isError: true };
      }
      const tasks = await store.list();
      const task = tasks.find((item) => item.id === id);
      if (!task) {
        return { content: [{ type: 'text', text: 'The task was not found.' }], isError: true };
      }
      const subtasks = [...task.subtasks.map((item) => ({ ...item })), { id: randomUUID(), title, done: false }];
      const result = await store.update(id, { subtasks });
      if (!result.ok) {
        return { content: [{ type: 'text', text: result.message }], isError: true };
      }
      await noteChange(id, 'add_subtask');
      return {
        content: [
          {
            type: 'text',
            text: `Step added to "${result.task.title}": ${title}. ${result.task.subtasks.length} steps in total. id: ${id}`,
          },
        ],
        structuredContent: { task: publicTask(result.task) },
        isError: false,
      };
    }

    if (name === 'complete_subtask') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      const step = typeof args.step === 'string' ? args.step.trim() : '';
      if (!id || !step) {
        return { content: [{ type: 'text', text: 'A task id and the step are required.' }], isError: true };
      }
      const tasks = await store.list();
      const task = tasks.find((item) => item.id === id);
      if (!task) {
        return { content: [{ type: 'text', text: 'The task was not found.' }], isError: true };
      }
      const index = /^\d+$/.test(step)
        ? Number(step) - 1
        : task.subtasks.findIndex((item) => item.title.toLowerCase() === step.toLowerCase());
      if (index < 0 || index >= task.subtasks.length) {
        return { content: [{ type: 'text', text: 'That step is not on the checklist.' }], isError: true };
      }
      const done = args.done === undefined ? true : Boolean(args.done);
      const result = await store.update(id, { subtask_id: task.subtasks[index].id, subtask_done: done });
      if (!result.ok) {
        return { content: [{ type: 'text', text: result.message }], isError: true };
      }
      await noteChange(id, 'complete_subtask');
      return {
        content: [
          {
            type: 'text',
            text: `Step ${index + 1} of "${result.task.title}" is now ${done ? 'done' : 'open'}: ${task.subtasks[index].title}. id: ${id}`,
          },
        ],
        structuredContent: { task: publicTask(result.task) },
        isError: false,
      };
    }

    if (name === 'list_tags') {
      const tasks = await store.list();
      /** @type {Map<string, { label: string, count: number }>} */
      const counts = new Map();
      for (const task of tasks) {
        if (task.archived) continue;
        for (const tag of task.tags) {
          const key = tag.toLowerCase();
          const entry = counts.get(key) || { label: tag, count: 0 };
          entry.count += 1;
          counts.set(key, entry);
        }
      }
      const tags = [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
      const text = tags.length
        ? `Tags on the board: ${tags.length}\n${tags.map((tag) => `- ${tag.label}: ${tag.count}`).join('\n')}`
        : 'No tags on the board.';
      return { content: [{ type: 'text', text }], structuredContent: { tags }, isError: false };
    }

    if (name === 'archive_task') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) {
        return { content: [{ type: 'text', text: 'A task id is required.' }], isError: true };
      }
      const archived = args.archived === undefined ? true : Boolean(args.archived);
      const result = await store.update(id, { archived });
      if (!result.ok) {
        return { content: [{ type: 'text', text: result.message }], isError: true };
      }
      await noteChange(id, 'archive_task');
      return {
        content: [
          {
            type: 'text',
            text: `${archived ? 'Task archived' : 'Task restored'}: "${result.task.title}". id: ${id}`,
          },
        ],
        structuredContent: { task: publicTask(result.task) },
        isError: false,
      };
    }

    if (name === 'board_stats') {
      const includeArchived = args.include_archived === undefined ? false : Boolean(args.include_archived);
      const all = await store.list();
      const tasks = all.filter((task) => includeArchived || !task.archived);
      const today = todayKey();
      const weekAhead = shiftDateKey(today, 7);
      const weekAgo = shiftDateKey(today, -7);
      /** @type {Record<string, number>} */
      const byStatus = { todo: 0, in_progress: 0, done: 0 };
      /** @type {Record<string, number>} */
      const byPriority = { high: 0, medium: 0, low: 0 };
      let overdue = 0;
      let dueSoon = 0;
      let doneThisWeek = 0;
      /** @type {Map<string, number>} */
      const tags = new Map();
      for (const task of tasks) {
        byStatus[task.status] = (byStatus[task.status] || 0) + 1;
        byPriority[task.priority] = (byPriority[task.priority] || 0) + 1;
        if (task.status !== 'done') {
          if (task.due && task.due < today) overdue += 1;
          else if (task.due && task.due <= weekAhead) dueSoon += 1;
        } else if (String(task.updatedAt).slice(0, 10) >= weekAgo) {
          doneThisWeek += 1;
        }
        for (const tag of task.tags) {
          const key = tag.toLowerCase();
          tags.set(key, (tags.get(key) || 0) + 1);
        }
      }
      const text = [
        `Tasks on the board: ${tasks.length}`,
        `- to do: ${byStatus.todo}, in progress: ${byStatus.in_progress}, done: ${byStatus.done}`,
        `- high: ${byPriority.high}, medium: ${byPriority.medium}, low: ${byPriority.low}`,
        `- overdue: ${overdue}, due within a week: ${dueSoon}, finished this week: ${doneThisWeek}`,
        `- tags: ${[...tags.entries()].map(([label, count]) => `${label} (${count})`).join(', ') || 'none'}`,
      ].join('\n');
      return {
        content: [{ type: 'text', text }],
        structuredContent: {
          total: tasks.length,
          by_status: byStatus,
          by_priority: byPriority,
          overdue,
          due_soon: dueSoon,
          done_this_week: doneThisWeek,
          tags: [...tags.entries()].map(([label, count]) => ({ label, count })),
        },
        isError: false,
      };
    }

    if (name === 'log_work') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!id) {
        return { content: [{ type: 'text', text: 'A task id is required.' }], isError: true };
      }
      if (!text) {
        return { content: [{ type: 'text', text: 'The worklog line is empty.' }], isError: true };
      }
      const result = await store.appendLog(id, { kind: 'note', text });
      if (!result.ok) {
        return { content: [{ type: 'text', text: result.message }], isError: true };
      }
      return {
        content: [
          {
            type: 'text',
            text: `Written to the worklog of "${result.task.title}". id: ${id}`,
          },
        ],
        structuredContent: { task: publicTask(result.task), entry: result.entry },
        isError: false,
      };
    }

    if (name === 'list_folders') {
      const folders = await store.listFolders();
      const text = folders.length
        ? `Folders on the board: ${folders.length}\n${folders.map((item) => `- ${item.name}: ${item.count} tasks`).join('\n')}`
        : 'There are no folders on the board yet.';
      return { content: [{ type: 'text', text }], structuredContent: { folders }, isError: false };
    }

    if (name === 'create_folder') {
      const created = await store.createFolder(typeof args.name === 'string' ? args.name : '');
      if (!created.ok) {
        return { content: [{ type: 'text', text: created.message }], isError: true };
      }
      const folders = await store.listFolders();
      return {
        content: [
          {
            type: 'text',
            text: `Folder created: "${String(args.name).trim()}". Put the tasks of that project into it with the folder parameter of create_task and update_task.`,
          },
        ],
        structuredContent: { folders },
        isError: false,
      };
    }

    return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  } catch (error) {
    return {
      content: [{ type: 'text', text: `The call failed: ${String((error && error.message) || error)}` }],
      isError: true,
    };
  }
}

/**
 * @param {TaskStatus} status
 */
function statusLabel(status) {
  if (status === 'done') return 'Done';
  if (status === 'in_progress') return 'In progress';
  return 'To do';
}

/**
 * @param {TaskPriority} priority
 */
function priorityLabel(priority) {
  if (priority === 'high') return 'High';
  if (priority === 'low') return 'Low';
  return 'Medium';
}

/**
 * @param {Task} task
 */
function publicTask(task) {
  return {
    id: task.id,
    title: task.title,
    note: task.note,
    status: task.status,
    priority: task.priority,
    due: task.due,
    tags: task.tags,
    subtasks: task.subtasks,
    pinned: task.pinned,
    archived: Boolean(task.archived),
    repeat: task.repeat || '',
    startsNow: Boolean(task.startsNow),
    folder: task.folder || '',
    order: task.order,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    worklog: (task.worklog || []).map((entry) => ({ ...entry })),
  };
}

/**
 * The current date in the local timezone, as YYYY-MM-DD.
 *
 * @returns {string}
 */
function todayKey() {
  return localDateKey(new Date());
}

/**
 * @param {Date} date
 * @returns {string}
 */
function localDateKey(date) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
}

/**
 * @param {string} value
 * @returns {Date | null}
 */
function parseDateKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * @param {string} value
 * @param {number} days
 * @returns {string}
 */
function shiftDateKey(value, days) {
  const base = parseDateKey(value) || new Date();
  base.setDate(base.getDate() + days);
  return localDateKey(base);
}

/**
 * Moves a date forward by one repeat step.
 *
 * @param {Date} date
 * @param {string} repeat
 * @returns {Date}
 */
function advanceRepeat(date, repeat) {
  const next = new Date(date.getTime());
  if (repeat === 'daily') {
    next.setDate(next.getDate() + 1);
  } else if (repeat === 'weekdays') {
    do {
      next.setDate(next.getDate() + 1);
    } while (next.getDay() === 0 || next.getDay() === 6);
  } else if (repeat === 'weekly') {
    next.setDate(next.getDate() + 7);
  } else if (repeat === 'monthly' || repeat === 'yearly') {
    const day = next.getDate();
    next.setDate(1);
    if (repeat === 'monthly') next.setMonth(next.getMonth() + 1);
    else next.setFullYear(next.getFullYear() + 1);
    const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(day, lastDay));
  }
  return next;
}

/**
 * The due date of the next occurrence of a repeating task. A task without a due
 * date repeats without one as well.
 *
 * @param {string} due
 * @param {string} repeat
 * @returns {string}
 */
function nextOccurrence(due, repeat) {
  if (!due || !repeat || !REPEAT_VALUES.includes(repeat)) return '';
  let next = parseDateKey(due);
  if (!next) return '';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let guard = 0; guard < 800; guard += 1) {
    next = advanceRepeat(next, repeat);
    if (next.getTime() >= today.getTime()) break;
  }
  return localDateKey(next);
}

/**
 * @param {string} method
 * @param {string} apiPath
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {ReturnType<typeof createStore>} store
 * @param {Set<import('node:http').ServerResponse>} liveClients
 * @param {ReturnType<typeof createAgentRunner>} runner
 */
async function handleApi(method, apiPath, request, response, store, liveClients, runner) {
  if (method === 'GET' && apiPath === '/api/events') {
    // The board listens here, so a task the Agent changed shows up without a reload.
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write(': connected\n\n');
    liveClients.add(response);
    // A board that opens now learns which tasks the Agent is working on.
    response.write(
      `event: agent\ndata: ${JSON.stringify({ running: runner.runningIds(), awaiting: runner.awaitingIds() })}\n\n`,
    );
    // A board that reconnects may have missed changes, so it gets the current
    // state right away. The flag tells the page to take it without a toast.
    const current = await store.list();
    const folders = (await store.listFolders()).map((item) => item.name);
    response.write(`event: tasks\ndata: ${JSON.stringify({ tasks: current.map(publicTask), folders, sync: true })}\n\n`);
    const heartbeat = setInterval(() => {
      try {
        response.write(': ping\n\n');
      } catch {
        /* the client is gone */
      }
    }, 25000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();
    const cleanup = () => {
      clearInterval(heartbeat);
      liveClients.delete(response);
    };
    request.on('close', cleanup);
    request.on('error', cleanup);
    return;
  }

  if (method === 'GET' && apiPath === '/api/tasks') {
    const tasks = await store.list();
    const folders = (await store.listFolders()).map((item) => item.name);
    sendJson(response, 200, { tasks: tasks.map(publicTask), folders, notice: store.notice() });
    return;
  }

  if (method === 'GET' && apiPath === '/api/folders') {
    const folders = await store.listFolders();
    sendJson(response, 200, { folders });
    return;
  }

  if (method === 'POST' && apiPath === '/api/folders') {
    const body = await readBody(request);
    const created = await store.createFolder(typeof body.name === 'string' ? body.name : '');
    if (!created.ok) {
      sendJson(response, 400, created);
      return;
    }
    sendJson(response, 201, { folders: created.folders });
    return;
  }

  if (apiPath.startsWith('/api/folders/')) {
    const name = decodeURIComponent(apiPath.slice('/api/folders/'.length));
    if (method === 'PATCH') {
      const body = await readBody(request);
      const renamed = await store.renameFolder(name, typeof body.name === 'string' ? body.name : '');
      if (!renamed.ok) {
        sendJson(response, renamed.error === 'not_found' ? 404 : 400, renamed);
        return;
      }
      sendJson(response, 200, { folders: renamed.folders });
      return;
    }
    if (method === 'DELETE') {
      const removed = await store.deleteFolder(name);
      if (!removed.ok) {
        sendJson(response, removed.error === 'not_found' ? 404 : 400, removed);
        return;
      }
      sendJson(response, 200, { folders: removed.folders });
      return;
    }
  }

  if (method === 'POST' && apiPath === '/api/tasks') {
    const body = await readBody(request);
    const parsed = validateTaskInput(body, false);
    if (!parsed.ok) {
      sendJson(response, 400, parsed);
      return;
    }
    const task = await store.create(parsed.value);
    sendJson(response, 201, { task });
    return;
  }

  if (method === 'POST' && apiPath === '/api/tasks/reorder') {
    const body = await readBody(request);
    const ids = Array.isArray(body.ids) ? body.ids.filter((item) => typeof item === 'string') : null;
    if (!ids || !ids.length) {
      sendJson(response, 400, { error: 'invalid_ids', message: 'Send the task ids in their new order.' });
      return;
    }
    const tasks = await store.reorder(ids);
    sendJson(response, 200, { tasks });
    return;
  }

  if (method === 'POST' && apiPath === '/api/tasks/bulk') {
    const body = await readBody(request);
    const ids = Array.isArray(body.ids) ? body.ids.filter((item) => typeof item === 'string') : null;
    if (!ids || !ids.length) {
      sendJson(response, 400, { error: 'invalid_ids', message: 'Send the ids of the tasks to change.' });
      return;
    }
    const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
    const parsed = validateTaskInput(patch, true);
    if (!parsed.ok) {
      sendJson(response, 400, parsed);
      return;
    }
    const tasks = await store.bulk(ids, parsed.value);
    sendJson(response, 200, { tasks });
    return;
  }

  if (method === 'POST' && apiPath === '/api/tasks/bulk-delete') {
    const body = await readBody(request);
    const ids = Array.isArray(body.ids) ? body.ids.filter((item) => typeof item === 'string') : null;
    if (!ids || !ids.length) {
      sendJson(response, 400, { error: 'invalid_ids', message: 'Send the ids of the tasks to delete.' });
      return;
    }
    const tasks = await store.bulkRemove(ids);
    sendJson(response, 200, { tasks });
    return;
  }

  if (method === 'POST' && apiPath === '/api/undo') {
    const result = await store.undo();
    if (!result.ok) {
      sendJson(response, 400, { error: 'nothing_to_undo', message: 'There is nothing to undo.' });
      return;
    }
    sendJson(response, 200, { tasks: result.tasks });
    return;
  }

  const idAt = apiPath.indexOf('/api/tasks/');
  if (idAt !== -1) {
    const rest = apiPath.slice(idAt + '/api/tasks/'.length).replace(/\/+$/, '');
    const slashAt = rest.indexOf('/');
    const id = decodeURIComponent(slashAt === -1 ? rest : rest.slice(0, slashAt));
    const action = slashAt === -1 ? '' : rest.slice(slashAt + 1);
    if (!id) {
      sendJson(response, 400, { error: 'invalid_id', message: 'A task id is required.' });
      return;
    }

    if (method === 'POST' && action === 'log') {
      // A line for the worklog of the task: the Agent writes here while it works.
      const body = await readBody(request);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) {
        sendJson(response, 400, { error: 'empty_entry', message: 'The worklog line is empty.' });
        return;
      }
      const kind = WORKLOG_KINDS.includes(String(body.kind)) ? String(body.kind) : 'note';
      const result = await store.appendLog(id, { kind, text });
      if (!result.ok) {
        sendJson(response, result.error === 'not_found' ? 404 : 400, result);
        return;
      }
      sendJson(response, 200, { task: publicTask(result.task), entry: result.entry });
      return;
    }

    if (method === 'POST' && action === 'run') {
      // The Agent starts working on this task; the worklog fills while it runs.
      const result = await runner.start(id);
      if (!result.ok) {
        const status = result.error === 'not_found' ? 404 : result.error === 'already_running' ? 409 : 503;
        sendJson(response, status, result);
        return;
      }
      sendJson(response, 202, { ok: true });
      return;
    }

    if (method === 'POST' && action === 'stop') {
      const stopped = runner.stop(id);
      sendJson(response, 200, { ok: stopped });
      return;
    }

    if (method === 'POST' && action === 'approve') {
      // The user answers a permission request of the Agent.
      const body = await readBody(request);
      const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
      const decision = body.decision === 'allow' ? 'allow' : body.decision === 'deny' ? 'deny' : '';
      if (!requestId || !decision) {
        sendJson(response, 400, {
          error: 'invalid_decision',
          message: 'The request id and the decision are required.',
        });
        return;
      }
      const answered = await runner.approve(requestId, decision);
      if (!answered) {
        sendJson(response, 404, {
          error: 'not_found',
          message: 'The permission request is no longer waiting for an answer.',
        });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }

    if (method === 'PATCH') {
      const body = await readBody(request);
      const parsed = validateTaskInput(body, true);
      if (!parsed.ok) {
        sendJson(response, 400, parsed);
        return;
      }
      const result = await store.update(id, parsed.value);
      if (!result.ok) {
        sendJson(response, 404, result);
        return;
      }
      sendJson(response, 200, { task: result.task, spawned: result.spawned ? publicTask(result.spawned) : null });
      return;
    }
    if (method === 'DELETE') {
      const removed = await store.remove(id);
      if (!removed) {
        sendJson(response, 404, { error: 'not_found', message: 'The task was not found.' });
        return;
      }
      sendJson(response, 200, { ok: true, id });
      return;
    }
  }

  sendJson(response, 404, { error: 'not_found', message: 'Unknown route.' });
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Record<string, unknown>>}
 */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error('request_body_too_large');
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * @param {Record<string, unknown>} body
 * @param {boolean} partial
 * @returns {{ ok: true, value: Partial<Task> } | { ok: false, error: string, message: string }}
 */
function validateTaskInput(body, partial) {
  /** @type {Partial<Task> & { subtask_id?: string, subtask_done?: boolean }} */
  const value = {};

  if (!partial || body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      return { ok: false, error: 'invalid_title', message: 'Enter a task title.' };
    }
    if (title.length > TITLE_MAX) {
      return { ok: false, error: 'invalid_title', message: `The title is at most ${TITLE_MAX} characters.` };
    }
    value.title = title;
  }

  if (!partial || body.note !== undefined) {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > NOTE_MAX) {
      return { ok: false, error: 'invalid_note', message: `The note is at most ${NOTE_MAX} characters.` };
    }
    value.note = note;
  }

  if (!partial || body.status !== undefined) {
    // A task created without a status starts as "to do"; a given status still has to be known.
    const raw = body.status === undefined ? 'todo' : body.status;
    const status = typeof raw === 'string' ? raw : '';
    if (!STATUS_VALUES.includes(status)) {
      return { ok: false, error: 'invalid_status', message: 'Unknown task status.' };
    }
    value.status = /** @type {TaskStatus} */ (status);
  }

  if (!partial || body.priority !== undefined) {
    const raw = body.priority === undefined ? 'medium' : body.priority;
    const priority = typeof raw === 'string' ? raw : '';
    if (!PRIORITY_VALUES.includes(priority)) {
      return { ok: false, error: 'invalid_priority', message: 'Unknown task priority.' };
    }
    value.priority = /** @type {TaskPriority} */ (priority);
  }

  if (!partial || body.due !== undefined) {
    const due = typeof body.due === 'string' ? body.due.trim() : '';
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
      return { ok: false, error: 'invalid_due', message: 'The date must look like YYYY-MM-DD.' };
    }
    value.due = due;
  }

  if (!partial || body.tags !== undefined) {
    const raw = Array.isArray(body.tags) ? body.tags : [];
    /** @type {string[]} */
    const tags = [];
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const tag = item.trim();
      if (!tag) continue;
      if (tag.length > TAG_MAX) {
        return { ok: false, error: 'invalid_tags', message: `A tag is at most ${TAG_MAX} characters.` };
      }
      if (!tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }
    if (tags.length > TAGS_MAX) {
      return { ok: false, error: 'invalid_tags', message: `A task carries at most ${TAGS_MAX} tags.` };
    }
    value.tags = tags;
  }

  if (!partial || body.subtasks !== undefined) {
    const raw = Array.isArray(body.subtasks) ? body.subtasks : [];
    if (raw.length > SUBTASKS_MAX) {
      return { ok: false, error: 'invalid_subtasks', message: `A task carries at most ${SUBTASKS_MAX} subtasks.` };
    }
    /** @type {Subtask[]} */
    const subtasks = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rawItem = /** @type {Record<string, unknown>} */ (item);
      const title = typeof rawItem.title === 'string' ? rawItem.title.trim() : '';
      if (!title) continue;
      if (title.length > TITLE_MAX) {
        return { ok: false, error: 'invalid_subtasks', message: `A subtask is at most ${TITLE_MAX} characters.` };
      }
      const id = typeof rawItem.id === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(rawItem.id) ? rawItem.id : randomUUID();
      subtasks.push({ id, title, done: Boolean(rawItem.done) });
    }
    value.subtasks = subtasks;
  }

  if (!partial || body.pinned !== undefined) {
    value.pinned = Boolean(body.pinned);
  }

  if (!partial || body.startsNow !== undefined) {
    // The task has a deadline, but the work starts right now.
    value.startsNow = Boolean(body.startsNow);
  }

  if (!partial || body.folder !== undefined) {
    // The folder of the project this task belongs to.
    value.folder = normalizeFolder(body.folder);
  }

  if (!partial || body.archived !== undefined) {
    value.archived = Boolean(body.archived);
  }

  if (!partial || body.repeat !== undefined) {
    const repeat = body.repeat === undefined || body.repeat === null ? '' : String(body.repeat).trim();
    if (!REPEAT_VALUES.includes(repeat)) {
      return { ok: false, error: 'invalid_repeat', message: 'Unknown repeat rule.' };
    }
    value.repeat = repeat;
  }

  // A single subtask can be ticked off without sending the whole checklist.
  if (partial && typeof body.subtask_id === 'string' && body.subtask_id.trim()) {
    value.subtask_id = body.subtask_id.trim();
    value.subtask_done = Boolean(body.subtask_done);
  }

  // Restore path: the client may hand back the id and creation time of a task it just deleted.
  if (!partial && body.id !== undefined) {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (id && !/^[A-Za-z0-9._:-]{1,64}$/.test(id)) {
      return { ok: false, error: 'invalid_id', message: 'That task id is not valid.' };
    }
    value.id = id;
  }

  if (!partial && body.createdAt !== undefined) {
    const createdAt = typeof body.createdAt === 'string' ? body.createdAt.trim() : '';
    if (createdAt && !/^\d{4}-\d{2}-\d{2}T/.test(createdAt)) {
      return { ok: false, error: 'invalid_created_at', message: 'That creation date is not valid.' };
    }
    value.createdAt = createdAt;
  }

  return { ok: true, value };
}

/**
 * @param {MiniAppContext} context
 */
function createStore(context) {
  const file = join(context.dataDir, 'tasks.json');
  const backupFile = `${file}.bak`;
  const corruptFile = `${file}.corrupt`;
  const undoFile = join(context.dataDir, 'undo.json');
  const folderFile = join(context.dataDir, 'folders.json');
  /** @type {Task[] | null} */
  let cache = null;
  /** @type {string[] | null} */
  let folderCache = null;
  /** @type {Promise<void>} */
  let writeChain = Promise.resolve();
  /** @type {Task[][]} */
  const history = [];
  /** @type {Set<(tasks: Task[], folders: string[]) => void>} */
  const listeners = new Set();
  /** @type {Promise<void> | null} */
  let historyPromise = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let historyTimer = null;
  /** @type {{ kind: 'backup' | 'empty' } | null} */
  let recovery = null;

  /**
   * @param {Task[]} tasks
   */
  const persist = async (tasks) => {
    const tmp = `${file}.tmp`;
    const payload = JSON.stringify({ version: 2, tasks }, null, 2);
    writeChain = writeChain
      .catch(() => undefined)
      .then(async () => {
        // Keep the previous state next to the live file, so an accidental wipe stays recoverable.
        try {
          await copyFile(file, backupFile);
        } catch {
          /* the backup is best effort */
        }
        await writeFile(tmp, payload, 'utf8');
        await rename(tmp, file);
      });
    await writeChain;
  };

  /**
   * Tells the open boards that the board changed, so a task the Agent edited
   * shows up on the page without a reload.
   *
   * @returns {Promise<void>}
   */
  const notify = async () => {
    if (!listeners.size) return;
    const tasks = await load();
    const folders = await loadFolders();
    for (const listener of listeners) {
      try {
        listener([...tasks], [...folders]);
      } catch {
        /* a broken listener must not break the change itself */
      }
    }
  };

  /**
   * Reads the list of folders. A missing or damaged file simply means that
   * there are no folders yet.
   *
   * @returns {Promise<string[]>}
   */
  const loadFolders = async () => {
    if (folderCache) return folderCache;
    try {
      const raw = await readFile(folderFile, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed && parsed.folders) ? parsed.folders : [];
      folderCache = list
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item && item.length <= FOLDER_MAX)
        .slice(0, FOLDERS_MAX);
    } catch {
      folderCache = [];
    }
    return folderCache;
  };

  /**
   * Writes the list of folders to disk, the same safe way as the tasks.
   *
   * @param {string[]} folders
   */
  const persistFolders = async (folders) => {
    folderCache = folders;
    const tmp = `${folderFile}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, folders }, null, 2), 'utf8');
      await rename(tmp, folderFile);
    } catch (error) {
      context.logger.warn('miniapp.folders.writeFailed', {
        reason: String((error && error.message) || 'unknown'),
      });
    }
  };

  /**
   * @param {Task[]} tasks
   * @returns {Task[]}
   */
  const snapshot = (tasks) =>
    tasks.map((task) => ({
      ...task,
      tags: [...task.tags],
      subtasks: task.subtasks.map((subtask) => ({ ...subtask })),
      worklog: (task.worklog || []).map((entry) => ({ ...entry })),
    }));

  /**
   * Reads the saved undo history. A missing or damaged file simply means that
   * there is nothing to undo yet.
   *
   * @returns {Promise<void>}
   */
  const loadHistory = async () => {
    if (!historyPromise) {
      historyPromise = (async () => {
        try {
          const raw = await readFile(undoFile, 'utf8');
          const parsed = JSON.parse(raw);
          const snapshots = Array.isArray(parsed && parsed.history) ? parsed.history : [];
          for (const item of snapshots.slice(-HISTORY_MAX)) {
            if (!Array.isArray(item)) continue;
            history.push(item.map((entry) => normalizeTask(entry)).filter(Boolean));
          }
        } catch {
          /* an unreadable undo file is not a reason to complain */
        }
      })();
    }
    await historyPromise;
  };

  /**
   * Writes the undo history to disk, so that "undo" also works after a restart.
   * The file stays small: the oldest snapshots are dropped first.
   *
   * @returns {Promise<void>}
   */
  const persistHistory = async () => {
    await loadHistory();
    let payload = JSON.stringify({ version: 1, history });
    while (history.length > 1 && Buffer.byteLength(payload, 'utf8') > HISTORY_BYTES_MAX) {
      history.shift();
      payload = JSON.stringify({ version: 1, history });
    }
    const tmp = `${undoFile}.tmp`;
    try {
      await writeFile(tmp, payload, 'utf8');
      await rename(tmp, undoFile);
    } catch (error) {
      context.logger.warn('miniapp.undo.writeFailed', {
        reason: String((error && error.message) || 'unknown'),
      });
    }
  };

  /**
   * Remembers the state before a change and schedules the write to disk.
   *
   * @param {Task[]} tasks
   * @returns {Promise<void>}
   */
  const pushHistory = async (tasks) => {
    await loadHistory();
    history.push(snapshot(tasks));
    if (history.length > HISTORY_MAX) history.shift();
    if (historyTimer) clearTimeout(historyTimer);
    /** @type {any} */
    const timer = setTimeout(() => {
      historyTimer = null;
      void persistHistory();
    }, HISTORY_WRITE_DELAY_MS);
    historyTimer = timer;
    // A pending timer must not keep the service alive: the history file is optional.
    if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
  };

  /**
   * Reads the board from disk. The saved file is never replaced by the demo rows:
   * the demo set is written once on the first launch, and a damaged file is kept
   * as it is while the board falls back to the backup.
   *
   * @returns {Promise<Task[]>}
   */
  const load = async () => {
    if (cache) return cache;

    /** @type {string | null} */
    let raw = null;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      const code = String((error && error.code) || 'unreadable');
      if (code === 'ENOENT') {
        // First launch: the demo board is written once and never again.
        cache = seedTasks();
        await persist(cache);
        return cache;
      }
      // The file is there but cannot be read: keep it and try the backup.
      context.logger.warn('miniapp.tasks.unreadable', { reason: code });
    }

    /** @type {Task[] | null} */
    let list = null;
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw);
        list = Array.isArray(parsed && parsed.tasks)
          ? parsed.tasks.map((item) => normalizeTask(item)).filter(Boolean)
          : [];
      } catch (error) {
        context.logger.warn('miniapp.tasks.corrupted', {
          reason: String((error && error.message) || 'invalid_json'),
        });
      }
    }

    if (list) {
      // Everything that was saved is kept exactly as it is, demo rows included.
      cache = list;
      return cache;
    }

    // The file is damaged: keep a copy of it and fall back to the backup.
    if (raw !== null) {
      try {
        await writeFile(corruptFile, raw, 'utf8');
      } catch {
        /* keeping the damaged copy is best effort */
      }
    }
    const restored = await restoreFromBackup();
    recovery = { kind: restored ? 'backup' : 'empty' };
    cache = restored || [];
    return cache;
  };

  /**
   * Reads the backup and puts it back in place, so that the next write keeps it.
   *
   * @returns {Promise<Task[] | null>}
   */
  const restoreFromBackup = async () => {
    /** @type {string} */
    let raw = '';
    try {
      raw = await readFile(backupFile, 'utf8');
    } catch {
      return null;
    }
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed && parsed.tasks)
        ? parsed.tasks.map((item) => normalizeTask(item)).filter(Boolean)
        : [];
      await writeFile(`${file}.tmp`, JSON.stringify({ version: 2, tasks: list }, null, 2), 'utf8');
      await rename(`${file}.tmp`, file);
      return list;
    } catch {
      return null;
    }
  };

  return {
    /** @returns {Promise<Task[]>} */
    async list() {
      return [...(await load())];
    },
    /**
     * The folders of the board with the number of tasks in each of them.
     *
     * @returns {Promise<{ name: string, count: number }[]>}
     */
    async listFolders() {
      const folders = await loadFolders();
      const tasks = await load();
      /** @type {Map<string, number>} */
      const counts = new Map();
      for (const task of tasks) {
        const name = task.folder || '';
        if (!name) continue;
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      const names = [...new Set([...folders, ...counts.keys()])].sort((a, b) => a.localeCompare(b));
      return names.map((name) => ({ name, count: counts.get(name) || 0 }));
    },
    /**
     * Creates a folder, so a group of tasks can be handed to one Agent.
     *
     * @param {string} name
     * @returns {Promise<{ ok: true, folders: string[] } | { ok: false, error: string, message: string }>}
     */
    async createFolder(name) {
      const value = normalizeFolder(name);
      if (!value) {
        return { ok: false, error: 'invalid_folder', message: 'Enter a name for the folder.' };
      }
      const folders = await loadFolders();
      if (folders.some((item) => item.toLowerCase() === value.toLowerCase())) {
        return { ok: false, error: 'folder_exists', message: 'A folder with that name already exists.' };
      }
      if (folders.length >= FOLDERS_MAX) {
        return { ok: false, error: 'too_many_folders', message: `There are at most ${FOLDERS_MAX} folders.` };
      }
      const next = [...folders, value];
      await persistFolders(next);
      await notify();
      return { ok: true, folders: next };
    },
    /**
     * Renames a folder. Its tasks move with it.
     *
     * @param {string} from
     * @param {string} to
     * @returns {Promise<{ ok: true, folders: string[] } | { ok: false, error: string, message: string }>}
     */
    async renameFolder(from, to) {
      const source = typeof from === 'string' ? from.trim() : '';
      const value = normalizeFolder(to);
      if (!source || !value) {
        return { ok: false, error: 'invalid_folder', message: 'Enter a name for the folder.' };
      }
      const folders = await loadFolders();
      const index = folders.findIndex((item) => item.toLowerCase() === source.toLowerCase());
      if (index === -1) {
        return { ok: false, error: 'not_found', message: 'That folder was not found.' };
      }
      if (folders.some((item, position) => position !== index && item.toLowerCase() === value.toLowerCase())) {
        return { ok: false, error: 'folder_exists', message: 'A folder with that name already exists.' };
      }
      const next = [...folders];
      next[index] = value;
      await persistFolders(next);
      const tasks = await load();
      let changed = false;
      for (let position = 0; position < tasks.length; position += 1) {
        if ((tasks[position].folder || '').toLowerCase() !== source.toLowerCase()) continue;
        tasks[position] = { ...tasks[position], folder: value, updatedAt: new Date().toISOString() };
        changed = true;
      }
      if (changed) await persist(tasks);
      await notify();
      return { ok: true, folders: next };
    },
    /**
     * Deletes a folder. Its tasks stay on the board, they just lose the folder.
     *
     * @param {string} name
     * @returns {Promise<{ ok: true, folders: string[] } | { ok: false, error: string, message: string }>}
     */
    async deleteFolder(name) {
      const source = typeof name === 'string' ? name.trim() : '';
      if (!source) {
        return { ok: false, error: 'invalid_folder', message: 'Enter a name for the folder.' };
      }
      const folders = await loadFolders();
      const next = folders.filter((item) => item.toLowerCase() !== source.toLowerCase());
      if (next.length === folders.length) {
        return { ok: false, error: 'not_found', message: 'That folder was not found.' };
      }
      await persistFolders(next);
      const tasks = await load();
      let changed = false;
      for (let position = 0; position < tasks.length; position += 1) {
        if ((tasks[position].folder || '').toLowerCase() !== source.toLowerCase()) continue;
        tasks[position] = { ...tasks[position], folder: '', updatedAt: new Date().toISOString() };
        changed = true;
      }
      if (changed) await persist(tasks);
      await notify();
      return { ok: true, folders: next };
    },
    /**
     * A one-off note about the storage state, e.g. after a recovery from the backup.
     *
     * @returns {{ kind: 'backup' | 'empty' } | null}
     */
    notice() {
      return recovery;
    },
    /**
     * @param {Partial<Task>} input
     * @returns {Promise<Task>}
     */
    async create(input) {
      const tasks = await load();
      const now = new Date().toISOString();
      const requestedId = typeof input.id === 'string' ? input.id.trim() : '';
      const id = requestedId && !tasks.some((item) => item.id === requestedId) ? requestedId : randomUUID();
      const createdAt = typeof input.createdAt === 'string' && input.createdAt ? input.createdAt : now;
      const order = tasks.reduce((max, item) => Math.max(max, item.order), 0) + 1;
      /** @type {Task} */
      const task = {
        id,
        title: input.title ?? '',
        note: input.note ?? '',
        status: input.status ?? 'todo',
        priority: input.priority ?? 'medium',
        due: input.due ?? '',
        tags: input.tags ? [...input.tags] : [],
        subtasks: input.subtasks ? input.subtasks.map((subtask) => ({ ...subtask })) : [],
        pinned: Boolean(input.pinned),
        archived: Boolean(input.archived),
        repeat: input.repeat || '',
        startsNow: Boolean(input.startsNow),
        folder: normalizeFolder(input.folder),
        order,
        createdAt,
        updatedAt: now,
        worklog: [],
        agentSession: '',
      };
      await pushHistory(tasks);
      tasks.unshift(task);
      await persist(tasks);
      await notify();
      return task;
    },
    /**
     * @param {string} id
     * @param {Partial<Task> & { subtask_id?: string, subtask_done?: boolean }} patch
     * @returns {Promise<{ ok: true, task: Task, spawned: Task | null } | { ok: false, error: string, message: string }>}
     */
    async update(id, patch) {
      const tasks = await load();
      const index = tasks.findIndex((item) => item.id === id);
      if (index === -1) {
        return { ok: false, error: 'not_found', message: 'The task was not found.' };
      }
      const current = tasks[index];
      /** @type {Partial<Task> & { subtask_id?: string, subtask_done?: boolean }} */
      const change = { ...patch };
      if (change.folder !== undefined) change.folder = normalizeFolder(change.folder);
      const subtaskId = change.subtask_id;
      const subtaskDone = change.subtask_done;
      delete change.subtask_id;
      delete change.subtask_done;
      if (subtaskId) {
        const subtasks = current.subtasks.map((subtask) =>
          subtask.id === subtaskId ? { ...subtask, done: Boolean(subtaskDone) } : { ...subtask },
        );
        for (const item of subtasks) {
          if (!item.id) item.id = randomUUID();
        }
        change.subtasks = subtasks;
      }
      /** @type {Task} */
      const next = {
        ...current,
        ...change,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      };
      await pushHistory(tasks);
      // A repeating task leaves its next occurrence behind as soon as it is done.
      /** @type {Task | null} */
      let spawned = null;
      /** @type {Task} */
      let stored = next;
      if (next.status === 'done' && current.status !== 'done' && current.repeat) {
        spawned = {
          ...current,
          id: randomUUID(),
          status: 'todo',
          due: nextOccurrence(current.due, current.repeat),
          subtasks: current.subtasks.map((subtask) => ({ ...subtask, done: false })),
          pinned: false,
          archived: false,
          startsNow: false,
          order: tasks.reduce((max, item) => Math.max(max, item.order), 0) + 1,
          createdAt: next.updatedAt,
          updatedAt: next.updatedAt,
        };
        // The finished copy moves to the archive, the fresh one takes its place.
        stored = { ...next, archived: true };
        tasks[index] = stored;
        tasks.unshift(spawned);
      } else {
        tasks[index] = stored;
      }
      await persist(tasks);
      await notify();
      return { ok: true, task: stored, spawned };
    },
    /**
     * @param {string} id
     * @returns {Promise<boolean>}
     */
    async remove(id) {
      const tasks = await load();
      const index = tasks.findIndex((item) => item.id === id);
      if (index === -1) return false;
      await pushHistory(tasks);
      tasks.splice(index, 1);
      await persist(tasks);
      await notify();
      return true;
    },
    /**
     * @param {string[]} ids
     * @returns {Promise<Task[]>}
     */
    async reorder(ids) {
      const tasks = await load();
      await pushHistory(tasks);
      const now = new Date().toISOString();
      let position = 0;
      for (const id of ids) {
        const index = tasks.findIndex((item) => item.id === id);
        if (index === -1) continue;
        tasks[index] = { ...tasks[index], order: position, updatedAt: now };
        position += 1;
      }
      await persist(tasks);
      await notify();
      return [...tasks];
    },
    /**
     * @param {string[]} ids
     * @param {Partial<Task>} patch
     * @returns {Promise<Task[]>}
     */
    async bulk(ids, patch) {
      const tasks = await load();
      await pushHistory(tasks);
      const now = new Date().toISOString();
      /** @type {Task[]} */
      const changed = [];
      for (const id of ids) {
        const index = tasks.findIndex((item) => item.id === id);
        if (index === -1) continue;
        const next = { ...tasks[index], ...patch, id: tasks[index].id, createdAt: tasks[index].createdAt, updatedAt: now };
        tasks[index] = next;
        changed.push(next);
      }
      await persist(tasks);
      await notify();
      return changed;
    },
    /**
     * @param {string[]} ids
     * @returns {Promise<Task[]>}
     */
    async bulkRemove(ids) {
      const tasks = await load();
      await pushHistory(tasks);
      /** @type {Task[]} */
      const removed = [];
      for (const id of ids) {
        const index = tasks.findIndex((item) => item.id === id);
        if (index === -1) continue;
        removed.push(tasks[index]);
        tasks.splice(index, 1);
      }
      await persist(tasks);
      await notify();
      return removed;
    },
    /**
     * Appends a line to the worklog of a task. The diary of the Agent is not a
     * user edit, so it does not enter the undo history.
     *
     * @param {string} id
     * @param {{ kind: WorklogKind, text: string, requestId?: string }} entry
     * @returns {Promise<{ ok: true, task: Task, entry: WorklogEntry } | { ok: false, error: string, message: string }>}
     */
    async appendLog(id, entry) {
      const tasks = await load();
      const index = tasks.findIndex((item) => item.id === id);
      if (index === -1) {
        return { ok: false, error: 'not_found', message: 'The task was not found.' };
      }
      const text = String(entry.text || '').trim();
      if (!text) {
        return { ok: false, error: 'empty_entry', message: 'The worklog line is empty.' };
      }
      /** @type {WorklogEntry} */
      const record = {
        id: randomUUID(),
        at: new Date().toISOString(),
        kind: WORKLOG_KINDS.includes(entry.kind) ? entry.kind : 'note',
        text: text.slice(0, WORKLOG_TEXT_MAX),
      };
      if (entry.requestId) record.requestId = String(entry.requestId).slice(0, 128);
      // The diary stays short, so the oldest lines fall off the top.
      const worklog = [...(tasks[index].worklog || []), record].slice(-WORKLOG_MAX);
      const next = { ...tasks[index], worklog };
      tasks[index] = next;
      await persist(tasks);
      await notify();
      return { ok: true, task: next, entry: record };
    },
    /**
     * Remembers the Agent session of a task, so that the next run continues the
     * same conversation.
     *
     * @param {string} id
     * @param {string} sessionId
     * @returns {Promise<void>}
     */
    async setAgentSession(id, sessionId) {
      const tasks = await load();
      const index = tasks.findIndex((item) => item.id === id);
      if (index === -1) return;
      const value = String(sessionId || '').slice(0, AGENT_SESSION_MAX);
      if (tasks[index].agentSession === value) return;
      tasks[index] = { ...tasks[index], agentSession: value };
      await persist(tasks);
    },
    /**
     * @returns {Promise<{ ok: true, tasks: Task[] } | { ok: false, error: string, message: string }>}
     */
    async undo() {
      await loadHistory();
      const previous = history.pop();
      if (!previous) {
        return { ok: false, error: 'nothing_to_undo', message: 'There is nothing to undo.' };
      }
      cache = previous;
      await persist(previous);
      await persistHistory();
      await notify();
      return { ok: true, tasks: [...previous] };
    },
    /**
     * Registers a listener that is called after every change.
     *
     * @param {(tasks: Task[]) => void} listener
     * @returns {() => void}
     */
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Runs the Agent on a task and writes what it did into the worklog of that
 * task, so the board shows the work while it happens.
 *
 * @param {MiniAppContext} context
 * @param {ReturnType<typeof createStore>} store
 * @param {(event: string, data: unknown) => void} broadcast
 */
function createAgentRunner(context, store, broadcast) {
  /** @type {Map<string, { controller: AbortController, sessionId: string }>} */
  const running = new Map();
  /** @type {Map<string, { sessionId: string, requestId: string, taskId: string }>} */
  const approvals = new Map();

  const client = context.agent;

  /**
   * The instructions for the Agent. The work itself is up to the model; the
   * board only asks for a short diary of what happened.
   *
   * @param {Task} task
   * @returns {string}
   */
  const buildPrompt = (task) => {
    const lines = [
      'You are working on one task from the user\'s Task Board.',
      '',
      `Task: ${task.title}`,
    ];
    if (task.startsNow) {
      lines.push('The user marked this task as "start now": begin right away, even though the deadline is later.');
    }
    if (task.note) lines.push(`Note: ${task.note}`);
    lines.push(`Status: ${task.status} | Priority: ${task.priority}${task.due ? ` | Due: ${task.due}` : ''}`);
    if (task.tags.length) lines.push(`Tags: ${task.tags.join(', ')}`);
    if (task.subtasks.length) {
      lines.push('Checklist:');
      for (const item of task.subtasks) lines.push(`- [${item.done ? 'x' : ' '}] ${item.title}`);
    }
    lines.push(
      '',
      `The task id is: ${task.id}`,
      '',
      'Do the work the task asks for and keep the answer focused.',
      '',
      'While you work:',
      '- after every meaningful step call the MCP tool log_work with the task id and a short line (at most 200 characters) about what you just did;',
      '- if the task is finished, update it with update_task (id and status "done") and write the outcome into log_work as well;',
      '- reply in the language of the task title.',
    );
    return lines.join('\n');
  };

  /**
   * @param {string} taskId
   * @param {any} event
   * @returns {Promise<void>}
   */
  const handleEvent = async (taskId, event) => {
    const type = event && typeof event.type === 'string' ? event.type : '';
    if (type === 'text.delta') {
      // The answer is shown while it is written, and stored once it is final.
      broadcast('agent', { taskId, kind: 'text', text: String(event.text || '') });
      return;
    }
    if (type === 'tool.started') {
      await store.appendLog(taskId, { kind: 'tool', text: String(event.name || '') });
      return;
    }
    if (type === 'permission.requested') {
      const requestId = String(event.requestId || '');
      const sessionId = String(event.sessionId || '');
      if (requestId) approvals.set(requestId, { sessionId, requestId, taskId });
      await store.appendLog(taskId, {
        kind: 'ask',
        text: String(event.toolName || ''),
        requestId,
      });
      broadcast('agent', { taskId, kind: 'ask', requestId });
      return;
    }
    if (type === 'question.requested') {
      await store.appendLog(taskId, { kind: 'ask', text: '' });
    }
  };

  /**
   * @param {string} taskId
   * @param {string} prompt
   * @param {string} sessionId
   * @param {AbortController} controller
   * @returns {Promise<void>}
   */
  const run = async (taskId, prompt, sessionId, controller) => {
    try {
      /** @type {any} */
      const result = await client.run(
        sessionId ? { text: prompt, sessionId } : { text: prompt },
        {
          signal: controller.signal,
          onEvent: (event) => {
            void handleEvent(taskId, event);
          },
        },
      );
      if (result && result.sessionId) await store.setAgentSession(taskId, result.sessionId);
      if (result && result.text) {
        await store.appendLog(taskId, { kind: 'text', text: String(result.text) });
      }
      if (result && result.status === 'error') {
        const message = result.error && result.error.message ? String(result.error.message) : 'The Agent run failed.';
        await store.appendLog(taskId, { kind: 'error', text: message });
      } else if (result && result.status === 'aborted') {
        await store.appendLog(taskId, { kind: 'run', text: 'stop' });
      } else {
        await store.appendLog(taskId, { kind: 'run', text: 'finish' });
      }
    } catch (error) {
      const code = String((error && error.code) || 'unknown');
      const message = String((error && error.message) || error || 'The Agent run failed.');
      // The user stopped the run. The Host throws a cancel error instead of
      // returning a result, so this is not a failure of the task.
      if (code === 'REQUEST_CANCELLED' || code === 'ABORT_ERR' || /cancell?ed/i.test(message)) {
        await store.appendLog(taskId, { kind: 'run', text: 'stop' });
      } else {
        await store.appendLog(taskId, { kind: 'error', text: `${code}: ${message}`.slice(0, WORKLOG_TEXT_MAX) });
      }
    } finally {
      running.delete(taskId);
      // A request that nobody answered any more is not waiting for the user.
      for (const [requestId, entry] of approvals) {
        if (entry.taskId === taskId) approvals.delete(requestId);
      }
      broadcast('agent', { taskId, kind: 'state', running: false });
    }
  };

  return {
    /**
     * Whether the Host offers the Agent API at all.
     *
     * @returns {boolean}
     */
    available() {
      return Boolean(client && typeof client.run === 'function');
    },
    /**
     * Starts the Agent on a task.
     *
     * @param {string} taskId
     * @returns {Promise<{ ok: true } | { ok: false, error: string, message: string }>}
     */
    async start(taskId) {
      if (!this.available()) {
        return { ok: false, error: 'no_agent', message: 'This Host does not offer the Agent API.' };
      }
      if (running.has(taskId)) {
        return { ok: false, error: 'already_running', message: 'The Agent is already working on this task.' };
      }
      const tasks = await store.list();
      const task = tasks.find((item) => item.id === taskId);
      if (!task) {
        return { ok: false, error: 'not_found', message: 'The task was not found.' };
      }
      const controller = new AbortController();
      running.set(taskId, { controller, sessionId: task.agentSession || '' });
      await store.appendLog(taskId, { kind: 'run', text: 'start' });
      broadcast('agent', { taskId, kind: 'state', running: true });
      void run(taskId, buildPrompt(task), task.agentSession || '', controller);
      return { ok: true };
    },
    /**
     * Stops the Agent that works on a task.
     *
     * @param {string} taskId
     * @returns {boolean}
     */
    stop(taskId) {
      const entry = running.get(taskId);
      if (!entry) return false;
      entry.controller.abort();
      return true;
    },
    /**
     * Answers a permission request of the Agent.
     *
     * @param {string} requestId
     * @param {'allow' | 'deny'} decision
     * @returns {Promise<boolean>}
     */
    async approve(requestId, decision) {
      const pending = approvals.get(requestId);
      if (!pending || !client || typeof client.reply !== 'function') return false;
      approvals.delete(requestId);
      await client.reply({
        sessionId: pending.sessionId,
        requestId: pending.requestId,
        decision: decision === 'allow' ? 'allowOnce' : 'deny',
      });
      // The board knows now that the card does not wait for an answer any more.
      if (pending.taskId) broadcast('agent', { taskId: pending.taskId, kind: 'ask-done', requestId });
      return true;
    },
    /**
     * @param {string} taskId
     * @returns {boolean}
     */
    isRunning(taskId) {
      return running.has(taskId);
    },
    /**
     * @returns {string[]}
     */
    runningIds() {
      return [...running.keys()];
    },
    /**
     * The tasks where the Agent waits for the user to answer.
     *
     * @returns {string[]}
     */
    awaitingIds() {
      const ids = new Set();
      for (const entry of approvals.values()) {
        if (entry.taskId) ids.add(entry.taskId);
      }
      return [...ids];
    },
  };
}

/**
 * @param {unknown} value
 * @returns {Task | null}
 */
function normalizeTask(value) {
  if (!value || typeof value !== 'object') return null;
  const raw = /** @type {Record<string, unknown>} */ (value);
  const id = typeof raw.id === 'string' ? raw.id : '';
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!id || !title) return null;
  const status = STATUS_VALUES.includes(String(raw.status)) ? /** @type {TaskStatus} */ (raw.status) : 'todo';
  const priority = PRIORITY_VALUES.includes(String(raw.priority))
    ? /** @type {TaskPriority} */ (raw.priority)
    : 'medium';
  const due = typeof raw.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.due) ? raw.due : '';
  const now = new Date().toISOString();
  /** @type {string[]} */
  const tags = [];
  if (Array.isArray(raw.tags)) {
    for (const item of raw.tags) {
      if (typeof item !== 'string') continue;
      const tag = item.trim();
      if (!tag || tag.length > TAG_MAX) continue;
      if (tags.length >= TAGS_MAX) break;
      if (!tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }
  }
  /** @type {Subtask[]} */
  const subtasks = [];
  if (Array.isArray(raw.subtasks)) {
    for (const item of raw.subtasks) {
      if (!item || typeof item !== 'object') continue;
      const rawItem = /** @type {Record<string, unknown>} */ (item);
      const subTitle = typeof rawItem.title === 'string' ? rawItem.title.trim() : '';
      if (!subTitle) continue;
      if (subtasks.length >= SUBTASKS_MAX) break;
      const subId = typeof rawItem.id === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(rawItem.id) ? rawItem.id : randomUUID();
      subtasks.push({ id: subId, title: subTitle.slice(0, TITLE_MAX), done: Boolean(rawItem.done) });
    }
  }
  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 0;
  const repeat = REPEAT_VALUES.includes(String(raw.repeat)) ? String(raw.repeat) : '';
  /** @type {WorklogEntry[]} */
  const worklog = [];
  if (Array.isArray(raw.worklog)) {
    for (const item of raw.worklog) {
      if (!item || typeof item !== 'object') continue;
      const rawItem = /** @type {Record<string, unknown>} */ (item);
      const text = typeof rawItem.text === 'string' ? rawItem.text.trim() : '';
      if (!text) continue;
      if (worklog.length >= WORKLOG_MAX) break;
      const kind = WORKLOG_KINDS.includes(String(rawItem.kind)) ? /** @type {WorklogKind} */ (rawItem.kind) : 'note';
      const entry = {
        id: typeof rawItem.id === 'string' && rawItem.id ? rawItem.id.slice(0, 64) : randomUUID(),
        at: typeof rawItem.at === 'string' && rawItem.at ? rawItem.at : now,
        kind,
        text: text.slice(0, WORKLOG_TEXT_MAX),
      };
      if (typeof rawItem.requestId === 'string' && rawItem.requestId) entry.requestId = rawItem.requestId.slice(0, 128);
      worklog.push(entry);
    }
  }
  const agentSession =
    typeof raw.agentSession === 'string' && raw.agentSession ? raw.agentSession.slice(0, AGENT_SESSION_MAX) : '';
  return {
    id,
    title: title.slice(0, TITLE_MAX),
    note: typeof raw.note === 'string' ? raw.note.slice(0, NOTE_MAX) : '',
    status,
    priority,
    due,
    tags,
    subtasks,
    pinned: Boolean(raw.pinned),
    archived: Boolean(raw.archived),
    repeat,
    startsNow: Boolean(raw.startsNow ?? raw.starts_now),
    folder: normalizeFolder(raw.folder),
    order,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    worklog,
    agentSession,
  };
}

/** @returns {Task[]} */
function seedTasks() {
  const now = new Date();
  /**
   * @param {number} offset
   * @returns {string}
   */
  const day = (offset) => {
    const date = new Date(now.getTime());
    date.setDate(date.getDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const stamp = now.toISOString();
  /**
   * @type {Array<[string, string, TaskStatus, TaskPriority, string, string[], [string, boolean][]]>}
   */
  const seeds = [
    [
      'Rebalance the difficulty curve in the second act',
      'Raise the breakpoint by 12% and re-run the playtests.',
      'in_progress',
      'high',
      day(1),
      ['design', 'balance'],
      [
        ['Plot the new curve', true],
        ['Playtest build 0.9.3', false],
        ['Tune the second boss', false],
      ],
    ],
    [
      'Fix the transport collisions in the garage',
      'Cars drive through walls at high speed.',
      'todo',
      'high',
      day(-1),
      ['bugs'],
      [['Reproduce at 120 km/h', true], ['Add a collision guard', false]],
    ],
    [
      'Check the saves after a hard crash',
      'The autosave in the middle of a match loses progress.',
      'todo',
      'high',
      day(-2),
      ['bugs', 'save'],
      [],
    ],
    [
      'Run a playtest session with 8 players',
      'Hard mode, blind play, medium difficulty.',
      'todo',
      'medium',
      day(4),
      ['research'],
      [['Recruit players', false], ['Write the survey', false]],
    ],
    [
      'Optimise the FPS in crowded scenes',
      'It drops to 34 FPS on the arena at peak load.',
      'in_progress',
      'medium',
      day(6),
      ['performance'],
      [['Profile the crowd pass', true]],
    ],
    [
      'Update the design document for the difficulty modes',
      'Describe the parameters of the new Expert mode.',
      'todo',
      'medium',
      day(2),
      ['design'],
      [],
    ],
    [
      'Prepare build 0.9.3 for the internal run',
      'Remove the experimental flags and the extra logs.',
      'done',
      'high',
      day(-5),
      ['release'],
      [['Strip the flags', true], ['Tag the build', true]],
    ],
    [
      'Set up GPU timing profiles',
      'Capture the frame time per render stage.',
      'todo',
      'low',
      day(7),
      ['performance'],
      [],
    ],
  ];
  return seeds.map(([title, note, status, priority, due, tags, subtasks], index) => ({
    id: `seed-${index + 1}`,
    title,
    note,
    status,
    priority,
    due,
    tags,
    subtasks: subtasks.map(([subTitle, done], subIndex) => ({
      id: `seed-${index + 1}-${subIndex + 1}`,
      title: subTitle,
      done,
    })),
    pinned: false,
    archived: false,
    repeat: '',
    startsNow: false,
    folder: '',
    order: index + 1,
    createdAt: stamp,
    updatedAt: stamp,
    worklog: [],
    agentSession: '',
  }));
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  });
  response.end(body);
}
