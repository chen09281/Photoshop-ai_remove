"""测试镜像节点测速排序与自动切换逻辑"""

from localgen_studio.mirrors import MirrorCandidate, MirrorProbeResult, pick_fastest_mirror


def test_pick_fastest_mirror_orders_by_latency_and_skips_failed():
    candidates = [
        MirrorCandidate(name="官方源", url="https://huggingface.co"),
        MirrorCandidate(name="国内节点A", url="https://hf-mirror.com"),
        MirrorCandidate(name="故障节点", url="https://broken.example"),
    ]

    def fake_prober(c: MirrorCandidate) -> MirrorProbeResult:
        if c.name == "官方源":
            return MirrorProbeResult(name=c.name, url=c.url, ok=True, latency_ms=680)
        if c.name == "国内节点A":
            return MirrorProbeResult(name=c.name, url=c.url, ok=True, latency_ms=65)
        return MirrorProbeResult(name=c.name, url=c.url, ok=False, latency_ms=None, error="timeout")

    best, ranked = pick_fastest_mirror(candidates, prober=fake_prober)
    assert best is not None
    assert best.url == "https://hf-mirror.com"
    assert best.latency_ms == 65
    assert [r.name for r in ranked] == ["国内节点A", "官方源", "故障节点"]


def test_pick_fastest_mirror_all_failed():
    candidates = [MirrorCandidate(name="A", url="https://a.example")]
    best, ranked = pick_fastest_mirror(
        candidates,
        prober=lambda c: MirrorProbeResult(name=c.name, url=c.url, ok=False, latency_ms=None, error="timeout"),
    )
    assert best is None
    assert len(ranked) == 1
