import CoreGraphics
import Foundation

// MARK: - 3D 机构示意几何（对齐 Windows 版 MotionPreview.qml）

/// 透视投影相机：偏航 / 俯仰 / 缩放，与 Windows 版 `project()` 使用同一套公式与默认视角。
struct MotionSchematicCamera: Equatable {
    enum Preset: String, CaseIterable, Identifiable {
        case iso, front, side, top

        var id: String { rawValue }

        var label: String {
            switch self {
            case .iso: return "等轴测"
            case .front: return "正面"
            case .side: return "侧面"
            case .top: return "俯视"
            }
        }

        var camera: MotionSchematicCamera {
            switch self {
            case .iso: return MotionSchematicCamera(yaw: 0.55, pitch: 0.24)
            case .front: return MotionSchematicCamera(yaw: 0, pitch: 0.08)
            case .side: return MotionSchematicCamera(yaw: .pi / 2, pitch: 0.08)
            case .top: return MotionSchematicCamera(yaw: 0, pitch: 1.18)
            }
        }
    }

    struct Projected: Equatable {
        var x: Double
        var y: Double
        /// 相机深度：值越大表示离相机越近（缩放越大、绘制越靠前）。
        var depth: Double
        var scale: Double

        var point: CGPoint { CGPoint(x: x, y: y) }
    }

    static let minZoom = 0.55
    static let maxZoom = 2.4
    static let minPitch = -1.2
    static let maxPitch = 1.25
    static let rotateSensitivity = 0.01

    var yaw: Double = 0.55
    var pitch: Double = 0.24
    var zoom: Double = 1.0
    /// 与 Windows 版一致：相机距离（米）。
    var distance: Double = 1.48
    /// 与 Windows 版一致：将机构整体略微上移后的视觉对中点。
    var focusLift: Double = 0.04

    /// 拖动旋转：向右拖动（dx > 0）时 yaw 减小，使模型跟随鼠标方向转动；
    /// 向下拖动（dy > 0）时 pitch 增大（俯视角度变大）。
    mutating func rotate(dx: CGFloat, dy: CGFloat) {
        yaw -= Double(dx) * Self.rotateSensitivity
        pitch = min(Self.maxPitch, max(Self.minPitch, pitch + Double(dy) * Self.rotateSensitivity))
    }

    mutating func applyZoom(_ value: Double) {
        zoom = min(Self.maxZoom, max(Self.minZoom, value))
    }

    /// 世界坐标（米，y 向上、+z 为机器人前方）→ 屏幕坐标（点）的透视投影。
    func project(_ point: MotionPoint, in size: CGSize) -> Projected {
        let x = point.x
        let y = point.y + focusLift
        let z = point.z
        let cy = cos(yaw), sy = sin(yaw)
        let x1 = x * cy - z * sy
        let z1 = x * sy + z * cy
        let cp = cos(pitch), sp = sin(pitch)
        let y2 = y * cp - z1 * sp
        let depth = y * sp + z1 * cp
        let side = Double(min(size.width, size.height))
        let scale = (side * 1.16 * zoom) / max(distance - depth, 0.05)
        return Projected(
            x: Double(size.width) / 2 + x1 * scale,
            y: Double(size.height) / 2 - y2 * scale,
            depth: depth,
            scale: scale
        )
    }
}

// MARK: - 轨迹帧采样

struct MotionSchematicPose: Equatable {
    var joints: [MotionPoint]
    var endEffectors: [Int: MotionPoint]

    func point(forJointId id: Int) -> MotionPoint? {
        let index = id - 1
        guard index >= 0, index < joints.count else { return nil }
        return joints[index]
    }

    /// 双脚末端间距（米）；缺数据时回退到 J6/J12 关节原点。
    var footDistanceMeters: Double? {
        let left = endEffectors[6] ?? point(forJointId: 6)
        let right = endEffectors[12] ?? point(forJointId: 12)
        guard let left, let right else { return nil }
        let dx = left.x - right.x
        let dy = left.y - right.y
        let dz = left.z - right.z
        return (dx * dx + dy * dy + dz * dz).squareRoot()
    }
}

enum MotionSchematicSampler {
    /// 在时间 `time` 处对 schematicFrames 做线性插值（与 Windows 版 `frameAt()` 一致）。
    static func pose(frames: [MotionSchematicFrame], at time: Double) -> MotionSchematicPose? {
        guard let first = frames.first else { return nil }
        guard frames.count > 1 else {
            return MotionSchematicPose(joints: first.joints ?? [], endEffectors: endEffectors(of: first))
        }
        var index = 0
        while index < frames.count - 2, (frames[index + 1].t ?? 0) < time { index += 1 }
        let a = frames[index]
        let b = frames[min(index + 1, frames.count - 1)]
        let ta = a.t ?? 0
        let tb = b.t ?? ta
        let span = tb - ta
        let u: Double = span > 0.00001 ? min(1, max(0, (time - ta) / span)) : 0

        let ja = a.joints ?? []
        let jb = b.joints ?? []
        var joints: [MotionPoint] = []
        joints.reserveCapacity(ja.count)
        for (i, pa) in ja.enumerated() {
            let pb = i < jb.count ? jb[i] : pa
            joints.append(MotionPoint(
                x: pa.x + (pb.x - pa.x) * u,
                y: pa.y + (pb.y - pa.y) * u,
                z: pa.z + (pb.z - pa.z) * u
            ))
        }

        let ea = endEffectors(of: a)
        let eb = endEffectors(of: b)
        var ends: [Int: MotionPoint] = [:]
        for key in Set(ea.keys).union(eb.keys) {
            guard let pa = ea[key] ?? eb[key], let pb = eb[key] ?? ea[key] else { continue }
            ends[key] = MotionPoint(
                x: pa.x + (pb.x - pa.x) * u,
                y: pa.y + (pb.y - pa.y) * u,
                z: pa.z + (pb.z - pa.z) * u
            )
        }
        return MotionSchematicPose(joints: joints, endEffectors: ends)
    }

