"""Undo journal for Cursor imports: what one apply run added, and how to take it back.

An import only adds rows keyed by its own target session ids, so instead of copying the
whole database first (gigabytes on a long-used install) each run keeps a small journal:

- before a batch writes, inside its write transaction: the target ids, the history
  directories it will create, and the before-image of the one pre-existing row it may
  update (the workspace project: hidden, extra_data_json, counters);
- after the batch commits and is read back: the ids of every inserted row and a
  fingerprint of each session (record, message rows, history file) to detect later use.

`undo` removes exactly those sessions and rows, restores the project before-image when
the project still looks the way the import left it, deletes the history files it wrote,
and refuses when a session changed after import (the user kept chatting) unless forced.
"""

import hashlib
import os
import time
import uuid
from pathlib import Path

import deepseek_core as m

UNDO_DIR = "cursor-migration"
JOURNAL = "undo.json"
JOURNAL_FORMAT = "cursor-undo/1"
OWN_FILES = {m.MARKER, m.ARCHIVE, "messages.jsonl", "manifest.json"}
PROJECT_COLUMNS = (
    "project_id",
    "hidden",
    "extra_data_json",
    "latest_activity_at_ms",
    "session_count",
    "updated_at_ms",
)


class UndoRefused(m.MigrationError):
    def __init__(self, message, sessions):
        super().__init__(message)
        self.sessions = sessions


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _record_digest(raw):
    """Digest of a record_json value as it is stored.

    Text keeps the digest every undo journal already recorded. A value that is
    not text (a BLOB or NULL written by something else) gets its own prefixed
    digest instead of raising, so a damaged row is reported by the command that
    reads it rather than crashing it before it can be skipped.
    """
    if isinstance(raw, str):
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()
    if isinstance(raw, (bytes, bytearray, memoryview)):
        return hashlib.sha256(b"blob\0" + bytes(raw)).hexdigest()
    return hashlib.sha256(b"other\0" + repr(raw).encode("utf-8")).hexdigest()


def session_state(db, target, sid, relative):
    """What later use of a session would change: its record, rows and history file."""
    row = db.execute(
        "SELECT record_json,updated_at_ms,title,archived,status FROM local_runtime_sessions WHERE session_id=?",
        (sid,),
    ).fetchone()
    if row is None:
        return None
    count, highest = db.execute(
        "SELECT COUNT(*),MAX(id) FROM local_runtime_message_rows WHERE session_id=?",
        (sid,),
    ).fetchone()
    directory = target / "v2/sessions" / relative
    history = directory / "messages.jsonl"
    files = sorted(p.name for p in directory.iterdir()) if directory.is_dir() else None
    return {
        "record": _record_digest(row["record_json"]),
        "updatedAtMs": row["updated_at_ms"],
        "title": row["title"],
        "archived": row["archived"],
        "status": row["status"],
        "messageRows": count,
        "maxMessageRowId": highest,
        "history": sha256_file(history) if history.is_file() else None,
        "files": files,
    }


def project_row(db, workspace):
    present = {
        r["name"] for r in db.execute('PRAGMA table_info("local_runtime_projects")')
    }
    columns = [c for c in PROJECT_COLUMNS if c in present]
    row = db.execute(
        "SELECT "
        + ",".join(columns)
        + " FROM local_runtime_projects WHERE project_kind='workspace' AND workspace_dir=?",
        (workspace,),
    ).fetchone()
    return dict(row) if row else None


def unshaped_clause(db):
    """The 'never shaped by the user' conditions cursor_regroup uses, built
    from the columns the store actually has (same approach as project_row)."""
    present = {
        r["name"] for r in db.execute('PRAGMA table_info("local_runtime_projects")')
    }
    clauses = []
    if "pinned" in present:
        clauses.append("pinned=0")
    if "hidden" in present:
        clauses.append("hidden=0")
    if "display_name" in present:
        clauses.append("display_name IS NULL")
    if "listed_at_ms" in present:
        clauses.append("listed_at_ms IS NULL")
    if "recent_at_ms" in present:
        clauses.append("recent_at_ms IS NULL")
    if "order_index" in present:
        clauses.append("order_index=2147483647")
    if "extra_data_json" in present:
        clauses.append("extra_data_json='{}'")
    return " AND ".join(clauses) if clauses else "1"


