#!/usr/bin/env python3
"""Migrate selected Cursor agent transcripts into MiniMax Code as native sessions.

Bundled with the Cursor Session Migration command-line plugin; Python 3.9+, standard library only.

  import_cursor.py dirs
  import_cursor.py scan
  import_cursor.py plan  --path <transcript.jsonl>... --report <job.json>
  import_cursor.py apply --report <job.json> [--batch-size 10]
  import_cursor.py undo  (--report <job.json> | --run <undo.json>) [--force]
  import_cursor.py repair [--apply]
  import_cursor.py regroup
  import_cursor.py regroup --apply --rollback <regroup.json>
  import_cursor.py regroup --restore --rollback <regroup.json>
  import_cursor.py relocate [--extra <path>...]
  import_cursor.py relocate --apply --rollback <relocate.json>
  import_cursor.py relocate --restore --rollback <relocate.json>

Defaults: --data-dir ~/.minimax, --agent mavis, --scan-dir ~/.cursor/projects.
The data directory itself may be a link (a home directory on another volume is
often reached through one): it is resolved to the directory it stands for, while
a link below it is still refused.
`dirs` lists the transcript directories found under the current user's home directory plus the active one;
--scan-dir switches to another one (the path itself when it holds transcripts, else
its projects/ subdirectory). A session is written to the project directory its
Cursor project folder name resolves to, then to the directory the first user
question's @ references point at, and only when neither can be resolved to the
real path behind ~/.cursor/cursor-history-index. `scan` and
`plan` only read; `plan` writes the preview report and nothing else. `apply` needs
that report, writes only through deepseek_core.plan()/apply(), ten sessions per
batch, and every batch keeps its own undo journal. `undo` removes exactly what one
report added and refuses when a session was used after the import (unless --force).
`regroup` only reads; `regroup --apply` moves already imported sessions to their
project directory and writes the rollback journal; `regroup --restore` puts them
back. `relocate` rewrites a working directory that no longer exists to the same
path under a mounted volume, and only when exactly one volume holds it, folds
project folders that stand at one directory, removes a folder left without any
session, and takes a folder whose directory is gone out of the sidebar; --extra
adds a path that is only resolved and reported, never written.

Exit codes: 0 completed, 2 completed with per-session errors, 1 configuration or
contract error, 3 undo refused, 130 interrupted. One JSON line goes to stdout;
during apply stderr carries {"event":"start","total":N} and, after each batch,
{"event":"progress","done":n,"total":N,"sessions":[{"sourceId","status"}]}.
"""

import argparse
import json
import os
import sqlite3
import sys
import time
import uuid
from pathlib import Path

if sys.version_info < (3, 9):
    sys.stderr.write(
        '{"error":"Python 3.9 or newer is required","type":"RuntimeError"}\n'
    )
    sys.exit(1)

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cursor_regroup as regroup_sessions  # noqa: E402
import cursor_relocate as relocate_sessions  # noqa: E402
import cursor_repair as repair_sessions  # noqa: E402
import cursor_source as cs  # noqa: E402
import deepseek_core as m  # noqa: E402
import deepseek_undo as undo_journal  # noqa: E402

VERSION = 1
DONE = {"imported", "already-imported"}
ERRORS = (m.MigrationError, sqlite3.Error, OSError, ValueError)
# States of a report that apply may act on: planned, and the outcomes a
# previous apply left behind so the same report can be resumed or retried.
APPLY_STATES = ("planned", "completed", "completed-with-errors")
RECOVERED_PREFIX = "recovered-"
# Command of the current invocation, so an interrupt hint can tell plan from apply.
ACTIVE_COMMAND = None
# What this process last read or wrote at a report path, so a second apply on the
# same report can never save a stale copy over the newer one.
_LAST_WRITTEN = {}
# Marks a report path this process has neither read nor written yet, so the
# guard stays off there. None is a real baseline: the file could not be read.
_UNKNOWN = object()


def _snapshot(path):
    try:
        return m.regular(path).read_bytes()
    except (m.MigrationError, OSError):
        return None


def _note(path, data):
    """Record the bytes this process last read or wrote at a report path.

    The caller passes the bytes it actually used. Re-reading the path here would
    turn a rewrite that landed while the caller parsed its own copy into the
    baseline, and the guard would then let a stale copy be saved over the newer
    report.
    """
    _LAST_WRITTEN[str(path)] = data


def _guard(path):
    """Refuse to go on when another process rewrote this report in the meantime.

    Two apply runs on one report would otherwise save a stale copy over the
    newer one and drop its batches, leaving undo --report with nothing to undo.
    """
    known = _LAST_WRITTEN.get(str(path), _UNKNOWN)
    if known is _UNKNOWN:
        return
    if _snapshot(path) != known:
        raise m.MigrationError(
            "这份报告已被另一个进程改写（并发 apply）；本次没有覆盖它。"
            "请等另一个 apply 结束后，用同一份报告重新 apply"
        )


def save(path, report, create=False):
    # 序列化与编码都在碰文件系统之前完成：它们失败时路径上原有的文件必须原样
    # 保留。private_write 只清理自己新建的文件，路径已存在时按「只新建」的契约报错。
    payload = m.compact(report) + "\n"
    data = payload.encode("utf-8")
    if create:
        m.private_write(path, payload)
        _note(path, data)
        return
    _guard(path)
    m.regular(path)
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        m.private_write(temporary, payload)
        # 写临时文件期间别人可能已经改过这份报告：替换之前再比一次。
        _guard(path)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    # 基线是本次真正写进去的字节，不再读一次路径：替换之后别人可能已经又改过，
    # 再读一次会把对方的内容当成自己的基线。
    _note(path, data)


def emit(event, **fields):
    """One progress line on stderr; the caller reads these while apply runs."""
    m.print_result(dict(event=event, **fields), file=sys.stderr)
    sys.stderr.flush()


def summary(report, path):
    counts = {}
    for entry in report["sessions"]:
        counts[entry["status"]] = counts.get(entry["status"], 0) + 1
    return {
        "status": report["state"],
        "report": str(path),
        "total": len(report["sessions"]),
        "counts": counts,
        "undo": [
            batch["undo"]
            for batch in report.get("batches", [])
            if isinstance(batch, dict) and batch.get("undo")
        ],
        "recovered": [
            directory
            for entry in report["sessions"]
            for directory in entry.get("recoveredDirectories", [])
            if isinstance(directory, str)
        ],
    }


