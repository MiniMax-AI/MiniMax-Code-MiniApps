"""Cursor agent transcript reader for the Cursor Session Migration Mini App.

Reads <scan directory>/*/agent-transcripts/**/*.jsonl and produces the normalized
items that deepseek_core.convert()/plan()/apply() expect. Python 3.9+, standard
library only. The scan directory is ~/.cursor/projects by default; discover() lists
the transcript directories found on this machine and set_scan_dir() switches to the
one the user picked or typed. Nothing outside the chosen directory is ever opened.

What is kept: the visible text of user and assistant messages only. thinking,
reasoning, tool arguments and tool results are dropped; a tool call leaves at most
one line "（调用了 工具名）". Attachment bytes are never copied. A single visible
text longer than 8000 characters is truncated and marked as truncated. The title is
the first user question without Cursor's wrapper markup, collapsed to one line and
cut to 80 characters; the preview keeps the first user text verbatim.

Where a session is written: the original project directory when the transcript's
Cursor project folder name can be matched to exactly one existing directory on disk
(project_dir), and the history index directory otherwise. Only directory names are
read while matching; no file inside a project is opened.
"""

import glob
import hashlib
import json
import os
import re

SCAN_DIR = "~/.cursor/projects"
WORKSPACE = "~/.cursor/cursor-history-index"
_scan_dir = ""
IDENTITY_ROOT = "cursor-agent-transcripts"
MAX_TEXT = 8000
TITLE_MAX = 80
EMPTY_TITLE = "（无文字内容）"
ROLES = ("user", "assistant")
TOOL_TYPES = ("tool_use", "tool_call")
DROPPED_TYPES = ("thinking", "reasoning", "tool_result")
# Cursor wraps the visible question in <user_query> and adds its own context
# blocks around it. A title shows the question, never that scaffolding.
QUERY_BLOCK = re.compile(r"<user_query>(.*?)</user_query>", re.S)
CONTEXT_BLOCK = re.compile(
    r"<(timestamp|image_files|uploaded_documents|manually_attached_skills|external_links)>"
    r".*?(?:</\1>|\Z)",
    re.S,
)
CONTEXT_TAG = re.compile(
    r"</?(?:timestamp|user_query|image_files|uploaded_documents"
    r"|manually_attached_skills|external_links)>"
)
IMAGE_MARK = re.compile(r"\[Image\]")


def set_scan_dir(path):
    """Choose the directory transcripts are read from; '' restores the default."""
    global _scan_dir
    _scan_dir = os.path.abspath(os.path.expanduser(path)) if path else ""
    # The project-directory resolver starts from the volume the scan directory
    # lives on, so a cached answer from another directory must not be reused.
    _project_cache.clear()


def scan_root():
    """Where transcripts are read from; nothing outside it is ever opened."""
    return _scan_dir or os.path.expanduser(SCAN_DIR)


def workspace():
    """Where a session goes when its project directory cannot be resolved: the
    real path behind the default history index, else the one next to the chosen
    scan directory."""
    candidates = [
        os.path.expanduser(WORKSPACE),
        os.path.join(os.path.dirname(scan_root()), "cursor-history-index"),
    ]
    for candidate in candidates:
        if os.path.isdir(candidate):
            return os.path.realpath(candidate)
    return os.path.realpath(candidates[0])


def transcript_count(root):
    return len(glob.glob(os.path.join(root, "*", "agent-transcripts", "**", "*.jsonl"), recursive=True))


def project_count(root):
    return len(glob.glob(os.path.join(root, "*", "agent-transcripts")))


def _same_dir(first, second):
    try:
        one, two = os.stat(first), os.stat(second)
    except OSError:
        return False
    return (one.st_dev, one.st_ino) == (two.st_dev, two.st_ino)


def _home_dirs():
    """Every home directory this machine can show, without opening any of them."""
    homes = [os.path.expanduser("~")]
    try:
        for name in sorted(os.listdir("/Users")):
            homes.append(os.path.join("/Users", name))
    except OSError:
        pass
    try:
        for volume in sorted(os.listdir("/Volumes")):
            users = os.path.join("/Volumes", volume, "Users")
            if not os.path.isdir(users):
                continue
            try:
                for name in sorted(os.listdir(users)):
                    homes.append(os.path.join(users, name))
            except OSError:
                pass
    except OSError:
        pass
    return homes


def describe(root):
    """Counts for one transcript directory; no transcript file is opened."""
    return {
        "path": os.path.abspath(root),
        "realPath": os.path.realpath(root),
        "projects": project_count(root),
        "transcripts": transcript_count(root),
    }


