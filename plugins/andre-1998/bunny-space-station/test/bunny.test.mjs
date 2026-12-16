import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { pkgRoot, snapshotDir, boot } from './helpers.mjs';
import { ensureFactRoot } from '../miniapp/node/paths.mjs';
import { loadSpaceSnapshot, indexPayload, spaceSummary, readSpaceContext }
  from '../miniapp/node/bunny-link.mjs';
import { normalizeGroups, saveGroups, classifySpace, loadMapping, exportGroups }
  from '../miniapp/node/grouping.mjs';
import { appendDirective, appendReceipt, revokeDirective, listDirectives, DIRECTIVE_KINDS }
  from '../miniapp/node/directives.mjs';
import { parseLedgerTable, splitRow } from '../miniapp/node/ledger.mjs';
import { appendInboxRow, ingestInbox, pendingInboxCount } from '../miniapp/node/bunny-inbox.mjs';
import { appendFact, listAllFacts, effectiveFacts } from '../miniapp/node/facts.mjs';

async function tmpFactRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-test-'));
  const root = path.join(dir, '事实根');
  await ensureFactRoot(root);
  return { dir, root };
}

/** 造一个事项镜像目录。字段照 ~/.minimax/bunny/spaces 的实际形状。 */
async function makeSpace(root, dirName, meta, options = {}) {
  const dir = path.join(root, dirName);
  await fs.mkdir(path.join(dir, 'artifacts'), { recursive: true });
  if (options.context !== false) {
    await fs.writeFile(path.join(dir, 'context.md'),
      '# 简报\n\n## 最新进展\n' + (options.latest || '做完了甲') + '\n\n## 推进建议\n' + (options.advice || '接着做乙') + '\n', 'utf8');
  }
  await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta), 'utf8');
  for (const link of options.links || []) {
    await fs.writeFile(path.join(dir, 'artifacts', link.name + '.link.json'), JSON.stringify(link), 'utf8');
  }
  return dir;
}

function link(name, createdAtMs) {
  return {
    schemaVersion: 1,
    session_id: 'S-' + name,
    title: '交付物 ' + name,
    path: 'D:/tmp/' + name,
    run_location: 'local',
    created_at_ms: createdAtMs,
  };
}

/* ---------------- 镜像只读读取 ---------------- */

test('镜像：正常事项索引、降级与结构不认都分得清', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-mirror-'));
  const root = path.join(dir, 'spaces');
  await fs.mkdir(root, { recursive: true });
  await makeSpace(root, '甲-1111', {
    schemaVersion: 1, mirrorOf: 'bunny.sqlite#spaces', readOnly: true,
    space_id: 'sp-1', space_name: '需求交付', goal: '把 OA 单做完',
    linked_projects: [], 'context-path': 'context.md', status: 'active', synced_at_ms: 1000,
  }, { links: [link('a', 5000)] });
  // 没声明 readOnly → 降级
  await makeSpace(root, '乙-2222', {
    schemaVersion: 1, readOnly: false,
    space_id: 'sp-2', space_name: '半成品', goal: null,
    linked_projects: [], 'context-path': 'context.md', status: 'active', synced_at_ms: 2000,
  });
  // 结构版本不认 → unknown_schema
  await makeSpace(root, '丙-3333', {
    schemaVersion: 2, readOnly: true,
    space_id: 'sp-3', space_name: '新结构', goal: null,
    linked_projects: [], 'context-path': 'context.md', status: 'active', synced_at_ms: 3000,
  });
  // 没有 meta.json 的目录直接跳过
  await fs.mkdir(path.join(root, '不是事项'), { recursive: true });

  const snapshot = await loadSpaceSnapshot(root, { force: true });
  const index = indexPayload(snapshot);
  assert.equal(index.count, 3);
  assert.equal(index.ok, 1);
  assert.equal(index.degraded, 1);
  assert.equal(index.unknown_schema, true);
  assert.equal(index.error, null);
  assert.equal(snapshot.unknown_schema, true);
  assert.ok(snapshot.warnings.some((w) => w.code === 'not_a_space_dir'));

  const byId = new Map(snapshot.spaces.map((s) => [s.id, s]));
  assert.equal(byId.get('sp-1').state, 'ok');
  assert.equal(byId.get('sp-1').artifact_count, 1);
  assert.equal(byId.get('sp-1').last_activity_ms, 5000);
  assert.equal(byId.get('sp-2').state, 'degraded');
  assert.ok(byId.get('sp-2').reasons.some((r) => r.includes('readOnly')));
  assert.equal(byId.get('sp-3').state, 'unknown_schema');

  const summary = spaceSummary(byId.get('sp-1'));
  assert.equal(summary.name, '需求交付');
  assert.equal(summary.latest_artifacts.length, 1);
  assert.equal(summary.context_bytes > 0, true);

  await fs.rm(dir, { recursive: true, force: true });
});

