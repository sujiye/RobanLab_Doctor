import Foundation

// MARK: - 标准运动测试（/api/motion/*）

@MainActor
extension AppState {
    /// 当前会话对应的服务端会话 id；没有本地会话时自动建一个，确保只读登记与会话草稿可用。
    func motionServerSessionId() async throws -> String {
        if activeSession == nil { createSession() }
        guard let session = activeSession else {
            throw APIError(message: "本地会话不存在", status: nil, code: nil)
        }
        return try await ensureServerSessionReady(session.id)
    }

    /// 服务端会话过期（404 且没有业务 code）时重建会话并重试一次（与代码修复一致）。
    func withMotionSession<T>(_ work: (String) async throws -> T) async throws -> T {
        let first = try await motionServerSessionId()
        do {
            return try await work(first)
        } catch let error as APIError where error.status == 404 && error.code == nil {
            if let idx = activeSessionIndex {
                sessions[idx].serverId = nil
                sessions[idx].serverConnectKey = nil
            }
            let second = try await motionServerSessionId()
            return try await work(second)
        }
    }

    /// 当前主机器人的会话键（id|host|port），用于防止迟到的故障确认/清除响应落到已切换的机器人上。
    func motionSessionRobotKey() -> String {
        guard let robot = activeSession?.robots.first else { return "" }
        return "\(robot.id ?? "")|\(robot.host)|\(robot.port)"
    }

    // MARK: 目录与用例

    func loadMotion(force: Bool = false) async {
        if motion.loading { return }
        if motion.registry != nil && !force {
            if motion.casePreview == nil, !motion.selectedCaseId.isEmpty {
                await selectMotionCase(motion.selectedCaseId)
            }
            await loadMotionExecutions()
            return
        }
        motion.loading = true
        motion.error = nil
        do {
            let registry: MotionRegistry = try await api.get("/api/motion/registry")
            motion.registry = registry
            let cases = registry.allCases
            let inPublic = cases.contains(where: { $0.testId == motion.selectedCaseId })
            let planIds = Set(((motion.plan?.allSteps ?? []) + (motion.plan?.suspendedUpgradeSteps ?? [])).compactMap(\.testId))
            let inActiveFlow = !motion.selectedCaseId.isEmpty && (
                planIds.contains(motion.selectedCaseId)
                || motion.prepared?.testCase?.testId == motion.selectedCaseId
                || motion.casePreview?.testCase?.testId == motion.selectedCaseId
            )
            var selectionChanged = false
            if !inPublic && !inActiveFlow {
                let preferredId = registry.defaultCaseId ?? "CP-ARMS-FULL"
                let nextId = cases.first(where: { $0.testId == preferredId })?.testId ?? cases.first?.testId ?? "CP-ARMS-FULL"
                selectionChanged = nextId != motion.selectedCaseId
                motion.selectedCaseId = nextId
                if selectionChanged {
                    motion.prepared = nil
                    motion.casePreview = nil
                    motion.prepareError = nil
                }
            }
            motion.loading = false
            await loadMotionExecutions()
            if !motion.selectedCaseId.isEmpty && (selectionChanged || motion.casePreview == nil) {
                await selectMotionCase(motion.selectedCaseId)
            }
        } catch {
            motion.loading = false
            motion.error = error.localizedDescription
            toast("运动测试目录加载失败", error.localizedDescription, tone: "fail")
        }
    }

    func selectMotionCase(_ testId: String) async {
        let trimmed = testId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        motion.selectedCaseId = trimmed
        motion.caseGeneration &+= 1
        motion.prepareGeneration &+= 1
        let generation = motion.caseGeneration
        motion.caseLoading = true
        motion.caseError = nil
        motion.preparing = false
        motion.prepared = nil
        motion.prepareError = nil
        motion.prepareAlternatives = []
        motion.prepareBlockedJointIds = []
        motion.prepareDecisionReason = nil
        motion.prepareNeedsSuspension = nil
        motion.paramAmplitude = ""
        motion.paramSpeed = ""
        motion.paramScale = ""
        motion.approval.reset(keys: [])
        if !motion.executing {
            motion.executeError = nil
            motion.cancelState = nil
        }
        motion.cancelError = nil
        motion.record = nil
        do {
            let preview: MotionPrepared = try await api.get(
                "/api/motion/case",
                query: [URLQueryItem(name: "id", value: trimmed)]
            )
            guard generation == motion.caseGeneration, motion.selectedCaseId == trimmed else { return }
            motion.casePreview = preview
            motion.caseError = nil
        } catch {
            guard generation == motion.caseGeneration else { return }
            motion.casePreview = nil
            motion.caseError = error.localizedDescription
        }
        if generation == motion.caseGeneration {
            motion.caseLoading = false
        }
    }

    func loadMotionExecutions() async {
        do {
            let response: MotionExecutionsResponse = try await withMotionSession { sessionId in
                try await api.get(
                    "/api/motion/executions",
                    query: [URLQueryItem(name: "sessionId", value: sessionId)]
                )
            }
            motion.executions = (response.executions ?? []).map { $0.unwrapped }
            motion.persistedExecutions = (response.persistedExecutions ?? []).map { $0.unwrapped }
        } catch {
            // 历史记录是辅助信息，读取失败不打断主流程。
        }
    }

