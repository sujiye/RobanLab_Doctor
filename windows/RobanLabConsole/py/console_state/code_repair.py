import os
import re
from urllib.parse import unquote, urlparse
from PySide6.QtCore import Slot
from api import APIError
from .shared import to_py

MAX_CODE_TARGETS = 50
CODE_SCAN_EXTS = {".py", ".yaml", ".yml", ".json", ".launch", ".txt", ".cfg", ".ini", ".sh"}
CODE_SCAN_SKIP_DIRS = {
    ".git", ".svn", ".hg", "__pycache__", "node_modules", ".venv", "venv",
    ".roban-doctor-backups", ".idea", ".vscode",
}
CODE_SCAN_MAX_DEPTH = 5


def _code_clean_path(raw):
    """把拖放/文件对话框传入的 file URL 或普通路径统一成路径字符串。"""
    s = str(raw or "").strip()
    if not s:
        return ""
    if s.startswith("file:"):
        p = ""
        try:
            from PySide6.QtCore import QUrl
            p = QUrl(s).toLocalFile()
        except Exception:
            p = ""
        if not p:
            try:
                parsed = urlparse(s)
                p = unquote(parsed.path or "")
                if re.match(r"^/[A-Za-z]:", p):
                    p = p[1:]
            except Exception:
                p = ""
        s = p
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        s = s[1:-1].strip()
    if not s:
        return ""
    if os.path.exists(s):
        try:
            s = os.path.normpath(s)
        except Exception:
            pass
    return s


def _code_path_key(p):
    s = str(p or "")
    if os.path.isabs(s):
        try:
            return os.path.normcase(os.path.normpath(s))
        except Exception:
            return s
    return s


def _code_split_paths_text(text):
    out = []
    for part in re.split(r"[\r\n;]+", str(text or "")):
        s = part.strip()
        if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
            s = s[1:-1].strip()
        if s:
            out.append(s)
    return out


def _scan_code_dir(root, limit=300):
    """递归收集文件夹下可检查的脚本文件（忽略依赖/缓存/备份目录，收集数量有上限以免卡住界面）。"""
    out = []
    try:
        root_abs = os.path.abspath(root)
    except Exception:
        return out
    stop = False
    for cur, dirs, files in os.walk(root_abs):
        try:
            depth = os.path.relpath(cur, root_abs).count(os.sep)
        except Exception:
            depth = 0
        dirs[:] = sorted(
            d for d in dirs
            if d not in CODE_SCAN_SKIP_DIRS and not d.startswith(".") and depth < CODE_SCAN_MAX_DEPTH
        )
        for name in sorted(files):
            if os.path.splitext(name)[1].lower() in CODE_SCAN_EXTS:
                out.append(os.path.normpath(os.path.join(cur, name)))
                if len(out) >= limit:
                    stop = True
                    break
        if stop:
            break
    return out