test('镜像：简报缺失标降级；路径不存在返回明确状态而不是抛错', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-mirror2-'));
  const root = path.join(dir, 'spaces');
  await fs.mkdir(root, { recursive: true });
  await makeSpace(root, '缺简报-1', {
    schemaVersion: 1, readOnly: true,
    space_id: 'sp-9', space_name: '缺简报', goal: null,
    linked_projects: [], 'context-path': 'context.md', status: 'active', synced_at_ms: 1,
  }, { context: false });

  const snapshot = await loadSpaceSnapshot(root, { force: true });
  assert.equal(snapshot.spaces[0].state, 'degraded');
  assert.ok(snapshot.spaces[0].reasons.some((r) => r.includes('简报')));

  const missing = await loadSpaceSnapshot(path.join(dir, '不存在的目录'), { force: true });
  assert.equal(missing.error, 'NOT_FOUND');
  assert.equal(missing.spaces.length, 0);
  const missingIndex = indexPayload(missing);
  assert.equal(missingIndex.exists, false);
  assert.equal(missingIndex.ok, 0);

  await fs.rm(dir, { recursive: true, force: true });
});

test('镜像：简报按节抽取，超上限时截断并如实标注', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-ctx-'));
  const root = path.join(dir, 'spaces');
  await fs.mkdir(root, { recursive: true });
  const spaceDir = await makeSpace(root, '甲-1', {
    schemaVersion: 1, readOnly: true,
    space_id: 'sp-c', space_name: '甲', goal: null,
    linked_projects: [], 'context-path': 'context.md', status: 'active', synced_at_ms: 1,
  }, { latest: '最新进展一句话', advice: '推进建议一句话' });

  const full = await readSpaceContext(root, 'sp-c');
  assert.equal(full.space_id, 'sp-c');
  assert.equal(full.truncated, false);
  assert.ok(full.latest.includes('最新进展一句话'));
  assert.ok(full.advice.includes('推进建议一句话'));

  const capped = await readSpaceContext(root, 'sp-c', 40);
  assert.equal(capped.truncated, true);
  assert.ok(capped.bytes > 40);

  const before = await snapshotDir(spaceDir);
  await readSpaceContext(root, 'sp-c');
  const after = await snapshotDir(spaceDir);
  assert.deepEqual(after, before, '读简报不得在镜像里留下任何痕迹');

  await fs.rm(dir, { recursive: true, force: true });
});

/* ---------------- 分组归属优先级 ---------------- */

