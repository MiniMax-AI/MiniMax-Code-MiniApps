export const SENTINEL = '脑图秒成·教学注释';
export const LEGACY_SENTINEL = '代码脑图·教学注释';

const PREFIX = {
  csharp: '//', java: '//', typescript: '//', javascript: '//', kotlin: '//',
  swift: '//', php: '//', go: '//', rust: '//', c: '//', cpp: '//', dart: '//',
  python: '#', ruby: '#', vue: '//'
};

export function commentPrefix(language) {
  return PREFIX[language] || '//';
}

function box(width) {
  return '─'.repeat(width);
}

export function buildBlock(prefix, title, rows, indent) {
  const lines = [];
  const pad = ' ' + indent;
  lines.push(indent + prefix + ' ' + box(58));
  lines.push(indent + prefix + '  ' + title);
  for (const row of rows) {
    if (!row) continue;
    lines.push(indent + prefix + '  ' + row);
  }
  lines.push(indent + prefix + '  ' + SENTINEL + '：以上为「脑图秒成」自动生成的教师讲解，可自由修改或删除。');
  lines.push(indent + prefix + ' ' + box(58));
  return lines;
}

function describeMethod(model, method, options) {
  const callers = (method.callers || []).map((id) => {
    const caller = model.methods.find((m) => m.id === id);
    return caller ? (caller.ownerName + '.' + caller.name + '()（' + caller.file + ' 第 ' + caller.line + ' 行）') : id;
  });
  const callees = (method.callees || []).map((id) => {
    const callee = model.methods.find((m) => m.id === id);
    return callee ? (callee.ownerName + '.' + callee.name + '()') : id;
  });
  const owner = model.types.find((t) => t.id === method.owner);
  const params = (method.params || []).map((p) => (p.type ? p.type + ' ' + p.name : p.name)).join('、');
  const what = method.summary || derivedPurpose(method, owner);
  const why = [];
  if (owner) {
    if (owner.methods.length === 1) why.push('它是 ' + owner.name + ' 对外唯一的方法，要做这件事只能找它。');
    else why.push('它是 ' + owner.name + ' 的 ' + owner.methods.length + ' 个方法之一，负责这一段处理。');
  }
  if (method.layer && owner && owner.layer && method.layer !== owner.layer) {
    why.push('它属于「' + method.layer + '」，和它所属的类不在同一层，注意调用方向。');
  }
  if (callers.length === 0) {
    why.push('目前工程里没有别处调用它——可能是对外入口，也可能是还没接上的代码，值得确认一下。');
  } else {
    why.push('它被 ' + callers.length + ' 处调用' + (options.verbose ? '：' + callers.join('、') : '，调用点见「由谁调用」一栏。'));
  }
  const delegate = callees.length
    ? '它把活分给：' + callees.join('、') + '；自己负责剩下那部分。'
    : '它不委托给任何其它方法，全部自己处理完（纯计算或纯转发）。';
  const invoke = method.isStatic
    ? '这是 static 方法，通过「类名.方法名()」直接调用，不用先 new 对象。'
    : '这是实例方法，要先 new 一个 ' + (owner ? owner.name : '对象') + '，再用「对象.方法名()」调用。';
  const args = params ? '参数：' + params + '。' : '它不需要参数。';
  const ret = method.kind === 'constructor'
    ? '它返回一个新对象。'
    : (method.returnType ? '返回：' + method.returnType + '。' : '它不返回结果，只做事情（void）。');
  const next = nextRead(model, method, callees);
  const thread = threadNote(model, method);
  return {
    title: '方法：' + method.name + (method.summary ? ' —— ' + firstSentence(method.summary) : ''),
    rows: [
      '做什么：' + what,
      '为何存在：' + why.join(' '),
      '怎么调用：' + invoke + ' ' + args + ' ' + ret,
      '怎么委托：' + delegate,
      '由谁调用：' + (callers.length ? callers.join('、') : '暂无（可能是入口）'),
      '线程：' + thread,
      '下一步读哪里：' + next
    ]
  };
}

function derivedPurpose(method, owner) {
  const params = (method.params || []).map((p) => p.name).filter(Boolean);
  const ownerState = owner ? owner.fields.filter((f) => f.kind !== 'property').map((f) => f.name) : [];
  const parts = [];
  if (params.length) parts.push('接收 ' + params.join('、'));
  else parts.push('不需要参数');
  if (ownerState.length) parts.push('会用到本对象保存的 ' + ownerState.slice(0, 3).join('、'));
  else parts.push('不依赖对象状态');
  if (method.returnType && method.kind !== 'constructor') parts.push('产出 ' + method.returnType);
  else parts.push('不产出结果');
  return parts.join('，') + '。';
}

