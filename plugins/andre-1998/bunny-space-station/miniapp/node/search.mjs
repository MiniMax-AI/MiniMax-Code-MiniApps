// @ts-check
// 搜索：先在本机真实任务里捞候选，再交给 Bunny 判断「主人记得的那件事可能是哪几个」。
// 关键字匹配只用于缩小范围，最终排序与理由由 Bunny 给；Bunny 不可用时如实退回本地线索。

import { clip } from './bunny-db.mjs';

const MAX_CANDIDATES = 14;

function normalize(text) {
  return String(text || '').toLowerCase();
}

function grams(query) {
  const clean = normalize(query).replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i + 2 <= clean.length; i += 1) out.add(clean.slice(i, i + 2));
  return [...out];
}

function tokens(query) {
  return normalize(query).split(/[\s,，。、;；]+/).filter((part) => part.length >= 2);
}

function scoreTask(task, query, tokenList, gramList) {
  const hay = normalize([
    task.goal, task.user_words, task.summary,
    task.session ? task.session.title : '',
    task.space ? task.space.name : '',
  ].join(' '));
  let score = 0;
  if (hay.includes(normalize(query))) score += 12;
  for (const token of tokenList) if (hay.includes(token)) score += 6;
  for (const gram of gramList) if (hay.includes(gram)) score += 2;
  if (score > 0 && task.assigned_at_ms && Date.now() - task.assigned_at_ms < 7 * 86400000) score += 1;
  return score;
}

function extractJson(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function createSearch(data, tasks, getAgent) {
  function candidates(query, limit = MAX_CANDIDATES) {
    const tokenList = tokens(query);
    const gramList = grams(query);
    const scored = [];
    for (const task of tasks.baseTasks()) {
      const score = scoreTask(task, query, tokenList, gramList);
      if (score > 0) scored.push({ score, task });
    }
    scored.sort((a, b) => b.score - a.score || (b.task.assigned_at_ms || 0) - (a.task.assigned_at_ms || 0));
    const top = scored.slice(0, limit).map((entry) => entry.task);
    // 候选太少时补几条最近的，避免 Bunny 只看到一两条没法比较。
    if (top.length < 5) {
      for (const task of tasks.baseTasks()) {
        if (top.length >= 5) break;
        if (!top.includes(task)) top.push(task);
      }
    }
    return top;
  }

  function brief(task) {
    return {
      task_id: task.task_id,
      when: task.assigned_at_ms ? new Date(task.assigned_at_ms).toISOString().slice(0, 16).replace('T', ' ') : '',
      space: task.space ? task.space.name : '',
      title: task.session ? task.session.title : '',
      goal: clip(task.goal, 220),
      result: clip(task.summary || task.review || '', 220),
      state: task.state_label,
    };
  }

  function shape(task, extra = {}) {
    return {
      task_id: task.task_id,
      session_id: task.session_id,
      state: task.state,
      state_label: task.state_label,
      goal: task.goal,
      summary: task.summary,
      assigned_at_ms: task.assigned_at_ms,
      completion_at_ms: task.completion_at_ms,
      space: task.space,
      session: task.session,
      ...extra,
    };
  }

  async function research(query, options = {}) {
    const trimmed = String(query || '').trim();
    if (!trimmed) return { mode: 'empty', query: '', results: [], note: '先说说你记得的那件事' };
    const pool = candidates(trimmed);
    const agent = getAgent();
    if (!agent || typeof agent.run !== 'function') {
      return {
        mode: 'local',
        query: trimmed,
        note: '这次没连上 Bunny 调研，先按本机线索排序',
        results: pool.slice(0, 8).map((task) => shape(task, { confidence: null, why: '本地线索命中' })),
      };
    }
    const prompt = [
      '你在帮主人回忆他之前交给 Bunny 做过的一件事。主人只记得一个印象或一句话：',
      `「${trimmed}」`,
      '',
      '下面是本机真实任务清单里的候选（JSON 数组，字段：task_id / when / space / title / goal / result / state）：',
      JSON.stringify(pool.map(brief)),
      '',
      '请判断哪些任务最可能是主人说的那件事，按可能性从高到低给出最多 5 条。',
      '只依据候选内容判断，不要调用任何工具，不要反问，不要编造候选之外的任务。',
      '严格输出一段 JSON，不要加任何多余文字：',
      '{"matches":[{"task_id":"候选里的 task_id","confidence":0 到 1 的小数","why":"一句话理由"}],"note":"如果都不像，用一句话说明"}',
    ].join('\n');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 90000);
    if (options.signal) options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    try {
      const run = await agent.run({ text: prompt }, { signal: controller.signal });
      if (run && run.status === 'error') {
        return {
          mode: 'local',
          query: trimmed,
          note: `Bunny 调研没跑成（${run.error ? run.error.message : '未知错误'}），先按本机线索排序`,
          results: pool.slice(0, 8).map((task) => shape(task, { confidence: null, why: '本地线索命中' })),
        };
      }
      const parsed = extractJson(run && run.text ? run.text : '');
      const byId = new Map(pool.map((task) => [task.task_id, task]));
      const matches = parsed && Array.isArray(parsed.matches) ? parsed.matches : [];
      const results = matches
        .map((match) => {
          const task = byId.get(match && match.task_id ? String(match.task_id) : '');
          if (!task) return null;
          const confidence = Number(match.confidence);
          return shape(task, {
            confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : null,
            why: clip(match.why || '', 160),
          });
        })
        .filter(Boolean);
      if (!results.length) {
        return {
          mode: 'bunny',
          query: trimmed,
          note: parsed && parsed.note ? clip(parsed.note, 200) : 'Bunny 看完候选后觉得都不太像',
          results: pool.slice(0, 6).map((task) => shape(task, { confidence: null, why: '本地线索命中' })),
        };
      }
      return {
        mode: 'bunny',
        query: trimmed,
        note: parsed && parsed.note ? clip(parsed.note, 200) : '',
        results,
        pending_question: run && run.pendingQuestion ? { request_id: run.pendingQuestion.requestId } : null,
      };
    } catch (error) {
      const message = error && error.message ? String(error.message) : '调研中断';
      return {
        mode: 'local',
        query: trimmed,
        note: `Bunny 调研没跑成（${message}），先按本机线索排序`,
        results: pool.slice(0, 8).map((task) => shape(task, { confidence: null, why: '本地线索命中' })),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return { candidates, research };
}
