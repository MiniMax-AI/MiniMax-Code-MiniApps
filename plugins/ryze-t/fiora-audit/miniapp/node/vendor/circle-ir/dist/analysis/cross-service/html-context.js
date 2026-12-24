/**
 * Where a value lands in an HTML string, and whether an escape function
 * covers that place.
 *
 * An escape that replaces `& < >` is enough between tags but not inside a
 * double-quoted attribute, where `"` ends the value. Escaping through the DOM
 * (`d.textContent = s; return d.innerHTML`) is such an escape: serialising a
 * text node escapes `& < >` and no quote. An unquoted attribute ends at
 * whitespace, so entity-escaping `< > & " '` does not keep a value in it
 * either. No HTML escape stops a `javascript:` URL in `href`/`src`: only a
 * fixed leading path or scheme does, or an encoding of `:`
 * (`encodeURIComponent`); a fixed path does not stop a `"` breakout.
 */
import { DYNAMIC } from './paths.js';
import { htmlEscapeCharsOfBody, UNQUOTED_BREAKERS } from '../html-escape-chars.js';
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
export const URL_ATTRS = new Set([
    'href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'data', 'background', 'cite',
    'codebase', 'longdesc', 'manifest', 'ping', 'srcset', 'lowsrc', 'dynsrc', 'icon', 'profile',
    'usemap', 'classid', 'archive', 'srcdoc',
]);
/** The HTML context at the end of `html` (the text before a substituted value). */
export function contextAfter(html) {
    let state = 'text';
    let tag = '';
    let closing = false;
    let attr = '';
    let value = '';
    let rawTag = '';
    const close = () => {
        if (!closing && RAW_TEXT.has(tag)) {
            rawTag = tag;
            return 'raw';
        }
        return 'text';
    };
    for (let i = 0; i < html.length; i++) {
        const c = html[i];
        switch (state) {
            case 'text':
                if (c === '<') {
                    if (html.startsWith('<!--', i)) {
                        state = 'comment';
                        i += 3;
                    }
                    else
                        state = 'tagOpen';
                }
                break;
            case 'tagOpen':
                if (/[a-zA-Z]/.test(c)) {
                    state = 'tagName';
                    tag = c.toLowerCase();
                    closing = false;
                }
                else if (c === '/') {
                    closing = true;
                    tag = '';
                    state = 'tagName';
                }
                else
                    state = 'text';
                break;
            case 'tagName':
                if (/\s/.test(c) || c === '/')
                    state = 'inTag';
                else if (c === '>')
                    state = close();
                else
                    tag += c.toLowerCase();
                break;
            case 'inTag':
                if (c === '>')
                    state = close();
                else if (!/[\s/]/.test(c)) {
                    attr = c.toLowerCase();
                    state = 'attrName';
                }
                break;
            case 'attrName':
                if (c === '=')
                    state = 'beforeValue';
                else if (/\s/.test(c))
                    state = 'afterAttrName';
                else if (c === '>')
                    state = close();
                else if (c === '/')
                    state = 'inTag';
                else
                    attr += c.toLowerCase();
                break;
            case 'afterAttrName':
                if (c === '=')
                    state = 'beforeValue';
                else if (c === '>')
                    state = close();
                else if (!/\s/.test(c)) {
                    attr = c.toLowerCase();
                    state = 'attrName';
                }
                break;
            case 'beforeValue':
                value = '';
                if (c === '"')
                    state = 'dq';
                else if (c === "'")
                    state = 'sq';
                else if (c === '>')
                    state = close();
                else if (!/\s/.test(c)) {
                    state = 'uq';
                    value = c;
                }
                break;
            case 'dq':
                if (c === '"')
                    state = 'inTag';
                else
                    value += c;
                break;
            case 'sq':
                if (c === "'")
                    state = 'inTag';
                else
                    value += c;
                break;
            case 'uq':
                if (/\s/.test(c))
                    state = 'inTag';
                else if (c === '>')
                    state = close();
                else
                    value += c;
                break;
            case 'raw':
                if (c === '<' && html[i + 1] === '/' && html.slice(i + 2, i + 2 + rawTag.length).toLowerCase() === rawTag) {
                    state = 'tagName';
                    closing = true;
                    tag = '';
                    i += 1;
                }
                break;
            case 'comment':
                if (html.startsWith('-->', i)) {
                    state = 'text';
                    i += 2;
                }
                break;
        }
    }
    switch (state) {
        case 'text': return { kind: 'text' };
        case 'raw': return { kind: 'raw', tag: rawTag };
        case 'comment': return { kind: 'comment' };
        case 'beforeValue': return { kind: 'attr', name: attr, quote: '', valuePrefix: '' };
        case 'dq': return { kind: 'attr', name: attr, quote: '"', valuePrefix: value };
        case 'sq': return { kind: 'attr', name: attr, quote: "'", valuePrefix: value };
        case 'uq': return { kind: 'attr', name: attr, quote: '', valuePrefix: value };
        default: return { kind: 'tag' };
    }
}
/**
 * Whether a fixed leading part of a URL stops it being read as a scheme:
 * a path (`/uploads/`), a relative path (`./`), a query or fragment, or an
 * explicit web scheme.
 */
