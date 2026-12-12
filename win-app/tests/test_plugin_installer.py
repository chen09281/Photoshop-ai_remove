"""测试 win-app 内置 PS UXP 插件资源与一键安装逻辑"""

from pathlib import Path

from localgen_studio.plugin_installer import (
    PLUGIN_FOLDER_NAME,
    get_bundled_plugin_dir,
    get_plugin_install_status,
    install_ps_plugin,
)


def test_bundled_plugin_exists_and_installs(tmp_path: Path):
    bundled = get_bundled_plugin_dir()
    assert (bundled / "manifest.json").exists()
    assert (bundled / "bundle.js").exists()
    assert (bundled / "index.html").exists()

    before = get_plugin_install_status(appdata_override=tmp_path)
    assert before.bundled_available is True
    assert before.bundled_version == "1.0.0"
    assert before.installed is False

    target = install_ps_plugin(appdata_override=tmp_path)
    assert target == tmp_path / "Adobe" / "UXP" / "Plugins" / "External" / PLUGIN_FOLDER_NAME
    assert (target / "manifest.json").exists()
    assert (target / "bundle.js").exists()

    after = get_plugin_install_status(appdata_override=tmp_path)
    assert after.installed is True


def test_install_ps_plugin_updates_existing_ps_json(tmp_path: Path):
    import json

    ps_json = tmp_path / "Adobe" / "UXP" / "PluginsInfo" / "v1" / "PS.json"
    ps_json.parent.mkdir(parents=True, exist_ok=True)
    ps_json.write_text(
        json.dumps({"plugins": [{"pluginId": "other.plugin", "status": "enabled"}]}),
        encoding="utf-8",
    )

    install_ps_plugin(appdata_override=tmp_path)
    data = json.loads(ps_json.read_text(encoding="utf-8"))
    ids = [p["pluginId"] for p in data["plugins"]]
    assert "other.plugin" in ids
    assert "com.threepoint.ps.ai.genfill" in ids
