# LocalGen Studio for Windows

面向 Windows（优先支持 **NVIDIA RTX 独立显卡 CUDA 加速**，并自动兼容 CPU 模式）的本地 AI 修图桌面应用，与本仓库的 **Photoshop 2024/2025/2026 UXP 插件** 无缝联动。

## 核心特性

- **原生深色桌面界面 + Windows 系统托盘**：基于 PySide6 构建，包含「控制台与 API」「模型库」「本地修图测试台」「调用日志与画廊」「偏好设置」五大模块，关闭窗口自动最小化到托盘继续在后台为 Photoshop 提供服务。
- **NVIDIA RTX 显存实时监控 & 防爆显存守护**：自动读取 `nvidia-smi` / CUDA 显存与系统内存；8–12 GB 显存（如 RTX 3060 / 4060 / 4070）默认开启 `CPU Offload + VAE/Attention Slicing`，支持空闲自动释放显存，与 Photoshop 同开不卡顿。
- **标准 OpenAI 兼容本地网关**：默认监听 `http://127.0.0.1:8788`（默认 API Key：`sk-localgen-m4`），支持 `/health`、`/v1/models`、`/v1/images/edits`、`/v1/images/generations`，PS 插件内点击 **「一键识别本机 App」** 即可自动完成配置。
- **一键公网隧道**：内置 `cloudflared` 管理，可将家里 Windows 台式机的 RTX 显卡临时暴露为 HTTPS 接口，供笔记本上的 Photoshop 远程调用。

---

## 快速上手（Windows 10 / 11）

### 第一步：安装 Photoshop UXP 插件（免管理员）
在项目根目录双击运行：
```bat
scripts\install-ps-plugin-windows.bat
```
然后完全退出并重启 Adobe Photoshop，在顶部菜单 **「增效工具 -> AI 创成式生成」** 中打开插件面板。

> 也可以直接双击项目根目录的 `ps-ai-generative-fill.ccx` 通过 Creative Cloud 安装。

### 第二步：启动 Windows 版 LocalGen Studio（直接双击 `.exe`，无需 Build）
进入 `win-app\` 目录，直接双击预编译好的 **`LocalGenStudio.exe`**（原生 64 位 Windows 无黑框程序）：
- 如果本机已配置好轻量环境，1 秒无黑框直接弹出桌面窗口；
- 全新电脑首次双击会自动引导配置 Python 3.12 与轻量桌面依赖并自动打开界面，进入后可在应用内一键测速国内源补全 CUDA 推理环境。
- 如需放到桌面启动，右键 `LocalGenStudio.exe` 选择「创建快捷方式」即可（不要单独剪切移动 `.exe`）。

### 第三步：在 Photoshop 中一键连接
1. 在 Photoshop 打开插件 → 右上角 **「设置」** → 切换到 **「本地引擎」**。
2. 在 **「LocalGen Studio (本地桌面 App)」** 卡片点击 **「一键识别本机 App」** → **「保存配置」**。
3. 顶部引擎切换为 **`[本地] LocalGen Studio`** 即可免费、无限次本地修图！

---

## 打包为独立 `.exe`（可选）
在 Windows 上完成首次启动后，双击运行：
```bat
build-windows-exe.bat
```
即可生成 `dist\LocalGenStudio\LocalGenStudio.exe`。本仓库同时附带了 `.github/workflows/build-windows.yml`，推送到 GitHub 后可由 GitHub Actions 自动构建 Windows 产物。

## 命令行无界面模式（仅跑 API）
```bat
.venv\Scripts\python.exe -m localgen_studio --headless
```
