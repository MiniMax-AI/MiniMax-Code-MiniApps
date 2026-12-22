#!/usr/bin/env python3
"""Regression tests for path folding, regrouping and path restoration when a
hidden, removed or later-used project folder is involved.

Run from anywhere:

    python3 -B tests/test_relocate_visibility.py

Every test builds its own throwaway data directory under the system temp
directory and removes it afterwards. Nothing outside that directory is read or
written, and no bytecode is left in the package.
"""

import json
import os
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import test_interrupted_apply as harness  # noqa: E402

SCRIPTS = harness.SCRIPTS
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import cursor_regroup as regroup_sessions  # noqa: E402
import cursor_relocate as relocate_sessions  # noqa: E402
import deepseek_core as m  # noqa: E402

SID_ONE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
SID_TWO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
SID_LATER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
SID_APP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
REMOVAL = json.dumps(
    {"sidebarRemoval": {"atMs": 1, "boundaryIds": []}},
    ensure_ascii=False,
    separators=(",", ":"),
)


class RelocateVisibilityCase(harness.MigrationCase):
    def _connect(self):
        db = sqlite3.connect(str(self.database))
        db.row_factory = sqlite3.Row
        return db

    def _add_project(
        self,
        workspace,
        hidden=0,
        extra="{}",
        pinned=0,
        display_name=None,
        project_id=None,
        own=True,
    ):
        db = self._connect()
        try:
            if project_id is None:
                cursor = db.execute(
                    "INSERT INTO local_runtime_projects("
                    "project_kind,workspace_dir,pinned,hidden,extra_data_json,"
                    "created_at_ms,updated_at_ms,display_name)"
                    " VALUES ('workspace',?,?,?,?,?,?,?)",
                    (workspace, pinned, hidden, extra, 5, 5, display_name),
                )
                project_id = cursor.lastrowid
            else:
                db.execute(
                    "INSERT INTO local_runtime_projects("
                    "project_id,project_kind,workspace_dir,pinned,hidden,"
                    "extra_data_json,created_at_ms,updated_at_ms,display_name)"
                    " VALUES (?, 'workspace',?,?,?,?,?,?,?)",
                    (
                        project_id,
                        workspace,
                        pinned,
                        hidden,
                        extra,
                        5,
                        5,
                        display_name,
                    ),
                )
            db.commit()
        finally:
            db.close()
        if own:
            self._prove_project(project_id, workspace, hidden, extra)
        return project_id

    def _add_session(
        self,
        session_id,
        workspace,
        project_id=None,
        visibility="visible",
        archived=0,
        extra="{}",
        record_workspace=None,
        own=True,
    ):
        record = {
            "sessionId": session_id,
            "agentName": harness.AGENT,
            "workspaceDir": record_workspace or workspace,
            "runtime": "pi-agent",
            "sessionType": "branch",
            "sessionKind": "conversation",
            "status": "idle",
            "title": session_id,
            "createdAtMs": 10,
            "updatedAtMs": 10,
            "appMode": "coding",
            "sessionDataVersion": 4,
            "sessionOrigin": "local-runtime",
            "origin": "user",
        }
        relative = "test/" + session_id
        db = self._connect()
        try:
            db.execute(
                "INSERT INTO local_runtime_sessions("
                "session_id,record_json,updated_at_ms,columnar_version,agent_name,"
                "runtime,session_type,status,archived,visibility,session_kind,"
                "purpose,purpose_kind,workspace_dir,project_workspace_dir,"
                "is_default_workspace,title,created_at_ms,extra_data_json,"
                "project_id,history_relative_dir)"
                " VALUES (?,?,?,3,?,?,?,?,?,?,?,NULL,'',?,?,0,?,?,?,?,?)",
                (
                    session_id,
                    json.dumps(record, ensure_ascii=False),
                    10,
                    harness.AGENT,
                    "pi-agent",
                    "branch",
                    "idle",
                    archived,
                    visibility,
                    "conversation",
                    workspace,
                    workspace,
                    session_id,
                    10,
                    extra,
                    project_id,
                    relative,
                ),
            )
            db.commit()
        finally:
            db.close()
        if own:
            self._own_session(session_id, relative, workspace)

    def _prove_project(self, project_id, workspace, hidden, extra):
        """Record in this plugin's own import journal that an import created
        this folder, the way an import run does. Without such a record relocate
        leaves the folder exactly as it is."""
        directory = self.data / "cursor-migration" / "test-run"
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "undo.json"
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
        else:
            data = {
                "format": "cursor-undo/1",
                "runId": "test-run",
                "state": "active",
                "target": str(Path(self.data).resolve()),
                "agent": harness.AGENT,
                "source": str(self.scan),
                "createdAtMs": 1,
                "projects": {},
                "sessions": [],
            }
        data["projects"][workspace] = {
            "existed": False,
            "before": None,
            "after": {
                "project_id": project_id,
                "hidden": hidden,
                "extra_data_json": extra,
            },
            "sessionIds": [],
        }
        # A real import journal carries the committed session entries that
        # wrote the folder: a project after-image on its own, with no session
        # that proves the transaction committed, proves nothing.
        proven = data.setdefault("sessions", [])
        if not any(
            isinstance(entry, dict)
            and entry.get("workspace") == workspace
            and entry.get("status") == "committed"
            for entry in proven
        ):
            proven.append(
                {
                    "targetId": "proven-%d" % project_id,
                    "sourceId": "proven-%d" % project_id,
                    "historyRelativeDir": "proven/%d" % project_id,
                    "workspace": workspace,
                    "createdDirs": [],
                    "status": "committed",
                }
            )
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def _own_session(self, session_id, relative, workspace):
        """Write this plugin's own provenance marker for a session, the way an
        import run does. Without it the session is not proven to be ours."""
        directory = self.data / "v2" / "sessions" / relative
        directory.mkdir(parents=True, exist_ok=True)
        marker = {
            "format": 1,
            "adapterVersion": 2,
            "sourceType": "cursor",
            "sourceId": session_id,
            "targetId": session_id,
            "workspace": workspace,
            "importedFrom": None,
            "undoRun": "test-run",
        }
        (directory / "cursor-migration.json").write_text(
            json.dumps(marker, ensure_ascii=False), encoding="utf-8"
        )

    def _project(self, project_id, columns="project_id,workspace_dir,hidden,extra_data_json,pinned,display_name"):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        db.row_factory = sqlite3.Row
        try:
            row = db.execute(
                "SELECT " + columns + " FROM local_runtime_projects WHERE project_id=?",
                (project_id,),
            ).fetchone()
            return dict(row) if row is not None else None
        finally:
            db.close()

    def _session_record_workspace(self, session_id):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            row = db.execute(
                "SELECT record_json FROM local_runtime_sessions WHERE session_id=?",
                (session_id,),
            ).fetchone()
        finally:
            db.close()
        if row is None:
            return None
        return json.loads(row[0]).get("workspaceDir")

    def _inconsistent_sessions(self):
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            return db.execute(
                "SELECT COUNT(*) FROM local_runtime_sessions s"
                " JOIN local_runtime_projects p ON p.project_id=s.project_id"
                " WHERE s.project_workspace_dir IS NOT p.workspace_dir"
            ).fetchone()[0]
        finally:
            db.close()

    def _symlink_alias(self):
        real = self.projects / "work"
        real.mkdir()
        link = self.tmp / "w"
        try:
            link.symlink_to(real, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest("symlinks are not available here: " + str(error))
        return real, link

    def _write_journal(self, journal, name="journal.json"):
        path = self.reports / name
        path.write_text(
            json.dumps(dict(journal, version=1), ensure_ascii=False),
            encoding="utf-8",
        )
        return path


class FoldVisibilityTest(RelocateVisibilityCase):
    def test_hidden_alias_folder_is_not_the_fold_receiver(self):
        real, link = self._symlink_alias()
        visible = self._add_project(str(real))
        hidden = self._add_project(str(link), hidden=1)
        self._add_session(SID_ONE, str(real), project_id=visible)

        preview = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(preview["skippedFolds"], 0)
        self.assertEqual(preview["folds"], 1)
        self.assertEqual([fold["kept"] for fold in preview["foldExamples"]], [visible])
        self.assertEqual(preview["foldExamples"][0]["workspace"], str(real))

        rollback = self.reports / "relocate.json"
        self.run_cli(
            "relocate", "--apply", "--rollback", str(rollback), *self.flags()
        )
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (visible, str(real), str(real)),
        )
        self.assertEqual(self._project(visible)["hidden"], 0)
        self.assertEqual(self._project(hidden)["hidden"], 1)

    def test_hidden_alias_with_a_visible_session_keeps_ownership(self):
        real, link = self._symlink_alias()
        visible = self._add_project(str(real))
        hidden = self._add_project(str(link), hidden=1)
        self._add_session(SID_ONE, str(real), project_id=visible)
        self._add_session(SID_TWO, str(link), project_id=hidden)

        report = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(report["folds"], 0)
        self.assertEqual(report["skippedFolds"], 1)
        skipped = report["skippedFoldExamples"][0]
        self.assertEqual(skipped["reason"], "hidden-member")
        self.assertEqual(skipped["projectIds"], sorted([visible, hidden]))

        rollback = self.reports / "relocate.json"
        self.run_cli(
            "relocate", "--apply", "--rollback", str(rollback), *self.flags()
        )
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (visible, str(real), str(real)),
        )
        self.assertEqual(
            self._session_row(
                SID_TWO, "project_id,workspace_dir,project_workspace_dir"
            ),
            (hidden, str(link), str(link)),
        )
        self.assertEqual(self._project(visible)["hidden"], 0)
        self.assertEqual(self._project(hidden)["hidden"], 1)

    def test_sidebar_removal_alias_folder_is_not_the_fold_receiver(self):
        real, link = self._symlink_alias()
        visible = self._add_project(str(real))
        removed = self._add_project(str(link), hidden=1, extra=REMOVAL)
        self._add_session(SID_ONE, str(real), project_id=visible)

        report = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(report["skippedFolds"], 0)
        self.assertEqual([fold["kept"] for fold in report["foldExamples"]], [visible])
        self.assertEqual(report["foldExamples"][0]["workspace"], str(real))

        rollback = self.reports / "relocate.json"
        self.run_cli(
            "relocate", "--apply", "--rollback", str(rollback), *self.flags()
        )
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (visible, str(real), str(real)),
        )
        self.assertEqual(self._project(removed)["extra_data_json"], REMOVAL)

    def test_sidebar_removal_alias_with_a_visible_session_keeps_ownership(self):
        real, link = self._symlink_alias()
        visible = self._add_project(str(real))
        removed = self._add_project(str(link), hidden=1, extra=REMOVAL)
        self._add_session(SID_ONE, str(real), project_id=visible)
        self._add_session(SID_TWO, str(link), project_id=removed)

        report = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(report["folds"], 0)
        self.assertEqual(report["skippedFolds"], 1)
        self.assertEqual(
            report["skippedFoldExamples"][0]["reason"], "sidebar-removal-member"
        )

        rollback = self.reports / "relocate.json"
        self.run_cli(
            "relocate", "--apply", "--rollback", str(rollback), *self.flags()
        )
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (visible, str(real), str(real)),
        )
        self.assertEqual(
            self._session_row(
                SID_TWO, "project_id,workspace_dir,project_workspace_dir"
            ),
            (removed, str(link), str(link)),
        )


