import SwiftUI

struct ReportsPage: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            PageHeaderView(
                kicker: "REPORTS",
                title: "报告",
                desc: "查看、检索与导出单机体检、多机对比、视觉诊断与零位标定报告。",
                trailing: AnyView(
                    HStack(spacing: 6) {
                        Button("多机对比与台账") { app.navigate(.fleet) }
                            .btn(.secondary, small: true)
                        Button("刷新") { Task { await app.loadReports(force: true) } }
                            .btn(.secondary, small: true)
                    }
                )
            )
            HStack(alignment: .top, spacing: 12) {
                listPanel
                    .frame(width: 320)
                readerPanel
            }
            .frame(maxHeight: .infinity)
        }
        .padding(18)
        .task {
            await app.loadReports()
            if app.reportID == nil, let first = app.reports.first {
                await app.loadReport(id: first.id)
            }
        }
    }

    private var filteredReports: [ReportMeta] {
        let query = app.reportQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return app.reports.filter { item in
            if app.reportFilter != "all", item.kind != app.reportFilter { return false }
            if query.isEmpty { return true }
            let hay = "\(item.title ?? "") \(item.name) \(item.kindLabel ?? "")".lowercased()
            return hay.contains(query)
        }
    }

    private var listPanel: some View {
        PanelBox(padding: 10) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "doc.text").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("全部报告").font(.system(size: 12, weight: .bold))
                        Text("\(app.reports.count) 个文件")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                }
                SearchBox(placeholder: "搜索报告…", text: $app.reportQuery)
                SegmentChips(
                    options: [
                        ("all", "全部"),
                        ("selfcheck", "自检"),
                        ("diagnosis", "诊断"),
                        ("calibration", "标定")
                    ],
                    selection: $app.reportFilter
                )
                ScrollView {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(filteredReports) { item in
                            reportRow(item)
                        }
                        if filteredReports.isEmpty {
                            EmptyStateView(symbol: "doc.text", title: "没有匹配的报告", detail: "运行一次自检或标定后，报告会出现在这里。")
                        }
                    }
                }
            }
        }
    }

    private func reportRow(_ item: ReportMeta) -> some View {
        Button {
            Task { await app.loadReport(id: item.id) }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title ?? item.name)
                    .font(.system(size: 11, weight: app.reportID == item.id ? .semibold : .regular))
                    .foregroundStyle(palette.text)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 5) {
                    Pill(text: item.kindLabel ?? "报告", tone: "muted")
                    Text(Fmt.relative(item.mtime))
                    Text(Fmt.bytes(item.size))
                }
                .font(.system(size: 8.5))
                .foregroundStyle(palette.faint)
            }
            .padding(7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(app.reportID == item.id ? palette.panelAlt : Color.clear, in: Radii.shape(Radii.small))
            .overlay(alignment: .leading) {
                if app.reportID == item.id {
                    Capsule().fill(palette.accent).frame(width: 2).padding(.vertical, 4)
                }
            }
            .contentShape(Radii.shape(Radii.small))
        }
        .buttonStyle(.plain)
    }

    private var readerPanel: some View {
        PanelBox(padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                let active = app.reports.first { $0.id == app.reportID }
                if let active {
                    HStack(spacing: 8) {
                        Text(active.title ?? active.name)
                            .font(.system(size: 12, weight: .semibold))
                            .lineLimit(1)
                        Text("\(Fmt.dateTime(active.mtime)) · \(Fmt.bytes(active.size))")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                        Spacer()
                        Button {
                            app.copyToPasteboard(active.id)
                        } label: {
                            Image(systemName: "doc.on.doc")
                        }
                        .btn(.ghost, small: true)
                        .help("复制路径")
                        Button("在 Finder 中打开") {
                            app.openArtifact(path: active.id)
                        }
                        .btn(.ghost, small: true)
                    }
                    .padding(10)
                    Rectangle().fill(palette.line).frame(height: 1)
                }
                ScrollView {
                    if let content = app.reportContent, let markdown = content.markdown {
                        MarkdownView(markdown)
                            .padding(14)
                    } else if app.reportID == nil {
                        EmptyStateView(symbol: "doc.text", title: "选择一份报告", detail: "点击左侧任意报告即可在此查看详细内容与导出结果。")
                            .padding(.top, 40)
                    } else if !app.reportError.isEmpty {
                        CalloutView(
                            tone: "fail",
                            text: "报告读取失败：\(app.reportError)",
                            symbol: "exclamationmark.triangle"
                        )
                        .padding(14)
                    } else {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.small)
                            Text("正在读取…")
                                .font(.system(size: 11))
                                .foregroundStyle(palette.muted)
                        }
                        .padding(20)
                    }
                }
            }
        }
    }
}
