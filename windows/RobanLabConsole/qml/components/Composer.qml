import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Dialogs

Item {
    id: root
    objectName: "composerRoot"
    readonly property var st: app.stateStore.data
    readonly property string stText: app.composerText || ""
    readonly property var meta: app.intent_meta(stText)
    readonly property bool showSlash: stText.startsWith("/") && stText.indexOf(" ") < 0 && stText.indexOf("\n") < 0
    readonly property var slashCandidates: showSlash ? app.slash_matches(stText).slice(0, 7) : []
    readonly property var running: st.runningRun || null
    readonly property var pending: st.pendingImages || []

    implicitHeight: outer.implicitHeight + 20

    Rectangle {
        anchors.fill: parent
        color: pal.bg
        opacity: 0.92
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
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 18
        anchors.rightMargin: 18
        anchors.topMargin: 10
        anchors.bottomMargin: 10
        spacing: 6

        // slash menu
        Rectangle {
            visible: root.showSlash && root.slashCandidates.length > 0
            Layout.fillWidth: true
            Layout.preferredHeight: slashCol.implicitHeight + 8
            radius: 10
            color: pal.panel
            border.width: 1
            border.color: pal.line
            Column {
                id: slashCol
                x: 0; y: 4
                width: parent.width
                Repeater {
                    model: root.slashCandidates
                    delegate: Rectangle {
                        required property var modelData
                        width: slashCol.width
                        height: 26
                        color: slashMouse.containsMouse ? pal.panelAlt : "transparent"
                        Row {
                            anchors.left: parent.left
                            anchors.leftMargin: 10
                            anchors.right: parent.right
                            anchors.rightMargin: 10
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: 8
                            Icon { name: modelData.symbol; color: pal.muted; size: 10; width: 14; anchors.verticalCenter: parent.verticalCenter }
                            Text { text: "/" + modelData.name; color: pal.text; font.pixelSize: 13; font.family: "Consolas"; anchors.verticalCenter: parent.verticalCenter }
                            Text { text: modelData.detail; color: pal.muted; font.pixelSize: 12; anchors.verticalCenter: parent.verticalCenter }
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

        // composer card
        ShadowCard {
            objectName: "composerCard"
            Layout.fillWidth: true
            radius: 12
            fillColor: pal.panel
            strokeColor: pal.lineStrong
            shadowOpacity: 0.08
            implicitHeight: cardCol.implicitHeight + 20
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
                    visible: root.st.hasRunningRun
                    Layout.fillWidth: true
                    spacing: 6
                    Spinner { size: 10; color: pal.accent }
                    Text {
                        text: root.running
                            ? ("正在运行：" + root.running.label)
                            : ((root.st.motion && root.st.motion.executing)
                                ? ("运动测试运行中：" + (root.st.motion.executingTestId || "当前计划"))
                                : "任务运行中…")
                        color: pal.muted
                        font.pixelSize: 12
                    }
                    Item { Layout.fillWidth: true }
                    Btn {
                        text: (root.st.motion && root.st.motion.executing && root.running === null) ? "立即取消运动" : "停止运行…"
                        kind: "ghost"
                        small: true
                        onClicked: (root.st.motion && root.st.motion.executing && root.running === null) ? app.motion_cancel() : app.request_cancel_run()
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8

                    Btn {
                        iconName: "paperclip"
                        kind: "ghost"
                        Layout.alignment: Qt.AlignBottom
                        onClicked: fileDialog.open()
                    }

                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 4

                        Item {
                            Layout.fillWidth: true
                            implicitHeight: Math.min(120, Math.max(22, area.contentHeight))

                            Text {
                                visible: area.text.length === 0
                                x: 4; y: 4
                                text: "描述问题，或输入 / 命令…"
                                color: pal.faint
                                font.pixelSize: 14
                                enabled: false
                            }
                            TextArea {
                                id: area
                                anchors.fill: parent
                                color: pal.text
                                selectionColor: pal.accent
                                selectedTextColor: pal.accentInk
                                font.pixelSize: 14
                                wrapMode: TextArea.Wrap
                                background: null
                                padding: 0
                                leftPadding: 4; topPadding: 4
                                selectByMouse: true
                                clip: true
                                onTextChanged: {
                                    if (text !== root.stText) app.set_composer_text(text);
                                }
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Pill {
                                text: root.meta.label || "只读"
                                tone: root.meta.tone || "muted"
                                symbol: root.meta.symbol || "lock.open"
                            }
                            Pill {
                                visible: root.pending.length > 0
                                text: root.pending.length + " 张图片"
                                tone: "blue"
                                symbol: "photo"
                            }
                            Item { Layout.fillWidth: true }
                            Text { text: "Ctrl+Enter 发送"; color: pal.faint; font.pixelSize: 11; font.family: "Consolas" }
                        }
                    }

                    Btn {
                        visible: root.st.hasRunningRun || root.st.modelBusy
                        iconName: "stop.fill"
                        kind: "danger"
                        Layout.alignment: Qt.AlignBottom
                        onClicked: {
                            if (root.st.modelBusy) app.stop_model_chat();
                            else app.request_cancel_run();
                        }
                    }
                    Btn {
                        visible: !(root.st.hasRunningRun || root.st.modelBusy)
                        iconName: "arrow.up"
                        kind: "primary"
                        Layout.alignment: Qt.AlignBottom
                        enabled: area.text.trim().length > 0 || root.pending.length > 0
                        onClicked: app.send_composer_message()
                    }
                }
            }
        }

        // pending images
        ScrollView {
            visible: root.pending.length > 0
            Layout.fillWidth: true
            Layout.preferredHeight: 30
            clip: true
            contentWidth: imgRow.implicitWidth
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            Row {
                id: imgRow
                spacing: 6
                Repeater {
                    model: root.pending
                    delegate: Rectangle {
                        required property var modelData
                        implicitWidth: chipRow.implicitWidth + 12
                        implicitHeight: 26
                        radius: 13
                        color: pal.panelAlt
                        border.width: 1
                        border.color: pal.line
                        Row {
                            id: chipRow
                            anchors.centerIn: parent
                            spacing: 5
                            Image {
                                width: 20; height: 20
                                source: modelData.dataUrl || ""
                                fillMode: Image.PreserveAspectCrop
                                clip: true
                                anchors.verticalCenter: parent.verticalCenter
                            }
                            Text {
                                text: fmt.truncate(modelData.name || "", 22)
                                color: pal.text
                                font.pixelSize: 12
                                anchors.verticalCenter: parent.verticalCenter
                            }
                            Item {
                                width: 12; height: 12
                                anchors.verticalCenter: parent.verticalCenter
                                Icon { anchors.centerIn: parent; name: "xmark"; color: pal.muted; size: 8 }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: app.remove_pending_image(modelData.id)
                                }
                            }
                        }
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
        function onFocusComposer() { area.forceActiveFocus(); }
    }
    Connections {
        target: root
        function onStTextChanged() {
            if (area.text !== root.stText) area.text = root.stText;
        }
    }
    FileDialog {
        id: fileDialog
        title: "选择图片"
        fileMode: FileDialog.OpenFiles
        nameFilters: ["图片 (*.png *.jpg *.jpeg *.webp)"]
        onAccepted: {
            var list = [];
            for (var i = 0; i < selectedFiles.length; i++) list.push(String(selectedFiles[i]));
            app.add_pending_images(list);
        }
    }
}
