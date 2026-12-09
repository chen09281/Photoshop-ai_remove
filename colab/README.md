# Google Colab 大模型隧道 API 部署指南（直连本 Photoshop 插件）

本目录提供 **两套开箱即用的 Google Colab 方案**，均可一键创建免费的 **Cloudflare Tunnel (`https://*.trycloudflare.com`)** 公网 API，直接填进您的 Photoshop 2026 插件即可免费/低成本跑开源大模型修图！

---

## 方案对比与 GPU 选型

| 方案文件 | 适用模型 | 所需 Colab 显卡 | 对接插件入口 | 特点 |
| :--- | :--- | :--- | :--- | :--- |
| **`PS_AI_Colab_ComfyUI_MiniMaxH3.ipynb`** | **MiniMax-H3-Image**（官方 `Comfy-Org/MiniMax-H3-Image`）、FLUX Fill、SDXL Inpaint | MiniMax-H3-Image 需 **Colab Pro A100/H100 + 高 RAM**（权重约 55 GB）；选 SDXL 模版可在 **免费 T4 16GB** 运行 | 插件「设置 → **本地引擎 → 本地 ComfyUI**」 | 原生 ComfyUI 完整生态，支持导入任意自定义 Workflow JSON，支持 WebSocket 实时步数进度 |
| **`PS_AI_Colab_OpenAI_API_Server.ipynb`** | **SDXL Inpainting**、**RealVisXL Inpainting**、**FLUX.1 Fill**、任意 HF Diffusers 模型 | **Colab 免费 T4 (16GB)** 即可流畅跑 SDXL / RealVisXL；L4 / A100 可跑 FLUX Fill | 插件「设置 → **云端 API → Image2 / OpenAI 兼容**」 | 极简零工作流配置，自带 `/v1/models` 和 `/v1/images/edits` 接口，原生完美支持本插件选区透明挖空移除 |

---

## 使用步骤（3 分钟跑通）

### 方式 A：在 Colab 跑 **MiniMax-H3-Image + ComfyUI**（推荐有 Colab Pro A100 时使用）
1. 打开 [Google Colab](https://colab.research.google.com/) → `文件 → 上传笔记本`，上传本目录下的 **`PS_AI_Colab_ComfyUI_MiniMaxH3.ipynb`**。
2. 菜单栏 `代码执行程序 → 更改运行时类型` → 硬件加速器选择 **A100 GPU**（若使用免费 T4，请在 Cell 3 把模型选择改为 `sdxl-inpaint`）。
3. 从上到下依次运行 4 个单元格，最后一个单元格会打印出类似：
   `https://xxxx-xxxx.trycloudflare.com`
4. **在 Photoshop 插件中对接**：
   - 打开插件 → **「设置」→「本地引擎 (ComfyUI / WebUI)」**。
   - 将上方地址填入 **本地 ComfyUI → 服务地址**，点 **「测试连接」**。
   - **若使用 MiniMax-H3-Image**：先在浏览器打开该 `trycloudflare.com` 地址 → ComfyUI 左侧 **Template Library** 打开 `MiniMax-H3-Image: Image Edit` → 在设置中开启 `Enable Dev mode Options` 后点击 `Save (API Format)` 导出 JSON，再点插件里的 **「导入自定义 Workflow JSON」** 并对应好节点 ID 即可！
   - **若使用内置 SDXL Inpaint**：直接选工作流模板 `内置：SDXL Inpaint` 即可马上用，无需额外配置节点！

### 方式 B：在 Colab 免费 T4 跑 **OpenAI 兼容修图 API**（零成本、最省心）
1. 上传本目录下的 **`PS_AI_Colab_OpenAI_API_Server.ipynb`** 到 Google Colab。
2. 菜单栏 `代码执行程序 → 更改运行时类型` → 选免费的 **T4 GPU**。
3. 从上到下依次运行 4 个单元格，等待模型加载与隧道就绪后，控制台会直接打印出：
   - **Base URL**：`https://xxxx-xxxx.trycloudflare.com`
   - **API Key**：`sk-colab-ps-local`（可在单元格中自定义）
   - **Model ID**：如 `sdxl-inpaint`
4. 打开 Photoshop 插件 → **「设置」→「云端 API → Image2 / OpenAI Images 兼容」**，填入上面 3 项，点 **「获取模型」** 验证通过后点 **「保存配置」**，即可直接免费无限次局部重绘与智能移除！

---

## 独立 Linux GPU 服务器部署（可选）
如果您有 AutoDL、Vast.ai 或自有带卡服务器，也可以直接把 [server_openai_inpaint.py](file:///Users/threepoint/Desktop/ps/colab/server_openai_inpaint.py) 传到服务器运行：
```bash
pip install fastapi uvicorn python-multipart diffusers transformers accelerate pillow numpy torch
MODEL_PRESET=sdxl-inpaint API_KEY=sk-my-secret python server_openai_inpaint.py
```
再配合 `cloudflared tunnel --url http://127.0.0.1:8000` 或直接放行端口即可接入插件。
