"""Repair sessions already imported from Cursor: title and sessionOrigin only.

The importer writes clean titles for new sessions; this module fixes the rows an
older import left behind. It never deletes a row and never touches messages,
history files, timestamps or any other field of extra_data_json. The title comes
from the transcript named by extra_data_json.importedFrom; when that file is gone
the stored title is cleaned in place instead.

  preview(db)  read-only: what would change
  apply(db)    one transaction guarded by the values read, then a read-back
"""

import json

import cursor_source as cs
import deepseek_core as m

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


def scan(db):
    """Every imported row that needs a change. Reads only."""
    changes = []
    scanned = 0
    missing = 0
    rows = db.execute(
        "SELECT session_id,title,extra_data_json FROM local_runtime_sessions"
        " WHERE json_extract(extra_data_json,'$.importedFrom') IS NOT NULL"
        " ORDER BY updated_at_ms DESC"
    ).fetchall()
    for row in rows:
        scanned += 1
        try:
            extra = json.loads(row["extra_data_json"] or "{}")
        except ValueError:
            extra = {}
        if not isinstance(extra, dict):
            extra = {}
        origin = extra.get("sessionOrigin")
        new_origin = origin if origin in ALLOWED_ORIGINS else FIXED_ORIGIN
        current = row["title"] or ""
        new_title = current
        if needs_title_fix(current):
            candidate = title_from_source(extra.get("importedFrom"))
            if not candidate:
                missing += 1
                candidate = title_from_stored(current)
            if candidate:
                new_title = candidate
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
    return {"scanned": scanned, "sourceMissing": missing, "changes": changes}


def summarize(result):
    changes = result["changes"]
    return {
        "scanned": result["scanned"],
        "titleChanged": sum(1 for change in changes if change["title"] is not None),
        "originChanged": sum(1 for change in changes if change["origin"] is not None),
        "sourceMissing": result["sourceMissing"],
        "examples": changes[:EXAMPLES],
    }


def readback(db):
    imported = "json_extract(extra_data_json,'$.importedFrom') IS NOT NULL"
    invalid = db.execute(
        "SELECT COUNT(*) FROM local_runtime_sessions WHERE "
        + imported
        + " AND COALESCE(json_extract(extra_data_json,'$.sessionOrigin'),'')"
        " NOT IN ('local-runtime','legacy-opencode','unknown')"
    ).fetchone()[0]
    marked = db.execute(
        "SELECT COUNT(*) FROM local_runtime_sessions WHERE "
        + imported
        + " AND (title LIKE '%<timestamp>%' OR title LIKE '%<user_query>%'"
        " OR title LIKE '%<image_files>%' OR title LIKE '%<uploaded_documents>%'"
        " OR title LIKE '%[Image]%')"
    ).fetchone()[0]
    return {"invalidOrigin": invalid, "titlesWithMarkers": marked}


def preview(db):
    return summarize(scan(db))


def apply(db):
    """Rewrite only what scan() found, and only while the row still holds the
    value that was read: a concurrent rename or edit is never overwritten."""
    result = scan(db)
    titles = 0
    origins = 0
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        for change in result["changes"]:
            title_changed = False
            if change["title"] is not None:
                cursor = db.execute(
                    "UPDATE local_runtime_sessions SET title=?"
                    " WHERE session_id=? AND title IS ?",
                    (change["title"], change["sessionId"], change["oldTitle"]),
                )
                titles += cursor.rowcount
                title_changed = cursor.rowcount > 0
            if change["origin"] is not None:
                cursor = db.execute(
                    "UPDATE local_runtime_sessions"
                    " SET extra_data_json=json_set(extra_data_json,'$.sessionOrigin',?)"
                    " WHERE session_id=?"
                    " AND json_extract(extra_data_json,'$.sessionOrigin') IS ?",
                    (change["origin"], change["sessionId"], change["oldOrigin"]),
                )
                origins += cursor.rowcount
            if title_changed:
                # Refresh from the row as it now stands (title included); the
                # app does not maintain the search index from a trigger.
                m.refresh_search_document(db, change["sessionId"])
        db.commit()
    except Exception:
        db.rollback()
        raise
    report = summarize(result)
    report["applied"] = {"titles": titles, "origins": origins}
    report["after"] = readback(db)
    return report
