import SwiftUI

// MARK: - 通用页面组件

struct PageHeaderView: View {
    @Environment(\.palette) private var palette
    var kicker: String
    var title: String
    var desc: String
    var trailing: AnyView?

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(kicker)
                    .font(.system(size: 9, weight: .bold))
                    .textCase(.uppercase)
                    .tracking(1.6)
                    .foregroundStyle(palette.accentInk)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(palette.accent, in: Radii.shape(4))
                Text(title)
                    .font(.system(size: 24, weight: .black))
                Text(desc)
                    .font(.system(size: 11))
                    .foregroundStyle(palette.muted)
                    .lineSpacing(2)
                    .frame(maxWidth: 640, alignment: .leading)
            }
            Spacer()
            if let trailing { trailing }
        }
    }
}

struct StatTile: View {
    @Environment(\.palette) private var palette
    var label: String
    var value: String
    var sub: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.system(size: 9, weight: .semibold))
                .textCase(.uppercase)
                .tracking(0.6)
                .foregroundStyle(palette.faint)
            Text(value)
                .font(.system(size: 20, weight: .bold, design: .monospaced))
                .foregroundStyle(palette.text)
            Text(sub)
                .font(.system(size: 9))
                .foregroundStyle(palette.faint)
                .lineLimit(1)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }
}

struct EmptyStateView: View {
    @Environment(\.palette) private var palette
    var symbol: String
    var title: String
    var detail: String

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 22))
                .foregroundStyle(palette.faint)
            Text(title)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(palette.muted)
            Text(detail)
                .font(.system(size: 10.5))
                .foregroundStyle(palette.faint)
                .multilineTextAlignment(.center)
        }
        .padding(28)
        .frame(maxWidth: .infinity)
    }
}

struct SearchBox: View {
    @Environment(\.palette) private var palette
    var placeholder: String
    @Binding var text: String

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 10))
                .foregroundStyle(palette.faint)
            TextField(placeholder, text: $text)
                .textFieldStyle(.plain)
                .font(.system(size: 11.5))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(palette.panel, in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }
}

struct SegmentChips: View {
    @Environment(\.palette) private var palette
    var options: [(String, String)]
    @Binding var selection: String

