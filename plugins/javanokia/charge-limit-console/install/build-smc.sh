#!/bin/bash
# build-smc.sh — 从上游构建 SMC 读写工具 /usr/local/bin/smc
#
# 上游项目： https://github.com/yunzhu-li/apple-silicon-charge-control
# 上游许可： GNU General Public License v2.0 (GPL-2.0)
#
# 本仓库不分发该二进制，也不包含其源码（GPL-2.0 要求分发时提供对应源码）。
# 请自行从上游克隆并构建，构建产物仅安装到 /usr/local/bin/smc 作为独立外部工具使用。
#
# 构建需要： git、clang（Xcode Command Line Tools）、macOS 11+
set -euo pipefail

UPSTREAM="https://github.com/yunzhu-li/apple-silicon-charge-control.git"
DEST="${1:-$(cd "$(dirname "$0")" && pwd)/smc}"

command -v git >/dev/null || { echo "git is required." >&2; exit 1; }
command -v clang >/dev/null || { echo "clang is required (xcode-select --install)." >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo ">> Cloning $UPSTREAM"
git clone --depth 1 "$UPSTREAM" "$TMP/src"

cd "$TMP/src"
echo ">> Building smc"
clang -DCMD_TOOL_BUILD -framework IOKit -mmacosx-version-min=11.0 -o "$TMP/smc" smc.c

cp "$TMP/smc" "$DEST"
chmod 755 "$DEST"

echo ">> Built: $DEST"
"$DEST" -k BCLM -r 2>/dev/null || echo "   (read-back needs the SMC tool to run; ignore if the key is absent on this Mac)"
