import Foundation

// MARK: - 高危命令人工确认（模型动作 exec_confirm）

/// 模型在 robot_exec 得到 APPROVAL_REQUIRED 后提议 exec_confirm，并原样附带 command。
/// 客户端只负责打开确认弹窗、展示原样命令与风险原因；只有用户勾选并点击
/// 「批准并执行」后才向 `/api/robot/exec` 发送 confirm=true（执行一次）。
/// ATTENTION 规则 3 明令禁止的操作即使批准也会被服务端以 403 ATTENTION_FORBIDDEN 拒绝。
extension AppState {
    func openExecConfirm(_ proposal: ProposalInfo) {
        let command = (proposal.command ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !command.isEmpty else {
            toast("动作卡缺少命令", "模型没有给出要执行的高危命令", tone: "warn")
            return
        }
        guard activeSession?.robot != nil else {
            toast("尚未连接机器人", "请先连接机器人再批准命令", tone: "warn")
            openConnect()
            return
        }
        execForm = ExecCommandFormState(
            command: command,
            reason: proposal.reason ?? "",
            robotAlias: proposal.robot,
            checked: false,
            running: false,
            error: nil
        )
        sheet = .execConfirm
    }

    func confirmExec() async {
        guard !execForm.running else { return }
        guard execForm.checked else {
            toast("请先勾选确认", "高危命令需要你逐次批准", tone: "warn")
            return
        }
        guard let session = activeSession else { return }
        let command = execForm.command
        let robot = execForm.robotAlias
        guard !command.isEmpty else { return }
        execForm.running = true
        execForm.error = nil
        defer { execForm.running = false }
        do {
            let serverId = try await ensureServerSessionReady(session.id)
            let response: ExecResponse = try await api.post(
                "/api/robot/exec",
                body: ExecBody(sessionId: serverId, command: command, confirm: true, robot: robot)
            )
            let out = response.exec
            let exit = out?.exitCode.map(String.init) ?? "?"
            let rawStream = (out?.stdout?.isEmpty == false ? out?.stdout : out?.stderr) ?? ""
            let excerpt = String(rawStream.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
            let ok = out?.ok == true
            sheet = nil
            execForm = ExecCommandFormState()
            toast(
                ok ? "高危命令已批准执行" : "命令已执行",
                "exit=\(exit)\(excerpt.isEmpty ? "" : " · \(excerpt)")",
                tone: ok ? "ok" : "warn"
            )
            let aliasText = robot.map { "（\($0)）" } ?? ""
            appendToSession(
                session.id,
                .notice("高危命令已由你批准执行\(aliasText)：exit=\(exit)\(out?.timedOut == true ? " · 超时采样" : "")\n\(excerpt)")
            )
        } catch {
            execForm.error = error.localizedDescription
            toast("执行失败", error.localizedDescription, tone: "fail")
        }
    }

    func cancelExecConfirm() {
        guard !execForm.running else { return }
        sheet = nil
        execForm = ExecCommandFormState()
    }
}
