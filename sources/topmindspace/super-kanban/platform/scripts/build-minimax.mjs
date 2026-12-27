import { createHash } from "node:crypto";
import fs, { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { zipSync } from "fflate";
import { REQUIRED_SERVER_FILES } from "../../scripts/validate.mjs";
import { buildWeb } from "../web/build.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ID = "super-kanban";
const OUTPUT = join(ROOT, "dist/minimax");
const PACKAGE_FILES = [
  ".minimax-plugin/plugin.json", "package.json", "catalog.json", "icon.png",
  "miniapp/miniapp.json", "miniapp/node/server.mjs", "README.md", "README.zh-CN.md",
];
const WEB_FILES = ["board.js", "index.html", "react-dom.js", "react.js", "react-dom.LICENSE.txt", "react.LICENSE.txt"];
const MARKET_PATH = ".agents/plugins/marketplace.json";
const MARKET_NAME = "topmindspace-super-kanban";

// Optional Git marketplace for clients that expose "Add plugin marketplace".
// This lives beside the plugin. The community catalog.json stays inside it.
function marketBytes({ name, version, displayName, description, category, author }) {
  return Buffer.from(JSON.stringify({
    name: MARKET_NAME,
    plugins: [{ name, version, displayName, description, category, author, source: { source: "local", path: "./" + ID } }],
  }, null, 2) + "\n");
}

async function marketTarget(root, create) {
  // Only the catalog file belongs to this builder. Never replace a sibling
  // directory or follow a .agents/plugins symlink to another checkout.
  for (const directory of [join(root, ".agents"), join(root, ".agents/plugins")]) {
    if (create) await mkdir(directory).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw new Error("Unsafe Mini App marketplace directory");
  }
  return join(root, MARKET_PATH);
}

// Git import and community PRs distribute the unpacked directory. Compare
// that exact tree to the verified archive before it leaves the build job.
export async function checkMiniMaxFolder(folder, files, { market = false } = {}) {
  if (basename(folder) !== ID || !(await lstat(folder)).isDirectory()) {
    throw new Error("Expected Mini App directory name " + ID + " and no symlink");
  }
  const missing = new Set(Object.keys(files));
  const directories = new Set();
  for (const key of missing) {
    for (let i = key.indexOf("/"); i !== -1; i = key.indexOf("/", i + 1)) {
      directories.add(key.slice(0, i));
    }
  }
  async function visit(path, prefix) {
    for (const name of await readdir(path)) {
      const key = prefix + "/" + name;
      const target = join(path, name);
      const info = await lstat(target);
      if (info.isDirectory() && directories.has(key)) {
        await visit(target, key);
        continue;
      }
      if (!missing.delete(key)) throw new Error("Unexpected Mini App entry: " + key);
      if (!info.isFile() || info.nlink !== 1) throw new Error("Expected an unlinked regular file: " + key);
      if (info.size !== files[key].length || !(await readFile(target)).equals(files[key])) {
        throw new Error("Mismatch between Mini App directory and ZIP: " + key);
      }
    }
  }
  await visit(folder, ID);
  if (missing.size) throw new Error("Missing Mini App file: " + missing.values().next().value);
  if (market) {
    const entry = await marketTarget(dirname(folder), false);
    const stat = await lstat(entry);
    const manifest = JSON.parse(Buffer.from(files[ID + "/.minimax-plugin/plugin.json"]));
    const expected = marketBytes(manifest);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expected.length || !(await readFile(entry)).equals(expected)) {
      throw new Error("Unexpected Mini App marketplace catalog: " + MARKET_PATH);
    }
  }
}

