// 数据目录解析：登录态、日志、统计、浏览器 profile 全部落在本机，不上传任何地方。
import os from 'node:os';
import path from 'node:path';

/**
 * 数据根目录的优先级：
 *   1) 显式环境变量（本地联调/回归用，避免污染真实数据）；
 *   2) 宿主分配的 dataDir（正常运行时由运行时传入）；
 *   3) 插件目录下的 .local-data（独立启动服务时的兜底）。
 * 三条都不产生网络访问，也不写插件目录之外的路径。
 */
export function resolveDataDir({ dataDir, pluginRoot } = {}) {
  const fromEnv = String(process.env.KUAISHOU_LIVE_TOOL_DATA_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  if (dataDir) return path.resolve(String(dataDir));
  return path.join(path.resolve(String(pluginRoot || process.cwd())), '.local-data');
}

export function dirs(root) {
  const base = path.resolve(root);
  return {
    root: base,
    state: path.join(base, 'state.json'),
    stats: path.join(base, 'stats.json'),
    // 选品：本地商品库 + 固定商品区（按账号分桶，同一文件内隔离）。
    catalog: path.join(base, 'catalog.json'),
    // 采集：关键词库 + 采集累计计数（写频率远低于商品库，单独一个文件）。
    collection: path.join(base, 'collection.json'),
    // 跟播：关键词回复库 + 场控文案（写频率低，单独一个文件）。
    reply: path.join(base, 'reply.json'),
    // 长驻任务台账：游标与暂停原因。追加式日志，半截行可判定（见 job-store.mjs）。
    jobs: path.join(base, 'jobs.log'),
    logs: path.join(base, 'logs'),
    secrets: path.join(base, 'secrets'),
    authProfiles: path.join(base, 'auth-profiles'),
  };
}

/** 只在日志里用：把绝对路径折叠成 <data>/...，避免把本机用户名写进可导出文本。 */
export function describePath(root, target) {
  const base = path.resolve(root);
  const abs = path.resolve(String(target));
  const rel = path.relative(base, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return '<data>/' + rel.split(path.sep).join('/');
  return path.basename(abs);
}

export const homeDir = () => os.homedir();
