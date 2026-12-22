#!/usr/bin/env python3
"""第六轮审核回归用例：工程名解析要识别 Windows 盘符根与 UNC 根（根前缀与目录
段分开、从对应真实根目录开始匹配、大小写不敏感），以及目录统计、目录规范化与
实际扫描共用同一套边界规则（根内指向根外的目录链接不被计入或打开）。

Run from anywhere:

    python3 -B tests/test_round6_source.py

Every test builds its throwaway files and store under the system temp directory
and removes them afterwards. Nothing under the real home or data directories is
read or written, and no bytecode is left in the package.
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

sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import test_interrupted_apply as harness  # noqa: E402

SCRIPTS = harness.SCRIPTS
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import cursor_source as cs  # noqa: E402

# 子进程在导入 CLI 之前替换只读 Windows 根钩子，其余契约仍是真实 CLI。
RUNNER = """import json
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import cursor_source as cs

cs._windows_project_roots = lambda: [
    (prefix, root)
    for prefix, root in json.loads(os.environ["TEST_WINDOWS_ROOTS"])
]

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""


def _write_transcript(root, folder, stem, question):
    directory = Path(root) / folder / "agent-transcripts" / stem
    directory.mkdir(parents=True, exist_ok=True)
    rows = [
        {
            "role": "user",
            "message": {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": "<user_query>" + question + "</user_query>",
                    }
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
    return path


class WindowsProjectNameTest(unittest.TestCase):
    """Windows 盘符根与 UNC 根的工程名规则，用假根目录在 POSIX 上验证。"""

    def setUp(self):
        if os.name == "nt":
            self.skipTest("fake Windows roots are exercised on POSIX")
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="cursor-win-roots-")))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        self._saved_hook = cs._windows_project_roots
        self._saved_scan = cs._scan_dir
        self.addCleanup(self._restore)
        cs._scan_dir = ""
        cs._project_cache.clear()
        cs._attachment_cache.clear()

    def _restore(self):
        cs._windows_project_roots = self._saved_hook
        cs._scan_dir = self._saved_scan
        cs._project_cache.clear()
        cs._attachment_cache.clear()

    def _use(self, roots):
        cs._windows_project_roots = lambda: list(roots)
        cs._project_cache.clear()

    def test_drive_prefix_is_stripped_and_names_match_case_insensitively(self):
        drive = self.tmp / "driveC"
        expected = drive / "Users" / "ME" / "proj"
        expected.mkdir(parents=True)
        # 盘根下即使真的存在名为 C 的目录，也只能从盘根开始匹配剩余目录段。
        (drive / "C" / "Users" / "me" / "proj").mkdir(parents=True)
        self._use([(["C"], str(drive))])
        self.assertEqual(cs.project_dir("C-Users-me-proj"), str(expected))
        self.assertEqual(cs.project_dir("c-users-me-proj"), str(expected))

    def test_drive_letter_must_match_a_root_instead_of_being_a_subdirectory(self):
        drive = self.tmp / "driveD"
        (drive / "C" / "Users" / "me" / "proj").mkdir(parents=True)
        # 已知根是 D 盘：C 不能被当成 D 盘下的子目录去匹配。
        self._use([(["D"], str(drive))])
        self.assertEqual(cs.project_dir("C-Users-me-proj"), "")
        # 已知根是 C 盘：名字以 D 开头时也不能退回把 D 当成子目录。
        self._use([(["C"], str(drive))])
        self.assertEqual(cs.project_dir("D-Users-me-proj"), "")

    def test_unc_server_and_share_are_root_prefix_not_subdirectories(self):
        share = self.tmp / "share"
        expected = share / "work" / "proj"
        expected.mkdir(parents=True)
        # 共享根下即使存在 server/share 同名目录，也不能匹配到那里。
        (share / "server" / "share" / "work" / "proj").mkdir(parents=True)
        self._use([(["server", "share"], str(share))])
        self.assertEqual(cs.project_dir("server-share-work-proj"), str(expected))
        self.assertEqual(cs.project_dir("Server-SHARE-Work-Proj"), str(expected))
        self.assertEqual(cs.project_dir("server-other-work-proj"), "")

    def test_posix_name_still_matches_from_the_filesystem_root(self):
        expected = self.tmp / "a" / "b" / "c"
        expected.mkdir(parents=True)
        saved = cs._roots
        self.addCleanup(setattr, cs, "_roots", saved)
        cs._roots = lambda: [str(self.tmp)]
        cs._project_cache.clear()
        self.assertEqual(cs.project_dir("a-b-c"), str(expected))
        self.assertEqual(cs.project_dir("A-b-c"), "")


