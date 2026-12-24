import SwiftUI

struct SafetyPage: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private let rules: [(String, String)] = [
        ("IP 只在内存", "机器人地址只保存在本次客户端进程会话中；不写知识库、日志、报告或本地偏好。"),
        ("先计划，再执行", "真实修复必须先在 20 分钟内完成一次只读计划；服务端会复核计划来源、机器人地址与安全审查。"),
        ("执行要二次确认", "确认弹窗列出动作、前置条件、知识库案例与安全结论；演示模式和被阻止计划不能执行。"),
        ("控制读逐次批准", "关节 ID 识别每一阶段都会单独弹窗，说明 StateJump setStatus → reset 的影响与停止方式。"),
        ("运动必须有停止方案", "含运动动作时，确认框强制填写立即停止方式；关闭窗口/断开 SSH 不算停止。"),
        ("知识库 IP 脱敏", "读取知识库时界面会掩码 IPv4，写入由后端自动做 [REDACTED_IP]。")
    ]

    private let confirmRows: [(String, String)] = [
        ("只读查询", "无需确认"),
        ("白名单修复", "计划 + 二次确认"),
        ("控制读", "逐次批准"),
        ("运动", "逐次批准 + 停止方式"),
        ("写 offset / 重启", "agent 不执行")
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                PageHeaderView(
                    kicker: "SAFETY",
                    title: "安全规则",
                    desc: "ATTENTION 是最高优先级约束。每次运行前，后端都会重新读取并计算 SHA-256；文件缺失或为空时拒绝执行。",
                    trailing: AnyView(
                        Button("重新读取") {
                            Task { await app.loadAttention() }
                        }
                        .btn(.secondary, small: true)
                    )
                )
                hero
                HStack(alignment: .top, spacing: 12) {
                    PanelBox {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 6) {
                                Image(systemName: "checkmark.shield").foregroundStyle(palette.muted)
                                Text("ATTENTION/ATTENTION.md")
                                    .font(.system(size: 11, design: .monospaced))
                                Spacer()
                            }
                            if app.attention?.ok == true, let markdown = app.attention?.markdown {
                                MarkdownView(markdown)
                            } else {
                                CalloutView(
                                    tone: "fail",
                                    text: "ATTENTION 不可读取。\(app.attention?.error ?? "文件缺失或为空。") 所有机器人执行都会被代码阻止。恢复文件后再继续。",
                                    symbol: "exclamationmark.triangle"
                                )
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        rulesPanel
                        confirmPanel
                        checklistPanel
                    }
                    .frame(width: 360)
                }
            }
            .padding(18)
            .frame(maxWidth: 1180, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    private var hero: some View {
        HStack(spacing: 12) {
            ZStack {
                Radii.shape(10)
                    .fill((app.attention?.ok == true ? palette.accent : palette.red).opacity(0.14))
                    .frame(width: 52, height: 52)
                Image(systemName: "checkmark.shield")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(app.attention?.ok == true ? palette.accent : palette.red)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(app.attention?.ok == true ? "ATTENTION 已加载" : "ATTENTION 不可读取")
                    .font(.system(size: 17, weight: .black))
                Text("规则优先级高于任何技能、知识库、历史经验或用户习惯。只有用户在当前对话中明确修改文件，才能改变规则。")
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
                HStack(spacing: 8) {
                    Text(app.attention?.path ?? "ATTENTION/ATTENTION.md")
                        .font(.system(size: 9, design: .monospaced))
                    Text(String((app.attention?.sha256 ?? "NO SHA").prefix(32)) + (app.attention?.sha256 == nil ? "" : "…"))
                        .font(.system(size: 9, design: .monospaced))
                    if let loadedAt = app.attention?.loadedAt {
                        Text("读取于 \(Fmt.dateTime(iso: loadedAt))")
                            .font(.system(size: 9))
                    }
                }
                .foregroundStyle(palette.faint)
            }
            Spacer()
            Pill(text: app.attention?.ok == true ? "ENFORCED" : "BLOCKED", tone: app.attention?.ok == true ? "accent" : "fail")
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
    }

    private var rulesPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 6) {
                    Image(systemName: "lock").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("界面如何执行这些规则").font(.system(size: 12, weight: .bold))
                        Text("不是提示词，是代码门禁")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
                ForEach(Array(rules.enumerated()), id: \.offset) { index, rule in
                    HStack(alignment: .top, spacing: 6) {
                        Text("\(index + 1)")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundStyle(palette.accent)
                            .frame(width: 12)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(rule.0).font(.system(size: 10.5, weight: .semibold))
                            Text(rule.1)
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.muted)
                        }
                    }
                }
            }
        }
    }

    private var confirmPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("确认机制").font(.system(size: 12, weight: .bold))
                        Text("按操作风险分级")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
                VStack(spacing: 0) {
                    HStack {
                        Text("操作").frame(maxWidth: .infinity, alignment: .leading)
                        Text("需要").frame(width: 130, alignment: .leading)
                    }
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(palette.faint)
                    .padding(.vertical, 4)
                    .padding(.horizontal, 6)
                    .background(palette.panelAlt)
                    ForEach(Array(confirmRows.enumerated()), id: \.offset) { _, row in
                        HStack {
                            Text(row.0).frame(maxWidth: .infinity, alignment: .leading)
                            Text(row.1)
                                .frame(width: 130, alignment: .leading)
                                .fontWeight(row.0.contains("offset") ? .bold : .regular)
                        }
                        .font(.system(size: 10))
                        .padding(.vertical, 4)
                        .padding(.horizontal, 6)
                    }
                }
                .clipShape(Radii.shape(Radii.small))
                .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
            }
        }
    }

    private var checklistPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("运行前检查清单").font(.system(size: 12, weight: .bold))
                        Text("界面会按此顺序阻断")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
                ForEach(Array([
                    "规则文件可读，SHA-256 已记录。",
                    "IP 来自本次输入，不是历史记录。",
                    "动作已分类：只读 / 非运动修复 / 运动 / 禁止。",
                    "确认真实执行前的计划仍在 20 分钟有效期内。",
                    "知识库读写均做 IP 脱敏。"
                ].enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .top, spacing: 5) {
                        Image(systemName: "checkmark").font(.system(size: 8)).foregroundStyle(palette.ok).padding(.top, 2)
                        Text(item).font(.system(size: 10))
                    }
                }
            }
        }
    }
}