    // MARK: 故障申报解析与确认

    func parseMotionFaults() async {
        let text = motion.faultText.trimmingCharacters(in: .whitespacesAndNewlines)
        motion.faultText = text
        guard !text.isEmpty else {
            toast("请先填写故障描述", "例如：右胳膊平举抬不起来，左膝盖弯不了", tone: "warn")
            return
        }
        guard !motion.faultParsing else { return }
        motion.faultParsing = true
        motion.faultError = nil
        motion.faultGeneration &+= 1
        let generation = motion.faultGeneration
        do {
            let result: MotionFaultDraft = try await withMotionSession { sessionId in
                try await api.post(
                    "/api/motion/parse-faults",
                    body: MotionParseFaultsBody(
                        sessionId: sessionId,
                        text: text,
                        supportMode: motion.supportMode,
                        llmMode: motion.faultLlmMode
                    )
                )
            }
            guard generation == motion.faultGeneration else { return }
            motion.faultParsing = false
            motion.faultError = nil
            motion.faultDraft = result
            let known = result.mergedDisabledJointIds ?? result.resolvedJointIds ?? []
            motion.selectedJoints = MotionTestOptions.normalizeJoints(known)
            motion.confirmation = nil
            motion.plan = nil
            motion.planError = nil
            invalidateMotionPrepared()
            if result.needsClarification == true {
                toast("需要人工核对", "解析存在歧义或未识别片段，请选择最终隔离关节后确认", tone: "warn")
            } else {
                let names = MotionTestOptions.jointList(motion.selectedJoints)
                let source = MotionTestOptions.sourceLabel(result.source)
                toast("故障关节解析完成", "已识别：\(names)（来源：\(source)）", tone: "ok")
            }
        } catch {
            guard generation == motion.faultGeneration else { return }
            motion.faultParsing = false
            motion.faultError = error.localizedDescription
            toast("解析失败", error.localizedDescription, tone: "fail")
        }
    }

    /// 手动切换/候选添加隔离关节：选择变化会使旧确认、旧方案和预演失效。
    func toggleMotionJoint(_ id: Int) {
        guard (1...22).contains(id) else { return }
        var joints = Set(motion.selectedJoints)
        if joints.contains(id) { joints.remove(id) } else { joints.insert(id) }
        setMotionSelectedJoints(Array(joints))
    }

    func addMotionJoint(_ id: Int) {
        guard (1...22).contains(id) else { return }
        var joints = Set(motion.selectedJoints)
        joints.insert(id)
        if joints.count != motion.selectedJoints.count {
            motion.selectedJoints = MotionTestOptions.normalizeJoints(Array(joints))
            invalidateMotionPrepared()
        }
    }

    func setMotionSelectedJoints(_ ids: [Int]) {
        let next = MotionTestOptions.normalizeJoints(ids)
        guard next != motion.selectedJoints else { return }
        motion.selectedJoints = next
        motion.confirmation = nil
        motion.plan = nil
        motion.planError = nil
        invalidateMotionPrepared()
        motion.executeError = nil
        motion.cancelError = nil
        motion.cancelState = nil
    }

    /// 单点作废当前预演与其全部审批：任何关节/模式/参数/用例变化都必须经过这里，
    /// 保证已勾选的旧审批不可能再被用于新轨迹。
    func invalidateMotionPrepared() {
        motion.prepareGeneration &+= 1
        motion.preparing = false
        motion.prepared = nil
        motion.prepareError = nil
        motion.prepareAlternatives = []
        motion.prepareBlockedJointIds = []
        motion.prepareDecisionReason = nil
        motion.prepareNeedsSuspension = nil
        motion.approval.reset(keys: [])
    }

    /// 切换仿真/实机模式：清除旧预演；切到实机且当前会话未连接机器人时自动打开连接弹窗。
    func setMotionMode(_ mode: String) {
        guard mode == "remote" || mode == "simulate" else { return }
        guard mode != motion.mode else { return }
        motion.mode = mode
        invalidateMotionPrepared()
        if mode == "remote", (activeSession?.robots ?? []).isEmpty {
            openConnect()
        }
    }

    /// 切换支撑工况：清除旧方案与预演并立即重算降级验机队列。
    func setMotionSupportMode(_ mode: String) async {
        guard ["ground_then_suspended", "standing", "suspended"].contains(mode) else { return }
        motion.supportMode = mode
        motion.plan = nil
        motion.planError = nil
        invalidateMotionPrepared()
        await planMotionSuite(silentToast: true)
    }

