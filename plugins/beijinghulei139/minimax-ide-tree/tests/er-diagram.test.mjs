import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { parseSqlEr, DIAGRAM_COLORS } = require('../miniapp/client/er-diagram.js');

test('uses a white diagram surface with black text', () => {
  assert.equal(DIAGRAM_COLORS.surface, '#ffffff');
  assert.equal(DIAGRAM_COLORS.text, '#1d1d1f');
  assert.equal(DIAGRAM_COLORS.border, '#d1d1d6');
});

test('parses tables, columns and primary keys', () => {
  const model = parseSqlEr(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      score DECIMAL(10,2)
    );
  `);
  assert.equal(model.tables.length, 1);
  assert.equal(model.tables[0].name, 'users');
  assert.deepEqual(model.tables[0].columns, [
    { name: 'id', type: 'INTEGER', primaryKey: true, foreignKey: false },
    { name: 'name', type: 'VARCHAR(255)', primaryKey: false, foreignKey: false },
    { name: 'score', type: 'DECIMAL(10,2)', primaryKey: false, foreignKey: false },
  ]);
  assert.deepEqual(model.relationships, []);
  assert.deepEqual(model.skipped, []);
});

test('parses inline and table-level foreign keys', () => {
  const model = parseSqlEr(`
    CREATE TABLE roles (
      id INTEGER PRIMARY KEY
    );
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      role_id INTEGER REFERENCES roles(id),
      team_id INTEGER,
      CONSTRAINT fk_team FOREIGN KEY (team_id) REFERENCES teams(id)
    );
    CREATE TABLE teams (
      id INTEGER PRIMARY KEY
    );
  `);
  assert.equal(model.tables.length, 3);
  assert.deepEqual(model.relationships, [
    { from: { table: 'users', column: 'role_id' }, to: { table: 'roles', column: 'id' }, targetMissing: false },
    { from: { table: 'users', column: 'team_id' }, to: { table: 'teams', column: 'id' }, targetMissing: false },
  ]);
  const users = model.tables.find((table) => table.name === 'users');
  assert.equal(users.columns.find((column) => column.name === 'role_id').foreignKey, true);
  assert.equal(users.columns.find((column) => column.name === 'team_id').foreignKey, true);
});

test('supports mysql, postgres and sqlite identifiers', () => {
  const model = parseSqlEr(`
    CREATE TABLE IF NOT EXISTS \`public\`.\`users\` (
      \`id\` INTEGER PRIMARY KEY,
      "email" TEXT,
      [display_name] VARCHAR(100)
    );
  `);
  assert.equal(model.tables[0].name, 'users');
  assert.deepEqual(model.tables[0].columns.map((column) => column.name), ['id', 'email', 'display_name']);
});

test('keeps common type modifiers and ignores constraint keywords', () => {
  const model = parseSqlEr(`
    CREATE TABLE items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  assert.equal(model.tables[0].columns[0].type, 'INTEGER AUTOINCREMENT');
  assert.equal(model.tables[0].columns[1].type, 'TEXT');
  assert.equal(model.tables[0].columns[2].type, 'TIMESTAMP');
});

test('ignores comments and string literals', () => {
  const model = parseSqlEr(`
    -- CREATE TABLE fake (id INTEGER);
    /* CREATE TABLE fake2 (id INTEGER); */
    CREATE TABLE real (
      id INTEGER PRIMARY KEY,
      label TEXT DEFAULT 'CREATE TABLE fake3 (id INTEGER)'
    );
  `);
  assert.equal(model.tables.length, 1);
  assert.equal(model.tables[0].name, 'real');
});

test('records skipped statements and empty results', () => {
  const model = parseSqlEr(`
    INSERT INTO users (id) VALUES (1);
    ALTER TABLE users ADD COLUMN note TEXT;
    CREATE INDEX idx_users_id ON users(id);
  `);
  assert.deepEqual(model.tables, []);
  assert.deepEqual(model.relationships, []);
  assert.deepEqual(model.skipped, [
    { type: 'INSERT', reason: 'unsupported statement' },
    { type: 'ALTER', reason: 'unsupported statement' },
    { type: 'CREATE', reason: 'unsupported statement' },
  ]);
});

test('marks missing foreign key targets', () => {
  const model = parseSqlEr(`
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id)
    );
  `);
  assert.equal(model.relationships.length, 1);
  assert.equal(model.relationships[0].targetMissing, true);
  assert.deepEqual(model.skipped, [
    { type: 'FOREIGN KEY', reason: '未找到目标表 users' },
  ]);
});

test('supports self references', () => {
  const model = parseSqlEr(`
    CREATE TABLE employees (
      id INTEGER PRIMARY KEY,
      manager_id INTEGER REFERENCES employees(id)
    );
  `);
  assert.equal(model.relationships.length, 1);
  assert.equal(model.relationships[0].targetMissing, false);
  assert.equal(model.relationships[0].from.table, 'employees');
  assert.equal(model.relationships[0].to.table, 'employees');
});
