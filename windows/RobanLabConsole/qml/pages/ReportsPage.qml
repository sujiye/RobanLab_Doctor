import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

Item {
    id: root
    readonly property var st: app.stateStore.data
    FleetCompare { id: fleet }
    readonly property var reports: L.list(st.reports)
    readonly property var active: {
        var rid = st.reportID;
        for (var i = 0; i < reports.length; i++) if (reports[i].id === rid) return reports[i];
        return null;
    }
    property var filtered: []
    property int fleetOpenSeen: 0

    function refreshFiltered() {
        var q = String(root.st.reportQuery || "").trim().toLowerCase();
        var f = root.st.reportFilter || "all";
        var out = [];
        for (var i = 0; i < root.reports.length; i++) {
            var item = root.reports[i];
            if (f !== "all" && item.kind !== f) continue;
            if (q.length > 0) {
                var hay = ((item.title || "") + " " + (item.name || "") + " " + (item.kindLabel || "")).toLowerCase();
                if (hay.indexOf(q) < 0) continue;
            }
            out.push(item);
        }
        root.filtered = out;
    }
    function handleFleetOpen() {
        var req = Number(root.st.fleetOpenRequest || 0);
        if (req <= 0) {
            root.fleetOpenSeen = 0;
            return;
        }
        if (req === root.fleetOpenSeen) return;
        root.fleetOpenSeen = req;
        var rid = String(root.st.fleetFocusRobotId || "");
        if (rid.length > 0) fleet.openWithRobot(rid);
        else fleet.open();
        app.chat_widget_consume_fleet_open();
    }

    Component.onCompleted: { root.refreshFiltered(); root.handleFleetOpen(); Qt.callLater(function() { app.load_route_data(); }); }
    Connections {
        target: app
        function onStateChanged() { root.refreshFiltered(); root.handleFleetOpen(); }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 18
        spacing: 12

        PageHeader {
            Layout.fillWidth: true
            kicker: "REPORTS"
            title: "报告"
            desc: "查看、检索与导出实验室台账综合验收、单机体检、多机对比、视觉诊断与零位标定报告。"
            Row {
                spacing: 8
                Btn { text: "实验室台账"; kind: "secondary"; onClicked: app.navigate("fleet") }
                Btn { text: "刷新"; kind: "ghost"; onClicked: app.load_reports(true) }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 14

            // list panel
            PanelBox {
                Layout.preferredWidth: 340
                Layout.fillHeight: true
                padding: 12
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Icon { name: "doc.text"; color: pal.muted; size: 14 }
                    ColumnLayout {
                        spacing: 2
                        Text { text: "全部报告"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                        Text { text: root.reports.length + " 个文件"; color: pal.muted; font.pixelSize: 12 }
                    }
                    Item { Layout.fillWidth: true }
                }
                SearchBox {
                    Layout.fillWidth: true
                    placeholder: "搜索报告…"
                    text: root.st.reportQuery || ""
                    onEdited: function(t) { app.set_ui("reportQuery", t); }
                }
                SegmentChips {
                    options: [["all", "全部"], ["fleet", "台账"], ["selfcheck", "自检"], ["diagnosis", "诊断"], ["calibration", "标定"]]
                    selection: root.st.reportFilter || "all"
                    onSelected: function(key) { app.set_ui("reportFilter", key); }
                }
                ScrollView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    contentWidth: availableWidth
                    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                    Component.onCompleted: {
                        if (contentItem && contentItem.boundsBehavior !== undefined) {
                            contentItem.boundsBehavior = Flickable.StopAtBounds
                            contentItem.boundsMovement = Flickable.StopAtBounds
                        }
                    }
                    Column {
                        id: listCol
                        width: parent.width
                        spacing: 2
                        Repeater {
                            model: root.filtered
                            delegate: Rectangle {
                                required property var modelData
                                readonly property bool active: modelData.id === root.st.reportID
                                width: listCol.width
                                height: rowCol.implicitHeight + 14
                                radius: 6
                                color: active ? pal.panelAlt : (rowMouse.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.4) : "transparent")
                                Rectangle {
                                    visible: parent.active
                                    x: 0; y: 4
                                    width: 2; height: parent.height - 8
                                    radius: 1
                                    color: pal.accent
                                }
                                ColumnLayout {
                                    id: rowCol
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.leftMargin: 9
                                    anchors.rightMargin: 7
                                    anchors.topMargin: 7
                                    spacing: 3
                                    Text {
                                        Layout.fillWidth: true
                                        text: modelData.title || modelData.name || ""
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.weight: parent.parent.active ? Font.DemiBold : Font.Normal
                                        wrapMode: Text.Wrap
                                        maximumLineCount: 2
                                        elide: Text.ElideRight
                                    }
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 6
                                        Pill { text: modelData.kindLabel || "报告"; tone: modelData.kind === "fleet" ? "blue" : "muted"; uppercase: false }
                                        Text { text: fmt.relative(modelData.mtime || 0); color: pal.muted; font.pixelSize: 12 }
                                        Text { text: fmt.bytes(modelData.size || 0); color: pal.muted; font.pixelSize: 12 }
                                        Item { Layout.fillWidth: true }
                                    }
                                }
                                MouseArea {
                                    id: rowMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: app.load_report(modelData.id)
                                }
                            }
                        }
                        EmptyState {
                            visible: root.filtered.length === 0
                            width: parent.width
                            symbol: "doc.text"
                            title: "没有匹配的报告"
                            detail: "运行一次自检或标定后，报告会出现在这里。"
                        }
                    }
                }
            }

            // reader panel
            PanelBox {
                Layout.fillWidth: true
                Layout.fillHeight: true
                padding: 0
                spacing: 0
                Item {
                    visible: root.active !== null
                    Layout.fillWidth: true
                    implicitHeight: 50
                    RowLayout {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: 16
                        anchors.rightMargin: 16
                        spacing: 10
                        Text {
                            Layout.fillWidth: true
                            text: root.active ? (root.active.title || root.active.name || "") : ""
                            color: pal.text
                            font.pixelSize: 16
                            font.weight: Font.DemiBold
                            elide: Text.ElideRight
                        }
                        Text {
                            text: root.active ? (fmt.dateTime(root.active.mtime || 0) + " · " + fmt.bytes(root.active.size || 0)) : ""
                            color: pal.muted
                            font.pixelSize: 12
                        }
                        Btn { iconName: "doc.on.doc"; kind: "ghost"; small: true; onClicked: if (root.active) app.copy_to_pasteboard(root.active.id) }
                        Btn { text: "复制全文"; kind: "ghost"; small: true; onClicked: if (root.st.reportContent && root.st.reportContent.markdown) app.copy_to_pasteboard(root.st.reportContent.markdown) }
                    }
                }
                Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line; visible: root.active !== null }
                Flickable {
                    id: readerFlick
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    contentWidth: width
                    contentHeight: contentCol.implicitHeight + 36
                    boundsBehavior: Flickable.StopAtBounds
                    boundsMovement: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                    ColumnLayout {
                            id: contentCol
                            x: 20; y: 18
                            width: readerFlick.width - 40
                            spacing: 0
                            MarkdownView {
                                visible: root.st.reportContent !== null && root.st.reportContent !== undefined
                                Layout.fillWidth: true
                                source: root.st.reportContent ? (root.st.reportContent.markdown || "") : ""
                            }
                            EmptyState {
                                visible: root.st.reportID === null || root.st.reportID === undefined
                                Layout.fillWidth: true
                                symbol: "doc.text"
                                title: "选择一份报告"
                                detail: "点击左侧任意报告即可在此查看详细内容与导出结果。"
                            }
                            Callout {
                                visible: (root.st.reportError || "").length > 0
                                Layout.fillWidth: true
                                Layout.topMargin: 8
                                tone: "fail"
                                symbol: "exclamationmark.triangle"
                                text: "报告读取失败：" + (root.st.reportError || "")
                            }
                            RowLayout {
                                visible: root.st.reportID !== null && root.st.reportID !== undefined && (root.st.reportContent === null || root.st.reportContent === undefined) && (root.st.reportError || "").length === 0
                                Layout.fillWidth: true
                                Layout.topMargin: 10
                                spacing: 6
                                Spinner { size: 10; color: pal.accent }
                                Text { text: "正在读取…"; color: pal.muted; font.pixelSize: 13 }
                                Item { Layout.fillWidth: true }
                            }
                    }
                }
            }
        }
    }
}
