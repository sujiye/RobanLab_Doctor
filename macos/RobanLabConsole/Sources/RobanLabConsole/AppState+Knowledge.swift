import Foundation

// MARK: - 四层知识库、热力图、跨层检索与条目摘要（与 Windows/Web 同步）

@MainActor
extension AppState {
    /// 加载知识库页面所需的三份数据（案例库、热力图、四层目录）；已加载的数据不重复请求。
    func loadKB(force: Bool = false) async {
        await loadKBBase(force: force)
        if kbHeatmap == nil || force {
            await loadKBHeatmap(days: kbHeatmapDays)
        }
        if kbCatalog == nil || force {
            await loadKBCatalog(force: force)
        }
    }

    private func loadKBBase(force: Bool) async {
        if kb != nil && !force { return }
        kbLoading = true
        kbError = ""
        defer { kbLoading = false }
        do {
            let payload: KBPayload = try await api.get("/api/kb")
            kb = payload
            kbError = ""
        } catch {
            kbError = error.localizedDescription
            toast("知识库加载失败", error.localizedDescription, tone: "fail")
        }
    }

    private func loadKBCatalog(force: Bool) async {
        if kbCatalog != nil && !force { return }
        kbCatalogLoading = true
        kbCatalogError = ""
        defer { kbCatalogLoading = false }
        do {
            let payload: KnowledgeCatalog = try await api.get("/api/knowledge/catalog")
            kbCatalog = payload
            kbCatalogError = ""
        } catch {
            kbCatalogError = error.localizedDescription
        }
    }

    /// 加载/刷新知识调用热力图；days 为空表示全部时间，可传 "7" / "30" / "90"。
    func loadKBHeatmap(days: String) async {
        kbHeatmapDays = days
        kbHeatmapGeneration &+= 1
        let gen = kbHeatmapGeneration
        kbHeatmapLoading = true
        kbHeatmapError = ""
        var query = [URLQueryItem(name: "limit", value: "80")]
        if !days.isEmpty { query.append(URLQueryItem(name: "days", value: days)) }
        do {
            var payload: KBHeatmap = try await api.get("/api/knowledge/heatmap", query: query)
            guard gen == kbHeatmapGeneration else { return }
            payload.topItems = Array((payload.topItems ?? []).prefix(20))
            payload.recentCitations = Array((payload.recentCitations ?? []).prefix(40))
            kbHeatmap = payload
            kbHeatmapError = ""
            kbHeatmapLoading = false
        } catch {
            guard gen == kbHeatmapGeneration else { return }
            kbHeatmapError = error.localizedDescription
            kbHeatmapLoading = false
            toast("热力图加载失败", error.localizedDescription, tone: "fail")
        }
    }

    /// 跨层知识检索（K1–K4，每层最多 4 条，共展示前 8 条）。
    func kbSearch() async {
        let q = kbSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else {
            kbSearchResult = nil
            kbSearchLoading = false
            return
        }
        kbSearchLoading = true
        defer { kbSearchLoading = false }
        do {
            let result: KBSearchResult = try await api.get(
                "/api/knowledge/search",
                query: [
                    URLQueryItem(name: "q", value: String(q.prefix(120))),
                    URLQueryItem(name: "limit", value: "8")
                ]
            )
            guard kbSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == q else { return }
            kbSearchResult = result
        } catch {
            toast("知识检索失败", error.localizedDescription, tone: "fail")
        }
        await loadKBHeatmap(days: kbHeatmapDays)
    }

