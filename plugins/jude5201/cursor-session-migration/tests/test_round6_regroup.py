#!/usr/bin/env python3
"""第六轮审核回归用例：回滚记录只收录本次真正写入的会话与项目。

Run from anywhere:

    python3 -B tests/test_round6_regroup.py

Every test builds its own throwaway data directory under the system temp
directory and removes it afterwards. Nothing outside that directory is read or
written, and no bytecode is left in the package.

What this round pins down:

- a session the app moved to the target directory after the scan is not written
  by apply, so it is left out of the rollback journal and a later restore does
  not undo the app's own move;
- when every update is skipped no rollback file is written;
- restore still accepts a journal in the old full-scan format;
- a project folder this run did not create never enters the rollback journal,
  even when it stands at the directory of a session that was skipped, while a
  folder this run did create is listed and dropped on restore.
"""

import argparse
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
import test_relocate_visibility as visibility  # noqa: E402

SCRIPTS = harness.SCRIPTS
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import cursor_regroup as regroup_sessions  # noqa: E402
import cursor_source as cs  # noqa: E402
import import_cursor  # noqa: E402

SID_ONE = visibility.SID_ONE
SID_TWO = visibility.SID_TWO


class RegroupJournalFilterTest(visibility.RelocateVisibilityCase):
    """回滚记录只包含本次真正写入的会话。"""

    def _move_after_scan(self, session_id, workspace):
        """扫描之后由应用自己把会话移到目标目录，三个工作目录字段一起改。"""
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET workspace_dir=?,"
                " project_workspace_dir=?,"
                " record_json=json_set(record_json,'$.workspaceDir',?)"
                " WHERE session_id=?",
                (workspace, workspace, workspace, session_id),
            )
            db.commit()
        finally:
            db.close()

    def _scan_then_app_moves(self, moved_ids, workspace):
        """wrap scan()：扫描返回后、写入事务开始前，应用移走这些会话。"""
        real_scan = regroup_sessions.scan

        def wrapped(db, target):
            result = real_scan(db, target)
            for session_id in moved_ids:
                self._move_after_scan(session_id, workspace)
            return result

        return mock.patch.object(regroup_sessions, "scan", side_effect=wrapped)

    def _setup_two_sessions(self):
        # 进程内直接调用 scan/apply 时，扫描根由 CLI 的 --scan-dir 决定。
        cs.set_scan_dir(str(self.scan))
        self.addCleanup(cs.set_scan_dir, "")
        index = os.path.realpath(str(self.index))
        alpha = os.path.realpath(str(self.alpha))
        extra = json.dumps({"importedFrom": str(self.sources[harness.ALPHA])})
        self._add_session(SID_ONE, index, extra=extra)
        self._add_session(SID_TWO, index, extra=extra)
        return index, alpha

    def test_a_session_the_app_moved_after_the_scan_stays_out_of_the_journal(self):
        index, alpha = self._setup_two_sessions()
        target = Path(self.data).resolve()

        # 应用只把 SID_ONE 移到了目标目录；SID_TWO 仍留在索引目录，等待本次写入。
        with self._scan_then_app_moves([SID_ONE], alpha):
            db = self._connect()
            try:
                report = regroup_sessions.apply(db, target)
            finally:
                db.close()

        self.assertEqual(report["applied"]["moved"], 1)
        entries = report["journal"]["entries"]
        self.assertEqual([entry["sessionId"] for entry in entries], [SID_TWO])
        # 被跳过的那条没有写入，本次也没有因它新建项目。
        self.assertEqual(report["journal"]["createdProjects"], [])
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )

        # 随后还原：不得把应用自己的移动撤掉，只回滚本次真正写入的那条。
        db = self._connect()
        try:
            restored = regroup_sessions.restore(db, report["journal"], target)
        finally:
            db.close()
        self.assertEqual(restored["restored"], 1)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (alpha, alpha),
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir,project_workspace_dir"),
            (index, index),
        )

    def test_all_updates_skipped_writes_no_rollback_file(self):
        index, alpha = self._setup_two_sessions()
        rollback = self.reports / "regroup.json"
        args = argparse.Namespace(
            data_dir=str(self.data),
            scan_dir=str(self.scan),
            agent=harness.AGENT,
            apply=True,
            rollback=str(rollback),
            restore=False,
        )

        # 两条会话都被应用在扫描之后移到目标目录：本次全部写入被跳过。
        with self._scan_then_app_moves([SID_ONE, SID_TWO], alpha):
            code, result = import_cursor.run_regroup(args)

        self.assertEqual(code, 0)
        self.assertEqual(result["applied"]["moved"], 0)
        self.assertIsNone(result["rollback"])
        self.assertFalse(rollback.exists())
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir"), (alpha,)
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir"), (alpha,)
        )

    def test_restore_still_accepts_an_old_full_scan_journal(self):
        index, alpha = self._setup_two_sessions()
        rollback = self.reports / "regroup.json"
        self.run_cli(
            "regroup", "--apply", "--rollback", str(rollback), *self.flags()
        )
        saved = self.load(rollback)
        self.assertEqual(
            sorted(entry["sessionId"] for entry in saved["entries"]),
            sorted([SID_ONE, SID_TWO]),
        )

        # 旧格式：entries 是全量扫描结果，没有 createdProjects。
        legacy = {"entries": saved["entries"]}
        target = Path(self.data).resolve()
        db = self._connect()
        try:
            restored = regroup_sessions.restore(db, legacy, target)
        finally:
            db.close()

        self.assertEqual(restored["restored"], 2)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (index, index),
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir,project_workspace_dir"),
            (index, index),
        )


