export function buildModel(files, rootPath, options) {
  const types = [];
  const methods = [];
  const fields = [];
  for (const file of files) {
    for (const type of file.types) {
      types.push(type);
      for (const method of type.methods) methods.push(method);
      for (const field of type.fields) fields.push(field);
    }
    for (const fn of file.functions) methods.push(fn);
  }
  const typeByName = new Map();
  for (const type of types) if (!typeByName.has(type.name)) typeByName.set(type.name, type);
  const typeById = new Map(types.map((t) => [t.id, t]));
  const methodById = new Map(methods.map((m) => [m.id, m]));
  const methodByName = new Map();
  for (const method of methods) {
    const list = methodByName.get(method.name) || [];
    list.push(method);
    methodByName.set(method.name, list);
  }
  const edges = [];
  for (const method of methods) {
    const localTypes = inferLocalTypes(method.body);
    for (const param of method.params || []) {
      if (!param.type || !param.name) continue;
      const typeName = param.type.replace(/^out\s+/, '').replace(/^ref\s+/, '').replace(/<.*$/, '').replace(/\[\]$/, '').trim();
      if (typeByName.has(typeName)) localTypes[param.name] = typeName;
    }
    const calls = extractCalls(method.body);
    for (const call of calls) {
      const chain = call.chain;
      const last = chain[chain.length - 1];
      const receiver = chain.length > 1 ? chain[chain.length - 2] : null;
      if (chain.length === 1) {
        const owner = method.owner ? typeById.get(method.owner) : null;
        let target = owner ? owner.methods.find((m) => m.name === last) : null;
        if (!target) {
          const candidates = methodByName.get(last) || [];
          if (candidates.length === 1) target = candidates[0];
        }
        if (target && target.id !== method.id) edges.push(makeEdge(method, target, 'call', call.text));
        else if (!target) edges.push(makeEdge(method, null, 'external', call.text, last));
        continue;
      }
      let ownerType = typeByName.get(receiver);
      if (!ownerType && receiver === 'this' && method.owner) ownerType = typeById.get(method.owner);
      if (!ownerType && localTypes[receiver]) ownerType = typeByName.get(localTypes[receiver]);
      if (ownerType) {
        const target = ownerType.methods.find((m) => m.name === last);
        if (target) { edges.push(makeEdge(method, target, 'call', call.text)); continue; }
        const field = ownerType.fields.find((f) => f.name === last);
        if (field) { edges.push(makeEdge(method, field, 'field', call.text)); continue; }
        edges.push(makeEdge(method, null, 'external', call.text, chain.join('.')));
        continue;
      }
      const localType = localTypes[receiver];
      if (localType) {
        const targetType = typeByName.get(localType);
        if (targetType) {
          const target = targetType.methods.find((m) => m.name === last);
          if (target) { edges.push(makeEdge(method, target, 'call', call.text)); continue; }
          const field = targetType.fields.find((f) => f.name === last);
          if (field) { edges.push(makeEdge(method, field, 'field', call.text)); continue; }
        }
      }
      edges.push(makeEdge(method, null, 'external', call.text, chain.join('.')));
    }
    for (const item of extractConstructions(method.body)) {
      const target = typeByName.get(item.name);
      if (!target) continue;
      const ctor = target.methods.find((m) => m.kind === 'constructor');
      edges.push(makeEdge(method, ctor || target, 'new', item.text));
    }
  }
  for (const type of types) {
    for (const base of type.inherits || []) {
      const parent = typeByName.get(base);
      if (parent) edges.push(makeEdge(type, parent, 'inherit', type.name + ' : ' + base));
    }
  }
  const layers = buildLayers(files, types, methods, edges, typeById);
  const entry = findEntry(methods, layers);
  for (const method of methods) {
    method.layer = layerOfMethod(method, layers);
    method.inbound = edges.filter((e) => e.to === method.id).length;
    method.outbound = edges.filter((e) => e.from === method.id).length;
    method.callers = edges.filter((e) => e.to === method.id && e.kind === 'call').map((e) => e.from);
    method.callees = edges.filter((e) => e.from === method.id && e.kind === 'call').map((e) => e.to);
  }
  for (const field of fields) {
    field.inbound = edges.filter((e) => e.to === field.id).length;
    field.key = field.kind === 'const' || field.inbound > 0 || Boolean(field.doc);
  }
  for (const type of types) {
    type.inbound = edges.filter((e) => e.to === type.id).length;
    type.outbound = edges.filter((e) => e.from === type.id).length;
    type.methodCount = type.methods.length;
  }
  const core = pickCore(methods, entry, layers);
  const chain = buildChain(entry, core, edges, methodById);
  return {
    rootPath: rootPath,
    files: files.map((f) => ({
      rel: f.rel, name: f.name, language: f.language, lines: f.lineCount,
      bytes: f.bytes, truncated: f.truncated, role: f.header.role,
      purpose: f.header.purpose, headerNotes: f.header.notes.slice(0, 12),
      typeIds: f.types.map((t) => t.id)
    })),
    types: types,
    methods: methods,
    fields: fields,
    edges: edges,
    layers: layers,
    entry: entry,
    core: core,
    chain: chain,
    options: options || {}
  };
}

