"""LocalGen Studio Windows 主窗口与系统托盘（5 大功能页，完整对齐 Mac 版）"""

import io
import threading
from typing import List, Optional

from PySide6.QtCore import QObject, Qt, QTimer, Signal
from PySide6.QtGui import QAction, QColor, QIcon, QPainter, QPixmap
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QFileDialog,
    QFrame,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMainWindow,
    QMenu,
    QMessageBox,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSlider,
    QSpinBox,
    QStackedWidget,
    QSystemTrayIcon,
    QTableWidget,
    QTableWidgetItem,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from ..api_server import APILogEntry, LocalServerThread, create_api_app
from ..config import AppConfig, ConfigStore
from ..engine import InferenceEngine
from ..env_manager import EnvCheckResult, check_ai_environment, install_missing_ai_environment
from ..hardware import HardwareSnapshot, capture_hardware_snapshot
from ..mirrors import HF_MIRRORS, pick_fastest_mirror
from ..models_catalog import BUILTIN_MODELS, LocalModelSpec
from ..plugin_config_hub import PSPluginConfigProfile, PluginProfileStore
from ..plugin_installer import get_plugin_install_status, install_ps_plugin
from ..tunnel import TunnelManager
from .api_hub_page import APIConfigHubPage
from .mask_canvas import MaskPaintCanvas
from .theme import DARK_STYLESHEET


class UiSignals(QObject):
    status_toast = Signal(str, bool)  # (message, is_error)
    log_added = Signal(object)  # APILogEntry
    model_loaded = Signal(str)
    playground_result = Signal(bytes)
    playground_error = Signal(str)
    tunnel_url_ready = Signal(str)
    hardware_updated = Signal(object)  # HardwareSnapshot
    server_error = Signal(str)
    mirror_probe_done = Signal(object, object)  # (best, ranked_list)
    env_checked = Signal(object)  # EnvCheckResult
    env_install_log = Signal(str)
    env_install_done = Signal(bool, str, object)  # (ok, message, EnvCheckResult|None)


