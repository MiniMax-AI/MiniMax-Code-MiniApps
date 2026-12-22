"""Cursor agent transcript reader for the Cursor Session Migration plugin.

Reads <scan directory>/*/agent-transcripts/**/*.jsonl and produces the normalized
items that deepseek_core.convert()/plan()/apply() expect. Python 3.9+, standard
library only. The scan directory is ~/.cursor/projects by default; discover() lists
the transcript directories found under the current user's home directory, and
set_scan_dir() switches to the one the user picked or typed. Nothing outside the
chosen directory is ever opened.

What is kept: the visible text of user and assistant messages only. thinking,
reasoning, tool arguments and tool results are dropped; a tool call leaves at most
one line "（调用了 工具名）". Attachment bytes are never copied. A single visible
text longer than 8000 characters is truncated and marked as truncated. The title is
the first user question without Cursor's wrapper markup, collapsed to one line and
cut to 80 characters; the preview keeps the first user text verbatim.

Where a session is written: the original project directory when the transcript's
Cursor project folder name can be matched to exactly one existing directory on disk
(project_dir), the deepest existing continuous parent when that directory is gone, the
directory the first user question's @ references point at when the folder name encodes
no path at all (attachment_dir), and the history index directory when none of that
resolves. A path that no longer exists here but is held by more than one mounted
volume raises AmbiguousPathError instead of falling back. Only directory
names are read while matching and a referenced path is only tested for existence; no
file inside a project is opened.
"""

import glob
import hashlib
import json
import ntpath
import os
import posixpath
import re
import stat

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


def _root_pattern(root, *parts):
    """The glob pattern for <root>/<parts...>. Only the parts this module adds
    are wildcards: the directory the user chose is escaped, so a name holding
    "[", "]", "*" or "?" can never match a directory nobody picked."""
    return os.path.join(
        glob.escape(os.path.abspath(os.path.expanduser(root))), *parts
    )


def _scan_transcript_paths(root):
    """Every transcript under one root that passes the scan-root boundary
    check (<root>/<project>/agent-transcripts/...). Directory statistics,
    normalize_scan_dir() and the real scan all share this rule."""
    pattern = _root_pattern(root, "*", "agent-transcripts", "**", "*.jsonl")
    return sorted(
        path
        for path in glob.glob(pattern, recursive=True)
        if _inside_scan_root(path, root)
    )


def transcript_count(root):
    return len(_scan_transcript_paths(root))


def project_count(root):
    """Project directories under one root whose real path stays inside it; a
    project directory link pointing outside the chosen root is not counted."""
    pattern = _root_pattern(root, "*", "agent-transcripts")
    return len(
        [
            entry
            for entry in glob.glob(pattern)
            if _inside_scan_root(os.path.join(entry, "probe"), root)
        ]
    )


def _windows_parts(path):
    """(kind, root, tail) of a Windows path, or None when it is not absolute on
    Windows. kind is "drive" (C:\work), "unc" (\\server\share\work) or
    "verbatim" (\\?\C:\work, \\.\pipe). Pure string parsing, so the rules can be
    checked on any platform."""
    if not isinstance(path, str) or not path:
        return None
    text = path.replace("/", "\\")
    if text.startswith("\\\\"):
        parts = text.split("\\")
        if len(parts) < 4 or not parts[2] or not parts[3]:
            return None
        kind = "verbatim" if parts[2] in ("?", ".") else "unc"
        return kind, "\\\\" + parts[2] + "\\" + parts[3], "\\".join(parts[4:])
    if (
        len(text) >= 3
        and text[1] == ":"
        and text[0].isascii()
        and text[0].isalpha()
        and text[2] == "\\"
    ):
        return "drive", text[0].upper() + ":\\", text[3:]
    return None


def _windows_drive_root(root):
    return (
        isinstance(root, str)
        and len(root) == 3
        and root[1] == ":"
        and root[0].isascii()
        and root[0].isalpha()
        and root[2] in "\\/"
    )


