/**
 * Download and unpack a VS Code Server archive with Node built-ins only.
 *
 * Downloads resume with HTTP Range requests after an interrupted connection,
 * which mobile networks and the Microsoft CDN cause regularly.
 */
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { archiveName, tarExtractArgs } from "./platform.mjs";

const CONNECT_TIMEOUT_MS = 30000;
const STALL_TIMEOUT_MS = 60000;
const MAX_ATTEMPTS = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt) => Math.min(10000, 1000 * attempt);
const causeOf = (error) => error?.cause?.code ?? error?.message ?? String(error);

/**
 * Stream `url` to `dest`, resuming after interruptions, and report progress.
 * @returns {Promise<{ received: number, total: number | undefined }>} received and total bytes; total is undefined when the server sends no length.
 * @throws when every attempt fails or the caller's signal aborts the download.
 */
export async function download(url, dest, { onProgress, signal, fetchImpl = globalThis.fetch } = {}) {
  mkdirSync(path.dirname(dest), { recursive: true });
  let received = 0;
  let total;
  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let timedOut;
    const connectTimer = setTimeout(() => {
      timedOut = "connect timeout";
      controller.abort();
    }, CONNECT_TIMEOUT_MS);
    let stallTimer;
    const touch = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        timedOut = "stall timeout";
        controller.abort();
      }, STALL_TIMEOUT_MS);
    };
    const headers = received > 0 ? { range: `bytes=${received}-` } : undefined;
    let response;
    try {
      response = await fetchImpl(url, { headers, redirect: "follow", signal: combined });
    } catch (error) {
      clearTimeout(connectTimer);
      if (signal?.aborted) {
        rmSync(dest, { force: true });
        throw new Error("download cancelled");
      }
      if (attempt >= MAX_ATTEMPTS) throw new Error(`download failed: ${timedOut ?? causeOf(error)}`);
      await sleep(backoff(attempt));
      continue;
    }
    clearTimeout(connectTimer);
    const resumed = response.status === 206;
    if (resumed) {
      const start = Number.parseInt((response.headers.get("content-range") ?? "").replace(/^bytes\s+(\d+)-.*/, "$1"), 10);
      if (start !== received) {
        // The server resumed from a different offset than requested: start over.
        await response.body?.cancel();
        received = 0;
        total = undefined;
        continue;
      }
    } else if (response.ok) {
      received = 0;
      total = Number(response.headers.get("content-length")) || undefined;
    } else {
      await response.body?.cancel();
      throw new Error(`download failed: HTTP ${response.status} ${response.statusText}`.trim());
    }
    if (resumed && total === undefined) {
      const rest = Number(response.headers.get("content-length")) || undefined;
      total = rest === undefined ? undefined : received + rest;
    }
    const fd = openSync(dest, resumed ? "a" : "w");
    let failure;
    let lastReport = 0;
    try {
      touch();
      for await (const chunk of response.body) {
        if (chunk.length > 0) {
          writeSync(fd, chunk);
          received += chunk.length;
          touch();
        }
        const now = Date.now();
        if (onProgress && now - lastReport > 500) {
          lastReport = now;
          onProgress({ received, total });
        }
      }
    } catch (error) {
      failure = timedOut ?? causeOf(error);
    } finally {
      clearTimeout(stallTimer);
      closeSync(fd);
    }
    if (signal?.aborted) {
      rmSync(dest, { force: true });
      throw new Error("download cancelled");
    }
    if (failure === undefined && total !== undefined && received !== total) {
      failure = `received ${received} of ${total} bytes`;
    }
    if (failure === undefined) {
      onProgress?.({ received, total });
      return { received, total };
    }
    if (attempt >= MAX_ATTEMPTS) {
      rmSync(dest, { force: true });
      throw new Error(`download failed: ${failure}`);
    }
    await sleep(backoff(attempt));
  }
}

/** Run `tar` and reject with its stderr when it exits non-zero. */
function runTar(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, { cwd, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      reject(new Error(`cannot run tar (${error.code ?? error.message}); install tar and retry`));
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`extraction failed: ${stderr.trim().slice(0, 400) || `tar exited ${code}`}`));
    });
  });
}

/**
 * Unpack `archivePath` so that its single top-level directory becomes `targetDir`.
 * @param archive - `tar.gz` or `zip`, matching the platform build.
 */
export async function extract(archivePath, archive, targetDir) {
  rmSync(targetDir, { recursive: true, force: true });
  const staging = `${targetDir}.extracting`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    await runTar(tarExtractArgs(archivePath, archive), staging);
    const entries = readdirSync(staging, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    if (entries.length !== 1) {
      throw new Error(`extraction failed: expected one top-level directory, found ${entries.length}`);
    }
    renameSync(path.join(staging, entries[0].name), targetDir);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export { archiveName };
