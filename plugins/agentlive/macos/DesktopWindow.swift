import AppKit
import WebKit

@MainActor
final class DesktopWindow: NSWindow, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let origin: URL
    let page = WKWebView()
    private let spinner = NSProgressIndicator()
    private var replacements: [ObjectIdentifier: (staged: URL, destination: URL)] = [:]

    init(origin: URL) {
        self.origin = origin
        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1280, height: 800)
        let frame = NSRect(x: 0, y: 0, width: min(1160, screen.width * 0.94), height: min(790, screen.height * 0.89))
        super.init(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                   backing: .buffered, defer: false)
        title = "AgentLive"
        isReleasedWhenClosed = false
        isRestorable = false
        contentMinSize = NSSize(width: 660, height: 480)
        backgroundColor = NSColor(srgbRed: 1, green: 0.992, blue: 0.976, alpha: 1)
        center()
        setFrameAutosaveName("AgentLive")
        page.navigationDelegate = self
        page.uiDelegate = self
        page.allowsBackForwardNavigationGestures = true
        page.underPageBackgroundColor = backgroundColor
        contentView = page
        spinner.style = .spinning
        spinner.translatesAutoresizingMaskIntoConstraints = false
        page.addSubview(spinner)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: page.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: page.centerYAnchor)])
        spinner.startAnimation(nil)
    }

    func loadHome() {
        page.load(URLRequest(url: origin.appendingPathComponent("/")))
    }

    func installMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
            return menu
        }
        let app = submenu("AgentLive")
        app.addItem(withTitle: "关于 AgentLive", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 AgentLive", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 AgentLive", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let view = submenu("显示")
        view.addItem(withTitle: "后退", action: #selector(WKWebView.goBack(_:)), keyEquivalent: "[").target = page
        view.addItem(withTitle: "前进", action: #selector(WKWebView.goForward(_:)), keyEquivalent: "]").target = page
        view.addItem(.separator())
        view.addItem(withTitle: "放大", action: #selector(enlarge), keyEquivalent: "=")
        view.addItem(withTitle: "缩小", action: #selector(shrink), keyEquivalent: "-")
        view.addItem(withTitle: "实际大小", action: #selector(resetZoom), keyEquivalent: "0")
        let window = submenu("窗口")
        window.addItem(withTitle: "最小化", action: #selector(performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "关闭窗口", action: #selector(performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = window
        NSApp.mainMenu = bar
    }

    @objc private func enlarge() { page.pageZoom = min(2, page.pageZoom + 0.1) }
    @objc private func shrink() { page.pageZoom = max(0.6, page.pageZoom - 0.1) }
    @objc private func resetZoom() { page.pageZoom = 1 }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        let local = origin.absoluteString + "/"
        if action.shouldPerformDownload &&
            (url.absoluteString.hasPrefix(local) || url.absoluteString.hasPrefix("blob:" + local)) {
            return decisionHandler(.download)
        }
        // Only the SPA and its hash links can be top-level documents. Never hand links to a browser.
        guard url.absoluteString.hasPrefix(local), url.path == "/", url.query == nil else {
            return decisionHandler(.cancel)
        }
        if action.targetFrame == nil {
            webView.load(action.request)
            return decisionHandler(.cancel)
        }
        decisionHandler(action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimation(nil)
        spinner.removeFromSuperview()
        makeFirstResponder(page)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { warn("无法载入本机页面，请退出并重新打开 AgentLive。") }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let alert = NSAlert()
        alert.messageText = "窗口内容意外中断"
        alert.informativeText = "本机服务仍在运行。重新载入不会重复发送消息。"
        alert.addButton(withTitle: "重新载入")
        alert.beginSheetModal(for: self) { _ in webView.reload() }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        guard frame.isMainFrame else { return completionHandler(nil) }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: self) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping @MainActor (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(.cancel)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping @MainActor (URL?) -> Void) {
        if let http = response as? HTTPURLResponse, http.statusCode != 200 {
            completionHandler(nil)
            return warn("附件已不可用，未保存文件。")
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.isExtensionHidden = false
        panel.beginSheetModal(for: self) { [self] result in
            guard result == .OK, let url = panel.url else { return completionHandler(nil) }
            guard FileManager.default.fileExists(atPath: url.path) else { return completionHandler(url) }
            // WebKit needs a new path. Only replace a user-confirmed existing file after download succeeds.
            let temp = url.deletingLastPathComponent().appendingPathComponent(".AgentLive-\(UUID().uuidString).part")
            replacements[ObjectIdentifier(download)] = (temp, url)
            completionHandler(temp)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = replacements.removeValue(forKey: ObjectIdentifier(download)) else { return }
        do {
            _ = try FileManager.default.replaceItemAt(file.destination, withItemAt: file.staged)
        } catch {
            warn("无法替换原文件，请检查目标目录的权限。")
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        replacements.removeValue(forKey: ObjectIdentifier(download))
        if (error as NSError).code != NSURLErrorCancelled { warn("下载失败，请检查文件是否可用以及保存位置的权限。") }
    }

    private func warn(_ message: String) {
        let alert = NSAlert()
        alert.messageText = message
        alert.beginSheetModal(for: self)
    }
}
