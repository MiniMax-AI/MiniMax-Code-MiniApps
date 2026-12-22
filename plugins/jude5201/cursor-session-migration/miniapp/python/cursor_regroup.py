"""Move sessions already imported from Cursor to the project directory they came from.

Only the workspace fields of a session row change: workspace_dir,
project_workspace_dir and record_json.workspaceDir. project_id and the project
aggregates are recomputed by the database trigger that fires on
project_workspace_dir. No row is deleted, no message is touched and the history
files stay where they are. A session whose Cursor project folder name cannot be
matched to exactly one existing directory falls back to the directory its first
question's @ references point at (cursor_source.attachment_dir()) and stays where
it is when that is not one directory either; cursor_source.project_dir() falls
back to the deepest existing parent when the directory itself is gone, so sessions
from one directory still end up in one project.

When a project folder already stands at the directory a session resolves to, the
session is written into that folder, spelled the way the folder is spelled,
instead of creating a second folder at the same directory under the resolved
path: the path repair (cursor_relocate) folds such a pair back at once, and the
two steps would otherwise keep rewriting the same rows. A directory whose
folders were all taken out of the sidebar is never filled.

The app rewrites extra_data_json when a session is continued, which drops the
importer's importedFrom. recover_sources() finds the transcript behind such a
session again: a session still sitting in the history index whose first user
message is identical to the first user message of exactly one transcript that no
other session claims, and always only when the session id is the deterministic
target id the importer derives from that transcript.

Only sessions this plugin's own provenance marker proves it imported are moved
(deepseek_core.owns_session); a session the app itself or another migration tool
wrote is counted in notOwned and left where it is. After the write, the undo
journals that own the moved sessions get the new state as their baseline
(deepseek_undo.maintain), so undo still works for a session nobody used.

  preview(db, target)          read-only: what would change
  apply(db, target)            one transaction guarded by the values read, then a read-back
  restore(db, journal, target) put the rows back exactly as the journal recorded them
"""

import json
import os

import cursor_source as cs
import deepseek_core as m
import deepseek_undo as undo

AGGREGATE = (
    "UPDATE local_runtime_projects"
    " SET latest_activity_at_ms = COALESCE((SELECT MAX(s.updated_at_ms)"
    "   FROM local_runtime_sessions s"
    "   WHERE s.project_id = local_runtime_projects.project_id"
    "     AND s.columnar_version = 3 AND s.archived = 0"
    "     AND s.visibility <> 'hidden'"
    "     AND s.session_kind NOT IN ('peek', 'channel', 'cron')), 0),"
    " session_count = (SELECT COUNT(*) FROM local_runtime_sessions s"
    "   WHERE s.project_id = local_runtime_projects.project_id"
    "     AND s.columnar_version = 3 AND s.archived = 0"
    "     AND s.visibility <> 'hidden'"
    "     AND s.session_kind NOT IN ('peek', 'channel', 'cron')"
    "     AND s.parent_session_id IS NULL)"
    " WHERE project_id = ?"
)
INTERNAL_KINDS = ("peek", "channel", "cron")


def project_block_reason(row):
    """'' when a project folder is shown in the task list, else why it is not:
    'sidebar-removal' for a hidden folder that carries the app's sidebar-removal
    mark (the deletion boundary written when a folder is taken out of the
    sidebar), 'hidden' for any other hidden folder.

    Only `hidden` decides whether the app shows a folder, and its sessions are
    not shown while the folder is hidden whatever their own visibility says. A
    folder that is shown again keeps the mark as a record of where the removal
    boundary was; while it is shown it is an ordinary visible folder for every
    session moved into it."""
    try:
        hidden = row["hidden"]
    except (KeyError, IndexError):
        hidden = 0
    if not hidden:
        return ""
    try:
        raw = row["extra_data_json"]
    except (KeyError, IndexError):
        raw = "{}"
    try:
        data = json.loads(raw) if isinstance(raw, str) and raw else {}
    except ValueError:
        return "hidden"
    if isinstance(data, dict) and "sidebarRemoval" in data:
        return "sidebar-removal"
    return "hidden"


def project_visible(row):
    """True when a project folder is shown in the task list: not hidden. The
    app's sidebar-removal mark only records where the removal boundary was
    and does not block a folder that is shown again. Shared by the path fold
    and the regroup pass so neither ever moves a visible session into a
    folder that would make it disappear."""
    return not project_block_reason(row)


