import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureDir } from './helpers.mjs';
import { readJob, writeJob } from '../miniapp/node/export/job-state.mjs';

test('job state publication tolerates a brief Windows lock and preserves the last snapshot on permanent failure', t => {
  const dir = fs.mkdtempSync(path.join(fixtureDir('job-state'), 'status-'));
  writeJob(dir, { status: 'prepared' });
  const rename = fs.renameSync;
  let attempts = 0;
  let persistent = false;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === path.join(dir, 'job.json') && (++attempts <= 2 || persistent)) {
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    }
    return rename(source, target);
  });
  if (process.platform === 'win32') {
    writeJob(dir, { status: 'running' });
    assert.equal(attempts, 3);
    assert.equal(readJob(dir).status, 'running');
  }
  const before = readJob(dir);
  persistent = true;
  attempts = 0;
  assert.throws(() => writeJob(dir, { status: 'succeeded' }), /locked/);
  assert.equal(attempts, process.platform === 'win32' ? 5 : 1);
  assert.deepEqual(readJob(dir), before);
  assert.deepEqual(fs.readdirSync(dir), ['job.json']);
});
