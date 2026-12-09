"""AI 推理环境检测与应用内一键补全（同时支持源码 .venv 与轻量打包版 .exe 的外部 ai_venv）"""

from dataclasses import dataclass
import importlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from typing import Callable, List, Optional

from .mirrors import MirrorCandidate, PYPI_MIRRORS, pick_fastest_mirror, rank_mirrors


TORCH_CUDA_MIRRORS: List[MirrorCandidate] = [
    MirrorCandidate(
        name="南京大学 CUDA源",
        url="https://mirror.nju.edu.cn/pytorch/whl/cu124",
        probe_path="/torch/",
    ),
    MirrorCandidate(
        name="阿里云 CUDA源",
        url="https://mirrors.aliyun.com/pytorch-wheels/cu124",
        probe_path="/",
    ),
    MirrorCandidate(
        name="PyTorch 官方CUDA",
        url="https://download.pytorch.org/whl/cu124",
        probe_path="/torch/",
    ),
]

TORCH_CPU_MIRRORS: List[MirrorCandidate] = [
    MirrorCandidate(
        name="南京大学 CPU源",
        url="https://mirror.nju.edu.cn/pytorch/whl/cpu",
        probe_path="/torch/",
    ),
    MirrorCandidate(
        name="PyTorch 官方CPU",
        url="https://download.pytorch.org/whl/cpu",
        probe_path="/torch/",
    ),
]

AI_CORE_MODULES = [
    ("torch", "PyTorch 深度学习引擎"),
    ("torchvision", "TorchVision 图像算子"),
    ("diffusers", "Diffusers 扩散修图管线"),
    ("transformers", "Transformers 文本编码器"),
    ("accelerate", "Accelerate 显存卸载加速"),
    ("safetensors", "SafeTensors 模型权重加载"),
    ("cv2", "OpenCV 图像预处理"),
]

# 外部 Worker 需要的额外基础依赖（如果独立创建 ai_venv，也一并补齐 fastapi/uvicorn/pillow/numpy）
WORKER_BASE_PACKAGES = [
    "fastapi>=0.115.0",
    "uvicorn>=0.32.0",
    "pillow>=10.4.0",
    "numpy>=1.26.0",
    "opencv-python-headless>=4.10.0",
    "diffusers>=0.31.0",
    "transformers>=4.46.0",
    "accelerate>=1.0.0",
    "safetensors>=0.4.5",
]


@dataclass
class EnvCheckResult:
    ready: bool
    missing_modules: List[str]
    has_nvidia_gpu: bool
    torch_installed: bool
    torch_has_cuda: bool
    needs_cuda_upgrade: bool
    can_auto_install: bool
    summary: str
    ai_python_path: Optional[str] = None


def has_nvidia_gpu() -> bool:
    return shutil.which("nvidia-smi") is not None


def get_global_ai_venv_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
        return base / "LocalGenStudio" / "ai_venv"
    return Path.home() / ".localgen_studio_win_dev" / "ai_venv"


def _venv_python_path(venv_dir: Path) -> Path:
    if os.name == "nt":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def resolve_ai_python(is_frozen: Optional[bool] = None) -> Optional[Path]:
    """
    自动查找用于 AI 推理的 Python 解释器：
    1. 源码运行：直接使用当前虚拟环境的 python.exe
    2. 轻量打包 .exe 运行：优先复用同项目目录的 win-app/.venv，其次使用 %LOCALAPPDATA%/LocalGenStudio/ai_venv
    """
    frozen = getattr(sys, "frozen", False) if is_frozen is None else is_frozen
    if not frozen:
        py = Path(sys.executable)
        if py.name.lower() == "pythonw.exe":
            alt = py.with_name("python.exe")
            if alt.is_file():
                return alt
        return py

    exe_dir = Path(sys.executable).resolve().parent
    candidates = [
        _venv_python_path(exe_dir / ".venv"),
        _venv_python_path(exe_dir.parent / ".venv"),
        _venv_python_path(exe_dir.parent.parent / ".venv"),
        _venv_python_path(get_global_ai_venv_dir()),
    ]
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


