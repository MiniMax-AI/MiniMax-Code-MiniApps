window.__ModuleLoader__.load({
  id: 'dsh-blender-plugin',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/surfaces/web/src/surfaces/web/bundle-entry.ts
var React2 = __toESM(require("react"));

// lib/shared/protocol/json-util.js
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value) {
  return value === void 0 || value === null ? "" : String(value);
}

// src/contracts/dynamic.ts
function asRecord(value) {
  return isRecord(value) ? value : {};
}
function asArray(value) {
  return Array.isArray(value) ? value : [];
}

// src/features/dnn/client.ts
var client_exports = {};
__export(client_exports, {
  DNN_DOCS_URL: () => DNN_DOCS_URL,
  DNN_EXPERIMENTAL_TEXT: () => DNN_EXPERIMENTAL_TEXT,
  DNN_MODEL_IDS: () => DNN_MODEL_IDS,
  DNN_STATUS_POLL_MS: () => DNN_STATUS_POLL_MS,
  dnnApplyPayload: () => dnnApplyPayload,
  dnnCanCancelPending: () => dnnCanCancelPending,
  dnnCanRollback: () => dnnCanRollback,
  dnnCandidateFromStatus: () => dnnCandidateFromStatus,
  dnnCandidateInvalidReason: () => dnnCandidateInvalidReason,
  dnnControlState: () => dnnControlState,
  dnnDefaultSelection: () => dnnDefaultSelection,
  dnnDownloadPromptVisible: () => dnnDownloadPromptVisible,
  dnnDownloadSelectionText: () => dnnDownloadSelectionText,
  dnnErrorText: () => dnnErrorText,
  dnnFormUpdate: () => dnnFormUpdate,
  dnnFormatBytes: () => dnnFormatBytes,
  dnnModelOptions: () => dnnModelOptions,
  dnnProbeChecksText: () => dnnProbeChecksText,
  dnnProbeSummary: () => dnnProbeSummary,
  dnnProbeText: () => dnnProbeText,
  dnnRpcPayload: () => dnnRpcPayload,
  dnnShouldApplyAfterDownload: () => dnnShouldApplyAfterDownload,
  dnnStatusText: () => dnnStatusText
});
var DNN_DOCS_URL = "https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md";
var DNN_EXPERIMENTAL_TEXT = "\u5B9E\u9A8C\u6027\u529F\u80FD\uFF1AYOLOv5 \u9884\u8BAD\u7EC3\u6A21\u578B\uFF08GPL-3.0\uFF09\uFF0C\u9ED8\u8BA4\u4EC5 CPU \u63A8\u7406\uFF1B\u68C0\u6D4B\u7ED3\u679C\u53EF\u80FD\u4E0D\u7A33\u5B9A\uFF0CGPU \u9700\u8981\u81EA\u5907 ONNX Runtime \u73AF\u5883\u3002\u63D2\u4EF6\u4E0D\u81EA\u52A8\u5B89\u88C5\u4F9D\u8D56\uFF0C\u4E5F\u4E0D\u5728\u8FD0\u884C\u65F6\u8054\u7F51\u3002";
var DNN_MODEL_IDS = ["yolov5n", "yolov5s", "yolov5m", "yolov5l", "yolov5x"];
var DNN_MODEL_LABELS = {
  yolov5n: "yolov5n\uFF08nano\uFF0C\u6700\u5C0F\uFF0C\u9ED8\u8BA4\uFF09",
  yolov5s: "yolov5s\uFF08small\uFF09",
  yolov5m: "yolov5m\uFF08medium\uFF09",
  yolov5l: "yolov5l\uFF08large\uFF09",
  yolov5x: "yolov5x\uFF08xlarge\uFF0C\u6700\u5927\uFF09"
};
var DNN_MODEL_NOTES = {
  yolov5n: "\u6700\u5FEB\u3001\u7CBE\u5EA6\u6700\u4F4E\uFF0C\u9002\u5408 CPU \u5192\u70DF",
  yolov5s: "CPU \u4E0A\u8F83\u6162\uFF0C\u7CBE\u5EA6\u66F4\u9AD8",
  yolov5m: "\u5EFA\u8BAE GPU / \u81EA\u5907 onnxruntime",
  yolov5l: "\u5EFA\u8BAE GPU / \u81EA\u5907 onnxruntime",
  yolov5x: "\u5EFA\u8BAE GPU / \u81EA\u5907 onnxruntime"
};
var DNN_STATUS_POLL_MS = 1500;
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function dnnModelOptions() {
  return DNN_MODEL_IDS.map((id) => ({
    id,
    label: DNN_MODEL_LABELS[id] || id,
    note: DNN_MODEL_NOTES[id] || ""
  }));
}
function dnnDefaultSelection() {
  return ["yolov5n"];
}
function dnnRpcPayload(op, extra) {
  const out = { op };
  if (extra) for (const key of Object.keys(extra)) out[key] = extra[key];
  return out;
}
function dnnUnwrapValues(raw) {
  if (!isObj(raw)) return null;
  return isObj(raw.values) ? raw.values : raw;
}
function dnnCandidateFromStatus(status) {
  const s = isObj(status) ? status : {};
  const config = isObj(s.config) ? s.config : {};
  let flat = dnnUnwrapValues(config.active);
  if (!flat) {
    const saved = isObj(s.saved) ? s.saved : {};
    if (isObj(saved.vision)) {
      const vision = saved.vision;
      const savedDnn = isObj(vision.dnn) ? vision.dnn : {};
      flat = {
        dnn: !!(isObj(saved.features) && saved.features.dnn === true),
        python: vision.python,
        venv: vision.venv,
        model: vision.model,
        backend: savedDnn.backend,
        device: savedDnn.device
      };
    }
  }
  flat = flat || {};
  const backend = flat.backend === "onnxruntime" ? "onnxruntime" : "opencv";
  let device = flat.device === "auto" || flat.device === "gpu" ? flat.device : "cpu";
  if (backend === "opencv") device = "cpu";
  const model = typeof flat.model === "string" && flat.model.trim() !== "" ? flat.model : "yolov5n";
  const features = isObj(s.features) ? s.features : {};
  const effectiveEnabled = typeof features.dnn === "boolean" ? features.dnn : null;
  const enabled = effectiveEnabled !== null ? effectiveEnabled : flat.dnn === true;
  return {
    features: { dnn: enabled },
    vision: {
      python: typeof flat.python === "string" ? flat.python : "",
      venv: typeof flat.venv === "string" ? flat.venv : "",
      model,
      dnn: { backend, device }
    }
  };
}
function dnnCandidateSignature(candidate) {
  const c = isObj(candidate) ? candidate : {};
  const vision = isObj(c.vision) ? c.vision : {};
  const dnn = isObj(vision.dnn) ? vision.dnn : {};
  return JSON.stringify([
    !!(isObj(c.features) && c.features.dnn),
    String(vision.python || ""),
    String(vision.venv || ""),
    String(vision.model || ""),
    String(dnn.backend || "opencv"),
    String(dnn.device || "cpu")
  ]);
}
function dnnShouldApplyAfterDownload(form, status) {
  if (!form || dnnCandidateInvalidReason(form)) return false;
  return dnnCandidateSignature(form) !== dnnCandidateSignature(dnnCandidateFromStatus(status));
}
function dnnCandidateInvalidReason(candidate) {
  if (!isObj(candidate) || !isObj(candidate.vision)) return "DNN \u914D\u7F6E\u7F3A\u5931";
  const vision = candidate.vision;
  const dnn = isObj(vision.dnn) ? vision.dnn : {};
  const backend = dnn.backend === void 0 || dnn.backend === null ? "opencv" : dnn.backend;
  const device = dnn.device === void 0 || dnn.device === null ? "cpu" : dnn.device;
  if (backend !== "opencv" && backend !== "onnxruntime")
    return "backend \u53EA\u80FD\u662F opencv \u6216 onnxruntime";
  if (device !== "cpu" && device !== "auto" && device !== "gpu")
    return "device \u53EA\u80FD\u662F cpu / auto / gpu";
  if (backend === "opencv" && device !== "cpu")
    return "backend=opencv \u53EA\u652F\u6301 device=cpu\uFF1BGPU \u9700\u8981\u81EA\u5907 vision.venv + backend=onnxruntime";
  const model = String(vision.model || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(model))
    return "\u6A21\u578B id \u975E\u6CD5\uFF08\u53EA\u80FD\u662F\u5B57\u6BCD/\u6570\u5B57/._-\uFF0C\u4E0D\u5141\u8BB8\u8DEF\u5F84\u6216 URL\uFF09";
  return null;
}
function dnnApplyPayload(candidate) {
  return { op: "apply", candidate };
}
function dnnFormUpdate(form, patch) {
  const base = isObj(form) ? form : dnnCandidateFromStatus(null);
  const p = isObj(patch) ? patch : {};
  const vision = isObj(base.vision) ? base.vision : {};
  const baseDnn = isObj(vision.dnn) ? vision.dnn : { backend: "opencv", device: "cpu" };
  const nextDnn = {
    backend: p.backend !== void 0 ? p.backend : baseDnn.backend,
    device: p.device !== void 0 ? p.device : baseDnn.device
  };
  if (nextDnn.backend === "opencv") nextDnn.device = "cpu";
  const features = isObj(base.features) ? base.features : {};
  const enabled = p.dnn !== void 0 ? p.dnn === true : features.dnn === true;
  return {
    features: { dnn: enabled },
    vision: {
      python: p.python !== void 0 ? String(p.python) : String(vision.python || ""),
      venv: p.venv !== void 0 ? String(p.venv) : String(vision.venv || ""),
      model: p.model !== void 0 ? String(p.model) : String(vision.model || "yolov5n"),
      dnn: nextDnn
    }
  };
}
function dnnControlState(status, busy, connected) {
  const s = isObj(status) ? status : {};
  return {
    switchDisabled: !!s.envLocked || !!busy || !connected,
    fieldDisabled: !!busy
  };
}
function dnnStatusText(status) {
  if (!status) return "\u6B63\u5728\u8BFB\u53D6 DNN \u72B6\u6001\u2026";
  const s = isObj(status) ? status : {};
  const config = isObj(s.config) ? s.config : {};
  const activeRevision = config.activeRevision;
  const pendingRevision = config.pendingRevision;
  if (s.envLocked) return "features.dnn \u5DF2\u7531 DSH_BLENDER_DNN \u73AF\u5883\u53D8\u91CF\u9501\u5B9A\uFF1B\u914D\u7F6E\u5361\u4E0D\u80FD\u6539\u5199\u8BE5\u5F00\u5173\u3002";
  if (config.phase === "failed") {
    const err = isObj(config.lastSwitchError) ? config.lastSwitchError : {};
    let tail = "\u4E0A\u6B21\u5207\u6362\u5931\u8D25\uFF1A" + String(err.code || "dnn_config_switch_failed") + (err.message ? "\uFF08" + String(err.message) + "\uFF09" : "");
    if (pendingRevision !== null && pendingRevision !== void 0)
      tail += "\uFF1Bpending revision " + String(pendingRevision) + " \u4ECD\u4FDD\u7559\uFF0C\u53EF\u56DE\u6EDA\u4E0A\u4E00\u7248\u3002";
    return tail;
  }
  if (config.phase === "switching") {
    const waitingFor = isObj(config.waitingFor) ? config.waitingFor : {};
    const waiting = waitingFor.op ? "\uFF08" + String(waitingFor.op) + "\uFF09" : "";
    return "\u5207\u6362\u4E2D\uFF1Aactive revision " + String(activeRevision) + " \u2192 pending revision " + String(pendingRevision) + "\uFF0C\u7B49\u5F85\u5728\u9014\u8BF7\u6C42\u7ED3\u675F" + waiting + "\u2026";
  }
  if (config.phase === "pending")
    return "\u5F85\u5E94\u7528\uFF1Aactive revision " + String(activeRevision) + " \u2192 pending revision " + String(pendingRevision) + "\uFF1BGateway \u4E0B\u4E00\u6B21 /doctor \u6216 vision_* \u8BF7\u6C42\u65F6\u5207\u6362\u3002";
  if (activeRevision !== null && activeRevision !== void 0)
    return "\u5DF2\u751F\u6548\uFF1Arevision " + String(activeRevision) + (pendingRevision !== null && pendingRevision !== void 0 ? "\uFF08pending " + String(pendingRevision) + "\uFF09" : "") + "\u3002";
  return "\u5C1A\u672A\u4FDD\u5B58 DNN \u8FD0\u884C\u65F6\u914D\u7F6E\u3002";
}
function dnnDownloadPromptVisible(status) {
  const s = isObj(status) ? status : {};
  const features = isObj(s.features) ? s.features : {};
  if (features.dnn !== true) return false;
  const models = isObj(s.models) ? s.models : {};
  return Number(models.onnxCount) === 0;
}
function dnnProbeSummary(result) {
  const r = isObj(result) ? result : {};
  const summary = isObj(r.summary) ? r.summary : {};
  return {
    pass: Number(summary.pass) || 0,
    warn: Number(summary.warn) || 0,
    fail: Number(summary.fail) || 0,
    ok: r.ok === true
  };
}
function dnnProbeText(result) {
  if (!result) return "\u5C1A\u672A\u68C0\u6D4B";
  const r = isObj(result) ? result : {};
  if (r.error) return "\u68C0\u6D4B\u5931\u8D25\uFF1A" + String(r.error);
  const summary = dnnProbeSummary(result);
  if (summary.fail > 0)
    return "\u4E0D\u53EF\u7528\uFF1A" + summary.fail + " \u9879\u5931\u8D25" + (summary.warn > 0 ? "\uFF0C" + summary.warn + " \u9879\u8B66\u544A" : "");
  if (summary.warn > 0) return "\u53EF\u7528\uFF0C\u4F46\u6709 " + summary.warn + " \u9879\u8B66\u544A";
  return "\u53EF\u7528\uFF08\u5168\u90E8\u901A\u8FC7\uFF09";
}
function dnnProbeChecksText(result) {
  const r = isObj(result) ? result : {};
  const checks = Array.isArray(r.checks) ? r.checks : [];
  const lines = [];
  for (const raw of checks) {
    const check = isObj(raw) ? raw : {};
    const status = String(check.status || "");
    const label = status === "pass" ? "\u901A\u8FC7" : status === "warn" ? "\u8B66\u544A" : "\u5931\u8D25";
    lines.push(
      "[" + label + "] " + String(check.label || check.id || "") + "\uFF1A" + String(check.detail || "") + (check.fix ? "\uFF08\u4FEE\u590D\uFF1A" + String(check.fix) + "\uFF09" : "")
    );
  }
  return lines.join("\n");
}
function dnnCanRollback(status) {
  const s = isObj(status) ? status : {};
  const config = isObj(s.config) ? s.config : {};
  let revision = config.previousRevision;
  if (revision === null || revision === void 0) {
    const previous = isObj(config.previous) ? config.previous : null;
    revision = previous ? previous.revision : null;
  }
  return Number.isSafeInteger(Number(revision)) && Number(revision) > 0;
}
function dnnCanCancelPending(status) {
  const s = isObj(status) ? status : {};
  const config = isObj(s.config) ? s.config : {};
  return config.pendingRevision !== null && config.pendingRevision !== void 0;
}
function dnnFormatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(1) + " GiB";
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + " MiB";
  if (value >= 1024) return (value / 1024).toFixed(0) + " KiB";
  return value + " B";
}
function dnnDownloadSelectionText(selection) {
  const list = Array.isArray(selection) ? selection : [];
  if (list.length === 0) return "\u8BF7\u81F3\u5C11\u9009\u62E9\u4E00\u4E2A\u6A21\u578B";
  return "\u5DF2\u9009 " + list.length + " \u4E2A\u6A21\u578B\uFF1A" + list.join("\u3001");
}
function dnnErrorText(res) {
  const r = isObj(res) ? res : {};
  const error = isObj(r.error) ? r.error : {};
  let text2 = error.message ? String(error.message) : error.code ? String(error.code) : "DNN \u8BF7\u6C42\u5931\u8D25";
  const details = isObj(error.details) ? error.details : null;
  if (details) {
    if (details.savedForNextStart === true) text2 += "\uFF08\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u4E0B\u6B21\u542F\u52A8\u751F\u6548\uFF09";
    else if (details.applied === false && details.revision !== void 0)
      text2 += "\uFF08revision " + String(details.revision) + " \u5C1A\u672A\u751F\u6548\uFF09";
  }
  return text2;
}

