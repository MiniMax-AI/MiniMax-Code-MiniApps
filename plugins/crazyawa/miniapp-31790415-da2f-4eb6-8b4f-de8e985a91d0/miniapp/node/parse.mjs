/**
 * Numbered-content parsing and review-target resolution.
 * Shared by the import route, the parse preview route and the target lookup route.
 */

const CIRCLED_CHARS =
  '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟';

const CIRCLED_INDEX = new Map();
for (let i = 0; i < CIRCLED_CHARS.length; i += 1) CIRCLED_INDEX.set(CIRCLED_CHARS[i], i + 1);

const CIRCLED = '①-⑳㉑-㉟';

function detectMarker(line) {
  let m = new RegExp('^\\s*([\\u2460-\\u2473\\u3251-\\u325f])\\s*[.．、:：)）]?\\s*(.*)$').exec(line);
  if (m) return { number: m[1], numeric: CIRCLED_INDEX.get(m[1]) ?? null, rest: m[2].trim() };

  m = /^\s*[（(]\s*(\d{1,3})\s*[）)]\s*[.．、:：]?\s*(.*)$/.exec(line);
  if (m) return { number: m[1], numeric: Number(m[1]), rest: m[2].trim() };

  m = /^\s*(\d{1,2})\s*[.．、)）:：]\s*(.*)$/.exec(line);
  if (m) return { number: m[1], numeric: Number(m[1]), rest: m[2].trim() };

  return null;
}

function splitLines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
}

/**
 * Parse pasted content into numbered entries.
 * Supports circled numbers (①…㉟), parenthesised numbers (1) (1) and plain numbers (1. / 1、 / 1)).
 * Lines inside fenced code blocks never start an entry.
 */
export function parseNumberedText(text) {
  const lines = splitLines(text);
  const candidates = [];
  let inFence = false;

  lines.forEach((line, index) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const marker = detectMarker(line);
    if (marker) candidates.push({ index, ...marker });
  });

  const accepted = [];
  let expected = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    const next = candidates[i + 1];
    if (expected === null) {
      accepted.push(cand);
      expected = (cand.numeric ?? 0) + 1;
      continue;
    }
    if (cand.numeric === expected) {
      accepted.push(cand);
      expected = cand.numeric + 1;
      continue;
    }
    if (cand.numeric < expected) {
      // A restarted list (1,2,3 then 1,2,3) is only accepted when it stays consecutive.
      if (next && next.numeric === cand.numeric + 1) {
        accepted.push(cand);
        expected = cand.numeric + 1;
      }
      continue;
    }
    // A gap in numbering is accepted only when the following entries continue the new run.
    if (next && next.numeric === cand.numeric + 1) {
      accepted.push(cand);
      expected = cand.numeric + 1;
    }
  }

  const items = [];
  const preamble = lines.slice(0, accepted.length ? accepted[0].index : lines.length).join('\n').trim();
  if (preamble) {
    const [head, ...tail] = preamble.split('\n');
    items.push({ number: '·', numeric: null, title: head.trim(), body: tail.join('\n').trim() });
  }

  accepted.forEach((cand, position) => {
    const end = position + 1 < accepted.length ? accepted[position + 1].index : lines.length;
    const tail = lines.slice(cand.index + 1, end).join('\n').trim();
    const title = cand.rest || tail.split('\n').find((l) => l.trim()) || '';
    const body = cand.rest ? tail : tail.split('\n').slice(1).join('\n').trim();
    items.push({
      number: cand.number,
      numeric: cand.numeric,
      title: title.slice(0, 120),
      body,
    });
  });

  return { items };
}

/** Turn "④", "4", "第4条" into a number; returns null when the token is not a number. */
export function normalizeNumber(token) {
  const cleaned = String(token ?? '').trim().replace(/[.．、)）:：]+$/, '');
  if (!cleaned) return null;
  if (CIRCLED_INDEX.has(cleaned)) return CIRCLED_INDEX.get(cleaned);
  const plain = /^(\d{1,3})$/.exec(cleaned);
  if (plain) return Number(plain[1]);
  const cn = /^第\s*(\d{1,3})\s*条?$/.exec(cleaned);
  if (cn) return Number(cn[1]);
  return null;
}

/** Split "④, 7" or "④ ⑦" into number tokens. */
export function parseTargetTokens(targetText) {
  return String(targetText ?? '')
    .split(/[\s,，、;；]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((token) => ({ token, numeric: normalizeNumber(token) }))
    .filter((entry) => entry.numeric !== null);
}

/**
 * Resolve review targets such as "④" against the current entries.
 * Matching order: an entry carrying that number, then the entry at that position.
 */
export function resolveTargets(items, targetText) {
  const tokens = parseTargetTokens(targetText);
  const matches = [];
  for (const entry of tokens) {
    let item = items.find((candidate) => candidate.numeric === entry.numeric) ?? null;
    let matchedBy = 'number';
    if (!item && entry.numeric >= 1 && entry.numeric <= items.length) {
      item = items[entry.numeric - 1];
      matchedBy = 'position';
    }
    matches.push({
      token: entry.token,
      numeric: entry.numeric,
      matchedBy: item ? matchedBy : 'none',
      itemId: item ? item.id : null,
      number: item ? item.number : null,
      title: item ? item.title : null,
    });
  }
  return matches;
}
