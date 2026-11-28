// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BooperRemote",
    platforms: [.macOS(.v14)],
    targets: [
        // Pure logic, no AppKit/CoreGraphics: protocol, key map, session safety.
        .target(name: "AgentCore"),
        .executableTarget(
            name: "BooperRemote",
            dependencies: ["AgentCore"],
            linkerSettings: [.linkedFramework("AppKit"), .linkedFramework("ServiceManagement")]
        ),
        .testTarget(name: "AgentCoreTests", dependencies: ["AgentCore"]),
    ],
    swiftLanguageModes: [.v5]
)
