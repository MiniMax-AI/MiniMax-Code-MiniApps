import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  importCurriculum,
  loadSnapshot,
  normalizeCurriculum,
  normalizeTags,
  readMeta,
  trimLastTurn,
  wantsRewrite,
  curriculumChanged,
  EMPTY_CURRICULUM,
} from '../miniapp/node/store.mjs';
import { resetCourses, resetWorkspace } from '../miniapp/node/clean.mjs';
import { resolveInside } from '../miniapp/node/fsx.mjs';
import { classify, canWrite, STATE_RELS } from '../miniapp/node/policy.mjs';
import { buildContextPacket, lessonFollowUpRule, noteFileName } from '../miniapp/node/prompts.mjs';
import { noteTemplateById, NOTE_TEMPLATES } from '../miniapp/node/note-templates.mjs';

let checks = 0;
const check = async (label, fn) => {
  await fn();
  checks += 1;
  process.stdout.write(`ok ${label}\n`);
};

const tempRoot = () => mkdtempSync(path.join(tmpdir(), 'wb-selftest-'));

const writeJson = (root, rel, value) => {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

await check('tags: 去掉 #、去重、trim', () => {
  assert.deepEqual(normalizeTags(['#路由 ', '路由', '', '  x  ']), ['路由', 'x']);
});

await check('tags: 截断到 24 字、最多 6 个', () => {
  assert.equal(normalizeTags(['a'.repeat(40)])[0].length, 24);
  assert.equal(normalizeTags(Array.from({ length: 9 }, (_, i) => `t${i}`)).length, 6);
});

await check('tags: 非数组得到空列表', () => {
  assert.deepEqual(normalizeTags('nope'), []);
});

await check('classify: 笔记、课程、状态、其他', () => {
  assert.equal(classify('notes/a.md').id, 'notes');
  assert.equal(classify('lessons/a.html').id, 'lesson');
  assert.equal(classify(STATE_RELS.notes).id, 'appState');
  assert.equal(classify('random/file.txt').id, 'other');
});

await check('canWrite: 提炼会话只写笔记', () => {
  assert.equal(canWrite('note', 'notes/a.md'), true);
  assert.equal(canWrite('note', 'lessons/a.html', { targetFile: 'lessons/a.html' }), false);
});

await check('canWrite: 课程会话只写自己那一课', () => {
  assert.equal(canWrite('lesson', 'lessons/a.html', { targetFile: 'lessons/a.html' }), true);
  assert.equal(canWrite('lesson', 'lessons/b.html', { targetFile: 'lessons/a.html' }), false);
});

await check('lessonFollowUpRule: 只答疑不动文件，点名才改本课，整节重写交给按钮', () => {
  const rule = lessonFollowUpRule({ title: '第 3 课 · 路由', target: 'C:\\ws\\lessons\\0003-x.html' });
  assert.match(rule, /0003-x\.html/, '规则里没有本课文件路径');
  assert.match(rule, /不要动文件/, '没有禁止纯答疑时改文件');
  assert.match(rule, /让用户点课程页的「重新生成」/, '没把整节重写交回按钮');
  assert.match(rule, /不改课纲/, '没有课纲边界');
});

await check('buildContextPacket: 「待第 N 课」只进目标课的交接段', () => {
  const curriculum = {
    modules: [
      {
        title: 'M',
        lessons: [
          { no: 1, title: '一', status: 'done' },
          { no: 2, title: '二', status: 'active' },
          { no: 3, title: '三', status: 'planned' },
        ],
      },
    ],
  };
  const packet = buildContextPacket({
    workspace: { name: 'W', root: 'R', mission: '# 使命' },
    curriculum,
    lesson: { no: 2, title: '二', objective: 'o', minutes: 20 },
    records: [
      { title: '路由分发', excerpt: '看懂了 app.route。' },
      { title: '待第 2 课：补 inner_id', excerpt: 'inner_id 的来历留给第 2 课。' },
      { title: '待第 3 课：补 GT 回写', excerpt: '文本回写留给第 3 课。' },
    ],
    mainSession: null,
  });
  assert.match(packet, /前序课程留给本课的交接/);
  assert.match(packet, /inner_id 的来历留给第 2 课/);
  assert.match(packet, /路由分发/, '普通学习记录被交接筛选吃掉了');
  assert.doesNotMatch(packet, /待第 3 课/, '别的课的交接泄漏进了本课种子');
});

await check('源级守卫：新开追问带上本课目标', () => {
  const agent = readFileSync(new URL('../miniapp/node/agent.mjs', import.meta.url), 'utf8');
  const at = agent.indexOf('追问续接会话');
  assert.ok(at > 0, '找不到续接 prompt');
  assert.match(agent.slice(at, at + 900), /目标：\$\{lesson\.objective/, '续接 prompt 丢掉了本课目标');
});

await check('源级守卫：追问轮带规则层，文件没变不刷新课纲', () => {
  const agent = readFileSync(new URL('../miniapp/node/agent.mjs', import.meta.url), 'utf8');
  const wired = agent.match(/const rule = lessonRuleFor\(ws, session\)/g) || [];
  assert.equal(wired.length, 2, 'send 与 continueTurn 都要带追问规则');
  assert.match(agent, /untouched && current\.file === target/, '纯答疑也会刷新课纲时间戳');
});

await check('resolveInside: 词法越界被拒绝', () => {
  assert.throws(() => resolveInside('.', '../outside.txt'), /path_outside_workspace/);
});

await check('resolveInside: 不存在的新文件仍被允许', () => {
  const resolved = resolveInside('.', 'node/.selftest-missing.txt');
  assert.match(resolved, /selftest-missing\.txt$/);
});

await check('noteFileName: 生成 .md 并去掉非法字符', () => {
  const name = noteFileName('第 3 课 · 问答卡');
  assert.match(name, /^notes\/.+\.md$/);
  assert.ok(!/[:*?"<>|]/.test(name));
});

await check('noteTemplateById: 未知模板回落到默认', () => {
  assert.equal(noteTemplateById('nope').id, NOTE_TEMPLATES[0].id);
  assert.equal(noteTemplateById(NOTE_TEMPLATES[1].id).id, NOTE_TEMPLATES[1].id);
});

await check('classify: 学习记录归到 records', () => {
  assert.equal(classify('learning-records/0001-x.md').id, 'records');
  assert.equal(canWrite('lesson', 'learning-records/0001-x.md', { targetFile: 'lessons/a.html' }), true);
  assert.equal(canWrite('main', 'learning-records/0001-x.md'), false);
});

await check('normalizeCurriculum: restart 丢掉旧的课程文件与状态', () => {
  const previous = {
    modules: [
      {
        id: 'm1',
        title: '旧模块',
        lessons: [{ id: 'l1', no: 1, title: '旧课', status: 'done', file: 'lessons/0001-旧课.html', sessionId: 's1' }],
      },
    ],
  };
  const next = { modules: [{ title: '新模块', lessons: [{ title: '旧课', objective: 'x', minutes: 20 }] }] };
  const kept = normalizeCurriculum(next, previous, 'topic').value;
  assert.equal(kept.modules[0].lessons[0].status, 'done', '不带 restart 时按标题保留进度');
  assert.equal(kept.modules[0].lessons[0].file, 'lessons/0001-旧课.html');
  const restarted = normalizeCurriculum({ ...next, restart: true }, previous, 'topic').value;
  assert.equal(restarted.modules[0].lessons[0].status, 'planned');
  assert.equal(restarted.modules[0].lessons[0].file, '');
  assert.equal(restarted.modules[0].lessons[0].sessionId, '');
});

await check('importCurriculum: restart 在导入时被消费掉', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.curriculum, {
    schemaVersion: 1,
    restart: true,
    modules: [{ title: 'M', lessons: [{ title: 'L', objective: 'o', minutes: 20 }] }],
  });
  const imported = await importCurriculum(root, { topic: 't' });
  assert.equal(imported.restarted, true);
  assert.equal(imported.curriculum.modules[0].lessons[0].status, 'planned');
  const saved = JSON.parse(readFileSync(path.join(root, STATE_RELS.curriculum), 'utf8'));
  assert.equal(saved.restart, undefined, 'restart 不写回文件');
});

await check('resetCourses: 删课程与记录、清批注和课程会话', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.curriculum, {
    schemaVersion: 1,
    modules: [
      {
        title: 'M',
        lessons: [
          { id: 'l1', no: 1, title: 'L', status: 'done', file: 'lessons/0001-l.html', sessionId: 's1' },
        ],
      },
    ],
  });
  mkdirSync(path.join(root, 'lessons'), { recursive: true });
  writeFileSync(path.join(root, 'lessons', '0001-l.html'), '<p>x</p>', 'utf8');
  mkdirSync(path.join(root, 'learning-records'), { recursive: true });
  writeFileSync(path.join(root, 'learning-records', '0001-r.md'), '# R\n', 'utf8');
  writeJson(root, STATE_RELS.annotations, { schemaVersion: 1, items: [{ id: 'a1', lessonId: 'l1', quote: 'q', note: 'n' }] });
  writeJson(root, STATE_RELS.sessions, {
    schemaVersion: 1,
    sessions: {
      s1: { id: 's1', kind: 'lesson', targetId: 'l1', updatedAt: 1, messages: [] },
      s2: { id: 's2', kind: 'main', updatedAt: 1, messages: [] },
    },
  });
  const result = await resetCourses(root);
  assert.equal(result.sessions, 1);
  assert.equal(existsSync(path.join(root, 'lessons', '0001-l.html')), false);
  assert.equal(existsSync(path.join(root, 'learning-records', '0001-r.md')), false);
  assert.equal(existsSync(path.join(root, 'learning-records')), true, '目录会被脚手架重建');
  const annotations = JSON.parse(readFileSync(path.join(root, STATE_RELS.annotations), 'utf8'));
  assert.equal(annotations.items.length, 0);
  const sessions = JSON.parse(readFileSync(path.join(root, STATE_RELS.sessions), 'utf8'));
  assert.deepEqual(Object.keys(sessions.sessions), ['s2']);
});

