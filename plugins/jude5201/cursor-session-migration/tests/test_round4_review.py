#!/usr/bin/env python3
"""Regression tests for the fourth review round.

Run from anywhere:

    python3 -B tests/test_round4_review.py

Every test builds its own throwaway data directory under the system temp
directory and removes it afterwards. Nothing outside that directory is read or
written, and no bytecode is left in the package.

What this round pins down:

- repair, regroup and relocate only touch what this plugin can prove is its own
  (its own provenance marker for a session, its own import journals for a
  project folder); everything else is reported and left exactly as it is;
- repair writes record_json together with the columns, and its read-back checks
  all eight of Cursor's markers, so a title that could not be cleaned is never
  reported as clean;
- this plugin's own maintenance refreshes the undo journal baseline of the
  sessions it wrote, so undo still works, while a session that was really used
  is still refused;
- scan and plan report an incomplete run with exit code 2;
- default discovery stays in the current user's home directory, and a directory
  link cannot move the scan-root boundary.
"""

import json
import os
import shutil
import sys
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
import cursor_relocate as relocate_sessions  # noqa: E402
import cursor_source as cs  # noqa: E402
import deepseek_core as m  # noqa: E402

SID_OTHER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
SID_NATIVE = "ffffffff-ffff-4fff-8fff-ffffffffffff"
SID_BORROWED = "99999999-9999-4999-8999-999999999999"
SID_MINE = "88888888-8888-4888-8888-888888888888"
SID_THEIRS = "77777777-7777-4777-8777-777777777777"


class Round4Case(visibility.RelocateVisibilityCase):
    """The throwaway store of the harness plus the ownership helpers of the
    visibility tests: a session is this plugin's only with its own marker, a
    project folder only with a record in this plugin's own import journal."""

    def _import(self, source=None, name="plan.json"):
        source = source or self.sources[harness.ALPHA]
        path, report = self.plan(source, name=name)
        self.run_cli("apply", "--report", str(path), *self.flags())
        return path, report["sessions"][0]["plan"]["targetId"]

    def _other_plugin_marker(self, session_id, relative):
        """The marker another migration tool writes: its own file name and its
        own source type."""
        directory = self.data / "v2" / "sessions" / relative
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "deepseek-migration.json").write_text(
            json.dumps(
                {"format": 1, "sourceType": "deepseek", "targetId": session_id}
            ),
            encoding="utf-8",
        )

    def _borrowed_marker(self, relative):
        """A file with this plugin's marker name that names another session."""
        directory = self.data / "v2" / "sessions" / relative
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "cursor-migration.json").write_text(
            json.dumps(
                {"format": 1, "sourceType": "cursor", "targetId": "someone-else"}
            ),
            encoding="utf-8",
        )

    def _update(self, sql, params):
        db = self._connect()
        try:
            db.execute(sql, params)
            db.commit()
        finally:
            db.close()


class RepairScopeTest(Round4Case):
    def test_repair_only_touches_sessions_this_plugin_imported(self):
        path, target = self._import()
        index = os.path.realpath(str(self.index))
        other_extra = json.dumps(
            {"sessionOrigin": "legacy-opencode", "importedFrom": "/elsewhere/other.jsonl"}
        )
        self._add_session(SID_OTHER, index, extra=other_extra, own=False)
        self._other_plugin_marker(SID_OTHER, "test/" + SID_OTHER)
        self._add_session(SID_NATIVE, index, own=False)
        borrowed_extra = json.dumps({"importedFrom": "/elsewhere/borrowed.jsonl"})
        self._add_session(SID_BORROWED, index, extra=borrowed_extra, own=False)
        self._borrowed_marker("test/" + SID_BORROWED)
        self._update(
            "UPDATE local_runtime_sessions SET title=?,"
            " extra_data_json=json_set(extra_data_json,'$.sessionOrigin','bogus')"
            " WHERE session_id=?",
            ("<user_query>坏标题</user_query>", target),
        )

        preview = self.result(self.run_cli("repair", *self.flags()))
        self.assertEqual(preview["scanned"], 1)
        self.assertEqual(preview["notOwned"], 2)
        self.assertEqual(preview["titleChanged"], 1)
        self.assertEqual(preview["originChanged"], 1)

        applied = self.result(self.run_cli("repair", "--apply", *self.flags()))
        self.assertEqual(applied["applied"], {"titles": 1, "origins": 1})
        self.assertEqual(applied["after"]["inconsistent"], 0)
        self.assertEqual(applied["after"]["invalidOrigin"], 0)
        self.assertEqual(applied["after"]["titlesWithMarkers"], 0)

        title, extra_raw, record_raw = self._session_row(
            target, "title,extra_data_json,record_json"
        )
        self.assertNotIn("<user_query>", title)
        self.assertEqual(json.loads(extra_raw)["sessionOrigin"], "local-runtime")
        record = json.loads(record_raw)
        self.assertEqual(record["title"], title)
        self.assertEqual(record["sessionOrigin"], "local-runtime")

        # Nothing this plugin cannot prove is its own was rewritten.
        self.assertEqual(
            self._session_row(SID_OTHER, "title,extra_data_json"),
            (SID_OTHER, other_extra),
        )
        self.assertEqual(
            self._session_row(SID_NATIVE, "title,extra_data_json"),
            (SID_NATIVE, "{}"),
        )
        self.assertEqual(
            self._session_row(SID_BORROWED, "title,extra_data_json"),
            (SID_BORROWED, borrowed_extra),
        )


