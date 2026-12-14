import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readDesktopAsset, readDesktopCatalog } from '../miniapp/node/desktop-catalog.mjs';

async function createCatalog(t) {
  const root = await mkdtemp(join(tmpdir(), 'pet-catalog-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const location = join(root, 'v2', 'sqlite');
  await mkdir(location, { recursive: true });
  const db = new DatabaseSync(join(location, 'runtime-state.sqlite'));
  db.exec(`
    CREATE TABLE local_runtime_projects (project_id INTEGER, workspace_dir TEXT, display_name TEXT, hidden INTEGER,
      project_kind TEXT, listed_at_ms INTEGER, pinned INTEGER, order_index INTEGER, recent_at_ms INTEGER, extra_data_json TEXT);
    INSERT INTO local_runtime_projects VALUES (1,'D:/project','Listed',0,'workspace',1,0,1,1,'{}'),
      (2,'C:/unlisted','Unlisted',0,'workspace',NULL,0,2,2,'{}'),
      (3,'C:/removed','Removed',0,'workspace',1,0,3,3,'{"sidebarRemoval":{"atMs":1,"boundaryIds":[]}}'),
      (4,NULL,NULL,0,'default',1,0,4,4,'{}');
    CREATE TABLE local_runtime_sessions (session_id TEXT, project_id INTEGER, archived INTEGER, visibility TEXT,
      session_kind TEXT, parent_session_id TEXT, origin_cron_id TEXT, extra_data_json TEXT, updated_at_ms INTEGER, is_default_workspace INTEGER);
    INSERT INTO local_runtime_sessions VALUES ('desktop',1,0,'visible','conversation',NULL,NULL,'{}',1,0),
      ('archived',1,1,'visible','conversation',NULL,NULL,'{}',2,0),
      ('hidden',1,0,'hidden','conversation',NULL,NULL,'{}',3,0),
      ('private',1,0,'visible','conversation',NULL,NULL,'{"miniAppOrigin":{}}',4,0),
      ('child',1,0,'visible','conversation','desktop',NULL,'{}',5,0),
      ('unlisted',2,0,'visible','conversation',NULL,NULL,'{}',6,0),
      ('removed',3,0,'visible','conversation',NULL,NULL,'{}',7,0),
      ('default',4,0,'visible','conversation',NULL,NULL,'{}',8,1),
      ('incorrect-default',4,0,'visible','conversation',NULL,NULL,'{}',9,0);
    ALTER TABLE local_runtime_sessions ADD COLUMN workspace_dir TEXT;
    CREATE TABLE local_runtime_session_assets (session_id TEXT, path TEXT, role TEXT, source_tag TEXT,
      asset_type TEXT, data_json TEXT, updated_at_ms INTEGER);
    INSERT INTO local_runtime_session_assets VALUES
      ('desktop','D:/project/image.jpg','assistant','deliver-assets','image','{"nodeId":"123"}',1),
      ('archived','D:/project/archive.jpg','assistant','deliver-assets','image','{"nodeId":"123"}',1),
      ('removed','C:/removed/image.jpg','assistant','deliver-assets','image','{"nodeId":"123"}',1),
      ('desktop','D:/project/input.jpg','user','deliver-assets','image','{"nodeId":"124"}',1),
      ('desktop','D:/project/report.md','assistant','deliver-assets','file','{}',1);
  `);
  db.close();
  return root;
}

test('desktop catalog omits archived, hidden, private, child, and unlisted project sessions', async (t) => {
  const root = await createCatalog(t);
  const { sessions, projects } = await readDesktopCatalog([root]);
  assert.deepEqual(sessions, [{ id: 'default', projectId: '4' }, { id: 'desktop', projectId: '1' }]);
  assert.deepEqual(projects, [{ id: '1', path: 'D:/project', name: 'Listed' }, { id: '4', path: '', name: '' }]);
});

test('image delivery lookup requires a matching visible desktop session and assistant image', async (t) => {
  const root = await createCatalog(t);
  const image = await readDesktopAsset('desktop', { nodeId: '123' }, [root]);
  assert.equal(image?.path, 'D:/project/image.jpg');
  assert.equal(image?.workspace, 'D:/project');
  for (const id of ['archived', 'removed', 'default']) {
    assert.equal(await readDesktopAsset(id, { nodeId: '123' }, [root]), null);
  }
  assert.equal(await readDesktopAsset('desktop', { nodeId: '124' }, [root]), null);
});

test('file deliveries match only a registered path in the selected session', async (t) => {
  const root = await createCatalog(t);
  const file = await readDesktopAsset('desktop', { path: 'D:\\project\\report.md' }, [root]);
  assert.equal(file?.path, 'D:/project/report.md');
  assert.equal(await readDesktopAsset('archived', { path: 'D:/project/report.md' }, [root]), null);
  assert.equal(await readDesktopAsset('desktop', { path: 'D:/project/input.jpg' }, [root]), null);
});
