// src/client/api.ts
var MarketApiError = class extends Error {
  code;
  status;
  detail;
  constructor(code, message, status = 0, detail2) {
    super(message);
    this.name = "MarketApiError";
    this.code = code;
    this.status = status;
    this.detail = detail2;
  }
};
function toMarketApiError(error) {
  if (error instanceof MarketApiError) return error;
  if (error instanceof Error && error.name === "AbortError") {
    return new MarketApiError("REQUEST_CANCELLED", "The request was cancelled");
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return new MarketApiError("REQUEST_TIMEOUT", "The request timed out");
  }
  return new MarketApiError("NETWORK_ERROR", "Could not reach MiniApp Market");
}
function invalidResponse() {
  throw new MarketApiError("INVALID_RESPONSE", "MiniApp Market returned an invalid response");
}
function object(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalidResponse();
  return value;
}
function text(value) {
  if (typeof value !== "string") return invalidResponse();
  return value;
}
function requiredText(value) {
  const result = text(value);
  if (result.trim().length === 0) return invalidResponse();
  return result;
}
function directoryId(value) {
  const result = text(value);
  if (!result) return invalidResponse();
  return result;
}
function flag(value) {
  if (typeof value !== "boolean") return invalidResponse();
  return value;
}
function count(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalidResponse();
  return value;
}
function nullable(decoder, value) {
  return value === null ? null : decoder(value);
}
function optional(decoder, value) {
  return value === void 0 ? void 0 : decoder(value);
}
function array(decoder, value) {
  if (!Array.isArray(value)) return invalidResponse();
  return value.map(decoder);
}
function option(value, options) {
  const match = options.find((candidate) => candidate === value);
  if (match === void 0) return invalidResponse();
  return match;
}
function sourceRevision(value) {
  return requiredText(value);
}
function snapshotRevision(value) {
  return requiredText(value);
}
function targetRevision(value) {
  return requiredText(value);
}
function installedTargetRevision(value) {
  if (value === "absent") return invalidResponse();
  return targetRevision(value);
}
function permission(value) {
  const entry = object(value);
  const domain = requiredText(entry.domain);
  const item = requiredText(entry.item);
  const id = requiredText(entry.id);
  if (id !== `${domain}:${item}`) return invalidResponse();
  return { id, domain, item, risk: option(entry.risk, ["low", "medium", "high"]) };
}
function capabilityCounts(value) {
  const caps = object(value);
  return {
    skillsCount: nullable(count, caps.skillsCount),
    mcpServersCount: nullable(count, caps.mcpServersCount),
    agentsCount: nullable(count, caps.agentsCount),
    appsCount: nullable(count, caps.appsCount),
    hooksCount: nullable(count, caps.hooksCount),
    bindingsCount: nullable(count, caps.bindingsCount)
  };
}
function capabilityLists(value) {
  const caps = object(value);
  return {
    skills: array(text, caps.skills),
    mcpServers: array(text, caps.mcpServers),
    agents: array(text, caps.agents),
    apps: array(text, caps.apps),
    hooks: array(text, caps.hooks),
    hostBindings: array(text, caps.hostBindings)
  };
}
function localContext(value) {
  const ctx = object(value);
  return {
    selfPluginId: requiredText(ctx.selfPluginId),
    platformSupportsChanges: flag(ctx.platformSupportsChanges),
    pluginsDir: text(ctx.pluginsDir),
    pluginsDirSource: requiredText(ctx.pluginsDirSource),
    pluginsDirExists: flag(ctx.pluginsDirExists)
  };
}
function metadata(item) {
  return {
    pluginId: directoryId(item.pluginId),
    displayName: text(item.displayName),
    description: text(item.description),
    author: text(item.author),
    category: text(item.category),
    version: nullable(requiredText, item.version),
    minHostVersion: nullable(text, item.minHostVersion),
    minHostVersionKnown: flag(item.minHostVersionKnown),
    permissions: array(permission, item.permissions),
    permissionsKnown: flag(item.permissionsKnown),
    permissionsValid: flag(item.permissionsValid),
    permissionsDeclaration: object(item.permissionsDeclaration),
    unknownPermissions: array(text, item.unknownPermissions),
    capabilities: nullable(capabilityCounts, item.capabilities),
    capabilitiesKnown: flag(item.capabilitiesKnown),
    keywords: array(text, item.keywords)
  };
}
function installedPlugin(value) {
  const item = object(value);
  return {
    ...metadata(item),
    kind: "installed",
    path: requiredText(item.path),
    hasMiniApp: flag(item.hasMiniApp),
    validManifest: flag(item.validManifest),
    isSelf: flag(item.isSelf),
    marketManaged: flag(item.marketManaged),
    targetRevision: nullable(installedTargetRevision, item.targetRevision)
  };
}
function catalogItem(value) {
  const item = object(value);
  return {
    ...metadata(item),
    kind: "catalog",
    repoPath: requiredText(item.repoPath),
    zhTitle: text(item.zhTitle),
    enTitle: text(item.enTitle),
    zhDescription: text(item.zhDescription),
    enDescription: text(item.enDescription),
    zhCredit: text(item.zhCredit),
    enCredit: text(item.enCredit),
    zhReadme: nullable(text, item.zhReadme),
    enReadme: nullable(text, item.enReadme),
    authorDisplay: text(item.authorDisplay),
    exampleQueries: array(text, item.exampleQueries),
    iconPath: nullable(text, item.iconPath),
    darkIconPath: nullable(text, item.darkIconPath),
    versionKnown: flag(item.versionKnown),
    stale: flag(item.stale),
    fetchedAt: nullable(text, item.fetchedAt),
    permissionsProof: option(item.permissionsProof, ["commit", "branch", "unknown"])
  };
}
function backup(value) {
  const item = object(value);
  return {
    kind: "backup",
    pluginId: directoryId(item.pluginId),
    backupId: directoryId(item.backupId),
    version: nullable(text, item.version),
    reason: text(item.reason),
    createdAt: text(item.createdAt),
    fileCount: count(item.fileCount),
    path: requiredText(item.path),
    displayName: optional((entry) => nullable(text, entry), item.displayName) ?? null,
    targetRevision: nullable(targetRevision, item.targetRevision),
    managed: flag(item.managed),
    protected: flag(item.protected)
  };
}
function installed(value) {
  const result = object(value);
  return { context: localContext(result.context), items: array(installedPlugin, result.items) };
}
function backups(value) {
  const result = object(value);
  return { context: localContext(result.context), backups: array(backup, result.backups) };
}
function catalog(value) {
  const result = object(value);
  const snapshot = {
    items: array(catalogItem, result.items),
    sourceRevision: sourceRevision(result.sourceRevision),
    snapshotRevision: nullable(snapshotRevision, result.snapshotRevision),
    lastSyncAt: nullable(text, result.lastSyncAt),
    fromCache: flag(result.fromCache),
    staleWarning: nullable(text, result.staleWarning),
    cacheMiss: optional(flag, result.cacheMiss) ?? false
  };
  if (snapshot.cacheMiss) {
    if (snapshot.snapshotRevision !== null || snapshot.items.length !== 0) return invalidResponse();
  } else if (snapshot.snapshotRevision === null) {
    return invalidResponse();
  }
  return snapshot;
}
function readmeSections(value) {
  const sections = object(value);
  return { dataAndAccess: nullable(text, sections.dataAndAccess), testedEnv: nullable(text, sections.testedEnv) };
}
function bilingualSections(value) {
  const sections = object(value);
  return { zh: readmeSections(sections.zh), en: readmeSections(sections.en) };
}
function detail(value) {
  const result = object(value);
  const readme = object(result.readme);
  return {
    item: catalogItem(result.item),
    sourceRevision: sourceRevision(result.sourceRevision),
    snapshotRevision: snapshotRevision(result.snapshotRevision),
    capabilities: nullable(capabilityLists, result.capabilities),
    permissions: array(permission, result.permissions),
    minHostVersion: nullable(text, result.minHostVersion),
    readmeLoaded: flag(result.readmeLoaded),
    readme: {
      zh: nullable(text, readme.zh),
      en: nullable(text, readme.en),
      dataAndAccessSection: nullable(text, readme.dataAndAccessSection),
      testedEnvSection: nullable(text, readme.testedEnvSection),
      sections: optional(bilingualSections, readme.sections)
    }
  };
}
function settings(value) {
  const result = object(value);
  return {
    rawBaseUrl: text(result.rawBaseUrl),
    gitCloneUrl: text(result.gitCloneUrl),
    apiBaseUrl: text(result.apiBaseUrl),
    downloadMethod: option(result.downloadMethod, ["auto", "git", "api"]),
    maxBackupsPerPlugin: count(result.maxBackupsPerPlugin),
    hasGithubToken: flag(result.hasGithubToken)
  };
}
function pendingAction(value) {
  const result = object(value);
  return {
    type: requiredText(result.type),
    pluginId: text(result.pluginId),
    at: optional(text, result.at) ?? "",
    version: optional(text, result.version)
  };
}
function settingsResult(value) {
  const result = object(value);
  return { settings: settings(result.settings), sourceRevision: sourceRevision(result.sourceRevision) };
}
function bootstrap(value) {
  const result = object(value);
  return { ...localContext(result), ...settingsResult(result), pendingActions: array(pendingAction, result.pendingActions) };
}
function git(value) {
  const result = object(value);
  return { gitAvailable: flag(result.gitAvailable), gitVersion: nullable(text, result.gitVersion) };
}
function preview(value) {
  const result = object(value);
  return {
    pluginId: requiredText(result.pluginId),
    previewToken: requiredText(result.previewToken),
    intent: option(result.intent, ["install", "update", "reinstall"]),
    installedVersion: nullable(requiredText, result.installedVersion),
    version: requiredText(result.version),
    permissions: array(permission, result.permissions),
    permissionsKnown: flag(result.permissionsKnown),
    permissionsValid: flag(result.permissionsValid),
    unknownPermissions: array(text, result.unknownPermissions),
    permissionsDeclaration: object(result.permissionsDeclaration),
    sourceCommit: requiredText(result.sourceCommit),
    minHostVersion: nullable(text, result.minHostVersion)
  };
}
function ok(value) {
  if (object(value).ok !== true) return invalidResponse();
  return { ok: true };
}
function mutation(value) {
  const result = object(value);
  return {
    ...ok(result),
    pluginId: requiredText(result.pluginId),
    pendingActions: array(pendingAction, result.pendingActions),
    version: optional(text, result.version),
    restoredVersion: optional(text, result.restoredVersion),
    backupId: optional((entry) => nullable(text, entry), result.backupId),
    safetyBackupId: optional((entry) => nullable(text, entry), result.safetyBackupId)
  };
}
function requestError(value, status) {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const body = object(value);
    if (typeof body.code === "string" && /^[A-Z][A-Z0-9_]*$/u.test(body.code) && typeof body.error === "string" && body.error.trim() !== "") {
      return new MarketApiError(body.code, body.error, status, body.detail);
    }
  }
  return new MarketApiError("HTTP_ERROR", `Request failed (${status})`, status);
}
function pluginRoute(pluginId, source, snapshot, { icon: icon2 = false, cacheOnly = false } = {}) {
  const query = new URLSearchParams({ sourceRevision: source, snapshotRevision: snapshot });
  if (cacheOnly) query.set("cacheOnly", "1");
  return `plugin/${encodeURIComponent(pluginId)}${icon2 ? "/icon" : ""}?${query}`;
}
function createApi(fetcher = globalThis.fetch) {
  async function send(path, options) {
    try {
      return await fetcher(`/api/v2/${path}`, options);
    } catch (error) {
      throw toMarketApiError(error);
    }
  }
  async function json(response) {
    try {
      return await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) {
        if (!response.ok) throw requestError(null, response.status);
        return invalidResponse();
      }
      throw toMarketApiError(error);
    }
  }
  async function request(path, decode, options) {
    const response = await send(path, options);
    const value = await json(response);
    if (!response.ok) throw requestError(value, response.status);
    return decode(value);
  }
  function get(path, decode, signal) {
    return request(path, decode, { method: "GET", signal });
  }
  function write(path, decode, method, body, signal) {
    return request(path, decode, {
      method,
      signal,
      ...body === void 0 ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    });
  }
  async function mutate(path, input, signal) {
    const result = await write(path, mutation, "POST", input, signal);
    if (result.pluginId !== input.pluginId) return invalidResponse();
    return result;
  }
  return {
    bootstrap: (signal) => get("bootstrap", bootstrap, signal),
    git: (signal) => get("git", git, signal),
    installed: (signal) => get("installed", installed, signal),
    backups: (signal) => get("backups", backups, signal),
    catalog: (mode, signal) => get(mode === "sync" ? "catalog" : `catalog?${mode}=1`, catalog, signal),
    async detail(pluginId, source, snapshot, signal, cacheOnly = false) {
      const result = await get(pluginRoute(pluginId, source, snapshot, { cacheOnly }), detail, signal);
      if (result.item.pluginId !== pluginId || result.sourceRevision !== source || result.snapshotRevision !== snapshot) {
        return invalidResponse();
      }
      return result;
    },
    async icon(pluginId, source, snapshot, signal) {
      const response = await send(pluginRoute(pluginId, source, snapshot, { icon: true }), { signal });
      if (!response.ok) throw requestError(await json(response), response.status);
      const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      if (!mime || !["image/png", "image/jpeg", "image/webp"].includes(mime)) {
        return invalidResponse();
      }
      try {
        return await response.blob();
      } catch (error) {
        throw toMarketApiError(error);
      }
    },
    saveSettings: (input, signal) => write("settings", settingsResult, "POST", input, signal),
    clearCache: (signal) => write("cache/clear", ok, "POST", void 0, signal),
    dismissRestart: (signal) => write("restart-banner/dismiss", ok, "POST", void 0, signal),
    async preview(input, signal) {
      const result = await write("install-preview", preview, "POST", input, signal);
      if (result.pluginId !== input.pluginId || result.intent !== input.intent || !result.permissionsValid || result.installedVersion === null !== (input.intent === "install")) {
        return invalidResponse();
      }
      return result;
    },
    install: (input, signal) => mutate("install", { ...input, confirmPermissions: true }, signal),
    uninstall: (input, signal) => mutate("uninstall", { ...input, confirm: true }, signal),
    rollback: (input, signal) => mutate("rollback", { ...input, confirm: true }, signal),
    deleteBackup: (pluginId, backupId, signal) => write(`backups/${encodeURIComponent(pluginId)}/${encodeURIComponent(backupId)}`, ok, "DELETE", void 0, signal)
  };
}

