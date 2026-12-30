import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    property bool expanded: false
    readonly property var checks: L.list(result.checks)
    readonly property var summary: L.obj(result.summary)
    readonly property var sortedChecks: {
        var arr = checks.slice();
        function rank(s) { return s === "fail" ? 0 : s === "warn" ? 1 : s === "unknown" ? 2 : s === "ok" ? 3 : 4; }
        arr.sort(function (a, b) {
            var ra = rank(a.status), rb = rank(b.status);
            if (ra !== rb) return ra - rb;
            return String(a.id || "") < String(b.id || "") ? -1 : 1;
        });
        return arr;
    }
    readonly property int abnormal: {
        var n = 0;
        for (var i = 0; i < sortedChecks.length; i++) if (sortedChecks[i].status !== "ok") n++;
        return n;
    }
    // 默认先展示最关键的 3 项异常（无异常时展示前 4 项），点击展开全部，避免结果页过长
    readonly property int limit: expanded ? sortedChecks.length : (abnormal > 0 ? Math.min(abnormal, 3) : Math.min(4, sortedChecks.length))
    readonly property var visibleChecks: sortedChecks.slice(0, limit)

    symbol: "waveform.path.ecg"
    tone: "accent"
    title: "检查明细"
    sub: "异常优先 · 共 " + checks.length + " 项检查" + (abnormal > 0 ? (" · " + abnormal + " 项需关注") : "")
    pills: [
        { text: "正常 " + String(summary.ok || 0), tone: "ok" },
        { text: "警告 " + String(summary.warn || 0), tone: "warn" },
        { text: "故障 " + String(summary.fail || 0), tone: "fail" },
        { text: "未知 " + String(summary.unknown || 0), tone: "unknown" }
    ]
    bodySpacing: 10

    Repeater {
        model: root.visibleChecks
        delegate: RowLayout {
            id: checkRow
            required property var modelData
            readonly property var meta: L.checkMeta(modelData.status)
            Layout.fillWidth: true
            spacing: 10
            Icon {
                Layout.alignment: Qt.AlignTop
                Layout.topMargin: 3
                name: checkRow.meta.symbol
                color: root.toneColor(checkRow.meta.tone)
                size: 13
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Text {
                        Layout.fillWidth: true
                        text: checkRow.modelData.id || ""
                        color: pal.text
                        font.pixelSize: 14
                        font.weight: Font.Medium
                        font.family: "Consolas"
                        elide: Text.ElideRight
                    }
                    Pill {
                        text: checkRow.meta.label
                        tone: checkRow.meta.tone
                    }
                }
                Text {
                    visible: (checkRow.modelData.detail || "").length > 0
                    Layout.fillWidth: true
                    text: checkRow.modelData.detail || ""
                    color: pal.muted
                    font.pixelSize: 13
                    lineHeight: 1.25
                    wrapMode: Text.Wrap
                }
                Text {
                    visible: checkRow.modelData.status !== "ok" && checkRow.modelData.evidence !== null && checkRow.modelData.evidence !== undefined
                    Layout.fillWidth: true
                    text: fmt.truncate(L.compact(checkRow.modelData.evidence), 220)
                    color: pal.muted
                    font.pixelSize: 12
                    font.family: "Consolas"
                    wrapMode: Text.Wrap
                }
            }
        }
    }

    Btn {
        visible: root.sortedChecks.length > root.visibleChecks.length || root.expanded
        text: root.expanded ? "收起明细" : ("展开其余 " + (root.sortedChecks.length - root.visibleChecks.length) + " 项检查")
        kind: "secondary"
        onClicked: root.expanded = !root.expanded
    }
}