    /// 快捷预设：解析逗号/顿号/分号分隔的关节编号（仅保留 1…22），设置隔离关节并立即重算验机队列。
    func applyMotionPreset(csv: String) async {
        var ids = Set<Int>()
        let parts = csv.components(separatedBy: CharacterSet(charactersIn: ",，、;； \t\r\n"))
        for part in parts {
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let n = Int(trimmed), (1...22).contains(n) else { continue }
            ids.insert(n)
        }
        motion.selectedJoints = ids.sorted()
        motion.faultDraft = nil
        motion.plan = nil
        motion.planError = nil
        motion.executeError = nil
        motion.cancelError = nil
        motion.cancelState = nil
        invalidateMotionPrepared()
        await planMotionSuite(silentToast: true)
    }

    // MARK: 预演参数

    func setMotionParamAmplitude(_ value: String) {
        motion.prepareError = nil
        if value != motion.paramAmplitude { invalidateMotionPrepared() }
        motion.paramAmplitude = value
    }

    func setMotionParamSpeed(_ value: String) {
        motion.prepareError = nil
        if value != motion.paramSpeed { invalidateMotionPrepared() }
        motion.paramSpeed = value
    }

    func setMotionParamScale(_ value: String) {
        motion.prepareError = nil
        if value != motion.paramScale { invalidateMotionPrepared() }
        motion.paramScale = value
    }

    /// 填入符合当前用例轨迹类型与实机试运行上限的保守参数。
    func fillMotionSafeParams() {
        let safe = MotionParamValidator.safeParams(testCase: motion.casePreview?.testCase)
        let changed = safe.amplitudeDeg != motion.paramAmplitude
            || safe.speedDegPerSec != motion.paramSpeed
            || safe.scale != motion.paramScale
        if changed { invalidateMotionPrepared() }
        motion.paramAmplitude = safe.amplitudeDeg
        motion.paramSpeed = safe.speedDegPerSec
        motion.paramScale = safe.scale
        motion.prepareError = nil
        toast("已填入安全参数", "已按当前用例类型与实机试运行上限填入，可手动修改", tone: "info")
    }

    func clearMotionParams() {
        let hasAny = !(motion.paramAmplitude.isEmpty && motion.paramSpeed.isEmpty && motion.paramScale.isEmpty)
        if hasAny { invalidateMotionPrepared() }
        motion.paramAmplitude = ""
        motion.paramSpeed = ""
        motion.paramScale = ""
        motion.prepareError = nil
    }

    // MARK: 故障确认与清除

    private func motionFaultOpCurrent(_ opGen: Int, _ localSid: String?, _ robotKey: String) -> Bool {
        opGen == motion.faultOpGeneration && activeSessionID == localSid && motionSessionRobotKey() == robotKey
    }

    private func motionUnlockFaultOp(_ opGen: Int) {
        if opGen == motion.faultOpGeneration { motion.confirming = false }
    }

    func confirmMotionFaults() async {
        guard !motion.confirming else { return }
        let localSid = activeSessionID
        let robotKey = motionSessionRobotKey()
        let draftId = motion.faultDraft?.draftId
        let selected = motion.selectedJoints
        let save = motion.saveToFleet
        let supportMode = motion.supportMode
        let includeHead = motion.includeHead
        let includeArms = motion.includeArms
        let includeLegs = motion.includeLegs
        motion.faultOpGeneration &+= 1
        let opGen = motion.faultOpGeneration
        motion.confirming = true
        motion.planError = nil

        do {
            if !motionFaultOpCurrent(opGen, localSid, robotKey) { motionUnlockFaultOp(opGen); return }
            let (sid, confirmed): (String, MotionConfirmation) = try await withMotionSession { sessionId in
                let result: MotionConfirmation = try await api.post(
                    "/api/motion/confirm-faults",
                    body: MotionConfirmFaultsBody(
                        sessionId: sessionId,
                        confirmedJointIds: selected,
                        clarificationResolved: true,
                        saveToFleet: save,
                        draftId: draftId,
                        clearJointIds: nil
                    )
                )
                return (sessionId, result)
            }
            if !motionFaultOpCurrent(opGen, localSid, robotKey) { motionUnlockFaultOp(opGen); return }
            var refreshedFleet: [FleetRobot]? = nil
            if save || confirmed.savedToFleet == true {
                if let payload: FleetPayload = try? await api.get("/api/fleet") {
                    if let robots = payload.robots { refreshedFleet = robots }
                }
            }
            var plan: MotionPlanSuiteResponse? = nil
            var planErr: String? = nil
            if motionFaultOpCurrent(opGen, localSid, robotKey) {
                do {
                    let joints = MotionTestOptions.normalizeJoints(confirmed.effectiveDisabledJointIds ?? [])
                    plan = try await api.postMotion(
                        "/api/motion/plan-suite",
                        body: MotionPlanSuiteBody(
                            sessionId: sid,
                            disabledJointIds: joints,
                            supportMode: supportMode,
                            includeHead: includeHead,
                            includeArms: includeArms,
                            includeLegs: includeLegs
                        )
                    )
                } catch {
                    planErr = error.localizedDescription
                }
            }
            motionUnlockFaultOp(opGen)
            guard motionFaultOpCurrent(opGen, localSid, robotKey) else { return }
            if let refreshedFleet { fleetRobots = refreshedFleet }
            motion.confirmation = confirmed
            motion.faultDraft = nil
            let eff = MotionTestOptions.normalizeJoints(confirmed.effectiveDisabledJointIds ?? motion.selectedJoints)
            motion.selectedJoints = eff
            motion.plan = plan
            motion.planError = planErr
            motion.planning = false
            invalidateMotionPrepared()
            toast(
                "故障关节确认完成",
                "临时隔离：\(MotionTestOptions.jointList(eff))\(confirmed.savedToFleet == true ? "（已写入台账）" : "")",
                tone: "ok"
            )
        } catch {
            motionUnlockFaultOp(opGen)
            guard motionFaultOpCurrent(opGen, localSid, robotKey) else { return }
            motion.planError = error.localizedDescription
            toast("确认故障关节失败", error.localizedDescription, tone: "fail")
        }
    }

