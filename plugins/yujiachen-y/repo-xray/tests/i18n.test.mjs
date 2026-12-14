import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const CLIENT = ['miniapp/client/app.js', 'miniapp/client/charts.js', 'miniapp/client/pending.js'];
const NODE = ['miniapp/node/git.mjs', 'miniapp/node/server.mjs', 'miniapp/node/analyze.mjs'];
// These two carry the canonical Chinese category names and the punctuation the page
// translates by name, so their Chinese is not a message of their own.
const NODE_CATEGORIES = ['miniapp/node/codemap.mjs', 'miniapp/node/techstack.mjs'];

const CJK = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

/** Placeholder names used in a template, e.g. "{0} files" -> ["0"]. */
const placeholders = (s) => [...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]);

/** The value a string literal has at runtime, with its JavaScript escapes resolved. */
function unescape(s, quote) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    if (n === 'u') {
      if (s[i + 1] === '{') { const j = s.indexOf('}', i + 1); out += String.fromCodePoint(parseInt(s.slice(i + 2, j), 16)); i = j; continue; }
      out += String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16)); i += 4; continue;
    }
    if (n === 'x') { out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; continue; }
    if (n === quote) { out += n; continue; }
    if (n === 'n') { out += '\n'; continue; }
    if (n === 't') { out += '\t'; continue; }
    if (n === 'r') { out += '\r'; continue; }
    if (n === '\n') continue;
    out += n;
  }
  return out;
}

/**
 * Every literal in a source file, with the text it shows and the quote it uses.
 * Template literals report their literal-text chunks; the expressions inside
 * ${...} are scanned too, so nested literals are found as well.
 */
function literals(src) {
  const out = [];
  const n = src.length;

  const scanTemplate = (start) => {
    let j = start + 1;
    let text = '';
    while (j < n) {
      const c = src[j];
      if (c === '\\') { text += c + src[j + 1]; j += 2; continue; }
      if (c === '`') return { end: j + 1, text };
      if (c === '$' && src[j + 1] === '{') {
        let depth = 1, k = j + 2;
        while (k < n && depth > 0) {
          const d = src[k];
          if (d === "'" || d === '"') {
            const q = d; const s0 = k; k++;
            while (k < n) { if (src[k] === '\\') { k += 2; continue; } if (src[k] === q) break; k++; }
            out.push({ start: s0, end: k + 1, text: unescape(src.slice(s0 + 1, k), q), quote: q });
            k++; continue;
          }
          if (d === '`') { const t = scanTemplate(k); out.push({ start: k, end: t.end, text: unescape(t.text, '`'), quote: '`' }); k = t.end; continue; }
          if (d === '{') depth++;
          else if (d === '}') { depth--; if (depth === 0) { k++; break; } }
          k++;
        }
        j = k; continue;
      }
      text += c; j++;
    }
    return { end: n, text };
  };

  const REGEX_PRE = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '~', '^', '<', '>']);
  let lastSig = '';
  const regexAllowed = () => (lastSig === '' ? true : /[A-Za-z0-9_$]/.test(lastSig) ? false : REGEX_PRE.has(lastSig));
  const scanRegex = (k) => {
    let j = k + 1, inClass = false;
    while (j < n) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { j++; break; }
      j++;
    }
    while (j < n && /[a-z]/.test(src[j])) j++;
    return j;
  };

  let i = 0;
  while (i < n) {
    const c = src[i], c2 = src[i + 1];
    if (c === '/' && c2 === '/') { const e = src.indexOf('\n', i); i = e === -1 ? n : e; continue; }
    if (c === '/' && c2 === '*') { const e = src.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; continue; }
    if (c === '/' && regexAllowed()) { const e = scanRegex(i); lastSig = src[e - 1]; i = e; continue; }
    if (c === "'" || c === '"') {
      const q = c, start = i;
      let j = i + 1;
      while (j < n) { if (src[j] === '\\') { j += 2; continue; } if (src[j] === q) break; j++; }
      out.push({ start, end: j + 1, text: unescape(src.slice(start + 1, j), q), quote: q });
      lastSig = q;
      i = j + 1; continue;
    }
    if (c === '`') {
      const t = scanTemplate(i);
      out.push({ start: i, end: t.end, text: unescape(t.text, '`'), quote: '`' });
      lastSig = 'x';
      i = t.end; continue;
    }
    if (!/\s/.test(c)) lastSig = c;
    i++;
  }
  return out;
}