// src/client/dom.ts
var SVG_NS = "http://www.w3.org/2000/svg";
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (typeof value === "object") {
      if (key === "dataset") {
        for (const [name, data] of Object.entries(value)) node.dataset[name] = String(data);
      } else if (key === "style") {
        Object.assign(node.style, value);
      }
    } else if (key === "text") {
      node.textContent = String(value);
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  append(node, children);
  return node;
}
function append(node, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (child instanceof Node) node.appendChild(child);
    else if (typeof child === "string" || typeof child === "number") {
      node.appendChild(document.createTextNode(String(child)));
    } else append(node, child);
  }
}
function icon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.appendChild(use);
  return svg;
}
function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing page element: ${id}`);
  return element;
}
function asRecord(value) {
  return typeof value === "object" && value !== null ? value : {};
}
function readStore(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? asRecord(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}
function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
  }
}
function initialsFor(title, id) {
  const source = (title || id || "?").trim();
  if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(source)) return source.slice(0, 2);
  const words = source.replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
}
function createIcons() {
  let controller = new AbortController();
  let observer;
  let loader;
  const cache = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new WeakMap();
  function reset(next) {
    controller.abort();
    controller = new AbortController();
    loader = next;
    cache.clear();
    observer?.disconnect();
    observer = void 0;
  }
  function iconBox2(id, title, className, remote = false) {
    let hue = 0;
    for (const character of id || title) hue = (hue * 31 + character.charCodeAt(0)) % 360;
    const fallback = h("span", { class: "monogram", text: initialsFor(title, id), "aria-hidden": "true" });
    fallback.style.background = `linear-gradient(135deg, hsl(${hue} 58% 52%), hsl(${(hue + 38) % 360} 62% 38%))`;
    const box = h("div", { class: className }, fallback);
    const load = loader;
    const { signal } = controller;
    if (!remote || !load) return box;
    const start = async () => {
      if (signal.aborted || !box.isConnected) return;
      try {
        let job = cache.get(id);
        if (!job) {
          job = load(id, signal);
          cache.set(id, job);
        }
        const blob = await job;
        if (signal.aborted || !box.isConnected) return;
        const url = URL.createObjectURL(blob);
        const img = h("img", { alt: "", decoding: "async" });
        img.addEventListener("load", () => {
          URL.revokeObjectURL(url);
          if (!signal.aborted && box.isConnected && img.naturalWidth) box.replaceChildren(img);
        }, { once: true });
        img.addEventListener("error", () => URL.revokeObjectURL(url), { once: true });
        img.src = url;
      } catch {
      }
    };
    if ("IntersectionObserver" in window) {
      observer ??= new IntersectionObserver((entries, instance) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          instance.unobserve(entry.target);
          pending.get(entry.target)?.();
        }
      });
      pending.set(box, start);
      observer.observe(box);
    } else queueMicrotask(start);
    return box;
  }
  return { reset, iconBox: iconBox2 };
}

// src/client/i18n.ts
function normalizeLanguage(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "en";
  if (raw.startsWith("zh")) return "zh-Hans";
  return "en";
}
function formatMessage(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, key) => {
    const value = params[key];
    if (value === void 0 || value === null) return match;
    return String(value);
  });
}
var en = {
  // ---- shell ----
  "app.title": "MiniApp Market",
  "app.subtitle": "Browse community MiniApps and review permissions",
  "app.browseOnly": "Browse only · Install on macOS or Windows",
  "search.placeholder": "Search MiniApps, authors, categories…",
  "search.ariaLabel": "Search MiniApps",
  "search.clear": "Clear search",
  "btn.sync": "Sync Latest",
  "btn.syncTitle": "Fetch the latest catalog from MiniMax-AI/MiniMax-Code-MiniApps",
  "btn.popout": "Open in a window",
  "btn.popoutTitle": "Pop this market out into its own window",
  "btn.popoutBack": "Dock back into the panel",
  "btn.settings": "Settings",
  "btn.settingsTitle": "Market settings",
  "btn.language": "Switch language",
  "btn.languageTitle": "Switch between Chinese and English",
  "btn.theme": "Switch theme",
  "btn.themeTitle": "Switch between light and dark",
  "btn.openPlugins": "Find MiniApps in the Sidebar",
  "btn.dismiss": "Dismiss",
  "btn.close": "Close",
  "btn.cancel": "Cancel",
  "btn.save": "Save",
  "btn.saving": "Saving…",
  "btn.working": "Working…",
  "btn.retry": "Retry",
  "btn.previewAgain": "Preview again",
  "btn.refresh": "Refresh",
  "btn.reload": "Reload",
  "tabs.ariaLabel": "Market sections",
  // ---- change notice banner ----
  "banner.title": "MiniApps updated",
  "banner.body": "Changes are saved without restarting MiniMax Code. If an older version still opens, save your work, stop that app in MiniApps → Runtime management, then open it again.",
  "banner.pending": "{count} recent change",
  "banner.pendingPlural": "{count} recent changes",
  "banner.dismissed": "Banner hidden until the next change",
  "banner.noHostNav": "Open the MiniApps page from the MiniMax Code sidebar to view your changes",
  "banner.openFailed": "Could not open the MiniApps page",
  // ---- tabs ----
  "tab.discover": "Discover",
  "tab.installed": "Installed",
  "tab.updates": "Updates",
  "tab.backups": "Backups",
  // ---- filters ----
  "filter.category": "Category",
  "filter.permissions": "Permissions",
  "filter.category.all": "All",
  "filter.perm.all": "All",
  "filter.perm.zero": "Zero Permissions",
  "filter.perm.has": "Has Permissions",
  "filter.reset": "Reset filters",
  "category.office": "Office",
  "category.studio": "Studio",
  "category.design-sites": "Design & Sites",
  "category.code": "Code",
  "category.business": "Business",
  "category.sales": "Sales",
  "category.productivity": "Productivity",
  "category.science-healthcare": "Science & Healthcare",
  "category.education": "Education",
  "category.other": "Other",
  // ---- statuses ----
  "status.installed": "Installed",
  "status.update_available": "Update Available",
  "status.self": "Self",
  "status.local_only": "Local",
  "status.not_installed": "Not installed",
  // ---- cards ----
  "card.zeroPermissions": "Zero Permissions",
  "card.permissionCount": "{count} Permission",
  "card.permissionCountPlural": "{count} Permissions",
  "card.viewInstall": "View & Install",
  "card.update": "Update",
  "card.details": "Details",
  "card.noDescription": "No description provided.",
  "card.by": "by {author}",
  // ---- empty states ----
  "empty.discover.title": "No MiniApps match",
  "empty.discover.body": "Try a different search term, or loosen the category and permission filters.",
  "empty.discover.cta": "Reset filters",
  "empty.installed.title": "Nothing installed yet",
  "empty.installed.browse": "You can browse the catalog and review each MiniApp’s permissions.",
  "empty.installed.body": "Browse Discover and install a MiniApp — it appears here with its version and quick actions.",
  "empty.installed.cta": "Browse Discover",
  "empty.updates.title": "Everything is up to date",
  "empty.updates.body": "No installed MiniApp has a newer version in the catalog right now.",
  "empty.filtered.title": "No results",
  "empty.filtered.body": "The current filters hide everything. Reset them to see the full list.",
  "empty.error.title": "Could not load the catalog",
  "empty.error.body": "The market service did not answer. Check that the MiniApp backend is running, then retry.",
  // ---- drawer ----
  "drawer.ariaLabel": "MiniApp details",
  "drawer.by": "by {author}",
  "drawer.unknownAuthor": "unknown author",
  "drawer.auditTitle": "Permissions & capabilities",
  "drawer.auditHint": "What this MiniApp asks the Host for. Review it before installing — these grants apply the moment it runs.",
  "drawer.auditLoading": "Reading the manifest…",
  "drawer.permNone": "No extra Host permissions declared",
  "drawer.permNoneHint": "This MiniApp runs with no privileged access to your chats, tools or devices.",
  "drawer.permCount": "{count} declared",
  "drawer.capTitle": "Bundled capabilities",
  "drawer.capNone": "No bundled skills, MCP servers, agents, hooks or apps.",
  "drawer.cap.skills": "Skills",
  "drawer.cap.mcpServers": "MCP servers",
  "drawer.cap.agents": "Agents",
  "drawer.cap.hooks": "Hooks",
  "drawer.cap.hostBindings": "Host bindings",
  "drawer.cap.apps": "Apps",
  "drawer.metaTitle": "Details",
  "drawer.meta.pluginId": "Plugin ID",
  "drawer.meta.repoPath": "Repo path",
  "drawer.meta.installedVersion": "Installed version",
  "drawer.meta.latestVersion": "Catalog version",
  "drawer.meta.minHost": "Minimum Host",
  "drawer.meta.category": "Category",
  "drawer.meta.author": "Author",
  "drawer.meta.installedPath": "Installed at",
  "drawer.meta.source": "Source",
  "drawer.meta.sourceLocal": "Local folder",
  "drawer.meta.sourceRegistry": "Registry",
  "drawer.meta.backups": "Backups",
  "drawer.readmeTitle": "README",
  "drawer.readmeZh": "中文 README",
  "drawer.readmeEn": "English README",
  "drawer.readmeEmpty": "This plugin ships no README.",
  "drawer.readmeMissingEn": "No English README for this plugin.",
  "drawer.readmeMissingZh": "No Chinese README for this plugin.",
  "drawer.dataAccess": "Data & access",
  "drawer.testedEnv": "Tested environment",
  "drawer.localBadge": "Installed locally",
  "drawer.detailError": "Could not load full details",
  "drawer.detailErrorBody": "Some plugin details could not be loaded. Try again.",
  "drawer.backupsLink": "View {count} backup",
  "drawer.backupsLinkPlural": "View {count} backups",
  "drawer.unmanagedNote": "Installed outside this market. Manage it from its original source.",
  "drawer.selfNote": "This is the marketplace you are using right now — it cannot uninstall itself.",
  // ---- actions ----
  "action.install": "Install MiniApp",
  "action.update": "Update to v{version}",
  "action.updateShort": "Update",
  "action.reinstall": "Reinstall",
  "action.uninstall": "Uninstall",
  "action.details": "Details",
  "action.protected": "Protected (Running Market App)",
  "action.restore": "Restore (Rollback)",
  "action.delete": "Delete",
  "action.openFolder": "Copy path",
  "action.viewBackups": "Backups",
  "action.copied": "Path copied",
  // ---- confirms ----
  "confirm.install.title": "Install {name}?",
  "confirm.install.sub": "v{version} will be downloaded and unpacked into your plugins folder.",
  "confirm.update.title": "Update {name} to v{version}?",
  "confirm.update.sub": "v{from} is backed up first, then v{version} is installed.",
  "confirm.reinstall.title": "Reinstall {name}?",
  "confirm.reinstall.sub": "The current copy is backed up, then v{version} is written again.",
  "confirm.uninstall.title": "Uninstall {name}?",
  "confirm.uninstall.sub": "The plugin folder is removed. A backup stays behind so you can roll back later.",
  "confirm.rollback.title": "Restore {name} to v{version}?",
  "confirm.rollback.sub": "The version on disk is backed up first, then backup {backupId} is restored.",
  "confirm.deleteBackup.title": "Delete this backup?",
  "confirm.deleteBackup.sub": "{name} v{version} — the backup is removed from disk permanently.",
  "confirm.targetPath": "Target path",
  "confirm.pluginId": "Plugin ID",
  "confirm.permissions": "Permissions",
  "confirm.minHost": "Minimum Host version",
  "confirm.version": "Version",
  "confirm.backupId": "Backup ID",
  "confirm.backupNote": "A safety backup of the current version is created before anything is replaced.",
  "confirm.installOk": "Install",
  "confirm.updateOk": "Update",
  "confirm.reinstallOk": "Reinstall",
  "confirm.uninstallOk": "Uninstall",
  "confirm.rollbackOk": "Restore",
  "confirm.deleteOk": "Delete",
  "confirm.selfBlocked": "This plugin is the running market — it cannot be removed.",
  // ---- toasts ----
  "toast.installed": "{name} v{version} installed",
  "toast.updated": "{name} updated to v{version}",
  "toast.reinstalled": "{name} v{version} reinstalled",
  "toast.uninstalled": "{name} uninstalled",
  "toast.rolledBack": "{name} restored to v{version}",
  "toast.backupDeleted": "Backup deleted",
  "toast.settingsSaved": "Settings saved",
  "toast.cacheCleared": "Catalog and icon cache cleared",
  "toast.synced": "Catalog synced",
  "toast.busy": "Another action is still running",
  "toast.loadedFromCache": "Registry unreachable — showing the cached catalog",
  "toast.backupSafety": "Safety backup {id} created",
  "toast.tokenCleared": "Saved GitHub token cleared",
  "toast.nothingToDo": "Nothing to do",
  // ---- settings ----
  "settings.title": "Settings",
  "settings.sub": "Where plugins live, how they are downloaded, and how many backups are kept.",
  "settings.envTitle": "Environment",
  "settings.pluginsDir": "Plugins directory",
  "settings.pluginsDirSource": "Detected via",
  "settings.sourceHostProfile": "Active MiniMax Code profile",
  "confirm.commit": "Commit",
  "settings.sourceUnresolved": "Could not verify the current profile",
  "drawer.profileUnavailable": "The current profile could not be verified. You can still browse.",
  "drawer.browseOnly": "Browse only on this device. To install, update, uninstall or restore MiniApps, use MiniMax Code 3.1.26 or later on macOS or Windows.",
  "error.HOST_PLUGIN_DIR_UNAVAILABLE": "The host plugins directory could not be verified. Plugin changes are disabled.",
  "settings.gitAvailable": "git {version}",
  "settings.gitMissing": "git not found",
  "settings.gitHintOn": "Git downloads are available for clone-based updates.",
  "settings.gitHintOff": "Git is unavailable. Select Auto or HTTP API to download.",
  "settings.downloadTitle": "Download & sources",
  "settings.downloadMethod": "Download method",
  "settings.method.auto": "Auto (git when available)",
  "settings.method.git": "Git clone",
  "settings.method.api": "HTTP API",
  "settings.rawBaseUrl": "Raw base URL",
  "settings.rawBaseUrlHint": "Raw file root for the catalog, manifests, icons and package files. The market adds the repository path.",
  "settings.gitCloneUrl": "Git clone URL",
  "settings.gitCloneUrlHint": "Full clone URL of the community repository for Git and Auto downloads.",
  "settings.apiBaseUrl": "API base URL",
  "settings.apiBaseUrlHint": "Use a GitHub-compatible API root that supports commits and Git trees. The market adds /repos/… automatically.",
  "settings.maxBackups": "Max backups per plugin",
  "settings.maxBackupsHint": "Between 1 and 20. Oldest backups are pruned first.",
  "settings.tokenTitle": "GitHub token",
  "settings.token": "Token",
  "settings.tokenPlaceholder": "ghp_… (stored write-only)",
  "settings.tokenSaved": "A token is saved on this machine.",
  "settings.tokenNone": "No token saved — public rate limits apply.",
  "settings.tokenClear": "Clear saved token",
  "settings.tokenClearQueued": "Token will be cleared when you save",
  "settings.tokenKeep": "Leave blank to keep the saved token",
  "settings.cacheTitle": "Cache",
  "settings.cacheHint": "Catalog metadata and plugin icons are re-fetched on the next sync.",
  "settings.clearCache": "Clear catalog & icon cache",
  "settings.cacheClearedInline": "Cache cleared",
  "settings.invalidNumber": "Enter a number between 1 and 20",
  "settings.invalidUrl": "Use HTTPS without credentials, a query or a fragment. HTTP is allowed on loopback only.",
  // ---- backups ----
  "backups.title": "Backups",
  "backups.sub": "Every install, update, uninstall and rollback keeps a copy you can restore.",
  "backups.empty": "No backups yet",
  "backups.emptyBody": "Backups appear here after you update, uninstall or roll back a plugin.",
  "backups.col.plugin": "Plugin",
  "backups.col.version": "Version",
  "backups.col.reason": "Reason",
  "backups.col.created": "Created",
  "backups.col.files": "Files",
  "backups.col.actions": "Actions",
  "backups.reason.update": "Before update",
  "backups.reason.uninstall": "Before uninstall",
  "backups.reason.rollback": "Before rollback",
  "backups.reason.reinstall": "Before reinstall",
  "backups.reason.install": "Before install",
  "backups.reason.manual": "Manual",
  "backups.reason.unknown": "Snapshot",
  "backups.count": "{count} backup",
  "backups.countPlural": "{count} backups",
  "backups.totalSize": "{files} files",
  "backups.loading": "Loading backups…",
  // ---- footer ----
  "footer.never": "never synced",
  "footer.lastSync": "Last sync {time}",
  "footer.syncing": "Syncing…",
  "footer.cacheHit": "from cache",
  "footer.live": "live",
  "footer.stats": "Catalog {total} · Installed locally {installed} · Updates {updates}",
  "footer.loadFailed": "Catalog unavailable",
  "footer.ready": "Ready",
  // ---- permission labels & risk ----
  "perm.risk.high": "High",
  "perm.risk.medium": "Medium",
  "perm.risk.low": "Low",
  "perm.agentRun.label": "Agent access",
  "perm.agentRun.desc": "Can start Agent turns that read and write files and run shell commands on your machine.",
  "perm.sessionRead.label": "Conversation access",
  "perm.sessionRead.desc": "Can list and read your chat conversations, including their text.",
  "perm.toolCall.label": "Tool access",
  "perm.toolCall.desc": "Can request and run Host tools, which may reach files, the network or other apps.",
  "perm.mic.label": "Microphone",
  "perm.mic.desc": "Can capture audio from your microphone while it is open.",
  "perm.camera.label": "Camera",
  "perm.camera.desc": "Can capture photos or video from your camera while it is open.",
  "perm.notifications.label": "System notifications",
  "perm.notifications.desc": "Can show desktop notifications, including while you are elsewhere.",
  "perm.navRead.label": "Navigation state",
  "perm.navRead.desc": "Can see which Host screen you are on, such as Home, Chat or Plugins.",
  "perm.connector.label": "{provider} connector",
  "perm.connector.desc": "Can read and act on the {provider} account connected to this Host.",
  "perm.deviceGeneric.label": "Device access",
  "perm.deviceGeneric.desc": "Can use a device capability declared by this MiniApp.",
  "perm.generic.label": "Host permission",
  "perm.generic.desc": "Declared by the plugin. Review the README before granting it.",
  // ---- errors ----
  "error.title": "Something went wrong",
  "error.PLUGIN_IN_USE": "The plugin is in use. Close its window or task, then try again.",
  "error.GITHUB_RATE_LIMITED": "GitHub rate limit reached. Add a token in Settings, or retry later.",
  "error.VALIDATION_FAILED": "The plugin failed validation, so nothing was written.",
  "error.SELF_PROTECTED": "This is the running market plugin — it cannot be uninstalled.",
  "error.HOST_UNSUPPORTED": "Plugin changes require MiniMax Code 3.1.26 or later on macOS or Windows.",
  "error.NOT_FOUND": "Not found. The plugin or backup may have moved.",
  "error.PLUGIN_NOT_FOUND": "That plugin is not in the catalog or on disk.",
  "error.BACKUP_NOT_FOUND": "That backup no longer exists.",
  "error.GIT_UNAVAILABLE": "Git is not installed, so the git download method cannot run.",
  "error.GITHUB_TOKEN_REQUIRED": "This repository needs a GitHub token. Add one in Settings.",
  "error.NETWORK": "Cannot reach the market service. Is the MiniApp backend running?",
  "error.DOWNLOAD_FAILED": "The download failed before the plugin could be unpacked.",
  "error.INVALID_MANIFEST": "The plugin manifest is not valid, so it was not installed.",
  "error.PERMISSION_DENIED": "The Host denied that action.",
  "error.BUSY": "Another operation is already running. Wait for it to finish.",
  "error.MUTATION_BUSY": "Another install, uninstall or rollback operation is already running.",
  "error.CONFIRMATION_REQUIRED": "Explicit confirmation is required before continuing.",
  "error.INVALID_ARGUMENTS": "One or more request parameters are invalid.",
  "error.INVALID_PLUGIN_ID": "Invalid plugin identifier.",
  "error.INSTALL_FAILED": "Could not complete the plugin installation.",
  "error.REQUEST_CANCELLED": "The request was cancelled.",
  "error.CATALOG_UNAVAILABLE": "The catalog service is temporarily unavailable.",
  "error.BACKUPS_UNAVAILABLE": "Could not read the backups. Retry to refresh the list.",
  "error.BACKUP_DIRECTORY_UNAVAILABLE": "The backup directory is unavailable.",
  "error.BACKUP_PROTECTED": "This backup may be needed to recover an interrupted change.",
  "error.CLIENT_UNAVAILABLE": "The market page is temporarily unavailable.",
  "error.CLIENT_UPGRADE_REQUIRED": "Reopen MiniApp Market from the MiniMax Code sidebar and try again.",
  "error.CONFIG_INVALID": "The market configuration is invalid.",
  "error.INSTALLED_UNAVAILABLE": "Could not read the installed MiniApps. Retry to refresh the list.",
  "error.INTENT_CHANGED": "The available action changed. Refresh the list and review the package again.",
  "error.LISTEN_FAILED": "The market service could not start.",
  "error.METHOD_NOT_ALLOWED": "The market service does not support this request method.",
  "error.PLUGIN_DIRECTORY_UNAVAILABLE": "The MiniApp installation directory is unavailable.",
  "error.PLUGIN_NOT_MARKET_MANAGED": "The market cannot verify ownership of this installation.",
  "error.SOURCE_CHANGED": "The download source changed. Refresh the catalog before continuing.",
  "error.TARGET_CHANGED": "The local MiniApp or backup changed. Refresh the list and review again.",
  "error.UNKNOWN": "Unexpected error.",
  "error.http": "Request failed ({status})."
};
var zhHans = {
  // ---- shell ----
  "app.title": "MiniApp 市场",
  "app.subtitle": "浏览社区 MiniApp，核对声明的权限",
  "app.browseOnly": "浏览模式 · macOS 和 Windows 支持安装",
  "search.placeholder": "搜索 MiniApp、作者、分类…",
  "search.ariaLabel": "搜索 MiniApp",
  "search.clear": "清空搜索",
  "btn.sync": "拉取最新源",
  "btn.syncTitle": "从 MiniMax-AI/MiniMax-Code-MiniApps 实时拉取最新插件源",
  "btn.popout": "在窗口中打开",
  "btn.popoutTitle": "把这个市场弹出为独立窗口",
  "btn.popoutBack": "收回面板内",
  "btn.settings": "设置",
  "btn.settingsTitle": "市场设置",
  "btn.language": "切换语言",
  "btn.languageTitle": "在中文与英文之间切换",
  "btn.theme": "切换主题",
  "btn.themeTitle": "在浅色与深色之间切换",
  "btn.openPlugins": "在侧栏找到轻应用",
  "btn.dismiss": "忽略",
  "btn.close": "关闭",
  "btn.cancel": "取消",
  "btn.save": "保存",
  "btn.saving": "保存中…",
  "btn.working": "处理中…",
  "btn.retry": "重试",
  "btn.previewAgain": "重新预览",
  "btn.refresh": "刷新",
  "btn.reload": "重新加载",
  "tabs.ariaLabel": "市场分区",
  // ---- change notice banner ----
  "banner.title": "轻应用已更新",
  "banner.body": "变更已保存，无需重启 MiniMax Code。若仍显示旧版本，请先保存工作，再到「轻应用 → 运行管理」停止该应用，然后重新打开。",
  "banner.pending": "{count} 项变更",
  "banner.pendingPlural": "{count} 项变更",
  "banner.dismissed": "本次变更期间不再提示",
  "banner.noHostNav": "请点击 MiniMax Code 左侧「轻应用」页面查看变更",
  "banner.openFailed": "打开轻应用页面失败",
  // ---- tabs ----
  "tab.discover": "发现",
  "tab.installed": "已安装",
  "tab.updates": "可更新",
  "tab.backups": "备份",
  // ---- filters ----
  "filter.category": "分类",
  "filter.permissions": "权限",
  "filter.category.all": "全部",
  "filter.perm.all": "全部",
  "filter.perm.zero": "零权限",
  "filter.perm.has": "有权限",
  "filter.reset": "重置筛选",
  "category.office": "办公",
  "category.studio": "工作室",
  "category.design-sites": "设计与站点",
  "category.code": "代码",
  "category.business": "商业",
  "category.sales": "销售",
  "category.productivity": "效率",
  "category.science-healthcare": "科学与医疗",
  "category.education": "教育",
  "category.other": "其他",
  // ---- statuses ----
  "status.installed": "已安装",
  "status.update_available": "可更新",
  "status.self": "自身",
  "status.local_only": "本地",
  "status.not_installed": "未安装",
  // ---- cards ----
  "card.zeroPermissions": "零权限",
  "card.permissionCount": "{count} 项权限",
  "card.permissionCountPlural": "{count} 项权限",
  "card.viewInstall": "查看并安装",
  "card.update": "更新",
  "card.details": "详情",
  "card.noDescription": "暂无简介。",
  "card.by": "作者 {author}",
  // ---- empty states ----
  "empty.discover.title": "没有匹配的 MiniApp",
  "empty.discover.body": "换个关键词，或放宽分类与权限筛选。",
  "empty.discover.cta": "重置筛选",
  "empty.installed.title": "还没有安装任何插件",
  "empty.installed.browse": "可以前往「发现」浏览社区轻应用，查看权限和使用说明。",
  "empty.installed.body": "去「发现」里挑一个安装，之后会在这里显示版本和快捷操作。",
  "empty.installed.cta": "去发现页看看",
  "empty.updates.title": "全部都是最新的",
  "empty.updates.body": "当前目录里没有比本地更新的版本。",
  "empty.filtered.title": "没有结果",
  "empty.filtered.body": "当前筛选把内容都过滤掉了，重置后可看到完整列表。",
  "empty.error.title": "目录加载失败",
  "empty.error.body": "市场服务没有响应。请确认 MiniApp 后端正在运行，然后重试。",
  // ---- drawer ----
  "drawer.ariaLabel": "MiniApp 详情",
  "drawer.by": "作者 {author}",
  "drawer.unknownAuthor": "未知作者",
  "drawer.auditTitle": "权限与能力",
  "drawer.auditHint": "这个 MiniApp 向宿主申请的权限。安装前请先核对——运行时会立即生效。",
  "drawer.auditLoading": "正在读取清单…",
  "drawer.permNone": "未申请任何额外的宿主权限",
  "drawer.permNoneHint": "它不会访问你的会话、工具或设备。",
  "drawer.permCount": "共 {count} 项",
  "drawer.capTitle": "内置能力",
  "drawer.capNone": "没有内置 Skill、MCP 服务、智能体、钩子或应用。",
  "drawer.cap.skills": "Skill",
  "drawer.cap.mcpServers": "MCP 服务",
  "drawer.cap.agents": "智能体",
  "drawer.cap.hooks": "钩子",
  "drawer.cap.hostBindings": "宿主绑定",
  "drawer.cap.apps": "应用",
  "drawer.metaTitle": "详细信息",
  "drawer.meta.pluginId": "插件 ID",
  "drawer.meta.repoPath": "仓库路径",
  "drawer.meta.installedVersion": "已安装版本",
  "drawer.meta.latestVersion": "目录版本",
  "drawer.meta.minHost": "最低宿主版本",
  "drawer.meta.category": "分类",
  "drawer.meta.author": "作者",
  "drawer.meta.installedPath": "安装位置",
  "drawer.meta.source": "来源",
  "drawer.meta.sourceLocal": "本地文件夹",
  "drawer.meta.sourceRegistry": "插件源",
  "drawer.meta.backups": "备份",
  "drawer.readmeTitle": "说明文档",
  "drawer.readmeZh": "中文 README",
  "drawer.readmeEn": "English README",
  "drawer.readmeEmpty": "这个插件没有附带 README。",
  "drawer.readmeMissingEn": "此插件没有英文 README。",
  "drawer.readmeMissingZh": "此插件没有中文 README。",
  "drawer.dataAccess": "数据与访问",
  "drawer.testedEnv": "测试环境",
  "drawer.localBadge": "本地已安装",
  "drawer.detailError": "完整详情加载失败",
  "drawer.detailErrorBody": "部分详情加载失败，请重试。",
  "drawer.backupsLink": "查看 {count} 个备份",
  "drawer.backupsLinkPlural": "查看 {count} 个备份",
  "drawer.unmanagedNote": "此插件不是由本市场安装的，请从原安装渠道管理。",
  "drawer.selfNote": "这就是你正在使用的市场本身，无法卸载自己。",
  // ---- actions ----
  "action.install": "安装 MiniApp",
  "action.update": "更新到 v{version}",
  "action.updateShort": "更新",
  "action.reinstall": "重新安装",
  "action.uninstall": "卸载",
  "action.details": "详情",
  "action.protected": "受保护（市场正在运行）",
  "action.restore": "恢复（回滚）",
  "action.delete": "删除",
  "action.openFolder": "复制路径",
  "action.viewBackups": "备份",
  "action.copied": "路径已复制",
  // ---- confirms ----
  "confirm.install.title": "安装 {name}？",
  "confirm.install.sub": "将下载 v{version} 并解压到插件目录。",
  "confirm.update.title": "把 {name} 更新到 v{version}？",
  "confirm.update.sub": "先备份 v{from}，再安装 v{version}。",
  "confirm.reinstall.title": "重新安装 {name}？",
  "confirm.reinstall.sub": "先备份当前副本，再重新写入 v{version}。",
  "confirm.uninstall.title": "卸载 {name}？",
  "confirm.uninstall.sub": "插件文件夹会被移除，但会保留一份备份，之后可以回滚。",
  "confirm.rollback.title": "把 {name} 恢复到 v{version}？",
  "confirm.rollback.sub": "先备份磁盘上的当前版本，再恢复备份 {backupId}。",
  "confirm.deleteBackup.title": "删除这个备份？",
  "confirm.deleteBackup.sub": "{name} v{version} —— 备份将从磁盘永久删除。",
  "confirm.targetPath": "目标路径",
  "confirm.pluginId": "插件 ID",
  "confirm.permissions": "权限",
  "confirm.minHost": "最低宿主版本",
  "confirm.version": "版本",
  "confirm.backupId": "备份 ID",
  "confirm.backupNote": "替换前会自动创建一份当前版本的安全备份。",
  "confirm.installOk": "安装",
  "confirm.updateOk": "更新",
  "confirm.reinstallOk": "重新安装",
  "confirm.uninstallOk": "卸载",
  "confirm.rollbackOk": "恢复",
  "confirm.deleteOk": "删除",
  "confirm.selfBlocked": "这是正在运行的市场插件，无法移除。",
  // ---- toasts ----
  "toast.installed": "{name} v{version} 已安装",
  "toast.updated": "{name} 已更新到 v{version}",
  "toast.reinstalled": "{name} v{version} 已重新安装",
  "toast.uninstalled": "{name} 已卸载",
  "toast.rolledBack": "{name} 已恢复到 v{version}",
  "toast.backupDeleted": "备份已删除",
  "toast.settingsSaved": "设置已保存",
  "toast.cacheCleared": "目录与图标缓存已清空",
  "toast.synced": "目录已同步",
  "toast.busy": "还有操作正在进行",
  "toast.loadedFromCache": "插件源不可达，正在显示缓存目录",
  "toast.backupSafety": "已创建安全备份 {id}",
  "toast.tokenCleared": "已清除保存的 GitHub Token",
  "toast.nothingToDo": "没有可执行的操作",
  // ---- settings ----
  "settings.title": "设置",
  "settings.sub": "插件放在哪里、怎么下载、保留多少份备份。",
  "settings.envTitle": "运行环境",
  "settings.pluginsDir": "插件目录",
  "settings.pluginsDirSource": "识别方式",
  "settings.sourceHostProfile": "当前 MiniMax Code 配置",
  "confirm.commit": "提交",
  "settings.sourceUnresolved": "无法确认当前配置",
  "drawer.profileUnavailable": "无法确认当前配置，仍可浏览。",
  "drawer.browseOnly": "当前设备仅支持浏览。请在 macOS 或 Windows 上使用 MiniMax Code 3.1.26 或更高版本安装、更新、卸载和回滚轻应用。",
  "error.HOST_PLUGIN_DIR_UNAVAILABLE": "无法确认宿主的插件目录，不能变更插件。",
  "settings.gitAvailable": "git {version}",
  "settings.gitMissing": "未找到 git",
  "settings.gitHintOn": "可以使用 git 克隆方式下载与更新。",
  "settings.gitHintOff": "未检测到 Git，请选择自动或 HTTP API 下载。",
  "settings.downloadTitle": "下载与来源",
  "settings.downloadMethod": "下载方式",
  "settings.method.auto": "自动（有 git 时用 git）",
  "settings.method.git": "Git 克隆",
  "settings.method.api": "HTTP API",
  "settings.rawBaseUrl": "Raw 基础地址",
  "settings.rawBaseUrlHint": "填写原始文件根地址，用于获取目录、清单、图标和包文件。市场会自动追加仓库路径。",
  "settings.gitCloneUrl": "Git 克隆地址",
  "settings.gitCloneUrlHint": "填写社区仓库的完整 Git 克隆地址，供 Git 和自动模式使用。",
  "settings.apiBaseUrl": "API 基础地址",
  "settings.apiBaseUrlHint": "填写支持查询提交和 Git 文件树的 API 根地址。市场会自动追加 /repos/… 路径。",
  "settings.maxBackups": "每个插件最多保留备份",
  "settings.maxBackupsHint": "1 到 20 之间，超出后先清理最旧的备份。",
  "settings.tokenTitle": "GitHub Token",
  "settings.token": "Token",
  "settings.tokenPlaceholder": "ghp_…（仅写入，不会回显）",
  "settings.tokenSaved": "本机已保存 Token。",
  "settings.tokenNone": "未保存 Token —— 使用公开速率限制。",
  "settings.tokenClear": "清除已保存的 Token",
  "settings.tokenClearQueued": "保存后将清除 Token",
  "settings.tokenKeep": "留空则保留已保存的 Token",
  "settings.cacheTitle": "缓存",
  "settings.cacheHint": "下次同步会重新拉取目录元数据与插件图标。",
  "settings.clearCache": "清除目录与图标缓存",
  "settings.cacheClearedInline": "缓存已清空",
  "settings.invalidNumber": "请输入 1 到 20 之间的数字",
  "settings.invalidUrl": "请填写不含账号、密码、查询参数或片段的 HTTPS 地址。仅本机回环地址可用 HTTP。",
  // ---- backups ----
  "backups.title": "备份",
  "backups.sub": "每次安装、更新、卸载和回滚都会留一份可恢复的副本。",
  "backups.empty": "还没有备份",
  "backups.emptyBody": "更新、卸载或回滚插件之后，备份会出现在这里。",
  "backups.col.plugin": "插件",
  "backups.col.version": "版本",
  "backups.col.reason": "原因",
  "backups.col.created": "创建时间",
  "backups.col.files": "文件数",
  "backups.col.actions": "操作",
  "backups.reason.update": "更新前",
  "backups.reason.uninstall": "卸载前",
  "backups.reason.rollback": "回滚前",
  "backups.reason.reinstall": "重装前",
  "backups.reason.install": "安装前",
  "backups.reason.manual": "手动",
  "backups.reason.unknown": "快照",
  "backups.count": "{count} 份备份",
  "backups.countPlural": "{count} 份备份",
  "backups.totalSize": "{files} 个文件",
  "backups.loading": "正在加载备份…",
  // ---- footer ----
  "footer.never": "尚未同步",
  "footer.lastSync": "上次同步 {time}",
  "footer.syncing": "同步中…",
  "footer.cacheHit": "来自缓存",
  "footer.live": "实时",
  "footer.stats": "社区目录 {total} · 本机已装 {installed} · 可更新 {updates}",
  "footer.loadFailed": "目录不可用",
  "footer.ready": "就绪",
  // ---- permission labels & risk ----
  "perm.risk.high": "高",
  "perm.risk.medium": "中",
  "perm.risk.low": "低",
  "perm.agentRun.label": "智能体权限",
  "perm.agentRun.desc": "可以启动智能体任务，读写本机文件并执行 shell 命令。",
  "perm.sessionRead.label": "会话读取",
  "perm.sessionRead.desc": "可以列出并读取你的对话内容。",
  "perm.toolCall.label": "工具调用",
  "perm.toolCall.desc": "可以申请并调用宿主工具，可能触达文件、网络或其他应用。",
  "perm.mic.label": "麦克风",
  "perm.mic.desc": "在打开时可以采集麦克风音频。",
  "perm.camera.label": "摄像头",
  "perm.camera.desc": "在打开时可以拍摄照片或视频。",
  "perm.notifications.label": "通知",
  "perm.notifications.desc": "可以发送桌面通知，即使你不在这个页面。",
  "perm.navRead.label": "界面状态",
  "perm.navRead.desc": "可以知道你当前在宿主的主页、对话还是插件页。",
  "perm.connector.label": "{provider} 连接器",
  "perm.connector.desc": "可以读取并操作本宿主上已连接的 {provider} 账号。",
  "perm.deviceGeneric.label": "设备权限",
  "perm.deviceGeneric.desc": "可以使用该 MiniApp 声明的一项设备能力。",
  "perm.generic.label": "宿主权限",
  "perm.generic.desc": "由插件声明。授予前请先阅读 README。",
  // ---- errors ----
  "error.title": "出错了",
  "error.PLUGIN_IN_USE": "插件正在使用中。请先关闭它的窗口或任务，然后重试。",
  "error.GITHUB_RATE_LIMITED": "GitHub 触发速率限制。可在设置里填写 Token，或稍后重试。",
  "error.VALIDATION_FAILED": "插件校验未通过，没有写入任何文件。",
  "error.SELF_PROTECTED": "这是正在运行的市场插件，无法卸载。",
  "error.HOST_UNSUPPORTED": "安装、更新、卸载和回滚插件需要 macOS 或 Windows 上的 MiniMax Code 3.1.26 或更高版本。",
  "error.NOT_FOUND": "未找到。插件或备份可能已被移动。",
  "error.PLUGIN_NOT_FOUND": "目录和磁盘上都没有这个插件。",
  "error.BACKUP_NOT_FOUND": "这个备份已不存在。",
  "error.GIT_UNAVAILABLE": "没有安装 git，无法使用 git 下载方式。",
  "error.GITHUB_TOKEN_REQUIRED": "该仓库需要 GitHub Token，请先在设置里填写。",
  "error.NETWORK": "无法连接市场服务，请确认 MiniApp 后端正在运行。",
  "error.DOWNLOAD_FAILED": "下载失败，插件没有解压。",
  "error.INVALID_MANIFEST": "插件清单不合法，未执行安装。",
  "error.PERMISSION_DENIED": "宿主拒绝了这个操作。",
  "error.BUSY": "已有操作在进行中，请等它结束。",
  "error.MUTATION_BUSY": "已有安装、卸载或回滚操作正在进行，请稍候。",
  "error.CONFIRMATION_REQUIRED": "继续之前需要你的明确确认。",
  "error.INVALID_ARGUMENTS": "请求参数不合法。",
  "error.INVALID_PLUGIN_ID": "插件 ID 不合法。",
  "error.INSTALL_FAILED": "插件安装未能完成。",
  "error.REQUEST_CANCELLED": "请求已取消。",
  "error.CATALOG_UNAVAILABLE": "插件目录服务暂不可用。",
  "error.BACKUPS_UNAVAILABLE": "无法读取备份。请重试以刷新列表。",
  "error.BACKUP_DIRECTORY_UNAVAILABLE": "备份目录不可用。",
  "error.BACKUP_PROTECTED": "恢复中断的变更时可能需要此备份。",
  "error.CLIENT_UNAVAILABLE": "市场页面暂不可用。",
  "error.CLIENT_UPGRADE_REQUIRED": "请从 MiniMax Code 侧栏重新打开 MiniApp 市场，再试一次。",
  "error.CONFIG_INVALID": "市场配置无效。",
  "error.INSTALLED_UNAVAILABLE": "无法读取已安装的轻应用。请重试以刷新列表。",
  "error.INTENT_CHANGED": "可执行的操作已变更。请刷新列表，并重新核对安装包。",
  "error.LISTEN_FAILED": "市场服务无法启动。",
  "error.METHOD_NOT_ALLOWED": "市场服务不支持此请求方法。",
  "error.PLUGIN_DIRECTORY_UNAVAILABLE": "轻应用安装目录不可用。",
  "error.PLUGIN_NOT_MARKET_MANAGED": "市场无法验证此安装的归属。",
  "error.SOURCE_CHANGED": "下载来源已变更。请先刷新目录再继续。",
  "error.TARGET_CHANGED": "本机轻应用或备份已变更。请刷新列表并重新核对。",
  "error.UNKNOWN": "未知错误。",
  "error.http": "请求失败（{status}）。"
};
var DICT = { en, "zh-Hans": zhHans };
function createTranslator(initialLanguage) {
  let language = normalizeLanguage(initialLanguage);
  function has(key) {
    return Object.hasOwn(DICT[language], key);
  }
  const t2 = (key, params) => {
    if (has(key)) return formatMessage(DICT[language][key], params);
    return Object.hasOwn(DICT.en, key) ? formatMessage(DICT.en[key], params) : key;
  };
  function setLanguage(next) {
    language = normalizeLanguage(next);
  }
  function getLanguage() {
    return language;
  }
  return { t: t2, has, setLanguage, getLanguage };
}

// src/client/ui.ts
var i18n = createTranslator("en");
var t = (key, params) => i18n.t(key, params);
var bilingual = (en2, zh) => document.documentElement.lang === "zh-Hans" ? zh : en2;
function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(bilingual("en-US", "zh-CN"), {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}
function errorText(error) {
  const { code } = asRecord(error);
  const raw = typeof code === "string" ? code.toUpperCase() : "";
  if (raw && i18n.has(`error.${raw}`)) return t(`error.${raw}`);
  if (raw.startsWith("HTTP_")) return t("error.http", { status: raw.slice(5) });
  if (raw) return `${t("error.UNKNOWN")} (${raw})`;
  return t("error.UNKNOWN");
}
function errorDetail(error) {
  const { message } = asRecord(error);
  return typeof message === "string" && message !== errorText(error) ? message.trim() : "";
}
var TOAST_ICONS = { success: "check", error: "alert", warn: "alert", info: "info" };
function toast(message, tone = "info", detail2 = "", action) {
  const node = h(
    "div",
    { class: `toast is-${tone}`, role: "status" },
    icon(TOAST_ICONS[tone], 15),
    h(
      "div",
      { class: "toast-msg" },
      h("span", { text: message }),
      detail2 ? h("span", { class: "toast-detail", text: detail2 }) : null,
      action ? h("button", { class: "link-btn", type: "button", onclick: action.run }, action.label) : null
    )
  );
  byId("toast-root").appendChild(node);
  const remove = () => {
    node.classList.add("is-leaving");
    window.setTimeout(() => node.remove(), 200);
  };
  if (!action) window.setTimeout(remove, tone === "error" ? 6200 : 3600);
  node.addEventListener("click", remove, { once: true });
}
function toastError(error) {
  toast(errorText(error), "error", errorDetail(error));
}

// src/client/dialogs.ts
var modalStack = [];
function closeTopModal() {
  const top = modalStack.at(-1);
  top?.close();
  return Boolean(top);
}
function openModal(options) {
  const root = byId("modal-root");
  const previous = document.activeElement;
  const layer = h("div", { class: "modal-layer" });
  const close = () => {
    if (!layer.parentNode) return;
    layer.remove();
    const stackIndex = modalStack.indexOf(entry);
    if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
    root.hidden = modalStack.length === 0;
    if (stackIndex === modalStack.length && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    options.onClose?.();
  };
  const modal = h(
    "div",
    {
      class: `modal${options.wide ? " is-wide" : ""}`,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": options.title
    },
    h(
      "div",
      { class: "modal-head" },
      h(
        "div",
        { class: "modal-head-text" },
        h("h2", { class: "modal-title", text: options.title }),
        options.sub ? h("p", { class: "modal-sub", text: options.sub }) : null
      ),
      h("button", { class: "modal-close", type: "button", "aria-label": t("btn.close"), onclick: close }, icon("close", 14))
    ),
    h("div", { class: "modal-body" }, ...options.bodyNodes ?? []),
    options.footerNodes?.length ? h("div", { class: "modal-foot" }, ...options.footerNodes) : null
  );
  const entry = { layer, modal, close };
  layer.addEventListener("mousedown", (event) => {
    if (event.target === layer) close();
  });
  layer.appendChild(modal);
  root.appendChild(layer);
  root.hidden = false;
  modalStack.push(entry);
  (modal.querySelector(".modal-foot .btn") ?? modal.querySelector(".modal-close"))?.focus();
  return entry;
}
function kvList(rows) {
  return h("div", { class: "kv-list" }, rows.map((row) => row && h(
    "div",
    { class: "kv" },
    h("span", { class: "kv-key", text: row.label }),
    h("span", { class: `kv-val${row.mono ? " is-mono" : ""}`, text: row.value == null || row.value === "" ? "—" : row.value })
  )));
}
function noticeNode(text2, tone) {
  return h("div", { class: `notice${tone ? ` is-${tone}` : ""}` }, icon("info", 14), h("span", { text: text2 }));
}
function confirmAction(config) {
  const cancel = h("button", { class: "btn btn-secondary", type: "button", onclick: () => modal.close() }, t("btn.cancel"));
  const confirm = h("button", {
    class: `btn ${config.danger ? "btn-danger" : "btn-primary"}`,
    type: "button",
    onclick: () => {
      config.onConfirm();
      modal.close();
    }
  }, config.confirmLabel);
  const bodyNodes = [];
  if (config.rows?.length) bodyNodes.push(kvList(config.rows));
  if (config.notice) bodyNodes.push(noticeNode(config.notice));
  const modal = openModal({ ...config, bodyNodes, footerNodes: [h("span", { class: "spacer" }), cancel, confirm] });
  return modal;
}

// miniapp/node/version.mjs
var VERSION_PATTERN = /^[vV]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
var NUMERIC_IDENTIFIER = /^[0-9]+$/u;
function isValidVersion(value) {
  if (typeof value !== "string") return false;
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) return false;
  const identifiers = match[1]?.split(".") ?? [];
  return identifiers.every((identifier) => !/^0[0-9]+$/u.test(identifier));
}
function parseVersionParts(value) {
  const text2 = (typeof value === "string" ? value : String(value ?? "")).trim().replace(/^[vV]/u, "");
  const buildIndex = text2.indexOf("+");
  const withoutBuild = buildIndex === -1 ? text2 : text2.slice(0, buildIndex);
  const preIndex = withoutBuild.indexOf("-");
  const coreText = preIndex === -1 ? withoutBuild : withoutBuild.slice(0, preIndex);
  const preText = preIndex === -1 ? "" : withoutBuild.slice(preIndex + 1);
  const [major = "", minor = "", patch = ""] = coreText.split(".");
  return {
    core: [major, minor, patch].map((part) => NUMERIC_IDENTIFIER.test(part) ? normalizeDigits(part) : "0"),
    pre: preText ? preText.split(".") : []
  };
}
function normalizeDigits(digits) {
  return digits.replace(/^0+(?=[0-9])/u, "");
}
function compare(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
function compareNumeric(left, right) {
  return compare(left.length, right.length) || compare(left, right);
}
function comparePreReleaseIdentifier(left, right) {
  const leftNumeric = NUMERIC_IDENTIFIER.test(left);
  const rightNumeric = NUMERIC_IDENTIFIER.test(right);
  if (leftNumeric && rightNumeric) return compareNumeric(normalizeDigits(left), normalizeDigits(right));
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return compare(left, right);
}
function compareSemver(a, b) {
  const left = parseVersionParts(a);
  const right = parseVersionParts(b);
  for (const [index, part] of left.core.entries()) {
    const verdict = compareNumeric(part, right.core[index]);
    if (verdict) return verdict;
  }
  if (left.pre.length === 0 || right.pre.length === 0) {
    return compare(right.pre.length, left.pre.length);
  }
  const shared = Math.min(left.pre.length, right.pre.length);
  for (let index = 0; index < shared; index += 1) {
    const verdict = comparePreReleaseIdentifier(left.pre[index], right.pre[index]);
    if (verdict) return verdict;
  }
  return compare(left.pre.length, right.pre.length);
}

// src/client/permissions.ts
var RISK_WEIGHT = Object.freeze({ high: 3, medium: 2, low: 1 });
function isRisk(value) {
  return value === "high" || value === "medium" || value === "low";
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function normalizedPermissionId(value) {
  if (typeof value.id === "string" && value.id.trim()) return value.id.trim();
  if (typeof value.domain === "string" && value.domain.trim() && typeof value.item === "string" && value.item.trim()) {
    return `${value.domain.trim()}:${value.item.trim()}`;
  }
  return "";
}
function permissionEntries(perms) {
  const out = [];
  const seen = /* @__PURE__ */ new Map();
  const push = (rawId, rawRisk) => {
    const id = rawId.trim();
    if (!id) return;
    const risk = isRisk(rawRisk) ? rawRisk : null;
    const existing = seen.get(id);
    if (existing) {
      if (risk && !existing.risk) existing.risk = risk;
      return;
    }
    const entry = { id, risk };
    seen.set(id, entry);
    out.push(entry);
  };
  const walk = (value) => {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value === "string") {
      push(value, null);
      return;
    }
    if (!isRecord(value)) return;
    const id = normalizedPermissionId(value);
    if (id) {
      push(id, value.risk);
      return;
    }
    for (const [key, sub] of Object.entries(value)) {
      if (sub === true) {
        push(key, null);
        continue;
      }
      if (!sub) continue;
      if (typeof sub === "string") {
        push(`${key}:${sub}`, null);
        continue;
      }
      if (Array.isArray(sub)) {
        for (const entry of sub) {
          if (typeof entry === "string" && entry.trim()) push(`${key}:${entry.trim()}`, null);
          else if (typeof entry === "number") push(`${key}:${entry}`, null);
          else if (isRecord(entry)) {
            const id2 = normalizedPermissionId(entry);
            if (id2) push(id2, entry.risk);
            else if (entry.id) push(`${key}:${String(entry.id)}`, entry.risk);
          }
        }
        continue;
      }
      if (isRecord(sub)) {
        for (const [deepKey, deepValue] of Object.entries(sub)) {
          if (deepValue === true) push(`${key}:${deepKey}`, null);
          else if (typeof deepValue === "string" && deepValue) push(`${key}:${deepKey}:${deepValue}`, null);
        }
      }
    }
  };
  walk(perms);
  return out;
}
function permissionList(perms) {
  return permissionEntries(perms).map((entry) => entry.id);
}
function permissionInfo(raw, riskOverride) {
  const entry = raw !== null && typeof raw === "object" ? raw : null;
  const value = String((entry ? entry.id : raw) || "").trim();
  const explicitRisk = isRisk(riskOverride) ? riskOverride : entry?.risk;
  const lower = value.toLowerCase();
  let info;
  if (lower === "agent:run") {
    info = { risk: "high", labelKey: "perm.agentRun.label", descKey: "perm.agentRun.desc" };
  } else if (lower === "session:read") {
    info = { risk: "high", labelKey: "perm.sessionRead.label", descKey: "perm.sessionRead.desc" };
  } else if (lower === "tool:call") {
    info = { risk: "high", labelKey: "perm.toolCall.label", descKey: "perm.toolCall.desc" };
  } else if (lower === "device:microphone") {
    info = { risk: "high", labelKey: "perm.mic.label", descKey: "perm.mic.desc" };
  } else if (lower === "device:camera") {
    info = { risk: "high", labelKey: "perm.camera.label", descKey: "perm.camera.desc" };
  } else if (lower === "device:notifications") {
    info = { risk: "medium", labelKey: "perm.notifications.label", descKey: "perm.notifications.desc" };
  } else if (lower === "host:navigation.read") {
    info = { risk: "low", labelKey: "perm.navRead.label", descKey: "perm.navRead.desc" };
  } else if (lower.startsWith("connector:")) {
    const provider = value.split(":").slice(1).join(":") || "connector";
    info = {
      risk: "medium",
      labelKey: "perm.connector.label",
      descKey: "perm.connector.desc",
      params: { provider }
    };
  } else if (lower.startsWith("device:")) {
    info = { risk: "medium", labelKey: "perm.deviceGeneric.label", descKey: "perm.deviceGeneric.desc" };
  } else {
    info = { risk: "medium", labelKey: "perm.generic.label", descKey: "perm.generic.desc" };
  }
  return isRisk(explicitRisk) ? { ...info, risk: explicitRisk } : info;
}
function highestRisk(perms) {
  const entries = permissionEntries(perms);
  let best = "low";
  for (const entry of entries) {
    const info = permissionInfo(entry.id, entry.risk);
    if (RISK_WEIGHT[info.risk] > RISK_WEIGHT[best]) best = info.risk;
  }
  return best;
}
function hasPermissions(item) {
  if (!item) return false;
  if (typeof item.hasPermissions === "boolean") return item.hasPermissions;
  return permissionEntries(item.permissions).length > 0;
}

// src/client/types.ts
var ABSENT_TARGET_REVISION = "absent";

// src/client/model.ts
var TABS = ["discover", "installed", "updates", "backups"];
var CATEGORY_FILTERS = [
  "all",
  "office",
  "studio",
  "design-sites",
  "code",
  "business",
  "sales",
  "productivity",
  "science-healthcare",
  "education",
  "other"
].map((id) => ({ id, labelKey: id === "all" ? "filter.category.all" : `category.${id}` }));
function isTab(value) {
  return TABS.some((tab) => tab === value);
}
function categorySlug(category) {
  const slug = category.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/-and-/g, "-").replace(/^-+|-+$/g, "");
  return CATEGORY_FILTERS.some((entry) => entry.id === slug) ? slug : "other";
}
function matchesPermissions(item, filter) {
  if (filter === "all") return true;
  if (filter === "unknown") return !item.permissionsKnown;
  if (!item.permissionsKnown) return false;
  return filter === "has" ? hasPermissions(item) : !hasPermissions(item);
}
function matchesQuery(item, query) {
  const shared = [item.pluginId, item.displayName, item.description, item.author, item.category, ...item.keywords];
  if (item.kind === "catalog") shared.push(item.zhTitle, item.enTitle, item.zhDescription, item.enDescription, ...item.exampleQueries);
  return shared.join("\n").toLowerCase().includes(query.trim().toLowerCase());
}
function usableContext(context) {
  return Boolean(context?.platformSupportsChanges && context.pluginsDir);
}
function canUninstall(item, installed2) {
  return installed2.phase === "ready" && usableContext(installed2.data.context) && item.validManifest && item.marketManaged && !item.isSelf && Boolean(item.targetRevision);
}
function canRestoreBackup(backup2, context) {
  return usableContext(context) && backup2.managed && Boolean(backup2.targetRevision);
}
function canDeleteBackup(backup2, context) {
  return Boolean(context?.pluginsDir) && backup2.managed && !backup2.protected;
}
function related(installed2, catalog2) {
  const byId2 = new Map(catalog2.map((item) => [item.pluginId, item]));
  return installed2.filter((item) => item.validManifest && item.marketManaged && !item.isSelf).map((item) => ({ installed: item, candidate: byId2.get(item.pluginId) }));
}
function marketplaceItems(tab, installed2, catalog2) {
  if (tab === "installed") return installed2.map((item) => ({ kind: "installed", item }));
  if (tab === "backups") return [];
  if (tab === "discover") {
    const byId2 = new Map(installed2.map((item) => [item.pluginId, item]));
    return catalog2.map((item) => ({ kind: "catalog", item, installed: byId2.get(item.pluginId) }));
  }
  const updates = [];
  for (const pair of related(installed2, catalog2)) {
    const { installed: local, candidate } = pair;
    if (candidate?.versionKnown && isValidVersion(candidate.version) && isValidVersion(local.version) && compareSemver(candidate.version, local.version) > 0) {
      updates.push({ kind: "update", item: candidate, installed: local });
    }
  }
  return updates;
}
function updateCountKnown(installed2, catalog2) {
  if (installed2.phase !== "ready" || !installed2.data.context.pluginsDir || catalog2.phase !== "ready" || catalog2.data.fromCache || catalog2.data.cacheMiss || catalog2.data.staleWarning || catalog2.data.items.some((item) => item.stale)) return false;
  return related(installed2.data.items, catalog2.data.items).every(({ installed: local, candidate }) => isValidVersion(local.version) && Boolean(candidate?.versionKnown && isValidVersion(candidate.version)));
}
function previewInput(item, installed2, sourceRevision2) {
  if (!sourceRevision2 || installed2.phase !== "ready" || !usableContext(installed2.data.context) || item.pluginId === installed2.data.context.selfPluginId) return null;
  const current = installed2.data.items.find((local) => local.pluginId === item.pluginId);
  if (!current) return { pluginId: item.pluginId, targetRevision: ABSENT_TARGET_REVISION, sourceRevision: sourceRevision2, intent: "install" };
  if (!canUninstall(current, installed2) || !current.targetRevision || !item.versionKnown || !isValidVersion(item.version) || !isValidVersion(current.version)) return null;
  const comparison = compareSemver(item.version, current.version);
  if (comparison < 0) return null;
  const intent = comparison > 0 ? "update" : "reinstall";
  return { pluginId: item.pluginId, targetRevision: current.targetRevision, sourceRevision: sourceRevision2, intent };
}
function statusOf(listing, selfPluginId) {
  const local = listing.kind === "installed" ? listing.item : listing.installed;
  if (local?.isSelf || selfPluginId === listing.item.pluginId) return "self";
  if (listing.kind === "update") return "update_available";
  if (listing.kind === "installed") return "installed";
  return local ? "installed" : "not_installed";
}
function versionText(version) {
  return version ? /^[vV]/.test(version) ? version : `v${version}` : "—";
}
function targetPath(context, pluginId) {
  const base = context.pluginsDir.replace(/[\\/]+$/, "");
  if (!base) return pluginId;
  return `${base}${base.includes("\\") ? "\\" : "/"}${pluginId}`;
}

// src/client/presentation.ts
function categoryLabel(value) {
  if (!value) return "";
  const entry = CATEGORY_FILTERS.find((item) => item.id === categorySlug(value));
  return entry ? t(entry.labelKey) : value;
}
function plainCredit(raw) {
  const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(raw);
  return (link ? link[1] : raw).replace(/[*_`]/g, "").trim();
}
function titleOf(item) {
  if (item.kind === "catalog") return bilingual(item.enTitle || item.zhTitle, item.zhTitle || item.enTitle) || item.displayName || item.pluginId;
  return item.displayName || item.pluginId;
}
function descOf(item) {
  return item.kind === "catalog" ? bilingual(item.enDescription || item.zhDescription, item.zhDescription || item.enDescription) || item.description : item.description;
}
function creditOf(item) {
  if (item.kind === "installed") return item.author;
  return plainCredit(bilingual(item.enCredit || item.zhCredit, item.zhCredit || item.enCredit)) || item.authorDisplay || item.author;
}
function restriction(context) {
  if (context?.platformSupportsChanges === false) return t("drawer.browseOnly");
  if (!context?.pluginsDir) return t("drawer.profileUnavailable");
  return "";
}
function unknownPermissionsLabel() {
  return bilingual("Permissions unverified", "权限未核实");
}
function branchPermissionsLabel() {
  return bilingual("Source branch declaration, unverified against this version", "来源分支声明，未与版本核对");
}
var STATUS_CLASSES = { installed: "is-installed", update_available: "is-update", self: "is-self", not_installed: "" };
function statusBadgeNode(listing, selfId) {
  const status = statusOf(listing, selfId);
  const cls = STATUS_CLASSES[status];
  return cls ? h("span", { class: `status-badge ${cls}` }, t(`status.${status}`)) : null;
}
function permissionPillNode(item) {
  if (!item.permissionsKnown) return h("span", { class: "perm-pill", text: unknownPermissionsLabel() });
  const label = item.kind === "catalog" && item.permissionsProof === "branch" ? branchPermissionsLabel() : void 0;
  const entries = permissionEntries(item.permissions);
  if (!entries.length) return h("span", { class: "perm-pill is-zero", title: label }, icon("check", 11), t("card.zeroPermissions"));
  const key = entries.length === 1 ? "card.permissionCount" : "card.permissionCountPlural";
  return h("span", { class: `perm-pill is-${highestRisk(entries)}`, title: label }, icon("shield", 11), t(key, { count: entries.length }));
}