def _module_exists(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except Exception:
        return False


def _probe_external_python(py_exe: Path) -> tuple[List[str], bool]:
    """通过子进程快速探测外部 ai_venv 缺失的模块与 CUDA 状态"""
    probe_code = (
        "import importlib.util, json;"
        "mods=['torch','torchvision','diffusers','transformers','accelerate','safetensors','cv2','fastapi','uvicorn'];"
        "missing=[m for m in mods if importlib.util.find_spec(m) is None];"
        "cuda=False\n"
        "if 'torch' not in missing:\n"
        "  try:\n"
        "    import torch\n"
        "    cuda=bool(torch.cuda.is_available() or '+cu' in getattr(torch,'__version__',''))\n"
        "  except Exception: pass\n"
        "print(json.dumps({'missing':missing,'cuda':cuda}))"
    )
    try:
        out = subprocess.check_output(
            [str(py_exe), "-c", probe_code],
            text=True,
            timeout=25,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        data = json.loads(out.strip().splitlines()[-1])
        return list(data.get("missing", [])), bool(data.get("cuda", False))
    except Exception:
        return [m for m, _ in AI_CORE_MODULES], False


def check_ai_environment(
    module_checker: Optional[Callable[[str], bool]] = None,
    nvidia_detector: Callable[[], bool] = has_nvidia_gpu,
    cuda_checker: Optional[Callable[[], bool]] = None,
    is_frozen: Optional[bool] = None,
) -> EnvCheckResult:
    """检测 AI 推理环境状态（同时支持源码模式与轻量打包版 .exe 的外部 ai_venv 模式）"""
    importlib.invalidate_caches()
    frozen = getattr(sys, "frozen", False) if is_frozen is None else is_frozen
    gpu_present = nvidia_detector()

    if frozen and module_checker is None:
        ai_py = resolve_ai_python(is_frozen=True)
        if ai_py is None:
            return EnvCheckResult(
                ready=False,
                missing_modules=[m for m, _ in AI_CORE_MODULES],
                has_nvidia_gpu=gpu_present,
                torch_installed=False,
                torch_has_cuda=False,
                needs_cuda_upgrade=False,
                can_auto_install=True,
                summary="尚未初始化本地 AI 推理环境（点击「一键补全 AI 环境」即可自动配置）",
                ai_python_path=None,
            )
        missing, torch_cuda = _probe_external_python(ai_py)
        torch_installed = "torch" not in missing
        needs_cuda_upgrade = gpu_present and torch_installed and not torch_cuda
        ready = (len(missing) == 0) and (not needs_cuda_upgrade)
        if ready:
            accel = "NVIDIA CUDA GPU 加速" if torch_cuda else "CPU 模式"
            summary = f"外部 AI 推理环境已就绪（{accel}）"
        else:
            parts = []
            if missing:
                parts.append("缺少组件: " + ", ".join(missing))
            if needs_cuda_upgrade:
                parts.append("检测到 NVIDIA 显卡但当前为 CPU 版 PyTorch，建议补全 CUDA 加速版")
            summary = "；".join(parts)
        return EnvCheckResult(
            ready=ready,
            missing_modules=missing,
            has_nvidia_gpu=gpu_present,
            torch_installed=torch_installed,
            torch_has_cuda=torch_cuda,
            needs_cuda_upgrade=needs_cuda_upgrade,
            can_auto_install=True,
            summary=summary,
            ai_python_path=str(ai_py),
        )

    checker = module_checker or _module_exists
    missing = [mod for mod, _ in AI_CORE_MODULES if not checker(mod)]
    torch_installed = "torch" not in missing
    torch_cuda = False

    if torch_installed:
        if cuda_checker is not None:
            torch_cuda = cuda_checker()
        else:
            try:
                import torch

                torch_cuda = bool(torch.cuda.is_available() or "+cu" in getattr(torch, "__version__", ""))
            except Exception:
                torch_cuda = False

    needs_cuda_upgrade = gpu_present and torch_installed and not torch_cuda
    ready = (len(missing) == 0) and (not needs_cuda_upgrade)

    if ready:
        accel = "NVIDIA CUDA GPU 加速" if torch_cuda else "CPU / MPS 模式"
        summary = f"AI 推理环境已就绪（{accel}）"
    else:
        parts = []
        if missing:
            parts.append("缺少组件: " + ", ".join(missing))
        if needs_cuda_upgrade:
            parts.append("检测到 NVIDIA 显卡但当前为 CPU 版 PyTorch，建议补全 CUDA 加速版")
        summary = "；".join(parts)

    ai_py_local = resolve_ai_python(is_frozen=False)
    return EnvCheckResult(
        ready=ready,
        missing_modules=missing,
        has_nvidia_gpu=gpu_present,
        torch_installed=torch_installed,
        torch_has_cuda=torch_cuda,
        needs_cuda_upgrade=needs_cuda_upgrade,
        can_auto_install=True,
        summary=summary,
        ai_python_path=str(ai_py_local) if ai_py_local else None,
    )


def _find_uv_exe() -> Optional[str]:
    roots = [Path(__file__).resolve().parent.parent]
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        roots.extend([exe_dir, exe_dir.parent, exe_dir.parent.parent])
    for root in roots:
        for rel in (".tools/uv/uv.exe", ".tools/uv/uv"):
            cand = root / rel
            if cand.is_file():
                return str(cand)
    for home_rel in (".local/bin/uv.exe", ".local/bin/uv", ".cargo/bin/uv.exe"):
        cand = Path.home() / home_rel
        if cand.is_file():
            return str(cand)
    return shutil.which("uv") or shutil.which("uv.exe")


def _find_system_python_312() -> Optional[str]:
    candidates = []
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA", "")
        prog = os.environ.get("ProgramFiles", "")
        candidates.extend(
            [
                f"{local_app}\\Programs\\Python\\Python312\\python.exe",
                f"{local_app}\\Programs\\Python\\Python311\\python.exe",
                f"{local_app}\\Programs\\Python\\Python310\\python.exe",
                "C:\\Python312\\python.exe",
                "C:\\Python311\\python.exe",
                f"{prog}\\Python312\\python.exe",
            ]
        )
    which_py = shutil.which("python") or shutil.which("python3")
    if which_py and "WindowsApps" not in which_py:
        candidates.insert(0, which_py)

    for c in candidates:
        if not c or "WindowsApps" in c or not Path(c).is_file():
            continue
        try:
            ver = subprocess.check_output(
                [c, "-c", "import sys, venv; print(f'{sys.version_info[0]}.{sys.version_info[1]}')"],
                text=True,
                timeout=8,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            ).strip()
            if ver in ("3.10", "3.11", "3.12"):
                return c
        except Exception:
            continue
    return None


def _run_stream_cmd(cmd: List[str], on_log: Callable[[str], None]) -> int:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=creationflags,
    )
    if proc.stdout:
        for line in proc.stdout:
            text = line.strip()
            if text:
                on_log(text)
    return proc.wait()


def _ensure_target_ai_python(on_log: Callable[[str], None]) -> tuple[str, Optional[str]]:
    """确保目标 AI 虚拟环境存在并返回 (python_exe, uv_exe)"""
    uv_exe = _find_uv_exe()
    existing = resolve_ai_python()
    if existing and existing.is_file():
        return str(existing), uv_exe

    venv_dir = get_global_ai_venv_dir()
    venv_dir.parent.mkdir(parents=True, exist_ok=True)
    on_log(f"正在创建独立 AI 推理环境: {venv_dir}")

    if uv_exe:
        rc = _run_stream_cmd([uv_exe, "venv", "--python", "3.12", "--seed", str(venv_dir)], on_log)
        py_path = _venv_python_path(venv_dir)
        if rc == 0 and py_path.is_file():
            return str(py_path), uv_exe

    sys_py = _find_system_python_312()
    if sys_py:
        rc = _run_stream_cmd([sys_py, "-m", "venv", str(venv_dir)], on_log)
        py_path = _venv_python_path(venv_dir)
        if rc == 0 and py_path.is_file():
            return str(py_path), uv_exe

    raise RuntimeError(
        "未找到可用的 Python 3.10~3.12 或 uv。请先运行一次 start-windows.bat 自动安装 Python 3.12，或在系统安装 Python 3.12 后重试。"
    )


def install_missing_ai_environment(
    on_log: Callable[[str], None],
    on_step: Optional[Callable[[str], None]] = None,
) -> EnvCheckResult:
    """在应用内后台自动测速国内源并补全缺失的 AI 推理依赖（源码版与轻量 .exe 均完全支持）"""
    status = check_ai_environment()
    if status.ready:
        on_log("所有 AI 推理依赖均已就绪，无需重复安装。")
        return status

    def _emit_step(msg: str) -> None:
        on_log(f"==> {msg}")
        if on_step:
            on_step(msg)

    py_exe, uv_exe = _ensure_target_ai_python(on_log)
    on_log(f"目标推理 Python: {py_exe}")

    _emit_step("正在检测国内镜像节点延迟...")
    best_pypi, ranked_pypi = pick_fastest_mirror(PYPI_MIRRORS)
    pypi_urls = [r.url for r in ranked_pypi]
    if best_pypi:
        on_log(f"已优选最快 PyPI 国内源: {best_pypi.name} ({best_pypi.latency_ms} ms)")

    torch_candidates = TORCH_CUDA_MIRRORS if status.has_nvidia_gpu else TORCH_CPU_MIRRORS
    ranked_torch = rank_mirrors(torch_candidates)
    torch_urls = [r.url for r in ranked_torch]
    if ranked_torch and ranked_torch[0].ok:
        on_log(f"已优选最快 PyTorch 节点: {ranked_torch[0].name} ({ranked_torch[0].latency_ms} ms)")

    chosen_torch_index = torch_urls[0]

    need_torch = ("torch" in status.missing_modules) or ("torchvision" in status.missing_modules) or status.needs_cuda_upgrade
    if need_torch:
        mode_label = "CUDA 12.4 GPU 版（约 2.4 GB）" if status.has_nvidia_gpu else "CPU 版"
        _emit_step(f"正在安装 PyTorch + TorchVision {mode_label}...")
        torch_ok = False
        for t_url in torch_urls:
            on_log(f"尝试 PyTorch 节点: {t_url}")
            if uv_exe:
                cmd = [uv_exe, "pip", "install", "--python", py_exe, "torch", "torchvision", "--index-url", t_url]
            else:
                cmd = [py_exe, "-m", "pip", "install", "torch", "torchvision", "--index-url", t_url]
            if status.needs_cuda_upgrade:
                cmd.append("--force-reinstall")
            if _run_stream_cmd(cmd, on_log) == 0:
                torch_ok = True
                chosen_torch_index = t_url
                break
            on_log("当前 PyTorch 节点较慢或失败，自动切换下一个节点...")
        if not torch_ok:
            raise RuntimeError("安装 PyTorch 失败，请检查网络连接后重试。")

    constraint_file = Path(tempfile.gettempdir()) / "localgen_app_torch_constraints.txt"
    try:
        out = subprocess.check_output(
            [py_exe, "-c", "import torch, torchvision; print(f'torch=={torch.__version__}\\ntorchvision=={torchvision.__version__}')"],
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        constraint_file.write_text(out.strip() + "\n", encoding="ascii")
    except Exception:
        constraint_file = None

    _emit_step("正在安装 Diffusers / Transformers / OpenCV 等 AI 修图推理组件...")
    deps_ok = False
    for p_url in pypi_urls:
        on_log(f"尝试 PyPI 镜像: {p_url}")
        if uv_exe:
            cmd = [
                uv_exe,
                "pip",
                "install",
                "--python",
                py_exe,
                *WORKER_BASE_PACKAGES,
                "--index-url",
                p_url,
                "--extra-index-url",
                chosen_torch_index,
                "--index-strategy",
                "unsafe-best-match",
            ]
        else:
            cmd = [
                py_exe,
                "-m",
                "pip",
                "install",
                *WORKER_BASE_PACKAGES,
                "-i",
                p_url,
                "--extra-index-url",
                chosen_torch_index,
            ]
        if constraint_file and constraint_file.exists():
            cmd.extend(["-c", str(constraint_file)])
        if _run_stream_cmd(cmd, on_log) == 0:
            deps_ok = True
            break
        on_log("当前镜像安装失败，自动切换下一个国内镜像重试...")

    if not deps_ok:
        raise RuntimeError("安装 AI 推理组件失败，请检查网络或代理设置后重试。")

    importlib.invalidate_caches()
    _emit_step("环境补全完成，正在复检...")
    final_status = check_ai_environment()
    if not final_status.ready:
        raise RuntimeError(f"补全后仍有缺失项：{final_status.summary}")
    on_log(f"全部校验通过：{final_status.summary}")
    return final_status
