#!/usr/bin/env python3
"""Regression tests for cursor_source path resolution: ambiguous mounted-volume
paths must become an error instead of falling back to a parent directory or the
history index, and the missing-project fallback may only keep a continuous prefix
of the original path.

Run from anywhere:

    python3 -B tests/test_source_paths.py

Every test builds its throwaway files, fake volume roots and store under the
system temp directory and removes them afterwards. Nothing under the real home
or data directories is read or written, and no bytecode is left in the package.
"""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "miniapp" / "python"
sys.dont_write_bytecode = True
sys.path.insert(0, str(SCRIPTS))

import cursor_source as cs  # noqa: E402

AGENT = "mavis"
AMBIGUOUS_MESSAGE = "路径在多个卷上同时存在，无法确定工作目录："

# Minimal read-only target schema: enough for check_target(), scan() and
# preview()/plan() to run without writing anything.
SCHEMA = (
    """CREATE TABLE local_runtime_pi_history_file_migrations (
        session_id TEXT PRIMARY KEY,
        migrated_at_ms INTEGER NOT NULL,
        source TEXT NOT NULL,
        message_count INTEGER NOT NULL,
        target_revision TEXT NOT NULL
    )""",
    """CREATE TABLE local_runtime_sessions (
        session_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        columnar_version INTEGER NOT NULL DEFAULT 0,
        agent_name TEXT,
        runtime TEXT,
        session_type TEXT,
        status TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        visibility TEXT NOT NULL DEFAULT 'visible',
        session_kind TEXT NOT NULL DEFAULT 'unknown',
        purpose TEXT,
        purpose_kind TEXT NOT NULL DEFAULT '',
        workspace_dir TEXT,
        project_workspace_dir TEXT,
        is_default_workspace INTEGER NOT NULL DEFAULT 0,
        title TEXT,
        created_at_ms INTEGER,
        extra_data_json TEXT NOT NULL DEFAULT '{}',
        project_id INTEGER,
        history_relative_dir TEXT
    )""",
    """CREATE TABLE local_runtime_message_rows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        msg_id TEXT NOT NULL,
        role TEXT,
        turn_id TEXT,
        source TEXT,
        created_at_ms INTEGER NOT NULL,
        data_json TEXT NOT NULL
    )""",
    """CREATE TABLE local_runtime_projects (
        project_id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_kind TEXT NOT NULL,
        workspace_dir TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        extra_data_json TEXT NOT NULL DEFAULT '{}'
    )""",
    """CREATE TABLE local_runtime_session_fts_keys (
        fts_rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL
    )""",
    """CREATE TABLE local_runtime_sessions_fts (
        session_id TEXT,
        session_id_terms TEXT,
        agent_name_terms TEXT,
        title_terms TEXT,
        workspace_dir_terms TEXT,
        purpose_terms TEXT,
        status_terms TEXT,
        session_type_terms TEXT
    )""",
)

