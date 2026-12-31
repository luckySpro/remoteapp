import UIKit
import WebKit

/// Two pages in one window. `home` is the list of computers and comes with the app (mobile/). `remote` is the page that
/// the computer itself serves. This class only does what a page cannot: full screen, downloads, the step back.
final class MainController: UIViewController {
    private static let patience: TimeInterval = 15

    private let stage = UIView()
    private let toast = UILabel()
    private var home: Page!
    private var remote: Page!
    private lazy var downloads = Downloads { [weak self] in self?.say($0) }
    private let left = UIScreenEdgePanGestureRecognizer()
    private let right = UIScreenEdgePanGestureRecognizer()

    /// The computer whose page is loading or open, for example http://192.168.1.20:7544. Nil on the start page.
    private var origin: String?
    private var wanted: URL?
    private var loading = false
    private var mayRetry = false
    private var tooLong: Timer?
    private var again: Timer?
    private var hideToast: Timer?

    private var pictureOpen = false
    private var full = false
    private var wide = false
    private var wasUpright = false
    private var color = UIColor(named: "Launch")!
    private var keyboard: CGFloat = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = color
        view.addSubview(stage)
        home = Page(scripts: [homeScript()]) { configuration in
            configuration.setURLSchemeHandler(AppFiles(), forURLScheme: AppFiles.scheme)
            configuration.userContentController.add(Messages { [weak self] in self?.fromHome($0) }, name: "shell")
            #if DEBUG
            // The simulator has no camera. WebKit brings one for tests.
            if ProcessInfo.processInfo.environment["MOCK_CAMERA"] != nil {
                configuration.preferences.setValue(true, forKey: "mockCaptureDevicesEnabled")
            }
            #endif
        }
        remote = Page(scripts: [script("remote-shell")]) { configuration in
            configuration.userContentController.add(Messages { [weak self] in self?.fromRemote($0) }, name: "shell")
            configuration.userContentController.addScriptMessageHandler(Paste(), contentWorld: .page, name: "paste")
        }
        for page in [home!, remote!] {
            page.navigationDelegate = self
            page.uiDelegate = self
        }
        place(home)
        home.load(URLRequest(url: AppFiles.start))

        toast.font = .preferredFont(forTextStyle: .subheadline)
        toast.textColor = .white
        toast.backgroundColor = UIColor(white: 0.1, alpha: 0.92)
        toast.textAlignment = .center
        toast.numberOfLines = 0
        toast.layer.cornerRadius = 12
        toast.clipsToBounds = true
        toast.isHidden = true
        view.addSubview(toast)

        left.edges = .left
        right.edges = .right
        right.isEnabled = false
        for edge in [left, right] {
            edge.addTarget(self, action: #selector(swiped))
            view.addGestureRecognizer(edge)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardMoves), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    }

    private func script(_ name: String) -> String {
        try! String(contentsOf: Bundle.main.url(forResource: name, withExtension: "js")!, encoding: .utf8)
    }

    private func place(_ page: Page) {
        page.frame = stage.bounds
        page.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        stage.addSubview(page)
    }

    // MARK: - Going from one page to the other

    private func open(_ url: URL) {
        guard let next = originOf(url) else { return }
        stopTimers()
        log("open")
        origin = next
        wanted = url
        loading = true
        mayRetry = true
        tooLong = .scheduledTimer(withTimeInterval: MainController.patience, repeats: false) { [weak self] _ in self?.fail("timeout") }
        // Below the list until it arrives: a page outside the window counts as hidden and loads slowly.
        if remote.superview == nil {
            place(remote)
            stage.sendSubviewToBack(remote)
        }
        remote.load(URLRequest(url: url))
    }

    private func arrived() {
        stopTimers()
        loading = false
        log("opened")
        home.removeFromSuperview() // so the list knows that nobody sees it
        remote.becomeFirstResponder()
        tellHome("opened")
    }

    private func fail(_ reason: String) {
        log("failed: \(reason), progress \(remote.estimatedProgress), \(remote.url?.scheme ?? "no address")")
        let url = origin ?? ""
        showHome()
        tellHome("failed", ["url": url, "reason": reason])
    }