// src/client/actions.ts
function createActions(deps) {
  const { api, local } = deps;
  let activePreview = null;
  let busy = false;
  function cancelPreview() {
    const previous = activePreview;
    activePreview = null;
    previous?.abort.abort();
    previous?.modal?.close();
  }
  function conflict() {
    toast(bilingual("This selection changed. Refresh and confirm the action again.", "选中的记录已变化，请刷新后重新确认。"), "warn");
  }
  async function commit(write, deleted) {
    if (busy) {
      toast(t("toast.busy"), "warn");
      return;
    }
    busy = true;
    deps.render();
    let succeeded = false;
    try {
      await write();
      succeeded = true;
    } catch (error) {
      const { backupId } = error instanceof MarketApiError ? asRecord(error.detail) : {};
      if (typeof backupId === "string" && backupId) {
        toast(errorText(error), "error", t("toast.backupSafety", { id: backupId }), {
          label: t("tab.backups"),
          run: () => deps.openRecovery(backupId)
        });
      } else toastError(error);
    } finally {
      deps.clearSelection();
      if (succeeded && deleted) local.forgetBackup(deleted.pluginId, deleted.backupId);
      else local.backups.invalidate();
      if (!deleted) local.installed.invalidate();
      const reads = [local.backups.load(true)];
      if (!deleted) reads.push(local.installed.load(true));
      busy = false;
      deps.render();
      await Promise.all(reads);
      if (succeeded && (local.backups.state.error || !deleted && local.installed.state.error)) {
        toast(bilingual("Operation completed, but the list could not be refreshed.", "操作已完成，列表刷新失败。"), "warn");
      }
    }
  }
  function matchesPreview(input) {
    const snapshot = local.installed.state;
    if (snapshot.phase !== "ready" || input.sourceRevision !== deps.sourceRevision()) return false;
    const item = snapshot.data.items.find((entry) => entry.pluginId === input.pluginId);
    if (input.intent === "install") return !item;
    return Boolean(item && canUninstall(item, snapshot) && item.targetRevision === input.targetRevision);
  }
  function confirmPreview(input, item, preview3, current) {
    const snapshot = local.installed.state.data;
    if (!snapshot) return;
    const title = titleOf(item);
    const raw = preview3.permissionsDeclaration;
    const permissionText = Object.keys(raw).length ? JSON.stringify(raw) : preview3.permissionsKnown ? permissionList(preview3.permissions).join(", ") || t("card.zeroPermissions") : unknownPermissionsLabel();
    const different = item.version !== preview3.version || item.minHostVersion !== preview3.minHostVersion || !item.permissionsKnown || permissionList(item.permissions).sort().join() !== permissionList(preview3.permissions).sort().join();
    const notice = different ? `${bilingual("The staged package differs from the catalog or contains previously unverified fields. Review the values above.", "暂存包与社区目录不同，或包含此前未核实的字段，请核对以上内容。")} ${t("confirm.backupNote")}` : t("confirm.backupNote");
    current.modal = confirmAction({
      title: t(`confirm.${preview3.intent}.title`, { name: title, version: preview3.version }),
      sub: t(`confirm.${preview3.intent}.sub`, { name: title, version: preview3.version, from: preview3.installedVersion ?? "" }),
      rows: [
        { label: t("confirm.pluginId"), value: preview3.pluginId, mono: true },
        preview3.installedVersion ? { label: t("drawer.meta.installedVersion"), value: versionText(preview3.installedVersion), mono: true } : null,
        { label: t("confirm.version"), value: versionText(preview3.version), mono: true },
        { label: t("confirm.targetPath"), value: targetPath(snapshot.context, preview3.pluginId), mono: true },
        { label: t("confirm.permissions"), value: permissionText },
        preview3.unknownPermissions.length ? { label: unknownPermissionsLabel(), value: preview3.unknownPermissions.join(", ") } : null,
        { label: t("confirm.commit"), value: preview3.sourceCommit, mono: true },
        { label: t("confirm.minHost"), value: preview3.minHostVersion ? `>=${preview3.minHostVersion}` : null, mono: true }
      ],
      notice,
      confirmLabel: t(`confirm.${preview3.intent}Ok`),
      onClose: () => {
        if (activePreview === current) activePreview = null;
      },
      onConfirm: () => {
        if (activePreview !== current || !matchesPreview(input)) return conflict();
        void commit(async () => {
          const result = await api.install({ pluginId: preview3.pluginId, previewToken: preview3.previewToken });
          deps.onMutation(result);
          toast(t("toast.installed", { name: title, version: result.version ?? preview3.version }), "success");
        });
      }
    });
  }
  async function preview2(input, item) {
    cancelPreview();
    if (!matchesPreview(input)) return conflict();
    const abort = new AbortController();
    const current = { abort, modal: null };
    activePreview = current;
    let completed = false;
    const progress = openModal({
      title: t("btn.working"),
      bodyNodes: [h(
        "p",
        { class: "inline-row" },
        icon("refresh", 14),
        bilingual("Preparing the package for review…", "正在准备待核对的安装包…")
      )],
      onClose: () => {
        if (!completed && activePreview === current) cancelPreview();
      }
    });
    current.modal = progress;
    try {
      const snapshot = await deps.requestPreview(input, abort.signal);
      if (activePreview !== current) return;
      completed = true;
      progress.close();
      if (!matchesPreview(input) || !snapshot.permissionsValid) {
        cancelPreview();
        conflict();
        return;
      }
      confirmPreview(input, item, snapshot, current);
    } catch (error) {
      if (activePreview !== current) return;
      cancelPreview();
      toastError(error);
      if (error instanceof Error && "status" in error && error.status === 409) {
        void local.installed.load(true);
        if ("code" in error && (error.code === "SOURCE_CHANGED" || error.code === "STALE_CATALOG")) deps.onSourceConflict();
      }
    }
  }
  function uninstall(item) {
    const snapshot = local.installed.state;
    const revision = item.targetRevision;
    if (!revision || !canUninstall(item, snapshot) || !snapshot.data) return conflict();
    const { context } = snapshot.data;
    const name = titleOf(item);
    confirmAction({
      title: t("confirm.uninstall.title", { name }),
      sub: t("confirm.uninstall.sub", { name }),
      rows: [
        { label: t("confirm.pluginId"), value: item.pluginId, mono: true },
        { label: t("confirm.version"), value: versionText(item.version), mono: true },
        { label: t("confirm.targetPath"), value: targetPath(context, item.pluginId), mono: true }
      ],
      notice: t("confirm.backupNote"),
      danger: true,
      confirmLabel: t("confirm.uninstallOk"),
      onConfirm: () => {
        const fresh2 = local.installed.state;
        const target = fresh2.data?.items.find((entry) => entry.pluginId === item.pluginId);
        if (!target || target.targetRevision !== revision || !canUninstall(target, fresh2)) return conflict();
        void commit(async () => {
          const result = await api.uninstall({ pluginId: item.pluginId, targetRevision: revision });
          deps.onMutation(result);
          toast(t("toast.uninstalled", { name }), "success");
          if (result.backupId) toast(t("toast.backupSafety", { id: result.backupId }));
        });
      }
    });
  }
  function backupAction(backup2, mode) {
    const snapshot = local.backups.state;
    const deleting = mode === "delete";
    const canChange = deleting ? canDeleteBackup : canRestoreBackup;
    if (snapshot.phase !== "ready" || !canChange(backup2, snapshot.data.context)) return conflict();
    const name = backup2.displayName || backup2.pluginId;
    const version = backup2.version ?? "?";
    const key = deleting ? "deleteBackup" : "rollback";
    confirmAction({
      title: t(`confirm.${key}.title`, { name, version }),
      sub: t(`confirm.${key}.sub`, { name, version, backupId: backup2.backupId }),
      rows: [
        { label: t("confirm.pluginId"), value: backup2.pluginId, mono: true },
        deleting ? null : { label: t("confirm.version"), value: versionText(backup2.version), mono: true },
        { label: t("confirm.backupId"), value: backup2.backupId, mono: true },
        deleting ? { label: t("backups.col.created"), value: formatDateTime(backup2.createdAt) } : { label: t("confirm.targetPath"), value: targetPath(snapshot.data.context, backup2.pluginId), mono: true }
      ],
      notice: deleting ? void 0 : t("confirm.backupNote"),
      danger: deleting,
      confirmLabel: t(deleting ? "confirm.deleteOk" : "confirm.rollbackOk"),
      onConfirm: () => {
        const fresh2 = local.backups.state;
        const target = fresh2.data?.backups.find((entry) => entry.pluginId === backup2.pluginId && entry.backupId === backup2.backupId);
        if (fresh2.phase !== "ready" || !target || !canChange(target, fresh2.data.context) || (deleting ? target.path !== backup2.path : !backup2.targetRevision || target.targetRevision !== backup2.targetRevision)) return conflict();
        const revision = backup2.targetRevision;
        void commit(async () => {
          if (deleting) {
            await api.deleteBackup(backup2.pluginId, backup2.backupId);
            toast(t("toast.backupDeleted"), "success");
          } else if (revision) {
            const result = await api.rollback({ pluginId: backup2.pluginId, backupId: backup2.backupId, targetRevision: revision });
            deps.onMutation(result);
            toast(t("toast.rolledBack", { name, version: result.restoredVersion ?? version }), "success");
          }
        }, deleting ? backup2 : void 0);
      }
    });
  }
  return { get busy() {
    return busy;
  }, preview: preview2, uninstall, backupAction, cancelPreview };
}

