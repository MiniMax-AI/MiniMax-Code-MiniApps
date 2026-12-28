// Durable state lives in the Host-owned dataDir and is written atomically so a
// reclaimed board never leaves a half-written file behind.

import { mkdir, readFile, rename, writeFile, appendFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    this.stateDir = join(dataDir, 'state');
    this.frameDir = join(dataDir, 'frames');
    this.workDir = join(dataDir, 'work');
  }

  async init() {
    await mkdir(this.stateDir, { recursive: true });
    await mkdir(this.frameDir, { recursive: true });
    await mkdir(this.workDir, { recursive: true });
  }

  file(name) {
    return join(this.stateDir, name);
  }

  async readJson(name, fallback) {
    const target = this.file(name);
    if (!existsSync(target)) return fallback;
    try {
      return JSON.parse(await readFile(target, 'utf8'));
    } catch {
      return fallback;
    }
  }

  async writeJson(name, value) {
    const target = this.file(name);
    const tmp = `${target}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
    await rename(tmp, target);
  }

  async appendRecord(name, record) {
    const target = this.file(name);
    await appendFile(target, `${JSON.stringify(record)}\n`, 'utf8');
  }

  async readRecords(name) {
    const target = this.file(name);
    if (!existsSync(target)) return [];
    const raw = await readFile(target, 'utf8');
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed));
      } catch {
        // skip a torn trailing line rather than failing the whole history read
      }
    }
    return out;
  }

  async clearFrames() {
    const { rm } = await import('node:fs/promises');
    const entries = await readdir(this.frameDir).catch(() => []);
    await Promise.all(entries.map((name) => rm(join(this.frameDir, name), { force: true }).catch(() => null)));
  }
}