def _windows_rebase(root, path, own_root_exists):
    """The Windows candidate for path under another volume root, or ''.

    Conservative on purpose: only a drive path whose own drive is gone is
    re-based onto another drive root, and only when its tail names at least two
    directories. A UNC or verbatim path is never re-based, because dropping its
    server and share would point at an unrelated local directory; a path on a
    drive that is still there is simply gone, not moved."""
    parts = _windows_parts(path)
    if parts is None or parts[0] != "drive":
        return ""
    _, own_root, tail = parts
    if own_root_exists or not _windows_drive_root(root):
        return ""
    if root.replace("/", "\\").lower() == own_root.lower():
        return ""
    if len([part for part in tail.split("\\") if part]) < 2:
        return ""
    return root.rstrip("\\/") + "\\" + tail


def _windows_project_roots():
    """(prefix_segments, real_root) pairs of the Windows roots an encoded
    project folder name may start with.

    On Windows: every mounted drive (the encoded name starts with its letter,
    "C-Users-me-proj") and the UNC root the scan directory itself lives on
    ("\\\\server\\share\\work" -> "server-share-work"); the network is never
    enumerated. Everywhere else this is empty and the module keeps its POSIX
    roots. It is a separate read-only hook so tests on any platform can stand
    in fake roots for the Windows name rules."""
    if os.name != "nt":
        return []
    roots = []
    for root in volume_roots():
        if _windows_drive_root(root):
            roots.append(([root[0].upper()], root))
    parts = _windows_parts(scan_root())
    if parts is not None and parts[0] == "unc":
        server, share = parts[1].lstrip("\\").split("\\", 1)
        roots.append(([server, share], parts[1] + "\\"))
    return roots


def is_absolute_path(path):
    """Absolute-path test adapted to this platform.

    POSIX: os.path.isabs. Windows: a drive path (C:\\work), a UNC path
    (\\\\server\\share\\work) or a verbatim path (\\\\?\\C:\\work). A path that is
    only rooted (\\work) or written for another platform (/Users/me) is not
    absolute here: it cannot be repaired on this machine, so nothing about it
    is decided."""
    if not isinstance(path, str) or not path:
        return False
    if os.name == "nt":
        return _windows_parts(path) is not None
    return os.path.isabs(path)


def same_directory(first, second):
    """True when both paths stand for the same directory on this machine.

    POSIX compares (st_dev, st_ino), so two volume paths to one directory are
    the same directory. On Windows two paths count as the same directory only
    when os.path.samefile succeeds; otherwise they are distinct.
    """
    if not isinstance(first, str) or not isinstance(second, str):
        return False
    if os.name == "nt":
        try:
            return os.path.samefile(first, second)
        except OSError:
            return False
    try:
        one, two = os.stat(first), os.stat(second)
    except OSError:
        return False
    return (one.st_dev, one.st_ino) == (two.st_dev, two.st_ino)


def directory_key(path):
    """Identity of an existing directory, or None when it is not a directory.

    POSIX uses (st_dev, st_ino), so one directory reached through two volume
    paths has one key. Windows resolves the path to its real (case-folded)
    name; same_directory() stays the stricter test there.
    """
    if not is_absolute_path(path):
        return None
    if not os.path.isdir(path):
        return None
    if os.name == "nt":
        try:
            resolved = os.path.realpath(path)
        except OSError:
            return None
        return ("win", os.path.normcase(resolved))
    try:
        info = os.stat(path)
    except OSError:
        return None
    if not stat.S_ISDIR(info.st_mode):
        return None
    return (info.st_dev, info.st_ino)


class AmbiguousPathError(ValueError):
    """A path exists at more than one distinct location on this machine (for
    example as the same path under two mounted volumes), so no single directory
    can be chosen for it. Subclasses ValueError so every existing caller's
    per-entry error handling reports it instead of falling back silently."""

    def __init__(self, path, candidates):
        self.path = path
        self.candidates = list(candidates)
        super().__init__("路径在多个卷上同时存在，无法确定工作目录：" + str(path))


_volume_roots_cache = None


