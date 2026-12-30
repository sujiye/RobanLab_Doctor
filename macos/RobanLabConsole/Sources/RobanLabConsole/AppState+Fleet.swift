import Foundation
import AppKit
import UniformTypeIdentifiers

// MARK: - 实验室台账（/api/fleet、/api/ssh/bootstrap）

@MainActor
extension AppState {
    // MARK: 加载与同步

    func applyFleetPayload(_ payload: FleetPayload) {
        let robots = payload.robots ?? []
        fleetRobots = robots
        fleet.summary = payload.summary
        let ids = Set(robots.map(\.id))
        fleet.selected = fleet.selected.intersection(ids)
        if let editingId = fleet.editingId, !ids.contains(editingId) {
            fleet.editingId = nil
        }
        if let pending = fleet.pendingDeleteId, !ids.contains(pending) {
            fleet.pendingDeleteId = nil
        }
    }

    func loadFleet(force: Bool = false) async {
        if fleet.loading { return }
        if fleet.loaded && !force { return }
        fleet.loading = true
        fleet.error = nil
        do {
            let payload: FleetPayload = try await api.get("/api/fleet")
            applyFleetPayload(payload)
            fleet.loaded = true
        } catch {
            fleet.error = error.localizedDescription
            toast("台账加载失败", error.localizedDescription, tone: "fail")
        }
        fleet.loading = false
    }

    func fleetClearCredentials() {
        fleet.password = ""
        fleet.bootstrapPassword = ""
    }

    // MARK: 登记

    func fleetToggleRegisterJoint(_ id: Int) {
        guard (1...22).contains(id) else { return }
        if fleet.registerJointIds.contains(id) {
            fleet.registerJointIds.remove(id)
        } else {
            fleet.registerJointIds.insert(id)
        }
    }

    func fleetRegister() async {
        guard !fleet.registering else { return }
        let id = fleet.registerId.trimmingCharacters(in: .whitespacesAndNewlines)
        let host = fleet.registerHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !host.isEmpty else {
            fleet.registerError = "请填写机器人编号和地址"
            toast("请填写机器人编号和地址", "", tone: "warn")
            return
        }
        fleet.registering = true
        fleet.registerError = nil
        let name = fleet.registerName.trimmingCharacters(in: .whitespacesAndNewlines)
        let model = fleet.registerModel.trimmingCharacters(in: .whitespacesAndNewlines)
        let joints = MotionTestOptions.normalizeJoints(Array(fleet.registerJointIds))
        do {
            let response: FleetSaveResponse = try await api.post(
                "/api/fleet/robot",
                body: FleetRobotBody(
                    id: id,
                    host: host,
                    name: name.isEmpty ? nil : name,
                    user: nil,
                    port: nil,
                    proxy: nil,
                    model: model.isEmpty ? nil : model,
                    disabledJointIds: joints.isEmpty ? nil : joints,
                    notes: nil,
                    createOnly: true
                )
            )
            if let payload = response.fleet { applyFleetPayload(payload) }
            fleet.registerId = ""
            fleet.registerHost = ""
            fleet.registerName = ""
            fleet.registerModel = ""
            fleet.registerJointIds = []
            toast("已登记机器人 \(id)", "", tone: "ok")
        } catch {
            fleet.registerError = error.localizedDescription
            toast("登记失败", error.localizedDescription, tone: "fail")
        }
        fleet.registering = false
    }

    // MARK: 选择

    func fleetToggleSelection(_ id: String) {
        if fleet.selected.contains(id) {
            fleet.selected.remove(id)
        } else {
            fleet.selected.insert(id)
        }
        fleet.repairApproved = false
        fleet.repairError = nil
    }

    func fleetSelectAll(_ select: Bool) {
        if select {
            fleet.selected = Set(fleetRobots.map(\.id))
        } else {
            fleet.selected = []
        }
        fleet.repairApproved = false
        fleet.repairError = nil
    }

    // MARK: 编辑

    func fleetBeginEdit(_ robot: FleetRobot) {
        fleet.editingId = robot.id
        fleet.editHost = robot.host ?? ""
        fleet.editName = robot.name ?? ""
        fleet.editModel = robot.model ?? ""
        fleet.editUser = robot.user ?? "lemon"
        fleet.editPort = String(robot.port ?? 22)
        fleet.editProxy = robot.proxy ?? ""
        fleet.editNotes = robot.notes ?? ""
        fleet.editJointIds = Set(robot.disabledJointIds ?? [])
        fleet.editError = nil
        fleet.pendingDeleteId = nil
        fleet.deleteError = nil
        fleet.editError = nil
    }

