import SwiftUI

// MARK: - 设置

struct SettingsSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: "设置", sub: "偏好与本地服务信息", symbol: "gearshape")
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    SectionTitle(symbol: "paintbrush", "外观")
                    Picker("", selection: $app.settings.theme) {
                        Text("深色战术").tag("dark")
                        Text("浅色档案").tag("light")
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 260)

                    SectionTitle(symbol: "slider.horizontal.3", "运行")
                    HStack(spacing: 10) {
                        LabeledField("修复并发上限") {
                            Picker("", selection: $app.settings.concurrency) {
                                ForEach(1...5, id: \.self) { Text("\($0)").tag($0) }
                            }
                            .labelsHidden()
                            .frame(width: 80)
                        }
                        LabeledField("SSH 用户（默认）") {
                            TextField("lemon", text: $app.settings.sshUser)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                        }
                        LabeledField("SSH 端口（默认）") {
                            TextField("22", value: $app.settings.sshPort, format: .number)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                        }
                        .frame(width: 110)
                    }

                    SectionTitle(symbol: "network", "本地客户端服务")
                    LabeledField("服务地址") {
                        TextField("http://127.0.0.1:8790", text: $app.settings.serverURL)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    LabeledField("仓库路径（用于启动本地服务）") {
                        HStack(spacing: 6) {
                            TextField("/path/to/RobanLab_Doctor", text: $app.settings.repoPath)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                            Button(app.serverLaunching ? "启动中…" : "启动本地服务") {
                                app.launchLocalServer()
                            }
                            .btn(.secondary, small: true)
                            .disabled(app.serverLaunching)
                        }
                    }
                    HStack(spacing: 6) {
                        Circle().fill(app.connectedToServer ? palette.ok : palette.red).frame(width: 6, height: 6)
                        Text(app.connectedToServer ? "服务已连接 · \(app.api.baseURL.absoluteString)" : (app.serverError ?? "服务未连接"))
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                    }

                    SectionTitle(symbol: "sparkles", "模型对话")
                    HStack(spacing: 7) {
                        Text(app.modelStatus?.isConfigured == true
                             ? "\(app.modelStatus?.provider ?? "模型") · \(app.modelStatus?.model ?? "")"
                             : "未配置（自由文本使用本地规则）")
                            .font(.system(size: 11))
                        Spacer()
                        Button("模型与 API Key") { app.sheet = .model }
                            .btn(.secondary, small: true)
                    }

                    CalloutView(
                        tone: "info",
                        text: "这里不会保存机器人 IP。地址只保存在当前会话内存；SSH 用户与端口只作为输入默认值。",
                        symbol: "shield"
                    )
                    VStack(alignment: .leading, spacing: 3) {
                        KVRow(key: "知识库", value: "kb/", mono: true)
                        KVRow(key: "报告", value: "reports/ · diagnosis/reports/ · calibration/reports/", mono: true)
                        KVRow(key: "存储", value: "会话不落盘；偏好只存主题、SSH 用户/端口、并发、服务地址", mono: false)
                    }
                }
                .padding(16)
            }
            SheetFooter {
                Button("恢复默认") { app.resetSettings() }
                    .btn(.danger, small: true)
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("保存") {
                    app.saveSettings()
                    app.sheet = nil
                }
                .btn(.primary)
            }
        }
        .frame(width: 600, height: 600)
        .background(palette.bg)
    }
}
