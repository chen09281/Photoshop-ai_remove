"""Windows 本地模型清单（针对 NVIDIA RTX CUDA 与 CPU 自适应优化）"""

from dataclasses import dataclass
from typing import List, Optional


@dataclass(frozen=True)
class LocalModelSpec:
    id: str
    name: str
    subtitle: str
    backend: str  # "lama" | "diffusers-inpaint" | "diffusers-qwen" | "diffusers-flux"
    repo_id: str
    size_gb: float
    min_vram_gb: int
    recommended_gpu: str
    supports_inpaint: bool
    supports_full_edit: bool
    supports_zh_prompt: bool
    speed_label: str
    description: str


BUILTIN_MODELS: List[LocalModelSpec] = [
    LocalModelSpec(
        id="lama-cleaner",
        name="LaMa 极速消除",
        subtitle="纯视觉极速去水印 / 杂物消除",
        backend="lama",
        repo_id="Sanster/big-lama",
        size_gb=0.4,
        min_vram_gb=2,
        recommended_gpu="任意显卡 / 核显 / CPU",
        supports_inpaint=True,
        supports_full_edit=False,
        supports_zh_prompt=False,
        speed_label="~0.3s (CUDA) / ~0.8s (CPU)",
        description="超轻量级专用物体消除模型，不读取文字提示词，适合 PS 局部消除路人、水印与小杂物。",
    ),
    LocalModelSpec(
        id="realvisxl-inpaint",
        name="RealVisXL V4 Inpaint",
        subtitle="照片级写实局部重绘与特效（RTX 首选）",
        backend="diffusers-inpaint",
        repo_id="OzzyGT/RealVisXL_V4.0_inpainting",
        size_gb=5.8,
        min_vram_gb=8,
        recommended_gpu="RTX 3060 8G / 4060 及以上",
        supports_inpaint=True,
        supports_full_edit=True,
        supports_zh_prompt=False,
        speed_label="~2.5s - 5s (RTX 4060/4070)",
        description="写实摄影人像、材质替换与电影光效表现极佳，支持英文提示词局部重绘与全图光影叠加。",
    ),
    LocalModelSpec(
        id="sdxl-inpaint",
        name="SDXL Inpainting 1.0",
        subtitle="通用创成式填充与风格扩展",
        backend="diffusers-inpaint",
        repo_id="diffusers/stable-diffusion-xl-1.0-inpainting-0.1",
        size_gb=5.6,
        min_vram_gb=8,
        recommended_gpu="RTX 3060 8G / 4060 及以上",
        supports_inpaint=True,
        supports_full_edit=True,
        supports_zh_prompt=False,
        speed_label="~2.5s - 5s (RTX 4060/4070)",
        description="官方 SDXL 专用修复权重，通用性强，8 GB 显存下自动开启 CPU Offload 稳定与 PS 共存。",
    ),
    LocalModelSpec(
        id="flux-schnell",
        name="FLUX.1-schnell (4步极速)",
        subtitle="高画质文生图与创意生成",
        backend="diffusers-flux",
        repo_id="black-forest-labs/FLUX.1-schnell",
        size_gb=11.5,
        min_vram_gb=12,
        recommended_gpu="RTX 3060 12G / 4070 Ti / 4080+",
        supports_inpaint=False,
        supports_full_edit=False,
        supports_zh_prompt=False,
        speed_label="~4s - 8s (4 步推理)",
        description="4 步即可输出高质感画面，适合文生图与素材生成；12 GB 显存自动启用顺序显存卸载。",
    ),
    LocalModelSpec(
        id="qwen-image-edit-4bit",
        name="Qwen-Image-Edit",
        subtitle="原生中文自然语言指令修图（大显存专享）",
        backend="diffusers-qwen",
        repo_id="Qwen/Qwen-Image-Edit",
        size_gb=15.0,
        min_vram_gb=16,
        recommended_gpu="RTX 4080 16G / 4090 24G",
        supports_inpaint=True,
        supports_full_edit=True,
        supports_zh_prompt=True,
        speed_label="~8s - 18s (RTX 4090)",
        description="原生强理解中文自然语言指令（如「给人物加电影暖光」），建议 16 GB 以上显存与 32 GB 内存使用。",
    ),
]


def get_model_by_id(model_id: str) -> Optional[LocalModelSpec]:
    key = (model_id or "").strip().lower()
    for spec in BUILTIN_MODELS:
        if spec.id.lower() == key:
            return spec
    return None