def discover():
    """Transcript directories found on this machine, the default one first. Only
    directory listings are read; no transcript file is opened. One directory that
    can be reached through two volume paths is listed once."""
    found = []
    roots = []

    def add(root):
        if not os.path.isdir(root) or any(_same_dir(root, other) for other in roots):
            return
        entry = describe(root)
        if not entry["transcripts"]:
            return
        roots.append(root)
        found.append(entry)

    add(os.path.expanduser(SCAN_DIR))
    for home in _home_dirs():
        add(os.path.join(home, ".cursor", "projects"))
    return found


def normalize_scan_dir(path):
    """The directory to scan for a path the user typed: the path itself when it
    holds transcripts, its projects/ subdirectory when that is the real one."""
    candidate = os.path.abspath(os.path.expanduser(path))
    if not os.path.isdir(candidate):
        raise ValueError("目录不存在: " + candidate)
    if transcript_count(candidate):
        return candidate
    nested = os.path.join(candidate, "projects")
    if os.path.isdir(nested) and transcript_count(nested):
        return nested
    return candidate


SEPARATOR = re.compile(r"[-_. ]")
MAX_SPAN = 12
MAX_VISITED = 20000
_project_cache = {}


def _fold(name):
    """Cursor writes "/", "_", "." and " " as "-" in a project folder name."""
    return SEPARATOR.sub("-", name)


def _roots():
    """Where an encoded path may start: the filesystem root and every mounted
    volume above the directory the transcripts really live in."""
    roots = {"/"}
    current = os.path.realpath(scan_root())
    while True:
        parent = os.path.dirname(current)
        if not parent or parent == current:
            break
        if os.path.ismount(parent):
            roots.add(parent)
        current = parent
    return sorted(roots)


def _match(base, segments, index, found, budget):
    if index == len(segments):
        found.add(os.path.realpath(base))
        return
    budget[0] -= 1
    if budget[0] < 0:
        return
    try:
        names = os.listdir(base)
    except OSError:
        return
    limit = min(len(segments), index + MAX_SPAN)
    for name in names:
        child = os.path.join(base, name)
        if not os.path.isdir(child):
            continue
        folded = _fold(name)
        for end in range(index + 1, limit + 1):
            if folded == "-".join(segments[index:end]):
                _match(child, segments, end, found, budget)


def project_dir(name):
    """The real directory behind one Cursor project folder name, or '' when the
    name cannot be matched to exactly one existing directory."""
    if not name:
        return ""
    if name in _project_cache:
        return _project_cache[name]
    segments = [part for part in name.split("-") if part]
    result = ""
    if segments:
        found = set()
        budget = [MAX_VISITED]
        for root in _roots():
            _match(root, segments, 0, found, budget)
        if len(found) == 1:
            result = found.pop()
    _project_cache[name] = result
    return result


def target_workspace(path):
    """Where a session from this transcript is written: its original project
    directory when that resolves, the history index directory otherwise."""
    return project_dir(project_name(path)) or workspace()


def transcript_files():
    pattern = os.path.join(scan_root(), "*", "agent-transcripts", "**", "*.jsonl")
    return sorted(glob.glob(pattern, recursive=True))


def is_transcript(path):
    """True only for a real file inside <scan root>/<project>/agent-transcripts/."""
    absolute = os.path.abspath(os.path.expanduser(path))
    root = os.path.abspath(scan_root())
    if not absolute.startswith(root + os.sep) or not absolute.endswith(".jsonl"):
        return False
    relative = os.path.relpath(absolute, root)
    parts = relative.split(os.sep)
    if len(parts) < 3 or parts[1] != "agent-transcripts":
        return False
    return os.path.isfile(absolute) and not os.path.islink(absolute)


def source_id(path):
    return os.path.splitext(os.path.basename(path))[0]


def project_name(path):
    """The original Cursor project folder; shown only as a label in the list."""
    parts = os.path.abspath(path).split(os.sep)
    if "agent-transcripts" not in parts:
        return ""
    index = parts.index("agent-transcripts")
    return parts[index - 1] if index > 0 else ""


def file_times(path):
    """File times in Unix milliseconds: birth time when the platform has it."""
    info = os.stat(path)
    created = getattr(info, "st_birthtime", None) or info.st_ctime
    return int(created * 1000), int(info.st_mtime * 1000)


