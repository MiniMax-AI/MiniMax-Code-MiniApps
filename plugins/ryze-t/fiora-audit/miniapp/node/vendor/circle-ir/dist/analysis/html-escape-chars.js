/**
 * What a JS/TS escape helper's body neutralises, judged one way for the
 * per-file check (js-html-escape-helper.ts) and the project-level route
 * analysis (cross-service/html-context.ts).
 *
 * A `.replace` / `.replaceAll` call covers a character when its pattern
 * matches that character on its own and it replaces every occurrence: a
 * regex with the `g` flag, tested on the character (so `[^<]` does not cover
 * `<`, and `[^\w]` covers every quote), or `replaceAll` with that one
 * character. Escaping through the DOM (`d.textContent = s; return
 * d.innerHTML`, or a text node appended to an element whose `innerHTML` is
 * read back) covers `& < >` and no quote. A body that calls an escape or
 * sanitiser library is not judged here.
 */
/**
 * The characters an unquoted attribute value ends at, or that are parse
 * errors there: whitespace and `>` (HTML spec, attribute value (unquoted)
 * state; the input stream turns CR into LF), so `x onerror=alert(1)` breaks
 * out of `alt=${v}`; `=` and `` ` `` are the parse-error characters OWASP
 * lists with them.
 */
export const UNQUOTED_BREAKERS = [' ', '\t', '\n', '\r', '\f', '>', '=', '`'];
export const QUOTED_CHARS = ['<', '>', '"', "'"];
export const ALL_CHARS = [...new Set([...QUOTED_CHARS, ...UNQUOTED_BREAKERS])];
/**
 * Escaping through the DOM: the value is set as text (`.textContent =`,
 * `.innerText =`, `createTextNode(`) and the element's `innerHTML` is read back.
 */
const DOM_TEXT_WRITE = /\.(?:textContent|innerText)\s*=(?!=)|\bcreateTextNode\s*\(/;
const DOM_HTML_READ = /\.innerHTML\b(?!\s*=[^=])/;
const LIBRARY_CALL = /\b(?:DOMPurify|purify|sanitizeHtml|xss|filterXSS|he|entities|validator|escapeHtml|htmlEscape|lodash|_)\s*[.(]/;
/**
 * The characters a replace call is tested for: those the verdicts below use,
 * and `&`, `:` and `/`, which the project-level route analysis reports too.
 */
const TESTED_CHARS = [...new Set(['&', ...ALL_CHARS, ':', '/'])];
/** The markup, quote, whitespace and URL characters that the replace calls in `body` neutralise. */
function coveredChars(body) {
    const covered = new Set();
    let calls = 0;
    const regexCall = /\.replace(All)?\s*\(\s*\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+)\/([a-z]*)\s*,/g;
    for (const m of body.matchAll(regexCall)) {
        calls++;
        const flags = m[3] ?? '';
        if (!flags.includes('g'))
            continue;
        let re;
        try {
            re = new RegExp(m[2], flags.replace(/[gy]/g, ''));
        }
        catch {
            continue;
        }
        for (const c of TESTED_CHARS) {
            if (re.test(c))
                covered.add(c);
        }
    }
    const stringCall = /\.replace(All)?\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2\s*,/g;
    for (const m of body.matchAll(stringCall)) {
        calls++;
        const text = (m[3] ?? '').replace(/\\(.)/g, '$1');
        if (m[1] === 'All' && text.length === 1)
            covered.add(text);
    }
    return calls > 0 ? covered : null;
}
/**
 * The characters a helper's body neutralises (see the module comment), or
 * null when the body cannot be judged: it calls a library, or it has neither
 * a replace call nor a DOM escape. This is the one judgement of an escape
 * helper; the project-level route analysis reads helpers through it too
 * (cross-service/html-context.ts).
 */
export function htmlEscapeCharsOfBody(body) {
    if (LIBRARY_CALL.test(body))
        return null;
    const replaced = coveredChars(body);
    const viaDom = DOM_TEXT_WRITE.test(body) && DOM_HTML_READ.test(body);
    if (replaced === null && !viaDom)
        return null;
    const covered = replaced ?? new Set();
    if (viaDom) {
        // Serialising a text node escapes `& < >` and no quote.
        covered.add('&');
        covered.add('<');
        covered.add('>');
    }
    return covered;
}
//# sourceMappingURL=html-escape-chars.js.map