// src/client/backups.ts
var { iconBox } = createIcons();
var REASON_KEYS = Object.fromEntries(
  ["update", "uninstall", "rollback", "reinstall", "install", "manual"].map((reason) => [reason, `backups.reason.${reason}`])
);
function backupReasonLabel(reason) {
  const key = REASON_KEYS[reason.toLowerCase()];
  return key ? t(key) : reason ? String(reason) : t("backups.reason.unknown");
}
function renderBackups(root, state, installed2, busy, events) {
  const context = state.data?.context;
  const blocked = state.phase === "ready" ? restriction(context) : bilingual("Refresh backup records to make changes", "刷新备份记录后可操作");
  const list = state.data?.backups ?? [];
  const header = h(
    "div",
    { class: "backup-summary" },
    h("h2", { text: t("backups.title") }),
    h(
      "span",
      { class: "chip" },
      context?.pluginsDir ? t(list.length === 1 ? "backups.count" : "backups.countPlural", { count: list.length }) : "—"
    ),
    h(
      "button",
      { class: "btn btn-secondary btn-sm", type: "button", onclick: events.retry },
      icon("refresh", 14),
      t("btn.refresh")
    ),
    h("span", { class: "spacer", style: { flex: "1" } }),
    h("span", { class: "faint", text: blocked || t("backups.sub"), style: { fontSize: "11px" } })
  );
  const container = h("div", { class: "section" }, header);
  if (state.phase === "ready" && !context?.pluginsDir) {
    container.appendChild(noticeNode(t("drawer.profileUnavailable"), "warn"));
  }
  if (state.error) {
    container.appendChild(noticeNode(errorText(state.error), "warn"));
  }
  if (state.phase === "stale" && list.length) {
    container.appendChild(noticeNode(bilingual("Showing previous backup records", "正在显示上次读取的备份记录"), "warn"));
  }
  if (state.phase === "loading" && !list.length) {
    container.appendChild(
      h(
        "div",
        { class: "backups-skeleton" },
        ...Array.from({ length: 4 }, () => h("div", { class: "sk-line w-100", style: { height: "34px" } }))
      )
    );
  } else if (!list.length && state.phase === "ready" && context?.pluginsDir) {
    container.appendChild(
      h(
        "div",
        { class: "empty" },
        h("div", { class: "empty-icon" }, icon("database", 22)),
        h("div", { class: "empty-title", text: t("backups.empty") }),
        h("p", { class: "empty-body", text: t("backups.emptyBody") })
      )
    );
  } else if (list.length) {
    const table = h("div", { class: "backup-list" });
    table.appendChild(
      h(
        "div",
        { class: "backup-row is-head" },
        h("span", { text: t("backups.col.plugin") }),
        h("span", { text: t("backups.col.version") }),
        h("span", { class: "backup-col-reason", text: t("backups.col.reason") }),
        h("span", { class: "backup-col-created", text: t("backups.col.created") }),
        h("span", { class: "backup-col-files", text: t("backups.col.files") }),
        h("span", { text: t("backups.col.actions"), style: { textAlign: "right" } })
      )
    );
    for (const backup2 of list) {
      const item = installed2.find((local) => local.pluginId === backup2.pluginId);
      const title = backup2.displayName || (item ? titleOf(item) : backup2.pluginId);
      const ready = !busy && state.phase === "ready";
      const owner = backup2.managed ? "" : bilingual("Backup ownership unverified", "备份归属未核实");
      const restoreReason = owner || blocked;
      const deleteReason = owner || (backup2.protected ? bilingual("Recovery backup. Restore it to recover this MiniApp.", "恢复用备份，可用于恢复此轻应用。") : "");
      table.appendChild(
        h(
          "div",
          { class: "backup-row", dataset: { backupId: backup2.backupId }, tabindex: -1 },
          h(
            "div",
            { class: "backup-main" },
            iconBox(backup2.pluginId, title, "backup-icon"),
            h(
              "div",
              { class: "backup-titles" },
              h("span", { class: "backup-title", text: title || backup2.pluginId }),
              h("span", { class: "backup-id", text: backup2.pluginId }),
              owner || backup2.protected ? h("span", { class: "field-hint", text: deleteReason }) : null
            )
          ),
          h("span", { class: "backup-cell mono", text: versionText(backup2.version) }),
          h("span", { class: "backup-cell backup-col-reason", text: backupReasonLabel(backup2.reason) }),
          h("span", { class: "backup-cell backup-col-created", text: formatDateTime(backup2.createdAt) }),
          h("span", {
            class: "backup-cell backup-col-files",
            text: Number.isFinite(Number(backup2.fileCount)) ? String(backup2.fileCount) : "—"
          }),
          h(
            "div",
            { class: "backup-actions" },
            h(
              "button",
              {
                class: "btn btn-secondary btn-sm",
                type: "button",
                disabled: !ready || !canRestoreBackup(backup2, context),
                title: restoreReason,
                onclick: () => events.restore(backup2)
              },
              icon("rotate", 13),
              t("action.restore")
            ),
            h(
              "button",
              {
                class: "btn btn-ghost btn-sm",
                type: "button",
                "aria-label": t("action.delete"),
                disabled: !ready || !canDeleteBackup(backup2, context),
                title: deleteReason,
                onclick: () => events.delete(backup2)
              },
              icon("trash", 13)
            )
          )
        )
      );
    }
    container.appendChild(table);
  }
  root.replaceChildren(container);
}

