import json
from PySide6.QtCore import Slot


class FleetMixin:
    @Slot(str, str, str, str)
    def fleet_action(self, operation, value, host, password):
        if self.s.get("fleetBusy"):
            return
        previous = self.s.get("fleetResult") or {}
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def finish(message, result=None, robots=None):
            if robots is not None:
                self.s["fleetRobots"] = robots
            self.s.update(fleetBusy=False, fleetMessage=message, fleetResult=result or {})
            self.notify()

        def task():
            try:
                if operation == "list":
                    data = self.api.get("/api/fleet")
                    self.ui(lambda: finish("", robots=data["robots"]))
                elif operation == "add":
                    from ipaddress import IPv4Address
                    data = self.api.post("/api/fleet/robot", {
                        "id": value.strip(), "host": str(IPv4Address(host.strip())), "createOnly": True})
                    self.ui(lambda: finish("已登记", robots=data["fleet"]["robots"]))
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
                    details = " · ".join(t["id"] + " " + t["status"] for t in data["targets"])
                    record = "已记录经验" if data["recorded"] else "经验未写入"
                    message = f'{data["robotId"]}  {status} · {record}\n{details}'
                    self.ui(lambda: finish(message + data.get("reportWarning", "")))
                else:
                    self.ui(lambda: finish("操作已失效，请重新对比"))
            except Exception as exc:
                prefix = "请先核实设备状态，勿重复操作。" if operation == "repair" else ""
                self.ui(lambda msg=prefix + str(exc): finish(msg))

        self.bg(task)
