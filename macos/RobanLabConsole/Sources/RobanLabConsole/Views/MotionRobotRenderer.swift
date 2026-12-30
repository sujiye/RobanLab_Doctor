import SwiftUI

/// 运动预演的实体机器人 3D 场景渲染器（纯 SwiftUI Canvas）。
///
/// 与 Windows 版 `MotionPreview.qml` 使用同一套透视相机与关节坐标，但把原来的线条骨架升级为
/// 带体积和明暗的风格化 Roban 人形机器人：
/// - 壳体部件（躯干梯形胸甲、头部+面罩、上/前臂、大腿/小腿、足板、肩/髋球关节）用平直着色面片与
///   渐变胶囊/球体绘制，并按相机深度从远到近排序（画家算法）；
/// - 机身外部语义：地面网格与软阴影、前方 +Z 箭头、悬空吊挂、橙色末端轨迹，
///   受测 / 避碰 / 隔离关节以彩色定位环 + 标签叠加在最上层；
/// - 头部水平/俯仰与足部朝向取自 `previewFrames.anglesDeg`（J21/J22、J1/J7），与骨架姿态同步。
struct MotionRobotRenderer {
    var pose: MotionSchematicPose
    var frames: [MotionSchematicFrame]
    var angles: [Double]?
    var activeJointIds: [Int]
    var camera: MotionSchematicCamera
    var palette: Palette
    var testedJointIds: Set<Int>
    var clearanceJointIds: Set<Int>
    var isolatedJointIds: Set<Int>
    var requiresSuspension: Bool
    var simTime: Double = 0

    private typealias V3 = SIMD3<Double>

    // MARK: - 材质

    private enum MaterialKind {
        case shell
        case graphite
    }

    private struct Material {
        let light: Color
        let base: Color
        let shade: Color
        /// 由暗到亮的平直着色色阶（面片用）。
        let ramp: [Color]
        let outline: Color
    }

    private var ink: Color {
        palette.isDark ? Color(hex: 0x0A0C08) : Color(hex: 0x4C5241)
    }

    private var shellMaterial: Material {
        if palette.isDark {
            return Material(
                light: Color(hex: 0xF8F9EF),
                base: Color(hex: 0xDDE1D0),
                shade: Color(hex: 0x99A08C),
                ramp: [Color(hex: 0x8D9480), Color(hex: 0xB9BFAC), Color(hex: 0xDFE3D2), Color(hex: 0xF6F7EC)],
                outline: ink
            )
        }
        return Material(
            light: Color(hex: 0xFFFFFF),
            base: Color(hex: 0xF1F1E6),
            shade: Color(hex: 0xC8C9B8),
            ramp: [Color(hex: 0xC6C7B6), Color(hex: 0xE0E1D2), Color(hex: 0xF4F4EA), Color(hex: 0xFFFFFF)],
            outline: ink
        )
    }

    private var graphiteMaterial: Material {
        if palette.isDark {
            return Material(
                light: Color(hex: 0x848D74),
                base: Color(hex: 0x5A634E),
                shade: Color(hex: 0x333A2C),
                ramp: [Color(hex: 0x232A1F), Color(hex: 0x3B4333), Color(hex: 0x56604A), Color(hex: 0x7A836C)],
                outline: Color(hex: 0x0A0C08)
            )
        }
        return Material(
            light: Color(hex: 0x7C8472),
            base: Color(hex: 0x565D4C),
            shade: Color(hex: 0x31362A),
            ramp: [Color(hex: 0x2A2F24), Color(hex: 0x434A3A), Color(hex: 0x5E6653), Color(hex: 0x838B75)],
            outline: Color(hex: 0x30352A)
        )
    }

    private func material(_ kind: MaterialKind) -> Material {
        switch kind {
        case .shell: return shellMaterial
        case .graphite: return graphiteMaterial
        }
    }

    // MARK: - 图元规格

    private struct Decal {
        /// BoxSpec 中为盒子局部坐标；TorsoSpec 中为世界坐标。
        let points: [V3]
        let fill: Color
        let stroke: Color?
        let lineWidth: CGFloat
    }

    private struct BoxSpec {
        let center: V3
        let size: V3
        let yaw: Double
        let pitch: Double
        let materialKind: MaterialKind
        let decals: [Decal]
    }

    private struct TorsoSpec {
        let bottom: V3
        let top: V3
        let bottomHalfWidth: Double
        let bottomHalfDepth: Double
        let topHalfWidth: Double
        let topHalfDepth: Double
        let materialKind: MaterialKind
        let decals: [Decal]
    }

    private enum PartKind {
        case capsule(a: V3, b: V3, radius: Double, material: MaterialKind)
        case sphere(center: V3, radius: Double, material: MaterialKind)
        case box(BoxSpec)
        case torso(TorsoSpec)
    }

    private struct Part {
        let depth: Double
        let order: Int
        let kind: PartKind
    }

    private struct FaceDraw {
        let points: [V3]
        let fill: Color
        let stroke: Color?
        let lineWidth: CGFloat
        let depth: Double
    }

    // MARK: - 入口