class Journal:
    def __init__(self, path, data):
        self.path = path
        self.dir = path.parent
        self.data = data

    @classmethod
    def create(cls, target, agent, source):
        root = m.safe_directory(target, UNDO_DIR)
        root.mkdir(mode=0o700, exist_ok=True)
        run = str(int(time.time() * 1000)) + "-" + uuid.uuid4().hex[:8]
        directory = m.safe_directory(target, UNDO_DIR + "/" + run)
        directory.mkdir(mode=0o700)
        journal = cls(
            directory / JOURNAL,
            {
                "format": JOURNAL_FORMAT,
                "runId": run,
                "state": "active",
                "target": str(target),
                "agent": agent,
                "source": str(source),
                "createdAtMs": int(time.time() * 1000),
                "projects": {},
                "sessions": [],
            },
        )
        journal.save()
        return journal

    @classmethod
    def load(cls, path, target):
        path = Path(path).expanduser().absolute()
        if path.is_dir():
            path = path / JOURNAL
        path = m.regular(path)
        data = m.parse(path.read_text(encoding="utf-8"), str(path))
        if data.get("format") != JOURNAL_FORMAT or data.get("target") != str(target):
            raise m.MigrationError(
                "Undo journal does not belong to this data directory"
            )
        if path.parent.parent != m.safe_directory(target, UNDO_DIR):
            raise m.MigrationError("Undo journal is outside " + UNDO_DIR)
        return cls(path, data)

    @property
    def run_id(self):
        return self.data["runId"]

    def save(self):
        temporary = self.path.with_name(
            self.path.name + "." + uuid.uuid4().hex + ".tmp"
        )
        try:
            m.private_write(temporary, m.compact(self.data) + "\n")
            os.replace(temporary, self.path)
        finally:
            temporary.unlink(missing_ok=True)

    def batch_dir(self):
        directory = self.dir / (
            "batch-" + str(int(time.time() * 1000)) + "-" + uuid.uuid4().hex[:8]
        )
        directory.mkdir(mode=0o700)
        return directory

    def prepare(self, db, target, rows):
        """Inside the batch's write transaction, before any write: intent + before-images."""
        sessions_root = target / "v2/sessions"
        for r in rows:
            workspace = r["workspace"]
            if workspace not in self.data["projects"]:
                before = project_row(db, workspace)
                # Snapshot the project's sessions as they stand before this
                # import writes: undo uses it to tell sessions added later
                # apart from sessions the project already held.
                known = []
                if before is not None:
                    known = sorted(
                        row[0]
                        for row in db.execute(
                            "SELECT session_id FROM local_runtime_sessions WHERE project_id=?",
                            (before["project_id"],),
                        )
                    )
                self.data["projects"][workspace] = {
                    "existed": before is not None,
                    "before": before,
                    "after": None,
                    "sessionIds": known,
                }
            created = []
            path = sessions_root
            for part in Path(r["historyRelativeDir"]).parts:
                path = path / part
                if not path.exists():
                    created.append(str(path))
            self.data["sessions"].append(
                {
                    "targetId": r["targetId"],
                    "sourceId": r["sourceId"],
                    "historyRelativeDir": r["historyRelativeDir"],
                    "workspace": workspace,
                    "createdDirs": created,
                    "status": "pending",
                }
            )
        self.save()

    def _entries(self, rows):
        ids = {r["targetId"] for r in rows}
        return [
            e
            for e in self.data["sessions"]
            if e["targetId"] in ids and e["status"] == "pending"
        ]

    def record(self, db, target, rows, written):
        """Inside the write transaction, after the batch wrote its rows and
        history files: record the undo baseline from what was actually written
        (inserted message-row ids, the record hash, the messages.jsonl bytes,
        the directory file list and the project's after-image)."""
        for entry in self._entries(rows):
            sid = entry["targetId"]
            data = written[sid]
            message_row_ids = [
                r[0]
                for r in db.execute(
                    "SELECT id FROM local_runtime_message_rows WHERE session_id=? ORDER BY id",
                    (sid,),
                )
            ]
            fts_rowids = [
                r[0]
                for r in db.execute(
                    "SELECT fts_rowid FROM local_runtime_session_fts_keys WHERE session_id=?",
                    (sid,),
                )
            ]
            project = db.execute(
                "SELECT project_id FROM local_runtime_sessions WHERE session_id=?",
                (sid,),
            ).fetchone()
            entry["rows"] = {
                "messageRowIds": message_row_ids,
                "ftsRowids": fts_rowids,
                "projectId": project[0] if project else None,
                "historyFileMigration": True,
            }
            entry["fingerprint"] = {
                "record": data["record"],
                "updatedAtMs": data["updatedAtMs"],
                "title": data["title"],
                "archived": data["archived"],
                "status": data["status"],
                "messageRows": len(message_row_ids),
                "maxMessageRowId": max(message_row_ids) if message_row_ids else None,
                "history": data["history"],
                "files": data["files"],
            }
        for workspace, project in self.data["projects"].items():
            after = project_row(db, workspace)
            if after is not None:
                project["after"] = {
                    k: after[k] for k in ("project_id", "hidden", "extra_data_json")
                }
        self.save()

    def committed(self, db, target, rows):
        """After commit and read-back: verify that the committed state still
        matches the baseline recorded inside the write transaction. The
        baseline is never rewritten from this read-back, so content the user
        adds between commit and read-back is not absorbed as the original state."""
        for entry in self._entries(rows):
            sid = entry["targetId"]
            saved = entry.get("fingerprint")
            expected = entry.get("rows")
            if not isinstance(saved, dict) or not isinstance(expected, dict):
                raise m.MigrationError("Undo baseline missing for " + sid)
            current = session_state(db, target, sid, entry["historyRelativeDir"])
            changed = changes(saved, current)
            if changed:
                raise m.MigrationError(
                    "Committed session differs from the undo baseline ("
                    + sid
                    + ": "
                    + ", ".join(changed)
                    + ")"
                )
            current_ids = [
                r[0]
                for r in db.execute(
                    "SELECT id FROM local_runtime_message_rows WHERE session_id=? ORDER BY id",
                    (sid,),
                )
            ]
            if current_ids != expected.get("messageRowIds"):
                raise m.MigrationError(
                    "Committed message rows differ from the undo baseline: " + sid
                )
            current_fts = [
                r[0]
                for r in db.execute(
                    "SELECT fts_rowid FROM local_runtime_session_fts_keys WHERE session_id=?",
                    (sid,),
                )
            ]
            if current_fts != expected.get("ftsRowids"):
                raise m.MigrationError(
                    "Committed search key rows differ from the undo baseline: " + sid
                )
            current_project = db.execute(
                "SELECT project_id FROM local_runtime_sessions WHERE session_id=?",
                (sid,),
            ).fetchone()
            if (
                current_project is None
                or current_project[0] != expected.get("projectId")
            ):
                raise m.MigrationError(
                    "Committed session project differs from the undo baseline: " + sid
                )
            entry["status"] = "committed"
        for workspace, project in self.data["projects"].items():
            after = project_row(db, workspace)
            current = (
                {
                    k: after[k]
                    for k in ("project_id", "hidden", "extra_data_json")
                }
                if after is not None
                else None
            )
            if current != project.get("after"):
                raise m.MigrationError(
                    "Committed workspace project differs from the undo baseline: "
                    + str(workspace)
                )
        self.save()

    def rolled_back(self, rows):
        for entry in self._entries(rows):
            entry["status"] = "rolled-back"
        self.save()


