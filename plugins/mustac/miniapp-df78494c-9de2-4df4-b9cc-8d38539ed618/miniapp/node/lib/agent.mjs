import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBackup, diffFolders } from './changes.mjs';

function lines(list) {
  return list.map(function (item) { return '- ' + item; }).join('\n');
}

export function buildPrompt(options) {
  const linesOut = [];
  linesOut.push('You are working on a World of Warcraft addon on this Windows machine.');
  linesOut.push('');
  if (options.mode === 'create') {
    linesOut.push('ADDON TO CREATE');
    linesOut.push('- Folder name: ' + options.folder);
    linesOut.push('- Display title: ' + (options.title || options.folder));
    linesOut.push('- Folder to create: ' + options.addonPath);
    linesOut.push('- Client flavor: ' + options.flavorLabel + ' (interface ' + options.clientInterface + ')');
    linesOut.push('');
    linesOut.push('Create the addon from scratch in that folder. It must include a .toc file with correct metadata');
    linesOut.push('(## Interface, ## Title, ## Version, ## Author and any ## SavedVariables), plus the Lua files that');
    linesOut.push('implement the request. Keep the file list in the .toc correct and ordered.');
  } else {
    linesOut.push('ADDON UNDER WORK');
    linesOut.push('- Folder name: ' + options.folder);
    linesOut.push('- Display title: ' + (options.addon.title || options.folder));
    if (options.addon.version) linesOut.push('- Version: ' + options.addon.version);
    if (options.addon.author) linesOut.push('- Author: ' + options.addon.author);
    linesOut.push('- Client flavor: ' + options.flavorLabel + ' (interface ' + options.clientInterface + ')');
    if (options.addon.interface) linesOut.push('- Interface values this addon declares: ' + options.addon.interface);
    linesOut.push('- Folder: ' + options.addonPath);
  }
  linesOut.push('');
  linesOut.push('USER REQUEST (verbatim, written by the user in the addon studio)');
  linesOut.push('"""');
  linesOut.push(options.note || '(no written description)');
  linesOut.push('"""');
  linesOut.push('');
  if (options.images && options.images.length) {
    linesOut.push('SCREENSHOTS - open and read every image below before you change any code:');
    linesOut.push(lines(options.images));
  } else {
    linesOut.push('SCREENSHOTS: none attached.');
  }
  linesOut.push('');
  linesOut.push('FILES YOU MAY MODIFY (hard scope)');
  linesOut.push(lines(options.scopePaths));
  linesOut.push('These are the only paths you may create, edit, rename or delete. Do not touch any other file:');
  linesOut.push('not the game client, not other addons, not your own workspace. If the fix truly requires a');
  linesOut.push('different addon, stop and report that instead of changing it.');
  linesOut.push('');
  linesOut.push('WORKING RULES');
  linesOut.push('1. Read the .toc and the Lua files that matter before editing anything.');
  linesOut.push('2. Use only the WoW API available in interface ' + options.clientInterface + '. Do not use');
  linesOut.push('   retail-only or Classic-Era-only APIs, and do not use the old vanilla API names.');
  linesOut.push('3. Keep the existing style, variable names, SavedVariables keys and file layout of the addon.');
  linesOut.push('4. Make the smallest change that solves the request. Do not refactor unrelated code.');
  linesOut.push('5. Never add external libraries, never download anything, never call network APIs.');
  linesOut.push('6. SavedVariables must stay backward compatible: any new key needs a default value.');
  linesOut.push('7. If you add a new Lua file, add it to the .toc file list in the right place.');
  linesOut.push('8. When you are done, reply with:');
  linesOut.push('   a) one short paragraph of what you changed and why,');
  linesOut.push('   b) a bullet list of every file you changed with one line each,');
  linesOut.push('   c) what you deliberately left alone and what the user should test in game.');
  return linesOut.join('\n');
}

export class AgentRunner {
  constructor(context, store, paths) {
    this.context = context;
    this.store = store;
    this.paths = paths;
    this.jobs = new Map();
  }

  record(id) {
    return this.store.state.requests.find(function (item) { return item.id === id; }) || null;
  }

  job(id) {
    return this.jobs.get(id) || null;
  }

