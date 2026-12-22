#!/usr/bin/env python3
"""Regression tests for cursor_source path resolution: ambiguous mounted-volume
paths must become an error instead of falling back to a parent directory or the
history index, the missing-project fallback may only keep a continuous prefix of
the original path, the directory the user chose is never treated as a glob
pattern, a path that already names a mount point is re-based by the part below
it, and a Windows @ reference is recognised and parsed with its own separators.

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
HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import cursor_source as cs  # noqa: E402
import test_interrupted_apply as harness  # noqa: E402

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

    def _run_cli(self, *args, expect=0):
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
        self.assertEqual(proc.returncode, expect, proc.stdout + proc.stderr)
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
        # A transcript that could not be read makes the scan incomplete, and an
        # entry that cannot be planned makes the preview incomplete: both report
        # it with exit code 2, as the table in SKILL.md does.
        scanned = self._run_cli("scan", *flags, expect=2)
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
            expect=2,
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


class ScanRootGlobTest(unittest.TestCase):
    """The directory the user chose is escaped in the pattern and every match
    is checked again, so a directory nobody picked is never listed, counted or
    opened."""

    def setUp(self):
        if os.name == "nt":
            self.skipTest("POSIX directory names holding brackets are exercised here")
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="cursor-scan-root-")))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        self._saved_scan_dir = cs._scan_dir
        self.addCleanup(self._restore)
        cs._project_cache.clear()
        cs._attachment_cache.clear()

    def _restore(self):
        cs._scan_dir = self._saved_scan_dir
        cs._project_cache.clear()
        cs._attachment_cache.clear()

    def _transcript(self, root, folder, stem):
        directory = root / folder / "agent-transcripts" / stem
        directory.mkdir(parents=True)
        rows = [
            {
                "role": "user",
                "message": {
                    "role": "user",
                    "content": [{"type": "text", "text": "<user_query>你好</user_query>"}],
                },
            },
            {
                "role": "assistant",
                "message": {"role": "assistant", "content": [{"type": "text", "text": "已查看。"}]},
            },
        ]
        path = directory / (stem + ".jsonl")
        with open(str(path), "w", encoding="utf-8", newline="\n") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
        return path

    def test_a_bracketed_scan_root_never_matches_a_sibling_directory(self):
        chosen = self.tmp / "scan[1]"
        sibling = self.tmp / "scan1"
        chosen.mkdir()
        sibling.mkdir()
        mine = self._transcript(chosen, "proj", "aaa")
        self._transcript(sibling, "proj", "bbb")
        self._transcript(sibling, "other", "ccc")
        cs.set_scan_dir(str(chosen))

        self.assertEqual(cs.transcript_files(), [str(mine)])
        self.assertEqual(cs.transcript_count(str(chosen)), 1)
        self.assertEqual(cs.project_count(str(chosen)), 1)
        self.assertEqual(cs.describe(str(chosen))["transcripts"], 1)
        self.assertTrue(cs.is_transcript(str(mine)))
        self.assertFalse(cs.is_transcript(str(sibling / "proj" / "agent-transcripts" / "bbb" / "bbb.jsonl")))


class VolumeRenameTest(unittest.TestCase):
    """A path that already names a mount point is re-based by its part below
    that mount point, so a renamed volume is found; a path that starts at the
    system root keeps its whole path."""

    OLD = os.path.join(os.sep, "Volumes", "zz-old-volume-for-tests")

    def setUp(self):
        if os.name == "nt":
            self.skipTest("POSIX mount points are exercised here")
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="cursor-volume-rename-")))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        self._saved_volumes = cs._volume_roots_cache
        self.addCleanup(self._restore)
        cs._volume_roots_cache = []
        cs._project_cache.clear()
        cs._attachment_cache.clear()

    def _restore(self):
        cs._volume_roots_cache = self._saved_volumes
        cs._project_cache.clear()
        cs._attachment_cache.clear()

    def test_a_renamed_volume_is_found_below_the_new_mount_point(self):
        self.assertFalse(os.path.isdir(self.OLD))
        path = self.OLD + "/Users/me/proj"
        self.assertFalse(os.path.exists(path))
        root = self.tmp / "volNew"
        root.mkdir()
        expected = root / "Users" / "me" / "proj"
        expected.mkdir(parents=True)
        # The shape the old code looked for: the whole old path under the root.
        nested = root / "Volumes" / "zz-old-volume-for-tests" / "Users" / "me" / "proj"
        nested.mkdir(parents=True)
        cs._volume_roots_cache = [str(root)]

        self.assertEqual(cs.volume_candidates(path), [str(expected)])
        self.assertNotIn(str(nested), cs.volume_candidates(path))
        self.assertEqual(cs.volume_resolution(path), (str(expected), "found"))
        self.assertEqual(cs.unique_volume_path(path), str(expected))
        self.assertEqual(cs._existing(path), str(expected))

    def test_a_system_root_path_keeps_its_whole_path(self):
        path = str(self.tmp / "local" / "parent" / "child")
        self.assertFalse(os.path.exists(path))
        root = self.tmp / "volSys"
        root.mkdir()
        candidate = str(root) + path
        os.makedirs(candidate)
        cs._volume_roots_cache = [str(root)]
        self.assertEqual(cs.volume_candidates(path), [candidate])

    def test_a_path_on_a_still_mounted_volume_is_not_looked_for_elsewhere(self):
        try:
            names = sorted(os.listdir(os.path.join(os.sep, "Volumes")))
        except OSError:
            self.skipTest("this machine has no /Volumes directory")
        mounted = [
            name
            for name in names
            if os.path.isdir(os.path.join(os.sep, "Volumes", name))
        ]
        if not mounted:
            self.skipTest("no mounted volume to test with")
        path = os.path.join(
            os.sep, "Volumes", mounted[0], "zz-no-such-directory-for-tests", "proj"
        )
        if os.path.exists(path):
            self.skipTest("this machine really has that directory")
        root = self.tmp / "volOther"
        root.mkdir()
        (root / "zz-no-such-directory-for-tests" / "proj").mkdir(parents=True)
        cs._volume_roots_cache = [str(root)]
        self.assertEqual(cs.volume_candidates(path), [])


class WindowsReferenceTest(unittest.TestCase):
    """A Windows @ reference is recognised and parsed with its own separators.
    String rules only: nothing is looked up on this machine."""

    def test_drive_unc_and_posix_references_are_all_recognised(self):
        text = (
            "看 @C:\\work\\proj\\a.txt 还有 @\\\\server\\share\\work\\b.txt "
            "以及 @/Users/me/proj/c.txt"
        )
        chunks = list(cs._reference_chunks(text))
        self.assertEqual(len(chunks), 3)
        tokens = [token for chunk in chunks for token in cs._reference_tokens(chunk)]
        self.assertIn("C:\\work\\proj\\a.txt", tokens)
        self.assertIn("\\\\server\\share\\work\\b.txt", tokens)
        self.assertIn("/Users/me/proj/c.txt", tokens)

    def test_a_windows_reference_is_parsed_with_its_own_separators(self):
        self.assertEqual(
            cs._reference_parts("C:\\work\\proj\\a.txt"),
            ["C:", "work", "proj", "a.txt"],
        )
        self.assertEqual(
            cs._reference_parts("C:/work/proj/a.txt"),
            ["C:", "work", "proj", "a.txt"],
        )
        self.assertEqual(cs._reference_parent("C:\\work\\proj\\a.txt"), "C:\\work\\proj")
        self.assertEqual(
            cs._reference_parent("\\\\server\\share\\work\\a.txt"),
            "\\\\server\\share\\work",
        )
        self.assertEqual(cs._reference_parent("/Users/me/a.txt"), "/Users/me")
        self.assertGreaterEqual(
            len(cs._reference_parts("C:\\work\\proj\\a.txt")), cs.MIN_PARTS
        )

    def test_a_windows_reference_that_is_not_here_resolves_to_nothing(self):
        if os.name == "nt":
            self.skipTest("a Windows path may really exist there")
        self.assertEqual(cs._reference_dir("C:\\work\\proj\\a.txt", False), "")
        self.assertEqual(cs._reference_dir("C:\\work\\proj\\a.txt", True), "")


class ProjectNameLayoutTest(unittest.TestCase):
    """工程名只按转录布局解析：扫描根内按相对布局取第一层工程目录，扫描根之外
    的历史来源路径按最近的转录布局反推；扫描根或其祖先目录名恰好是
    agent-transcripts 时不能被误用，无法证明布局时返回空字符串。"""

    def setUp(self):
        if os.name == "nt":
            self.skipTest("POSIX 目录布局与软链接在这里验证")
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="cursor-project-name-")))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        if any(char.isspace() for char in str(self.tmp)):
            self.skipTest("the temp directory path contains whitespace")
        self.scan = self.tmp / "scan"
        self.scan.mkdir()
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

    def _write(self, root, folder, stem, question="你好"):
        directory = root / folder / "agent-transcripts" / stem
        directory.mkdir(parents=True, exist_ok=True)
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
                "message": {"role": "assistant", "content": [{"type": "text", "text": "已查看。"}]},
            },
        ]
        path = directory / (stem + ".jsonl")
        with open(str(path), "w", encoding="utf-8", newline="\n") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
        return path

    def test_scan_root_under_agent_transcripts_ancestor_keeps_first_level_project(self):
        ancestor = self.tmp / "agent-transcripts"
        root = ancestor / "scan-root"
        path = self._write(root, "proj-under-root", "ancestor01")
        cs.set_scan_dir(str(root))

        self.assertEqual(cs.project_name(str(path)), "proj-under-root")
        # 通过指向扫描根的软链接传入，也按 realpath 的相对布局解析。
        link = self.tmp / "scan-link"
        os.symlink(str(root), str(link))
        linked = link / "proj-under-root" / "agent-transcripts" / "ancestor01" / "ancestor01.jsonl"
        self.assertEqual(cs.project_name(str(linked)), "proj-under-root")
        # 扫描根自身和根内不符合转录布局的路径都不猜，也不回头使用祖先目录名。
        self.assertEqual(cs.project_name(str(root)), "")
        loose = root / "loose.jsonl"
        loose.write_text("", encoding="utf-8")
        self.assertEqual(cs.project_name(str(loose)), "")

    def test_saved_source_outside_scan_root_uses_nearest_transcript_layout(self):
        cs.set_scan_dir(str(self.scan))
        # 历史来源路径在扫描根之外，且它的祖先目录也叫 agent-transcripts：
        # 必须取最靠后的转录标记前一级目录，而不是第一个标记的上级。
        historical = (
            self.tmp
            / "agent-transcripts"
            / "old"
            / "old-proj"
            / "agent-transcripts"
            / "conv01"
            / "conv01.jsonl"
        )
        historical.parent.mkdir(parents=True)
        historical.write_text("", encoding="utf-8")
        self.assertEqual(cs.project_name(str(historical)), "old-proj")

        # 只有祖先目录叫 agent-transcripts、路径本身不是转录布局时不猜。
        loose = self.tmp / "agent-transcripts" / "loose.jsonl"
        loose.parent.mkdir(parents=True, exist_ok=True)
        loose.write_text("", encoding="utf-8")
        self.assertEqual(cs.project_name(str(loose)), "")
        note = self.tmp / "agent-transcripts" / "old" / "note.txt"
        note.parent.mkdir(parents=True, exist_ok=True)
        note.write_text("", encoding="utf-8")
        self.assertEqual(cs.project_name(str(note)), "")
        # 完全没有转录布局的路径返回空字符串。
        plain = self.tmp / "plain" / "x.jsonl"
        self.assertEqual(cs.project_name(str(plain)), "")


class ProjectNameAncestorEndToEndTest(harness.MigrationCase):
    """扫描根的祖先目录名为 agent-transcripts 时，扫描、预览和分组路径仍按
    扫描根下的第一层工程目录解析，不受祖先目录名影响。"""

    def setUp(self):
        super(ProjectNameAncestorEndToEndTest, self).setUp()
        self.ancestor = self.tmp / "agent-transcripts"
        self.hosted_scan = self.ancestor / "scan-root"
        self.hosted_scan.mkdir(parents=True)
        self.folder = _folder_name(self.alpha)
        self.transcript = self._named_transcript(
            self.hosted_scan, self.folder, "ancestor0001", "总结一下这个工程"
        )

    def _named_transcript(self, root, folder, stem, question):
        directory = root / folder / "agent-transcripts" / stem
        directory.mkdir(parents=True, exist_ok=True)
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
                "message": {"role": "assistant", "content": [{"type": "text", "text": "已查看。"}]},
            },
        ]
        path = directory / (stem + ".jsonl")
        with open(str(path), "w", encoding="utf-8", newline="\n") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
        return path

    def flags(self, scan=None):
        return [
            "--data-dir",
            str(self.data),
            "--scan-dir",
            str(scan if scan is not None else self.hosted_scan),
            "--agent",
            harness.AGENT,
        ]

    def test_scan_and_plan_keep_the_first_level_project_under_the_ancestor(self):
        expected = os.path.realpath(str(self.alpha))
        listed = self.result(self.run_cli("scan", *self.flags()))
        self.assertEqual(listed["errors"], [])
        self.assertEqual(len(listed["sessions"]), 1)
        entry = listed["sessions"][0]
        self.assertEqual(entry["sourcePath"], str(self.transcript))
        self.assertEqual(entry["project"], self.folder)
        self.assertEqual(entry["targetWorkspace"], expected)
        self.assertEqual(entry["status"], "new")

        _, report = self.plan(self.transcript, name="ancestor-plan.json")
        planned = report["sessions"][0]
        self.assertEqual(planned["status"], "ready")
        self.assertEqual(planned["plan"]["workspace"], expected)

    def test_regroup_preview_and_grouping_resolve_the_saved_source(self):
        expected = os.path.realpath(str(self.alpha))
        path, report = self.plan(self.transcript, name="ancestor-import.json")
        self.assertEqual(report["sessions"][0]["plan"]["workspace"], expected)
        self.run_cli("apply", "--report", str(path), *self.flags())
        target = report["sessions"][0]["plan"]["targetId"]
        workspace, project_workspace = self._session_row(
            target, "workspace_dir,project_workspace_dir"
        )
        self.assertEqual(workspace, expected)
        self.assertEqual(project_workspace, expected)

        # 模拟会话停在历史索引目录：regroup 预览与分组要把它放回工程目录。
        index_dir = os.path.realpath(str(self.index))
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

        # 来源路径在扫描根范围内：按相对布局解析。
        inside = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(inside["scanned"], 1)
        self.assertEqual(inside["movable"], 1)
        self.assertEqual(inside["skipped"], 0)
        self.assertEqual(inside["groups"], [{"workspace": expected, "count": 1}])

        # 换一个空的扫描根，来源路径成为扫描根之外的历史路径：按最近的转录布局解析。
        other_scan = self.tmp / "agent-transcripts" / "other-empty-scan"
        other_scan.mkdir(parents=True)
        outside = self.result(self.run_cli("regroup", *self.flags(other_scan)))
        self.assertEqual(outside["scanned"], 1)
        self.assertEqual(outside["movable"], 1)
        self.assertEqual(outside["skipped"], 0)
        self.assertEqual(outside["groups"], [{"workspace": expected, "count": 1}])

        rollback = self.reports / "ancestor-regroup.json"
        self.run_cli(
            "regroup", "--apply", "--rollback", str(rollback), *self.flags(other_scan)
        )
        workspace, project_workspace = self._session_row(
            target, "workspace_dir,project_workspace_dir"
        )
        self.assertEqual(workspace, expected)
        self.assertEqual(project_workspace, expected)


if __name__ == "__main__":
    unittest.main(verbosity=2)