def scan(args):
    """Read-only inventory: every transcript, its status and the write target."""
    target = m.target_path(args.data_dir)
    workspace = cs.workspace()
    entries, errors = [], []
    for path in cs.transcript_files():
        try:
            entries.append(cs.summarize(path))
        except ERRORS as exc:
            errors.append({"sourcePath": os.path.abspath(path), "error": str(exc)})
    with m.connect(target / "v2/sqlite/runtime-state.sqlite") as db:
        m.check_target(db, args.agent)
        existing = {
            row[0] for row in db.execute("SELECT session_id FROM local_runtime_sessions")
        }
        imported = m.imported_from_values(db)
    for entry in entries:
        entry["targetId"] = m.identity(cs.IDENTITY_ROOT, entry["sourceId"])
        if (
            entry["targetId"] in existing
            or m.already_imported_path(entry["sourcePath"], imported)
            or m.already_imported_path(entry["realPath"], imported)
        ):
            entry["status"] = "already-imported"
        elif entry["messageCount"] == 0:
            entry["status"] = "empty"
        else:
            entry["status"] = "new"
    groups = {}
    for entry in entries:
        groups.setdefault(entry["sourceId"], []).append(entry)
    for group in groups.values():
        fresh = [entry for entry in group if entry["status"] == "new"]
        if len(fresh) > 1:
            # One transcript file name is one target session id: keep one candidate.
            fresh.sort(
                key=lambda entry: (
                    os.sep + "subagents" + os.sep in entry["sourcePath"],
                    -entry["bytes"],
                    -entry["timeUpdated"],
                )
            )
            for entry in fresh[1:]:
                entry["status"] = "duplicate"
    if not os.path.isdir(workspace):
        # Only entries that really fall back to the missing workspace are errors;
        # everything else still scans normally.
        for entry in entries:
            if entry["status"] == "new" and entry["targetWorkspace"] == workspace:
                entry["status"] = "incompatible"
                entry["error"] = "Missing workspace directory: " + workspace
    entries.sort(key=lambda entry: (-entry["timeUpdated"], entry["sourcePath"]))
    counts = {}
    for entry in entries:
        counts[entry["status"]] = counts.get(entry["status"], 0) + 1
    # A scan that could not read a transcript, or that holds an entry which
    # cannot be imported, is not a clean run: the exit code says so, as the
    # table in SKILL.md does.
    incomplete = bool(errors) or any(
        entry["status"] == "incompatible" for entry in entries
    )
    return (2 if incomplete else 0), {
        "scanDir": cs.scan_root(),
        "workspace": workspace,
        "dataDir": str(target),
        "agent": args.agent,
        "identityRoot": cs.IDENTITY_ROOT,
        "total": len(entries),
        "counts": counts,
        "sessions": entries,
        "errors": errors,
    }


def run_dirs(args):
    """Read-only: transcript directories under the current user's home directory and the active one."""
    found = cs.discover()
    active = cs.scan_root()
    if not any(entry["path"] == active for entry in found):
        # A directory the user typed is listed too, even when it holds no transcript.
        entry = cs.describe(active)
        if not os.path.isdir(active):
            entry["missing"] = True
        found.append(entry)
    return 0, {
        "scanDir": active,
        "default": os.path.expanduser(cs.SCAN_DIR),
        "workspace": cs.workspace(),
        "dirs": found,
    }


def selected_paths(args):
    paths = []
    for raw in args.path or []:
        if not cs.is_transcript(raw):
            raise m.MigrationError("不在扫描范围内的转录路径: " + str(raw))
        paths.append(os.path.abspath(os.path.expanduser(raw)))
    if not paths:
        raise m.MigrationError("请至少选择一个转录")
    if len(set(paths)) != len(paths):
        raise m.MigrationError("重复的转录路径")
    return paths


def make_job(args):
    target = m.target_path(args.data_dir)
    workspace = cs.workspace()
    return {
        "source": cs.scan_root(),
        "key": cs.IDENTITY_ROOT,
        "target": target,
        "config": {
            "source": cs.scan_root(),
            "target": str(target),
            "agent": args.agent,
            "workspace": workspace,
            "identityRoot": cs.IDENTITY_ROOT,
            "sourceType": m.SOURCE_TYPE,
            "adapterVersion": m.ADAPTER_VERSION,
            "restoreProjects": bool(args.restore_projects),
        },
    }


def preview(job, path, paths):
    """Read-only preview of the selected transcripts; writes the report file only."""
    report = {
        "version": VERSION,
        "reportId": uuid.uuid4().hex,
        "config": job["config"],
        "state": "previewing",
        "workspace": job["config"]["workspace"],
        "sessions": [],
        "discoveryErrors": [],
        "batches": [],
    }
    save(path, report, create=True)
    seen = set()
    for source in paths:
        entry = {"sourcePath": source}
        try:
            item = cs.build_item(source)
            if item["session"]["id"] in seen:
                raise m.MigrationError("同名会话不能同时导入: " + item["session"]["id"])
            seen.add(item["session"]["id"])
            rows = m.plan(
                job["source"],
                job["key"],
                job["target"],
                job["config"]["agent"],
                [item],
                # No explicit workspace: every item carries its own project directory.
                restore_projects=job["config"]["restoreProjects"],
            )
            row = m.public_plan(rows)[0]
            entry.update(
                sourceId=row["sourceId"],
                status="already-imported"
                if row["status"] == "already-imported"
                else "ready",
                plan=row,
            )
        except ERRORS as exc:
            entry.update(status="incompatible", error=str(exc))
        report["sessions"].append(entry)
    report["state"] = "planned"
    save(path, report)
    return report


STRICT_PLAN_FIELDS = (
    "targetId",
    "workspace",
    "historyRelativeDir",
    "title",
    "archived",
    "messageCount",
    "status",
)


def plan_changes(saved, fresh, full=None):
    """Fields of the confirmed preview plan that differ from a fresh plan.

    Identity, path, content and restore state are compared strictly. The two
    timestamps are compared strictly too, except when a removed or hidden
    project is explicitly restored: plan_in() then derives createdAtMs and
    updatedAtMs from the current clock, so their exact value drifts forward
    between preview and apply; there the restore state itself is compared.
    """
    changed = [
        key for key in STRICT_PLAN_FIELDS if saved.get(key) != fresh.get(key)
    ]
    fresh_boundary = (
        full.get("restoreBoundary") if isinstance(full, dict) else None
    )
    restore_warning = "Project explicitly restored;"
    saved_restored = (
        saved.get("createdAtMs") != saved.get("sourceCreatedAtMs")
        or saved.get("restoreBoundary") is not None
        or any(
            isinstance(item, str) and item.startswith(restore_warning)
            for item in saved.get("warnings") or []
        )
    )
    fresh_restored = (
        fresh.get("createdAtMs") != fresh.get("sourceCreatedAtMs")
        or fresh_boundary is not None
        or any(
            isinstance(item, str) and item.startswith(restore_warning)
            for item in fresh.get("warnings") or []
        )
    )
    if saved_restored != fresh_restored:
        changed.append("restoreBoundary")
    elif saved_restored and saved.get("createdAtMs") != saved.get("sourceCreatedAtMs"):
        old_order = saved.get("updatedAtMs", 0) >= saved.get("createdAtMs", 0)
        new_order = fresh.get("updatedAtMs", 0) >= fresh.get("createdAtMs", 0)
        if old_order != new_order:
            changed.append("updatedAtMs")
    else:
        if saved.get("createdAtMs") != fresh.get("createdAtMs"):
            changed.append("createdAtMs")
        if saved.get("updatedAtMs") != fresh.get("updatedAtMs"):
            changed.append("updatedAtMs")
    # The public plan carries no boundary detail and its atMs follows the
    # clock, so only the restore state itself is compared, never its ids.
    return changed


