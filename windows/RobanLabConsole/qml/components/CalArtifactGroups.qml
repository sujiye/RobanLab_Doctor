import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ColumnLayout {
    id: root
    property var groups: ({})
    readonly property var order: [
        ["patches", "候选补丁"],
        ["scripts", "人工 apply 脚本"],
        ["backups", "原始备份"],
        ["captures", "手机测量 JSON"],
        ["reports", "标定记录"],
        ["state", "识别状态"]
    ]
    readonly property var filled: {
        var gs = root.groups || {};
        return root.order.filter(function (g) {
            var grp = gs[g[0]];
            return !!(grp && L.list(grp.files).length > 0);
        });
    }
    function filesOf(key) {
        var g = root.groups ? root.groups[key] : null;
        return g ? L.list(g.files) : [];
    }
    Layout.fillWidth: true
    spacing: 8

    EmptyState {
        visible: root.filled.length === 0
        Layout.fillWidth: true
        symbol: "doc.text"
        title: "还没有标定产物"
        detail: "生成候选 offset 后，备份、补丁和 apply 脚本会出现在这里。"
    }

    Repeater {
        model: root.filled
        delegate: ColumnLayout {
            id: grp
            required property var modelData
            readonly property string key: modelData[0]
            readonly property string label: modelData[1]
            readonly property var files: root.filesOf(modelData[0])
            Layout.fillWidth: true
            spacing: 3
            SectionTitle {
                symbol: grp.key === "scripts" ? "terminal" : "doc.text"
                text: grp.label + "（" + grp.files.length + "）"
            }
            Repeater {
                model: grp.files.slice(0, 8)
                delegate: ArtifactButton {
                    required property var modelData
                    path: modelData.id || ""
                    label: modelData.name || ""
                    symbol: {
                        var g = grp.key;
                        return g === "scripts" ? "terminal" : (g === "captures" ? "camera" : "doc.text");
                    }
                }
            }
        }
    }
}
