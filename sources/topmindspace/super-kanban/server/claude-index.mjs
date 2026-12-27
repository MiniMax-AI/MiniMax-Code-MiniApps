// Bounded JSONL metadata reader. Called only in the local-source worker.
import fs from "node:fs";
import path from "node:path";
import { indexDirectory, SOURCE_LIMIT, folderBatchSize, matchesIndexFolder } from "./source-records.mjs";

function readFull(fd, buffer, length, pos) {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buffer, total, length - total, pos + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

function readClaudeRecord(file, id, titleDirectory) {
  // O_NOFOLLOW also guards a file swapped for a symlink after readdir.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("incompatible");
    const size = stat.size;
    const windowSize = 64 * 1024;
    function readWindow(start, end, originWindow = false, known = {}) {
      // Include the preceding newline so an arbitrary window boundary never creates a record.
      const offset = Math.max(0, start - 1);
      const bytes = Buffer.alloc(end - offset);
      const length = readFull(fd, bytes, bytes.length, offset);
      let first = 0, last = length;
      if (start > 0) {
        first = bytes.subarray(0, length).indexOf(10);
        if (first < 0) return {};
        first++;
      }
      if (offset + length < size) last = bytes.subarray(0, length).lastIndexOf(10);
      const record = { ...known };
      if (first >= last) return record;
      // Search raw bytes before decoding. Even a large single message in
      // the extended prefix should not become a second 4 MiB string.
      for (let cursor = first; cursor < last;) {
        const newline = bytes.indexOf(10, cursor);
        const line = bytes.subarray(cursor, newline < 0 ? last : Math.min(newline, last));
        cursor += line.length + 1;
        if (record.cwd && !line.includes('"custom-title"') && !line.includes('"ai-title"')) continue;
        let row;
        try { row = JSON.parse(line.toString("utf8")); } catch { continue; }
        if (!row || row.isSidechain || (row.sessionId && row.sessionId !== id)) continue;
        if (!record.cwd && row.sessionId === id) record.cwd = indexDirectory(row.cwd);
        // Slugs are deliberately lossy (including Unicode). Once the first
        // verified cwd is foreign, do not collect a title or inspect its tail.
        if (record.cwd && (!titleDirectory || (originWindow && record.cwd !== titleDirectory))) break;
        if (titleDirectory && row.type === "custom-title" && typeof row.customTitle === "string") record.title = row.customTitle.trim();
        if (titleDirectory && row.type === "ai-title" && typeof row.aiTitle === "string") record.aiTitle = row.aiTitle.trim();
      }
      return record;
    }
    let headEnd = Math.min(size, windowSize);
    const prefixEnd = Math.min(size, 4 * 1024 * 1024);
    let head = readWindow(0, headEnd, true);
    if (!head.cwd && headEnd < prefixEnd) {
      head = readWindow(0, prefixEnd, true);
      headEnd = prefixEnd;
    }
    // Only a contiguous prefix can prove the first main cwd; a later cd in
    // the tail must not assign an unreadable origin to a different project.
    if (!head.cwd || head.cwd !== titleDirectory) return { cwd: head.cwd };
    const tail = headEnd < size ? readWindow(size - windowSize, size, false, { cwd: head.cwd }) : {};
    // A generated title at either end must not hide a user's rename in
    // the bounded prefix. The latest explicit rename always wins.
    if (headEnd < prefixEnd && !tail.title) {
      head = readWindow(0, prefixEnd, true, head);
    }
    const title = tail.title || head.title || tail.aiTitle || head.aiTitle;
    return { cwd: head.cwd, title: title || "Claude Code · " + id.slice(0, 8), titleFallback: !title };
  } finally { fs.closeSync(fd); }
}

const claudeFolder = directory => directory.replace(/[^a-zA-Z0-9]/g, "-");

export function claudeRows(home, env, directory, since, until, linkedIds, matchOnly, page, includeId, matchesText, partial) {
  // Only aggregate discovery may skip a denied folder. A linked-ID refresh
  // can salvage individual verified files, never a denied directory/root.
  const noteDenied = (error, folder = false) => {
    if (!partial || (folder && !partial.folders) || !["EACCES", "EPERM"].includes(error.code)) return false;
    partial.denied = true;
    return true;
  };
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects");
  const folders = directory ? [claudeFolder(directory)] :
    fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (directory) fs.accessSync(root, fs.constants.R_OK);
  const rows = [], dirs = new Map();
  for (const name of folders) {
    const folder = path.join(root, name);
    try {
      if (!fs.lstatSync(folder).isDirectory()) continue;
      const files = [];
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.jsonl$/i.test(entry.name)) continue;
        const id = entry.name.slice(0,-6);
        // Membership is known from the filename. Do not stat or open a
        // transcript whose identity already excludes it from this request.
        if ((linkedIds && !linkedIds.has(id)) || !includeId(id)) continue;
        const file = path.join(folder, entry.name);
        try {
          const stat = fs.lstatSync(file);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const at = Math.floor(stat.mtimeMs);
          if (at >= since && at <= until) files.push({ file, id, at });
        } catch (error) { if (error.code !== "ENOENT" && !noteDenied(error)) throw error; }
      }
      files.sort((a,b) => b.at - a.at || a.id.localeCompare(b.id));
      for (const { file, id, at } of files) {
        try {
          const record = readClaudeRecord(file, id, matchOnly ? null : directory);
          if (!record.cwd || (directory ? record.cwd !== directory : claudeFolder(record.cwd) !== name)) continue;
          if (matchOnly) return [{ id }];
          if (directory) {
            if (!matchesText(id, record.title, record.titleFallback)) continue;
            rows.push({ id, at, title: record.title, titleFallback: record.titleFallback });
            if (!linkedIds && rows.length > (page?.offset || 0) + SOURCE_LIMIT) break;
          } else if (matchesIndexFolder(page, String(page?.query || "").toLowerCase(), record.cwd)) {
            dirs.set(record.cwd, Math.max(dirs.get(record.cwd) || 0, at));
          }
        } catch (error) { if (!["ENOENT", "ELOOP"].includes(error.code) && !noteDenied(error)) throw error; }
      }
    } catch (error) { if (error.code !== "ENOENT" && !noteDenied(error, true)) throw error; }
  }
  const items = directory ? rows : [...dirs].map(([directory, at]) => ({ directory, at }));
  const offset = page?.offset || 0;
  return items.sort((a, b) => b.at - a.at || (a.id || a.directory).localeCompare(b.id || b.directory))
    .slice(offset, linkedIds ? undefined : offset + (directory ? SOURCE_LIMIT : folderBatchSize(page)) + 1);
}
