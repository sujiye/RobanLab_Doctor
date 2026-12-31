import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

ColumnLayout {
    id: root
    property string source: ""
    spacing: 0
    Layout.fillWidth: true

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
            tokens.push("<span style=\"font-family:'Consolas','Microsoft YaHei UI'; font-size:13px; background-color:" + codeBg + "; color:" + codeFg + ";\">&nbsp;" + root._escHtml(code) + "&nbsp;</span>");
            return "\u0000CODE" + idx + "\u0000";
        });
        work = root._escHtml(work);
        work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function(_, label, href) {
            if (!/^(https?:\/\/|mailto:)/i.test(String(href || ""))) return label;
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
        var out = [];
        var cur = "";
        for (var idx = 0; idx < t.length; idx++) {
            if (t.charAt(idx) === "\\" && idx + 1 < t.length && t.charAt(idx + 1) === "|") {
                cur += "|";
                idx += 1;
            } else if (t.charAt(idx) === "|") {
                out.push(cur.trim());
                cur = "";
            } else {
                cur += t.charAt(idx);
            }
        }
        out.push(cur.trim());
        return out;
    }

    function _statusCellStyle(val) {
        var t = String(val || "").trim();
        if (t === "FAIL" || t === "异常" || t === "异常中断" || t === "故障" || t === "不可达" || t === "建议报修换机") {
            return " color:" + String(pal.red) + "; font-weight:700;";
        }
        if (t === "WARN" || t === "注意" || t === "需复检" || t === "待复检" || t === "待观察确认") {
            return " color:" + String(pal.amber) + "; font-weight:700;";
        }
        if (t === "已隔离" || t === "局部受限" || t === "局部受限可用") {
            return " color:" + String(pal.orange) + "; font-weight:700;";
        }
        if (t === "OK" || t === "通过" || t === "通过（人工确认）" || t === "台账人工确认正常" || t === "可用") {
            return " color:" + String(pal.ok) + "; font-weight:700;";
        }
        return "";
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

            if (trimmed.indexOf("```") === 0 || trimmed.indexOf("~~~") === 0) {
                var fence = trimmed.slice(0, 3);
                var codeLines = [];
                i += 1;
                while (i < lines.length && lines[i].trim().indexOf(fence) !== 0) {
                    codeLines.push(lines[i]);
                    i += 1;
                }
                if (i < lines.length) i += 1;
                out.push(
                    "<table width=\"100%\" cellpadding=\"10\" cellspacing=\"0\" style=\"background-color:" + termBg + "; border:1px solid " + lineFg + "; margin-top:8px; margin-bottom:12px;\">"
                    + "<tr><td><pre style=\"margin:0; font-family:'Consolas','Microsoft YaHei UI'; font-size:13px; color:" + termFg + "; white-space:pre-wrap;\">"
                    + root._escHtml(codeLines.join("\n"))
                    + "</pre></td></tr></table>"
                );
                continue;
            }

            var hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
            if (hm) {
                var lvl = hm[1].length;
                var hSize = lvl === 1 ? 21 : (lvl === 2 ? 17 : (lvl === 3 ? 15 : 14));
                var topM = lvl === 1 ? 4 : (lvl === 2 ? 18 : 13);
                var borderCss = lvl <= 2 ? (" border-bottom:1px solid " + lineFg + "; padding-bottom:6px;") : "";
                out.push(
                    "<p style=\"margin-top:" + topM + "px; margin-bottom:10px; font-size:" + hSize + "px; font-weight:700; color:" + textFg + ";" + borderCss + "\">"
                    + root._inlineMd(hm[2].trim())
                    + "</p>"
                );
                i += 1;
                continue;
            }

            if (/^([-*_])\1{2,}$/.test(trimmed)) {
                out.push("<hr style=\"border:0; border-top:1px solid " + lineFg + "; margin:14px 0;\"/>");
                i += 1;
                continue;
            }

            if (trimmed.indexOf("|") >= 0 && i + 1 < lines.length && root._isTableSep(lines[i + 1])) {
                var headers = root._splitTableRow(line);
                i += 2;
                var rows = [];
                while (i < lines.length && lines[i].indexOf("|") >= 0 && lines[i].trim().length > 0) {
                    rows.push(root._splitTableRow(lines[i]));
                    i += 1;
                }
                var tbl = "<table width=\"100%\" cellpadding=\"8\" cellspacing=\"0\" style=\"border-collapse:collapse; margin-top:8px; margin-bottom:14px; border:1px solid " + lineFg + ";\">";
                tbl += "<tr style=\"background-color:" + panelAltBg + ";\">";
                for (var hi = 0; hi < headers.length; hi++) {
                    tbl += "<th align=\"left\" style=\"border:1px solid " + lineFg + "; font-size:13px; font-weight:700; color:" + textFg + ";\">" + root._inlineMd(headers[hi]) + "</th>";
                }
                tbl += "</tr>";
                for (var ri = 0; ri < rows.length; ri++) {
                    var rowBg = (ri % 2 === 1) ? (" style=\"background-color:" + panelAltBg + ";\"") : "";
                    tbl += "<tr" + rowBg + ">";
                    for (var ci = 0; ci < headers.length; ci++) {
                        var cellVal = ci < rows[ri].length ? rows[ri][ci] : "";
                        var extraCss = root._statusCellStyle(cellVal);
                        tbl += "<td style=\"border:1px solid " + lineFg + "; font-size:13px; color:" + textFg + "; line-height:155%;" + extraCss + "\">" + root._inlineMd(cellVal) + "</td>";
                    }
                    tbl += "</tr>";
                }
                tbl += "</table>";
                out.push(tbl);
                continue;
            }

            if (trimmed.indexOf(">") === 0) {
                var qLines = [];
                while (i < lines.length && lines[i].trim().indexOf(">") === 0) {
                    qLines.push(lines[i].trim().replace(/^>\s?/, ""));
                    i += 1;
                }
                out.push(
                    "<table width=\"100%\" cellpadding=\"10\" cellspacing=\"0\" style=\"background-color:" + panelAltBg + "; border-left:3px solid " + accentFg + "; margin-top:6px; margin-bottom:12px;\">"
                    + "<tr><td style=\"font-size:14px; color:" + mutedFg + "; line-height:165%;\">"
                    + qLines.map(function(ql) { return root._inlineMd(ql); }).join("<br/>")
                    + "</td></tr></table>"
                );
                continue;
            }

            var listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
            if (listMatch) {
                var itemsHtml = [];
                while (i < lines.length) {
                    var lm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
                    if (!lm) break;
                    var indentPx = Math.min(48, Math.floor(lm[1].length / 2) * 18);
                    var marker = (/^\d/.test(lm[2])) ? lm[2] : "•";
                    itemsHtml.push(
                        "<p style=\"margin-top:4px; margin-bottom:6px; margin-left:" + (indentPx + 6) + "px; line-height:170%; font-size:14px; color:" + textFg + ";\">"
                        + "<span style=\"color:" + mutedFg + "; font-weight:700;\">" + root._escHtml(marker) + "&nbsp;&nbsp;</span>"
                        + root._inlineMd(lm[3])
                        + "</p>"
                    );
                    i += 1;
                }
                out.push(itemsHtml.join(""));
                continue;
            }

            var para = [];
            while (i < lines.length) {
                var pl = lines[i];
                var pt = pl.trim();
                if (!pt) break;
                if (pt.indexOf("```") === 0 || pt.indexOf("~~~") === 0 || /^#{1,6}\s+/.test(pt) || /^([-*_])\1{2,}$/.test(pt)
                    || pt.indexOf(">") === 0 || /^(\s*)([-*+]|\d+[.)])\s+/.test(pl)
                    || (pt.indexOf("|") >= 0 && i + 1 < lines.length && root._isTableSep(lines[i + 1]))) {
                    break;
                }
                para.push(pt);
                i += 1;
            }
            out.push(
                "<p style=\"margin-top:4px; margin-bottom:10px; line-height:170%; font-size:14px; color:" + textFg + ";\">"
                + para.map(function(pl) { return root._inlineMd(pl); }).join("<br/>")
                + "</p>"
            );
        }

        return "<div style=\"font-family:'Microsoft YaHei UI'; font-size:14px; color:" + textFg + ";\">" + out.join("") + "</div>";
    }

    TextEdit {
        id: viewer
        Layout.fillWidth: true
        readOnly: true
        selectByMouse: true
        persistentSelection: true
        activeFocusOnPress: true
        wrapMode: TextEdit.Wrap
        textFormat: TextEdit.RichText
        text: root.renderMarkdownHtml(root.source)
        color: pal.text
        font.family: "Microsoft YaHei UI"
        font.pixelSize: 14
        selectionColor: pal.accent
        selectedTextColor: pal.accentInk
        cursorVisible: false
        onLinkActivated: function(link) {
            if (/^(https?:\/\/|mailto:)/i.test(String(link || ""))) Qt.openUrlExternally(link);
        }

        Menu {
            id: contextMenu
            MenuItem {
                text: "复制"
                font.pixelSize: 13
                enabled: viewer.selectedText.length > 0
                onTriggered: {
                    viewer.copy();
                    if (typeof app !== "undefined" && app) app.toast("已复制", "", "ok");
                }
            }
            MenuItem {
                text: "全选"
                font.pixelSize: 13
                onTriggered: {
                    viewer.forceActiveFocus();
                    viewer.selectAll();
                }
            }
            MenuItem {
                text: "复制全部原文"
                font.pixelSize: 13
                onTriggered: {
                    if (typeof app !== "undefined" && app) app.copy_to_pasteboard(root.source);
                }
            }
            background: Rectangle {
                implicitWidth: 160
                color: pal.panel
                border.width: 1
                border.color: pal.line
                radius: 6
            }
        }

        TapHandler {
            acceptedButtons: Qt.RightButton
            onTapped: function(eventPoint) {
                viewer.forceActiveFocus();
                contextMenu.popup();
            }
        }
    }
}