IDENTITY_PLAN_FIELDS = ("targetId", "workspace", "historyRelativeDir")


def _retryable_pending_error(exc):
    """未提交且可重试的数据库忙/写锁或迁移进程锁占用，条目可回到待处理队列。

    计划失配、指纹变化、项目在迁移中变化等必须重新预览的错误不在此列；
    遗留 apply.lock 需要人工检查的 MigrationError 也不在此列。
    """
    if isinstance(exc, m.MigrationLockBusy):
        return True
    return isinstance(exc, sqlite3.OperationalError) and any(
        word in str(exc).lower() for word in ("locked", "busy")
    )


def _checked_plan(db, legacy, job, entry):
    """重新规划一个报告条目，并与用户确认的计划核对指纹、计划与身份。

    返回 (item, 完整计划行, 公开计划行)；指纹或计划失配时抛 MigrationError。
    """
    config = job["config"]
    item = cs.build_item(entry["sourcePath"])
    rows = m.plan_in(
        db,
        legacy,
        job["key"],
        job["target"],
        config["agent"],
        [item],
        restore_projects=config["restoreProjects"],
    )
    full = rows[0]
    row = m.public_plan(rows)[0]
    saved = entry.get("plan")
    if isinstance(saved, dict):
        if row["fingerprint"] != saved.get("fingerprint"):
            raise m.MigrationError("源文件在预览后发生变化，请重新扫描")
        if row["status"] == "already-imported":
            # 目标已在库里：可能是报告保存前已提交的批次，或更早的运行；
            # 它的可变字段不属于用户确认的计划。
            changed = recovered_plan_changes(saved, row)
        else:
            changed = plan_changes(saved, row, full)
        if changed:
            raise m.MigrationError(
                "报告与当前计划不一致（"
                + "、".join(changed)
                + "），请重新扫描并预览"
            )
    return item, full, row


def recovered_plan_changes(saved, fresh):
    """Identity fields that must still match when the target session already exists.

    An interrupted batch that committed before its undo link reached the report,
    and a re-run on an older report, both plan against a session that is already
    in the store. Its status, title, message count and timestamps then describe
    persisted state (continued turns, a rename) instead of the approved plan, so
    only the identity and the location of the target are compared.
    """
    return [key for key in IDENTITY_PLAN_FIELDS if saved.get(key) != fresh.get(key)]


def _undo_journals(target):
    """Readable undo journals under <target>/cursor-migration/*/undo.json with
    their target ids and recorded ownership. Read-only; links are skipped."""
    root = target / undo_journal.UNDO_DIR
    if m.is_link(root) or not root.is_dir():
        return []
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    found = []
    for name in names:
        directory = root / name
        if m.is_link(directory) or not directory.is_dir():
            continue
        path = directory / undo_journal.JOURNAL
        if m.is_link(path) or not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if (
            not isinstance(data, dict)
            or data.get("format") != undo_journal.JOURNAL_FORMAT
            or data.get("target") != str(target)
        ):
            continue
        sessions = data.get("sessions")
        if not isinstance(sessions, list):
            continue
        ids = {
            entry.get("targetId")
            for entry in sessions
            if isinstance(entry, dict)
            and entry.get("targetId")
            and entry.get("status") in ("committed", "pending")
        }
        found.append(
            {
                "path": path,
                "ids": ids,
                "runId": data.get("runId"),
                "attemptId": data.get("attemptId"),
                "reportId": data.get("reportId"),
            }
        )
    return found


def _session_provenance(target, relative):
    """The provenance marker of a migrated session, or None when unreadable."""
    if not isinstance(relative, str) or not relative:
        return None
    marker = target / "v2/sessions" / relative / m.MARKER
    if m.is_link(marker) or not marker.is_file():
        return None
    try:
        provenance = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return provenance if isinstance(provenance, dict) else None


def _marker_owner(target, relative):
    """The undo-run a session's provenance marker records.

    Read the way undo() reads it: a marker that is a link or holds malformed
    JSON is an error there, so the pre-check refuses it before anything is
    removed instead of letting a later batch fail half-way.
    """
    if not isinstance(relative, str) or not relative:
        return None
    marker = target / "v2/sessions" / relative / m.MARKER
    if not marker.is_file():
        return None
    return m.parse(marker.read_text(encoding="utf-8"), str(marker)).get("undoRun")


def _entry_ownership(entry, report):
    """The ownership recorded on a report entry before its batch was written.

    Returns (plan, reportId, attemptId, undoRun) or None when any part is absent.
    """
    plan = entry.get("plan")
    if not isinstance(plan, dict) or not isinstance(entry.get("sourceId"), str):
        return None
    report_id = entry.get("reportId") or report.get("reportId")
    attempt = entry.get("attemptId")
    run_id = entry.get("undoRun")
    for value in (report_id, attempt, run_id):
        if not isinstance(value, str) or not value:
            return None
    if (
        plan.get("sourceId") != entry.get("sourceId")
        or not isinstance(plan.get("targetId"), str)
        or not plan.get("targetId")
        or not isinstance(plan.get("historyRelativeDir"), str)
        or not plan.get("historyRelativeDir")
        or not isinstance(plan.get("fingerprint"), str)
        or not plan.get("fingerprint")
        or not isinstance(plan.get("workspace"), str)
        or not plan.get("workspace")
    ):
        return None
    return plan, report_id, attempt, run_id