    static func endEffectors(of frame: MotionSchematicFrame) -> [Int: MotionPoint] {
        guard let raw = frame.endEffectors else { return [:] }
        var out: [Int: MotionPoint] = [:]
        for (key, point) in raw {
            if let id = Int(key) { out[id] = point }
        }
        return out
    }

    /// 与 pose 相同的分段线性插值，返回 `previewFrames[].anglesDeg`（最多前 22 个关节角）。
    /// 用于头部水平（J21）/俯仰（J22）与腿部根关节（J1/J7）的朝向：这些旋转轴沿关节自身轴线，
    /// 在 schematicFrames 的关节原点上不产生位移，只能从角度帧获得。
    static func angles(frames: [MotionPreviewFrame], at time: Double) -> [Double]? {
        guard let first = frames.first, let firstAngles = first.anglesDeg, !firstAngles.isEmpty else { return nil }
        guard frames.count > 1 else { return Array(firstAngles.prefix(22)) }
        var index = 0
        while index < frames.count - 2, (frames[index + 1].t ?? 0) < time { index += 1 }
        let a = frames[index]
        let b = frames[min(index + 1, frames.count - 1)]
        let ja = a.anglesDeg ?? firstAngles
        let jb = b.anglesDeg ?? ja
        let ta = a.t ?? 0
        let tb = b.t ?? ta
        let span = tb - ta
        let u: Double = span > 0.00001 ? min(1, max(0, (time - ta) / span)) : 0
        let count = min(22, min(ja.count, jb.count))
        return (0..<count).map { ja[$0] + (jb[$0] - ja[$0]) * u }
    }
}

// MARK: - 3D 向量与旋转（与 skills/motion-registry.js computeSchematicPose 的 Rodrigues 公式一致）

enum MotionSchematicMath {
    static func vector(_ p: MotionPoint) -> SIMD3<Double> {
        SIMD3(p.x, p.y, p.z)
    }

    static func point(_ v: SIMD3<Double>) -> MotionPoint {
        MotionPoint(x: v.x, y: v.y, z: v.z)
    }

    static func dot(_ a: SIMD3<Double>, _ b: SIMD3<Double>) -> Double {
        a.x * b.x + a.y * b.y + a.z * b.z
    }

    static func cross(_ a: SIMD3<Double>, _ b: SIMD3<Double>) -> SIMD3<Double> {
        SIMD3(
            a.y * b.z - a.z * b.y,
            a.z * b.x - a.x * b.z,
            a.x * b.y - a.y * b.x
        )
    }

    static func length(_ v: SIMD3<Double>) -> Double {
        dot(v, v).squareRoot()
    }

    static func normalized(_ v: SIMD3<Double>) -> SIMD3<Double> {
        let len = length(v)
        guard len > 1e-12 else { return SIMD3(0, 1, 0) }
        return v / len
    }

    /// 绕任意轴旋转向量（Rodrigues）：v·cosθ + (axis×v)·sinθ + axis·(axis·v)(1−cosθ)。
    static func rotate(_ v: SIMD3<Double>, axis: SIMD3<Double>, radians: Double) -> SIMD3<Double> {
        let a = normalized(axis)
        let c = cos(radians)
        let s = sin(radians)
        let d = dot(a, v)
        return v * c + cross(a, v) * s + a * (d * (1 - c))
    }
}

// MARK: - 骨骼拓扑（joint-map.json 的 skeleton.parent）

struct MotionBoneLink: Equatable {
    var jointId: Int
    var parentId: Int
}

enum MotionSkeletonTopology {
    static let jointCount = 22
    static let endEffectorIds = [6, 12, 19, 20, 22]
    static let footEndIds = [6, 12]
    static let gripperEndIds = [19, 20]
    static let headEndId = 22

    /// 按注册表关节元数据的 `skeleton.parent` 生成骨骼连线；parent 为 0 的关节连到躯干原点。
    static func bones(from joints: [MotionJointInfo]) -> [MotionBoneLink] {
        joints.compactMap { joint -> MotionBoneLink? in
            guard (1...jointCount).contains(joint.id) else { return nil }
            let parent = joint.skeleton?.parent ?? 0
            return MotionBoneLink(jointId: joint.id, parentId: parent > 0 ? parent : 0)
        }
        .sorted { $0.jointId < $1.jointId }
    }

    /// 与 Windows 版 `activeTrailEnds()` 一致：按受测 / 随动 / 支撑关节推断要绘制 3D 轨迹弧的末端。
    static func activeTrailEndIds(jointIds: [Int]) -> Set<Int> {
        var active = Set<Int>()
        for id in jointIds {
            switch id {
            case 1...6: active.insert(6)
            case 7...12: active.insert(12)
            case 13, 14, 15, 19: active.insert(19)
            case 16, 17, 18, 20: active.insert(20)
            case 21...: active.insert(22)
            default: break
            }
        }
        return active
    }

    /// 用例声明了 jointIds 时以其为准，否则合并受测 / 随动 / 支撑关节。
    static func trailJointIds(caseJointIds: [Int], tested: [Int], clearance: [Int], support: [Int]) -> [Int] {
        if !caseJointIds.isEmpty { return caseJointIds }
        return Array(Set(tested).union(clearance).union(support)).sorted()
    }
}
