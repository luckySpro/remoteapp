import AppKit
import UniformTypeIdentifiers
import WebKit

/// The RemoteApp window: the shared page `/host.html` of the local server, with the system's own window buttons on top.
@MainActor
final class HubWindow: NSWindow {
    static let titleBarHeight: CGFloat = 54

    func placeWindowButtons() {
        guard let titleBar = standardWindowButton(.closeButton)?.superview, let container = titleBar.superview else { return }
        if container.frame.height < Self.titleBarHeight {
            var frame = container.frame
            if container.superview?.isFlipped != true { frame.origin.y -= Self.titleBarHeight - frame.height }
            frame.size.height = Self.titleBarHeight
            container.frame = frame
            titleBar.frame = container.bounds
        }
        for (type, x) in zip([NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton], [18, 38, 58] as [CGFloat]) {
            guard let button = standardWindowButton(type) else { continue }
            button.setFrameOrigin(NSPoint(x: x, y: (Self.titleBarHeight - button.frame.height) / 2))
        }
    }

    override func layoutIfNeeded() {
        super.layoutIfNeeded()
        placeWindowButtons()
    }
}

@MainActor
final class MainWindowController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    private static let width: CGFloat = 540
    private static let minHeight: CGFloat = 420

    private(set) var window: HubWindow?
    private(set) var webView: WKWebView?
    private let pageURL: @MainActor () async -> URL?
    private let onAction: @MainActor (_ action: String, _ value: Any?) -> Void
    private var allowedOrigin: String?
    private var userResized = false

    init(
        pageURL: @escaping @MainActor () async -> URL?,
        onAction: @escaping @MainActor (_ action: String, _ value: Any?) -> Void
    ) {
        self.pageURL = pageURL
        self.onAction = onAction
    }

    func show(inFront: Bool = true) {
        if window == nil { makeWindow() }
        NSApp.setActivationPolicy(.regular)
        guard inFront else {
            window?.orderBack(nil)
            window?.placeWindowButtons()
            return
        }
        window?.makeKeyAndOrderFront(nil)
        window?.placeWindowButtons()
        NSApp.activate(ignoringOtherApps: true)
    }

    private func makeWindow() {
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "remoteapp")
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: Self.width, height: 600), configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.allowsMagnification = false

        let win = HubWindow(
            contentRect: web.frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false
        )
        win.title = "RemoteApp"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.titlebarSeparatorStyle = .none
        win.collectionBehavior.insert(.fullScreenNone)
        win.isReleasedWhenClosed = false
        win.contentView = web
        win.contentMinSize = NSSize(width: Self.width, height: Self.minHeight)
        win.contentMaxSize = NSSize(width: Self.width, height: 1400)
        win.delegate = self
        win.center()
        window = win
        webView = web
        userResized = false
        load()
    }

    private func load() {
        Task { [weak self] in
            guard let self, let url = await self.pageURL(), let web = self.webView else { return }
            self.allowedOrigin = Self.origin(of: url)
            web.load(URLRequest(url: url))
        }
    }

    private static func origin(of url: URL) -> String {
        "\(url.scheme ?? "")://\(url.host ?? ""):\(url.port ?? 0)"
    }

    // MARK: Page

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        let value = body["value"]
        switch action {
        case "height":
            if let height = value as? Double { fitHeight(CGFloat(height)) }
        case "skin":
            if let hex = (value as? [String: Any])?["color"] as? String, let color = Self.color(hex) {
                window?.backgroundColor = color
            }
        case "drag":
            startDrag()
        case "zoom":
            window?.performZoom(nil)
        default:
            onAction(action, value)
        }
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        let url = action.request.url
        decisionHandler(url.map(Self.origin(of:)) == allowedOrigin ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load()
    }

    /// A file field of the page, such as the one for the picture of the privacy screen.
    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor ([URL]?) -> Void
    ) {
        guard let window else { return completionHandler(nil) }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    static func color(_ hex: String) -> NSColor? {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
        return NSColor(
            srgbRed: CGFloat(value >> 16) / 255, green: CGFloat(value >> 8 & 255) / 255,
            blue: CGFloat(value & 255) / 255, alpha: 1
        )
    }

    private func startDrag() {
        guard let window, NSEvent.pressedMouseButtons & 1 == 1 else { return }
        let current = NSApp.currentEvent
        let event = current?.type == .leftMouseDown || current?.type == .leftMouseDragged ? current : NSEvent.mouseEvent(
            with: .leftMouseDown, location: window.mouseLocationOutsideOfEventStream, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
            context: nil, eventNumber: 0, clickCount: 1, pressure: 1
        )
        if let event { window.performDrag(with: event) }
    }

    private func fitHeight(_ wanted: CGFloat) {
        guard let window else { return }
        let limit = (window.screen?.visibleFrame.height ?? 800) - 40
        let height = min(max(wanted, Self.minHeight), min(limit, 860))
        let current = window.contentRect(forFrameRect: window.frame).height
        guard abs(height - current) >= 2, !(userResized && height < current) else { return }
        var frame = window.frame
        let next = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: frame.width, height: height)).height
        frame.origin.y = frame.maxY - next
        frame.size.height = next
        if let visible = window.screen?.visibleFrame, frame.minY < visible.minY { frame.origin.y = visible.minY }
        window.setFrame(frame, display: true, animate: false)
    }

    // MARK: Window

    func windowDidResize(_ notification: Notification) { window?.placeWindowButtons() }
    func windowWillStartLiveResize(_ notification: Notification) { userResized = true }
    func windowDidBecomeKey(_ notification: Notification) { window?.placeWindowButtons() }

    func windowWillClose(_ notification: Notification) {
        // The page only exists while the window is open, so an idle host stays small.
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "remoteapp")
        webView?.stopLoading()
        webView = nil
        let closing = window
        window = nil
        DispatchQueue.main.async {
            closing?.contentView = nil
            let others = NSApp.windows.contains { $0 !== closing && $0.isVisible && $0.canBecomeMain && !($0 is NSPanel) }
            if !others { NSApp.setActivationPolicy(.accessory) }
        }
    }
}
