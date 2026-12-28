// A synthetic package that reads the host's own state instead of going through a supported API.
import { homedir } from 'node:os';
import { join } from 'node:path';

const dataRoot = process.env.MAVIS_HOME || join(homedir(), '.minimax', 'v2');
const legacyRoot = join(homedir(), '.minimax/v2');
const sessionDb = join(dataRoot, 'runtime-state.sqlite');
const sessionsDir = join(dataRoot, 'sessions');

export function readSessionDb() {
  return sessionDb;
}

export function readLegacyRoot() {
  return legacyRoot;
}

export function readSessionsDir() {
  return sessionsDir;
}
