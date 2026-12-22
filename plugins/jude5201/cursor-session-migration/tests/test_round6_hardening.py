#!/usr/bin/env python3
"""第六轮审核补修回归：锁异常分类、历史上层目录权限、并发报告守卫、旧报告续跑、
畸形 record_json 保护、回滚清凭据。

Run from anywhere:

    python3 -B tests/test_round6_hardening.py

Every test builds its own throwaway data directory under the system temp
directory and removes it afterwards. Nothing outside that directory is read or
written, and no bytecode is left in the package.

What this round pins down:

- 只有锁被别的写入者占用才报 MigrationLockBusy，其余 OSError 是普通迁移错误；
- 会话历史的中间目录按 0700 建，不跟着 umask 走；
- 同一份报告被另一个进程改写后，本次 apply 拒绝覆盖；
- 旧版本写下的、没有归属字段的中断报告，磁盘上没有残留目录时照常续跑；有目录
  而归属无法证明时仍然拒绝；
- 复核阶段的暂时锁冲突让条目回到 ready，而不是永久 failed；
- 参数错误按契约输出一行 JSON 并以退出码 1 结束；
- 只新建的报告写到一半失败不留半截文件；
- record_json 不是合法对象的会话，regroup 与 repair 都整条跳过并报告，绝不半写；
- regroup 还原删掉本次建出的项目行时，一并撤销它的维护凭据。

第三轮补修追加：

- 只新建的路径在序列化失败或被中断时，路径上原有的文件不会被清理分支删掉；
- record_json / extra_data_json 不是文本存储的合法对象时一律不写（relocate 的会话
  写入同样带守卫），状态快照不再因为 BLOB 或 NULL 崩溃；
- 报告在写临时文件期间被别人改写时，替换之前再比一次；undo 在动手之前先比一次，
  撤销之后报告被改写时如实说明数据库已撤销；
- 回滚记录里的项目编号不是整数、条目缺字段时直接拒绝，不抛未捕获的异常；
- regroup 还原写不进凭据文件时整个还原回滚；
- 撤销目录是链接时凭据读写安静地当作没有凭据。
"""

import errno
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import test_interrupted_apply as harness  # noqa: E402
import test_relocate_visibility as visibility  # noqa: E402

SCRIPTS = harness.SCRIPTS
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import cursor_regroup as regroup_sessions  # noqa: E402
import cursor_relocate as relocate_sessions  # noqa: E402
import cursor_repair as repair_sessions  # noqa: E402
import cursor_source as cs  # noqa: E402
import deepseek_core as m  # noqa: E402
import deepseek_undo as undo  # noqa: E402
import import_cursor  # noqa: E402

SID_ONE = visibility.SID_ONE
SID_TWO = visibility.SID_TWO
ALPHA = harness.ALPHA


class MigrationLockErrorTest(unittest.TestCase):
    """只有锁被占用才算忙。"""

    def test_only_contention_is_reported_as_busy(self):
        if os.name == "nt":
            self.skipTest("flock-based lock test is POSIX only")
        import fcntl

        target = Path(tempfile.mkdtemp(prefix="lock-error-test-")).resolve()
        self.addCleanup(shutil.rmtree, str(target), True)

        # 锁表耗尽不是「别人占着锁」：不可重试，必须是普通迁移错误。
        with mock.patch.object(
            fcntl, "flock", side_effect=OSError(errno.ENOLCK, "No locks available")
        ):
            with self.assertRaises(m.MigrationError) as caught:
                with m.migration_lock(target):
                    pass
        self.assertNotIsInstance(caught.exception, m.MigrationLockBusy)
        self.assertIn("could not be taken", str(caught.exception))

        # 真的被别的写入者占用：仍然是可重试的 MigrationLockBusy。
        with mock.patch.object(
            fcntl,
            "flock",
            side_effect=OSError(errno.EWOULDBLOCK, "Resource temporarily unavailable"),
        ):
            with self.assertRaises(m.MigrationLockBusy):
                with m.migration_lock(target):
                    pass


class HistoryDirectoryModeTest(harness.MigrationCase):
    """会话历史的中间目录也必须是 0700。"""

    def test_history_parents_are_private_under_a_wide_umask(self):
        if os.name == "nt":
            self.skipTest("POSIX modes only")
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        old = os.umask(0)
        try:
            self.run_cli("apply", "--report", str(path), *self.flags())
        finally:
            os.umask(old)

        root = self.data / "v2" / "sessions"
        self.assertTrue(root.is_dir())
        seen = 0
        for current, _dirs, _files in os.walk(root):
            mode = stat.S_IMODE(Path(current).stat().st_mode)
            self.assertEqual(mode, 0o700, current)
            seen += 1
        # 叶子目录之上至少还有一层中间目录，否则这条用例什么都没钉住。
        self.assertGreater(seen, 1)


