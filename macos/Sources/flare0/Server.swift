import Foundation

// The flare0 server, run with the Node that ships inside the app. The shell starts it, learns its
// address, and stops it on quit. The server also stops by itself if the shell disappears, because
// it watches the pipe the shell holds open to it.
final class Server {
  enum State: Equatable {
    case starting
    case running(URL)
    case stopped(String)
  }

  // The port the app asks for first, so the interface keeps one address, and with it what the
  // web view remembers for that address, from one launch to the next.
  static let preferredPort: UInt16 = 8789

  private(set) var state: State = .starting
  var onChange: ((State) -> Void)?
  /// The server asks for the window when a step the person did in their browser is over.
  var onFront: (() -> Void)?
  /// Whether this copy can update itself, which the server is told so it can offer to look.
  var canUpdate = false
  /// Settings has a button that asks for a look for a newer flare0.
  var onCheckUpdates: (() -> Void)?
  /// Someone using flare0 from their phone asked for the newer flare0 to be installed from there.
  var onInstallUpdate: (() -> Void)?
  /// The same person asked only whether there is a newer flare0.
  var onLookForUpdate: (() -> Void)?
  /// The server has something to tell the person: a title, what to say, and where it leads.
  var onNotify: (([String: String]) -> Void)?
  /// Notifications on this Mac were switched on in Settings, so macOS is asked to allow them.
  var onAllowNotices: (() -> Void)?

  private var process: Process?
  private var input: Pipe?
  private var output = ""
  private var unread = "" // what the server wrote since its last whole line
  private var stopping = false
  private let log: FileHandle?

  let dataDirectory: URL
  let logFile: URL

  init() {
    let files = FileManager.default
    let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    dataDirectory = support.appendingPathComponent("flare0", isDirectory: true)
    let logs = files.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("Logs/flare0", isDirectory: true)
    try? files.createDirectory(at: logs, withIntermediateDirectories: true)
    logFile = logs.appendingPathComponent("server.log")
    // One launch per file: the last one is what explains a failure.
    files.createFile(atPath: logFile.path, contents: nil)
    log = try? FileHandle(forWritingTo: logFile)
  }

  func start() {
    stopping = false
    output = ""
    set(.starting)
    guard let resources = Bundle.main.resourceURL else { return set(.stopped("The app's files could not be found.")) }
    let node = resources.appendingPathComponent("node/bin/node")
    let script = resources.appendingPathComponent("server/bin/flare0.js")
    guard FileManager.default.isExecutableFile(atPath: node.path), FileManager.default.fileExists(atPath: script.path) else {
      return set(.stopped("This copy of flare0 is incomplete. Download it again from flare0.app."))
    }

    let port = Server.freePort(preferring: Server.preferredPort)
    let process = Process()
    process.executableURL = node
    process.arguments = ["--disable-warning=ExperimentalWarning", script.path]
    process.environment = environment(resources: resources, port: port)
    process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser

    let input = Pipe()
    let output = Pipe()
    process.standardInput = input
    process.standardOutput = output
    process.standardError = output
    output.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      guard !data.isEmpty else { return }
      DispatchQueue.main.async { self?.read(data, port: port) }
    }
    process.terminationHandler = { [weak self] finished in
      output.fileHandleForReading.readabilityHandler = nil
      DispatchQueue.main.async { self?.ended(finished) }
    }