def recover_undo_journals(target, report, entries):
    """Attach the undo journal of a batch that committed before the report was
    saved (so its batch entry never reached report["batches"]).

    Ownership is proven from the report's saved plan, the persisted report,
    attempt and undo-run ids, the target database row and the session's own
    provenance marker. A journal is never claimed by session id or running
    state alone, and recovery does not depend on re-planning the source file.
    """
    if not entries:
        return
    agent = (report.get("config") or {}).get("agent")
    if not isinstance(agent, str) or not agent:
        return
    dbfile = target / "v2/sqlite/runtime-state.sqlite"
    journals = _undo_journals(target)
    recovered = {}
    with m.connect(dbfile) as db:
        for entry in entries:
            owned = _entry_ownership(entry, report)
            if owned is None:
                continue
            plan, report_id, attempt, run_id = owned
            target_id = plan["targetId"]
            relative = plan["historyRelativeDir"]
            row = db.execute(
                "SELECT history_relative_dir,agent_name FROM local_runtime_sessions WHERE session_id=?",
                (target_id,),
            ).fetchone()
            if row is None:
                continue
            if (
                row["history_relative_dir"] != relative
                or row["agent_name"] != agent
            ):
                continue
            provenance = _session_provenance(target, relative)
            if provenance is None:
                continue
            if (
                provenance.get("targetId") != target_id
                or provenance.get("sourceId") != entry.get("sourceId")
                or provenance.get("fingerprint") != plan["fingerprint"]
                or provenance.get("workspace") != plan["workspace"]
                or provenance.get("sourceType") != m.SOURCE_TYPE
                or provenance.get("undoRun") != run_id
                or provenance.get("reportId") != report_id
                or provenance.get("attemptId") != attempt
            ):
                continue
            path = None
            journal_ids = set()
            for candidate in journals:
                if (
                    candidate["runId"] == run_id
                    and candidate["attemptId"] == attempt
                    and candidate["reportId"] == report_id
                    and target_id in candidate["ids"]
                ):
                    path = candidate["path"]
                    journal_ids = set(candidate["ids"])
                    break
            if path is None:
                continue
            key = os.path.abspath(str(path))
            item = recovered.setdefault(
                key,
                {
                    "path": str(path),
                    "sourceIds": set(),
                    "targetIds": set(),
                    "journalIds": set(),
                    "reportId": report_id,
                    "attemptId": attempt,
                    "undoRun": run_id,
                },
            )
            item["sourceIds"].add(entry["sourceId"])
            item["targetIds"].add(target_id)
            item["journalIds"].update(journal_ids)
    if not recovered:
        return
    # A session of this batch may be gone from the store when the report is
    # resumed (the app or the user removed it). The journal still lists it, so
    # the recovered batch must allow every target id this report recorded for
    # that journal; otherwise the undo would refuse the whole report over a
    # session that no longer exists. An id the report never recorded stays
    # outside the batch and is still refused.
    recorded = set()
    for entry in report.get("sessions", []):
        if not isinstance(entry, dict):
            continue
        plan = entry.get("plan")
        recorded_id = plan.get("targetId") if isinstance(plan, dict) else None
        if isinstance(recorded_id, str) and recorded_id:
            recorded.add(recorded_id)
    for item in recovered.values():
        item["targetIds"].update(recorded & item["journalIds"])
    referenced = {
        os.path.abspath(str(batch["undo"]))
        for batch in report.get("batches", [])
        if isinstance(batch, dict) and batch.get("undo")
    }
    for key in sorted(recovered):
        if key in referenced:
            continue
        item = recovered[key]
        report.setdefault("batches", []).append(
            {
                "undo": item["path"],
                "sourceIds": sorted(item["sourceIds"]),
                "targetIds": sorted(item["targetIds"]),
                "reportId": item["reportId"],
                "attemptId": item["attemptId"],
                "undoRun": item["undoRun"],
            }
        )


def _replan_member(job, entry):
    """拆分重试一个成员前，重新读取当前项目状态并核对确认过的计划。

    同批其它成员的重试可能已经创建或恢复了项目，因此不能用批次开始时
    的项目快照。返回 (item, 完整计划行)；若成员此刻已经导入则返回 None。
    """
    config = job["config"]
    with m.connect(job["target"] / "v2/sqlite/runtime-state.sqlite") as db:
        legacy = m.check_target(db, config["agent"])
        item, full, row = _checked_plan(db, legacy, job, entry)
    entry["plan"] = row
    if row["status"] == "already-imported":
        entry["status"] = "already-imported"
        entry.pop("error", None)
        entry.pop("attemptId", None)
        entry.pop("undoRun", None)
        return None
    return item, full


def commit(job, path, report, entries, items, planned_rows):
    config = job["config"]
    report_id = report.get("reportId")
    if not isinstance(report_id, str) or not report_id:
        report_id = uuid.uuid4().hex
        report["reportId"] = report_id
    # Persist the batch ownership before anything is written: recovery can then
    # prove which undo journal belongs to this report's attempt.
    attempt_id = uuid.uuid4().hex
    run_id = str(int(time.time() * 1000)) + "-" + uuid.uuid4().hex[:8]
    for entry in entries:
        entry["status"] = "running"
        entry["reportId"] = report_id
        entry["attemptId"] = attempt_id
        entry["undoRun"] = run_id
    save(path, report)
    target_ids = [
        row["targetId"]
        for row in planned_rows
        if isinstance(row, dict) and isinstance(row.get("targetId"), str)
    ]
    try:
        result = m.apply(
            job["source"],
            job["key"],
            job["target"],
            config["agent"],
            items,
            restore_projects=config["restoreProjects"],
            planned=planned_rows,
            ownership={
                "reportId": report_id,
                "attemptId": attempt_id,
                "undoRun": run_id,
            },
        )
        report["batches"].append(
            {
                "status": result.get("status"),
                "undo": result.get("undo"),
                "report": result.get("report"),
                "sourceIds": [entry["sourceId"] for entry in entries],
                "targetIds": target_ids,
                "reportId": report_id,
                "attemptId": attempt_id,
                "undoRun": run_id,
            }
        )
        for entry in entries:
            entry["status"] = (
                "imported" if result.get("status") == "imported" else "already-imported"
            )
            entry.pop("error", None)
    except m.CommitUncertainInterrupt as exc:
        # 提交窗口内收到取消信号：提交结果不确定，先记录不确定结果、撤销日志
        # 与批次报告，保存报告，再传播原始取消信号让批次循环停下。
        for entry in entries:
            entry["status"] = "running"
            entry["error"] = str(exc)
        report.setdefault("batches", []).append(
            {
                "status": "uncertain",
                "undo": exc.undo,
                "report": exc.report,
                "sourceIds": [entry["sourceId"] for entry in entries],
                "targetIds": target_ids,
                "reportId": report_id,
                "attemptId": attempt_id,
                "undoRun": run_id,
            }
        )
        save(path, report)
        raise exc.signal
    except m.ImportCommittedInterrupt as exc:
        # 批次已提交但收到取消信号：先保存批次记录与撤销链接，再传播中断，
        # 让 run_apply 的批次循环停下，不再导入后续批次。
        for entry in entries:
            entry["status"] = "running"
            entry["error"] = str(exc)
        report.setdefault("batches", []).append(
            {
                "status": "committed",
                "undo": exc.undo,
                "report": exc.report,
                "sourceIds": [entry["sourceId"] for entry in entries],
                "targetIds": target_ids,
                "reportId": report_id,
                "attemptId": attempt_id,
                "undoRun": run_id,
            }
        )
        save(path, report)
        raise exc.signal
    except ERRORS as exc:
        if isinstance(exc, (m.ImportCommittedError, m.CommitUncertainError)):
            # The batch was committed (or may have been): retrying it piece by
            # piece would duplicate or conflict with what is already written.
            # Keep the entries resumable and record the undo journal and batch
            # report so the same report can be applied again or undone directly.
            committed = isinstance(exc, m.ImportCommittedError)
            for entry in entries:
                entry["status"] = "running"
                entry["error"] = str(exc)
            report.setdefault("batches", []).append(
                {
                    "status": "committed" if committed else "uncertain",
                    "undo": getattr(exc, "undo", None),
                    "report": getattr(exc, "report", None),
                    "sourceIds": [entry["sourceId"] for entry in entries],
                    "targetIds": target_ids,
                    "reportId": report_id,
                    "attemptId": attempt_id,
                    "undoRun": run_id,
                }
            )
            save(path, report)
            return
        if _retryable_pending_error(exc):
            # 未提交的数据库写锁/忙错误：条目回到待处理队列，同一份报告可在
            # 锁释放后重新 apply；已保存的指纹与计划校验保持不变。
            for entry in entries:
                entry["status"] = "ready"
                entry["error"] = str(exc)
                entry.pop("attemptId", None)
                entry.pop("undoRun", None)
            save(path, report)
            return
        if len(entries) == 1:
            entries[0].update(status="failed", error=str(exc))
            entries[0].pop("attemptId", None)
            entries[0].pop("undoRun", None)
        else:
            # Isolate the failure: retry every member of the rolled-back batch alone.
            # 每个成员重试前重新规划，读取当前项目状态，允许采用本次重试已经
            # 创建或恢复的项目；身份、指纹、工作目录仍按用户确认的计划校验。
            for entry in entries:
                try:
                    replanned = _replan_member(job, entry)
                except ERRORS as inner:
                    if _retryable_pending_error(inner):
                        entry["status"] = "ready"
                    else:
                        entry["status"] = "failed"
                    entry["error"] = str(inner)
                    entry.pop("attemptId", None)
                    entry.pop("undoRun", None)
                    continue
                if replanned is None:
                    continue
                item, row = replanned
                commit(job, path, report, [entry], [item], [row])
    save(path, report)


