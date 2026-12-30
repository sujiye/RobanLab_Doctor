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

private struct KBPageTab: Identifiable {
    let id: String
    let label: String
}

struct KBPage: View {
    @EnvironmentObject var app: AppState

    var body: some View {
        ScrollView {
            KBPageContent()
        }
        .task { await app.loadKB() }
        .overlay {
            if let detail = app.kbSourceDetail {
                KBSourceDetailOverlay(detail: detail)
                    .environmentObject(app)
            }
        }
    }
}

/// 知识库主体（无 ScrollView 包裹，便于用 ImageRenderer 做离屏冒烟渲染）。
struct KBPageContent: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    @State private var catalogTab = "k1"
    @State private var k3Kind = "all"
    @State private var expandK3Docs = false
    @State private var k4Query = ""
    @State private var k4Segment = "all"
    @State private var expandK4 = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            PageHeaderView(
                kicker: "KNOWLEDGE BASE",
                title: "知识库",
                desc: "集中浏览与检索 Roban 机型档案、课程实验资料、官方手册源码与历史排障案例。",
                trailing: AnyView(
                    Button("刷新") { app.refreshKBPayload() }
                        .btn(.secondary, small: true)
                )
            )
            if app.kb == nil && app.kbCatalog == nil && app.kbHeatmap == nil {
                loadingPanel
            } else {
                searchPanel
                catalogPanel
                heatmapPanel
                if let kb = app.kb, !kb.events.isEmpty {
                    eventsPanel(kb)
                }
            }
        }
        .padding(18)
        .frame(maxWidth: 1120, alignment: .leading)
        .frame(maxWidth: .infinity)
    }

    // MARK: 初次加载

    private var loadingPanel: some View {
        PanelBox {
            if app.kbLoading || app.kbCatalogLoading || app.kbHeatmapLoading {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("正在加载知识库…")
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                let err = app.kbError.isEmpty ? app.kbCatalogError : app.kbError
                EmptyStateView(
                    symbol: "book",
                    title: err.isEmpty ? "知识库暂未加载" : "知识库加载失败",
                    detail: err.isEmpty ? "请确认本地客户端服务已启动，然后点击上方刷新。" : err
                )
            }
        }
    }

    // MARK: 跨层知识检索

    private var searchPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(symbol: "magnifyingglass", "跨层知识检索")
                HStack(spacing: 8) {
                    SearchBox(
                        placeholder: "例如：下巴相机 / 零点 / StateJump / 舵机温度 / 代码报错",
                        text: $app.kbSearchQuery
                    )
                    Button(app.kbSearchLoading ? "检索中…" : "跨层检索") {
                        Task { await app.kbSearch() }
                    }
                    .btn(.primary, small: true)
                    .disabled(app.kbSearchLoading)
                }
                if let result = app.kbSearchResult {
                    let hits = Array(result.flattened(perLayer: 4).prefix(8))
                    Text("查询「\(result.query ?? app.kbSearchQuery)」 · 共找到 \(result.totalCount) 条相关结果")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.faint)
                    if hits.isEmpty {
                        EmptyStateView(symbol: "magnifyingglass", title: "没有找到相关内容", detail: "换一个关键词，或尝试更具体的部件/现象描述。")
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(Array(hits.enumerated()), id: \.offset) { _, hit in
                                searchHitRow(hit)
                            }
                        }
                    }
                } else if !app.kbSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text("输入关键词后点击「跨层检索」，同时搜索 K1–K4 四层知识。")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.faint)
                }
            }
        }
    }

    private func searchHitRow(_ hit: KBHit) -> some View {
        let layer = hit.layer ?? ""
        return Button {
            app.kbInspectSource(
                layer: layer,
                query: hit.title ?? hit.doc ?? hit.id ?? "",
                exactId: hit.id ?? hit.doc ?? ""
            )
        } label: {
            HStack(alignment: .top, spacing: 6) {
                layerPill(layer)
                VStack(alignment: .leading, spacing: 1) {
                    Text(hit.title ?? hit.doc ?? hit.id ?? "知识条目")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(palette.text)
                        .lineLimit(1)
                    if let snippet = hit.snippet, !snippet.isEmpty {
                        Text(String(snippet.prefix(260)))
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: 四层知识目录浏览

    private var catalogPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 9) {
                HStack(spacing: 8) {
                    SectionTitle(symbol: "books.vertical", "四层知识目录浏览")
                    Spacer()
                    Text("ROS 节点 \(app.kbCatalog?.K1?.rosNodesCount ?? 0) · 接口 \(app.kbCatalog?.K1?.interfaceCount ?? 0)")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
                if !app.kbCatalogError.isEmpty {
                    CalloutView(tone: "fail", text: "目录加载失败：\(app.kbCatalogError)", symbol: "exclamationmark.triangle")
                }
                catalogTabs
                switch catalogTab {
                case "k2": k2List
                case "k3": k3List
                case "k4": k4List
                default: k1List
                }
            }
        }
    }

    private var catalogTabs: some View {
        let profiles = app.kbCatalog?.K1?.robotProfiles?.count ?? 0
        let experiments = app.kbCatalog?.K2?.experiments?.count ?? 0
        let docs = app.kbCatalog?.K3?.documents?.count ?? 0
        let cases = app.kbCatalog?.K4?.casesCount ?? app.kb?.cases.count ?? 0
        let tabs: [KBPageTab] = [
            KBPageTab(id: "k1", label: "K1 设备档案 (\(profiles))"),
            KBPageTab(id: "k2", label: "K2 课程实验 (\(experiments))"),
            KBPageTab(id: "k3", label: "K3 官方手册与源码 (\(docs))"),
            KBPageTab(id: "k4", label: "K4 故障案例 (\(cases))")
        ]
        return HStack(spacing: 5) {
            ForEach(tabs) { item in
                Button(item.label) { catalogTab = item.id }
                    .btn(catalogTab == item.id ? .primary : .secondary, small: true)
            }
            Spacer(minLength: 0)
        }
    }

    // K1
    @ViewBuilder
    private var k1List: some View {
        let profiles = app.kbCatalog?.K1?.robotProfiles ?? []
        if profiles.isEmpty {
            if app.kbCatalogLoading {
                loadingLine("正在加载设备档案…")
            } else {
                EmptyStateView(symbol: "cpu", title: "暂无设备档案数据", detail: "连接本地服务后将自动加载 Roban 各代机型规格档案。")
            }
        } else {
            VStack(alignment: .leading, spacing: 5) {
                ForEach(profiles) { profile in
                    k1Row(profile)
                }
            }
        }
    }

    private func k1Row(_ profile: K1RobotProfile) -> some View {
        let title = profile.robotModel ?? profile.profileId ?? "Roban 机型"
        let status = profile.reviewStatus ?? ""
        let label: String
        let tone: String
        switch status {
        case "verified_with_lab_unit": label = "实机已核对"; tone = "ok"
        case "needs_hardware_spot_check", "pending_lab_verification": label = "待实机复核"; tone = "warn"
        case "unverified_fallback": label = "通用兜底档案"; tone = "muted"
        default: label = "已建档"; tone = "blue"
        }
        let os = (profile.os?.isEmpty == false) ? profile.os! : "—"
        let ros = (profile.rosDistro?.isEmpty == false) ? profile.rosDistro! : "—"
        let py = (profile.preferredPython?.isEmpty == false) ? profile.preferredPython! : "—"
        return Button {
            app.kbInspectSource(layer: "K1", query: title, exactId: profile.profileId ?? "")
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(palette.text)
                    Pill(text: label, tone: tone)
                    Spacer()
                    Text("点击查看详情").font(.system(size: 9.5)).foregroundStyle(palette.faint)
                }
                Text("系统：\(os) · ROS：\(ros) · 默认 Python：\(py)")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt.opacity(0.55), in: Radii.shape(Radii.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // K2
    @ViewBuilder
    private var k2List: some View {
        let experiments = app.kbCatalog?.K2?.experiments ?? []
        if experiments.isEmpty {
            if app.kbCatalogLoading {
                loadingLine("正在加载课程实验清单…")
            } else {
                EmptyStateView(symbol: "list.bullet.rectangle", title: "暂无课程实验档案", detail: "连接本地服务后将自动加载课程实验清单。")
            }
        } else {
            VStack(alignment: .leading, spacing: 5) {
                ForEach(experiments) { experiment in
                    k2Row(experiment)
                }
            }
        }
    }

    private func k2Row(_ experiment: K2Experiment) -> some View {
        let title = experiment.name ?? experiment.id
        let weeks = (experiment.courseWeeks ?? []).joined(separator: " / ")
        let sim = experiment.mode == "simulation"
        return Button {
            app.kbInspectSource(layer: "K2", query: title, exactId: experiment.id)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(palette.text)
                    if !weeks.isEmpty { Pill(text: weeks, tone: "muted") }
                    Pill(text: sim ? "仿真实验" : "实机实验", tone: sim ? "violet" : "blue")
                    Spacer()
                    Text("点击查看详情").font(.system(size: 9.5)).foregroundStyle(palette.faint)
                }
                if let summary = experiment.summary, !summary.isEmpty {
                    Text(summary).font(.system(size: 10)).foregroundStyle(palette.muted).lineLimit(2)
                }
                if let packages = experiment.relatedPackages, !packages.isEmpty {
                    Text("关联包：\(packages.joined(separator: "、"))")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                        .lineLimit(1)
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt.opacity(0.55), in: Radii.shape(Radii.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // K3
    private var k3Filtered: [K3Document] {
        let docs = app.kbCatalog?.K3?.documents ?? []
        guard k3Kind != "all" else { return docs }
        return docs.filter { $0.sourceKind == k3Kind }
    }

    @ViewBuilder
    private var k3List: some View {
        let all = k3Filtered
        let shown = expandK3Docs ? all : Array(all.prefix(8))
        VStack(alignment: .leading, spacing: 7) {
            SegmentChips(
                options: [
                    ("all", "全部"),
                    ("official_manual", "官方手册"),
                    ("official_index", "官方速查索引"),
                    ("source_digest", "源码摘要"),
                    ("project_design", "项目设计")
                ],
                selection: $k3Kind
            )
            if all.isEmpty {
                if app.kbCatalogLoading {
                    loadingLine("正在加载文档目录…")
                } else {
                    EmptyStateView(symbol: "doc.text", title: "该分类下暂无文档", detail: "可切换上方分类或点击刷新重新加载目录。")
                }
            } else {
                Text("共 \(all.count) 份文档 · 点击条目查看摘要")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                ForEach(shown) { doc in
                    k3Row(doc)
                }
                if all.count > 8 {
                    Button(expandK3Docs ? "收起文档列表" : "展开全部 \(all.count) 份文档") {
                        expandK3Docs.toggle()
                    }
                    .btn(.ghost, small: true)
                }
            }
        }
    }

    private func k3Row(_ doc: K3Document) -> some View {
        let title = doc.title ?? doc.doc
        return Button {
            app.kbInspectSource(layer: "K3", query: title, exactId: doc.doc)
        } label: {
            HStack(spacing: 6) {
                Pill(text: k3KindLabel(doc.sourceKind), tone: k3KindTone(doc.sourceKind))
                Text(title)
                    .font(.system(size: 11.5))
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                Spacer()
                if let pages = doc.pages, pages > 0 {
                    Text("\(pages) 页").font(.system(size: 9.5)).foregroundStyle(palette.faint)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt.opacity(0.55), in: Radii.shape(Radii.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func k3KindLabel(_ kind: String?) -> String {
        switch kind ?? "" {
        case "official_manual": return "官方手册"
        case "official_index": return "官方速查索引"
        case "source_digest": return "源码摘要"
        case "project_design": return "项目设计"
        default: return "文档资料"
        }
    }

    private func k3KindTone(_ kind: String?) -> String {
        switch kind ?? "" {
        case "official_manual": return "blue"
        case "official_index": return "ok"
        case "source_digest": return "violet"
        default: return "muted"
        }
    }

    // K4
    private var k4Filtered: [KBCase] {
        let query = k4Query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (app.kb?.cases ?? []).filter { item in
            if !query.isEmpty {
                var haystack = [item.title, item.component, item.id, item.notes]
                    .compactMap { $0 }
                    .joined(separator: " ")
                haystack += " " + (item.checkIds ?? []).joined(separator: " ")
                haystack += " " + (item.caveats ?? []).joined(separator: " ")
                if !haystack.lowercased().contains(query) { return false }
            }
            switch k4Segment {
            case "auto": return item.autoRepairable == true && item.degraded != true
            case "manual": return item.autoRepairable != true
            case "degraded": return item.degraded == true
            case "learned": return item.source != "seed"
            default: return true
            }
        }
    }

    @ViewBuilder
    private var k4List: some View {
        let filtered = k4Filtered
        let queryActive = !k4Query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let shown = (expandK4 || queryActive) ? filtered : Array(filtered.prefix(5))
        VStack(alignment: .leading, spacing: 7) {
            if !app.kbError.isEmpty {
                CalloutView(tone: "fail", text: "案例库加载失败：\(app.kbError)", symbol: "exclamationmark.triangle")
            }
            HStack(spacing: 8) {
                SearchBox(placeholder: "搜索案例、组件、检查项…", text: $k4Query)
                    .frame(maxWidth: 280)
                SegmentChips(
                    options: [
                        ("all", "全部"),
                        ("auto", "可自动"),
                        ("manual", "人工"),
                        ("degraded", "暂停自动"),
                        ("learned", "习得")
                    ],
                    selection: $k4Segment
                )
                Spacer(minLength: 0)
            }
            if filtered.isEmpty {
                if app.kbLoading && (app.kb?.cases.isEmpty ?? true) {
                    loadingLine("正在加载故障案例…")
                } else {
                    EmptyStateView(symbol: "magnifyingglass", title: "没有匹配的案例", detail: "换一个关键词，或切换筛选条件。")
                }
            } else {
                Text("匹配 \(shown.count) / \(filtered.count) 条")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                ForEach(shown) { item in
                    k4Row(item)
                }
                if filtered.count > 5 && !queryActive {
                    Button(expandK4 ? "收起案例列表" : "展开全部 \(filtered.count) 条案例") {
                        expandK4.toggle()
                    }
                    .btn(.ghost, small: true)
                }
            }
        }
    }

    private func k4Row(_ item: KBCase) -> some View {
        let attempts = item.stats?.attempts ?? 0
        let successes = item.stats?.successes ?? 0
        var parts: [String] = [item.source == "seed" ? "预置案例" : "现场习得"]
        if attempts > 0 {
            let rate = Int(Double(successes) / Double(attempts) * 100)
            parts.append("历史成功 \(successes)/\(attempts) (\(rate)%)")
        } else {
            parts.append("尚无运行记录")
        }
        if let recurrences = item.recurrences, recurrences > 0 {
            parts.append("复发 \(recurrences) 次")
        }
        return Button {
            app.openCase(item)
        } label: {
            HStack(alignment: .top, spacing: 6) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Pill(text: item.component ?? "通用", tone: "muted")
                        Text(item.title ?? "")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(palette.text)
                            .lineLimit(1)
                    }
                    Text(parts.joined(separator: " · "))
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
                Spacer(minLength: 0)
                if item.degraded == true {
                    Pill(text: "暂停自动采用", tone: "fail")
                } else if item.autoRepairable == true {
                    Pill(text: "可自动", tone: "accent")
                } else {
                    Pill(text: "人工处理", tone: "blue")
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt.opacity(0.55), in: Radii.shape(Radii.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: 知识调用热力图

    @ViewBuilder
    private var heatmapPanel: some View {
        if app.kb != nil || app.kbHeatmap != nil || app.kbHeatmapLoading || !app.kbHeatmapError.isEmpty {
            PanelBox {
                VStack(alignment: .leading, spacing: 9) {
                    HStack(alignment: .bottom, spacing: 8) {
                        VStack(alignment: .leading, spacing: 1) {
                            SectionTitle(symbol: "square.grid.3x3.fill", "知识调用热力图")
                            Text("K1–K4 知识层 × 故障域 · 真实检索与文档引用统计")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                        Spacer()
                        dayPicker
                        Button(app.kbHeatmapLoading ? "加载中…" : "刷新热力图") {
                            Task { await app.loadKBHeatmap(days: app.kbHeatmapDays) }
                        }
                        .btn(.secondary, small: true)
                        .disabled(app.kbHeatmapLoading)
                    }
                    if !app.kbHeatmapError.isEmpty {
                        CalloutView(tone: "fail", text: "热力图加载失败：\(app.kbHeatmapError)", symbol: "exclamationmark.triangle")
                    }
                    if let hm = app.kbHeatmap {
                        heatmapStats(hm)
                        heatMatrix(hm)
                        heatTopItems(hm)
                        heatRecent(hm)
                    } else if app.kbHeatmapLoading {
                        loadingLine("正在加载热力图…")
                    } else {
                        EmptyStateView(symbol: "square.grid.3x3", title: "暂无热力图数据", detail: "执行自检、代码诊断、知识检索或模型问答后会自动累积调用记录。")
                    }
                }
            }
        }
    }

    private var dayPicker: some View {
        Picker("", selection: Binding(
            get: { app.kbHeatmapDays },
            set: { value in Task { await app.loadKBHeatmap(days: value) } }
        )) {
            Text("全部时间").tag("")
            Text("最近 7 天").tag("7")
            Text("最近 30 天").tag("30")
            Text("最近 90 天").tag("90")
        }
        .labelsHidden()
        .pickerStyle(.menu)
        .frame(width: 110)
    }

    private func heatmapStats(_ hm: KBHeatmap) -> some View {
        let totals = hm.totals
        let rowsCount = hm.axes?.rows?.count ?? 0
        let rate = totals?.hitRate.map { "\(Fmt.number($0, digits: 1))%" } ?? "—"
        return HStack(spacing: 8) {
            StatTile(label: "检索请求", value: "\(totals?.totalCalls ?? 0)", sub: "命中 \(totals?.totalHits ?? 0) 次 · 命中率 \(rate)")
            StatTile(label: "真实文档引用", value: "\(totals?.totalCitations ?? 0)", sub: "累计引用次数")
            StatTile(label: "覆盖条目", value: "\(totals?.uniqueTargets ?? 0)", sub: "活跃层 \(totals?.activeLayers ?? 0) / \(rowsCount)")
            StatTile(label: "单格峰值", value: "\(totals?.maxCellCalls ?? 0)", sub: "颜色越深检索越密集")
        }
    }

    @ViewBuilder
    private func heatMatrix(_ hm: KBHeatmap) -> some View {
        let rows = hm.axes?.rows ?? []
        let cols = hm.axes?.cols ?? []
        if rows.isEmpty || cols.isEmpty {
            EmptyStateView(symbol: "square.grid.3x3", title: "暂无热力图数据", detail: "执行自检、代码诊断、知识检索或模型问答后会自动累积调用记录。")
        } else {
            VStack(spacing: 2) {
                HStack(spacing: 2) {
                    Text("知识层 \\ 故障域")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(palette.faint)
                        .frame(width: 112, alignment: .leading)
                    ForEach(cols) { col in
                        Text(col.label ?? col.id)
                            .font(.system(size: 8.5, weight: .semibold))
                            .foregroundStyle(palette.faint)
                            .lineLimit(2)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                    }
                    Text("合计")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundStyle(palette.faint)
                        .frame(width: 44)
                }
                ForEach(rows) { row in
                    HStack(spacing: 2) {
                        Text(row.shortLabel ?? row.label ?? row.id)
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(palette.muted)
                            .lineLimit(2)
                            .frame(width: 112, alignment: .leading)
                        ForEach(cols) { col in
                            heatCell(hm.cell(row: row.id, col: col.id), row: row, col: col)
                        }
                        let total = cols.reduce(0) { $0 + (hm.cell(row: row.id, col: $1.id)?.calls ?? 0) }
                        Text("\(total)")
                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                            .foregroundStyle(palette.text)
                            .frame(width: 44)
                    }
                }
            }
        }
    }

    private func heatCell(_ cell: KBHeatmapCell?, row: KBAxisRow, col: KBAxisCol) -> some View {
        let calls = cell?.calls ?? 0
        let intensity = cell?.intensity ?? 0
        let alpha: Double = calls > 0 ? max(0.14, min(1.0, intensity) * 0.8) : 0
        let ink = heatInk(alpha: alpha)
        return Button {
            tapHeatCell(cell, row: row, col: col)
        } label: {
            ZStack {
                RoundedRectangle(cornerRadius: 5).fill(palette.panelAlt)
                RoundedRectangle(cornerRadius: 5).fill(palette.accent.opacity(alpha))
                Text(calls > 0 ? "\(calls)" : "")
                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(ink)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 30)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(calls > 0 ? "检索 \(calls) 次 · 命中 \(cell?.hits ?? 0) 次 · 引用 \(cell?.citations ?? 0) 条" : "")
    }

    private func tapHeatCell(_ cell: KBHeatmapCell?, row: KBAxisRow, col: KBAxisCol) {
        guard let cell else { return }
        if let top = cell.topCitations?.first {
            app.kbInspectSource(
                layer: row.id,
                query: top.targetTitle ?? top.targetId ?? cell.colLabel ?? col.label ?? col.id,
                exactId: top.targetId ?? ""
            )
        }
        let rate = cell.hitRate.map { "\(Fmt.number($0, digits: 1))%" } ?? "—"
        app.toast(
            "知识引用",
            "检索 \(cell.calls ?? 0) 次 · 命中 \(cell.hits ?? 0) 次 · 引用 \(cell.citations ?? 0) 条 · 命中率 \(rate)",
            tone: "info"
        )
    }

    /// WCAG 对比度选色：按 alpha 合成后的实际背景，在纯黑/纯白中选对比度更高者。
    private func heatInk(alpha: Double) -> Color {
        let base = NSColor(palette.panelAlt).usingColorSpace(.sRGB) ?? .windowBackgroundColor
        let over = NSColor(palette.accent).usingColorSpace(.sRGB) ?? .controlAccentColor
        let a = CGFloat(max(0, min(1, alpha)))
        let r = over.redComponent * a + base.redComponent * (1 - a)
        let g = over.greenComponent * a + base.greenComponent * (1 - a)
        let b = over.blueComponent * a + base.blueComponent * (1 - a)
        func lin(_ c: CGFloat) -> CGFloat { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        let luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
        let contrastBlack = (luminance + 0.05) / 0.05
        let contrastWhite = 1.05 / (luminance + 0.05)
        return contrastBlack >= contrastWhite ? Color.black : Color.white
    }

    @ViewBuilder
    private func heatTopItems(_ hm: KBHeatmap) -> some View {
        let items = Array((hm.topItems ?? []).prefix(8))
        VStack(alignment: .leading, spacing: 4) {
            Text("高频引用条目（点击查看摘要）")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(palette.text)
            if items.isEmpty {
                Text("暂无引用记录")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.faint)
            } else {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    let title = item.displayTitle ?? item.title ?? item.targetTitle ?? item.id ?? ""
                    Button {
                        app.kbInspectSource(
                            layer: item.layer ?? "",
                            query: title,
                            exactId: item.targetId ?? item.id ?? ""
                        )
                    } label: {
                        HStack(spacing: 5) {
                            layerPill(item.layer ?? "")
                            Text("\(title) · 引用 \(item.calls ?? 0) 次")
                                .font(.system(size: 10.5))
                                .foregroundStyle(palette.text)
                                .lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private func heatRecent(_ hm: KBHeatmap) -> some View {
        let recent = Array((hm.recentCitations ?? []).prefix(20))
        VStack(alignment: .leading, spacing: 4) {
            Text("最近引用记录（最近 \(recent.count) 条）")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(palette.text)
            if recent.isEmpty {
                Text("执行自检、代码诊断或知识检索后这里会出现引用记录。")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.faint)
            } else {
                ForEach(Array(recent.enumerated()), id: \.offset) { _, item in
                    HStack(spacing: 6) {
                        Text(Fmt.dateTime(iso: item.ts))
                            .font(.system(size: 9, design: .monospaced))
                            .foregroundStyle(palette.faint)
                        if let domain = item.domainLabel, !domain.isEmpty {
                            Text(domain).font(.system(size: 9.5)).foregroundStyle(palette.muted)
                        }
                        Text("「\(Fmt.truncate(item.query ?? item.targetTitle ?? "", 50))」")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                }
            }
        }
    }

    // MARK: 修复历史记录

    private func eventsPanel(_ kb: KBPayload) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("修复历史记录").font(.system(size: 12, weight: .bold))
                        Text("记录每次修复尝试与经验更新结果")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                    Pill(text: "最近 \(min(12, kb.events.count)) 条", tone: "muted")
                }
                let events = Array(kb.events.prefix(12))
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(events) { event in
                        eventRow(event)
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
                    if let status = event.status {
                        Pill(text: eventStatusLabel(status), tone: status == "success" ? "ok" : status == "failed" ? "fail" : "warn")
                    }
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
        case "recurrence": return "短时间内再次出现"
        case "learn": return "经验更新"
        default: return kind ?? "事件"
        }
    }

    private func eventStatusLabel(_ status: String) -> String {
        switch status {
        case "success": return "成功"
        case "failed": return "失败"
        default: return "已阻断"
        }
    }

    // MARK: 条目摘要弹窗

    private func sourceItemCard(_ item: KBSourceItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Pill(text: item.layer ?? "", tone: item.isPrimary == true ? "accent" : "muted")
                Text((item.title ?? "知识条目") + (item.page.map { " · p.\($0)" } ?? ""))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(palette.text)
                Spacer(minLength: 0)
            }
            if let snippet = item.snippet, !snippet.isEmpty {
                Text(snippet)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    // MARK: 小组件

    private func loadingLine(_ text: String) -> some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text(text)
                .font(.system(size: 10.5))
                .foregroundStyle(palette.muted)
        }
    }

    private func layerPill(_ layer: String) -> some View {
        let tone: String
        switch layer {
        case "K1": tone = "blue"
        case "K2": tone = "ok"
        case "K3": tone = "violet"
        case "K4": tone = "orange"
        default: tone = "muted"
        }
        return Pill(text: layer, tone: tone)
    }
}

/// 条目摘要弹窗（点击 K1/K2/K3 条目或热力图引用时弹出）。
struct KBSourceDetailOverlay: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let detail: KBSourceDetail

    var body: some View {
        ZStack {
            Color.black.opacity(0.38)
                .ignoresSafeArea()
                .onTapGesture { app.kbClearSourceDetail() }
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 7) {
                    layerPill(detail.layer)
                    Text("条目摘要：\(detail.query)")
                        .font(.system(size: 13.5, weight: .bold))
                        .lineLimit(1)
                    Spacer()
                    Button("关闭") { app.kbClearSourceDetail() }
                        .btn(.secondary, small: true)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        if app.kbSourceLoading {
                            HStack(spacing: 6) {
                                ProgressView().controlSize(.small)
                                Text("正在读取对应知识条目…")
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        if !detail.error.isEmpty {
                            CalloutView(tone: "fail", text: "详情读取失败：\(detail.error)", symbol: "exclamationmark.triangle")
                        }
                        ForEach(Array(detail.items.enumerated()), id: \.offset) { _, item in
                            sourceItemCard(item)
                        }
                        if !detail.relatedItems.isEmpty {
                            Text("相关资料")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(palette.muted)
                                .padding(.top, 4)
                            ForEach(Array(detail.relatedItems.enumerated()), id: \.offset) { _, item in
                                sourceItemCard(item)
                            }
                        }
                        if detail.items.isEmpty && !app.kbSourceLoading {
                            EmptyStateView(
                                symbol: "doc.text.magnifyingglass",
                                title: "未找到匹配摘要",
                                detail: "请尝试在跨层知识检索中输入更具体的关键词。"
                            )
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 420)
            }
            .padding(16)
            .frame(width: 620)
            .background(palette.panel, in: Radii.shape(Radii.panel))
            .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
            .shadow(color: palette.text.opacity(0.18), radius: 18, x: 0, y: 8)
            .padding(24)
        }
    }

    private func sourceItemCard(_ item: KBSourceItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Pill(text: item.layer ?? "", tone: item.isPrimary == true ? "accent" : "muted")
                Text((item.title ?? "知识条目") + (item.page.map { " · p.\($0)" } ?? ""))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(palette.text)
                Spacer(minLength: 0)
            }
            if let snippet = item.snippet, !snippet.isEmpty {
                Text(snippet)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    private func layerPill(_ layer: String) -> some View {
        let tone: String
        switch layer {
        case "K1": tone = "blue"
        case "K2": tone = "ok"
        case "K3": tone = "violet"
        case "K4": tone = "orange"
        default: tone = "muted"
        }
        return Pill(text: layer, tone: tone)
    }
}