class RepairReadbackTest(Round4Case):
    def test_readback_counts_the_markers_the_old_check_missed(self):
        path, target = self._import()
        dirty = "</user_query><manually_attached_skills><external_links>"
        self._update(
            "UPDATE local_runtime_sessions SET title=?,"
            " extra_data_json=json_set(extra_data_json,'$.importedFrom',?)"
            " WHERE session_id=?",
            (dirty, "/gone/transcript.jsonl", target),
        )
        applied = self.result(self.run_cli("repair", "--apply", *self.flags()))
        self.assertEqual(applied["sourceMissing"], 1)
        self.assertEqual(applied["uncleanable"], 1)
        self.assertEqual(applied["titleChanged"], 0)
        # The old read-back looked at five of the eight markers and would have
        # called this title clean.
        self.assertEqual(applied["after"]["titlesWithMarkers"], 1)
        self.assertEqual(self._session_row(target, "title"), (dirty,))

    def test_repair_writes_record_json_together_with_the_columns(self):
        path, target = self._import()
        self._update(
            "UPDATE local_runtime_sessions"
            " SET extra_data_json=json_set(extra_data_json,'$.sessionOrigin','bogus')"
            " WHERE session_id=?",
            (target,),
        )
        applied = self.result(self.run_cli("repair", "--apply", *self.flags()))
        self.assertEqual(applied["applied"]["origins"], 1)
        self.assertEqual(applied["after"]["inconsistent"], 0)
        title, extra_raw, record_raw = self._session_row(
            target, "title,extra_data_json,record_json"
        )
        record = json.loads(record_raw)
        self.assertEqual(record["sessionOrigin"], "local-runtime")
        self.assertEqual(record["title"], title)
        self.assertEqual(json.loads(extra_raw)["sessionOrigin"], "local-runtime")


class UndoAfterMaintenanceTest(Round4Case):
    def test_undo_still_works_after_repair(self):
        path, target = self._import()
        # The transcript's first question changed since the import, so the title
        # repair writes is not the one the undo journal recorded.
        source = self.sources[harness.ALPHA]
        rows = [
            json.loads(line)
            for line in source.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        rows[0]["message"]["content"][0]["text"] = "<user_query>改过的问题</user_query>"
        source.write_text(
            "".join(
                json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n"
                for row in rows
            ),
            encoding="utf-8",
        )
        self._update(
            "UPDATE local_runtime_sessions SET title=? WHERE session_id=?",
            ("<user_query>坏标题</user_query>", target),
        )
        applied = self.result(self.run_cli("repair", "--apply", *self.flags()))
        self.assertEqual(applied["applied"]["titles"], 1)
        self.assertEqual(self._session_row(target, "title"), ("改过的问题",))
        self.assertGreaterEqual(applied["undoJournals"]["adopted"], 1)
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertIsNone(self._session_row(target, "session_id"))
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_undo_still_refuses_a_session_that_was_used_before_maintenance(self):
        path, target = self._import()
        self._update(
            "UPDATE local_runtime_sessions SET title=? WHERE session_id=?",
            ("<user_query>坏标题</user_query>", target),
        )
        self._update(
            "INSERT INTO local_runtime_message_rows("
            "session_id,msg_id,role,turn_id,source,created_at_ms,data_json)"
            " VALUES (?,?,?,?,?,?,?)",
            (
                target,
                "msg-continued",
                "user",
                "turn-continued",
                "desktop",
                2,
                "{}",
            ),
        )
        applied = self.result(self.run_cli("repair", "--apply", *self.flags()))
        self.assertEqual(applied["applied"]["titles"], 1)
        self.assertEqual(applied["undoJournals"]["adopted"], 0)
        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=3)
        self.assertIn(target, refused.stderr)
        self.assertIsNotNone(self._session_row(target, "session_id"))

    def test_undo_still_works_after_regroup(self):
        path, target = self._import()
        index = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        self._update(
            "UPDATE local_runtime_sessions SET workspace_dir=?, project_workspace_dir=?,"
            " record_json=json_set(record_json,'$.workspaceDir',?) WHERE session_id=?",
            (index, index, index, target),
        )
        rollback = self.reports / "regroup.json"
        applied = self.result(
            self.run_cli("regroup", "--apply", "--rollback", str(rollback), *self.flags())
        )
        self.assertEqual(applied["applied"]["moved"], 1)
        self.assertEqual(self._session_row(target, "workspace_dir"), (alpha,))
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertIsNone(self._session_row(target, "session_id"))
        self.assertEqual(self.history_files(), 0)

    def test_undo_still_works_after_relocate(self):
        path, target = self._import()
        alpha = os.path.realpath(str(self.alpha))
        moved = self.projects / "alpha-moved"
        moved.mkdir()
        shutil.rmtree(str(self.alpha))
        real_candidates = relocate_sessions.cs.volume_candidates

        def candidates(candidate):
            if candidate == alpha:
                return [str(moved)]
            return real_candidates(candidate)

        with mock.patch.object(
            relocate_sessions.cs, "volume_candidates", side_effect=candidates
        ):
            with m.connect(self.database, writable=True) as db:
                report = relocate_sessions.apply(db, self.data)
        self.assertEqual(report["applied"]["sessions"], 1)
        self.assertEqual(report["applied"]["projects"], 1)
        self.assertGreaterEqual(report["undoJournals"]["adopted"], 1)
        self.assertEqual(self._session_row(target, "workspace_dir"), (str(moved),))
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertIsNone(self._session_row(target, "session_id"))
        self.assertEqual(self.counts(), self.baseline)


