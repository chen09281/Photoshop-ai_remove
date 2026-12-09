# LocalGen Studio（macOS 原生本地 AI 修图与 API 应用）

基于 **Swift 6 + SwiftUI + Network.framework** 打造的 Apple Silicon 原生 macOS 桌面与菜单栏应用，内置 OpenAI 兼容本地 HTTP API（默认 `http://127.0.0.1:8788/v1`），开箱直连您的 **Photoshop 2026 AI 创成式插件**。

## 核心特性

- **原生零开销**：Release 原生二进制仅 2.0 MB，主窗口 + 顶部菜单栏 `MenuBarExtra` 常驻控制。
- **Apple Silicon 统一内存守护**：通过 macOS 内核 `vm_statistics64` 实时监控统一内存水位，支持空闲自动释放模型显存与一键「立即释放显存」，保障与 Photoshop 2026 共存流畅。
- **OpenAI 兼容本地 API**：完整实现 `GET /health`、`GET /v1/models`、`POST /v1/images/edits`（原生适配选区透明挖空图 + 透明蒙版）与 `POST /v1/images/generations`。
- **内置精选本地模型**：
  - `lama-cleaner`（约 0.4 GB，0.5~1.2 秒/张，专用极速无痕物体消除）
  - `sdxl-inpaint` / `realvisxl-inpaint`（约 5.6 GB，Metal MPS 写实重绘）
  - `flux-schnell-mlx`（约 6.4 GB，Apple MLX 原生 4-bit 量化）
  - `qwen-image-edit-4bit`（高内存预警，中文指令修图）
- **内置画笔对比测试台 + 调用日志画廊 + 可选 Cloudflare 外网隧道**。

## 快速使用

1. 直接双击运行已打包好的应用：
   `/Users/threepoint/Desktop/ps/mac-app/LocalGenStudio.app`
   （也可复制到 `/Applications/` 文件夹长期使用）
2. 首次使用点击主界面顶部的 **「一键初始化引擎」**（自动使用本机 `uv` + Python 3.12 在 `~/Library/Application Support/LocalGenStudio/venv` 创建独立隔离环境，不污染系统）。
3. 在 **Photoshop 2026 插件 → 设置 → Image2 / OpenAI Images 兼容** 中填入：
   - **Base URL**：`http://127.0.0.1:8788`
   - **API Key**：`sk-localgen-m4`
   - 点击 **「获取模型」** 选中 `lama-cleaner`（极速消除）或 `sdxl-inpaint` 并保存即可离线免费修图！

## 开发与重新打包

```bash
cd /Users/threepoint/Desktop/ps/mac-app
swift test                 # 运行全部 Swift 单元测试
./scripts/build_app.sh     # 编译 Release 二进制并重新打包 LocalGenStudio.app
```
