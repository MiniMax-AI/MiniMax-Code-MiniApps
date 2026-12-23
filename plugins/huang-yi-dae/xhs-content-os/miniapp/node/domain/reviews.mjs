import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { readCase, saveCaseDraftUnlocked } from './cases.mjs';

function reviewPath(projectRoot, caseId) {
  return join(projectRoot, caseId, 'reviews.json');
}

function splitBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let current = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(`|~{3})/.test(line)) inFence = !inFence;
    if (!line.trim() && !inFence) {
      if (current.length) { blocks.push(current.join('\n')); current = []; }
    } else current.push(line);
  }
  if (current.length) blocks.push(current.join('\n'));
  return blocks;
}

async function readReviews(projectRoot, caseId) {
  const data = await readJsonFile(reviewPath(projectRoot, caseId), null);
  return Array.isArray(data?.reviews) ? data.reviews : [];
}

async function writeReviews(projectRoot, caseId, reviews) {
  await mkdir(join(projectRoot, caseId), { recursive: true });
  await writeTextAtomic(reviewPath(projectRoot, caseId), JSON.stringify({ reviews }, null, 2) + '\n');
}

export async function listCaseReviews(projectRoot, caseId) {
  await readCase(projectRoot, caseId);
  return readReviews(projectRoot, caseId);
}

export async function createCaseReview(workspaceRoot, projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || !/^block-\d+$/.test(input.blockId || '')) throw new Error('invalid_review');
  if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) throw new Error('invalid_review');
  if (typeof input.before !== 'string' || typeof input.after !== 'string' || !input.after.trim()) throw new Error('invalid_review');
  if (input.before.length > 2_000_000 || input.after.length > 2_000_000) throw new Error('invalid_review');
  const reason = typeof input.reason === 'string' ? input.reason.slice(0, 2000) : '';
  const blockIndex = Number(input.blockId.slice(6));
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    const blocks = splitBlocks(current.article || '');
    if (current.revision !== input.baseRevision || blocks[blockIndex] !== input.before) throw new Error('review_conflict');
    const reviews = await readReviews(projectRoot, caseId);
    if (reviews.some((review) => review.status === 'pending')) throw new Error('review_pending_exists');
    const review = {
      proposalId: 'review-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      target: { caseId, blockId: input.blockId, blockIndex },
      baseRevision: input.baseRevision,
      before: input.before,
      after: input.after,
      reason,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    reviews.unshift(review);
    await writeReviews(projectRoot, caseId, reviews);
    return review;
  });
}

export async function decideCaseReview(workspaceRoot, projectRoot, caseId, reviewId, decision) {
  if (!['adopt', 'keep'].includes(decision)) throw new Error('invalid_review_decision');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const reviews = await readReviews(projectRoot, caseId);
    const review = reviews.find((entry) => entry.proposalId === reviewId);
    if (!review) throw new Error('review_not_found');
    if (review.status !== 'pending') return review;
    const current = await readCase(projectRoot, caseId);
    const blocks = splitBlocks(current.article || '');
    if (current.revision !== review.baseRevision || blocks[review.target.blockIndex] !== review.before) {
      review.status = 'conflicted';
      review.conflictedAt = new Date().toISOString();
      await writeReviews(projectRoot, caseId, reviews);
      throw new Error('review_conflict');
    }
    if (decision === 'adopt') {
      blocks[review.target.blockIndex] = review.after;
      await saveCaseDraftUnlocked(workspaceRoot, projectRoot, caseId, { content: blocks.join('\n\n'), baseRevision: current.revision });
      review.status = 'adopted';
    } else review.status = 'kept';
    review.decidedAt = new Date().toISOString();
    await writeReviews(projectRoot, caseId, reviews);
    return review;
  });
}
