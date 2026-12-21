import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFrontmatter } from '../lib/frontmatter.mjs';
import { SKILL_ID_RE } from '../lib/ids.mjs';

export async function readSkills(skillRoot) {
  let entries;
  try {
    entries = await readdir(skillRoot, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SKILL_ID_RE.test(entry.name)) continue;
    const path = join(skillRoot, entry.name, 'SKILL.md');
    if (!existsSync(path)) continue;
    const text = await readFile(path, 'utf8');
    const { data, body } = parseFrontmatter(text);
    const name = typeof data.name === 'string' && data.name ? data.name : entry.name;
    const blockDescription = text.match(/^description:\s*\|[-+]?\s*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m);
    const description = blockDescription
      ? blockDescription[1].split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(' ')
      : typeof data.description === 'string' ? data.description.trim() : '';
    skills.push({
      id: entry.name,
      name,
      title: typeof data.title === 'string' && data.title ? data.title : name,
      description,
      path: `.minimax/skills/${entry.name}/SKILL.md`,
      content: body.trim(),
    });
  }
  return skills.sort((a, b) => a.title.localeCompare(b.title));
}

export async function findSkill(skillRoot, skillId) {
  if (!SKILL_ID_RE.test(skillId)) throw new Error('invalid_skill_id');
  const skills = await readSkills(skillRoot);
  const skill = skills.find((item) => item.id === skillId);
  if (!skill) throw new Error('skill_not_found');
  return skill;
}
