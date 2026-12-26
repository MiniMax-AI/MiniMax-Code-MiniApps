/* --------------------- v0.5：AI 模型 / 预算辅助函数 --------------------- */

// /ai/models 的模块级缓存：设置弹窗打开时拉取，抽屉只读 provider 显示名映射。
let aiCatalogCache = null; // { at, catalogAvailable, default, providers, models, groups, failures, fetchedAt }
let aiCatalogProviders = []; // [{ id, name, modelCount }]

function textOf(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

/** aiBudgetMode 归一化：只认 "fixed"，其余（缺失 / 脏值）一律按默认 auto；禁止用数字 0 表示自动。 */
function aiBudgetModeOf(mode) {
  return mode === "fixed" ? "fixed" : AI_BUDGET_MODE_DEFAULT;
}

function isAutoBudgetMode(mode) {
  return aiBudgetModeOf(mode) === "auto";
}

/** settings.aiProvider + aiModel 成对读取；只有一半时视为「跟随 DSH 默认」。 */
function aiModelRef(settings) {
  if (!settings || typeof settings !== "object") return null;
  const provider = textOf(settings.aiProvider);
  const model = textOf(settings.aiModel);
  return provider && model ? { provider, model } : null;
}

/** select 的 option value：""=跟随默认；具体模型用 JSON 数组编码，避免 id 里 : / @ 产生歧义。 */
function aiModelValue(ref) {
  return ref && ref.provider && ref.model ? JSON.stringify([ref.provider, ref.model]) : "";
}

function selectedModelLabel(route) {
  if (!route?.model) return route?.ok === false ? t("未配置模型") : t("DSH 默认");
  return modelNameOf(route.provider, route.model);
}

function parseAiModelValue(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const provider = textOf(parsed[0]);
    const model = textOf(parsed[1]);
    return provider && model ? { provider, model } : null;
  } catch {
    return null;
  }
}

/** 固定档兜底：当前值不在标准档位时补一项，旧 state / 手改值也能显示与回切。 */
function withAiCallOptions(value) {
  const number = Number(value);
  const extra =
    Number.isFinite(number) && number >= AI_MAX_CALLS_MIN && number <= AI_MAX_CALLS_MAX ? Math.round(number) : null;
  const options = MAX_AI_CALL_OPTIONS.slice();
  if (extra !== null && !options.includes(extra)) {
    options.push(extra);
    options.sort((left, right) => left - right);
  }
  return options;
}

/** 每日上限兜底：Host 允许 10–500 任意值，当前值不在标准档位时补一项，避免被静默显示成 50。 */
function withDailyAiCallOptions(value) {
  const number = Number(value);
  const extra = Number.isFinite(number) && number >= 10 && number <= 500 ? Math.round(number) : null;
  const options = DAILY_AI_CALL_OPTIONS.slice();
  if (extra !== null && !options.includes(extra)) {
    options.push(extra);
    options.sort((left, right) => left - right);
  }
  return options;
}

// DSH 官方 route 白名单（route id，见 @deepseek-ai/dsh-llm-deepseek-account / -api-key 两条通道）。
// 不按 `deepseek` 前缀判断：用户自定义 provider 可能叫 `deepseek-custom`，按前缀会误判为官方、漏掉第三方隐私提示。
const OFFICIAL_PROVIDERS = Object.freeze(["deepseek-account", "deepseek-official"]);

/** 是否第三方 provider：只把官方 route 白名单视为官方，其余（含 deepseek-* 自定义命名）一律第三方。 */
function isThirdPartyProvider(provider) {
  const id = textOf(provider).toLowerCase();
  return Boolean(id) && !OFFICIAL_PROVIDERS.includes(id);
}

/** provider 显示名：优先用本次会话已加载的模型目录，缺失回落 id（抽屉不额外发请求）。 */
function providerLabel(id) {
  const providerId = textOf(id);
  if (!providerId) return "";
  const hit = aiCatalogProviders.find((provider) => provider.id === providerId);
  return (hit && hit.name) || providerId;
}

