// Zero in the byte mask always means public text. Keep the same offsets for
// plain text, labelled output and all three readings of the OCR words.
const names = {
  custom: '自定义', email: '邮箱', mobile: '手机号', ip: 'IPv4', path: '路径',
  token: '令牌', key: '密钥', privateKey: '私钥', password: '密码', basic: '凭据',
  cookie: 'Cookie', signature: '签名', account: '账号', code: '验证码', address: '地址',
};
export const labels = ['', ...Object.values(names)];
export const type = Object.fromEntries(Object.keys(names).map((key, i) => [key, i + 1]));

const database = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|mssql|sqlserver):\/\/[^\s"'`<>]+/gi;
const userInfo = /:\/\/([^\s:/?#@]*):([^\s/?#]*)@/d;
const dbUser = /[?&;](?:user(?:name)?|uid)=([^&#;\s]+)/gid;
const signature = /[?&](?:(?:x-(?:amz|goog)-)?signature|sig|sign)=([^&\s#"'`<>，。；]+)/gid;
const cookie = /\b(set-cookie|cookie)["']?[ \t]*[:：=][ \t]*["']?/gi;
const pair = /[\w!#$%&'*+.^`|~-]+[ \t]*=[ \t]*(?:"((?:\\.|[^"\\])*)"?|'((?:\\.|[^'\\])*)'?|([^\s;,"']*))[ \t]*(;[ \t]*)?/dy;

function markHeadersAndUrls(line, base, mask, cookiePaths) {
  for (const match of line.matchAll(database)) {
    const start = base + match.index;
    const auth = userInfo.exec(match[0]);
    if (auth) {
      const [, [a, b], [c, d]] = auth.indices;
      mask.fill(type.account, start + a, start + b);
      mask.fill(type.password, start + c, start + d);
    }
    for (const user of match[0].matchAll(dbUser)) {
      const [a, b] = user.indices[1];
      mask.fill(type.account, start + a, start + b);
    }
  }
  for (const match of line.matchAll(signature)) {
    const [a, b] = match.indices[1];
    mask.fill(type.signature, base + a, base + b);
  }
  // Cookie carries a list of values. In Set-Cookie only the first pair is
  // a cookie, and the remaining pairs are attributes such as SameSite.
  cookie.lastIndex = 0;
  let header, setCookie = false;
  while ((header = cookie.exec(line))) {
    const singlePair = /^set-/i.test(header[1]);
    setCookie ||= singlePair;
    pair.lastIndex = cookie.lastIndex;
    let item;
    while ((item = pair.exec(line))) {
      const [, double, single, bare] = item.indices;
      const [a, b] = double ?? single ?? bare;
      mask.fill(type.cookie, base + a, base + b);
      cookie.lastIndex = pair.lastIndex;
      if (!item[4] || singlePair) break;
    }
  }
  if (setCookie) {
    for (const attr of line.matchAll(/;[ \t]*path[ \t]*=[ \t]*(?=\/)/gi)) {
      cookiePaths.add(base + attr.index + attr[0].length);
    }
  }
}

// Match the key independently of its value. A sentence ending in a key can
// introduce a value on the next physical line. Never let whitespace consume LF.
const field = /(?<![\w-])(?:(?:[\w-]{1,64}[_-])?(?:(?:api|private|access)[ _-]?key(?:[_-]?id)?|(?:access|auth|refresh|id|session)?[ _-]?t[o0]ken|(?:client[_-]?)?secret(?:[_-]?key)?|passw[o0]rd|passwd|passphrase|pwd)|bearer|authorization["']?[ \t]*[:：=][ \t]*["']?basic)(?![\w-])|密码|口令|密钥|令牌|验证码|收货地址|账[号户]|帐号/gi;
const delimiter = /["'”]?[ \t]*[:=：＝]|[ \t]*$/y;
const noisyDelimiter = /["'”]?[ \t]*[:=：＝;；。·，、|.]|[ \t]*$/y;
const chineseDelimiter = /["'”]?[ \t]*(?:[是为][:：]?|[:=：＝])|[ \t]*$/y;
const authSpace = /[ \t]+|$/y;
const value = /"((?:\\.|[^"\\])*)"?|'((?:\\.|[^'\\])*)'?|([^\s"'`,;&<>\[\]{}()，。；、！]+)/dy;
const queryValue = /[^\s&#"'`,;<>\[\]{}()，。；、！]+/y;
const password = /(?:[^\s"'`,;&<>\[\]{}，。；、！]|&(?![\w.-]+=))+/y;
const code = /(?:\d[ -]?){3,7}\d(?!\w)/y;
const address = /[^\t,;，。；]+?(?= [\p{L}\d_-]{1,24} *[:：=]|[\t,;，。；]|$)/uy;
const spaces = /[ \t]*/y;

function fieldType(key) {
  if (/密码|口令|pass(?:w[o0]rd|wd|phrase)|pwd/i.test(key)) return type.password;
  if (/验证码/.test(key)) return type.code;
  if (/收货地址/.test(key)) return type.address;
  if (/账[号户]|帐号/.test(key)) return type.account;
  if (/basic$/i.test(key)) return type.basic;
  if (/key|密钥/i.test(key)) return type.key;
  return type.token;
}

function markFields(line, base, mask, ocr) {
  let last;
  field.lastIndex = 0;
  let key;
  while ((key = field.exec(line))) {
    let separator = ocr ? noisyDelimiter : delimiter;
    if (/^(?:bearer|authorization)/i.test(key[0])) separator = authSpace;
    if (/^\p{Script=Han}/u.test(key[0])) separator = chineseDelimiter;
    separator.lastIndex = field.lastIndex;
    if (!separator.exec(line)) continue;
    const kind = fieldType(key[0]);
    spaces.lastIndex = separator.lastIndex;
    spaces.exec(line);
    const start = spaces.lastIndex;
    if (start === line.length) return { kind, start };
    last = undefined;
    const query = key.index > 0 && /[?&]/.test(line[key.index - 1]);
    const reader = /["']/.test(line[start]) ? value : query ? queryValue : kind === type.password ? password : value;
    reader.lastIndex = start;
    const found = reader.exec(line);
    if (!found) continue;
    const [, double, single, bare] = found.indices ?? [];
    let [a, b] = double ?? single ?? bare ?? [start, reader.lastIndex];
    field.lastIndex = reader.lastIndex;
    if (bare && kind === type.code) {
      code.lastIndex = start;
      if (code.exec(line)) b = code.lastIndex;
    } else if (bare && kind === type.address) {
      address.lastIndex = start;
      b = start + address.exec(line)[0].trimEnd().length;
    } else if (!query && !double && !single && kind !== type.account && mask[base + a] !== type.cookie) {
      last = { kind, start, end: b };
    }
    field.lastIndex = Math.max(field.lastIndex, b);
    if (mask[base + a] !== type.cookie) mask.fill(kind, base + a, base + b);
  }
  return last;
}

// A fragment is one row of an opaque value, possibly copied with spaces or
// broken up by OCR. Keep offsets in the original row, never in the joined text.
const part = /[\w.+/~!@#$%*|^-]+={0,2}|={1,2}/y;
const ocrGap = /[ \t。·，；、]*/y;
const ordinary = /^(?:ok|done|end|next|status|trace|info|warn|error|debug|failed|success|true|false|null|ready|log|http|normal|after|before|result)$/i;
const timestamp = /^[ \t]*(?:\d{4}[-/]\d\d[-/]\d\d(?:[T ]|$)|\d\d:\d\d:\d\d)/;
const logField = /^[ \t]*(?:(?:错误码|状态码|请求号|请求标识|追踪号|trace[ _-]?id|request[ _-]?id|error[ _-]?code|status)\s*[:：=]|\p{Script=Han}{1,24}\s*[:：=]\s*\d+\s*$)/iu;

function fragment(line, from, ocr) {
  const lead = ocr ? /^[ \t\p{Script=Han}，。：；、（）【】]+/u : /^[ \t]+/;
  const start = from + (line.slice(from).match(lead)?.[0].length ?? 0);
  let pos = start, end = start, compact = '', firstLength = 0;
  const gap = ocr ? ocrGap : spaces;
  while (pos < line.length) {
    part.lastIndex = pos;
    const piece = part.exec(line)?.[0];
    if (!piece || ordinary.test(piece)) break;
    const after = part.lastIndex;
    gap.lastIndex = after;
    gap.exec(line);
    // Do not continue across an assignment (trace_id=..., status : ...).
    if (/[:=：]/.test(line[gap.lastIndex] ?? '') || (piece.endsWith('=') && after < line.length && !/\s/.test(line[after]))) break;
    if (!compact) firstLength = piece.length;
    else if (line[end - 1] !== '.' && /^[A-Z]?[a-z]+$/.test(piece)
        && (piece.length !== firstLength || firstLength > 8)) break;
    else if (compact.length === firstLength && piece.length !== firstLength && /^\d+$/.test(piece) && /^[a-z]+$/i.test(compact)) break;
    compact += piece;
    end = after;
    pos = gap.lastIndex;
  }
  if (!compact || /^[1-5]\d\d$/.test(compact)) return;
  const complete = (ocr ? /^[ \t\p{Script=Han}，。：；、（）【】]*$/u : /^[ \t]*$/).test(line.slice(end));
  const letters = /[a-z]/i.test(compact);
  const mixed = letters && /\d/.test(compact);
  const encoded = /[a-z]/.test(compact) && /[A-Z].*[A-Z]/.test(compact);
  const jwt = /^eyJ[\w-]+/.test(compact);
  const long = firstLength >= 12 && ((compact.length >= 24 && /[a-z]{6}/i.test(compact)) || /^[A-Z]{16,}$/.test(compact));
  const strong = long || (compact.length >= 12 && (mixed || encoded) && /[a-z](?:[^a-z]*[a-z]){2}/i.test(compact));
  return { start, end, complete, mixed, encoded, jwt, strong, compact };
}

// A key introduces one suspicious value. Without a key, defer masking the
// first dense row until a following row corroborates it. Never rescan a run
// for every new row; each byte is filled at most once by the continuation pass.
function markLine(line, base, mask, previous, ocr) {
  if (!previous && line.length < 2) return;
  const key = markFields(line, base, mask, ocr);
  if (!key && (logField.test(line) || timestamp.test(line))) return;
  if (key?.start === line.length) return { kind: key.kind, waiting: true };
  // The space-free fallback can turn a whole ordinary sentence into a long
  // atom. Use it for split keys, not to invent unlabelled wrapped strings.
  if (ocr === 'compact' && !key && !previous) return;
  if (key) previous = undefined;
  if (previous?.waiting) {
    const start = line.search(/\S/);
    if (start < 0) return;
    if (/["']/.test(line[start])) {
      value.lastIndex = start;
      const [, double, single] = value.exec(line).indices;
      const [a, b] = double ?? single;
      if (!/^\s*[:=：]/.test(line.slice(value.lastIndex))) mask.fill(previous.kind, base + a, base + b);
      return;
    }
    if (previous.kind === type.password) {
      password.lastIndex = start;
      const secret = password.exec(line)?.[0];
      if (secret && !/^[\w.-]+[:=]./.test(secret) && /[!@#$%^&*()~+|]/.test(secret) && /[a-z\d]/i.test(secret)) {
        mask.fill(type.password, base + start, base + password.lastIndex);
      }
    }
  }
  const piece = fragment(line, key?.start ?? 0, ocr);
  if (!piece || (!ocr && key && piece.end < key.end)) return;
  const { compact, mixed, encoded, strong, jwt, complete } = piece;
  const length = compact.length;
  const start = base + piece.start, end = base + piece.end;
  const kind = key?.kind ?? previous?.kind ?? type.token;
  const dotted = /^[\w-]+\.[\w-]+\.[\w-]+={0,2}$/.test(compact);
  const fullJwt = jwt && dotted;
  const suspicious = mixed || encoded || strong || jwt || dotted || /[~!@#$%*|+/_-]/.test(compact);
  // The final piece can have prose or a new field after it. Never carry that
  // state into another row unless this piece occupied the whole line.
  const endsValue = complete || (suspicious && /[ \t,;，。；、]/.test(line[piece.end] ?? ''));
  const afterKey = previous?.waiting && endsValue && (suspicious || /^\d{4,}$/.test(compact));
  const tail = (length <= 4 && (previous?.size >= 16 || previous?.jwt)) || (previous?.size >= 24 && length <= 6);
  const continued = previous && !previous.waiting && endsValue &&
    (strong || (previous.confirmed && (suspicious || tail || (length >= 12 && ocr !== 'compact'))) ||
     (previous.jwt && (suspicious || compact.includes('.') || length >= 8)) ||
     (previous.size >= 24 && (suspicious || tail)));
  const confirmed = afterKey || fullJwt || (key && (strong || jwt || (mixed && complete && length >= 8) || end === base + key.end)) ||
    (continued && (previous.confirmed || previous.jwt || previous.size + length >= 24));
  if (confirmed) {
    if (continued) {
      if (!previous.confirmed) mask.fill(kind, previous.start, previous.end);
      if (!ocr) mask.fill(kind, previous.end, start);
    }
    mask.fill(kind, start, end);
  }
  if (!complete || (!strong && !jwt && !confirmed) || (continued && tail && !compact.includes('.'))) return;
  if (!suspicious && length < 10 && !continued) return;
  return {
    kind, start: continued && !confirmed ? previous.start : start, end,
    size: length + (continued ? previous.size : 0), confirmed,
    jwt: jwt || (continued && previous.jwt),
  };
}

export function markCredentials(text, mask, ocr) {
  const cookiePaths = new Set();
  let next, previous;
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const base = match.index;
    if (match[0].length >= 5) markHeadersAndUrls(match[0], base, mask, cookiePaths);
    previous = markLine(match[0], base, mask, next === base ? previous : undefined, ocr);
    next = base + match[0].length;
    next += text[next] === '\r' && text[next + 1] === '\n' ? 2 : 1;
  }
  return cookiePaths;
}
