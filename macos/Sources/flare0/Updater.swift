import AppKit
import Sparkle

// Updates, by Sparkle: the app looks for a newer flare0 by itself, downloads it, checks it was
// signed with flare0's own key, and installs it when flare0 next quits. A copy built from source
// has no address to look at (build.sh leaves it out), so it never updates itself; it is updated
// by building again.
//
// A downloaded update can also be installed at once, with flare0 opening again afterwards: from
// the window "Check for Updates" shows, or, for someone using flare0 from their phone, with no
// window at all.
final class Updater: NSObject, SPUUpdaterDelegate {
  private var controller: SPUStandardUpdaterController?
  /// An update that is downloaded and checked, and the way to install it now and open flare0 again.
  private var ready: (version: String, install: () -> Void)?
  /// Someone away from this Mac asked for the update to be installed as soon as there is one.
  private var wanted = false
  /// What became of that: "found 1.2.3", "ready 1.2.3", "installing 1.2.3", "none" or "failed" and why.
  var onAnswer: ((String) -> Void)?
  /// flare0 is about to close for the update and open again, so nothing should stop to ask.
  var onRestart: (() -> Void)?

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

  /// Asked for on this Mac: Sparkle looks and shows what it finds. Once an update is downloaded
  /// Sparkle has nothing more to look for, so the offer to install it is made here.
  func check() {
    guard let ready else {
      controller?.checkForUpdates(nil)
      return
    }
    let alert = NSAlert()
    alert.messageText = "flare0 \(ready.version) is ready to install"
    alert.informativeText = "It has been downloaded. Installing it closes flare0 and opens it again. Otherwise it is installed when you next quit flare0."
    alert.addButton(withTitle: "Install and Restart")
    alert.addButton(withTitle: "Later")
    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn { ready.install() }
  }

  /// Asked for from a phone: install a newer flare0 with nothing to answer on this Mac's screen,
  /// and open again. The answer goes to `onAnswer`.
  func install() {
    guard let updater = controller?.updater else { return }
    if let ready {
      onAnswer?("installing \(ready.version)")
      ready.install()
      return
    }
    guard updater.automaticallyDownloadsUpdates else {
      onAnswer?("failed Updates are set to ask first on this Mac, so this one has to be installed there.")
      return
    }
    wanted = true
    // A look that is already under way answers when it ends.
    if !updater.sessionInProgress { updater.checkForUpdatesInBackground() }
  }

  /// Says again what is waiting, to a server that has only just started.
  func repeatAnswer() {
    if let ready { onAnswer?("ready \(ready.version)") }
  }

  // What the updater is doing, said where a run from a terminal can read it.
  func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
    print("Update found: \(item.displayVersionString)")
    if wanted { onAnswer?("found \(item.displayVersionString)") }
  }

  func updaterDidNotFindUpdate(_ updater: SPUUpdater) {
    print("No update: this is the newest flare0")
  }

  // The update is downloaded and checked. Taking charge of it here is what keeps the way to
  // install it at once; Sparkle still installs it by itself when flare0 quits.
  func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
    let version = item.displayVersionString
    print("Update \(version) is downloaded and will be installed when flare0 quits")
    ready = (version, immediateInstallHandler)
    if wanted {
      wanted = false
      print("Installing update \(version) now, as asked from a phone")
      onAnswer?("installing \(version)")
      immediateInstallHandler()
    } else {
      onAnswer?("ready \(version)")
    }
    return true
  }

  func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
    print("Closing to install the update; flare0 opens again when it is done")
    onRestart?()
  }

  // A look has ended. One asked for from a phone that led to no install is answered here.
  func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
    guard wanted else { return }
    wanted = false
    let problem = error as NSError?
    if problem?.domain == SUSparkleErrorDomain, problem?.code == Int(SUError.noUpdateError.rawValue) {
      onAnswer?("none")
    } else {
      onAnswer?("failed \(problem?.localizedDescription ?? "This update has to be installed on the Mac itself.")")
    }
  }

  func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
    print("Update stopped: \(error.localizedDescription)")
  }
}
