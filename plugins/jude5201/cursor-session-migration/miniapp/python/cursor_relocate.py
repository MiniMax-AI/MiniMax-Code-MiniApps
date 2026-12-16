"""Point sessions and project folders at the one directory path they stand for.

A working directory stops existing when the machine changes: the home directory
moves to another volume, a volume is mounted under another name, or a link that
used to resolve no longer does. The task list then shows the project folder as
deleted or moved. This module rewrites such a path to the same path under a
mounted volume, and only when exactly one volume holds it.

One directory can also be reachable through two paths at once — a system volume
and its data volume — which leaves two project folders standing at the same
place. Every session and project row at such a directory is rewritten to one
path, the shortest one, and a project folder that ends up holding no session and
was never shaped by the user is removed. A path that already is the one in use is
never rewritten, no session row is deleted and no message is touched.

A project folder the task list still shows although its directory is gone from
every mounted volume is then taken out of the sidebar the way the app itself
takes one out: hidden, with the app's own sidebar-removal mark. Its sessions are
kept, the values it had are in the journal, and a folder whose volume is not
mounted right now or that the user pinned is left alone and reported.

  preview(db)           read-only: what would change, the folders apply()
                         would delete included
  apply(db)             one transaction guarded by the values read, then a read-back
  restore(db, journal)  put the rows back exactly as the journal recorded them
"""

import json
import os
import stat
import time

import cursor_regroup as regroup
import cursor_source as cs

EXAMPLES = 20
DEFAULT_ORDER = 2147483647
PROJECT_COLUMNS = (
    "project_id",
    "project_kind",
    "workspace_dir",
    "pinned",
    "hidden",
    "order_index",
    "recent_at_ms",
    "latest_activity_at_ms",
    "session_count",
    "extra_data_json",
    "created_at_ms",
    "updated_at_ms",
    "display_name",
    "listed_at_ms",
)
UNSHAPED = (
    "pinned=0 AND hidden=0 AND display_name IS NULL AND listed_at_ms IS NULL"
    " AND recent_at_ms IS NULL AND order_index=" + str(DEFAULT_ORDER)
    + " AND extra_data_json='{}'"
)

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
PROJECT_DELETE = (
    "DELETE FROM local_runtime_projects"
    " WHERE project_id=? AND project_kind='workspace' AND " + UNSHAPED
    + " AND NOT EXISTS (SELECT 1 FROM local_runtime_sessions"
    + "   WHERE project_id=local_runtime_projects.project_id)"
)
PROJECT_INSERT = (
    "INSERT INTO local_runtime_projects (" + ",".join(PROJECT_COLUMNS) + ")"
    " VALUES (" + ",".join("?" * len(PROJECT_COLUMNS)) + ")"
)
PROJECT_HIDE = (
    "UPDATE local_runtime_projects SET hidden=1, updated_at_ms=?, extra_data_json=?"
    " WHERE project_id=? AND hidden=0 AND workspace_dir IS ?"
)
PROJECT_SHOW = (
    "UPDATE local_runtime_projects SET hidden=?, updated_at_ms=?, extra_data_json=?"
    " WHERE project_id=? AND hidden=1 AND workspace_dir IS ? AND extra_data_json IS ?"
)


def _dead(path):
    """True for an absolute path that no longer exists here."""
    return isinstance(path, str) and path.startswith("/") and not os.path.exists(path)


def directory_key(path):
    """(st_dev, st_ino) of an existing directory; None for anything else.
    Two paths that name the same directory through different volumes give the
    same key, which is what makes them one folder."""
    if not isinstance(path, str) or not path.startswith("/"):
        return None
    try:
        info = os.stat(path)
    except OSError:
        return None
    if not stat.S_ISDIR(info.st_mode):
        return None
    return (info.st_dev, info.st_ino)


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


def _volume_absent(path):
    """True for a path under /Volumes/<name> whose volume is not mounted now:
    the directory may well come back, so nothing about it is decided."""
    parts = [part for part in path.split("/") if part]
    if len(parts) < 2 or parts[0] != "Volumes":
        return False
    return not os.path.isdir(os.path.join("/Volumes", parts[1]))


