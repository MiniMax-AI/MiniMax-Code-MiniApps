#!/usr/bin/env node
// 全量非 E2E 回归入口（项目内唯一测试命令）：node scripts/test-all.mjs
//
// 逐个子进程跑 tests/*.test.mjs，并要求每个文件都打印 SUMMARY 行：
// 若某个测试崩在加载阶段（语法错误、循环导入、顶层 throw），它不会有 SUMMARY，
// 只把各进程的 passed 相加会把这种崩溃算成"0 个失败"——这里把"没有 SUMMARY"
// 单独记为 CRASH，宁可多报也不漏报。
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TESTS = path.resolve(HERE, '..', 'tests');

const files = readdirSync(TESTS).filter((f) => f.endsWith('.test.mjs')).sort();
if (files.length === 0) {
  console.error('没有找到任何 *.test.mjs');
  process.exit(1);
}

let totalPassed = 0;
const failures = [];
const crashed = [];

for (const file of files) {
  const res = spawnSync(process.execPath, [path.join(TESTS, file)], { encoding: 'utf8' });
  const out = (res.stdout || '') + (res.stderr || '');
  const line = out.split(/\r?\n/).find((l) => l.startsWith('SUMMARY'));
  if (!line) {
    crashed.push(file);
    console.error('CRASH ' + file + '\n' + out.split(/\r?\n/).slice(-8).join('\n'));
    continue;
  }
  const passed = Number(line.replace(/SUMMARY (\d+) passed.*/, '$1'));
  const failed = Number(line.replace(/.*, (\d+) failed/, '$1'));
  totalPassed += Number.isFinite(passed) ? passed : 0;
  if (failed > 0 || res.status !== 0) {
    failures.push(file);
    for (const l of out.split(/\r?\n/).filter((l) => l.startsWith('FAIL'))) console.error(l);
  }
  console.log(file.padEnd(34) + ' ' + line);
}

// 结构门禁与功能回归同一张报表：结构退化也算失败。
const structRes = spawnSync(process.execPath, [path.join(HERE, 'structure-check.mjs')], { encoding: 'utf8' });
const structOut = (structRes.stdout || '') + (structRes.stderr || '');
process.stdout.write('\n=== 结构门禁 ===\n' + structOut);
const structLine = structOut.split(/\r?\n/).find((l) => l.startsWith('SUMMARY'));
const structFailed = structRes.status !== 0 || !structLine || !/^SUMMARY \d+ passed, 0 failed/.test(structLine.trim());

console.log('FILES ' + files.length + ' TOTAL ' + totalPassed + ' CRASH ' + crashed.length + ' FAILSET ' + failures.length);
console.log('STRUCTURE ' + (structFailed ? 'FAIL' : 'OK'));
process.exit(crashed.length === 0 && failures.length === 0 && !structFailed ? 0 : 1);
