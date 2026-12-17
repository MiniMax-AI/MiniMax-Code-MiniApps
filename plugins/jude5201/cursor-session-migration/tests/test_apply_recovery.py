#!/usr/bin/env python3
"""Regression tests for apply recovery: committed/uncertain outcomes are never
split and retried, uncommitted history directories are isolated and imported
again from the same report, an unfinished preview is refused, and the interrupt
hint tells plan and apply apart.

Run from anywhere:

    python3 -B tests/test_apply_recovery.py

Every test builds its own throwaway MiniMax Code data directory and Cursor
transcripts under the system temp directory and removes them afterwards.
Nothing outside that directory is read or written.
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

# The runner makes the post-commit read-back raise, so the core takes its
# committed branch (ImportCommittedError) after the batch already committed.
COMMITTED_ERROR = """
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import deepseek_undo


def _fail(*args, **kwargs):
    raise RuntimeError("injected readback failure")


deepseek_undo.Journal.committed = _fail

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""

# The runner kills the process inside the write transaction, after the history
# files exist on disk and before the database commit: nothing is committed.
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

# plan dies while building the first session, after the report was created in
# its previewing state and before any selection was stored.
PLAN_DIES = """
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import cursor_source


def _die(*args, **kwargs):
    os._exit(70)


cursor_source.build_item = _die

import import_cursor

sys.exit(import_cursor.main(sys.argv[2:]))
"""

# These two run import_cursor as __main__ so the interrupt hint the CLI prints
# is exercised unchanged; the patched step raises KeyboardInterrupt.
INTERRUPT_PLAN = """
import os
import runpy
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import cursor_source


def _interrupt(*args, **kwargs):
    raise KeyboardInterrupt


cursor_source.build_item = _interrupt
entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""

INTERRUPT_APPLY = """
import os
import runpy
import sys

sys.dont_write_bytecode = True
scripts = sys.argv[1]
sys.path.insert(0, scripts)

import deepseek_core as core


def _interrupt(*args, **kwargs):
    raise KeyboardInterrupt