# Child runner that pins the fake volume roots before the CLI imports its
# modules, so scan/plan run with the same monkeypatched roots as the in-process
# tests while every other contract stays the real CLI.
RUNNER = """import json
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import cursor_source as cs

cs._volume_roots_cache = json.loads(os.environ["TEST_VOLUME_ROOTS"])

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""


def _folder_name(path):
    """The Cursor project folder name that encodes path, the way Cursor writes
    it: every path component folded and joined with '-'."""
    parts = [part for part in os.path.realpath(str(path)).split(os.sep) if part]
    folded = [cs._fold(part) for part in parts]
    return "-".join(part for part in folded if part)


class SourcePathsCase(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        if os.name == "nt":
            self.skipTest("fake volume roots and POSIX paths are exercised here")
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="cursor-source-paths-")))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        if any(char.isspace() for char in str(self.tmp)):
            self.skipTest("the temp directory path contains whitespace")
        self.home = self.tmp / "home"
        self.index = self.home / ".cursor" / "cursor-history-index"
        self.index.mkdir(parents=True)
        self.scan = self.tmp / "scan"
        self.scan.mkdir()
        self.reports = self.tmp / "reports"
        self.reports.mkdir()
        self.data = self.tmp / "data" / ".minimax"
        self.database = self.data / "v2" / "sqlite" / "runtime-state.sqlite"
        self.database.parent.mkdir(parents=True)
        self._build_store()

        self._saved_home = os.environ.get("HOME")
        os.environ["HOME"] = str(self.home)
        self._saved_scan_dir = cs._scan_dir
        self._saved_volumes = cs._volume_roots_cache
        cs._scan_dir = ""
        cs._volume_roots_cache = None
        cs._project_cache.clear()
        cs._attachment_cache.clear()
        self.addCleanup(self._restore_module_state)

    def _restore_module_state(self):
        cs._project_cache.clear()
        cs._attachment_cache.clear()
        cs._scan_dir = self._saved_scan_dir
        cs._volume_roots_cache = self._saved_volumes
        if self._saved_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = self._saved_home

    # --- helpers ------------------------------------------------------------

    def _build_store(self):
        db = sqlite3.connect(str(self.database))
        try:
            for statement in SCHEMA:
                db.execute(statement)
            seed_workspace = str(self.tmp / "seed")
            os.makedirs(seed_workspace, exist_ok=True)
            db.execute(
                "INSERT INTO local_runtime_sessions("
                "session_id,record_json,updated_at_ms,columnar_version,agent_name,"
                "runtime,session_type,status,archived,visibility,session_kind,"
                "workspace_dir,project_workspace_dir,is_default_workspace,title,"
                "created_at_ms,extra_data_json)"
                " VALUES (?,?,?,3,?,?,?,?,0,'visible','conversation',?,?,0,?,?,?)",
                (
                    "seed-session",
                    "{}",
                    1,
                    AGENT,
                    "pi-agent",
                    "branch",
                    "idle",
                    seed_workspace,
                    seed_workspace,
                    "seed",
                    1,
                    "{}",
                ),
            )
            db.commit()
        finally:
            db.close()

    def _transcript(self, folder, stem, question):
        directory = self.scan / folder / "agent-transcripts" / stem
        directory.mkdir(parents=True)
        rows = [
            {
                "role": "user",
                "message": {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "<user_query>" + question + "</user_query>"}
                    ],
                },
            },
            {
                "role": "assistant",
                "message": {
                    "role": "assistant",
                    "content": [{"type": "text", "text": "已查看。"}],
                },
            },
        ]
        path = directory / (stem + ".jsonl")
        with open(str(path), "w", encoding="utf-8", newline="\n") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
        cs.set_scan_dir(str(self.scan))
        return path

    def _ambiguous_path(self):
        """A path that is absent locally while its local parent exists, and
        that exists as a directory under two distinct fake volume roots."""
        local_parent = self.tmp / "local" / "parent"
        local_parent.mkdir(parents=True)
        path = str(local_parent / "child")
        self.assertFalse(os.path.exists(path))
        self.assertTrue(os.path.isdir(local_parent))
        vol_a = self.tmp / "volA"
        vol_b = self.tmp / "volB"
        vol_a.mkdir()
        vol_b.mkdir()
        candidates = [str(vol_a) + path, str(vol_b) + path]
        for candidate in candidates:
            os.makedirs(candidate)
        cs._volume_roots_cache = [str(vol_a), str(vol_b)]
        cs._project_cache.clear()
        cs._attachment_cache.clear()
        return path, str(local_parent), candidates

    def _run_cli(self, *args):
        runner = self.tmp / "runner.py"
        runner.write_text(RUNNER, encoding="utf-8")
        env = dict(os.environ)
        env["HOME"] = str(self.home)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["TEST_VOLUME_ROOTS"] = json.dumps(list(cs._volume_roots_cache or []))
        proc = subprocess.run(
            [sys.executable, "-B", str(runner), str(SCRIPTS), *args],
            capture_output=True,
            text=True,
            env=env,
            cwd=str(self.tmp),
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        return json.loads(proc.stdout.strip().splitlines()[-1])

    # --- review 6: ambiguity is an error, never a parent fallback -----------

    def test_volume_resolution_separates_missing_from_ambiguous(self):
        path, parent, candidates = self._ambiguous_path()
        self.assertEqual(cs.volume_candidates(path), candidates)
        self.assertEqual(cs.volume_resolution(path), ("", "ambiguous"))
        # The existing string contract of unique_volume_path is unchanged.
        self.assertEqual(cs.unique_volume_path(path), "")
        missing = str(self.tmp / "local" / "parent" / "absent")
        self.assertEqual(cs.volume_resolution(missing), ("", "missing"))
        self.assertEqual(cs.volume_candidates(missing), [])
        self.assertEqual(cs.unique_volume_path(missing), "")
        with self.assertRaises(cs.AmbiguousPathError) as caught:
            cs._existing(path)
        error = caught.exception
        self.assertIsInstance(error, ValueError)
        self.assertEqual(error.path, path)
        self.assertEqual(error.candidates, candidates)
        self.assertIn(AMBIGUOUS_MESSAGE, str(error))
        self.assertIn(path, str(error))

    def test_ambiguous_reference_raises_instead_of_parent_fallback(self):
        path, parent, candidates = self._ambiguous_path()
        # allow_parent=True used to fall back to the existing local parent here.
        with self.assertRaises(cs.AmbiguousPathError) as caught:
            cs._reference_dir(path, True)
        self.assertEqual(caught.exception.path, path)
        self.assertEqual(caught.exception.candidates, candidates)
        text = "请说明 @" + path + " 目录里的内容"
        with self.assertRaises(cs.AmbiguousPathError) as caught:
            cs.attachment_dir_text(text)
        self.assertEqual(caught.exception.candidates, candidates)

        transcript = self._transcript(
            "nopath0001", "ambig0001", text
        )
        for call in (
            lambda: cs._resolve_reference(path),
            lambda: cs.attachment_dir(str(transcript)),
            lambda: cs.target_workspace(str(transcript)),
            lambda: cs.summarize(str(transcript)),
            lambda: cs.build_item(str(transcript)),
        ):
            with self.assertRaises(cs.AmbiguousPathError) as raised:
                call()
            self.assertEqual(raised.exception.path, path)
            self.assertEqual(raised.exception.candidates, candidates)
            self.assertNotEqual(parent, raised.exception.path)
        # The failing lookup must not poison the cache with an empty directory.
        self.assertNotIn(str(transcript), cs._attachment_cache)

    def test_a_path_that_exists_as_written_is_never_ambiguous(self):
        """A reference that names a directory which exists here is that
        directory, even when other volumes hold a copy of the same path: only
        a path that has to be relocated can be in doubt."""
        local_parent = self.tmp / "existing" / "parent"
        local_parent.mkdir(parents=True)
        path = str(local_parent / "child")
        os.makedirs(path)
        vol_a = self.tmp / "existing-volA"
        vol_b = self.tmp / "existing-volB"
        vol_a.mkdir()
        vol_b.mkdir()
        for volume in (vol_a, vol_b):
            os.makedirs(str(volume) + path)
        cs._volume_roots_cache = [str(vol_a), str(vol_b)]
        self.assertEqual(cs.volume_resolution(path), (path, "found"))
        self.assertEqual(cs.unique_volume_path(path), path)
        self.assertEqual(cs._existing(path), path)
        self.assertEqual(
            cs._reference_dir(path, False), os.path.realpath(path)
        )
        text = "请说明 @" + path + " 目录里的内容"
        self.assertEqual(
            cs.attachment_dir_text(text), os.path.realpath(path)
        )

    def test_a_single_volume_candidate_still_resolves(self):
        local_parent = self.tmp / "single" / "parent"
        local_parent.mkdir(parents=True)
        path = str(local_parent / "child")
        vol_a = self.tmp / "single-vol"
        vol_a.mkdir()
        candidate = str(vol_a) + path
        os.makedirs(candidate)
        cs._volume_roots_cache = [str(vol_a)]
        self.assertEqual(cs.volume_resolution(path), (candidate, "found"))
        self.assertEqual(cs.unique_volume_path(path), candidate)
        self.assertEqual(cs._existing(path), candidate)

    # --- review 7: ambiguity reaches scan/plan as an entry-level error ------

    def test_scan_and_plan_report_ambiguous_reference_as_entry_error(self):
        path, parent, candidates = self._ambiguous_path()
        transcript = self._transcript(
            "nopath0002",
            "ambig0002",
            "请说明 @" + path + " 目录里的内容",
        )
        flags = [
            "--data-dir",
            str(self.data),
            "--scan-dir",
            str(self.scan),
            "--agent",
            AGENT,
        ]
        scanned = self._run_cli("scan", *flags)
        self.assertEqual(scanned["errors"], [{
            "sourcePath": os.path.abspath(str(transcript)),
            "error": AMBIGUOUS_MESSAGE + path,
        }])
        self.assertEqual(scanned["sessions"], [])
        self.assertFalse(
            any(
                entry.get("targetWorkspace") == scanned["workspace"]
                for entry in scanned["sessions"]
            )
        )
        self.assertEqual(scanned["workspace"], os.path.realpath(str(self.index)))

        report_path = self.reports / "ambiguous-plan.json"
        summary = self._run_cli(
            "plan",
            "--path",
            str(transcript),
            "--report",
            str(report_path),
            *flags
        )
        self.assertEqual(summary["counts"], {"incompatible": 1})
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertEqual(len(report["sessions"]), 1)
        entry = report["sessions"][0]
        self.assertEqual(entry["status"], "incompatible")
        self.assertEqual(entry["error"], AMBIGUOUS_MESSAGE + path)
        self.assertNotIn("plan", entry)
        self.assertNotEqual(entry.get("plan", {}).get("workspace"), str(self.index))

    # --- review 8: fallback is limited to a continuous path prefix ----------

    def test_deleted_middle_directory_does_not_land_in_sibling_project(self):
        tree = self.tmp / "workspace_tree"
        root = tree / "root"
        root.mkdir(parents=True)
        sibling_leaf = root / "leaf"
        sibling_leaf.mkdir()
        # Original path root/gone/leaf: the middle directory gone is deleted,
        # and root/leaf is a sibling project sharing the last segment's name.
        original = root / "gone" / "leaf"
        self.assertFalse(os.path.exists(str(original)))
        expected = os.path.realpath(str(root))
        sibling = os.path.realpath(str(sibling_leaf))
        name = _folder_name(original)

        # Grouping resolver: cursor_regroup uses project_dir(name).
        self.assertEqual(cs.project_dir(name), expected)
        self.assertNotEqual(cs.project_dir(name), sibling)

        cs._project_cache.clear()
        transcript = self._transcript(name, "regroup0001", "总结一下这个工程")
        self.assertEqual(cs.target_workspace(str(transcript)), expected)
        self.assertEqual(cs.summarize(str(transcript))["targetWorkspace"], expected)
        item = cs.build_item(str(transcript))
        self.assertEqual(item["session"]["directory"], expected)
        self.assertNotEqual(item["session"]["directory"], sibling)


if __name__ == "__main__":
    unittest.main(verbosity=2)