def session_visible(row):
    """True when a session row is shown in the task list: not hidden, not
    archived and not an internal session kind."""
    def field(name, default):
        try:
            value = row[name]
        except (KeyError, IndexError):
            return default
        return default if value is None else value

    return (
        field("visibility", "visible") != "hidden"
        and not field("archived", 0)
        and field("session_kind", "conversation") not in INTERNAL_KINDS
    )


def visibility_change_reason(row, old_reason, new_reason):
    """'' when moving this session is allowed, else why moving a visible
    session between the source folder and the target folder would show or hide
    it. old_reason and new_reason are project_block_reason() of the folder the
    session leaves and joins, '' when that folder is shown or has no row. Only
    hidden blocks; sidebarRemoval only labels the reason. Shared by the path
    repair and the regroup pass so both follow the same rule."""
    if not session_visible(row):
        return ""
    old_hidden = bool(old_reason)
    new_hidden = bool(new_reason)
    if old_hidden == new_hidden:
        return ""
    if new_hidden:
        return new_reason
    return old_reason + "-member"


def _blocked_projects(db):
    """workspace_dir -> why that project folder is not shown in the task list."""
    blocked = {}
    for row in db.execute(
        "SELECT workspace_dir,hidden,extra_data_json"
        " FROM local_runtime_projects WHERE project_kind='workspace'"
    ):
        reason = project_block_reason(row)
        if reason:
            blocked[row["workspace_dir"]] = reason
    return blocked



def _imported_from(row):
    """The transcript path the importer recorded, '' when the row has none."""
    try:
        extra = json.loads(row["extra_data_json"] or "{}")
    except ValueError:
        return ""
    source = extra.get("importedFrom") if isinstance(extra, dict) else None
    return source if isinstance(source, str) and source else ""


def _marker_source(marker):
    """The transcript this plugin's own provenance marker recorded for a
    session; '' when the marker names none."""
    source = marker.get("importedFrom")
    return source if isinstance(source, str) and source else ""


def _first_user_text(db, session_id):
    """The visible text of the session's first user message, as stored."""
    row = db.execute(
        "SELECT data_json FROM local_runtime_message_rows"
        " WHERE session_id=? AND role='user' ORDER BY created_at_ms, id LIMIT 1",
        (session_id,),
    ).fetchone()
    if not row:
        return ""
    try:
        data = json.loads(row["data_json"] or "{}")
    except ValueError:
        return ""
    text = data.get("msg_content") if isinstance(data, dict) else None
    return text if isinstance(text, str) else ""


def recover_sources(db, rows, claimed=None):
    """session id -> transcript path, for sessions whose importedFrom the app
    dropped when it continued them.

    Only a session still sitting in the history index is considered, and only when
    exactly one transcript that no session claims starts with the very same first
    user message AND hashes to this session id with the importer's identity root;
    a session whose identity cannot be proven is left alone. Nothing is written."""
    index = cs.workspace()
    orphans = [
        row
        for row in rows
        if not _imported_from(row) and row["workspace_dir"] == index
    ]
    if not orphans:
        return {}
    if claimed is None:
        claimed = (_imported_from(row) for row in rows)
    # claimed names the transcripts other sessions already stand for, so a
    # transcript another session owns is never handed to a second one.
    claimed = {os.path.realpath(source) for source in claimed if source}
    texts = {}
    for path in cs.transcript_files():
        if os.path.realpath(path) in claimed:
            continue
        text = cs.first_user_text(path)
        if text:
            texts.setdefault(text, []).append(path)
    found = {}
    used = set()
    for row in orphans:
        sid = row["session_id"]
        text = _first_user_text(db, sid)
        matches = [
            path
            for path in (texts.get(text, []) if text else [])
            if path not in used
            and m.identity(cs.IDENTITY_ROOT, cs.source_id(path)) == sid
        ]
        if len(matches) == 1:
            found[sid] = matches[0]
            used.add(matches[0])
    return found


