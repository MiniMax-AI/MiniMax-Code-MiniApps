#!/usr/bin/env python3
"""第五轮人工终审回归用例：维护基线不得吸收并发续聊，写入事务内必须复核可见性，
回滚之后要刷新导入撤销基线，重定位要维护项目归属凭据，未提交事务的项目后像不算
所有权证明。

Run from anywhere:

    python3 -B tests/test_round5_review.py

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
import test_relocate_visibility as visibility  # noqa: E402

SCRIPTS = harness.SCRIPTS
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import cursor_regroup as regroup_sessions  # noqa: E402
import cursor_repair as repair_sessions  # noqa: E402
import cursor_relocate as relocate_sessions  # noqa: E402
import deepseek_undo as undo  # noqa: E402

ALPHA = harness.ALPHA
SID_ONE = visibility.SID_ONE
UNREFERENCED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"


class MaintainBaselineTest(harness.MigrationCase):
    """维护基线刷新不得吸收提交后发生的续聊。"""

    def test_maintain_refuses_a_baseline_that_would_absorb_a_later_continuation(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        journal_path = Path(self.load(path)["batches"][0]["undo"])
        target = Path(self.data).resolve()
        journal = undo.Journal.load(journal_path, target)
        entry = [
            item
            for item in journal.data["sessions"]
            if item["targetId"] == target_id
        ][0]
        saved = dict(entry["fingerprint"])
        relative = entry["historyRelativeDir"]

        db = sqlite3.connect(str(self.database))
        db.row_factory = sqlite3.Row
        try:
            previous = undo.session_state(db, target, target_id, relative)
            self.assertIsNotNone(previous)
            # 本次维护写了 record（分组改写 workspaceDir），而提交之后、读回之前
            # 用户又续了一轮：消息行与历史文件都变了。
            current = dict(previous)
            current["record"] = "0" * 64
            current["messageRows"] = previous["messageRows"] + 1
            current["maxMessageRowId"] = (previous["maxMessageRowId"] or 0) + 1
            current["history"] = "1" * 64
            result = undo.maintain(
                db, target, {target_id: previous}, {target_id: current}, "regroup"
            )
        finally:
            db.close()

        self.assertEqual(result["adopted"], 0)
        again = undo.Journal.load(journal_path, target)
        kept = [
            item
            for item in again.data["sessions"]
            if item["targetId"] == target_id
        ][0]
        self.assertEqual(kept["fingerprint"], saved)

    def test_maintain_still_adopts_a_pure_maintenance_write(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        journal_path = Path(self.load(path)["batches"][0]["undo"])
        target = Path(self.data).resolve()
        journal = undo.Journal.load(journal_path, target)
        entry = [
            item
            for item in journal.data["sessions"]
            if item["targetId"] == target_id
        ][0]
        relative = entry["historyRelativeDir"]

        db = sqlite3.connect(str(self.database))
        db.row_factory = sqlite3.Row
        try:
            previous = undo.session_state(db, target, target_id, relative)
            current = dict(previous)
            current["record"] = "0" * 64
            result = undo.maintain(
                db, target, {target_id: previous}, {target_id: current}, "regroup"
            )
        finally:
            db.close()

        self.assertEqual(result["adopted"], 1)


class WriteTransactionVisibilityTest(visibility.RelocateVisibilityCase):
    """扫描之后项目被隐藏时，写入事务内必须复核并跳过。"""

    def test_a_target_project_hidden_after_the_scan_is_not_written_into(self):
        source = self._add_project(str(self.projects / "src"))
        target_project = self._add_project(str(self.projects / "dst"), own=False)
        self._add_session(SID_ONE, str(self.projects / "src"), project_id=source)
        fake = {
            "scanned": 1,
            "unresolved": 0,
            "notOwned": 0,
            "skipped": [],
            "changes": [
                {
                    "sessionId": SID_ONE,
                    "project": "dst",
                    "workspace": str(self.projects / "dst"),
                    "oldWorkspace": str(self.projects / "src"),
                    "oldProjectWorkspace": str(self.projects / "src"),
                    "oldProjectId": source,
                }
            ],
        }
        # 另一个连接在扫描之后把目标项目隐藏。
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_projects SET hidden=1 WHERE project_id=?",
                (target_project,),
            )
            db.commit()
        finally:
            db.close()

        with mock.patch.object(regroup_sessions, "scan", return_value=fake):
            db = self._connect()
            try:
                report = regroup_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

        self.assertEqual(report["applied"]["moved"], 0)
        self.assertEqual(len(report["visibilityConflicts"]), 1)
        self.assertEqual(report["visibilityConflicts"][0]["sessionId"], SID_ONE)
        row = self._session_record_workspace(SID_ONE)
        self.assertEqual(row, str(self.projects / "src"))

    def test_a_source_project_hidden_after_the_scan_keeps_the_session(self):
        source = self._add_project(str(self.projects / "src"))
        self._add_project(str(self.projects / "dst"), own=False)
        self._add_session(SID_ONE, str(self.projects / "src"), project_id=source)
        fake = {
            "scanned": 1,
            "unresolved": 0,
            "notOwned": 0,
            "skipped": [],
            "changes": [
                {
                    "sessionId": SID_ONE,
                    "project": "dst",
                    "workspace": str(self.projects / "dst"),
                    "oldWorkspace": str(self.projects / "src"),
                    "oldProjectWorkspace": str(self.projects / "src"),
                    "oldProjectId": source,
                }
            ],
        }
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_projects SET hidden=1 WHERE project_id=?",
                (source,),
            )
            db.commit()
        finally:
            db.close()

        with mock.patch.object(regroup_sessions, "scan", return_value=fake):
            db = self._connect()
            try:
                report = regroup_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

        self.assertEqual(report["applied"]["moved"], 0)
        self.assertEqual(len(report["visibilityConflicts"]), 1)
        self.assertEqual(
            self._session_record_workspace(SID_ONE), str(self.projects / "src")
        )


class RestoreRefreshesBaselineTest(harness.MigrationCase):
    """正常导入 → 维护 → 恢复维护 → 非强制撤销导入。"""

    def _add_alpha_reference(self, source):
        """迁入之后转录里出现指向工程目录的 @ 引用：分组据此把会话移回它原来的
        工程目录，这是一次真实的维护写入。"""
        rows = [
            json.loads(line)
            for line in source.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        rows[0]["message"]["content"][0]["text"] = (
            "<user_query>请说明 @" + str(self.alpha) + " 目录里的内容</user_query>"
        )
        source.write_text(
            "\n".join(
                json.dumps(row, ensure_ascii=False, sort_keys=True) for row in rows
            )
            + "\n",
            encoding="utf-8",
        )

    def test_undo_still_refuses_a_continuation_after_restore(self):
        source = self._transcript(UNREFERENCED, self.alpha, reference=False)
        path, report = self.plan(source, name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        index_dir = os.path.realpath(str(self.index))
        self._add_alpha_reference(source)

        rollback = self.reports / "regroup.json"
        applied = self.result(
            self.run_cli(
                "regroup", "--apply", "--rollback", str(rollback), *self.flags()
            )
        )
        self.assertEqual(applied["applied"]["moved"], 1)

        # 维护之后用户又续了一轮：消息行变了，这不是维护自己会写的字段。
        db = sqlite3.connect(str(self.database))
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

        self.run_cli("regroup", "--restore", "--rollback", str(rollback), *self.flags())
        self.assertEqual(self._session_row(target_id, "workspace_dir")[0], index_dir)

        # 回滚不得把这次续聊吸收进基线：撤销仍然拒绝，直到 --force。
        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=3)
        self.assertIn(target_id, refused.stderr)
        self.assertIsNotNone(self._session_row(target_id, "session_id"))

        self.run_cli("undo", "--report", str(path), "--force", *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_undo_without_force_after_regroup_and_restore(self):
        # 没有 @ 引用：会话落在历史索引目录，分组才有东西可写。
        source = self._transcript(UNREFERENCED, self.alpha, reference=False)
        path, report = self.plan(source, name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        index_dir = os.path.realpath(str(self.index))
        before = self._session_row(target_id, "workspace_dir")[0]
        self.assertEqual(before, index_dir)

        self._add_alpha_reference(source)

        rollback = self.reports / "regroup.json"
        applied = self.result(
            self.run_cli(
                "regroup", "--apply", "--rollback", str(rollback), *self.flags()
            )
        )
        self.assertEqual(applied["applied"]["moved"], 1)
        self.assertEqual(
            self._session_row(target_id, "workspace_dir")[0],
            os.path.realpath(str(self.alpha)),
        )

        self.run_cli("regroup", "--restore", "--rollback", str(rollback), *self.flags())
        self.assertEqual(self._session_row(target_id, "workspace_dir")[0], index_dir)

        # 回滚同步恢复了导入撤销基线：撤销不再需要 --force。
        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


class RepeatedRelocateTest(visibility.RelocateVisibilityCase):
    """同一项目连续两次卷重命名：项目 ID 不变，也不遗留旧文件夹。"""

    def _relocate(self, mapping):
        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: (mapping.get(path, ""), False),
        ):
            db = self._connect()
            try:
                return relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

    def _workspace_projects(self):
        db = self._connect()
        try:
            return [
                (row["project_id"], row["workspace_dir"])
                for row in db.execute(
                    "SELECT project_id,workspace_dir FROM local_runtime_projects"
                    " WHERE project_kind='workspace' ORDER BY project_id"
                )
            ]
        finally:
            db.close()

    def test_two_volume_renames_keep_one_project_row(self):
        old = str(self.projects / "vol-a" / "work")
        first = str(self.projects / "vol-b" / "work")
        second = str(self.projects / "vol-c" / "work")
        Path(first).mkdir(parents=True)
        Path(second).mkdir(parents=True)
        project_id = self._add_project(old)

        report = self._relocate({old: first})
        self.assertEqual(report["applied"]["projects"], 1)
        self.assertEqual(self._relocated_rows(project_id), [(project_id, first)])

        # 第二次修复仍然认得这个文件夹：维护凭据让归属证明没有随路径改写而失效。
        again = self._relocate({first: second})
        self.assertEqual(again["applied"]["projects"], 1)
        self.assertEqual(self._relocated_rows(project_id), [(project_id, second)])

    def _relocated_rows(self, project_id):
        """This plugin's own folder rows below the fake volumes: exactly one
        row must survive, and it must still be the project this run started
        with, so no stale folder is left behind at an old path."""
        rows = [
            row
            for row in self._workspace_projects()
            if row[0] == project_id or "vol-" in (row[1] or "")
        ]
        return rows


class UncommittedProjectProofTest(visibility.RelocateVisibilityCase):
    """未提交事务里写下的项目后像不能当作所有权证明。"""

    def _write_pending_journal(
        self,
        workspace,
        project_id,
        hidden,
        extra,
        session_id="never-committed",
        relative="never/committed",
    ):
        directory = self.data / "cursor-migration" / "pending-run"
        directory.mkdir(parents=True, exist_ok=True)
        data = {
            "format": "cursor-undo/1",
            "runId": "pending-run",
            "state": "active",
            "target": str(Path(self.data).resolve()),
            "agent": harness.AGENT,
            "source": str(self.scan),
            "createdAtMs": 1,
            "projects": {
                workspace: {
                    "existed": False,
                    "before": None,
                    "after": {
                        "project_id": project_id,
                        "hidden": hidden,
                        "extra_data_json": extra,
                    },
                    "sessionIds": [],
                }
            },
            "sessions": [
                {
                    "targetId": session_id,
                    "sourceId": session_id,
                    "historyRelativeDir": relative,
                    "workspace": workspace,
                    "createdDirs": [],
                    "status": "pending",
                }
            ],
        }
        (directory / "undo.json").write_text(
            json.dumps(data, ensure_ascii=False), encoding="utf-8"
        )

    def test_a_pending_project_after_image_claims_nothing(self):
        workspace = str(self.projects / "crashed")
        self._write_pending_journal(workspace, 4242, 0, "{}")
        # 提交之前就崩了：数据库里没有那次运行的会话，应用随后自己建了同目录项目。
        self._add_project(workspace, project_id=99, own=False)

        db = self._connect()
        try:
            own = undo.owned_projects(Path(self.data).resolve(), db)
        finally:
            db.close()
        self.assertNotIn(4242, own)
        self.assertNotIn(99, own)

    def test_a_committed_project_after_image_still_claims_the_folder(self):
        workspace = str(self.projects / "kept")
        project_id = self._add_project(workspace)
        db = self._connect()
        try:
            own = undo.owned_projects(Path(self.data).resolve(), db)
        finally:
            db.close()
        self.assertIn(project_id, own)

    def test_a_pending_journal_backed_by_the_database_still_claims_the_folder(self):
        workspace = str(self.projects / "crashed")
        project_id = self._add_project(workspace, own=False)
        self._add_session(SID_ONE, workspace, project_id=project_id)
        relative = "test/" + SID_ONE
        marker_path = self.data / "v2" / "sessions" / relative / "cursor-migration.json"
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        marker["undoRun"] = "pending-run"
        marker_path.write_text(json.dumps(marker, ensure_ascii=False), encoding="utf-8")
        self._write_pending_journal(workspace, project_id, 0, "{}", SID_ONE, relative)

        db = self._connect()
        try:
            own = undo.owned_projects(Path(self.data).resolve(), db)
        finally:
            db.close()
        self.assertIn(project_id, own)

        # 来源标记记着别的运行：这份日志证明不了它提交过。
        marker["undoRun"] = "another-run"
        marker_path.write_text(json.dumps(marker, ensure_ascii=False), encoding="utf-8")
        db = self._connect()
        try:
            own = undo.owned_projects(Path(self.data).resolve(), db)
        finally:
            db.close()
        self.assertNotIn(project_id, own)


class RelocateWriteTransactionVisibilityTest(visibility.RelocateVisibilityCase):
    """扫描之后项目被隐藏时，路径修复的写入事务内必须复核并跳过。"""

    def _fake(self, source, target_workspace):
        return {
            "scanned": 1,
            "entries": [
                {
                    "sessionId": SID_ONE,
                    "projectId": source,
                    "workspace": target_workspace,
                    "oldWorkspace": str(self.projects / "src"),
                    "projectWorkspace": target_workspace,
                    "oldProjectWorkspace": str(self.projects / "src"),
                    "recordWorkspace": target_workspace,
                    "oldRecordWorkspace": str(self.projects / "src"),
                }
            ],
            "projects": [],
            "projectConflicts": [],
            "sessionConflicts": [],
            "folds": [],
            "skippedFolds": [],
            "notOwned": {"sessions": 0, "projects": 0, "folders": 0},
            "removable": [],
            "clearable": [],
            "keptFolders": [],
            "unresolved": [],
            "paths": {},
        }

    def _apply_with(self, fake):
        with mock.patch.object(relocate_sessions, "scan", return_value=fake):
            db = self._connect()
            try:
                return relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

    def test_a_target_project_hidden_after_the_scan_is_not_written_into(self):
        source = self._add_project(str(self.projects / "src"))
        target_project = self._add_project(str(self.projects / "dst"), own=False)
        self._add_session(SID_ONE, str(self.projects / "src"), project_id=source)
        fake = self._fake(source, str(self.projects / "dst"))
        # 另一个连接在扫描之后把目标项目隐藏。
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_projects SET hidden=1 WHERE project_id=?",
                (target_project,),
            )
            db.commit()
        finally:
            db.close()

        report = self._apply_with(fake)

        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertEqual(len(report["visibilityConflicts"]), 1)
        self.assertEqual(report["visibilityConflicts"][0]["sessionId"], SID_ONE)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir")[0], str(self.projects / "src")
        )

    def test_a_source_project_hidden_after_the_scan_keeps_the_session(self):
        source = self._add_project(str(self.projects / "src"))
        self._add_project(str(self.projects / "dst"), own=False)
        self._add_session(SID_ONE, str(self.projects / "src"), project_id=source)
        fake = self._fake(source, str(self.projects / "dst"))
        db = self._connect()
        try:
            db.execute(
                "UPDATE local_runtime_projects SET hidden=1 WHERE project_id=?",
                (source,),
            )
            db.commit()
        finally:
            db.close()

        report = self._apply_with(fake)

        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertEqual(len(report["visibilityConflicts"]), 1)
        self.assertEqual(
            self._session_row(SID_ONE, "workspace_dir")[0], str(self.projects / "src")
        )


class RetainedProjectCredentialTest(visibility.RelocateVisibilityCase):
    """回滚时保留在当前路径的项目，维护凭据必须留着。"""

    def _apply(self, mapping):
        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: (mapping.get(path, ""), False),
        ):
            db = self._connect()
            try:
                return relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

    def test_a_retained_project_keeps_its_ownership_credential(self):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        second = str(self.projects / "vol-c" / "work")
        Path(new).mkdir(parents=True)
        Path(second).mkdir(parents=True)
        project_id = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project_id)
        target = Path(self.data).resolve()

        applied = self._apply({old: new})
        self.assertEqual(applied["applied"]["projects"], 1)
        self.assertIn(project_id, undo.maintained_projects(target))

        # 这次运行之后才有别的会话加入这个文件夹：回滚把它留在当前路径。
        self._add_session(visibility.SID_LATER, new, project_id=project_id)
        db = self._connect()
        try:
            restored = relocate_sessions.restore(db, applied["journal"], target)
        finally:
            db.close()
        self.assertEqual(
            [item["reason"] for item in restored["retainedProjects"]],
            ["later-sessions"],
        )
        self.assertIn(project_id, undo.maintained_projects(target))

        # 下一次修复仍然认得这个文件夹：再改一次卷名，它照样被改路径。
        again = self._apply({new: second})
        self.assertEqual(again["applied"]["projects"], 1)
        self.assertEqual(self._project(project_id)["workspace_dir"], second)


class RelocateRestoreBaselineTest(harness.MigrationCase):
    """真实导入 → 路径修复 → 回滚 → 非强制撤销导入。"""

    def _apply(self, mapping):
        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: (mapping.get(path, ""), False),
        ):
            db = sqlite3.connect(str(self.database))
            db.row_factory = sqlite3.Row
            try:
                return relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

    def _restore(self, journal):
        db = sqlite3.connect(str(self.database))
        db.row_factory = sqlite3.Row
        try:
            return relocate_sessions.restore(db, journal, Path(self.data).resolve())
        finally:
            db.close()

    def _import_and_move(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        stored, project_workspace = self._session_row(
            target_id, "workspace_dir,project_workspace_dir"
        )
        new = str(self.projects / "alpha-moved")
        os.rename(stored, new)
        db = sqlite3.connect("file:" + str(self.database) + "?mode=ro", uri=True)
        try:
            workspaces = [
                row[0]
                for row in db.execute(
                    "SELECT workspace_dir FROM local_runtime_projects"
                    " WHERE project_kind='workspace'"
                )
            ]
        finally:
            db.close()
        mapping = {
            value: new
            for value in [stored, project_workspace] + workspaces
            if value
        }
        return path, target_id, stored, new, mapping

    def test_undo_without_force_after_relocate_and_restore(self):
        path, target_id, stored, new, mapping = self._import_and_move()
        target = Path(self.data).resolve()

        applied = self._apply(mapping)
        self.assertEqual(applied["applied"]["projects"], 1)
        self.assertEqual(applied["applied"]["sessions"], 1)
        self.assertEqual(self._session_row(target_id, "workspace_dir")[0], new)
        project_id = self._session_row(target_id, "project_id")[0]
        self.assertIn(project_id, undo.maintained_projects(target))

        restored = self._restore(applied["journal"])
        self.assertEqual(restored["projectsRestored"], 1)
        self.assertEqual(restored["restored"], 1)
        self.assertEqual(self._session_row(target_id, "workspace_dir")[0], stored)
        # 确实回滚掉的项目的维护凭据随之撤销。
        self.assertNotIn(project_id, undo.maintained_projects(target))

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)

    def test_undo_forgets_the_credential_of_a_project_it_removes(self):
        path, target_id, stored, new, mapping = self._import_and_move()
        target = Path(self.data).resolve()

        applied = self._apply(mapping)
        self.assertEqual(applied["applied"]["projects"], 1)
        project_id = self._session_row(target_id, "project_id")[0]
        self.assertIn(project_id, undo.maintained_projects(target))

        self.run_cli("undo", "--report", str(path), *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)
        self.assertNotIn(project_id, undo.maintained_projects(target))


class SkippedSessionBaselineTest(harness.MigrationCase):
    """回滚跳过某条会话时，不得把它现在的状态吸收进撤销基线。"""

    def test_a_session_the_restore_skipped_keeps_its_import_baseline(self):
        source = self._transcript(UNREFERENCED, self.alpha, reference=False)
        path, report = self.plan(source, name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]
        rows = [
            json.loads(line)
            for line in source.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        rows[0]["message"]["content"][0]["text"] = (
            "<user_query>请说明 @" + str(self.alpha) + " 目录里的内容</user_query>"
        )
        source.write_text(
            "\n".join(
                json.dumps(row, ensure_ascii=False, sort_keys=True) for row in rows
            )
            + "\n",
            encoding="utf-8",
        )
        rollback = self.reports / "regroup.json"
        self.run_cli("regroup", "--apply", "--rollback", str(rollback), *self.flags())

        # 维护之后，用户或应用把这条会话的工作目录改到了别处。
        other = os.path.realpath(str(self.beta))
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET workspace_dir=?,"
                " project_workspace_dir=?,"
                " record_json=json_set(record_json,'$.workspaceDir',?)"
                " WHERE session_id=?",
                (other, other, other, target_id),
            )
            db.commit()
        finally:
            db.close()

        restored = self.result(
            self.run_cli("regroup", "--restore", "--rollback", str(rollback), *self.flags())
        )
        self.assertEqual(restored["restored"], 0)
        self.assertEqual(restored["undoJournals"]["adopted"], 0)

        # 这次改动不是回滚写出来的：撤销仍然拒绝，直到 --force。
        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=3)
        self.assertIn(target_id, refused.stderr)


class RepairBaselineWindowTest(harness.MigrationCase):
    """标题修复提交之后、基线刷新之前发生的改动，不得被吸收进导入撤销基线。"""

    def test_a_rename_right_after_the_repair_commit_is_not_absorbed(self):
        path, report = self.plan(self.sources[ALPHA], name="plan.json")
        self.run_cli("apply", "--report", str(path), *self.flags())
        target_id = report["sessions"][0]["plan"]["targetId"]

        # 让这次修复真的会改写标题：转录里的第一个问题已经变了，库里存的标题
        # 还带着 Cursor 的包装标记。
        source = self.sources[ALPHA]
        rows = [
            json.loads(line)
            for line in source.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        rows[0]["message"]["content"][0]["text"] = "<user_query>改过的问题</user_query>"
        source.write_text(
            "\n".join(
                json.dumps(row, ensure_ascii=False, sort_keys=True) for row in rows
            )
            + "\n",
            encoding="utf-8",
        )
        db = sqlite3.connect(str(self.database))
        try:
            db.execute(
                "UPDATE local_runtime_sessions SET title=? WHERE session_id=?",
                ("<user_query>坏标题</user_query>", target_id),
            )
            db.commit()
        finally:
            db.close()

        renamed = []

        def rename_after_commit():
            """修复刚提交、命令还没读回状态时，用户在任务列表里改了标题：
            标题与 record_json 都在修复自己会写的字段里，所以只有把写后状态放在
            提交之前采集，才不会把这次改名当成修复的结果吸收进基线。"""
            other = sqlite3.connect(str(self.database))
            try:
                other.execute(
                    "UPDATE local_runtime_sessions SET title=?,"
                    " record_json=json_set(record_json,'$.title',?)"
                    " WHERE session_id=?",
                    ("用户改过的标题", "用户改过的标题", target_id),
                )
                other.commit()
            finally:
                other.close()
            renamed.append(target_id)

        class AfterCommit(sqlite3.Connection):
            def commit(self):
                super().commit()
                rename_after_commit()

        db = sqlite3.connect(str(self.database), factory=AfterCommit)
        db.row_factory = sqlite3.Row
        try:
            applied = repair_sessions.apply(db, Path(self.data).resolve())
        finally:
            db.close()

        self.assertEqual(renamed, [target_id])
        self.assertEqual(applied["applied"]["titles"], 1)
        # 修复自己写出的状态被采用为新基线……
        self.assertEqual(applied["undoJournals"]["adopted"], 1)

        # ……提交之后的改名不算：撤销照样拒绝，直到 --force。
        refused = self.run_cli("undo", "--report", str(path), *self.flags(), expect=3)
        self.assertIn(target_id, refused.stderr)
        self.assertIsNotNone(self._session_row(target_id, "session_id"))

        self.run_cli("undo", "--report", str(path), "--force", *self.flags())
        self.assertEqual(self.counts(), self.baseline)
        self.assertEqual(self.history_files(), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
