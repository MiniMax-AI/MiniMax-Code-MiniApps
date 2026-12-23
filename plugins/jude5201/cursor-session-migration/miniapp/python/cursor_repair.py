"""Repair sessions this plugin imported from Cursor: title and sessionOrigin only.

Only rows this plugin's own provenance marker proves it imported are looked at
(deepseek_core.owns_session): a session the app itself or another migration tool
wrote is counted in notOwned and never rewritten. It never deletes a row and
never touches messages, history files, timestamps or any other field of
extra_data_json. The title comes from the transcript the session names in
extra_data_json.importedFrom, or in this plugin's marker when the app dropped
that field; when that file is gone the stored title is cleaned in place instead.

The two values are written to the columns and to record_json together, so the
column values and the record never disagree, and the read-back checks all eight
of Cursor's markers plus that agreement. After the write, the undo journals that
own the repaired sessions get the new state as their baseline (deepseek_undo.
maintain), so undo still works for a session nobody used.

  preview(db, target)  read-only: what would change
  apply(db, target)    one transaction guarded by the values read, then a read-back
"""

import json

import cursor_source as cs
import deepseek_core as m
import deepseek_undo as undo

ALLOWED_ORIGINS = ("local-runtime", "legacy-opencode", "unknown")
FIXED_ORIGIN = "local-runtime"
MARKERS = (
    "<timestamp>",
    "<user_query>",
    "</user_query>",
    "<image_files>",
    "<uploaded_documents>",
    "<manually_attached_skills>",
    "<external_links>",
    "[Image]",
)
EXAMPLES = 20


def needs_title_fix(title):
    """Only titles that still show Cursor's scaffolding are rewritten, so a title
    the user renamed in the task list is left alone."""
    return any(marker in title for marker in MARKERS)


def title_from_source(path):
    """First clean title in the transcript; '' when it cannot be read."""
    if not isinstance(path, str) or not cs.is_transcript(path):
        return ""
    try:
        stats = {}
        for role, parts in cs.read_messages(path, stats):
            if role != "user":
                continue
            title = cs.one_line(cs.title_text("\n\n".join(parts)))
            if title:
                return title
    except (OSError, ValueError):
        return ""
    return ""


def title_from_stored(title):
    return cs.one_line(cs.title_text(title or ""))


def _extra(raw):
    """extra_data_json as an object; {} when it is not one."""
    try:
        extra = json.loads(raw or "{}")
    except ValueError:
        return {}
    return extra if isinstance(extra, dict) else {}


def _rows(db):
    return db.execute(
        "SELECT session_id,title,extra_data_json,record_json,history_relative_dir"
        " FROM local_runtime_sessions ORDER BY updated_at_ms DESC"
    ).fetchall()


def _source_path(extra, marker):
    """The transcript a session came from: what the row still records, else what
    this plugin's own marker recorded when the app dropped importedFrom."""
    for value in (extra.get("importedFrom"), marker.get("importedFrom")):
        if isinstance(value, str) and value:
            return value
    return ""


def _agrees(row, extra):
    """True when the row's columns and its record_json say the same thing about
    the two values repair writes."""
    try:
        record = json.loads(row["record_json"] or "")
    except ValueError:
        return False
    if not isinstance(record, dict):
        return False
    return (
        (record.get("title") or "") == (row["title"] or "")
        and (record.get("sessionOrigin") or "")
        == (extra.get("sessionOrigin") or "")
    )


def scan(db, target):
    """Every row this plugin imported that needs a change. Reads only."""
    changes = []
    scanned = 0
    missing = 0
    uncleanable = 0
    not_owned = 0
    for row in _rows(db):
        marker = m.owns_session(target, row["session_id"], row["history_relative_dir"])
        extra = _extra(row["extra_data_json"])
        if marker is None:
            # Not proven to be ours: another migration tool's session or a native
            # one. A row that still names an importedFrom is reported, not touched.
            if extra.get("importedFrom"):
                not_owned += 1
            continue
        scanned += 1
        origin = extra.get("sessionOrigin")
        new_origin = origin if origin in ALLOWED_ORIGINS else FIXED_ORIGIN
        current = row["title"] or ""
        new_title = current
        if needs_title_fix(current):
            candidate = title_from_source(_source_path(extra, marker))
            if not candidate:
                missing += 1
                candidate = title_from_stored(current)
            if candidate:
                new_title = candidate
            else:
                # Nothing clean can be derived: the title stays as it is and is
                # reported, never passed off as clean.
                uncleanable += 1
        if new_title == current and new_origin == origin:
            continue
        changes.append(
            {
                "sessionId": row["session_id"],
                "title": new_title if new_title != current else None,
                "oldTitle": current if new_title != current else None,
                "origin": new_origin if new_origin != origin else None,
                "oldOrigin": origin if new_origin != origin else None,
            }
        )
    return {
        "scanned": scanned,
        "sourceMissing": missing,
        "uncleanable": uncleanable,
        "notOwned": not_owned,
        "changes": changes,
    }


def summarize(result):
    changes = result["changes"]
    return {
        "scanned": result["scanned"],
        "titleChanged": sum(1 for change in changes if change["title"] is not None),
        "originChanged": sum(1 for change in changes if change["origin"] is not None),
        "sourceMissing": result["sourceMissing"],
        "uncleanable": result["uncleanable"],
        "notOwned": result["notOwned"],
        "examples": changes[:EXAMPLES],
    }


