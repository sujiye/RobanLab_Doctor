import os
import subprocess
import time
from pathlib import Path
from PySide6.QtCore import Slot, QUrl
from PySide6.QtGui import QDesktopServices, QGuiApplication
from server_launcher import resolve_repo_path, is_loopback_url, workspace_dir


_ALLOWED_SOURCE_EXTS = {".md", ".pdf", ".json"}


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


def _is_safe_rel_path(relative_path):
    raw = str(relative_path or "").strip()
    if not raw or "\x00" in raw:
        return False
    if raw.startswith(("/", "\\")) or ":" in raw:
        return False
    norm = raw.replace("\\", "/")
    parts = [p for p in norm.split("/") if p != ""]
    if not parts or any(p in (".", "..") for p in parts):
        return False
    ext = Path(parts[-1]).suffix.lower()
    return ext in _ALLOWED_SOURCE_EXTS


class PagesMixin:
    def _kb_repo_root(self):
        repo = getattr(self, "_repo", None)
        if repo:
            p = Path(repo)
            if p.is_dir():
                return p
        found = resolve_repo_path()
        if found:
            return Path(found)
        here = Path(__file__).resolve().parents[3]
        return here if (here / "knowledge").is_dir() else None

    def _kb_local_files_available(self):
        base_url = getattr(getattr(self, "api", None), "base_url", "")
        if not is_loopback_url(base_url):
            return False
        repo = self._kb_repo_root()
        return bool(repo and (repo / "knowledge").is_dir())

    def _resolve_kb_local_file(self, root_key, relative_path):
        if not self._kb_local_files_available():
            return None, "当前连接的不是本机知识库服务，仅支持在线阅读"
        rk = str(root_key or "").strip().lower()
        if rk not in ("knowledge", "kb"):
            return None, "不支持的源文件根目录"
        if not _is_safe_rel_path(relative_path):
            return None, "源文件路径不合法"
        norm_rel = str(relative_path).strip().replace("\\", "/")
        repo = self._kb_repo_root()
        candidates = []
        if rk == "knowledge" and repo:
            candidates.append(repo / "knowledge")
        elif rk == "kb":
            env_kb = os.environ.get("ROBAN_KB_DIR", "").strip()
            env_data = os.environ.get("ROBAN_DATA_DIR", "").strip()
            if env_kb:
                candidates.append(Path(env_kb))
            if env_data:
                candidates.append(Path(env_data) / "kb")
            try:
                candidates.append(workspace_dir() / "kb")
            except Exception:
                pass
            if repo:
                candidates.append(repo / "kb")

        for base in candidates:
            try:
                base_real = base.resolve(strict=True)
            except Exception:
                continue
            target = base_real / Path(norm_rel)
            try:
                target_real = target.resolve(strict=True)
            except Exception:
                continue
            try:
                target_real.relative_to(base_real)
            except ValueError:
                continue
            if target_real.is_file() and target_real.suffix.lower() in _ALLOWED_SOURCE_EXTS:
                return target_real, ""
        return None, "未在本机找到对应源文件"

    @Slot(str)
    def navigate(self, page):
        target = page
        if target == "inspect":
            target = self.s.get("lastInspectRoute") or "motion"
        if target in ("motion", "diagnosis", "calibration"):
            self.s["lastInspectRoute"] = target
        if self.s.get("route") == "motion" and target != "motion":
            if hasattr(self, "_snapshot_motion_fleet_joints"):
                self._snapshot_motion_fleet_joints()
        if self.s.get("route") == "kb" and target != "kb":
            self._kb_source_gen = getattr(self, "_kb_source_gen", 0) + 1
            self._kb_search_gen = getattr(self, "_kb_search_gen", 0) + 1
            self.s["kbSourceDetail"] = None
            self.s["kbSourceLoading"] = False
            self.s["kbSearchLoading"] = False
        self.s["route"] = target
        self.s["sheet"] = None
        if target == "motion" and hasattr(self, "_sync_motion_fleet_joints"):
            self._sync_motion_fleet_joints()
        self.notify()
        self.bg(self._load_route_data_sync)

    @Slot(str)
    def go_calibration(self, tab):
        self.s["calTab"] = tab or "calibrate"
        self.navigate("calibration")

    def _load_route_data_sync(self):
        route = self.s.get("route")
        if route == "kb":
            if self.s.get("kb") is None or self.s.get("kbCatalog") is None:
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
            m_st = self.s.get("motion") or {}
            sess_m = self.active_session() if hasattr(self, "active_session") else None
            has_robot_m = bool(isinstance(sess_m, dict) and isinstance(sess_m.get("robot"), dict))
            if has_robot_m and not self.s.get("fleetRobots") and not self.s.get("fleetSummary"):
                try:
                    fl = self.api.get("/api/fleet", timeout=10)
                    if isinstance(fl, dict) and isinstance(fl.get("robots"), list):
                        fl_robots = [r for r in fl.get("robots") if isinstance(r, dict)]
                        fl_summary = fl.get("summary") if isinstance(fl.get("summary"), dict) else None

                        def _apply_lazy_fleet(rb=fl_robots, sm=fl_summary):
                            if not self.s.get("fleetRobots"):
                                self.s["fleetRobots"] = rb
                            if sm is not None and not self.s.get("fleetSummary"):
                                self.s["fleetSummary"] = sm
                            if hasattr(self, "_sync_motion_fleet_joints"):
                                self._sync_motion_fleet_joints()
                            self.notify()

                        self.ui(_apply_lazy_fleet)
                except Exception:
                    pass
            if m_st.get("registry") is None:
                self._load_motion_sync(False)
            elif m_st.get("executionsStale") and hasattr(self, "_refresh_motion_for_active_robot_sync"):
                self._refresh_motion_for_active_robot_sync()
            elif hasattr(self, "_sync_motion_fleet_joints"):
                def _apply_motion_fleet_sync():
                    if self._sync_motion_fleet_joints():
                        self.notify()
                self.ui(_apply_motion_fleet_sync)
        elif route == "fleet":
            self._fleet_load_sync()

    @Slot()
    def load_route_data(self):
        self.bg(self._load_route_data_sync)

    def _default_kb_target(self, cat):
        if not isinstance(cat, dict):
            return None
        docs = ((cat.get("K3") or {}).get("documents") or [])
        for d in docs:
            if isinstance(d, dict) and d.get("sourceKind") == "official_manual" and d.get("doc"):
                return ("K3", str(d["doc"]), "official_manual", 1)
        for d in docs:
            if isinstance(d, dict) and d.get("sourceKind") != "project_design" and d.get("doc"):
                return ("K3", str(d["doc"]), str(d.get("sourceKind") or ""), 1 if d.get("pages") else 0)
        return None

    def _load_kb_sync(self, force=False):
        need_kb = self.s.get("kb") is None or force
        need_heat = self.s.get("kbHeatmap") is None or force
        need_cat = self.s.get("kbCatalog") is None or force
        if not need_kb and not need_heat and not need_cat:
            return
        local_avail = self._kb_local_files_available()

        def mark_loading():
            self.s["kbLocalFilesAvailable"] = local_avail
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
                query = {"limit": 40, "scope": "course"}
                days = self.s.get("kbHeatmapDays")
                if days:
                    query["days"] = days
                cg = self.s.get("kbHeatmapCallerGroup")
                if cg:
                    query["callerGroup"] = cg
                heat = _slim_heatmap(self.api.get("/api/knowledge/heatmap", query, timeout=30))
            except Exception as e:
                heat_err = e.message if hasattr(e, "message") else str(e)

        cat = None
        cat_err = ""
        if need_cat:
            try:
                cat = self.api.get("/api/knowledge/catalog", {"scope": "course"}, timeout=20)
            except Exception as e:
                cat_err = e.message if hasattr(e, "message") else str(e)

        auto_target = None
        if cat is not None and self.s.get("kbItem") is None and not self.s.get("kbItemLoading"):
            auto_target = self._default_kb_target(cat)

        def apply():
            self.s["kbLocalFilesAvailable"] = local_avail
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
            if auto_target and self.s.get("kbItem") is None and not self.s.get("kbItemLoading"):
                lay, tid, sk, pg = auto_target
                self.kb_open_item(lay, tid, sk, pg)

        self.ui(apply)

    @Slot(str)
    def kb_set_view_mode(self, mode):
        target = "usage" if str(mode or "").strip().lower() == "usage" else "browse"
        if self.s.get("kbViewMode") != target:
            self.s["kbViewMode"] = target
            self.notify()

    @Slot(str)
    @Slot(str, str)
    def load_kb_heatmap(self, days="", caller_group=None):
        self._kb_heatmap_gen = getattr(self, "_kb_heatmap_gen", 0) + 1
        gen = self._kb_heatmap_gen
        days_str = str(days or "")
        if caller_group is None:
            cg_str = str(self.s.get("kbHeatmapCallerGroup") or "")
        else:
            cg_str = str(caller_group or "")
            if cg_str == "all":
                cg_str = ""
        self.s["kbHeatmapDays"] = days_str
        self.s["kbHeatmapCallerGroup"] = cg_str
        self.s["kbHeatmapLoading"] = True
        self.s["kbHeatmapError"] = ""
        self.notify()

        def work():
            try:
                query = {"limit": 40, "scope": "course"}
                if days_str:
                    query["days"] = days_str
                if cg_str:
                    query["callerGroup"] = cg_str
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
    def kb_clear_search(self):
        self._kb_search_gen = getattr(self, "_kb_search_gen", 0) + 1
        self.s["kbSearchQuery"] = ""
        self.s["kbSearchResult"] = None
        self.s["kbSearchLoading"] = False
        self.notify()

    @Slot()
    def kb_search(self):
        q = str(self.s.get("kbSearchQuery") or "").strip()
        if not q:
            self.kb_clear_search()
            return
        self._kb_search_gen = getattr(self, "_kb_search_gen", 0) + 1
        gen = self._kb_search_gen
        self.s["kbSearchLoading"] = True
        self.notify()

        def work():
            try:
                res = self.api.get(
                    "/api/knowledge/search",
                    {"q": q, "limit": 8, "includeProjectDocs": "0", "recordTelemetry": "0"},
                    timeout=30,
                )

                def apply():
                    if gen != getattr(self, "_kb_search_gen", 0):
                        return
                    if str(self.s.get("kbSearchQuery") or "").strip() != q:
                        self.s["kbSearchLoading"] = False
                        self.notify()
                        return
                    self.s["kbSearchResult"] = res
                    self.s["kbSearchLoading"] = False
                    self.notify()

                self.ui(apply)
            except Exception as e:
                err = e.message if hasattr(e, "message") else str(e)

                def fail(msg=err):
                    if gen != getattr(self, "_kb_search_gen", 0):
                        return
                    self.s["kbSearchLoading"] = False
                    self.notify()
                    self.toast("知识检索失败", msg, "fail")

                self.ui(fail)

        self.bg(work)

    @Slot(str, str)
    @Slot(str, str, str)
    @Slot(str, str, str, int)
    def kb_open_item(self, layer, item_id, source_kind="", page=0):
        lay = str(layer or "").strip().upper()
        tid = str(item_id or "").strip()
        sk = str(source_kind or "").strip()
        pg = int(page or 0)
        if not lay or not tid:
            return
        self._kb_item_gen = getattr(self, "_kb_item_gen", 0) + 1
        gen = self._kb_item_gen
        self.s["kbViewMode"] = "browse"
        self.s["kbItemLoading"] = True
        self.s["kbItemError"] = ""
        self.s["kbItemSelection"] = {"layer": lay, "id": tid, "sourceKind": sk, "page": pg}
        self.notify()

        def work():
            try:
                params = {"layer": lay, "id": tid, "courseOnly": "1"}
                if sk:
                    params["sourceKind"] = sk
                if pg > 0:
                    params["page"] = pg
                res = self.api.get("/api/knowledge/item", params, timeout=20)

                def apply():
                    if gen != getattr(self, "_kb_item_gen", 0):
                        return
                    self.s["kbItemLoading"] = False
                    self.s["kbItemError"] = ""
                    self.s["kbItem"] = res
                    self.s["kbItemSelection"] = {
                        "layer": res.get("layer") or lay,
                        "id": res.get("id") or tid,
                        "sourceKind": res.get("sourceKind") or sk,
                        "page": ((res.get("navigation") or {}).get("page") or pg or 0),
                    }
                    self.notify()

                self.ui(apply)
            except Exception as e:
                err = e.message if hasattr(e, "message") else str(e)

                def fail(msg=err):
                    if gen != getattr(self, "_kb_item_gen", 0):
                        return
                    self.s["kbItemLoading"] = False
                    self.s["kbItem"] = None
                    self.s["kbItemError"] = msg
                    self.notify()

                self.ui(fail)

        self.bg(work)

    @Slot(str, str)
    @Slot(str, str, str)
    def kb_inspect_source(self, layer, query_text, exact_id=""):
        target_id = str(exact_id or query_text or "").strip()
        lay = str(layer or "").strip().upper()
        if not lay or not target_id:
            return
        self.kb_open_item(lay, target_id, "", 0)

    @Slot()
    def kb_clear_source_detail(self):
        self._kb_source_gen = getattr(self, "_kb_source_gen", 0) + 1
        self.s["kbSourceDetail"] = None
        self.s["kbSourceLoading"] = False
        self.notify()

    @Slot(str, str)
    def kb_open_local_source(self, root_key, relative_path):
        target, err = self._resolve_kb_local_file(root_key, relative_path)
        if not target:
            self.toast("无法打开源文件", err, "warn")
            return
        try:
            ok = QDesktopServices.openUrl(QUrl.fromLocalFile(str(target)))
            if not ok:
                self.toast("无法打开源文件", f"系统未能打开 {target.name}", "warn")
        except Exception as e:
            self.toast("无法打开源文件", str(e), "warn")

    @Slot(str, str)
    def kb_reveal_local_source(self, root_key, relative_path):
        target, err = self._resolve_kb_local_file(root_key, relative_path)
        if not target:
            self.toast("无法定位源文件", err, "warn")
            return
        try:
            if os.name == "nt":
                subprocess.Popen(["explorer.exe", f"/select,{target}"])
            else:
                QDesktopServices.openUrl(QUrl.fromLocalFile(str(target.parent)))
        except Exception as e:
            self.toast("无法定位源文件", str(e), "warn")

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

    @Slot(str)
    @Slot(str, str)
    def open_report(self, path, markdown=""):
        rid = str(path or "").strip().replace("\\", "/")
        if not rid:
            return
        if self.s.get("route") == "motion" and hasattr(self, "_snapshot_motion_fleet_joints"):
            self._snapshot_motion_fleet_joints()
        self.s["reportQuery"] = ""
        self.s["reportFilter"] = "all"
        self.s["reportID"] = rid
        self.s["reportError"] = ""
        md_text = str(markdown or "")
        if md_text:
            self.s["reportContent"] = {
                "id": rid,
                "markdown": md_text,
                "mtime": int(time.time() * 1000),
                "size": len(md_text.encode("utf-8")),
            }
        else:
            self.s["reportContent"] = None
        self.s["sheet"] = None
        self.s["route"] = "reports"
        self.notify()

        def work():
            self._load_reports_sync()
            if not md_text:
                self._load_report_sync(rid)
            else:
                try:
                    payload = self.api.get("/api/report", {"id": rid})

                    def apply(p=payload):
                        if self.s.get("reportID") == rid and isinstance(p, dict) and p.get("markdown") is not None:
                            self.s["reportContent"] = p
                            self.s["reportError"] = ""
                            self.notify()

                    self.ui(apply)
                except Exception:
                    pass

        self.bg(work)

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
