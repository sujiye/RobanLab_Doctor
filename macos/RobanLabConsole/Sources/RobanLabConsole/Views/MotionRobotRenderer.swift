import SwiftUI

/// 运动预演的实体机器人 3D 场景渲染器（纯 SwiftUI Canvas 软渲染）。
///
/// 与 Windows 版 `MotionPreview.qml` 使用同一套透视相机与关节坐标，全部机器人部件都是真实的
/// 三维多边形网格（而不是贴图式渐变线条）：
/// - 壳体：倒角圆角长方体（头、足板、鞋底、骨盆、背包、颈座）、倒角梯形胸甲；
/// - 四肢：多边锥形圆柱壳体（上臂/前臂/大腿/小腿/掌部/手指），带袖环；
/// - 关节：UV 球（肩、髋、腕、踝、指尖）与沿关节轴放置的铰链圆盘（肘、膝、肩部驱动盖）；
/// - 每个部件都是凸体：按相机方向做背面剔除，再按相机相对主光做色阶着色并合并 Path 批量填充；
///   部件之间按相机深度从远到近排序（画家算法）；
/// - 语义叠加：受测 / 避碰 / 隔离关节的定位环、旋转轴销与 `J#` 标签；橙色末端轨迹区分已走/未来；
///   地面转台、软阴影、前方 +Z 指示、悬空吊挂；头部水平/俯仰与足部朝向由 `previewFrames.anglesDeg` 驱动。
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
        /// 由暗到亮的色阶（面片按法线与主光夹角取色）。
        let ramp: [Color]
        let base: Color
        let outline: Color
    }

    private var ink: Color {
        palette.isDark ? Color(hex: 0x0A0C08) : Color(hex: 0x4C5241)
    }

    private var shellMaterial: Material {
        if palette.isDark {
            return Material(
                ramp: [
                    Color(hex: 0x868D7A), Color(hex: 0x9CA38F), Color(hex: 0xB5BBA6),
                    Color(hex: 0xCCD1BE), Color(hex: 0xE2E5D5), Color(hex: 0xF6F7EC)
                ],
                base: Color(hex: 0xCDD2C0),
                outline: ink
            )
        }
        return Material(
            ramp: [
                Color(hex: 0xBDBFAE), Color(hex: 0xCFD0C1), Color(hex: 0xDEDFD0),
                Color(hex: 0xEBECE0), Color(hex: 0xF6F6EE), Color(hex: 0xFFFFFF)
            ],
            base: Color(hex: 0xE9EADC),
            outline: ink
        )
    }

    private var graphiteMaterial: Material {
        if palette.isDark {
            return Material(
                ramp: [
                    Color(hex: 0x1F251B), Color(hex: 0x2D3426), Color(hex: 0x3D4534),
                    Color(hex: 0x4E5741), Color(hex: 0x616A54), Color(hex: 0x788267)
                ],
                base: Color(hex: 0x5A634E),
                outline: Color(hex: 0x0A0C08)
            )
        }
        return Material(
            ramp: [
                Color(hex: 0x282D22), Color(hex: 0x373D2F), Color(hex: 0x474E3D),
                Color(hex: 0x59614E), Color(hex: 0x6C7460), Color(hex: 0x838B76)
            ],
            base: Color(hex: 0x565D4C),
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
        let bevel: Double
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
        /// 水平截面四角的倒角（俯视圆角）。
        let cornerChamfer: Double
        /// 顶/底边缘的竖向倒角。
        let verticalBevel: Double
        let materialKind: MaterialKind
        let decals: [Decal]
    }

    private enum PartKind {
        case limb(a: V3, b: V3, ra: Double, rb: Double, sides: Int, bulge: Double, material: MaterialKind, outlineWidth: CGFloat)
        case sphere(center: V3, radius: Double, lon: Int, lat: Int, material: MaterialKind, outlineWidth: CGFloat)
        case disc(center: V3, axis: V3, radius: Double, halfLength: Double, sides: Int, material: MaterialKind, outlineWidth: CGFloat)
        case box(BoxSpec)
        case torso(TorsoSpec)
    }

    private struct Part {
        let depth: Double
        let order: Int
        let kind: PartKind
    }

    // MARK: - 相机基向量与光照

    private var cameraBasis: (right: V3, up: V3, viewer: V3) {
        let cy = cos(camera.yaw), sy = sin(camera.yaw)
        let cp = cos(camera.pitch), sp = sin(camera.pitch)
        return (
            right: V3(cy, 0, -sy),
            up: V3(-sp * sy, cp, -sp * cy),
            viewer: V3(cp * sy, sp, cp * cy)
        )
    }

    /// 相机世界位置（用于背面剔除）。相机绕机构中心以 `camera.distance` 为半径观察。
    private var viewerPosition: V3 {
        cameraBasis.viewer * camera.distance
    }

    /// 相机相对主光：无论旋转到哪个角度，模型都从左上偏前被照亮。
    private var lightDirection: V3 {
        let basis = cameraBasis
        return MotionSchematicMath.normalized(basis.right * -0.42 + basis.up * 0.60 + basis.viewer * 0.68)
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

    // MARK: - 几何辅助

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

    private func outwardNormal(_ points: [V3], center: V3) -> V3 {
        guard points.count >= 3 else { return V3(0, 1, 0) }
        var normal = MotionSchematicMath.cross(points[1] - points[0], points[2] - points[0])
        let average = points.reduce(V3(0, 0, 0), +) / Double(points.count)
        if MotionSchematicMath.dot(normal, average - center) < 0 {
            normal = -normal
        }
        return MotionSchematicMath.normalized(normal)
    }

    private func rampIndex(normal: V3, ramp: [Color]) -> Int {
        let t = MotionSchematicMath.dot(MotionSchematicMath.normalized(normal), lightDirection)
        let u = min(1, max(0, (t + 1) / 2))
        let index = Int((u * Double(ramp.count - 1)).rounded())
        return min(ramp.count - 1, max(0, index))
    }

    private func isFacingViewer(_ normal: V3, at center: V3) -> Bool {
        MotionSchematicMath.dot(normal, viewerPosition - center) > 0
    }

    // MARK: - 地面 / 方向 / 悬吊 / 轨迹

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
                let projected = project(pt(center.x + cos(a) * layer.rx, floorY + 0.0008, center.z + sin(a) * layer.rz), size: size).point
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
        // 安全吊带从头顶吊梁垂到背包顶部吊点（下端被躯干/背包自然遮挡）。
        for x in [-0.08, 0.08] {
            strokeLine(pt(x, 0.50, barZ), pt(x, 0.265, -0.06), color: hoist.opacity(0.85), width: 1.6, dash: [4, 3], context: &context, size: size)
        }
        strokeLine(pt(-0.135, 0.50, barZ), pt(0.135, 0.50, barZ), color: hoist, width: 2.6, context: &context, size: size)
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
              let sampled = MotionSchematicSampler.pose(frames: frames, at: simTime) else { return }
        for endId in activeEnds.sorted() {
            guard let raw = sampled.endEffectors[endId] else { continue }
            let center = project(V3(raw.x, raw.y, raw.z), size: size).point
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

        func addBox(
            center: V3,
            size: V3,
            yaw: Double = 0,
            pitch: Double = 0,
            bevel: Double,
            material: MaterialKind,
            decals: [Decal] = []
        ) {
            let spec = BoxSpec(
                center: center,
                size: size,
                yaw: yaw,
                pitch: pitch,
                bevel: bevel,
                materialKind: material,
                decals: decals
            )
            appendPart(depth: depth(center), kind: .box(spec))
        }

        func addLimb(
            _ a: V3,
            _ b: V3,
            ra: Double,
            rb: Double,
            sides: Int,
            bulge: Double = 0.035,
            material: MaterialKind,
            outlineWidth: CGFloat = 0
        ) {
            guard MotionSchematicMath.length(b - a) > 0.0008 else { return }
            appendPart(
                depth: (depth(a) + depth(b)) / 2,
                kind: .limb(a: a, b: b, ra: ra, rb: rb, sides: sides, bulge: bulge, material: material, outlineWidth: outlineWidth)
            )
        }

        func addSphere(_ center: V3, radius: Double, material: MaterialKind, outlineWidth: CGFloat = 0) {
            let lon: Int
            let lat: Int
            if radius >= 0.030 {
                lon = 12; lat = 6
            } else if radius >= 0.018 {
                lon = 10; lat = 5
            } else if radius >= 0.010 {
                lon = 8; lat = 4
            } else {
                lon = 6; lat = 3
            }
            appendPart(
                depth: depth(center),
                kind: .sphere(center: center, radius: radius, lon: lon, lat: lat, material: material, outlineWidth: outlineWidth)
            )
        }

        func addDisc(
            center: V3,
            axis: V3,
            radius: Double,
            halfLength: Double,
            sides: Int = 16,
            material: MaterialKind,
            outlineWidth: CGFloat = 0.45
        ) {
            appendPart(
                depth: depth(center),
                kind: .disc(center: center, axis: axis, radius: radius, halfLength: halfLength, sides: sides, material: material, outlineWidth: outlineWidth)
            )
        }

        func addBand(_ a: V3, _ b: V3, t: Double, width: Double, radius: Double, material: MaterialKind) {
            let axis = b - a
            let length = MotionSchematicMath.length(axis)
            guard length > 1e-6 else { return }
            let dir = axis / length
            let center = a + axis * t
            addLimb(center - dir * (width / 2), center + dir * (width / 2), ra: radius, rb: radius, sides: 12, bulge: 0, material: material)
        }

        // 1. 骨盆（倒角圆角机械核心）
        addBox(center: V3(0, 0.018, 0), size: V3(0.172, 0.064, 0.098), bevel: 0.012, material: .graphite)

        // 2. 胸甲：带圆角与上下倒边的梯形壳体 + 胸前装饰面板 / 散热格栅
        let torsoBottom = 0.050
        let torsoTop = 0.295
        let bottomHalfWidth = 0.082
        let bottomHalfDepth = 0.050
        let topHalfWidth = 0.132
        let topHalfDepth = 0.066
        let torsoCornerChamfer = 0.013
        let torsoVerticalBevel = 0.010
        let bodyStartY = torsoBottom + torsoVerticalBevel
        let bodyEndY = torsoTop - torsoVerticalBevel
        func frontZ(_ y: Double) -> Double {
            let u = (y - bodyStartY) / (bodyEndY - bodyStartY)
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
            cornerChamfer: torsoCornerChamfer,
            verticalBevel: torsoVerticalBevel,
            materialKind: .shell,
            decals: torsoDecals
        )
        appendPart(depth: depth(V3(0, (torsoBottom + torsoTop) / 2, 0)), kind: .torso(torsoSpec))

        // 3. 背包 / 电池仓（圆角）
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
        addBox(center: V3(0, 0.178, -0.090), size: V3(0.148, 0.132, 0.046), bevel: 0.010, material: .graphite, decals: [packBar])

        // 4. 颈座 + 颈部 + 头部（水平 J21 / 俯仰 J22）
        addBox(center: V3(0, 0.302, -0.002), size: V3(0.098, 0.022, 0.078), bevel: 0.004, material: .graphite)
        addLimb(V3(0, 0.288, 0), V3(0, 0.372, 0), ra: 0.021, rb: 0.020, sides: 12, bulge: 0, material: .graphite)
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
        addBox(
            center: headCenter,
            size: headSize,
            yaw: headYaw,
            pitch: headPitch,
            bevel: 0.011,
            material: .shell,
            decals: [visor, eyeBar]
        )
        for side in [-1.0, 1.0] {
            let local = V3(side * 0.057, -0.002, 0.0)
            let ear = headCenter + rotateVector(local, yaw: headYaw, pitch: headPitch)
            addSphere(ear, radius: 0.014, material: .graphite)
        }

        // 5. 手臂（肩球 + 驱动盖 → 上臂锥筒 → 肘铰链圆盘 → 前臂锥筒 + 袖环 → 腕球 → 掌部 + 双指手爪）
        func addArm(shoulder: Int, elbow: Int, wrist: Int, tipId: Int, side: Double) {
            guard let pShoulder = joint(shoulder), let pElbow = joint(elbow), let pWrist = joint(wrist) else { return }
            addSphere(pShoulder, radius: 0.040, material: .shell)
            addDisc(
                center: pShoulder + V3(side * 0.038, 0, 0),
                axis: V3(1, 0, 0),
                radius: 0.022,
                halfLength: 0.008,
                sides: 16,
                material: .graphite
            )
            addLimb(pShoulder, pElbow, ra: 0.025, rb: 0.021, sides: 12, material: .shell)
            addDisc(center: pElbow, axis: V3(1, 0, 0), radius: 0.027, halfLength: 0.026, sides: 16, material: .graphite)
            addLimb(pElbow, pWrist, ra: 0.023, rb: 0.018, sides: 12, material: .shell)
            addBand(pElbow, pWrist, t: 0.82, width: 0.022, radius: 0.0205, material: .graphite)
            addSphere(pWrist, radius: 0.021, material: .graphite)
            let tip = endEffector(tipId) ?? (pWrist + V3(0, -0.03, 0))
            addLimb(pWrist, tip, ra: 0.015, rb: 0.013, sides: 10, bulge: 0, material: .shell)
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
            for fingerSide in [-1.0, 1.0] {
                let knuckle = tip + dir * 0.020 + lateral * (fingerSide * 0.014)
                let fingerTip = knuckle + dir * 0.021 - lateral * (fingerSide * 0.005)
                addLimb(tip, knuckle, ra: 0.0065, rb: 0.0060, sides: 6, bulge: 0, material: .graphite, outlineWidth: 0.35)
                addLimb(knuckle, fingerTip, ra: 0.0060, rb: 0.0055, sides: 6, bulge: 0, material: .graphite, outlineWidth: 0.35)
                addSphere(knuckle, radius: 0.0075, material: .graphite)
                addSphere(fingerTip, radius: 0.0060, material: .graphite)
            }
        }
        addArm(shoulder: 13, elbow: 15, wrist: 19, tipId: 19, side: 1)
        addArm(shoulder: 16, elbow: 18, wrist: 20, tipId: 20, side: -1)

        // 6. 腿（髋球 → 大腿锥筒 → 膝铰链圆盘 → 小腿锥筒 + 袖环 → 踝球 → 踝连杆 → 圆角足板 + 鞋底）
        func addLeg(hip: Int, knee: Int, ankle: Int, footRoot: Int, rootAngleJoint: Int) {
            guard let pHip = joint(hip), let pKnee = joint(knee), let pAnkle = joint(ankle), let pFootRoot = joint(footRoot) else { return }
            addSphere(pHip, radius: 0.036, material: .shell)
            addLimb(pHip, pKnee, ra: 0.036, rb: 0.031, sides: 14, material: .shell)
            addDisc(center: pKnee, axis: V3(1, 0, 0), radius: 0.031, halfLength: 0.032, sides: 18, material: .graphite)
            addLimb(pKnee, pAnkle, ra: 0.027, rb: 0.023, sides: 12, material: .shell)
            addBand(pKnee, pAnkle, t: 0.80, width: 0.026, radius: 0.025, material: .graphite)
            addSphere(pAnkle, radius: 0.024, material: .graphite)
            addLimb(pAnkle, pFootRoot, ra: 0.021, rb: 0.019, sides: 10, bulge: 0, material: .shell)
            addSphere(pFootRoot, radius: 0.018, material: .graphite)
            let tip = endEffector(footRoot) ?? (pFootRoot + V3(0, -0.027, 0))
            let footYaw = angleRadians(rootAngleJoint)
            let footCenter = V3(tip.x, tip.y + 0.010, tip.z + 0.020)
            let footSize = V3(0.078, 0.044, 0.132)
            let toeCap = Decal(
                points: [
                    V3(-0.027, -0.011, 0.0668),
                    V3(0.027, -0.011, 0.0668),
                    V3(0.027, -0.001, 0.0668),
                    V3(-0.027, -0.001, 0.0668)
                ],
                fill: graphiteMaterial.base,
                stroke: nil,
                lineWidth: 0
            )
            addBox(center: footCenter, size: footSize, yaw: footYaw, bevel: 0.010, material: .shell, decals: [toeCap])
            addBox(
                center: V3(tip.x, tip.y - 0.0065, tip.z + 0.020),
                size: V3(0.082, 0.011, 0.138),
                yaw: footYaw,
                bevel: 0.003,
                material: .graphite
            )
        }
        addLeg(hip: 1, knee: 4, ankle: 5, footRoot: 6, rootAngleJoint: 1)
        addLeg(hip: 7, knee: 10, ankle: 11, footRoot: 12, rootAngleJoint: 7)

        return parts
    }

    // MARK: - 部件绘制

    private func draw(part: Part, context: inout GraphicsContext, size: CGSize) {
        switch part.kind {
        case .limb(let a, let b, let ra, let rb, let sides, let bulge, let kind, let outlineWidth):
            let faces = limbFaces(a: a, b: b, ra: ra, rb: rb, sides: sides, bulge: bulge)
            drawConvexFaces(
                faces,
                center: (a + b) / 2,
                material: material(kind),
                outlineWidth: outlineWidth,
                context: &context,
                size: size
            )
        case .sphere(let center, let radius, let lon, let lat, let kind, let outlineWidth):
            let faces = sphereFaces(center: center, radius: radius, lon: lon, lat: lat)
            drawConvexFaces(
                faces,
                center: center,
                material: material(kind),
                outlineWidth: outlineWidth,
                context: &context,
                size: size
            )
        case .disc(let center, let axis, let radius, let halfLength, let sides, let kind, let outlineWidth):
            let faces = discFaces(center: center, axis: axis, radius: radius, halfLength: halfLength, sides: sides)
            drawConvexFaces(
                faces,
                center: center,
                material: material(kind),
                outlineWidth: outlineWidth,
                context: &context,
                size: size
            )
        case .box(let spec):
            drawBox(spec, context: &context, size: size)
        case .torso(let spec):
            drawTorso(spec, context: &context, size: size)
        }
    }

    /// 凸体网格通用绘制：背面剔除 + 相机相对主光色阶着色 + 按色阶合并 Path 批量填充。
    private func drawConvexFaces(
        _ worldFaces: [[V3]],
        center: V3,
        material: Material,
        outlineWidth: CGFloat,
        context: inout GraphicsContext,
        size: CGSize
    ) {
        guard !worldFaces.isEmpty else { return }
        var paths = [Path](repeating: Path(), count: material.ramp.count)
        var used = [Bool](repeating: false, count: material.ramp.count)
        var visibleCount = 0
        let viewer = viewerPosition
        for face in worldFaces where face.count >= 3 {
            let normal = outwardNormal(face, center: center)
            let average = face.reduce(V3(0, 0, 0), +) / Double(face.count)
            guard MotionSchematicMath.dot(normal, viewer - average) > 0 else { continue }
            let bucket = rampIndex(normal: normal, ramp: material.ramp)
            let first = project(face[0], size: size).point
            paths[bucket].move(to: first)
            for p in face.dropFirst() {
                paths[bucket].addLine(to: project(p, size: size).point)
            }
            paths[bucket].closeSubpath()
            used[bucket] = true
            visibleCount += 1
        }
        guard visibleCount > 0 else { return }
        for index in material.ramp.indices where used[index] {
            context.fill(paths[index], with: .color(material.ramp[index]))
            if outlineWidth > 0 {
                context.stroke(
                    paths[index],
                    with: .color(material.outline),
                    style: StrokeStyle(lineWidth: outlineWidth, lineJoin: .round)
                )
            }
        }
    }

    // MARK: 网格生成

    /// 倒角长方体（26 面：6 个内缩主面 + 12 个棱倒角 + 8 个角三角面），局部坐标。
    private func chamferedBoxFaces(half: V3, bevel: Double) -> [[V3]] {
        let hx = abs(half.x), hy = abs(half.y), hz = abs(half.z)
        let c = min(max(bevel, 0), min(hx, min(hy, hz)) * 0.45)
        guard c > 1e-5 else {
            return [
                [V3(-hx, -hy, hz), V3(hx, -hy, hz), V3(hx, hy, hz), V3(-hx, hy, hz)],
                [V3(hx, -hy, -hz), V3(-hx, -hy, -hz), V3(-hx, hy, -hz), V3(hx, hy, -hz)],
                [V3(hx, -hy, hz), V3(hx, -hy, -hz), V3(hx, hy, -hz), V3(hx, hy, hz)],
                [V3(-hx, -hy, -hz), V3(-hx, -hy, hz), V3(-hx, hy, hz), V3(-hx, hy, -hz)],
                [V3(-hx, hy, hz), V3(hx, hy, hz), V3(hx, hy, -hz), V3(-hx, hy, -hz)],
                [V3(-hx, -hy, -hz), V3(hx, -hy, -hz), V3(hx, -hy, hz), V3(-hx, -hy, hz)]
            ]
        }
        let ax = hx - c
        let ay = hy - c
        let az = hz - c
        func vx(_ sx: Double, _ sy: Double, _ sz: Double) -> V3 { V3(sx * hx, sy * ay, sz * az) }
        func vy(_ sx: Double, _ sy: Double, _ sz: Double) -> V3 { V3(sx * ax, sy * hy, sz * az) }
        func vz(_ sx: Double, _ sy: Double, _ sz: Double) -> V3 { V3(sx * ax, sy * ay, sz * hz) }
        var faces: [[V3]] = []
        // 8 个角三角面
        for sx in [-1.0, 1.0] {
            for sy in [-1.0, 1.0] {
                for sz in [-1.0, 1.0] {
                    faces.append([vx(sx, sy, sz), vy(sx, sy, sz), vz(sx, sy, sz)])
                }
            }
        }
        // 6 个内缩主面
        for sx in [-1.0, 1.0] {
            faces.append([vx(sx, -1, -1), vx(sx, 1, -1), vx(sx, 1, 1), vx(sx, -1, 1)])
        }
        for sy in [-1.0, 1.0] {
            faces.append([vy(-1, sy, -1), vy(1, sy, -1), vy(1, sy, 1), vy(-1, sy, 1)])
        }
        for sz in [-1.0, 1.0] {
            faces.append([vz(-1, -1, sz), vz(1, -1, sz), vz(1, 1, sz), vz(-1, 1, sz)])
        }
        // 12 条棱倒角面
        for sy in [-1.0, 1.0] {
            for sz in [-1.0, 1.0] {
                faces.append([vy(-1, sy, sz), vy(1, sy, sz), vz(1, sy, sz), vz(-1, sy, sz)])
            }
        }
        for sx in [-1.0, 1.0] {
            for sz in [-1.0, 1.0] {
                faces.append([vx(sx, -1, sz), vx(sx, 1, sz), vz(sx, 1, sz), vz(sx, -1, sz)])
            }
        }
        for sx in [-1.0, 1.0] {
            for sy in [-1.0, 1.0] {
                faces.append([vx(sx, sy, -1), vx(sx, sy, 1), vy(sx, sy, 1), vy(sx, sy, -1)])
            }
        }
        return faces
    }

    /// 圆角梯形胸甲网格（8 边倒角截面 × 4 圈：底倒边 / 底 / 顶 / 顶倒边）。
    private func torsoFaces(_ spec: TorsoSpec) -> [[V3]] {
        let bottom = spec.bottom
        let top = spec.top
        let height = max(top.y - bottom.y, 1e-4)
        let vertical = min(spec.verticalBevel, height * 0.2)

        func ring(_ y: Double, _ width: Double, _ depth: Double) -> [V3] {
            let w = max(width, 1e-4)
            let d = max(depth, 1e-4)
            let c = min(spec.cornerChamfer, min(w, d) * 0.55)
            return [
                V3(w - c, y, d),
                V3(w, y, d - c),
                V3(w, y, -(d - c)),
                V3(w - c, y, -d),
                V3(-(w - c), y, -d),
                V3(-w, y, -(d - c)),
                V3(-w, y, d - c),
                V3(-(w - c), y, d)
            ]
        }

        let r0 = ring(bottom.y, spec.bottomHalfWidth - vertical, spec.bottomHalfDepth - vertical)
        let r1 = ring(bottom.y + vertical, spec.bottomHalfWidth, spec.bottomHalfDepth)
        let r2 = ring(top.y - vertical, spec.topHalfWidth, spec.topHalfDepth)
        let r3 = ring(top.y, spec.topHalfWidth - vertical, spec.topHalfDepth - vertical)
        let rings = [r0, r1, r2, r3]
        var faces: [[V3]] = []
        for k in 0..<(rings.count - 1) {
            for i in 0..<8 {
                let j = (i + 1) % 8
                faces.append([rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]])
            }
        }
        faces.append(r0)
        faces.append(r3)
        return faces
    }

    /// 锥形圆柱（多边）侧面网格：可选轻微鼓形，两端开口（由关节球/座遮挡）。
    private func limbFaces(a: V3, b: V3, ra: Double, rb: Double, sides: Int, bulge: Double) -> [[V3]] {
        let axis = b - a
        let length = MotionSchematicMath.length(axis)
        guard length > 1e-6, sides >= 3 else { return [] }
        let dir = axis / length
        let reference = abs(dir.y) > 0.9 ? V3(0, 0, 1) : V3(0, 1, 0)
        let u = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, reference))
        let v = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, u))
        let ringT: [Double] = [0.0, 0.5, 1.0]
        var rings: [[V3]] = []
        for t in ringT {
            let radius = (ra + (rb - ra) * t) * (1 + bulge * sin(Double.pi * t))
            let center = a + axis * t
            var ring: [V3] = []
            for s in 0..<sides {
                let theta = Double(s) / Double(sides) * 2 * Double.pi
                ring.append(center + (u * cos(theta) + v * sin(theta)) * radius)
            }
            rings.append(ring)
        }
        var faces: [[V3]] = []
        for k in 0..<(rings.count - 1) {
            for s in 0..<sides {
                let next = (s + 1) % sides
                faces.append([rings[k][s], rings[k][next], rings[k + 1][next], rings[k + 1][s]])
            }
        }
        return faces
    }

    /// UV 球网格（经纬细分）。
    private func sphereFaces(center: V3, radius: Double, lon: Int, lat: Int) -> [[V3]] {
        let lonCount = max(4, lon)
        let latCount = max(2, lat)
        func point(_ i: Int, _ j: Int) -> V3 {
            let theta = Double(i % lonCount) / Double(lonCount) * 2 * Double.pi
            let phi = -Double.pi / 2 + Double(j) / Double(latCount) * Double.pi
            let cp = cos(phi)
            return center + V3(cos(theta) * cp, sin(phi), sin(theta) * cp) * radius
        }
        var faces: [[V3]] = []
        for j in 0..<latCount {
            for i in 0..<lonCount {
                if j == 0 {
                    faces.append([point(i, 0), point(i + 1, 1), point(i, 1)])
                } else if j == latCount - 1 {
                    faces.append([point(i, j), point(i + 1, j), point(i + 1, latCount)])
                } else {
                    faces.append([point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)])
                }
            }
        }
        return faces
    }

    /// 铰链圆盘 / 短圆柱网格（沿轴两侧端面 + 侧面）。
    private func discFaces(center: V3, axis: V3, radius: Double, halfLength: Double, sides: Int) -> [[V3]] {
        let n = max(6, sides)
        let dir = MotionSchematicMath.normalized(axis)
        let reference = abs(dir.y) > 0.9 ? V3(0, 0, 1) : V3(0, 1, 0)
        let u = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, reference))
        let v = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, u))
        var front: [V3] = []
        var back: [V3] = []
        for s in 0..<n {
            let theta = Double(s) / Double(n) * 2 * Double.pi
            let radial = (u * cos(theta) + v * sin(theta)) * radius
            front.append(center + dir * halfLength + radial)
            back.append(center - dir * halfLength + radial)
        }
        var faces: [[V3]] = []
        for s in 0..<n {
            let next = (s + 1) % n
            faces.append([back[s], back[next], front[next], front[s]])
        }
        faces.append(front)
        faces.append(back)
        return faces
    }

    // MARK: 组合体绘制

    private func boxTransform(_ local: V3, spec: BoxSpec) -> V3 {
        spec.center + rotateVector(local, yaw: spec.yaw, pitch: spec.pitch)
    }

    private func drawBox(_ spec: BoxSpec, context: inout GraphicsContext, size: CGSize) {
        let material = material(spec.materialKind)
        let localFaces = chamferedBoxFaces(half: spec.size / 2, bevel: spec.bevel)
        let worldFaces = localFaces.map { face in face.map { boxTransform($0, spec: spec) } }
        drawConvexFaces(
            worldFaces,
            center: spec.center,
            material: material,
            outlineWidth: 0.55,
            context: &context,
            size: size
        )
        // 贴面细节：仅在朝向相机时绘制。
        for decal in spec.decals {
            let world = decal.points.map { boxTransform($0, spec: spec) }
            let average = world.reduce(V3(0, 0, 0), +) / Double(world.count)
            let normal = outwardNormal(world, center: spec.center)
            guard isFacingViewer(normal, at: average) else { continue }
            drawPolygon(world, fill: decal.fill, stroke: decal.stroke, lineWidth: decal.lineWidth, context: &context, size: size)
        }
    }

    private func drawTorso(_ spec: TorsoSpec, context: inout GraphicsContext, size: CGSize) {
        let material = material(spec.materialKind)
        let center = V3(0, (spec.bottom.y + spec.top.y) / 2, 0)
        let faces = torsoFaces(spec)
        drawConvexFaces(
            faces,
            center: center,
            material: material,
            outlineWidth: 0.55,
            context: &context,
            size: size
        )
        for decal in spec.decals {
            let average = decal.points.reduce(V3(0, 0, 0), +) / Double(decal.points.count)
            let normal = outwardNormal(decal.points, center: center)
            guard isFacingViewer(normal, at: average) else { continue }
            drawPolygon(decal.points, fill: decal.fill, stroke: decal.stroke, lineWidth: decal.lineWidth, context: &context, size: size)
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
