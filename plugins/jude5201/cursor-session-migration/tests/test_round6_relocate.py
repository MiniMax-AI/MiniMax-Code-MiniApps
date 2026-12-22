#!/usr/bin/env python3
"""第六轮审核回归用例：共享来源项目不得整体隐藏或重定位，写事务内复核项目归属，
回滚记录只含真正写入的行，还原时恢复操作前的项目维护凭据；扫描之后目标目录被占用
时整条跳过并报告冲突，apply 阶段的会话冲突进摘要，回滚自己新建的项目行留下凭据，
同一份回滚记录重复还原与第一次还原结果一致；重放一份更早的回滚记录时，后来正常
重定位留下的归属凭据原样保留，项目行本身不动。

Run from anywhere:

    python3 -B tests/test_round6_relocate.py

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
import cursor_relocate as relocate_sessions  # noqa: E402
import deepseek_undo as undo  # noqa: E402

SID_ONE = visibility.SID_ONE
SID_NATIVE = "12121212-1212-4121-8121-121212121212"


class Round6RelocateCase(visibility.RelocateVisibilityCase):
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

    def _scan(self, mapping):
        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: (mapping.get(path, ""), False),
        ):
            db = self._connect()
            try:
                return relocate_sessions.scan(db, Path(self.data).resolve())
            finally:
                db.close()

    def _restore(self, journal):
        db = self._connect()
        try:
            return relocate_sessions.restore(db, journal, Path(self.data).resolve())
        finally:
            db.close()

    def _session(self, session_id):
        return self._session_row(
            session_id, "project_id,workspace_dir,project_workspace_dir"
        )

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


class MixedSourceStaleFolderTest(Round6RelocateCase):
    """混合来源项目的失效目录不得整体隐藏。"""

    def test_a_stale_shared_project_is_kept_with_its_source_reason(self):
        old = str(self.projects / "gone" / "work")
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        self._add_session(SID_NATIVE, old, project_id=project, own=False)

        preview = self._scan({})
        self.assertEqual(preview["clearable"], [])
        kept = [
            item
            for item in preview["keptFolders"]
            if item["projectId"] == project
        ]
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0]["reason"], "not-owned-members")

        report = self._apply({})
        self.assertEqual(report["applied"]["hiddenProjects"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item["reason"] == "not-owned-members"
                for item in report["keptFolders"]
            ),
            report["keptFolders"],
        )
        row = self._project(project)
        self.assertEqual(row["hidden"], 0)
        self.assertEqual(row["extra_data_json"], "{}")
        self.assertEqual(row["workspace_dir"], old)
        self.assertEqual(self._session(SID_NATIVE), (project, old, old))
        self.assertEqual(self._session(SID_ONE), (project, old, old))
        self.assertEqual(self._inconsistent_sessions(), 0)
        self.assertEqual(report["journal"]["hiddenProjects"], [])


class SharedProjectRelocateTest(Round6RelocateCase):
    """共享来源项目的跨卷重定位必须整体跳过并保持归属一致。"""

    def test_a_shared_project_with_a_native_session_is_not_relocated(self):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        os.makedirs(new)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        self._add_session(SID_NATIVE, old, project_id=project, own=False)

        report = self._apply({old: new})
        self.assertEqual(report["applied"]["projects"], 0)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item.get("reason") == "not-owned-members"
                for item in report["conflictExamples"]
            ),
            report["conflictExamples"],
        )
        self.assertTrue(
            any(
                item["sessionId"] == SID_ONE
                and item.get("reason") == "not-owned-members"
                for item in report["sessionConflictExamples"]
            ),
            report["sessionConflictExamples"],
        )
        self.assertEqual(self._project(project)["workspace_dir"], old)
        self.assertEqual(self._session(SID_NATIVE), (project, old, old))
        self.assertEqual(self._session(SID_ONE), (project, old, old))
        self.assertEqual(self._inconsistent_sessions(), 0)
        target = Path(self.data).resolve()
        self.assertNotIn(project, undo.maintained_projects(target))
        self.assertEqual(report["journal"]["projects"], [])
        self.assertEqual(report["journal"]["entries"], [])

    def test_a_foreign_member_added_after_the_scan_keeps_the_project(self):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        os.makedirs(new)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        real_scan = relocate_sessions.scan

        def scanning(db, target):
            result = real_scan(db, target)
            self.assertEqual(len(result["projects"]), 1)
            # 另一个连接在扫描之后把原生会话加进共享项目。
            self._add_session(SID_NATIVE, old, project_id=project, own=False)
            return result

        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: ({old: new}.get(path, ""), False),
        ), mock.patch.object(relocate_sessions, "scan", side_effect=scanning):
            db = self._connect()
            try:
                report = relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

        self.assertEqual(report["applied"]["projects"], 0)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item.get("reason") == "not-owned-members"
                for item in report["conflictExamples"]
            ),
            report["conflictExamples"],
        )
        self.assertEqual(self._project(project)["workspace_dir"], old)
        self.assertEqual(self._session(SID_NATIVE), (project, old, old))
        self.assertEqual(self._session(SID_ONE), (project, old, old))
        self.assertEqual(self._inconsistent_sessions(), 0)
        target = Path(self.data).resolve()
        self.assertNotIn(project, undo.maintained_projects(target))
        self.assertEqual(report["journal"]["projects"], [])
        self.assertEqual(report["journal"]["entries"], [])


class ConcurrentProjectChangeTest(Round6RelocateCase):
    """扫描之后项目被隐藏或修改额外数据：写事务内复核必须跳过。"""

    def _apply_after(self, setup_sql, params):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        os.makedirs(new)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        real_scan = relocate_sessions.scan
        observed = []

        def scanning(db, target):
            result = real_scan(db, target)
            observed.append(len(result["projects"]))
            other = sqlite3.connect(str(self.database))
            try:
                other.execute(setup_sql, params(project))
                other.commit()
            finally:
                other.close()
            return result

        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: ({old: new}.get(path, ""), False),
        ), mock.patch.object(relocate_sessions, "scan", side_effect=scanning):
            db = self._connect()
            try:
                report = relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()
        self.assertEqual(observed, [1])
        return project, old, report

    def test_a_project_hidden_after_the_scan_is_skipped_without_credential(self):
        project, old, report = self._apply_after(
            "UPDATE local_runtime_projects SET hidden=1 WHERE project_id=?",
            lambda project: (project,),
        )
        self.assertEqual(report["applied"]["projects"], 0)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project and item.get("reason") == "not-owned"
                for item in report["conflictExamples"]
            ),
            report["conflictExamples"],
        )
        row = self._project(project)
        self.assertEqual(row["hidden"], 1)
        self.assertEqual(row["workspace_dir"], old)
        self.assertEqual(self._session(SID_ONE), (project, old, old))
        self.assertEqual(self._inconsistent_sessions(), 0)
        target = Path(self.data).resolve()
        self.assertNotIn(project, undo.maintained_projects(target))
        self.assertEqual(report["journal"]["projects"], [])
        self.assertEqual(report["journal"]["entries"], [])

    def test_project_extra_data_changed_after_the_scan_is_skipped(self):
        changed = '{"user":true}'
        project, old, report = self._apply_after(
            "UPDATE local_runtime_projects SET extra_data_json=?"
            " WHERE project_id=?",
            lambda project: (changed, project),
        )
        self.assertEqual(report["applied"]["projects"], 0)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project and item.get("reason") == "not-owned"
                for item in report["conflictExamples"]
            ),
            report["conflictExamples"],
        )
        row = self._project(project)
        self.assertEqual(row["extra_data_json"], changed)
        self.assertEqual(row["workspace_dir"], old)
        self.assertEqual(self._session(SID_ONE), (project, old, old))
        self.assertEqual(self._inconsistent_sessions(), 0)
        target = Path(self.data).resolve()
        self.assertNotIn(project, undo.maintained_projects(target))
        self.assertEqual(report["journal"]["projects"], [])
        self.assertEqual(report["journal"]["entries"], [])


class CredentialRoundTripTest(Round6RelocateCase):
    """两次重定位 → 还原第二次 → 再次重定位，凭据必须回到操作前的样子。"""

    def test_restoring_the_second_relocation_keeps_the_first_credential(self):
        old = str(self.projects / "vol-a" / "work")
        first = str(self.projects / "vol-b" / "work")
        second = str(self.projects / "vol-c" / "work")
        third = str(self.projects / "vol-d" / "work")
        os.makedirs(first)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        target = Path(self.data).resolve()

        applied_one = self._apply({old: first})
        self.assertEqual(applied_one["applied"]["projects"], 1)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], first
        )
        self.assertIsNone(applied_one["journal"]["projectCredentials"][str(project)])

        # 第一次落脚的卷随后卸载，第二次重定位把它搬到新卷。
        os.rmdir(first)
        os.makedirs(second)
        applied_two = self._apply({first: second})
        self.assertEqual(applied_two["applied"]["projects"], 1)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], second
        )
        previous = applied_two["journal"]["projectCredentials"][str(project)]
        self.assertIsInstance(previous, dict)
        self.assertEqual(previous["workspace"], first)

        restored = self._restore(applied_two["journal"])
        self.assertEqual(restored["projectsRestored"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], first)
        self.assertEqual(
            self._session(SID_ONE), (project, first, first)
        )
        maintained = undo.maintained_projects(target)
        self.assertIn(project, maintained)
        self.assertEqual(maintained[project]["workspace"], first)
        self.assertEqual(self._inconsistent_sessions(), 0)

        os.makedirs(third)
        applied_three = self._apply({first: third})
        self.assertEqual(applied_three["applied"]["projects"], 1)
        self.assertEqual(applied_three["applied"]["sessions"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], third)
        self.assertEqual(
            self._session(SID_ONE), (project, third, third)
        )
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], third
        )
        self.assertEqual(self._inconsistent_sessions(), 0)


class TargetOccupiedTest(Round6RelocateCase):
    """扫描之后目标目录被新建项目占用：整条跳过并报告冲突，不得整次失败。"""

    def test_a_project_created_at_the_target_after_the_scan_blocks_the_run(self):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        os.makedirs(new)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        real_scan = relocate_sessions.scan
        observed = []
        others = []

        def scanning(db, target):
            result = real_scan(db, target)
            observed.append(len(result["projects"]))
            # 另一个连接在扫描之后在目标目录上建了一个项目。
            others.append(self._add_project(new, own=False))
            return result

        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: ({old: new}.get(path, ""), False),
        ), mock.patch.object(relocate_sessions, "scan", side_effect=scanning):
            db = self._connect()
            try:
                report = relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

        self.assertEqual(observed, [1])
        self.assertEqual(report["applied"]["projects"], 0)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item.get("reason") == "workspace-occupied"
                for item in report["conflictExamples"]
            ),
            report["conflictExamples"],
        )
        self.assertTrue(
            any(
                item["sessionId"] == SID_ONE
                and item.get("reason") == "workspace-occupied"
                for item in report["sessionConflictExamples"]
            ),
            report["sessionConflictExamples"],
        )
        # 目标目录上的另一个项目原样不动；原项目留在旧目录，会话本身没有被改写，
        # 只是它的目录仍然不存在，按既有规则作为失效目录被带出侧栏。
        self.assertEqual(self._project(project)["workspace_dir"], old)
        self.assertEqual(self._project(project)["hidden"], 1)
        self.assertEqual(report["applied"]["hiddenProjects"], 1)
        self.assertEqual(self._session(SID_ONE), (project, old, old))
        self.assertEqual(self._inconsistent_sessions(), 0)
        self.assertEqual(report["journal"]["projects"], [])
        self.assertEqual(report["journal"]["entries"], [])
        self.assertEqual(self._project(others[0])["workspace_dir"], new)
        self.assertEqual(self._project(others[0])["hidden"], 0)


class SummaryConflictTest(Round6RelocateCase):
    """apply 阶段新增的会话冲突必须进摘要。"""

    def test_a_session_conflict_found_while_writing_reaches_the_summary(self):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        os.makedirs(new)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        real_scan = relocate_sessions.scan

        def scanning(db, target):
            result = real_scan(db, target)
            other = sqlite3.connect(str(self.database))
            try:
                other.execute(
                    "UPDATE local_runtime_projects SET hidden=1 WHERE project_id=?",
                    (project,),
                )
                other.commit()
            finally:
                other.close()
            return result

        with mock.patch.object(
            relocate_sessions,
            "_lookup",
            side_effect=lambda path, cache: ({old: new}.get(path, ""), False),
        ), mock.patch.object(relocate_sessions, "scan", side_effect=scanning):
            db = self._connect()
            try:
                report = relocate_sessions.apply(db, Path(self.data).resolve())
            finally:
                db.close()

        self.assertEqual(report["applied"]["projects"], 0)
        self.assertEqual(report["applied"]["sessions"], 0)
        self.assertEqual(report["sessionConflicts"], 1)
        self.assertEqual(
            [item["sessionId"] for item in report["sessionConflictExamples"]],
            [SID_ONE],
        )
        self.assertEqual(report["sessionConflictExamples"][0]["reason"], "not-owned")
        self.assertEqual(
            [item["sessionId"] for item in report["journal"]["sessionConflicts"]],
            [SID_ONE],
        )
        self.assertEqual(
            [item["sessionId"] for item in report["visibilityConflicts"]], [SID_ONE]
        )


class RestoredProjectCredentialTest(Round6RelocateCase):
    """回滚自己在还原目录上新建的项目行必须留下维护凭据。"""

    def test_a_project_row_the_rollback_creates_is_recorded_as_owned(self):
        old = str(self.projects / "vol-a" / "work")
        new = str(self.projects / "vol-b" / "work")
        third = str(self.projects / "vol-c" / "work")
        os.makedirs(new)
        project = self._add_project(old)
        self._add_session(SID_ONE, old, project_id=project)
        target = Path(self.data).resolve()

        applied = self._apply({old: new})
        self.assertEqual(applied["applied"]["projects"], 1)
        self.assertEqual(applied["applied"]["sessions"], 1)

        # 应用随后往这个项目里加了一条原生会话：还原时项目必须留在当前路径。
        self._add_session(SID_NATIVE, new, project_id=project, own=False)
        restored = self._restore(applied["journal"])
        self.assertEqual(restored["restored"], 1)
        self.assertTrue(
            any(
                item["projectId"] == project and item["reason"] == "later-sessions"
                for item in restored["retainedProjects"]
            ),
            restored["retainedProjects"],
        )
        self.assertEqual(self._project(project)["workspace_dir"], new)
        created = restored["createdProjects"]
        self.assertEqual(len(created), 1)
        folder = created[0]
        self.assertEqual(self._session(SID_ONE), (folder, old, old))
        self.assertEqual(self._session(SID_NATIVE), (project, new, new))
        maintained = undo.maintained_projects(target)
        self.assertIn(folder, maintained)
        self.assertEqual(maintained[folder]["workspace"], old)
        self.assertEqual(self._inconsistent_sessions(), 0)

        # 下一次修复认得这个文件夹：卷再变化时它可以跟着重定位。
        os.makedirs(third)
        preview = self._scan({old: third})
        self.assertTrue(
            any(change["projectId"] == folder for change in preview["projects"]),
            preview["projects"],
        )


class RepeatedRestoreTest(Round6RelocateCase):
    """同一份回滚记录重复还原：结果与凭据必须与第一次还原一致。"""

    def test_repeating_a_restore_keeps_the_credential_it_restored(self):
        old = str(self.projects / "vol-a" / "empty")
        first = str(self.projects / "vol-b" / "empty")
        os.makedirs(first)
        project = self._add_project(old)
        target = Path(self.data).resolve()

        applied_one = self._apply({old: first})
        self.assertEqual(applied_one["applied"]["projects"], 1)
        self.assertEqual(applied_one["applied"]["sessions"], 0)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], first
        )

        # 第二次运行：它已经是不带会话的文件夹，被当作空项目删除。
        applied_two = self._apply({})
        self.assertEqual(applied_two["applied"]["removedProjects"], 1)
        self.assertIsNone(self._project(project))
        self.assertEqual(len(applied_two["journal"]["removedProjects"]), 1)

        restored_one = self._restore(applied_two["journal"])
        self.assertEqual(restored_one["foldersRestored"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], first)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], first
        )

        # 同一份回滚记录再还原一次：必须与第一次还原后的状态一致。
        restored_two = self._restore(applied_two["journal"])
        self.assertEqual(restored_two["skippedRemovedProjects"], [])
        self.assertEqual(self._project(project)["workspace_dir"], first)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], first
        )

    def test_repeating_a_restore_of_a_repathed_and_removed_folder_keeps_the_credential(self):
        first = str(self.projects / "vol-a" / "work")
        second = str(self.projects / "vol-b" / "work")
        os.makedirs(second)
        project = self._add_project(first)
        target = Path(self.data).resolve()

        # 第一次：导入日志记着它在 vol-a，重定位到 vol-b 后留下维护凭据。
        applied_one = self._apply({first: second})
        self.assertEqual(applied_one["applied"]["projects"], 1)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], second
        )

        # 第二次：vol-b 卸载后它被重定位回 vol-a；导入日志里的凭据正好认得 vol-a，
        # 而它此时不带会话，于是同一份记录里既改路径又把它当空文件夹删除。
        os.rmdir(second)
        applied_two = self._apply({second: first})
        self.assertEqual(applied_two["applied"]["projects"], 1)
        self.assertEqual(applied_two["applied"]["removedProjects"], 1)
        self.assertIsNone(self._project(project))
        self.assertEqual(
            applied_two["journal"]["projectCredentials"][str(project)]["workspace"],
            second,
        )

        restored_one = self._restore(applied_two["journal"])
        self.assertEqual(restored_one["foldersRestored"], 1)
        self.assertEqual(restored_one["projectsRestored"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], second)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], second
        )

        restored_two = self._restore(applied_two["journal"])
        self.assertEqual(restored_two["skippedRemovedProjects"], [])
        self.assertEqual(self._project(project)["workspace_dir"], second)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], second
        )


class ReplayedJournalCredentialTest(Round6RelocateCase):
    """重放一份更早的回滚记录时，后来正常重定位留下的归属凭据必须原样保留。"""

    def _later_relocation(self):
        """项目在 vol-a 被删掉、还原回 vol-b，随后带着会话被正常重定位到 vol-c。"""
        old = str(self.projects / "vol-a" / "empty")
        first = str(self.projects / "vol-b" / "empty")
        second = str(self.projects / "vol-c" / "empty")
        os.makedirs(first)
        os.makedirs(second)
        project = self._add_project(old)
        target = Path(self.data).resolve()

        applied_one = self._apply({old: first})
        self.assertEqual(applied_one["applied"]["projects"], 1)

        # 第二次运行：它已经不带会话，被当作空文件夹删除。
        applied_two = self._apply({})
        self.assertEqual(applied_two["applied"]["removedProjects"], 1)
        self.assertIsNone(self._project(project))
        journal = applied_two["journal"]
        self.assertEqual(journal["projects"], [])
        self.assertEqual(journal["entries"], [])

        # 还原之后它回到 vol-b；随后一条本插件会话进了这个文件夹。
        restored = self._restore(journal)
        self.assertEqual(restored["foldersRestored"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], first)
        self._add_session(visibility.SID_TWO, first, project_id=project)

        # 卷再变化：它被正常重定位到 vol-c，并留下新的归属凭据。
        os.rmdir(first)
        applied_three = self._apply({first: second})
        self.assertEqual(applied_three["applied"]["projects"], 1)
        self.assertEqual(applied_three["applied"]["sessions"], 1)
        self.assertEqual(applied_three["applied"]["removedProjects"], 0)
        self.assertEqual(
            undo.maintained_projects(target)[project]["workspace"], second
        )
        return project, journal, second

    def test_replaying_a_journal_after_a_later_relocation_keeps_the_new_credential(self):
        project, journal, second = self._later_relocation()
        target = Path(self.data).resolve()

        replayed = self._restore(journal)
        # 项目行原样不动，只是重建被跳过。
        self.assertEqual(self._project(project)["workspace_dir"], second)
        self.assertEqual(
            self._session(visibility.SID_TWO), (project, second, second)
        )
        self.assertEqual(replayed["foldersRestored"], 0)
        self.assertEqual(replayed["projectsRestored"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item["reason"] == "project-id-occupied"
                for item in replayed["skippedRemovedProjects"]
            ),
            replayed["skippedRemovedProjects"],
        )
        # 后来留下的凭据必须还在。
        maintained = undo.maintained_projects(target)
        self.assertIn(project, maintained)
        self.assertEqual(maintained[project]["workspace"], second)

        # 下一次修复仍然认得这个文件夹：卷再变化时它可以跟着重定位。
        third = str(self.projects / "vol-d" / "empty")
        os.makedirs(third)
        os.rmdir(second)
        preview = self._scan({second: third})
        self.assertTrue(
            any(change["projectId"] == project for change in preview["projects"]),
            preview["projects"],
        )

    def test_a_row_that_came_back_changed_is_not_a_repeat_restore(self):
        """项目回到记录当初删除它的目录、但可见状态已被改过：不算重复还原。"""
        w = str(self.projects / "vol-a" / "work")
        x = str(self.projects / "vol-b" / "work")
        os.makedirs(x)
        project = self._add_project(w)
        target = Path(self.data).resolve()

        removed = self._apply({})
        self.assertEqual(removed["applied"]["removedProjects"], 1)
        journal = removed["journal"]
        restored = self._restore(journal)
        self.assertEqual(restored["foldersRestored"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], w)

        # 一条本插件会话进了这个文件夹，它被重定位到 vol-b，又被重定位回 vol-a；
        # vol-a 这次没有挂载，它作为失效目录被移出任务列表，凭据随之更新。
        self._add_session(visibility.SID_TWO, w, project_id=project)
        moved = self._apply({w: x})
        self.assertEqual(moved["applied"]["projects"], 1)
        back = self._apply({x: w})
        self.assertEqual(back["applied"]["projects"], 1)
        self.assertEqual(back["applied"]["hiddenProjects"], 1)
        row_before = self._project(project, "*")
        self.assertEqual(row_before["hidden"], 1)
        credential = dict(undo.maintained_projects(target)[project])

        replayed = self._restore(journal)
        # 目录恰好是这份记录认识的那个，但可见状态已经不是它写出来的样子：
        # 不算重复还原，行与凭据都原样不动。
        self.assertEqual(self._project(project, "*"), row_before)
        self.assertEqual(replayed["foldersRestored"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item["reason"] == "project-id-occupied"
                for item in replayed["skippedRemovedProjects"]
            ),
            replayed["skippedRemovedProjects"],
        )
        self.assertEqual(undo.maintained_projects(target)[project], credential)

    def test_a_row_kept_by_the_removed_pass_is_not_repathed_by_the_projects_pass(self):
        """同一份记录既改路径又删除：被判为不归这份记录管的行不得再被改回旧路径。"""
        w = str(self.projects / "vol-b" / "work")
        o = str(self.projects / "vol-a" / "work")
        os.makedirs(w)
        project = self._add_project(o)
        target = Path(self.data).resolve()

        self._apply({o: w})
        # 第二次：它被重定位回 vol-a，导入日志里的凭据正好认得 vol-a，而它此时不带
        # 会话，于是同一份记录里既改路径又把它当空文件夹删除。
        os.rmdir(w)
        journal = self._apply({w: o})["journal"]
        self.assertEqual(len(journal["projects"]), 1)
        self.assertEqual(len(journal["removedProjects"]), 1)
        self.assertIsNone(self._project(project))

        restored = self._restore(journal)
        self.assertEqual(self._project(project)["workspace_dir"], w)

        # 之后它带着会话回到 vol-a，而 vol-a 没有挂载：这次运行把它移出任务列表，
        # 留下的凭据与当前行完全一致。
        self._add_session(visibility.SID_TWO, w, project_id=project)
        back = self._apply({w: o})
        self.assertEqual(back["applied"]["projects"], 1)
        self.assertEqual(back["applied"]["hiddenProjects"], 1)
        row_before = self._project(project, "*")
        credential = dict(undo.maintained_projects(target)[project])

        replayed = self._restore(journal)
        # 项目行、可见状态与凭据都原样不动：projects 循环不得越过 removed 循环的判定。
        self.assertEqual(self._project(project, "*"), row_before)
        self.assertEqual(self._project(project)["workspace_dir"], o)
        self.assertEqual(self._project(project)["hidden"], 1)
        self.assertEqual(replayed["projectsRestored"], 0)
        self.assertEqual(replayed["foldersRestored"], 0)
        self.assertTrue(
            any(
                item["projectId"] == project
                and item["reason"] == "project-id-occupied"
                and item["currentWorkspace"] == o
                for item in replayed["skippedRemovedProjects"]
            ),
            replayed["skippedRemovedProjects"],
        )
        self.assertEqual(undo.maintained_projects(target)[project], credential)
        self.assertEqual(self._session(visibility.SID_TWO), (project, o, o))

    def test_an_old_journal_leaves_a_credential_for_the_row_it_rewrites(self):
        """旧格式记录没有操作前凭据：还原写出的行必须留下凭据，不能变成无主文件夹。"""
        a = str(self.projects / "vol-a" / "work")
        b = str(self.projects / "vol-b" / "work")
        c = str(self.projects / "vol-c" / "work")
        os.makedirs(b)
        os.makedirs(c)
        project = self._add_project(a)
        target = Path(self.data).resolve()

        self._apply({a: b})
        os.rmdir(b)
        applied_two = self._apply({b: c})
        self.assertEqual(applied_two["applied"]["projects"], 1)
        journal = dict(applied_two["journal"])
        journal.pop("projectCredentials", None)

        restored = self._restore(journal)
        self.assertEqual(restored["projectsRestored"], 1)
        self.assertEqual(self._project(project)["workspace_dir"], b)
        maintained = undo.maintained_projects(target)
        self.assertIn(project, maintained)
        self.assertEqual(maintained[project]["workspace"], b)

    def test_a_project_row_the_trigger_creates_gets_a_credential(self):
        """会话单独重定位时触发器新建的项目行同样要留下凭据，否则永远删不掉。"""
        a = str(self.projects / "vol-a" / "work")
        b = str(self.projects / "vol-b" / "work")
        os.makedirs(b)
        project = self._add_project(a, own=False)
        self._add_session(SID_ONE, a, project_id=project)
        target = Path(self.data).resolve()

        applied = self._apply({a: b})
        self.assertEqual(applied["applied"]["sessions"], 1)
        self.assertEqual(applied["applied"]["projects"], 0)
        db = self._connect()
        try:
            created = db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (b,),
            ).fetchone()[0]
        finally:
            db.close()
        self.assertNotEqual(created, project)
        maintained = undo.maintained_projects(target)
        self.assertIn(created, maintained)
        self.assertEqual(maintained[created]["workspace"], b)

        # 还原之后它是一个带凭据的空文件夹：下一次修复认得它，可以把它删掉。
        restored = self._restore(applied["journal"])
        self.assertEqual(restored["restored"], 1)
        self.assertEqual(self._project(created)["workspace_dir"], b)
        self.assertIn(created, undo.maintained_projects(target))
        self._apply({})
        self.assertIsNone(self._project(created))

    def test_replaying_an_old_journal_without_credentials_keeps_the_later_one(self):
        project, journal, second = self._later_relocation()
        target = Path(self.data).resolve()
        old_journal = dict(journal)
        old_journal.pop("projectCredentials", None)

        replayed = self._restore(old_journal)
        self.assertEqual(self._project(project)["workspace_dir"], second)
        self.assertEqual(replayed["foldersRestored"], 0)
        maintained = undo.maintained_projects(target)
        self.assertIn(project, maintained)
        self.assertEqual(maintained[project]["workspace"], second)


if __name__ == "__main__":
    unittest.main(verbosity=2)
