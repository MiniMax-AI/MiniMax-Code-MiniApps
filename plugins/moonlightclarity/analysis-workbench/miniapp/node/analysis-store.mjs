// From BLACKICE 3.0.9 (lib/analysis-store.mjs), Apache-2.0, changed for this Mini App:
// - things can be named by fixed ID, so an edit reaches its item after others moved it
// - chat ownership is gone, and returning to a checkpoint keeps the picture switch as it is
// - undo, automatic checkpoints that never push out saved ones, and a Markdown copy that starts with the answer
// Analysis workspaces: an outline of what is known, methods that ask what it
// means, and page-numbered sources. One saved file per workspace, edited by the
// user and the agent through the same operations. Addresses follow Catalyst:
// "O 2.3" (outline), "M 1" (method run), "D 1 P 5" (source page).
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { atomicJSON } from './files.mjs';
import { CATALYST_METHODS } from './methods.mjs';
import { readPdfPages } from './pdf-documents.mjs';

export const ROLES = Object.freeze(['key-judgment', 'hypothesis', 'alternative', 'evidence', 'assumption', 'indicator', 'collection-gap', 'claim', 'question', 'entity', 'event', 'constraint', 'mechanism', 'anomaly', 'counterfactual']);
export const EPISTEMIC_STATUS = Object.freeze(['given', 'observed', 'derived', 'assumed', 'contested', 'refuted']);
export const CONFIDENCE = Object.freeze(['low', 'medium', 'high']);
export const LIKELIHOOD = Object.freeze(['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain']);
export const SOURCE_RELIABILITY = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F']);
export const INFO_CREDIBILITY = Object.freeze(['1', '2', '3', '4', '5', '6']);
export const RELATIONS = Object.freeze(['supports', 'contradicts', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to', 'falsifies', 'entails', 'causes', 'confounds', 'resolves']);
export const LINK_WEIGHTS = Object.freeze(['weak', 'moderate', 'strong', 'decisive']);
export const PARTITION_TYPES = Object.freeze(['exhaustive', 'competing', 'open']);
export const DEPTH_LEVELS = Object.freeze(['triage', 'structured', 'icd203', 'adversarial']);
export const ANALYSIS_DEPTH_ONTOLOGY = Object.freeze({
  triage: Object.freeze({
    id: 'triage', level: 1, label: 'L1 · Rapid Triage',
    summary: 'Fast framing and initial judgment for bounded or early-scoping questions.',
    observableBehaviors: Object.freeze([
      'brief sets kiq, bluf, and overallConfidence',
      '>= 3 outline items (>= 2 with substantive notes) and >= 1 key-judgment',
      '0 unanswered SAT methods (any added method has 100% steps answered)',
    ]),
  }),
  structured: Object.freeze({
    id: 'structured', level: 2, label: 'L2 · Structured Tradeoff',
    summary: 'Multi-option comparison or decision brief with explicit competing branches and one completed SAT.',
    observableBehaviors: Object.freeze([
      'brief sets kiq, bluf, overallConfidence, and overallLikelihood',
      '>= 6 outline items with child decomposition (maxDepth >= 1) and >= 70% faceted with roles & notes',
      '>= 1 key-judgment (with confidence), >= 2 competing hypotheses/alternatives, >= 1 assumption',
      '>= 1 supports link AND >= 1 contradicts link',
      '>= 1 completed SAT method (100% steps answered)',
    ]),
  }),
  icd203: Object.freeze({
    id: 'icd203', level: 3, label: 'L3 · ICD-203 Assessment',
    summary: 'Full Intelligence Community assessment with multi-method SATs, Admiralty-rated sources, diagnostic links, and watch indicators.',
    observableBehaviors: Object.freeze([
      'brief sets kiq, bluf, overallConfidence, overallLikelihood, and caveats',
      '>= 8 outline items with child decomposition (maxDepth >= 1) and >= 80% faceted with roles & notes',
      '>= 1 key-judgment (confidence + likelihood), >= 2 hypotheses/alternatives, >= 1 assumption, >= 2 indicators, >= 1 collection-gap',
      '>= 1 contradicts link AND >= 1 diagnostic:true link',
      '>= 1 Admiralty-rated source (reliability + credibility) and grounded evidence when evidence items exist',
      '>= 2 complementary completed SAT methods (100% steps answered)',
    ]),
  }),
  adversarial: Object.freeze({
    id: 'adversarial', level: 4, label: 'L4 · Adversarial Red-Team',
    summary: 'High-stakes or contested-information stress-test with adversarial hypotheses, >= 3 SATs, multi-source corroboration, and checkpointed audit trail.',
    observableBehaviors: Object.freeze([
      'All L3 ICD-203 behaviors PLUS:',
      '>= 12 outline items with deeper hierarchy (maxDepth >= 2)',
      '>= 3 competing hypotheses/alternatives (including adversarial/null/deception branch)',
      '>= 2 contradicts links AND >= 2 diagnostic:true links',
      '>= 2 Admiralty-rated sources and >= 3 reversal indicators',
      '>= 3 completed SAT methods (100% steps answered) and >= 1 saved checkpoint',
    ]),
  }),
});
const LIMITS = Object.freeze({ links: 2000, tags: 8, tag: 40, grounds: 10, quote: 600, title: 500, note: 20000, response: 40000, nodes: 3000, methods: 200, sources: 40, pages: 500, sourceChars: 4_000_000, pageChars: 3000 });
const fail = (message, code = 'ANALYSIS_INVALID', status = 400) => Object.assign(new Error(message), { code, status });
const validId = id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);

function text(value, label, max, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw fail(label + ' must be text.');
  if (required && !value.trim()) throw fail(label + ' is empty.');
  if (value.length > max) throw fail(`${label} is limited to ${max} characters. Split it into child items.`);
  return value;
}

export function outlineRows(nodes, prefix = '', depth = 0, rows = []) {
  nodes.forEach((node, index) => {
    const number = prefix ? prefix + '.' + (index + 1) : String(index + 1);
    rows.push({ node, siblings: nodes, index, depth, address: 'O ' + number });
    outlineRows(node.children, number, depth + 1, rows);
  });
  return rows;
}

function findNode(workspace, address) {
  if (validId(address)) {
    const byId = outlineRows(workspace.outline).find(row => row.node.id === address);
    if (byId) return byId;
    throw fail('That item is no longer in the outline.', 'ANALYSIS_ADDRESS', 404);
  }
  const wanted = /^\s*(?:O\s*)?(\d+(?:\.\d+)*)\s*$/i.exec(String(address ?? ''));
  const rows = outlineRows(workspace.outline);
  let row = wanted && rows.find(item => item.address === 'O ' + wanted[1]);
  // An item's exact title is accepted when it names only one item.
  if (!row && !wanted && typeof address === 'string' && address.trim()) {
    const named = rows.filter(item => item.node.title.trim().toLowerCase() === address.trim().toLowerCase());
    if (named.length === 1) row = named[0];
  }
  if (!row) throw fail(`There is no outline item "${address}". Use an address such as O 2.1, or an item's exact title if no other item has it. Read the workspace for current addresses; they change when items move.`, 'ANALYSIS_ADDRESS', 404);
  return row;
}

function findNumbered(list, address, letter, label) {
  if (validId(address)) {
    const at = list.findIndex(entry => entry.id === address);
    if (at >= 0) return { item: list[at], index: at };
  }
  const wanted = new RegExp(`^\\s*(?:${letter}\\s*)?(\\d+)\\s*$`, 'i').exec(String(address ?? ''));
  const item = wanted && list[Number(wanted[1]) - 1];
  if (!item) throw fail(`There is no ${label} ${address ?? '(none given)'}. Give it as "${letter} 1", "${letter} 2" and so on.${list.length ? ' Current: ' + list.map((entry, index) => `${letter} ${index + 1} ${entry.name}`).join('; ') + '.' : ''}`, 'ANALYSIS_ADDRESS', 404);
  return { item, index: Number(wanted[1]) - 1 };
}

const place = (list, position, item) => {
  const at = Number.isInteger(position) && position >= 1 ? Math.min(position - 1, list.length) : list.length;
  list.splice(at, 0, item);
};

/** A method's steps are a working copy: a title to answer, guidance to follow, and a response that may be left empty. */
const methodSteps = (value, label = 'Step title') => {
  if (!Array.isArray(value)) return [];
  if (value.length > 30) throw fail('A method has 1 to 30 steps.');
  return value.map(entry => {
    const title = typeof entry === 'string' ? text(entry, label, LIMITS.title, true) : text(entry?.title, label, LIMITS.title, true);
    const instructions = typeof entry === 'string' ? '' : text(entry?.instructions, 'Step guidance', LIMITS.note);
    const response = typeof entry === 'string' ? '' : text(entry?.response ?? entry?.note, 'Response', LIMITS.response);
    return { title, instructions, response };
  });
};

export function searchMethods(query = '', limit = 20) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const scored = [];
  for (const method of CATALYST_METHODS) {
    const name = method.name.toLowerCase(), all = name + ' ' + method.description.toLowerCase() + ' ' + method.taskType + ' ' + (method.catalog?.family || '') + ' ' + (method.catalog?.cluster || '');
    const score = words.reduce((sum, word) => sum + (name.includes(word) ? 3 : all.toLowerCase().includes(word) ? 1 : 0), 0);
    if (!words.length || score) scored.push({ score, method });
  }
  if (words.length) scored.sort((a, b) => b.score - a.score || a.method.name.localeCompare(b.method.name));
  return { total: scored.length, methods: scored.slice(0, limit).map(({ method }) => ({ id: method.id, name: method.name, description: method.description,
    cluster: method.catalog?.cluster || '', whenToUse: method.catalog?.whenToUse || '', effort: method.catalog?.effort || '', evidence: method.catalog?.evidence || '',
    steps: method.steps.length, stepTitles: method.steps.map(step => step.title) })) };
}