class RegroupVisibilityTest(RelocateVisibilityCase):
    def test_regroup_skips_hidden_and_removed_target_projects(self):
        alpha = os.path.realpath(str(self.alpha))
        beta = os.path.realpath(str(self.beta))
        self._add_project(alpha, hidden=1, extra=REMOVAL)
        self._add_project(beta, hidden=1)
        index = os.path.realpath(str(self.index))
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

        report = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(report["scanned"], 2)
        self.assertEqual(report["movable"], 0)
        self.assertEqual(report["unresolved"], 2)
        self.assertEqual(report["skipped"], 2)
        reasons = {
            item["sessionId"]: item["reason"] for item in report["skipExamples"]
        }
        self.assertEqual(
            reasons, {SID_ONE: "sidebar-removal", SID_TWO: "hidden"}
        )

        rollback = self.reports / "regroup.json"
        applied = self.result(
            self.run_cli(
                "regroup", "--apply", "--rollback", str(rollback), *self.flags()
            )
        )
        self.assertEqual(applied["applied"]["moved"], 0)
        self.assertEqual(
            self._session_row(
                SID_ONE, "workspace_dir,project_workspace_dir"
            ),
            (index, index),
        )
        self.assertEqual(
            self._session_row(
                SID_TWO, "workspace_dir,project_workspace_dir"
            ),
            (index, index),
        )

    def test_regroup_skips_a_session_whose_source_project_is_hidden(self):
        alpha = os.path.realpath(str(self.alpha))
        beta = os.path.realpath(str(self.beta))
        alpha_project = self._add_project(alpha)
        beta_project = self._add_project(beta)
        removed_source = os.path.realpath(str(self.projects / "removed-source"))
        hidden_source = os.path.realpath(str(self.projects / "hidden-source"))
        os.mkdir(removed_source)
        os.mkdir(hidden_source)
        removed_project = self._add_project(removed_source, hidden=1, extra=REMOVAL)
        hidden_project = self._add_project(hidden_source, hidden=1)
        self._add_session(
            SID_ONE,
            removed_source,
            project_id=removed_project,
            extra=json.dumps({"importedFrom": str(self.sources[harness.ALPHA])}),
        )
        self._add_session(
            SID_TWO,
            hidden_source,
            project_id=hidden_project,
            extra=json.dumps({"importedFrom": str(self.sources[harness.BETA])}),
        )

        report = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(report["scanned"], 2)
        self.assertEqual(report["movable"], 0)
        self.assertEqual(report["unresolved"], 2)
        self.assertEqual(report["skipped"], 2)
        reasons = {
            item["sessionId"]: item["reason"] for item in report["skipExamples"]
        }
        self.assertEqual(
            reasons, {SID_ONE: "sidebar-removal-member", SID_TWO: "hidden-member"}
        )

        rollback = self.reports / "regroup-source-hidden.json"
        applied = self.result(
            self.run_cli(
                "regroup", "--apply", "--rollback", str(rollback), *self.flags()
            )
        )
        self.assertEqual(applied["applied"]["moved"], 0)
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (removed_project, removed_source, removed_source),
        )
        self.assertEqual(
            self._session_row(
                SID_TWO, "project_id,workspace_dir,project_workspace_dir"
            ),
            (hidden_project, hidden_source, hidden_source),
        )
        self.assertEqual(self._project(alpha_project)["workspace_dir"], alpha)
        self.assertEqual(self._project(beta_project)["workspace_dir"], beta)

    def test_regroup_reports_an_ambiguous_directory_without_failing(self):
        index = os.path.realpath(str(self.index))
        self._add_session(
            SID_ONE,
            index,
            extra=json.dumps({"importedFrom": str(self.sources[harness.ALPHA])}),
        )
        error = ValueError("ambiguous path")
        with mock.patch.object(
            regroup_sessions.cs, "project_dir", return_value=""
        ), mock.patch.object(
            regroup_sessions.cs, "attachment_dir", side_effect=error
        ):
            with m.connect(self.database) as db:
                preview = regroup_sessions.preview(db, self.data)
            with m.connect(self.database, writable=True) as db:
                applied = regroup_sessions.apply(db, self.data)
        self.assertEqual(preview["scanned"], 1)
        self.assertEqual(preview["movable"], 0)
        self.assertEqual(preview["unresolved"], 1)
        self.assertEqual(preview["skipped"], 1)
        self.assertEqual(
            preview["skipExamples"][0]["reason"], "ambiguous-directory"
        )
        self.assertEqual(applied["applied"]["moved"], 0)
        self.assertEqual(applied["journal"]["skipped"][0]["sessionId"], SID_ONE)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (index, index),
        )


