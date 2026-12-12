"""Offline checks for the standalone macOS and Colab scripts (no model downloads)."""
import ast
import base64
import importlib.util
import io
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
COLAB = ROOT / "colab/server_openai_inpaint.py"
MAC = ROOT / "mac-app/Sources/LocalGenStudio/Resources/worker/inference_worker.py"


def load_script(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def png(color):
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, format="PNG")
    return buf.getvalue()


def assert_context(call):
    assert call["image"].size == (64, 96)
    assert call["mask_image"].size == call["image"].size
    assert call["image"].getpixel((16, 80)) == (255, 0, 0)
    assert call["image"].getpixel((48, 80)) == (0, 0, 255)
    assert call["mask_image"].getpixel((48, 80)) == 0


def test_mac_worker_applies_edit_parameters():
    worker = load_script(MAC)
    calls = []

    def generate(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(images=[kwargs["image"]])

    worker.ensure_loaded = lambda *args: None
    worker._loaded_kind = "diffusers"
    worker._loaded_engine = generate
    response = TestClient(worker.app).post("/edit", json={
        "model_id": "sdxl-inpaint", "repo_id": "unused", "backend": "Diffusers MPS",
        "count": 2, "strength": 0.36, "seed": 0, "negative_prompt": "haze",
        "image_b64": base64.b64encode(png("black")).decode(),
        "references_b64": [base64.b64encode(png(c)).decode() for c in ["red", "blue"]],
    })
    assert response.status_code == 200, response.text
    assert [call["generator"].initial_seed() for call in calls] == [0, 1]
    for call in calls:
        assert call["strength"] == 0.36 and call["negative_prompt"] == "haze"
        assert_context(call)
    for item in response.json()["images_b64"]:
        assert Image.open(io.BytesIO(base64.b64decode(item))).size == (64, 64)


def test_colab_accepts_both_multipart_formats():
    server = load_script(COLAB)
    server.API_KEY = "test"
    calls = []

    def generate(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(images=[kwargs["image"]])

    server.load_pipeline = lambda: generate
    client = TestClient(server.app)
    for key, colors in [("image[]", ["black", "red", "blue"]), ("image", ["black"])]:
        resp = client.post(
            "/v1/images/edits", headers={"Authorization": "Bearer test"},
            files=[(key, (color + ".png", png(color), "image/png")) for color in colors],
        )
        assert resp.status_code == 200, resp.text
        image = base64.b64decode(resp.json()["data"][0]["b64_json"])
        assert Image.open(io.BytesIO(image)).size == (64, 64)
    assert_context(calls[0])
    assert calls[1]["image"].size == (64, 64)


def test_notebook_embeds_current_server_and_displays_model(capsys):
    notebook = json.loads((COLAB.parent / "PS_AI_Colab_OpenAI_API_Server.ipynb").read_text(encoding="utf-8"))
    source = "".join(notebook["cells"][2]["source"])
    embedded = next(ast.literal_eval(n.value) for n in ast.parse(source).body
                    if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "server_code")
    assert embedded.strip() == COLAB.read_text(encoding="utf-8").strip()
    status = next(line for line in notebook["cells"][3]["source"] if "health_data.get(" in line)
    exec(status, {"health_data": {"model": "test-model"}})
    assert "test-model" in capsys.readouterr().out
