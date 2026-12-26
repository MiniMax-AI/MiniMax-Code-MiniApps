/**
 * Plugin settings: defaults, validation, and runtime resolution.
 */
import { renameSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_SETTINGS = Object.freeze({
  folder: "",
  vscodeVersion: "",
  quality: "stable",
  downloadBase: "https://update.code.visualstudio.com",
  telemetryLevel: "off",
  acceptLicenseTerms: false,
  autoDownload: true,
  autoRestart: true,
  font: true,
  serverDir: "",
});

export const QUALITIES = ["stable", "insider"];
export const TELEMETRY_LEVELS = ["off", "crash", "error", "all"];
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SERVER_AFFECTING_KEYS = [
  "vscodeVersion",
  "quality",
  "downloadBase",
  "telemetryLevel",
  "acceptLicenseTerms",
  "font",
  "serverDir",
];

/** Trim path-like text, dropping control characters and bounding the length. */
function cleanText(value, maxLength) {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, maxLength);
}

function normalizeDownloadBase(value) {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.search !== "" || url.hash !== "") return undefined;
  return url.toString().replace(/\/+$/, "");
}

/**
 * Merge a partial settings patch over `base`, keeping only known, valid values.
 * Invalid values keep the base value instead of wiping it.
 */
export function sanitizeSettings(input, base = DEFAULT_SETTINGS) {
  const out = { ...DEFAULT_SETTINGS, ...base };
  if (input === null || typeof input !== "object" || Array.isArray(input)) return out;
  if (typeof input.folder === "string") out.folder = cleanText(input.folder, 1024);
  if (typeof input.vscodeVersion === "string") {
    const raw = input.vscodeVersion.trim();
    if (raw === "" || raw.toLowerCase() === "latest") out.vscodeVersion = "";
    else if (VERSION_PATTERN.test(raw)) out.vscodeVersion = raw;
  }
  if (QUALITIES.includes(input.quality)) out.quality = input.quality;
  if (typeof input.downloadBase === "string") {
    const normalized = normalizeDownloadBase(input.downloadBase);
    if (normalized !== undefined) out.downloadBase = normalized;
  }
  if (TELEMETRY_LEVELS.includes(input.telemetryLevel)) out.telemetryLevel = input.telemetryLevel;
  if (typeof input.acceptLicenseTerms === "boolean") out.acceptLicenseTerms = input.acceptLicenseTerms;
  if (typeof input.autoDownload === "boolean") out.autoDownload = input.autoDownload;
  if (typeof input.autoRestart === "boolean") out.autoRestart = input.autoRestart;
  if (typeof input.font === "boolean") out.font = input.font;
  if (typeof input.serverDir === "string") out.serverDir = cleanText(input.serverDir, 1024);
  return out;
}

/** True when a settings change needs the local server to be (re)started. */
export function settingsAffectServer(before, after) {
  return SERVER_AFFECTING_KEYS.some((key) => before[key] !== after[key]);
}

/** Resolve the paths and effective values for one run of the server. */
export function resolveRuntime(settings, { dataDir, platform }) {
  const userServerDir = settings.serverDir !== "";
  const versionDir = settings.vscodeVersion === "" ? "server" : `server-${settings.vscodeVersion}`;
  return {
    platform,
    dataDir,
    serverDir: userServerDir ? settings.serverDir : path.join(dataDir, versionDir),
    userServerDir,
    serverDataDir: path.join(dataDir, "vscode-data"),
    basePath: "/vscode",
    host: "127.0.0.1",
    downloadBase: settings.downloadBase,
    quality: settings.quality,
    telemetryLevel: settings.telemetryLevel,
    acceptLicenseTerms: settings.acceptLicenseTerms === true,
    autoDownload: settings.autoDownload !== false,
    autoRestart: settings.autoRestart !== false,
    font: settings.font !== false,
    vscodeVersion: settings.vscodeVersion,
  };
}

/** Read a JSON object from `file`, or an empty object when it is missing or malformed. */
export function readJsonFile(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Write JSON atomically: a temporary file in the same directory, then rename over the target. */
export function writeJsonFile(file, value) {
  try {
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}
