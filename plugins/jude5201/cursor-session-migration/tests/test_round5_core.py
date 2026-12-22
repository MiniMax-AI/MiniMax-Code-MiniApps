#!/usr/bin/env python3
"""第五轮审核回归（核心层）：提交后收到取消信号。

数据库已提交、但保存批次报告或读回校验期间收到 KeyboardInterrupt 时，必须先
持久化批次记录与撤销链接，再传播中断并停止后续批次；普通提交后错误保持原样。

Run from anywhere:

    python3 -B tests/test_round5_core.py

Every test builds its own throwaway store under the system temp directory.
"""

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_interrupted_apply as shared  # noqa: E402

ALPHA = shared.ALPHA
BETA = shared.BETA

# 提交后读回校验（Journal.committed）期间收到取消信号。
INTERRUPT_COMMITTED_READBACK = """
import os
import runpy
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import deepseek_undo


def _interrupt(*args, **kwargs):
    raise KeyboardInterrupt


deepseek_undo.Journal.committed = _interrupt

entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""

# 提交后把批次报告从临时文件发布为 report.json 时收到一次取消信号。
INTERRUPT_COMMITTED_REPORT_SAVE = """
import os
import runpy
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import deepseek_core as core

_replace = os.replace
_state = {"fired": False}


def _interrupt_on_report(src, dst, *args, **kwargs):
    if str(dst).endswith("report.json") and not _state["fired"]:
        _state["fired"] = True
        raise KeyboardInterrupt
    return _replace(src, dst, *args, **kwargs)


os.replace = _interrupt_on_report

entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""


class PostCommitInterruptTest(shared.MigrationCase):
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

    def _assert_first_batch_kept_and_batches_stopped(self, proc, path):
        self.assertEqual(proc.returncode, 130, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["status"], "interrupted")
        self.assertEqual(hint["resume"], "用同一份报告重新 apply")
        report = self.load(path)
        entries = self.by_source(report)
        self.assertEqual(entries[ALPHA]["status"], "running")
        self.assertIn("COMMITTED", entries[ALPHA]["error"])
        # 第二批保持待处理：取消信号之后批次循环必须停下。
        self.assertEqual(entries[BETA]["status"], "ready")
        self.assertEqual(len(report["batches"]), 1)
        batch = report["batches"][0]
        self.assertEqual(batch["status"], "committed")
        self.assertEqual(batch["sourceIds"], [ALPHA])
        self.assertTrue(os.path.isfile(batch["undo"]), batch)
        self.assertTrue(os.path.isfile(batch["report"]), batch)
        # 已提交批次的报告已落盘为 committed，而不是停在 prepared。
        stored = self.load(batch["report"])
        self.assertEqual(stored["state"], "committed")
        # 只有第一批进入数据库（seed + ALPHA）；BETA 没有被继续导入。
        self.assertEqual(self.counts()["local_runtime_sessions"], 2)

    def _assert_resume_completes_and_undo_restores_baseline(self, path):
        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]},
            {"imported", "already-imported"},
        )
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertEqual(len(resumed["batches"]), 2)
        for batch in resumed["batches"]:
            self.assertTrue(os.path.isfile(batch["undo"]), batch)
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_interrupt_during_post_commit_readback_persists_batch_and_stops_batches(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        proc = self.run_runner(
            INTERRUPT_COMMITTED_READBACK,
            "apply",
            "--report",
            str(path),
            "--batch-size",
            "1",
            *self.flags(),
        )
        self._assert_first_batch_kept_and_batches_stopped(proc, path)
        self._assert_resume_completes_and_undo_restores_baseline(path)

    def test_interrupt_during_post_commit_report_save_persists_batch_and_stops_batches(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        proc = self.run_runner(
            INTERRUPT_COMMITTED_REPORT_SAVE,
            "apply",
            "--report",
            str(path),
            "--batch-size",
            "1",
            *self.flags(),
        )
        self._assert_first_batch_kept_and_batches_stopped(proc, path)
        self._assert_resume_completes_and_undo_restores_baseline(path)


if __name__ == "__main__":
    unittest.main(verbosity=2)
