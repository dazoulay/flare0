import Foundation
import Sparkle

// Updates, by Sparkle: the app looks for a newer flare0 by itself, downloads it, checks it was
// signed with flare0's own key, and installs it when flare0 next quits. A copy built from source
// has no address to look at (build.sh leaves it out), so it never updates itself; it is updated
// by building again.
final class Updater: NSObject, SPUUpdaterDelegate {
  private var controller: SPUStandardUpdaterController?

  override init() {
    super.init()
    let info = Bundle.main.infoDictionary ?? [:]
    let feed = info["SUFeedURL"] as? String ?? ""
    let key = info["SUPublicEDKey"] as? String ?? ""
    guard !feed.isEmpty, !key.isEmpty else { return }
    controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
    print("Updates come from \(feed)")
    // For trying an update without waiting a day for the next look.
    if ProcessInfo.processInfo.environment["FLARE0_CHECK_UPDATES"] == "1" { controller?.updater.checkForUpdatesInBackground() }
  }

  var available: Bool { controller != nil }

  func check() {
    controller?.checkForUpdates(nil)
  }

  // What the updater is doing, said where a run from a terminal can read it.
  func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
    print("Update found: \(item.displayVersionString)")
  }

  func updaterDidNotFindUpdate(_ updater: SPUUpdater) {
    print("No update: this is the newest flare0")
  }

  func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
    print("Update \(item.displayVersionString) is downloaded and will be installed when flare0 quits")
    return false
  }

  func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
    print("Update stopped: \(error.localizedDescription)")
  }
}
