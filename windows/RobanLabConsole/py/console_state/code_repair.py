import os
from PySide6.QtCore import Slot
from api import APIError
from .shared import to_py


class CodeRepairMixin:
    def _code_state(self):
        cr = self.s.get("codeRepair")
        if not isinstance(cr, dict):
            cr = self._empty_code_repair()
            self.s["codeRepair"] = cr
        return cr

    def _code_with_session(self, fn):
        """执行依赖服务端会话的代码修复请求；仅当 404 来自会话过期时重建并重试一次。"""
        session = self.active_session()
        if not session:
            raise APIError("本地会话不存在")
        sid = session["id"]
        server_id = self._ensure_server_session_ready(sid)
        try:
            return fn(server_id)
        except APIError as e:
            if e.status == 404 and not e.code:
                idx = self.session_index(sid)
                if idx is not None:
                    self.s["sessions"][idx]["serverId"] = None
                    self.s["sessions"][idx]["serverConnectKey"] = None
                server_id = self._ensure_server_session_ready(sid)
                return fn(server_id)
            raise

    def _code_fail(self, gen, message):
        if gen != self._code_repair_gen:
            return
        cr = self._code_state()
        cr["busy"] = False
        cr["generating"] = False
        cr["error"] = message
        self.notify()

    @Slot()
    def open_code_repair_proactive(self):
        """主动打开代码检查、故障修复与按需求修改面板（默认跟随当前主设备）。"""
        self._code_repair_gen += 1
        cr = self._code_state()
        cr.update({
            "resolvedMode": "",
            "requestedMode": cr.get("requestedMode") or "auto",
            "robot": None,
            "taskMode": cr.get("taskMode") or "repair",
            "edits": [], "reason": "", "planId": None,
            "preview": None, "apply": None, "rollback": None,
            "inspectResult": None, "actionAnalysis": None,
            "backups": [], "pendingRollback": None,
            "busy": False, "generating": False, "error": None,
        })
        self.s["sheet"] = "codeRepair"
        self.notify()

    @Slot(str, 'QVariant')
    def set_code_repair_field(self, field, value):
        cr = self._code_state()
        target_changed = False
        if field == "targetPath":
            nv = str(value or "")
            target_changed = nv != str(cr.get("targetPath") or "")
            cr["targetPath"] = nv
        elif field == "requestedMode":
            v = str(value or "auto")
            nv = v if v in ("auto", "local", "remote") else "auto"
            prev_robot = cr.get("robot") or None
            next_robot = None if nv == "local" else prev_robot
            target_changed = (nv != str(cr.get("requestedMode") or "auto")) or (next_robot != prev_robot)
            cr["requestedMode"] = nv
            cr["robot"] = next_robot
        elif field == "robot":
            v = str(value or "").strip()
            nv = v or None
            target_changed = nv != (cr.get("robot") or None)
            cr["robot"] = nv
        elif field == "taskMode":
            cr["taskMode"] = "modify" if str(value or "") == "modify" else "repair"
        elif field == "instruction":
            cr["instruction"] = str(value or "")
        else:
            return
        if target_changed:
            # 切换目标路径/模式/机器人时立即作废旧补丁计划、备份和在途异步请求
            self._code_repair_gen += 1
            cr.update({
                "resolvedMode": "", "edits": [], "reason": "",
                "planId": None, "preview": None, "apply": None, "rollback": None,
                "inspectResult": None, "actionAnalysis": None,
                "backups": [], "pendingRollback": None,
                "busy": False, "generating": False, "error": None,
            })
        self.notify()

    @Slot('QVariant')
    def open_code_repair(self, proposal):
        proposal = to_py(proposal)
        if not isinstance(proposal, dict):
            return
        params = proposal.get("params") if isinstance(proposal.get("params"), dict) else {}
        target = str(proposal.get("targetPath") or params.get("targetPath") or "").strip()
        if not target:
            self.toast("缺少目标脚本路径", "模型动作卡没有给出 targetPath，无法预览补丁", "warn")
            return
        edits = []
        raw_edits = proposal.get("edits") if proposal.get("edits") is not None else params.get("edits")
        if isinstance(raw_edits, (list, tuple)):
            for e in raw_edits[:12]:
                if isinstance(e, dict) and isinstance(e.get("oldText"), str) and isinstance(e.get("newText"), str):
                    item = {"oldText": e.get("oldText"), "newText": e.get("newText")}
                    if isinstance(e.get("replaceAll"), bool):
                        item["replaceAll"] = e.get("replaceAll")
                    edits.append(item)
        elif raw_edits is not None and hasattr(raw_edits, "__len__") and not isinstance(raw_edits, (str, dict)):
            for e in list(raw_edits)[:12]:
                if isinstance(e, dict) and isinstance(e.get("oldText"), str) and isinstance(e.get("newText"), str):
                    item = {"oldText": e.get("oldText"), "newText": e.get("newText")}
                    if isinstance(e.get("replaceAll"), bool):
                        item["replaceAll"] = e.get("replaceAll")
                    edits.append(item)
        req_mode = proposal.get("mode") or params.get("mode") or "auto"
        if req_mode not in ("auto", "local", "remote"):
            req_mode = "auto"
        robot = str(proposal.get("robot") or params.get("robot") or "").strip() or None
        task_mode = "modify" if (proposal.get("taskMode") or params.get("taskMode")) == "modify" else "repair"
        instruction = str(proposal.get("instruction") or params.get("instruction") or "")
        self._code_repair_gen += 1
        cr = self._code_state()
        cr.update({
            "targetPath": target, "resolvedMode": "", "requestedMode": req_mode, "robot": robot,
            "taskMode": task_mode, "instruction": instruction, "edits": edits,
            "reason": str(proposal.get("reason") or ""), "planId": None,
            "preview": None, "apply": None, "rollback": None,
            "inspectResult": None, "actionAnalysis": None,
            "backups": [], "pendingRollback": None,
            "busy": False, "generating": False, "error": None,
        })
        self.s["sheet"] = "codeRepair"
        if not edits:
            cr["error"] = "模型没有给出具体替换内容（edits）。可先点击「只读检查」或填写修改需求后点击「生成补丁预览」。"
            self.notify()
            return
        self.notify()
        self._run_code_preview_async()

    @Slot()
    def inspect_code_target(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        target = str(cr.get("targetPath") or "").strip()
        if not target:
            cr["error"] = "请先填写目标脚本路径。"
            self.notify()
            return
        gen = self._code_repair_gen
        req_mode = cr.get("requestedMode") or "auto"
        req_robot = cr.get("robot") or None
        cr.update({"busy": True, "error": None, "inspectResult": None, "actionAnalysis": None})
        self.notify()

        def work():
            try:
                body = {"targetPath": target, "mode": req_mode}
                if req_robot:
                    body["robot"] = req_robot

                def call(sid):
                    req = dict(body)
                    req["sessionId"] = sid
                    return self.api.post("/api/code/inspect", req, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    insp = (payload.get("inspection") or payload.get("inspect")) if isinstance(payload, dict) else None
                    cur["inspectResult"] = insp
                    if isinstance(insp, dict):
                        if insp.get("mode"):
                            cur["resolvedMode"] = insp["mode"]
                        if insp.get("targetPath"):
                            cur["targetPath"] = insp["targetPath"]
                        cur["actionAnalysis"] = insp.get("actionAnalysis")
                    self.notify()
                    self.load_code_backups()

                self.ui(done)
            except APIError as e:
                self.ui(lambda err=e.message, g=gen: self._code_fail(g, err))
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    @Slot()
    def generate_code_fix(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        target = str(cr.get("targetPath") or "").strip()
        if not target:
            cr["error"] = "请先填写目标脚本路径。"
            self.notify()
            return
        task_mode = "modify" if cr.get("taskMode") == "modify" else "repair"
        instruction = str(cr.get("instruction") or "").strip()
        if task_mode == "modify" and not instruction:
            cr["error"] = "按需求修改模式下请填写具体修改需求。"
            self.notify()
            return
        gen = self._code_repair_gen
        req_mode = cr.get("requestedMode") or "auto"
        req_robot = cr.get("robot") or None
        cr.update({
            "busy": True, "generating": True, "error": None,
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "pendingRollback": None,
        })
        self.notify()

        def work():
            try:
                base_body = {
                    "targetPath": target,
                    "mode": req_mode,
                }
                if req_robot:
                    base_body["robot"] = req_robot

                # repair 模式：服务端强制要求同会话、同目标、同版本的 /api/code/diagnose 前置诊断
                if task_mode == "repair":
                    diag_body = dict(base_body)
                    if instruction:
                        diag_body["symptom"] = instruction

                    def call_diag(sid):
                        req = dict(diag_body)
                        req["sessionId"] = sid
                        return self.api.post("/api/code/diagnose", req, timeout=180)

                    self._code_with_session(call_diag)

                body = dict(base_body)
                body["taskMode"] = task_mode
                if instruction:
                    body["instruction"] = instruction

                def call(sid):
                    req = dict(body)
                    req["sessionId"] = sid
                    return self.api.post("/api/code/generate-fix", req, timeout=180)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["generating"] = False
                    cur["planId"] = payload.get("planId") if isinstance(payload, dict) else None
                    fixer = payload.get("fixer") if isinstance(payload, dict) and isinstance(payload.get("fixer"), dict) else {}
                    proposed = fixer.get("proposedPatch") if isinstance(fixer.get("proposedPatch"), dict) else {}
                    preview = proposed.get("preview") if isinstance(proposed.get("preview"), dict) else (
                        payload.get("preview") if isinstance(payload, dict) and isinstance(payload.get("preview"), dict) else None
                    )
                    cur["preview"] = preview
                    edits = proposed.get("edits") if isinstance(proposed.get("edits"), list) else (
                        fixer.get("edits") if isinstance(fixer.get("edits"), list) else None
                    )
                    if isinstance(edits, list):
                        cur["edits"] = edits
                    reason_text = proposed.get("reason") or fixer.get("summary") or fixer.get("reason") or ""
                    if reason_text:
                        cur["reason"] = str(reason_text)
                    insp_in_fixer = fixer.get("inspection") if isinstance(fixer.get("inspection"), dict) else {}
                    if isinstance(preview, dict):
                        if preview.get("mode"):
                            cur["resolvedMode"] = preview["mode"]
                        if preview.get("targetPath"):
                            cur["targetPath"] = preview["targetPath"]
                        if preview.get("actionAnalysis"):
                            cur["actionAnalysis"] = preview["actionAnalysis"]
                    elif insp_in_fixer.get("actionAnalysis"):
                        cur["actionAnalysis"] = insp_in_fixer["actionAnalysis"]
                    if not preview:
                        msg = fixer.get("message") or fixer.get("summary") or fixer.get("reason") or "模型未生成可应用的补丁。"
                        cur["error"] = str(msg)
                    self.notify()
                    self.load_code_backups()

                self.ui(done)
            except APIError as e:
                self.ui(lambda err=e.message, g=gen: self._code_fail(g, err))
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    @Slot()
    def run_code_preview(self):
        if self._code_state().get("busy"):
            return
        self._run_code_preview_async()

    def _run_code_preview_async(self):
        cr = self._code_state()
        if cr.get("busy") or not cr.get("targetPath"):
            return
        edits = list(cr.get("edits") or [])
        if not edits:
            cr["error"] = "没有可预览的替换内容（edits）。"
            self.notify()
            return
        gen = self._code_repair_gen
        target = str(cr.get("targetPath") or "")
        reason = str(cr.get("reason") or "")
        req_mode = cr.get("requestedMode") or "auto"
        req_robot = cr.get("robot") or None
        cr.update({"busy": True, "error": None, "planId": None, "preview": None,
                   "apply": None, "rollback": None, "pendingRollback": None})
        self.notify()

        def work():
            try:
                body = {"targetPath": target, "mode": req_mode, "edits": edits}
                if req_robot:
                    body["robot"] = req_robot
                if reason:
                    body["reason"] = reason

                def call(sid):
                    req = dict(body)
                    req["sessionId"] = sid
                    return self.api.post("/api/code/preview", req, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["planId"] = payload.get("planId") if isinstance(payload, dict) else None
                    preview = payload.get("preview") if isinstance(payload, dict) else None
                    cur["preview"] = preview
                    if isinstance(preview, dict):
                        if preview.get("mode"):
                            cur["resolvedMode"] = preview["mode"]
                        if preview.get("targetPath"):
                            cur["targetPath"] = preview["targetPath"]
                        if preview.get("actionAnalysis"):
                            cur["actionAnalysis"] = preview["actionAnalysis"]
                    self.notify()
                    self.load_code_backups()

                self.ui(done)
            except APIError as e:
                self.ui(lambda err=e.message, g=gen: self._code_fail(g, err))
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    @Slot()
    def apply_code_repair(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        preview = cr.get("preview") or {}
        plan_id = cr.get("planId")
        if not isinstance(preview, dict) or not plan_id:
            cr["error"] = "没有有效的补丁预览计划，请先重新预览。"
            self.notify()
            return
        if preview.get("canApply") is not True:
            cr["error"] = "当前补丁未通过预检，服务端会拒绝写入。"
            self.notify()
            return
        gen = self._code_repair_gen
        base_hash = preview.get("baseHash")
        cr["busy"] = True
        cr["error"] = None
        cr["pendingRollback"] = None
        self.notify()

        def work():
            try:
                def call(sid):
                    return self.api.post("/api/code/apply", {
                        "sessionId": sid, "planId": plan_id,
                        "expectedBaseHash": base_hash, "confirm": True,
                    }, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    apply = payload.get("apply") if isinstance(payload, dict) else None
                    cur["apply"] = apply
                    cur["planId"] = None
                    cur["preview"] = None
                    cur["rollback"] = None
                    if isinstance(apply, dict):
                        if apply.get("targetPath"):
                            cur["targetPath"] = apply["targetPath"]
                        if apply.get("mode"):
                            cur["resolvedMode"] = apply["mode"]
                        vs = apply.get("verificationStatus")
                        if vs == "static_verified":
                            self.toast("补丁已写入", "静态复测通过；不会自动运行脚本，请现场验证后再运行", "ok")
                        elif vs == "partial_motion_unverified":
                            self.toast("补丁已写入", "静态复测通过，但脚本涉及运动；不会自动运行", "warn")
                        elif vs == "static_failed":
                            self.toast("补丁已写入但复测未通过",
                                       "已自动回滚" if apply.get("autoRolledBack") is True else "请检查结果并决定是否回滚", "fail")
                        else:
                            self.toast("补丁已写入", str(apply.get("status") or ""), "ok")
                    else:
                        self.toast("补丁已写入", "", "ok")
                    self.notify()
                    self.load_code_backups()
                    self.load_reports(True)

                self.ui(done)
            except APIError as e:
                def fail(err=e, g=gen):
                    if g != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["error"] = err.message
                    if err.code == "CLIENT_TIMEOUT":
                        cur["planId"] = None
                        cur["preview"] = None
                        self.toast("写入请求超时", "服务端可能已完成写入；请刷新备份确认，不要重复提交", "warn")
                        self.notify()
                        self.load_code_backups()
                        self.load_reports(True)
                    else:
                        self.toast("写入失败", err.message, "fail")
                        self.notify()
                self.ui(fail)
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    @Slot()
    def load_code_backups(self):
        cr = self._code_state()
        target = str(cr.get("targetPath") or "")
        if not target:
            return
        gen = self._code_repair_gen
        req_robot = cr.get("robot") or None

        def work():
            try:
                def call(sid):
                    query = {"sessionId": sid, "targetPath": target}
                    if req_robot:
                        query["robot"] = req_robot
                    return self.api.get("/api/code/backups", query, timeout=30)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    if cur.get("targetPath") == target and (cur.get("robot") or None) == req_robot:
                        cur["backups"] = payload.get("backups") or [] if isinstance(payload, dict) else []
                        self.notify()

                self.ui(done)
            except Exception:
                pass

        self.bg(work)

    @Slot('QVariant')
    def request_code_rollback(self, backup):
        backup = to_py(backup)
        if not isinstance(backup, dict):
            return
        cr = self._code_state()
        cr["pendingRollback"] = backup
        cr["error"] = None
        self.notify()

    @Slot()
    def cancel_code_rollback(self):
        cr = self._code_state()
        cr["pendingRollback"] = None
        self.notify()

    @Slot()
    def confirm_code_rollback(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        backup = cr.get("pendingRollback") or {}
        if not isinstance(backup, dict):
            return
        backup_path = str(backup.get("backupPath") or "")
        target = str(backup.get("targetPath") or cr.get("targetPath") or "")
        if not backup_path or not target:
            cr["error"] = "备份记录缺少路径，无法回滚。"
            self.notify()
            return
        mode = backup.get("mode") or cr.get("resolvedMode") or cr.get("requestedMode") or None
        robot = backup.get("robotAlias") or cr.get("robot") or None
        gen = self._code_repair_gen
        cr["busy"] = True
        cr["error"] = None
        self.notify()

        def work():
            try:
                def call(sid):
                    body = {"sessionId": sid, "targetPath": target, "backupPath": backup_path, "confirm": True}
                    if mode and mode != "auto":
                        body["mode"] = mode
                    if robot:
                        body["robot"] = robot
                    return self.api.post("/api/code/rollback", body, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["rollback"] = payload.get("rollback") if isinstance(payload, dict) else None
                    cur["pendingRollback"] = None
                    cur["apply"] = None
                    cur["preview"] = None
                    cur["planId"] = None
                    self.toast("已回滚到备份", os.path.basename(backup_path) or backup_path, "ok")
                    self.notify()
                    self.load_code_backups()
                    self.load_reports(True)

                self.ui(done)
            except APIError as e:
                def fail(err=e, g=gen):
                    if g != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["error"] = err.message
                    self.toast("回滚失败", err.message, "fail")
                    self.notify()
                self.ui(fail)
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)
