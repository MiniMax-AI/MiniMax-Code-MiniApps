import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict, notFound } from "./http.mjs";
import { t } from "./i18n.mjs";
import { IDEA_LIMIT, IDEA_TEXT_LIMIT } from "./store.mjs";

// The service supplies its active transaction so promotion and task creation commit together.
export function createIdeaCommands({ getState, createTask, checkRevision, touchTask, commitState }) {
  function ideaText(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) throw badRequest(t("灵感内容不能为空"));
    if (text.length > IDEA_TEXT_LIMIT) throw badRequest(t("灵感内容最多 {0} 字", [IDEA_TEXT_LIMIT]));
    return text;
  }

  function checkIdentity(idea, expectedCreatedAt) {
    // Older clients did not send the creation stamp. Current UI pins both
    // identity and revision: a restored backup can reuse an ID and updatedAt.
    if (expectedCreatedAt !== undefined && (!idea || typeof expectedCreatedAt !== "string" || !expectedCreatedAt || idea.createdAt !== expectedCreatedAt)) {
      throw Object.assign(new Error(t("{0}已更新，请核对最新内容后再操作", [t("灵感便签")])), { code: "revision-conflict" });
    }
  }

  function requireIdea({ id, expectedUpdatedAt, expectedCreatedAt }) {
    const idea = getState().ideas.find((item) => item.id === id);
    if (!idea) throw notFound(t("找不到该灵感便签"));
    checkIdentity(idea, expectedCreatedAt);
    checkRevision(idea, expectedUpdatedAt, t("灵感便签"));
    return idea;
  }

  return {
    "idea.add"(payload) {
      const text = ideaText(payload.text);
      const keyed = Object.hasOwn(payload, "requestId");
      if (keyed && (typeof payload.requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(payload.requestId))) {
        throw badRequest(t("便签创建标识无效，请重新打开便签。"));
      }
      const id = keyed ? payload.requestId.toLowerCase() : randomUUID();
      const digest = keyed && createHash("sha256").update(JSON.stringify(["idea/v1", id, text])).digest("hex");
      const state = getState();
      if (keyed) {
        const existing = state.ideas.find(idea => idea.id === id);
        if (existing?.createIntent === digest) return existing; // Preserve later edits/done, without writing.
        if (existing || (Object.hasOwn(payload, "ifMissingAt") && payload.ifMissingAt !== state.savedAt)) {
          throw Object.assign(new Error(t("无法确认原便签，请先核对便签列表。")), { code: "revision-conflict" });
        }
      }
      if (state.ideas.length >= IDEA_LIMIT) throw badRequest(t("灵感便签已达 {0} 条，请先清理一些便签", [IDEA_LIMIT]));
      return commitState(() => {
        const now = new Date().toISOString();
        const idea = { id, text, pinned: false, done: false, createdAt: now, updatedAt: now, ...(keyed ? { createIntent: digest } : {}) };
        getState().ideas.unshift(idea);
        return idea;
      }, "idea", { skipTaskTruncation: true });
    },

    "idea.update"(payload) {
      const idea = requireIdea(payload);
      if (Object.hasOwn(payload, "text")) idea.text = ideaText(payload.text);
      for (const field of ["pinned", "done"]) {
        if (!Object.hasOwn(payload, field)) continue;
        if (typeof payload[field] !== "boolean") throw badRequest(t("灵感便签状态无效"));
        idea[field] = payload[field];
      }
      touchTask(idea);
      return idea;
    },

    "idea.delete"(payload) {
      const idea = requireIdea(payload);
      getState().ideas = getState().ideas.filter((item) => item !== idea);
      return { removed: true };
    },

    "idea.clearDone"({ items }) {
      const state = getState();
      const before = state.ideas.length;
      if (items === undefined) {
        // Clients before scoped confirmation intentionally cleared all completed ideas.
        state.ideas = state.ideas.filter((idea) => !idea.done);
      } else {
        if (!Array.isArray(items) || items.length > IDEA_LIMIT ||
            items.some((item) => !item || typeof item.id !== "string" || typeof item.expectedUpdatedAt !== "string")) {
          throw badRequest(t("灵感便签状态无效"));
        }
        const ids = new Set(items.map(item => item.id));
        if (ids.size !== items.length) throw badRequest(t("灵感便签状态无效"));
        const byId = new Map(state.ideas.map(idea => [idea.id, idea]));
        for (const item of items) {
          const idea = byId.get(item.id);
          checkIdentity(idea, item.expectedCreatedAt);
          if (idea) checkRevision(idea, item.expectedUpdatedAt, t("灵感便签"));
        }
        state.ideas = state.ideas.filter((idea) => !idea.done || !ids.has(idea.id));
      }
      return { removed: before - state.ideas.length };
    },

    "idea.promote"(payload, sessionMeta) {
      const idea = requireIdea(payload);
      if (idea.done) throw conflict(t("请先将便签标为未完成"));
      const task = createTask({
        ...payload,
        title: payload.title ?? idea.text.split(/\r?\n/, 1)[0],
        notes: payload.notes ?? idea.text,
      }, sessionMeta);
      idea.done = true;
      touchTask(idea);
      return task;
    },
  };
}