def _extra_object(raw):
    """The folder's extra data as an object; None when it is not one this app
    may rewrite."""
    try:
        data = json.loads(raw) if isinstance(raw, str) and raw else {}
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _removal(data, at_ms):
    """The extra data with the mark the app writes when a project is taken out
    of the sidebar; None when the data cannot be written back."""
    marked = dict(data)
    marked["sidebarRemoval"] = {"atMs": at_ms, "boundaryIds": []}
    try:
        return json.dumps(
            marked, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        )
    except ValueError:
        return None


def resolve_paths(paths):
    """path -> the directory it now lives at, for the paths that moved."""
    cache = {}
    found = {}
    for path in paths:
        target, _ = _lookup(path, cache)
        if target:
            found[path] = target
    return found


def _shaped(row):
    """True when the user shaped this project folder: pinned, hidden, renamed,
    ordered, listed or given extra data. Such a folder is never removed."""
    return bool(
        row["pinned"]
        or row["hidden"]
        or row["display_name"]
        or row["listed_at_ms"] is not None
        or row["recent_at_ms"] is not None
        or row["order_index"] != DEFAULT_ORDER
        or (row["extra_data_json"] or "{}") != "{}"
    )


def _groups(db):
    """Workspace project folders that stand at a directory which exists, by that
    directory: (st_dev, st_ino) -> the folders standing there."""
    groups = {}
    for row in db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS)
        + " FROM local_runtime_projects WHERE project_kind='workspace'"
    ).fetchall():
        key = directory_key(row["workspace_dir"])
        if key is not None:
            groups.setdefault(key, []).append(row)
    return groups


def _keep(members):
    """The folder a group standing at one directory is folded into: a folder the
    user shaped wins over the shortest path."""
    return sorted(
        members,
        key=lambda row: (
            0 if _shaped(row) else 1,
            len(row["workspace_dir"] or ""),
            row["workspace_dir"] or "",
            row["project_id"],
        ),
    )[0]


def standing_folders(db):
    """For every directory a workspace project folder stands at: the folder that
    stands for it — the one _folders() keeps when several stand there — and
    whether any folder at that directory was taken out of the sidebar. Reads
    only.

    The regroup step writes a session into this folder instead of creating a
    second folder at the same directory under another path, which the path
    repair would fold back at once."""
    return {
        key: {"kept": _keep(members), "hidden": any(row["hidden"] for row in members)}
        for key, members in _groups(db).items()
    }


def _folders(db):
    """Project folders that stand at one and the same directory: the folder to
    keep and the ones to fold into it. Only existing directories are compared,
    and a folder the user shaped wins over the shortest path."""
    folds = []
    for members in _groups(db).values():
        if len(members) < 2:
            continue
        kept = _keep(members)
        folds.append(
            {
                "kept": kept["project_id"],
                "workspace": kept["workspace_dir"],
                "dropped": [
                    {column: row[column] for column in PROJECT_COLUMNS}
                    for row in members
                    if row["project_id"] != kept["project_id"]
                ],
            }
        )
    return folds


def _empty_folders(db):
    """Workspace project folders that hold no session and were never shaped by
    the user: nothing would be lost by removing them."""
    return db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS)
        + " FROM local_runtime_projects WHERE project_kind='workspace' AND " + UNSHAPED
        + " AND NOT EXISTS (SELECT 1 FROM local_runtime_sessions"
        + "   WHERE project_id=local_runtime_projects.project_id)"
        + " ORDER BY project_id"
    ).fetchall()


