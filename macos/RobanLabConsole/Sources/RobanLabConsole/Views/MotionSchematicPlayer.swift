import SwiftUI

// MARK: - 3D 机构示意播放器
// 投影与骨骼拓扑参考 Windows 版 MotionPreview.qml；配色与视觉改用系统 Palette（纸张底色、
// 酸性黄绿强调、橙色轨迹、面板 / 线条色），与页面其余部分保持统一。

struct MotionSchematicPlayer: View {
    @Environment(\.palette) private var palette

    var frames: [MotionSchematicFrame]
    var disabledJointIds: Set<Int>
    var height: CGFloat = 300
    var caption: String
    /// 注册表关节元数据（含 skeleton.parent），用于按真实拓扑连接骨骼。
    var joints: [MotionJointInfo] = []
    var testedJointIds: Set<Int> = []
    var clearanceJointIds: Set<Int> = []
    /// 用例涉及的关节（jointIds），用于推断需要绘制末端轨迹弧的手/脚/头。
    var activeJointIds: [Int] = []
    var requiresSuspension: Bool = false
    var phases: [MotionPhaseStep] = []
    var caseId: String = ""

    @State private var simTime: Double = 0
    @State private var playing = false
    @State private var speed: Double = 1.0
    @State private var camera = MotionSchematicCamera()
    @State private var activePreset: MotionSchematicCamera.Preset? = .iso
    @State private var dragLast: CGSize = .zero
    @State private var rotating = false
    @State private var zoomAtGestureStart: Double?

    private static let speeds: [Double] = [0.5, 1.0, 1.5, 2.5]

    private var duration: Double {
        max(frames.last?.t ?? 0, 0.1)
    }

    private var currentPose: MotionSchematicPose? {
        MotionSchematicSampler.pose(frames: frames, at: simTime)
    }

    private var bones: [MotionBoneLink] {
        MotionSkeletonTopology.bones(from: joints)
    }

