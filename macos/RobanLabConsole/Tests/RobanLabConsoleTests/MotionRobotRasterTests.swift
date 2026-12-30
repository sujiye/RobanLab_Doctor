import CoreGraphics
import XCTest
@testable import RobanLabConsole

/// 软件 Z-Buffer 光栅器单测：逐像素遮挡与提交顺序无关、透明背景与颜色打包正确。
final class MotionRobotRasterTests: XCTestCase {
    private func vertex(_ x: Float, _ y: Float, _ w: Float, _ r: Float, _ g: Float, _ b: Float) -> MotionRobotPaintVertex {
        MotionRobotPaintVertex(x: x, y: y, w: w, r: r, g: g, b: b)
    }

    private func triangle(_ x0: Float, _ y0: Float, _ x1: Float, _ y1: Float, _ x2: Float, _ y2: Float, w: Float, r: Float, g: Float, b: Float) -> MotionRobotTriangle {
        MotionRobotTriangle(
            v0: vertex(x0, y0, w, r, g, b),
            v1: vertex(x1, y1, w, r, g, b),
            v2: vertex(x2, y2, w, r, g, b)
        )
    }

    private func pixel(_ image: CGImage, x: Int, y: Int) -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
        let data = image.dataProvider!.data! as Data
        let offset = y * image.bytesPerRow + x * 4
        return (data[offset], data[offset + 1], data[offset + 2], data[offset + 3])
    }

    /// 远景先提交、近景后提交，与反序提交的像素结果必须逐字节一致（Z-Buffer 与顺序无关）。
    func testDepthResolvesOcclusionRegardlessOfOrder() throws {
        let size = CGSize(width: 24, height: 24)
        // 输出 48x48（2x），内部 2x 超采样后为 96x96 像素；三角形坐标以内部光栅像素为单位。
        let far = triangle(0, 0, 96, 0, 0, 96, w: 0.4, r: 1, g: 0, b: 0)
        let near = triangle(32, 32, 64, 32, 32, 64, w: 0.9, r: 0, g: 0, b: 1)

        let nearFirst = try XCTUnwrap(MotionRobotRaster.image(triangles: [near, far], pointSize: size))
        let farFirst = try XCTUnwrap(MotionRobotRaster.image(triangles: [far, near], pointSize: size))
        XCTAssertEqual(nearFirst.width, 48)
        XCTAssertEqual(nearFirst.height, 48)
        XCTAssertEqual(nearFirst.dataProvider?.data as Data?, farFirst.dataProvider?.data as Data?)

        // 近景覆盖区域为蓝色，其余被远景覆盖区域为红色。
        let overlap = pixel(nearFirst, x: 20, y: 20)
        XCTAssertEqual(overlap.b, 255)
        XCTAssertEqual(overlap.r, 0)
        XCTAssertEqual(overlap.a, 255)
        let farOnly = pixel(nearFirst, x: 4, y: 4)
        XCTAssertEqual(farOnly.r, 255)
        XCTAssertEqual(farOnly.b, 0)
        XCTAssertEqual(farOnly.a, 255)
    }

    /// 未覆盖区域保持透明；半透明边缘保留预乘 Alpha；空输入返回 nil。
    func testTransparentBackgroundAndPremultipliedEdges() throws {
        XCTAssertNil(MotionRobotRaster.image(triangles: [], pointSize: CGSize(width: 24, height: 24)))
        let size = CGSize(width: 20, height: 20)
        // 内部 80x80：覆盖右上半区，左边界 x=40 与斜边 x+y=120 跨越输出像素产生半透明边缘。
        let quad = triangle(40, 0, 80, 0, 40, 80, w: 0.7, r: 0, g: 1, b: 0)
        let image = try XCTUnwrap(MotionRobotRaster.image(triangles: [quad], pointSize: size))
        XCTAssertEqual(image.width, 40)
        let empty = pixel(image, x: 4, y: 4)
        XCTAssertEqual(empty.a, 0)
        XCTAssertEqual(empty.r, 0)
        let inside = pixel(image, x: 24, y: 8)
        XCTAssertEqual(inside.g, 255)
        XCTAssertEqual(inside.a, 255)
        // 斜边跨越的像素应出现介于 0 与 255 之间的覆盖率。
        let data = image.dataProvider!.data! as Data
        var partialAlpha = false
        for y in 0..<image.height {
            for x in 0..<image.width {
                let a = data[y * image.bytesPerRow + x * 4 + 3]
                if a > 0 && a < 255 { partialAlpha = true }
                // 预乘约束：颜色分量不超过 Alpha。
                if a < 255 {
                    XCTAssertLessThanOrEqual(data[y * image.bytesPerRow + x * 4], a)
                    XCTAssertLessThanOrEqual(data[y * image.bytesPerRow + x * 4 + 1], a)
                    XCTAssertLessThanOrEqual(data[y * image.bytesPerRow + x * 4 + 2], a)
                }
            }
        }
        XCTAssertTrue(partialAlpha, "2x 超采样降采样后边缘应产生半透明抗锯齿像素")
    }

    /// 远离画面原点的小三角形（如手爪/指节球面）不能因 Float 叉积抵消而漏出透明孔洞。
    func testSmallTriangleFarFromOriginHasNoPinholes() throws {
        let size = CGSize(width: 700, height: 500)
        // 输出 1400x1000、内部 2x 超采样为 2800x2000；四边形位于右上区域，由两个三角形组成。
        let quad: [(Float, Float)] = [(2600.7, 1800.0), (2607.2, 1800.6), (2605.25, 1806.5), (2600.3, 1805.85)]
        let t1 = triangle(quad[0].0, quad[0].1, quad[1].0, quad[1].1, quad[2].0, quad[2].1, w: 0.6, r: 0, g: 1, b: 0)
        let t2 = triangle(quad[0].0, quad[0].1, quad[2].0, quad[2].1, quad[3].0, quad[3].1, w: 0.6, r: 0, g: 1, b: 0)
        let image = try XCTUnwrap(MotionRobotRaster.image(triangles: [t1, t2], pointSize: size))
        XCTAssertEqual(image.width, 1400)
        XCTAssertEqual(image.height, 1000)
        // 输出像素 (1301, 901) 的 4 个超采样中心全部落在四边形内部，必须完全不透明；
        // 相邻的 (1300, 901) 恰好有 3 个超采样中心落在内部（几何覆盖率 3/4 → Alpha 191），
        // 修复前该处会因 Float 叉积抵消丢失全部像素而变成透明孔洞。
        let full = pixel(image, x: 1301, y: 901)
        XCTAssertEqual(full.a, 255)
        XCTAssertEqual(full.g, 255)
        let partial = pixel(image, x: 1300, y: 901)
        XCTAssertEqual(partial.a, 191)
        XCTAssertEqual(partial.g, 191)
        // 四边形外仍是透明背景。
        XCTAssertEqual(pixel(image, x: 1200, y: 850).a, 0)
    }

    /// 极端但有限的投影坐标不触发 Int 溢出陷阱，且不会绘制到画面内。
    func testExtremeCoordinatesAreClippedSafely() throws {
        let size = CGSize(width: 16, height: 16)
        let huge = triangle(1e19, 0, 1e19 + 3e12, 0, 1e19, 3e12, w: 0.5, r: 1, g: 1, b: 1)
        let image = try XCTUnwrap(MotionRobotRaster.image(triangles: [huge], pointSize: size))
        XCTAssertEqual(pixel(image, x: 8, y: 8).a, 0)
    }
}
