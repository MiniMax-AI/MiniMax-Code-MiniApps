/**
 * VS Code Server lifecycle for the Mini App.
 *
 * Owns one local VS Code Server (Microsoft's web build) behind a persisted
 * connection token. The server is installed on first use: downloaded for this
 * OS and architecture into the plugin's data directory, unpacked, then started
 * on a free loopback port and stopped with the Mini App process.
 */
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  DEFAULT_SETTINGS,
  readJsonFile,
  resolveRuntime,
  sanitizeSettings,
  settingsAffectServer,
  writeJsonFile,
} from "./config.mjs";
import { resolveCommit } from "./commit.mjs";
import { download, extract } from "./download.mjs";
import { archiveName, detectPlatform, downloadUrl, pinnedDownloadUrl } from "./platform.mjs";
import { createProxy, normalizePublicBase } from "./proxy.mjs";
import {
  forgetPid,
  killTree,
  launchServer,
  pickFreePort,
  probeAdoptable,
  rememberPid,
  runningServerPid,
  scrubbedEnv,
  waitGone,
} from "./vscode-server.mjs";

const MOUNT_PATH = "/vscode";
const LICENSE_URL = "https://aka.ms/vscode-server-license";
const PRIVACY_URL = "https://privacy.microsoft.com/en-us/privacystatement";
const STATE_FILE = "state.json";
const SETTINGS_FILE = "settings.json";
const TOKEN_FILE = "connection-token";
const LOG_FILE = "vscode.log";
const FONT_MARKER = "/* mcode-plugin-vscode: font jetbrains-mono */";
/** Subsets copied beside the workbench stylesheet; names must stay in sync with the CSS below. */
const FONT_FILES = [
  ["jetbrains-mono-latin-400.woff2", "400", "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"],
  ["jetbrains-mono-latin-ext-400.woff2", "400", "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"],
  ["jetbrains-mono-latin-700.woff2", "700", "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"],
  ["jetbrains-mono-latin-ext-700.woff2", "700", "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"],
];
/** Settings keys the font needs, applied only when the user has not set them. */
const FONT_SETTINGS = {
  "editor.fontFamily": "'JetBrains Mono', 'Droid Sans Mono', monospace",
  "editor.fontLigatures": true,
  "terminal.integrated.fontFamily": "'JetBrains Mono', monospace",
};
const MAX_RESTARTS = 5;
/** A server that has not reported its listener by then will not come up. */
const START_TIMEOUT_MS = 45000;
const RESTART_DELAY_MS = 2000;
const PORT_RETRIES = 3;
/** Statuses a user action can resume with another boot. */
const RETRYABLE_STATUS = new Set(["failed", "missing", "needs-license"]);

/** "1.148.2026120321" -> "1.148"; undefined when the version is not three parts. */
function majorMinor(version) {
  if (typeof version !== "string") return undefined;
  const parts = version.split(".");
  return parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])
    ? `${parts[0]}.${parts[1]}`
    : undefined;
}

/** Language packs installed for this server, with whether each matches its version. */
function readLanguagePacks(dataDir, serverVersion) {
  const packs = [];
  const wanted = majorMinor(serverVersion);
  let entries = [];
  try {
    entries = readdirSync(path.join(dataDir, "extensions"), { withFileTypes: true });
  } catch {
    return packs;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifest = readJsonFile(path.join(dataDir, "extensions", entry.name, "package.json"));
    const localizations = manifest?.contributes?.localizations;
    if (!Array.isArray(localizations) || localizations.length === 0) continue;
    const version = typeof manifest.version === "string" ? manifest.version : "";
    const packMinor = majorMinor(version);
    packs.push({
      id: [manifest.publisher, manifest.name].filter(Boolean).join(".") || entry.name,
      version,
      matches: wanted !== undefined && packMinor === wanted,
    });
  }
  return packs;
}

/** Return the persisted token, creating it on first use. */
function ensureToken(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, TOKEN_FILE);
  if (existsSync(file)) {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 16) return { file, token: existing };
  }
  const token = randomBytes(24).toString("hex");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  return { file, token };
}

