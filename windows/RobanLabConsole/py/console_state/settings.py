import json
from PySide6.QtCore import Slot
from server_launcher import settings_file
from .shared import DEFAULT_SETTINGS, sanitize_settings


class SettingsMixin:
    def _load_settings(self):
        try:
            p = settings_file()
            if p.is_file():
                return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            pass
        return {}

    def _save_settings(self):
        try:
            p = settings_file()
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(self.settings, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _apply_settings(self):
        self.settings = sanitize_settings(self.settings)
        self.api.update_base_url(self.settings["serverURL"])
        self.palette.set_theme(self.settings["theme"])
        self._save_settings()
        self.notify()

    @Slot(str, str, 'QVariant', 'QVariant', str, str)
    def save_settings_from_ui(self, theme, ssh_user, ssh_port, concurrency, server_url, repo_path):
        try:
            ssh_port = int(ssh_port)
        except Exception:
            ssh_port = 22
        try:
            concurrency = int(concurrency)
        except Exception:
            concurrency = 3
        self.settings.update({
            "theme": theme, "sshUser": ssh_user, "sshPort": ssh_port,
            "concurrency": concurrency, "serverURL": server_url, "repoPath": repo_path,
        })
        self._apply_settings()
        self.toast("设置已保存", "", "ok")
        self.refresh_all()

    @Slot()
    def reset_settings(self):
        repo = self.settings.get("repoPath", "")
        self.settings = dict(DEFAULT_SETTINGS)
        self.settings["repoPath"] = repo
        self._apply_settings()
        self.toast("已恢复默认设置", "机器人 IP 不在偏好中，无需清除", "ok")

    @Slot()
    def toggle_theme(self):
        self.settings["theme"] = "dark" if self.settings.get("theme") == "light" else "light"
        self._apply_settings()
