#!/usr/bin/env python3
"""Regression tests for an interrupted apply, for resuming it with the same
report, and for what undo is allowed to remove.

Run from anywhere:

    python3 -B tests/test_interrupted_apply.py

Every test builds its own throwaway MiniMax Code data directory and Cursor
transcripts under the system temp directory and removes them afterwards.
Nothing outside that directory is read or written, and no bytecode is left in
the package: the scripts only ever run in child processes started with -B.
"""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "miniapp" / "python"
ENTRY = SCRIPTS / "import_cursor.py"
AGENT = "mavis"

SEED = "seed-session-0001"
ALPHA = "11111111-1111-4111-8111-111111111111"
BETA = "22222222-2222-4222-8222-222222222222"
GAMMA = "33333333-3333-4333-8333-333333333333"
LOOSE = "44444444-4444-4444-8444-444444444444"

SCHEMA = (
    """CREATE TABLE local_runtime_sessions (
        session_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      , "columnar_version" INTEGER NOT NULL DEFAULT 0, "agent_name" TEXT, "runtime" TEXT, "session_type" TEXT, "status" TEXT, "archived" INTEGER NOT NULL DEFAULT 0, "visibility" TEXT NOT NULL DEFAULT 'visible', "session_kind" TEXT NOT NULL DEFAULT 'unknown' CHECK (session_kind IN ('conversation', 'task', 'peek', 'channel', 'cron', 'unknown')), "purpose" TEXT, "purpose_kind" TEXT NOT NULL DEFAULT '', "origin_cron_id" TEXT, "parent_session_id" TEXT, "workspace_dir" TEXT, "project_workspace_dir" TEXT, "is_default_workspace" INTEGER NOT NULL DEFAULT 0 CHECK (is_default_workspace IN (0, 1)), "title" TEXT, "created_at_ms" INTEGER, "error_message" TEXT, "error_code" INTEGER, "extra_data_json" TEXT NOT NULL DEFAULT '{}', "project_id" INTEGER, history_relative_dir TEXT)""",
    """CREATE TABLE "local_runtime_projects" (
      project_id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_kind TEXT NOT NULL CHECK(project_kind IN ('default', 'workspace')),
      workspace_dir TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      order_index INTEGER NOT NULL DEFAULT 2147483647,
      recent_at_ms INTEGER,
      latest_activity_at_ms INTEGER NOT NULL DEFAULT 0,
      session_count INTEGER NOT NULL DEFAULT 0,
      extra_data_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL, display_name TEXT, listed_at_ms INTEGER,
      CHECK (
        (project_kind = 'default' AND workspace_dir IS NULL)
        OR (project_kind = 'workspace' AND workspace_dir IS NOT NULL AND trim(workspace_dir) <> '')
      )
    )""",
    """CREATE TABLE local_runtime_message_rows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        msg_id TEXT NOT NULL,
        role TEXT,
        turn_id TEXT,
        created_at_ms INTEGER NOT NULL,
        data_json TEXT NOT NULL, "source" TEXT, "source_context_json" TEXT,
        UNIQUE(session_id, msg_id)
      )""",
    """CREATE TABLE local_runtime_pi_history_file_migrations (
    session_id TEXT PRIMARY KEY,
    migrated_at_ms INTEGER NOT NULL,
    source TEXT NOT NULL,
    message_count INTEGER NOT NULL,
    target_revision TEXT NOT NULL
  )""",
    """CREATE TABLE local_runtime_session_fts_keys (
    fts_rowid INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    FOREIGN KEY(session_id) REFERENCES local_runtime_sessions(session_id) ON DELETE CASCADE
  )""",
    """CREATE VIRTUAL TABLE local_runtime_sessions_fts USING fts5(
    session_id UNINDEXED,
    session_id_terms,
    agent_name_terms,
    title_terms,
    workspace_dir_terms,
    purpose_terms,
    status_terms,
    session_type_terms,
    tokenize = 'unicode61'
  )""",
    """CREATE UNIQUE INDEX idx_local_runtime_projects_workspace_v1
    ON local_runtime_projects(workspace_dir) WHERE project_kind = 'workspace'""",
    """CREATE UNIQUE INDEX idx_local_runtime_projects_one_default_v1
    ON local_runtime_projects(project_kind) WHERE project_kind = 'default'""",
    """CREATE UNIQUE INDEX local_runtime_session_fts_keys_session_id
    ON local_runtime_session_fts_keys(session_id)""",
    """CREATE TRIGGER trg_local_runtime_project_session_activity_v5
  AFTER UPDATE OF
    updated_at_ms, created_at_ms, archived, parent_session_id, session_type,
    visibility, session_kind
  ON local_runtime_sessions
  WHEN OLD.columnar_version IS NEW.columnar_version
    AND OLD.project_workspace_dir IS NEW.project_workspace_dir
    AND OLD.is_default_workspace IS NEW.is_default_workspace
  BEGIN
    UPDATE local_runtime_projects
    SET latest_activity_at_ms = COALESCE((
      SELECT MAX(s.updated_at_ms)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
    ), 0),
    session_count = (
      SELECT COUNT(*)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
        AND s.parent_session_id IS NULL
    )
    WHERE project_id IN (COALESCE(OLD.project_id, 0), COALESCE(NEW.project_id, 0));
  END""",
    """CREATE TRIGGER trg_local_runtime_project_session_assignment_v5
  AFTER UPDATE OF columnar_version, project_workspace_dir, is_default_workspace
  ON local_runtime_sessions
  WHEN NEW.columnar_version = 3
    AND (
      OLD.columnar_version IS NOT NEW.columnar_version
      OR OLD.project_workspace_dir IS NOT NEW.project_workspace_dir
      OR OLD.is_default_workspace IS NOT NEW.is_default_workspace
    )
  BEGIN
    
  INSERT INTO local_runtime_projects(
    project_kind, workspace_dir, latest_activity_at_ms, created_at_ms, updated_at_ms
  )
  SELECT
    CASE WHEN NEW.is_default_workspace = 1 THEN 'default' ELSE 'workspace' END,
    CASE WHEN NEW.is_default_workspace = 1 THEN NULL ELSE NEW.project_workspace_dir END,
    CASE
      WHEN NEW.columnar_version = 3 AND NEW.archived = 0 AND NEW.visibility <> 'hidden'
        AND NEW.session_kind NOT IN ('peek', 'channel', 'cron')
      THEN NEW.updated_at_ms ELSE 0
    END,
    COALESCE(NEW.created_at_ms, NEW.updated_at_ms, 0),
    COALESCE(NEW.created_at_ms, NEW.updated_at_ms, 0)
  WHERE NEW.columnar_version = 3
    AND (
      NEW.is_default_workspace = 1
      OR (NEW.project_workspace_dir IS NOT NULL AND trim(NEW.project_workspace_dir) <> '')
    )
  ON CONFLICT DO NOTHING;

  UPDATE local_runtime_sessions
  SET project_id = COALESCE((
    SELECT p.project_id
    FROM local_runtime_projects p
    WHERE NEW.columnar_version = 3
      AND (
        NEW.is_default_workspace = 1
        OR (NEW.project_workspace_dir IS NOT NULL AND trim(NEW.project_workspace_dir) <> '')
      )
      AND (
        (p.project_kind = 'default' AND NEW.is_default_workspace = 1)
        OR (
          p.project_kind = 'workspace' AND NOT (NEW.is_default_workspace = 1)
          AND p.workspace_dir = NEW.project_workspace_dir
        )
      )
  ), 0)
  WHERE session_id = NEW.session_id;

    UPDATE local_runtime_projects
    SET latest_activity_at_ms = COALESCE((
      SELECT MAX(s.updated_at_ms)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
    ), 0),
    session_count = (
      SELECT COUNT(*)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
        AND s.parent_session_id IS NULL
    )
    WHERE project_id IN (
      COALESCE(OLD.project_id, 0),
      COALESCE((
        SELECT project_id FROM local_runtime_sessions WHERE session_id = NEW.session_id
      ), 0)
    );
  END""",
    """CREATE TRIGGER trg_local_runtime_project_session_delete_v5
  AFTER DELETE ON local_runtime_sessions
  WHEN OLD.project_id > 0
  BEGIN
    UPDATE local_runtime_projects
    SET latest_activity_at_ms = COALESCE((
      SELECT MAX(s.updated_at_ms)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
    ), 0),
    session_count = (
      SELECT COUNT(*)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
        AND s.parent_session_id IS NULL
    )
    WHERE project_id = OLD.project_id;
  END""",
    """CREATE TRIGGER trg_local_runtime_project_session_insert_v5
  AFTER INSERT ON local_runtime_sessions
  WHEN NEW.columnar_version = 3
  BEGIN
    
  INSERT INTO local_runtime_projects(
    project_kind, workspace_dir, latest_activity_at_ms, created_at_ms, updated_at_ms
  )
  SELECT
    CASE WHEN NEW.is_default_workspace = 1 THEN 'default' ELSE 'workspace' END,
    CASE WHEN NEW.is_default_workspace = 1 THEN NULL ELSE NEW.project_workspace_dir END,
    CASE
      WHEN NEW.columnar_version = 3 AND NEW.archived = 0 AND NEW.visibility <> 'hidden'
        AND NEW.session_kind NOT IN ('peek', 'channel', 'cron')
      THEN NEW.updated_at_ms ELSE 0
    END,
    COALESCE(NEW.created_at_ms, NEW.updated_at_ms, 0),
    COALESCE(NEW.created_at_ms, NEW.updated_at_ms, 0)
  WHERE NEW.columnar_version = 3
    AND (
      NEW.is_default_workspace = 1
      OR (NEW.project_workspace_dir IS NOT NULL AND trim(NEW.project_workspace_dir) <> '')
    )
  ON CONFLICT DO NOTHING;

  UPDATE local_runtime_sessions
  SET project_id = COALESCE((
    SELECT p.project_id
    FROM local_runtime_projects p
    WHERE NEW.columnar_version = 3
      AND (
        NEW.is_default_workspace = 1
        OR (NEW.project_workspace_dir IS NOT NULL AND trim(NEW.project_workspace_dir) <> '')
      )
      AND (
        (p.project_kind = 'default' AND NEW.is_default_workspace = 1)
        OR (
          p.project_kind = 'workspace' AND NOT (NEW.is_default_workspace = 1)
          AND p.workspace_dir = NEW.project_workspace_dir
        )
      )
  ), 0)
  WHERE session_id = NEW.session_id;

    UPDATE local_runtime_projects
    SET latest_activity_at_ms = COALESCE((
      SELECT MAX(s.updated_at_ms)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
    ), 0),
    session_count = (
      SELECT COUNT(*)
      FROM local_runtime_sessions s
      WHERE s.project_id = local_runtime_projects.project_id
        AND s.columnar_version = 3
        AND s.archived = 0
        AND s.visibility <> 'hidden'
        AND s.session_kind NOT IN ('peek', 'channel', 'cron')
        AND s.parent_session_id IS NULL
    )
    WHERE project_id = (
      SELECT project_id FROM local_runtime_sessions WHERE session_id = NEW.session_id
    );
  END""",
)