# 读到报告之后、真正写入之前，另一个进程把同一份报告写成了更新的样子。
RUNNER_OTHER_WRITER = """
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import import_cursor

_real_note = import_cursor._note
_state = {"fired": False}


def _note_then_other_writer(path, data):
    _real_note(path, data)
    if _state["fired"]:
        return
    _state["fired"] = True
    other = json.loads(Path(path).read_text(encoding="utf-8"))
    other["batches"] = [
        {
            "status": "imported",
            "sourceIds": [other["sessions"][0]["sourceId"]],
            "undo": "other-undo.json",
            "report": "other-report.json",
        }
    ]
    Path(path).write_text(json.dumps(other), encoding="utf-8")


import_cursor._note = _note_then_other_writer

sys.exit(import_cursor.main(sys.argv[2:]))
"""

# 复核阶段（重新规划）撞上另一个连接的写锁。
RUNNER_REVIEW_LOCKED = """
import sqlite3
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import import_cursor


def _locked(*args, **kwargs):
    raise sqlite3.OperationalError("database is locked")


import_cursor._checked_plan = _locked

sys.exit(import_cursor.main(sys.argv[2:]))
"""


# 另一个写入者在本次写临时文件期间改写了同一份报告：替换之前必须再比一次。
RUNNER_WRITER_DURING_TEMP = """
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import import_cursor

_real_write = import_cursor.m.private_write
_state = {"fired": False}


def _write_then_other_writer(path, text):
    if not _state["fired"] and str(path).endswith(".tmp"):
        _state["fired"] = True
        report_path = Path(sys.argv[sys.argv.index("--report") + 1])
        other = json.loads(report_path.read_text(encoding="utf-8"))
        other["batches"] = [
            {
                "status": "imported",
                "sourceIds": [other["sessions"][0]["sourceId"]],
                "undo": "other-undo.json",
                "report": "other-report.json",
            }
        ]
        report_path.write_text(json.dumps(other), encoding="utf-8")
    return _real_write(path, text)


import_cursor.m.private_write = _write_then_other_writer

sys.exit(import_cursor.main(sys.argv[2:]))
"""

# undo：数据库已经撤销之后，另一个进程改写了同一份报告。
RUNNER_UNDO_THEN_OTHER_WRITER = """
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import import_cursor

_real_undo = import_cursor.undo_journal.undo
_state = {"fired": False}


def _undo_then_other_writer(target, path, force=False):
    result = _real_undo(target, path, force=force)
    if not _state["fired"]:
        _state["fired"] = True
        report_path = Path(sys.argv[sys.argv.index("--report") + 1])
        other = json.loads(report_path.read_text(encoding="utf-8"))
        other["state"] = "rewritten-elsewhere"
        report_path.write_text(json.dumps(other), encoding="utf-8")
    return result


import_cursor.undo_journal.undo = _undo_then_other_writer

sys.exit(import_cursor.main(sys.argv[2:]))
"""


class RunnerMixin:
    """把打过补丁的入口放进子进程里跑，配置与真实 CLI 完全一致。"""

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


