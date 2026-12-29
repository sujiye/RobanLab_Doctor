import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var kb: st.kb || null
    readonly property var cases: kb ? (kb.cases || []) : []
    readonly property var events: kb ? (kb.events || []) : []
    readonly property var summary: kb ? (kb.summary || {}) : {}
    readonly property var hm: st.kbHeatmap || null
    readonly property var catalog: st.kbCatalog || null
    readonly property var sourceDetail: st.kbSourceDetail || null
    readonly property var hmRows: hm ? ((hm.axes && hm.axes.rows) || []) : []
    readonly property var hmCols: hm ? ((hm.axes && hm.axes.cols) || []) : []
    readonly property var searchResult: st.kbSearchResult || null
    readonly property var dayOptions: [
        { key: "all", label: "全部时间" }, { key: "7", label: "最近 7 天" },
        { key: "30", label: "最近 30 天" }, { key: "90", label: "最近 90 天" }
    ]

    function formatPages(item) {
        if (!item) return "";
        if (Array.isArray(item.pages) && item.pages.length > 0) {
            return "p." + item.pages.slice(0, 5).join(", ");
        }
        if (item.page !== undefined && item.page !== null && String(item.page) !== "") {
            return "p." + item.page;
        }
        return "";
    }
    function heatCell(layerId, colId) {
        var matrix = (root.hm && root.hm.matrix) || [];
        for (var i = 0; i < matrix.length; i++) {
            if (matrix[i].rowId === layerId && matrix[i].colId === colId) return matrix[i];
        }
        return { calls: 0, hits: 0, citations: 0, hitRate: null, intensity: 0, topCitations: [] };
    }
    function heatLayerSummary(layerId) {
        var ls = (root.hm && root.hm.layerSummary) || [];
        for (var i = 0; i < ls.length; i++) if (ls[i].layer === layerId) return ls[i];
        return { calls: 0, hits: 0, citations: 0, hitRate: null };
    }
    function heatTip(layer, col) {
        var cell = root.heatCell(layer.id, col.id);
        if (!cell.calls) return (layer.shortLabel || layer.id) + " × " + col.label + "：暂无调用";
        var txt = (layer.shortLabel || layer.id) + " × " + col.label + "\n检索 " + cell.calls + " 次 · 命中 " + cell.hits + " 次";
        if (cell.citations) txt += " · 真实引用 " + cell.citations + " 条";
        if (cell.hitRate !== null && cell.hitRate !== undefined) txt += " · 命中率 " + cell.hitRate + "%";
        var tops = cell.topCitations || [];
        if (tops.length) txt += "\n代表引用：" + tops.map(function(t){
            var pg = root.formatPages(t);
            return (t.targetTitle || t.title || t.targetId || t.id || "") + (pg ? " " + pg : "") + " ×" + (t.calls || 1);
        }).join("；");
        return txt;
    }
    function searchHits() {
        var res = root.searchResult;
        if (!res || !res.layers) return [];
        var out = [];
        var keys = Object.keys(res.layers);
        for (var k = 0; k < keys.length; k++) {
            var list = res.layers[keys[k]] || [];
            for (var i = 0; i < list.length && i < 4; i++) {
                var item = list[i] || {};
                out.push({ layer: keys[k], title: item.title || item.id || "", snippet: item.snippet || "", score: item.score, sourceKind: item.sourceKind, page: item.page });
            }
        }
        out.sort(function(a, b) { return Number(b.score || 0) - Number(a.score || 0); });
        return out.slice(0, 8);
    }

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
                desc: "仅沉淀故障经验与验证记录，剧本动作严格限定于修复白名单；连续失败会自动降级，冷却期内复发转人工处理。"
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
                    sub: (root.summary.degraded || 0) + " 个已降级"
                }
            }

            // 分层知识目录紧凑概览（与下方实时热力图拉开视觉层级）
            Rectangle {
                visible: root.catalog !== null
                Layout.fillWidth: true
                implicitHeight: catFlow.implicitHeight + 16
                radius: 8
                color: pal.panelAlt
                border.width: 1
                border.color: pal.line
                Flow {
                    id: catFlow
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 8
                    spacing: 12
                    Text {
                        text: "四层领域知识目录："
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Text {
                        text: "K1 设备档案 " + String((root.catalog && root.catalog.counts && root.catalog.counts.k1Profiles) || (root.catalog && root.catalog.layers && root.catalog.layers.K1 && root.catalog.layers.K1.count) || "—")
                        color: pal.text; font.pixelSize: 12
                    }
                    Text {
                        text: "K2 课程实验 " + String((root.catalog && root.catalog.counts && root.catalog.counts.k2Experiments) || (root.catalog && root.catalog.layers && root.catalog.layers.K2 && root.catalog.layers.K2.count) || "—")
                        color: pal.text; font.pixelSize: 12
                    }
                    Text {
                        text: "K3 官方手册与源码 " + String((root.catalog && root.catalog.counts && root.catalog.counts.k3Docs) || (root.catalog && root.catalog.layers && root.catalog.layers.K3 && root.catalog.layers.K3.count) || "—")
                        color: pal.text; font.pixelSize: 12
                    }
                    Text {
                        text: "K4 故障案例库 " + String((root.catalog && root.catalog.counts && root.catalog.counts.k4Cases) || root.cases.length)
                        color: pal.text; font.pixelSize: 12
                    }
                }
            }

            // 跨层检索（/api/knowledge/search）
            PanelBox {
                visible: root.kb !== null
                Layout.fillWidth: true
                spacing: 8
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "magnifyingglass"; color: pal.muted; size: 12 }
                    ColumnLayout {
                        spacing: 1
                        Text { text: "跨层知识检索"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Text { text: "K1 设备档案 + K2 课程实验 + K3 官方手册/源码摘要 + K4 经验案例 · 检索计入热力图"; color: pal.faint; font.pixelSize: 12 }
                    }
                    Item { Layout.fillWidth: true }
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    SearchBox {
                        Layout.fillWidth: true
                        placeholder: "例如：下巴相机 / 零点 / StateJump / 舵机温度 / 代码报错"
                        text: root.st.kbSearchQuery || ""
                        onEdited: function(t) { app.set_ui("kbSearchQuery", t); }
                    }
                    Btn {
                        text: root.st.kbSearchLoading === true ? "检索中…" : "跨层检索"
                        kind: "primary"
                        small: true
                        enabled: root.st.kbSearchLoading !== true
                        onClicked: app.kb_search()
                    }
                }
                Text {
                    visible: root.searchResult !== null
                    Layout.fillWidth: true
                    text: root.searchResult ? ("查询「" + (root.searchResult.query || root.st.kbSearchQuery || "") + "」 · 故障域 " + (root.searchResult.domain || "—") + " · " + root.searchHits().length + " 条相关结果") : ""
                    color: pal.muted
                    font.pixelSize: 12
                }
                ColumnLayout {
                    visible: root.searchHits().length > 0
                    Layout.fillWidth: true
                    spacing: 5
                    Repeater {
                        model: root.searchHits()
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: hitCol.implicitHeight + 12
                            radius: 6
                            color: pal.panelAlt
                            ColumnLayout {
                                id: hitCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 6
                                spacing: 2
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 5
                                    Pill { text: modelData.layer || ""; tone: "muted" }
                                    Text {
                                        Layout.fillWidth: true
                                        text: modelData.title || ""
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Text {
                                        visible: modelData.score !== undefined && modelData.score !== null
                                        text: "相关度 " + modelData.score
                                        color: pal.faint
                                        font.pixelSize: 11
                                        font.family: "Consolas"
                                    }
                                }
                                Text {
                                    visible: (modelData.snippet || "").length > 0
                                    Layout.fillWidth: true
                                    text: String(modelData.snippet || "").slice(0, 260)
                                    color: pal.muted
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                    }
                }
            }

            // 知识调用热力图（/api/knowledge/heatmap）
            PanelBox {
                visible: root.kb !== null
                Layout.fillWidth: true
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "activity"; color: pal.muted; size: 12 }
                    ColumnLayout {
                        spacing: 1
                        Text { text: "知识调用热力图"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Text { text: "K1–K4 知识层 × 故障域 · 真实检索与引用统计（已脱敏 IP）"; color: pal.faint; font.pixelSize: 12 }
                    }
                    Item { Layout.fillWidth: true }
                    SelectField {
                        Layout.preferredWidth: 130
                        options: root.dayOptions
                        currentKey: root.st.kbHeatmapDays ? String(root.st.kbHeatmapDays) : "all"
                        onPicked: function(key) { app.load_kb_heatmap(key === "all" ? "" : key); }
                    }
                    Btn {
                        text: root.st.kbHeatmapLoading === true ? "加载中…" : "刷新热力图"
                        kind: "secondary"
                        small: true
                        enabled: root.st.kbHeatmapLoading !== true
                        onClicked: app.load_kb_heatmap(root.st.kbHeatmapDays || "")
                    }
                }
                EmptyState {
                    visible: root.hm === null
                    Layout.fillWidth: true
                    symbol: "activity"
                    title: "暂无热力图数据"
                    detail: "执行自检、代码诊断、知识检索或模型问答后会自动累积调用记录。"
                }
                RowLayout {
                    visible: root.hm !== null
                    Layout.fillWidth: true
                    spacing: 8
                    StatTile {
                        label: "检索请求"
                        value: String((root.hm && root.hm.totals && root.hm.totals.totalCalls) || 0)
                        sub: "命中 " + ((root.hm && root.hm.totals && root.hm.totals.totalHits) || 0) + " 次 · 命中率 " + ((root.hm && root.hm.totals && root.hm.totals.hitRate !== null && root.hm.totals.hitRate !== undefined) ? (root.hm.totals.hitRate + "%") : "—")
                    }
                    StatTile {
                        label: "真实文档引用"
                        value: String((root.hm && root.hm.totals && root.hm.totals.totalCitations) || 0)
                        sub: "不含未命中占位记录"
                    }
                    StatTile {
                        label: "覆盖条目"
                        value: String((root.hm && root.hm.totals && root.hm.totals.uniqueTargets) || 0)
                        sub: "活跃层 " + ((root.hm && root.hm.totals && root.hm.totals.activeLayers) || 0) + " / " + root.hmRows.length
                    }
                    StatTile {
                        label: "单格峰值"
                        value: String((root.hm && root.hm.totals && root.hm.totals.maxCellCalls) || 0)
                        sub: "颜色越深检索越密集"
                    }
                }
                ColumnLayout {
                    visible: root.hm !== null && root.hmRows.length > 0 && root.hmCols.length > 0
                    Layout.fillWidth: true
                    spacing: 2
                    Row {
                        Layout.fillWidth: true
                        spacing: 2
                        Text {
                            width: 112
                            height: 30
                            text: "知识层 \\ 故障域"
                            color: pal.faint
                            font.pixelSize: 11
                            font.weight: Font.DemiBold
                            verticalAlignment: Text.AlignVCenter
                        }
                        Repeater {
                            model: root.hmCols
                            delegate: Text {
                                required property var modelData
                                width: Math.max(46, (content.width - 112 - 12 - (root.hmCols.length + 1) * 2) / (root.hmCols.length + 1))
                                height: 30
                                text: modelData.label || modelData.id || ""
                                color: pal.muted
                                font.pixelSize: 11
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                                elide: Text.ElideRight
                            }
                        }
                        Text {
                            width: Math.max(46, (content.width - 112 - 12 - (root.hmCols.length + 1) * 2) / (root.hmCols.length + 1))
                            height: 30
                            text: "合计"
                            color: pal.muted
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                    }
                    Repeater {
                        model: root.hmRows
                        delegate: Row {
                            id: heatRow
                            required property var modelData
                            Layout.fillWidth: true
                            spacing: 2
                            Text {
                                width: 112
                                height: 38
                                text: modelData.shortLabel || modelData.label || modelData.id || ""
                                color: pal.text
                                font.pixelSize: 11
                                font.weight: Font.DemiBold
                                verticalAlignment: Text.AlignVCenter
                                wrapMode: Text.Wrap
                            }
                            Repeater {
                                model: root.hmCols
                                delegate: Rectangle {
                                    id: heatCellRect
                                    required property var modelData
                                    readonly property var cell: {
                                        var h = root.hm;
                                        return root.heatCell(heatRow.modelData.id, modelData.id);
                                    }
                                    width: Math.max(46, (content.width - 112 - 12 - (root.hmCols.length + 1) * 2) / (root.hmCols.length + 1))
                                    height: 38
                                    radius: 4
                                    color: "transparent"
                                    border.width: 1
                                    border.color: pal.line
                                    Rectangle {
                                        anchors.fill: parent
                                        radius: 4
                                        visible: heatCellRect.cell && heatCellRect.cell.calls > 0
                                        color: pal.accent
                                        opacity: heatCellRect.cell && heatCellRect.cell.calls > 0 ? Math.max(0.14, Number(heatCellRect.cell.intensity || 0) * 0.8) : 0
                                    }
                                    readonly property bool highHeat: !!(heatCellRect.cell && heatCellRect.cell.calls > 0 && Number(heatCellRect.cell.intensity || 0) >= 0.45)
                                    Column {
                                        anchors.centerIn: parent
                                        spacing: 0
                                        Text {
                                            anchors.horizontalCenter: parent.horizontalCenter
                                            text: heatCellRect.cell && heatCellRect.cell.calls ? String(heatCellRect.cell.calls) : "·"
                                            color: heatCellRect.highHeat ? pal.accentInk : pal.text
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                            font.weight: Font.DemiBold
                                        }
                                        Text {
                                            visible: heatCellRect.cell && heatCellRect.cell.calls > 0
                                            anchors.horizontalCenter: parent.horizontalCenter
                                            text: heatCellRect.cell && heatCellRect.cell.hitRate !== null && heatCellRect.cell.hitRate !== undefined ? (heatCellRect.cell.hitRate + "%") : ""
                                            color: heatCellRect.highHeat ? Qt.rgba(pal.accentInk.r, pal.accentInk.g, pal.accentInk.b, 0.78) : pal.muted
                                            font.pixelSize: 11
                                            font.family: "Consolas"
                                        }
                                    }
                                    MouseArea {
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            app.toast((heatRow.modelData.shortLabel || heatRow.modelData.id) + " × " + (heatCellRect.modelData.label || heatCellRect.modelData.id), root.heatTip(heatRow.modelData, heatCellRect.modelData), "info");
                                            var tops = (heatCellRect.cell && heatCellRect.cell.topCitations) || [];
                                            if (tops.length > 0) {
                                                var first = tops[0];
                                                app.kb_inspect_source(heatRow.modelData.id, first.targetTitle || first.title || first.targetId || heatCellRect.modelData.label || "");
                                            }
                                        }
                                    }
                                }
                            }
                            Rectangle {
                                width: Math.max(46, (content.width - 112 - 12 - (root.hmCols.length + 1) * 2) / (root.hmCols.length + 1))
                                height: 38
                                radius: 4
                                color: pal.panelAlt
                                Text {
                                    anchors.centerIn: parent
                                    text: {
                                        var ls = root.heatLayerSummary(modelData.id);
                                        return String(ls.calls || 0) + (ls.hitRate !== null && ls.hitRate !== undefined ? "\n" + ls.hitRate + "%" : "");
                                    }
                                    color: pal.muted
                                    font.pixelSize: 11
                                    font.family: "Consolas"
                                    horizontalAlignment: Text.AlignHCenter
                                }
                            }
                        }
                    }
                }
                RowLayout {
                    visible: root.hm !== null
                    Layout.fillWidth: true
                    spacing: 14
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.alignment: Qt.AlignTop
                        spacing: 4
                        Text { text: "高频引用条目（点击只读溯源）"; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold }
                        Repeater {
                            model: root.hm ? (root.hm.topItems || []).slice(0, 8) : []
                            delegate: Rectangle {
                                id: topItemRow
                                required property var modelData
                                readonly property string displayTitle: modelData.title || modelData.targetTitle || modelData.id || modelData.targetId || "—"
                                readonly property string pageStr: root.formatPages(modelData)
                                Layout.fillWidth: true
                                implicitHeight: topItemTxt.implicitHeight + 8
                                radius: 4
                                color: topItemMouse.containsMouse ? pal.panelAlt : "transparent"
                                Text {
                                    id: topItemTxt
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.verticalCenter: parent.verticalCenter
                                    anchors.leftMargin: 4
                                    anchors.rightMargin: 4
                                    text: "[" + (modelData.layer || "") + "] " + topItemRow.displayTitle + " · 引用 " + (modelData.calls || 0) + " 次" + (topItemRow.pageStr ? " · " + topItemRow.pageStr : "")
                                    color: pal.text
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                                MouseArea {
                                    id: topItemMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: app.kb_inspect_source(topItemRow.modelData.layer || "", topItemRow.displayTitle)
                                }
                            }
                        }
                        Text {
                            visible: !root.hm || (root.hm.topItems || []).length === 0
                            text: "暂无真实引用记录"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.alignment: Qt.AlignTop
                        spacing: 4
                        Text {
                            text: "最近引用溯源" + (root.hm ? "（最近 " + ((root.hm.recentCitations || []).length) + " 条）" : "")
                            color: pal.text
                            font.pixelSize: 13
                            font.weight: Font.DemiBold
                        }
                        Repeater {
                            model: root.hm ? (root.hm.recentCitations || []).slice(0, 10) : []
                            delegate: ColumnLayout {
                                required property var modelData
                                Layout.fillWidth: true
                                spacing: 1
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 5
                                    Pill { text: modelData.hit ? "命中" : "未命中"; tone: modelData.hit ? "ok" : "warn" }
                                    Pill { text: modelData.layer || ""; tone: "muted" }
                                    Text {
                                        Layout.fillWidth: true
                                        text: (modelData.targetTitle || modelData.targetId || "—") + (modelData.page ? " · p." + modelData.page : "")
                                        color: pal.text
                                        font.pixelSize: 12
                                        elide: Text.ElideRight
                                    }
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: (modelData.ts ? fmt.dateTime(modelData.ts) : "") + " · " + (modelData.domainLabel || modelData.domain || "") + " · 来源 " + (modelData.caller || "—") + (modelData.query ? " · 查询「" + String(modelData.query).slice(0, 50) + "」" : "")
                                    color: pal.faint
                                    font.pixelSize: 11
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                        Text {
                            visible: !root.hm || (root.hm.recentCitations || []).length === 0
                            text: "暂无真实调用；执行一次自检、代码诊断或知识检索后这里会出现引用溯源。"
                            color: pal.faint
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                    }
                }

                // 只读溯源详情抽屉（recordTelemetry=0，不计入热力图）
                Rectangle {
                    visible: root.sourceDetail !== null
                    Layout.fillWidth: true
                    implicitHeight: detailCol.implicitHeight + 16
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: detailCol
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.top: parent.top
                        anchors.margins: 8
                        spacing: 6
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Pill { visible: !!(root.sourceDetail && root.sourceDetail.layer); text: root.sourceDetail ? (root.sourceDetail.layer || "") : ""; tone: "accent" }
                            Text {
                                Layout.fillWidth: true
                                text: root.sourceDetail ? ("溯源详情：" + (root.sourceDetail.query || "") + "（只读查看，不计入统计）") : ""
                                color: pal.text
                                font.pixelSize: 12
                                font.weight: Font.DemiBold
                                elide: Text.ElideRight
                            }
                            Btn { text: "关闭"; kind: "ghost"; small: true; onClicked: app.kb_clear_source_detail() }
                        }
                        RowLayout {
                            visible: root.st.kbSourceLoading === true
                            spacing: 6
                            Spinner { size: 10; color: pal.accent }
                            Text { text: "正在读取对应知识条目…"; color: pal.muted; font.pixelSize: 12 }
                        }
                        Repeater {
                            model: root.sourceDetail ? (root.sourceDetail.items || []) : []
                            delegate: ColumnLayout {
                                required property var modelData
                                Layout.fillWidth: true
                                spacing: 2
                                Text {
                                    Layout.fillWidth: true
                                    text: "[" + (modelData.layer || "") + "] " + (modelData.title || modelData.id || "") + (modelData.page ? " · p." + modelData.page : "")
                                    color: pal.text
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                    wrapMode: Text.Wrap
                                }
                                Text {
                                    visible: (modelData.snippet || "").length > 0
                                    Layout.fillWidth: true
                                    text: modelData.snippet || ""
                                    color: pal.muted
                                    font.pixelSize: 11
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                        Text {
                            visible: root.st.kbSourceLoading !== true && root.sourceDetail !== null && (root.sourceDetail.items || []).length === 0
                            text: "当前条件下未找到匹配摘要。"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                    }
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
                    options: [["all", "全部"], ["auto", "可自动"], ["manual", "人工"], ["degraded", "已降级"], ["learned", "习得"]]
                    selection: root.st.kbSegment || "all"
                    onSelected: function(key) { app.set_ui("kbSegment", key); }
                }
                Item { Layout.fillWidth: true }
                Text { text: "共 " + root.cases.length + " 条案例"; color: pal.faint; font.pixelSize: 12; font.family: "Consolas" }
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
                                    text: modelData.component || "通用"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.family: "Consolas"
                                }
                                Item { Layout.fillWidth: true }
                                Pill { visible: modelData.degraded === true; text: "已降级"; tone: "fail" }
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
                                    color: parent.parent.rate > 0 ? pal.accentFg : pal.line
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                horizontalAlignment: Text.AlignRight
                                text: attempts > 0 ? (rate + "%") : "尚无运行记录"
                                color: pal.faint
                                font.pixelSize: 11
                                font.family: "Consolas"
                            }
                            Text {
                                visible: modelData.containsIp === true
                                Layout.fillWidth: true
                                text: "案例含 IP，展示时已脱敏，连接信息不会被采用"
                                color: pal.red
                                font.pixelSize: 11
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
                                        text: modelData.status === "success" ? "成功" : (modelData.status === "failed" ? "失败" : (modelData.status === "blocked" ? "已阻断" : (modelData.status || "")))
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
                                    font.pixelSize: 11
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