# The three runners below kill the process at a chosen point of apply, so the
# state left behind is the state a real interruption leaves behind.
CRASH_AFTER_COMMIT = """
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import deepseek_core as core

_apply = core.apply


def _apply_then_die(*args, **kwargs):
    _apply(*args, **kwargs)
    os._exit(70)


core.apply = _apply_then_die

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""

CRASH_BEFORE_COMMIT = """
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import deepseek_core as core


def _die(*args, **kwargs):
    os._exit(70)


core.apply = _die

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""

CRASH_BEFORE_READBACK = """
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import deepseek_undo


def _die(*args, **kwargs):
    os._exit(70)


deepseek_undo.Journal.committed = _die

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""


# 在写事务内、历史文件写入之后、数据库提交之前中断：什么都不提交，磁盘留下目录。
CRASH_BEFORE_DB_COMMIT = """
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import deepseek_undo


def _die(*args, **kwargs):
    os._exit(70)


deepseek_undo.Journal.record = _die

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""

# 只让同一个新工程中的一个成员写入失败，其余成员正常；用于拆分重试回归。
FAIL_ONE_MEMBER_WRITE = """
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import cursor_source
import deepseek_core as core

bad = core.identity(
    cursor_source.IDENTITY_ROOT, "33333333-3333-4333-8333-333333333333"
)
_write_document = core.write_search_document


def _fail_one_member(db, row, agent):
    if row["targetId"] == bad:
        raise OSError("injected write failure for one member")
    return _write_document(db, row, agent)


core.write_search_document = _fail_one_member

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""

# 缩短 SQLite 忙等待，用来模拟写锁被另一个连接占用时的暂时性失败。
LOCKED_APPLY = """
import contextlib
import os
import runpy
import sqlite3
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import deepseek_core as core


