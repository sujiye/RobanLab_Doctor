import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

PanelBox {
    id: root
    property var item: null
    property bool loading: false
    property string errorText: ""
    property bool localFilesAvailable: true
    property bool narrowMode: false
    property bool showRawText: false
    property var citedPages: []

    signal backRequested()
    signal openPage(int page)
    signal jumpToManual(string doc)
    signal toggleRawText()

    padding: 0
    spacing: 0

    readonly property var contentObj: (item && item.content) ? item.content : null
    readonly property string contentFormat: contentObj ? String(contentObj.format || "") : ""
    readonly property var contentData: (contentObj && contentObj.data) ? contentObj.data : null
    readonly property var navObj: (item && item.navigation) ? item.navigation : null
    readonly property var sourcesList: L.list(item ? item.sources : null)
    readonly property var pdfSource: {
        var list = root.sourcesList;
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].kind === "pdf" && list[i].available) return list[i];
        }
        return null;
    }
    readonly property var primarySource: {
        var list = root.sourcesList;
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].available) return list[i];
        }
        return null;
    }
    readonly property var revealSource: root.pdfSource || root.primarySource
    readonly property int currentPage: (navObj && navObj.page) ? Number(navObj.page) : 0
    readonly property int totalPages: (navObj && navObj.pageCount) ? Number(navObj.pageCount) : 0
    readonly property bool hasPages: Boolean(navObj && navObj.hasPages && root.totalPages > 0)

    function sourceDisplayPath(src) {
        if (!src || !src.relativePath) return "";
        return String(src.root || "knowledge") + "/" + String(src.relativePath);
    }

    function riskTone(level) {
        var s = String(level || "");
        if (s.indexOf("R3") === 0) return "fail";
        if (s === "R2") return "warn";
        if (s === "R1") return "blue";
        return "ok";
    }

    function sideEffectLabel(cls) {
        if (cls === "read_only_verified") return "只读";
        if (cls === "state_affecting") return "影响状态";
        if (cls === "motion_affecting") return "涉及运动";
        if (cls === "forbidden_auto") return "禁止自动调用";
        return cls || "—";
    }

    function _escHtml(s) {
        return String(s || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function _inlineMd(s) {
        var codeBg = String(pal.panelAlt);
        var codeFg = String(pal.text);
        var linkFg = String(pal.blue);
        var tokens = [];
        var work = String(s || "").replace(/`([^`\n]+)`/g, function(_, code) {
            var idx = tokens.length;
            tokens.push("<span style=\"font-family:'Consolas','Microsoft YaHei UI'; background-color:" + codeBg + "; color:" + codeFg + ";\">&nbsp;" + root._escHtml(code) + "&nbsp;</span>");
            return "\u0000CODE" + idx + "\u0000";
        });
        work = root._escHtml(work);
        work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function(_, label, href) {
            return "<a href=\"" + href + "\" style=\"color:" + linkFg + "; text-decoration:underline;\">" + label + "</a>";
        });
        work = work.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
        work = work.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>");
        work = work.replace(/\u0000CODE(\d+)\u0000/g, function(_, i) { return tokens[Number(i)] || ""; });
        return work;
    }

    function _isTableSep(line) {
        return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(String(line || ""));
    }

    function _splitTableRow(line) {
        var t = String(line || "").trim();
        if (t.indexOf("|") === 0) t = t.slice(1);
        if (t.length > 0 && t.charAt(t.length - 1) === "|") t = t.slice(0, -1);
        return t.split("|").map(function(c) { return c.trim(); });
    }

    function renderMarkdownHtml(md) {
        var _themeTrigger = pal.mode;
        var textFg = String(pal.text);
        var mutedFg = String(pal.muted);
        var lineFg = String(pal.line);
        var panelAltBg = String(pal.panelAlt);
        var termBg = String(pal.terminalBg);
        var termFg = String(pal.terminalText);
        var accentFg = String(pal.accent);

        var raw = String(md || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        var lines = raw.split("\n");
        var out = [];
        var i = 0;

        while (i < lines.length) {
            var line = lines[i];
            var trimmed = line.trim();

            if (!trimmed) {
                i += 1;
                continue;
            }

            // Fenced code block
            if (trimmed.indexOf("```") === 0) {
                var codeLines = [];
                i += 1;
                while (i < lines.length && lines[i].trim().indexOf("```") !== 0) {
                    codeLines.push(lines[i]);
                    i += 1;
                }
                if (i < lines.length) i += 1;
                out.push(
                    "<table width=\"100%\" cellpadding=\"10\" cellspacing=\"0\" style=\"background-color:" + termBg + "; border:1px solid " + lineFg + "; margin-top:8px; margin-bottom:10px;\">"
                    + "<tr><td><pre style=\"margin:0; font-family:'Consolas','Microsoft YaHei UI'; font-size:13px; color:" + termFg + "; white-space:pre-wrap;\">"
                    + root._escHtml(codeLines.join("\n"))
                    + "</pre></td></tr></table>"
                );
                continue;
            }

            // Heading
            var hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
            if (hm) {
                var lvl = hm[1].length;
                var hSize = lvl === 1 ? 20 : (lvl === 2 ? 17 : (lvl === 3 ? 15 : 14));
                var topM = lvl === 1 ? 4 : (lvl === 2 ? 16 : 12);
                var borderCss = lvl <= 2 ? (" border-bottom:1px solid " + lineFg + "; padding-bottom:5px;") : "";
                out.push(
                    "<p style=\"margin-top:" + topM + "px; margin-bottom:8px; font-size:" + hSize + "px; font-weight:700; color:" + textFg + ";" + borderCss + "\">"
                    + root._inlineMd(hm[2].trim())
                    + "</p>"
                );
                i += 1;
                continue;
            }

            // Horizontal rule
            if (/^([-*_])\1{2,}$/.test(trimmed)) {
                out.push("<hr style=\"border:0; border-top:1px solid " + lineFg + "; margin:12px 0;\"/>");
                i += 1;
                continue;
            }

            // Markdown table
            if (trimmed.indexOf("|") >= 0 && i + 1 < lines.length && root._isTableSep(lines[i + 1])) {
                var headers = root._splitTableRow(line);
                i += 2;
                var rows = [];
                while (i < lines.length && lines[i].indexOf("|") >= 0 && lines[i].trim().length > 0) {
                    rows.push(root._splitTableRow(lines[i]));
                    i += 1;
                }
                var tbl = "<table width=\"100%\" cellpadding=\"7\" cellspacing=\"0\" style=\"border-collapse:collapse; margin-top:8px; margin-bottom:12px; border:1px solid " + lineFg + ";\">";
                tbl += "<tr style=\"background-color:" + panelAltBg + ";\">";
                for (var hi = 0; hi < headers.length; hi++) {
                    tbl += "<th align=\"left\" style=\"border:1px solid " + lineFg + "; font-size:13px; font-weight:700; color:" + textFg + ";\">" + root._inlineMd(headers[hi]) + "</th>";
                }
                tbl += "</tr>";
                for (var ri = 0; ri < rows.length; ri++) {
                    tbl += "<tr>";
                    for (var ci = 0; ci < headers.length; ci++) {
                        var cellVal = ci < rows[ri].length ? rows[ri][ci] : "";
                        tbl += "<td style=\"border:1px solid " + lineFg + "; font-size:13px; color:" + textFg + "; line-height:150%;\">" + root._inlineMd(cellVal) + "</td>";
                    }
                    tbl += "</tr>";
                }
                tbl += "</table>";
                out.push(tbl);
                continue;
            }

            // Blockquote
            if (trimmed.indexOf(">") === 0) {
                var qLines = [];
                while (i < lines.length && lines[i].trim().indexOf(">") === 0) {
                    qLines.push(lines[i].trim().replace(/^>\s?/, ""));
                    i += 1;
                }
                out.push(
                    "<table width=\"100%\" cellpadding=\"10\" cellspacing=\"0\" style=\"background-color:" + panelAltBg + "; border-left:3px solid " + accentFg + "; margin-top:6px; margin-bottom:10px;\">"
                    + "<tr><td style=\"font-size:13px; color:" + mutedFg + "; line-height:160%;\">"
                    + qLines.map(function(ql) { return root._inlineMd(ql); }).join("<br/>")
                    + "</td></tr></table>"
                );
                continue;
            }

            // Bullet or numbered list items (preserving indentation level cleanly)
            var listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
            if (listMatch) {
                var itemsHtml = [];
                while (i < lines.length) {
                    var lm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
                    if (!lm) break;
                    var indentPx = Math.min(48, Math.floor(lm[1].length / 2) * 18);
                    var marker = (/^\d/.test(lm[2])) ? lm[2] : "•";
                    itemsHtml.push(
                        "<p style=\"margin-top:3px; margin-bottom:5px; margin-left:" + (indentPx + 6) + "px; line-height:165%; color:" + textFg + ";\">"
                        + "<span style=\"color:" + mutedFg + "; font-weight:700;\">" + root._escHtml(marker) + "&nbsp;&nbsp;</span>"
                        + root._inlineMd(lm[3])
                        + "</p>"
                    );
                    i += 1;
                }
                out.push(itemsHtml.join(""));
                continue;
            }

            // Paragraph
            var para = [];
            while (i < lines.length) {
                var pl = lines[i];
                var pt = pl.trim();
                if (!pt) break;
                if (pt.indexOf("```") === 0 || /^#{1,6}\s+/.test(pt) || /^([-*_])\1{2,}$/.test(pt)
                    || pt.indexOf(">") === 0 || /^(\s*)([-*+]|\d+[.)])\s+/.test(pl)
                    || (pt.indexOf("|") >= 0 && i + 1 < lines.length && root._isTableSep(lines[i + 1]))) {
                    break;
                }
                para.push(pt);
                i += 1;
            }
            out.push(
                "<p style=\"margin-top:4px; margin-bottom:10px; line-height:165%; color:" + textFg + ";\">"
                + para.map(function(pl) { return root._inlineMd(pl); }).join("<br/>")
                + "</p>"
            );
        }

        return "<div style=\"font-family:'Microsoft YaHei UI'; font-size:14px; color:" + textFg + ";\">" + out.join("") + "</div>";
    }

    function markdownDisplayText() {
        if (!root.contentObj) return "";
        if (root.showRawText) return String(root.contentObj.rawText || root.contentObj.markdown || "");
        var md = String(root.contentObj.markdown || "");
        if (md.trim().length === 0) {
            var emptyNote = root.pdfSource
                ? "本页以示意图或截图为主，无纯文本正文。请点击上方「打开原 PDF」查看原版图文。"
                : "本页暂无可显示的文本内容。";
            return root.renderMarkdownHtml(emptyNote);
        }
        return root.renderMarkdownHtml(md);
    }

    function baselineSummaryPairs() {
        var b = (root.contentData && root.contentData.baseline) ? root.contentData.baseline : null;
        if (!b) return [];
        var out = [];
        if (b.modelDetection) {
            out.push({ k: "代码更新阈值", v: String(b.modelDetection.codeCutoverDate || "2023-11-29") });
            if (b.modelDetection.citation) out.push({ k: "版本判定依据", v: String(b.modelDetection.citation) });
        }
        if (b.hardware) {
            if (b.hardware.jointCount) out.push({ k: "标准关节数", v: String(b.hardware.jointCount) + " 个" });
            if (b.hardware.mainController) out.push({ k: "主控规格", v: String(b.hardware.mainController) });
        }
        if (b.bootBehavior) {
            if (b.bootBehavior.servoLockAfterPowerOnSeconds) {
                out.push({ k: "上电加锁时长", v: String(b.bootBehavior.servoLockAfterPowerOnSeconds) + " 秒" });
            }
            if (b.bootBehavior.emergencyKeyEffect) {
                out.push({ k: "急停按键行为", v: String(b.bootBehavior.emergencyKeyEffect) });
            }
        }
        return out;
    }

    // 顶部标题与源文件操作栏
    Item {
        visible: root.item !== null && root.errorText.length === 0
        Layout.fillWidth: true
        implicitHeight: headerCol.implicitHeight + 28

        ColumnLayout {
            id: headerCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 16
            anchors.rightMargin: 16
            anchors.topMargin: 14
            spacing: 10

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    visible: root.narrowMode
                    text: "返回目录"
                    iconName: "chevron.left"
                    kind: "secondary"
                    small: true
                    onClicked: root.backRequested()
                }
                Pill {
                    text: root.item ? String(root.item.layer || "") : ""
                    tone: "accent"
                }
                Text {
                    Layout.fillWidth: true
                    text: root.item ? String(root.item.title || root.item.id || "") : ""
                    color: pal.text
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                    wrapMode: Text.Wrap
                }
            }

            Text {
                visible: !!(root.item && (root.item.subtitle || root.primarySource))
                Layout.fillWidth: true
                text: {
                    var parts = [];
                    if (root.item && root.item.subtitle) parts.push(String(root.item.subtitle));
                    if (root.primarySource) parts.push("源文件：" + root.sourceDisplayPath(root.primarySource));
                    return parts.join(" · ");
                }
                color: pal.muted
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }

            Flow {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    visible: root.pdfSource !== null
                    text: "打开原 PDF"
                    iconName: "doc.text"
                    kind: "primary"
                    enabled: root.localFilesAvailable
                    onClicked: if (root.pdfSource) app.kb_open_local_source(root.pdfSource.root, root.pdfSource.relativePath)
                }
                Btn {
                    visible: root.primarySource !== null
                    text: root.primarySource && root.primarySource.kind === "json" ? "打开源 JSON" : "打开源 Markdown"
                    iconName: "book"
                    kind: root.pdfSource === null ? "primary" : "secondary"
                    small: root.pdfSource !== null
                    enabled: root.localFilesAvailable
                    onClicked: if (root.primarySource) app.kb_open_local_source(root.primarySource.root, root.primarySource.relativePath)
                }
                Btn {
                    visible: root.revealSource !== null
                    text: "定位文件夹"
                    iconName: "square.and.arrow.up"
                    kind: "secondary"
                    small: true
                    enabled: root.localFilesAvailable
                    onClicked: if (root.revealSource) app.kb_reveal_local_source(root.revealSource.root, root.revealSource.relativePath)
                }
                Btn {
                    visible: root.revealSource !== null
                    text: "复制路径"
                    iconName: "doc.on.doc"
                    kind: "ghost"
                    small: true
                    onClicked: if (root.revealSource) app.copy_to_pasteboard(root.sourceDisplayPath(root.revealSource))
                }
                Btn {
                    visible: root.contentFormat === "markdown" || root.contentFormat.indexOf("k1_") === 0 || root.contentFormat === "k2_experiment" || root.contentFormat === "k4_case"
                    text: root.showRawText ? "切回排版视图" : "查看原文源码"
                    iconName: "terminal"
                    kind: "ghost"
                    small: true
                    onClicked: root.toggleRawText()
                }
            }
        }
    }

    Rectangle {
        visible: root.item !== null
        Layout.fillWidth: true
        implicitHeight: 1
        color: pal.line
    }

    // 主阅读滚动区
    Flickable {
        id: readerFlick
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        contentWidth: width
        contentHeight: bodyCol.implicitHeight + 32
        boundsBehavior: Flickable.StopAtBounds
        boundsMovement: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        onContentHeightChanged: {
            if (contentY > Math.max(0, contentHeight - height)) {
                contentY = 0;
            }
        }

        ColumnLayout {
            id: bodyCol
            x: 16
            y: 16
            width: Math.max(120, readerFlick.width - 32)
            spacing: 12

            RowLayout {
                visible: root.loading
                Layout.fillWidth: true
                spacing: 8
                Spinner { size: 14; color: pal.accent }
                Text { text: "正在读取原文件内容…"; color: pal.muted; font.pixelSize: 14 }
            }

            Callout {
                visible: !root.loading && root.errorText.length > 0
                Layout.fillWidth: true
                tone: "fail"
                symbol: "exclamationmark.triangle"
                text: "读取失败：" + root.errorText
            }

            EmptyState {
                visible: !root.loading && root.item === null && root.errorText.length === 0
                Layout.fillWidth: true
                symbol: "book"
                title: "选择一条课程资料开始阅读"
                detail: "可在左侧切换官方手册、设备与接口档案、课程实验或故障案例，点击条目即可查看完整原文并打开本地源文件。"
            }

            // ---------- K3: Markdown 原文 ----------
            ColumnLayout {
                visible: !root.loading && root.item !== null && root.contentFormat === "markdown"
                Layout.fillWidth: true
                spacing: 12

                Callout {
                    visible: Boolean(root.navObj && (root.navObj.needsLook || Number(root.navObj.missingFigures || 0) > 0))
                    Layout.fillWidth: true
                    tone: "info"
                    symbol: "photo"
                    text: root.pdfSource
                        ? "当前页面包含官方示意图或截图，如需查看高清配图请点击上方「打开原 PDF」。"
                        : "当前页面包含原手册配图，可在源文件中查看完整内容。"
                }

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: mdEdit.contentHeight + 24
                    radius: 8
                    color: root.showRawText ? pal.terminalBg : "transparent"
                    border.width: root.showRawText ? 1 : 0
                    border.color: pal.line

                    TextEdit {
                        id: mdEdit
                        x: root.showRawText ? 12 : 4
                        y: root.showRawText ? 12 : 4
                        width: parent.width - (root.showRawText ? 24 : 8)
                        height: contentHeight
                        readOnly: true
                        selectByMouse: true
                        persistentSelection: true
                        activeFocusOnPress: true
                        wrapMode: TextEdit.Wrap
                        textFormat: root.showRawText ? TextEdit.PlainText : TextEdit.RichText
                        text: root.markdownDisplayText()
                        color: root.showRawText ? pal.terminalText : pal.text
                        selectionColor: pal.accent
                        selectedTextColor: pal.accentInk
                        font.pixelSize: 14
                        font.family: root.showRawText ? "Consolas" : "Microsoft YaHei UI"
                        cursorVisible: false
                        onLinkActivated: function(link) {
                            if (typeof app !== "undefined" && app) {
                                app.copy_to_pasteboard(String(link || ""));
                            }
                        }

                        Menu {
                            id: mdCtxMenu
                            MenuItem {
                                text: "复制"
                                font.pixelSize: 13
                                enabled: mdEdit.selectedText.length > 0
                                onTriggered: {
                                    mdEdit.copy();
                                    if (typeof app !== "undefined" && app) app.toast("已复制", "", "ok");
                                }
                            }
                            MenuItem {
                                text: "全选"
                                font.pixelSize: 13
                                onTriggered: {
                                    mdEdit.forceActiveFocus();
                                    mdEdit.selectAll();
                                }
                            }
                            MenuItem {
                                text: "复制原文 Markdown"
                                font.pixelSize: 13
                                onTriggered: {
                                    if (typeof app !== "undefined" && app && root.contentObj) {
                                        app.copy_to_pasteboard(String(root.contentObj.rawText || root.contentObj.markdown || ""));
                                    }
                                }
                            }
                            background: Rectangle {
                                implicitWidth: 168
                                color: pal.panel
                                border.width: 1
                                border.color: pal.line
                                radius: 6
                            }
                        }

                        TapHandler {
                            acceptedButtons: Qt.RightButton
                            onTapped: {
                                mdEdit.forceActiveFocus();
                                mdCtxMenu.popup();
                            }
                        }
                    }
                }
            }

            // ---------- 原文 JSON 源码模式（K1 / K2 / K4 切换查看原文本时） ----------
            Rectangle {
                visible: !root.loading && root.item !== null && root.contentFormat !== "markdown" && root.showRawText
                Layout.fillWidth: true
                implicitHeight: rawEdit.contentHeight + 24
                radius: 8
                color: pal.terminalBg
                border.width: 1
                border.color: pal.line
                TextEdit {
                    id: rawEdit
                    x: 12; y: 12
                    width: parent.width - 24
                    height: contentHeight
                    readOnly: true
                    selectByMouse: true
                    wrapMode: TextEdit.Wrap
                    textFormat: TextEdit.PlainText
                    text: root.contentObj ? String(root.contentObj.rawText || "") : ""
                    color: pal.terminalText
                    selectionColor: pal.accent
                    selectedTextColor: pal.accentInk
                    font.pixelSize: 13
                    font.family: "Consolas"
                    cursorVisible: false
                }
            }

            // ---------- K1: 机型档案 ----------
            ColumnLayout {
                id: k1ProfileSection
                visible: !root.loading && root.item !== null && root.contentFormat === "k1_profile" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                readonly property var sb: (root.contentData && root.contentData.softwareBaseline) ? root.contentData.softwareBaseline : {}
                readonly property var hb: (root.contentData && root.contentData.hardwareBaseline) ? root.contentData.hardwareBaseline : {}

                SectionTitle { symbol: "cpu"; text: "软件环境基线" }
                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: sbCol.implicitHeight + 24
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: sbCol
                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                        anchors.margins: 12
                        spacing: 8
                        Text {
                            Layout.fillWidth: true
                            text: "操作系统：" + (k1ProfileSection.sb.os || "—")
                                  + "  ·  ROS 发行版：" + (k1ProfileSection.sb.rosDistro || "—")
                                  + "  ·  默认 Python：" + (k1ProfileSection.sb.preferredPython || "—")
                            color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(k1ProfileSection.sb.pythonNote)
                            Layout.fillWidth: true
                            text: String(k1ProfileSection.sb.pythonNote || "")
                            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "代码基线日期：" + (k1ProfileSection.sb.codeCutoverDate || "2023-11-29")
                                  + "  ·  启动脚本：" + (k1ProfileSection.sb.startupScript || "—")
                            color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: L.list(k1ProfileSection.sb.workspaceCandidates).length > 0
                            Layout.fillWidth: true
                            text: "工作空间目录：" + L.list(k1ProfileSection.sb.workspaceCandidates).join(" / ")
                            color: pal.muted; font.pixelSize: 13; font.family: "Consolas"; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: L.list(k1ProfileSection.sb.zeroPointPaths).length > 0
                            Layout.fillWidth: true
                            text: "零点参数路径：" + L.list(k1ProfileSection.sb.zeroPointPaths).join("；")
                            color: pal.muted; font.pixelSize: 13; font.family: "Consolas"; wrapMode: Text.Wrap
                        }
                    }
                }

                SectionTitle { symbol: "gearshape"; text: "硬件与传感器基线" }
                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: hbCol.implicitHeight + 24
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: hbCol
                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                        anchors.margins: 12
                        spacing: 8
                        Text {
                            Layout.fillWidth: true
                            text: "主控主机：" + (k1ProfileSection.hb.mainController || "—")
                                  + "  ·  舵机数：" + (k1ProfileSection.hb.expectedServoCount || 22)
                            color: pal.text; font.pixelSize: 14; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(k1ProfileSection.hb.depthCamera)
                            Layout.fillWidth: true
                            text: "头部深度相机：" + ((k1ProfileSection.hb.depthCamera && k1ProfileSection.hb.depthCamera.model) || "Intel RealSense D435")
                                  + "（" + ((k1ProfileSection.hb.depthCamera && k1ProfileSection.hb.depthCamera.colorTopic) || "") + "）"
                            color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(k1ProfileSection.hb.depthCamera && k1ProfileSection.hb.depthCamera.usbNote)
                            Layout.fillWidth: true
                            text: String((k1ProfileSection.hb.depthCamera && k1ProfileSection.hb.depthCamera.usbNote) || "")
                            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(k1ProfileSection.hb.chinCamera)
                            Layout.fillWidth: true
                            text: "下巴相机：设备 " + ((k1ProfileSection.hb.chinCamera && k1ProfileSection.hb.chinCamera.device) || "/dev/usb_cam")
                                  + " · 话题 " + ((k1ProfileSection.hb.chinCamera && k1ProfileSection.hb.chinCamera.topic) || "/chin_camera/image")
                                  + "（最低健康频率 " + ((k1ProfileSection.hb.chinCamera && k1ProfileSection.hb.chinCamera.minHealthyHz) || 5) + " Hz）"
                            color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(k1ProfileSection.hb.battery)
                            Layout.fillWidth: true
                            text: "电池阈值：标称 " + ((k1ProfileSection.hb.battery && k1ProfileSection.hb.battery.nominalV) || 11.1) + " V"
                                  + " · 告警 < " + ((k1ProfileSection.hb.battery && k1ProfileSection.hb.battery.warnBelowV) || 11.5) + " V"
                                  + " · 欠压 < " + ((k1ProfileSection.hb.battery && k1ProfileSection.hb.battery.failBelowV) || 10.8) + " V"
                            color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                    }
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.citations : null).length > 0
                    symbol: "book"
                    text: "官方出处"
                }
                Repeater {
                    model: L.list(root.contentData ? root.contentData.citations : null)
                    delegate: Text {
                        required property var modelData
                        Layout.fillWidth: true
                        text: "• " + String(modelData)
                        color: pal.muted
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                }
            }

            // ---------- K1: BodyHub 状态机 ----------
            ColumnLayout {
                visible: !root.loading && root.item !== null && root.contentFormat === "k1_state_machine" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: smMetaCol.implicitHeight + 24
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: smMetaCol
                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                        anchors.margins: 12
                        spacing: 6
                        Text {
                            Layout.fillWidth: true
                            text: "状态话题：" + (root.contentData ? (root.contentData.statusTopic || "") : "")
                                  + "  ·  安全修复允许状态：" + L.list(root.contentData ? root.contentData.safeRepairStates : null).join(" / ")
                            color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(root.contentData && root.contentData.transitions && root.contentData.transitions.stop)
                            Layout.fillWidth: true
                            text: "stop 流转：" + ((root.contentData && root.contentData.transitions && root.contentData.transitions.stop) || "")
                            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !!(root.contentData && root.contentData.transitions && root.contentData.transitions.reset)
                            Layout.fillWidth: true
                            text: "reset 流转：" + ((root.contentData && root.contentData.transitions && root.contentData.transitions.reset) || "")
                            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                    }
                }

                Repeater {
                    model: L.list(root.contentData ? root.contentData.states : null)
                    delegate: Rectangle {
                        required property var modelData
                        Layout.fillWidth: true
                        implicitHeight: stRow.implicitHeight + 20
                        radius: 8
                        color: modelData.focused ? pal.panelAlt : pal.panel
                        border.width: modelData.focused ? 2 : 1
                        border.color: modelData.focused ? pal.accent : pal.line
                        ColumnLayout {
                            id: stRow
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 4
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                Pill { text: String(modelData.code || ""); tone: modelData.focused ? "accent" : "muted" }
                                Text {
                                    Layout.fillWidth: true
                                    text: String(modelData.name || "")
                                    color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold; font.family: "Consolas"
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                text: String(modelData.meaning || "")
                                color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                            }
                        }
                    }
                }
            }

            // ---------- K1: 控制接口 ----------
            ColumnLayout {
                visible: !root.loading && root.item !== null && root.contentFormat === "k1_interface" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                Flow {
                    Layout.fillWidth: true
                    spacing: 8
                    Pill { text: root.contentData ? String(root.contentData.kind || "service") : ""; tone: "blue" }
                    Pill { text: root.contentData ? String(root.contentData.riskLevel || "") : ""; tone: root.riskTone(root.contentData ? root.contentData.riskLevel : "") }
                    Pill { text: root.sideEffectLabel(root.contentData ? root.contentData.sideEffectClass : ""); tone: "muted" }
                }

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: ifaceCol.implicitHeight + 24
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: ifaceCol
                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                        anchors.margins: 12
                        spacing: 8
                        Text {
                            Layout.fillWidth: true
                            text: "消息 / 服务类型：" + (root.contentData ? String(root.contentData.type || "—") : "—")
                            color: pal.text; font.pixelSize: 14; font.family: "Consolas"; wrapMode: Text.Wrap
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "数据来源：" + (root.contentData ? String(root.contentData.dataSource || "—") : "—")
                            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                        Text {
                            Layout.fillWidth: true
                            text: root.contentData ? String(root.contentData.note || "") : ""
                            color: pal.text; font.pixelSize: 14; wrapMode: Text.Wrap
                        }
                    }
                }
            }

            // ---------- K1: ROS 节点 ----------
            ColumnLayout {
                visible: !root.loading && root.item !== null && root.contentFormat === "k1_ros_node" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                Callout {
                    visible: !!(root.contentData && root.contentData.selfcheckHint)
                    Layout.fillWidth: true
                    tone: "info"
                    symbol: "info.circle"
                    text: "排查提示：" + (root.contentData ? String(root.contentData.selfcheckHint || "") : "")
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.publications : null).length > 0
                    symbol: "activity"
                    text: "发布话题（Publications）"
                }
                Repeater {
                    model: L.list(root.contentData ? root.contentData.publications : null)
                    delegate: Rectangle {
                        required property var modelData
                        readonly property bool focused: !!(root.contentData && root.contentData.focusTopic && String(modelData.topic || "") === String(root.contentData.focusTopic))
                        Layout.fillWidth: true
                        implicitHeight: pubCol.implicitHeight + 20
                        radius: 8
                        color: focused ? pal.panelAlt : pal.panel
                        border.width: focused ? 2 : 1
                        border.color: focused ? pal.accent : pal.line
                        ColumnLayout {
                            id: pubCol
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 4
                            Text {
                                Layout.fillWidth: true
                                text: String(modelData.topic || "")
                                color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold; font.family: "Consolas"; wrapMode: Text.Wrap
                            }
                            Text {
                                Layout.fillWidth: true
                                text: (modelData.purpose ? String(modelData.purpose) + "  ·  " : "") + String(modelData.type || "")
                                color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                            }
                        }
                    }
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.services : null).length > 0
                    symbol: "bolt"
                    text: "提供服务（Services）"
                }
                Repeater {
                    model: L.list(root.contentData ? root.contentData.services : null)
                    delegate: Rectangle {
                        required property var modelData
                        readonly property bool focused: !!(root.contentData && root.contentData.focusTopic && String(modelData.name || "") === String(root.contentData.focusTopic))
                        Layout.fillWidth: true
                        implicitHeight: srvCol.implicitHeight + 20
                        radius: 8
                        color: focused ? pal.panelAlt : pal.panel
                        border.width: focused ? 2 : 1
                        border.color: focused ? pal.accent : pal.line
                        ColumnLayout {
                            id: srvCol
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 4
                            Text {
                                Layout.fillWidth: true
                                text: String(modelData.name || "")
                                color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold; font.family: "Consolas"; wrapMode: Text.Wrap
                            }
                            Text {
                                Layout.fillWidth: true
                                text: (modelData.purpose ? String(modelData.purpose) + "  ·  " : "") + String(modelData.type || "")
                                color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                            }
                        }
                    }
                }
            }

            // ---------- K1: 官方基线 ----------
            ColumnLayout {
                visible: !root.loading && root.item !== null && root.contentFormat === "k1_baseline" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                Repeater {
                    model: root.baselineSummaryPairs()
                    delegate: Rectangle {
                        required property var modelData
                        Layout.fillWidth: true
                        implicitHeight: bpCol.implicitHeight + 20
                        radius: 8
                        color: pal.panelAlt
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: bpCol
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 4
                            Text { text: String(modelData.k || ""); color: pal.muted; font.pixelSize: 13; font.weight: Font.DemiBold }
                            Text { Layout.fillWidth: true; text: String(modelData.v || ""); color: pal.text; font.pixelSize: 14; wrapMode: Text.Wrap }
                        }
                    }
                }

                Text {
                    Layout.fillWidth: true
                    text: "可点击上方「查看原文源码」或「打开源 JSON」查阅完整 official-baseline.json 判据映射。"
                    color: pal.muted
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
            }

            // ---------- K2: 课程实验 ----------
            ColumnLayout {
                visible: !root.loading && root.item !== null && root.contentFormat === "k2_experiment" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                Text {
                    Layout.fillWidth: true
                    text: root.contentData ? String(root.contentData.summary || "") : ""
                    color: pal.text
                    font.pixelSize: 14
                    lineHeight: 1.4
                    wrapMode: Text.Wrap
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.requiredChecks : null).length > 0
                    symbol: "checkmark.circle"
                    text: "实验前必需检查项"
                }
                Flow {
                    visible: L.list(root.contentData ? root.contentData.requiredChecks : null).length > 0
                    Layout.fillWidth: true
                    spacing: 6
                    Repeater {
                        model: L.list(root.contentData ? root.contentData.requiredChecks : null)
                        delegate: Pill { required property var modelData; text: String(modelData); tone: "blue" }
                    }
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.keyTopics : null).length > 0
                    symbol: "activity"
                    text: "关键话题与服务"
                }
                Rectangle {
                    visible: L.list(root.contentData ? root.contentData.keyTopics : null).length > 0
                             || L.list(root.contentData ? root.contentData.keyServices : null).length > 0
                    Layout.fillWidth: true
                    implicitHeight: k2RosCol.implicitHeight + 24
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: k2RosCol
                        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                        anchors.margins: 12
                        spacing: 6
                        Text {
                            visible: L.list(root.contentData ? root.contentData.keyTopics : null).length > 0
                            Layout.fillWidth: true
                            text: "Topics: " + L.list(root.contentData ? root.contentData.keyTopics : null).join("  |  ")
                            color: pal.text; font.pixelSize: 13; font.family: "Consolas"; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: L.list(root.contentData ? root.contentData.keyServices : null).length > 0
                            Layout.fillWidth: true
                            text: "Services: " + L.list(root.contentData ? root.contentData.keyServices : null).join("  |  ")
                            color: pal.muted; font.pixelSize: 13; font.family: "Consolas"; wrapMode: Text.Wrap
                        }
                        Text {
                            visible: L.list(root.contentData ? root.contentData.relatedPackages : null).length > 0
                            Layout.fillWidth: true
                            text: "关联功能包：" + L.list(root.contentData ? root.contentData.relatedPackages : null).join("、")
                            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                        }
                    }
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.commonPitfalls : null).length > 0
                    symbol: "exclamationmark.triangle"
                    text: "课程常见排障要点"
                }
                Repeater {
                    model: L.list(root.contentData ? root.contentData.commonPitfalls : null)
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 8
                        Icon {
                            Layout.alignment: Qt.AlignTop
                            Layout.topMargin: 3
                            name: "exclamationmark.triangle"
                            color: pal.warn
                            size: 12
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(modelData)
                            color: pal.text
                            font.pixelSize: 14
                            lineHeight: 1.35
                            wrapMode: Text.Wrap
                        }
                    }
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.relatedManualDocsResolved : null).length > 0
                    symbol: "book"
                    text: "关联课程手册与摘要（点击直达阅读）"
                }
                Flow {
                    visible: L.list(root.contentData ? root.contentData.relatedManualDocsResolved : null).length > 0
                    Layout.fillWidth: true
                    spacing: 8
                    Repeater {
                        model: L.list(root.contentData ? root.contentData.relatedManualDocsResolved : null)
                        delegate: Btn {
                            required property var modelData
                            text: String(modelData.title || modelData.doc || "")
                            iconName: "doc.text"
                            kind: "secondary"
                            small: true
                            enabled: Boolean(modelData.available)
                            onClicked: root.jumpToManual(String(modelData.doc || ""))
                        }
                    }
                }
            }

            // ---------- K4: 故障案例（内联完整展示） ----------
            ColumnLayout {
                id: k4CaseSection
                visible: !root.loading && root.item !== null && root.contentFormat === "k4_case" && !root.showRawText && root.contentData !== null
                Layout.fillWidth: true
                spacing: 12

                readonly property int k4Attempts: (root.contentData && root.contentData.stats && root.contentData.stats.attempts) ? Number(root.contentData.stats.attempts) : 0
                readonly property int k4Successes: (root.contentData && root.contentData.stats && root.contentData.stats.successes) ? Number(root.contentData.stats.successes) : 0

                Flow {
                    Layout.fillWidth: true
                    spacing: 8
                    Pill { text: root.contentData ? String(root.contentData.component || "通用") : "通用"; tone: "muted" }
                    Pill { visible: Boolean(root.contentData && root.contentData.degraded === true); text: "暂停自动采用"; tone: "fail" }
                    Pill {
                        visible: !(root.contentData && root.contentData.degraded === true)
                        text: root.contentData && root.contentData.autoRepairable === true ? "可自动" : "人工处理"
                        tone: root.contentData && root.contentData.autoRepairable === true ? "accent" : "blue"
                    }
                    Pill { text: root.contentData && root.contentData.source === "seed" ? "预置案例" : "现场习得"; tone: "muted" }
                }

                Text {
                    Layout.fillWidth: true
                    text: {
                        var p = [];
                        p.push(k4CaseSection.k4Attempts > 0 ? ("历史成功 " + k4CaseSection.k4Successes + "/" + k4CaseSection.k4Attempts) : "尚无运行记录");
                        if (root.contentData && root.contentData.updatedAt) p.push("更新于 " + fmt.dateTimeIso(String(root.contentData.updatedAt)));
                        if (root.contentData && root.contentData.cooldownMs) p.push("冷却 " + Math.floor(Number(root.contentData.cooldownMs) / 60000) + " 分钟");
                        if (root.contentData && Number(root.contentData.recurrences || 0) > 0) p.push("复发 " + root.contentData.recurrences + " 次");
                        return p.join(" · ");
                    }
                    color: pal.muted
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }

                SectionTitle { symbol: "bolt"; text: "修复剧本" }
                Text {
                    visible: L.list(root.contentData ? root.contentData.playbook : null).length === 0
                    Layout.fillWidth: true
                    text: "无自动执行动作，建议按现场步骤人工排查。"
                    color: pal.muted
                    font.pixelSize: 14
                }
                Repeater {
                    model: L.list(root.contentData ? root.contentData.playbook : null)
                    delegate: Rectangle {
                        required property var modelData
                        required property int index
                        Layout.fillWidth: true
                        implicitHeight: pbCol.implicitHeight + 20
                        radius: 8
                        color: pal.panelAlt
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: pbCol
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 4
                            Text {
                                Layout.fillWidth: true
                                text: String(index + 1) + ". " + String((modelData && modelData.action) || "")
                                color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold; font.family: "Consolas"; wrapMode: Text.Wrap
                            }
                            Text {
                                visible: !!(modelData && modelData.note)
                                Layout.fillWidth: true
                                text: String((modelData && modelData.note) || "")
                                color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
                            }
                        }
                    }
                }

                SectionTitle {
                    visible: !!(root.contentData && root.contentData.preconditions)
                    symbol: "lock"
                    text: "前置条件"
                }
                Text {
                    visible: !!(root.contentData && root.contentData.preconditions)
                    Layout.fillWidth: true
                    text: root.contentData && root.contentData.preconditions ? L.compact(root.contentData.preconditions) : ""
                    color: pal.muted; font.pixelSize: 13; font.family: "Consolas"; wrapMode: Text.Wrap
                }

                SectionTitle {
                    visible: !!(root.contentData && root.contentData.verification)
                    symbol: "checkmark.circle"
                    text: "复检判据"
                }
                Text {
                    visible: !!(root.contentData && root.contentData.verification)
                    Layout.fillWidth: true
                    text: root.contentData && root.contentData.verification ? L.compact(root.contentData.verification) : ""
                    color: pal.muted; font.pixelSize: 13; font.family: "Consolas"; wrapMode: Text.Wrap
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.checkIds : null).length > 0
                    symbol: "activity"
                    text: "关联检查项"
                }
                Flow {
                    visible: L.list(root.contentData ? root.contentData.checkIds : null).length > 0
                    Layout.fillWidth: true
                    spacing: 6
                    Repeater {
                        model: L.list(root.contentData ? root.contentData.checkIds : null)
                        delegate: Pill { required property var modelData; text: String(modelData); tone: "muted" }
                    }
                }

                SectionTitle {
                    visible: !!(root.contentData && root.contentData.notes)
                    symbol: "doc.text"
                    text: "现场备注"
                }
                Text {
                    visible: !!(root.contentData && root.contentData.notes)
                    Layout.fillWidth: true
                    text: root.contentData ? String(root.contentData.notes || "") : ""
                    color: pal.text; font.pixelSize: 14; lineHeight: 1.4; wrapMode: Text.Wrap
                }

                SectionTitle {
                    visible: L.list(root.contentData ? root.contentData.caveats : null).length > 0
                    symbol: "exclamationmark.triangle"
                    text: "注意事项"
                }
                Repeater {
                    model: L.list(root.contentData ? root.contentData.caveats : null)
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 8
                        Icon {
                            Layout.alignment: Qt.AlignTop
                            Layout.topMargin: 3
                            name: "exclamationmark.triangle"
                            color: pal.warn
                            size: 12
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(modelData)
                            color: pal.text; font.pixelSize: 14; lineHeight: 1.35; wrapMode: Text.Wrap
                        }
                    }
                }
            }
        }
    }

    // 底部翻页栏（仅多页官方手册显示）
    Rectangle {
        visible: root.hasPages && root.contentFormat === "markdown"
        Layout.fillWidth: true
        implicitHeight: 1
        color: pal.line
    }
    Item {
        visible: root.hasPages && root.contentFormat === "markdown"
        Layout.fillWidth: true
        implicitHeight: pagerFlow.implicitHeight + 20

        Flow {
            id: pagerFlow
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            anchors.leftMargin: 16
            anchors.rightMargin: 16
            spacing: 8

            Btn {
                text: "上一页"
                iconName: "chevron.left"
                kind: "secondary"
                small: true
                enabled: root.currentPage > 1 && !root.loading
                onClicked: root.openPage(Math.max(1, root.currentPage - 1))
            }
            Text {
                height: 30
                verticalAlignment: Text.AlignVCenter
                text: "第 " + root.currentPage + " / " + root.totalPages + " 页"
                color: pal.text
                font.pixelSize: 13
                font.weight: Font.DemiBold
            }
            Btn {
                text: "下一页"
                iconName: "chevron.right"
                kind: "secondary"
                small: true
                enabled: root.currentPage > 0 && root.currentPage < root.totalPages && !root.loading
                onClicked: root.openPage(Math.min(root.totalPages, root.currentPage + 1))
            }

            Rectangle {
                implicitWidth: 68
                implicitHeight: 30
                radius: 6
                color: pal.panel
                border.width: 1
                border.color: pageInput.activeFocus ? pal.lineStrong : pal.line
                TextField {
                    id: pageInput
                    anchors.fill: parent
                    anchors.leftMargin: 8
                    anchors.rightMargin: 8
                    placeholderText: "页码"
                    placeholderTextColor: pal.muted
                    color: pal.text
                    font.pixelSize: 13
                    background: null
                    padding: 0
                    inputMethodHints: Qt.ImhDigitsOnly
                    onAccepted: {
                        var p = parseInt(text, 10);
                        if (!isNaN(p) && p >= 1 && p <= root.totalPages) {
                            root.openPage(p);
                            text = "";
                        }
                    }
                }
            }
            Btn {
                text: "跳转"
                kind: "secondary"
                small: true
                onClicked: {
                    var p = parseInt(pageInput.text, 10);
                    if (!isNaN(p) && p >= 1 && p <= root.totalPages) {
                        root.openPage(p);
                        pageInput.text = "";
                    }
                }
            }

            Repeater {
                model: L.list(root.citedPages).slice(0, 5)
                delegate: Btn {
                    required property var modelData
                    text: "引用 p." + String(modelData)
                    kind: Number(modelData) === root.currentPage ? "primary" : "ghost"
                    small: true
                    onClicked: root.openPage(Number(modelData))
                }
            }
        }
    }
}