def _stale_folders(db, after_repair=False, unrepaired=()):
    """Workspace folders the task list still shows although their directory is
    not on this machine: the ones to take out of the sidebar, and the ones left
    alone with the reason. Before the repair pass a folder that can still be
    moved to the directory it stands for is none of them, unless another folder
    already stands there and this one therefore stays where it is."""
    cache = {}
    clear = []
    keep = []
    for row in db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS) + ","
        " (SELECT COUNT(*) FROM local_runtime_sessions s"
        "   WHERE s.project_id=local_runtime_projects.project_id) AS held"
        " FROM local_runtime_projects"
        " WHERE project_kind='workspace' AND hidden=0"
        " ORDER BY project_id"
    ).fetchall():
        path = row["workspace_dir"]
        if not _dead(path):
            continue
        if not row["held"] and not _shaped(row):
            # An empty folder nobody shaped is removed, not hidden.
            continue
        target, ambiguous = _lookup(path, cache)
        if target and not after_repair and row["project_id"] not in unrepaired:
            continue
        entry = {
            "projectId": row["project_id"],
            "workspace": path,
            "hidden": row["hidden"],
            "extra": row["extra_data_json"],
            "updatedAtMs": row["updated_at_ms"],
            "ambiguous": ambiguous,
        }
        data = _extra_object(row["extra_data_json"])
        if _volume_absent(path):
            keep.append({**entry, "reason": "unmounted"})
        elif row["pinned"]:
            keep.append({**entry, "reason": "pinned"})
        elif data is None or _removal(data, 0) is None:
            keep.append({**entry, "reason": "extra-data"})
        else:
            clear.append(entry)
    return clear, keep


def _folders_to_remove(db, entries, projects):
    """The folders apply() would delete: never shaped by the user, and holding
    no session once the rows above are moved. Reads only.

    A session whose project directory changes ends up in the folder that stands
    at the new directory; a session that stays keeps the folder it is in now."""
    moved = {entry["sessionId"]: entry["projectWorkspace"] for entry in entries}
    kept_ids = set()
    targets = set()
    for session_id, project_id, path in db.execute(
        "SELECT session_id,project_id,project_workspace_dir FROM local_runtime_sessions"
    ):
        target = moved.get(session_id)
        if target is None or target == path:
            if project_id:
                kept_ids.add(project_id)
        elif target:
            targets.add(target)
    final_paths = {change["projectId"]: change["workspace"] for change in projects}
    remove = []
    for row in db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS) + " FROM local_runtime_projects"
        " WHERE project_kind='workspace' AND " + UNSHAPED + " ORDER BY project_id"
    ).fetchall():
        if row["project_id"] in kept_ids:
            continue
        if final_paths.get(row["project_id"], row["workspace_dir"]) in targets:
            continue
        remove.append({column: row[column] for column in PROJECT_COLUMNS})
    return remove


def scan(db):
    """Every row whose working directory no longer exists here but exists under
    exactly one mounted volume, and every row that stands at a directory under
    a path other than the one its folder uses. Reads only."""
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

    folds = _folders(db)
    canonical = {}
    for fold in folds:
        key = directory_key(fold["workspace"])
        if key is not None:
            canonical[key] = fold["workspace"]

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
        targets = []
        stuck = set()
        for value in fields:
            if _dead(value):
                target = resolve(value)
                if not target:
                    stuck.add(value)
            else:
                key = directory_key(value)
                target = ""
                if key is not None and canonical.get(key, value) != value:
                    target = canonical[key]
            targets.append(target)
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
    clear, keep = _stale_folders(
        db, unrepaired={change["projectId"] for change in conflicts}
    )
    return {
        "scanned": len(rows),
        "entries": entries,
        "projects": projects,
        "projectConflicts": conflicts,
        "folds": folds,
        "removable": _folders_to_remove(db, entries, projects),
        "clearable": clear,
        "keptFolders": keep,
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
        "folds": len(result["folds"]),
        "removable": len(result["removable"]),
        "removeExamples": [
            {
                "projectId": item["project_id"],
                "workspace": item["workspace_dir"],
            }
            for item in result["removable"][:EXAMPLES]
        ],
        "clearable": len(result["clearable"]),
        "clearExamples": [
            {
                "projectId": item["projectId"],
                "workspace": item["workspace"],
                "ambiguous": item["ambiguous"],
            }
            for item in result["clearable"][:EXAMPLES]
        ],
        "keptFolders": result["keptFolders"],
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
        "foldExamples": [
            {
                "kept": fold["kept"],
                "workspace": fold["workspace"],
                "dropped": [row["project_id"] for row in fold["dropped"]],
            }
            for fold in result["folds"][:EXAMPLES]
        ],
    }