@contextlib.contextmanager
def _short_connect(path, writable=False):
    path = core.regular(path).resolve()
    db = sqlite3.connect(
        path.as_uri() + ("?mode=rw" if writable else "?mode=ro"),
        uri=True,
        timeout=0.2,
    )
    try:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        if not writable:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
        yield db
    finally:
        db.close()


core.connect = _short_connect

entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""


class MigrationCase(unittest.TestCase):
    """A throwaway store, transcripts whose workspace is pinned by an @
    reference, and the CLI as a child process."""

    maxDiff = None

    def setUp(self):
        if os.name == "nt":
            self.skipTest("these tests pin the workspace with a POSIX @ reference")
        self.tmp = Path(tempfile.mkdtemp(prefix="cursor-migration-test-"))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        if any(char.isspace() for char in str(self.tmp)):
            self.skipTest("the temp directory path contains whitespace")
        self.home = self.tmp / "home"
        self.index = self.home / ".cursor" / "cursor-history-index"
        self.index.mkdir(parents=True)
        self.data = self.tmp / "data" / ".minimax"
        self.database = self.data / "v2" / "sqlite" / "runtime-state.sqlite"
        self.database.parent.mkdir(parents=True)
        self.scan = self.tmp / "scan"
        self.scan.mkdir()
        self.projects = self.tmp / "projects"
        self.reports = self.tmp / "reports"
        self.reports.mkdir()
        self.alpha = self.projects / "alpha"
        self.beta = self.projects / "beta"
        self.seed_workspace = self.projects / "seed"
        for directory in (self.alpha, self.beta, self.seed_workspace):
            directory.mkdir(parents=True)
        self._build_store()
        self.baseline = self.counts()
        self.sources = {
            ALPHA: self._transcript(ALPHA, self.alpha),
            BETA: self._transcript(BETA, self.beta),
        }

    # --- the throwaway store -------------------------------------------------

    def _build_store(self):
        db = sqlite3.connect(str(self.database))
        try:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA foreign_keys=ON")
            for statement in SCHEMA:
                try:
                    db.execute(statement)
                except sqlite3.OperationalError as error:
                    if "fts5" in str(error).lower():
                        self.skipTest("this SQLite build has no FTS5")
                    raise
            record = {
                "sessionId": SEED,
                "agentName": AGENT,
                "workspaceDir": str(self.seed_workspace),
                "runtime": "pi-agent",
                "sessionType": "branch",
                "sessionKind": "conversation",
                "status": "idle",
                "title": "seed",
                "createdAtMs": 1,
                "updatedAtMs": 1,
                "appMode": "coding",
                "sessionDataVersion": 4,
                "sessionOrigin": "local-runtime",
                "origin": "user",
            }
            db.execute(
                "INSERT INTO local_runtime_sessions("
                "session_id,record_json,updated_at_ms,columnar_version,agent_name,"
                "runtime,session_type,status,archived,visibility,session_kind,"
                "purpose,purpose_kind,workspace_dir,project_workspace_dir,"
                "is_default_workspace,title,created_at_ms,extra_data_json)"
                " VALUES (?,?,?,3,?,?,?,?,0,'visible','conversation',NULL,'',?,?,0,?,?,?)",
                (
                    SEED,
                    json.dumps(record),
                    1,
                    AGENT,
                    "pi-agent",
                    "branch",
                    "idle",
                    str(self.seed_workspace),
                    str(self.seed_workspace),
                    "seed",
                    1,
                    "{}",
                ),
            )
            db.commit()
        finally:
            db.close()

    def _transcript(self, session_id, workspace, reference=True):
        """A transcript under a project folder name that encodes no path, so the
        workspace is decided by the @ reference, or by the fallback index."""
        folder = "zz" + session_id.replace("-", "")
        directory = self.scan / folder / "agent-transcripts" / session_id
        directory.mkdir(parents=True)
        question = "<user_query>请说明这个目录里的内容</user_query>"
        if reference:
            question = "<user_query>请说明 @" + str(workspace) + " 目录里的内容</user_query>"
        rows = [
            {
                "role": "user",
                "message": {
                    "role": "user",
                    "content": [{"type": "text", "text": question}],
                },
            },
            {
                "role": "assistant",
                "message": {
                    "role": "assistant",
                    "content": [{"type": "text", "text": "目录里有一个文件。"}],
                },
            },
        ]
        path = directory / (session_id + ".jsonl")
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
        return path

    # --- running the CLI -----------------------------------------------------

    def flags(self):
        return [
            "--data-dir",
            str(self.data),
            "--scan-dir",
            str(self.scan),
            "--agent",
            AGENT,
        ]

    def _env(self):
        env = dict(os.environ)
        env["HOME"] = str(self.home)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        return env

    def run_cli(self, *args, expect=0):
        proc = subprocess.run(
            [sys.executable, "-B", str(ENTRY), *args],
            capture_output=True,
            text=True,
            env=self._env(),
            cwd=str(self.tmp),
        )
        self.assertEqual(proc.returncode, expect, proc.stdout + proc.stderr)
        return proc

    def run_crash(self, source, *args):
        runner = self.tmp / "crash.py"
        runner.write_text(source, encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, "-B", str(runner), str(SCRIPTS), *args],
            capture_output=True,
            text=True,
            env=self._env(),
            cwd=str(self.tmp),
        )
        self.assertEqual(proc.returncode, 70, proc.stdout + proc.stderr)
        return proc

    def plan(self, *sources, name, expect=0):
        path = self.reports / name
        args = ["plan"]
        for source in sources:
            args += ["--path", str(source)]
        args += ["--report", str(path)]
        self.run_cli(*args, *self.flags(), expect=expect)
        return path, self.load(path)

    # --- reading the result --------------------------------------------------

    def load(self, path):
        return json.loads(Path(path).read_text(encoding="utf-8"))

    def result(self, proc):
        return json.loads(proc.stdout.strip().splitlines()[-1])

    def by_source(self, report):
        """Entries of a report by source id; an entry that failed before it was
        identified carries none, so its transcript file name stands in."""
        return {
            entry.get("sourceId") or Path(entry["sourcePath"]).stem: entry
            for entry in report["sessions"]
        }

    def counts(self):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            return {
                table: db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
                for table in (
                    "local_runtime_sessions",
                    "local_runtime_message_rows",
                    "local_runtime_projects",
                    "local_runtime_session_fts_keys",
                    "local_runtime_sessions_fts",
                    "local_runtime_pi_history_file_migrations",
                )
            }
        finally:
            db.close()

    def history_files(self):
        root = self.data / "v2" / "sessions"
        if not root.is_dir():
            return 0
        return sum(len(files) for _, _, files in os.walk(root))

    def _touch(self, path, seconds):
        info = os.stat(path)
        os.utime(path, (info.st_atime + seconds, info.st_mtime + seconds))

    def _session_row(self, session_id, columns):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            return db.execute(
                "SELECT " + columns + " FROM local_runtime_sessions WHERE session_id=?",
                (session_id,),
            ).fetchone()
        finally:
            db.close()


