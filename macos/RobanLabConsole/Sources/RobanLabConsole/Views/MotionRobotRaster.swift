import CoreGraphics
import Foundation

/// 软件光栅化用的顶点：屏幕像素坐标 + 透视深度权重 + 漫反射着色后的颜色。
///
/// 深度权重使用 `w = 1 / (distance - depth)`（即相机空间深度的倒数）：在屏幕空间对平面三角形
/// 线性插值即可得到透视正确的深度，`w` 越大离相机越近。
struct MotionRobotPaintVertex {
    var x: Float
    var y: Float
    var w: Float
    var r: Float
    var g: Float
    var b: Float
}

struct MotionRobotTriangle {
    var v0: MotionRobotPaintVertex
    var v1: MotionRobotPaintVertex
    var v2: MotionRobotPaintVertex
}

/// 运动预演机器人的逐像素 Z-Buffer 光栅器。
///
/// 与按部件排序的画家算法不同，Z-Buffer 对每个像素独立比较深度，因此各部件可以自由穿插/干涉
/// （手臂贴近躯干、关节球嵌入肢体端部等）而不会出现整块遮挡错误，也不需要任何轮廓描边。
/// 内部按 2x 超采样逐像素着色后盒式降采样，得到平滑边缘的透明背景 RGBA 位图。
enum MotionRobotRaster {
    /// 输出位图相对视图点尺寸的倍率（对齐 Retina 2x 像素）。
    static let outputScale = 2

    /// 内部超采样后允许的最大像素数，超过时退化为 1x 超采样以控制耗时。
    private static let maxInternalPixels = 9_000_000

    static func image(triangles: [MotionRobotTriangle], pointSize: CGSize) -> CGImage? {
        guard pointSize.width > 1, pointSize.height > 1, !triangles.isEmpty else { return nil }
        let outW = max(1, Int((pointSize.width * CGFloat(outputScale)).rounded()))
        let outH = max(1, Int((pointSize.height * CGFloat(outputScale)).rounded()))
        let sample = (sampleScale(outWidth: outW, outHeight: outH) == 2) ? 2 : 1
        let width = outW * sample
        let height = outH * sample

        var depth = [Float](repeating: 0, count: width * height)
        var pixels = [UInt32](repeating: 0, count: width * height)
        triangles.withUnsafeBufferPointer { buffer in
            pixels.withUnsafeMutableBufferPointer { pixelBuffer in
                depth.withUnsafeMutableBufferPointer { depthBuffer in
                    guard let pixelBase = pixelBuffer.baseAddress, let depthBase = depthBuffer.baseAddress else { return }
                    for triangle in buffer {
                        rasterize(triangle, pixelBase, depthBase, width, height)
                    }
                }
            }
        }

        let resolved: [UInt32]
        if sample == 1 {
            resolved = pixels
        } else {
            resolved = downsample(pixels, width: width, height: height, sample: sample)
        }

        let data = resolved.withUnsafeBufferPointer { Data(buffer: $0) }
        guard let provider = CGDataProvider(data: data as CFData),
              let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
        return CGImage(
            width: outW,
            height: outH,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: outW * 4,
            space: space,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: true,
            intent: .defaultIntent
        )
    }

    /// 与渲染器共用的内部超采样倍率（保证投影尺寸与位图尺寸一致）。
    static func sampleScale(outWidth: Int, outHeight: Int) -> Int {
        outWidth * outHeight * 4 <= maxInternalPixels ? 2 : 1
    }

    // MARK: - 三角形光栅化

