import SwiftUI

struct SidebarView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Rectangle().fill(palette.line).frame(height: 1)
            sessionsSection
            Rectangle().fill(palette.line).frame(height: 1)
            pagesSection
            Spacer(minLength: 8)
            Rectangle().fill(palette.line).frame(height: 1)
            footer
        }
        .background(palette.panel)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                ZStack {
                    Radii.shape(6).fill(palette.accent).frame(width: 26, height: 26)
                    Text("R").font(.system(size: 15, weight: .black)).foregroundStyle(palette.accentInk)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text("ROBANLAB DOCTOR")
                        .font(.system(size: 12, weight: .black))
                        .tracking(0.5)
                    Text("CONSOLE · 本机诊断")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.muted)
                }
                Spacer()
            }
            Button {
                app.createSession()
                app.route = .chat
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "plus")
                    Text("新建诊断会话")
                    Spacer()
                    Text("⌘N").font(.system(size: 9, design: .monospaced)).foregroundStyle(palette.accentInk.opacity(0.6))
                }
                .frame(maxWidth: .infinity)
            }
            .btn(.primary)
        }
        .padding(12)
    }

    private var sessionsSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("会话")
                .font(.system(size: 9.5, weight: .semibold))
                .textCase(.uppercase)
                .tracking(1)
                .foregroundStyle(palette.faint)
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 4)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(app.sessions) { session in
                        sessionRow(session)
                    }
                }
                .padding(.horizontal, 6)
                .padding(.bottom, 6)
            }
            .frame(maxHeight: 240)
        }
    }

    private func sessionRow(_ session: LocalSession) -> some View {
        Button {
            app.selectSession(session.id)
            app.route = .chat
        } label: {
            HStack(spacing: 7) {
                Circle()
                    .fill(statusColor(session.status))
                    .frame(width: 6, height: 6)
                VStack(alignment: .leading, spacing: 1) {
                    Text(session.title)
                        .font(.system(size: 11.5, weight: session.id == app.activeSessionID ? .semibold : .regular))
                        .lineLimit(1)
                        .foregroundStyle(palette.text)
                    HStack(spacing: 4) {
                        Text(Fmt.relative(session.updatedAt))
                        if session.robots.count > 1 {
                            Text("· 已连接 \(session.robots.count) 台")
                        } else if session.robot != nil {
                            Text("· 已连接")
                        }
                    }
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(session.id == app.activeSessionID ? palette.panelAlt : Color.clear, in: Radii.shape(Radii.small))
            .overlay(alignment: .leading) {
                if session.id == app.activeSessionID {
                    Capsule().fill(palette.accent).frame(width: 2).padding(.vertical, 4)
                }
            }
            .contentShape(Radii.shape(Radii.small))
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button("删除会话", role: .destructive) {
                app.deleteSession(session.id)
            }
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "running": return palette.accent
        case "failed": return palette.red
        case "completed": return palette.ok
        default: return palette.faint
        }
    }

    private var pagesSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("工作区")
                .font(.system(size: 9.5, weight: .semibold))
                .textCase(.uppercase)
                .tracking(1)
                .foregroundStyle(palette.faint)
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 4)
            sidebarRow(
                title: "检测与标定",
                symbol: "figure.run",
                active: app.inspectRouteActive,
                badge: nil
            ) {
                app.navigate(app.lastInspectRoute)
            }
            ForEach([Route.kb, .reports, .fleet]) { page in
                sidebarRow(
                    title: page.title,
                    symbol: page.symbol,
                    active: app.route == page,
                    badge: badge(page)
                ) {
                    app.navigate(page)
                }
            }
        }
    }

    private func sidebarRow(title: String, symbol: String, active: Bool, badge: String?,
                            action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: symbol)
                    .font(.system(size: 11))
                    .frame(width: 16)
                Text(title)
                    .font(.system(size: 11.5, weight: active ? .semibold : .regular))
                Spacer()
                if let badge {
                    Text(badge)
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(active ? palette.panelAlt : Color.clear, in: Radii.shape(Radii.small))
            .foregroundStyle(palette.text)
            .contentShape(Radii.shape(Radii.small))
        }
        .buttonStyle(.plain)
    }

    private func badge(_ page: Route) -> String? {
        switch page {
        case .kb:
            if let count = app.kb?.summary?.cases { return "\(count)" }
            if let count = app.status?.counts?.kbCases { return "\(count)" }
            return nil
        case .reports:
            let count = app.reports.isEmpty ? (app.status?.counts?.reports ?? 0) : app.reports.count
            return count > 0 ? "\(count)" : nil
        case .fleet:
            let count = app.fleet.summary?.total ?? app.fleetRobots.count
            return count > 0 ? "\(count)" : nil
        default:
            return nil
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle()
                    .fill(app.connectedToServer ? palette.ok : palette.red)
                    .frame(width: 6, height: 6)
                Text(app.connectedToServer ? "本地服务已连接" : "本地服务未连接")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
                Spacer()
                Text(app.api.baseURL.absoluteString.replacingOccurrences(of: "http://", with: ""))
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
                    .lineLimit(1)
            }
            HStack(spacing: 6) {
                Button {
                    app.toggleTheme()
                } label: {
                    Image(systemName: app.settings.theme == "light" ? "moon" : "sun.max")
                }
                .btn(.ghost, small: true)
                .help("切换深浅色")
                Button {
                    app.sheet = .settings
                } label: {
                    Image(systemName: "gearshape")
                }
                .btn(.ghost, small: true)
                .help("设置")
                Button {
                    app.navigate(.safety)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "shield")
                            .font(.system(size: 10))
                        Text("操作安全须知")
                            .font(.system(size: 9.5, weight: .semibold))
                            .lineLimit(1)
                            .fixedSize()
                    }
                }
                .btn(app.route == .safety ? .secondary : .ghost, small: true)
                .help("操作安全须知")
                Spacer()
                Text("v2.0")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
                    .help("RobanLab Console v2.0 · Swift")
            }
        }
        .padding(12)
    }
}