await check('trimLastTurn: 开场 seed 轮撤不动，之后的提问照常撤', () => {
  const seedOnly = {
    messages: [
      { role: 'user', kind: 'seed', text: '备课提示词' },
      { role: 'assistant', text: '课讲完了' },
    ],
  };
  assert.equal(trimLastTurn(seedOnly), 0);
  assert.equal(seedOnly.messages.length, 2, 'seed 轮一条都不能少');

  const withQuestion = {
    messages: [
      { role: 'user', kind: 'seed', text: 'seed' },
      { role: 'assistant', text: 'a' },
      { role: 'user', text: '我的问题' },
      { role: 'assistant', text: 'b' },
    ],
  };
  assert.equal(trimLastTurn(withQuestion), 2);
  assert.deepEqual(withQuestion.messages.map((m) => m.text), ['seed', 'a']);

  const lessonAfterUndo = { messages: [] };
  assert.equal(trimLastTurn(lessonAfterUndo), 0);
});

await check('wantsRewrite: 只有明确的“重写课纲”才算', () => {
  assert.equal(wantsRewrite('重写课纲'), true);
  assert.equal(wantsRewrite('帮我重新生成课纲'), true);
  assert.equal(wantsRewrite('课纲重写一下，按现在的使命'), true);
  assert.equal(wantsRewrite('只调整课纲，保留已完成课程'), false);
  assert.equal(wantsRewrite('不要重写课纲'), false);
  assert.equal(wantsRewrite('第 3 课的标题改一下'), false);
  assert.equal(wantsRewrite(''), false);
});

