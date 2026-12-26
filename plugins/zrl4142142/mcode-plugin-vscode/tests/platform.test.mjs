import test from "node:test";
import assert from "node:assert/strict";
import {
  archiveName,
  downloadUrl,
  pinnedDownloadUrl,
  platformFor,
  tarExtractArgs,
} from "../miniapp/node/platform.mjs";

test("platformFor maps supported OS and architecture pairs", () => {
  const linux = platformFor("linux", "x64");
  assert.deepEqual(linux, {
    key: "linux-x64",
    musl: false,
    build: "server-linux-x64-web",
    supported: true,
    archive: "tar.gz",
    nodeBin: "node",
    label: "linux-x64",
  });
  assert.equal(platformFor("darwin", "arm64").build, "server-darwin-arm64-web");
  assert.equal(platformFor("darwin", "arm64").archive, "zip");
  assert.equal(platformFor("win32", "x64").nodeBin, "node.exe");
  assert.equal(platformFor("win32", "x64").archive, "zip");
  assert.equal(platformFor("linux", "arm64", true).build, "server-alpine-arm64-web");
  assert.equal(platformFor("linux", "arm64", true).label, "linux-arm64 (musl)");
  const unsupported = platformFor("linux", "x64", true);
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.build, undefined);
});

test("download URLs follow latest or a pinned commit", () => {
  assert.equal(
    downloadUrl("https://update.code.visualstudio.com/", "server-linux-x64-web", "stable"),
    "https://update.code.visualstudio.com/latest/server-linux-x64-web/stable",
  );
  assert.equal(
    pinnedDownloadUrl("https://update.code.visualstudio.com", "server-darwin-arm64-web", "insider", "abc123"),
    "https://update.code.visualstudio.com/commit:abc123/server-darwin-arm64-web/insider",
  );
});

test("archive names and tar flags match the archive type", () => {
  assert.equal(archiveName("server-linux-x64-web", "tar.gz"), "server-linux-x64-web.tar.gz");
  assert.deepEqual(tarExtractArgs("/tmp/a.tar.gz", "tar.gz"), ["-xzf", "/tmp/a.tar.gz"]);
  assert.deepEqual(tarExtractArgs("/tmp/a.zip", "zip"), ["-xf", "/tmp/a.zip"]);
});