    var body: some View {
        HStack(spacing: 4) {
            ForEach(options, id: \.0) { key, label in
                Button {
                    selection = key
                } label: {
                    Text(label)
                        .font(.system(size: 10, weight: .semibold))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .foregroundStyle(selection == key ? palette.accentInk : palette.muted)
                        .background(selection == key ? palette.accent : palette.panel)
                        .overlay(Capsule().stroke(selection == key ? palette.accent : palette.line, lineWidth: 1))
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

// MARK: - 知识库

struct KBPage: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                PageHeaderView(
                    kicker: "KNOWLEDGE BASE",
                    title: "知识库",
                    desc: "只存经验，不存命令。剧本动作必须命中 repair 白名单；连续失败会标记 degraded，冷却期内复发会转人工。",
                    trailing: AnyView(
                        HStack(spacing: 6) {
                            Button("刷新") { app.refreshKBPayload() }
                                .btn(.secondary, small: true)
                            Button("安全边界") { app.navigate(.safety) }
                                .btn(.ghost, small: true)
                        }
                    )
                )
                if let kb = app.kb {
                    stats(kb)
                    filters(kb)
                    caseGrid(kb)
                    eventsPanel(kb)
                } else {
                    PanelBox {
                        if app.connectedToServer {
                            HStack(spacing: 6) {
                                ProgressView().controlSize(.small)
                                Text("正在加载知识库…")
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.muted)
                            }
                        } else {
                            EmptyStateView(symbol: "book", title: "知识库未能加载", detail: "请确认本地客户端服务已启动，然后刷新。")
                        }
                    }
                }
            }
            .padding(18)
            .frame(maxWidth: 1100, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .task { await app.loadKB() }
    }

    private func stats(_ kb: KBPayload) -> some View {
        let summary = kb.summary
        return HStack(spacing: 8) {
            StatTile(
                label: "案例总数",
                value: "\(summary?.cases ?? kb.cases.count)",
                sub: "\(summary?.learned ?? 0) 个习得 · \((summary?.cases ?? kb.cases.count) - (summary?.learned ?? 0)) 个种子"
            )
            StatTile(label: "可自动修复", value: "\(summary?.autoRepairable ?? 0)", sub: "动作必须命中白名单")
            StatTile(
                label: "历史成功率",
                value: summary?.successRate.map { "\(Int($0))%" } ?? "—",
                sub: "\(summary?.successes ?? 0)/\(summary?.attempts ?? 0) 次尝试"
            )
            StatTile(label: "审计事件", value: "\(summary?.events ?? kb.events.count)", sub: "\(summary?.degraded ?? 0) 个 degraded")
        }
    }

    private func filters(_ kb: KBPayload) -> some View {
        HStack(spacing: 8) {
            SearchBox(placeholder: "搜索案例、组件、检查项…", text: $app.kbQuery)
                .frame(maxWidth: 320)
            SegmentChips(
                options: [
                    ("all", "全部"),
                    ("auto", "可自动"),
                    ("manual", "人工"),
                    ("degraded", "Degraded"),
                    ("learned", "习得")
                ],
                selection: $app.kbSegment
            )
            Spacer()
            Text("\(kb.cases.count) cases")
                .font(.system(size: 9.5, design: .monospaced))
                .foregroundStyle(palette.faint)
        }
    }

    private var filteredCases: [KBCase] {
        let query = app.kbQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (app.kb?.cases ?? []).filter { item in
            if !query.isEmpty {
                var haystack = [item.title, item.component, item.id, item.notes]
                    .compactMap { $0 }
                    .joined(separator: " ")
                haystack += " " + (item.checkIds ?? []).joined(separator: " ")
                haystack += " " + (item.caveats ?? []).joined(separator: " ")
                if !haystack.lowercased().contains(query) { return false }
            }
            switch app.kbSegment {
            case "auto": return item.autoRepairable == true
            case "manual": return item.autoRepairable != true
            case "degraded": return item.degraded == true
            case "learned": return item.source != "seed"
            default: return true
            }
        }
    }

    @ViewBuilder
    private func caseGrid(_ kb: KBPayload) -> some View {
        if filteredCases.isEmpty {
            PanelBox {
                EmptyStateView(symbol: "magnifyingglass", title: "没有匹配的案例", detail: "换一个关键词，或切换筛选条件。")
            }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 280), spacing: 8)], spacing: 8) {
                ForEach(filteredCases) { item in
                    caseCard(item)
                }
            }
        }
    }

    private func caseCard(_ item: KBCase) -> some View {
        let attempts = item.stats?.attempts ?? 0
        let successes = item.stats?.successes ?? 0
        let rate = attempts > 0 ? Int(Double(successes) / Double(attempts) * 100) : 0
        return Button {
            app.openCase(item)
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Text(item.component ?? "unknown")
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                    Spacer()
                    if item.degraded == true { Pill(text: "DEGRADED", tone: "fail") }
                    Pill(text: item.autoRepairable == true ? "可自动" : "人工", tone: item.autoRepairable == true ? "accent" : "blue")
                }
                Text(item.title ?? "")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(palette.text)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 4) {
                    Text(item.source == "seed" ? "种子" : "习得")
                    Text("·")
                    Text(attempts > 0 ? "\(successes)/\(attempts)" : "未运行")
                    if let cooldown = item.cooldownMs {
                        Text("· 冷却 \(Int(cooldown / 60000))m")
                    }
                    if let recurrences = item.recurrences, recurrences > 0 {
                        Text("· 复发 \(recurrences)")
                    }
                }
                .font(.system(size: 9))
                .foregroundStyle(palette.faint)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(palette.panelAlt)
                        Capsule().fill(rate > 0 ? palette.accent : palette.line).frame(width: geo.size.width * CGFloat(rate) / 100)
                    }
                }
                .frame(height: 4)
                HStack {
                    Spacer()
                    Text(attempts > 0 ? "\(rate)%" : "NO DATA")
                        .font(.system(size: 8.5, design: .monospaced))
                        .foregroundStyle(palette.faint)
                }
                if item.containsIp == true {
                    Text("案例含 IP，展示时已脱敏，连接信息不会被采用")
                        .font(.system(size: 8.5))
                        .foregroundStyle(palette.red)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panel, in: Radii.shape(Radii.panel))
            .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
            .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
            .contentShape(Radii.shape(Radii.panel))
        }
        .buttonStyle(.plain)
    }

    private func eventsPanel(_ kb: KBPayload) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "terminal").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("审计日志").font(.system(size: 12, weight: .bold))
                        Text("kb/events.jsonl · 展示时已脱敏 IP")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                    Pill(text: "最近 \(min(12, kb.events.count)) 条", tone: "muted")
                }
                let events = Array(kb.events.prefix(12))
                if events.isEmpty {
                    EmptyStateView(symbol: "clock", title: "还没有审计事件", detail: "真实执行修复或发生复发后，这里会记录结果。")
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(events) { event in
                            eventRow(event)
                        }
                    }
                }
            }
        }
    }

    private func eventRow(_ event: KBEvent) -> some View {
        HStack(alignment: .top, spacing: 7) {
            Circle()
                .fill(event.status == "failed" ? palette.red : (event.status == "success" ? palette.ok : palette.faint))
                .frame(width: 5, height: 5)
                .padding(.top, 4)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(eventLabel(event.kind))
                        .font(.system(size: 10.5, weight: .medium))
                    if let unitId = event.unitId { Pill(text: unitId, tone: "muted") }
                    if let status = event.status { Pill(text: status, tone: status == "success" ? "ok" : status == "failed" ? "fail" : "warn") }
                    if let caseId = event.caseId {
                        Button(caseId) {
                            if let item = app.kb?.cases.first(where: { $0.id == caseId }) {
                                app.openCase(item)
                            }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.blue)
                    }
                }
                HStack(spacing: 6) {
                    if let ts = event.ts { Text(Fmt.dateTime(iso: ts)) }
                    if let duration = event.durationMs, duration > 0 {
                        Text("\(Int(duration / 1000))s")
                    }
                }
                .font(.system(size: 8.5))
                .foregroundStyle(palette.faint)
                if let note = event.note, !note.isEmpty {
                    Text(note)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.muted)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private func eventLabel(_ kind: String?) -> String {
        switch kind {
        case "repair-attempt": return "修复尝试"
        case "recurrence": return "冷却期复发"
        case "learn": return "经验更新"
        default: return kind ?? "事件"
        }
    }
}
