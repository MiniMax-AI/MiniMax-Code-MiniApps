import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { analyzeCallGraph, buildCallGraph } from '../miniapp/node/call-graph.mjs';

const nodeById = (model, id) => model.nodes.find((node) => node.id === id);

test('detects a javascript call chain and assigns depths', () => {
  const model = buildCallGraph([
    {
      path: 'src/app.js',
      text: [
        'export function main() {',
        '  loadConfig();',
        '}',
        'export function loadConfig() {',
        '  parse();',
        '}',
        'export function parse() {',
        '  return 1;',
        '}',
      ].join('\n'),
    },
  ]);

  assert.equal(nodeById(model, 'src/app.js::main').depth, 0);
  assert.equal(nodeById(model, 'src/app.js::loadConfig').depth, 1);
  assert.equal(nodeById(model, 'src/app.js::parse').depth, 2);
  assert.equal(model.stats.internalEdgeCount, 2);
  assert.equal(model.stats.ambiguousCount, 0);
});

test('links calls across files through imports', () => {
  const model = buildCallGraph([
    { path: 'src/app.js', text: "import { parse } from './util.js';\nexport function main() {\n  parse();\n}\n" },
    { path: 'src/util.js', text: 'export function parse() {\n  return 1;\n}\n' },
  ]);

  const edge = model.edges.find((item) => item.from === 'src/app.js::main');
  assert.equal(edge.to, 'src/util.js::parse');
  assert.equal(edge.external, false);
});

test('does not link ambiguous same-name symbols but counts them', () => {
  const model = buildCallGraph([
    { path: 'a/one.js', text: 'export function run() {\n  return 1;\n}\n' },
    { path: 'b/two.js', text: 'export function run() {\n  return 2;\n}\n' },
    { path: 'c/main.js', text: 'export function main() {\n  run();\n}\n' },
  ]);

  assert.equal(model.stats.ambiguousCount, 1);
  assert.equal(model.edges.filter((item) => item.external === false).length, 0);
});

test('aggregates unmatched calls into external nodes', () => {
  const model = buildCallGraph([
    { path: 'src/app.js', text: 'export function main() {\n  console.log(1);\n  console.log(2);\n}\n' },
  ]);

  const external = model.nodes.find((node) => node.external === true);
  assert.equal(external.id, 'ext::log');
  assert.equal(external.kind, 'external');
  assert.equal(model.stats.externalNodeCount, 1);
  assert.equal(model.edges.some((item) => item.to === 'ext::log'), true);
});

test('ignores calls inside comments and string literals', () => {
  const model = buildCallGraph([
    {
      path: 'src/app.js',
      text: [
        '// ghostCall();',
        '/* ghostCall(); */',
        'export function main() {',
        "  const text = 'ghostCall()';",
        '  return text;',
        '}',
      ].join('\n'),
    },
  ]);

  assert.equal(model.edges.length, 0);
  assert.equal(model.nodes.some((node) => node.id === 'ext::ghostCall'), false);
});

test('detects python definitions by indentation', () => {
  const model = buildCallGraph([
    {
      path: 'app.py',
      text: ['def outer():', '    inner()', '', 'def inner():', '    return 1', ''].join('\n'),
    },
  ]);

  assert.equal(nodeById(model, 'app.py::outer').depth, 0);
  assert.equal(nodeById(model, 'app.py::inner').depth, 1);
});

test('survives mutual recursion without infinite depth', () => {
  const model = buildCallGraph([
    {
      path: 'src/loop.js',
      text: ['export function ping() {', '  pong();', '}', 'export function pong() {', '  ping();', '}'].join('\n'),
    },
  ]);

  const ping = nodeById(model, 'src/loop.js::ping');
  const pong = nodeById(model, 'src/loop.js::pong');
  assert.ok(ping.depth <= 12);
  assert.ok(pong.depth <= 12);
  assert.equal(model.edges.length, 2);
});

test('links member calls only when the member name is unique in the project', () => {
  const unique = buildCallGraph([
    { path: 'src/util.js', text: 'export function helper() {\n  return 1;\n}\n' },
    { path: 'src/main.js', text: 'export function main() {\n  obj.helper();\n}\n' },
  ]);
  assert.equal(unique.edges.some((item) => item.to === 'src/util.js::helper'), true);

  const ambiguous = buildCallGraph([
    { path: 'a/util.js', text: 'export function helper() {\n  return 1;\n}\n' },
    { path: 'b/util.js', text: 'export function helper() {\n  return 2;\n}\n' },
    { path: 'src/main.js', text: 'export function main() {\n  obj.helper();\n}\n' },
  ]);
  assert.equal(ambiguous.edges.some((item) => item.to === 'a/util.js::helper'), false);
  assert.equal(ambiguous.edges.some((item) => item.to === 'b/util.js::helper'), false);
});

test('reports limits and node statistics', () => {
  const model = buildCallGraph([
    { path: 'src/app.js', text: 'export function main() {\n  return 1;\n}\n' },
  ]);

  assert.equal(model.stats.nodeCount, 1);
  assert.equal(model.stats.limits.maxFiles, 3000);
  assert.equal(model.stats.limits.maxNodes, 1500);
  assert.equal(model.stats.limits.maxExternalNodes, 200);
});

