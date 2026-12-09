"""Windows NVIDIA GPU 显存 + 系统内存实时监控"""

from dataclasses import dataclass
import platform
import subprocess
from typing import Optional


@dataclass
class HardwareSnapshot:
    cpu_name: str
    device: str  # "cuda" | "mps" | "cpu"
    gpu_name: str
    vram_used_gb: float
    vram_total_gb: float
    ram_used_gb: float
    ram_total_gb: float
    pressure_label: str  # "PS 共存安全" | "内存/显存偏高" | "资源紧张"

    @property
    def vram_ratio(self) -> float:
        if self.vram_total_gb <= 0:
            return 0.0
        return min(1.0, max(0.0, self.vram_used_gb / self.vram_total_gb))

    @property
    def ram_ratio(self) -> float:
        if self.ram_total_gb <= 0:
            return 0.0
        return min(1.0, max(0.0, self.ram_used_gb / self.ram_total_gb))


def parse_nvidia_smi_csv(stdout: str) -> Optional[tuple[str, float, float]]:
    """解析 `nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader,nounits` 输出"""
    for line in (stdout or "").splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 3:
            try:
                name = parts[0]
                used_mb = float(parts[1])
                total_mb = float(parts[2])
                return name, round(used_mb / 1024.0, 2), round(total_mb / 1024.0, 2)
            except ValueError:
                continue
    return None


def compute_pressure_label(
    ram_used_gb: float,
    ram_total_gb: float,
    vram_used_gb: float,
    vram_total_gb: float,
) -> str:
    ram_ratio = (ram_used_gb / ram_total_gb) if ram_total_gb > 0 else 0.0
    vram_ratio = (vram_used_gb / vram_total_gb) if vram_total_gb > 0 else 0.0
    peak = max(ram_ratio, vram_ratio)
    if peak >= 0.88:
        return "资源紧张"
    if peak >= 0.72:
        return "内存/显存偏高"
    return "PS 共存安全"


def _query_nvidia_smi() -> Optional[tuple[str, float, float]]:
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=2,
            creationflags=creationflags,
        )
        if proc.returncode == 0:
            return parse_nvidia_smi_csv(proc.stdout)
    except Exception:
        pass
    return None


def _query_ram_gb() -> tuple[float, float]:
    try:
        import psutil

        vm = psutil.virtual_memory()
        return round(vm.used / (1024**3), 1), round(vm.total / (1024**3), 1)
    except Exception:
        return 0.0, 0.0


def capture_hardware_snapshot() -> HardwareSnapshot:
    ram_used, ram_total = _query_ram_gb()
    gpu_info = _query_nvidia_smi()

    device = "cpu"
    gpu_name = "未检测到独立显卡 (CPU 模式)"
    vram_used = 0.0
    vram_total = 0.0

    if gpu_info:
        gpu_name, vram_used, vram_total = gpu_info
        device = "cuda"
    else:
        try:
            import torch

            if torch.cuda.is_available():
                device = "cuda"
                gpu_name = torch.cuda.get_device_name(0)
                free_b, total_b = torch.cuda.mem_get_info(0)
                vram_total = round(total_b / (1024**3), 2)
                vram_used = round((total_b - free_b) / (1024**3), 2)
            elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                device = "mps"
                gpu_name = "Apple Silicon GPU (MPS)"
        except Exception:
            pass

    pressure = compute_pressure_label(ram_used, ram_total, vram_used, vram_total)
    cpu_name = platform.processor() or platform.machine() or "x86_64"
    return HardwareSnapshot(
        cpu_name=cpu_name,
        device=device,
        gpu_name=gpu_name,
        vram_used_gb=vram_used,
        vram_total_gb=vram_total,
        ram_used_gb=ram_used,
        ram_total_gb=ram_total,
        pressure_label=pressure,
    )