class WindowsMigrationCase(harness.MigrationCase):
    """没有 @ 引用、原工程确实存在的 Windows 转录：扫描、导入计划与 regroup
    都要落到原工程目录。子进程替换只读钩子提供假盘符根。"""

    def setUp(self):
        super(WindowsMigrationCase, self).setUp()
        for source in self.sources.values():
            shutil.rmtree(str(source.parent.parent.parent))
        self.sources = {}
        self.drive = self.tmp / "driveC"
        self.window_project = self.drive / "Users" / "ME" / "proj"
        self.window_project.mkdir(parents=True)
        # 盘符同名目录在盘根下存在时，也不能被当成工程路径的第一层。
        (self.drive / "C" / "Users" / "me" / "proj").mkdir(parents=True)
        self.window_folder = "C-Users-me-proj"
        self.window_source = _write_transcript(
            self.scan, self.window_folder, "win0001", "请帮我看看这个工程"
        )

    def _env(self):
        env = super(WindowsMigrationCase, self)._env()
        env["TEST_WINDOWS_ROOTS"] = json.dumps([[["C"], str(self.drive)]])
        return env

    def run_cli(self, *args, expect=0):
        runner = self.tmp / "windows-runner.py"
        runner.write_text(RUNNER, encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, "-B", str(runner), str(SCRIPTS), *args],
            capture_output=True,
            text=True,
            env=self._env(),
            cwd=str(self.tmp),
        )
        self.assertEqual(proc.returncode, expect, proc.stdout + proc.stderr)
        return proc

    def test_scan_plan_and_regroup_land_in_the_windows_project(self):
        expected = os.path.realpath(str(self.window_project))
        listed = self.result(self.run_cli("scan", *self.flags()))
        self.assertEqual(listed["errors"], [])
        self.assertEqual(len(listed["sessions"]), 1)
        entry = listed["sessions"][0]
        self.assertEqual(entry["project"], self.window_folder)
        self.assertEqual(entry["targetWorkspace"], expected)
        self.assertEqual(entry["status"], "new")

        path, report = self.plan(self.window_source, name="win-plan.json")
        planned = report["sessions"][0]
        self.assertEqual(planned["status"], "ready")
        self.assertEqual(planned["plan"]["workspace"], expected)
        target = planned["plan"]["targetId"]

        self.run_cli("apply", "--report", str(path), *self.flags())
        workspace, project_workspace = self._session_row(
            target, "workspace_dir,project_workspace_dir"
        )
        self.assertEqual(workspace, expected)
        self.assertEqual(project_workspace, expected)

        # 会话停在历史索引目录时，regroup 的预览与写入都要回到原工程目录。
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

        preview = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(preview["scanned"], 1)
        self.assertEqual(preview["movable"], 1)
        self.assertEqual(preview["groups"], [{"workspace": expected, "count": 1}])

        rollback = self.reports / "win-regroup.json"
        self.result(
            self.run_cli(
                "regroup", "--apply", "--rollback", str(rollback), *self.flags()
            )
        )
        workspace, project_workspace = self._session_row(
            target, "workspace_dir,project_workspace_dir"
        )
        self.assertEqual(workspace, expected)
        self.assertEqual(project_workspace, expected)


