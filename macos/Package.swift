// swift-tools-version:5.9
import PackageDescription

// The shell of the Mac app: a window, a menu bar icon, and the starting and stopping of the server.
// It has no dependencies and builds with Apple's command-line tools; Xcode is not needed.
let package = Package(
  name: "flare0",
  platforms: [.macOS(.v14)],
  targets: [.executableTarget(name: "flare0", path: "Sources/flare0")]
)
