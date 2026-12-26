import { t } from "./i18n.mjs";
import { llmOf } from "./native-llm.mjs";

// Call only at a model dispatch boundary. Legacy clients omit the guard.
// Explicit null means the UI offered local processing only.
export function assertExpectedRoute(payload, route) {
  if (!Object.hasOwn(payload, "expectedRoute")) return;
  const expected = payload.expectedRoute;
  if (typeof expected?.provider !== "string" || !expected.provider || expected.provider.length > 100 ||
      typeof expected.model !== "string" || !expected.model || expected.model.length > 200 ||
      expected.provider !== route.provider || expected.model !== route.model) {
    throw Object.assign(new Error(t("模型已变更，未发送。请确认当前模型后再发送。")), { code: "route-changed" });
  }
}

/** Adapter error messages can contain URLs, headers or response bodies. */
function catalogErrorCode(error) {
  return error?.code === "timeout" || error?.code === "TIMEOUT" ? "timeout" : "failed";
}

function catalogErrorLabel(code) {
  return code === "timeout" ? t("读取模型目录超时") : t("读取模型目录失败");
}

/** Cache only neutral failure codes. Joined requests can use different locales. */
function localizedCatalog(data) {
  if (!data.failures.length) return data;
  return {
    ...data,
    failures: data.failures.map(({ provider, name, code }) => ({ provider, name, message: catalogErrorLabel(code) })),
  };
}

/** Reject with `code:"timeout"` after `timeoutMs`; the timer is always cleared. */
async function withTimeout(promise, timeoutMs, label = "timeout") {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(label), { code: "timeout" })), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Explain why the selected AI model route cannot be used. */
export function aiRouteFailureMessage(selection, translate = t) {
  switch (selection.reason) {
    case "llm-unavailable":
      return translate("当前 DSH 未提供 AI 模型服务，请检查 DSH 版本和模型配置");
    case "provider-unavailable":
      return selection.source === "default"
        ? translate("DSH 默认模型提供方 {0} 不可用，请在 DSH 设置 → 模型 中配置", [selection.provider])
        : translate("所选模型提供方 {0} 已不可用，请在看板中重新选择模型", [selection.provider]);
    case "no-default-model":
      return translate("DSH 尚未设置默认模型，请在看板中选择模型，或在 DSH 设置 → 模型中配置默认模型");
    default:
      return translate("AI 模型不可用");
  }
}

/**
 * Resolve AI provider/model routes synchronously and cache the flat `GET /ai/models`
 * catalog with event-driven invalidation.
 */
