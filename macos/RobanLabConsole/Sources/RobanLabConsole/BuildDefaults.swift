import Foundation

/// 构建期默认值：把仓库根目录固化进二进制，作为自动探测仓库路径的兜底。
/// （#filePath 在编译时展开；如果应用和仓库一起移动，仍会先尝试从 .app 位置向上探测。）
enum BuildDefaults {
    static let repoRoot: String = {
        var url = URL(fileURLWithPath: #filePath)
        // .../macos/RobanLabConsole/Sources/RobanLabConsole/BuildDefaults.swift
        for _ in 0..<5 {
            url.deleteLastPathComponent()
        }
        return url.path
    }()
}