class RestoreTest(RelocateVisibilityCase):
    def test_restore_keeps_a_project_that_holds_a_later_session(self):
        old = str(self.tmp / "old-work")
        new = self.projects / "new-work"
        new.mkdir()
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)

        real_candidates = relocate_sessions.cs.volume_candidates

        def candidates(path):
            if path == old:
                return [str(new)]
            return real_candidates(path)

        with mock.patch.object(
            relocate_sessions.cs, "volume_candidates", side_effect=candidates
        ):
            with m.connect(self.database, writable=True) as db:
                report = relocate_sessions.apply(db, self.data)
        self.assertEqual(report["applied"]["sessions"], 1)
        self.assertEqual(report["applied"]["projects"], 1)
        self.assertEqual(
            self._session_row(
                SID_ONE, "workspace_dir,project_workspace_dir,project_id"
            ),
            (str(new), str(new), project),
        )

        self._add_session(SID_LATER, str(new), project_id=project)
        journal = self._write_journal(report["journal"], "relocate-restore.json")
        result = self.result(
            self.run_cli(
                "relocate", "--restore", "--rollback", str(journal), *self.flags()
            )
        )
        self.assertEqual(result["mode"], "restored")
        self.assertEqual(result["projectsRestored"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item["reason"] == "later-sessions"
                for item in result["retainedProjects"]
            ),
            result["retainedProjects"],
        )

        self.assertEqual(self._project(project)["workspace_dir"], str(new))
        self.assertEqual(
            self._session_row(
                SID_LATER, "project_id,workspace_dir,project_workspace_dir"
            ),
            (project, str(new), str(new)),
        )
        self.assertEqual(
            self._session_record_workspace(SID_LATER), str(new)
        )
        original = self._session_row(
            SID_ONE, "project_id,workspace_dir,project_workspace_dir"
        )
        self.assertEqual(original[1], old)
        self.assertEqual(original[2], old)
        self.assertNotEqual(original[0], project)
        self.assertEqual(
            self._project(original[0])["workspace_dir"], old
        )
        self.assertEqual(self._session_record_workspace(SID_ONE), old)
        self.assertEqual(self._inconsistent_sessions(), 0)

    def test_restore_keeps_a_project_when_the_app_created_one_at_the_old_path(
        self,
    ):
        old = str(self.tmp / "old-work")
        new = self.projects / "new-work"
        new.mkdir()
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)

        real_candidates = relocate_sessions.cs.volume_candidates

        def candidates(path):
            if path == old:
                return [str(new)]
            return real_candidates(path)

        with mock.patch.object(
            relocate_sessions.cs, "volume_candidates", side_effect=candidates
        ):
            with m.connect(self.database, writable=True) as db:
                report = relocate_sessions.apply(db, self.data)
        self.assertEqual(report["applied"]["sessions"], 1)
        self.assertEqual(report["applied"]["projects"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], str(new))

        # The app creates a project at the directory this run moved away from.
        self._add_session(SID_APP, old)
        db = self._connect()
        try:
            app_project = db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (old,),
            ).fetchone()[0]
            self.assertNotEqual(app_project, project)
            db.execute(
                "UPDATE local_runtime_projects SET pinned=1, display_name=?"
                " WHERE project_id=?",
                ("app-project", app_project),
            )
            db.commit()
        finally:
            db.close()

        journal = self._write_journal(
            report["journal"], "relocate-old-occupied.json"
        )
        result = self.result(
            self.run_cli(
                "relocate", "--restore", "--rollback", str(journal), *self.flags()
            )
        )
        self.assertEqual(result["mode"], "restored")
        self.assertEqual(result["restored"], 1)
        self.assertEqual(result["projectsRestored"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item["oldWorkspace"] == old
                and item["reason"] == "workspace-occupied"
                for item in result["retainedProjects"]
            ),
            result["retainedProjects"],
        )
        self.assertEqual(self._project(project)["workspace_dir"], str(new))
        app = self._project(app_project)
        self.assertEqual(app["workspace_dir"], old)
        self.assertEqual(app["pinned"], 1)
        self.assertEqual(app["display_name"], "app-project")
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (app_project, old, old),
        )
        self.assertEqual(
            self._session_row(
                SID_APP, "project_id,workspace_dir,project_workspace_dir"
            ),
            (app_project, old, old),
        )
        self.assertEqual(self._session_record_workspace(SID_ONE), old)
        self.assertEqual(self._inconsistent_sessions(), 0)

    def test_restore_skips_a_removed_project_recreated_by_the_app(self):
        real, link = self._symlink_alias()
        removed = self._add_project(str(real))
        kept = self._add_project(str(link))
        self._add_session(SID_ONE, str(real), project_id=removed)

        with m.connect(self.database, writable=True) as db:
            report = relocate_sessions.apply(db, self.data)
        removed_rows = report["journal"]["removedProjects"]
        self.assertEqual(len(removed_rows), 1)
        self.assertEqual(removed_rows[0]["workspace_dir"], str(real))
        journal = self._write_journal(report["journal"], "relocate-removed.json")

        self._add_session(SID_APP, str(real))
        db = self._connect()
        try:
            app_project = db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (str(real),),
            ).fetchone()[0]
            self.assertNotEqual(app_project, removed)
            db.execute(
                "UPDATE local_runtime_projects SET pinned=1, display_name=?"
                " WHERE project_id=?",
                ("app-project", app_project),
            )
            db.commit()
        finally:
            db.close()

        result = self.result(
            self.run_cli(
                "relocate", "--restore", "--rollback", str(journal), *self.flags()
            )
        )
        self.assertEqual(result["mode"], "restored")
        self.assertEqual(result["restored"], 1)
        self.assertEqual(result["foldersRestored"], 0)
        self.assertTrue(
            any(
                item["workspace"] == str(real)
                and item["reason"] == "workspace-occupied"
                for item in result["skippedRemovedProjects"]
            ),
            result["skippedRemovedProjects"],
        )
        self.assertIsNone(self._project(removed))
        app = self._project(app_project)
        self.assertEqual(app["pinned"], 1)
        self.assertEqual(app["display_name"], "app-project")
        self.assertEqual(
            self._session_row(
                SID_APP, "project_id,workspace_dir,project_workspace_dir"
            ),
            (app_project, str(real), str(real)),
        )
        restored = self._session_row(
            SID_ONE, "project_id,workspace_dir,project_workspace_dir"
        )
        self.assertEqual(restored, (app_project, str(real), str(real)))
        self.assertEqual(self._session_record_workspace(SID_ONE), str(real))
        self.assertEqual(self._inconsistent_sessions(), 0)
        self.assertEqual(self._project(kept)["workspace_dir"], str(link))