class RelocateScopeTest(Round4Case):
    def test_relocate_leaves_rows_it_cannot_prove_alone(self):
        path, target = self._import()
        old = str(self.tmp / "old-foreign")
        new = self.projects / "new-foreign"
        new.mkdir()
        foreign_project = self._add_project(old, own=False)
        foreign_extra = json.dumps({"importedFrom": "/elsewhere/other.jsonl"})
        self._add_session(
            SID_THEIRS,
            old,
            project_id=foreign_project,
            extra=foreign_extra,
            own=False,
        )
        empty_foreign = self._add_project(str(self.projects / "empty-foreign"), own=False)
        (self.projects / "empty-foreign").mkdir(exist_ok=True)

        alpha = os.path.realpath(str(self.alpha))
        moved = self.projects / "alpha-moved"
        moved.mkdir()
        shutil.rmtree(str(self.alpha))
        real_candidates = relocate_sessions.cs.volume_candidates

        def candidates(candidate):
            if candidate == alpha:
                return [str(moved)]
            if candidate == old:
                return [str(new)]
            return real_candidates(candidate)

        with mock.patch.object(
            relocate_sessions.cs, "volume_candidates", side_effect=candidates
        ):
            with m.connect(self.database, writable=True) as db:
                report = relocate_sessions.apply(db, self.data)

        self.assertEqual(report["applied"]["sessions"], 1)
        self.assertEqual(report["applied"]["projects"], 1)
        self.assertEqual(report["applied"]["removedProjects"], 0)
        self.assertEqual(report["applied"]["hiddenProjects"], 0)
        self.assertGreaterEqual(report["notOwned"]["sessions"], 1)
        self.assertGreaterEqual(report["notOwned"]["projects"], 1)
        self.assertGreaterEqual(report["notOwned"]["folders"], 1)

        self.assertEqual(
            self._session_row(target, "workspace_dir,project_workspace_dir"),
            (str(moved), str(moved)),
        )
        self.assertEqual(
            self._session_row(SID_THEIRS, "workspace_dir,project_workspace_dir"),
            (old, old),
        )
        foreign = self._project(foreign_project)
        self.assertEqual(foreign["workspace_dir"], old)
        self.assertEqual(foreign["hidden"], 0)
        self.assertIsNotNone(self._project(empty_foreign))
        self.assertTrue(
            any(
                item["projectId"] == foreign_project
                and item["reason"] == "not-owned"
                for item in report["keptFolders"]
            ),
            report["keptFolders"],
        )

    def test_a_fold_holding_a_folder_it_cannot_prove_is_skipped(self):
        real, link = self._symlink_alias()
        mine = self._add_project(str(real))
        theirs = self._add_project(str(link), own=False)
        self._add_session(SID_MINE, str(real), project_id=mine)
        self._add_session(SID_THEIRS, str(link), project_id=theirs, own=False)

        report = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(report["folds"], 0)
        self.assertEqual(report["skippedFolds"], 1)
        self.assertEqual(report["skippedFoldExamples"][0]["reason"], "not-owned")

    def test_a_fold_that_would_rewrite_a_foreign_session_is_skipped(self):
        real, link = self._symlink_alias()
        mine = self._add_project(str(real), display_name="mine")
        theirs = self._add_project(str(link))
        self._add_session(SID_MINE, str(real), project_id=mine)
        self._add_session(SID_THEIRS, str(link), project_id=theirs, own=False)

        report = self.result(self.run_cli("relocate", *self.flags()))
        self.assertEqual(report["folds"], 0)
        self.assertEqual(report["skippedFolds"], 1)
        self.assertEqual(report["skippedFoldExamples"][0]["reason"], "not-owned")


