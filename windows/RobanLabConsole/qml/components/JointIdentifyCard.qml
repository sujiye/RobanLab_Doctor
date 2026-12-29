import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    property bool showValues: false
    readonly property var ji: (result.jointIdentify && typeof result.jointIdentify === "object") ? result.jointIdentify : null
    readonly property string status: ji ? (ji.status || "unknown") : "unknown"
    readonly property var candidates: ji ? L.list(ji.candidates) : []
    readonly property var values: ji ? L.list(ji.values) : []
    readonly property real maxDelta: {
        var m = 0;
        for (var i = 0; i < candidates.length; i++) {
            var d = Math.abs(candidates[i].delta || 0);
            if (d > m) m = d;
        }
        return Math.max(m, 1);
    }
    readonly property var meta: metaFor(status, ji ? (ji.message || "") : (result && result.message ? result.message : ""))
    visible: ji !== null

    function metaFor(st, message) {
        switch (st) {
        case "baseline_saved": return { title: "基线已保存", tone: "ok", text: "22 个关节的软件缓存角已记录。现在请手动大幅转动一个关节，其他关节保持不动。" };
        case "identified": return { title: "已识别关节", tone: "ok", text: "按变化量最大的关节作为候选。请确认后，把它手动放到正确零点。" };
        case "ambiguous": return { title: "无法唯一识别", tone: "warn", text: "多个关节同时变化。请只转动一个关节，或重新做 baseline。" };
        case "no_clear_motion": return { title: "没有明显变化", tone: "warn", text: "最大变化小于 1.5°。确认关节已解锁/可自由转动，并再大幅转动一次。" };
        case "need_baseline": return { title: "需要先做 baseline", tone: "warn", text: "还没有基线数据，先读取一次 22 个关节。" };
        case "zero_captured": return { title: "零点角度已读取", tone: "ok", text: "可以把 zeroAngle 作为实际角度，生成候选 offset。" };
        case "blocked": return { title: "控制读被阻止", tone: "fail", text: "缺少用户批准或安全前置条件不满足。" };
        case "release_failed": return { title: "状态机未释放", tone: "fail", text: "立即停止，人工确认 BodyHub 状态后再决定是否继续。" };
        case "refresh_failed": return { title: "刷新读取失败", tone: "fail", text: "本次控制读失败，不要继续标定。" };
        default: return { title: st, tone: "warn", text: message || "" };
        }
    }

    symbol: meta.tone === "fail" ? "xmark.circle" : (meta.tone === "warn" ? "exclamationmark.triangle" : "cpu")
    tone: meta.tone
    title: "关节 ID 识别 · " + meta.title
    sub: "控制读：StateJump setStatus → reset · 不运动、不改扭矩"
    pills: [{ text: meta.title || "待确认", tone: meta.tone }]
    bodySpacing: 9

    Callout {
        Layout.fillWidth: true
        tone: root.meta.tone === "fail" ? "fail" : (root.meta.tone === "warn" ? "warn" : "info")
        text: (root.ji && root.ji.message) || root.meta.text
        symbol: root.meta.tone === "fail" ? "xmark.circle" : "info.circle"
    }

    // 变化量前 5 名
    SectionTitle {
        visible: root.candidates.length > 0
        symbol: "activity"
        text: "变化量前 5 名"
    }
    Repeater {
        model: root.candidates.slice(0, 5)
        delegate: RowLayout {
            id: candRow
            required property var modelData
            required property int index
            Layout.fillWidth: true
            spacing: 7
            Text {
                Layout.preferredWidth: 40
                text: "ID" + candRow.modelData.jointId
                color: pal.text
                font.pixelSize: 12
                font.family: "Consolas"
            }
            Item {
                id: barBox
                Layout.fillWidth: true
                Layout.preferredHeight: 7
                Rectangle {
                    anchors.fill: parent
                    radius: height / 2
                    color: pal.panelAlt
                }
                Rectangle {
                    width: Math.max(2, barBox.width * Math.abs(candRow.modelData.delta || 0) / root.maxDelta)
                    height: parent.height
                    radius: height / 2
                    color: candRow.index === 0 ? pal.accentFg : Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.6)
                }
            }
            Text {
                Layout.preferredWidth: 56
                horizontalAlignment: Text.AlignRight
                text: fmt.signedNumber(candRow.modelData.delta, 2) + "°"
                color: pal.text
                font.pixelSize: 12
                font.family: "Consolas"
            }
            Pill { visible: candRow.index === 0; text: "首选"; tone: "accent" }
        }
    }

    // zero_captured
    Rectangle {
        visible: root.status === "zero_captured" && root.ji && root.ji.zeroAngle !== undefined && root.ji.zeroAngle !== null
        Layout.fillWidth: true
        implicitHeight: 62
        radius: 8
        color: pal.panelAlt
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: 10
            anchors.rightMargin: 10
            spacing: 10
            ColumnLayout {
                Layout.alignment: Qt.AlignVCenter
                spacing: 2
                Text { text: "软件角度 zeroAngle"; color: pal.muted; font.pixelSize: 11 }
                Text {
                    text: root.ji ? (fmt.number(root.ji.zeroAngle, 2) + "°") : "—"
                    color: pal.text
                    font.pixelSize: 20
                    font.weight: Font.Bold
                    font.family: "Consolas"
                }
            }
            Icon { name: "arrow.right"; color: pal.faint; size: 12 }
            ColumnLayout {
                Layout.alignment: Qt.AlignVCenter
                spacing: 2
                Text { text: "建议修正量（sign=-1）"; color: pal.muted; font.pixelSize: 11 }
                Text {
                    text: root.ji ? (fmt.number(-root.ji.zeroAngle, 2) + "°") : "—"
                    color: pal.orange
                    font.pixelSize: 20
                    font.weight: Font.Bold
                    font.family: "Consolas"
                }
            }
            Item { Layout.fillWidth: true }
        }
    }

    // 22 个关节角
    ColumnLayout {
        visible: root.values.length > 0
        Layout.fillWidth: true
        spacing: 6
        Btn {
            text: root.showValues ? "收起关节角" : ("查看本次读到的 " + root.values.length + " 个关节角")
            kind: "ghost"
            small: true
            onClicked: root.showValues = !root.showValues
        }
        Flow {
            visible: root.showValues
            Layout.fillWidth: true
            spacing: 4
            height: childrenRect.height
            Repeater {
                model: root.values
                delegate: Rectangle {
                    id: valCell
                    required property var modelData
                    required property int index
                    width: 58
                    height: valCol.implicitHeight + 6
                    radius: 4
                    color: pal.panelAlt
                    Column {
                        id: valCol
                        anchors.horizontalCenter: parent.horizontalCenter
                        anchors.top: parent.top
                        anchors.topMargin: 3
                        spacing: 1
                        Text {
                            width: parent.parent.width
                            horizontalAlignment: Text.AlignHCenter
                            text: String(valCell.index + 1)
                            color: pal.faint
                            font.pixelSize: 11
                        }
                        Text {
                            width: parent.parent.width
                            horizontalAlignment: Text.AlignHCenter
                            text: fmt.number(valCell.modelData, 1) + "°"
                            color: pal.text
                            font.pixelSize: 11
                            font.family: "Consolas"
                        }
                    }
                }
            }
        }
    }

    // 操作
    RowLayout {
        Layout.fillWidth: true
        spacing: 6
        Btn {
            visible: root.status === "baseline_saved"
            text: "读取并识别关节"
            kind: "primary"
            small: true
            onClicked: app.request_control("diff", null)
        }
        Btn {
            visible: root.status === "identified"
            text: "读取 ID" + (root.ji && root.ji.jointId !== undefined && root.ji.jointId !== null ? String(root.ji.jointId) : "") + " 零点"
            kind: "primary"
            small: true
            onClicked: app.request_control("zero", root.ji ? root.ji.jointId : null)
        }
        Btn {
            visible: root.status === "zero_captured"
            text: "用此角度生成 offset"
            kind: "amber"
            small: true
            onClicked: {
                app.set_form_field("calibration", "jointId", root.ji && root.ji.jointId !== undefined && root.ji.jointId !== null ? root.ji.jointId : 7);
                app.set_form_field("calibration", "actualAngle", root.ji ? fmt.number(root.ji.zeroAngle, 2) : "0");
                app.set_form_field("calibration", "sign", -1);
                app.go_calibration("calibrate");
            }
        }
        Btn {
            visible: ["ambiguous", "no_clear_motion", "need_baseline", "refresh_failed"].indexOf(root.status) >= 0
            text: "重新 baseline"
            kind: "secondary"
            small: true
            onClicked: app.request_control("baseline", null)
        }
        Btn {
            visible: ["ambiguous", "no_clear_motion", "need_baseline", "refresh_failed"].indexOf(root.status) >= 0
            text: "再识别一次"
            kind: "primary"
            small: true
            onClicked: app.request_control("diff", null)
        }
        Item { Layout.fillWidth: true }
    }

    Text {
        Layout.fillWidth: true
        text: "控制读会短暂占用 BodyHub 状态机并立即 reset；每次读取都需要逐次批准。失败时不要继续标定。"
        color: pal.faint
        font.pixelSize: 12
        wrapMode: Text.Wrap
    }
}