// src/surfaces/web/data/mentions.ts
var REF_KINDS = { object: true, material: true, collection: true };
function splitRef(ref) {
  const value = text(ref);
  const index = value.indexOf(":");
  if (index > 0) {
    const kind = value.slice(0, index);
    if (REF_KINDS[kind] === true) return { kind, name: value.slice(index + 1) };
  }
  return { kind: "object", name: value };
}
async function sceneItemCandidates(req, transport) {
  try {
    const query = typeof asRecord(req).query === "string" ? String(asRecord(req).query) : "";
    const result = await transport.webRpc("scene-items", { q: query });
    if (!result.ok) return [];
    const body = asRecord(result.body);
    if (body.ok !== true) return [];
    const out = [];
    const groups = [
      ["objects", "\u5BF9\u8C61", "object", "file"],
      ["materials", "\u6750\u8D28", "material", "file"],
      ["collections", "\u96C6\u5408", "collection", "folder"]
    ];
    for (const [field, section, prefix, icon] of groups) {
      for (const item of asArray(body[field])) {
        const row = asRecord(item);
        if (!row.name) continue;
        const name = String(row.name);
        out.push({
          name,
          label: name,
          description: field === "objects" ? text(row.type) || "OBJECT" : section,
          icon,
          section,
          value: prefix + ":" + name
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}
function onPickItem(pick) {
  const candidate = asRecord(asRecord(pick).candidate);
  const ref = typeof candidate.value === "string" && candidate.value ? candidate.value : text(candidate.name);
  const parts = splitRef(ref);
  return {
    insert: {
      source: "blender",
      ref,
      label: parts.name,
      appearance: "file",
      clipboardText: "@" + parts.name
    }
  };
}
var blenderCodec = {
  clipboardText(ref) {
    return "@" + splitRef(ref).name;
  },
  serialize(ref) {
    const parts = splitRef(ref);
    return Promise.resolve(
      "<blender-" + parts.kind + ">" + parts.name + "</blender-" + parts.kind + ">"
    );
  }
};
function createMentions(transport) {
  return {
    splitRef,
    sceneItemCandidates: (req) => sceneItemCandidates(req, transport),
    onPickItem,
    blenderCodec
  };
}

// src/surfaces/core/selection.ts
var SELECTION_DRAFT_NAME_LIMIT = 24;
var SUB_DRAFT_INDEX_LIMIT = 12;
function subSelectionText(selection) {
  const sub = asRecord(selection).sub;
  if (!sub || typeof sub !== "object") return null;
  const s = asRecord(sub);
  const type = text(s.type);
  const objectName = text(s.object);
  const counts = asRecord(s.counts);
  const more = s.truncated === true;
  if (type === "MESH") {
    const vertices = Number(counts.vertices || 0);
    const edges = Number(counts.edges || 0);
    const faces = Number(counts.faces || 0);
    let message = "Blender \u7F16\u8F91\u6A21\u5F0F\uFF08\u7F51\u683C\uFF09\u300C" + objectName + "\u300D\uFF1A\u5DF2\u9009 " + vertices + " \u9876\u70B9 / " + edges + " \u8FB9 / " + faces + " \u9762\u3002";
    const indices = asRecord(s.indices);
    const labels = {
      vertices: "\u9876\u70B9\u7D22\u5F15",
      edges: "\u8FB9\u7D22\u5F15",
      faces: "\u9762\u7D22\u5F15"
    };
    const parts = [];
    for (const key of Object.keys(labels)) {
      const values = asArray(indices[key]).map(String);
      if (!values.length) continue;
      let shown = values.slice(0, SUB_DRAFT_INDEX_LIMIT).join(",");
      if (values.length > SUB_DRAFT_INDEX_LIMIT || more) shown += "\u2026";
      parts.push(labels[key] + "\uFF1A" + shown);
    }
    if (parts.length) message += parts.join("\uFF1B") + "\u3002";
    return message + '\u7528 bpy / BMesh \u7CBE\u786E\u4FEE\u6539\u8FD9\u4E9B\u5143\u7D20\uFF1B\u7528\u6237\u8BF4"\u8FD9\u4E9B\u70B9/\u7EBF/\u9762"\u65F6\u6307\u5B83\u4EEC\u3002';
  }
  if (type === "ARMATURE") {
    const bones = asArray(s.bones).map(String);
    const boneCount = Number(counts.bones || bones.length);
    let head = "Blender \u9AA8\u9ABC\uFF08\u9AA8\u67B6\uFF09\u300C" + objectName + "\u300D" + (text(s.mode) === "POSE" ? "\u59FF\u52BF\u6A21\u5F0F" : "\u7F16\u8F91\u6A21\u5F0F") + "\uFF1A\u5DF2\u9009 " + boneCount + " \u6839";
    if (bones.length) {
      head += "\uFF1A" + bones.slice(0, SUB_DRAFT_INDEX_LIMIT).join("\u3001");
      if (bones.length > SUB_DRAFT_INDEX_LIMIT || more) head += "\u2026";
    }
    return head + "\u3002\u7528 bpy.data.objects['" + objectName + `'].pose.bones[...] \u7CBE\u786E\u5B9A\u4F4D\uFF1B\u7528\u6237\u8BF4"\u8FD9\u4E9B\u9AA8\u9ABC"\u65F6\u6307\u5B83\u4EEC\u3002`;
  }
  if (type === "CURVE" || type === "LATTICE") {
    const points = asArray(s.points);
    const count = Number(counts.points || points.length);
    const label = type === "CURVE" ? "\u66F2\u7EBF/\u66F2\u9762\u63A7\u5236\u70B9" : "\u6676\u683C\u63A7\u5236\u70B9";
    let message = "Blender " + label + "\u300C" + objectName + "\u300D\uFF1A" + text(s.mode) + "\uFF0C\u5DF2\u9009 " + count + " \u4E2A";
    if (points.length) {
      const sample = points.slice(0, SUB_DRAFT_INDEX_LIMIT).map(
        (point) => Array.isArray(point) ? String(point[0]) + ":" + String(point[1]) : String(point)
      );
      message += "\uFF1A" + sample.join("\u3001");
      if (points.length > SUB_DRAFT_INDEX_LIMIT || more) message += "\u2026";
    }
    return message + '\u3002\u5143\u7D20\u7528 (spline_index, point_index) \u5B9A\u4F4D\uFF1B\u7528\u6237\u8BF4"\u8FD9\u4E9B\u70B9"\u65F6\u6307\u5B83\u4EEC\u3002';
  }
  if (type === "OTHER") {
    return "Blender " + (text(s.mode) || "\u7F16\u8F91\u6A21\u5F0F") + "\uFF08\u5BF9\u8C61\u300C" + objectName + "\u300D\uFF09\uFF1A" + (text(s.note) || "\u5B50\u5143\u7D20\u6682\u672A\u5C55\u5F00\uFF0C\u8BF7\u7528 Python \u8BFB\u5F53\u524D\u9009\u62E9\u96C6") + "\u3002";
  }
  return null;
}
function selectionMessageText(payload) {
  const selection = asRecord(asRecord(payload).selection);
  if (!selection || Object.keys(selection).length === 0) return null;
  const kind = selection.kind === "collection" ? "collection" : "objects";
  const names = asArray(selection.names).filter((name) => typeof name === "string" && name.length > 0).map(String);
  const count = typeof selection.count === "number" ? selection.count : names.length;
  if (kind === "collection") {
    const collection = typeof selection.collection === "string" && selection.collection.length > 0 ? selection.collection : null;
    if (!collection) return null;
    const shown2 = names.slice(0, SELECTION_DRAFT_NAME_LIMIT);
    let head = "Blender \u96C6\u5408\uFF1A" + collection + "\uFF08" + count + " \u4EF6";
    if (shown2.length) {
      head += "\uFF0C\u524D " + shown2.length + " \u4EF6\uFF1A" + shown2.join("\u3001");
      if (selection.truncated || count > shown2.length || names.length > shown2.length) head += "\u2026";
    }
    head += "\uFF09\u3002\u96C6\u5408\u6210\u5458\u7528 bpy.data.collections['" + collection + `'].objects \u53D6\uFF1B\u7528\u6237\u8BF4"\u8FD9\u4E2A\u96C6\u5408/\u8FD9\u6279"\u65F6\u6307\u5B83\u3002`;
    return head;
  }
  const subText = subSelectionText(selection);
  if (subText) return subText;
  if (!names.length) return null;
  const shown = names.slice(0, SELECTION_DRAFT_NAME_LIMIT);
  let message = "Blender \u9009\u4E2D\uFF1A" + shown.join("\u3001");
  if (selection.truncated || count > shown.length || names.length > shown.length) {
    message += "\uFF08\u5171 " + count + " \u4EF6\uFF0C\u53EA\u5217\u524D " + shown.length + " \u4EF6\uFF09";
  }
  message += "\u3002";
  if (selection.active) message += "\u6D3B\u52A8\u5BF9\u8C61\uFF1A" + selection.active + "\u3002";
  if (selection.mode) message += "\u6A21\u5F0F\uFF1A" + selection.mode + "\u3002";
  if (Array.isArray(selection.collections) && selection.collections.length && count > 1) {
    const summary = asArray(selection.collections).slice(0, 4).map((item) => {
      const row = asRecord(item);
      return String(row.name) + "(" + Number(row.count || 0) + ")";
    });
    message += "\u6D89\u53CA\u96C6\u5408\uFF1A" + summary.join("\u3001") + "\u3002";
  }
  return message + '\u7528\u6237\u8BF4"\u8FD9\u4E2A/\u8FD9\u4E9B"\u65F6\u6307\u5B83\u4EEC\uFF1B\u5BF9\u8C61\u540D\u5728 bpy.data.objects \u91CC\u53EF\u76F4\u63A5\u7528\u3002';
}

// src/surfaces/web/data/transport.ts
function stripTrailingSlashes(value) {
  let out = text(value);
  while (out.length > 0 && out.charAt(out.length - 1) === "/") out = out.slice(0, -1);
  return out;
}
function errText(value) {
  if (value === null || value === void 0) return "\u672A\u77E5\u9519\u8BEF";
  if (typeof value === "string") return value;
  const record = asRecord(value);
  if (record.message) return String(record.message);
  return String(value);
}
function serviceOf(ctx, name) {
  try {
    if (ctx && typeof ctx.get === "function") return ctx.get(name);
    if (ctx) return ctx[name];
  } catch {
  }
  return void 0;
}
function notifyError(deps, message) {
  try {
    const fallback = asRecord(deps).fallbackInput;
    const input = asRecord(fallback);
    if (typeof input.notify === "function")
      input.notify("error", message);
  } catch {
  }
}
function readDraftInfo(sessionInput) {
  try {
    const state = asRecord(sessionInput).state;
    const store = asRecord(state);
    if (typeof store.getSnapshot === "function") {
      const snapshot = asRecord(store.getSnapshot());
      if (typeof snapshot.draft === "string") return { readable: true, draft: snapshot.draft };
    }
  } catch {
  }
  return { readable: false, draft: "" };
}
function createTransport() {
  let presenceRpc = null;
  async function webRpc(op, payload = {}) {
    if (!presenceRpc) {
      return {
        ok: false,
        status: 0,
        body: null,
        error: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528",
        errorCode: "rpc_unavailable",
        details: {}
      };
    }
    try {
      const response = asRecord(await presenceRpc("/dsh-blender", "web", { ...payload, op }));
      if (response.ok === true) {
        return {
          ok: true,
          status: 200,
          body: response.value === void 0 ? null : response.value,
          error: null
        };
      }
      const error = asRecord(response.error);
      const code = text(error.code) || "rpc_failed";
      const details = isRecord(error.details) ? { ...error.details } : {};
      return {
        ok: false,
        status: 0,
        body: null,
        error: text(error.message) || text(response.error) || "RPC \u8C03\u7528\u5931\u8D25",
        errorCode: code,
        details
      };
    } catch (error) {
      return { ok: false, status: 0, body: null, error: errText(error) };
    }
  }
  return {
    getPresenceRpc: () => presenceRpc,
    setPresenceRpc: (rpc) => {
      presenceRpc = rpc;
    },
    webRpc,
    errText,
    serviceOf,
    notifyError,
    readDraftInfo
  };
}

// src/surfaces/web/data/selection.ts
async function applySelectionToDraft(deps, payload) {
  const message = selectionMessageText(payload);
  if (!message) return { ok: false, reason: "\u6CA1\u6709\u5BF9\u8C61\u540D\u53EF\u63D2\u5165\uFF08\u7A7A\u9009\u4E2D\uFF09" };
  const sessionId = deps.sessionId;
  const actions = deps.inputActions || null;
  const fallback = deps.fallbackInput || null;
  if (!sessionId) return { ok: false, reason: "\u672A\u53D6\u5F97 sessionId \u2014\u2014 \u4E0D\u80FD\u5199\u5165\u8349\u7A3F", text: message };
  if (!actions && !fallback)
    return { ok: false, reason: "\u672A\u53D6\u5F97 inputActions \u2014\u2014 \u65E0\u6CD5\u5199\u5165\u8349\u7A3F", text: message };
  if (actions) {
    let wrote = false;
    for (let attempt = 0; attempt < 2 && !wrote; attempt++) {
      try {
        wrote = actions.insertText(message, actions.captureInsertion()) === true;
      } catch {
        wrote = false;
      }
    }
    if (!wrote) return { ok: false, reason: "\u6587\u672C\u63D2\u5165\u88AB\u62D2\uFF08\u8349\u7A3F\u6B63\u5728\u53D8\u6216\u5DF2\u9501\u5B9A\uFF09", text: message };
    return { ok: true, how: "actions", text: message };
  }
  const info = readDraftInfo(fallback);
  if (!info.readable) return { ok: false, reason: "\u5907\u7528\u901A\u9053\u8BFB\u4E0D\u5230\u5F53\u524D\u8349\u7A3F", text: message };
  if (info.draft.length > 0)
    return { ok: false, reason: "\u8349\u7A3F\u5DF2\u6709\u5185\u5BB9\uFF0C\u5907\u7528\u901A\u9053\u4E0D\u8986\u76D6", text: message };
  try {
    if (typeof fallback?.setDraft !== "function") throw new Error("setDraft unavailable");
    fallback.setDraft(message);
  } catch (error) {
    return { ok: false, reason: "\u6587\u672C\u5199\u5165\u5931\u8D25\uFF1A" + errText(error), text: message };
  }
  return { ok: true, how: "fallback", text: message };
}
function createSelection() {
  return { subSelectionText, selectionMessageText, applySelectionToDraft };
}

// src/surfaces/web/data/session.ts
function sessionFallback(transport, ctx, sessionId) {
  const out = {
    blenderSessionId: sessionId,
    blenderInput: null
  };
  try {
    const sessions = transport.serviceOf(ctx, "sessions");
    const scope = asRecord(sessions).scope;
    const actx = typeof scope === "function" ? asRecord(scope.call(sessions, sessionId)) : null;
    const get = actx?.get;
    if (actx && typeof get === "function") {
      const conversation = asRecord(get.call(actx, "conversation"));
      const input = asRecord(conversation.input);
      if (input && typeof input.for === "function")
        out.blenderInput = input.for(actx);
    }
  } catch {
    out.blenderInput = null;
  }
  return out;
}
function createSessionFallback(transport) {
  return { sessionFallback: (ctx, sessionId) => sessionFallback(transport, ctx, sessionId) };
}

// src/surfaces/web/data/constants.ts
var SELECTION_POLL_MS = 100;
var PRESENCE_POLL_MS = 2e3;
var VIRTUAL_GUI_COLOR = "#A855F7";
var PRESENCE_PANEL_ID = "blender-presence";
var PRESENCE_TAB_KIND = "blender-presence";
var PLUGIN_CONFIG_ID = "blender";
var PLUGIN_ROW_CONFIG_KEY = "dsh-blender-plugin#dsh-blender-plugin";

// src/surfaces/web/data.ts
function createData() {
  const transport = createTransport();
  return {
    ...transport,
    ...createSelection(),
    ...createMentions(transport),
    ...createSessionFallback(transport)
  };
}

// src/surfaces/web/presence-bridge.ts
function createSelectionBridge(deps) {
  const { React: React3, data } = deps;
  function BlenderSelectionBridge(props) {
    const p = props || {};
    const sessionId = p.sessionId !== void 0 && p.sessionId !== null ? p.sessionId : p.blenderSessionId;
    const inputActions = p.inputActions || null;
    const fallbackInput = p.blenderInput || null;
    const lastSeqRef = React3.useRef(0);
    const busyRef = React3.useRef(false);
    const failCountRef = React3.useRef(0);
    const sessionRef = React3.useRef(sessionId);
    const actionsRef = React3.useRef(inputActions);
    const fallbackRef = React3.useRef(fallbackInput);
    sessionRef.current = sessionId;
    actionsRef.current = inputActions;
    fallbackRef.current = fallbackInput;
    React3.useEffect(() => {
      let alive = true;
      let timer = 0;
      function schedule() {
        if (!alive) return;
        timer = window.setTimeout(tick, SELECTION_POLL_MS);
      }
      async function tick() {
        try {
          if (busyRef.current || !sessionRef.current) {
            schedule();
            return;
          }
          const res = await data.webRpc("selection-latest");
          const body = asRecord(res && res.body);
          if (alive && body.ok === true && body.unconsumed === true && body.selection) {
            const seq = Number(body.seq) || 0;
            if (seq > lastSeqRef.current) {
              lastSeqRef.current = seq;
              busyRef.current = true;
              let out = {
                ok: false,
                reason: "bridge_error"
              };
              try {
                out = await data.applySelectionToDraft(
                  {
                    sessionId: String(sessionRef.current || ""),
                    inputActions: actionsRef.current,
                    fallbackInput: fallbackRef.current
                  },
                  { selection: body.selection }
                );
              } catch (e) {
                out = { ok: false, reason: "bridge_exception:" + data.errText(e) };
              }
              if (out.ok === true) {
                failCountRef.current = 0;
                try {
                  await data.webRpc("selection-consume", {
                    seq,
                    ok: true,
                    how: out.how || "actions"
                  });
                } catch {
                }
                busyRef.current = false;
              } else {
                failCountRef.current += 1;
                if (failCountRef.current === 1) {
                  data.notifyError(
                    { fallbackInput: fallbackRef.current },
                    "Blender \u9009\u4E2D\u672A\u5199\u5165\u8349\u7A3F\uFF1A" + String(out.reason || "unknown")
                  );
                }
                if (failCountRef.current >= 3) {
                  try {
                    await data.webRpc("selection-consume", {
                      seq,
                      ok: false,
                      reason: String(out.reason || "unknown")
                    });
                  } catch {
                  }
                  failCountRef.current = 0;
                } else {
                  lastSeqRef.current = seq - 1;
                }
                busyRef.current = false;
              }
            }
          }
        } catch {
        }
        schedule();
      }
      void tick();
      return () => {
        alive = false;
        if (timer) window.clearTimeout(timer);
      };
    }, []);
    return null;
  }
  return BlenderSelectionBridge;
}

// src/surfaces/web/presence.ts
var React;
var api;
var rpcOf;
function formatPresenceTime(ms) {
  const value = Number(ms || 0);
  if (!value) return "\u2014";
  try {
    return new Date(value).toLocaleTimeString();
  } catch {
    return "\u2014";
  }
}
function presenceRowsFromState(body) {
  const presence = asRecord(asRecord(body).presence);
  const rows = [];
  for (const rawSession of asArray(presence.sessions)) {
    const session = asRecord(rawSession);
    if (!rawSession || typeof rawSession !== "object") continue;
    for (const rawAgent of asArray(session.agents)) {
      const agent = asRecord(rawAgent);
      if (!rawAgent || typeof rawAgent !== "object") continue;
      const view = asRecord(agent.view);
      rows.push({
        sessionId: text(session.id),
        sessionKind: text(session.kind),
        isVirtualGui: text(session.kind) === "virtual-gui",
        instanceId: text(session.instanceId),
        shortId: text(agent.shortId),
        id: text(agent.id),
        displayName: text(agent.displayName) || "agent",
        color: text(agent.color) || "#4C8DFF",
        activity: text(agent.lastActivity || agent.activity),
        lastActivityAt: Number(agent.lastActivityAt || agent.lastSeen || 0),
        viewpoint: view && typeof agent.view === "object" ? text(view.viewpoint) : "",
        observation: agent.view ? "current" : "none"
      });
    }
  }
  return rows;
}
function virtualGuiCounts(body) {
  const vg = asRecord(asRecord(body).virtualGui);
  const userGui = Number(vg.userGui || 0);
  const virtualGui = Number(vg.virtualGui || 0);
  let total = Number(vg.total || vg.guiConnections || 0);
  if (!total) total = userGui + virtualGui;
  let resolvedUserGui = userGui;
  if (total && !userGui && !virtualGui) resolvedUserGui = total;
  return {
    total,
    userGui: resolvedUserGui,
    virtualGui,
    enabled: vg.enabled !== false,
    ready: vg.ready === true,
    missing: Array.isArray(vg.missingRequired) ? vg.missingRequired : Array.isArray(vg.missing) ? vg.missing : [],
    reason: vg.reason ? String(vg.reason) : ""
  };
}
function planMissing(plan) {
  return !!plan && asRecord(plan).ok !== true;
}
function requiredPlanIds(capability) {
  const ids = [];
  for (const raw of asArray(asRecord(capability).prerequisites)) {
    const row = asRecord(raw);
    if (row && row.optional !== true && row.id) ids.push(String(row.id));
  }
  return ids;
}
function missingVirtualGuiPlans(capability, plans) {
  const missing = [];
  const reported = asArray(asRecord(capability).missing).map(String);
  const required = requiredPlanIds(capability);
  for (const plan of asArray(plans)) {
    if (!planMissing(plan)) continue;
    const id = text(asRecord(plan).id);
    if (required.length) {
      if (required.indexOf(id) >= 0) missing.push(plan);
      continue;
    }
    if (reported.length && reported.indexOf(id) >= 0) missing.push(plan);
  }
  return missing;
}
function virtualGuiCapabilityText(capability) {
  if (!capability) return "";
  const c = asRecord(capability);
  if (!c.enabled)
    return "\u540E\u7AEF\u80FD\u529B\u95E8\u672A\u5F00\u542F\uFF08features.virtualGui=" + (text(c.feature) || "off") + "\uFF09";
  if (c.provider_implemented === false) return "\u5F53\u524D\u5E73\u53F0\u8FD8\u6CA1\u6709 virtual-gui provider";
  if (c.ready) return "\u4F9D\u8D56\u5DF2\u5C31\u7EEA";
  return text(c.reason) || "\u4F9D\u8D56\u5C1A\u672A\u5C31\u7EEA";
}
function PresenceDot(props) {
  return React.createElement("span", {
    style: {
      display: "inline-block",
      width: 8,
      height: 8,
      marginRight: 8,
      borderRadius: 999,
      background: props.color || "#4C8DFF",
      flex: "0 0 auto"
    }
  });
}
function PresencePanelIcon(props) {
  const size = props && props.size ? props.size : 18;
  return React.createElement(
    "svg",
    { width: size, height: size, viewBox: "0 0 24 24", fill: "none", "aria-hidden": "true" },
    React.createElement("path", {
      d: "M 4 8.5h3l1.4-2h7.2l1.4 2h3v9H4z",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinejoin: "round"
    }),
    React.createElement("circle", {
      cx: 12,
      cy: 13,
      r: 3,
      stroke: "currentColor",
      strokeWidth: 1.8
    })
  );
}
function PresenceHeader(props) {
  const { rows, virtualGui } = props;
  return React.createElement(
    "div",
    { style: { display: "flex", alignItems: "baseline", gap: 10, marginBottom: 12 } },
    React.createElement(
      "h2",
      { style: { margin: 0, fontSize: 15, fontWeight: 600 } },
      "Blender Presence"
    ),
    React.createElement(
      "span",
      { style: { color: "var(--dsh-text-secondary, #888)", fontSize: 12 } },
      rows.length + " \u4E2A agent \xB7 " + virtualGui.total + " \u4E2A GUI Blender" + (virtualGui.total ? "\uFF08user-gui " + virtualGui.userGui + " \xB7 virtual-gui " + virtualGui.virtualGui + "\uFF09" : "")
    )
  );
}
function PermissionBox(props) {
  const { permission, available, onToggle } = props;
  return React.createElement(
    "div",
    {
      style: {
        padding: "10px 0 12px",
        marginBottom: 6,
        borderBottom: "1px solid var(--dsh-border, rgba(127,127,127,.18))"
      }
    },
    React.createElement(
      "label",
      { style: { display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" } },
      React.createElement("input", {
        type: "checkbox",
        checked: permission.allowed,
        disabled: !available || permission.saving,
        onChange: (e) => onToggle(!!asRecord(asRecord(e).target).checked)
      }),
      React.createElement("span", null, "\u5141\u8BB8 agent \u542F\u52A8 virtual-gui\uFF08\u672C\u673A\u865A\u62DF Blender \u7A97\u53E3\uFF09")
    ),
    React.createElement(
      "div",
      {
        style: {
          marginTop: 4,
          marginLeft: 24,
          fontSize: 11,
          color: permission.error ? "#d33" : "var(--dsh-text-secondary, #888)"
        }
      },
      permission.error ? permission.error : permission.saving ? "\u6B63\u5728\u66F4\u65B0\u2026" : available ? "\u9ED8\u8BA4\u7531\u63D2\u4EF6\u914D\u7F6E allowVirtualGui \u51B3\u5B9A\uFF1B\u6B64\u5F00\u5173\u53EA\u5F71\u54CD\u5F53\u524D DSH \u8FDB\u7A0B\u3002" : "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u5F00\u5173\u7981\u7528\uFF1B\u9ED8\u8BA4\u4E0D\u5141\u8BB8\u3002"
    )
  );
}
function AgentRows(props) {
  return React.createElement(
    "div",
    null,
    props.rows.map(
      (row, index) => React.createElement(
        "div",
        {
          key: row.id || row.sessionId + ":" + index,
          style: {
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "10px 0",
            borderBottom: "1px solid var(--dsh-border, rgba(127,127,127,.18))"
          }
        },
        React.createElement(PresenceDot, {
          color: row.isVirtualGui ? VIRTUAL_GUI_COLOR : row.color
        }),
        React.createElement(
          "div",
          { style: { minWidth: 0, flex: "1 1 auto" } },
          React.createElement(
            "div",
            { style: { fontSize: 13, fontWeight: 500 } },
            (row.shortId ? row.shortId + " \xB7 " : "") + row.displayName
          ),
          React.createElement(
            "div",
            { style: { fontSize: 11, color: "var(--dsh-text-secondary, #888)", marginTop: 2 } },
            (row.viewpoint ? row.viewpoint + " \xB7 " : "") + (row.observation === "current" ? "observation current \xB7 " : "no observation \xB7 ") + row.activity + " \xB7 " + formatPresenceTime(row.lastActivityAt)
          )
        ),
        React.createElement(
          "div",
          { style: { fontSize: 11, color: "var(--dsh-text-secondary, #888)" }, title: row.id },
          row.isVirtualGui ? React.createElement(
            "span",
            {
              style: {
                display: "inline-block",
                padding: "1px 6px",
                marginBottom: 2,
                borderRadius: 999,
                color: "#fff",
                background: VIRTUAL_GUI_COLOR,
                fontSize: 10
              }
            },
            "virtual-gui"
          ) : null,
          React.createElement(
            "div",
            null,
            row.sessionKind + (row.instanceId ? " \xB7 " + row.instanceId.slice(0, 8) : "")
          )
        )
      )
    )
  );
}
function readPermission(alive, setPermission) {
  const rpc = rpcOf();
  if (!rpc) {
    setPermission({
      loaded: true,
      allowed: false,
      source: "config",
      saving: false,
      error: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528"
    });
    return;
  }
  rpc("/dsh-blender", "permission", { op: "status" }).then((res) => {
    if (!alive()) return;
    const r = asRecord(res);
    const value = asRecord(r.value);
    if (r.ok && r.value) {
      setPermission({
        loaded: true,
        allowed: value.allowed === true,
        source: String(value.source || "config"),
        saving: false,
        error: null
      });
      return;
    }
    const error = asRecord(r.error);
    setPermission({
      loaded: true,
      allowed: false,
      source: "config",
      saving: false,
      error: String(error.message || "\u65E0\u6CD5\u8BFB\u53D6 virtual-gui \u6388\u6743\u72B6\u6001")
    });
  }).catch((error) => {
    if (alive())
      setPermission({
        loaded: true,
        allowed: false,
        source: "config",
        saving: false,
        error: api.errText(error)
      });
  });
}
function usePresenceState() {
  const [view, setView] = React.useState({
    loading: true,
    error: null,
    sessions: [],
    virtualGui: virtualGuiCounts(null)
  });
  React.useEffect(() => {
    let alive = true;
    function load() {
      api.webRpc("host-state").then((r) => {
        if (!alive) return;
        const body = asRecord(r.body);
        if (!r.ok || !r.body) {
          setView({
            loading: false,
            error: r.error || "Gateway \u4E0D\u53EF\u8FBE",
            sessions: [],
            virtualGui: virtualGuiCounts(null)
          });
          return;
        }
        const presence = asRecord(body.presence);
        setView({
          loading: false,
          error: null,
          sessions: Array.isArray(presence.sessions) ? presence.sessions : [],
          virtualGui: virtualGuiCounts(body)
        });
      });
    }
    load();
    const timer = window.setInterval(load, PRESENCE_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  return [view, setView];
}
function BlenderPresencePanel() {
  const [view] = usePresenceState();
  const [permission, setPermission] = React.useState({
    loaded: false,
    allowed: false,
    source: "config",
    saving: false,
    error: null
  });
  React.useEffect(() => {
    let alive = true;
    readPermission(
      () => alive,
      (next) => setPermission((prev) => prev.saving ? prev : next)
    );
    return () => {
      alive = false;
    };
  }, []);
  const rpc = rpcOf();
  function toggle(next) {
    const call = rpcOf();
    if (!call || permission.saving) return;
    setPermission({ ...permission, saving: true, error: null });
    call("/dsh-blender", "permission", { op: "set", allow: next }).then((res) => {
      const r = asRecord(res);
      const value = asRecord(r.value);
      if (r.ok && r.value) {
        setPermission({
          loaded: true,
          allowed: value.allowed === true,
          source: String(value.source || "runtime"),
          saving: false,
          error: null
        });
        return;
      }
      const error = asRecord(r.error);
      setPermission({
        ...permission,
        saving: false,
        error: String(error.message || "\u65E0\u6CD5\u66F4\u65B0 virtual-gui \u6388\u6743")
      });
    }).catch((error) => {
      setPermission({ ...permission, saving: false, error: api.errText(error) });
    });
  }
  const rows = presenceRowsFromState({ presence: { sessions: view.sessions } });
  const children = [
    React.createElement(PresenceHeader, { key: "header", rows, virtualGui: view.virtualGui }),
    React.createElement(PermissionBox, {
      key: "permission",
      permission,
      available: !!rpc,
      onToggle: toggle
    })
  ];
  if (permission.allowed && view.virtualGui.missing.length) {
    children.push(
      React.createElement(
        "div",
        {
          key: "missing-deps",
          style: {
            color: "#9a6700",
            background: "rgba(210,153,34,.12)",
            border: "1px solid rgba(210,153,34,.35)",
            borderRadius: 6,
            padding: "8px 10px",
            fontSize: 12,
            marginBottom: 12
          }
        },
        "virtual-gui \u7F3A\u5C11\u4F9D\u8D56\uFF1A" + view.virtualGui.missing.map(String).join("\u3001") + "\u3002\u5230 DSH \u8BBE\u7F6E \u2192 Blender\uFF08\u6216 DSH Plugins \u2192 \u5DF2\u5B89\u88C5 \u2192 dsh-blender-plugin \u2192 \u914D\u7F6E\uFF09\u5B89\u88C5\uFF0C\u6216\u5173\u95ED virtual-gui\u3002"
      )
    );
  }
  if (view.error) {
    children.push(
      React.createElement(
        "div",
        { key: "error", style: { color: "#d33", fontSize: 13, marginBottom: 12 } },
        "\u65E0\u6CD5\u8BFB\u53D6 Gateway\uFF1A" + view.error
      )
    );
  }
  if (!rows.length && !view.loading) {
    children.push(
      React.createElement(
        "div",
        { key: "empty", style: { color: "var(--dsh-text-secondary, #888)", fontSize: 13 } },
        "\u6682\u65E0 agent \u89C2\u5BDF\u8BB0\u5F55\u3002\u8FD0\u884C blender_see \u540E\uFF0C\u8FD9\u91CC\u4F1A\u663E\u793A\u5B83\u7684\u4F4D\u7F6E\u548C\u6700\u8FD1\u6D3B\u52A8\u3002"
      )
    );
  }
  children.push(React.createElement(AgentRows, { key: "rows", rows }));
  return React.createElement(
    "div",
    { style: { padding: "14px 16px", width: "100%", boxSizing: "border-box", minWidth: 0 } },
    children
  );
}
function createPresence(deps) {
  React = deps.React;
  api = deps.data;
  rpcOf = deps.presenceRpc;
  return { PresenceDot, PresencePanelIcon, BlenderPresencePanel };
}

// src/surfaces/web/settings/shell.ts
var react;
function bindShell(React3) {
  react = React3;
}
function ConfigButton(props) {
  return react.createElement(
    "button",
    {
      type: "button",
      disabled: !!props.disabled,
      onClick: props.onClick,
      style: {
        padding: "4px 10px",
        borderRadius: 6,
        border: "1px solid var(--dsh-border, rgba(127,127,127,.3))",
        background: props.primary ? "var(--dsh-accent, #4C8DFF)" : "transparent",
        color: props.primary ? "#fff" : "var(--dsh-text, inherit)",
        cursor: props.disabled ? "default" : "pointer",
        opacity: props.disabled ? 0.55 : 1,
        fontSize: 12
      }
    },
    props.children
  );
}
function ConfigNotice(props) {
  const warning = props.kind === "warning";
  return react.createElement(
    "div",
    {
      style: {
        padding: "8px 10px",
        margin: "8px 0",
        borderRadius: 6,
        fontSize: 12,
        lineHeight: 1.5,
        color: warning ? "#9a6700" : "var(--dsh-text-secondary, #888)",
        background: warning ? "rgba(210,153,34,.12)" : "rgba(127,127,127,.08)",
        border: warning ? "1px solid rgba(210,153,34,.35)" : "1px solid rgba(127,127,127,.18)"
      }
    },
    props.children
  );
}
function BlenderPluginConfigSummary() {
  return react.createElement(
    "div",
    { style: { fontSize: 12, color: "var(--dsh-text-secondary, #888)" } },
    "\u7BA1\u7406 virtual-gui \u7684\u8FD0\u884C\u4F9D\u8D56\u4E0E agent \u542F\u52A8\u8BB8\u53EF\uFF0C\u914D\u7F6E\u5B9E\u9A8C\u6027 DNN \u89C6\u89C9\u68C0\u6D4B\u3002"
  );
}
function ConfigModalShell(props) {
  return react.createElement(
    "div",
    {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 1e3,
        background: "rgba(0,0,0,.42)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16
      }
    },
    react.createElement(
      "div",
      {
        style: {
          width: "min(520px, 100%)",
          maxHeight: "80vh",
          overflow: "auto",
          padding: 18,
          borderRadius: 10,
          background: "var(--dsh-bg, #1f1f23)",
          color: "var(--dsh-text, inherit)",
          boxShadow: "0 12px 40px rgba(0,0,0,.35)",
          fontSize: 13
        }
      },
      props.children
    )
  );
}

// src/surfaces/web/settings/config.ts
var react2;
var api2;
function bindConfig(React3, data) {
  react2 = React3;
  api2 = data;
}
function rpcOf2() {
  return api2.getPresenceRpc();
}
function virtualGuiRpc(payload) {
  const rpc = rpcOf2();
  if (!rpc) {
    return Promise.resolve({
      ok: false,
      error: { code: "rpc_unavailable", message: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528" }
    });
  }
  return rpc("/dsh-blender", "virtual-gui", payload);
}
function permissionOf(value, fallback) {
  if (!value || typeof value !== "object") return fallback;
  const record = asRecord(value);
  return {
    allowed: record.allowed === true,
    source: text(record.source) || fallback.source,
    updatedAt: record.updatedAt === void 0 || record.updatedAt === null ? null : String(record.updatedAt)
  };
}
function installOf(value) {
  if (!value || typeof value !== "object") return null;
  const record = asRecord(value);
  return {
    state: record.state === void 0 || record.state === null ? void 0 : String(record.state),
    label: text(record.label) || void 0,
    planId: text(record.planId) || void 0,
    detail: text(record.detail) || void 0,
    lines: Array.isArray(record.lines) ? record.lines : void 0
  };
}
function applyVirtualGuiStatus(setView, value) {
  if (!value) return;
  const record = asRecord(value);
  setView((prev) => ({
    loading: false,
    error: null,
    permission: permissionOf(record.permission, prev.permission),
    capability: record.capability || null,
    plans: Array.isArray(record.plans) ? record.plans : [],
    install: installOf(record.install)
  }));
}
function showVirtualGuiError(setView, message) {
  setView((prev) => ({ ...prev, loading: false, error: String(message || "") }));
}
function useVirtualGuiConfigCore() {
  const viewState = react2.useState({
    loading: true,
    error: null,
    permission: { allowed: false, source: "config", updatedAt: null },
    capability: null,
    plans: [],
    install: null
  });
  const [view, setView] = viewState;
  const promptState = react2.useState(null);
  const [prompt, setPrompt] = promptState;
  const busyState = react2.useState(false);
  const [busy, setBusy] = busyState;
  const aliveRef = react2.useRef(true);
  const pendingEnableRef = react2.useRef(false);
  function writePermission(next) {
    const rpc = rpcOf2();
    if (!rpc) return Promise.reject(new Error("DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528"));
    return rpc("/dsh-blender", "permission", { op: "set", allow: next === true }).then((res) => {
      const record = asRecord(res);
      if (!res || !record.ok || !record.value) {
        throw new Error(text(asRecord(record.error).message) || "\u65E0\u6CD5\u66F4\u65B0 virtual-gui \u6743\u9650");
      }
      setView((prev) => ({ ...prev, permission: permissionOf(record.value, prev.permission) }));
      return record.value;
    });
  }
  function loadStatus() {
    setView((prev) => ({ ...prev, loading: true, error: null }));
    return virtualGuiRpc({ op: "status" }).then((res) => {
      if (!aliveRef.current) return;
      const record = asRecord(res);
      if (!res || !record.ok || !record.value) {
        showVirtualGuiError(
          setView,
          text(asRecord(record.error).message) || "\u65E0\u6CD5\u8BFB\u53D6 virtual-gui \u72B6\u6001"
        );
        return;
      }
      applyVirtualGuiStatus(setView, record.value);
    }).catch((error) => {
      if (aliveRef.current) showVirtualGuiError(setView, api2.errText(error));
    });
  }
  react2.useEffect(() => {
    aliveRef.current = true;
    void loadStatus();
    return () => {
      aliveRef.current = false;
    };
  }, []);
  return {
    view,
    setView,
    prompt,
    setPrompt,
    busy,
    setBusy,
    aliveRef,
    pendingEnableRef,
    writePermission,
    loadStatus
  };
}
function syncVirtualGuiPermission(core, value, enableAfter) {
  const record = asRecord(value);
  const capability = record.capability || null;
  const plans = Array.isArray(record.plans) ? record.plans : [];
  const missing = missingVirtualGuiPlans(capability, plans);
  if (!capability || asRecord(capability).ready !== true || missing.length) {
    if (missing.length) {
      core.setPrompt({
        mode: "missing",
        plans: missing,
        enableAfter: !!enableAfter,
        title: "\u4F9D\u8D56\u4ECD\u672A\u5C31\u7EEA"
      });
    } else {
      showVirtualGuiError(
        core.setView,
        "virtual-gui \u5C1A\u672A\u5C31\u7EEA\uFF1A" + virtualGuiCapabilityText(capability)
      );
    }
    core.setBusy(false);
    return false;
  }
  if (enableAfter) {
    core.pendingEnableRef.current = false;
    return core.writePermission(true).then(() => {
      core.setPrompt(null);
      core.setBusy(false);
      return true;
    }).catch((error) => {
      showVirtualGuiError(core.setView, api2.errText(error));
      core.setBusy(false);
      return false;
    });
  }
  core.setPrompt(null);
  core.setBusy(false);
  return true;
}
function finishVirtualGuiInstall(core, next) {
  if (!next || next.state === "installing") return;
  if (next.state === "failed") {
    let failedPlan = null;
    for (const plan of core.view.plans) {
      if (plan && asRecord(plan).id === next.planId) {
        failedPlan = plan;
        break;
      }
    }
    core.setBusy(false);
    core.setPrompt({
      mode: "failed",
      plans: failedPlan ? [failedPlan] : [],
      title: "\u5B89\u88C5\u5931\u8D25",
      detail: next.detail || "\u5B89\u88C5\u547D\u4EE4\u6CA1\u6709\u6210\u529F\u9000\u51FA",
      enableAfter: core.pendingEnableRef.current
    });
    return;
  }
  core.setBusy(true);
  virtualGuiRpc({ op: "status" }).then((res) => {
    if (!core.aliveRef.current) return;
    const record = asRecord(res);
    if (!res || !record.ok || !record.value) {
      showVirtualGuiError(
        core.setView,
        text(asRecord(record.error).message) || "\u5B89\u88C5\u540E\u65E0\u6CD5\u91CD\u65B0\u68C0\u6D4B\u4F9D\u8D56"
      );
      core.setBusy(false);
      return;
    }
    applyVirtualGuiStatus(core.setView, record.value);
    return syncVirtualGuiPermission(core, record.value, core.pendingEnableRef.current);
  }).catch((error) => {
    if (core.aliveRef.current) showVirtualGuiError(core.setView, api2.errText(error));
    core.setBusy(false);
  });
}
function requestVirtualGuiInstall(core, plan, enableAfter) {
  if (!plan || !rpcOf2() || core.busy) return;
  const planRecord = asRecord(plan);
  core.pendingEnableRef.current = enableAfter === true;
  core.setBusy(true);
  core.setPrompt(null);
  virtualGuiRpc({ op: "install", planId: planRecord.id }).then((res) => {
    if (!core.aliveRef.current) return;
    const record = asRecord(res);
    if (!res || !record.ok) {
      const error = asRecord(record.error);
      if (error.code === "manual_install_required") {
        const details = asRecord(error.details);
        core.setPrompt({
          mode: "manual",
          plans: [plan],
          title: "\u9700\u8981\u624B\u52A8\u5B89\u88C5",
          detail: text(error.message),
          command: text(details.command || planRecord.command || ""),
          steps: details.steps || planRecord.steps || [],
          enableAfter: enableAfter === true
        });
      } else {
        showVirtualGuiError(core.setView, text(error.message) || "\u65E0\u6CD5\u542F\u52A8\u5B89\u88C5");
      }
      core.setBusy(false);
      return;
    }
    const install = installOf(asRecord(record.value).install);
    core.setView((prev) => ({ ...prev, install }));
    core.setBusy(false);
  }).catch((error) => {
    if (core.aliveRef.current) showVirtualGuiError(core.setView, api2.errText(error));
    core.setBusy(false);
  });
}
function applyPermissionProbe(core, value) {
  applyVirtualGuiStatus(core.setView, value);
  const record = asRecord(value);
  const capability = record.capability || null;
  const plans = Array.isArray(record.plans) ? record.plans : [];
  const missing = missingVirtualGuiPlans(capability, plans);
  if (missing.length) {
    core.pendingEnableRef.current = true;
    core.setPrompt({
      mode: "missing",
      plans: missing,
      enableAfter: true,
      title: "\u7F3A\u5C11 virtual-gui \u4F9D\u8D56"
    });
    core.setBusy(false);
    return;
  }
  if (!capability || asRecord(capability).ready !== true) {
    showVirtualGuiError(
      core.setView,
      "virtual-gui \u5C1A\u672A\u5C31\u7EEA\uFF1A" + virtualGuiCapabilityText(capability)
    );
    core.setBusy(false);
    return;
  }
  core.pendingEnableRef.current = false;
  core.writePermission(true).then(() => {
    core.setBusy(false);
  }).catch((error) => {
    showVirtualGuiError(core.setView, api2.errText(error));
    core.setBusy(false);
  });
}
function toggleVirtualGuiPermission(core, next) {
  if (!rpcOf2() || core.busy) return;
  if (!next) {
    core.setBusy(true);
    core.writePermission(false).then(() => {
      core.setPrompt(null);
      core.setBusy(false);
    }).catch((error) => {
      showVirtualGuiError(core.setView, api2.errText(error));
      core.setBusy(false);
    });
    return;
  }
  core.setBusy(true);
  virtualGuiRpc({ op: "status" }).then((res) => {
    if (!core.aliveRef.current) return;
    const record = asRecord(res);
    if (!res || !record.ok || !record.value) {
      showVirtualGuiError(core.setView, text(asRecord(record.error).message) || "\u65E0\u6CD5\u68C0\u6D4B\u4F9D\u8D56");
      core.setBusy(false);
      return;
    }
    applyPermissionProbe(core, record.value);
  }).catch((error) => {
    if (core.aliveRef.current) showVirtualGuiError(core.setView, api2.errText(error));
    core.setBusy(false);
  });
}
function recheckVirtualGuiAfterManual(core) {
  core.setBusy(true);
  virtualGuiRpc({ op: "status" }).then((res) => {
    if (!core.aliveRef.current) return;
    const record = asRecord(res);
    if (!res || !record.ok || !record.value) {
      showVirtualGuiError(
        core.setView,
        text(asRecord(record.error).message) || "\u65E0\u6CD5\u91CD\u65B0\u68C0\u6D4B\u4F9D\u8D56"
      );
      core.setBusy(false);
      return;
    }
    applyVirtualGuiStatus(core.setView, record.value);
    return syncVirtualGuiPermission(core, record.value, core.pendingEnableRef.current);
  }).catch((error) => {
    if (core.aliveRef.current) showVirtualGuiError(core.setView, api2.errText(error));
    core.setBusy(false);
  });
}
function useVirtualGuiInstallPolling(core, installState) {
  react2.useEffect(() => {
    if (installState !== "installing") return;
    let alive = true;
    const timer = window.setInterval(() => {
      virtualGuiRpc({ op: "install-status" }).then((res) => {
        const record = asRecord(res);
        if (!alive || !res || !record.ok || !record.value || !record.install) return;
        const next = installOf(record.install);
        if (!next) return;
        core.setView((prev) => ({ ...prev, install: next }));
        if (next.state === "done" || next.state === "failed") {
          window.clearInterval(timer);
          finishVirtualGuiInstall(core, next);
        }
      }).catch(() => {
      });
    }, 1e3);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [installState]);
}

// src/surfaces/web/settings/dnn-core.ts
var react3;
var api3;
function bindDnnCore(React3, data) {
  react3 = React3;
  api3 = data;
}
function dnnRpc(payload) {
  const rpc = api3.getPresenceRpc();
  if (!rpc) {
    return Promise.resolve({
      ok: false,
      error: { code: "rpc_unavailable", message: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528" }
    });
  }
  return rpc("/dsh-blender", "dnn", payload);
}
function useDnnConfigCore() {
  const state = react3.useState({
    loading: true,
    error: null,
    status: null,
    busy: false
  });
  const [view, setView] = state;
  const aliveRef = react3.useRef(true);
  function loadStatus(showLoading) {
    if (showLoading) {
      setView((prev) => ({ ...prev, loading: true, error: null }));
    }
    return dnnRpc(dnnRpcPayload("status")).then((res) => {
      if (!aliveRef.current) return;
      const record = asRecord(res);
      if (!res || !record.ok || !record.value) {
        setView((prev) => ({ ...prev, loading: false, error: dnnErrorText(res) }));
        return;
      }
      setView((prev) => ({ ...prev, loading: false, error: null, status: record.value }));
    }).catch((error) => {
      if (!aliveRef.current) return;
      setView((prev) => ({ ...prev, loading: false, error: api3.errText(error) }));
    });
  }
  react3.useEffect(() => {
    aliveRef.current = true;
    void loadStatus(true);
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const phaseConfig = asRecord(asRecord(view.status).config);
  const phase = phaseConfig.phase ? String(phaseConfig.phase) : "";
  react3.useEffect(() => {
    if (phase !== "pending" && phase !== "switching") return;
    const timer = window.setInterval(() => {
      void loadStatus(false);
    }, DNN_STATUS_POLL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [phase]);
  return { view, setView, aliveRef, loadStatus };
}
function setDnnBusy(core, busy) {
  core.setView((prev) => ({ ...prev, busy }));
}
function runDnnRequest(core, payload, done) {
  if (!api3.getPresenceRpc()) {
    done({ ok: false, error: { code: "rpc_unavailable", message: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528" } });
    return;
  }
  setDnnBusy(core, true);
  dnnRpc(payload).then((res) => {
    if (!core.aliveRef.current) return;
    setDnnBusy(core, false);
    done(res);
  }).catch((error) => {
    if (!core.aliveRef.current) return;
    setDnnBusy(core, false);
    done({ ok: false, error: { code: "rpc_failed", message: api3.errText(error) } });
  });
}
function runDnnAction(deps, payload) {
  const reason = payload.op === "apply" || payload.op === "probe" ? dnnCandidateInvalidReason(payload.candidate) : null;
  if (reason) {
    deps.setFeedback({ kind: "error", text: reason });
    return;
  }
  runDnnRequest(deps.core, payload, (res) => {
    handleDnnResult(deps, payload, res);
  });
}
function handleDnnDownload(deps, res) {
  const record = asRecord(res);
  const outcome = res && record.ok && record.value ? asRecord(record.value) : null;
  if (!outcome || outcome.ok === false) {
    let message = outcome && outcome.message ? String(outcome.message) : dnnErrorText(res);
    if (outcome && outcome.code === "dnn_pin_unavailable") {
      message = "\u9884\u8BBE\u6821\u9A8C\u503C\u5C1A\u672A\u91C7\u96C6\uFF0C\u4E0B\u8F7D\u88AB\u62D2\u7EDD\uFF08dnn_pin_unavailable\uFF09\u3002" + (outcome.message ? " " + String(outcome.message) : "");
    }
    deps.setDownloadError(message);
    deps.setFeedback({ kind: "error", text: message });
    void deps.core.loadStatus(false);
    return;
  }
  let downloaded = 0;
  for (const item of asArray(outcome.items)) {
    if (item && asRecord(item).state === "downloaded") downloaded++;
  }
  deps.setModal(null);
  deps.setDownloadError(null);
  void deps.core.loadStatus(false);
  if (dnnShouldApplyAfterDownload(deps.effective, deps.status)) {
    runDnnAction(deps, dnnApplyPayload(deps.effective));
    return;
  }
  deps.setFeedback({
    kind: "ok",
    text: "\u4E0B\u8F7D\u5B8C\u6210\uFF1A\u65B0\u4E0B\u8F7D " + downloaded + " \u4E2A\u6A21\u578B\u3002\u65E0\u9700\u91CD\u542F Gateway\uFF0C\u4E0B\u4E00\u6B21 vision_detect \u81EA\u52A8\u4F7F\u7528\u65B0\u6A21\u578B\u3002"
  });
}
function handleDnnResult(deps, payload, res) {
  const record = asRecord(res);
  if (payload.op === "probe") {
    if (!res || !record.ok || !record.value) deps.setProbe({ error: dnnErrorText(res) });
    else deps.setProbe(record.value);
    deps.setModal("probe");
    return;
  }
  if (payload.op === "download") {
    handleDnnDownload(deps, res);
    return;
  }
  if (!res || !record.ok || !record.value) {
    deps.setFeedback({ kind: "error", text: dnnErrorText(res) });
    return;
  }
  const value = asRecord(record.value);
  if (payload.op === "apply") {
    let message;
    if (value.applied) {
      message = "\u5DF2\u4FDD\u5B58\u5E76\u751F\u6548\uFF08revision " + String(value.revision) + "\uFF09\u3002";
    } else if (value.savedForNextStart) {
      message = "Gateway \u672A\u8FD0\u884C\uFF1A\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u4E0B\u6B21\u542F\u52A8\u751F\u6548\uFF08revision " + String(value.revision) + "\uFF09\u3002";
    } else {
      message = "\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF08revision " + String(value.revision) + "\uFF09\uFF0C\u5F53\u524D phase=" + String(value.phase || "unknown") + "\uFF1B\u7B49\u5F85\u5728\u9014\u8BF7\u6C42\u7ED3\u675F\u540E\u751F\u6548\u3002";
    }
    deps.setFeedback({ kind: value.applied ? "ok" : "warning", text: message });
    deps.setForm(null);
    void deps.core.loadStatus(false);
    runDnnAction(deps, dnnRpcPayload("probe", { candidate: deps.effective }));
    return;
  } else if (payload.op === "cancel-pending") {
    deps.setFeedback({ kind: "ok", text: "\u5DF2\u53D6\u6D88\u7B49\u5F85\uFF1A\u5F85\u5E94\u7528\u914D\u7F6E\u5DF2\u7528\u5F53\u524D\u751F\u6548\u914D\u7F6E\u8986\u76D6\u3002" });
    deps.setForm(null);
  } else if (payload.op === "rollback") {
    deps.setFeedback({
      kind: "ok",
      text: "\u5DF2\u56DE\u6EDA\u4E0A\u4E00\u7248\u914D\u7F6E\uFF08revision " + String(value.revision) + "\uFF09\u3002"
    });
    deps.setForm(null);
  }
  void deps.core.loadStatus(false);
}

// src/surfaces/web/settings/dnn-fields.ts
var react4;
function bindDnnFields(React3) {
  react4 = React3;
}
function DnnStatusDetails(props) {
  const status = asRecord(props.status);
  const config = asRecord(status.config);
  const parts = [];
  if (config.activeRevision !== null && config.activeRevision !== void 0)
    parts.push("active revision " + String(config.activeRevision));
  if (config.pendingRevision !== null && config.pendingRevision !== void 0)
    parts.push("pending revision " + String(config.pendingRevision));
  let previous = config.previousRevision;
  const previousConfig = asRecord(config.previous);
  if ((previous === null || previous === void 0) && config.previous && previousConfig.revision)
    previous = previousConfig.revision;
  if (previous !== null && previous !== void 0) parts.push("\u4E0A\u4E00\u7248 revision " + String(previous));
  const waitingFor = asRecord(config.waitingFor);
  if (config.waitingFor && waitingFor.op) parts.push("\u7B49\u5F85 " + String(waitingFor.op));
  const gateway = asRecord(status.gateway);
  if (status.gateway && gateway.reachable === false) parts.push("Gateway \u672A\u8FD0\u884C");
  const models = asRecord(status.models);
  if (status.models && models.modelsDir)
    parts.push(
      "\u6A21\u578B\u76EE\u5F55 " + String(models.modelsDir) + "\uFF08onnx " + Number(models.onnxCount || 0) + "\uFF09"
    );
  if (!parts.length) return null;
  return react4.createElement(
    "div",
    {
      style: {
        marginTop: 4,
        fontSize: 11,
        lineHeight: 1.6,
        color: "var(--dsh-text-secondary, #888)",
        wordBreak: "break-all"
      }
    },
    parts.join(" \xB7 ")
  );
}
function DnnFeedback(props) {
  const feedback = props.feedback;
  if (!feedback) return null;
  const kind = feedback.kind;
  const color = kind === "error" ? "#d33" : kind === "ok" ? "#2da44e" : "#9a6700";
  const bg = kind === "error" ? "rgba(221,51,51,.1)" : kind === "ok" ? "rgba(45,164,78,.1)" : "rgba(210,153,34,.12)";
  return react4.createElement(
    "div",
    {
      style: {
        margin: "8px 0",
        padding: "8px 10px",
        borderRadius: 6,
        fontSize: 12,
        lineHeight: 1.5,
        color,
        background: bg
      }
    },
    String(feedback.text || "")
  );
}
function DnnField(props) {
  return react4.createElement(
    "label",
    { style: { display: "flex", flexDirection: "column", gap: 3, fontSize: 12 } },
    react4.createElement("span", { style: { fontWeight: 500 } }, props.label),
    react4.createElement("input", {
      type: "text",
      value: props.value,
      disabled: !!props.disabled,
      placeholder: props.placeholder || "",
      onChange: (e) => {
        props.onChange(String(asRecord(asRecord(e).target).value || ""));
      },
      style: {
        padding: "5px 8px",
        borderRadius: 6,
        border: "1px solid var(--dsh-border, rgba(127,127,127,.3))",
        background: "transparent",
        color: "inherit",
        fontSize: 12
      }
    }),
    props.hint ? react4.createElement(
      "span",
      { style: { fontSize: 11, color: "var(--dsh-text-secondary, #888)" } },
      props.hint
    ) : null
  );
}
function DnnSelect(props) {
  const options = [];
  for (const option of props.options) {
    options.push(
      react4.createElement(
        "option",
        { key: String(option.value), value: option.value },
        String(option.label || option.value)
      )
    );
  }
  return react4.createElement(
    "label",
    { style: { display: "flex", flexDirection: "column", gap: 3, fontSize: 12 } },
    react4.createElement("span", { style: { fontWeight: 500 } }, props.label),
    react4.createElement(
      "select",
      {
        value: props.value,
        disabled: !!props.disabled,
        onChange: (e) => {
          props.onChange(String(asRecord(asRecord(e).target).value || ""));
        },
        style: {
          padding: "5px 8px",
          borderRadius: 6,
          border: "1px solid var(--dsh-border, rgba(127,127,127,.3))",
          background: "transparent",
          color: "inherit",
          fontSize: 12
        }
      },
      options
    ),
    props.hint ? react4.createElement(
      "span",
      { style: { fontSize: 11, color: "var(--dsh-text-secondary, #888)" } },
      props.hint
    ) : null
  );
}

// src/surfaces/web/settings/dnn-modals.ts
var react5;
function bindDnnModals(React3) {
  react5 = React3;
}
function DnnProbeModal(props) {
  const result = asRecord(props.result);
  const checks = asArray(result.checks);
  const rows = [];
  for (let index = 0; index < checks.length; index++) {
    const check = asRecord(checks[index]);
    const status = String(check.status || "");
    const color = status === "pass" ? "#2da44e" : status === "warn" ? "#9a6700" : "#d33";
    const label = status === "pass" ? "\u901A\u8FC7" : status === "warn" ? "\u8B66\u544A" : "\u5931\u8D25";
    rows.push(
      react5.createElement(
        "div",
        {
          key: "probe-" + String(check.id || index),
          style: {
            padding: "7px 0",
            borderTop: "1px solid var(--dsh-border, rgba(127,127,127,.14))",
            fontSize: 12
          }
        },
        react5.createElement(
          "div",
          { style: { display: "flex", gap: 8, alignItems: "baseline" } },
          react5.createElement("span", { style: { color, fontWeight: 600 } }, label),
          react5.createElement(
            "span",
            { style: { fontWeight: 500 } },
            String(check.label || check.id || "")
          ),
          react5.createElement(
            "span",
            { style: { color: "var(--dsh-text-secondary, #888)" } },
            String(check.detail || "")
          )
        ),
        check.fix ? react5.createElement(
          "div",
          { style: { marginTop: 2, color: "#9a6700" } },
          "\u4FEE\u590D\uFF1A" + String(check.fix)
        ) : null
      )
    );
  }
  return react5.createElement(
    ConfigModalShell,
    null,
    react5.createElement("div", { style: { fontWeight: 600, marginBottom: 8 } }, "DNN \u53EF\u7528\u6027\u68C0\u6D4B"),
    react5.createElement(
      "div",
      { style: { fontSize: 12, marginBottom: 6 } },
      dnnProbeText(props.result)
    ),
    result.error ? react5.createElement("div", { style: { color: "#d33", fontSize: 12 } }, String(result.error)) : null,
    rows,
    react5.createElement(
      "div",
      { style: { display: "flex", justifyContent: "flex-end", marginTop: 12 } },
      react5.createElement(ConfigButton, { onClick: props.onClose }, "\u5173\u95ED")
    )
  );
}
function DnnDownloadRow(props) {
  const size = props.pin ? dnnFormatBytes(asRecord(props.pin).bytes) : "";
  const sizeText = size ? " \xB7 " + size : " \xB7 \u5927\u5C0F\u672A\u91C7\u96C6";
  const installed = props.pin && asRecord(props.pin).installed === true ? "\uFF08\u5DF2\u5B58\u5728\uFF09" : "";
  return react5.createElement(
    "label",
    {
      style: { display: "flex", gap: 8, alignItems: "center", padding: "6px 0", fontSize: 12 }
    },
    react5.createElement("input", {
      type: "checkbox",
      checked: props.checked,
      disabled: props.disabled,
      onChange: () => {
        props.onToggle(props.id);
      }
    }),
    react5.createElement("span", null, props.label + " \u2014 " + props.note + sizeText + installed)
  );
}
function DnnDownloadModal(props) {
  const rows = [];
  const downloadable = asArray(props.downloadable);
  const options = dnnModelOptions();
  for (const id of DNN_MODEL_IDS) {
    let pin = null;
    for (const candidate of downloadable) {
      if (candidate && asRecord(candidate).id === id) {
        pin = candidate;
        break;
      }
    }
    const option = options.find((entry) => entry.id === id);
    rows.push(
      react5.createElement(DnnDownloadRow, {
        key: "model-" + id,
        id,
        label: option ? option.label : id,
        note: option ? option.note : "",
        pin,
        checked: props.selection.indexOf(id) >= 0,
        disabled: !!props.busy,
        onToggle: props.onToggle
      })
    );
  }
  return react5.createElement(
    ConfigModalShell,
    null,
    react5.createElement(
      "div",
      { style: { fontWeight: 600, marginBottom: 8 } },
      "\u4E0B\u8F7D YOLOv5 \u9884\u8BBE\u6A21\u578B"
    ),
    react5.createElement(
      "div",
      { style: { fontSize: 12, lineHeight: 1.6, color: "var(--dsh-text-secondary, #888)" } },
      "\u6765\u6E90\uFF1Aultralytics/yolov5 v7.0 GitHub Release\uFF1B\u8BB8\u53EF\uFF1AGPL-3.0\u3002\u4E0B\u8F7D\u5199\u5165\u6A21\u578B\u76EE\u5F55\uFF0C\u5E76\u8865\u9F50 coco80.txt \u4E0E models.yml\uFF08\u5DF2\u6709\u540C\u540D\u6761\u76EE\u4E0D\u4F1A\u88AB\u8986\u76D6\uFF09\u3002\u4E0B\u8F7D\u5B8C\u6210\u540E\u65E0\u9700\u91CD\u542F Gateway\uFF0C\u4E0B\u4E00\u6B21 vision_detect \u81EA\u52A8\u4F7F\u7528\u3002"
    ),
    react5.createElement("div", { style: { marginTop: 8 } }, rows),
    props.error ? react5.createElement(
      "div",
      { style: { color: "#d33", fontSize: 12, marginTop: 6 } },
      String(props.error)
    ) : null,
    react5.createElement(
      "div",
      { style: { fontSize: 11, color: "var(--dsh-text-secondary, #888)", marginTop: 6 } },
      "\u53D6\u6D88\u53EA\u4F1A\u5173\u95ED\u672C\u5F39\u7A97\uFF1Afeatures.dnn \u4FDD\u6301\u5F00\u542F\uFF0C\u8B66\u544A\u548C\u4E0B\u8F7D\u5165\u53E3\u4ECD\u4F1A\u4FDD\u7559\u3002"
    ),
    react5.createElement(
      "div",
      { style: { display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 } },
      react5.createElement(
        ConfigButton,
        { disabled: !!props.busy, onClick: props.onCancel },
        "\u53D6\u6D88"
      ),
      react5.createElement(
        ConfigButton,
        {
          primary: true,
          disabled: !!props.busy || !props.selection.length,
          onClick: props.onConfirm
        },
        props.busy ? "\u4E0B\u8F7D\u4E2D\u2026" : "\u5F00\u59CB\u4E0B\u8F7D"
      )
    )
  );
}

// src/surfaces/web/settings/dnn.ts
var react6;
var api4;
function bindDnn(React3, data) {
  react6 = React3;
  api4 = data;
}
function dnnHeadIntroChildren() {
  return [
    react6.createElement(
      "div",
      {
        key: "dnn-head",
        style: { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }
      },
      react6.createElement("div", { style: { fontSize: 14, fontWeight: 600 } }, "\u89C6\u89C9\u68C0\u6D4B\uFF08DNN\uFF09"),
      react6.createElement(
        "span",
        {
          style: {
            padding: "1px 7px",
            borderRadius: 999,
            fontSize: 11,
            color: "#fff",
            background: "#bf8700"
          }
        },
        "\u5B9E\u9A8C\u6027"
      )
    ),
    react6.createElement(
      "div",
      {
        key: "dnn-desc",
        style: {
          marginTop: 4,
          fontSize: 12,
          lineHeight: 1.6,
          color: "var(--dsh-text-secondary, #888)"
        }
      },
      DNN_EXPERIMENTAL_TEXT
    ),
    react6.createElement(
      "div",
      { key: "dnn-doc", style: { marginTop: 4, fontSize: 12 } },
      react6.createElement(
        "a",
        { href: DNN_DOCS_URL, target: "_blank", rel: "noreferrer" },
        "\u81EA\u5B9A\u4E49\u540E\u7AEF\u4E0E GPU DIY \u6587\u6863"
      )
    )
  ];
}
function dnnHeadChildren(props) {
  const config = asRecord(asRecord(props.status).config);
  const statusText = dnnStatusText(props.status);
  const statusColor = config.phase === "failed" ? "#d33" : config.phase === "pending" || config.phase === "switching" ? "#9a6700" : "var(--dsh-text-secondary, #888)";
  const children = dnnHeadIntroChildren();
  children.push(
    react6.createElement(
      "div",
      {
        key: "dnn-status",
        style: { marginTop: 8, fontSize: 12, lineHeight: 1.6, color: statusColor }
      },
      statusText
    )
  );
  children.push(react6.createElement(DnnStatusDetails, { key: "dnn-details", status: props.status }));
  if (props.error) {
    children.push(
      react6.createElement(
        "div",
        { key: "dnn-error", style: { color: "#d33", fontSize: 12, marginTop: 6 } },
        props.error
      )
    );
  }
  if (props.envLocked) {
    children.push(
      react6.createElement(
        ConfigNotice,
        { key: "dnn-env-lock", kind: "warning" },
        "features.dnn \u7531 DSH_BLENDER_DNN \u73AF\u5883\u53D8\u91CF\u9501\u5B9A\uFF0C\u5F00\u5173\u4E0D\u53EF\u7528\uFF1B\u5176\u4ED6 DNN \u5B57\u6BB5\u4ECD\u53EF\u4FDD\u5B58\u5E76\u70ED\u5E94\u7528\u3002\u79FB\u9664\u8BE5\u73AF\u5883\u53D8\u91CF\u5E76\u91CD\u542F Gateway \u540E\u624D\u80FD\u5728\u914D\u7F6E\u5361\u4FEE\u6539\u5F00\u5173\u3002"
      )
    );
  }
  return children;
}
function DnnSwitchRow(props) {
  return react6.createElement(
    "label",
    {
      style: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "10px 0 4px",
        fontSize: 13,
        cursor: props.disabled ? "default" : "pointer"
      }
    },
    react6.createElement("input", {
      type: "checkbox",
      checked: props.enabled,
      disabled: props.disabled,
      onChange: (e) => {
        props.onToggle(!!asRecord(asRecord(e).target).checked);
      }
    }),
    react6.createElement("span", null, "\u542F\u7528 features.dnn\uFF08YOLOv5 \u76EE\u6807\u68C0\u6D4B\uFF09")
  );
}
function DnnNoModelNotice(props) {
  return react6.createElement(
    ConfigNotice,
    { kind: "warning" },
    react6.createElement(
      "div",
      null,
      "\u6A21\u578B\u76EE\u5F55\u91CC\u6CA1\u6709 .onnx \u6A21\u578B\uFF1A\u73B0\u5728\u4FDD\u5B58\u540E\uFF0Cvision_detect \u4F1A\u4EE5 dnn_no_model \u5931\u8D25\u3002\u8BF7\u4E0B\u8F7D\u9884\u8BBE\u6A21\u578B\uFF0C\u6216\u6309\u6587\u6863\u81EA\u884C\u653E\u7F6E\u6A21\u578B\u4E0E models.yml\u3002"
    ),
    react6.createElement(
      "div",
      { style: { display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" } },
      react6.createElement(
        ConfigButton,
        { primary: true, disabled: props.disabled, onClick: props.onDownload },
        "\u4E0B\u8F7D\u9884\u8BBE\u6A21\u578B"
      ),
      react6.createElement(
        "a",
        {
          href: DNN_DOCS_URL,
          target: "_blank",
          rel: "noreferrer",
          style: { fontSize: 12, alignSelf: "center" }
        },
        "\u67E5\u770B\u6587\u6863"
      )
    )
  );
}
function dnnDiyFieldChildren(props) {
  const effective = props.effective;
  return [
    react6.createElement(
      "div",
      { key: "dnn-diy-head", style: { marginTop: 10, fontSize: 12, fontWeight: 600 } },
      "\u81EA\u5B9A\u4E49\u540E\u7AEF\uFF08\u53EF\u9009\uFF1B\u9ED8\u8BA4 OpenCV + CPU\uFF09"
    ),
    react6.createElement(
      "div",
      {
        key: "dnn-fields",
        style: { display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }
      },
      react6.createElement(DnnField, {
        label: "\u89E3\u91CA\u5668 python",
        hint: "\u7559\u7A7A\u81EA\u52A8\u63A2\u6D4B\uFF1B\u53EF\u586B\u7EDD\u5BF9\u8DEF\u5F84",
        value: effective.vision.python,
        disabled: props.disabled,
        placeholder: "\u4F8B\u5982 C:\\Python311\\python.exe",
        onChange: (value) => {
          props.onPatch({ python: value });
        }
      }),
      react6.createElement(DnnField, {
        label: "\u81EA\u5B9A\u4E49 venv\uFF08vision.venv\uFF09",
        hint: "\u7559\u7A7A\u4F7F\u7528\u6258\u7BA1 venv\uFF1BGPU \u9700\u5728\u6B64 venv \u81EA\u884C\u5B89\u88C5 onnxruntime",
        value: effective.vision.venv,
        disabled: props.disabled,
        placeholder: "\u4F8B\u5982 C:\\venvs\\blender-onnx",
        onChange: (value) => {
          props.onPatch({ venv: value });
        }
      }),
      react6.createElement(DnnSelect, {
        label: "DNN \u540E\u7AEF\uFF08vision.dnn.backend\uFF09",
        hint: "opencv \u9ED8\u8BA4 CPU\uFF1Bonnxruntime \u9700\u8981\u81EA\u5907 venv",
        value: effective.vision.dnn.backend,
        disabled: props.disabled,
        options: [
          { value: "opencv", label: "opencv\uFF08\u9ED8\u8BA4\uFF0CCPU\uFF09" },
          { value: "onnxruntime", label: "onnxruntime\uFF08\u81EA\u5907 venv\uFF09" }
        ],
        onChange: (value) => {
          props.onPatch(value === "opencv" ? { backend: value, device: "cpu" } : { backend: value });
        }
      }),
      react6.createElement(DnnSelect, {
        label: "\u8BBE\u5907\uFF08vision.dnn.device\uFF09",
        hint: "opencv \u53EA\u80FD cpu\uFF1Bauto/gpu \u9700\u8981 onnxruntime",
        value: effective.vision.dnn.device,
        disabled: props.disabled || effective.vision.dnn.backend === "opencv",
        options: [
          { value: "cpu", label: "cpu" },
          { value: "auto", label: "auto\uFF08\u4F18\u5148 GPU\uFF0C\u53EF\u56DE\u9000 CPU\uFF09" },
          { value: "gpu", label: "gpu\uFF08\u65E0\u53EF\u7528 provider \u65F6\u62A5\u9519\uFF09" }
        ],
        onChange: (value) => {
          props.onPatch({ device: value });
        }
      }),
      react6.createElement(DnnField, {
        key: "dnn-model",
        label: "\u6A21\u578B\uFF08vision.model\uFF09",
        hint: "\u9884\u8BBE\uFF1Ayolov5n / yolov5s / yolov5m / yolov5l / yolov5x\uFF1B\u4E5F\u53EF\u586B models.yml \u91CC\u7684\u4EFB\u610F key",
        value: effective.vision.model,
        disabled: props.disabled,
        placeholder: "yolov5n",
        onChange: (value) => {
          props.onPatch({ model: value });
        }
      })
    )
  ];
}
function DnnActionRow(props) {
  return react6.createElement(
    "div",
    { style: { display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" } },
    react6.createElement(
      ConfigButton,
      { primary: true, disabled: props.disabled, onClick: props.onApply },
      props.busy ? "\u5904\u7406\u4E2D\u2026" : "\u4FDD\u5B58\u5E76\u5E94\u7528"
    ),
    react6.createElement(
      ConfigButton,
      { disabled: props.disabled, onClick: props.onProbe },
      "\u68C0\u6D4B\u53EF\u7528\u6027"
    ),
    react6.createElement(
      ConfigButton,
      {
        disabled: props.disabled || !dnnCanCancelPending(props.status),
        onClick: props.onCancelPending
      },
      "\u53D6\u6D88\u7B49\u5F85"
    ),
    react6.createElement(
      ConfigButton,
      { disabled: props.disabled || !dnnCanRollback(props.status), onClick: props.onRollback },
      "\u56DE\u6EDA\u4E0A\u4E00\u7248"
    ),
    react6.createElement(
      ConfigButton,
      { disabled: props.disabled, onClick: props.onDownload },
      "\u4E0B\u8F7D\u9884\u8BBE\u6A21\u578B\u2026"
    ),
    react6.createElement(
      ConfigButton,
      { disabled: props.disabled, onClick: props.onRefresh },
      "\u5237\u65B0\u72B6\u6001"
    )
  );
}
function dnnEnabledChildren(props) {
  const children = [];
  if (dnnDownloadPromptVisible(props.status)) {
    children.push(
      react6.createElement(DnnNoModelNotice, {
        key: "dnn-no-model",
        disabled: props.controls.fieldDisabled,
        onDownload: props.onOpenDownload
      })
    );
  }
  children.push(
    ...dnnDiyFieldChildren({
      effective: props.effective,
      disabled: props.controls.fieldDisabled,
      onPatch: props.onPatch
    })
  );
  children.push(
    react6.createElement(DnnActionRow, {
      key: "dnn-actions",
      busy: props.busy,
      disabled: props.controls.fieldDisabled,
      status: props.status,
      onApply: () => {
        props.onRunAction(dnnApplyPayload(props.effective));
      },
      onProbe: () => {
        props.onRunAction(dnnRpcPayload("probe", { candidate: props.effective }));
      },
      onCancelPending: () => {
        props.onRunAction(dnnRpcPayload("cancel-pending"));
      },
      onRollback: () => {
        props.onRunAction(dnnRpcPayload("rollback"));
      },
      onDownload: props.onOpenDownload,
      onRefresh: () => {
        void props.core.loadStatus(false);
      }
    })
  );
  children.push(react6.createElement(DnnFeedback, { key: "dnn-feedback", feedback: props.feedback }));
  return children;
}
function dnnModalChildren(props) {
  if (props.modal === "download") {
    return [
      react6.createElement(DnnDownloadModal, {
        key: "dnn-download-modal",
        selection: props.selection,
        busy: props.busy,
        error: props.downloadError,
        downloadable: asArray(asRecord(props.status).downloadable),
        onToggle: props.onToggleSelection,
        onCancel: props.onCancelDownload,
        onConfirm: () => {
          props.onRunAction(dnnRpcPayload("download", { ids: props.selection.slice() }));
        }
      })
    ];
  }
  if (props.modal === "probe") {
    return [
      react6.createElement(DnnProbeModal, {
        key: "dnn-probe-modal",
        result: props.probe,
        onClose: props.onCloseProbe
      })
    ];
  }
  return [];
}
function dnnSectionChildren(props) {
  const children = dnnHeadChildren({
    status: props.status,
    error: props.core.view.error,
    envLocked: props.envLocked
  });
  children.push(
    react6.createElement(DnnSwitchRow, {
      key: "dnn-switch",
      enabled: props.enabled,
      disabled: props.controls.switchDisabled,
      onToggle: props.onToggleEnabled
    })
  );
  if (props.enabled) {
    children.push(...dnnEnabledChildren(props));
  } else {
    children.push(
      react6.createElement(
        "div",
        {
          key: "dnn-off-hint",
          style: { fontSize: 11, color: "var(--dsh-text-secondary, #888)", marginTop: 4 }
        },
        "DNN \u5173\u95ED\u65F6\uFF0Cvision_detect \u4F1A\u5728\u542F\u52A8 worker \u4E4B\u524D\u8FD4\u56DE stage=config\u3001code=dnn_disabled\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u4E0B\u8F7D\u6A21\u578B\u3002"
      )
    );
  }
  children.push(...dnnModalChildren(props));
  return children;
}
function nextSelection(selection, id) {
  const next = selection.filter((entry) => entry !== id);
  if (next.length === selection.length) next.push(id);
  return next;
}
function useDnnSection() {
  const core = useDnnConfigCore();
  const status = core.view.status;
  const [form, setForm] = react6.useState(null);
  const [modal, setModal] = react6.useState(null);
  const [selection, setSelection] = react6.useState(dnnDefaultSelection);
  const [probe, setProbe] = react6.useState(null);
  const [feedback, setFeedback] = react6.useState(null);
  const [downloadError, setDownloadError] = react6.useState(null);
  const effective = form || dnnCandidateFromStatus(status);
  const envLocked = !!asRecord(status).envLocked;
  const controls = dnnControlState(status, core.view.busy, !!api4.getPresenceRpc());
  const enabled = effective.features.dnn === true;
  function patch(value) {
    setForm(dnnFormUpdate(effective, value));
    setFeedback(null);
  }
  function openDownload() {
    setSelection(dnnDefaultSelection());
    setDownloadError(null);
    setModal("download");
  }
  function toggleEnabled(next) {
    setForm(dnnFormUpdate(effective, { dnn: next }));
    setFeedback(null);
    if (next && dnnDownloadPromptVisible(status)) openDownload();
  }
  function toggleSelection(id) {
    const next = nextSelection(selection, id);
    if (!next.length) setDownloadError("\u8BF7\u81F3\u5C11\u9009\u62E9\u4E00\u4E2A\u6A21\u578B");
    else setDownloadError(null);
    setSelection(next);
  }
  const deps = {
    core,
    effective,
    status,
    setProbe,
    setModal,
    setForm,
    setFeedback,
    setDownloadError
  };
  function runAction(payload) {
    runDnnAction(deps, payload);
  }
  return {
    core,
    status,
    busy: core.view.busy,
    modal,
    selection,
    probe,
    feedback,
    downloadError,
    envLocked,
    enabled,
    controls,
    effective,
    onToggleEnabled: toggleEnabled,
    onPatch: patch,
    onToggleSelection: toggleSelection,
    onOpenDownload: openDownload,
    onRunAction: runAction,
    onCancelDownload: () => {
      setModal(null);
      setDownloadError(null);
    },
    onCloseProbe: () => {
      setModal(null);
    }
  };
}
function DnnConfigSection() {
  return react6.createElement(
    "div",
    {
      style: {
        marginTop: 18,
        paddingTop: 14,
        borderTop: "1px solid var(--dsh-border, rgba(127,127,127,.22))"
      }
    },
    dnnSectionChildren(useDnnSection())
  );
}

// src/surfaces/web/settings/port-core.ts
var SOURCE_LABELS = {
  env: "\u73AF\u5883\u53D8\u91CF DSH_BLENDER_GATEWAY_PORT\uFF08\u663E\u5F0F\u9501\u5B9A\uFF09",
  env_alias: "\u73AF\u5883\u53D8\u91CF DSH_BLENDER_HTTP_PORT\uFF08\u517C\u5BB9\u522B\u540D\uFF0C\u663E\u5F0F\u9501\u5B9A\uFF09",
  plugin: "DSH \u63D2\u4EF6\u914D\u7F6E port\uFF08\u663E\u5F0F\u9501\u5B9A\uFF09",
  config_file: "DSH_BLENDER_CONFIG \u6587\u4EF6\uFF08\u663E\u5F0F\u9501\u5B9A\uFF09",
  profile_config: "\u5F53\u524D profile \u914D\u7F6E\u6587\u4EF6\uFF08\u53EF\u7F16\u8F91\uFF09",
  package_default: "\u5305\u5185\u9ED8\u8BA4\u914D\u7F6E\uFF08\u53EF\u7F16\u8F91\uFF09",
  default: "\u5185\u7F6E\u9ED8\u8BA4\u914D\u7F6E\uFF08\u53EF\u7F16\u8F91\uFF09"
};
var SOURCES = new Set(Object.keys(SOURCE_LABELS));
function portSourceLabel(source) {
  const key = text(source);
  return SOURCES.has(key) ? SOURCE_LABELS[key] : "\u672A\u77E5\u6765\u6E90";
}
function portLockText(locked) {
  return locked === true ? "\u5DF2\u9501\u5B9A\uFF1A\u7531\u663E\u5F0F\u8986\u76D6\u51B3\u5B9A\uFF0C\u914D\u7F6E\u9875\u4E0D\u80FD\u4FEE\u6539" : "\u53EF\u7F16\u8F91\uFF1A\u4FDD\u5B58\u53EA\u5199\u5165\u5F53\u524D profile \u7684 dsh-blender.config.json";
}
function gatewayStatusText(status) {
  if (status === "ready") return "\u5C31\u7EEA";
  if (status === "starting") return "\u542F\u52A8\u4E2D";
  if (status === "switching") return "\u7AEF\u53E3\u5207\u6362\u4E2D";
  return "\u672A\u77E5";
}
function occupancySummary(occupancy) {
  const row = asRecord(occupancy);
  if (!Object.keys(row).length) return "\u6682\u65E0\u5360\u7528\u4FE1\u606F";
  const counts = asRecord(row.counts);
  const sessions = asArray(row.sessions);
  const blocking = asArray(row.blocking);
  const starting = asRecord(row.starting);
  const startCount = typeof starting.count === "number" ? starting.count : 0;
  if (sessions.length === 0 && startCount === 0 && blocking.length === 0) return "\u65E0\u6D3B\u8DC3\u4F1A\u8BDD";
  const parts = [
    "user-gui " + String(counts.userGui ?? 0),
    "virtual-gui " + String(counts.virtualGui ?? 0),
    "activePy " + String(counts.activePy ?? 0)
  ];
  if (startCount > 0) parts.push("starting " + String(startCount));
  const rows = sessions.map((item) => {
    const s = asRecord(item);
    const notes = [];
    if (typeof s.liveness === "string") notes.push(s.liveness);
    if (s.activePy) notes.push("activePy");
    if (s.ownerlessGrace === true) notes.push("ownerlessGrace");
    return String(s.sessionId ?? "session") + "\uFF08" + String(s.kind ?? "unknown") + (notes.length ? "\uFF0C" + notes.join("\uFF0C") : "") + "\uFF09";
  });
  let textValue = parts.join("\uFF0C") + (rows.length ? "\uFF1A" + rows.join("\uFF1B") : "");
  if (blocking.length > 0) {
    const blockers = blocking.map((item) => {
      const b = asRecord(item);
      return String(b.reason ?? "blocked") + (b.sessionId ? "\uFF08" + String(b.sessionId) + "\uFF09" : "");
    });
    textValue += "\uFF1B\u963B\u585E\uFF1A" + blockers.join("\uFF0C");
  }
  return textValue;
}
function confirmationMessage(occupancy) {
  const summary = occupancySummary(occupancy);
  return "\u5207\u6362\u7AEF\u53E3\u5C06\u505C\u6B62\u5F53\u524D\u53EF\u786E\u8BA4\u7684 GUI \u4F1A\u8BDD\u5E76\u91CD\u542F Gateway\uFF1B\u505C\u6B62\u65E7 Gateway \u4F1A\u4E2D\u65AD\u6B63\u5728\u8FD0\u884C\u7684 headless jobs \u548C vision worker \u7B49\u540E\u53F0\u5DE5\u4F5C\u3002\u5DF2\u505C\u6B62\u7684\u4F1A\u8BDD\u4E0D\u4F1A\u81EA\u52A8\u6062\u590D\uFF0C\u9700\u8981\u7528\u6237\u91CD\u65B0\u9644\u7740\u6216\u91CD\u65B0\u542F\u52A8\u3002" + (summary ? "\u5F53\u524D\u5360\u7528\uFF1A" + summary + "\u3002" : "");
}
function sessionFollowUpText(followUp) {
  if (followUp === "reattach_user_gui") return "\u8BF7\u91CD\u65B0\u9644\u7740 user-gui\uFF08Blender \u672A\u5173\u95ED\uFF09";
  if (followUp === "restart_virtual_gui") return "\u8BF7\u91CD\u65B0\u542F\u52A8 virtual-gui";
  if (followUp === "mixed") return "\u8BF7\u91CD\u65B0\u9644\u7740 user-gui \u5E76\u91CD\u65B0\u542F\u52A8 virtual-gui";
  return "\u65E0\u9700\u4F1A\u8BDD\u6062\u590D";
}
function recoverySummary(recovery) {
  const r = asRecord(recovery);
  const stopped = asArray(r.stoppedSessionIds).map((item) => text(item)).filter(Boolean);
  const followUp = sessionFollowUpText(r.sessionFollowUp);
  const parts = [];
  parts.push("\u65E7 Gateway \u6062\u590D\uFF1A" + (r.oldGatewayRestored === true ? "\u6210\u529F" : "\u5931\u8D25"));
  parts.push("\u65B0 Gateway\uFF1A" + (r.newGatewayStopped === true ? "\u5DF2\u505C\u6B62" : "\u53EF\u80FD\u4ECD\u5728\u8FD0\u884C"));
  parts.push("\u914D\u7F6E\u56DE\u6EDA\uFF1A" + (r.configRestored === true ? "\u6210\u529F" : "\u5931\u8D25"));
  parts.push("\u5171\u4EAB\u8BB0\u5F55\u56DE\u6EDA\uFF1A" + (r.sharedEntryRestored === true ? "\u6210\u529F" : "\u5931\u8D25"));
  parts.push(
    "Gateway \u53EF\u7528\uFF1A" + (r.gatewayAvailable === true ? "\u662F" + (typeof r.activePort === "number" ? "\uFF08\u7AEF\u53E3 " + String(r.activePort) + "\uFF09" : "") : "\u5426")
  );
  if (typeof r.effectivePort === "number") parts.push("\u751F\u6548\u914D\u7F6E\u7AEF\u53E3\uFF1A" + String(r.effectivePort));
  if (stopped.length > 0) {
    parts.push(
      "\u5DF2\u505C\u6B62\u4F1A\u8BDD\uFF08\u4E0D\u4F1A\u81EA\u52A8\u6062\u590D\uFF09\uFF1A" + stopped.join("\u3001") + "\uFF1B\u540E\u7EED\u5904\u7406\uFF1A" + followUp + "\uFF1B\u4F1A\u8BDD\u6062\u590D\u72B6\u6001\uFF1A\u672A\u6062\u590D"
    );
  } else {
    parts.push("\u672C\u6B21\u672A\u505C\u6B62\u4F1A\u8BDD\uFF1B\u540E\u7EED\u5904\u7406\uFF1A" + followUp);
  }
  return parts.join("\uFF1B");
}
function parseOccupancy(raw) {
  const row = asRecord(raw);
  if (typeof row.revision !== "string" || !row.revision) return null;
  if (typeof row.generatedAt !== "number") return null;
  if (!Array.isArray(row.sessions) || !Array.isArray(row.blocking)) return null;
  const counts = asRecord(row.counts);
  const starting = asRecord(row.starting);
  if (typeof counts.userGui !== "number" || typeof counts.virtualGui !== "number" || typeof counts.activePy !== "number" || typeof starting.count !== "number" || typeof row.canConfirm !== "boolean") {
    return null;
  }
  return {
    revision: row.revision,
    generatedAt: row.generatedAt,
    sessions: row.sessions.map((item) => asRecord(item)),
    categories: asArray(row.categories).map((item) => text(item)).filter(Boolean),
    counts: {
      userGui: counts.userGui,
      virtualGui: counts.virtualGui,
      activePy: counts.activePy
    },
    starting: { count: starting.count },
    canConfirm: row.canConfirm,
    blocking: row.blocking.map((item) => asRecord(item))
  };
}
function parsePortState(raw) {
  const row = asRecord(raw);
  if (typeof row.effectivePort !== "number" || !Number.isInteger(row.effectivePort) || row.effectivePort < 1 || row.effectivePort > 65535) {
    return null;
  }
  const source = text(row.source);
  if (!SOURCES.has(source)) return null;
  if (typeof row.locked !== "boolean") return null;
  const gateway = asRecord(row.gateway);
  if (gateway.status !== "ready" && gateway.status !== "starting" && gateway.status !== "switching") {
    return null;
  }
  if (typeof gateway.port !== "number" || typeof gateway.hostId !== "string") return null;
  const occupancy = row.occupancy === void 0 ? void 0 : parseOccupancy(row.occupancy);
  if (row.occupancy !== void 0 && !occupancy) return null;
  return {
    effectivePort: row.effectivePort,
    source,
    locked: row.locked,
    gateway: { status: gateway.status, port: gateway.port, hostId: gateway.hostId },
    ...occupancy ? { occupancy } : {}
  };
}
function failureFromFetch(result) {
  const code = result.errorCode || "rpc_failed";
  return {
    code,
    message: result.error || "RPC \u8C03\u7528\u5931\u8D25",
    details: isRecord(result.details) ? { ...result.details } : {}
  };
}
function parsePortGetResponse(result) {
  if (!result.ok) {
    return {
      kind: "failure",
      failure: failureFromFetch(result),
      rpcUnavailable: result.errorCode === "rpc_unavailable"
    };
  }
  const value = parsePortState(result.body);
  if (!value) {
    return {
      kind: "failure",
      failure: {
        code: "invalid_response",
        message: "Gateway \u7AEF\u53E3\u72B6\u6001\u54CD\u5E94\u683C\u5F0F\u65E0\u6548",
        details: {}
      },
      rpcUnavailable: false
    };
  }
  return { kind: "state", value };
}
function parsePortSetResponse(result, requestedPort) {
  if (!result.ok) {
    const failure = failureFromFetch(result);
    if (failure.code === "confirmation_required") {
      const occupancy = parseOccupancy(failure.details);
      if (occupancy && occupancy.canConfirm) {
        return {
          kind: "confirmation",
          port: requestedPort,
          revision: occupancy.revision,
          occupancy,
          message: confirmationMessage(occupancy)
        };
      }
    }
    return {
      kind: "failure",
      failure,
      rpcUnavailable: result.errorCode === "rpc_unavailable"
    };
  }
  const row = asRecord(result.body);
  const state = parsePortState(row);
  if (!state || row.switched !== true || typeof row.previousPort !== "number" || !Number.isInteger(row.previousPort)) {
    return {
      kind: "failure",
      failure: {
        code: "invalid_response",
        message: "Gateway \u7AEF\u53E3\u5207\u6362\u54CD\u5E94\u683C\u5F0F\u65E0\u6548",
        details: {}
      },
      rpcUnavailable: false
    };
  }
  return {
    kind: "success",
    value: { ...state, switched: true, previousPort: row.previousPort }
  };
}
async function fetchPortState(data) {
  if (!data.getPresenceRpc()) {
    return {
      kind: "failure",
      failure: {
        code: "rpc_unavailable",
        message: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u7AEF\u53E3\u914D\u7F6E\u5DF2\u7981\u7528",
        details: {}
      },
      rpcUnavailable: true
    };
  }
  const result = await data.webRpc("gateway-port-get");
  return parsePortGetResponse(result);
}
function parsePortInput(value) {
  const raw = typeof value === "number" ? String(value) : text(value);
  if (!/^\d+$/.test(raw)) return "\u7AEF\u53E3\u5FC5\u987B\u662F 1\u201365535 \u7684\u6574\u6570";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "\u7AEF\u53E3\u5FC5\u987B\u662F 1\u201365535 \u7684\u6574\u6570";
  return port;
}
async function submitPortState(data, input) {
  if (!data.getPresenceRpc()) {
    return {
      kind: "failure",
      failure: {
        code: "rpc_unavailable",
        message: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u7AEF\u53E3\u914D\u7F6E\u5DF2\u7981\u7528",
        details: {}
      },
      rpcUnavailable: true
    };
  }
  const port = parsePortInput(input.port);
  if (typeof port === "string") return { kind: "invalid", message: port };
  const payload = { port };
  if (input.confirm === true) payload.confirm = true;
  if (typeof input.revision === "string" && input.revision.trim()) payload.revision = input.revision;
  const result = await data.webRpc("gateway-port-set", payload);
  return parsePortSetResponse(result, port);
}
function portFailureText(failure) {
  const parts = [failure.message + "\uFF08" + failure.code + "\uFF09"];
  if (failure.code === "port_locked") {
    const details = failure.details;
    if (typeof details.effectivePort === "number") {
      parts.push(
        "\u5F53\u524D\u7AEF\u53E3 " + String(details.effectivePort) + " \u6765\u81EA " + portSourceLabel(details.source) + "\uFF0C\u4E0D\u53EF\u5728\u914D\u7F6E\u9875\u4FEE\u6539\u3002"
      );
    }
  }
  if (failure.code === "switch_failed") {
    const details = failure.details;
    if (typeof details.failedStage === "string") parts.push("\u5931\u8D25\u9636\u6BB5\uFF1A" + details.failedStage);
    if (details.recovery) parts.push(recoverySummary(details.recovery));
  }
  if (failure.code === "confirmation_stale" || failure.code === "switch_blocked") {
    const summary = occupancySummary(failure.details);
    if (summary) parts.push("\u6700\u65B0\u5360\u7528\uFF1A" + summary);
  }
  return parts.join("\uFF1B");
}
function portStateLines(state) {
  if (!state) return [];
  const lines = [
    "\u5F53\u524D effectivePort\uFF1A" + String(state.effectivePort),
    "\u6765\u6E90\uFF1A" + portSourceLabel(state.source),
    portLockText(state.locked),
    "Gateway \u72B6\u6001\uFF1A" + gatewayStatusText(state.gateway.status) + "\uFF08\u7AEF\u53E3 " + String(state.gateway.port) + "\uFF0ChostId " + state.gateway.hostId + "\uFF09"
  ];
  if (state.occupancy) lines.push("\u4F1A\u8BDD\u5360\u7528\uFF1A" + occupancySummary(state.occupancy));
  else if (state.gateway.status !== "ready") lines.push("\u4F1A\u8BDD\u5360\u7528\uFF1A\u5207\u6362\u671F\u95F4\u6682\u4E0D\u53EF\u67E5\u8BE2");
  return lines;
}

// src/surfaces/web/settings/port.ts
var react7;
var api5;
function bindPortConfig(React3, data) {
  react7 = React3;
  api5 = data;
}
function initialView() {
  return {
    loading: true,
    rpcAvailable: !!api5.getPresenceRpc(),
    busy: false,
    state: null,
    error: null,
    notice: null,
    confirmation: null,
    input: ""
  };
}
function rpcUnavailableFailure() {
  return {
    code: "rpc_unavailable",
    message: "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u7AEF\u53E3\u914D\u7F6E\u5DF2\u7981\u7528",
    details: {}
  };
}
async function loadPortConfig(ctx, showLoading = true) {
  if (!ctx.api.getPresenceRpc()) {
    ctx.setView((prev) => ({
      ...prev,
      loading: false,
      rpcAvailable: false,
      state: null,
      error: rpcUnavailableFailure(),
      notice: null
    }));
    return;
  }
  if (showLoading) {
    ctx.setView((prev) => ({ ...prev, loading: true, rpcAvailable: true, error: null }));
  }
  const outcome = await fetchPortState(ctx.api);
  if (!ctx.aliveRef.current) return;
  if (outcome.kind === "state") {
    ctx.setView((prev) => ({
      ...prev,
      loading: false,
      rpcAvailable: true,
      state: outcome.value,
      error: null,
      notice: null,
      input: showLoading ? String(outcome.value.effectivePort) : prev.input
    }));
    return;
  }
  ctx.setView((prev) => ({
    ...prev,
    loading: false,
    rpcAvailable: !outcome.rpcUnavailable && prev.rpcAvailable,
    state: null,
    error: outcome.failure
  }));
}
async function refreshPortConfigAfterFailure(ctx) {
  const outcome = await fetchPortState(ctx.api);
  if (!ctx.aliveRef.current) return;
  if (outcome.kind === "state") {
    ctx.setView((prev) => ({
      ...prev,
      loading: false,
      rpcAvailable: true,
      state: outcome.value
    }));
    return;
  }
  ctx.setView((prev) => ({
    ...prev,
    loading: false,
    rpcAvailable: outcome.rpcUnavailable ? false : prev.rpcAvailable,
    state: null
  }));
}
async function applyPortSet(ctx, payload) {
  if (!ctx.api.getPresenceRpc()) {
    ctx.setView((prev) => ({
      ...prev,
      rpcAvailable: false,
      busy: false,
      state: null,
      notice: null,
      error: rpcUnavailableFailure()
    }));
    return;
  }
  ctx.setView((prev) => ({ ...prev, busy: true, error: null }));
  const outcome = await submitPortState(ctx.api, payload);
  if (!ctx.aliveRef.current) return;
  if (outcome.kind === "invalid") {
    ctx.setView((prev) => ({
      ...prev,
      busy: false,
      error: { code: "invalid_params", message: outcome.message, details: { field: "port" } }
    }));
    return;
  }
  if (outcome.kind === "success") {
    ctx.setView((prev) => ({
      ...prev,
      busy: false,
      rpcAvailable: true,
      state: outcome.value,
      input: String(outcome.value.effectivePort),
      error: null,
      confirmation: null,
      notice: "\u7AEF\u53E3\u5DF2\u5207\u6362\u4E3A " + String(outcome.value.effectivePort) + "\uFF08\u539F\u7AEF\u53E3 " + String(outcome.value.previousPort) + "\uFF09\u3002"
    }));
    return;
  }
  if (outcome.kind === "confirmation") {
    ctx.setView((prev) => ({
      ...prev,
      busy: false,
      rpcAvailable: true,
      error: null,
      notice: null,
      confirmation: {
        port: outcome.port,
        revision: outcome.revision,
        occupancy: outcome.occupancy,
        message: outcome.message
      }
    }));
    return;
  }
  ctx.setView((prev) => ({
    ...prev,
    busy: false,
    rpcAvailable: outcome.rpcUnavailable ? false : prev.rpcAvailable,
    error: outcome.failure,
    notice: null,
    confirmation: null
  }));
  if (!outcome.rpcUnavailable) await refreshPortConfigAfterFailure(ctx);
}
function usePortConfigCore() {
  const state = react7.useState(initialView);
  const [, setViewState] = state;
  const viewRef = react7.useRef(initialView());
  const setView = (action) => {
    const prev = viewRef.current;
    const next = typeof action === "function" ? action(prev) : action;
    viewRef.current = next;
    setViewState(next);
  };
  const aliveRef = react7.useRef(true);
  const runtime = { api: api5, aliveRef, setView };
  react7.useEffect(() => {
    aliveRef.current = true;
    void loadPortConfig(runtime, true);
    return () => {
      aliveRef.current = false;
    };
  }, []);
  return {
    get view() {
      return viewRef.current;
    },
    setView,
    aliveRef,
    load: (showLoading = true) => loadPortConfig(runtime, showLoading),
    submit: () => applyPortSet(runtime, { port: viewRef.current.input }),
    confirm: () => {
      const confirmation = viewRef.current.confirmation;
      if (!confirmation) return Promise.resolve();
      return applyPortSet(runtime, {
        port: confirmation.port,
        confirm: true,
        revision: confirmation.revision
      });
    },
    cancel: () => {
      setView((prev) => ({
        ...prev,
        confirmation: null,
        error: null,
        busy: false,
        notice: "\u5DF2\u53D6\u6D88\u5207\u6362\uFF08\u672A\u4FEE\u6539\u7AEF\u53E3\uFF09\u3002"
      }));
    },
    setInput: (value) => {
      const parsed = parsePortInput(value);
      setView((prev) => ({
        ...prev,
        input: value,
        ...typeof parsed === "string" && value.trim().length > 0 ? { error: { code: "invalid_params", message: parsed, details: { field: "port" } } } : {}
      }));
    }
  };
}
function portInputRow(core, view, disabled) {
  return react7.createElement(
    "div",
    {
      key: "port-input-row",
      style: { display: "flex", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" }
    },
    react7.createElement("span", { style: { fontSize: 12 } }, "\u65B0\u7AEF\u53E3"),
    react7.createElement("input", {
      type: "text",
      value: view.input,
      disabled,
      placeholder: "1\u201365535",
      onChange: (event) => {
        const target = event?.target;
        core.setInput(typeof target?.value === "string" ? target.value : "");
      }
    }),
    react7.createElement(
      ConfigButton,
      {
        primary: true,
        disabled: disabled || !view.state || !view.input.trim(),
        onClick: () => {
          void core.submit();
        }
      },
      view.busy ? "\u5207\u6362\u4E2D\u2026" : "\u5207\u6362\u7AEF\u53E3"
    ),
    react7.createElement(
      ConfigButton,
      {
        disabled: view.busy || !view.rpcAvailable,
        onClick: () => {
          void core.load(false);
        }
      },
      "\u5237\u65B0\u72B6\u6001"
    )
  );
}
function PortConfigSectionView(props) {
  const core = props.core;
  const view = core.view;
  const locked = view.state?.locked === true;
  const switching = view.state?.gateway.status === "switching";
  const disabled = !view.rpcAvailable || locked || view.busy || !!view.confirmation || switching;
  const children = [];
  children.push(
    react7.createElement(
      "div",
      { key: "port-head", style: { fontSize: 14, fontWeight: 600, marginTop: 14 } },
      "Gateway \u7AEF\u53E3"
    )
  );
  if (!view.rpcAvailable) {
    children.push(
      react7.createElement(
        ConfigNotice,
        { key: "port-rpc", kind: "warning" },
        "DSH \u8FDE\u63A5\u670D\u52A1\u4E0D\u53EF\u7528\uFF1A\u7AEF\u53E3\u914D\u7F6E\u5DF2\u7981\u7528\uFF08\u4E0D\u4F1A\u4FDD\u5B58\uFF09\u3002"
      )
    );
  }
  if (view.loading) {
    children.push(
      react7.createElement("div", { key: "port-loading", style: { fontSize: 12 } }, "\u52A0\u8F7D\u4E2D\u2026")
    );
  }
  if (view.state) {
    const lines = portStateLines(view.state);
    children.push(
      react7.createElement(
        "div",
        {
          key: "port-state",
          style: { fontSize: 12, lineHeight: 1.7, marginTop: 4, marginBottom: 8 }
        },
        ...lines.map(
          (line, index) => react7.createElement("div", { key: "port-line-" + String(index) }, line)
        )
      )
    );
  }
  if (view.confirmation) {
    const confirmation = view.confirmation;
    children.push(
      react7.createElement(
        ConfigNotice,
        { key: "port-confirm", kind: "warning" },
        react7.createElement(
          "div",
          null,
          confirmation.message || confirmationMessage(confirmation.occupancy)
        ),
        react7.createElement(
          "div",
          { style: { display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" } },
          react7.createElement(
            ConfigButton,
            {
              primary: true,
              disabled: view.busy,
              onClick: () => {
                void core.confirm();
              }
            },
            "\u786E\u8BA4\u5207\u6362\u5E76\u505C\u6B62\u4F1A\u8BDD"
          ),
          react7.createElement(
            ConfigButton,
            {
              disabled: view.busy,
              onClick: () => core.cancel()
            },
            "\u53D6\u6D88"
          )
        )
      )
    );
  }
  children.push(portInputRow(core, view, disabled));
  if (view.error) {
    children.push(
      react7.createElement(
        "div",
        {
          key: "port-error",
          style: { color: "#d33", fontSize: 12, lineHeight: 1.6, marginTop: 8 }
        },
        portFailureText(view.error)
      )
    );
  }
  if (view.notice) {
    children.push(
      react7.createElement(
        "div",
        {
          key: "port-notice",
          style: { color: "#2da44e", fontSize: 12, lineHeight: 1.6, marginTop: 8 }
        },
        view.notice
      )
    );
  }
  return react7.createElement("div", { key: "port-section" }, ...children);
}
function PortConfigSection() {
  const core = usePortConfigCore();
  return PortConfigSectionView({ core });
}

// src/surfaces/web/settings/config-body.ts
var react8;
var api6;
function bindConfigBody(React3, data) {
  react8 = React3;
  api6 = data;
}
function ConfigHeader() {
  return react8.createElement(
    "div",
    { style: { marginBottom: 8 } },
    react8.createElement("div", { style: { fontSize: 15, fontWeight: 600 } }, "Blender virtual-gui"),
    react8.createElement(
      "div",
      { style: { marginTop: 2, fontSize: 12, color: "var(--dsh-text-secondary, #888)" } },
      "\u542F\u7528\u65F6\u68C0\u6D4B\u8FD0\u884C\u4F9D\u8D56\uFF1B\u7F3A\u4F9D\u8D56\u5148\u8BE2\u95EE\u662F\u5426\u5B89\u88C5\uFF0C\u5B89\u88C5\u671F\u95F4\u4FDD\u6301\u663E\u793A\u8FDB\u5EA6\u3002"
    )
  );
}
function ConfigSwitch(props) {
  const dev = props.busy || props.installState === "installing";
  return react8.createElement(
    "div",
    null,
    react8.createElement(
      "label",
      {
        style: {
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 0",
          fontSize: 13,
          cursor: dev ? "default" : "pointer"
        }
      },
      react8.createElement("input", {
        type: "checkbox",
        checked: props.permission.allowed === true,
        disabled: !api6.getPresenceRpc() || dev,
        onChange: (e) => {
          props.onToggle(!!asRecord(asRecord(e).target).checked);
        }
      }),
      react8.createElement("span", null, "\u5141\u8BB8 agent \u542F\u52A8 virtual-gui\uFF08\u672C\u673A\u865A\u62DF Blender \u7A97\u53E3\uFF09")
    ),
    react8.createElement(
      "div",
      {
        style: {
          marginLeft: 24,
          marginBottom: 10,
          fontSize: 11,
          color: "var(--dsh-text-secondary, #888)"
        }
      },
      props.permission.allowed ? "\u5F53\u524D\u5DF2\u5141\u8BB8\uFF1B\u5F00\u5173\u53EA\u5F71\u54CD\u5F53\u524D DSH \u8FDB\u7A0B\uFF0C\u63D2\u4EF6\u91CD\u8F7D\u540E\u56DE\u5230 allowVirtualGui \u914D\u7F6E\u503C\u3002" : "\u5F53\u524D\u4E0D\u5141\u8BB8\uFF1B\u6253\u5F00\u65F6\u5148\u68C0\u6D4B\u4F9D\u8D56\uFF0C\u7F3A\u4F9D\u8D56\u4F1A\u5F39\u7A97\u8BE2\u95EE\uFF0C\u62D2\u7EDD\u5B89\u88C5\u5219\u4FDD\u6301\u5173\u95ED\u3002"
    )
  );
}
function ConfigMissingBanner(props) {
  let installable = null;
  for (const plan of props.missing) {
    const record = asRecord(plan);
    if (record.supported === true && record.oneClick) {
      installable = plan;
      break;
    }
  }
  return react8.createElement(
    ConfigNotice,
    { kind: "warning" },
    react8.createElement(
      "div",
      null,
      "virtual-gui \u6B63\u5F00\u7740\uFF0C\u4F46\u4F9D\u8D56\u5DF2\u7F3A\u5931\uFF1A" + props.missing.map((plan) => {
        const record = asRecord(plan);
        return text(record.label || record.id);
      }).join("\u3001") + "\u3002"
    ),
    react8.createElement(
      "div",
      { style: { display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" } },
      installable ? react8.createElement(
        ConfigButton,
        {
          primary: true,
          onClick: () => {
            props.onInstall(installable, false);
          }
        },
        "\u5B89\u88C5\u7F3A\u5931\u4F9D\u8D56"
      ) : null,
      react8.createElement(ConfigButton, { onClick: props.onDisable }, "\u5173\u95ED virtual-gui")
    )
  );
}
function ConfigCapabilityStatus(props) {
  const capability = props.capability;
  if (!capability) return null;
  const record = asRecord(capability);
  if (!record.enabled || record.provider_implemented === false) {
    return react8.createElement(
      ConfigNotice,
      { kind: "warning" },
      virtualGuiCapabilityText(capability),
      record.fix ? react8.createElement("div", null, "\u4FEE\u590D\uFF1A" + text(record.fix)) : null
    );
  }
  if (record.ready) {
    return react8.createElement(
      "div",
      { style: { fontSize: 12, color: "#2da44e", margin: "8px 0" } },
      "\u8FD0\u884C\u4F9D\u8D56\u5DF2\u5C31\u7EEA\u3002"
    );
  }
  return react8.createElement(
    ConfigNotice,
    { kind: "warning" },
    virtualGuiCapabilityText(capability)
  );
}
function ConfigPrerequisiteRow(props) {
  const prereq = asRecord(props.prereq);
  const plan = props.plan ? asRecord(props.plan) : null;
  const ok = prereq.ok === true || plan !== null && plan.ok === true;
  const optional = prereq.optional === true;
  return react8.createElement(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        padding: "7px 0",
        borderTop: "1px solid var(--dsh-border, rgba(127,127,127,.12))",
        fontSize: 12
      }
    },
    react8.createElement(
      "div",
      { style: { flex: "1 1 auto", minWidth: 0 } },
      react8.createElement(
        "div",
        { style: { fontWeight: 500 } },
        String(prereq.label || prereq.id) + (optional ? "\uFF08\u53EF\u9009\uFF09" : "")
      ),
      react8.createElement(
        "div",
        { style: { marginTop: 2, color: "var(--dsh-text-secondary, #888)" } },
        text(prereq.detail || prereq.check || "")
      ),
      !ok && plan && plan.command ? react8.createElement(
        "code",
        {
          style: {
            display: "block",
            marginTop: 4,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            fontSize: 11
          }
        },
        text(plan.command)
      ) : null
    ),
    react8.createElement(
      "span",
      {
        style: {
          flex: "0 0 auto",
          color: ok ? "#2da44e" : optional ? "#9a6700" : "#d33"
        }
      },
      ok ? "\u5DF2\u5C31\u7EEA" : optional ? "\u53EF\u9009\u7F3A\u5931" : "\u7F3A\u5931"
    ),
    !ok && plan && plan.supported && plan.oneClick ? react8.createElement(
      ConfigButton,
      {
        onClick: () => {
          props.onInstall(props.plan, false);
        }
      },
      "\u5B89\u88C5"
    ) : null
  );
}
function ConfigPrerequisites(props) {
  const capability = asRecord(props.capability);
  const prerequisites = asArray(capability.prerequisites);
  if (!prerequisites.length) return null;
  const rows = [];
  for (const raw of prerequisites) {
    const prereq = asRecord(raw);
    if (!raw || !prereq.id) continue;
    let plan = null;
    for (const candidate of props.plans) {
      if (candidate && asRecord(candidate).id === prereq.id) {
        plan = candidate;
        break;
      }
    }
    rows.push(
      react8.createElement(ConfigPrerequisiteRow, {
        key: "prereq-" + text(prereq.id),
        prereq: raw,
        plan,
        onInstall: props.onInstall
      })
    );
  }
  return react8.createElement(
    "div",
    { style: { marginTop: 6 } },
    react8.createElement(
      "div",
      { style: { fontSize: 12, fontWeight: 600, marginBottom: 2 } },
      "\u8FD0\u884C\u4F9D\u8D56"
    ),
    rows
  );
}
function ConfigActions(props) {
  return react8.createElement(
    "div",
    { style: { display: "flex", gap: 8, marginTop: 12 } },
    react8.createElement(
      ConfigButton,
      {
        disabled: props.busy || props.installState === "installing",
        onClick: props.onRecheck
      },
      props.installState === "installing" ? "\u5B89\u88C5\u4E2D\u2026" : "\u91CD\u65B0\u68C0\u6D4B"
    )
  );
}
function ConfigBody(props) {
  const core = props.core;
  const view = core.view;
  const capability = view.capability;
  const children = [react8.createElement(ConfigHeader, { key: "header" })];
  if (view.error) {
    children.push(
      react8.createElement(
        "div",
        { key: "error", style: { color: "#d33", fontSize: 12, margin: "8px 0" } },
        view.error
      )
    );
  }
  children.push(
    react8.createElement(ConfigSwitch, {
      key: "switch",
      permission: view.permission,
      busy: core.busy,
      installState: props.installState,
      onToggle: props.onToggle
    })
  );
  if (view.permission.allowed && props.missing.length) {
    children.push(
      react8.createElement(ConfigMissingBanner, {
        key: "missing-banner",
        missing: props.missing,
        onInstall: props.onInstall,
        onDisable: props.onDisable
      })
    );
  }
  if (capability) {
    children.push(
      react8.createElement(ConfigCapabilityStatus, {
        key: "capability",
        capability
      })
    );
    children.push(
      react8.createElement(ConfigPrerequisites, {
        key: "prerequisites",
        capability,
        plans: view.plans,
        onInstall: props.onInstall
      })
    );
  }
  children.push(
    react8.createElement(ConfigActions, {
      key: "actions",
      busy: core.busy,
      installState: props.installState,
      onRecheck: core.loadStatus
    })
  );
  children.push(react8.createElement(DnnConfigSection, { key: "dnn" }));
  children.push(react8.createElement(PortConfigSection, { key: "port" }));
  return react8.createElement("div", null, children);
}

// src/surfaces/web/settings/config-page.ts
var react9;
function bindConfigPage(React3) {
  react9 = React3;
}
var PAGE_STYLE = { padding: "4px 0", width: "100%", boxSizing: "border-box" };
var PRE_STYLE = {
  marginTop: 10,
  padding: 8,
  maxHeight: 220,
  overflow: "auto",
  borderRadius: 6,
  background: "rgba(127,127,127,.12)",
  fontSize: 11,
  whiteSpace: "pre-wrap",
  wordBreak: "break-all"
};
function ConfigInstallModal(props) {
  const install = props.install || {};
  const lines = asArray(install.lines);
  return react9.createElement(
    ConfigModalShell,
    null,
    react9.createElement(
      "div",
      { style: { fontWeight: 600, marginBottom: 8 } },
      "\u6B63\u5728\u5B89\u88C5 " + text(install.label || install.planId)
    ),
    react9.createElement(
      "div",
      { style: { color: "var(--dsh-text-secondary, #888)", fontSize: 12 } },
      "\u5B89\u88C5\u547D\u4EE4\u8FD0\u884C\u671F\u95F4\u8BF7\u4FDD\u6301\u6B64\u7A97\u53E3\u6253\u5F00\uFF1B\u5B8C\u6210\u540E\u4F1A\u81EA\u52A8\u91CD\u65B0\u68C0\u6D4B\u4F9D\u8D56\u3002"
    ),
    react9.createElement(
      "pre",
      { style: PRE_STYLE },
      lines.length ? lines.join("\n") : "\u7B49\u5F85\u5B89\u88C5\u547D\u4EE4\u8F93\u51FA\u2026"
    )
  );
}
function ConfigPromptDetails(props) {
  const prompt = props.prompt;
  const children = [];
  if (prompt.detail) {
    children.push(
      react9.createElement(
        "div",
        {
          key: "detail",
          style: { fontSize: 12, color: "var(--dsh-text-secondary, #888)", marginBottom: 8 }
        },
        String(prompt.detail)
      )
    );
  }
  if (prompt.mode === "missing" || prompt.mode === "manual") {
    const labels = [];
    for (const raw of prompt.plans || []) {
      const item = asRecord(raw);
      if (raw)
        labels.push(
          text(item.label || item.id || "") + (item.reason ? "\uFF1A" + text(item.reason) : "")
        );
    }
    children.push(
      react9.createElement(
        "div",
        { key: "list", style: { fontSize: 12, marginBottom: 8 } },
        labels.map((line, index) => react9.createElement("div", { key: "missing-" + index }, line))
      )
    );
  }
  if (prompt.command) {
    children.push(
      react9.createElement(
        "pre",
        {
          key: "command",
          style: {
            margin: "8px 0",
            padding: 8,
            borderRadius: 6,
            background: "rgba(127,127,127,.12)",
            fontSize: 11,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all"
          }
        },
        String(prompt.command)
      )
    );
  }
  const steps = asArray(prompt.steps);
  if (steps.length) {
    children.push(
      react9.createElement(
        "div",
        { key: "steps", style: { fontSize: 12, marginTop: 6 } },
        steps.map((step, index) => {
          const record = asRecord(step);
          return react9.createElement(
            "div",
            { key: "step-" + index, style: { marginTop: 4 } },
            text(record.description) + (record.command ? "\uFF1A" + String(record.command) : "")
          );
        })
      )
    );
  }
  return children;
}
function ConfigPromptActions(props) {
  const prompt = props.prompt;
  const actions = [];
  const plans = prompt.plans || [];
  const firstPlan = plans[0];
  const firstRecord = asRecord(firstPlan);
  if ((prompt.mode === "missing" || prompt.mode === "failed") && firstPlan && firstRecord.supported && firstRecord.oneClick) {
    actions.push(
      react9.createElement(
        ConfigButton,
        {
          key: "install",
          primary: true,
          onClick: () => {
            props.onInstall(firstPlan, prompt.enableAfter === true);
          }
        },
        prompt.mode === "failed" ? "\u91CD\u8BD5\u5B89\u88C5" : prompt.enableAfter === true ? "\u5B89\u88C5\u5E76\u5F00\u542F" : "\u5B89\u88C5"
      )
    );
  }
  if (prompt.mode === "manual") {
    actions.push(
      react9.createElement(
        ConfigButton,
        { key: "recheck", primary: true, onClick: props.onRecheck },
        "\u6211\u5DF2\u5B89\u88C5\uFF0C\u91CD\u65B0\u68C0\u6D4B"
      )
    );
  }
  actions.push(
    react9.createElement(ConfigButton, { key: "cancel", onClick: props.onCancel }, "\u6682\u4E0D\u5B89\u88C5")
  );
  if (props.permission.allowed) {
    actions.push(
      react9.createElement(
        ConfigButton,
        { key: "disable", onClick: props.onDisable },
        "\u5173\u95ED virtual-gui"
      )
    );
  }
  return react9.createElement(
    "div",
    { style: { display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" } },
    actions
  );
}
function ConfigPromptModal(props) {
  return react9.createElement(
    ConfigModalShell,
    null,
    react9.createElement(
      "div",
      { style: { fontWeight: 600, marginBottom: 8 } },
      props.prompt.title || "virtual-gui"
    ),
    react9.createElement(ConfigPromptDetails, { prompt: props.prompt }),
    react9.createElement(ConfigPromptActions, props)
  );
}
function configPageBody(core, missing, installState) {
  return react9.createElement(ConfigBody, {
    core,
    missing,
    installState,
    onToggle: (next) => {
      toggleVirtualGuiPermission(core, next);
    },
    onInstall: (plan, enableAfter) => {
      requestVirtualGuiInstall(core, plan, enableAfter);
    },
    onDisable: () => {
      toggleVirtualGuiPermission(core, false);
    }
  });
}
function BlenderPluginConfigPage() {
  const core = useVirtualGuiConfigCore();
  const installState = core.view.install && core.view.install.state;
  const missing = missingVirtualGuiPlans(core.view.capability, core.view.plans);
  useVirtualGuiInstallPolling(core, installState);
  const body = configPageBody(core, missing, installState);
  if (installState === "installing") {
    return react9.createElement(
      "div",
      { style: PAGE_STYLE },
      body,
      react9.createElement(ConfigInstallModal, { install: core.view.install })
    );
  }
  if (core.prompt) {
    return react9.createElement(
      "div",
      { style: PAGE_STYLE },
      body,
      react9.createElement(ConfigPromptModal, {
        prompt: core.prompt,
        permission: core.view.permission,
        onInstall: (plan, enableAfter) => {
          requestVirtualGuiInstall(core, plan, enableAfter);
        },
        onRecheck: () => {
          recheckVirtualGuiAfterManual(core);
        },
        onCancel: () => {
          core.setPrompt(null);
          core.pendingEnableRef.current = false;
        },
        onDisable: () => {
          core.setPrompt(null);
          toggleVirtualGuiPermission(core, false);
        }
      })
    );
  }
  return react9.createElement("div", { style: PAGE_STYLE }, body);
}
function BlenderPluginConfigPanel(props) {
  if (props && props.view === "summary") return react9.createElement(BlenderPluginConfigSummary);
  return react9.createElement(BlenderPluginConfigPage);
}

// src/surfaces/web/settings/index.ts
function createSettings(deps) {
  bindShell(deps.React);
  bindConfig(deps.React, deps.data);
  bindConfigBody(deps.React, deps.data);
  bindDnnCore(deps.React, deps.data);
  bindDnnFields(deps.React);
  bindDnn(deps.React, deps.data);
  bindDnnModals(deps.React);
  bindPortConfig(deps.React, deps.data);
  bindConfigPage(deps.React);
  return {
    ConfigButton,
    ConfigNotice,
    BlenderPluginConfigSummary,
    ConfigModalShell,
    BlenderPluginConfigPage,
    BlenderPluginConfigPanel,
    DnnConfigSection,
    PortConfigSection
  };
}

// src/surfaces/web/index.ts
function scopedEffect(ctx, scope, fn, label) {
  const effect = asRecord(scope).effect;
  if (typeof effect === "function")
    effect.call(scope, fn, label);
  else ctx.effect?.(fn, label);
}
function wireConnection(w) {
  w.ctx.inject?.(["connection"], (scope) => {
    const rpc = asRecord(asRecord(w.data.serviceOf(scope, "connection")).rpc);
    const call = rpc.call;
    if (typeof call !== "function") return;
    const bound = call;
    w.data.setPresenceRpc(bound);
    scopedEffect(
      w.ctx,
      scope,
      () => () => {
        if (w.data.getPresenceRpc() === bound) w.data.setPresenceRpc(null);
      },
      "dsh-blender-plugin: virtual-gui permission RPC"
    );
  });
}
function wireMentions(w) {
  w.ctx.inject?.(["inputTriggers"], (scope) => {
    const triggers = w.data.serviceOf(scope, "inputTriggers");
    const register = asRecord(triggers).registerSource;
    if (typeof register !== "function") return;
    scopedEffect(
      w.ctx,
      scope,
      () => {
        ;
        register.call(triggers, {
          trigger: "@",
          name: "blender",
          candidates: (_session, req) => w.data.sceneItemCandidates(req),
          onPick: w.data.onPickItem,
          codec: w.data.blenderCodec
        });
      },
      "dsh-blender-plugin: @ blender scene items"
    );
  });
}
function wireSelection(w) {
  w.ctx.slots?.inject?.("conversation.input.dock", () => {
    return w.ctx.slots?.register?.(
      {
        name: "conversation.input.dock",
        id: "blender-selection-bridge",
        order: 90,
        inject: (sessionId) => w.data.sessionFallback(w.ctx, sessionId)
      },
      w.bridge
    );
  });
}
function wirePresence(w) {
  w.ctx.effect?.(() => {
    return w.ctx.sidebarRightTabs?.register({
      id: PRESENCE_PANEL_ID,
      kind: PRESENCE_TAB_KIND,
      priority: "extension",
      title: () => "Blender Presence",
      guide: [
        {
          id: "presence",
          order: 40,
          title: () => "Blender Presence",
          description: () => "\u67E5\u770B\u5DF2\u8FDE\u63A5\u7684 Blender agent \u4E0E\u6700\u8FD1\u89C2\u5BDF\u4F4D\u7F6E",
          icon: w.presence.PresencePanelIcon
        }
      ]
    });
  }, "dsh-blender-plugin: presence right tab type");
  w.ctx.slots?.inject?.("sidebar.right.pane.tab", () => {
    return w.ctx.slots?.register?.(
      { name: "sidebar.right.pane.tab", key: PRESENCE_PANEL_ID },
      w.presence.BlenderPresencePanel
    );
  });
}
function wireSettings(w) {
  w.ctx.slots?.inject?.("plugins.row.config", () => {
    return w.ctx.slots?.register?.(
      { name: "plugins.row.config", key: PLUGIN_ROW_CONFIG_KEY },
      w.settings.BlenderPluginConfigPanel
    );
  });
  w.ctx.slots?.inject?.("settings.section", () => {
    return w.ctx.slots?.register?.(
      { name: "settings.section", id: PLUGIN_CONFIG_ID, order: 60, label: () => "Blender" },
      w.settings.BlenderPluginConfigPanel
    );
  });
}
function wireCommands(w) {
  w.ctx.inject?.(["commandUi"], (scope) => {
    const commandUi = w.data.serviceOf(scope, "commandUi");
    if (typeof asRecord(commandUi).register !== "function") return;
    scopedEffect(
      w.ctx,
      scope,
      () => {
        ;
        asRecord(commandUi).register.call(commandUi, {
          name: "blender-presence",
          label: () => "Blender Presence",
          description: () => "\u67E5\u770B\u5DF2\u8FDE\u63A5\u7684 Blender agent \u4E0E\u6700\u8FD1\u89C2\u5BDF\u4F4D\u7F6E",
          available: () => true,
          ui: { kind: "action", run: () => w.ctx.sidebarRight?.openTab?.(PRESENCE_TAB_KIND) }
        });
      },
      "dsh-blender-plugin: /blender-presence"
    );
  });
}
function wireReset(w) {
  w.ctx.effect?.(() => w.reset, "dsh-blender-plugin: reset apply guard");
}
function attach(w) {
  wireConnection(w);
  wireMentions(w);
  wireSelection(w);
  wirePresence(w);
  wireSettings(w);
  wireCommands(w);
  wireReset(w);
}
function buildSelftest(data, bridge) {
  return {
    getPresenceRpc: data.getPresenceRpc,
    splitRef: data.splitRef,
    onPickItem: data.onPickItem,
    blenderCodec: data.blenderCodec,
    sceneItemCandidates: data.sceneItemCandidates,
    stripTrailingSlashes,
    SELECTION_POLL_MS,
    SELECTION_DRAFT_NAME_LIMIT,
    SUB_DRAFT_INDEX_LIMIT,
    selectionMessageText: data.selectionMessageText,
    subSelectionText: data.subSelectionText,
    applySelectionToDraft: data.applySelectionToDraft,
    notifyError: data.notifyError,
    makeSelectionBridge: bridge,
    PRESENCE_PANEL_ID,
    PRESENCE_TAB_KIND,
    presenceRowsFromState,
    formatPresenceTime,
    missingVirtualGuiPlans,
    virtualGuiCounts,
    ...client_exports
  };
}
function createWebPlugin(React3) {
  const data = createData();
  const presence = createPresence({ React: React3, data, presenceRpc: () => data.getPresenceRpc() });
  const settings = createSettings({ React: React3, data });
  const bridge = createSelectionBridge({ React: React3, data });
  let started = false;
  const reset = () => {
    started = false;
  };
  function apply(ctx) {
    if (started) return;
    started = true;
    attach({ ctx, data, presence, settings, bridge, reset });
  }
  return {
    apply,
    inject: ["slots", "sidebarRight", "sidebarRightTabs"],
    __selftest: buildSelftest(data, bridge)
  };
}

// src/surfaces/web/src/surfaces/web/bundle-entry.ts
var plugin = createWebPlugin(React2);
module.exports = plugin;
    return module.exports;
  },
});
