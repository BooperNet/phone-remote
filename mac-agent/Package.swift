// swift-tools-version: 6.0
import PackageDescription

var targets: [Target] = [
    // Pure logic, no AppKit/CoreGraphics: protocol, key map, session safety.
    // Builds and tests on Linux too (`swift test` there runs only AgentCoreTests).
    .target(name: "AgentCore"),
    .testTarget(name: "AgentCoreTests", dependencies: ["AgentCore"]),
]
#if os(macOS)
// The app needs AppKit, CoreGraphics and the Keychain, so it exists on macOS only.
targets.append(
    .executableTarget(
        name: "BooperRemote",
        dependencies: ["AgentCore"],
        linkerSettings: [.linkedFramework("AppKit"), .linkedFramework("ServiceManagement")]
    )
)
#endif

let package = Package(
    name: "BooperRemote",
    platforms: [.macOS(.v14)],
    targets: targets,
    swiftLanguageModes: [.v5]
)
