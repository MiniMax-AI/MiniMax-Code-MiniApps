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

Only what this plugin can prove is its own is ever touched. A session row is
rewritten only when its own provenance marker proves this plugin imported it
(deepseek_core.owns_session); a project folder is re-pathed, removed or taken
out of the sidebar only when this plugin's own import journals prove it created
that folder (deepseek_undo.created_projects). Everything else is reported in
notOwned, in skippedFolds with the reason "not-owned" or in keptFolders with
the reason "not-owned", and left exactly as it is.

  preview(db, target)   read-only: what would change, the folders apply()
                         would delete included
  apply(db, target)     one transaction guarded by the values read, then a read-back
  restore(db, journal)  put the rows back exactly as the journal recorded them
"""

import json
import os
import time

import cursor_regroup as regroup
import cursor_source as cs
import deepseek_core as m
import deepseek_undo as undo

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
    " AND typeof(record_json)='text' AND json_valid(record_json)"
    " AND CASE WHEN json_valid(record_json)"
    " THEN json_type(record_json) END='object'"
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
PROJECT_CREATE = (
    "INSERT INTO local_runtime_projects (project_kind, workspace_dir,"
    " created_at_ms, updated_at_ms) VALUES ('workspace', ?, ?, ?)"
)
PROJECT_HIDE = (
    "UPDATE local_runtime_projects SET hidden=1, updated_at_ms=?, extra_data_json=?"
    " WHERE project_id=? AND hidden=0 AND workspace_dir IS ?"
)
PROJECT_SHOW = (
    "UPDATE local_runtime_projects SET hidden=?, updated_at_ms=?, extra_data_json=?"
    " WHERE project_id=? AND hidden=1 AND workspace_dir IS ? AND extra_data_json IS ?"
)


def _lookup(path, cache):
    """(directory, ambiguous) for a path that no longer exists: the same path
    under a mounted volume when exactly one volume holds it, and whether more
    than one volume does. ("", False) when the path still exists or when no
    volume holds it. os.path.isdir() only: no file is opened."""
    if not cs.is_absolute_path(path) or os.path.exists(path):
        return "", False
    if path not in cache:
        # Shared volume candidates are already de-duplicated by directory
        # identity; relocate keeps only existing directories here.
        found = [
            candidate
            for candidate in cs.volume_candidates(path)
            if os.path.isdir(candidate)
        ]
        cache[path] = (found[0] if len(found) == 1 else "", len(found) > 1)
    return cache[path]


def _volume_absent(path):
    """True when the volume the path names is not mounted now: the directory
    may well come back, so nothing about it is decided."""
    if not isinstance(path, str) or not path:
        return False
    if os.name == "nt":
        drive, _ = os.path.splitdrive(path)
        if drive.startswith("\\\\"):
            parts = path.replace("/", "\\").split("\\")
            if len(parts) >= 4 and parts[2] and parts[3]:
                root = "\\\\" + parts[2] + "\\" + parts[3]
                return not os.path.isdir(root)
            return False
        if len(drive) == 2 and drive[1] == ":":
            return not os.path.isdir(drive + "\\")
        return False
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


def _owns_project(row, own):
    """True when this plugin's own records prove it created this folder and the
    state they recorded still matches the row: the import journal recorded that
    the folder did not exist before the import wrote it and its after-image still
    matches, or this plugin itself later re-pathed or hid the folder and recorded
    the state it wrote. A folder this plugin cannot prove it created is never
    re-pathed, removed or hidden, and a folder the user or the app changed since
    matches neither proof."""
    proofs = own.get(row["project_id"])
    if not proofs:
        return False
    if isinstance(proofs, dict):
        proofs = [proofs]
    return any(
        proof["workspace"] == row["workspace_dir"]
        and proof["hidden"] == row["hidden"]
        and proof["extra"] == row["extra_data_json"]
        for proof in proofs
    )


def _groups(db):
    """Workspace project folders that stand at a directory which exists, by that
    directory: (st_dev, st_ino) -> the folders standing there."""
    groups = {}
    for row in db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS)
        + " FROM local_runtime_projects WHERE project_kind='workspace'"
    ).fetchall():
        key = cs.directory_key(row["workspace_dir"])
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


def _project_rows(db):
    """Every project folder row, by project id."""
    return {
        row["project_id"]: row
        for row in db.execute(
            "SELECT " + ",".join(PROJECT_COLUMNS) + " FROM local_runtime_projects"
        )
    }


def _fold_sessions(db, key, workspace):
    """Session rows whose workspace spelling a fold at this directory would
    rewrite to the kept folder."""
    moved = []
    for row in db.execute(
        "SELECT session_id,project_id,workspace_dir,project_workspace_dir,"
        " visibility,archived,session_kind,"
        " CASE WHEN json_valid(record_json)"
        " THEN json_extract(record_json,'$.workspaceDir') END AS record_workspace"
        " FROM local_runtime_sessions"
    ):
        fields = (
            row["workspace_dir"],
            row["project_workspace_dir"],
            row["record_workspace"],
        )
        if any(
            isinstance(value, str)
            and value
            and value != workspace
            and cs.directory_key(value) == key
            for value in fields
        ):
            moved.append(row)
    return moved


def _skipped_fold(members, reason):
    paths = sorted(row["workspace_dir"] for row in members if row["workspace_dir"])
    return {
        "workspace": paths[0] if paths else "",
        "paths": paths,
        "projectIds": sorted(row["project_id"] for row in members),
        "reason": reason,
    }


def _folders(db, own, owners):
    """Project folders that stand at one and the same directory: the folder to
    keep and the ones to fold into it, plus the groups that cannot be folded
    safely and why. Only existing directories are compared, and a folder the
    user shaped wins over the shortest path among folders shown in the task
    list. A hidden folder is never the receiver, and a fold that would move
    a visible session into or out of a hidden folder is skipped so its
    ownership is kept; the sidebar-removal mark only tells the two hidden
    reasons apart. A group holding a folder or a session this plugin cannot
    prove is its own is skipped as "not-owned" and left exactly as it is."""
    folds = []
    skipped = []
    rows_by_id = _project_rows(db)
    for key, members in _groups(db).items():
        if len(members) < 2:
            continue
        if any(not _owns_project(row, own) for row in members):
            skipped.append(_skipped_fold(members, "not-owned"))
            continue
        candidates = [row for row in members if regroup.project_visible(row)]
        if not candidates:
            reasons = [regroup.project_block_reason(row) for row in members]
            reason = (
                "sidebar-removal-project"
                if "sidebar-removal" in reasons
                else "hidden-project"
            )
            skipped.append(_skipped_fold(members, reason))
            continue
        kept = _keep(candidates)
        unsafe = ""
        for session in _fold_sessions(db, key, kept["workspace_dir"]):
            if session["session_id"] not in owners:
                unsafe = "not-owned"
                break
            if not regroup.session_visible(session):
                continue
            old = rows_by_id.get(session["project_id"])
            if old is not None and not regroup.project_visible(old):
                unsafe = regroup.project_block_reason(old) + "-member"
                break
        if unsafe:
            skipped.append(_skipped_fold(members, unsafe))
            continue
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
    return folds, skipped


def _empty_folders(db, own=None):
    """Workspace project folders that hold no session and were never shaped by
    the user: nothing would be lost by removing them. With own given, only the
    folders this plugin's own import journals prove it created."""
    rows = db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS)
        + " FROM local_runtime_projects WHERE project_kind='workspace' AND " + UNSHAPED
        + " AND NOT EXISTS (SELECT 1 FROM local_runtime_sessions"
        + "   WHERE project_id=local_runtime_projects.project_id)"
        + " ORDER BY project_id"
    ).fetchall()
    if own is None:
        return rows
    return [row for row in rows if _owns_project(row, own)]


