// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "BclMobileOverlay",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "BclMobileOverlay",
            targets: ["BetterCrewlinkNativeServicePlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.5.0"),
        .package(url: "https://github.com/stasel/WebRTC.git", exact: "158.0.0")
    ],
    targets: [
        .target(
            name: "BetterCrewlinkNativeServicePlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "WebRTC", package: "WebRTC")
            ],
            path: "ios/Sources/BetterCrewlinkNativeServicePlugin"),
        .testTarget(
            name: "BetterCrewlinkNativeServicePluginTests",
            dependencies: ["BetterCrewlinkNativeServicePlugin"],
            path: "ios/Tests/BetterCrewlinkNativeServicePluginTests")
    ]
)
