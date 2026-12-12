"""测试 OpenAI 兼容 API 网关端到端（/health, /v1/models, /v1/images/edits, /v1/images/generations）"""

import base64
import io
from PIL import Image
from fastapi.testclient import TestClient

from localgen_studio.api_server import APILogEntry, create_api_app
from localgen_studio.config import AppConfig


class FakeEngine:
    def __init__(self):
        self.loaded_model_id = "realvisxl-inpaint"

    def _sample_png(self) -> bytes:
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (42, 128, 220)).save(buf, format="PNG")
        return buf.getvalue()

    def edit_images(self, **kwargs):
        n = int(kwargs.get("count", 1))
        return [self._sample_png() for _ in range(n)]

    def generate_images(self, **kwargs):
        n = int(kwargs.get("count", 1))
        return [self._sample_png() for _ in range(n)]


def test_api_endpoints_and_auth():
    cfg = AppConfig(api_key="sk-test-win", active_model_id="realvisxl-inpaint")
    logs: list[APILogEntry] = []
    app = create_api_app(lambda: cfg, FakeEngine(), on_log=logs.append)
    client = TestClient(app)

    # 1. /health 免鉴权
    r_health = client.get("/health")
    assert r_health.status_code == 200
    body = r_health.json()
    assert body["ok"] is True
    assert body["platform"] == "windows"
    assert body["active_model"] == "realvisxl-inpaint"

    # 2. /v1/models 鉴权校验
    assert client.get("/v1/models").status_code == 401
    r_models = client.get("/v1/models", headers={"Authorization": "Bearer sk-test-win"})
    assert r_models.status_code == 200
    model_ids = [item["id"] for item in r_models.json()["data"]]
    assert "lama-cleaner" in model_ids
    assert "realvisxl-inpaint" in model_ids

    # 3. /v1/images/edits Multipart 端到端
    img_buf = io.BytesIO()
    Image.new("RGBA", (64, 64), (200, 200, 200, 255)).save(img_buf, format="PNG")
    r_edit = client.post(
        "/v1/images/edits",
        headers={"Authorization": "Bearer sk-test-win"},
        files={"image": ("input.png", img_buf.getvalue(), "image/png")},
        data={"prompt": "warm volumetric sunbeams", "model": "realvisxl-inpaint", "n": "2"},
    )
    assert r_edit.status_code == 200
    edit_data = r_edit.json()["data"]
    assert len(edit_data) == 2
    decoded = base64.b64decode(edit_data[0]["b64_json"])
    assert Image.open(io.BytesIO(decoded)).size == (64, 64)

    # 4. /v1/images/generations JSON 端到端
    r_gen = client.post(
        "/v1/images/generations",
        headers={"Authorization": "Bearer sk-test-win"},
        json={"model": "flux-schnell", "prompt": "minimalist studio desk", "n": 1},
    )
    assert r_gen.status_code == 200
    assert len(r_gen.json()["data"]) == 1
    assert len(logs) == 2


def test_edit_parameters_and_multiple_references():
    class SpyEngine(FakeEngine):
        def edit_images(self, **kwargs):
            self.received = kwargs
            return super().edit_images(**kwargs)

    engine = SpyEngine()
    client = TestClient(create_api_app(lambda: AppConfig(api_key=""), engine))
    response = client.post(
        "/v1/images/edits",
        files=[
            ("image", ("base.png", engine._sample_png(), "image/png")),
            ("reference_images", ("a.jpg", b"a", "image/jpeg")),
            ("reference_images", ("b.webp", b"b", "image/webp")),
        ],
        data={"model": "sdxl-inpaint", "n": "2", "seed": "0", "strength": "0.55", "negative_prompt": "blur"},
    )
    assert response.status_code == 200
    assert [item["seed"] for item in response.json()["data"]] == [0, 1]
    assert engine.received["seed"] == 0
    assert engine.received["strength"] == 0.55
    assert engine.received["negative_prompt"] == "blur"
    assert engine.received["reference_images"] == [b"a", b"b"]


def test_inference_does_not_block_api_loop():
    import asyncio
    import threading
    import httpx

    started = threading.Event()
    release = threading.Event()

    class SlowEngine(FakeEngine):
        def edit_images(self, **kwargs):
            started.set()
            if not release.wait(3):
                raise RuntimeError("model list was blocked by inference")
            return super().edit_images(**kwargs)

    async def scenario():
        engine = SlowEngine()
        app = create_api_app(lambda: AppConfig(api_key=""), engine)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            task = asyncio.create_task(client.post(
                "/v1/images/edits", files={"image": ("base.png", engine._sample_png(), "image/png")}
            ))
            try:
                assert await asyncio.to_thread(started.wait, 2)
                assert (await client.get("/v1/models")).status_code == 200
            finally:
                release.set()
            assert (await task).status_code == 200

    asyncio.run(scenario())
