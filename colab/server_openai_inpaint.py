"""
Photoshop AI 创成式生成插件 - 自托管 OpenAI 兼容修图 API 服务
支持在 Google Colab (免费 T4 / L4 / A100) 或任意 Linux GPU 服务器运行。

兼容端点：
  - GET  /v1/models          供插件「获取模型」一键拉取当前已加载模型
  - POST /v1/images/edits    兼容插件的局部重绘 / 智能移除 / 全图编辑（支持透明挖空图 + 透明蒙版）
  - POST /v1/images/generations 兼容文生图测试
"""

import base64
import io
import os
import time
from typing import List, Optional

import numpy as np
import torch
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image, ImageFilter

# ======================
# 环境配置（可通过环境变量覆盖）
# ======================
MODEL_PRESET = os.environ.get("MODEL_PRESET", "sdxl-inpaint")
CUSTOM_MODEL_ID = os.environ.get("CUSTOM_MODEL_ID", "")
API_KEY = os.environ.get("API_KEY", "sk-colab-ps-local")
HF_TOKEN = os.environ.get("HF_TOKEN", "") or None
DEFAULT_STEPS = int(os.environ.get("DEFAULT_STEPS", "24"))
DEFAULT_GUIDANCE = float(os.environ.get("DEFAULT_GUIDANCE", "7.5"))

PRESET_REPO_MAP = {
    "sdxl-inpaint": "diffusers/stable-diffusion-xl-1.0-inpainting-0.1",
    "realvisxl-inpaint": "OzzyGT/RealVisXL_V4.0_inpainting",
    "flux-fill": "black-forest-labs/FLUX.1-Fill-dev",
}

ACTIVE_MODEL_ID = CUSTOM_MODEL_ID.strip() if CUSTOM_MODEL_ID.strip() else PRESET_REPO_MAP.get(
    MODEL_PRESET, PRESET_REPO_MAP["sdxl-inpaint"]
)

