from PySide6.QtCore import Slot


class CalibrationMixin:
    @Slot()
    def submit_calibration(self):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        form = self.s["calibrationForm"]
        try:
            expected = float(str(form.get("expectedAngle") or "").strip())
        except Exception:
            self.toast("请填写期望角度", "", "warn")
            return
        params = {
            "jointId": form.get("jointId", 7), "layer": form.get("layer", "pose"),
            "expectedAngle": expected, "sign": form.get("sign", 1),
        }
        note = str(form.get("note") or "").strip()
        if note:
            params["note"] = note
        capture = form.get("capture") or ""
        if capture:
            params["capture"] = capture
        else:
            try:
                actual = float(str(form.get("actualAngle") or "").strip())
            except Exception:
                self.toast("请填写实际角度或选择 capture JSON", "", "warn")
                return
            params["actualAngle"] = actual
        self.start_action_run("calibration", params=params)

    @Slot()
    def submit_calibration_verify(self):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        try:
            joint = int(str(self.s.get("calVerifyJoint") or "").strip())
            if joint < 1 or joint > 22:
                raise ValueError
        except Exception:
            self.toast("关节 ID 必须是 1–22", "", "warn")
            return
        try:
            offset = float(str(self.s.get("calVerifyOffset") or "").strip())
        except Exception:
            self.toast("请填写期望 offset", "", "warn")
            return
        self.start_action_run("calibration-verify", params={"jointId": joint, "expectedOffset": offset})

    @Slot(str)
    def start_identify(self, phase):
        joint = None
        try:
            if str(self.s.get("identifyJoint") or "").strip():
                joint = int(str(self.s["identifyJoint"]).strip())
        except Exception:
            joint = None
        self.request_control(phase, joint if phase == "zero" else None)
