#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ROOT_DIR="$(cd "$PROJECT_DIR/.." && pwd)"
APP_NAME="LocalGenStudio"
BUILD_DIR="$PROJECT_DIR/.build/release"
APP_BUNDLE="$PROJECT_DIR/$APP_NAME.app"

echo "🔨 正在编译 Apple Silicon 原生 Release 版本..."
cd "$PROJECT_DIR"
swift build -c release

echo "🎨 正在生成高清 macOS 应用图标 AppIcon.icns..."
ICON_TMP="$(mktemp -d)"
ICONSET_DIR="$ICON_TMP/AppIcon.iconset"
mkdir -p "$ICONSET_DIR"
VENV_PY="$HOME/Library/Application Support/LocalGenStudio/venv/bin/python"
PY_BIN="python3"
if [ -x "$VENV_PY" ]; then
  PY_BIN="$VENV_PY"
fi

"$PY_BIN" - "$ROOT_DIR/win-app/launcher/make_icon_syso.py" "$ICONSET_DIR" << 'PYEOF'
import importlib.util, sys
from pathlib import Path
from PIL import Image

script_path = Path(sys.argv[1])
iconset_dir = Path(sys.argv[2])
spec = importlib.util.spec_from_file_location("icon_gen", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
master = mod.render_icon_master(1024)

for px, name in [
    (16, "icon_16x16.png"),
    (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"),
    (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"),
    (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"),
    (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"),
    (1024, "icon_512x512@2x.png"),
]:
    master.resize((px, px), Image.Resampling.LANCZOS).save(iconset_dir / name, format="PNG")
PYEOF

ICNS_OUT="$ICON_TMP/AppIcon.icns"
iconutil -c icns "$ICONSET_DIR" -o "$ICNS_OUT"

echo "📦 正在组装标准 macOS 应用包: $APP_BUNDLE"
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS"
mkdir -p "$APP_BUNDLE/Contents/Resources"

cp "$BUILD_DIR/$APP_NAME" "$APP_BUNDLE/Contents/MacOS/$APP_NAME"
cp "$ICNS_OUT" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
rm -rf "$ICON_TMP"

# 复制 SwiftPM 资源包（含内嵌 inference_worker.py）
for bundle in "$BUILD_DIR"/*.bundle; do
  if [ -d "$bundle" ]; then
    rsync -a --exclude='__pycache__' --exclude='*.pyc' "$bundle" "$APP_BUNDLE/Contents/Resources/"
  fi
done

# 同时拷贝一份到 Resources/worker 兜底
mkdir -p "$APP_BUNDLE/Contents/Resources/worker"
cp "$PROJECT_DIR/Sources/LocalGenStudio/Resources/worker/inference_worker.py" "$APP_BUNDLE/Contents/Resources/worker/"

# 内置最新 Photoshop UXP 插件（供界面内「一键安装 PS 插件」使用）
if [ -f "$ROOT_DIR/dist/manifest.json" ]; then
  mkdir -p "$APP_BUNDLE/Contents/Resources/ps-plugin"
  cp -R "$ROOT_DIR/dist/." "$APP_BUNDLE/Contents/Resources/ps-plugin/"
fi

cat > "$APP_BUNDLE/Contents/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>LocalGenStudio</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.threepoint.localgenstudio</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>LocalGen Studio</string>
  <key>CFBundleDisplayName</key>
  <string>LocalGen Studio</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

# 使用本机 ad-hoc 签名确保 macOS 顺利运行
codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true

echo "✅ 打包完成！可直接双击运行："
echo "   $APP_BUNDLE"
