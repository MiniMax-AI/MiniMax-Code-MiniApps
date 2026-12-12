/**
 * 数据目录与文件路径。
 *
 * 面板进程（Mini App 运行时）和外部守护进程（系统计划任务）必须读写**同一份**
 * 状态，所以这里不用宿主注入的 context.dataDir —— 那会让面板和守护各看一份。
 * 目录固定在 ~/.config/mcode-credit-cycler，可用 CREDIT_CYCLER_DATA_DIR 覆盖。
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DATA_DIR_ENV = 'CREDIT_CYCLER_DATA_DIR';

export function dataDir() {
  const env = process.env[DATA_DIR_ENV];
  return env ? resolve(env) : join(homedir(), '.config', 'mcode-credit-cycler');
}

export function dataFiles(dir = dataDir()) {
  return {
    dir,
    ledger: join(dir, 'ledger.json'),
    config: join(dir, 'config.json'),
    state: join(dir, 'state.json'),
    tasks: join(dir, 'tasks.json'),
    journal: join(dir, 'journal.jsonl'),
    lock: join(dir, '.lock'),
  };
}