function modelNameOf(provider, model) {
  const providerId = textOf(provider);
  const modelId = textOf(model);
  const hit =
    aiCatalogCache && Array.isArray(aiCatalogCache.models)
      ? aiCatalogCache.models.find((item) => item.provider === providerId && item.id === modelId)
      : null;
  return (hit && hit.name) || modelId;
}

// Never send credentials, catalog metadata, or an unavailable route with a command.
function expectedModelRoute(settings, route, budgetEmpty = false) {
  return settings?.aiEnabled && route?.ok && !budgetEmpty
    ? { provider: route.provider, model: route.model } : null;
}

/** 「provider 显示名 / model 显示名」；provider 缺失时只给 model（旧任务样式）。 */
function modelLabel(provider, model) {
  const providerId = textOf(provider);
  const modelText = modelNameOf(providerId, model);
  return providerId ? `${providerLabel(providerId)} / ${modelText}` : modelText;
}

/**
 * GET /ai/models 的容错归一化。契约是扁平包络（提案 §2.3-3）；
 * payload.data ?? payload 仅作为旧实现兜底，不作为契约。
 */
function normalizeAiCatalog(payload) {
  const body = payload && payload.data && typeof payload.data === "object" ? payload.data : payload;
  const source = body && typeof body === "object" ? body : {};
  const providers = [];
  const providerById = new Map();
  for (const item of Array.isArray(source.providers) ? source.providers : []) {
    const raw = typeof item === "string" ? { id: item } : item;
    if (!raw || typeof raw !== "object") continue;
    const id = textOf(raw.id);
    if (!id || providerById.has(id)) continue;
    const provider = { id, name: textOf(raw.name) || id, modelCount: Number(raw.modelCount) || 0 };
    providerById.set(id, provider);
    providers.push(provider);
  }
  const models = [];
  const seenModels = new Set();
  for (const item of Array.isArray(source.models) ? source.models : []) {
    if (!item || typeof item !== "object") continue;
    const provider = textOf(item.provider);
    const id = textOf(item.id);
    if (!provider || !id || seenModels.has(provider + "\u0000" + id)) continue;
    seenModels.add(provider + "\u0000" + id);
    models.push({ provider, id, name: textOf(item.name) || id });
  }
  // models 里出现、但 providers 没列的 provider：补一个占位，保证 optgroup 有标题。
  for (const model of models) {
    if (providerById.has(model.provider)) continue;
    const provider = { id: model.provider, name: model.provider, modelCount: 0 };
    providerById.set(provider.id, provider);
    providers.push(provider);
  }
  const groups = providers
    .map((provider) => ({ provider, models: models.filter((model) => model.provider === provider.id) }))
    .filter((group) => group.models.length > 0);
  const failures = (Array.isArray(source.failures) ? source.failures : [])
    .slice(0, 8)
    .reduce((list, item) => {
      if (!item || typeof item !== "object") return list;
      const providerId = textOf(item.provider);
      const name = textOf(item.name) || providerId;
      if (!providerId && !name) return list;
      list.push({ provider: providerId, name, message: textOf(item.message) });
      return list;
    }, []);
  const rawDefault = source.default && typeof source.default === "object" ? source.default : null;
  const defaultRef =
    rawDefault && textOf(rawDefault.provider) && textOf(rawDefault.model)
      ? { provider: textOf(rawDefault.provider), model: textOf(rawDefault.model) }
      : null;
  return {
    catalogAvailable: source.catalogAvailable === true,
    default: defaultRef,
    providers,
    models,
    groups,
    failures,
    fetchedAt: textOf(source.fetchedAt),
  };
}

/**
 * 模型目录状态机：loading / refreshing / ready / empty / unavailable / error。
 * 打开弹窗时拉取；30s 内重开先用缓存渲染再后台刷新；失败不阻塞其它设置保存。
 */