  emit(job, payload) {
    const line = JSON.stringify(payload);
    for (const response of job.subscribers) {
      try {
        response.write('data: ' + line + '\n\n');
      } catch (error) {
        // a closed client is removed by its own close handler
      }
    }
  }

  subscribe(job, response) {
    job.subscribers.add(response);
    const snapshot = {
      type: 'snapshot',
      record: publicRecord(job.record),
      events: job.events,
    };
    try {
      response.write('data: ' + JSON.stringify(snapshot) + '\n\n');
    } catch (error) {
      // ignore
    }
  }

  unsubscribe(job, response) {
    job.subscribers.delete(response);
  }

  async start(record) {
    const job = {
      id: record.id,
      record: record,
      controller: new AbortController(),
      subscribers: new Set(),
      events: [],
      seq: 0,
      waiters: new Map(),
      pendingAnswers: new Map(),
      timers: new Set(),
    };
    this.jobs.set(record.id, job);
    const self = this;
    this.runJob(job).catch(function (error) {
      record.status = 'error';
      record.error = String(error && error.message ? error.message : error);
      record.finishedAt = Date.now();
      self.store.save();
      self.emit(job, { type: 'done', record: publicRecord(record), error: record.error });
    });
    return job;
  }

  pushEvent(job, event) {
    job.seq += 1;
    const stamped = Object.assign({}, event, { seq: job.seq });
    job.events.push(stamped);
    if (job.events.length > 400) job.events.shift();
    this.emit(job, { type: 'agent', event: stamped });
  }

  async runJob(job) {
    const context = this.context;
    const record = job.record;
    const self = this;
    record.status = 'running';
    record.startedAt = Date.now();
    await this.store.save();
    this.emit(job, { type: 'status', status: 'running', message: 'Agent is working' });

    if (record.mode === 'modify') {
      try {
        const backupRoot = join(this.paths.backupsDir, record.id);
        const backup = await createBackup(record.addonPath, backupRoot);
        record.backupDir = backupRoot;
        record.backupManifest = backup.manifest;
        record.backupSkipped = backup.skipped;
        await this.store.save();
        this.emit(job, { type: 'status', status: 'running', message: 'Backup saved (' + backup.manifest.length + ' files)' });
      } catch (error) {
        record.status = 'error';
        record.error = 'backup_failed: ' + String(error && error.message ? error.message : error);
        record.finishedAt = Date.now();
        await this.store.save();
        this.emit(job, { type: 'done', record: publicRecord(record), error: record.error });
        return;
      }
    }

    const onEvent = function (event) {
      self.pushEvent(job, event);
      if (event.type === 'permission.requested') {
        record.pendingPermission = {
          requestId: event.requestId,
          toolName: event.toolName,
          reason: event.reason,
          toolInput: event.toolInput || '',
          sessionId: event.sessionId,
        };
        self.emit(job, { type: 'permission', permission: record.pendingPermission });
      }
      if (event.type === 'question.requested') {
        record.pendingQuestion = {
          requestId: event.requestId,
          mode: event.mode,
          request: event.request,
        };
        self.emit(job, { type: 'question', question: record.pendingQuestion });
      }
    };

    let result = null;
    let lastError = null;
    try {
      const sessionId = record.sessionId;
      const input = sessionId
        ? { text: record.prompt, sessionId: sessionId, whenBusy: 'queue' }
        : { text: record.prompt };
      result = await context.agent.run(input, { onEvent: onEvent, signal: job.controller.signal });
    } catch (error) {
      lastError = error;
      const code = error && error.code;
      if (code === 'BUSY' && record.sessionId) {
        record.sessionId = '';
        try {
          result = await context.agent.run({ text: record.prompt }, { onEvent: onEvent, signal: job.controller.signal });
          lastError = null;
        } catch (retryError) {
          lastError = retryError;
        }
      }
    }

    if (!result && lastError) {
      record.status = 'error';
      record.error = (lastError.code ? lastError.code + ': ' : '') + String(lastError.message || lastError);
      record.finishedAt = Date.now();
      await this.store.save();
      this.emit(job, { type: 'done', record: publicRecord(record), error: record.error });
      return;
    }

    while (result.pendingQuestion) {
      const question = result.pendingQuestion;
      record.pendingQuestion = { requestId: question.requestId, mode: question.mode, request: question.request };
      this.emit(job, { type: 'question', question: record.pendingQuestion });
      const answers = await this.waitForAnswers(job, question.requestId);
      try {
        result = await context.agent.answer(
          { sessionId: result.sessionId, requestId: question.requestId, answers: answers },
          { onEvent: onEvent, signal: job.controller.signal },
        );
      } catch (error) {
        lastError = error;
        result = null;
        break;
      }
    }

    if (!result) {
      record.status = 'error';
      record.error = (lastError && lastError.code ? lastError.code + ': ' : '') + String((lastError && lastError.message) || 'unknown error');
      record.finishedAt = Date.now();
      await this.store.save();
      this.emit(job, { type: 'done', record: publicRecord(record), error: record.error });
      return;
    }

    record.status = result.status;
    record.resultText = result.text || '';
    record.finishedAt = Date.now();
    record.pendingPermission = null;
    record.pendingQuestion = null;
    if (result.sessionId) {
      record.sessionId = result.sessionId;
      this.store.state.sessions[record.addonKey] = result.sessionId;
    }
    if (result.error) {
      record.error = (result.error.code ? result.error.code + ': ' : '') + String(result.error.message || '');
    }
    try {
      const changes = await diffFolders(record.backupDir || '', record.addonPath, record.backupManifest || []);
      record.changes = changes;
      record.changedCount = changes.length;
    } catch (error) {
      record.changes = [];
      record.changedCount = 0;
    }
    await this.store.save();
    this.emit(job, { type: 'done', record: publicRecord(record) });
  }

