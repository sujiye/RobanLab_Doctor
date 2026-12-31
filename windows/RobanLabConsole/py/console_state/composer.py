import re
from PySide6.QtCore import Slot
from intents import infer as infer_intent, label as intent_label, intent_tone, slash_matches, command_named, extract_ipv4, strip_ipv4, looks_like_problem, is_question_like
from markdown_util import parse_markdown
from .shared import SUGGESTION_TEXT, to_py


class ComposerMixin:
    @Slot(str)
    def set_composer_text(self, text):
        # 输入框每次按键只更新 composerText （走轻量信号），不触发全量 stateChanged。
        value = text or ""
        if (self.s.get("composerText") or "") == value:
            return
        self.s["composerText"] = value
        self.composerTextChanged.emit()

    @Slot(str, 'QVariant')
    def set_ui(self, key, value):
        if key == "connectPassword":
            if hasattr(self, "set_connect_password"):
                self.set_connect_password(str(value or ""))
            else:
                self._connect_password = str(value or "")
            return
        if key in ("kbQuery", "kbSegment", "reportFilter", "reportQuery", "calVerifyJoint",
                   "calVerifyOffset", "identifyJoint", "controlChecked", "connectHost",
                   "connectRobotId", "connectUser", "connectPort", "connectProxy",
                   "connectInstallKey", "connectShowPassword",
                   "connectAuthHint", "connectMultiMode", "connectMode", "connectAck", "inspectorVisible",
                   "calTab", "kbSearchQuery"):
            if key == "connectMode":
                v = str(value or "append_primary")
                if v not in ("append_primary", "append", "replace"):
                    v = "append_primary"
                self.s["connectMode"] = v
                self.s["connectMultiMode"] = (v == "append")
                self._retry_connect_mode = None
            elif key == "connectMultiMode":
                flag = bool(value)
                self.s["connectMultiMode"] = flag
                self.s["connectMode"] = "append" if flag else "append_primary"
                self._retry_connect_mode = None
            else:
                self.s[key] = value
            if key in ("connectHost", "connectRobotId", "connectPort"):
                self._connect_gen = getattr(self, "_connect_gen", 0) + 1
                self.s["connectBusy"] = False
                self.s["connectHostKeyChallenge"] = None
                self._retry_connect_mode = None
                if key in ("connectHost", "connectRobotId"):
                    self.s["connectAuthHint"] = ""
                    if hasattr(self, "_clear_connect_password"):
                        self._clear_connect_password()
                    else:
                        self._connect_password = ""
            elif key == "connectShowPassword" and not value:
                if hasattr(self, "_clear_connect_password"):
                    self._clear_connect_password()
                else:
                    self._connect_password = ""
            self.notify()

    @Slot(str, str, 'QVariant')
    def set_form_field(self, which, field, value):
        if which == "calibration" and field in self.s["calibrationForm"]:
            self.s["calibrationForm"][field] = value
        elif which == "diagnosis" and field in self.s["diagnosis"]:
            self.s["diagnosis"][field] = value
        elif which == "approval" and field in self.s["approvalForm"]:
            self.s["approvalForm"][field] = value
        else:
            return
        self.notify()

    @Slot(str, result="QVariantList")
    def slash_matches(self, query):
        return slash_matches(query)

    @Slot(str, result="QVariant")
    def intent_meta(self, text):
        ms = self.s.get("modelStatus") or {}
        it = infer_intent(text)
        if not (text or "").strip():
            return {"label": "只读", "tone": "muted", "symbol": "lock.open"}
        # 三个首页功能组件支持在对话流中直接用自然语言调用；
        # 即使已配置模型，也要让输入框提示显示为本地功能而不是“模型”。
        if it.get("kind") in ("inspection", "troubleshoot", "code_repair"):
            return {"label": intent_label(it), "tone": intent_tone(it), "symbol": "lock.open"}
        if ms.get("configured") and not (text or "").startswith("/"):
            return {"label": "模型", "tone": "violet", "symbol": "sparkles"}
        return {"label": intent_label(it), "tone": intent_tone(it), "symbol": "lock.open"}

    @Slot(str, result="QVariantList")
    def markdown_blocks(self, source):
        return parse_markdown(source)

    @Slot()
    def focus_composer(self):
        self.s["route"] = "chat"
        self.s["composerFocusToken"] = int(self.s.get("composerFocusToken") or 0) + 1
        self.focusComposer.emit()
        self.notify()

    @Slot()
    def start_troubleshoot_prompt(self):
        self.s["route"] = "chat"
        if not (self.s.get("composerText") or "").strip():
            self.set_composer_text("我的机器人实验时遇到异常：")
        self.focus_composer()

    @Slot()
    def open_composer_image_picker(self):
        self.s["route"] = "chat"
        self.notify()
        self.requestImagePicker.emit()

    @Slot(str)
    def prefill_composer(self, text):
        self.s["route"] = "chat"
        self.set_composer_text(str(text or ""))
        self.focus_composer()

    @Slot()
    def send_composer_message(self):
        text = str(self.s.get("composerText") or "").strip()
        pending = self.s.get("pendingImages") or []
        if not text and not pending:
            return
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前运行结束", "warn")
            return
        if self.s.get("modelBusy") or self.s.get("uploadingImages"):
            self.toast("正在处理上一条消息", "请先等上传或回复完成", "warn")
            return
        self.s["composerText"] = ""
        self.composerTextChanged.emit()
        sid = self.s.get("activeSessionID")
        if not sid:
            return
        if pending:
            images_to_send = [dict(x) for x in pending[:6] if isinstance(x, dict)]
            self.s["pendingImages"] = []
            user_prompt = text or f"我上传了 {len(images_to_send)} 张现场照片，请结合画面帮我分析机器人情况并给出排查建议。"
            msg_attachments = [
                {
                    "id": img.get("id"),
                    "name": img.get("name") or "现场图",
                    "mime": img.get("mime") or "image/png",
                    "dataUrl": img.get("dataUrl") or "",
                    "path": "",
                }
                for img in images_to_send
            ]
            self.append_to_session(sid, {"type": "user", "text": user_prompt, "attachments": msg_attachments})
            self.rename_session_if_default(sid, text or "现场图片排查")
            self.notify()
            self._send_chat_with_images(sid, user_prompt, images_to_send, msg_attachments)
            return
        self.append_to_session(sid, {"type": "user", "text": text})
        self.rename_session_if_default(sid, text)
        if text.startswith("/"):
            self.notify()
            self.execute_slash(text)
            return
        if re.search(r"模型设置|接入模型|API\s*Key|apiKey", text, re.I):
            self.s["sheet"] = "model"
            self.notify()
            return
        # 首页的三个功能组件（一键综合体检 / 实验排障 / 脚本检查与修改）在进入对话流后
        # 仍可通过自然语言触发：本地功能优先于模型自由回复，避免被当成普通聊天消息。
        feature_intent = infer_intent(text)
        if feature_intent.get("kind") in ("inspection", "troubleshoot", "code_repair"):
            self.notify()
            self.handle_intent(feature_intent)
            return
        ip = extract_ipv4(text)
        sess = self.active_session() or {}
        connected = bool(sess.get("robot"))
        if connected and self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前运行结束", "warn")
            return
        ms = self.s.get("modelStatus") or {}
        model_ready = bool(ms.get("configured"))
        if looks_like_problem(text) and (ip or connected or not is_question_like(text)):
            # 已配置模型：交给 Agent 自主调查（robot_exec SSH / 靶向实测 / 只读工作流 / 代码诊断），
            # 不再直接落入固定的 visual 脚本；若消息带了新的机器人地址且尚未连接，仍先做只读
            # SSH 验证自动连接，连接成功后进入模型对话由 Agent 决定下一步实测。
            if model_ready:
                robot = sess.get("robot") or {}
                if ip and (not connected or robot.get("host") != ip):
                    clean = strip_ipv4(text).strip() or "用户描述了机器人问题"
                    self._connect_for_live(sess["id"], ip, clean, then_model=True)
                else:
                    self.notify()
                    self.send_model_chat(text)
                return
            self._begin_live_diagnosis(text, ip)
            return
        if model_ready:
            self.notify()
            self.send_model_chat(text)
            return
        self.notify()
        self.handle_intent(infer_intent(text))

    def _send_chat_with_images(self, sid, user_prompt, raw_images, msg_attachments):
        """将聊天框内附带的现场图通过 /api/uploads 上传后，严格留在原发起会话 sid 完成多模态分析。"""
        from api import APIError

        self._upload_gen = getattr(self, "_upload_gen", 0) + 1
        gen = self._upload_gen
        self.s["uploadingImages"] = True
        self.notify()

        def work():
            uploaded = []
            try:
                for idx, img in enumerate(raw_images):
                    payload = self.api.post("/api/uploads", {
                        "name": img.get("name"),
                        "mime": img.get("mime"),
                        "data": img.get("dataUrl"),
                    }, timeout=60)
                    rel_path = payload.get("path") if isinstance(payload, dict) else None
                    if not rel_path:
                        raise APIError("图片上传未返回有效路径")
                    uploaded.append({
                        "path": str(rel_path),
                        "name": str(payload.get("name") or img.get("name") or "现场图"),
                        "mime": str(img.get("mime") or "image/png"),
                    })
                    if idx < len(msg_attachments):
                        msg_attachments[idx]["path"] = str(rel_path)
            except Exception as exc:
                err_msg = exc.message if isinstance(exc, APIError) else str(exc)

                def fail(m=err_msg):
                    if gen == getattr(self, "_upload_gen", 0):
                        self.s["uploadingImages"] = False
                    self.toast("图片上传失败", m, "fail")
                    if self.session_index(sid) is not None:
                        self.append_to_session(sid, {"type": "notice", "text": "现场图片上传失败：" + m + "。请检查本地服务连接后重试。"})
                    self.notify()

                self.ui(fail)
                return

            def dispatch():
                if gen == getattr(self, "_upload_gen", 0):
                    self.s["uploadingImages"] = False
                if self.session_index(sid) is None:
                    self.notify()
                    return
                ms = self.s.get("modelStatus") or {}
                if ms.get("configured"):
                    self.notify()
                    self.send_model_chat(user_prompt, attachments=uploaded, session_id=sid)
                else:
                    # 未配置模型时严格在原发起会话 sid 执行本地只读视觉诊断流
                    self.notify()
                    self.start_action_run("visual", params={
                        "description": user_prompt,
                        "images": [u["path"] for u in uploaded],
                    }, session_id=sid)

            self.ui(dispatch)

        self.bg(work)

    def execute_slash(self, text):
        raw_name = text[1:].split(" ", 1)[0] if len(text) > 1 else ""
        name = raw_name.strip().lower()
        if name == "probe":
            self.start_action_run("workflow", "probe")
            return
        cmd = command_named(name)
        if not cmd:
            self.append_note(f"未知命令 /{raw_name}。可以试试 /selfcheck、/plan、/auto、/calibrate、/diagnose。")
            return
        run = cmd.get("run")
        if run == "selfcheck":
            self.start_action_run("workflow", "selfcheck")
        elif run == "plan":
            self.start_action_run("workflow", "plan")
        elif run == "auto":
            self.start_action_run("workflow", "auto")
        elif run == "approval":
            self.request_approval()
        elif run == "calibrate":
            self.go_calibration("calibrate")
        elif run == "identify":
            self.go_calibration("identify")
        elif run == "diagnosis":
            self.navigate("diagnosis")
        elif run == "code":
            self.open_code_repair_proactive()
        elif run == "motion":
            self.navigate("motion")
        elif run == "fleet":
            self.navigate("fleet")
        elif run == "reports":
            self.navigate("reports")
        elif run == "kb":
            self.navigate("kb")
        elif run == "safety":
            self.navigate("safety")
        elif run == "connect":
            self.open_connect()
        elif run == "demo":
            self.start_action_run("demo", scenario="camera")
        elif run == "model":
            self.s["sheet"] = "model"
            self.notify()
        else:
            self.append_note(f"未实现的命令 /{name}")

    @Slot('QVariant')
    def handle_intent(self, intent_obj):
        intent_obj = to_py(intent_obj)
        if not isinstance(intent_obj, dict):
            return
        kind = intent_obj.get("kind")
        if kind == "workflow":
            mode = intent_obj.get("mode") or "selfcheck"
            session = self.active_session()
            if intent_obj.get("requiresRobot") and not (session and session.get("robot")):
                self.open_connect(pending_intent=intent_obj)
                return
            self.start_action_run("workflow", mode)
        elif kind == "approval":
            self.request_approval()
        elif kind == "navigate":
            page = intent_obj.get("page")
            if page == "calibration":
                self.go_calibration(intent_obj.get("tab") or "calibrate")
            elif page:
                self.navigate(page)
        elif kind == "inspection":
            if hasattr(self, "start_comprehensive_inspection"):
                self.start_comprehensive_inspection()
            else:
                self.start_action_run("workflow", "selfcheck")
        elif kind == "troubleshoot":
            if hasattr(self, "start_troubleshoot_prompt"):
                self.start_troubleshoot_prompt()
            else:
                self.focus_composer()
        elif kind == "focus_composer":
            self.focus_composer()
        elif kind == "connect":
            self.open_connect()
        elif kind == "code_repair":
            self.open_code_repair_proactive()
            target = str(intent_obj.get("targetPath") or "").strip()
            if target and hasattr(self, "set_code_repair_field"):
                self.set_code_repair_field("targetPath", target)
        elif kind == "demo":
            self.start_action_run("demo", scenario="camera")
        elif kind == "model":
            self.s["sheet"] = "model"
            self.notify()
        elif kind == "cancel":
            self.request_cancel_run()
        elif kind == "chat":
            self.append_note("你好！我是本地诊断助手。\n\n" + SUGGESTION_TEXT)
        else:
            self.append_note(SUGGESTION_TEXT)
