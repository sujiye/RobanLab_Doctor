import QtQuick
import QtQuick.Layouts

// 中间关节损坏降级决策树（原生 QML 绘制）
ColumnLayout {
    id: root
    spacing: 8

    readonly property var lanes: [
        {
            title: "1. 头部链（21 水平 → 22 俯仰）",
            hint: "",
            boxes: [
                { title: "CP-HEAD-SWEEP ✓", detail: "21,22 全好", tone: "ok" },
                { title: "坏 J21 → 降级 SJ-22", detail: "单测俯仰（独立无碰撞）", tone: "warn" },
                { title: "坏 J22 → 降级 SJ-21", detail: "单测水平转头", tone: "warn" },
                { title: "21 + 22 全坏 → 跳过头部并隔离", detail: "报告记录头部隔离", tone: "fail" }
            ]
        },
        {
            title: "2. 双臂与双爪链（右 13→14→15→19 / 左 16→17→18→20）· 先左右解耦",
            hint: "注：✓ = 已在二代机（Roban 2.0）真机实测通过；左臂全部由镜像模板自动展开。",
            boxes: [
                { title: "全健康合并联动", detail: "CP-ARMS-FULL [13–20] 单步覆盖双臂与双爪（48.7s）", tone: "ok" },
                { title: "任一轴坏损", detail: "好侧走单臂 FULL；坏侧进单臂降级", tone: "info" },
                { title: "坏外展 14/17 → NO-ABD [13,15,19] ✓", detail: "改用肩前举 −25° 避躯干，再测肘+爪（禁后摆）", tone: "warn" },
                { title: "坏前举 13/16 → NO-FLEX [14,15,19] ✓", detail: "改用肩外展 −45° 避大腿，再测肘+爪+外展", tone: "warn" },
                { title: "坏肘 15/18 → NO-ELBOW [13,14,19] ✓", detail: "保持外展 −45° 避躯干，测肩前后摆+爪+大外展", tone: "warn" },
                { title: "坏爪 → 单爪 ONLY ✓ · 坏 13+14 → 报修", detail: "同臂多轴坏损建议换机，余轴按净空安全点测", tone: "fail" }
            ]
        },
        {
            title: "3. 双腿链（左 1→2→3→4→5→6 / 右 7→8→9→10→11→12）· 平地闭链 vs 悬空开链",
            hint: "",
            boxes: [
                { title: "平地站立（12 腿轴全完好 · 日常默认）", detail: "CP-LEGS-STAND-FULL [2–6,8–12]（22.6s：深蹲 18°/s → 回正停稳 → 侧摆 6°/s）\n完成后悬空执行 CP-LEGS-ROLL-YAW-SUSPENDED（20.7s ✓）补齐 J1、J7 即全覆盖 22/22 轴；日常无需再跑悬空大屈伸", tone: "ok" },
                { title: "任一腿轴损坏（1–12 任一坏）", detail: "平地闭链约束与承重稳定被破坏；自动拦截平地深蹲与侧摆，引导切换悬空开链测其余健康轴", tone: "fail" },
                { title: "悬空开链（强制 7 项吊挂确认）", detail: "矢状面（3–5 / 9–11）：左右腿独立解耦\n滚转/偏航（1,2,6 / 7,8,12）：按 J2/J8 分叉\n平移后 50Hz 联合净空复核（髋容差 ≤ 3°）", tone: "info" },
                { title: "悬空专项·大行程矢状面（20–22°/s）", detail: "适用时机：机器人无法平地站立或需测平地蹲不到的伸直/大屈膝行程\n全好：PITCH-SUSPENDED（14.9s ✓）\n坏髋 3/9 → NO-HIP-PITCH · 坏膝 4/10 → NO-KNEE · 坏踝 5/11 → NO-ANKLE-PITCH", tone: "warn" },
                { title: "悬空·滚转/偏航一次分腿合并", detail: "全好：ROLL-YAW-SUSPENDED（20.7s ✓）\n坏 1/7/6/12 → 对应 NO-* 合并（20.7s）\n坏 2 → 借右腿 J8=+22° 合并让路（19.8s ✓）\n坏 8 → 借左腿 J2=−22° 合并让路（19.8s）", tone: "warn" },
                { title: "多轴硬件故障", detail: "J2 与 J8 同时损坏时无法自动分腿避碰；同腿矢状面损坏 ≥2 轴判定为多轴硬件故障并建议换机；冲突拦截仅返回同部位可用替代方案", tone: "fail" }
            ]
        }
    ]

    Repeater {
        model: root.lanes
        delegate: Rectangle {
            required property var modelData
            Layout.fillWidth: true
            implicitHeight: laneCol.implicitHeight + 18
            radius: 8
            color: pal.panelAlt
            border.width: 1
            border.color: pal.line

            ColumnLayout {
                id: laneCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: 9
                spacing: 6
                Text {
                    Layout.fillWidth: true
                    text: modelData.title
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    wrapMode: Text.Wrap
                }
                Repeater {
                    model: modelData.boxes
                    delegate: MotionRuleCard {
                        required property var modelData
                        title: modelData.title
                        detail: modelData.detail
                        tone: modelData.tone
                    }
                }
                Text {
                    visible: !!modelData.hint && modelData.hint.length > 0
                    Layout.fillWidth: true
                    text: modelData.hint || ""
                    color: pal.faint
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                }
            }
        }
    }
}