def _project_members(db):
    """project id -> session ids of every member the project holds now."""
    members = {}
    for row in db.execute(
        "SELECT project_id,session_id FROM local_runtime_sessions"
        " WHERE project_id IS NOT NULL ORDER BY session_id"
    ):
        members.setdefault(row["project_id"], []).append(row["session_id"])
    return members


def _mixed_projects(db, owners):
    """Project ids holding at least one session this plugin did not import:
    such a folder is never re-pathed or hidden as a whole."""
    return {
        project_id
        for project_id, session_ids in _project_members(db).items()
        if any(session_id not in owners for session_id in session_ids)
    }


def _owners_now(db, target):
    """Provenance check of every session currently in the database."""
    rows = db.execute(
        "SELECT session_id,history_relative_dir FROM local_runtime_sessions"
    ).fetchall()
    return m.session_owners(target, rows)


def _stale_folders(db, own, after_repair=False, unrepaired=(), owners=None):
    """Workspace folders the task list still shows although their directory is
    not on this machine: the ones to take out of the sidebar, and the ones left
    alone with the reason. Before the repair pass a folder that can still be
    moved to the directory it stands for is none of them, unless another folder
    already stands there and this one therefore stays where it is. A folder this
    plugin's own journals cannot prove it created is never taken out of the
    sidebar: it is kept with the reason "not-owned". A folder that now holds a
    native or another plugin's session is kept with "not-owned-members"."""
    cache = {}
    clear = []
    keep = []
    mixed = _mixed_projects(db, owners) if owners is not None else set()
    for row in db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS) + ","
        " (SELECT COUNT(*) FROM local_runtime_sessions s"
        "   WHERE s.project_id=local_runtime_projects.project_id) AS held"
        " FROM local_runtime_projects"
        " WHERE project_kind='workspace' AND hidden=0"
        " ORDER BY project_id"
    ).fetchall():
        path = row["workspace_dir"]
        if not (cs.is_absolute_path(path) and not os.path.exists(path)):
            continue
        if not row["held"] and not _shaped(row):
            # An empty folder nobody shaped is removed, not hidden.
            continue
        target, ambiguous = _lookup(path, cache)
        entry = {
            "projectId": row["project_id"],
            "workspace": path,
            "hidden": row["hidden"],
            "extra": row["extra_data_json"],
            "updatedAtMs": row["updated_at_ms"],
            "ambiguous": ambiguous,
        }
        if not _owns_project(row, own):
            # Not proven to be ours: the app's or another tool's folder stays
            # exactly as it is, whether or not its directory can be resolved.
            keep.append({**entry, "reason": "not-owned"})
            continue
        if row["project_id"] in mixed:
            # Later joined non-plugin sessions: never hide the shared folder as
            # a whole; this plugin's own sessions are handled on their own.
            keep.append({**entry, "reason": "not-owned-members"})
            continue
        if target and not after_repair and row["project_id"] not in unrepaired:
            continue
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


