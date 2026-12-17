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
                if app.hasRunningRun, let run = app.runs.values.first(where: { $0.isRunning }) {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text("正在运行：\(run.label)")
                            .font(.system(size: 10.5))
                            .foregroundStyle(palette.muted)
                        Spacer()
                        Button("停止运行…") { app.requestCancelRun() }
                            .btn(.ghost, small: true)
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
                        .disabled(app.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && app.pendingImages.isEmpty)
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
        if intent.kind == .navigate && (intent.page == "calibration" || intent.page == "diagnosis") { return "violet" }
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
