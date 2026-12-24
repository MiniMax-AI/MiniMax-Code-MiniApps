/**
 * Platform detection for the VS Code Server web build.
 *
 * Microsoft publishes one archive per OS and architecture. Linux ships as
 * `.tar.gz`; Windows and macOS ship as `.zip`. Both unpack with the system
 * `tar` (bsdtar reads zip; Windows 10 and later bundle it).
 */

const BUILDS = {
  "linux-x64": "server-linux-x64-web",
  "linux-arm64": "server-linux-arm64-web",
  "linux-arm": "server-linux-armhf-web",
  "darwin-arm64": "server-darwin-arm64-web",
  "darwin-x64": "server-darwin-x64-web",
  "win32-x64": "server-win32-x64-web",
  "win32-arm64": "server-win32-arm64-web",
};

/** Alpine (musl) only has an arm64 web build; x64 musl is unsupported. */
const MUSL_BUILDS = {
  "linux-arm64": "server-alpine-arm64-web",
};

/** True when this Node runs against musl instead of glibc. */
function isMusl() {
  if (process.platform !== "linux") return false;
  try {
    const header = process.report?.getReport?.()?.header;
    return Boolean(header) && header.glibcVersionRuntime === undefined;
  } catch {
    return false;
  }
}

/** The descriptor for a given platform/arch pair, or undefined when unsupported. */
export function platformFor(platform, arch, musl = false) {
  const key = `${platform}-${arch}`;
  const build = musl ? MUSL_BUILDS[key] : BUILDS[key];
  const archive = platform === "linux" ? "tar.gz" : "zip";
  return {
    key,
    musl,
    build,
    supported: build !== undefined,
    archive,
    nodeBin: platform === "win32" ? "node.exe" : "node",
    label: `${key}${musl ? " (musl)" : ""}`,
  };
}

/** Describe the build this machine needs, or why none exists. */
export function detectPlatform(platform = process.platform, arch = process.arch) {
  const musl = platform === "linux" ? isMusl() : false;
  return platformFor(platform, arch, musl);
}

/** Compose the download URL for a build at a quality, following the latest release. */
export function downloadUrl(downloadBase, build, quality) {
  return `${downloadBase.replace(/\/+$/, "")}/latest/${build}/${quality}`;
}

/** Compose the download URL for a build at a pinned commit. */
export function pinnedDownloadUrl(downloadBase, build, quality, commit) {
  return `${downloadBase.replace(/\/+$/, "")}/commit:${commit}/${build}/${quality}`;
}

/** The archive name a build downloads as. */
export function archiveName(build, archive) {
  return `${build}.${archive}`;
}

/** Arguments that unpack the archive with the system `tar`. */
export function tarExtractArgs(archivePath, archive) {
  return archive === "zip" ? ["-xf", archivePath] : ["-xzf", archivePath];
}
