import AppKit
import ServiceManagement

// Whether flare0 opens when the Mac starts. This is the system's own switch for the app, the one
// shown in System Settings under Login Items, and only the app itself may flip it. The server
// offers it in Settings and at the end of the welcome by running this same program as
// `flare0 login-item status|on|off`, which answers "on" or "off".
enum LoginItem {
  static var on: Bool { SMAppService.mainApp.status == .enabled }

  static func set(_ wanted: Bool) throws {
    if wanted == on { return }
    if wanted { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
  }

  // True when this launch was the Mac starting up, not a person opening flare0.
  static var openedThisLaunch: Bool {
    let event = NSAppleEventManager.shared().currentAppleEvent
    return event?.eventID == kAEOpenApplication && event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
  }

  static func run(_ arguments: [String]) -> Int32 {
    guard arguments.count == 1, ["status", "on", "off"].contains(arguments[0]) else {
      FileHandle.standardError.write(Data("usage: flare0 login-item status|on|off\n".utf8))
      return 64
    }
    do {
      if arguments[0] != "status" { try set(arguments[0] == "on") }
    } catch {
      FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
      return 1
    }
    print(on ? "on" : "off")
    return 0
  }
}
