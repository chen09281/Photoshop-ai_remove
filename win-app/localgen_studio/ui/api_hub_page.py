"""Windows 端 PS 插件 API 配置与一键导出中心页面"""

import json
from pathlib import Path
import threading
from typing import Callable, List, Optional

from PySide6.QtCore import QObject, Signal
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QFileDialog,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QScrollArea,
    QVBoxLayout,
    QWidget,
)

from ..config import AppConfig
from ..plugin_config_hub import (
    PSPluginConfigProfile,
    PluginProfileStore,
    build_plugin_config_bundle,
    fetch_remote_models,
    merge_profile_from_json,
)


class _HubSignals(QObject):
    models_fetched = Signal(str, bool, str, list)  # (provider, ok, msg, models)


class APIConfigHubPage(QWidget):
    def __init__(
        self,
        profile_store: PluginProfileStore,
        get_profile: Callable[[], PSPluginConfigProfile],
        set_profile: Callable[[PSPluginConfigProfile], None],
        get_app_config: Callable[[], AppConfig],
        get_loaded_model: Callable[[], Optional[str]],
        on_toast: Callable[[str, bool], None],
    ):
        super().__init__()
        self._store = profile_store
        self._get_profile = get_profile
        self._set_profile = set_profile
        self._get_app_config = get_app_config
        self._get_loaded_model = get_loaded_model
        self._on_toast = on_toast
        self._signals = _HubSignals()
        self._signals.models_fetched.connect(self._on_models_fetched)

        self._build_ui()
        self.refresh_from_profile()

    def _build_ui(self) -> None:
        outer = QVBoxLayout(self)
        outer.setContentsMargins(0, 0, 0, 0)

        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)

        body = QWidget()
        lay = QVBoxLayout(body)
        lay.setContentsMargins(0, 0, 8, 12)
        lay.setSpacing(14)

        title = QLabel("PS 插件 API 配置中心")
        title.setProperty("class", "SectionTitle")
        desc = QLabel(
            "统一管理云端中转站（Image2 / OpenAI / Nano Banana）与本机引擎，"
            "一键导出为 Photoshop 插件可用的 .json 配置文件，或在 PS 插件内直接点击「从 App 一键同步」。"
        )
        desc.setWordWrap(True)
        desc.setProperty("class", "Muted")
        lay.addWidget(title)
        lay.addWidget(desc)

        # 一键导出与同步卡片
        action_card = QFrame()
        action_card.setProperty("class", "Card")
        ac_lay = QVBoxLayout(action_card)
        ac_lay.setSpacing(10)

        ac_top = QHBoxLayout()
        ac_title = QLabel("一键导出 / 同步到 Photoshop 插件")
        ac_title.setStyleSheet("font-weight: 600; font-size: 14px;")
        self.chk_include_keys = QCheckBox("导出时包含 API Key")
        self.chk_include_keys.setChecked(True)
        ac_top.addWidget(ac_title)
        ac_top.addStretch()
        ac_top.addWidget(self.chk_include_keys)
        ac_lay.addLayout(ac_top)

        btn_row = QHBoxLayout()
        btn_export = QPushButton("一键导出插件配置 (.json)")
        btn_export.setProperty("class", "Primary")
        btn_export.clicked.connect(self._on_export_json)

        btn_copy = QPushButton("复制配置码")
        btn_copy.clicked.connect(self._on_copy_json)

        btn_import = QPushButton("导入已有 JSON")
        btn_import.clicked.connect(self._on_import_json)

        btn_save = QPushButton("保存配置")
        btn_save.clicked.connect(self._on_save_clicked)

        btn_row.addWidget(btn_export)
        btn_row.addWidget(btn_copy)
        btn_row.addWidget(btn_import)
        btn_row.addWidget(btn_save)
        btn_row.addStretch()
        ac_lay.addLayout(btn_row)

        tip = QLabel("提示：保持 LocalGen Studio 运行时，打开 PS 插件设置页点「从 App 一键同步」可免文件瞬间导入；分享配置给他人时可取消勾选「包含 API Key」。")
        tip.setWordWrap(True)
        tip.setProperty("class", "Muted")
        ac_lay.addWidget(tip)
        lay.addWidget(action_card)

        # 默认激活引擎
        active_card = QFrame()
        active_card.setProperty("class", "Card")
        act_lay = QHBoxLayout(active_card)
        act_lay.addWidget(QLabel("插件默认激活引擎"))
        act_lay.addStretch()
        self.cmb_active_provider = QComboBox()
        self.cmb_active_provider.addItem("LocalGen Studio (本机引擎)", "localgen-studio")
        self.cmb_active_provider.addItem("Image2 / OpenAI 兼容", "openai-image")
        self.cmb_active_provider.addItem("Nano Banana (Gemini)", "nano-banana")
        self.cmb_active_provider.addItem("本地 ComfyUI", "comfyui")
        self.cmb_active_provider.addItem("本地 SD WebUI", "sd-webui")
        self.cmb_active_provider.setMinimumWidth(220)
        self.cmb_active_provider.currentIndexChanged.connect(self._auto_save_silent)
        act_lay.addWidget(self.cmb_active_provider)
        lay.addWidget(active_card)

        # Image2 / OpenAI 兼容卡片
        oai_card = QFrame()
        oai_card.setProperty("class", "Card")
        oai_lay = QVBoxLayout(oai_card)
        oai_lay.setSpacing(8)

        oai_head = QHBoxLayout()
        oai_lbl = QLabel("Image2 / OpenAI 兼容（含国内中转站）")
        oai_lbl.setStyleSheet("font-weight: 600; font-size: 14px;")
        self.btn_test_oai = QPushButton("测试并获取模型")
        self.btn_test_oai.clicked.connect(lambda: self._test_provider("openai"))
        oai_head.addWidget(oai_lbl)
        oai_head.addStretch()
        oai_head.addWidget(self.btn_test_oai)
        oai_lay.addLayout(oai_head)

        self.ed_oai_url = QLineEdit()
        self.ed_oai_url.setPlaceholderText("https://api.openai.com 或第三方中转站地址")
        self.ed_oai_url.editingFinished.connect(self._auto_save_silent)

        self.ed_oai_key = QLineEdit()
        self.ed_oai_key.setEchoMode(QLineEdit.EchoMode.Password)
        self.ed_oai_key.setPlaceholderText("sk-...")
        self.ed_oai_key.editingFinished.connect(self._auto_save_silent)
        btn_oai_eye = QPushButton("显示")
        btn_oai_eye.setCheckable(True)
        btn_oai_eye.toggled.connect(
            lambda checked: (
                self.ed_oai_key.setEchoMode(QLineEdit.EchoMode.Normal if checked else QLineEdit.EchoMode.Password),
                btn_oai_eye.setText("隐藏" if checked else "显示"),
            )
        )

        self.ed_oai_model = QLineEdit()
        self.ed_oai_model.setPlaceholderText("gpt-image-1 / gpt-image-2")
        self.ed_oai_model.editingFinished.connect(self._auto_save_silent)

        self.cmb_oai_quality = QComboBox()
        for q in ("auto", "low", "medium", "high"):
            self.cmb_oai_quality.addItem(q, q)
        self.cmb_oai_quality.currentIndexChanged.connect(self._auto_save_silent)

        self.cmb_oai_models = QComboBox()
        self.cmb_oai_models.setVisible(False)
        self.cmb_oai_models.currentTextChanged.connect(self._on_pick_oai_model)

        self.lbl_oai_status = QLabel("")
        self.lbl_oai_status.setWordWrap(True)
        self.lbl_oai_status.setProperty("class", "Muted")

        oai_lay.addWidget(QLabel("Base URL"))
        oai_lay.addWidget(self.ed_oai_url)
        oai_lay.addWidget(QLabel("API Key"))
        oai_key_row = QHBoxLayout()
        oai_key_row.addWidget(self.ed_oai_key, 1)
        oai_key_row.addWidget(btn_oai_eye)
        oai_lay.addLayout(oai_key_row)

        oai_m_row = QHBoxLayout()
        oai_m_row.addWidget(QLabel("Model ID"))
        oai_m_row.addWidget(self.ed_oai_model, 1)
        oai_m_row.addWidget(QLabel("画质"))
        oai_m_row.addWidget(self.cmb_oai_quality)
        oai_lay.addLayout(oai_m_row)
        oai_lay.addWidget(self.cmb_oai_models)
        oai_lay.addWidget(self.lbl_oai_status)
        lay.addWidget(oai_card)

        # Nano Banana (Gemini) 卡片
        nano_card = QFrame()
        nano_card.setProperty("class", "Card")
        nano_lay = QVBoxLayout(nano_card)
        nano_lay.setSpacing(8)

        nano_head = QHBoxLayout()
        nano_lbl = QLabel("Nano Banana (Gemini Image)")
        nano_lbl.setStyleSheet("font-weight: 600; font-size: 14px;")
        self.btn_test_nano = QPushButton("测试并获取模型")
        self.btn_test_nano.clicked.connect(lambda: self._test_provider("nano"))
        nano_head.addWidget(nano_lbl)
        nano_head.addStretch()
        nano_head.addWidget(self.btn_test_nano)
        nano_lay.addLayout(nano_head)

        self.cmb_nano_proto = QComboBox()
        self.cmb_nano_proto.addItem("Google Gemini 原生协议", "gemini-native")
        self.cmb_nano_proto.addItem("EvoLink / 异步图像接口", "evolink-async")
        self.cmb_nano_proto.addItem("第三方中转 (OpenAI Chat)", "openai-chat-compat")
        self.cmb_nano_proto.currentIndexChanged.connect(self._auto_save_silent)

        self.ed_nano_url = QLineEdit()
        self.ed_nano_url.setPlaceholderText("https://generativelanguage.googleapis.com")
        self.ed_nano_url.editingFinished.connect(self._auto_save_silent)

        self.ed_nano_key = QLineEdit()
        self.ed_nano_key.setEchoMode(QLineEdit.EchoMode.Password)
        self.ed_nano_key.setPlaceholderText("AIza... 或 sk-...")
        self.ed_nano_key.editingFinished.connect(self._auto_save_silent)
        btn_nano_eye = QPushButton("显示")
        btn_nano_eye.setCheckable(True)
        btn_nano_eye.toggled.connect(
            lambda checked: (
                self.ed_nano_key.setEchoMode(QLineEdit.EchoMode.Normal if checked else QLineEdit.EchoMode.Password),
                btn_nano_eye.setText("隐藏" if checked else "显示"),
            )
        )

        self.ed_nano_model = QLineEdit()
        self.ed_nano_model.setPlaceholderText("gemini-2.5-flash-image")
        self.ed_nano_model.editingFinished.connect(self._auto_save_silent)

        self.cmb_nano_models = QComboBox()
        self.cmb_nano_models.setVisible(False)
        self.cmb_nano_models.currentTextChanged.connect(self._on_pick_nano_model)

        self.lbl_nano_status = QLabel("")
        self.lbl_nano_status.setWordWrap(True)
        self.lbl_nano_status.setProperty("class", "Muted")

        nano_top_row = QHBoxLayout()
        nano_top_row.addWidget(QLabel("协议"))
        nano_top_row.addWidget(self.cmb_nano_proto, 1)
        nano_top_row.addWidget(QLabel("Model ID"))
        nano_top_row.addWidget(self.ed_nano_model, 1)
        nano_lay.addLayout(nano_top_row)

        nano_lay.addWidget(QLabel("Base URL"))
        nano_lay.addWidget(self.ed_nano_url)
        nano_lay.addWidget(QLabel("API Key"))
        nano_key_row = QHBoxLayout()
        nano_key_row.addWidget(self.ed_nano_key, 1)
        nano_key_row.addWidget(btn_nano_eye)
        nano_lay.addLayout(nano_key_row)
        nano_lay.addWidget(self.cmb_nano_models)
        nano_lay.addWidget(self.lbl_nano_status)
        lay.addWidget(nano_card)

        # LocalGen Studio 本机自动联动摘要 + 第三方本地地址
        local_card = QFrame()
        local_card.setProperty("class", "Card")
        lc_lay = QVBoxLayout(local_card)
        lc_lay.setSpacing(6)
        lc_title = QLabel("LocalGen Studio 本机引擎（导出时自动写入） & 可选本地地址")
        lc_title.setStyleSheet("font-weight: 600; font-size: 13px;")
        self.lbl_local_summary = QLabel("")
        self.lbl_local_summary.setProperty("class", "Muted")
        self.ed_comfy_url = QLineEdit()
        self.ed_comfy_url.setPlaceholderText("http://127.0.0.1:8188")
        self.ed_comfy_url.editingFinished.connect(self._auto_save_silent)
        self.ed_sd_url = QLineEdit()
        self.ed_sd_url.setPlaceholderText("http://127.0.0.1:7860")
        self.ed_sd_url.editingFinished.connect(self._auto_save_silent)

        lc_lay.addWidget(lc_title)
        lc_lay.addWidget(self.lbl_local_summary)
        row_other = QHBoxLayout()
        row_other.addWidget(QLabel("ComfyUI"))
        row_other.addWidget(self.ed_comfy_url, 1)
        row_other.addWidget(QLabel("SD WebUI"))
        row_other.addWidget(self.ed_sd_url, 1)
        lc_lay.addLayout(row_other)
        lay.addWidget(local_card)
        lay.addStretch()

        scroll.setWidget(body)
        outer.addWidget(scroll)

    def refresh_from_profile(self) -> None:
        p = self._get_profile()
        self.blockSignals(True)
        idx = self.cmb_active_provider.findData(p.active_provider)
        self.cmb_active_provider.setCurrentIndex(idx if idx >= 0 else 0)

        self.ed_oai_url.setText(p.openai_base_url)
        self.ed_oai_key.setText(p.openai_api_key)
        self.ed_oai_model.setText(p.openai_model)
        q_idx = self.cmb_oai_quality.findData(p.openai_quality)
        self.cmb_oai_quality.setCurrentIndex(q_idx if q_idx >= 0 else 0)

        p_idx = self.cmb_nano_proto.findData(p.nano_protocol)
        self.cmb_nano_proto.setCurrentIndex(p_idx if p_idx >= 0 else 0)
        self.ed_nano_url.setText(p.nano_base_url)
        self.ed_nano_key.setText(p.nano_api_key)
        self.ed_nano_model.setText(p.nano_model)

        self.ed_comfy_url.setText(p.comfyui_base_url)
        self.ed_sd_url.setText(p.sd_webui_base_url)
        self.refresh_local_summary()
        self.blockSignals(False)

    def refresh_local_summary(self) -> None:
        cfg = self._get_app_config()
        model = self._get_loaded_model() or cfg.active_model_id
        self.lbl_local_summary.setText(
            f"Base URL: {cfg.base_url}  |  API Key: {cfg.api_key}  |  当前模型: {model}"
        )

    def _collect_profile(self) -> PSPluginConfigProfile:
        p = self._get_profile()
        return PSPluginConfigProfile(
            active_provider=str(self.cmb_active_provider.currentData() or "localgen-studio"),
            nano_enabled=p.nano_enabled,
            nano_base_url=self.ed_nano_url.text().strip(),
            nano_api_key=self.ed_nano_key.text().strip(),
            nano_model=self.ed_nano_model.text().strip(),
            nano_protocol=str(self.cmb_nano_proto.currentData() or "gemini-native"),
            nano_custom_headers_json=p.nano_custom_headers_json,
            openai_enabled=p.openai_enabled,
            openai_base_url=self.ed_oai_url.text().strip(),
            openai_api_key=self.ed_oai_key.text().strip(),
            openai_model=self.ed_oai_model.text().strip(),
            openai_quality=str(self.cmb_oai_quality.currentData() or "auto"),
            openai_custom_headers_json=p.openai_custom_headers_json,
            comfyui_base_url=self.ed_comfy_url.text().strip() or "http://127.0.0.1:8188",
            sd_webui_base_url=self.ed_sd_url.text().strip() or "http://127.0.0.1:7860",
        )

    def _auto_save_silent(self) -> None:
        prof = self._collect_profile()
        self._set_profile(prof)
        self._store.save(prof)

    def _on_save_clicked(self) -> None:
        self._auto_save_silent()
        self._on_toast("已保存 API 配置，可在 PS 插件中点击「从 App 一键同步」", False)

    def _build_bundle_json(self) -> str:
        self._auto_save_silent()
        bundle = build_plugin_config_bundle(
            profile=self._get_profile(),
            app_config=self._get_app_config(),
            loaded_model_id=self._get_loaded_model(),
            include_api_keys=self.chk_include_keys.isChecked(),
            source="LocalGen Studio (Windows)",
        )
        return json.dumps(bundle, ensure_ascii=False, indent=2)

    def _on_export_json(self) -> None:
        path, _ = QFileDialog.getSaveFileName(
            self,
            "导出 Photoshop 插件 API 配置",
            "ps-ai-genfill-config.json",
            "JSON 配置文件 (*.json)",
        )
        if not path:
            return
        try:
            Path(path).write_text(self._build_bundle_json(), encoding="utf-8")
            self._on_toast(f"已导出插件配置到 {Path(path).name}，在 PS 插件点「导入 JSON」即可生效", False)
        except Exception as exc:
            self._on_toast(f"导出配置失败: {exc}", True)

    def _on_copy_json(self) -> None:
        try:
            QApplication.clipboard().setText(self._build_bundle_json())
            self._on_toast("已复制插件配置 JSON，打开 PS 插件点「粘贴配置码」即可导入", False)
        except Exception as exc:
            self._on_toast(f"复制失败: {exc}", True)

    def _on_import_json(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self,
            "导入 Photoshop 插件配置文件",
            "",
            "JSON 配置文件 (*.json)",
        )
        if not path:
            return
        try:
            raw = Path(path).read_text(encoding="utf-8")
            merged = merge_profile_from_json(raw, self._collect_profile())
            self._set_profile(merged)
            self._store.save(merged)
            self.refresh_from_profile()
            self._on_toast(f"已从 {Path(path).name} 导入 API 配置", False)
        except Exception as exc:
            self._on_toast(f"导入失败: {exc}", True)

    def _test_provider(self, provider: str) -> None:
        self._auto_save_silent()
        p = self._get_profile()
        if provider == "openai":
            self.btn_test_oai.setEnabled(False)
            self.lbl_oai_status.setText("正在测试连通性并获取模型列表...")
            url, key, is_gem = p.openai_base_url, p.openai_api_key, False
        else:
            self.btn_test_nano.setEnabled(False)
            self.lbl_nano_status.setText("正在测试连通性并获取模型列表...")
            url, key, is_gem = p.nano_base_url, p.nano_api_key, (p.nano_protocol == "gemini-native")

        def _worker():
            ok, msg, models = fetch_remote_models(url, key, is_gemini_native=is_gem)
            self._signals.models_fetched.emit(provider, ok, msg, models)

        threading.Thread(target=_worker, daemon=True).start()

    def _on_models_fetched(self, provider: str, ok: bool, msg: str, models: List[str]) -> None:
        if provider == "openai":
            self.btn_test_oai.setEnabled(True)
            self.lbl_oai_status.setText(msg)
            self.lbl_oai_status.setStyleSheet("color: #3fb950;" if ok else "color: #f85149;")
            if models:
                self.cmb_oai_models.blockSignals(True)
                self.cmb_oai_models.clear()
                self.cmb_oai_models.addItem("— 点击快速选用获取到的模型 —")
                for m in models[:60]:
                    self.cmb_oai_models.addItem(m)
                self.cmb_oai_models.setVisible(True)
                self.cmb_oai_models.blockSignals(False)
        else:
            self.btn_test_nano.setEnabled(True)
            self.lbl_nano_status.setText(msg)
            self.lbl_nano_status.setStyleSheet("color: #3fb950;" if ok else "color: #f85149;")
            if models:
                self.cmb_nano_models.blockSignals(True)
                self.cmb_nano_models.clear()
                self.cmb_nano_models.addItem("— 点击快速选用获取到的模型 —")
                for m in models[:60]:
                    self.cmb_nano_models.addItem(m)
                self.cmb_nano_models.setVisible(True)
                self.cmb_nano_models.blockSignals(False)

    def _on_pick_oai_model(self, text: str) -> None:
        if text and not text.startswith("—"):
            self.ed_oai_model.setText(text)
            self._auto_save_silent()

    def _on_pick_nano_model(self, text: str) -> None:
        if text and not text.startswith("—"):
            self.ed_nano_model.setText(text)
            self._auto_save_silent()