    func draw(context: inout GraphicsContext, size: CGSize) {
        guard !pose.joints.isEmpty else { return }
        let floorY: Double = requiresSuspension ? -0.49 : -0.42

        drawFloor(context: &context, size: size, floorY: floorY)
        drawForwardIndicator(context: &context, size: size, floorY: floorY)
        if requiresSuspension {
            drawHoist(context: &context, size: size)
        }
        drawTrails(context: &context, size: size)

        let parts = buildParts(size: size).sorted {
            $0.depth == $1.depth ? $0.order < $1.order : $0.depth < $1.depth
        }
        for part in parts {
            draw(part: part, context: &context, size: size)
        }
        drawCurrentEndEffectors(context: &context, size: size)
        drawJointMarkers(context: &context, size: size)
    }

    // MARK: - 地面 / 方向 / 悬吊 / 轨迹

    private func pt(_ x: Double, _ y: Double, _ z: Double) -> V3 {
        V3(x, y, z)
    }

    private func point(_ v: V3) -> MotionPoint {
        MotionSchematicMath.point(v)
    }

    private func project(_ v: V3, size: CGSize) -> MotionSchematicCamera.Projected {
        camera.project(point(v), in: size)
    }

    private func depth(of points: [V3], size: CGSize) -> Double {
        guard !points.isEmpty else { return 0 }
        let total = points.reduce(0.0) { $0 + project($1, size: size).depth }
        return total / Double(points.count)
    }

    private func shadowCenter() -> (x: Double, z: Double) {
        let left = pose.endEffectors[6] ?? pose.point(forJointId: 6)
        let right = pose.endEffectors[12] ?? pose.point(forJointId: 12)
        guard let left, let right else { return (0, 0.01) }
        return ((left.x + right.x) / 2, (left.z + right.z) / 2 + 0.015)
    }

    private func drawFloor(context: inout GraphicsContext, size: CGSize, floorY: Double) {
        let corners = [
            pt(-0.40, floorY, -0.31),
            pt(0.40, floorY, -0.31),
            pt(0.40, floorY, 0.31),
            pt(-0.40, floorY, 0.31)
        ]
        drawPolygon(
            corners,
            fill: palette.line.opacity(0.10),
            stroke: palette.line.opacity(0.50),
            lineWidth: 0.8,
            context: &context,
            size: size
        )

        // 转台虚线圆环：拖动旋转时提供空间参考。
        var ring = Path()
        for i in 0..<44 {
            let a = Double(i) / 44 * 2 * Double.pi
            let projected = project(pt(cos(a) * 0.305, floorY + 0.0004, sin(a) * 0.305), size: size).point
            if i == 0 { ring.move(to: projected) } else { ring.addLine(to: projected) }
        }
        ring.closeSubpath()
        context.stroke(ring, with: .color(palette.lineStrong.opacity(0.32)), style: StrokeStyle(lineWidth: 0.8, dash: [2.5, 3.5]))

        let gridColor = palette.line.opacity(0.42)
        for gi in -1...1 {
            let xOffset = Double(gi) * 0.20
            strokeLine(pt(xOffset, floorY, -0.31), pt(xOffset, floorY, 0.31), color: gridColor, width: 0.8, context: &context, size: size)
            let zOffset = Double(gi) * 0.155
            strokeLine(pt(-0.40, floorY, zOffset), pt(0.40, floorY, zOffset), color: gridColor, width: 0.8, context: &context, size: size)
        }

        // 落地软阴影：两层同心投影椭圆（悬空时更小更淡）。
        let center = shadowCenter()
        let base = palette.isDark ? Color.black : palette.text
        let layers: [(rx: Double, rz: Double, alpha: Double)] = requiresSuspension
            ? [(0.20, 0.13, 0.34), (0.14, 0.09, 0.55)]
            : [(0.27, 0.18, 0.42), (0.19, 0.12, 0.72)]
        let shadowAlpha: Double = palette.isDark ? 0.34 : 0.075
        for layer in layers {
            var path = Path()
            for i in 0..<32 {
                let a = Double(i) / 32 * 2 * Double.pi
                let p = pt(center.x + cos(a) * layer.rx, floorY + 0.0008, center.z + sin(a) * layer.rz)
                let projected = project(p, size: size).point
                if i == 0 { path.move(to: projected) } else { path.addLine(to: projected) }
            }
            path.closeSubpath()
            context.fill(path, with: .color(base.opacity(shadowAlpha * layer.alpha)))
        }
    }

    private func drawForwardIndicator(context: inout GraphicsContext, size: CGSize, floorY: Double) {
        let arrowColor = palette.faint.opacity(0.8)
        let tip = pt(0, floorY, 0.30)
        strokeLine(pt(0, floorY, 0.07), tip, color: arrowColor, width: 1.4, context: &context, size: size)
        strokeLine(tip, pt(-0.024, floorY, 0.252), color: arrowColor, width: 1.4, context: &context, size: size)
        strokeLine(tip, pt(0.024, floorY, 0.252), color: arrowColor, width: 1.4, context: &context, size: size)
        let label = project(pt(0, floorY, 0.35), size: size)
        let labelX = min(max(label.x, 24), Double(size.width) - 24)
        let labelY = min(label.y + 8, Double(size.height) - 28)
        drawText(
            "前 (+Z)",
            in: &context,
            at: CGPoint(x: labelX, y: labelY),
            anchor: .center,
            size: 9,
            weight: .medium,
            color: palette.faint
        )
    }

