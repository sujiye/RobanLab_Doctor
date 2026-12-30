import SwiftUI

// MARK: - 3D 机构示意播放器
// 投影与骨骼拓扑参考 Windows 版 MotionPreview.qml；配色与视觉改用系统 Palette（纸张底色、
// 酸性黄绿强调、橙色轨迹、面板 / 线条色），与页面其余部分保持统一。

struct MotionSchematicPlayer: View {
    @Environment(\.palette) private var palette

    var frames: [MotionSchematicFrame]
    var disabledJointIds: Set<Int>
    /// 与 schematicFrames 同时间轴的关节角帧；用于头部水平/俯仰与足部朝向。
    var previewFrames: [MotionPreviewFrame] = []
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
                        guard let pose = currentPose else { return }
                        let renderer = MotionRobotRenderer(
                            pose: pose,
                            frames: frames,
                            angles: MotionSchematicSampler.angles(frames: previewFrames, at: simTime),
                            activeJointIds: activeJointIds,
                            camera: camera,
                            palette: palette,
                            testedJointIds: testedJointIds,
                            clearanceJointIds: clearanceJointIds,
                            isolatedJointIds: disabledJointIds,
                            requiresSuspension: requiresSuspension,
                            simTime: simTime
                        )
                        renderer.draw(context: &context, size: size)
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
}
