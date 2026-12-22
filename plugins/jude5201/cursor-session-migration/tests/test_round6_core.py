#!/usr/bin/env python3
"""第六轮审核回归（核心层）：首次创建权限、提交窗口取消信号、迁移进程锁占用。

Run from anywhere:

    python3 -B tests/test_round6_core.py

Every test builds its own throwaway store under the system temp directory.
"""

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_interrupted_apply as shared  # noqa: E402

sys.path.insert(0, str(shared.SCRIPTS))
import deepseek_core as core  # noqa: E402

ALPHA = shared.ALPHA
BETA = shared.BETA

# 写事务里的 db.commit() 在第一次调用时收到取消信号：仍处于提交窗口
# （committing 为真、尚未 committed），提交结果不确定。
INTERRUPT_IN_COMMIT = """
import contextlib
import os
import runpy
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import deepseek_core as core

_real_connect = core.connect
_state = {"fired": False}


class _CommitInterrupt:
    def __init__(self, inner):
        self._inner = inner

    def commit(self):
        if not _state["fired"]:
            _state["fired"] = True
            raise KeyboardInterrupt
        return self._inner.commit()

    def __getattr__(self, name):
        return getattr(self._inner, name)


@contextlib.contextmanager
def _connect(path, writable=False):
    with _real_connect(path, writable=writable) as db:
        yield _CommitInterrupt(db) if writable else db


core.connect = _connect

entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""

# 写事务里的 db.commit() 已经真正提交之后、core 记下 committed 之前收到取消
# 信号：提交结果同样不确定，但这一批其实已经写进库里。
INTERRUPT_AFTER_COMMIT = """
import contextlib
import os
import runpy
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import deepseek_core as core

_real_connect = core.connect
_state = {"fired": False}


class _CommitInterrupt:
    def __init__(self, inner):
        self._inner = inner

    def commit(self):
        result = self._inner.commit()
        if not _state["fired"]:
            _state["fired"] = True
            raise KeyboardInterrupt
        return result

    def __getattr__(self, name):
        return getattr(self._inner, name)


@contextlib.contextmanager
def _connect(path, writable=False):
    with _real_connect(path, writable=writable) as db:
        yield _CommitInterrupt(db) if writable else db


core.connect = _connect

entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""


class PrivateWriteTest(unittest.TestCase):
    maxDiff = None

    def _fresh_target(self):
        directory = Path(tempfile.mkdtemp(prefix="private-write-test-"))
        self.addCleanup(shutil.rmtree, str(directory), True)
        return directory / "report.json"

    def test_file_is_private_from_first_creation_without_path_chmod(self):
        target = self._fresh_target()
        seen = []
        real_open = os.open
        real_chmod = os.chmod
        old_umask = os.umask(0o022)

        def spy_open(path, flags, mode=0o777, *args, **kwargs):
            fd = real_open(path, flags, mode, *args, **kwargs)
            if os.fspath(path) == str(target):
                seen.append(
                    (flags, mode, stat.S_IMODE(os.fstat(fd).st_mode))
                )
            return fd

        def forbidden_chmod(*args, **kwargs):
            raise AssertionError(
                "private_write must not chmod by path after opening"
            )

        os.open = spy_open
        os.chmod = forbidden_chmod
        try:
            core.private_write(target, "secret\n")
        finally:
            os.open = real_open
            os.chmod = real_chmod
            os.umask(old_umask)

        self.assertEqual(len(seen), 1)
        flags, mode, created = seen[0]
        self.assertEqual(mode, 0o600)
        self.assertTrue(flags & os.O_EXCL)
        self.assertTrue(flags & os.O_CREAT)
        self.assertTrue(flags & os.O_WRONLY)
        # 创建出来的那一刻（尚未写入内容）就已是 0600。
        self.assertEqual(created, 0o600)
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
        self.assertEqual(target.read_text(encoding="utf-8"), "secret\n")
        with self.assertRaises(FileExistsError):
            core.private_write(target, "again\n")

    def test_narrow_umask_still_yields_0600(self):
        if os.name == "nt" or not hasattr(os, "fchmod"):
            self.skipTest("fchmod fallback is POSIX only")
        target = self._fresh_target()
        old_umask = os.umask(0o777)
        try:
            core.private_write(target, "secret\n")
        finally:
            os.umask(old_umask)
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
        self.assertEqual(target.read_text(encoding="utf-8"), "secret\n")

    def test_lock_busy_is_a_distinct_migration_error(self):
        self.assertTrue(issubclass(core.MigrationLockBusy, core.MigrationError))


