import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

Item {
    id: root
    readonly property var st: app.state
    readonly property var kb: st.kb || null
    readonly property var cases: kb ? (kb.cases || []) : []
    readonly property var events: kb ? (kb.events || []) : []
    readonly property var summary: kb ? (kb.summary || {}) : {}

    function filteredCases() {
        var query = String(root.st.kbQuery || "").trim().toLowerCase();
        var seg = root.st.kbSegment || "all";
        var out = [];
        for (var i = 0; i < root.cases.length; i++) {
            var item = root.cases[i];
            if (query.length > 0) {
                var hay = [item.title, item.component, item.id, item.notes].filter(function(x){ return x !== null && x !== undefined; }).join(" ");
                hay += " " + (item.checkIds || []).join(" ");
                hay += " " + (item.caveats || []).join(" ");
                if (hay.toLowerCase().indexOf(query) < 0) continue;
            }
            if (seg === "auto" && item.autoRepairable !== true) continue;
            if (seg === "manual" && item.autoRepairable === true) continue;
            if (seg === "degraded" && item.degraded !== true) continue;
            if (seg === "learned" && item.source === "seed") continue;
            out.push(item);
        }
        return out;
    }
    function eventLabel(kind) {
        if (kind === "repair-attempt") return "修复尝试";
        if (kind === "recurrence") return "冷却期复发";
        if (kind === "learn") return "经验更新";
        return kind || "事件";
    }

    ScrollView {
        id: scroll
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

        ColumnLayout {
            id: content
            x: Math.max(18, (scroll.availableWidth - width) / 2)
            y: 18
            width: Math.min(1100, scroll.availableWidth - 36)
            spacing: 14

            PageHeader {
                Layout.fillWidth: true
                kicker: "KNOWLEDGE BASE"
                title: "知识库"
                desc: "只存经验，不存命令。剧本动作必须命中 repair 白名单；连续失败会标记 degraded，冷却期内复发会转人工。"
                Row {
                    spacing: 6
                    Btn { text: "刷新"; kind: "secondary"; small: true; onClicked: app.refresh_kb_payload() }
                    Btn { text: "安全边界"; kind: "ghost"; small: true; onClicked: app.navigate("safety") }
                }
            }

            // stats
            RowLayout {
                visible: root.kb !== null
                Layout.fillWidth: true
                spacing: 8
                StatTile {
                    label: "案例总数"
                    value: String((root.summary.cases !== undefined && root.summary.cases !== null) ? root.summary.cases : root.cases.length)
                    sub: (root.summary.learned || 0) + " 个习得 · " + (((root.summary.cases !== undefined && root.summary.cases !== null) ? root.summary.cases : root.cases.length) - (root.summary.learned || 0)) + " 个种子"
                }
                StatTile {
                    label: "可自动修复"
                    value: String(root.summary.autoRepairable || 0)
                    sub: "动作必须命中白名单"
                }
                StatTile {
                    label: "历史成功率"
                    value: root.summary.successRate !== undefined && root.summary.successRate !== null ? (Math.round(root.summary.successRate) + "%") : "—"
                    sub: (root.summary.successes || 0) + "/" + (root.summary.attempts || 0) + " 次尝试"
                }
                StatTile {
                    label: "审计事件"
                    value: String((root.summary.events !== undefined && root.summary.events !== null) ? root.summary.events : root.events.length)
                    sub: (root.summary.degraded || 0) + " 个 degraded"
                }
            }

            // filters
            RowLayout {
                visible: root.kb !== null
                Layout.fillWidth: true
                spacing: 8
                SearchBox {
                    Layout.preferredWidth: 320
                    Layout.maximumWidth: 320
                    placeholder: "搜索案例、组件、检查项…"
                    text: root.st.kbQuery || ""
                    onEdited: function(t) { app.set_ui("kbQuery", t); }
                }
                SegmentChips {
                    options: [["all", "全部"], ["auto", "可自动"], ["manual", "人工"], ["degraded", "Degraded"], ["learned", "习得"]]
                    selection: root.st.kbSegment || "all"
                    onSelected: function(key) { app.set_ui("kbSegment", key); }
                }
                Item { Layout.fillWidth: true }
                Text { text: root.cases.length + " cases"; color: pal.faint; font.pixelSize: 12; font.family: "Consolas" }
            }

            // loading / empty
            PanelBox {
                visible: root.kb === null
                Layout.fillWidth: true
                spacing: 6
                RowLayout {
                    visible: root.st.connectedToServer
                    spacing: 6
                    Spinner { size: 10; color: pal.accent }
                    Text { text: "正在加载知识库…"; color: pal.muted; font.pixelSize: 13 }
                }
                EmptyState {
                    visible: !root.st.connectedToServer
                    Layout.fillWidth: true
                    symbol: "book"
                    title: "知识库未能加载"
                    detail: "请确认本地客户端服务已启动，然后刷新。"
                }
            }

            // cases grid
            PanelBox {
                visible: root.kb !== null && root.filteredCases().length === 0
                Layout.fillWidth: true
                EmptyState { Layout.fillWidth: true; symbol: "magnifyingglass"; title: "没有匹配的案例"; detail: "换一个关键词，或切换筛选条件。" }
            }
            GridLayout {
                visible: root.kb !== null && root.filteredCases().length > 0
                Layout.fillWidth: true
                columns: Math.max(1, Math.floor(width / 290))
                columnSpacing: 8
                rowSpacing: 8
                Repeater {
                    model: root.filteredCases()
                    delegate: ShadowCard {
                        required property var modelData
                        readonly property int attempts: (modelData.stats && modelData.stats.attempts) || 0
                        readonly property int successes: (modelData.stats && modelData.stats.successes) || 0
                        readonly property int rate: attempts > 0 ? Math.floor(successes / attempts * 100) : 0
                        Layout.fillWidth: true
                        Layout.preferredWidth: 280
                        implicitHeight: cardCol.implicitHeight + 20
                        radius: 10
                        ColumnLayout {
                            id: cardCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.leftMargin: 10
                            anchors.rightMargin: 10
                            anchors.topMargin: 10
                            spacing: 6
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 5
                                Text {
                                    text: modelData.component || "unknown"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.family: "Consolas"
                                }
                                Item { Layout.fillWidth: true }
                                Pill { visible: modelData.degraded === true; text: "DEGRADED"; tone: "fail" }
                                Pill { text: modelData.autoRepairable === true ? "可自动" : "人工"; tone: modelData.autoRepairable === true ? "accent" : "blue" }
                            }
                            Text {
                                Layout.fillWidth: true
                                text: modelData.title || ""
                                color: pal.text
                                font.pixelSize: 14
                                font.weight: Font.DemiBold
                                wrapMode: Text.Wrap
                                maximumLineCount: 2
                                elide: Text.ElideRight
                            }
                            Text {
                                Layout.fillWidth: true
                                text: (modelData.source === "seed" ? "种子" : "习得") + " · "
                                    + (attempts > 0 ? (successes + "/" + attempts) : "未运行")
                                    + (modelData.cooldownMs ? (" · 冷却 " + Math.floor(modelData.cooldownMs / 60000) + "m") : "")
                                    + ((modelData.recurrences || 0) > 0 ? (" · 复发 " + modelData.recurrences) : "")
                                color: pal.faint
                                font.pixelSize: 11
                                elide: Text.ElideRight
                            }
                            Rectangle {
                                Layout.fillWidth: true
                                height: 4
                                radius: 2
                                color: pal.panelAlt
                                Rectangle {
                                    width: parent.width * parent.parent.rate / 100
                                    height: parent.height
                                    radius: 2
                                    color: parent.parent.rate > 0 ? pal.accent : pal.line
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                horizontalAlignment: Text.AlignRight
                                text: attempts > 0 ? (rate + "%") : "NO DATA"
                                color: pal.faint
                                font.pixelSize: 10
                                font.family: "Consolas"
                            }
                            Text {
                                visible: modelData.containsIp === true
                                Layout.fillWidth: true
                                text: "案例含 IP，展示时已脱敏，连接信息不会被采用"
                                color: pal.red
                                font.pixelSize: 10
                                wrapMode: Text.Wrap
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: app.open_case(modelData)
                        }
                    }
                }
            }

            // events panel
            PanelBox {
                visible: root.kb !== null
                Layout.fillWidth: true
                spacing: 8
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "terminal"; color: pal.muted; size: 12 }
                    ColumnLayout {
                        spacing: 1
                        Text { text: "审计日志"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Text { text: "kb/events.jsonl · 展示时已脱敏 IP"; color: pal.faint; font.pixelSize: 12 }
                    }
                    Item { Layout.fillWidth: true }
                    Pill { text: "最近 " + Math.min(12, root.events.length) + " 条"; tone: "muted" }
                }
                EmptyState {
                    visible: root.events.length === 0
                    Layout.fillWidth: true
                    symbol: "clock"
                    title: "还没有审计事件"
                    detail: "真实执行修复或发生复发后，这里会记录结果。"
                }
                ColumnLayout {
                    visible: root.events.length > 0
                    Layout.fillWidth: true
                    spacing: 6
                    Repeater {
                        model: root.events.slice(0, 12)
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            spacing: 7
                            Rectangle {
                                width: 5; height: 5; radius: 3
                                color: modelData.status === "failed" ? pal.red : (modelData.status === "success" ? pal.ok : pal.faint)
                                Layout.alignment: Qt.AlignTop
                                Layout.topMargin: 4
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 2
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 5
                                    Text { text: root.eventLabel(modelData.kind); color: pal.text; font.pixelSize: 12; font.weight: Font.Medium }
                                    Pill { visible: !!modelData.unitId; text: modelData.unitId || ""; tone: "muted" }
                                    Pill {
                                        visible: !!modelData.status
                                        text: modelData.status || ""
                                        tone: modelData.status === "success" ? "ok" : modelData.status === "failed" ? "fail" : "warn"
                                    }
                                    Text {
                                        visible: !!modelData.caseId
                                        text: modelData.caseId || ""
                                        color: pal.blue
                                        font.pixelSize: 11
                                        font.family: "Consolas"
                                    }
                                }
                                Text {
                                    text: (modelData.ts ? fmt.dateTimeIso(modelData.ts) : "") + ((modelData.durationMs || 0) > 0 ? ("  " + Math.floor(modelData.durationMs / 1000) + "s") : "")
                                    color: pal.faint
                                    font.pixelSize: 10
                                    Layout.fillWidth: true
                                }
                                Text {
                                    visible: (modelData.note || "").length > 0
                                    Layout.fillWidth: true
                                    text: modelData.note || ""
                                    color: pal.muted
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
