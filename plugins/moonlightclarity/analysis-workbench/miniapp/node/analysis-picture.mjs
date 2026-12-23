// From BLACKICE 3.0.9 (lib/analysis-picture.mjs), Apache-2.0, unchanged.
// Draws a workspace as one static SVG so a model can look at its own structure:
// indentation, empty branches, lopsided depth and unanswered method steps are
// visible at a glance in a way a text listing does not show.
const WIDTH = 980, EDGE = 900, MAX_ROWS = 160;
const RELATION_COLOUR = { supports: '#2e8b57', contradicts: '#c0392b', qualifies: '#b9772f', 'depends-on': '#5570c9', 'derived-from': '#8a5cc4', about: '#7f8c8d', precedes: '#7f8c8d', 'related-to': '#7f8c8d' };
const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ');
const BRANCH = ['#2f7d95', '#8a5cc4', '#b9772f', '#3f8f5b', '#b14f6a', '#5570c9'];

function wrap(value, width, lines) {
  const words = String(value).replace(/\s+/g, ' ').trim().split(' '), out = [''];
  for (const word of words) {
    const last = out[out.length - 1];
    if (last && (last + ' ' + word).length > width) out.push(word.slice(0, width));
    else out[out.length - 1] = (last ? last + ' ' : '') + word.slice(0, width);
  }
  if (out.length > lines) { out.length = lines; out[lines - 1] = out[lines - 1].slice(0, width - 1) + '…'; }
  return out.filter(Boolean);
}

export function analysisPicture(view, { branch } = {}) {
  const root = branch ? String(branch).replace(/^\s*(?:O\s*)?/i, 'O ') : null;
  const all = root ? view.outline.filter(row => row.address === root || row.address.startsWith(root + '.')) : view.outline;
  const rows = all.slice(0, MAX_ROWS), baseDepth = rows[0]?.depth || 0;
  // What has been tested, and what has not: the model has to be able to see the difference.
  const allMethods = view.methods || [];
  const tested = new Set(allMethods.map(run => run.about).filter(Boolean));
  const untested = root ? [] : view.outline.filter(item => item.depth === 0 && !allMethods.some(run => run.about === item.address || String(run.about || '').startsWith(item.address + '.')));
  const parts = [], mid = new Map(); let y = 44;
  const line = (x, value, size, fill, weight = 400) => { parts.push(`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}">${escape(value)}</text>`); y += Math.round(size * 1.35); };
  line(20, view.title + (root ? ' — ' + root : ''), 18, '#0f2430', 700);
  line(20, `${view.outline.length} outline items · ${view.methods.length} methods · ${view.sources.length} sources`, 12, '#5d7482');
  if (tested.size) line(20, 'A filled square marks an item a method has been run against.', 11, '#5d7482');
  if (untested.length) line(20, untested.length + ' branch' + (untested.length === 1 ? ' has' : 'es have') + ' no method run against them yet.', 11, '#a06a1f');
  y += 8;
  for (const row of rows) {
    const x = 20 + (row.depth - baseDepth) * 28, colour = BRANCH[(Number(row.address.slice(2).split('.')[0]) - 1) % BRANCH.length];
    const top = y - 14;
    const chars = Math.max(20, Math.floor((EDGE - x - 70) / 7.4));
    parts.push(`<text x="${x + 12}" y="${y}" font-size="11" fill="${colour}">${escape(row.address.slice(2))}</text>`);
    if (tested.has(row.address)) parts.push(`<rect x="${x + 6}" y="${y - 6}" width="5" height="5" fill="#2f7d95"/>`);
    const facets = [row.role, row.confidence && row.confidence + ' conf.', ...(row.tags || []).map(tag => '#' + tag), ...(row.grounds || []).map(ground => `${ground.source} p.${ground.page}`)].filter(Boolean);
    if (facets.length) line(x + 56, facets.join(' · '), 10, row.role === 'evidence' && !row.grounds ? '#c0392b' : '#8a5cc4');
    for (const value of wrap(row.title, chars - 6, 2)) line(x + 56, value, 14, '#0f2430', row.depth === 0 ? 700 : 500);
    for (const value of row.note ? wrap(row.note, chars + 4, 3) : []) line(x + 56, value, 12, '#4f6470');
    parts.push(`<rect x="${x}" y="${top}" width="5" height="${y - top - 8}" fill="${colour}"/>`);
    mid.set(row.address, Math.round((top + y - 8) / 2));
    if (!row.children && !row.note) parts.push(`<text x="${EDGE - 66}" y="${top + 14}" font-size="11" fill="#a06a1f">no detail</text>`);
    y += 7;
  }
  // Links run down the right margin so a point and what bears on it can be seen together.
  const drawn = (view.links || []).filter(link => mid.has(link.from) && mid.has(link.to));
  drawn.forEach((link, index) => {
    const a = mid.get(link.from), b = mid.get(link.to), gutter = EDGE + 14 + (index % 6) * 11, colour = RELATION_COLOUR[link.relation] || '#7f8c8d';
    const dash = link.diagnostic ? '' : ' stroke-dasharray="4 3"';
    parts.push(`<path d="M ${EDGE} ${a} C ${gutter + 22} ${a}, ${gutter + 22} ${b}, ${EDGE} ${b}" fill="none" stroke="${colour}" stroke-width="${link.diagnostic ? 2.2 : 1.4}"${dash}/>`);
    parts.push(`<path d="M ${EDGE} ${b} l 7 -4 l 0 8 z" fill="${colour}"/>`);
  });
  if ((view.links || []).length > drawn.length) line(20, `${view.links.length - drawn.length} links reach items not shown here.`, 12, '#a06a1f');
  if (drawn.length) line(20, 'Links (right margin, arrow at the target): green supports, red contradicts, amber qualifies, blue depends on, purple derived from, grey other. Solid = separates the explanations; dashed = fits several.', 11, '#5d7482');
  if (all.length > rows.length) line(20, `${all.length - rows.length} more items. Picture one branch at a time to see them.`, 12, '#a06a1f');
  if (!rows.length) line(20, 'The outline is empty.', 14, '#5d7482');
  const methods = root ? view.methods.filter(run => run.about === root || run.about?.startsWith(root + '.')) : view.methods;
  if (methods.length) { y += 14; line(20, 'Methods', 16, '#0f2430', 700); }
  for (const run of methods.slice(0, 30)) {
    line(20, `${run.method} ${run.name}${run.about ? ' — about ' + run.about : ''}`, 14, '#0f2430', 600);
    let x = 34; const top = y - 8;
    for (const step of run.steps) { parts.push(`<rect x="${x}" y="${top}" width="22" height="10" fill="${step.response.trim() ? '#2f7d95' : '#ffffff'}" stroke="#2f7d95"/>`); x += 27; }
    y += 14;
    for (const step of run.steps) if (step.response.trim()) for (const value of wrap(`${step.step}. ${step.response}`, 110, 2)) line(34, value, 12, '#4f6470');
    y += 6;
  }
  const height = y + 20;
  return {
    width: WIDTH, height,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" font-family="Segoe UI, Arial, sans-serif"><rect width="${WIDTH}" height="${height}" fill="#ffffff"/>${parts.join('')}</svg>`,
  };
}
