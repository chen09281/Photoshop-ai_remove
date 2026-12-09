# AI 修图 · 创成式生成（Photoshop 2026 UXP 插件）

对标 Adobe Photoshop 官方「创成式填充 / 创成式扩展」体验的开源 UXP 插件，原生支持 **云端双协议（Nano Banana / Image2 & OpenAI 兼容）** 与 **本地双引擎（ComfyUI / SD WebUI & Forge）**。

## 核心特性

- **原生无损图层体验**：每次生成自动创建规范的「AI 创成式图层组」，绑定原选区图层蒙版与软边缘融合，支持 1~4 张候选变体一键点击切换与安全删除。
- **上下文感知裁剪**：仅截取选区及周边上下文像素并按需缩放，大幅降低高分辨率大图（4K/8K）的传输体积与推理耗时。
- **4 种智能修图模式**：局部重绘（Inpaint）、创成式扩展（Outpaint）、智能移除（Remove）、全图编辑（Img2Img），支持参考图上传与一键抓取当前 PS 图层。
- **多引擎热切换**：
  - **Nano Banana (Gemini Image)**：支持 Google 官方 Gemini API 与第三方 OpenAI Chat 中转站。
  - **Image2 / OpenAI 兼容**：支持标准 `/v1/images/edits` 接口、自定义 Base URL、Model ID 与请求头。
  - **本地 ComfyUI**：内置 Flux Fill / SDXL Inpaint 工作流模板，支持导入任意自定义 API Workflow JSON 并映射节点 ID，支持 WebSocket 实时采样进度。
  - **本地 SD WebUI / Forge**：支持 `/sdapi/v1/img2img`、自动拉取已安装 Checkpoint 列表与实时进度条。

## 快速开始

### 1. 安装依赖与构建

```bash
npm install
npm run build
```

构建完成后，完整的 UXP 插件目录位于 `dist/`（已自动包含 `manifest.json`、图标与打包脚本）。

### 2. 在 Photoshop 2026 中加载调试

1. 打开 **Adobe UXP Developer Tool (UDT)** 与 **Adobe Photoshop 2026**。
2. 在 UDT 中点击 **Add Plugin**，选择本项目中的 `dist/manifest.json`。
3. 点击该插件右侧操作菜单中的 **Load**，即可在 Photoshop 的 `增效工具 (Plugins) -> AI 修图 · 创成式生成` 中打开面板并停靠到右侧工作区。

### 3. 打包为可分发 `.ccx` 安装包

```bash
npm run package:ccx
```

会在项目根目录生成 `ps-ai-generative-fill.ccx`，双击即可通过 Creative Cloud 安装到 Photoshop。

## 本地引擎启动提示

- **ComfyUI**：默认监听 `http://127.0.0.1:8188`，确保已安装对应的 Inpaint Checkpoint（如 `flux1-fill-dev.safetensors` 或导入自己的 Workflow JSON）。
- **SD WebUI / Forge**：启动时请加上 `--api` 参数（默认监听 `http://127.0.0.1:7860`）。

## 开发与测试命令

```bash
npm run typecheck   # TypeScript 类型检查
npm run test        # 运行 Vitest 单元测试
npm run dev         # 监听源码变更自动重新构建 dist/
```
