import SwiftUI

/// 运动预演的实体机器人 3D 场景渲染器（纯 SwiftUI Canvas + 软件 Z-Buffer 光栅器）。
///
/// 与 Windows 版 `MotionPreview.qml` 使用同一套透视相机与关节坐标，全部机器人部件都是真实的
/// 三维多边形网格：
/// - 壳体：倒角圆角长方体（头、足板、鞋底、骨盆、背包、颈座）、倒角梯形胸甲；
/// - 四肢：多边锥形圆柱壳体（上臂/前臂/大腿/小腿/掌部/手指），带袖环；
/// - 关节：UV 球（肩、髋、腕、踝、指尖）与沿关节轴放置的铰链圆盘（肘、膝、肩部驱动盖）。
///
/// 遮挡关系由逐像素 Z-Buffer 决定（`MotionRobotRaster`）：各部件可以随意穿插/干涉，
/// 不再依赖部件级排序，也没有任何轮廓描边或勾线；曲面顶点使用解析法线做连续漫反射着色，
/// 倒角与平面使用逐面色阶，边缘靠 2x 超采样得到平滑轮廓。
/// 地面转台、软阴影、前方 +Z 指示、悬空吊挂、末端轨迹与关节定位环/标签仍以 Canvas 矢量叠加。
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
        /// 由暗到亮的色阶（0xRRGGBB），按受光强度连续插值。
        let ramp: [UInt32]
        let base: UInt32
    }

    private var shellMaterial: Material {
        if palette.isDark {
            return Material(
                ramp: [0x868D7A, 0x9CA38F, 0xB5BBA6, 0xCCD1BE, 0xE2E5D5, 0xF6F7EC],
                base: 0xCDD2C0
            )
        }
        return Material(
            ramp: [0xBDBFAE, 0xCFD0C1, 0xDEDFD0, 0xEBECE0, 0xF6F6EE, 0xFFFFFF],
            base: 0xE9EADC
        )
    }

    private var graphiteMaterial: Material {
        if palette.isDark {
            return Material(
                ramp: [0x1F251B, 0x2D3426, 0x3D4534, 0x4E5741, 0x616A54, 0x788267],
                base: 0x5A634E
            )
        }
        return Material(
            ramp: [0x282D22, 0x373D2F, 0x474E3D, 0x59614E, 0x6C7460, 0x838B76],
            base: 0x565D4C
        )
    }

    private func material(_ kind: MaterialKind) -> Material {
        switch kind {
        case .shell: return shellMaterial
        case .graphite: return graphiteMaterial
        }
    }

    private static func rgb(_ hex: UInt32) -> (Float, Float, Float) {
        (
            Float((hex >> 16) & 0xFF) / 255,
            Float((hex >> 8) & 0xFF) / 255,
            Float(hex & 0xFF) / 255
        )
    }

    /// 漫反射强度 `t = dot(normal, light) ∈ [-1, 1]` 映射到色阶：背光面压到最暗一档，
    /// 只有正对主光的区域才接近高光，让白色壳体在旋转时保持清晰的体积感。
    private func shadedColor(_ material: Material, t: Double) -> (Float, Float, Float) {
        let clamped = min(1, max(0, t * 0.94 + 0.06))
        let scaled = clamped * Double(material.ramp.count - 1)
        let low = min(material.ramp.count - 2, Int(scaled))
        let fraction = Float(scaled - Double(low))
        let c0 = Self.rgb(material.ramp[low])
        let c1 = Self.rgb(material.ramp[low + 1])
        return (
            c0.0 + (c1.0 - c0.0) * fraction,
            c0.1 + (c1.1 - c0.1) * fraction,
            c0.2 + (c1.2 - c0.2) * fraction
        )
    }

    // MARK: - 图元规格

    private struct Decal {
        /// BoxSpec 中为盒子局部坐标；TorsoSpec 中为世界坐标。
        let points: [V3]
        /// 填充色（0xRRGGBB）。
        let fill: UInt32
        /// 0…1：在所属部件受光颜色的基础上叠加填充色。
        let alpha: Double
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

    /// 相机相对主光：无论旋转到哪个角度，模型都从左上偏前被照亮（侧向分量确保圆柱四肢有明暗过渡）。
    private var lightDirection: V3 {
        let basis = cameraBasis
        return MotionSchematicMath.normalized(basis.right * -0.60 + basis.up * 0.55 + basis.viewer * 0.58)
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

        if let image = renderRobotImage(size: size) {
            context.draw(Image(decorative: image, scale: 1), in: CGRect(origin: .zero, size: size))
        }
        drawCurrentEndEffectors(context: &context, size: size)
        drawJointMarkers(context: &context, size: size)
    }

    private func renderRobotImage(size: CGSize) -> CGImage? {
        guard size.width > 1, size.height > 1 else { return nil }
        let outScale = MotionRobotRaster.outputScale
        let outW = max(1, Int((size.width * CGFloat(outScale)).rounded()))
        let outH = max(1, Int((size.height * CGFloat(outScale)).rounded()))
        let sample = MotionRobotRaster.sampleScale(outWidth: outW, outHeight: outH)
        // 内部光栅分辨率（像素坐标），与位图尺寸完全一致。
        let renderSize = CGSize(width: CGFloat(outW * sample), height: CGFloat(outH * sample))
        var triangles: [MotionRobotTriangle] = []
        triangles.reserveCapacity(9000)
        buildTriangles(renderSize: renderSize, into: &triangles)
        return MotionRobotRaster.image(triangles: triangles, pointSize: size)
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

    private func outwardNormal(_ points: [V3], center: V3) -> V3 {
        guard points.count >= 3 else { return V3(0, 1, 0) }
        var normal = MotionSchematicMath.cross(points[1] - points[0], points[2] - points[0])
        let average = points.reduce(V3(0, 0, 0), +) / Double(points.count)
        if MotionSchematicMath.dot(normal, average - center) < 0 {
            normal = -normal
        }
        return MotionSchematicMath.normalized(normal)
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
        // 安全吊带从头顶吊梁垂到背包顶部吊点（机器人位图覆盖其下端）。
        for x in [-0.062, 0.062] {
            strokeLine(pt(x, 0.50, barZ), pt(x, 0.248, -0.078), color: hoist.opacity(0.85), width: 1.6, dash: [4, 3], context: &context, size: size)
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

    // MARK: - 三角形发射

    private func paintVertex(_ p: V3, normal: V3, material: Material, renderSize: CGSize) -> MotionRobotPaintVertex {
        let projected = project(p, size: renderSize)
        let unit = MotionSchematicMath.normalized(normal)
        let t = MotionSchematicMath.dot(unit, lightDirection)
        let color = shadedColor(material, t: t)
        let viewDepth = max(camera.distance - projected.depth, 0.05)
        return MotionRobotPaintVertex(
            x: Float(projected.x),
            y: Float(projected.y),
            w: Float(1 / viewDepth),
            r: color.0,
            g: color.1,
            b: color.2
        )
    }

    private func addSmoothTriangle(
        _ p0: V3, _ n0: V3,
        _ p1: V3, _ n1: V3,
        _ p2: V3, _ n2: V3,
        material: Material,
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        // 平均法线明显背向相机时跳过（近轮廓处保留，避免曲面边缘缺口；Z-Buffer 负责正确遮挡）。
        let centroid = (p0 + p1 + p2) / 3
        let sum = n0 + n1 + n2
        let length = MotionSchematicMath.length(sum)
        if length > 1e-9 {
            let unit = sum / length
            guard MotionSchematicMath.dot(unit, viewerPosition - centroid) > -0.30 else { return }
        }
        triangles.append(MotionRobotTriangle(
            v0: paintVertex(p0, normal: n0, material: material, renderSize: renderSize),
            v1: paintVertex(p1, normal: n1, material: material, renderSize: renderSize),
            v2: paintVertex(p2, normal: n2, material: material, renderSize: renderSize)
        ))
    }

    private func addFlatTriangle(
        _ p0: V3,
        _ p1: V3,
        _ p2: V3,
        color: (Float, Float, Float),
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        func vertex(_ p: V3) -> MotionRobotPaintVertex {
            let projected = project(p, size: renderSize)
            let viewDepth = max(camera.distance - projected.depth, 0.05)
            return MotionRobotPaintVertex(
                x: Float(projected.x),
                y: Float(projected.y),
                w: Float(1 / viewDepth),
                r: color.0,
                g: color.1,
                b: color.2
            )
        }
        triangles.append(MotionRobotTriangle(v0: vertex(p0), v1: vertex(p1), v2: vertex(p2)))
    }

    private func emitFlatPolygon(
        _ points: [V3],
        center: V3,
        material: Material,
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        guard points.count >= 3 else { return }
        let normal = outwardNormal(points, center: center)
        let average = points.reduce(V3(0, 0, 0), +) / Double(points.count)
        guard MotionSchematicMath.dot(normal, viewerPosition - average) > 0 else { return }
        let color = shadedColor(material, t: MotionSchematicMath.dot(normal, lightDirection))
        for i in 1..<(points.count - 1) {
            addFlatTriangle(points[0], points[i], points[i + 1], color: color, renderSize: renderSize, into: &triangles)
        }
    }

    private func emitDecal(
        _ points: [V3],
        ownerCenter: V3,
        decal: Decal,
        material: Material,
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        guard points.count >= 3 else { return }
        let normal = outwardNormal(points, center: ownerCenter)
        let average = points.reduce(V3(0, 0, 0), +) / Double(points.count)
        guard MotionSchematicMath.dot(normal, viewerPosition - average) > 0 else { return }
        let base = shadedColor(material, t: MotionSchematicMath.dot(normal, lightDirection))
        let fill = Self.rgb(decal.fill)
        let alpha = Float(decal.alpha)
        let color = (
            fill.0 * alpha + base.0 * (1 - alpha),
            fill.1 * alpha + base.1 * (1 - alpha),
            fill.2 * alpha + base.2 * (1 - alpha)
        )
        // 沿法线略微前移，避免与所属表面共面时深度抖动。
        let lifted = points.map { $0 + normal * 0.0006 }
        for i in 1..<(lifted.count - 1) {
            addFlatTriangle(lifted[0], lifted[i], lifted[i + 1], color: color, renderSize: renderSize, into: &triangles)
        }
    }

    // MARK: 曲面网格发射（平滑法线）

    private func emitLimb(
        a: V3,
        b: V3,
        ra: Double,
        rb: Double,
        sides: Int,
        bulge: Double,
        material: Material,
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        let axis = b - a
        let length = MotionSchematicMath.length(axis)
        guard length > 1e-6, sides >= 3 else { return }
        let dir = axis / length
        let reference = abs(dir.y) > 0.9 ? V3(0, 0, 1) : V3(0, 1, 0)
        let u = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, reference))
        let v = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, u))

        var radials: [V3] = []
        radials.reserveCapacity(sides)
        for s in 0..<sides {
            let theta = Double(s) / Double(sides) * 2 * Double.pi
            radials.append(u * cos(theta) + v * sin(theta))
        }

        let ringFractions: [Double] = [0, 0.5, 1]
        var rings: [[V3]] = []
        for t in ringFractions {
            let radius = (ra + (rb - ra) * t) * (1 + bulge * sin(Double.pi * t))
            let center = a + axis * t
            rings.append(radials.map { center + $0 * radius })
        }

        for k in 0..<(rings.count - 1) {
            for s in 0..<sides {
                let next = (s + 1) % sides
                let p00 = rings[k][s], p01 = rings[k][next]
                let p10 = rings[k + 1][s], p11 = rings[k + 1][next]
                let n0 = radials[s], n1 = radials[next]
                addSmoothTriangle(p00, n0, p01, n1, p11, n1, material: material, renderSize: renderSize, into: &triangles)
                addSmoothTriangle(p00, n0, p11, n1, p10, n0, material: material, renderSize: renderSize, into: &triangles)
            }
        }
    }

    private func emitSphere(
        center: V3,
        radius: Double,
        lon: Int,
        lat: Int,
        material: Material,
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        let lonCount = max(6, lon)
        let latCount = max(3, lat)
        func gridPoint(_ i: Int, _ j: Int) -> (V3, V3) {
            let theta = Double(i % lonCount) / Double(lonCount) * 2 * Double.pi
            let phi = -Double.pi / 2 + Double(j) / Double(latCount) * Double.pi
            let cp = cos(phi)
            let normal = V3(cos(theta) * cp, sin(phi), sin(theta) * cp)
            return (center + normal * radius, normal)
        }
        for j in 0..<latCount {
            for i in 0..<lonCount {
                if j == 0 {
                    let (p0, n0) = gridPoint(i, 0)
                    let (p1, n1) = gridPoint(i + 1, 1)
                    let (p2, n2) = gridPoint(i, 1)
                    addSmoothTriangle(p0, n0, p1, n1, p2, n2, material: material, renderSize: renderSize, into: &triangles)
                } else if j == latCount - 1 {
                    let (p0, n0) = gridPoint(i, j)
                    let (p1, n1) = gridPoint(i + 1, j)
                    let (p2, n2) = gridPoint(i + 1, latCount)
                    addSmoothTriangle(p0, n0, p1, n1, p2, n2, material: material, renderSize: renderSize, into: &triangles)
                } else {
                    let (p00, n00) = gridPoint(i, j)
                    let (p01, n01) = gridPoint(i + 1, j)
                    let (p11, n11) = gridPoint(i + 1, j + 1)
                    let (p10, n10) = gridPoint(i, j + 1)
                    addSmoothTriangle(p00, n00, p01, n01, p11, n11, material: material, renderSize: renderSize, into: &triangles)
                    addSmoothTriangle(p00, n00, p11, n11, p10, n10, material: material, renderSize: renderSize, into: &triangles)
                }
            }
        }
    }

    private func emitDisc(
        center: V3,
        axis: V3,
        radius: Double,
        halfLength: Double,
        sides: Int,
        material: Material,
        renderSize: CGSize,
        into triangles: inout [MotionRobotTriangle]
    ) {
        let n = max(6, sides)
        let dir = MotionSchematicMath.normalized(axis)
        let reference = abs(dir.y) > 0.9 ? V3(0, 0, 1) : V3(0, 1, 0)
        let u = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, reference))
        let v = MotionSchematicMath.normalized(MotionSchematicMath.cross(dir, u))
        var radials: [V3] = []
        var front: [V3] = []
        var back: [V3] = []
        radials.reserveCapacity(n)
        front.reserveCapacity(n)
        back.reserveCapacity(n)
        for s in 0..<n {
            let theta = Double(s) / Double(n) * 2 * Double.pi
            let radial = u * cos(theta) + v * sin(theta)
            radials.append(radial)
            front.append(center + dir * halfLength + radial * radius)
            back.append(center - dir * halfLength + radial * radius)
        }
        // 侧面：平滑径向法线。
        for s in 0..<n {
            let next = (s + 1) % n
            let n0 = radials[s], n1 = radials[next]
            addSmoothTriangle(back[s], n0, back[next], n1, front[next], n1, material: material, renderSize: renderSize, into: &triangles)
            addSmoothTriangle(back[s], n0, front[next], n1, front[s], n0, material: material, renderSize: renderSize, into: &triangles)
        }
        // 端面：平面色。
        let frontNormal = dir
        let frontCenter = center + dir * halfLength
        if MotionSchematicMath.dot(frontNormal, viewerPosition - frontCenter) > 0 {
            let color = shadedColor(material, t: MotionSchematicMath.dot(frontNormal, lightDirection))
            for s in 1..<(n - 1) {
                addFlatTriangle(front[0], front[s], front[s + 1], color: color, renderSize: renderSize, into: &triangles)
            }
        }
        let backNormal = -dir
        let backCenter = center - dir * halfLength
        if MotionSchematicMath.dot(backNormal, viewerPosition - backCenter) > 0 {
            let color = shadedColor(material, t: MotionSchematicMath.dot(backNormal, lightDirection))
            for s in 1..<(n - 1) {
                addFlatTriangle(back[0], back[s], back[s + 1], color: color, renderSize: renderSize, into: &triangles)
            }
        }
    }

    // MARK: 组合体发射

    private func boxTransform(_ local: V3, spec: BoxSpec) -> V3 {
        spec.center + rotateVector(local, yaw: spec.yaw, pitch: spec.pitch)
    }

    private func emitBox(_ spec: BoxSpec, renderSize: CGSize, into triangles: inout [MotionRobotTriangle]) {
        let material = material(spec.materialKind)
        let center = spec.center
        let localFaces = chamferedBoxFaces(half: spec.size / 2, bevel: spec.bevel)
        for face in localFaces {
            let world = face.map { boxTransform($0, spec: spec) }
            emitFlatPolygon(world, center: center, material: material, renderSize: renderSize, into: &triangles)
        }
        for decal in spec.decals {
            let world = decal.points.map { boxTransform($0, spec: spec) }
            emitDecal(world, ownerCenter: center, decal: decal, material: material, renderSize: renderSize, into: &triangles)
        }
    }

    private func emitTorso(_ spec: TorsoSpec, renderSize: CGSize, into triangles: inout [MotionRobotTriangle]) {
        let material = material(spec.materialKind)
        let center = V3(0, (spec.bottom.y + spec.top.y) / 2, 0)
        for face in torsoFaces(spec) {
            emitFlatPolygon(face, center: center, material: material, renderSize: renderSize, into: &triangles)
        }
        for decal in spec.decals {
            emitDecal(decal.points, ownerCenter: center, decal: decal, material: material, renderSize: renderSize, into: &triangles)
        }
    }

    // MARK: - 机器人几何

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

    private func buildTriangles(renderSize: CGSize, into triangles: inout [MotionRobotTriangle]) {
        let accentHex: UInt32 = 0xC5E801
        let visorHex: UInt32 = palette.isDark ? 0x14180F : 0x2B3023
        let graphiteBase = graphiteMaterial.base
        let render = renderSize

        func addBox(
            center: V3,
            size: V3,
            yaw: Double = 0,
            pitch: Double = 0,
            bevel: Double,
            material kind: MaterialKind,
            decals: [Decal] = []
        ) {
            let spec = BoxSpec(
                center: center,
                size: size,
                yaw: yaw,
                pitch: pitch,
                bevel: bevel,
                materialKind: kind,
                decals: decals
            )
            emitBox(spec, renderSize: render, into: &triangles)
        }

        func addLimb(
            _ a: V3,
            _ b: V3,
            ra: Double,
            rb: Double,
            sides: Int,
            bulge: Double = 0.035,
            material kind: MaterialKind
        ) {
            emitLimb(
                a: a,
                b: b,
                ra: ra,
                rb: rb,
                sides: sides,
                bulge: bulge,
                material: material(kind),
                renderSize: render,
                into: &triangles
            )
        }

        func addSphere(_ center: V3, radius: Double, material kind: MaterialKind) {
            let lon: Int
            let lat: Int
            if radius >= 0.030 {
                lon = 18; lat = 9
            } else if radius >= 0.018 {
                lon = 12; lat = 6
            } else if radius >= 0.010 {
                lon = 10; lat = 5
            } else {
                lon = 8; lat = 4
            }
            emitSphere(
                center: center,
                radius: radius,
                lon: lon,
                lat: lat,
                material: material(kind),
                renderSize: render,
                into: &triangles
            )
        }

        func addDisc(
            center: V3,
            axis: V3,
            radius: Double,
            halfLength: Double,
            sides: Int = 18,
            material kind: MaterialKind
        ) {
            emitDisc(
                center: center,
                axis: axis,
                radius: radius,
                halfLength: halfLength,
                sides: sides,
                material: material(kind),
                renderSize: render,
                into: &triangles
            )
        }

        func addBand(_ a: V3, _ b: V3, t: Double, width: Double, radius: Double, material kind: MaterialKind) {
            let axis = b - a
            let length = MotionSchematicMath.length(axis)
            guard length > 1e-6 else { return }
            let dir = axis / length
            let center = a + axis * t
            addLimb(center - dir * (width / 2), center + dir * (width / 2), ra: radius, rb: radius, sides: 16, bulge: 0, material: kind)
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
            fill: accentHex,
            alpha: palette.isDark ? 0.20 : 0.24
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
            fill: accentHex,
            alpha: 1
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
                fill: graphiteBase,
                alpha: 0.85
            ))
        }
        emitTorso(
            TorsoSpec(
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
            ),
            renderSize: render,
            into: &triangles
        )

        // 3. 背包 / 电池仓（圆角）
        let packBar = Decal(
            points: [
                V3(-0.030, -0.022, -0.0245),
                V3(0.030, -0.022, -0.0245),
                V3(0.030, -0.010, -0.0245),
                V3(-0.030, -0.010, -0.0245)
            ],
            fill: accentHex,
            alpha: palette.isDark ? 0.9 : 0.85
        )
        // 背包前移至嵌入倾斜的胸甲背面（允许部件穿插），避免侧面视角出现悬浮缝隙。
        addBox(center: V3(0, 0.178, -0.074), size: V3(0.148, 0.132, 0.046), bevel: 0.010, material: .graphite, decals: [packBar])

        // 4. 颈座 + 颈部 + 头部（水平 J21 / 俯仰 J22）
        addBox(center: V3(0, 0.302, -0.002), size: V3(0.098, 0.022, 0.078), bevel: 0.004, material: .graphite)
        addLimb(V3(0, 0.288, 0), V3(0, 0.372, 0), ra: 0.021, rb: 0.020, sides: 14, bulge: 0, material: .graphite)
        let headYaw = angleRadians(21)
        let headPitch = angleRadians(22)
        let headCenter = V3(0, 0.408, 0.004)
        let headSize = V3(0.112, 0.086, 0.104)
        let visor = Decal(
            points: [
                V3(-0.041, -0.011, 0.0536),
                V3(0.041, -0.011, 0.0536),
                V3(0.041, 0.023, 0.0536),
                V3(-0.041, 0.023, 0.0536)
            ],
            fill: visorHex,
            alpha: 1
        )
        let eyeBar = Decal(
            points: [
                V3(-0.028, 0.002, 0.0552),
                V3(0.028, 0.002, 0.0552),
                V3(0.028, 0.010, 0.0552),
                V3(-0.028, 0.010, 0.0552)
            ],
            fill: accentHex,
            alpha: 1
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
            addLimb(pShoulder, pElbow, ra: 0.025, rb: 0.021, sides: 14, material: .shell)
            addDisc(center: pElbow, axis: V3(1, 0, 0), radius: 0.027, halfLength: 0.026, sides: 18, material: .graphite)
            addLimb(pElbow, pWrist, ra: 0.023, rb: 0.018, sides: 14, material: .shell)
            addBand(pElbow, pWrist, t: 0.82, width: 0.022, radius: 0.0205, material: .graphite)
            addSphere(pWrist, radius: 0.021, material: .graphite)
            let tip = endEffector(tipId) ?? (pWrist + V3(0, -0.03, 0))
            addLimb(pWrist, tip, ra: 0.015, rb: 0.012, sides: 12, bulge: 0, material: .shell)
            addSphere(tip, radius: 0.015, material: .graphite)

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
                addLimb(tip, knuckle, ra: 0.0065, rb: 0.0060, sides: 8, bulge: 0, material: .graphite)
                addLimb(knuckle, fingerTip, ra: 0.0060, rb: 0.0055, sides: 8, bulge: 0, material: .graphite)
                addSphere(knuckle, radius: 0.0075, material: .graphite)
                addSphere(fingerTip, radius: 0.0070, material: .graphite)
            }
        }
        addArm(shoulder: 13, elbow: 15, wrist: 19, tipId: 19, side: 1)
        addArm(shoulder: 16, elbow: 18, wrist: 20, tipId: 20, side: -1)

        // 6. 腿（髋球 → 大腿锥筒 → 膝铰链圆盘 → 小腿锥筒 + 袖环 → 踝球 → 踝连杆 → 圆角足板 + 鞋底）
        func addLeg(hip: Int, knee: Int, ankle: Int, footRoot: Int, rootAngleJoint: Int) {
            guard let pHip = joint(hip), let pKnee = joint(knee), let pAnkle = joint(ankle), let pFootRoot = joint(footRoot) else { return }
            addSphere(pHip, radius: 0.040, material: .shell)
            addLimb(pHip, pKnee, ra: 0.035, rb: 0.031, sides: 18, material: .shell)
            addDisc(center: pKnee, axis: V3(1, 0, 0), radius: 0.033, halfLength: 0.032, sides: 20, material: .graphite)
            addLimb(pKnee, pAnkle, ra: 0.027, rb: 0.022, sides: 16, material: .shell)
            // 袖环与踝球略大于小腿截面，避免小腿网格顶点穿出深色关节。
            addBand(pKnee, pAnkle, t: 0.80, width: 0.026, radius: 0.029, material: .graphite)
            addSphere(pAnkle, radius: 0.028, material: .graphite)
            addLimb(pAnkle, pFootRoot, ra: 0.021, rb: 0.019, sides: 12, bulge: 0, material: .shell)
            addSphere(pFootRoot, radius: 0.022, material: .graphite)
            let tip = endEffector(footRoot) ?? (pFootRoot + V3(0, -0.027, 0))
            let footYaw = angleRadians(rootAngleJoint)
            // 足板中心偏移随 J1/J7 水平旋转，保持与踝部对齐。
            let footCenter = tip + rotateVector(V3(0, 0.010, 0.020), yaw: footYaw, pitch: 0)
            let footSize = V3(0.078, 0.044, 0.132)
            let toeCap = Decal(
                points: [
                    V3(-0.027, -0.011, 0.0668),
                    V3(0.027, -0.011, 0.0668),
                    V3(0.027, -0.001, 0.0668),
                    V3(-0.027, -0.001, 0.0668)
                ],
                fill: graphiteBase,
                alpha: 1
            )
            addBox(center: footCenter, size: footSize, yaw: footYaw, bevel: 0.010, material: .shell, decals: [toeCap])
            // 鞋底整体下移 2 mm 并嵌入足板底部，消除两者底面共面造成的深度闪烁。
            addBox(
                center: tip + rotateVector(V3(0, -0.0085, 0.020), yaw: footYaw, pitch: 0),
                size: V3(0.082, 0.011, 0.138),
                yaw: footYaw,
                bevel: 0.003,
                material: .graphite
            )
        }
        addLeg(hip: 1, knee: 4, ankle: 5, footRoot: 6, rootAngleJoint: 1)
        addLeg(hip: 7, knee: 10, ankle: 11, footRoot: 12, rootAngleJoint: 7)
    }

    // MARK: 网格拓扑生成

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
