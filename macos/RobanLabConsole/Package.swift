// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "RobanLabConsole",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(name: "RobanLabConsole", targets: ["RobanLabConsole"])
    ],
    targets: [
        .executableTarget(
            name: "RobanLabConsole",
            path: "Sources/RobanLabConsole"
        ),
        .testTarget(
            name: "RobanLabConsoleTests",
            dependencies: ["RobanLabConsole"],
            path: "Tests/RobanLabConsoleTests"
        )
    ]
)