    @inline(__always)
    private static func rasterize(
        _ triangle: MotionRobotTriangle,
        _ pixels: UnsafeMutablePointer<UInt32>,
        _ depth: UnsafeMutablePointer<Float>,
        _ width: Int,
        _ height: Int
    ) {
        let a = triangle.v0
        let b = triangle.v1
        let c = triangle.v2
        // 投影坐标必须有限且在安全范围内：避免异常帧的极端坐标在包围盒转换时造成 Int 溢出。
        guard a.x.isFinite, a.y.isFinite, b.x.isFinite, b.y.isFinite, c.x.isFinite, c.y.isFinite else { return }
        let limit: Float = 1e7
        guard abs(a.x) < limit, abs(a.y) < limit,
              abs(b.x) < limit, abs(b.y) < limit,
              abs(c.x) < limit, abs(c.y) < limit else { return }

        let minXf = min(a.x, min(b.x, c.x))
        let maxXf = max(a.x, max(b.x, c.x))
        let minYf = min(a.y, min(b.y, c.y))
        let maxYf = max(a.y, max(b.y, c.y))
        guard maxXf >= 0, minXf <= Float(width), maxYf >= 0, minYf <= Float(height) else { return }
        let minX = max(0, Int(floorf(minXf)))
        let maxX = min(width - 1, Int(ceilf(maxXf)))
        let minY = max(0, Int(floorf(minYf)))
        let maxY = min(height - 1, Int(ceilf(maxYf)))
        guard minX <= maxX, minY <= maxY else { return }

        // 以顶点 a 为原点的局部坐标做重心插值：小三角形远离画面原点时，
        // 绝对坐标叉积的常数项会发生浮点抵消（可在实心部件内部漏出透明像素）。
        let bx = b.x - a.x, by = b.y - a.y
        let cx = c.x - a.x, cy = c.y - a.y
        let area = bx * cy - by * cx
        guard area.isFinite, abs(area) > 1e-7 else { return }
        let invArea = 1 / area
        // u = p - a：λ_b = (cy·u.x - cx·u.y)/area，λ_c = (bx·u.y - by·u.x)/area，λ_a = 1 - λ_b - λ_c。
        let ax1 = cy * invArea
        let ay1 = -cx * invArea
        let ax2 = -by * invArea
        let ay2 = bx * invArea
        let ax0 = -(ax1 + ax2)
        let ay0 = -(ay1 + ay2)

        let startX = Float(minX) + 0.5
        let startY = Float(minY) + 0.5
        let ux = startX - a.x
        let uy = startY - a.y
        var row1 = ax1 * ux + ay1 * uy
        var row2 = ax2 * ux + ay2 * uy
        var row0 = 1 - row1 - row2

        // 属性插值：attr = attr_a + λ_b·(attr_b - attr_a) + λ_c·(attr_c - attr_a)。
        let dwB = b.w - a.w, dwC = c.w - a.w
        let drB = b.r - a.r, drC = c.r - a.r
        let dgB = b.g - a.g, dgC = c.g - a.g
        let dbB = b.b - a.b, dbC = c.b - a.b
        var rowW = a.w + row1 * dwB + row2 * dwC
        var rowR = a.r + row1 * drB + row2 * drC
        var rowG = a.g + row1 * dgB + row2 * dgC
        var rowB = a.b + row1 * dbB + row2 * dbC
        let dxW = ax1 * dwB + ax2 * dwC
        let dyW = ay1 * dwB + ay2 * dwC
        let dxR = ax1 * drB + ax2 * drC
        let dyR = ay1 * drB + ay2 * drC
        let dxG = ax1 * dgB + ax2 * dgC
        let dyG = ay1 * dgB + ay2 * dgC
        let dxB = ax1 * dbB + ax2 * dbC
        let dyB = ay1 * dbB + ay2 * dbC

        // 共享边容差：避免相邻三角形边界因浮点误差漏像素；重叠处由深度测试裁决。
        let edgeTolerance: Float = -1e-4

        for y in minY...maxY {
            var e0 = row0, e1 = row1, e2 = row2
            var pw = rowW, pr = rowR, pg = rowG, pb = rowB
            var index = y * width + minX
            for _ in minX...maxX {
                if e0 >= edgeTolerance && e1 >= edgeTolerance && e2 >= edgeTolerance {
                    if pw > depth[index] {
                        depth[index] = pw
                        pixels[index] = pack(pr, pg, pb)
                    }
                }
                e0 += ax0; e1 += ax1; e2 += ax2
                pw += dxW; pr += dxR; pg += dxG; pb += dxB
                index += 1
            }
            row0 += ay0; row1 += ay1; row2 += ay2
            rowW += dyW; rowR += dyR; rowG += dyG; rowB += dyB
        }
    }

    @inline(__always)
    private static func pack(_ r: Float, _ g: Float, _ b: Float) -> UInt32 {
        let ri = UInt32(max(0, min(255, r * 255 + 0.5)))
        let gi = UInt32(max(0, min(255, g * 255 + 0.5)))
        let bi = UInt32(max(0, min(255, b * 255 + 0.5)))
        // 小端内存字节序为 R,G,B,A（预乘 Alpha，模型像素不透明）。
        return ri | (gi << 8) | (bi << 16) | 0xFF00_0000
    }

    // MARK: - 降采样

    private static func downsample(_ pixels: [UInt32], width: Int, height: Int, sample: Int) -> [UInt32] {
        let outW = width / sample
        let outH = height / sample
        let count = UInt32(sample * sample)
        let half = count / 2
        var output = [UInt32](repeating: 0, count: outW * outH)
        pixels.withUnsafeBufferPointer { source in
            output.withUnsafeMutableBufferPointer { destination in
                guard let src = source.baseAddress, let dst = destination.baseAddress else { return }
                for oy in 0..<outH {
                    let sy = oy * sample
                    for ox in 0..<outW {
                        let sx = ox * sample
                        var sr: UInt32 = 0, sg: UInt32 = 0, sb: UInt32 = 0, sa: UInt32 = 0
                        for dy in 0..<sample {
                            let row = (sy + dy) * width + sx
                            for dx in 0..<sample {
                                let p = src[row + dx]
                                sr += p & 255
                                sg += (p >> 8) & 255
                                sb += (p >> 16) & 255
                                sa += (p >> 24) & 255
                            }
                        }
                        // 预乘 Alpha 的盒式平均：边缘像素自然呈半透明并与背景融合。
                        let r = (sr + half) / count
                        let g = (sg + half) / count
                        let b = (sb + half) / count
                        let a = (sa + half) / count
                        dst[oy * outW + ox] = r | (g << 8) | (b << 16) | (a << 24)
                    }
                }
            }
        }
        return output
    }
}
