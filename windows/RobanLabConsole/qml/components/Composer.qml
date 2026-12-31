import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Dialogs
import "../labels.js" as L

Item {
    id: root
    objectName: "composerRoot"
    readonly property var st: app.stateStore.data
    readonly property string stText: app.composerText || ""
    readonly property var meta: app.intent_meta(stText)
    readonly property bool showSlash: stText.startsWith("/") && stText.indexOf(" ") < 0 && stText.indexOf("\n") < 0
    readonly property var slashCandidates: showSlash ? L.list(app.slash_matches(stText)).slice(0, 7) : []
    readonly property var running: st.runningRun || null
    readonly property var pending: L.list(st.pendingImages)
    readonly property bool inspectorOpen: st.inspectorVisible === true
    // 详情栏收起时输入区跟随对话区铺满主内容宽度；展开详情栏时保留 1080 居中阅读宽度。
    readonly property real innerWidth: root.inspectorOpen
        ? Math.min(1080, Math.max(320, root.width - 48))
        : Math.max(320, root.width - 48)
    property bool focusPulse: false

    Timer {
        id: focusPulseTimer
        interval: 2200
        repeat: false
        onTriggered: root.focusPulse = false
    }

    implicitHeight: outer.implicitHeight + 24

    Rectangle {
        anchors.fill: parent
        color: pal.bg
        opacity: 0.96
    }
    Rectangle {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        height: 1
        color: pal.line
    }

    ColumnLayout {
        id: outer
        objectName: "composerOuter"
        x: root.inspectorOpen ? Math.max(24, (root.width - width) / 2) : 24
        y: 12
        width: root.innerWidth
        spacing: 8

        // 斜杠命令提示菜单（保留给熟练用户）
        Rectangle {
            visible: root.showSlash && root.slashCandidates.length > 0
            Layout.fillWidth: true
            Layout.preferredHeight: slashCol.implicitHeight + 10
            radius: 10
            color: pal.panel
            border.width: 1
            border.color: pal.lineStrong
            Column {
                id: slashCol
                x: 0; y: 5
                width: parent.width
                Repeater {
                    model: root.slashCandidates
                    delegate: Rectangle {
                        required property var modelData
                        width: slashCol.width
                        height: 34
                        color: slashMouse.containsMouse ? pal.panelAlt : "transparent"
                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 12
                            anchors.rightMargin: 12
                            spacing: 10
                            Icon { name: modelData.symbol; color: pal.muted; size: 14 }
                            Text {
                                text: "/" + modelData.name
                                color: pal.text
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                                font.family: "Consolas"
                            }
                            Text {
                                Layout.fillWidth: true
                                text: modelData.detail
                                color: pal.muted
                                font.pixelSize: 13
                                elide: Text.ElideRight
                            }
                        }
                        MouseArea {
                            id: slashMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                app.set_composer_text("/" + modelData.name + " ");
                                area.forceActiveFocus();
                            }
                        }
                    }
                }
            }
        }

        // 输入框主卡片（支持文件拖放图片）
        ShadowCard {
            id: composerCard
            objectName: "composerCard"
            Layout.fillWidth: true
            radius: 12
            fillColor: pal.panel
            strokeColor: (dropArea.containsDrag || root.focusPulse || area.activeFocus) ? pal.blue : pal.line
            strokeWidth: (dropArea.containsDrag || root.focusPulse || area.activeFocus) ? 2 : 1
            shadowOpacity: (root.focusPulse || area.activeFocus) ? 0.14 : 0.08
            implicitHeight: cardCol.implicitHeight + 24

            DropArea {
                id: dropArea
                anchors.fill: parent
                onEntered: function(drag) {
                    if (drag.hasUrls) drag.accept(Qt.CopyAction);
                    else drag.accepted = false;
                }
                onDropped: function(drop) {
                    if (!drop.hasUrls) return;
                    var paths = [];
                    for (var i = 0; i < drop.urls.length; i++) {
                        paths.push(String(drop.urls[i]));
                    }
                    if (paths.length > 0) app.add_pending_images(paths);
                }
            }

            ColumnLayout {
                id: cardCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.leftMargin: 14
                anchors.rightMargin: 14
                anchors.topMargin: 12
                spacing: 10

                // 运行中状态条
                RowLayout {
                    visible: root.st.hasRunningRun
                    Layout.fillWidth: true
                    spacing: 8
                    Spinner { size: 12; color: pal.accent }
                    Text {
                        Layout.fillWidth: true
                        text: root.running
                            ? ("正在运行：" + root.running.label)
                            : ((root.st.motion && root.st.motion.executing)
                                ? ("运动测试运行中：" + (root.st.motion.executingTestId || "当前计划"))
                                : "任务运行中…")
                        color: pal.muted
                        font.pixelSize: 13
                        elide: Text.ElideRight
                    }
                    Btn {
                        text: (root.st.motion && root.st.motion.executing && root.running === null) ? "立即取消运动" : "停止运行…"
                        kind: "secondary"
                        small: true
                        onClicked: (root.st.motion && root.st.motion.executing && root.running === null) ? app.motion_cancel() : app.request_cancel_run()
                    }
                }

                // 待发送现场图缩略图预览区
                Flow {
                    visible: root.pending.length > 0
                    Layout.fillWidth: true
                    spacing: 8
                    Repeater {
                        model: root.pending
                        delegate: Rectangle {
                            id: thumbCard
                            required property var modelData
                            implicitWidth: thumbRow.implicitWidth + 16
                            implicitHeight: 54
                            radius: 9
                            color: pal.panelAlt
                            border.width: 1
                            border.color: pal.line
                            RowLayout {
                                id: thumbRow
                                anchors.centerIn: parent
                                spacing: 8
                                Rectangle {
                                    width: 40; height: 40; radius: 6; clip: true; color: pal.bg
                                    Image {
                                        anchors.fill: parent
                                        source: thumbCard.modelData.dataUrl || ""
                                        fillMode: Image.PreserveAspectCrop
                                    }
                                }
                                ColumnLayout {
                                    spacing: 1
                                    Text {
                                        text: fmt.truncate(thumbCard.modelData.name || "现场图", 18)
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.Medium
                                    }
                                    Text {
                                        text: "随本条消息分析"
                                        color: pal.muted
                                        font.pixelSize: 12
                                    }
                                }
                                Rectangle {
                                    width: 24; height: 24; radius: 12
                                    color: delMouse.containsMouse ? pal.line : "transparent"
                                    Icon { anchors.centerIn: parent; name: "xmark"; color: pal.muted; size: 11 }
                                    MouseArea {
                                        id: delMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: app.remove_pending_image(thumbCard.modelData.id)
                                    }
                                }
                            }
                        }
                    }
                }

                // 聚焦提示条（点击「描述问题」时短暂出现，明确引导视线落到输入框）
                RowLayout {
                    visible: root.focusPulse
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "message"; color: pal.blue; size: 13 }
                    Text {
                        Layout.fillWidth: true
                        text: "已定位到输入框：请直接补充机器人异常现象，也可点下方「上传现场图」或 Ctrl+V 粘贴照片"
                        color: pal.blue
                        font.pixelSize: 12
                        font.weight: Font.Medium
                        elide: Text.ElideRight
                    }
                }

                // 输入区域
                Item {
                    Layout.fillWidth: true
                    implicitHeight: Math.min(140, Math.max(28, area.contentHeight + 4))

                    Text {
                        // 输入法拼音尚在预编辑（preedit）阶段时 text 仍为空，必须隐藏占位提示避免重叠。
                        visible: area.text.length === 0 && area.preeditText.length === 0
                        x: 2; y: 4
                        text: root.pending.length > 0
                            ? "补充说明画面中出现的问题（也可直接发送让助手分析图片）…"
                            : "描述机器人现象、粘贴或拖入现场照片，或输入 / 使用命令…"
                        color: pal.muted
                        font.family: Qt.application.font.family
                        font.pixelSize: 14
                        enabled: false
                    }
                    TextArea {
                        id: area
                        anchors.fill: parent
                        color: pal.text
                        selectionColor: pal.accent
                        selectedTextColor: pal.accentInk
                        font.family: Qt.application.font.family
                        font.pixelSize: 14
                        wrapMode: TextArea.Wrap
                        background: null
                        padding: 0
                        leftPadding: 2; topPadding: 4
                        selectByMouse: true
                        clip: true
                        onTextChanged: {
                            if (text !== root.stText) app.set_composer_text(text);
                        }
                        Keys.onPressed: function(event) {
                            if ((event.key === Qt.Key_V) && (event.modifiers & Qt.ControlModifier)) {
                                if (typeof app.paste_clipboard_image === "function" && app.paste_clipboard_image()) {
                                    event.accepted = true;
                                    return;
                                }
                            }
                            if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !(event.modifiers & Qt.ShiftModifier)) {
                                if (area.text.trim().length > 0 || root.pending.length > 0) {
                                    event.accepted = true;
                                    app.send_composer_message();
                                }
                            }
                        }
                    }
                }

                // 底部工具栏：显式「上传现场图」+「脚本修改」+ 模式标签 + 发送
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8

                    Rectangle {
                        implicitWidth: uploadRow.implicitWidth + 18
                        implicitHeight: 34
                        radius: 8
                        color: uploadMouse.containsMouse
                            ? Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.16)
                            : Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.08)
                        border.width: 1
                        border.color: Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.32)
                        Row {
                            id: uploadRow
                            anchors.centerIn: parent
                            spacing: 6
                            Icon { name: "camera"; color: pal.blue; size: 14; anchors.verticalCenter: parent.verticalCenter }
                            Text {
                                text: root.pending.length > 0 ? ("上传现场图 (" + root.pending.length + "/6)") : "上传现场图"
                                color: pal.blue
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }
                        MouseArea {
                            id: uploadMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: fileDialog.open()
                        }
                    }

                    Rectangle {
                        implicitWidth: codeRow.implicitWidth + 16
                        implicitHeight: 34
                        radius: 8
                        color: codeMouse.containsMouse ? pal.panelAlt : "transparent"
                        border.width: 1
                        border.color: pal.line
                        Row {
                            id: codeRow
                            anchors.centerIn: parent
                            spacing: 6
                            Icon { name: "terminal"; color: pal.text; size: 13; anchors.verticalCenter: parent.verticalCenter }
                            Text {
                                text: "脚本修改"
                                color: pal.text
                                font.pixelSize: 13
                                font.weight: Font.Medium
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }
                        MouseArea {
                            id: codeMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: app.open_code_repair_proactive()
                        }
                    }

                    Pill {
                        text: root.meta.label || "只读"
                        tone: root.meta.tone || "muted"
                        symbol: root.meta.symbol || "lock.open"
                    }

                    Item { Layout.fillWidth: true }

                    Text {
                        visible: root.innerWidth >= 680
                        text: "Enter 发送 · Shift+Enter 换行"
                        color: pal.muted
                        font.pixelSize: 12
                    }

                    Btn {
                        visible: root.st.hasRunningRun || root.st.modelBusy
                        text: "停止"
                        iconName: "stop.fill"
                        kind: "danger"
                        onClicked: {
                            if (root.st.modelBusy) app.stop_model_chat();
                            else app.request_cancel_run();
                        }
                    }
                    Btn {
                        visible: !(root.st.hasRunningRun || root.st.modelBusy)
                        text: root.st.uploadingImages === true ? "上传中…" : "发送"
                        iconName: "arrow.up"
                        kind: "primary"
                        enabled: root.st.uploadingImages !== true && (area.text.trim().length > 0 || root.pending.length > 0)
                        onClicked: app.send_composer_message()
                    }
                }
            }
        }
    }

    Shortcut {
        sequence: "Ctrl+Return"
        onActivated: app.send_composer_message()
    }
    Connections {
        target: app
        function onFocusComposer() {
            root.focusPulse = true;
            focusPulseTimer.restart();
            Qt.callLater(function() {
                area.forceActiveFocus();
                area.cursorPosition = area.text.length;
            });
        }
        function onRequestImagePicker() { fileDialog.open(); }
    }
    Connections {
        target: root
        function onStTextChanged() {
            if (area.text !== root.stText) area.text = root.stText;
        }
    }
    FileDialog {
        id: fileDialog
        title: "选择现场图片"
        fileMode: FileDialog.OpenFiles
        nameFilters: ["图片 (*.png *.jpg *.jpeg *.webp)"]
        onAccepted: {
            var list = [];
            for (var i = 0; i < selectedFiles.length; i++) list.push(String(selectedFiles[i]));
            app.add_pending_images(list);
            area.forceActiveFocus();
        }
    }
}