class RegroupScopeTest(Round4Case):
    def test_regroup_leaves_other_plugins_sessions_alone(self):
        index = os.path.realpath(str(self.index))
        beta = os.path.realpath(str(self.beta))
        other_extra = json.dumps({"importedFrom": str(self.sources[harness.ALPHA])})
        self._add_session(SID_OTHER, index, extra=other_extra, own=False)
        self._other_plugin_marker(SID_OTHER, "test/" + SID_OTHER)
        mine_extra = json.dumps({"importedFrom": str(self.sources[harness.BETA])})
        self._add_session(SID_MINE, index, extra=mine_extra)

        report = self.result(self.run_cli("regroup", *self.flags()))
        self.assertEqual(report["scanned"], 1)
        self.assertEqual(report["notOwned"], 1)
        self.assertEqual(report["movable"], 1)

        rollback = self.reports / "regroup.json"
        applied = self.result(
            self.run_cli("regroup", "--apply", "--rollback", str(rollback), *self.flags())
        )
        self.assertEqual(applied["applied"]["moved"], 1)
        self.assertEqual(self._session_row(SID_MINE, "workspace_dir"), (beta,))
        self.assertEqual(self._session_row(SID_OTHER, "workspace_dir"), (index,))


class ExitCodeTest(Round4Case):
    def test_scan_and_plan_report_an_incomplete_run_with_exit_code_2(self):
        loose = self._transcript(harness.LOOSE, None, reference=False)
        self.index.rmdir()
        self.run_cli("scan", *self.flags(), expect=2)
        self.plan(loose, name="plan.json", expect=2)
        self.index.mkdir()
        self.run_cli("scan", *self.flags())
        self.plan(loose, name="plan2.json")


class DiscoveryAndBoundaryTest(Round4Case):
    def test_default_discovery_stays_in_the_current_users_home(self):
        with mock.patch.dict(os.environ, {"HOME": str(self.home)}):
            with mock.patch.object(
                cs.os,
                "listdir",
                side_effect=AssertionError("no account directory may be listed"),
            ):
                self.assertEqual(cs._home_dirs(), [str(self.home)])

        projects = self.home / ".cursor" / "projects"
        directory = projects / "proj" / "agent-transcripts" / "sess"
        directory.mkdir(parents=True)
        (directory / "sess.jsonl").write_text("{}\n", encoding="utf-8")
        cs.set_scan_dir("")
        self.addCleanup(cs.set_scan_dir, "")
        with mock.patch.dict(os.environ, {"HOME": str(self.home)}):
            found = cs.discover()
        self.assertEqual([entry["path"] for entry in found], [str(projects)])

    def test_a_directory_link_cannot_move_the_scan_root_boundary(self):
        chosen = self.tmp / "chosen-root"
        outside = self.tmp / "outside-root"
        mine = chosen / "proj" / "agent-transcripts" / "mine"
        mine.mkdir(parents=True)
        (mine / "mine.jsonl").write_text("{}\n", encoding="utf-8")
        theirs = outside / "proj" / "agent-transcripts" / "theirs"
        theirs.mkdir(parents=True)
        (theirs / "theirs.jsonl").write_text("{}\n", encoding="utf-8")
        link = chosen / "linked"
        try:
            link.symlink_to(outside, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest("symlinks are not available here: " + str(error))
        cs.set_scan_dir(str(chosen))
        self.addCleanup(cs.set_scan_dir, "")

        self.assertEqual(cs.transcript_files(), [str(mine / "mine.jsonl")])
        self.assertTrue(cs.is_transcript(str(mine / "mine.jsonl")))
        # The same file spelled through the link, and the file it points at,
        # both lie outside the directory the user chose.
        through = str(
            link / "proj" / "agent-transcripts" / "theirs" / "theirs.jsonl"
        )
        self.assertFalse(cs.is_transcript(through))
        self.assertFalse(cs.is_transcript(str(theirs / "theirs.jsonl")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
