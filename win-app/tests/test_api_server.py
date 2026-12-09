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