def _folders_to_remove(db, entries, projects, own):
    """The folders apply() would delete: never shaped by the user, proven created
    by this plugin, and holding no session once the rows above are moved. Reads only.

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
        if not _owns_project(row, own):
            continue
        remove.append({column: row[column] for column in PROJECT_COLUMNS})
    return remove


def scan(db, target):
    """Every row this plugin owns whose working directory no longer exists here
    but exists under exactly one mounted volume, and every row that stands at a
    directory under a path other than the one its folder uses. Reads only.

    A session is this plugin's only when its own provenance marker proves it; a
    project folder only when this plugin's own import journals prove it created
    that folder. Rows that are not proven are counted in notOwned and left
    exactly as they are."""
    cache = {}
    paths = {}
    unresolved = {}
    # The loops below use `target` for a resolved path; the data directory this
    # plugin's own records are read from is kept under another name.
    data_dir = target
    own = undo.owned_projects(data_dir, db)
    not_owned = {"sessions": 0, "projects": 0, "folders": 0}

    def resolve(path):
        target, _ = _lookup(path, cache)
        if target:
            paths[path] = target
        return target

    rows = db.execute(
        "SELECT session_id,project_id,workspace_dir,project_workspace_dir,"
        " visibility,archived,session_kind,history_relative_dir,"
        " CASE WHEN json_valid(record_json)"
        " THEN json_extract(record_json,'$.workspaceDir') END AS record_workspace"
        " FROM local_runtime_sessions ORDER BY session_id"
    ).fetchall()
    owners = m.session_owners(data_dir, rows)
    mixed = _mixed_projects(db, owners)
    blocked_projects = {}
    project_rows = db.execute(
        "SELECT " + ",".join(PROJECT_COLUMNS) + " FROM local_runtime_projects"
        " ORDER BY project_id"
    ).fetchall()
    projects_by_id = {row["project_id"]: row for row in project_rows}
    projects_by_workspace = {
        row["workspace_dir"]: row
        for row in project_rows
        if row["project_kind"] == "workspace"
    }
    taken = {row["workspace_dir"] for row in project_rows}
    projects = []
    conflicts = []
    for row in project_rows:
        old = row["workspace_dir"]
        if not _owns_project(row, own):
            # Not proven to be ours: the app's or another tool's folder is left
            # exactly as it is; only counted when this run would have moved it.
            if resolve(old):
                not_owned["projects"] += 1
            continue
        target = resolve(old)
        if not target:
            if cs.is_absolute_path(old) and not os.path.exists(old):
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
        if row["project_id"] in mixed:
            # 非本插件会话也在该项目里：不改写共享项目的路径，本插件的会话
            # 也不单独搬走，免得归属与目录不一致。
            conflicts.append({**change, "reason": "not-owned-members"})
            blocked_projects[row["project_id"]] = "not-owned-members"
            continue
        if target in taken:
            # Another project folder already stands at that directory.
            conflicts.append(change)
            continue
        taken.add(target)
        projects.append(change)

    folds, skipped_folds = _folders(db, own, owners)
    canonical = {}
    for fold in folds:
        key = cs.directory_key(fold["workspace"])
        if key is not None:
            canonical[key] = fold["workspace"]

    # A project folder whose path this run rewrites is already the folder a
    # session moved to that path belongs to, with the visibility it carries.
    for change in projects:
        row = projects_by_id.get(change["projectId"])
        if row is None:
            continue
        if projects_by_workspace.get(change["oldWorkspace"]) is row:
            projects_by_workspace.pop(change["oldWorkspace"], None)
        projects_by_workspace[change["workspace"]] = row

    entries = []
    session_conflicts = []
    for row in rows:
        fields = [
            row["workspace_dir"],
            row["project_workspace_dir"],
            row["record_workspace"],
        ]
        targets = []
        stuck = set()
        for value in fields:
            if cs.is_absolute_path(value) and not os.path.exists(value):
                target = resolve(value)
                if not target:
                    stuck.add(value)
            else:
                key = cs.directory_key(value)
                target = ""
                if key is not None and canonical.get(key, value) != value:
                    target = canonical[key]
            targets.append(target)
        if row["session_id"] not in owners:
            # Not proven to be ours: another migration tool's session or a native
            # one is left exactly as it is; only counted when this run would
            # have rewritten it.
            if any(targets):
                not_owned["sessions"] += 1
            continue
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
        blocked = blocked_projects.get(row["project_id"])
        if blocked:
            session_conflicts.append(
                {
                    "sessionId": row["session_id"],
                    "projectId": row["project_id"],
                    "workspace": targets[0] or fields[0],
                    "projectWorkspace": targets[1] or fields[1],
                    "oldProjectWorkspace": fields[1],
                    "reason": blocked,
                }
            )
            continue
        has_record = isinstance(fields[2], str)
        old_row = projects_by_id.get(row["project_id"])
        if targets[1]:
            target_row = projects_by_workspace.get(targets[1] or fields[1])
        else:
            target_row = old_row
        reason = regroup.visibility_change_reason(
            row,
            regroup.project_block_reason(old_row) if old_row is not None else "",
            regroup.project_block_reason(target_row) if target_row is not None else "",
        )
        if reason:
            # Moving this visible session would hide it (or bring back one the
            # user hid): keep its ownership and report the conflict.
            session_conflicts.append(
                {
                    "sessionId": row["session_id"],
                    "projectId": row["project_id"],
                    "workspace": targets[0] or fields[0],
                    "projectWorkspace": targets[1] or fields[1],
                    "oldProjectWorkspace": fields[1],
                    "reason": reason,
                }
            )
            continue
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
        db,
        own,
        unrepaired={change["projectId"] for change in conflicts},
        owners=owners,
    )
    empty = _empty_folders(db)
    not_owned["folders"] = sum(
        1 for row in empty if not _owns_project(row, own)
    ) + sum(1 for item in keep if item["reason"] == "not-owned")
    return {
        "scanned": len(rows),
        "entries": entries,
        "projects": projects,
        "projectConflicts": conflicts,
        "sessionConflicts": session_conflicts,
        "folds": folds,
        "skippedFolds": skipped_folds,
        "notOwned": not_owned,
        "removable": _folders_to_remove(db, entries, projects, own),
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
        "sessionConflicts": len(result.get("sessionConflicts", [])),
        "folds": len(result["folds"]),
        "skippedFolds": len(result.get("skippedFolds", [])),
        "notOwned": result["notOwned"],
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
        "skippedFoldExamples": result.get("skippedFolds", [])[:EXAMPLES],
        "sessionConflictExamples": result.get("sessionConflicts", [])[:EXAMPLES],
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
            cs.is_absolute_path(value) and not os.path.exists(value)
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
        if cs.is_absolute_path(row["workspace_dir"])
        and not os.path.exists(row["workspace_dir"])
    )
    dead_visible = sum(
        1
        for row in db.execute(
            "SELECT workspace_dir FROM local_runtime_projects"
            " WHERE project_kind='workspace' AND hidden=0"
        )
        if cs.is_absolute_path(row["workspace_dir"])
        and not os.path.exists(row["workspace_dir"])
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


def _ensure_workspace_project(db, workspace, at_ms):
    """project_id of the workspace project standing at a directory, creating a
    default row when none stands there. None for an empty path."""
    if not isinstance(workspace, str) or not workspace:
        return None
    row = db.execute(
        "SELECT project_id FROM local_runtime_projects"
        " WHERE project_kind='workspace' AND workspace_dir=?",
        (workspace,),
    ).fetchone()
    if row is not None:
        return row["project_id"]
    cursor = db.execute(PROJECT_CREATE, (workspace, at_ms, at_ms))
    return cursor.lastrowid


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


def _remember(db, project_id, out):
    """事务内读回本插件刚改写的项目行，记进待写维护凭据。"""
    row = db.execute(
        "SELECT workspace_dir,hidden,extra_data_json FROM local_runtime_projects"
        " WHERE project_id=?",
        (project_id,),
    ).fetchone()
    if row is not None:
        out[project_id] = {
            "workspace": row["workspace_dir"],
            "hidden": row["hidden"],
            "extra": row["extra_data_json"],
        }


def _recheck_visibility(db, entry):
    """事务内重新读取来源与目标项目的可见性，返回跳过原因，没有冲突时为空串。

    scan() 在事务外读完会话与两个项目的可见性；另一个连接可以在扫描之后把来源
    或目标项目隐藏起来。这里在写锁内按当前行再判一次：冲突的条目保持原样并被
    报告，绝不把一条可见会话写进会被隐藏的项目里。"""
    row = db.execute(
        "SELECT visibility,archived,session_kind FROM local_runtime_sessions"
        " WHERE session_id=?",
        (entry["sessionId"],),
    ).fetchone()
    if row is None:
        return ""
    old = db.execute(
        "SELECT hidden,extra_data_json FROM local_runtime_projects WHERE project_id=?",
        (entry["projectId"],),
    ).fetchone()
    if entry["projectWorkspace"] != entry["oldProjectWorkspace"]:
        target = db.execute(
            "SELECT hidden,extra_data_json FROM local_runtime_projects"
            " WHERE project_kind='workspace' AND workspace_dir=?",
            (entry["projectWorkspace"],),
        ).fetchone()
    else:
        target = old
    return regroup.visibility_change_reason(
        row,
        regroup.project_block_reason(old) if old is not None else "",
        regroup.project_block_reason(target) if target is not None else "",
    )


def preview(db, target):
    return summarize(scan(db, target))


def apply(db, target):
    """Rewrite only what scan() found, and only while the row still holds the
    value that was read: a row the app moved in the meantime is left alone."""
    result = scan(db, target)
    ids = [entry["sessionId"] for entry in result["entries"]]
    sessions = 0
    projects = 0
    removed = []
    hidden = []
    kept = []
    conflicts = []
    maintained = {}
    own = {}
    before = {}
    after = {}
    written = set()
    dropped = set()
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        # 写锁已经拿到：归属凭据与写前状态在锁内读，写后状态在提交前读，两者
        # 之间只有本次维护自己的写入；并发续聊不会被吸收进撤销基线。
        own = undo.owned_projects(target, db)
        # 写锁内先记下已有的项目行：会话改写 project_workspace_dir 之后，数据库触发
        # 器会在目标目录上新建项目行，那些行同样是本次维护写出来的。
        known_project_ids = {
            row[0]
            for row in db.execute("SELECT project_id FROM local_runtime_projects")
        }
        before = undo.states(db, target, ids)
        # 本次操作之前的项目维护凭据：回滚时据此恢复成操作前的样子。
        previous_maintained = undo.maintained_projects(target)
        # 成员来源也在写锁内按当前行重读：扫描之后加入的非本插件会话同样
        # 让共享项目保持原样。
        owners_now = _owners_now(db, target)
        mixed_now = _mixed_projects(db, owners_now)
        project_conflicts = list(result.get("projectConflicts") or [])
        blocked_projects = {}
        written_projects = []
        # The sessions each folder this run re-paths held when the run started.
        # restore() uses them to tell a session that joined the folder later
        # apart from one this run could not move and left behind.
        project_sessions = {}
        # Project folders first: a session moved to the new directory then keeps
        # the project it already belongs to.
        for change in result["projects"]:
            project_id = change["projectId"]
            current = db.execute(
                "SELECT " + ",".join(PROJECT_COLUMNS)
                + " FROM local_runtime_projects WHERE project_id=?",
                (project_id,),
            ).fetchone()
            reason = ""
            if (
                current is None
                or current["project_kind"] != "workspace"
                or current["workspace_dir"] != change["oldWorkspace"]
                or not _owns_project(current, own)
            ):
                # 扫描之后项目被隐藏、改了额外数据或换了路径：本次不改写它，
                # 也不留下新的维护凭据。
                reason = "not-owned"
            elif project_id in mixed_now:
                # 共享项目里还有原生或其他插件的会话：整个项目留在旧目录。
                reason = "not-owned-members"
            elif db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?"
                " AND project_id IS NOT ?",
                (change["workspace"], project_id),
            ).fetchone() is not None:
                # 扫描之后另一个连接在目标目录上建了项目：改写会撞上工作区唯一
                # 索引。本次整条跳过并报告冲突，成员会话也留在原处，归属与目录
                # 保持一致，也不留下新的维护凭据。
                reason = "workspace-occupied"
            if not reason:
                member_ids = sorted(
                    row[0]
                    for row in db.execute(
                        "SELECT session_id FROM local_runtime_sessions"
                        " WHERE project_id=?",
                        (project_id,),
                    )
                )
                cursor = db.execute(
                    PROJECT_UPDATE,
                    (change["workspace"], project_id, change["oldWorkspace"]),
                )
                if cursor.rowcount:
                    projects += cursor.rowcount
                    written_projects.append(change)
                    project_sessions[str(project_id)] = member_ids
                    # 本插件改写了项目路径：记下写入后的当前状态，作为后续修复
                    # 可验证的归属凭据（导入撤销日志里的原始快照保持不变）。
                    _remember(db, project_id, maintained)
                    continue
                reason = "not-owned"
            blocked_projects[project_id] = reason
            project_conflicts.append({**change, "reason": reason})
        result["projectConflicts"] = project_conflicts
        for entry in result["entries"]:
            blocked = blocked_projects.get(entry["projectId"])
            if blocked:
                # 项目没有改写：成员会话也留在原处，保持归属与目录一致。
                conflicts.append(
                    {
                        "sessionId": entry["sessionId"],
                        "projectId": entry["projectId"],
                        "workspace": entry["workspace"],
                        "projectWorkspace": entry["projectWorkspace"],
                        "oldProjectWorkspace": entry["oldProjectWorkspace"],
                        "reason": blocked,
                    }
                )
                continue
            reason = _recheck_visibility(db, entry)
            if reason:
                # 扫描之后来源或目标项目被隐藏：保持原样并报告。
                conflicts.append(
                    {
                        "sessionId": entry["sessionId"],
                        "projectId": entry["projectId"],
                        "workspace": entry["workspace"],
                        "projectWorkspace": entry["projectWorkspace"],
                        "oldProjectWorkspace": entry["oldProjectWorkspace"],
                        "reason": reason,
                    }
                )
                continue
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
            if cursor.rowcount:
                # 只有真正写进去的会话才算这次维护的结果。
                written.add(entry["sessionId"])
                # The app does not maintain the search index from a trigger.
                m.refresh_search_document(db, entry["sessionId"])
        # 触发器新建的项目行同样留下归属凭据：否则还原之后会留下一个永远认不出、
        # 也删不掉的空项目。
        for project_id in sorted(
            {
                row[0]
                for row in db.execute("SELECT project_id FROM local_runtime_projects")
            }
            - known_project_ids
        ):
            _remember(db, project_id, maintained)
        _reaggregate(
            db,
            {entry["projectId"] for entry in result["entries"]}
            | {change["projectId"] for change in written_projects}
            | regroup._project_ids(db, [entry["sessionId"] for entry in result["entries"]]),
        )
        # Only now, with every session in its place, does a folder that holds
        # none and was never shaped by the user go away.
        for row in _empty_folders(db, own):
            cursor = db.execute(PROJECT_DELETE, (row["project_id"],))
            if cursor.rowcount:
                removed.append({column: row[column] for column in PROJECT_COLUMNS})
                dropped.add(row["project_id"])
                maintained.pop(row["project_id"], None)
        # What the task list still shows although its directory is gone goes
        # out of the sidebar the way the app itself takes a folder out.
        now = int(time.time() * 1000)
        clear, kept = _stale_folders(
            db, own, after_repair=True, owners=owners_now
        )
        for item in clear:
            marked = _removal(_extra_object(item["extra"]), now)
            if marked is None:
                continue
            cursor = db.execute(
                PROJECT_HIDE, (now, marked, item["projectId"], item["workspace"])
            )
            if cursor.rowcount:
                hidden.append({**item, "marked": marked, "atMs": now})
                # 本插件改写了项目可见状态：同样记下写入后的当前状态。
                _remember(db, item["projectId"], maintained)
        after = undo.states(db, target, ids)
        db.commit()
    except Exception:
        # 回滚本身失败（连接或磁盘已经坏了）时不能盖掉最初那个错误。
        try:
            db.rollback()
        except Exception:
            pass
        raise
    # apply 阶段新增的会话冲突同样进摘要：摘要、回滚记录与 visibilityConflicts
    # 三处口径一致，读取摘要的调用方不会以为“没有会话冲突”。
    result["sessionConflicts"] = list(result.get("sessionConflicts") or []) + conflicts
    report = summarize(result)
    report["applied"] = {
        "sessions": sessions,
        "projects": projects,
        "removedProjects": len(removed),
        "hiddenProjects": len(hidden),
        "hiddenAmbiguous": sum(1 for item in hidden if item["ambiguous"]),
    }
    report["keptFolders"] = kept
    credential_ids = (
        {change["projectId"] for change in written_projects}
        | {item["projectId"] for item in hidden}
        | {row["project_id"] for row in removed}
    )
    report["journal"] = {
        "entries": [
            entry
            for entry in result["entries"]
            if entry["sessionId"] in written
        ],
        "projects": written_projects,
        "removedProjects": removed,
        "hiddenProjects": hidden,
        "unresolved": result["unresolved"],
        "skippedFolds": result["skippedFolds"],
        "sessionConflicts": result["sessionConflicts"],
        "projectSessions": project_sessions,
        "projectCredentials": {
            str(project_id): previous_maintained.get(project_id)
            for project_id in sorted(credential_ids)
        },
    }
    report["visibilityConflicts"] = conflicts
    report["after"] = readback(db)
    report["undoJournals"] = undo.maintain(
        db, target, before, after, "relocate", written
    )
    report["maintainedProjects"] = undo.maintain_project(target, maintained)
    if dropped:
        # 这些项目行已经删除：它们在维护凭据里的条目一并撤销。
        report["forgottenProjects"] = undo.forget_maintained(target, dropped)
    return report


def restore(db, journal, target):
    """Put the rows back; a row that no longer holds the directory this run
    wrote is left alone so a later change by the app is never overwritten.

    target is this plugin's own data directory: the rollback is itself a
    maintenance run, so the import undo journals are brought up to date from
    the states read right before and right after it wrote.

    A project folder that now holds sessions the journal does not know about, or
    whose old directory is occupied by a project the app created later, is kept
    at its current path, and the journal's sessions go back to the old directory
    through a workspace project standing there instead. A removed folder whose
    directory was taken by a project the app created later is not rebuilt over
    that project: the app's row is kept and the skip is reported. A removed
    folder whose id now stands at a directory this journal does not know is left
    exactly as it is, and the credential a later run left for it is kept.
    """
    entries = journal.get("entries") if isinstance(journal, dict) else None
    projects = journal.get("projects") if isinstance(journal, dict) else None
    removed = journal.get("removedProjects") if isinstance(journal, dict) else None
    hidden = journal.get("hiddenProjects") if isinstance(journal, dict) else None
    if hidden is None:
        hidden = []
    project_credentials = (
        journal.get("projectCredentials") if isinstance(journal, dict) else None
    )
    if not isinstance(project_credentials, dict):
        project_credentials = None
    project_sessions = (
        journal.get("projectSessions") if isinstance(journal, dict) else None
    )
    if not isinstance(project_sessions, dict):
        project_sessions = {}
    if (
        not isinstance(entries, list)
        or not isinstance(projects, list)
        or not isinstance(removed, list)
        or not isinstance(hidden, list)
    ):
        raise ValueError("回滚记录缺少 entries、projects 或 removedProjects")
    # 项目编号与条目字段先核对：类型混杂会让后面的排序直接抛 TypeError，缺字段会
    # 抛 KeyError，不是对象的条目会被静默跳过，都不是一行 JSON 能报告的错误。
    for item in projects:
        if not isinstance(item, dict):
            raise ValueError("回滚记录里的项目条目无效，未改动数据库")
        project_id = item.get("projectId")
        if isinstance(project_id, bool) or not isinstance(project_id, int):
            raise ValueError("回滚记录里的项目编号不是整数，未改动数据库")
        if "workspace" not in item or "oldWorkspace" not in item:
            raise ValueError("回滚记录里的项目条目缺少目录字段，未改动数据库")
    for item in hidden:
        if not isinstance(item, dict):
            raise ValueError("回滚记录里的项目条目无效，未改动数据库")
        project_id = item.get("projectId")
        if isinstance(project_id, bool) or not isinstance(project_id, int):
            raise ValueError("回滚记录里的项目编号不是整数，未改动数据库")
    for row in removed:
        if not isinstance(row, dict):
            raise ValueError("回滚记录里的项目条目无效，未改动数据库")
        project_id = row.get("project_id")
        if isinstance(project_id, bool) or not isinstance(project_id, int):
            raise ValueError("回滚记录里的项目编号不是整数，未改动数据库")
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("回滚记录里的会话条目无效，未改动数据库")
        if not isinstance(entry.get("sessionId"), str) or not entry["sessionId"]:
            raise ValueError("回滚记录里的会话条目缺少 sessionId，未改动数据库")
        for key in (
            "workspace",
            "oldWorkspace",
            "projectWorkspace",
            "oldProjectWorkspace",
            "recordWorkspace",
            "oldRecordWorkspace",
        ):
            if key not in entry:
                raise ValueError(
                    "回滚记录里的会话条目缺少字段 " + key + "，未改动数据库"
                )
    restored = 0
    projects_restored = 0
    folders_restored = 0
    folders_shown = 0
    relinked = 0
    retained = []
    retained_ids = set()
    skipped_removed = []
    ensured_ids = set()
    relinked_from = set()
    restore_proofs = {}
    created_proofs = {}
    rewritten_proofs = {}
    forget_credentials = set()
    written = set()
    rolled_back = set()
    skipped_ids = set()
    # 同 id 的项目行还在、但目录不在这份记录认识的范围内：这一行现在的状态是后来
    # 别的操作（正常重定位、还原另一份记录）写出来的，这份记录既没写过它，也不该
    # 动它现在的归属凭据。
    untouched_ids = set()
    entry_ids = {
        entry.get("sessionId")
        for entry in entries
        if isinstance(entry, dict) and entry.get("sessionId")
    }
    ids = sorted(entry_ids)
    before = {}
    after = {}
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        # 回滚同样是本插件自己的维护：写前写后状态都在锁内采集，提交后按保守
        # 校验刷新导入撤销基线，让回滚之后仍能非强制撤销那次导入。
        before = undo.states(db, target, ids)
        # 回滚开始时已经存在的项目行。之后出现在还原目录上的行是本次回滚自己
        # 写入带来的（会话写回时数据库触发器建的项目，或 _ensure_workspace_project
        # 建的行），这些行同样要留下维护凭据，否则永远被判 not-owned。
        known_project_ids = {
            row[0]
            for row in db.execute("SELECT project_id FROM local_runtime_projects")
        }
        # 同一份记录里被改路径的项目会被改回这些旧目录：重复还原时据此认出
        # 自己还原出来的行。
        restored_dirs = {}
        for change in projects:
            if isinstance(change, dict) and isinstance(change.get("projectId"), int):
                restored_dirs.setdefault(change["projectId"], set()).add(
                    change.get("oldWorkspace")
                )
        # Rebuild removed folder rows first: a folder that was both re-pathed
        # and deleted is rebuilt carrying the path apply() wrote, so the guarded
        # directory rollback below can match it and put the original back.
        for row in removed:
            if not isinstance(row, dict):
                continue
            project_id = row.get("project_id")
            existing = db.execute(
                "SELECT project_kind,workspace_dir,hidden,extra_data_json"
                " FROM local_runtime_projects WHERE project_id=?",
                (project_id,),
            ).fetchone()
            if existing is not None:
                expected = {row.get("workspace_dir")}
                expected |= restored_dirs.get(project_id, set())
                # 可见状态也要和被删时的快照一致，才算这份记录还原出来的行：不一样
                # 说明它后来被别的操作改过（重定位回来之后又被移出任务列表等），即使
                # 目录恰好回到这份记录认识的那个，也按别的操作留下的状态处理。
                same_state = all(
                    row.get(column) is None or existing[column] == row.get(column)
                    for column in ("hidden", "extra_data_json")
                )
                if (
                    existing["project_kind"] == "workspace"
                    and existing["workspace_dir"] in expected
                    and same_state
                ):
                    # 同一份回滚记录重复还原：这一行已经是这份记录还原出来的样子
                    # （停在被删之前的目录，或已被改回旧目录）。不再重建也不算冲突，
                    # 按已还原处理，凭据与第一次还原保持一致。
                    if isinstance(project_id, int):
                        rolled_back.add(project_id)
                    continue
                skipped_removed.append(
                    {
                        "projectId": project_id,
                        "workspace": row.get("workspace_dir"),
                        "currentWorkspace": existing["workspace_dir"],
                        "reason": "project-id-occupied",
                    }
                )
                if isinstance(project_id, int):
                    skipped_ids.add(project_id)
                    # 这一行停在别的目录上：它现在的凭据属于后来那次操作，原样保留。
                    untouched_ids.add(project_id)
                continue
            if row.get("project_kind") == "workspace" and db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?",
                (row.get("workspace_dir"),),
            ).fetchone():
                # The app created a project at this directory after the folder
                # was removed: keep the app's data instead of failing on the
                # unique workspace index.
                skipped_removed.append(
                    {
                        "projectId": project_id,
                        "workspace": row.get("workspace_dir"),
                        "reason": "workspace-occupied",
                    }
                )
                if isinstance(project_id, int):
                    skipped_ids.add(project_id)
                continue
            db.execute(
                PROJECT_INSERT, [row.get(column) for column in PROJECT_COLUMNS]
            )
            folders_restored += 1
            if isinstance(project_id, int):
                rolled_back.add(project_id)
        for change in projects:
            if not isinstance(change, dict):
                continue
            project_id = change.get("projectId")
            if project_id in untouched_ids:
                # 同一个项目在 removedProjects 里已经被判为「这一行现在的状态不是这份
                # 记录写出来的」：项目行与凭据都原样不动，也不把它改回旧路径。
                continue
            held = db.execute(
                "SELECT session_id,project_workspace_dir FROM local_runtime_sessions"
                " WHERE project_id=?",
                (project_id,),
            ).fetchall()
            known = project_sessions.get(str(project_id))
            if isinstance(known, list):
                # The folder held these sessions when this run started: whatever
                # is in it now that is neither one of them nor a session this run
                # moved joined the folder afterwards.
                earlier = {item for item in known if isinstance(item, str)}
                later = any(
                    row[0] not in entry_ids and row[0] not in earlier for row in held
                )
            else:
                # A journal written before the snapshot existed: a session that
                # still points at the old directory was left behind by this run,
                # one that points at the directory this run wrote joined later.
                later = any(
                    row[0] not in entry_ids
                    and row[1] == change.get("workspace")
                    for row in held
                )
            if later:
                # A session created after apply() lives in this folder now:
                # leave the folder where it is so that session keeps its place.
                retained.append(
                    {
                        "projectId": project_id,
                        "workspace": change.get("workspace"),
                        "oldWorkspace": change.get("oldWorkspace"),
                        "reason": "later-sessions",
                    }
                )
                if project_id is not None:
                    retained_ids.add(project_id)
                continue
            occupied = db.execute(
                "SELECT project_id FROM local_runtime_projects"
                " WHERE project_kind='workspace' AND workspace_dir=?"
                " AND project_id IS NOT ?",
                (change.get("oldWorkspace"), project_id),
            ).fetchone()
            if occupied is not None:
                # The app created a project at the old directory after apply():
                # keep its data and leave this folder where it is. The journal's
                # sessions go back to the old directory and are linked to the
                # project standing there by _ensure_workspace_project().
                retained.append(
                    {
                        "projectId": project_id,
                        "workspace": change.get("workspace"),
                        "oldWorkspace": change.get("oldWorkspace"),
                        "reason": "workspace-occupied",
                    }
                )
                if project_id is not None:
                    retained_ids.add(project_id)
                continue
            cursor = db.execute(
                PROJECT_UPDATE,
                (change["oldWorkspace"], project_id, change["workspace"]),
            )
            projects_restored += cursor.rowcount
            if cursor.rowcount:
                # 这个项目确实被回滚了：它的维护凭据随之撤销。
                rolled_back.add(project_id)
        # A folder this run took out of the sidebar goes back in, as long as
        # nothing has changed it since.
        for item in hidden:
            if not isinstance(item, dict):
                continue
            if item.get("projectId") in untouched_ids:
                # 同上：这一行现在的状态不归这份记录管，不改它的可见状态。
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
            if cursor.rowcount:
                # 可见状态确实被还原了：它的维护凭据随之撤销。
                rolled_back.add(item.get("projectId"))
        now = int(time.time() * 1000)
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
            if not cursor.rowcount:
                continue
            # 只有真正写回去的会话才算这次回滚的结果。
            written.add(entry["sessionId"])
            m.refresh_search_document(db, entry["sessionId"])
            # Keep the session's project_id pointing at the project row that
            # stands at its restored project directory, also when the original
            # project folder had to stay at its current path.
            target_id = _ensure_workspace_project(
                db, entry.get("oldProjectWorkspace"), now
            )
            if target_id is None:
                continue
            ensured_ids.add(target_id)
            current = db.execute(
                "SELECT project_id FROM local_runtime_sessions WHERE session_id=?",
                (entry["sessionId"],),
            ).fetchone()
            current_id = current[0] if current is not None else None
            if current_id != target_id:
                linked = db.execute(
                    "UPDATE local_runtime_sessions SET project_id=?"
                    " WHERE session_id=? AND project_id IS ?",
                    (target_id, entry["sessionId"], current_id),
                )
                relinked += linked.rowcount
                if linked.rowcount and current_id is not None:
                    # The folder this session leaves needs its counters
                    # recomputed as well: no trigger fires for a project_id
                    # that is written on its own.
                    relinked_from.add(current_id)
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
            | retained_ids
            | ensured_ids
            | relinked_from
            | regroup._project_ids(
                db,
                [
                    entry.get("sessionId")
                    for entry in entries
                    if isinstance(entry, dict)
                ],
            ),
        )
        created_ids = {
            project_id
            for project_id in ensured_ids
            if project_id not in known_project_ids and project_id not in rolled_back
        }
        for project_id in sorted(created_ids):
            # 本次回滚自己建的项目行：记下写入后的当前状态作为归属凭据。
            _remember(db, project_id, created_proofs)
        if project_credentials is None:
            for project_id in sorted(rolled_back):
                # 旧格式记录没有操作前凭据可恢复：这次还原确实改写过的行按写完后的
                # 当前状态留下凭据，否则它会变成再也认不出的无主文件夹。
                _remember(db, project_id, rewritten_proofs)
        after = undo.states(db, target, ids)
        db.commit()
    except Exception:
        # 回滚本身失败（连接或磁盘已经坏了）时不能盖掉最初那个错误。
        try:
            db.rollback()
        except Exception:
            pass
        raise
    # 没能重建、而行现在的目录这份记录又不认识的项目不在凭据逻辑里：既不恢复这份
    # 记录里的旧凭据，也不撤销它现在的凭据。这次还原确实改写过的项目照常处理。
    untouched = untouched_ids - rolled_back
    if project_credentials is None:
        # 旧回滚记录没有操作前凭据：这次还原确实改写过的项目行按写完后的当前状态
        # 留下凭据；没能重建、也没被改写的行撤销凭据。
        restore_proofs = dict(rewritten_proofs)
        forget_credentials = skipped_ids - retained_ids - untouched
    else:
        for project_id in sorted(
            (rolled_back | skipped_ids) - retained_ids - untouched
        ):
            if project_id in skipped_ids or str(project_id) not in project_credentials:
                forget_credentials.add(project_id)
                continue
            proof = project_credentials.get(str(project_id))
            if (
                isinstance(proof, dict)
                and isinstance(proof.get("workspace"), str)
                and proof.get("workspace")
            ):
                # 本次操作之前已有维护凭据：还原成当时的样子，后续修复仍认得
                # 这个文件夹。
                restore_proofs[project_id] = {
                    "workspace": proof.get("workspace"),
                    "hidden": proof.get("hidden"),
                    "extra": proof.get("extra"),
                }
            else:
                # 操作之前没有维护凭据：已回到原始导入状态（或项目行已删除），
                # 维护凭据随之清除。
                forget_credentials.add(project_id)
        forget_credentials -= set(restore_proofs)
    forget_credentials -= created_ids
    proofs = dict(restore_proofs)
    proofs.update(created_proofs)
    restored_credential = (
        undo.maintain_project(target, proofs) if proofs else False
    )
    forgotten = undo.forget_maintained(target, forget_credentials)
    return {
        "restored": restored,
        "projectsRestored": projects_restored,
        "foldersRestored": folders_restored,
        "foldersShown": folders_shown,
        "relinked": relinked,
        "retainedProjects": retained,
        "skippedRemovedProjects": skipped_removed,
        # 本次回滚在还原目录上自己新建的项目行：已留下维护凭据，后续修复认得。
        "createdProjects": sorted(created_ids),
        "after": readback(db),
        "undoJournals": undo.maintain(
            db, target, before, after, "relocate", written
        ),
        # 只改动确实回滚掉的项目的维护凭据：保留在当前路径的项目（后来加入了
        # 会话，或旧路径已被别的项目占用）以及没被改动的项目，凭据继续有效，
        # 下一次修复仍然认得它们。
        "maintainedProjects": bool(restored_credential or forgotten),
    }
