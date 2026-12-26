const MODIFIER_WORDS = new Set([
  'public', 'private', 'protected', 'internal', 'static', 'virtual', 'override',
  'abstract', 'async', 'synchronized', 'final', 'native', 'unsafe', 'extern',
  'inline', 'pub', 'export', 'default', 'readonly', 'const', 'new', 'partial',
  'sealed', 'operator', 'implicit', 'explicit', 'required', 'event', 'volatile',
  'transient', 'def', 'fn', 'func', 'mut', 'ref', 'out', 'in', 'var'
]);

const CONTROL_WORDS = new Set([
  'if', 'for', 'foreach', 'while', 'do', 'else', 'switch', 'case', 'catch', 'try',
  'finally', 'return', 'throw', 'using', 'lock', 'new', 'typeof', 'sizeof',
  'nameof', 'yield', 'await', 'fixed', 'checked', 'unchecked', 'in', 'is', 'as',
  'when', 'where', 'select', 'insert', 'delete', 'update', 'from', 'assert',
  'elif', 'except', 'raise', 'with', 'lambda', 'print', 'import', 'global',
  'nonlocal', 'del', 'pass', 'and', 'or', 'not', 'true', 'false', 'null',
  'undefined', 'super', 'this', 'base', 'void'
]);

export function matchSignature(codeLine) {
  const text = codeLine.trim();
  if (!text) return null;
  let head = text;
  const brace = head.indexOf('{');
  const arrow = head.indexOf('=>');
  if (brace >= 0) head = text.slice(0, brace);
  else if (arrow >= 0) head = text.slice(0, arrow);
  const open = head.indexOf('(');
  if (open < 0) return null;
  const before = head.slice(0, open).trim();
  if (!before) return null;
  let depth = 1;
  let close = -1;
  for (let i = open + 1; i < head.length; i++) {
    const ch = head.charAt(i);
    if (ch === '(') depth += 1;
    else if (ch === ')') { depth -= 1; if (depth === 0) { close = i; break; } }
  }
  if (close < 0) return null;
  const params = head.slice(open + 1, close).trim();
  const tail = head.slice(close + 1).trim();
  if (tail.startsWith('where') || tail.startsWith('throws')) return null;
  const tokens = before.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const name = tokens[tokens.length - 1];
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  if (CONTROL_WORDS.has(name)) return null;
  if (tokens.length > 1 && tokens[tokens.length - 2] === 'new') return null;
  const modifiers = [];
  const rest = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (MODIFIER_WORDS.has(token)) modifiers.push(token);
    else rest.push(token);
  }
  return {
    name: name,
    returnType: rest.join(' '),
    params: params,
    modifiers: modifiers
  };
}

