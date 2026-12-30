import SwiftUI

// MARK: - 调色板（Hypergryph 风格：纸张底色 + 酸性黄绿 + 橙色 + 直角硬阴影）

struct Palette {
    var bg: Color
    var panel: Color
    var panelAlt: Color
    var text: Color
    var muted: Color
    var faint: Color
    var line: Color
    var lineStrong: Color
    var accent: Color
    var accentFg: Color
    var accentInk: Color
    /// 深色主题标记：用于按钮配色分层（浅色/深色下对比度达标的前景色与危险色不同）。
    var isDark: Bool
    var orange: Color
    var red: Color
    var amber: Color
    var blue: Color
    var violet: Color
    var ok: Color
    var warn: Color
    var unknown: Color
    var terminalBg: Color
    var terminalText: Color

    static let light = Palette(
        bg: Color(hex: 0xF3F3EA),
        panel: Color(hex: 0xFBFBF4),
        panelAlt: Color(hex: 0xEEEEE2),
        text: Color(hex: 0x15180F),
        muted: Color(hex: 0x4F5544),
        faint: Color(hex: 0x5F6552),
        line: Color(hex: 0xB5B7A2),
        lineStrong: Color(hex: 0x8E917B),
        accent: Color(hex: 0xC5E801),
        accentFg: Color(hex: 0x4C7A1E),
        accentInk: Color(hex: 0x101400),
        isDark: false,
        orange: Color(hex: 0xB83E00),
        red: Color(hex: 0xC93A2B),
        amber: Color(hex: 0x8C5A00),
        blue: Color(hex: 0x2F5C9E),
        violet: Color(hex: 0x6A4FA3),
        ok: Color(hex: 0x4C7A1E),
        warn: Color(hex: 0x8C5A00),
        unknown: Color(hex: 0x2F5C9E),
        terminalBg: Color(hex: 0x15180F),
        terminalText: Color(hex: 0xDCE3C8)
    )

    static let dark = Palette(
        bg: Color(hex: 0x0D0F0B),
        panel: Color(hex: 0x15180F),
        panelAlt: Color(hex: 0x1B1F15),
        text: Color(hex: 0xECEEDF),
        muted: Color(hex: 0xA8AE98),
        faint: Color(hex: 0x8B927D),
        line: Color(hex: 0x444B34),
        lineStrong: Color(hex: 0x636C4D),
        accent: Color(hex: 0xC5E801),
        accentFg: Color(hex: 0xC5E801),
        accentInk: Color(hex: 0x101400),
        isDark: true,
        orange: Color(hex: 0xFF7A33),
        red: Color(hex: 0xE6675A),
        amber: Color(hex: 0xE0B341),
        blue: Color(hex: 0x7EA3D8),
        violet: Color(hex: 0xA88BD4),
        ok: Color(hex: 0x9DBE5A),
        warn: Color(hex: 0xE0B341),
        unknown: Color(hex: 0x7EA3D8),
        terminalBg: Color(hex: 0x0A0C08),
        terminalText: Color(hex: 0xDCE3C8)
    )

    func tone(_ name: String) -> Color {
        switch name {
        case "ok", "success": return ok
        case "warn", "amber": return warn
        case "fail", "red": return red
        case "unknown", "blue": return blue
        case "violet": return violet
        case "orange": return orange
        case "accent": return accent
        default: return muted
        }
    }
}

private struct PaletteKey: EnvironmentKey {
    static let defaultValue: Palette = .light
}

extension EnvironmentValues {
    var palette: Palette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
}

// MARK: - 圆角规格（与 macOS 原生控件统一的圆角矩形风格）

enum Radii {
    /// 大面板 / 卡片
    static let panel: CGFloat = 10
    /// 普通控件（按钮、输入框）
    static let control: CGFloat = 8
    /// 小控件 / 内嵌小块
    static let small: CGFloat = 6
    /// 输入栏等大控件
    static let composer: CGFloat = 12

    static func shape(_ radius: CGFloat) -> RoundedRectangle {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
    }
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: alpha
        )
    }
}

// MARK: - 复用组件

struct PanelBox<Content: View>: View {
    @Environment(\.palette) private var palette
    var padding: CGFloat = 14
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panel, in: Radii.shape(Radii.panel))
            .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
            .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
    }
}

struct SectionTitle: View {
    @Environment(\.palette) private var palette
    var symbol: String?
    var text: String
    var trailing: AnyView?

    init(symbol: String? = nil, _ text: String, trailing: AnyView? = nil) {
        self.symbol = symbol
        self.text = text
        self.trailing = trailing
    }

    var body: some View {
        HStack(spacing: 6) {
            if let symbol {
                Image(systemName: symbol).font(.system(size: 11, weight: .semibold))
            }
            Text(text)
                .font(.system(size: 11, weight: .semibold))
                .textCase(.uppercase)
                .tracking(0.8)
            Spacer()
            if let trailing { trailing }
        }
        .foregroundStyle(palette.muted)
    }
}