    /// 清除本次会话的临时隔离：先读取最新设备台账，只清除台账之外的临时关节，台账固有故障关节必须保留；
    /// 台账读取/格式/编号/地址任何异常都阻断清除，绝不冒险解除台账里的故障隔离。
    func clearMotionConfirmation() async {
        guard !motion.confirming else { return }
        let localSid = activeSessionID
        let robot = activeSession?.robots.first
        let connectedRobot = robot != nil
        let robotKey = motionSessionRobotKey()
        var currentSet = Set(motion.confirmation?.effectiveDisabledJointIds ?? [])
        currentSet.formUnion(motion.selectedJoints)
        let allCurrent = MotionTestOptions.normalizeJoints(Array(currentSet))
        if !connectedRobot && allCurrent.isEmpty {
            motion.confirmation = nil
            motion.selectedJoints = []
            motion.plan = nil
            invalidateMotionPrepared()
            return
        }
        motion.faultOpGeneration &+= 1
        let opGen = motion.faultOpGeneration
        motion.confirming = true

        var refreshedRobots: [FleetRobot]? = nil
        var fleetFixed = Set<Int>()
        if connectedRobot {
            do {
                let payload: JSONValue = try await api.get("/api/fleet")
                guard let obj = payload.objectValue, let robotsValue = obj["robots"],
                      case .array = robotsValue else {
                    throw MotionFleetLedger.error("设备台账响应格式异常")
                }
                fleetFixed = Set(try MotionFleetLedger.strictDisabledJointIds(
                    robots: robotsValue,
                    robotId: robot?.id ?? "",
                    host: robot?.host ?? ""
                ))
                if let data = try? JSONEncoder().encode(robotsValue),
                   let list = try? JSONDecoder().decode([FleetRobot].self, from: data) {
                    refreshedRobots = list
                }
            } catch {
                motionUnlockFaultOp(opGen)
                if motionFaultOpCurrent(opGen, localSid, robotKey) {
                    toast("清除临时隔离已阻断", "无法获取最新设备台账，未执行清除：\(error.localizedDescription)", tone: "fail")
                }
                return
            }
        }
        if !motionFaultOpCurrent(opGen, localSid, robotKey) { motionUnlockFaultOp(opGen); return }

        let clearing = allCurrent.filter { !fleetFixed.contains($0) }
        if clearing.isEmpty {
            motionUnlockFaultOp(opGen)
            guard motionFaultOpCurrent(opGen, localSid, robotKey) else { return }
            if let refreshedRobots { fleetRobots = refreshedRobots }
            motion.confirmation = nil
            motion.selectedJoints = fleetFixed.sorted()
            motion.plan = nil
            invalidateMotionPrepared()
            if !fleetFixed.isEmpty {
                toast(
                    "已保留台账固有故障关节",
                    "未解除：" + fleetFixed.sorted().map { "J\($0)" }.joined(separator: ", "),
                    tone: "info"
                )
            }
            return
        }

        do {
            let result: MotionConfirmation = try await withMotionSession { sessionId in
                try await api.post(
                    "/api/motion/confirm-faults",
                    body: MotionConfirmFaultsBody(
                        sessionId: sessionId,
                        confirmedJointIds: fleetFixed.sorted(),
                        clarificationResolved: true,
                        saveToFleet: false,
                        draftId: nil,
                        clearJointIds: clearing
                    )
                )
            }
            motionUnlockFaultOp(opGen)
            guard motionFaultOpCurrent(opGen, localSid, robotKey) else { return }
            if let refreshedRobots { fleetRobots = refreshedRobots }
            motion.confirmation = result
            let kept = MotionTestOptions.normalizeJoints(result.effectiveDisabledJointIds ?? [])
            motion.selectedJoints = kept
            motion.faultDraft = nil
            motion.plan = nil
            motion.planError = nil
            invalidateMotionPrepared()
            if !kept.isEmpty {
                toast("已清除临时隔离，保留台账故障关节", kept.map { "J\($0)" }.joined(separator: ", "), tone: "info")
            } else {
                toast("已清除本次会话的临时隔离关节", "", tone: "info")
            }
        } catch {
            motionUnlockFaultOp(opGen)
            guard motionFaultOpCurrent(opGen, localSid, robotKey) else { return }
            toast("清除临时隔离失败", error.localizedDescription, tone: "fail")
        }
    }