/** The code right before a literal, with whitespace trimmed. */
const before = (src, at) => src.slice(0, at).replace(/\s+$/, '');

/** Every entry of the catalogue: the Chinese key and the English reading or readings. */
const catalog = read('miniapp/client/strings.js');
// The trailing comma is optional, so the last entry cannot drop out of the checks.
const catalogEntries = [...catalog.matchAll(/^ {2}("(?:[^"\\]|\\.)*"): (.+?)(?:,)?$/gm)].map((m) => ({
  key: JSON.parse(m[1]),
  readings: [...m[2].matchAll(/"(?:[^"\\]|\\.)*"/g)].map((v) => JSON.parse(v[0])),
}));
const catalogKeys = new Set(catalogEntries.map((e) => e.key));

test('the client catalog covers every string the page shows', () => {
  const missing = [];
  let checked = 0;
  for (const file of CLIENT) {
    const src = read(file);
    for (const lit of literals(src)) {
      if (!/\btr(Alt)?\($/.test(before(src, lit.start))) continue;
      checked += 1;
      if (!catalogKeys.has(lit.text)) missing.push(`${file}: ${JSON.stringify(lit.text)}`);
    }
  }
  assert.ok(checked > 100, `the scanner only found ${checked} strings`);
  assert.deepEqual(missing, [], `strings the page asks for but the catalog does not have:\n${missing.join('\n')}`);
});

test('the client catalog covers the static labels in the page shell', () => {
  const html = read('miniapp/client/index.html');
  const missing = [];
  for (const m of html.matchAll(/data-i18n(?:-aria)?="([^"]*)"/g)) {
    if (!catalogKeys.has(m[1])) missing.push(JSON.stringify(m[1]));
  }
  assert.deepEqual(missing, [], `static labels with no translation:\n${missing.join('\n')}`);
});

// One entry reorders its arguments on purpose: the Chinese puts the count first.
const REORDERED = new Set(['，占{0}的 {1}']);

test('the client catalog and the page agree on the placeholders', () => {
  const wrong = [];
  for (const { key, readings } of catalogEntries) {
    const sorted = placeholders(key).slice().sort().join(',');
    for (const value of readings) {
      const b = placeholders(value);
      if (b.slice().sort().join(',') !== sorted) {
        wrong.push(`${JSON.stringify(key)} has [${sorted}] but its English has [${b.join(',')}]`);
        continue;
      }
      if (b.join(',') !== placeholders(key).join(',') && !REORDERED.has(key)) {
        wrong.push(`${JSON.stringify(key)} reorders its arguments as [${b.join(',')}]`);
      }
    }
  }
  assert.deepEqual(wrong, [], `placeholders that do not line up:\n${wrong.join('\n')}`);
});

test('the catalog does not number a key to tell two readings apart', () => {
  const numbered = [...catalogKeys].filter((k) => /#\d+\s*$/.test(k));
  assert.deepEqual(numbered, [], `keys that disambiguate with a number:\n${numbered.join('\n')}`);
});

test('the client modules import what they use', () => {
  for (const file of CLIENT) {
    const src = read(file);
    const imported = /import \{([^}]*)\} from '\.\/i18n\.js'/.exec(src);
    const names = imported ? imported[1].split(',').map((s) => s.trim().replace(/^\w+\s+as\s+/, '')) : [];
    for (const fn of ['tr', 'trAlt', 'localeTag', 'getLang', 'langIsStored', 'displayText', 'toggleLang']) {
      const uses = new RegExp(`(?<![\\w.])${fn}\\(`).test(src);
      if (uses) assert.ok(names.includes(fn), `${file} uses ${fn}() but does not import it`);
    }
  }
});