struct KVRow: View {
    @Environment(\.palette) private var palette
    var key: String
    var value: String
    var mono: Bool = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(key)
                .font(.system(size: 11.5))
                .foregroundStyle(palette.muted)
                .frame(width: 92, alignment: .leading)
            Text(value)
                .font(.system(size: 11.5, design: mono ? .monospaced : .default))
                .foregroundStyle(palette.text)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct Pill: View {
    @Environment(\.palette) private var palette
    var text: String
    var tone: String = "muted"
    var symbol: String?
    /// 仅显式开启时转大写（与 Windows 端 Pill.qml 的 uppercase: false 默认一致）。
    var uppercase: Bool = false
    /// 正数时限制文本最大宽度并尾部截断；默认不限宽。
    var maxTextWidth: CGFloat? = nil

    var body: some View {
        HStack(spacing: 4) {
            if let symbol {
                Image(systemName: symbol).font(.system(size: 9, weight: .semibold))
            }
            pillText
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .foregroundStyle(pillForeground)
        .background(pillBackground)
        .overlay(Capsule().stroke(pillBorder, lineWidth: 0.8))
        .clipShape(Capsule())
    }

    @ViewBuilder private var pillText: some View {
        let base = Text(text)
            .font(.system(size: 10, weight: .semibold))
            .textCase(uppercase ? .uppercase : nil)
            .tracking(0.3)
        if let maxTextWidth, maxTextWidth > 0 {
            base
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: maxTextWidth, alignment: .leading)
        } else {
            base
        }
    }

    private var color: Color { palette.tone(tone) }

    private var pillForeground: Color {
        switch tone {
        case "accent": return palette.accentInk
        default: return color
        }
    }

    private var pillBackground: Color {
        switch tone {
        case "accent": return palette.accent
        case "muted": return palette.panelAlt
        default: return color.opacity(0.10)
        }
    }

    private var pillBorder: Color {
        switch tone {
        case "accent": return palette.accent
        case "muted": return palette.line
        default: return color.opacity(0.35)
        }
    }
}

// MARK: - 按钮

struct BtnStyle: ButtonStyle {
    @Environment(\.palette) private var palette
    enum Kind { case primary, secondary, ghost, amber, danger }
    var kind: Kind = .secondary
    var small = false

    private var radius: CGFloat { small ? Radii.small : Radii.control }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: small ? 11 : 12, weight: .semibold))
            .padding(.horizontal, small ? 10 : 14)
            .padding(.vertical, small ? 5 : 7)
            .foregroundStyle(foreground)
            .background(background.opacity(configuration.isPressed ? 0.75 : 1), in: Radii.shape(radius))
            .overlay(Radii.shape(radius).stroke(border, lineWidth: kind == .ghost ? 0 : 1))
            .shadow(color: palette.text.opacity(kind == .ghost ? 0 : 0.10), radius: 5, x: 0, y: 2)
            .contentShape(Radii.shape(radius))
    }

    private var dangerFill: Color {
        palette.isDark ? Color(hex: 0xB83226) : palette.red
    }

    private var foreground: Color {
        switch kind {
        case .primary: return palette.accentInk
        case .amber: return palette.isDark ? palette.accentInk : .white
        case .danger: return .white
        case .secondary, .ghost: return palette.text
        }
    }

    private var background: Color {
        switch kind {
        case .primary: return palette.accent
        case .amber: return palette.orange
        case .danger: return dangerFill
        case .secondary: return palette.panel
        case .ghost: return .clear
        }
    }

    private var border: Color {
        switch kind {
        case .primary: return palette.accent
        case .amber: return palette.orange
        case .danger: return dangerFill
        case .secondary: return palette.lineStrong
        case .ghost: return .clear
        }
    }
}

extension View {
    func btn(_ kind: BtnStyle.Kind = .secondary, small: Bool = false) -> some View {
        buttonStyle(BtnStyle(kind: kind, small: small))
    }
}

// MARK: - 背景

struct BlueprintBackground: View {
    @Environment(\.palette) private var palette

    var body: some View {
        Canvas { context, size in
            let spacing: CGFloat = 26
            let color = palette.blue.opacity(0.07)
            var path = Path()
            var x: CGFloat = 0
            while x <= size.width {
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x, y: size.height))
                x += spacing
            }
            var y: CGFloat = 0
            while y <= size.height {
                path.move(to: CGPoint(x: 0, y: y))
                path.addLine(to: CGPoint(x: size.width, y: y))
                y += spacing
            }
            context.stroke(path, with: .color(color), lineWidth: 0.5)
        }
        .background(palette.bg)
        .allowsHitTesting(false)
    }
}