def scan(db, target):
    """Every row this plugin imported whose original project directory can be
    resolved. Reads only."""
    changes = []
    skipped = []
    scanned = 0
    unresolved = 0
    not_owned = 0
    blocked = _blocked_projects(db)
    projects_by_id = {
        project["project_id"]: project
        for project in db.execute(
            "SELECT project_id,hidden,extra_data_json"
            " FROM local_runtime_projects"
        )
    }
    rows = db.execute(
        "SELECT session_id,workspace_dir,project_workspace_dir,project_id,"
        "extra_data_json,visibility,archived,session_kind,history_relative_dir"
        " FROM local_runtime_sessions ORDER BY updated_at_ms DESC"
    ).fetchall()
    owners = m.session_owners(target, rows)
    claimed = []
    for row in rows:
        source = _imported_from(row)
        if source:
            claimed.append(source)
        marker = owners.get(row["session_id"])
        if marker is not None:
            claimed.append(_marker_source(marker))
    recovered = recover_sources(
        db,
        [
            row
            for row in rows
            if row["session_id"] in owners
            and not (
                _imported_from(row) or _marker_source(owners[row["session_id"]])
            )
        ],
        claimed,
    )
    for row in rows:
        marker = owners.get(row["session_id"])
        if marker is None:
            # Not proven to be ours: another migration tool's session or a native
            # one. A row that still names an importedFrom is reported, not moved.
            if _imported_from(row):
                not_owned += 1
            continue
        source = (
            _imported_from(row)
            or _marker_source(marker)
            or recovered.get(row["session_id"], "")
        )
        if not source:
            continue
        scanned += 1
        name = cs.project_name(source)
        try:
            target = cs.project_dir(name) or cs.attachment_dir(source)
        except ValueError:
            # The same path exists on more than one mounted volume: this
            # session's directory cannot be decided, so it keeps its place.
            unresolved += 1
            skipped.append(
                {
                    "sessionId": row["session_id"],
                    "project": name,
                    "workspace": "",
                    "reason": "ambiguous-directory",
                }
            )
            continue
        if not target:
            unresolved += 1
            continue
        project = m.select_project(db, target)
        reason = ""
        if project is not None:
            # A project folder already stands at that directory: the session
            # goes into it, spelled the way that folder is spelled. A second
            # folder at the same directory under the resolved path would be
            # folded back by the path repair at once, and the two steps would
            # keep rewriting the same rows.
            reason = project_block_reason(project)
            target = project["workspace_dir"]
        if not reason:
            reason = blocked.get(target, "")
        old_project = projects_by_id.get(row["project_id"])
        old_reason = (
            project_block_reason(old_project) if old_project is not None else ""
        )
        reason = visibility_change_reason(row, old_reason, reason)
        if reason:
            unresolved += 1
            skipped.append(
                {
                    "sessionId": row["session_id"],
                    "project": name,
                    "workspace": target,
                    "reason": reason,
                }
            )
            continue
        if target == row["workspace_dir"] and target == row["project_workspace_dir"]:
            continue
        changes.append(
            {
                "sessionId": row["session_id"],
                "project": name,
                "workspace": target,
                "oldWorkspace": row["workspace_dir"],
                "oldProjectWorkspace": row["project_workspace_dir"],
                "oldProjectId": row["project_id"],
            }
        )
    return {
        "scanned": scanned,
        "unresolved": unresolved,
        "notOwned": not_owned,
        "skipped": skipped,
        "changes": changes,
    }


def summarize(result):
    groups = {}
    for change in result["changes"]:
        groups[change["workspace"]] = groups.get(change["workspace"], 0) + 1
    skipped = result.get("skipped", [])
    return {
        "scanned": result["scanned"],
        "movable": len(result["changes"]),
        "unresolved": result["unresolved"],
        "notOwned": result["notOwned"],
        "skipped": len(skipped),
        "skipExamples": skipped[:20],
        "groups": [
            {"workspace": workspace, "count": count}
            for workspace, count in sorted(groups.items(), key=lambda x: (-x[1], x[0]))
        ],
    }


