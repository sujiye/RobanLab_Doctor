from pathlib import Path
from PySide6.QtCore import Slot
from api import APIError
from server_launcher import (
    ServerLauncher,
    is_local_server_stale,
    resolve_repo_path,
    stop_listening_node_server,
)


class ServiceMixin:
    def _status_sync(self, timeout=1.0):
        try:
            payload = self.api.get("/api/status", timeout=timeout)
            return {"status": payload, "connected": True, "error": None}
        except APIError as e:
            return {"status": None, "connected": False, "error": e.message}
        except Exception as e:
            return {"status": None, "connected": False, "error": str(e)}

    def _apply_status(self, res):
        self.s["status"] = res.get("status")
        self.s["connectedToServer"] = bool(res.get("connected"))
        self.s["serverError"] = res.get("error")
        status = res.get("status")
        if isinstance(status, dict) and status.get("model"):
            self.s["modelStatus"] = status["model"]
        self.notify()

    def _attention_sync(self):
        try:
            return self.api.get("/api/attention")
        except Exception as e:
            return {"ok": False, "path": "ATTENTION/ATTENTION.md", "markdown": "", "sha256": None,
                    "bytes": None, "loadedAt": None, "error": str(e)}

    def _model_sync(self):
        try:
            payload = self.api.get("/api/model")
            return payload.get("model")
        except Exception:
            return None

    def _refresh_all_sync(self):
        status = self._status_sync()
        if not status.get("connected"):
            self.ui(lambda: self._apply_status(status))
            return
        attention = self._attention_sync()
        model = self._model_sync()

        def apply():
            self._apply_status(status)
            self.s["attention"] = attention
            if model is not None:
                self.s["modelStatus"] = model
            self.notify()
        self.ui(apply)

    @Slot()
    def refresh_all(self):
        self.bg(self._refresh_all_sync)

    @Slot()
    def refresh_status(self):
        self.bg(lambda: self.ui(lambda: self._apply_status(self._status_sync())))

    @Slot()
    def load_attention(self):
        def work():
            data = self._attention_sync()
            self.ui(lambda: (self.s.__setitem__("attention", data), self.notify()))
        self.bg(work)

    @Slot()
    def boot(self):
        if self._booted:
            return
        self._booted = True
        if not self.s["sessions"]:
            self.create_session()

        def work():
            res = self._status_sync()
            self.ui(lambda: self._apply_status(res))
            if not res.get("connected") and not self._did_auto_start:
                self._did_auto_start = True
                self._auto_start_server(reload_route=True)
            else:
                repo = self._resolve_repo()
                stale = bool(res.get("connected") and repo and is_local_server_stale(self.api.base_url, res.get("status"), repo))
                if stale and not (res.get("status") or {}).get("busy") and not self._did_auto_start:
                    self._did_auto_start = True
                    self._launch_server(repo, restart_existing=True, reload_route=True)
                    return
                if stale:
                    self.ui(lambda: (
                        self.s.__setitem__("serverStale", True),
                        self.notify(),
                        self.toast("本地后端已更新", "当前任务结束后请重启本地服务以加载最新目录", "warn"),
                    ))
                else:
                    self.ui(lambda: self.s.__setitem__("serverStale", False))
                self._refresh_all_sync()
                self.ui(self.load_route_data)
                if res.get("connected"):
                    self._on_server_ready(allow_auto_reconnect=not stale)
        self.bg(work)

    def _on_server_ready(self, allow_auto_reconnect=True):
        if hasattr(self, "_fleet_load_sync"):
            self._fleet_load_sync()
        if allow_auto_reconnect and hasattr(self, "_maybe_auto_reconnect"):
            self._maybe_auto_reconnect()

    def _resolve_repo(self):
        if self._repo and (Path(self._repo) / "client" / "server.js").is_file():
            return self._repo
        repo = resolve_repo_path(self.settings.get("repoPath", ""))
        if repo:
            self._repo = repo
            if self.settings.get("repoPath") != repo:
                self.settings["repoPath"] = repo
                self._save_settings()
                self.ui(self.notify)
        return repo

    def _auto_start_server(self, reload_route=False):
        repo = self._resolve_repo()
        if not repo:
            self.ui(lambda: (self.s.__setitem__("serverError", "未找到仓库路径：请在设置里填写仓库根目录后点“启动本地服务”。"), self.notify()))
            return
        self._launch_server(repo, reload_route=reload_route)

    def _launch_server(self, repo, restart_existing=False, reload_route=False):
        # 启动或重启本地服务（含首次工作区拷贝、等待就绪）全部放到后台线程，避免阻塞 UI 线程。
        def work():
            self.ui(lambda: (self.s.__setitem__("serverLaunching", True), self.notify()))
            if restart_existing:
                self.stop_server()
                stop_listening_node_server(self.api.base_url)
            try:
                self.launcher.launch(repo, self.settings["serverURL"])
            except Exception as e:
                err = str(e)

                def fail(msg=err):
                    self.s["serverLaunching"] = False
                    self.toast("无法自动启动本地服务", msg, "warn")

                self.ui(fail)
                return
            ready = ServerLauncher.wait_ready(self.api.base_url)
            self.ui(lambda: (self.s.__setitem__("serverLaunching", False), self.s.__setitem__("serverStale", False if ready else self.s.get("serverStale", False))))
            self._refresh_all_sync()
            if ready:
                title = "本地服务已重启" if restart_existing else "本地服务已启动"
                self.ui(lambda t=title: self.toast(t, repo, "ok"))
                if reload_route:
                    self.ui(self.load_route_data)
                    if self.s.get("route") == "motion":
                        self._load_motion_sync(True)
                self._on_server_ready()
            else:
                self.ui(lambda: self.toast("本地服务未响应", "请检查 node 与仓库路径，或在设置里手动启动", "fail"))
        self.bg(work)

    @Slot()
    def launch_local_server(self):
        if self.s.get("serverLaunching"):
            return
        repo = self._resolve_repo()
        if not repo:
            self.toast("未找到仓库路径", "请在设置里填写 RobanLab_Doctor 的根目录", "warn")
            return
        self._launch_server(repo)

    @Slot()
    def restart_local_server(self):
        if self.s.get("serverLaunching"):
            return
        motion_st = self.s.get("motion") or {}
        motion_exec = bool(motion_st.get("executing") or motion_st.get("resetting"))
        if self.s.get("hasRunningRun") or self.s.get("fleetBusy") or motion_exec:
            self.toast("当前有任务正在运行", "请先等待任务结束或取消后再重启本地服务", "warn")
            return
        repo = self._resolve_repo()
        if not repo:
            self.toast("未找到仓库路径", "请在设置里填写 RobanLab_Doctor 的根目录", "warn")
            return
        self._launch_server(repo, restart_existing=True, reload_route=True)

    def stop_server(self):
        try:
            self.launcher.stop()
        except Exception:
            pass