export function matchProperty(codeLine) {
  const text = codeLine.trim();
  if (!text || text.indexOf('(') >= 0) return null;
  const match = text.match(/^(?<mods>(?:(?:public|private|protected|internal|static|virtual|override|abstract|new|readonly|const)\s+)*)(?<type>[\w<>\[\],\.\?]+)\s+(?<name>[A-Za-z_$][\w$]*)\s*(?:\{|=>)/);
  if (!match) return null;
  if (!/(\{\s*get|\{\s*set|=>\s*\S)/.test(text)) return null;
  return {
    name: match.groups.name,
    type: match.groups.type,
    modifiers: (match.groups.mods || '').split(/\s+/).filter(Boolean)
  };
}

export function matchField(codeLine) {
  let text = codeLine.trim();
  if (!text) return null;
  const eq = text.search(/=(?!=)/);
  const left = eq >= 0 ? text.slice(0, eq) : text;
  if (left.indexOf('(') >= 0) return null;
  if (/[{}]/.test(left)) return null;
  const match = left.match(/^(?<mods>(?:(?:public|private|protected|internal|static|readonly|const|final|volatile|transient|event)\s+)*)(?<type>[\w<>\[\],\.]+)\s+(?<name>[A-Za-z_$][\w$]*)\s*(?:=|;|,|$)/);
  if (!match) return null;
  const modifiers = (match.groups.mods || '').split(/\s+/).filter(Boolean);
  return {
    name: match.groups.name,
    type: match.groups.type,
    modifiers: modifiers,
    isConst: modifiers.indexOf('const') >= 0 || modifiers.indexOf('final') >= 0
  };
}
const TYPE_RE = {
  csharp: /^\s*(?<mods>(?:(?:public|private|protected|internal|static|sealed|abstract|partial|readonly|unsafe|new)\s+)*)(?<kw>class|interface|struct|enum|record)\s+(?<name>[A-Za-z_]\w*)/,
  java: /^\s*(?<mods>(?:(?:public|private|protected|abstract|final|static|sealed)\s+)*)(?<kw>class|interface|enum|record)\s+(?<name>[A-Za-z_]\w*)/,
  typescript: /^\s*(?<mods>(?:(?:export|default|declare|public|private|protected|abstract|async|readonly)\s+)*)(?<kw>class|interface|enum|type|namespace)\s+(?<name>[A-Za-z_$][\w$]*)/,
  javascript: /^\s*(?<mods>(?:(?:export|default|async)\s+)*)(?<kw>class)\s+(?<name>[A-Za-z_$][\w$]*)/,
  go: /^\s*(?<kw>type)\s+(?<name>[A-Za-z_]\w*)/,
  rust: /^\s*(?<mods>(?:(?:pub|async|unsafe|extern|default)\s+)*)(?<kw>struct|trait|enum|impl|mod)\s+(?<name>[A-Za-z_]\w*)/,
  kotlin: /^\s*(?<mods>(?:(?:public|private|protected|internal|open|abstract|sealed|data)\s+)*)(?<kw>class|interface|object|enum)\s+(?<name>[A-Za-z_]\w*)/,
  swift: /^\s*(?<mods>(?:(?:public|private|internal|open|final|static)\s+)*)(?<kw>class|struct|enum|protocol|extension)\s+(?<name>[A-Za-z_]\w*)/,
  php: /^\s*(?<mods>(?:(?:public|private|protected|final|abstract|static)\s+)*)(?<kw>class|interface|trait|enum)\s+(?<name>[A-Za-z_]\w*)/,
  c: /^\s*(?<kw>struct|union|enum)\s+(?<name>[A-Za-z_]\w*)/,
  cpp: /^\s*(?<mods>(?:(?:public|private|protected|static|virtual|inline|explicit|constexpr|friend)\s+)*)(?<kw>class|struct|enum|union)\s+(?<name>[A-Za-z_]\w*)/,
  dart: /^\s*(?<mods>(?:(?:abstract|final|base|interface|mixin|sealed)\s+)*)(?<kw>class|mixin|enum|extension)\s+(?<name>[A-Za-z_]\w*)/,
  ruby: /^\s*(?<kw>class|module)\s+(?<name>[A-Za-z_]\w*)/,
  vue: null
};

const KIND_MAP = {
  class: 'class', interface: 'interface', struct: 'struct', enum: 'enum',
  record: 'record', trait: 'trait', impl: 'impl', type: 'type',
  namespace: 'namespace', module: 'module', object: 'object',
  protocol: 'interface', extension: 'extension', mixin: 'mixin', union: 'struct', mod: 'namespace'
};

export function matchType(codeLine, language) {
  const re = TYPE_RE[language];
  if (!re) return null;
  const match = re.exec(codeLine);
  if (!match || !match.groups) return null;
  return {
    name: match.groups.name,
    kind: KIND_MAP[match.groups.kw] || 'class',
    modifiers: (match.groups.mods || '').split(/\s+/).filter(Boolean),
    rest: (match.groups.rest || '').trim()
  };
}

export function scanMembers(file) {
  if (file.language === 'python' || file.language === 'ruby') scanIndent(file);
  else scanCLike(file);
}

function firstMeaningful(notes) {
  for (const note of notes) {
    const clean = note.replace(/[=\-—–·|/\\<>─═━┄┈＿～~]+/g, ' ').trim();
    const letters = clean.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '');
    if (letters.length >= 4) return clean;
  }
  return '';
}

export function collectDoc(records, index) {
  const docs = [];
  const notes = [];
  let i = index - 1;
  while (i >= 0) {
    const rec = records[i];
    if (rec.code.trim()) break;
    if (rec.doc) docs.unshift(rec.doc);
    for (const note of rec.notes) notes.unshift(note);
    i -= 1;
  }
  const doc = docs.join(' ').replace(/<\/?summary>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return { doc: doc, notes: notes, summary: doc || firstMeaningful(notes) };
}
function scanCLike(file) {
  const records = file.records;
  const depthBefore = [];
  const depthAfter = [];
  let depth = 0;
  for (const rec of records) {
    depthBefore.push(depth);
    for (const ch of rec.code) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
    }
    depthAfter.push(depth);
  }
  const containers = [];
  for (let i = 0; i < records.length; i++) {
    const found = matchType(records[i].code, file.language);
    if (!found) continue;
    let bodyStart = i;
    let guard = 0;
    while (bodyStart < records.length && records[bodyStart].code.indexOf('{') < 0 && guard < 8) {
      const line = records[bodyStart].code.trim();
      const continuation = /^(public|private|protected|internal|static|final|abstract|sealed|export|default|open|data|readonly|partial|unsafe|pub|async|const|where|class|interface|struct|enum|record|:|\()/i.test(line);
      if (bodyStart > i && line && !continuation) break;
      bodyStart += 1;
      guard += 1;
    }
    if (bodyStart >= records.length) continue;
    const bodyDepth = depthAfter[bodyStart];
    let end = records.length - 1;
    for (let k = bodyStart + 1; k < records.length; k++) {
      if (depthBefore[k] < bodyDepth) { end = k - 1; break; }
    }
    const info = collectDoc(records, i);
    const type = {
      id: file.rel + '#' + found.name,
      name: found.name,
      kind: found.kind,
      modifiers: found.modifiers,
      file: file.rel,
      line: records[i].n,
      endLine: records[end].n,
      doc: info.doc,
      notes: info.notes,
      summary: info.summary,
      inherits: extractInherits(found.rest),
      methods: [],
      fields: [],
      language: file.language
    };
    containers.push({ type: type, bodyStart: bodyStart, bodyEnd: end, bodyDepth: bodyDepth });
    file.types.push(type);
  }
  for (const entry of containers) {
    for (let k = entry.bodyStart + 1; k <= entry.bodyEnd; k++) {
      const rec = records[k];
      if (depthBefore[k] !== entry.bodyDepth) continue;
      if (matchType(rec.code, file.language)) continue;
      const info = collectDoc(records, k);
      const sig = matchSignature(rec.code);
      if (sig) {
        const isCtor = sig.returnType === '' && sig.name === entry.type.name;
        const bodyEnd = findBodyEnd(records, depthBefore, depthAfter, k, entry.bodyDepth);
        entry.type.methods.push({
          id: entry.type.id + '.' + sig.name,
          name: sig.name,
          kind: isCtor ? 'constructor' : 'method',
          owner: entry.type.id,
          ownerName: entry.type.name,
          file: file.rel,
          language: file.language,
          line: rec.n,
          endLine: bodyEnd >= 0 ? records[bodyEnd].n : rec.n,
          signature: rec.code.trim(),
          returnType: sig.returnType || (isCtor ? '' : 'void'),
          params: parseParams(sig.params),
          modifiers: sig.modifiers,
          isStatic: sig.modifiers.indexOf('static') >= 0,
          isAsync: sig.modifiers.indexOf('async') >= 0,
          doc: info.doc,
          notes: info.notes,
          summary: info.summary,
          body: bodyEnd >= 0 ? sliceBody(records, k, bodyEnd) : rec.code
        });
        continue;
      }
      const prop = matchProperty(rec.code);
      if (prop) {
        entry.type.fields.push({
          id: entry.type.id + '.' + prop.name,
          name: prop.name,
          kind: 'property',
          type: prop.type,
          owner: entry.type.id,
          ownerName: entry.type.name,
          file: file.rel,
          line: rec.n,
          modifiers: prop.modifiers,
          doc: info.doc,
          summary: info.summary
        });
        continue;
      }
      const field = matchField(rec.code);
      if (field) {
        entry.type.fields.push({
          id: entry.type.id + '.' + field.name,
          name: field.name,
          kind: field.isConst ? 'const' : 'field',
          type: field.type,
          owner: entry.type.id,
          ownerName: entry.type.name,
          file: file.rel,
          line: rec.n,
          modifiers: field.modifiers,
          doc: info.doc,
          summary: info.summary
        });
      }
    }
  }
  collectFileFunctions(file, records, depthBefore, depthAfter);
}

function findBodyEnd(records, depthBefore, depthAfter, start, bodyDepth) {
  let opened = false;
  for (let k = start; k < records.length; k++) {
    if (!opened) {
      if (depthAfter[k] > bodyDepth) { opened = true; continue; }
      if (records[k].code.indexOf('=>') >= 0 || records[k].code.indexOf(';') >= 0) return -1;
      continue;
    }
    if (depthBefore[k] <= bodyDepth) return k - 1;
  }
  return records.length - 1;
}

function sliceBody(records, start, end) {
  const parts = [];
  for (let k = start; k <= end && k < records.length; k++) parts.push(records[k].code);
  return parts.join('\n');
}

export function parseParams(raw) {
  if (!raw) return [];
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of raw) {
    if (ch === '(' || ch === '[' || ch === '<') depth += 1;
    if (ch === ')' || ch === ']' || ch === '>') depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  const out = [];
  for (const part of parts) {
    const clean = part.trim();
    if (!clean) continue;
    const tokens = clean.split(/\s+/).filter(Boolean);
    const modifiers = [];
    while (tokens.length > 1 && MODIFIER_WORDS.has(tokens[0])) modifiers.push(tokens.shift());
    const name = tokens.length ? tokens[tokens.length - 1].replace(/[=].*$/, '') : '';
    const type = tokens.slice(0, -1).join(' ');
    out.push({ name: name, type: type, modifiers: modifiers, raw: clean });
  }
  return out;
}

function extractInherits(rest) {
  const out = [];
  const m1 = rest.match(/extends\s+([A-Za-z_$][\w$<>\.]*)/);
  if (m1) out.push(m1[1]);
  const m2 = rest.match(/implements\s+([^{]+)/);
  if (m2) {
    for (const item of m2[1].split(',')) {
      const clean = item.trim().split('<')[0].trim();
      if (clean) out.push(clean);
    }
  }
  const m3 = rest.match(/:\s*([A-Za-z_$][\w$<>\.]*)/);
  if (m3 && out.length === 0) out.push(m3[1]);
  return out;
}

function collectFileFunctions(file, records, depthBefore, depthAfter) {
  const lang = file.language;
  for (let k = 0; k < records.length; k++) {
    if (depthBefore[k] !== 0) continue;
    const code = records[k].code;
    let name = '';
    let params = '';
    if (lang === 'go') {
      const m = code.match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(([^)]*)\)/);
      if (m) { name = m[1]; params = m[2]; }
    } else if (lang === 'rust') {
      const m = code.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
      if (m) { name = m[1]; params = m[2]; }
    } else if (lang === 'javascript' || lang === 'typescript') {
      const m = code.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/);
      if (m) { name = m[1]; params = m[2]; }
    }
    if (!name) continue;
    const info = collectDoc(records, k);
    const bodyEnd = findBodyEnd(records, depthBefore, depthAfter, k, 0);
    file.functions.push({
      id: file.rel + '#fn.' + name,
      name: name,
      kind: 'function',
      owner: null,
      ownerName: file.name,
      file: file.rel,
      language: lang,
      line: records[k].n,
      endLine: bodyEnd >= 0 ? records[bodyEnd].n : records[k].n,
      signature: code.trim(),
      returnType: '',
      params: parseParams(params),
      modifiers: [],
      isStatic: false,
      isAsync: code.indexOf('async') >= 0,
      doc: info.doc,
      notes: info.notes,
      summary: info.summary,
      body: bodyEnd >= 0 ? sliceBody(records, k, bodyEnd) : code
    });
  }
}
function scanIndent(file) {
  const records = file.records;
  const indentOf = (rec) => rec.code.match(/^\s*/)[0].length;
  const stack = [];
  for (let k = 0; k < records.length; k++) {
    const rec = records[k];
    const code = rec.code.trim();
    if (!code) continue;
    const indent = indentOf(rec);
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const classMatch = code.match(/^(class|module)\s+([A-Za-z_]\w*)\s*(\(([^)]*)\))?/);
    if (classMatch) {
      const info = collectDoc(records, k);
      const type = {
        id: file.rel + '#' + classMatch[2],
        name: classMatch[2],
        kind: classMatch[1] === 'module' ? 'module' : 'class',
        modifiers: [],
        file: file.rel,
        line: rec.n,
        endLine: rec.n,
        doc: info.doc,
        notes: info.notes,
        summary: info.summary,
        inherits: classMatch[4] ? classMatch[4].split(',').map((x) => x.trim()) : [],
        methods: [],
        fields: [],
        language: file.language
      };
      file.types.push(type);
      stack.push({ indent: indent, type: type });
      continue;
    }
    const defMatch = code.match(/^(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
    if (!defMatch) continue;
    const info = collectDoc(records, k);
    const owner = stack.length ? stack[stack.length - 1].type : null;
    let endIndex = k;
    for (let j = k + 1; j < records.length; j++) {
      if (!records[j].code.trim()) continue;
      if (indentOf(records[j]) <= indent) break;
      endIndex = j;
    }
    const method = {
      id: (owner ? owner.id : file.rel + '#fn') + '.' + defMatch[2],
      name: defMatch[2],
      kind: 'method',
      owner: owner ? owner.id : null,
      ownerName: owner ? owner.name : file.name,
      file: file.rel,
      language: file.language,
      line: rec.n,
      endLine: records[endIndex].n,
      signature: code,
      returnType: '',
      params: parseParams(defMatch[3]),
      modifiers: [],
      isStatic: false,
      isAsync: Boolean(defMatch[1]),
      doc: info.doc,
      notes: info.notes,
      summary: info.summary,
      body: sliceBody(records, k, endIndex)
    };
    if (owner) owner.methods.push(method);
    else file.functions.push(method);
  }
  for (const type of file.types) {
    for (const method of type.methods) {
      const found = method.body.match(/self\.([A-Za-z_]\w*)\s*=/g);
      if (!found) continue;
      const names = [];
      for (const raw of found) {
        const name = raw.replace('self.', '').replace(/\s*=$/, '');
        if (names.indexOf(name) < 0) names.push(name);
      }
      for (const name of names) {
        type.fields.push({
          id: type.id + '.' + name,
          name: name,
          kind: 'field',
          type: '',
          owner: type.id,
          ownerName: type.name,
          file: file.rel,
          line: method.line,
          modifiers: [],
          doc: '',
          summary: '在 ' + method.name + ' 中赋值的实例字段'
        });
      }
    }
  }
}
