// Regression tests for Docx Studio's file routes: Save As must not replace an existing file without
// confirmation, and a document saved to a custom folder must open with the system app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { start } from '../miniapp/node/server.mjs';

async function boot(ctx = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'docx-studio-test-'));
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const app = await start({ dataDir, pluginRoot: new URL('..', import.meta.url).pathname, listen: { host: '127.0.0.1', port }, signal: new AbortController().signal, logger: { error() {} }, ...ctx });
  const post = async (path, body) => {
    const res = await fetch('http://127.0.0.1:' + port + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { app, post, dataDir, cleanup: async () => { await app.dispose(); await rm(dataDir, { recursive: true, force: true }); } };
}

test('Save As refuses to replace an existing file without confirmation', async () => {
  const { app, post, dataDir, cleanup } = await boot();
  try {
    const first = await post('/api/doc/save', { name: 'report.docx', bytes: [1, 2, 3] });
    assert.equal(first.status, 200);
    const second = await post('/api/doc/save', { name: 'report.docx', bytes: [9, 9] });
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'exists');
    assert.deepEqual([...await readFile(join(dataDir, 'docs', 'report.docx'))], [1, 2, 3], 'the original file is untouched');
    const confirmed = await post('/api/doc/save', { name: 'report.docx', bytes: [9, 9], overwrite: true });
    assert.equal(confirmed.status, 200);
    assert.deepEqual([...await readFile(join(dataDir, 'docs', 'report.docx'))], [9, 9]);
  } finally { await cleanup(); }
});

test('Save As dialog flow: a new name saves once; an existing name needs confirmation', async () => {
  const { app, post, cleanup } = await boot();
  try {
    // New filename: the first request succeeds and is the one whose response the editor keeps.
    const fresh = await post('/api/doc/save', { name: 'fresh.docx', bytes: [1] });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.path.endsWith('fresh.docx'), true);
    // Existing filename: the first request conflicts, the second (after confirmation) succeeds.
    const conflict = await post('/api/doc/save', { name: 'fresh.docx', bytes: [2] });
    assert.equal(conflict.status, 409);
    const confirmed = await post('/api/doc/save', { name: 'fresh.docx', bytes: [2], overwrite: true });
    assert.equal(confirmed.status, 200);
    assert.deepEqual([...await readFile(confirmed.body.path)], [2]);
  } finally { await cleanup(); }
});

test('a document saved to a custom folder opens with the system app', async () => {
  const saveDir = await mkdtemp(join(tmpdir(), 'docx-studio-folder-'));
  const outsidePath = join(tmpdir(), 'docx-studio-elsewhere-' + Date.now() + '.docx');
  const { app, post, cleanup } = await boot();
  try {
    assert.equal((await post('/api/save-dir/set', { dir: saveDir })).status, 200);
    const saved = await post('/api/doc/save', { name: 'notes.docx', bytes: [1, 2, 3] });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.path, join(saveDir, 'notes.docx'));
    const opened = await post('/api/doc/open-with', { path: saved.body.path });
    assert.equal(opened.status, 200, 'a file in the chosen folder may be opened');
    const outsidePath = join(tmpdir(), 'docx-studio-elsewhere-' + Date.now() + '.docx');
    await writeFile(outsidePath, Buffer.from([1]));
    const outside = await post('/api/doc/open-with', { path: outsidePath });
    assert.equal(outside.status, 403, 'files outside both folders are still refused');
  } finally { await cleanup(); await rm(saveDir, { recursive: true, force: true }); await rm(outsidePath, { force: true }).catch(() => {}); }
});

test('whole-document replace keeps the rest of a long, multi-paragraph table cell', async () => {
  const { post, cleanup } = await boot();
  try {
    // A cell with three paragraphs; the preview the page sends is capped, so the cell text is longer than one preview.
    const paragraphs = [
      '第一段：甲方应在合同签署后三十日内支付首期款项，逾期未付的按日万分之五计收违约金。',
      '第二段：乙方负责交付全部源代码、部署文档与测试报告，并配合甲方完成验收。',
      '第三段：双方同意就本合同产生的争议先友好协商，协商不成的提交甲方所在地人民法院裁决。',
    ];
    const cellText = paragraphs.join('');
    const outline = [
      { anchorId: 'doc:p1', kind: 'p', text: '甲方应付款' },
      ...paragraphs.map((text, i) => ({ anchorId: 'doc:c1p' + (i + 1), kind: 'cell', cellAnchor: 'doc:c1', text })),
    ];
    const res = await post('/api/ai/expand', { rule: { op: 'replace_all', find: '甲方', replace: '客户' }, outline });
    assert.equal(res.status, 200);
    const plans = res.body.plans;
    // One plan for the body paragraph and one for each cell paragraph that contains the text, including the later ones.
    assert.equal(plans.length, 1 + paragraphs.filter((p) => p.includes('甲方')).length);
    // The cell is replaced through a range replace on the paragraph inside it, never by rewriting the whole cell.
    const cellPlan = plans.find((p) => p.cellAnchorId === 'doc:c1');
    assert.ok(cellPlan, 'the cell is part of the replacement');
    assert.equal(cellPlan.op, 'replace');
    assert.equal(cellPlan.anchorId, 'doc:c1p1');
    // A match in a later paragraph of the cell is replaced through that paragraph's own anchor.
    const later = plans.find((p) => p.anchorId === 'doc:c1p3');
    assert.ok(later, 'a match in the third paragraph of the cell is replaced too');
    assert.equal(later.cellAnchorId, 'doc:c1');
    assert.equal(cellPlan.find, '甲方');
    assert.equal(cellPlan.replace, '客户');
    assert.equal(cellPlan.all, true);
    assert.equal('text' in cellPlan, false, 'the plan must not carry a rewritten cell text');
  } finally { await cleanup(); }
});