class ReportGuardTest(RunnerMixin, harness.MigrationCase):
    """同一份报告被别的进程改写后，本次 apply 不得覆盖它。"""

    def test_apply_refuses_a_report_another_writer_rewrote(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        proc = self.run_runner(
            RUNNER_OTHER_WRITER, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertIn("并发 apply", hint["error"])
        # 另一个进程写下的批次还在：本次没有用旧快照覆盖它。
        stored = self.load(path)
        self.assertEqual(
            [batch["undo"] for batch in stored["batches"]], ["other-undo.json"]
        )
        self.assertEqual(self.counts(), self.baseline)

    def test_a_report_that_is_not_an_object_is_refused(self):
        path = self.reports / "bad.json"
        path.write_text("[1, 2]", encoding="utf-8")
        proc = self.run_cli("apply", "--report", str(path), *self.flags(), expect=1)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["type"], "MigrationError")
        self.assertIn("不是一份有效的报告", hint["error"])


    def test_a_writer_that_rewrites_during_the_temp_write_is_refused(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        proc = self.run_runner(
            RUNNER_WRITER_DURING_TEMP, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertIn("并发 apply", hint["error"])
        stored = self.load(path)
        self.assertEqual(
            [batch["undo"] for batch in stored["batches"]], ["other-undo.json"]
        )
        self.assertEqual(self.counts(), self.baseline)

    def test_undo_refuses_before_touching_the_database(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        imported = self.counts()
        self.assertNotEqual(imported, self.baseline)
        proc = self.run_runner(
            RUNNER_OTHER_WRITER, "undo", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertIn("未开始撤销", hint["error"])
        # 数据库没有被撤销，另一个进程写下的报告也没有被盖掉。
        self.assertEqual(self.counts(), imported)
        self.assertEqual(
            [batch["undo"] for batch in self.load(path)["batches"]], ["other-undo.json"]
        )

    def test_undo_says_so_when_the_report_changes_during_the_undo(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        proc = self.run_runner(
            RUNNER_UNDO_THEN_OTHER_WRITER, "undo", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertIn("数据库已按回滚记录撤销", hint["error"])
        # 撤销已经发生：报告没有写回，也没有盖掉别人新写的报告。
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.load(path)["state"], "rewritten-elsewhere")


class SaveCreateTest(harness.MigrationCase):
    """只新建的报告路径：写到一半失败不留半截文件，路径上原有的文件永远不动。"""

    def test_a_failed_create_leaves_no_half_written_file(self):
        target = self.reports / "new.json"
        # 真实的 private_write：文件已经建出来，写到一半（落盘）失败。
        with mock.patch.object(
            m.os, "fsync", side_effect=OSError("no space left on device")
        ):
            with self.assertRaises(OSError):
                import_cursor.save(target, {"a": 1}, create=True)
        self.assertFalse(target.exists())

    def test_an_existing_path_is_left_untouched(self):
        target = self.reports / "exists.json"
        target.write_text("original", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            import_cursor.save(target, {"a": 1}, create=True)
        self.assertEqual(target.read_text(encoding="utf-8"), "original")

    def test_a_create_that_fails_before_opening_keeps_an_existing_file(self):
        target = self.reports / "exists.json"
        target.write_text("original", encoding="utf-8")
        # 报告里有 NaN：序列化在碰文件系统之前就失败，路径上原有的文件不能被清掉。
        with self.assertRaises(ValueError):
            import_cursor.save(target, json.loads('{"v": NaN}'), create=True)
        self.assertEqual(target.read_text(encoding="utf-8"), "original")

    def test_an_interrupted_create_keeps_an_existing_file(self):
        target = self.reports / "exists.json"
        target.write_text("original", encoding="utf-8")
        with mock.patch.object(m, "compact", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                import_cursor.save(target, {"a": 1}, create=True)
        self.assertEqual(target.read_text(encoding="utf-8"), "original")


class ArgumentErrorTest(harness.MigrationCase):
    """参数错误也按契约走：一行 JSON、退出码 1。"""

    def test_a_bad_argument_prints_one_json_line_and_exits_1(self):
        proc = self.run_cli(
            "apply", "--batch-size", "abc", *self.flags(), expect=1
        )
        self.assertEqual(proc.stdout.strip(), "")
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["type"], "ArgumentError")
        self.assertTrue(hint["error"])

        proc = self.run_cli("nosuchcommand", *self.flags(), expect=1)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["type"], "ArgumentError")


class ReviewStageLockTest(RunnerMixin, harness.MigrationCase):
    """复核阶段的暂时锁冲突：条目回到待处理，而不是永久失败。"""

    def test_a_lock_conflict_while_rechecking_keeps_the_entry_ready(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        proc = self.run_runner(
            RUNNER_REVIEW_LOCKED, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        stored = self.load(path)
        self.assertEqual(stored["state"], "completed-with-errors")
        self.assertEqual(stored["sessions"][0]["status"], "ready")
        self.assertIn("locked", stored["sessions"][0]["error"])
        self.assertEqual(self.counts(), self.baseline)


class OldInterruptedReportTest(harness.MigrationCase):
    """旧版本写下的中断报告：磁盘上有没有残留目录决定能不能续跑。"""

    def _old_report(self, name):
        path, report = self.plan(self.sources[ALPHA], name=name)
        stored = self.load(path)
        stored.pop("reportId", None)
        entry = stored["sessions"][0]
        entry["status"] = "running"
        for key in ("reportId", "attemptId", "undoRun"):
            entry.pop(key, None)
        path.write_text(json.dumps(stored), encoding="utf-8")
        return path, entry

    def test_an_old_report_without_ownership_fields_resumes_when_nothing_is_on_disk(self):
        path, entry = self._old_report("plan.json")
        # 磁盘上没有这次未提交尝试留下的历史目录：没有什么要隔离。
        self.assertFalse(
            (self.data / "v2" / "sessions" / entry["plan"]["historyRelativeDir"]).exists()
        )
        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(resumed["sessions"][0]["status"], "imported")
        self.assertEqual(self.counts()["local_runtime_sessions"], 2)

    def test_a_directory_on_disk_without_proof_still_stops_the_apply(self):
        path, entry = self._old_report("plan.json")
        directory = (
            self.data / "v2" / "sessions" / entry["plan"]["historyRelativeDir"]
        )
        directory.mkdir(parents=True)
        (directory / "cursor-migration.json").write_text(
            json.dumps(
                {"format": 1, "sourceType": "cursor", "targetId": "someone-else"}
            ),
            encoding="utf-8",
        )
        proc = self.run_cli("apply", "--report", str(path), *self.flags(), expect=1)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["type"], "MigrationError")
        # 归属无法证明：目录原样保留，什么都没有导入。
        self.assertTrue(directory.is_dir())
        self.assertEqual(self.counts(), self.baseline)


class RegroupMalformedRecordTest(visibility.RelocateVisibilityCase):
    """record_json 不是合法对象的会话：整条跳过并报告，绝不半写。"""

    def _setup_two_sessions(self):
        # 进程内直接调用 scan/apply 时，扫描根由 CLI 的 --scan-dir 决定。
        cs.set_scan_dir(str(self.scan))
        self.addCleanup(cs.set_scan_dir, "")
        index = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        extra = json.dumps({"importedFrom": str(self.sources[ALPHA])})
        self._add_session(SID_ONE, index, extra=extra)
        self._add_session(SID_TWO, index, extra=extra)
        return index, alpha

    def _break_record(self, session_id, record_json):
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET record_json=? WHERE session_id=?",
                (record_json, session_id),
            )
            db.commit()
        finally:
            db.close()

    def _apply(self, target):
        db = self._connect()
        try:
            return regroup_sessions.apply(db, target)
        finally:
            db.close()

    def test_a_malformed_record_json_is_skipped_and_reported(self):
        index, alpha = self._setup_two_sessions()
        target = Path(self.data).resolve()
        self._break_record(SID_ONE, "not json")

        report = self._apply(target)

        self.assertEqual(report["applied"]["moved"], 1)
        self.assertEqual(report["skipped"], 1)
        self.assertEqual(
            [item["reason"] for item in report["skipExamples"]], ["malformed-record"]
        )
        self.assertEqual(report["skipExamples"][0]["sessionId"], SID_ONE)
        # 被跳过的会话三个字段都没动，另一条照常写入。
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir,record_json"),
            (index, index, "not json"),
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )
        self.assertNotIn(
            SID_ONE, [entry["sessionId"] for entry in report["journal"]["entries"]]
        )

    def test_a_valid_but_non_object_record_json_is_never_half_written(self):
        index, alpha = self._setup_two_sessions()
        target = Path(self.data).resolve()
        # 合法 JSON 但不是对象：json_set 会静默不写，列与记录会各说一套。
        self._break_record(SID_ONE, "[1, 2]")

        report = self._apply(target)

        self.assertEqual(report["applied"]["moved"], 1)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir,record_json"),
            (index, index, "[1, 2]"),
        )

    def test_restore_leaves_a_row_whose_record_json_became_malformed(self):
        index, alpha = self._setup_two_sessions()
        target = Path(self.data).resolve()
        report = self._apply(target)
        self.assertEqual(report["applied"]["moved"], 2)
        self._break_record(SID_ONE, "not json")

        db = self._connect()
        try:
            restored = regroup_sessions.restore(db, report["journal"], target)
        finally:
            db.close()

        self.assertEqual(restored["restored"], 1)
        # 记录读不出来的行不再匹配守护条件：原样保留，另一条回到索引目录。
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir,project_workspace_dir"),
            (index, index),
        )


    def test_a_record_json_stored_as_a_blob_is_skipped_and_reported(self):
        index, alpha = self._setup_two_sessions()
        target = Path(self.data).resolve()
        # BLOB 存储的记录：合法的对象会被 json_set 改写成文本，非法的会直接报错；
        # 两种都不写，状态快照也不再因为它崩溃。
        self._break_record(SID_ONE, b'{"workspaceDir": "' + index.encode() + b'"}')
        self._break_record(SID_TWO, b"not json")

        report = self._apply(target)

        self.assertEqual(report["applied"]["moved"], 0)
        self.assertEqual(report["skipped"], 2)
        self.assertEqual(report["unresolved"], 2)
        self.assertEqual(
            sorted(item["sessionId"] for item in report["skipExamples"]),
            sorted([SID_ONE, SID_TWO]),
        )
        self.assertEqual(
            {item["reason"] for item in report["skipExamples"]}, {"malformed-record"}
        )
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (index, index),
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir,project_workspace_dir,record_json"),
            (index, index, b"not json"),
        )

    def test_a_row_that_vanished_is_not_reported_as_malformed(self):
        index, alpha = self._setup_two_sessions()
        target = Path(self.data).resolve()
        real_scan = regroup_sessions.scan

        def scan_with_ghost(db, data_dir):
            result = real_scan(db, data_dir)
            result["changes"].append(
                {
                    "sessionId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
                    "project": "ghost",
                    "workspace": alpha,
                    "oldWorkspace": index,
                    "oldProjectWorkspace": index,
                    "oldProjectId": None,
                }
            )
            return result

        with mock.patch.object(regroup_sessions, "scan", side_effect=scan_with_ghost):
            report = self._apply(target)

        self.assertEqual(report["applied"]["moved"], 2)
        self.assertEqual(report["skipped"], 0)
        self.assertEqual(report["unresolved"], 0)


class RegroupCredentialTest(visibility.RelocateVisibilityCase):
    """还原删掉本次建出的项目行时，一并撤销它的维护凭据。"""

    def _setup_two_projects(self):
        cs.set_scan_dir(str(self.scan))
        self.addCleanup(cs.set_scan_dir, "")
        index = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        beta = os.path.realpath(str(self.beta))
        self._add_session(
            SID_ONE,
            index,
            extra=json.dumps({"importedFrom": str(self.sources[harness.ALPHA])}),
        )
        self._add_session(
            SID_TWO,
            index,
            extra=json.dumps({"importedFrom": str(self.sources[harness.BETA])}),
        )
        return index, alpha, beta

    def _project_workspace(self, project_id):
        return self._project(project_id, "workspace_dir")["workspace_dir"]

    def test_restore_forgets_the_credential_of_a_folder_it_drops(self):
        index, alpha, beta = self._setup_two_projects()
        target = Path(self.data).resolve()
        db = self._connect()
        try:
            report = regroup_sessions.apply(db, target)
        finally:
            db.close()
        created = sorted(report["journal"]["createdProjects"])
        self.assertEqual(len(created), 2)

        # 之后的某次维护（relocate）为这两个文件夹留下了维护凭据。
        proofs = {
            project_id: {
                "workspace": self._project_workspace(project_id),
                "hidden": 0,
                "extra": "{}",
            }
            for project_id in created
        }
        self.assertTrue(undo.maintain_project(target, proofs))
        self.assertEqual(sorted(undo.maintained_projects(target)), created)

        db = self._connect()
        try:
            restored = regroup_sessions.restore(db, report["journal"], target)
        finally:
            db.close()

        self.assertEqual(restored["restored"], 2)
        self.assertEqual(restored["droppedProjects"], 2)
        # 行已经删掉：描述删除之前状态的凭据不能留着误认领别的项目。
        self.assertEqual(undo.maintained_projects(target), {})


class RegroupRestoreSafetyTest(visibility.RelocateVisibilityCase):
    """还原的边界：回滚记录形状不对就拒绝；凭据写不进去时整个还原回滚。"""

    def _setup(self):
        cs.set_scan_dir(str(self.scan))
        self.addCleanup(cs.set_scan_dir, "")
        index = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        extra = json.dumps({"importedFrom": str(self.sources[ALPHA])})
        self._add_session(SID_ONE, index, extra=extra)
        self._add_session(SID_TWO, index, extra=extra)
        return index, alpha

    def test_a_journal_entry_without_the_fields_a_restore_writes_is_refused(self):
        index, alpha = self._setup()
        target = Path(self.data).resolve()
        before = self.counts()
        db = self._connect()
        try:
            for journal in (
                {"entries": "nope"},
                {"entries": [{"workspace": index}]},
                {"entries": [{"sessionId": SID_ONE, "workspace": index}]},
                {"entries": [{"sessionId": 5, "workspace": index}]},
            ):
                with self.assertRaises(ValueError):
                    regroup_sessions.restore(db, journal, target)
        finally:
            db.close()
        self.assertEqual(self.counts(), before)

    def test_restore_rolls_back_when_the_credential_file_cannot_be_written(self):
        index, alpha = self._setup()
        target = Path(self.data).resolve()
        db = self._connect()
        try:
            report = regroup_sessions.apply(db, target)
        finally:
            db.close()
        created = sorted(report["journal"]["createdProjects"])
        self.assertEqual(len(created), 1)
        proofs = {
            project_id: {
                "workspace": self._project(project_id, "workspace_dir")["workspace_dir"],
                "hidden": 0,
                "extra": "{}",
            }
            for project_id in created
        }
        self.assertTrue(undo.maintain_project(target, proofs))

        db = self._connect()
        try:
            with mock.patch.object(
                undo, "forget_maintained", side_effect=OSError("read-only file system")
            ):
                with self.assertRaises(OSError):
                    regroup_sessions.restore(db, report["journal"], target)
        finally:
            db.close()

        # 行没有删、会话没有搬回去、凭据也还在：没有「行已删、凭据还在」的半截状态。
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )
        self.assertIsNotNone(self._project(created[0], "project_id"))
        self.assertEqual(sorted(undo.maintained_projects(target)), created)


class RepairMalformedRecordTest(visibility.RelocateVisibilityCase):
    """repair 遇到 record_json 不是合法对象的会话：整条跳过并计数。"""

    def _setup(self, record_json, extra=None):
        index = os.path.realpath(str(self.index))
        self._add_session(
            SID_ONE, index, extra=extra or json.dumps({"sessionOrigin": "bogus"})
        )
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET title=?, record_json=?"
                " WHERE session_id=?",
                ("<user_query>坏标题</user_query>", record_json, SID_ONE),
            )
            db.commit()
        finally:
            db.close()
        return Path(self.data).resolve()

    def _apply(self, target):
        db = self._connect()
        try:
            return repair_sessions.apply(db, target)
        finally:
            db.close()

    def test_a_malformed_record_json_is_skipped_and_counted(self):
        target = self._setup("not json")
        report = self._apply(target)

        self.assertEqual(report["applied"], {"titles": 0, "origins": 0})
        self.assertEqual(report["malformedRecords"]["count"], 1)
        self.assertEqual(report["malformedRecords"]["examples"][0]["sessionId"], SID_ONE)
        self.assertEqual(
            self._session_row(SID_ONE, "title,extra_data_json,record_json"),
            (
                "<user_query>坏标题</user_query>",
                json.dumps({"sessionOrigin": "bogus"}),
                "not json",
            ),
        )

    def test_a_valid_but_non_object_record_json_is_never_half_written(self):
        target = self._setup("[1, 2]")
        report = self._apply(target)

        self.assertEqual(report["applied"], {"titles": 0, "origins": 0})
        self.assertEqual(report["malformedRecords"]["count"], 1)
        self.assertEqual(
            self._session_row(SID_ONE, "title,record_json"),
            ("<user_query>坏标题</user_query>", "[1, 2]"),
        )

    def test_a_malformed_extra_data_json_never_breaks_the_origin_write(self):
        target = self._setup(
            json.dumps({"sessionId": SID_ONE, "title": "<user_query>坏标题</user_query>"}),
            extra="not json",
        )
        report = self._apply(target)

        # 标题照常写进列与记录；origin 的写入条件先判合法，畸形的一行不匹配。
        self.assertEqual(report["applied"]["titles"], 1)
        self.assertEqual(report["applied"]["origins"], 0)
        self.assertEqual(report["malformedRecords"]["count"], 0)
        self.assertEqual(self._session_row(SID_ONE, "extra_data_json"), ("not json",))


    def test_a_blob_record_json_is_skipped_and_counted(self):
        target = self._setup(b"not json")
        report = self._apply(target)

        self.assertEqual(report["applied"], {"titles": 0, "origins": 0})
        self.assertEqual(report["malformedRecords"]["count"], 1)
        self.assertEqual(
            self._session_row(SID_ONE, "title"),
            ("<user_query>坏标题</user_query>",),
        )

    def test_a_valid_object_stored_as_a_blob_is_not_rewritten(self):
        target = self._setup(b'{"sessionId": "x", "title": "y"}')
        report = self._apply(target)

        self.assertEqual(report["applied"], {"titles": 0, "origins": 0})
        self.assertEqual(report["malformedRecords"]["count"], 1)
        self.assertEqual(
            self._session_row(SID_ONE, "title"),
            ("<user_query>坏标题</user_query>",),
        )

    def test_a_non_object_extra_data_json_never_counts_as_a_fixed_origin(self):
        target = self._setup(
            json.dumps({"sessionId": SID_ONE, "title": "<user_query>坏标题</user_query>"}),
            extra="[]",
        )
        report = self._apply(target)

        # 标题照常修好；origin 的写入条件要求对象，数组上不写也不计数。
        self.assertEqual(report["applied"]["titles"], 1)
        self.assertEqual(report["applied"]["origins"], 0)
        self.assertEqual(self._session_row(SID_ONE, "extra_data_json"), ("[]",))
        self.assertEqual(report["after"]["invalidOrigin"], 1)

    def test_a_blob_extra_data_json_never_counts_as_a_fixed_origin(self):
        target = self._setup(
            json.dumps({"sessionId": SID_ONE, "title": "<user_query>坏标题</user_query>"}),
            extra=b'{"sessionOrigin": "bogus"}',
        )
        report = self._apply(target)

        self.assertEqual(report["applied"]["titles"], 1)
        self.assertEqual(report["applied"]["origins"], 0)
        self.assertEqual(report["after"]["invalidOrigin"], 1)

    def test_a_row_that_vanished_is_not_counted_as_malformed(self):
        target = self._setup(
            json.dumps({"sessionId": SID_ONE, "title": "<user_query>坏标题</user_query>"})
        )
        real_scan = repair_sessions.scan

        def scan_with_ghost(db, data_dir):
            result = real_scan(db, data_dir)
            result["changes"].append(
                {
                    "sessionId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
                    "title": "ghost",
                    "oldTitle": "ghost",
                    "origin": repair_sessions.FIXED_ORIGIN,
                    "oldOrigin": None,
                }
            )
            return result

        with mock.patch.object(repair_sessions, "scan", side_effect=scan_with_ghost):
            report = self._apply(target)

        self.assertEqual(report["malformedRecords"]["count"], 0)
        self.assertEqual(report["applied"]["titles"], 1)


