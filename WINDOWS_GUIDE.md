# Windows 使用说明 — Photoshop AI 创成式生成插件 + LocalGen Studio

本指南适用于 **Windows 10 / Windows 11**（推荐搭配 **NVIDIA RTX 系列独立显卡**，同时自动兼容无独显的 CPU 模式），配合 **Adobe Photoshop 2024 / 2025 / 2026** 使用。

---

## 一、环境准备

1. **Adobe Photoshop**：2024 / 2025 / 2026（支持 UXP 增效工具）。
2. **Python 环境（无需手动安装）**：`start-windows.bat` 已内置全自动环境检查与配置。若本机未安装 Python 3.10～3.12（或仅存在 Windows 商店占位符），脚本会自动通过 `uv` / `winget` / 国内镜像官方安装器静默配置好独立 Python 3.12 环境。
3. **NVIDIA 显卡驱动**（如使用 RTX 显卡本地加速）：保持官方最新驱动即可，无需手动安装 CUDA Toolkit（脚本会自动安装带 CUDA 12.4 运行时的 PyTorch）。

---

## 二、安装 Photoshop 插件（免管理员权限）

`LocalGen Studio` **已将 Photoshop 插件直接内置在应用中**，支持三种方式安装，任选其一即可：

### 方式 A：在 LocalGen Studio 桌面应用内一键安装（最推荐）
1. 启动 `LocalGen Studio`（见下文第三节）。
2. 在首页 **「控制台与 API」** 右下角卡片点击 **「一键安装 PS 插件」**（免管理员权限，自动写入 `%APPDATA%\Adobe\UXP\Plugins\External\com.threepoint.ps.ai.genfill_1.0.0`）。
3. **完全退出并重新启动 Photoshop**，在顶部菜单打开：**`增效工具 -> AI 创成式生成`**。

