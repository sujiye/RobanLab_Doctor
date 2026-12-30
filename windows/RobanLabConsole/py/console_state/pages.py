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
        target = page
        if target == "inspect":
            target = self.s.get("lastInspectRoute") or "motion"
        if target in ("motion", "diagnosis", "calibration"):
            self.s["lastInspectRoute"] = target
        if self.s.get("route") == "kb" and target != "kb":
            self._kb_source_gen = getattr(self, "_kb_source_gen", 0) + 1
            self.s["kbSourceDetail"] = None
            self.s["kbSourceLoading"] = False
        self.s["route"] = target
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
        elif route == "fleet":
            self._fleet_load_sync()

    @Slot()
    def load_route_data(self):
        self.bg(self._load_route_data_sync)

    def _load_kb_sync(self, force=False):
        need_kb = self.s.get("kb") is None or force
        need_heat = self.s.get("kbHeatmap") is None or force
        need_cat = self.s.get("kbCatalog") is None or force
        if not need_kb and not need_heat and not need_cat:
            return
        def mark_loading():
            if need_kb:
                self.s["kbLoading"] = True
                self.s["kbError"] = ""
            if need_cat:
                self.s["kbCatalogLoading"] = True
                self.s["kbCatalogError"] = ""
            if need_heat:
                self.s["kbHeatmapLoading"] = True
                self.s["kbHeatmapError"] = ""
            self.notify()
        self.ui(mark_loading)

        payload = None
        kb_err = ""
        if need_kb:
            try:
                payload = self.api.get("/api/kb")
            except Exception as e:
                kb_err = e.message if hasattr(e, "message") else str(e)
                self.ui(lambda err=kb_err: self.toast("知识库加载失败", err, "fail"))

        heat = None
        heat_err = ""
        heat_gen = None
        if need_heat:
            self._kb_heatmap_gen = getattr(self, "_kb_heatmap_gen", 0) + 1
            heat_gen = self._kb_heatmap_gen
            try:
                query = {"limit": 80}
                days = self.s.get("kbHeatmapDays")
                if days:
                    query["days"] = days
                heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", query, timeout=30))
            except Exception as e:
                heat_err = e.message if hasattr(e, "message") else str(e)

        cat = None
        cat_err = ""
        if need_cat:
            try:
                cat = self.api.get("/api/knowledge/catalog", timeout=20)
            except Exception as e:
                cat_err = e.message if hasattr(e, "message") else str(e)

        def apply():
            if need_kb:
                self.s["kbLoading"] = False
                self.s["kbError"] = kb_err
                if payload is not None:
                    self.s["kb"] = payload
            if need_heat and heat_gen == getattr(self, "_kb_heatmap_gen", 0):
                self.s["kbHeatmapLoading"] = False
                self.s["kbHeatmapError"] = heat_err
                if heat is not None:
                    self.s["kbHeatmap"] = heat
            if need_cat:
                self.s["kbCatalogLoading"] = False
                self.s["kbCatalogError"] = cat_err
                if cat is not None:
                    self.s["kbCatalog"] = cat
            self.notify()

        self.ui(apply)

    @Slot(str)
    def load_kb_heatmap(self, days=""):
        self._kb_heatmap_gen = getattr(self, "_kb_heatmap_gen", 0) + 1
        gen = self._kb_heatmap_gen
        days_str = str(days or "")
        self.s["kbHeatmapDays"] = days_str
        self.s["kbHeatmapLoading"] = True
        self.s["kbHeatmapError"] = ""
        self.notify()

        def work():
            try:
                query = {"limit": 80}
                if days_str:
                    query["days"] = days_str
                heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", query, timeout=30))
                def ok_apply(h=heat):
                    if gen != getattr(self, "_kb_heatmap_gen", 0):
                        return
                    self.s["kbHeatmap"] = h
                    self.s["kbHeatmapLoading"] = False
                    self.s["kbHeatmapError"] = ""
                    self.notify()
                self.ui(ok_apply)
            except Exception as e:
                err = e.message if hasattr(e, "message") else str(e)
                def fail(msg=err):
                    if gen != getattr(self, "_kb_heatmap_gen", 0):
                        return
                    self.s["kbHeatmapLoading"] = False
                    self.s["kbHeatmapError"] = msg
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
        hm_gen = getattr(self, "_kb_heatmap_gen", 0)

        def work():
            try:
                res = self.api.get("/api/knowledge/search", {"q": q, "limit": 8}, timeout=30)
                heat = None
                try:
                    h_query = {"limit": 80}
                    days = self.s.get("kbHeatmapDays")
                    if days:
                        h_query["days"] = days
                    heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", h_query, timeout=30))
                except Exception:
                    heat = None

                def apply():
                    if str(self.s.get("kbSearchQuery") or "").strip() != q:
                        self.s["kbSearchLoading"] = False
                        self.notify()
                        return
                    self.s["kbSearchResult"] = res
                    self.s["kbSearchLoading"] = False
                    if heat is not None and hm_gen == getattr(self, "_kb_heatmap_gen", 0):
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

    def _catalog_primary_detail(self, layer, query_text, exact_id):
        cat = self.s.get("kbCatalog") or {}
        if not isinstance(cat, dict):
            return None
        tid = str(exact_id or "").strip().lower()
        qlow = str(query_text or "").strip().lower()
        if layer == "K1":
            for p in ((cat.get("K1") or {}).get("robotProfiles") or []):
                if not isinstance(p, dict):
                    continue
                pid = str(p.get("profileId") or "").lower()
                rm = str(p.get("robotModel") or "").lower()
                if (tid and pid == tid) or (qlow and (rm == qlow or pid == qlow)):
                    status_map = {
                        "verified_with_lab_unit": "实机已核对",
                        "needs_hardware_spot_check": "待实机复核",
                        "unverified_fallback": "通用兜底档案",
                    }
                    lines = [
                        f"系统环境：{p.get('os') or '—'}",
                        f"ROS 发行版：{p.get('rosDistro') or '—'}",
                        f"默认 Python：{p.get('preferredPython') or '—'}",
                        f"核对状态：{status_map.get(p.get('reviewStatus'), '已建档')}",
                    ]
                    return {
                        "layer": "K1",
                        "id": p.get("profileId") or "",
                        "title": p.get("robotModel") or p.get("profileId") or "机型档案",
                        "snippet": "\n".join(lines),
                        "page": None,
                        "isPrimary": True,
                    }
        elif layer == "K2":
            for e in ((cat.get("K2") or {}).get("experiments") or []):
                if not isinstance(e, dict):
                    continue
                eid = str(e.get("id") or "").lower()
                ename = str(e.get("name") or "").lower()
                if (tid and eid == tid) or (qlow and (ename == qlow or eid == qlow)):
                    weeks = " / ".join(e.get("courseWeeks") or []) or "—"
                    mode_lbl = "实机实验" if e.get("mode") == "hardware" else "仿真实验"
                    pkgs = "、".join(e.get("relatedPackages") or [])
                    checks = "、".join(e.get("requiredChecks") or [])
                    lines = [e.get("summary") or ""]
                    lines.append(f"课程周次：{weeks} · 实验方式：{mode_lbl}")
                    if pkgs:
                        lines.append(f"关联功能包：{pkgs}")
                    if checks:
                        lines.append(f"前置检查项：{checks}")
                    return {
                        "layer": "K2",
                        "id": e.get("id") or "",
                        "title": e.get("name") or e.get("id") or "课程实验",
                        "snippet": "\n".join([x for x in lines if x]),
                        "page": None,
                        "isPrimary": True,
                    }
        return None

    @Slot(str, str)
    @Slot(str, str, str)
    def kb_inspect_source(self, layer, query_text, exact_id=""):
        q = str(query_text or "").strip()
        lay = str(layer or "").strip().upper()
        target_id = str(exact_id or "").strip()
        if not q and not target_id:
            return
        self._kb_source_gen = getattr(self, "_kb_source_gen", 0) + 1
        gen = self._kb_source_gen
        display_q = q or target_id
        primary = self._catalog_primary_detail(lay, q, target_id)
        initial_items = [primary] if primary else []
        self.s["kbSourceLoading"] = True
        self.s["kbSourceDetail"] = {
            "layer": lay, "query": display_q, "exactId": target_id,
            "items": initial_items, "relatedItems": [], "error": "",
        }
        self.notify()

        def work():
            try:
                params = {"q": (q or target_id)[:120], "limit": 8, "recordTelemetry": "0"}
                if lay in ("K1", "K2", "K3", "K4"):
                    params["layers"] = lay
                if lay == "K3" and target_id:
                    params["doc"] = target_id
                res = self.api.get("/api/knowledge/search", params, timeout=20)
                items = [primary] if primary else []
                related = []
                layers_obj = (res.get("layers") if isinstance(res, dict) else None) or {}
                for k, arr in layers_obj.items():
                    if not isinstance(arr, list):
                        continue
                    filtered = arr
                    if lay == "K3" and target_id:
                        tid_low = target_id.lower()
                        filtered = [
                            it for it in arr
                            if isinstance(it, dict) and (
                                str(it.get("doc") or "").lower() == tid_low
                                or str(it.get("id") or "").lower() == tid_low
                            )
                        ]
                    elif target_id and k in ("K1", "K2", "K4"):
                        tid_low = target_id.lower()
                        exact_hits = [
                            it for it in arr
                            if isinstance(it, dict) and (
                                str(it.get("id") or "").lower() == tid_low
                                or str(it.get("profileId") or "").lower() == tid_low
                            )
                        ]
                        if exact_hits:
                            filtered = exact_hits
                    for it in filtered[:6]:
                        if not isinstance(it, dict):
                            continue
                        entry = {
                            "layer": k,
                            "id": it.get("id") or it.get("doc") or "",
                            "title": it.get("title") or it.get("doc") or it.get("id") or "",
                            "snippet": str(it.get("snippet") or it.get("summary") or "")[:400],
                            "page": it.get("page"),
                            "sourceKind": it.get("sourceKind") or "",
                            "isPrimary": False,
                        }
                        if primary:
                            if entry["id"] != primary["id"] or entry["snippet"] != primary["snippet"]:
                                related.append(entry)
                        else:
                            items.append(entry)

                def apply():
                    if gen != getattr(self, "_kb_source_gen", 0):
                        return
                    self.s["kbSourceLoading"] = False
                    self.s["kbSourceDetail"] = {
                        "layer": lay, "query": display_q, "exactId": target_id,
                        "items": items, "relatedItems": related[:4], "error": "",
                    }
                    self.notify()

                self.ui(apply)
            except Exception as e:
                err = e.message if hasattr(e, "message") else str(e)
                def fail(msg=err):
                    if gen != getattr(self, "_kb_source_gen", 0):
                        return
                    self.s["kbSourceLoading"] = False
                    self.s["kbSourceDetail"] = {
                        "layer": lay, "query": display_q, "exactId": target_id,
                        "items": [primary] if primary else [], "relatedItems": [], "error": msg,
                    }
                    self.toast("详情读取失败", msg, "warn")
                    self.notify()
                self.ui(fail)

        self.bg(work)

    @Slot()
    def kb_clear_source_detail(self):
        self._kb_source_gen = getattr(self, "_kb_source_gen", 0) + 1
        self.s["kbSourceDetail"] = None
        self.s["kbSourceLoading"] = False
        self.notify()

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
        self.ui(lambda: (
            self.s.__setitem__("reportID", rid),
            self.s.__setitem__("reportContent", None),
            self.s.__setitem__("reportError", ""),
            self.notify(),
        ))
        try:
            payload = self.api.get("/api/report", {"id": rid})
            def apply():
                if self.s.get("reportID") == rid:
                    self.s["reportContent"] = payload
                    self.s["reportError"] = ""
                    self.notify()
            self.ui(apply)
        except Exception as e:
            err_msg = e.message if hasattr(e, "message") else str(e)
            def fail(msg=err_msg):
                if self.s.get("reportID") == rid:
                    self.s["reportContent"] = None
                    self.s["reportError"] = msg
                    self.notify()
                self.toast("报告读取失败", msg, "fail")
            self.ui(fail)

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