def changes(saved, current):
    return sorted(k for k in saved if saved.get(k) != current.get(k))


def _resolved(target):
    return Path(target).resolve()


def journals(target):
    """Every undo journal of this data directory as a path; links are skipped.

    An undo directory reached through a link proves nothing about what this
    plugin created, so it is reported as holding no journal at all."""
    try:
        root = m.safe_directory(_resolved(target), UNDO_DIR)
    except m.MigrationError:
        return []
    if not root.is_dir():
        return []
    found = []
    for name in sorted(os.listdir(root)):
        directory = root / name
        if m.is_link(directory) or not directory.is_dir():
            continue
        path = directory / JOURNAL
        if m.is_link(path) or not path.is_file():
            continue
        found.append(path)
    return found


def _committed_workspaces(journal, target, db):
    """该撤销日志中已证明提交过的 workspace。

    只有真正提交过的运行才能证明它创建了项目文件夹：条目状态是 committed，
    或者报告没来得及保存（pending）但数据库里已有该会话、且其来源标记记着
    本次运行的 undoRun。未提交事务里写下的项目后像不算证明。"""
    proven = set()
    for entry in journal.data.get("sessions", []):
        if not isinstance(entry, dict):
            continue
        workspace = entry.get("workspace")
        session_id = entry.get("targetId")
        if (
            not isinstance(workspace, str)
            or not workspace
            or not isinstance(session_id, str)
            or not session_id
        ):
            continue
        status = entry.get("status")
        if status == "committed":
            proven.add(workspace)
        elif status == "pending" and db is not None:
            row = db.execute(
                "SELECT history_relative_dir FROM local_runtime_sessions WHERE session_id=?",
                (session_id,),
            ).fetchone()
            if row is None or not row[0]:
                continue
            marker = m.session_marker(target, row[0])
            if marker is None:
                continue
            if (
                marker.get("sourceType") == m.SOURCE_TYPE
                and marker.get("targetId") == session_id
                and marker.get("undoRun") == journal.run_id
            ):
                proven.add(workspace)
    return proven


