# -*- coding: utf-8 -*-
"""RobanLab Console（Windows 原生版）入口：QMainWindow + QQuickWidget + QML 界面。"""
import json
import os
import sys
import time
from pathlib import Path

from PySide6.QtCore import QUrl, QTimer, Qt
from PySide6.QtGui import QAction, QFont, QIcon, QKeySequence, QGuiApplication, QWheelEvent
from PySide6.QtWidgets import QApplication, QMainWindow, QMessageBox
from PySide6.QtQuickControls2 import QQuickStyle
from PySide6.QtQuickWidgets import QQuickWidget

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
sys.path.insert(0, str(HERE))


def _res_root():
    mp = getattr(sys, "_MEIPASS", None)
    if mp and (Path(mp) / "qml" / "Main.qml").is_file():
        return Path(mp)
    return PROJECT


RES = _res_root()

from theme import Palette
from formatting import Fmt
from state import AppState
from server_launcher import appdata_dir, settings_file


class ConsoleQuickWidget(QQuickWidget):
    """QQuickWidget 在 Windows 上不会把滚轮事件转发给内部 QQuickWindow，这里补上。"""

    def wheelEvent(self, event):
        win = self.quickWindow()
        if win is None:
            super().wheelEvent(event)
            return
        try:
            forwarded = QWheelEvent(event)
        except Exception:
            forwarded = QWheelEvent(
                event.position(), event.globalPosition(),
                event.pixelDelta(), event.angleDelta(),
                event.buttons(), event.modifiers(),
                event.phase(), event.inverted(),
            )
        QApplication.sendEvent(win, forwarded)
        event.accept()


class MainWindow(QMainWindow):
    def __init__(self, quick, app_state):
        super().__init__()
        self.quick = quick
        self.app = app_state
        self.setWindowTitle("RobanLab Console")
        self.setMinimumSize(1100, 700)
        icon_path = RES / "assets" / "icon.ico"
        if icon_path.is_file():
            self.setWindowIcon(QIcon(str(icon_path)))
        state_file = appdata_dir() / "window.json"
        self._state_file = state_file
        try:
            saved = json.loads(state_file.read_text(encoding="utf-8"))
            w = max(1100, int(saved.get("width", 1280)))
            h = max(700, int(saved.get("height", 820)))
            self.resize(w, h)
            if isinstance(saved.get("x"), int) and isinstance(saved.get("y"), int):
                self.move(saved["x"], saved["y"])
        except Exception:
            self.resize(1280, 820)
        self.setCentralWidget(quick)
        self._build_menu()

    def _build_menu(self):
        bar = self.menuBar()
        m_file = bar.addMenu("文件")
        act_new = QAction("新建诊断会话", self)
        act_new.setShortcut(QKeySequence("Ctrl+N"))
        act_new.triggered.connect(lambda: self.app.create_session())
        m_file.addAction(act_new)
        m_file.addSeparator()
        act_quit = QAction("退出", self)
        act_quit.setShortcut(QKeySequence("Ctrl+Q"))
        act_quit.triggered.connect(self.close)
        m_file.addAction(act_quit)

        m_ops = bar.addMenu("操作")
        act_focus = QAction("聚焦输入框", self)
        act_focus.setShortcut(QKeySequence("Ctrl+K"))
        act_focus.triggered.connect(lambda: self.app.focus_composer())
        m_ops.addAction(act_focus)
        act_refresh = QAction("刷新状态", self)
        act_refresh.setShortcut(QKeySequence("Ctrl+R"))
        act_refresh.triggered.connect(lambda: self.app.refresh_all())
        m_ops.addAction(act_refresh)

        m_help = bar.addMenu("帮助")
        act_safety = QAction("操作安全须知", self)
        act_safety.triggered.connect(lambda: self.app.navigate("safety"))
        m_help.addAction(act_safety)
        act_about = QAction("关于 RobanLab Console", self)
        act_about.triggered.connect(self._about)
        m_help.addAction(act_about)

    def _about(self):
        QMessageBox.about(
            self, "RobanLab Console",
            "RobanLab Console · Roban 机器人桌面诊断控制台\n\n"
            "提供只读体检、22 关节运动测试、分层领域知识检索、学生代码静态检查与受控修改、多机台账对比等功能。\n"
            "所有高风险与运动操作均由服务端安全门禁与逐次人工确认保护。\n\n"
            "关闭客户端仅结束本地界面，如需停止机器人运动请直接使用现场急停或断电。",
        )

    def closeEvent(self, event):
        motion_exec = bool((self.app.s.get("motion") or {}).get("executing"))
        if self.app.s.get("hasRunningRun") or self.app.s.get("fleetBusy") or motion_exec:
            box = QMessageBox(self)
            box.setIcon(QMessageBox.Warning)
            box.setWindowTitle("仍有机器人任务在运行")
            box.setText("当前有运动或检测任务正在运行，确定退出客户端？" if motion_exec else "当前有任务在本地运行，确定退出客户端？")
            box.setInformativeText(
                "退出客户端将尝试中止本地任务并结束控制台进程。\n"
                "如需立即停止机器人动作，请直接使用现场硬件急停或断电。"
            )
            btn_cancel = box.addButton("取消", QMessageBox.RejectRole)
            btn_quit = box.addButton("仍然退出", QMessageBox.AcceptRole)
            box.setDefaultButton(btn_cancel)
            box.exec()
            if box.clickedButton() != btn_quit:
                event.ignore()
                return
            if motion_exec:
                self.app.motion_cancel()
            self.app.cancel_active_run()
            time.sleep(0.35)
        try:
            g = self.geometry()
            self._state_file.parent.mkdir(parents=True, exist_ok=True)
            self._state_file.write_text(
                json.dumps({"x": g.x(), "y": g.y(), "width": g.width(), "height": g.height()}),
                encoding="utf-8",
            )
        except Exception:
            pass
        self.app.stop_server()
        event.accept()