// src/client/catalog.ts
var MAX_REMOTE_REQUESTS = 3;
var CACHE_TTL_MS = 15 * 6e4;
var priority = { preview: 0, detail: 1, catalog: 2, git: 2, icon: 3 };
function cancelled() {
  return new MarketApiError("REQUEST_CANCELLED", "The request was cancelled");
}
function staleCatalog() {
  return new MarketApiError("STALE_CATALOG", "The community catalog changed. Refresh and try again.", 409);
}
function createRequestQueue() {
  const pending = [];
  const running = /* @__PURE__ */ new Set();
  let disposed = false;
  function pump() {
    if (disposed) return;
    while (running.size < MAX_REMOTE_REQUESTS) {
      const iconActive = [...running].some((job2) => job2.kind === "icon");
      const index = pending.findIndex((job2) => job2.kind !== "icon" || !iconActive);
      if (index < 0) break;
      const [job] = pending.splice(index, 1);
      running.add(job);
      job.start();
    }
  }
  function run(kind, work, signal) {
    if (disposed || signal?.aborted) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      let timer;
      let finished = false;
      function release() {
        if (finished) return false;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const index = pending.indexOf(job);
        if (index >= 0) pending.splice(index, 1);
        running.delete(job);
        pump();
        return true;
      }
      function onAbort() {
        job.cancel(cancelled());
      }
      const job = {
        kind,
        cancel(error) {
          if (finished) return;
          controller.abort(error);
          if (release()) reject(error);
        },
        start() {
          timer = setTimeout(
            () => job.cancel(new MarketApiError("REQUEST_TIMEOUT", "The request timed out")),
            kind === "preview" ? 18e4 : 6e4
          );
          Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return work(controller.signal);
          }).then((result) => {
            if (release()) resolve(result);
          }, (error) => {
            if (release()) reject(toMarketApiError(error));
          });
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.push(job);
      pending.sort((left, right) => priority[left.kind] - priority[right.kind]);
      pump();
    });
  }
  return {
    run,
    dispose() {
      disposed = true;
      for (const job of [...running, ...pending]) job.cancel(cancelled());
    }
  };
}
function withScope(scope, signal) {
  return signal ? AbortSignal.any([scope, signal]) : scope;
}
function fresh(snapshot) {
  if (snapshot.cacheMiss || snapshot.staleWarning || !snapshot.lastSyncAt) return false;
  return Date.now() - Date.parse(snapshot.lastSyncAt) < CACHE_TTL_MS;
}
function createCatalogResources(api, onChange) {
  const queue = createRequestQueue();
  let state = { phase: "idle", data: null, error: null, requestId: 0 };
  let active = null;
  let sourceRevision2 = null;
  let sourceScope = new AbortController();
  let snapshotScope = new AbortController();
  let disposed = false;
  function setSource(source) {
    if (source === sourceRevision2) return;
    sourceScope.abort();
    sourceScope = new AbortController();
    sourceRevision2 = source;
  }
  function publish(next) {
    if (next.data) setSource(next.data.sourceRevision);
    if (state.data?.sourceRevision !== next.data?.sourceRevision || state.data?.snapshotRevision !== next.data?.snapshotRevision) {
      snapshotScope.abort();
      snapshotScope = new AbortController();
    }
    state = next;
    onChange();
  }
  function settle(data, requestId) {
    publish({
      phase: data.staleWarning ? "stale" : "ready",
      data,
      error: null,
      requestId
    });
  }
  function load(force = false) {
    if (disposed) return Promise.resolve();
    if (!force && active) return active.promise;
    if (!force && state.phase === "ready" && fresh(state.data)) return Promise.resolve();
    active?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const requestId = state.requestId + 1;
    const current = () => !disposed && !signal.aborted && state.requestId === requestId;
    const read = (mode) => queue.run("catalog", (remoteSignal) => api.catalog(mode, remoteSignal), signal);
    const promise = Promise.resolve().then(async () => {
      if (!current()) return;
      try {
        if (!force) {
          const cached = await read("cacheOnly");
          if (!current()) return;
          if (fresh(cached)) {
            settle(cached, requestId);
            return;
          }
          setSource(cached.sourceRevision);
          publish({ phase: "loading", data: cached.cacheMiss ? null : cached, error: null, requestId });
        }
        const result = await read(force ? "refresh" : "sync");
        if (!current()) return;
        if (result.cacheMiss) throw new MarketApiError("INVALID_RESPONSE", "Sync did not return a catalog");
        settle(result, requestId);
      } catch (cause) {
        if (!current()) return;
        const error = toMarketApiError(cause);
        const { data } = state;
        publish(data === null ? { phase: "error", data, error, requestId } : { phase: "stale", data, error, requestId });
      } finally {
        if (current()) active = null;
      }
    });
    active = { controller, promise };
    publish({ phase: "loading", data: state.data, error: null, requestId });
    return promise;
  }
  function stopLoading() {
    active?.controller.abort();
    active = null;
    return state.requestId + 1;
  }
  function invalidate(source) {
    if (disposed || source !== void 0 && source === sourceRevision2) return;
    const requestId = stopLoading();
    setSource(source ?? null);
    publish({ phase: "idle", data: null, error: null, requestId });
  }
  function suspend() {
    if (!active || disposed) return;
    const requestId = stopLoading();
    const { data } = state;
    publish(data === null ? { phase: "idle", data, error: null, requestId } : { phase: "stale", data, error: null, requestId });
  }
  async function readSnapshot(kind, source, read, signal) {
    const snapshot = state.data?.snapshotRevision;
    if (source !== state.data?.sourceRevision || !snapshot) throw staleCatalog();
    const scope = withScope(snapshotScope.signal, signal);
    const result = await queue.run(kind, (remoteSignal) => read(snapshot, remoteSignal), scope);
    if (scope.aborted) throw cancelled();
    return result;
  }
  return {
    get state() {
      return state;
    },
    load,
    invalidate,
    suspend,
    detail(pluginId, source, signal, cacheOnly = false) {
      return readSnapshot(
        "detail",
        source,
        (snapshot, remoteSignal) => api.detail(pluginId, source, snapshot, remoteSignal, cacheOnly),
        signal
      );
    },
    icon(pluginId, source, signal) {
      return readSnapshot(
        "icon",
        source,
        (snapshot, remoteSignal) => api.icon(pluginId, source, snapshot, remoteSignal),
        signal
      );
    },
    git(signal) {
      return queue.run("git", api.git, signal);
    },
    preview(input, signal) {
      if (input.sourceRevision !== sourceRevision2) return Promise.reject(staleCatalog());
      return queue.run("preview", (remoteSignal) => api.preview(input, remoteSignal), withScope(sourceScope.signal, signal));
    },
    dispose() {
      disposed = true;
      stopLoading();
      queue.dispose();
      sourceScope.abort();
      snapshotScope.abort();
    }
  };
}

// src/client/host.ts
function connectHost({
  onUI,
  onMode
}) {
  const host = window.miniapp;
  const ui = host?.host?.ui;
  const windowHandle = host?.window;
  const disposables = [];
  let active = true;
  let mode = "inline";
  let uiRevision = 0;
  let windowRevision = 0;
  const display = (state) => {
    if (active) onUI(state);
  };
  const updateMode = (state) => {
    if (!active || state.mode !== "window" && state.mode !== "inline") return;
    mode = state.mode;
    onMode(mode);
  };
  try {
    const subscription = ui?.subscribe?.((state) => {
      uiRevision++;
      display(state);
    }, { onError: () => {
    } });
    if (subscription) disposables.push(subscription);
  } catch {
  }
  const initialUI = uiRevision;
  void ui?.getState?.().then((state) => {
    if (uiRevision === initialUI) display(state);
  }).catch(() => {
  });
  try {
    const subscription = windowHandle?.onDidChangeState?.((state) => {
      windowRevision++;
      updateMode(state);
    });
    if (subscription) disposables.push(subscription);
  } catch {
  }
  const initialWindow = windowRevision;
  void windowHandle?.getState?.().then((state) => {
    if (windowRevision === initialWindow) updateMode(state);
  }).catch(() => {
  });
  return {
    canPopout: typeof windowHandle?.update === "function",
    togglePopout() {
      if (!windowHandle?.update) return;
      const revision = ++windowRevision;
      void windowHandle.update({ mode: mode === "window" ? "inline" : "window" }).then((state) => {
        if (revision === windowRevision) updateMode(state);
      }).catch(toastError);
    },
    dispose() {
      active = false;
      for (const subscription of disposables) {
        try {
          subscription.dispose();
        } catch {
        }
      }
    }
  };
}

// src/client/local.ts
function createLocalResource(read, onChange) {
  let state = { phase: "idle", data: null, error: null, requestId: 0 };
  let active = null;
  let disposed = false;
  function publish(next) {
    state = next;
    onChange();
  }
  function load(force = false) {
    if (disposed) return Promise.resolve();
    if (!force && active) return active.promise;
    if (!force && state.phase === "ready") return Promise.resolve();
    active?.controller.abort();
    const controller = new AbortController();
    const requestId = state.requestId + 1;
    const promise = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      try {
        const data = await read(controller.signal);
        if (state.requestId !== requestId || disposed) return;
        publish({ phase: "ready", data, error: null, requestId });
      } catch (cause) {
        if (state.requestId !== requestId || disposed) return;
        const error = toMarketApiError(cause);
        const { data } = state;
        publish(data === null ? { phase: "error", data: null, error, requestId } : { phase: "stale", data, error, requestId });
      } finally {
        if (state.requestId === requestId) active = null;
      }
    });
    active = { controller, promise };
    publish({ phase: "loading", data: state.data, error: null, requestId });
    return promise;
  }
  function invalidate(transform) {
    if (disposed) return;
    active?.controller.abort();
    active = null;
    const { data } = state;
    const requestId = state.requestId + 1;
    publish(data === null ? { phase: "idle", data: null, error: null, requestId } : { phase: "stale", data: transform ? transform(data) : data, error: null, requestId });
  }
  function dispose() {
    disposed = true;
    active?.controller.abort();
    active = null;
  }
  return { get state() {
    return state;
  }, load, invalidate, dispose };
}
function createLocalResources(api, onChange) {
  const installed2 = createLocalResource(api.installed, onChange);
  const backups2 = createLocalResource(api.backups, onChange);
  return {
    installed: installed2,
    backups: backups2,
    forgetBackup(pluginId, backupId) {
      backups2.invalidate((data) => ({
        ...data,
        backups: data.backups.filter((backup2) => backup2.pluginId !== pluginId || backup2.backupId !== backupId)
      }));
    },
    dispose() {
      installed2.dispose();
      backups2.dispose();
    }
  };
}