def volume_roots():
    """Roots of the volumes another machine's path may now live on.

    macOS: the entries of /Volumes. Windows: the drive roots that exist; the
    network is never enumerated, and a UNC path is only ever looked for under
    the share root it names itself, which is the path as written.
    """
    global _volume_roots_cache
    if os.name == "nt":
        return [
            letter + ":\\"
            for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
            if os.path.isdir(letter + ":\\")
        ]
    if _volume_roots_cache is None:
        try:
            names = sorted(os.listdir("/Volumes"))
        except OSError:
            names = []
        _volume_roots_cache = [
            os.path.join("/Volumes", name)
            for name in names
            if os.path.isdir(os.path.join("/Volumes", name))
        ]
    return _volume_roots_cache


def _posix_volume_tail(path):
    """(mount point, tail) when path already names a path below its own
    /Volumes/<name> mount point, else None. A renamed volume keeps its
    contents, so only the part below the old mount point is looked for."""
    parts = path.split("/")
    if len(parts) < 4 or parts[0] != "" or parts[1] != "Volumes" or not parts[2]:
        return None
    return "/Volumes/" + parts[2], "/".join(parts[3:])


def _volume_candidate(root, path):
    """The same path under another volume root, or '' when it cannot be formed.

    A path that starts at the system root keeps its whole path under the
    candidate root. A path that already names a mount point is re-based by its
    part below that mount point, because an old volume that was renamed still
    holds the same directories; a path whose own volume is still mounted is
    simply missing there and is never looked for on another volume."""
    if os.name == "nt":
        parts = _windows_parts(path)
        own = parts[1] if parts else ""
        return _windows_rebase(root, path, bool(own) and os.path.isdir(own))
    if not isinstance(root, str) or not root or not is_absolute_path(path):
        return ""
    mount = _posix_volume_tail(path)
    if mount is None:
        return root.rstrip("/") + path
    point, tail = mount
    if os.path.isdir(point) or len([part for part in tail.split("/") if part]) < 2:
        return ""
    return root.rstrip("/") + "/" + tail


def volume_candidates(path):
    """Existing paths that name the same location as path, in order: path as
    written first, then the same path under every volume root. Existing
    candidates are de-duplicated by directory identity (st_dev, st_ino on
    POSIX; os.path.samefile on Windows)."""
    if not isinstance(path, str) or not path:
        return []
    raw = [path]
    if is_absolute_path(path):
        for root in volume_roots():
            candidate = _volume_candidate(root, path)
            if candidate and candidate not in raw:
                raw.append(candidate)
    result = []
    for candidate in raw:
        try:
            if not os.path.exists(candidate):
                continue
        except OSError:
            continue
        if any(same_directory(candidate, kept) for kept in result):
            continue
        result.append(candidate)
    return result


def volume_resolution(path):
    """(resolved, state) for path, keeping "not found" and "several distinct
    locations" apart: ("<path>", "found") when path exists as written or at
    exactly one mounted volume, ("", "missing") when no candidate exists, and
    ("", "ambiguous") when path does not exist here and more than one distinct
    volume holds it.

    A path that exists as written is never ambiguous: it names that directory,
    and only a path that has to be relocated can be in doubt. This matches
    unique_volume_path() and cursor_relocate, which both decide a relocation
    only for a path that no longer exists here. Ambiguity is never folded into
    "missing", so callers can refuse to fall back to a parent directory or the
    history index."""
    if not isinstance(path, str) or not path:
        return "", "missing"
    if os.path.exists(path):
        return path, "found"
    candidates = volume_candidates(path)
    if len(candidates) == 1:
        return candidates[0], "found"
    if not candidates:
        return "", "missing"
    return "", "ambiguous"


def unique_volume_path(path):
    """The path as written when it exists, otherwise the single de-duplicated
    volume candidate; '' when none exists or when several distinct volumes do.
    volume_resolution() tells the two empty cases apart."""
    if not isinstance(path, str) or not path:
        return ""
    if os.path.exists(path):
        return path
    candidates = volume_candidates(path)
    if len(candidates) == 1:
        return candidates[0]
    return ""