class MaintainedProjectsFileTest(unittest.TestCase):
    """维护凭据文件的各种异常状态都证明不了归属。"""

    def setUp(self):
        self.target = Path(tempfile.mkdtemp(prefix="maintained-test-")).resolve()
        self.addCleanup(shutil.rmtree, str(self.target), True)
        self.root = self.target / undo.UNDO_DIR
        self.root.mkdir(mode=0o700)
        self.path = self.root / undo.MAINTAINED

    def _valid(self):
        return json.dumps(
            {
                "format": undo.MAINTAINED_FORMAT,
                "target": str(self.target),
                "projects": {"7": {"workspace": "/w", "hidden": 0, "extra": "{}"}},
            }
        )

    def test_a_damaged_or_foreign_file_proves_nothing(self):
        # 没有文件
        self.assertEqual(undo.maintained_projects(self.target), {})
        # 损坏
        self.path.write_text("{not json", encoding="utf-8")
        self.assertEqual(undo.maintained_projects(self.target), {})
        # 读不懂的文件不会被后续维护覆盖。
        self.assertFalse(
            undo.maintain_project(
                self.target, {7: {"workspace": "/w", "hidden": 0, "extra": "{}"}}
            )
        )
        self.assertEqual(self.path.read_text(encoding="utf-8"), "{not json")
        # 属于别的数据目录
        self.path.write_text(
            self._valid().replace(str(self.target), str(self.target / "elsewhere")),
            encoding="utf-8",
        )
        self.assertEqual(undo.maintained_projects(self.target), {})
        # 格式不对
        self.path.write_text(
            self._valid().replace(undo.MAINTAINED_FORMAT, "cursor-maintained-projects/9"),
            encoding="utf-8",
        )
        self.assertEqual(undo.maintained_projects(self.target), {})
        # 正常文件
        self.path.write_text(self._valid(), encoding="utf-8")
        self.assertEqual(sorted(undo.maintained_projects(self.target)), [7])

    def test_a_linked_file_proves_nothing(self):
        if os.name == "nt":
            self.skipTest("symlinks are not available here")
        real = self.target / "elsewhere.json"
        real.write_text(self._valid(), encoding="utf-8")
        try:
            self.path.symlink_to(real)
        except (OSError, NotImplementedError) as error:
            self.skipTest("symlinks are not available here: " + str(error))
        self.assertEqual(undo.maintained_projects(self.target), {})


    def test_a_linked_undo_directory_is_not_an_error(self):
        if os.name == "nt":
            self.skipTest("symlinks are not available here")
        elsewhere = self.target / "elsewhere"
        elsewhere.mkdir(mode=0o700)
        self.root.rmdir()
        try:
            self.root.symlink_to(elsewhere, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest("symlinks are not available here: " + str(error))
        # 凭据目录是链接：读不到、写不进、也没有可撤销的，但不能让已经提交的操作报错。
        self.assertEqual(undo.maintained_projects(self.target), {})
        self.assertFalse(
            undo.maintain_project(
                self.target, {7: {"workspace": "/w", "hidden": 0, "extra": "{}"}}
            )
        )
        self.assertFalse(undo.forget_maintained(self.target, [7]))
        self.assertEqual(list(elsewhere.iterdir()), [])


class RecordDigestTest(unittest.TestCase):
    """状态快照对非文本 record_json 不再抛异常；文本的摘要与既有日志保持一致。"""

    def test_text_keeps_the_digest_the_journals_already_recorded(self):
        raw = '{"a": 1}'
        self.assertEqual(
            undo._record_digest(raw),
            hashlib.sha256(raw.encode("utf-8")).hexdigest(),
        )

    def test_every_other_storage_class_gets_its_own_digest(self):
        digests = {
            undo._record_digest('{"a": 1}'),
            undo._record_digest(b'{"a": 1}'),
            undo._record_digest(None),
            undo._record_digest(5),
        }
        self.assertEqual(len(digests), 4)
        self.assertEqual(
            undo._record_digest(bytearray(b'{"a": 1}')),
            undo._record_digest(b'{"a": 1}'),
        )


class RelocateGuardTest(visibility.RelocateVisibilityCase):
    """relocate 的会话写入守卫与回滚记录形状。"""

    def _session(self):
        index = os.path.realpath(str(self.index))
        self._add_session(SID_ONE, index)
        return index

    def test_a_record_that_is_not_a_text_object_never_matches(self):
        index = self._session()
        db = self._connect()
        try:
            for raw in ("not json", "[1, 2]", b'{"workspaceDir": "x"}'):
                db.execute(
                    "UPDATE local_runtime_sessions SET record_json=? WHERE session_id=?",
                    (raw, SID_ONE),
                )
                cursor = db.execute(
                    relocate_sessions.SESSION_UPDATE,
                    relocate_sessions._session_params(
                        {"sessionId": SID_ONE, "recordWorkspace": None},
                        "/new/work",
                        "/new/work",
                        None,
                        index,
                        index,
                        None,
                    ),
                )
                self.assertEqual(cursor.rowcount, 0, raw)
                row = db.execute(
                    "SELECT workspace_dir,project_workspace_dir,record_json"
                    " FROM local_runtime_sessions WHERE session_id=?",
                    (SID_ONE,),
                ).fetchone()
                self.assertEqual((row[0], row[1]), (index, index), raw)
                self.assertEqual(row[2], raw, raw)
            # 正常的文本对象照常写入：守卫没有把好行也挡掉。
            record = json.dumps({"sessionId": SID_ONE, "workspaceDir": index})
            db.execute(
                "UPDATE local_runtime_sessions SET record_json=? WHERE session_id=?",
                (record, SID_ONE),
            )
            cursor = db.execute(
                relocate_sessions.SESSION_UPDATE,
                relocate_sessions._session_params(
                    {"sessionId": SID_ONE, "recordWorkspace": "/new/work"},
                    "/new/work",
                    "/new/work",
                    "/new/work",
                    index,
                    index,
                    index,
                ),
            )
            self.assertEqual(cursor.rowcount, 1)
            db.commit()
        finally:
            db.close()
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            ("/new/work", "/new/work"),
        )
        self.assertEqual(self._session_record_workspace(SID_ONE), "/new/work")

    def test_a_journal_with_a_project_id_that_is_not_an_integer_is_refused(self):
        self._session()
        target = Path(self.data).resolve()
        before = self.counts()
        db = self._connect()
        try:
            for journal in (
                {
                    "entries": [],
                    "projects": [
                        {"projectId": "2", "workspace": "/a", "oldWorkspace": "/b"}
                    ],
                    "removedProjects": [],
                    "hiddenProjects": [],
                },
                {
                    "entries": [],
                    "projects": [],
                    "removedProjects": [],
                    "hiddenProjects": [{"projectId": 2}, {"projectId": "3"}],
                },
                {
                    "entries": [],
                    "projects": [],
                    "removedProjects": [{"project_id": "2", "workspace_dir": "/a"}],
                    "hiddenProjects": [],
                },
                {
                    "entries": [{"sessionId": SID_ONE}],
                    "projects": [],
                    "removedProjects": [],
                    "hiddenProjects": [],
                },
                {
                    "entries": [{"sessionId": 5}],
                    "projects": [],
                    "removedProjects": [],
                    "hiddenProjects": [],
                },
            ):
                with self.assertRaises(ValueError):
                    relocate_sessions.restore(db, journal, target)
        finally:
            db.close()
        self.assertEqual(self.counts(), before)


if __name__ == "__main__":
    unittest.main(verbosity=2)