test('caps external nodes and reports how many were dropped', () => {
  const calls = [];
  for (let i = 0; i < 205; i += 1) calls.push(`  externalCall${i}();`);
  const model = buildCallGraph([
    { path: 'src/app.js', text: ['export function main() {', ...calls, '}'].join('\n') },
  ]);

  assert.equal(model.stats.externalNodeCount, 200);
  assert.equal(model.stats.externalCallCount, 205);
  assert.equal(model.stats.externalDroppedCount, 5);
  assert.equal(model.stats.externalTruncated, true);
});

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { layoutCallGraph } = require('../miniapp/client/call-graph.js');

test('lays out nodes in depth layers with bezier edges', () => {
  const layout = layoutCallGraph({
    nodes: [
      { id: 'a', label: 'main', depth: 0, external: false },
      { id: 'b', label: 'load', depth: 1, external: false },
      { id: 'c', label: 'log', depth: 2, external: true },
    ],
    edges: [
      { from: 'a', to: 'b', external: false },
      { from: 'b', to: 'c', external: true },
    ],
  });

  assert.equal(layout.nodes.length, 3);
  assert.equal(layout.edges.length, 2);
  const main = layout.nodes.find((node) => node.node.id === 'a');
  const load = layout.nodes.find((node) => node.node.id === 'b');
  assert.equal(load.y < main.y, true, '被调用方应位于调用方上方');
  assert.match(layout.edges[0].path, /^M /);
  assert.equal(layout.width >= 640, true);
  assert.equal(layout.height >= 360, true);
});

/* 修改备注：2026-12-19，Mavis，新增三档视图的模型变换测试 */

const { aggregateByFile, buildNeighborhood, pickDefaultFocus, prepareModel } = require(
  '../miniapp/client/call-graph.js',
);

const sampleModel = {
  nodes: [
    { id: 'a.js::main', label: 'main', file: 'src/a.js', line: 1, external: false },
    { id: 'a.js::helper', label: 'helper', file: 'src/a.js', line: 5, external: false },
    { id: 'b.js::run', label: 'run', file: 'src/b.js', line: 2, external: false },
    { id: 'b.js::deep', label: 'deep', file: 'src/b.js', line: 8, external: false },
    { id: 'c.js::leaf', label: 'leaf', file: 'src/c.js', line: 3, external: false },
    { id: 'ext::log', label: 'log', external: true },
  ],
  edges: [
    { from: 'a.js::main', to: 'a.js::helper', external: false },
    { from: 'a.js::main', to: 'b.js::run', external: false },
    { from: 'a.js::helper', to: 'b.js::run', external: false },
    { from: 'b.js::run', to: 'b.js::deep', external: false },
    { from: 'b.js::deep', to: 'c.js::leaf', external: false },
    { from: 'a.js::main', to: 'ext::log', external: true },
  ],
};

test('aggregates methods into files and folds cross-file calls by count', () => {
  const result = aggregateByFile(sampleModel);

  assert.equal(result.level, 'file');
  assert.equal(result.nodes.length, 4);
  const byId = new Map(result.nodes.map((node) => [node.id, node]));
  assert.equal(byId.get('file:src/a.js').methodCount, 2);
  assert.equal(byId.get('file:src/b.js').methodCount, 2);
  assert.equal(byId.get('file:src/a.js').depth, 0);
  assert.equal(byId.get('file:src/c.js').depth, 2);

  const cross = result.edges.find((edge) => edge.from === 'file:src/a.js' && edge.to === 'file:src/b.js');
  assert.equal(cross.count, 2);
  assert.equal(result.edges.some((edge) => edge.from === edge.to), false);
  assert.equal(result.nodes.some((node) => node.id === 'file:__external__' && node.external), true);
  assert.equal(result.edges.find((edge) => edge.to === 'file:__external__').count, 1);
});

test('builds an upstream and downstream neighborhood around a focus node', () => {
  const result = buildNeighborhood(sampleModel, ['b.js::run'], 1, 1);
  const ids = result.nodes.map((node) => node.id);

  assert.equal(ids.includes('b.js::run'), true);
  assert.equal(ids.includes('a.js::main'), true);
  assert.equal(ids.includes('a.js::helper'), true);
  assert.equal(ids.includes('b.js::deep'), true);
  assert.equal(ids.includes('c.js::leaf'), false);
  assert.equal(result.nodes.find((node) => node.id === 'b.js::run').focus, true);
  assert.equal(result.nodes.find((node) => node.id === 'a.js::main').context, true);
});

test('picks the root with the most downstream calls as default focus', () => {
  assert.equal(pickDefaultFocus(sampleModel), 'a.js::main');
});

test('prepareModel dispatches to file, focus and drill-down views', () => {
  assert.equal(prepareModel(sampleModel, { mode: 'file' }).level, 'file');
  assert.equal(prepareModel(sampleModel, { mode: 'focus' }).focusId, 'a.js::main');
  const drilled = prepareModel(sampleModel, { mode: 'method', drillFile: 'src/b.js' });
  assert.equal(drilled.nodes.some((node) => node.id === 'b.js::run'), true);
  assert.equal(drilled.nodes.find((node) => node.id === 'b.js::run').focus, true);
  assert.equal(drilled.nodes.find((node) => node.id === 'c.js::leaf').context, true);
});

test('skips documentation and data files when scanning a project', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'call-graph-scan-test-'));
  try {
    await writeFile(join(dir, 'app.js'), 'export function main() { return 1; }\n', 'utf8');
    await writeFile(join(dir, 'NOTES.md'), '```js\nexport function fake() { return 2; }\n```\n', 'utf8');
    await writeFile(join(dir, 'data.json'), '{"function": "fake"}\n', 'utf8');
    const model = await analyzeCallGraph(dir);
    assert.deepEqual(model.nodes.map((node) => node.id), ['app.js::main']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
