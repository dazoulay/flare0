import Foundation
import Sparkle

// Updates, by Sparkle: the app looks for a newer flare0 by itself, downloads it, checks it was
// signed with flare0's own key, and installs it. A copy built from source has no address to look
// at (build.sh leaves it out), so it never updates itself; it is updated by building again.
final class Updater {
  private let controller: SPUStandardUpdaterController?

  init() {
    let info = Bundle.main.infoDictionary ?? [:]
    let feed = info["SUFeedURL"] as? String ?? ""
    let key = info["SUPublicEDKey"] as? String ?? ""
    controller = feed.isEmpty || key.isEmpty ? nil : SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
    if let controller { print("Updates come from \(controller.updater.feedURL?.absoluteString ?? feed)") }
  }

  var available: Bool { controller != nil }

  func check() {
    controller?.checkForUpdates(nil)
  }
}