class SessionConflictTest(RelocateVisibilityCase):
    def test_a_session_that_would_become_hidden_is_not_moved(self):
        old = str(self.tmp / "old-work")
        new = self.projects / "new-work"
        new.mkdir()
        project = self._add_project(old)
        hidden = self._add_project(str(new), hidden=1)
        self._add_session(SID_ONE, old, project_id=project)

        real_candidates = relocate_sessions.cs.volume_candidates

        def candidates(path):
            if path == old:
                return [str(new)]
            return real_candidates(path)

        with mock.patch.object(
            relocate_sessions.cs, "volume_candidates", side_effect=candidates
        ):
            with m.connect(self.database, writable=True) as db:
                report = relocate_sessions.apply(db, self.data)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertEqual(report["sessionConflicts"], 1)
        conflict = report["sessionConflictExamples"][0]
        self.assertEqual(conflict["sessionId"], SID_ONE)
        self.assertEqual(conflict["reason"], "hidden")
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (project, old, old),
        )
        self.assertEqual(self._project(project)["workspace_dir"], old)
        self.assertEqual(self._project(hidden)["workspace_dir"], str(new))
        self.assertEqual(self._inconsistent_sessions(), 0)


class ShownAgainTest(RelocateVisibilityCase):
    def test_a_folder_shown_again_is_an_ordinary_fold_receiver(self):
        real, link = self._symlink_alias()
        plain = self._add_project(str(real))
        restored = self._add_project(str(link), hidden=0, extra=REMOVAL)
        self._add_session(SID_ONE, str(real), project_id=plain)

        report = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(report["skippedFolds"], 0)
        self.assertEqual(report["folds"], 1)
        # The shaped folder wins among the visible ones, mark or no mark.
        self.assertEqual(
            [fold["kept"] for fold in report["foldExamples"]], [restored]
        )

        rollback = self.reports / "relocate.json"
        self.run_cli(
            "relocate", "--apply", "--rollback", str(rollback), *self.flags()
        )
        self.assertEqual(
            self._session_row(
                SID_ONE, "project_id,workspace_dir,project_workspace_dir"
            ),
            (restored, str(link), str(link)),
        )
        self.assertEqual(self._project(restored)["hidden"], 0)

    def test_regroup_moves_into_a_project_that_is_shown_again(self):
        alpha = os.path.realpath(str(self.alpha))
        index = os.path.realpath(str(self.index))
        self._add_project(alpha, hidden=0, extra=REMOVAL)
        self._add_session(
            SID_ONE,
            index,
            extra=json.dumps({"importedFrom": str(self.sources[harness.ALPHA])}),
        )

        report = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(report["movable"], 1)
        self.assertEqual(report["skipped"], 0)

        rollback = self.reports / "regroup.json"
        applied = self.result(
            self.run_cli(
                "regroup", "--apply", "--rollback", str(rollback), *self.flags()
            )
        )
        self.assertEqual(applied["applied"]["moved"], 1)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )


