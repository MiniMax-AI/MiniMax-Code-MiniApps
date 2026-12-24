import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  resolveRuntime,
  sanitizeSettings,
  settingsAffectServer,
} from "../miniapp/node/config.mjs";

test("sanitizeSettings keeps valid values and ignores invalid ones", () => {
  const merged = sanitizeSettings(
    {
      folder: "  /work/app  ",
      vscodeVersion: "Latest",
      quality: "insider",
      downloadBase: "https://mirror.example.com/vscode/",
      telemetryLevel: "error",
      acceptLicenseTerms: true,
      autoDownload: false,
      autoRestart: false,
      font: false,
      serverDir: " /opt/vscode ",
      unknown: "ignored",
    },
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(merged, {
    folder: "/work/app",
    vscodeVersion: "",
    quality: "insider",
    downloadBase: "https://mirror.example.com/vscode",
    telemetryLevel: "error",
    acceptLicenseTerms: true,
    autoDownload: false,
    autoRestart: false,
    font: false,
    serverDir: "/opt/vscode",
  });
});

test("sanitizeSettings rejects bad values without wiping the base", () => {
  const base = { ...DEFAULT_SETTINGS, quality: "insider", vscodeVersion: "1.148.0", telemetryLevel: "all" };
  const next = sanitizeSettings(
    {
      quality: "nightly",
      vscodeVersion: "not-a-version",
      downloadBase: "ftp://example.com",
      telemetryLevel: "verbose",
      folder: 42,
    },
    base,
  );
  assert.equal(next.quality, "insider");
  assert.equal(next.vscodeVersion, "1.148.0");
  assert.equal(next.downloadBase, DEFAULT_SETTINGS.downloadBase);
  assert.equal(next.telemetryLevel, "all");
  assert.equal(next.folder, "");
  assert.deepEqual(sanitizeSettings(null, base), { ...DEFAULT_SETTINGS, ...base });
});

test("settingsAffectServer separates runtime keys from folder and download toggles", () => {
  const before = { ...DEFAULT_SETTINGS };
  assert.equal(settingsAffectServer(before, { ...before, folder: "/x" }), false);
  assert.equal(settingsAffectServer(before, { ...before, autoDownload: false }), false);
  assert.equal(settingsAffectServer(before, { ...before, autoRestart: false }), false);
  assert.equal(settingsAffectServer(before, { ...before, font: false }), true);
  assert.equal(settingsAffectServer(before, { ...before, telemetryLevel: "all" }), true);
  assert.equal(settingsAffectServer(before, { ...before, vscodeVersion: "1.148.0" }), true);
  assert.equal(settingsAffectServer(before, { ...before, quality: "insider" }), true);
  assert.equal(settingsAffectServer(before, { ...before, serverDir: "/opt/vscode" }), true);
});

test("resolveRuntime derives directories and effective flags", () => {
  const platform = { key: "linux-x64", label: "linux-x64", supported: true };
  const latest = resolveRuntime({ ...DEFAULT_SETTINGS }, { dataDir: "/data", platform });
  assert.equal(latest.serverDir, "/data/server");
  assert.equal(latest.userServerDir, false);
  assert.equal(latest.serverDataDir, "/data/vscode-data");
  assert.equal(latest.basePath, "/vscode");
  assert.equal(latest.acceptLicenseTerms, false);
  assert.equal(latest.autoDownload, true);
  assert.equal(latest.font, true);

  const pinned = resolveRuntime(
    { ...DEFAULT_SETTINGS, vscodeVersion: "1.148.0", serverDir: "/opt/vscode", acceptLicenseTerms: true },
    { dataDir: "/data", platform },
  );
  assert.equal(pinned.serverDir, "/opt/vscode");
  assert.equal(pinned.userServerDir, true);
  assert.equal(pinned.acceptLicenseTerms, true);
});