function makeEdge(from, to, kind, text, externalName) {
  return {
    from: from.id,
    fromName: from.name,
    to: to ? to.id : null,
    toName: to ? to.name : (externalName || ''),
    kind: kind,
    file: from.file,
    line: from.line,
    text: text
  };
}
export function inferLocalTypes(body) {
  const map = {};
  if (!body) return map;
  const patterns = [
    /([A-Z][\w<>\[\],\.]*)\s+([A-Za-z_]\w*)\s*=\s*new\s+([A-Z][\w<>\[\],\.]*)/g,
    /([A-Z][\w<>\[\],\.]*)\s+([A-Za-z_]\w*)\s*=/g,
    /var\s+([A-Za-z_]\w*)\s*=\s*new\s+([A-Z][\w<>\[\],\.]*)/g,
    /const\s+([A-Za-z_]\w*)\s*=\s*new\s+([A-Z][\w<>\[\],\.]*)/g,
    /let\s+([A-Za-z_]\w*)\s*=\s*new\s+([A-Z][\w<>\[\],\.]*)/g,
    /([A-Za-z_]\w*)\s*:\s*([A-Z][\w<>\[\],\.]*)\s*=/g
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(body)) !== null) {
      if (match.length === 4) map[match[2]] = match[3];
      else if (match.length === 3) map[match[1]] = match[2];
    }
  }
  return map;
}

export function extractCalls(body) {
  const out = [];
  if (!body) return out;
  const re = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g;
  let match;
  while ((match = re.exec(body)) !== null) {
    const chain = match[1].split('.').map((x) => x.trim()).filter(Boolean);
    if (!chain.length) continue;
    if (chain[0] === 'new') continue;
    if (chain.length === 1 && /^(if|for|while|switch|catch|return|typeof|sizeof|foreach|do|else|lock|using|await|yield|throw|assert|print|println|printf)$/i.test(chain[0])) continue;
    const before = body.slice(Math.max(0, match.index - 12), match.index);
    if (/new\s+$/.test(before)) continue;
    out.push({ chain: chain, text: match[1] + '(...)' });
  }
  return out;
}

export function extractConstructions(body) {
  const out = [];
  if (!body) return out;
  const re = /\bnew\s+([A-Z][\w]*)/g;
  let match;
  while ((match = re.exec(body)) !== null) out.push({ name: match[1], text: 'new ' + match[1] + '(...)' });
  return out;
}

function roleFromNames(names) {
  const joined = names.join(' ');
  if (/(Main|main|entry|start|Program|Startup|Demo|Example|Sample)/.test(joined)) return '入口/演示层';
  if (/(Protocol|Codec|Frame|Packet|Serial|Bytes|Crc)/.test(joined)) return '协议层';
  if (/(Parser|Decoder|Reader|Splitter|Chunk)/.test(joined)) return '拆帧层';
  if (/(Service|Manager|Handler|Controller|Business|Processor)/.test(joined)) return '业务层';
  if (/(Repository|Dao|Store|Database|Entity|Model)/.test(joined)) return '数据层';
  if (/(Client|Api|Http|Socket|Transport)/.test(joined)) return '通信层';
  return '核心层';
}

