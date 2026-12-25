import { createHash } from 'node:crypto';
import { isSourceRelativePath, readBoundedSource } from './source-read.mjs';

const MAX_REFERENCES = 64;
const MAX_EVIDENCE_NODES = 1024;
const MAX_EVIDENCE_CHARS = 64 * 1024;

function resolveCitedPath(raw, inventory) {
  const direct = raw.replace(/^\.\//, '');
  if (inventory.has(direct)) return direct;
  const prose = /^[\p{L}\p{N}_@-]+/u.exec(direct)?.[0] ?? '';
  for (let i = 1; i < prose.length; i++) {
    const suffix = direct.slice(i);
    if (inventory.has(suffix)) return suffix;
  }
  return raw;
}

function references(finding, inventory) {
  const result = new Map();
  let omitted = false;
  let nodes = 0;
  let chars = 0;
  const exhausted = () => nodes > MAX_EVIDENCE_NODES || chars > MAX_EVIDENCE_CHARS || result.size > MAX_REFERENCES;
  const add = (file, line, end = line) => {
    if (typeof file !== 'string' || !file || line == null) return;
    file = file.replace(/^\.\//, '');
    const ref = { file, line: Number(line), end: Number(end) };
    result.set(JSON.stringify(ref), ref);
  };
  const walk = (value, depth = 0) => {
    if (exhausted()) return;
    if (++nodes > MAX_EVIDENCE_NODES || value == null) return;
    if (depth > 5) { omitted = true; return; }
    if (typeof value === 'string') {
      chars += value.length;
      if (exhausted()) return;
      for (const m of value.matchAll(/(?:^|[\s(`])([\p{L}\p{N}_./@-]+\.[\w-]+):(\d+)(?:[-–](\d+))?/gu)) {
        add(resolveCitedPath(m[1], inventory), m[2], m[3] ?? m[2]);
        if (result.size > MAX_REFERENCES) break;
      }
    } else if (Array.isArray(value)) {
      for (const item of value) { walk(item, depth + 1); if (exhausted()) break; }
    } else if (value && typeof value === 'object') {
      const line = value.line ?? value.lineStart ?? value.line_start;
      add(value.file, line, value.lineEnd ?? value.line_end ?? value.endLine ?? line);
      for (const key of ['from', 'to', 'location']) walk(value[key], depth + 1);
    }
  };
  add(finding.file, finding.line);
  for (const value of [finding.evidence?.entries, finding.evidence?.sources, finding.evidence?.callChain,
    finding.evidence?.criticalOperation, finding.impactProof?.evidence, finding.autoLabel?.evidence]) walk(value);
  return { refs: [...result.values()], omitted: omitted || exhausted() };
}

/** Checks citation coordinates against the recorded source inventory; not a semantic verdict. */
export async function checkSourceReferences(state) {
  const inventory = new Set((state.files ?? []).map((f) => f.rel));
  const hashes = state.fileHashes ?? {};
  const cache = new Map();
  async function inspect(file) {
    if (!inventory.has(file) || !isSourceRelativePath(file)) return { status: 'out-of-scope' };
    const hash = Object.hasOwn(hashes, file) ? hashes[file] : null;
    if (typeof hash !== 'string' || !/^[a-f0-9]{40}$/.test(hash)) return { status: 'no-recorded-hash' };
    if (!state.root) return { status: 'unreadable' };
    try {
      const bytes = await readBoundedSource(state.root, file);
      if (createHash('sha1').update(bytes).digest('hex') !== hash) return { status: 'source-changed' };
      const text = bytes.toString('utf8');
      return { status: 'matched', lines: text ? text.split('\n').length - Number(text.endsWith('\n')) : 0 };
    } catch (error) {
      const status = error.message === 'invalid_source_path' || error.code === 'ELOOP' ? 'out-of-scope'
        : error.message === 'source_modified_during_read' ? 'source-changed' : 'unreadable';
      return { status };
    }
  }
  async function verify({ refs, omitted }) {
    const results = [];
    for (const ref of refs.slice(0, MAX_REFERENCES)) {
      if (!cache.has(ref.file)) cache.set(ref.file, inspect(ref.file));
      const info = await cache.get(ref.file);
      const valid = Number.isSafeInteger(ref.line) && Number.isSafeInteger(ref.end) && ref.line >= 1 && ref.end >= ref.line && ref.end <= info.lines;
      results.push({ ...ref, status: info.status === 'matched' && !valid ? 'invalid-line' : info.status });
    }
    const status = omitted ? 'incomplete' : !results.length ? 'unavailable' : results.every((r) => r.status === 'matched') ? 'matched' : 'incomplete';
    return { status, omitted, results };
  }
  const summary = { matched: 0, incomplete: 0, unavailable: 0 };
  for (const finding of state.findings ?? []) {
    finding.sourceReferences = await verify(references(finding, inventory));
    summary[finding.sourceReferences.status]++;
  }
  for (const chain of state.chains ?? []) {
    const links = Array.isArray(chain?.links) ? chain.links : [];
    if (!links.length) continue;
    const items = links.flatMap((link) => [link?.flow, ...(Array.isArray(link?.evidence) ? link.evidence : [])]);
    chain.sourceReferences = await verify(references({ evidence: { entries: items } }, inventory));
    summary[chain.sourceReferences.status]++;
  }
  return summary;
}
