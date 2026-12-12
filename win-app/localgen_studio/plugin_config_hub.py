"""Photoshop UXP 插件 API 配置中心（与 Mac 版 / PS 插件 ps-ai-genfill-config-v1 完全互通）"""

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Any, Dict, List, Optional, Tuple
import urllib.error
import urllib.request

from .config import AppConfig, get_app_data_dir

PLUGIN_CONFIG_SCHEMA = "ps-ai-genfill-config-v1"
_SENSITIVE_HEADER_RE = re.compile(
    r"(auth|api[-_]?key|token|secret|cookie|bearer|credential|pass)",
    re.IGNORECASE,
)


def redact_sensitive_headers_json(raw_json: str) -> str:
    """在关闭「包含 API Key」导出时，清除自定义请求头中的敏感凭证（如 Authorization / x-api-key）"""
    trimmed = (raw_json or "").strip()
    if not trimmed:
        return ""
    try:
        parsed = json.loads(trimmed)
        if not isinstance(parsed, dict):
            return ""
        clean = {k: v for k, v in parsed.items() if not _SENSITIVE_HEADER_RE.search(str(k))}
        return json.dumps(clean, ensure_ascii=False) if clean else ""
    except Exception:
        return ""


@dataclass
class PSPluginConfigProfile:
    active_provider: str = "localgen-studio"

    # Nano Banana (Gemini Image)
    nano_enabled: bool = True
    nano_base_url: str = "https://generativelanguage.googleapis.com"
    nano_api_key: str = ""
    nano_model: str = "gemini-2.5-flash-image"
    nano_protocol: str = "gemini-native"
    nano_custom_headers_json: str = ""

    # Image2 / OpenAI 兼容（含第三方中转站）
    openai_enabled: bool = True
    openai_base_url: str = "https://api.openai.com"
    openai_api_key: str = ""
    openai_model: str = "gpt-image-1"
    openai_quality: str = "auto"
    openai_custom_headers_json: str = ""

    # 可选第三方本地引擎地址
    comfyui_base_url: str = "http://127.0.0.1:8188"
    sd_webui_base_url: str = "http://127.0.0.1:7860"