    /// 点击任意 K1/K2/K3 条目或热力图引用：先由本地目录构造主条目摘要，再按需检索相关资料。
    func kbInspectSource(layer: String, query: String, exactId: String = "") {
        let displayQ = query.isEmpty ? exactId : query
        let primary = kbCatalogPrimary(layer: layer, query: displayQ, exactId: exactId)
        kbSourceGeneration &+= 1
        let gen = kbSourceGeneration
        kbSourceDetail = KBSourceDetail(
            layer: layer,
            query: displayQ,
            exactId: exactId,
            items: primary.map { [$0] } ?? [],
            relatedItems: [],
            error: ""
        )
        kbSourceLoading = true

        var params: [URLQueryItem] = [
            URLQueryItem(name: "q", value: String((query.isEmpty ? exactId : query).prefix(120))),
            URLQueryItem(name: "limit", value: "8"),
            URLQueryItem(name: "recordTelemetry", value: "0")
        ]
        if ["K1", "K2", "K3", "K4"].contains(layer) {
            params.append(URLQueryItem(name: "layers", value: layer))
        }
        if layer == "K3", !exactId.isEmpty {
            params.append(URLQueryItem(name: "doc", value: exactId))
        }
        Task { [weak self] in
            guard let self else { return }
            do {
                let result: KBSearchResult = try await self.api.get("/api/knowledge/search", query: params)
                guard gen == self.kbSourceGeneration else { return }
                var hits = result.layers?[layer] ?? []
                if layer == "K3", !exactId.isEmpty {
                    let filtered = hits.filter {
                        let doc = $0.doc ?? $0.id ?? ""
                        return doc.caseInsensitiveCompare(exactId) == .orderedSame
                    }
                    if !filtered.isEmpty { hits = filtered }
                }
                let mapped: [KBSourceItem] = hits.map { hit in
                    let hitId = hit.id ?? hit.doc ?? ""
                    let snippet = String((hit.snippet ?? "").prefix(400))
                    return KBSourceItem(
                        layer: hit.layer ?? layer,
                        id: hitId,
                        title: hit.title ?? (hit.doc ?? hit.id) ?? "知识条目",
                        snippet: snippet,
                        page: hit.page,
                        sourceKind: hit.sourceKind,
                        isPrimary: false
                    )
                }
                guard var detail = self.kbSourceDetail else { return }
                if let primary {
                    detail.items = [primary]
                    detail.relatedItems = Array(mapped.filter { item in
                        let pid = primary.id ?? ""
                        return !pid.isEmpty && (item.id ?? "") != pid
                    }.prefix(4))
                } else {
                    detail.items = mapped
                    detail.relatedItems = []
                }
                detail.error = ""
                self.kbSourceDetail = detail
                self.kbSourceLoading = false
            } catch {
                guard gen == self.kbSourceGeneration else { return }
                if var detail = self.kbSourceDetail {
                    detail.error = error.localizedDescription
                    self.kbSourceDetail = detail
                }
                self.kbSourceLoading = false
                self.toast("详情读取失败", error.localizedDescription, tone: "fail")
            }
        }
    }

    func kbClearSourceDetail() {
        kbSourceGeneration &+= 1
        kbSourceDetail = nil
        kbSourceLoading = false
    }

    nonisolated static func kbReviewStatusLabel(_ status: String?) -> String {
        switch status ?? "" {
        case "verified_with_lab_unit": return "实机已核对"
        case "needs_hardware_spot_check", "pending_lab_verification": return "待实机复核"
        case "unverified_fallback": return "通用兜底档案"
        default: return "已建档"
        }
    }

    private func kbCatalogPrimary(layer: String, query: String, exactId: String) -> KBSourceItem? {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let exact = exactId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if layer == "K1", let profiles = kbCatalog?.K1?.robotProfiles {
            let found = profiles.first { p in
                let pid = (p.profileId ?? "").lowercased()
                let model = (p.robotModel ?? "").lowercased()
                return (!exact.isEmpty && (pid == exact || model == exact))
                    || (!needle.isEmpty && (pid == needle || model == needle))
            }
            guard let p = found else { return nil }
            var lines: [String] = []
            lines.append("系统环境：\(p.os?.isEmpty == false ? p.os! : "—")")
            lines.append("ROS 发行版：\(p.rosDistro?.isEmpty == false ? p.rosDistro! : "—")")
            lines.append("默认 Python：\(p.preferredPython?.isEmpty == false ? p.preferredPython! : "—")")
            lines.append("核对状态：\(AppState.kbReviewStatusLabel(p.reviewStatus))")
            return KBSourceItem(
                layer: "K1",
                id: p.profileId,
                title: p.robotModel ?? p.profileId ?? "机型档案",
                snippet: lines.joined(separator: "\n"),
                page: nil,
                sourceKind: "robot_profile",
                isPrimary: true
            )
        }
        if layer == "K2", let experiments = kbCatalog?.K2?.experiments {
            let found = experiments.first { e in
                let eid = e.id.lowercased()
                let name = (e.name ?? "").lowercased()
                return (!exact.isEmpty && eid == exact)
                    || (!needle.isEmpty && (eid == needle || name == needle))
            }
            guard let e = found else { return nil }
            var lines: [String] = []
            if let summary = e.summary, !summary.isEmpty { lines.append(summary) }
            let weeks = (e.courseWeeks ?? []).joined(separator: " / ")
            let modeLabel = e.mode == "simulation" ? "仿真实验" : (e.mode == "hardware" ? "实机实验" : (e.mode ?? "—"))
            lines.append("课程周次：\(weeks.isEmpty ? "—" : weeks) · 实验方式：\(modeLabel)")
            if let pkgs = e.relatedPackages, !pkgs.isEmpty {
                lines.append("关联功能包：\(pkgs.joined(separator: "、"))")
            }
            if let checks = e.requiredChecks, !checks.isEmpty {
                lines.append("前置检查项：\(checks.joined(separator: "、"))")
            }
            return KBSourceItem(
                layer: "K2",
                id: e.id,
                title: e.name ?? e.id,
                snippet: lines.joined(separator: "\n"),
                page: nil,
                sourceKind: "experiment_profile",
                isPrimary: true
            )
        }
        return nil
    }
}