def readback(db, target, session_ids=()):
    """Rows whose three workspace fields no longer agree, and the project count.
    Only rows this plugin's own marker proves it imported are counted, plus the
    rows this run touched."""
    written = {session_id for session_id in session_ids if session_id}
    broken = 0
    for row in db.execute(
        "SELECT session_id,workspace_dir,project_workspace_dir,record_json,"
        "history_relative_dir FROM local_runtime_sessions"
    ):
        session_id = row["session_id"]
        if session_id not in written and (
            m.owns_session(target, session_id, row["history_relative_dir"]) is None
        ):
            continue
        record_workspace = None
        try:
            record = json.loads(row["record_json"] or "")
        except ValueError:
            record = None
        if isinstance(record, dict):
            record_workspace = record.get("workspaceDir")
        if (
            row["workspace_dir"] != row["project_workspace_dir"]
            or record_workspace != row["workspace_dir"]
        ):
            broken += 1
    projects = db.execute(
        "SELECT COUNT(*) FROM local_runtime_projects WHERE project_kind='workspace'"
    ).fetchone()[0]
    return {"inconsistent": broken, "workspaceProjects": projects}


def _reaggregate(db, project_ids):
    for project_id in sorted({pid for pid in project_ids if pid}):
        db.execute(AGGREGATE, (project_id,))


def existing_projects(db):
    """Workspace directory -> project id, before anything is written."""
    return {
        row["workspace_dir"]: row["project_id"]
        for row in db.execute(
            "SELECT project_id,workspace_dir FROM local_runtime_projects"
            " WHERE project_kind='workspace'"
        )
    }


def _drop_empty_projects(db, project_ids):
    """After a restore: remove a project row this run created only while it still
    holds no session and the app has not touched it."""
    dropped = 0
    for project_id in project_ids:
        if db.execute(
            "SELECT COUNT(*) FROM local_runtime_sessions WHERE project_id=?",
            (project_id,),
        ).fetchone()[0]:
            continue
        cursor = db.execute(
            "DELETE FROM local_runtime_projects WHERE project_id=?"
            " AND project_kind='workspace' AND pinned=0 AND hidden=0"
            " AND display_name IS NULL AND listed_at_ms IS NULL AND recent_at_ms IS NULL"
            " AND order_index=2147483647 AND extra_data_json='{}'",
            (project_id,),
        )
        dropped += cursor.rowcount
    return dropped


def _project_ids(db, session_ids):
    found = set()
    for session_id in session_ids:
        row = db.execute(
            "SELECT project_id FROM local_runtime_sessions WHERE session_id=?",
            (session_id,),
        ).fetchone()
        if row:
            found.add(row[0])
    return found


def preview(db, target):
    return summarize(scan(db, target))


def _recheck_visibility(db, change):
    """事务内重新读取来源与目标项目的可见性，返回跳过原因，没有冲突时为空串。

    scan() 在事务外读完会话与两个项目的可见性；另一个连接可以在扫描之后把来源
    或目标项目隐藏起来。这里在写锁内按当前行再判一次：冲突的条目保持原样并被
    报告，绝不把一条可见会话写进会被隐藏的项目里。"""
    row = db.execute(
        "SELECT visibility,archived,session_kind FROM local_runtime_sessions"
        " WHERE session_id=?",
        (change["sessionId"],),
    ).fetchone()
    if row is None:
        return ""
    old = db.execute(
        "SELECT hidden,extra_data_json FROM local_runtime_projects WHERE project_id=?",
        (change["oldProjectId"],),
    ).fetchone()
    new = db.execute(
        "SELECT hidden,extra_data_json FROM local_runtime_projects"
        " WHERE project_kind='workspace' AND workspace_dir=?",
        (change["workspace"],),
    ).fetchone()
    return visibility_change_reason(
        row,
        project_block_reason(old) if old is not None else "",
        project_block_reason(new) if new is not None else "",
    )


