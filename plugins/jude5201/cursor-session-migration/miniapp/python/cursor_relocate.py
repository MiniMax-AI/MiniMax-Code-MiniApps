"""Point sessions and project folders at a directory that exists again.

A working directory stops existing when the machine changes: the home directory
moves to another volume, a volume is mounted under another name, or a link that
used to resolve no longer does. The task list then shows the project folder as
deleted or moved. This module rewrites such a path to the same path under a
mounted volume, and only when exactly one volume holds it. A path that still
exists is never rewritten, no row is deleted and no message is touched.

  preview(db)           read-only: what would change
  apply(db)             one transaction guarded by the values read, then a read-back
  restore(db, journal)  put the rows back exactly as the journal recorded them
"""

import os

import cursor_regroup as regroup
import cursor_source as cs

EXAMPLES = 20

SESSION_UPDATE = (
    "UPDATE local_runtime_sessions"
    " SET workspace_dir=?, project_workspace_dir=?,"
    " record_json=CASE WHEN ? IS NULL THEN record_json"
    " ELSE json_set(record_json,'$.workspaceDir',?) END"
    " WHERE session_id=? AND workspace_dir IS ? AND project_workspace_dir IS ?"
    " AND CASE WHEN json_valid(record_json)"
    " THEN json_extract(record_json,'$.workspaceDir') END IS ?"
)
PROJECT_UPDATE = (
    "UPDATE local_runtime_projects SET workspace_dir=?"
    " WHERE project_id=? AND workspace_dir IS ?"
)


def _dead(path):
    """True for an absolute path that no longer exists here."""
    return isinstance(path, str) and path.startswith("/") and not os.path.exists(path)


def _lookup(path, cache):
    """(directory, ambiguous) for a path that no longer exists: the same path
    under a mounted volume when exactly one volume holds it, and whether more
    than one volume does. ("", False) when the path still exists or when no
    volume holds it. os.path.isdir() only: no file is opened."""
    if not _dead(path):
        return "", False
    if path not in cache:
        found = []
        seen = set()
        for volume in cs._volumes():
            candidate = volume + path
            if not os.path.isdir(candidate):
                continue
            try:
                info = os.stat(candidate)
            except OSError:
                continue
            # One directory can be reached through two volume paths (a system
            # volume and its data volume): compare the directory itself, not
            # the path string, so that is not mistaken for two candidates.
            key = (info.st_dev, info.st_ino)
            if key not in seen:
                seen.add(key)
                found.append(candidate)
        cache[path] = (found[0] if len(found) == 1 else "", len(found) > 1)
    return cache[path]


def resolve_paths(paths):
    """path -> the directory it now lives at, for the paths that moved."""
    cache = {}
    found = {}
    for path in paths:
        target, _ = _lookup(path, cache)
        if target:
            found[path] = target
    return found


def scan(db):
    """Every row whose working directory no longer exists here but exists under
    exactly one mounted volume. Reads only."""
    cache = {}
    paths = {}
    unresolved = {}

    def resolve(path):
        target, _ = _lookup(path, cache)
        if target:
            paths[path] = target
        return target

    taken = {
        row["workspace_dir"]
        for row in db.execute("SELECT workspace_dir FROM local_runtime_projects")
    }
    projects = []
    conflicts = []
    for row in db.execute(
        "SELECT project_id,project_kind,workspace_dir FROM local_runtime_projects"
        " ORDER BY project_id"
    ).fetchall():
        old = row["workspace_dir"]
        target = resolve(old)
        if not target:
            if _dead(old):
                note = unresolved.setdefault(
                    old,
                    {
                        "path": old,
                        "sessions": 0,
                        "folders": 0,
                        "ambiguous": _lookup(old, cache)[1],
                    },
                )
                note["folders"] += 1
            continue
        change = {
            "projectId": row["project_id"],
            "kind": row["project_kind"],
            "workspace": target,
            "oldWorkspace": old,
        }
        if target in taken:
            # Another project folder already stands at that directory.
            conflicts.append(change)
            continue
        taken.add(target)
        projects.append(change)

    entries = []
    rows = db.execute(
        "SELECT session_id,project_id,workspace_dir,project_workspace_dir,"
        " CASE WHEN json_valid(record_json)"
        " THEN json_extract(record_json,'$.workspaceDir') END AS record_workspace"
        " FROM local_runtime_sessions ORDER BY session_id"
    ).fetchall()
    for row in rows:
        fields = [
            row["workspace_dir"],
            row["project_workspace_dir"],
            row["record_workspace"],
        ]
        targets = [resolve(value) for value in fields]
        stuck = {
            value
            for value, target in zip(fields, targets)
            if _dead(value) and not target
        }
        for value in stuck:
            note = unresolved.setdefault(
                value,
                {
                    "path": value,
                    "sessions": 0,
                    "folders": 0,
                    "ambiguous": _lookup(value, cache)[1],
                },
            )
            note["sessions"] += 1
        if stuck:
            # A row is moved only when every directory it points at resolves:
            # a half-moved row would disagree with itself.
            continue
        if not any(targets):
            continue
        has_record = isinstance(fields[2], str)
        entries.append(
            {
                "sessionId": row["session_id"],
                "projectId": row["project_id"],
                "workspace": targets[0] or fields[0],
                "oldWorkspace": fields[0],
                "projectWorkspace": targets[1] or fields[1],
                "oldProjectWorkspace": fields[1],
                "recordWorkspace": (targets[2] or fields[2]) if has_record else None,
                "oldRecordWorkspace": fields[2] if has_record else None,
            }
        )
    return {
        "scanned": len(rows),
        "entries": entries,
        "projects": projects,
        "projectConflicts": conflicts,
        "unresolved": sorted(
            unresolved.values(), key=lambda note: (-note["sessions"], note["path"])
        ),
        "paths": paths,
    }


