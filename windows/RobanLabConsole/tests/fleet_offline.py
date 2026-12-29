"""Exercise only the fleet slot and QML against an in-memory API, offscreen."""
import os
import sys
from pathlib import Path

os.environ["QT_QPA_PLATFORM"] = "offscreen"
os.environ["QT_QUICK_BACKEND"] = "software"
os.environ["QML_DISABLE_DISK_CACHE"] = "1"
from PySide6.QtCore import QObject, Signal, Slot, Property, QUrl
from PySide6.QtWidgets import QApplication
from PySide6.QtGui import QFontDatabase, QFont
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtTest import QTest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "py"))
from theme import Palette
from console_state.fleet import FleetMixin


class FakeAPI:
    def __init__(self):
        self.routes = []

    def get(self, path):
        assert path == "/api/fleet"
        return {"robots": [{"id": "R" + str(i), "host": "模拟设备"} for i in range(20)]}

    def post(self, path, body, timeout):
        self.routes.append(path)
        if path == "/api/fleet/compare":
            if len(body["robotIds"]) == 20:
                return {"robots": [{"id": x, "online": False} for x in body["robotIds"]],
                        "matrix": [], "reason": "离线", "candidate": None}
            assert body["robotIds"] == ["R0", "R1"]
            return {"robots": [{"id": x, "online": True} for x in body["robotIds"]],
                    "matrix": [
                        {"id": "camera_chin", "verdict": "isolated", "values": ["fail", "ok"]},
                        {"id": "chin_camera_node", "verdict": "isolated", "values": ["warn", "ok"]},
                        {"id": "expected_nodes", "verdict": "isolated", "values": ["fail", "ok"]},
                        {"id": "servo_scan", "verdict": "unknown", "values": ["unknown", "unknown"]},
                        {"id": "time_sync", "verdict": "common", "values": ["warn", "warn"]},
                        {"id": "battery_voltage", "verdict": "ok", "values": ["ok", "ok"]}],
                    "candidate": {"robotId": "R0", "action": "restart-chin-camera"}, "planId": "test"}
        assert path == "/api/fleet/compare/repair"
        assert body == dict(robotId="R0", action="restart-chin-camera", planId="test", confirm=True, password="")
        return dict(robotId="R0", verified=True, recorded=True, targets=[dict(id="camera_chin", status="ok")])


class MockApp(QObject, FleetMixin):
    stateChanged = Signal()
    s = {}
    api = FakeAPI()

    def __init__(self):
        super().__init__()
        import warnings
        from PySide6.QtQml import QQmlPropertyMap
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            self._store = QQmlPropertyMap(self)
        self._store.insert("data", self.s)

    @Property("QVariant", notify=stateChanged)
    def state(self):
        return self.s

    @Property(QObject, constant=True)
    def stateStore(self):
        return self._store

    def notify(self):
        self._store.insert("data", self.s)
        self.stateChanged.emit()

    @Slot()
    def load_route_data(self):
        pass

    @Slot(bool)
    def load_reports(self, force):
        self.refreshed = force

    def ui(self, fn):
        fn()

    bg = ui


def children(item):
    yield item
    for child in item.childItems():
        yield from children(child)


def get(name):
    return next(c for c in children(win.contentItem()) if c.objectName() == name)


def click(name):
    item = get(name)
    assert item.isVisible() and item.isEnabled(), name
    from PySide6.QtCore import Qt, QPointF
    center = item.mapToScene(QPointF(item.width() / 2, item.height() / 2)).toPoint()
    QTest.mouseClick(widget, Qt.LeftButton, Qt.NoModifier, center)
    QTest.qWait(55)


app = QApplication([])
font_path = Path(os.environ.get("WINDIR", "")) / "Fonts/msyh.ttc"
if font_path.is_file():
    font_id = QFontDatabase.addApplicationFont(str(font_path))
    if font_id >= 0:
        app.setFont(QFont(QFontDatabase.applicationFontFamilies(font_id)[0], 10))
widget = QQuickWidget()
widget.setResizeMode(QQuickWidget.SizeRootObjectToView)
widget.resize(1100, 700)
engine = widget.engine()
mock = MockApp()
pal = Palette()
engine.rootContext().setContextProperty("app", mock)
engine.rootContext().setContextProperty("pal", pal)
warnings = []
engine.warnings.connect(lambda errors: warnings.extend(e.toString() for e in errors))
widget.setSource(QUrl.fromLocalFile(str(ROOT / "qml/pages/ReportsPage.qml")))
widget.show()
assert widget.rootObject(), warnings
win = widget.quickWindow()
popup = widget.rootObject().findChild(QObject, "fleetCompare")
popup.open()
QTest.qWait(150)
assert not get("preview").isEnabled()
click("pick-R0")
assert not get("preview").isEnabled()
click("pick-R1")
click("preview")
assert mock.api.routes == ["/api/fleet/compare"], mock.s
if os.environ.get("FLEET_PREVIEW_PNG"):
    assert widget.grabFramebuffer().save(os.environ["FLEET_PREVIEW_PNG"])
assert not get("apply").isEnabled()
click("approval")
assert get("apply").isEnabled()
click("pick-R1")
assert not get("apply").isEnabled()
click("pick-R1")
click("preview")
click("approval")
click("apply")
assert "复检通过" in mock.s["fleetMessage"], mock.s
assert mock.api.routes.count("/api/fleet/compare/repair") == 1
click("selectAll")
click("preview")
assert mock.s["fleetMessage"] == "离线", mock.s
assert not get("apply").isEnabled()
click("selectAll")
assert not get("preview").isEnabled()
popup.close()
QTest.qWait(80)
assert mock.refreshed
assert not any("FleetCompare.qml" in w for w in warnings), warnings
print("PASS: reports page, selection, preview, invalidation, consent, mock verification")
widget.close()
widget.deleteLater()
app.processEvents()