def _home_dirs():
    """The home directory of the user running this, and nothing else.

    Discovery used to walk /Users and the Users directory of every mounted
    volume and report the transcripts of every other account on the machine.
    Only the current user's home directory is looked at now: another account's
    or another volume's transcripts are never counted, listed or opened.
    A directory the user wants is still chosen with --scan-dir."""
    return [os.path.expanduser("~")]


def describe(root):
    """Counts for one transcript directory; no transcript file is opened."""
    return {
        "path": os.path.abspath(root),
        "realPath": os.path.realpath(root),
        "projects": project_count(root),
        "transcripts": transcript_count(root),
    }


def discover():
    """Transcript directories under the current user's home directory, the default
    one first. Only directory listings are read; no transcript file is opened. One
    directory that can be reached through two volume paths is listed once."""
    found = []
    roots = []

    def add(root):
        if not os.path.isdir(root) or any(same_directory(root, other) for other in roots):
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


def _fold_ci(fold):
    """The Windows reading: encoded segments and directory names compare
    case-insensitively."""

    def folded(name):
        return fold(name).lower()

    return folded


def _project_roots():
    """(prefix, root, ignore_case) for every place an encoded path may start.

    POSIX: the filesystem root and every mounted volume above the scan root,
    no prefix, case-sensitive names. Windows: each known drive or UNC root,
    whose prefix (drive letter, or server and share) is cut off the folder
    name before matching and is never looked for as a subdirectory."""
    windows = _windows_project_roots()
    if windows:
        return [(prefix, root, True) for prefix, root in windows]
    if os.name == "nt":
        return []
    return [([], root, False) for root in _roots()]


def _root_specs(segments):
    """(root, remaining_segments, strict_fold, relaxed_fold, consumed_prefix)
    for every root whose encoded prefix matches the start of segments."""
    specs = []
    for prefix, root, ignore_case in _project_roots():
        if len(segments) <= len(prefix):
            continue
        if ignore_case:
            if [part.lower() for part in segments[: len(prefix)]] != [
                part.lower() for part in prefix
            ]:
                continue
            remaining = [part.lower() for part in segments[len(prefix):]]
            specs.append(
                (
                    root,
                    remaining,
                    _fold_ci(_fold_plain),
                    _fold_ci(_fold),
                    len(prefix),
                )
            )
        elif not prefix:
            specs.append((root, segments, _fold_plain, _fold, 0))
    return specs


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


def _match_loose(
    base, segments, index, found, budget, state, fold=_fold, consumed=0
):
    """_match() that stops at the deepest continuous prefix of segments when the
    next segment matches no directory below base. Once a segment cannot be
    matched, every remaining segment counts as skipped and no later segment is
    looked for under base, so a deleted middle directory can never lead to an
    unrelated sibling directory that shares a later segment's name. found maps
    a directory to the fewest skipped segments that reach it; state records
    whether the visit budget ran out, because a truncated search cannot prove
    that a match is the only one."""
    if index == len(segments):
        if len(segments) + consumed >= MIN_CONSUMED:
            key = os.path.realpath(base)
            if 0 < found.get(key, MAX_SKIPS + 1):
                found[key] = 0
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
    matched = False
    for name in names:
        child = os.path.join(base, name)
        if not os.path.isdir(child):
            continue
        folded = fold(name)
        for end in range(index + 1, limit + 1):
            if folded == "-".join(segments[index:end]):
                matched = True
                _match_loose(
                    child, segments, end, found, budget, state, fold, consumed
                )
    # The first segment always names a directory below a root: skipping it would
    # let any name match any path. A segment that matches nothing ends the walk
    # here, so the fallback is always a continuous prefix of the original path.
    if not matched and index > 0:
        remaining = len(segments) - index
        if remaining <= MAX_SKIPS and index + consumed >= MIN_CONSUMED:
            key = os.path.realpath(base)
            if remaining < found.get(key, MAX_SKIPS + 1):
                found[key] = remaining


def _exact(specs, relaxed):
    """Every directory that matches all segments, and whether the visit budget
    ran out, which makes the answer unreliable."""
    found = set()
    budget = [MAX_VISITED]
    for root, remaining, strict_fold, relaxed_fold, _ in specs:
        fold = relaxed_fold if relaxed else strict_fold
        _match(root, remaining, 0, found, budget, fold)
    return found, budget[0] < 0


