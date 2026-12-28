import SwiftUI

// MARK: - 卡片容器

struct ResultCard<Content: View>: View {
    @Environment(\.palette) private var palette
    var symbol: String
    var tone: String = "accent"
    var title: String
    var sub: String = ""
    var tools: AnyView?
    @ViewBuilder var content: Content

    init(
        symbol: String,
        tone: String = "accent",
        title: String,
        sub: String = "",
        tools: AnyView? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.symbol = symbol
        self.tone = tone
        self.title = title
        self.sub = sub
        self.tools = tools
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ZStack {
                    Radii.shape(7).fill(palette.tone(tone).opacity(0.12)).frame(width: 26, height: 26)
                    Image(systemName: symbol)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.tone(tone))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: 12.5, weight: .bold))
                        .foregroundStyle(palette.text)
                    if !sub.isEmpty {
                        Text(sub)
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                    }
                }
                Spacer()
                if let tools { tools }
            }
            content
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
    }
}
