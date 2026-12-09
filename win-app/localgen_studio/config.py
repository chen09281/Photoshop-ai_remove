"""应用配置持久化管理（兼容 Windows %APPDATA% 与 macOS/Linux 测试环境）"""

from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
from typing import Optional


def get_app_data_dir() -> Path:
    if os.name == "nt":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        path = Path(base) / "LocalGenStudio"
    else:
        path = Path.home() / ".localgen_studio_win_dev"
    path.mkdir(parents=True, exist_ok=True)
    return path


@dataclass
class AppConfig:
    host: str = "127.0.0.1"
    port: int = 8788
    api_key: str = "sk-localgen-m4"
    active_model_id: str = "lama-cleaner"
    allow_lan: bool = False
    hf_endpoint: str = "https://hf-mirror.com"
    idle_unload_minutes: int = 5
    low_vram_offload: bool = True
    auto_start_server: bool = True
    minimize_to_tray: bool = True

    @property
    def bind_host(self) -> str:
        return "0.0.0.0" if self.allow_lan else "127.0.0.1"

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"


class ConfigStore:
    def __init__(self, config_path: Optional[Path] = None):
        self.path = config_path or (get_app_data_dir() / "config.json")

    def load(self) -> AppConfig:
        if not self.path.exists():
            cfg = AppConfig()
            self.save(cfg)
            return cfg
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            valid_fields = set(AppConfig.__dataclass_fields__.keys())
            filtered = {k: v for k, v in raw.items() if k in valid_fields}
            return AppConfig(**filtered)
        except Exception:
            return AppConfig()

    def save(self, cfg: AppConfig) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(
            json.dumps(asdict(cfg), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
