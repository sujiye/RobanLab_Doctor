import SwiftUI
import UniformTypeIdentifiers

struct ComposerView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    @State private var importerPresented = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 6) {
            if showSlashMenu {
                slashMenu
            }
            VStack(spacing: 6) {
                if app.hasRunningRun {
                    let runningRun = app.runs.values.first(where: { $0.isRunning })
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(runningRun != nil
                             ? "正在运行：\(runningRun?.label ?? "")"
                             : (app.motion.executing
                                ? "运动测试运行中：\(app.motion.executingTestId ?? "当前计划")"
                                : "任务运行中…"))
                            .font(.system(size: 10.5))
                            .foregroundStyle(palette.muted)
                        Spacer()
                        if app.motion.executing && runningRun == nil {
                            Button(app.motion.canceling ? "正在中止…" : "立即取消运动") {
                                Task { await app.cancelMotion() }
                            }
                            .btn(.danger, small: true)
                            .disabled(app.motion.canceling)
                        } else {
                            Button("停止运行…") { app.requestCancelRun() }
                                .btn(.ghost, small: true)
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.top, 6)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    Button {
                        importerPresented = true
                    } label: {
                        Image(systemName: "paperclip")
                    }
                    .btn(.ghost, small: false)
                    .help("添加图片（会进入视觉诊断）")

                    VStack(alignment: .leading, spacing: 4) {
                        ZStack(alignment: .topLeading) {
                            if app.composerText.isEmpty {
                                Text("描述问题，或输入 / 命令…")
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(palette.faint)
                                    .padding(.top, 4)
                                    .padding(.leading, 4)
                                    .allowsHitTesting(false)
                            }
                            TextField("", text: $app.composerText, axis: .vertical)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12.5))
                                .lineLimit(1...6)
                                .focused($focused)
                        }
                        HStack(spacing: 6) {
                            modePill
                            autoFollowToggle
                            if app.autoConnectingMessage {
                                HStack(spacing: 4) {
                                    ProgressView().controlSize(.mini)
                                    Text("正在验证消息中的机器人地址…")
                                        .font(.system(size: 9.5))
                                        .foregroundStyle(palette.muted)
                                }
                            }
                            if !app.pendingImages.isEmpty {
                                Pill(text: "\(app.pendingImages.count) 张图片", tone: "blue", symbol: "photo")
                            }
                            Spacer()
                            Text("⌘↩ 发送")
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                    }

                    if app.hasRunningRun || app.modelBusy {
                        Button {
                            if app.modelBusy {
                                app.stopModelChat()
                            } else {
                                app.requestCancelRun()
                            }
                        } label: {
                            Image(systemName: "stop.fill")
                        }
                        .btn(.danger)
                    } else {
                        Button {
                            app.sendComposerMessage()
                        } label: {
                            Image(systemName: "arrow.up")
                        }
                        .btn(.primary)
                        .disabled(
                            app.autoConnectingMessage
                                || (app.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && app.pendingImages.isEmpty)
                        )
                    }
                }
                .padding(10)
            }
            .background(palette.panel, in: Radii.shape(Radii.composer))
            .overlay(Radii.shape(Radii.composer).stroke(palette.lineStrong, lineWidth: 1))
            .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)

            if !app.pendingImages.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(app.pendingImages) { image in
                            HStack(spacing: 5) {
                                if let nsImage = image.nsImage {
                                    Image(nsImage: nsImage)
                                        .resizable()
                                        .scaledToFill()
                                        .frame(width: 24, height: 24)
                                        .clipped()
                                }
                                Text(Fmt.truncate(image.name, 22))
                                    .font(.system(size: 9.5))
                                    .lineLimit(1)
                                Button {
                                    app.pendingImages.removeAll { $0.id == image.id }
                                } label: {
                                    Image(systemName: "xmark").font(.system(size: 8))
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 6)
                            .padding(.vertical, 3)
                            .background(palette.panelAlt)
                            .overlay(Capsule().stroke(palette.line, lineWidth: 1))
                            .clipShape(Capsule())
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
        .background(palette.bg.opacity(0.92))
        .overlay(alignment: .top) {
            Rectangle().fill(palette.line).frame(height: 1)
        }
        .fileImporter(
            isPresented: $importerPresented,
            allowedContentTypes: [.image],
            allowsMultipleSelection: true
        ) { result in
            handleImport(result)
        }
        .onReceive(NotificationCenter.default.publisher(for: .robanFocusComposer)) { _ in
            focused = true
        }
        .onChange(of: app.composerFocusToken) { _ in
            focused = true
        }
        .background(hiddenSendShortcut)
    }

    private var hiddenSendShortcut: some View {
        Button("") {
            app.sendComposerMessage()
        }
        .keyboardShortcut(.return, modifiers: [.command])
        .frame(width: 0, height: 0)
        .opacity(0)
    }

    private var modePill: some View {
        Group {
            if app.modelStatus?.isConfigured == true, !app.composerText.hasPrefix("/") {
                Pill(text: "模型", tone: "violet", symbol: "sparkles")
            } else {
                Pill(text: intentLabel, tone: intentTone, symbol: "lock.open")
            }
        }
    }

    /// 自动跟随开关：模型提议的只读动作自动运行，运行结果自动回喂给模型继续判断。
    /// 已开启时即使模型暂时未接入也要显示，否则用户看不到也关不掉这个偏好。
    private var autoFollowToggle: some View {
        Group {
            if app.modelStatus?.isConfigured == true || app.autoFollowEnabled {
                Button {
                    app.toggleAutoFollow()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: app.agentFollowActive ? "arrow.triangle.2.circlepath" : "arrow.trianglehead.2.clockwise.rotate.90")
                            .font(.system(size: 9))
                        Text(app.autoFollowEnabled
                             ? (app.agentFollowActive ? "自动跟随 \(app.agentFollowRound)/\(AppState.maxAgentFollowRounds)" : "自动跟随 开")
                             : "自动跟随 关")
                            .font(.system(size: 9.5, weight: .medium))
                    }
                    .foregroundStyle(app.autoFollowEnabled ? palette.violet : palette.faint)
                }
                .buttonStyle(.plain)
                .help("开启后：模型提议的只读动作（自检 / 计划 / dry-run / 演示）会自动运行，结束后把结果交回模型继续判断，最多连续 \(AppState.maxAgentFollowRounds) 轮。真实修复与代码写入仍需要你确认。")
            }
        }
    }

    private var intentLabel: String {
        guard !app.composerText.isEmpty else { return "只读" }
        let intent = Intents.infer(app.composerText)
        return Intents.label(intent)
    }

    private var intentTone: String {
        guard !app.composerText.isEmpty else { return "muted" }
        let intent = Intents.infer(app.composerText)
        if intent.kind == .approval { return "orange" }
        if intent.kind == .workflow && intent.mode == "auto" { return "violet" }
        if intent.kind == .navigate && (intent.page == "calibration" || intent.page == "diagnosis" || intent.page == "motion") { return "violet" }
        if intent.kind == .codeRepair { return "violet" }
        return "muted"
    }

    private var showSlashMenu: Bool {
        let text = app.composerText
        return text.hasPrefix("/") && !text.contains(" ") && !text.contains("\n")
    }

    private var slashCandidates: [SlashCommand] {
        Array(Intents.matches(app.composerText).prefix(7))
    }

    private var slashMenu: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(slashCandidates) { command in
                Button {
                    app.composerText = "/\(command.name) "
                    focused = true
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: command.symbol)
                            .font(.system(size: 10))
                            .frame(width: 14)
                            .foregroundStyle(palette.muted)
                        Text("/\(command.name)")
                            .font(.system(size: 11, design: .monospaced))
                        Text(command.detail)
                            .font(.system(size: 10.5))
                            .foregroundStyle(palette.muted)
                        Spacer()
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.text)
            }
        }
        .padding(.vertical, 4)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 8, x: 0, y: 3)
    }

    private func handleImport(_ result: Result<[URL], Error>) {
        switch result {
        case .failure(let error):
            app.toast("读取图片失败", error.localizedDescription, tone: "fail")
        case .success(let urls):
            for url in urls {
                let accessing = url.startAccessingSecurityScopedResource()
                defer { if accessing { url.stopAccessingSecurityScopedResource() } }
                do {
                    let data = try Data(contentsOf: url)
                    guard app.pendingImages.count < 6 else {
                        app.toast("最多上传 6 张图片", "请先移除已有图片后再添加", tone: "warn")
                        continue
                    }
                    app.pendingImages.append(
                        PickedImage(
                            name: url.lastPathComponent,
                            mime: mimeType(for: url),
                            data: data
                        )
                    )
                } catch {
                    app.toast("读取图片失败", url.lastPathComponent, tone: "fail")
                }
            }
        }
    }

    private func mimeType(for url: URL) -> String {
        switch url.pathExtension.lowercased() {
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        default: return "image/png"
        }
    }
}
