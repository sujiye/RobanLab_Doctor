import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var attention: st.attention || null
    readonly property bool attOk: !!(attention && attention.ok === true)
    readonly property var rules: [
        ["IP 只在内存", "机器人地址只保存在本次客户端进程会话中；不写知识库、日志、报告或本地偏好。"],
        ["先计划，再执行", "真实修复必须先在 20 分钟内完成一次只读计划；服务端会复核计划来源、机器人地址与安全审查。"],
        ["执行要二次确认", "确认弹窗列出动作、前置条件、知识库案例与安全结论；演示模式和被阻止计划不能执行。"],
        ["控制读逐次批准", "关节 ID 识别每一阶段都会单独弹窗，说明 StateJump setStatus → reset 的影响与停止方式。"],
        ["运动必须有停止方案", "含运动动作时，确认框强制填写立即停止方式；关闭窗口/断开 SSH 不算停止。"],
        ["知识库 IP 脱敏", "读取知识库时界面会掩码 IPv4，写入由后端自动做 [REDACTED_IP]。"]
    ]
    readonly property var confirmRows: [
        ["只读查询", "无需确认"],
        ["白名单修复", "计划 + 二次确认"],
        ["控制读", "逐次批准"],
        ["运动", "逐次批准 + 停止方式"],
        ["写 offset / 重启", "agent 不执行"]
    ]
    readonly property var checklist: [
        "规则文件可读，SHA-256 已记录。",
        "IP 来自本次输入，不是历史记录。",
        "动作已分类：只读 / 非运动修复 / 运动 / 禁止。",
        "确认真实执行前的计划仍在 20 分钟有效期内。",
        "知识库读写均做 IP 脱敏。"
    ]

    ScrollView {
        id: scroll
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

        ColumnLayout {
            x: Math.max(18, (scroll.availableWidth - width) / 2)
            y: 18
            width: Math.min(1180, scroll.availableWidth - 36)
            spacing: 12

            PageHeader {
                Layout.fillWidth: true
                kicker: "SAFETY"
                title: "安全规则"
                desc: "ATTENTION 是最高优先级约束。每次运行前，后端都会重新读取并计算 SHA-256；文件缺失或为空时拒绝执行。"
                Btn { text: "重新读取"; kind: "secondary"; small: true; onClicked: app.load_attention() }
            }

            // hero
            PanelBox {
                Layout.fillWidth: true
                padding: 12
                spacing: 0
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 12
                    Rectangle {
                        width: 52; height: 52; radius: 10
                        Layout.alignment: Qt.AlignVCenter
                        color: Qt.rgba((root.attOk ? pal.accent : pal.red).r, (root.attOk ? pal.accent : pal.red).g, (root.attOk ? pal.accent : pal.red).b, 0.14)
                        Icon {
                            anchors.centerIn: parent
                            name: "checkmark.shield"
                            color: root.attOk ? pal.accent : pal.red
                            size: 24
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 3
                        Text {
                            text: root.attOk ? "ATTENTION 已加载" : "ATTENTION 不可读取"
                            color: pal.text
                            font.pixelSize: 19
                            font.weight: Font.Black
                            Layout.fillWidth: true
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "规则优先级高于任何技能、知识库、历史经验或用户习惯。只有用户在当前对话中明确修改文件，才能改变规则。"
                            color: pal.muted
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                        RowLayout {
                            spacing: 8
                            Text {
                                text: root.attention && root.attention.path ? root.attention.path : "ATTENTION/ATTENTION.md"
                                color: pal.faint
                                font.pixelSize: 11
                                font.family: "Consolas"
                            }
                            Text {
                                text: {
                                    if (!root.attention || !root.attention.sha256) return "NO SHA";
                                    return String(root.attention.sha256).slice(0, 32) + "…";
                                }
                                color: pal.faint
                                font.pixelSize: 11
                                font.family: "Consolas"
                            }
                            Text {
                                visible: !!(root.attention && root.attention.loadedAt)
                                text: root.attention && root.attention.loadedAt ? ("读取于 " + fmt.dateTimeIso(root.attention.loadedAt)) : ""
                                color: pal.faint
                                font.pixelSize: 11
                            }
                        }
                    }
                    Pill {
                        Layout.alignment: Qt.AlignTop
                        text: root.attOk ? "ENFORCED" : "BLOCKED"
                        tone: root.attOk ? "accent" : "fail"
                    }
                }
            }

            RowLayout {
                Layout.fillWidth: true
                Layout.alignment: Qt.AlignTop
                spacing: 12

                // ATTENTION markdown
                PanelBox {
                    Layout.fillWidth: true
                    Layout.alignment: Qt.AlignTop
                    padding: 14
                    spacing: 8
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        Icon { name: "checkmark.shield"; color: pal.muted; size: 12 }
                        Text { text: "ATTENTION/ATTENTION.md"; color: pal.text; font.pixelSize: 13; font.family: "Consolas" }
                        Item { Layout.fillWidth: true }
                    }
                    MarkdownView {
                        visible: root.attOk && root.attention && (root.attention.markdown || "").length > 0
                        Layout.fillWidth: true
                        source: root.attOk && root.attention ? (root.attention.markdown || "") : ""
                    }
                    Callout {
                        visible: !root.attOk
                        Layout.fillWidth: true
                        tone: "fail"
                        symbol: "exclamationmark.triangle"
                        text: "ATTENTION 不可读取。" + (root.attention && root.attention.error ? root.attention.error : "文件缺失或为空。") + " 所有机器人执行都会被代码阻止。恢复文件后再继续。"
                    }
                }

                ColumnLayout {
                    Layout.preferredWidth: 360
                    Layout.alignment: Qt.AlignTop
                    spacing: 10

                    // rules
                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 7
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "lock"; color: pal.muted; size: 12 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "界面如何执行这些规则"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "不是提示词，是代码门禁"; color: pal.faint; font.pixelSize: 12  }
                            }
                        }
                        Repeater {
                            model: root.rules
                            delegate: RowLayout {
                                id: ruleRow
                                required property var modelData
                                required property int index
                                Layout.fillWidth: true
                                spacing: 6
                                Text {
                                    Layout.alignment: Qt.AlignTop
                                    Layout.preferredWidth: 12
                                    text: String(ruleRow.index + 1)
                                    color: pal.accent
                                    font.pixelSize: 11
                                    font.weight: Font.Bold
                                    font.family: "Consolas"
                                }
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 1
                                    Text { Layout.fillWidth: true; text: ruleRow.modelData[0]; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold  }
                                    Text { Layout.fillWidth: true; text: ruleRow.modelData[1]; color: pal.muted; font.pixelSize: 12; wrapMode: Text.Wrap }
                                }
                            }
                        }
                    }

                    // confirm mechanism
                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 6
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "checkmark.circle"; color: pal.muted; size: 12 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "确认机制"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "按操作风险分级"; color: pal.faint; font.pixelSize: 12  }
                            }
                        }
                        Rectangle {
                            Layout.fillWidth: true
                            implicitHeight: confCol.implicitHeight
                            radius: 6
                            color: pal.panel
                            border.width: 1
                            border.color: pal.line
                            clip: true
                            ColumnLayout {
                                id: confCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                spacing: 0
                                Rectangle {
                                    Layout.fillWidth: true
                                    implicitHeight: 22
                                    color: pal.panelAlt
                                    RowLayout {
                                        anchors.fill: parent
                                        anchors.leftMargin: 6
                                        anchors.rightMargin: 6
                                        spacing: 0
                                        Text { Layout.fillWidth: true; text: "操作"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                                        Text { Layout.preferredWidth: 130; text: "需要"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                                    }
                                }
                                Repeater {
                                    model: root.confirmRows
                                    delegate: RowLayout {
                                        id: confRow
                                        required property var modelData
                                        Layout.fillWidth: true
                                        Layout.leftMargin: 6
                                        Layout.rightMargin: 6
                                        Layout.topMargin: 4
                                        Layout.bottomMargin: 4
                                        spacing: 0
                                        Text { Layout.fillWidth: true; text: confRow.modelData[0]; color: pal.text; font.pixelSize: 12 }
                                        Text {
                                            Layout.preferredWidth: 130
                                            text: confRow.modelData[1]
                                            color: pal.text
                                            font.pixelSize: 12
                                            font.weight: confRow.modelData[0].indexOf("offset") >= 0 ? Font.Bold : Font.Normal
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // checklist
                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 5
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "exclamationmark.triangle"; color: pal.muted; size: 12 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "运行前检查清单"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "界面会按此顺序阻断"; color: pal.faint; font.pixelSize: 12  }
                            }
                        }
                        Repeater {
                            model: root.checklist
                            delegate: RowLayout {
                                required property var modelData
                                Layout.fillWidth: true
                                spacing: 5
                                Icon {
                                    Layout.alignment: Qt.AlignTop
                                    Layout.topMargin: 2
                                    name: "checkmark"
                                    color: pal.ok
                                    size: 8
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: String(modelData)
                                    color: pal.text
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