def _deepest_parent(specs):
    """The deepest existing directory a name still reaches through a continuous
    prefix of its segments; '' unless exactly one directory is reached with the
    fewest skipped segments."""
    found = {}
    budget = [MAX_VISITED_LOOSE]
    state = {"exhausted": False}
    for root, remaining, _, relaxed_fold, consumed in specs:
        _match_loose(
            root, remaining, 0, found, budget, state, relaxed_fold, consumed
        )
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
    3. only when neither matched anything: the walk stops at the deepest
       continuous prefix of the original path whose directories all exist, and
       that directory wins when it is the only one. A project whose directory is
       gone therefore lands in its deepest existing continuous parent instead of
       an unrelated sibling project or the history index.

    On Windows the drive letter (or UNC server and share) is the root prefix:
    it is cut off before matching and names compare case-insensitively.
    """
    if not name:
        return ""
    if name in _project_cache:
        return _project_cache[name]
    segments = [part for part in name.split("-") if part]
    result = ""
    if segments:
        specs = _root_specs(segments)
        strict, strict_cut = _exact(specs, False)
        if len(strict) == 1:
            result = strict.pop()
        elif not strict_cut:
            relaxed, relaxed_cut = _exact(specs, True)
            if len(relaxed) == 1:
                result = relaxed.pop()
            elif not strict and not relaxed and not relaxed_cut:
                result = _deepest_parent(specs)
    _project_cache[name] = result
    return result


# --- @ references in the first user question --------------------------------
# Cursor writes an attached path as "@/absolute/path" inside <user_query>; on
# Windows the same reference is a drive path ("@C:\work\proj") or a UNC path
# ("@\\server\share\proj"). A reference ends at whitespace, at the next
# reference or at punctuation that never belongs to a path; ASCII punctuation
# stays, because paths contain ".", "," and ":". The ":L12-L20" line range
# Cursor appends to a file reference is removed before the path is looked up.
REFERENCE = re.compile(r"@(?:/|[A-Za-z]:[\\/]|\\\\)")
LINE_RANGE = re.compile(r":L\d+(?:-L\d+)?$")
BOUNDARY = set(" \t，。、；：！？）」』】》\"'`)]}>;|&")
TRAILING = ".,;:!?\"'`)]}>"
MAX_REFERENCE = 300
MIN_PARTS = 3
_attachment_cache = {}


def _existing(path):
    """The path as written, or the single mounted-volume path that holds it;
    '' when it does not exist. Raises AmbiguousPathError when several distinct
    volumes hold it, so no caller falls back to a parent or the index."""
    resolved, state = volume_resolution(path)
    if state == "ambiguous":
        raise AmbiguousPathError(path, volume_candidates(path))
    return resolved


def _token_module(token):
    """The path module that spells this token: ntpath for a Windows path
    (drive, UNC or verbatim), posixpath otherwise. Pure string rules, so a
    Windows reference is parsed the same way on every machine."""
    return ntpath if _windows_parts(token) else posixpath


def _reference_parts(token):
    """The non-empty components of a reference path."""
    if _token_module(token) is ntpath:
        return [part for part in token.replace("/", "\\").split("\\") if part]
    return [part for part in token.split("/") if part]


def _reference_parent(token):
    """The parent directory of a reference path, spelled the way the path
    itself is spelled."""
    return _token_module(token).dirname(token)


def _reference_dir(token, allow_parent):
    """The directory one reference points at: a directory is itself, a file is
    the directory holding it. With allow_parent, a path that no longer exists
    falls back to its parent directory when that still exists; a token whose
    last component holds whitespace is prose, not a path, and never does. An
    ambiguous token raises AmbiguousPathError before any parent fallback."""
    module = _token_module(token)
    if len(_reference_parts(token)) < MIN_PARTS:
        return ""
    found = _existing(token)
    if found:
        return os.path.realpath(found if os.path.isdir(found) else os.path.dirname(found))
    if not allow_parent or any(char.isspace() for char in module.basename(token)):
        return ""
    parent = _reference_parent(token)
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
    on disk, else the first candidate whose parent directory still exists. An
    ambiguous candidate raises immediately instead of trying shorter ones."""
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


