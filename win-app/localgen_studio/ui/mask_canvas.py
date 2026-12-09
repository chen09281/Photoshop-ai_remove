"""本地修图测试台交互式蒙版画布（支持载入图片、鼠标涂抹选区、清除蒙版）"""

import io
from typing import Optional

from PIL import Image
from PySide6.QtCore import QBuffer, QIODevice, QPoint, Qt
from PySide6.QtGui import QColor, QImage, QPainter, QPen, QPixmap
from PySide6.QtWidgets import QLabel


class MaskPaintCanvas(QLabel):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.setMinimumSize(360, 280)
        self.setStyleSheet(
            "background-color: #12151b; border: 1px dashed #394050; border-radius: 10px; color: #7e879c;"
        )
        self.setText("点击「选择图片」载入测试图，再用鼠标涂抹需要消除/重绘的区域")

        self._orig_image: Optional[QImage] = None
        self._mask_image: Optional[QImage] = None
        self._brush_size: int = 36
        self._drawing: bool = False
        self._last_pt: Optional[QPoint] = None
        self._display_rect = None

    def set_brush_size(self, size: int) -> None:
        self._brush_size = max(6, min(140, int(size)))

    def load_image_path(self, path: str) -> bool:
        img = QImage(path)
        if img.isNull():
            return False
        self._orig_image = img.convertToFormat(QImage.Format.Format_RGBA8888)
        self._mask_image = QImage(self._orig_image.size(), QImage.Format.Format_RGBA8888)
        self._mask_image.fill(Qt.GlobalColor.transparent)
        self._refresh_pixmap()
        return True

    def clear_mask(self) -> None:
        if self._mask_image is not None:
            self._mask_image.fill(Qt.GlobalColor.transparent)
            self._refresh_pixmap()

    def has_image(self) -> bool:
        return self._orig_image is not None

    def export_image_and_mask_png(self) -> tuple[bytes, Optional[bytes]]:
        if self._orig_image is None:
            raise ValueError("请先载入一张测试图片")

        img_buf = QBuffer()
        img_buf.open(QIODevice.OpenModeFlag.WriteOnly)
        self._orig_image.save(img_buf, "PNG")
        img_bytes = bytes(img_buf.data())

        if self._mask_image is None:
            return img_bytes, None

        # 将涂抹区域转为 OpenAI 标准透明蒙版（alpha=0 表示需要重绘，alpha=255 表示保留）
        m_buf = QBuffer()
        m_buf.open(QIODevice.OpenModeFlag.WriteOnly)
        self._mask_image.save(m_buf, "PNG")
        painted = Image.open(io.BytesIO(bytes(m_buf.data()))).convert("RGBA")
        alpha = painted.getchannel("A")
        if alpha.getbbox() is None:
            return img_bytes, None

        inv_alpha = alpha.point(lambda a: 0 if a > 16 else 255)
        openai_mask = Image.new("RGBA", painted.size, (0, 0, 0, 255))
        openai_mask.putalpha(inv_alpha)
        out = io.BytesIO()
        openai_mask.save(out, format="PNG")
        return img_bytes, out.getvalue()

    def _widget_to_image_pos(self, pos: QPoint) -> Optional[QPoint]:
        if self._orig_image is None:
            return None
        pm = self.pixmap()
        if pm is None or pm.isNull():
            return None
        off_x = (self.width() - pm.width()) // 2
        off_y = (self.height() - pm.height()) // 2
        rx = pos.x() - off_x
        ry = pos.y() - off_y
        if rx < 0 or ry < 0 or rx >= pm.width() or ry >= pm.height():
            return None
        ix = int(rx * self._orig_image.width() / pm.width())
        iy = int(ry * self._orig_image.height() / pm.height())
        return QPoint(ix, iy)

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton and self._orig_image is not None:
            pt = self._widget_to_image_pos(event.position().toPoint())
            if pt is not None:
                self._drawing = True
                self._last_pt = pt
                self._paint_stroke(pt, pt)

    def mouseMoveEvent(self, event):
        if self._drawing and self._orig_image is not None:
            pt = self._widget_to_image_pos(event.position().toPoint())
            if pt is not None:
                self._paint_stroke(self._last_pt or pt, pt)
                self._last_pt = pt

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self._drawing = False
            self._last_pt = None

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self._refresh_pixmap()

    def _paint_stroke(self, p1: QPoint, p2: QPoint) -> None:
        if self._mask_image is None or self._orig_image is None:
            return
        pm = self.pixmap()
        scale = (self._orig_image.width() / pm.width()) if (pm and pm.width() > 0) else 1.0
        painter = QPainter(self._mask_image)
        pen = QPen(
            QColor(236, 72, 153, 180),
            max(4, int(self._brush_size * scale)),
            Qt.PenStyle.SolidLine,
            Qt.PenCapStyle.RoundCap,
            Qt.PenJoinStyle.RoundJoin,
        )
        painter.setPen(pen)
        painter.drawLine(p1, p2)
        painter.end()
        self._refresh_pixmap()

    def _refresh_pixmap(self) -> None:
        if self._orig_image is None:
            return
        composed = self._orig_image.copy()
        if self._mask_image is not None:
            painter = QPainter(composed)
            painter.drawImage(0, 0, self._mask_image)
            painter.end()
        pm = QPixmap.fromImage(composed).scaled(
            self.size(),
            Qt.AspectRatioMode.KeepAspectRatio,
            Qt.TransformationMode.SmoothTransformation,
        )
        self.setPixmap(pm)
