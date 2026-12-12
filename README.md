# AI 修图 · 创成式生成（Photoshop UXP 插件 + LocalGen Studio 双端桌面引擎）

<p align="center">
  <img src="./assets/promo/banner-hero.jpg" alt="AI Generative Fill & Retouch Banner" width="100%" />
</p>

<p align="center">
  <a href="#一核心功能">核心功能</a> •
  <a href="#二项目特色">项目特色</a> •
  <a href="#macos-使用指南apple-silicon">macOS 使用指南</a> •
  <a href="#windows-使用指南rtx-cuda--cpu">Windows 使用指南</a> •
  <a href="#源码构建与调试">源码构建</a> •
  <a href="#五更新日志changelog">更新日志</a>
</p>

对标 Adobe Photoshop 官方「创成式填充 / 创成式扩展」体验的跨平台开源 AI 修图工作流，提供 **Photoshop 2024–2026 UXP 插件**、**macOS Apple Silicon 原生桌面引擎（SwiftUI + Metal MPS）** 以及 **Windows 桌面便携版（RTX CUDA / CPU）**，全面打通云端 API 与本地免费推理。

---

## 一、核心功能

### 1. Photoshop UXP 插件（Windows / macOS 通用）
- **4 大修图模式**：
  - **局部重绘（Inpaint）**：框选区域并输入描述即可替换物体/补全画面；提示词留空默认执行**无痕智能清除**。
  - **创成式扩展（Outpaint）**：自动识别画布透明区域扩展构图。
  - **智能移除（Remove）**：快速擦除路人、杂物与水印。
  - **全图编辑（Img2Img）**：全局光影叠加、色调氛围调整与风格化重绘。
- **原生无损图层工作流**：自动创建规范命名的「AI 创成式图层组」，绑定原选区图层蒙版；支持生成 1~4 张候选变体并点击缩略图秒级切换、`+` 追加生成与单层安全删除。
- **5 大引擎自由切换**：
  - **LocalGen Studio（本地桌面 App）**：一键连接本机或局域网桌面端，免费离线修图。
  - **Nano Banana (Gemini Image)**：支持 Google Gemini 原生协议、EvoLink 异步接口与 OpenAI Chat 中转格式。
  - **Image2 / OpenAI 兼容**：兼容官方 `gpt-image-1 / gpt-image-2` 与国内中转站，支持多参考图（`image[]`）、画质与模型列表自动拉取。
  - **本地 ComfyUI**：内置 Flux Fill / SDXL Inpaint 模板（全图编辑自动切换标准 `VAEEncode` 管线），支持导入自定义 API Workflow JSON 与节点映射。
  - **本地 SD WebUI / Forge**：支持 `/sdapi/v1/img2img`、Checkpoint 列表读取与实时进度。
- **参考图与图层抓取**：支持上传本地参考图或一键抓取 Photoshop 当前活动图层作为参考输入。

### 2. LocalGen Studio 桌面端（macOS & Windows）
- **控制台与 OpenAI 兼容 API 网关**：默认监听 `http://127.0.0.1:8788`，提供 `/health`、`/v1/models`、`/v1/images/edits`、`/v1/images/generations` 标准接口。
- **API 配置与导出中心（双端集成）**：在桌面端统一填写与测试 Nano Banana / Image2 中转站配置，支持在 PS 插件设置页**「从 App 一键同步」**、**导出/导入 `.json` 配置文件**或**复制配置码**；支持一键脱敏导出（自动清空 API Key 及自定义请求头中的敏感凭证）。
- **本地模型库与硬件监护**：
  - **LaMa 极速消除（`lama-cleaner`）**：约 0.4 GB 内存/显存，1 秒级无痕去杂物，内置原生 PyTorch 推理与国内 `hf-mirror.com` 镜像下载，完全兼容 Windows 中文路径。
  - **RealVisXL V4 Inpaint**：约 5.8 GB，摄影写实人像与局部光影首选。
  - **SDXL Inpainting 1.0**：约 5.6 GB，通用与插画风格局部重绘。
  - **FLUX.1-Schnell 4-bit**：4 步高速文生图（Mac 支持 Apple MLX 4-bit，Windows 支持 Diffusers）。
  - **Qwen-Image-Edit 4-bit**：原生中文指令修图（高显存/高内存设备适用）。
- **内置一键安装 PS 插件**：桌面端直接把最新 UXP 插件安装到 Photoshop External 目录，并安全注册到 `PluginsInfo/v1/PS.json`（兼容 UTF-8 BOM，异常绝不清空已有插件）。
- **本地修图测试台 & 调用日志画廊**：脱离 PS 也能直接在桌面端涂抹蒙版测试，并可追溯历史调用日志与结果图。
- **Cloudflare 公网隧道**：支持按需开启临时公网隧道分享本地推理能力。

---

## 二、项目特色

<p align="center">
  <img src="./assets/promo/promo-cross-platform.jpg" alt="LocalGen Studio Cross-Platform Architecture" width="100%" />
</p>

