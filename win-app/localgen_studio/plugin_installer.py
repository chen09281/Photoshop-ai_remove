"""内置 Photoshop UXP 插件定位与一键安装逻辑"""

from dataclasses import dataclass
import json
import os
from pathlib import Path
import shutil
import sys
from typing import Optional


PLUGIN_FOLDER_NAME = "com.threepoint.ps.ai.genfill_1.0.0"


@dataclass
class PluginInstallStatus:
    bundled_available: bool
    bundled_version: str
    installed: bool
    target_dir: str


def get_bundled_plugin_dir() -> Path:
    """获取内置 PS 插件目录（兼容源码运行、PyInstaller 5/6 --onedir/_internal 与 --onefile）"""
    candidates = []
    if getattr(sys, "frozen", False):
        if hasattr(sys, "_MEIPASS"):
            candidates.append(Path(sys._MEIPASS) / "localgen_studio" / "resources" / "ps-plugin")
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "_internal" / "localgen_studio" / "resources" / "ps-plugin")
        candidates.append(exe_dir / "localgen_studio" / "resources" / "ps-plugin")
    candidates.append(Path(__file__).resolve().parent / "resources" / "ps-plugin")

    for cand in candidates:
        if (cand / "manifest.json").exists():
            return cand
    return candidates[-1]


def get_ps_external_plugins_base(appdata_override: Optional[Path] = None) -> Path:
    if appdata_override is not None:
        return appdata_override / "Adobe" / "UXP" / "Plugins" / "External"
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming"))
        return base / "Adobe" / "UXP" / "Plugins" / "External"
    return Path.home() / "Library" / "Application Support" / "Adobe" / "UXP" / "Plugins" / "External"


def get_ps_plugin_target_dir(appdata_override: Optional[Path] = None) -> Path:
    return get_ps_external_plugins_base(appdata_override) / PLUGIN_FOLDER_NAME


def _read_manifest_version(plugin_dir: Path) -> str:
    manifest = plugin_dir / "manifest.json"
    if not manifest.exists():
        return ""
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        return str(data.get("version") or "1.0.0")
    except Exception:
        return "1.0.0"


def get_plugin_install_status(appdata_override: Optional[Path] = None) -> PluginInstallStatus:
    bundled_dir = get_bundled_plugin_dir()
    bundled_ok = (bundled_dir / "manifest.json").exists()
    version = _read_manifest_version(bundled_dir) if bundled_ok else ""
    target_dir = get_ps_plugin_target_dir(appdata_override)
    installed = (target_dir / "manifest.json").exists()
    return PluginInstallStatus(
        bundled_available=bundled_ok,
        bundled_version=version,
        installed=installed,
        target_dir=str(target_dir),
    )


def install_ps_plugin(appdata_override: Optional[Path] = None) -> Path:
    bundled_dir = get_bundled_plugin_dir()
    if not (bundled_dir / "manifest.json").exists():
        raise FileNotFoundError(f"未找到内置 Photoshop 插件资源: {bundled_dir}")

    target_dir = get_ps_plugin_target_dir(appdata_override)
    target_dir.parent.mkdir(parents=True, exist_ok=True)
    if target_dir.exists():
        shutil.rmtree(target_dir)
    shutil.copytree(bundled_dir, target_dir)
    return target_dir