def fingerprint(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def one_line(text):
    """Collapse to a single line and cut to 80 characters."""
    return " ".join(text.split())[:TITLE_MAX]


def title_text(text):
    """The visible question of one user message, without Cursor's scaffolding."""
    if not isinstance(text, str) or not text.strip():
        return ""
    queries = [part.strip() for part in QUERY_BLOCK.findall(text)]
    queries = [part for part in queries if part]
    if queries:
        return " ".join(queries)
    cleaned = CONTEXT_BLOCK.sub(" ", text)
    cleaned = CONTEXT_TAG.sub(" ", cleaned)
    return IMAGE_MARK.sub(" ", cleaned).strip()


def clip(text, stats):
    if len(text) <= MAX_TEXT:
        return text
    stats["truncated"] += 1
    return text[:MAX_TEXT] + "\n\n（已截断，原文共 %d 字）" % len(text)


def visible_parts(content, stats):
    """Visible text parts of one message; everything else is dropped."""
    parts = []
    if isinstance(content, str):
        if content.strip():
            parts.append(clip(content, stats))
        return parts
    if not isinstance(content, list):
        stats["unknown"] += 1
        return parts
    for block in content:
        if not isinstance(block, dict):
            stats["unknown"] += 1
            continue
        kind = block.get("type")
        if kind == "text":
            text = block.get("text")
            if isinstance(text, str) and text.strip():
                parts.append(clip(text, stats))
        elif kind in TOOL_TYPES:
            name = block.get("name") or block.get("tool") or block.get("tool_name")
            if isinstance(name, str) and name.strip():
                # One line at most; arguments and results never reach the history.
                parts.append("（调用了 %s）" % name.strip())
            else:
                stats["tools"] += 1
        elif kind in DROPPED_TYPES:
            stats["dropped"] += 1
        else:
            # Attachments and unknown blocks: no bytes are ever copied.
            stats["unknown"] += 1
    return parts


def read_messages(path, stats=None):
    """Yield (role, visible text parts) for every retained message, in file order."""
    if stats is None:
        stats = {}
    for key in ("kept", "skipped", "dropped", "tools", "unknown", "truncated"):
        stats.setdefault(key, 0)
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                stats["skipped"] += 1
                continue
            if not isinstance(row, dict):
                stats["skipped"] += 1
                continue
            message = row.get("message")
            role = row.get("role")
            if role not in ROLES and isinstance(message, dict):
                role = message.get("role")
            if role not in ROLES or not isinstance(message, dict):
                stats["skipped"] += 1
                continue
            parts = visible_parts(message.get("content"), stats)
            if not parts:
                stats["skipped"] += 1
                continue
            stats["kept"] += 1
            yield role, parts


def summarize(path):
    """Light read for the list: clean title, first user text, message count, times."""
    stats = {}
    count = 0
    first_user = None
    title = ""
    for role, parts in read_messages(path, stats):
        count += 1
        if role != "user":
            continue
        text = "\n\n".join(parts)
        if first_user is None:
            first_user = text
        if not title:
            title = one_line(title_text(text))
    created, updated = file_times(path)
    return {
        "sourceId": source_id(path),
        "sourcePath": os.path.abspath(path),
        "realPath": os.path.realpath(path),
        "project": project_name(path),
        "targetWorkspace": target_workspace(path),
        "title": title or EMPTY_TITLE,
        "preview": first_user or "",
        "messageCount": count,
        "timeCreated": created,
        "timeUpdated": updated,
        "bytes": os.path.getsize(path),
        "stats": stats,
    }


def build_item(path):
    """The normalized item for deepseek_core: one session, text-only parts."""
    created, updated = file_times(path)
    stats = {}
    messages = []
    first_user = None
    title = ""
    for index, (role, parts) in enumerate(read_messages(path, stats), start=1):
        message_id = "m%06d" % index
        messages.append(
            {
                "id": message_id,
                "createdAtMs": created + index,
                "data": {"role": role},
                "parts": [
                    {
                        "id": "%s-p%03d" % (message_id, position),
                        "data": {"type": "text", "text": text},
                    }
                    for position, text in enumerate(parts, start=1)
                ],
            }
        )
        if role == "user":
            text = "\n\n".join(parts)
            if first_user is None:
                first_user = text
            if not title:
                title = one_line(title_text(text))
    identifiers = [message["id"] for message in messages]
    warnings = []
    if stats.get("truncated"):
        warnings.append("有 %d 段文字超过 %d 字，已截断并注明" % (stats["truncated"], MAX_TEXT))
    if stats.get("dropped"):
        warnings.append("已丢弃 %d 段 thinking/reasoning/工具输出" % stats["dropped"])
    if stats.get("unknown"):
        warnings.append("已忽略 %d 段非文本内容，未复制附件" % stats["unknown"])
    return {
        "session": {
            "id": source_id(path),
            "time_created": created,
            "time_updated": updated,
            "title": title or EMPTY_TITLE,
            "directory": target_workspace(path),
            "importedFrom": os.path.abspath(path),
        },
        "messages": messages,
        "histories": {"display": identifiers, "active": identifiers},
        "fingerprint": fingerprint(path),
        "warnings": warnings,
        "desktop": None,
    }
