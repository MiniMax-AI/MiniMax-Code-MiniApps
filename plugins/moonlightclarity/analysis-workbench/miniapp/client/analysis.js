// From BLACKICE 3.0.9 (public/next/workspaces/analysis.mjs), Apache-2.0, changed for this Mini App:
// - the Matrix view, link weights, source ratings, undo, and a layout for narrow pages are new
// - icons are built as elements and questions are asked in the page
// - edits name items by fixed ID, and the picture switch sits with the picture
// The Analysis tab: the user and the agent edit the same outline, methods and
// sources. Saved changes from either side appear here as they happen.
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== undefined));
  return node;
};
const parentOf = address => { const parts = address.slice(2).split('.'); parts.pop(); return parts.length ? 'O ' + parts.join('.') : undefined; };
const lastOf = address => Number(address.split('.').pop().replace('O ', ''));
// Colour names the section an item belongs to, and only its first item: colour on every row says nothing.
const BRANCH = ['#4fa8c4', '#a983dc', '#d99a4e', '#6cb47c', '#d97a8c', '#8d9ee0'];
const branchColor = address => BRANCH[(Number(address.slice(2).split('.')[0]) - 1) % BRANCH.length];
const branchOf = address => parentOf(address) ? 'var(--line)' : branchColor(address);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// The app draws its small icons as 24x24 strokes, the way the chat tree does.
const ICONS = {
  folder: 'M3 7h7l2 2h9v11H3z M3 7V4h6l2 3',
  folderPlus: 'M3 7h7l2 2h9v11H3z M3 7V4h6l2 3 M12 12v6 M9 15h6',
  plus: 'M12 5v14 M5 12h14',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13 M15.6 15.6 L20.5 20.5',
  minus: 'M5 12h14',
  close: 'M6 6l12 12 M18 6 6 18',
  check: 'M5 12l4 4L19 6',
  chevronRight: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronLeft: 'M15 6l-6 6 6 6',
  arrowUp: 'M12 19V5 M5 12l7-7 7 7',
  arrowLeft: 'M20 12H4 M10 6l-6 6 6 6',
  arrowRight: 'M4 12h16 M14 6l6 6-6 6',
  arrowDown: 'M12 5v14 M5 12l7 7 7-7',
  outdent: 'M20 5v14 M4 12h10 M10 8l-4 4 4 4',
  indent: 'M4 5v14 M20 12H10 M14 8l4 4-4 4',
  move: 'M3 8V6h6l2 2h10v11H3z M9 13h8 m-3-3 3 3-3 3',
  edit: 'M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z M14 6l4 4',
  archive: 'M3 7h18v3H3z M5 10v9h14v-9 M10 14h4',
  anchor: 'M12 13v8 M9.5 10.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0 M5 13a7 7 0 0 0 14 0',
  list: 'M4 6h16 M4 12h16 M4 18h10',
  panel: 'M3 5h18v14H3z M15 5v14',
  link: 'M10.5 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.6 1.6 M13.5 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.6-1.6'
};
const NS = 'http://www.w3.org/2000/svg';
const icon = (name, size = 16) => {
  const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
  path.setAttribute('d', ICONS[name] || '');
  svg.append(path);
  return svg;
};
// The same hues as BLACKICE, mixed toward the text colour so a small label reads in either theme.
const tone = colour => `color-mix(in oklab, ${colour} var(--tone), rgb(var(--ink)))`;