export function createAiRouteController({
  ctx,
  getSettings,
  logWarn,
  catalogTimeoutMs = 8000,
  catalogTtlMs = 30_000,
}) {
  let aiCatalogCache = { at: 0, data: null };
  let aiCatalogPromise = null;
  let aiCatalogGeneration = 0;
  let disposed = false;
  const aiCatalogOffs = [];

  function llmService() {
    return llmOf(ctx);
  }

  /** Registered providers as `{id,name}` records; external host code is never trusted. */
  function providerRoutes(llm) {
    try {
      const routes = llm.listProviders();
      if (!Array.isArray(routes)) return null;
      return routes
        .filter((route) => route && typeof route.id === "string" && route.id)
        .map((route) => ({ id: route.id, name: typeof route.name === "string" && route.name ? route.name : route.id }));
    } catch {
      logWarn("[super-kanban] model providers unavailable");
      return null;
    }
  }

  /** The DSH default model selection (live reference), or null when unreadable. */
  function defaultModelSelection() {
    try {
      if (typeof ctx?.get !== "function") return null;
      const selection = ctx.get("agentDefaultModel")?.currentSelection?.();
      if (
        selection &&
        typeof selection.provider === "string" &&
        selection.provider &&
        typeof selection.model === "string" &&
        selection.model
      ) {
        return { provider: selection.provider, model: selection.model };
      }
    } catch {
      /* optional service: absent in minimal hosts, may also throw */
    }
    return null;
  }

  /**
   * Sync route check (no catalog I/O — the scan hot path stays fast):
   * explicit provider+model wins, otherwise the live DSH default is followed.
   */
  function aiSelection(llm) {
    if (!llm) return { ok: false, reason: "llm-unavailable" };
    const settings = getSettings();
    const explicitProvider = typeof settings.aiProvider === "string" ? settings.aiProvider.trim() : "";
    const explicitModel = typeof settings.aiModel === "string" ? settings.aiModel.trim() : "";
    const routes = providerRoutes(llm);
    const registered = (id) => routes?.some((route) => route.id === id);
    if (explicitProvider && explicitModel) {
      if (!registered(explicitProvider)) {
        return { ok: false, reason: "provider-unavailable", source: "settings", provider: explicitProvider, model: explicitModel };
      }
      return { ok: true, source: "settings", provider: explicitProvider, model: explicitModel };
    }
    const fallback = defaultModelSelection();
    if (fallback) {
      if (!registered(fallback.provider)) {
        return { ok: false, reason: "provider-unavailable", source: "default", provider: fallback.provider, model: fallback.model };
      }
      return { ok: true, source: "default", provider: fallback.provider, model: fallback.model };
    }
    return { ok: false, reason: "no-default-model" };
  }

  /** Resolve once per operation; follow-default never selects another provider. */
  function resolveAiRoute(llm = llmService()) {
    const selection = aiSelection(llm);
    return selection.ok ? selection : { ...selection, message: aiRouteFailureMessage(selection) };
  }

  function invalidateAiCatalog() {
    aiCatalogGeneration += 1;
    aiCatalogCache = { at: 0, data: null };
    aiCatalogPromise = null;
  }

  /** Build the flat `GET /ai/models` payload (one provider failure never hides the rest). */
  async function buildAiCatalog() {
    const llm = llmService();
    const fetchedAt = new Date().toISOString();
    if (!llm) {
      return { catalogAvailable: false, providers: [], models: [], failures: [], fetchedAt };
    }
    const routes = providerRoutes(llm);
    if (!routes) throw new Error("invalid-provider-catalog");
    const perProvider = await Promise.all(
      routes.map(async (route) => {
        try {
          const models = await withTimeout(llm.listModels(route.id), catalogTimeoutMs, "catalog-timeout");
          if (!Array.isArray(models)) throw new Error("invalid-model-catalog");
          const list = models
            .filter((model) => model && typeof model.id === "string" && model.id)
            .map((model) => ({
              provider: route.id,
              id: model.id,
              name: typeof model.name === "string" && model.name ? model.name : model.id,
            }));
          return { id: route.id, name: route.name, models: list, failure: null };
        } catch (error) {
          const failure = catalogErrorCode(error);
          logWarn(`[super-kanban] ${catalogErrorLabel(failure)}`);
          return { id: route.id, name: route.name, models: [], failure };
        }
      }),
    );
    return {
      catalogAvailable: true,
      providers: perProvider.map((provider) => ({ id: provider.id, name: provider.name, modelCount: provider.models.length })),
      models: perProvider.flatMap((provider) => provider.models),
      failures: perProvider
        .filter((provider) => provider.failure)
        .map((provider) => ({ provider: provider.id, name: provider.name, code: provider.failure })),
      fetchedAt,
    };
  }

  async function getAiCatalog(refresh, retry = true) {
    const ttl = refresh ? 2000 : catalogTtlMs;
    if (aiCatalogCache.data && Date.now() - aiCatalogCache.at < ttl) return localizedCatalog(aiCatalogCache.data);
    const generation = aiCatalogGeneration;
    const promise = aiCatalogPromise || buildAiCatalog();
    // A provider may synchronously announce a change from inside listModels.
    if (generation === aiCatalogGeneration) aiCatalogPromise = promise;
    try {
      const data = await promise;
      // Every waiter, including joined requests, must validate its generation.
      // Rejoin a newer lookup once; continuous provider churn cannot loop.
      if (disposed || generation !== aiCatalogGeneration) {
        if (retry && !disposed) return getAiCatalog(false, false);
        throw new Error("catalog-invalidated");
      }
      aiCatalogCache = { at: Date.now(), data };
      return localizedCatalog(data);
    } catch (error) {
      // The endpoint must degrade instead of 500: report it through `failures[]`.
      const label = catalogErrorLabel(catalogErrorCode(error));
      logWarn(`[super-kanban] ${label}`);
      return {
        catalogAvailable: Boolean(llmService()),
        providers: [],
        models: [],
        failures: [{ provider: "", name: "", message: label }],
        fetchedAt: new Date().toISOString(),
      };
    } finally {
      if (aiCatalogPromise === promise) aiCatalogPromise = null;
    }
  }

  /** Subscribe to DSH catalog events when the host event bus exists. */
  function subscribeEvents() {
    if (typeof ctx?.on !== "function") return;
    const invalidate = () => invalidateAiCatalog();
    for (const event of ["llm/adapters-updated", "llm/models-updated"]) {
      try {
        const off = ctx.on(event, invalidate);
        if (typeof off === "function") aiCatalogOffs.push(off);
      } catch {
        /* absent event: the 30s TTL still bounds staleness */
      }
    }
  }

  function dispose() {
    disposed = true;
    invalidateAiCatalog();
    for (const off of aiCatalogOffs.splice(0)) {
      try {
        off();
      } catch {
        /* disposer is host code */
      }
    }
  }

  return {
    llmService,
    defaultModelSelection,
    aiSelection,
    resolveAiRoute,
    getAiCatalog,
    invalidateAiCatalog,
    subscribeEvents,
    dispose,
  };
}
