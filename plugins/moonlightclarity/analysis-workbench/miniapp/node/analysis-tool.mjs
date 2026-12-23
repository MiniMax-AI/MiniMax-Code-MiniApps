// From BLACKICE 3.0.9 (lib/analysis-tool.mjs), Apache-2.0, changed for this Mini App:
// - the tool is named `analysis`, gains `list`, and has no chat attachments or chat ownership
// - fields that do not exist are refused by name instead of being ignored
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { analysisPicture } from './analysis-picture.mjs';
import { searchMethods } from './analysis-store.mjs';
import { picturePng } from './picture-png.mjs';

// Said when a method run is complete, which is where a single pass would otherwise move on.
const AFTER_METHOD = 'This Structured Analytic Technique run is complete. Write every change it produced back into the outline (split claims, revise confidence/likelihood, add contradicting or diagnostic links, add new indicators or assumptions). Then check open/checks and decide whether a second complementary method (e.g. Key Assumptions Check, Devil\'s Advocacy, Premortem, or Indicators) is needed before finalizing the brief.';
const AFTER_CREATE = 'Pass this workspace ID with every later call. Next: link evidence to every hypothesis it bears on (batch them with links), run a method and answer every step, then open the workspace and work through calibration.gaps and checks before the final brief.';

const OUTLINE_ITEM_BASE_PROPERTIES = {
  title: { type: 'string' },
  note: { type: 'string' },
  role: { type: 'string', enum: ['key-judgment', 'hypothesis', 'alternative', 'evidence', 'assumption', 'indicator', 'collection-gap', 'claim', 'question', 'entity', 'event', 'constraint', 'mechanism', 'anomaly', 'counterfactual', ''] },
  epistemicStatus: { type: 'string', enum: ['given', 'observed', 'derived', 'assumed', 'contested', 'refuted', ''] },
  falsificationCriterion: { type: 'string' },
  confidence: { type: 'string', enum: ['low', 'medium', 'high', ''] },
  likelihood: { type: 'string', enum: ['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain', ''] },
  tags: { type: 'array', items: { type: 'string' } },
};

// Bounded non-recursive item schemas (no empty { type: 'object' } and no oneOf/anyOf)
// so Antigravity/Gemini functionDeclarations and MCP bridges preserve nested arrays intact.
const OUTLINE_LEAF_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: { ...OUTLINE_ITEM_BASE_PROPERTIES },
};

const OUTLINE_CHILD_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    ...OUTLINE_ITEM_BASE_PROPERTIES,
    children: { type: 'array', items: OUTLINE_LEAF_ITEM_SCHEMA, description: 'Nested grandchild items to create under this child item.' },
  },
};

const OUTLINE_TOP_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    ...OUTLINE_ITEM_BASE_PROPERTIES,
    children: { type: 'array', items: OUTLINE_CHILD_ITEM_SCHEMA, description: 'Nested child items to create under this item in one call.' },
  },
};

function parseJsonMaybe(value, depth = 0) {
  if (typeof value !== 'string' || depth >= 2) return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return value;
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'string' ? parseJsonMaybe(parsed, depth + 1) : parsed;
  } catch {
    return value;
  }
}

function normalizeArrayParam(value, { allowStringElements = false } = {}) {
  if (value === undefined || value === null) return value;
  const parsed = parseJsonMaybe(value);
  if (Array.isArray(parsed)) {
    return parsed.map(entry => parseJsonMaybe(entry));
  }
  if (parsed && typeof parsed === 'object') {
    return [parsed];
  }
  if (allowStringElements && typeof parsed === 'string' && parsed.trim()) {
    return [parsed];
  }
  return value;
}

function normalizeTagsParam(value) {
  if (value === undefined || value === null) return value;
  const parsed = parseJsonMaybe(value);
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed === 'string' && parsed.trim()) {
    return parsed.split(',').map(part => part.trim()).filter(Boolean);
  }
  return value;
}

function normalizeOutlineItem(raw, depth = 0) {
  const item = parseJsonMaybe(raw);
  if (!item || typeof item !== 'object' || Array.isArray(item) || depth > 8) return item;
  const out = { ...item };
  if (out.tags !== undefined) out.tags = normalizeTagsParam(out.tags);
  if (out.children !== undefined) {
    const kids = normalizeArrayParam(out.children);
    if (Array.isArray(kids)) out.children = kids.map(child => normalizeOutlineItem(child, depth + 1));
  }
  return out;
}

