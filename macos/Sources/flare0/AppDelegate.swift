import AppKit
import ServiceManagement

// The life of the Mac app. Closing the window leaves flare0 running behind its menu bar icon, so
// a build carries on; Quit stops the server, after asking if Claude is still at work.
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
  private let server = Server()
  private let browser = Browser()
  private var statusItem: NSStatusItem?
  private let statusLine = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
  private var confirmedQuit = false
  private let updater = Updater()
  private let notices = Notices()
  private let atLogin = NSMenuItem(title: "Open at Login", action: #selector(toggleAtLogin), keyEquivalent: "")

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = mainMenu()
    statusItem = menuBarItem()
    server.onChange = { [weak self] state in self?.show(state) }
    server.onFront = { [weak self] in self?.browser.show() }
    server.canUpdate = updater.available
    server.onCheckUpdates = { [weak self] in self?.updater.check() }
    // From a phone the update is installed with nothing to answer here, and what becomes of it
    // is said back to the server for the phone to show.
    server.onInstallUpdate = { [weak self] in self?.updater.install() }
    server.onLookForUpdate = { [weak self] in self?.updater.look() }
    updater.onAnswer = { [weak self] answer in self?.server.tell("update \(answer)") }
    // Closing for an update was asked for already: it is not the moment to ask about quitting.
    updater.onRestart = { [weak self] in self?.confirmedQuit = true }
    server.onAllowNotices = { [weak self] in self?.notices.allow() }
    server.onNotify = { [weak self] message in
      self?.notices.show(title: message["title"] ?? "flare0", body: message["body"] ?? "", place: message["url"] ?? "", tag: message["tag"] ?? "", kind: message["kind"] ?? "")
    }
    // Clicking a notification opens the project it was about.
    notices.onOpen = { [weak self] place in self?.browser.go(to: place) }
    // Opened by the Mac starting up, flare0 stays out of the way behind its menu bar icon.
    if !LoginItem.openedThisLaunch { browser.show() }
    server.start()
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  // Clicking the Dock icon brings the window back.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    browser.show()
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard !confirmedQuit, case .running(let url) = server.state else { return .terminateNow }
    busyProjects(at: url) { [weak self] names in
      guard let self else { return }
      if names.isEmpty || self.agreesToStop(names) {
        self.confirmedQuit = true
        NSApp.reply(toApplicationShouldTerminate: true)
      } else {
        NSApp.reply(toApplicationShouldTerminate: false)
      }
    }
    return .terminateLater
  }

  func applicationWillTerminate(_ notification: Notification) {
    server.stop()
  }

  // MARK: State

  private func show(_ state: Server.State) {
    switch state {
    case .starting:
      statusLine.title = "Starting…"
      browser.showStarting()
    case .running(let url):
      statusLine.title = "flare0 is running"
      browser.open(url)
      updater.repeatAnswer()
    case .stopped(let detail):
      statusLine.title = "flare0 has stopped"
      browser.showStopped(detail)
      browser.show()
      let alert = NSAlert()
      alert.messageText = "flare0 has stopped"
      alert.informativeText = "Something went wrong and flare0 is no longer running. Your projects are safe.\n\n\(detail)"
      alert.addButton(withTitle: "Start Again")
      alert.addButton(withTitle: "Quit")
      if alert.runModal() == .alertFirstButtonReturn { server.start() } else { NSApp.terminate(nil) }
    }
  }

  // The names of projects Claude is working on right now, asked of the server.
  private func busyProjects(at url: URL, then: @escaping ([String]) -> Void) {
    var request = URLRequest(url: url.appendingPathComponent("api/projects"))
    request.timeoutInterval = 2
    URLSession.shared.dataTask(with: request) { data, _, _ in
      var names: [String] = []
      if let data, let list = Self.projects(in: data) {
        names = list.filter { $0["busy"] as? Bool == true }.compactMap { $0["name"] as? String }
      }
      DispatchQueue.main.async { then(names) }
    }.resume()
  }

  // The list comes either bare or under a "projects" key.
  private static func projects(in data: Data) -> [[String: Any]]? {
    let json = try? JSONSerialization.jsonObject(with: data)
    if let list = json as? [[String: Any]] { return list }
    return (json as? [String: Any])?["projects"] as? [[String: Any]]
  }

  private func agreesToStop(_ names: [String]) -> Bool {
    let alert = NSAlert()
    alert.messageText = names.count == 1 ? "Claude is still working on \(names[0])" : "Claude is still working on \(names.count) projects"
    alert.informativeText = "Quitting now stops that work. What is already saved is kept, and you can ask again next time."
    alert.addButton(withTitle: "Keep Running")
    alert.addButton(withTitle: "Quit Anyway")
    return alert.runModal() == .alertSecondButtonReturn
  }

  // MARK: Menus

  @objc private func openWindow() { browser.show() }
  @objc private func reload() { browser.reload() }
  @objc private func showLog() { NSWorkspace.shared.activateFileViewerSelecting([server.logFile]) }
  @objc private func checkForUpdates() { updater.check() }

  // Opening at login is the system's own switch for this app, the one shown in System Settings.
  @objc private func toggleAtLogin() {
    do {
      try LoginItem.set(!LoginItem.on)
    } catch {
      let alert = NSAlert()
      alert.messageText = "flare0 could not change whether it opens at login"
      alert.informativeText = "Move flare0 to the Applications folder and try again. (\(error.localizedDescription))"
      alert.runModal()
    }
    atLogin.state = LoginItem.on ? .on : .off
  }

  // The same switch is in Settings, so the tick is read again each time the menu opens.
  func menuWillOpen(_ menu: NSMenu) {
    atLogin.state = LoginItem.on ? .on : .off
  }

  private func menuBarItem() -> NSStatusItem {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    item.button?.image = NSImage(systemSymbolName: "cloud.fill", accessibilityDescription: "flare0")
    let menu = NSMenu()
    statusLine.isEnabled = false
    menu.addItem(statusLine)
    menu.addItem(.separator())
    menu.addItem(withTitle: "Open flare0", action: #selector(openWindow), keyEquivalent: "").target = self
    atLogin.target = self
    atLogin.state = LoginItem.on ? .on : .off
    menu.delegate = self
    menu.addItem(atLogin)
    if updater.available { menu.addItem(withTitle: "Check for Updates…", action: #selector(checkForUpdates), keyEquivalent: "").target = self }
    menu.addItem(.separator())
    menu.addItem(withTitle: "Quit flare0", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    item.menu = menu
    return item
  }

  // The standard menus, which are also what make copy, paste and undo work in the web view.
  private func mainMenu() -> NSMenu {
    let main = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      let holder = NSMenuItem()
      holder.submenu = menu
      main.addItem(holder)
      return menu
    }
    func item(_ title: String, _ action: Selector?, _ key: String = "", target: AnyObject? = nil, modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
      item.keyEquivalentModifierMask = modifiers
      item.target = target
      return item
    }

    _ = add("flare0", [
      item("About flare0", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
      updater.available ? item("Check for Updates…", #selector(checkForUpdates), target: self) : .separator(),
      .separator(),
      item("Hide flare0", #selector(NSApplication.hide(_:)), "h"),
      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", modifiers: [.command, .option]),
      item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
      .separator(),
      item("Quit flare0", #selector(NSApplication.terminate(_:)), "q"),
    ])
    _ = add("Edit", [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "z", modifiers: [.command, .shift]),
      .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    _ = add("View", [
      item("Reload", #selector(reload), "r", target: self),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", modifiers: [.command, .control]),
    ])
    NSApp.windowsMenu = add("Window", [
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Close", #selector(NSWindow.performClose(_:)), "w"),
      .separator(),
      item("flare0", #selector(openWindow), "0", target: self),
    ])
    _ = add("Help", [
      item("Show the Log in Finder", #selector(showLog), target: self),
    ])
    return main
  }
}