function splitPages(value) {
  const pages = [];
  for (const part of value.replace(/\r\n?/g, '\n').split('\f')) {
    let rest = part.trim();
    while (rest.length > LIMITS.pageChars) {
      let cut = rest.lastIndexOf('\n', LIMITS.pageChars);
      if (cut < LIMITS.pageChars / 2) cut = LIMITS.pageChars;
      pages.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
    }
    if (rest) pages.push(rest);
  }
  return pages;
}

/** Ten checkpoints are kept; the ones saved automatically go first. */
const keepNewest = entries => {
  const kept = [...entries];
  while (kept.length > 10) kept.splice(Math.max(0, kept.findIndex(entry => entry.automatic)), 1);
  return kept;
};

const findAddress = (workspace, node) => outlineRows(workspace.outline).find(row => row.node === node)?.address;

const operations = {
  rename(workspace, value) { workspace.title = text(value.title, 'Title', 200, true).trim(); },
  add(workspace, value) {
    const items = Array.isArray(value.items) ? value.items : [value];
    const parent = value.under ? findNode(workspace, value.under).node : null;
    const list = parent ? parent.children : workspace.outline;
    const createdNodes = [];
    const buildNode = (item, depth = 0) => {
      if (depth > 8) throw fail('Outline nesting depth cannot exceed 8 levels.');
      const node = { id: randomUUID(), title: text(item.title, 'Item title', LIMITS.title, true).trim(), note: text(item.note, 'Note', LIMITS.note), children: [] };
      if (item.role !== undefined && item.role !== '' && item.role !== null) {
        if (!ROLES.includes(item.role)) throw fail(`Role is one of: ${ROLES.join(', ')}. Use an empty value to clear it.`);
        node.role = item.role;
      }
      if (item.confidence !== undefined && item.confidence !== '' && item.confidence !== null) {
        if (!CONFIDENCE.includes(item.confidence)) throw fail(`Confidence is one of: ${CONFIDENCE.join(', ')}. Use an empty value to clear it.`);
        node.confidence = item.confidence;
      }
      if (item.likelihood !== undefined && item.likelihood !== '' && item.likelihood !== null) {
        if (!LIKELIHOOD.includes(item.likelihood)) throw fail(`Likelihood is one of: ${LIKELIHOOD.join(', ')}. Use an empty value to clear it.`);
        node.likelihood = item.likelihood;
      }
      if (item.epistemicStatus !== undefined && item.epistemicStatus !== '' && item.epistemicStatus !== null) {
        if (!EPISTEMIC_STATUS.includes(item.epistemicStatus)) throw fail(`Epistemic status is one of: ${EPISTEMIC_STATUS.join(', ')}. Use an empty value to clear it.`);
        node.epistemicStatus = item.epistemicStatus;
      }
      if (item.falsificationCriterion !== undefined && item.falsificationCriterion !== '' && item.falsificationCriterion !== null) {
        const fc = text(item.falsificationCriterion, 'Falsification criterion', 600).trim();
        if (fc) node.falsificationCriterion = fc;
      }
      if (Array.isArray(item.tags) && item.tags.length) {
        const tags = [...new Set(item.tags.map(tag => text(tag, 'Tag', LIMITS.tag, true).trim().toLowerCase()))];
        if (tags.length > LIMITS.tags) throw fail(`An item takes at most ${LIMITS.tags} tags.`);
        node.tags = tags;
      }
      createdNodes.push(node);
      if (Array.isArray(item.children) && item.children.length) {
        node.children = item.children.map(child => buildNode(child, depth + 1));
      }
      return node;
    };
    const made = items.map(item => buildNode(item, 0));
    if (outlineRows(workspace.outline).length + createdNodes.length > LIMITS.nodes) throw fail('This outline is full. Start another workspace.');
    made.forEach((node, index) => place(list, value.position === undefined ? undefined : value.position + index, node));
    return { added: outlineRows(workspace.outline).filter(row => createdNodes.includes(row.node)).map(row => row.address) };
  },
  edit(workspace, value) {
    const { node } = findNode(workspace, value.address);
    if (value.title !== undefined) node.title = text(value.title, 'Item title', LIMITS.title, true).trim();
    if (value.note !== undefined) node.note = text(value.note, 'Note', LIMITS.note);
  },
  move(workspace, value) {
    const row = findNode(workspace, value.address);
    const target = value.under ? findNode(workspace, value.under).node : null;
    if (target && (target === row.node || outlineRows(row.node.children).some(item => item.node === target))) throw fail('An item cannot move inside itself.');
    row.siblings.splice(row.index, 1);
    place(target ? target.children : workspace.outline, value.position, row.node);
    return { address: outlineRows(workspace.outline).find(item => item.node === row.node).address };
  },
  remove(workspace, value) {
    const row = findNode(workspace, value.address);
    const gone = new Set([row.node.id, ...outlineRows(row.node.children).map(item => item.node.id)]);
    row.siblings.splice(row.index, 1);
    workspace.links = (workspace.links || []).filter(link => !gone.has(link.from) && !gone.has(link.to));
  },
  facet(workspace, value) {
    const { node } = findNode(workspace, value.address);
    const choose = (given, allowed, label) => {
      if (given === '' || given === null) return undefined;
      if (!allowed.includes(given)) throw fail(`${label} is one of: ${allowed.join(', ')}. Use an empty value to clear it.`);
      return given;
    };
    if (value.role !== undefined) { const role = choose(value.role, ROLES, 'Role'); if (role) node.role = role; else delete node.role; }
    if (value.confidence !== undefined) { const level = choose(value.confidence, CONFIDENCE, 'Confidence'); if (level) node.confidence = level; else delete node.confidence; }
    if (value.likelihood !== undefined) { const level = choose(value.likelihood, LIKELIHOOD, 'Likelihood'); if (level) node.likelihood = level; else delete node.likelihood; }
    if (value.epistemicStatus !== undefined) { const status = choose(value.epistemicStatus, EPISTEMIC_STATUS, 'Epistemic status'); if (status) node.epistemicStatus = status; else delete node.epistemicStatus; }
    if (value.falsificationCriterion !== undefined) { const fc = text(value.falsificationCriterion, 'Falsification criterion', 600).trim(); if (fc) node.falsificationCriterion = fc; else delete node.falsificationCriterion; }
    if (value.tags !== undefined) {
      if (!Array.isArray(value.tags)) throw fail('Tags must be a list of words.');
      const tags = [...new Set(value.tags.map(tag => text(tag, 'Tag', LIMITS.tag, true).trim().toLowerCase()))];
      if (tags.length > LIMITS.tags) throw fail(`An item takes at most ${LIMITS.tags} tags.`);
      if (tags.length) node.tags = tags; else delete node.tags;
    }
  },
  settings(workspace, value) { if (typeof value.picture !== 'boolean') throw fail('Picture must be on or off.'); workspace.picture = value.picture; },
  brief(workspace, value) {
    workspace.brief ||= {};
    const choose = (given, allowed, label) => {
      if (given === '' || given === null) return undefined;
      if (!allowed.includes(given)) throw fail(`${label} is one of: ${allowed.join(', ')}. Use an empty value to clear it.`);
      return given;
    };
    if (value.kiq !== undefined) { const v = text(value.kiq, 'Key Intelligence Question', 1000).trim(); if (v) workspace.brief.kiq = v; else delete workspace.brief.kiq; }
    if (value.bluf !== undefined) { const v = text(value.bluf, 'Bottom Line Up Front', LIMITS.note).trim(); if (v) workspace.brief.bluf = v; else delete workspace.brief.bluf; }
    if (value.overallConfidence !== undefined) { const v = choose(value.overallConfidence, CONFIDENCE, 'Overall confidence'); if (v) workspace.brief.overallConfidence = v; else delete workspace.brief.overallConfidence; }
    if (value.overallLikelihood !== undefined) { const v = choose(value.overallLikelihood, LIKELIHOOD, 'Overall likelihood'); if (v) workspace.brief.overallLikelihood = v; else delete workspace.brief.overallLikelihood; }
    if (value.depth !== undefined) { const v = choose(value.depth, DEPTH_LEVELS, 'Analytical depth'); if (v) workspace.brief.depth = v; else delete workspace.brief.depth; }
    if (value.partitionType !== undefined) { const v = choose(value.partitionType, PARTITION_TYPES, 'Hypothesis partition type'); if (v) workspace.brief.partitionType = v; else delete workspace.brief.partitionType; }
    if (value.frame !== undefined) { const v = text(value.frame, 'Problem frame and constraints', 2000).trim(); if (v) workspace.brief.frame = v; else delete workspace.brief.frame; }
    if (value.reversalTrigger !== undefined) { const v = text(value.reversalTrigger, 'Reversal trigger', 1000).trim(); if (v) workspace.brief.reversalTrigger = v; else delete workspace.brief.reversalTrigger; }
    if (value.caveats !== undefined) { const v = text(value.caveats, 'Caveats and intelligence gaps', LIMITS.note).trim(); if (v) workspace.brief.caveats = v; else delete workspace.brief.caveats; }
    if (!Object.keys(workspace.brief).length) delete workspace.brief;
  },
  source_rate(workspace, value) {
    const { item, index } = findNumbered(workspace.sources, value.source, 'D', 'source');
    const choose = (given, allowed, label) => {
      if (given === '' || given === null) return undefined;
      const norm = String(given).trim().toUpperCase();
      if (!allowed.includes(norm)) throw fail(`${label} is one of: ${allowed.join(', ')}. Use an empty value to clear it.`);
      return norm;
    };
    if (value.reliability !== undefined) { const r = choose(value.reliability, SOURCE_RELIABILITY, 'Source reliability'); if (r) item.reliability = r; else delete item.reliability; }
    if (value.credibility !== undefined) { const c = choose(value.credibility, INFO_CREDIBILITY, 'Information credibility'); if (c) item.credibility = c; else delete item.credibility; }
    if (value.provenance !== undefined) { const p = text(value.provenance, 'Source provenance', 1000).trim(); if (p) item.provenance = p; else delete item.provenance; }
    return { source: 'D ' + (index + 1), ...(item.reliability ? { reliability: item.reliability } : {}), ...(item.credibility ? { credibility: item.credibility } : {}), ...(item.provenance ? { provenance: item.provenance } : {}) };
  },
  link(workspace, value) {
    const entries = Array.isArray(value.links) && value.links.length ? value.links : [value];
    const results = [];
    workspace.links ||= [];
    for (const entry of entries) {
      const from = findNode(workspace, entry.address).node, to = findNode(workspace, entry.to).node;
      if (!RELATIONS.includes(entry.relation)) throw fail(`Relation is one of: ${RELATIONS.join(', ')}.`);
      if (from === to) throw fail('An item cannot be linked to itself.');
      let link = workspace.links.find(item => item.from === from.id && item.to === to.id && item.relation === entry.relation);
      if (!link) {
        if (workspace.links.length >= LIMITS.links) throw fail('This workspace has the maximum number of links.');
        link = { id: randomUUID(), from: from.id, to: to.id, relation: entry.relation };
        workspace.links.push(link);
      }
      if (entry.label !== undefined) { const label = text(entry.label, 'Label', 200).trim(); if (label) link.label = label; else delete link.label; }
      if (entry.diagnostic !== undefined) { if (typeof entry.diagnostic !== 'boolean') throw fail('Diagnostic is true or false.'); if (entry.diagnostic) link.diagnostic = true; else delete link.diagnostic; }
      if (entry.weight !== undefined) {
        if (entry.weight === '' || entry.weight === null) delete link.weight;
        else if (!LINK_WEIGHTS.includes(entry.weight)) throw fail(`Link weight is one of: ${LINK_WEIGHTS.join(', ')}. Use an empty value to clear it.`);
        else link.weight = entry.weight;
      }
      results.push(`${findAddress(workspace, from)} ${entry.relation} ${findAddress(workspace, to)}`);
    }
    return Array.isArray(value.links) && value.links.length ? { linked: results } : { linked: results[0] };
  },
  unlink(workspace, value) {
    const from = findNode(workspace, value.address).node, to = findNode(workspace, value.to).node;
    const before = (workspace.links || []).length;
    workspace.links = (workspace.links || []).filter(link => !(link.from === from.id && link.to === to.id && (!value.relation || link.relation === value.relation)));
    if (workspace.links.length === before) throw fail('There is no such link. Read the workspace for the current links.', 'ANALYSIS_ADDRESS', 404);
  },
  ground(workspace, value) {
    const { node } = findNode(workspace, value.address);
    const { item: source, index } = findNumbered(workspace.sources, value.source, 'D', 'source');
    const page = Number(value.page ?? 1), body = source.pages[page - 1];
    if (!Number.isInteger(page) || body === undefined) throw fail(`${source.name} has pages 1 to ${source.pages.length}.`, 'ANALYSIS_ADDRESS', 404);
    const quote = text(value.quote, 'Quote', LIMITS.quote, true).trim();
    const plain = input => input.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
    if (plain(quote).length < 8) throw fail('Quote enough of the source to find it again (at least a few words).');
    if (!plain(body).includes(plain(quote))) throw fail(`That quote is not on D ${index + 1} page ${page}. Copy the exact words from the page (read_source shows it).`, 'ANALYSIS_GROUND');
    node.grounds ||= [];
    if (node.grounds.length >= LIMITS.grounds) throw fail(`An item holds at most ${LIMITS.grounds} anchors. Split it.`);
    if (!node.grounds.some(item => item.source === source.id && item.page === page && item.quote === quote)) node.grounds.push({ source: source.id, page, quote });
    return { grounded: `D ${index + 1} p.${page}` };
  },
  unground(workspace, value) {
    const { node } = findNode(workspace, value.address);
    const wanted = value.source ? findNumbered(workspace.sources, value.source, 'D', 'source').item.id : null;
    node.grounds = (node.grounds || []).filter(item => wanted && !(item.source === wanted && (value.page === undefined || item.page === Number(value.page))) );
    if (!node.grounds.length) delete node.grounds;
  },
  method_add(workspace, value) {
    if (workspace.methods.length >= LIMITS.methods) throw fail('This workspace has the maximum number of methods.');
    let name, steps, methodId = null;
    if (value.methodId) {
      const method = CATALYST_METHODS.find(item => item.id === value.methodId);
      if (!method) throw fail('That method ID is not in the catalog. Search the catalog first.', 'ANALYSIS_METHOD', 404);
      methodId = method.id;
      if (Array.isArray(value.steps) && value.steps.length) {
        // A catalog method is a starting point: steps written for this task replace its generic ones.
        name = value.title ? text(value.title, 'Method name', 160, true).trim() : method.name + ' (adapted)';
        steps = methodSteps(value.steps);
      } else {
        name = method.name;
        // The catalog's generic project wording is dropped: a step is a question to answer here.
        steps = method.steps.map(step => ({ title: step.title, instructions: step.instructions.split('\n\n')[1] || step.instructions, response: '' }));
      }
    } else {
      // A custom method may start blank: the name and its steps are filled in while it is worked.
      name = value.title ? text(value.title, 'Method name', 160, true).trim() : '';
      steps = methodSteps(value.steps);
    }
    const about = value.under ? findNode(workspace, value.under).node.id : null;
    workspace.methods.push({ id: randomUUID(), methodId, name, about, steps });
    return { method: 'M ' + workspace.methods.length, steps: steps.map((step, index) => ({ step: index + 1, title: step.title, instructions: step.instructions })) };
  },
  method_respond(workspace, value) {
    const { item } = findNumbered(workspace.methods, value.method, 'M', 'method');
    const entries = Array.isArray(value.responses) && value.responses.length ? value.responses : [{ step: value.step, note: value.note }];
    for (const entry of entries) {
      const step = item.steps[Number(entry.step) - 1];
      if (!step) throw fail(`${item.name} has steps 1 to ${item.steps.length}.`, 'ANALYSIS_ADDRESS', 404);
      step.response = text(entry.note ?? entry.response, 'Response', LIMITS.response);
    }
  },
  method_remove(workspace, value) { workspace.methods.splice(findNumbered(workspace.methods, value.method, 'M', 'method').index, 1); },
  method_rename(workspace, value) {
    const { item } = findNumbered(workspace.methods, value.method, 'M', 'method');
    item.name = text(value.title, 'Method name', 160).trim();
  },
  method_step_edit(workspace, value) {
    const { item } = findNumbered(workspace.methods, value.method, 'M', 'method');
    const step = item.steps[Number(value.step) - 1];
    if (!step) throw fail(`${item.name} has steps 1 to ${item.steps.length}.`, 'ANALYSIS_ADDRESS', 404);
    if (value.title !== undefined) step.title = text(value.title, 'Step title', LIMITS.title, true).trim();
    if (value.instructions !== undefined) step.instructions = text(value.instructions, 'Step guidance', LIMITS.note);
  },
  method_step_add(workspace, value) {
    const { item } = findNumbered(workspace.methods, value.method, 'M', 'method');
    if (item.steps.length >= 30) throw fail('A method has at most 30 steps.');
    const step = { title: text(value.title || 'New step', 'Step title', LIMITS.title, true).trim(), instructions: text(value.instructions, 'Step guidance', LIMITS.note), response: '' };
    const at = Number.isInteger(value.position) && value.position >= 1 ? Math.min(value.position - 1, item.steps.length) : item.steps.length;
    item.steps.splice(at, 0, step);
    return { step: at + 1 };
  },
  method_step_remove(workspace, value) {
    const { item } = findNumbered(workspace.methods, value.method, 'M', 'method');
    const index = Number(value.step) - 1;
    if (!item.steps[index]) throw fail(`${item.name} has steps 1 to ${item.steps.length}.`, 'ANALYSIS_ADDRESS', 404);
    item.steps.splice(index, 1);
  },
  source_remove(workspace, value) {
    const { item, index } = findNumbered(workspace.sources, value.source, 'D', 'source');
    workspace.sources.splice(index, 1);
    for (const row of outlineRows(workspace.outline)) if (row.node.grounds) { row.node.grounds = row.node.grounds.filter(ground => ground.source !== item.id); if (!row.node.grounds.length) delete row.node.grounds; }
  },
};

