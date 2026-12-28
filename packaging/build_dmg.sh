#!/bin/bash
# 产品工作台 macOS 安装包构建脚本
# 用法：bash packaging/build_dmg.sh
# 产物：release/产品工作台-<版本>.dmg（含 产品工作台.app + Applications 快捷方式）
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PKG_DIR="$ROOT_DIR/packaging"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$PKG_DIR/Info.plist")"
APP_NAME="产品工作台"
EXEC_NAME="PMWorkbench"
APP_DIR="$ROOT_DIR/build/$APP_NAME.app"
STAGE_DIR="$ROOT_DIR/build/dmg-stage"
RELEASE_DIR="$ROOT_DIR/release"
DMG_PATH="$RELEASE_DIR/${APP_NAME}-${VERSION}.dmg"

echo "==> 清理构建目录"
rm -rf "$ROOT_DIR/build"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources/app" "$RELEASE_DIR"

echo "==> 编译启动器（arm64 + x86_64 通用二进制）"
swiftc -O -target arm64-apple-macos11.0 -o "$ROOT_DIR/build/pmw-arm64" "$PKG_DIR/main.swift"
swiftc -O -target x86_64-apple-macos11.0 -o "$ROOT_DIR/build/pmw-x86_64" "$PKG_DIR/main.swift"
lipo -create "$ROOT_DIR/build/pmw-arm64" "$ROOT_DIR/build/pmw-x86_64" -output "$APP_DIR/Contents/MacOS/$EXEC_NAME"
chmod +x "$APP_DIR/Contents/MacOS/$EXEC_NAME"
file "$APP_DIR/Contents/MacOS/$EXEC_NAME"

echo "==> 拷贝 Info.plist 与静态站点"
cp "$PKG_DIR/Info.plist" "$APP_DIR/Contents/Info.plist"
# 显式白名单：绝不打包 setup.html / .workbuddy / .git / 设计源文件
SITE_FILES=(index.html app.js styles.css cloud-config.js admin.html)
for f in "${SITE_FILES[@]}"; do
  if [ -f "$ROOT_DIR/$f" ]; then
    cp "$ROOT_DIR/$f" "$APP_DIR/Contents/Resources/app/"
  else
    echo "缺少站点文件：$f" >&2
    exit 1
  fi
done
cp -R "$ROOT_DIR/modules" "$APP_DIR/Contents/Resources/app/modules"
cp -R "$ROOT_DIR/assets" "$APP_DIR/Contents/Resources/app/assets"

echo "==> 生成应用图标"
ICONSET="$ROOT_DIR/build/AppIcon.iconset"
mkdir -p "$ICONSET"
SRC_ICON="$ROOT_DIR/assets/logo.png"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$SRC_ICON" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$SRC_ICON" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns"

echo "==> ad-hoc 签名（Apple Silicon 运行必需）"
codesign --force --deep --sign - "$APP_DIR" 2>&1
codesign --verify --deep --strict "$APP_DIR" && echo "签名校验通过"

echo "==> 组装 DMG"
mkdir -p "$STAGE_DIR"
cp -R "$APP_DIR" "$STAGE_DIR/"
ln -s /Applications "$STAGE_DIR/Applications"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG_PATH" >/dev/null

echo "==> 完成"
ls -lh "$DMG_PATH"
echo "SHA256: $(shasum -a 256 "$DMG_PATH" | awk '{print $1}')"
