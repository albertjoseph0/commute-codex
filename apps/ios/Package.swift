// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CommuteCodexIOS",
    platforms: [
        .iOS(.v16)
    ],
    products: [
        .library(
            name: "CommuteCodexIOS",
            targets: ["CommuteCodexIOS"]
        ),
        .executable(
            name: "CommuteCodexIOSAppHost",
            targets: ["CommuteCodexIOSAppHost"]
        )
    ],
    targets: [
        .target(
            name: "CommuteCodexIOS"
        ),
        .executableTarget(
            name: "CommuteCodexIOSAppHost",
            dependencies: ["CommuteCodexIOS"]
        ),
        .testTarget(
            name: "CommuteCodexIOSTests",
            dependencies: ["CommuteCodexIOS"]
        )
    ]
)