class RunnerCase(MigrationCase):
    """Runs a patched runner script in a child process and returns its result."""

    def run_runner(self, source, *args):
        runner = self.tmp / "runner.py"
        runner.write_text(source, encoding="utf-8")
        return subprocess.run(
            [sys.executable, "-B", str(runner), str(SCRIPTS), *args],
            capture_output=True,
            text=True,
            env=self._env(),
            cwd=str(self.tmp),
        )


class InterruptedApplyTest(MigrationCase):
    def test_interrupted_after_commit_keeps_the_undo_link(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_crash(
            CRASH_AFTER_COMMIT, "apply", "--report", str(path), *self.flags()
        )
        crashed = self.load(path)
        self.assertEqual(
            [entry["status"] for entry in crashed["sessions"]], ["running", "running"]
        )
        self.assertEqual(crashed["batches"], [])
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)

        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"already-imported"}
        )
        self.assertEqual(len(resumed["batches"]), 1)
        batch = resumed["batches"][0]
        self.assertTrue(os.path.isfile(batch["undo"]))
        self.assertEqual(sorted(batch["sourceIds"]), sorted([ALPHA, BETA]))

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_interrupted_before_commit_imports_again(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_crash(
            CRASH_BEFORE_COMMIT, "apply", "--report", str(path), *self.flags()
        )
        crashed = self.load(path)
        self.assertEqual(
            [entry["status"] for entry in crashed["sessions"]], ["running", "running"]
        )
        self.assertEqual(self.counts(), self.baseline)

        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual({entry["status"] for entry in resumed["sessions"]}, {"imported"})
        self.assertEqual(resumed["batches"][0]["status"], "imported")

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_a_journal_that_never_got_marked_committed_can_still_be_undone(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_crash(
            CRASH_BEFORE_READBACK, "apply", "--report", str(path), *self.flags()
        )
        journals = sorted((self.data / "cursor-migration").glob("*/undo.json"))
        self.assertEqual(len(journals), 1)
        journal = json.loads(journals[0].read_text(encoding="utf-8"))
        self.assertEqual({entry["status"] for entry in journal["sessions"]}, {"pending"})

        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(len(resumed["batches"]), 1)
        self.assertEqual(
            os.path.realpath(resumed["batches"][0]["undo"]),
            os.path.realpath(str(journals[0])),
        )
        # No --force: the baseline recorded inside the write transaction is
        # verified, so a batch that never got its read-back is still undoable.
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_a_stale_report_marks_already_imported_without_taking_the_undo_link(self):
        stale_path, stale = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="stale.json"
        )
        fresh_path, fresh = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="fresh.json"
        )
        self.run_cli("apply", "--report", str(fresh_path), *self.flags())

        self.run_cli("apply", "--report", str(stale_path), *self.flags())
        again = self.load(stale_path)
        self.assertEqual(again["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in again["sessions"]}, {"already-imported"}
        )
        # The batch belongs to the other report: this one must not claim it.
        self.assertEqual(again["batches"], [])
        refused = self.run_cli(
            "undo", "--report", str(stale_path), *self.flags(), expect=1
        )
        error = json.loads((refused.stderr or refused.stdout).strip().splitlines()[-1])
        self.assertIn("没有可撤销的导入", error["error"])

        self.run_cli("undo", "--report", str(fresh_path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class PlanCheckTest(MigrationCase):
    def test_apply_stops_an_entry_whose_approved_plan_no_longer_matches(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        targets = {
            entry["sourceId"]: entry["plan"]["targetId"] for entry in report["sessions"]
        }
        self._touch(self.sources[ALPHA], 60)

        self.run_cli("apply", "--report", str(path), *self.flags(), expect=2)
        after = self.load(path)
        entries = self.by_source(after)
        self.assertEqual(entries[ALPHA]["status"], "failed")
        self.assertIn("重新扫描", entries[ALPHA]["error"])
        self.assertEqual(entries[BETA]["status"], "imported")
        self.assertIsNone(self._session_row(targets[ALPHA], "session_id"))

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_an_imported_session_is_located_by_its_saved_history_dir(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_cli("apply", "--report", str(path), *self.flags())
        saved = {
            entry["sourceId"]: entry["plan"]["historyRelativeDir"]
            for entry in self.load(path)["sessions"]
        }
        for source in self.sources.values():
            self._touch(source, 120)

        again_path, again = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="again.json"
        )
        self.assertEqual(
            {entry["status"] for entry in again["sessions"]}, {"already-imported"}
        )
        for entry in again["sessions"]:
            self.assertEqual(
                entry["plan"]["historyRelativeDir"], saved[entry["sourceId"]]
            )

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_a_missing_fallback_workspace_only_fails_the_entry_that_needs_it(self):
        loose = self._transcript(LOOSE, None, reference=False)
        self.index.rmdir()

        # One entry cannot be imported, so scan and plan are not clean runs:
        # both report it with exit code 2, as the table in SKILL.md does.
        listed = self.result(self.run_cli("scan", *self.flags(), expect=2))
        entries = {entry["sourceId"]: entry for entry in listed["sessions"]}
        self.assertEqual(entries[LOOSE]["status"], "incompatible")
        self.assertIn("Missing workspace directory", entries[LOOSE]["error"])
        self.assertEqual(entries[ALPHA]["status"], "new")
        self.assertEqual(entries[BETA]["status"], "new")

        path, report = self.plan(
            loose, self.sources[ALPHA], name="plan.json", expect=2
        )
        planned = self.by_source(report)
        self.assertEqual(planned[LOOSE]["status"], "incompatible")
        self.assertEqual(planned[ALPHA]["status"], "ready")

        self.index.mkdir()
        path, report = self.plan(loose, self.sources[ALPHA], name="plan2.json")
        planned = self.by_source(report)
        self.assertEqual(planned[LOOSE]["status"], "ready")
        self.assertEqual(
            planned[LOOSE]["plan"]["workspace"], os.path.realpath(str(self.index))
        )


class UndoSafetyTest(MigrationCase):
    def test_undo_refuses_a_session_that_was_continued(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_cli("apply", "--report", str(path), *self.flags())
        target = report["sessions"][0]["plan"]["targetId"]
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "INSERT INTO local_runtime_message_rows("
                "session_id,msg_id,role,turn_id,source,created_at_ms,data_json)"
                " VALUES (?,?,?,?,?,?,?)",
                (target, "msg-continued", "user", "turn-continued", "desktop", 2, "{}"),
            )
            db.commit()
        finally:
            db.close()

        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=3)
        self.assertIn(target, refused.stderr)
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)

        self.run_cli("undo", "--report", str(path), "--force", *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_undo_keeps_a_project_folder_the_user_customised(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target = report["sessions"][0]["plan"]["targetId"]
        db = sqlite3.connect(str(self.database))
        try:
            project_id = db.execute(
                "SELECT project_id FROM local_runtime_sessions WHERE session_id=?",
                (target,),
            ).fetchone()[0]
            db.execute(
                "UPDATE local_runtime_projects SET pinned=1 WHERE project_id=?",
                (project_id,),
            )
            db.commit()
        finally:
            db.close()

        proc = self.run_cli("undo", "--report", str(path), *self.flags())
        warnings = self.result(proc)["runs"][0]["warnings"]
        self.assertTrue(
            any("customised" in warning for warning in warnings), warnings
        )
        self.assertIsNone(self._session_row(target, "session_id"))
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            project = db.execute(
                "SELECT pinned FROM local_runtime_projects WHERE project_id=?",
                (project_id,),
            ).fetchone()
        finally:
            db.close()
        self.assertEqual(project, (1,))


class ProjectSelectionTest(MigrationCase):
    def test_import_reuses_the_project_folder_standing_at_the_directory(self):
        workspace = self.projects / "gamma"
        workspace.mkdir()
        link = self.tmp / "gamma-link"
        try:
            link.symlink_to(workspace, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest("symlinks are not available here: " + str(error))
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "INSERT INTO local_runtime_projects("
                "project_kind,workspace_dir,created_at_ms,updated_at_ms)"
                " VALUES ('workspace',?,?,?)",
                (str(link), 5, 5),
            )
            db.commit()
            project_id = db.execute(
                "SELECT project_id FROM local_runtime_projects WHERE workspace_dir=?",
                (str(link),),
            ).fetchone()[0]
        finally:
            db.close()
        before = self.counts()

        source = self._transcript(GAMMA, workspace)
        path, report = self.plan(source, name="gamma.json")
        entry = report["sessions"][0]
        self.assertEqual(entry["status"], "ready", entry.get("error"))
        self.assertEqual(entry["plan"]["workspace"], str(link))

        self.run_cli("apply", "--report", str(path), *self.flags())
        row = self._session_row(
            entry["plan"]["targetId"],
            "project_id,workspace_dir,project_workspace_dir",
        )
        self.assertEqual(row, (project_id, str(link), str(link)))
        after = self.counts()
        self.assertEqual(
            after["local_runtime_projects"], before["local_runtime_projects"]
        )

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), before)
        self.assertEqual(self.history_files(), 0)


class SearchIndexTest(MigrationCase):
    """The index rows follow the session row: same rowid, current fields."""

    def _terms(self, value):
        return " ".join(
            "c" + format(ord(char), "x")
            for char in unicodedata.normalize("NFKC", value or "").strip().lower()
        )

    def _index_row(self, session_id):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            key = db.execute(
                "SELECT fts_rowid FROM local_runtime_session_fts_keys WHERE session_id=?",
                (session_id,),
            ).fetchone()[0]
            index = db.execute(
                "SELECT title_terms,workspace_dir_terms,purpose_terms,status_terms,"
                "session_type_terms FROM local_runtime_sessions_fts WHERE rowid=?",
                (key,),
            ).fetchone()
            session = db.execute(
                "SELECT title,workspace_dir,purpose,status,session_type"
                " FROM local_runtime_sessions WHERE session_id=?",
                (session_id,),
            ).fetchone()
        finally:
            db.close()
        return key, index, session

    def _assert_index_matches_row(self, session_id, key):
        found_key, index, session = self._index_row(session_id)
        self.assertEqual(found_key, key)
        for term, value in zip(index, session):
            self.assertEqual(term, self._terms(value))

    def test_repair_rewrites_the_search_document_of_a_fixed_session(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target = report["sessions"][0]["plan"]["targetId"]
        key, _, _ = self._index_row(target)
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET title=?,"
                " extra_data_json=json_set(extra_data_json,'$.sessionOrigin','bogus')"
                " WHERE session_id=?",
                ("<user_query>坏标题</user_query>", target),
            )
            db.commit()
        finally:
            db.close()

        self.run_cli("repair", "--apply", *self.flags())
        _, _, session = self._index_row(target)
        self.assertNotIn("<user_query>", session[0])
        self.assertTrue(session[0])
        self._assert_index_matches_row(target, key)

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_regroup_rewrites_the_search_document_of_a_moved_session(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target = report["sessions"][0]["plan"]["targetId"]
        key, _, _ = self._index_row(target)
        index_dir = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET workspace_dir=?,"
                " project_workspace_dir=?,"
                " record_json=json_set(record_json,'$.workspaceDir',?)"
                " WHERE session_id=?",
                (index_dir, index_dir, index_dir, target),
            )
            db.commit()
        finally:
            db.close()

        preview = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(preview["movable"], 1)
        rollback = self.reports / "regroup.json"
        self.run_cli("regroup", "--apply", "--rollback", str(rollback), *self.flags())
        _, _, session = self._index_row(target)
        self.assertEqual(session[1], alpha)
        self._assert_index_matches_row(target, key)

        self.run_cli(
            "regroup", "--restore", "--rollback", str(rollback), *self.flags()
        )
        _, _, session = self._index_row(target)
        self.assertEqual(session[1], index_dir)
        self._assert_index_matches_row(target, key)

        # The folder the manual move created is not part of the import journal.
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "DELETE FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (index_dir,),
            )
            db.commit()
        finally:
            db.close()
        # 回滚分组时同步刷新了导入撤销基线：这条会话只被改过本插件自己会写的
        # 字段，所以撤销不再需要 --force。
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertIsNone(self._session_row(target, "session_id"))
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


TEAM_A = "55555555-5555-4555-8555-555555555555"
TEAM_B = "66666666-6666-4666-8666-666666666666"


class SplitRetryTest(RunnerCase):
    def test_split_retry_reuses_a_project_created_by_an_earlier_member(self):
        team = self.projects / "team"
        team.mkdir()
        first = self._transcript(TEAM_A, team)
        gamma = self._transcript(GAMMA, team)
        second = self._transcript(TEAM_B, team)
        path, report = self.plan(first, gamma, second, name="plan.json")

        proc = self.run_runner(
            FAIL_ONE_MEMBER_WRITE, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        after = self.load(path)
        entries = self.by_source(after)
        self.assertEqual(after["state"], "completed-with-errors")
        self.assertEqual(entries[TEAM_A]["status"], "imported")
        self.assertEqual(entries[GAMMA]["status"], "failed")
        self.assertIn("injected write failure", entries[GAMMA]["error"])
        # 同批后面的正常成员必须能采用前一个成员重试时新建的项目。
        self.assertEqual(entries[TEAM_B]["status"], "imported")
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertEqual(
            self.counts()["local_runtime_projects"],
            self.baseline["local_runtime_projects"] + 1,
        )
        workspace = entries[TEAM_A]["plan"]["workspace"]
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            projects = db.execute(
                "SELECT COUNT(*) FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (workspace,),
            ).fetchone()[0]
        finally:
            db.close()
        self.assertEqual(projects, 1)
        self.assertEqual(len(after["batches"]), 2)
        for batch in after["batches"]:
            self.assertTrue(os.path.isfile(batch["undo"]), batch)
            self.assertEqual(batch["status"], "imported")

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class CrossReportRecoveryTest(RunnerCase):
    def test_recovery_does_not_move_another_reports_uncommitted_directories(self):
        path_a, _ = self.plan(self.sources[ALPHA], self.sources[BETA], name="a.json")
        path_b, _ = self.plan(self.sources[ALPHA], self.sources[BETA], name="b.json")

        # A 在写入前中断：报告里留下 running 与 A 的归属标识，磁盘上没有目录。
        self.run_crash(
            CRASH_BEFORE_COMMIT, "apply", "--report", str(path_a), *self.flags()
        )
        crashed_a = self.load(path_a)
        self.assertEqual(
            [entry["status"] for entry in crashed_a["sessions"]], ["running", "running"]
        )
        self.assertEqual(crashed_a["batches"], [])
        self.assertEqual(self.history_files(), 0)

        # B 在数据库提交前中断：历史目录已落盘并带 B 的归属标记。
        self.run_crash(
            CRASH_BEFORE_DB_COMMIT, "apply", "--report", str(path_b), *self.flags()
        )
        crashed_b = self.load(path_b)
        self.assertEqual(
            [entry["status"] for entry in crashed_b["sessions"]], ["running", "running"]
        )
        self.assertEqual(crashed_b["batches"], [])
        self.assertEqual(self.counts(), self.baseline)
        relatives = {
            entry["sourceId"]: entry["plan"]["historyRelativeDir"]
            for entry in crashed_b["sessions"]
        }
        directories = [
            self.data / "v2" / "sessions" / relative
            for relative in relatives.values()
        ]
        for directory in directories:
            self.assertTrue((directory / "cursor-migration.json").is_file())
            self.assertTrue((directory / "messages.jsonl").is_file())

        # 恢复 A：同源另一份报告的目录归属不一致，必须保持原样并报告。
        refused = self.run_cli(
            "apply", "--report", str(path_a), *self.flags(), expect=1
        )
        error = json.loads((refused.stderr or refused.stdout).strip().splitlines()[-1])
        self.assertIn("未改动磁盘", error["error"])
        self.assertIn("归属", error["error"])
        for directory in directories:
            self.assertTrue((directory / "cursor-migration.json").is_file())
            self.assertTrue((directory / "messages.jsonl").is_file())
        lock = self.data / "zcode-migration"
        self.assertEqual(list(lock.glob("recovered-*")) if lock.is_dir() else [], [])
        again_a = self.load(path_a)
        self.assertEqual(
            [entry["status"] for entry in again_a["sessions"]], ["running", "running"]
        )
        self.assertEqual(again_a["batches"], [])
        self.assertEqual(self.counts(), self.baseline)

        # 恢复 B：归属一致，隔离自己的目录后重新导入成功。
        self.run_cli("apply", "--report", str(path_b), *self.flags())
        resumed_b = self.load(path_b)
        self.assertEqual(resumed_b["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed_b["sessions"]}, {"imported"}
        )
        self.assertEqual(resumed_b["batches"][0]["status"], "imported")
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        for entry in resumed_b["sessions"]:
            self.assertEqual(len(entry["recoveredDirectories"]), 1)

        self.run_cli("undo", "--report", str(path_b), *self.flags())
        self.assertEqual(self.load(path_b)["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class WriteLockRetryTest(RunnerCase):
    def test_a_write_lock_failure_keeps_the_entry_pending_for_the_same_report(self):
        path, _ = self.plan(self.sources[ALPHA], self.sources[BETA], name="plan.json")
        holder = sqlite3.connect(str(self.database), isolation_level=None)
        self.addCleanup(holder.close)
        holder.execute("BEGIN IMMEDIATE")
        try:
            proc = self.run_runner(
                LOCKED_APPLY, "apply", "--report", str(path), *self.flags()
            )
        finally:
            holder.execute("ROLLBACK")
            holder.close()
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        locked = self.load(path)
        self.assertEqual(locked["state"], "completed-with-errors")
        self.assertEqual(
            [entry["status"] for entry in locked["sessions"]], ["ready", "ready"]
        )
        for entry in locked["sessions"]:
            self.assertIn("locked", entry["error"].lower())
            self.assertNotIn("attemptId", entry)
            self.assertNotIn("undoRun", entry)
        self.assertEqual(locked["batches"], [])
        self.assertEqual(self.counts(), self.baseline)

        # 释放写锁后，用原报告重试：指纹与计划校验不变，条目被重新处理。
        proc = self.run_cli("apply", "--report", str(path), *self.flags())
        self.assertEqual(self.result(proc)["status"], "completed")
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"imported"}
        )
        for entry in resumed["sessions"]:
            self.assertNotIn("error", entry)
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertEqual(len(resumed["batches"]), 1)

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
