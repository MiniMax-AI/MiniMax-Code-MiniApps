// @ts-check

/**
 * WEcoS AtoA Board - Node runtime entry.
 *
 * Reads the WEcoS Agents_Center estate (shared blackboard, agent registry, task
 * queues) from the local filesystem and exposes narrow business routes to the Client.
 *
 * Every mutation goes through one domain service:
 *   POST /api/insights -> validate -> sanctioned blackboard.post_insight()
 *   (file-locked, atomic, content-hash deduped) -> durable journal under dataDir
 *   -> broadcast to open pages.
 *
 * @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext
 * @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle
 */

import { readFile, readdir, appendFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, dirname, resolve } from 'node:path';
import { execFile } from 'node:child_process';

const MAX_BODY_BYTES = 64 * 1024;
const JSON_MARKER = '@@WECOS_ATOA_JSON@@';
const PYTHON_SNIPPET = [
  'import json, os, sys',
  'sys.path.insert(0, os.environ["WECOS_ATOA_SCRIPTS"])',
  'import blackboard',
  'entry = blackboard.post_insight(',
  '    os.environ["WECOS_ATOA_AUTHOR"],',
  '    os.environ["WECOS_ATOA_TOPIC"],',
  '    os.environ["WECOS_ATOA_FINDING"],',
  ')',
  'sys.stdout.write("\\n' + JSON_MARKER + '" + json.dumps(entry, ensure_ascii=False))',
].join('\n');