def created_projects(target, db=None):
    """project id -> what this plugin's own import journals recorded about it,
    for every project folder an import run created.

    A journal counts only when the run recorded that the folder did not exist
    before it wrote (existed False and no before-image), its after-image names
    that project id, and the run is proven to have committed that workspace
    (_committed_workspaces). Nothing else is taken as proof that this plugin
    created a folder, so a folder the app or another tool created is never
    removed, hidden or re-pathed."""
    target = _resolved(target)
    found = {}
    for path in journals(target):
        try:
            journal = Journal.load(path, target)
        except (m.MigrationError, OSError, ValueError):
            continue
        projects = journal.data.get("projects")
        if not isinstance(projects, dict):
            continue
        proven = _committed_workspaces(journal, target, db)
        for workspace, project in projects.items():
            if not isinstance(project, dict):
                continue
            if workspace not in proven:
                continue
            after = project.get("after")
            if (
                project.get("existed") is not False
                or project.get("before") is not None
                or not isinstance(after, dict)
            ):
                continue
            project_id = after.get("project_id")
            if isinstance(project_id, bool) or not isinstance(project_id, int):
                continue
            found[project_id] = {
                "workspace": workspace,
                "hidden": after.get("hidden"),
                "extra": after.get("extra_data_json"),
            }
    return found


MAINTAINED = "maintained-projects.json"
MAINTAINED_FORMAT = "cursor-maintained-projects/1"


def maintained_projects(target):
    """project id -> 本插件自己改写项目路径或可见状态后留下的当前归属凭据。

    导入撤销日志里的原始快照保持不变（撤销导入时仍按它判断项目是否还是导入
    时的样子），这里记录的是本插件最近一次成功改写后的项目状态，供后续修复
    验证归属。读取失败或记录不属于本数据目录时一律当作没有凭据。"""
    target = _resolved(target)
    try:
        path = m.regular(m.safe_directory(target, UNDO_DIR) / MAINTAINED)
        data = m.parse(path.read_text(encoding="utf-8"), str(path))
    except (m.MigrationError, OSError, ValueError):
        return {}
    if data.get("format") != MAINTAINED_FORMAT or data.get("target") != str(target):
        return {}
    projects = data.get("projects")
    if not isinstance(projects, dict):
        return {}
    found = {}
    for key, proof in projects.items():
        if not isinstance(proof, dict):
            continue
        try:
            project_id = int(key)
        except (TypeError, ValueError):
            continue
        workspace = proof.get("workspace")
        if isinstance(project_id, bool) or not isinstance(workspace, str) or not workspace:
            continue
        found[project_id] = {
            "workspace": workspace,
            "hidden": proof.get("hidden"),
            "extra": proof.get("extra"),
        }
    return found


