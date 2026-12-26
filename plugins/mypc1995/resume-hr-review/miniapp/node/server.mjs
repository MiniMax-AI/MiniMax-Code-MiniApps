// Mini App Node entry: HTTP routes for the resume review workbench.
// Domain logic lives in ./lib/*; this file only wires routes to the domain service.

import { randomUUID } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, extname, join, resolve, sep } from 'node:path';
import { extractText } from './lib/extract.mjs';
import { runChecks } from './lib/checks.mjs';
import { buildPrompt, normalizeAnalysis, parseModelJson, recomputeScore, RUBRIC, REPORT_SECTIONS } from './lib/analysis.mjs';
import { createStore } from './lib/store.mjs';

// Optional local folder the user can pick files from instead of uploading them.
// Point MINIAPP_RESUME_LIBRARY at a folder of resumes; empty disables the folder list.
const LIBRARY_ROOT = process.env.MINIAPP_RESUME_LIBRARY ?? '';
const ALLOWED_EXT = new Set(['.pdf', '.docx', '.txt', '.md', '.markdown', '.html', '.htm', '.csv', '.json']);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const ROLES = new Set(['resume', 'notes', 'style']);

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

function readBody(request, limit = MAX_UPLOAD_BYTES) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        rejectPromise(new Error('文件超过 20MB 上限'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolvePromise(Buffer.concat(chunks)));
    request.on('error', rejectPromise);
  });
}

function parseMultipart(buffer, contentType) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? '');
  if (!boundaryMatch) return null;
  const boundary = `--${boundaryMatch[1] ?? boundaryMatch[2]}`.trim();
  const parts = [];
  let cursor = buffer.indexOf(boundary);
  if (cursor === -1) return parts;
  cursor += boundary.length;
  for (;;) {
    if (buffer.slice(cursor, cursor + 2).toString() === '--') break;
    if (buffer.slice(cursor, cursor + 2).toString() === '\r\n') cursor += 2;
    const headerEnd = buffer.indexOf('\r\n\r\n', cursor);
    if (headerEnd === -1) break;
    const headerText = buffer.slice(cursor, headerEnd).toString('utf8');
    const bodyStart = headerEnd + 4;
    const nextBoundary = buffer.indexOf(boundary, bodyStart);
    if (nextBoundary === -1) break;
    let bodyEnd = nextBoundary;
    if (buffer.slice(bodyEnd - 2, bodyEnd).toString() === '\r\n') bodyEnd -= 2;
    const headers = {};
    for (const line of headerText.split('\r\n')) {
      const index = line.indexOf(':');
      if (index === -1) continue;
      headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
    }
    const disposition = headers['content-disposition'] ?? '';
    const nameMatch = /name="([^"]*)"/i.exec(disposition);
    const filenameMatch = /filename="([^"]*)"/i.exec(disposition);
    parts.push({
      name: nameMatch ? nameMatch[1] : '',
      filename: filenameMatch ? filenameMatch[1] : '',
      contentType: headers['content-type'] ?? '',
      data: buffer.slice(bodyStart, bodyEnd),
    });
    cursor = nextBoundary + boundary.length;
  }
  return parts;
}