/** Measure observable tool usage against the 4-level analytical depth ontology. */
export function assessAnalysisDepth(workspace) {
  const rows = outlineRows(workspace.outline || []);
  const links = workspace.links || [];
  const methods = workspace.methods || [];
  const sources = workspace.sources || [];
  const brief = workspace.brief || {};
  const targetDepth = DEPTH_LEVELS.includes(brief.depth) ? brief.depth : 'icd203';
  const targetLevel = ANALYSIS_DEPTH_ONTOLOGY[targetDepth].level;

  const items = rows.length;
  const maxDepth = rows.reduce((m, r) => Math.max(m, r.depth), 0);
  const facetedCount = rows.filter(r => Boolean(r.node.role)).length;
  const substantiveNotesCount = rows.filter(r => typeof r.node.note === 'string' && r.node.note.trim().length > 0).length;
  const facetedRatio = items ? Number((facetedCount / items).toFixed(2)) : 0;
  const notesRatio = items ? Number((substantiveNotesCount / items).toFixed(2)) : 0;
  const keyJudgments = rows.filter(r => r.node.role === 'key-judgment');
  const hypotheses = rows.filter(r => r.node.role === 'hypothesis' || r.node.role === 'alternative');
  const evidence = rows.filter(r => r.node.role === 'evidence');
  const externalEvidence = evidence.filter(r => !['given', 'derived'].includes(r.node.epistemicStatus || ''));
  const groundedEvidence = evidence.filter(r =>
    r.node.grounds?.length > 0
    || r.node.epistemicStatus === 'given'
    || (r.node.epistemicStatus === 'derived' && links.some(l => (l.from === r.node.id || l.to === r.node.id) && (l.relation === 'derived-from' || l.relation === 'entails')))
  ).length;
  const assumptions = rows.filter(r => r.node.role === 'assumption').length;
  const indicators = rows.filter(r => r.node.role === 'indicator').length;
  const collectionGaps = rows.filter(r => r.node.role === 'collection-gap').length;
  const supportsLinks = links.filter(l => l.relation === 'supports' || l.relation === 'entails').length;
  const contradictsLinks = links.filter(l => l.relation === 'contradicts' || l.relation === 'falsifies').length;
  const falsifiesLinks = links.filter(l => l.relation === 'falsifies').length;
  const diagnosticLinks = links.filter(l => l.diagnostic === true || l.weight === 'decisive').length;
  const epistemicTagged = rows.filter(r => Boolean(r.node.epistemicStatus)).length;
  const epistemicRatio = items ? Number((epistemicTagged / items).toFixed(2)) : 0;
  const constraints = rows.filter(r => r.node.role === 'constraint').length;
  const mechanisms = rows.filter(r => r.node.role === 'mechanism').length;
  const anomalies = rows.filter(r => r.node.role === 'anomaly').length;
  const counterfactuals = rows.filter(r => r.node.role === 'counterfactual').length;
  const falsificationCriteria = rows.filter(r => typeof r.node.falsificationCriterion === 'string' && r.node.falsificationCriterion.trim().length > 0).length;
  const completedMethods = methods.filter(m => m.steps?.length > 0 && m.steps.every(s => s.response && s.response.trim())).length;
  const unansweredMethods = methods.filter(m => m.steps?.length > 0 && m.steps.some(s => !s.response || !s.response.trim())).length;
  const ratedSources = sources.filter(s => s.reliability && s.credibility).length;
  const checkpoints = Array.isArray(workspace.checkpoints) ? workspace.checkpoints.length : 0;

  const metrics = {
    items, maxDepth, facetedRatio, notesRatio, epistemicRatio,
    keyJudgments: keyJudgments.length, hypotheses: hypotheses.length,
    evidence: evidence.length, groundedEvidence,
    assumptions, indicators, collectionGaps,
    constraints, mechanisms, anomalies, counterfactuals, falsificationCriteria,
    supportsLinks, contradictsLinks, falsifiesLinks, diagnosticLinks,
    totalMethods: methods.length, completedMethods, unansweredMethods,
    totalSources: sources.length, ratedSources, checkpoints,
  };

  let asked = 0;
  const evaluate = levelId => {
    const gaps = [];
    asked = 0;
    const req = (ok, criterion, expected, observed, message) => { asked += 1; if (!ok) gaps.push({ criterion, expected, observed, message }); };
    // L1: triage
    req(Boolean(brief.kiq && brief.bluf && brief.overallConfidence), 'brief_core', 'kiq, bluf, overallConfidence', [brief.kiq ? 'kiq' : null, brief.bluf ? 'bluf' : null, brief.overallConfidence ? 'overallConfidence' : null].filter(Boolean).join(', ') || 'none', 'Set brief kiq, bluf, and overallConfidence.');
    req(items >= 3 && substantiveNotesCount >= 2, 'outline_triage', '>= 3 items (>= 2 with notes)', `${items} items (${substantiveNotesCount} with notes)`, 'Record at least 3 outline items with substantive notes.');
    req(keyJudgments.length >= 1, 'key_judgment', '>= 1 key-judgment', keyJudgments.length, 'Tag at least 1 key-judgment item.');
    req(unansweredMethods === 0, 'methods_answered', '0 unanswered methods', unansweredMethods, 'Answer every step of any added SAT method via method_respond.');
    if (levelId === 'triage') return gaps;

    // L2: structured
    req(Boolean(brief.overallLikelihood), 'brief_likelihood', 'overallLikelihood set', brief.overallLikelihood || 'unset', 'Set overallLikelihood in brief.');
    req(items >= 6 && maxDepth >= 1, 'outline_decomposed', '>= 6 items, maxDepth >= 1', `${items} items, maxDepth ${maxDepth}`, 'Decompose the outline to >= 6 items with child hierarchy (under).');
    req(facetedRatio >= 0.7 && notesRatio >= 0.7, 'outline_faceted_l2', '>= 70% roles & notes', `${Math.round(facetedRatio * 100)}% roles, ${Math.round(notesRatio * 100)}% notes`, 'Assign intelligence roles and analytic notes to >= 70% of outline items.');
    req(keyJudgments.some(r => Boolean(r.node.confidence)), 'kj_calibrated', 'key-judgment with confidence', keyJudgments.filter(r => r.node.confidence).length, 'Calibrate key-judgment items with confidence (low/medium/high).');
    req(hypotheses.length >= 2, 'competing_hypotheses', '>= 2 hypotheses/alternatives', hypotheses.length, 'Model at least 2 competing hypotheses or alternatives.');
    req(assumptions >= 1, 'assumptions', '>= 1 assumption', assumptions, 'Record at least 1 load-bearing assumption.');
    req(supportsLinks >= 1 && contradictsLinks >= 1, 'argument_links_l2', '>= 1 supports and >= 1 contradicts', `${supportsLinks} supports, ${contradictsLinks} contradicts`, 'Wire explicit supports and contradicts links.');
    req(completedMethods >= 1, 'methods_l2', '>= 1 completed SAT method', completedMethods, 'Complete at least 1 Structured Analytic Technique (100% steps answered).');
    if (levelId === 'structured') return gaps;

    // L3: icd203
    req(Boolean(brief.caveats), 'brief_caveats', 'caveats set', brief.caveats ? 'set' : 'unset', 'Record key caveats, collection gaps, and reversal conditions in brief.');
    req(items >= 8 && facetedRatio >= 0.8 && notesRatio >= 0.8, 'outline_icd203', '>= 8 items, >= 80% roles & notes', `${items} items, ${Math.round(facetedRatio * 100)}% roles, ${Math.round(notesRatio * 100)}% notes`, 'Build >= 8 outline items with >= 80% assigned roles and substantive notes.');
    req(keyJudgments.some(r => Boolean(r.node.confidence && r.node.likelihood)), 'kj_icd203', 'key-judgment with confidence + likelihood', keyJudgments.filter(r => r.node.confidence && r.node.likelihood).length, 'Calibrate key-judgment items with both confidence and ICD-203 likelihood.');
    req(diagnosticLinks >= 1, 'diagnostic_links_l3', '>= 1 diagnostic:true link', diagnosticLinks, 'Mark at least 1 discriminating evidence link with diagnostic: true.');
    req(indicators >= 2, 'indicators_l3', '>= 2 indicators', indicators, 'Add at least 2 observable reversal indicators.');
    req(collectionGaps >= 1, 'collection_gaps_l3', '>= 1 collection-gap', collectionGaps, 'Record at least 1 explicit collection-gap.');
    if (externalEvidence.length > 0 || sources.length > 0) {
      req(groundedEvidence >= 1, 'grounded_evidence', '>= 1 grounded evidence item', groundedEvidence, 'Ground external evidence in registered sources via add_source + ground (or tag prompt-given facts epistemicStatus="given").');
      req(ratedSources >= 1, 'rated_sources_l3', '>= 1 Admiralty-rated source', ratedSources, 'Rate sources with Admiralty reliability (A-F) and credibility (1-6) via source_rate.');
    }
    req(completedMethods >= 2, 'methods_l3', '>= 2 completed SAT methods', completedMethods, 'Complete at least 2 complementary SAT methods (100% steps answered).');
    if (levelId === 'icd203') return gaps;

    // L4: adversarial
    req(items >= 12 && maxDepth >= 2, 'outline_l4', '>= 12 items, maxDepth >= 2', `${items} items, maxDepth ${maxDepth}`, 'Decompose outline to >= 12 items and depth >= 2 for adversarial review.');
    req(hypotheses.length >= 3, 'hypotheses_l4', '>= 3 competing hypotheses/alternatives', hypotheses.length, 'Model >= 3 competing hypotheses/alternatives (including an adversarial/null branch).');
    req(contradictsLinks >= 2 && diagnosticLinks >= 2, 'links_l4', '>= 2 contradicts and >= 2 diagnostic links', `${contradictsLinks} contradicts, ${diagnosticLinks} diagnostic`, 'Wire >= 2 contradicts links and >= 2 diagnostic: true links.');
    req(ratedSources >= 2, 'rated_sources_l4', '>= 2 Admiralty-rated sources', ratedSources, 'Register and Admiralty-rate >= 2 independent sources.');
    req(indicators >= 3, 'indicators_l4', '>= 3 reversal indicators', indicators, 'Define >= 3 concrete reversal indicators.');
    req(completedMethods >= 3, 'methods_l4', '>= 3 completed SAT methods', completedMethods, 'Complete >= 3 complementary SAT methods including an adversarial challenge.');
    req(checkpoints >= 1, 'checkpoint_l4', '>= 1 saved checkpoint', checkpoints, 'Save at least 1 checkpoint before final synthesis.');
    return gaps;
  };

  let observedDepth = 'none';
  let observedLevel = 0;
  for (const lvl of DEPTH_LEVELS) {
    if (evaluate(lvl).length === 0) {
      observedDepth = lvl;
      observedLevel = ANALYSIS_DEPTH_ONTOLOGY[lvl].level;
    } else {
      break;
    }
  }
  const gaps = evaluate(targetDepth);
  return {
    targetDepth,
    targetLevel,
    targetLabel: ANALYSIS_DEPTH_ONTOLOGY[targetDepth].label,
    observedDepth,
    observedLevel,
    observedLabel: observedDepth === 'none' ? 'L0 · Uncalibrated' : ANALYSIS_DEPTH_ONTOLOGY[observedDepth].label,
    met: observedLevel >= targetLevel,
    criteria: { met: asked - gaps.length, total: asked },
    metrics,
    gaps,
  };
}