await check('curriculumChanged: 大纲没变就不算重写', () => {
  const before = { modules: [{ title: 'M', lessons: [{ title: 'L', objective: 'o', minutes: 20 }] }] };
  const same = { modules: [{ title: 'M', lessons: [{ title: 'L', objective: 'o', minutes: 20 }] }] };
  const changed = { modules: [{ title: 'M', lessons: [{ title: 'L', objective: '新目标', minutes: 20 }] }] };
  assert.equal(curriculumChanged(same, before), false);
  assert.equal(curriculumChanged(changed, before), true);
  assert.equal(curriculumChanged(null, before), false);
  assert.equal(curriculumChanged(changed, null), true);
});

await check('trimLastTurn: 只砍最后一条提问及其后的内容', () => {
  const session = {
    messages: [
      { role: 'system', text: 'policy' },
      { role: 'user', text: '第一轮' },
      { role: 'assistant', text: '答一' },
      { role: 'user', text: '第二轮' },
      { role: 'assistant', text: '答二' },
      { role: 'system', text: 'note' },
    ],
  };
  assert.equal(trimLastTurn(session), 3);
  assert.deepEqual(session.messages.map((m) => m.text), ['policy', '第一轮', '答一']);
  assert.equal(trimLastTurn({ messages: [{ role: 'assistant', text: 'x' }] }), 0);
  assert.equal(trimLastTurn({}), 0);
});

