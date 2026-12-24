// swift-tools-version:5.9
import PackageDescription

// The shell of the Mac app: a window, a menu bar icon, and the starting and stopping of the server.
// It builds with Apple's command-line tools; Xcode is not needed. Its one dependency is Sparkle,
// the updater, which is copied into the app by build.sh and found there when the app runs.
let package = Package(
  name: "flare0",
  platforms: [.macOS(.v14)],
  dependencies: [.package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.11.0")],
  targets: [
    .executableTarget(
      name: "flare0",
      dependencies: [.product(name: "Sparkle", package: "Sparkle")],
      path: "Sources/flare0",
      linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
    )
  ]
)