    do {
      // A server that has just gone must not take the app with it when something is said to it.
      _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
      try process.run()
      self.process = process
      self.input = input
    } catch {
      set(.stopped("flare0 could not start: \(error.localizedDescription)"))
    }
  }

  func stop() {
    stopping = true
    guard let process, process.isRunning else { return }
    process.terminate()
    // Previews are stopped by the server on its way out; give it a moment, then insist.
    let deadline = Date().addingTimeInterval(3)
    while process.isRunning && Date() < deadline { usleep(50_000) }
    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
  }

  /// Says one line to the server, which reads what the shell writes to it.
  func tell(_ line: String) {
    guard let process, process.isRunning, let handle = input?.fileHandleForWriting else { return }
    try? handle.write(contentsOf: Data((line.replacingOccurrences(of: "\n", with: " ") + "\n").utf8))
  }

  // The last lines the server wrote, for showing when it stops unexpectedly.
  func recentOutput(lines: Int = 12) -> String {
    output.split(separator: "\n").suffix(lines).joined(separator: "\n")
  }

  private func set(_ next: State) {
    state = next
    onChange?(next)
  }

  private func read(_ data: Data, port: UInt16) {
    log?.write(data)
    output += String(decoding: data, as: UTF8.self)
    if output.count > 20_000 { output = String(output.suffix(10_000)) }
    let said = String(decoding: data, as: UTF8.self)
    if said.contains("flare0: bring the window forward") { onFront?() }
    if said.contains("flare0: check for updates") { onCheckUpdates?() }
    if said.contains("flare0: install the update") { onInstallUpdate?() }
    if said.contains("flare0: look for an update") { onLookForUpdate?() }
    // A notification comes as one line, which may arrive in pieces.
    unread += said
    var lines = unread.components(separatedBy: "\n")
    unread = lines.removeLast()
    if unread.count > 100_000 { unread = "" }
    for line in lines {
      if line == "flare0: allow notifications" { onAllowNotices?() }
      guard line.hasPrefix("flare0: notify "), let data = Data(base64Encoded: String(line.dropFirst("flare0: notify ".count))) else { continue }
      if let message = try? JSONSerialization.jsonObject(with: data) as? [String: String] { onNotify?(message) }
    }
    if state == .starting, output.contains("flare0 is running at"), let url = URL(string: "http://127.0.0.1:\(port)/") {
      set(.running(url))
    }
  }

  private func ended(_ finished: Process) {
    process = nil
    input = nil
    if stopping { return }
    let detail = recentOutput()
    set(.stopped(detail.isEmpty ? "flare0 stopped unexpectedly (code \(finished.terminationStatus))." : detail))
  }

  // An app opened from Finder is given almost no PATH. The tools that ship inside the app come
  // first, so the server never depends on what happens to be installed: git, the GitHub CLI and
  // cloudflared from tools/bin, Wrangler by name. Claude Code is the one thing fetched, and
  // ~/.local/bin is where Anthropic's installer puts it. Nothing else of the Mac's is needed, but
  // the system's own folders stay for the ordinary commands tools call on.
  private func environment(resources: URL, port: UInt16) -> [String: String] {
    var env = ProcessInfo.processInfo.environment
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let tools = resources.appendingPathComponent("tools")
    let places = [tools.appendingPathComponent("bin").path, resources.appendingPathComponent("node/bin").path, "\(home)/.local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    env["PATH"] = places.joined(separator: ":")
    env["FLARE0_WRANGLER"] = tools.appendingPathComponent("wrangler/node_modules/wrangler/bin/wrangler.js").path
    // The engineering skills that go with every turn Claude takes.
    env["FLARE0_SKILLS"] = resources.appendingPathComponent("skills").path
    // Secrets are kept by this program itself, asked for as `flare0 keychain …`.
    env["FLARE0_KEYCHAIN"] = Bundle.main.executablePath
    // And so is whether it opens when the Mac starts, asked for as `flare0 login-item …`.
    env["FLARE0_APP"] = Bundle.main.executablePath
    env["HOST"] = "127.0.0.1"
    env["PORT"] = String(port)
    env["FLARE0_SHELL"] = "1"
    env["FLARE0_UPDATES"] = canUpdate ? "1" : nil
    env["FLARE0_DATA_DIR"] = dataDirectory.path
    // Phone access is switched on from the app, never inherited from whatever started it.
    for name in ["FLARE0_PASSWORD", "FLARE0_USER", "FLARE0_NO_PASSWORD", "FLARE0_TUNNEL", "FLARE0_TUNNEL_NAME", "FLARE0_TERMINAL"] { env[name] = nil }
    return env
  }

  // The preferred port when nothing else has it, otherwise one the system picks.
  static func freePort(preferring preferred: UInt16) -> UInt16 {
    bind(port: preferred) ?? bind(port: 0) ?? preferred
  }

  private static func bind(port: UInt16) -> UInt16? {
    let descriptor = socket(AF_INET, SOCK_STREAM, 0)
    guard descriptor >= 0 else { return nil }
    defer { close(descriptor) }
    // As Node asks for it, so a port the last launch has only just let go of counts as free.
    var reuse: Int32 = 1
    setsockopt(descriptor, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(descriptor, $0, length) }
    }
    guard bound == 0 else { return nil }
    let named = withUnsafeMutablePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(descriptor, $0, &length) }
    }
    return named == 0 ? UInt16(bigEndian: address.sin_port) : nil
  }
}
