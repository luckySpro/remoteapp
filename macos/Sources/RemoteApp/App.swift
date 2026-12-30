import AppKit
import Carbon
import Network

@main
@MainActor
enum RemoteAppApp {
    static func main() {
        if CommandLine.arguments.contains(UnlockHelper.argument) {
            PrivilegedInputDaemon.run(socketPath: UnlockHelper.socketPath)
        }
        if CommandLine.arguments.contains("--daemon") {
            // How versions up to 0.3.2 registered it. Kept until the user installs the new helper.
            PrivilegedInputDaemon.run(socketPath: UnlockHelper.oldSocketPath)
        }
        if RemoteAppCLI.shouldHandle(CommandLine.arguments) {
            RemoteAppCLI.run(CommandLine.arguments)
        }
        if CommandLine.arguments.count == 1 {
            RemoteAppCLI.activateExistingIfRunning()
        }
        PlatformStatusCache.shared.invalidate()
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(delegate) { app.run() }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let host = HostController()
    private let updater: AppUpdater
    var statusItem: NSStatusItem!

    init(updater: AppUpdater? = nil) {
        self.updater = updater ?? .shared
        super.init()
    }
    private var server: HostHTTPServer!
    private var startupError: String?
    var mainWindow: MainWindowController?

    static func makeMainMenu(target: AnyObject? = nil) -> NSMenu {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        let quitItem = NSMenuItem(
            title: AppLanguage.t("menu.quit"),
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        quitItem.keyEquivalentModifierMask = .command
        quitItem.target = target ?? NSApplication.shared
        appMenu.addItem(quitItem)
        appMenuItem.submenu = appMenu
        return mainMenu
    }

    static func installMainMenu(on app: NSApplication, target: AnyObject? = nil) {
        app.mainMenu = makeMainMenu(target: target ?? app)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        HostPreferences.applyLanguage()
        Self.installMainMenu(on: NSApp)
        let serverPort: UInt16 = TSAccess.localPort
        let localKeyURL: URL? = LocalKeyStore.defaultURL
        let headlessLaunch = CommandLine.arguments.contains("--headless")
        let loginLaunch = headlessLaunch || NSAppleEventManager.shared().currentAppleEvent?
            .paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == AEKeyword(keyAELaunchedAsLogInItem)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = Self.makeStatusBarIcon()
        statusItem.button?.toolTip = "RemoteApp"
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu

        let resources = Bundle.main.resourceURL!.appendingPathComponent("Web")
        let transfer = host.transfer
        server = HostHTTPServer(
            webRoot: resources,
            port: serverPort,
            handler: { [host] request in
                await host.handle(request)
            },
            createUpload: { filename, destination, relativePath, transferId, isDirectory, destinationPath in
                try await HTTPFileIO.run {
                    try transfer.createUploadFileWithLease(
                        filename: filename,
                        destination: destination,
                        relativePath: relativePath,
                        transferId: transferId,
                        isDirectory: isDirectory,
                        destinationPath: destinationPath
                    )
                }
            },
            downloadLookup: { [host] token in
                await MainActor.run {
                    guard let entry = host.transfer.download(for: token) else { return nil }
                    return (entry.url, entry.name)
                }
            },
            localKeyURL: localKeyURL,
            access: host.directConfig
        )
        host.onDirectConfigChanged = { [server] config, done in
            guard let server else { done(nil); return }
            Task {
                do {
                    try await server.configureDirect(config)
                    await MainActor.run { done(nil) }
                } catch {
                    await MainActor.run { done(error) }
                }
            }
        }
        Task {
            do { try await server.run() }
            catch {
                startupError = error.localizedDescription
                NSLog("RemoteApp HTTP: %@", error.localizedDescription)
            }
        }
        // An update that installed itself while the Mac was idle opens the window again behind whatever is on the screen.
        if !loginLaunch { showMainWindow(inFront: Self.idleTime() < Self.awayAfter) }
        LoginItemService.configureIfNeeded {}
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.server.waitUntilListening()
                if self.host.directConfig.enabled {
                    self.host.updateDirect(enabled: true) { result in
                        if case .failure(let error) = result {
                            NSLog("RemoteApp Direct Network: %@", error.localizedDescription)
                        }
                    }
                }
                Task { [weak self] in
                    guard let self else { return }
                    do { try await self.host.displays.restoreVirtual() }
                    catch { self.host.displayError = error.localizedDescription }
                }
                self.updater.startAutomaticChecks()
                PluginManager.shared.startEnabled()
                self.startAutomaticInstalls()
                self.startTailnetObservers()
                await self.connectTailnet()
            } catch {
                self.startupError = error.localizedDescription
            }
        }
    }

