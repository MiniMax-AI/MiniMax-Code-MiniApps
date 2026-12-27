/**
 * VS Code Server process management.
 *
 * POSIX: the server leads its own process group so the extension host and pty
 * host it spawns stop with it. Windows: a hidden child whose tree is ended with
 * `taskkill`. A healthy server left behind by a previous run can be adopted
 * instead of restarted, because it shares the persisted token and state file.
 */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const PID_FILE = "server.pid";

/** Build an http URL from a host (IPv4, `[::1]`, or name), port, base path, and query. */
export function buildUrl({ host, port, basePath }, pathname = "/", search = {}) {
  const url = new URL("http://placeholder.invalid/");
  const bare = host.replace(/^\[|\]$/g, "");
  url.hostname = bare.includes(":") ? `[${bare}]` : bare;
  url.port = String(port);
  url.pathname = `${basePath}${pathname}`.replace(/\/{2,}/g, "/");
  for (const [key, value] of Object.entries(search)) url.searchParams.set(key, value);
  return url;
}

/** A dialable host: a wildcard bind is reached through its loopback address. */
export function dialHost(host) {
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare === "0.0.0.0") return "127.0.0.1";
  if (bare === "::" || bare === "::0") return "::1";
  return bare;
}

/** True when a server answering on this port already serves our token. */
export async function probeAdoptable(server, token) {
  try {
    const response = await fetch(buildUrl({ ...server, host: dialHost(server.host) }, "/", { tkn: token }), {
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
    return (
      response.status === 302 &&
      (response.headers.get("set-cookie") ?? "").includes("vscode-tkn")
    );
  } catch {
    return false;
  }
}

/** The command line of `pid`, or undefined when it cannot be read. */
function commandLineOf(pid) {
  try {
    if (process.platform === "linux") {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ");
    }
    if (process.platform === "darwin") {
      return execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 5000,
      });
    }
  } catch {}
  return undefined;
}

/** The pid recorded for a server that is still running from `serverDir`, if any. */
export function runningServerPid(dataDir, serverDir) {
  try {
    const pid = Number.parseInt(readFileSync(path.join(dataDir, PID_FILE), "utf8").trim(), 10);
    if (!(pid > 1) || pid === process.pid) return undefined;
    const commandLine = commandLineOf(pid);
    if (commandLine === undefined) return undefined;
    return commandLine.includes("server-main.js") && commandLine.includes(serverDir) ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function rememberPid(dataDir, pid) {
  try {
    writeFileSync(path.join(dataDir, PID_FILE), `${pid}\n`);
  } catch {}
}

export function forgetPid(dataDir) {
  try {
    unlinkSync(path.join(dataDir, PID_FILE));
  } catch {}
}

/** Signal a server and everything it spawned. */
export function killTree(pid, signal = "SIGTERM") {
  if (!(pid > 1) || pid === process.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on(
        "error",
        () => {
          try {
            process.kill(pid);
          } catch {}
        },
      );
    } catch {}
    return;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, signal);
      return;
    } catch {}
  }
}

/** Resolve once `pid` no longer exists, or when `timeoutMs` passes. */
export async function waitGone(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (!alive) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** Pick a free loopback port for the local VS Code Server. */
export function pickFreePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

/**
 * Start the server. The caller wires the child's streams and exit.
 * @param server - serverDir, nodeBin, host, port, basePath, tokenFile, dataDir,
 *   telemetryLevel, acceptLicenseTerms.
 * @param env - the child's environment.
 */
export function launchServer(server, env) {
  const node = path.join(server.serverDir, server.nodeBin);
  const args = [
    path.join(server.serverDir, "out", "server-main.js"),
    "--host", server.host,
    "--port", String(server.port),
    "--connection-token-file", server.tokenFile,
    "--server-data-dir", server.dataDir,
    "--telemetry-level", server.telemetryLevel,
  ];
  if (server.basePath && server.basePath !== "/") args.push("--server-base-path", server.basePath);
  if (server.acceptLicenseTerms) args.push("--accept-server-license-terms");
  return spawn(node, args, {
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
}

/**
 * The environment a server starts from: the ambient one without the host's own
 * internals (Electron's run-as-Node flag, Node options, and the host's
 * `MAVIS_` variables) so the editor's integrated terminal behaves like a normal shell.
 */
export function scrubbedEnv(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper === "ELECTRON_RUN_AS_NODE" || upper === "NODE_OPTIONS") continue;
    if (upper.startsWith("MAVIS_")) continue;
    env[key] = value;
  }
  return env;
}