function publicDocument(document) {
  if (!document) return null;
  return {
    id: document.id,
    name: document.name,
    role: document.role,
    kind: document.kind,
    status: document.status,
    bytes: document.bytes,
    chars: document.chars,
    pages: document.pages,
    warnings: document.warnings,
    origin: document.origin,
    createdAt: document.createdAt,
    text: document.text,
  };
}

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const store = createStore(context.dataDir);
  const jobs = new Map();

  const libraryRoot = LIBRARY_ROOT ? resolve(LIBRARY_ROOT) : null;
  const libraryExists = libraryRoot
    ? await stat(libraryRoot).then(
        (info) => info.isDirectory(),
        () => false,
      )
    : false;

  async function listLibrary() {
    if (!libraryRoot || !libraryExists) return [];
    try {
      const names = await readdir(libraryRoot);
      const items = [];
      for (const name of names) {
        if (name.startsWith('.') || !ALLOWED_EXT.has(extname(name).toLowerCase())) continue;
        const info = await stat(join(libraryRoot, name)).catch(() => null);
        if (!info || !info.isFile()) continue;
        items.push({ name, size: info.size, modifiedAt: info.mtime.toISOString() });
      }
      return items.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    } catch {
      return [];
    }
  }

  function resolveLibraryFile(name) {
    if (!libraryRoot) return null;
    if (!name || name.includes('/') || name.includes('\\')) return null;
    const target = resolve(join(libraryRoot, name));
    if (!target.startsWith(libraryRoot + sep)) return null;
    if (!ALLOWED_EXT.has(extname(target).toLowerCase())) return null;
    return target;
  }

  async function storeDocument({ name, buffer, role, origin }) {
    const extraction = extractText({ name, buffer });
    const document = {
      id: randomUUID(),
      name,
      role,
      origin,
      kind: extraction.kind,
      status: extraction.status,
      bytes: buffer.length,
      chars: extraction.text.length,
      pages: extraction.pages,
      warnings: extraction.warnings,
      text: extraction.text,
      createdAt: new Date().toISOString(),
    };
    await store.saveDocument(document);
    return document;
  }

  async function runAnalysis({ resumeId, notesId, styleId, jobTitle, jobDescription }, signal, job) {
    const resume = resumeId ? await store.getDocument(resumeId) : null;
    const notes = notesId ? await store.getDocument(notesId) : null;
    const style = styleId ? await store.getDocument(styleId) : null;
    if (!resume) throw new Error('缺少简历文件');

    const documents = [
      { name: resume.name, role: 'resume', status: resume.status, chars: resume.chars, warnings: resume.warnings },
      ...(notes ? [{ name: notes.name, role: 'notes', status: notes.status, chars: notes.chars, warnings: notes.warnings }] : []),
      ...(style ? [{ name: style.name, role: 'style', status: style.status, chars: style.chars, warnings: style.warnings }] : []),
    ];

    const checks = runChecks({
      documents,
      resumeText: resume.text,
      notesText: notes?.text ?? '',
    });

    const prompt = buildPrompt({
      resumeText: resume.text,
      notesText: notes?.text ?? '',
      styleText: style?.text ?? '',
      jobTitle,
      jobDescription,
      checks,
    });

    const onEvent = (event) => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'permission.requested') {
        job.pendingPermission = {
          sessionId: event.sessionId,
          requestId: event.requestId,
          toolName: event.toolName,
          reason: event.reason,
          toolInput: event.toolInput ?? '',
        };
      } else if (event.type === 'question.requested') {
        job.pendingQuestion = {
          sessionId: event.sessionId,
          requestId: event.requestId,
          request: event.request,
        };
      }
    };

    let analysis = null;
    let agentError = null;
    try {
      const result = await context.agent.run({ text: prompt }, { signal, onEvent });
      let finalText = result.text;
      if (result.pendingQuestion) {
        job.pendingQuestion = {
          sessionId: result.sessionId,
          requestId: result.pendingQuestion.requestId,
          request: result.pendingQuestion.request,
        };
        const answerResult = await job.answerPromise;
        finalText = answerResult?.text ?? finalText;
        job.pendingQuestion = null;
      }
      if (result.status === 'finished' && finalText) {
        const parsed = parseModelJson(finalText);
        if (parsed) analysis = normalizeAnalysis(parsed);
        else agentError = '模型返回的内容不是可解析的 JSON，请重试一次';
      } else if (result.status === 'aborted') {
        agentError = '本次评估被取消';
      } else {
        agentError = result.error?.message ?? '模型未返回可用结果';
      }
    } catch (error) {
      agentError = describeAgentError(error);
    }

    const evaluation = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: jobTitle || '技术运维岗',
      jobDescription: jobDescription || '',
      rubric: RUBRIC,
      sources: documents.map((document) => ({
        name: document.name,
        role: document.role,
        status: document.status,
        chars: document.chars ?? 0,
      })),
      checks,
      analysis: analysis ?? {
        verdict: { headline: '无法核对（模型分析未完成）', decision: '无法核对', tone: '' },
        score: {
          total: 0,
          match: 0,
          matchNote: '',
          dimensions: RUBRIC.map((dimension) => ({
            key: dimension.key,
            name: dimension.name,
            weight: dimension.weight,
            score: null,
            basis: '无法核对（模型分析未完成）',
            available: false,
          })),
        },
        highlights: [],
        risks: [],
        improvements: [],
        quickWins: [],
        stopDoing: [],
        roleFit: [],
        interviewFocus: [],
        dataGaps: [],
        notes: agentError ? [agentError] : [],
      },
      agentError,
      edited: false,
    };

    await store.saveEvaluation(evaluation);
    return evaluation;
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    try {
      if (request.method === 'GET' && path === '/dashboard') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(clientEntry);
        return;
      }

      if (request.method === 'GET' && path === '/api/state') {
        const [documents, evaluations] = await Promise.all([store.listDocuments(), store.listEvaluations()]);
        sendJson(response, 200, {
          libraryRoot,
          libraryExists,
          library: await listLibrary(),
          documents: documents.map(publicDocument),
          evaluations: evaluations.map((evaluation) => ({
            id: evaluation.id,
            createdAt: evaluation.createdAt,
            jobTitle: evaluation.jobTitle,
            total: evaluation.analysis?.score?.total ?? null,
            match: evaluation.analysis?.score?.match ?? null,
            headline: evaluation.analysis?.verdict?.headline ?? '',
            sources: evaluation.sources,
          })),
          rubric: RUBRIC,
          sections: REPORT_SECTIONS,
        });
        return;
      }

      if (request.method === 'POST' && path === '/api/upload') {
        const contentType = request.headers['content-type'] ?? '';
        const body = await readBody(request);
        const parts = parseMultipart(body, contentType);
        if (!parts || !parts.length) {
          sendJson(response, 400, { error: '没有收到文件内容' });
          return;
        }
        const rolePart = parts.find((part) => part.name === 'role' && !part.filename);
        const filePart = parts.find((part) => part.filename);
        if (!filePart) {
          sendJson(response, 400, { error: '缺少文件' });
          return;
        }
        const role = rolePart ? rolePart.data.toString('utf8').trim() : 'resume';
        if (!ROLES.has(role)) {
          sendJson(response, 400, { error: '未知的材料角色' });
          return;
        }
        if (!ALLOWED_EXT.has(extname(filePart.filename).toLowerCase())) {
          sendJson(response, 400, { error: '只支持 PDF / DOCX / TXT / MD / HTML 文件' });
          return;
        }
        const document = await storeDocument({
          name: basename(filePart.filename),
          buffer: filePart.data,
          role,
          origin: 'upload',
        });
        sendJson(response, 200, { document: publicDocument(document) });
        return;
      }

      if (request.method === 'POST' && path === '/api/library/read') {
        const payload = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        const target = resolveLibraryFile(payload?.name);
        if (!target) {
          sendJson(response, 400, { error: '该文件不在允许读取的目录内' });
          return;
        }
        const role = ROLES.has(payload?.role) ? payload.role : 'resume';
        const buffer = await readFile(target).catch(() => null);
        if (!buffer) {
          sendJson(response, 404, { error: '文件读取失败，可能已被移动或删除' });
          return;
        }
        const document = await storeDocument({
          name: basename(target),
          buffer,
          role,
          origin: 'library',
        });
        sendJson(response, 200, { document: publicDocument(document) });
        return;
      }

      if (request.method === 'GET' && path.startsWith('/api/documents/')) {
        const id = path.slice('/api/documents/'.length);
        const document = await store.getDocument(id);
        if (!document) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        sendJson(response, 200, { document: publicDocument(document) });
        return;
      }

      if (request.method === 'DELETE' && path.startsWith('/api/documents/')) {
        const id = path.slice('/api/documents/'.length);
        await store.deleteDocument(id);
        sendJson(response, 200, { ok: true });
        return;
      }

      if (request.method === 'POST' && path === '/api/analyze') {
        const payload = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        const jobId = randomUUID();
        let settleAnswer;
        const answerPromise = new Promise((resolvePromise) => {
          settleAnswer = resolvePromise;
        });
        const job = {
          id: jobId,
          status: 'running',
          createdAt: Date.now(),
          pendingPermission: null,
          pendingQuestion: null,
          answerPromise,
          settleAnswer,
        };
        jobs.set(jobId, job);
        const controller = new AbortController();
        const onAbort = () => controller.abort();
        context.signal.addEventListener('abort', onAbort, { once: true });
        void (async () => {
          try {
            const evaluation = await runAnalysis(payload, controller.signal, job);
            job.status = 'done';
            job.evaluationId = evaluation.id;
          } catch (error) {
            job.status = 'error';
            job.error = error instanceof Error ? error.message : String(error);
          } finally {
            job.pendingPermission = null;
            job.pendingQuestion = null;
            context.signal.removeEventListener('abort', onAbort);
          }
        })();
        sendJson(response, 202, { jobId });
        return;
      }

      if (request.method === 'GET' && path.startsWith('/api/jobs/')) {
        const jobId = path.slice('/api/jobs/'.length);
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        sendJson(response, 200, {
          id: job.id,
          status: job.status,
          evaluationId: job.evaluationId ?? null,
          error: job.error ?? null,
          pendingPermission: job.pendingPermission ?? null,
          pendingQuestion: job.pendingQuestion ?? null,
        });
        return;
      }

      if (request.method === 'POST' && /^\/api\/jobs\/[^/]+\/permission$/.test(path)) {
        const jobId = path.split('/')[3];
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        const payload = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        const decision = payload.decision === 'deny' ? 'deny' : 'allowOnce';
        try {
          await context.agent.reply({
            sessionId: payload.sessionId,
            requestId: payload.requestId,
            decision,
          });
          job.pendingPermission = null;
          sendJson(response, 200, { ok: true });
        } catch (error) {
          sendJson(response, 409, { error: error instanceof Error ? error.message : '无法回复该授权请求' });
        }
        return;
      }

      if (request.method === 'POST' && /^\/api\/jobs\/[^/]+\/answer$/.test(path)) {
        const jobId = path.split('/')[3];
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        const payload = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        try {
          const result = await context.agent.answer({
            sessionId: payload.sessionId,
            questionId: payload.questionId,
            answers: Array.isArray(payload.answers) ? payload.answers : [],
          });
          job.settleAnswer?.(result);
          sendJson(response, 200, { ok: true });
        } catch (error) {
          sendJson(response, 409, { error: error instanceof Error ? error.message : '无法提交回答' });
        }
        return;
      }

      if (request.method === 'GET' && path === '/api/evaluations') {
        const evaluations = await store.listEvaluations();
        sendJson(response, 200, {
          evaluations: evaluations.map((evaluation) => ({
            id: evaluation.id,
            createdAt: evaluation.createdAt,
            jobTitle: evaluation.jobTitle,
            total: evaluation.analysis?.score?.total ?? null,
            match: evaluation.analysis?.score?.match ?? null,
            headline: evaluation.analysis?.verdict?.headline ?? '',
            sources: evaluation.sources,
          })),
        });
        return;
      }

      if (request.method === 'GET' && path.startsWith('/api/evaluations/')) {
        const id = path.slice('/api/evaluations/'.length);
        const evaluation = await store.getEvaluation(id);
        if (!evaluation) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        sendJson(response, 200, { evaluation });
        return;
      }

      if (request.method === 'PUT' && path.startsWith('/api/evaluations/')) {
        const id = path.slice('/api/evaluations/'.length);
        const evaluation = await store.getEvaluation(id);
        if (!evaluation) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        const payload = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        const next = {
          ...evaluation,
          ...payload,
          id: evaluation.id,
          createdAt: evaluation.createdAt,
          updatedAt: new Date().toISOString(),
          edited: true,
        };
        if (next.analysis) next.analysis = recomputeScore(next.analysis);
        await store.saveEvaluation(next);
        sendJson(response, 200, { evaluation: next });
        return;
      }

      if (request.method === 'DELETE' && path.startsWith('/api/evaluations/')) {
        const id = path.slice('/api/evaluations/'.length);
        await store.deleteEvaluation(id);
        sendJson(response, 200, { ok: true });
        return;
      }

      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      context.logger.error('miniapp.request.failed', { message: error instanceof Error ? error.message : 'unknown' });
      sendJson(response, 500, { error: error instanceof Error ? error.message : '服务器内部错误' });
    }
  });

  await new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => rejectPromise(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolvePromise();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolvePromise) => {
      server.close(() => resolvePromise());
      server.closeAllConnections?.();
    });
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function describeAgentError(error) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  switch (code) {
    case 'NOT_PERMITTED':
      return '当前 Mini App 没有开启 Agent 运行权限，请在插件详情里允许后重试';
    case 'PERMISSION_DENIED':
      return 'Agent 运行权限被拒绝，可在插件详情里重新允许';
    case 'APPROVAL_REQUIRED':
      return '模型运行权限还没有被允许：请在弹出的授权提示里选「允许一次」或「总是允许」（也可在插件详情的权限开关里打开 Agent 运行），然后重新点一次「开始评估」';
    case 'BUSY':
      return '上一次评估还在进行中，请稍候或刷新后重试';
    case 'AGENT_UNAVAILABLE':
      return '模型当前不可用，请稍后重试';
    default:
      return error instanceof Error ? error.message : '模型调用失败';
  }
}
