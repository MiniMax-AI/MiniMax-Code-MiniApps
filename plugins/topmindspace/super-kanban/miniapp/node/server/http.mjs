/**
 * Super Kanban — HTTP plumbing and payload validation.

 * Boundary: this module owns the tiny amount of generic protocol logic the host
 * service needs (JSON responses, bounded body reads, error taxonomy, id/payload
 * validation). It has no dependency on the board state, session source or store,
 * which is what makes it unit-testable without a running DSH web server.
 *
 * Errors are plain `Error`s carrying a `code` used by `classifyError`:
 *   invalid-input → 400, not-found → 404, busy → 409, stopped → 503, else 500.
 */

const DEFAULT_BODY_LIMIT = 1024 * 1024;
const DEFAULT_BODY_TIMEOUT_MS = 30_000;
/** Session/task ids are short opaque tokens; anything longer is not a real id. */
const MAX_ID_LENGTH = 200;

/** Write a JSON response with the plugin's standard no-store headers. */
export function json(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(status === 413 ? { Connection: "close" } : {}),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

/**
 * Read and JSON-parse a request body with hard byte and time limits.
 * Rejects with `code: "invalid-input"` for oversized, stalled or malformed bodies.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {{limit?: number, timeoutMs?: number, keepSocketOnLimit?: boolean, allowBom?: boolean, onBytes?: (chunk: Buffer) => void}} [options]
 * @returns {Promise<unknown>} parsed JSON ({} for an empty body)
 */
export function readBody(req, { limit = DEFAULT_BODY_LIMIT, timeoutMs = DEFAULT_BODY_TIMEOUT_MS, keepSocketOnLimit = false, allowBom = false, onBytes } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    let timer = null;

    const settle = (fn) => (value) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      chunks.length = 0;
      fn(value);
    };
    const fail = (error) => settle(reject)(error);
    const succeed = (value) => settle(resolve)(value);
    const tooLarge = () => Object.assign(new Error("request-too-large"), { code: "invalid-input" });
    const invalidJson = () => Object.assign(new Error("invalid-json"), { code: "invalid-input" });
    const destroy = () => {
      try {
        req.destroy?.();
      } catch {
        /* already gone */
      }
    };

    // A stalled owner request must not pin memory forever (slowloris-style).
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        fail(Object.assign(new Error("request-timeout"), { code: "invalid-input" }));
        destroy();
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }

    req.on("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        fail(tooLarge());
        // File uploads need the socket alive long enough to return a useful 413.
        // The settled data listener discards the remainder without retaining it.
        if (!keepSocketOnLimit) destroy();
        return;
      }
      onBytes?.(buf);
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      try {
        const text = chunks.length ? Buffer.concat(chunks, size).toString("utf8") : "";
        succeed(chunks.length ? JSON.parse(allowBom && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) : {});
      } catch {
        fail(invalidJson());
      }
    });
    req.on("error", (error) => fail(Object.assign(error || new Error("request-error"), { code: "invalid-input" })));
    req.once("close", () => fail(badRequest("request-closed")));
    if (req.destroyed) fail(badRequest("request-closed"));
  });
}

/** An `invalid-input` (HTTP 400) error. */
export function badRequest(message) {
  return Object.assign(new Error(message), { code: "invalid-input" });
}

/** A `not-found` (HTTP 404) error. */
export function notFound(message) {
  return Object.assign(new Error(message), { code: "not-found" });
}

/** A `busy` (HTTP 409) error, used when a scan is already running. */
export function conflict(message) {
  return Object.assign(new Error(message), { code: "busy" });
}

// SQLITE_FULL (13, including extended codes) and the filesystem equivalents.
// A failed restore point wraps the original I/O error once.
export function isStorageFull(error) {
  const full = e => e?.code === "ENOSPC" || e?.code === "EDQUOT" ||
    (e?.code === "ERR_SQLITE_ERROR" && (e.errcode & 255) === 13);
  return full(error) || full(error?.cause);
}

/** Map an operation error to its HTTP status. */
export function classifyError(error) {
  const code = error?.code || "internal";
  if (isStorageFull(error)) return 503;
  if (code === "invalid-input") return 400;
  if (code === "pairing-forbidden") return 403;
  if (code === "backup-too-large" || code === "archive-too-large") return 413;
  if (code === "not-found") return 404;
  if (code === "busy" || code === "revision-conflict" || code === "storage-conflict" || code === "route-changed") return 409;
  if (code === "stopped" || code === "storage-busy" || code === "storage-unavailable" || code === "cache-unavailable" || code === "session-read-busy" || code === "session-read-unavailable") return 503;
  return 500;
}

/** Keep the UTF-16 limit including the ellipsis, without splitting a surrogate pair. */
export function clipText(value, max) {
  if (typeof value !== "string" || !Number.isFinite(max) || max <= 0) return "";
  if (value.length <= max) return value;
  return value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** True when every array item is a string (empty array included). */
export function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// Shared by request paths, JSON commands and on-disk session indexes.
export function validSessionId(value, maxLength = MAX_ID_LENGTH) {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength &&
    !/[/\\\p{Cc}]/u.test(value) && value !== "." && value !== ".." &&
    value !== "prototype" && !Object.hasOwn(Object.prototype, value);
}

/**
 * Decode one path segment into an opaque id.
 * Returns null (→ 400) for malformed percent-encoding, over-long values and
 * path separators, so ids can never smuggle a filesystem path into a lookup.
 *
 * @param {string} raw raw (still percent-encoded) route segment
 * @param {{maxLength?: number}} [options]
 * @returns {string|null}
 */
export function decodeId(raw, { maxLength = MAX_ID_LENGTH } = {}) {
  if (typeof raw !== "string") return null;
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return validSessionId(decoded, maxLength) ? decoded : null;
}
