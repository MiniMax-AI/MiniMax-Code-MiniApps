export function scopeGapDetails(value) {
  const entries = Array.isArray(value) ? value : [];
  const valid = entries.filter((gap) => typeof gap?.path === 'string' && gap.path.trim() &&
    typeof gap.state === 'string' && gap.state.trim() && (gap.reason == null || typeof gap.reason === 'string'));
  return { count: entries.length, valid, omitted: entries.length - valid.length, malformed: value != null && !Array.isArray(value) };
}

export function sourceDirectory(rel) {
  const slash = rel.lastIndexOf('/');
  return slash < 0 ? '.' : rel.slice(0, slash) || '.';
}

export function reportedDirectories(coverage) {
  const reported = new Set();
  const incomplete = new Set();
  for (const entry of Array.isArray(coverage) ? coverage : []) {
    if (typeof entry?.module !== 'string' || !entry.module.trim() ||
        typeof entry.status !== 'string' || typeof entry.reason !== 'string') continue;
    if (['clean', 'explored'].includes(entry.status) && entry.reason.trim()) reported.add(entry.module);
    else incomplete.add(entry.module);
  }
  for (const dir of incomplete) reported.delete(dir);
  return reported;
}

// These are model-reported statements, not independent evidence of review.
export function missingDirectoryStatements(files, coverage) {
  const expected = new Set((files ?? []).filter((file) => typeof file?.rel === 'string' && file.rel).map((file) => sourceDirectory(file.rel)));
  const reported = reportedDirectories(coverage);
  return [...expected].filter((dir) => !reported.has(dir));
}
