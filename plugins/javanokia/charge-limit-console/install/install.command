#!/bin/bash
# install.command — 双击运行：构建 smc 工具并安装充电上限守护进程
#
# 关键点：macOS TCC 会阻止提权(root)进程读取 ~/Documents 等受保护目录。
# 因此先把需要的文件以「用户身份」暂存到临时目录，再让 root 从那里运行。
#
# 用法：双击本文件；或从终端运行 ./install.command [目标上限百分比]
clear
echo "==========================================="
echo "  Charge Limit — install"
echo "==========================================="
echo ""
echo "  Will install:"
echo "    · smc (SMC read/write tool, built from upstream GPL-2.0 project)"
echo "    · charge-limit-apply daemon (runs every 8 seconds)"
echo "    · A launchd job that keeps the limit applied across reboots"
echo ""

SRC="$(cd "$(dirname "$0")" && pwd)"
TARGET="${1:-77}"

# 1) 构建 smc（若尚未存在）
if [ ! -f "$SRC/smc" ]; then
  echo ">> Building the smc tool from upstream (needs git + clang)…"
  if ! "$SRC/build-smc.sh" "$SRC/smc"; then
    echo "!! Could not build smc. Install the Xcode Command Line Tools (xcode-select --install) and retry."
    read -r -p "Press Enter to close." _
    exit 1
  fi
fi

# 2) 以用户身份暂存到临时目录（root 读不到受保护目录）
STAGE="$(mktemp -d /tmp/charge-limit.XXXXXX)"
cp "$SRC/smc" "$SRC/charge-limit-apply" "$SRC/com.local.chargelimit.plist" \
   "$SRC/charge-limit-setup" "$SRC/verify.sh" "$STAGE/" 2>/dev/null
chmod +x "$STAGE"/* 2>/dev/null

# 3) 提权安装
sudo "$STAGE/charge-limit-setup" "$TARGET"
rc=$?

rm -rf "$STAGE" 2>/dev/null

echo ""
if [ $rc -eq 0 ]; then
  echo "==========================================="
  echo "  ✅ Done. Open the Charge Limit Console Mini App."
  echo "==========================================="
else
  echo "==========================================="
  echo "  ⚠️  Install aborted (exit code $rc)"
  echo "==========================================="
fi
read -r -p "Press Enter to close." _
