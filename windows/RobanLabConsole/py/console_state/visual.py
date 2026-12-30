import base64
import os
import re
from pathlib import Path
from urllib.parse import urlparse, unquote
from PySide6.QtCore import QBuffer, QIODevice, Slot
from PySide6.QtGui import QGuiApplication
from api import APIError
from .shared import new_id


class VisualMixin:
    @Slot()
    def reset_diag_result(self):
        self.s["diagnosis"]["result"] = None
        self.s["diagnosis"]["runID"] = None
        self.notify()

    def _image_from_path(self, path):
        p = str(path or "")
        if p.startswith("file:"):
            try:
                p = unquote(urlparse(p).path)
                if re.match(r"^/[A-Za-z]:", p):
                    p = p[1:]
            except Exception:
                pass
        p = os.path.abspath(p)
        ext = Path(p).suffix.lower()
        mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext)
        if not mime:
            return None
        try:
            data = Path(p).read_bytes()
        except Exception:
            return None
        b64 = base64.b64encode(data).decode("ascii")
        return {"id": new_id(), "name": os.path.basename(p), "mime": mime,
                "dataUrl": f"data:{mime};base64,{b64}"}

    @Slot('QVariantList')
    def add_pending_images(self, paths):
        existing = self.s["pendingImages"]
        remain = max(0, 6 - len(existing))
        if remain <= 0:
            self.toast("最多上传 6 张图片", "请先移除已有图片后再添加", "warn")
            return
        added = []
        skipped_limit = 0
        for p in paths or []:
            if len(added) >= remain:
                skipped_limit += 1
                continue
            item = self._image_from_path(p)
            if item:
                added.append(item)
            else:
                self.toast("读取图片失败", str(p), "fail")
        if added:
            existing.extend(added)
            self.notify()
        if skipped_limit > 0:
            self.toast("最多上传 6 张图片", f"已保留前 6 张，其余 {skipped_limit} 张未添加", "warn")

    @Slot('QVariantList')
    def add_diagnosis_images(self, paths):
        existing = self.s["diagnosis"]["images"]
        remain = max(0, 6 - len(existing))
        if remain <= 0:
            self.toast("最多上传 6 张图片", "请先移除已有图片后再添加", "warn")
            return
        added = []
        skipped_limit = 0
        for p in paths or []:
            if len(added) >= remain:
                skipped_limit += 1
                continue
            item = self._image_from_path(p)
            if item:
                added.append(item)
            else:
                self.toast("不支持的图片格式", "只支持 PNG / JPEG / WebP", "warn")
        if added:
            existing.extend(added)
            self.notify()
        if skipped_limit > 0:
            self.toast("最多上传 6 张图片", f"已保留前 6 张，其余 {skipped_limit} 张未添加", "warn")

    @Slot(result=bool)
    def paste_clipboard_image(self):
        """检查系统剪贴板是否包含图片或图片文件，若有则加入当前聊天待发送附件并返回 True。"""
        cb = QGuiApplication.clipboard()
        if not cb:
            return False
        mime = cb.mimeData()
        if mime is not None and mime.hasUrls():
            img_paths = []
            for u in mime.urls():
                if u.isLocalFile():
                    lp = u.toLocalFile()
                    if Path(lp).suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
                        img_paths.append(lp)
            if img_paths:
                self.add_pending_images(img_paths)
                return True
        img = cb.image()
        if img is not None and not img.isNull():
            existing = self.s["pendingImages"]
            if len(existing) >= 6:
                self.toast("最多上传 6 张图片", "请先移除已有图片后再添加", "warn")
                return True
            buf = QBuffer()
            buf.open(QIODevice.OpenModeFlag.WriteOnly)
            ok = img.save(buf, "PNG")
            buf.close()
            if ok:
                raw = bytes(buf.data())
                b64 = base64.b64encode(raw).decode("ascii")
                existing.append({
                    "id": new_id(),
                    "name": f"剪贴板截图-{len(existing) + 1}.png",
                    "mime": "image/png",
                    "dataUrl": f"data:image/png;base64,{b64}",
                })
                self.notify()
                return True
        return False

    @Slot(str)
    def remove_pending_image(self, image_id):
        self.s["pendingImages"] = [x for x in self.s["pendingImages"] if x.get("id") != image_id]
        self.notify()

    @Slot(str)
    def remove_diagnosis_image(self, image_id):
        self.s["diagnosis"]["images"] = [x for x in self.s["diagnosis"]["images"] if x.get("id") != image_id]
        self.notify()

    def _split_lines(self, text):
        return [x.strip() for x in str(text or "").split("\n") if x.strip()]

    def _observation_strings(self):
        d = self.s["diagnosis"]
        mapping = [
            ("scene", "obsScene"), ("robotPose", "obsRobotPose"), ("affectedPart", "obsAffectedPart"),
            ("cables", "obsCables"), ("connectors", "obsConnectors"), ("leds", "obsLeds"),
            ("screenText", "obsScreenText"), ("damage", "obsDamage"),
        ]
        out = {}
        for key, field in mapping:
            val = str(d.get(field) or "").strip()
            if val:
                out[key] = val
        return out

    def _has_observations(self):
        d = self.s["diagnosis"]
        return bool(self._observation_strings()) or bool(self._split_lines(d.get("obsFacts"))) or bool(self._split_lines(d.get("obsUncertain")))

    def _build_observations(self):
        d = self.s["diagnosis"]
        obs = dict(self._observation_strings())
        facts = self._split_lines(d.get("obsFacts"))
        if facts:
            obs["visibleFacts"] = facts
        uncertain = self._split_lines(d.get("obsUncertain"))
        if uncertain:
            obs["uncertainties"] = uncertain
        return obs

    @Slot()
    def submit_visual_diagnosis(self):
        d = self.s["diagnosis"]
        if d.get("submitting"):
            return
        desc = str(d.get("description") or "").strip()
        images = list(d.get("images") or [])
        if not desc and not images:
            self.toast("请填写描述或添加一张图片", "", "warn")
            return
        d["submitting"] = True
        self.notify()

        def work():
            image_paths = []
            try:
                for img in images:
                    payload = self.api.post("/api/uploads", {
                        "name": img.get("name"), "mime": img.get("mime"), "data": img.get("dataUrl"),
                    })
                    if not payload.get("path"):
                        raise APIError("上传未返回路径")
                    image_paths.append(payload["path"])
                obs_path = None
                if self._has_observations():
                    payload = self.api.post("/api/observations", {"observations": self._build_observations()})
                    if not payload.get("path"):
                        raise APIError("观察未返回路径")
                    obs_path = payload["path"]
            except APIError as e:
                self.ui(lambda err=e.message: (self.s["diagnosis"].__setitem__("submitting", False),
                                               self.notify(), self.toast("图片上传失败", err, "fail")))
                return
            params = {"part": d.get("part") or "arm"}
            if desc:
                params["description"] = desc
            if d.get("since"):
                params["since"] = d["since"]
            if d.get("recent"):
                params["recent"] = d["recent"]
            if d.get("error"):
                params["error"] = d["error"]
            if image_paths:
                params["images"] = image_paths
            if obs_path:
                params["observations"] = obs_path

            def start():
                self.s["diagnosis"]["submitting"] = False
                self.notify()
                self.start_action_run("visual", params=params)
                self.load_calibration(True)
            self.ui(start)
        self.bg(work)
