export const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function parseScalar(raw) {
  const value = raw.trim();
  if (!value) return '';
  if (value.startsWith('"') || value.startsWith('[') || value.startsWith('{')) {
    try { return JSON.parse(value); } catch { return value; }
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

export function parseFrontmatter(text) {
  const match = text.match(FRONTMATTER_RE);
  if (!match) return { data: {}, body: text, raw: '', newline: '\n' };
  const newline = match[1].includes('\r\n') ? '\r\n' : '\n';
  const data = {};
  let currentList = null;
  for (const line of match[1].split(/\r?\n/)) {
    const listMatch = line.match(/^\s+-\s+(.+)$/);
    if (listMatch && currentList) {
      data[currentList].push(parseScalar(listMatch[1]));
      continue;
    }
    const fieldMatch = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (!fieldMatch) continue;
    const [, key, raw] = fieldMatch;
    if (!raw.trim()) {
      data[key] = [];
      currentList = key;
    } else {
      data[key] = parseScalar(raw);
      currentList = null;
    }
  }
  return { data, body: text.slice(match[0].length), raw: match[1], newline };
}

export function updateFrontmatter(text, updates) {
  const match = text.match(FRONTMATTER_RE);
  if (!match) throw new Error('missing_frontmatter');
  const { newline } = parseFrontmatter(text);
  const lines = match[1].split(newline);
  const seen = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    const fieldMatch = lines[index].match(/^([A-Za-z_][A-Za-z0-9_]*):/);
    if (!fieldMatch) continue;
    const key = fieldMatch[1];
    if (Object.hasOwn(updates, key)) {
      lines[index] = `${key}: ${JSON.stringify(updates[key])}`;
      seen.add(key);
    }
  }
  for (const [key, value] of Object.entries(updates)) {
    if (seen.has(key)) continue;
    const statusIndex = lines.findIndex((line) => line.startsWith('status:'));
    const insertAt = statusIndex >= 0 ? statusIndex + 1 : lines.length;
    lines.splice(insertAt, 0, `${key}: ${JSON.stringify(value)}`);
  }
  return `---${newline}${lines.join(newline)}${newline}---${newline}${text.slice(match[0].length)}`;
}

export function serializeFrontmatter(data, body) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      if (value.length === 0) lines.push(`${key}: []`);
      else {
        lines.push(`${key}:`);
        for (const entry of value) lines.push(`  - ${JSON.stringify(entry)}`);
      }
    } else {
      lines.push(`${key}: ${JSON.stringify(value)}`);
    }
  }
  lines.push('---');
  return `${lines.join('\n')}\n${body}`;
}
