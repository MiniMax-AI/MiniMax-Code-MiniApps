import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGED_PACKAGE } from './package.mjs';

const COMMUNITY_PACKAGE = fileURLToPath(new URL('../../../../plugins/charlesnty612/miniapp-market', import.meta.url));

async function packageInventory(root) {
  if (!(await lstat(root)).isDirectory()) throw new Error(`Expected a package directory at ${root}`);
  const inventory = new Map();
  async function visit(relative) {
    const directory = path.join(root, relative);
    for (const name of (await readdir(directory)).sort()) {
      const member = path.posix.join(relative, name);
      const absolute = path.join(directory, name);
      const stat = await lstat(absolute);
      if (stat.isDirectory()) {
        inventory.set(`${member}/`, 'directory');
        await visit(member);
      } else if (stat.isFile() && stat.nlink === 1) {
        inventory.set(member, createHash('sha256').update(await readFile(absolute)).digest('hex'));
      } else {
        throw new Error(`Unsupported package member at ${absolute}`);
      }
    }
  }
  await visit('');
  if (inventory.size === 0) throw new Error(`Empty package at ${root}`);
  return inventory;
}

const operands = process.argv.slice(2);
if (operands.length === 1) throw new Error('Provide the staged package and at least one comparison directory');
const [reference, ...comparisonRoots] = operands.length ? operands.map((operand) => path.resolve(operand)) : [
  STAGED_PACKAGE,
  COMMUNITY_PACKAGE,
];
const expected = await packageInventory(reference);
let failed = false;
for (const target of comparisonRoots) {
  const actual = await packageInventory(target);
  const differences = [];
  for (const [member, digest] of expected) {
    if (!actual.has(member)) differences.push(`missing ${member}`);
    else if (actual.get(member) !== digest) differences.push(`different ${member}`);
  }
  for (const member of actual.keys()) {
    if (!expected.has(member)) differences.push(`extra ${member}`);
  }

  if (differences.length) {
    console.error(`Package differs at ${target}\n${differences.map((item) => `  ${item}`).join('\n')}`);
    failed = true;
  } else {
    console.log(`Package matches at ${target}`);
  }
}
process.exitCode = failed ? 1 : 0;