    private func drawHoist(context: inout GraphicsContext, size: CGSize) {
        let hoist = palette.amber
        let barZ = -0.03
        // 安全吊带从头顶吊梁垂到背包顶部吊点（下端被躯干/背包自然遮挡，读起来像挂在背部）。
        for x in [-0.08, 0.08] {
            strokeLine(pt(x, 0.50, barZ), pt(x, 0.265, -0.06), color: hoist.opacity(0.85), width: 1.6, dash: [4, 3], context: &context, size: size)
        }
        strokeLine(pt(-0.135, 0.50, barZ), pt(0.135, 0.50, barZ), color: hoist, width: 2.6, context: &context, size: size)
        // 吊梁两端的挂环。
        for x in [-0.135, 0.135] {
            drawMarkerCircle(center: project(pt(x, 0.50, barZ), size: size).point, radius: 2.4, fill: palette.panel, stroke: hoist, lineWidth: 1.2, context: &context)
        }
    }

    private func trailSamples(endId: Int) -> [(t: Double, point: MotionPoint)] {
        var samples: [(t: Double, point: MotionPoint)] = []
        for frame in frames {
            guard let raw = frame.endEffectors?["\(endId)"] else { continue }
            samples.append((frame.t ?? 0, raw))
        }
        guard samples.count > 1 else { return samples }
        let firstT = samples[0].t
        let lastT = samples[samples.count - 1].t
        guard simTime > firstT + 1e-6, simTime < lastT - 1e-6 else { return samples }
        guard let interpolated = MotionSchematicSampler.pose(frames: frames, at: simTime)?.endEffectors[endId] else {
            return samples
        }
        if let insertAt = samples.firstIndex(where: { $0.t >= simTime }) {
            samples.insert((simTime, interpolated), at: insertAt)
        }
        return samples
    }

