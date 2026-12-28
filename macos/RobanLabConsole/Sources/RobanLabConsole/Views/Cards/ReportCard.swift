import SwiftUI

// MARK: - 报告

struct ReportCardView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let path: String

    var body: some View {
        ResultCard(symbol: "doc.text", tone: "blue", title: "诊断报告", sub: "Markdown 已写入本地报告目录") {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    app.openArtifact(path: path)
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "doc.text")
                            .foregroundStyle(palette.blue)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(Fmt.fileName(path))
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(palette.text)
                            Text(path)
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9))
                            .foregroundStyle(palette.faint)
                    }
                    .padding(8)
                    .background(palette.panelAlt, in: Radii.shape(Radii.control))
                    .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                    .contentShape(Radii.shape(Radii.control))
                }
                .buttonStyle(.plain)
                HStack(spacing: 6) {
                    Button("在报告中查看") {
                        app.route = .reports
                        Task {
                            await app.loadReports()
                            await app.loadReport(id: path)
                        }
                    }
                    .btn(.secondary, small: true)
                    Button("复制路径") { app.copyToPasteboard(path) }
                        .btn(.ghost, small: true)
                    Spacer()
                    Text(path)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .lineLimit(1)
                }
            }
        }
    }
}
