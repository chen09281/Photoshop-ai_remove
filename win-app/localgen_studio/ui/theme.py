"""现代化深色 Fluent / Studio 风格 QSS 主题（与 Mac 版视觉风格保持一致）"""

DARK_STYLESHEET = """
QMainWindow, QWidget {
    background-color: #16181d;
    color: #e6e8ee;
    font-family: "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
    font-size: 13px;
}

#Sidebar {
    background-color: #1c1f26;
    border-right: 1px solid #2a2e38;
}

#AppTitle {
    font-size: 16px;
    font-weight: 700;
    color: #ffffff;
}

#AppSubtitle {
    font-size: 11px;
    color: #8b93a7;
}

QListWidget#NavList {
    background-color: transparent;
    border: none;
    outline: none;
    padding: 4px 0px;
}

QListWidget#NavList::item {
    padding: 10px 14px;
    margin: 2px 8px;
    border-radius: 8px;
    color: #b7bfcf;
}

QListWidget#NavList::item:hover {
    background-color: #252934;
    color: #ffffff;
}

QListWidget#NavList::item:selected {
    background-color: #1473e6;
    color: #ffffff;
    font-weight: 600;
}

QFrame.Card {
    background-color: #1e222b;
    border: 1px solid #2c313d;
    border-radius: 12px;
}

QFrame#HardwareCard {
    background-color: #151820;
    border: 1px solid #2b303c;
    border-radius: 10px;
}

QLabel.SectionTitle {
    font-size: 16px;
    font-weight: 700;
    color: #f4f6fa;
}

QLabel.CardTitle {
    font-size: 14px;
    font-weight: 600;
    color: #f0f3f8;
}

QLabel.Muted {
    color: #8b93a7;
    font-size: 12px;
}

QLabel.BadgeGreen {
    background-color: rgba(46, 160, 67, 0.18);
    color: #4ade80;
    border: 1px solid rgba(46, 160, 67, 0.45);
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
}

QLabel.BadgeBlue {
    background-color: rgba(20, 115, 230, 0.2);
    color: #79b8ff;
    border: 1px solid rgba(20, 115, 230, 0.45);
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
}

QLabel.BadgeAmber {
    background-color: rgba(217, 119, 6, 0.2);
    color: #fbbf24;
    border: 1px solid rgba(217, 119, 6, 0.45);
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
}

QPushButton {
    background-color: #282d38;
    color: #e8ecf4;
    border: 1px solid #394050;
    border-radius: 8px;
    padding: 7px 14px;
    font-weight: 500;
}

QPushButton:hover {
    background-color: #323846;
    border-color: #4b5568;
}

QPushButton:disabled {
    background-color: #20242d;
    color: #636b7e;
    border-color: #2a2f3a;
}

QPushButton.Primary {
    background-color: #1473e6;
    color: #ffffff;
    border: 1px solid #1f82f8;
    font-weight: 600;
}

QPushButton.Primary:hover {
    background-color: #1c80f5;
}

QPushButton.Danger {
    background-color: rgba(220, 38, 38, 0.18);
    color: #f87171;
    border: 1px solid rgba(220, 38, 38, 0.45);
}

QPushButton.Danger:hover {
    background-color: rgba(220, 38, 38, 0.30);
}

QLineEdit, QTextEdit, QSpinBox, QComboBox {
    background-color: #13161c;
    color: #eef1f7;
    border: 1px solid #303645;
    border-radius: 7px;
    padding: 6px 10px;
}

QLineEdit:focus, QTextEdit:focus, QSpinBox:focus, QComboBox:focus {
    border-color: #1473e6;
}

QProgressBar {
    background-color: #262b36;
    border: none;
    border-radius: 4px;
    height: 7px;
    text-align: center;
}

QProgressBar::chunk {
    background-color: #1473e6;
    border-radius: 4px;
}

QTableWidget {
    background-color: #181b22;
    border: 1px solid #2b303c;
    border-radius: 8px;
    gridline-color: #262b36;
}

QHeaderView::section {
    background-color: #21252f;
    color: #a9b2c6;
    border: none;
    padding: 6px 8px;
    font-weight: 600;
}

QScrollArea {
    border: none;
    background-color: transparent;
}
"""
