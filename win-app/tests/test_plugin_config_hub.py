"""PS 插件 API 配置中心与 /v1/ps-plugin/config 接口回归测试"""

import json
from pathlib import Path

from fastapi.testclient import TestClient

from localgen_studio.api_server import create_api_app
from localgen_studio.config import AppConfig
from localgen_studio.engine import InferenceEngine
from localgen_studio.plugin_config_hub import (
    PLUGIN_CONFIG_SCHEMA,
    PSPluginConfigProfile,
    PluginProfileStore,
    build_plugin_config_bundle,
    merge_profile_from_json,
)


def test_plugin_profile_store_and_bundle_roundtrip(tmp_path: Path):
    store = PluginProfileStore(tmp_path / "profile.json")
    profile = PSPluginConfigProfile(
        active_provider="openai-image",
        openai_base_url="https://relay.example.com/v1",
        openai_api_key="sk-secret-relay",
        openai_model="gpt-image-2",
        nano_base_url="https://nano.example.com",
        nano_api_key="sk-nano-test",
        nano_model="gemini-2.5-flash-image",
    )
    store.save(profile)
    loaded = store.load()
    assert loaded.openai_model == "gpt-image-2"
    assert loaded.openai_api_key == "sk-secret-relay"

    cfg = AppConfig(port=8788, api_key="sk-localgen-m4", active_model_id="realvisxl-inpaint")
    bundle_with_keys = build_plugin_config_bundle(loaded, cfg, include_api_keys=True)
    assert bundle_with_keys["schema"] == PLUGIN_CONFIG_SCHEMA
    assert bundle_with_keys["config"]["openaiImage"]["apiKey"] == "sk-secret-relay"
    assert bundle_with_keys["config"]["localgenStudio"]["model"] == "realvisxl-inpaint"

    bundle_redacted = build_plugin_config_bundle(loaded, cfg, include_api_keys=False)
    assert bundle_redacted["config"]["openaiImage"]["apiKey"] == ""
    assert bundle_redacted["config"]["localgenStudio"]["apiKey"] == ""

    # 反向合并且保留既有 Key 不被空值覆盖
    merged = merge_profile_from_json(json.dumps(bundle_redacted), loaded)
    assert merged.openai_api_key == "sk-secret-relay"
    assert merged.nano_api_key == "sk-nano-test"


def test_api_server_ps_plugin_config_endpoint():
    cfg = AppConfig(port=8788, api_key="sk-localgen-m4", active_model_id="lama-cleaner")
    profile = PSPluginConfigProfile(
        active_provider="openai-image",
        openai_base_url="https://my-relay.test/v1",
        openai_api_key="sk-openai-123",
        openai_model="gpt-image-2",
    )
    app = create_api_app(
        get_config=lambda: cfg,
        engine=InferenceEngine(),
        get_plugin_profile=lambda: profile,
    )
    client = TestClient(app)

    # 未带鉴权应返回 401
    unauth = client.get("/v1/ps-plugin/config")
    assert unauth.status_code == 401

    # 带正确 Bearer Key 返回完整配置包
    resp = client.get(
        "/v1/ps-plugin/config",
        headers={"Authorization": "Bearer sk-localgen-m4"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["schema"] == PLUGIN_CONFIG_SCHEMA
    assert data["config"]["openaiImage"]["model"] == "gpt-image-2"
    assert data["config"]["localgenStudio"]["baseUrl"] == "http://127.0.0.1:8788"

    # 经隧道/反代转发（含 X-Forwarded-For 或 CF-Connecting-IP）访问必须拒绝 403，严防泄露云端 Key
    proxied = client.get(
        "/v1/ps-plugin/config",
        headers={
            "Authorization": "Bearer sk-localgen-m4",
            "CF-Connecting-IP": "203.0.113.10",
        },
    )
    assert proxied.status_code == 403

    xff = client.get(
        "/v1/ps-plugin/config",
        headers={
            "Authorization": "Bearer sk-localgen-m4",
            "X-Forwarded-For": "192.168.1.99",
        },
    )
    assert xff.status_code == 403


def test_redacted_export_strips_sensitive_custom_headers():
    profile = PSPluginConfigProfile(
        openai_api_key="sk-secret",
        openai_custom_headers_json='{"Authorization": "Bearer sk-leak", "x-api-key": "k2", "X-App": "ps"}',
        nano_custom_headers_json='{"x-goog-api-key": "gem-secret"}',
    )
    cfg = AppConfig()
    bundle = build_plugin_config_bundle(profile, cfg, include_api_keys=False)
    oai_hdr = bundle["config"]["openaiImage"]["customHeadersJson"]
    nano_hdr = bundle["config"]["nanoBanana"]["customHeadersJson"]
    assert "sk-leak" not in oai_hdr
    assert "x-api-key" not in oai_hdr
    assert "X-App" in oai_hdr
    assert nano_hdr == ""


def test_windows_plugin_installer_preserves_utf8_bom_and_corrupted_ps_json(tmp_path: Path):
    from localgen_studio.plugin_installer import _register_in_ps_json_if_present

    ps_json = tmp_path / "Adobe" / "UXP" / "PluginsInfo" / "v1" / "PS.json"
    ps_json.parent.mkdir(parents=True, exist_ok=True)

    # 1) 带 UTF-8 BOM 且已有其他插件记录的 PS.json 必须完整保留旧记录
    existing = {
        "plugins": [
            {"pluginId": "com.other.existing.plugin", "name": "Other Plugin", "status": "enabled"}
        ]
    }
    ps_json.write_bytes(b"\xef\xbb\xbf" + json.dumps(existing).encode("utf-8"))
    assert _register_in_ps_json_if_present(tmp_path) is True
    updated = json.loads(ps_json.read_text(encoding="utf-8-sig"))
    ids = [p["pluginId"] for p in updated["plugins"]]
    assert "com.other.existing.plugin" in ids
    assert "com.threepoint.ps.ai.genfill" in ids

    # 2) 损坏的 PS.json 不允许被覆盖清空
    corrupted = "{not-valid-json-keep-me"
    ps_json.write_text(corrupted, encoding="utf-8")
    assert _register_in_ps_json_if_present(tmp_path) is False
    assert ps_json.read_text(encoding="utf-8") == corrupted