    func fleetCancelEdit() {
        fleet.editingId = nil
        fleet.editError = nil
    }

    func fleetToggleEditJoint(_ id: Int) {
        guard (1...22).contains(id) else { return }
        if fleet.editJointIds.contains(id) {
            fleet.editJointIds.remove(id)
        } else {
            fleet.editJointIds.insert(id)
        }
    }

    func fleetSaveEdit() async {
        guard let editingId = fleet.editingId, !fleet.savingEdit else { return }
        let host = fleet.editHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty else {
            fleet.editError = "地址不能为空"
            return
        }
        let portText = fleet.editPort.trimmingCharacters(in: .whitespacesAndNewlines)
        let port: Int
        if portText.isEmpty {
            port = 22
        } else if let parsed = Int(portText), (1...65535).contains(parsed) {
            port = parsed
        } else {
            fleet.editError = "端口必须是 1–65535 的整数"
            return
        }
        let user = fleet.editUser.trimmingCharacters(in: .whitespacesAndNewlines)
        if !user.isEmpty {
            let pattern = "^[a-z_][a-z0-9_-]{0,31}$"
            if user.range(of: pattern, options: [.regularExpression, .caseInsensitive]) == nil {
                fleet.editError = "用户名格式无效：需以字母或下划线开头，最长 32 位（字母、数字、下划线、连字符）"
                return
            }
        }
        let name = fleet.editName.trimmingCharacters(in: .whitespacesAndNewlines)
        let model = fleet.editModel.trimmingCharacters(in: .whitespacesAndNewlines)
        let proxy = fleet.editProxy.trimmingCharacters(in: .whitespacesAndNewlines)
        let notes = fleet.editNotes.trimmingCharacters(in: .whitespacesAndNewlines)
        fleet.savingEdit = true
        fleet.editError = nil
        do {
            let response: FleetSaveResponse = try await api.post(
                "/api/fleet/robot",
                body: FleetRobotBody(
                    id: editingId,
                    host: host,
                    name: name.isEmpty ? nil : name,
                    user: user.isEmpty ? nil : user,
                    port: port,
                    proxy: proxy.isEmpty ? "" : proxy,
                    model: model.isEmpty ? nil : model,
                    disabledJointIds: MotionTestOptions.normalizeJoints(Array(fleet.editJointIds)),
                    notes: notes.isEmpty ? nil : notes,
                    createOnly: nil
                )
            )
            if let payload = response.fleet { applyFleetPayload(payload) }
            fleet.editingId = nil
            toast("已保存 \(editingId) 的修改", "", tone: "ok")
        } catch {
            fleet.editError = error.localizedDescription
            toast("保存失败", error.localizedDescription, tone: "fail")
        }
        fleet.savingEdit = false
    }

    // MARK: 删除（先确认）

    func fleetRequestDelete(_ robot: FleetRobot) {
        fleet.pendingDeleteId = robot.id
        fleet.pendingDeleteName = robot.displayLabel
        fleet.deleteError = nil
        if fleet.editingId == robot.id { fleet.editingId = nil }
    }

    func fleetCancelDelete() {
        fleet.pendingDeleteId = nil
        fleet.deleteError = nil
    }

    func fleetConfirmDelete() async {
        guard let id = fleet.pendingDeleteId, !fleet.deleting else { return }
        fleet.deleting = true
        fleet.deleteError = nil
        do {
            let response: FleetDeleteResponse = try await api.delete(
                "/api/fleet/robot",
                query: [URLQueryItem(name: "id", value: id)]
            )
            if let payload = response.fleet { applyFleetPayload(payload) }
            fleet.pendingDeleteId = nil
            toast("已删除台账设备 \(response.removedId ?? id)", "", tone: "ok")
        } catch {
            fleet.deleteError = error.localizedDescription
            toast("删除失败", error.localizedDescription, tone: "fail")
        }
        fleet.deleting = false
    }

    // MARK: 多机只读对比与受控复检