    /// A computer shows its picture to one device at a time, so leaving the page also lets go of the computer.
    private func showHome() {
        stopTimers()
        origin = nil
        loading = false
        pictureOpen = false
        setFull(false)
        remote.endEditing(true)
        remote.stopLoading()
        remote.load(URLRequest(url: URL(string: "about:blank")!))
        remote.removeFromSuperview()
        place(home)
        tellHome("shown")
        fit()
    }

    private func stopTimers() {
        tooLong?.invalidate()
        again?.invalidate()
    }

    /// Calls a function of window.raShell. JSON is also valid JavaScript.
    private func tellHome(_ function: String, _ value: Any? = nil) {
        let json = value.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }
        home.evaluateJavaScript("window.raShell?.\(function)(\(json.map { String(decoding: $0, as: UTF8.self) } ?? ""));0")
    }

    // MARK: - The step back

    @objc private func swiped(_ edge: UIScreenEdgePanGestureRecognizer) {
        if edge.state == .began { back() }
    }

    /// The page of a computer is on the screen.
    private var away: Bool { home.superview == nil }

    private func back() {
        let wasAway = away
        let wasFull = full
        (wasAway ? remote : home).evaluateJavaScript("Boolean(window.raShell?.back())") { [weak self] used, _ in
            guard let self, used as? Bool != true else { return }
            // Of two quick steps the first may have left full screen or the computer already.
            guard wasFull == self.full, wasAway == self.away else { return }
            if self.full { self.remote.evaluateJavaScript("document.exitFullscreen();0") }
            else if wasAway { self.showHome() }
        }
    }

    // MARK: - Screen

    private var isLandscape: Bool { view.bounds.width > view.bounds.height }
    private var onlyPicture: Bool { full || (pictureOpen && isLandscape) }

    override var prefersStatusBarHidden: Bool { onlyPicture }
    override var preferredStatusBarStyle: UIStatusBarStyle { isLight ? .darkContent : .lightContent }
    /// The remote screen reaches the edges. The first swipe there belongs to it, the second one to the phone.
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { onlyPicture ? [.top, .bottom] : [] }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        if full && wide { return .landscape }
        return traitCollection.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }

    private var isLight: Bool {
        var (red, green, blue): (CGFloat, CGFloat, CGFloat) = (0, 0, 0)
        color.getRed(&red, green: &green, blue: &blue, alpha: nil)
        return 0.299 * red + 0.587 * green + 0.114 * blue > 0.5
    }

    private func fit() {
        view.backgroundColor = full ? .black : color
        right.isEnabled = full // there the bar comes from the right
        UIApplication.shared.isIdleTimerDisabled = pictureOpen
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
        view.setNeedsLayout()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        var space = view.safeAreaInsets
        if onlyPicture {
            // Only the notch takes space. In landscape the system leaves as much on the other side, where nothing is.
            let side = view.window?.windowScene?.interfaceOrientation
            space.bottom = 0
            if side == .landscapeRight { space.right = 0 }
            if side == .landscapeLeft { space.left = 0 }
        }
        space.bottom = max(space.bottom, keyboard)
        stage.frame = view.bounds.inset(by: space)

        let room = CGSize(width: view.bounds.width - 72, height: .greatestFiniteMagnitude)
        let size = toast.sizeThatFits(room)
        toast.frame = CGRect(x: 0, y: 0, width: min(size.width, room.width) + 32, height: size.height + 20)
        toast.center = CGPoint(x: view.bounds.midX, y: stage.frame.maxY - 100)
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        view.setNeedsLayout()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: any UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: { _ in self.fit() })
    }

    /// The page gets smaller above the keyboard, like on Android, so it needs to know nothing about it.
    @objc private func keyboardMoves(_ note: Notification) {
        guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, let screen = view.window?.screen else { return }
        let frame = view.convert(end, from: screen.coordinateSpace)
        // A floating keyboard of an iPad lies on the page and leaves the space below free.
        let docked = !frame.isEmpty && frame.maxY >= view.bounds.maxY - 1
        keyboard = docked ? max(0, view.bounds.maxY - frame.minY) : 0
        view.setNeedsLayout()
        let time = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval ?? 0
        UIView.animate(withDuration: time) { self.view.layoutIfNeeded() }
    }

    private func setFull(_ on: Bool) {
        guard on != full else { return }
        full = on
        if !on {
            turn(wide: false)
            return fit()
        }
        wasUpright = !isLandscape
        fit()
        turnForPicture()
    }

    private func turnForPicture() {
        remote.evaluateJavaScript("Boolean(window.raShell?.wide())") { [weak self] wide, _ in
            guard let self, self.full, wide as? Bool == true else { return }
            self.turn(wide: true)
        }
    }

    /// A phone whose rotation is locked would never turn back by itself.
    private func turn(wide next: Bool) {
        guard next != wide else { return }
        wide = next
        setNeedsUpdateOfSupportedInterfaceOrientations()
        guard next || wasUpright else { return }
        view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: next ? .landscape : .portrait))
    }

    /// The system draws the clock over the color of the page.
    private func tint(_ css: Any?) {
        let numbers = (css as? String ?? "").split(whereSeparator: { !"0123456789.".contains($0) }).prefix(3).compactMap { Double($0) }
        guard numbers.count == 3 else { return }
        color = UIColor(red: numbers[0] / 255, green: numbers[1] / 255, blue: numbers[2] / 255, alpha: 1)
        fit()
    }

    private func say(_ text: String) {
        toast.text = text
        toast.isHidden = false
        view.setNeedsLayout()
        UIAccessibility.post(notification: .announcement, argument: text)
        hideToast?.invalidate()
        hideToast = .scheduledTimer(withTimeInterval: 3, repeats: false) { [weak self] _ in self?.toast.isHidden = true }
    }

    // MARK: - Messages of the pages

    /// What the start page saves. See Scripts/home-shell.js.
    private var kept: [String: String] {
        get { UserDefaults.standard.dictionary(forKey: "page") as? [String: String] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: "page") }
    }

    private func homeScript() -> String {
        let json = try! JSONSerialization.data(withJSONObject: kept)
        return script("home-shell").replacingOccurrences(of: "SAVED", with: String(decoding: json, as: UTF8.self))
    }

    private func fromHome(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "open":
            if let url = address(message["url"]) { open(url) }
        case "cancel":
            if loading { showHome() }
        case "network":
            tellHome("network", true) // Pages need no permission for the local network, see Apple's TN3179.
        case "theme":
            if !away { tint(message["color"]) }
        case "settings":
            UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
        case "browse":
            browse(address(message["url"]))
        case "keep":
            if let key = message["key"] as? String { kept[key] = message["value"] as? String }
        default:
            break
        }
    }

    /// Any page in `remote` can send these, so it holds only what a computer may do to the phone.
    private func fromRemote(_ message: [String: Any]) {
        guard let origin, !loading else { return }
        switch message["type"] as? String {
        case "page":
            pictureOpen = message["open"] as? Bool == true
            tint(message["color"])
            fit()
            tellHome("info", message.merging(["url": origin]) { $1 })
        case "full":
            setFull(message["on"] as? Bool == true)
        case "turn":
            if full { turnForPicture() }
        case "home":
            showHome()
        case "add":
            showHome()
            tellHome("add")
        case "copy":
            UIPasteboard.general.string = message["text"] as? String
        default:
            break
        }
    }

    private func address(_ value: Any?) -> URL? {
        (value as? String).flatMap { URL(string: $0) }
    }

    private func browse(_ url: URL?) {
        if let url, ["http", "https"].contains(url.scheme?.lowercased()) { UIApplication.shared.open(url) }
    }
}

