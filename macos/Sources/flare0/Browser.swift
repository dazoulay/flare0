import AppKit
import UniformTypeIdentifiers
import WebKit

// The window: flare0's own interface in a web view. Pages of flare0 and the previews inside it
// stay here; everything else (a live app, a link in a reply, a Cloudflare page) opens in the
// person's browser, where they are signed in.
final class Browser: NSObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
  let window: NSWindow
  private let webView: WKWebView
  private var home: URL?

  override init() {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .default()
    webView = WKWebView(frame: .zero, configuration: configuration)
    webView.allowsBackForwardNavigationGestures = false
    if ProcessInfo.processInfo.environment["FLARE0_INSPECT"] == "1" { webView.isInspectable = true }

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "flare0"
    window.minSize = NSSize(width: 380, height: 560)
    window.isReleasedWhenClosed = false
    window.contentView = webView
    window.center()
    window.setFrameAutosaveName("flare0")
    super.init()
    webView.navigationDelegate = self
    webView.uiDelegate = self
    window.delegate = self
  }

  func show() {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  func showStarting() {
    home = nil
    message(title: "Starting flare0…", detail: "")
  }

  func showStopped(_ detail: String) {
    home = nil
    message(title: "flare0 has stopped", detail: detail)
  }

  func open(_ url: URL) {
    home = url
    webView.load(URLRequest(url: url))
  }

  // Goes to a place inside flare0, given as it is in an address: "/#project-…". The page is
  // already loaded, so only the part after the # changes.
  func go(to place: String) {
    show()
    guard let at = place.firstIndex(of: "#"), let data = try? JSONSerialization.data(withJSONObject: [String(place[at...])]), let list = String(data: data, encoding: .utf8) else { return }
    webView.evaluateJavaScript("location.hash = \(list)[0]")
  }

  func reload() {
    if let home, webView.url == nil { webView.load(URLRequest(url: home)) } else { webView.reload() }
  }

  // A plain page for the moments before the interface exists, in the system's light or dark.
  private func message(title: String, detail: String) {
    let escape = { (text: String) in text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;") }
    let page = """
      <!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
      <style>
        body { font: 15px -apple-system, sans-serif; display: grid; place-content: center; justify-items: center; gap: 12px; height: 100vh; margin: 0; padding: 0 32px; box-sizing: border-box; }
        h1 { font-size: 17px; font-weight: 600; margin: 0; }
        pre { font: 12px ui-monospace, monospace; opacity: .7; white-space: pre-wrap; max-width: 640px; margin: 0; }
      </style>
      <h1>\(escape(title))</h1><pre>\(escape(detail))</pre>
      """
    webView.loadHTMLString(page, baseURL: nil)
  }

  // flare0 itself, and the "look around" copy it can start beside itself, both on this Mac.
  private func isOurs(_ url: URL) -> Bool {
    if url.scheme == "about" { return true }
    return home != nil && url.scheme == "http" && ["127.0.0.1", "localhost"].contains(url.host ?? "")
  }

  // MARK: Navigation

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    // Previews run inside frames, at addresses of their own on this Mac.
    let inFrame = action.targetFrame.map { !$0.isMainFrame } ?? false
    if inFrame || isOurs(url) { return decisionHandler(.allow) }
    if ["http", "https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard let url = webView.url, url.scheme != "about" else { return }
    print("Showing \(url.absoluteString)")
    // With FLARE0_INSPECT=1, also say what the page drew, so a run from a terminal shows the
    // interface came up without anyone looking at the window.
    guard webView.isInspectable else { return }
    readPage(looksLeft: 40, last: "")
  }

  // The interface draws itself in steps after the page arrives, so keep looking for a while
  // and say what it reads each time that changes.
  private func readPage(looksLeft: Int, last: String) {
    guard looksLeft > 0 else { return }
    let drawn = "document.querySelector('#view')?.innerText.trim() ? document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160) : ''"
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
      self?.webView.evaluateJavaScript(drawn) { text, _ in
        let text = text as? String ?? ""
        if !text.isEmpty && text != last { print("The page reads: \(text)") }
        self?.readPage(looksLeft: looksLeft - 1, last: text.isEmpty ? last : text)
      }
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    print("Could not show the interface: \(error.localizedDescription)")
  }

  // A link that asks for a new tab or window goes to the browser.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url { NSWorkspace.shared.open(url) }
    return nil
  }

  // MARK: What a browser would otherwise provide

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.beginSheetModal(for: window) { response in completionHandler(response == .OK ? panel.urls : nil) }
  }

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { response in completionHandler(response == .alertFirstButtonReturn) }
  }

  func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let alert = NSAlert()
    alert.messageText = prompt
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = defaultText ?? ""
    alert.accessoryView = field
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { response in completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil) }
  }

  // If the web view's own process dies, the interface comes straight back.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if let home { webView.load(URLRequest(url: home)) }
  }
}
