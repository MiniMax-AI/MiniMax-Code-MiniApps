import { createHash } from "node:crypto";

function etagMatches(headerValue, etag) {
  if (typeof headerValue !== "string" || !headerValue.trim()) return false;
  if (headerValue.trim() === "*") return true;
  // If-None-Match uses weak comparison. The generated opaque tag is
  // quoted base64url, so a comma can never occur inside a matching tag.
  const strong = etag.slice(2);
  return headerValue.split(",").some((part) => {
    const candidate = part.trim();
    return candidate === etag || candidate === strong;
  });
}

// Only remember recent validators per language (bounded to 2 entries).
// Time-sensitive counters, model availability and workspace discovery still run
// on every poll. Never cache a scan in progress.
export function createBoardResponse() {
  const cacheByLang = new Map();
  return (req, res, { tasks, metadata, casual, projection, language, scanning }) => {
    const metadataJson = JSON.stringify(metadata);
    const snap = typeof projection.snapshot === "function" ? projection.snapshot() : projection;
    const key = scanning ? null : JSON.stringify([
      language, snap.revision(),
      tasks.map((task) => [task.id, task.updatedAt, casual.has(task.id)]),
    ]);
    const requestedTag = req.headers?.["if-none-match"];
    const headers = { "Cache-Control": "no-store", Vary: "X-Super-Kanban-Locale" };
    const previous = key === null ? null : cacheByLang.get(language);
    if (key !== null && previous?.tasks === tasks && previous.metadataJson === metadataJson && previous.key === key && etagMatches(requestedTag, previous.etag)) {
      res.writeHead(304, { ...headers, ETag: previous.etag });
      res.end();
      return;
    }
    const projected = snap.tasks(tasks).map((task) => casual.has(task.id) ? { ...task, casualConversation: true } : task);
    const tasksField = '"tasks":' + JSON.stringify(projected);
    const body = metadataJson.length > 2
      ? metadataJson.slice(0, -1) + "," + tasksField + "}"
      : "{" + tasksField + "}";
    const etag = 'W/"' + createHash("sha256").update(body).digest("base64url") + '"';
    if (key === null) {
      cacheByLang.delete(language);
    } else {
      cacheByLang.delete(language);
      cacheByLang.set(language, { key, metadataJson, tasks, etag });
      if (cacheByLang.size > 2) cacheByLang.delete(cacheByLang.keys().next().value);
    }
    if (etagMatches(requestedTag, etag)) {
      res.writeHead(304, { ...headers, ETag: etag });
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, ETag: etag, "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    res.end('{"generatedAt":' + JSON.stringify(new Date().toISOString()) + "," + body.slice(1));
  };
}
