import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const listedProject = `
  p.hidden = 0 AND (p.project_kind = 'default' OR p.listed_at_ms IS NOT NULL)
  AND json_type(CASE WHEN json_valid(p.extra_data_json) THEN p.extra_data_json ELSE '{}' END, '$.sidebarRemoval') IS NULL
`;
const sidebarSession = `
  s.archived = 0 AND s.visibility = 'visible'
  AND s.session_kind IN ('conversation', 'task')
  AND coalesce(s.parent_session_id, '') = '' AND coalesce(s.origin_cron_id, '') = ''
  AND json_extract(CASE WHEN json_valid(s.extra_data_json) THEN s.extra_data_json ELSE '{}' END, '$.miniAppOrigin') IS NULL
  AND ${listedProject}
  AND (p.project_kind <> 'default' OR s.is_default_workspace = 1)
`;

async function withDesktopDatabase(read, roots = [process.env.MINIMAX_DATA_DIR, process.env.MINIS_MAX_DATA_DIR, process.env.MAVIS_DATA_DIR, join(homedir(), '.minimax')]) {
  const path = roots
    .filter(Boolean).map((root) => join(root, 'v2', 'sqlite', 'runtime-state.sqlite')).find(existsSync);
  if (!path) return null;
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 250');
    return read(db);
  } catch {
    return null;
  } finally { db?.close(); }
}

// Filter against the desktop sidebar using metadata only.
export function readDesktopCatalog(roots) {
  return withDesktopDatabase((db) => {
    const projects = db.prepare(`
      SELECT project_id AS id, workspace_dir AS path, display_name AS name
      FROM local_runtime_projects p
      WHERE ${listedProject}
      ORDER BY pinned DESC, order_index, recent_at_ms DESC
    `).all().map((row) => ({ id: String(row.id), path: row.path || '', name: row.name || '' }));
    const sessions = db.prepare(`
      SELECT s.session_id AS id, s.project_id AS projectId
      FROM local_runtime_sessions s
      JOIN local_runtime_projects p ON s.project_id = p.project_id
      WHERE ${sidebarSession}
      ORDER BY s.updated_at_ms DESC
    `).all().map((row) => ({ id: row.id, projectId: String(row.projectId) }));
    return { projects, sessions };
  }, roots);
}

export function readDesktopAsset(sessionId, { nodeId, path }, roots) {
  const match = nodeId
    ? "a.asset_type = 'image' AND cast(json_extract(CASE WHEN json_valid(a.data_json) THEN a.data_json ELSE '{}' END, '$.nodeId') AS TEXT) = ?"
    : `replace(a.path, char(92), '/') = ? ${process.platform === 'win32' ? 'COLLATE NOCASE' : ''}`;
  return withDesktopDatabase((db) => db.prepare(`
    SELECT a.path, coalesce(nullif(s.workspace_dir, ''), p.workspace_dir) AS workspace
    FROM local_runtime_session_assets a
    JOIN local_runtime_sessions s ON s.session_id = a.session_id
    JOIN local_runtime_projects p ON p.project_id = s.project_id
    WHERE a.session_id = ? AND a.role = 'assistant' AND a.source_tag = 'deliver-assets'
      AND ${match}
      AND ${sidebarSession}
    ORDER BY a.updated_at_ms DESC
    LIMIT 1
  `).get(sessionId, nodeId || path?.replaceAll('\\', '/')) || null, roots);
}
