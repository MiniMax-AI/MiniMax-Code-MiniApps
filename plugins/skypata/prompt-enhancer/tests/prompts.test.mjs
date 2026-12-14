import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMcodeArgs, renderUserPrompt } from '../miniapp/node/server.mjs';

const TEMPLATE = 'USER REQUEST:\n{input}\nEND';
const TICK = String.fromCharCode(96);

test('user input is inserted verbatim', () => {
  const input = 'cost $5 & $1 $& $\' $$ ' + TICK + ' tail';
  assert.equal(renderUserPrompt(TEMPLATE, input), 'USER REQUEST:\n' + input + '\nEND');
});

test('replacement patterns in user input are not interpreted', () => {
  for (const pattern of ['$&', '$1', "$'", '$$', TICK]) {
    assert.ok(renderUserPrompt(TEMPLATE, pattern).includes(pattern), pattern);
  }
});

test('--permission off is not passed by default', () => {
  const args = buildMcodeArgs({
    modelId: 'minimax/MiniMax-M3.1-Flash',
    effort: '',
    unrestricted: false,
    systemPromptPath: '/tmp/system.md',
    workDir: '/tmp/work',
    outFile: '/tmp/out.txt',
  });
  assert.equal(args.includes('--permission'), false);
});

test('--permission off is passed only when explicitly requested', () => {
  const args = buildMcodeArgs({
    modelId: 'minimax/MiniMax-M3.1-Flash',
    effort: '',
    unrestricted: true,
    systemPromptPath: '/tmp/system.md',
    workDir: '/tmp/work',
    outFile: '/tmp/out.txt',
  });
  const at = args.indexOf('--permission');
  assert.deepEqual(args.slice(at, at + 2), ['--permission', 'off']);
});

test('the run is capped at two assistant steps', () => {
  const args = buildMcodeArgs({
    modelId: 'minimax/MiniMax-M3.1-Flash',
    effort: '',
    unrestricted: false,
    systemPromptPath: '/tmp/system.md',
    workDir: '/tmp/work',
    outFile: '/tmp/out.txt',
  });
  const at = args.indexOf('--max-steps');
  assert.deepEqual(args.slice(at, at + 2), ['--max-steps', '2']);
});

test('effort is only sent for a concrete level', () => {
  const base = {
    modelId: 'minimax/MiniMax-M3.1-Flash',
    unrestricted: false,
    systemPromptPath: '/tmp/system.md',
    workDir: '/tmp/work',
    outFile: '/tmp/out.txt',
  };
  assert.equal(buildMcodeArgs({ ...base, effort: 'default' }).includes('--effort'), false);
  const args = buildMcodeArgs({ ...base, effort: 'high' });
  const at = args.indexOf('--effort');
  assert.deepEqual(args.slice(at, at + 2), ['--effort', 'high']);
});