test('分组：user > bunny > rule，低优先级不能覆盖高优先级', async () => {
  const { dir, root } = await tmpFactRoot();
  await saveGroups(root, normalizeGroups({
    groups: [
      { id: 'g-rule', name: '规则组', match: { keywords: ['需求'] } },
      { id: 'g-a', name: '甲组' },
      { id: 'g-b', name: '乙组' },
    ],
  }));

  // 规则命中
  const { resolveGroup } = await import('../miniapp/node/grouping.mjs');
  const ruleHit = resolveGroup({ id: 'sp-1', name: '需求交付', goal: '' },
    await (await import('../miniapp/node/grouping.mjs')).loadGroups(root), await loadMapping(root));
  assert.equal(ruleHit.group_id, 'g-rule');
  assert.equal(ruleHit.assigned_by, 'rule');

  // Bunny 归组覆盖规则
  await classifySpace(root, { space_id: 'sp-1', group_id: 'g-a', by: 'bunny' });
  let mapping = await loadMapping(root);
  assert.equal(mapping.entries['sp-1'].group_id, 'g-a');
  assert.equal(mapping.entries['sp-1'].assigned_by, 'bunny');

  // 人归组覆盖 Bunny
  await classifySpace(root, { space_id: 'sp-1', group_id: 'g-b', by: 'user' });
  mapping = await loadMapping(root);
  assert.equal(mapping.entries['sp-1'].group_id, 'g-b');
  assert.equal(mapping.entries['sp-1'].assigned_by, 'user');

  // Bunny 再想改回去 → 拒绝
  await assert.rejects(
    () => classifySpace(root, { space_id: 'sp-1', group_id: 'g-a', by: 'bunny' }),
    (error) => error.code === 'CLASSIFY_LOWER_PRIORITY',
  );
  mapping = await loadMapping(root);
  assert.equal(mapping.entries['sp-1'].group_id, 'g-b');

  // 不存在的分组 → 拒绝
  await assert.rejects(
    () => classifySpace(root, { space_id: 'sp-2', group_id: 'g-不存在', by: 'user' }),
    (error) => error.code === 'GROUP_NOT_FOUND',
  );

  await fs.rm(dir, { recursive: true, force: true });
});

test('分组：导出脱敏，不带事项 id、别名与台账号', async () => {
  const { dir, root } = await tmpFactRoot();
  const config = normalizeGroups({
    groups: [
      { id: 'g-1', name: '甲组', match: { keywords: ['需求'], space_ids: ['sp-1', 'sp-2'] }, note: '内部备注' },
    ],
  });
  const exported = exportGroups(config);
  assert.equal(exported.groups.length, 1);
  assert.deepEqual(exported.groups[0].match.space_ids, []);
  assert.deepEqual(exported.groups[0].match.keywords, ['需求']);
  const serialized = JSON.stringify(exported);
  assert.equal(serialized.includes('sp-1'), false);
  assert.ok(exported.note.includes('脱敏'));
  await fs.rm(dir, { recursive: true, force: true });
});

/* ---------------- 指令生命周期 ---------------- */

test('指令：下达 → 回执 → 撤销，只追加不删改', async () => {
  const { dir, root } = await tmpFactRoot();
  const created = await appendDirective(root, { kind: '优先', text: '先做甲', space_id: 'sp-1', level: '内部' });
  assert.match(created.id, /^M-\d{8}-\d{4}$/);
  assert.equal(created.by, 'user');

  let listed = await listDirectives(root);
  assert.equal(listed.total, 1);
  assert.equal(listed.pending_ack, 1);
  assert.equal(listed.directives[0].state, 'issued');

  await appendReceipt(root, { directive_id: created.id, state: 'acked', plan: '收到，先排上' });
  listed = await listDirectives(root);
  assert.equal(listed.directives[0].state, 'acked');
  assert.equal(listed.directives[0].receipt.plan, '收到，先排上');
  assert.equal(listed.pending_ack, 0);
  assert.equal(listed.open_count, 1);

  await appendReceipt(root, { directive_id: created.id, state: 'done', plan: '做完了' });
  listed = await listDirectives(root);
  assert.equal(listed.directives[0].state, 'done');
  assert.equal(listed.open_count, 0);

  await revokeDirective(root, created.id, '不用了');
  listed = await listDirectives(root);
  assert.equal(listed.directives[0].state, 'revoked');
  assert.equal(listed.directives[0].text, '先做甲', '撤销后原文仍在账上');

  const text = await fs.readFile(path.join(root, '60_指令', '指令.jsonl'), 'utf8');
  assert.ok(text.includes('先做甲'));
  assert.ok(text.includes('revoked'));

  await fs.rm(dir, { recursive: true, force: true });
});

