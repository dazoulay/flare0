import Foundation
import Security

// The app's secrets in the macOS Keychain: a pasted API key or token, and the phone access
// password. The server never touches the Keychain itself. It runs this same program as
// `flare0 keychain get|set|delete <name>`, with the value on standard input or output, so the
// Keychain only ever answers to the app that put the secret there.
enum Keychain {
  static let service = "app.flare0"
  // What the server reads as "there is nothing under that name".
  static let nothing: Int32 = 44

  static func run(_ arguments: [String]) -> Int32 {
    guard arguments.count == 2 else { return usage() }
    let (action, name) = (arguments[0], arguments[1])
    switch action {
    case "get":
      guard let value = get(name) else { return nothing }
      FileHandle.standardOutput.write(value)
      return 0
    case "set":
      return report(set(name, FileHandle.standardInput.readDataToEndOfFile()))
    case "delete":
      let status = SecItemDelete(query(name) as CFDictionary)
      return report(status == errSecItemNotFound ? errSecSuccess : status)
    default:
      return usage()
    }
  }

  private static func query(_ name: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name]
  }

  private static func get(_ name: String) -> Data? {
    var found: CFTypeRef?
    let asking = query(name).merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
    let status = SecItemCopyMatching(asking as CFDictionary, &found)
    if status != errSecSuccess && status != errSecItemNotFound { _ = report(status) }
    return status == errSecSuccess ? found as? Data : nil
  }

  private static func set(_ name: String, _ value: Data) -> OSStatus {
    let status = SecItemUpdate(query(name) as CFDictionary, [kSecValueData as String: value] as CFDictionary)
    guard status == errSecItemNotFound else { return status }
    let adding = query(name).merging([kSecValueData as String: value, kSecAttrLabel as String: "flare0 (\(name))"]) { $1 }
    return SecItemAdd(adding as CFDictionary, nil)
  }

  private static func report(_ status: OSStatus) -> Int32 {
    if status == errSecSuccess { return 0 }
    let message = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
    FileHandle.standardError.write(Data("\(message)\n".utf8))
    return 1
  }

  private static func usage() -> Int32 {
    FileHandle.standardError.write(Data("usage: flare0 keychain get|set|delete <name>\n".utf8))
    return 2
  }
}
