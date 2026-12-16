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
(project_dir), the deepest existing parent when that directory is gone, the directory
the first user question's @ references point at when the folder name encodes no path
at all (attachment_dir), and the history index directory when none of that resolves.
Only directory names are read while matching and a referenced path is only tested for
existence; no file inside a project is opened.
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
    _attachment_cache.clear()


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
NON_ASCII = re.compile(r"[^\x00-\x7f]")
DASHES = re.compile(r"-{2,}")
MAX_SPAN = 12
MAX_VISITED = 20000
MAX_VISITED_LOOSE = 60000
MAX_SKIPS = 3
MIN_CONSUMED = 3
_project_cache = {}


def _fold_plain(name):
    """The strict reading: "/", "_", "." and " " become "-", nothing is dropped."""
    return SEPARATOR.sub("-", name)


def _fold(name):
    """What Cursor really writes: "/", "_", "." and " " become "-", every
    non-ASCII character is dropped, and the result never starts or ends with
    "-". "iOS工作与学习" becomes "iOS", "手机银行10.0" becomes "10-0" and
    ".obsidian_workflow" becomes "obsidian-workflow"."""
    folded = SEPARATOR.sub("-", NON_ASCII.sub("", name))
    return DASHES.sub("-", folded).strip("-")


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


def _match(base, segments, index, found, budget, fold):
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
        folded = fold(name)
        for end in range(index + 1, limit + 1):
            if folded == "-".join(segments[index:end]):
                _match(child, segments, end, found, budget, fold)


def _match_loose(base, segments, index, found, budget, skips, state):
    """_match() that may skip a segment which matches no directory below base.
    found maps a directory to the fewest skips that reach it; state records
    whether the visit budget ran out, because a truncated search cannot prove
    that a match is the only one."""
    if index == len(segments):
        if len(segments) - skips >= MIN_CONSUMED:
            key = os.path.realpath(base)
            if skips < found.get(key, MAX_SKIPS + 1):
                found[key] = skips
        return
    budget[0] -= 1
    if budget[0] < 0:
        state["exhausted"] = True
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
                _match_loose(child, segments, end, found, budget, skips, state)
    # The first segment always names a directory below a root: skipping it would
    # let any name match any path.
    if index > 0 and skips < MAX_SKIPS:
        _match_loose(base, segments, index + 1, found, budget, skips + 1, state)


def _exact(segments, fold):
    """Every directory that matches all segments, and whether the visit budget
    ran out, which makes the answer unreliable."""
    found = set()
    budget = [MAX_VISITED]
    for root in _roots():
        _match(root, segments, 0, found, budget, fold)
    return found, budget[0] < 0


def _deepest_parent(segments):
    """The deepest existing directory a name still reaches when some of its
    segments match nothing; '' unless exactly one directory is reached with the
    fewest skipped segments."""
    found = {}
    budget = [MAX_VISITED_LOOSE]
    state = {"exhausted": False}
    for root in _roots():
        _match_loose(root, segments, 0, found, budget, 0, state)
    if state["exhausted"] or not found:
        return ""
    best = min(found.values())
    winners = [path for path, skips in found.items() if skips == best]
    return winners[0] if len(winners) == 1 else ""


def project_dir(name):
    """The real directory behind one Cursor project folder name, or '' when the
    name cannot be matched to exactly one existing directory.

    Three passes, in this order:
    1. every segment matches a directory, read strictly;
    2. the same, read the way Cursor writes names (non-ASCII dropped);
    3. only when neither matched anything: segments that match no directory may
       be skipped, and the directory reached with the fewest skips wins when it
       is the only one. A project whose directory is gone therefore lands in its
       deepest existing parent instead of the history index.
    """
    if not name:
        return ""
    if name in _project_cache:
        return _project_cache[name]
    segments = [part for part in name.split("-") if part]
    result = ""
    if segments:
        strict, strict_cut = _exact(segments, _fold_plain)
        if len(strict) == 1:
            result = strict.pop()
        elif not strict_cut:
            relaxed, relaxed_cut = _exact(segments, _fold)
            if len(relaxed) == 1:
                result = relaxed.pop()
            elif not strict and not relaxed and not relaxed_cut:
                result = _deepest_parent(segments)
    _project_cache[name] = result
    return result


# --- @ references in the first user question --------------------------------
# Cursor writes an attached path as "@/absolute/path" inside <user_query>. A
# reference ends at whitespace, at the next reference or at punctuation that
# never belongs to a path; ASCII punctuation stays, because paths contain ".",
# "," and ":". The ":L12-L20" line range Cursor appends to a file reference is
# removed before the path is looked up.
REFERENCE = re.compile(r"@/")
LINE_RANGE = re.compile(r":L\d+(?:-L\d+)?$")
BOUNDARY = set(" \t，。、；：！？）」』】》\"'`)]}>;|&")
TRAILING = ".,;:!?\"'`)]}>"
MAX_REFERENCE = 300
MIN_PARTS = 3
_volumes_cache = None
_attachment_cache = {}