core.apply = _interrupt
entry = os.path.join(scripts, "import_cursor.py")
sys.argv = [entry] + sys.argv[2:]
runpy.run_path(entry, run_name="__main__")
"""


class RecoveryCase(shared.MigrationCase):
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


class CommittedOutcomeTest(RecoveryCase):
    def test_a_committed_batch_after_readback_error_is_not_split_and_can_be_resumed(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        proc = self.run_runner(
            COMMITTED_ERROR, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        failed = self.load(path)
        self.assertEqual(
            [entry["status"] for entry in failed["sessions"]], ["running", "running"]
        )
        for entry in failed["sessions"]:
            self.assertIn("COMMITTED", entry["error"])
        self.assertEqual(len(failed["batches"]), 1)
        batch = failed["batches"][0]
        self.assertEqual(batch["status"], "committed")
        self.assertTrue(os.path.isfile(batch["undo"]))
        self.assertTrue(os.path.isfile(batch["report"]))
        self.assertEqual(sorted(batch["sourceIds"]), sorted([ALPHA, BETA]))
        result = self.result(proc)
        self.assertEqual(result["status"], "completed-with-errors")
        self.assertIn(batch["undo"], result["undo"])
        # One committed batch: no per-session retry happened after the commit.
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        journals = sorted((self.data / "cursor-migration").glob("*/undo.json"))
        self.assertEqual(len(journals), 1)

        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"already-imported"}
        )
        self.assertEqual(len(resumed["batches"]), 1)
        self.assertEqual(
            os.path.realpath(resumed["batches"][0]["undo"]),
            os.path.realpath(batch["undo"]),
        )
        for entry in resumed["sessions"]:
            self.assertNotIn("error", entry)
        self.assertEqual(len(sorted((self.data / "cursor-migration").glob("*/undo.json"))), 1)

        undo_proc = self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.result(undo_proc)["runs"][0]["removed"], 2)
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class UncommittedRecoveryTest(RecoveryCase):
    def test_an_uncommitted_batch_is_isolated_and_reimported_from_the_same_report(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_crash(
            CRASH_BEFORE_DB_COMMIT, "apply", "--report", str(path), *self.flags()
        )
        crashed = self.load(path)
        self.assertEqual(
            [entry["status"] for entry in crashed["sessions"]], ["running", "running"]
        )
        self.assertEqual(crashed["batches"], [])
        self.assertEqual(self.counts(), self.baseline)
        relative = {
            entry["sourceId"]: entry["plan"]["historyRelativeDir"]
            for entry in crashed["sessions"]
        }
        self.assertEqual(len(relative), 2)
        for rel in relative.values():
            directory = self.data / "v2" / "sessions" / rel
            self.assertTrue((directory / "cursor-migration.json").is_file(), str(directory))
            self.assertTrue((directory / "messages.jsonl").is_file(), str(directory))

        proc = self.run_cli("apply", "--report", str(path), *self.flags())
        result = self.result(proc)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["counts"], {"imported": 2})
        self.assertEqual(len(result["recovered"]), 2)
        lock_root = os.path.realpath(str(self.data / "zcode-migration"))
        for kept in result["recovered"]:
            self.assertTrue(os.path.isdir(kept), kept)
            self.assertEqual(os.path.dirname(os.path.realpath(kept)), lock_root)
            self.assertTrue(os.path.isfile(os.path.join(kept, "cursor-migration.json")))
            self.assertTrue(os.path.isfile(os.path.join(kept, "messages.jsonl")))

        resumed = self.load(path)
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]}, {"imported"}
        )
        self.assertEqual(len(resumed["batches"]), 1)
        self.assertEqual(resumed["batches"][0]["status"], "imported")
        self.assertTrue(os.path.isfile(resumed["batches"][0]["undo"]))
        self.assertEqual(
            sorted(resumed["batches"][0]["sourceIds"]), sorted([ALPHA, BETA])
        )
        for entry in resumed["sessions"]:
            self.assertEqual(len(entry["recoveredDirectories"]), 1)
            self.assertIn(entry["recoveredDirectories"][0], result["recovered"])
        for entry in resumed["sessions"]:
            directory = (
                self.data / "v2" / "sessions" / entry["plan"]["historyRelativeDir"]
            )
            self.assertTrue((directory / "cursor-migration.json").is_file())
            self.assertNotEqual(
                os.path.realpath(str(directory)),
                os.path.realpath(entry["recoveredDirectories"][0]),
            )
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertEqual(self.history_files(), 8)

        undo_proc = self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.result(undo_proc)["runs"][0]["removed"], 2)
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)
        # The isolated directories are kept, never deleted.
        for kept in result["recovered"]:
            self.assertTrue(os.path.isdir(kept), kept)
            self.assertTrue(os.path.isfile(os.path.join(kept, "messages.jsonl")))

    def test_an_unproven_history_directory_is_left_untouched(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_crash(
            CRASH_BEFORE_DB_COMMIT, "apply", "--report", str(path), *self.flags()
        )
        crashed = self.load(path)
        entries = self.by_source(crashed)
        marker = (
            self.data
            / "v2"
            / "sessions"
            / entries[ALPHA]["plan"]["historyRelativeDir"]
            / "cursor-migration.json"
        )
        provenance = json.loads(marker.read_text(encoding="utf-8"))
        provenance["fingerprint"] = "tampered"
        marker.write_text(json.dumps(provenance), encoding="utf-8")
        directories = [
            self.data / "v2" / "sessions" / entry["plan"]["historyRelativeDir"]
            for entry in crashed["sessions"]
        ]

        refused = self.run_cli(
            "apply", "--report", str(path), *self.flags(), expect=1
        )
        error = json.loads(refused.stderr.strip().splitlines()[-1])
        self.assertIn("未改动磁盘", error["error"])
        for directory in directories:
            self.assertTrue(
                (directory / "cursor-migration.json").is_file(), str(directory)
            )
            self.assertTrue((directory / "messages.jsonl").is_file(), str(directory))
        lock = self.data / "zcode-migration"
        leftovers = list(lock.glob("recovered-*")) if lock.is_dir() else []
        self.assertEqual(leftovers, [])
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(
            [entry["status"] for entry in self.load(path)["sessions"]],
            ["running", "running"],
        )


class PreviewGuardTest(RecoveryCase):
    def test_apply_refuses_a_preview_that_never_completed(self):
        path = self.reports / "incomplete.json"
        self.run_crash(
            PLAN_DIES,
            "plan",
            "--path",
            str(self.sources[ALPHA]),
            "--report",
            str(path),
            *self.flags(),
        )
        incomplete = self.load(path)
        self.assertEqual(incomplete["state"], "previewing")
        self.assertEqual(incomplete["sessions"], [])

        refused = self.run_cli(
            "apply", "--report", str(path), *self.flags(), expect=1
        )
        error = json.loads(refused.stderr.strip().splitlines()[-1])
        self.assertIn("预览", error["error"])
        self.assertIn("重新 plan", error["error"])
        self.assertEqual(self.load(path)["state"], "previewing")
        self.assertEqual(self.counts(), self.baseline)

    def test_interrupt_hint_tells_plan_and_apply_apart(self):
        plan_path = self.reports / "interrupted-plan.json"
        proc = self.run_runner(
            INTERRUPT_PLAN,
            "plan",
            "--path",
            str(self.sources[ALPHA]),
            "--report",
            str(plan_path),
            *self.flags(),
        )
        self.assertEqual(proc.returncode, 130, proc.stdout + proc.stderr)
        interrupted = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(interrupted["status"], "interrupted")
        self.assertIn("重新 plan", interrupted["resume"])
        self.assertIn("报告路径", interrupted["resume"])
        self.assertEqual(self.load(plan_path)["state"], "previewing")
        refused = self.run_cli(
            "apply", "--report", str(plan_path), *self.flags(), expect=1
        )
        error = json.loads(refused.stderr.strip().splitlines()[-1])
        self.assertIn("重新 plan", error["error"])

        path, report = self.plan(self.sources[ALPHA], name="interrupted-apply.json")
        proc = self.run_runner(
            INTERRUPT_APPLY, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(proc.returncode, 130, proc.stdout + proc.stderr)
        hint = json.loads(proc.stderr.strip().splitlines()[-1])
        self.assertEqual(hint["status"], "interrupted")
        self.assertEqual(hint["resume"], "用同一份报告重新 apply")
        self.assertEqual(
            [entry["status"] for entry in self.load(path)["sessions"]], ["running"]
        )
        self.assertEqual(self.counts(), self.baseline)


if __name__ == "__main__":
    unittest.main(verbosity=2)