test('指令：编号全局单调，非法种类与空内容被拒', async () => {
  const { dir, root } = await tmpFactRoot();
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    ids.push((await appendDirective(root, { kind: DIRECTIVE_KINDS[0], text: '第 ' + i + ' 条' })).id);
  }
  const seqs = ids.map((id) => Number(id.slice(-4)));
  assert.deepEqual(seqs, [1, 2, 3]);

  await assert.rejects(() => appendDirective(root, { kind: '不存在', text: 'x' }),
    (error) => error.code === 'DIRECTIVE_KIND_INVALID');
  await assert.rejects(() => appendDirective(root, { kind: '关注', text: '   ' }),
    (error) => error.code === 'DIRECTIVE_TEXT_REQUIRED');
  await assert.rejects(() => appendDirective(root, { kind: '关注', text: 'x', due: '2026.12.10' }),
    (error) => error.code === 'DIRECTIVE_DUE_INVALID');
  await assert.rejects(() => revokeDirective(root, 'M-20261210-9999'),
    (error) => error.code === 'DIRECTIVE_NOT_FOUND');

  await fs.rm(dir, { recursive: true, force: true });
});

/* ---------------- 台账解析 ---------------- */

test('台账：缺行尾竖线、列数不符、分隔线先到都能容忍并告警', () => {
  const text = [
    '| 编号 | 类型 | 状态 | 最后更新 |',
    '| --- | --- | --- | --- |',
    '| XXJS023-1 | 需求 | 跟进中 | 2026-12-09 |',
    '| XXJS023-2 | 需求 | 已完成 | 2026-12-10',      // 缺行尾竖线
    '| XXJS023-3 | 需求 |',                             // 列数不符
    '',
    '不是表格的一行',
  ].join('\n');

  assert.deepEqual(splitRow('| a | b |'), ['a', 'b']);
  assert.deepEqual(splitRow('| a | b'), ['a', 'b']);
  assert.equal(splitRow('普通文字'), null);

  const parsed = parseLedgerTable(text, { columns: 4, status_column: 3 });
  assert.deepEqual(parsed.header, ['编号', '类型', '状态', '最后更新']);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].id, 'XXJS023-1');
  assert.equal(parsed.rows[0].status, '跟进中');
  assert.equal(parsed.rows[1].id, 'XXJS023-2', '缺行尾竖线的行照读');
  assert.equal(parsed.rows[2].status, null);
  assert.ok(parsed.warnings.some((w) => w.code === 'row_column_mismatch' && w.line === 5));
  assert.equal(parsed.warnings.filter((w) => w.code === 'separator_before_header').length, 0);

  const odd = parseLedgerTable('| --- | --- |\n| a | b |', {});
  assert.ok(odd.warnings.some((w) => w.code === 'separator_before_header'));
});

/* ---------------- 投递箱摄入 ---------------- */

test('投递箱：摄入一次成事实，再摄入不重复', async () => {
  const { dir, root } = await tmpFactRoot();
  await appendInboxRow(root, 'fact', {
    result: 'Bunny 做完了甲', method: '按流程走', space_id: 'sp-1', session_id: 'S-1',
  }, 'I-fixed-1');
  assert.equal(await pendingInboxCount(root), 1);

  const first = await ingestInbox(root);
  assert.equal(first.processed, 1);
  assert.equal(first.ok, 1);
  assert.equal(first.failed, 0);
  assert.equal(await pendingInboxCount(root), 0);

  const rows = effectiveFacts((await listAllFacts(root)).rows);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'Bunny 做完了甲');
  assert.equal(rows[0].space_id, 'sp-1');
  assert.equal(rows[0].session_id, 'S-1');

  const second = await ingestInbox(root);
  assert.equal(second.processed, 0);
  assert.equal(effectiveFacts((await listAllFacts(root)).rows).length, 1);

  // 失败也记一行，界面上看得到原因
  await appendInboxRow(root, 'fact', { result: '', method: 'x' }, 'I-bad-1');
  const third = await ingestInbox(root);
  assert.equal(third.failed, 1);
  assert.ok(third.results[0].error);

  await fs.rm(dir, { recursive: true, force: true });
});

/* ---------------- Bunny 通道（stdio JSON-RPC） ---------------- */