def readback(db):
    """Sessions and project folders that still point at a directory which does
    not exist on this machine, and project folders that hold no session."""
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
    dead_visible = sum(
        1
        for row in db.execute(
            "SELECT workspace_dir FROM local_runtime_projects"
            " WHERE project_kind='workspace' AND hidden=0"
        )
        if _dead(row["workspace_dir"])
    )
    return {
        "deadSessions": dead_sessions,
        "deadProjects": dead_projects,
        "deadVisibleFolders": dead_visible,
        "emptyProjects": len(_empty_folders(db)),
    }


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
    removed = []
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
        # Only now, with every session in its place, does a folder that holds
        # none and was never shaped by the user go away.
        for row in _empty_folders(db):
            cursor = db.execute(PROJECT_DELETE, (row["project_id"],))
            if cursor.rowcount:
                removed.append({column: row[column] for column in PROJECT_COLUMNS})
        # What the task list still shows although its directory is gone goes
        # out of the sidebar the way the app itself takes a folder out.
        now = int(time.time() * 1000)
        clear, kept = _stale_folders(db, after_repair=True)
        hidden = []
        for item in clear:
            marked = _removal(_extra_object(item["extra"]), now)
            if marked is None:
                continue
            cursor = db.execute(
                PROJECT_HIDE, (now, marked, item["projectId"], item["workspace"])
            )
            if cursor.rowcount:
                hidden.append({**item, "marked": marked, "atMs": now})
        db.commit()
    except Exception:
        db.rollback()
        raise
    report = summarize(result)
    report["applied"] = {
        "sessions": sessions,
        "projects": projects,
        "removedProjects": len(removed),
        "hiddenProjects": len(hidden),
        "hiddenAmbiguous": sum(1 for item in hidden if item["ambiguous"]),
    }
    report["keptFolders"] = kept
    report["journal"] = {
        "entries": result["entries"],
        "projects": result["projects"],
        "removedProjects": removed,
        "hiddenProjects": hidden,
        "unresolved": result["unresolved"],
    }
    report["after"] = readback(db)
    return report


def restore(db, journal):
    """Put the rows back; a row that no longer holds the directory this run
    wrote is left alone so a later change by the app is never overwritten."""
    entries = journal.get("entries") if isinstance(journal, dict) else None
    projects = journal.get("projects") if isinstance(journal, dict) else None
    removed = journal.get("removedProjects") if isinstance(journal, dict) else None
    hidden = journal.get("hiddenProjects") if isinstance(journal, dict) else None
    if hidden is None:
        hidden = []
    if (
        not isinstance(entries, list)
        or not isinstance(projects, list)
        or not isinstance(removed, list)
        or not isinstance(hidden, list)
    ):
        raise ValueError("回滚记录缺少 entries、projects 或 removedProjects")
    restored = 0
    projects_restored = 0
    folders_restored = 0
    folders_shown = 0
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
        # A removed folder has to exist again before a session can point at it.
        for row in removed:
            if not isinstance(row, dict):
                continue
            if db.execute(
                "SELECT 1 FROM local_runtime_projects WHERE project_id=?",
                (row.get("project_id"),),
            ).fetchone():
                continue
            db.execute(
                PROJECT_INSERT, [row.get(column) for column in PROJECT_COLUMNS]
            )
            folders_restored += 1
        # A folder this run took out of the sidebar goes back in, as long as
        # nothing has changed it since.
        for item in hidden:
            if not isinstance(item, dict):
                continue
            cursor = db.execute(
                PROJECT_SHOW,
                (
                    item.get("hidden", 0),
                    item.get("updatedAtMs"),
                    item.get("extra"),
                    item.get("projectId"),
                    item.get("workspace"),
                    item.get("marked"),
                ),
            )
            folders_shown += cursor.rowcount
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
            | {
                row.get("project_id")
                for row in removed
                if isinstance(row, dict)
            }
            | {
                item.get("projectId")
                for item in hidden
                if isinstance(item, dict)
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
        "foldersRestored": folders_restored,
        "foldersShown": folders_shown,
        "after": readback(db),
    }