- **开箱即用的双平台分享包**：
  - **macOS**：纯 Swift 6 + SwiftUI 原生应用，提供 `.app` 与 `.dmg` 镜像（约 1.9 MB），支持 Apple Silicon 统一内存实时压力监控与空闲自动卸载。
  - **Windows**：自带 Go 交叉编译 Win64 原生图形引导启动器 `LocalGenStudio.exe`（约 1.9 MB，无黑框、0.05 秒出界面），零环境新电脑双击即可在图形界面内自动测速国内源配置 Python/CUDA 环境；提供绿色便携压缩包（约 1.2 MB）。
- **防错写与高并发保护**：
  - 严格绑定源文档 `documentId` 与捕获态选区蒙版，等待生成期间切换文档或更改选区也不会写错文档或遮罩错位。
  - 任务防重入锁与 `runId` 竞态隔离，防止快速连点重复扣费，取消后立即重开新任务状态不串扰。
  - 兼容 PNG 与 JPEG 双格式解码，先校验解码全部结果再操作图层可见性。
- **安全与国内网络友好**：
  - 配置同步接口 `/v1/ps-plugin/config` 仅限本机回环直连，拒绝局域网代理与公网隧道请求，防止分享推理服务时泄露云端 API Key。
  - 内置清华 / 阿里 / 腾讯 / 豆瓣 PyPI 源及 `hf-mirror.com` 并发测速切换。

---

## 三、目录结构

```text
├── src/                  # Photoshop UXP 插件源码 (React + TypeScript + Zustand)
├── tests/                # 插件 Vitest 单元测试
├── assets/promo/         # 项目宣传海报与主视觉资源
├── mac-app/              # macOS 原生 LocalGen Studio (Swift 6 + SwiftUI + Worker)
├── win-app/              # Windows 版 LocalGen Studio (PySide6 + FastAPI + Go 启动器)
├── colab/                # Google Colab T4 / MiniMax-H3 隧道 API Notebook
├── scripts/              # 跨平台打包脚本 (.ccx / .dmg / Windows 便携包)
└── App/                  # 可直接分享的双平台发行包输出目录
    ├── macOS/            # LocalGenStudio.app, .dmg, 使用说明
    └── Windows/          # LocalGenStudio-Windows/, Portable.zip, 使用说明
```

相关文档直达：[macOS 开发说明](./mac-app/README.md) ｜ [Windows 完整使用手册](./WINDOWS_GUIDE.md) ｜ [Google Colab 云端隧道版](./colab/README.md)

---

## 四、快速安装与使用

> 请根据你的操作系统选择对应教程；两种平台均内置了最新 Photoshop 插件的一键安装器，无需手动找系统隐藏目录。

### macOS 使用指南（Apple Silicon）

1. **下载与启动**：挂载 `LocalGenStudio-macOS-AppleSilicon.dmg`（或打开本地 `App/macOS/LocalGenStudio.app`），将 **LocalGen Studio** 拖入「应用程序」并双击打开。
   - 若首次打开提示「无法验证开发者」，请右键图标选 **打开**，或去「系统设置 → 隐私与安全性」点 **仍要打开**。
2. **安装 Photoshop 插件**：在 App 的 **「控制台与 API」** 页面点击 **「一键安装到 Photoshop」**。
3. **配置本地推理环境（首次使用）**：切换到左侧 **「模型库」**，点击 **「更新 / 补全依赖」**（默认已启用清华 PyPI + `hf-mirror` 国内镜像加速），等待环境就绪后点击 `LaMa` 或 `RealVisXL V4 Inpaint` 加载模型。
4. **在 Photoshop 中开始修图**：
   - 使用 `Cmd + Q` **完全退出并重启 Photoshop 2024–2026**。
   - 打开菜单 **`增效工具 (Plugins) → AI 修图 · 创成式生成`**。
   - 保持 LocalGen Studio 运行，在插件右上角选 **`[本地] LocalGen Studio`**，或点「设置 → **从 App 一键同步**」即可自动同步你在桌面端填好的本地与云端 API 配置。

---

### Windows 使用指南（RTX CUDA / CPU）

1. **下载与启动**：下载并解压 `LocalGenStudio-Windows-Portable.zip` 到任意英文或中文目录（已全面兼容中文用户名与路径），双击运行 **`LocalGenStudio.exe`**。
   - 本启动器为原生 64 位图形引导程序（无黑框闪退），若电脑没有任何 Python 环境，它会在图形界面内自动测速国内源并静默配置独立环境。
2. **安装 Photoshop 插件**：进入 App 的 **「控制台与 API」** 页面点击 **「一键安装到 Photoshop」**（或双击仓库内的 [scripts/install-ps-plugin-windows.bat](./scripts/install-ps-plugin-windows.bat)）。
3. **补全推理依赖与选模型**：若顶部提示缺少 AI 推理库，点击 **「一键补全 AI 环境（自动选国内源）」**；就绪后推荐 8 GB 显存用户优先使用 **`LaMa 极速消除`** 与 **`RealVisXL V4 Inpaint`**。
4. **在 Photoshop 中开始修图**：
   - 完全退出并重启 Photoshop，在 **`增效工具 → AI 修图 · 创成式生成`** 打开面板。
   - 保持桌面 App 运行，在插件设置页点 **「从 App 一键同步」** 即可无缝联动本地与云端配置。
   - 更详细的 Windows 参数调优与云端 Actions 打包见：[WINDOWS_GUIDE.md](./WINDOWS_GUIDE.md)。

