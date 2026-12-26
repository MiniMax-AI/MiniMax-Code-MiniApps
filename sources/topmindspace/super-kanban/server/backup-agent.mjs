// This helper can be invoked locally from a terminal. The board may request a
// status and copyable commands, never an install, uninstall or arbitrary job.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hasBackupSchedule } from "./backup-schedule.mjs";

const cli = fileURLToPath(import.meta.url);
const runner = join(dirname(cli), "backup-once.mjs");
const actions = ["install", "status", "uninstall"];
const escapeXml = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unescapeXml = s => s.replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const stop = reason => { throw new Error(reason); };
const safe = s => typeof s === "string" && isAbsolute(s) && !/[\0-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffe\uffff]/.test(s);

function launch(args) {
  return spawnSync("/bin/launchctl", args, {
    encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, shell: false,
  });
}

function plist(label, board, node, script) {
  const args = [node, script, board].map(s => "    <string>" + escapeXml(s) + "</string>").join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key><string>' + label + '</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    args,
    '  </array>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>StartInterval</key><integer>60</integer>',
    '  <key>ProcessType</key><string>Background</string>',
    '  <key>Umask</key><integer>63</integer>',
    '</dict>',
    '</plist>',
    '',
  ].join("\n");
}

function boardDirectory(folder, allowMissing) {
  if (!safe(folder) || basename(resolve(folder)) !== "super-kanban") stop("invalid-path");
  const board = resolve(folder);
  for (const path of [board, dirname(board)]) {
    const info = fs.lstatSync(path, { throwIfNoEntry: false });
    if (info ? !info.isDirectory() : !allowMissing) stop("invalid-path");
  }
  return fs.existsSync(board) ? fs.realpathSync(board) : board;
}

function checkFolder(path, uid, optional = false) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (optional && !stat) return false;
  if (!stat?.isDirectory() || stat.uid !== uid || stat.mode & 0o022) stop("unsafe-location");
  return true;
}

// Moving an installation must not prevent removal of its old job. Allow only
// a previous Node path and script path to differ, never the board or options.
function installed(path, uid, label, board) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== uid ||
      stat.mode & 0o022 || stat.size > 16384) stop("foreign-job");
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let text;
  try {
    const current = fs.fstatSync(fd);
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) stop("foreign-job");
    text = fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
  const [node, script] = Array.from(text.matchAll(/^    <string>(.*)<\/string>$/gm), m => unescapeXml(m[1]));
  if (!safe(node) || !safe(script) || basename(script) !== "backup-once.mjs" ||
      text !== plist(label, board, node, script)) stop("foreign-job");
  return { text, node, script };
}

function inspect(ctl, target, file) {
  const result = ctl(["print", target]);
  if (result.status === 113) return { active: false };
  if (result.status !== 0) stop("launch-unavailable");
  // Never touch another process that happens to use the same label.
  const source = result.stdout.match(/^\s*path = (.+)$/m)?.[1];
  if (source !== file) stop("foreign-job");
  const code = result.stdout.match(/^\s*last exit code = (\d+)$/m)?.[1];
  return { active: true, failed: !!Number(code) };
}

