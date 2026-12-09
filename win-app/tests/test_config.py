"""测试配置持久化与默认值"""

from pathlib import Path

from localgen_studio.config import AppConfig, ConfigStore


def test_config_default_and_roundtrip(tmp_path: Path):
    store = ConfigStore(tmp_path / "config.json")
    cfg = store.load()
    assert cfg.port == 8788
    assert cfg.api_key == "sk-localgen-m4"
    assert cfg.bind_host == "127.0.0.1"
    assert cfg.base_url == "http://127.0.0.1:8788"

    cfg.port = 9001
    cfg.allow_lan = True
    cfg.active_model_id = "realvisxl-inpaint"
    store.save(cfg)

    loaded = store.load()
    assert loaded.port == 9001
    assert loaded.bind_host == "0.0.0.0"
    assert loaded.active_model_id == "realvisxl-inpaint"
