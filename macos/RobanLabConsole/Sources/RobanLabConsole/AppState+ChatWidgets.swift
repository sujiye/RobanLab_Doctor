import Foundation

// MARK: - 会话内联活动窗口（快捷回复 / 运动规划 / 台账总览）
//
// 安全边界：活动窗口只调用只读接口（运动目录/方案、台账读取、验收报告生成），
// 绝不在会话内执行运动、写入台账、批量体检或连接机器人；这些动作仍需用户到对应页面按流程确认。

@MainActor
extension AppState {
    // MARK: 快捷回复（GPT 式问答选项）

    /// 点击活动窗口里的选项：等价于用户把这行文字发进输入框。
    func chatWidgetSendQuickReply(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard !hasRunningRun else {
            toast("已有任务在运行", "请等待当前运行结束", tone: "warn")
            return
        }
        guard !modelBusy else {
            toast("模型正在回复", "请等回复结束或先停止", tone: "warn")
            return
        }
        guard !autoConnectingMessage else {
            toast("正在验证机器人连接", "请稍候", tone: "warn")
            return
        }
        guard let sessionID = activeSessionID else { return }
        appendToSession(sessionID, .user(trimmed))
        setSessionTitleFromText(trimmed)
        if modelStatus?.isConfigured == true {
            sendModelChat(trimmed)
        } else {
            Task { await handle(Intents.infer(trimmed)) }
        }
    }

    // MARK: 运动测试活动窗口（只读规划）

    /// 只读调用 /api/motion/plan-suite 生成标准/降级验机队列；不写入会话全局运动状态。
    func chatWidgetPlanMotion(joints: [Int], supportMode: String) async throws -> MotionPlanSuiteResponse {
        let normalized = MotionTestOptions.normalizeJoints(joints)
        let mode = ["standing", "suspended", "ground_then_suspended"].contains(supportMode)
            ? supportMode
            : "ground_then_suspended"
        return try await withMotionSession { sessionId in
            try await api.postMotion(
                "/api/motion/plan-suite",
                body: MotionPlanSuiteBody(
                    sessionId: sessionId,
                    disabledJointIds: normalized,
                    supportMode: mode,
                    includeHead: true,
                    includeArms: true,
                    includeLegs: true
                )
            )
        }
    }

    func chatWidgetLoadMotionRegistry() async throws -> MotionRegistry {
        try await api.get("/api/motion/registry")
    }

    func chatWidgetLoadMotionCase(_ testId: String) async throws -> MotionPrepared {
        try await api.get(
            "/api/motion/case",
            query: [URLQueryItem(name: "id", value: testId)]
        )
    }

    /// 把活动窗口里选好的隔离关节 / 支撑工况 / 用例填入运动测试页。
    /// 只做状态填充与方案刷新（saveToFleet 不打开，不确认故障，不生成预演），不执行运动。
    func chatWidgetApplyMotion(testId: String, joints: [Int], supportMode: String, faultText: String) async {
        if ["standing", "suspended", "ground_then_suspended"].contains(supportMode) {
            motion.supportMode = supportMode
        }
        let trimmedTest = testId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedTest.isEmpty {
            motion.selectedCaseId = trimmedTest
            motion.casePreview = nil
            motion.caseError = nil
        }
        let text = faultText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { motion.faultText = text }
        motion.selectedJoints = MotionTestOptions.normalizeJoints(joints)
        motion.faultDraft = nil
        motion.confirmation = nil
        motion.plan = nil
        motion.planError = nil
        motion.executeError = nil
        motion.cancelError = nil
        motion.cancelState = nil
        invalidateMotionPrepared()
        // 走统一导航入口：同时清理台账临时密码 / KB 条目详情并记录最近检测页。
        navigate(.motion)
        await loadMotion()
        if !trimmedTest.isEmpty {
            await selectMotionCase(trimmedTest)
        }
        await planMotionSuite(silentToast: true)
        toast(
            "已填入运动测试页",
            "请核对后生成预演并逐次审批；活动窗口不会直接驱动电机",
            tone: "ok"
        )
    }

    func chatWidgetOpenMotionPage(caseId: String?) {
        let trimmed = (caseId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            motion.selectedCaseId = trimmed
            motion.casePreview = nil
            motion.caseError = nil
        }
        navigate(.motion)
    }

    // MARK: 实验室台账活动窗口（只读总览 + 验收报告）

    func chatWidgetLoadFleet(force: Bool = false) async {
        await loadFleet(force: force)
    }

    /// 生成单机综合验收报告（与台账页同一 POST /api/fleet/report），随后刷新台账。
    func chatWidgetGenerateFleetReport(robotId: String) async throws -> FleetReport {
        let report: FleetReport = try await api.postFleet(
            "/api/fleet/report",
            body: FleetReportBody(robotId: robotId)
        )
        await loadFleet(force: true)
        return report
    }

    func chatWidgetLoadFleetReport(robotId: String) async throws -> FleetReport {
        try await api.get(
            "/api/fleet/report",
            query: [URLQueryItem(name: "robotId", value: robotId)]
        )
    }

    /// 打开台账页并选中该机器人（不自动进入编辑/删除，避免误操作）。
    func chatWidgetOpenFleetPage(robotId: String?) {
        if let robotId, !robotId.isEmpty, fleetRobots.contains(where: { $0.id == robotId }) {
            fleet.selected = [robotId]
            fleet.editingId = nil
            fleet.pendingDeleteId = nil
            fleet.compareResult = nil
            fleet.compareError = nil
            fleet.repairApproved = false
            fleet.repairError = nil
            fleet.repairOutcome = nil
        }
        navigate(.fleet)
    }
}
