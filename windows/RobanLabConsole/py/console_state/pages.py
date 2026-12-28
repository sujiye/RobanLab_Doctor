from PySide6.QtCore import Slot
from PySide6.QtGui import QGuiApplication


class PagesMixin:
    @Slot(str)
    def navigate(self, page):
        self.s["route"] = page
        self.s["sheet"] = None
        self.notify()
        self.bg(self._load_route_data_sync)

    @Slot(str)
    def go_calibration(self, tab):
        self.s["calTab"] = tab or "calibrate"
        self.navigate("calibration")

    def _load_route_data_sync(self):
        route = self.s.get("route")
        if route == "kb":
            if self.s.get("kb") is None:
                self._load_kb_sync(False)
        elif route == "reports":
            items = self.s.get("reports") or []
            if not items:
                items = self._load_reports_sync()
            if self.s.get("reportID") is None and items:
                self._load_report_sync(items[0]["id"])
        elif route == "calibration":
            if self.s.get("calibrationData") is None:
                self._load_calibration_sync(False)

    @Slot()
    def load_route_data(self):
        self.bg(self._load_route_data_sync)

    def _load_kb_sync(self, force=False):
        if self.s.get("kb") is not None and not force:
            return
        try:
            payload = self.api.get("/api/kb")
            self.ui(lambda p=payload: (self.s.__setitem__("kb", p), self.notify()))
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("知识库加载失败", err, "fail"))

    @Slot()
    @Slot(bool)
    def load_kb(self, force=False):
        self.bg(lambda f=force: self._load_kb_sync(f))

    def _load_reports_sync(self):
        try:
            payload = self.api.get("/api/reports")
            items = payload.get("reports") or []
            self.ui(lambda p=items: (self.s.__setitem__("reports", p), self.notify()))
            return items
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("报告加载失败", err, "fail"))
            return []

    @Slot()
    @Slot(bool)
    def load_reports(self, force=False):
        self.bg(self._load_reports_sync)

    def _load_report_sync(self, rid):
        self.ui(lambda: (self.s.__setitem__("reportID", rid), self.s.__setitem__("reportContent", None), self.notify()))
        try:
            payload = self.api.get("/api/report", {"id": rid})
            def apply():
                if self.s.get("reportID") == rid:
                    self.s["reportContent"] = payload
                    self.notify()
            self.ui(apply)
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("报告读取失败", err, "fail"))

    @Slot(str)
    def load_report(self, rid):
        self.bg(lambda r=rid: self._load_report_sync(r))

    def _load_calibration_sync(self, force=False):
        if self.s.get("calibrationData") is not None and not force:
            return
        try:
            payload = self.api.get("/api/calibration")
            self.ui(lambda p=payload: (self.s.__setitem__("calibrationData", p), self.notify()))
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("标定产物加载失败", err, "fail"))

    @Slot()
    @Slot(bool)
    def load_calibration(self, force=False):
        self.bg(lambda f=force: self._load_calibration_sync(f))

    @Slot(str)
    def open_artifact(self, path):
        self.s["artifactPath"] = path or ""
        self.s["artifactText"] = ""
        self.s["artifactError"] = None
        self.s["sheet"] = "artifact"
        self.notify()

        def work():
            try:
                payload = self.api.get("/api/artifact", {"path": path})
                def apply():
                    self.s["artifactPath"] = payload.get("path") or path
                    self.s["artifactText"] = payload.get("text") or ""
                    self.s["artifactError"] = None
                    self.notify()
                self.ui(apply)
            except Exception as e:
                self.ui(lambda err=str(e): (self.s.__setitem__("artifactError", err), self.notify()))
        self.bg(work)

    @Slot('QVariant')
    def open_case(self, item):
        self.s["selectedCase"] = item
        self.s["sheet"] = "caseDetail"
        self.notify()

    @Slot()
    def refresh_kb_payload(self):
        self.load_kb(True)

    @Slot(str, result=str)
    def image_url(self, path):
        try:
            return self.api.image_url(str(path or ""))
        except Exception:
            return ""

    @Slot(str)
    def copy_to_pasteboard(self, text):
        try:
            cb = QGuiApplication.clipboard()
            if cb:
                cb.setText(str(text or ""))
            self.toast("已复制", "", "ok")
        except Exception:
            self.toast("复制失败", "", "fail")
