#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_ROOT="$ROOT_DIR/App"
MAC_OUT="$OUT_ROOT/macOS"
WIN_OUT="$OUT_ROOT/Windows"
WIN_PORTABLE="$WIN_OUT/LocalGenStudio-Windows"

echo "============================================================"
echo "  LocalGen Studio 双平台分享版一键打包"
echo "  输出目录: $OUT_ROOT"
echo "============================================================"

# 1. 构建最新 Photoshop UXP 插件并同步到 win-app 内置目录
echo "[1/4] 正在构建并同步最新 Photoshop UXP 插件..."
cd "$ROOT_DIR"
npm run package:ccx

# 2. 编译打包 macOS 版本（含高清 AppIcon.icns 与内置 PS 插件）+ 制作 .dmg 分享镜像
echo "[2/4] 正在构建 macOS 版 LocalGenStudio.app 与分享镜像 .dmg..."
chmod +x "$ROOT_DIR/mac-app/scripts/build_app.sh"
"$ROOT_DIR/mac-app/scripts/build_app.sh"

rm -rf "$MAC_OUT"
mkdir -p "$MAC_OUT"
cp -R "$ROOT_DIR/mac-app/LocalGenStudio.app" "$MAC_OUT/LocalGenStudio.app"

cat > "$MAC_OUT/使用说明-macOS.txt" << 'EOF'
======================================================
  LocalGen Studio for macOS (Apple Silicon) 使用说明
======================================================

【一、安装与首次打开】
1. 推荐直接双击 LocalGenStudio-macOS-AppleSilicon.dmg，将 LocalGenStudio.app 拖入「应用程序 (Applications)」文件夹；
   或直接双击本目录里的 LocalGenStudio.app 运行。
2. 如果系统首次提示“无法验证开发者”或“无法打开”：
   - 方法 A：右键点击 LocalGenStudio.app -> 选择「打开」-> 弹窗再点「打开」；
   - 方法 B：打开「终端」执行以下命令后即可正常双击：
     xattr -cr /Applications/LocalGenStudio.app

【二、一键安装 Photoshop 插件】
1. 打开 LocalGen Studio 后，在首页顶部点击「一键安装 PS 插件」（免管理员密码）。
2. 完全退出并重启 Adobe Photoshop（Cmd + Q 退出后重开）。
3. 在 Photoshop 顶部菜单打开「增效工具 -> AI 创成式生成」。

【三、启动本地免费 AI 修图】
1. 在 LocalGen Studio 首页点击「一键初始化本地推理环境」（首次自动配独立环境，不污染系统）。
2. 在左侧「模型库」加载模型：
   - 极速去杂物/水印：选择 LaMa 极速消除 (lama-cleaner)
   - 写实重绘/加光效：选择 RealVisXL V4 Inpaint 或 SDXL Inpainting (16GB+ 内存推荐)
3. 在 Photoshop 插件点「设置 -> 本地引擎 -> 一键识别本机 App -> 保存配置」，顶部切换为「[本地] LocalGen Studio」即可！
EOF

DMG_STAGE="$(mktemp -d)"
cp -R "$MAC_OUT/LocalGenStudio.app" "$DMG_STAGE/LocalGenStudio.app"
ln -s /Applications "$DMG_STAGE/Applications"
cp "$MAC_OUT/使用说明-macOS.txt" "$DMG_STAGE/使用说明-macOS.txt"

DMG_PATH="$MAC_OUT/LocalGenStudio-macOS-AppleSilicon.dmg"
hdiutil create \
  -volname "LocalGen Studio" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH"
rm -rf "$DMG_STAGE"

# 3. 组装干净精简的 Windows 便携绿色版 + .zip 分享压缩包
echo "[3/4] 正在组装纯净 Windows 绿色便携版与 .zip 分享包..."
rm -rf "$WIN_OUT"
mkdir -p "$WIN_PORTABLE"

cp "$ROOT_DIR/win-app/LocalGenStudio.exe" "$WIN_PORTABLE/LocalGenStudio.exe"
cp "$ROOT_DIR/win-app/start-windows.ps1" "$WIN_PORTABLE/start-windows.ps1"
cp "$ROOT_DIR/win-app/start-windows.bat" "$WIN_PORTABLE/start-windows.bat"
cp "$ROOT_DIR/win-app/requirements-gui.txt" "$WIN_PORTABLE/requirements-gui.txt"
cp "$ROOT_DIR/win-app/requirements-ai.txt" "$WIN_PORTABLE/requirements-ai.txt"
cp "$ROOT_DIR/win-app/requirements.txt" "$WIN_PORTABLE/requirements.txt"

