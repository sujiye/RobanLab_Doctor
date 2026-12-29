import Foundation

// MARK: - 学生代码受控修复（模型动作 code_repair）

/// 模型只能提议 `code_repair` 并给出 targetPath / edits；真正的预览、写入与回滚
/// 都走 client/server.js 的 /api/code/* 门禁：预览只在内存生成 Diff，写入必须
/// confirm=true 且消费一次性 planId，写入前自动备份、写入后只做静态复测，绝不运行脚本。
extension AppState {
    func openCodeRepair(_ proposal: ProposalInfo) async {
        let targetPath = (proposal.targetPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !targetPath.isEmpty else {
            toast("缺少目标脚本路径", "模型动作卡没有给出 targetPath，无法预览补丁", tone: "warn")
            return
        }
        guard activeSession != nil else { return }
        let edits = proposal.edits ?? []
        codeRepairGeneration &+= 1
        let generation = codeRepairGeneration
        codeRepair = CodeRepairState(
            targetPath: targetPath,
            robotAlias: proposal.robot,
            edits: edits,
            reason: proposal.reason ?? ""
        )
        sheet = .codeRepair
        guard !edits.isEmpty else {
            codeRepair.hint = "模型没有给出具体替换内容（edits）。可以点「Agent 自主诊断」让服务端多轮 Agent 自己读脚本、查手册与知识库后生成补丁。"
            return
        }
        await runCodePreview(generation: generation)
        guard generation == codeRepairGeneration else { return }
        await loadCodeBackups(generation: generation)
    }

    /// 服务端自主诊断 Agent：多轮工具调用（只读检查脚本、查手册、查知识库、读最近自检）
    /// 得出软硬件分流结论；只有判定为学生软件问题时才让补丁生成器产出最小补丁，
    /// 之后仍然要走「确认写入」，客户端不会自动落盘。
    func runCodeAgent() async {
        let generation = codeRepairGeneration
        guard !codeRepair.busy else { return }
        guard !codeRepair.targetPath.isEmpty else { return }
        codeRepair.busy = true
        codeRepair.agentRunning = true
        codeRepair.error = nil
        codeRepair.hint = nil
        codeRepair.planId = nil
        codeRepair.preview = nil
        codeRepair.apply = nil
        codeRepair.rollback = nil
        codeRepair.pendingRollback = nil
        codeRepair.edits = []
        codeRepair.diagnosis = nil
        codeRepair.agentTrace = []
        codeRepair.agentModel = ""
        codeRepair.agentRoundsUsed = nil
        defer {
            if generation == codeRepairGeneration {
                codeRepair.busy = false
                codeRepair.agentRunning = false
            }
        }
        let targetPath = codeRepair.targetPath
        let symptom = codeRepair.reason
        let targetRobot = codeRepair.robotAlias
        do {
            let response: CodeAgentResponse = try await withCodeSession { sessionId in
                try await api.postAgent("/api/code/diagnose", body: CodeAgentBody(
                    sessionId: sessionId,
                    targetPath: targetPath,
                    mode: "auto",
                    symptom: symptom.isEmpty ? nil : symptom,
                    errorText: nil,
                    protocol: "anthropic",
                    maxRounds: 6,
                    robot: targetRobot
                ))
            }
            guard generation == codeRepairGeneration else { return }
            let agent = response.agent
            codeRepair.diagnosis = agent?.diagnosis
            codeRepair.agentTrace = agent?.trace ?? []
            codeRepair.agentModel = agent?.model?.model ?? ""
            codeRepair.agentRoundsUsed = agent?.model?.roundsUsed
            if let mode = agent?.mode, !mode.isEmpty {
                codeRepair.resolvedMode = mode
            }
            if let path = agent?.targetPath, !path.isEmpty {
                codeRepair.targetPath = path
            }
            guard let diagnosis = agent?.diagnosis else {
                codeRepair.error = "Agent 没有返回结构化结论。"
                return
            }
            guard diagnosis.shouldRepairCode == true else {
                codeRepair.hint = "Agent 判定不需要改学生代码（\(categoryLabel(diagnosis.faultCategory))）。下面是它的判断依据。"
                toast("Agent 诊断完成", diagnosis.summary ?? "", tone: "warn")
                return
            }
            let mode = codeRepair.resolvedMode.isEmpty ? "auto" : codeRepair.resolvedMode
            let fixTarget = codeRepair.targetPath
            let fix: CodeFixResponse
            do {
                fix = try await withCodeSession { sessionId in
                    try await api.postAgent("/api/code/generate-fix", body: CodeFixBody(
                        sessionId: sessionId,
                        targetPath: fixTarget,
                        mode: mode,
                        protocol: "anthropic",
                        maxRounds: 3,
                        robot: targetRobot
                    ))
                }
            } catch let error as APIError where error.code == "DIAGNOSIS_REQUIRED" {
                // 会话在重试中被重建，服务端丢掉了对应的诊断记录；这不是文件问题。
                throw APIError(
                    message: "服务端会话已重建，诊断记录丢失。请再点一次「Agent 自主诊断」。",
                    status: error.status,
                    code: error.code
                )
            }
            guard generation == codeRepairGeneration else { return }
            codeRepair.planId = fix.planId
            codeRepair.preview = fix.fixer?.proposedPatch?.preview
            codeRepair.edits = fix.fixer?.proposedPatch?.edits ?? []
            if let reason = fix.fixer?.proposedPatch?.reason, !reason.isEmpty {
                codeRepair.reason = reason
            }
            toast("Agent 已生成补丁", "请核对下方 Diff 后再确认写入", tone: "ok")
            await loadCodeBackups(generation: generation)
        } catch {
            guard generation == codeRepairGeneration else { return }
            codeRepair.error = error.localizedDescription
            toast("Agent 诊断失败", error.localizedDescription, tone: "fail")
        }
    }

    func categoryLabel(_ category: String?) -> String {
        switch category {
        case "student_software": return "学生软件问题"
        case "robot_software": return "机器人软件问题"
        case "suspected_device": return "疑似硬件"
        default: return "证据不足"
        }
    }

    func categoryTone(_ category: String?) -> String {
        switch category {
        case "student_software": return "orange"
        case "robot_software": return "blue"
        case "suspected_device": return "red"
        default: return "muted"
        }
    }

    func runCodePreview() async {
        await runCodePreview(generation: codeRepairGeneration)
    }

    private func runCodePreview(generation: Int) async {
        guard generation == codeRepairGeneration else { return }
        guard !codeRepair.busy else { return }
        guard !codeRepair.targetPath.isEmpty else { return }
        guard !codeRepair.edits.isEmpty else {
            codeRepair.error = "没有可预览的替换内容（edits）。"
            return
        }
        codeRepair.busy = true
        codeRepair.error = nil
        codeRepair.hint = nil
        codeRepair.planId = nil
        codeRepair.preview = nil
        codeRepair.apply = nil
        codeRepair.rollback = nil
        codeRepair.pendingRollback = nil
        let targetPath = codeRepair.targetPath
        let edits = codeRepair.edits
        let reason = codeRepair.reason
        let targetRobot = codeRepair.robotAlias
        do {
            let response: CodePreviewResponse = try await withCodeSession { sessionId in
                try await api.post("/api/code/preview", body: CodePreviewBody(
                    sessionId: sessionId,
                    targetPath: targetPath,
                    mode: "auto",
                    edits: edits,
                    reason: reason.isEmpty ? nil : reason,
                    robot: targetRobot
                ))
            }
            guard generation == codeRepairGeneration else { return }
            codeRepair.planId = response.planId
            codeRepair.preview = response.preview
            if let mode = response.preview?.mode, !mode.isEmpty {
                codeRepair.resolvedMode = mode
            }
            if let normalized = response.preview?.targetPath, !normalized.isEmpty {
                codeRepair.targetPath = normalized
            }
        } catch {
            guard generation == codeRepairGeneration else { return }
            codeRepair.error = error.localizedDescription
        }
        if generation == codeRepairGeneration {
            codeRepair.busy = false
        }
    }

    func applyCodeRepair() async {
        let generation = codeRepairGeneration
        guard !codeRepair.busy else { return }
        guard let preview = codeRepair.preview, let planId = codeRepair.planId else {
            codeRepair.error = "没有有效的补丁预览计划，请先重新预览。"
            return
        }
        guard preview.canApply == true else {
            codeRepair.error = "当前补丁未通过预检，服务端会拒绝写入。"
            return
        }
        codeRepair.busy = true
        codeRepair.error = nil
        codeRepair.pendingRollback = nil
        let baseHash = preview.baseHash
        do {
            let response: CodeApplyResponse = try await withCodeSession { sessionId in
                try await api.post("/api/code/apply", body: CodeApplyBody(
                    sessionId: sessionId,
                    planId: planId,
                    expectedBaseHash: baseHash,
                    confirm: true,
                    autoRollbackOnVerifyFail: nil
                ))
            }
            guard generation == codeRepairGeneration else { return }
            codeRepair.apply = response.apply
            codeRepair.planId = nil
            codeRepair.preview = nil
            codeRepair.rollback = nil
            if let apply = response.apply {
                if let path = apply.targetPath, !path.isEmpty { codeRepair.targetPath = path }
                if let mode = apply.mode, !mode.isEmpty { codeRepair.resolvedMode = mode }
                switch apply.verificationStatus {
                case "static_verified":
                    toast("补丁已写入", "静态复测通过；不会自动运行脚本，请现场验证后再运行", tone: "ok")
                case "partial_motion_unverified":
                    toast("补丁已写入", "静态复测通过，但脚本涉及运动；不会自动运行", tone: "warn")
                case "static_failed":
                    toast(
                        "补丁已写入但复测未通过",
                        apply.autoRolledBack == true ? "已自动回滚" : "请检查结果并决定是否回滚",
                        tone: "fail"
                    )
                default:
                    toast("补丁已写入", apply.status ?? "", tone: "ok")
                }
            } else {
                toast("补丁已写入", "", tone: "ok")
            }
            await loadCodeBackups(generation: generation)
            await loadReports(force: true)
        } catch {
            guard generation == codeRepairGeneration else { return }
            let timedOut = (error as? APIError)?.code == "CLIENT_TIMEOUT"
            codeRepair.error = error.localizedDescription
            if timedOut {
                // 请求超时但服务端可能已写入：撤掉一次性计划按钮，刷新备份让用户核对，避免重复提交。
                codeRepair.planId = nil
                codeRepair.preview = nil
                toast("写入请求超时", "服务端可能已完成写入；请刷新备份确认，不要重复提交", tone: "warn")
                await loadCodeBackups(generation: generation)
                await loadReports(force: true)
            } else {
                toast("写入失败", error.localizedDescription, tone: "fail")
            }
        }
        if generation == codeRepairGeneration {
            codeRepair.busy = false
        }
    }

    func requestCodeRollback(_ backup: CodeBackupInfo) {
        codeRepair.pendingRollback = backup
        codeRepair.error = nil
    }

    func cancelCodeRollback() {
        codeRepair.pendingRollback = nil
    }

    func confirmCodeRollback() async {
        let generation = codeRepairGeneration
        guard !codeRepair.busy else { return }
        guard let backup = codeRepair.pendingRollback else { return }
        let backupPath = backup.backupPath ?? ""
        let targetPath = (backup.targetPath?.isEmpty == false ? backup.targetPath : nil) ?? codeRepair.targetPath
        guard !backupPath.isEmpty, !targetPath.isEmpty else {
            codeRepair.error = "备份记录缺少路径，无法回滚。"
            return
        }
        codeRepair.busy = true
        codeRepair.error = nil
        let mode = backup.mode ?? (codeRepair.resolvedMode.isEmpty ? nil : codeRepair.resolvedMode)
        do {
            let response: CodeRollbackResponse = try await withCodeSession { sessionId in
                try await api.post("/api/code/rollback", body: CodeRollbackBody(
                    sessionId: sessionId,
                    targetPath: targetPath,
                    backupPath: backupPath,
                    mode: mode,
                    confirm: true,
                    robot: codeRepair.robotAlias
                ))
            }
            guard generation == codeRepairGeneration else { return }
            codeRepair.rollback = response.rollback
            codeRepair.pendingRollback = nil
            codeRepair.apply = nil
            codeRepair.preview = nil
            codeRepair.planId = nil
            toast("已回滚到备份", Fmt.fileName(backupPath), tone: "ok")
            await loadCodeBackups(generation: generation)
            await loadReports(force: true)
        } catch {
            guard generation == codeRepairGeneration else { return }
            codeRepair.error = error.localizedDescription
            toast("回滚失败", error.localizedDescription, tone: "fail")
        }
        if generation == codeRepairGeneration {
            codeRepair.busy = false
        }
    }

    func loadCodeBackups() async {
        await loadCodeBackups(generation: codeRepairGeneration)
    }

    private func loadCodeBackups(generation: Int) async {
        guard generation == codeRepairGeneration, !codeRepair.targetPath.isEmpty else { return }
        let targetPath = codeRepair.targetPath
        // 多机器人：远端备份按目标机器人 host 隔离；未指定别名但处于 remote 时以主机器人过滤。
        let robotSelector: String? = codeRepair.robotAlias
            ?? (codeRepair.resolvedMode == "remote" ? "primary" : nil)
        do {
            let response: CodeBackupsResponse = try await withCodeSession { sessionId in
                var query = [
                    URLQueryItem(name: "sessionId", value: sessionId),
                    URLQueryItem(name: "targetPath", value: targetPath)
                ]
                if let robotSelector, !robotSelector.isEmpty {
                    query.append(URLQueryItem(name: "robot", value: robotSelector))
                }
                return try await api.get("/api/code/backups", query: query)
            }
            guard generation == codeRepairGeneration, codeRepair.targetPath == targetPath else { return }
            codeRepair.backups = response.backups ?? []
        } catch {
            // 备份列表是辅助信息，读取失败不打断预览/写入主流程
        }
    }

    // MARK: - 服务端会话

    private func codeRepairServerSessionId() async throws -> String {
        if !codeRepair.serverSessionId.isEmpty { return codeRepair.serverSessionId }
        guard let session = activeSession else {
            throw APIError(message: "本地会话不存在", status: nil, code: nil)
        }
        let id = try await ensureServerSessionReady(session.id)
        codeRepair.serverSessionId = id
        return id
    }

    /// 仅当 404 来自「会话不存在或已过期」（服务端无业务 code）时重建会话并重试一次；
    /// FILE_NOT_FOUND / BACKUP_NOT_FOUND 等业务 404 必须原样返回，不能丢失旧会话的 plan 与备份。
    private func withCodeSession<T>(_ work: (String) async throws -> T) async throws -> T {
        let first = try await codeRepairServerSessionId()
        do {
            return try await work(first)
        } catch let error as APIError where error.status == 404 && error.code == nil {
            if let idx = activeSessionIndex {
                sessions[idx].serverId = nil
                sessions[idx].serverConnectKey = nil
            }
            codeRepair.serverSessionId = ""
            let second = try await codeRepairServerSessionId()
            return try await work(second)
        }
    }
}
