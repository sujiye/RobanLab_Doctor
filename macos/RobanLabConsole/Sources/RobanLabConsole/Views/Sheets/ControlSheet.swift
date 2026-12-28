import SwiftUI

// MARK: - 控制读

struct ControlSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var phase: String { app.controlRequest?.phase ?? "baseline" }
    private var joint: String {
        if let joint = app.controlRequest?.jointId { return "ID\(joint)" }
        return "指定关节"
    }

    private var phaseMeta: (title: String, desc: String) {
        switch phase {
        case "diff":
            return ("批准这次控制读（识别）", "再次刷新并读取 22 个关节，比较变化量识别你刚转动的关节。")
        case "zero":
            return ("批准这次控制读（零点）", "刷新并读取指定关节的软件角度，作为候选 offset 的实际角度。")
        default:
            return ("批准这次控制读（基线）", "读取 22 个关节的软件缓存角，保存为后续比较基线。")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: phaseMeta.title, sub: "逐次批准 · 仅本次有效", symbol: "lock", tone: "orange")
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Image(systemName: "wifi").foregroundStyle(palette.muted)
                        Text(app.activeSession?.robot?.host ?? "未连接")
                            .font(.system(size: 11.5, design: .monospaced))
                        Spacer()
                        Pill(text: phase, tone: "orange")
                    }
                    CalloutView(
                        tone: "warn",
                        text: "控制读会短暂占用 BodyHub 状态机。只执行 StateJump setStatus → reset 触发 ReadJointValue 刷新，不发布运动、不改扭矩、不写 offset、不重启节点。",
                        symbol: "exclamationmark.triangle"
                    )
                    VStack(spacing: 4) {
                        KVRow(key: "本次阶段", value: phaseMeta.desc)
                        KVRow(key: "目标关节", value: joint, mono: true)
                        KVRow(key: "前置条件", value: "机器人已支撑 · BodyHub preReady · masterID=0")
                        KVRow(key: "退出保护", value: "脚本 trap 确保 reset；结束后检查状态回到 preReady、masterID=0")
                        KVRow(key: "立即停止", value: "硬件急停/断电优先；前台终端 Ctrl-C。关闭网页或断开 SSH 不算停止。")
                    }
                    CalloutView(
                        tone: "fail",
                        text: "如果读取失败、状态机未释放，或机器人不在 preReady，立即停止，不要继续标定。本次批准只对这一个阶段有效。",
                        symbol: "xmark.circle"
                    )
                    Toggle(isOn: $app.controlChecked) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("我确认机器人已支撑、现场安全，并批准这一次控制读")
                                .font(.system(size: 11.5, weight: .semibold))
                            Text("不运动、不改扭矩；只是刷新并读取关节角。")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    .toggleStyle(.checkbox)
                }
                .padding(16)
            }
            SheetFooter {
                Text("只读刷新，不是运动")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("批准并读取") { app.confirmControl() }
                    .btn(.amber)
                    .disabled(!app.controlChecked)
            }
        }
        .frame(width: 580, height: 520)
        .background(palette.bg)
    }
}
