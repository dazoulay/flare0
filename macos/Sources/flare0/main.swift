import AppKit

// Run as `flare0 keychain …`, this is the server asking for one of the app's secrets, not the app
// being opened: answer and leave.
if CommandLine.arguments.count > 1, CommandLine.arguments[1] == "keychain" {
  exit(Keychain.run(Array(CommandLine.arguments.dropFirst(2))))
}

// Run as `flare0 login-item …`, it is the server asking whether flare0 opens when the Mac starts.
if CommandLine.arguments.count > 1, CommandLine.arguments[1] == "login-item" {
  exit(LoginItem.run(Array(CommandLine.arguments.dropFirst(2))))
}

// Run as `flare0 notifications status`, it is the server asking whether macOS lets flare0 show
// notifications.
if CommandLine.arguments.count > 1, CommandLine.arguments[1] == "notifications" {
  exit(Notices.run(Array(CommandLine.arguments.dropFirst(2))))
}

// What the shell prints is read a line at a time, whether by a person or by a file.
setvbuf(stdout, nil, _IOLBF, 0)

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