    // MARK: 降级验机队列与预演

    @discardableResult
    func planMotionSuite(silentToast: Bool = false) async -> MotionPlanSuiteResponse? {
        guard !motion.planning else { return nil }
        motion.planning = true
        motion.planError = nil
        let selected = motion.selectedJoints
        let supportMode = motion.supportMode
        let includeHead = motion.includeHead
        let includeArms = motion.includeArms
        let includeLegs = motion.includeLegs
        do {
            let result: MotionPlanSuiteResponse = try await withMotionSession { sessionId in
                try await api.post(
                    "/api/motion/plan-suite",
                    body: MotionPlanSuiteBody(
                        sessionId: sessionId,
                        disabledJointIds: selected,
                        supportMode: supportMode,
                        includeHead: includeHead,
                        includeArms: includeArms,
                        includeLegs: includeLegs
                    )
                )
            }
            motion.plan = result
            if !silentToast {
                toast(
                    "降级验机方案已更新",
                    "已生成 \(result.allSteps.count) 步验机队列（隔离 \(MotionTestOptions.jointList(result.disabledJointIds ?? selected))）",
                    tone: "ok"
                )
            }
            if motion.selectedCaseId.isEmpty, let first = result.allSteps.first?.testId {
                motion.selectedCaseId = first
            }
            motion.planning = false
            return result
        } catch {
            motion.planError = error.localizedDescription
            toast("生成方案失败", error.localizedDescription, tone: "fail")
            motion.planning = false
            return nil
        }
    }

    func prepareMotion() async {
        if motion.executing {
            toast("运动正在执行中", "请先等待完成或点击立即取消运动后再生成新计划", tone: "warn")
            return
        }
        let testId = motion.selectedCaseId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !testId.isEmpty else {
            toast("请先选择要预演的用例", "", tone: "warn")
            return
        }
        let mode = motion.mode == "remote" ? "remote" : "simulate"
        let validation = MotionParamValidator.validate(
            amplitudeDeg: motion.paramAmplitude,
            speedDegPerSec: motion.paramSpeed,
            scale: motion.paramScale,
            testCase: motion.casePreview?.testCase,
            mode: mode
        )
        if !validation.error.isEmpty {
            motion.preparing = false
            motion.prepareError = validation.error
            motion.prepareAlternatives = []
            toast("参数填写有误", validation.error, tone: "warn")
            return
        }
        motion.prepareGeneration &+= 1
        let pgen = motion.prepareGeneration
        motion.preparing = true
        motion.prepared = nil
        motion.prepareError = nil
        motion.prepareAlternatives = []
        motion.prepareBlockedJointIds = []
        motion.prepareDecisionReason = nil
        motion.prepareNeedsSuspension = nil
        motion.executeError = nil
        motion.cancelState = nil
        motion.record = nil
        motion.approval.reset(keys: [])
        let disabled = motion.selectedJoints
        let params = validation.params
        do {
            let result: MotionPrepared = try await withMotionSession { sessionId in
                try await api.postMotion(
                    "/api/motion/prepare",
                    body: MotionPrepareBody(
                        sessionId: sessionId,
                        testId: testId,
                        mode: mode,
                        disabledJointIds: disabled,
                        params: params.isEmpty ? nil : params
                    )
                )
            }
            guard pgen == motion.prepareGeneration else { return }
            if motion.executing {
                motion.preparing = false
                return
            }
            motion.preparing = false
            motion.prepared = result
            motion.prepareError = nil
            motion.prepareAlternatives = []
            let serverKeys = result.suspensionKeys?.isEmpty == false ? result.suspensionKeys : nil
            let reqKeys = result.requiredApprovals?.suspensionKeys?.isEmpty == false ? result.requiredApprovals?.suspensionKeys : nil
            let keys = serverKeys ?? reqKeys ?? motion.registry?.allSuspensionKeys ?? MotionTestOptions.suspensionKeys
            motion.approval.reset(keys: keys)
            let modeCn = (result.mode ?? mode) == "remote" ? "远端真机" : "仿真预演"
            toast("预演计划已生成", "\(testId) · \(modeCn)", tone: "ok")
        } catch {
            guard pgen == motion.prepareGeneration else { return }
            motion.preparing = false
            let apiError = error as? APIError
            var alternatives: [MotionRecommendedAlternative] = []
            if let alts = decodeMotionAlternatives(apiError?["recommendedAlternatives"]) {
                alternatives = Array(alts.prefix(6))
            }
            motion.prepareError = error.localizedDescription
            motion.prepareAlternatives = alternatives
            if let blocked = apiError?["blockedJointIds"]?.arrayValue {
                motion.prepareBlockedJointIds = blocked.compactMap(\.intValue)
            } else {
                motion.prepareBlockedJointIds = []
            }
            motion.prepareDecisionReason = apiError?["decisionReason"]?.stringValue
            motion.prepareNeedsSuspension = apiError?["needsSuspension"]?.boolValue
            toast(apiError != nil ? "预演未通过" : "预演失败", error.localizedDescription, tone: "fail")
        }
    }