  waitForAnswers(job, requestId) {
    const self = this;
    if (job.pendingAnswers.has(requestId)) {
      const value = job.pendingAnswers.get(requestId);
      job.pendingAnswers.delete(requestId);
      return Promise.resolve(value);
    }
    return new Promise(function (resolve) {
      job.waiters.set(requestId, resolve);
      const timer = setTimeout(function () {
        job.timers.delete(timer);
        job.waiters.delete(requestId);
        resolve([]);
      }, 600000);
      job.timers.add(timer);
      self.store.save();
    });
  }

  async answer(job, requestId, answers) {
    const waiter = job.waiters.get(requestId);
    if (waiter) {
      job.waiters.delete(requestId);
      for (const timer of job.timers) clearTimeout(timer);
      job.timers.clear();
      waiter(answers);
      return { ok: true };
    }
    job.pendingAnswers.set(requestId, answers);
    return { ok: true, queued: true };
  }

  async reply(job, body) {
    const event = job.record.pendingPermission;
    const sessionId = body.sessionId || (event ? event.sessionId : job.record.sessionId);
    await this.context.agent.reply({
      sessionId: sessionId,
      requestId: body.requestId,
      decision: body.decision,
    });
    job.record.pendingPermission = null;
    this.emit(job, { type: 'permission_resolved', requestId: body.requestId, decision: body.decision });
    return { ok: true };
  }

  cancel(job) {
    job.controller.abort();
    return { ok: true };
  }

  dispose() {
    for (const job of this.jobs.values()) {
      job.controller.abort();
      for (const timer of job.timers) clearTimeout(timer);
      job.timers.clear();
      for (const response of job.subscribers) {
        try {
          response.end();
        } catch (error) {
          // ignore
        }
      }
      job.subscribers.clear();
    }
    this.jobs.clear();
  }
}

export function publicRecord(record) {
  return {
    id: record.id,
    addonKey: record.addonKey,
    folder: record.folder,
    title: record.title,
    mode: record.mode,
    note: record.note,
    status: record.status,
    error: record.error || '',
    resultText: record.resultText || '',
    createdAt: record.createdAt,
    startedAt: record.startedAt || 0,
    finishedAt: record.finishedAt || 0,
    sessionId: record.sessionId || '',
    images: record.images || [],
    scope: record.scope || [],
    changes: record.changes || [],
    changedCount: record.changedCount || 0,
    restoredAt: record.restoredAt || 0,
    pendingPermission: record.pendingPermission || null,
    pendingQuestion: record.pendingQuestion || null,
    backupFiles: record.backupManifest ? record.backupManifest.length : 0,
  };
}