function nextRead(model, method, callees) {
  if (callees.length) {
    const first = model.methods.find((m) => m.id === (method.callees || [])[0]);
    if (first) return '接着看 ' + first.ownerName + '.' + first.name + '()（' + first.file + ' 第 ' + first.line + ' 行）——它是它最核心的下一步。';
  }
  if (model.entry && model.entry.id !== method.id) {
    return '回到入口 ' + model.entry.ownerName + '.' + model.entry.name + '()，看看它是在哪一步调用到这里的。';
  }
  if (model.core && model.core.id !== method.id) {
    return '接着读核心方法 ' + model.core.ownerName + '.' + model.core.name + '()（' + model.core.file + ' 第 ' + model.core.line + ' 行）。';
  }
  return '把这一层读完，再看「新手阅读路线」里下一步指的层。';
}

function threadNote(model, method) {
  const hit = model.threading.hits.find((h) => h.method.id === method.id);
  if (!hit) return '本方法没有 async/await/lock 等并发写法：纯同步调用，可以放心地在任意线程调用。';
  return '本方法涉及：' + hit.labels.join('、') + '。如果它会被回调或事件触发，就要注意它可能运行在别人的线程上。';
}

function describeType(model, type) {
  const callers = [];
  for (const method of type.methods) {
    for (const id of method.callers || []) {
      const caller = model.methods.find((m) => m.id === id);
      const label = caller ? (caller.ownerName + '.' + caller.name + '()  ·  ' + caller.file + ' 第 ' + caller.line + ' 行') : id;
      if (callers.indexOf(label) < 0) callers.push(label);
    }
  }
  const methods = type.methods.map((m) => m.name + '()');
  const fields = type.fields.map((f) => f.name);
  const rows = [];
  rows.push('做什么：' + (type.summary || ('它是 ' + type.kind + ' ' + type.name + '，属于「' + (type.layer || '未分层') + '」。')));
  if (fields.length) rows.push('关键字段：' + fields.join('、') + '。');
  if (methods.length) rows.push('主要方法：' + methods.join('、') + '。');
  rows.push('由谁调用：' + (callers.length ? callers.join('、') : '暂无外部调用（可能是最底层或对外入口）'));
  const layer = model.layers.find((l) => l.name === type.layer);
  if (layer && layer.dependsOn.length) rows.push('它把活交给：' + layer.dependsOn.join('、') + '（下层）。');
  if (layer && layer.dependedBy.length) rows.push('上层谁在用它：' + layer.dependedBy.join('、') + '。');
  rows.push('线程：' + (model.threading.hits.some((h) => h.method.owner === type.id)
    ? '这个类里有涉及 ' + model.threading.hits.filter((h) => h.method.owner === type.id).flatMap((h) => h.labels).join('、') + ' 的方法，注意调用时机。'
    : '整个类没有并发写法，可以按普通同步代码来读。'));
  rows.push('下一步读哪里：' + (methods.length ? ('先读 ' + methods[0] + '，再读 ' + (methods[1] || '剩下的方法') + '。') : '这个类没有方法，重点看它的字段怎么被别处使用。'));
  return { title: '类：' + type.name + (type.summary ? ' —— ' + firstSentence(type.summary) : ''), rows: rows };
}

