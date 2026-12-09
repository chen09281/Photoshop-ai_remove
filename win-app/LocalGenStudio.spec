# -*- mode: python ; coding: utf-8 -*-
"""
LocalGen Studio for Windows - 极速轻量 PyInstaller 配置（约 15 秒完成打包，体积仅 ~70 MB）
设计原则（对标 Mac 版 Swift 原生架构）：
- 只打包 PySide6 核心界面 + FastAPI/Uvicorn 本地 API 网关 + 内置 PS UXP 插件 + 推理 Worker 脚本
- 彻底排除重型 PyTorch (2.4 GB) / Diffusers / Transformers / OpenCV，由独立外部 ai_venv 运行 Worker 子进程
- 启动秒开桌面界面；进入后自动复用现有 .venv 或在界面内一键补全 AI 推理环境
"""

from PyInstaller.utils.hooks import collect_submodules, copy_metadata

datas = [
    ("localgen_studio/resources", "localgen_studio/resources"),
]
binaries = []
hiddenimports = [
    "PySide6",
    "PySide6.QtCore",
    "PySide6.QtGui",
    "PySide6.QtWidgets",
    "shiboken6",
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
    "python_multipart",
    "multipart",
    "psutil",
    "numpy",
    "PIL",
    "PIL.Image",
    "PIL.ImageFilter",
]
hiddenimports += collect_submodules("localgen_studio")

for meta_pkg in [
    "fastapi",
    "starlette",
    "pydantic",
    "uvicorn",
    "python-multipart",
]:
    try:
        datas += copy_metadata(meta_pkg)
    except Exception:
        pass

block_cipher = None

a = Analysis(
    ["run_localgen.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=list(dict.fromkeys(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        # 彻底排除重型 AI 包，压缩 Build 时间 30 倍（由外部 ai_venv Worker 进程运行）
        "torch",
        "torchvision",
        "torchaudio",
        "diffusers",
        "transformers",
        "accelerate",
        "huggingface_hub",
        "safetensors",
        "tokenizers",
        "cv2",
        "scipy",
        "sympy",
        "triton",
        "simple_lama_inpainting",
        # 排除无关大型 GUI / 测试库
        "tkinter",
        "matplotlib",
        "pytest",
        "IPython",
        "jupyter",
        "PySide6.QtWebEngine",
        "PySide6.QtWebEngineCore",
        "PySide6.QtWebEngineWidgets",
        "PySide6.Qt3DCore",
        "PySide6.Qt3DRender",
        "PySide6.QtQuick",
        "PySide6.QtQml",
        "PySide6.QtMultimedia",
        "PySide6.QtPdf",
        "PySide6.QtSql",
        "PySide6.QtCharts",
        "PySide6.QtDesigner",
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="LocalGenStudio",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    icon="launcher/app.ico",
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="LocalGenStudio",
)
