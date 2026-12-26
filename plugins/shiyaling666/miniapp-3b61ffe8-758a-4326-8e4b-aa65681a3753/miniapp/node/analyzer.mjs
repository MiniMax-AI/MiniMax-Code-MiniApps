import { collectFiles, parseFile, LANGUAGE_LABELS } from './src-scan.mjs';
import { buildModel } from './model.mjs';
import { buildConcepts, buildPitfalls, buildQuiz, buildRoute, buildThreading, buildEvidence } from './insight.mjs';
import { buildTeachingPlan } from './teach.mjs';

export { LANGUAGE_LABELS };

export async function analyzeProject(rootPath, options) {
  const opts = options || {};
  const collected = await collectFiles(rootPath);
  const parsed = [];
  for (const file of collected) parsed.push(await parseFile(file));
  const model = buildModel(parsed, rootPath, opts);
  model.threading = buildThreading(model);
  const focus = resolveFocus(model, opts);
  const route = buildRoute(model, focus);
  const concepts = buildConcepts(model);
  const pitfalls = buildPitfalls(model);
  const quiz = buildQuiz(model, concepts, pitfalls, route, model.threading);
  const evidence = buildEvidence(model);
  const teaching = buildTeachingPlan(model, parsed, opts.teaching || {});
  const light = stripHeavy(model);
  return {
    project: {
      path: rootPath,
      name: rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath,
      fileCount: collected.length,
      generatedAt: new Date().toISOString(),
      languages: Array.from(new Set(collected.map((f) => f.language))),
      focusFiles: opts.focusFiles || [],
      focusFlow: opts.flow || ''
    },
    model: light,
    threading: model.threading,
    focus: focus,
    route: route,
    concepts: concepts,
    pitfalls: pitfalls,
    quiz: quiz,
    evidence: evidence,
    teaching: teaching
  };
}

function stripHeavy(model) {
  const light = {
    layers: model.layers,
    entry: model.entry ? lightMethod(model.entry) : null,
    core: model.core ? lightMethod(model.core) : null,
    chain: model.chain.map((m) => lightMethod(m)),
    types: model.types.map((t) => ({
      id: t.id, name: t.name, kind: t.kind, file: t.file, line: t.line,
      endLine: t.endLine, layer: t.layer, summary: t.summary, doc: t.doc,
      modifiers: t.modifiers, inherits: t.inherits, language: t.language,
      methodCount: t.methodCount, inbound: t.inbound,
      methods: t.methods.map((m) => lightMethod(m)),
      fields: t.fields.map((f) => ({
        id: f.id, name: f.name, kind: f.kind, type: f.type, file: f.file,
        line: f.line, summary: f.summary, doc: f.doc, key: f.key,
        inbound: f.inbound, modifiers: f.modifiers
      }))
    })),
    methods: model.methods.map((m) => lightMethod(m)),
    fields: model.fields.map((f) => ({
      id: f.id, name: f.name, kind: f.kind, type: f.type, file: f.file,
      line: f.line, summary: f.summary, key: f.key, inbound: f.inbound,
      owner: f.owner, ownerName: f.ownerName
    })),
    edges: model.edges.map((e) => ({
      from: e.from, fromName: e.fromName, to: e.to, toName: e.toName,
      kind: e.kind, file: e.file, line: e.line, text: e.text
    })),
    files: model.files
  };
  return light;
}

function lightMethod(m) {
  return {
    id: m.id, name: m.name, kind: m.kind, owner: m.owner, ownerName: m.ownerName,
    file: m.file, line: m.line, endLine: m.endLine, layer: m.layer,
    signature: m.signature, returnType: m.returnType, params: m.params,
    modifiers: m.modifiers, isStatic: m.isStatic, isAsync: m.isAsync,
    summary: m.summary, doc: m.doc, inbound: m.inbound, outbound: m.outbound,
    callers: m.callers, callees: m.callees,
    bodyHead: (m.body || '').split('\n').filter((l) => l.trim()).slice(0, 6).join('\n')
  };
}

function tokenize(text) {
  if (!text) return [];
  const lower = String(text).toLowerCase();
  const tokens = [];
  const words = lower.match(/[a-z0-9_]{2,}/g) || [];
  for (const word of words) tokens.push(word);
  const cjk = lower.match(/[\u4e00-\u9fa5]+/g) || [];
  for (const run of cjk) {
    if (run.length === 1) { tokens.push(run); continue; }
    for (let i = 0; i + 2 <= run.length; i++) tokens.push(run.slice(i, i + 2));
  }
  return Array.from(new Set(tokens));
}

function resolveFocus(model, opts) {
  const focusFiles = opts.focusFiles || [];
  const tokens = tokenize(opts.flow || '');
  const matches = [];
  for (const method of model.methods) {
    const hay = (method.name + ' ' + method.ownerName + ' ' + (method.summary || '') + ' ' + (method.doc || '') + ' ' + method.file).toLowerCase();
    let score = 0;
    for (const token of tokens) if (hay.indexOf(token) >= 0) score += 1;
    if (focusFiles.indexOf(method.file) >= 0) score += 1;
    if (score > 0) matches.push({ method: method, score: score });
  }
  matches.sort((a, b) => (b.score - a.score) || (b.method.inbound - a.method.inbound));
  let coreMethod = null;
  if (matches.length && matches[0].score >= 2 && (!model.entry || matches[0].method.id !== model.entry.id)) {
    coreMethod = matches[0].method;
  }
  return {
    tokens: tokens,
    coreMethod: coreMethod,
    matches: matches.slice(0, 8).map((m) => ({
      id: m.method.id,
      label: m.method.ownerName + '.' + m.method.name + '()',
      score: m.score,
      file: m.method.file,
      line: m.method.line
    }))
  };
}
