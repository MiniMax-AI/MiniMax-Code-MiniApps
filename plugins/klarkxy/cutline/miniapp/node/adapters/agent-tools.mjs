import * as inspect from './inspect.mjs';
import * as preview from './preview.mjs';
import * as audit from './audit.mjs';
import * as review from './review.mjs';
import { editorView } from './editor-view.mjs';

// Keep review data and previews outside the editable document. A call pins the
// currently open project before waiting for the editor or starting media work.
export function agentTools({ context, upstream, handleMessage }) {
  const views = editorView(upstream);
  const lifetime = new AbortController();
  const signal = AbortSignal.any([context.signal, lifetime.signal]);
  const handlers = new Map([inspect, preview, audit, review].map(mod => [mod.tool.name, mod]));
  const { projects, history, resolveMediaSrc, transcripts } = upstream;

  async function execute(handler, args) {
    signal.throwIfAborted();
    if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('Expected an arguments object');
    const projectId = projects.activeId();
    const doc = projects.readRoot();
    const revision = doc.revision ?? 0;
    function assertCurrent() {
      signal.throwIfAborted();
      if (projects.peekActive() !== projectId || (projects.readRoot().revision ?? 0) !== revision) {
        throw new Error('PROJECT_CHANGED: the project or revision changed. Inspect again.');
      }
    }
    function loadVersion(v) {
      if (v == null || v === 'current') return doc;
      if (!/^v?[1-9]\d{0,8}$/i.test(String(v))) throw new Error('Expected a saved version number or current');
      return history.get(projectId, v);
    }
    const resolvePreview = id => preview.resolvePreview(context.dataDir, id, projectId, revision);
    const env = {
      doc, projectId, context, dataDir: context.dataDir, pluginRoot: context.pluginRoot,
      signal, assertCurrent, resolvePreview, loadVersion, mediaFile: resolveMediaSrc,
      transcript: src => transcripts.get(src) || null,
      changes: review.changes, captionTracks: inspect.captionTracks, legacyCaptionTracks: inspect.legacyCaptionTracks, view: null,
    };
    if (handler === inspect && (args.mode === 'state' || args.mode === 'selection' || (args.mode === 'time' && args.time == null))) {
      env.view = await views.request(projectId, revision);
      assertCurrent();
    }
    if (handler === inspect || handler === audit) env.annotations = review.annotations(env);
    return handler.run(args, env);
  }

  async function dispatch(message) {
    const handler = message?.method === 'tools/call' && handlers.get(message.params?.name);
    if (!handler) {
      const reply = await handleMessage(message);
      if (message?.method === 'tools/list' && Array.isArray(reply?.result?.tools)) {
        reply.result.tools = [...reply.result.tools, ...Array.from(handlers.values(), mod => mod.tool)];
      }
      return reply;
    }
    const id = message.id;
    try {
      const { text, structured, content = [] } = await execute(handler, message.params.arguments ?? {});
      const result = { content: [{ type: 'text', text }, ...content] };
      if (structured) result.structuredContent = structured;
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      const detail = err?.message || 'The request failed';
      return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: `Error: ${detail}` }] } };
    }
  }
  return {
    dispatch, receive: views.receive, count: handlers.size,
    dispose() { lifetime.abort(); views.dispose(); return preview.disposePreviews(context.dataDir); },
  };
}