def _volumes():
    """Every mounted volume: a path Cursor wrote on the machine that owns the
    transcripts is found here when it is not reachable as written."""
    global _volumes_cache
    if _volumes_cache is None:
        try:
            names = sorted(os.listdir("/Volumes"))
        except OSError:
            names = []
        _volumes_cache = [
            os.path.join("/Volumes", name)
            for name in names
            if os.path.isdir(os.path.join("/Volumes", name))
        ]
    return _volumes_cache


def _existing(path):
    """The path as written, or the same path under a mounted volume; '' when
    neither exists. os.path.exists() only: no file is opened."""
    for candidate in [path] + [volume + path for volume in _volumes()]:
        if os.path.exists(candidate):
            return candidate
    return ""


def _reference_dir(token, allow_parent):
    """The directory one reference points at: a directory is itself, a file is
    the directory holding it. With allow_parent, a path that no longer exists
    falls back to its parent directory when that still exists; a token whose
    last component holds whitespace is prose, not a path, and never does."""
    if len([part for part in token.split("/") if part]) < MIN_PARTS:
        return ""
    found = _existing(token)
    if found:
        return os.path.realpath(found if os.path.isdir(found) else os.path.dirname(found))
    if not allow_parent or any(char.isspace() for char in os.path.basename(token)):
        return ""
    parent = os.path.dirname(token)
    if parent and parent != token:
        found = _existing(parent)
        if found and os.path.isdir(found):
            return os.path.realpath(found)
    return ""


def _reference_chunks(text):
    """The text of every "@/…" reference in one message, one chunk per reference."""
    starts = [match.start() for match in REFERENCE.finditer(text)]
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else len(text)
        chunk = text[start + 1 : end]
        newline = chunk.find("\n")
        if newline >= 0:
            chunk = chunk[:newline]
        yield chunk[:MAX_REFERENCE]


def _reference_tokens(chunk):
    """Candidate paths for one reference, longest first. A path may contain
    spaces, so every boundary is tried until one candidate names something."""
    cuts = {len(chunk)}
    for position, char in enumerate(chunk):
        if char in BOUNDARY:
            cuts.add(position)
    seen = set()
    for cut in sorted(cuts, reverse=True):
        token = LINE_RANGE.sub("", chunk[:cut].rstrip(TRAILING))
        if token and token not in seen:
            seen.add(token)
            yield token


def _resolve_reference(chunk):
    """The directory of one reference: the first candidate that names something
    on disk, else the first candidate whose parent directory still exists."""
    tokens = list(_reference_tokens(chunk))
    for token in tokens:
        found = _reference_dir(token, False)
        if found:
            return found
    for token in tokens:
        found = _reference_dir(token, True)
        if found:
            return found
    return ""


def first_user_text(path):
    """The visible text of the first user message, joined the way the importer
    writes it into a message row; '' when there is none or it cannot be read."""
    try:
        for role, parts in read_messages(path):
            if role == "user":
                return "\n\n".join(parts)
    except (OSError, ValueError):
        return ""
    return ""


def attachment_dir(path):
    """The directory the first user question's @ references point at, or '' when
    the question has none, when none of them can be found on this machine, or
    when they point at more than one directory.

    Only used when the project folder name resolves to nothing: a Cursor window
    opened without a folder (empty-window) and a folder name that is a bare
    timestamp encode no path, and a transcript records no working directory, so
    the paths the user attached are the only evidence left. The transcript is
    read up to its first user message and nothing else; a referenced path is
    only tested for existence."""
    if not isinstance(path, str) or not is_transcript(path):
        return ""
    if path in _attachment_cache:
        return _attachment_cache[path]
    result = ""
    text = first_user_text(path)
    if text:
        found = set()
        for chunk in _reference_chunks(text):
            directory = _resolve_reference(chunk)
            if directory:
                found.add(directory)
        if len(found) == 1:
            result = found.pop()
    _attachment_cache[path] = result
    return result


def target_workspace(path):
    """Where a session from this transcript is written: its original project
    directory when that resolves, its deepest existing parent when that
    directory is gone, the directory its first question's @ references point at
    when the folder name encodes no path, the history index directory
    otherwise."""
    return (
        project_dir(project_name(path))
        or attachment_dir(path)
        or workspace()
    )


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