test('no Chinese string is left unwrapped in the client', () => {
  // the language switcher's own labels, and the canonical Chinese category names
  // the Node side sends, are Chinese on purpose
  const KEEP = [' 语言：中文', '语言与运行时', '工程实践', '代码质量'];
  const unwrapped = [];
  for (const file of CLIENT) {
    const src = read(file);
    for (const lit of literals(src)) {
      if (!CJK.test(lit.text)) continue;
      if (KEEP.includes(lit.text)) continue;
      if (/tr(Alt)?\($/.test(before(src, lit.start))) continue;
      unwrapped.push(`${file}: ${JSON.stringify(lit.text).slice(0, 70)}`);
    }
  }
  assert.deepEqual(unwrapped, [], `Chinese strings that are never translated:\n${unwrapped.join('\n')}`);
});

test('the Node message table holds a Chinese and an English string', () => {
  const table = read('miniapp/node/i18n.mjs');
  const entries = [...table.matchAll(/^ {2}("(?:[^"\\]|\\.)*"): \[("(?:[^"\\]|\\.)*"), ("(?:[^"\\]|\\.)*")\],?/gm)];
  assert.ok(entries.length > 0, 'the Node message table is empty');
  const bad = [];
  for (const [, k, zh, en] of entries) {
    const key = JSON.parse(k);
    if (JSON.parse(zh) !== key) bad.push(`${JSON.stringify(key)} does not list itself as the Chinese text`);
    const a = placeholders(key).join(',');
    const b = placeholders(JSON.parse(en)).join(',');
    if (a !== b) bad.push(`${JSON.stringify(key)} has [${a}] but its English has [${b}]`);
  }
  assert.deepEqual(bad, [], `malformed Node messages:\n${bad.join('\n')}`);
});

test('the Node modules only ask for messages the table has', () => {
  const table = read('miniapp/node/i18n.mjs');
  const keys = new Set([...table.matchAll(/^ {2}("(?:[^"\\]|\\.)*"): \[/gm)].map((m) => JSON.parse(m[1])));
  const missing = [];
  let checked = 0;
  for (const file of [...NODE, ...NODE_CATEGORIES]) {
    const src = read(file);
    for (const lit of literals(src)) {
      const b = before(src, lit.start);
      // The key is the literal itself when the call takes it first, or second after
      // the language or the error code.
      const one = /\b(?:msg|msgBoth)\($/.test(b);
      const two = /\b(?:msgIn|fail)\([^,()]*,\s*$/.test(b);
      if (!one && !two) continue;
      const key = lit.text;
      checked += 1;
      if (!keys.has(key)) missing.push(`${file}: ${JSON.stringify(key)}`);
    }
  }
  assert.ok(checked > 40, `the scanner only found ${checked} messages`);
  assert.deepEqual(missing, [], `Node messages with no translation:\n${missing.join('\n')}`);
});

test('no Chinese string is left unwrapped in the Node modules', () => {
  // two labels are baked into the history on purpose: the page swaps them for display
  const KEEP = ['（令牌）', '（根目录）'];
  const unwrapped = [];
  for (const file of NODE) {
    const src = read(file);
    for (const lit of literals(src)) {
      if (!CJK.test(lit.text)) continue;
      if (KEEP.includes(lit.text)) continue;
      if (/\b(?:msg|msgIn|msgBoth|fail)\((?:[^,()]*,\s*)?$/.test(before(src, lit.start))) continue;
      unwrapped.push(`${file}: ${JSON.stringify(lit.text).slice(0, 70)}`);
    }
  }
  assert.deepEqual(unwrapped, [], `Chinese strings that are never translated:\n${unwrapped.join('\n')}`);
});

test('the page and the Node side word the messages they share the same way', () => {
  const table = read('miniapp/node/i18n.mjs');
  const node = new Map([...table.matchAll(/^ {2}("(?:[^"\\]|\\.)*"): \["(?:[^"\\]|\\.)*", ("(?:[^"\\]|\\.)*")\],?/gm)].map((m) => [JSON.parse(m[1]), JSON.parse(m[2])]));
  const client = new Map(catalogEntries.map((e) => [e.key, e.readings[0]]));
  const shared = [...node.keys()].filter((k) => client.has(k));
  const differ = shared.filter((k) => client.get(k) !== node.get(k));
  assert.deepEqual(differ, [], `messages the two layers word differently:\n${differ.join('\n')}`);
});

test('the page tells the server which language it is in', () => {
  const src = read('miniapp/client/app.js');
  const api = /async function api\([^)]*\) \{([\s\S]*?)\n\}/.exec(src);
  assert.ok(api, 'the api() helper is not there');
  assert.match(api[1], /'x-rr-lang':\s*getLang\(\)/, 'api() does not send the language header');
  // EventSource cannot send headers, so the stream states its language in the URL.
  assert.match(src, /new EventSource\('\/api\/stream\?lang=' \+ getLang\(\)\)/, 'the event stream does not state its language');
});

test('every string read with tAlt has a second English reading', () => {
  const alt = [];
  for (const file of CLIENT) {
    const src = read(file);
    for (const lit of literals(src)) {
      if (!/\btrAlt\($/.test(before(src, lit.start))) continue;
      alt.push({ file, key: lit.text });
    }
  }
  assert.ok(alt.length > 0, 'no tAlt() call found in the client');
  const bad = [];
  for (const { file, key } of alt) {
    const entry = catalogEntries.find((e) => e.key === key);
    if (!entry) {
      bad.push(`${file}: ${JSON.stringify(key)} is not in the catalog`);
      continue;
    }
    if (entry.readings.length < 2) bad.push(`${file}: ${JSON.stringify(key)} has only one reading`);
  }
  assert.deepEqual(bad, [], `strings read with tAlt() that have no second reading:\n${bad.join('\n')}`);
});

test('the catalog scanner finds a string whatever quote it uses', () => {
  // A scanner that matches nothing passes every catalog check; prove it bites.
  const src = 'const a = tr(\'未翻译的中文\');';
  const found = [];
  for (const lit of literals(src)) {
    if (!/\btr(Alt)?\($/.test(before(src, lit.start))) continue;
    found.push(lit.text);
  }
  assert.deepEqual(found, ['未翻译的中文']);
  assert.ok(!catalogKeys.has('未翻译的中文'));
});

test('tAlt gives the second English reading and leaves the Chinese alone', async () => {
  const i18n = await import('../miniapp/client/i18n.js');
  const before = i18n.getLang();
  i18n.toggleLang();
  try {
    assert.equal(i18n.getLang(), 'en');
    assert.equal(i18n.t('文件'), 'Files');
    assert.equal(i18n.tAlt('文件'), 'File');
    assert.equal(i18n.tAlt('最近一次修改在 {0}', '2 days ago'), 'Last change on 2 days ago');
  } finally {
    if (i18n.getLang() !== before) i18n.toggleLang();
  }
  assert.equal(i18n.t('文件'), '文件');
  assert.equal(i18n.tAlt('文件'), '文件');
});

test('every tech-stack label the Node side sends has an English reading', () => {
  const table = read('miniapp/node/i18n.mjs');
  // A literal that is a message key is translated by the Node table, not by the page.
  const messageKeys = new Set([...table.matchAll(/^ {2}("(?:[^"\\]|\\.)*"): \[/gm)].map((m) => JSON.parse(m[1])));
  const src = read('miniapp/node/techstack.mjs');
  const labels = new Set();
  for (const m of src.matchAll(/'(?:[^'\\]|\\.)*'/g)) {
    const value = m[0].slice(1, -1);
    if (CJK.test(value) && !messageKeys.has(value)) labels.add(value);
  }
  assert.ok(labels.size > 0, 'no tech-stack labels found');
  const missing = [...labels].filter((l) => !catalogKeys.has(l));
  assert.deepEqual(missing, [], `tech-stack labels with no English reading:\n${missing.join('\n')}`);
});

test('the client localises the names it renders', () => {
  const src = read('miniapp/client/app.js');
  assert.ok(src.includes('esc(displayText(c.author))'), 'the commit row shows the raw author name');
  assert.ok(src.includes('esc(displayText(name))'), 'the person drawer shows the raw name');
  assert.ok(src.includes('plainName(name)'), 'the avatar slices the marked name');
});

test('the charts render', async () => {
  const charts = await import('../miniapp/client/charts.js');
  const point = { x: 3, y: 4, r: 2, label: 'a', color: '#fff', username: 'a' };
  const out = charts.scatter({ points: [point] });
  assert.ok(out.includes('<svg'), 'the scatter chart is empty');
  for (const quadrant of ['全能型 ↗', '协作型', '产出型', '轻量参与']) {
    assert.ok(out.includes(quadrant), `the scatter chart lost the ${quadrant} label`);
  }
  assert.ok(!out.includes('undefined'), 'the scatter chart has an undefined value');
});