def readback(db, target, session_ids=()):
    """After a write: rows this plugin imported whose sessionOrigin is not one of
    the allowed values or whose title still shows any of Cursor's markers, and
    the rows this run wrote whose columns no longer agree with record_json.

    session_ids are the rows this run wrote; every other row is only checked for
    the two values repair owns. A title that could not be cleaned is still
    reported here, never counted as clean."""
    written = {session_id for session_id in session_ids if session_id}
    invalid = 0
    marked = 0
    inconsistent = 0
    scanned = 0
    for row in _rows(db):
        session_id = row["session_id"]
        if m.owns_session(target, session_id, row["history_relative_dir"]) is None:
            continue
        scanned += 1
        extra = _extra(row["extra_data_json"])
        if extra.get("sessionOrigin") not in ALLOWED_ORIGINS:
            invalid += 1
        if needs_title_fix(row["title"] or ""):
            marked += 1
        if session_id in written and not _agrees(row, extra):
            inconsistent += 1
    return {
        "scanned": scanned,
        "invalidOrigin": invalid,
        "titlesWithMarkers": marked,
        "inconsistent": inconsistent,
    }


def preview(db, target):
    return summarize(scan(db, target))


def apply(db, target):
    """Rewrite only what scan() found, and only while the row still holds the
    value that was read: a concurrent rename or edit is never overwritten. The
    column and record_json are written in one statement, so they cannot drift."""
    result = scan(db, target)
    ids = [change["sessionId"] for change in result["changes"]]
    titles = 0
    origins = 0
    malformed = []
    written = set()
    before = {}
    after = {}
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        # 写锁已经拿到：写前状态在锁内读，写后状态在提交前读，两者之间只有本次
        # 维护自己的写入；提交之后才发生的改动不会被吸收进撤销基线。
        before = undo.states(db, target, ids)
        for change in result["changes"]:
            record = db.execute(
                "SELECT typeof(record_json),"
                " CASE WHEN typeof(record_json)='text'"
                " THEN CASE WHEN json_valid(record_json)"
                " THEN json_type(record_json) END END"
                " FROM local_runtime_sessions WHERE session_id=?",
                (change["sessionId"],),
            ).fetchone()
            if record is None:
                # 扫描之后这一行被删掉了：没有可写的行，也不算畸形记录。
                continue
            if record[0] != "text" or record[1] != "object":
                # record_json 不是文本存储的合法对象：列写了记录不会跟着写，两边会
                # 各说一套。这条会话整条不改写，只计数。
                malformed.append(
                    {"sessionId": change["sessionId"], "reason": "malformed-record"}
                )
                continue
            title_changed = False
            changed = False
            if change["title"] is not None:
                cursor = db.execute(
                    "UPDATE local_runtime_sessions"
                    " SET title=?,"
                    " record_json=CASE WHEN json_valid(record_json)"
                    " THEN json_set(record_json,'$.title',?) ELSE record_json END"
                    " WHERE session_id=? AND title IS ?",
                    (
                        change["title"],
                        change["title"],
                        change["sessionId"],
                        change["oldTitle"],
                    ),
                )
                titles += cursor.rowcount
                title_changed = cursor.rowcount > 0
                changed = changed or title_changed
            if change["origin"] is not None:
                cursor = db.execute(
                    "UPDATE local_runtime_sessions"
                    " SET extra_data_json=json_set(extra_data_json,'$.sessionOrigin',?),"
                    " record_json=CASE WHEN json_valid(record_json)"
                    " THEN json_set(record_json,'$.sessionOrigin',?)"
                    " ELSE record_json END"
                    " WHERE session_id=? AND typeof(extra_data_json)='text'"
                    " AND json_valid(extra_data_json)"
                    " AND CASE WHEN json_valid(extra_data_json)"
                    " THEN json_type(extra_data_json) END='object'"
                    " AND CASE WHEN json_valid(extra_data_json)"
                    " THEN json_extract(extra_data_json,'$.sessionOrigin') END IS ?",
                    (
                        change["origin"],
                        change["origin"],
                        change["sessionId"],
                        change["oldOrigin"],
                    ),
                )
                origins += cursor.rowcount
                changed = changed or cursor.rowcount > 0
            if changed:
                # 只有真正写进去的会话才算这次维护的结果。
                written.add(change["sessionId"])
            if title_changed:
                # Refresh from the row as it now stands (title included); the
                # app does not maintain the search index from a trigger.
                m.refresh_search_document(db, change["sessionId"])
        after = undo.states(db, target, ids)
        db.commit()
    except Exception:
        # 回滚本身失败（连接或磁盘已经坏了）时不能盖掉最初那个错误。
        try:
            db.rollback()
        except Exception:
            pass
        raise
    report = summarize(result)
    report["applied"] = {"titles": titles, "origins": origins}
    report["malformedRecords"] = {
        "count": len(malformed),
        "examples": malformed[:EXAMPLES],
    }
    report["after"] = readback(db, target, sorted(written))
    report["undoJournals"] = undo.maintain(
        db, target, before, after, "repair", written
    )
    return report
