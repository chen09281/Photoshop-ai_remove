"""测试硬件监控解析、推理前处理与全图/局部规则"""

import io
import numpy as np
from PIL import Image
import pytest

from localgen_studio.engine import (
    InferenceEngine,
    compute_mask_coverage,
    extract_mask_l,
    fill_transparent_holes,
    resolve_edit_strength,
)
from localgen_studio.hardware import compute_pressure_label, parse_nvidia_smi_csv


def test_parse_nvidia_smi_csv():
    sample = "NVIDIA GeForce RTX 4070 SUPER, 3072, 12288\n"
    parsed = parse_nvidia_smi_csv(sample)
    assert parsed == ("NVIDIA GeForce RTX 4070 SUPER", 3.0, 12.0)
    assert parse_nvidia_smi_csv("") is None


def test_pressure_thresholds():
    assert compute_pressure_label(8.0, 32.0, 2.0, 12.0) == "PS 共存安全"
    assert compute_pressure_label(24.0, 32.0, 2.0, 12.0) == "内存/显存偏高"
    assert compute_pressure_label(8.0, 32.0, 11.2, 12.0) == "资源紧张"


def test_fill_transparent_holes_preserves_opaque_neighbors():
    img = Image.new("RGBA", (64, 64), (200, 180, 160, 255))
    arr = np.array(img)
    arr[24:40, 24:40, :] = (0, 0, 0, 0)
    holed = Image.fromarray(arr, mode="RGBA")

    filled = fill_transparent_holes(holed)
    assert filled.mode == "RGB"
    center = np.array(filled)[32, 32]
    assert abs(int(center[0]) - 200) <= 15
    assert abs(int(center[1]) - 180) <= 15
    assert abs(int(center[2]) - 160) <= 15


def test_extract_mask_and_strength():
    img = Image.new("RGBA", (64, 64), (100, 100, 100, 255))
    full_mask = extract_mask_l(None, img, (64, 64))
    assert compute_mask_coverage(full_mask) == 1.0
    assert resolve_edit_strength(True) == 0.45
    assert resolve_edit_strength(False) == 0.95


def test_lama_rejects_full_image_edit(monkeypatch):
    engine = InferenceEngine()

    def _fake_load(model_id, hf_endpoint=None, low_vram_offload=True):
        from localgen_studio.models_catalog import get_model_by_id

        spec = get_model_by_id(model_id)
        engine._loaded_model_id = spec.id
        engine._loaded_backend = spec.backend
        engine._pipeline = lambda im, mk: im
        return spec

    monkeypatch.setattr(engine, "load_model", _fake_load)
    buf = io.BytesIO()
    Image.new("RGB", (128, 128), (120, 130, 140)).save(buf, format="PNG")

    with pytest.raises(ValueError, match="不支持「全图编辑」"):
        engine.edit_images(
            model_id="lama-cleaner",
            image_bytes=buf.getvalue(),
            mask_bytes=None,
            prompt="soft light",
        )


def test_prepare_lama_tensors_and_download_urls():
    import torch
    from localgen_studio.engine import get_lama_download_urls, prepare_lama_tensors

    img = Image.new("RGB", (61, 53), (120, 140, 160))
    mask = Image.new("L", (61, 53), 0)
    mask.putpixel((10, 10), 255)
    img_t, mask_t, orig_h, orig_w = prepare_lama_tensors(img, mask, torch.device("cpu"))
    assert (orig_h, orig_w) == (53, 61)
    assert tuple(img_t.shape) == (1, 3, 56, 64)
    assert tuple(mask_t.shape) == (1, 1, 56, 64)
    assert float(mask_t.max()) == 1.0

    urls = get_lama_download_urls("https://hf-mirror.com")
    assert urls[0] == "https://hf-mirror.com/fashn-ai/LaMa/resolve/main/big-lama.pt"
    assert any("github.com/enesmsahin/simple-lama-inpainting" in u for u in urls)

