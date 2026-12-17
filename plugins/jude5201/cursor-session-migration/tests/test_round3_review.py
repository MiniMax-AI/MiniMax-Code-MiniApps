#!/usr/bin/env python3
"""Regression tests for round-3 review findings: batch ownership on recovery,
shared dual-path dedupe between scan and preview, recovery of a committed
batch after its source transcript changed, and multi-batch undo refusal.

Run from anywhere:

    python3 -B tests/test_round3_review.py

Every test builds its own throwaway MiniMax Code data directory and Cursor
transcripts under the system temp directory and removes them afterwards.
"""

import json
import os
import shutil
import sqlite3
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_interrupted_apply as shared  # noqa: E402

ALPHA = shared.ALPHA
BETA = shared.BETA
GAMMA = shared.GAMMA


class Round3Case(shared.MigrationCase):
    def append_message(self, path):
        row = {
            "role": "assistant",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "追加的一轮对话。"}],
            },
        }
        with open(path, "a", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")

    def flags_for_scan(self, scan_dir):
        return [
            "--data-dir",
            str(self.data),
            "--scan-dir",
            str(scan_dir),
            "--agent",
            shared.AGENT,
        ]


class ReportOwnershipTest(Round3Case):
    def test_interrupted_report_does_not_claim_batch_with_overlap_and_extra_session(self):
        gamma_workspace = self.projects / "gamma"
        gamma_workspace.mkdir()
        gamma = self._transcript(GAMMA, gamma_workspace)

        first_path, first = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="first.json"
        )
        self.run_crash(
            shared.CRASH_BEFORE_COMMIT,
            "apply",
            "--report",
            str(first_path),
            *self.flags(),
        )
        crashed = self.load(first_path)
        self.assertEqual(
            [entry["status"] for entry in crashed["sessions"]],
            ["running", "running"],
        )
        self.assertEqual(crashed["batches"], [])

        second_path, second = self.plan(
            self.sources[ALPHA],
            self.sources[BETA],
            gamma,
            name="second.json",
        )
        self.run_cli("apply", "--report", str(second_path), *self.flags())
        self.assertEqual(self.counts()["local_runtime_sessions"], 4)

        # Resuming the interrupted report must not adopt the other report's batch.
        self.run_cli("apply", "--report", str(first_path), *self.flags())
        resumed = self.load(first_path)
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]},
            {"already-imported"},
        )
        self.assertEqual(resumed["batches"], [])
        self.assertIsInstance(resumed.get("reportId"), str)
        self.assertEqual(resumed["reportId"], crashed.get("reportId"))
        self.assertNotEqual(resumed["reportId"], second.get("reportId"))

        refused = self.run_cli(
            "undo", "--report", str(first_path), *self.flags(), expect=1
        )
        error = json.loads((refused.stderr or refused.stdout).strip().splitlines()[-1])
        self.assertIn("没有可撤销的导入", error["error"])
        # The other report's overlapping and extra sessions are untouched.
        self.assertEqual(self.counts()["local_runtime_sessions"], 4)

        self.run_cli("undo", "--report", str(second_path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_interrupted_report_does_not_claim_overlapping_batch_of_another_report(self):
        first_path, first = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="first.json"
        )
        self.run_crash(
            shared.CRASH_BEFORE_COMMIT,
            "apply",
            "--report",
            str(first_path),
            *self.flags(),
        )
        crashed = self.load(first_path)
        self.assertEqual(
            [entry["status"] for entry in crashed["sessions"]],
            ["running", "running"],
        )
        self.assertEqual(crashed["batches"], [])

        second_path, _ = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="second.json"
        )
        self.run_cli("apply", "--report", str(second_path), *self.flags())
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)

        self.run_cli("apply", "--report", str(first_path), *self.flags())
        resumed = self.load(first_path)
        self.assertEqual(
            {entry["status"] for entry in resumed["sessions"]},
            {"already-imported"},
        )
        self.assertEqual(resumed["batches"], [])
        self.assertIsInstance(resumed.get("reportId"), str)
        self.assertEqual(resumed["reportId"], crashed.get("reportId"))

        refused = self.run_cli(
            "undo", "--report", str(first_path), *self.flags(), expect=1
        )
        error = json.loads((refused.stderr or refused.stdout).strip().splitlines()[-1])
        self.assertIn("没有可撤销的导入", error["error"])
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)

        self.run_cli("undo", "--report", str(second_path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class PreviewDedupeTest(Round3Case):
    def test_old_real_imported_from_matches_linked_scan_and_preview(self):
        real = os.path.realpath(str(self.sources[ALPHA]))
        record = {
            "sessionId": "old-imported-alpha",
            "agentName": shared.AGENT,
            "workspaceDir": str(self.seed_workspace),
            "runtime": "pi-agent",
            "sessionType": "branch",
            "sessionKind": "conversation",
            "status": "idle",
            "title": "旧导入",
            "createdAtMs": 1,
            "updatedAtMs": 1,
            "appMode": "coding",
            "sessionDataVersion": 4,
            "sessionOrigin": "local-runtime",
            "origin": "user",
        }
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "INSERT INTO local_runtime_sessions("
                "session_id,record_json,updated_at_ms,columnar_version,agent_name,"
                "runtime,session_type,status,archived,visibility,session_kind,"
                "purpose,purpose_kind,workspace_dir,project_workspace_dir,"
                "is_default_workspace,title,created_at_ms,extra_data_json)"
                " VALUES (?,?,?,3,?,?,?,?,0,'visible','conversation',NULL,'',?,?,0,?,?,?)",
                (
                    "old-imported-alpha",
                    json.dumps(record),
                    1,
                    shared.AGENT,
                    "pi-agent",
                    "branch",
                    "idle",
                    str(self.seed_workspace),
                    str(self.seed_workspace),
                    "旧导入",
                    1,
                    json.dumps({"importedFrom": real}),
                ),
            )
            db.commit()
        finally:
            db.close()
        before = self.counts()

        link = self.tmp / "scan-link"
        try:
            link.symlink_to(self.scan, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest("symlinks are not available here: " + str(error))
        flags = self.flags_for_scan(link)

        listed = self.result(self.run_cli("scan", *flags))
        entries = {entry["sourceId"]: entry for entry in listed["sessions"]}
        self.assertEqual(entries[ALPHA]["status"], "already-imported")

        linked_source = link / self.sources[ALPHA].relative_to(self.scan)
        path = self.reports / "linked.json"
        self.run_cli("plan", "--path", str(linked_source), "--report", str(path), *flags)
        report = self.load(path)
        entry = report["sessions"][0]
        self.assertEqual(entry["status"], "already-imported", entry.get("error"))
        self.assertEqual(entry["plan"]["existingTargetId"], "old-imported-alpha")

        self.run_cli("apply", "--report", str(path), *flags)
        self.assertEqual(self.counts(), before)


class SourceChangeRecoveryTest(Round3Case):
    def test_committed_batch_is_recovered_and_undone_after_source_grows(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_crash(
            shared.CRASH_AFTER_COMMIT,
            "apply",
            "--report",
            str(path),
            *self.flags(),
        )
        crashed = self.load(path)
        self.assertEqual(
            [entry["status"] for entry in crashed["sessions"]],
            ["running", "running"],
        )
        self.assertEqual(crashed["batches"], [])
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)

        self.append_message(self.sources[ALPHA])
        self.append_message(self.sources[BETA])

        proc = self.run_cli("apply", "--report", str(path), *self.flags(), expect=2)
        self.assertEqual(self.result(proc)["status"], "completed-with-errors")
        resumed = self.load(path)
        self.assertEqual(
            [entry["status"] for entry in resumed["sessions"]],
            ["failed", "failed"],
        )
        for entry in resumed["sessions"]:
            self.assertTrue(entry.get("error"), entry)
        self.assertEqual(len(resumed["batches"]), 1)
        batch = resumed["batches"][0]
        self.assertTrue(os.path.isfile(batch["undo"]))
        self.assertEqual(sorted(batch["sourceIds"]), sorted([ALPHA, BETA]))

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class MultiBatchUndoTest(Round3Case):
    def test_multi_batch_undo_refusal_leaves_every_batch_untouched(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_cli(
            "apply", "--report", str(path), "--batch-size", "1", *self.flags()
        )
        applied = self.load(path)
        self.assertEqual(len(applied["batches"]), 2)
        targets = {
            entry["sourceId"]: entry["plan"]["targetId"]
            for entry in applied["sessions"]
        }

        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "INSERT INTO local_runtime_message_rows("
                "session_id,msg_id,role,turn_id,source,created_at_ms,data_json)"
                " VALUES (?,?,?,?,?,?,?)",
                (
                    targets[ALPHA],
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

        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=3)
        payload = json.loads((refused.stderr or refused.stdout).strip().splitlines()[-1])
        self.assertEqual(payload.get("type"), "UndoRefused")
        self.assertIn(targets[ALPHA], refused.stderr)
        self.assertEqual(self.counts()["local_runtime_sessions"], 3)
        self.assertIsNotNone(self._session_row(targets[ALPHA], "session_id"))
        self.assertIsNotNone(self._session_row(targets[BETA], "session_id"))
        self.assertEqual(self.load(path)["state"], "completed")
        journals = sorted((self.data / "cursor-migration").glob("*/undo.json"))
        self.assertEqual(len(journals), 2)
        for journal in journals:
            data = json.loads(journal.read_text(encoding="utf-8"))
            self.assertEqual(data["state"], "active")

        self.run_cli("undo", "--report", str(path), "--force", *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class DeletedSessionUndoTest(Round3Case):
    def _delete_session(self, session_id, relative):
        """Remove one imported session the way the app would: its rows, its
        search-index rows and its history directory."""
        db = sqlite3.connect(str(self.database))
        try:
            db.execute("PRAGMA foreign_keys=ON")
            for table in (
                "local_runtime_message_rows",
                "local_runtime_pi_history_file_migrations",
            ):
                db.execute(
                    "DELETE FROM " + table + " WHERE session_id=?", (session_id,)
                )
            rowids = [
                row[0]
                for row in db.execute(
                    "SELECT fts_rowid FROM local_runtime_session_fts_keys"
                    " WHERE session_id=?",
                    (session_id,),
                )
            ]
            for rowid in rowids:
                db.execute(
                    "DELETE FROM local_runtime_sessions_fts WHERE rowid=?", (rowid,)
                )
            db.execute(
                "DELETE FROM local_runtime_session_fts_keys WHERE session_id=?",
                (session_id,),
            )
            db.execute(
                "DELETE FROM local_runtime_sessions WHERE session_id=?", (session_id,)
            )
            db.commit()
        finally:
            db.close()
        shutil.rmtree(str(self.data / "v2" / "sessions" / relative))

    def test_undo_works_when_a_recovered_session_was_deleted(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        targets = {
            entry["sourceId"]: entry["plan"]["targetId"] for entry in report["sessions"]
        }
        relatives = {
            entry["sourceId"]: entry["plan"]["historyRelativeDir"]
            for entry in report["sessions"]
        }
        self.run_crash(
            shared.CRASH_AFTER_COMMIT, "apply", "--report", str(path), *self.flags()
        )
        self.assertEqual(self.load(path)["batches"], [])

        self._delete_session(targets[ALPHA], relatives[ALPHA])

        # The deleted session is planned again and imported by a new batch,
        # and the journal of the interrupted batch is recovered next to it.
        self.run_cli("apply", "--report", str(path), *self.flags())
        resumed = self.load(path)
        self.assertEqual(len(resumed["batches"]), 2)
        recovered = resumed["batches"][0]
        self.assertIn(targets[ALPHA], recovered["targetIds"])
        self.assertIn(targets[BETA], recovered["targetIds"])

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertIsNone(self._session_row(targets[ALPHA], "session_id"))
        self.assertIsNone(self._session_row(targets[BETA], "session_id"))
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_undo_still_refuses_a_session_the_report_never_recorded(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_cli("apply", "--report", str(path), *self.flags())
        applied = self.load(path)
        self.assertEqual(len(applied["batches"]), 1)
        batch = applied["batches"][0]
        targets = {
            entry["sourceId"]: entry["plan"]["targetId"]
            for entry in applied["sessions"]
        }

        batch["targetIds"] = [targets[BETA]]
        path.write_text(json.dumps(applied, ensure_ascii=False), encoding="utf-8")
        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=1)
        error = json.loads((refused.stderr or refused.stdout).strip().splitlines()[-1])
        self.assertIn("不属于本报告", error["error"])
        self.assertIsNotNone(self._session_row(targets[ALPHA], "session_id"))
        self.assertIsNotNone(self._session_row(targets[BETA], "session_id"))

        batch["targetIds"] = [targets[ALPHA], targets[BETA]]
        path.write_text(json.dumps(applied, ensure_ascii=False), encoding="utf-8")
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


    def test_undo_ignores_a_journal_entry_whose_session_is_gone(self):
        path, report = self.plan(
            self.sources[ALPHA], self.sources[BETA], name="plan.json"
        )
        self.run_cli("apply", "--report", str(path), *self.flags())
        applied = self.load(path)
        targets = {
            entry["sourceId"]: entry["plan"]["targetId"]
            for entry in applied["sessions"]
        }
        relatives = {
            entry["sourceId"]: entry["plan"]["historyRelativeDir"]
            for entry in applied["sessions"]
        }

        # The session is gone and the report no longer records it: the journal
        # still lists it, but there is nothing left to remove.
        self._delete_session(targets[ALPHA], relatives[ALPHA])
        applied["batches"][0]["targetIds"] = [targets[BETA]]
        path.write_text(json.dumps(applied, ensure_ascii=False), encoding="utf-8")

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.load(path)["state"], "undone")
        self.assertIsNone(self._session_row(targets[BETA], "session_id"))
        self.assertEqual(self.history_files(), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