export function pinsScheme(prefix) {
    if (!prefix || prefix.startsWith(DYNAMIC))
        return false;
    if (/^(?:https?:|mailto:|tel:|[\/.?#])/i.test(prefix))
        return true;
    const colon = prefix.indexOf(':');
    const head = colon >= 0 ? prefix.slice(0, colon) : prefix;
    const dyn = head.indexOf(DYNAMIC);
    return /[\/?#]/.test(dyn >= 0 ? head.slice(0, dyn) : head);
}
/**
 * Whether a value escaped by `esc` is safe in `ctx`. `backendPrefix` is the
 * constant text the backend always put before the value.
 */
export function safeIn(ctx, esc, backendPrefix) {
    if (esc?.full)
        return true;
    if (!esc)
        return false;
    switch (ctx.kind) {
        case 'text':
            return esc.chars.has('<') && (!esc.project || esc.chars.has('>'));
        case 'attr': {
            if (ctx.name.startsWith('on') || ctx.name === 'style' || ctx.name === 'srcdoc')
                return false;
            if (esc.project && !['<', '>', '"', "'"].every(c => esc.chars.has(c)))
                return false;
            if (ctx.quote === '"' && !esc.chars.has('"'))
                return false;
            if (ctx.quote === "'" && !esc.chars.has("'"))
                return false;
            if (ctx.quote === '' && !coversUnquoted(esc.chars))
                return false;
            if (URL_ATTRS.has(ctx.name)) {
                return esc.urlSafe || pinsScheme(ctx.valuePrefix) || (ctx.valuePrefix === '' && pinsScheme(backendPrefix));
            }
            return true;
        }
        default:
            return false;
    }
}
/** Whether an escape replacing `chars` keeps a value inside an unquoted attribute. */
export function coversUnquoted(chars) {
    return UNQUOTED_BREAKERS.every(c => chars.has(c));
}
/** A short description of `ctx` for a finding's path. */
export function describeContext(ctx) {
    switch (ctx.kind) {
        case 'text': return 'element content';
        case 'attr': return `${ctx.quote ? 'quoted ' : 'unquoted '}${ctx.name} attribute`;
        case 'raw': return `<${ctx.tag}> content`;
        case 'comment': return 'an HTML comment';
        default: return 'a tag';
    }
}
const ALL_HTML = new Set(['&', '<', '>', '"', "'"]);
/** Escapes and sanitisers from libraries, by callee name. */
export function knownEscape(callee) {
    const name = callee.replace(/^window\./, '');
    if (/^(?:DOMPurify|purify)\.sanitize$|^sanitizeHtml$|^sanitize$|^xss$|^filterXSS$/.test(name)) {
        return { chars: ALL_HTML, urlSafe: true, full: true, name };
    }
    if (/^(?:_|lodash|he|validator|escapeHtml|escape_html|Handlebars\.Utils)\.(?:escape|encode|escapeExpression)$/.test(name)) {
        return { chars: ALL_HTML, urlSafe: false, name };
    }
    if (name === 'encodeURIComponent') {
        return { chars: new Set(['<', '>', '"', '&', ' ', '\t', '\n', '\r', '\f', '`', ':', '/', '?', '#', '=']), urlSafe: true, name };
    }
    if (name === 'encodeURI')
        return { chars: new Set(['<', '>', '"', ' ']), urlSafe: false, name };
    return undefined;
}
/**
 * The escape a function written in the project is, from its body: the
 * characters its `replace` calls (a global regex tested on each character, or
 * `replaceAll` with one character) or a DOM text escape neutralise, judged by
 * the same rules as the per-file check (`htmlEscapeCharsOfBody`,
 * js-html-escape-helper.ts). Entity-encoding `:` does not keep a value from
 * naming a scheme in an attribute (the parser decodes it first), so such a
 * helper is never URL-safe; one that hands the value to
 * `encodeURIComponent` is that library call.
 */
export function escapeFromBody(name, body) {
    const judged = htmlEscapeCharsOfBody(body);
    if (/\bencodeURIComponent\s*\(/.test(body)) {
        const chars = new Set(judged ?? []);
        for (const c of ['<', '>', '"', '&', ' ', '\t', '\n', '\r', '\f', '`', '=', ':', '/'])
            chars.add(c);
        return { chars, urlSafe: true, name };
    }
    if (!judged || judged.size === 0)
        return undefined;
    return { chars: judged, urlSafe: false, name, project: true };
}
//# sourceMappingURL=html-context.js.map