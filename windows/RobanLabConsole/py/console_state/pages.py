from PySide6.QtCore import Slot
from PySide6.QtGui import QGuiApplication



def _slim_heatmap(heat):
    if not isinstance(heat, dict):
        return None
    axes = heat.get("axes") if isinstance(heat.get("axes"), dict) else {}
    return {
        "generatedAt": heat.get("generatedAt"),
        "axes": {"rows": axes.get("rows") or [], "cols": axes.get("cols") or []},
        "matrix": heat.get("matrix") or [],
        "layerSummary": heat.get("layerSummary") or [],
        "topItems": (heat.get("topItems") or [])[:20],
        "recentCitations": (heat.get("recentCitations") or [])[:40],
        "totals": heat.get("totals") or {},
    }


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
        elif route == "motion":
            if self.s.get("motion", {}).get("registry") is None:
                self._load_motion_sync(False)

    @Slot()
    def load_route_data(self):
        self.bg(self._load_route_data_sync)

    def _load_kb_sync(self, force=False):
        need_kb = self.s.get("kb") is None or force
        need_heat = self.s.get("kbHeatmap") is None or force
        if not need_kb and not need_heat:
            return
        try:
            payload = self.api.get("/api/kb") if need_kb else self.s.get("kb")
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("知识库加载失败", err, "fail"))
            payload = None
        heat = None
        if need_heat:
            try:
                query = {"limit": 80}
                days = self.s.get("kbHeatmapDays")
                if days:
                    query["days"] = days
                heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", query, timeout=30))
            except Exception:
                heat = None

        def apply():
            if payload is not None:
                self.s["kb"] = payload
            if heat is not None:
                self.s["kbHeatmap"] = heat
            self.s["kbHeatmapLoading"] = False
            self.notify()

        self.ui(apply)

    @Slot(str)
    def load_kb_heatmap(self, days=""):
        self.s["kbHeatmapDays"] = str(days or "")
        self.s["kbHeatmapLoading"] = True
        self.notify()

        def work():
            try:
                query = {"limit": 80}
                if self.s.get("kbHeatmapDays"):
                    query["days"] = self.s.get("kbHeatmapDays")
                heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", query, timeout=30))
                self.ui(lambda h=heat: (self.s.__setitem__("kbHeatmap", h),
                                        self.s.__setitem__("kbHeatmapLoading", False),
                                        self.notify()))
            except Exception as e:
                err = e.message if hasattr(e, "message") else str(e)
                def fail(msg=err):
                    self.s["kbHeatmapLoading"] = False
                    self.notify()
                    self.toast("热力图加载失败", msg, "fail")
                self.ui(fail)

        self.bg(work)

    @Slot()
    def kb_search(self):
        q = str(self.s.get("kbSearchQuery") or "").strip()
        if not q:
            self.s["kbSearchResult"] = None
            self.notify()
            return
        self.s["kbSearchLoading"] = True
        self.notify()

        def work():
            try:
                res = self.api.get("/api/knowledge/search", {"q": q, "limit": 8}, timeout=30)
                heat = None
                try:
                    heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", {"limit": 80}, timeout=30))
                except Exception:
                    heat = None

                def apply():
                    if str(self.s.get("kbSearchQuery") or "").strip() != q:
                        self.s["kbSearchLoading"] = False
                        self.notify()
                        return
                    self.s["kbSearchResult"] = res
                    self.s["kbSearchLoading"] = False
                    if heat is not None:
                        self.s["kbHeatmap"] = heat
                    self.notify()

                self.ui(apply)
            except Exception as e:
                err = e.message if hasattr(e, "message") else str(e)
                def fail(msg=err):
                    self.s["kbSearchLoading"] = False
                    self.notify()
                    self.toast("知识检索失败", msg, "fail")
                self.ui(fail)

        self.bg(work)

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