class RestoreLeftBehindTest(RelocateVisibilityCase):
    def test_restore_returns_a_folder_that_only_holds_sessions_this_run_left_behind(
        self,
    ):
        old = str(self.tmp / "old-work")
        new = self.projects / "new-work"
        new.mkdir()
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        # This row cannot follow: its record points at a directory that is gone
        # and that no volume holds, so scan() leaves it alone while the folder
        # itself is re-pathed.
        gone = str(self.tmp / "gone-work")
        self._add_session(SID_TWO, old, project_id=project, record_workspace=gone)

        real_candidates = relocate_sessions.cs.volume_candidates

        def candidates(path):
            if path == old:
                return [str(new)]
            return real_candidates(path)

        with mock.patch.object(
            relocate_sessions.cs, "volume_candidates", side_effect=candidates
        ):
            with m.connect(self.database, writable=True) as db:
                report = relocate_sessions.apply(db, self.data)
        self.assertEqual(report["applied"]["sessions"], 1)
        self.assertEqual(report["applied"]["projects"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], str(new))
        self.assertEqual(
            self._session_row(SID_TWO, "project_id,workspace_dir"), (project, old)
        )

        journal = self._write_journal(report["journal"], "relocate-left-behind.json")
        result = self.result(
            self.run_cli(
                "relocate", "--restore", "--rollback", str(journal), *self.flags()
            )
        )
        self.assertEqual(result["mode"], "restored")
        self.assertEqual(result["projectsRestored"], 1)
        self.assertEqual(result["retainedProjects"], [])
        self.assertEqual(self._project(project)["workspace_dir"], old)
        self.assertEqual(
            self._session_row(
                SID_TWO, "project_id,workspace_dir,project_workspace_dir"
            ),
            (project, old, old),
        )
        self.assertEqual(self._inconsistent_sessions(), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
