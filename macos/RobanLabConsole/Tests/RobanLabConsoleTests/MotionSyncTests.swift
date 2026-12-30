import XCTest
@testable import RobanLabConsole

/// 运动测试同步回归：参数校验、安全参数、错误码提示、台账固有关节严格校验与预演作废逻辑。
final class MotionSyncTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func jsonValue(_ json: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
    }

    // MARK: - 参数校验

    private let waypointCaseJSON = """
    {"testId":"WP-01","lifecycle":"draft","allowCommissioning":true,"trajectorySpec":{"targetWaypoints":[[0,0,0],[1,0,0]],"maxSpeedDegPerSec":30}}
    """
    private let legacyTrialCaseJSON = """
    {"testId":"L-01","lifecycle":"draft","allowCommissioning":true,"trajectorySpec":{"amplitudeDeg":30,"maxSpeedDegPerSec":30}}
    """

    func testTrajectorySpecTargetWaypointsDecoding() throws {
        let waypoint = try decode(MotionCase.self, waypointCaseJSON)
        XCTAssertTrue(waypoint.trajectorySpec?.hasWaypoints == true)
        let legacy = try decode(MotionCase.self, legacyTrialCaseJSON)
        XCTAssertFalse(legacy.trajectorySpec?.hasWaypoints == true)
        let empty = try decode(MotionCase.self, #"{"testId":"E-01","trajectorySpec":{"targetWaypoints":[]}}"#)
        XCTAssertFalse(empty.trajectorySpec?.hasWaypoints == true)
    }

    func testParamValidatorWaypointFiltersLegacyKey() throws {
        let tc = try decode(MotionCase.self, waypointCaseJSON)
        let ok = MotionParamValidator.validate(
            amplitudeDeg: "10", speedDegPerSec: "10", scale: "0.6", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(ok.error, "")
        XCTAssertEqual(ok.params, MotionParamsPayload(amplitudeDeg: nil, speedDegPerSec: 10, scale: 0.6))

        // 新轨迹传旧参数 amplitudeDeg 会被忽略，不会进入 payload。
        let noScale = MotionParamValidator.validate(
            amplitudeDeg: "15", speedDegPerSec: "", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(noScale.error, "")
        XCTAssertNil(noScale.params.amplitudeDeg)
        XCTAssertNil(noScale.params.scale)
        XCTAssertNil(noScale.params.speedDegPerSec)

        let badScale = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "", scale: "0.2", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(badScale.error, "缩放倍率 scale 需在 0.25 – 1 之间（例如 0.5）")
        XCTAssertNil(badScale.params.scale)

        let tooBigScale = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "", scale: "1.5", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(tooBigScale.error, "缩放倍率 scale 需在 0.25 – 1 之间（例如 0.5）")
    }

    func testParamValidatorLegacyKeyAndLimits() throws {
        let tc = try decode(MotionCase.self, legacyTrialCaseJSON)
        let ok = MotionParamValidator.validate(
            amplitudeDeg: "10", speedDegPerSec: "10", scale: "0.5", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(ok.error, "")
        XCTAssertEqual(ok.params, MotionParamsPayload(amplitudeDeg: 10, speedDegPerSec: 10, scale: nil))

        let badAmp = MotionParamValidator.validate(
            amplitudeDeg: "1", speedDegPerSec: "", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(badAmp.error, "幅度 amplitudeDeg 必须不小于 2°（例如 10）")

        let badSpeed = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "1", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(badSpeed.error, "速度 speedDegPerSec 必须不小于 2°/s（例如 10）")

        let overMax = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "31", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(overMax.error, "速度 speedDegPerSec 不能超过当前用例上限 30°/s（例如 10）")

        let notNumber = MotionParamValidator.validate(
            amplitudeDeg: "abc", speedDegPerSec: "", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(notNumber.error, "幅度「abc」格式不正确，请只填写数字（例如 0.5 或 10）")

        let notFinite = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "inf", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(notFinite.error, "速度必须是有限数字")

        // 多个错误用「；」拼接。
        let multi = MotionParamValidator.validate(
            amplitudeDeg: "x", speedDegPerSec: "1", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(
            multi.error,
            "幅度「x」格式不正确，请只填写数字（例如 0.5 或 10）；速度 speedDegPerSec 必须不小于 2°/s（例如 10）"
        )
    }

    func testParamValidatorRemoteTrialCaps() throws {
        let tc = try decode(MotionCase.self, legacyTrialCaseJSON)
        // 留空沿用默认 30° / 30°/s：两项都超实机试运行上限。
        let defaults = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "", scale: "", testCase: tc, mode: "remote"
        )
        XCTAssertEqual(
            defaults.error,
            "实机试运行幅度上限为 20°（留空会沿用默认 30°），请填写幅度（例如 10）或点击「填入安全参数」；实机试运行速度上限为 20°/s（留空会沿用默认 30°/s），请填写速度（例如 10）"
        )

        let explicitSpeed = MotionParamValidator.validate(
            amplitudeDeg: "15", speedDegPerSec: "25", scale: "", testCase: tc, mode: "remote"
        )
        XCTAssertEqual(explicitSpeed.error, "实机试运行速度上限为 20°/s（当前填写 25°/s），请填写速度（例如 10）")
        XCTAssertEqual(explicitSpeed.params.amplitudeDeg, 15)
        // 与 Windows _validate_motion_params 一致：25°/s 在用例上限 30 内仍会放入过滤后的 payload，
        // 但存在 error 时 prepareMotion 会直接阻断，不会把请求发给服务端。
        XCTAssertEqual(explicitSpeed.params.speedDegPerSec, 25)

        let explicitAmp = MotionParamValidator.validate(
            amplitudeDeg: "25", speedDegPerSec: "10", scale: "", testCase: tc, mode: "remote"
        )
        XCTAssertEqual(explicitAmp.error, "实机试运行幅度上限为 20°（当前填写 25°），请填写幅度（例如 10）或点击「填入安全参数」")

        let safe = MotionParamValidator.validate(
            amplitudeDeg: "10", speedDegPerSec: "10", scale: "", testCase: tc, mode: "remote"
        )
        XCTAssertEqual(safe.error, "")

        // 仿真模式不套用实机试运行上限。
        let simulate = MotionParamValidator.validate(
            amplitudeDeg: "", speedDegPerSec: "", scale: "", testCase: tc, mode: "simulate"
        )
        XCTAssertEqual(simulate.error, "")

        // 已获批用例（hardware_approved / enabled / approved）不套用试运行上限。
        for lifecycle in ["approved", "hardware_approved", "enabled"] {
            let approvedCase = try decode(MotionCase.self, """
            {"testId":"A-01","lifecycle":"\(lifecycle)","allowCommissioning":true,"trajectorySpec":{"amplitudeDeg":30,"maxSpeedDegPerSec":30}}
            """)
            XCTAssertFalse(MotionParamValidator.isRemoteTrial(testCase: approvedCase, mode: "remote"))
            let result = MotionParamValidator.validate(
                amplitudeDeg: "", speedDegPerSec: "", scale: "", testCase: approvedCase, mode: "remote"
            )
            XCTAssertEqual(result.error, "")
        }
        XCTAssertTrue(MotionParamValidator.isRemoteTrial(testCase: tc, mode: "remote"))
        XCTAssertFalse(MotionParamValidator.isRemoteTrial(testCase: tc, mode: "simulate"))
        let noCommissioning = try decode(MotionCase.self, """
        {"testId":"N-01","lifecycle":"draft","trajectorySpec":{"amplitudeDeg":30,"maxSpeedDegPerSec":30}}
        """)
        XCTAssertFalse(MotionParamValidator.isRemoteTrial(testCase: noCommissioning, mode: "remote"))
    }

    func testSafeParams() throws {
        let waypointMax30 = try decode(MotionCase.self, waypointCaseJSON)
        let w1 = MotionParamValidator.safeParams(testCase: waypointMax30)
        XCTAssertEqual(w1, MotionSafeParams(amplitudeDeg: "", speedDegPerSec: "15", scale: "0.5"))

        let waypointMax8 = try decode(MotionCase.self, """
        {"testId":"WP-02","trajectorySpec":{"targetWaypoints":[[0,0,0]],"maxSpeedDegPerSec":8}}
        """)
        XCTAssertEqual(
            MotionParamValidator.safeParams(testCase: waypointMax8),
            MotionSafeParams(amplitudeDeg: "", speedDegPerSec: "8", scale: "0.5")
        )

        let waypointNoMax = try decode(MotionCase.self, #"{"testId":"WP-03","trajectorySpec":{"targetWaypoints":[[0,0,0]]}}"#)
        XCTAssertEqual(
            MotionParamValidator.safeParams(testCase: waypointNoMax),
            MotionSafeParams(amplitudeDeg: "", speedDegPerSec: "", scale: "0.5")
        )

        let legacyMax30 = try decode(MotionCase.self, legacyTrialCaseJSON)
        XCTAssertEqual(
            MotionParamValidator.safeParams(testCase: legacyMax30),
            MotionSafeParams(amplitudeDeg: "20", speedDegPerSec: "20", scale: "")
        )

        let legacySmall = try decode(MotionCase.self, """
        {"testId":"L-02","trajectorySpec":{"amplitudeDeg":8,"maxSpeedDegPerSec":8}}
        """)
        XCTAssertEqual(
            MotionParamValidator.safeParams(testCase: legacySmall),
            MotionSafeParams(amplitudeDeg: "8", speedDegPerSec: "8", scale: "")
        )

        let nilSpec = try decode(MotionCase.self, #"{"testId":"L-03"}"#)
        XCTAssertEqual(
            MotionParamValidator.safeParams(testCase: nilSpec),
            MotionSafeParams(amplitudeDeg: "10", speedDegPerSec: "10", scale: "")
        )
    }

    // MARK: - 错误码提示与选项文案

    func testMotionErrorHintOrderingAndFallback() {
        XCTAssertEqual(MotionTestOptions.motionErrorHint("OVER_TEMP: J4 78C"), "舵机温度超过 70°C，请冷却后再测")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("START_POSE deviation"), "起始姿态偏离初始姿态超过 3°，请先恢复标准初始姿态")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("SUPPORT_POSE deviation"), "承重/支撑关节偏离初始姿态，请恢复标准初始姿态")
        // 旧合并错误码必须优先于 STREAM_LATE 前缀匹配。
        XCTAssertEqual(MotionTestOptions.motionErrorHint("STREAM_LATE_OR_DISCONNECTED"), "控制指令流延迟或订阅端断开，执行器已安全停止")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("PUBLISHER_DISCONNECTED"), "BodyHub 指令订阅端未连接，执行器已安全停止")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("STREAM_LATE"), "控制指令流延迟超过阈值，执行器已安全停止")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("FEEDBACK_TIMEOUT"), "关节反馈超时，执行器已安全停止")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("CONTROL_LOST_SKIP_RESET: masterId=1"), "控制权丢失，已停止发送指令")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("ACQUIRE_FAILED"), "申请控制权失败（可能被其他主控占用）")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("BUSY: bodyhub"), "BodyHub 忙或未处于 preReady/主控空闲状态")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("DISABLED_JOINT_OFFSET"), "隔离关节偏转超出容差")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("LIMIT_EXCEEDED"), "超出限位或速度限制")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("CANCELLED"), "已取消")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE"), "远端结果未知，请现场核对停止状态")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("REMOTE_STOP_REQUIRES_SITE_CHECK"), "REMOTE_STOP_REQUIRES_SITE_CHECK")
        XCTAssertEqual(MotionTestOptions.motionErrorHint("SOME_NEW_CODE"), "SOME_NEW_CODE")
        XCTAssertEqual(MotionTestOptions.motionErrorHint(""), "")
    }

    func testMotionOptionLabelsAndVerdicts() {
        XCTAssertEqual(MotionTestOptions.verdictLabel("aborted"), "已中止")
        XCTAssertEqual(MotionTestOptions.verdictLabel("pass"), "通过")
        XCTAssertEqual(MotionTestOptions.verdictLabel("inconclusive"), "待现场观察确认")
        XCTAssertEqual(MotionTestOptions.lifecycleLabel("draft"), "草案")
        XCTAssertEqual(MotionTestOptions.lifecycleLabel("approved"), "草案")
        XCTAssertEqual(MotionTestOptions.lifecycleLabel("whatever"), "草案")
        XCTAssertEqual(MotionTestOptions.lifecycleLabel("hardware_approved"), "实机已批准")
        XCTAssertEqual(MotionTestOptions.lifecycleLabel("simulation_checked"), "仿真已验证")
        XCTAssertEqual(MotionTestOptions.sourceLabel("rules"), "本机解析")
        XCTAssertEqual(MotionTestOptions.sourceLabel("llm"), "DeepSeek 语义复核")
        XCTAssertEqual(MotionTestOptions.sourceLabel("hybrid"), "联合语义复核")
        XCTAssertEqual(MotionTestOptions.sourceLabel(nil), "本机解析")
        XCTAssertEqual(MotionTestOptions.supportModes.map(\.0), ["ground_then_suspended", "standing", "suspended"])
        XCTAssertEqual(MotionTestOptions.supportModes.map(\.1), ["先平地后悬空", "仅平地", "全程悬空"])
        XCTAssertEqual(MotionTestOptions.llmModes.map(\.0), ["auto", "always", "off"])
        XCTAssertEqual(MotionTestOptions.llmModes.map(\.1), ["自动判断", "总是复核", "仅本机解析"])
        XCTAssertEqual(MotionTestOptions.suspensionLabels["cablesClear"], "线缆无缠绕拉扯")
        XCTAssertEqual(MotionTestOptions.suspensionLabels["suspendedOnly"], "确认全程悬空不触地")
        XCTAssertEqual(MotionTestOptions.suspensionLabels["anchorInspected"], "吊点与吊带已检查可靠")
    }

    func testObservationNotesTruncatedTo2000() {
        var form = MotionObservationForm()
        form.notes = String(repeating: "字", count: 2100)
        XCTAssertEqual(form.payload.notes?.count, 2000)
    }

    func testCancelResponseMessageDecoding() throws {
        let res = try decode(
            MotionCancelResponse.self,
            #"{"ok":true,"cancelled":true,"cancelState":"cancel_requested","message":"等待执行器停止"}"#
        )
        XCTAssertEqual(res.message, "等待执行器停止")
    }

    // MARK: - 设备台账固有关节严格校验（清除临时隔离）

    private func assertLedgerError(
        _ robots: String?, robotId: String, host: String, _ expected: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        do {
            let value = try robots.map { try jsonValue($0) }
            _ = try MotionFleetLedger.strictDisabledJointIds(robots: value, robotId: robotId, host: host)
            XCTFail("应抛出错误：\(expected)", file: file, line: line)
        } catch let err as APIError {
            XCTAssertEqual(err.message, expected, file: file, line: line)
        } catch {
            XCTFail("错误类型不符：\(error)", file: file, line: line)
        }
    }

    func testFleetLedgerStrictValidationOK() throws {
        let robots = try jsonValue("""
        [{"id":"r1","host":"10.0.0.1","disabledJointIds":[14,4,14]},{"id":"r2","host":"10.0.0.2","disabledJointIds":[]}]
        """)
        XCTAssertEqual(
            try MotionFleetLedger.strictDisabledJointIds(robots: robots, robotId: "r1", host: "10.0.0.1"),
            [4, 14]
        )
        // 仅按 host 匹配（未绑定台账编号）。
        XCTAssertEqual(
            try MotionFleetLedger.strictDisabledJointIds(robots: robots, robotId: "", host: "10.0.0.2"),
            []
        )
        // 未登记设备：匹配不到 → 空集合（全部为临时隔离，可清除）。
        XCTAssertEqual(
            try MotionFleetLedger.strictDisabledJointIds(robots: robots, robotId: "", host: "10.0.0.9"),
            []
        )
        // 没有机器人快照时返回空。
        XCTAssertEqual(
            try MotionFleetLedger.strictDisabledJointIds(robots: robots, robotId: "", host: ""),
            []
        )
    }

    func testFleetLedgerStrictValidationStructuralErrors() throws {
        assertLedgerError(nil, robotId: "", host: "10.0.0.1", "设备台账响应格式异常")
        assertLedgerError(#"{"robots":[]}"#, robotId: "", host: "10.0.0.1", "设备台账响应格式异常")
        assertLedgerError(#"[1]"#, robotId: "", host: "10.0.0.1", "设备台账条目格式异常")
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.1","disabledJointIds":[4]},{"id":"r1","host":"10.0.0.2","disabledJointIds":[5]}]"#,
            robotId: "r1", host: "10.0.0.1", "设备台账存在重复记录"
        )
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.1"},{"id":"r2","host":"10.0.0.1"}]"#,
            robotId: "", host: "10.0.0.1", "设备台账存在重复记录"
        )
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.1","disabledJointIds":[4]}]"#,
            robotId: "r9", host: "10.0.0.1", "台账中未找到已登记设备 r9"
        )
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.2","disabledJointIds":[4]}]"#,
            robotId: "r1", host: "10.0.0.1", "台账设备编号与当前连接地址不一致"
        )
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.1","disabledJointIds":[4]},{"id":"r2","host":"10.0.0.1","disabledJointIds":[5]}]"#,
            robotId: "r1", host: "10.0.0.1", "设备台账存在重复记录"
        )
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.1"}]"#,
            robotId: "r1", host: "10.0.0.1", "设备台账故障关节字段缺失或格式异常"
        )
        assertLedgerError(
            #"[{"id":"r1","host":"10.0.0.1","disabledJointIds":"4"}]"#,
            robotId: "r1", host: "10.0.0.1", "设备台账故障关节字段缺失或格式异常"
        )
    }

    func testFleetLedgerStrictValidationInvalidJointIds() {
        for bad in ["true", "0", "23", "4.5", "\"4\"", "null", "[]"] {
            assertLedgerError(
                #"[{"id":"r1","host":"10.0.0.1","disabledJointIds":[\#(bad)]}]"#,
                robotId: "r1", host: "10.0.0.1", "设备台账故障关节编号无效"
            )
        }
    }

    // MARK: - 预演作废与参数 setter

    @MainActor
    func testInvalidateMotionPreparedResetsApprovalAndBumpsGeneration() throws {
        let app = AppState()
        app.motion.prepared = try decode(
            MotionPrepared.self,
            #"{"ok":true,"testCase":{"testId":"L-01"},"motionPlanId":"plan-1"}"#
        )
        app.motion.preparing = true
        app.motion.prepareError = "旧错误"
        app.motion.prepareAlternatives = [try decode(MotionRecommendedAlternative.self, #"{"testId":"SJ-02","title":"替代"}"#)]
        app.motion.prepareBlockedJointIds = [4]
        app.motion.prepareDecisionReason = "原因"
        app.motion.prepareNeedsSuspension = true
        app.motion.approval.reset(keys: MotionTestOptions.suspensionKeys)
        app.motion.approval.confirm = true
        app.motion.approval.motionApproved = true
        app.motion.approval.commissioningApproved = true
        app.motion.approval.stopPlan = "现场按下急停"
        app.motion.approval.suspension["cablesClear"] = true
        let before = app.motion.prepareGeneration

        app.invalidateMotionPrepared()

        XCTAssertEqual(app.motion.prepareGeneration, before + 1)
        XCTAssertFalse(app.motion.preparing)
        XCTAssertNil(app.motion.prepared)
        XCTAssertNil(app.motion.prepareError)
        XCTAssertTrue(app.motion.prepareAlternatives.isEmpty)
        XCTAssertTrue(app.motion.prepareBlockedJointIds.isEmpty)
        XCTAssertNil(app.motion.prepareDecisionReason)
        XCTAssertNil(app.motion.prepareNeedsSuspension)
        XCTAssertFalse(app.motion.approval.confirm)
        XCTAssertFalse(app.motion.approval.motionApproved)
        XCTAssertFalse(app.motion.approval.previewConfirmed)
        XCTAssertFalse(app.motion.approval.commissioningApproved)
        XCTAssertEqual(app.motion.approval.stopPlan, "")
        XCTAssertTrue(app.motion.approval.suspension.isEmpty)

        // 关节变化、参数变化、模式切换、用例切换都应作废旧预演。
        app.motion.selectedJoints = [4]
        app.motion.prepared = try decode(MotionPrepared.self, #"{"ok":true,"motionPlanId":"plan-2"}"#)
        app.motion.approval.confirm = true
        app.motion.prepareError = "旧错误"
        app.toggleMotionJoint(14)
        XCTAssertNil(app.motion.prepared)
        XCTAssertNil(app.motion.prepareError)
        XCTAssertFalse(app.motion.approval.confirm)
    }

    @MainActor
    func testMotionParamSettersFillAndClear() throws {
        let app = AppState()
        app.motion.casePreview = try decode(MotionPrepared.self, "{\"ok\":true,\"testCase\":\(legacyTrialCaseJSON)}")
        app.motion.prepared = try decode(MotionPrepared.self, #"{"ok":true,"motionPlanId":"plan-1"}"#)

        var gen = app.motion.prepareGeneration
        app.setMotionParamAmplitude("10")
        XCTAssertEqual(app.motion.prepareGeneration, gen + 1)
        XCTAssertNil(app.motion.prepared)
        gen = app.motion.prepareGeneration
        app.setMotionParamAmplitude("10")
        XCTAssertEqual(app.motion.prepareGeneration, gen, "填入相同值不应重复作废")

        // 填入安全参数：旧轨迹 30°/30°/s → 20°/20°/s；值有变化时作废旧预演。
        app.motion.prepared = try decode(MotionPrepared.self, #"{"ok":true,"motionPlanId":"plan-2"}"#)
        gen = app.motion.prepareGeneration
        app.fillMotionSafeParams()
        XCTAssertEqual(app.motion.paramAmplitude, "20")
        XCTAssertEqual(app.motion.paramSpeed, "20")
        XCTAssertEqual(app.motion.paramScale, "")
        XCTAssertEqual(app.motion.prepareGeneration, gen + 1)
        XCTAssertNil(app.motion.prepared)
        XCTAssertNil(app.motion.prepareError)

        // 再次填入相同参数：不作废旧预演。
        app.motion.prepared = try decode(MotionPrepared.self, #"{"ok":true,"motionPlanId":"plan-3"}"#)
        gen = app.motion.prepareGeneration
        app.fillMotionSafeParams()
        XCTAssertEqual(app.motion.prepareGeneration, gen)
        XCTAssertNotNil(app.motion.prepared)

        // 清空参数：有值时会作废旧预演并清空错误。
        app.motion.prepareError = "旧错误"
        app.clearMotionParams()
        XCTAssertEqual(app.motion.paramAmplitude, "")
        XCTAssertEqual(app.motion.paramSpeed, "")
        XCTAssertEqual(app.motion.paramScale, "")
        XCTAssertNil(app.motion.prepared)
        XCTAssertNil(app.motion.prepareError)
        gen = app.motion.prepareGeneration
        app.clearMotionParams()
        XCTAssertEqual(app.motion.prepareGeneration, gen, "已为空时清空不应重复作废")
    }

    @MainActor
    func testSetMotionModeRemoteInvalidatesAndOpensConnect() throws {
        let app = AppState()
        app.motion.mode = "simulate"
        app.motion.prepared = try decode(MotionPrepared.self, #"{"ok":true,"motionPlanId":"plan-1"}"#)
        app.motion.approval.confirm = true
        app.setMotionMode("remote")
        XCTAssertEqual(app.motion.mode, "remote")
        XCTAssertNil(app.motion.prepared)
        XCTAssertFalse(app.motion.approval.confirm)
        XCTAssertEqual(app.sheet, .connect)
        // 相同模式不重复作废。
        app.motion.prepared = try decode(MotionPrepared.self, #"{"ok":true,"motionPlanId":"plan-2"}"#)
        let gen = app.motion.prepareGeneration
        app.setMotionMode("remote")
        XCTAssertEqual(app.motion.prepareGeneration, gen)
        XCTAssertNotNil(app.motion.prepared)
    }

    /// 新轨迹用例（targetWaypoints）的 stagingPoseDeg 是 {关节编号: 角度} 对象；旧用例为 null。
    /// 之前按 [Double] 解码会让 CP-* / 分腿姿势类用例整页报「响应格式错误」。
    func testMotionPreparedDecodesWaypointStagingPoseObject() throws {
        let objectCase = try decode(MotionPrepared.self, #"""
        {"ok":true,"stagingPoseDeg":{"13":-25,"16":25,"19":0,"20":0},"testCase":{"testId":"CP-GRIPPERS-SYNC","jointIds":[13,16,19,20],"trajectorySpec":{"maxSpeedDegPerSec":18,"targetWaypoints":[{"13":-25,"16":25,"19":-30,"20":30,"label":"第一次双爪张开"}],"stagingPoseDeg":{"13":-25,"16":25,"19":0,"20":0}}},"plan":{"testId":"CP-GRIPPERS-SYNC"}}
        """#)
        guard case .object(let map)? = objectCase.stagingPoseDeg else {
            XCTFail("stagingPoseDeg 对象应保留为 JSONValue.object")
            return
        }
        XCTAssertEqual(map["13"]?.compactValue, "-25")
        XCTAssertEqual(map["19"]?.compactValue, "0")
        XCTAssertEqual(objectCase.testCase?.trajectorySpec?.hasWaypoints, true)

        let legacyCase = try decode(MotionPrepared.self, #"{"ok":true,"stagingPoseDeg":null,"testCase":{"testId":"SJ-04"}}"#)
        XCTAssertNil(legacyCase.stagingPoseDeg)
        XCTAssertEqual(legacyCase.testCase?.testId, "SJ-04")
    }

    // MARK: - 3D 机构示意（相机 / 采样 / 骨骼拓扑）

    /// 与 motion/joint-map.json 一致的 22 关节父级表。
    private static let skeletonParents: [Int] = [
        0, 1, 2, 3, 4, 5,
        0, 7, 8, 9, 10, 11,
        0, 13, 14,
        0, 16, 17,
        15, 18,
        0, 21
    ]

    private func jointMeta(id: Int, parent: Int?, length: Double? = nil) -> MotionJointInfo {
        MotionJointInfo(
            id: id,
            label: nil,
            name: nil,
            group: nil,
            initPoseDeg: nil,
            maxSpeedDegPerSec: nil,
            requiresSuspension: nil,
            mappingStatus: nil,
            provisionalSoftLimitsDeg: nil,
            skeleton: parent.map { MotionSkeleton(parent: $0, length: length) }
        )
    }

    func testSchematicFrameDecodesEndEffectorsAndSamplesPose() throws {
        let frames = try JSONDecoder().decode([MotionSchematicFrame].self, from: Data("""
        [
          {"t":0,"joints":[{"x":0,"y":0,"z":0},{"x":1,"y":0,"z":0}],"endEffectors":{"6":{"x":-0.1,"y":-0.4,"z":0},"12":{"x":0.1,"y":-0.4,"z":0},"22":{"x":0,"y":0.4,"z":0}}},
          {"t":2,"joints":[{"x":2,"y":0,"z":0},{"x":3,"y":0,"z":0}],"endEffectors":{"6":{"x":-0.3,"y":-0.4,"z":0},"12":{"x":0.1,"y":-0.4,"z":0.2}}}
        ]
        """.utf8))
        XCTAssertEqual(frames.count, 2)
        XCTAssertEqual(frames[0].endEffectors?.count, 3)
        XCTAssertEqual(frames[0].endEffectors?["6"], MotionPoint(x: -0.1, y: -0.4, z: 0))

        let mid = try XCTUnwrap(MotionSchematicSampler.pose(frames: frames, at: 1))
        XCTAssertEqual(mid.joints.count, 2)
        XCTAssertEqual(mid.joints[0].x, 1, accuracy: 1e-9)
        XCTAssertEqual(mid.joints[1].x, 2, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(mid.endEffectors[6]).x, -0.2, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(mid.endEffectors[12]).z, 0.1, accuracy: 1e-9)
        // 只有单帧拥有的末端在插值时退回可用值。
        XCTAssertEqual(try XCTUnwrap(mid.endEffectors[22]).y, 0.4, accuracy: 1e-9)

        // 时间在首帧之前 / 末帧之后时夹取到端点。
        let start = try XCTUnwrap(MotionSchematicSampler.pose(frames: frames, at: -5))
        XCTAssertEqual(start.joints[0].x, 0, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(start.footDistanceMeters), 0.2, accuracy: 1e-9)
        let end = try XCTUnwrap(MotionSchematicSampler.pose(frames: frames, at: 99))
        XCTAssertEqual(end.joints[0].x, 2, accuracy: 1e-9)
        // 双脚末端 3D 距离：dx=0.4, dz=0.2 → sqrt(0.2)。
        XCTAssertEqual(try XCTUnwrap(end.footDistanceMeters), 0.2.squareRoot(), accuracy: 1e-9)

        // 单帧直接返回该帧；空帧返回 nil。
        let single = try XCTUnwrap(MotionSchematicSampler.pose(frames: [frames[1]], at: 0))
        XCTAssertEqual(single.joints[0].x, 2)
        XCTAssertNil(MotionSchematicSampler.pose(frames: [], at: 0))
    }

    func testSchematicCameraProjectionRotationAndZoom() {
        let size = CGSize(width: 400, height: 300)
        let front = MotionSchematicCamera(yaw: 0, pitch: 0, zoom: 1)
        let scale0 = 300 * 1.16 / 1.48
        let origin = front.project(MotionPoint(x: 0, y: 0, z: 0), in: size)
        XCTAssertEqual(origin.x, 200, accuracy: 1e-9)
        XCTAssertEqual(origin.y, 150 - 0.04 * scale0, accuracy: 1e-9)
        XCTAssertEqual(origin.depth, 0, accuracy: 1e-9)
        XCTAssertEqual(origin.scale, scale0, accuracy: 1e-9)

        // 正面视角：+X 向右、+Y 向上。
        let right = front.project(MotionPoint(x: 0.1, y: 0, z: 0), in: size)
        XCTAssertEqual(right.x - origin.x, 0.1 * scale0, accuracy: 1e-9)
        let up = front.project(MotionPoint(x: 0, y: 0.1, z: 0), in: size)
        XCTAssertLessThan(up.y, origin.y)

        // +Z 朝向相机：深度更大，透视放大。
        let near = front.project(MotionPoint(x: 0, y: 0, z: 0.1), in: size)
        XCTAssertGreaterThan(near.depth, origin.depth)
        XCTAssertEqual(near.scale, 300 * 1.16 / 1.38, accuracy: 1e-9)

        // 向右拖动（dx > 0）时 yaw 减小，模型随拖动方向转动；向下拖动（dy > 0）时 pitch 增大（俯视）。
        var rotated = MotionSchematicCamera(yaw: 0, pitch: 0, zoom: 1)
        rotated.rotate(dx: CGFloat.pi / 2 / MotionSchematicCamera.rotateSensitivity, dy: 0)
        XCTAssertEqual(rotated.yaw, -Double.pi / 2, accuracy: 1e-9)
        let side = rotated.project(MotionPoint(x: 0, y: 0, z: 0.1), in: size)
        XCTAssertEqual(side.x, origin.x + 0.1 * scale0, accuracy: 1e-6)
        var pitched = MotionSchematicCamera(yaw: 0, pitch: 0, zoom: 1)
        pitched.rotate(dx: 0, dy: 10)
        XCTAssertEqual(pitched.pitch, 0.1, accuracy: 1e-9)
        XCTAssertEqual(pitched.yaw, 0, accuracy: 1e-9)

        // 俯仰限制与缩放范围。
        var clamped = MotionSchematicCamera()
        clamped.rotate(dx: 0, dy: 1000)
        XCTAssertEqual(clamped.pitch, MotionSchematicCamera.maxPitch, accuracy: 1e-9)
        clamped.rotate(dx: 0, dy: -1000)
        XCTAssertEqual(clamped.pitch, MotionSchematicCamera.minPitch, accuracy: 1e-9)
        var zoomed = clamped
        zoomed.applyZoom(0.01)
        XCTAssertEqual(zoomed.zoom, MotionSchematicCamera.minZoom)
        zoomed.applyZoom(100)
        XCTAssertEqual(zoomed.zoom, MotionSchematicCamera.maxZoom)

        // 默认相机即等轴测预设。
        XCTAssertEqual(MotionSchematicCamera.Preset.iso.camera, MotionSchematicCamera())
        XCTAssertEqual(MotionSchematicCamera.Preset.front.camera.yaw, 0)
        XCTAssertEqual(MotionSchematicCamera.Preset.side.camera.yaw, .pi / 2)
        XCTAssertGreaterThan(MotionSchematicCamera.Preset.top.camera.pitch, 1)
    }

    func testSkeletonTopologyFollowsRegistryParents() {
        let joints = Self.skeletonParents.enumerated().map { index, parent in
            jointMeta(id: index + 1, parent: parent)
        }
        let bones = MotionSkeletonTopology.bones(from: joints)
        XCTAssertEqual(bones.count, 22)
        let parents = Dictionary(uniqueKeysWithValues: bones.map { ($0.jointId, $0.parentId) })
        // 腿链
        XCTAssertEqual(parents[1], 0)
        XCTAssertEqual(parents[2], 1)
        XCTAssertEqual(parents[6], 5)
        XCTAssertEqual(parents[8], 7)
        XCTAssertEqual(parents[12], 11)
        // 手臂与手爪链
        XCTAssertEqual(parents[13], 0)
        XCTAssertEqual(parents[15], 14)
        XCTAssertEqual(parents[19], 15)
        XCTAssertEqual(parents[17], 16)
        XCTAssertEqual(parents[20], 18)
        // 头部
        XCTAssertEqual(parents[21], 0)
        XCTAssertEqual(parents[22], 21)
        // 旧 2D 版按 0-1-2-3-4-5 / 6-7-… 顺序连线，会把 J7 连到 J6 上；真实拓扑中 J7 是根节点。
        XCTAssertNotEqual(parents[7], 6)
        XCTAssertNotEqual(parents[13], 12)

        // 缺少 skeleton 的关节按根节点处理；超出 1...22 的忽略。
        let partial = [jointMeta(id: 3, parent: nil), jointMeta(id: 99, parent: 0)]
        XCTAssertEqual(MotionSkeletonTopology.bones(from: partial), [MotionBoneLink(jointId: 3, parentId: 0)])

        // 末端轨迹映射（与 Windows activeTrailEnds 一致）。
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: []), [])
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: [1]), [6])
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: [7]), [12])
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: [13]), [19])
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: [16]), [20])
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: [21, 22]), [22])
        XCTAssertEqual(MotionSkeletonTopology.activeTrailEndIds(jointIds: [1, 8, 14, 17, 22]), [6, 12, 19, 20, 22])

        // 用例 jointIds 优先，否则合并受测 / 随动 / 支撑关节。
        XCTAssertEqual(MotionSkeletonTopology.trailJointIds(caseJointIds: [1], tested: [3], clearance: [4], support: [5]), [1])
        XCTAssertEqual(MotionSkeletonTopology.trailJointIds(caseJointIds: [], tested: [3], clearance: [1, 3], support: [2]), [1, 2, 3])
    }

    // MARK: - 关节角采样与旋转（头部朝向 / 足部朝向）

    func testPreviewFrameAnglesInterpolationAndRotationMath() throws {
        let previews = [
            MotionPreviewFrame(t: 0, anglesDeg: [Double](repeating: 0, count: 22)),
            MotionPreviewFrame(t: 2, anglesDeg: (0..<22).map { Double($0) * 2 })
        ]
        let mid = try XCTUnwrap(MotionSchematicSampler.angles(frames: previews, at: 1))
        XCTAssertEqual(mid.count, 22)
        XCTAssertEqual(mid[0], 0, accuracy: 1e-9)
        XCTAssertEqual(mid[20], 20, accuracy: 1e-9) // J21 头部水平
        XCTAssertEqual(mid[21], 21, accuracy: 1e-9) // J22 头部俯仰
        XCTAssertEqual(try XCTUnwrap(MotionSchematicSampler.angles(frames: previews, at: 99))[21], 42, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(MotionSchematicSampler.angles(frames: previews, at: -1))[20], 0, accuracy: 1e-9)
        // 单帧直接返回；缺少 anglesDeg 或空帧返回 nil。
        XCTAssertEqual(try XCTUnwrap(MotionSchematicSampler.angles(frames: [previews[1]], at: 0))[21], 42, accuracy: 1e-9)
        XCTAssertNil(MotionSchematicSampler.angles(frames: [MotionPreviewFrame(t: 0, anglesDeg: nil)], at: 0))
        XCTAssertNil(MotionSchematicSampler.angles(frames: [], at: 0))

        // Rodrigues 旋转（与 computeSchematicPose 一致）：绕 +Y 90° 把 +Z 转到 +X。
        let rotated = MotionSchematicMath.rotate(SIMD3(0, 0, 1), axis: SIMD3(0, 1, 0), radians: .pi / 2)
        XCTAssertEqual(rotated.x, 1, accuracy: 1e-9)
        XCTAssertEqual(rotated.y, 0, accuracy: 1e-9)
        XCTAssertEqual(rotated.z, 0, accuracy: 1e-9)
        // 绕 +X 旋转 +Y 90° 得到 +Z（J22 头部俯仰的轴向约定）。
        let pitched = MotionSchematicMath.rotate(SIMD3(0, 1, 0), axis: SIMD3(1, 0, 0), radians: .pi / 2)
        XCTAssertEqual(pitched.x, 0, accuracy: 1e-9)
        XCTAssertEqual(pitched.y, 0, accuracy: 1e-9)
        XCTAssertEqual(pitched.z, 1, accuracy: 1e-9)
        // 零角度与未归一化轴。
        let identity = MotionSchematicMath.rotate(SIMD3(1, 2, 3), axis: SIMD3(0, 5, 0), radians: 0)
        XCTAssertEqual(identity.x, 1, accuracy: 1e-9)
        XCTAssertEqual(identity.y, 2, accuracy: 1e-9)
        XCTAssertEqual(identity.z, 3, accuracy: 1e-9)
    }
}