await check('resetWorkspace: dry-run 只列清单，不删任何东西', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.meta, { schemaVersion: 1, topic: 'T' });
  writeFileSync(path.join(root, 'MISSION.md'), '# Mission: T\n', 'utf8');
  mkdirSync(path.join(root, 'lessons'), { recursive: true });
  writeFileSync(path.join(root, 'lessons', '0001-a.html'), '<p>a</p>', 'utf8');
  const dry = await resetWorkspace(root, { dryRun: true });
  assert.equal(dry.dryRun, true);
  const lessons = dry.paths.find((row) => row.rel === 'lessons');
  assert.equal(lessons.kind, 'dir');
  assert.equal(lessons.files, 1);
  assert.ok(lessons.bytes > 0);
  assert.ok(dry.paths.some((row) => row.rel === 'MISSION.md' && row.kind === 'file'));
  assert.equal(existsSync(path.join(root, 'lessons', '0001-a.html')), true);
  assert.equal(existsSync(path.join(root, 'MISSION.md')), true);
});

await check('resetCourses/resetWorkspace: 重置刷新 resetAt，页面状态才有依据清空', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.meta, { schemaVersion: 1, topic: 'T', resetAt: 0 });
  writeJson(root, STATE_RELS.curriculum, { schemaVersion: 1, modules: [] });
  mkdirSync(path.join(root, 'lessons'), { recursive: true });
  writeFileSync(path.join(root, 'lessons', '0001-a.html'), '<p>a</p>', 'utf8');
  assert.equal(Number((await readMeta(root))?.resetAt) || 0, 0);
  await resetCourses(root);
  const afterCourse = Number((await readMeta(root))?.resetAt) || 0;
  assert.ok(afterCourse > 0, 'resetCourses 要写 resetAt');
  await resetWorkspace(root);
  const afterAll = Number((await readMeta(root))?.resetAt) || 0;
  assert.ok(afterAll >= afterCourse, 'resetWorkspace 也要写 resetAt');
  assert.equal(existsSync(path.join(root, 'lessons', '0001-a.html')), false);
});

await check('源级守卫：删除批注清高亮、练习去重、重置清页面状态 的修复点仍在', () => {
  // 没有 DOM 测试环境，这三处浏览器行为用源级断言防止被无意删掉（不代替实测）。
  const bridge = readFileSync(new URL('../miniapp/client/lesson-bridge.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../miniapp/client/app.js', import.meta.url), 'utf8');
  assert.match(bridge, /answeredQuizzes\.has\(quiz\)/, '练习去重守卫丢了');
  assert.match(bridge, /for \(const mark of \[\.\.\.document\.querySelectorAll\('mark\.wb-hl'\)\]\)/, '残留高亮清理丢了');
  assert.match(bridge, /function unwrapMark/, 'unwrapMark 丢了');
  const del = app.slice(app.indexOf('async function confirmDeleteAnnotation'), app.indexOf('async function confirmDeleteAnnotation') + 700);
  assert.match(del, /pushAnnotations\(\);/, '删除批注后没有把新列表推给课程页');
  assert.match(app, /syncPageStores\(next\.workspace\.resetAt\)/, '重置后没有清页面状态');
});

await check('loadSnapshot: 快照里带 resetAt', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.meta, { schemaVersion: 1, topic: 'T', resetAt: 1796627000000 });
  writeFileSync(path.join(root, 'MISSION.md'), '# Mission: T\n', 'utf8');
  const snap = await loadSnapshot({ id: 'ws_test', root, name: 'T' });
  assert.equal(snap.workspace.resetAt, 1796627000000);
  assert.equal(typeof snap.workspace.name, 'string');
});

