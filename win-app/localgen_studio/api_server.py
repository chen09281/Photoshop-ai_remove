"""OpenAI 兼容本地 HTTP API 网关（FastAPI + Uvicorn 后台线程，完整对接 PS UXP 插件）"""

from dataclasses import dataclass
from datetime import datetime
import socket
import threading
import time
from typing import Callable, List, Optional
import uuid

from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .config import AppConfig
from .engine import InferenceEngine, png_bytes_to_b64
from .hardware import capture_hardware_snapshot
from .models_catalog import BUILTIN_MODELS
from .plugin_config_hub import PSPluginConfigProfile, build_plugin_config_bundle


@dataclass
class APILogEntry:
    id: str
    timestamp: str
    endpoint: str
    model_id: str
    prompt: str
    status_code: int
    duration_ms: int
    error_message: str = ""
    preview_png: Optional[bytes] = None


class GenerationPayload(BaseModel):
    model: Optional[str] = None
    prompt: str = ""
    n: int = 1
    size: str = "1024x1024"


def create_api_app(
    get_config: Callable[[], AppConfig],
    engine: InferenceEngine,
    on_log: Optional[Callable[[APILogEntry], None]] = None,
    get_plugin_profile: Optional[Callable[[], PSPluginConfigProfile]] = None,
) -> FastAPI:
    app = FastAPI(title="LocalGen Studio Windows API", version="1.0.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _verify_auth(authorization: Optional[str]) -> None:
        expected = get_config().api_key.strip()
        if not expected:
            return
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Missing Bearer API Key")
        token = authorization[len("Bearer ") :].strip()
        if token != expected:
            raise HTTPException(status_code=401, detail="Invalid API Key")

    def _record(
        endpoint: str,
        model_id: str,
        prompt: str,
        status_code: int,
        start_ts: float,
        error_message: str = "",
        preview_png: Optional[bytes] = None,
    ) -> None:
        if not on_log:
            return
        entry = APILogEntry(
            id=uuid.uuid4().hex[:8],
            timestamp=datetime.now().strftime("%H:%M:%S"),
            endpoint=endpoint,
            model_id=model_id,
            prompt=prompt,
            status_code=status_code,
            duration_ms=int((time.time() - start_ts) * 1000),
            error_message=error_message,
            preview_png=preview_png,
        )
        try:
            on_log(entry)
        except Exception:
            pass

    @app.get("/health")
    def health():
        cfg = get_config()
        snap = capture_hardware_snapshot()
        return {
            "ok": True,
            "platform": "windows",
            "device": snap.device,
            "gpu_name": snap.gpu_name,
            "vram_used_gb": snap.vram_used_gb,
            "vram_total_gb": snap.vram_total_gb,
            "memory_used_gb": snap.ram_used_gb,
            "memory_total_gb": snap.ram_total_gb,
            "memory_pressure": snap.pressure_label,
            "active_model": engine.loaded_model_id or cfg.active_model_id,
        }

    @app.get("/v1/models")
    def list_models(authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        now = int(time.time())
        return {
            "object": "list",
            "data": [
                {
                    "id": m.id,
                    "object": "model",
                    "created": now,
                    "owned_by": "localgen-studio-windows",
                }
                for m in BUILTIN_MODELS
            ],
        }

    _PROXY_HEADERS = (
        "x-forwarded-for",
        "cf-connecting-ip",
        "x-real-ip",
        "forwarded",
        "true-client-ip",
    )

    def _require_localhost_direct(request: Request) -> None:
        """配置同步接口仅允许本机回环直连，防止通过局域网或 Cloudflare 隧道共享推理服务时暴露云端 API Key"""
        host = (request.client.host if request.client else "").strip().lower()
        if host.startswith("::ffff:"):
            host = host[len("::ffff:") :]
        is_loopback = host in ("127.0.0.1", "::1", "localhost", "testclient")
        has_proxy_hdr = any(request.headers.get(h) for h in _PROXY_HEADERS)
        if not is_loopback or has_proxy_hdr:
            raise HTTPException(
                status_code=403,
                detail="Configuration sync is restricted to localhost direct connections only.",
            )

    @app.get("/v1/ps-plugin/config")
    def ps_plugin_config(
        request: Request,
        authorization: Optional[str] = Header(default=None),
    ):
        _require_localhost_direct(request)
        _verify_auth(authorization)
        cfg = get_config()
        profile = get_plugin_profile() if get_plugin_profile else PSPluginConfigProfile()
        return build_plugin_config_bundle(
            profile=profile,
            app_config=cfg,
            loaded_model_id=engine.loaded_model_id or cfg.active_model_id,
            include_api_keys=True,
            source="LocalGen Studio (Windows)",
        )

    @app.post("/v1/images/edits")
    # 同步端点由 FastAPI 在线程池执行，模型锁和推理不会阻塞事件循环。
    def images_edits(
        image: UploadFile = File(...),
        mask: Optional[UploadFile] = File(default=None),
        prompt: str = Form(default=""),
        model: Optional[str] = Form(default=None),
        n: int = Form(default=1),
        quality: str = Form(default="auto"),
        strength: Optional[float] = Form(default=None, gt=0, le=1),
        seed: Optional[int] = Form(default=None, ge=0, le=2**53 - 4),
        negative_prompt: str = Form(default=""),
        reference_images: Optional[List[UploadFile]] = File(default=None),
        authorization: Optional[str] = Header(default=None),
    ):
        _verify_auth(authorization)
        cfg = get_config()
        target_model = (model or cfg.active_model_id).strip()
        start_ts = time.time()
        try:
            if len(reference_images or []) > 4:
                raise ValueError("最多支持 4 张参考图")
            image_bytes = image.file.read()
            mask_bytes = mask.file.read() if mask is not None else None
            outputs = engine.edit_images(
                model_id=target_model,
                image_bytes=image_bytes,
                mask_bytes=mask_bytes,
                prompt=prompt,
                count=n,
                quality=quality,
                strength=strength,
                seed=seed,
                negative_prompt=negative_prompt,
                reference_images=[ref.file.read() for ref in reference_images or []],
                hf_endpoint=cfg.hf_endpoint,
                low_vram_offload=cfg.low_vram_offload,
            )
            _record(
                "/v1/images/edits",
                target_model,
                prompt,
                200,
                start_ts,
                preview_png=outputs[0] if outputs else None,
            )
            return {
                "created": int(time.time()),
                "data": [
                    {"b64_json": png_bytes_to_b64(item), **({"seed": seed + i} if seed is not None else {})}
                    for i, item in enumerate(outputs)
                ],
            }
        except ValueError as exc:
            _record("/v1/images/edits", target_model, prompt, 400, start_ts, error_message=str(exc))
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            _record("/v1/images/edits", target_model, prompt, 500, start_ts, error_message=str(exc))
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/v1/images/generations")
    def images_generations(
        payload: GenerationPayload,
        authorization: Optional[str] = Header(default=None),
    ):
        _verify_auth(authorization)
        cfg = get_config()
        target_model = (payload.model or cfg.active_model_id).strip()
        start_ts = time.time()
        try:
            outputs = engine.generate_images(
                model_id=target_model,
                prompt=payload.prompt,
                count=payload.n,
                size=payload.size,
                hf_endpoint=cfg.hf_endpoint,
                low_vram_offload=cfg.low_vram_offload,
            )
            _record(
                "/v1/images/generations",
                target_model,
                payload.prompt,
                200,
                start_ts,
                preview_png=outputs[0] if outputs else None,
            )
            return {
                "created": int(time.time()),
                "data": [{"b64_json": png_bytes_to_b64(item)} for item in outputs],
            }
        except ValueError as exc:
            _record("/v1/images/generations", target_model, payload.prompt, 400, start_ts, error_message=str(exc))
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            _record("/v1/images/generations", target_model, payload.prompt, 500, start_ts, error_message=str(exc))
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    return app


def assert_port_available(host: str, port: int) -> None:
    """启动前检测本地端口是否已被占用，避免后台线程静默失败"""
    probe_host = "127.0.0.1" if host in ("0.0.0.0", "") else host
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((probe_host, port))
        except OSError as exc:
            raise OSError(
                f"端口 {port} 已被占用（可能已有 LocalGen Studio 正在运行），请在「偏好设置」更换端口或关闭重复实例。"
            ) from exc


class LocalServerThread:
    """在后台线程中托管 Uvicorn HTTP 服务，支持热启停、端口冲突检测与无控制台安全日志"""

    def __init__(self, app: FastAPI, on_error: Optional[Callable[[str], None]] = None):
        self._app = app
        self._on_error = on_error
        self._server = None
        self._thread: Optional[threading.Thread] = None
        self._running = False

    @property
    def is_running(self) -> bool:
        return self._running

    def start(self, host: str, port: int) -> None:
        if self._running:
            return
        assert_port_available(host, port)
        import uvicorn

        # 关键修复：log_config=None 避免 Windows pythonw.exe / PyInstaller --windowed 下
        # uvicorn DefaultFormatter 调用 sys.stderr.isatty() 抛出 AttributeError
        config = uvicorn.Config(
            self._app,
            host=host,
            port=port,
            log_level="warning",
            access_log=False,
            log_config=None,
        )
        self._server = uvicorn.Server(config)
        self._running = True

        def _run():
            try:
                self._server.run()
            except Exception as exc:
                if self._on_error:
                    try:
                        self._on_error(str(exc))
                    except Exception:
                        pass
            finally:
                self._running = False

        self._thread = threading.Thread(target=_run, daemon=True, name="LocalGenAPIServer")
        self._thread.start()

    def stop(self) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=3.0)
        self._running = False
        self._server = None
        self._thread = None