// src/client/marketplace.ts
var VIEW_KEY = "miniappMarket.view.v1";
function buildCard(listing, data, events, iconBox2) {
  const { item } = listing;
  const { installed: installed2, catalog: catalog2 } = data;
  const title = titleOf(item);
  const credit = creditOf(item);
  const selfId = installed2.data?.context.selfPluginId;
  const status = statusOf(listing, selfId);
  const primary = item.kind === "installed" ? null : previewInput(item, installed2, catalog2.data?.sourceRevision);
  const primaryLabel = primary?.intent === "update" ? t("card.update") : primary?.intent === "install" ? t("card.viewInstall") : t("card.details");
  const card = h(
    "article",
    {
      class: `card${status === "self" ? " is-self" : ""}`,
      tabindex: 0,
      role: "button",
      "aria-label": title,
      dataset: { pluginId: item.pluginId }
    },
    h(
      "div",
      { class: "card-head" },
      iconBox2(item.pluginId, title, "card-icon", listing.kind === "catalog"),
      h(
        "div",
        { class: "card-titles" },
        h("div", { class: "card-title", text: title }),
        h("div", { class: "card-id", text: item.pluginId })
      ),
      h("div", { class: "badges" }, statusBadgeNode(listing, selfId))
    ),
    h("p", { class: "card-desc", text: descOf(item) || t("card.noDescription") }),
    h(
      "div",
      { class: "card-meta" },
      listing.kind === "update" ? h(
        "span",
        { class: "tag is-version-update" },
        h("span", { text: versionText(listing.installed.version) }),
        h("span", { class: "arrow", text: "→" }),
        h("span", { text: versionText(item.version) })
      ) : h("span", { class: "tag is-version", text: versionText(item.version) }),
      item.category ? h("span", { class: "tag", text: categoryLabel(item.category) }) : null,
      permissionPillNode(item),
      item.kind === "catalog" && (item.stale || catalog2.data?.fromCache || catalog2.phase === "stale") ? h("span", { class: "tag", text: bilingual("From cache", "基于缓存") }) : null
    ),
    h(
      "div",
      { class: "card-foot" },
      h(
        "span",
        { class: "card-author" },
        h("span", { class: "avatar-dot" }),
        h("span", { text: credit ? t("card.by", { author: credit }) : "" })
      ),
      h("button", { class: "btn btn-secondary btn-sm card-action", type: "button", onclick: (event) => {
        event.stopPropagation();
        events.open(listing);
      } }, primaryLabel)
    )
  );
  card.addEventListener("click", () => events.open(listing));
  card.addEventListener("keydown", (event) => {
    if (event.target === card && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      events.open(listing);
    }
  });
  return card;
}
function createMarketplace(events, iconBox2) {
  const saved = readStore(VIEW_KEY);
  let tab = isTab(saved.tab) ? saved.tab : "discover";
  let query = typeof saved.query === "string" ? saved.query : "";
  let category = typeof saved.category === "string" && CATEGORY_FILTERS.some((entry) => entry.id === saved.category) ? saved.category : "all";
  let perm = saved.perm === "zero" || saved.perm === "has" || saved.perm === "unknown" ? saved.perm : "all";
  let current;
  let searchTimer = 0;
  let gridInputs = [];
  const input = byId("search");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing search input");
  const search = input;
  const searchClear = byId("search-clear");
  const grid = byId("grid");
  const skeleton = byId("skeleton");
  const empty = byId("empty");
  const save = () => writeStore(VIEW_KEY, { tab, query, category, perm });
  function pillNode(id, label, active, select2, count2) {
    return h(
      "button",
      { class: `pill${active ? " is-active" : ""}`, type: "button", "aria-pressed": String(active), onclick: select2 },
      h("span", { text: label }),
      count2 === void 0 ? null : h("span", { class: "pill-num", text: count2 })
    );
  }
  function drawFilters(base) {
    byId("category-pills").replaceChildren(...CATEGORY_FILTERS.map(({ id, labelKey }) => pillNode(id, t(labelKey), id === category, () => {
      category = id;
      save();
      render(current);
    })));
    const filters = [
      { id: "all", label: t("filter.perm.all") },
      { id: "zero", label: t("filter.perm.zero") },
      { id: "has", label: t("filter.perm.has") },
      { id: "unknown", label: unknownPermissionsLabel() }
    ];
    byId("perm-pills").replaceChildren(...filters.map(({ id, label }) => pillNode(
      id,
      label,
      id === perm,
      () => {
        perm = id;
        save();
        render(current);
      },
      id === "all" ? void 0 : base.filter(({ item }) => matchesPermissions(item, id)).length
    )));
  }
  function drawStatus(data, updateCount, known) {
    const { catalog: catalog2, installed: installed2, backups: backups2 } = data;
    const countLabels = {
      discover: catalog2.data && !catalog2.data.cacheMiss ? catalog2.data.items.length : "—",
      installed: installed2.data?.context.pluginsDir ? installed2.data.items.length : "—",
      updates: known ? updateCount : updateCount ? `${updateCount}+` : "—",
      backups: backups2.data?.context.pluginsDir ? backups2.data.backups.length : "—"
    };
    for (const node of document.querySelectorAll("[data-count]")) {
      if (!isTab(node.dataset.count)) continue;
      const count2 = countLabels[node.dataset.count];
      node.textContent = String(count2);
      node.dataset.zero = String(count2 === 0);
    }
    const catalogPage = tab === "discover" || tab === "updates";
    const resource = catalogPage ? catalog2 : tab === "installed" ? installed2 : backups2;
    const last = catalog2.data?.lastSyncAt;
    const stale = resource.phase === "stale" || catalogPage && Boolean(catalog2.data?.staleWarning);
    const dot = byId("status-dot");
    dot.className = "status-dot";
    if (resource.phase === "loading") dot.classList.add("is-busy");
    else if (resource.phase === "error") dot.classList.add("is-error");
    else if (stale) dot.classList.add("is-warn");
    else if (resource.phase === "ready") dot.classList.add("is-ok");
    byId("status-sync").textContent = resource.phase === "loading" ? t("footer.syncing") : resource.phase === "error" ? t("footer.loadFailed") : catalogPage && last ? t("footer.lastSync", { time: formatDateTime(last) }) : "";
    const cache = byId("status-cache");
    cache.hidden = !catalogPage || !last;
    cache.textContent = catalog2.data?.fromCache ? t("footer.cacheHit") : t("footer.live");
    const warning = byId("status-stale");
    warning.hidden = !stale;
    warning.textContent = stale ? bilingual("Showing data from the last successful read", "正在显示上次成功读取的数据") : "";
    const updateHint = !known && (!updateCount ? bilingual("Update check unavailable", "暂无法检查更新") : bilingual(`${updateCount} known update candidates`, `已确认 ${updateCount} 个更新候选`));
    byId("tabs-hint").textContent = tab === "updates" && updateHint ? updateHint : "";
    byId("status-stats").textContent = resource.error ? errorText(resource.error) : "";
    byId("btn-sync").querySelector(".icon")?.classList.toggle("spinning", catalog2.phase === "loading");
  }
  function select(next) {
    tab = next;
    save();
    events.select(next);
  }
  function clearSearch() {
    search.value = "";
    query = "";
    searchClear.hidden = true;
    search.focus();
    save();
    render(current);
  }
  function reset() {
    perm = category = "all";
    clearSearch();
  }
  function drawEmpty(data) {
    const hasFilters = Boolean(query.trim()) || category !== "all" || perm !== "all";
    const resource = tab === "installed" ? data.installed : data.catalog;
    const unverified = tab === "updates" && !updateCountKnown(data.installed, data.catalog);
    const unresolved = (tab === "installed" || tab === "updates") && data.installed.phase === "ready" && !data.installed.data.context.pluginsDir;
    const failed = unresolved || resource.phase === "error" || tab === "updates" && data.installed.phase === "error";
    const retryInstalled = unresolved || tab === "installed" || tab === "updates" && (data.installed.phase === "error" || data.installed.phase === "stale");
    const retry = retryInstalled ? events.retryInstalled : events.retryCatalog;
    let title = t("empty.filtered.title");
    let message = t("empty.filtered.body");
    let label = t("filter.reset");
    let action = reset;
    if (failed || unverified) {
      title = failed ? t("empty.error.title") : bilingual("Update check unavailable", "暂无法检查更新");
      message = unresolved ? t("drawer.profileUnavailable") : resource.error ? errorText(resource.error) : "";
      label = t("btn.retry");
      action = retry;
    } else if (tab === "installed" && !hasFilters) {
      title = t("empty.installed.title");
      message = restriction(data.installed.data?.context) || t("empty.installed.body");
      label = t("empty.installed.cta");
      action = () => select("discover");
    } else if (tab === "updates" && !hasFilters) {
      title = t("empty.updates.title");
      message = t("empty.updates.body");
      label = "";
    } else if (tab === "discover") {
      title = t("empty.discover.title");
      message = t("empty.discover.body");
      label = hasFilters ? t("empty.discover.cta") : "";
    }
    empty.replaceChildren(
      h("div", { class: "empty-icon" }, icon(failed ? "alert" : "box", 22)),
      h("div", { class: "empty-title", text: title }),
      message ? h("p", { class: "empty-body", text: message }) : "",
      label ? h(
        "div",
        { class: "empty-actions" },
        h("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: action }, label)
      ) : ""
    );
  }
  function render(data = current) {
    if (!data) return;
    current = data;
    document.querySelectorAll(".tab").forEach((node) => {
      const active = node.dataset.tab === tab;
      node.classList.toggle("is-active", active);
      node.setAttribute("aria-selected", String(active));
    });
    byId("catalog-view").hidden = tab === "backups";
    byId("backups-view").hidden = tab !== "backups";
    byId("filters").hidden = tab === "backups";
    byId("search-box").hidden = tab === "backups";
    const installed2 = data.installed.data?.items ?? [];
    const catalog2 = data.catalog.data?.items ?? [];
    const updateCount = marketplaceItems("updates", installed2, catalog2).length;
    drawStatus(data, updateCount, updateCountKnown(data.installed, data.catalog));
    if (tab === "backups") {
      if (gridInputs.length) grid.replaceChildren();
      gridInputs = [];
      return;
    }
    const inputs = [
      tab,
      query,
      category,
      perm,
      document.documentElement.lang,
      data.installed,
      tab === "installed" ? null : data.catalog
    ];
    if (inputs.every((input2, index) => input2 === gridInputs[index])) return;
    gridInputs = inputs;
    const base = marketplaceItems(tab, installed2, catalog2);
    drawFilters(base);
    const list = base.filter(({ item }) => matchesQuery(item, query) && (category === "all" || categorySlug(item.category) === category) && matchesPermissions(item, perm));
    const loading = tab === "installed" ? data.installed.phase === "loading" : data.catalog.phase === "loading" || tab === "updates" && data.installed.phase === "loading";
    skeleton.hidden = !loading || base.length > 0;
    if (!skeleton.hidden && !skeleton.childElementCount) {
      skeleton.replaceChildren(...Array.from({ length: 6 }, () => h(
        "div",
        { class: "skeleton-card" },
        h("div", { class: "sk-row" }, h("div", { class: "sk-icon" }), h("div", { class: "sk-line w-60" })),
        h("div", { class: "sk-line w-100" }),
        h("div", { class: "sk-line w-85" }),
        h("div", { class: "sk-line w-40" })
      )));
    }
    grid.replaceChildren(...list.map((listing) => buildCard(listing, data, events, iconBox2)));
    empty.hidden = list.length > 0 || loading && !base.length;
    if (!empty.hidden) drawEmpty(data);
  }
  search.value = query;
  searchClear.hidden = !query;
  search.addEventListener("input", () => {
    query = search.value;
    searchClear.hidden = !query;
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      save();
      render(current);
    }, 170);
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && query) {
      event.stopPropagation();
      clearSearch();
    }
  });
  searchClear.addEventListener("click", clearSearch);
  byId("tabs").addEventListener("click", (event) => {
    const selected = event.target instanceof Element && event.target.closest("[data-tab]")?.dataset.tab;
    if (isTab(selected)) select(selected);
  });
  return { get tab() {
    return tab;
  }, render, select, save, dispose: () => clearTimeout(searchTimer) };
}

// src/client/preferences.ts
var KEY = "miniappMarket.prefs.v1";
function createPreferences(onChange) {
  const saved = readStore(KEY);
  let theme = saved.theme === "light" || saved.theme === "dark" ? saved.theme : window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  let language = normalizeLanguage(saved.lang);
  let themeManual = Boolean(saved.themeManual);
  let langManual = Boolean(saved.langManual);
  const save = () => writeStore(KEY, { theme, lang: language, themeManual, langManual });
  function apply() {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = language;
    i18n.setLanguage(language);
  }
  function translate(browseOnly) {
    document.title = t("app.title");
    const subtitle = document.querySelector(".brand-sub");
    if (subtitle) subtitle.dataset.i18n = browseOnly ? "app.browseOnly" : "app.subtitle";
    for (const node of document.querySelectorAll("[data-i18n]")) {
      if (node.dataset.i18n) node.textContent = t(node.dataset.i18n);
    }
    for (const attr of ["placeholder", "title", "aria-label"]) {
      for (const node of document.querySelectorAll(`[data-i18n-${attr}]`)) {
        const key = node.getAttribute(`data-i18n-${attr}`);
        if (key) node.setAttribute(attr, t(key));
      }
    }
    byId("btn-lang").textContent = language === "zh-Hans" ? "EN" : "中";
    const themeButton = byId("btn-theme");
    themeButton.dataset.nextTheme = theme === "dark" ? "light" : "dark";
    themeButton.replaceChildren(icon(theme === "dark" ? "sun" : "moon", 14));
  }
  function change(nextTheme, nextLanguage) {
    const normalized = normalizeLanguage(nextLanguage);
    if (nextTheme === theme && normalized === language) return;
    theme = nextTheme;
    language = normalized;
    apply();
    onChange();
  }
  apply();
  byId("btn-theme").addEventListener("click", () => {
    themeManual = true;
    change(theme === "dark" ? "light" : "dark", language);
    save();
  });
  byId("btn-lang").addEventListener("click", () => {
    langManual = true;
    change(theme, language === "zh-Hans" ? "en" : "zh-Hans");
    save();
  });
  return {
    translate,
    save,
    host({ theme: hostTheme, language: hostLanguage }) {
      const valid = hostTheme === "light" || hostTheme === "dark";
      change(valid && !themeManual ? hostTheme : theme, !langManual && hostLanguage ? hostLanguage : language);
    }
  };
}

// src/client/markdown.ts
var SAFE_PROTOCOL = /^https?:\/\//i;
function sanitizeUrl(raw) {
  const value = String(raw || "").trim().replace(/^<|>$/g, "");
  if (!value) return "";
  if (!SAFE_PROTOCOL.test(value)) return "";
  if (/[\s"'<>]/.test(value)) return "";
  return value;
}
function appendInline(parent, text2) {
  const source = String(text2 || "");
  let index = 0;
  let buffer = "";
  const flush = () => {
    if (!buffer) return;
    parent.appendChild(document.createTextNode(buffer));
    buffer = "";
  };
  while (index < source.length) {
    const ch = source[index];
    if (ch === "`") {
      const end = source.indexOf("`", index + 1);
      if (end > index + 1) {
        flush();
        const code = document.createElement("code");
        code.className = "md-inline-code";
        code.textContent = source.slice(index + 1, end);
        parent.appendChild(code);
        index = end + 1;
        continue;
      }
    }
    if (ch === "*" && source[index + 1] === "*") {
      const end = source.indexOf("**", index + 2);
      if (end > index + 2) {
        flush();
        const strong = document.createElement("strong");
        appendInline(strong, source.slice(index + 2, end));
        parent.appendChild(strong);
        index = end + 2;
        continue;
      }
    }
    if (ch === "_" && source[index + 1] === "_") {
      const end = source.indexOf("__", index + 2);
      if (end > index + 2) {
        flush();
        const strong = document.createElement("strong");
        appendInline(strong, source.slice(index + 2, end));
        parent.appendChild(strong);
        index = end + 2;
        continue;
      }
    }
    if (ch === "~" && source[index + 1] === "~") {
      const end = source.indexOf("~~", index + 2);
      if (end > index + 2) {
        flush();
        const strike = document.createElement("s");
        appendInline(strike, source.slice(index + 2, end));
        parent.appendChild(strike);
        index = end + 2;
        continue;
      }
    }
    if (ch === "*" || ch === "_") {
      const end = source.indexOf(ch, index + 1);
      const inner = end > index + 1 ? source.slice(index + 1, end) : "";
      const looksLikeEmphasis = end > index + 1 && end - index < 160 && inner.trim() === inner && inner.length > 0 && !inner.includes("\n");
      if (looksLikeEmphasis) {
        flush();
        const em = document.createElement("em");
        appendInline(em, inner);
        parent.appendChild(em);
        index = end + 1;
        continue;
      }
    }
    if (ch === "!" && source[index + 1] === "[") {
      const image = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(source.slice(index));
      if (image) {
        index += image[0].length;
        continue;
      }
    }
    if (ch === "[") {
      const link = /^\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(source.slice(index));
      if (link) {
        flush();
        const label = link[1] || link[2];
        const href = sanitizeUrl(link[2]);
        if (href) {
          const anchor = document.createElement("a");
          anchor.href = href;
          anchor.textContent = label;
          anchor.target = "_blank";
          anchor.rel = "noreferrer noopener";
          parent.appendChild(anchor);
        } else {
          parent.appendChild(document.createTextNode(label));
        }
        index += link[0].length;
        continue;
      }
    }
    if (ch === "<") {
      const autolink = /^<((?:https?:\/\/)[^>\s]+)>/.exec(source.slice(index));
      if (autolink) {
        flush();
        const href = sanitizeUrl(autolink[1]);
        if (href) {
          const anchor = document.createElement("a");
          anchor.href = href;
          anchor.textContent = autolink[1];
          anchor.target = "_blank";
          anchor.rel = "noreferrer noopener";
          parent.appendChild(anchor);
        } else {
          buffer += autolink[1];
        }
        index += autolink[0].length;
        continue;
      }
      const tag = /^<\/?[A-Za-z][^>]{0,300}>/.exec(source.slice(index));
      if (tag) {
        index += tag[0].length;
        continue;
      }
    }
    if (ch === "&") {
      const entity = /^&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[A-Za-z]{2,8});/.exec(source.slice(index));
      if (entity) {
        buffer += `&${entity[1]};`;
        index += entity[0].length;
        continue;
      }
    }
    if (ch === "\n") {
      flush();
      parent.appendChild(document.createElement("br"));
      index += 1;
      continue;
    }
    buffer += ch;
    index += 1;
  }
  flush();
}
function isTableDivider(line) {
  const value = String(line || "").trim();
  if (!value || !value.includes("-")) return false;
  const cells = value.replace(/^\|/, "").replace(/\|$/, "").split("|");
  if (!cells.length) return false;
  return cells.every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell));
}
function splitTableRow(line) {
  const value = String(line || "").trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "\\" && value[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}
function buildTable(lines, start) {
  const header = splitTableRow(lines[start]);
  const dividers = splitTableRow(lines[start + 1]);
  const align = dividers.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  });
  const rows = [];
  let index = start + 2;
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes("|")) break;
    if (/^(#{1,6})\s/.test(trimmed)) break;
    rows.push(splitTableRow(trimmed));
    index += 1;
  }
  const tableNode = document.createElement("table");
  tableNode.className = "md-table";
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  header.forEach((cell, cellIndex) => {
    const th = document.createElement("th");
    if (align[cellIndex]) th.style.textAlign = align[cellIndex];
    appendInline(th, cell);
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  tableNode.appendChild(thead);
  if (rows.length) {
    const tbody = document.createElement("tbody");
    for (const row of rows) {
      const tr = document.createElement("tr");
      for (let cellIndex = 0; cellIndex < header.length; cellIndex += 1) {
        const td = document.createElement("td");
        if (align[cellIndex]) td.style.textAlign = align[cellIndex];
        appendInline(td, row[cellIndex] || "");
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tableNode.appendChild(tbody);
  }
  const wrapper = document.createElement("div");
  wrapper.className = "md-table-wrap";
  wrapper.appendChild(tableNode);
  return { node: wrapper, next: index };
}
function buildList(lines, start) {
  const items = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    const match = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (match) {
      items.push({
        indent: match[1].replace(/\t/g, "    ").length,
        ordered: /\d/.test(match[2]),
        text: match[3]
      });
      index += 1;
      continue;
    }
    if (!line.trim()) {
      let next = index + 1;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next < lines.length && /^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(lines[next])) {
        index = next;
        continue;
      }
      break;
    }
    if (items.length && /^\s{2,}\S/.test(line)) {
      items[items.length - 1].text += ` ${line.trim()}`;
      index += 1;
      continue;
    }
    break;
  }
  const rootList = document.createElement(items[0]?.ordered ? "ol" : "ul");
  rootList.className = "md-list";
  const stack = [{ indent: items.length ? items[0].indent : 0, list: rootList }];
  let lastItem = null;
  for (const item of items) {
    while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (item.indent > top.indent && lastItem) {
      const sublist = document.createElement(item.ordered ? "ol" : "ul");
      sublist.className = "md-list";
      lastItem.appendChild(sublist);
      stack.push({ indent: item.indent, list: sublist });
    }
    const li = document.createElement("li");
    appendInline(li, item.text);
    stack[stack.length - 1].list.appendChild(li);
    lastItem = li;
  }
  return { node: rootList, next: index };
}
function renderMarkdown(source) {
  const fragment = document.createDocumentFragment();
  const text2 = String(source || "").replace(/\r\n?/g, "\n");
  if (!text2.trim()) return fragment;
  const lines = text2.split("\n");
  let index = 0;
  let paragraph = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const p = document.createElement("p");
    p.className = "md-p";
    appendInline(p, paragraph.join("\n"));
    fragment.appendChild(p);
    paragraph = [];
  };
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      index += 1;
      continue;
    }
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9+#._-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      const marker = fence[1][0];
      const length = fence[1].length;
      const closePattern = new RegExp(`^\\s{0,3}${marker}{${length},}\\s*$`);
      const buffer = [];
      index += 1;
      while (index < lines.length) {
        if (closePattern.test(lines[index])) {
          index += 1;
          break;
        }
        buffer.push(lines[index]);
        index += 1;
      }
      const pre = document.createElement("pre");
      pre.className = "md-pre";
      const code = document.createElement("code");
      code.textContent = buffer.join("\n");
      pre.appendChild(code);
      fragment.appendChild(pre);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1].length, 6);
      const node = document.createElement(`h${level}`);
      node.className = "md-h";
      appendInline(node, heading[2]);
      fragment.appendChild(node);
      index += 1;
      continue;
    }
    if (/^([-*_])\s*(?:\1\s*){2,}$/.test(trimmed)) {
      flushParagraph();
      const hr = document.createElement("hr");
      hr.className = "md-hr";
      fragment.appendChild(hr);
      index += 1;
      continue;
    }
    if (trimmed.includes("|") && index + 1 < lines.length && isTableDivider(lines[index + 1])) {
      flushParagraph();
      const table = buildTable(lines, index);
      fragment.appendChild(table.node);
      index = table.next;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      flushParagraph();
      const buffer = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        buffer.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      const quote = document.createElement("div");
      quote.className = "md-quote";
      quote.appendChild(renderMarkdown(buffer.join("\n")));
      fragment.appendChild(quote);
      continue;
    }
    if (/^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(line)) {
      flushParagraph();
      const list = buildList(lines, index);
      fragment.appendChild(list.node);
      index = list.next;
      continue;
    }
    paragraph.push(trimmed);
    index += 1;
  }
  flushParagraph();
  return fragment;
}
function markdownNode(source, emptyText = "") {
  if (!source.trim()) {
    const empty = document.createElement("p");
    empty.className = "md-empty";
    empty.textContent = emptyText;
    return empty;
  }
  const container = document.createElement("div");
  container.className = "markdown";
  container.appendChild(renderMarkdown(source));
  return container;
}