await check('resetWorkspace: 回到未配置，保留笔记与工作台本身', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.meta, {
    schemaVersion: 1,
    topic: 'T',
    mainSessionId: 'm1',
    setupSessionId: 's1',
    mainSeededAt: 5,
  });
  writeFileSync(path.join(root, 'MISSION.md'), '# Mission: T\n\n## Why\n真的想学。\n', 'utf8');
  writeJson(root, STATE_RELS.curriculum, { schemaVersion: 1, modules: [] });
  writeJson(root, STATE_RELS.sessions, { schemaVersion: 1, sessions: { m1: { id: 'm1', kind: 'main' } } });
  mkdirSync(path.join(root, 'lessons'), { recursive: true });
  writeFileSync(path.join(root, 'lessons', '0001-a.html'), '<p>a</p>', 'utf8');
  mkdirSync(path.join(root, 'reference'), { recursive: true });
  writeFileSync(path.join(root, 'reference', 'map.html'), '<p>m</p>', 'utf8');
  mkdirSync(path.join(root, 'notes'), { recursive: true });
  writeFileSync(path.join(root, 'notes', 'keep.md'), '# keep\n', 'utf8');
  const result = await resetWorkspace(root);
  assert.ok(result.removed.includes('lessons'));
  assert.equal(existsSync(path.join(root, 'lessons')), true, '课程目录由脚手架重建');
  assert.equal(existsSync(path.join(root, 'lessons', '0001-a.html')), false);
  assert.equal(existsSync(path.join(root, 'reference', 'map.html')), false, '速查文档清空（目录由脚手架重建）');
  assert.equal(existsSync(path.join(root, 'notes', 'keep.md')), true, '提炼笔记保留');
  assert.equal(existsSync(path.join(root, STATE_RELS.sessions)), false);
  const mission = readFileSync(path.join(root, 'MISSION.md'), 'utf8');
  assert.match(mission, /待主会话与你确认/, '使命回到待配置');
  const meta = JSON.parse(readFileSync(path.join(root, STATE_RELS.meta), 'utf8'));
  assert.equal(meta.mainSessionId, '');
  assert.equal(meta.setupSessionId, '');
});

await check('loadSnapshot: 学习记录文件出现在 records 里', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.meta, { schemaVersion: 1, topic: 'T' });
  writeFileSync(path.join(root, 'MISSION.md'), '# Mission: T\n\n## Why\n为了跑通\\n\n', 'utf8');
  mkdirSync(path.join(root, 'learning-records'), { recursive: true });
  writeFileSync(path.join(root, 'learning-records', '0001-路由.md'), '# 路由\n\n看懂了 app.route 的分发。\n', 'utf8');
  const snap = await loadSnapshot({ id: 'ws_test', root, name: 'T' });
  assert.equal(snap.records.length, 1);
  assert.equal(snap.records[0].title, '路由');
  assert.equal(snap.records[0].rel, 'learning-records/0001-路由.md');
});

await check('loadSnapshot: 记录上限放开到 200 条、摘要 600 字，交接不会掉', async () => {
  const root = tempRoot();
  writeJson(root, STATE_RELS.meta, { schemaVersion: 1, topic: 'T' });
  writeFileSync(path.join(root, 'MISSION.md'), '# Mission: T\n\n## Why\n为了让交接活下来。\n', 'utf8');
  mkdirSync(path.join(root, 'learning-records'), { recursive: true });
  for (let i = 1; i <= 45; i += 1) {
    // 第 45 条的标记放在 400 字之后：两个上限任何一个回退，它都会消失。
    const body = `# 待第 ${i} 课：记录 ${i}\n\n${'长'.repeat(450)}${i === 45 ? 'TAIL45' : ''}\n`;
    writeFileSync(path.join(root, 'learning-records', `${String(i).padStart(4, '0')}-r.md`), body, 'utf8');
  }
  const snap = await loadSnapshot({ id: 'ws_test', root, name: 'T' });
  assert.equal(snap.records.length, 45, '40 条上限回来了，后写的交接会丢');
  assert.ok(snap.records[0].excerpt.length > 220, '摘要又被截回 220 字');
  // 第 45 条正好是旧上限之外的那条：它必须真的进得了目标课的种子。
  const packet = buildContextPacket({
    workspace: { name: 'T', root, mission: '' },
    curriculum: { modules: [{ title: 'M', lessons: [{ no: 45, title: '末课', status: 'planned' }] }] },
    lesson: { no: 45, title: '末课', objective: 'o', minutes: 20 },
    records: snap.records,
    mainSession: null,
  });
  assert.match(packet, /待第 45 课：记录 45/, '第 40 条之后的交接仍然进不了上下文包');
  assert.match(packet, /TAIL45/, '交接段仍把 400 字之后的细节切掉了');
});

process.stdout.write(`\n${checks} checks passed\n`);