// Runtime injection is only used by isolated tests. No HTTP handler forwards
// inputs here. The invocation in main always uses the real account and tools.
export function localBackupAgent(action, folder, runtime) {
  if (action !== "describe" && !actions.includes(action)) stop("invalid-action");
  const { platform = process.platform, ctl = launch, account = userInfo } = runtime || {};
  if (platform !== "darwin") return { supported: false, state: "unsupported" };
  const { uid, homedir } = account();
  if (!Number.isSafeInteger(uid) || uid <= 0 || !safe(homedir)) stop("unsafe-location");
  const board = boardDirectory(folder, action !== "install");
  if (!safe(board) || !safe(cli) || !safe(runner)) stop("invalid-path");
  const hash = createHash("sha256").update(board).digest("hex").slice(0, 24);
  const label = "com.super-kanban.backup." + hash;
  const library = join(homedir, "Library"), agents = join(library, "LaunchAgents");
  const file = join(agents, label + ".plist");
  const domain = "gui/" + uid, target = domain + "/" + label;
  const commands = Object.fromEntries(actions.map(name =>
    [name, "node " + quote(cli) + " " + name + " " + quote(board)]));
  const describe = state => ({ supported: true, state, commands });
  checkFolder(homedir, uid);
  checkFolder(library, uid);
  if (action === "install" && !hasBackupSchedule(dirname(board))) stop("disabled");
  if (!checkFolder(agents, uid, true) && action === "install") {
    fs.mkdirSync(agents, { mode: 0o700 });
    checkFolder(agents, uid);
  }
  const previous = installed(file, uid, label, board);
  if (!previous && action !== "install") return describe("missing");
  if (action === "describe") {
    // This is the only path called from the board. Never invoke a subprocess.
    return describe(previous.script !== runner || !fs.existsSync(previous.node) || !fs.existsSync(runner)
      ? "stale" : "installed");
  }
  const job = inspect(ctl, target, file);
  if (job.active && !previous) stop("foreign-job");
  if (action === "status") {
    if (previous.script !== runner || !fs.existsSync(previous.node) || !fs.existsSync(runner) || job.failed)
      return describe("stale");
    return describe(job.active ? "active" : "inactive");
  }
  if (action === "uninstall") {
    if (job.active && ctl(["bootout", target]).status !== 0) stop("launch-unavailable");
    if (installed(file, uid, label, board)?.text !== previous.text) stop("foreign-job");
    fs.unlinkSync(file);
    return describe("missing");
  }
  if (typeof process.getBuiltinModule?.("node:sqlite")?.DatabaseSync !== "function") stop("invalid-node");
  const node = fs.realpathSync(process.execPath);
  if (!safe(node) || !/^node(?:\d+)?$/.test(basename(node)) || !fs.lstatSync(runner).isFile()) stop("invalid-node");
  const xml = plist(label, board, node, runner);
  if (previous && previous.text !== xml) stop("moved");
  if (job.active) return describe(job.failed ? "stale" : "active");
  if (!previous) fs.writeFileSync(file, xml, { mode: 0o600, flag: "wx", flush: true });
  try {
    if (ctl(["bootstrap", domain, file]).status !== 0) stop("launch-unavailable");
  } catch (error) {
    if (!previous && installed(file, uid, label, board)?.text === xml && !inspect(ctl, target, file).active)
      fs.unlinkSync(file);
    throw error;
  }
  if (!inspect(ctl, target, file).active) stop("launch-unavailable");
  return describe("active");
}

export function describeBackupAgent(folder) {
  try { return localBackupAgent("describe", folder); }
  catch { return { supported: process.platform === "darwin", state: "unavailable" }; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , action, folder] = process.argv;
  if (process.argv.length !== 4 || !actions.includes(action)) {
    console.error("Usage: node backup-agent.mjs install|status|uninstall /absolute/path/to/super-kanban");
    if (action !== "--help") process.exitCode = 2;
  } else {
    try {
      const { state } = localBackupAgent(action, folder);
      console.error(state); // Keep the host protocol stream clear even for direct CLI use.
      if (state === "unsupported" || state === "stale") process.exitCode = 1;
    } catch (error) {
      const hints = {
        disabled: "Enable encrypted backups in the board first.",
        moved: "Node or the plugin moved. Uninstall this job first, then install it again.",
        "foreign-job": "Refusing to modify an unrecognized launch agent.",
        "invalid-node": "Use a local Node.js runtime with node:sqlite support.",
        "launch-unavailable": "Check your macOS login session and Background Items settings.",
      };
      console.error(hints[error.message] || "Unable to manage the backup agent. Check the board directory and account.");
      process.exitCode = 1;
    }
  }
}