def summarize(result):
    groups = {}
    for entry in result["entries"]:
        target = entry["projectWorkspace"] or entry["workspace"] or ""
        groups[target] = groups.get(target, 0) + 1
    return {
        "scanned": result["scanned"],
        "movable": len(result["entries"]),
        "projects": len(result["projects"]),
        "projectConflicts": len(result["projectConflicts"]),
        "unresolved": result["unresolved"],
        "paths": result["paths"],
        "groups": [
            {"workspace": workspace, "count": count}
            for workspace, count in sorted(
                groups.items(), key=lambda item: (-item[1], item[0])
            )
        ],
        "examples": result["entries"][:EXAMPLES],
        "projectExamples": result["projects"][:EXAMPLES],
        "conflictExamples": result["projectConflicts"][:EXAMPLES],
    }


def readback(db):
    """Sessions and project folders that still point at a directory which does
    not exist on this machine."""
    dead_sessions = 0
    for row in db.execute(
        "SELECT workspace_dir,project_workspace_dir,"
        " CASE WHEN json_valid(record_json)"
        " THEN json_extract(record_json,'$.workspaceDir') END AS record_workspace"
        " FROM local_runtime_sessions"
    ):
        if any(
            _dead(value)
            for value in (
                row["workspace_dir"],
                row["project_workspace_dir"],
                row["record_workspace"],
            )
        ):
            dead_sessions += 1
    dead_projects = sum(
        1
        for row in db.execute("SELECT workspace_dir FROM local_runtime_projects")
        if _dead(row["workspace_dir"])
    )
    return {"deadSessions": dead_sessions, "deadProjects": dead_projects}


def _reaggregate(db, project_ids):
    for project_id in sorted({pid for pid in project_ids if pid}):
        db.execute(regroup.AGGREGATE, (project_id,))


def _session_params(
    entry, workspace, project, record, guard_workspace, guard_project, guard_record
):
    """Values for SESSION_UPDATE: what to write, and the values the row must
    still hold for the write to happen."""
    return (
        workspace,
        project,
        entry["recordWorkspace"],
        record,
        entry["sessionId"],
        guard_workspace,
        guard_project,
        guard_record,
    )


def preview(db):
    return summarize(scan(db))


def apply(db):
    """Rewrite only what scan() found, and only while the row still holds the
    value that was read: a row the app moved in the meantime is left alone."""
    result = scan(db)
    sessions = 0
    projects = 0
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        # Project folders first: a session moved to the new directory then keeps
        # the project it already belongs to.
        for change in result["projects"]:
            cursor = db.execute(
                PROJECT_UPDATE,
                (change["workspace"], change["projectId"], change["oldWorkspace"]),
            )
            projects += cursor.rowcount
        for entry in result["entries"]:
            cursor = db.execute(
                SESSION_UPDATE,
                _session_params(
                    entry,
                    entry["workspace"],
                    entry["projectWorkspace"],
                    entry["recordWorkspace"],
                    entry["oldWorkspace"],
                    entry["oldProjectWorkspace"],
                    entry["oldRecordWorkspace"],
                ),
            )
            sessions += cursor.rowcount
        _reaggregate(
            db,
            {entry["projectId"] for entry in result["entries"]}
            | {change["projectId"] for change in result["projects"]}
            | regroup._project_ids(db, [entry["sessionId"] for entry in result["entries"]]),
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    report = summarize(result)
    report["applied"] = {"sessions": sessions, "projects": projects}
    report["journal"] = {
        "entries": result["entries"],
        "projects": result["projects"],
        "unresolved": result["unresolved"],
    }
    report["after"] = readback(db)
    return report


def restore(db, journal):
    """Put the rows back; a row that no longer holds the directory this run
    wrote is left alone so a later change by the app is never overwritten."""
    entries = journal.get("entries") if isinstance(journal, dict) else None
    projects = journal.get("projects") if isinstance(journal, dict) else None
    if not isinstance(entries, list) or not isinstance(projects, list):
        raise ValueError("回滚记录缺少 entries 或 projects")
    restored = 0
    projects_restored = 0
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        for change in projects:
            if not isinstance(change, dict):
                continue
            cursor = db.execute(
                PROJECT_UPDATE,
                (change["oldWorkspace"], change["projectId"], change["workspace"]),
            )
            projects_restored += cursor.rowcount
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            cursor = db.execute(
                SESSION_UPDATE,
                _session_params(
                    entry,
                    entry["oldWorkspace"],
                    entry["oldProjectWorkspace"],
                    entry["oldRecordWorkspace"],
                    entry["workspace"],
                    entry["projectWorkspace"],
                    entry["recordWorkspace"],
                ),
            )
            restored += cursor.rowcount
        _reaggregate(
            db,
            {
                entry.get("projectId")
                for entry in entries
                if isinstance(entry, dict)
            }
            | {
                change.get("projectId")
                for change in projects
                if isinstance(change, dict)
            }
            | regroup._project_ids(
                db,
                [
                    entry.get("sessionId")
                    for entry in entries
                    if isinstance(entry, dict)
                ],
            ),
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {
        "restored": restored,
        "projectsRestored": projects_restored,
        "after": readback(db),
    }
