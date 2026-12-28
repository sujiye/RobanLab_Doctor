import SwiftUI

// MARK: - 模型

struct ModelSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    @State private var apiKey = ""
    @State private var showKey = false
    @State private var baseUrl = ""
    @State private var model = ""
    @State private var clearAlert = false

    private var configured: Bool { app.modelStatus?.isConfigured == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: "模型与 API Key", sub: "本地代理 · 流式对话 · 只读工具 + 动作提案", symbol: "sparkles", tone: "violet")
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Text(configured ? "\(app.modelStatus?.provider ?? "模型") · \(app.modelStatus?.model ?? "")" : "模型未配置")
                            .font(.system(size: 11.5, weight: .medium))
                        Spacer()
                        Pill(text: configured ? "已配置" : "未配置", tone: configured ? "ok" : "warn")
                        Pill(text: Labels.modelSource[app.modelStatus?.source ?? "none"] ?? "未配置", tone: "muted")
                    }
                    CalloutView(
                        tone: "info",
                        text: "API Key 只保存在本机客户端服务进程内存。不写入磁盘、偏好、报告或知识库；浏览器/界面之后不会再次携带它。关闭客户端服务后需要重新输入（环境变量密钥除外）。",
                        symbol: "shield"
                    )
                    LabeledField("API Key \(configured ? "" : "（必填）")") {
                        HStack(spacing: 6) {
                            Group {
                                if showKey {
                                    TextField(configured ? "已配置；留空保持不变" : "粘贴 API Key", text: $apiKey)
                                } else {
                                    SecureField(configured ? "已配置；留空保持不变" : "粘贴 API Key", text: $apiKey)
                                }
                            }
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                            Button {
                                showKey.toggle()
                            } label: {
                                Image(systemName: showKey ? "eye.slash" : "eye")
                            }
                            .btn(.ghost, small: true)
                        }
                    }
                    Text("输入新 Key 会覆盖当前密钥；留空表示保持不变。只粘贴英文/数字密钥，中文或全角字符会被拒绝。\(app.modelStatus?.envAvailable == true ? " 当前还有服务端环境变量密钥可用。" : "")")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                    LabeledField("Base URL（Anthropic Messages 兼容端点）") {
                        TextField("https://api.deepseek.com/anthropic", text: $baseUrl)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    Text("必须 HTTPS；仅 localhost 允许 HTTP。DeepSeek 请填 https://api.deepseek.com/anthropic（只填域名会 404）。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                    LabeledField("模型") {
                        TextField("deepseek-flash[1m]", text: $model)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    if let test = app.modelTest {
                        if test.ok == true {
                            CalloutView(
                                tone: "ok",
                                text: "连通成功 · \(test.provider ?? "") \(test.model ?? "") · \(Int(test.latencyMs ?? 0)) ms\(test.text.map { "\n\($0)" } ?? "")",
                                symbol: "checkmark.circle"
                            )
                        } else {
                            CalloutView(tone: "fail", text: "连通失败：\(test.error ?? "未知错误")", symbol: "xmark.circle")
                        }
                    }
                    CalloutView(
                        tone: "warn",
                        text: "模型会看到对话上下文、工具结果和最近一次运行摘要（不含机器人 IP/主机名）。知识库与报告内容在送入模型前会做 IPv4 脱敏；请仍不要在聊天里粘贴不必要的敏感信息。",
                        symbol: "exclamationmark.triangle"
                    )
                    Text("模型只能调用只读工具和提交动作卡；它不能直接执行机器人动作。真实修复仍走“计划 → 二次确认 → 服务端复核”。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
                .padding(16)
            }
            SheetFooter {
                if app.modelStatus?.memoryKeyActive == true {
                    Button("清除内存密钥…") { clearAlert = true }
                        .btn(.danger, small: true)
                } else if app.modelStatus?.envAvailable == true {
                    Text("环境变量密钥可用").font(.system(size: 9.5)).foregroundStyle(palette.faint)
                }
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("保存并测试") {
                    Task {
                        await app.saveModelConfig(apiKey: apiKey, baseUrl: baseUrl, model: model)
                        apiKey = ""
                    }
                }
                .btn(.primary)
            }
        }
        .frame(width: 640, height: 600)
        .background(palette.bg)
        .onAppear {
            baseUrl = app.modelStatus?.baseUrl ?? "https://api.deepseek.com/anthropic"
            model = app.modelStatus?.model ?? "deepseek-flash[1m]"
        }
        .alert("清除内存密钥？", isPresented: $clearAlert) {
            Button("取消", role: .cancel) {}
            Button("清除", role: .destructive) {
                Task { await app.clearModelKey() }
            }
        } message: {
            Text("清除后如无环境变量密钥，模型对话将不可用；不会影响机器人任务。")
        }
    }
}