### 方式 B：双击脚本安装（无需打开桌面应用）
1. 打开文件夹 [scripts/](file:///Users/threepoint/Desktop/ps/scripts/install-ps-plugin-windows.bat)，双击运行 **`install-ps-plugin-windows.bat`**。
2. 等待提示“安装完成！”，重启 Photoshop 即可。

### 方式 C：使用 `.ccx` 安装包
直接双击项目根目录的 [ps-ai-generative-fill.ccx](file:///Users/threepoint/Desktop/ps/ps-ai-generative-fill.ccx)，通过 Adobe Creative Cloud 桌面端完成安装。

---

## 三、启动本地 AI 引擎（LocalGen Studio for Windows）

如果你只用**云端 API**（如 `Nano Banana` / `Image2 / OpenAI`），可以跳过本节直接在 PS 插件「设置」里填写云端 Key；
如果你想在 **Windows 本机免费无限次修图**，请按下面步骤操作：

### 1. 直接双击开启（零环境也可立刻显示深色图形界面，无需 Build）
1. 进入 [win-app/](file:///Users/threepoint/Desktop/ps/win-app/LocalGenStudio.exe) 目录，直接双击 **`LocalGenStudio.exe`**（原生 64 位 Windows GUI 无黑框程序，约 1.8 MB，可右键「创建快捷方式」放到桌面）。
   > ⚠️ 请保持 `LocalGenStudio.exe` 留在 `win-app` 文件夹内，不要单独剪切移动。
2. **新用户零环境体验（无黑框、双击即出画面）**：
   - 即使全新电脑上连 Python 都没有，双击 `LocalGenStudio.exe` 也会在 **0.05 秒内直接弹出深色图形引导界面**；
   - 界面自动体检本机显卡（NVIDIA RTX / CPU）、Python 3.12 与桌面核心库状态；
   - 点击蓝色按钮 **「一键自动配置并启动（推荐）」**，程序将在后台静默（零黑框）测速国内源、自动配置 Python 3.12 与轻量桌面依赖（约 80 MB），进度条与实时中文日志直接展示在界面中，完成后自动无缝打开主窗口！
   - 以后再双击 `LocalGenStudio.exe` 即可 1 秒无黑框直达主界面。（如需在已有环境的电脑上预览引导界面，可运行 `LocalGenStudio.exe --setup`。）
3. 进入主界面后，应用会自动检测本机 AI 推理环境（PyTorch CUDA / Diffusers / Transformers / OpenCV）：
   - 如检测到有缺失，顶部会自动出现黄色提示卡片，点击 **「一键补全 AI 环境（自动选国内源）」**，即可在界面内一边看实时下载日志、一边先点击安装 Photoshop 插件或浏览设置；
   - 补全完成后无需重启应用，直接点击加载任意本地模型即可使用。

> 💡 **最小化到托盘**：关闭主窗口默认会隐藏到右下角系统托盘，后台 API（`http://127.0.0.1:8788`）仍持续为 Photoshop 提供服务；如需彻底退出，右键右下角托盘图标选 **「彻底退出 LocalGen Studio」**。

### 2. 下载并加载本地模型
打开 **LocalGen Studio** → 左侧 **「模型库 (RTX / CPU)」**，按你的显卡显存和需求选择模型，点击 **「加载并设为默认」**（默认已配置国内镜像 `https://hf-mirror.com`）：

| 模型 ID | 模型名称 | 适用场景 | 建议显卡 / 显存 | 提示词要求 |
| :--- | :--- | :--- | :--- | :--- |
| `lama-cleaner` | **LaMa 极速消除** | 极速去水印、消除路人/杂物（仅限局部重绘） | 任意显卡 / CPU（2 GB+） | **不看提示词**，留空即清除 |
| `realvisxl-inpaint` | **RealVisXL V4 Inpaint** | 照片级局部重绘、材质替换、全图加光效（**RTX 首选**） | RTX 3060 8G / 4060+ | **英文**画面描述词 |
| `sdxl-inpaint` | **SDXL Inpainting 1.0** | 通用创成式填充、扩图与局部重绘 | RTX 3060 8G / 4060+ | **英文**画面描述词 |
| `flux-schnell` | **FLUX.1-schnell** | 4 步高画质文生图与创意生成 | RTX 3060 12G / 4070 Ti+ | **英文**描述词 |
| `qwen-image-edit-4bit` | **Qwen-Image-Edit** | 原生中文自然语言指令修图 | RTX 4080 16G / 4090 24G | 支持**中文**自然语言指令 |

> ⚠️ **注意**：`lama-cleaner` 只能用于**局部选区消除**，不支持「全图编辑」；如果需要全图加光效/特效或按文字生成，请加载 **`realvisxl-inpaint`** 或 **`sdxl-inpaint`**。

---

## 四、在 Photoshop 插件中一键连接

1. 在 Photoshop 打开 **「AI 创成式生成」** 面板 → 点击右上角 **「设置」** → 切换到 **「本地引擎」** 标签页。
2. 找到 **「LocalGen Studio (本地桌面 App)」** 卡片，点击右上角的 **「一键识别本机 App」**：
   - 会自动填入默认地址 `http://127.0.0.1:8788`、Key `sk-localgen-m4` 并拉取可用模型；
   - 如果你在 LocalGen Studio 里加载的是 `realvisxl-inpaint`，请确认这里的 **Model ID** 也已切换为 `realvisxl-inpaint`。
3. 点击底部 **「保存配置」**，返回主面板。
4. 在顶部引擎下拉框选择 **`[本地] LocalGen Studio`**，即可开始修图。

---

## 五、Photoshop 插件四种修图模式说明

1. **局部重绘（默认）**：
   - 先用套索 / 矩形选框工具框选目标区域；
   - **提示词留空**直接点「清除选区」：默认执行消除（适合 `lama-cleaner`）；
   - **输入英文提示词**（配合 `realvisxl-inpaint` / `sdxl-inpaint`）：将选区替换为对应内容或光效（例如 `soft golden sunlight, natural shadow, photorealistic`）。
2. **智能移除**：专用于清除选区物体并无缝补全周边背景。
3. **创成式扩展**：扩大画布边缘后框选空白区域，由 AI 自动延展画面。
4. **全图编辑**：无需画选区，对整张画布叠加氛围光效或风格化重绘（本地模式需使用 `realvisxl-inpaint` 或 `sdxl-inpaint`，不能使用 `lama-cleaner`）。

---

## 六、打包为独立 `.exe`（可选）

如果希望以后不通过 `.bat` 启动，而是直接双击 `.exe`：

### 方式 1：在 Windows 本机打包
1. 先运行一次 `win-app\start-windows.bat` 完成虚拟环境初始化。
2. 双击运行 [build-windows-exe.bat](file:///Users/threepoint/Desktop/ps/win-app/build-windows-exe.bat)。
3. 打包完成后，直接运行 `win-app\dist\LocalGenStudio\LocalGenStudio.exe` 即可。

### 方式 2：通过 GitHub Actions 云端自动打包
仓库已内置工作流 [.github/workflows/build-windows.yml](file:///Users/threepoint/Desktop/ps/.github/workflows/build-windows.yml)，将代码推送到 GitHub 后，可在仓库的 **Actions** 页面直接下载云端构建好的 `LocalGenStudio-Windows` 成品包。

---

## 七、常见问题排查

| 问题现象 | 排查与解决方法 |
| :--- | :--- |
| PS「增效工具」菜单里看不到插件 | 确认已运行 `scripts\install-ps-plugin-windows.bat` 且目标目录存在 `manifest.json`；必须**彻底退出并重启 Photoshop**。 |
| 插件点击「一键识别本机 App」失败 | 确认 `LocalGen Studio` 正在运行（查看右下角托盘图标），且默认端口 `8788` 未被其他软件占用；可在设置中修改端口。 |
| 8 GB 显存跑 SDXL/RealVisXL 报显存不足 | 打开 LocalGen Studio「偏好设置」，确保勾选 **「8-12 GB 显存自动开启 CPU Offload」**，并在 PS 生成参数中将最大边长设为 `1024px` 或 `768px`。 |
| 选区消除出现纯色块或「不支持全图编辑」提示 | 检查是否处于「全图编辑」模式却选了 `lama-cleaner`；全图加特效请切换模型为 `realvisxl-inpaint` 或 `sdxl-inpaint`。 |
| 模型下载卡住或超时 | 打开 LocalGen Studio「偏好设置」，确认 HuggingFace 镜像地址为 `https://hf-mirror.com` 并保存重试。 |
| 需要在外地/笔记本远程连家里台式机的 RTX 显卡 | 在 LocalGen Studio「控制台与 API」点击 **「开启公网隧道」**（需先在 Windows 终端执行 `winget install Cloudflare.cloudflared`），将生成的 `https://*.trycloudflare.com` 填入笔记本 PS 插件的 Base URL 即可。 |
