import { toLf } from './eol.mjs';

const PREFIX = 20;

export function reconcileBlocks(previous, incoming, nextShortNum) {
  const old = previous.map((block) => ({ ...block, used: false }));
  let next = Number.isInteger(nextShortNum) && nextShortNum > 0 ? nextShortNum : 1;
  const out = [];

  for (const block of incoming) {
    const hit = old.find((item) => !item.used && item.hash === block.hash && item.type === block.type);
    if (hit) {
      hit.used = true;
      out.push({ ...block, shortId: hit.shortId, folded: hit.folded === true });
    } else {
      out.push({ ...block, shortId: null, folded: false });
    }
  }

  for (const block of out) {
    if (block.shortId) continue;
    const text = toLf(block.markdown ?? '').slice(0, PREFIX);
    if (text.length < 6) continue;
    const hit = old.find(
      (item) => !item.used && item.type === block.type && toLf(item.markdown ?? '').slice(0, PREFIX) === text,
    );
    if (hit) {
      hit.used = true;
      block.shortId = hit.shortId;
      block.folded = hit.folded === true;
    }
  }

  for (const block of out) {
    if (block.shortId) continue;
    block.shortId = 'b' + next;
    next += 1;
  }

  return { blocks: out, nextShortNum: next };
}
