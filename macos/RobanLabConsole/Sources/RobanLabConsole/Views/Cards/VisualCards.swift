import SwiftUI

// MARK: - 视觉诊断

struct VisualCardsView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let general = result.general {
            VStack(alignment: .leading, spacing: 10) {
                if let symptom = general.symptom, symptom.redFlags == true {
                    CalloutView(
                        tone: "fail",
                        text: "检测到高风险描述（冒烟/焦味/过热/跌落）。请先停止机器人并人工断电检查，不要继续运行或执行动作。",
                        symbol: "exclamationmark.triangle"
                    )
                }
                if let symptom = general.symptom {
                    symptomCard(symptom)
                }
                if let evidence = general.visualEvidence {
                    evidenceCard(evidence)
                }
                if let diagnosis = general.generalDiagnosis {
                    diagnosisCard(diagnosis)
                }
                if let path = general.reportPath {
                    ReportCardView(path: path)
                }
            }
        }
    }

    private func symptomCard(_ symptom: SymptomInfo) -> some View {
        ResultCard(
            symbol: "message",
            tone: "blue",
            title: "症状理解",
            sub: "自然语言只是证据，不是物理真值",
            tools: AnyView(Pill(text: symptom.severity ?? "low", tone: symptom.severity == "critical" ? "fail" : symptom.severity == "medium" ? "warn" : "muted"))
        ) {
            VStack(alignment: .leading, spacing: 6) {
                Text(symptom.description ?? "（未填写描述）")
                    .font(.system(size: 11.5))
                    .foregroundStyle(palette.text)
                if let tags = symptom.tags, !tags.isEmpty {
                    HStack(spacing: 4) {
                        ForEach(Array(tags.enumerated()), id: \.offset) { _, tag in
                            Pill(text: tag, tone: "violet")
                        }
                    }
                }
                if let questions = symptom.questions, !questions.isEmpty {
                    SectionTitle(symbol: "questionmark.circle", "建议补充")
                    ForEach(Array(questions.enumerated()), id: \.offset) { _, question in
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "questionmark.circle")
                                .font(.system(size: 9))
                                .foregroundStyle(palette.blue)
                                .padding(.top, 1)
                            Text(question)
                                .font(.system(size: 10.5))
                        }
                    }
                }
            }
        }
    }

    private func evidenceCard(_ evidence: VisualEvidenceInfo) -> some View {
        let obs = evidence.visionObservations
        return ResultCard(
            symbol: "camera",
            tone: "blue",
            title: "视觉证据",
            sub: "\(evidence.images?.count ?? 0) 张图片 · \(evidence.hasObservations == true ? "已填写结构化观察" : "尚未填写观察")",
            tools: AnyView(Pill(text: evidence.ready == true ? "READY" : "INCOMPLETE", tone: evidence.ready == true ? "ok" : "warn"))
        ) {
            VStack(alignment: .leading, spacing: 8) {
                if let images = evidence.images, !images.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 6)], spacing: 6) {
                        ForEach(Array(images.prefix(4).enumerated()), id: \.offset) { _, item in
                            if let path = item.path {
                                AsyncImage(url: app.api.imageURL(path: path)) { phase in
                                    if let image = phase.image {
                                        image.resizable().scaledToFill()
                                    } else {
                                        Rectangle().fill(palette.panelAlt)
                                            .overlay(Image(systemName: "photo").foregroundStyle(palette.faint))
                                    }
                                }
                                .frame(height: 84)
                                .clipShape(Radii.shape(Radii.small))
                                .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                            }
                        }
                    }
                }
                if let obs {
                    VStack(spacing: 4) {
                        kvIf("scene", "场景", obs.scene)
                        kvIf("robotPose", "机器人姿态", obs.robotPose)
                        kvIf("affectedPart", "受影响部位", obs.affectedPart)
                        kvIf("cables", "线缆", obs.cables)
                        kvIf("connectors", "接头", obs.connectors)
                        kvIf("leds", "指示灯", obs.leds)
                        kvIf("screenText", "屏幕文字", obs.screenText)
                        kvIf("damage", "损伤", obs.damage)
                    }
                }
                if let facts = obs?.visibleFacts, !facts.isEmpty {
                    SectionTitle(symbol: "eye", "画面中可见")
                    ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "eye").font(.system(size: 9)).foregroundStyle(palette.blue)
                            Text(fact).font(.system(size: 10.5))
                        }
                    }
                }
                if let uncertain = obs?.uncertainties, !uncertain.isEmpty {
                    SectionTitle(symbol: "questionmark.circle", "无法确认")
                    ForEach(Array(uncertain.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "questionmark.circle").font(.system(size: 9)).foregroundStyle(palette.warn)
                            Text(item).font(.system(size: 10.5))
                        }
                    }
                }
                if let missing = evidence.missing, !missing.isEmpty {
                    CalloutView(tone: "warn", text: missing.joined(separator: "；"), symbol: "exclamationmark.triangle")
                }
            }
        }
    }

    @ViewBuilder
    private func kvIf(_ key: String, _ label: String, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            KVRow(key: label, value: value)
        }
    }

    private func diagnosisCard(_ diagnosis: GeneralDiagnosisInfo) -> some View {
        ResultCard(
            symbol: "sparkles",
            tone: "violet",
            title: "候选原因",
            sub: "描述 + 视觉 + 软件证据交叉校验 · \(diagnosis.hypotheses?.count ?? 0) 个候选"
        ) {
            VStack(alignment: .leading, spacing: 8) {
                let hypotheses = diagnosis.hypotheses ?? []
                if hypotheses.isEmpty {
                    Text("没有可用候选原因。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                }
                ForEach(hypotheses) { hypothesis in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(hypothesis.id ?? hypothesis.category ?? "candidate")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(palette.muted)
                            Pill(text: "置信度 \(confidenceLabel(hypothesis.confidence))", tone: "muted")
                        }
                        Text(hypothesis.cause ?? hypothesis.statement ?? "")
                            .font(.system(size: 11))
                            .foregroundStyle(palette.text)
                        if let evidence = hypothesis.evidence, !evidence.isEmpty {
                            HStack(spacing: 4) {
                                ForEach(Array(evidence.prefix(6).enumerated()), id: \.offset) { _, value in
                                    Pill(text: String(value), tone: "muted")
                                }
                            }
                        }
                        if let nextChecks = hypothesis.nextChecks, !nextChecks.isEmpty {
                            ForEach(Array(nextChecks.enumerated()), id: \.offset) { _, check in
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "arrow.right").font(.system(size: 8)).foregroundStyle(palette.blue)
                                    Text(check).font(.system(size: 10))
                                }
                            }
                        }
                        if let manual = hypothesis.manualActions, !manual.isEmpty {
                            ForEach(Array(manual.enumerated()), id: \.offset) { _, action in
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "lock").font(.system(size: 8)).foregroundStyle(palette.orange)
                                    Text(action).font(.system(size: 10))
                                }
                            }
                        }
                    }
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                }
                if let workflow = diagnosis.recommendedWorkflow, !workflow.isEmpty {
                    CalloutView(tone: "info", text: "推荐下一步：\(workflow)", symbol: "arrow.right")
                }
                Text("不能仅凭图片断言电机/编码器损坏；视觉诊断只读，白名单动作仍需用户确认。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private func confidenceLabel(_ value: String?) -> String {
        switch value {
        case "high": return "高"
        case "medium": return "中"
        case "low": return "低"
        default: return value ?? "—"
        }
    }
}