async function startBridge(env) {
  const child = spawn(process.execPath, [path.join(pkgRoot, 'miniapp', 'node', 'bunny-bridge.mjs')], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const state = { lines: [], stderr: '' };
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim()) state.lines.push(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });

  let nextId = 1;
  async function rpc(method, params) {
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const at = state.lines.findIndex((line) => {
        try { return JSON.parse(line).id === id; } catch { return false; }
      });
      if (at >= 0) return JSON.parse(state.lines.splice(at, 1)[0]);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('bridge 没有回应 ' + method + '（stderr: ' + state.stderr.slice(-400) + '）');
  }
  async function call(name, args) {
    const response = await rpc('tools/call', { name, arguments: args || {} });
    assert.ok(response.result, 'tools/call 应有 result：' + JSON.stringify(response));
    assert.ok(Array.isArray(response.result.content));
    const text = response.result.content[0].text;
    let data = null;
    try { data = JSON.parse(text); } catch { data = { message: text }; }
    return { isError: Boolean(response.result.isError), data };
  }
  return { child, state, rpc, call, close: () => { child.stdin.end(); } };
}

test('通道：initialize / tools/list / tools/call 往返，记的事实在事实根里', async () => {
  const { dir, root } = await tmpFactRoot();
  const dataDir = path.join(dir, 'data');
  const spacesRoot = path.join(dir, 'spaces');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(spacesRoot, { recursive: true });
  await makeSpace(spacesRoot, '甲-1', {
    schemaVersion: 1, readOnly: true,
    space_id: 'sp-1', space_name: '需求交付', goal: '做完',
    linked_projects: [], 'context-path': 'context.md', status: 'active', synced_at_ms: 1,
  }, { links: [link('a', 5000)] });

  const bridge = await startBridge({
    BUNNY_STATION_DATA_DIR: dataDir,
    BUNNY_STATION_FACT_ROOT: root,
    BUNNY_STATION_SPACES_ROOT: spacesRoot,
  });
  try {
    const init = await bridge.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    assert.equal(init.result.serverInfo.name, 'bunny-station');
    assert.ok(init.result.capabilities.tools);

    const tools = await bridge.rpc('tools/list', {});
    const names = tools.result.tools.map((tool) => tool.name);
    for (const expected of ['station_whoami', 'station_setup', 'station_overview', 'station_space_detail',
      'station_ledger', 'station_handoffs_list', 'station_record_handoff', 'station_handoff_ack',
      'station_revoke_handoff', 'station_record_fact',
      'station_record_action', 'station_review_action', 'station_close_review',
      'station_register_artifact', 'station_space_classify', 'station_group_propose',
      'station_snapshot_push']) {
      assert.ok(names.includes(expected), '缺工具 ' + expected);
    }
    assert.equal(names.includes('station_directives_list'), false, '面板不再下指令，旧工具不该还在');
    assert.equal(names.includes('station_directive_ack'), false, '面板不再下指令，旧工具不该还在');

    const who = await bridge.call('station_whoami');
    assert.equal(who.isError, false);
    assert.equal(who.data.fact_root, root);
    assert.equal(who.data.can_write, true);
    assert.equal(who.data.mirror.count, 1);

    const recorded = await bridge.call('station_record_fact', {
      result: 'Bunny 记的一条', method: '走通道', space_id: 'sp-1', task_id: 't-1',
      session_id: 'S-1', client_key: 'k-1',
    });
    assert.equal(recorded.isError, false);
    assert.match(recorded.data.id, /^F-\d{8}-\d{4}$/);

    // 幂等：同一个 client_key 再记一次不产生第二条
    const again = await bridge.call('station_record_fact', {
      result: 'Bunny 记的一条', method: '走通道', space_id: 'sp-1', client_key: 'k-1',
    });
    assert.equal(again.data.dedup, true);
    assert.equal(again.data.id, recorded.data.id);

    const facts = effectiveFacts((await listAllFacts(root)).rows);
    assert.equal(facts.length, 1);
    assert.equal(facts[0].space_id, 'sp-1');
    assert.equal(facts[0].task_id, 't-1');

    // 缺必填项：回错而不是崩
    const bad = await bridge.call('station_record_fact', { result: '只有结果' });
    assert.equal(bad.isError, true);

    // 未知方法 → JSON-RPC 错误
    const unknown = await bridge.rpc('no/such/method', {});
    assert.ok(unknown.error);
  } finally {
    bridge.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('通道：人在对话里交代的事由 Bunny 记成交办并回执，账上只追加', async () => {
  const { dir, root } = await tmpFactRoot();
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const bridge = await startBridge({
    BUNNY_STATION_DATA_DIR: dataDir,
    BUNNY_STATION_FACT_ROOT: root,
  });
  try {
    await bridge.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });

    const recorded = await bridge.call('station_record_handoff', {
      kind: '优先', text: '先把这单做完', space_id: 'sp-1', client_key: 'h-1',
    });
    assert.equal(recorded.isError, false, '记交办应成功：' + JSON.stringify(recorded.data));
    assert.match(recorded.data.id, /^M-\d{8}-\d{4}$/);

    // 幂等：同一句重试不记第二条
    const again = await bridge.call('station_record_handoff', {
      kind: '优先', text: '先把这单做完', space_id: 'sp-1', client_key: 'h-1',
    });
    assert.equal(again.data.dedup, true);
    assert.equal(again.data.id, recorded.data.id);

    // 交办是 Bunny 记的，账上 by 必须是 bunny —— 面板不接受人下指令
    const rows = (await listDirectives(root)).directives;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].by, 'bunny');
    assert.equal(rows[0].state, 'issued');

    const acked = await bridge.call('station_handoff_ack', {
      directive_id: recorded.data.id, state: 'acked', plan: '收到，先排上',
    });
    assert.equal(acked.isError, false);
    const open = await bridge.call('station_handoffs_list', { only_open: true });
    assert.equal(open.data.directives.length, 1);
    assert.equal(open.data.directives[0].state, 'acked');

    const done = await bridge.call('station_handoff_ack', {
      directive_id: recorded.data.id, state: 'done', plan: '做完了',
    });
    assert.equal(done.isError, false);
    const afterDone = await bridge.call('station_handoffs_list', { only_open: true });
    assert.equal(afterDone.data.directives.length, 0, '办完的交办不该还在办列表里');
  } finally {
    bridge.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('通道：入驻一步做完 —— 绑定、记录区骨架、台账口径、对接描述；旧记录只复制不删', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-setup-'));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, '工作空间');
  const legacyRoot = path.join(dir, '旧事实根');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(workspace, '01_台账索引'), { recursive: true });
  await fs.writeFile(path.join(workspace, '01_台账索引', '台账.md'),
    '| 编号 | 类型 | 状态 |\n| --- | --- | --- |\n| XXJS023-0001 | 需求 | 跟进中 |\n', 'utf8');
  await ensureFactRoot(legacyRoot);
  await appendFact(legacyRoot, { result: '旧账上的一条', method: '老办法', date: '2026-12-01' });
  // 旧版绑定：两根
  await fs.writeFile(path.join(dataDir, '绑定.json'), JSON.stringify({
    fact_root: legacyRoot, station_root: workspace,
  }), 'utf8');

  const bridge = await startBridge({ BUNNY_STATION_DATA_DIR: dataDir });
  try {
    await bridge.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });

    const before = await bridge.call('station_whoami');
    assert.equal(before.data.bound, false, '旧版两根绑定不算入驻');

    const setup = await bridge.call('station_setup', {
      workspace,
      ledger: {
        path: '01_台账索引/台账.md',
        spec: '01_台账索引/台账.md',
        status_column: 3, columns: 3,
        states: ['未开始', '跟进中', '已完成'], terminal_states: ['已完成'],
        types: ['需求'], id_prefixes: ['XXJS023-'],
      },
    });
    assert.equal(setup.isError, false, '入驻应成功：' + JSON.stringify(setup.data));
    assert.equal(setup.data.ok, true);
    assert.equal(setup.data.already_bound, false);
    assert.equal(setup.data.fact_root, path.join(workspace, '.空间站'));
    assert.ok(setup.data.ledger_candidates.some((item) => item.includes('台账.md')), '应替人找出台账文件');
    assert.equal(setup.data.dock.written, true, '台账口径齐了就该生成对接描述：' + JSON.stringify(setup.data.dock));

    // 绑定只写一个指针：工作空间
    const binding = JSON.parse(await fs.readFile(path.join(dataDir, '绑定.json'), 'utf8'));
    assert.equal(binding.v, 2);
    assert.equal(binding.workspace, workspace);
    assert.equal(binding.by, 'bunny');
    assert.equal(binding.fact_root, undefined, '新绑定不该再带事实根指针');

    // 旧记录搬进来了，旧目录一个字都没删
    assert.ok(setup.data.migrated, '应报告搬家结果');
    const moved = effectiveFacts((await listAllFacts(path.join(workspace, '.空间站'))).rows);
    assert.ok(moved.some((fact) => fact.result === '旧账上的一条'), '旧事实应被复制进新记录区');
    const legacyStill = effectiveFacts((await listAllFacts(legacyRoot)).rows);
    assert.equal(legacyStill.length, 1, '旧目录必须原样保留');

    // 再调一次是幂等的
    const again = await bridge.call('station_setup', { workspace });
    assert.equal(again.data.already_bound, true);

    const who = await bridge.call('station_whoami');
    assert.equal(who.data.bound, true);
    assert.equal(who.data.workspace, workspace);
  } finally {
    bridge.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('通道：工作空间目录不存在时入驻被拒，不写任何绑定', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-setup-bad-'));
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const bridge = await startBridge({ BUNNY_STATION_DATA_DIR: dataDir });
  try {
    await bridge.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    const res = await bridge.call('station_setup', { workspace: path.join(dir, '不存在的目录') });
    assert.equal(res.isError, true);
    assert.ok(String(res.data.message || res.data.error || '').includes('不存在'));
    const binding = await fs.readFile(path.join(dataDir, '绑定.json'), 'utf8').catch(() => null);
    assert.equal(binding, null, '入驻失败不得留下绑定');
  } finally {
    bridge.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('入驻：全新安装靠面板留的戳定位数据目录；面板没开过就拒绝猜目录', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'bunny-home-'));
  const workspace = path.join(home, '工作空间');
  await fs.mkdir(workspace, { recursive: true });
  const panelDataDir = path.join(home, '.minimax', 'v2', 'plugin-data', 'liveboards', 'bunny-space-station');

  // 1) 面板一次都没开过：通道不猜目录，如实报错
  const cold = await startBridge({ BUNNY_STATION_HOME: home });
  try {
    await cold.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    const res = await cold.call('station_setup', { workspace });
    assert.equal(res.isError, true, '面板没开过不该假装能入驻');
    assert.ok(String(res.data.message || '').includes('面板'), '错误要告诉人先开面板：' + JSON.stringify(res.data));
  } finally {
    cold.close();
  }
  const dirs = await fs.readdir(path.join(home, '.minimax')).catch(() => []);
  assert.equal(dirs.includes('plugin-data'), false, '被拒的入驻不得乱建目录');

  // 2) 面板启动后在自己的数据目录留了戳
  const { handle } = await boot({ dataDir: panelDataDir });
  await handle.dispose();
  const stamp = JSON.parse(await fs.readFile(path.join(panelDataDir, '面板.json'), 'utf8'));
  assert.equal(stamp.data_dir, panelDataDir);

  // 3) 通道按戳入驻成功，绑定正好写在面板那个目录里
  const warm = await startBridge({ BUNNY_STATION_HOME: home });
  try {
    await warm.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    const setup = await warm.call('station_setup', { workspace });
    assert.equal(setup.isError, false, '有面板戳时应能入驻：' + JSON.stringify(setup.data));
    const binding = JSON.parse(await fs.readFile(path.join(panelDataDir, '绑定.json'), 'utf8'));
    assert.equal(binding.workspace, workspace);
    const who = await warm.call('station_whoami');
    assert.equal(who.data.bound, true);
  } finally {
    warm.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});