// src/client/drawer.ts
var CAPABILITY_KEYS = [
  ["skills", "skillsCount"],
  ["mcpServers", "mcpServersCount"],
  ["agents", "agentsCount"],
  ["hooks", "hooksCount"],
  ["hostBindings", "bindingsCount"],
  ["apps", "appsCount"]
];
function buildAuditPanel(item) {
  const perms = permissionEntries(item.permissions);
  const known = item.permissionsKnown;
  const panel = h("section", { class: "panel" });
  panel.appendChild(
    h(
      "div",
      { class: "panel-head" },
      icon("shield", 14),
      h("span", { class: "panel-title", text: t("drawer.auditTitle") }),
      h("span", { class: "panel-count", text: known ? String(perms.length) : "?" })
    )
  );
  const body = h("div", { class: "panel-body" });
  body.appendChild(h("p", { class: "panel-hint", text: t("drawer.auditHint") }));
  if (!known) {
    body.appendChild(h("p", { class: "panel-hint", text: unknownPermissionsLabel() }));
  }
  if (item.kind === "catalog" && item.permissionsProof === "branch") {
    body.appendChild(h("p", { class: "panel-hint", text: branchPermissionsLabel() }));
  }
  if (known && !perms.length) {
    body.appendChild(
      h("div", { class: "zero-perms" }, icon("check", 15), h("span", { text: t("drawer.permNone") }))
    );
    body.appendChild(h("p", { class: "panel-hint", text: t("drawer.permNoneHint") }));
  } else if (perms.length) {
    const list = h("ul", { class: "perm-list" });
    for (const entry of perms) {
      const info = permissionInfo(entry.id, entry.risk);
      const label = t(info.labelKey, info.params);
      const description = t(info.descKey, info.params);
      list.appendChild(
        h(
          "li",
          { class: "perm-item" },
          h(
            "div",
            { class: "perm-main" },
            h(
              "div",
              { class: "perm-name" },
              h("span", { class: "perm-key", text: entry.id }),
              h("span", { class: "perm-label", text: label })
            ),
            h("div", { class: "perm-desc", text: description })
          ),
          h("span", { class: `risk is-${info.risk}` }, t(`perm.risk.${info.risk}`))
        )
      );
    }
    body.appendChild(list);
  }
  if (item.unknownPermissions.length) {
    body.appendChild(h("p", { class: "panel-hint", text: item.unknownPermissions.join(", ") }));
  }
  const counts = CAPABILITY_KEYS.flatMap(([key, field]) => {
    const count2 = item.capabilities?.[field];
    return typeof count2 === "number" && count2 > 0 ? [{ key, count: count2 }] : [];
  });
  const capBlock = h("div", { class: "cap-block" }, h("div", { class: "cap-title", text: t("drawer.capTitle") }));
  if (counts.length) {
    const list = h("div", { class: "cap-list" });
    for (const entry of counts) {
      list.appendChild(
        h(
          "span",
          { class: "cap-item" },
          icon("layers", 12),
          h("span", { text: t(`drawer.cap.${entry.key}`) }),
          h("strong", { text: String(entry.count) })
        )
      );
    }
    capBlock.appendChild(list);
  } else {
    capBlock.appendChild(h("p", { class: "cap-none", text: item.capabilitiesKnown ? t("drawer.capNone") : bilingual("Capabilities unverified", "能力声明未核实") }));
  }
  body.appendChild(capBlock);
  panel.appendChild(body);
  return panel;
}
function buildReadmeSection(detail2, preferred, select) {
  const payload = detail2?.readme;
  const zh = payload?.zh ?? "";
  const en2 = payload?.en ?? "";
  let active = preferred;
  let body = active === "zh" ? zh : en2;
  let missingNote = "";
  if (!body.trim()) {
    const other = active === "zh" ? "en" : "zh";
    const alternate = other === "zh" ? zh : en2;
    if (alternate.trim()) {
      active = other;
      body = alternate;
      missingNote = preferred === "zh" ? t("drawer.readmeMissingZh") : t("drawer.readmeMissingEn");
    }
  }
  const section = h("section", { class: "section" });
  const tabs = h("div", { class: "seg readme-tabs" });
  for (const entry of [
    { id: "zh", label: t("drawer.readmeZh") },
    { id: "en", label: t("drawer.readmeEn") }
  ]) {
    tabs.appendChild(
      h(
        "button",
        {
          class: "seg-btn",
          type: "button",
          "aria-pressed": active === entry.id ? "true" : "false",
          onclick: () => select(entry.id)
        },
        entry.label
      )
    );
  }
  section.appendChild(
    h("div", { class: "readme-head" }, h("h3", { text: t("drawer.readmeTitle") }), tabs)
  );
  const activeSections = payload?.sections?.[active];
  const dataAccess = (activeSections?.dataAndAccess || payload?.dataAndAccessSection || "").trim();
  const testedEnv = (activeSections?.testedEnv || payload?.testedEnvSection || "").trim();
  if (dataAccess) {
    section.appendChild(
      h(
        "div",
        { class: "callout" },
        icon("shield", 14),
        h(
          "div",
          { class: "callout-body" },
          h("div", { class: "callout-title", text: t("drawer.dataAccess") }),
          h("div", { class: "callout-text" }, markdownNode(dataAccess))
        )
      )
    );
  }
  if (testedEnv) {
    section.appendChild(
      h(
        "div",
        { class: "callout is-neutral" },
        icon("info", 14),
        h(
          "div",
          { class: "callout-body" },
          h("div", { class: "callout-title", text: t("drawer.testedEnv") }),
          h("div", { class: "callout-text" }, markdownNode(testedEnv))
        )
      )
    );
  }
  if (missingNote && detail2?.readmeLoaded) section.appendChild(h("p", { class: "panel-hint", text: missingNote }));
  if (body.trim() || detail2?.readmeLoaded) section.appendChild(markdownNode(body, t("drawer.readmeEmpty")));
  return section;
}
function drawerActions(data, events) {
  const { listing, preview: preview2, uninstall } = data;
  const foot = h("div", { class: "drawer-foot" });
  const status = statusOf(listing, data.context?.selfPluginId);
  const button = (label, style, onclick) => h("button", { class: `btn ${style}`, type: "button", onclick, disabled: data.busy }, label);
  if (status === "self") {
    foot.append(
      h("span", { class: "status-badge is-self" }, t("action.protected")),
      h("span", { class: "spacer" }),
      h("p", { class: "foot-note", text: t("drawer.selfNote") })
    );
    return foot;
  }
  if (listing.kind !== "installed" && preview2) {
    const item = listing.item;
    const label = preview2.intent === "update" ? t("action.update", { version: item.version ?? "" }) : t(`action.${preview2.intent}`);
    foot.append(button(
      label,
      preview2.intent === "reinstall" ? "btn-secondary" : "btn-primary",
      () => events.preview(preview2, item)
    ));
  }
  if (uninstall) foot.append(button(t("action.uninstall"), "btn-danger", () => events.uninstall(uninstall)));
  foot.append(h("span", { class: "spacer" }));
  if (data.backupCount) foot.append(h(
    "button",
    { class: "link-btn", type: "button", onclick: events.backups },
    t(data.backupCount === 1 ? "drawer.backupsLink" : "drawer.backupsLinkPlural", { count: data.backupCount })
  ));
  if (!preview2 && !uninstall) {
    const local = listing.kind === "installed" ? listing.item : listing.installed;
    const message = restriction(data.context) || (local && !local.marketManaged ? t("drawer.unmanagedNote") : bilingual("Changes unavailable for this selection", "当前条目暂不可操作"));
    foot.append(h("p", { class: "foot-note", text: message }));
  }
  return foot;
}
function renderDrawer(data, events, iconBox2) {
  const { listing } = data;
  const item = data.detail?.item ?? listing.item;
  const { pluginId } = item;
  const title = titleOf(item);
  const credit = creditOf(item);
  const installed2 = listing.kind === "installed" ? listing.item : listing.installed;
  const minHost = item.minHostVersion;
  const version = listing.kind === "update" ? `${versionText(listing.installed.version)} → ${versionText(item.version)}` : versionText(item.version);
  const repoPath = item.kind === "catalog" ? item.repoPath : "";
  const head = h(
    "div",
    { class: "drawer-head" },
    h(
      "div",
      { class: "drawer-top" },
      iconBox2(pluginId, title, "drawer-icon", listing.kind === "catalog"),
      h(
        "div",
        { class: "drawer-title-wrap" },
        h("h2", { class: "drawer-title", text: title }),
        h(
          "div",
          { class: "drawer-sub" },
          h("code", { text: pluginId }),
          credit ? h("span", { text: "·" }) : null,
          credit ? h("span", { text: t("drawer.by", { author: credit }) }) : h("span", { text: t("drawer.unknownAuthor") })
        ),
        h(
          "div",
          { class: "drawer-badges" },
          statusBadgeNode(listing, data.context?.selfPluginId),
          version ? h(
            "span",
            { class: `tag${listing.kind === "update" ? " is-version-update" : " is-version"}` },
            version
          ) : null,
          minHost ? h("span", { class: "tag", text: `>=${minHost}` }) : null,
          item?.category ? h("span", { class: "tag", text: categoryLabel(item.category) }) : null
        ),
        repoPath ? h("div", { class: "drawer-repo" }, icon("folder", 12), h("span", { text: repoPath })) : null
      ),
      h(
        "button",
        { class: "drawer-close", type: "button", "aria-label": t("btn.close"), onclick: events.close },
        icon("close", 15)
      )
    )
  );
  const body = h("div", { class: "drawer-body" });
  const description = descOf(item);
  if (description) body.append(h("p", { class: "panel-hint", text: description }));
  if (listing.kind === "installed" && !listing.item.validManifest) {
    body.append(noticeNode(bilingual("Local manifest is unavailable or invalid", "本地清单不可读或无效"), "warn"));
  }
  body.append(buildAuditPanel(item));
  const rows = [
    { label: t("drawer.meta.repoPath"), value: repoPath, mono: true },
    { label: t("drawer.meta.minHost"), value: minHost ? `>=${minHost}` : item.minHostVersionKnown ? "—" : bilingual("Unverified", "未核实"), mono: true },
    { label: t("drawer.meta.category"), value: categoryLabel(item.category) },
    { label: t("drawer.meta.author"), value: credit },
    { label: t("drawer.meta.installedVersion"), value: installed2 ? versionText(installed2.version) : "", mono: true },
    { label: t("drawer.meta.installedPath"), value: installed2?.path, mono: true },
    { label: t("drawer.meta.source"), value: t(listing.kind === "installed" ? "drawer.meta.sourceLocal" : "drawer.meta.sourceRegistry") }
  ];
  body.append(h("div", { class: "meta-grid" }, rows.filter((row) => row.value).map(
    (row) => h(
      "div",
      { class: "meta-row" },
      h("span", { class: "meta-label", text: row.label }),
      h("span", { class: `meta-value${row.mono ? " is-mono" : ""}`, text: row.value })
    )
  )));
  if (item.kind === "catalog") {
    if (data.detailLoading) body.append(h("p", { class: "panel-hint", text: t("drawer.auditLoading") }));
    if (data.detailError) {
      body.append(
        noticeNode(t("drawer.detailErrorBody"), "warn"),
        h("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: events.retryDetail }, t("btn.retry"))
      );
    }
    body.append(buildReadmeSection(
      data.detail,
      data.readmeLanguage ?? bilingual("en", "zh"),
      events.readmeLanguage
    ));
  } else if (data.hasCommunityItem) {
    body.append(h(
      "button",
      { class: "btn btn-secondary btn-sm", type: "button", onclick: events.community },
      bilingual("View community details", "查看社区详情")
    ));
  }
  const root = byId("drawer");
  const old = root.querySelector(".drawer-body");
  const scroll = old?.scrollTop ?? 0;
  root.replaceChildren(head, body, drawerActions(data, events));
  body.scrollTop = scroll;
  root.setAttribute("aria-label", t("drawer.ariaLabel"));
}

// src/client/selection.ts
function createSelection({ local, catalog: catalog2, iconBox: iconBox2, actions, showBackups }) {
  const root = byId("drawer");
  const overlay = byId("drawer-overlay");
  let selection = null;
  let previous = null;
  function close() {
    if (!selection) return;
    const { detailAbort, id } = selection;
    selection = null;
    detailAbort?.abort();
    actions.cancelPreview();
    root.classList.remove("is-open");
    overlay.classList.remove("is-open");
    root.setAttribute("aria-hidden", "true");
    root.replaceChildren();
    const fallback = Array.from(document.querySelectorAll(".card[data-plugin-id]")).find((card) => card.dataset.pluginId === id);
    (previous?.isConnected ? previous : fallback)?.focus({ preventScroll: true });
    previous = null;
  }
  function listingFor(selected) {
    const items = local.installed.state.data?.items ?? [];
    const candidates = catalog2.state.data?.items ?? [];
    if (selected.kind === "installed") {
      const item = items.find((item2) => item2.pluginId === selected.id);
      return item && { kind: "installed", item };
    }
    const candidate = candidates.find((item) => item.pluginId === selected.id);
    const installed2 = items.find((item) => item.pluginId === selected.id);
    if (!candidate) return void 0;
    if (selected.kind === "update" && installed2) {
      return marketplaceItems("updates", [installed2], [candidate])[0];
    }
    return { kind: "catalog", item: candidate, installed: installed2 };
  }
  function render() {
    if (!selection) return;
    const selected = selection;
    const listing = listingFor(selected);
    if (!listing) return close();
    const installed2 = local.installed.state;
    const item = listing.kind === "installed" ? listing.item : listing.installed;
    const backupCount = local.backups.state.data?.backups.filter((backup2) => backup2.pluginId === selected.id).length ?? null;
    const source = catalog2.state.data?.sourceRevision;
    const detail2 = selected.detail?.sourceRevision === source && selected.detail?.snapshotRevision === catalog2.state.data?.snapshotRevision ? selected.detail : null;
    const focusClose = document.activeElement?.classList.contains("drawer-close");
    renderDrawer({
      listing,
      backupCount,
      detail: detail2,
      detailLoading: selected.detailLoading,
      detailError: selected.detailError,
      context: installed2.data?.context,
      busy: actions.busy,
      readmeLanguage: selected.readmeLanguage,
      preview: listing.kind === "installed" ? null : previewInput(listing.item, installed2, source),
      uninstall: item && canUninstall(item, installed2) ? item : null,
      hasCommunityItem: catalog2.state.data?.items.some((candidate) => candidate.pluginId === selected.id) ?? false
    }, {
      close,
      preview: actions.preview,
      uninstall: actions.uninstall,
      backups: () => {
        close();
        showBackups();
      },
      community: () => {
        const candidate = catalog2.state.data?.items.find((candidate2) => candidate2.pluginId === selected.id);
        if (candidate) open({ kind: "catalog", item: candidate, installed: item });
      },
      readmeLanguage: (language) => {
        selected.readmeLanguage = language;
        render();
      },
      retryDetail: () => {
        selected.refreshedOnConflict = false;
        void loadDetail(selected);
      }
    }, iconBox2);
    if (focusClose) root.querySelector(".drawer-close")?.focus({ preventScroll: true });
  }
  async function loadDetail(selected) {
    const snapshot = catalog2.state.data;
    if (!snapshot || selected.kind === "installed" || selection !== selected) return;
    selected.detailAbort?.abort();
    const controller = new AbortController();
    const isCurrent = () => selection === selected && selected.detailAbort === controller && catalog2.state.data?.sourceRevision === snapshot.sourceRevision && catalog2.state.data?.snapshotRevision === snapshot.snapshotRevision;
    selected.detailAbort = controller;
    selected.detailError = false;
    selected.detailLoading = true;
    render();
    try {
      const cached = await catalog2.detail(selected.id, snapshot.sourceRevision, controller.signal, true);
      if (!isCurrent()) return;
      selected.detail = cached;
      render();
      if (cached.readmeLoaded) return;
      const detail2 = await catalog2.detail(selected.id, snapshot.sourceRevision, controller.signal);
      if (isCurrent()) {
        selected.detail = detail2;
        selected.detailError = !detail2.readmeLoaded;
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (!selected.refreshedOnConflict && error instanceof MarketApiError && (error.code === "STALE_CATALOG" || error.code === "SOURCE_CHANGED")) {
        selected.refreshedOnConflict = true;
        await catalog2.load(true);
      }
      if (isCurrent()) selected.detailError = true;
    } finally {
      if (isCurrent()) {
        selected.detailLoading = false;
        render();
      }
    }
  }
  function open(listing) {
    const { pluginId } = listing.item;
    if (selection?.id === pluginId && selection.kind === listing.kind) return;
    const trigger = selection ? previous : document.activeElement;
    close();
    previous = trigger instanceof HTMLElement ? trigger : null;
    const selected = {
      kind: listing.kind,
      id: pluginId,
      detail: null,
      detailAbort: null,
      detailLoading: false,
      detailError: false,
      refreshedOnConflict: false,
      readmeLanguage: null
    };
    selection = selected;
    root.classList.add("is-open");
    overlay.classList.add("is-open");
    root.setAttribute("aria-hidden", "false");
    render();
    void loadDetail(selected);
    root.querySelector(".drawer-close")?.focus({ preventScroll: true });
  }
  overlay.addEventListener("click", close);
  return {
    open,
    close,
    render,
    get hasRemoteSelection() {
      return Boolean(selection && selection.kind !== "installed");
    },
    refreshRemote() {
      if (selection && selection.kind !== "installed") void loadDetail(selection);
    }
  };
}

// miniapp/node/http-utils.mjs
var REPOSITORY_SLUG = "MiniMax-AI/MiniMax-Code-MiniApps";
var DEFAULT_RAW_BASE = "https://raw.githubusercontent.com";
var DEFAULT_API_BASE = "https://api.github.com";
var DEFAULT_GIT_CLONE_URL = `https://github.com/${REPOSITORY_SLUG}.git`;
var LOCAL_HOSTNAMES = /* @__PURE__ */ new Set(["127.0.0.1", "localhost", "[::1]"]);
var AppError = class extends Error {
  constructor(code, message, { status = 400, detail: detail2 = void 0 } = {}) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.detail = detail2;
  }
};
function invalidUrl(detail2) {
  return new AppError("INVALID_ARGUMENTS", "Invalid URL", {
    status: 400,
    detail: detail2 === void 0 ? void 0 : { field: "url", reason: detail2 }
  });
}
function isLocalHostname(hostname) {
  if (typeof hostname !== "string") return false;
  const normalized = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(normalized) || normalized === "::1";
}
function stripTrailingSlashes(value) {
  return value.replace(/\/+$/u, "");
}
function validateHttpsUrl(input, { allowEmpty = false, allowLocalHttp = false } = {}) {
  const trimmed = typeof input === "string" ? input.trim() : "";
  if (trimmed === "") {
    if (allowEmpty) return "";
    throw invalidUrl("empty");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw invalidUrl("unparsable");
  }
  const allowLoopback = allowLocalHttp === true && isLocalHostname(parsed.hostname);
  const protocolOk = parsed.protocol === "https:" || parsed.protocol === "http:" && allowLoopback;
  if (!protocolOk) throw invalidUrl("unsupported-protocol");
  if (parsed.username !== "" || parsed.password !== "") throw invalidUrl("credentials-not-allowed");
  if (parsed.search !== "") throw invalidUrl("query-not-allowed");
  if (parsed.hash !== "") throw invalidUrl("fragment-not-allowed");
  const pathname = stripTrailingSlashes(parsed.pathname);
  return `${parsed.origin}${pathname}`;
}

// src/client/settings.ts
function fieldBlock(options) {
  const input = options.type === "select" ? h(
    "select",
    { class: "field-select", id: options.id },
    ...(options.choices || []).map(
      (choice) => h("option", { value: choice.value, selected: choice.value === options.value }, choice.label)
    )
  ) : h("input", {
    class: `field-input${options.mono ? " is-mono" : ""}`,
    id: options.id,
    type: options.type || "text",
    value: options.value ?? "",
    placeholder: options.placeholder || "",
    autocomplete: "off",
    spellcheck: "false",
    min: options.min,
    max: options.max
  });
  return h(
    "div",
    { class: `field${options.full ? " is-full" : ""}` },
    h("label", { class: "field-label", for: options.id }, options.label),
    input,
    options.hint ? h("span", { class: "field-hint", text: options.hint }) : null
  );
}
function openSettings(bootstrap2, events) {
  const settings2 = bootstrap2.settings;
  const sourceKey = bootstrap2.pluginsDirSource === "hostProfile" ? "settings.sourceHostProfile" : "settings.sourceUnresolved";
  let clearToken = false;
  const gitBadge = h("span", { class: "badge-line", text: t("footer.syncing") });
  const gitHint = h("span", { class: "field-hint" });
  const controller = new AbortController();
  const envSection = h(
    "section",
    { class: "section" },
    h("div", { class: "section-label" }, icon("folder", 12), t("settings.envTitle")),
    kvList([
      { label: t("settings.pluginsDir"), value: bootstrap2.pluginsDir || "—", mono: true },
      { label: t("settings.pluginsDirSource"), value: t(sourceKey) }
    ]),
    h(
      "div",
      { class: "inline-row", style: { marginTop: "8px" } },
      gitBadge,
      gitHint
    )
  );
  const methodField = fieldBlock({
    id: "settings-method",
    label: t("settings.downloadMethod"),
    type: "select",
    value: settings2.downloadMethod || "auto",
    choices: [
      { value: "auto", label: t("settings.method.auto") },
      { value: "git", label: t("settings.method.git") },
      { value: "api", label: t("settings.method.api") }
    ]
  });
  const maxBackupsField = fieldBlock({
    id: "settings-max-backups",
    label: t("settings.maxBackups"),
    type: "number",
    value: settings2.maxBackupsPerPlugin ?? 5,
    min: 1,
    max: 20,
    hint: t("settings.maxBackupsHint")
  });
  const rawBaseField = fieldBlock({
    id: "settings-raw-base",
    label: t("settings.rawBaseUrl"),
    value: settings2.rawBaseUrl || "",
    placeholder: DEFAULT_RAW_BASE,
    hint: t("settings.rawBaseUrlHint"),
    mono: true,
    full: true
  });
  const gitCloneField = fieldBlock({
    id: "settings-git-clone",
    label: t("settings.gitCloneUrl"),
    value: settings2.gitCloneUrl || "",
    placeholder: DEFAULT_GIT_CLONE_URL,
    hint: t("settings.gitCloneUrlHint"),
    mono: true,
    full: true
  });
  const apiBaseField = fieldBlock({
    id: "settings-api-base",
    label: t("settings.apiBaseUrl"),
    value: settings2.apiBaseUrl || "",
    placeholder: DEFAULT_API_BASE,
    hint: t("settings.apiBaseUrlHint"),
    mono: true,
    full: true
  });
  const tokenInput = h("input", {
    class: "field-input is-mono",
    id: "settings-token",
    type: "password",
    value: "",
    placeholder: t("settings.tokenPlaceholder"),
    autocomplete: "new-password",
    spellcheck: "false"
  });
  const tokenState = h("span", {
    class: "field-hint",
    text: settings2.hasGithubToken ? t("settings.tokenSaved") : t("settings.tokenNone")
  });
  const clearTokenButton = settings2.hasGithubToken ? h(
    "button",
    {
      class: "btn btn-secondary btn-sm",
      type: "button",
      onclick: () => {
        clearToken = true;
        tokenInput.value = "";
        tokenInput.disabled = true;
        tokenState.textContent = t("settings.tokenClearQueued");
        if (clearTokenButton) clearTokenButton.disabled = true;
      }
    },
    icon("trash", 13),
    t("settings.tokenClear")
  ) : null;
  const tokenSection = h(
    "section",
    { class: "section" },
    h("div", { class: "section-label" }, icon("key", 12), t("settings.tokenTitle")),
    h(
      "div",
      { class: "field is-full" },
      h("label", { class: "field-label", for: "settings-token" }, t("settings.token")),
      tokenInput,
      tokenState
    ),
    clearTokenButton ? h("div", { class: "inline-row", style: { marginTop: "7px" } }, clearTokenButton) : h("span", { class: "field-hint", text: t("settings.tokenKeep") })
  );
  const cacheSection = h(
    "section",
    { class: "section" },
    h("div", { class: "section-label" }, icon("database", 12), t("settings.cacheTitle")),
    h(
      "div",
      { class: "inline-row" },
      h(
        "button",
        {
          class: "btn btn-secondary btn-sm",
          type: "button",
          onclick: async (event) => {
            const button = event.currentTarget;
            if (!(button instanceof HTMLButtonElement)) return;
            button.disabled = true;
            try {
              await events.clear();
              toast(t("toast.cacheCleared"), "success");
            } catch (error) {
              toastError(error);
            } finally {
              button.disabled = false;
            }
          }
        },
        icon("refresh", 13),
        t("settings.clearCache")
      ),
      h("span", { class: "field-hint", text: t("settings.cacheHint") })
    )
  );
  const saveButton = h("button", { class: "btn btn-primary", type: "button" }, t("btn.save"));
  const cancelButton = h(
    "button",
    { class: "btn btn-secondary", type: "button", onclick: () => entry.close() },
    t("btn.cancel")
  );
  const bodyNodes = [
    h("p", { class: "modal-sub", text: t("settings.sub") }),
    envSection,
    h(
      "section",
      { class: "section" },
      h("div", { class: "section-label" }, icon("download", 12), t("settings.downloadTitle")),
      h(
        "div",
        { class: "form-grid" },
        methodField,
        maxBackupsField,
        rawBaseField,
        gitCloneField,
        apiBaseField
      )
    ),
    tokenSection,
    cacheSection
  ];
  const entry = openModal({
    title: t("settings.title"),
    bodyNodes,
    footerNodes: [cancelButton, h("span", { class: "spacer" }), saveButton],
    wide: true,
    onClose: () => controller.abort()
  });
  void events.git(controller.signal).then((result) => {
    if (controller.signal.aborted) return;
    gitBadge.classList.add(result.gitAvailable ? "is-ok" : "is-warn");
    gitBadge.replaceChildren(icon(result.gitAvailable ? "check" : "alert", 11), result.gitAvailable ? t("settings.gitAvailable", { version: result.gitVersion ?? "" }) : t("settings.gitMissing"));
    gitHint.textContent = t(result.gitAvailable ? "settings.gitHintOn" : "settings.gitHintOff");
  }).catch(() => {
    if (!controller.signal.aborted) gitBadge.textContent = bilingual("Git status unavailable", "无法检查 Git 状态");
  });
  function fieldValue(id) {
    return entry.modal.querySelector(`#${id}`)?.value ?? "";
  }
  saveButton.addEventListener("click", async () => {
    const maxBackups = Number(fieldValue("settings-max-backups"));
    if (!Number.isFinite(maxBackups) || maxBackups < 1 || maxBackups > 20) {
      toast(t("settings.invalidNumber"), "error");
      return;
    }
    const urls = {
      rawBaseUrl: fieldValue("settings-raw-base").trim(),
      gitCloneUrl: fieldValue("settings-git-clone").trim(),
      apiBaseUrl: fieldValue("settings-api-base").trim()
    };
    try {
      for (const url of Object.values(urls)) validateHttpsUrl(url, { allowEmpty: true, allowLocalHttp: true });
    } catch {
      toast(t("settings.invalidUrl"), "error");
      return;
    }
    const method = fieldValue("settings-method");
    const payload = {
      downloadMethod: method === "git" || method === "api" ? method : "auto",
      rawBaseUrl: urls.rawBaseUrl,
      gitCloneUrl: urls.gitCloneUrl,
      apiBaseUrl: urls.apiBaseUrl,
      maxBackupsPerPlugin: Math.round(maxBackups)
    };
    const token = tokenInput.value.trim();
    if (token) payload.githubToken = token;
    if (clearToken) payload.clearGithubToken = true;
    saveButton.disabled = true;
    cancelButton.disabled = true;
    const originalLabel = saveButton.textContent;
    saveButton.textContent = t("btn.saving");
    try {
      await events.save(payload);
      toast(t("toast.settingsSaved"), "success");
      if (clearToken) toast(t("toast.tokenCleared"), "info");
      entry.close();
    } catch (error) {
      toastError(error);
      saveButton.disabled = false;
      cancelButton.disabled = false;
      saveButton.textContent = originalLabel;
    }
  });
  return entry;
}

// src/client/app.ts
function boot() {
  const api = createApi();
  const icons = createIcons();
  let active = true;
  let renderQueued = false;
  let settings2 = null;
  let bootstrapRequest = 0;
  let bootstrapController = null;
  let settingsRequest = 0;
  let bannerRevision = 0;
  let pendingActions = [];
  let settingsModal = null;
  let popoutMode = "inline";
  let displayedSource;
  let displayedSnapshot;
  let iconsTab;
  let recoveryBackupId;
  const local = createLocalResources(api, queueRender);
  const catalog2 = createCatalogResources(api, queueRender);
  const preferences = createPreferences(render);
  const marketplace = createMarketplace({
    open: (listing) => selection.open(listing),
    select: activate,
    retryInstalled: () => {
      void local.installed.load(true);
    },
    retryCatalog: () => {
      void catalog2.load(true);
    }
  }, icons.iconBox);
  const actions = createActions({
    api,
    local,
    requestPreview: catalog2.preview,
    sourceRevision: () => catalog2.state.data?.sourceRevision,
    render: queueRender,
    onMutation(result) {
      bannerRevision++;
      pendingActions = result.pendingActions;
      queueRender();
    },
    clearSelection: () => selection.close(),
    openRecovery(backupId) {
      recoveryBackupId = backupId;
      marketplace.select("backups");
    },
    onSourceConflict() {
      catalog2.invalidate();
      if (shouldLoadCatalog()) void catalog2.load(true);
    }
  });
  const selection = createSelection({
    local,
    catalog: catalog2,
    iconBox: icons.iconBox,
    actions,
    showBackups: () => marketplace.select("backups")
  });
  const host = connectHost({
    onUI: preferences.host,
    onMode(mode) {
      popoutMode = mode;
      renderPopout();
    }
  });
  byId("btn-popout").hidden = !host.canPopout;
  function shouldLoadCatalog() {
    return document.visibilityState !== "hidden" && (marketplace.tab === "discover" || marketplace.tab === "updates");
  }
  function queueRender() {
    if (!active || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (active) render();
    });
  }
  function renderPopout() {
    const button = byId("btn-popout");
    button.dataset.mode = popoutMode;
    button.setAttribute("aria-pressed", String(popoutMode === "window"));
    button.setAttribute("title", t(popoutMode === "window" ? "btn.popoutBack" : "btn.popoutTitle"));
  }
  function renderBanner() {
    const count2 = pendingActions.length;
    byId("restart-banner").hidden = count2 === 0;
    const element = byId("banner-pending");
    element.hidden = count2 === 0;
    element.textContent = count2 ? t(count2 === 1 ? "banner.pending" : "banner.pendingPlural", { count: count2 }) : "";
  }
  function render() {
    if (!active) return;
    const data = catalog2.state.data;
    const source = data?.sourceRevision;
    const snapshotChanged = displayedSnapshot !== data?.snapshotRevision;
    const sourceChanged = displayedSource !== source;
    const visibleTab = document.visibilityState !== "hidden" ? marketplace.tab : void 0;
    const tabChanged = iconsTab !== visibleTab;
    if (snapshotChanged || sourceChanged || tabChanged) {
      icons.reset(source && visibleTab && (visibleTab === "discover" || selection.hasRemoteSelection) ? (id, signal) => catalog2.icon(id, source, signal) : void 0);
      if (displayedSource && sourceChanged) actions.cancelPreview();
      displayedSource = source;
      displayedSnapshot = data?.snapshotRevision;
      iconsTab = visibleTab;
      if (sourceChanged || snapshotChanged) selection.refreshRemote();
    }
    const platform = local.installed.state.data?.context.platformSupportsChanges ?? local.backups.state.data?.context.platformSupportsChanges;
    preferences.translate(platform === false);
    renderPopout();
    marketplace.render({ installed: local.installed.state, backups: local.backups.state, catalog: catalog2.state });
    if (marketplace.tab === "backups") {
      renderBackups(byId("backups-view"), local.backups.state, local.installed.state.data?.items ?? [], actions.busy, {
        retry: () => {
          void local.backups.load(true);
        },
        restore: (backup2) => actions.backupAction(backup2, "rollback"),
        delete: (backup2) => actions.backupAction(backup2, "delete")
      });
      if (recoveryBackupId && local.backups.state.phase === "ready") {
        const row = Array.from(document.querySelectorAll("[data-backup-id]")).find((element) => element.dataset.backupId === recoveryBackupId);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: "nearest" });
        recoveryBackupId = void 0;
      }
    }
    renderBanner();
    selection.render();
  }
  function refreshLocal() {
    void local.installed.load(true);
    void local.backups.load(true);
  }
  function activate(tab) {
    selection.close();
    actions.cancelPreview();
    if (tab === "backups") {
      catalog2.suspend();
      void local.backups.load(true);
    } else if (tab === "installed") {
      catalog2.suspend();
      void local.installed.load(true);
    } else if (shouldLoadCatalog()) {
      void catalog2.load();
    }
    render();
  }
  async function loadBootstrap() {
    bootstrapController?.abort();
    const controller = new AbortController();
    bootstrapController = controller;
    const request = ++bootstrapRequest;
    const pending = bannerRevision;
    const configuration = settingsRequest;
    const result = await api.bootstrap(controller.signal);
    if (!active || request !== bootstrapRequest) return;
    if (configuration === settingsRequest) settings2 = result;
    if (pending === bannerRevision) pendingActions = result.pendingActions;
    queueRender();
  }
  function changeSource(source) {
    const previous = catalog2.state.data?.sourceRevision;
    catalog2.invalidate(source);
    if (previous !== source || !source) {
      if (selection.hasRemoteSelection) selection.close();
      actions.cancelPreview();
      if (shouldLoadCatalog()) void catalog2.load();
    }
  }
  async function saveSettings(patch) {
    const revision = ++settingsRequest;
    const button = byId("btn-settings");
    button.setAttribute("disabled", "");
    const result = await api.saveSettings(patch).finally(() => button.removeAttribute("disabled"));
    if (!active || revision !== settingsRequest) return;
    settingsRequest++;
    const previous = settings2?.sourceRevision;
    if (settings2) settings2 = { ...settings2, ...result };
    if (previous !== result.sourceRevision) changeSource(result.sourceRevision);
  }
  async function showSettings() {
    const button = byId("btn-settings");
    if (button.hasAttribute("disabled") || settingsModal?.layer.isConnected) return;
    button.setAttribute("disabled", "");
    try {
      if (!settings2) await loadBootstrap();
      if (settings2 && active) settingsModal = openSettings(settings2, {
        git: catalog2.git,
        save: saveSettings,
        async clear() {
          await api.clearCache();
          changeSource();
          void loadBootstrap().catch(() => {
          });
        }
      });
    } catch (error) {
      if (active) toastError(error);
    } finally {
      button.removeAttribute("disabled");
    }
  }
  byId("btn-settings").addEventListener("click", () => {
    void showSettings();
  });
  byId("btn-sync").addEventListener("click", async () => {
    refreshLocal();
    const sync = catalog2.load(true);
    const request = catalog2.state.requestId;
    await sync;
    if (!active || catalog2.state.requestId !== request) return;
    const { phase, data, error } = catalog2.state;
    if (error) toastError(error);
    else if (phase === "ready" && data && !data.fromCache) toast(t("toast.synced"), "success");
  });
  byId("btn-popout").addEventListener("click", () => {
    marketplace.save();
    preferences.save();
    host.togglePopout();
  });
  byId("btn-open-plugins").addEventListener("click", () => toast(t("banner.noHostNav")));
  byId("btn-dismiss-banner").addEventListener("click", async () => {
    const revision = ++bannerRevision;
    pendingActions = [];
    renderBanner();
    try {
      await api.dismissRestart();
      if (active && revision === bannerRevision) toast(t("banner.dismissed"));
    } catch {
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !closeTopModal()) selection.close();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      marketplace.save();
      preferences.save();
      icons.reset();
      iconsTab = void 0;
      catalog2.suspend();
      if (selection.hasRemoteSelection) selection.close();
      settingsModal?.close();
      actions.cancelPreview();
    } else {
      refreshLocal();
      if (shouldLoadCatalog()) void catalog2.load();
      queueRender();
    }
  });
  window.addEventListener("pagehide", (event) => {
    marketplace.save();
    preferences.save();
    if (event.persisted) return;
    active = false;
    bootstrapController?.abort();
    marketplace.dispose();
    selection.close();
    settingsModal?.close();
    actions.cancelPreview();
    icons.reset();
    local.dispose();
    catalog2.dispose();
    host.dispose();
  }, { once: false });
  refreshLocal();
  if (shouldLoadCatalog()) void catalog2.load();
  render();
  void loadBootstrap().catch(() => {
  });
}
boot();
