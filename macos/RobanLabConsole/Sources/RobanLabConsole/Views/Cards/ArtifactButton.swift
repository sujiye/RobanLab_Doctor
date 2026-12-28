import SwiftUI

// MARK: - 通用：产物按钮

struct ArtifactButton: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    var path: String?
    var label: String
    var symbol: String = "doc.text"

    var body: some View {
        if let path, !path.isEmpty {
            Button {
                app.openArtifact(path: path)
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: symbol)
                        .foregroundStyle(palette.blue)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(label)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(palette.text)
                        Text(path)
                            .font(.system(size: 8.5, design: .monospaced))
                            .foregroundStyle(palette.faint)
                            .lineLimit(1)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 8))
                        .foregroundStyle(palette.faint)
                }
                .padding(6)
                .background(palette.panelAlt, in: Radii.shape(Radii.small))
                .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                .contentShape(Radii.shape(Radii.small))
            }
            .buttonStyle(.plain)
        }
    }
}
