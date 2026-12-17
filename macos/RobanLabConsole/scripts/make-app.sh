#!/bin/bash
# 构建可直接双击启动的 RobanLab Console.app（Release），输出到仓库根 dist/。
set -euo pipefail
cd "$(dirname "$0")/.."          # macos/RobanLabConsole
REPO="$(cd ../.. && pwd)"
DIST="$REPO/dist"
APP="$DIST/RobanLab Console.app"

echo "[1/3] swift build -c release"
swift build -c release

echo "[2/3] 组装 $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp ".build/release/RobanLabConsole" "$APP/Contents/MacOS/RobanLabConsole"
cp "Resources/Info.plist" "$APP/Contents/Info.plist"
if [ -f "Resources/AppIcon.icns" ]; then
  cp "Resources/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
fi

echo "[3/3] ad-hoc 签名"
codesign --force --sign - "$APP" >/dev/null 2>&1 || true

echo ""
echo "构建完成：$APP"
echo "双击即可启动（应用会自动探测仓库并拉起本地服务）；也可执行：open \"$APP\""