class RegroupCreatedProjectsTest(visibility.RelocateVisibilityCase):
    """回滚记录里的项目只收录本次真正写入会话而新建的文件夹。"""

    def _setup_two_projects(self):
        # 进程内直接调用 scan/apply 时，扫描根由 CLI 的 --scan-dir 决定。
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

    def _project_id(self, workspace):
        db = self._connect()
        try:
            row = db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (workspace,),
            ).fetchone()
        finally:
            db.close()
        return row[0] if row is not None else None

    def _move_session(self, session_id, workspace):
        """由应用自己把会话移到另一个目录，三个工作目录字段一起改。"""
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET workspace_dir=?,"
                " project_workspace_dir=?,"
                " record_json=json_set(record_json,'$.workspaceDir',?)"
                " WHERE session_id=?",
                (workspace, workspace, workspace, session_id),
            )
            db.commit()
        finally:
            db.close()

    def _app_moves_after_scan(self, session_id, workspace):
        """wrap scan()：扫描返回后、写入事务开始前，应用移走这条会话。"""
        real_scan = regroup_sessions.scan

        def wrapped(db, target):
            result = real_scan(db, target)
            self._move_session(session_id, workspace)
            return result

        return mock.patch.object(regroup_sessions, "scan", side_effect=wrapped)

    def _foreign_folder_after_the_list_is_read(self, workspace, folder):
        """本次写入已经读到文件夹清单之后，目标目录上出现一个不是本次创建的文件夹。

        写锁之内不会有别的连接写进来，所以这个状态只能由测试直接摆出来：它钉住的
        是筛选规则本身——回滚记录只认本次写入会话之后新建的文件夹，与清单在哪里读
        无关；清单一旦被挪到事务之外，这个状态就是应用在扫描之后自己建了文件夹。
        """
        real_existing = regroup_sessions.existing_projects

        def wrapped(db):
            known = real_existing(db)
            cursor = db.execute(
                "INSERT INTO local_runtime_projects(project_kind,workspace_dir,"
                "pinned,hidden,extra_data_json,created_at_ms,updated_at_ms)"
                " VALUES ('workspace',?,0,0,'{}',7,7)",
                (workspace,),
            )
            folder["projectId"] = cursor.lastrowid
            return known

        return mock.patch.object(
            regroup_sessions, "existing_projects", side_effect=wrapped
        )

    def test_folders_this_run_created_are_listed_and_dropped_on_restore(self):
        index, alpha, beta = self._setup_two_projects()
        target = Path(self.data).resolve()

        db = self._connect()
        try:
            report = regroup_sessions.apply(db, target)
        finally:
            db.close()

        self.assertEqual(report["applied"]["moved"], 2)
        self.assertEqual(
            sorted(report["journal"]["createdProjects"]),
            sorted([self._project_id(alpha), self._project_id(beta)]),
        )

        db = self._connect()
        try:
            restored = regroup_sessions.restore(db, report["journal"], target)
        finally:
            db.close()

        self.assertEqual(restored["restored"], 2)
        self.assertEqual(restored["droppedProjects"], 2)
        self.assertIsNone(self._project_id(alpha))
        self.assertIsNone(self._project_id(beta))
        self.assertEqual(self._session_row(SID_ONE, "workspace_dir"), (index,))
        self.assertEqual(self._session_row(SID_TWO, "workspace_dir"), (index,))

    def test_a_folder_this_run_did_not_create_is_never_listed_for_rollback(self):
        index, alpha, beta = self._setup_two_projects()
        target = Path(self.data).resolve()
        gamma = self.projects / "gamma"
        gamma.mkdir()
        gamma = os.path.realpath(str(gamma))
        folder = {}

        # 应用在扫描之后把 SID_ONE 移到了别的目录：本次写入跳过它，它的目标目录
        # alpha 上本次没有写入任何会话。
        with self._app_moves_after_scan(SID_ONE, gamma), (
            self._foreign_folder_after_the_list_is_read(alpha, folder)
        ):
            db = self._connect()
            try:
                report = regroup_sessions.apply(db, target)
            finally:
                db.close()

        self.assertEqual(report["applied"]["moved"], 1)
        self.assertEqual(
            [entry["sessionId"] for entry in report["journal"]["entries"]], [SID_TWO]
        )
        # alpha 上的文件夹不是本次创建的：不得进入回滚记录。
        self.assertEqual(
            report["journal"]["createdProjects"], [self._project_id(beta)]
        )
        self.assertNotIn(folder["projectId"], report["journal"]["createdProjects"])

        db = self._connect()
        try:
            restored = regroup_sessions.restore(db, report["journal"], target)
        finally:
            db.close()

        self.assertEqual(restored["restored"], 1)
        self.assertEqual(restored["droppedProjects"], 1)
        # 还原只撤掉本次写入的那条；应用自己移动的会话与它自己的文件夹原样保留。
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir,project_workspace_dir"),
            (gamma, gamma),
        )
        self.assertEqual(
            self._session_row(SID_TWO, "workspace_dir,project_workspace_dir"),
            (index, index),
        )
        self.assertEqual(self._project_id(alpha), folder["projectId"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