class ScanBoundaryLinkTest(harness.MigrationCase):
    """根内存在指向根外的目录链接时，dirs/describe、scan 与 normalize_scan_dir
    都只认根内的真实工程。"""

    def setUp(self):
        super(ScanBoundaryLinkTest, self).setUp()
        for source in self.sources.values():
            shutil.rmtree(str(source.parent.parent.parent))
        self.sources = {}
        self._saved_scan = cs._scan_dir
        self._saved_home = os.environ.get("HOME")
        os.environ["HOME"] = str(self.home)
        self.addCleanup(self._restore)
        cs._project_cache.clear()
        cs._attachment_cache.clear()
        self.outside = self.tmp / "outside"
        self.outside.mkdir()
        self.external = self.outside / "ext-proj"
        self.external_transcript = _write_transcript(
            self.outside, "ext-proj", "ext0001", "根外工程"
        )
        self.real = _write_transcript(self.scan, "real-proj", "real0001", "根内工程")
        os.symlink(str(self.external), str(self.scan / "linked-proj"))

    def _restore(self):
        cs._scan_dir = self._saved_scan
        cs._project_cache.clear()
        cs._attachment_cache.clear()
        if self._saved_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = self._saved_home

    def test_dir_stats_scan_and_normalize_ignore_a_directory_link_outside_the_root(self):
        cs.set_scan_dir(str(self.scan))

        # 目录统计、规范化与实际扫描必须给出同一个结果。
        self.assertEqual(cs.transcript_files(), [str(self.real)])
        self.assertEqual(cs.transcript_count(str(self.scan)), 1)
        self.assertEqual(cs.project_count(str(self.scan)), 1)
        described = cs.describe(str(self.scan))
        self.assertEqual(described["projects"], 1)
        self.assertEqual(described["transcripts"], 1)
        self.assertEqual(cs.normalize_scan_dir(str(self.scan)), str(self.scan))

        # 默认目录（discover）里同样只统计根内的真实工程。
        home_projects = self.home / ".cursor" / "projects"
        home_projects.mkdir(parents=True)
        _write_transcript(home_projects, "real-home", "home0001", "默认目录工程")
        os.symlink(str(self.external), str(home_projects / "linked-home"))
        cs._scan_dir = ""
        found = cs.discover()
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["path"], str(home_projects))
        self.assertEqual(found[0]["projects"], 1)
        self.assertEqual(found[0]["transcripts"], 1)

        cs.set_scan_dir(str(self.scan))
        listed = self.result(self.run_cli("scan", *self.flags()))
        self.assertEqual(listed["errors"], [])
        self.assertEqual(len(listed["sessions"]), 1)
        self.assertEqual(listed["sessions"][0]["sourcePath"], str(self.real))

        dirs = self.result(self.run_cli("dirs", *self.flags()))
        by_path = {entry["path"]: entry for entry in dirs["dirs"]}
        self.assertEqual(by_path[str(home_projects)]["projects"], 1)
        self.assertEqual(by_path[str(home_projects)]["transcripts"], 1)
        self.assertEqual(by_path[str(self.scan)]["projects"], 1)
        self.assertEqual(by_path[str(self.scan)]["transcripts"], 1)

    def test_normalize_scan_dir_does_not_count_a_link_to_outside(self):
        host = self.tmp / "cursor-home"
        nested = host / "projects"
        nested.mkdir(parents=True)
        real = _write_transcript(nested, "real-nested", "nested0001", "projects 下的工程")
        os.symlink(str(self.external), str(host / "linked-proj"))

        # 根内只有指向根外的链接不算转录，规范化必须选到 projects/ 子目录。
        self.assertEqual(cs.normalize_scan_dir(str(host)), str(nested))
        cs.set_scan_dir(cs.normalize_scan_dir(str(host)))
        self.assertEqual(cs.transcript_files(), [str(real)])
        self.assertEqual(cs.transcript_count(str(nested)), 1)
        self.assertEqual(cs.project_count(str(nested)), 1)

        listed = self.result(
            self.run_cli(
                "scan",
                "--data-dir",
                str(self.data),
                "--scan-dir",
                str(host),
                "--agent",
                harness.AGENT,
            )
        )
        self.assertEqual(listed["errors"], [])
        self.assertEqual(listed["scanDir"], str(nested))
        self.assertEqual(len(listed["sessions"]), 1)
        self.assertEqual(listed["sessions"][0]["sourcePath"], str(real))

        dirs = self.result(
            self.run_cli(
                "dirs",
                "--data-dir",
                str(self.data),
                "--scan-dir",
                str(nested),
                "--agent",
                harness.AGENT,
            )
        )
        entry = [item for item in dirs["dirs"] if item["path"] == str(nested)][0]
        self.assertEqual(entry["projects"], 1)
        self.assertEqual(entry["transcripts"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