---

### 源码构建与调试

```bash
# 1. 构建并验证 PS 插件
npm install
npm run typecheck
npm run test
npm run package:ccx        # 生成 ps-ai-generative-fill.ccx 并同步内置到桌面端

# 2. 运行 macOS 端测试
cd mac-app && swift test && cd ..

# 3. 运行 Windows 端测试
cd win-app && pytest -q && cd ..

# 4. 一键打包 macOS + Windows 双平台分享包到 App/
bash scripts/package-release-apps.sh
```

---

## 五、更新日志（Changelog）

### v1.2.0（2026-12-12）— 稳定性加固、竞态保护与 JPEG 兼容
- **修复跨文档误写与误删**：捕获、回写、历史变体切换、删除及选区恢复全程绑定 `documentId`，切文档后自动切回源文档，源文档关闭则安全中止；修复删除变体后切换剩余变体未传 `documentId` 的遗漏。
- **修复任务并发与取消竞态**：`runGeneration` 增加同步抢占锁与递增 `runId` 校验，彻底解决连点重复扣费及取消后立刻重开任务导致进度条和停止按钮丢失的问题。
- **修复蒙版精准度与失败兜底**：
  - `featherRadius === 0` 时严格零膨胀、零羽化，不再强制添加 4px 组蒙版羽化。
  - 使用生成前捕获的 `maskGrayOriginal` 写入蒙版，生成期间修改选区不影响最终遮罩；若原生组蒙版写入失败，自动删除空黑蒙版并回退像素 Alpha 烘焙。
  - 持久化 `hasGroupMask` 状态，无原生蒙版时追加新变体依然保留精准 Alpha 遮罩。
- **支持 JPEG 结果解码**：引入 `jpeg-js` 统一解码 PNG / JPEG 字节，并在隐藏原有变体前先预解码校验全部结果。
- **一键识别模型与配置同步优化**：
  - 修复设置页识别本机 `sdxl-inpaint` 等模型后未同步更新输入框 ref 导致仍保存旧模型的问题。
  - 仅在通过非回环远程地址同步时保护远程地址不被 `127.0.0.1` 覆盖；手动导入本机配置文件允许切回 `127.0.0.1`。
- **引擎调用与桌面端修复**：
  - OpenAI / LocalGen Studio 支持发送多参考图（`image[]` / `reference_images`）及透传 `strength`、`seed`、`negative_prompt`。
  - ComfyUI 监听 WS `execution_error` 与 `/history` 错误状态，失败立即报错不再傻等 5 分钟超时；无选区全图编辑自动去除 `ps_mask.png`。
  - Windows `--headless` 模式自动加载已保存的 `PluginProfileStore` 配置。
  - macOS 安装器对齐 Windows 安全策略，读取 `PS.json` 兼容 UTF-8 BOM，解析失败绝不清空已有插件记录。
  - 明确区分 `FLUX.1-Schnell` 为纯文生图模型，局部修图拦截并引导切换 RealVisXL / SDXL / LaMa。
- **验证状态**：TS 类型检查通过，PS 插件 Vitest **32/32**、macOS Swift Test **8/8**、Windows pytest **29/29**（合计 **69/69** 全部通过）。

### v1.1.0（2026-12-09）— API 配置中心、mflux 兼容与连创修复
- **双端集成「API 配置与导出中心」**：在 macOS / Windows 桌面端新增图形化云端 API 配置管理、连通性测试与模型拉取，支持 PS 插件「从 App 一键同步」、导出 `.json` 与剪贴板配置码。
- **安全加固**：限制 `/v1/ps-plugin/config` 仅允许本机回环直连（拒绝隧道及 `X-Forwarded-For` 等代理请求）；关闭「包含 API Key」导出时自动脱敏 `Authorization`、`x-api-key` 等敏感自定义请求头。
- **修复连续二次创建报错与通道滞留**：读写前后及蒙版创建后强制切回 `RGB` 复合通道，防止焦点滞留在「图层蒙版/8」导致二次建组/写像素报错或图层组套娃；支持 `+` 追加变体自动从组蒙版恢复选区。
- **Apple MLX 兼容适配**：兼容 `mflux 0.2.x` (`ModelConfig.FLUX1_SCHNELL` + `Config`) 与新版 `from_name` 调用签名。

### v1.0.0（2026-12-09）— 双平台首发上线
- 完成 Photoshop UXP 插件核心架构、4 种修图模式、上下文裁剪与多变体无损图层组。
- 发布 macOS 原生 `LocalGen Studio.app`（Metal MPS + 统一内存监控）与 Windows `LocalGenStudio.exe`（Go 原生无黑框启动器 + PySide6 + RTX CUDA/CPU 自适应 + 中文路径 LaMa 修复 + 多变体独立随机种子）。
- 提供一键双平台发行打包脚本 `scripts/package-release-apps.sh` 与 Google Colab 隧道方案。
