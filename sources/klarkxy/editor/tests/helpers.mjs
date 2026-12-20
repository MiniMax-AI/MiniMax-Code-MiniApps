import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createState } from '../../../../plugins/klarkxy/editor/miniapp/node/state.mjs';

export const logger = { info() {}, warn() {}, error() {}, debug() {} };
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export function fakePage() {
  const events = [];
  return {
    connected: true,
    isConnected() {
      return this.connected;
    },
    send(event) {
      if (!this.connected) return false;
      events.push(event);
      return true;
    },
    last(type) {
      return [...events].reverse().find((event) => event.type === type);
    },
  };
}

export async function setup(initialMarkdown) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-'));
  const dataDir = path.join(dir, 'data');
  const file = path.join(dir, 'draft.md');
  const page = fakePage();
  const state = createState({ dataDir, logger, page });
  const opened = await state.openDoc({ path: file, createIfMissing: true, initialMarkdown });
  return { dir, file, page, state, opened };
}