def maintain_project(target, proofs):
    """记下本插件自己改写后的项目当前状态：project id -> {workspace, hidden, extra}。

    只接受本插件确实写入的状态；已有记录无法解析或不属于本数据目录时不覆盖，
    宁可缺少凭据也不误认领。返回是否写入了文件。"""
    target = _resolved(target)
    if not proofs:
        return False
    try:
        root = m.safe_directory(target, UNDO_DIR)
    except m.MigrationError:
        # 撤销目录本身是链接或不是目录：凭据文件本来就不可用（maintained_projects
        # 也读不到它），没有可写的地方就不写，不能让已经提交的操作因此报错。
        return False
    root.mkdir(mode=0o700, exist_ok=True)
    path = root / MAINTAINED
    data = {"format": MAINTAINED_FORMAT, "target": str(target), "projects": {}}
    if path.exists() or m.is_link(path):
        try:
            existing = m.parse(m.regular(path).read_text(encoding="utf-8"), str(path))
        except (m.MigrationError, OSError, ValueError):
            return False
        if (
            not isinstance(existing, dict)
            or existing.get("format") != MAINTAINED_FORMAT
            or existing.get("target") != str(target)
            or not isinstance(existing.get("projects"), dict)
        ):
            return False
        data["projects"] = existing["projects"]
    now = int(time.time() * 1000)
    for project_id, proof in proofs.items():
        if isinstance(project_id, bool) or not isinstance(project_id, int):
            continue
        workspace = proof.get("workspace")
        if not isinstance(workspace, str) or not workspace:
            continue
        data["projects"][str(project_id)] = {
            "workspace": workspace,
            "hidden": proof.get("hidden"),
            "extra": proof.get("extra"),
            "atMs": now,
        }
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        m.private_write(temporary, m.compact(data) + "\n")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return True


def forget_maintained(target, project_ids):
    """回滚之后撤销这些项目的维护凭据。

    回滚把项目改回导入撤销日志记录的状态，归属重新由原始快照证明；留在这里的
    维护凭据描述的是回滚之前本插件写入的状态，留着会误认领用户后来改成同样
    状态的项目。返回是否改写了文件。"""
    target = _resolved(target)
    if not project_ids:
        return False
    try:
        path = m.safe_directory(target, UNDO_DIR) / MAINTAINED
    except m.MigrationError:
        # 同 maintain_project：撤销目录不可用时凭据本来就读不到，没有可撤销的。
        return False
    if not (path.exists() or m.is_link(path)):
        return False
    try:
        existing = m.parse(m.regular(path).read_text(encoding="utf-8"), str(path))
    except (m.MigrationError, OSError, ValueError):
        return False
    if (
        not isinstance(existing, dict)
        or existing.get("format") != MAINTAINED_FORMAT
        or existing.get("target") != str(target)
        or not isinstance(existing.get("projects"), dict)
    ):
        return False
    keys = {
        str(project_id)
        for project_id in project_ids
        if not isinstance(project_id, bool) and isinstance(project_id, int)
    }
    kept = {
        key: value
        for key, value in existing["projects"].items()
        if key not in keys
    }
    if len(kept) == len(existing["projects"]):
        return False
    existing["projects"] = kept
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        m.private_write(temporary, m.compact(existing) + "\n")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return True


def owned_projects(target, db=None):
    """project id -> 本插件能证明归属的凭据列表。

    两个来源：导入撤销日志记录的项目创建（created_projects），以及本插件自己
    改写项目路径或可见状态后留下的维护记录（maintained_projects）。任一凭据与
    项目当前行逐字段一致即可证明归属；用户或应用改过的项目两个都对不上。"""
    found = {}
    for project_id, proof in created_projects(target, db).items():
        found.setdefault(project_id, []).append(proof)
    for project_id, proof in maintained_projects(target).items():
        found.setdefault(project_id, []).append(proof)
    return found


def states(db, target, session_ids):
    """session_state() of several sessions, keyed by session id; a session
    without a history directory is left out."""
    target = _resolved(target)
    found = {}
    for session_id in session_ids:
        row = db.execute(
            "SELECT history_relative_dir FROM local_runtime_sessions WHERE session_id=?",
            (session_id,),
        ).fetchone()
        if row is None or not row[0]:
            continue
        state = session_state(db, target, session_id, row[0])
        if state is not None:
            found[session_id] = state
    return found


MAINTAINED_KEYS = {
    "repair": ("record", "title"),
    "regroup": ("record",),
    "relocate": ("record",),
}


