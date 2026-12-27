import { pathToFileURL } from "node:url";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import messages from "../locales/en.mjs";
import { portfolioActionKind } from "../server/portfolio-actions.mjs";
import { briefEvents, briefProjects } from "../server/brief-events.mjs";
import { projectPlanTitleKey } from "../server/project-plan.mjs";
import { analysisLabelKey } from "../server/analysis-text.mjs";
import { sourcePlaceholder, projectContextTitle, continuationWork, continuationCaution, portableHandoff } from "../server/portable-handoff.mjs";
import { CAPTURE_LINK_LIMIT, captureLinks, isSimpleTodo, sessionStepChoices } from "../server/session-plan.mjs";
import { boundedTodoProgress } from "../server/todo-progress.mjs";
import { currentAcceptanceReceipt } from "../server/acceptance.mjs";
import { deliveryActions, deliveryEvidence } from "../server/delivery-versions.mjs";
import { readTranscriptRow, pastedToolLog } from "../server/manual-transcript.mjs";
import { pastedAntigravity } from "../server/antigravity-transcript.mjs";
import { createSessionInsights, verificationState } from "../server/session-insights.mjs";
import { createTranslator } from "../server/i18n.mjs";

const root = new URL("../client/", import.meta.url);
const normalizeEol = (text) => text.replace(/\r\n?/g, "\n");
const read = (name) => normalizeEol(fs.readFileSync(new URL(name, root), "utf8"));

const locale = [
  "    // English strings come from locales/en.mjs.",
  `    const EN_MESSAGES = Object.freeze(${JSON.stringify(messages)});`,
  `    const createTranslator = ${createTranslator.toString()};`,
  "    let localeService = null;",
  "    const activeLanguage = () => localeService?.getSnapshot?.()?.active || (typeof document !== 'undefined' ? document.documentElement?.lang : '') || 'en';",
  "    const t = createTranslator(EN_MESSAGES, activeLanguage);",
  "    const displayLocale = () => /^zh(?:-|$)/i.test(activeLanguage()) ? 'zh-CN' : 'en';",
  "    function useActiveLanguage() {",
  "      return React.useSyncExternalStore(",
  "        (notify) => localeService?.subscribe?.(notify) || (() => {}),",
  "        activeLanguage,",
  "        () => 'en',",
  "      );",
  "    }",
  "    function LocaleBoundary({ render }) {",
  "      useActiveLanguage();",
  "      return render();",
  "    }",
].join("\n");

// Both entries compile the exact same board. The native host registration stays
// outside the web bundle, and importing this module never writes a DSH artifact.
export function assembleClient({ web = false, adapter = "", version } = {}) {
  const included = new Set();
  const output =
    "// Generated from client/ and locales/en.mjs. Run npm run build:client after editing.\n" +
    read("main.js").replace(/^    \/\* include:([\w.-]+) \*\/$/gm, (_, name) => {
      if (name === "locale") return locale;
      if (name === "session-steps") return [
        `    const CAPTURE_LINK_LIMIT = ${CAPTURE_LINK_LIMIT};`,
        "    " + readTranscriptRow.toString(),
        "    " + pastedAntigravity.toString(),
        "    " + pastedToolLog.toString(),
        "    " + verificationState.toString(),
        "    " + createSessionInsights.toString(),
        "    " + captureLinks.toString(),
        "    " + briefEvents.toString(),
        "    " + briefProjects.toString(),
        "    " + deliveryEvidence.toString(),
        "    " + deliveryActions.toString(),
        "    " + portfolioActionKind.toString(),
        "    " + isSimpleTodo.toString(),
        "    " + sessionStepChoices.toString(),
        "    " + projectPlanTitleKey.toString(),
        "    " + analysisLabelKey.toString(),
        "    " + sourcePlaceholder.toString(),
        "    " + projectContextTitle.toString(),
        "    " + continuationWork.toString(),
        "    " + continuationCaution.toString(),
        "    " + portableHandoff.toString(),
      ].join("\n");
      if (name === "todo-progress") return "    " + boundedTodoProgress.toString();
      if (name === "acceptance") return "    " + currentAcceptanceReceipt.toString();
      if (included.has(name)) throw new Error("Duplicate client include: " + name);
      included.add(name);
      if (name === "board.css") {
        const css = read(name).replace(/\\|`|\$\{/g, (match) => "\\" + match);
        return "    const CSS = `" + css + "`;";
      }
      // Preserve literal whitespace, including inside multiline templates.
      return read(name).trimEnd();
    });

  const unexpanded = output.match(/\/\*\s*include:[\w.-]+\s*\*\//g);
  if (unexpanded) {
    throw new Error(`Unexpanded include directive(s) in client.js: ${unexpanded.join(", ")}`);
  }

  const diskFiles = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:js|css)$/.test(entry.name) && entry.name !== "main.js")
    .map((entry) => entry.name)
    .sort();
  const orphans = diskFiles.filter((name) => !included.has(name));
  if (orphans.length) {
    throw new Error(`Unreferenced file(s) in client/: ${orphans.join(", ")}`);
  }

  // Identify the UI users actually loaded, even when two local previews have
  // the same manifest version. Never include a machine path or a timestamp.
  const stamp = source => {
    const label = version ?? (web ? "Web" : JSON.parse(read("../package.json")).version);
    const id = createHash("sha256").update(source).update(normalizeEol(adapter)).digest("hex").slice(0, 10);
    return source.replace("    /* client:build */", () => "    const CLIENT_BUILD = " + JSON.stringify(label + " · " + id) + ";");
  };
  if (!web) return stamp(output);
  const start = "    /* board:start */", end = "    /* board:end */";
  const from = output.indexOf(start), to = output.indexOf(end);
  if (from < 0 || to <= from || output.lastIndexOf(start) !== from || output.lastIndexOf(end) !== to) {
    throw new Error("Missing or ambiguous shared board entry");
  }
  return stamp(output.slice(from + start.length, to));
}

export function buildClient() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/build-client.mjs [--check]");
    process.exit(0);
  }
  const unknown = args.filter((arg) => arg !== "--check");
  if (unknown.length) {
    console.error(`Unknown argument(s): ${unknown.join(", ")}`);
    process.exit(1);
  }
  const checkOnly = args.includes("--check");

  const output = assembleClient();
  const file = new URL("../client.js", import.meta.url);
  let previous;
  try { previous = fs.readFileSync(file, "utf8"); } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (checkOnly) {
    if (previous === undefined || normalizeEol(previous) !== output) {
      throw new Error("Run npm run build:client to update client.js");
    }
  } else if (previous !== output) {
    // Source-linked DSH watches this file. Do not reload it for equal bytes, and
    // never expose a truncated bundle while replacing one the host can serve.
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error("Refusing to replace a non-regular client.js");
    const temp = new URL(`../.client-${randomUUID()}.tmp`, import.meta.url);
    let fd, created = false;
    try {
      fd = fs.openSync(temp, "wx", existing ? existing.mode & 0o777 : 0o666);
      created = true;
      if (existing) fs.fchmodSync(fd, existing.mode & 0o777);
      fs.writeFileSync(fd, output);
      fs.closeSync(fd); fd = undefined;
      fs.renameSync(temp, file);
      created = false;
    } finally {
      try { if (fd !== undefined) fs.closeSync(fd); }
      finally { if (created) fs.rmSync(temp, { force: true }); }
    }
  }
}

// import.meta.main is unavailable in a few older Node releases. Resolve
// symlinks before comparing paths so --check also works from a linked checkout.
if (import.meta.main ?? (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url)) buildClient();