/** Read the JSON body of a small POST. */
export function readJsonBody(req) {
  return new Promise((resolve) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      if (text.length < 8192) text += chunk;
    });
    req.on("end", () => {
      try {
        const parsed = text === "" ? {} : JSON.parse(text);
        resolve(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

/**
 * Create the VS Code service for one Mini App run.
 *
 * @param options.dataDir - plugin-private data directory (download, server, token, logs, settings).
 * @param options.pluginRoot - installed package root.
 * @param options.logger - Mini App Host logger (optional).
 * @param options.fontsDir - bundled JetBrains Mono directory (optional; defaults to ./fonts).
 * @param options.deps - injected dependencies for tests.
 */
export function createVscodeService(options) {
  const { dataDir, pluginRoot, logger } = options;
  const fontsDir = options.fontsDir ?? fileURLToPath(new URL("./fonts/", import.meta.url));
  const injected = options.deps ?? {};
  const platform = injected.platform ?? detectPlatform();
  const deps = {
    platform,
    download: injected.download ?? download,
    extract: injected.extract ?? extract,
    launchServer: injected.launchServer ?? ((spec) => launchServer(spec, scrubbedEnv())),
    probeAdoptable: injected.probeAdoptable ?? probeAdoptable,
    pickFreePort: injected.pickFreePort ?? pickFreePort,
    killTree: injected.killTree ?? killTree,
    waitGone: injected.waitGone ?? waitGone,
    runningServerPid: injected.runningServerPid ?? runningServerPid,
    rememberPid: injected.rememberPid ?? rememberPid,
    forgetPid: injected.forgetPid ?? forgetPid,
    resolveCommit: injected.resolveCommit ?? resolveCommit,
    fetchImpl: injected.fetchImpl ?? globalThis.fetch,
    downloadUrl: injected.downloadUrl ?? downloadUrl,
    pinnedDownloadUrl: injected.pinnedDownloadUrl ?? pinnedDownloadUrl,
    archiveName: injected.archiveName ?? archiveName,
  };

  mkdirSync(dataDir, { recursive: true });
  const token = ensureToken(dataDir);
  const logFile = path.join(dataDir, LOG_FILE);
  try {
    if (existsSync(logFile) && statSync(logFile).size > 512 * 1024) renameSync(logFile, `${logFile}.1`);
  } catch {}
  const log = (line) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {}
  };
  const notify = (line) => {
    try {
      logger?.info?.(line);
    } catch {}
  };

  const settingsFile = path.join(dataDir, SETTINGS_FILE);
  const stateFile = path.join(dataDir, STATE_FILE);
  let settings = sanitizeSettings(readJsonFile(settingsFile), DEFAULT_SETTINGS);

  const readStateFile = () => readJsonFile(stateFile);
  const writeStateFile = (patch) => {
    const next = { ...readStateFile(), ...patch };
    writeJsonFile(stateFile, next);
    return next;
  };
  const clearSavedPort = () => {
    const saved = readStateFile();
    delete saved.port;
    writeJsonFile(stateFile, saved);
  };

  const initial = readStateFile();
  const state = {
    status: "idle",
    message: "",
    received: 0,
    total: undefined,
    version: undefined,
    restarts: 0,
    lastError: "",
    noRestart: false,
    languagePacks: [],
    commits: initial.commits && typeof initial.commits === "object" ? initial.commits : {},
    productSegment: undefined,
    port: undefined,
  };
  let clientFolder = "";
  let publicBase = "";
  let downloadAllowed = false;
  let child;
  let ownedPid;
  let startTimer;
  let timer;
  let portRetries = 0;
  let disposed = false;
  let booting;
  let generation = 0;
  let bootAbort = new AbortController();

  const runtimeConfig = () => resolveRuntime(settings, { dataDir, platform: deps.platform });
  const resolvedFolder = () =>
    settings.folder !== "" ? settings.folder : clientFolder !== "" ? clientFolder : homedir();

  const setStatus = (status, message = "") => {
    const changed = state.status !== status || state.message !== message;
    state.status = status;
    state.message = message;
    if (message !== "") log(`${status}: ${message}`);
    else log(`status: ${status}`);
    if (changed) notify(`vscode ${status}${message !== "" ? `: ${message}` : ""}`);
  };

  /** Stop retrying and report a failure the child is still holding us to. */
  const failNow = (message, gen) => {
    if (gen !== undefined && gen !== generation) return;
    state.noRestart = true;
    setStatus("failed", message);
    clearTimeout(startTimer);
    startTimer = undefined;
    const running = child;
    child = undefined;
    ownedPid = undefined;
    if (running?.pid !== undefined) deps.killTree(running.pid, "SIGTERM");
  };

  const readVersion = (cfg) => {
    const product = readJsonFile(path.join(cfg.serverDir, "product.json"));
    state.version = typeof product.version === "string" ? product.version : undefined;
    // The workbench derives its socket path from this segment.
    state.productSegment =
      typeof product.quality === "string" && typeof product.commit === "string"
        ? `${product.quality}-${product.commit}`
        : undefined;
    state.languagePacks = readLanguagePacks(cfg.serverDataDir, state.version);
    for (const pack of state.languagePacks) {
      if (!pack.matches) {
        log(`language pack ${pack.id} ${pack.version} does not match VS Code ${state.version}; interface text may be wrong`);
      }
    }
    return typeof product.commit === "string" ? product.commit : undefined;
  };

  /**
   * Ship the bundled JetBrains Mono into the served workbench and, unless the
   * user already chose a font, point the editor and terminal at it. Only the
   * plugin-managed server is modified; an external server directory is left
   * untouched.
   */
  const applyFont = (cfg) => {
    if (!cfg.font) return;
    if (cfg.userServerDir) {
      log("font: skipped for external server directory");
      return;
    }
    const cssDir = path.join(cfg.serverDir, "out", "vs", "code", "browser", "workbench");
    const cssFile = path.join(cssDir, "workbench.css");
    if (!existsSync(cssFile)) {
      log(`font: no workbench stylesheet under ${cssDir}`);
      return;
    }
    const rules = FONT_FILES.map(([source, weight, range]) => {
      const target = `mcode-plugin-vscode-${source}`;
      try {
        copyFileSync(path.join(fontsDir, source), path.join(cssDir, target));
      } catch (error) {
        log(`font: cannot copy ${source}: ${error?.message ?? error}`);
        return "";
      }
      return `@font-face{font-family:'JetBrains Mono';font-style:normal;font-display:swap;font-weight:${weight};src:url('./${target}') format('woff2');unicode-range:${range};}`;
    }).join("\n");
    if (rules === "" || !existsSync(cssFile)) return;
    const css = readFileSync(cssFile, "utf8");
    if (!css.includes(FONT_MARKER)) {
      appendFileSync(cssFile, `\n${FONT_MARKER}\n${rules}\n`);
      log("font: JetBrains Mono installed into the workbench");
    }
    const settingsFileForServer = path.join(cfg.serverDataDir, "data", "User", "settings.json");
    let userSettings = {};
    if (existsSync(settingsFileForServer)) {
      try {
        userSettings = JSON.parse(readFileSync(settingsFileForServer, "utf8"));
      } catch {
        log(`font: ${settingsFileForServer} is not plain JSON; leaving it alone`);
        return;
      }
    }
    let changed = false;
    for (const [key, value] of Object.entries(FONT_SETTINGS)) {
      if (userSettings[key] === undefined) {
        userSettings[key] = value;
        changed = true;
      }
    }
    if (!changed) return;
    try {
      mkdirSync(path.dirname(settingsFileForServer), { recursive: true });
      writeFileSync(settingsFileForServer, `${JSON.stringify(userSettings, null, 2)}\n`);
      log("font: editor.fontFamily and terminal.integrated.fontFamily defaulted to JetBrains Mono");
    } catch (error) {
      log(`font: cannot write ${settingsFileForServer}: ${error?.message ?? error}`);
    }
  };

  const serverMain = (dir) => path.join(dir, "out", "server-main.js");

  /**
   * The directory holding `out/server-main.js`: the configured one, or the
   * single extracted folder inside it when a caller passed the parent.
   */
  const locateServer = (dir) => {
    if (existsSync(serverMain(dir))) return dir;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(dir, entry.name);
        if (existsSync(serverMain(nested))) return nested;
      }
    } catch {}
    return undefined;
  };

  /** Download and unpack the server unless an installation already exists. */
  const ensureInstalled = async (gen, cfg) => {
    const stale = () => disposed || gen !== generation;
    const installed = locateServer(cfg.serverDir);
    if (installed !== undefined) {
      if (installed !== cfg.serverDir) {
        log(`using server found in ${installed}`);
        cfg.serverDir = installed;
      }
      readVersion(cfg);
      return true;
    }
    if (cfg.userServerDir) {
      setStatus("failed", `VS Code Server not found at ${cfg.serverDir}`);
      return false;
    }
    if (!cfg.autoDownload && !downloadAllowed) {
      setStatus("missing");
      return false;
    }
    let pinnedCommit;
    if (cfg.vscodeVersion !== "") {
      try {
        pinnedCommit = await deps.resolveCommit(
          cfg.vscodeVersion,
          state.commits,
          () => writeStateFile({ commits: state.commits }),
          { fetchImpl: deps.fetchImpl },
        );
      } catch (error) {
        if (!stale()) setStatus("failed", error?.message ?? String(error));
        return false;
      }
      if (stale()) return false;
    }
    const { platform: targetPlatform } = cfg;
    const archivePath = path.join(
      dataDir,
      "download",
      deps.archiveName(targetPlatform.build, targetPlatform.archive),
    );
    const source = pinnedCommit
      ? deps.pinnedDownloadUrl(cfg.downloadBase, targetPlatform.build, cfg.quality, pinnedCommit)
      : deps.downloadUrl(cfg.downloadBase, targetPlatform.build, cfg.quality);
    try {
      setStatus("downloading");
      log(`downloading ${source}`);
      state.received = 0;
      state.total = undefined;
      await deps.download(source, archivePath, {
        signal: bootAbort.signal,
        fetchImpl: deps.fetchImpl,
        onProgress: ({ received, total }) => {
          if (stale()) return;
          state.received = received;
          state.total = total;
        },
      });
      if (stale()) return false;
      setStatus("extracting");
      await deps.extract(archivePath, targetPlatform.archive, cfg.serverDir);
      rmSync(archivePath, { force: true });
    } catch (error) {
      if (stale()) return false;
      setStatus("failed", error?.message ?? String(error));
      return false;
    }
    if (stale()) return false;
    const commit = readVersion(cfg);
    writeStateFile({ version: state.version, commit });
    return true;
  };

  const handleBusyPort = (gen, cfg) => {
    if (disposed || gen !== generation) return;
    if (portRetries >= PORT_RETRIES) {
      failNow(`no free local port for VS Code Server after ${PORT_RETRIES} attempts`, gen);
      return;
    }
    portRetries += 1;
    const running = child;
    child = undefined;
    ownedPid = undefined;
    clearTimeout(startTimer);
    startTimer = undefined;
    if (running?.pid !== undefined) deps.killTree(running.pid, "SIGTERM");
    void launchWithFreePort(gen, cfg);
  };

  const spawnServer = (gen, cfg, port) => {
    const spawned = deps.launchServer({
      serverDir: cfg.serverDir,
      nodeBin: cfg.platform.nodeBin,
      host: cfg.host,
      port,
      basePath: cfg.basePath,
      tokenFile: token.file,
      dataDir: cfg.serverDataDir,
      telemetryLevel: cfg.telemetryLevel,
      acceptLicenseTerms: true,
    });
    child = spawned;
    ownedPid = spawned.pid;
    if (spawned.pid !== undefined) deps.rememberPid(dataDir, spawned.pid);
    state.port = port;
    log(`starting pid ${spawned.pid} on ${cfg.host}:${port}`);
    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      startTimer = undefined;
      if (disposed || gen !== generation || state.status === "ready" || child !== spawned) return;
      failNow(
        `VS Code Server did not report its listener within ${START_TIMEOUT_MS / 1000}s`,
        gen,
      );
    }, START_TIMEOUT_MS);
    const recordLine = (line) => {
      const text = line.trimEnd();
      if (text === "") return;
      log(text);
      if (disposed || gen !== generation || child !== spawned) return;
      if (text.includes("Extension host agent listening on")) {
        state.restarts = 0;
        portRetries = 0;
        clearTimeout(startTimer);
        startTimer = undefined;
        state.lastError = "";
        state.message = "";
        state.port = port;
        writeStateFile({ port });
        setStatus("ready");
        return;
      }
      if (/EADDRINUSE|address already in use/i.test(text)) {
        state.lastError = text.slice(0, 300);
        handleBusyPort(gen, cfg);
        return;
      }
      if (state.status !== "ready" && /error/i.test(text)) {
        state.lastError = text.slice(0, 300);
      }
    };
    for (const stream of [spawned.stdout, spawned.stderr]) {
      if (!stream) continue;
      stream.setEncoding("utf8");
      let pending = "";
      stream.on("data", (chunk) => {
        pending += chunk;
        let index;
        while ((index = pending.indexOf("\n")) >= 0) {
          recordLine(pending.slice(0, index));
          pending = pending.slice(index + 1);
        }
      });
      stream.on("end", () => recordLine(pending));
    }
    spawned.on("error", (error) => {
      if (disposed || gen !== generation || child !== spawned) return;
      state.noRestart = true;
      setStatus("failed", `cannot start VS Code Server: ${error.message}`);
      child = undefined;
      ownedPid = undefined;
    });
    spawned.on("exit", (code, signal) => {
      log(`exited: code=${code} signal=${signal}`);
      const current = child === spawned;
      if (current) {
        child = undefined;
        ownedPid = undefined;
      }
      clearTimeout(startTimer);
      startTimer = undefined;
      if (!current || disposed || gen !== generation || state.noRestart) return;
      if (!cfg.autoRestart || state.restarts >= MAX_RESTARTS) {
        setStatus(
          "failed",
          [
            `VS Code Server exited (code ${code ?? "none"}, signal ${signal ?? "none"})`,
            state.lastError,
          ]
            .filter(Boolean)
            .join("; "),
        );
        return;
      }
      state.restarts += 1;
      timer = setTimeout(() => {
        timer = undefined;
        if (!disposed && gen === generation) {
          void startOrAdopt(gen, runtimeConfig()).catch((error) =>
            setStatus("failed", error?.message ?? String(error)),
          );
        }
      }, RESTART_DELAY_MS);
    });
  };

  const launchWithFreePort = async (gen, cfg) => {
    let port;
    try {
      port = await deps.pickFreePort();
    } catch (error) {
      failNow(`cannot find a free local port: ${error?.message ?? error}`, gen);
      return;
    }
    if (disposed || gen !== generation) return;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      failNow("cannot find a free local port", gen);
      return;
    }
    spawnServer(gen, cfg, port);
  };

  /** Start the server, or adopt a healthy one a previous run left behind. */
  const startOrAdopt = async (gen, cfg) => {
    if (disposed || gen !== generation) return;
    setStatus("starting");
    const saved = readStateFile();
    const savedPort =
      Number.isInteger(saved.port) && saved.port > 0 && saved.port < 65536 ? saved.port : undefined;
    if (savedPort !== undefined) {
      const adoptable = await deps.probeAdoptable(
        { host: cfg.host, port: savedPort, basePath: cfg.basePath },
        token.token,
      );
      if (disposed || gen !== generation) return;
      if (adoptable) {
        ownedPid = deps.runningServerPid(dataDir, cfg.serverDir);
        state.port = savedPort;
        log(`adopting server already listening on ${savedPort}${ownedPid ? ` (pid ${ownedPid})` : ""}`);
        setStatus("ready");
        return;
      }
    }
    const stale = deps.runningServerPid(dataDir, cfg.serverDir);
    if (stale !== undefined) {
      log(`stopping stale server pid ${stale}`);
      deps.killTree(stale, "SIGTERM");
      if (!(await deps.waitGone(stale, 5000))) deps.killTree(stale, "SIGKILL");
    }
    if (disposed || gen !== generation) return;
    portRetries = 0;
    await launchWithFreePort(gen, cfg);
  };

  const boot = async (gen) => {
    const stale = () => disposed || gen !== generation;
    const cfg = runtimeConfig();
    if (!cfg.userServerDir && !cfg.platform.supported) {
      if (!stale()) setStatus("unsupported", cfg.platform.label);
      return;
    }
    const accepted = cfg.acceptLicenseTerms || readStateFile().licenseAccepted === true;
    if (!accepted) {
      if (!stale()) setStatus("needs-license");
      return;
    }
    if (stale()) return;
    if (!(await ensureInstalled(gen, cfg))) return;
    if (stale()) return;
    applyFont(cfg);
    await startOrAdopt(gen, cfg);
  };

  /** Run the boot sequence once; `retry` re-runs it from a status that waits for the user. */
  const ensureStarted = (retry = false) => {
    if (disposed) return Promise.resolve();
    if (retry && RETRYABLE_STATUS.has(state.status)) {
      booting = undefined;
      state.status = "idle";
      state.noRestart = false;
      state.lastError = "";
      state.message = "";
    }
    if (booting === undefined) {
      const gen = generation;
      booting = boot(gen).catch((error) => {
        if (!disposed && gen === generation) setStatus("failed", error?.message ?? String(error));
      });
    }
    return booting;
  };

  /** Stop the child and discard the current boot so the next one starts fresh. */
  const resetRuntime = () => {
    generation += 1;
    bootAbort.abort();
    bootAbort = new AbortController();
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(startTimer);
    startTimer = undefined;
    booting = undefined;
    const pid = child?.pid ?? ownedPid;
    child = undefined;
    ownedPid = undefined;
    if (pid !== undefined) {
      log(`stopping pid ${pid} for settings change`);
      deps.killTree(pid, "SIGTERM");
      const hard = setTimeout(() => deps.killTree(pid, "SIGKILL"), 2000);
      hard.unref?.();
    }
    deps.forgetPid(dataDir);
    clearSavedPort();
    state.status = "idle";
    state.message = "";
    state.lastError = "";
    state.noRestart = false;
    state.received = 0;
    state.total = undefined;
    state.restarts = 0;
    state.port = undefined;
    portRetries = 0;
    log("runtime reset for settings change");
  };

  const proxy = createProxy({
    mountPath: MOUNT_PATH,
    token: token.token,
    getUpstream: () => (state.port !== undefined ? { host: "127.0.0.1", port: state.port } : undefined),
    getPublicBase: () => publicBase,
  });

  const snapshot = () => {
    const cfg = runtimeConfig();
    return {
      status: state.status,
      message: state.message,
      received: state.received,
      total: state.total,
      version: state.version,
      languagePacks: state.languagePacks,
      folder: resolvedFolder(),
      mountPath: MOUNT_PATH,
      licenseUrl: LICENSE_URL,
      privacyUrl: PRIVACY_URL,
      platform: { key: cfg.platform.key, label: cfg.platform.label, supported: cfg.platform.supported },
      settings: { ...settings },
    };
  };

  const setContext = (input) => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      return { ok: false, error: "invalid_context", folder: resolvedFolder() };
    }
    if (typeof input.baseUrl === "string" && input.baseUrl.trim() !== "") {
      const normalized = normalizePublicBase(input.baseUrl);
      if (normalized === undefined) {
        return { ok: false, error: "invalid_base_url", folder: resolvedFolder() };
      }
      publicBase =
        normalized.pathname === "/" ? normalized.origin : `${normalized.origin}${normalized.pathname}`;
    }
    if (typeof input.folder === "string") {
      clientFolder = input.folder
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, 1024);
    }
    return { ok: true, folder: resolvedFolder() };
  };

  const updateSettings = (patch) => {
    const next = sanitizeSettings(patch, settings);
    const restartRequired = settingsAffectServer(settings, next);
    settings = next;
    writeJsonFile(settingsFile, settings);
    if (restartRequired && !disposed) resetRuntime();
    return { settings: { ...settings }, restartRequired };
  };

  const userAction = (input = {}) => {
    if (disposed) return Promise.resolve();
    const { acceptLicense = false, download: allowDownload = false, retry = false } = input;
    if (acceptLicense) writeStateFile({ licenseAccepted: true });
    if (allowDownload) downloadAllowed = true;
    return ensureStarted(retry || acceptLicense || allowDownload);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    generation += 1;
    bootAbort.abort();
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(startTimer);
    startTimer = undefined;
    state.status = "idle";
    deps.forgetPid(dataDir);
    clearSavedPort();
    const pid = child?.pid ?? ownedPid;
    child = undefined;
    ownedPid = undefined;
    if (pid !== undefined) {
      log(`stopping pid ${pid}`);
      deps.killTree(pid, "SIGTERM");
      const hard = setTimeout(() => deps.killTree(pid, "SIGKILL"), 1200);
      hard.unref?.();
    }
  };

  /** Kill the child synchronously (used from a process exit handler). */
  const killNow = () => {
    const pid = child?.pid ?? ownedPid;
    if (pid !== undefined) deps.killTree(pid, "SIGKILL");
  };

  return {
    getStatus: snapshot,
    getSettings: () => ({ ...settings }),
    getProxy: () => proxy,
    getFolder: resolvedFolder,
    ensureStarted,
    userAction,
    updateSettings,
    setContext,
    dispose,
    killNow,
  };
}
