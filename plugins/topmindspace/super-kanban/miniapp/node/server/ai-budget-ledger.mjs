// The main board may not be persisted until a model finishes. This journal
// records only the local calendar day and reserved logical calls, never model
// input, output, credentials or session identifiers.
import fs from "node:fs";

export function budgetStorageError(cause) {
  return Object.assign(new Error("budget-storage", { cause }), { code: "budget-storage" });
}

export function createAiBudgetLedger({ file, write }) {
  function read() {
    let fd;
    try {
      const entry = fs.lstatSync(file);
      if (!entry.isFile() || entry.nlink !== 1) throw new Error("invalid-budget-ledger");
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    } catch (error) {
      // First use or upgrade from a version without a ledger: the board's
      // existing usage is the floor. Other read errors must not grant quota.
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256) throw new Error("invalid-budget-ledger");
      const record = JSON.parse(fs.readFileSync(fd, "utf8"));
      if (typeof record?.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.day) ||
          !Number.isFinite(Date.parse(record.day)) || new Date(record.day).toISOString().slice(0, 10) !== record.day ||
          !Number.isSafeInteger(record.budgetUsed) || record.budgetUsed < 0) throw new Error("invalid-budget-ledger");
      return record;
    } finally {
      fs.closeSync(fd);
    }
  }

  function reconcile(usage) {
    try {
      const record = read();
      const floor = Math.ceil(usage.budgetUsed);
      if (!Number.isSafeInteger(floor) || floor < 0) throw new Error("invalid-board-budget");
      return { ...usage, budgetUsed: Math.max(floor, record?.day === usage.date ? record.budgetUsed : 0) };
    } catch (error) {
      // Do not move, delete or replace an unreadable ledger. Retrying after a
      // transient storage issue re-reads it; corruption is never a reset.
      throw budgetStorageError(error);
    }
  }

  function reserve(usage, limit) {
    const floor = reconcile(usage);
    if (!Number.isSafeInteger(limit) || floor.budgetUsed >= limit) return null;
    const budgetUsed = floor.budgetUsed + 1;
    try {
      // Synchronous throughout: concurrent jobs on this host cannot interleave
      // between the read and the durable replacement. Never refund a dispatch.
      write({ day: floor.date, budgetUsed });
    } catch (error) {
      throw budgetStorageError(error);
    }
    return { ...floor, budgetUsed };
  }

  return { reconcile, reserve };
}