class PluginProfileStore:
    def __init__(self, path: Optional[Path] = None):
        self.path = path or (get_app_data_dir() / "ps_plugin_profile.json")

    def load(self) -> PSPluginConfigProfile:
        if not self.path.exists():
            profile = PSPluginConfigProfile()
            self.save(profile)
            return profile
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            valid = set(PSPluginConfigProfile.__dataclass_fields__.keys())
            filtered = {k: v for k, v in raw.items() if k in valid}
            return PSPluginConfigProfile(**filtered)
        except Exception:
            return PSPluginConfigProfile()

    def save(self, profile: PSPluginConfigProfile) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(
            json.dumps(asdict(profile), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )


def build_plugin_config_bundle(
    profile: PSPluginConfigProfile,
    app_config: AppConfig,
    loaded_model_id: Optional[str] = None,
    include_api_keys: bool = True,
    source: str = "LocalGen Studio (Windows)",
) -> Dict[str, Any]:
    """生成 PS UXP 插件可直接导入或一键同步的 ps-ai-genfill-config-v1 字典"""
    local_model = (loaded_model_id or app_config.active_model_id or "lama-cleaner").strip()
    return {
        "schema": PLUGIN_CONFIG_SCHEMA,
        "exportedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": source,
        "config": {
            "activeProvider": profile.active_provider,
            "nanoBanana": {
                "enabled": profile.nano_enabled,
                "baseUrl": profile.nano_base_url.strip(),
                "apiKey": profile.nano_api_key.strip() if include_api_keys else "",
                "model": profile.nano_model.strip(),
                "protocol": profile.nano_protocol,
                "customHeadersJson": (
                    profile.nano_custom_headers_json.strip()
                    if include_api_keys
                    else redact_sensitive_headers_json(profile.nano_custom_headers_json)
                ),
            },
            "openaiImage": {
                "enabled": profile.openai_enabled,
                "baseUrl": profile.openai_base_url.strip(),
                "apiKey": profile.openai_api_key.strip() if include_api_keys else "",
                "model": profile.openai_model.strip(),
                "quality": profile.openai_quality,
                "customHeadersJson": (
                    profile.openai_custom_headers_json.strip()
                    if include_api_keys
                    else redact_sensitive_headers_json(profile.openai_custom_headers_json)
                ),
            },
            "localgenStudio": {
                "enabled": True,
                "baseUrl": app_config.base_url.strip(),
                "apiKey": app_config.api_key.strip() if include_api_keys else "",
                "model": local_model,
                "quality": "auto",
                "customHeadersJson": "",
            },
            "comfyui": {
                "enabled": True,
                "baseUrl": profile.comfyui_base_url.strip(),
            },
            "sdWebui": {
                "enabled": True,
                "baseUrl": profile.sd_webui_base_url.strip(),
            },
        },
    }


def merge_profile_from_json(
    raw_text: str,
    current: PSPluginConfigProfile,
) -> PSPluginConfigProfile:
    """从 PS 插件导出文件或配置 JSON 中无损合并到桌面端 Profile"""
    parsed = json.loads(raw_text)
    if not isinstance(parsed, dict):
        raise ValueError("配置根节点必须是 JSON 对象")
    cfg = parsed.get("config") if isinstance(parsed.get("config"), dict) else parsed

    next_p = PSPluginConfigProfile(**asdict(current))
    if isinstance(cfg.get("activeProvider"), str) and cfg["activeProvider"].strip():
        next_p.active_provider = cfg["activeProvider"].strip()

    nano = cfg.get("nanoBanana")
    if isinstance(nano, dict):
        if isinstance(nano.get("enabled"), bool):
            next_p.nano_enabled = nano["enabled"]
        if isinstance(nano.get("baseUrl"), str) and nano["baseUrl"].strip():
            next_p.nano_base_url = nano["baseUrl"].strip()
        if isinstance(nano.get("apiKey"), str) and nano["apiKey"].strip():
            next_p.nano_api_key = nano["apiKey"].strip()
        if isinstance(nano.get("model"), str) and nano["model"].strip():
            next_p.nano_model = nano["model"].strip()
        if isinstance(nano.get("protocol"), str) and nano["protocol"].strip():
            next_p.nano_protocol = nano["protocol"].strip()
        if isinstance(nano.get("customHeadersJson"), str):
            next_p.nano_custom_headers_json = nano["customHeadersJson"].strip()

    openai = cfg.get("openaiImage")
    if isinstance(openai, dict):
        if isinstance(openai.get("enabled"), bool):
            next_p.openai_enabled = openai["enabled"]
        if isinstance(openai.get("baseUrl"), str) and openai["baseUrl"].strip():
            next_p.openai_base_url = openai["baseUrl"].strip()
        if isinstance(openai.get("apiKey"), str) and openai["apiKey"].strip():
            next_p.openai_api_key = openai["apiKey"].strip()
        if isinstance(openai.get("model"), str) and openai["model"].strip():
            next_p.openai_model = openai["model"].strip()
        if isinstance(openai.get("quality"), str) and openai["quality"].strip():
            next_p.openai_quality = openai["quality"].strip()
        if isinstance(openai.get("customHeadersJson"), str):
            next_p.openai_custom_headers_json = openai["customHeadersJson"].strip()

    comfy = cfg.get("comfyui")
    if isinstance(comfy, dict) and isinstance(comfy.get("baseUrl"), str) and comfy["baseUrl"].strip():
        next_p.comfyui_base_url = comfy["baseUrl"].strip()

    sd = cfg.get("sdWebui")
    if isinstance(sd, dict) and isinstance(sd.get("baseUrl"), str) and sd["baseUrl"].strip():
        next_p.sd_webui_base_url = sd["baseUrl"].strip()

    return next_p


def fetch_remote_models(
    base_url: str,
    api_key: str,
    is_gemini_native: bool = False,
    timeout: float = 15.0,
) -> Tuple[bool, str, List[str]]:
    """测试云端 API 连通性并拉取可用模型列表"""
    clean_base = base_url.strip().rstrip("/")
    clean_key = api_key.strip()
    if not clean_base:
        return False, "请先填写 Base URL", []
    if not clean_key:
        return False, "请先填写 API Key", []

    if is_gemini_native:
        target = f"{clean_base}/v1beta/models?key={clean_key}"
        headers = {"User-Agent": "LocalGenStudio/1.0"}
    else:
        target = f"{clean_base}/models" if clean_base.endswith("/v1") else f"{clean_base}/v1/models"
        headers = {
            "Authorization": f"Bearer {clean_key}",
            "User-Agent": "LocalGenStudio/1.0",
        }

    req = urllib.request.Request(target, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            obj = json.loads(raw)
            models: List[str] = []
            if isinstance(obj.get("data"), list):
                models = [str(item["id"]) for item in obj["data"] if isinstance(item, dict) and item.get("id")]
            elif isinstance(obj.get("models"), list):
                models = [
                    str(item["name"]).replace("models/", "")
                    for item in obj["models"]
                    if isinstance(item, dict) and item.get("name")
                ]

            def _sort_key(name: str) -> Tuple[int, str]:
                low = name.lower()
                is_img = any(k in low for k in ("image", "flux", "dall", "banana"))
                return (0 if is_img else 1, low)

            models.sort(key=_sort_key)
            return True, f"连接成功，共获取到 {len(models)} 个模型", models
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:120]
        except Exception:
            pass
        return False, f"连接失败 (HTTP {exc.code}) {body}".strip(), []
    except Exception as exc:
        return False, f"网络错误: {exc}", []
