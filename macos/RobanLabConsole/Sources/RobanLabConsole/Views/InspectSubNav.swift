import SwiftUI

/// 「检测与标定」分组子导航：运动测试 / 视觉诊断 / 零位标定。
struct InspectSubNav: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private struct TabItem: Identifiable {
        let id: String
        let route: Route
        let label: String
        let symbol: String
    }

    private let tabs: [TabItem] = [
        TabItem(id: "motion", route: .motion, label: "运动测试", symbol: "figure.run"),
        TabItem(id: "diagnosis", route: .diagnosis, label: "视觉诊断", symbol: "camera"),
        TabItem(id: "calibration", route: .calibration, label: "零位标定", symbol: "slider.horizontal.3")
    ]

    var body: some View {
        HStack(spacing: 4) {
            ForEach(tabs) { item in
                let tab = item.route
                let label = item.label
                let symbol = item.symbol
                let active = app.route == tab
                Button {
                    app.navigate(tab)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: symbol)
                            .font(.system(size: 10.5, weight: .semibold))
                        Text(label)
                            .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                    }
                    .foregroundStyle(active ? palette.accentFg : palette.muted)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(active ? palette.panel : Color.clear, in: Radii.shape(Radii.control))
                    .overlay(
                        Radii.shape(Radii.control)
                            .stroke(active ? palette.line : Color.clear, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .help(label)
            }
            Spacer(minLength: 0)
        }
        .padding(3)
        .background(palette.panelAlt, in: Radii.shape(Radii.control + 1))
        .overlay(Radii.shape(Radii.control + 1).stroke(palette.line, lineWidth: 1))
    }
}