def main():
    QApplication.setHighDpiScaleFactorRoundingPolicy(Qt.HighDpiScaleFactorRoundingPolicy.PassThrough)
    QQuickStyle.setStyle("Basic")
    app = QApplication(sys.argv)
    app.setApplicationName("RobanLab Console")
    app.setOrganizationName("RobanLab")
    app.setStyle("Fusion")
    QFont.insertSubstitution("MS Sans Serif", "Microsoft YaHei UI")
    QFont.insertSubstitution("MS Shell Dlg", "Microsoft YaHei UI")
    QFont.insertSubstitution("MS Shell Dlg 2", "Microsoft YaHei UI")
    app.setFont(QFont("Microsoft YaHei UI", 10))

    palette = Palette("light")
    app_state = AppState(palette)
    fmt = Fmt()

    quick = ConsoleQuickWidget()
    quick.setResizeMode(QQuickWidget.SizeRootObjectToView)
    quick.setClearColor(Qt.transparent)
    ctx = quick.rootContext()
    ctx.setContextProperty("app", app_state)
    ctx.setContextProperty("pal", palette)
    ctx.setContextProperty("fmt", fmt)

    def on_status():
        if quick.status() == QQuickWidget.Error:
            for err in quick.errors():
                print("[qml]", err.toString(), file=sys.stderr)
    quick.statusChanged.connect(on_status)

    main_qml = RES / "qml" / "Main.qml"
    quick.setSource(QUrl.fromLocalFile(str(main_qml)))
    if quick.status() == QQuickWidget.Error:
        for err in quick.errors():
            print("[qml]", err.toString(), file=sys.stderr)
        return 1

    win = MainWindow(quick, app_state)
    win.show()
    args = sys.argv[1:]
    screenshot = None
    delay = 2200
    if "--screenshot" in args:
        i = args.index("--screenshot")
        if i + 1 < len(args):
            screenshot = args[i + 1]
    if "--screenshot-delay" in args:
        i = args.index("--screenshot-delay")
        if i + 1 < len(args):
            try:
                delay = int(args[i + 1])
            except Exception:
                pass
    no_boot = "--no-boot" in args
    if "--theme" in args:
        i = args.index("--theme")
        if i + 1 < len(args) and args[i + 1] in ("light", "dark"):
            palette.set_theme(args[i + 1])
    route = None
    if "--route" in args:
        i = args.index("--route")
        if i + 1 < len(args):
            route = args[i + 1]
    sheet = None
    if "--sheet" in args:
        i = args.index("--sheet")
        if i + 1 < len(args):
            sheet = args[i + 1]
    demo = "--demo" in args

    def after_boot():
        if route:
            app_state.navigate(route)
        if sheet:
            app_state.open_sheet(sheet)
        if demo:
            app_state.start_action_run("demo", None, None, None, "camera")

    if not no_boot:
        QTimer.singleShot(80, app_state.boot)
        if route or sheet or demo:
            polls = {"n": 0}

            def poll_ready():
                polls["n"] += 1
                if app_state.s.get("connectedToServer") or polls["n"] > 90:
                    after_boot()
                else:
                    QTimer.singleShot(250, poll_ready)

            QTimer.singleShot(1200, poll_ready)
    if screenshot:
        def capture():
            try:
                pix = quick.grab()
                pix.save(screenshot)
                print("screenshot:", screenshot, pix.width(), pix.height(), flush=True)
                if "--debug-sizes" in args:
                    from PySide6.QtCore import QObject
                    root = quick.rootObject()
                    for name in ("chatRoot", "composerRoot", "composerOuter", "composerCard"):
                        obj = root.findChild(QObject, name)
                        if obj:
                            print("SIZE", name, "x", obj.property("x"), "y", obj.property("y"), "w", obj.property("width"), "h", obj.property("height"), "ih", obj.property("implicitHeight"), flush=True)
                        else:
                            print("SIZE", name, "not found", flush=True)
                    if "--dump-tree" in args:
                        from PySide6.QtCore import QObject as _Q
                        cr = root.findChild(_Q, "chatRoot")
                        def dump(o, depth=0):
                            if depth > 5:
                                return
                            try:
                                cls = o.metaObject().className()
                                print("  " * depth + cls, "x", round(o.property("x") or 0, 1), "y", round(o.property("y") or 0, 1),
                                      "w", round(o.property("width") or 0, 1), "h", round(o.property("height") or 0, 1),
                                      "ih", round(o.property("implicitHeight") or 0, 1), "vis", o.property("visible"),
                                      "obj", o.objectName(), flush=True)
                            except Exception as e:
                                print("  " * depth + "ERR", e, flush=True)
                            try:
                                kids = o.childItems()
                            except Exception:
                                kids = []
                            for c in kids:
                                dump(c, depth + 1)
                        if cr:
                            dump(cr)
            except Exception as e:
                print("screenshot failed:", e, flush=True)
            try:
                app_state.stop_server()
            except Exception:
                pass
            QTimer.singleShot(120, app.quit)
        QTimer.singleShot(delay, capture)
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