// Assemble in a new directory and archive only reviewed files.
async function assemble(folder) {
  const client = join(folder, "miniapp/client");
  await mkdir(client, { recursive: true });
  await buildWeb({ outDir: client });
  const web = await readdir(client, { withFileTypes: true });
  if (web.length !== WEB_FILES.length || web.some(file => !file.isFile() || !WEB_FILES.includes(file.name))) {
    throw new Error("Check the Mini App web payload and its license files");
  }
  const entries = {};
  let size = 0;
  async function add(name, source) {
    if (name.split("/").some(segment => !/^[a-zA-Z0-9._-]+$/.test(segment) || /^\.{1,2}$/.test(segment)) ||
        !(await lstat(source)).isFile()) {
      throw new Error("Expected a regular Mini App file: " + name);
    }
    const bytes = await readFile(source);
    size += bytes.length;
    if (bytes.length === 0 || bytes.length > 16 * 1024 ** 2 || size > 64 * 1024 ** 2) {
      throw new Error("Mini App file empty or over package limits: " + name);
    }
    entries[ID + "/" + name] = bytes;
    const target = join(folder, name);
    if (target !== source) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
    }
  }
  for (const name of PACKAGE_FILES) await add(name, join(ROOT, "platform/minimax", name));
  await add("LICENSE", join(ROOT, "LICENSE"));
  // The repository's reviewed inventory is the shared service module boundary.
  // Authentication is provided by MiniMax Code. No DSH plugin entry or profile.
  for (const name of [...REQUIRED_SERVER_FILES, "locales/en.mjs"]) {
    if (name !== "server/auth.mjs") await add("miniapp/node/" + name, join(ROOT, name));
  }
  for (const name of WEB_FILES) await add("miniapp/client/" + name, join(client, name));
  if (Object.keys(entries).length > 1024) throw new Error("Mini App has too many files");
  const manifest = JSON.parse(entries[ID + "/.minimax-plugin/plugin.json"]);
  if (manifest.name !== ID) throw new Error("Mini App directory and plugin name must match");
  // fflate encodes local calendar fields in both DOS headers. A fixed UTC
  // instant would shift those fields across machines in different zones.
  return { bytes: zipSync(entries, { level: 9, mtime: new Date(2000, 0, 1) }), manifest };
}

export async function buildMiniMax({ outDir = OUTPUT } = {}) {
  await mkdir(outDir, { recursive: true });
  const stage = await mkdtemp(join(outDir, ".build-"));
  const folder = join(outDir, ID);
  const archive = join(outDir, ID + ".zip");
  const outputs = [[ID, folder], ["package.zip", archive], ["package.sha256", archive + ".sha256"]];
  let preserveStage = false;
  try {
    const { bytes, manifest } = await assemble(join(stage, ID));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(stage, "package.zip"), bytes);
    await writeFile(join(stage, "package.sha256"), sha256 + "  " + ID + ".zip\n");
    const market = join(outDir, MARKET_PATH);
    await writeFile(join(stage, "marketplace.json"), marketBytes(manifest));
    outputs.push(["marketplace.json", market]);
    // Validate every destination before touching any previous output.
    const backups = [];
    for (const [name, target] of outputs) {
      if (target === market) await marketTarget(outDir, true);
      const previous = await lstat(target).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!previous) continue;
      if (target === folder) {
        const priorPlugin = previous.isDirectory() && await readFile(join(folder, ".minimax-plugin/plugin.json"), "utf8")
          .then(data => JSON.parse(data)?.name).catch(() => null);
        if (priorPlugin !== ID) throw new Error("Refusing to replace an unrelated directory");
      } else if (!previous.isFile()) {
        throw new Error("Refusing to replace a non-file Mini App archive, checksum or catalog");
      } else if (target === market && (!previous.size || previous.size > 65536 ||
          await readFile(target, "utf8").then(data => JSON.parse(data)?.name).catch(() => null) !== MARKET_NAME)) {
        throw new Error("Refusing to replace an unrelated marketplace catalog");
      }
      backups.push([target, join(stage, "previous-" + name)]);
    }
    // Keep every backup on this filesystem until the whole release is in
    // place. Undo completed renames even if staging the old release failed.
    const undo = [];
    try {
      const publish = outputs.map(([name, target]) => [join(stage, name), target]);
      for (const [from, to] of [...backups, ...publish]) {
        await fs.rename(from, to);
        undo.push([to, from]);
      }
    } catch (error) {
      const failures = [];
      for (const [from, to] of undo.reverse()) {
        try { await fs.rename(from, to); }
        catch (restoreError) { failures.push(restoreError); }
      }
      if (failures.length) {
        preserveStage = true;
        throw new AggregateError([error, ...failures], "Mini App rollback incomplete. Recovery files retained in " + stage);
      }
      throw error;
    }
    return { folder, archive, sha256, market };
  } finally {
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main ?? (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)) {
  const { sha256 } = await buildMiniMax();
  console.log("Built dist/minimax/super-kanban.zip  " + sha256);
}
