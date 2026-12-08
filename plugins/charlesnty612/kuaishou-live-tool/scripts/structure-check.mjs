#!/usr/bin/env node
// 结构门禁：把结构退化变成和单元测试一样可读的失败，和 test-all 同一张报表。
//
// 基线模式：登记时的实测行数就是基线，只准降不准升；目标上限写在 TARGET 里，
// 等行数降下来再逐步收紧，不在一开始就让 CI 变红。
// 基线外置在 structure-baseline.json：新增服务文件必须显式登记基线，
// 否则门禁会报「未登记基线」——这是故意的：不登记就绕过了「只准降」的约束。
// 改基线必须是仓库里看得见的 diff，不许在脚本里偷偷改常量。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = path.join(ROOT, 'miniapp', 'node', 'lib');
const SERVICES = path.join(LIB, 'services');
const SHARED = path.join(LIB, 'shared');

const BASELINE = JSON.parse(readFileSync(path.join(HERE, 'structure-baseline.json'), 'utf8'));
const TARGET = Object.freeze({ domain: 600, service: 700 });

function lineCount(file) {
  const text = readFileSync(file, 'utf8');
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

const rows = [];
function check(ok, text) {
  rows.push(ok);
  console.log((ok ? 'ok   ' : 'FAIL ') + text);
}

// 1) 单一编排文件
{
  const cur = lineCount(path.join(LIB, 'domain.mjs'));
  const base = BASELINE.domain;
  check(cur <= base,
    `编排文件 domain.mjs：当前 ${cur} 行 / 基线 ${base} 行 / 目标上限 ${TARGET.domain} 行（基线模式只准降）`
    + (cur > base ? `；超基线 ${cur - base} 行` : ''));
}

// 2) 单服务文件行数
{
  const files = [];
  if (existsSync(SERVICES)) {
    for (const f of readdirSync(SERVICES).sort()) {
      if (f.endsWith('.mjs')) files.push(['services/' + f, path.join(SERVICES, f)]);
    }
  }
  for (const f of readdirSync(LIB).sort()) {
    if (f.endsWith('-service.mjs')) files.push([f, path.join(LIB, f)]);
  }
  const problems = [];
  let top = { name: '—', cur: 0, base: 0 };
  for (const [name, p] of files) {
    const cur = lineCount(p);
    const base = BASELINE.services[name];
    if (base === undefined) { problems.push(`${name} 未登记基线`); continue; }
    if (cur > base) problems.push(`${name} 当前 ${cur} 超基线 ${base}（+${cur - base}）`);
    if (cur > top.cur) top = { name, cur, base };
  }
  check(problems.length === 0,
    `单服务文件 ${files.length} 个：最大 ${top.name} 当前 ${top.cur} / 基线 ${top.base} / 目标上限 ${TARGET.service} 行`
    + (problems.length ? `；超限：${problems.join('；')}` : ''));
}

// 2b) shared 纯工具模块：必须登记基线，只准降，单文件上限与 services 相同（700 行）。
{
  const files = [];
  if (existsSync(SHARED)) {
    for (const f of readdirSync(SHARED).sort()) {
      if (f.endsWith('.mjs')) files.push(['shared/' + f, path.join(SHARED, f)]);
    }
  }
  const problems = [];
  let top = { name: '—', cur: 0, base: 0 };
  for (const [name, p] of files) {
    const cur = lineCount(p);
    const base = BASELINE.shared?.[name];
    if (base === undefined) { problems.push(name + ' 未登记基线'); continue; }
    if (cur > base) problems.push(name + ' 当前 ' + cur + ' 超基线 ' + base + '（+' + (cur - base) + '）');
    if (cur > TARGET.service) problems.push(name + ' 超单文件上限 ' + TARGET.service + '（' + cur + '）');
    if (cur > top.cur) top = { name, cur, base };
  }
  check(problems.length === 0,
    'shared 纯工具模块 ' + files.length + ' 个：最大 ' + top.name + ' 当前 ' + top.cur + ' / 基线 ' + top.base + ' / 上限 ' + TARGET.service
    + (problems.length ? '；超限：' + problems.join('；') : ''));
}

// 2c) lib 顶层纯逻辑模块（domain.mjs 与 *-service.mjs 之外的全部 lib/*.mjs）：
// 与单服务文件同一套规则——必须登记基线、只准降；不登记即 FAIL（否则新模块能绕过「只准降」）。
// 不设硬上限：沿用单服务文件的判定（只卡基线），不新引入或抬高任何上限常量。
{
  const files = [];
  for (const f of readdirSync(LIB).sort()) {
    if (!f.endsWith('.mjs')) continue;
    if (f === 'domain.mjs') continue;          // 已由规则 1 单独卡
    if (f.endsWith('-service.mjs')) continue;   // 已由规则 2 覆盖
    files.push([f, path.join(LIB, f)]);
  }
  const problems = [];
  let top = { name: '—', cur: 0, base: 0 };
  for (const [name, p] of files) {
    const cur = lineCount(p);
    const base = BASELINE.libModules?.[name];
    if (base === undefined) { problems.push(`${name} 未登记基线`); continue; }
    if (cur > base) problems.push(`${name} 当前 ${cur} 超基线 ${base}（+${cur - base}）`);
    if (cur > top.cur) top = { name, cur, base };
  }
  check(problems.length === 0,
    `lib 顶层逻辑模块 ${files.length} 个：最大 ${top.name} 当前 ${top.cur} / 基线 ${top.base}（只准降）`
    + (problems.length ? `；超限：${problems.join('；')}` : ''));
}

// 3) services/ 下不得互相 import
{
  const problems = [];
  if (existsSync(SERVICES)) {
    const names = readdirSync(SERVICES).filter((f) => f.endsWith('.mjs'));
    const re = /(?:from\s+|import\s*\(\s*|^\s*import\s+)['"](\.[^'"]+)['"]/gm;
    for (const f of names) {
      const text = readFileSync(path.join(SERVICES, f), 'utf8');
      for (const m of text.matchAll(re)) {
        // 按解析后的真实路径判断，不能用 basename：lib/cart.mjs（纯工具）与
        // services/cart.mjs（服务）同名，basename 会把 ../cart.mjs 误报成互相 import。
        const target = path.resolve(SERVICES, m[1]);
        if (target.startsWith(SERVICES + path.sep) && path.basename(target) !== f) problems.push(`${f} → ${m[1]}`);
      }
    }
  }
  check(problems.length === 0,
    `services/ 互相 import：${problems.length} 处${problems.length ? '；' + problems.join('；') : '（0 表示未越界）'}`);
}

// 4) 前端入口行数
{
  const cur = lineCount(path.join(ROOT, 'miniapp', 'client', 'app.js'));
  const base = BASELINE.client;
  check(cur <= base,
    `前端 app.js：当前 ${cur} 行 / 基线 ${base} 行（只准降）`
    + (cur > base ? `；超基线 ${cur - base} 行` : ''));
}

// 4b) 前端拆分文件登记进单文件上限：client/api.mjs 与 client/views/*.mjs 逐文件卡。
// 顺序由 parts.json 唯一登记，这里只做行数上限（≤ 基线 clientMaxLines，默认 500 行）。
{
  const CLIENT_API = path.join(ROOT, 'miniapp', 'client', 'api.mjs');
  const VIEWS = path.join(ROOT, 'miniapp', 'client', 'views');
  const cap = BASELINE.clientMaxLines;
  const problems = [];
  let count = 0, top = { name: '—', cur: 0 };
  const files = [];
  if (existsSync(CLIENT_API)) files.push(['api.mjs', CLIENT_API]);
  if (existsSync(VIEWS)) {
    for (const f of readdirSync(VIEWS).sort()) {
      if (f.endsWith('.mjs')) files.push(['views/' + f, path.join(VIEWS, f)]);
    }
  }
  for (const [name, fp] of files) {
    const cur = lineCount(fp);
    count++;
    if (cur > cap) problems.push(name + ' 当前 ' + cur + ' 行超上限 ' + cap);
    if (cur > top.cur) top = { name, cur };
  }
  check(problems.length === 0,
    `前端拆分文件 ${count} 个：最大 ${top.name} 当前 ${top.cur} 行 / 单文件上限 ${cap} 行`
    + (problems.length ? `；超限：${problems.join('；')}` : ''));
}

const failed = rows.filter((ok) => !ok).length;
console.log(`SUMMARY ${rows.length - failed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
