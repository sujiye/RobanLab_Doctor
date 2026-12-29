import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Dialogs
import "../components"

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var diag: st.diagnosis || ({})
    readonly property var parts: [
        ["arm", "手臂 / 肘 / 肩"],
        ["head", "头部 / 颈部"],
        ["leg", "腿 / 胯 / 脚"],
        ["camera", "相机 / 视觉"],
        ["battery", "电源 / 电池"],
        ["voice", "麦克风 / 语音"],
        ["walk", "行走 / 步态"],
        ["other", "其他 / 不确定"]
    ]
    readonly property var runs: st.runs || ({})
    readonly property var visualRunning: root.findRunningVisual()
    readonly property var result: diag.result || null
    readonly property var resultRun: {
        var rid = diag.runID;
        if (rid && root.runs[rid]) return root.runs[rid];
        return null;
    }
    property bool showObs: false

    function findRunningVisual() {
        var map = root.runs || {};
        for (var k in map) {
            var r = map[k];
            if (r && r.status === "running" && r.action === "visual") return r;
        }
        return null;
    }
    function obsField(field) { return String(root.diag[field] || ""); }

    FileDialog {
        id: imgDialog
        title: "选择现场图片"
        fileMode: FileDialog.OpenFiles
        nameFilters: ["图片 (*.png *.jpg *.jpeg *.webp)"]
        onAccepted: {
            var list = [];
            for (var i = 0; i < selectedFiles.length; i++) list.push(String(selectedFiles[i]));
            app.add_diagnosis_images(list);
        }
    }

    ScrollView {
        id: scroll
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

        ColumnLayout {
            x: Math.max(18, (scroll.availableWidth - width) / 2)
            y: 18
            width: Math.min(1180, scroll.availableWidth - 36)
            spacing: 12

            PageHeader {
                Layout.fillWidth: true
                kicker: "VISUAL DIAGNOSIS"
                title: "视觉诊断"
                desc: "症状说不清、可能是硬件/软件混合问题时，用描述、现场图片与只读软件证据交叉验证。图片只是证据，不是物理真值。"
                Btn { text: "红旗与边界"; kind: "secondary"; small: true; onClicked: app.navigate("safety") }
            }

            RowLayout {
                Layout.fillWidth: true
                Layout.alignment: Qt.AlignTop
                spacing: 12

                // ============================== 表单
                PanelBox {
                    Layout.preferredWidth: 440
                    Layout.alignment: Qt.AlignTop
                    padding: 14
                    spacing: 10

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        Icon { name: "camera"; color: pal.blue; size: 14 }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1
                            Text { Layout.fillWidth: true; text: "现场描述与图片"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                            Text { Layout.fillWidth: true; text: "没有机器人连接也能先给候选原因"; color: pal.faint; font.pixelSize: 12  }
                        }
                        Pill { text: "多证据"; tone: "violet" }
                    }

                    LabeledField {
                        label: "发生了什么？*"
                        TextAreaField {
                            Layout.fillWidth: true
                            text: root.obsField("description")
                            placeholder: "描述你看到的现象，例如：右臂抬起后下垂，指示灯正常…"
                            minHeight: 64
                            onEdited: function (t) { app.set_form_field("diagnosis", "description", t) }
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10
                        LabeledField {
                            label: "部位"
                            SelectField {
                                Layout.fillWidth: true
                                Layout.preferredWidth: 200
                                options: root.parts.map(function (p) { return { key: p[0], label: p[1] }; })
                                currentKey: String(root.diag.part || "arm")
                                onPicked: function (key) { app.set_form_field("diagnosis", "part", key) }
                            }
                        }
                        LabeledField {
                            label: "什么时候开始"
                            InputField {
                                Layout.fillWidth: true
                                text: root.obsField("since")
                                placeholder: "今天上午"
                                fontSize: 13
                                onEdited: function (t) { app.set_form_field("diagnosis", "since", t) }
                            }
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10
                        LabeledField {
                            label: "最近变化"
                            InputField {
                                Layout.fillWidth: true
                                text: root.obsField("recent")
                                placeholder: "拆装 / 摔碰 / 升级"
                                fontSize: 13
                                onEdited: function (t) { app.set_form_field("diagnosis", "recent", t) }
                            }
                        }
                        LabeledField {
                            label: "报错原文"
                            InputField {
                                Layout.fillWidth: true
                                text: root.obsField("error")
                                placeholder: "终端红字 / ROS 报错"
                                mono: true
                                fontSize: 13
                                onEdited: function (t) { app.set_form_field("diagnosis", "error", t) }
                            }
                        }
                    }

                    LabeledField {
                        label: "现场图片"
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 6

                            Rectangle {
                                Layout.fillWidth: true
                                implicitHeight: pickRow.implicitHeight + 16
                                radius: 8
                                color: pal.panelAlt
                                border.width: 1
                                border.color: pal.line
                                RowLayout {
                                    id: pickRow
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.leftMargin: 8
                                    anchors.rightMargin: 8
                                    anchors.topMargin: 8
                                    spacing: 6
                                    Icon { name: "square.and.arrow.up"; color: pal.muted; size: 12 }
                                    Text {
                                        Layout.fillWidth: true
                                        text: "选择图片（PNG / JPEG / WebP，最多 6 张）"
                                        color: pal.muted
                                        font.pixelSize: 13
                                        elide: Text.ElideRight
                                    }
                                    Item { width: 1 }
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: imgDialog.open()
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                text: "上传到 diagnosis/images/，不会上传到外部服务"
                                color: pal.faint
                                font.pixelSize: 11
                                wrapMode: Text.Wrap
                            }

                            Flow {
                                visible: (root.diag.images || []).length > 0
                                Layout.fillWidth: true
                                spacing: 5
                                height: childrenRect.height
                                Repeater {
                                    model: root.diag.images || []
                                    delegate: Rectangle {
                                        id: imgTile
                                        required property var modelData
                                        width: 78
                                        height: 68
                                        radius: 6
                                        color: pal.panelAlt
                                        border.width: 1
                                        border.color: pal.line
                                        clip: true
                                        Image {
                                            anchors.fill: parent
                                            anchors.margins: 1
                                            source: imgTile.modelData.dataUrl || ""
                                            fillMode: Image.PreserveAspectCrop
                                            asynchronous: true
                                        }
                                        Rectangle {
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: 2
                                            width: 16; height: 16; radius: 4
                                            color: pal.panel
                                            Icon { anchors.centerIn: parent; name: "xmark"; color: pal.text; size: 8 }
                                            MouseArea {
                                                anchors.fill: parent
                                                cursorShape: Qt.PointingHandCursor
                                                onClicked: app.remove_diagnosis_image(imgTile.modelData.id)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 结构化观察
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 5
                            Icon { name: "eye"; color: pal.muted; size: 10 }
                            Text {
                                text: "结构化视觉观察（由你看图填写）"
                                color: pal.muted
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                            }
                            Item { Layout.fillWidth: true }
                            Icon {
                                name: root.showObs ? "chevron.down" : "chevron.right"
                                color: pal.muted
                                size: 10
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.showObs = !root.showObs
                            }
                        }
                        ColumnLayout {
                            visible: root.showObs
                            Layout.fillWidth: true
                            spacing: 8

                            Text {
                                Layout.fillWidth: true
                                text: "只写画面中确实可见的事实；看不清的放进“无法确认”。不能凭图片断言电机/编码器损坏。"
                                color: pal.faint
                                font.pixelSize: 11
                                wrapMode: Text.Wrap
                            }
                            GridLayout {
                                Layout.fillWidth: true
                                columns: 2
                                rowSpacing: 8
                                columnSpacing: 8
                                Repeater {
                                    model: [
                                        ["obsScene", "场景", "拍摄角度、光线、画面范围"],
                                        ["obsRobotPose", "机器人姿态", "站立 / 坐 / 手臂下垂"],
                                        ["obsAffectedPart", "受影响部位", "描述可见的异常部位"],
                                        ["obsCables", "线缆", "脱落、破损、遮挡"],
                                        ["obsConnectors", "接头", "松动、脱出、看不清"],
                                        ["obsLeds", "指示灯", "颜色、闪烁"],
                                        ["obsScreenText", "屏幕文字", "可见报错"],
                                        ["obsDamage", "结构损伤", "变形、裂纹、缺失"]
                                    ]
                                    delegate: LabeledField {
                                        id: obsLf
                                        required property var modelData
                                        Layout.fillWidth: true
                                        label: obsLf.modelData[1]
                                        InputField {
                                            Layout.fillWidth: true
                                            text: root.obsField(obsLf.modelData[0])
                                            placeholder: obsLf.modelData[2]
                                            fontSize: 13
                                            onEdited: function (t) { app.set_form_field("diagnosis", obsLf.modelData[0], t) }
                                        }
                                    }
                                }
                            }
                            LabeledField {
                                label: "可见事实（每行一条）"
                                TextAreaField {
                                    Layout.fillWidth: true
                                    text: root.obsField("obsFacts")
                                    minHeight: 48
                                    fontSize: 13
                                    onEdited: function (t) { app.set_form_field("diagnosis", "obsFacts", t) }
                                }
                            }
                            LabeledField {
                                label: "无法确认（每行一条）"
                                TextAreaField {
                                    Layout.fillWidth: true
                                    text: root.obsField("obsUncertain")
                                    minHeight: 48
                                    fontSize: 13
                                    onEdited: function (t) { app.set_form_field("diagnosis", "obsUncertain", t) }
                                }
                            }
                        }
                    }

                    Callout {
                        Layout.fillWidth: true
                        tone: "info"
                        text: "如果机器人已连接，诊断会追加只读 probe/selfcheck；没有连接也能只基于描述与图片给出候选原因。出现冒烟/焦味/过热/跌落时请先断电。"
                        symbol: "info.circle"
                    }

                    Btn {
                        Layout.fillWidth: true
                        text: root.diag.submitting ? "正在整理证据…" : "开始诊断"
                        kind: "primary"
                        enabled: !root.diag.submitting
                        onClicked: app.submit_visual_diagnosis()
                    }
                }

                // ============================== 结果
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 10

                    RunCard {
                        visible: root.visualRunning !== null
                        Layout.fillWidth: true
                        run: root.visualRunning || ({})
                    }

                    ColumnLayout {
                        visible: root.result !== null
                        Layout.fillWidth: true
                        spacing: 8

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Pill { text: "诊断完成"; tone: "accent"; symbol: "checkmark" }
                            Text {
                                Layout.fillWidth: true
                                visible: root.result && root.result.general && (root.result.general.reportPath || "").length > 0
                                text: root.result && root.result.general ? (root.result.general.reportPath || "") : ""
                                color: pal.faint
                                font.pixelSize: 11
                                font.family: "Consolas"
                                elide: Text.ElideMiddle
                            }
                            Btn {
                                visible: root.result && root.result.general && (root.result.general.reportPath || "").length > 0
                                text: "查看报告"
                                kind: "ghost"
                                small: true
                                onClicked: {
                                    app.navigate("reports");
                                    app.load_reports();
                                    app.load_report(root.result.general.reportPath);
                                }
                            }
                            Btn { text: "清空结果"; kind: "ghost"; small: true; onClicked: app.reset_diag_result() }
                        }

                        ResultCards {
                            Layout.fillWidth: true
                            result: root.result || ({})
                            run: root.resultRun
                        }
                    }

                    PanelBox {
                        visible: root.result === null && root.visualRunning === null
                        Layout.fillWidth: true
                        padding: 14
                        EmptyState {
                            Layout.fillWidth: true
                            symbol: "camera"
                            title: "还没有诊断结果"
                            detail: "填写描述并上传现场图片。视觉观察由你看图填写，workflow 不假装自己能看图。"
                        }
                    }
                }
            }
        }
    }
}
