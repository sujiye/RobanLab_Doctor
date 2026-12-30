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

    readonly property var k1Profiles: (catalog && catalog.K1 && Array.isArray(catalog.K1.robotProfiles)) ? catalog.K1.robotProfiles : []
    readonly property var k2Experiments: (catalog && catalog.K2 && Array.isArray(catalog.K2.experiments)) ? catalog.K2.experiments : []
    readonly property var k3Documents: (catalog && catalog.K3 && Array.isArray(catalog.K3.documents)) ? catalog.K3.documents : []
    readonly property int k4Count: (catalog && catalog.K4 && catalog.K4.casesCount !== undefined && catalog.K4.casesCount !== null) ? Number(catalog.K4.casesCount) : root.cases.length

    property string activeLayerTab: "k1"
    property string k3Filter: "all"
    property bool expandK3Docs: false
    property bool expandK4Cases: false

    readonly property var dayOptions: [
        { key: "all", label: "全部时间" }, { key: "7", label: "最近 7 天" },
        { key: "30", label: "最近 30 天" }, { key: "90", label: "最近 90 天" }
    ]

    function _srgbLin(c) {
        return c <= 0.03928 ? (c / 12.92) : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    function _colorLuma(c) {
        return 0.2126 * root._srgbLin(c.r) + 0.7152 * root._srgbLin(c.g) + 0.0722 * root._srgbLin(c.b);
    }
    function compositedLuma(bg, fg, alpha) {
        var r = bg.r * (1 - alpha) + fg.r * alpha;
        var g = bg.g * (1 - alpha) + fg.g * alpha;
        var b = bg.b * (1 - alpha) + fg.b * alpha;
        return 0.2126 * root._srgbLin(r) + 0.7152 * root._srgbLin(g) + 0.0722 * root._srgbLin(b);
    }
    function _contrastRatio(l1, l2) {
        var hi = Math.max(l1, l2);
        var lo = Math.min(l1, l2);
        return (hi + 0.05) / (lo + 0.05);
    }
    function heatCellInk(bg, fg, alpha) {
        if (alpha <= 0) return pal.text;
        var bgL = root.compositedLuma(bg, fg, alpha);
        var darkInk = Qt.color("#000000");
        var lightInk = Qt.color("#FFFFFF");
        return root._contrastRatio(bgL, 0.0) >= root._contrastRatio(bgL, 1.0)
            ? darkInk : lightInk;
    }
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
    function sourceKindLabel(kind) {
        if (kind === "official_manual") return "官方手册";
        if (kind === "official_index") return "官方速查索引";
        if (kind === "source_digest") return "源码摘要";
        if (kind === "project_design") return "项目设计";
        return "文档资料";
    }
    function reviewStatusLabel(stVal) {
        if (stVal === "verified_with_lab_unit") return "实机已核对";
        if (stVal === "needs_hardware_spot_check") return "待实机复核";
        if (stVal === "unverified_fallback") return "通用兜底档案";
        if (stVal === "pending_lab_verification") return "待实机复核";
        return "已建档";
    }
    function reviewStatusTone(stVal) {
        if (stVal === "verified_with_lab_unit") return "ok";
        if (stVal === "needs_hardware_spot_check" || stVal === "pending_lab_verification") return "warn";
        if (stVal === "unverified_fallback") return "muted";
        return "blue";
    }
    function filteredK3Docs() {
        var f = root.k3Filter || "all";
        if (f === "all") return root.k3Documents;
        return root.k3Documents.filter(function(d) { return d && d.sourceKind === f; });
    }
    function visibleK3Docs() {
        var list = root.filteredK3Docs();
        return root.expandK3Docs ? list : list.slice(0, 8);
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
        if (cell.citations) txt += " · 引用 " + cell.citations + " 条";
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
            if (seg === "auto" && (item.autoRepairable !== true || item.degraded === true)) continue;
            if (seg === "manual" && item.autoRepairable === true) continue;
            if (seg === "degraded" && item.degraded !== true) continue;
            if (seg === "learned" && item.source === "seed") continue;
            out.push(item);
        }
        return out;
    }
    function visibleCases() {
        var list = root.filteredCases();
        if (root.expandK4Cases || String(root.st.kbQuery || "").trim().length > 0) return list;
        return list.slice(0, 5);
    }
    function eventLabel(kind) {
        if (kind === "repair-attempt") return "修复尝试";
        if (kind === "recurrence") return "短时间内再次出现";
        if (kind === "learn") return "经验更新";
        return kind || "事件";
    }

    // 知识条目摘要弹窗（点击任意 K1/K2/K3 条目或热力图引用即弹出，不再沉在页面底部）
    Popup {
        id: sourceDetailPopup
        parent: Overlay.overlay
        anchors.centerIn: parent
        width: Math.min(760, parent ? parent.width - 48 : 700)
        height: Math.min(540, parent ? parent.height - 48 : 480)
        visible: root.sourceDetail !== null
        modal: true
        focus: true
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        padding: 16
        onClosed: Qt.callLater(function() { if (root.sourceDetail !== null) app.kb_clear_source_detail(); })
        background: Rectangle {
            color: pal.panel
            radius: 12
            border.width: 1
            border.color: pal.lineStrong
        }
        contentItem: ColumnLayout {
            spacing: 10
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Pill {
                    visible: !!(root.sourceDetail && root.sourceDetail.layer)
                    text: root.sourceDetail ? (root.sourceDetail.layer || "") : ""
                    tone: "accent"
                }
                Text {
                    Layout.fillWidth: true
                    text: root.sourceDetail ? ("条目摘要：" + (root.sourceDetail.query || "")) : ""
                    color: pal.text
                    font.pixelSize: 15
                    font.weight: Font.Bold
                    elide: Text.ElideRight
                }
                Btn { text: "关闭"; iconName: "xmark"; kind: "ghost"; small: true; onClicked: app.kb_clear_source_detail() }
            }
            Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }
            RowLayout {
                visible: root.st.kbSourceLoading === true
                Layout.fillWidth: true
                spacing: 8
                Spinner { size: 12; color: pal.accent }
                Text { text: "正在读取对应知识条目…"; color: pal.muted; font.pixelSize: 13 }
            }
            ScrollView {
                visible: root.st.kbSourceLoading !== true
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                contentWidth: availableWidth
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                ColumnLayout {
                    width: parent.width - 8
                    spacing: 10
                    Callout {
                        visible: !!(root.sourceDetail && (root.sourceDetail.error || "").length > 0)
                        Layout.fillWidth: true
                        tone: "fail"
                        symbol: "exclamationmark.triangle"
                        text: "详情读取失败：" + (root.sourceDetail ? (root.sourceDetail.error || "") : "")
                    }
                    Repeater {
                        model: root.sourceDetail ? (root.sourceDetail.items || []) : []
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: sdCol.implicitHeight + 16
                            radius: 8
                            color: pal.panelAlt
                            border.width: 1
                            border.color: pal.line
                            ColumnLayout {
                                id: sdCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 8
                                spacing: 4
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Pill { text: modelData.layer || ""; tone: modelData.isPrimary ? "accent" : "muted" }
                                    Text {
                                        Layout.fillWidth: true
                                        text: (modelData.title || modelData.id || "") + (modelData.page ? " · p." + modelData.page : "")
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                }
                                Text {
                                    visible: (modelData.snippet || "").length > 0
                                    Layout.fillWidth: true
                                    text: modelData.snippet || ""
                                    color: pal.muted
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                    }
                    SectionTitle {
                        visible: !!(root.sourceDetail && (root.sourceDetail.relatedItems || []).length > 0)
                        symbol: "book"
                        text: "相关资料"
                    }
                    Repeater {
                        model: root.sourceDetail ? (root.sourceDetail.relatedItems || []) : []
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: relCol.implicitHeight + 16
                            radius: 8
                            color: pal.panel
                            border.width: 1
                            border.color: pal.line
                            ColumnLayout {
                                id: relCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 8
                                spacing: 4
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Pill { text: modelData.layer || ""; tone: "muted" }
                                    Text {
                                        Layout.fillWidth: true
                                        text: (modelData.title || modelData.id || "") + (modelData.page ? " · p." + modelData.page : "")
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                }
                                Text {
                                    visible: (modelData.snippet || "").length > 0
                                    Layout.fillWidth: true
                                    text: modelData.snippet || ""
                                    color: pal.muted
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                    }
                    EmptyState {
                        visible: root.st.kbSourceLoading !== true && root.sourceDetail !== null
                                 && (root.sourceDetail.error || "").length === 0
                                 && (root.sourceDetail.items || []).length === 0
                                 && (root.sourceDetail.relatedItems || []).length === 0
                        Layout.fillWidth: true
                        symbol: "doc.text"
                        title: "未找到匹配摘要"
                        detail: "请尝试在跨层知识检索中输入更具体的关键词。"
                    }
                }
            }
        }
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
                desc: "集中浏览与检索 Roban 机型档案、课程实验资料、官方手册源码与历史排障案例。"
                Row {
                    spacing: 6
                    Btn { text: "刷新"; kind: "secondary"; small: true; onClicked: app.refresh_kb_payload() }
                }
            }

            // 跨层检索（/api/knowledge/search）
            PanelBox {
                visible: root.kb !== null || root.catalog !== null
                Layout.fillWidth: true
                spacing: 8
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "magnifyingglass"; color: pal.muted; size: 12 }
                    ColumnLayout {
                        spacing: 1
                        Text { text: "跨层知识检索"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Text { text: "一次检索覆盖 K1 设备档案、K2 课程实验、K3 官方手册与源码、K4 历史案例"; color: pal.faint; font.pixelSize: 12 }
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
                    text: root.searchResult ? ("查询「" + (root.searchResult.query || root.st.kbSearchQuery || "") + "」 · 共找到 " + root.searchHits().length + " 条相关结果") : ""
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

            // 四层领域知识分类标签页浏览（K1 / K2 / K3 / K4）
            PanelBox {
                visible: root.kb !== null || root.catalog !== null || root.st.kbCatalogLoading === true || (root.st.kbCatalogError || "").length > 0
                Layout.fillWidth: true
                spacing: 10

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "book"; color: pal.muted; size: 12 }
                    Text { text: "四层知识目录浏览"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                    Item { Layout.fillWidth: true }
                    Text {
                        visible: root.catalog !== null && root.catalog.K1 !== undefined
                        text: "ROS 节点 " + ((root.catalog && root.catalog.K1 && root.catalog.K1.rosNodesCount) || 0)
                              + " · 接口 " + ((root.catalog && root.catalog.K1 && root.catalog.K1.interfaceCount) || 0)
                        color: pal.faint
                        font.pixelSize: 12
                    }
                }

                Callout {
                    visible: (root.st.kbCatalogError || "").length > 0 && root.catalog === null
                    Layout.fillWidth: true
                    tone: "fail"
                    symbol: "exclamationmark.triangle"
                    text: "目录加载失败：" + (root.st.kbCatalogError || "")
                }

                Flow {
                    Layout.fillWidth: true
                    spacing: 6
                    Repeater {
                        model: [
                            { id: "k1", label: "K1 设备档案", count: root.k1Profiles.length },
                            { id: "k2", label: "K2 课程实验", count: root.k2Experiments.length },
                            { id: "k3", label: "K3 官方手册与源码", count: root.k3Documents.length },
                            { id: "k4", label: "K4 故障案例", count: root.k4Count }
                        ]
                        delegate: Btn {
                            required property var modelData
                            text: modelData.label + " (" + modelData.count + ")"
                            kind: root.activeLayerTab === modelData.id ? "primary" : "secondary"
                            small: true
                            onClicked: {
                                root.activeLayerTab = modelData.id;
                                if (root.sourceDetail !== null) app.kb_clear_source_detail();
                            }
                        }
                    }
                }

                // -------- K1 设备档案 --------
                ColumnLayout {
                    visible: root.activeLayerTab === "k1"
                    Layout.fillWidth: true
                    spacing: 6
                    RowLayout {
                        visible: root.st.kbCatalogLoading === true && root.k1Profiles.length === 0
                        spacing: 6
                        Spinner { size: 10; color: pal.accent }
                        Text { text: "正在加载设备档案…"; color: pal.muted; font.pixelSize: 13 }
                    }
                    EmptyState {
                        visible: root.k1Profiles.length === 0 && root.st.kbCatalogLoading !== true && (root.st.kbCatalogError || "").length === 0
                        Layout.fillWidth: true
                        symbol: "cpu"
                        title: "暂无设备档案数据"
                        detail: "连接本地服务后将自动加载 Roban 各代机型规格档案。"
                    }
                    Repeater {
                        model: root.k1Profiles
                        delegate: Rectangle {
                            id: k1Row
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: k1Col.implicitHeight + 16
                            radius: 8
                            color: k1Mouse.containsMouse ? pal.panelAlt : pal.panel
                            border.width: 1
                            border.color: pal.line
                            ColumnLayout {
                                id: k1Col
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 8
                                spacing: 4
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Text {
                                        text: k1Row.modelData.robotModel || k1Row.modelData.profileId || "Roban 机型"
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.weight: Font.DemiBold
                                    }
                                    Pill {
                                        text: root.reviewStatusLabel(k1Row.modelData.reviewStatus)
                                        tone: root.reviewStatusTone(k1Row.modelData.reviewStatus)
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "点击查看详情"; color: pal.faint; font.pixelSize: 11 }
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: "系统：" + (k1Row.modelData.os || "—")
                                          + " · ROS：" + (k1Row.modelData.rosDistro || "—")
                                          + " · 默认 Python：" + (k1Row.modelData.preferredPython || "—")
                                    color: pal.muted
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                            }
                            MouseArea {
                                id: k1Mouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: app.kb_inspect_source("K1", k1Row.modelData.robotModel || k1Row.modelData.profileId || "", k1Row.modelData.profileId || "")
                            }
                        }
                    }
                }

                // -------- K2 课程实验 --------
                ColumnLayout {
                    visible: root.activeLayerTab === "k2"
                    Layout.fillWidth: true
                    spacing: 6
                    RowLayout {
                        visible: root.st.kbCatalogLoading === true && root.k2Experiments.length === 0
                        spacing: 6
                        Spinner { size: 10; color: pal.accent }
                        Text { text: "正在加载课程实验清单…"; color: pal.muted; font.pixelSize: 13 }
                    }
                    EmptyState {
                        visible: root.k2Experiments.length === 0 && root.st.kbCatalogLoading !== true && (root.st.kbCatalogError || "").length === 0
                        Layout.fillWidth: true
                        symbol: "book"
                        title: "暂无课程实验档案"
                        detail: "连接本地服务后将自动加载课程实验清单。"
                    }
                    Repeater {
                        model: root.k2Experiments
                        delegate: Rectangle {
                            id: k2Row
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: k2Col.implicitHeight + 16
                            radius: 8
                            color: k2Mouse.containsMouse ? pal.panelAlt : pal.panel
                            border.width: 1
                            border.color: pal.line
                            ColumnLayout {
                                id: k2Col
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 8
                                spacing: 4
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Text {
                                        Layout.fillWidth: true
                                        text: k2Row.modelData.name || k2Row.modelData.id || ""
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Pill {
                                        visible: Array.isArray(k2Row.modelData.courseWeeks) && k2Row.modelData.courseWeeks.length > 0
                                        text: Array.isArray(k2Row.modelData.courseWeeks) ? k2Row.modelData.courseWeeks.join(" / ") : ""
                                        tone: "muted"
                                    }
                                    Pill {
                                        text: k2Row.modelData.mode === "hardware" ? "实机实验" : "仿真实验"
                                        tone: k2Row.modelData.mode === "hardware" ? "blue" : "violet"
                                    }
                                }
                                Text {
                                    visible: (k2Row.modelData.summary || "").length > 0
                                    Layout.fillWidth: true
                                    text: k2Row.modelData.summary || ""
                                    color: pal.muted
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                                Text {
                                    visible: Array.isArray(k2Row.modelData.relatedPackages) && k2Row.modelData.relatedPackages.length > 0
                                    Layout.fillWidth: true
                                    text: "关联包：" + (Array.isArray(k2Row.modelData.relatedPackages) ? k2Row.modelData.relatedPackages.join("、") : "")
                                    color: pal.faint
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                }
                            }
                            MouseArea {
                                id: k2Mouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: app.kb_inspect_source("K2", k2Row.modelData.name || k2Row.modelData.id || "", k2Row.modelData.id || "")
                            }
                        }
                    }
                }

                // -------- K3 官方手册与源码 --------
                ColumnLayout {
                    visible: root.activeLayerTab === "k3"
                    Layout.fillWidth: true
                    spacing: 8
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        SegmentChips {
                            options: [
                                ["all", "全部"],
                                ["official_manual", "官方手册"],
                                ["official_index", "官方速查索引"],
                                ["source_digest", "源码摘要"],
                                ["project_design", "项目设计"]
                            ]
                            selection: root.k3Filter
                            onSelected: function(key) { root.k3Filter = key; root.expandK3Docs = false; }
                        }
                        Item { Layout.fillWidth: true }
                        Text {
                            text: "共 " + root.filteredK3Docs().length + " 份文档 · 点击条目查看摘要"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                    }
                    RowLayout {
                        visible: root.st.kbCatalogLoading === true && root.k3Documents.length === 0
                        spacing: 6
                        Spinner { size: 10; color: pal.accent }
                        Text { text: "正在加载文档目录…"; color: pal.muted; font.pixelSize: 13 }
                    }
                    EmptyState {
                        visible: root.filteredK3Docs().length === 0 && root.st.kbCatalogLoading !== true && (root.st.kbCatalogError || "").length === 0
                        Layout.fillWidth: true
                        symbol: "doc.text"
                        title: "该分类下暂无文档"
                        detail: "可切换上方分类或点击刷新重新加载目录。"
                    }
                    Repeater {
                        model: root.visibleK3Docs()
                        delegate: Rectangle {
                            id: k3Row
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: k3Inner.implicitHeight + 14
                            radius: 7
                            color: k3Mouse.containsMouse ? pal.panelAlt : pal.panel
                            border.width: 1
                            border.color: pal.line
                            RowLayout {
                                id: k3Inner
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 10
                                anchors.rightMargin: 10
                                spacing: 8
                                Pill {
                                    text: root.sourceKindLabel(k3Row.modelData.sourceKind)
                                    tone: k3Row.modelData.sourceKind === "official_manual" ? "blue"
                                          : (k3Row.modelData.sourceKind === "official_index" ? "ok"
                                          : (k3Row.modelData.sourceKind === "source_digest" ? "violet" : "muted"))
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: k3Row.modelData.title || k3Row.modelData.doc || ""
                                    color: pal.text
                                    font.pixelSize: 13
                                    font.weight: Font.Medium
                                    elide: Text.ElideRight
                                }
                                Text {
                                    visible: Number(k3Row.modelData.pages || 0) > 0
                                    text: String(k3Row.modelData.pages) + " 页"
                                    color: pal.muted
                                    font.pixelSize: 12
                                }
                            }
                            MouseArea {
                                id: k3Mouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: app.kb_inspect_source("K3", k3Row.modelData.title || k3Row.modelData.doc || "", k3Row.modelData.doc || "")
                            }
                        }
                    }
                    Btn {
                        visible: root.filteredK3Docs().length > 8
                        text: root.expandK3Docs ? "收起文档列表" : ("展开全部 " + root.filteredK3Docs().length + " 份文档")
                        kind: "secondary"
                        small: true
                        onClicked: root.expandK3Docs = !root.expandK3Docs
                    }
                }

                // -------- K4 故障案例（紧凑列表 + 筛选 + 默认展开前 5 条） --------
                ColumnLayout {
                    visible: root.activeLayerTab === "k4"
                    Layout.fillWidth: true
                    spacing: 8

                    Callout {
                        visible: (root.st.kbError || "").length > 0 && root.kb === null
                        Layout.fillWidth: true
                        tone: "fail"
                        symbol: "exclamationmark.triangle"
                        text: "案例库加载失败：" + (root.st.kbError || "")
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        SearchBox {
                            Layout.preferredWidth: 280
                            Layout.maximumWidth: 320
                            placeholder: "搜索案例、组件、检查项…"
                            text: root.st.kbQuery || ""
                            onEdited: function(t) { app.set_ui("kbQuery", t); }
                        }
                        SegmentChips {
                            options: [["all", "全部"], ["auto", "可自动"], ["manual", "人工"], ["degraded", "暂停自动"], ["learned", "习得"]]
                            selection: root.st.kbSegment || "all"
                            onSelected: function(key) { app.set_ui("kbSegment", key); }
                        }
                        Item { Layout.fillWidth: true }
                        Text {
                            text: "匹配 " + root.filteredCases().length + " / " + root.cases.length + " 条"
                            color: pal.faint
                            font.pixelSize: 12
                            font.family: "Consolas"
                        }
                    }

                    RowLayout {
                        visible: root.st.kbLoading === true && root.cases.length === 0
                        spacing: 6
                        Spinner { size: 10; color: pal.accent }
                        Text { text: "正在加载故障案例…"; color: pal.muted; font.pixelSize: 13 }
                    }
                    EmptyState {
                        visible: root.filteredCases().length === 0 && root.st.kbLoading !== true && (root.st.kbError || "").length === 0
                        Layout.fillWidth: true
                        symbol: "magnifyingglass"
                        title: "没有匹配的案例"
                        detail: "换一个关键词，或切换筛选条件。"
                    }

                    Repeater {
                        model: root.visibleCases()
                        delegate: Rectangle {
                            id: k4Row
                            required property var modelData
                            readonly property int attempts: (modelData.stats && modelData.stats.attempts) || 0
                            readonly property int successes: (modelData.stats && modelData.stats.successes) || 0
                            readonly property int rate: attempts > 0 ? Math.floor(successes / attempts * 100) : 0
                            Layout.fillWidth: true
                            implicitHeight: k4Inner.implicitHeight + 16
                            radius: 8
                            color: k4Mouse.containsMouse ? pal.panelAlt : pal.panel
                            border.width: 1
                            border.color: pal.line
                            RowLayout {
                                id: k4Inner
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 10
                                anchors.rightMargin: 10
                                spacing: 10
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 2
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 6
                                        Pill { text: k4Row.modelData.component || "通用"; tone: "muted" }
                                        Text {
                                            Layout.fillWidth: true
                                            text: k4Row.modelData.title || ""
                                            color: pal.text
                                            font.pixelSize: 13
                                            font.weight: Font.DemiBold
                                            elide: Text.ElideRight
                                        }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: (k4Row.modelData.source === "seed" ? "预置案例" : "现场习得")
                                              + " · " + (k4Row.attempts > 0 ? ("历史成功 " + k4Row.successes + "/" + k4Row.attempts + " (" + k4Row.rate + "%)") : "尚无运行记录")
                                              + ((k4Row.modelData.recurrences || 0) > 0 ? (" · 复发 " + k4Row.modelData.recurrences + " 次") : "")
                                        color: pal.faint
                                        font.pixelSize: 11
                                        elide: Text.ElideRight
                                    }
                                }
                                Pill {
                                    visible: k4Row.modelData.degraded === true
                                    text: "暂停自动采用"
                                    tone: "fail"
                                }
                                Pill {
                                    visible: k4Row.modelData.degraded !== true
                                    text: k4Row.modelData.autoRepairable === true ? "可自动" : "人工处理"
                                    tone: k4Row.modelData.autoRepairable === true ? "accent" : "blue"
                                }
                            }
                            MouseArea {
                                id: k4Mouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: app.open_case(k4Row.modelData)
                            }
                        }
                    }

                    Btn {
                        visible: root.filteredCases().length > 5 && String(root.st.kbQuery || "").trim().length === 0
                        text: root.expandK4Cases ? "收起案例列表" : ("展开全部 " + root.filteredCases().length + " 条案例")
                        kind: "secondary"
                        small: true
                        onClicked: root.expandK4Cases = !root.expandK4Cases
                    }
                }
            }

            // 知识调用热力图（/api/knowledge/heatmap）
            PanelBox {
                visible: root.kb !== null || root.hm !== null || root.st.kbHeatmapLoading === true || (root.st.kbHeatmapError || "").length > 0
                Layout.fillWidth: true
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "activity"; color: pal.muted; size: 12 }
                    ColumnLayout {
                        spacing: 1
                        Text { text: "知识调用热力图"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Text { text: "K1–K4 知识层 × 故障域 · 真实检索与文档引用统计"; color: pal.faint; font.pixelSize: 12 }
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
                Callout {
                    visible: (root.st.kbHeatmapError || "").length > 0 && root.hm === null
                    Layout.fillWidth: true
                    tone: "fail"
                    symbol: "exclamationmark.triangle"
                    text: "热力图加载失败：" + (root.st.kbHeatmapError || "")
                }
                EmptyState {
                    visible: root.hm === null && root.st.kbHeatmapLoading !== true && (root.st.kbHeatmapError || "").length === 0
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
                        sub: "累计引用次数"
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
                    id: heatMatrixCol
                    visible: root.hm !== null && root.hmRows.length > 0 && root.hmCols.length > 0
                    Layout.fillWidth: true
                    spacing: 2
                    readonly property real cellW: Math.max(46, Math.floor((heatMatrixCol.width - 112 - (root.hmCols.length + 1) * 2) / (root.hmCols.length + 1)))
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
                            delegate: Item {
                                id: hmColHdr
                                required property var modelData
                                width: heatMatrixCol.cellW
                                height: 30
                                Text {
                                    anchors.fill: parent
                                    text: hmColHdr.modelData.label || hmColHdr.modelData.id || ""
                                    color: pal.muted
                                    font.pixelSize: 11
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                    elide: Text.ElideRight
                                }
                                MouseArea {
                                    id: hmColMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                }
                                ToolTip.visible: hmColMouse.containsMouse && (hmColHdr.modelData.label || "").length > 0
                                ToolTip.text: hmColHdr.modelData.label || hmColHdr.modelData.id || ""
                            }
                        }
                        Text {
                            width: heatMatrixCol.cellW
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
                                    readonly property real cellAlpha: (heatCellRect.cell && heatCellRect.cell.calls > 0) ? Math.max(0.14, Number(heatCellRect.cell.intensity || 0) * 0.8) : 0
                                    readonly property color cellFg: root.heatCellInk(pal.panel, pal.accent, heatCellRect.cellAlpha)
                                    width: heatMatrixCol.cellW
                                    height: 38
                                    radius: 4
                                    color: "transparent"
                                    border.width: 1
                                    border.color: pal.line
                                    Rectangle {
                                        anchors.fill: parent
                                        radius: 4
                                        visible: heatCellRect.cellAlpha > 0
                                        color: pal.accent
                                        opacity: heatCellRect.cellAlpha
                                    }
                                    Column {
                                        anchors.centerIn: parent
                                        spacing: 0
                                        Text {
                                            anchors.horizontalCenter: parent.horizontalCenter
                                            text: heatCellRect.cell && heatCellRect.cell.calls ? String(heatCellRect.cell.calls) : "·"
                                            color: heatCellRect.cellFg
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                            font.weight: Font.DemiBold
                                        }
                                        Text {
                                            visible: heatCellRect.cell && heatCellRect.cell.calls > 0
                                            anchors.horizontalCenter: parent.horizontalCenter
                                            text: heatCellRect.cell && heatCellRect.cell.hitRate !== null && heatCellRect.cell.hitRate !== undefined ? (heatCellRect.cell.hitRate + "%") : ""
                                            color: heatCellRect.cellFg
                                            font.pixelSize: 11
                                            font.family: "Consolas"
                                        }
                                    }
                                    MouseArea {
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            var tops = (heatCellRect.cell && heatCellRect.cell.topCitations) || [];
                                            if (tops.length > 0) {
                                                var first = tops[0];
                                                app.kb_inspect_source(
                                                    heatRow.modelData.id,
                                                    first.targetTitle || first.title || first.targetId || heatCellRect.modelData.label || "",
                                                    first.targetId || first.id || ""
                                                );
                                            }
                                            app.toast(
                                                (heatRow.modelData.shortLabel || heatRow.modelData.id) + " × " + (heatCellRect.modelData.label || heatCellRect.modelData.id),
                                                root.heatTip(heatRow.modelData, heatCellRect.modelData),
                                                "info"
                                            );
                                        }
                                    }
                                }
                            }
                            Rectangle {
                                width: heatMatrixCol.cellW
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
                        Text { text: "高频引用条目（点击查看摘要）"; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold }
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
                                    onClicked: app.kb_inspect_source(
                                        topItemRow.modelData.layer || "",
                                        topItemRow.displayTitle,
                                        topItemRow.modelData.id || topItemRow.modelData.targetId || ""
                                    )
                                }
                            }
                        }
                        Text {
                            visible: !root.hm || (root.hm.topItems || []).length === 0
                            text: "暂无引用记录"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.alignment: Qt.AlignTop
                        spacing: 4
                        Text {
                            text: "最近引用记录" + (root.hm ? "（最近 " + ((root.hm.recentCitations || []).length) + " 条）" : "")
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
                                    text: (modelData.ts ? fmt.dateTime(modelData.ts) : "") + " · " + (modelData.domainLabel || modelData.domain || "") + (modelData.query ? " · 「" + String(modelData.query).slice(0, 50) + "」" : "")
                                    color: pal.faint
                                    font.pixelSize: 11
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                        Text {
                            visible: !root.hm || (root.hm.recentCitations || []).length === 0
                            text: "执行自检、代码诊断或知识检索后这里会出现引用记录。"
                            color: pal.faint
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }

            // loading / error / empty（不再因单接口失败永久转圈）
            PanelBox {
                visible: root.kb === null && root.catalog === null && root.hm === null
                Layout.fillWidth: true
                spacing: 8
                RowLayout {
                    visible: root.st.kbLoading === true || root.st.kbCatalogLoading === true
                    spacing: 6
                    Spinner { size: 10; color: pal.accent }
                    Text { text: "正在加载知识库…"; color: pal.muted; font.pixelSize: 13 }
                }
                EmptyState {
                    visible: root.st.kbLoading !== true && root.st.kbCatalogLoading !== true
                    Layout.fillWidth: true
                    symbol: "book"
                    title: (root.st.kbError || root.st.kbCatalogError) ? "知识库加载失败" : "知识库暂未加载"
                    detail: (root.st.kbError || root.st.kbCatalogError)
                            ? String(root.st.kbError || root.st.kbCatalogError)
                            : "请确认本地客户端服务已启动，然后点击上方刷新。"
                }
            }

            // events panel
            PanelBox {
                visible: root.kb !== null && root.events.length > 0
                Layout.fillWidth: true
                spacing: 8
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "terminal"; color: pal.muted; size: 12 }
                    ColumnLayout {
                        spacing: 1
                        Text { text: "修复历史记录"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Text { text: "记录每次修复尝试与经验更新结果"; color: pal.faint; font.pixelSize: 12 }
                    }
                    Item { Layout.fillWidth: true }
                    Pill { text: "最近 " + Math.min(12, root.events.length) + " 条"; tone: "muted" }
                }
                ColumnLayout {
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
