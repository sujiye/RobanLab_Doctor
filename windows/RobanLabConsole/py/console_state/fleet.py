import json
import os
import time
from pathlib import Path
from PySide6.QtCore import Slot
from .shared import to_py


def _fleet_joints(raw):
    out = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, bool):
                continue
            try:
                n = int(item)
            except Exception:
                continue
            if 1 <= n <= 22 and n not in out:
                out.append(n)
    return sorted(out)


class FleetMixin:
    def _apply_fleet_payload(self, fleet_obj):
        if not isinstance(fleet_obj, dict):
            return
        robots = fleet_obj.get("robots")
        if isinstance(robots, list):
            self.s["fleetRobots"] = [r for r in robots if isinstance(r, dict)]
        summary = fleet_obj.get("summary")
        if isinstance(summary, dict):
            self.s["fleetSummary"] = summary

    @Slot(str, str, str, str)
    def fleet_action(self, operation, value, host, password):
        if self.s.get("fleetBusy"):
            return
        previous = self.s.get("fleetResult") or {}
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def finish(message, result=None, robots=None, summary=None):
            if robots is not None:
                self.s["fleetRobots"] = robots
            if isinstance(summary, dict):
                self.s["fleetSummary"] = summary
            self.s.update(fleetBusy=False, fleetMessage=message, fleetResult=result or {})
            self.notify()

        def task():
            try:
                if operation == "list":
                    data = self.api.get("/api/fleet")
                    summary = data.get("summary") if isinstance(data, dict) else None
                    robots = data.get("robots") if isinstance(data, dict) else []
                    self.ui(lambda r=robots, sm=summary: finish("", robots=r, summary=sm))
                elif operation == "add":
                    from ipaddress import IPv4Address
                    data = self.api.post("/api/fleet/robot", {
                        "id": value.strip(), "host": str(IPv4Address(host.strip())), "createOnly": True})
                    fl = data.get("fleet") if isinstance(data, dict) and isinstance(data.get("fleet"), dict) else {}
                    self.ui(lambda r=fl.get("robots"), sm=fl.get("summary"): finish("已登记", robots=r, summary=sm))
                elif operation == "compare":
                    data = self.api.post("/api/fleet/compare", {
                        "robotIds": json.loads(value), "password": password}, timeout=3900)
                    self.ui(lambda: finish(data.get("reason", "") + data.get("reportWarning", ""), data))
                elif operation == "repair" and value == previous.get("planId"):
                    candidate = previous["candidate"]
                    data = self.api.post("/api/fleet/compare/repair", {
                        "planId": value, "robotId": candidate["robotId"], "action": candidate["action"],
                        "confirm": True, "password": password}, timeout=4200)
                    status = "复检通过" if data["verified"] else "未通过复检，请人工检查"
                    status_cn = {"ok": "正常", "warn": "警告", "fail": "故障", "unknown": "未知", "missing": "缺失"}
                    details = " · ".join(t["id"] + " " + status_cn.get(t["status"], str(t["status"])) for t in data["targets"])
                    record = "已记录经验" if data["recorded"] else "经验未写入"
                    message = f'{data["robotId"]}  {status} · {record}\n{details}'
                    self.ui(lambda: finish(message + data.get("reportWarning", "")))
                else:
                    self.ui(lambda: finish("操作已失效，请重新对比"))
            except Exception as exc:
                prefix = "请先核实设备状态，勿重复操作。" if operation == "repair" else ""
                self.ui(lambda msg=prefix + str(exc): finish(msg))

        self.bg(task)


    @Slot(str, str, str)
    def fleet_update_host(self, robot_id, new_host, name=""):
        """更新已登记设备的地址或名称，刻意不传 disabledJointIds 以保留既有故障隔离配置。"""
        rid = str(robot_id or "").strip()
        host_text = str(new_host or "").strip()
        if not rid or not host_text or self.s.get("fleetBusy"):
            return
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def finish(message, fleet_obj=None, ok=False):
            self._apply_fleet_payload(fleet_obj)
            self.s.update(fleetBusy=False, fleetMessage=message)
            self.notify()
            if hasattr(self, "toast"):
                self.toast("台账已更新" if ok else "更新失败", message, "ok" if ok else "fail")

        def task():
            try:
                from ipaddress import IPv4Address
                body = {"id": rid, "host": str(IPv4Address(host_text))}
                nm = str(name or "").strip()
                if nm:
                    body["name"] = nm
                data = self.api.post("/api/fleet/robot", body, timeout=30)
                fl = data.get("fleet") if isinstance(data, dict) else None
                self.ui(lambda f=fl: finish(f"已更新 {rid} → {body['host']}（已保留原有隔离关节配置）", f, True))
            except Exception as exc:
                self.ui(lambda msg=str(exc): finish(msg, None, False))

        self.bg(task)

    @Slot(str, str)
    def fleet_bootstrap_keys(self, ids_json, password):
        """对所选台账设备依次执行免密公钥安装（POST /api/ssh/bootstrap）。"""
        if self.s.get("fleetBusy"):
            return
        try:
            ids = json.loads(ids_json) if ids_json else []
        except Exception:
            ids = []
        robots = self.s.get("fleetRobots") or []
        targets = [r for r in robots if isinstance(r, dict) and r.get("id") in ids]
        if not targets:
            return
        self.s.update(fleetBusy=True, fleetMessage="正在安装 SSH 公钥…", fleetBootstrapResult=None)
        self.notify()

        def finish(message, items, fleet_obj=None):
            self._apply_fleet_payload(fleet_obj)
            self.s.update(fleetBusy=False, fleetMessage=message, fleetBootstrapResult=items)
            self.notify()
            if hasattr(self, "toast"):
                ok_n = sum(1 for x in items if x.get("ok"))
                self.toast("公钥安装完成", f"成功 {ok_n}/{len(items)} 台", "ok" if ok_n == len(items) else "warn")

        def task():
            items = []
            for r in targets:
                body = {
                    "host": r.get("host"),
                    "user": r.get("user") or "lemon",
                    "port": r.get("port") or 22,
                    "robotId": r.get("id"),
                }
                if r.get("proxy"):
                    body["proxy"] = r["proxy"]
                if password:
                    body["password"] = password
                try:
                    res = self.api.post("/api/ssh/bootstrap", body, timeout=45)
                    already = isinstance(res, dict) and res.get("alreadyInstalled") is True
                    items.append({"id": r.get("id"), "host": r.get("host"), "ok": True,
                                  "detail": "公钥已存在" if already else "已安装公钥并验证免密"})
                except Exception as exc:
                    items.append({"id": r.get("id"), "host": r.get("host"), "ok": False, "detail": str(exc)})
            updated_fleet = None
            try:
                fl = self.api.get("/api/fleet", timeout=20)
                if isinstance(fl, dict):
                    updated_fleet = fl
            except Exception:
                updated_fleet = None
            lines = [f'{x["id"]}: {"成功" if x["ok"] else "失败"}（{x["detail"]}）' for x in items]
            self.ui(lambda: finish("\n".join(lines), items, updated_fleet))

        self.bg(task)

    @Slot(str)
    def fleet_delete(self, robot_id):
        robot_id = str(robot_id or "").strip()
        if not robot_id or self.s.get("fleetBusy"):
            return
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def finish(message, fleet_obj=None):
            self._apply_fleet_payload(fleet_obj)
            self.s.update(fleetBusy=False, fleetMessage=message)
            self.notify()
            self.toast("台账已更新" if fleet_obj is not None else "删除失败", message, "ok" if fleet_obj is not None else "fail")

        def task():
            try:
                data = self.api.delete("/api/fleet/robot", {"id": robot_id})
                fl = data.get("fleet") if isinstance(data, dict) else None
                def apply_del(fleet_obj=fl):
                    if hasattr(self, "_forget_recent_robot_id"):
                        self._forget_recent_robot_id(robot_id)
                    finish("已删除设备 " + robot_id, fleet_obj)
                self.ui(apply_del)
            except Exception as exc:
                self.ui(lambda msg=str(exc): finish(msg))

        self.bg(task)

    @Slot(str, str)
    def fleet_batch(self, ids_json, password):
        if self.s.get("fleetBusy"):
            return
        try:
            ids = json.loads(ids_json) if ids_json else None
        except Exception:
            ids = None
        self.s.update(fleetBusy=True, fleetMessage="", fleetBatch=None, fleetResult={})
        self.notify()

        def task():
            try:
                body = {}
                if ids:
                    body["robotIds"] = ids
                if password:
                    body["password"] = password
                data = self.api.post("/api/fleet/selfcheck", body, timeout=60)
                batch_id = data.get("batchId")
                batch = data.get("batch") or {}
                if not batch_id:
                    raise RuntimeError("服务端未返回批量体检任务编号")
                self.ui(lambda b=batch: (self.s.__setitem__("fleetBatch", b), self.notify()))
                deadline = time.time() + 15 * 60
                while time.time() < deadline:
                    if batch.get("status") != "running":
                        break
                    time.sleep(1.2)
                    res = self.api.get("/api/fleet/batch/" + batch_id, timeout=30)
                    batch = res.get("batch") or batch
                    self.ui(lambda b=batch: (self.s.__setitem__("fleetBatch", b), self.notify()))
                batch_status_cn = {"running": "执行中", "completed": "已完成", "failed": "部分失败", "cancelled": "已取消"}.get(batch.get("status"), str(batch.get("status") or "已完成"))
                item_status_cn = {"ok": "正常", "warn": "警告", "fail": "故障", "error": "出错", "unreachable": "不可达", "running": "检测中", "pending": "排队中", "skipped_changed": "已变更跳过"}
                summary = f'批量体检{batch_status_cn}：{batch.get("completed", 0)}/{batch.get("total", 0)} 台'
                items = batch.get("items") or []
                bad = [f'{it.get("id")} {item_status_cn.get(it.get("status"), str(it.get("status") or ""))}' for it in items if it.get("status") not in ("ok", "warn")]
                if bad:
                    summary += "\n" + " · ".join(bad[:12])
                fleet_obj = None
                try:
                    fl = self.api.get("/api/fleet", timeout=30)
                    if isinstance(fl, dict):
                        fleet_obj = fl
                except Exception:
                    fleet_obj = None
                self.ui(lambda: finish_batch(summary, fleet_obj))

            except Exception as exc:
                msg = str(exc)
                self.ui(lambda m=msg: finish_batch("批量体检失败：" + m, None))

        def finish_batch(message, fleet_obj):
            self._apply_fleet_payload(fleet_obj)
            self.s.update(fleetBusy=False, fleetMessage=message)
            self.notify()
            self.toast("批量体检结束", message.split("\n")[0], "ok" if "失败" not in message else "fail")

        self.bg(task)

    @Slot(str)
    def fleet_report(self, robot_id):
        robot_id = str(robot_id or "").strip()
        if not robot_id:
            self.toast("请先选择一台设备", "在台账中选中机器人后再生成验收报告", "warn")
            return
        if self.s.get("fleetBusy"):
            return
        self.s.update(fleetBusy=True, fleetMessage="正在生成单机综合验收报告…")
        self.notify()

        def task():
            try:
                data = self.api.post("/api/fleet/report", {"robotId": robot_id}, timeout=60)
                markdown = data.get("markdown") or ""
                path = data.get("reportPath") or ("reports/fleet/acceptance-" + robot_id + ".md")
                fleet = data.get("fleet") if isinstance(data, dict) and isinstance(data.get("fleet"), dict) else None
                if fleet is None:
                    try:
                        fleet = self.api.get("/api/fleet", timeout=30)
                    except Exception:
                        fleet = None

                def apply():
                    self.s["fleetBusy"] = False
                    self.s["fleetMessage"] = "已更新并打开报告：" + path
                    self._apply_fleet_payload(fleet)
                    self.s["reportQuery"] = ""
                    if self.s.get("reportFilter") not in ("all", "fleet"):
                        self.s["reportFilter"] = "all"
                    self.s["reportID"] = path
                    self.s["reportContent"] = {
                        "id": path,
                        "markdown": markdown,
                        "mtime": int(time.time() * 1000),
                        "size": len(str(markdown).encode("utf-8")),
                    }
                    self.s["reportError"] = ""
                    self.s["sheet"] = None
                    self.s["route"] = "reports"
                    self.notify()
                    if hasattr(self, "load_reports"):
                        self.load_reports(True)
                    self.toast("单机综合报告已打开", str(data.get("recommendation") or path)[:200], "ok")

                self.ui(apply)
            except Exception as exc:
                msg = str(exc)

                def fail(err=msg):
                    self.s["fleetBusy"] = False
                    self.s["fleetMessage"] = "生成验收报告失败：" + err
                    self.notify()
                    self.toast("生成验收报告失败", err, "fail")

                self.ui(fail)

        self.bg(task)

    @Slot(str)
    def fleet_export(self, fmt):
        fmt = "csv" if fmt == "csv" else "md"
        if self.s.get("fleetBusy"):
            return

        def task():
            try:
                if fmt == "csv":
                    csv = self.api.get("/api/fleet/export", {"format": "csv"}, timeout=30)
                    text = csv if isinstance(csv, str) else str(csv)
                    base = os.environ.get("APPDATA") or os.path.expanduser("~")
                    out_dir = Path(base) / "RobanLab Console" / "exports"
                    out_dir.mkdir(parents=True, exist_ok=True)
                    out_path = out_dir / "roban-fleet-ledger.csv"
                    out_path.write_text(text, encoding="utf-8-sig")
                    self.ui(lambda p=str(out_path): (self.toast("台账 CSV 已导出", p, "ok"),
                                                     self.s.__setitem__("fleetMessage", "CSV 已导出：" + p),
                                                     self.notify()))
                else:
                    res = self.api.get("/api/fleet/export", {"format": "md"}, timeout=30)
                    md = res.get("markdown") if isinstance(res, dict) else str(res)
                    base = os.environ.get("APPDATA") or os.path.expanduser("~")
                    out_dir = Path(base) / "RobanLab Console" / "exports"
                    out_dir.mkdir(parents=True, exist_ok=True)
                    out_path = out_dir / "roban-fleet-ledger.md"
                    out_path.write_text(md or "", encoding="utf-8")

                    def apply():
                        self.s["artifactPath"] = str(out_path)
                        self.s["artifactText"] = md or ""
                        self.s["artifactError"] = None
                        self.s["sheet"] = "artifact"
                        self.notify()

                    self.ui(apply)
            except Exception as exc:
                msg = str(exc)
                self.ui(lambda err=msg: (self.toast("导出失败", err, "fail"), self.s.__setitem__("fleetMessage", "导出失败：" + err), self.notify()))

        self.bg(task)

    # ------------------------------------------------------------------ 独立实验室台账页
    def _fleet_load_sync(self):
        try:
            data = self.api.get("/api/fleet", timeout=30)
        except Exception as exc:
            msg = str(exc)

            def fail(err=msg):
                self.s["fleetMessage"] = "台账读取失败：" + err
                self.notify()

            self.ui(fail)
            return
        if not isinstance(data, dict):
            return

        def apply():
            self.s["fleetRobots"] = [r for r in (data.get("robots") or []) if isinstance(r, dict)]
            summary = data.get("summary")
            self.s["fleetSummary"] = summary if isinstance(summary, dict) else {}
            self.notify()

        self.ui(apply)

    @Slot()
    def fleet_load_list(self):
        self.bg(self._fleet_load_sync)

    @Slot('QVariantMap')
    def fleet_register(self, payload):
        """登记新设备（实验室台账页）：id/host 必填，可带名称、机型与预设隔离关节。"""
        payload = to_py(payload)
        if self.s.get("fleetBusy") or not isinstance(payload, dict):
            return
        rid = str(payload.get("id") or "").strip()
        host = str(payload.get("host") or "").strip()
        if not rid or not host:
            self.toast("请填写编号与地址", "", "warn")
            return
        body = {"id": rid, "host": host, "createOnly": True, "source": "ledger"}
        for key in ("name", "model", "manualFaultNote"):
            val = str(payload.get(key) or "").strip()
            if val:
                body[key] = val
        joints = _fleet_joints(payload.get("disabledJointIds"))
        if joints:
            body["disabledJointIds"] = joints
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def task():
            try:
                data = self.api.post("/api/fleet/robot", body, timeout=30)
                fleet = data.get("fleet") if isinstance(data, dict) and isinstance(data.get("fleet"), dict) else {}

                def apply():
                    self.s["fleetBusy"] = False
                    self.s["fleetRobots"] = fleet.get("robots") or []
                    summary = fleet.get("summary")
                    if isinstance(summary, dict):
                        self.s["fleetSummary"] = summary
                    self.s["fleetRegisterToken"] = int(self.s.get("fleetRegisterToken") or 0) + 1
                    self.s["fleetMessage"] = ""
                    self.notify()
                    self.toast("设备已登记", rid + " · " + host, "ok")

                self.ui(apply)
            except Exception as exc:
                msg = str(exc)

                def fail(err=msg):
                    self.s["fleetBusy"] = False
                    self.s["fleetMessage"] = "登记失败：" + err
                    self.notify()
                    self.toast("登记失败", err, "fail")

                self.ui(fail)

        self.bg(task)

    @Slot('QVariantMap')
    def fleet_save_robot(self, payload):
        """保存台账编辑（地址、名称、机型、SSH 参数、代理、备注与隔离关节）。"""
        payload = to_py(payload)
        if self.s.get("fleetBusy") or not isinstance(payload, dict):
            return
        rid = str(payload.get("id") or "").strip()
        host = str(payload.get("host") or "").strip()
        if not rid or not host:
            self.toast("请填写编号与地址", "", "warn")
            return
        body = {"id": rid, "host": host, "source": "ledger", "disabledJointIds": _fleet_joints(payload.get("disabledJointIds"))}
        for key in ("name", "model", "user", "proxy", "notes", "manualFaultNote"):
            if key in payload and payload.get(key) is not None:
                body[key] = str(payload.get(key) or "").strip()
        port_raw = str(payload.get("port") or "").strip()
        if port_raw:
            try:
                port = int(port_raw)
            except Exception:
                self.toast("SSH 端口不合法", port_raw, "warn")
                return
            if not (1 <= port <= 65535):
                self.toast("SSH 端口不合法", port_raw, "warn")
                return
            body["port"] = port
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def task():
            try:
                data = self.api.post("/api/fleet/robot", body, timeout=30)
                fleet = data.get("fleet") if isinstance(data, dict) and isinstance(data.get("fleet"), dict) else {}

                def apply():
                    self.s["fleetBusy"] = False
                    self._apply_fleet_payload(fleet)
                    self.s["fleetEditToken"] = int(self.s.get("fleetEditToken") or 0) + 1
                    self.s["fleetMessage"] = ""
                    self.notify()
                    self.toast("台账已更新", rid, "ok")

                self.ui(apply)
            except Exception as exc:
                msg = str(exc)

                def fail(err=msg):
                    self.s["fleetBusy"] = False
                    self.s["fleetMessage"] = "更新失败：" + err
                    self.notify()
                    self.toast("更新失败", err, "fail")

                self.ui(fail)

        self.bg(task)

    @Slot('QVariantMap')
    def fleet_manual_pass(self, payload):
        """按所选关节在台账中人工确认正常（通过）或撤销已有的人工确认。"""
        payload = to_py(payload)
        if self.s.get("fleetBusy") or not isinstance(payload, dict):
            return
        rid = str(payload.get("robotId") or payload.get("id") or "").strip()
        pass_ids = _fleet_joints(payload.get("passJointIds"))
        revoke_ids = _fleet_joints(payload.get("revokeJointIds"))
        note = str(payload.get("note") or "").strip()
        if not rid or (not pass_ids and not revoke_ids):
            self.toast("请先选择要调整的关节", "", "warn")
            return
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def task():
            try:
                body = {
                    "robotId": rid,
                    "passJointIds": pass_ids,
                    "revokeJointIds": revoke_ids,
                }
                if note:
                    body["note"] = note
                data = self.api.post("/api/fleet/robot/manual-pass", body, timeout=30)
                fleet = data.get("fleet") if isinstance(data, dict) and isinstance(data.get("fleet"), dict) else {}
                passed = data.get("passedJointIds") if isinstance(data, dict) else pass_ids
                revoked = data.get("revokedJointIds") if isinstance(data, dict) else revoke_ids

                def apply():
                    self.s["fleetBusy"] = False
                    self._apply_fleet_payload(fleet)
                    self.s["fleetManualPassToken"] = int(self.s.get("fleetManualPassToken") or 0) + 1
                    self.s["fleetMessage"] = ""
                    self.notify()
                    parts = []
                    if passed:
                        parts.append("人工确认通过：" + "、".join("J" + str(j) for j in passed))
                    if revoked:
                        parts.append("撤销人工确认：" + "、".join("J" + str(j) for j in revoked))
                    if parts:
                        self.toast("关节状态已更新", "；".join(parts), "ok")
                    else:
                        self.toast("未更新关节状态", "所选关节已隔离或状态未变更，如需解除隔离请先保存修改", "warn")

                self.ui(apply)
            except Exception as exc:
                msg = str(exc)

                def fail(err=msg):
                    self.s["fleetBusy"] = False
                    self.s["fleetMessage"] = "关节状态更新失败：" + err
                    self.notify()
                    self.toast("关节状态更新失败", err, "fail")

                self.ui(fail)

        self.bg(task)

    @Slot(str)
    def fleet_read_report(self, robot_id):
        rid = str(robot_id or "").strip()
        if not rid:
            return
        self.s["fleetMessage"] = "正在读取最近验收报告…"
        self.notify()

        def task():
            try:
                data = self.api.get("/api/fleet/report", {"robotId": rid}, timeout=30)
                md = data.get("markdown") or "" if isinstance(data, dict) else ""
                path = (data.get("reportPath") if isinstance(data, dict) else "") or ("reports/fleet/acceptance-" + rid + ".md")

                def apply():
                    self.s["fleetMessage"] = "已读取最近验收报告：" + path
                    self.s["reportQuery"] = ""
                    if self.s.get("reportFilter") not in ("all", "fleet"):
                        self.s["reportFilter"] = "all"
                    self.s["reportID"] = path
                    self.s["reportContent"] = {
                        "id": path,
                        "markdown": md,
                        "mtime": int(time.time() * 1000),
                        "size": len(str(md).encode("utf-8")),
                    }
                    self.s["reportError"] = ""
                    self.s["sheet"] = None
                    self.s["route"] = "reports"
                    self.notify()
                    if hasattr(self, "load_reports"):
                        self.load_reports(True)
                    self.toast("已读取最近验收报告", path, "ok")

                self.ui(apply)
            except Exception as exc:
                msg = str(exc)

                def fail(err=msg):
                    self.s["fleetMessage"] = "读取最近验收报告失败：" + err
                    self.notify()
                    self.toast("读取最近验收报告失败", err, "fail")

                self.ui(fail)

        self.bg(task)
