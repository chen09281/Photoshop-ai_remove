"""针对 Windows 真实高危场景的回归测试"""

import os
from pathlib import Path
import socket
import sys
import pytest

from localgen_studio.__main__ import ensure_stdio_for_windowed
from localgen_studio.api_server import assert_port_available
from localgen_studio.engine import apply_hf_endpoint, load_inpainting_pipeline_with_fallback


def test_windowed_stdio_redirect_when_none(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)

    log_path = ensure_stdio_for_windowed(log_dir=tmp_path)
    assert log_path == tmp_path / "runtime.log"
    assert sys.stdout is not None
    assert sys.stderr is not None

    sys.stderr.write("test-stderr-ok\n")
    sys.stderr.flush()
    assert "test-stderr-ok" in log_path.read_text(encoding="utf-8")

    # 关闭测试临时句柄避免泄漏
    sys.stdout.close()


def test_assert_port_available_detects_conflict():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        busy_port = s.getsockname()[1]
        s.listen(1)
        with pytest.raises(OSError, match="已被占用"):
            assert_port_available("127.0.0.1", busy_port)


def test_fp16_variant_fallback_when_repo_lacks_fp16_files():
    calls = []

    def fake_from_pretrained(repo_id, **kwargs):
        calls.append(kwargs)
        if kwargs.get("variant") == "fp16":
            raise ValueError("variant=fp16 files not found")
        return {"repo_id": repo_id, "kwargs": kwargs}

    res = load_inpainting_pipeline_with_fallback(
        fake_from_pretrained,
        "OzzyGT/RealVisXL_V4.0_inpainting",
        dtype="fp16-dtype",
        use_fp16=True,
    )
    assert len(calls) == 2
    assert calls[0].get("variant") == "fp16"
    assert "variant" not in calls[1]
    assert res["kwargs"]["torch_dtype"] == "fp16-dtype"


def test_apply_hf_endpoint_updates_env_and_hub():
    apply_hf_endpoint("https://hf-mirror.com/")
    assert os.environ.get("HF_ENDPOINT") == "https://hf-mirror.com"
    try:
        import huggingface_hub.constants as hf_const

        assert hf_const.ENDPOINT == "https://hf-mirror.com"
    except ImportError:
        pass


def test_main_module_has_no_relative_imports():
    """确保 __main__.py 不含相对导入，避免 PyInstaller 顶层执行报 attempted relative import"""
    main_py = Path(__file__).resolve().parent.parent / "localgen_studio" / "__main__.py"
    src = main_py.read_text(encoding="utf-8")
    assert "from ." not in src


def test_self_check_detects_missing_and_valid_modules():
    from localgen_studio.__main__ import run_self_check

    ok_pass, errs_pass = run_self_check(
        modules=["fastapi", "uvicorn", "python_multipart", "PIL", "numpy"],
        metadata_packages=["fastapi", "uvicorn", "python-multipart"],
    )
    assert ok_pass is True
    assert errs_pass == []

    ok_fail, errs_fail = run_self_check(
        modules=["definitely_nonexistent_module_xyz"],
        metadata_packages=[],
    )
    assert ok_fail is False
    assert any("definitely_nonexistent_module_xyz" in e for e in errs_fail)


def test_pyinstaller_spec_syntax_and_lightweight_fast_build():
    import ast

    spec_path = Path(__file__).resolve().parent.parent / "LocalGenStudio.spec"
    src = spec_path.read_text(encoding="utf-8")
    ast.parse(src, filename=str(spec_path))
    for required_token in [
        "PySide6.QtWidgets",
        "copy_metadata",
        "localgen_studio/resources",
        "run_localgen.py",
        '"torch"',
        '"diffusers"',
        '"transformers"',
    ]:
        assert required_token in src
    # 确保重型 AI 库在 excludes 中而不是被 collect_submodules 拖慢 build
    assert 'collect_submodules("transformers"' not in src
    assert 'collect_submodules("diffusers"' not in src


def test_torch_jit_load_from_unicode_chinese_path(tmp_path: Path):
    """验证含中文目录（模拟 C:\\Users\\测试用户\\...）下通过文件对象加载 TorchScript 权重"""
    import torch

    cn_dir = tmp_path / "测试用户" / ".cache" / "checkpoints"
    cn_dir.mkdir(parents=True)
    pt_file = cn_dir / "tiny_model.pt"

    class TinyMod(torch.nn.Module):
        def forward(self, x):
            return x + 1.0

    scripted = torch.jit.script(TinyMod())
    with open(pt_file, "wb") as fw:
        torch.jit.save(scripted, fw)

    with open(pt_file, "rb") as fr:
        loaded = torch.jit.load(fr, map_location="cpu")

    out = loaded(torch.tensor([2.0]))
    assert float(out[0]) == 3.0