export function createAnalysisWorkspace({ mount, api, events, notify = () => {}, ask, onAsk, footer }) {
  const remembered = key => { try { return localStorage.getItem('analysis-workbench-' + key); } catch { return null; } };
  const remember = (key, value) => { try { localStorage.setItem('analysis-workbench-' + key, value); } catch { /* a private window may refuse to keep it */ } };
  let view = null, list = [], selected = null, side = 'item', stale = false, focusAfter = null, sourcePage = null, mode = remembered('view') || 'report', latest = 0, zoom = 1, allLinks = false, methodQuery = '', presetTimer = 0, findQuery = '', findIndex = -1, keep = null;
  // A workspace of a hundred items is written for the model to read; a human needs a scannable one.
  const readDensity = () => { try { return localStorage.getItem('next-analysis-density') === 'full' ? 'full' : 'condensed'; } catch { return 'condensed'; } };
  let density = readDensity();
  const folded = new Set(), closed = new Set();
  let organization = { revision: 0, folders: [] }, naming = null, moving = null;

  const button = (text, props = {}) => el('button', { type: 'button', textContent: text, ...props });
  const iconButton = (name, label, props = {}) => {
    const node = button('', props);
    node.append(icon(name));
    node.setAttribute('aria-label', label);
    node.title = label;
    return node;
  };
  const iconLabel = (name, label) => {
    const span = el('span', { className: 'next-analysis-iconlabel' });
    span.append(icon(name));
    span.append(document.createTextNode(label));
    return span;
  };
  const iconTextButton = (name, label, props = {}) => { const node = button('', props); node.append(iconLabel(name, label)); return node; };
  // A field that grows with its text, so a long line wraps onto the next line instead of being cut off.
  const autogrow = (node, cap = 0) => {
    const fit = () => {
      if (!node.isConnected) return;
      node.style.height = 'auto';
      const wanted = node.scrollHeight + 2;
      node.style.height = wanted + 'px';
      node.style.overflowY = cap && wanted > cap ? 'auto' : 'hidden';
    };
    node.addEventListener('input', fit);
    node._fit = fit;
    requestAnimationFrame(fit);
    return fit;
  };
  const list_ = el('nav', { className: 'next-analysis-list', ariaLabel: 'Analyses' });
  const newButton = iconTextButton('plus', 'New', { title: 'New analysis', id: 'next-analysis-new', className: 'next-primary' });
  const folderButton = iconTextButton('folderPlus', 'Folder', { title: 'New folder', id: 'next-analysis-new-folder' });
  const exportMarkdown = el('a', { textContent: 'Save as Markdown', download: '' }), exportJson = el('a', { textContent: 'Save as JSON (with source text)', download: '' });
  const undoButton = button('Undo the last change', { id: 'next-analysis-undo' }), copyMarkdown = button('Copy as Markdown', { id: 'next-analysis-copy-markdown' });
  const saveCheckpoint = button('Save checkpoint', { id: 'next-analysis-checkpoint' }), duplicate = button('Duplicate', { id: 'next-analysis-duplicate' });
  const importFile = el('input', { type: 'file', accept: '.json,application/json', hidden: true, id: 'next-analysis-import' });
  const importButton = button('Import file…', { id: 'next-analysis-import-button' }), restoreList = el('div', { className: 'next-analysis-restore' });
  const exportMenu = el('details', { className: 'next-analysis-export' }, el('summary', { textContent: 'File' }), el('div', {}, undoButton, saveCheckpoint, restoreList, duplicate, importButton, importFile, el('hr'), copyMarkdown, exportMarkdown, exportJson));
  const titleInput = el('textarea', { className: 'next-analysis-title', id: 'next-analysis-title', ariaLabel: 'Workspace title', maxLength: 200, rows: 1 });
  titleInput.dataset.focus = 'workspace-title';
  autogrow(titleInput);
  const counts = el('span', { className: 'next-analysis-counts' });
  const reportButton = button('Report', { id: 'next-analysis-report', title: 'Intelligence Assessment report view' });
  const mapButton = button('Map', { id: 'next-analysis-map' }), outlineButton = button('Outline', { id: 'next-analysis-outline-view' });
  const matrixButton = button('Matrix', { id: 'next-analysis-matrix', title: 'Every piece of evidence against every hypothesis' });
  const pictureButton = button('Picture', { id: 'next-analysis-picture', title: 'The whole analysis in one picture' });
  const densityButtons = {
    condensed: button('Condensed', { id: 'next-analysis-density-condensed', title: 'One line per item: notes clipped, markers kept' }),
    full: button('Full', { id: 'next-analysis-density-full', title: 'Every note and marker shown' })
  };
  const expandAllButton = button('Expand all', { id: 'next-analysis-expand-all', title: 'Open every branch at once' });
  const collapseAllButton = button('Collapse all', { id: 'next-analysis-collapse-all', title: 'Fold every branch away' });
  const askButton = button('Ask in chat', { className: 'next-primary', id: 'next-analysis-ask', hidden: !onAsk, title: 'Put this analysis in the chat input' });
  const railButton = iconButton('list', 'Show the list of analyses', { className: 'next-analysis-railtoggle', onclick: () => root.classList.toggle('show-rail') });
  const panelButton = iconButton('panel', 'Show or hide the details panel', { className: 'next-analysis-sidetoggle', onclick: () => root.classList.toggle('show-side') });
  const sees = el('input', { type: 'checkbox', id: 'next-analysis-sees' });
  const seesLabel = el('label', { className: 'next-analysis-sees', title: 'Switch off to compare how the Agent does without the picture' }, sees, 'Agent can see it');
  const report = el('div', { className: 'next-analysis-report' });
  const map = el('div', { className: 'next-analysis-map' });
  const outline = el('div', { className: 'next-analysis-outline' });
  const matrix = el('div', { className: 'next-analysis-matrix' });
  const picture = el('div', { className: 'next-analysis-picture' });
  const addTop = iconTextButton('plus', 'Add item', { id: 'next-analysis-add', className: 'next-analysis-add' });
  const findInput = el('input', { className: 'next-field next-analysis-find', type: 'search', placeholder: 'Find an item', id: 'next-analysis-find', ariaLabel: 'Find an item in this workspace' });
  const findCount = el('span', { className: 'next-help next-analysis-findcount' });
  const findBox = el('div', { className: 'next-analysis-findbox' }, findInput, findCount);
  const zoomTo = next => { zoom = Math.min(1.6, Math.max(0.4, next)); map.style.zoom = zoom; zoomLevel.textContent = Math.round(zoom * 100) + '%'; };
  const zoomLevel = button('100%', { title: 'Reset zoom', onclick: () => zoomTo(1) });
  const zoomBar = el('div', { className: 'next-analysis-zoom', role: 'group', ariaLabel: 'Map zoom' },
    iconTextButton('link', 'Links', { title: 'Show every link, not just the selected item\'s', id: 'next-analysis-all-links', onclick: event => { allLinks = !allLinks; event.currentTarget.setAttribute('aria-pressed', String(allLinks)); drawLinks(); } }),
    iconButton('minus', 'Zoom out', { title: 'Zoom out', ariaLabel: 'Zoom out', onclick: () => zoomTo(zoom - 0.15) }), zoomLevel, iconButton('plus', 'Zoom in', { title: 'Zoom in', ariaLabel: 'Zoom in', onclick: () => zoomTo(zoom + 0.15) }));
  const sideBody = el('div', { className: 'next-analysis-side-body' });
  const savedBox = el('div', { className: 'next-analysis-saved' });
  const presetOverlay = el('div', { className: 'next-analysis-presets', hidden: true, role: 'dialog', ariaLabel: 'Structured Analytic Techniques' });
  const sideTab = (name, label) => button(label, { onclick: () => { side = name; drawSide(); } });
  const tabs = { item: sideTab('item', 'Item'), methods: sideTab('methods', 'SATs'), sources: sideTab('sources', 'Sources'), gaps: sideTab('gaps', 'Tradecraft') };
  const empty = el('div', { className: 'next-analysis-empty' },
    el('h2', { textContent: 'Intelligence Analysis Workbench' }),
    el('p', { textContent: 'Frame the Key Intelligence Question, weigh competing hypotheses against sourced evidence, run Structured Analytic Techniques, and synthesize calibrated Key Judgments.' }),
    button('New intelligence assessment', { className: 'next-primary', onclick: () => newButton.click() }));
  const foot = el('div', { className: 'next-analysis-foot' }, zoomBar);
  const densityGroup = el('div', { className: 'next-analysis-switch next-analysis-density', role: 'group', ariaLabel: 'Detail' }, densityButtons.condensed, densityButtons.full);
  const foldsGroup = el('div', { className: 'next-analysis-switch next-analysis-folds', role: 'group', ariaLabel: 'Branches' }, expandAllButton, collapseAllButton);
  const main = el('div', { className: 'next-analysis-main' },
    el('header', { className: 'next-analysis-head' },
      el('div', { className: 'next-analysis-head-top' },
        railButton,
        el('div', { className: 'next-analysis-heading' }, titleInput, counts),
        el('div', { className: 'next-analysis-head-actions' },
          exportMenu, askButton, panelButton)),
      el('div', { className: 'next-analysis-head-bar' },
        el('div', { className: 'next-analysis-switch', role: 'group', ariaLabel: 'View' }, reportButton, mapButton, outlineButton, matrixButton, pictureButton),
        densityGroup,
        foldsGroup,
        findBox,
        seesLabel,
        addTop)),
    el('div', { className: 'next-analysis-canvas' }, report, map, outline, matrix, picture, foot));
  const sideHead = el('div', { className: 'next-analysis-sidehead' });
  const panel = el('aside', { className: 'next-analysis-side' },
    el('div', { className: 'next-analysis-tabs' }, tabs.item, tabs.methods, tabs.sources, tabs.gaps, iconButton('close', 'Close the details panel', { className: 'next-analysis-sideclose', onclick: () => root.classList.remove('show-side') })), sideHead, sideBody);
  const root = el('div', { className: 'next-analysis' },
    el('div', { className: 'next-analysis-rail' }, el('div', { className: 'next-analysis-rail-head' }, newButton, folderButton), list_, footer ?? null), el('div', { className: 'next-analysis-scrim', onclick: () => root.classList.remove('show-rail') }), main, panel, presetOverlay, empty);
  mount.replaceChildren(root);
  requestAnimationFrame(() => titleInput._fit?.());
  root.classList.toggle('condensed', density === 'condensed');
  for (const [name, control] of Object.entries(densityButtons)) control.setAttribute('aria-pressed', String(density === name));

  const fail = error => notify(error.message || String(error), true);
  // Saving rebuilds the panel, so the field the user was in is put back with the caret at the end.
  const focusBack = key => {
    if (!key) return;
    const node = mount.querySelector('[data-focus="' + key + '"]');
    if (!node) return;
    node.focus();
    if (typeof node.setSelectionRange !== 'function' || node.value === undefined) return;
    const end = String(node.value).length;
    try { node.setSelectionRange(end, end); } catch { /* not every field holds a caret */ }
  };
  const fixed = value => {
    const item = address => view.outline.find(entry => entry.address === address)?.id ?? address;
    const named = { ...value };
    for (const key of ['address', 'to', 'under']) if (named[key] !== undefined) named[key] = item(named[key]);
    if (named.method !== undefined) named.method = view.methods.find(run => run.method === named.method)?.id ?? named.method;
    if (named.source !== undefined) named.source = view.sources.find(source => source.source === named.source)?.id ?? named.source;
    return named;
  };
  const op = async (value, keep) => {
    try { const result = await api('/api/analysis/' + view.id + '/ops', 'POST', fixed(value)); await load(view.id); focusBack(keep); return result; }
    catch (error) { fail(error); if (keep) stale = true; else await load(view.id, true); return null; }
  };

  async function load(id, force = false) {
    const turn = ++latest;
    try {
      const listed = await api('/api/analysis');
      list = listed.workspaces; organization = listed.folderOrganization || organization;
      if (turn === latest) drawList();
      const wanted = list.find(item => item.id === id)?.id || list[0]?.id;
      const next = wanted ? await api('/api/analysis/' + wanted) : null;
      if (turn !== latest) return;
      // The saved-change event and this reply often carry the same revision; drawing twice would drop focus.
      if (!force && next && next.id === view?.id && next.revision === view.revision) return;
      if (next && next.id === view?.id) {
        // The selection and the folded branches follow their items when either side moves them.
        const now = new Map(next.outline.map(item => [item.id, item.address])), then = new Map(view.outline.map(item => [item.address, item.id]));
        if (selected && !focusAfter && then.has(selected)) selected = now.get(then.get(selected)) ?? null;
        const moved = [...folded].map(address => now.get(then.get(address))).filter(Boolean);
        folded.clear(); for (const address of moved) folded.add(address);
      }
      if (next?.id !== view?.id) {
        selected = null; sourcePage = null; folded.clear(); root.classList.remove('show-rail');
        // A long workspace opens with its sections named and their contents folded away.
        for (const item of next?.outline || []) if (item.depth === 0 && item.children && next.outline.length > 24) folded.add(item.address);
        if (next) remember('open', next.id);
      }
      view = next; draw();
    } catch (error) { fail(error); }
  }

  async function addItem(under, position) {
    // Claim the focus target before any redraw: an added item takes the next free position.
    const siblings = view.outline.filter(item => parentOf(item.address) === under).length;
    focusAfter = (under ? under + '.' : 'O ') + Math.min(position ?? siblings + 1, siblings + 1);
    selected = focusAfter; side = 'item';
    if (under) folded.delete(under);
    if (!await op({ op: 'add', title: 'New item', under, position })) focusAfter = null;
  }

  function select(address) {
    selected = address; side = 'item';
    for (const node of mount.querySelectorAll('[data-address]')) node.classList.toggle('selected', node.dataset.address === address);
    if (mode !== 'outline') root.classList.add('show-side');
    drawSide(); drawLinks(); fitFields();
  }
  function reveal(address) {
    if (!address) return;
    let unfolded = false;
    for (let up = parentOf(address); up; up = parentOf(up)) {
      if (folded.delete(up)) unfolded = true;
    }
    selected = address;
    if (unfolded && mode !== 'picture') drawMain();
    select(address);
    requestAnimationFrame(() => ({ map, outline, matrix, report })[mode]?.querySelector('[data-address="' + address + '"]')?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }));
  }

  const hidden = address => { for (let up = parentOf(address); up; up = parentOf(up)) if (folded.has(up)) return true; return false; };
  const matches = item => {
    const term = findQuery.trim().toLowerCase();
    if (!term) return true;
    return String(item.title || '').toLowerCase().includes(term)
      || String(item.note || '').toLowerCase().includes(term)
      || item.address.slice(2).toLowerCase().includes(term);
  };
  // A found item keeps its place: the way down to it stays, so a match is never shown out of context.
  const keepPaths = () => {
    if (!findQuery.trim()) return null;
    const kept = new Set();
    for (const item of view.outline) if (matches(item)) { kept.add(item.address); for (let up = parentOf(item.address); up; up = parentOf(up)) kept.add(up); }
    return kept;
  };
  // Open a method run from the item it tests, and the item from the run.
  const openRun = run => {
    if (run.about) reveal(run.about);
    side = 'methods'; root.classList.add('show-side');
    drawSide();
    requestAnimationFrame(() => sideBody.querySelector('[data-run="' + run.method + '"]')?.scrollIntoView({ block: 'center' }));
  };
  // A field that has just been shown has to be measured again before it can be sized.
  const fitFields = () => requestAnimationFrame(() => { for (const node of mount.querySelectorAll('textarea')) node._fit?.(); });
  const fold = address => { folded.has(address) ? folded.delete(address) : folded.add(address); drawMain(); };
  const runsAbout = address => view.methods.filter(run => run.about === address);

  const ROLE_COLOR = { 'key-judgment': '#2563eb', hypothesis: '#8a5cc4', alternative: '#7c3aed', evidence: '#3f8f5b', assumption: '#b9772f', indicator: '#0891b2', 'collection-gap': '#dc2626', claim: '#2f7d95', question: '#c0392b', entity: '#5570c9', event: '#7f8c8d', constraint: '#7f8c8d', mechanism: '#2f7d95', anomaly: '#d97706', counterfactual: '#8a5cc4' };
  const LIKELIHOOD_LABELS = [['', 'Likelihood'], ['almost-no-chance', 'Almost no chance'], ['very-unlikely', 'Very unlikely'], ['unlikely', 'Unlikely'], ['roughly-even', 'Roughly even'], ['likely', 'Likely'], ['very-likely', 'Very likely'], ['almost-certain', 'Almost certain']];
  const RELATION_COLOR = { supports: '#2e8b57', contradicts: '#c0392b', falsifies: '#c0392b', entails: '#2e8b57', qualifies: '#b9772f', 'depends-on': '#5570c9', 'derived-from': '#8a5cc4' };
  const titleOf = address => view.outline.find(item => item.address === address)?.title || address;
  const linksOf = address => (view.links || []).filter(link => link.from === address || link.to === address);

  const chipWithIcon = (name, text, title) => {
    const chip = el('span', { className: 'next-analysis-chip', title });
    chip.append(icon(name, 12));
    chip.append(document.createTextNode(' ' + text));
    return chip;
  };

  function chips(item) {
    const marks = [];
    if (item.role || item.confidence || item.likelihood) {
      const parts = [item.role, item.confidence ? item.confidence + ' conf.' : '', item.likelihood ? item.likelihood.replace(/-/g, ' ') : ''].filter(Boolean);
      const chip = el('span', { className: 'next-analysis-chip', textContent: parts.join(' · ') });
      if (item.role && ROLE_COLOR[item.role]) chip.style.borderColor = chip.style.color = tone(ROLE_COLOR[item.role]);
      marks.push(chip);
    }
    if (item.grounds?.length) marks.push(chipWithIcon('anchor', item.grounds.length, 'Anchored to a source quote'));
    const links = linksOf(item.address).length;
    if (links) marks.push(chipWithIcon('link', links, 'Links'));
    return [...marks, ...runsAbout(item.address).map(run => {
      const done = run.steps.filter(step => step.response).length;
      // The method and the item it tests are one loop: each end reaches the other.
      const chip = el('button', { type: 'button', className: 'next-analysis-chip next-analysis-methodchip', title: 'Open the method ' + run.name, textContent: `${run.name} ${done}/${run.steps.length}` });
      chip.onclick = event => { event.stopPropagation(); openRun(run); };
      return chip;
    })];
  }

  function actions(item) {
    const index = lastOf(item.address), parent = parentOf(item.address);
    const move = (under, position) => op({ op: 'move', address: item.address, under, position });
    const act = (name, help, action, disabled = false) => iconButton(name, help + ' ' + item.address, { onclick: event => { event.stopPropagation(); action(); }, disabled });
    return {
      indent: () => index > 1 && move(item.address.replace(/\d+$/, String(index - 1)), undefined),
      outdent: () => parent && move(parentOf(parent), lastOf(parent) + 1),
      buttons() {
        return [
          act('plus', 'Add child to', () => addItem(item.address)),
          act('arrowUp', 'Move up', () => move(parent, index - 1), index === 1),
          act('arrowDown', 'Move down', () => move(parent, index + 1)),
          act('outdent', 'Outdent', this.outdent, !parent),
          act('indent', 'Indent', this.indent, index === 1),
          act('close', 'Remove', () => (item.children ? ask(`Remove ${item.address.slice(2)} ${item.title} and the items under it?`, 'Remove') : Promise.resolve(true)).then(yes => yes && op({ op: 'remove', address: item.address })))];
      }
    };
  }

  function fields(item, compact) {
    const index = lastOf(item.address), parent = parentOf(item.address), moves = actions(item);
    const titleKey = (compact ? 'row-title:' : 'panel-title:') + item.address;
    const noteKey = (compact ? 'row-note:' : 'panel-note:') + item.address;
    const title = el('textarea', { className: 'next-analysis-item-title', value: item.title, rows: 1, maxLength: 500, ariaLabel: item.address + ' title' });
    title.dataset.focus = titleKey;
    title.onchange = () => title.value.trim() && op({ op: 'edit', address: item.address, title: title.value }, titleKey);
    title.onkeydown = event => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); addItem(parent, index + 1); }
      else if (event.key === 'Tab' && !event.shiftKey && index > 1 && compact) { event.preventDefault(); moves.indent(); }
      else if (event.key === 'Tab' && event.shiftKey && parent && compact) { event.preventDefault(); moves.outdent(); }
    };
    autogrow(title);
    const noteRows = compact ? (density === 'condensed' ? 1 : 2) : Math.min(density === 'condensed' ? 6 : 22, Math.max(6, Math.ceil(item.note.length / 36)));
    const note = el('textarea', { className: 'next-analysis-note', value: item.note, rows: noteRows,
      placeholder: compact ? 'Note' : 'What is observed, and what supports or cuts against it', ariaLabel: item.address + ' note' });
    note.dataset.focus = noteKey;
    note.onchange = () => op({ op: 'edit', address: item.address, note: note.value }, noteKey);
    // In the outline a note is read, not scrolled: it opens to its own length.
    if (compact) autogrow(note, 340);
    if (focusAfter === item.address && (compact || mode !== 'outline')) queueMicrotask(() => { title.focus(); title.select(); focusAfter = null; });
    return { title, note, moves };
  }

  function row(item) {
    const { title, note, moves } = fields(item, true);
    title.onfocus = note.onfocus = () => { if (selected !== item.address) select(item.address); };
    const node = el('div', { className: 'next-analysis-item' },
      // While a search is on, a branch is shown open, so it is not offered as something to fold.
      item.children && !keep ? iconButton(folded.has(item.address) ? 'chevronRight' : 'chevronDown', 'Fold ' + item.address, { className: 'next-analysis-fold', onclick: () => fold(item.address) }) : el('span', { className: 'next-analysis-dot' }),
      el('span', { className: 'next-analysis-address', textContent: item.address.slice(2) }),
      el('div', { className: 'next-analysis-text' }, title, note, el('div', { className: 'next-analysis-chips' }, ...chips(item))),
      el('div', { className: 'next-analysis-actions' }, ...moves.buttons()));
    node.dataset.address = item.address;
    node.classList.toggle('selected', selected === item.address);
    node.classList.toggle('match', Boolean(findQuery.trim()) && matches(item));
    node.style.marginLeft = item.depth * 22 + 'px';
    node.style.setProperty('--branch', branchOf(item.address));
    return node;
  }
  function card(item) {
    const node = el('div', { className: 'next-analysis-node', tabIndex: 0, role: 'button', ariaLabel: item.address + ' ' + item.title },
      el('div', { className: 'next-analysis-nodehead' },
        el('span', { className: 'next-analysis-address', textContent: item.address.slice(2) }),
        el('strong', { textContent: item.title })),
      item.note ? el('p', { textContent: item.note }) : null,
      el('div', { className: 'next-analysis-chips' }, ...chips(item)));
    node.dataset.address = item.address;
    node.classList.toggle('selected', selected === item.address);
    node.classList.toggle('match', Boolean(findQuery.trim()) && matches(item));
    node.classList.toggle('thin', !item.note && !item.children && !runsAbout(item.address).length);
    node.onclick = () => select(item.address);
    node.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(item.address); } };
    const children = view.outline.filter(child => parentOf(child.address) === item.address && (!keep || keep.has(child.address)));
    const toggle = children.length ? (() => {
      const node = iconButton(folded.has(item.address) ? 'chevronRight' : 'chevronDown', 'Fold ' + item.address + ', ' + plural(children.length, 'item'), { className: 'next-analysis-fold', onclick: () => fold(item.address) });
      node.append(el('span', { className: 'next-analysis-foldcount', textContent: String(children.length) }));
      return node;
    })() : null;
    const branch = el('div', { className: 'next-analysis-branch' }, node, toggle,
      children.length && !folded.has(item.address) ? el('div', { className: 'next-analysis-children' }, ...children.map(card)) : null);
    branch.style.setProperty('--branch', branchOf(item.address));
    return branch;
  }
  function drawMap() {
    keep = keepPaths();
    const top = view.outline.filter(item => item.depth === 0 && (!keep || keep.has(item.address)));
    map.replaceChildren(el('div', { className: 'next-analysis-branch' },
      top.length ? el('div', { className: 'next-analysis-children top' }, ...top.map(card))
        : el('p', { className: 'next-help next-analysis-emptyhint', textContent: 'Nothing to map yet. Add what you observe, then test each branch with a method.' })));
    drawLinks();
  }
  // Links are drawn for the selected item (or all of them on request) so the map stays quiet.
  function drawLinks() {
    map.querySelector('.next-analysis-links')?.remove();
    if (mode !== 'map' || !view) return;
    const shown = (view.links || []).filter(link => allLinks || link.from === selected || link.to === selected);
    if (!shown.length) return;
    const place = node => { let x = 0, y = 0, at = node; while (at && at !== map) { x += at.offsetLeft; y += at.offsetTop; at = at.offsetParent; } return { x, y, w: node.offsetWidth, h: node.offsetHeight }; };
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'next-analysis-links'); svg.setAttribute('width', map.scrollWidth); svg.setAttribute('height', map.scrollHeight);
    for (const link of shown) {
      const from = map.querySelector(`[data-address="${link.from}"]`), to = map.querySelector(`[data-address="${link.to}"]`);
      if (!from || !to) continue;
      const a = place(from), b = place(to), colour = RELATION_COLOR[link.relation] || '#8a98a3';
      const sameColumn = Math.abs(a.x - b.x) < 24, forward = b.x > a.x + 24;
      const sx = sameColumn || forward ? a.x + a.w : a.x, sy = a.y + a.h / 2, ex = sameColumn ? b.x + b.w : forward ? b.x : b.x + b.w, ey = b.y + b.h / 2;
      const bend = sameColumn ? 70 : 60 * (forward ? 1 : -1);
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', `M ${sx} ${sy} C ${sx + bend} ${sy}, ${ex - (sameColumn ? -70 : bend)} ${ey}, ${ex} ${ey}`);
      path.setAttribute('fill', 'none'); path.setAttribute('stroke', colour); path.setAttribute('stroke-width', link.diagnostic ? '2.6' : '1.6');
      if (!link.diagnostic) path.setAttribute('stroke-dasharray', '5 4');
      const dot = document.createElementNS(NS, 'circle'); dot.setAttribute('cx', ex); dot.setAttribute('cy', ey); dot.setAttribute('r', 4); dot.setAttribute('fill', colour);
      const tip = document.createElementNS(NS, 'title'); tip.textContent = `${link.from} ${link.relation} ${link.to}${link.label ? ': ' + link.label : ''}`;
      path.append(tip); svg.append(path, dot);
    }
    map.prepend(svg);
  }

  function drawOutline() {
    keep = keepPaths();
    // While a search is on, a folded branch opens: what was found is shown where it lives.
    outline.replaceChildren(...view.outline.filter(item => keep ? keep.has(item.address) : !hidden(item.address)).map(row));
    if (!view.outline.length) outline.append(el('p', { className: 'next-help', textContent: 'Nothing here yet. Add what you observe; Enter adds another item and Tab nests it.' }));
    fitFields();
  }

  function drawItem() {
    const item = view.outline.find(entry => entry.address === selected);
    if (!item) {
      sideHead.replaceChildren(el('strong', { textContent: 'This workspace' }), el('span', { className: 'next-help', textContent: 'Nothing selected' }));
      sideBody.replaceChildren(workspaceOverview());
      return;
    }
    const { title, note, moves } = fields(item, false);
    // In the outline view the row is where typing starts; the panel must not take the focus from it.
    const runs = runsAbout(item.address);
    const parent = parentOf(item.address);
    sideHead.replaceChildren(
      el('span', { className: 'next-analysis-address', textContent: 'Item ' + item.address.slice(2) }),
      parent ? button(parent.slice(2) + ' ' + titleOf(parent), { className: 'next-analysis-parent', title: 'Select ' + parent, onclick: () => reveal(parent) }) : el('span', { className: 'next-help', textContent: 'Top level' }));
    sideBody.replaceChildren(
      title, note,
      el('div', { className: 'next-analysis-moves' }, ...moves.buttons()),
      ...structure(item),
      el('h4', { textContent: 'Methods' }),
      runs.length
        ? el('div', { className: 'next-analysis-runlist' }, ...runs.map(run => el('button', { className: 'next-analysis-result', title: 'Open ' + run.name, onclick: () => openRun(run) },
          el('strong', { textContent: run.method + ' ' + run.name }), el('span', { className: 'next-help', textContent: methodProgress(run) }))))
        : el('p', { className: 'next-help', textContent: 'No method has been run on this item yet.' }),
      button('Test with a method', { className: 'next-analysis-primary', title: 'Choose a method to run against this item', onclick: () => openPresets() }));
  }

  const methodProgress = run => run.steps.filter(step => step.response).length + ' of ' + run.steps.length + ' steps answered';

  function workspaceOverview() {
    const facts = [['Items', view.outline.length], ['Methods', view.methods.length], ['Sources', view.sources.length], ['Links', view.links?.length || 0], ['Gaps', view.checks?.length || 0], ['Untested', untestedBranches().length]];
    return el('div', { className: 'next-analysis-overview' },
      el('p', { className: 'next-help', textContent: 'Select an item to edit it, add under it, or test it with a method.' }),
      el('dl', { className: 'next-analysis-facts' }, ...facts.map(([label, value]) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: String(value) })))),
      el('h4', { textContent: 'Next' }),
      el('div', { className: 'next-analysis-next' },
        button('Add an item', { onclick: () => addItem(undefined) }),
        button('Test with a method', { onclick: () => openPresets() }),
        button('Add a source', { onclick: () => { side = 'sources'; drawSide(); } })));
  }
  /** The methods the user keeps for later: saved from a run, or written from scratch. */
  async function drawSaved() {
    try {
      const library = await api('/api/analysis-methods');
      savedBox.replaceChildren(...(library.methods.length ? library.methods.map(method => el('div', { className: 'next-analysis-savedrow' },
        el('strong', { textContent: method.name || 'Untitled method' }),
        el('span', { className: 'next-help', textContent: method.steps + ' steps' }),
        iconTextButton('plus', 'Add', { title: 'Add this method to the workspace', onclick: () => api('/api/analysis-methods/' + method.id + '/use', 'POST', { workspace: view.id }).then(() => load(view.id, true)).catch(fail) }),
        iconButton('close', 'Remove ' + (method.name || 'this method'), { title: 'Remove it from your library', onclick: () => api('/api/analysis-methods/' + method.id, 'DELETE').then(() => drawSaved()).catch(fail) }))) : [el('p', { className: 'next-help', textContent: 'Methods you keep for later are held here.' })]));
    } catch (error) { fail(error); }
  }

  /** A preset is a structured set of questions. It is a starting point, not a form to complete. */
  function runCard(run) {
    const name = el('textarea', { className: 'next-analysis-runname', value: run.name, rows: 1, placeholder: 'Name this method', ariaLabel: 'Method name' });
    name.dataset.focus = 'run-name:' + run.method;
    name.onchange = () => op({ op: 'method_rename', method: run.method, title: name.value }, name.dataset.focus);
    autogrow(name);
    const steps = run.steps.map(step => {
      const title = el('textarea', { className: 'next-analysis-steptitle', value: step.title, rows: 1, ariaLabel: 'Step ' + step.step + ' title' });
      title.dataset.focus = 'run-step:' + run.method + ':' + step.step;
      title.onchange = () => op({ op: 'method_step_edit', method: run.method, step: step.step, title: title.value }, title.dataset.focus);
      autogrow(title);
      const key = 'run-answer:' + run.method + ':' + step.step;
      const answer = el('textarea', { className: 'next-field', rows: step.response ? 3 : 2, value: step.response, placeholder: 'Your answer, if you have one', ariaLabel: run.method + ' step ' + step.step });
      answer.dataset.focus = key;
      answer.onchange = () => op({ op: 'method_respond', method: run.method, step: step.step, note: answer.value }, key);
      // An answer is read, not skimmed: the box grows with the text, and only a very long one scrolls.
      autogrow(answer, 720);
      return el('li', {},
        el('div', { className: 'next-analysis-stephead' },
          el('span', { className: 'next-analysis-address', textContent: String(step.step) }),
          title,
          iconButton('close', 'Remove step ' + step.step, { title: 'Remove this step', onclick: () => op({ op: 'method_step_remove', method: run.method, step: step.step }) })),
        step.instructions ? el('details', { className: 'next-analysis-guidance' }, el('summary', { textContent: 'What this step asks' }), el('p', { textContent: step.instructions })) : null,
        answer);
    });
    const answered = run.steps.filter(step => step.response).length;
    const card = el('article', { className: 'next-analysis-run' },
      el('div', { className: 'next-analysis-runhead' }, name,
        run.about ? iconTextButton('arrowLeft', run.about, { className: 'next-analysis-about', title: 'Back to the item this tests (' + run.about + ')', onclick: () => reveal(run.about) }) : null,
        iconButton('archive', 'Keep this method for later', { title: 'Keep this method for later', onclick: () => api('/api/analysis-methods', 'POST', { workspace: view.id, method: run.method, title: run.name }).then(() => { notify('Kept for later.'); drawSaved(); }).catch(fail) }),
        iconButton('close', 'Remove method', { title: 'Remove this method', onclick: async () => await ask('Remove ' + (run.name || 'this method') + ' and its answers?', 'Remove') && op({ op: 'method_remove', method: run.method }) })),
      run.steps.length ? el('ol', { className: 'next-analysis-steps' }, ...steps) : el('p', { className: 'next-help', textContent: 'No steps yet.' }),
      button('+ Add step', { className: 'next-analysis-addstep', title: 'Add a step', onclick: () => op({ op: 'method_step_add', method: run.method, title: 'New step' }) }),
      el('p', { className: 'next-help', textContent: answered + ' of ' + run.steps.length + ' answered. A step with nothing to say is left empty. What it changes goes back into the outline.' }));
    card.dataset.run = run.method;
    return card;
  }

  // Most presets cost the same effort, so only the unusual ones say so.
  const effortOf = method => { const effort = String(method.effort || '').toLowerCase(); return effort && effort !== 'moderate' ? effort : ''; };
  /** A preset is a structured set of questions: a starting point, not a form to complete. */
  const presetRow = method => el('div', { className: 'next-analysis-preset' },
    el('div', { className: 'next-analysis-presethead' },
      el('strong', { textContent: method.name }),
      el('span', { className: 'next-help', textContent: method.steps + ' steps' }),
      effortOf(method) ? el('span', { className: 'next-analysis-effort', textContent: effortOf(method) }) : null,
      iconTextButton('plus', 'Add', { className: 'next-analysis-addmethod', title: 'Add this preset to the workspace', onclick: () => addPreset(method) })),
    el('p', { className: 'next-help', textContent: method.description }),
    el('ol', { className: 'next-analysis-presetsteps' }, ...method.stepTitles.slice(0, 4).map(title => el('li', { textContent: title }))));

  const addPreset = async method => {
    const about = view.outline.find(item => item.address === selected);
    await op({ op: 'method_add', methodId: method.id, under: about?.address });
    closePresets();
  };

  /** The catalog is a library of its own: browsed apart from the methods you are working on. */
  function drawPresets() {
    const about = view.outline.find(item => item.address === selected);
    const search = el('input', { className: 'next-field', type: 'search', placeholder: about ? 'Preset to test ' + about.address.slice(2) + ' ' + about.title : 'Search the method presets', id: 'next-analysis-preset-search' });
    search.dataset.focus = 'preset-search';
    search.value = methodQuery;
    const results = el('div', { className: 'next-analysis-results' });
    let turn = 0, shown = null;
    const show = found => {
      // Presets are grouped by their cluster, the way the reference groups them.
      const groups = new Map();
      for (const method of found.methods) {
        const cluster = method.cluster || 'Other';
        if (!groups.has(cluster)) groups.set(cluster, []);
        groups.get(cluster).push(method);
      }
      const term = methodQuery.trim();
      const label = term
        ? found.total + ' preset' + (found.total === 1 ? '' : 's') + ' match'
        : found.total + ' presets in ' + groups.size + ' cluster' + (groups.size === 1 ? '' : 's');
      results.replaceChildren(el('p', { className: 'next-help', textContent: label }),
        ...[...groups].map(([cluster, methods], index) => {
          const group = el('details', { className: 'next-analysis-cluster', open: Boolean(term) || index === 0 }, el('summary', {}, el('h5', { textContent: cluster }), el('span', { className: 'next-help', textContent: String(methods.length) })));
          const fill = () => { if (group.open && group.children.length === 1) group.append(...methods.map(presetRow)); };
          group.addEventListener('toggle', fill); fill();
          return group;
        }));
    };
    const runSearch = async mine => {
      methodQuery = search.value;
      const term = methodQuery.trim();
      // The same word is not asked for twice.
      if (shown && shown.term === term) { show(shown.found); return; }
      try {
        const found = await api('/api/analysis/' + view.id + '/methods?q=' + encodeURIComponent(term));
        if (mine !== turn) return;
        shown = { term, found };
        show(found);
      } catch (error) { fail(error); }
    };
    // The catalog is asked for once the typing settles, not once per letter.
    search.oninput = () => { const mine = ++turn; clearTimeout(presetTimer); presetTimer = setTimeout(() => runSearch(mine), 200); };
    const panel = el('div', { className: 'next-analysis-presets-panel' },
      el('div', { className: 'next-analysis-presets-head' },
        el('div', { className: 'next-analysis-heading' },
          el('strong', { textContent: 'Method presets' }),
          el('span', { className: 'next-help', textContent: 'A starting point you can change once it is yours. Adding one copies it into this workspace.' })),
        iconButton('close', 'Close the presets', { title: 'Close', onclick: () => closePresets() })),
      search, results);
    presetOverlay.replaceChildren(panel);
    presetOverlay.hidden = false;
    void runSearch(++turn);
    requestAnimationFrame(() => search.focus());
  }

  const openPresets = () => { if (view) drawPresets(); };
  const closePresets = () => { clearTimeout(presetTimer); presetOverlay.hidden = true; presetOverlay.replaceChildren(); };

  function drawMethods() {
    const about = view.outline.find(item => item.address === selected);
    const runs = view.methods.map(run => runCard(run));
    sideBody.replaceChildren(
      el('div', { className: 'next-analysis-methodhead' },
        iconTextButton('search', 'Browse presets', { className: 'next-analysis-browse', title: 'Browse the catalog in its own window', onclick: () => openPresets() }),
        iconTextButton('plus', 'Blank method', { title: 'Start a method of your own; the name and steps are yours to write', onclick: () => op({ op: 'method_add', under: about?.address }) })),
      el('h4', { textContent: 'My methods' }), savedBox,
      el('h4', { textContent: 'In this workspace' }), ...runs,
      ...(runs.length ? [] : [el('p', { className: 'next-help', textContent: 'A method asks what the outline means. Browse the presets, or start one of your own.' })]));
    void drawSaved();
  }

  function drawSources() {
    const file = el('input', { type: 'file', accept: '.pdf,.txt,.md,.csv,.tsv,.log,application/pdf,text/plain', id: 'next-analysis-file', className: 'next-analysis-fileinput' });
    const paste = el('textarea', { className: 'next-field', rows: 4, placeholder: 'Or paste source text here', id: 'next-analysis-paste' });
    paste.dataset.focus = 'source-paste';
    const add = async payload => {
      try { await api('/api/analysis/' + view.id + '/sources', 'POST', payload, { deadlineMs: 300000 }); await load(view.id); }
      catch (error) { fail(error); }
    };
    file.onchange = async () => {
      const chosen = file.files[0];
      if (!chosen) return;
      if (!/\.pdf$/i.test(chosen.name)) return add({ name: chosen.name, text: await chosen.text() });
      const reader = new FileReader();
      reader.onload = () => add({ name: chosen.name, pdfBase64: String(reader.result).split(',')[1] });
      reader.readAsDataURL(chosen);
    };
    const addText = el('button', { type: 'button', textContent: 'Add text', id: 'next-analysis-add-text', onclick: () => paste.value.trim() && add({ name: paste.value.trim().split('\n')[0].slice(0, 80), text: paste.value }) });
    const page = el('div', { className: 'next-analysis-page' });
    const rate = source => {
      const pick = (options, key, label) => { const field = choose([['', label], ...options.map(([value, text]) => [value, value + ' · ' + text])], source[key] || '', label); field.dataset.focus = 'source-' + key; field.onchange = () => op({ op: 'source_rate', source: source.source, [key]: field.value }, 'source-' + key); return field; };
      const provenance = el('input', { value: source.provenance || '', maxLength: 1000, placeholder: 'Who made it, how they knew, and any bias', ariaLabel: 'Provenance' });
      provenance.dataset.focus = 'source-provenance';
      provenance.onchange = () => op({ op: 'source_rate', source: source.source, provenance: provenance.value }, 'source-provenance');
      return el('div', { className: 'next-analysis-rating' },
        pick([['A', 'completely reliable'], ['B', 'usually reliable'], ['C', 'fairly reliable'], ['D', 'not usually reliable'], ['E', 'unreliable'], ['F', 'cannot be judged']], 'reliability', 'Source reliability'),
        pick([['1', 'confirmed'], ['2', 'probably true'], ['3', 'possibly true'], ['4', 'doubtful'], ['5', 'improbable'], ['6', 'cannot be judged']], 'credibility', 'Information credibility'), provenance);
    };
    const open = async (source, number) => {
      try {
        const read = await api('/api/analysis/' + view.id + '/sources/' + source.slice(2) + '/' + number);
        sourcePage = { source, number };
        const step = (name, to, label) => iconButton(name, label, { disabled: to < 1 || to > read.pages, onclick: () => open(source, to) });
        page.replaceChildren(rate(view.sources.find(entry => entry.source === source)), el('div', { className: 'next-row' }, step('chevronLeft', number - 1, 'Previous page'), el('span', { textContent: source + ' P ' + number + ' of ' + read.pages }), step('chevronRight', number + 1, 'Next page')), el('div', { textContent: read.text }));
      } catch (error) { fail(error); }
    };
    sideBody.replaceChildren(file, paste, addText,
      ...view.sources.map(source => {
        const rating = (source.reliability || '') + (source.credibility || '');
        return el('div', { className: 'next-analysis-sourcerow' },
          el('span', { className: 'next-analysis-address', textContent: source.source }),
          rating ? el('span', { className: 'next-analysis-chip', title: source.provenance || 'Admiralty source rating', textContent: rating }) : null,
          button(source.name, { className: 'next-analysis-sourcename', title: (source.provenance ? source.provenance + ' — ' : '') + source.name + ' \u2014 ' + source.pages + ' pages', onclick: () => open(source.source, 1) }),
          el('span', { className: 'next-help', textContent: source.pages + ' p.' }),
          small('close', 'Remove source', async () => await ask('Remove ' + source.name + '? Quotes anchored to it are removed too.', 'Remove') && op({ op: 'source_remove', source: source.source })));
      }), page);
    if (sourcePage && view.sources.some(source => source.source === sourcePage.source)) open(sourcePage.source, sourcePage.number);
  }
  const choose = (options, value, label) => {
    const select = el('select', { ariaLabel: label }, ...options.map(([id, text]) => el('option', { value: id, textContent: text, selected: id === value })));
    select.value = value ?? ''; return select;
  };

  const linkDetail = link => {
    const change = part => op({ op: 'link', address: link.from, to: link.to, relation: link.relation, ...part });
    const weight = choose([['', 'weight'], ['weak', 'weak'], ['moderate', 'moderate'], ['strong', 'strong'], ['decisive', 'decisive']], link.weight || '', 'Weight of this link');
    weight.className = 'next-analysis-weight';
    weight.onchange = () => change({ weight: weight.value });
    const diagnostic = button('separates', { className: 'next-analysis-diagnostic', title: 'Diagnostic: this separates the explanations instead of fitting all of them', onclick: () => change({ diagnostic: !link.diagnostic }) });
    diagnostic.setAttribute('aria-pressed', String(Boolean(link.diagnostic)));
    return [weight, diagnostic];
  };

  // Role, confidence, estimative likelihood and tags; what bears on this item; what it is anchored to.
  function structure(item) {
    const roles = choose([['', 'No role'], ['key-judgment', 'Key Judgment'], ['hypothesis', 'Hypothesis'], ['alternative', 'Alternative'], ['evidence', 'Evidence'], ['assumption', 'Assumption'], ['constraint', 'Constraint / Rule'], ['mechanism', 'Mechanism / Trace'], ['anomaly', 'Anomaly / Counterexample'], ['counterfactual', 'Counterfactual Test'], ['indicator', 'Indicator / Signpost'], ['collection-gap', 'Collection Gap'], ['claim', 'Claim'], ['question', 'Question'], ['entity', 'Entity'], ['event', 'Event']], item.role, 'Role');
    const epistemic = choose([['', 'Epistemic status'], ['given', 'Given (stated)'], ['observed', 'Observed (verified)'], ['derived', 'Derived (computed)'], ['assumed', 'Assumed (unverified)'], ['contested', 'Contested'], ['refuted', 'Refuted (falsified)']], item.epistemicStatus, 'Epistemic status');
    const confidence = choose([['', 'Confidence'], ['low', 'Low confidence'], ['medium', 'Medium confidence'], ['high', 'High confidence']], item.confidence, 'Confidence');
    const likelihood = choose(LIKELIHOOD_LABELS, item.likelihood, 'Estimative likelihood');
    const falsification = el('input', { value: item.falsificationCriterion || '', placeholder: 'Falsification criterion (what would overturn this item)', ariaLabel: 'Falsification criterion' });
    const tags = el('input', { value: (item.tags || []).join(', '), placeholder: 'tags, comma separated', ariaLabel: 'Tags' });
    roles.dataset.focus = 'panel-role';
    roles.onchange = () => op({ op: 'facet', address: item.address, role: roles.value }, 'panel-role');
    epistemic.dataset.focus = 'panel-epistemic';
    epistemic.onchange = () => op({ op: 'facet', address: item.address, epistemicStatus: epistemic.value }, 'panel-epistemic');
    confidence.dataset.focus = 'panel-confidence';
    confidence.onchange = () => op({ op: 'facet', address: item.address, confidence: confidence.value }, 'panel-confidence');
    likelihood.dataset.focus = 'panel-likelihood';
    likelihood.onchange = () => op({ op: 'facet', address: item.address, likelihood: likelihood.value }, 'panel-likelihood');
    falsification.dataset.focus = 'panel-falsification';
    falsification.onchange = () => op({ op: 'facet', address: item.address, falsificationCriterion: falsification.value }, 'panel-falsification');
    tags.dataset.focus = 'panel-tags';
    tags.onchange = () => op({ op: 'facet', address: item.address, tags: tags.value.split(',').map(tag => tag.trim()).filter(Boolean) }, 'panel-tags');

    const mine = linksOf(item.address);
    const list = el('div', { className: 'next-analysis-linklist' }, ...mine.map(link => {
      const outgoing = link.from === item.address, other = outgoing ? link.to : link.from;
      const arrow = el('span', { className: 'next-analysis-relationarrow' });
      arrow.append(icon(outgoing ? 'arrowRight' : 'arrowLeft', 13));
      const line = el('div', { className: 'next-analysis-linkrow' },
        arrow,
        el('span', { className: 'next-analysis-relation', textContent: link.relation, style: 'color:' + (RELATION_COLOR[link.relation] ? tone(RELATION_COLOR[link.relation]) : 'inherit') }),
        button(other.slice(2) + ' ' + titleOf(other), { className: 'next-analysis-linktarget', onclick: () => reveal(other) }),
        ...linkDetail(link),
        small('close', 'Remove link', () => op({ op: 'unlink', address: link.from, to: link.to, relation: link.relation })));
      if (link.label) line.title = link.label;
      return line;
    }));
    const relation = choose(['supports', 'contradicts', 'falsifies', 'entails', 'causes', 'confounds', 'resolves', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to'].map(name => [name, name]), 'supports', 'Relation');
    const target = choose([['', 'Choose an item\u2026'], ...view.outline.filter(other => other.address !== item.address).map(other => [other.address, other.address.slice(2) + ' ' + other.title.slice(0, 40)])], '', 'Link target');
    target.dataset.focus = 'panel-linktarget';
    target.onchange = () => { if (target.value) op({ op: 'link', address: item.address, to: target.value, relation: relation.value }); };

    const anchors = (item.grounds || []).map(ground => el('div', { className: 'next-analysis-anchor' },
      el('strong', { textContent: ground.source + ' p.' + ground.page }), el('span', { textContent: '\u201c' + ground.quote + '\u201d' }),
      small('close', 'Remove anchor', () => op({ op: 'unground', address: item.address, source: ground.source, page: ground.page }))));
    const sources = view.sources.map(source => [source.source, source.source + ' ' + source.name.slice(0, 60)]);
    const parts = [
      el('h4', { textContent: 'Analytic Classification' }),
      el('div', { className: 'next-analysis-facets' }, roles, epistemic, confidence, likelihood), falsification, tags,
      el('h4', { textContent: 'Links' }), list,
      el('div', { className: 'next-analysis-linkadd' }, target, relation),
      el('h4', { textContent: 'Source Anchors' }), ...anchors];
    if (sources.length) {
      const source = choose(sources, sources[0][0], 'Source'), page = el('input', { type: 'number', min: 1, value: 1, ariaLabel: 'Page' });
      const full = view.sources.find(entry => entry.source === source.value);
      if (full) source.title = full.name;
      const quote = el('textarea', { rows: 2, placeholder: 'Exact words from the source page', ariaLabel: 'Quote' });
      quote.dataset.focus = 'panel-quote';
      parts.push(el('div', { className: 'next-analysis-linkadd next-analysis-sourceadd' }, source, page), quote,
        button('Anchor quote', { onclick: () => quote.value.trim() && op({ op: 'ground', address: item.address, source: source.value, page: Number(page.value), quote: quote.value }, 'panel-quote') }));
    }
    return parts;
  }
  const untestedBranches = () => view.outline.filter(item => item.depth === 0 && !view.methods.some(run => run.about === item.address || String(run.about || '').startsWith(item.address + '.')));
  const plainly = text => text.replace(/ via (method_respond|source_rate|add_source \+ ground)/g, '').replace('ground it', 'anchor it to a source').replace(/tag prompt-(given|stated) facts epistemicStatus="given"/, 'mark facts you were given as Given');
  function drawGaps() {
    const found = view.checks || [];
    const warn = found.filter(check => check.level === 'warning').length;
    const head = el('div', { className: 'next-analysis-gaphead' },
      el('strong', { textContent: found.length ? plural(found.length, 'gap') : 'No gaps' }),
      found.length ? el('span', { className: 'next-help', textContent: warn ? warn + ' to look at first' : 'None are warnings' }) : null);
    const rows = found.map(check => el('button', { type: 'button', className: 'next-analysis-result next-analysis-gap next-analysis-gap-' + (check.level === 'warning' ? 'warning' : 'info'),
      onclick: () => check.address && reveal(check.address) },
      el('span', { className: 'next-analysis-gapmark', textContent: check.level === 'warning' ? '!' : 'i' }),
      el('span', { className: 'next-analysis-gaptext' },
        check.address ? el('strong', { textContent: check.address.slice(2) + ' ' + titleOf(check.address) }) : null,
        el('span', { textContent: plainly(check.message) }))));
    // A branch nothing has been run against is work still to do, not a gap in the writing.
    const untested = untestedBranches();
    const untestedRows = untested.map(item => el('button', { type: 'button', className: 'next-analysis-result next-analysis-gap next-analysis-gap-info',
      onclick: () => reveal(item.address) },
      el('span', { className: 'next-analysis-gapmark', textContent: '?' }),
      el('span', { className: 'next-analysis-gaptext' },
        el('strong', { textContent: item.address.slice(2) + ' ' + item.title }),
        el('span', { textContent: 'No method has been run against this branch yet.' }))));
    sideBody.replaceChildren(head, ...(found.length ? rows : [el('p', { className: 'next-help', textContent: 'No gaps the structure can see. Roles and links are what it checks.' })]),
      untested.length ? el('h4', { textContent: 'Not tested yet' }) : null,
      ...untestedRows);
  }
  function setDensity(next) {
    density = next === 'full' ? 'full' : 'condensed';
    try { localStorage.setItem('next-analysis-density', density); } catch { /* a private window may refuse to keep it */ }
    root.classList.toggle('condensed', density === 'condensed');
    root.classList.toggle('full', density === 'full');
    for (const [name, control] of Object.entries(densityButtons)) control.setAttribute('aria-pressed', String(density === name));
    drawMain(); drawSide(); fitFields();
  }

  // Where an unmet depth criterion is put right: a field of the report, another view, or a tab of the panel.
  const fixCriterion = criterion => {
    const field = { brief_core: 'report-kiq', brief_likelihood: 'report-like', brief_caveats: 'report-caveats' }[criterion];
    const tab = /^methods/.test(criterion) ? 'methods' : /^(rated_sources|grounded)/.test(criterion) ? 'sources' : null;
    if (field) { const node = report.querySelector('[data-focus="' + field + '"]'); node?.scrollIntoView({ block: 'center' }); node?.focus(); }
    else if (tab) { side = tab; root.classList.add('show-side'); drawSide(); }
    else if (/links/.test(criterion)) matrixButton.click();
    else if (/^checkpoint/.test(criterion)) saveCheckpoint.click();
    else outlineButton.click();
  };

  function drawReport() {
    const brief = view.brief || {};
    const kiq = el('textarea', { className: 'next-field', rows: 2, value: brief.kiq || '', placeholder: 'State the exact Key Intelligence Question and analytic scope…', ariaLabel: 'Key Intelligence Question' });
    kiq.dataset.focus = 'report-kiq';
    kiq.onchange = () => op({ op: 'brief', kiq: kiq.value }, 'report-kiq');
    autogrow(kiq);
    const bluf = el('textarea', { className: 'next-field', rows: 3, value: brief.bluf || '', placeholder: 'Bottom Line Up Front — concise executive judgment synthesizing the assessment…', ariaLabel: 'Bottom Line Up Front' });
    bluf.dataset.focus = 'report-bluf';
    bluf.onchange = () => op({ op: 'brief', bluf: bluf.value }, 'report-bluf');
    autogrow(bluf);
    const caveats = el('textarea', { className: 'next-field', rows: 2, value: brief.caveats || '', placeholder: 'Key assumptions, collection gaps, and conditions that would reverse the judgment…', ariaLabel: 'Caveats and reversal conditions' });
    caveats.dataset.focus = 'report-caveats';
    caveats.onchange = () => op({ op: 'brief', caveats: caveats.value }, 'report-caveats');
    autogrow(caveats);
    const reversal = el('textarea', { className: 'next-field', rows: 1, value: brief.reversalTrigger || '', placeholder: 'The one observation that would flip the bottom line…', ariaLabel: 'What would reverse the judgment' });
    reversal.dataset.focus = 'report-reversal';
    reversal.onchange = () => op({ op: 'brief', reversalTrigger: reversal.value }, 'report-reversal');
    autogrow(reversal);
    const overallConf = choose([['', 'Overall confidence'], ['low', 'Low confidence'], ['medium', 'Medium confidence'], ['high', 'High confidence']], brief.overallConfidence || '', 'Overall confidence');
    overallConf.dataset.focus = 'report-conf';
    overallConf.onchange = () => op({ op: 'brief', overallConfidence: overallConf.value }, 'report-conf');
    const overallLike = choose(LIKELIHOOD_LABELS, brief.overallLikelihood || '', 'Overall estimative likelihood');
    overallLike.dataset.focus = 'report-like';
    overallLike.onchange = () => op({ op: 'brief', overallLikelihood: overallLike.value }, 'report-like');
    const depthSelect = choose([['', 'Depth: L3 · ICD-203 (default)'], ['triage', 'L1 · Rapid Triage'], ['structured', 'L2 · Structured Tradeoff'], ['icd203', 'L3 · ICD-203 Assessment'], ['adversarial', 'L4 · Adversarial Red-Team']], brief.depth || '', 'Target analytical depth');
    depthSelect.dataset.focus = 'report-depth';
    depthSelect.onchange = () => op({ op: 'brief', depth: depthSelect.value }, 'report-depth');

    const warnings = (view.checks || []).filter(c => c.level === 'warning').length;
    const cal = view.calibration || null;
    const calChip = cal ? el('span', {
      className: 'next-analysis-chip',
      style: cal.met ? 'border-color:var(--good);color:var(--good);' : 'border-color:var(--amber);color:var(--amber);',
      title: cal.gaps?.length ? cal.gaps.map(g => plainly(g.message)).join(' ') : 'All observable depth criteria met.',
      textContent: cal.met
        ? `Calibrated: ${cal.observedLabel}`
        : `${cal.criteria.met} of ${cal.criteria.total} criteria for ${cal.targetLabel}`,
    }) : null;
    const notes = (view.checks || []).length;
    const tradecraftChip = button(warnings ? plural(warnings, 'tradecraft warning') : notes ? plural(notes, 'gap') + ', no warnings' : 'Tradecraft checks clear', {
      className: 'next-analysis-chip next-analysis-chipbutton', title: 'Open Tradecraft',
      style: warnings ? 'border-color:var(--amber);color:var(--amber);' : 'border-color:var(--good);color:var(--good);',
      onclick: () => { side = 'gaps'; root.classList.add('show-side'); drawSide(); } });
    const masthead = el('section', { className: 'next-analysis-report-masthead' },
      el('div', { className: 'next-analysis-report-kicker' },
        el('span', { textContent: 'Intelligence Assessment · ICD-203 Workbench' }),
        el('div', { className: 'next-analysis-report-badges' },
          depthSelect, overallConf, overallLike, calChip,
          tradecraftChip)),
      el('div', { className: 'next-analysis-report-field' }, el('label', { textContent: 'Key Intelligence Question (KIQ)' }), kiq),
      el('div', { className: 'next-analysis-report-field' }, el('label', { textContent: 'Bottom Line Up Front (BLUF)' }), bluf));

    const itemCard = item => {
      const related = linksOf(item.address);
      const cardNode = el('article', { className: 'next-analysis-report-card', onclick: () => select(item.address) },
        el('div', { className: 'next-analysis-report-card-head' },
          el('span', { className: 'next-analysis-address', textContent: item.address }),
          el('strong', { textContent: item.title }),
          ...chips(item)),
        item.note ? el('p', { textContent: item.note }) : el('p', { className: 'next-help', textContent: 'No analytic note recorded yet.' }),
        ...(item.grounds || []).map(g => el('div', { className: 'next-analysis-report-quote', textContent: `${g.source} p.${g.page}: “${g.quote}”` })),
        related.length ? el('div', { className: 'next-analysis-report-links' }, ...related.map(link => {
          const out = link.from === item.address, other = out ? link.to : link.from;
          const badge = el('span', { className: 'next-analysis-chip', textContent: (out ? '→ ' : '← ') + link.relation + (link.diagnostic ? ' [DIAGNOSTIC]' : '') + ' ' + other });
          if (RELATION_COLOR[link.relation]) badge.style.borderColor = badge.style.color = tone(RELATION_COLOR[link.relation]);
          return badge;
        })) : null);
      if (item.role && ROLE_COLOR[item.role]) cardNode.style.borderLeftColor = ROLE_COLOR[item.role];
      cardNode.dataset.address = item.address;
      cardNode.classList.toggle('selected', selected === item.address);
      return cardNode;
    };

    const byRole = (...roles) => view.outline.filter(item => roles.includes(item.role));
    const judgments = byRole('key-judgment');
    const hypotheses = byRole('hypothesis', 'alternative');
    const assumptions = byRole('assumption');
    const evidence = byRole('evidence');
    const indicators = byRole('indicator', 'collection-gap', 'question');
    const uncategorized = view.outline.filter(item => !item.role || ['claim', 'entity', 'event', 'constraint', 'mechanism', 'anomaly', 'counterfactual'].includes(item.role));

    const sectionOf = (heading, countText, bodyNodes) => el('section', { className: 'next-analysis-report-section' },
      el('h3', {}, el('span', { textContent: heading }), el('span', { className: 'next-help', textContent: countText })),
      ...bodyNodes);

    const sections = [masthead];
    if (cal) {
      const m = cal.metrics || {};
      const pct = Math.min(100, Math.round(cal.criteria.met / cal.criteria.total * 100));
      const calBar = el('div', { className: 'next-analysis-cal-bar' },
        el('div', { className: 'next-analysis-cal-fill' + (cal.met ? ' met' : ''), style: `width:${pct}%` }));
      const metricPills = [
        `Level reached: ${cal.observedLabel}`,
        `Items: ${m.items ?? 0} (depth ${m.maxDepth ?? 0})`,
        `Hypotheses: ${m.hypotheses ?? 0}`,
        `SATs: ${m.completedMethods ?? 0}/${m.totalMethods ?? 0}`,
        `Contradicts: ${m.contradictsLinks ?? 0}`,
        `Diagnostic: ${m.diagnosticLinks ?? 0}`,
        `Rated sources: ${m.ratedSources ?? 0}/${m.totalSources ?? 0}`,
        `Indicators: ${m.indicators ?? 0}`,
        `Checkpoints: ${m.checkpoints ?? 0}`,
      ].map(label => el('span', { className: 'next-analysis-chip', textContent: label }));
      const calPanel = el('details', { className: 'next-analysis-cal-panel', open: !cal.met },
        el('summary', {},
          el('span', { textContent: `Analytical Depth Calibration · ${cal.targetLabel}` }),
          el('span', { className: 'next-help', textContent: cal.met ? 'All observable criteria met' : `${cal.criteria.met} of ${cal.criteria.total} met` })),
        calBar,
        el('div', { className: 'next-analysis-cal-metrics' }, ...metricPills),
        cal.gaps?.length
          ? el('ul', { className: 'next-analysis-cal-gaps' },
              ...cal.gaps.map(g => el('li', {},
                button(plainly(g.message), { className: 'next-analysis-criterion', title: 'Go to where this is done', onclick: () => fixCriterion(g.criterion) }),
                el('span', { className: 'next-help', textContent: ` (expected: ${g.expected}; observed: ${g.observed})` }))))
          : el('p', { className: 'next-help', textContent: 'Every observable behavior required for ' + cal.targetLabel + ' is satisfied.' }));
      sections.push(calPanel);
    }
    sections.push(sectionOf('1. Key Judgments', plural(judgments.length, 'judgment'),
      judgments.length ? judgments.map(itemCard) : [el('p', { className: 'next-help', textContent: 'No items tagged as key-judgment yet. Tag load-bearing conclusions with role "key-judgment", confidence, and estimative likelihood.' })]));

    sections.push(sectionOf('2. Competing Hypotheses & Diagnostic Assessment', hypotheses.length === 1 ? '1 hypothesis' : hypotheses.length + ' hypotheses',
      hypotheses.length ? hypotheses.map(itemCard) : [el('p', { className: 'next-help', textContent: 'No competing hypotheses or alternatives modeled yet. Add at least two competing hypotheses and link supporting/contradicting evidence.' })]));

    if (evidence.length) {
      sections.push(sectionOf('3. Evidence Base', plural(evidence.length, 'item'), evidence.map(itemCard)));
    }
    if (assumptions.length) {
      sections.push(sectionOf('4. Key Assumptions', plural(assumptions.length, 'assumption'), assumptions.map(itemCard)));
    }
    sections.push(sectionOf('5. Structured Analytic Techniques (SATs)', plural(view.methods.length, 'method'),
      view.methods.length ? view.methods.map(run => {
        const done = run.steps.filter(s => s.response && s.response.trim()).length;
        const satCard = el('article', { className: 'next-analysis-report-card', onclick: () => openRun(run) },
          el('div', { className: 'next-analysis-report-card-head' },
            el('span', { className: 'next-analysis-address', textContent: run.method }),
            el('strong', { textContent: run.name || 'Untitled method' }),
            el('span', { className: 'next-analysis-chip', style: done < run.steps.length ? 'border-color:var(--amber);color:var(--amber);' : 'border-color:var(--good);color:var(--good);', textContent: `${done}/${run.steps.length} steps answered` }),
            run.about ? el('span', { className: 'next-help', textContent: 'Target: ' + run.about }) : null),
          ...run.steps.map(step => el('div', { className: 'next-analysis-report-sat-step' + (step.response?.trim() ? '' : ' unanswered') },
            el('strong', { textContent: `${step.step}. ${step.title}` }),
            step.response?.trim() ? el('p', { textContent: step.response }) : el('p', { className: 'next-help', textContent: 'Not answered yet.' }))));
        return satCard;
      }) : [el('p', { className: 'next-help', textContent: 'No Structured Analytic Techniques run yet. Run at least two complementary methods (e.g., ACH + Key Assumptions Check or Devil\'s Advocacy).' })]));

    sections.push(sectionOf('6. Source Ledger & Provenance', plural(view.sources.length, 'source'),
      view.sources.length ? view.sources.map(src => {
        const code = (src.reliability || '') + (src.credibility || '');
        return el('div', { className: 'next-analysis-report-card', onclick: () => { side = 'sources'; root.classList.add('show-side'); drawSide(); } },
          el('div', { className: 'next-analysis-report-card-head' },
            el('span', { className: 'next-analysis-address', textContent: src.source }),
            el('strong', { textContent: src.name }),
            code ? el('span', { className: 'next-analysis-chip', textContent: 'Admiralty ' + code }) : null,
            el('span', { className: 'next-help', textContent: src.pages + ' p.' })),
          src.provenance ? el('p', { textContent: src.provenance }) : null);
      }) : [el('p', { className: 'next-help', textContent: 'No primary sources registered yet.' })]));

    sections.push(sectionOf('7. Indicators, Collection Gaps & Caveats', plural(indicators.length, 'item'), [
      ...indicators.map(itemCard),
      el('div', { className: 'next-analysis-report-field' }, el('label', { textContent: 'What Would Reverse the Judgment' }), reversal),
      el('div', { className: 'next-analysis-report-field' }, el('label', { textContent: 'Caveats, Assumptions & Reversal Conditions' }), caveats),
    ]));

    if (uncategorized.length) {
      sections.push(sectionOf('Supporting Outline Items', plural(uncategorized.length, 'item'), uncategorized.map(itemCard)));
    }
    report.replaceChildren(...sections);
  }

  function drawSide() {
    tabs.methods.textContent = view?.methods?.length ? 'SATs (' + view.methods.length + ')' : 'SATs';
    tabs.sources.textContent = view?.sources?.length ? 'Sources (' + view.sources.length + ')' : 'Sources';
    tabs.gaps.textContent = view?.checks?.length ? 'Tradecraft (' + view.checks.length + ')' : 'Tradecraft';
    for (const [name, tab] of Object.entries(tabs)) tab.setAttribute('aria-pressed', String(side === name));
    if (!view) return;
    if (side === 'methods') sideHead.replaceChildren(el('strong', { textContent: 'Structured Analytic Techniques' }), el('span', { className: 'next-help', textContent: 'Diagnostic methods interrogating the assessment' }));
    if (side === 'sources') sideHead.replaceChildren(el('strong', { textContent: 'Source Ledger' }), el('span', { className: 'next-help', textContent: 'Primary documents, page citations, and Admiralty ratings' }));
    if (side === 'gaps') sideHead.replaceChildren(el('strong', { textContent: 'Tradecraft & Rigor Gaps' }), el('span', { className: 'next-help', textContent: 'ICD-203 structural checks and untested branches' }));
    ({ item: drawItem, methods: drawMethods, sources: drawSources, gaps: drawGaps })[side]();
  }
  async function drawMain() {
    for (const [name, control] of [['report', reportButton], ['map', mapButton], ['outline', outlineButton], ['matrix', matrixButton], ['picture', pictureButton]]) control.setAttribute('aria-pressed', String(mode === name));
    report.hidden = mode !== 'report'; map.hidden = mode !== 'map'; outline.hidden = mode !== 'outline'; matrix.hidden = mode !== 'matrix'; picture.hidden = mode !== 'picture'; addTop.hidden = mode === 'picture'; seesLabel.hidden = mode !== 'picture'; zoomBar.hidden = mode !== 'map'; foot.hidden = mode !== 'map';
    densityGroup.hidden = foldsGroup.hidden = !['map', 'outline'].includes(mode);
    findBox.hidden = !['map', 'outline'].includes(mode);
    if (!view) return;
    findCount.textContent = findQuery.trim() ? view.outline.filter(matches).length + ' of ' + view.outline.length + ' items match' : '';
    if (mode === 'report') drawReport();
    else if (mode === 'map') drawMap();
    else if (mode === 'outline') drawOutline();
    else if (mode === 'matrix') drawMatrix();
    else try {
      picture.replaceChildren(el('img', { alt: 'Picture of the outline and methods', src: '/api/analysis/' + view.id + '/picture?revision=' + view.revision }));
    } catch (error) { fail(error); }
  }

  // The matrix: the same links as everywhere else, laid out as evidence against hypotheses.
  const AGAINST = ['contradicts', 'falsifies'], FOR = ['supports', 'entails'], BARS = { weak: 1, moderate: 2, strong: 3, decisive: 4 };
  function drawMatrix() {
    const columns = view.outline.filter(item => ['hypothesis', 'alternative'].includes(item.role)), across = new Set(columns.map(item => item.address));
    const rows = view.outline.filter(item => !across.has(item.address) && (['evidence', 'anomaly'].includes(item.role) || item.role !== 'key-judgment' && (view.links || []).some(link => link.from === item.address && across.has(link.to))));
    if (!columns.length || !rows.length) {
      matrix.replaceChildren(el('p', { className: 'next-help', textContent: columns.length ? 'Add evidence, then judge it against each hypothesis here.' : 'The matrix sets evidence against hypotheses. Give at least two items the role Hypothesis or Alternative, and add evidence.' }));
      return;
    }
    const cell = (row, column) => {
      const link = (view.links || []).filter(entry => entry.from === row.address && entry.to === column.address).sort((a, b) => Number(AGAINST.includes(b.relation) || FOR.includes(b.relation)) - Number(AGAINST.includes(a.relation) || FOR.includes(a.relation)))[0];
      const way = !link ? 'none' : AGAINST.includes(link.relation) ? 'against' : FOR.includes(link.relation) ? 'for' : 'other';
      const said = link ? link.relation + (link.weight ? ', ' + link.weight : '') + (link.diagnostic ? ', separates the explanations' : '') : 'not judged';
      const mark = el('span', { className: 'next-analysis-mark ' + way + (link?.diagnostic ? ' diagnostic' : '') });
      if (way === 'against' || way === 'for') for (let bar = 0; bar < (BARS[link.weight] || 1); bar++) mark.append(el('i'));
      const node = el('button', { type: 'button', className: 'next-analysis-cell', title: row.address.slice(2) + ' ' + said + (link ? ' ' : ' against ') + column.address.slice(2) + (link?.label ? ': ' + link.label : ''), onclick: () => judge(row, column, link) }, mark, el('span', { className: 'next-analysis-cellword', textContent: link ? link.relation : '' }));
      node.setAttribute('aria-label', node.title);
      node.dataset.cell = row.address + '|' + column.address;
      return el('td', {}, node);
    };
    const count = (column, kinds) => (view.links || []).filter(link => link.to === column.address && kinds.includes(link.relation)).length;
    const head = item => { const node = el('button', { type: 'button', className: 'next-analysis-matrixhead', title: item.title, onclick: () => select(item.address) }, el('span', { className: 'next-analysis-address', textContent: item.address.slice(2) }), el('span', { textContent: item.title })); node.dataset.address = item.address; node.classList.toggle('selected', selected === item.address); return node; };
    const open = rows.length * columns.length - rows.reduce((sum, row) => sum + columns.filter(column => (view.links || []).some(link => link.from === row.address && link.to === column.address)).length, 0);
    matrix.replaceChildren(
      el('p', { className: 'next-help', textContent: 'Read across a row: evidence that says the same about every hypothesis does not help choose between them.' + (open ? ' ' + plural(open, 'cell') + ' not judged yet.' : '') }),
      el('div', { className: 'next-analysis-matrixscroll' }, el('table', {},
        el('thead', {}, el('tr', {}, el('th', { textContent: 'Evidence' }), ...columns.map(column => el('th', { scope: 'col' }, head(column), el('span', { className: 'next-analysis-tally' }, el('b', { className: count(column, AGAINST) ? '' : 'none', textContent: count(column, AGAINST) }), ' against · ' + count(column, FOR) + ' for'))))),
        el('tbody', {}, ...rows.map(row => el('tr', {}, el('th', { scope: 'row' }, head(row)), ...columns.map(column => cell(row, column))))))));
  }
  const JUDGEMENTS = [['', 'Not judged'], ['falsifies', 'Falsifies it'], ['contradicts', 'Contradicts it'], ['qualifies', 'Qualifies it'], ['about', 'Is about it, but does not lean either way'], ['supports', 'Supports it'], ['entails', 'Entails it']];
  /** One cell, judged in the panel. Changing the relation replaces the link instead of adding a second one. */
  function judge(row, column, link) {
    selected = row.address; side = 'item'; root.classList.add('show-side');
    for (const node of mount.querySelectorAll('[data-address]')) node.classList.toggle('selected', node.dataset.address === row.address);
    for (const node of matrix.querySelectorAll('[data-cell]')) node.classList.toggle('selected', node.dataset.cell === row.address + '|' + column.address);
    drawSide();
    matrix.querySelector('.next-analysis-cell.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const from = view.outline.find(item => item.address === row.address).id, to = view.outline.find(item => item.address === column.address).id;
    const again = () => { const at = id => view.outline.find(item => item.id === id), a = at(from), b = at(to); if (a && b) judge(a, b, (view.links || []).find(entry => entry.from === a.address && entry.to === b.address)); };
    const save = async part => {
      const next = { relation: link?.relation, weight: link?.weight || '', diagnostic: Boolean(link?.diagnostic), label: link?.label || '', ...part };
      if (link && next.relation !== link.relation && !await op({ op: 'unlink', address: from, to, relation: link.relation })) return again();
      if (next.relation) await op({ op: 'link', address: from, to, ...next });
      again();
    };
    const options = el('div', { className: 'next-analysis-judge', role: 'group', ariaLabel: 'Judgement' }, ...JUDGEMENTS.map(([relation, text]) => { const pick = button(text, { onclick: () => relation !== (link?.relation || '') && save({ relation }) }); pick.setAttribute('aria-pressed', String((link?.relation || '') === relation)); return pick; }));
    const why = el('textarea', { rows: 2, maxLength: 200, value: link?.label || '', placeholder: 'Why, in a few words', ariaLabel: 'Why' });
    why.onchange = () => link && save({ label: why.value });
    sideHead.replaceChildren(el('span', { className: 'next-analysis-address', textContent: row.address.slice(2) + ' against ' + column.address.slice(2) }), el('strong', { textContent: 'How surprising is this if the hypothesis is true?' }));
    sideBody.replaceChildren(
      el('button', { type: 'button', className: 'next-analysis-parent', textContent: 'Evidence: ' + row.title, onclick: () => select(row.address) }),
      el('button', { type: 'button', className: 'next-analysis-parent', textContent: 'Hypothesis: ' + column.title, onclick: () => select(column.address) }),
      options, ...(link ? [el('div', { className: 'next-analysis-linkadd' }, ...linkDetailFor(link, save)), why] : []));
  }
  const linkDetailFor = (link, save) => {
    const [weight, diagnostic] = linkDetail(link);
    weight.onchange = () => save({ weight: weight.value }); diagnostic.onclick = () => save({ diagnostic: !link.diagnostic });
    return [weight, diagnostic];
  };

  async function organize(operations) {
    naming = null; moving = null;
    try { await api('/api/analysis/folders', 'POST', { expectedRevision: organization.revision, operations }); }
    catch (error) { fail(error); }
    await load(view?.id);
    drawList();
  }

  async function create(folderId = null) {
    try {
      const made = await api('/api/analysis', 'POST', { title: 'Untitled analysis' });
      await load(made.id);
      if (folderId) await organize([{ type: 'assign', rootId: made.id, folderId }]);
      titleInput.focus(); titleInput.select();
    } catch (error) { fail(error); }
  }

  const folderPath = folder => { const parent = organization.folders.find(item => item.id === folder.parentId); return parent ? folderPath(parent) + ' / ' + folder.name : folder.name; };
  const small = (name, label, onclick) => iconButton(name, label, { onclick });
  const folderEntry = (shut, name, props) => {
    const node = button('', props);
    const span = el('span', { className: 'next-analysis-folderlabel' });
    span.append(icon(shut ? 'chevronRight' : 'chevronDown'));
    span.append(document.createTextNode(name));
    node.append(span);
    return node;
  };

  function nameField(value, done) {
    const input = el('input', { className: 'next-analysis-naming', value, maxLength: 80, ariaLabel: 'Folder name', placeholder: 'Folder name' });
    let finished = false;
    const finish = save => { if (finished) return; finished = true; const name = input.value.trim(); naming = null; if (save && name && name !== value) done(name); else drawList(); };
    input.onkeydown = event => { if (event.key === 'Enter') finish(true); else if (event.key === 'Escape') finish(false); };
    input.onblur = () => finish(true);
    queueMicrotask(() => input.focus());
    return input;
  }

  function dropTarget(node, folderId) {
    node.ondragover = event => { event.preventDefault(); event.stopPropagation(); };
    node.ondrop = event => {
      event.preventDefault(); event.stopPropagation();
      const id = event.dataTransfer.getData('text/plain');
      const found = list.find(item => item.id === id);
      if (found && found.folderId !== folderId) organize([{ type: 'assign', rootId: id, folderId }]);
    };
  }

  function entry(item) {
    const open = button(item.title, { className: 'next-analysis-entry', title: item.title, onclick: () => load(item.id) });
    open.setAttribute('aria-current', String(item.id === view?.id));
    open.draggable = true;
    open.ondragstart = event => event.dataTransfer.setData('text/plain', item.id);
    const row = el('div', { className: 'next-analysis-entry-row' }, open,
      small('move', 'Move ' + item.title, () => { moving = moving === item.id ? null : item.id; drawList(); }),
      small('close', 'Delete ' + item.title, async () => {
        if (!await ask(`Delete "${item.title}", including its methods, sources and checkpoints? This cannot be undone.`, 'Delete')) return;
        try { await api('/api/analysis/' + item.id, 'DELETE'); if (item.id === view?.id) view = null; await load(view?.id, true); if (!view) draw(); } catch (error) { fail(error); }
      }));
    if (moving !== item.id) return row;
    const choose = el('select', { className: 'next-field', ariaLabel: 'Folder for ' + item.title },
      el('option', { value: '', textContent: 'No folder' }),
      ...organization.folders.map(folder => el('option', { value: folder.id, textContent: folderPath(folder), selected: folder.id === item.folderId })));
    choose.onchange = () => organize([{ type: 'assign', rootId: item.id, folderId: choose.value || null }]);
    return el('div', {}, row, choose);
  }

  function tree(parentId) {
    const nodes = organization.folders.filter(folder => (folder.parentId ?? null) === parentId).sort((a, b) => a.name.localeCompare(b.name)).map(folder => {
      const shut = closed.has(folder.id);
      const head = el('div', { className: 'next-analysis-folder' },
        naming?.rename === folder.id
          ? nameField(folder.name, name => organize([{ type: 'rename_folder', folderId: folder.id, name }]))
          : folderEntry(shut, folder.name, { className: 'next-analysis-entry', title: folderPath(folder), onclick: () => { shut ? closed.delete(folder.id) : closed.add(folder.id); drawList(); } }),
        small('plus', 'New analysis in ' + folder.name, () => { closed.delete(folder.id); create(folder.id); }),
        small('folderPlus', 'New folder in ' + folder.name, () => { closed.delete(folder.id); naming = { parent: folder.id }; drawList(); }),
        small('edit', 'Rename ' + folder.name, () => { naming = { rename: folder.id }; drawList(); }),
        small('close', 'Delete folder ' + folder.name, () => organize([{ type: 'delete_folder', folderId: folder.id }])));
      dropTarget(head, folder.id);
      return el('div', {}, head, shut ? null : el('div', { className: 'next-analysis-folder-body' }, ...tree(folder.id)));
    });
    if (naming && naming.parent === parentId) nodes.push(nameField('', name => organize([{ type: 'create_folder', name, parentId }])));
    return [...nodes, ...list.filter(item => (item.folderId ?? null) === parentId).map(entry)];
  }

  // A name in the rail keeps to two lines, and the rest of it is on hover.
  const fitRailNames = () => {
    for (const node of list_.querySelectorAll('.next-analysis-entry-row>.next-analysis-entry')) {
      const full = node.getAttribute('title') || '';
      if (!full) continue;
      node.textContent = full;
      const style = getComputedStyle(node);
      const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const line = parseFloat(style.lineHeight);
      if (!line) continue;
      const limit = 2 * line;
      // A scroll box rounds its height up, so a line that only just fits is still allowed.
      const content = () => node.scrollHeight - pad;
      if (content() <= limit + 1) continue;
      let low = 0, high = full.length;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        node.textContent = full.slice(0, mid).trimEnd() + '…';
        if (content() <= limit + 1) low = mid; else high = mid - 1;
      }
      node.textContent = full.slice(0, low).trimEnd() + '…';
    }
  };
  function drawList() {
    list_.replaceChildren(...tree(null));
    fitRailNames();
    dropTarget(list_, null);
  }

  function draw() {
    stale = false;
    root.classList.toggle('blank', !view);
    empty.hidden = Boolean(view);
    drawList();
    titleInput.value = view?.title || '';
    sees.checked = view?.picture === true;
    titleInput._fit?.();
    for (const [link, format] of [[exportMarkdown, 'markdown'], [exportJson, 'json']]) link.href = view ? `/api/analysis/${view.id}/export?format=${format}` : '';
    if (!view) return;
    counts.textContent = [plural(view.outline.length, 'item'), plural(view.methods.length, 'method'), plural(view.sources.length, 'source'), ...(view.links?.length ? [plural(view.links.length, 'link')] : [])].join(' · ');
    if (selected && !view.outline.some(item => item.address === selected)) selected = null;
    drawMain();
    drawSide();
  }

  titleInput.onchange = () => titleInput.value.trim() && op({ op: 'rename', title: titleInput.value }, 'workspace-title');
  titleInput.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); titleInput.blur(); } };
  newButton.onclick = () => create();
  const closeMenu = () => { exportMenu.open = false; };
  saveCheckpoint.onclick = async () => { closeMenu(); try { const saved = await api('/api/analysis/' + view.id + '/checkpoints', 'POST', {}); notify('Saved checkpoint ' + saved.checkpoint + '.'); await load(view.id, true); } catch (error) { fail(error); } };
  undoButton.onclick = async () => { closeMenu(); try { await api('/api/analysis/' + view.id + '/undo', 'POST', {}); await load(view.id, true); notify('Undone.'); } catch (error) { fail(error); } };
  copyMarkdown.onclick = async () => { closeMenu(); try { const file = await fetch('/api/analysis/' + view.id + '/export?format=markdown'); await navigator.clipboard.writeText(await file.text()); notify('Copied.'); } catch (error) { fail(error); } };
  duplicate.onclick = async () => { closeMenu(); try { const made = await api('/api/analysis/' + view.id + '/copy', 'POST', {}); await load(made.id, true); } catch (error) { fail(error); } };
  importButton.onclick = () => importFile.click();
  importFile.onchange = async () => {
    const file = importFile.files[0]; importFile.value = ''; closeMenu();
    if (!file) return;
    try { const made = await api('/api/analysis/import', 'POST', { json: await file.text() }, { deadlineMs: 300000 }); await load(made.id, true); } catch (error) { fail(error); }
  };
  exportMenu.addEventListener('toggle', async () => {
    restoreList.replaceChildren();
    if (!exportMenu.open || !view) return;
    try {
      const { checkpoints } = await api('/api/analysis/' + view.id + '/checkpoints');
      if (!checkpoints.length) return;
      restoreList.append(el('small', { textContent: 'Return to' }), ...checkpoints.slice().reverse().map(item => button(`${item.checkpoint} · ${item.label} · ${item.items} items`, { title: 'The present state is saved first, so this can be undone.', onclick: async () => { closeMenu(); try { await api('/api/analysis/' + view.id + '/restore', 'POST', { checkpoint: item.checkpoint }); await load(view.id, true); } catch (error) { fail(error); } } })));
    } catch (error) { fail(error); }
  });
  folderButton.onclick = () => { naming = { parent: null }; if (!view) root.classList.remove('blank'); drawList(); };
  for (const link of [exportMarkdown, exportJson]) link.addEventListener('click', () => { exportMenu.open = false; });
  addTop.onclick = () => addItem(undefined);
  const show = next => { mode = next; remember('view', next); drawMain(); };
  reportButton.onclick = () => show('report');
  mapButton.onclick = () => show('map');
  outlineButton.onclick = () => show('outline');
  matrixButton.onclick = () => show('matrix');
  pictureButton.onclick = () => show('picture');
  sees.onchange = () => op({ op: 'settings', picture: sees.checked });
  densityButtons.condensed.onclick = () => setDensity('condensed');
  densityButtons.full.onclick = () => setDensity('full');
  expandAllButton.onclick = () => { folded.clear(); drawMain(); };
  findInput.oninput = () => { findQuery = findInput.value; findIndex = -1; drawMain(); };
  findInput.onkeydown = event => {
    if (event.key === 'Escape') { findInput.value = ''; findQuery = ''; findIndex = -1; drawMain(); return; }
    if (event.key !== 'Enter' || !view) return;
    const matched = view.outline.filter(matches);
    if (!matched.length) return;
    findIndex = (findIndex + (event.shiftKey ? -1 : 1) + matched.length) % matched.length;
    findCount.textContent = (findIndex + 1) + ' / ' + matched.length + ' match' + (matched.length === 1 ? '' : 'es');
    reveal(matched[findIndex].address);
  };
  collapseAllButton.onclick = () => { folded.clear(); for (const item of view.outline) if (item.children) folded.add(item.address); drawMain(); };
  presetOverlay.onclick = event => { if (event.target === presetOverlay) closePresets(); };
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && root.classList.contains('show-rail')) { event.preventDefault(); root.classList.remove('show-rail'); }
    else if (event.key === 'Escape' && !presetOverlay.hidden) { event.preventDefault(); closePresets(); }
    else if (event.key === 'Escape' && exportMenu.open) { event.preventDefault(); closeMenu(); }
  });
  root.addEventListener('click', event => { if (exportMenu.open && !exportMenu.contains(event.target)) closeMenu(); });
  askButton.onclick = () => onAsk(`In the Analysis Workbench analysis "${view.title}": `).catch(fail);
  // Redrawing under the cursor would discard what is being typed, so wait for focus to leave.
  const typing = () => mount.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && !['file', 'checkbox'].includes(document.activeElement.type);
  mount.addEventListener('focusout', () => setTimeout(() => { if (stale && !typing()) load(view?.id); }, 0));
  events.subscribe(receipt => {
    if (receipt.type !== 'analysis.updated' && receipt.type !== 'connection.reconnected') return;
    const change = receipt.data || receipt;
    if (change.id === view?.id && change.revision === view?.revision && !change.removed) return;
    // Another workspace changing must not pull the view away from the one being opened or edited.
    if (view && change.id && change.id !== view.id) { api('/api/analysis').then(listed => { list = listed.workspaces; organization = listed.folderOrganization || organization; if (!naming && !moving) drawList(); }).catch(() => {}); return; }
    if (typing()) stale = true; else if (!mount.hidden) load(view?.id); else stale = true;
  });

  document.addEventListener('visibilitychange', () => { if (document.hidden && typing()) document.activeElement.dispatchEvent(new Event('change')); });

  return { enter: () => load(view?.id || remembered('open')), leave: () => {} };
}
