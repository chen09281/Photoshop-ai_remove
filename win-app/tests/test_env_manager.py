"""测试应用内 AI 推理环境检测与缺失判定逻辑"""

from localgen_studio.env_manager import check_ai_environment


def test_env_check_detects_missing_ai_modules():
    res = check_ai_environment(
        module_checker=lambda name: name in {"cv2"},
        nvidia_detector=lambda: True,
        cuda_checker=lambda: False,
        is_frozen=False,
    )
    assert res.ready is False
    assert "torch" in res.missing_modules
    assert "diffusers" in res.missing_modules
    assert res.can_auto_install is True
    assert "缺少组件" in res.summary


def test_env_check_detects_cpu_torch_on_nvidia_gpu():
    res = check_ai_environment(
        module_checker=lambda _name: True,
        nvidia_detector=lambda: True,
        cuda_checker=lambda: False,
        is_frozen=False,
    )
    assert res.ready is False
    assert res.missing_modules == []
    assert res.needs_cuda_upgrade is True
    assert "CUDA" in res.summary


def test_env_check_passes_when_cuda_and_all_modules_ready():
    res = check_ai_environment(
        module_checker=lambda _name: True,
        nvidia_detector=lambda: True,
        cuda_checker=lambda: True,
        is_frozen=False,
    )
    assert res.ready is True
    assert res.missing_modules == []
    assert "NVIDIA CUDA" in res.summary


def test_env_check_frozen_supports_external_auto_install(monkeypatch):
    from localgen_studio import env_manager

    monkeypatch.setattr(env_manager, "resolve_ai_python", lambda is_frozen=None: None)
    res = check_ai_environment(
        nvidia_detector=lambda: True,
        is_frozen=True,
    )
    assert res.ready is False
    assert res.can_auto_install is True
    assert "一键补全" in res.summary