def _looks_local_code_path(p):
    s = str(p or "")
    return bool(re.match(r"^[A-Za-z]:[\\/]", s)) or s.startswith("\\\\") or (os.name == "nt" and os.path.exists(s))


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
        targets = [str(p).strip() for p in (cr.get("targets") or []) if str(p or "").strip()]
        tp = str(cr.get("targetPath") or "").strip()
        if not targets and tp:
            targets = [tp]
        cr["targets"] = targets
        cr.update({
            "resolvedMode": "",
            "requestedMode": cr.get("requestedMode") or "auto",
            "robot": None,
            "taskMode": cr.get("taskMode") or "repair",
            "edits": [], "reason": "", "planId": None,
            "preview": None, "apply": None, "rollback": None,
            "inspectResult": None, "actionAnalysis": None, "inspectBatch": [],
            "batchPreviews": [], "batchApplies": [],
            "backups": [], "pendingRollback": None,
            "busy": False, "generating": False, "error": None,
        })
        self.s["sheet"] = "codeRepair"
        self.notify()

    def _code_reset_results(self, cr):
        """目标/模式/机器人变化时作废旧补丁计划、批量结果、备份与在途异步请求。"""
        self._code_repair_gen += 1
        cr.update({
            "resolvedMode": "", "edits": [], "reason": "",
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "inspectResult": None, "actionAnalysis": None, "inspectBatch": [],
            "batchPreviews": [], "batchApplies": [],
            "backups": [], "pendingRollback": None,
            "busy": False, "generating": False, "error": None,
        })

    def _code_targets(self, cr):
        out = []
        for p in (cr.get("targets") or []):
            s = str(p or "").strip()
            if s and s not in out:
                out.append(s)
        if not out:
            tp = str(cr.get("targetPath") or "").strip()
            if tp:
                out.append(tp)
        return out

    def _code_apply_resolved_target(self, cr, old_target, new_target):
        """服务端规范化/解析目标路径后，同步 targetPath 与多文件列表中的对应项。"""
        new_target = str(new_target or "").strip()
        if not new_target or new_target == old_target:
            return
        targets = list(cr.get("targets") or [])
        if not targets and old_target:
            targets = [old_target]
        out = []
        replaced = False
        old_key = _code_path_key(old_target)
        for t in targets:
            if t == old_target or _code_path_key(t) == old_key:
                if new_target not in out:
                    out.append(new_target)
                replaced = True
            elif t not in out:
                out.append(t)
        if not replaced and new_target not in out:
            out.insert(0, new_target)
        cr["targets"] = out
        cr["targetPath"] = new_target
        for it in (cr.get("inspectBatch") or []):
            if isinstance(it, dict) and it.get("requestedPath") == old_target:
                it["targetPath"] = new_target

    @Slot(str, 'QVariant')
    def set_code_repair_field(self, field, value):
        cr = self._code_state()
        target_changed = False
        if field == "targetPath":
            nv = str(value or "")
            prev = str(cr.get("targetPath") or "")
            prev_targets = list(cr.get("targets") or [])
            new_targets = [nv.strip()] if nv.strip() else []
            cr["targetPath"] = nv
            cr["targets"] = new_targets
            target_changed = (nv != prev) or (new_targets != prev_targets)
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
            self._code_reset_results(cr)
        self.notify()

    @Slot('QVariantList')
    def add_code_repair_targets(self, raw_paths):
        """添加一个或多个目标脚本；支持 file URL、本机文件、文件夹（递归收集脚本）与远端路径。"""
        cr = self._code_state()
        if cr.get("busy"):
            self.toast("当前有代码任务进行中", "请等待检查或补丁任务完成后再修改目标列表", "warn")
            return
        items = list(raw_paths or [])
        if not items:
            return
        current = self._code_targets(cr)
        out = list(current)
        keys = {_code_path_key(x) for x in out}
        added = []
        unsupported = []
        empty_dirs = []
        truncated = 0
        candidates = []
        for raw in items:
            p = _code_clean_path(raw)
            if not p:
                continue
            if os.path.isdir(p):
                found = _scan_code_dir(p)
                if not found:
                    empty_dirs.append(p)
                candidates.extend(found)
            elif os.path.isfile(p):
                if os.path.splitext(p)[1].lower() not in CODE_SCAN_EXTS:
                    unsupported.append(os.path.basename(p) or p)
                    continue
                candidates.append(p)
            else:
                # 手动输入的本机路径可能尚未创建，也可能是机器人上的远端 POSIX 路径，交给服务端校验
                candidates.append(p)
        for p in candidates:
            k = _code_path_key(p)
            if k in keys:
                continue
            if len(out) >= MAX_CODE_TARGETS:
                truncated += 1
                continue
            out.append(p)
            keys.add(k)
            added.append(p)
        if not added:
            if unsupported:
                self.toast("不支持的文件类型", "已忽略 " + "、".join(unsupported[:4]) + (" 等" if len(unsupported) > 4 else ""), "warn")
            elif empty_dirs:
                self.toast("文件夹中没有可检查的脚本", empty_dirs[0], "info")
            return
        cr["targets"] = out
        active = str(cr.get("targetPath") or "").strip()
        if not active or active not in out:
            cr["targetPath"] = added[0]
        switched_local = False
        if cr.get("requestedMode") != "local" and any(_looks_local_code_path(p) for p in added):
            # 本机文件的绝对路径不可能在机器人上存在，自动模式/远端模式只会把它当远端路径而失败
            cr["requestedMode"] = "local"
            cr["robot"] = None
            switched_local = True
        self._code_reset_results(cr)
        self.notify()
        if unsupported:
            self.toast("已忽略不支持的文件", "、".join(unsupported[:4]) + (" 等" if len(unsupported) > 4 else ""), "warn")
        if truncated > 0:
            self.toast("目标数量已达上限", f"最多同时检查 {MAX_CODE_TARGETS} 个文件，已忽略其余 {truncated} 个", "warn")
        if empty_dirs and not unsupported and truncated == 0:
            self.toast("部分文件夹没有可检查的脚本", empty_dirs[0], "info")
        if switched_local:
            self.toast("已切换到本地模式", "检测到本机文件，已自动切换为「本地」模式；机器人远端脚本请手动输入路径", "info")

    @Slot(str)
    def add_code_repair_paths_text(self, text):
        """解析手动输入/粘贴的多行路径文本（每行一个，亦可用分号分隔）并加入目标列表。"""
        paths = _code_split_paths_text(text)
        if paths:
            self.add_code_repair_targets(paths)

    @Slot(str)
    def remove_code_repair_target(self, raw_path):
        cr = self._code_state()
        if cr.get("busy"):
            self.toast("当前有代码任务进行中", "请等待检查或补丁任务完成后再修改目标列表", "warn")
            return
        p = _code_clean_path(raw_path)
        if not p:
            return
        key = _code_path_key(p)
        targets = self._code_targets(cr)
        kept = [x for x in targets if _code_path_key(x) != key]
        if len(kept) == len(targets):
            return
        cr["targets"] = kept
        if _code_path_key(str(cr.get("targetPath") or "")) == key or str(cr.get("targetPath") or "") not in kept:
            cr["targetPath"] = kept[0] if kept else ""
        self._code_reset_results(cr)
        self.notify()

    @Slot()
    def clear_code_repair_targets(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        cr["targets"] = []
        cr["targetPath"] = ""
        self._code_reset_results(cr)
        self.notify()

    @Slot(str)
    def select_code_repair_target(self, raw_path):
        """切换当前目标脚本；保留批量检查/补丁结果，并按该文件已有检查结果恢复详情。"""
        cr = self._code_state()
        if cr.get("busy"):
            return
        p = _code_clean_path(raw_path)
        if not p:
            return
        key = _code_path_key(p)
        targets = self._code_targets(cr)
        chosen = None
        for t in targets:
            if _code_path_key(t) == key:
                chosen = t
                break
        if chosen is None or str(cr.get("targetPath") or "") == chosen:
            return
        self._code_repair_gen += 1
        cr["targets"] = targets
        cr["targetPath"] = chosen
        cr.update({
            "resolvedMode": "", "edits": [], "reason": "",
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "pendingRollback": None, "busy": False, "generating": False, "error": None,
            "inspectResult": None, "actionAnalysis": None, "backups": [],
        })
        item = self._code_inspect_item_for(chosen)
        if item is not None:
            cr["resolvedMode"] = str(item.get("mode") or "")
            cr["actionAnalysis"] = item.get("actionAnalysis")
            cr["inspectResult"] = self._slim_inspection_from_item(item)
        else:
            for it in (cr.get("batchPreviews") or []):
                if isinstance(it, dict) and _code_path_key(it.get("requestedPath") or it.get("targetPath")) == key:
                    if it.get("mode"):
                        cr["resolvedMode"] = str(it.get("mode") or "")
                    break
        self.notify()
        self.load_code_backups()

    def _code_inspect_item_for(self, path):
        cr = self._code_state()
        key = _code_path_key(path)
        for it in (cr.get("inspectBatch") or []):
            if isinstance(it, dict) and (
                _code_path_key(it.get("requestedPath")) == key or _code_path_key(it.get("targetPath")) == key
            ):
                return it
        return None

    @staticmethod
    def _slim_inspection_from_item(item):
        return {
            "targetPath": item.get("targetPath") or item.get("requestedPath") or "",
            "mode": item.get("mode") or "",
            "syntax": item.get("syntax"),
            "summary": {
                "status": item.get("status") or "",
                "blockingCount": item.get("blockingCount") or 0,
                "warningCount": item.get("warningCount") or 0,
                "totalFindings": item.get("totalFindings") or 0,
                "involvesMotion": item.get("involvesMotion") is True,
            },
            "findings": item.get("findings") or [],
            "actionAnalysis": item.get("actionAnalysis"),
        }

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
            "targetPath": target, "targets": [target], "resolvedMode": "", "requestedMode": req_mode, "robot": robot,
            "taskMode": task_mode, "instruction": instruction, "edits": edits,
            "reason": str(proposal.get("reason") or ""), "planId": None,
            "preview": None, "apply": None, "rollback": None,
            "inspectResult": None, "actionAnalysis": None, "inspectBatch": [],
            "batchPreviews": [], "batchApplies": [],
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

    def _code_inspect_call(self, target, req_mode, req_robot):
        body = {"targetPath": target, "mode": req_mode}
        if req_robot:
            body["robot"] = req_robot

        def call(sid):
            req = dict(body)
            req["sessionId"] = sid
            return self.api.post("/api/code/inspect", req, timeout=120)

        return self._code_with_session(call)

    @staticmethod
    def _code_inspect_error_item(target, message):
        return {
            "requestedPath": target, "targetPath": target, "state": "error", "mode": "",
            "status": "", "blockingCount": 0, "warningCount": 0, "totalFindings": 0,
            "involvesMotion": False, "syntax": None, "findings": [], "actionAnalysis": None,
            "error": str(message or "检查失败"),
        }

    @staticmethod
    def _code_inspect_batch_item(requested, insp):
        insp = insp if isinstance(insp, dict) else {}
        summary = insp.get("summary") if isinstance(insp.get("summary"), dict) else {}
        syn = insp.get("syntax") if isinstance(insp.get("syntax"), dict) else {}
        findings = insp.get("findings") if isinstance(insp.get("findings"), list) else []
        slim_findings = []
        for f in findings[:30]:
            if not isinstance(f, dict):
                continue
            slim_findings.append({
                "severity": str(f.get("severity") or ""),
                "line": f.get("line"),
                "ruleId": str(f.get("ruleId") or ""),
                "jointId": f.get("jointId"),
                "message": str(f.get("message") or ""),
            })

        def _int(v):
            try:
                return int(v or 0)
            except Exception:
                return 0

        return {
            "requestedPath": requested,
            "targetPath": str(insp.get("targetPath") or requested),
            "state": "done" if insp else "error",
            "mode": str(insp.get("mode") or ""),
            "status": str(summary.get("status") or ""),
            "blockingCount": _int(summary.get("blockingCount")),
            "warningCount": _int(summary.get("warningCount")),
            "totalFindings": _int(summary.get("totalFindings")) if summary.get("totalFindings") is not None else len(findings),
            "involvesMotion": summary.get("involvesMotion") is True,
            "syntax": {
                "ok": syn.get("ok"), "message": syn.get("message"),
                "errorType": syn.get("errorType"), "line": syn.get("line"),
            } if syn else None,
            "findings": slim_findings,
            "actionAnalysis": insp.get("actionAnalysis"),
            "error": None if insp else "服务端未返回检查结果",
        }

    @Slot()
    def inspect_code_target(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        target = str(cr.get("targetPath") or "").strip()
        if not target:
            cr["error"] = "请先添加目标脚本：可浏览选择、拖入文件，或手动输入路径。"
            self.notify()
            return
        targets = self._code_targets(cr)
        if len(targets) > 1:
            self._inspect_code_targets_batch(cr, targets)
            return
        gen = self._code_repair_gen
        req_mode = cr.get("requestedMode") or "auto"
        req_robot = cr.get("robot") or None
        cr.update({"busy": True, "error": None, "inspectResult": None, "actionAnalysis": None, "inspectBatch": []})
        self.notify()

        def work():
            try:
                payload = self._code_inspect_call(target, req_mode, req_robot)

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
                        cur["actionAnalysis"] = insp.get("actionAnalysis")
                        cur["inspectBatch"] = [self._code_inspect_batch_item(target, insp)]
                        if insp.get("targetPath"):
                            self._code_apply_resolved_target(cur, target, insp["targetPath"])
                    self.notify()
                    self.load_code_backups()

                self.ui(done)
            except APIError as e:
                def fail(err=e.message):
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["error"] = err
                    cur["inspectBatch"] = [self._code_inspect_error_item(target, err)]
                    self.notify()
                self.ui(fail)
            except Exception as e:
                err_msg = str(e)

                def fail2():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["error"] = err_msg
                    cur["inspectBatch"] = [self._code_inspect_error_item(target, err_msg)]
                    self.notify()
                self.ui(fail2)

        self.bg(work)

    def _inspect_code_targets_batch(self, cr, targets):
        gen = self._code_repair_gen
        req_mode = cr.get("requestedMode") or "auto"
        req_robot = cr.get("robot") or None
        pending = []
        for t in targets:
            item = self._code_inspect_error_item(t, "")
            item.update({"state": "pending", "error": None})
            pending.append(item)
        cr.update({
            "busy": True, "error": None, "inspectResult": None, "actionAnalysis": None,
            "inspectBatch": [dict(x) for x in pending],
        })
        self.notify()

        def work():
            results = [dict(x) for x in pending]
            for idx, target in enumerate(targets):
                if gen != self._code_repair_gen:
                    return
                try:
                    payload = self._code_inspect_call(target, req_mode, req_robot)
                    insp = (payload.get("inspection") or payload.get("inspect")) if isinstance(payload, dict) else None
                    item = self._code_inspect_batch_item(target, insp) if isinstance(insp, dict) else self._code_inspect_error_item(target, "服务端未返回检查结果")
                except APIError as e:
                    item = self._code_inspect_error_item(target, e.message)
                except Exception as e:
                    item = self._code_inspect_error_item(target, str(e))
                results[idx] = item

                def progress(i=idx, it=item, snapshot=list(results)):
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["inspectBatch"] = [dict(x) for x in snapshot]
                    self.notify()

                self.ui(progress)

            def finish():
                if gen != self._code_repair_gen:
                    return
                cur = self._code_state()
                cur["busy"] = False
                cur["inspectBatch"] = [dict(x) for x in results]
                active = str(cur.get("targetPath") or "").strip()
                chosen = None
                for it in results:
                    if it.get("requestedPath") == active or it.get("targetPath") == active:
                        chosen = it
                        break
                if chosen is None and results:
                    chosen = results[0]
                if chosen is not None:
                    cur["inspectResult"] = self._slim_inspection_from_item(chosen)
                    cur["actionAnalysis"] = chosen.get("actionAnalysis")
                    if chosen.get("mode"):
                        cur["resolvedMode"] = chosen["mode"]
                self.notify()
                self.load_code_backups()

            self.ui(finish)

        self.bg(work)

    @Slot()
    def generate_code_fix(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        target = str(cr.get("targetPath") or "").strip()
        if not target:
            cr["error"] = "请先添加目标脚本：可浏览选择、拖入文件，或手动输入路径。"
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
        targets = self._code_targets(cr)
        if len(targets) > 1:
            self._generate_code_fix_batch(cr, targets, task_mode, instruction, req_mode, req_robot)
            return
        cr.update({
            "busy": True, "generating": True, "error": None,
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "pendingRollback": None, "batchPreviews": [], "batchApplies": [],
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
                            self._code_apply_resolved_target(cur, target, preview["targetPath"])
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

    def _code_batch_preview_item(self, target, task_mode, payload):
        payload = payload if isinstance(payload, dict) else {}
        fixer = payload.get("fixer") if isinstance(payload.get("fixer"), dict) else {}
        proposed = fixer.get("proposedPatch") if isinstance(fixer.get("proposedPatch"), dict) else {}
        preview = proposed.get("preview") if isinstance(proposed.get("preview"), dict) else (
            payload.get("preview") if isinstance(payload.get("preview"), dict) else None
        )
        edits = proposed.get("edits") if isinstance(proposed.get("edits"), list) else (
            fixer.get("edits") if isinstance(fixer.get("edits"), list) else None
        )
        reason_text = proposed.get("reason") or fixer.get("summary") or fixer.get("reason") or ""
        item = {
            "requestedPath": target,
            "targetPath": str((preview or {}).get("targetPath") or target),
            "state": "done" if preview else "error",
            "taskMode": task_mode,
            "planId": payload.get("planId") if preview else None,
            "preview": preview,
            "edits": edits if isinstance(edits, list) else [],
            "reason": str(reason_text or ""),
            "mode": str((preview or {}).get("mode") or ""),
            "error": None,
        }
        if not preview:
            item["error"] = str(fixer.get("message") or fixer.get("summary") or fixer.get("reason") or "模型未生成可应用的补丁。")
        return item

    def _generate_code_fix_batch(self, cr, targets, task_mode, instruction, req_mode, req_robot):
        gen = self._code_repair_gen
        pending = []
        for t in targets:
            pending.append({
                "requestedPath": t, "targetPath": t, "state": "pending", "taskMode": task_mode,
                "planId": None, "preview": None, "edits": [], "reason": "", "mode": "", "error": None,
            })
        cr.update({
            "busy": True, "generating": True, "error": None,
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "edits": [], "reason": "", "pendingRollback": None,
            "batchPreviews": [dict(x) for x in pending], "batchApplies": [],
        })
        self.notify()

        def work():
            results = [dict(x) for x in pending]
            for idx, target in enumerate(targets):
                if gen != self._code_repair_gen:
                    return
                try:
                    base_body = {"targetPath": target, "mode": req_mode}
                    if req_robot:
                        base_body["robot"] = req_robot
                    # repair 模式：每个文件都必须先做同会话诊断，再生成补丁
                    if task_mode == "repair":
                        diag_body = dict(base_body)
                        if instruction:
                            diag_body["symptom"] = instruction

                        def call_diag(sid, req_body=dict(diag_body)):
                            req = dict(req_body)
                            req["sessionId"] = sid
                            return self.api.post("/api/code/diagnose", req, timeout=180)

                        self._code_with_session(call_diag)
                    body = dict(base_body)
                    body["taskMode"] = task_mode
                    if instruction:
                        body["instruction"] = instruction

                    def call(sid, req_body=dict(body)):
                        req = dict(req_body)
                        req["sessionId"] = sid
                        return self.api.post("/api/code/generate-fix", req, timeout=180)

                    payload = self._code_with_session(call)
                    item = self._code_batch_preview_item(target, task_mode, payload)
                except APIError as e:
                    item = dict(pending[idx])
                    item.update({"state": "error", "error": e.message})
                except Exception as e:
                    item = dict(pending[idx])
                    item.update({"state": "error", "error": str(e)})
                results[idx] = item

                def progress(i=idx, it=item, snapshot=list(results)):
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["batchPreviews"] = [dict(x) for x in snapshot]
                    self.notify()

                self.ui(progress)

            def finish():
                if gen != self._code_repair_gen:
                    return
                cur = self._code_state()
                cur["busy"] = False
                cur["generating"] = False
                cur["batchPreviews"] = [dict(x) for x in results]
                active = str(cur.get("targetPath") or "").strip()
                for it in results:
                    if it.get("requestedPath") == active or it.get("targetPath") == active:
                        if it.get("mode"):
                            cur["resolvedMode"] = it["mode"]
                        break
                done_n = sum(1 for x in results if x.get("state") == "done")
                ok_n = sum(1 for x in results if x.get("state") == "done" and isinstance(x.get("preview"), dict) and x["preview"].get("canApply") is True)
                err_n = sum(1 for x in results if x.get("state") == "error")
                self.notify()
                self.load_code_backups()
                if err_n:
                    self.toast("多文件补丁预览完成", f"成功 {done_n} 个 · 失败 {err_n} 个 · 通过预检可写入 {ok_n} 个", "ok" if done_n else "fail")
                else:
                    self.toast("多文件补丁预览完成", f"共 {done_n} 个文件 · 通过预检可写入 {ok_n} 个", "ok")

            self.ui(finish)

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
                            self._code_apply_resolved_target(cur, target, preview["targetPath"])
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
        batch = cr.get("batchPreviews") or []
        if isinstance(batch, list) and len(batch) > 0:
            self._apply_code_repair_batch(cr, batch)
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
                            self._code_apply_resolved_target(cur, str(cur.get("targetPath") or ""), apply["targetPath"])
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

    def _code_batch_progress(self, field, results, gen):
        if gen != self._code_repair_gen:
            return
        cur = self._code_state()
        cur[field] = [dict(x) for x in results]
        self.notify()

    def _apply_code_repair_batch(self, cr, batch):
        applicable = [
            it for it in batch
            if isinstance(it, dict) and it.get("state") == "done" and it.get("planId")
            and isinstance(it.get("preview"), dict) and it["preview"].get("canApply") is True
        ]
        if not applicable:
            cr["error"] = "当前没有通过预检、可写入的补丁。请重新生成补丁或修正失败文件。"
            self.notify()
            return
        gen = self._code_repair_gen
        cr["busy"] = True
        cr["error"] = None
        cr["pendingRollback"] = None
        cr["batchApplies"] = []
        self.notify()

        def work():
            results = []
            for it in batch:
                if gen != self._code_repair_gen:
                    return
                prev = it.get("preview") if isinstance(it.get("preview"), dict) else None
                target = it.get("targetPath") or it.get("requestedPath") or ""
                base = {
                    "requestedPath": it.get("requestedPath") or target,
                    "targetPath": target,
                    "taskMode": it.get("taskMode") or "",
                    "state": "pending", "error": None, "apply": None,
                    "reason": it.get("reason") or "",
                }
                if it.get("state") != "done" or prev is None or prev.get("canApply") is not True or not it.get("planId"):
                    if it.get("state") != "done":
                        err = it.get("error") or "未生成补丁，已跳过写入"
                    elif prev is not None and prev.get("canApply") is not True:
                        err = "补丁未通过预检，已跳过写入"
                    else:
                        err = "缺少可写入的补丁计划，已跳过写入"
                    base.update({"state": "skipped", "error": err})
                    results.append(base)
                    self.ui(lambda rs=list(results): self._code_batch_progress("batchApplies", rs, gen))
                    continue
                def call(sid, pid=it.get("planId"), bh=prev.get("baseHash")):
                    return self.api.post("/api/code/apply", {
                        "sessionId": sid, "planId": pid,
                        "expectedBaseHash": bh, "confirm": True,
                    }, timeout=120)
                try:
                    payload = self._code_with_session(call)
                    apply_data = payload.get("apply") if isinstance(payload, dict) else None
                    base.update({"state": "done", "apply": apply_data, "error": None})
                    if isinstance(apply_data, dict) and apply_data.get("targetPath"):
                        base["targetPath"] = apply_data["targetPath"]
                except APIError as e:
                    base.update({"state": "error", "error": e.message})
                except Exception as e:
                    base.update({"state": "error", "error": str(e)})
                results.append(base)
                self.ui(lambda rs=list(results): self._code_batch_progress("batchApplies", rs, gen))

            def finish():
                if gen != self._code_repair_gen:
                    return
                cur = self._code_state()
                cur["busy"] = False
                cur["batchApplies"] = [dict(x) for x in results]
                cur["batchPreviews"] = []
                cur["planId"] = None
                cur["preview"] = None
                cur["apply"] = None
                cur["rollback"] = None
                ok_n = sum(1 for x in results if x.get("state") == "done")
                err_n = sum(1 for x in results if x.get("state") == "error")
                skip_n = sum(1 for x in results if x.get("state") == "skipped")
                self.notify()
                self.load_code_backups()
                try:
                    self.load_reports(True)
                except Exception:
                    pass
                tone = "ok" if err_n == 0 and skip_n == 0 else ("warn" if ok_n > 0 else "fail")
                self.toast("多文件补丁写入完成", f"成功 {ok_n} 个 · 失败 {err_n} 个 · 跳过 {skip_n} 个", tone)

            self.ui(finish)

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
