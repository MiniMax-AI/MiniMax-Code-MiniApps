import { createRequire } from "node:module";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assembleClient } from "../../scripts/build-client.mjs";

const require = createRequire(import.meta.url);

export async function buildWeb({ outDir }) {
  for (const name of ["react", "react-dom"]) {
    const root = dirname(require.resolve(name + "/package.json"));
    await copyFile(join(root, "umd", name + ".production.min.js"), join(outDir, name + ".js"));
    await copyFile(join(root, "LICENSE"), join(outDir, name + ".LICENSE.txt"));
  }
  const entry = (await Promise.all(["sessions.js", "minimax.js"].map(file =>
    readFile(new URL(file, import.meta.url), "utf8")))).join("\n");
  const { version } = JSON.parse(await readFile(new URL("../minimax/.minimax-plugin/plugin.json", import.meta.url), "utf8"));
  const script = '(() => {\n"use strict";\nconst React = window.React;\n' +
    assembleClient({ web: true, adapter: entry, version }) + "\n" + entry + "\n})();\n";
  await writeFile(join(outDir, "board.js"), script);
  await copyFile(new URL("./index.html", import.meta.url), join(outDir, "index.html"));
}