    private func decodeMotionAlternatives(_ value: JSONValue?) -> [MotionRecommendedAlternative]? {
        guard let value else { return nil }
        if let data = try? JSONEncoder().encode(value),
           let list = try? JSONDecoder().decode([MotionRecommendedAlternative].self, from: data) {
            return list
        }
        if case .array(let items) = value {
            return items.compactMap { item in
                if case .string(let testId) = item {
                    return MotionRecommendedAlternative(testId: testId, title: nil, reason: nil)
                }
                if let data = try? JSONEncoder().encode(item),
                   let alt = try? JSONDecoder().decode(MotionRecommendedAlternative.self, from: data) {
                    return alt
                }
                return nil
            }
        }
        return nil
    }

    // MARK: 审批、执行与取消

    func motionSuspensionKeys(for prepared: MotionPrepared) -> [String] {
        if let keys = prepared.requiredApprovals?.suspensionKeys, !keys.isEmpty { return keys }
        let keys = prepared.suspensionKeys ?? motion.registry?.allSuspensionKeys ?? MotionTestOptions.suspensionKeys
        return keys.isEmpty ? MotionTestOptions.suspensionKeys : keys
    }

    func motionRequiresSuspension(for prepared: MotionPrepared) -> Bool {
        if let flag = prepared.requiredApprovals?.suspensionRequired { return flag }
        return prepared.testCase?.requiresSuspension == true
    }

    func motionRequiresCommissioning(for prepared: MotionPrepared) -> Bool {
        if let flag = prepared.requiredApprovals?.commissioningRequired { return flag }
        let mode = prepared.mode ?? motion.mode
        guard mode == "remote" else { return false }
        return MotionParamValidator.isRemoteTrial(testCase: prepared.testCase, mode: mode)
    }

    func motionApprovalMissing() -> [String] {
        var missing: [String] = []
        if !motion.approval.confirm { missing.append("确认执行") }
        if !motion.approval.motionApproved { missing.append("批准运动") }
        if !motion.approval.previewConfirmed { missing.append("已核对预演轨迹") }
        if !motion.approval.operatorPresent { missing.append("现场操作员在场") }
        if !motion.approval.workspaceClear { missing.append("工作区净空") }
        if !motion.approval.supportConfirmed { missing.append("支撑/吊挂确认") }
        if let prepared = motion.prepared {
            if motionRequiresCommissioning(for: prepared) && !motion.approval.commissioningApproved {
                missing.append("调试试运行批准")
            }
            if motionRequiresSuspension(for: prepared) {
                let keys = motionSuspensionKeys(for: prepared)
                if keys.isEmpty || keys.contains(where: { motion.approval.suspension[$0] != true }) {
                    missing.append("吊挂安全清单全部勾选")
                }
            }
        }
        return missing
    }