/** What the structure shows is still missing. Conflicting content is allowed; only missing tradecraft work is flagged. */
export function analysisChecks(workspace) {
  const rows = outlineRows(workspace.outline), links = workspace.links || [], found = [];
  const targetDepth = DEPTH_LEVELS.includes(workspace.brief?.depth) ? workspace.brief.depth : 'icd203';
  const targetLevel = ANALYSIS_DEPTH_ONTOLOGY[targetDepth].level;
  const into = (node, ...kinds) => links.filter(link => link.to === node.id && kinds.includes(link.relation));
  const outFrom = (node, ...kinds) => links.filter(link => link.from === node.id && kinds.includes(link.relation));
  const byId = new Map(rows.map(row => [row.node.id, row]));
  const tested = node => workspace.methods.some(run => run.about === node.id);
  const hypotheses = rows.filter(row => row.node.role === 'hypothesis' || row.node.role === 'alternative');
  if (hypotheses.length && !links.some(link => (link.relation === 'contradicts' || link.relation === 'falsifies') && hypotheses.some(row => row.node.id === link.to))) found.push({ level: 'warning', address: null, message: 'Nothing has been linked as contradicting or falsifying any hypothesis, so none has been tried against evidence that could refute it.' });
  // Method execution & breadth checks (catches shallow single-method or completely unanswered passes on populated assessments).
  if (rows.length > 0) {
    workspace.methods.forEach((run, index) => {
      const answered = run.steps.filter(step => step.response && step.response.trim()).length;
      if (run.steps.length && answered === 0) {
        const aboutAddr = rows.find(row => row.node.id === run.about)?.address || null;
        found.push({ level: 'warning', address: aboutAddr, message: `Method M ${index + 1}${run.name ? ' (' + run.name + ')' : ''} has 0 of ${run.steps.length} step(s) answered. Complete its steps via method_respond and reflect findings in the outline.` });
      }
    });
  }
  if (targetLevel >= 3 && rows.length >= 4 && workspace.methods.length === 1) {
    found.push({ level: 'warning', address: null, message: 'Only 1 Structured Analytic Technique (method) has been run. Run at least 2 complementary methods (e.g. Competing Hypotheses + Key Assumptions Check or Devil\'s Advocacy / Premortem) to avoid single-frame bias.' });
  }
  if (targetLevel >= 4 && rows.length >= 4 && workspace.methods.length < 3) {
    found.push({ level: 'warning', address: null, message: `Adversarial depth (L4) requires at least 3 completed SAT methods (currently ${workspace.methods.length}), including an adversarial challenge.` });
  }
  if (rows.length >= 5) {
    const unfaceted = rows.filter(row => !row.node.role).length;
    if (unfaceted >= Math.ceil(rows.length * 0.7)) {
      found.push({ level: 'warning', address: null, message: `${unfaceted} of ${rows.length} outline items have no intelligence role. Assign roles (key-judgment, hypothesis, alternative, evidence, assumption, indicator, collection-gap) and confidence levels.` });
    }
    const emptyNotes = rows.filter(row => !row.node.note || !row.node.note.trim()).length;
    if (targetLevel >= 2 && rows.every(row => row.depth === 0) && emptyNotes >= Math.ceil(rows.length * 0.7)) {
      found.push({ level: 'warning', address: null, message: 'Outline is flat with mostly empty notes. Decompose top-level judgments into child evidence, assumptions, and counter-indicators with analytic notes.' });
    }
    if (!rows.some(row => row.node.role === 'key-judgment') && !workspace.brief?.bluf) {
      found.push({ level: 'info', address: null, message: 'No Key Judgment or BLUF recorded. Synthesize an explicit bottom-line assessment with confidence and estimative likelihood.' });
    }
  }
  if (targetLevel >= 2 && rows.length >= 5 && !hypotheses.length) {
    found.push({ level: 'info', address: null, message: 'No competing hypotheses or alternatives modeled. Add at least two competing explanations to weigh against diagnostic evidence.' });
  }
  if (targetLevel >= 4 && hypotheses.length < 3) {
    found.push({ level: 'warning', address: null, message: `Adversarial depth (L4) requires at least 3 competing hypotheses/alternatives including an adversarial or null branch (currently ${hypotheses.length}).` });
  }
  if (targetLevel >= 3 && links.length >= 2 && !links.some(link => link.diagnostic)) {
    found.push({ level: 'info', address: null, message: 'No diagnostic link marked (diagnostic: true). Identify which evidence separates competing hypotheses rather than fitting all of them.' });
  }
  if (targetLevel >= 4 && !(Array.isArray(workspace.checkpoints) && workspace.checkpoints.length > 0)) {
    found.push({ level: 'info', address: null, message: 'Adversarial depth (L4) expects at least 1 saved checkpoint before final synthesis.' });
  }
  for (const row of rows) {
    const { node, address } = row, grounded = node.grounds?.length > 0;
    if (node.role === 'hypothesis' || node.role === 'alternative') {
      if (!into(node, 'supports', 'contradicts', 'entails', 'falsifies').length) found.push({ level: 'warning', address, message: 'Hypothesis with no evidence linked.' });
      else if (!into(node, 'contradicts', 'falsifies').length) found.push({ level: 'info', address, message: 'Only supporting evidence is linked; nothing contradicting or falsifying has been looked for.' });
      if (into(node, 'falsifies').length && node.epistemicStatus !== 'refuted' && !['almost-no-chance', 'very-unlikely', 'unlikely'].includes(node.likelihood || '')) {
        found.push({ level: 'warning', address, message: 'Hypothesis has an incoming falsifies link but is not marked epistemicStatus="refuted" or downgraded in likelihood.' });
      }
    }
    if (node.role === 'key-judgment') {
      if (!node.confidence) found.push({ level: 'info', address, message: 'Key Judgment has no calibrated confidence level (low/medium/high).' });
      if (into(node, 'falsifies').length && node.epistemicStatus !== 'refuted') {
        found.push({ level: 'warning', address, message: 'Key Judgment has an unaddressed falsifies link—re-derive or refute before finalizing.' });
      }
      if (node.confidence === 'high') {
        const assumedDep = outFrom(node, 'depends-on', 'derived-from').find(l => byId.get(l.to)?.node.epistemicStatus === 'assumed');
        if (assumedDep) found.push({ level: 'warning', address, message: `High-confidence Key Judgment depends on unverified/assumed premise ${byId.get(assumedDep.to)?.address || ''}. Verify the premise or lower confidence.` });
        const unresolvedAnomaly = into(node, 'contradicts', 'falsifies').find(l => byId.get(l.from)?.node.role === 'anomaly' && !into(byId.get(l.from).node, 'resolves').length);
        if (unresolvedAnomaly) found.push({ level: 'warning', address, message: `High-confidence Key Judgment has an unresolved contradicting anomaly (${byId.get(unresolvedAnomaly.from)?.address || ''}).` });
      }
    }
    if (node.epistemicStatus === 'refuted' && !into(node, 'falsifies', 'contradicts').length) {
      found.push({ level: 'warning', address, message: 'Unjustified refutation: item is marked epistemicStatus="refuted" with no incoming falsifies or contradicts link—wire the premise or counterexample that refutes it.' });
    }
    if (node.epistemicStatus !== 'refuted') {
      const refutedDep = outFrom(node, 'depends-on', 'derived-from').find(l => byId.get(l.to)?.node.epistemicStatus === 'refuted');
      if (refutedDep) {
        found.push({ level: 'warning', address, message: `Refutation leakage: item depends on refuted premise ${byId.get(refutedDep.to)?.address || ''}. Reopen and revise or mark refuted.` });
      }
    }
    if (workspace.brief?.partitionType === 'exhaustive' && (node.role === 'hypothesis' || node.role === 'alternative') && !into(node, 'supports', 'contradicts', 'entails', 'falsifies').length) {
      found.push({ level: 'warning', address, message: 'Exhaustive partition branch is untested—wire supports, entails, contradicts, or falsifies links for every case.' });
    }
    if (node.role === 'anomaly' && !outFrom(node, 'contradicts', 'falsifies', 'qualifies', 'resolves').length && !into(node, 'resolves').length) {
      found.push({ level: 'warning', address, message: 'Anomaly is orphaned—link it as contradicting/falsifying a hypothesis or mark how it is resolved.' });
    }
    if (node.role === 'evidence' && !grounded && node.epistemicStatus !== 'given' && !(node.epistemicStatus === 'derived' && (outFrom(node, 'derived-from').length || into(node, 'entails').length))) {
      found.push({ level: 'warning', address, message: 'Evidence with no source anchor (ground it via add_source + ground, or tag prompt-stated facts epistemicStatus="given").' });
    }
    if (node.epistemicStatus === 'derived' && !outFrom(node, 'derived-from', 'depends-on').length && !into(node, 'entails', 'supports').length) {
      found.push({ level: 'info', address, message: 'Derived item has no derivation link (derived-from / entails / supports)—wire the premise(s) it follows from.' });
    }
    if (node.role === 'claim' && !grounded && !into(node, 'supports', 'derived-from', 'entails').length) found.push({ level: 'info', address, message: 'Claim with nothing anchored or linked under it.' });
    if (node.role === 'assumption' && !tested(node) && !into(node, 'supports', 'contradicts', 'falsifies').length) found.push({ level: 'info', address, message: 'Assumption never tested.' });
    if ((node.role === 'question' || node.role === 'collection-gap') && !into(node, 'supports', 'contradicts', 'about', 'resolves').length) found.push({ level: 'info', address, message: node.role === 'collection-gap' ? 'Collection gap still unresolved.' : 'Question still open.' });
  }
  if (links.some(l => l.relation === 'causes') && !links.some(l => l.relation === 'confounds') && !rows.some(r => r.node.role === 'mechanism')) {
    found.push({ level: 'info', address: null, message: 'Causal link(s) recorded without a mechanism item or confounding check (confounds).' });
  }
  if ((links.some(l => l.relation === 'causes' || l.relation === 'confounds') || rows.some(r => r.node.role === 'mechanism' && /mediat|confound|collider|causal/i.test(r.node.title + ' ' + r.node.note)))
      && !rows.some(r => (r.node.role === 'assumption' || r.node.role === 'collection-gap') && /random|assign|intake|baseline|confound|selection|identif/i.test(r.node.title + ' ' + r.node.note))) {
    found.push({ level: 'info', address: null, message: 'Causal claim modeled without an explicit assignment/randomization or unmeasured-confounding identification check (assumption or collection-gap).' });
  }
  return found.slice(0, 40);
}

