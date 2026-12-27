/**
 * Resolve a pinned VS Code release (such as 1.148.0) to its commit hash.
 *
 * Microsoft's update server addresses a specific build as
 * `<downloadBase>/commit:<commit>/<build>/<quality>`, so a pinned release needs
 * its commit. The tag on microsoft/vscode points at the release commit; the
 * commits API resolves the tag for us. Answers are cached in the plugin state
 * file, because a release's commit never changes.
 */
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

export async function resolveCommit(version, cache, persist, { fetchImpl = globalThis.fetch } = {}) {
  const cached = cache[version];
  if (typeof cached === "string" && COMMIT_PATTERN.test(cached)) return cached;
  let response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/microsoft/vscode/commits/${encodeURIComponent(version)}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "mcode-plugin-vscode",
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`cannot resolve VS Code ${version}: ${error?.message ?? String(error)}`);
  }
  if (!response.ok) {
    await response.body?.cancel?.();
    throw new Error(
      `cannot resolve VS Code ${version}: GitHub HTTP ${response.status}; check the version or leave it empty to follow the latest release`,
    );
  }
  const data = await response.json().catch(() => undefined);
  const sha = typeof data?.sha === "string" ? data.sha : "";
  if (!COMMIT_PATTERN.test(sha)) {
    throw new Error(`cannot resolve VS Code ${version}: GitHub returned no commit`);
  }
  cache[version] = sha;
  try {
    persist?.();
  } catch {
    // Caching is an optimisation; a failed write does not invalidate the answer.
  }
  return sha;
}