    func executeMotion() async {
        guard let prepared = motion.prepared else {
            toast("请先生成预演计划", "", tone: "warn")
            return
        }
        if motion.executing {
            toast("已有运动测试在执行", "请等待当前测试结束或点击立即取消", tone: "warn")
            return
        }
        if motion.preparing {
            toast("正在生成新预演计划", "请等待新预演完成后重新核对审批", tone: "warn")
            return
        }
        guard let planId = prepared.motionPlanId, !planId.isEmpty,
              let testCase = prepared.testCase,
              let hash = prepared.trajectoryHash, !hash.isEmpty else {
            toast("请先生成预演计划", "", tone: "warn")
            return
        }
        let requirement = prepared.requiredApprovals
        var missing: [String] = []
        if !motion.approval.confirm { missing.append("确认执行") }
        if !motion.approval.motionApproved { missing.append("批准运动") }
        if !motion.approval.previewConfirmed { missing.append("已核对预演轨迹") }
        if !motion.approval.operatorPresent { missing.append("现场操作员在场") }
        if !motion.approval.workspaceClear { missing.append("工作区净空") }
        if !motion.approval.supportConfirmed { missing.append("支撑/吊挂确认") }
        let commissioningReq: Bool
        if let flag = requirement?.commissioningRequired {
            commissioningReq = flag
        } else {
            commissioningReq = MotionParamValidator.isRemoteTrial(testCase: testCase, mode: prepared.mode ?? motion.mode)
        }
        if commissioningReq && !motion.approval.commissioningApproved {
            missing.append("调试试运行批准")
        }
        let suspensionReq: Bool
        if let flag = requirement?.suspensionRequired {
            suspensionReq = flag
        } else {
            suspensionReq = testCase.requiresSuspension == true
        }
        let keys = motionSuspensionKeys(for: prepared)
        if suspensionReq {
            if keys.isEmpty || keys.contains(where: { motion.approval.suspension[$0] != true }) {
                missing.append("吊挂安全清单全部勾选")
            }
        }
        if !missing.isEmpty {
            toast("请先完成审批勾选", "缺少：" + missing.joined(separator: "、"), tone: "warn")
            return
        }
        let stopPlan = motion.approval.stopPlan.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stopPlan.isEmpty else {
            toast("请填写立即停止方式", "", tone: "warn")
            return
        }
        // 快照本次审批与预演计划里的隔离关节：请求期间的界面变化不得改变正在提交的授权内容。
        let approval = motion.approval
        let debug = motion.debug
        let disabledJoints = MotionTestOptions.normalizeJoints(prepared.disabledJointIds ?? motion.selectedJoints)
        let effectiveMode = prepared.mode ?? motion.mode
        var checklist: [String: Bool] = [:]
        for key in keys where approval.suspension[key] == true {
            checklist[key] = true
        }
        motion.executionGeneration &+= 1
        let generation = motion.executionGeneration
        motion.executing = true
        motion.canceling = false
        motion.executeError = nil
        motion.cancelError = nil
        motion.cancelState = nil
        motion.executingPlanId = planId
        motion.executingTestId = testCase.testId
        motion.executingSessionId = nil
        refreshRuntimeFlags()
        do {
            let sessionId = try await motionServerSessionId()
            guard generation == motion.executionGeneration else { return }
            motion.executingSessionId = sessionId
            let body = MotionExecuteBody(
                sessionId: sessionId,
                motionPlanId: planId,
                mode: effectiveMode,
                testId: testCase.testId,
                trajectoryHash: hash,
                confirm: approval.confirm,
                motionApproved: approval.motionApproved,
                previewConfirmed: approval.previewConfirmed,
                operatorPresent: approval.operatorPresent,
                workspaceClear: approval.workspaceClear,
                supportConfirmed: approval.supportConfirmed,
                commissioningApproved: approval.commissioningApproved,
                stopPlan: stopPlan,
                suspensionChecklist: checklist,
                debug: debug,
                disabledJointIds: disabledJoints
            )
            let response: MotionExecutionRecord = try await api.postMotion("/api/motion/execute", body: body)
            guard generation == motion.executionGeneration else { return }
            motion.executing = false
            motion.canceling = false
            motion.executingPlanId = nil
            motion.executingSessionId = nil
            motion.executingTestId = nil
            motion.executeError = nil
            let record = response.unwrapped
            motion.record = record
            motion.prepared = nil
            motion.cancelState = record.result?.cancelState
            motion.observation.reset()
            refreshRuntimeFlags()
            motionPostExecuteToast(record, fallbackMode: effectiveMode)
            await loadMotionExecutions()
        } catch {
            guard generation == motion.executionGeneration else { return }
            motion.executing = false
            motion.canceling = false
            motion.executingPlanId = nil
            motion.executingSessionId = nil
            motion.executingTestId = nil
            motion.executeError = error.localizedDescription
            refreshRuntimeFlags()
            toast("运动执行失败", error.localizedDescription, tone: "fail")
        }
    }

    /// 执行结束提示：区分停止状态未知、控制权未释放、取消中止、执行器报错与正常完成（与 Windows motion.py 一致）。
    private func motionPostExecuteToast(_ record: MotionExecutionRecord, fallbackMode: String) {
        let cs = record.effectiveCancelState ?? ""
        let ctrlRel = record.effectiveControlReleased
        let isRemote = (record.mode ?? fallbackMode) == "remote"
        let errs = record.effectiveErrors.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if cs == "stop_unconfirmed_check_on_site" || (isRemote && ctrlRel == nil && errs.isEmpty) {
            toast("运动停止状态未知", "运动停止状态未知，请立即现场核对并按停止预案处置", tone: "fail")
        } else if ctrlRel == false {
            toast("执行器已停止（控制权未释放）", "机器人控制权尚未释放，请立即现场核对并按停止预案处置", tone: "fail")
        } else if record.effectiveCancelled {
            if cs == "control_released" && ctrlRel == true {
                toast("运动已安全中止", "机器人控制权已确认释放", tone: "warn")
            } else if cs == "executor_stopped" && ctrlRel == true {
                toast("运动已中止", "仿真执行器已安全停止", tone: "warn")
            } else {
                toast("运动停止状态未知", "运动停止状态未知，请立即现场核对并按停止预案处置", tone: "fail")
            }
        } else if !errs.isEmpty {
            let hints = errs.map { MotionTestOptions.motionErrorHint($0) }
            toast(isRemote ? "实机运动测试中止" : "仿真预演中止", hints.joined(separator: "；"), tone: "fail")
        } else {
            let verdict = record.effectiveVerdict
            let triage = record.effectiveTriage
            toast(
                isRemote ? "实机运动测试完成" : "仿真演练完成",
                "判定：\(MotionTestOptions.verdictLabel(verdict)) · 归因：\(MotionTestOptions.triageLabel(triage))",
                tone: verdict == "pass" ? "ok" : "warn"
            )
        }
    }

