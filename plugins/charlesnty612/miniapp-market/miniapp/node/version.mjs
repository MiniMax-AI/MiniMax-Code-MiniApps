const VERSION_PATTERN = /^[vV]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const NUMERIC_IDENTIFIER = /^[0-9]+$/u;

/**
 * Checks for a complete SemVer 2.0 version, accepting an optional leading `v` or `V`.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isValidVersion(value) {
  if (typeof value !== 'string') return false;
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) return false;
  const identifiers = match[1]?.split('.') ?? [];
  return identifiers.every(identifier => !/^0[0-9]+$/u.test(identifier));
}

/** @param {unknown} value */
function parseVersionParts(value) {
  const text = (typeof value === 'string' ? value : String(value ?? '')).trim().replace(/^[vV]/u, '');
  const buildIndex = text.indexOf('+');
  const withoutBuild = buildIndex === -1 ? text : text.slice(0, buildIndex);
  const preIndex = withoutBuild.indexOf('-');
  const coreText = preIndex === -1 ? withoutBuild : withoutBuild.slice(0, preIndex);
  const preText = preIndex === -1 ? '' : withoutBuild.slice(preIndex + 1);
  const [major = '', minor = '', patch = ''] = coreText.split('.');
  return {
    core: [major, minor, patch].map(part => NUMERIC_IDENTIFIER.test(part) ? normalizeDigits(part) : '0'),
    pre: preText ? preText.split('.') : [],
  };
}

/** @param {string} digits */
function normalizeDigits(digits) {
  return digits.replace(/^0+(?=[0-9])/u, '');
}

/**
 * @param {number | string} left
 * @param {number | string} right
 * @returns {-1|0|1}
 */
function compare(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * @param {string} left
 * @param {string} right
 */
function compareNumeric(left, right) {
  return compare(left.length, right.length) || compare(left, right);
}

/**
 * @param {string} left
 * @param {string} right
 */
function comparePreReleaseIdentifier(left, right) {
  const leftNumeric = NUMERIC_IDENTIFIER.test(left);
  const rightNumeric = NUMERIC_IDENTIFIER.test(right);
  if (leftNumeric && rightNumeric) return compareNumeric(normalizeDigits(left), normalizeDigits(right));
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return compare(left, right);
}

/**
 * Compares two versions. Call isValidVersion first when comparing untrusted manifest values.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {-1|0|1}
 */
export function compareSemver(a, b) {
  const left = parseVersionParts(a);
  const right = parseVersionParts(b);
  for (const [index, part] of left.core.entries()) {
    const verdict = compareNumeric(part, right.core[index]);
    if (verdict) return verdict;
  }

  if (left.pre.length === 0 || right.pre.length === 0) {
    return compare(right.pre.length, left.pre.length);
  }
  const shared = Math.min(left.pre.length, right.pre.length);
  for (let index = 0; index < shared; index += 1) {
    const verdict = comparePreReleaseIdentifier(left.pre[index], right.pre[index]);
    if (verdict) return verdict;
  }
  return compare(left.pre.length, right.pre.length);
}