def recover_uncommitted(job, report, entries):
    """Isolate history directories left by an uncommitted attempt of this report.

    Runs under the migration lock before the entries an earlier apply left
    running are planned again. The report's saved plan, the store and the
    provenance marker on disk must all agree that a directory belongs to this
    report's unfinished write: same source, target, workspace and fingerprint,
    and the same reportId/attemptId/undoRun recorded on the entry. It is then
    moved under LOCK_DIR (never deleted) so the same report can import the
    session again. When ownership cannot be proven (another report's or another
    attempt's marker included) nothing on disk is touched and the caller is told
    to inspect.
    """
    config = job["config"]
    target = job["target"]
    key = job["key"]
    database = target / "v2/sqlite/runtime-state.sqlite"
    moves = []
    seen = set()
    with m.migration_lock(target):
        with m.connect(database) as db:
            m.check_target(db, config["agent"])
            for entry in entries:
                plan = entry.get("plan")
                source_id = entry.get("sourceId")
                label = entry.get("sourcePath")
                if isinstance(plan, dict):
                    label = plan.get("targetId") or label
                if not isinstance(plan, dict) or not isinstance(source_id, str):
                    raise m.MigrationError(
                        "无法证明中断批次的归属（报告条目缺少已确认的计划），未改动磁盘；请人工检查: "
                        + str(label)
                    )
                target_id = plan.get("targetId")
                relative = plan.get("historyRelativeDir")
                fingerprint = plan.get("fingerprint")
                workspace = plan.get("workspace")
                created = plan.get("sourceCreatedAtMs")
                if (
                    not isinstance(target_id, str)
                    or not target_id
                    or not isinstance(relative, str)
                    or not relative
                    or not isinstance(fingerprint, str)
                    or not fingerprint
                    or not isinstance(workspace, str)
                    or not workspace
                    or plan.get("sourceId") != source_id
                    or target_id != m.identity(key, source_id)
                    or isinstance(created, bool)
                    or not isinstance(created, int)
                    or m.history_dir(target_id, created) != relative
                ):
                    raise m.MigrationError(
                        "无法证明中断批次的归属（报告计划与当前配置不一致），未改动磁盘；请人工检查: "
                        + str(label)
                    )
                existing = db.execute(
                    "SELECT history_relative_dir,agent_name FROM local_runtime_sessions WHERE session_id=?",
                    (target_id,),
                ).fetchone()
                if existing is not None:
                    if (
                        existing["history_relative_dir"] != relative
                        or existing["agent_name"] != config["agent"]
                    ):
                        raise m.MigrationError(
                            "目标会话已存在，但其历史目录或代理与报告不一致，未改动磁盘；请人工检查: "
                            + target_id
                        )
                    # Committed before the report was saved: the directory belongs
                    # to a finished import and stays where it is.
                    continue
                directory = m.safe_directory(target, "v2/sessions/" + relative)
                if not directory.exists():
                    # 磁盘上没有这次未提交尝试留下的目录：没有什么要隔离的，旧版本
                    # 写下的、没有归属字段的中断报告照常续跑。
                    continue
                owned = _entry_ownership(entry, report)
                if owned is None:
                    # 没有报告、尝试与撤销运行标识就无法证明目录属于本次尝试，
                    # 两个同源报告的报告条目会命中同一计划；此时保持原样。
                    raise m.MigrationError(
                        "无法证明中断批次的归属（报告条目缺少报告、尝试或撤销运行标识），未改动磁盘；请人工检查: "
                        + str(label)
                    )
                _, report_id, attempt, run_id = owned
                if relative in seen:
                    raise m.MigrationError(
                        "多个中断条目指向同一历史目录，未改动磁盘；请人工检查: " + relative
                    )
                marker = directory / m.MARKER
                if m.is_link(marker) or not marker.is_file():
                    raise m.MigrationError(
                        "历史目录缺少归属标记，无法证明属于本次未提交的导入，未改动磁盘；请人工检查: "
                        + str(directory)
                    )
                try:
                    provenance = m.parse(
                        marker.read_text(encoding="utf-8"), str(marker)
                    )
                except (OSError, m.MigrationError) as exc:
                    raise m.MigrationError(
                        "无法读取历史目录的归属标记，未改动磁盘；请人工检查: "
                        + str(marker)
                    ) from exc
                if (
                    provenance.get("targetId") != target_id
                    or provenance.get("sourceId") != source_id
                    or provenance.get("fingerprint") != fingerprint
                    or provenance.get("workspace") != workspace
                    or provenance.get("sourceType") != m.SOURCE_TYPE
                    or provenance.get("undoRun") != run_id
                    or provenance.get("reportId") != report_id
                    or provenance.get("attemptId") != attempt
                ):
                    # 同源的另一份报告或另一次尝试可能留下同一目标的目录；
                    # 归属不一致时绝不能把别人的目录移走。
                    raise m.MigrationError(
                        "历史目录的归属与报告不一致或属于另一次导入尝试，未改动磁盘；请人工检查: "
                        + str(directory)
                    )
                seen.add(relative)
                moves.append((entry, directory))
        if not moves:
            return
        root = m.safe_directory(target, m.LOCK_DIR)
        root.mkdir(mode=0o700, exist_ok=True)
        for entry, directory in moves:
            destination = root / (RECOVERED_PREFIX + uuid.uuid4().hex)
            while destination.exists():
                destination = root / (RECOVERED_PREFIX + uuid.uuid4().hex)
            os.replace(directory, destination)
            entry.setdefault("recoveredDirectories", []).append(str(destination))


