"""Render each page with the actual Qt slots and QML, without starting any services."""
import hashlib
import os
import sys
from pathlib import Path
from unittest.mock import patch

os.environ.update(QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software", QML_DISABLE_DISK_CACHE="1")
from PySide6.QtCore import QUrl
from PySide6.QtGui import QFontDatabase, QFont
from PySide6.QtQuickControls2 import QQuickStyle
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "py"))
from formatting import Fmt
from state import AppState
from theme import Palette


class Offline:
    base_url = "offline"

    def __init__(self, *args, **kwargs):
        pass


class OfflineState(AppState):
    def _load_settings(self):
        return {}

    def bg(self, fn):
        # Never dispatch a loader or create a worker thread.
        pass


def main():
    QQuickStyle.setStyle("Basic")
    app = QApplication([])
    app.setStyle("Fusion")
    font = Path(os.environ.get("WINDIR", "")) / "Fonts/msyh.ttc"
    if font.is_file():
        key = QFontDatabase.addApplicationFont(str(font))
        if key >= 0:
            app.setFont(QFont(QFontDatabase.applicationFontFamilies(key)[0], 10))
    palette, fmt = Palette(), Fmt()
    with patch("state.APIClient", Offline), patch("state.ServerLauncher", Offline):
        state = OfflineState(palette)
    view = QQuickWidget()
    view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    view.resize(1360, 900)
    warnings = []
    view.engine().setOutputWarningsToStandardError(False)
    view.engine().warnings.connect(lambda errors: warnings.extend(e.description() for e in errors))
    for name, obj in {"app": state, "pal": palette, "fmt": fmt}.items():
        view.rootContext().setContextProperty(name, obj)
    view.setSource(QUrl.fromLocalFile(str(ROOT / "qml/Main.qml")))
    view.show()
    assert view.rootObject(), warnings
    frames = set()
    for theme in ("light", "dark"):
        palette.set_theme(theme)
        state.settings["theme"] = theme
        for route in ("chat", "kb", "reports", "calibration", "motion", "diagnosis", "safety"):
            state.navigate(route)
            QTest.qWait(250)
            image = view.grabFramebuffer()
            assert not image.isNull(), (theme, route)
            frames.add(hashlib.sha256(image.constBits()).hexdigest())
    assert len(frames) == 14, "Expected seven distinct pages in each theme"
    errors = [w for w in warnings if any(k in w for k in ("ReferenceError", "TypeError", "is not a type", "Binding loop", "Detected anchors"))]
    assert not errors, errors
    if os.environ.get("SHELL_OFFLINE_WARNINGS"):
        for w in warnings:
            print("WARN:", w)
    print(f"PASS: {len(frames)} distinct frames, {len(warnings)} Qt warnings")
    view.close()
    view.deleteLater()
    app.processEvents()


if __name__ == "__main__":
    main()
