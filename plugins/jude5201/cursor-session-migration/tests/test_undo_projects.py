#!/usr/bin/env python3
"""Regression tests for undo of a restored project: a later independent import
must not be hidden when the first run is undone, while a project with no later
sessions is still restored to its hidden state.

Run from anywhere:

    python3 -B tests/test_undo_projects.py

Every test builds its own throwaway MiniMax Code data directory and Cursor
transcripts under the system temp directory and removes them afterwards.
Nothing outside that directory is read or written.
"""

import json
import os
import sqlite3
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_interrupted_apply as shared  # noqa: E402

ALPHA = shared.ALPHA
LATE = "55555555-5555-4555-8555-555555555555"


class ProjectUndoCase(shared.MigrationCase):
    def hide(self, workspace):
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "INSERT INTO local_runtime_projects("
                "project_kind,workspace_dir,hidden,extra_data_json,"
                "created_at_ms,updated_at_ms) VALUES ('workspace',?,1,'{}',5,5)",
                (str(workspace),),
            )
            db.commit()
            return db.execute(
                "SELECT project_id FROM local_runtime_projects WHERE workspace_dir=?",
                (str(workspace),),
            ).fetchone()[0]
        finally:
            db.close()

    def project_state(self, project_id):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            return db.execute(
                "SELECT hidden,extra_data_json FROM local_runtime_projects WHERE project_id=?",
                (project_id,),
            ).fetchone()
        finally:
            db.close()

    def restore_project(self, source, name):
        path = self.reports / name
        args = [
            "plan",
            "--path",
            str(source),
            "--report",
            str(path),
            "--restore-projects",
            *self.flags(),
        ]
        self.run_cli(*args)
        self.run_cli(
            "apply", "--report", str(path), "--restore-projects", *self.flags()
        )
        return path, self.load(path)


class ProjectVisibilityTest(ProjectUndoCase):
    def test_undo_keeps_a_restored_project_visible_when_later_sessions_joined(self):
        project_id = self.hide(self.alpha)
        first_path, first = self.restore_project(self.sources[ALPHA], "first.json")
        self.assertEqual(self.project_state(project_id)[0], 0)
        alpha_target = first["sessions"][0]["plan"]["targetId"]
        self.assertIsNotNone(self._session_row(alpha_target, "session_id"))

        late_source = self._transcript(LATE, self.alpha)
        second_path, second = self.plan(late_source, name="second.json")
        self.assertEqual(
            second["sessions"][0]["status"], "ready", second["sessions"][0].get("error")
        )
        self.run_cli("apply", "--report", str(second_path), *self.flags())
        late_target = second["sessions"][0]["plan"]["targetId"]
        self.assertIsNotNone(self._session_row(late_target, "session_id"))

        proc = self.run_cli("undo", "--report", str(first_path), *self.flags())
        run = self.result(proc)["runs"][0]
        self.assertEqual(run["removed"], 1)
        self.assertTrue(
            any("added after this import" in warning for warning in run["warnings"]),
            run["warnings"],
        )
        hidden, extra = self.project_state(project_id)
        self.assertEqual(hidden, 0)
        self.assertIn("sidebarRemoval", extra)
        self.assertIsNone(self._session_row(alpha_target, "session_id"))
        self.assertEqual(self._session_row(late_target, "visibility"), ("visible",))
        self.assertEqual(self._session_row(late_target, "project_id"), (project_id,))

    def test_undo_restores_a_restored_project_hidden_without_later_sessions(self):
        project_id = self.hide(self.alpha)
        before = self.counts()
        first_path, first = self.restore_project(self.sources[ALPHA], "only.json")
        hidden, extra = self.project_state(project_id)
        self.assertEqual(hidden, 0)
        self.assertIn("sidebarRemoval", extra)

        proc = self.run_cli("undo", "--report", str(first_path), *self.flags())
        run = self.result(proc)["runs"][0]
        self.assertEqual(run["removed"], 1)
        self.assertFalse(
            any("added after this import" in warning for warning in run["warnings"]),
            run["warnings"],
        )
        self.assertEqual(self.project_state(project_id), (1, "{}"))
        self.assertEqual(self.counts(), before)
        self.assertEqual(self.history_files(), 0)

    def test_an_old_journal_without_the_session_snapshot_stays_conservative(self):
        project_id = self.hide(self.alpha)
        first_path, first = self.restore_project(self.sources[ALPHA], "old.json")
        undo_path = first["batches"][0]["undo"]
        journal = json.loads(Path(undo_path).read_text(encoding="utf-8"))
        for project in journal["projects"].values():
            project.pop("sessionIds", None)
        Path(undo_path).write_text(
            json.dumps(journal, ensure_ascii=False) + "\n", encoding="utf-8"
        )

        late_source = self._transcript(LATE, self.alpha)
        second_path, second = self.plan(late_source, name="old-second.json")
        self.assertEqual(second["sessions"][0]["status"], "ready")
        self.run_cli("apply", "--report", str(second_path), *self.flags())

        proc = self.run_cli("undo", "--report", str(first_path), *self.flags())
        run = self.result(proc)["runs"][0]
        self.assertTrue(
            any(
                "cannot be proven older than this import" in warning
                for warning in run["warnings"]
            ),
            run["warnings"],
        )
        self.assertEqual(self.project_state(project_id)[0], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
