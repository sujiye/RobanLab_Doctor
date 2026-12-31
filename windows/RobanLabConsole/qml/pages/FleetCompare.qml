import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts
import "../components"
import "../labels.js" as L

Popup {
    id: box
    objectName: "fleetCompare"
    parent: Overlay.overlay
    anchors.centerIn: parent
    width: Math.min(1380, parent.width - 32)
    height: Math.min(760, parent.height - 32)
    padding: 20
    modal: true
    focus: true
    closePolicy: busy ? Popup.NoAutoClose : Popup.CloseOnEscape
    readonly property var st: app.stateStore.data
    readonly property bool busy: !!st.fleetBusy
    readonly property var devices: L.list(st.fleetRobots)
    readonly property var result: st.fleetResult || ({})
    readonly property var proposal: result.candidate || null
    property var selected: []
    property bool changed: false
    property bool repairing: false
    property string pendingDelete: ""
    property string newIdText: ""
    property string newHostText: ""
    property string secretText: ""
    property string editHost: ""
    property string editLabel: ""
    property string pendingFocusId: ""
    readonly property var batch: st.fleetBatch || null
    function batchStatusLabel(s) {
        if (s === "running") return "执行中";
        if (s === "completed") return "已完成";
        if (s === "failed") return "部分失败";
        if (s === "cancelled") return "已取消";
        return String(s || "—");
    }
    function itemStatusLabel(s) {
        if (s === "ok") return "正常";
        if (s === "warn") return "警告";
        if (s === "fail") return "故障";
        if (s === "error") return "出错";
        if (s === "unreachable") return "不可达";
        if (s === "running") return "检测中";
        if (s === "pending") return "排队中";
        if (s === "skipped_changed") return "已变更跳过";
        return String(s || "—");
    }
    readonly property var failedBatchIds: {
        if (!batch || batch.status === "running") return [];
        var arr = [];
        var items = batch.items || [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i] || {};
            if (it.id && it.status && it.status !== "ok" && it.status !== "warn") arr.push(it.id);
        }
        return arr;
    }
    readonly property var singleSelectedDevice: {
        if (selected.length !== 1) return null;
        for (var i = 0; i < devices.length; i++) {
            if (devices[i] && devices[i].id === selected[0]) return devices[i];
        }
        return null;
    }
    onSingleSelectedDeviceChanged: {
        if (singleSelectedDevice) {
            editHost = String(singleSelectedDevice.host || "");
            editLabel = String(singleSelectedDevice.name || "");
        } else {
            editHost = "";
            editLabel = "";
        }
    }
    readonly property var labels: ({
        camera_chin: "下巴相机画面", chin_camera_node: "下巴相机节点", camera_color: "头部相机画面",
        expected_nodes: "预期节点", servo_temperature: "舵机温度", usb_cam_device: "相机 USB",
        battery_voltage: "电池电压", bodyhub_owner: "控制权", bodyhub_queues: "指令队列",
        dead_processes: "已退出进程", ros_master: "ROS 主节点", servo_scan: "舵机扫描", time_sync: "时钟同步"
    })
    function refresh() {
        selected = []
        changed = false
        app.fleet_action("list", "", "", "")
    }
    function openWithRobot(id) {
        box.pendingFocusId = String(id || "")
        box.open()
    }
    onDevicesChanged: {
        if (!box.pendingFocusId) return
        for (var i = 0; i < box.devices.length; i++) {
            var d = box.devices[i] || ({})
            if (String(d.id || "") === box.pendingFocusId) {
                box.selected = [box.pendingFocusId]
                box.changed = true
                box.pendingFocusId = ""
                return
            }
        }
    }
    onOpened: if (!busy) refresh()
    onClosed: {
        secretText = ""; approval.checked = false; newIdText = ""; newHostText = ""; pendingFocusId = ""
        app.load_reports(true)
    }
    background: Rectangle { color: pal.panel; radius: 14; border.color: pal.lineStrong }

    contentItem: ColumnLayout {
        spacing: 10
        RowLayout {
            Text { text: "多机对比"; font.pixelSize: 22; font.bold: true; color: pal.text }
            Item { Layout.fillWidth: true }
            Btn {
                objectName: "selectAll"
                text: box.selected.length === box.devices.length ? "清空选择" : "全选"
                enabled: !box.busy && box.devices.length >= 2 && box.devices.length <= 20
                small: true
                onClicked: {
                    box.selected = box.selected.length === box.devices.length ? [] : box.devices.map(r => r.id)
                    box.changed = true
                    approval.checked = false
                }
            }
            Btn { text: "导出 MD"; small: true; enabled: !box.busy && box.devices.length > 0; onClicked: app.fleet_export("md") }
            Btn { text: "导出 CSV"; small: true; enabled: !box.busy && box.devices.length > 0; onClicked: app.fleet_export("csv") }
            Btn { text: "刷新台账"; small: true; enabled: !box.busy; onClicked: box.refresh() }
            Btn { text: "关闭"; small: true; enabled: !box.busy; onClicked: box.close() }
        }
        Text {
            Layout.fillWidth: true
            text: "选择 2–20 台同型号设备。先并行只读检测，只有单台异常且其余设备正常时才考虑相机修复。"
            color: pal.muted; font.pixelSize: 13; wrapMode: Text.Wrap
        }
        // 第一行：登记新设备 + 临时 SSH 密码
        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            enabled: !box.busy
            InputField {
                Layout.preferredWidth: 130
                text: box.newIdText
                placeholder: "新编号"
                mono: true
                onEdited: function (t) { box.newIdText = t }
            }
            InputField {
                Layout.preferredWidth: 180
                text: box.newHostText
                placeholder: "机器人 IPv4 地址"
                mono: true
                onEdited: function (t) { box.newHostText = t }
            }
            Btn {
                text: "登记设备"; kind: "secondary"
                enabled: !!box.newIdText.trim() && !!box.newHostText.trim()
                onClicked: {
                    box.selected = []
                    app.fleet_action("add", box.newIdText, box.newHostText, "")
                }
            }
            Item { Layout.fillWidth: true }
            InputField {
                Layout.preferredWidth: 220
                text: box.secretText
                placeholder: "临时 SSH 密码"
                password: true
                mono: true
                onEdited: function (t) { box.secretText = t }
            }
        }
        // 第二行：所选设备批量操作
        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            enabled: !box.busy
            Btn {
                objectName: "preview"
                text: "只读对比 (" + box.selected.length + ")"
                kind: "primary"
                enabled: box.selected.length >= 2 && box.selected.length <= 20
                onClicked: {
                    box.changed = false
                    box.repairing = false
                    approval.checked = false
                    app.fleet_action("compare", JSON.stringify(box.selected), "", box.secretText)
                    box.secretText = ""
                }
            }
            Btn {
                text: "批量体检 (" + box.selected.length + ")"
                kind: "secondary"
                enabled: !box.busy && box.selected.length >= 1
                onClicked: {
                    app.fleet_batch(JSON.stringify(box.selected), box.secretText)
                    box.secretText = ""
                }
            }
            Btn {
                text: "安装公钥 (" + box.selected.length + ")"
                kind: "secondary"
                enabled: !box.busy && box.selected.length >= 1
                onClicked: {
                    app.fleet_bootstrap_keys(JSON.stringify(box.selected), box.secretText)
                    box.secretText = ""
                }
            }
            Item { Layout.fillWidth: true }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            visible: box.selected.length === 1 && !box.busy
            InputField {
                Layout.preferredWidth: 164
                text: box.editHost
                placeholder: "更新 IPv4"
                mono: true
                onEdited: function (t) { box.editHost = t }
            }
            InputField {
                Layout.preferredWidth: 128
                text: box.editLabel
                placeholder: "设备名称"
                onEdited: function (t) { box.editLabel = t }
            }
            Btn {
                text: "更新地址"
                small: true
                kind: "secondary"
                enabled: !!box.editHost.trim()
                onClicked: app.fleet_update_host(box.selected[0], box.editHost, box.editLabel)
            }
            Btn {
                text: "生成单机验收报告"
                small: true
                onClicked: app.fleet_report(box.selected[0])
            }
            Btn {
                text: "删除设备"
                small: true
                kind: "ghost"
                onClicked: box.pendingDelete = box.selected[0]
            }
            Item { Layout.fillWidth: true }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            visible: box.pendingDelete.length > 0
            Text { text: "确认从台账删除 " + box.pendingDelete + "？"; color: pal.red; font.pixelSize: 13; wrapMode: Text.Wrap; Layout.fillWidth: true }
            Btn {
                text: "确认删除"; small: true; kind: "danger"
                onClicked: { app.fleet_delete(box.pendingDelete); box.pendingDelete = ""; box.selected = [] }
            }
            Btn { text: "取消"; small: true; kind: "ghost"; onClicked: box.pendingDelete = "" }
        }
        RowLayout {
            Layout.fillWidth: true; Layout.fillHeight: true; spacing: 14
            ListView {
                Layout.preferredWidth: 228; Layout.fillHeight: true
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                boundsMovement: Flickable.StopAtBounds
                enabled: !box.busy
                model: box.devices
                ScrollBar.vertical: Basic.ScrollBar {}
                Text { visible: !box.devices.length; text: "暂无设备，请先登记。"; color: pal.muted }
                delegate: Basic.CheckBox {
                    id: devCheck
                    required property var modelData
                    objectName: "pick-" + modelData.id
                    text: modelData.id
                    width: ListView.view.width - 12
                    checked: box.selected.indexOf(modelData.id) >= 0
                    indicator: Rectangle {
                        implicitWidth: 16; implicitHeight: 16
                        x: devCheck.leftPadding
                        y: devCheck.height / 2 - height / 2
                        radius: 4
                        color: devCheck.checked ? pal.accent : pal.panelAlt
                        border.width: 1
                        border.color: devCheck.checked ? pal.accent : pal.lineStrong
                        Icon {
                            visible: devCheck.checked
                            anchors.centerIn: parent
                            name: "checkmark"
                            color: pal.accentInk
                            size: 10
                        }
                    }
                    contentItem: Text {
                        leftPadding: parent.indicator.width + 7
                        readonly property bool staleHost: !!(modelData.lastSelfcheck && modelData.lastSelfcheck.staleForCurrentHost === true)
                        text: {
                            var sub = String(modelData.host || "");
                            var tags = [];
                            if (staleHost) tags.push("已换址·待复检");
                            var dis = L.list(modelData.disabledJointIds);
                            if (dis.length > 0) tags.push("隔离" + dis.length + "轴");
                            if (tags.length > 0) sub += " · " + tags.join(" / ");
                            return parent.text + ((modelData.name && modelData.name !== modelData.id) ? " · " + modelData.name : "") + "\n" + sub;
                        }
                        color: staleHost ? pal.amber : pal.text
                        elide: Text.ElideRight; font.pixelSize: 13
                    }
                    onToggled: {
                        const id = modelData.id
                        box.selected = checked ? box.selected.concat([id]) : box.selected.filter(x => x !== id)
                        box.changed = true
                        approval.checked = false
                    }
                }
            }
            Rectangle {
                Layout.fillHeight: true; Layout.fillWidth: true
                color: pal.panelAlt; radius: 10
                ColumnLayout {
                    anchors.fill: parent; anchors.margins: 12
                    Text {
                        Layout.fillWidth: true; color: pal.text; font.pixelSize: 14; font.bold: true; wrapMode: Text.Wrap
                        text: box.busy ? (box.repairing ? "正在重新核对、修复及复检…" : "正在读取，请稍候…")
                            : box.changed ? "选择已更改，请重新对比"
                            : box.result.robots ? L.list(box.result.robots).length + " 台设备 · " + L.list(box.result.matrix).length + " 项检查 · 只列异常和未知项"
                            : "对比结果"
                    }
                    Text {
                        Layout.fillWidth: true; wrapMode: Text.Wrap; color: pal.red; font.pixelSize: 13
                        visible: !!text
                        text: box.changed || !box.result.robots ? "" : L.list(box.result.robots).filter(r => !r.online)
                              .map(r => r.id + " 离线或检测失败").join("  ")
                    }
                    ListView {
                        Layout.fillWidth: true; Layout.fillHeight: true
                        clip: true; spacing: 8
                        boundsBehavior: Flickable.StopAtBounds
                        boundsMovement: Flickable.StopAtBounds
                        model: box.changed ? [] : L.list(box.result.matrix).filter(r => r.verdict !== "ok")
                        ScrollBar.vertical: Basic.ScrollBar {}
                        delegate: Column {
                            required property var modelData
                            width: ListView.view.width - 14; spacing: 3
                            Text {
                                width: parent.width; wrapMode: Text.Wrap; color: pal.text
                                font.pixelSize: 14; font.bold: true
                                text: ({isolated:"单机异常",common:"多机异常",unknown:"证据不足"})[modelData.verdict]
                                      + "  ·  " + (box.labels[modelData.id] || modelData.id)
                            }
                            Text {
                                width: parent.width; wrapMode: Text.Wrap; color: pal.muted; font.pixelSize: 13
                                text: L.list(modelData.values).map((v,i) => L.list(box.result.robots)[i].id + " " +
                                      ({ok:"正常",warn:"警告",fail:"失败",unknown:"未知",missing:"缺失"})[v]).join("   ")
                            }
                        }
                    }
                    Rectangle {
                        Layout.fillWidth: true
                        visible: box.batch !== null
                        implicitHeight: batchCol.implicitHeight + 16
                        radius: 6
                        color: pal.panel
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: batchCol
                            anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 4
                            RowLayout {
                                Layout.fillWidth: true
                                Text {
                                    Layout.fillWidth: true
                                    text: box.batch ? ("批量体检 · " + box.batchStatusLabel(box.batch.status) + " · " + (box.batch.completed || 0) + "/" + (box.batch.total || 0)) : ""
                                    color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold
                                }
                                Btn {
                                    visible: box.failedBatchIds.length > 0 && !box.busy
                                    text: "重试失败项 (" + box.failedBatchIds.length + ")"
                                    small: true
                                    kind: "secondary"
                                    onClicked: {
                                        app.fleet_batch(JSON.stringify(box.failedBatchIds), box.secretText)
                                        box.secretText = ""
                                    }
                                }
                            }
                            Repeater {
                                model: box.batch ? L.list(box.batch.items) : []
                                delegate: Text {
                                    required property var modelData
                                    Layout.fillWidth: true
                                    text: (modelData.id || "") + " · " + box.itemStatusLabel(modelData.status) + (modelData.error ? " · " + modelData.error : "")
                                    color: modelData.status === "ok" ? pal.ok : (modelData.status === "warn" ? pal.amber : (modelData.status === "fail" || modelData.status === "error" || modelData.status === "unreachable" ? pal.red : pal.muted))
                                    font.pixelSize: 13
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                    }
                    Text {
                        Layout.fillWidth: true; visible: !!text
                        color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap; textFormat: Text.PlainText
                        text: box.st.fleetMessage || ""
                    }
                }
            }
        }
        RowLayout {
            visible: !!box.proposal && !box.changed && !box.busy
            Basic.CheckBox {
                id: approval
                objectName: "approval"
                text: box.proposal ? "确认仅重启 " + box.proposal.robotId + " 的下巴相机节点一次。请确认现场安全，如需密码请重新输入。" : ""
                Layout.fillWidth: true
                indicator: Rectangle {
                    implicitWidth: 16; implicitHeight: 16
                    x: approval.leftPadding
                    y: approval.height / 2 - height / 2
                    radius: 4
                    color: approval.checked ? pal.accent : pal.panelAlt
                    border.width: 1
                    border.color: approval.checked ? pal.accent : pal.lineStrong
                    Icon {
                        visible: approval.checked
                        anchors.centerIn: parent
                        name: "checkmark"
                        color: pal.accentInk
                        size: 10
                    }
                }
                contentItem: Text {
                    leftPadding: approval.indicator.width + 8
                    wrapMode: Text.Wrap; color: pal.text
                    text: approval.text
                }
            }
            Btn {
                objectName: "apply"
                text: "确认并复检"; kind: "amber"
                enabled: approval.checked && !!box.proposal && !box.changed && !box.busy
                onClicked: {
                    box.repairing = true
                    approval.checked = false
                    app.fleet_action("repair", box.result.planId, "", box.secretText)
                    box.secretText = ""
                }
            }
        }
    }
}
