import AppKit
import UserNotifications

// Notifications on the Mac itself, shown by macOS under flare0's name: Claude has a question, has
// finished, or has stopped with a problem, while the person is doing something else. The server
// decides what to say and whether they are switched on; this shows them, asks macOS for
// permission, and goes to the project when one is clicked. The server learns what macOS allows by
// running this same program as `flare0 notifications status`, which answers "yes", "no" or "ask".
final class Notices: NSObject, UNUserNotificationCenterDelegate {
  /// The place in flare0 a clicked notification was about, such as "/#project-…".
  var onOpen: ((String) -> Void)?

  // macOS knows notifications by the app they belong to. A copy run outside its app has none.
  private static var center: UNUserNotificationCenter? {
    Bundle.main.bundleIdentifier == nil ? nil : UNUserNotificationCenter.current()
  }

  override init() {
    super.init()
    Notices.center?.delegate = self
  }

  // macOS asks the person once, and remembers the answer.
  func allow() {
    Notices.center?.requestAuthorization(options: [.alert, .sound]) { _, _ in }
  }

  func show(title: String, body: String, place: String, tag: String, kind: String) {
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    content.userInfo = ["place": place, "kind": kind]
    // One for each project: a newer one takes the place of the one before.
    let request = UNNotificationRequest(identifier: tag.isEmpty ? UUID().uuidString : tag, content: content, trigger: nil)
    Notices.center?.add(request)
  }

  // Asked only while flare0 is the app in front, where the person can see for themselves. A test
  // is shown all the same, since it was asked for from flare0's own window.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    let test = notification.request.content.userInfo["kind"] as? String == "test"
    completionHandler(test ? [.banner, .sound] : [])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    let place = response.notification.request.content.userInfo["place"] as? String ?? ""
    DispatchQueue.main.async { [weak self] in
      self?.onOpen?(place)
      completionHandler()
    }
  }

  private final class Answer: @unchecked Sendable {
    var said = "ask"
  }

  static func run(_ arguments: [String]) -> Int32 {
    guard arguments == ["status"] else {
      FileHandle.standardError.write(Data("usage: flare0 notifications status\n".utf8))
      return 64
    }
    guard let center else {
      FileHandle.standardError.write(Data("flare0 is not running from its app\n".utf8))
      return 1
    }
    let answer = Answer()
    let done = DispatchSemaphore(value: 0)
    center.getNotificationSettings { settings in
      switch settings.authorizationStatus {
      case .authorized, .provisional: answer.said = "yes"
      case .denied: answer.said = "no"
      default: answer.said = "ask"
      }
      done.signal()
    }
    if done.wait(timeout: .now() + 10) == .timedOut { return 1 }
    print(answer.said)
    return 0
  }
}
