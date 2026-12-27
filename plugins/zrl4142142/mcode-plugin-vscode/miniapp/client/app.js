/*
 * Launcher page for VS Code Web.
 *
 * The Host injects window.miniapp before this script runs. We keep it in a
 * local variable to read the chat's project folder, follow the Host theme and
 * language, and talk only to the Mini App's own relative routes.
 */
(function () {
  "use strict";

  const MESSAGES = {
    en: {
      appTitle: "VS Code Web",
      settings: "Settings",
      openSettings: "Settings",
      close: "Close",
      cancel: "Cancel",
      save: "Save",
      saving: "Saving…",
      saved: "Settings saved.",
      savedRestart: "Settings saved. Restarting the VS Code Server…",
      saveFailed: "Could not save settings.",
      actionFailed: "That action did not work. Check the settings and try again.",
      loading: "Loading VS Code Web…",
      editorTitle: "VS Code Web",
      licenseTitle: "Before we download VS Code Server",
      licenseText:
        "VS Code Web runs Microsoft's VS Code Server on this computer. Review and accept its license terms to download and start it.",
      licenseLink: "VS Code Server license terms",
      privacyLink: "Microsoft privacy statement",
      licenseHint: "The download comes from update.code.visualstudio.com and is stored in this Mini App's data directory.",
      agreeContinue: "Agree and continue",
      missingTitle: "VS Code Server is not installed",
      missingText:
        "Download and unpack the VS Code Server for this computer (typically 100–200 MB). It is kept in this Mini App's data directory.",
      download: "Download",
      downloadingTitle: "Downloading VS Code Server",
      downloadingText: "This runs once. Later visits start from the local copy.",
      extractingTitle: "Unpacking VS Code Server",
      extractingSub: "One moment",
      extractingText: "Extracting the downloaded archive into the data directory.",
      startingTitle: "Starting VS Code Server",
      startingText: "Opening the workbench on a local loopback port.",
      preparingTitle: "Preparing VS Code Web",
      preparingText: "Applying settings.",
      retry: "Retry",
      reload: "Reload",
      failedTitle: "VS Code Server could not start",
      failedText: "Check the settings below or retry. The message gives the last error.",
      unsupportedTitle: "Automatic download is unavailable",
      unsupportedText:
        "VS Code Server cannot be downloaded automatically for {platform}. Install it manually and set the server directory in Settings.",
      unsupportedPlatform: "this platform",
      disconnectedTitle: "Cannot reach the Mini App service",
      disconnectedText: "The Mini App process may be restarting. Retrying automatically…",
      reconnect: "Retry now",
      expiredTitle: "Mini App session expired",
      expiredText:
        "The access token changed after the Mini App restarted. Reload this page to reconnect, or close and reopen the Mini App.",
      progressUnknown: "{received} downloaded",
      progressPercent: "{percent}% · {received} of {total}",
      langPackBanner:
        "Language packs do not match VS Code {version}: {packs}. Interface text may be wrong; update or remove these extensions in VS Code.",
      dismiss: "Dismiss",
      fieldFolder: "Folder to open",
      fieldFolderHint: "Absolute path. Empty uses the current chat's project folder.",
      fieldVersion: "VS Code version",
      fieldVersionHint: "Empty or latest follows the newest server release.",
      fieldQuality: "Release channel",
      qualityStable: "Stable",
      qualityInsider: "Insiders",
      fieldTelemetry: "Telemetry",
      telemetryOff: "Off",
      telemetryCrash: "Crash reports only",
      telemetryError: "Errors",
      telemetryAll: "All",
      fieldTelemetryHint: "Passed to the VS Code Server process.",
      fieldDownloadBase: "Download base URL",
      fieldServerDir: "Manual server directory",
      fieldServerDirHint: "Use an already installed VS Code Server instead of downloading one.",
      fieldAutoDownload: "Download automatically when missing",
      fieldAutoRestart: "Restart after an unexpected exit",
      fieldFont: "Use bundled JetBrains Mono in the editor",
    },
    zh: {
      appTitle: "VS Code Web",
      settings: "设置",
      openSettings: "设置",
      close: "关闭",
      cancel: "取消",
      save: "保存",
      saving: "正在保存…",
      saved: "设置已保存。",
      savedRestart: "设置已保存，正在重启 VS Code Server…",
      saveFailed: "保存设置失败。",
      actionFailed: "操作未成功，请检查设置后重试。",
      loading: "正在加载 VS Code Web…",
      editorTitle: "VS Code Web",
      licenseTitle: "下载 VS Code Server 之前",
      licenseText: "VS Code Web 会在这台电脑上运行微软的 VS Code Server。请先阅读并同意其许可条款，才能下载并启动。",
      licenseLink: "VS Code Server 许可条款",
      privacyLink: "微软隐私声明",
      licenseHint: "下载来自 update.code.visualstudio.com，文件保存在此 Mini App 的数据目录中。",
      agreeContinue: "同意并继续",
      missingTitle: "尚未安装 VS Code Server",
      missingText: "下载并解压适用于本机的 VS Code Server（通常为 100–200 MB），文件保存在此 Mini App 的数据目录中。",
      download: "下载",
      downloadingTitle: "正在下载 VS Code Server",
      downloadingText: "只需下载一次，之后会直接使用本地副本。",
      extractingTitle: "正在解压 VS Code Server",
      extractingSub: "请稍候",
      extractingText: "正在把下载的压缩包解压到数据目录。",
      startingTitle: "正在启动 VS Code Server",
      startingText: "正在本地回环端口上打开工作台。",
      preparingTitle: "正在准备 VS Code Web",
      preparingText: "正在应用设置。",
      retry: "重试",
      reload: "刷新页面",
      failedTitle: "VS Code Server 无法启动",
      failedText: "请检查下方设置或重试，错误信息见下方的详情。",
      unsupportedTitle: "无法自动下载",
      unsupportedText: "无法为 {platform} 自动下载 VS Code Server。请手动安装，并在设置中填写服务器目录。",
      unsupportedPlatform: "当前平台",
      disconnectedTitle: "无法连接 Mini App 服务",
      disconnectedText: "Mini App 进程可能正在重启，正在自动重试…",
      reconnect: "立即重试",
      expiredTitle: "Mini App 会话已过期",
      expiredText: "Mini App 重启后访问令牌已变化。请刷新此页面重新连接，或关闭并重新打开 Mini App。",
      progressUnknown: "已下载 {received}",
      progressPercent: "{percent}% · {received} / {total}",
      langPackBanner:
        "语言包与 VS Code {version} 不匹配：{packs}。界面文字可能异常，请在 VS Code 中更新或移除这些扩展。",
      dismiss: "关闭",
      fieldFolder: "要打开的文件夹",
      fieldFolderHint: "绝对路径。留空则使用当前对话的项目文件夹。",
      fieldVersion: "VS Code 版本",
      fieldVersionHint: "留空或 latest 使用最新的服务器版本。",
      fieldQuality: "发布通道",
      qualityStable: "稳定版",
      qualityInsider: "Insiders",
      fieldTelemetry: "遥测",
      telemetryOff: "关闭",
      telemetryCrash: "仅崩溃报告",
      telemetryError: "错误",
      telemetryAll: "全部",
      fieldTelemetryHint: "传递给 VS Code Server 进程。",
      fieldDownloadBase: "下载基础 URL",
      fieldServerDir: "手动指定服务器目录",
      fieldServerDirHint: "使用已安装的 VS Code Server，而不自动下载。",
      fieldAutoDownload: "缺失时自动下载",
      fieldAutoRestart: "异常退出后自动重启",
      fieldFont: "在编辑器中使用内置 JetBrains Mono 字体",
    },
  };

  function detectLang() {
    const raw = (navigator.language || "en").toLowerCase();
    return raw.indexOf("zh") === 0 ? "zh" : "en";
  }

  let lang = detectLang();
  let snapshot = null;
  let setupAction = null;
  let actionPending = false;
  let settingsOpen = false;
  let settingsBusy = false;
  let iframeUrl = "";
  let currentBannerKey = "";
  let dismissedBannerKey = "";
  let renderKey = "";
  let connectionState = "ok";
  let contextReported = false;
  let pollTimer = 0;
  let pollInFlight = false;

  const base = new URL("./", location.href);
  base.search = "";
  base.hash = "";
  const baseUrlString = base.href.replace(/\/+$/, "");

  const $ = (id) => document.getElementById(id);
  const els = {
    viewLoading: $("view-loading"),
    loadingText: $("loading-text"),
    viewBusy: $("view-busy"),
    busyTitle: $("busy-title"),
    busySub: $("busy-sub"),
    busyText: $("busy-text"),
    busySettings: $("busy-settings"),
    progressBar: $("progress-bar"),
    progressMeta: $("progress-meta"),
    viewSetup: $("view-setup"),
    setupTitle: $("setup-title"),
    setupKicker: $("setup-kicker"),
    setupText: $("setup-text"),
    setupLicense: $("setup-license"),
    licenseNote: $("license-note"),
    licenseLink: $("license-link"),
    privacyLink: $("privacy-link"),
    setupDetail: $("setup-detail"),
    setupPrimary: $("setup-primary"),
    setupSecondary: $("setup-secondary"),
    setupStatus: $("setup-status"),
    viewReady: $("view-ready"),
    banner: $("banner"),
    bannerText: $("banner-text"),
    bannerClose: $("banner-close"),
    editor: $("editor"),
    folderChip: $("folder-chip"),
    settingsButton: $("settings-button"),
    drawer: $("settings-drawer"),
    backdrop: $("settings-backdrop"),
    settingsClose: $("settings-close"),
    form: $("settings-form"),
    setFolder: $("set-folder"),
    setVersion: $("set-version"),
    setQuality: $("set-quality"),
    setTelemetry: $("set-telemetry"),
    setDownloadBase: $("set-download-base"),
    setServerDir: $("set-server-dir"),
    setAutoDownload: $("set-auto-download"),
    setAutoRestart: $("set-auto-restart"),
    setFont: $("set-font"),
    settingsResult: $("settings-result"),
    settingsSave: $("settings-save"),
    settingsCancel: $("settings-cancel"),
  };

  function t(key, params) {
    const table = MESSAGES[lang] || MESSAGES.en;
    let text = table[key];
    if (text === undefined) text = MESSAGES.en[key];
    if (text === undefined) text = key;
    if (params) {
      for (const name of Object.keys(params)) {
        text = text.split("{" + name + "}").join(String(params[name]));
      }
    }
    return text;
  }

  function apiUrl(path) {
    return new URL(path, base).toString();
  }

  async function requestJson(path, options) {
    const opts = Object.assign({ cache: "no-store", credentials: "same-origin" }, options || {});
    if (opts.body !== undefined) {
      opts.headers = Object.assign({ "content-type": "application/json" }, opts.headers || {});
    }
    const response = await fetch(apiUrl(path), opts);
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error((data && data.error) || "HTTP " + response.status);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function formatBytes(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let size = n;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    const digits = size >= 100 || index === 0 ? 0 : 1;
    return size.toFixed(digits) + " " + units[index];
  }

  function platformLabel(s) {
    if (s && s.platform && typeof s.platform.label === "string" && s.platform.label !== "") {
      return s.platform.label;
    }
    return "";
  }

  function subtitleFor(s) {
    const parts = [];
    if (s && typeof s.version === "string" && s.version !== "") parts.push("VS Code " + s.version);
    const platform = platformLabel(s);
    if (platform !== "") parts.push(platform);
    return parts.join(" · ");
  }

  function translateStatic() {
    document.title = t("appTitle");
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    const nodes = document.querySelectorAll("[data-i18n]");
    for (const node of nodes) {
      const key = node.getAttribute("data-i18n");
      if (key) node.textContent = t(key);
    }
    els.settingsButton.setAttribute("aria-label", t("settings"));
    els.settingsClose.setAttribute("aria-label", t("close"));
    els.bannerClose.setAttribute("aria-label", t("dismiss"));
    els.editor.title = t("editorTitle");
    els.loadingText.textContent = t("loading");
    els.setVersion.placeholder = "latest";
  }

  function applyTheme(theme) {
    if (theme === "light" || theme === "dark") {
      document.documentElement.dataset.theme = theme;
    }
  }

  function applyLanguage(language) {
    const raw = typeof language === "string" ? language.toLowerCase() : "";
    let next = lang;
    if (raw.indexOf("zh") === 0) next = "zh";
    else if (raw.indexOf("en") === 0) next = "en";
    if (next === lang) return;
    lang = next;
    rerender();
  }

  function hostMiniapp() {
    if (window.miniapp) return window.miniapp;
    if (window.mcode && window.mcode.miniapp) return window.mcode.miniapp;
    return null;
  }

  function connectHostUi() {
    const host = hostMiniapp();
    const ui = host && host.host && host.host.ui;
    if (!ui) return;
    const onChange = (state) => {
      if (!state) return;
      applyTheme(state.theme);
      applyLanguage(state.language);
    };
    if (typeof ui.subscribe === "function") {
      try {
        const subscription = ui.subscribe(onChange, { onError: () => {} });
        window.addEventListener(
          "pagehide",
          () => {
            try {
              if (subscription && typeof subscription.dispose === "function") subscription.dispose();
            } catch {
              /* already gone */
            }
          },
          { once: true },
        );
        return;
      } catch {
        /* fall through to getState */
      }
    }
    if (typeof ui.getState === "function") {
      Promise.resolve(ui.getState())
        .then(onChange)
        .catch(() => {});
    }
  }

  async function readSessionFolder() {
    try {
      const host = hostMiniapp();
      if (!host) return "";
      let current = null;
      if (host.session && typeof host.session.get === "function") {
        current = await host.session.get();
      } else if (host.agent && typeof host.agent.session === "function") {
        current = await host.agent.session();
      }
      if (!current || typeof current !== "object") return "";
      if (current.isDefaultWorkspace === true) return "";
      if (typeof current.workspaceDir === "string" && current.workspaceDir !== "") {
        return current.workspaceDir;
      }
      return "";
    } catch {
      return "";
    }
  }

  function waitAtMost(promise, ms) {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve("");
      }, ms);
      Promise.resolve(promise).then(
        (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve("");
        },
      );
    });
  }

  async function reportContext() {
    // Report the browser-facing base immediately: the Node proxy needs it
    // before the editor iframe loads. Reading the Host's current session may
    // wait on a Host bridge that does not answer, so it gets a short deadline
    // and updates the folder afterwards when it arrives.
    try {
      await requestJson("api/context", {
        method: "POST",
        body: JSON.stringify({ baseUrl: baseUrlString, folder: "" }),
      });
      contextReported = true;
    } catch (error) {
      if (error && error.status === 400) contextReported = true;
      else throw error;
    }
    void applySessionFolder();
  }

  async function applySessionFolder() {
    const folder = await waitAtMost(readSessionFolder(), 1200);
    if (folder === "") return;
    try {
      const result = await requestJson("api/context", {
        method: "POST",
        body: JSON.stringify({ baseUrl: baseUrlString, folder }),
      });
      if (result && result.ok && snapshot && snapshot.status === "ready") {
        void poll();
      }
    } catch {
      /* the base URL was already reported; the folder can still be set in Settings */
    }
  }

  function showOnly(name) {
    els.viewLoading.classList.toggle("hidden", name !== "loading");
    els.viewBusy.classList.toggle("hidden", name !== "busy");
    els.viewSetup.classList.toggle("hidden", name !== "setup");
    els.viewReady.classList.toggle("hidden", name !== "ready");
  }

  function leaveReady() {
    if (iframeUrl !== "") {
      iframeUrl = "";
      els.editor.src = "about:blank";
    }
    els.banner.classList.add("hidden");
  }

  function updateFolderChip(s) {
    const folder = s && typeof s.folder === "string" ? s.folder : "";
    if (s && s.status === "ready" && folder !== "") {
      els.folderChip.textContent = folder;
      els.folderChip.title = folder;
      els.folderChip.classList.remove("hidden");
    } else {
      els.folderChip.classList.add("hidden");
    }
  }

  function renderReady(s) {
    showOnly("ready");
    const target = new URL("vscode/", base);
    if (typeof s.folder === "string" && s.folder !== "") {
      target.searchParams.set("folder", s.folder);
    }
    const nextUrl = target.toString();
    if (nextUrl !== iframeUrl) {
      iframeUrl = nextUrl;
      els.editor.src = nextUrl;
    }
    const mismatched = Array.isArray(s.languagePacks)
      ? s.languagePacks.filter((pack) => pack && pack.matches === false)
      : [];
    const bannerKey = mismatched
      .map((pack) => String(pack.id || "") + "@" + String(pack.version || ""))
      .join("|");
    currentBannerKey = bannerKey;
    if (bannerKey !== "" && bannerKey !== dismissedBannerKey) {
      els.bannerText.textContent = t("langPackBanner", {
        version: s.version || "?",
        packs: mismatched
          .map((pack) => (pack.id || "unknown") + " " + (pack.version || ""))
          .join(", "),
      });
      els.banner.classList.remove("hidden");
    } else {
      els.banner.classList.add("hidden");
    }
  }

  function updateDownloadProgress(s) {
    const received = Number(s.received) > 0 ? Number(s.received) : 0;
    const total = Number(s.total) > 0 ? Number(s.total) : 0;
    if (total > 0) {
      const percent = Math.min(100, Math.max(0, Math.round((received / total) * 100)));
      els.progressBar.style.width = percent + "%";
      els.progressMeta.textContent = t("progressPercent", {
        percent: percent,
        received: formatBytes(received),
        total: formatBytes(total),
      });
    } else {
      els.progressBar.style.width = "100%";
      els.progressMeta.textContent = t("progressUnknown", { received: formatBytes(received) });
    }
  }

  function renderBusy(config) {
    showOnly("busy");
    els.busyTitle.textContent = config.title;
    els.busySub.textContent = config.sub || "";
    els.busySub.classList.toggle("hidden", !config.sub);
    els.busyText.textContent = config.text;
    els.progressBar.classList.toggle("indeterminate", Boolean(config.indeterminate));
    if (config.indeterminate) {
      els.progressBar.style.width = "";
      els.progressMeta.textContent = "";
    }
  }

  function renderSetup(config) {
    showOnly("setup");
    els.setupTitle.textContent = config.title;
    els.setupKicker.textContent = config.kicker || "";
    els.setupKicker.classList.toggle("hidden", !config.kicker);
    els.setupText.textContent = config.text;
    els.setupLicense.classList.toggle("hidden", config.license !== true);
    if (config.license === true) {
      els.licenseNote.textContent = t("licenseHint");
      els.licenseLink.textContent = t("licenseLink");
      els.licenseLink.href = config.licenseUrl || "https://aka.ms/vscode-server-license";
      els.privacyLink.textContent = t("privacyLink");
      els.privacyLink.href =
        config.privacyUrl || "https://privacy.microsoft.com/en-us/privacystatement";
    }
    const detail = config.detail || "";
    els.setupDetail.textContent = detail;
    els.setupDetail.classList.toggle("hidden", detail === "");
    els.setupPrimary.textContent = config.primaryLabel;
    els.setupPrimary.disabled = actionPending;
    setupAction = config.action;
    if (config.secondary) {
      els.setupSecondary.textContent = config.secondary.label;
      els.setupSecondary.onclick = config.secondary.onClick;
      els.setupSecondary.classList.remove("hidden");
    } else {
      els.setupSecondary.onclick = null;
      els.setupSecondary.classList.add("hidden");
    }
    els.setupStatus.textContent = "";
    els.setupStatus.className = "status-line";
  }

  function renderNonReady(s) {
    const sub = subtitleFor(s);
    switch (s.status) {
      case "needs-license":
        renderSetup({
          title: t("licenseTitle"),
          kicker: sub || platformLabel(s),
          text: t("licenseText"),
          license: true,
          licenseUrl: s.licenseUrl,
          privacyUrl: s.privacyUrl,
          primaryLabel: t("agreeContinue"),
          action: () =>
            requestJson("api/start", {
              method: "POST",
              body: JSON.stringify({ acceptLicense: true }),
            }),
        });
        break;
      case "missing":
        renderSetup({
          title: t("missingTitle"),
          kicker: sub,
          text: t("missingText"),
          primaryLabel: t("download"),
          action: () =>
            requestJson("api/start", {
              method: "POST",
              body: JSON.stringify({ download: true }),
            }),
          secondary: { label: t("openSettings"), onClick: openSettings },
        });
        break;
      case "failed":
        renderSetup({
          title: t("failedTitle"),
          kicker: sub,
          text: t("failedText"),
          detail: s.message || "",
          primaryLabel: t("retry"),
          action: () =>
            requestJson("api/start", {
              method: "POST",
              body: JSON.stringify({ retry: true }),
            }),
          secondary: { label: t("openSettings"), onClick: openSettings },
        });
        break;
      case "unsupported":
        renderSetup({
          title: t("unsupportedTitle"),
          kicker: sub,
          text: t("unsupportedText", {
            platform: platformLabel(s) || t("unsupportedPlatform"),
          }),
          primaryLabel: t("openSettings"),
          action: async () => {
            await openSettings();
            return null;
          },
        });
        break;
      case "downloading":
        renderBusy({
          title: t("downloadingTitle"),
          sub,
          text: t("downloadingText"),
          indeterminate: false,
        });
        updateDownloadProgress(s);
        break;
      case "extracting":
        renderBusy({
          title: t("extractingTitle"),
          sub: t("extractingSub"),
          text: t("extractingText"),
          indeterminate: true,
        });
        break;
      case "starting":
        renderBusy({
          title: t("startingTitle"),
          sub,
          text: t("startingText"),
          indeterminate: true,
        });
        break;
      case "idle":
      default:
        renderBusy({
          title: t("preparingTitle"),
          sub,
          text: t("preparingText"),
          indeterminate: true,
        });
        break;
    }
  }

  function applySnapshot(next) {
    if (!next || typeof next !== "object" || typeof next.status !== "string") return;
    snapshot = next;
    connectionState = "ok";
    updateFolderChip(next);
    if (next.status === "ready") {
      renderKey = "ready|" + lang;
      renderReady(next);
      return;
    }
    leaveReady();
    const key = [next.status, next.message || "", next.folder || "", platformLabel(next), lang].join("|");
    if (
      key === renderKey &&
      (next.status === "downloading" ||
        next.status === "extracting" ||
        next.status === "starting" ||
        next.status === "idle")
    ) {
      if (next.status === "downloading") updateDownloadProgress(next);
      return;
    }
    renderKey = key;
    renderNonReady(next);
  }

  function showDisconnected() {
    if (connectionState === "expired") return;
    const key = "disconnected|" + lang;
    if (connectionState === "disconnected" && renderKey === key) return;
    connectionState = "disconnected";
    renderKey = key;
    leaveReady();
    renderSetup({
      title: t("disconnectedTitle"),
      text: t("disconnectedText"),
      primaryLabel: t("reconnect"),
      action: async () => {
        clearTimeout(pollTimer);
        await poll();
        return null;
      },
    });
  }

  function showExpired() {
    clearTimeout(pollTimer);
    const key = "expired|" + lang;
    if (connectionState === "expired" && renderKey === key) return;
    connectionState = "expired";
    renderKey = key;
    leaveReady();
    renderSetup({
      title: t("expiredTitle"),
      text: t("expiredText"),
      primaryLabel: t("reload"),
      action: async () => {
        location.reload();
        return null;
      },
    });
  }

  function schedulePoll(delay) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      void poll();
    }, delay);
  }

  async function poll() {
    if (pollInFlight) return;
    pollInFlight = true;
    clearTimeout(pollTimer);
    try {
      if (!contextReported) await reportContext();
      const next = await requestJson("api/status");
      applySnapshot(next);
      schedulePoll(next && next.status === "ready" ? 4000 : 1000);
    } catch (error) {
      if (error && error.status === 401) {
        showExpired();
        return;
      }
      showDisconnected();
      schedulePoll(2000);
    } finally {
      pollInFlight = false;
    }
  }

  function rerender() {
    translateStatic();
    if (connectionState === "expired") {
      renderKey = "";
      showExpired();
      return;
    }
    if (connectionState === "disconnected") {
      renderKey = "";
      showDisconnected();
      return;
    }
    if (snapshot) {
      renderKey = "";
      applySnapshot(snapshot);
    } else {
      showOnly("loading");
    }
    if (settingsOpen) setSettingsResult("", "");
  }

  async function runSetupAction() {
    if (actionPending || typeof setupAction !== "function") return;
    actionPending = true;
    els.setupPrimary.disabled = true;
    els.setupStatus.textContent = "";
    els.setupStatus.className = "status-line";
    try {
      const next = await setupAction();
      if (next && typeof next === "object" && typeof next.status === "string") {
        renderKey = "";
        applySnapshot(next);
        schedulePoll(next.status === "ready" ? 500 : 250);
      }
    } catch (error) {
      if (error && error.status === 401) {
        showExpired();
        return;
      }
      els.setupStatus.textContent = t("actionFailed");
      els.setupStatus.className = "status-line error";
    } finally {
      actionPending = false;
      els.setupPrimary.disabled = false;
    }
  }

  function setSettingsResult(text, kind) {
    els.settingsResult.textContent = text;
    els.settingsResult.className = "status-line" + (kind ? " " + kind : "");
  }

  function fillSettings(s) {
    const source = s || {};
    els.setFolder.value = typeof source.folder === "string" ? source.folder : "";
    els.setVersion.value = typeof source.vscodeVersion === "string" ? source.vscodeVersion : "";
    els.setQuality.value = source.quality === "insider" ? "insider" : "stable";
    const telemetry = ["off", "crash", "error", "all"];
    els.setTelemetry.value = telemetry.indexOf(source.telemetryLevel) >= 0 ? source.telemetryLevel : "off";
    els.setDownloadBase.value =
      typeof source.downloadBase === "string"
        ? source.downloadBase
        : "https://update.code.visualstudio.com";
    els.setServerDir.value = typeof source.serverDir === "string" ? source.serverDir : "";
    els.setAutoDownload.checked = source.autoDownload !== false;
    els.setAutoRestart.checked = source.autoRestart !== false;
    els.setFont.checked = source.font !== false;
  }

  async function openSettings() {
    if (settingsOpen) return;
    settingsOpen = true;
    setSettingsResult("", "");
    fillSettings(snapshot ? snapshot.settings : {});
    els.drawer.classList.remove("hidden");
    try {
      const data = await requestJson("api/settings");
      if (settingsOpen && data && data.settings) fillSettings(data.settings);
    } catch (error) {
      if (error && error.status === 401) {
        closeSettings();
        showExpired();
      }
    }
    els.settingsSave.focus();
  }

  function closeSettings() {
    if (!settingsOpen) return;
    settingsOpen = false;
    els.drawer.classList.add("hidden");
    els.settingsButton.focus();
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (settingsBusy) return;
    settingsBusy = true;
    els.settingsSave.disabled = true;
    setSettingsResult(t("saving"), "");
    const patch = {
      folder: els.setFolder.value.trim(),
      vscodeVersion: els.setVersion.value.trim(),
      quality: els.setQuality.value,
      telemetryLevel: els.setTelemetry.value,
      downloadBase: els.setDownloadBase.value.trim(),
      serverDir: els.setServerDir.value.trim(),
      autoDownload: els.setAutoDownload.checked,
      autoRestart: els.setAutoRestart.checked,
      font: els.setFont.checked,
    };
    try {
      const result = await requestJson("api/settings", {
        method: "POST",
        body: JSON.stringify({ settings: patch }),
      });
      if (result && result.settings) fillSettings(result.settings);
      if (result && result.status) {
        renderKey = "";
        applySnapshot(result.status);
      }
      setSettingsResult(t(result && result.restartRequired ? "savedRestart" : "saved"), "success");
      schedulePoll(250);
    } catch (error) {
      if (error && error.status === 401) {
        closeSettings();
        showExpired();
        return;
      }
      setSettingsResult(t("saveFailed"), "error");
    } finally {
      settingsBusy = false;
      els.settingsSave.disabled = false;
    }
  }

  function bindEvents() {
    els.setupPrimary.addEventListener("click", () => {
      void runSetupAction();
    });
    els.busySettings.addEventListener("click", () => {
      void openSettings();
    });
    els.settingsButton.addEventListener("click", () => {
      void openSettings();
    });
    els.settingsClose.addEventListener("click", closeSettings);
    els.settingsCancel.addEventListener("click", closeSettings);
    els.backdrop.addEventListener("click", closeSettings);
    els.form.addEventListener("submit", (event) => {
      void saveSettings(event);
    });
    els.bannerClose.addEventListener("click", () => {
      dismissedBannerKey = currentBannerKey;
      els.banner.classList.add("hidden");
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && settingsOpen) closeSettings();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (connectionState !== "expired") {
          clearTimeout(pollTimer);
          void poll();
        }
      } else {
        clearTimeout(pollTimer);
      }
    });
    window.addEventListener("pagehide", () => {
      clearTimeout(pollTimer);
    });
  }

  function init() {
    translateStatic();
    connectHostUi();
    showOnly("loading");
    bindEvents();
    void (async () => {
      await reportContext();
      await poll();
    })();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
