import { randomUUID } from "node:crypto";
import { t } from "./i18n.mjs";

/**
 * Super Kanban — access to the DSH native LLM service.
 *
 * The board must work even when the host composition has no `llm` service (old
 * DSH or a minimal profile), so this module never imports `@deepseek-ai/*`
 * packages. It only reads the already-registered service from the Cordis
 * context, which keeps the plugin at zero third-party dependencies.
 *
 * NOTE: do not use `ctx.llm` property access here — without an `inject`
 * declaration Cordis throws `cannot get property "llm" without inject`.
 * `ctx.inject` cannot be used for availability probing either: its callback
 * simply never runs when the service is absent. `ctx.get(name)` is the only
 * safe, non-blocking lookup.
 */

/**
 * Resolve the DSH LLM runtime service from a Cordis context.
 * @param {object|undefined} ctx host context created by the plugin entry.
 * @returns {object|undefined} the `llm` service, or undefined when the host
 *   composition does not provide one.
 */
export function llmOf(ctx) {
  if (!ctx || typeof ctx.get !== "function") return undefined;
  try {
    return ctx.get("llm");
  } catch {
    return undefined;
  }
}

/** @returns {boolean} whether the host composition exposes the native LLM service. */
export function llmAvailable(ctx) {
  return Boolean(llmOf(ctx));
}

export const TIMEOUT_MS = 60_000;
export const MAX_OUTPUT_TOKENS = 4096;

/** DSH accepts a bare user input, but reads source.replayState on every
 * assistant turn. Only the text belongs here, never hidden provider state. */
export function assistantMessage({ provider, model }, text) {
  return {
    id: randomUUID(), role: "assistant",
    source: { kind: "model", provider, model },
    content: [{ type: "text", text }],
  };
}

/** Include cache reads and writes when DSH omits the aggregate token count. */
const USAGE_FIELDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens"];

function mergeUsage(snapshot, usage) {
  for (const key of USAGE_FIELDS) {
    const value = usage?.[key];
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) continue;
    const count = Number(value);
    if (Number.isSafeInteger(count) && count >= 0) snapshot[key] = count;
  }
}

function normalizeUsage({ inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0, totalTokens } = {}) {
  const sum = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  return { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens: totalTokens ?? Math.min(Number.MAX_SAFE_INTEGER, sum) };
}

// Only structured, recognized host codes cross the adapter boundary. Exception
// messages and unknown vendor codes may carry request text, URLs or credentials.
const FAILURE_KINDS = new Map(Object.entries({
  credential: ["AUTH", "FORBIDDEN", "UNAUTHORIZED", "INVALID_API_KEY", "MISSING_CREDENTIAL", "INVALID_CREDENTIAL", "NO_CREDENTIAL_STORE", "401", "403", "HTTP_401", "HTTP_403"],
  "sign-in": ["ACCOUNT_SIGN_IN_REQUIRED", "ACCOUNT_TOKEN_INVALID"],
  quota: ["QUOTA", "ACCOUNT_QUOTA", "402", "HTTP_402"],
  "rate-limit": ["RATE_LIMIT", "OVERLOADED", "429", "HTTP_429"],
  context: ["CONTEXT_WINDOW_EXCEEDED", "CONTEXT_LENGTH", "CONTENT_TOO_LONG", "TOKEN_LIMIT"],
  model: ["UNKNOWN_MODEL", "MODEL_UNSUPPORTED", "NO_ADAPTER"],
  upgrade: ["CLIENT_UPGRADE_REQUIRED"],
  timeout: ["TIMEOUT"],
}).flatMap(([kind, codes]) => codes.map(code => [code, kind])));

function codeOf(value) {
  return typeof value === "string" && value.length <= 48 ? value.toUpperCase()
    : typeof value === "number" && Number.isInteger(value) ? String(value) : "";
}

export function modelFailureKind(code) {
  return FAILURE_KINDS.get(codeOf(code)) || "other";
}

/** Shared advice has no operation-specific claims ("saved", "quota spent", etc.). */
export function modelFailureAdvice(code, translate = t) {
  switch (modelFailureKind(code)) {
    case "credential": return translate("模型凭证缺失、无效或权限不足，请在 DSH 设置 → 模型中检查凭证。");
    case "sign-in": return translate("请重新登录 DSH 的 DeepSeek 账号，然后重试。");
    case "quota": return translate("模型提供方的额度或余额不足。请检查提供方账户，或选择其他模型。");
    case "rate-limit": return translate("模型请求较多或触发限流，请稍后再试或切换其他模型");
    case "context": return translate("输入或上下文过长，请精简后重试");
    case "model": return translate("当前提供方无法使用所选模型，请在看板中重新选择模型。");
    case "upgrade": return translate("所选模型需要更高版本的 DSH，请升级 DSH 或选择其他模型。");
    case "timeout": return translate("模型请求超时，请稍后重试。");
    default: return "";
  }
}

const OTHER_HOST_CODES = new Set(["ABORTED", "CONTENT_REFUSED", "EMPTY_RESPONSE", "INVALID_PREPARED_CALL",
  "MALFORMED_RESPONSE", "SERVER", "STREAM_CLOSED", "TRANSPORT", "UNKNOWN", "UNSUPPORTED_CONTENT", "UNSUPPORTED_REASONING_EFFORT"]);

function providerFailure(error, fallback) {
  const record = error?.failure || error;
  const code = codeOf(record?.code);
  if (!FAILURE_KINDS.has(code) && !OTHER_HOST_CODES.has(code)) return { ok: false, code: fallback };
  const delay = record?.providerRetryAfterMs;
  return { ok: false, code, providerCode: code, retryAfterMs: Number.isFinite(delay) && delay > 0 ? delay : 0 };
}

