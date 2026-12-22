#!/usr/bin/env python3
"""第四轮走查补修回归：报告守卫的基线、写入清理的归属、还原的形状与凭据。

Run from anywhere:

    python3 -B tests/test_round7_review.py

Every test builds its own throwaway data directory under the system temp
directory and removes it afterwards. Nothing outside that directory is read or
written, and no bytecode is left in the package.

What this round pins down:

- 报告守卫的基线是本次真正读到（或写出）的字节：读取之后、解析期间被另一个进程
  改写的报告照样认得出来，不会把对方写下的内容当成自己的基线；
- 当时读不到文件而记下的基线不会把守卫关掉；
- save 记下的就是它写进去的字节，同一进程里连续保存不会被自己的基线误拒；
- private_write 失败时的清理只删本次调用建出来的那个文件：别人已经把它移走并在
  同一路径放了别的文件时，那份文件不会被删；
- relocate 还原遇到不是对象的条目或项目时直接拒绝（退出码 1，数据库不动），与
  regroup 还原一致；
- regroup 还原的 createdProjects 形状不对时直接拒绝；
- regroup 还原提交失败时，数据库回滚之后凭据也写回去，不留下「行还在、凭据没了」
  的半截状态；
- 提交与回滚都失败时报出来的仍然是最初那个提交错误（regroup 与 repair 一样）；
- 撤销被拒绝时回滚也失败，报出来的仍然是拒绝（UndoRefused）：调用方靠它得到
  退出码 3，换成底层异常会把它变成一次崩溃。
"""

import contextlib
import json
import os
import shutil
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
import cursor_repair as repair_sessions  # noqa: E402
import cursor_relocate as relocate_sessions  # noqa: E402
import cursor_source as cs  # noqa: E402
import deepseek_core as m  # noqa: E402
import deepseek_undo as undo  # noqa: E402
import import_cursor  # noqa: E402

SID_ONE = visibility.SID_ONE
SID_TWO = visibility.SID_TWO
ALPHA = harness.ALPHA


