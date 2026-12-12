"""Windows CUDA / CPU 自适应推理引擎（支持 LaMa、SDXL/RealVisXL Inpaint、FLUX、Qwen-Image-Edit）"""

import base64
import gc
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import time
from typing import Callable, List, Optional, Tuple
import urllib.error
import urllib.request

import numpy as np
from PIL import Image, ImageFilter

from .env_manager import resolve_ai_python
from .resources.worker.reference_context import add_reference_context
from .models_catalog import LocalModelSpec, get_model_by_id


LAMA_MIN_BYTES = 150 * 1024 * 1024


def _ceil_modulo(val: int, mod: int) -> int:
    return val if val % mod == 0 else (val // mod + 1) * mod


def prepare_lama_tensors(image: Image.Image, mask: Image.Image, device):
    """原生 LaMa 输入张量预处理（不依赖第三方 simple-lama-inpainting 内部 API）"""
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


def get_lama_download_urls(hf_endpoint: Optional[str] = None) -> List[str]:
    ep = (hf_endpoint or os.environ.get("HF_ENDPOINT") or "https://hf-mirror.com").strip().rstrip("/")
    urls = [
        f"{ep}/fashn-ai/LaMa/resolve/main/big-lama.pt",
        "https://hf-mirror.com/fashn-ai/LaMa/resolve/main/big-lama.pt",
        "https://github.com/enesmsahin/simple-lama-inpainting/releases/download/v0.1.0/big-lama.pt",
        "https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt",
    ]
    return list(dict.fromkeys(urls))


def ensure_lama_weights(
    hf_endpoint: Optional[str] = None,
    on_status: Optional[Callable[[str], None]] = None,
) -> Path:
    """确保 big-lama.pt 权重完整存在（优先国内镜像下载 + 临时文件原子写入防残缺）"""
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

    part_path = cache_dir / "big-lama.pt.part"
    last_err = ""
    for url in get_lama_download_urls(hf_endpoint):
        try:
            if on_status:
                on_status(f"正在下载 LaMa 权重 (约 196 MB): {url}")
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
            last_err = f"下载文件不完整 ({part_path.stat().st_size if part_path.exists() else 0} bytes)"
        except Exception as exc:
            last_err = str(exc)
        finally:
            if part_path.exists():
                try:
                    part_path.unlink()
                except Exception:
                    pass

    raise RuntimeError(f"下载 big-lama.pt 失败（已尝试国内镜像与官方源）: {last_err}")


def align8(val: int) -> int:
    return max(64, (val // 8) * 8)


def fill_transparent_holes(img_rgba: Image.Image, use_ns: bool = False) -> Image.Image:
    """用 OpenCV 紧邻边界像素平滑预填充透明选区，避免远处无关颜色串入洞内"""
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


def extract_mask_l(
    mask_bytes: Optional[bytes],
    img_rgba: Image.Image,
    target_size: Tuple[int, int],
) -> Image.Image:
    """OpenAI 透明蒙版(alpha=0 为重绘区) -> 标准灰度蒙版(255=重绘, 0=保留)"""
    if mask_bytes:
        m = Image.open(io.BytesIO(mask_bytes)).convert("RGBA").resize(target_size, Image.Resampling.BILINEAR)
        alpha = np.array(m)[:, :, 3]
        inv = (255 - alpha).astype(np.uint8)
        return Image.fromarray(inv, mode="L")

    img_alpha = np.array(img_rgba.convert("RGBA").resize(target_size, Image.Resampling.BILINEAR))[:, :, 3]
    if np.any(img_alpha < 240):
        return Image.fromarray((255 - img_alpha).astype(np.uint8), mode="L")
    return Image.new("L", target_size, 255)


def compute_mask_coverage(mask_l: Image.Image) -> float:
    arr = np.array(mask_l)
    return float(np.mean(arr > 127))


def detect_torch_device() -> str:
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def resolve_edit_strength(is_full_image_edit: bool) -> float:
    """全图编辑降低重绘幅度保留原图构图与主体，局部重绘使用高幅度彻底替换选区"""
    return 0.45 if is_full_image_edit else 0.95


def apply_hf_endpoint(hf_endpoint: Optional[str]) -> None:
    """动态刷新 HF_ENDPOINT（同时同步已导入的 huggingface_hub 常量缓存）"""
    if not hf_endpoint or not hf_endpoint.strip():
        return
    endpoint = hf_endpoint.strip().rstrip("/")
    os.environ["HF_ENDPOINT"] = endpoint
    try:
        import huggingface_hub.constants as hf_const

        hf_const.ENDPOINT = endpoint
    except Exception:
        pass


def load_inpainting_pipeline_with_fallback(from_pretrained, repo_id: str, dtype, use_fp16: bool):
    """优先拉取 fp16 变体节省一半下载流量；若仓库无 fp16 变体则自动回退标准权重"""
    if use_fp16:
        try:
            return from_pretrained(repo_id, torch_dtype=dtype, variant="fp16")
        except (ValueError, OSError):
            return from_pretrained(repo_id, torch_dtype=dtype)
    return from_pretrained(repo_id, torch_dtype=dtype)


def get_bundled_worker_script() -> Path:
    candidates = []
    if getattr(sys, "frozen", False):
        if hasattr(sys, "_MEIPASS"):
            candidates.append(Path(sys._MEIPASS) / "localgen_studio" / "resources" / "worker" / "inference_worker.py")
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "_internal" / "localgen_studio" / "resources" / "worker" / "inference_worker.py")
        candidates.append(exe_dir / "localgen_studio" / "resources" / "worker" / "inference_worker.py")
    candidates.append(Path(__file__).resolve().parent / "resources" / "worker" / "inference_worker.py")
    for c in candidates:
        if c.is_file():
            return c
    return candidates[-1]


class _ExternalWorkerProxy:
    """在轻量打包 .exe 模式下托管外部 ai_venv 里的 inference_worker.py 子进程"""

    def __init__(self, port: int = 18789):
        self.port = port
        self._proc: Optional[subprocess.Popen] = None

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def _is_alive(self) -> bool:
        try:
            with urllib.request.urlopen(f"{self.base_url}/status", timeout=1.5) as resp:
                return resp.status == 200
        except Exception:
            return False

    def ensure_running(self, hf_endpoint: Optional[str] = None) -> None:
        if self._is_alive():
            return
        ai_py = resolve_ai_python(is_frozen=True) or resolve_ai_python(is_frozen=False)
        if not ai_py or not ai_py.is_file():
            raise RuntimeError("尚未配置 AI 推理环境，请点击顶部「一键补全 AI 环境」按钮。")
        worker_script = get_bundled_worker_script()
        if not worker_script.is_file():
            raise RuntimeError(f"未找到推理 Worker 脚本: {worker_script}")

        env = os.environ.copy()
        env["WORKER_PORT"] = str(self.port)
        env["PYTHONUTF8"] = "1"
        if hf_endpoint and hf_endpoint.strip():
            env["HF_ENDPOINT"] = hf_endpoint.strip().rstrip("/")

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self._proc = subprocess.Popen(
            [str(ai_py), str(worker_script)],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )
        for _ in range(40):
            if self._is_alive():
                return
            if self._proc.poll() is not None:
                raise RuntimeError("外部 AI 推理 Worker 启动后意外退出，请检查 AI 环境依赖是否完整。")
            time.sleep(0.25)
        raise RuntimeError("外部 AI 推理 Worker 启动超时（10 秒内未响应）。")

    def post_json(self, path: str, payload: dict, timeout: float = 600.0) -> dict:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method="POST",
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            try:
                detail = json.loads(body).get("detail", body)
            except Exception:
                detail = body
            if exc.code == 400:
                raise ValueError(str(detail)) from exc
            raise RuntimeError(str(detail)) from exc

    def stop(self) -> None:
        if self._proc and self._proc.poll() is None:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=3)
            except Exception:
                self._proc.kill()
        self._proc = None


class InferenceEngine:
    def __init__(self, on_status: Optional[Callable[[str], None]] = None):
        self._lock = threading.RLock()
        self._loaded_model_id: Optional[str] = None
        self._loaded_backend: Optional[str] = None
        self._pipeline = None
        self._last_used_ts: float = 0.0
        self._on_status = on_status
        self._worker = _ExternalWorkerProxy()

    def _use_external_worker(self) -> bool:
        return bool(getattr(sys, "frozen", False))

    def shutdown(self) -> None:
        self.unload()
        self._worker.stop()

    def _emit(self, msg: str) -> None:
        if self._on_status:
            try:
                self._on_status(msg)
            except Exception:
                pass

    @property
    def loaded_model_id(self) -> Optional[str]:
        return self._loaded_model_id

    @property
    def last_used_ts(self) -> float:
        return self._last_used_ts

    def unload(self) -> None:
        with self._lock:
            if self._use_external_worker():
                try:
                    if self._worker._is_alive():
                        self._worker.post_json("/unload", {}, timeout=10.0)
                except Exception:
                    pass
                self._loaded_model_id = None
                self._loaded_backend = None
                self._emit("已释放显存与内存")
                return

            self._pipeline = None
            self._loaded_model_id = None
            self._loaded_backend = None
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
            self._emit("已释放显存与内存")

    def check_idle_unload(self, idle_minutes: int) -> bool:
        if idle_minutes <= 0 or not self._lock.acquire(blocking=False):
            return False
        try:
            if self._loaded_model_id and 0 < self._last_used_ts <= time.time() - idle_minutes * 60:
                self.unload()
                return True
            return False
        finally:
            self._lock.release()

    def load_model(
        self,
        model_id: str,
        hf_endpoint: Optional[str] = None,
        low_vram_offload: bool = True,
    ) -> LocalModelSpec:
        spec = get_model_by_id(model_id)
        if not spec:
            raise ValueError(f"未知本地模型 ID: {model_id}")

        with self._lock:
            if self._use_external_worker():
                self._emit(f"正在通过推理 Worker 加载 {spec.name}...")
                self._worker.ensure_running(hf_endpoint=hf_endpoint)
                self._worker.post_json(
                    "/load",
                    {
                        "model_id": spec.id,
                        "repo_id": spec.repo_id,
                        "backend": spec.backend,
                        "hf_endpoint": hf_endpoint,
                        "low_vram_offload": low_vram_offload,
                    },
                    timeout=1800.0,
                )
                self._loaded_model_id = spec.id
                self._loaded_backend = spec.backend
                self._last_used_ts = time.time()
                self._emit(f"模型已就绪: {spec.name}")
                return spec

            if self._loaded_model_id == spec.id and self._pipeline is not None:
                self._last_used_ts = time.time()
                return spec

            apply_hf_endpoint(hf_endpoint)

            self.unload()
            device = detect_torch_device()
            self._emit(f"正在加载 {spec.name} ({device.upper()})...")

            if spec.backend == "lama":
                self._load_lama(device, hf_endpoint=hf_endpoint)
            else:
                self._load_diffusers(spec, device, low_vram_offload)

            self._loaded_model_id = spec.id
            self._loaded_backend = spec.backend
            self._last_used_ts = time.time()
            self._emit(f"模型已就绪: {spec.name} ({device.upper()})")
            return spec

    def _load_lama(self, device: str, hf_endpoint: Optional[str] = None) -> None:
        import torch

        model_path = ensure_lama_weights(hf_endpoint=hf_endpoint, on_status=self._emit)
        # NVIDIA CUDA 直接跑 GPU 毫秒级出图；非 CUDA 强制 CPU 防报错
        target_device = torch.device("cuda" if device == "cuda" else "cpu")
        # 关键修复：通过 Python Unicode 文件对象传入 torch.jit.load，彻底避免 Windows 中文用户名路径下 C fopen 报 errno 2
        with open(model_path, "rb") as fp:
            jit_model = torch.jit.load(fp, map_location=target_device)
        jit_model.eval()

        def run_lama(image: Image.Image, mask: Image.Image) -> Image.Image:
            img_t, mask_t, orig_h, orig_w = prepare_lama_tensors(image, mask, target_device)
            with torch.inference_mode():
                inpainted = jit_model(img_t, mask_t)
                cur_res = inpainted[0].permute(1, 2, 0).detach().cpu().numpy()
                cur_res = np.clip(cur_res * 255.0, 0, 255).astype(np.uint8)
                cur_res = cur_res[:orig_h, :orig_w]
                return Image.fromarray(cur_res)

        self._pipeline = run_lama

    def _load_diffusers(self, spec: LocalModelSpec, device: str, low_vram_offload: bool) -> None:
        try:
            import torch
            from diffusers import AutoPipelineForInpainting, DiffusionPipeline

            use_fp16 = device in ("cuda", "mps")
            dtype = torch.float16 if use_fp16 else torch.float32

            if spec.backend in ("diffusers-qwen", "diffusers-flux"):
                if device == "cuda" and torch.cuda.is_bf16_supported():
                    dtype = torch.bfloat16
                pipe = DiffusionPipeline.from_pretrained(spec.repo_id, torch_dtype=dtype)
            else:
                pipe = load_inpainting_pipeline_with_fallback(
                    AutoPipelineForInpainting.from_pretrained,
                    spec.repo_id,
                    dtype=dtype,
                    use_fp16=use_fp16,
                )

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

            self._pipeline = pipe
        except Exception as exc:
            raise RuntimeError(f"加载模型 {spec.repo_id} 失败: {exc}") from exc

    def edit_images(
        self,
        model_id: str,
        image_bytes: bytes,
        mask_bytes: Optional[bytes],
        prompt: str,
        count: int = 1,
        quality: str = "auto",
        hf_endpoint: Optional[str] = None,
        low_vram_offload: bool = True,
        strength: Optional[float] = None,
        seed: Optional[int] = None,
        negative_prompt: str = "",
        reference_images: Optional[List[bytes]] = None,
    ) -> List[bytes]:
        spec = get_model_by_id(model_id)
        if not spec:
            raise ValueError(f"未知本地模型 ID: {model_id}")
        if spec.backend == "diffusers-flux":
            raise ValueError("FLUX.1-schnell 为纯文生图底模，不支持修图，请切换至 SDXL 或 RealVisXL Inpaint。")
        if reference_images and spec.backend != "diffusers-inpaint":
            raise ValueError("此模型不支持参考图，请切换至 SDXL 或 RealVisXL Inpaint。")
        if spec.backend == "lama" and (seed is not None or negative_prompt or strength is not None):
            raise ValueError("LaMa 不支持随机种子、负向提示词或重绘强度。")
        if spec.backend == "diffusers-qwen" and strength is not None:
            raise ValueError("当前 Qwen 模型不支持重绘强度。")
        with self._lock:
            if self._use_external_worker():
                self._worker.ensure_running(hf_endpoint=hf_endpoint)
                resp = self._worker.post_json(
                    "/edit",
                    {
                        "model_id": spec.id,
                        "repo_id": spec.repo_id,
                        "backend": spec.backend,
                        "prompt": prompt,
                        "image_b64": base64.b64encode(image_bytes).decode("ascii"),
                        "mask_b64": base64.b64encode(mask_bytes).decode("ascii") if mask_bytes else None,
                        "count": int(count),
                        "quality": quality,
                        "strength": strength,
                        "seed": seed,
                        "negative_prompt": negative_prompt,
                        "references_b64": [base64.b64encode(ref).decode("ascii") for ref in reference_images or []],
                        "hf_endpoint": hf_endpoint,
                        "low_vram_offload": low_vram_offload,
                    },
                    timeout=1800.0,
                )
                self._loaded_model_id = spec.id
                self._loaded_backend = spec.backend
                self._last_used_ts = time.time()
                return [base64.b64decode(item) for item in resp.get("images_b64", [])]

            spec = self.load_model(model_id, hf_endpoint=hf_endpoint, low_vram_offload=low_vram_offload)
            img_rgba = Image.open(io.BytesIO(image_bytes)).convert("RGBA")
            orig_w, orig_h = img_rgba.size

            max_edge = 1024 if quality != "low" else 768
            scale = min(1.0, max_edge / max(orig_w, orig_h))
            tw = align8(int(orig_w * scale))
            th = align8(int(orig_h * scale))

            init_rgb = fill_transparent_holes(img_rgba).resize((tw, th), Image.Resampling.LANCZOS)
            mask_l = extract_mask_l(mask_bytes, img_rgba, (tw, th))
            is_full_image_edit = compute_mask_coverage(mask_l) > 0.95
            init_rgb, mask_l = add_reference_context(init_rgb, mask_l, reference_images)

            if spec.backend == "lama" and is_full_image_edit:
                raise ValueError(
                    "lama-cleaner 仅支持「局部重绘 / 智能移除」，不支持「全图编辑」（整图被挖空后无周边像素可供补全）。"
                    "请在 LocalGen Studio 模型库切换到 RealVisXL V4 Inpaint 或 SDXL Inpainting，"
                    "并在 PS 插件设置中同步将本地 Model ID 改为 realvisxl-inpaint 或 sdxl-inpaint。"
                )

            n = max(1, min(4, int(count)))
            results: List[bytes] = []
            lama_variants = [
                (512, 0, 3, False),
                (640, 3, 4, True),
                (768, 5, 5, False),
                (384, 7, 6, True),
            ]

            for idx in range(n):
                var_seed = seed + idx if seed is not None else secrets.randbelow(2**31 - 1)
                if spec.backend == "lama":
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
                    lama_out = self._pipeline(small_img, small_mask).resize((tw, th), Image.Resampling.LANCZOS)
                    soft_mask = var_mask.filter(ImageFilter.GaussianBlur(radius=blur_px))
                    out_img = Image.composite(lama_out, var_init_rgb, soft_mask)
                elif spec.backend == "diffusers-qwen":
                    import torch

                    gen = torch.Generator(device="cpu").manual_seed(var_seed)
                    steps = 16 if quality == "low" else (28 if quality == "high" else 22)
                    clean_prompt = prompt.strip() or "自然补全背景，保持光影一致"
                    out_img = self._pipeline(
                        image=init_rgb,
                        prompt=clean_prompt,
                        negative_prompt=negative_prompt or None,
                        num_inference_steps=steps,
                        generator=gen,
                    ).images[0]
                else:
                    import torch

                    gen = torch.Generator(device="cpu").manual_seed(var_seed)
                    steps = 16 if quality == "low" else (28 if quality == "high" else 22)
                    clean_prompt = prompt.strip() or "clean natural background, seamless photorealistic texture"
                    neg = negative_prompt.strip() or "blurry, artifact, watermark, dark stain, leftover object, distorted"
                    denoise = strength if strength is not None else resolve_edit_strength(is_full_image_edit)
                    out_img = self._pipeline(
                        prompt=clean_prompt,
                        negative_prompt=neg,
                        image=init_rgb,
                        mask_image=mask_l,
                        width=init_rgb.width,
                        height=init_rgb.height,
                        num_inference_steps=steps,
                        guidance_scale=7.5,
                        strength=denoise,
                        generator=gen,
                    ).images[0]

                if reference_images:
                    out_img = out_img.crop((0, 0, tw, th))
                buf = io.BytesIO()
                out_img.save(buf, format="PNG")
                results.append(buf.getvalue())

            self._last_used_ts = time.time()
            return results

    def generate_images(
        self,
        model_id: str,
        prompt: str,
        count: int = 1,
        size: str = "1024x1024",
        hf_endpoint: Optional[str] = None,
        low_vram_offload: bool = True,
    ) -> List[bytes]:
        with self._lock:
            if self._use_external_worker():
                spec = get_model_by_id(model_id)
                if not spec:
                    raise ValueError(f"未知本地模型 ID: {model_id}")
                self._worker.ensure_running(hf_endpoint=hf_endpoint)
                resp = self._worker.post_json(
                    "/generate",
                    {
                        "model_id": spec.id,
                        "repo_id": spec.repo_id,
                        "backend": spec.backend,
                        "prompt": prompt,
                        "count": int(count),
                        "size": size,
                        "hf_endpoint": hf_endpoint,
                        "low_vram_offload": low_vram_offload,
                    },
                    timeout=1800.0,
                )
                self._loaded_model_id = spec.id
                self._loaded_backend = spec.backend
                self._last_used_ts = time.time()
                return [base64.b64decode(item) for item in resp.get("images_b64", [])]

            spec = self.load_model(model_id, hf_endpoint=hf_endpoint, low_vram_offload=low_vram_offload)
            if spec.backend == "lama":
                raise ValueError("LaMa 为专用局部消除模型，文生图请切换到 RealVisXL、SDXL 或 FLUX.1-schnell。")

            parts = (size or "1024x1024").lower().split("x")
            w = align8(int(parts[0])) if len(parts) == 2 and parts[0].isdigit() else 1024
            h = align8(int(parts[1])) if len(parts) == 2 and parts[1].isdigit() else 1024

            n = max(1, min(4, int(count)))
            results: List[bytes] = []
            for _ in range(n):
                if spec.backend == "diffusers-flux":
                    out_img = self._pipeline(
                        prompt=prompt,
                        width=w,
                        height=h,
                        num_inference_steps=4,
                        guidance_scale=0.0,
                    ).images[0]
                else:
                    blank = Image.new("RGB", (w, h), (128, 128, 128))
                    full_mask = Image.new("L", (w, h), 255)
                    out_img = self._pipeline(
                        prompt=prompt,
                        image=blank,
                        mask_image=full_mask,
                        width=w,
                        height=h,
                        num_inference_steps=20,
                        strength=1.0,
                    ).images[0]

                buf = io.BytesIO()
                out_img.save(buf, format="PNG")
                results.append(buf.getvalue())

            self._last_used_ts = time.time()
            return results


def png_bytes_to_b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")