function useAiCatalog() {
  const lifetime = React.useRef(boardLifetime).current;
  const initialStatus = () => {
    if (!aiCatalogCache) return { status: "loading", data: null, error: "", announce: "" };
    const base = aiCatalogCache.catalogAvailable ? (aiCatalogCache.models.length ? "ready" : "empty") : "unavailable";
    const fresh = Date.now() - (Number(aiCatalogCache.at) || 0) < AI_CATALOG_TTL_MS;
    // 30s 内命中缓存直接按终态渲染；过期缓存先展示旧目录并标记 refreshing（stale-while-revalidate）。
    return { status: fresh ? base : "refreshing", data: aiCatalogCache, error: "", announce: "" };
  };
  const [state, setState] = React.useState(initialStatus);
  const mountedRef = React.useRef(true);
  const busyRef = React.useRef(false);
  const manualBusyRef = React.useRef(false);
  const abortRef = React.useRef(null);
  const requestRef = React.useRef(0);

  const load = React.useCallback(async (manual) => {
    if (!lifetime.active || lifetime !== boardLifetime || !mountedRef.current) return;
    if (busyRef.current) {
      if (!manual || manualBusyRef.current) return;
      // 手动刷新优先打断后台自动加载，避免用户点击「刷新」被静默忽略。
      abortRef.current?.abort();
    }
    busyRef.current = true;
    manualBusyRef.current = Boolean(manual);
    const requestId = (requestRef.current += 1);
    const current = () => mountedRef.current && requestRef.current === requestId &&
      lifetime.active && lifetime === boardLifetime;
    const controller = new AbortController();
    abortRef.current = controller;
    const timer = setTimeout(() => controller.abort(), AI_CATALOG_TIMEOUT_MS);
    setState((prev) =>
      prev.data
        ? { ...prev, status: "refreshing", announce: "" }
        : { status: "loading", data: null, error: "", announce: "" },
    );
    try {
      const payload = await apiRequest(manual ? "/ai/models?refresh=1" : "/ai/models", { signal: controller.signal });
      // A Cordis owner can retire before React unmounts the old picker. Do not
      // publish that owner's directory into the next instance's 30-second cache.
      if (!current()) return;
      const catalog = normalizeAiCatalog(payload);
      aiCatalogCache = { ...catalog, at: Date.now() };
      aiCatalogProviders = catalog.providers;
      const modelCount = catalog.models.length;
      const status = catalog.catalogAvailable ? (modelCount ? "ready" : "empty") : "unavailable";
      setState({
        status,
        data: catalog,
        error: "",
        announce: manual ? t("模型目录已更新，共 {0} 个模型", [modelCount]) : "",
      });
    } catch (cause) {
      // 卸载 / 过期请求（例如 StrictMode 重挂载）一律静默，避免脏状态覆盖新请求。
      if (!current()) return;
      const aborted = Boolean(cause && cause.name === "AbortError");
      const message = aborted
        ? t("读取超时（{0} 秒）", [AI_CATALOG_TIMEOUT_MS / 1000])
        : String((cause && cause.message) || cause);
      // 旧 Host 没有该端点：按「目录不可用」降级，不弹错误。
      const status = cause?.status === 404 || /HTTP 404/.test(message) ? "unavailable" : "error";
      setState((prev) => ({
        status,
        data: prev.data,
        error: status === "unavailable" ? "" : message,
        announce: manual && status === "error" ? t("模型目录读取失败：{0}", [message]) : "",
      }));
    } finally {
      clearTimeout(timer);
      // I6：只让「最新请求」清理共享 refs，旧请求（卸载/StrictMode/并发）不得覆盖新请求状态。
      if (requestRef.current === requestId) {
        busyRef.current = false;
        manualBusyRef.current = false;
        abortRef.current = null;
      }
    }
  }, [lifetime]);

  React.useEffect(() => {
    mountedRef.current = true;
    const fresh = Boolean(aiCatalogCache && Date.now() - (Number(aiCatalogCache.at) || 0) < AI_CATALOG_TTL_MS);
    if (!fresh) load(false);
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      const controller = abortRef.current;
      busyRef.current = false;
      manualBusyRef.current = false;
      if (controller) controller.abort();
    };
  }, [load]);

  const refresh = React.useCallback(() => load(true), [load]);
  return { status: state.status, data: state.data, error: state.error, announce: state.announce, refresh };
}

/**
 * 模型说明行文案：状态机各态的可见文案 + 是否用琥珀强调 + 可选操作。
 * 优先级（I4）：已保存模型找不到（目录不可用/为空/未包含）> 目录自身状态/引导 > 跟随默认说明。
 * 保存过的模型即使当前目录不可见，下一次研判仍会尝试，失败才降级规则——这条要先让用户看到。
 */
