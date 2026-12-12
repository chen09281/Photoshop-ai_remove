"""
LocalGen Studio for Windows - 独立 AI 推理 Worker 子进程
由轻量级 LocalGenStudio.exe 自动拉起并托管，监听 127.0.0.1 内部端口。
彻底解耦 PySide6 桌面壳与重型 PyTorch/CUDA 环境，使 .exe 打包时间从 10 分钟缩短至 ~15 秒。
"""

import base64
import gc
import io
import os
from pathlib import Path
import secrets
import sys
import traceback
from typing import List, Optional
import urllib.request

import numpy as np
from fastapi import FastAPI, HTTPException
from PIL import Image, ImageFilter
from pydantic import BaseModel

if __package__:
    from .reference_context import add_reference_context
else:
    from reference_context import add_reference_context

app = FastAPI(title="LocalGen Studio Windows Inference Worker")

LAMA_MIN_BYTES = 150 * 1024 * 1024

_loaded_model_id: Optional[str] = None
_loaded_backend: Optional[str] = None
_loaded_engine = None


def align8(val: int) -> int:
    return max(64, (val // 8) * 8)


def _ceil_modulo(val: int, mod: int) -> int:
    return val if val % mod == 0 else (val // mod + 1) * mod


def get_device() -> str:
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def free_memory() -> None:
    global _loaded_model_id, _loaded_backend, _loaded_engine
    _loaded_engine = None
    _loaded_model_id = None
    _loaded_backend = None
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
        elif hasattr(torch, "mps") and hasattr(torch.mps, "empty_cache"):
            torch.mps.empty_cache()
    except Exception:
        pass


def apply_hf_endpoint(hf_endpoint: Optional[str]) -> None:
    if not hf_endpoint or not hf_endpoint.strip():
        return
    ep = hf_endpoint.strip().rstrip("/")
    os.environ["HF_ENDPOINT"] = ep
    try:
        import huggingface_hub.constants as hf_const

        hf_const.ENDPOINT = ep
    except Exception:
        pass


def fill_transparent_holes(img_rgba: Image.Image, use_ns: bool = False) -> Image.Image:
    arr = np.array(img_rgba.convert("RGBA"))
    alpha = arr[:, :, 3]
    opaque = alpha > 16
    if np.all(opaque):
        return img_rgba.convert("RGB")

    rgb = arr[:, :, :3].copy()
    hole_mask = (~opaque).astype(np.uint8) * 255
    try:
        import cv2

        flag = cv2.INPAINT_NS if use_ns else cv2.INPAINT_TELEA
        inpainted_bgr = cv2.inpaint(
            cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR),
            hole_mask,
            inpaintRadius=6 if use_ns else 5,
            flags=flag,
        )
        return Image.fromarray(cv2.cvtColor(inpainted_bgr, cv2.COLOR_BGR2RGB), mode="RGB")
    except Exception:
        mean_color = (
            rgb[opaque].mean(axis=0).astype(np.uint8)
            if np.any(opaque)
            else np.array([128, 128, 128], dtype=np.uint8)
        )
        rgb[~opaque] = mean_color
        return Image.fromarray(rgb, mode="RGB")


def dilate_mask_l(mask_l: Image.Image, radius_px: int) -> Image.Image:
    if radius_px <= 0:
        return mask_l
    return mask_l.filter(ImageFilter.MaxFilter(size=radius_px * 2 + 1))


def extract_mask_l(mask_b64: Optional[str], img_rgba: Image.Image, target_size) -> Image.Image:
    if mask_b64:
        raw = base64.b64decode(mask_b64)
        m = Image.open(io.BytesIO(raw)).convert("RGBA").resize(target_size, Image.Resampling.BILINEAR)
        alpha = np.array(m)[:, :, 3]
        return Image.fromarray((255 - alpha).astype(np.uint8), mode="L")
    img_alpha = np.array(img_rgba.convert("RGBA").resize(target_size, Image.Resampling.BILINEAR))[:, :, 3]
    if np.any(img_alpha < 240):
        return Image.fromarray((255 - img_alpha).astype(np.uint8), mode="L")
    return Image.new("L", target_size, 255)


def prepare_lama_tensors(image: Image.Image, mask: Image.Image, device):
    import torch

    img_arr = np.array(image.convert("RGB"), dtype=np.float32) / 255.0
    img_chw = np.transpose(img_arr, (2, 0, 1))
    mask_arr = np.array(mask.convert("L"), dtype=np.float32) / 255.0
    mask_chw = mask_arr[np.newaxis, ...]

    orig_h, orig_w = img_chw.shape[1], img_chw.shape[2]
    pad_h = _ceil_modulo(orig_h, 8) - orig_h
    pad_w = _ceil_modulo(orig_w, 8) - orig_w
    if pad_h > 0 or pad_w > 0:
        img_chw = np.pad(img_chw, ((0, 0), (0, pad_h), (0, pad_w)), mode="symmetric")
        mask_chw = np.pad(mask_chw, ((0, 0), (0, pad_h), (0, pad_w)), mode="symmetric")

    img_t = torch.from_numpy(np.ascontiguousarray(img_chw)).unsqueeze(0).to(device)
    mask_t = (torch.from_numpy(np.ascontiguousarray(mask_chw)).unsqueeze(0).to(device) > 0).float()
    return img_t, mask_t, orig_h, orig_w


def ensure_lama_weights(hf_endpoint: Optional[str] = None) -> Path:
    env_path = os.environ.get("LAMA_MODEL")
    if env_path and Path(env_path).is_file() and Path(env_path).stat().st_size >= LAMA_MIN_BYTES:
        return Path(env_path)

    try:
        from torch.hub import get_dir

        cache_dir = Path(get_dir()) / "checkpoints"
    except Exception:
        cache_dir = Path.home() / ".cache" / "torch" / "hub" / "checkpoints"

    cache_dir.mkdir(parents=True, exist_ok=True)
    target_path = cache_dir / "big-lama.pt"
    if target_path.is_file() and target_path.stat().st_size >= LAMA_MIN_BYTES:
        return target_path

    ep = (hf_endpoint or os.environ.get("HF_ENDPOINT") or "https://hf-mirror.com").strip().rstrip("/")
    urls = list(
        dict.fromkeys(
            [
                f"{ep}/fashn-ai/LaMa/resolve/main/big-lama.pt",
                "https://hf-mirror.com/fashn-ai/LaMa/resolve/main/big-lama.pt",
                "https://github.com/enesmsahin/simple-lama-inpainting/releases/download/v0.1.0/big-lama.pt",
                "https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt",
            ]
        )
    )
    part_path = cache_dir / "big-lama.pt.part"
    last_err = ""
    for url in urls:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "LocalGenStudio/1.0"})
            with urllib.request.urlopen(req, timeout=45) as resp, open(part_path, "wb") as f:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)
            if part_path.is_file() and part_path.stat().st_size >= LAMA_MIN_BYTES:
                part_path.replace(target_path)
                return target_path
            last_err = f"文件大小异常: {part_path.stat().st_size if part_path.exists() else 0}"
        except Exception as exc:
            last_err = str(exc)
        finally:
            if part_path.exists():
                try:
                    part_path.unlink()
                except Exception:
                    pass
    raise RuntimeError(f"下载 big-lama.pt 失败: {last_err}")


