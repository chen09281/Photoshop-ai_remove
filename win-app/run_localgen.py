"""PyInstaller 专用顶层启动入口（彻底避免相对导入问题）"""

from localgen_studio.__main__ import main


if __name__ == "__main__":
    raise SystemExit(main())