function buildLayers(files, types, methods, edges, typeById) {
  const map = new Map();
  const ensure = (name) => {
    if (!map.has(name)) {
      map.set(name, { id: 'layer:' + name, name: name, purpose: '', files: [], typeIds: [], methodIds: [], dependsOn: [], dependedBy: [], order: 0 });
    }
    return map.get(name);
  };
  for (const file of files) {
    let name = file.header.role;
    if (!name) {
      const names = file.types.map((t) => t.name).concat(file.functions.map((f) => f.name));
      name = roleFromNames(names);
    }
    const layer = ensure(name);
    layer.files.push(file.rel);
    if (!layer.purpose && file.header.purpose) layer.purpose = file.header.purpose;
    for (const type of file.types) {
      layer.typeIds.push(type.id);
      type.layer = layer.name;
      for (const method of type.methods) { layer.methodIds.push(method.id); method.layer = layer.name; }
    }
    for (const fn of file.functions) { layer.methodIds.push(fn.id); fn.layer = layer.name; }
  }
  const layers = Array.from(map.values());
  const layerOfId = new Map();
  for (const layer of layers) {
    for (const id of layer.typeIds) layerOfId.set(id, layer.name);
    for (const id of layer.methodIds) layerOfId.set(id, layer.name);
  }
  for (const edge of edges) {
    if (!edge.to) continue;
    const fromLayer = layerOfId.get(edge.from);
    const toLayer = layerOfId.get(edge.to);
    if (!fromLayer || !toLayer || fromLayer === toLayer) continue;
    const from = layers.find((l) => l.name === fromLayer);
    const to = layers.find((l) => l.name === toLayer);
    if (!from || !to) continue;
    if (from.dependsOn.indexOf(to.name) < 0) from.dependsOn.push(to.name);
    if (to.dependedBy.indexOf(from.name) < 0) to.dependedBy.push(from.name);
  }
  const order = topoOrder(layers);
  for (const layer of layers) layer.order = order.indexOf(layer.name);
  return layers.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

function topoOrder(layers) {
  const indegree = new Map();
  for (const layer of layers) indegree.set(layer.name, 0);
  for (const layer of layers) {
    for (const dep of layer.dependsOn) {
      if (indegree.has(dep)) indegree.set(dep, indegree.get(dep) + 1);
    }
  }
  const queue = layers.filter((l) => indegree.get(l.name) === 0).map((l) => l.name);
  const out = [];
  while (queue.length) {
    const name = queue.shift();
    out.push(name);
    const layer = layers.find((l) => l.name === name);
    if (!layer) continue;
    for (const dep of layer.dependsOn) {
      if (!indegree.has(dep)) continue;
      indegree.set(dep, indegree.get(dep) - 1);
      if (indegree.get(dep) === 0) queue.push(dep);
    }
  }
  for (const layer of layers) if (out.indexOf(layer.name) < 0) out.push(layer.name);
  return out;
}

function layerOfMethod(method, layers) {
  for (const layer of layers) {
    if (layer.methodIds.indexOf(method.id) >= 0) return layer.name;
    if (method.owner && layer.typeIds.indexOf(method.owner) >= 0) return layer.name;
  }
  return '';
}

function findEntry(methods, layers) {
  const candidates = methods.filter((m) => {
    const name = m.name.toLowerCase();
    return name === 'main' || name === 'start' || name === 'run' || name === 'entrypoint';
  });
  if (!candidates.length) return null;
  const score = (m) => (m.ownerName === 'Program' ? 0 : 1) + (m.layer && /入口|演示/.test(m.layer) ? 0 : 5);
  candidates.sort((a, b) => score(a) - score(b));
  return candidates[0];
}

function pickCoreLayer(layers, entryLayer) {
  let best = '';
  let bestScore = -1;
  for (const layer of layers) {
    if (layer.name === entryLayer) continue;
    const text = layer.purpose || '';
    let score = layer.typeIds.length;
    if (/核心|最重要|最核心|重点|容易写错|复杂|最容易/.test(text)) score += 10;
    if (score > bestScore) { bestScore = score; best = layer.name; }
  }
  return best;
}

function methodScore(method, methods) {
  let cross = 0;
  let same = 0;
  for (const id of method.callers || []) {
    const caller = methods.find((m) => m.id === id);
    if (caller && caller.layer && method.layer && caller.layer !== method.layer) cross += 1;
    else same += 1;
  }
  return cross * 3 + same * 2 + method.outbound;
}

function pickCore(methods, entry, layers) {
  const entryLayer = entry ? entry.layer : '';
  const deep = methods.filter((m) => m !== entry && m.kind === 'method' && m.layer !== entryLayer);
  const pool = deep.length ? deep : methods.filter((m) => m !== entry && m.kind === 'method');
  if (!pool.length) return null;
  const coreLayer = pickCoreLayer(layers || [], entryLayer);
  const inCore = coreLayer ? pool.filter((m) => m.layer === coreLayer) : [];
  const candidates = inCore.length ? inCore : pool;
  candidates.sort((a, b) => methodScore(b, methods) - methodScore(a, methods));
  return candidates[0];
}

function buildChain(entry, core, edges, methodById) {
  if (!entry) return [];
  const adjacency = new Map();
  for (const edge of edges) {
    if (edge.kind !== 'call' || !edge.to) continue;
    const list = adjacency.get(edge.from) || [];
    list.push(edge);
    adjacency.set(edge.from, list);
  }
  let trail = null;
  if (core && core.id !== entry.id) {
    const queue = [[entry.id, [entry.id]]];
    const seen = new Set([entry.id]);
    while (queue.length && !trail) {
      const current = queue.shift();
      for (const edge of adjacency.get(current[0]) || []) {
        if (seen.has(edge.to)) continue;
        seen.add(edge.to);
        const next = current[1].concat([edge.to]);
        if (edge.to === core.id) { trail = next; break; }
        queue.push([edge.to, next]);
      }
    }
  }
  if (!trail) trail = [entry.id];
  let current = methodById.get(trail[trail.length - 1]);
  let guard = 0;
  while (current && guard < 3) {
    const next = edges.find((edge) => {
      if (edge.kind !== 'call' || !edge.to) return false;
      if (edge.from !== current.id) return false;
      const target = methodById.get(edge.to);
      if (!target) return false;
      return target.layer !== current.layer && trail.indexOf(edge.to) < 0;
    });
    if (!next) break;
    trail.push(next.to);
    current = methodById.get(next.to);
    guard += 1;
  }
  return trail.map((id) => methodById.get(id)).filter(Boolean);
}