test('a whole-document rule is rejected in selection mode', async () => {
  const { post, cleanup } = await boot();
  try {
    const reply = JSON.stringify({ rule: { op: 'replace_all', find: '甲方', replace: '客户' } });
    const selection = { anchorId: 'doc:p1', text: '甲方应付款' };
    const scoped = await post('/api/ai/validate', { selection, instruction: '把全文的甲方改成客户', outline: [{ anchorId: 'doc:p1', kind: 'p', text: '甲方应付款' }], reply });
    assert.equal(scoped.status, 200);
    assert.equal(scoped.body.plan, null);
    assert.equal(scoped.body.rule, undefined, 'no rule is handed to the page in selection mode');
    assert.match(scoped.body.reason, /整篇文档/);
    // Without a selection the same reply is accepted as a whole-document rule.
    const chat = await post('/api/ai/validate', { instruction: '把全文的甲方改成客户', outline: [{ anchorId: 'doc:p1', kind: 'p', text: '甲方应付款' }], reply });
    assert.equal(chat.status, 200);
    assert.deepEqual(chat.body.rule, { op: 'replace_all', find: '甲方', replace: '客户' });
  } finally { await cleanup(); }
});

test('cell plans must name a cell and a paragraph the page listed', async () => {
  const { post, cleanup } = await boot();
  try {
    const outline = [
      { anchorId: 'doc:p1', kind: 'p', text: '甲方应付款' },
      { anchorId: 'doc:c1p1', kind: 'cell', cellAnchor: 'doc:c1', text: '第一段' },
      { anchorId: 'doc:c1p2', kind: 'cell', cellAnchor: 'doc:c1', text: '第二段：甲方' },
    ];
    const check = async (plan) => (await post('/api/ai/validate', { instruction: 'x', outline, reply: JSON.stringify(plan) })).body;
    // A format plan for a cell names its paragraph: accepted, and the plan carries that paragraph's anchor.
    const ok = await check({ op: 'bold', cellAnchorId: 'doc:c1', anchorId: 'doc:c1p2', find: '甲方' });
    assert.equal(ok.plan.anchorId, 'doc:c1p2');
    // A cell the page never listed is rejected, for a format plan and for a cell edit alike.
    const unknownCell = await check({ op: 'bold', cellAnchorId: 'doc:zz', anchorId: 'doc:c1p2', find: '甲方' });
    assert.match(String(unknownCell.error), /不存在的单元格/, 'a format plan for an unknown cell is rejected');
    const unknownEdit = await check({ op: 'cell', cellAnchorId: 'doc:zz', text: 'x' });
    assert.match(String(unknownEdit.error), /不存在的单元格/, 'a cell edit for an unknown cell is rejected');
    // A paragraph that is not part of the named cell is rejected.
    const wrongParagraph = await check({ op: 'bold', cellAnchorId: 'doc:c1', anchorId: 'doc:p1', find: '甲方' });
    assert.match(String(wrongParagraph.error), /不存在的单元格/, 'a paragraph outside the named cell is rejected');
    // A row insert must also name a listed cell.
    const unknownRow = await check({ op: 'row_insert', cellAnchorId: 'doc:zz', position: 'below', cells: ['a'] });
    assert.match(String(unknownRow.error), /不存在的单元格/, 'a row insert for an unknown cell is rejected');
  } finally { await cleanup(); }
});

test('whole-document formatting names the paragraph inside each cell', async () => {
  const { post, cleanup } = await boot();
  try {
    const outline = [
      { anchorId: 'doc:p1', kind: 'p', text: '正文' },
      { anchorId: 'doc:c1p1', kind: 'cell', cellAnchor: 'doc:c1', text: '第一段' },
      { anchorId: 'doc:c1p2', kind: 'cell', cellAnchor: 'doc:c1', text: '第二段' },
    ];
    const res = await post('/api/ai/expand', { rule: { op: 'format_all', format: 'bold' }, outline });
    assert.equal(res.status, 200);
    const cellPlans = res.body.plans.filter((p) => p.cellAnchorId === 'doc:c1');
    assert.deepEqual(cellPlans.map((p) => p.anchorId), ['doc:c1p1', 'doc:c1p2'], 'each paragraph of the cell gets its own plan');
  } finally { await cleanup(); }
});
