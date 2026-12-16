import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCoordination } from '../miniapp/node/coordination.mjs';

test('remote preparation never monopolizes the installation directory', async () => {
  const c = createCoordination();
  const gate = Promise.withResolvers();
  const preview = c.prepare(() => gate.promise);
  try {
    await assert.rejects(c.prepare(async () => 2), { code: 'MUTATION_BUSY', status: 409 });
    assert.equal(await c.read(() => 3), 3);
    assert.equal(await c.write(() => 4), 4);
  } finally {
    gate.resolve();
    await preview;
  }
});

test('readers share a stable tree and a pending writer excludes new readers and writers', async () => {
  const c = createCoordination();
  const scanned = Promise.withResolvers();
  const swapping = Promise.withResolvers();
  const release = Promise.withResolvers();
  const seen = [];
  const reading = c.read(async () => { await scanned.promise; seen.push('old'); });
  await c.read(() => seen.push('parallel'));
  const writing = c.write(async () => {
    seen.push('begin');
    swapping.resolve();
    await release.promise;
    seen.push('end');
  });
  const second = c.read(() => seen.push('new'));
  await assert.rejects(c.write(() => {}), { code: 'MUTATION_BUSY' });
  scanned.resolve();
  await swapping.promise;
  assert.deepEqual(seen, ['parallel', 'old', 'begin']);
  release.resolve();
  await Promise.all([reading, writing, second]);
  assert.deepEqual(seen, ['parallel', 'old', 'begin', 'end', 'new']);
});

test('errors release both lanes and readers never inherit a failed writer', async () => {
  const c = createCoordination();
  const failure = () => { throw new Error('test'); };
  for (const lane of ['prepare', 'read', 'write']) {
    await assert.rejects(c[lane](failure), /test/);
    assert.equal(await c[lane](() => 'ok'), 'ok');
  }
  const failed = c.write(failure);
  const next = c.read(() => 7);
  await assert.rejects(failed);
  assert.equal(await next, 7);
});

test('revisions bind the service, target directory, marker and per-plugin changes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'market-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const c = createCoordination({ dataDir: root });
  const target = join(root, 'sample');
  const version = () => c.targetRevision(root, 'sample');
  assert.equal(version(), 'absent');
  await mkdir(target);
  const initial = version();
  assert.notEqual(initial, 'absent');
  assert.notEqual(createCoordination({ dataDir: root }).targetRevision(root, 'sample'), initial);
  const source = c.sourceRevision();
  c.assertSource(source);
  const oldSignal = c.sourceSignal();
  c.invalidateSource();
  assert.equal(oldSignal.reason.code, 'SOURCE_CHANGED');
  assert.equal(c.sourceSignal().aborted, false);
  assert.throws(() => c.assertSource(source), { code: 'SOURCE_CHANGED', status: 409 });
  c.changed(root, 'other');
  assert.equal(version(), initial);
  assert.equal(c.targetEpoch(root, 'sample'), 0);
  c.changed(root, 'sample');
  assert.equal(c.targetEpoch(root, 'sample'), 1);
  const changed = version();
  assert.notEqual(changed, initial);
  await writeFile(join(target, '.miniapp-market-owner'), '0'.repeat(129));
  const stamped = version();
  assert.notEqual(stamped, changed);
  await rename(target, join(root, 'backup'));
  await mkdir(target);
  await writeFile(join(target, '.miniapp-market-owner'), '0'.repeat(129));
  assert.notEqual(version(), stamped);
});