def run_apply(job, path, report, batch_size):
    config = job["config"]
    _guard(path)
    if not isinstance(report.get("reportId"), str) or not report["reportId"]:
        report["reportId"] = uuid.uuid4().hex
        save(path, report)
    pending = [
        entry
        for entry in report["sessions"]
        if entry["status"] in ("ready", "running")
    ]
    emit("start", total=len(pending))
    done = 0
    for offset in range(0, len(pending), batch_size):
        chunk = pending[offset : offset + batch_size]
        entries, items, planned_rows = [], [], []
        # Entries an earlier apply left running: only those may get an undo
        # journal attached below, because only those batches belong to this report.
        interrupted = [entry for entry in chunk if entry["status"] == "running"]
        if interrupted:
            # A hard interruption can leave history files of this report on disk
            # with no committed rows; prove and move them aside before planning.
            recover_uncommitted(job, report, interrupted)
            save(path, report)
        # Re-check this batch against a fresh snapshot, then close it before writing.
        with m.connect(job["target"] / "v2/sqlite/runtime-state.sqlite") as db:
            legacy = m.check_target(db, config["agent"])
            for entry in chunk:
                try:
                    item, full, row = _checked_plan(db, legacy, job, entry)
                    entry["plan"] = row
                    if row["status"] == "already-imported":
                        entry["status"] = "already-imported"
                        entry.pop("error", None)
                        continue
                    entries.append(entry)
                    items.append(item)
                    planned_rows.append(full)
                except ERRORS as exc:
                    if _retryable_pending_error(exc):
                        # 复核阶段的暂时锁冲突：条目回到待处理队列，锁释放后可续跑。
                        entry.update(status="ready", error=str(exc))
                    else:
                        entry.update(status="failed", error=str(exc))
        recover_undo_journals(job["target"], report, interrupted)
        save(path, report)
        if entries:
            commit(job, path, report, entries, items, planned_rows)
        done += len(chunk)
        emit(
            "progress",
            done=done,
            total=len(pending),
            sessions=[
                {"sourceId": entry.get("sourceId"), "status": entry["status"]}
                for entry in chunk
            ],
        )
    report["state"] = (
        "completed-with-errors"
        if any(entry["status"] not in DONE for entry in report["sessions"])
        else "completed"
    )
    save(path, report)
    return report


class UndoRefusedInProgress(undo_journal.UndoRefused):
    """A batch was refused once the undo had started, or by its pre-check.

    `completed` lists the batches already undone (empty when the read-only
    pre-check refused before anything was removed) and `remaining` the
    journals still to undo, in the order the undo would take them.
    """

    def __init__(self, message, sessions, completed, remaining):
        super().__init__(message, sessions)
        self.completed = completed
        self.remaining = remaining


def _batch_target_ids(report, batch):
    """Target sessions this report wrote for one batch."""
    ids = batch.get("targetIds")
    if isinstance(ids, list):
        found = {item for item in ids if isinstance(item, str) and item}
        if found:
            return found
    raw_sources = batch.get("sourceIds")
    sources = (
        {item for item in raw_sources if isinstance(item, str) and item}
        if isinstance(raw_sources, list)
        else set()
    )
    found = set()
    for entry in report.get("sessions", []):
        if not isinstance(entry, dict) or entry.get("sourceId") not in sources:
            continue
        plan = entry.get("plan")
        target_id = plan.get("targetId") if isinstance(plan, dict) else None
        if isinstance(target_id, str) and target_id:
            found.add(target_id)
    return found


def precheck_undo(target, planned, force):
    """Validate every journal before anything is deleted.

    planned holds (journal path, batch descriptor or None, allowed target ids
    or None). A batch that was used after import refuses the whole call before
    any deletion, so no batch is half-undone and the refusal lists every
    modified session.
    """
    modified = []
    runs = [
        (index, batch.get("undoRun"))
        for index, (_, batch, _) in enumerate(planned)
        if isinstance(batch, dict)
        and isinstance(batch.get("undoRun"), str)
        and batch.get("undoRun")
    ]
    with m.connect(target / "v2/sqlite/runtime-state.sqlite") as db:
        for position, (path, batch, allowed) in enumerate(planned):
            # A later batch of this report is undone first, so a session it
            # imported again belongs to it by the time this journal runs.
            newer_runs = {run for index, run in runs if index > position}
            journal = undo_journal.Journal.load(path, target)
            if batch is not None:
                for key, field in (
                    ("undoRun", "runId"),
                    ("attemptId", "attemptId"),
                    ("reportId", "reportId"),
                ):
                    expected = batch.get(key)
                    if (
                        isinstance(expected, str)
                        and expected
                        and journal.data.get(field) != expected
                    ):
                        raise m.MigrationError(
                            "撤销日志的归属与本报告不一致: " + str(path)
                        )
            selected = [
                entry
                for entry in journal.data.get("sessions", [])
                if isinstance(entry, dict)
                and entry.get("status") in ("committed", "pending", "undone")
            ]
            rows = {}
            for entry in selected:
                sid = entry["targetId"]
                rows[sid] = db.execute(
                    "SELECT history_relative_dir,agent_name FROM local_runtime_sessions WHERE session_id=?",
                    (sid,),
                ).fetchone()
            if allowed is not None:
                extra = sorted(
                    {
                        entry.get("targetId")
                        for entry in selected
                        if entry.get("status") in ("committed", "pending")
                        and entry.get("targetId") not in allowed
                        # A session that is no longer in the store cannot be
                        # removed by the undo (it is reported as absent), so it
                        # must not block the whole report.
                        and rows.get(entry.get("targetId")) is not None
                    }
                )
                if extra:
                    raise m.MigrationError(
                        "撤销日志包含不属于本报告的会话，已拒绝撤销: "
                        + "、".join(str(item) for item in extra)
                    )
            for entry in selected:
                sid = entry["targetId"]
                row = rows[sid]
                if row is None:
                    continue
                if (
                    row["history_relative_dir"] != entry["historyRelativeDir"]
                    or row["agent_name"] != journal.data["agent"]
                ):
                    raise m.MigrationError("Undo target identity conflict: " + sid)
                owner = _marker_owner(target, entry["historyRelativeDir"])
                if owner not in (None, journal.run_id):
                    if entry.get("status") == "undone":
                        continue
                    if owner in newer_runs:
                        # Removed after this batch, then imported again by a
                        # later batch of the same report: that batch is undone
                        # first, so this entry has no row left to check.
                        continue
                    raise m.MigrationError(
                        "Session belongs to another import run: " + sid
                    )
                baseline = entry.get("fingerprint")
                if not isinstance(baseline, dict):
                    modified.append(
                        {
                            "targetId": sid,
                            "sourceId": entry.get("sourceId"),
                            "changed": ["unverified"],
                        }
                    )
                else:
                    current = undo_journal.session_state(
                        db, target, sid, entry["historyRelativeDir"]
                    )
                    changed = undo_journal.changes(baseline, current)
                    if changed:
                        modified.append(
                            {
                                "targetId": sid,
                                "sourceId": entry.get("sourceId"),
                                "changed": changed,
                            }
                        )
    if modified and not force:
        raise UndoRefusedInProgress(
            str(len(modified))
            + " imported session(s) changed after import (for example the conversation "
            "was continued); nothing was undone. Repeat with --force to remove them anyway",
            modified,
            [],
            [path for path, _, _ in reversed(planned)],
        )