def ensure_loaded(
    model_id: str,
    repo_id: str,
    backend: str,
    hf_endpoint: Optional[str] = None,
    low_vram_offload: bool = True,
) -> None:
    global _loaded_model_id, _loaded_backend, _loaded_engine
    if _loaded_model_id == model_id and _loaded_engine is not None:
        return

    apply_hf_endpoint(hf_endpoint)
    free_memory()
    device = get_device()

    import torch

    if backend == "lama" or model_id == "lama-cleaner":
        model_path = ensure_lama_weights(hf_endpoint=hf_endpoint)
        target_device = torch.device("cuda" if device == "cuda" else "cpu")
        # 关键修复：通过 Python 文件对象传给 torch.jit.load，彻底绕过 Windows C fopen 无法识别中文路径问题
        with open(model_path, "rb") as fp:
            jit_model = torch.jit.load(fp, map_location=target_device)
        jit_model.eval()

        def run_lama(image: Image.Image, mask: Image.Image) -> Image.Image:
            img_t, mask_t, orig_h, orig_w = prepare_lama_tensors(image, mask, target_device)
            with torch.inference_mode():
                inpainted = jit_model(img_t, mask_t)
                cur_res = inpainted[0].permute(1, 2, 0).detach().cpu().numpy()
                cur_res = np.clip(cur_res * 255.0, 0, 255).astype(np.uint8)
                return Image.fromarray(cur_res[:orig_h, :orig_w])

        _loaded_engine = run_lama
        _loaded_backend = "lama"
        _loaded_model_id = model_id
        return

    from diffusers import AutoPipelineForInpainting, DiffusionPipeline

    use_fp16 = device in ("cuda", "mps")
    dtype = torch.float16 if use_fp16 else torch.float32

    if backend in ("diffusers-qwen", "diffusers-flux"):
        if device == "cuda" and torch.cuda.is_bf16_supported():
            dtype = torch.bfloat16
        pipe = DiffusionPipeline.from_pretrained(repo_id, torch_dtype=dtype)
    else:
        if use_fp16:
            try:
                pipe = AutoPipelineForInpainting.from_pretrained(repo_id, torch_dtype=dtype, variant="fp16")
            except (ValueError, OSError):
                pipe = AutoPipelineForInpainting.from_pretrained(repo_id, torch_dtype=dtype)
        else:
            pipe = AutoPipelineForInpainting.from_pretrained(repo_id, torch_dtype=dtype)

    if device == "cuda":
        total_vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024**3)
        if low_vram_offload or total_vram_gb < 15.0:
            pipe.enable_model_cpu_offload()
        else:
            pipe = pipe.to("cuda")
        for opt_fn in ("enable_vae_slicing", "enable_attention_slicing"):
            if hasattr(pipe, opt_fn):
                try:
                    getattr(pipe, opt_fn)()
                except Exception:
                    pass
    elif device == "mps":
        pipe = pipe.to("mps")
        for opt_fn in ("enable_vae_slicing", "enable_attention_slicing"):
            if hasattr(pipe, opt_fn):
                try:
                    getattr(pipe, opt_fn)()
                except Exception:
                    pass

    _loaded_engine = pipe
    _loaded_backend = backend
    _loaded_model_id = model_id


