"""Cloudflare Quick Tunnel 管理器（一键将本机 8788 暴露为公网 HTTPS 地址）"""

import re
import shutil
import subprocess
import threading
from typing import Callable, Optional


TUNNEL_URL_PATTERN = re.compile(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com")


class TunnelManager:
    def __init__(self, on_url: Optional[Callable[[str], None]] = None):
        self._proc: Optional[subprocess.Popen] = None
        self._url: Optional[str] = None
        self._on_url = on_url

    @property
    def is_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    @property
    def public_url(self) -> Optional[str]:
        return self._url

    def start(self, port: int) -> None:
        if self.is_running:
            return
        binary = shutil.which("cloudflared") or shutil.which("cloudflared.exe")
        if not binary:
            raise FileNotFoundError(
                "未检测到 cloudflared。请在 Windows 终端执行 `winget install Cloudflare.cloudflared` 后重试。"
            )

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self._url = None
        self._proc = subprocess.Popen(
            [binary, "tunnel", "--url", f"http://127.0.0.1:{port}", "--no-autoupdate"],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=creationflags,
        )

        def _watch():
            if not self._proc or not self._proc.stdout:
                return
            for line in self._proc.stdout:
                m = TUNNEL_URL_PATTERN.search(line)
                if m and not self._url:
                    self._url = m.group(0)
                    if self._on_url:
                        self._on_url(self._url)

        threading.Thread(target=_watch, daemon=True, name="CloudflaredWatcher").start()

    def stop(self) -> None:
        if self._proc and self._proc.poll() is None:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=3)
            except Exception:
                self._proc.kill()
        self._proc = None
        self._url = None
