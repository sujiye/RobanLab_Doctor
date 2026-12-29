import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L
import "motionOverviewData.js" as OverviewData

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var calData: st.calibrationData || null
    readonly property var groups: (calData && calData.groups) ? calData.groups : ({})
    readonly property var form: st.calibrationForm || ({})
    readonly property var captures: (groups.captures && L.list(groups.captures.files).length > 0) ? L.list(groups.captures.files) : []
    readonly property var calResult: st.calResult || null
    readonly property var identifyResult: st.identifyResult || null
    readonly property var runs: st.runs || ({})
    readonly property string calTab: st.calTab || "calibrate"
    readonly property var calRunning: root.findRunning("calibration")
    readonly property var identifyRunning: root.findRunning("joint-identify")
    readonly property string identifyStatus: (identifyResult && identifyResult.jointIdentify) ? (identifyResult.jointIdentify.status || "") : ""
    readonly property string status: identifyStatus
    readonly property var artifactOrder: [
        ["patches", "候选补丁"], ["scripts", "人工 apply 脚本"], ["backups", "原始备份"],
        ["captures", "手机测量 JSON"], ["reports", "标定记录"], ["state", "识别状态"]
    ]

    function findRunning(prefix) {
        var map = root.runs || {};
        for (var k in map) {
            var r = map[k];
            if (!r || r.status !== "running") continue;
            var a = String(r.action || "");
            if (prefix === "calibration") {
                if (a.indexOf("calibration") === 0) return r;
            } else if (a === prefix) return r;
        }
        return null;
    }
    function stepState(n) {
        var s = root.identifyStatus;
        if (n === 1) return s === "" ? "active" : "done";
        if (n === 2) return s === "baseline_saved" ? "active" : ((s === "identified" || s === "zero_captured") ? "done" : "");
        return s === "identified" ? "active" : (s === "zero_captured" ? "done" : "");
    }
    function jointValid() {
        return /^[0-9]+$/.test(String(root.st.identifyJoint || "").trim());
    }
    function captureOptions() {
        var arr = [{ key: "", label: "使用手填实际角度" }];
        for (var i = 0; i < root.captures.length; i++) {
            arr.push({ key: String(root.captures[i].id), label: root.captures[i].name || String(root.captures[i].id) });
        }
        return arr;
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
                kicker: "CALIBRATION"
                title: "零位标定"
                desc: "软件读不到机械零位。这里只做“人工测量 + 自动计算 + 生成补丁”，apply 和重启 BodyHub 必须由你手动完成。"
                Row {
                    spacing: 6
                    Btn { text: "刷新产物"; kind: "secondary"; small: true; onClicked: app.load_calibration(true) }
                    Btn { text: "安全边界"; kind: "ghost"; small: true; onClicked: app.navigate("safety") }
                }
            }

            // tabs
            Row {
                spacing: 4
                Btn {
                    text: "零位标定"; iconName: "slider.horizontal.3"; small: true
                    kind: root.calTab === "calibrate" ? "primary" : "secondary"
                    onClicked: app.set_ui("calTab", "calibrate")
                }
                Btn {
                    text: "关节 ID 识别"; iconName: "cpu"; small: true
                    kind: root.calTab === "identify" ? "primary" : "secondary"
                    onClicked: app.set_ui("calTab", "identify")
                }
                Btn {
                    text: "产物与手机测量"; iconName: "doc.text"; small: true
                    kind: root.calTab === "artifacts" ? "primary" : "secondary"
                    onClicked: app.set_ui("calTab", "artifacts")
                }
            }

            // ================================================== 零位标定
            RowLayout {
                visible: root.calTab === "calibrate"
                Layout.fillWidth: true
                Layout.topMargin: 2
                Layout.alignment: Qt.AlignTop
                spacing: 12

                PanelBox {
                    Layout.preferredWidth: 430
                    Layout.alignment: Qt.AlignTop
                    padding: 14
                    spacing: 10

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        Icon { name: "slider.horizontal.3"; color: pal.orange; size: 14 }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1
                            Text { Layout.fillWidth: true; text: "生成候选 offset"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                            Text { Layout.fillWidth: true; text: "只读取 offset 与生成补丁，不写机器人"; color: pal.faint; font.pixelSize: 12  }
                        }
                        Pill { text: "人工在环"; tone: "orange" }
                    }

                    LabeledField {
                        label: "关节 ID · J" + Number(root.form.jointId || 7) + " " + OverviewData.jointShort(Number(root.form.jointId || 7))
                        GridLayout {
                            Layout.fillWidth: true
                            columns: 11
                            rowSpacing: 3
                            columnSpacing: 3
                            Repeater {
                                model: 22
                                delegate: Rectangle {
                                    id: jointBtn
                                    required property int index
                                    readonly property int jid: index + 1
                                    readonly property bool active: Number(root.form.jointId) === jid
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 26
                                    radius: 6
                                    color: active ? pal.accent : pal.panelAlt
                                    border.width: 1
                                    border.color: active ? pal.accent : pal.line
                                    Text {
                                        anchors.centerIn: parent
                                        text: String(jointBtn.jid)
                                        color: jointBtn.active ? pal.accentInk : pal.text
                                        font.pixelSize: 12
                                        font.weight: Font.DemiBold
                                        font.family: "Consolas"
                                    }
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: app.set_form_field("calibration", "jointId", jointBtn.jid)
                                    }
                                }
                            }
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10
                        LabeledField {
                            label: "offset 层"
                            SegmentChips {
                                options: [["pose", "pose"], ["pack", "pack"]]
                                selection: String(root.form.layer || "pose")
                                onSelected: function (key) { app.set_form_field("calibration", "layer", key) }
                            }
                        }
                        LabeledField {
                            label: "修正方向 sign"
                            SegmentChips {
                                options: [["1", "+1"], ["-1", "-1（归零常用）"]]
                                selection: String(root.form.sign !== undefined && root.form.sign !== null ? root.form.sign : 1)
                                onSelected: function (key) { app.set_form_field("calibration", "sign", Number(key)) }
                            }
                        }
                    }

                    Text {
                        text: "pose · ~/.lejuconfig/offset.yaml ｜ pack · bodyhub_new/config/offset.yaml"
                        color: pal.faint
                        font.pixelSize: 11
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10
                        LabeledField {
                            label: "期望角度 *"
                            InputField {
                                Layout.fillWidth: true
                                text: String(root.form.expectedAngle !== undefined && root.form.expectedAngle !== null ? root.form.expectedAngle : "0")
                                placeholder: "0"
                                mono: true
                                onEdited: function (t) { app.set_form_field("calibration", "expectedAngle", t) }
                            }
                        }
                        LabeledField {
                            label: "实际角度（手填）"
                            InputField {
                                Layout.fillWidth: true
                                text: String(root.form.actualAngle || "")
                                placeholder: "例如 3.2"
                                mono: true
                                onEdited: function (t) { app.set_form_field("calibration", "actualAngle", t) }
                            }
                        }
                    }

                    LabeledField {
                        label: "或选择手机测量文件"
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            SelectField {
                                Layout.fillWidth: true
                                Layout.preferredWidth: 180
                                options: root.captureOptions()
                                currentKey: String(root.form.capture || "")
                                onPicked: function (key) { app.set_form_field("calibration", "capture", key) }
                            }
                            Btn {
                                text: "刷新"
                                kind: "ghost"
                                small: true
                                onClicked: app.load_calibration(true)
                            }
                            Btn {
                                visible: String(root.form.capture || "").length > 0
                                text: "查看依据"
                                kind: "secondary"
                                small: true
                                onClicked: app.open_artifact(String(root.form.capture || ""))
                            }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "选择 capture 后优先使用其 angleDeg；单张照片必须由你确认。"
                        color: pal.faint
                        font.pixelSize: 11
                        wrapMode: Text.Wrap
                    }

                    LabeledField {
                        label: "现场备注"
                        TextAreaField {
                            Layout.fillWidth: true
                            text: String(root.form.note || "")
                            placeholder: "是否拆装过舵机臂、测量工具、现场观察…"
                            minHeight: 56
                            onEdited: function (t) { app.set_form_field("calibration", "note", t) }
                        }
                    }

                    Callout {
                        Layout.fillWidth: true
                        tone: "warn"
                        text: "sign 不确定时先做小角度测试。偏差 >15° 会警告机械安装问题，>45° 会阻止只靠软件补偿。"
                        symbol: "exclamationmark.triangle"
                    }

                    Btn {
                        Layout.fillWidth: true
                        text: "生成候选 offset"
                        kind: "amber"
                        onClicked: app.submit_calibration()
                    }
                    Text {
                        Layout.fillWidth: true
                        horizontalAlignment: Text.AlignHCenter
                        text: "不会写 offset、不会重启 BodyHub、不会让关节运动"
                        color: pal.faint
                        font.pixelSize: 11
                    }
                }

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 10

                    // 运行中
                    PanelBox {
                        visible: root.calRunning !== null
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        Text { text: "本次标定 · 运行中"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        RunCard { Layout.fillWidth: true; run: root.calRunning || ({}) }
                    }

                    // 结果
                    PanelBox {
                        visible: root.calResult !== null
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Text { text: "本次标定"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                            Item { Layout.fillWidth: true }
                            Pill { visible: root.calResult && root.calResult.demo === true; text: "演示"; tone: "violet" }
                        }
                        CalibrationCards {
                            Layout.fillWidth: true
                            result: root.calResult || ({})
                        }
                    }

                    // 空状态
                    PanelBox {
                        visible: root.calResult === null && root.calRunning === null
                        Layout.fillWidth: true
                        padding: 14
                        EmptyState {
                            Layout.fillWidth: true
                            symbol: "slider.horizontal.3"
                            title: "还没有标定结果"
                            detail: "在左侧选择关节并填写期望/实测角度，生成候选 offset；过程不会写机器人。"
                        }
                    }

                    // verify form
                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "arrow.clockwise"; color: pal.muted; size: 13 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "apply 之后复检"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "只读读取当前 offset 并比对；不校验机械真值"; color: pal.faint; font.pixelSize: 12  }
                            }
                            Pill { text: "人工在环"; tone: "orange" }
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 10
                            LabeledField {
                                label: "关节 ID"
                                Layout.preferredWidth: 90
                                Layout.maximumWidth: 90
                                InputField {
                                    Layout.fillWidth: true
                                    text: String(root.st.calVerifyJoint || "")
                                    placeholder: "7"
                                    mono: true
                                    onEdited: function (t) { app.set_ui("calVerifyJoint", t) }
                                }
                            }
                            LabeledField {
                                label: "期望 offset"
                                InputField {
                                    Layout.fillWidth: true
                                    text: String(root.st.calVerifyOffset || "")
                                    placeholder: "例如 8.2"
                                    mono: true
                                    onEdited: function (t) { app.set_ui("calVerifyOffset", t) }
                                }
                            }
                        }
                        Callout {
                            Layout.fillWidth: true
                            tone: "info"
                            text: "先由你手动运行 apply 脚本并手动重启 BodyHub，再回来复检；数值匹配后仍要人工复测机械角度。"
                            symbol: "info.circle"
                        }
                        Btn {
                            Layout.fillWidth: true
                            text: "开始只读复检"
                            kind: "secondary"
                            onClicked: app.submit_calibration_verify()
                        }
                    }

                    // artifacts panel
                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "doc.text"; color: pal.muted; size: 13 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "最近产物"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "点击查看文本内容"; color: pal.faint; font.pixelSize: 12  }
                            }
                            Btn { text: "刷新"; kind: "ghost"; small: true; onClicked: app.load_calibration(true) }
                        }
                        CalArtifactGroups { Layout.fillWidth: true; groups: root.groups }
                    }
                }
            }

            // ================================================== 关节识别
            RowLayout {
                visible: root.calTab === "identify"
                Layout.fillWidth: true
                Layout.topMargin: 2
                Layout.alignment: Qt.AlignTop
                spacing: 12

                ColumnLayout {
                    Layout.preferredWidth: 430
                    Layout.alignment: Qt.AlignTop
                    spacing: 10

                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 10
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "cpu"; color: pal.muted; size: 14 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "手动转动识别关节"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "每一步控制读都需要逐次批准"; color: pal.faint; font.pixelSize: 12  }
                            }
                        }
                        RowLayout {
                            spacing: 5
                            Repeater {
                                model: [
                                    { n: "1", label: "基线" },
                                    { n: "2", label: "转动 / 识别" },
                                    { n: "3", label: "零点 / offset" }
                                ]
                                delegate: Rectangle {
                                    id: chip
                                    required property var modelData
                                    required property int index
                                    readonly property string state: root.stepState(index + 1)
                                    implicitWidth: chipRow.implicitWidth + 12
                                    implicitHeight: chipRow.implicitHeight + 6
                                    radius: height / 2
                                    color: "transparent"
                                    border.width: 1
                                    border.color: pal.line
                                    Row {
                                        id: chipRow
                                        anchors.centerIn: parent
                                        spacing: 4
                                        Rectangle {
                                            width: 16; height: 16; radius: 8
                                            anchors.verticalCenter: parent.verticalCenter
                                            color: chip.state === "done" ? pal.ok : (chip.state === "active" ? pal.accent : pal.panelAlt)
                                            Text {
                                                anchors.centerIn: parent
                                                text: chip.modelData.n
                                                color: chip.state === "" ? pal.faint : pal.accentInk
                                                font.pixelSize: 11
                                                font.weight: Font.Bold
                                            }
                                        }
                                        Text {
                                            anchors.verticalCenter: parent.verticalCenter
                                            text: chip.modelData.label
                                            color: chip.state === "" ? pal.faint : pal.text
                                            font.pixelSize: 12
                                        }
                                    }
                                }
                            }
                            Item { Layout.fillWidth: true }
                        }
                        Callout {
                            Layout.fillWidth: true
                            tone: "warn"
                            text: "控制读不是运动。只执行 StateJump setStatus → reset 刷新缓存，不发布运动、不改扭矩；但会短暂占用 BodyHub 状态机，每次都必须由你批准。"
                            symbol: "exclamationmark.triangle"
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 4
                            Repeater {
                                model: [
                                    ["读取基线", "机器人支撑好，处于 preReady，masterID=0。读取 22 个关节。"],
                                    ["只转动一个关节", "其他关节保持不动，然后读取并比较变化量。"],
                                    ["把候选关节放到正确零点", "再读一次软件角度，作为候选 offset 的实际角度。"]
                                ]
                                delegate: RowLayout {
                                    id: mstep
                                    required property var modelData
                                    Layout.fillWidth: true
                                    spacing: 5
                                    Icon {
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: 2
                                        name: "arrow.right"
                                        color: pal.faint
                                        size: 8
                                    }
                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        spacing: 1
                                        Text { Layout.fillWidth: true; text: mstep.modelData[0]; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold  }
                                        Text { Layout.fillWidth: true; text: mstep.modelData[1]; color: pal.muted; font.pixelSize: 12; wrapMode: Text.Wrap }
                                    }
                                }
                            }
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Btn { text: "读取基线"; kind: "secondary"; small: true; onClicked: app.request_control("baseline", null) }
                            Btn {
                                text: "识别关节"; kind: "secondary"; small: true
                                enabled: root.identifyStatus !== ""
                                onClicked: app.request_control("diff", null)
                            }
                            Item { Layout.fillWidth: true }
                            InputField {
                                Layout.preferredWidth: 46
                                Layout.maximumWidth: 46
                                text: String(root.st.identifyJoint || "")
                                placeholder: "ID"
                                mono: true
                                fontSize: 13
                                onEdited: function (t) { app.set_ui("identifyJoint", t) }
                            }
                            Btn {
                                text: "读取零点"; kind: "primary"; small: true
                                enabled: root.jointValid()
                                onClicked: app.start_identify("zero")
                            }
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "失败或状态机未释放时立即停止，不要继续标定。"
                            color: pal.faint
                            font.pixelSize: 11
                            wrapMode: Text.Wrap
                        }
                    }

                    // phone panel
                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Icon { name: "camera"; color: pal.muted; size: 13 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text { Layout.fillWidth: true; text: "手机测量辅助"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                                Text { Layout.fillWidth: true; text: "固定手机并包含基座参考线，便于读取参考角度"; color: pal.faint; font.pixelSize: 12  }
                            }
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "在仓库根目录运行 node tools/phone-camera/server.js，手机与电脑连同一 Wi-Fi，用页面标出基座参考线和连杆方向。"
                            color: pal.muted
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                        RowLayout {
                            spacing: 6
                            Rectangle {
                                implicitHeight: cmdText.implicitHeight + 12
                                implicitWidth: cmdText.implicitWidth + 12
                                radius: 6
                                color: pal.terminalBg
                                Text {
                                    id: cmdText
                                    anchors.centerIn: parent
                                    text: "node tools/phone-camera/server.js"
                                    color: pal.terminalText
                                    font.pixelSize: 12
                                    font.family: "Consolas"
                                }
                            }
                            Btn {
                                text: "复制"
                                iconName: "doc.on.doc"
                                kind: "ghost"
                                small: true
                                onClicked: app.copy_to_pasteboard("node tools/phone-camera/server.js")
                            }
                            Item { Layout.fillWidth: true }
                        }
                    }
                }

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    RunCard {
                        visible: root.identifyRunning !== null
                        Layout.fillWidth: true
                        run: root.identifyRunning || ({})
                    }
                    JointIdentifyCard {
                        visible: root.identifyResult !== null
                        Layout.fillWidth: true
                        result: root.identifyResult || ({})
                    }
                    PanelBox {
                        visible: root.identifyResult === null
                        Layout.fillWidth: true
                        padding: 14
                        EmptyState {
                            Layout.fillWidth: true
                            symbol: "cpu"
                            title: "还没有识别结果"
                            detail: "先读取基线。每个阶段都会弹出控制读批准窗口，说明本次动作与前置条件。"
                        }
                    }
                }
            }

            // ================================================== 产物与手机测量
            RowLayout {
                visible: root.calTab === "artifacts"
                Layout.fillWidth: true
                Layout.topMargin: 2
                Layout.alignment: Qt.AlignTop
                spacing: 12

                PanelBox {
                    Layout.fillWidth: true
                    Layout.alignment: Qt.AlignTop
                    padding: 14
                    spacing: 8
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        Icon { name: "doc.text"; color: pal.muted; size: 13 }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1
                            Text { Layout.fillWidth: true; text: "标定产物"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold  }
                            Text { Layout.fillWidth: true; text: "备份 / 补丁 / apply 脚本 / 测量记录"; color: pal.faint; font.pixelSize: 12  }
                        }
                        Btn { text: "刷新"; kind: "ghost"; small: true; onClicked: app.load_calibration(true) }
                    }
                    CalArtifactGroups { Layout.fillWidth: true; groups: root.groups }
                }

                ColumnLayout {
                    Layout.preferredWidth: 430
                    Layout.alignment: Qt.AlignTop
                    spacing: 10

                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        Text { text: "手机测量页"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Repeater {
                            model: [
                                ["启动本地服务", "node tools/phone-camera/server.js，终端会打印局域网地址。"],
                                ["连接", "手机和电脑连接同一 Wi-Fi，打开该地址。"],
                                ["测量", "固定手机，画面包含基座参考线；标出参考线两点和连杆两点，提交测量。"],
                                ["使用", "把生成的 calibration/captures/capture-*.json 填进零位标定表单。"]
                            ]
                            delegate: RowLayout {
                                id: astep
                                required property var modelData
                                Layout.fillWidth: true
                                spacing: 5
                                Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 2; name: "arrow.right"; color: pal.faint; size: 8 }
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 1
                                    Text { Layout.fillWidth: true; text: astep.modelData[0]; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold  }
                                    Text { Layout.fillWidth: true; text: astep.modelData[1]; color: pal.muted; font.pixelSize: 12; wrapMode: Text.Wrap }
                                }
                            }
                        }
                        Callout {
                            Layout.fillWidth: true
                            tone: "info"
                            text: "手机页面只做人工测量辅助：手机要固定、画面要有基座参考线；手持单张照片不能当绝对零位真值。"
                            symbol: "info.circle"
                        }
                    }

                    PanelBox {
                        Layout.fillWidth: true
                        padding: 14
                        spacing: 8
                        Text { text: "apply 之后"; color: pal.text; font.pixelSize: 14; font.weight: Font.Bold }
                        Repeater {
                            model: [
                                ["审阅并手动运行", "calibration/scripts/apply-offset-*.sh"],
                                ["手动重启 BodyHub", "或按厂家流程重新加载 offset。"],
                                ["复测", "回到同一参考姿态复测，运行 offset 复检并目视确认。"]
                            ]
                            delegate: RowLayout {
                                id: astep2
                                required property var modelData
                                Layout.fillWidth: true
                                spacing: 5
                                Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 2; name: "arrow.right"; color: pal.faint; size: 8 }
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 1
                                    Text { Layout.fillWidth: true; text: astep2.modelData[0]; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold  }
                                    Text { Layout.fillWidth: true; text: astep2.modelData[1]; color: pal.muted; font.pixelSize: 12; wrapMode: Text.Wrap }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