def attachment_dir_text(text):
    """The directory the @ references in one user text point at, or '' when
    there are none, none can be found on this machine, or they point at more
    than one directory. Raises AmbiguousPathError when a reference exists under
    more than one volume."""
    if not text:
        return ""
    found = set()
    for chunk in _reference_chunks(text):
        directory = _resolve_reference(chunk)
        if directory:
            found.add(directory)
    return found.pop() if len(found) == 1 else ""


def attachment_dir(path):
    """The directory the first user question's @ references point at, or '' when
    the question has none, when none of them can be found on this machine, or
    when they point at more than one directory. Raises AmbiguousPathError when
    a reference exists under more than one volume; that is never cached.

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
    result = attachment_dir_text(first_user_text(path))
    _attachment_cache[path] = result
    return result


def target_workspace(path):
    """Where a session from this transcript is written: its original project
    directory when that resolves, its deepest existing continuous parent when
    that directory is gone, the directory its first question's @ references
    point at when the folder name encodes no path, the history index directory
    otherwise. An ambiguous @ reference raises AmbiguousPathError instead of
    falling back to the history index."""
    return (
        project_dir(project_name(path))
        or attachment_dir(path)
        or workspace()
    )


def _inside_scan_root(path, root=None):
    """True when path lies under root in the transcript layout
    (<root>/<project>/agent-transcripts/...). root defaults to the scan root;
    only the directory the user chose counts, so nothing matched elsewhere is
    ever opened.

    Both sides are resolved with realpath first: a directory link inside the
    root that points somewhere else on the machine would otherwise make a path
    outside the chosen directory look like it lies inside it."""
    absolute = os.path.realpath(os.path.expanduser(path))
    base = os.path.realpath(
        os.path.expanduser(scan_root() if root is None else root)
    )
    if not absolute.startswith(base + os.sep):
        return False
    parts = os.path.relpath(absolute, base).split(os.sep)
    return len(parts) >= 3 and parts[1] == "agent-transcripts"


def transcript_files(root=None):
    """Every transcript under root (the scan root by default), in a stable
    order. The root is escaped in the pattern and every match is checked again,
    so a directory the user did not choose can neither be listed nor opened."""
    return _scan_transcript_paths(scan_root() if root is None else root)


def is_transcript(path):
    """True only for a real file inside <scan root>/<project>/agent-transcripts/."""
    absolute = os.path.abspath(os.path.expanduser(path))
    if not absolute.endswith(".jsonl") or not _inside_scan_root(absolute):
        return False
    return os.path.isfile(absolute) and not os.path.islink(absolute)


def source_id(path):
    return os.path.splitext(os.path.basename(path))[0]


def project_name(path):
    """原 Cursor 工程目录名；只作为列表里的标签。

    扫描根内的转录只按相对扫描根的布局
    （<root>/<project>/agent-transcripts/...）取第一层工程目录，扫描根自身或
    祖先目录名不参与解析；扫描根之外的历史来源路径从末尾反向定位最近的
    agent-transcripts，按 <...>/<project>/agent-transcripts/<会话>/<文件>.jsonl
    的布局取上一级目录。无法证明布局时返回空字符串，绝不猜。路径与扫描根都先
    取 realpath，避免软链接让两侧的比较失真。
    """
    absolute = os.path.realpath(os.path.expanduser(path))
    root = os.path.realpath(os.path.expanduser(scan_root()))
    if absolute.startswith(root + os.sep):
        parts = os.path.relpath(absolute, root).split(os.sep)
        if len(parts) >= 3 and parts[1] == "agent-transcripts":
            project = parts[0]
            if project not in ("", os.curdir, os.pardir):
                return project
        return ""
    if not absolute.endswith(".jsonl"):
        return ""
    parts = absolute.split(os.sep)
    for index in range(len(parts) - 1, -1, -1):
        if parts[index] != "agent-transcripts":
            continue
        if index >= 1 and index <= len(parts) - 3:
            project = parts[index - 1]
            if project not in ("", os.curdir, os.pardir):
                return project
        return ""
    return ""


def _file_times_from(info):
    created = getattr(info, "st_birthtime", None) or info.st_ctime
    return int(created * 1000), int(info.st_mtime * 1000)


def file_times(path):
    """File times in Unix milliseconds: birth time when the platform has it."""
    return _file_times_from(os.stat(path))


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


STATS_KEYS = ("kept", "skipped", "dropped", "tools", "unknown", "truncated")


def init_stats(stats=None):
    if stats is None:
        stats = {}
    for key in STATS_KEYS:
        stats.setdefault(key, 0)
    return stats


def parse_message_line(line, stats):
    """One (role, visible text parts) pair from one transcript line, or None."""
    line = line.strip()
    if not line:
        return None
    try:
        row = json.loads(line)
    except ValueError:
        stats["skipped"] += 1
        return None
    if not isinstance(row, dict):
        stats["skipped"] += 1
        return None
    message = row.get("message")
    role = row.get("role")
    if role not in ROLES and isinstance(message, dict):
        role = message.get("role")
    if role not in ROLES or not isinstance(message, dict):
        stats["skipped"] += 1
        return None
    parts = visible_parts(message.get("content"), stats)
    if not parts:
        stats["skipped"] += 1
        return None
    stats["kept"] += 1
    return role, parts


def read_messages(path, stats=None):
    """Yield (role, visible text parts) for every retained message, in file order."""
    stats = init_stats(stats)
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            parsed = parse_message_line(line, stats)
            if parsed is not None:
                yield parsed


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
    """The normalized item for deepseek_core: one session, text-only parts.

    The bytes are read in one streaming pass, so the parsed messages, the
    attachment lookup and the fingerprint all describe the same snapshot.
    (st_size, st_mtime_ns) are checked before and after the read; a file that
    changed meanwhile is refused so the preview can be retried.
    """
    stats = init_stats({})
    messages = []
    first_user = None
    title = ""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        before = os.fstat(handle.fileno())
        path_before = os.stat(path)
        if (before.st_dev, before.st_ino) != (
            path_before.st_dev,
            path_before.st_ino,
        ):
            raise ValueError("源文件在读取前被替换，请重新预览")
        created, updated = _file_times_from(path_before)
        index = 0
        for raw in handle:
            digest.update(raw)
            parsed = parse_message_line(
                raw.decode("utf-8", errors="replace"), stats
            )
            if parsed is None:
                continue
            role, parts = parsed
            index += 1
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
        after = os.fstat(handle.fileno())
        path_after = os.stat(path)
    before_size = (before.st_size, before.st_mtime_ns)
    if (
        before_size != (after.st_size, after.st_mtime_ns)
        or before_size != (path_after.st_size, path_after.st_mtime_ns)
        or before_size != (path_before.st_size, path_before.st_mtime_ns)
    ):
        raise ValueError("源文件在读取过程中发生变化，请重新预览")
    identifiers = [message["id"] for message in messages]
    warnings = []
    if stats.get("truncated"):
        warnings.append("有 %d 段文字超过 %d 字，已截断并注明" % (stats["truncated"], MAX_TEXT))
    if stats.get("dropped"):
        warnings.append("已丢弃 %d 段 thinking/reasoning/工具输出" % stats["dropped"])
    if stats.get("unknown"):
        warnings.append("已忽略 %d 段非文本内容，未复制附件" % stats["unknown"])
    directory = project_dir(project_name(path))
    if not directory:
        directory = attachment_dir_text(first_user) if is_transcript(path) else ""
    if not directory:
        directory = workspace()
    return {
        "session": {
            "id": source_id(path),
            "time_created": created,
            "time_updated": updated,
            "title": title or EMPTY_TITLE,
            "directory": directory,
            "importedFrom": os.path.abspath(path),
        },
        "messages": messages,
        "histories": {"display": identifiers, "active": identifiers},
        "fingerprint": digest.hexdigest(),
        "warnings": warnings,
        "desktop": None,
    }