function firstSentence(text) {
  if (!text) return '';
  const clean = String(text).replace(/\s+/g, ' ').trim();
  const cut = clean.split(/[。；;]/)[0];
  return cut.length > 60 ? cut.slice(0, 60) + '…' : cut;
}
export function buildTeachingPlan(model, parsedFiles, options) {
  const opts = options || {};
  const only = opts.onlyFiles && opts.onlyFiles.length ? opts.onlyFiles : null;
  const verbose = Boolean(opts.verbose);
  const files = [];
  let totalBlocks = 0;
  let totalLines = 0;
  const byFile = new Map();
  for (const file of model.files) {
    if (only && only.indexOf(file.rel) < 0) continue;
    const entry = { file: file.rel, language: file.language, header: [], insertions: [], blocks: 0, addedLines: 0 };
    byFile.set(file.rel, entry);
    files.push(entry);
  }
  for (const type of model.types) {
    const entry = byFile.get(type.file);
    if (!entry) continue;
    if (opts.includeTypes === false) continue;
    const prefix = commentPrefix(type.language);
    const info = describeType(model, type);
    const lines = buildBlock(prefix, info.title, info.rows, indentOf(parsedFiles, type.file, type.line));
    entry.insertions.push({ line: type.line, indent: indentOf(parsedFiles, type.file, type.line), lines: lines, label: '类 ' + type.name, kind: 'type' });
    entry.blocks += 1;
    entry.addedLines += lines.length;
  }
  for (const method of model.methods) {
    const entry = byFile.get(method.file);
    if (!entry) continue;
    if (opts.includeMethods === false) continue;
    const prefix = commentPrefix(method.language);
    const info = describeMethod(model, method, { verbose: verbose });
    const lines = buildBlock(prefix, info.title, info.rows, indentOf(parsedFiles, method.file, method.line));
    entry.insertions.push({ line: method.line, indent: indentOf(parsedFiles, method.file, method.line), lines: lines, label: '方法 ' + method.ownerName + '.' + method.name, kind: 'method' });
    entry.blocks += 1;
    entry.addedLines += lines.length;
  }
  for (const field of model.fields) {
    const entry = byFile.get(field.file);
    if (!entry) continue;
    if (opts.includeFields === false) continue;
    if (!field.key) continue;
    const prefix = commentPrefix(field.language || 'csharp');
    const title = '字段：' + field.ownerName + '.' + field.name + (field.type ? ' : ' + field.type : '');
    const rows = [];
    rows.push('做什么：' + (field.summary || ('它是 ' + field.ownerName + ' 用来保存「' + field.name + '」的成员。')));
    rows.push('为什么重要：' + (field.kind === 'const' ? '它是常量——协议里写死的值，改了所有地方都会跟着变。' : '它被外部读写的次数：' + (field.inbound || 0) + ' 次。'));
    const lines = buildBlock(prefix, title, rows, indentOf(parsedFiles, field.file, field.line));
    entry.insertions.push({ line: field.line, indent: indentOf(parsedFiles, field.file, field.line), lines: lines, label: '字段 ' + field.name, kind: 'field' });
    entry.blocks += 1;
    entry.addedLines += lines.length;
  }
  for (const entry of files) {
    if (opts.includeHeader === false) continue;
    const file = model.files.find((f) => f.rel === entry.file);
    const prefix = commentPrefix(entry.language);
    const layer = model.layers.find((l) => l.files.indexOf(entry.file) >= 0);
    const rows = [];
    rows.push('作用：' + (file && file.purpose ? file.purpose : '（文件头没有写明职责，按类型名推断）'));
    if (layer) {
      rows.push('在整体里的位置：第 ' + (layer.order + 1) + ' 层「' + layer.name + '」' +
        (layer.dependsOn.length ? '，它把活交给下层：' + layer.dependsOn.join('、') : '（没有再往下调用别的层）') +
        (layer.dependedBy.length ? '；上层用它：' + layer.dependedBy.join('、') : ''));
    }
    rows.push('新手提示：' + beginnerHint(model, entry.file));
    const lines = buildBlock(prefix, '文件：' + entry.file, rows, '');
    entry.header = lines;
    entry.blocks += 1;
    entry.addedLines += lines.length;
  }
  for (const entry of files) {
    entry.insertions.sort((a, b) => b.line - a.line);
    totalBlocks += entry.blocks;
    totalLines += entry.addedLines;
  }
  return { files: files, totals: { files: files.length, blocks: totalBlocks, addedLines: totalLines } };
}

function indentOf(parsedFiles, rel, line) {
  const file = parsedFiles.find((f) => f.rel === rel);
  if (!file || !file.records) return '';
  const rec = file.records.find((r) => r.n === line);
  if (!rec) return '';
  return rec.code.match(/^\s*/)[0];
}

function beginnerHint(model, rel) {
  const file = model.files.find((f) => f.rel === rel);
  if (!file) return '先看这个文件在整体里的位置，再逐个方法读。';
  const types = model.types.filter((t) => t.file === rel);
  const methods = model.methods.filter((m) => m.file === rel);
  const parts = [];
  if (types.length) parts.push('这个文件有 ' + types.length + ' 个类型：' + types.map((t) => t.name).join('、'));
  if (methods.length) parts.push('一共 ' + methods.length + ' 个方法');
  parts.push('建议按「先看常量 → 再看核心方法 → 最后看调用方」的顺序读');
  return parts.join('，') + '。';
}

export function applyTeachingPlan(content, entry) {
  const eol = content.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
  let lines = content.split(/\r\n|\r|\n/);
  const insertions = entry.insertions.slice().sort((a, b) => b.line - a.line);
  // The file header marker is looked up in the original file, not in the result: every
  // inserted block carries the marker itself, so testing the result would always report
  // "already annotated" and the file header would never be written to disk.
  const hadHeader = content.indexOf(SENTINEL) >= 0 || content.indexOf(LEGACY_SENTINEL) >= 0;
  let applied = 0;
  let skipped = 0;
  let addedLines = 0;
  for (const insertion of insertions) {
    const index = insertion.line - 1;
    if (index < 0 || index >= lines.length) { skipped += 1; continue; }
    const lookBack = lines.slice(Math.max(0, index - 16), index).join('\n');
    if (lookBack.indexOf(SENTINEL) >= 0 || lookBack.indexOf(LEGACY_SENTINEL) >= 0) { skipped += 1; continue; }
    lines = lines.slice(0, index).concat(insertion.lines, lines.slice(index));
    applied += 1;
    addedLines += insertion.lines.length;
  }
  let out = lines.join(eol);
  if (entry.header && entry.header.length && !hadHeader) {
    out = entry.header.join(eol) + eol + eol + out;
    applied += 1;
    addedLines += entry.header.length;
  }
  return { content: out, applied: applied, skipped: skipped, addedLines: addedLines };
}

