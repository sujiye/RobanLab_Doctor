import SwiftUI

// MARK: - 通用组件

struct SheetHeader: View {
    @Environment(\.palette) private var palette
    var title: String
    var sub: String
    var symbol: String
    var tone: String = "accent"

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                ZStack {
                    Radii.shape(Radii.control).fill(palette.tone(tone).opacity(0.14)).frame(width: 34, height: 34)
                    Image(systemName: symbol)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(palette.tone(tone))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.system(size: 15, weight: .bold))
                    Text(sub).font(.system(size: 10)).foregroundStyle(palette.muted)
                }
                Spacer()
                Button {
                    // 关闭由各 sheet 自己的按钮处理；这里不发通知
                } label: {
                    EmptyView()
                }
                .frame(width: 0, height: 0)
            }
            .padding(14)
            Rectangle().fill(palette.line).frame(height: 1)
        }
    }
}

struct SheetFooter<Content: View>: View {
    @Environment(\.palette) private var palette
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(palette.line).frame(height: 1)
            HStack(spacing: 8) {
                content
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .background(palette.panel)
    }
}

struct LabeledField<Content: View>: View {
    @Environment(\.palette) private var palette
    var label: String
    @ViewBuilder var content: Content

    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(palette.muted)
            content
        }
    }
}

extension View {
    func fieldBox() -> some View {
        modifier(FieldBoxModifier())
    }
}

private struct FieldBoxModifier: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(palette.panel, in: Radii.shape(Radii.control))
            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }
}