class LoadReq(BaseModel):
    model_id: str
    repo_id: str
    backend: str
    hf_endpoint: Optional[str] = None
    low_vram_offload: bool = True


class EditReq(BaseModel):
    model_id: str
    repo_id: str
    backend: str
    prompt: str = ""
    image_b64: str
    mask_b64: Optional[str] = None
    references_b64: Optional[List[str]] = None
    seed: Optional[int] = None
    strength: Optional[float] = None
    negative_prompt: str = ""
    count: int = 1
    quality: str = "auto"
    hf_endpoint: Optional[str] = None
    low_vram_offload: bool = True


class GenReq(BaseModel):
    model_id: str
    repo_id: str
    backend: str
    prompt: str
    count: int = 1
    size: str = "1024x1024"
    hf_endpoint: Optional[str] = None
    low_vram_offload: bool = True


@app.get("/status")
def status():
    return {
        "ok": True,
        "device": get_device(),
        "loaded_model_id": _loaded_model_id,
        "loaded_backend": _loaded_backend,
    }


@app.post("/load")
def load_model(req: LoadReq):
    try:
        ensure_loaded(req.model_id, req.repo_id, req.backend, req.hf_endpoint, req.low_vram_offload)
        return {"ok": True, "loaded_model_id": _loaded_model_id}
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/unload")
def unload_model():
    free_memory()
    return {"ok": True}