    private func drawTrails(context: inout GraphicsContext, size: CGSize) {
        guard frames.count > 1 else { return }
        let activeEnds = MotionSkeletonTopology.activeTrailEndIds(jointIds: activeJointIds)
        guard !activeEnds.isEmpty else { return }
        for endId in activeEnds.sorted() {
            let samples = trailSamples(endId: endId)
            guard samples.count > 1 else { continue }
            var past = Path()
            var future = Path()
            var pastStarted = false
            var futureStarted = false
            for sample in samples {
                let projected = project(V3(sample.point.x, sample.point.y, sample.point.z), size: size).point
                if sample.t <= simTime + 1e-6 {
                    if pastStarted { past.addLine(to: projected) } else { past.move(to: projected); pastStarted = true }
                }
                if sample.t >= simTime - 1e-6 {
                    if futureStarted { future.addLine(to: projected) } else { future.move(to: projected); futureStarted = true }
                }
            }
            if pastStarted {
                context.stroke(
                    past,
                    with: .color(palette.orange.opacity(0.15)),
                    style: StrokeStyle(lineWidth: 6.5, lineCap: .round, lineJoin: .round)
                )
                context.stroke(
                    past,
                    with: .color(palette.orange.opacity(0.88)),
                    style: StrokeStyle(lineWidth: 2.0, lineCap: .round, lineJoin: .round)
                )
            }
            if futureStarted {
                context.stroke(
                    future,
                    with: .color(palette.orange.opacity(0.45)),
                    style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round, dash: [3.5, 4])
                )
            }
        }
    }

    private func drawCurrentEndEffectors(context: inout GraphicsContext, size: CGSize) {
        guard frames.count > 1 else { return }
        let activeEnds = MotionSkeletonTopology.activeTrailEndIds(jointIds: activeJointIds)
        guard !activeEnds.isEmpty,
              let pose = MotionSchematicSampler.pose(frames: frames, at: simTime) else { return }
        for endId in activeEnds.sorted() {
            guard let raw = pose.endEffectors[endId] else { continue }
            let projected = project(V3(raw.x, raw.y, raw.z), size: size)
            let center = projected.point
            // 菱形标记：与圆形关节定位环区分（当前末端位置）。
            var diamond = Path()
            let r: CGFloat = 4.2
            diamond.move(to: CGPoint(x: center.x, y: center.y - r))
            diamond.addLine(to: CGPoint(x: center.x + r, y: center.y))
            diamond.addLine(to: CGPoint(x: center.x, y: center.y + r))
            diamond.addLine(to: CGPoint(x: center.x - r, y: center.y))
            diamond.closeSubpath()
            context.fill(diamond, with: .color(palette.panelAlt.opacity(0.9)))
            context.stroke(diamond, with: .color(palette.orange), style: StrokeStyle(lineWidth: 1.4, lineJoin: .round))
            let dot = CGRect(x: center.x - 1.6, y: center.y - 1.6, width: 3.2, height: 3.2)
            context.fill(Path(ellipseIn: dot), with: .color(palette.orange))
        }
    }

    // MARK: - 机器人部件构建

    private func joint(_ id: Int) -> V3? {
        pose.point(forJointId: id).map(MotionSchematicMath.vector)
    }

    private func endEffector(_ id: Int) -> V3? {
        if let p = pose.endEffectors[id] {
            return MotionSchematicMath.vector(p)
        }
        guard let base = joint(id) else { return nil }
        switch id {
        case 22:
            return base + V3(0, 0.03, 0)
        case 6, 12:
            return base + V3(0, -0.027, 0)
        case 19:
            guard let elbow = joint(15) else { return base + V3(0, -0.03, 0) }
            return base + MotionSchematicMath.normalized(base - elbow) * 0.03
        case 20:
            guard let elbow = joint(18) else { return base + V3(0, -0.03, 0) }
            return base + MotionSchematicMath.normalized(base - elbow) * 0.03
        default:
            return nil
        }
    }

    private func angleRadians(_ jointId: Int) -> Double {
        guard let angles, angles.indices.contains(jointId - 1) else { return 0 }
        return angles[jointId - 1] * .pi / 180
    }

    private func rotateVector(_ v: V3, yaw: Double, pitch: Double) -> V3 {
        var out = v
        if pitch != 0 {
            out = MotionSchematicMath.rotate(out, axis: V3(1, 0, 0), radians: pitch)
        }
        if yaw != 0 {
            out = MotionSchematicMath.rotate(out, axis: V3(0, 1, 0), radians: yaw)
        }
        return out
    }

    private func buildParts(size: CGSize) -> [Part] {
        var parts: [Part] = []

        func depth(_ p: V3) -> Double {
            project(p, size: size).depth
        }

        func appendPart(depth: Double, kind: PartKind) {
            parts.append(Part(depth: depth, order: parts.count, kind: kind))
        }

        func addBox(center: V3, size: V3, yaw: Double = 0, pitch: Double = 0, material: MaterialKind, decals: [Decal] = []) {
            let spec = BoxSpec(center: center, size: size, yaw: yaw, pitch: pitch, materialKind: material, decals: decals)
            appendPart(depth: depth(center), kind: .box(spec))
        }

        func addCapsule(_ a: V3, _ b: V3, radius: Double, material: MaterialKind) {
            guard MotionSchematicMath.length(b - a) > 0.0008 else { return }
            appendPart(depth: (depth(a) + depth(b)) / 2, kind: .capsule(a: a, b: b, radius: radius, material: material))
        }

        func addSphere(_ center: V3, radius: Double, material: MaterialKind) {
            appendPart(depth: depth(center), kind: .sphere(center: center, radius: radius, material: material))
        }

        // 1. 骨盆 / 腰部（深色机械核心）
        addBox(center: V3(0, 0.018, 0), size: V3(0.172, 0.064, 0.098), material: .graphite)

        // 2. 胸甲：下窄上宽的梯形壳体 + 胸前装饰面板
        let torsoBottom = 0.050
        let torsoTop = 0.295
        let bottomHalfWidth = 0.082
        let bottomHalfDepth = 0.050
        let topHalfWidth = 0.132
        let topHalfDepth = 0.066
        func frontZ(_ y: Double) -> Double {
            let u = (y - torsoBottom) / (torsoTop - torsoBottom)
            return bottomHalfDepth + (topHalfDepth - bottomHalfDepth) * u
        }
        let panelBottomY = 0.118
        let panelTopY = 0.258
        let chestPanel = Decal(
            points: [
                V3(-0.062, panelBottomY, frontZ(panelBottomY) + 0.0018),
                V3(0.062, panelBottomY, frontZ(panelBottomY) + 0.0018),
                V3(0.086, panelTopY, frontZ(panelTopY) + 0.0018),
                V3(-0.086, panelTopY, frontZ(panelTopY) + 0.0018)
            ],
            fill: palette.accent.opacity(palette.isDark ? 0.20 : 0.24),
            stroke: ink.opacity(0.75),
            lineWidth: 0.8
        )
        let barBottomY = 0.212
        let barTopY = 0.226
        let chestBar = Decal(
            points: [
                V3(-0.046, barBottomY, frontZ(barBottomY) + 0.003),
                V3(0.046, barBottomY, frontZ(barBottomY) + 0.003),
                V3(0.046, barTopY, frontZ(barTopY) + 0.003),
                V3(-0.046, barTopY, frontZ(barTopY) + 0.003)
            ],
            fill: palette.accent,
            stroke: ink.opacity(0.55),
            lineWidth: 0.6
        )
        var torsoDecals: [Decal] = [chestPanel, chestBar]
        // 下胸三条散热格栅（细节纹理）。
        for index in 0..<3 {
            let y = 0.074 + Double(index) * 0.014
            let z = frontZ(y) + 0.0016
            torsoDecals.append(Decal(
                points: [
                    V3(-0.028, y, z),
                    V3(0.028, y, z),
                    V3(0.028, y + 0.006, z),
                    V3(-0.028, y + 0.006, z)
                ],
                fill: graphiteMaterial.base.opacity(0.85),
                stroke: nil,
                lineWidth: 0
            ))
        }
        let torsoSpec = TorsoSpec(
            bottom: V3(0, torsoBottom, 0),
            top: V3(0, torsoTop, 0),
            bottomHalfWidth: bottomHalfWidth,
            bottomHalfDepth: bottomHalfDepth,
            topHalfWidth: topHalfWidth,
            topHalfDepth: topHalfDepth,
            materialKind: .shell,
            decals: torsoDecals
        )
        appendPart(depth: depth(V3(0, (torsoBottom + torsoTop) / 2, 0)), kind: .torso(torsoSpec))

        // 3. 背包 / 电池仓
        let packBar = Decal(
            points: [
                V3(-0.030, -0.022, -0.0245),
                V3(0.030, -0.022, -0.0245),
                V3(0.030, -0.010, -0.0245),
                V3(-0.030, -0.010, -0.0245)
            ],
            fill: palette.accent.opacity(palette.isDark ? 0.9 : 0.85),
            stroke: nil,
            lineWidth: 0
        )
        addBox(center: V3(0, 0.178, -0.090), size: V3(0.148, 0.132, 0.046), material: .graphite, decals: [packBar])

        // 4. 颈座 + 颈部 + 头部（水平 J21 / 俯仰 J22）
        addBox(center: V3(0, 0.302, -0.002), size: V3(0.098, 0.022, 0.078), material: .graphite)
        addCapsule(V3(0, 0.288, 0), V3(0, 0.372, 0), radius: 0.021, material: .graphite)
        let headYaw = angleRadians(21)
        let headPitch = angleRadians(22)
        let headCenter = V3(0, 0.408, 0.004)
        let headSize = V3(0.112, 0.086, 0.104)
        let visorFill = palette.isDark ? Color(hex: 0x14180F) : Color(hex: 0x2B3023)
        let visor = Decal(
            points: [
                V3(-0.041, -0.011, 0.0536),
                V3(0.041, -0.011, 0.0536),
                V3(0.041, 0.023, 0.0536),
                V3(-0.041, 0.023, 0.0536)
            ],
            fill: visorFill,
            stroke: nil,
            lineWidth: 0
        )
        let eyeBar = Decal(
            points: [
                V3(-0.028, 0.002, 0.0552),
                V3(0.028, 0.002, 0.0552),
                V3(0.028, 0.010, 0.0552),
                V3(-0.028, 0.010, 0.0552)
            ],
            fill: palette.accent,
            stroke: nil,
            lineWidth: 0
        )
        addBox(center: headCenter, size: headSize, yaw: headYaw, pitch: headPitch, material: .shell, decals: [visor, eyeBar])
        for side in [-1.0, 1.0] {
            let local = V3(side * 0.058, -0.002, 0.0)
            let ear = headCenter + rotateVector(local, yaw: headYaw, pitch: headPitch)
            addSphere(ear, radius: 0.014, material: .graphite)
        }

        // 5. 手臂（肩球 → 上臂 → 肘 → 前臂 → 腕 → 手爪）
        func addArm(shoulder: Int, elbow: Int, wrist: Int, tipId: Int) {
            guard let pShoulder = joint(shoulder), let pElbow = joint(elbow), let pWrist = joint(wrist) else { return }
            addSphere(pShoulder, radius: 0.040, material: .shell)
            addCapsule(pShoulder, pElbow, radius: 0.025, material: .shell)
            addSphere(pElbow, radius: 0.027, material: .graphite)
            addCapsule(pElbow, pWrist, radius: 0.021, material: .shell)
            addSphere(pWrist, radius: 0.021, material: .graphite)
            let tip = endEffector(tipId) ?? (pWrist + V3(0, -0.03, 0))
            addCapsule(pWrist, tip, radius: 0.015, material: .shell)
            addSphere(tip, radius: 0.013, material: .graphite)

            var dir = tip - pWrist
            if MotionSchematicMath.length(dir) < 1e-6 {
                dir = V3(0, -1, 0)
            } else {
                dir = MotionSchematicMath.normalized(dir)
            }
            var lateral = MotionSchematicMath.cross(dir, V3(0, 0, 1))
            if MotionSchematicMath.length(lateral) < 0.25 {
                lateral = MotionSchematicMath.cross(dir, V3(1, 0, 0))
            }
            lateral = MotionSchematicMath.normalized(lateral)
            for side in [-1.0, 1.0] {
                let knuckle = tip + dir * 0.020 + lateral * (side * 0.014)
                let fingerTip = knuckle + dir * 0.021 - lateral * (side * 0.005)
                addCapsule(tip, knuckle, radius: 0.0065, material: .graphite)
                addCapsule(knuckle, fingerTip, radius: 0.0060, material: .graphite)
                addSphere(knuckle, radius: 0.0075, material: .graphite)
                addSphere(fingerTip, radius: 0.0060, material: .graphite)
            }
        }
        addArm(shoulder: 13, elbow: 15, wrist: 19, tipId: 19)
        addArm(shoulder: 16, elbow: 18, wrist: 20, tipId: 20)

        // 6. 腿（髋球 → 大腿 → 膝 → 小腿 → 踝 → 足板）
        func addLeg(hip: Int, knee: Int, ankle: Int, footRoot: Int, rootAngleJoint: Int) {
            guard let pHip = joint(hip), let pKnee = joint(knee), let pAnkle = joint(ankle), let pFootRoot = joint(footRoot) else { return }
            addSphere(pHip, radius: 0.036, material: .shell)
            addCapsule(pHip, pKnee, radius: 0.035, material: .shell)
            addSphere(pKnee, radius: 0.031, material: .graphite)
            addCapsule(pKnee, pAnkle, radius: 0.026, material: .shell)
            addSphere(pAnkle, radius: 0.024, material: .graphite)
            addCapsule(pAnkle, pFootRoot, radius: 0.020, material: .shell)
            addSphere(pFootRoot, radius: 0.018, material: .graphite)
            let tip = endEffector(footRoot) ?? (pFootRoot + V3(0, -0.027, 0))
            let footYaw = angleRadians(rootAngleJoint)
            let footCenter = V3(tip.x, tip.y + 0.010, tip.z + 0.020)
            let footSize = V3(0.078, 0.044, 0.132)
            let toeCap = Decal(
                points: [
                    V3(-0.030, -0.021, 0.0672),
                    V3(0.030, -0.021, 0.0672),
                    V3(0.030, -0.004, 0.0672),
                    V3(-0.030, -0.004, 0.0672)
                ],
                fill: graphiteMaterial.base,
                stroke: nil,
                lineWidth: 0
            )
            addBox(center: footCenter, size: footSize, yaw: footYaw, material: .shell, decals: [toeCap])
            addBox(
                center: V3(tip.x, tip.y - 0.0065, tip.z + 0.020),
                size: V3(0.082, 0.011, 0.138),
                yaw: footYaw,
                material: .graphite
            )
        }
        addLeg(hip: 1, knee: 4, ankle: 5, footRoot: 6, rootAngleJoint: 1)
        addLeg(hip: 7, knee: 10, ankle: 11, footRoot: 12, rootAngleJoint: 7)

        return parts
    }

    // MARK: - 部件绘制

    private var lightDirection: V3 {
        MotionSchematicMath.normalized(V3(-0.40, 0.82, 0.55))
    }

    private func faceColor(normal: V3, ramp: [Color]) -> Color {
        let t = MotionSchematicMath.dot(MotionSchematicMath.normalized(normal), lightDirection)
        let u = min(1, max(0, (t + 1) / 2))
        let index = min(ramp.count - 1, max(0, Int((u * Double(ramp.count - 1)).rounded())))
        return ramp[index]
    }

    private func outwardNormal(_ points: [V3], center: V3) -> V3 {
        guard points.count >= 3 else { return V3(0, 1, 0) }
        var n = MotionSchematicMath.cross(points[1] - points[0], points[2] - points[0])
        let average = points.reduce(V3(0, 0, 0), +) / Double(points.count)
        if MotionSchematicMath.dot(n, average - center) < 0 {
            n = -n
        }
        return MotionSchematicMath.normalized(n)
    }

    private func draw(part: Part, context: inout GraphicsContext, size: CGSize) {
        switch part.kind {
        case .capsule(let a, let b, let radius, let kind):
            drawCapsule(a: a, b: b, radius: radius, material: material(kind), context: &context, size: size)
        case .sphere(let center, let radius, let kind):
            drawSphere(center: center, radius: radius, material: material(kind), context: &context, size: size)
        case .box(let spec):
            drawBox(spec, context: &context, size: size)
        case .torso(let spec):
            drawTorso(spec, context: &context, size: size)
        }
    }

    private func drawCapsule(a: V3, b: V3, radius: Double, material: Material, context: inout GraphicsContext, size: CGSize) {
        let pa = project(a, size: size)
        let pb = project(b, size: size)
        let width = max(2.2, CGFloat(radius * 2 * (pa.scale + pb.scale) / 2))
        let dx = pb.x - pa.x
        let dy = pb.y - pa.y
        let length = (dx * dx + dy * dy).squareRoot()
        var path = Path()
        path.move(to: pa.point)
        path.addLine(to: pb.point)
        // 描边 → 让壳体和深色关节边界清晰，像技术插画。
        context.stroke(path, with: .color(material.outline), style: StrokeStyle(lineWidth: width + 1.6, lineCap: .round))

        var nx: CGFloat = 0
        var ny: CGFloat = 0
        if length > 0.001 {
            nx = -dy / length
            ny = dx / length
        } else {
            nx = 0
            ny = -1
        }
        // 亮面朝左上（屏幕坐标 y 向下，所以取 ny < 0 的一侧）。
        if ny > 0 || (abs(ny) < 0.001 && nx > 0) {
            nx = -nx
            ny = -ny
        }
        let mid = CGPoint(x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2)
        let half = width / 2
        let start = CGPoint(x: mid.x + nx * half, y: mid.y + ny * half)
        let end = CGPoint(x: mid.x - nx * half, y: mid.y - ny * half)
        let gradient = Gradient(stops: [
            .init(color: material.light, location: 0),
            .init(color: material.base, location: 0.46),
            .init(color: material.shade, location: 1)
        ])
        context.stroke(
            path,
            with: .linearGradient(gradient, startPoint: start, endPoint: end),
            style: StrokeStyle(lineWidth: width, lineCap: .round)
        )
    }

    private func drawSphere(center: V3, radius: Double, material: Material, context: inout GraphicsContext, size: CGSize) {
        let projected = project(center, size: size)
        let r = max(2.0, CGFloat(radius * projected.scale))
        let rect = CGRect(x: projected.x - r, y: projected.y - r, width: r * 2, height: r * 2)
        let circle = Path(ellipseIn: rect)
        let highlight = CGPoint(x: projected.x - r * 0.34, y: projected.y - r * 0.36)
        let gradient = Gradient(stops: [
            .init(color: material.light, location: 0),
            .init(color: material.base, location: 0.50),
            .init(color: material.shade, location: 1)
        ])
        context.fill(
            circle,
            with: .radialGradient(gradient, center: highlight, startRadius: 0, endRadius: r * 1.55)
        )
        context.stroke(circle, with: .color(material.outline), style: StrokeStyle(lineWidth: 0.9))
    }

    private func boxTransform(_ local: V3, spec: BoxSpec) -> V3 {
        spec.center + rotateVector(local, yaw: spec.yaw, pitch: spec.pitch)
    }

    private func drawBox(_ spec: BoxSpec, context: inout GraphicsContext, size: CGSize) {
        let material = material(spec.materialKind)
        let hx = spec.size.x / 2
        let hy = spec.size.y / 2
        let hz = spec.size.z / 2
        let localFaces: [[V3]] = [
            [V3(-hx, -hy, hz), V3(hx, -hy, hz), V3(hx, hy, hz), V3(-hx, hy, hz)],
            [V3(hx, -hy, -hz), V3(-hx, -hy, -hz), V3(-hx, hy, -hz), V3(hx, hy, -hz)],
            [V3(hx, -hy, hz), V3(hx, -hy, -hz), V3(hx, hy, -hz), V3(hx, hy, hz)],
            [V3(-hx, -hy, -hz), V3(-hx, -hy, hz), V3(-hx, hy, hz), V3(-hx, hy, -hz)],
            [V3(-hx, hy, hz), V3(hx, hy, hz), V3(hx, hy, -hz), V3(-hx, hy, -hz)],
            [V3(-hx, -hy, -hz), V3(hx, -hy, -hz), V3(hx, -hy, hz), V3(-hx, -hy, hz)]
        ]
        var faces: [FaceDraw] = []
        for local in localFaces {
            let world = local.map { boxTransform($0, spec: spec) }
            let normal = outwardNormal(world, center: spec.center)
            faces.append(FaceDraw(
                points: world,
                fill: faceColor(normal: normal, ramp: material.ramp),
                stroke: material.outline,
                lineWidth: 0.75,
                depth: depth(of: world, size: size)
            ))
        }
        for decal in spec.decals {
            let world = decal.points.map { boxTransform($0, spec: spec) }
            faces.append(FaceDraw(
                points: world,
                fill: decal.fill,
                stroke: decal.stroke,
                lineWidth: decal.lineWidth,
                depth: depth(of: world, size: size)
            ))
        }
        faces.sort { $0.depth < $1.depth }
        for face in faces {
            drawPolygon(face.points, fill: face.fill, stroke: face.stroke, lineWidth: face.lineWidth, context: &context, size: size)
        }
    }

    private func drawTorso(_ spec: TorsoSpec, context: inout GraphicsContext, size: CGSize) {
        let material = material(spec.materialKind)
        let b = spec.bottom
        let t = spec.top
        let bw = spec.bottomHalfWidth
        let bd = spec.bottomHalfDepth
        let tw = spec.topHalfWidth
        let td = spec.topHalfDepth
        let bottom: [V3] = [
            V3(b.x - bw, b.y, b.z - bd),
            V3(b.x + bw, b.y, b.z - bd),
            V3(b.x + bw, b.y, b.z + bd),
            V3(b.x - bw, b.y, b.z + bd)
        ]
        let top: [V3] = [
            V3(t.x - tw, t.y, t.z - td),
            V3(t.x + tw, t.y, t.z - td),
            V3(t.x + tw, t.y, t.z + td),
            V3(t.x - tw, t.y, t.z + td)
        ]
        let facesLocal: [[V3]] = [
            [bottom[3], bottom[2], top[2], top[3]], // front +z
            [bottom[1], bottom[0], top[0], top[1]], // back -z
            [bottom[2], bottom[1], top[1], top[2]], // right +x
            [bottom[0], bottom[3], top[3], top[0]], // left -x
            [top[3], top[2], top[1], top[0]],       // top +y
            [bottom[0], bottom[1], bottom[2], bottom[3]] // bottom -y
        ]
        let center = V3(0, (b.y + t.y) / 2, 0)
        var faces: [FaceDraw] = []
        for local in facesLocal {
            let normal = outwardNormal(local, center: center)
            faces.append(FaceDraw(
                points: local,
                fill: faceColor(normal: normal, ramp: material.ramp),
                stroke: material.outline,
                lineWidth: 0.8,
                depth: depth(of: local, size: size)
            ))
        }
        for decal in spec.decals {
            faces.append(FaceDraw(
                points: decal.points,
                fill: decal.fill,
                stroke: decal.stroke,
                lineWidth: decal.lineWidth,
                depth: depth(of: decal.points, size: size)
            ))
        }
        faces.sort { $0.depth < $1.depth }
        for face in faces {
            drawPolygon(face.points, fill: face.fill, stroke: face.stroke, lineWidth: face.lineWidth, context: &context, size: size)
        }
    }

    // MARK: - 关节定位环与标签

    private func roleColor(_ id: Int) -> Color? {
        if isolatedJointIds.contains(id) { return palette.red }
        if testedJointIds.contains(id) { return palette.accentFg }
        if clearanceJointIds.contains(id) { return palette.blue }
        return nil
    }

    /// 关节旋转轴（与 motion/joint-map.json 的 axis 一致；仅用于高亮关节的轴销示意）。
    private func jointAxis(_ id: Int) -> V3 {
        switch id {
        case 1, 7, 21: return V3(0, 1, 0)
        case 2, 6, 8, 12, 14, 17: return V3(0, 0, 1)
        default: return V3(1, 0, 0)
        }
    }

    private func drawJointMarkers(context: inout GraphicsContext, size: CGSize) {
        for id in 1...MotionSkeletonTopology.jointCount {
            guard let color = roleColor(id), let p = pose.point(forJointId: id) else { continue }
            let projected = project(V3(p.x, p.y, p.z), size: size)
            let center = projected.point

            // 旋转轴销：穿过关节的短轴，帮助理解该轴绕哪个方向运动。
            let axis = jointAxis(id)
            let p0 = V3(p.x, p.y, p.z) - axis * 0.045
            let p1 = V3(p.x, p.y, p.z) + axis * 0.045
            strokeLine(p0, p1, color: color.opacity(0.9), width: 1.8, context: &context, size: size)
            for endPoint in [p0, p1] {
                drawMarkerCircle(
                    center: project(endPoint, size: size).point,
                    radius: 1.9,
                    fill: palette.panel,
                    stroke: color,
                    lineWidth: 1.0,
                    context: &context
                )
            }

            let halo = CGRect(x: center.x - 8.5, y: center.y - 8.5, width: 17, height: 17)
            context.fill(Path(ellipseIn: halo), with: .color(color.opacity(0.16)))
            let ring = CGRect(x: center.x - 5.6, y: center.y - 5.6, width: 11.2, height: 11.2)
            context.fill(Path(ellipseIn: ring), with: .color(palette.panel.opacity(0.9)))
            context.stroke(Path(ellipseIn: ring), with: .color(color), style: StrokeStyle(lineWidth: 2.0))
            let dot = CGRect(x: center.x - 2.1, y: center.y - 2.1, width: 4.2, height: 4.2)
            context.fill(Path(ellipseIn: dot), with: .color(color))

            // 标签胶囊：避开右侧边缘时翻到左侧。
            let label = "J\(id)"
            let chipHeight: CGFloat = 14
            let chipWidth = CGFloat(label.count) * 5.8 + 9
            let dy: Double = (id == 14 || id == 17) ? -12 : ((id == 13 || id == 16) ? 12 : 2)
            var x = center.x + 9
            if x + chipWidth > size.width - 4 {
                x = center.x - 9 - chipWidth
            }
            x = min(max(x, 4), max(4, size.width - chipWidth - 4))
            let y = min(max(center.y + dy - chipHeight / 2, 4), max(4, size.height - chipHeight - 4))
            let rect = CGRect(x: x, y: y, width: chipWidth, height: chipHeight)
            let chip = RoundedRectangle(cornerRadius: 3.5, style: .continuous).path(in: rect)
            context.fill(chip, with: .color(palette.panel.opacity(0.94)))
            context.stroke(chip, with: .color(color.opacity(0.7)), style: StrokeStyle(lineWidth: 0.8))
            drawText(label, in: &context, at: CGPoint(x: rect.minX + 4.5, y: rect.minY + 1.8), size: 9.5, weight: .bold, color: palette.text)
        }
    }

    // MARK: - 基础绘制

    private func drawMarkerCircle(center: CGPoint, radius: CGFloat, fill: Color, stroke: Color, lineWidth: CGFloat, context: inout GraphicsContext) {
        let rect = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        let path = Path(ellipseIn: rect)
        context.fill(path, with: .color(fill))
        context.stroke(path, with: .color(stroke), style: StrokeStyle(lineWidth: lineWidth))
    }

    private func strokeLine(
        _ a: V3,
        _ b: V3,
        color: Color,
        width: CGFloat,
        dash: [CGFloat] = [],
        context: inout GraphicsContext,
        size: CGSize
    ) {
        let pa = project(a, size: size)
        let pb = project(b, size: size)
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
        _ points: [V3],
        fill: Color?,
        stroke: Color?,
        lineWidth: CGFloat,
        context: inout GraphicsContext,
        size: CGSize
    ) {
        guard let first = points.first else { return }
        var path = Path()
        path.move(to: project(first, size: size).point)
        for p in points.dropFirst() {
            path.addLine(to: project(p, size: size).point)
        }
        path.closeSubpath()
        if let fill {
            context.fill(path, with: .color(fill))
        }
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
}