def _create_app_icon() -> QIcon:
    from pathlib import Path
    import sys

    candidates = []
    if getattr(sys, "frozen", False):
        if hasattr(sys, "_MEIPASS"):
            candidates.append(Path(sys._MEIPASS) / "localgen_studio" / "resources" / "app.png")
            candidates.append(Path(sys._MEIPASS) / "localgen_studio" / "resources" / "app.ico")
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "_internal" / "localgen_studio" / "resources" / "app.png")
    res_dir = Path(__file__).resolve().parent.parent / "resources"
    candidates.extend([res_dir / "app.png", res_dir / "app.ico"])

    for p in candidates:
        if p.is_file():
            icon = QIcon(str(p))
            if not icon.isNull():
                return icon

    pm = QPixmap(64, 64)
    pm.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pm)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.setBrush(QColor("#1473e6"))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.drawRoundedRect(4, 4, 56, 56, 14, 14)
    painter.setPen(QColor("#ffffff"))
    font = painter.font()
    font.setPixelSize(28)
    font.setBold(True)
    painter.setFont(font)
    painter.drawText(pm.rect(), Qt.AlignmentFlag.AlignCenter, "LG")
    painter.end()
    return QIcon(pm)


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("LocalGen Studio — Windows 本地 AI 修图引擎")
        self.resize(1060, 700)
        self.setMinimumSize(900, 600)
        self.setWindowIcon(_create_app_icon())
        self.setStyleSheet(DARK_STYLESHEET)

        self.store = ConfigStore()
        self.config: AppConfig = self.store.load()
        self.profile_store = PluginProfileStore()
        self.plugin_profile: PSPluginConfigProfile = self.profile_store.load()
        self.signals = UiSignals()
        self.logs: List[APILogEntry] = []

        self.engine = InferenceEngine(on_status=lambda msg: self.signals.status_toast.emit(msg, False))
        self.api_app = create_api_app(
            get_config=lambda: self.config,
            engine=self.engine,
            on_log=lambda entry: self.signals.log_added.emit(entry),
            get_plugin_profile=lambda: self.plugin_profile,
        )
        self.server = LocalServerThread(
            self.api_app,
            on_error=lambda err: self.signals.server_error.emit(err),
        )
        self.tunnel = TunnelManager(on_url=lambda url: self.signals.tunnel_url_ready.emit(url))
        self._hw_sampling = False
        self._env_status: Optional[EnvCheckResult] = None
        self._env_installing = False

        self._connect_signals()
        self._build_ui()
        self._setup_tray()
        self._setup_timers()

        if self.config.auto_start_server:
            self._start_api_server()
        self._refresh_hardware_ui()
        self._check_ai_env_async()

    def _connect_signals(self) -> None:
        self.signals.status_toast.connect(self._show_banner)
        self.signals.log_added.connect(self._on_log_added)
        self.signals.model_loaded.connect(self._on_model_loaded)
        self.signals.playground_result.connect(self._on_playground_result)
        self.signals.playground_error.connect(self._on_playground_error)
        self.signals.tunnel_url_ready.connect(self._on_tunnel_url_ready)
        self.signals.hardware_updated.connect(self._apply_hardware_snapshot)
        self.signals.server_error.connect(self._on_server_error)
        self.signals.mirror_probe_done.connect(self._on_mirror_probe_done)
        self.signals.env_checked.connect(self._on_env_checked)
        self.signals.env_install_log.connect(self._on_env_install_log)
        self.signals.env_install_done.connect(self._on_env_install_done)

    def _build_ui(self) -> None:
        root = QWidget()
        self.setCentralWidget(root)
        main_layout = QHBoxLayout(root)
        main_layout.setContentsMargins(0, 0, 0, 0)
        main_layout.setSpacing(0)

        # 左侧边栏
        sidebar = QWidget()
        sidebar.setObjectName("Sidebar")
        sidebar.setFixedWidth(230)
        sb_layout = QVBoxLayout(sidebar)
        sb_layout.setContentsMargins(14, 18, 14, 14)
        sb_layout.setSpacing(10)

        title_lbl = QLabel("LocalGen Studio")
        title_lbl.setObjectName("AppTitle")
        sub_lbl = QLabel("Windows 本地 AI 修图与 API")
        sub_lbl.setObjectName("AppSubtitle")
        sb_layout.addWidget(title_lbl)
        sb_layout.addWidget(sub_lbl)

        self.nav_list = QListWidget()
        self.nav_list.setObjectName("NavList")
        for label in [
            "控制台与 API",
            "API 配置与导出",
            "模型库 (RTX / CPU)",
            "本地修图测试台",
            "调用日志与画廊",
            "偏好设置",
        ]:
            self.nav_list.addItem(QListWidgetItem(label))
        self.nav_list.setCurrentRow(0)
        self.nav_list.currentRowChanged.connect(self._on_nav_changed)
        sb_layout.addWidget(self.nav_list, 1)

        # 左下角硬件显存/内存监控卡片
        hw_card = QFrame()
        hw_card.setObjectName("HardwareCard")
        hw_layout = QVBoxLayout(hw_card)
        hw_layout.setContentsMargins(10, 10, 10, 10)
        hw_layout.setSpacing(6)

        self.lbl_gpu_name = QLabel("检测硬件中...")
        self.lbl_gpu_name.setWordWrap(True)
        self.lbl_gpu_name.setStyleSheet("font-weight: 600; font-size: 12px; color: #e6e8ee;")
        hw_layout.addWidget(self.lbl_gpu_name)

        self.vram_bar = QProgressBar()
        self.vram_bar.setTextVisible(False)
        self.lbl_vram_text = QLabel("显存: --")
        self.lbl_vram_text.setProperty("class", "Muted")
        hw_layout.addWidget(self.vram_bar)
        hw_layout.addWidget(self.lbl_vram_text)

        self.ram_bar = QProgressBar()
        self.ram_bar.setTextVisible(False)
        self.lbl_ram_text = QLabel("内存: --")
        self.lbl_ram_text.setProperty("class", "Muted")
        hw_layout.addWidget(self.ram_bar)
        hw_layout.addWidget(self.lbl_ram_text)

        self.lbl_pressure = QLabel("PS 共存安全")
        self.lbl_pressure.setProperty("class", "BadgeGreen")
        hw_layout.addWidget(self.lbl_pressure, alignment=Qt.AlignmentFlag.AlignLeft)

        sb_layout.addWidget(hw_card)
        main_layout.addWidget(sidebar)

        # 右侧内容区
        right_wrap = QWidget()
        right_layout = QVBoxLayout(right_wrap)
        right_layout.setContentsMargins(20, 16, 20, 16)
        right_layout.setSpacing(12)

        # 顶部精简提示横幅（限高不遮屏）
        self.banner_frame = QFrame()
        self.banner_frame.setStyleSheet(
            "background-color: #202736; border: 1px solid #2f4b7c; border-radius: 8px; padding: 4px 10px;"
        )
        banner_lay = QHBoxLayout(self.banner_frame)
        banner_lay.setContentsMargins(8, 4, 8, 4)
        self.lbl_banner = QLabel("")
        self.lbl_banner.setWordWrap(True)
        self.lbl_banner.setMaximumHeight(54)
        btn_close_banner = QPushButton("×")
        btn_close_banner.setFixedSize(26, 26)
        btn_close_banner.setStyleSheet("padding: 0px; font-size: 16px; font-weight: bold;")
        btn_close_banner.clicked.connect(lambda: self.banner_frame.setVisible(False))
        banner_lay.addWidget(self.lbl_banner, 1)
        banner_lay.addWidget(btn_close_banner)
        self.banner_frame.setVisible(False)
        right_layout.addWidget(self.banner_frame)

        # AI 推理环境缺失提示与一键补全卡片（就绪后自动隐藏）
        self.env_card = QFrame()
        self.env_card.setStyleSheet(
            "background-color: #252017; border: 1px solid #b45309; border-radius: 10px;"
        )
        env_lay = QVBoxLayout(self.env_card)
        env_lay.setContentsMargins(14, 10, 14, 10)
        env_lay.setSpacing(8)

        env_top = QHBoxLayout()
        env_text_col = QVBoxLayout()
        env_text_col.setSpacing(2)
        self.lbl_env_title = QLabel("检测到 AI 推理运行环境尚未补全")
        self.lbl_env_title.setStyleSheet("font-weight: 700; color: #fbbf24; font-size: 13px;")
        self.lbl_env_detail = QLabel("正在检测本地 PyTorch / Diffusers 推理环境...")
        self.lbl_env_detail.setWordWrap(True)
        self.lbl_env_detail.setStyleSheet("color: #e5d5b5; font-size: 12px;")
        env_text_col.addWidget(self.lbl_env_title)
        env_text_col.addWidget(self.lbl_env_detail)

        self.btn_recheck_env = QPushButton("重新检测")
        self.btn_recheck_env.clicked.connect(self._check_ai_env_async)
        self.btn_install_env = QPushButton("一键补全 AI 环境（自动选国内源）")
        self.btn_install_env.setProperty("class", "Primary")
        self.btn_install_env.clicked.connect(self._start_install_ai_env)

        env_top.addLayout(env_text_col, 1)
        env_top.addWidget(self.btn_recheck_env)
        env_top.addWidget(self.btn_install_env)
        env_lay.addLayout(env_top)

        self.txt_env_log = QTextEdit()
        self.txt_env_log.setReadOnly(True)
        self.txt_env_log.setMaximumHeight(130)
        self.txt_env_log.setStyleSheet(
            "background-color: #12141a; color: #cbd5e1; font-family: Consolas, monospace; font-size: 11px; border: 1px solid #334155;"
        )
        self.txt_env_log.setVisible(False)
        env_lay.addWidget(self.txt_env_log)

        self.env_card.setVisible(False)
        right_layout.addWidget(self.env_card)

        self.pages = QStackedWidget()
        self.pages.addWidget(self._build_dashboard_page())
        self.api_hub_page = APIConfigHubPage(
            profile_store=self.profile_store,
            get_profile=lambda: self.plugin_profile,
            set_profile=lambda p: setattr(self, "plugin_profile", p),
            get_app_config=lambda: self.config,
            get_loaded_model=lambda: self.engine.loaded_model_id,
            on_toast=self._show_banner,
        )
        self.pages.addWidget(self.api_hub_page)
        self.pages.addWidget(self._build_models_page())
        self.pages.addWidget(self._build_playground_page())
        self.pages.addWidget(self._build_logs_page())
        self.pages.addWidget(self._build_settings_page())
        right_layout.addWidget(self.pages, 1)

        main_layout.addWidget(right_wrap, 1)

    def _build_dashboard_page(self) -> QWidget:
        page = QWidget()
        lay = QVBoxLayout(page)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(14)

        header = QLabel("控制台与 OpenAI 兼容 API")
        header.setProperty("class", "SectionTitle")
        lay.addWidget(header)

        # API 服务状态卡
        api_card = QFrame()
        api_card.setProperty("class", "Card")
        api_lay = QVBoxLayout(api_card)
        api_lay.setContentsMargins(16, 14, 16, 14)
        api_lay.setSpacing(10)

        top_row = QHBoxLayout()
        self.lbl_server_status = QLabel("API 服务已停止")
        self.lbl_server_status.setProperty("class", "BadgeAmber")
        self.btn_toggle_server = QPushButton("启动 API 服务")
        self.btn_toggle_server.setProperty("class", "Primary")
        self.btn_toggle_server.clicked.connect(self._toggle_api_server)
        top_row.addWidget(QLabel("本地 OpenAI 兼容网关"))
        top_row.addWidget(self.lbl_server_status)
        top_row.addStretch()
        top_row.addWidget(self.btn_toggle_server)
        api_lay.addLayout(top_row)

        self.lbl_api_info = QLabel("")
        self.lbl_api_info.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self.lbl_api_info.setStyleSheet(
            "background-color: #13161c; padding: 10px; border-radius: 8px; font-family: Consolas, monospace;"
        )
        api_lay.addWidget(self.lbl_api_info)

        btn_row = QHBoxLayout()
        btn_copy_ps = QPushButton("一键复制 PS 插件配置")
        btn_copy_ps.clicked.connect(self._copy_ps_config)
        btn_unload = QPushButton("立即释放显存")
        btn_unload.clicked.connect(self._unload_model_async)
        btn_row.addWidget(btn_copy_ps)
        btn_row.addWidget(btn_unload)
        btn_row.addStretch()
        api_lay.addLayout(btn_row)
        lay.addWidget(api_card)

        # 公网隧道卡
        tunnel_card = QFrame()
        tunnel_card.setProperty("class", "Card")
        t_lay = QVBoxLayout(tunnel_card)
        t_lay.setContentsMargins(16, 14, 16, 14)
        t_lay.setSpacing(8)
        t_top = QHBoxLayout()
        t_top.addWidget(QLabel("Cloudflare 公网隧道（远程 PS / 笔记本调用本机台式机 RTX 显卡）"))
        t_top.addStretch()
        self.btn_tunnel = QPushButton("开启公网隧道")
        self.btn_tunnel.clicked.connect(self._toggle_tunnel)
        t_top.addWidget(self.btn_tunnel)
        t_lay.addLayout(t_top)

        self.lbl_tunnel_url = QLabel("未开启隧道（仅本机 127.0.0.1 可访问）")
        self.lbl_tunnel_url.setProperty("class", "Muted")
        self.lbl_tunnel_url.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        t_lay.addWidget(self.lbl_tunnel_url)
        lay.addWidget(tunnel_card)

        # PS 一键安装与对接说明卡
        tip_card = QFrame()
        tip_card.setProperty("class", "Card")
        tip_lay = QVBoxLayout(tip_card)
        tip_lay.setContentsMargins(16, 14, 16, 14)
        tip_lay.setSpacing(8)

        ps_top = QHBoxLayout()
        tip_title = QLabel("与 Adobe Photoshop 插件联动（已内置 UXP 插件）")
        tip_title.setProperty("class", "CardTitle")
        self.lbl_ps_plugin_status = QLabel("检测插件状态...")
        self.lbl_ps_plugin_status.setProperty("class", "BadgeBlue")
        self.btn_install_ps_plugin = QPushButton("一键安装 / 更新 PS 插件")
        self.btn_install_ps_plugin.setProperty("class", "Primary")
        self.btn_install_ps_plugin.clicked.connect(self._install_ps_plugin)
        ps_top.addWidget(tip_title)
        ps_top.addWidget(self.lbl_ps_plugin_status)
        ps_top.addStretch()
        ps_top.addWidget(self.btn_install_ps_plugin)
        tip_lay.addLayout(ps_top)

        tip_desc = QLabel(
            "1. 首次使用点击右上角「一键安装 / 更新 PS 插件」（免管理员权限），然后重启 Photoshop。\n"
            "2. 在 Photoshop 打开「增效工具 -> AI 创成式生成 -> 设置 -> 本地引擎」，点击「一键识别本机 App」。\n"
            "3. 局部快速消除杂物推荐用 lama-cleaner；加特效、换材质、全图编辑请切换到 realvisxl-inpaint 或 sdxl-inpaint。"
        )
        tip_desc.setWordWrap(True)
        tip_desc.setProperty("class", "Muted")
        tip_lay.addWidget(tip_desc)
        lay.addWidget(tip_card)

        lay.addStretch()
        self._refresh_api_info_label()
        self._refresh_ps_plugin_status()
        return page

    def _build_models_page(self) -> QWidget:
        page = QWidget()
        outer = QVBoxLayout(page)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(10)

        header = QLabel("本地模型库（自动适配 NVIDIA CUDA / CPU）")
        header.setProperty("class", "SectionTitle")
        outer.addWidget(header)

        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        container = QWidget()
        cards_lay = QVBoxLayout(container)
        cards_lay.setSpacing(10)

        self._model_buttons: dict[str, QPushButton] = {}
        for spec in BUILTIN_MODELS:
            card = QFrame()
            card.setProperty("class", "Card")
            c_lay = QHBoxLayout(card)
            c_lay.setContentsMargins(14, 12, 14, 12)

            info_col = QVBoxLayout()
            info_col.setSpacing(4)
            title_row = QHBoxLayout()
            name_lbl = QLabel(f"{spec.name}  ({spec.id})")
            name_lbl.setProperty("class", "CardTitle")
            tag_lbl = QLabel(f"约 {spec.size_gb:.1f} GB · {spec.recommended_gpu}")
            tag_lbl.setProperty("class", "BadgeBlue")
            title_row.addWidget(name_lbl)
            title_row.addWidget(tag_lbl)
            title_row.addStretch()
            info_col.addLayout(title_row)

            desc_lbl = QLabel(f"{spec.description}  速度参考：{spec.speed_label}")
            desc_lbl.setWordWrap(True)
            desc_lbl.setProperty("class", "Muted")
            info_col.addWidget(desc_lbl)

            btn = QPushButton("加载并设为默认")
            btn.setProperty("class", "Primary")
            btn.setFixedWidth(132)
            btn.clicked.connect(lambda _checked=False, s=spec: self._load_model_async(s))
            self._model_buttons[spec.id] = btn

            c_lay.addLayout(info_col, 1)
            c_lay.addWidget(btn)
            cards_lay.addWidget(card)

        cards_lay.addStretch()
        scroll.setWidget(container)
        outer.addWidget(scroll, 1)
        self._refresh_model_buttons()
        return page

    def _build_playground_page(self) -> QWidget:
        page = QWidget()
        lay = QVBoxLayout(page)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(10)

        header = QLabel("本地修图测试台（不打开 PS 也能快速验证模型效果）")
        header.setProperty("class", "SectionTitle")
        lay.addWidget(header)

        ctrl_row = QHBoxLayout()
        btn_open = QPushButton("选择图片")
        btn_open.clicked.connect(self._playground_open_image)
        btn_clear = QPushButton("清除涂抹")
        btn_clear.clicked.connect(lambda: self.canvas.clear_mask())
        self.combo_pg_model = QComboBox()
        for m in BUILTIN_MODELS:
            self.combo_pg_model.addItem(f"{m.name} ({m.id})", m.id)
        self.slider_brush = QSlider(Qt.Orientation.Horizontal)
        self.slider_brush.setRange(10, 100)
        self.slider_brush.setValue(36)
        self.slider_brush.setFixedWidth(120)
        self.slider_brush.valueChanged.connect(lambda v: self.canvas.set_brush_size(v))

        ctrl_row.addWidget(btn_open)
        ctrl_row.addWidget(btn_clear)
        ctrl_row.addWidget(QLabel("画笔"))
        ctrl_row.addWidget(self.slider_brush)
        ctrl_row.addStretch()
        ctrl_row.addWidget(QLabel("模型"))
        ctrl_row.addWidget(self.combo_pg_model)
        lay.addLayout(ctrl_row)

        canvas_row = QHBoxLayout()
        self.canvas = MaskPaintCanvas()
        self.lbl_pg_result = QLabel("生成结果将显示在这里")
        self.lbl_pg_result.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.lbl_pg_result.setMinimumSize(360, 280)
        self.lbl_pg_result.setStyleSheet(
            "background-color: #12151b; border: 1px solid #2b303c; border-radius: 10px; color: #7e879c;"
        )
        canvas_row.addWidget(self.canvas, 1)
        canvas_row.addWidget(self.lbl_pg_result, 1)
        lay.addLayout(canvas_row, 1)

        prompt_row = QHBoxLayout()
        self.txt_pg_prompt = QLineEdit()
        self.txt_pg_prompt.setPlaceholderText("留空默认清除涂抹区域；或输入英文特效描述词（如 soft warm volumetric sunbeams）")
        self.btn_pg_run = QPushButton("开始本地生成")
        self.btn_pg_run.setProperty("class", "Primary")
        self.btn_pg_run.clicked.connect(self._run_playground_async)
        prompt_row.addWidget(self.txt_pg_prompt, 1)
        prompt_row.addWidget(self.btn_pg_run)
        lay.addLayout(prompt_row)
        return page

    def _build_logs_page(self) -> QWidget:
        page = QWidget()
        lay = QVBoxLayout(page)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(10)

        top = QHBoxLayout()
        header = QLabel("API 调用日志与最近结果")
        header.setProperty("class", "SectionTitle")
        btn_clear = QPushButton("清空日志")
        btn_clear.clicked.connect(self._clear_logs)
        top.addWidget(header)
        top.addStretch()
        top.addWidget(btn_clear)
        lay.addLayout(top)

        self.tbl_logs = QTableWidget(0, 6)
        self.tbl_logs.setHorizontalHeaderLabels(["时间", "接口", "模型", "状态", "耗时", "提示词 / 错误"])
        self.tbl_logs.horizontalHeader().setSectionResizeMode(5, QHeaderView.ResizeMode.Stretch)
        self.tbl_logs.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        lay.addWidget(self.tbl_logs, 1)
        return page

    def _build_settings_page(self) -> QWidget:
        page = QWidget()
        lay = QVBoxLayout(page)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(12)

        header = QLabel("偏好设置")
        header.setProperty("class", "SectionTitle")
        lay.addWidget(header)

        card = QFrame()
        card.setProperty("class", "Card")
        c_lay = QVBoxLayout(card)
        c_lay.setContentsMargins(16, 14, 16, 14)
        c_lay.setSpacing(10)

        row_port = QHBoxLayout()
        row_port.addWidget(QLabel("本地 API 端口"))
        self.spin_port = QSpinBox()
        self.spin_port.setRange(1024, 65535)
        self.spin_port.setValue(self.config.port)
        row_port.addWidget(self.spin_port)
        row_port.addStretch()
        c_lay.addLayout(row_port)

        c_lay.addWidget(QLabel("API Key（对应 PS 插件里的 LocalGen Studio API Key）"))
        self.edit_api_key = QLineEdit(self.config.api_key)
        c_lay.addWidget(self.edit_api_key)

        hf_header = QHBoxLayout()
        hf_header.addWidget(QLabel("HuggingFace 下载镜像地址（国内推荐 https://hf-mirror.com）"))
        hf_header.addStretch()
        self.btn_probe_hf = QPushButton("检测节点并自动选最快国内源")
        self.btn_probe_hf.clicked.connect(self._probe_hf_mirrors_async)
        hf_header.addWidget(self.btn_probe_hf)
        c_lay.addLayout(hf_header)
        self.edit_hf = QLineEdit(self.config.hf_endpoint)
        c_lay.addWidget(self.edit_hf)
        self.lbl_hf_probe = QLabel("提示：如下载模型较慢，点击上方按钮自动检测节点延迟并切换最快镜像。")
        self.lbl_hf_probe.setProperty("class", "Muted")
        self.lbl_hf_probe.setWordWrap(True)
        c_lay.addWidget(self.lbl_hf_probe)

        row_idle = QHBoxLayout()
        row_idle.addWidget(QLabel("空闲自动释放显存（分钟，0 为不自动释放）"))
        self.spin_idle = QSpinBox()
        self.spin_idle.setRange(0, 120)
        self.spin_idle.setValue(self.config.idle_unload_minutes)
        row_idle.addWidget(self.spin_idle)
        row_idle.addStretch()
        c_lay.addLayout(row_idle)

        self.chk_offload = QCheckBox("8-12 GB 显存自动开启 CPU Offload（与 Photoshop 共存防爆显存，推荐开启）")
        self.chk_offload.setChecked(self.config.low_vram_offload)
        c_lay.addWidget(self.chk_offload)

        self.chk_lan = QCheckBox("允许局域网设备访问（监听 0.0.0.0，保存后自动重启服务）")
        self.chk_lan.setChecked(self.config.allow_lan)
        c_lay.addWidget(self.chk_lan)

        self.chk_tray = QCheckBox("关闭窗口时最小化到 Windows 系统托盘（后台继续为 PS 提供 API）")
        self.chk_tray.setChecked(self.config.minimize_to_tray)
        c_lay.addWidget(self.chk_tray)

        btn_save = QPushButton("保存设置并应用")
        btn_save.setProperty("class", "Primary")
        btn_save.setFixedWidth(150)
        btn_save.clicked.connect(self._save_settings)
        c_lay.addWidget(btn_save, alignment=Qt.AlignmentFlag.AlignLeft)

        lay.addWidget(card)
        lay.addStretch()
        return page

    def _setup_tray(self) -> None:
        self.tray = QSystemTrayIcon(_create_app_icon(), self)
        menu = QMenu()
        act_show = QAction("打开主窗口", self)
        act_show.triggered.connect(self._restore_from_tray)
        act_unload = QAction("释放显存", self)
        act_unload.triggered.connect(self._unload_model_async)
        act_quit = QAction("彻底退出 LocalGen Studio", self)
        act_quit.triggered.connect(self._force_quit)
        menu.addAction(act_show)
        menu.addAction(act_unload)
        menu.addSeparator()
        menu.addAction(act_quit)
        self.tray.setContextMenu(menu)
        self.tray.setToolTip("LocalGen Studio — Windows 本地 AI 修图服务")
        self.tray.activated.connect(
            lambda reason: self._restore_from_tray()
            if reason == QSystemTrayIcon.ActivationReason.DoubleClick
            else None
        )
        self.tray.show()

    def _setup_timers(self) -> None:
        self.hw_timer = QTimer(self)
        self.hw_timer.timeout.connect(self._refresh_hardware_ui)
        self.hw_timer.start(3500)

        self.idle_timer = QTimer(self)
        self.idle_timer.timeout.connect(
            lambda: self.engine.check_idle_unload(self.config.idle_unload_minutes)
        )
        self.idle_timer.start(30000)

    def _on_nav_changed(self, idx: int) -> None:
        self.pages.setCurrentIndex(idx)

    def _show_banner(self, message: str, is_error: bool) -> None:
        short = message.strip().replace("\n", " ")
        if len(short) > 220:
            short = short[:220] + "..."
        self.lbl_banner.setText(short)
        if is_error:
            self.banner_frame.setStyleSheet(
                "background-color: #311a1e; border: 1px solid #991b1b; border-radius: 8px; padding: 4px 10px;"
            )
        else:
            self.banner_frame.setStyleSheet(
                "background-color: #1c2738; border: 1px solid #2563eb; border-radius: 8px; padding: 4px 10px;"
            )
        self.banner_frame.setVisible(True)

    def _refresh_api_info_label(self) -> None:
        active = self.engine.loaded_model_id or self.config.active_model_id
        self.lbl_api_info.setText(
            f"Base URL : {self.config.base_url}\n"
            f"API Key  : {self.config.api_key}\n"
            f"Model ID : {active}"
        )

    def _refresh_hardware_ui(self) -> None:
        if self._hw_sampling:
            return
        self._hw_sampling = True

        def _sample():
            try:
                snap = capture_hardware_snapshot()
                self.signals.hardware_updated.emit(snap)
            finally:
                self._hw_sampling = False

        threading.Thread(target=_sample, daemon=True, name="HardwareSampler").start()

    def _apply_hardware_snapshot(self, snap: HardwareSnapshot) -> None:
        self.lbl_gpu_name.setText(snap.gpu_name)
        if snap.vram_total_gb > 0:
            self.vram_bar.setValue(int(snap.vram_ratio * 100))
            self.lbl_vram_text.setText(f"显存: {snap.vram_used_gb:.1f} / {snap.vram_total_gb:.1f} GB")
        else:
            self.vram_bar.setValue(0)
            self.lbl_vram_text.setText("显存: CPU 推理模式")

        if snap.ram_total_gb > 0:
            self.ram_bar.setValue(int(snap.ram_ratio * 100))
            self.lbl_ram_text.setText(f"内存: {snap.ram_used_gb:.1f} / {snap.ram_total_gb:.1f} GB")
        else:
            self.ram_bar.setValue(0)
            self.lbl_ram_text.setText("内存: --")

        self.lbl_pressure.setText(snap.pressure_label)

    def _set_server_badge(self, text: str, badge_class: str) -> None:
        self.lbl_server_status.setText(text)
        self.lbl_server_status.setProperty("class", badge_class)
        self.lbl_server_status.style().unpolish(self.lbl_server_status)
        self.lbl_server_status.style().polish(self.lbl_server_status)

    def _on_server_error(self, err: str) -> None:
        self._set_server_badge("API 异常停止", "BadgeAmber")
        self.btn_toggle_server.setText("启动 API 服务")
        self._show_banner(f"API 服务异常停止: {err}", True)

    def _refresh_model_buttons(self) -> None:
        loaded = self.engine.loaded_model_id
        for mid, btn in self._model_buttons.items():
            if loaded == mid:
                btn.setText("已加载 ✓")
            elif self.config.active_model_id == mid:
                btn.setText("默认（点此预热）")
            else:
                btn.setText("加载并设为默认")

    def _start_api_server(self) -> None:
        try:
            self.server.start(self.config.bind_host, self.config.port)
            self._set_server_badge(f"运行中 · 端口 {self.config.port}", "BadgeGreen")
            self.btn_toggle_server.setText("停止 API 服务")
        except Exception as exc:
            self._set_server_badge("API 未启动", "BadgeAmber")
            self.btn_toggle_server.setText("启动 API 服务")
            self._show_banner(f"启动 API 失败: {exc}", True)

    def _toggle_api_server(self) -> None:
        if self.server.is_running:
            self.server.stop()
            self._set_server_badge("API 服务已停止", "BadgeAmber")
            self.btn_toggle_server.setText("启动 API 服务")
        else:
            self._start_api_server()

    def _copy_ps_config(self) -> None:
        active = self.engine.loaded_model_id or self.config.active_model_id
        text = (
            f"Base URL: {self.config.base_url}\n"
            f"API Key: {self.config.api_key}\n"
            f"Model ID: {active}"
        )
        QApplication.clipboard().setText(text)
        self._show_banner("已复制 PS 插件配置到剪贴板！", False)

    def _check_ai_env_async(self) -> None:
        if self._env_installing:
            return

        def _job():
            res = check_ai_environment()
            self.signals.env_checked.emit(res)

        threading.Thread(target=_job, daemon=True, name="EnvChecker").start()

    def _on_env_checked(self, res: EnvCheckResult) -> None:
        self._env_status = res
        if res.ready:
            self.env_card.setVisible(False)
            self.txt_env_log.setVisible(False)
            return

        self.lbl_env_title.setText("检测到 AI 推理环境有缺失，是否一键补全？")
        self.lbl_env_detail.setText(
            f"{res.summary}。你可以先安装 Photoshop 插件或浏览设置；补全后即可加载本地 AI 模型。"
        )
        self.btn_install_env.setEnabled(res.can_auto_install and not self._env_installing)
        if not res.can_auto_install:
            self.btn_install_env.setText("独立版 .exe 不支持热补全")
        else:
            self.btn_install_env.setText("一键补全 AI 环境（自动选国内源）")
        self.env_card.setVisible(True)

    def _start_install_ai_env(self) -> None:
        if self._env_installing:
            return
        self._env_installing = True
        self.btn_install_env.setEnabled(False)
        self.btn_recheck_env.setEnabled(False)
        self.btn_install_env.setText("正在自动补全环境...")
        self.lbl_env_title.setText("正在自动测速国内源并补全 AI 推理环境（无需关闭窗口）...")
        self.txt_env_log.clear()
        self.txt_env_log.setVisible(True)
        self.env_card.setVisible(True)

        def _job():
            try:
                res = install_missing_ai_environment(
                    on_log=lambda line: self.signals.env_install_log.emit(line),
                    on_step=lambda step: self.signals.status_toast.emit(step, False),
                )
                self.signals.env_install_done.emit(True, res.summary, res)
            except Exception as exc:
                self.signals.env_install_done.emit(False, str(exc), None)

        threading.Thread(target=_job, daemon=True, name="EnvInstaller").start()

    def _on_env_install_log(self, line: str) -> None:
        self.txt_env_log.append(line)

    def _on_env_install_done(self, ok: bool, message: str, res) -> None:
        self._env_installing = False
        self.btn_recheck_env.setEnabled(True)
        if ok and res is not None:
            self._env_status = res
            self.env_card.setVisible(False)
            self.txt_env_log.setVisible(False)
            self._refresh_hardware_ui()
            self._show_banner(f"环境补全成功：{message}！现在可直接加载任意本地模型。", False)
        else:
            self.btn_install_env.setEnabled(True)
            self.btn_install_env.setText("重试一键补全 AI 环境")
            self.lbl_env_title.setText("AI 环境补全未完成，请查看下方日志后重试")
            self._show_banner(f"环境补全失败: {message}", True)

    def _ensure_env_ready_or_prompt(self) -> bool:
        if self._env_installing:
            self._show_banner("正在补全 AI 推理环境，请等待下方安装完成后再加载模型。", False)
            return False
        res = self._env_status or check_ai_environment()
        self._env_status = res
        if res.ready:
            return True
        self._on_env_checked(res)
        if not res.can_auto_install:
            self._show_banner(f"无法加载模型：{res.summary}", True)
            return False
        reply = QMessageBox.question(
            self,
            "缺少 AI 推理环境",
            f"当前尚未补全本地 AI 推理环境：\n{res.summary}\n\n"
            "是否立即在应用内自动测速国内源并一键补全？",
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
        )
        if reply == QMessageBox.StandardButton.Yes:
            self._start_install_ai_env()
        return False

    def _load_model_async(self, spec: LocalModelSpec) -> None:
        if not self._ensure_env_ready_or_prompt():
            return
        self.config.active_model_id = spec.id
        self.store.save(self.config)
        self._refresh_api_info_label()
        self._show_banner(f"正在加载 {spec.name}（首次需从镜像自动下载约 {spec.size_gb:.1f} GB）...", False)

        def _job():
            try:
                self.engine.load_model(
                    spec.id,
                    hf_endpoint=self.config.hf_endpoint,
                    low_vram_offload=self.config.low_vram_offload,
                )
                self.signals.model_loaded.emit(spec.id)
            except Exception as exc:
                self.signals.status_toast.emit(f"模型加载失败: {exc}", True)

        threading.Thread(target=_job, daemon=True).start()

    def _on_model_loaded(self, model_id: str) -> None:
        self._refresh_model_buttons()
        self._refresh_api_info_label()
        self._refresh_hardware_ui()
        self._show_banner(f"模型 {model_id} 已加载就绪，可直接在 Photoshop 中生成！", False)

    def _unload_model_async(self) -> None:
        threading.Thread(target=self.engine.unload, daemon=True).start()
        QTimer.singleShot(500, self._refresh_model_buttons)
        QTimer.singleShot(600, self._refresh_hardware_ui)

    def _toggle_tunnel(self) -> None:
        if self.tunnel.is_running:
            self.tunnel.stop()
            self.btn_tunnel.setText("开启公网隧道")
            self.lbl_tunnel_url.setText("隧道已关闭")
            return
        try:
            self.tunnel.start(self.config.port)
            self.btn_tunnel.setText("关闭公网隧道")
            self.lbl_tunnel_url.setText("正在向 Cloudflare 申请临时公网 HTTPS 地址...")
        except Exception as exc:
            self._show_banner(str(exc), True)

    def _on_tunnel_url_ready(self, url: str) -> None:
        self.lbl_tunnel_url.setText(f"公网地址：{url}   (API Key: {self.config.api_key})")
        self._show_banner(f"公网隧道已就绪：{url}", False)

    def _playground_open_image(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "选择测试图片", "", "Images (*.png *.jpg *.jpeg *.webp *.bmp)"
        )
        if path:
            self.canvas.load_image_path(path)

    def _run_playground_async(self) -> None:
        if not self._ensure_env_ready_or_prompt():
            return
        if not self.canvas.has_image():
            self._show_banner("请先点击「选择图片」载入一张测试图。", True)
            return
        try:
            img_bytes, mask_bytes = self.canvas.export_image_and_mask_png()
        except Exception as exc:
            self._show_banner(str(exc), True)
            return

        model_id = self.combo_pg_model.currentData()
        prompt = self.txt_pg_prompt.text().strip()
        self.btn_pg_run.setEnabled(False)
        self.btn_pg_run.setText("生成中...")

        def _job():
            try:
                outs = self.engine.edit_images(
                    model_id=model_id,
                    image_bytes=img_bytes,
                    mask_bytes=mask_bytes,
                    prompt=prompt,
                    count=1,
                    hf_endpoint=self.config.hf_endpoint,
                    low_vram_offload=self.config.low_vram_offload,
                )
                self.signals.playground_result.emit(outs[0])
            except Exception as exc:
                self.signals.playground_error.emit(str(exc))

        threading.Thread(target=_job, daemon=True).start()

    def _on_playground_result(self, png_bytes: bytes) -> None:
        self.btn_pg_run.setEnabled(True)
        self.btn_pg_run.setText("开始本地生成")
        pm = QPixmap()
        pm.loadFromData(png_bytes, "PNG")
        self.lbl_pg_result.setPixmap(
            pm.scaled(
                self.lbl_pg_result.size(),
                Qt.AspectRatioMode.KeepAspectRatio,
                Qt.TransformationMode.SmoothTransformation,
            )
        )
        self._refresh_hardware_ui()

    def _on_playground_error(self, msg: str) -> None:
        self.btn_pg_run.setEnabled(True)
        self.btn_pg_run.setText("开始本地生成")
        self._show_banner(f"生成失败: {msg}", True)

    def _on_log_added(self, entry: APILogEntry) -> None:
        self.logs.insert(0, entry)
        self.tbl_logs.insertRow(0)
        vals = [
            entry.timestamp,
            entry.endpoint,
            entry.model_id,
            str(entry.status_code),
            f"{entry.duration_ms} ms",
            entry.error_message or entry.prompt or "(留空清除)",
        ]
        for col, text in enumerate(vals):
            self.tbl_logs.setItem(0, col, QTableWidgetItem(text))

    def _clear_logs(self) -> None:
        self.logs.clear()
        self.tbl_logs.setRowCount(0)

    def _probe_hf_mirrors_async(self) -> None:
        self.btn_probe_hf.setEnabled(False)
        self.btn_probe_hf.setText("节点测速中...")
        self.lbl_hf_probe.setText("正在并发检测国内镜像与官方节点延迟...")

        def _job():
            best, ranked = pick_fastest_mirror(HF_MIRRORS)
            self.signals.mirror_probe_done.emit(best, ranked)

        threading.Thread(target=_job, daemon=True, name="MirrorProbe").start()

    def _on_mirror_probe_done(self, best, ranked) -> None:
        self.btn_probe_hf.setEnabled(True)
        self.btn_probe_hf.setText("检测节点并自动选最快国内源")
        summary_parts = []
        for item in ranked:
            if item.ok and item.latency_ms is not None:
                summary_parts.append(f"{item.name}: {item.latency_ms} ms")
            else:
                summary_parts.append(f"{item.name}: 超时/不可用")
        summary = "  |  ".join(summary_parts)

        if best is not None:
            self.edit_hf.setText(best.url)
            self.config.hf_endpoint = best.url
            self.store.save(self.config)
            self.lbl_hf_probe.setText(f"已自动切换到最快节点：{best.name} ({best.latency_ms} ms)  —  {summary}")
            self._show_banner(f"已自动切换到最快模型节点：{best.name} ({best.latency_ms} ms)", False)
        else:
            self.lbl_hf_probe.setText(f"所有节点均超时，请检查网络连接  —  {summary}")
            self._show_banner("节点测速全部超时，请检查网络或代理设置。", True)

    def _save_settings(self) -> None:
        need_restart = (
            self.spin_port.value() != self.config.port
            or self.chk_lan.isChecked() != self.config.allow_lan
        )
        self.config.port = self.spin_port.value()
        self.config.api_key = self.edit_api_key.text().strip() or "sk-localgen-m4"
        self.config.hf_endpoint = self.edit_hf.text().strip() or "https://hf-mirror.com"
        self.config.idle_unload_minutes = self.spin_idle.value()
        self.config.low_vram_offload = self.chk_offload.isChecked()
        self.config.allow_lan = self.chk_lan.isChecked()
        self.config.minimize_to_tray = self.chk_tray.isChecked()
        self.store.save(self.config)
        self._refresh_api_info_label()

        if need_restart and self.server.is_running:
            self.server.stop()
            self._start_api_server()
        self._show_banner("设置已保存并生效。", False)

    def _refresh_ps_plugin_status(self) -> None:
        st = get_plugin_install_status()
        if not st.bundled_available:
            self.lbl_ps_plugin_status.setText("未内置插件资源")
            self.btn_install_ps_plugin.setEnabled(False)
            return
        if st.installed:
            self.lbl_ps_plugin_status.setText(f"已安装 v{st.bundled_version} ✓")
            self.lbl_ps_plugin_status.setProperty("class", "BadgeGreen")
            self.btn_install_ps_plugin.setText("更新 / 重装 PS 插件")
        else:
            self.lbl_ps_plugin_status.setText(f"未安装 (内置 v{st.bundled_version})")
            self.lbl_ps_plugin_status.setProperty("class", "BadgeAmber")
            self.btn_install_ps_plugin.setText("一键安装 PS 插件")
        self.lbl_ps_plugin_status.style().unpolish(self.lbl_ps_plugin_status)
        self.lbl_ps_plugin_status.style().polish(self.lbl_ps_plugin_status)

    def _install_ps_plugin(self) -> None:
        try:
            target = install_ps_plugin()
            self._refresh_ps_plugin_status()
            self._show_banner(f"PS 插件已安装到 {target}，请重启 Photoshop。", False)
            QMessageBox.information(
                self,
                "Photoshop 插件安装完成",
                f"已将「AI 创成式生成」插件写入：\n{target}\n\n"
                "请完全退出并重新启动 Adobe Photoshop，\n"
                "即可在「增效工具 -> AI 创成式生成」中使用！",
            )
        except Exception as exc:
            self._show_banner(f"安装 PS 插件失败: {exc}", True)

    def _restore_from_tray(self) -> None:
        self.showNormal()
        self.activateWindow()

    def closeEvent(self, event):
        if self.config.minimize_to_tray and self.tray.isVisible():
            event.ignore()
            self.hide()
            self.tray.showMessage(
                "LocalGen Studio 已最小化到托盘",
                f"本地 API 仍在后台监听端口 {self.config.port}，Photoshop 可继续直接调用。",
                QSystemTrayIcon.MessageIcon.Information,
                2500,
            )
            return
        self._force_quit()

    def _force_quit(self) -> None:
        self.tunnel.stop()
        self.server.stop()
        self.engine.shutdown()
        self.tray.hide()
        QApplication.quit()