export function presentAnalysis(workspace, { ids = false } = {}) {
  const rows = outlineRows(workspace.outline);
  const links = workspace.links || [];
  const hypothesisMatrix = rows
    .filter(row => row.node.role === 'hypothesis' || row.node.role === 'alternative')
    .map(row => {
      const incoming = links.filter(l => l.to === row.node.id);
      const supports = incoming.filter(l => l.relation === 'supports' || l.relation === 'entails').length;
      const contradicts = incoming.filter(l => l.relation === 'contradicts').length;
      const falsifies = incoming.filter(l => l.relation === 'falsifies').length;
      const diagnostic = incoming.filter(l => l.diagnostic === true || l.weight === 'decisive').length;
      const status = (row.node.epistemicStatus === 'refuted' || falsifies > 0)
        ? 'falsified'
        : (supports + contradicts + falsifies === 0 ? 'untested' : 'surviving');
      return {
        address: row.address,
        title: row.node.title,
        ...(row.node.epistemicStatus ? { epistemicStatus: row.node.epistemicStatus } : {}),
        ...(row.node.likelihood ? { likelihood: row.node.likelihood } : {}),
        supports, contradicts, falsifies, diagnostic, status,
      };
    });
  const checks = analysisChecks(workspace);
  const warningCount = checks.filter(c => c.level === 'warning').length;
  const calibration = {
    ...assessAnalysisDepth(workspace),
    epistemicIntegrity: warningCount === 0 ? 'pass' : 'warnings',
    warningCount,
  };
  return {
    id: workspace.id, title: workspace.title, revision: workspace.revision, picture: workspace.picture !== false, updatedAt: workspace.updatedAt,
    ...(workspace.brief && Object.keys(workspace.brief).length ? { brief: { ...workspace.brief } } : {}),
    calibration,
    ...(hypothesisMatrix.length ? { hypothesisMatrix } : {}),
    outline: rows.map(row => ({ ...(ids ? { id: row.node.id } : {}), address: row.address, depth: row.depth, title: row.node.title, note: row.node.note, children: row.node.children.length,
      ...(row.node.role ? { role: row.node.role } : {}), ...(row.node.epistemicStatus ? { epistemicStatus: row.node.epistemicStatus } : {}), ...(row.node.confidence ? { confidence: row.node.confidence } : {}), ...(row.node.likelihood ? { likelihood: row.node.likelihood } : {}), ...(row.node.falsificationCriterion ? { falsificationCriterion: row.node.falsificationCriterion } : {}), ...(row.node.tags?.length ? { tags: row.node.tags } : {}),
      ...(row.node.grounds?.length ? { grounds: row.node.grounds.map(ground => ({ source: 'D ' + (workspace.sources.findIndex(item => item.id === ground.source) + 1), page: ground.page, quote: ground.quote })).filter(ground => ground.source !== 'D 0') } : {}) })),
    links: (workspace.links || []).map(link => ({ from: rows.find(row => row.node.id === link.from)?.address, to: rows.find(row => row.node.id === link.to)?.address, relation: link.relation, ...(link.weight ? { weight: link.weight } : {}), ...(link.label ? { label: link.label } : {}), ...(link.diagnostic ? { diagnostic: true } : {}) })).filter(link => link.from && link.to),
    checks,
    methods: workspace.methods.map((run, index) => ({ ...(ids ? { id: run.id } : {}), method: 'M ' + (index + 1), name: run.name, about: rows.find(row => row.node.id === run.about)?.address || null,
      steps: run.steps.map((step, at) => ({ step: at + 1, title: step.title, instructions: step.instructions, response: step.response })) })),
    sources: workspace.sources.map((source, index) => ({ ...(ids ? { id: source.id } : {}), source: 'D ' + (index + 1), name: source.name, pages: source.pages.length,
      ...(source.reliability ? { reliability: source.reliability } : {}), ...(source.credibility ? { credibility: source.credibility } : {}), ...(source.provenance ? { provenance: source.provenance } : {}) })),
  };
}