    private var isEmptyPose: Bool {
        frames.isEmpty || (currentPose?.joints.isEmpty ?? true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            stage
            controls
            Slider(
                value: Binding(
                    get: { min(max(simTime, 0), duration) },
                    set: {
                        simTime = $0
                        playing = false
                    }
                ),
                in: 0...duration
            )
            .disabled(frames.count < 2)
            legend
        }
        .task(id: playing) {
            guard playing, frames.count > 1 else { return }
            var last = Date()
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 33_000_000)
                if Task.isCancelled { break }
                let now = Date()
                let dt = min(0.12, max(0, now.timeIntervalSince(last)))
                last = now
                let total = duration
                var next = simTime + dt * speed
                if next > total {
                    next = next.truncatingRemainder(dividingBy: max(total, 0.1))
                }
                simTime = next
            }
        }
        .onAppear { resetPlayback() }
        .onChange(of: frames.count) { _ in resetPlayback() }
    }

    // MARK: 顶部标题

    private var header: some View {
        HStack(spacing: 6) {
            Text(caption)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.muted)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(String(format: "%.1f / %.1f s", simTime, duration))
                .font(.system(size: 9.5, design: .monospaced))
                .foregroundStyle(palette.faint)
        }
    }

    // MARK: 3D 视口

    private var stage: some View {
        ZStack {
            RoundedRectangle(cornerRadius: Radii.small, style: .continuous)
                .fill(palette.panelAlt)
            if isEmptyPose {
                Text("暂无可绘制的机构示意数据")
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.faint)
            } else {
                ZStack(alignment: .topLeading) {
                    Canvas { context, size in
                        draw3D(context: &context, size: size)
                    }
                    .contentShape(Rectangle())
                    .gesture(rotateGesture)
                    .simultaneousGesture(zoomGesture)
                    topLeftHUD
                    bottomHUD
                }
            }
        }
        .frame(height: height)
        .clipShape(RoundedRectangle(cornerRadius: Radii.small, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: Radii.small, style: .continuous)
                .stroke(palette.line, lineWidth: 1)
        )
    }

    private var topLeftHUD: some View {
        VStack(alignment: .leading, spacing: 1) {
            if !caseId.isEmpty {
                Text(caseId)
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .foregroundStyle(palette.text.opacity(0.82))
            }
            let phase = phaseText(at: simTime)
            if !phase.isEmpty {
                Text("阶段 · \(phase)")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.muted)
            }
        }
        .padding(.leading, 10)
        .padding(.top, 9)
        .allowsHitTesting(false)
    }

    private var bottomHUD: some View {
        VStack {
            Spacer(minLength: 0)
            HStack(alignment: .bottom, spacing: 8) {
                if let meters = currentPose?.footDistanceMeters {
                    Text(String(format: "双脚距 %.1f cm", meters * 100) + " · " + (requiresSuspension ? "悬空吊挂" : "平地站立"))
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.muted)
                }
                Spacer(minLength: 0)
                Text("拖动旋转 · 双指缩放")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
            }
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
        .allowsHitTesting(false)
    }

    private var rotateGesture: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                rotating = true
                let dx = value.translation.width - dragLast.width
                let dy = value.translation.height - dragLast.height
                dragLast = value.translation
                camera.rotate(dx: dx, dy: dy)
                activePreset = nil
            }
            .onEnded { _ in
                dragLast = .zero
                rotating = false
            }
    }

    private var zoomGesture: some Gesture {
        MagnificationGesture()
            .onChanged { value in
                // 鼠标拖动旋转期间，系统偶尔会把拖拽事件喂给缩放手势；旋转中一律忽略。
                guard !rotating else { return }
                let factor = Double(value)
                guard factor.isFinite, factor > 0.05 else { return }
                let base = zoomAtGestureStart ?? camera.zoom
                if zoomAtGestureStart == nil { zoomAtGestureStart = base }
                camera.applyZoom(base * factor)
            }
            .onEnded { _ in zoomAtGestureStart = nil }
    }

    // MARK: 播放与视角控制

    private var controls: some View {
        HStack(spacing: 5) {
            Button(playing ? "暂停" : "播放") { togglePlay() }
                .btn(.primary, small: true)
                .disabled(frames.count < 2)
            Button(speedLabel) { cycleSpeed() }
                .btn(.ghost, small: true)
                .disabled(frames.isEmpty)
                .help("切换播放倍速")
            ForEach(MotionSchematicCamera.Preset.allCases) { preset in
                Button(preset.label) { selectPreset(preset) }
                    .btn(activePreset == preset ? .primary : .ghost, small: true)
                    .disabled(frames.isEmpty)
            }
            Spacer(minLength: 0)
            Button("−") { zoomBy(1 / 1.18) }
                .btn(.ghost, small: true)
                .help("缩小")
                .disabled(frames.isEmpty)
            Text("\(Int((camera.zoom * 100).rounded()))%")
                .font(.system(size: 9, design: .monospaced))
                .foregroundStyle(palette.faint)
                .frame(width: 34)
            Button("+") { zoomBy(1.18) }
                .btn(.ghost, small: true)
                .help("放大")
                .disabled(frames.isEmpty)
            Button("重置视角") { resetView() }
                .btn(.ghost, small: true)
                .disabled(frames.isEmpty)
        }
    }

    private var legend: some View {
        HStack(spacing: 10) {
            legendDot(palette.accentFg, "正式检测轴")
            legendDot(palette.blue, "避碰辅助轴")
            legendDot(palette.red, "已隔离关节")
            legendDot(palette.orange, "末端轨迹")
            Spacer(minLength: 0)
            if !disabledJointIds.isEmpty {
                Text("隔离 \(MotionTestOptions.jointList(Array(disabledJointIds)))")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
                    .lineLimit(1)
            }
        }
    }

    private func legendDot(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 3) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(text)
                .font(.system(size: 9))
                .foregroundStyle(palette.muted)
        }
    }

    private var speedLabel: String {
        speed == speed.rounded() ? "\(Int(speed))x" : String(format: "%.1fx", speed)
    }

    private func togglePlay() {
        guard frames.count > 1 else { return }
        if simTime >= duration - 0.01 { simTime = 0 }
        playing.toggle()
    }

    private func cycleSpeed() {
        if let idx = Self.speeds.firstIndex(of: speed) {
            speed = Self.speeds[(idx + 1) % Self.speeds.count]
        } else {
            speed = 1.0
        }
    }

    private func selectPreset(_ preset: MotionSchematicCamera.Preset) {
        camera = preset.camera
        activePreset = preset
    }

    private func resetView() {
        camera = MotionSchematicCamera.Preset.iso.camera
        activePreset = .iso
    }

    private func zoomBy(_ factor: Double) {
        camera.applyZoom(camera.zoom * factor)
    }

    private func resetPlayback() {
        camera = MotionSchematicCamera.Preset.iso.camera
        activePreset = .iso
        speed = 1.0
        simTime = duration * 0.22
        playing = frames.count > 1
    }

    private func phaseText(at t: Double) -> String {
        guard !phases.isEmpty else { return "" }
        for phase in phases {
            let start = phase.startSec ?? 0
            let end = phase.holdEndSec ?? phase.reachSec ?? start
            if t >= start && t <= end {
                return phase.label ?? phase.phase ?? ""
            }
        }
        if let last = phases.last { return last.label ?? last.phase ?? "" }
        return ""
    }

    // MARK: 语义配色（全部取自系统 Palette）

    private func jointColor(_ id: Int) -> Color {
        if disabledJointIds.contains(id) { return palette.red }
        if testedJointIds.contains(id) { return palette.accentFg }
        if clearanceJointIds.contains(id) { return palette.blue }
        return palette.muted.opacity(0.78)
    }

    private func nodeFill(_ id: Int) -> Color {
        if disabledJointIds.contains(id) { return palette.red }
        if testedJointIds.contains(id) { return palette.accent }
        if clearanceJointIds.contains(id) { return palette.blue }
        return palette.panel
    }

    private func nodeStroke(_ id: Int) -> Color {
        if disabledJointIds.contains(id) { return palette.red }
        if testedJointIds.contains(id) { return palette.text.opacity(0.55) }
        if clearanceJointIds.contains(id) { return palette.blue }
        return palette.muted
    }

    private func isHighlighted(_ id: Int) -> Bool {
        disabledJointIds.contains(id) || testedJointIds.contains(id) || clearanceJointIds.contains(id)
    }

    // MARK: 绘制

    private func pt(_ x: Double, _ y: Double, _ z: Double) -> MotionPoint {
        MotionPoint(x: x, y: y, z: z)
    }

    private func strokeLine(
        _ a: MotionPoint,
        _ b: MotionPoint,
        in context: inout GraphicsContext,
        size: CGSize,
        color: Color,
        width: CGFloat,
        dash: [CGFloat] = []
    ) {
        let pa = camera.project(a, in: size)
        let pb = camera.project(b, in: size)
        var path = Path()
        path.move(to: pa.point)
        path.addLine(to: pb.point)
        context.stroke(
            path,
            with: .color(color),
            style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: dash)
        )
    }

    private func drawPolygon(
        _ points: [MotionPoint],
        in context: inout GraphicsContext,
        size: CGSize,
        fill: Color?,
        stroke: Color?,
        lineWidth: CGFloat = 1.4
    ) {
        guard let first = points.first else { return }
        var path = Path()
        path.move(to: camera.project(first, in: size).point)
        for point in points.dropFirst() {
            path.addLine(to: camera.project(point, in: size).point)
        }
        path.closeSubpath()
        if let fill { context.fill(path, with: .color(fill)) }
        if let stroke {
            context.stroke(path, with: .color(stroke), style: StrokeStyle(lineWidth: lineWidth, lineJoin: .round))
        }
    }

    private func drawText(
        _ text: String,
        in context: inout GraphicsContext,
        at point: CGPoint,
        anchor: UnitPoint = .topLeading,
        size: CGFloat = 12,
        weight: Font.Weight = .regular,
        color: Color
    ) {
        var resolved = context.resolve(Text(text).font(.system(size: size, weight: weight)))
        resolved.shading = .color(color)
        context.draw(resolved, at: point, anchor: anchor)
    }

    private func draw3D(context: inout GraphicsContext, size: CGSize) {
        guard let pose = currentPose, !pose.joints.isEmpty else { return }
        let suspension = requiresSuspension
        let floorY: Double = suspension ? -0.49 : -0.42

        // 1. 极简地面：淡色底板 + 3x3 细网格
        let floorCorners = [
            pt(-0.38, floorY, -0.30),
            pt(0.38, floorY, -0.30),
            pt(0.38, floorY, 0.30),
            pt(-0.38, floorY, 0.30)
        ]
        drawPolygon(
            floorCorners,
            in: &context,
            size: size,
            fill: palette.line.opacity(0.10),
            stroke: palette.line.opacity(0.55),
            lineWidth: 0.8
        )
        let gridColor = palette.line.opacity(0.42)
        for gi in -1...1 {
            let xOffset = Double(gi) * 0.19
            strokeLine(pt(xOffset, floorY, -0.30), pt(xOffset, floorY, 0.30), in: &context, size: size, color: gridColor, width: 0.8)
            let zOffset = Double(gi) * 0.15
            strokeLine(pt(-0.38, floorY, zOffset), pt(0.38, floorY, zOffset), in: &context, size: size, color: gridColor, width: 0.8)
        }

        // 2. 前方 (+Z) 方向：地面细箭头 + 小字标注
        let arrowColor = palette.faint.opacity(0.8)
        let arrowTip = pt(0, floorY, 0.29)
        strokeLine(pt(0, floorY, 0.07), arrowTip, in: &context, size: size, color: arrowColor, width: 1.4)
        strokeLine(arrowTip, pt(-0.024, floorY, 0.245), in: &context, size: size, color: arrowColor, width: 1.4)
        strokeLine(arrowTip, pt(0.024, floorY, 0.245), in: &context, size: size, color: arrowColor, width: 1.4)
        let arrowLabel = camera.project(pt(0, floorY, 0.34), in: size)
        let labelX = min(max(arrowLabel.x, 24), Double(size.width) - 24)
        let labelY = min(arrowLabel.y + 8, Double(size.height) - 28)
        drawText(
            "前 (+Z)",
            in: &context,
            at: CGPoint(x: labelX, y: labelY),
            anchor: .center,
            size: 9,
            weight: .medium,
            color: palette.faint
        )

        // 3. 悬空吊挂示意（警示橙）
        if suspension {
            let hoist = palette.amber
            strokeLine(pt(-0.08, 0.32, 0), pt(-0.08, 0.50, 0), in: &context, size: size, color: hoist.opacity(0.85), width: 1.6, dash: [4, 3])
            strokeLine(pt(0.08, 0.32, 0), pt(0.08, 0.50, 0), in: &context, size: size, color: hoist.opacity(0.85), width: 1.6, dash: [4, 3])
            strokeLine(pt(-0.13, 0.50, 0), pt(0.13, 0.50, 0), in: &context, size: size, color: hoist, width: 2.6)
        }

        // 4. 末端 3D 轨迹弧（整段轨迹中手/脚/头的运动路径）
        if frames.count > 1 {
            let activeEnds = MotionSkeletonTopology.activeTrailEndIds(jointIds: activeJointIds)
            for endId in activeEnds.sorted() {
                var path = Path()
                var started = false
                for frame in frames {
                    guard let raw = frame.endEffectors?["\(endId)"] else { continue }
                    let projected = camera.project(raw, in: size).point
                    if started {
                        path.addLine(to: projected)
                    } else {
                        path.move(to: projected)
                        started = true
                    }
                }
                if started {
                    context.stroke(
                        path,
                        with: .color(palette.orange.opacity(0.75)),
                        style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round)
                    )
                }
            }
        }

        // 5. 躯干：后框淡描 + 连接线 + 酸性黄绿半透明前框
        let frontTorso = [pt(-0.12, 0, 0.055), pt(0.12, 0, 0.055), pt(0.13, 0.30, 0.055), pt(-0.13, 0.30, 0.055)]
        let backTorso = [pt(-0.12, 0, -0.055), pt(0.12, 0, -0.055), pt(0.13, 0.30, -0.055), pt(-0.13, 0.30, -0.055)]
        let thin = palette.line.opacity(0.6)
        drawPolygon(backTorso, in: &context, size: size, fill: palette.bg.opacity(0.35), stroke: thin, lineWidth: 0.9)
        for index in 0..<4 {
            strokeLine(frontTorso[index], backTorso[index], in: &context, size: size, color: thin, width: 0.8)
        }
        drawPolygon(
            frontTorso,
            in: &context,
            size: size,
            fill: palette.accent.opacity(0.13),
            stroke: palette.lineStrong.opacity(0.8),
            lineWidth: 1.1
        )

        // 6. 骨骼：按 joint-map 的 skeleton.parent 真实连接（parent=0 连到躯干原点）
        let origin = pt(0, 0, 0)
        for bone in bones {
            guard let cur = pose.point(forJointId: bone.jointId) else { continue }
            let prev: MotionPoint
            if bone.parentId > 0 {
                guard let parentPoint = pose.point(forJointId: bone.parentId) else { continue }
                prev = parentPoint
            } else {
                prev = origin
            }
            strokeLine(
                prev,
                cur,
                in: &context,
                size: size,
                color: jointColor(bone.jointId),
                width: isHighlighted(bone.jointId) ? 3.4 : 2.0
            )
        }

        // 7. 末端：脚 / 手爪 / 头顶（关节原点 → 末端位姿）
        for endId in MotionSkeletonTopology.endEffectorIds {
            guard let tip = pose.endEffectors[endId], let base = pose.point(forJointId: endId) else { continue }
            strokeLine(
                base,
                tip,
                in: &context,
                size: size,
                color: jointColor(endId),
                width: isHighlighted(endId) ? 3.2 : 2.2
            )
        }
        // 足板
        for footId in MotionSkeletonTopology.footEndIds {
            guard let tip = pose.endEffectors[footId] else { continue }
            let plate = [
                pt(tip.x - 0.04, tip.y - 0.012, tip.z - 0.055),
                pt(tip.x + 0.04, tip.y - 0.012, tip.z - 0.055),
                pt(tip.x + 0.04, tip.y - 0.012, tip.z + 0.055),
                pt(tip.x - 0.04, tip.y - 0.012, tip.z + 0.055)
            ]
            drawPolygon(
                plate,
                in: &context,
                size: size,
                fill: palette.line.opacity(0.16),
                stroke: jointColor(footId),
                lineWidth: 1.3
            )
        }
        // 手爪
        for clawId in MotionSkeletonTopology.gripperEndIds {
            guard let tip = pose.endEffectors[clawId], let base = pose.point(forJointId: clawId) else { continue }
            let color = jointColor(clawId)
            let dx = tip.x - base.x, dy = tip.y - base.y, dz = tip.z - base.z
            strokeLine(
                tip,
                pt(tip.x + dx * 0.25 - 0.018, tip.y + dy * 0.25, tip.z + dz * 0.25 + 0.018),
                in: &context, size: size, color: color, width: 1.8
            )
            strokeLine(
                tip,
                pt(tip.x + dx * 0.25 + 0.018, tip.y + dy * 0.25, tip.z + dz * 0.25 - 0.018),
                in: &context, size: size, color: color, width: 1.8
            )
        }
        // 头部目镜
        if let headTip = pose.endEffectors[MotionSkeletonTopology.headEndId] {
            strokeLine(
                pt(headTip.x - 0.038, headTip.y - 0.004, headTip.z),
                pt(headTip.x + 0.038, headTip.y - 0.004, headTip.z),
                in: &context, size: size, color: palette.blue, width: 2.6
            )
        }

        // 8. 关节节点（按深度从远到近绘制，近处覆盖远处）
        struct Node {
            let id: Int
            let x: Double
            let y: Double
            let depth: Double
            let highlighted: Bool
        }
        var nodes: [Node] = []
        for id in 1...MotionSkeletonTopology.jointCount {
            guard let point = pose.point(forJointId: id) else { continue }
            let projected = camera.project(point, in: size)
            nodes.append(Node(
                id: id,
                x: projected.x,
                y: projected.y,
                depth: projected.depth,
                highlighted: isHighlighted(id)
            ))
        }
        nodes.sort { $0.depth < $1.depth }
        for node in nodes {
            let radius: CGFloat = node.highlighted ? 4.6 : 2.6
            let rect = CGRect(x: node.x - radius, y: node.y - radius, width: radius * 2, height: radius * 2)
            let circle = Path(ellipseIn: rect)
            context.fill(circle, with: .color(nodeFill(node.id)))
            context.stroke(circle, with: .color(nodeStroke(node.id)), style: StrokeStyle(lineWidth: node.highlighted ? 1.3 : 1.0))
            if node.highlighted {
                let dy: Double = (node.id == 14 || node.id == 17) ? -9 : ((node.id == 13 || node.id == 16) ? 12 : 4)
                drawText(
                    "J\(node.id)",
                    in: &context,
                    at: CGPoint(x: node.x + 7, y: node.y + dy),
                    anchor: .leading,
                    size: 9.5,
                    weight: .semibold,
                    color: palette.text.opacity(0.85)
                )
            }
        }
    }
}
