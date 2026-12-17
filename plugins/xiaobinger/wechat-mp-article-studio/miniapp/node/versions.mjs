// @ts-check

/**
 * One version of an article, and what a new version inherits.
 *
 * A new version is a copy of the one before it, and a copy that shares an
 * object with its parent is not a version: writing to the copy writes to the
 * parent as well. The hand-written prompts and the last render failures are
 * therefore copied into the new version, so editing or resetting a prompt on
 * v2 can no longer change what v1 says — and `cloneRecords` is what the routes
 * use before they write, so a version created earlier in the same session
 * cannot leak either.
 */

/**
 * A per-slot record map of its own: the map and every record in it are new
 * objects, and anything that is not a plain record is kept as it is.
 *
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
export function cloneRecords(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  /** @type {Record<string, any>} */
  const copy = {};
  for (const [key, record] of Object.entries(value)) {
    copy[key] = record && typeof record === 'object' && !Array.isArray(record) ? { ...record } : record;
  }
  return copy;
}

/**
 * The next version of a draft after its body changed.
 *
 * The parent's own fields are copied, and the two per-slot maps are copied
 * rather than shared. The rendered images are still inherited by reference,
 * which is what 「配图继承自 vN」 means; nothing here writes to them.
 *
 * @param {any} draft
 * @param {any} patch
 * @param {string} source
 * @param {string} id
 * @param {string} now
 * @returns {any}
 */
export function nextVersion(draft, patch, source, id, now) {
  return {
    ...draft,
    id,
    version: Number(draft.version ?? 0) + 1,
    title: patch.title ?? draft.title,
    body: patch.body,
    status: 'draft',
    publish: null,
    createdAt: now,
    updatedAt: now,
    versionSource: source,
    assetsInheritedFrom: draft.version,
    promptOverrides: cloneRecords(draft.promptOverrides),
    renderFailures: cloneRecords(draft.renderFailures),
  };
}