    private var fleetPassword: String? {
        let text = fleet.password.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    func fleetCompare() async {
        guard !fleet.comparing else { return }
        let ids = fleet.selectedRobots
        guard (2...20).contains(ids.count) else {
            fleet.compareError = "请勾选 2–20 台已登记机器人进行只读对比"
            toast("请勾选 2–20 台设备", "至少两台才能比较差异；最多 20 台", tone: "warn")
            return
        }
        fleet.comparing = true
        fleet.compareError = nil
        fleet.compareResult = nil
        fleet.compareReportPath = nil
        fleet.repairOutcome = nil
        fleet.repairError = nil
        fleet.repairApproved = false
        do {
            let result: FleetCompareResult = try await api.postFleet(
                "/api/fleet/compare",
                body: FleetCompareBody(robotIds: ids, password: fleetPassword)
            )
            fleet.compareResult = result
            fleet.compareReportPath = result.reportPath
            toast(
                "对比完成",
                result.interestingRows.isEmpty ? "所有设备检查项一致" : "发现 \(result.interestingRows.count) 项差异/未知",
                tone: result.interestingRows.isEmpty ? "ok" : "warn"
            )
        } catch {
            fleet.compareError = error.localizedDescription
            toast("对比失败", error.localizedDescription, tone: "fail")
        }
        fleet.comparing = false
    }

    func fleetConfirmRepair() async {
        guard !fleet.repairing else { return }
        guard let result = fleet.compareResult,
              let planId = result.planId, !planId.isEmpty,
              let candidate = result.candidate,
              let robotId = candidate.robotId, !robotId.isEmpty,
              let action = candidate.action, !action.isEmpty else {
            fleet.repairError = "当前对比结果没有可执行的受控修复候选"
            return
        }
        guard fleet.repairApproved else {
            fleet.repairError = "请先勾选确认批准该单机受控修复"
            toast("请先勾选批准修复", "", tone: "warn")
            return
        }
        fleet.repairing = true
        fleet.repairError = nil
        fleet.repairOutcome = nil
        do {
            let outcome: FleetRepairOutcome = try await api.postFleet(
                "/api/fleet/compare/repair",
                body: FleetRepairBody(
                    planId: planId,
                    robotId: robotId,
                    action: action,
                    confirm: true,
                    password: fleetPassword
                )
            )
            fleet.repairOutcome = outcome
            fleet.repairApproved = false
            // 计划为一次性：成功提交后清掉旧 planId，避免重复点击。
            if var current = fleet.compareResult {
                current.planId = nil
                fleet.compareResult = current
            }
            toast(
                "受控修复已完成",
                outcome.verified == true ? "复检通过" : "复检仍提示异常，请查看结果",
                tone: outcome.verified == true ? "ok" : "warn"
            )
            await loadFleet(force: true)
        } catch {
            fleet.repairError = error.localizedDescription
            toast("受控修复失败", error.localizedDescription, tone: "fail")
        }
        fleet.repairing = false
    }

    // MARK: 批量只读体检

    func fleetStartBatch(robotIds explicitIds: [String]? = nil) async {
        guard !fleet.batchStarting else { return }
        var ids: [String]? = explicitIds
        if ids == nil {
            let selected = fleet.selectedRobots
            ids = selected.isEmpty ? nil : selected
        }
        if let list = ids, list.isEmpty {
            fleet.batchError = "没有可体检的机器人"
            return
        }
        fleet.batchStarting = true
        fleet.batchError = nil
        fleet.batchGeneration &+= 1
        let generation = fleet.batchGeneration
        let concurrency = Int(fleet.batchConcurrency.trimmingCharacters(in: .whitespacesAndNewlines))
        do {
            let response: FleetBatchStartResponse = try await api.postFleet(
                "/api/fleet/selfcheck",
                body: FleetSelfcheckBody(
                    robotIds: ids,
                    concurrency: concurrency,
                    password: fleetPassword,
                    preserveRobotIdentity: nil
                )
            )
            guard generation == fleet.batchGeneration else {
                fleet.batchStarting = false
                return
            }
            if let batch = response.batch {
                fleet.batch = batch
            } else if let batchId = response.batchId, !batchId.isEmpty {
                fleet.batch = FleetBatch(id: batchId, status: "running")
            } else {
                fleet.batchError = "服务端未返回批量体检任务"
                fleet.batchStarting = false
                return
            }
            fleet.batchStarting = false
            if let id = fleet.batch?.id, !id.isEmpty, fleet.batch?.isRunning == true {
                fleet.batchPolling = true
                Task { await self.pollFleetBatch(id, generation: generation) }
            } else {
                await loadFleet(force: true)
            }
        } catch {
            guard generation == fleet.batchGeneration else {
                fleet.batchStarting = false
                return
            }
            fleet.batchError = error.localizedDescription
            toast("启动批量体检失败", error.localizedDescription, tone: "fail")
            fleet.batchStarting = false
        }
    }

    func fleetRetryFailed() async {
        guard let batch = fleet.batch else { return }
        let ids = batch.failedItems.map(\.id)
        guard !ids.isEmpty else { return }
        await fleetStartBatch(robotIds: ids)
    }

    private func pollFleetBatch(_ batchId: String, generation: Int) async {
        defer {
            if generation == fleet.batchGeneration {
                fleet.batchPolling = false
            }
        }
        for _ in 0..<900 {
            if generation != fleet.batchGeneration { return }
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            if generation != fleet.batchGeneration { return }
            do {
                let response: FleetBatchStatusResponse = try await api.get(
                    "/api/fleet/batch/\(batchId)"
                )
                guard generation == fleet.batchGeneration else { return }
                guard let batch = response.batch else { continue }
                fleet.batch = batch
                if !batch.isRunning {
                    await loadFleet(force: true)
                    let okCount = batch.allItems.filter { $0.status == "ok" }.count
                    let failed = batch.failedItems.count
                    toast(
                        "批量体检\(batch.status == "failed" ? "失败" : "完成")",
                        "共 \(batch.total ?? batch.allItems.count) 台 · 通过 \(okCount) · 异常/不可达 \(failed)",
                        tone: failed > 0 ? "warn" : "ok"
                    )
                    return
                }
            } catch let error as APIError where error.status == 404 {
                if generation == fleet.batchGeneration {
                    fleet.batchError = error.localizedDescription
                }
                return
            } catch {
                if generation == fleet.batchGeneration {
                    fleet.batchError = error.localizedDescription
                }
                return
            }
        }
        if generation == fleet.batchGeneration {
            fleet.batchError = "批量体检轮询超时，请稍后刷新台账查看结果"
        }
    }

    // MARK: 公钥安装

    func fleetToggleBootstrap() {
        fleet.bootstrapOpen.toggle()
        fleet.bootstrapError = nil
        fleet.bootstrapResult = nil
        if !fleet.bootstrapOpen { fleet.bootstrapPassword = "" }
    }

    func fleetBootstrapSelect(robotId: String) {
        fleet.bootstrapRobotId = robotId
        fleet.bootstrapError = nil
        guard !robotId.isEmpty, let robot = fleetRobots.first(where: { $0.id == robotId }) else { return }
        fleet.bootstrapHost = robot.host ?? ""
        fleet.bootstrapUser = robot.user ?? "lemon"
        fleet.bootstrapPort = String(robot.port ?? 22)
        fleet.bootstrapProxy = robot.proxy ?? ""
    }

    func fleetSubmitBootstrap() async {
        guard !fleet.bootstrapRunning else { return }
        let host = fleet.bootstrapHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty else {
            fleet.bootstrapError = "请填写机器人地址"
            return
        }
        let user = fleet.bootstrapUser.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !user.isEmpty else {
            fleet.bootstrapError = "请填写 SSH 用户名"
            return
        }
        let portText = fleet.bootstrapPort.trimmingCharacters(in: .whitespacesAndNewlines)
        let port: Int
        if portText.isEmpty {
            port = 22
        } else if let parsed = Int(portText), (1...65535).contains(parsed) {
            port = parsed
        } else {
            fleet.bootstrapError = "端口必须是 1–65535 的整数"
            return
        }
        let proxy = fleet.bootstrapProxy.trimmingCharacters(in: .whitespacesAndNewlines)
        let robotId = fleet.bootstrapRobotId.trimmingCharacters(in: .whitespacesAndNewlines)
        let password = fleet.bootstrapPassword.isEmpty ? nil : fleet.bootstrapPassword
        fleet.bootstrapRunning = true
        fleet.bootstrapError = nil
        fleet.bootstrapResult = nil
        do {
            let response: FleetBootstrapResponse = try await api.postFleet(
                "/api/ssh/bootstrap",
                body: FleetBootstrapBody(
                    host: host,
                    user: user,
                    port: port,
                    robotId: robotId.isEmpty ? nil : robotId,
                    proxy: proxy.isEmpty ? nil : proxy,
                    password: password
                )
            )
            fleet.bootstrapResult = response
            fleet.bootstrapPassword = ""
            toast(
                response.alreadyInstalled == true ? "本机公钥已存在" : "公钥安装成功",
                response.message ?? "\(user)@\(host):\(port)",
                tone: "ok"
            )
        } catch {
            fleet.bootstrapPassword = ""
            fleet.bootstrapError = error.localizedDescription
            toast("公钥安装失败", error.localizedDescription, tone: "fail")
        }
        fleet.bootstrapRunning = false
    }

    // MARK: 验收报告

    func fleetGenerateReport(robotId: String) async {
        guard !fleet.reportGenerating else { return }
        fleet.reportGenerating = true
        fleet.reportGeneratingRobotId = robotId
        fleet.reportError = nil
        do {
            let report: FleetReport = try await api.postFleet(
                "/api/fleet/report",
                body: FleetReportBody(robotId: robotId)
            )
            fleet.report = report
            fleet.reportRobotId = robotId
            toast("验收报告已生成", report.reportPath ?? "", tone: "ok")
            await loadFleetRobots()
        } catch {
            fleet.reportError = error.localizedDescription
            toast("生成验收报告失败", error.localizedDescription, tone: "fail")
        }
        fleet.reportGenerating = false
        fleet.reportGeneratingRobotId = nil
    }

    func fleetLoadReport(robotId: String) async {
        guard !fleet.reportLoading else { return }
        fleet.reportLoading = true
        fleet.reportError = nil
        do {
            let report: FleetReport = try await api.get(
                "/api/fleet/report",
                query: [URLQueryItem(name: "robotId", value: robotId)]
            )
            fleet.report = report
            fleet.reportRobotId = robotId
        } catch {
            fleet.reportError = error.localizedDescription
            toast("读取验收报告失败", error.localizedDescription, tone: "fail")
        }
        fleet.reportLoading = false
    }

    // MARK: 导出（CSV 保留服务端 UTF-8 BOM 原始字节）

    func fleetExportMarkdown() async {
        guard !fleet.exporting else { return }
        fleet.exporting = true
        fleet.exportError = nil
        do {
            let response: FleetExportMDResponse = try await api.get(
                "/api/fleet/export",
                query: [URLQueryItem(name: "format", value: "md")]
            )
            if let markdown = response.markdown {
                saveFleetText(markdown, defaultName: "roban-fleet-ledger.md", ext: "md")
            }
        } catch {
            fleet.exportError = error.localizedDescription
            toast("导出台账失败", error.localizedDescription, tone: "fail")
        }
        fleet.exporting = false
    }

    func fleetExportCSV() async {
        guard !fleet.exporting else { return }
        fleet.exporting = true
        fleet.exportError = nil
        do {
            let data = try await api.getRaw(
                "/api/fleet/export",
                query: [URLQueryItem(name: "format", value: "csv")]
            )
            saveFleetData(data, defaultName: "roban-fleet-ledger.csv", ext: "csv")
        } catch {
            fleet.exportError = error.localizedDescription
            toast("导出 CSV 失败", error.localizedDescription, tone: "fail")
        }
        fleet.exporting = false
    }

    func fleetSaveCurrentReport() {
        guard let markdown = fleet.report?.markdown, !markdown.isEmpty else { return }
        let robot = fleet.report?.robotId ?? fleet.reportRobotId ?? "fleet"
        saveFleetText(markdown, defaultName: "fleet-acceptance-\(robot).md", ext: "md")
    }

    private func saveFleetText(_ text: String, defaultName: String, ext: String) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = defaultName
        panel.canCreateDirectories = true
        panel.allowedContentTypes = [UTType(filenameExtension: ext) ?? .plainText]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try text.write(to: url, atomically: true, encoding: .utf8)
            toast("已导出到 \(url.lastPathComponent)", "", tone: "ok")
        } catch {
            fleet.exportError = error.localizedDescription
            toast("写入文件失败", error.localizedDescription, tone: "fail")
        }
    }

    private func saveFleetData(_ data: Data, defaultName: String, ext: String) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = defaultName
        panel.canCreateDirectories = true
        panel.allowedContentTypes = [UTType(filenameExtension: ext) ?? .data]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try data.write(to: url, options: .atomic)
            toast("已导出到 \(url.lastPathComponent)", "", tone: "ok")
        } catch {
            fleet.exportError = error.localizedDescription
            toast("写入文件失败", error.localizedDescription, tone: "fail")
        }
    }
}