    func cancelMotion() async {
        guard motion.executing, !motion.canceling else { return }
        guard let planId = motion.executingPlanId ?? motion.prepared?.motionPlanId, !planId.isEmpty else {
            toast("当前没有可取消的运动计划", "", tone: "warn")
            return
        }
        let generation = motion.executionGeneration
        motion.canceling = true
        motion.cancelError = nil
        do {
            let sessionId: String
            if let existing = motion.executingSessionId, !existing.isEmpty {
                sessionId = existing
            } else {
                sessionId = try await motionServerSessionId()
            }
            let result: MotionCancelResponse = try await api.post(
                "/api/motion/cancel",
                body: MotionCancelBody(sessionId: sessionId, motionPlanId: planId)
            )
            // 防止迟到的取消响应覆盖已结束的执行终态或污染下一轮执行。
            guard generation == motion.executionGeneration,
                  motion.executing,
                  motion.executingPlanId == planId else { return }
            motion.canceling = false
            if let state = result.cancelState, !state.isEmpty {
                motion.cancelState = state
            }
            let message = (result.message?.isEmpty == false ? result.message : nil) ?? "已发送取消信号，等待执行器停止"
            let tone = result.cancelState == "stop_unconfirmed_check_on_site" ? "fail" : "warn"
            toast("运动取消请求已受理", message, tone: tone)
        } catch {
            guard generation == motion.executionGeneration,
                  motion.executing,
                  motion.executingPlanId == planId else { return }
            motion.canceling = false
            motion.cancelError = error.localizedDescription
            toast("取消请求失败", error.localizedDescription, tone: "fail")
        }
    }

    // MARK: 人工观察与历史记录

    func submitMotionObservation() async {
        guard !motion.observing else { return }
        guard let record = motion.record, let executionId = record.executionId, !executionId.isEmpty else {
            toast("请先完成一次运动测试或选择历史记录", "", tone: "warn")
            return
        }
        motion.observing = true
        motion.observeError = nil
        let observation = motion.observation.payload
        do {
            let updated: MotionExecutionRecord = try await withMotionSession { sessionId in
                try await api.post(
                    "/api/motion/observe",
                    body: MotionObserveBody(
                        sessionId: sessionId,
                        executionId: executionId,
                        observation: observation
                    )
                )
            }
            let merged = updated.unwrapped
            motion.record = merged
            let verdict = merged.effectiveVerdict
            let triage = merged.effectiveTriage
            toast(
                "人工观察评估",
                "观察已记录：\(MotionTestOptions.verdictLabel(verdict)) / \(MotionTestOptions.triageLabel(triage))",
                tone: verdict == "pass" ? "ok" : "warn"
            )
            await loadMotionExecutions()
        } catch {
            motion.observeError = error.localizedDescription
            toast("观察提交失败", error.localizedDescription, tone: "fail")
        }
        motion.observing = false
    }

    func selectMotionRecord(_ record: MotionExecutionRecord) {
        let merged = record.unwrapped
        motion.record = merged
        motion.observeError = nil
        motion.executeError = nil
        motion.cancelError = nil
        motion.cancelState = merged.effectiveCancelState
        if let obs = merged.effectiveObservation {
            motion.observation.physicalMotionMatchesPreview = obs.physicalMotionMatchesPreview
            motion.observation.directionCorrect = obs.directionCorrect
            motion.observation.visiblePoseOffset = obs.visiblePoseOffset
            motion.observation.unusualNoiseOrSlip = obs.unusualNoiseOrSlip
            motion.observation.inabilityToHold = obs.inabilityToHold
            motion.observation.notes = obs.notes ?? ""
        } else {
            motion.observation.reset()
        }
    }

    // MARK: 模型动作卡

    func handleMotionProposal(params: JSONValue?, fallbackReason: String) async {
        let dict = params?.objectValue
        if let mode = dict?["supportMode"]?.stringValue,
           ["standing", "suspended", "ground_then_suspended"].contains(mode) {
            motion.supportMode = mode
        }
        if let text = dict?["text"]?.stringValue, !text.isEmpty {
            motion.faultText = text
        }
        if let arr = dict?["resolvedJointIds"]?.arrayValue {
            motion.selectedJoints = MotionTestOptions.normalizeJoints(arr.compactMap(\.intValue))
            motion.confirmation = nil
            motion.plan = nil
            invalidateMotionPrepared()
        }
        await loadMotion()
        if let draftId = dict?["draftId"]?.stringValue, !draftId.isEmpty {
            do {
                let draft: MotionFaultDraft = try await withMotionSession { sessionId in
                    try await api.get(
                        "/api/motion/fault-draft",
                        query: [
                            URLQueryItem(name: "sessionId", value: sessionId),
                            URLQueryItem(name: "draftId", value: draftId)
                        ]
                    )
                }
                motion.faultDraft = draft
                let merged = draft.mergedDisabledJointIds ?? draft.resolvedJointIds ?? motion.selectedJoints
                motion.selectedJoints = MotionTestOptions.normalizeJoints(merged)
                motion.confirmation = nil
                motion.plan = nil
                invalidateMotionPrepared()
            } catch {
                toast("故障申报草稿已失效", error.localizedDescription, tone: "warn")
            }
        } else if let text = dict?["text"]?.stringValue, !text.isEmpty {
            await parseMotionFaults()
        }
        if !fallbackReason.isEmpty {
            toast("已打开运动测试页并填入模型建议的故障关节，请核对后确认。", "", tone: "info")
        }
    }
}