def maintain(db, target, before, after, command, written=None):
    """Bring the undo journals up to date after this plugin's own maintenance
    (repair / regroup / relocate) rewrote session fields.

    before and after hold session_state() of the sessions the maintenance
    touched, read right before and right after it wrote. An entry's baseline is
    refreshed only while every difference between the baseline and the state
    right before the write is one this command itself writes (MAINTAINED_KEYS),
    and only while every difference between the state right before the write and
    the state right after it is one this command itself writes: a session whose
    messages, history file, timestamps or status changed keeps the baseline the
    import recorded, so undo keeps refusing it. A session that gained messages
    between the write and the read-back (a concurrent continuation) is therefore
    never absorbed into the baseline either. written, when given, limits the
    refresh to the sessions the run really wrote: a session it skipped (a guard
    that no longer matched, a visibility conflict) keeps the baseline the import
    recorded, so a change somebody else made to it is never taken for the result
    of this maintenance. Returns how many entries were adopted and which
    journals could not be read."""
    target = _resolved(target)
    adopted = 0
    unreadable = []
    if not after:
        return {"adopted": 0, "unreadable": unreadable}
    for path in journals(target):
        try:
            journal = Journal.load(path, target)
        except (m.MigrationError, OSError, ValueError):
            unreadable.append(str(path))
            continue
        touched = False
        for entry in journal.data.get("sessions", []):
            if not isinstance(entry, dict):
                continue
            session_id = entry.get("targetId")
            if entry.get("status") not in ("committed", "pending"):
                continue
            if session_id not in after:
                continue
            if written is not None and session_id not in written:
                # 本次维护没有真正写这条会话（守护条件已不匹配，或因可见性冲突被
                # 跳过）：它现在的状态不是维护结果，基线保持导入时记录的样子。
                continue
            saved = entry.get("fingerprint")
            previous = before.get(session_id)
            current = after.get(session_id)
            if not isinstance(saved, dict) or previous is None or current is None:
                continue
            allowed = MAINTAINED_KEYS.get(command, ())
            if any(key not in allowed for key in changes(saved, previous)):
                # The session changed in a way this command does not write (the
                # user kept chatting, for example): undo must keep refusing it.
                continue
            if any(key not in allowed for key in changes(previous, current)):
                # 维护写完之后、读回之前会话又被使用（并发续聊）：本次维护只
                # 允许改动 allowed 里的字段，写前到写后出现其他变化时保留导入
                # 记录的基线，撤销继续拒绝这条会话。
                continue
            if not changes(saved, current):
                # This run left the session exactly as the baseline has it.
                continue
            entry["fingerprint"] = {key: current.get(key) for key in saved}
            rows = entry.get("rows")
            if isinstance(rows, dict):
                project = db.execute(
                    "SELECT project_id FROM local_runtime_sessions WHERE session_id=?",
                    (session_id,),
                ).fetchone()
                if project is not None:
                    rows["projectId"] = project[0]
            notes = entry.get("maintenance")
            if not isinstance(notes, list):
                notes = []
            notes.append({"command": command, "atMs": int(time.time() * 1000)})
            entry["maintenance"] = notes
            adopted += 1
            touched = True
        if touched:
            journal.save()
    return {"adopted": adopted, "unreadable": unreadable}


def later_sessions(db, project, project_id):
    """Sessions now in the project that were not there before this import ran.

    Sessions this import added were just deleted in the same transaction, so
    what remains minus the prepare-time snapshot is exactly what later runs
    (or the user) added after the project state was restored. A journal
    written before the snapshot existed has no proven old sessions: every
    remaining session then counts as unproven, which keeps undo conservative.
    """
    remaining = [
        row[0]
        for row in db.execute(
            "SELECT session_id FROM local_runtime_sessions WHERE project_id=?",
            (project_id,),
        )
    ]
    known = project.get("sessionIds")
    if not isinstance(known, list):
        return remaining
    earlier = {item for item in known if isinstance(item, str)}
    return [sid for sid in remaining if sid not in earlier]


def undo(target, journal_path, force=False):
    """Remove what one apply run added. Idempotent; refuses on later use unless forced."""
    target = m.target_path(target)
    with m.migration_lock(target):
        journal = Journal.load(journal_path, target)
        return _undo_locked(target, journal, force)