function invalidPreparedCall() {
  return Object.assign(new Error("Invalid prepared model call"), { code: "INVALID_PREPARED_CALL" });
}

/** A present prepareCall binds this operation to one adapter registration. Only
 * a host without the capability may fall back to its legacy stream entry point. */
async function prepareCall({ llm, provider, model, signal, maxTokens = MAX_OUTPUT_TOKENS }) {
  if (llm.prepareCall == null) return null;
  if (typeof llm.prepareCall !== "function") throw invalidPreparedCall();
  const call = await llm.prepareCall({ provider, model }, signal, (controls, modelInfo) => {
    const effort = modelInfo?.reasoning?.efforts?.[0]?.id;
    const modelDefault = Number(modelInfo?.defaultMaxTokens);
    const cap = Number.isFinite(modelDefault) && modelDefault > 0 ? Math.min(maxTokens, modelDefault) : maxTokens;
    const next = { ...controls, maxTokens: cap };
    return effort === undefined ? next : { ...next, reasoningEffort: effort };
  });
  if (!call || typeof call.stream !== "function" || call.config?.provider !== provider || call.config?.model !== model) {
    throw invalidPreparedCall();
  }
  return call;
}
/**
 * One provider attempt: accumulate text deltas, capture usage and the terminal
 * finish. Never throws for provider outcomes — they become `{ok:false, code}`.
 */
async function collectStream({ llm, provider, model, system, messages, maxTokens = MAX_OUTPUT_TOKENS, onText, maxChars = 96_000 }, controller, reportUsage) {
  let text = "";
  let finish = null;
  let failureStage = "prepare-failed";
  let truncatedByChars = false;
  let sawToolCall = false;
  const usage = {};
  try {
    const call = await prepareCall({ llm, provider, model, signal: controller.signal, maxTokens });
    if (controller.signal.aborted) return { ok: false, code: "aborted" };
    failureStage = "llm-failed";
    const config = call ? { ...call.config } : { provider, model, maxTokens };
    const options = { ...config, messages, system, signal: controller.signal };
    const iterable = call ? call.stream(options) : llm.stream(options);
    for await (const chunk of iterable) {
      if (controller.signal.aborted) break;
      if (!chunk || typeof chunk !== "object") continue;
      if ((chunk.type === "usage" || chunk.type === "finish") && chunk.usage) {
        mergeUsage(usage, chunk.usage);
        if (Object.keys(usage).length) reportUsage(normalizeUsage(usage));
      }
      // Board requests declare no tools. Drain a contradictory stream for its
      // usage and terminal failure, but never reuse its text as an answer.
      if (chunk.type === "tool-call-delta" || (chunk.type === "block-start" && chunk.blockType === "tool-call") ||
          (chunk.type === "block-end" && chunk.block?.type === "tool-call")) sawToolCall = true;
      if (!sawToolCall && chunk.type === "text-delta" && typeof chunk.text === "string" && chunk.text) {
        const delta = chunk.text.slice(0, maxChars - text.length);
        text += delta;
        if (delta) onText?.(delta);
        if (delta.length < chunk.text.length) {
          truncatedByChars = true;
          finish = { kind: "max-tokens" };
          controller.abort();
          break;
        }
      } else if (chunk.type === "finish") {
        finish = chunk.reason;
        break;
      }
    }
  } catch (error) {
    return controller.signal.aborted ? { ok: false, code: "aborted" } : providerFailure(error, failureStage);
  }
  if (truncatedByChars) return { ok: false, code: "truncated", message: "output truncated by maxChars" };
  if (!finish) return { ok: false, code: "stream-closed", message: "LLM stream ended without a terminal finish" };
  if (finish.kind === "aborted") return { ok: false, code: "aborted" };
  if (finish.kind === "error") return providerFailure(finish.failure, "provider-failed");
  if (finish.kind === "max-tokens") return { ok: false, code: "truncated", message: "output truncated by maxTokens" };
  if (finish.kind === "tool-calls" || sawToolCall) return { ok: false, code: "tool-calls", message: "unexpected tool call" };
  // Partial text from a new/unknown terminal reason must never become a
  // successful verdict, a reusable chat turn or a replacement draft.
  if (finish.kind !== "stop") return { ok: false, code: "MALFORMED_RESPONSE" };
  if (!text.trim()) return { ok: false, code: "empty-response", message: "provider returned empty content" };
  return { ok: true, text };
}

export async function streamOnce({ signal, timeoutMs = TIMEOUT_MS, waitForCleanup = false, onUsage, ...request }) {
  if (signal?.aborted) return { ok: false, code: "aborted" };
  const controller = new AbortController();
  let cancellation = null;
  const cancelled = Promise.withResolvers();
  const cancel = (code) => {
    cancellation ||= { ok: false, code };
    controller.abort();
    cancelled.resolve(cancellation);
  };
  const onOuterAbort = () => cancel("aborted");
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = setTimeout(() => cancel("timeout"), timeoutMs);
  timer.unref?.();
  try {
    let usage;
    const response = collectStream(request, controller, (value) => {
      usage = value;
      onUsage?.(value);
    });
    const outcome = await (waitForCleanup ? response : Promise.race([response, cancelled.promise]));
    // Let a cooperative provider finish its async iterator's finally block.
    // An unresponsive stream must not strand an analysis slot or its budget.
    if (cancellation && !waitForCleanup) {
      let grace;
      try {
        await Promise.race([response, new Promise(resolve => { grace = setTimeout(resolve, 100); })]);
      } finally { clearTimeout(grace); }
    }
    const result = cancellation || outcome;
    if (usage) return { ...result, usage };
    return result.ok ? { ...result, usage: normalizeUsage() } : result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}
