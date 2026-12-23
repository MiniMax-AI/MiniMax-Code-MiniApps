import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { ITEM_ID_RE, MATERIAL_ID_RE } from '../lib/ids.mjs';
import { CASE_ID_RE } from './cases.mjs';

const COPILOT_STATE_FILE = 'copilot-state.json';
const COPILOT_STATE_DIR = 'copilot';
const COPILOT_MAX_MESSAGES = 200;

export function normalizeCopilotState(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_copilot_state');
  const rootSessionId = typeof input.rootSessionId === 'string' && input.rootSessionId.trim()
    ? input.rootSessionId.trim().slice(0, 200)
    : undefined;
  const mode = input.mode === 'task' ? 'task' : input.mode === 'interview' ? 'interview' : 'chat';
  const unsettled = input.unsettled === true;
  const active = input.active === true;
  if (!Array.isArray(input.messages) || input.messages.length > COPILOT_MAX_MESSAGES) throw new Error('invalid_copilot_state');
  const messages = input.messages.map((message) => {
    if (!message || typeof message !== 'object' || !['user', 'assistant', 'system'].includes(message.role)) throw new Error('invalid_copilot_state');
    if (typeof message.content !== 'string' || message.content.length > 100_000) throw new Error('invalid_copilot_state');
    return {
      id: typeof message.id === 'string' && message.id ? message.id.slice(0, 100) : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      role: message.role,
      content: message.content,
      createdAt: typeof message.createdAt === 'string' ? message.createdAt.slice(0, 40) : new Date().toISOString(),
    };
  });
  return { rootSessionId, mode, unsettled, active, messages };
}

export function copilotStatePath(dataDir, itemId) {
  if (!itemId) return join(dataDir, COPILOT_STATE_FILE);
  if (!ITEM_ID_RE.test(itemId) && !MATERIAL_ID_RE.test(itemId) && !CASE_ID_RE.test(itemId)) throw new Error('invalid_copilot_item');
  return join(dataDir, COPILOT_STATE_DIR, `${itemId}.json`);
}

export async function readCopilotState(dataDir, itemId) {
  const path = copilotStatePath(dataDir, itemId);
  try {
    const text = await readFile(path, 'utf8');
    return normalizeCopilotState(JSON.parse(text));
  } catch (error) {
    if (error && error.code === 'ENOENT') return { mode: 'chat', unsettled: false, active: false, messages: [] };
    throw error;
  }
}

export async function writeCopilotState(dataDir, itemId, state) {
  const target = copilotStatePath(dataDir, itemId);
  await mkdir(resolve(target, '..'), { recursive: true });
  await writeTextAtomic(target, `${JSON.stringify(state, null, 2)}\n`);
}
