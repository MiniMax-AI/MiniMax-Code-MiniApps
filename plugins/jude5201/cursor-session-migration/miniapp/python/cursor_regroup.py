"""Move sessions already imported from Cursor to the project directory they came from.

Only the workspace fields of a session row change: workspace_dir,
project_workspace_dir and record_json.workspaceDir. project_id and the project
aggregates are recomputed by the database trigger that fires on
project_workspace_dir. No row is deleted, no message is touched and the history
files stay where they are. A session whose Cursor project folder name cannot be
matched to exactly one existing directory stays where it is; cursor_source
.project_dir() falls back to the deepest existing parent when the directory
itself is gone, so sessions from one directory still end up in one project.

  preview(db)          read-only: what would change
  apply(db)            one transaction guarded by the values read, then a read-back
  restore(db, journal) put the rows back exactly as the journal recorded them
"""

import json

import cursor_source as cs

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
IMPORTED = "json_extract(extra_data_json,'$.importedFrom') IS NOT NULL"


def hidden_projects(db):
    """Workspaces whose project the user took out of the sidebar: never filled."""
    return {
        row[0]
        for row in db.execute(
            "SELECT workspace_dir FROM local_runtime_projects"
            " WHERE project_kind='workspace' AND hidden=1"
        )
    }


def scan(db):
    """Every imported row whose original project directory can be resolved."""
    changes = []
    scanned = 0
    unresolved = 0
    hidden = hidden_projects(db)
    rows = db.execute(
        "SELECT session_id,workspace_dir,project_workspace_dir,project_id,"
        "extra_data_json FROM local_runtime_sessions"
        " WHERE " + IMPORTED + " ORDER BY updated_at_ms DESC"
    ).fetchall()
    for row in rows:
        scanned += 1
        try:
            extra = json.loads(row["extra_data_json"] or "{}")
        except ValueError:
            extra = {}
        source = extra.get("importedFrom") if isinstance(extra, dict) else None
        name = cs.project_name(source) if isinstance(source, str) else ""
        target = cs.project_dir(name)
        if not target:
            unresolved += 1
            continue
        if target in hidden:
            unresolved += 1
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
    return {"scanned": scanned, "unresolved": unresolved, "changes": changes}


def summarize(result):
    groups = {}
    for change in result["changes"]:
        groups[change["workspace"]] = groups.get(change["workspace"], 0) + 1
    return {
        "scanned": result["scanned"],
        "movable": len(result["changes"]),
        "unresolved": result["unresolved"],
        "groups": [
            {"workspace": workspace, "count": count}
            for workspace, count in sorted(groups.items(), key=lambda x: (-x[1], x[0]))
        ],
    }


def readback(db):
    """Rows whose three workspace fields no longer agree, and the project count."""
    broken = db.execute(
        "SELECT COUNT(*) FROM local_runtime_sessions WHERE "
        + IMPORTED
        + " AND (workspace_dir IS NOT project_workspace_dir"
        " OR json_extract(record_json,'$.workspaceDir') IS NOT workspace_dir)"
    ).fetchone()[0]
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


def preview(db):
    return summarize(scan(db))


def apply(db):
    """Rewrite only what scan() found, and only while the row still holds the
    value that was read: a row the app moved in the meantime is left alone."""
    result = scan(db)
    known = existing_projects(db)
    moved = 0
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        for change in result["changes"]:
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
        _reaggregate(
            db,
            {change["oldProjectId"] for change in result["changes"]}
            | _project_ids(db, [change["sessionId"] for change in result["changes"]]),
        )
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
    }
    report["after"] = readback(db)
    return report


def restore(db, journal):
    """Put the rows back; a row that no longer holds the grouped workspace is
    left alone so a later change by the app is never overwritten."""
    entries = journal.get("entries") if isinstance(journal, dict) else None
    if not isinstance(entries, list):
        raise ValueError("回滚记录缺少 entries")
    created = journal.get("createdProjects") if isinstance(journal, dict) else None
    restored = 0
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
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
        _reaggregate(
            db,
            {entry.get("oldProjectId") for entry in entries}
            | _project_ids(db, [entry["sessionId"] for entry in entries]),
        )
        dropped = _drop_empty_projects(db, created if isinstance(created, list) else [])
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"restored": restored, "droppedProjects": dropped, "after": readback(db)}
