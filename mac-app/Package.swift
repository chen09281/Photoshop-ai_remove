// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "LocalGenStudio",
    defaultLocalization: "zh-Hans",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "LocalGenStudio", targets: ["LocalGenStudio"])
    ],
    targets: [
        .target(
            name: "LocalGenStudioCore",
            path: "Sources/LocalGenStudioCore",
            swiftSettings: [
                .swiftLanguageMode(.v5)
            ]
        ),
        .executableTarget(
            name: "LocalGenStudio",
            dependencies: ["LocalGenStudioCore"],
            path: "Sources/LocalGenStudio",
            resources: [
                .copy("Resources/worker")
            ],
            swiftSettings: [
                .swiftLanguageMode(.v5)
            ]
        ),
        .testTarget(
            name: "LocalGenStudioTests",
            dependencies: ["LocalGenStudioCore"],
            path: "Tests/LocalGenStudioTests",
            swiftSettings: [
                .swiftLanguageMode(.v5)
            ]
        )
    ]
)