app = FastAPI(title="PS AI Colab OpenAI-Compatible Image Server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_pipe = None
_pipe_type = "sdxl"


def load_pipeline():
    global _pipe, _pipe_type
    if _pipe is not None:
        return _pipe

    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if (device == "cuda" and torch.cuda.is_bf16_supported()) else torch.float16
    if device == "cpu":
        dtype = torch.float32

    print(f"[Server] 正在加载模型: {ACTIVE_MODEL_ID} (device={device}, dtype={dtype}) ...")

    if "flux" in ACTIVE_MODEL_ID.lower():
        from diffusers import FluxFillPipeline

        _pipe_type = "flux"
        _pipe = FluxFillPipeline.from_pretrained(
            ACTIVE_MODEL_ID,
            torch_dtype=dtype,
            token=HF_TOKEN,
        )
        if device == "cuda":
            _pipe.enable_model_cpu_offload()
    else:
        from diffusers import AutoPipelineForInpainting

        _pipe_type = "sdxl"
        _pipe = AutoPipelineForInpainting.from_pretrained(
            ACTIVE_MODEL_ID,
            torch_dtype=dtype,
            variant="fp16" if dtype == torch.float16 else None,
            token=HF_TOKEN,
        )
        if device == "cuda":
            _pipe.enable_model_cpu_offload()
            try:
                _pipe.enable_vae_slicing()
            except Exception:
                pass

    print(f"[Server] 模型加载完成: {ACTIVE_MODEL_ID} ({_pipe_type})")
    return _pipe


def verify_auth(authorization: Optional[str]):
    if not API_KEY:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer API Key")
    token = authorization.replace("Bearer ", "", 1).strip()
    if token != API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API Key")


def fill_transparent_holes_for_diffusion(img_rgba: Image.Image) -> Image.Image:
    """
    若客户端（如本 PS 插件）已将待移除/重绘选区挖空为透明(alpha=0)，
    先用周边有效像素均值填充透明洞再转为 RGB，防止 Diffusers VAE 编码黑洞产生暗边。
    """
    arr = np.array(img_rgba.convert("RGBA"))
    alpha = arr[:, :, 3]
    opaque = alpha > 16
    if np.all(opaque):
        return img_rgba.convert("RGB")

    rgb = arr[:, :, :3].copy()
    if np.any(opaque):
        mean_color = rgb[opaque].mean(axis=0).astype(np.uint8)
    else:
        mean_color = np.array([128, 128, 128], dtype=np.uint8)
    rgb[~opaque] = mean_color
    filled = Image.fromarray(rgb, mode="RGB")
    # 轻微高斯平滑空洞内部，提供干净的初始潜空间过渡
    blurred = filled.filter(ImageFilter.GaussianBlur(radius=8))
    blur_arr = np.array(blurred)
    rgb[~opaque] = blur_arr[~opaque]
    return Image.fromarray(rgb, mode="RGB")


def extract_inpaint_mask(mask_rgba: Optional[Image.Image], img_rgba: Image.Image, target_size) -> Image.Image:
    """
    将 OpenAI 透明蒙版（alpha=0 为重绘区，alpha=255 为保留区）转换为 Diffusers 标准灰度蒙版（白=255重绘，黑=0保留）。
    若未传 mask 但原图有透明区域，自动从原图 alpha 通道提取蒙版。
    """
    if mask_rgba is not None:
        m = mask_rgba.convert("RGBA").resize(target_size, Image.Resampling.BILINEAR)
        alpha = np.array(m)[:, :, 3]
        # OpenAI 协议：alpha 越小越需要重绘 -> 反转成 255=重绘, 0=保留
        inv = (255 - alpha).astype(np.uint8)
        return Image.fromarray(inv, mode="L")

    img_alpha = np.array(img_rgba.convert("RGBA").resize(target_size, Image.Resampling.BILINEAR))[:, :, 3]
    if np.any(img_alpha < 240):
        return Image.fromarray((255 - img_alpha).astype(np.uint8), mode="L")

    # 全图编辑：返回全白蒙版
    return Image.new("L", target_size, 255)


def align8(val: int) -> int:
    return max(64, (val // 8) * 8)


@app.get("/health")
def health():
    return {"ok": True, "model": ACTIVE_MODEL_ID, "cuda": torch.cuda.is_available()}


@app.get("/v1/models")
def list_models(authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    return {
        "object": "list",
        "data": [
            {
                "id": MODEL_PRESET if not CUSTOM_MODEL_ID else CUSTOM_MODEL_ID,
                "object": "model",
                "created": int(time.time()),
                "owned_by": "colab-local",
            }
        ],
    }


@app.post("/v1/images/edits")
async def edit_images(
    image: UploadFile = File(...),
    mask: Optional[UploadFile] = File(default=None),
    prompt: str = Form(default=""),
    model: str = Form(default=""),
    n: int = Form(default=1),
    quality: str = Form(default="auto"),
    size: str = Form(default="1024x1024"),
    authorization: Optional[str] = Header(default=None),
):
    verify_auth(authorization)
    pipe = load_pipeline()

    img_bytes = await image.read()
    img_rgba = Image.open(io.BytesIO(img_bytes)).convert("RGBA")

    # 按输入图原始尺寸（上限 1024）保持 1:1 无畸变，避免强行变形
    orig_w, orig_h = img_rgba.size
    max_edge = 1024 if quality != "low" else 768
    scale = min(1.0, max_edge / max(orig_w, orig_h))
    tw = align8(int(orig_w * scale))
    th = align8(int(orig_h * scale))

    init_rgb = fill_transparent_holes_for_diffusion(img_rgba).resize((tw, th), Image.Resampling.LANCZOS)

    mask_rgba = None
    if mask is not None:
        mask_bytes = await mask.read()
        if mask_bytes:
            mask_rgba = Image.open(io.BytesIO(mask_bytes)).convert("RGBA")
    mask_l = extract_inpaint_mask(mask_rgba, img_rgba, (tw, th))

    steps = DEFAULT_STEPS
    if quality == "low":
        steps = max(12, int(DEFAULT_STEPS * 0.65))
    elif quality == "high":
        steps = min(40, int(DEFAULT_STEPS * 1.3))

    count = max(1, min(4, int(n)))
    effective_prompt = prompt.strip() or "clean natural background, seamless photorealistic texture"
    negative_prompt = "blurry, artifacts, watermark, distorted, low quality, dark spot, leftover object"

    out_items: List[dict] = []
    for _ in range(count):
        if _pipe_type == "flux":
            result = pipe(
                prompt=effective_prompt,
                image=init_rgb,
                mask_image=mask_l,
                width=tw,
                height=th,
                num_inference_steps=steps,
                guidance_scale=30.0,
            ).images[0]
        else:
            result = pipe(
                prompt=effective_prompt,
                negative_prompt=negative_prompt,
                image=init_rgb,
                mask_image=mask_l,
                width=tw,
                height=th,
                num_inference_steps=steps,
                guidance_scale=DEFAULT_GUIDANCE,
                strength=0.95,
            ).images[0]

        buf = io.BytesIO()
        result.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
        out_items.append({"b64_json": b64})

    return {"created": int(time.time()), "data": out_items}


if __name__ == "__main__":
    import uvicorn

    load_pipeline()
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(app, host="0.0.0.0", port=port)