def apply(db, target):
    """Rewrite only what scan() found, and only while the row still holds the
    value that was read: a row the app moved in the meantime is left alone."""
    result = scan(db, target)
    ids = [change["sessionId"] for change in result["changes"]]
    moved = 0
    conflicts = []
    known = {}
    before = {}
    after = {}
    written = set()
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        # 写锁已经拿到：写前状态在锁内读，写后状态在提交前读，两者之间只有本次
        # 维护自己的写入；并发续聊既进不了基线，也不会被当成维护结果吸收。
        known = existing_projects(db)
        before = undo.states(db, target, ids)
        for change in result["changes"]:
            reason = _recheck_visibility(db, change)
            if reason:
                # 扫描之后来源或目标项目被隐藏：保持原样并报告。
                conflicts.append(
                    {
                        "sessionId": change["sessionId"],
                        "project": change["project"],
                        "workspace": change["workspace"],
                        "reason": reason,
                    }
                )
                continue
            cursor = db.execute(
                "UPDATE local_runtime_sessions"
                " SET workspace_dir=?, project_workspace_dir=?,"
                " record_json=json_set(record_json,'$.workspaceDir',?)"
                " WHERE session_id=? AND workspace_dir IS ? AND project_workspace_dir IS ?",
                (
                    change["workspace"],
                    change["workspace"],
                    change["workspace"],
                    change["sessionId"],
                    change["oldWorkspace"],
                    change["oldProjectWorkspace"],
                ),
            )
            moved += cursor.rowcount
            if cursor.rowcount:
                # 只有真正写进去的会话才算这次维护的结果。
                written.add(change["sessionId"])
                # The app does not maintain the search index from a trigger.
                m.refresh_search_document(db, change["sessionId"])
        _reaggregate(
            db,
            {change["oldProjectId"] for change in result["changes"]}
            | _project_ids(db, [change["sessionId"] for change in result["changes"]]),
        )
        after = undo.states(db, target, ids)
        db.commit()
    except Exception:
        db.rollback()
        raise
    created = []
    for workspace in sorted({change["workspace"] for change in result["changes"]}):
        if workspace in known:
            continue
        row = db.execute(
            "SELECT project_id FROM local_runtime_projects"
            " WHERE project_kind='workspace' AND workspace_dir=?",
            (workspace,),
        ).fetchone()
        if row:
            created.append(row[0])
    report = summarize(result)
    report["applied"] = {"moved": moved}
    report["visibilityConflicts"] = conflicts
    report["journal"] = {
        "entries": [
            {
                "sessionId": change["sessionId"],
                "workspace": change["workspace"],
                "oldWorkspace": change["oldWorkspace"],
                "oldProjectWorkspace": change["oldProjectWorkspace"],
                "oldProjectId": change["oldProjectId"],
            }
            for change in result["changes"]
        ],
        "createdProjects": created,
        "skipped": result.get("skipped", []),
    }
    report["after"] = readback(db, target, ids)
    report["undoJournals"] = undo.maintain(
        db, target, before, after, "regroup", written
    )
    return report


def restore(db, journal, target):
    """Put the rows back; a row that no longer holds the grouped workspace is
    left alone so a later change by the app is never overwritten."""
    entries = journal.get("entries") if isinstance(journal, dict) else None
    if not isinstance(entries, list):
        raise ValueError("回滚记录缺少 entries")
    created = journal.get("createdProjects") if isinstance(journal, dict) else None
    restored = 0
    ids = [
        entry.get("sessionId")
        for entry in entries
        if isinstance(entry, dict) and entry.get("sessionId")
    ]
    before = {}
    after = {}
    written = set()
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        # 回滚同样是本插件自己的维护：写前写后状态都在锁内采集，提交后按保守
        # 校验刷新导入撤销基线，让回滚之后仍能非强制撤销那次导入。
        before = undo.states(db, target, ids)
        for entry in entries:
            cursor = db.execute(
                "UPDATE local_runtime_sessions"
                " SET workspace_dir=?, project_workspace_dir=?,"
                " record_json=json_set(record_json,'$.workspaceDir',?)"
                " WHERE session_id=? AND workspace_dir IS ? AND project_workspace_dir IS ?"
                " AND json_extract(record_json,'$.workspaceDir') IS ?",
                (
                    entry["oldWorkspace"],
                    entry["oldProjectWorkspace"],
                    entry["oldWorkspace"],
                    entry["sessionId"],
                    entry["workspace"],
                    entry["workspace"],
                    entry["workspace"],
                ),
            )
            restored += cursor.rowcount
            if cursor.rowcount:
                # 只有真正写回去的会话才算这次回滚的结果。
                written.add(entry["sessionId"])
                m.refresh_search_document(db, entry["sessionId"])
        _reaggregate(
            db,
            {entry.get("oldProjectId") for entry in entries}
            | _project_ids(db, [entry["sessionId"] for entry in entries]),
        )
        dropped = _drop_empty_projects(db, created if isinstance(created, list) else [])
        after = undo.states(db, target, ids)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {
        "restored": restored,
        "droppedProjects": dropped,
        "after": readback(db, target, ids),
        "undoJournals": undo.maintain(
            db, target, before, after, "regroup", written
        ),
    }