/// Only in test builds: an error names the address, and that may sign somebody in.
private func log(_ text: @autoclosure () -> String) {
    #if DEBUG
    let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("log.txt")
    let line = Data("RemoteApp: \(Date()) \(text())\n".utf8)
    guard let handle = try? FileHandle(forWritingTo: file) else { return try! line.write(to: file) }
    handle.seekToEndOfFile()
    handle.write(line)
    #endif
}

/// Scheme, name and port the way pages write them, or nil for anything but http(s).
private func originOf(_ url: URL?) -> String? {
    guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
          let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
          let host = parts.percentEncodedHost?.lowercased(), !host.isEmpty else { return nil }
    let usual = scheme == "http" ? 80 : 443
    return "\(scheme)://\(host)" + (parts.port.map { $0 == usual ? "" : ":\($0)" } ?? "")
}

extension MainController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        // The start page never leads anywhere by itself.
        guard webView === remote else { return decisionHandler(url?.scheme == AppFiles.scheme ? .allow : .cancel) }
        if action.shouldPerformDownload {
            let own = origin.map { originOf(url) == $0 || url?.absoluteString.hasPrefix("blob:" + $0 + "/") == true } ?? false
            return decisionHandler(own ? .download : .cancel)
        }
        // Without a target the page asks for another window, see createWebViewWith.
        guard let frame = action.targetFrame, frame.isMainFrame, let next = originOf(url), next != origin else { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        if let url, url.fragment(percentEncoded: true)?.hasPrefix("skin=") == true {
            // The page switches to another computer it lists.
            tellHome("visited", url.absoluteString)
            open(url)
        } else {
            browse(url)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let file = !response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment")
        if webView === remote { log("answer \((response.response as? HTTPURLResponse)?.statusCode ?? 0)") }
        guard webView === remote, file else { return decisionHandler(.allow) }
        decisionHandler(originOf(response.response.url) == origin ? .download : .cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads.take(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        downloads.take(download)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard webView === remote else { return nil }
        if let origin, originOf(action.request.url) == origin { remote.load(action.request) }
        else { browse(action.request.url) }
        return nil
    }

    #if DEBUG
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        log("\(webView === home ? "home" : "remote") starts \(webView.url?.scheme ?? "")")
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        log("redirect")
    }
    #endif

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        log("\(webView === home ? "home" : "remote") commits \(webView.url?.scheme ?? "")")
        guard webView === remote, let origin, originOf(webView.url) == origin else { return }
        setFull(false) // a new page starts without it
        if loading { arrived() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === home, remote.url == nil, origin == nil {
            // Each page has a process of its own, and starting one takes time. Now nobody waits for it.
            remote.load(URLRequest(url: URL(string: "about:blank")!))
        }
        guard webView === remote, let origin, originOf(webView.url) == origin else { return }
        let page = Bundle.main.url(forResource: "remote", withExtension: "js", subdirectory: "app")!
        remote.evaluateJavaScript(try! String(contentsOf: page, encoding: .utf8))
        #if DEBUG
        if let test = ProcessInfo.processInfo.environment["REMOTE_SCRIPT"] { remote.evaluateJavaScript(test) }
        #endif
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        let error = error as NSError
        log("\(webView === home ? "home" : "remote") did not load: \(error)")
        // Later on, a page that cannot load again stays, and says itself that the computer is gone.
        guard webView === remote, loading, let origin, error.domain == NSURLErrorDomain, error.code != NSURLErrorCancelled else { return }
        if let failed = error.userInfo[NSURLErrorFailingURLErrorKey] as? URL, originOf(failed) != origin { return }
        switch error.code {
        case NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateHasUnknownRoot,
             NSURLErrorServerCertificateNotYetValid, NSURLErrorSecureConnectionFailed:
            fail("certificate")
        default:
            // A network that was only just allowed or found may need a moment.
            guard mayRetry else { return fail("unreachable") }
            mayRetry = false
            again = .scheduledTimer(withTimeInterval: 1, repeats: false) { [weak self] _ in
                if let self, let wanted = self.wanted { self.remote.load(URLRequest(url: wanted)) }
            }
        }
    }

    /// The system ends pages of apps that are not in front when it needs their memory.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        log("\(webView === home ? "home" : "remote") process ended")
        if webView === home {
            home.load(URLRequest(url: AppFiles.start))
        } else if loading, let wanted {
            // It never arrived. Its link may sign in, so the same one again, but only once.
            guard mayRetry else { return fail("unreachable") }
            open(wanted)
            mayRetry = false
        } else if let origin, let url = URL(string: origin + "/") {
            setFull(false)
            pictureOpen = false
            fit()
            open(url)
        }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        // The system has its own question about the camera.
        decisionHandler(webView === home && type == .camera ? .grant : .deny)
    }
}
