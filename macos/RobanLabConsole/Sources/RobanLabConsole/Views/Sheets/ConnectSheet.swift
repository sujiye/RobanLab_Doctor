import SwiftUI

// MARK: - 连接

struct ConnectSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var connected: Bool { app.activeSession?.robot != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(
                title: connected ? "更换机器人地址" : "连接 Roban",
                sub: "登记地址 · 仅本次会话 · 先只读再修复",
                symbol: "wifi"
            )
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let robot = app.activeSession?.robot {
                        HStack(spacing: 7) {
                            Image(systemName: "wifi").foregroundStyle(palette.accent)
                            Text(robot.host).font(.system(size: 12, design: .monospaced))
                            Spacer()
                            Pill(
                                text: robot.sshOk == true ? "SSH 已验证" : "已连接本次会话",
                                tone: robot.sshOk == true ? "ok" : "accent"
                            )
                        }
                        .padding(9)
                        .background(palette.panelAlt, in: Radii.shape(Radii.control))
                    }
                    CalloutView(
                        tone: "info",
                        text: "地址只用于本次会话。不会写入知识库、报告、日志或本地偏好；关闭客户端后即失效。点击连接后会立即运行一次只读探测验证 SSH；IP 必须来自你当前知道且确认的机器人。",
                        symbol: "shield"
                    )
                    LabeledField("机器人 IP / 主机名") {
                        TextField("例如 192.0.2.10", text: $app.connectHost)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    HStack(spacing: 10) {
                        LabeledField("SSH 用户") {
                            TextField("lemon", text: $app.connectUser)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                        }
                        LabeledField("SSH 端口") {
                            TextField("22", text: $app.connectPort)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                        }
                        .frame(width: 110)
                    }
                    DisclosureGroup("高级：代理 / 跳板配置") {
                        LabeledField("ProxyCommand / 代理") {
                            TextField("可留空", text: $app.connectProxy)
                                .textFieldStyle(.plain)
                                .font(.system(size: 11.5, design: .monospaced))
                                .fieldBox()
                        }
                        .padding(.top, 6)
                    }
                    .font(.system(size: 10.5))
                    Toggle(isOn: $app.connectAck) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("我确认这是机器人当前地址").font(.system(size: 11.5, weight: .semibold))
                            Text("确认后先做只读 SSH 验证（hostname），成功才登记地址；不会自动执行修复。")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    .toggleStyle(.checkbox)
                    CalloutView(tone: "warn", text: "SSH 使用密钥认证。客户端不会保存密码，也不会尝试猜密码。", symbol: "exclamationmark.triangle")
                }
                .padding(16)
            }
            SheetFooter {
                if connected {
                    Button("断开…") { app.sheet = .confirmDisconnect }
                        .btn(.danger, small: true)
                }
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button(app.connectBusy ? "验证 SSH…" : (connected ? "更新地址" : "连接")) { app.connectRobot() }
                    .btn(.primary)
                    .disabled(app.connectBusy)
                Text("先只读，再决定")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
            }
        }
        .frame(width: 580, height: 540)
        .background(palette.bg)
    }
}
