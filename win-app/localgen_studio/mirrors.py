"""模型与依赖下载节点测速模块（自动选择最快的国内镜像源）"""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import time
from typing import Callable, List, Optional
import urllib.request


@dataclass(frozen=True)
class MirrorCandidate:
    name: str
    url: str
    probe_path: str = ""


@dataclass
class MirrorProbeResult:
    name: str
    url: str
    ok: bool
    latency_ms: Optional[int]
    error: str = ""


HF_MIRRORS: List[MirrorCandidate] = [
    MirrorCandidate(name="HF-Mirror 国内主节点", url="https://hf-mirror.com", probe_path="/"),
    MirrorCandidate(name="HuggingFace 官方源", url="https://huggingface.co", probe_path="/"),
]

PYPI_MIRRORS: List[MirrorCandidate] = [
    MirrorCandidate(name="清华大学 TUNA", url="https://pypi.tuna.tsinghua.edu.cn/simple", probe_path="/pip/"),
    MirrorCandidate(name="阿里云镜像", url="https://mirrors.aliyun.com/pypi/simple", probe_path="/pip/"),
    MirrorCandidate(name="腾讯云镜像", url="https://mirrors.cloud.tencent.com/pypi/simple", probe_path="/pip/"),
    MirrorCandidate(name="中科大 USTC", url="https://pypi.mirrors.ustc.edu.cn/simple", probe_path="/pip/"),
    MirrorCandidate(name="PyPI 官方源", url="https://pypi.org/simple", probe_path="/pip/"),
]


def probe_mirror(candidate: MirrorCandidate, timeout: float = 4.0) -> MirrorProbeResult:
    target = candidate.url.rstrip("/") + candidate.probe_path
    req = urllib.request.Request(
        target,
        method="HEAD",
        headers={"User-Agent": "LocalGenStudio-MirrorProbe/1.0"},
    )
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            code = getattr(resp, "status", 200)
            elapsed = int((time.perf_counter() - start) * 1000)
            if 200 <= code < 400:
                return MirrorProbeResult(
                    name=candidate.name,
                    url=candidate.url,
                    ok=True,
                    latency_ms=elapsed,
                )
            return MirrorProbeResult(
                name=candidate.name,
                url=candidate.url,
                ok=False,
                latency_ms=None,
                error=f"HTTP {code}",
            )
    except Exception as exc:
        # 部分镜像不支持 HEAD，回退轻量化 GET
        try:
            get_req = urllib.request.Request(
                target,
                method="GET",
                headers={"User-Agent": "LocalGenStudio-MirrorProbe/1.0", "Range": "bytes=0-63"},
            )
            start = time.perf_counter()
            with urllib.request.urlopen(get_req, timeout=timeout) as resp:
                code = getattr(resp, "status", 200)
                elapsed = int((time.perf_counter() - start) * 1000)
                if 200 <= code < 400:
                    return MirrorProbeResult(
                        name=candidate.name,
                        url=candidate.url,
                        ok=True,
                        latency_ms=elapsed,
                    )
        except Exception:
            pass
        return MirrorProbeResult(
            name=candidate.name,
            url=candidate.url,
            ok=False,
            latency_ms=None,
            error=str(exc),
        )


def rank_mirrors(
    candidates: List[MirrorCandidate],
    prober: Callable[[MirrorCandidate], MirrorProbeResult] = probe_mirror,
) -> List[MirrorProbeResult]:
    with ThreadPoolExecutor(max_workers=max(1, min(6, len(candidates)))) as pool:
        results = list(pool.map(prober, candidates))

    def _sort_key(item: MirrorProbeResult):
        if item.ok and item.latency_ms is not None:
            return (0, item.latency_ms)
        return (1, 999999)

    return sorted(results, key=_sort_key)


def pick_fastest_mirror(
    candidates: List[MirrorCandidate],
    prober: Callable[[MirrorCandidate], MirrorProbeResult] = probe_mirror,
) -> tuple[Optional[MirrorProbeResult], List[MirrorProbeResult]]:
    ranked = rank_mirrors(candidates, prober=prober)
    best = ranked[0] if (ranked and ranked[0].ok) else None
    return best, ranked
