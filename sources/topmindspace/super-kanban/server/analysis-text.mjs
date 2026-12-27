// A Cookie header may contain several independently sensitive values. Handle
// the complete list before the assignment filter consumes its first pair.
const COOKIE_PAIR = /[^\s;="'<>]+=(?:"[^"\r\n]*(?:"|$)|[^\s;"']*)/;
const COOKIE_HEADER = new RegExp(
  /(\b(?:set-)?cookie[ \t]*[:=][ \t]*)/.source + COOKIE_PAIR.source + "(?:;[ \\t]*" + COOKIE_PAIR.source + ")*",
  "gim",
);

// JSON inside a log message can be escaped once more than regular JSON.
// Match the suffix of camelCase, snake_case and hyphenated field names.
// Anchor the start of the identifier so long unknown names are scanned once.
const SECRET_NAME = /[a-z0-9_-]*(?:api[ _-]?key|private[ _-]?key|token|password|passwd|secret(?:[_-]?key)?|access[_-]?key(?:[_-]?id)?|authorization|cookie)/;
const SECRET_FIELD = new RegExp(
  String.raw`((?:(?<![\w-])${SECRET_NAME.source}|密码|口令|密钥|私钥|令牌|凭证)(?:\\?["'])?\s*[:=：]\s*)`,
);
const SECRET_VALUE = /(?:\\"(?:\\\\\\"|[^"\n])*(?:"|$)|"(?:\\.|[^"\\\n])*(?:"|\\?$)|'(?:\\.|[^'\\\n])*(?:'|\\?$)|[^\s,;&}"']+)/;
const SECRET_ASSIGNMENT = new RegExp(SECRET_FIELD.source + SECRET_VALUE.source, "gim");

const SECRET_OPTION = new RegExp(
  String.raw`(?<![\w-])(--${SECRET_NAME.source}(?:[ \t]*=[ \t]*|[ \t]+))` + /(?:"(?:\\.|[^"\\\n])*(?:"|\\?$)|'(?:\\.|[^'\\\n])*(?:'|\\?$)|[^\s;]+)/.source, "gim",
);

// Compare model-generated labels as displayed prose, without fuzzy matching
// subjects or folding case in paths, URLs, addresses and code references.
export function analysisLabelKey(value) {
  const text = String(value || "").normalize().replace(/[\u200b\u2060\ufeff]/g, "").replace(/\s+/g, " ")
    .trim().replace(/[。.!！]+$/, "").trim();
  return /[\\/@\x60]|\.\w/.test(text) ? text : text.toLowerCase();
}

// Outbound model context. Keep the original session and local evidence
// intact. Mask before clipping so a length limit cannot split a credential.
export function analysisText(value) {
  return String(value ?? "")
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, "[…]")
    .replace(COOKIE_HEADER, "$1[…]")
    .replace(/(\bauthorization[ \t]*[:=][ \t]*)digest[ \t]+[^\r\n']+/gi, "$1[…]")
    .replace(/((?:^|\s)(?:-u|--user)(?:[ \t]+|=))(?:"[^\r\n"]*:[^\r\n"]*(?:"|$)|'[^\r\n']*:[^\r\n']*(?:'|$)|[^\s:"']+:[^\s]+)/gm, "$1[…]")
    .replace(/(\bauthorization[ \t]*[:=][ \t]*)(?:token|api[-_]?key|bearer|basic)[ \t]+[^\s;"']+/gi, "$1[…]")
    .replace(/(\b(?:Bearer|Basic)[ \t]+)[\w.+/=_~-]+/gi, "$1[…]")
    .replace(SECRET_OPTION, "$1[…]")
    .replace(SECRET_ASSIGNMENT, "$1[…]")
    .replace(/([?&](?:(?:x-amz-|x-goog-)?(?:signature|credential)|sig|key)=)[^\s&#"']+/gi, "$1[…]")
    .replace(/(\b[a-z][a-z0-9+.-]{0,31}:\/\/)(?:[^/:?#\s@]*:[^/\s]*|[^/?#\s]+)@/gi, "$1[…]@")
    .replace(/\b(?:A(?:KI|SI)A[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[\w-]{5,}\.[\w-]+\.[\w-]+|sk-[\w-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|github_pat_[\w]{12,}|xox[baprs]-[\w-]{12,})/g, "[…]");
}