export class AnalysisStore {
  constructor({ dataDir, onChange, readPdf = readPdfPages }) {
    this.directory = path.join(dataDir, 'analysis'); this.libraryFile = path.join(dataDir, 'analysis-methods.json'); this.onChange = onChange; this.readPdf = readPdf; this.queue = Promise.resolve();
    this.undoable = new Map();
  }
  file(id) { if (!validId(id)) throw fail('Choose an analysis workspace.', 'ANALYSIS_NOT_FOUND', 404); return path.join(this.directory, id + '.json'); }
  async load(id) {
    try { return JSON.parse(await readFile(this.file(id), 'utf8')); }
    catch (cause) { if (cause.code === 'ENOENT') throw fail('That analysis workspace was not found.', 'ANALYSIS_NOT_FOUND', 404); throw cause; }
  }
  async list() {
    let names = [];
    try { names = await readdir(this.directory); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    const found = [];
    for (const name of names) {
      if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
      const workspace = await this.load(name.slice(0, -5)).catch(() => null);
      if (Array.isArray(workspace?.outline)) found.push({ id: workspace.id, title: workspace.title, updatedAt: workspace.updatedAt, items: outlineRows(workspace.outline).length, methods: workspace.methods.length, sources: workspace.sources.length });
    }
    return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async get(id, options) { return presentAnalysis({ ...await this.load(id), checkpoints: (await this.readCheckpoints(id)).entries }, options); }

  /** Methods the user keeps for later: their own, saved from a run or written from scratch. */
  async readLibrary() {
    try { const value = JSON.parse(await readFile(this.libraryFile, 'utf8')); return Array.isArray(value.methods) ? value : { methods: [] }; }
    catch (cause) { if (cause.code === 'ENOENT') return { methods: [] }; throw cause; }
  }
  async library() {
    const saved = await this.readLibrary();
    return saved.methods.map(method => ({ id: method.id, name: method.name, steps: method.steps.length, stepTitles: method.steps.map(step => step.title), updatedAt: method.updatedAt }));
  }
  async saveMethod({ workspace, method, title, steps } = {}) {
    return this.serial(async () => {
      const saved = await this.readLibrary();
      let name = '', definition = [];
      if (workspace && method) {
        const found = findNumbered((await this.load(workspace)).methods, method, 'M', 'method');
        name = title ? text(title, 'Method name', 160, true).trim() : found.item.name;
        definition = found.item.steps.map(step => ({ title: step.title, instructions: step.instructions }));
      } else {
        name = title ? text(title, 'Method name', 160, true).trim() : '';
        definition = methodSteps(steps);
      }
      if (!name && !definition.length) throw fail('Give the method a name or a step before saving it.');
      const entry = { id: randomUUID(), name, steps: definition, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      saved.methods.push(entry);
      await atomicJSON(this.libraryFile, saved);
      return { id: entry.id, name: entry.name, steps: entry.steps.length };
    });
  }
  async removeSavedMethod(id) {
    return this.serial(async () => {
      const saved = await this.readLibrary();
      const before = saved.methods.length;
      saved.methods = saved.methods.filter(item => item.id !== id);
      if (saved.methods.length === before) throw fail('That saved method is not in your library.', 'ANALYSIS_METHOD', 404);
      await atomicJSON(this.libraryFile, saved);
      return { removed: id };
    });
  }
  /** A saved method joins a workspace as a working copy: its own steps, editable there. */
  async useSavedMethod(workspace, id) {
    const saved = (await this.readLibrary()).methods.find(item => item.id === id);
    if (!saved) throw fail('That saved method is not in your library.', 'ANALYSIS_METHOD', 404);
    return this.apply(workspace, { op: 'method_add', title: saved.name, steps: saved.steps });
  }

  /** A copy to keep or hand on: readable Markdown, or everything including source text. */
  async export(id, format = 'markdown') {
    const workspace = await this.load(id), view = presentAnalysis(workspace);
    const name = (view.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'analysis');
    if (format === 'json') return { name: name + '.json', body: JSON.stringify(workspace, null, 2) };
    const lines = ['# ' + view.title, ''], brief = view.brief || {};
    const said = [['Key Intelligence Question', brief.kiq], ['Bottom line', brief.bluf], ['Likelihood', brief.overallLikelihood?.replace(/-/g, ' ')], ['Confidence', brief.overallConfidence],
      ['What would reverse it', brief.reversalTrigger], ['Caveats', brief.caveats]].filter(entry => entry[1]);
    for (const [label, value] of said) lines.push('**' + label + ':** ' + value, '');
    lines.push('## Outline', '');
    for (const row of view.outline) {
      const indent = '  '.repeat(row.depth);
      lines.push(indent + '- **' + row.address.slice(2) + ' ' + row.title + '**');
      const facets = [row.role, row.epistemicStatus, row.confidence && row.confidence + ' confidence', row.likelihood?.replace(/-/g, ' '), ...(row.tags || []).map(tag => '#' + tag)].filter(Boolean);
      if (facets.length) lines.push(indent + '  _' + facets.join(' · ') + '_');
      if (row.note) lines.push(...row.note.split('\n').map(line => indent + '  ' + line));
      for (const ground of row.grounds || []) lines.push(indent + '  > "' + ground.quote + '" (' + ground.source + ' p.' + ground.page + ')');
    }
    if (view.links.length) lines.push('', '## Links', '', ...view.links.map(link => `- ${link.from} ${link.relation} ${link.to}${link.diagnostic ? ' (diagnostic)' : ''}${link.label ? ': ' + link.label : ''}`));
    if (view.methods.length) lines.push('', '## Methods');
    for (const run of view.methods) {
      lines.push('', '### ' + run.method + ' ' + run.name + (run.about ? ' (about ' + run.about + ')' : ''));
      for (const step of run.steps) lines.push('', '**' + step.step + '. ' + step.title + '**', '', step.response || '_Not answered._');
    }
    if (workspace.sources.length) lines.push('', '## Sources', '', ...workspace.sources.map((source, index) => '- D ' + (index + 1) + ' ' + source.name + ' (' + source.pages.length + ' p.)'));
    return { name: name + '.md', body: lines.join('\n') + '\n' };
  }
  serial(work) { const next = this.queue.then(work); this.queue = next.catch(() => {}); return next; }
  async save(workspace) {
    workspace.revision += 1; workspace.updatedAt = new Date().toISOString();
    await atomicJSON(this.file(workspace.id), workspace);
    this.onChange?.({ type: 'analysis.updated', id: workspace.id, revision: workspace.revision });
  }
  create(title) {
    return this.serial(async () => {
      const workspace = { id: randomUUID(), title: text(title || 'Untitled analysis', 'Title', 200, true).trim(), revision: 0, picture: true, outline: [], methods: [], sources: [] };
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  /** Start from what is already there without touching it. */
  copy(id, { title } = {}) {
    return this.serial(async () => {
      const from = await this.load(id);
      const workspace = { ...structuredClone(from), id: randomUUID(), title: text(title || ('Copy of ' + from.title).slice(0, 200), 'Title', 200, true).trim().slice(0, 200), revision: 0 };
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  /** A file made by export (JSON), brought back in as a new workspace. */
  import(value) {
    return this.serial(async () => {
      let given = value;
      if (typeof given === 'string') { try { given = JSON.parse(given); } catch { throw fail('That file is not an analysis export.'); } }
      const sound = given && typeof given === 'object' && typeof given.title === 'string' && ['outline', 'methods', 'sources'].every(key => Array.isArray(given[key]));
      if (!sound) throw fail('That file is not an analysis export.');
      const workspace = { ...structuredClone(given), id: randomUUID(), revision: 0, picture: given.picture !== false };
      delete workspace.owner;
      try { presentAnalysis(workspace); } catch { throw fail('That file is not an analysis export.'); }
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  checkpointFile(id) { this.file(id); return path.join(this.directory, id + '.checkpoints.json'); }
  async readCheckpoints(id) {
    try { return JSON.parse(await readFile(this.checkpointFile(id), 'utf8')); }
    catch (cause) { if (cause.code === 'ENOENT') return { next: 1, entries: [] }; throw cause; }
  }
  async checkpoints(id) {
    await this.load(id);
    return (await this.readCheckpoints(id)).entries.map(entry => ({ checkpoint: entry.n, label: entry.label, at: entry.at, revision: entry.snapshot.revision, items: outlineRows(entry.snapshot.outline).length, methods: entry.snapshot.methods.length, sources: entry.snapshot.sources.length }));
  }
  /** A saved state that can be returned to; the newest ten are kept. */
  checkpoint(id, label, { automatic = false } = {}) {
    return this.serial(async () => {
      const workspace = await this.load(id), saved = await this.readCheckpoints(id);
      const entry = { n: saved.next, label: text(label || 'Checkpoint ' + saved.next, 'Label', 200, true).trim(), at: new Date().toISOString(), ...(automatic ? { automatic } : {}), snapshot: workspace };
      if (automatic && saved.entries.at(-1)?.snapshot.revision === workspace.revision) return { checkpoint: saved.entries.at(-1).n };
      saved.next += 1; saved.entries = keepNewest([...saved.entries, entry]);
      await atomicJSON(this.checkpointFile(id), saved);
      return { checkpoint: entry.n, label: entry.label, revision: workspace.revision };
    });
  }
  /** Returns to a saved state, after saving the present one so the way back is not lost. */
  restore(id, number) {
    return this.serial(async () => {
      const current = await this.load(id), saved = await this.readCheckpoints(id);
      const entry = saved.entries.find(item => item.n === Number(number));
      if (!entry) throw fail('No checkpoint ' + number + '. Available: ' + (saved.entries.map(item => item.n + ' ' + item.label).join('; ') || 'none') + '.', 'ANALYSIS_CHECKPOINT', 404);
      saved.entries.push({ n: saved.next, label: 'Before returning to ' + entry.n, at: new Date().toISOString(), automatic: true, snapshot: current });
      saved.next += 1; saved.entries = keepNewest(saved.entries);
      await atomicJSON(this.checkpointFile(id), saved);
      const workspace = { ...structuredClone(entry.snapshot), id, revision: current.revision, picture: current.picture !== false };
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  delete(id) { return this.serial(async () => { await this.load(id); await rm(this.file(id), { force: true }); await rm(this.checkpointFile(id), { force: true }); this.undoable.delete(id); this.onChange?.({ type: 'analysis.updated', id, removed: true }); return { deleted: id }; }); }
  /** The last twenty changes can be undone while the app is running. Unchanged source text is held once. */
  remember(id, before) {
    const steps = this.undoable.get(id) || [], held = new Map((steps.at(-1)?.sources || []).map(source => [source.id, source.pages]));
    before.sources = before.sources.map(source => ({ ...source, pages: held.get(source.id) || source.pages }));
    this.undoable.set(id, [...steps, before].slice(-20));
  }
  undo(id) {
    return this.serial(async () => {
      const current = await this.load(id), steps = this.undoable.get(id) || [], before = steps.pop();
      if (!before) throw fail('There is nothing to undo. A checkpoint may hold the state you want.', 'ANALYSIS_UNDO');
      await this.save({ ...structuredClone(before), revision: current.revision });
      return { undone: true };
    });
  }
  apply(id, value) {
    return this.serial(async () => {
      const operation = Object.hasOwn(operations, value?.op) && operations[value.op];
      if (!operation) throw fail('Choose a supported analysis operation.');
      const workspace = await this.load(id), before = structuredClone(workspace);
      const result = operation(workspace, value) || {};
      await this.save(workspace);
      this.remember(id, before);
      return { ...result, revision: workspace.revision };
    });
  }
  async addSource(id, { name, content, pdf }) {
    const label = text(name, 'Source name', 200, true).trim();
    let pages;
    if (pdf) {
      pages = []; let startPage = 1, startChar = 0, total = 1, size = 0;
      let current = '';
      while (startPage !== null) {
        const read = await this.readPdf(pdf, { startPage, startChar, pageCount: 1 });
        total = read.totalPages;
        if (total > LIMITS.pages) throw fail(`Sources are limited to ${LIMITS.pages} pages. This PDF has ${total}.`);
        const part = read.pages[0]?.text || ''; current += part; size += part.length;
        if (size > LIMITS.sourceChars) throw fail('This source has too much text for one workspace. Split it.');
        if (read.nextPage !== startPage) { pages.push(current); current = ''; }
        startPage = read.nextPage; startChar = read.nextChar || 0;
      }
      if (!pages.some(page => page.trim())) throw fail('This PDF has no selectable text, so there is nothing to read.');
    } else {
      pages = splitPages(text(content, 'Source text', LIMITS.sourceChars, true));
      if (!pages.length || pages.length > LIMITS.pages) throw fail(`A source needs 1 to ${LIMITS.pages} pages of text.`);
    }
    return this.serial(async () => {
      const workspace = await this.load(id), before = structuredClone(workspace);
      if (workspace.sources.length >= LIMITS.sources) throw fail('This workspace has the maximum number of sources.');
      workspace.sources.push({ id: randomUUID(), name: label, pages });
      await this.save(workspace);
      this.remember(id, before);
      return { source: 'D ' + workspace.sources.length, pages: pages.length, revision: workspace.revision };
    });
  }
  async readSource(id, source, page = 1) {
    const { item, index } = findNumbered((await this.load(id)).sources, source, 'D', 'source');
    const value = item.pages[page - 1];
    if (value === undefined) throw fail(`${item.name} has pages 1 to ${item.pages.length}.`, 'ANALYSIS_ADDRESS', 404);
    return { source: 'D ' + (index + 1), name: item.name, page, pages: item.pages.length, text: value };
  }
  async searchSources(id, query) {
    const needle = text(query, 'Search text', 200, true).toLowerCase(), matches = [];
    (await this.load(id)).sources.forEach((source, index) => source.pages.forEach((page, at) => {
      const found = page.toLowerCase().indexOf(needle);
      if (found >= 0 && matches.length < 40) matches.push({ address: `D ${index + 1} P ${at + 1}`, excerpt: page.slice(Math.max(0, found - 160), found + needle.length + 160) });
    }));
    return { matches };
  }
}
