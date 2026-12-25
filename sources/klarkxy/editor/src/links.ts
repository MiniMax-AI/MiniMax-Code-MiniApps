const EXTERNAL_SCHEME = /^(?:https?|mailto):/i;
const WINDOWS_DRIVE_ABS = /^[a-zA-Z]:[\\/]/;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const MARKDOWN_EXT = /\.(?:md|markdown)$/i;

export type LinkTarget =
  | { kind: 'ignore' }
  | { kind: 'external'; url: string }
  | { kind: 'anchor'; hash: string }
  | { kind: 'markdown'; path: string; hash: string; displayName: string }
  | { kind: 'local-file'; path: string; displayName: string }
  | { kind: 'unsupported'; raw: string };

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function dirnamePath(filePath: string): string {
  const trimmed = String(filePath ?? '').trim();
  if (!trimmed) return '';
  // Strip trailing slashes unless it's a root path like "/" or "C:\"
  const stripped = trimmed.replace(/[\\/]+$/, '');
  if (!stripped) return trimmed.startsWith('\\') ? '\\' : '/';

  // UNC root like \\server\share
  const uncMatch = stripped.match(/^(\\\\[^\\/]+[\\/][^\\/]+)(.*)$/);
  if (uncMatch) {
    const [, root, rest] = uncMatch;
    if (!rest) return root;
    const idx = Math.max(rest.lastIndexOf('\\'), rest.lastIndexOf('/'));
    if (idx <= 0) return root;
    return root + rest.slice(0, idx);
  }

  // Windows drive root like C:
  if (/^[a-zA-Z]:$/.test(stripped)) {
    const sep = trimmed.includes('\\') ? '\\' : '/';
    return stripped + sep;
  }

  const lastSlash = Math.max(stripped.lastIndexOf('/'), stripped.lastIndexOf('\\'));
  if (lastSlash < 0) return '';
  if (lastSlash === 0) return stripped[0];
  if (lastSlash === 2 && /^[a-zA-Z]:/.test(stripped)) {
    return stripped.slice(0, 3);
  }
  return stripped.slice(0, lastSlash);
}

export function joinAndNormalizePath(baseDir: string, relPath: string): string {
  const base = String(baseDir ?? '').trim();
  const rel = String(relPath ?? '').trim();

  // Direct Windows drive absolute target
  if (WINDOWS_DRIVE_ABS.test(rel)) {
    const sep = rel.includes('\\') ? '\\' : '/';
    const prefix = rel.slice(0, 2);
    const segments = normalizeSegments(rel.slice(2).split(/[\\/]+/), true);
    return segments.length ? prefix + sep + segments.join(sep) : prefix + sep;
  }

  // Direct UNC absolute target
  const relUnc = rel.match(/^(\\\\[^\\/]+[\\/][^\\/]+)(.*)$/);
  if (relUnc) {
    const [, root, rest] = relUnc;
    const normRoot = root.replace(/\//g, '\\');
    const segments = normalizeSegments(rest.split(/[\\/]+/), true);
    return segments.length ? normRoot + '\\' + segments.join('\\') : normRoot;
  }

  if (!base) {
    const isPosixAbs = rel.startsWith('/');
    const sep = rel.includes('\\') && !isPosixAbs ? '\\' : '/';
    const segments = normalizeSegments(rel.split(/[\\/]+/), isPosixAbs);
    return isPosixAbs ? '/' + segments.join('/') : segments.join(sep);
  }

  // UNC base
  const uncMatch = base.match(/^(\\\\[^\\/]+[\\/][^\\/]+)(.*)$/);
  if (uncMatch) {
    const [, root, rest] = uncMatch;
    const normRoot = root.replace(/\//g, '\\');
    const segments = normalizeSegments(
      [...rest.split(/[\\/]+/), ...rel.split(/[\\/]+/)],
      true,
    );
    return segments.length ? normRoot + '\\' + segments.join('\\') : normRoot;
  }

  // Windows drive base (e.g. H:\Code\margo\docs or C:/Code/margo/docs)
  const driveMatch = base.match(/^([a-zA-Z]:)(.*)$/);
  if (driveMatch) {
    const [, prefix, rest] = driveMatch;
    const sep = base.includes('\\') ? '\\' : '/';
    const segments = normalizeSegments(
      [...rest.split(/[\\/]+/), ...rel.split(/[\\/]+/)],
      true,
    );
    return segments.length ? prefix + sep + segments.join(sep) : prefix + sep;
  }

  // POSIX absolute base
  if (base.startsWith('/')) {
    const segments = normalizeSegments(
      [...base.split(/[\\/]+/), ...rel.split(/[\\/]+/)],
      true,
    );
    return '/' + segments.join('/');
  }

  // Relative base fallback
  const sep = base.includes('\\') ? '\\' : '/';
  const segments = normalizeSegments(
    [...base.split(/[\\/]+/), ...rel.split(/[\\/]+/)],
    false,
  );
  return segments.join(sep);
}

function normalizeSegments(parts: string[], clampAtRoot: boolean): string[] {
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!clampAtRoot) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }
  return stack;
}

