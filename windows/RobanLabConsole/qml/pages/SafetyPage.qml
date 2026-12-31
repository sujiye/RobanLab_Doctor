import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var attention: st.attention || null
    readonly property bool attOk: !!(attention && attention.ok === true)

    readonly property var guidelines: [
        ["现场异常先断电", "遇冒烟、焦味、舵机过热、跌落或卡死异响时，请立即按下硬件急停或断开电源并联系实验指导老师。"],
        ["先预演、再确认执行", "修复操作与学生代码修改均先生成差异或执行预览，经现场操作员确认后再落盘或作用于机器人。"],
        ["运动测试确认净空与支撑", "执行实机关节运动前，请确认机器人支撑稳固、周边净空且监护人就位；悬空用例需完成吊挂检查。"],
        ["停止机器人请使用物理急停", "关闭客户端仅结束本地界面，物理急停开关与电源开关始终是最高优先级停止手段。"],
        ["底层标定与配置人工复核", "零位偏移 offset.yaml 应用脚本与 BodyHub 重启由现场人员审阅后手动执行并复测机械姿态。"]
    ]
    readonly property var confirmRows: [
        ["只读体检与状态查询", "直接运行"],
        ["常规服务恢复与代码修改", "预览差异 + 确认执行"],
        ["关节控制读（刷新关节角）", "逐次确认，确保机器人已支撑"],
        ["实机标准运动测试", "逐次确认 + 填写现场停止方式"],
        ["零位配置应用与底层重启", "生成补丁脚本，由现场人员手动执行"]
    ]

    ScrollView {
        id: scroll
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        contentHeight: contentCol.implicitHeight + 36
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
        Component.onCompleted: {
            if (contentItem && contentItem.boundsBehavior !== undefined) {
                contentItem.boundsBehavior = Flickable.StopAtBounds
                contentItem.boundsMovement = Flickable.StopAtBounds
            }
        }

        ColumnLayout {
            id: contentCol
            x: Math.max(18, (scroll.availableWidth - width) / 2)
            y: 18
            width: Math.min(1120, scroll.availableWidth - 36)
            spacing: 12

            PageHeader {
                Layout.fillWidth: true
                kicker: "SAFETY GUIDE"
                title: "操作安全须知"
                desc: "面向实验室师生的机器人安全操作指引与风险分级确认说明。"
                Btn { text: "刷新状态"; kind: "secondary"; small: true; onClicked: app.load_attention() }
            }

            Callout {
                visible: !root.attOk
                Layout.fillWidth: true
                tone: "fail"
                symbol: "exclamationmark.triangle"
                text: "安全规范文件当前无法读取：" + (root.attention && root.attention.error ? root.attention.error : "文件缺失或为空") + "。请恢复规范文件后再执行机器人操作。"
            }

            RowLayout {
                Layout.fillWidth: true
                Layout.alignment: Qt.AlignTop
                spacing: 12

                PanelBox {
                    Layout.fillWidth: true
                    Layout.alignment: Qt.AlignTop
                    padding: 14
                    spacing: 10
                    SectionTitle { symbol: "checkmark.shield"; text: "实验室操作要点" }
                    Repeater {
                        model: root.guidelines
                        delegate: RowLayout {
                            id: gRow
                            required property var modelData
                            required property int index
                            Layout.fillWidth: true
                            spacing: 8
                            Text {
                                Layout.alignment: Qt.AlignTop
                                Layout.preferredWidth: 16
                                text: String(gRow.index + 1)
                                color: pal.accentFg
                                font.pixelSize: 12
                                font.weight: Font.Bold
                                font.family: "Consolas"
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 2
                                Text { Layout.fillWidth: true; text: gRow.modelData[0]; color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold }
                                Text { Layout.fillWidth: true; text: gRow.modelData[1]; color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap }
                            }
                        }
                    }
                }

                PanelBox {
                    Layout.preferredWidth: 400
                    Layout.alignment: Qt.AlignTop
                    padding: 14
                    spacing: 8
                    SectionTitle { symbol: "checkmark.circle"; text: "操作确认分级" }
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
                                implicitHeight: 26
                                color: pal.panelAlt
                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: 8
                                    anchors.rightMargin: 8
                                    spacing: 8
                                    Text { Layout.fillWidth: true; text: "操作类型"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                                    Text { Layout.preferredWidth: 165; text: "确认方式"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                                }
                            }
                            Repeater {
                                model: root.confirmRows
                                delegate: RowLayout {
                                    id: confRow
                                    required property var modelData
                                    Layout.fillWidth: true
                                    Layout.leftMargin: 8
                                    Layout.rightMargin: 8
                                    Layout.topMargin: 6
                                    Layout.bottomMargin: 6
                                    spacing: 8
                                    Text { Layout.fillWidth: true; text: confRow.modelData[0]; color: pal.text; font.pixelSize: 12; wrapMode: Text.Wrap }
                                    Text { Layout.preferredWidth: 165; text: confRow.modelData[1]; color: pal.muted; font.pixelSize: 12; wrapMode: Text.Wrap }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