@app.post("/edit")
def edit_images(req: EditReq):
    if req.backend == "diffusers-flux":
        raise HTTPException(status_code=400, detail="FLUX.1-schnell 仅支持文生图，请切换至 SDXL 或 RealVisXL Inpaint。")
    if req.references_b64 and req.backend != "diffusers-inpaint":
        raise HTTPException(status_code=400, detail="此模型不支持参考图，请切换至 SDXL 或 RealVisXL Inpaint。")
    try:
        ensure_loaded(req.model_id, req.repo_id, req.backend, req.hf_endpoint, req.low_vram_offload)
        img_rgba = Image.open(io.BytesIO(base64.b64decode(req.image_b64))).convert("RGBA")
        orig_w, orig_h = img_rgba.size
        max_edge = 1024 if req.quality != "low" else 768
        scale = min(1.0, max_edge / max(orig_w, orig_h))
        tw = align8(int(orig_w * scale))
        th = align8(int(orig_h * scale))

        init_rgb = fill_transparent_holes(img_rgba).resize((tw, th), Image.Resampling.LANCZOS)
        mask_l = extract_mask_l(req.mask_b64, img_rgba, (tw, th))
        is_full = float(np.mean(np.array(mask_l) > 127)) > 0.95

        if _loaded_backend == "lama" and is_full:
            raise HTTPException(
                status_code=400,
                detail="lama-cleaner 仅支持「局部重绘 / 智能移除」，不支持「全图编辑」。请切换到 RealVisXL V4 Inpaint 或 SDXL Inpainting。",
            )

        outputs: List[str] = []
        n = max(1, min(4, int(req.count)))
        references = [base64.b64decode(item) for item in req.references_b64 or []]
        init_rgb, mask_l = add_reference_context(init_rgb, mask_l, references)
        lama_variants = [
            (512, 0, 3, False),
            (640, 3, 4, True),
            (768, 5, 5, False),
            (384, 7, 6, True),
        ]
        for idx in range(n):
            var_seed = req.seed + idx if req.seed is not None else secrets.randbelow(2**31 - 1)
            if _loaded_backend == "lama":
                lama_max, dilate_px, blur_px, use_ns = lama_variants[idx % len(lama_variants)]
                var_init_rgb = (
                    fill_transparent_holes(img_rgba, use_ns=True).resize((tw, th), Image.Resampling.LANCZOS)
                    if use_ns
                    else init_rgb
                )
                var_mask = dilate_mask_l(mask_l, dilate_px)
                lama_scale = min(1.0, lama_max / max(tw, th))
                lw, lh = align8(int(tw * lama_scale)), align8(int(th * lama_scale))
                small_img = var_init_rgb.resize((lw, lh), Image.Resampling.LANCZOS)
                small_mask = var_mask.resize((lw, lh), Image.Resampling.NEAREST)
                lama_out = _loaded_engine(small_img, small_mask).resize((tw, th), Image.Resampling.LANCZOS)
                soft_mask = var_mask.filter(ImageFilter.GaussianBlur(radius=blur_px))
                out_img = Image.composite(lama_out, var_init_rgb, soft_mask)
            elif _loaded_backend == "diffusers-qwen":
                import torch

                gen = torch.Generator(device="cpu").manual_seed(var_seed)
                steps = 16 if req.quality == "low" else (28 if req.quality == "high" else 22)
                out_img = _loaded_engine(
                    image=init_rgb,
                    negative_prompt=req.negative_prompt or None,
                    prompt=req.prompt.strip() or "自然补全背景，保持光影一致",
                    num_inference_steps=steps,
                    generator=gen,
                ).images[0]
            else:
                import torch

                gen = torch.Generator(device="cpu").manual_seed(var_seed)
                steps = 16 if req.quality == "low" else (28 if req.quality == "high" else 22)
                strength = req.strength if req.strength is not None else (0.45 if is_full else 0.95)
                out_img = _loaded_engine(
                    prompt=req.prompt.strip() or "clean natural background, seamless photorealistic texture",
                    negative_prompt=req.negative_prompt.strip() or "blurry, artifact, watermark, dark stain, leftover object, distorted",
                    image=init_rgb,
                    mask_image=mask_l,
                    width=init_rgb.width,
                    height=init_rgb.height,
                    num_inference_steps=steps,
                    guidance_scale=7.5,
                    strength=strength,
                    generator=gen,
                ).images[0]

            if references:
                out_img = out_img.crop((0, 0, tw, th))
            buf = io.BytesIO()
            out_img.save(buf, format="PNG")
            outputs.append(base64.b64encode(buf.getvalue()).decode("ascii"))
        return {"images_b64": outputs}
    except HTTPException:
        raise
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/generate")
def generate_images(req: GenReq):
    try:
        ensure_loaded(req.model_id, req.repo_id, req.backend, req.hf_endpoint, req.low_vram_offload)
        if _loaded_backend == "lama":
            raise HTTPException(status_code=400, detail="LaMa 为局部消除模型，文生图请切换到 RealVisXL、SDXL 或 FLUX。")

        parts = (req.size or "1024x1024").lower().split("x")
        w = align8(int(parts[0])) if len(parts) == 2 and parts[0].isdigit() else 1024
        h = align8(int(parts[1])) if len(parts) == 2 and parts[1].isdigit() else 1024
        outputs: List[str] = []
        for _ in range(max(1, min(4, int(req.count)))):
            if _loaded_backend == "diffusers-flux":
                out_img = _loaded_engine(prompt=req.prompt, width=w, height=h, num_inference_steps=4, guidance_scale=0.0).images[0]
            else:
                blank = Image.new("RGB", (w, h), (128, 128, 128))
                full_mask = Image.new("L", (w, h), 255)
                out_img = _loaded_engine(
                    prompt=req.prompt,
                    image=blank,
                    mask_image=full_mask,
                    width=w,
                    height=h,
                    num_inference_steps=20,
                    strength=1.0,
                ).images[0]
            buf = io.BytesIO()
            out_img.save(buf, format="PNG")
            outputs.append(base64.b64encode(buf.getvalue()).decode("ascii"))
        return {"images_b64": outputs}
    except HTTPException:
        raise
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("WORKER_PORT", "18789"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_config=None)