export function basenamePath(filePath: string): string {
  const clean = String(filePath ?? '').replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

export function classifyLink(
  rawUrl: string,
  currentDocPath: string,
  workspaceDir = '',
  pageOrigin = '',
): LinkTarget {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return { kind: 'ignore' };

  // Protocol-relative external link (//example.com/...)
  if (trimmed.startsWith('//')) {
    return { kind: 'external', url: 'https:' + trimmed };
  }

  // Same-document hash anchor
  if (trimmed.startsWith('#')) {
    const hash = safeDecodeURIComponent(trimmed.slice(1)).trim();
    return hash ? { kind: 'anchor', hash } : { kind: 'ignore' };
  }

  // External schemes (http, https, mailto) — guard against loopback self-origin
  if (EXTERNAL_SCHEME.test(trimmed)) {
    if (pageOrigin) {
      const lowerOrigin = pageOrigin.toLowerCase();
      const lowerUrl = trimmed.toLowerCase();
      if (
        lowerUrl === lowerOrigin ||
        lowerUrl.startsWith(lowerOrigin + '/') ||
        lowerUrl.startsWith(lowerOrigin + '?') ||
        lowerUrl.startsWith(lowerOrigin + '#')
      ) {
        return { kind: 'unsupported', raw: trimmed };
      }
    }
    return { kind: 'external', url: trimmed };
  }

  // Other schemes (javascript:, data:, file:, etc.) — except Windows drive letters like C:\foo.md
  if (ANY_SCHEME.test(trimmed) && !WINDOWS_DRIVE_ABS.test(trimmed)) {
    return { kind: 'unsupported', raw: trimmed };
  }

  // Split #hash and ?query from local path
  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hash = hashIdx >= 0 ? safeDecodeURIComponent(trimmed.slice(hashIdx + 1)).trim() : '';
  const queryIdx = beforeHash.indexOf('?');
  const rawPath = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;
  const decodedPath = safeDecodeURIComponent(rawPath).trim();

  if (!decodedPath) {
    return hash ? { kind: 'anchor', hash } : { kind: 'ignore' };
  }

  let resolvedPath = '';
  if (WINDOWS_DRIVE_ABS.test(decodedPath) || decodedPath.startsWith('\\\\')) {
    resolvedPath = joinAndNormalizePath('', decodedPath);
  } else if (decodedPath.startsWith('/')) {
    // Root-relative Markdown link like /docs/guide.md -> resolve under workspaceDir if available
    if (workspaceDir) {
      resolvedPath = joinAndNormalizePath(workspaceDir, decodedPath.replace(/^\/+/, ''));
    } else {
      resolvedPath = joinAndNormalizePath('', decodedPath);
    }
  } else {
    const baseDir = dirnamePath(currentDocPath) || workspaceDir;
    resolvedPath = baseDir ? joinAndNormalizePath(baseDir, decodedPath) : joinAndNormalizePath('', decodedPath);
  }

  const displayName = basenamePath(decodedPath) || basenamePath(resolvedPath) || decodedPath;

  if (MARKDOWN_EXT.test(decodedPath)) {
    return { kind: 'markdown', path: resolvedPath, hash, displayName };
  }
  return { kind: 'local-file', path: resolvedPath, displayName };
}

export function slugifyHeading(text: string): string {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]+/gu, '')
    .replace(/\s/g, '-');
}

function collapseHyphens(slug: string): string {
  return slug.replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function stripLoose(text: string): string {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

export function extractBlockText(block: any): string {
  if (!block) return '';
  const collect = (node: any): string => {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(collect).join('');
    if (typeof node.text === 'string') return node.text;
    if (node.content) return collect(node.content);
    return '';
  };
  return collect(block.content);
}

function collectHeadingBlocks(blocks: any[], out: Array<{ id: string; text: string }> = []) {
  for (const block of blocks ?? []) {
    if (!block) continue;
    if (block.type === 'heading' && block.id) {
      out.push({ id: String(block.id), text: extractBlockText(block).trim() });
    }
    if (Array.isArray(block.children) && block.children.length > 0) {
      collectHeadingBlocks(block.children, out);
    }
  }
  return out;
}

export function findHeadingBlockId(blocks: any[], hash: string): string | null {
  const decoded = safeDecodeURIComponent(String(hash ?? '').replace(/^#/, '')).trim();
  if (!decoded) return null;

  const targetLower = decoded.toLowerCase();
  const targetSlug = slugifyHeading(decoded);
  const targetCollapsed = collapseHyphens(targetSlug);
  const targetLoose = stripLoose(decoded);

  const headings = collectHeadingBlocks(blocks);
  if (!headings.length) return null;

  const counts = new Map<string, number>();
  const entries = headings.map((heading) => {
    const baseSlug = slugifyHeading(heading.text);
    const seen = counts.get(baseSlug) ?? 0;
    counts.set(baseSlug, seen + 1);
    const uniqueSlug = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;
    return {
      ...heading,
      baseSlug,
      uniqueSlug,
      collapsed: collapseHyphens(baseSlug),
      lower: heading.text.toLowerCase(),
      loose: stripLoose(heading.text),
    };
  });

  // 1. Exact GitHub-style slug match (including duplicate suffixes like foo-1)
  const exactUnique = entries.find((e) => e.uniqueSlug === targetLower || e.uniqueSlug === targetSlug);
  if (exactUnique) return exactUnique.id;

  // 2. Base slug or collapsed-hyphen slug match
  const collapsedMatch = entries.find(
    (e) => e.baseSlug === targetSlug || (targetCollapsed && e.collapsed === targetCollapsed),
  );
  if (collapsedMatch) return collapsedMatch.id;

  // 3. Direct case-insensitive heading text match
  const textMatch = entries.find((e) => e.lower === targetLower);
  if (textMatch) return textMatch.id;

  // 4. Loose alphanumeric/CJK match
  if (targetLoose) {
    const looseMatch = entries.find((e) => e.loose === targetLoose);
    if (looseMatch) return looseMatch.id;
  }

  return null;
}
