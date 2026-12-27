import test from "node:test";
import assert from "node:assert/strict";
import { resolveCommit } from "../miniapp/node/commit.mjs";

const SHA = "a".repeat(40);

test("resolveCommit returns a cached commit without calling GitHub", async () => {
  let calls = 0;
  const cache = { "1.148.0": SHA };
  const result = await resolveCommit("1.148.0", cache, () => assert.fail("must not persist"), {
    fetchImpl: async () => {
      calls += 1;
      throw new Error("network should not be used");
    },
  });
  assert.equal(result, SHA);
  assert.equal(calls, 0);
});

test("resolveCommit fetches the tag commit and persists it", async () => {
  const cache = {};
  const seen = [];
  let persisted = 0;
  const result = await resolveCommit("1.151.1", cache, () => {
    persisted += 1;
  }, {
    fetchImpl: async (url, options) => {
      seen.push({ url: String(url), headers: options.headers });
      return {
        ok: true,
        status: 200,
        async json() {
          return { sha: SHA };
        },
      };
    },
  });
  assert.equal(result, SHA);
  assert.equal(cache["1.151.1"], SHA);
  assert.equal(persisted, 1);
  assert.equal(seen[0].url, "https://api.github.com/repos/microsoft/vscode/commits/1.151.1");
  assert.match(seen[0].headers.accept, /github/);
  assert.ok(seen[0].headers["user-agent"]);
});

test("resolveCommit rejects missing releases clearly", async () => {
  await assert.rejects(
    resolveCommit("9.9.9", {}, () => {}, {
      fetchImpl: async () => ({ ok: false, status: 404, body: { cancel: async () => {} } }),
    }),
    /GitHub HTTP 404; check the version/,
  );
  await assert.rejects(
    resolveCommit("1.151.1", {}, () => {}, {
      fetchImpl: async () => ({ ok: true, status: 200, async json() { return {}; } }),
    }),
    /GitHub returned no commit/,
  );
  await assert.rejects(
    resolveCommit("1.151.1", {}, () => {}, {
      fetchImpl: async () => {
        throw new Error("offline");
      },
    }),
    /cannot resolve VS Code 1\.151\.1: offline/,
  );
});
