"""
LocalGen Studio - Apple Silicon (M4 / MPS / MLX / LaMa) 本地推理 Worker
由 SwiftUI 主应用自动启动并托管生命周期，仅监听 127.0.0.1 内部端口。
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

app = FastAPI(title="LocalGen Studio Inference Worker")

LAMA_MIN_BYTES = 150 * 1024 * 1024

_loaded_model_id: Optional[str] = None
_loaded_engine = None
_loaded_kind: Optional[str] = None


def _ceil_modulo(val: int, mod: int) -> int:
    return val if val % mod == 0 else (val // mod + 1) * mod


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
            print(f"[Worker] 正在下载 LaMa 权重 (约 196 MB): {url}", flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": "LocalGenStudio-Mac/1.0"})
            with urllib.request.urlopen(req, timeout=45) as resp, open(part_path, "wb") as f:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)
            if part_path.is_file() and part_path.stat().st_size >= LAMA_MIN_BYTES:
                part_path.replace(target_path)
                return target_path
            last_err = f"下载不完整 ({part_path.stat().st_size if part_path.exists() else 0} bytes)"
        except Exception as exc:
            last_err = str(exc)
        finally:
            if part_path.exists():
                try:
                    part_path.unlink()
                except Exception:
                    pass
    raise RuntimeError(f"下载 big-lama.pt 失败: {last_err}")


def get_device() -> str:
    try:
        import torch

        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def free_memory():
    global _loaded_model_id, _loaded_engine, _loaded_kind
    _loaded_engine = None
    _loaded_model_id = None
    _loaded_kind = None
    gc.collect()
    try:
        import torch

        if hasattr(torch, "mps") and hasattr(torch.mps, "empty_cache"):
            torch.mps.empty_cache()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def fill_transparent_holes(img_rgba: Image.Image, use_ns: bool = False) -> Image.Image:
    """
    将客户端（PS 插件）挖空的透明区域用 OpenCV 紧邻边界像素平滑预填充（避免远处绿苔藓等无关物体串色）
    """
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
        mean_color = rgb[opaque].mean(axis=0).astype(np.uint8) if np.any(opaque) else np.array([128, 128, 128], dtype=np.uint8)
        rgb[~opaque] = mean_color
        return Image.fromarray(rgb, mode="RGB")


def dilate_mask_l(mask_l: Image.Image, radius_px: int) -> Image.Image:
    if radius_px <= 0:
        return mask_l
    size = radius_px * 2 + 1
    return mask_l.filter(ImageFilter.MaxFilter(size=size))


def extract_mask_l(mask_b64: Optional[str], img_rgba: Image.Image, target_size) -> Image.Image:
    """OpenAI 透明蒙版(alpha=0重绘) -> 标准灰度蒙版(255=重绘, 0=保留)"""
    if mask_b64:
        raw = base64.b64decode(mask_b64)
        m = Image.open(io.BytesIO(raw)).convert("RGBA").resize(target_size, Image.Resampling.BILINEAR)
        alpha = np.array(m)[:, :, 3]
        inv = (255 - alpha).astype(np.uint8)
        return Image.fromarray(inv, mode="L")

    img_alpha = np.array(img_rgba.convert("RGBA").resize(target_size, Image.Resampling.BILINEAR))[:, :, 3]
    if np.any(img_alpha < 240):
        return Image.fromarray((255 - img_alpha).astype(np.uint8), mode="L")
    return Image.new("L", target_size, 255)


def add_reference_context(image, mask, references):
    """将参考图放在画布下方受保护的区域，供单图修复模型参考。返回前裁掉该区域。"""
    if not references:
        return image, mask
    if len(references) > 4:
        raise ValueError("最多支持 4 张参考图")
    w, h = image.size
    strip = max(32, min(256, (h // 64) * 16))
    context = Image.new("RGB", (w, h + strip), (127, 127, 127))
    context.paste(image)
    edit_mask = Image.new("L", context.size, 0)
    edit_mask.paste(mask)
    slot = w // len(references)
    for idx, data in enumerate(references):
        try:
            with Image.open(io.BytesIO(data)) as ref:
                ref.thumbnail((slot, strip), Image.Resampling.LANCZOS)
                x = idx * slot + (slot - ref.width) // 2
                y = h + (strip - ref.height) // 2
                context.paste(ref.convert("RGB"), (x, y))
        except OSError as exc:
            raise ValueError(f"第 {idx + 1} 张参考图无法读取") from exc
    return context, edit_mask


def align8(val: int) -> int:
    return max(64, (val // 8) * 8)


class LoadRequest(BaseModel):
    model_id: str
    repo_id: str
    backend: str
    hf_endpoint: Optional[str] = None


class EditRequest(BaseModel):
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
    size: str = "1024x1024"
    hf_endpoint: Optional[str] = None


class GenerateRequest(BaseModel):
    model_id: str
    repo_id: str
    backend: str
    prompt: str
    count: int = 1
    size: str = "1024x1024"
    hf_endpoint: Optional[str] = None


def ensure_loaded(model_id: str, repo_id: str, backend: str, hf_endpoint: Optional[str] = None):
    global _loaded_model_id, _loaded_engine, _loaded_kind
    if _loaded_model_id == model_id and _loaded_engine is not None:
        return

    if hf_endpoint and hf_endpoint.strip():
        ep = hf_endpoint.strip().rstrip("/")
        os.environ["HF_ENDPOINT"] = ep
        try:
            import huggingface_hub.constants as hf_const

            hf_const.ENDPOINT = ep
        except Exception:
            pass

    free_memory()
    device = get_device()
    print(f"[Worker] 正在加载模型 {model_id} ({backend}) -> device={device}", flush=True)

    if model_id == "lama-cleaner" or "lama" in backend.lower():
        import torch

        model_path = ensure_lama_weights(hf_endpoint=hf_endpoint)
        # 关键修复：big-lama.pt 是在 CUDA 上导出的，Mac 必须显式指定 map_location="cpu"
        lama_device = torch.device("cpu")
        with open(model_path, "rb") as fp:
            jit_model = torch.jit.load(fp, map_location=lama_device)
        jit_model.eval()

        def run_lama(image: Image.Image, mask: Image.Image) -> Image.Image:
            img_t, mask_t, orig_h, orig_w = prepare_lama_tensors(image, mask, lama_device)
            with torch.inference_mode():
                inpainted = jit_model(img_t, mask_t)
                cur_res = inpainted[0].permute(1, 2, 0).detach().cpu().numpy()
                cur_res = np.clip(cur_res * 255.0, 0, 255).astype(np.uint8)
                return Image.fromarray(cur_res[:orig_h, :orig_w])

        _loaded_engine = run_lama
        _loaded_kind = "lama"
        _loaded_model_id = model_id
        print("[Worker] LaMa 极速消除模型加载完成 (Apple Silicon CPU safe mode)", flush=True)
        return

    if "mlx" in backend.lower() or model_id == "flux-schnell-mlx":
        try:
            try:
                from mflux import Flux1, ModelConfig
            except ImportError:
                from mflux.flux.flux import Flux1
                from mflux.config.model_config import ModelConfig

            if hasattr(Flux1, "from_name"):
                _loaded_engine = Flux1.from_name(model_name="schnell", quantize=4)
            elif hasattr(ModelConfig, "schnell") and callable(getattr(ModelConfig, "schnell")):
                _loaded_engine = Flux1(model_config=ModelConfig.schnell(), quantize=4)
            elif hasattr(ModelConfig, "FLUX1_SCHNELL"):
                _loaded_engine = Flux1(model_config=ModelConfig.FLUX1_SCHNELL, quantize=4)
            else:
                _loaded_engine = Flux1(model_config=ModelConfig.from_name("schnell"), quantize=4)

            _loaded_kind = "mlx-flux"
            _loaded_model_id = model_id
            print("[Worker] Apple MLX FLUX.1-Schnell 4-bit 加载完成", flush=True)
            return
        except Exception as exc:
            raise RuntimeError(f"加载 Apple MLX 模型失败（请确认已安装 mflux）: {exc}")

    # Diffusers MPS 管线 (SDXL Inpaint / RealVisXL Inpaint / Qwen-Image-Edit)
    try:
        import torch
        from diffusers import AutoPipelineForInpainting, DiffusionPipeline

        dtype = torch.float16 if device in ("mps", "cuda") else torch.float32
        if "qwen" in model_id.lower():
            pipe = DiffusionPipeline.from_pretrained(repo_id, torch_dtype=dtype)
        else:
            if dtype == torch.float16:
                try:
                    pipe = AutoPipelineForInpainting.from_pretrained(
                        repo_id,
                        torch_dtype=dtype,
                        variant="fp16",
                    )
                except (ValueError, OSError):
                    pipe = AutoPipelineForInpainting.from_pretrained(
                        repo_id,
                        torch_dtype=dtype,
                    )
            else:
                pipe = AutoPipelineForInpainting.from_pretrained(
                    repo_id,
                    torch_dtype=dtype,
                )

        if device == "mps":
            pipe = pipe.to("mps")
            try:
                pipe.enable_attention_slicing()
                pipe.enable_vae_slicing()
            except Exception:
                pass
        elif device == "cuda":
            pipe.enable_model_cpu_offload()

        _loaded_engine = pipe
        _loaded_kind = "diffusers"
        _loaded_model_id = model_id
        print(f"[Worker] Diffusers 模型 {repo_id} 加载完成", flush=True)
    except Exception as exc:
        raise RuntimeError(f"加载 Diffusers 模型 {repo_id} 失败: {exc}")


def _invoke_mlx_flux(engine, seed: int, prompt: str, width: int, height: int, steps: int = 4) -> Image.Image:
    """兼容 mflux 0.2.x (Config 对象) 与 0.5+ (直接关键字参数) 的统一推理调用"""
    import inspect

    sig = inspect.signature(engine.generate_image)
    if "config" in sig.parameters:
        try:
            from mflux import Config
        except ImportError:
            from mflux.config.config import Config

        cfg = Config(num_inference_steps=steps, width=width, height=height)
        out = engine.generate_image(seed=seed, prompt=prompt, config=cfg)
    else:
        out = engine.generate_image(
            seed=seed,
            prompt=prompt,
            num_inference_steps=steps,
            width=width,
            height=height,
        )
    return out.image if hasattr(out, "image") else out


@app.get("/status")
def status():
    return {
        "ok": True,
        "device": get_device(),
        "loaded_model_id": _loaded_model_id,
        "loaded_kind": _loaded_kind,
    }


@app.post("/load")
def load_model(req: LoadRequest):
    try:
        ensure_loaded(req.model_id, req.repo_id, req.backend, req.hf_endpoint)
        return {"ok": True, "loaded_model_id": _loaded_model_id}
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/unload")
def unload_model():
    free_memory()
    return {"ok": True, "loaded_model_id": None}


@app.post("/edit")
def run_edit(req: EditRequest):
    if "mlx" in req.backend.lower() or req.model_id == "flux-schnell-mlx":
        raise HTTPException(status_code=400, detail="FLUX.1-Schnell 仅支持文生图，请切换至 SDXL 或 RealVisXL Inpaint。")
    if req.references_b64 and ("qwen" in req.model_id.lower() or req.model_id == "lama-cleaner"):
        raise HTTPException(status_code=400, detail="此模型不支持参考图，请切换至 SDXL 或 RealVisXL Inpaint。")
    try:
        ensure_loaded(req.model_id, req.repo_id, req.backend, req.hf_endpoint)
        raw_img = base64.b64decode(req.image_b64)
        img_rgba = Image.open(io.BytesIO(raw_img)).convert("RGBA")

        orig_w, orig_h = img_rgba.size
        max_edge = 1024 if req.quality != "low" else 768
        scale = min(1.0, max_edge / max(orig_w, orig_h))
        tw = align8(int(orig_w * scale))
        th = align8(int(orig_h * scale))

        init_rgb = fill_transparent_holes(img_rgba).resize((tw, th), Image.Resampling.LANCZOS)
        mask_l = extract_mask_l(req.mask_b64, img_rgba, (tw, th))
        mask_coverage = float(np.mean(np.array(mask_l) > 127))
        is_full_image_edit = mask_coverage > 0.95

        if _loaded_kind == "lama" and is_full_image_edit:
            raise RuntimeError(
                "lama-cleaner 仅支持「局部重绘 / 智能移除」，不支持「全图编辑」（整图被挖空后无周边像素可参考）。"
                "请在 LocalGen Studio 切换到 RealVisXL V4 Inpaint 或 SDXL Inpainting，并在 PS 插件设置中将本地 Model ID 改为 realvisxl-inpaint 或 sdxl-inpaint。"
            )

        outputs = []
        count = max(1, min(4, req.count))
        references = [base64.b64decode(item) for item in req.references_b64 or []]
        init_rgb, mask_l = add_reference_context(init_rgb, mask_l, references)
        lama_variants = [
            (512, 0, 3, False),  # 变体 1：均衡黄金感受野
            (640, 3, 4, True),   # 变体 2：广上下文 + Navier-Stokes 预填
            (768, 5, 5, False),  # 变体 3：高细节纹理保留
            (384, 7, 6, True),   # 变体 4：大块物体平滑补全
        ]

        for idx in range(count):
            var_seed = req.seed + idx if req.seed is not None else secrets.randbelow(2**31 - 1)
            if _loaded_kind == "lama":
                lama_max, dilate_px, blur_px, use_ns = lama_variants[idx % len(lama_variants)]
                var_init_rgb = (
                    fill_transparent_holes(img_rgba, use_ns=True).resize((tw, th), Image.Resampling.LANCZOS)
                    if use_ns
                    else init_rgb
                )
                var_mask = dilate_mask_l(mask_l, dilate_px)
                lama_scale = min(1.0, lama_max / max(tw, th))
                lw = align8(int(tw * lama_scale))
                lh = align8(int(th * lama_scale))
                small_img = var_init_rgb.resize((lw, lh), Image.Resampling.LANCZOS)
                small_mask = var_mask.resize((lw, lh), Image.Resampling.NEAREST)
                lama_out = _loaded_engine(small_img, small_mask).resize((tw, th), Image.Resampling.LANCZOS)
                soft_mask = var_mask.filter(ImageFilter.GaussianBlur(radius=blur_px))
                result = Image.composite(lama_out, var_init_rgb, soft_mask)
            else:
                import torch

                gen = torch.Generator(device="cpu").manual_seed(var_seed)
                steps = 16 if req.quality == "low" else (28 if req.quality == "high" else 22)
                prompt = req.prompt.strip() or "clean natural background, seamless photorealistic texture"
                neg = req.negative_prompt.strip() or "blurry, artifact, watermark, dark stain, leftover object, distorted"
                if "qwen" in (req.model_id or "").lower():
                    result = _loaded_engine(
                        image=init_rgb,
                        prompt=prompt,
                        negative_prompt=req.negative_prompt or None,
                        num_inference_steps=steps,
                        generator=gen,
                    ).images[0]
                else:
                    # 局部重绘需要高重绘幅度彻底替换选区；全图编辑自动降为 0.45 以保留原图主体并叠加光影/特效
                    edit_strength = req.strength if req.strength is not None else (0.45 if is_full_image_edit else 0.95)
                    result = _loaded_engine(
                        prompt=prompt,
                        negative_prompt=neg,
                        image=init_rgb,
                        mask_image=mask_l,
                        width=init_rgb.width,
                        height=init_rgb.height,
                        num_inference_steps=steps,
                        guidance_scale=7.5,
                        strength=edit_strength,
                        generator=gen,
                    ).images[0]

            if references:
                result = result.crop((0, 0, tw, th))
            buf = io.BytesIO()
            result.save(buf, format="PNG")
            outputs.append(base64.b64encode(buf.getvalue()).decode("utf-8"))

        return {"images_b64": outputs}
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/generate")
def run_generate(req: GenerateRequest):
    try:
        ensure_loaded(req.model_id, req.repo_id, req.backend, req.hf_endpoint)
        parts = req.size.lower().split("x")
        w = align8(int(parts[0])) if len(parts) == 2 and parts[0].isdigit() else 1024
        h = align8(int(parts[1])) if len(parts) == 2 and parts[1].isdigit() else 1024

        outputs = []
        count = max(1, min(4, req.count))
        for idx in range(count):
            var_seed = secrets.randbelow(2**31 - 1)
            if _loaded_kind == "lama":
                raise RuntimeError("LaMa 为专用局部物体消除模型，文生图请切换到 SDXL 或 FLUX.1-Schnell MLX。")
            elif _loaded_kind == "mlx-flux":
                result = _invoke_mlx_flux(
                    _loaded_engine,
                    seed=var_seed,
                    prompt=req.prompt,
                    width=w,
                    height=h,
                    steps=4,
                )
            else:
                import torch

                gen = torch.Generator(device="cpu").manual_seed(var_seed)
                blank = Image.new("RGB", (w, h), (128, 128, 128))
                full_mask = Image.new("L", (w, h), 255)
                result = _loaded_engine(
                    prompt=req.prompt,
                    image=blank,
                    mask_image=full_mask,
                    width=w,
                    height=h,
                    num_inference_steps=20,
                    strength=1.0,
                    generator=gen,
                ).images[0]

            buf = io.BytesIO()
            result.save(buf, format="PNG")
            outputs.append(base64.b64encode(buf.getvalue()).decode("utf-8"))

        return {"images_b64": outputs}
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("WORKER_PORT", "18789"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
