import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var kb: st.kb || null
    readonly property var cases: kb ? L.list(kb.cases) : []
    readonly property var events: kb ? L.list(kb.events) : []
    readonly property var hm: st.kbHeatmap || null
    readonly property var catalog: st.kbCatalog || null
    readonly property var hmRows: hm ? L.list(hm.axes ? hm.axes.rows : null) : []
    readonly property var hmCols: hm ? L.list(hm.axes ? hm.axes.cols : null) : []
    readonly property var searchResult: st.kbSearchResult || null
    readonly property string viewMode: String(st.kbViewMode || "browse")
    readonly property var activeItem: st.kbItem || null
    readonly property var activeSelection: st.kbItemSelection || null

    // 课程视图过滤：仅保留真实机型档案与课程官方资料
    readonly property var k1Profiles: {
        var raw = L.list(catalog && catalog.K1 ? catalog.K1.robotProfiles : null);
        return raw.filter(function(p) { return p && String(p.profileId || "") !== "roban_unknown"; });
    }
    readonly property var k1RosNodes: L.list(catalog && catalog.K1 ? catalog.K1.rosNodes : null)
    readonly property var k1Interfaces: L.list(catalog && catalog.K1 ? catalog.K1.interfaces : null)
    readonly property var k2Experiments: L.list(catalog && catalog.K2 ? catalog.K2.experiments : null)
    readonly property var k3Documents: {
        var raw = L.list(catalog && catalog.K3 ? catalog.K3.documents : null);
        return raw.filter(function(d) { return d && String(d.sourceKind || "") !== "project_design"; });
    }
    readonly property int k4Count: (catalog && catalog.K4 && catalog.K4.casesCount !== undefined && catalog.K4.casesCount !== null)
        ? Number(catalog.K4.casesCount) : root.cases.length

    property string activeLayerTab: "k3"
    property string k1SubFilter: "all"
    property string k3Filter: "all"
    property bool narrowShowReader: false
    property bool expandTopItems: false
    property bool expandRecentCitations: false
    property bool expandRepairEvents: false
    property var activeHeatCell: null
    property var activeCitedPages: []

    readonly property bool isNarrow: root.width < 920

    readonly property var dayOptions: [
        { key: "all", label: "全部时间" },
        { key: "7", label: "最近 7 天" },
        { key: "30", label: "最近 30 天" },
        { key: "90", label: "最近 90 天" }
    ]

    function _srgbLin(c) {
        return c <= 0.03928 ? (c / 12.92) : Math.pow((c + 0.055) / 1.055, 2.4);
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
        return root._contrastRatio(bgL, 0.0) >= root._contrastRatio(bgL, 1.0)
            ? Qt.color("#000000") : Qt.color("#FFFFFF");
    }
    function formatPages(item) {
        if (!item) return "";
        var pages = L.list(item.pages);
        if (pages.length > 0) return "p." + pages.slice(0, 4).join(", ");
        if (item.page !== undefined && item.page !== null && String(item.page) !== "") return "p." + item.page;
        return "";
    }
    function sourceKindLabel(kind) {
        if (kind === "official_manual") return "官方手册";
        if (kind === "official_index") return "速查索引";
        if (kind === "source_digest") return "源码摘要";
        return "课程资料";
    }
    function filteredK3Docs() {
        var f = root.k3Filter || "all";
        if (f === "all") return root.k3Documents;
        return root.k3Documents.filter(function(d) { return d && d.sourceKind === f; });
    }
    function filteredCases() {
        var query = String(root.st.kbQuery || "").trim().toLowerCase();
        var seg = root.st.kbSegment || "all";
        var out = [];
        for (var i = 0; i < root.cases.length; i++) {
            var item = root.cases[i];
            if (!item) continue;
            if (query.length > 0) {
                var hay = [item.title, item.component, item.id, item.notes].filter(function(x) { return x !== null && x !== undefined; }).join(" ");
                hay += " " + L.list(item.checkIds).join(" ");
                hay += " " + L.list(item.caveats).join(" ");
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
    function k1DirectoryItems() {
        var f = root.k1SubFilter || "all";
        var out = [];
        if (f === "all" || f === "profile") {
            for (var i = 0; i < root.k1Profiles.length; i++) {
                var p = root.k1Profiles[i];
                out.push({
                    layer: "K1",
                    id: String(p.profileId || ""),
                    sourceKind: "robot_profile",
                    tag: "机型档案",
                    tagTone: "blue",
                    title: String(p.robotModel || p.profileId || ""),
                    sub: (p.os || "—") + " · ROS " + (p.rosDistro || "—")
                });
            }
            out.push({
                layer: "K1",
                id: "bodyhub_state_machine",
                sourceKind: "state_machine",
                tag: "状态机",
                tagTone: "violet",
                title: "BodyHub 10 态状态机",
                sub: "状态码枚举、stop/reset 流转与安全前置条件"
            });
            out.push({
                layer: "K1",
                id: "official_baseline",
                sourceKind: "official_baseline",
                tag: "官方基线",
                tagTone: "ok",
                title: "Roban 官方硬件与开机基线",
                sub: "版本判据、开机加锁、零点与硬件规格"
            });
        }
        if (f === "all" || f === "node") {
            for (var j = 0; j < root.k1RosNodes.length; j++) {
                var n = root.k1RosNodes[j];
                out.push({
                    layer: "K1",
                    id: String(n.id || ("ros-node:" + (n.node || ""))),
                    sourceKind: "topics_services",
                    tag: "ROS 节点",
                    tagTone: "muted",
                    title: String(n.node || ""),
                    sub: "话题 " + (n.publicationsCount || 0) + " · 服务 " + (n.servicesCount || 0)
                });
            }
        }
        if (f === "all" || f === "interface") {
            for (var k = 0; k < root.k1Interfaces.length; k++) {
                var inf = root.k1Interfaces[k];
                var rl = String(inf.riskLevel || "");
                out.push({
                    layer: "K1",
                    id: String(inf.id || inf.name || ""),
                    sourceKind: "robot_interface",
                    tag: rl || "接口",
                    tagTone: rl.indexOf("R3") === 0 ? "fail" : (rl === "R2" ? "warn" : (rl === "R1" ? "blue" : "ok")),
                    title: String(inf.name || ""),
                    sub: String(inf.note || inf.type || "")
                });
            }
        }
        return out;
    }
    function groupedSearchHits() {
        var res = root.searchResult;
        if (!res || !res.layers) return [];
        var order = [
            { key: "K3", label: "K3 官方手册与源码" },
            { key: "K2", label: "K2 课程实验" },
            { key: "K1", label: "K1 设备与接口" },
            { key: "K4", label: "K4 故障案例" }
        ];
        var groups = [];
        for (var i = 0; i < order.length; i++) {
            var lay = order[i].key;
            var rawList = L.list(res.layers[lay]);
            var items = [];
            for (var j = 0; j < rawList.length; j++) {
                var it = rawList[j] || {};
                if (lay === "K3" && String(it.sourceKind || "") === "project_design") continue;
                if (lay === "K1" && String(it.id || "") === "roban_unknown") continue;
                items.push({
                    layer: lay,
                    id: String(it.doc || it.id || ""),
                    sourceKind: String(it.sourceKind || ""),
                    title: String(it.title || it.doc || it.id || ""),
                    snippet: String(it.snippet || "").slice(0, 140),
                    page: it.page ? Number(it.page) : 0,
                    section: String(it.section || "")
                });
            }
            if (items.length > 0) {
                groups.push({ layer: lay, label: order[i].label, items: items });
            }
        }
        return groups;
    }
    function totalSearchHitsCount() {
        var gs = root.groupedSearchHits();
        var n = 0;
        for (var i = 0; i < gs.length; i++) n += gs[i].items.length;
        return n;
    }
    function isSelected(layer, id) {
        if (!root.activeSelection) return false;
        return String(root.activeSelection.layer || "") === String(layer || "")
            && String(root.activeSelection.id || "") === String(id || "");
    }
    function openKnowledgeEntry(layer, id, sourceKind, page, citedPagesList) {
        var lay = String(layer || "").toUpperCase();
        var tid = String(id || "");
        if (!lay || !tid) return;
        root.activeCitedPages = citedPagesList ? L.list(citedPagesList) : [];
        if (lay === "K1") root.activeLayerTab = "k1";
        else if (lay === "K2") root.activeLayerTab = "k2";
        else if (lay === "K3") root.activeLayerTab = "k3";
        else if (lay === "K4") root.activeLayerTab = "k4";
        if (root.isNarrow) root.narrowShowReader = true;
        app.kb_open_item(lay, tid, String(sourceKind || ""), Number(page || 0));
    }
    function heatCell(layerId, colId) {
        var matrix = L.list(root.hm ? root.hm.matrix : null);
        for (var i = 0; i < matrix.length; i++) {
            if (matrix[i].rowId === layerId && matrix[i].colId === colId) return matrix[i];
        }
        return { calls: 0, hits: 0, citations: 0, hitRate: null, intensity: 0, topCitations: [] };
    }
    function heatLayerSummary(layerId) {
        var ls = L.list(root.hm ? root.hm.layerSummary : null);
        for (var i = 0; i < ls.length; i++) {
            if (ls[i].layer === layerId) return ls[i];
        }
        return { calls: 0, hits: 0, citations: 0, hitRate: null };
    }
    function citationMetaLine(ev) {
        if (!ev) return "";
        var parts = [];
        var tsText = ev.ts ? fmt.dateTimeIso(String(ev.ts)) : "";
        if (tsText) parts.push(tsText);
        var domText = String(ev.domainLabel || ev.domain || "").trim();
        if (domText) parts.push(domText);
        var qText = String(ev.query || "").trim();
        if (qText) parts.push("「" + qText.slice(0, 40) + "」");
        return parts.join(" · ");
    }
    function eventLabel(kind) {
        if (kind === "repair-attempt") return "修复尝试";
        if (kind === "recurrence") return "冷却期复发";
        if (kind === "learn") return "经验更新";
        return kind || "记录";
    }

    ColumnLayout {
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.topMargin: 18
        anchors.bottomMargin: 18
        width: Math.min(1380, root.width - 36)
        spacing: 14

        // 页头 + 双视图切换（按钮紧贴左侧「知识库」标题旁）
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            Rectangle {
                implicitWidth: kbKickerText.implicitWidth + 12
                implicitHeight: kbKickerText.implicitHeight + 4
                radius: 4
                color: pal.accent
                Text {
                    id: kbKickerText
                    anchors.centerIn: parent
                    text: "KNOWLEDGE BASE"
                    color: pal.accentInk
                    font.pixelSize: 12
                    font.weight: Font.Bold
                    font.letterSpacing: 1.6
                }
            }
            Flow {
                Layout.fillWidth: true
                spacing: 14
                Text {
                    height: 36
                    verticalAlignment: Text.AlignVCenter
                    text: "知识库"
                    color: pal.text
                    font.pixelSize: 26
                    font.weight: Font.Black
                }
                Row {
                    height: 36
                    spacing: 8
                    Btn {
                        anchors.verticalCenter: parent.verticalCenter
                        text: "资料阅读"
                        iconName: "book"
                        kind: root.viewMode === "browse" ? "primary" : "secondary"
                        onClicked: app.kb_set_view_mode("browse")
                    }
                    Btn {
                        anchors.verticalCenter: parent.verticalCenter
                        text: "调用记录"
                        iconName: "activity"
                        kind: root.viewMode === "usage" ? "primary" : "secondary"
                        onClicked: app.kb_set_view_mode("usage")
                    }
                    Btn {
                        anchors.verticalCenter: parent.verticalCenter
                        text: "刷新"
                        iconName: "arrow.clockwise"
                        kind: "secondary"
                        onClicked: app.refresh_kb_payload()
                    }
                }
            }
        }

        // ==================== 视图 1：资料阅读（搜索 + 主从分栏） ====================
        ColumnLayout {
            visible: root.viewMode === "browse"
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 14

            // 顶部跨层检索栏
            PanelBox {
                Layout.fillWidth: true
                padding: 16
                spacing: 0
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    SearchBox {
                        Layout.fillWidth: true
                        placeholder: "搜索课程资料、官方手册、ROS 接口或故障案例（如：下巴相机 / 零点 / StateJump）"
                        text: root.st.kbSearchQuery || ""
                        onEdited: function(t) {
                            app.set_ui("kbSearchQuery", t);
                            if (String(t || "").trim().length === 0 && root.searchResult !== null) {
                                app.kb_clear_search();
                            }
                        }
                        onAccepted: function() { app.kb_search(); }
                        onCleared: function() { app.kb_clear_search(); }
                    }
                    Btn {
                        text: root.st.kbSearchLoading === true ? "检索中…" : "搜索"
                        iconName: "magnifyingglass"
                        kind: "primary"
                        enabled: root.st.kbSearchLoading !== true
                        onClicked: app.kb_search()
                    }
                }
            }

            // 主从分栏区（宽屏左右分栏，窄屏目录与阅读器往返切换）
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 14

                // -------- 左侧目录 / 搜索结果面板 --------
                PanelBox {
                    visible: !root.isNarrow || !root.narrowShowReader
                    Layout.preferredWidth: root.isNarrow ? parent.width : 360
                    Layout.fillWidth: root.isNarrow
                    Layout.fillHeight: true
                    padding: 16
                    spacing: 12

                    // 搜索结果模式
                    ColumnLayout {
                        visible: root.searchResult !== null
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        spacing: 10

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8
                            Text {
                                Layout.fillWidth: true
                                text: "检索结果（" + root.totalSearchHitsCount() + " 条）"
                                color: pal.text
                                font.pixelSize: 16
                                font.weight: Font.DemiBold
                                elide: Text.ElideRight
                            }
                            Btn {
                                text: "返回目录"
                                iconName: "xmark"
                                kind: "secondary"
                                small: true
                                onClicked: app.kb_clear_search()
                            }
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

                            ColumnLayout {
                                width: parent.width - 4
                                spacing: 10

                                EmptyState {
                                    visible: root.totalSearchHitsCount() === 0
                                    Layout.fillWidth: true
                                    symbol: "magnifyingglass"
                                    title: "未找到匹配条目"
                                    detail: "请更换关键词，或点击右上角返回四层目录浏览。"
                                }

                                Repeater {
                                    model: root.groupedSearchHits()
                                    delegate: ColumnLayout {
                                        id: grpCol
                                        required property var modelData
                                        Layout.fillWidth: true
                                        spacing: 6

                                        Text {
                                            Layout.fillWidth: true
                                            text: String(grpCol.modelData.label || "") + " (" + grpCol.modelData.items.length + ")"
                                            color: pal.muted
                                            font.pixelSize: 13
                                            font.weight: Font.DemiBold
                                        }

                                        Repeater {
                                            model: grpCol.modelData.items
                                            delegate: Rectangle {
                                                id: hitCard
                                                required property var modelData
                                                readonly property bool active: root.isSelected(modelData.layer, modelData.id)
                                                Layout.fillWidth: true
                                                implicitHeight: hitInner.implicitHeight + 20
                                                radius: 8
                                                color: active ? pal.panelAlt : (hitMouse.containsMouse ? pal.panelAlt : pal.panel)
                                                border.width: active ? 2 : 1
                                                border.color: active ? pal.accent : pal.line

                                                ColumnLayout {
                                                    id: hitInner
                                                    anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                                    anchors.margins: 10
                                                    spacing: 4
                                                    RowLayout {
                                                        Layout.fillWidth: true
                                                        spacing: 6
                                                        Text {
                                                            Layout.fillWidth: true
                                                            text: String(hitCard.modelData.title || "")
                                                            color: pal.text
                                                            font.pixelSize: 14
                                                            font.weight: Font.DemiBold
                                                            wrapMode: Text.Wrap
                                                            maximumLineCount: 2
                                                            elide: Text.ElideRight
                                                        }
                                                        Pill {
                                                            visible: Number(hitCard.modelData.page || 0) > 0
                                                            text: "p." + hitCard.modelData.page
                                                            tone: "blue"
                                                        }
                                                    }
                                                    Text {
                                                        visible: String(hitCard.modelData.snippet || "").length > 0
                                                        Layout.fillWidth: true
                                                        text: String(hitCard.modelData.snippet || "")
                                                        color: pal.muted
                                                        font.pixelSize: 12
                                                        wrapMode: Text.Wrap
                                                        maximumLineCount: 2
                                                        elide: Text.ElideRight
                                                    }
                                                }
                                                MouseArea {
                                                    id: hitMouse
                                                    anchors.fill: parent
                                                    hoverEnabled: true
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: root.openKnowledgeEntry(
                                                        hitCard.modelData.layer,
                                                        hitCard.modelData.id,
                                                        hitCard.modelData.sourceKind,
                                                        hitCard.modelData.page,
                                                        hitCard.modelData.page > 0 ? [hitCard.modelData.page] : []
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 四层目录浏览模式
                    ColumnLayout {
                        visible: root.searchResult === null
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        spacing: 12

                        Flow {
                            Layout.fillWidth: true
                            spacing: 6
                            Repeater {
                                model: [
                                    { id: "k3", label: "文档", count: root.k3Documents.length },
                                    { id: "k1", label: "设备与接口", count: root.k1Profiles.length + root.k1RosNodes.length + root.k1Interfaces.length + 2 },
                                    { id: "k2", label: "课程实验", count: root.k2Experiments.length },
                                    { id: "k4", label: "故障案例", count: root.k4Count }
                                ]
                                delegate: Btn {
                                    required property var modelData
                                    text: modelData.label + " (" + modelData.count + ")"
                                    kind: root.activeLayerTab === modelData.id ? "primary" : "secondary"
                                    small: true
                                    onClicked: root.activeLayerTab = modelData.id
                                }
                            }
                        }

                        // K3 二级筛选
                        SegmentChips {
                            visible: root.activeLayerTab === "k3"
                            options: [
                                ["all", "全部"],
                                ["official_manual", "官方手册"],
                                ["source_digest", "源码摘要"],
                                ["official_index", "速查索引"]
                            ]
                            selection: root.k3Filter
                            onSelected: function(key) { root.k3Filter = key; }
                        }

                        // K1 二级筛选
                        SegmentChips {
                            visible: root.activeLayerTab === "k1"
                            options: [
                                ["all", "全部"],
                                ["profile", "机型与基线"],
                                ["node", "ROS 节点"],
                                ["interface", "控制接口"]
                            ]
                            selection: root.k1SubFilter
                            onSelected: function(key) { root.k1SubFilter = key; }
                        }

                        // K4 本地筛选
                        ColumnLayout {
                            visible: root.activeLayerTab === "k4"
                            Layout.fillWidth: true
                            spacing: 8
                            SearchBox {
                                Layout.fillWidth: true
                                placeholder: "筛选故障案例…"
                                text: root.st.kbQuery || ""
                                onEdited: function(t) { app.set_ui("kbQuery", t); }
                                onCleared: function() { app.set_ui("kbQuery", ""); }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 6
                                SegmentChips {
                                    options: [["all", "全部"], ["auto", "可自动"], ["manual", "人工"], ["degraded", "暂停自动"], ["learned", "习得"]]
                                    selection: root.st.kbSegment || "all"
                                    onSelected: function(key) { app.set_ui("kbSegment", key); }
                                }
                            }
                        }

                        Callout {
                            visible: (root.st.kbCatalogError || "").length > 0 && root.catalog === null
                            Layout.fillWidth: true
                            tone: "fail"
                            symbol: "exclamationmark.triangle"
                            text: "目录加载失败：" + (root.st.kbCatalogError || "")
                        }

                        // 左侧列表滚动区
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

                            ColumnLayout {
                                width: parent.width - 4
                                spacing: 8

                                // --- K3 文档清单 ---
                                Repeater {
                                    model: root.activeLayerTab === "k3" ? root.filteredK3Docs() : []
                                    delegate: Rectangle {
                                        id: k3Card
                                        required property var modelData
                                        readonly property bool active: root.isSelected("K3", modelData.doc)
                                        Layout.fillWidth: true
                                        implicitHeight: k3Inner.implicitHeight + 20
                                        radius: 8
                                        color: active ? pal.panelAlt : (k3Mouse.containsMouse ? pal.panelAlt : pal.panel)
                                        border.width: active ? 2 : 1
                                        border.color: active ? pal.accent : pal.line

                                        ColumnLayout {
                                            id: k3Inner
                                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                            anchors.margins: 10
                                            spacing: 6
                                            Text {
                                                Layout.fillWidth: true
                                                text: String(k3Card.modelData.title || k3Card.modelData.doc || "")
                                                color: pal.text
                                                font.pixelSize: 14
                                                font.weight: active ? Font.Bold : Font.DemiBold
                                                wrapMode: Text.Wrap
                                            }
                                            RowLayout {
                                                Layout.fillWidth: true
                                                spacing: 6
                                                Pill {
                                                    text: root.sourceKindLabel(k3Card.modelData.sourceKind)
                                                    tone: k3Card.modelData.sourceKind === "official_manual" ? "blue"
                                                        : (k3Card.modelData.sourceKind === "source_digest" ? "violet" : "ok")
                                                }
                                                Pill {
                                                    visible: Boolean(k3Card.modelData.hasPdf)
                                                    text: "PDF"
                                                    tone: "muted"
                                                }
                                                Item { Layout.fillWidth: true }
                                                Text {
                                                    visible: Number(k3Card.modelData.pages || 0) > 0
                                                    text: String(k3Card.modelData.pages) + " 页"
                                                    color: pal.muted
                                                    font.pixelSize: 12
                                                }
                                            }
                                        }
                                        MouseArea {
                                            id: k3Mouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.openKnowledgeEntry(
                                                "K3",
                                                k3Card.modelData.doc,
                                                k3Card.modelData.sourceKind,
                                                Number(k3Card.modelData.pages || 0) > 0 ? 1 : 0,
                                                []
                                            )
                                        }
                                    }
                                }

                                // --- K1 设备与接口清单（无 UNKNOWN、无核对状态标签） ---
                                Repeater {
                                    model: root.activeLayerTab === "k1" ? root.k1DirectoryItems() : []
                                    delegate: Rectangle {
                                        id: k1Card
                                        required property var modelData
                                        readonly property bool active: root.isSelected("K1", modelData.id)
                                        Layout.fillWidth: true
                                        implicitHeight: k1Inner.implicitHeight + 20
                                        radius: 8
                                        color: active ? pal.panelAlt : (k1Mouse.containsMouse ? pal.panelAlt : pal.panel)
                                        border.width: active ? 2 : 1
                                        border.color: active ? pal.accent : pal.line

                                        ColumnLayout {
                                            id: k1Inner
                                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                            anchors.margins: 10
                                            spacing: 5
                                            RowLayout {
                                                Layout.fillWidth: true
                                                spacing: 6
                                                Pill { text: String(k1Card.modelData.tag || ""); tone: String(k1Card.modelData.tagTone || "muted") }
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: String(k1Card.modelData.title || "")
                                                    color: pal.text
                                                    font.pixelSize: 14
                                                    font.weight: active ? Font.Bold : Font.DemiBold
                                                    elide: Text.ElideRight
                                                }
                                            }
                                            Text {
                                                visible: String(k1Card.modelData.sub || "").length > 0
                                                Layout.fillWidth: true
                                                text: String(k1Card.modelData.sub || "")
                                                color: pal.muted
                                                font.pixelSize: 12
                                                wrapMode: Text.Wrap
                                                maximumLineCount: 2
                                                elide: Text.ElideRight
                                            }
                                        }
                                        MouseArea {
                                            id: k1Mouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.openKnowledgeEntry("K1", k1Card.modelData.id, k1Card.modelData.sourceKind, 0, [])
                                        }
                                    }
                                }

                                // --- K2 课程实验清单 ---
                                Repeater {
                                    model: root.activeLayerTab === "k2" ? root.k2Experiments : []
                                    delegate: Rectangle {
                                        id: k2Card
                                        required property var modelData
                                        readonly property bool active: root.isSelected("K2", modelData.id)
                                        Layout.fillWidth: true
                                        implicitHeight: k2Inner.implicitHeight + 20
                                        radius: 8
                                        color: active ? pal.panelAlt : (k2Mouse.containsMouse ? pal.panelAlt : pal.panel)
                                        border.width: active ? 2 : 1
                                        border.color: active ? pal.accent : pal.line

                                        ColumnLayout {
                                            id: k2Inner
                                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                            anchors.margins: 10
                                            spacing: 6
                                            Text {
                                                Layout.fillWidth: true
                                                text: String(k2Card.modelData.name || k2Card.modelData.id || "")
                                                color: pal.text
                                                font.pixelSize: 14
                                                font.weight: active ? Font.Bold : Font.DemiBold
                                                wrapMode: Text.Wrap
                                            }
                                            RowLayout {
                                                Layout.fillWidth: true
                                                spacing: 6
                                                Pill {
                                                    visible: L.list(k2Card.modelData.courseWeeks).length > 0
                                                    text: L.list(k2Card.modelData.courseWeeks).join(" / ")
                                                    tone: "muted"
                                                }
                                                Pill {
                                                    text: k2Card.modelData.mode === "hardware" ? "实机实验" : "仿真实验"
                                                    tone: k2Card.modelData.mode === "hardware" ? "blue" : "violet"
                                                }
                                                Item { Layout.fillWidth: true }
                                            }
                                        }
                                        MouseArea {
                                            id: k2Mouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.openKnowledgeEntry("K2", k2Card.modelData.id, "experiment_profile", 0, [])
                                        }
                                    }
                                }

                                // --- K4 故障案例清单 ---
                                Repeater {
                                    model: root.activeLayerTab === "k4" ? root.filteredCases() : []
                                    delegate: Rectangle {
                                        id: k4Card
                                        required property var modelData
                                        readonly property bool active: root.isSelected("K4", modelData.id)
                                        Layout.fillWidth: true
                                        implicitHeight: k4Inner.implicitHeight + 20
                                        radius: 8
                                        color: active ? pal.panelAlt : (k4Mouse.containsMouse ? pal.panelAlt : pal.panel)
                                        border.width: active ? 2 : 1
                                        border.color: active ? pal.accent : pal.line

                                        ColumnLayout {
                                            id: k4Inner
                                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                            anchors.margins: 10
                                            spacing: 6
                                            Text {
                                                Layout.fillWidth: true
                                                text: String(k4Card.modelData.title || k4Card.modelData.id || "")
                                                color: pal.text
                                                font.pixelSize: 14
                                                font.weight: active ? Font.Bold : Font.DemiBold
                                                wrapMode: Text.Wrap
                                            }
                                            RowLayout {
                                                Layout.fillWidth: true
                                                spacing: 6
                                                Pill { text: String(k4Card.modelData.component || "通用"); tone: "muted" }
                                                Pill {
                                                    visible: k4Card.modelData.degraded === true
                                                    text: "暂停自动采用"
                                                    tone: "fail"
                                                }
                                                Pill {
                                                    visible: k4Card.modelData.degraded !== true
                                                    text: k4Card.modelData.autoRepairable === true ? "可自动" : "人工处理"
                                                    tone: k4Card.modelData.autoRepairable === true ? "accent" : "blue"
                                                }
                                                Item { Layout.fillWidth: true }
                                            }
                                        }
                                        MouseArea {
                                            id: k4Mouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.openKnowledgeEntry("K4", k4Card.modelData.id, "kb_case", 0, [])
                                        }
                                    }
                                }

                                EmptyState {
                                    visible: (root.activeLayerTab === "k3" && root.filteredK3Docs().length === 0)
                                             || (root.activeLayerTab === "k2" && root.k2Experiments.length === 0)
                                             || (root.activeLayerTab === "k4" && root.filteredCases().length === 0)
                                    Layout.fillWidth: true
                                    symbol: "doc.text"
                                    title: "当前分类暂无条目"
                                    detail: "可切换分类筛选或点击右上角刷新重新加载。"
                                }
                            }
                        }
                    }
                }

                // -------- 右侧原文件阅读器 --------
                KBReaderPane {
                    visible: !root.isNarrow || root.narrowShowReader
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    item: root.activeItem
                    loading: root.st.kbItemLoading === true
                    errorText: String(root.st.kbItemError || "")
                    localFilesAvailable: root.st.kbLocalFilesAvailable !== false
                    narrowMode: root.isNarrow
                    showRawText: root.st.kbShowRawText === true
                    citedPages: root.activeCitedPages
                    onBackRequested: root.narrowShowReader = false
                    onOpenPage: function(p) {
                        if (root.activeItem && root.activeItem.layer === "K3") {
                            app.kb_open_item("K3", String(root.activeItem.id || ""), String(root.activeItem.sourceKind || ""), p);
                        }
                    }
                    onJumpToManual: function(doc) {
                        root.openKnowledgeEntry("K3", doc, "", 1, []);
                    }
                    onToggleRawText: app.set_ui("kbShowRawText", !(root.st.kbShowRawText === true))
                }
            }
        }

        // ==================== 视图 2：AI 知识库调用记录与热力图 ====================
        ScrollView {
            visible: root.viewMode === "usage"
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

            ColumnLayout {
                width: Math.max(240, parent.width - 8)
                spacing: 14

                PanelBox {
                    Layout.fillWidth: true
                    padding: 16
                    spacing: 14

                    // 标题与筛选栏
                    Flow {
                        Layout.fillWidth: true
                        spacing: 10
                        RowLayout {
                            spacing: 8
                            Icon { name: "activity"; color: pal.muted; size: 14 }
                            ColumnLayout {
                                spacing: 3
                                Text { text: "AI 知识库调用分布"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                                Text { text: "核对 AI 对话与诊断流程实际检索了哪些层级与故障域知识"; color: pal.muted; font.pixelSize: 13 }
                            }
                        }
                    }

                    Flow {
                        Layout.fillWidth: true
                        spacing: 10
                        SegmentChips {
                            options: [["all", "全部调用"], ["chat", "AI 对话"], ["diagnostic", "诊断流程"]]
                            selection: (root.st.kbHeatmapCallerGroup && root.st.kbHeatmapCallerGroup.length > 0) ? root.st.kbHeatmapCallerGroup : "all"
                            onSelected: function(key) { app.load_kb_heatmap(root.st.kbHeatmapDays || "", key); }
                        }
                        SelectField {
                            width: 140
                            options: root.dayOptions
                            currentKey: root.st.kbHeatmapDays ? String(root.st.kbHeatmapDays) : "all"
                            onPicked: function(key) { app.load_kb_heatmap(key === "all" ? "" : key, root.st.kbHeatmapCallerGroup || "all"); }
                        }
                        Btn {
                            text: root.st.kbHeatmapLoading === true ? "加载中…" : "刷新统计"
                            iconName: "arrow.clockwise"
                            kind: "secondary"
                            small: true
                            enabled: root.st.kbHeatmapLoading !== true
                            onClicked: app.load_kb_heatmap(root.st.kbHeatmapDays || "", root.st.kbHeatmapCallerGroup || "all")
                        }
                    }

                    Callout {
                        visible: (root.st.kbHeatmapError || "").length > 0 && root.hm === null
                        Layout.fillWidth: true
                        tone: "fail"
                        symbol: "exclamationmark.triangle"
                        text: "调用统计加载失败：" + (root.st.kbHeatmapError || "")
                    }

                    EmptyState {
                        visible: root.hm === null && root.st.kbHeatmapLoading !== true && (root.st.kbHeatmapError || "").length === 0
                        Layout.fillWidth: true
                        symbol: "activity"
                        title: "暂无调用记录"
                        detail: "执行自检、代码诊断或 AI 对话问答后，这里会汇总知识库真实调用情况。"
                    }

                    // 4 项核心指标
                    RowLayout {
                        visible: root.hm !== null
                        Layout.fillWidth: true
                        spacing: 10
                        StatTile {
                            label: "检索请求"
                            value: String((root.hm && root.hm.totals && root.hm.totals.totalCalls) || 0)
                            sub: "命中 " + ((root.hm && root.hm.totals && root.hm.totals.totalHits) || 0) + " 次 · 命中率 "
                                 + ((root.hm && root.hm.totals && root.hm.totals.hitRate !== null && root.hm.totals.hitRate !== undefined) ? (root.hm.totals.hitRate + "%") : "—")
                        }
                        StatTile {
                            label: "返回引用"
                            value: String((root.hm && root.hm.totals && root.hm.totals.totalCitations) || 0)
                            sub: "工具返回引用条数"
                        }
                        StatTile {
                            label: "覆盖条目"
                            value: String((root.hm && root.hm.totals && root.hm.totals.uniqueTargets) || 0)
                            sub: "活跃知识层 " + ((root.hm && root.hm.totals && root.hm.totals.activeLayers) || 0) + " / " + root.hmRows.length
                        }
                        StatTile {
                            label: "单格峰值"
                            value: String((root.hm && root.hm.totals && root.hm.totals.maxCellCalls) || 0)
                            sub: "颜色越深调用越集中"
                        }
                    }

                    // 4×9 热力图矩阵（支持窄屏局部横向滚动）
                    Flickable {
                        id: hmScroll
                        visible: root.hm !== null && root.hmRows.length > 0 && root.hmCols.length > 0
                        Layout.fillWidth: true
                        implicitHeight: heatMatrixCol.implicitHeight + 8
                        contentWidth: Math.max(width, 132 + (root.hmCols.length + 1) * 76)
                        contentHeight: heatMatrixCol.implicitHeight
                        clip: true
                        boundsBehavior: Flickable.StopAtBounds
                        boundsMovement: Flickable.StopAtBounds
                        ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }

                        ColumnLayout {
                            id: heatMatrixCol
                            width: hmScroll.contentWidth
                            spacing: 4
                            readonly property real cellW: Math.max(72, Math.floor((heatMatrixCol.width - 132 - (root.hmCols.length + 1) * 4) / (root.hmCols.length + 1)))

                            Row {
                                spacing: 4
                                Text {
                                    width: 132
                                    height: 34
                                    text: "知识层 \\ 故障域"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                    verticalAlignment: Text.AlignVCenter
                                }
                                Repeater {
                                    model: root.hmCols
                                    delegate: Item {
                                        id: hmColHdr
                                        required property var modelData
                                        width: heatMatrixCol.cellW
                                        height: 34
                                        Text {
                                            anchors.fill: parent
                                            text: hmColHdr.modelData.label || hmColHdr.modelData.id || ""
                                            color: pal.muted
                                            font.pixelSize: 12
                                            font.weight: Font.DemiBold
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                            elide: Text.ElideRight
                                        }
                                        MouseArea { id: hmColMouse; anchors.fill: parent; hoverEnabled: true }
                                        ToolTip.visible: hmColMouse.containsMouse && (hmColHdr.modelData.label || "").length > 0
                                        ToolTip.text: hmColHdr.modelData.label || hmColHdr.modelData.id || ""
                                    }
                                }
                                Text {
                                    width: heatMatrixCol.cellW
                                    height: 34
                                    text: "合计"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                            }

                            Repeater {
                                model: root.hmRows
                                delegate: Row {
                                    id: heatRow
                                    required property var modelData
                                    spacing: 4
                                    Text {
                                        width: 132
                                        height: 44
                                        text: modelData.shortLabel || modelData.label || modelData.id || ""
                                        color: pal.text
                                        font.pixelSize: 13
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
                                            height: 44
                                            radius: 6
                                            color: "transparent"
                                            border.width: 1
                                            border.color: pal.line

                                            Rectangle {
                                                anchors.fill: parent
                                                radius: 6
                                                visible: heatCellRect.cellAlpha > 0
                                                color: pal.accent
                                                opacity: heatCellRect.cellAlpha
                                            }
                                            Column {
                                                anchors.centerIn: parent
                                                spacing: 1
                                                Text {
                                                    anchors.horizontalCenter: parent.horizontalCenter
                                                    text: heatCellRect.cell && heatCellRect.cell.calls ? String(heatCellRect.cell.calls) : "·"
                                                    color: heatCellRect.cellFg
                                                    font.pixelSize: 13
                                                    font.family: "Consolas"
                                                    font.weight: Font.DemiBold
                                                }
                                                Text {
                                                    visible: heatCellRect.cell && heatCellRect.cell.calls > 0
                                                    anchors.horizontalCenter: parent.horizontalCenter
                                                    text: heatCellRect.cell && heatCellRect.cell.hitRate !== null && heatCellRect.cell.hitRate !== undefined ? (heatCellRect.cell.hitRate + "%") : ""
                                                    color: heatCellRect.cellFg
                                                    font.pixelSize: 12
                                                    font.family: "Consolas"
                                                }
                                            }
                                            MouseArea {
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                cursorShape: (heatCellRect.cell && L.list(heatCellRect.cell.topCitations).length > 0) ? Qt.PointingHandCursor : Qt.ArrowCursor
                                                onClicked: {
                                                    var tops = L.list(heatCellRect.cell ? heatCellRect.cell.topCitations : null);
                                                    if (tops.length === 0) {
                                                        root.activeHeatCell = null;
                                                        return;
                                                    }
                                                    if (tops.length === 1) {
                                                        var only = tops[0];
                                                        var pgs = L.list(only.pages);
                                                        root.activeHeatCell = null;
                                                        root.openKnowledgeEntry(
                                                            heatRow.modelData.id,
                                                            only.targetId || only.id || "",
                                                            only.sourceKind || "",
                                                            pgs.length > 0 ? Number(pgs[0]) : 0,
                                                            pgs
                                                        );
                                                    } else {
                                                        root.activeHeatCell = {
                                                            layerId: heatRow.modelData.id,
                                                            title: (heatRow.modelData.shortLabel || heatRow.modelData.id) + " × " + (heatCellRect.modelData.label || heatCellRect.modelData.id),
                                                            citations: tops
                                                        };
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    Rectangle {
                                        width: heatMatrixCol.cellW
                                        height: 44
                                        radius: 6
                                        color: pal.panelAlt
                                        Text {
                                            anchors.centerIn: parent
                                            text: {
                                                var ls = root.heatLayerSummary(modelData.id);
                                                return String(ls.calls || 0) + (ls.hitRate !== null && ls.hitRate !== undefined ? "\n" + ls.hitRate + "%" : "");
                                            }
                                            color: pal.muted
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                            horizontalAlignment: Text.AlignHCenter
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 多引用格子的轻量候选跳转条
                    Rectangle {
                        visible: root.activeHeatCell !== null
                        Layout.fillWidth: true
                        implicitHeight: cellPickCol.implicitHeight + 24
                        radius: 8
                        color: pal.panelAlt
                        border.width: 1
                        border.color: pal.lineStrong
                        ColumnLayout {
                            id: cellPickCol
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 12
                            spacing: 8
                            RowLayout {
                                Layout.fillWidth: true
                                Text {
                                    Layout.fillWidth: true
                                    text: root.activeHeatCell ? ("选择「" + root.activeHeatCell.title + "」中的引用原文：") : ""
                                    color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold
                                }
                                Btn { text: "关闭"; iconName: "xmark"; kind: "ghost"; small: true; onClicked: root.activeHeatCell = null }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 8
                                Repeater {
                                    model: root.activeHeatCell ? L.list(root.activeHeatCell.citations) : []
                                    delegate: Btn {
                                        required property var modelData
                                        readonly property var pgs: L.list(modelData.pages)
                                        text: String(modelData.targetTitle || modelData.targetId || "") + (pgs.length > 0 ? " (p." + pgs[0] + ")" : "") + " ×" + (modelData.calls || 1)
                                        kind: "secondary"
                                        small: true
                                        onClicked: {
                                            var lid = root.activeHeatCell ? root.activeHeatCell.layerId : "";
                                            root.activeHeatCell = null;
                                            root.openKnowledgeEntry(lid, modelData.targetId || "", modelData.sourceKind || "", pgs.length > 0 ? Number(pgs[0]) : 0, pgs);
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Rectangle { visible: root.hm !== null; Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

                    // 热力图下方：精简版高频引用（默认 3 条）+ 最近引用（默认 4 条）
                    RowLayout {
                        visible: root.hm !== null
                        Layout.fillWidth: true
                        spacing: 16

                        ColumnLayout {
                            id: topItemsCol
                            Layout.fillWidth: true
                            Layout.alignment: Qt.AlignTop
                            spacing: 8

                            readonly property var allTopItems: root.hm ? L.list(root.hm.topItems) : []

                            RowLayout {
                                Layout.fillWidth: true
                                Text { text: "高频引用条目"; color: pal.text; font.pixelSize: 15; font.weight: Font.DemiBold }
                                Item { Layout.fillWidth: true }
                                Btn {
                                    visible: topItemsCol.allTopItems.length > 3
                                    text: root.expandTopItems ? "收起" : ("展开全部 (" + Math.min(8, topItemsCol.allTopItems.length) + ")")
                                    kind: "ghost"
                                    small: true
                                    onClicked: root.expandTopItems = !root.expandTopItems
                                }
                            }

                            Repeater {
                                model: topItemsCol.allTopItems.slice(0, root.expandTopItems ? 8 : 3)
                                delegate: Rectangle {
                                    id: topItemRow
                                    required property var modelData
                                    readonly property string displayTitle: String(modelData.title || modelData.targetTitle || modelData.id || modelData.targetId || "—")
                                    readonly property string pageStr: root.formatPages(modelData)
                                    readonly property var pgs: L.list(modelData.pages)
                                    Layout.fillWidth: true
                                    implicitHeight: topItemInner.implicitHeight + 16
                                    radius: 8
                                    color: topItemMouse.containsMouse ? pal.panelAlt : pal.panel
                                    border.width: 1
                                    border.color: pal.line

                                    RowLayout {
                                        id: topItemInner
                                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                        anchors.margins: 8
                                        spacing: 8
                                        Pill { text: String(topItemRow.modelData.layer || ""); tone: "muted" }
                                        Text {
                                            Layout.fillWidth: true
                                            text: topItemRow.displayTitle + (topItemRow.pageStr ? " · " + topItemRow.pageStr : "")
                                            color: pal.text
                                            font.pixelSize: 13
                                            font.weight: Font.Medium
                                            wrapMode: Text.Wrap
                                        }
                                        Text {
                                            text: "×" + String(topItemRow.modelData.calls || 0)
                                            color: pal.muted
                                            font.pixelSize: 13
                                            font.family: "Consolas"
                                            font.weight: Font.DemiBold
                                        }
                                    }
                                    MouseArea {
                                        id: topItemMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: root.openKnowledgeEntry(
                                            topItemRow.modelData.layer || "",
                                            topItemRow.modelData.id || topItemRow.modelData.targetId || "",
                                            topItemRow.modelData.sourceKind || "",
                                            topItemRow.pgs.length > 0 ? Number(topItemRow.pgs[0]) : 0,
                                            topItemRow.pgs
                                        )
                                    }
                                }
                            }

                            Text {
                                visible: topItemsCol.allTopItems.length === 0
                                text: "暂无引用记录"
                                color: pal.muted
                                font.pixelSize: 13
                            }
                        }

                        ColumnLayout {
                            id: recentCitationsCol
                            Layout.fillWidth: true
                            Layout.alignment: Qt.AlignTop
                            spacing: 8

                            readonly property var allRecent: root.hm ? L.list(root.hm.recentCitations) : []

                            RowLayout {
                                Layout.fillWidth: true
                                Text {
                                    text: "最近引用记录"
                                    color: pal.text
                                    font.pixelSize: 15
                                    font.weight: Font.DemiBold
                                }
                                Item { Layout.fillWidth: true }
                                Btn {
                                    visible: recentCitationsCol.allRecent.length > 4
                                    text: root.expandRecentCitations ? "收起" : ("展开更多 (" + Math.min(10, recentCitationsCol.allRecent.length) + ")")
                                    kind: "ghost"
                                    small: true
                                    onClicked: root.expandRecentCitations = !root.expandRecentCitations
                                }
                            }

                            Repeater {
                                model: recentCitationsCol.allRecent.slice(0, root.expandRecentCitations ? 10 : 4)
                                delegate: Rectangle {
                                    id: recRow
                                    required property var modelData
                                    Layout.fillWidth: true
                                    implicitHeight: recCol.implicitHeight + 16
                                    radius: 8
                                    color: recMouse.containsMouse ? pal.panelAlt : pal.panel
                                    border.width: 1
                                    border.color: pal.line

                                    ColumnLayout {
                                        id: recCol
                                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                        anchors.margins: 8
                                        spacing: 4
                                        RowLayout {
                                            Layout.fillWidth: true
                                            spacing: 6
                                            Pill { text: recRow.modelData.layer || ""; tone: "muted" }
                                            Text {
                                                Layout.fillWidth: true
                                                text: String(recRow.modelData.targetTitle || recRow.modelData.targetId || "—")
                                                      + (recRow.modelData.page ? " · p." + recRow.modelData.page : "")
                                                color: pal.text
                                                font.pixelSize: 13
                                                font.weight: Font.Medium
                                                elide: Text.ElideRight
                                            }
                                        }
                                        Text {
                                            visible: root.citationMetaLine(recRow.modelData).length > 0
                                            Layout.fillWidth: true
                                            text: root.citationMetaLine(recRow.modelData)
                                            color: pal.muted
                                            font.pixelSize: 12
                                            wrapMode: Text.Wrap
                                        }
                                    }
                                    MouseArea {
                                        id: recMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: root.openKnowledgeEntry(
                                            recRow.modelData.layer || "",
                                            recRow.modelData.targetId || "",
                                            recRow.modelData.sourceKind || "",
                                            recRow.modelData.page ? Number(recRow.modelData.page) : 0,
                                            recRow.modelData.page ? [Number(recRow.modelData.page)] : []
                                        )
                                    }
                                }
                            }

                            Text {
                                visible: recentCitationsCol.allRecent.length === 0
                                text: "执行自检、代码诊断或 AI 对话后，这里会显示最近引用。"
                                color: pal.muted
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                        }
                    }
                }

                // 修复历史记录（默认折叠，置底不喧宾夺主）
                PanelBox {
                    visible: root.events.length > 0
                    Layout.fillWidth: true
                    padding: 16
                    spacing: 10

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { name: "terminal"; color: pal.muted; size: 14 }
                        Text { text: "修复历史记录"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                        Pill { text: String(root.events.length) + " 条"; tone: "muted" }
                        Item { Layout.fillWidth: true }
                        Btn {
                            text: root.expandRepairEvents ? "收起" : "展开查看"
                            kind: "secondary"
                            small: true
                            onClicked: root.expandRepairEvents = !root.expandRepairEvents
                        }
                    }

                    ColumnLayout {
                        visible: root.expandRepairEvents
                        Layout.fillWidth: true
                        spacing: 8
                        Repeater {
                            model: root.events.slice(0, 10)
                            delegate: Rectangle {
                                required property var modelData
                                Layout.fillWidth: true
                                implicitHeight: evCol.implicitHeight + 18
                                radius: 8
                                color: pal.panelAlt
                                border.width: 1
                                border.color: pal.line
                                ColumnLayout {
                                    id: evCol
                                    anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                                    anchors.margins: 9
                                    spacing: 4
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 6
                                        Text { text: root.eventLabel(modelData.kind); color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold }
                                        Pill {
                                            visible: !!modelData.status
                                            text: modelData.status === "success" ? "成功" : (modelData.status === "failed" ? "失败" : (modelData.status === "blocked" ? "已阻断" : String(modelData.status || "")))
                                            tone: modelData.status === "success" ? "ok" : (modelData.status === "failed" ? "fail" : "warn")
                                        }
                                        Btn {
                                            visible: !!modelData.caseId
                                            text: "查看案例：" + String(modelData.caseId || "")
                                            kind: "ghost"
                                            small: true
                                            onClicked: root.openKnowledgeEntry("K4", String(modelData.caseId || ""), "kb_case", 0, [])
                                        }
                                        Item { Layout.fillWidth: true }
                                        Text {
                                            text: modelData.ts ? fmt.dateTimeIso(String(modelData.ts)) : ""
                                            color: pal.muted
                                            font.pixelSize: 12
                                        }
                                    }
                                    Text {
                                        visible: String(modelData.note || "").length > 0
                                        Layout.fillWidth: true
                                        text: String(modelData.note || "")
                                        color: pal.muted
                                        font.pixelSize: 13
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
}
