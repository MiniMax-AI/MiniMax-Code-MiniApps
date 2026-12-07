import assert from 'node:assert/strict';

import { normalizeTags } from '../miniapp/node/store.mjs';
import { resolveInside } from '../miniapp/node/fsx.mjs';
import { classify, canWrite, STATE_RELS } from '../miniapp/node/policy.mjs';
import { noteFileName } from '../miniapp/node/prompts.mjs';
import { noteTemplateById, NOTE_TEMPLATES } from '../miniapp/node/note-templates.mjs';

let checks = 0;
const check = (label, fn) => {
  fn();
  checks += 1;
  process.stdout.write(`ok ${label}\n`);
};

check('tags: 去掉 #、去重、trim', () => {
  assert.deepEqual(normalizeTags(['#路由 ', '路由', '', '  x  ']), ['路由', 'x']);
});

check('tags: 截断到 24 字、最多 6 个', () => {
  assert.equal(normalizeTags(['a'.repeat(40)])[0].length, 24);
  assert.equal(normalizeTags(Array.from({ length: 9 }, (_, i) => `t${i}`)).length, 6);
});

check('tags: 非数组得到空列表', () => {
  assert.deepEqual(normalizeTags('nope'), []);
});

check('classify: 笔记、课程、状态、其他', () => {
  assert.equal(classify('notes/a.md').id, 'notes');
  assert.equal(classify('lessons/a.html').id, 'lesson');
  assert.equal(classify(STATE_RELS.notes).id, 'appState');
  assert.equal(classify('random/file.txt').id, 'other');
});

check('canWrite: 提炼会话只写笔记', () => {
  assert.equal(canWrite('note', 'notes/a.md'), true);
  assert.equal(canWrite('note', 'lessons/a.html', { targetFile: 'lessons/a.html' }), false);
});

check('canWrite: 课程会话只写自己那一课', () => {
  assert.equal(canWrite('lesson', 'lessons/a.html', { targetFile: 'lessons/a.html' }), true);
  assert.equal(canWrite('lesson', 'lessons/b.html', { targetFile: 'lessons/a.html' }), false);
});

check('resolveInside: 词法越界被拒绝', () => {
  assert.throws(() => resolveInside('.', '../outside.txt'), /path_outside_workspace/);
});

check('resolveInside: 不存在的新文件仍被允许', () => {
  const resolved = resolveInside('.', 'node/.selftest-missing.txt');
  assert.match(resolved, /selftest-missing\.txt$/);
});

check('noteFileName: 生成 .md 并去掉非法字符', () => {
  const name = noteFileName('第 3 课 · 问答卡');
  assert.match(name, /^notes\/.+\.md$/);
  assert.ok(!/[:*?"<>|]/.test(name));
});

check('noteTemplateById: 未知模板回落到默认', () => {
  assert.equal(noteTemplateById('nope').id, NOTE_TEMPLATES[0].id);
  assert.equal(noteTemplateById(NOTE_TEMPLATES[1].id).id, NOTE_TEMPLATES[1].id);
});

process.stdout.write(`\n${checks} checks passed\n`);
