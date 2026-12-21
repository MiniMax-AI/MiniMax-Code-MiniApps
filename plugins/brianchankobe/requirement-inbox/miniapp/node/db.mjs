/**
 * 数据层：SQLite 建表、索引、首次启动的种子数据。
 *
 * 库文件放在 Host 分配的 dataDir 下（不是工作区），进程被回收或重启后数据仍在。
 * 所有写操作走 SQLite 事务，WAL 模式下即使进程被强杀也不会留下半截文件。
 */

// 与页面文案严格一致的枚举定义；Node 侧是唯一校验入口
export const TYPES = ['需求', '想法', '灵感', '欲望', '个人输出'];
export const PRIORITIES = ['高', '中', '低'];
export const STATUSES = ['停放', '推进中', '已完成', '已砍掉'];
export const ARCHIVES = ['思路沉淀', '创意灵感', '每日洞察', '深度思考', '不归档'];

/**
 * 首次启动预置的五条停放项。
 * 这里用的是合成的示例内容，贡献到社区仓库时不带上作者的真实项目名。
 */
const SEED_ITEMS = [
  {
    title: '示例：整理一份产品需求清单',
    note: '把零散的想法归到一份清单里，先分类再排优先级。',
    type: '需求',
    priority: '高',
    archive: '不归档',
  },
  {
    title: '示例：读完一本书并写读书笔记',
    note: '不追求全书记完，先把最近在读的那本读完。',
    type: '个人输出',
    priority: '中',
    archive: '思路沉淀',
  },
  {
    title: '示例：做一个自己的小工具原型',
    note: '先做出能用的最小版本，再考虑要不要继续投入。',
    type: '灵感',
    priority: '中',
    archive: '创意灵感',
  },
  {
    title: '示例：给现有项目补一份使用说明',
    note: '写清楚怎么装、怎么用、踩过哪些坑。',
    type: '需求',
    priority: '中',
    archive: '不归档',
  },
  {
    title: '示例：每周留一天做深度工作',
    note: '一整天不切任务，只推进手头这一件。',
    type: '欲望',
    priority: '低',
    archive: '不归档',
  },
];

/**
 * 打开（或创建）数据库并准备语句。
 * @param {string} dataDir Host 分配的数据目录
 */
export async function openDatabase(dataDir) {
  const { mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { DatabaseSync } = await loadSqlite();

  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'requirements.db'));

  // WAL 让写入更抗中断；NORMAL 同步级别在只丢失最近一次提交时也是安全的
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id           TEXT PRIMARY KEY,
      title        TEXT NOT NULL,
      note         TEXT NOT NULL DEFAULT '',
      type         TEXT NOT NULL,
      priority     TEXT NOT NULL,
      status       TEXT NOT NULL,
      archive      TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL,
      started_at   INTEGER,
      completed_at INTEGER,
      killed_at    INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_items_status     ON items(status);
    CREATE INDEX IF NOT EXISTS idx_items_priority   ON items(priority);
    CREATE INDEX IF NOT EXISTS idx_items_created_at ON items(created_at);
    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  seedOnce(db);

  return { db, statements: prepareStatements(db) };
}

/** node:sqlite 在 Node 22.5+ / Electron 30+ 可用；缺失时给出可读的报错 */
async function loadSqlite() {
  try {
    return await import('node:sqlite');
  } catch {
    throw new Error('当前运行环境缺少 node:sqlite（需要 Node 22.5+ 或 Electron 30+），无法使用本地数据库。');
  }
}

/** 预置语句，避免每次请求重复 prepare */
function prepareStatements(db) {
  return {
    listAll: db.prepare('SELECT * FROM items'),
    getById: db.prepare('SELECT * FROM items WHERE id = ?'),
    insert: db.prepare(`
      INSERT INTO items (id, title, note, type, priority, status, archive, created_at, updated_at, started_at, completed_at, killed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateFields: db.prepare(`
      UPDATE items SET title = ?, note = ?, type = ?, priority = ?, archive = ?, updated_at = ? WHERE id = ?
    `),
    updateStatus: db.prepare(`
      UPDATE items SET status = ?, updated_at = ?, started_at = ?, completed_at = ?, killed_at = ? WHERE id = ?
    `),
    // 导入时按 id 覆盖整条记录（连同原始时间戳一起恢复）
    importUpdate: db.prepare(`
      UPDATE items SET title = ?, note = ?, type = ?, priority = ?, status = ?, archive = ?,
        created_at = ?, updated_at = ?, started_at = ?, completed_at = ?, killed_at = ?
      WHERE id = ?
    `),
    remove: db.prepare('DELETE FROM items WHERE id = ?'),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)'),
  };
}

/**
 * 首次启动写入五条种子数据。
 * 用 meta 表记录已播种标记，避免用户清空列表后又被重新塞回来。
 */
function seedOnce(db) {
  const seeded = db.prepare('SELECT value FROM meta WHERE key = ?').get('seeded');
  if (seeded) return;

  const base = Date.now();
  const insert = db.prepare(`
    INSERT INTO items (id, title, note, type, priority, status, archive, created_at, updated_at, started_at, completed_at, killed_at)
    VALUES (?, ?, ?, ?, ?, '停放', ?, ?, ?, NULL, NULL, NULL)
  `);

  db.exec('BEGIN');
  try {
    SEED_ITEMS.forEach((item, index) => {
      // 依次错开 1 分钟，让「按创建时间」排序有稳定的先后次序
      const createdAt = base - index * 60_000;
      insert.run(
        `seed-${index + 1}`,
        item.title,
        item.note,
        item.type,
        item.priority,
        item.archive,
        createdAt,
        createdAt,
      );
    });
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('seeded', String(base));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 行 -> 对外对象，统一用驼峰字段，避免把数据库列名泄露到接口层 */
export function toItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    note: row.note,
    type: row.type,
    priority: row.priority,
    status: row.status,
    archive: row.archive,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    killedAt: row.killed_at,
  };
}