def run_undo(args):
    target = m.target_path(args.data_dir)
    if bool(args.report) == bool(args.run):
        raise m.MigrationError("undo 需要 --report 或 --run 其中之一")
    report_path = None
    if args.report:
        report_path = Path(args.report).expanduser().absolute()
        raw = m.regular(report_path).read_bytes()
        # 基线是本次真正读到的字节：解析期间别人改写过这份报告时，下面的守卫照样
        # 认得出来，不会把对方写下的内容当成自己的基线。
        _note(report_path, raw)
        report = json.loads(raw.decode("utf-8"))
        if not isinstance(report, dict):
            raise m.MigrationError("报告文件不是一份有效的报告")
        batches = [
            batch
            for batch in report.get("batches", [])
            if isinstance(batch, dict) and batch.get("undo")
        ]
        if not batches:
            raise m.MigrationError("这份报告没有可撤销的导入")
        planned = [
            (batch["undo"], batch, _batch_target_ids(report, batch))
            for batch in batches
        ]
    else:
        planned = [(args.run, None, None)]
    if report_path is not None:
        try:
            _guard(report_path)
        except m.MigrationError:
            # 撤销会改数据库：报告已经被别人改写过就不要开始。
            raise m.MigrationError(
                "这份报告已被另一个进程改写，未开始撤销；"
                "请等另一个进程结束后重新 undo"
            ) from None
    precheck_undo(target, planned, args.force)
    results = []
    for index in range(len(planned) - 1, -1, -1):
        path = planned[index][0]
        try:
            results.append(undo_journal.undo(target, path, force=args.force))
        except undo_journal.UndoRefused as exc:
            raise UndoRefusedInProgress(
                str(exc),
                exc.sessions,
                results,
                [planned[position][0] for position in range(index, -1, -1)],
            ) from exc
    if report_path is not None:
        report["state"] = "undone"
        try:
            _guard(report_path)
        except m.MigrationError:
            # 数据库已经撤销，不能再把旧报告盖到别人新写的报告上：如实说明状态。
            raise m.MigrationError(
                "数据库已按回滚记录撤销，但这份报告已被另一个进程改写，未更新报告；"
                "请人工核对报告与数据库"
            ) from None
        save(report_path, report)
    return 0, {"status": "undone", "runs": results}


def run_repair(args):
    """Fix titles and sessionOrigin of sessions an older import left behind."""
    target = m.target_path(args.data_dir)
    database = target / "v2/sqlite/runtime-state.sqlite"
    if not args.apply:
        with m.connect(database) as db:
            m.check_target(db, args.agent)
            return 0, dict(repair_sessions.preview(db, target), mode="preview")
    with m.migration_lock(target):
        with m.connect(database, writable=True) as db:
            m.check_target(db, args.agent)
            result = repair_sessions.apply(db, target)
    return 0, dict(result, mode="applied")


def run_regroup(args):
    """Move already imported sessions to their original project directory."""
    target = m.target_path(args.data_dir)
    database = target / "v2/sqlite/runtime-state.sqlite"
    if args.restore:
        if not args.rollback:
            raise m.MigrationError("还原需要 --rollback <回滚记录>")
        path = Path(args.rollback).expanduser().absolute()
        journal = json.loads(m.regular(path).read_text(encoding="utf-8"))
        if not isinstance(journal, dict) or not isinstance(journal.get("entries"), list):
            raise m.MigrationError("回滚记录格式不对")
        with m.migration_lock(target):
            with m.connect(database, writable=True) as db:
                m.check_target(db, args.agent)
                result = regroup_sessions.restore(db, journal, target)
        return 0, dict(result, mode="restored", rollback=str(path))
    if not args.apply:
        with m.connect(database) as db:
            m.check_target(db, args.agent)
            return 0, dict(regroup_sessions.preview(db, target), mode="preview")
    if not args.rollback:
        raise m.MigrationError("写入需要 --rollback <回滚记录路径>")
    path = Path(args.rollback).expanduser().absolute()
    if m.is_link(path):
        raise m.MigrationError("回滚记录路径不能是软链接")
    with m.migration_lock(target):
        with m.connect(database, writable=True) as db:
            m.check_target(db, args.agent)
            result = regroup_sessions.apply(db, target)
    journal = result.pop("journal", {"entries": [], "createdProjects": []})
    rollback = None
    if journal.get("entries"):
        # Nothing moved: keep the previous rollback journal instead of overwriting it.
        save(path, dict(journal, version=1), create=True)
        rollback = str(path)
    return 0, dict(result, mode="applied", rollback=rollback)


def run_relocate(args):
    """Point sessions and project folders at a directory that exists again."""
    target = m.target_path(args.data_dir)
    database = target / "v2/sqlite/runtime-state.sqlite"
    extras = [
        os.path.abspath(os.path.expanduser(item)) for item in (args.extra or [])
    ]
    if args.restore:
        if not args.rollback:
            raise m.MigrationError("还原需要 --rollback <回滚记录>")
        path = Path(args.rollback).expanduser().absolute()
        journal = json.loads(m.regular(path).read_text(encoding="utf-8"))
        if not isinstance(journal, dict) or not isinstance(journal.get("entries"), list):
            raise m.MigrationError("回滚记录格式不对")
        with m.migration_lock(target):
            with m.connect(database, writable=True) as db:
                m.check_target(db, args.agent)
                result = relocate_sessions.restore(db, journal, target)
        return 0, dict(result, mode="restored", rollback=str(path))
    if not args.apply:
        with m.connect(database) as db:
            m.check_target(db, args.agent)
            result = relocate_sessions.preview(db, target)
        result["paths"] = dict(
            result["paths"], **relocate_sessions.resolve_paths(extras)
        )
        return 0, dict(result, mode="preview")
    if not args.rollback:
        raise m.MigrationError("写入需要 --rollback <回滚记录路径>")
    path = Path(args.rollback).expanduser().absolute()
    if m.is_link(path):
        raise m.MigrationError("回滚记录路径不能是软链接")
    with m.migration_lock(target):
        with m.connect(database, writable=True) as db:
            m.check_target(db, args.agent)
            result = relocate_sessions.apply(db, target)
    result["paths"] = dict(result["paths"], **relocate_sessions.resolve_paths(extras))
    journal = result.pop("journal", {"entries": [], "projects": []})
    rollback = None
    if (
        journal.get("entries")
        or journal.get("projects")
        or journal.get("removedProjects")
        or journal.get("hiddenProjects")
    ):
        # Nothing changed: keep the previous rollback journal instead of overwriting it.
        save(path, dict(journal, version=1), create=True)
        rollback = str(path)
    return 0, dict(result, mode="applied", rollback=rollback)


