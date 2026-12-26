import path from "node:path";
import { readSidecar } from "./private-sidecar.mjs";

// An adapter publishes one atomic snapshot. Only its run pointer selects the
// active attempt. Arrival order and a timestamp from an earlier run cannot.
const snapshotKeys = new Set(["version", "jobs"]);
const jobKeys = new Set(["taskId", "taskCreatedAt", "sessionId", "nodeId", "runId", "updatedAt", "receipts"]);
const receiptKeys = new Set(["runId", "status", "updatedAt"]);
const allowed = (row, keys) => row && typeof row === "object" && !Array.isArray(row) &&
  Object.keys(row).every(key => keys.has(key));
const identifier = id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(id);
const instant = at => typeof at === "string" && at.length === 24 && Number.isFinite(Date.parse(at)) &&
  new Date(at).toISOString() === at;

function currentResult(job) {
  const { nodeId, runId, updatedAt, receipts } = job;
  const unknown = { nodeId, runId, status: "unknown", updatedAt };
  if (!Array.isArray(receipts) || receipts.length > 32) return unknown;
  let latest, ambiguous = false;
  for (const row of receipts) {
    if (row?.runId !== runId) continue;
    if (!allowed(row, receiptKeys) || !instant(row.updatedAt) || row.updatedAt < updatedAt ||
        !["planned", "running", "passed", "failed"].includes(row.status)) return unknown;
    if (!latest || row.updatedAt > latest.updatedAt) {
      latest = row;
      ambiguous = false;
    } else if (row.updatedAt === latest.updatedAt && row.status !== latest.status) ambiguous = true;
  }
  return latest && !ambiguous ? { nodeId, runId, status: latest.status, updatedAt: latest.updatedAt } : unknown;
}

export function readJobReceipts(dir, task) {
  // Native analysis can split one session into multiple cards. Never infer
  // ownership from a session, a title, a workspace or a cached context alone.
  const session = task.primarySessionId || task.sessions?.[0]?.id;
  if (!session || typeof session !== "string" || !task.createdAt) return [];
  let data;
  try { data = readSidecar(path.join(dir, "job-receipts.json"), 256 * 1024); }
  catch { return []; }
  if (!allowed(data, snapshotKeys) || data.version !== 1 || !Array.isArray(data.jobs) || data.jobs.length > 256) return [];
  const nodes = new Map();
  for (const job of data.jobs) {
    if (job?.taskId !== task.id || job.taskCreatedAt !== task.createdAt || job.sessionId !== session || !identifier(job.nodeId)) continue;
    // Ambiguous/malformed declarations must not expose the other (possibly
    // stale) run under that same node.
    const valid = !nodes.has(job.nodeId) && allowed(job, jobKeys) && identifier(job.runId) && instant(job.updatedAt);
    nodes.set(job.nodeId, valid ? currentResult(job) : null);
  }
  return [...nodes.values()].filter(Boolean);
}
