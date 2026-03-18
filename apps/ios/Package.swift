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
        )
    ],
    targets: [
        .target(
            name: "CommuteCodexIOS"
        ),
        .testTarget(
            name: "CommuteCodexIOSTests",
            dependencies: ["CommuteCodexIOS"]
        )
    ]
)
