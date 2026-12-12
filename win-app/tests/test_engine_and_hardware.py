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


def test_multiple_variants_pass_distinct_generators(monkeypatch):
    engine = InferenceEngine()
    seen_seeds = []

    class FakeResult:
        def __init__(self, val):
            self.images = [Image.new("RGB", (64, 64), (val, val, val))]

    def fake_pipe(**kwargs):
        gen = kwargs.get("generator")
        assert gen is not None
        seed = gen.initial_seed()
        seen_seeds.append(seed)
        return FakeResult(len(seen_seeds) * 40)

    def fake_load(model_id, hf_endpoint=None, low_vram_offload=True):
        from localgen_studio.models_catalog import get_model_by_id

        spec = get_model_by_id(model_id)
        engine._loaded_model_id = spec.id
        engine._loaded_backend = spec.backend
        engine._pipeline = fake_pipe
        return spec

    monkeypatch.setattr(engine, "load_model", fake_load)
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (100, 100, 100)).save(buf, format="PNG")
    outs = engine.edit_images("sdxl-inpaint", buf.getvalue(), None, prompt="warm glow", count=3)
    assert len(outs) == 3
    assert len(set(seen_seeds)) == 3
    assert outs[0] != outs[1] and outs[1] != outs[2]



@pytest.mark.parametrize("external", [False, True])
def test_edit_pipeline_uses_options_and_crops_reference_context(monkeypatch, external):
    from types import SimpleNamespace
    from localgen_studio.models_catalog import get_model_by_id
    from localgen_studio.resources.worker import inference_worker as worker

    pytest.importorskip("torch")
    engine = InferenceEngine()
    calls = []

    def make_png(color):
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), color).save(buf, format="PNG")
        return buf.getvalue()

    def pipeline(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(images=[kwargs["image"]])

    monkeypatch.setattr(engine, "_use_external_worker", lambda: external)
    if external:
        monkeypatch.setattr(engine._worker, "ensure_running", lambda **kwargs: None)
        monkeypatch.setattr(worker, "ensure_loaded", lambda *args: None)
        monkeypatch.setattr(worker, "_loaded_engine", pipeline)
        monkeypatch.setattr(worker, "_loaded_backend", "diffusers-inpaint")

        def post(path, body, timeout):
            assert path == "/edit"
            return worker.edit_images(worker.EditReq(**body))

        monkeypatch.setattr(engine._worker, "post_json", post)
    else:
        monkeypatch.setattr(engine, "load_model", lambda model_id, **kwargs: get_model_by_id(model_id))
        engine._pipeline = pipeline
    outputs = engine.edit_images(
        "sdxl-inpaint", make_png("black"), None, prompt="test", count=2, strength=0.35,
        seed=0, negative_prompt="haze", reference_images=[make_png("red"), make_png("blue")],
    )
    assert [call["generator"].initial_seed() for call in calls] == [0, 1]
    for call in calls:
        assert call["strength"] == 0.35 and call["negative_prompt"] == "haze"
        assert call["image"].size == call["mask_image"].size == (64, 96)
        assert call["image"].getpixel((16, 80)) == (255, 0, 0)
        assert call["image"].getpixel((48, 80)) == (0, 0, 255)
        assert call["mask_image"].getpixel((48, 80)) == 0
    assert all(Image.open(io.BytesIO(item)).size == (64, 64) for item in outputs)


def test_unsupported_edit_options_stop_before_loading(monkeypatch):
    engine = InferenceEngine()
    monkeypatch.setattr(engine, "load_model", lambda *a, **kw: pytest.fail("unexpected load"))
    with pytest.raises(ValueError, match="参考图"):
        engine.edit_images("lama-cleaner", b"", None, "", reference_images=[b"ref"])
    with pytest.raises(ValueError, match="FLUX"):
        engine.edit_images("flux-schnell", b"", None, "")