function catalogNote(catalog, current) {
  const data = catalog.data;
  const models = (data && data.models) || [];
  const failures = (data && data.failures) || [];
  const defaultRef = (data && data.default) || null;
  const failText = failures.length
    ? t(" {0} 个提供方读取失败，仅显示可用模型（{1}{2}）。", [failures.length, failures[0].name || failures[0].provider, failures[0].message ? (displayLocale() === "zh-CN" ? "：" : ": ") + failures[0].message : ""])
    : "";
  const savedFound = current
    ? models.some((item) => item.provider === current.provider && item.id === current.model)
    : false;
  const catalogUsable = catalog.status === "ready" || catalog.status === "refreshing";
  const savedOffline = Boolean(current) && catalog.status !== "loading" && (!catalogUsable || !savedFound);

  // I4：已保存模型不在当前目录（目录不可用 / 为空 / 未包含）时优先说明「仍会尝试、失败降级」。
  if (savedOffline) {
    const detail =
      catalog.status === "unavailable"
        ? t("当前无法读取模型目录")
        : catalog.status === "error"
          ? t("读取模型目录失败（{0}）", [catalog.error || t("未知错误")])
          : t("当前目录中没有该模型");
    return {
      text: t("已保存：{0}；{1}。如果提供方仍可用，系统会继续尝试此模型。{2}{3}", [modelLabel(current.provider, current.model), detail, catalog.status === "unavailable" ? "" : t("可在「DSH 设置 → 模型」中检查后点右侧刷新，或改为跟随默认。"), failText]),
      warn: true,
      followDefault: true,
      retry: catalog.status === "error",
    };
  }
  if (catalog.status === "loading") return { text: t("正在读取模型目录…"), warn: false };
  if (catalog.status === "unavailable") {
    return {
      text: t("当前 DSH 不支持原生模型，扫描将退回本地规则推断。可在「DSH 设置 → 模型」中配置模型提供方或自定义模型 API，或升级 DSH 后重试。"),
      warn: false,
    };
  }
  if (catalog.status === "error") {
    return {
      text: t("读取模型目录失败：{0}", [catalog.error || t("未知错误")]),
      warn: true,
      retry: true,
    };
  }
  if (catalog.status === "empty") {
    // 三种空态文案不同：读取失败 / 已配置提供方但无模型 / 完全没有提供方。
    if (failures.length) {
      return {
        text: t("部分模型提供方读取失败（{0} 个），暂无可用模型；可点右侧刷新重试，或稍后在「DSH 设置 → 模型」检查。", [failures.length]),
        warn: true,
      };
    }
    const hasProviders = Boolean(data && Array.isArray(data.providers) && data.providers.length > 0);
    return hasProviders
      ? {
          text: t("已添加模型提供方，但目录中没有可用模型；请在「DSH 设置 → 模型」中检查凭证或添加模型，再点右侧刷新。"),
          warn: false,
        }
      : {
          text: t("DSH 模型目录中没有可用模型。请先在「DSH 设置 → 模型」中添加模型提供方并配置模型，再点右侧刷新。"),
          warn: false,
        };
  }
  if (current) {
    // 到这里 current 一定已在目录中（离线分支已提前返回）。
    return { text: t("使用 {0}。{1}", [modelLabel(current.provider, current.model), failText]), warn: failures.length > 0 };
  }
  if (!defaultRef) {
    return {
      text: t("DSH 尚未设置默认模型。请选择目录中的模型，或先在 DSH 设置中设定默认模型。{0}", [failText]),
      warn: true,
    };
  }
  const defaultFound = models.some((item) => item.provider === defaultRef.provider && item.id === defaultRef.model);
  if (!defaultFound) {
    return {
      text: t("当前 DSH 默认：{0}（当前目录中不可用，扫描可能降级为规则推断；不会自动切换模型）。{1}", [modelLabel(defaultRef.provider, defaultRef.model), failText]),
      warn: true,
    };
  }
  return {
    text: t("当前 DSH 默认：{0}。{1}", [modelLabel(defaultRef.provider, defaultRef.model), failText]),
    warn: failures.length > 0,
  };
}