const PYTHON_CANDIDATES = [
  { cmd: 'python', args: [] },
  { cmd: 'python3', args: [] },
  { cmd: 'py', args: ['-3'] },
];

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const journalPath = join(context.dataDir, 'board-journal.jsonl');
  /** @type {Set<import('node:http').ServerResponse>} */
  const sseClients = new Set();
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const children = new Set();

  // Resolved lazily on the first request: start() only installs routes.
  /** @type {Promise<{ agentsCenter: string, scriptsDir: string }> | null} */
  let rootsPromise = null;
  /** @type {Promise<{ cmd: string, args: string[] }> | null} */
  let pythonPromise = null;

  const resolveRoots = () => {
    if (!rootsPromise) {
      rootsPromise = (async () => {
        /** @type {string[]} */
        const candidates = [];

        // 1. Explicit operator override.
        const override = process.env.WECOS_ATOA_AGENTS_CENTER;
        if (override) candidates.push(resolve(override));

        // 2. The estate path recorded with the package.
        try {
          const config = JSON.parse(await readFile(join(context.pluginRoot, 'miniapp', 'estate.config.json'), 'utf8'));
          if (config && typeof config.agentsCenter === 'string' && config.agentsCenter.trim()) {
            candidates.push(resolve(config.agentsCenter));
          }
        } catch {
          // No bundled configuration; the other strategies still apply.
        }

        // 3. Walk up from the package root (a workspace checkout).
        let dir = context.pluginRoot;
        for (let depth = 0; depth < 8; depth += 1) {
          candidates.push(join(dir, '02_agents', 'Agents_Center'));
          const parent = dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }

        // 4. Walk up from the working directory.
        let cwd = process.cwd();
        for (let depth = 0; depth < 8; depth += 1) {
          candidates.push(join(cwd, '02_agents', 'Agents_Center'));
          const parent = dirname(cwd);
          if (parent === cwd) break;
          cwd = parent;
        }

        // 5. Bounded scan of the usual development roots.
        for (const base of ['C:\\Dev', 'D:\\Dev', 'C:\\Work', 'D:\\Work', 'C:\\Projects', 'D:\\Projects']) {
          try {
            const entries = await readdir(base, { withFileTypes: true });
            for (const entry of entries) {
              if (!entry.isDirectory()) continue;
              candidates.push(join(base, entry.name, '02_agents', 'Agents_Center'));
            }
          } catch {
            // The base does not exist on this machine.
          }
        }

        for (const candidate of candidates) {
          try {
            await readFile(join(candidate, 'blackboard.json'), 'utf8');
            return { agentsCenter: candidate, scriptsDir: join(candidate, 'scripts') };
          } catch {
            // Try the next candidate.
          }
        }
        throw new Error(
          'Agents_Center not found. Set WECOS_ATOA_AGENTS_CENTER to its path or edit miniapp/estate.config.json.',
        );
      })();
    }
    return rootsPromise;
  };

  const resolvePython = () => {
    if (!pythonPromise) {
      pythonPromise = (async () => {
        for (const candidate of PYTHON_CANDIDATES) {
          const found = await new Promise((done) => {
            execFile(
              candidate.cmd,
              [...candidate.args, '--version'],
              { windowsHide: true, timeout: 15000 },
              (error) => done(!error),
            );
          });
          if (found) return candidate;
        }
        throw new Error('No python interpreter found on PATH.');
      })();
    }
    return pythonPromise;
  };

  /**
   * Read a JSON file, tolerating a UTF-8 byte-order mark.
   * Some task files in the estate are written with a BOM, which JSON.parse rejects.
   * @param {string} file @returns {Promise<any>}
   */
  const readJson = async (file) => {
    const text = await readFile(file, 'utf8');
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  };

  /** @param {string} dir */
  const listTaskFiles = async (dir) => {
    try {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
        .map((entry) => join(entry.parentPath || entry.path || dir, entry.name));
    } catch {
      return [];
    }
  };

  const normalizeTask = (raw, file) => {
    const problem = typeof raw.problem === 'string' ? raw.problem : '';
    const title = typeof raw.title === 'string' && raw.title ? raw.title : problem;
    return {
      id: typeof raw.task_id === 'string' ? raw.task_id : null,
      title: title ? title.slice(0, 4000) : '(untitled task)',
      type: typeof raw.type === 'string' ? raw.type : null,
      source: typeof raw.source === 'string' ? raw.source : null,
      status: typeof raw.status === 'string' ? raw.status : null,
      priority: typeof raw.priority === 'string' ? raw.priority : null,
      risk: typeof raw.risk === 'string' ? raw.risk : null,
      reversible: raw.reversible === true || raw.reversible === false ? raw.reversible : null,
      createdAt: typeof raw.created_at === 'string' ? raw.created_at : null,
      completedAt: typeof raw.completed_at === 'string' ? raw.completed_at : null,
      file: file.split(/[\\/]/).pop() || null,
    };
  };

  const readLane = async (dir, label) => {
    const files = await listTaskFiles(dir);
    const tasks = [];
    for (const file of files) {
      try {
        tasks.push(normalizeTask(await readJson(file), file));
      } catch {
        // A torn or non-JSON task file is reported as absent rather than fatal.
      }
    }
    tasks.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { label, tasks };
  };

  const buildState = async () => {
    const { agentsCenter } = await resolveRoots();
    const blackboard = await readJson(join(agentsCenter, 'blackboard.json'));
    const registry = await readJson(join(agentsCenter, 'registry', 'agents_registry.json'));
    const rawAgents = registry && registry.agents ? registry.agents : {};

    const agents = Object.entries(rawAgents).map(([id, value]) => {
      const entry = /** @type {any} */ (value) || {};
      return {
        id,
        name: typeof entry.name === 'string' ? entry.name : id,
        provider: typeof entry.provider === 'string' ? entry.provider : null,
        interface: typeof entry.interface === 'string' ? entry.interface : null,
        status: typeof entry.status === 'string' ? entry.status : 'UNKNOWN',
        tier: typeof entry.tier === 'string' ? entry.tier : null,
        egressPolicy: typeof entry.egress_policy === 'string' ? entry.egress_policy : null,
        strengths: Array.isArray(entry.strengths) ? entry.strengths.slice(0, 8) : [],
        bestFor: Array.isArray(entry.best_for) ? entry.best_for.slice(0, 8) : [],
      };
    });
    agents.sort((a, b) => a.id.localeCompare(b.id));
    const onlineAgents = agents.filter((agent) => agent.status === 'ONLINE');

    const rawInsights = Array.isArray(blackboard.insights) ? blackboard.insights : [];
    const insights = rawInsights.map((entry) => {
      const item = /** @type {any} */ (entry) || {};
      return {
        id: typeof item.id === 'string' ? item.id : null,
        author: typeof item.author === 'string' ? item.author : 'unknown',
        topic: typeof item.topic === 'string' ? item.topic : '(untitled)',
        finding: typeof item.finding === 'string' ? item.finding : '',
        timestamp: typeof item.timestamp === 'string' ? item.timestamp : null,
      };
    });
    insights.reverse();

    // Insight ids must stay dense 1..N; report the first gaps instead of hiding them.
    const gaps = [];
    rawInsights.forEach((entry, index) => {
      const id = String((/** @type {any} */ (entry) || {}).id || '');
      const numeric = Number(id.replace(/[^0-9]/g, ''));
      if (!Number.isFinite(numeric) || numeric !== index + 1) {
        if (gaps.length < 20) gaps.push({ position: index + 1, id: id || '(missing)' });
      }
    });

    const topology = blackboard && blackboard.active_topology ? blackboard.active_topology : {};
    const declaredActive = Number(topology.active_agents_count);
    const measuredOnline = onlineAgents.length;

    const lanes = await Promise.all([
      readLane(join(agentsCenter, 'tasks', 'inbox'), 'inbox'),
      readLane(join(agentsCenter, 'tasks', 'completed'), 'completed'),
      readLane(join(agentsCenter, 'tasks', 'archive'), 'archive'),
    ]);

    const locks = blackboard && blackboard.task_locks && typeof blackboard.task_locks === 'object'
      ? Object.entries(blackboard.task_locks).map(([key, value]) => ({
          key,
          detail: typeof value === 'object' && value ? JSON.stringify(value).slice(0, 400) : String(value).slice(0, 400),
        }))
      : [];

    return {
      generatedAt: new Date().toISOString(),
      source: {
        agentsCenter,
        blackboard: '02_agents/Agents_Center/blackboard.json',
        registry: '02_agents/Agents_Center/registry/agents_registry.json',
      },
      topology: {
        systemStatus: typeof topology.system_status === 'string' ? topology.system_status : 'UNKNOWN',
        activeBranch: typeof topology.active_branch === 'string' ? topology.active_branch : null,
        currentActiveTask: typeof topology.current_active_task === 'string' ? topology.current_active_task : null,
        orchestrator: typeof topology.orchestrator === 'string' ? topology.orchestrator : null,
        synthesisArbiter: typeof topology.synthesis_arbiter === 'string' ? topology.synthesis_arbiter : null,
        lastUpdated: typeof blackboard.last_updated === 'string' ? blackboard.last_updated : null,
        declaredActiveAgents: Number.isFinite(declaredActive) ? declaredActive : null,
      },
      agents: {
        total: agents.length,
        online: measuredOnline,
        offline: agents.filter((agent) => agent.status === 'OFFLINE').length,
        items: agents,
      },
      insights: {
        total: rawInsights.length,
        items: insights,
      },
      tasks: {
        lanes,
        locks,
      },
      invariants: {
        activeAgentsCount: {
          declared: Number.isFinite(declaredActive) ? declaredActive : null,
          measured: measuredOnline,
          status: Number.isFinite(declaredActive) && declaredActive === measuredOnline ? 'MATCH' : 'MISMATCH',
        },
        insightIdDensity: {
          status: gaps.length === 0 ? 'DENSE' : 'GAPS',
          gaps,
        },
      },
    };
  };

  /** Broadcast a committed change to every open page. */
  const broadcast = (state) => {
    const payload = 'event: state\ndata: ' + JSON.stringify(state) + '\n\n';
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  /**
   * Post one insight through the sanctioned blackboard module.
   * @param {{author: string, topic: string, finding: string}} input
   * @param {{ agentsCenter: string, scriptsDir: string }} roots
   */
  const postInsight = async (input, roots) => {
    const python = await resolvePython();
    const args = [...python.args, '-c', PYTHON_SNIPPET];
    const result = await new Promise((resolveOne, rejectOne) => {
      const child = execFile(
        python.cmd,
        args,
        {
          windowsHide: true,
          timeout: 30000,
          cwd: roots.scriptsDir,
          env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
            WECOS_ATOA_SCRIPTS: roots.scriptsDir,
            WECOS_ATOA_AUTHOR: input.author,
            WECOS_ATOA_TOPIC: input.topic,
            WECOS_ATOA_FINDING: input.finding,
          },
        },
        (error, stdout, stderr) => {
          children.delete(child);
          if (error) {
            rejectOne(new Error(String(error.message || 'python failed').slice(0, 300)));
            return;
          }
          const text = String(stdout || '');
          const marker = text.indexOf(JSON_MARKER);
          if (marker === -1) {
            rejectOne(new Error('blackboard did not return an insight: ' + String(stderr || '').slice(0, 200)));
            return;
          }
          try {
            resolveOne({
              entry: JSON.parse(text.slice(marker + JSON_MARKER.length).trim()),
              deduplicated: text.includes('DEDUP'),
            });
          } catch {
            rejectOne(new Error('blackboard returned an unreadable insight payload'));
          }
        },
      );
      children.add(child);
    });
    return result;
  };

  const journalEntry = async (record) => {
    try {
      await mkdir(dirname(journalPath), { recursive: true });
      await appendFile(journalPath, JSON.stringify(record) + '\n', 'utf8');
    } catch {
      // The board still works without its journal; the blackboard write already committed.
    }
  };

  /** @param {import('node:http').IncomingMessage} request */
  const readBody = (request) => new Promise((resolveOne, rejectOne) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejectOne(new Error('payload too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolveOne(Buffer.concat(chunks).toString('utf8')));
    request.on('error', rejectOne);
  });

  const sendJson = (response, status, payload) => {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(body);
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://miniapp.local');
    const route = url.pathname;

    if (request.method === 'GET' && route === '/api/state') {
      buildState()
        .then((state) => sendJson(response, 200, state))
        .catch((error) => sendJson(response, 500, {
          error: 'state_unavailable',
          message: String(error.message || error).slice(0, 300),
        }));
      return;
    }

    if (request.method === 'GET' && route === '/api/stream') {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      response.write('retry: 3000\n\n');
      sseClients.add(response);
      request.on('close', () => sseClients.delete(response));
      response.on('close', () => sseClients.delete(response));
      return;
    }

    if (request.method === 'POST' && route === '/api/insights') {
      readBody(request)
        .then(async (raw) => {
          let input;
          try {
            input = JSON.parse(raw || '{}');
          } catch {
            sendJson(response, 400, { error: 'invalid_json', message: 'Request body must be JSON.' });
            return;
          }
          const author = typeof input.author === 'string' ? input.author.trim() : '';
          const topic = typeof input.topic === 'string' ? input.topic.trim() : '';
          const finding = typeof input.finding === 'string' ? input.finding.trim() : '';
          const problems = [];
          if (author.length < 2 || author.length > 64) problems.push('author must be 2-64 characters');
          if (topic.length < 3 || topic.length > 160) problems.push('topic must be 3-160 characters');
          if (finding.length < 10 || finding.length > 4000) problems.push('finding must be 10-4000 characters');
          if (problems.length > 0) {
            sendJson(response, 400, { error: 'invalid_input', problems });
            return;
          }
          const roots = await resolveRoots();
          const posted = await postInsight({ author, topic, finding }, roots);
          await journalEntry({
            at: new Date().toISOString(),
            insightId: posted.entry && posted.entry.id ? posted.entry.id : null,
            author,
            topic,
            finding,
            deduplicated: posted.deduplicated,
          });
          const state = await buildState();
          broadcast(state);
          sendJson(response, 201, {
            insight: posted.entry,
            deduplicated: posted.deduplicated,
            state,
          });
        })
        .catch((error) => sendJson(response, 500, {
          error: 'post_failed',
          message: String(error.message || error).slice(0, 300),
        }));
      return;
    }

    if (request.method === 'GET' && (route === '/dashboard' || route === '/')) {
      readFile(join(context.pluginRoot, 'miniapp', 'client', 'index.html'), 'utf8')
        .then((html) => {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          response.end(html);
        })
        .catch(() => {
          response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('client payload unavailable');
        });
      return;
    }

    if (request.method === 'GET' && route === '/logo.png') {
      readFile(join(context.pluginRoot, 'miniapp', 'client', 'logo.png'))
        .then((body) => {
          response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
          response.end(body);
        })
        .catch(() => {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('not found');
        });
      return;
    }

    if (request.method === 'GET' && (route === '/app.js' || route === '/styles.css')) {
      const file = join(context.pluginRoot, 'miniapp', 'client', route === '/app.js' ? 'app.js' : 'styles.css');
      const type = route === '/app.js' ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8';
      readFile(file, 'utf8')
        .then((body) => {
          response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
          response.end(body);
        })
        .catch(() => {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('not found');
        });
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('wecos.atoa.board.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const client of sseClients) {
      try { client.end(); } catch { /* already gone */ }
    }
    sseClients.clear();
    for (const child of children) {
      try { child.kill(); } catch { /* already exited */ }
    }
    children.clear();
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
