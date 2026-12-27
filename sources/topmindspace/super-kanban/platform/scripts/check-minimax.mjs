// Validate a local candidate built from this checkout. No registry or desktop required.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { buildMiniMax, checkMiniMaxFolder } from "./build-minimax.mjs";

const { values } = parseArgs({ options: { folder: { type: "string" }, market: { type: "boolean" } } });
const folder = fileURLToPath(new URL("../../dist/minimax/super-kanban", import.meta.url));
const target = folder + ".zip";
const archive = await readFile(target);
const digest = createHash("sha256").update(archive).digest("hex");
assert.equal(await readFile(target + ".sha256", "utf8"), digest + "  super-kanban.zip\n", "ZIP checksum mismatch");
const outDir = await mkdtemp(join(tmpdir(), "sk-rebuild-"));
try {
  const fresh = await buildMiniMax({ outDir });
  assert.equal(digest, fresh.sha256, "MiniMax Code ZIP is stale or not reproducible");
} finally { await rm(outDir, { recursive: true, force: true }); }

const files = unzipSync(archive);
await checkMiniMaxFolder(folder, files, { market: true });
if (values.folder !== undefined) await checkMiniMaxFolder(resolve(values.folder), files, { market: values.market });
const read = name => Buffer.from(files["super-kanban/" + name]).toString("utf8");
const { version, name } = JSON.parse(read(".minimax-plugin/plugin.json"));
const { engines } = JSON.parse(read("miniapp/miniapp.json"));
const catalog = JSON.parse(read("catalog.json"));
assert.equal(name, "super-kanban");
assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
for (const [locale, guide] of [["en","README.md"], ["zh-CN","README.zh-CN.md"]]) {
  assert.equal(catalog[locale].readme || "README.md", guide);
  assert.ok(catalog[locale].description.includes(engines.mcode.replace(/^>=/, "")), "Stale host requirement in " + locale);
  const md = read(guide);
  // Keep these sections compatible with the community package validator.
  if (locale === "en") {
    assert.match(md, /^## Data & access\s*$/m, "Explain storage and permissions in the Mini App README");
    const tested = md.split(/^## Tested environment\s*$/m)[1]?.split(/^#{1,2} /m)[0] || "";
    const minimum = engines.mcode.replace(/^>=/, "");
    const versions = [...tested.matchAll(/MiniMax Code\D{0,16}(\d+\.\d+\.\d+)\b(?!-)/g)];
    assert.ok(versions.some(([, v]) => v.localeCompare(minimum, "en", { numeric: true }) >= 0),
      "Document a tested MiniMax Code version meeting " + minimum + " under ## Tested environment");
  }
  for (const term of [version, engines.mcode, "super-kanban.zip.sha256"]) {
    assert.ok(md.includes(term), guide + " must document " + term);
  }
  for (const [, url] of md.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!url.startsWith("#") && !url.startsWith("https://")) {
      assert.ok(files["super-kanban/" + url.split("#")[0]], "Missing link in ZIP: " + url);
    }
  }
}
console.log("Verified MiniMax Code folder and ZIP " + version + " (" + engines.mcode + ") · " + Object.keys(files).length + " files · SHA-256 " + digest);
