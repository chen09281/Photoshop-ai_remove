"""LocalGen Studio Windows 启动入口（默认启动 PySide6 桌面界面；支持 --headless 与 --self-check）"""

import argparse
import importlib
import importlib.metadata
import os
import sys
import traceback
from pathlib import Path
from typing import List, Optional, Tuple


REQUIRED_RUNTIME_MODULES = [
    "PySide6.QtCore",
    "PySide6.QtGui",
    "PySide6.QtWidgets",
    "fastapi",
    "uvicorn",
    "python_multipart",
    "PIL",
    "psutil",
    "numpy",
    "localgen_studio.ui.main_window",
]

REQUIRED_METADATA_PACKAGES = [
    "fastapi",
    "uvicorn",
    "python-multipart",
]


def ensure_stdio_for_windowed(log_dir: Optional[Path] = None) -> Optional[Path]:
    """
    Windows 下通过 pythonw.exe 或 PyInstaller --windowed 启动时，
    sys.stdout / sys.stderr 均为 None，会导致 uvicorn、tqdm 或 simple-lama-inpainting 写 stderr 时崩溃。
    此函数自动将缺失的标准流重定向到 runtime.log。
    """
    if sys.stdout is not None and sys.stderr is not None:
        return None
    from localgen_studio.config import get_app_data_dir

    target_dir = log_dir or get_app_data_dir()
    target_dir.mkdir(parents=True, exist_ok=True)
    log_path = target_dir / "runtime.log"
    stream = open(log_path, "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = stream
    if sys.stderr is None:
        sys.stderr = stream
    return log_path


def run_self_check(
    modules: Optional[List[str]] = None,
    metadata_packages: Optional[List[str]] = None,
) -> Tuple[bool, List[str]]:
    """校验运行环境/打包产物是否完整（所有关键模块、包元数据与内置 PS 插件）"""
    errors: List[str] = []
    for mod in (modules if modules is not None else REQUIRED_RUNTIME_MODULES):
        try:
            importlib.import_module(mod)
        except Exception as exc:
            errors.append(f"缺少模块 {mod}: {exc}")

    for pkg in (metadata_packages if metadata_packages is not None else REQUIRED_METADATA_PACKAGES):
        try:
            importlib.metadata.version(pkg)
        except Exception as exc:
            errors.append(f"缺少包元数据 {pkg}: {exc}")

    try:
        from localgen_studio.engine import get_bundled_worker_script
        from localgen_studio.plugin_installer import get_plugin_install_status

        st = get_plugin_install_status()
        if not st.bundled_available:
            errors.append("缺少内置 Photoshop 插件资源 (localgen_studio/resources/ps-plugin/manifest.json)")
        if not get_bundled_worker_script().is_file():
            errors.append("缺少内置推理 Worker 脚本 (localgen_studio/resources/worker/inference_worker.py)")
    except Exception as exc:
        errors.append(f"检查内置资源失败: {exc}")

    return (len(errors) == 0), errors


def _show_fatal_error(title: str, detail: str) -> None:
    from localgen_studio.config import get_app_data_dir

    crash_path = get_app_data_dir() / "crash.log"
    try:
        crash_path.write_text(detail, encoding="utf-8")
    except Exception:
        pass

    short_msg = (
        f"LocalGen Studio 启动时遇到错误：\n\n{detail.splitlines()[-1] if detail.splitlines() else detail}\n\n"
        f"完整日志已保存至：\n{crash_path}"
    )
    if os.name == "nt":
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(0, short_msg, title, 0x10)
            return
        except Exception:
            pass
    if sys.stderr is not None:
        sys.stderr.write(short_msg + "\n")


def main() -> int:
    try:
        ensure_stdio_for_windowed()

        # 抢在导入 diffusers / huggingface_hub 之前设置国内镜像环境变量
        from localgen_studio.config import ConfigStore, get_app_data_dir

        initial_cfg = ConfigStore().load()
        if initial_cfg.hf_endpoint and initial_cfg.hf_endpoint.strip():
            os.environ["HF_ENDPOINT"] = initial_cfg.hf_endpoint.strip()

        parser = argparse.ArgumentParser(description="LocalGen Studio for Windows")
        parser.add_argument(
            "--headless",
            action="store_true",
            help="无界面模式，仅启动 OpenAI 兼容 HTTP API 网关",
        )
        parser.add_argument(
            "--self-check",
            action="store_true",
            help="校验全部依赖、元数据与内置 PS 插件是否完整（用于打包后冒烟验证）",
        )
        args = parser.parse_args()

        if args.self_check:
            ok, errors = run_self_check()
            report_path = get_app_data_dir() / "self_check.log"
            report_text = "SELF_CHECK_OK\n" if ok else ("SELF_CHECK_FAILED:\n" + "\n".join(errors) + "\n")
            try:
                report_path.write_text(report_text, encoding="utf-8")
            except Exception:
                pass
            if sys.stdout is not None:
                sys.stdout.write(report_text)
                sys.stdout.flush()
            return 0 if ok else 2

        if args.headless:
            import uvicorn
            from localgen_studio.api_server import create_api_app
            from localgen_studio.engine import InferenceEngine
            from localgen_studio.plugin_config_hub import PluginProfileStore

            profile_store = PluginProfileStore()
            engine = InferenceEngine(on_status=lambda m: print(f"[LocalGen] {m}", flush=True))
            app = create_api_app(
                get_config=lambda: initial_cfg,
                engine=engine,
                get_plugin_profile=lambda: profile_store.load(),
            )
            print(
                f"LocalGen Studio Headless API running at http://{initial_cfg.bind_host}:{initial_cfg.port}",
                flush=True,
            )
            uvicorn.run(app, host=initial_cfg.bind_host, port=initial_cfg.port, log_config=None)
            return 0

        from PySide6.QtWidgets import QApplication
        from localgen_studio.ui.main_window import MainWindow

        qt_app = QApplication(sys.argv)
        qt_app.setQuitOnLastWindowClosed(False)
        win = MainWindow()
        win.showNormal()
        win.raise_()
        win.activateWindow()
        return qt_app.exec()
    except Exception:
        _show_fatal_error("LocalGen Studio 启动失败", traceback.format_exc())
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