rsync -a \
  --exclude='__pycache__' \
  --exclude='*.pyc' \
  --exclude='*.pyo' \
  --exclude='.DS_Store' \
  "$ROOT_DIR/win-app/localgen_studio/" \
  "$WIN_PORTABLE/localgen_studio/"

cat > "$WIN_OUT/使用说明-Windows.txt" << 'EOF'
======================================================
  LocalGen Studio for Windows (RTX CUDA / CPU) 使用说明
======================================================

【一、解压与直接打开（零环境、双击即出画面）】
1. 分享给别人只需发送 LocalGenStudio-Windows-Portable.zip，对方解压到任意目录即可。
2. 打开解压后的 LocalGenStudio-Windows 文件夹，直接双击「LocalGenStudio.exe」：
   - 如 Windows Defender SmartScreen 首次弹蓝色安全提醒，点击「更多信息 -> 仍要运行」。
   - 如需在桌面创建入口，请右键 LocalGenStudio.exe 选择「创建快捷方式」（不要单独把 exe 剪切出文件夹）。
3. 全新电脑双击后立即显示深色图形引导界面：点击「一键自动配置并启动」，程序会在后台静默自动测速国内源、配置 Python 3.12 与轻量界面依赖并自动打开主界面（全程无黑框）。

【二、一键安装 Photoshop 插件】
1. 进入 LocalGen Studio 主界面后，在「控制台与 API」点击「一键安装 PS 插件」（免管理员权限）。
2. 完全退出并重启 Adobe Photoshop，在顶部菜单打开「增效工具 -> AI 创成式生成」。

【三、按需一键补全 AI 推理环境 & 联动 PS】
1. 若主界面顶部提示 AI 推理环境待补全，点击「一键补全 AI 环境（自动选国内源）」，自动识别本机 NVIDIA RTX 显卡安装 CUDA 12.4 加速环境。
2. 在「模型库」加载模型：
   - 极速消除杂物/水印：lama-cleaner（不看提示词，留空即清除）
   - 照片级重绘/全图加特效：realvisxl-inpaint 或 sdxl-inpaint（需英文描述词）
3. 在 Photoshop 插件点「设置 -> 本地引擎 -> 一键识别本机 App -> 保存配置」，顶部切到「[本地] LocalGen Studio」即可免费本地修图！
EOF

# 转成 Windows CRLF + UTF-8 BOM 确保 Windows 记事本打开完全无乱码
python3 - "$WIN_OUT/使用说明-Windows.txt" "$WIN_PORTABLE/使用说明-Windows.txt" << 'PYEOF'
import sys
from pathlib import Path
src = Path(sys.argv[1])
dst = Path(sys.argv[2])
txt = src.read_text(encoding="utf-8-sig").replace("\r\n", "\n").replace("\n", "\r\n")
raw = b"\xef\xbb\xbf" + txt.encode("utf-8")
src.write_bytes(raw)
dst.write_bytes(raw)
PYEOF

# 清理可能产生的 .DS_Store，打包 Windows 分享 zip
find "$WIN_PORTABLE" -name ".DS_Store" -delete
(cd "$WIN_OUT" && zip -r -q "LocalGenStudio-Windows-Portable.zip" "LocalGenStudio-Windows")

# 根目录保留 Windows 源码包，和便携版同时刷新，避免交付旧插件。
python3 - "$ROOT_DIR" <<'PYEOF'
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(sys.argv[1])
source = root / "win-app"
with NamedTemporaryFile(dir=root, suffix=".zip", delete=False) as handle:
    staged = Path(handle.name)
try:
    with ZipFile(staged, "w", ZIP_DEFLATED) as archive:
        for path in sorted(source.rglob("*")):
            relative = path.relative_to(source)
            if any(part.startswith(".") or part == "__pycache__" for part in relative.parts):
                continue
            if relative.parts[0] not in {"launcher", "localgen_studio", "tests"} and not (
                len(relative.parts) == 1 and path.suffix in {
                    ".md", ".ps1", ".bat", ".py", ".txt", ".toml", ".spec", ".exe"
                }
            ):
                continue
            if path.is_file() and not path.is_symlink() and path.suffix not in {".pyc", ".pyo"}:
                archive.write(path, path.relative_to(root))
    staged.chmod(0o644)
    staged.replace(root / "win-app.zip")
finally:
    staged.unlink(missing_ok=True)
PYEOF

echo "[4/4] 双平台分享包打包完成！"
echo ""
echo "📂 macOS 分享目录 ($MAC_OUT):"
ls -lh "$MAC_OUT"
echo ""
echo "📂 Windows 分享目录 ($WIN_OUT):"
ls -lh "$WIN_OUT"