function normalizeBool(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * Normalize analysis tool inputs defensively so JSON-stringified arrays/objects or
 * singly-wrapped values produced by MCP bridges are parsed cleanly instead of dropped.
 */
export function normalizeAnalysisInput(rawInput) {
  const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? { ...rawInput } : {};
  if (input.diagnostic !== undefined) input.diagnostic = normalizeBool(input.diagnostic);
  if (input.tags !== undefined) input.tags = normalizeTagsParam(input.tags);
  if (input.items !== undefined) {
    const items = normalizeArrayParam(input.items);
    if (Array.isArray(items)) input.items = items.map(item => normalizeOutlineItem(item, 0));
  }
  if (input.links !== undefined) {
    const links = normalizeArrayParam(input.links);
    if (Array.isArray(links)) {
      input.links = links.map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        return entry.diagnostic !== undefined ? { ...entry, diagnostic: normalizeBool(entry.diagnostic) } : entry;
      });
    }
  }
  if (input.steps !== undefined) {
    const steps = normalizeArrayParam(input.steps, { allowStringElements: true });
    if (Array.isArray(steps)) input.steps = steps;
  }
  if (input.responses !== undefined) {
    const responses = normalizeArrayParam(input.responses);
    if (Array.isArray(responses)) input.responses = responses;
  }
  return input;
}

