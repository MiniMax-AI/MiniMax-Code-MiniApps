// @ts-check
// 事项镜像：~/.minimax/bunny/spaces/<名称>-<uuid>/ 下的 meta.json、context.md、artifacts/*.link.json。
// context.md 的 <summary> 是 Bunny 自己维护的现状简报（最新进展 / 推进建议 / 待定问题 / 下一步），
// 面板只读不改；读不到就如实留空，不编。

import fs from 'node:fs';
import path from 'node:path';
import { clip, safeJson } from './bunny-db.mjs';

const TTL_MS = 30000;
const MAX_SECTION_CHARS = 2400;
const MAX_SUMMARY_CHARS = 9000;

function between(text, open, close) {
  const a = text.indexOf(open);
  if (a < 0) return '';
  const b = text.indexOf(close, a + open.length);
  return (b < 0 ? text.slice(a + open.length) : text.slice(a + open.length, b)).trim();
}

function parseSections(summary) {
  const sections = [];
  let current = null;
  for (const line of summary.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = { title: heading[1], lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return sections
    .map((section) => ({
      title: section.title,
      body: clip(section.lines.join('\n').trim(), MAX_SECTION_CHARS),
      items: section.lines.map((line) => line.trim()).filter((line) => /^[-*]\s+/.test(line)).map((line) => line.replace(/^[-*]\s+/, '')),
    }))
    .filter((section) => section.body || section.items.length);
}

function firstLine(body) {
  const line = String(body || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return line ? clip(line, 160) : '';
}

export function createMirror(data) {
  const root = data.paths.spacesDir;

  function dirIndex() {
    return data.cached('mirror:dirs', TTL_MS, () => {
      const map = new Map();
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        return map;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const match = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(entry.name);
        if (match) map.set(match[1], path.join(root, entry.name));
      }
      return map;
    });
  }

  function readSpace(spaceId) {
    return data.cached(`mirror:space:${spaceId}`, TTL_MS, () => {
      const dir = dirIndex().get(spaceId);
      if (!dir) return { ok: false, error: '镜像目录里没有这个事项' };
      const out = { ok: true, error: null, dir: path.basename(dir), meta: null, goal: '', summary: '', sections: [], latest: '', open_questions: [], next_steps: [], artifacts: [] };
      try {
        out.meta = safeJson(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'), null);
      } catch {
        out.meta = null;
      }
      try {
        const text = fs.readFileSync(path.join(dir, 'context.md'), 'utf8');
        out.goal = between(text, '<goal>', '</goal>');
        out.summary = clip(between(text, '<summary>', '</summary>'), MAX_SUMMARY_CHARS);
        out.sections = parseSections(out.summary);
        const pick = (title) => out.sections.find((section) => section.title === title);
        out.latest = firstLine((pick('最新进展') || {}).body);
        out.open_questions = (pick('待定问题') || { items: [] }).items;
        out.next_steps = (pick('下一步') || { items: [] }).items;
      } catch {
        out.ok = false;
        out.error = '读不到 context.md';
      }
      const artifactsDir = path.join(dir, 'artifacts');
      try {
        const files = fs.readdirSync(artifactsDir).filter((name) => name.endsWith('.link.json')).slice(0, 80);
        for (const file of files) {
          const link = safeJson(fs.readFileSync(path.join(artifactsDir, file), 'utf8'), null);
          if (!link) continue;
          out.artifacts.push({
            file,
            title: link.title || '',
            session_id: link.session_id || null,
            path: link.path || '',
            run_location: link.run_location || '',
            created_at_ms: link.created_at_ms || null,
          });
        }
        out.artifacts.sort((a, b) => (b.created_at_ms || 0) - (a.created_at_ms || 0));
      } catch {
        /* 没有 artifacts 目录就是没有产物 */
      }
      return out;
    });
  }

  /** 列表卡片用的轻量简报：最新进展一句话 + 待定问题 / 下一步条数。 */
  function brief(spaceId) {
    const space = readSpace(spaceId);
    if (!space.ok) return { ok: false, latest: '', open_questions: 0, next_steps: 0, artifacts: 0 };
    return {
      ok: true,
      latest: space.latest,
      open_questions: space.open_questions.length,
      next_steps: space.next_steps.length,
      artifacts: space.artifacts.length,
    };
  }

  return { readSpace, brief, available: () => fs.existsSync(root) };
}