def _undo_locked(target, journal, force):
    dbfile = target / "v2/sqlite/runtime-state.sqlite"
    entries = [
        e
        for e in journal.data["sessions"]
        if e["status"] in ("committed", "pending", "undone")
    ]
    removed, absent, foreign, modified, warnings = [], [], [], [], []
    with m.connect(dbfile, True) as db:
        db.execute("BEGIN IMMEDIATE")
        for entry in entries:
            sid = entry["targetId"]
            row = db.execute(
                "SELECT history_relative_dir,agent_name FROM local_runtime_sessions WHERE session_id=?",
                (sid,),
            ).fetchone()
            if row is None:
                absent.append(entry)
                continue
            if (
                row["history_relative_dir"] != entry["historyRelativeDir"]
                or row["agent_name"] != journal.data["agent"]
            ):
                raise m.MigrationError("Undo target identity conflict: " + sid)
            marker = target / "v2/sessions" / entry["historyRelativeDir"] / m.MARKER
            owner = None
            if marker.is_file():
                owner = m.parse(marker.read_text(encoding="utf-8"), str(marker)).get(
                    "undoRun"
                )
            if owner not in (None, journal.run_id):
                if entry["status"] == "undone":
                    # Undone here, then imported again by a later run: not ours now.
                    foreign.append(entry)
                    continue
                raise m.MigrationError("Session belongs to another import run: " + sid)
            current = session_state(db, target, sid, entry["historyRelativeDir"])
            baseline = entry.get("fingerprint")
            if not isinstance(baseline, dict):
                # An older journal, or one written before the batch wrote its
                # rows: there is nothing recorded to verify against.
                modified.append(
                    {
                        "targetId": sid,
                        "sourceId": entry["sourceId"],
                        "changed": ["unverified"],
                    }
                )
            else:
                # A journal that recorded its baseline inside the write
                # transaction is verified the same way whether or not the
                # read-back after commit got to mark the entry committed.
                changed = changes(baseline, current)
                if changed:
                    modified.append(
                        {
                            "targetId": sid,
                            "sourceId": entry["sourceId"],
                            "changed": changed,
                        }
                    )
            removed.append(entry)
        if modified and not force:
            # 回滚本身失败（连接或磁盘已经坏了）时不能盖掉拒绝原因：调用方靠
            # UndoRefused 得到退出码 3，换成底层异常会把它变成一次崩溃。
            try:
                db.rollback()
            except Exception:
                pass
            raise UndoRefused(
                str(len(modified))
                + " imported session(s) changed after import (for example the conversation "
                "was continued); nothing was undone. Repeat with --force to remove them anyway",
                modified,
            )
        for entry in removed:
            sid = entry["targetId"]
            db.execute(
                "DELETE FROM local_runtime_message_rows WHERE session_id=?", (sid,)
            )
            db.execute(
                "DELETE FROM local_runtime_pi_history_file_migrations WHERE session_id=?",
                (sid,),
            )
            for (rowid,) in db.execute(
                "SELECT fts_rowid FROM local_runtime_session_fts_keys WHERE session_id=?",
                (sid,),
            ).fetchall():
                db.execute(
                    "DELETE FROM local_runtime_sessions_fts WHERE rowid=?", (rowid,)
                )
            db.execute(
                "DELETE FROM local_runtime_session_fts_keys WHERE session_id=?", (sid,)
            )
            # The session delete trigger recomputes the project's counters.
            db.execute("DELETE FROM local_runtime_sessions WHERE session_id=?", (sid,))
        for workspace, project in journal.data["projects"].items():
            after = project.get("after")
            if not after:
                continue
            current = db.execute(
                "SELECT project_id,hidden,extra_data_json FROM local_runtime_projects WHERE project_id=?",
                (after["project_id"],),
            ).fetchone()
            if current is None:
                continue
            if not project["existed"]:
                left = db.execute(
                    "SELECT COUNT(*) FROM local_runtime_sessions WHERE project_id=?",
                    (after["project_id"],),
                ).fetchone()[0]
                if left:
                    warnings.append(
                        "Kept the workspace project: it now holds sessions not from this import"
                    )
                else:
                    cursor = db.execute(
                        "DELETE FROM local_runtime_projects WHERE project_id=?"
                        " AND project_kind='workspace' AND "
                        + unshaped_clause(db),
                        (after["project_id"],),
                    )
                    if cursor.rowcount == 0:
                        warnings.append(
                            "Kept the workspace project: it has since been customised"
                        )
                continue
            if dict(current) == after:
                before = project["before"]
                if (
                    before["hidden"] == current["hidden"]
                    and before["extra_data_json"] == current["extra_data_json"]
                ):
                    # Nothing to restore: the import left the project as it was.
                    continue
                known = project.get("sessionIds")
                later = later_sessions(db, project, after["project_id"])
                if later:
                    # Restoring hidden/extra_data_json here would hide sessions
                    # added by later imports: keep the project's visible state.
                    if isinstance(known, list):
                        warnings.append(
                            "Kept the workspace project visible: it now holds "
                            + str(len(later))
                            + " session(s) added after this import"
                        )
                    else:
                        warnings.append(
                            "Kept the workspace project visible: it holds session(s)"
                            " that cannot be proven older than this import"
                        )
                    continue
                db.execute(
                    "UPDATE local_runtime_projects SET hidden=?,extra_data_json=? WHERE project_id=?",
                    (before["hidden"], before["extra_data_json"], after["project_id"]),
                )
            elif {
                "hidden": current["hidden"],
                "extra_data_json": current["extra_data_json"],
            } != {
                "hidden": project["before"]["hidden"],
                "extra_data_json": project["before"]["extra_data_json"],
            }:
                warnings.append(
                    "The workspace project changed after import; its settings were left as they are"
                )
        db.commit()
        # 项目行已经不在了：维护凭据里对应的条目一并撤销，免得留下残留。
        gone = []
        for workspace, project in journal.data["projects"].items():
            image = project.get("after")
            if not image or project.get("existed"):
                continue
            project_id = image.get("project_id")
            if isinstance(project_id, int) and not db.execute(
                "SELECT 1 FROM local_runtime_projects WHERE project_id=?",
                (project_id,),
            ).fetchone():
                gone.append(project_id)
        if gone:
            forget_maintained(target, gone)
    with m.connect(dbfile) as check:
        for entry in removed:
            sid = entry["targetId"]
            for table in (
                "local_runtime_sessions",
                "local_runtime_message_rows",
                "local_runtime_session_fts_keys",
                "local_runtime_pi_history_file_migrations",
            ):
                if check.execute(
                    "SELECT 1 FROM " + table + " WHERE session_id=? LIMIT 1", (sid,)
                ).fetchone():
                    raise m.MigrationError("Undo read-back found rows left in " + table)
            for rowid in entry.get("rows", {}).get("ftsRowids", []):
                if check.execute(
                    "SELECT 1 FROM local_runtime_sessions_fts WHERE rowid=?", (rowid,)
                ).fetchone():
                    raise m.MigrationError("Undo read-back found a search entry left")
    kept = []
    for entry in removed + absent:
        directory = target / "v2/sessions" / entry["historyRelativeDir"]
        marker = directory / m.MARKER
        if marker.is_file() and m.parse(
            marker.read_text(encoding="utf-8"), str(marker)
        ).get("undoRun") not in (None, journal.run_id):
            continue
        if directory.is_dir() and not m.is_link(directory):
            names = {p.name for p in directory.iterdir()}
            if names <= OWN_FILES:
                for name in names:
                    (directory / name).unlink()
                directory.rmdir()
            else:
                # Later writes (e.g. a continued chat, forced undo): keep them aside.
                keep = journal.dir / "undone" / entry["targetId"]
                keep.parent.mkdir(mode=0o700, exist_ok=True)
                os.replace(directory, keep)
                kept.append(str(keep))
        for parent in reversed(entry.get("createdDirs", [])[:-1]):
            path = Path(parent)
            try:
                path.rmdir()
            except OSError:
                pass
        entry["status"] = "undone"
    journal.data["state"] = "undone"
    journal.data["undoneAtMs"] = int(time.time() * 1000)
    journal.save()
    return {
        "status": "undone",
        "journal": str(journal.path),
        "removed": len(removed),
        "alreadyAbsent": len(absent) + len(foreign),
        "forced": len(modified),
        "keptDirectories": kept,
        "warnings": warnings,
        "sessions": [
            {"sourceId": e["sourceId"], "targetId": e["targetId"]}
            for e in removed + absent
        ],
    }
