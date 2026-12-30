import SwiftUI
import UniformTypeIdentifiers

struct DiagnosisPage: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    @State private var importerPresented = false

    private let parts: [(String, String)] = [
        ("arm", "手臂 / 肘 / 肩"),
        ("head", "头部 / 颈部"),
        ("leg", "腿 / 胯 / 脚"),
        ("camera", "相机 / 视觉"),
        ("battery", "电源 / 电池"),
        ("voice", "麦克风 / 语音"),
        ("walk", "行走 / 步态"),
        ("other", "其他 / 不确定")
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                InspectSubNav()
                PageHeaderView(
                    kicker: "VISUAL DIAGNOSIS",
                    title: "视觉诊断",
                    desc: "结合现场文字主诉、实拍照片与运行数据交叉定位软硬件故障。",
                    trailing: nil
                )
                HStack(alignment: .top, spacing: 12) {
                    formPanel
                        .frame(width: 440)
                    resultsColumn
                }
            }
            .padding(18)
            .frame(maxWidth: 1180, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .fileImporter(
            isPresented: $importerPresented,
            allowedContentTypes: [.image],
            allowsMultipleSelection: true
        ) { result in
            if case .success(let urls) = result {
                for url in urls {
                    let accessing = url.startAccessingSecurityScopedResource()
                    defer { if accessing { url.stopAccessingSecurityScopedResource() } }
                    if let data = try? Data(contentsOf: url) {
                        app.addDiagnosisImages(data: data, name: url.lastPathComponent)
                    }
                }
            }
        }
    }

    private var imagePickerLabel: String {
        let count = app.diagnosis.images.count
        return count >= 6 ? "已选 6 / 6 张（已达上限，删除后可继续添加）" : "已选 \(count) / 6 张 · 选择 PNG / JPEG / WebP 图片"
    }

    private var formPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Image(systemName: "camera").foregroundStyle(palette.blue)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("现场描述与图片").font(.system(size: 12, weight: .bold))
                        Text("没有机器人连接也能先给候选原因")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                    Pill(text: "多证据", tone: "violet")
                }
                LabeledField("发生了什么？*") {
                    TextEditor(text: $app.diagnosis.description)
                        .font(.system(size: 11.5))
                        .scrollContentBackground(.hidden)
                        .frame(height: 64)
                        .padding(6)
                        .background(palette.panel, in: Radii.shape(Radii.control))
                        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                }
                HStack(spacing: 10) {
                    LabeledField("部位") {
                        Picker("", selection: $app.diagnosis.part) {
                            ForEach(parts, id: \.0) { value, label in
                                Text(label).tag(value)
                            }
                        }
                        .labelsHidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    LabeledField("什么时候开始") {
                        TextField("今天上午", text: $app.diagnosis.since)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                }
                HStack(spacing: 10) {
                    LabeledField("最近变化") {
                        TextField("拆装 / 摔碰 / 升级", text: $app.diagnosis.recent)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    LabeledField("报错原文") {
                        TextField("终端红字 / ROS 报错", text: $app.diagnosis.error)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                }
                LabeledField("现场图片") {
                    VStack(alignment: .leading, spacing: 6) {
                        Button {
                            importerPresented = true
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "square.and.arrow.up")
                                Text(imagePickerLabel)
                                Spacer()
                            }
                            .padding(8)
                            .background(palette.panelAlt, in: Radii.shape(Radii.control))
                            .overlay(Radii.shape(Radii.control).strokeBorder(palette.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
                            .contentShape(Radii.shape(Radii.control))
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.muted)
                        .opacity(app.diagnosis.images.count >= 6 ? 0.55 : 1)
                        .disabled(app.diagnosis.images.count >= 6)
                        if !app.diagnosis.images.isEmpty {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 74), spacing: 5)], spacing: 5) {
                                ForEach(app.diagnosis.images) { image in
                                    ZStack(alignment: .topTrailing) {
                                        if let nsImage = image.nsImage {
                                            Image(nsImage: nsImage)
                                                .resizable()
                                                .scaledToFill()
                                                .frame(height: 64)
                                                .clipped()
                                        }
                                        Button {
                                            app.diagnosis.images.removeAll { $0.id == image.id }
                                        } label: {
                                            Image(systemName: "xmark")
                                                .font(.system(size: 7, weight: .bold))
                                                .padding(3)
                                                .background(palette.panel, in: Radii.shape(3))
                                        }
                                        .buttonStyle(.plain)
                                    }
                                    .clipShape(Radii.shape(Radii.small))
                                    .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                                }
                            }
                        }
                    }
                }
                observationsSection
                CalloutView(
                    tone: "info",
                    text: "结合照片、现场描述与运行数据交叉定位可能原因；遇冒烟、焦味或过热请先断电。",
                    symbol: "info.circle"
                )
                Button(app.diagnosis.submitting ? "正在整理证据…" : "开始诊断") {
                    app.submitVisualDiagnosis()
                }
                .btn(.primary)
                .frame(maxWidth: .infinity)
                .disabled(app.diagnosis.submitting)
            }
        }
    }

    private var observationsSection: some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 6) {
                Text("记录画面中可直接观察到的状态与待核实项，便于与运行数据交叉对照。")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                    obsField("场景", "拍摄角度、光线、画面范围", $app.diagnosis.obsScene)
                    obsField("机器人姿态", "站立 / 坐 / 手臂下垂", $app.diagnosis.obsRobotPose)
                    obsField("受影响部位", "描述可见的异常部位", $app.diagnosis.obsAffectedPart)
                    obsField("线缆", "脱落、破损、遮挡", $app.diagnosis.obsCables)
                    obsField("接头", "松动、脱出、看不清", $app.diagnosis.obsConnectors)
                    obsField("指示灯", "颜色、闪烁", $app.diagnosis.obsLeds)
                    obsField("屏幕文字", "可见报错", $app.diagnosis.obsScreenText)
                    obsField("结构损伤", "变形、裂纹、缺失", $app.diagnosis.obsDamage)
                }
                LabeledField("可见事实（每行一条）") {
                    TextEditor(text: $app.diagnosis.obsFacts)
                        .font(.system(size: 10.5))
                        .scrollContentBackground(.hidden)
                        .frame(height: 48)
                        .padding(5)
                        .background(palette.panel, in: Radii.shape(Radii.control))
                        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                }
                LabeledField("无法确认（每行一条）") {
                    TextEditor(text: $app.diagnosis.obsUncertain)
                        .font(.system(size: 10.5))
                        .scrollContentBackground(.hidden)
                        .frame(height: 48)
                        .padding(5)
                        .background(palette.panel, in: Radii.shape(Radii.control))
                        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                }
            }
            .padding(.top, 6)
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "eye").font(.system(size: 9))
                Text("结构化视觉观察（由你看图填写）")
                    .font(.system(size: 10.5, weight: .semibold))
            }
            .foregroundStyle(palette.muted)
        }
    }

    private func obsField(_ label: String, _ placeholder: String, _ binding: Binding<String>) -> some View {
        LabeledField(label) {
            TextField(placeholder, text: binding)
                .textFieldStyle(.plain)
                .font(.system(size: 10.5))
                .fieldBox()
        }
    }

    @ViewBuilder
    private var resultsColumn: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let run = app.runs.values.first(where: { $0.isRunning && $0.action == "visual" }) {
                RunCardView(run: run)
            }
            if let result = app.diagnosis.result {
                HStack(spacing: 6) {
                    Pill(text: "诊断完成", tone: "accent", symbol: "checkmark")
                    if let path = result.general?.reportPath {
                        Text(path)
                            .font(.system(size: 9, design: .monospaced))
                            .foregroundStyle(palette.faint)
                            .lineLimit(1)
                    }
                    Spacer()
                    if let path = result.general?.reportPath {
                        Button("查看报告") {
                            app.route = .reports
                            Task {
                                await app.loadReports()
                                await app.loadReport(id: path)
                            }
                        }
                        .btn(.ghost, small: true)
                    }
                    Button("清空结果") { app.diagnosis.resetResult() }
                        .btn(.ghost, small: true)
                }
                ResultCardsView(result: result, run: app.runs[app.diagnosis.runID ?? ""])
            } else if app.runs.values.first(where: { $0.isRunning && $0.action == "visual" }) == nil {
                PanelBox {
                    EmptyStateView(
                        symbol: "camera",
                        title: "还没有诊断结果",
                        detail: "填写描述并上传现场图片。视觉观察由你看图填写，workflow 不假装自己能看图。"
                    )
                }
            }
        }
    }
}