class CommitWindowInterruptTest(shared.MigrationCase):
    def run_runner(self, source, *args):
        runner = self.tmp / "runner.py"
        runner.write_text(source, encoding="utf-8")
        return subprocess.run(
            [sys.executable, "-B", str(runner), str(shared.SCRIPTS), *args],
            capture_output=True,
            text=True,
            env=self._env(),
            cwd=str(self.tmp),
        )

    def test_interrupt_in_commit_window_records_uncertain_and_stops_batches(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        proc = self.run_runner(
            INTERRUPT_IN_COMMIT,
            "apply",
            "--report",
            str(path),
            "--batch-size",
            "1",
            *self.flags(),
        )
        self.assertEqual(proc.returncode, 130, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["status"], "interrupted")
        self.assertEqual(hint["resume"], "用同一份报告重新 apply")

        stored = self.load(path)
        entries = self.by_source(stored)
        self.assertEqual(entries[ALPHA]["status"], "running")
        self.assertIn("uncertain", entries[ALPHA]["error"])
        # 后续批次保持待处理：取消信号之后批次循环必须停下。
        self.assertEqual(entries[BETA]["status"], "ready")
        self.assertEqual(len(stored["batches"]), 1)
        batch = stored["batches"][0]
        self.assertEqual(batch["status"], "uncertain")
        self.assertEqual(batch["sourceIds"], [ALPHA])
        self.assertTrue(os.path.isfile(batch["undo"]), batch)
        self.assertTrue(os.path.isfile(batch["report"]), batch)
        # 提交没有完成：数据库里只有 seed，没有导入任何一条。
        self.assertEqual(self.counts()["local_runtime_sessions"], 1)

        # 同一份报告可以继续，两个批次都导入。
        self.run_cli(
            "apply", "--report", str(path), "--batch-size", "1", *self.flags()
        )
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"imported"}
        )
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        for entry in resumed["sessions"]:
            self.assertNotIn("error", entry)


    def test_uncertain_batch_then_resume_then_undo_leaves_nothing_behind(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        proc = self.run_runner(
            INTERRUPT_IN_COMMIT,
            "apply",
            "--report",
            str(path),
            "--batch-size",
            "1",
            *self.flags(),
        )
        self.assertEqual(proc.returncode, 130, proc.stdout + proc.stderr)
        stored = self.load(path)
        self.assertEqual([batch["status"] for batch in stored["batches"]], ["uncertain"])
        self.assertEqual(self.counts()["local_runtime_sessions"], 1)

        # 同一份报告续跑：不确定批次留在报告里，续跑的批次照常导入。
        self.run_cli("apply", "--report", str(path), "--batch-size", "1", *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"imported"}
        )
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertEqual(
            [batch["status"] for batch in resumed["batches"]],
            ["uncertain", "imported", "imported"],
        )

        # 撤销整份报告：不确定批次与续跑批次都要撤干净，库里只剩 seed。
        self.run_cli("undo", "--report", str(path), *self.flags())
        undone = self.load(path)
        self.assertEqual(undone["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_uncertain_batch_that_did_commit_is_undone_through_its_own_journal(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        proc = self.run_runner(
            INTERRUPT_AFTER_COMMIT,
            "apply",
            "--report",
            str(path),
            "--batch-size",
            "1",
            *self.flags(),
        )
        self.assertEqual(proc.returncode, 130, proc.stdout + proc.stderr)
        stored = self.load(path)
        self.assertEqual([batch["status"] for batch in stored["batches"]], ["uncertain"])
        # 提交其实已经完成：这一批已经在库里，撤销链接指向的正是它的撤销日志。
        self.assertEqual(self.counts()["local_runtime_sessions"], 2)

        # 续跑：第一条已是已导入状态，不会再写第二遍；第二条照常导入。
        self.run_cli("apply", "--report", str(path), "--batch-size", "1", *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]},
            {"already-imported", "imported"},
        )
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertEqual(
            [batch["status"] for batch in resumed["batches"]], ["uncertain", "imported"]
        )

        # 撤销整份报告：没被标记为已提交的不确定批次，仍要靠它自己的撤销日志撤掉。
        self.run_cli("undo", "--report", str(path), *self.flags())
        undone = self.load(path)
        self.assertEqual(undone["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class MigrationLockBusyTest(shared.MigrationCase):
    def test_lock_held_keeps_entries_ready_and_same_report_retries(self):
        if os.name == "nt":
            self.skipTest("flock-based lock test is POSIX only")
        import fcntl

        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        lock_dir = self.data / "zcode-migration"
        lock_dir.mkdir(mode=0o700, exist_ok=True)
        lock_path = lock_dir / "writer.lock"
        fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
        try:
            if os.fstat(fd).st_size == 0:
                os.write(fd, b"0")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # 持锁期间 apply：条目回到待处理而不是永久失败。
            proc = self.run_cli(
                "apply",
                "--report",
                str(path),
                "--batch-size",
                "1",
                *self.flags(),
                expect=2,
            )
            self.assertTrue(proc.stdout or proc.stderr)
            blocked = self.load(path)
            self.assertEqual(blocked["state"], "completed-with-errors")
            for entry in blocked["sessions"]:
                self.assertEqual(entry["status"], "ready", entry)
                self.assertIn(
                    "Migration lock is held by another writer",
                    entry.get("error", ""),
                )
                self.assertNotIn("attemptId", entry)
                self.assertNotIn("undoRun", entry)
            self.assertEqual(self.counts(), self.baseline)
            self.assertEqual(self.history_files(), 0)
            self.assertEqual(blocked.get("batches", []), [])
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

        # 释放锁后用同一份报告重新 apply 成功。
        self.run_cli(
            "apply", "--report", str(path), "--batch-size", "1", *self.flags()
        )
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"imported"}
        )
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)

    def test_legacy_apply_lock_remains_permanent_failure(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        lock_dir = self.data / "zcode-migration"
        lock_dir.mkdir(mode=0o700, exist_ok=True)
        (lock_dir / "apply.lock").write_text("legacy", encoding="utf-8")
        self.run_cli(
            "apply", "--report", str(path), *self.flags(), expect=2
        )
        stored = self.load(path)
        self.assertEqual(stored["sessions"][0]["status"], "failed")
        self.assertIn("Legacy migration lock", stored["sessions"][0]["error"])
        self.assertEqual(self.counts(), self.baseline)


if __name__ == "__main__":
    unittest.main(verbosity=2)