# 另一个写入者在本次解析报告期间改写了同一份报告：基线必须仍然是本次读到的字节。
RUNNER_WRITER_DURING_PARSE = """
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import import_cursor

_real_loads = json.loads
_state = {"fired": False}


def _loads_then_other_writer(text, *args, **kwargs):
    if not _state["fired"] and isinstance(text, str) and '"batches"' in text:
        _state["fired"] = True
        report_path = Path(sys.argv[sys.argv.index("--report") + 1])
        other = _real_loads(report_path.read_text(encoding="utf-8"))
        other["batches"] = [
            {
                "status": "imported",
                "sourceIds": [other["sessions"][0]["sourceId"]],
                "undo": "other-undo.json",
                "report": "other-report.json",
            }
        ]
        report_path.write_text(json.dumps(other), encoding="utf-8")
    return _real_loads(text, *args, **kwargs)


json.loads = _loads_then_other_writer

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


class _CommitFails:
    """代理连接：除了 commit 之外都转发给真正的连接。"""

    def __init__(self, db):
        self._db = db

    def __getattr__(self, name):
        return getattr(self._db, name)

    def commit(self):
        raise OSError("commit failed")


class _CommitAndRollbackFail(_CommitFails):
    """代理连接：提交与回滚都失败。"""

    def rollback(self):
        raise OSError("rollback failed")


class _RollbackFails:
    """代理连接：除了回滚之外都转发给真正的连接。"""

    def __init__(self, db):
        self._db = db

    def __getattr__(self, name):
        return getattr(self._db, name)

    def rollback(self):
        raise OSError("rollback failed")


class ReportGuardBaselineTest(RunnerMixin, harness.MigrationCase):
    """守卫的基线是本次真正读到的字节，不是解析之后重新读到的内容。"""

    def test_apply_refuses_a_report_rewritten_while_it_was_parsed(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        proc = self.run_runner(
            RUNNER_WRITER_DURING_PARSE, "apply", "--report", str(path), *self.flags()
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

    def test_undo_refuses_a_report_rewritten_while_it_was_parsed(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        imported = self.counts()
        self.assertNotEqual(imported, self.baseline)
        proc = self.run_runner(
            RUNNER_WRITER_DURING_PARSE, "undo", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertIn("未开始撤销", hint["error"])
        # 数据库没有被撤销，另一个进程写下的报告也没有被盖掉。
        self.assertEqual(self.counts(), imported)
        self.assertEqual(
            [batch["undo"] for batch in self.load(path)["batches"]], ["other-undo.json"]
        )


class GuardBaselineUnitTest(unittest.TestCase):
    """基线本身的语义：读不到文件不等于没有基线。"""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="guard-baseline-")).resolve()
        self.addCleanup(shutil.rmtree, str(self.root), True)
        import_cursor._LAST_WRITTEN.clear()
        self.addCleanup(import_cursor._LAST_WRITTEN.clear)

    def test_an_unreadable_baseline_does_not_switch_the_guard_off(self):
        path = self.root / "report.json"
        # 当时读不到这份文件：基线记成 None。之后文件出现时守卫必须拒绝，而不是
        # 把「没有基线」当成放行。
        import_cursor._note(path, None)
        path.write_text('{"state": "other"}', encoding="utf-8")
        with self.assertRaises(m.MigrationError):
            import_cursor._guard(path)

    def test_a_path_without_a_baseline_is_still_left_alone(self):
        path = self.root / "report.json"
        path.write_text('{"state": "other"}', encoding="utf-8")
        # 这个进程既没读过也没写过这份报告：守卫不参与。
        import_cursor._guard(path)

    def test_save_records_the_bytes_it_wrote(self):
        path = self.root / "saved.json"
        report = {"version": 1, "state": "planned", "sessions": []}
        import_cursor.save(path, report, create=True)
        self.assertEqual(import_cursor._LAST_WRITTEN[str(path)], path.read_bytes())
        # 同一进程里再存一次不会被自己的基线误拒。
        report["state"] = "completed"
        import_cursor.save(path, report)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["state"], "completed")


class PrivateWriteCleanupTest(unittest.TestCase):
    """失败清理只删本次调用建出来的那个文件。"""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="private-write-")).resolve()
        self.addCleanup(shutil.rmtree, str(self.root), True)

    def test_cleanup_keeps_a_file_another_writer_put_at_the_path(self):
        path = self.root / "report.json"
        moved = self.root / "moved-elsewhere.json"

        def _fsync_then_foreign_file(fd):
            # 本次调用建出的文件被移走，另一个进程在同一路径放了它自己的文件。
            os.replace(path, moved)
            path.write_text("another writer's file", encoding="utf-8")
            raise OSError("no space left on device")

        with mock.patch.object(m.os, "fsync", side_effect=_fsync_then_foreign_file):
            with self.assertRaises(OSError):
                m.private_write(path, "ours\n")

        self.assertEqual(path.read_text(encoding="utf-8"), "another writer's file")
        self.assertEqual(moved.read_text(encoding="utf-8"), "ours\n")

    def test_a_failed_write_still_removes_the_file_this_call_created(self):
        path = self.root / "report.json"
        with mock.patch.object(m.os, "fsync", side_effect=OSError("no space left")):
            with self.assertRaises(OSError):
                m.private_write(path, "ours\n")
        self.assertFalse(path.exists())


class RelocateRestoreShapeTest(visibility.RelocateVisibilityCase):
    """relocate 还原：条目或项目不是对象时同样直接拒绝。"""

    def _session(self):
        index = os.path.realpath(str(self.index))
        self._add_session(SID_ONE, index)
        return index

    def _entry(self):
        return {
            "sessionId": SID_ONE,
            "workspace": "/a",
            "oldWorkspace": "/b",
            "projectWorkspace": "/a",
            "oldProjectWorkspace": "/b",
            "recordWorkspace": "/a",
            "oldRecordWorkspace": "/b",
        }

    def test_an_element_that_is_not_an_object_is_refused(self):
        self._session()
        target = Path(self.data).resolve()
        before = self.counts()
        db = self._connect()
        try:
            for journal in (
                {
                    "entries": [123, None],
                    "projects": [],
                    "removedProjects": [],
                    "hiddenProjects": [],
                },
                # 合法条目在前、畸形条目在后：不能只按合法部分还原。
                {
                    "entries": [self._entry(), 5],
                    "projects": [],
                    "removedProjects": [],
                    "hiddenProjects": [],
                },
                {
                    "entries": [],
                    "projects": ["x"],
                    "removedProjects": [],
                    "hiddenProjects": [],
                },
                {
                    "entries": [],
                    "projects": [],
                    "removedProjects": [["y"]],
                    "hiddenProjects": [],
                },
                {
                    "entries": [],
                    "projects": [],
                    "removedProjects": [],
                    "hiddenProjects": [None],
                },
            ):
                with self.assertRaises(ValueError):
                    relocate_sessions.restore(db, journal, target)
        finally:
            db.close()
        self.assertEqual(self.counts(), before)

    def test_the_cli_refuses_an_element_that_is_not_an_object(self):
        self._session()
        journal = self.reports / "bad-rollback.json"
        journal.write_text(
            json.dumps(
                {
                    "entries": [123, None],
                    "projects": ["x"],
                    "removedProjects": [["y"]],
                    "hiddenProjects": [None],
                }
            ),
            encoding="utf-8",
        )
        before = self.counts()
        proc = self.run_cli(
            "relocate",
            "--restore",
            "--rollback",
            str(journal),
            *self.flags(),
            expect=1,
        )
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["type"], "ValueError")
        self.assertEqual(self.counts(), before)


class RegroupRestoreCredentialTest(visibility.RelocateVisibilityCase):
    """regroup 还原：形状不对就拒绝；提交失败时凭据写回去。"""

    def _setup(self):
        cs.set_scan_dir(str(self.scan))
        self.addCleanup(cs.set_scan_dir, "")
        index = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        extra = json.dumps({"importedFrom": str(self.sources[ALPHA])})
        self._add_session(SID_ONE, index, extra=extra)
        self._add_session(SID_TWO, index, extra=extra)
        return index, alpha

    def _applied(self, target):
        db = self._connect()
        try:
            return regroup_sessions.apply(db, target)
        finally:
            db.close()

    def test_a_journal_whose_created_projects_are_not_integers_is_refused(self):
        index, alpha = self._setup()
        target = Path(self.data).resolve()
        before = self.counts()
        db = self._connect()
        try:
            for journal in (
                {"entries": [], "createdProjects": "nope"},
                {"entries": [], "createdProjects": ["12"]},
                {"entries": [], "createdProjects": [True]},
            ):
                with self.assertRaises(ValueError):
                    regroup_sessions.restore(db, journal, target)
        finally:
            db.close()
        self.assertEqual(self.counts(), before)

    def test_a_failed_commit_puts_the_credentials_back(self):
        index, alpha = self._setup()
        target = Path(self.data).resolve()
        report = self._applied(target)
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
        self.assertEqual(sorted(undo.maintained_projects(target)), created)

        db = self._connect()
        try:
            with self.assertRaises(OSError):
                regroup_sessions.restore(_CommitFails(db), report["journal"], target)
        finally:
            db.close()

        # 数据库回到还原之前：行还在、会话还在原处，凭据也不能因为这次失败而丢掉。
        self.assertIsNotNone(self._project(created[0], "project_id"))
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )
        self.assertEqual(sorted(undo.maintained_projects(target)), created)

    def test_a_failed_rollback_still_reports_the_commit_error(self):
        index, alpha = self._setup()
        target = Path(self.data).resolve()
        report = self._applied(target)
        created = sorted(report["journal"]["createdProjects"])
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
            with self.assertRaises(OSError) as caught:
                regroup_sessions.restore(
                    _CommitAndRollbackFail(db), report["journal"], target
                )
        finally:
            db.close()
        # 回滚也失败时，报出来的仍然是最初那个提交错误。
        self.assertEqual(str(caught.exception), "commit failed")

    def test_apply_reports_the_commit_error_when_the_rollback_fails(self):
        index, alpha = self._setup()
        target = Path(self.data).resolve()
        db = self._connect()
        try:
            with self.assertRaises(OSError) as caught:
                regroup_sessions.apply(_CommitAndRollbackFail(db), target)
        finally:
            db.close()
        self.assertEqual(str(caught.exception), "commit failed")


class RepairRollbackTest(visibility.RelocateVisibilityCase):
    """repair 提交与回滚都失败时，报出来的仍然是最初那个提交错误。"""

    def test_apply_reports_the_commit_error_when_the_rollback_fails(self):
        index = os.path.realpath(str(self.index))
        self._add_session(SID_ONE, index, extra=json.dumps({"sessionOrigin": "bogus"}))
        target = Path(self.data).resolve()
        before = self.counts()
        db = self._connect()
        try:
            with self.assertRaises(OSError) as caught:
                repair_sessions.apply(_CommitAndRollbackFail(db), target)
        finally:
            db.close()
        # 回滚也失败时，报出来的仍然是最初那个提交错误。
        self.assertEqual(str(caught.exception), "commit failed")
        # 连接关掉时没提交的事务被丢弃：数据库回到维护之前。
        self.assertEqual(self.counts(), before)


class UndoRefusalRollbackTest(visibility.RelocateVisibilityCase):
    """撤销被拒绝时回滚也失败：报出来的仍然是拒绝，退出码 3 的语义不变。"""

    def test_a_failed_rollback_still_refuses_the_undo(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        journal_path = Path(self.load(path)["batches"][0]["undo"])
        if not journal_path.is_absolute():
            journal_path = self.data / journal_path

        # 导入之后这个会话又被继续使用：撤销必须拒绝。
        db = self._connect()
        try:
            db.execute(
                "INSERT INTO local_runtime_message_rows("
                "session_id,msg_id,role,turn_id,source,created_at_ms,data_json)"
                " VALUES (?,?,?,?,?,?,?)",
                (
                    target_id,
                    "msg-continued",
                    "user",
                    "turn-continued",
                    "desktop",
                    2,
                    "{}",
                ),
            )
            db.commit()
        finally:
            db.close()
        before = self.counts()

        real_connect = m.connect

        @contextlib.contextmanager
        def connect_that_cannot_roll_back(dbfile, writable=False):
            with real_connect(dbfile, writable) as db:
                yield _RollbackFails(db)

        with mock.patch.object(m, "connect", connect_that_cannot_roll_back):
            with self.assertRaises(undo.UndoRefused) as caught:
                undo.undo(Path(self.data).resolve(), journal_path, False)

        # 回滚失败不能把拒绝换成底层异常：调用方靠 UndoRefused 得到退出码 3。
        self.assertEqual(caught.exception.sessions[0]["targetId"], target_id)
        # 拒绝之前什么都没删：数据库与撤销之前一致。
        self.assertEqual(self.counts(), before)


if __name__ == "__main__":
    unittest.main()