export const ANALYSIS_TOOL = {
  name: 'analysis',
  description: 'Build a calibrated intelligence assessment live in the Analysis Workbench Mini App (ICD-203 / Structured Analytic Techniques). Use only when the user explicitly asks for Analysis Workbench, requests a structured analysis method (such as a premortem or a key assumptions check), or asks to build or update a workspace that weighs evidence against several hypotheses. Do not use it for ordinary questions, comparisons, or document reading. Start with list, then create (new KIQ), copy (branch an existing assessment), or open (continue one), and pass its workspace ID afterwards. Addresses: "O 2.3" outline item, "M 1" method run, "D 1" source. Use brief for KIQ/BLUF/depth (triage|structured|icd203|adversarial)/confidence/likelihood/caveats; add (with role, confidence, likelihood, note, under) for decomposed judgments, competing hypotheses, evidence, assumptions, indicators, and collection gaps; link (supports/contradicts/diagnostic) for explicit argumentation; add_source + source_rate + ground for sourced evidence; and complementary methods (method_add + method_respond on EVERY step) matched to the target depth ontology. Open returns calibration (targetDepth, observedDepth, met, gaps) and checks. Picture shows the whole structure as an image.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['list', 'open', 'create', 'brief', 'add', 'edit', 'move', 'remove', 'methods', 'method_add', 'method_respond', 'method_remove', 'method_rename', 'method_step_edit', 'method_step_add', 'method_step_remove', 'method_library', 'method_save', 'rename', 'add_source', 'source_rate', 'read_source', 'search_sources', 'picture', 'copy', 'checkpoint', 'checkpoints', 'restore', 'facet', 'link', 'unlink', 'ground', 'unground'] },
    workspace: { type: 'string', description: 'Analysis ID or exact title. It can be left out only while there is a single analysis; otherwise the call is refused and lists what exists.' },
    kiq: { type: 'string', description: 'brief: Key Intelligence Question framing the assessment.' },
    frame: { type: 'string', description: 'brief: exact problem frame, scope boundaries, viewpoint, timing/state qualifiers, and any departures from familiar templates.' },
    bluf: { type: 'string', description: 'brief: Bottom Line Up Front—concise executive judgment synthesizing the assessment.' },
    depth: { type: 'string', enum: ['triage', 'structured', 'icd203', 'adversarial', ''], description: 'brief: calibrated analytical depth level from the 4-level ontology (triage=L1, structured=L2, icd203=L3 default, adversarial=L4). Empty resets to default.' },
    partitionType: { type: 'string', enum: ['exhaustive', 'competing', 'open', ''], description: 'brief: hypothesis partition structure (exhaustive=mutually exclusive complete case space, competing=rival explanations, open=exploratory).' },
    overallConfidence: { type: 'string', enum: ['low', 'medium', 'high', ''], description: 'brief: overall analytic confidence level (low, medium, high). Empty clears it.' },
    overallLikelihood: { type: 'string', enum: ['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain', ''], description: 'brief: overall ICD-203 estimative likelihood band. Empty clears it.' },
    reversalTrigger: { type: 'string', description: 'brief: the single sharpest observation, proof, or counterexample that would flip the BLUF.' },
    caveats: { type: 'string', description: 'brief: key assumptions, collection gaps, and conditions that would reverse the judgment.' },
    role: { type: 'string', enum: ['key-judgment', 'hypothesis', 'alternative', 'evidence', 'assumption', 'indicator', 'collection-gap', 'claim', 'question', 'entity', 'event', 'constraint', 'mechanism', 'anomaly', 'counterfactual', ''], description: 'facet or add: analytical role of the item. Empty clears it.' },
    epistemicStatus: { type: 'string', enum: ['given', 'observed', 'derived', 'assumed', 'contested', 'refuted', ''], description: 'facet or add: epistemic status distinguishing given/observed facts from derived steps, unverified assumptions, contested claims, and refuted branches. Empty clears it.' },
    falsificationCriterion: { type: 'string', description: 'facet or add: concrete observation, counterexample, or proof that would falsify this item.' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high', ''], description: 'facet or add: analytic confidence level. Empty clears it.' },
    likelihood: { type: 'string', enum: ['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain', ''], description: 'facet or add: ICD-203 estimative likelihood band. Empty clears it.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'facet or add: replaces the item\'s tags (up to 8 short words).' },
    reliability: { type: 'string', enum: ['A', 'B', 'C', 'D', 'E', 'F', ''], description: 'source_rate: Admiralty source reliability (A=completely reliable .. F=cannot be judged).' },
    credibility: { type: 'string', enum: ['1', '2', '3', '4', '5', '6', ''], description: 'source_rate: Admiralty information credibility (1=confirmed .. 6=cannot be judged).' },
    provenance: { type: 'string', description: 'source_rate: short note on source authorship, access, independence, and potential bias.' },
    to: { type: 'string', description: 'link and unlink: the other outline item. The item is address.' },
    relation: { type: 'string', enum: ['supports', 'contradicts', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to', 'falsifies', 'entails', 'causes', 'confounds', 'resolves'], description: 'link: how address bears on to (supports, contradicts, falsifies, entails, causes, confounds, qualifies, depends-on, derived-from, resolves, about, precedes, related-to). unlink: limit to this relation.' },
    weight: { type: 'string', enum: ['weak', 'moderate', 'strong', 'decisive', ''], description: 'link: diagnostic/evidential weight (weak, moderate, strong, decisive). Empty clears it.' },
    label: { type: 'string', description: 'checkpoint: what this state is. link: a few words on why.' },
    diagnostic: { type: 'boolean', description: 'link: true when this evidence separates the explanations rather than fitting all of them.' },
    links: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['address', 'to', 'relation'], properties: { address: { type: 'string' }, to: { type: 'string' }, relation: { type: 'string', enum: ['supports', 'contradicts', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to', 'falsifies', 'entails', 'causes', 'confounds', 'resolves'] }, weight: { type: 'string', enum: ['weak', 'moderate', 'strong', 'decisive', ''] }, diagnostic: { type: 'boolean' }, label: { type: 'string' } } }, description: 'link: batch-create multiple links in one call (strongly preferred over 1-by-1 link calls).' },
    quote: { type: 'string', description: 'ground: the exact words from the source page.' },
    checkpoint: { type: 'integer', minimum: 1, description: 'restore: the checkpoint number from checkpoints.' },
    title: { type: 'string', description: 'create, copy, rename, add, edit, add_source name, or custom method name.' },
    note: { type: 'string', description: 'Outline note, or the response for method_respond.' },
    items: { type: 'array', items: OUTLINE_TOP_ITEM_SCHEMA, description: 'add or create several siblings (with optional nested children) at once, with analytical roles, epistemicStatus, falsificationCriterion, confidence, likelihood, notes, and tags.' },
    address: { type: 'string', description: 'Outline item for edit, move, remove, facet, ground and unground; for link and unlink the item the relation starts from. An address such as O 2.1, or an exact title.' },
    under: { type: 'string', description: 'Parent item for add and move (omit for top level), or the item a method is about.' },
    position: { type: 'integer', minimum: 1 },
    path: { type: 'string', description: 'add_source: absolute path of a .pdf, .txt, .md, .csv, .tsv or .log file the user pointed you to. Its pages become citable.' },
    text: { type: 'string', description: 'add_source: the source text itself, for web pages and other material that is not a file.' },
    query: { type: 'string', description: 'methods or search_sources.' },
    methodId: { type: 'string', description: 'A catalog method to borrow from for method_add. Pass steps (and title) too to adapt it to this task; without steps you get its generic ones.' },
    steps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string' }, instructions: { type: 'string' }, response: { type: 'string' } } }, description: 'Steps for method_add: array of {title, instructions?, response?} objects to record a completed SAT in one call.' },
    responses: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['step', 'note'], properties: { step: { type: 'integer', minimum: 1 }, note: { type: 'string' } } }, description: 'method_respond: batch-answer multiple steps of a method in one call.' },
    method: { type: 'string', description: 'method_respond, method_remove, method_rename, method_step_edit, method_step_add, method_step_remove and method_save: the run, such as "M 1".' }, step: { type: 'integer', minimum: 1 },
    instructions: { type: 'string', description: 'method_step_edit: the guidance for that step.' },
    source: { type: 'string' }, page: { type: 'integer', minimum: 1 },
    branch: { type: 'string', description: 'picture only this outline branch, such as O 2.' },
  } },
};


const BRIEF = ['kiq', 'frame', 'bluf', 'depth', 'partitionType', 'overallConfidence', 'overallLikelihood', 'reversalTrigger', 'caveats'];
const reply = (value, images) => ({ text: JSON.stringify(value), images });
const refuse = (message, code) => ({ failed: true, code, text: message });

export function createAnalysisToolHandler({ store, signal }) {
  const guarded = new Set();
  const describe = list => list.length ? 'Existing: ' + list.map(item => `${item.title} (${item.id}; ${item.items} items, changed ${item.updatedAt.slice(0, 10)})`).join('; ') + '.' : 'None exist yet. Use create.';
  // Nothing is chosen for the model while there is a choice: it must not edit the wrong analysis.
  const resolve = async wanted => {
    const list = await store.list();
    const found = !wanted ? list : list.filter(item => item.id === wanted || item.title.toLowerCase() === String(wanted).trim().toLowerCase());
    if (found.length === 1) return found[0].id;
    throw Object.assign(Error((!wanted ? (list.length ? 'Say which analysis with workspace. ' : '') : found.length ? 'Several analyses have that title; use the ID. ' : 'No analysis matches. ') + describe(list)), { code: 'ANALYSIS_CHOOSE', status: 404 });
  };
  // New items are read back with their titles, so later calls use the address that was given and not a guessed one.
  const placed = async (id, added = []) => (await store.get(id)).outline.filter(item => added.some(address => item.address === address || item.address.startsWith(address + '.'))).map(item => item.address + ' ' + item.title.slice(0, 80));
  const create = async input => {
    const made = await store.create(input.title || input.kiq?.slice(0, 80));
    try {
      const brief = Object.fromEntries(BRIEF.filter(key => input[key] !== undefined).map(key => [key, input[key]]));
      if (Object.keys(brief).length) await store.apply(made.id, { op: 'brief', ...brief });
      const added = input.items?.length ? (await store.apply(made.id, { op: 'add', items: input.items })).added : undefined;
      const linked = input.links?.length ? (await store.apply(made.id, { op: 'link', links: input.links })).linked : undefined;
      guarded.add(made.id);
      return reply({ workspace: made.id, title: made.title, added, ...(added ? { placed: await placed(made.id, added) } : {}), linked, next: AFTER_CREATE });
    } catch (cause) {
      // Half an analysis is not left behind: the whole call can be corrected and sent again.
      await store.delete(made.id);
      throw cause;
    }
  };
  const addSource = async (id, input) => {
    const file = typeof input.path === 'string' && input.path ? input.path : null;
    if (!file) return reply(await store.addSource(id, { name: input.title, content: input.text }));
    if (!path.isAbsolute(file) || !/\.(pdf|txt|md|csv|tsv|log)$/i.test(file)) return refuse('Give the absolute path of a .pdf, .txt, .md, .csv, .tsv or .log file, or the text itself in text.', 'ANALYSIS_SOURCE_PATH');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return refuse('That file was not found.', 'ANALYSIS_SOURCE_PATH');
    if (info.size > 10 * 1024 * 1024) return refuse('That file is larger than 10 MB.', 'ANALYSIS_SOURCE_PATH');
    const data = await readFile(file), name = input.title || path.basename(file);
    return reply(await store.addSource(id, /\.pdf$/i.test(file) ? { name, pdf: data } : { name, content: data.toString('utf8') }));
  };
  return async rawInput => {
    try {
      const input = normalizeAnalysisInput(rawInput), { action } = input, fields = ANALYSIS_TOOL.inputSchema.properties;
      if (!fields.action.enum.includes(action)) return refuse('action is one of: ' + fields.action.enum.join(', ') + '.', 'ANALYSIS_INVALID');
      const unknown = Object.keys(input).filter(key => !Object.hasOwn(fields, key));
      if (unknown.length) return refuse('There is no field ' + unknown.join(', ') + '. Fields: ' + Object.keys(fields).join(', ') + '.', 'ANALYSIS_INVALID');
      if (action === 'list') return reply({ workspaces: await store.list() });
      if (action === 'methods') return reply(searchMethods(input.query));
      if (action === 'method_library') return reply({ methods: await store.library() });
      if (action === 'create') return await create(input);
      const id = await resolve(input.workspace);
      if (action === 'copy') { const made = await store.copy(id, { title: input.title }); guarded.add(made.id); return reply({ workspace: made.id, title: made.title, copiedFrom: id, items: made.outline.length }); }
      if (action === 'checkpoints') return reply({ checkpoints: await store.checkpoints(id) });
      if (action === 'checkpoint') return reply(await store.checkpoint(id, input.label));
      if (action === 'restore') return reply({ restored: input.checkpoint, revision: (await store.restore(id, input.checkpoint)).revision });
      // A method kept for later is saved with its steps, so it can be used again in any workspace.
      if (action === 'method_save') return reply(await store.saveMethod({ workspace: id, method: input.method, title: input.title }));
      if (action === 'open') {
        const view = await store.get(id);
        const untested = view.outline.filter(item => item.depth === 0 && !view.methods.some(run => run.about === item.address || run.about?.startsWith(item.address + '.'))).map(item => item.address);
        return reply({ ...view, ...(untested.length ? { untested } : {}) });
      }
      if (action === 'read_source') return reply(await store.readSource(id, input.source, input.page));
      if (action === 'search_sources') return reply(await store.searchSources(id, input.query));
      if (action === 'picture') {
        const view = await store.get(id);
        if (!view.picture) return refuse('The user has switched the picture off for this analysis. Use open for the text view.', 'ANALYSIS_PICTURE_OFF');
        const branch = input.branch && 'O ' + String(input.branch).replace(/^\s*O?\s*/i, '').trim();
        if (branch && !view.outline.some(item => item.address === branch)) return refuse('There is no item ' + branch + '.', 'ANALYSIS_ADDRESS');
        const { images, hidden, cut } = await picturePng(analysisPicture(view, { branch }), { signal });
        const notes = [cut && 'The picture is longer than what is shown. Picture one branch at a time.', hidden && 'Letters outside the Latin alphabet are drawn as dots; open has the text.'].filter(Boolean);
        return reply({ workspace: view.title, revision: view.revision, ...(notes.length ? { note: notes.join(' ') } : {}) }, images);
      }
      // What was there before the Agent's first change can be returned to.
      if (!guarded.has(id)) { guarded.add(id); await store.checkpoint(id, 'Before the Agent edited it', { automatic: true }); }
      if (action === 'add_source') return await addSource(id, input);
      const { action: _, workspace: __, ...value } = input;
      // A method is named by method; its number is also accepted where the model put it in another field.
      if (action.startsWith('method_') && action !== 'method_add' && !value.method) value.method = [input.address, input.methodId, input.title].find(entry => /^\s*M\s*\d+\s*$/i.test(String(entry ?? '')));
      const result = await store.apply(id, { ...value, op: action });
      if (action === 'method_respond') {
        const run = (await store.get(id)).methods[Number(/\d+/.exec(String(value.method))?.[0]) - 1];
        if (run?.steps.every(step => step.response.trim())) return reply({ ...result, next: AFTER_METHOD });
      }
      return reply(action === 'add' ? { ...result, placed: await placed(id, result.added) } : result);
    } catch (cause) {
      if (typeof cause.code === 'string' && Number.isInteger(cause.status)) return refuse(cause.message, cause.code);
      throw cause;
    }
  };
}