    private var logTailnetErrors = false
    private lazy var tailnetRecovery = TailnetRecoveryController(
        sync: { [weak self] in
            guard let self else { return true }
            return await self.executeTailnetSync(logErrors: self.logTailnetErrors)
        }
    )
    private var wakeObserver: NSObjectProtocol?
    private var pathMonitor: NWPathMonitor?
    private let pathMonitorQueue = DispatchQueue(label: "com.mjgroup.remoteapp.path-monitor", qos: .utility)
    private var lastNetworkPathStatus: NWPath.Status?

    private func startTailnetObservers() {
        if wakeObserver == nil {
            wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.didWakeNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.tailnetRecovery.handleWake()
                }
            }
        }
        if pathMonitor == nil {
            let monitor = NWPathMonitor()
            monitor.pathUpdateHandler = { [weak self] path in
                let status = path.status
                DispatchQueue.main.async {
                    guard let self else { return }
                    let hadInitialSnapshot = self.lastNetworkPathStatus != nil
                    self.lastNetworkPathStatus = status
                    if hadInitialSnapshot && status == .satisfied {
                        self.tailnetRecovery.handleNetworkSatisfied(isConnected: self.isTailnetOnline)
                    }
                }
            }
            monitor.start(queue: pathMonitorQueue)
            pathMonitor = monitor
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let server {
            LocalKeyStore.remove(at: LocalKeyStore.defaultURL, matching: server.localKey)
        }
        tailnetRecovery.stop()
        pathMonitor?.cancel()
        pathMonitor = nil
        if let wakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver)
            self.wakeObserver = nil
        }
    }

    private func connectTailnet() async {
        host.peersReader = {
            try await withCheckedThrowingContinuation { cont in TSAccess.peers { cont.resume(with: $0) } }
        }
        await syncTailnetStatus(logErrors: true)
    }

    private func syncTailnetStatus(logErrors: Bool = false) async {
        if logErrors { logTailnetErrors = true }
        await tailnetRecovery.performSync()
    }

    private var isTailnetOnline: Bool { host.access?.online == true }

    private func executeTailnetSync(logErrors: Bool) async -> Bool {
        let wasConnected = isTailnetOnline
        do {
            let access = try await TSAccess.connectWithGrace(wasConnected: wasConnected)
            guard !Task.isCancelled else { return isTailnetOnline }
            await server.setRemoteURL(access.url)
            host.access = access
            host.networkError = access.online ? nil : TSAccess.AccessError.reconnecting.errorDescription
        } catch is CancellationError {
            return isTailnetOnline
        } catch {
            guard !Task.isCancelled else { return isTailnetOnline }
            if TSAccess.preservesRemoteOriginOnError(error) {
                await server.markRemoteUnavailable()
            } else {
                await server.setRemoteURL(nil)
            }
            host.access = nil
            host.networkError = error.localizedDescription
            if logErrors {
                NSLog("RemoteApp Tailscale: %@", error.localizedDescription)
            }
        }
        return isTailnetOnline
    }

    /// The computers added in the window, as saved. Opening the menu searches for nothing.
    private func makePeerItems() -> [NSMenuItem] {
        HostPreferences.controls.map { saved in
            let title = host.media.isControlled(by: saved.id)
                ? AppLanguage.t("menu.controlling", ["name": saved.name]) : saved.name
            let item = NSMenuItem(title: title, action: #selector(openDesktop(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = saved
            return item
        }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let title = startupError ?? (host.access == nil
            ? AppLanguage.t("menu.local")
            : AppLanguage.t("menu.connected", ["count": "\(host.media.sessionCount)"]))
        menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        let computers = makePeerItems()
        for item in computers {
            menu.addItem(item)
        }
        if !computers.isEmpty { menu.addItem(.separator()) }
        menu.addItem(withTitle: AppLanguage.t("menu.open"), action: #selector(openMainWindow), keyEquivalent: ",").target = self
        if host.networkError != nil {
            menu.addItem(withTitle: AppLanguage.t("menu.connectTailscale"), action: #selector(connectAgain), keyEquivalent: "").target = self
        }
        let updateTitle: String?
        switch updater.state {
        case .available(let release):
            updateTitle = AppLanguage.t("menu.updateAvailable", ["version": release.version])
        case .downloading(let version, let progress):
            updateTitle = AppLanguage.t("update.downloading", ["version": version, "pct": "\(Int(progress * 100))"])
        case .verifying:
            updateTitle = AppLanguage.t("update.verifying")
        case .installing:
            updateTitle = AppLanguage.t("update.installing")
        case .idle, .checking, .error:
            updateTitle = nil
        }
        if let updateTitle {
            menu.addItem(withTitle: updateTitle, action: #selector(checkForUpdates), keyEquivalent: "").target = self
        }
        menu.addItem(.separator())
        menu.addItem(withTitle: AppLanguage.t("menu.trayQuit"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    }

    @objc private func checkForUpdates() {
        showMainWindow()
        switch updater.state {
        case .available(let release):
            updater.presentAvailableUpdate(release)
        case .idle, .error:
            updater.checkForUpdates(manual: true)
        case .checking, .downloading, .verifying, .installing:
            break
        }
    }

    @objc private func openDesktop(_ sender: NSMenuItem) {
        guard let saved = sender.representedObject as? ControlledComputer else { return }
        openSaved(saved)
    }

    /// A computer found in Tailscale is checked there first. One added by its address is opened as it is.
    private func openSaved(_ saved: ControlledComputer) {
        if !saved.id.isEmpty {
            openPeer(id: saved.id, fallbackTitle: saved.name, fragment: URLComponents(string: saved.url)?.percentEncodedFragment)
        } else if let url = URL(string: saved.url), url.scheme == "https" || url.scheme == "http" {
            openViewerURL(url, peerName: saved.name) { _ in }
        }
    }

    nonisolated static let chromiumAppModeBundleIDs: [String] = [
        "com.google.Chrome",
        "com.google.Chrome.beta",
        "com.google.Chrome.dev",
        "com.google.Chrome.canary",
        "com.microsoft.edgemac",
        "com.microsoft.edgemac.Beta",
        "com.microsoft.edgemac.Dev",
        "com.microsoft.edgemac.Canary",
        "com.brave.Browser",
        "com.brave.Browser.beta",
        "com.brave.Browser.nightly",
        "org.chromium.Chromium",
        "net.imput.helium",
        "com.vivaldi.Vivaldi",
        "com.vivaldi.Vivaldi.snapshot"
    ]

    nonisolated static func isRecognizedChromiumAppModeBundleID(_ bundleID: String) -> Bool {
        let lower = bundleID.lowercased()
        return chromiumAppModeBundleIDs.contains { $0.lowercased() == lower }
    }

    nonisolated static func resolveViewerAppModeTarget(
        for url: URL,
        appURLForBundleID: (String) -> URL? = { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) },
        defaultAppURL: (URL) -> URL? = { NSWorkspace.shared.urlForApplication(toOpen: $0) },
        bundleIDForAppURL: (URL) -> String? = { Bundle(url: $0)?.bundleIdentifier }
    ) -> (appURL: URL, bundleID: String)? {
        if let appURL = defaultAppURL(url),
           let bundleID = bundleIDForAppURL(appURL),
           isRecognizedChromiumAppModeBundleID(bundleID) {
            return (appURL, bundleID)
        }
        for candidateID in chromiumAppModeBundleIDs {
            if let appURL = appURLForBundleID(candidateID),
               let resolvedID = bundleIDForAppURL(appURL),
               isRecognizedChromiumAppModeBundleID(resolvedID) {
                return (appURL, resolvedID)
            }
        }
        return nil
    }

    private static let windowMenuTitles = [
        "Window", "窗口", "視窗", "ウィンドウ", "윈도우",
        "Fenster", "Fenêtre", "Ventana", "Finestra", "Janela",
        "Окно", "Okno", "Venster", "Fönster", "Vindue", "Ikkuna", "Pencere"
    ]

    private static func axString(_ el: AXUIElement, _ attr: String) -> String? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &ref) == .success else { return nil }
        return ref as? String
    }

    private static func axElements(_ el: AXUIElement, _ attr: String) -> [AXUIElement]? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &ref) == .success else { return nil }
        return ref as? [AXUIElement]
    }

    private static func matchesViewerTitle(_ title: String, prefixes: [String]) -> Bool {
        let lower = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard lower.contains("remoteapp") else { return false }
        return prefixes.contains { lower.hasPrefix($0) }
    }

    private func focusViewerWindowViaWindowMenu(axApp: AXUIElement, app: NSRunningApplication, prefixes: [String]) -> Bool {
        var menuBarRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(axApp, kAXMenuBarAttribute as CFString, &menuBarRef) == .success,
              let menuBarRef,
              let barItems = Self.axElements(menuBarRef as! AXUIElement, kAXChildrenAttribute),
              !barItems.isEmpty else { return false }

        let windowBarItem = barItems.first { item in
            Self.axString(item, kAXTitleAttribute).map { Self.windowMenuTitles.contains($0) } ?? false
        } ?? (barItems.count >= 2 ? barItems[barItems.count - 2] : nil)
        guard let windowBarItem,
              let windowMenu = Self.axElements(windowBarItem, kAXChildrenAttribute)?.first,
              let menuItems = Self.axElements(windowMenu, kAXChildrenAttribute) else { return false }

        for item in menuItems {
            guard let title = Self.axString(item, kAXTitleAttribute),
                  Self.matchesViewerTitle(title, prefixes: prefixes) else { continue }
            if let children = Self.axElements(item, kAXChildrenAttribute), !children.isEmpty { continue }
            if AXUIElementPerformAction(item, kAXPressAction as CFString) == .success {
                app.activate(options: [.activateIgnoringOtherApps])
                return true
            }
        }
        return false
    }

    private func focusExistingViewerWindow(peerName: String, host: String?) -> Bool {
        guard AXIsProcessTrusted() else { return false }
        let prefixes = [peerName, host]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .map { $0.lowercased() + " \u{00B7}" }
        guard !prefixes.isEmpty else { return false }
        for app in NSWorkspace.shared.runningApplications {
            guard let bid = app.bundleIdentifier,
                  Self.isRecognizedChromiumAppModeBundleID(bid) || bid == "com.apple.Safari" else { continue }
            let axApp = AXUIElementCreateApplication(app.processIdentifier)
            if let windows = Self.axElements(axApp, kAXWindowsAttribute) {
                for window in windows {
                    guard let title = Self.axString(window, kAXTitleAttribute),
                          Self.matchesViewerTitle(title, prefixes: prefixes) else { continue }
                    var minRef: CFTypeRef?
                    if AXUIElementCopyAttributeValue(window, kAXMinimizedAttribute as CFString, &minRef) == .success,
                       (minRef as? Bool) == true {
                        _ = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
                    }
                    _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
                    app.activate(options: [.activateIgnoringOtherApps])
                    return true
                }
            }
            // Check the app's Window menu for windows in fullscreen Spaces.
            if focusViewerWindowViaWindowMenu(axApp: axApp, app: app, prefixes: prefixes) {
                return true
            }
        }
        return false
    }

    private var openingPeerIDs: [String] = []

    private func openViewerURL(
        _ url: URL,
        peerName: String,
        completion: @escaping @MainActor ((opened: Bool, focusedExisting: Bool)) -> Void
    ) {
        if focusExistingViewerWindow(peerName: peerName, host: url.host) {
            completion((true, true))
            return
        }
        if let target = Self.resolveViewerAppModeTarget(for: url),
           let bundle = Bundle(url: target.appURL) {
            let isRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: target.bundleID).isEmpty
            if isRunning, let executable = bundle.executableURL {
                let proc = Process()
                proc.executableURL = executable
                proc.arguments = ["--app=\(url.absoluteString)"]
                proc.standardOutput = FileHandle.nullDevice
                proc.standardError = FileHandle.nullDevice
                if (try? proc.run()) != nil {
                    completion((true, false))
                    return
                }
            } else {
                let config = NSWorkspace.OpenConfiguration()
                config.arguments = ["--app=\(url.absoluteString)"]
                config.activates = true
                NSWorkspace.shared.openApplication(at: target.appURL, configuration: config) { app, _ in
                    DispatchQueue.main.async {
                        if app != nil {
                            completion((true, false))
                        } else {
                            completion((NSWorkspace.shared.open(url), false))
                        }
                    }
                }
                return
            }
        }
        completion((NSWorkspace.shared.open(url), false))
    }

    private func openPeer(id: String, fallbackTitle: String, fragment: String? = nil) {
        guard !openingPeerIDs.contains(id) else { return }
        openingPeerIDs.append(id)
        let presentError: @MainActor (Error) -> Void = { [weak self] error in
            guard let self else { return }
            self.openingPeerIDs.removeAll { $0 == id }
            NonModalAlert.presentError(
                tag: "open-peer-failed",
                title: AppLanguage.t("alert.openFailed", ["name": fallbackTitle]),
                summary: AppLanguage.t("alert.checkTailscale"),
                context: "Open remote desktop (\(fallbackTitle))",
                rawError: error.localizedDescription,
                status: "peer=\(fallbackTitle), tailscaleConnected=\(self.host.access != nil), networkError=\(self.host.networkError ?? "none")"
            )
        }
        TSAccess.peers { [weak self] result in
            DispatchQueue.main.async {
                guard let self else { return }
                switch result {
                case .failure(let error):
                    presentError(error)
                case .success(let nodes):
                    guard let node = nodes.first(where: { $0.ID == id && $0.Online }),
                          var url = node.url else {
                        presentError(CocoaError(.fileNoSuchFile))
                        return
                    }
                    if let fragment, let styled = URL(string: url.absoluteString + "#" + fragment) { url = styled }
                    self.openViewerURL(url, peerName: fallbackTitle) { [weak self] openResult in
                        guard let self else { return }
                        guard openResult.opened else {
                            self.openingPeerIDs.removeAll { $0 == id }
                            return
                        }
                        DispatchQueue.main.asyncAfter(deadline: .now() + (openResult.focusedExisting ? 0.5 : 2.0)) { [weak self] in
                            self?.openingPeerIDs.removeAll { $0 == id }
                        }
                    }
                }
            }
        }
    }

    @objc func openMainWindow() {
        showMainWindow()
        updater.checkIfStale()
        Task { await syncTailnetStatus() }
    }

    func showMainWindow(inFront: Bool = true) {
        if mainWindow == nil {
            mainWindow = MainWindowController(
                pageURL: { [weak self] in await self?.windowPageURL() },
                onAction: { [weak self] action, value in self?.handleWindowAction(action, value) }
            )
        }
        mainWindow?.show(inFront: inFront)
    }

    private func windowPageURL() async -> URL? {
        guard let server else { return nil }
        do { try await server.waitUntilListening() } catch {
            NonModalAlert.presentError(
                tag: "host-start-failed",
                title: AppLanguage.t("alert.openFailed", ["name": "RemoteApp"]),
                summary: error.localizedDescription,
                context: "Start the local server",
                rawError: error.localizedDescription,
                status: "port=\(TSAccess.localPort)"
            )
            return nil
        }
        guard let port = await server.listeningPort else { return nil }
        return URL(string: "http://127.0.0.1:\(port)/host.html#k=\(server.localKey)&shell=mac&can=unlock")
    }

    /// Something in the window would be lost if it closed now. The page says so.
    private var windowHasUnsaved = false

    private func handleWindowAction(_ action: String, _ value: Any?) {
        switch action {
        case "unsaved":
            windowHasUnsaved = value as? Bool ?? false
        case "permission":
            if let name = value as? String { _ = PlatformPermissions.request(name) }
        case "peer":
            guard let peer = value as? [String: Any], let id = peer["id"] as? String else { return }
            openSaved(ControlledComputer(id: id, name: peer["name"] as? String ?? id, url: peer["url"] as? String ?? ""))
        case "devices":
            HostPreferences.controls = (value as? [[String: Any]] ?? []).compactMap { item in
                guard let name = item["name"] as? String, let url = item["url"] as? String else { return nil }
                return ControlledComputer(id: item["id"] as? String ?? "", name: name, url: url)
            }
        case "open":
            // Plugins are pages of this computer. See web/plugins.js.
            if let text = value as? String, text.hasPrefix("https://") || text.hasPrefix("http://127.0.0.1:"), let url = URL(string: text) { NSWorkspace.shared.open(url) }
        case "copy":
            guard let text = value as? String else { return }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        case "language":
            HostPreferences.setLanguage(value as? String ?? "")
        default:
            break
        }
    }

    private var autoInstallTimer: Timer?

    private var lastAutomaticInstall = Date.distantPast
    /// Seconds without mouse or keyboard after which nobody is at this Mac or controls another computer from it.
    nonisolated static let awayAfter: TimeInterval = 240

    private static func idleTime() -> TimeInterval {
        guard let anyEvent = CGEventType(rawValue: ~0) else { return 0 }
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyEvent)
    }

    /// With the window closed an update is not seen. An open window closes for a moment, so then the Mac has to be idle.
    nonisolated static func mayInstallAutomatically(
        sessions: Int, windowOpen: Bool, unsaved: Bool, idle: TimeInterval
    ) -> Bool {
        sessions == 0 && (!windowOpen || (!unsaved && idle >= awayAfter + 60))
    }

    private var isQuiet: Bool {
        HostPreferences.autoUpdate && !PluginManager.shared.isInstalling && Self.mayInstallAutomatically(
            sessions: host.media.sessionCount, windowOpen: mainWindow?.window != nil,
            unsaved: windowHasUnsaved, idle: Self.idleTime()
        )
    }

    /// Installs a found update while nobody is connected or uses the window.
    private func startAutomaticInstalls() {
        guard autoInstallTimer == nil else { return }
        autoInstallTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                // A download that fails is tried again after an hour.
                guard let self, let release = self.updater.availableRelease, self.isQuiet,
                      !HostPreferences.triedAutomaticInstall(release.version),
                      Date().timeIntervalSince(self.lastAutomaticInstall) >= 3600 else { return }
                self.lastAutomaticInstall = Date()
                self.updater.installAvailableForRemote { [weak self] version in
                    guard let self, self.isQuiet, HostPreferences.claimAutomaticInstall(version) else { return nil }
                    return self.mainWindow?.window == nil ? ["--args", "--headless"] : []
                }
            }
        }
    }

    @objc private func connectAgain() { Task { await connectTailnet() } }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openMainWindow()
        return false
    }

    private static func makeStatusBarIcon() -> NSImage {
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            NSColor.black.setFill()
            NSColor.black.setStroke()
            // Three quiet tiles and one round app with a pointer cut out of it, like the app icon.
            for origin in [CGPoint(x: 1.5, y: 1.5), CGPoint(x: 9.5, y: 1.5), CGPoint(x: 1.5, y: 9.5)] {
                NSBezierPath(roundedRect: NSRect(origin: origin, size: NSSize(width: 6.5, height: 6.5)), xRadius: 1.8, yRadius: 1.8).fill()
            }
            ctx.fillEllipse(in: CGRect(x: 8.7, y: 8.7, width: 9, height: 9))
            let pointer = CGMutablePath()
            pointer.addLines(between: [CGPoint(x: 11, y: 11), CGPoint(x: 15.8, y: 12.9), CGPoint(x: 13.7, y: 13.7), CGPoint(x: 12.9, y: 15.8)])
            pointer.closeSubpath()
            ctx.setBlendMode(.clear)
            ctx.addPath(pointer)
            ctx.fillPath()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "RemoteApp"
        return image
    }
}