def execute(args):
    global ACTIVE_COMMAND
    ACTIVE_COMMAND = args.command
    # relocate reads the database only: a saved scan directory that is gone must
    # not stop it from repairing the paths it would have been used for.
    if args.scan_dir and args.command != "relocate":
        if args.command == "dirs":
            # A saved directory may be gone (an unmounted volume): list it as
            # missing instead of failing, so another one can still be chosen.
            cs.set_scan_dir(args.scan_dir)
        else:
            # A typed path may be the Cursor home rather than its projects directory.
            cs.set_scan_dir(cs.normalize_scan_dir(args.scan_dir))
    if args.command == "dirs":
        return run_dirs(args)
    if args.command == "scan":
        return scan(args)
    if args.command == "repair":
        return run_repair(args)
    if args.command == "regroup":
        if args.apply and args.restore:
            raise m.MigrationError("--apply 与 --restore 不能同时使用")
        return run_regroup(args)
    if args.command == "relocate":
        if args.apply and args.restore:
            raise m.MigrationError("--apply 与 --restore 不能同时使用")
        return run_relocate(args)
    if args.command == "undo":
        return run_undo(args)
    if not args.report:
        raise m.MigrationError("plan/apply 需要 --report <job.json>")
    if not 1 <= args.batch_size <= 100:
        raise m.MigrationError("--batch-size 必须在 1 到 100 之间")
    job = make_job(args)
    path = Path(args.report).expanduser().absolute()
    if m.is_link(path):
        raise m.MigrationError("报告路径不能是软链接")
    path = path.resolve()
    if args.command == "plan":
        if path.exists():
            raise m.MigrationError("预览报告已存在；请换一个报告路径，或直接 apply")
        report = preview(job, path, selected_paths(args))
    else:
        if not path.exists():
            raise m.MigrationError("没有预览报告；请先 plan 并由用户确认后再 apply")
        raw = m.regular(path).read_bytes()
        _note(path, raw)
        report = json.loads(raw.decode("utf-8"))
        if not isinstance(report, dict):
            raise m.MigrationError("报告文件不是一份有效的报告；请重新 plan")
        if report.get("version") != VERSION or report.get("config") != job["config"]:
            raise m.MigrationError("报告与当前配置不一致；请重新扫描并预览")
        state = report.get("state")
        if state == "undone":
            raise m.MigrationError("这份导入已撤销；请重新预览")
        if state == "previewing":
            raise m.MigrationError(
                "预览尚未完成（previewing），请重新 plan 生成完整预览后再 apply"
            )
        if state not in APPLY_STATES:
            raise m.MigrationError(
                "报告状态不允许 apply: "
                + str(state)
                + "；请重新 plan 生成完整预览"
            )
        report = run_apply(job, path, report, args.batch_size)
    result = summary(report, path)
    result["sourceType"] = m.SOURCE_TYPE
    code = 2 if result["status"] == "completed-with-errors" else 0
    if args.command == "plan" and any(
        isinstance(entry, dict) and entry.get("status") == "incompatible"
        for entry in report.get("sessions", [])
    ):
        # A preview that could not plan one of the chosen transcripts is not a
        # clean run: the exit code says so, as the table in SKILL.md does.
        code = 2
    return code, result


class _Parser(argparse.ArgumentParser):
    """参数错误也按契约走：stderr 一行 JSON、退出码 1。"""

    def error(self, message):
        m.print_result({"error": message, "type": "ArgumentError"}, file=sys.stderr)
        raise SystemExit(1)


def parser():
    p = _Parser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument(
        "command",
        choices=["dirs", "scan", "plan", "apply", "undo", "repair", "regroup", "relocate"],
    )
    p.add_argument("--path", action="append", help="转录文件绝对路径（可重复）")
    p.add_argument("--report", help="预览与进度 JSON 路径（plan/apply/undo）")
    p.add_argument("--data-dir", default=str(Path.home() / ".minimax"))
    p.add_argument("--agent", default="mavis")
    p.add_argument(
        "--scan-dir",
        help="读取转录的目录（缺省 ~/.cursor/projects；目录不存在时报错）",
    )
    p.add_argument("--batch-size", type=int, default=10)
    p.add_argument("--run", help="undo: 某次运行的 undo.json（或其目录）")
    p.add_argument(
        "--force",
        action="store_true",
        help="undo: 即使会话在导入后被使用过也撤销",
    )
    p.add_argument(
        "--apply",
        action="store_true",
        help="repair: 真正写入（缺省只检查，不写任何数据）",
    )
    p.add_argument(
        "--restore",
        action="store_true",
        help="regroup: 按回滚记录把会话放回原来的工作目录",
    )
    p.add_argument("--rollback", help="regroup/relocate: 回滚记录 JSON 路径（写入或还原时使用）")
    p.add_argument(
        "--extra",
        action="append",
        help="relocate: 只解析并报告、不写入数据库的路径（可重复）",
    )
    p.add_argument(
        "--restore-projects",
        action="store_true",
        help="工作区项目已从侧栏移除时，显式恢复",
    )
    return p


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        code, result = execute(args)
    except undo_journal.UndoRefused as exc:
        payload = {"error": str(exc), "type": "UndoRefused", "modified": exc.sessions}
        if isinstance(exc, UndoRefusedInProgress):
            payload["completed"] = exc.completed
            payload["remaining"] = exc.remaining
        m.print_result(payload, file=sys.stderr)
        return 3
    except ERRORS as exc:
        m.print_result({"error": str(exc), "type": type(exc).__name__}, file=sys.stderr)
        return 1
    m.print_result(result)
    return code


if __name__ == "__main__":
    import signal

    def interrupted(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        if ACTIVE_COMMAND == "plan":
            resume = "预览被中断，报告尚未完成；请换一份报告路径重新 plan"
        elif ACTIVE_COMMAND == "apply":
            resume = "用同一份报告重新 apply"
        else:
            resume = "命令被中断，请重新运行"
        m.print_result({"status": "interrupted", "resume": resume}, file=sys.stderr)
        sys.exit(130)
