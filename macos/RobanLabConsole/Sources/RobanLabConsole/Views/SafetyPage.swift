import SwiftUI

struct SafetyPage: View {
    @EnvironmentObject var app: AppState

    var body: some View {
        ScrollView {
            SafetyPageContent()
        }
        .task { if app.attention == nil { await app.loadAttention() } }
    }
}

/// 安全须知主体（无 ScrollView 包裹，便于用 ImageRenderer 做离屏冒烟渲染）。
struct SafetyPageContent: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private let guidelines: [(String, String)] = [
        ("现场异常先断电", "遇冒烟、焦味、舵机过热、跌落或卡死异响时，请立即按下硬件急停或断开电源并联系实验指导老师。"),
        ("先预演、再确认执行", "修复操作与学生代码修改均先生成差异或执行预览，经现场操作员确认后再落盘或作用于机器人。"),
        ("运动测试确认净空与支撑", "执行实机关节运动前，请确认机器人支撑稳固、周边净空且监护人就位；悬空用例需完成吊挂检查。"),
        ("停止机器人请使用物理急停", "关闭客户端仅结束本地界面，物理急停开关与电源开关始终是最高优先级停止手段。"),
        ("底层标定与配置人工复核", "零位偏移 offset.yaml 应用脚本与 BodyHub 重启由现场人员审阅后手动执行并复测机械姿态。")
    ]

    private let confirmRows: [(String, String)] = [
        ("只读体检与状态查询", "直接运行"),
        ("常规服务恢复与代码修改", "预览差异 + 确认执行"),
        ("关节控制读（刷新关节角）", "逐次确认，确保机器人已支撑"),
        ("实机标准运动测试", "逐次确认 + 填写现场停止方式"),
        ("零位配置应用与底层重启", "生成补丁脚本，由现场人员手动执行")
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            PageHeaderView(
                    kicker: "SAFETY GUIDE",
                    title: "操作安全须知",
                    desc: "面向实验室师生的机器人安全操作指引与风险分级确认说明。",
                    trailing: AnyView(
                        Button("刷新状态") {
                            Task { await app.loadAttention() }
                        }
                        .btn(.secondary, small: true)
                    )
                )
                if app.attention?.ok != true {
                    CalloutView(
                        tone: "fail",
                        text: "安全规范文件当前无法读取：\(attentionErrorText)。请恢复规范文件后再执行机器人操作。",
                        symbol: "exclamationmark.triangle"
                    )
                }
            HStack(alignment: .top, spacing: 12) {
                guidelinesPanel
                confirmPanel
                    .frame(width: 400)
            }
        }
        .padding(18)
        .frame(maxWidth: 1120, alignment: .leading)
        .frame(maxWidth: .infinity)
    }

    private var attentionErrorText: String {
        let err = app.attention?.error ?? ""
        return err.isEmpty ? "文件缺失或为空" : err
    }

    private var guidelinesPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(symbol: "checkmark.shield", "实验室操作要点")
                ForEach(Array(guidelines.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .top, spacing: 8) {
                        Text("\(index + 1)")
                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                            .foregroundStyle(palette.accentFg)
                            .frame(width: 16, alignment: .leading)
                            .padding(.top, 1)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.0)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(palette.text)
                            Text(item.1)
                                .font(.system(size: 11))
                                .foregroundStyle(palette.muted)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
        }
    }

    private var confirmPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(symbol: "checkmark.circle", "操作确认分级")
                VStack(spacing: 0) {
                    HStack(spacing: 8) {
                        Text("操作类型")
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text("确认方式")
                            .frame(width: 165, alignment: .leading)
                    }
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(palette.faint)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .background(palette.panelAlt)
                    ForEach(Array(confirmRows.enumerated()), id: \.offset) { _, row in
                        HStack(alignment: .top, spacing: 8) {
                            Text(row.0)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .foregroundStyle(palette.text)
                            Text(row.1)
                                .frame(width: 165, alignment: .leading)
                                .foregroundStyle(palette.muted)
                        }
                        .font(.system(size: 10.5))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .clipShape(Radii.shape(Radii.small))
                .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
            }
        }
    }
}
