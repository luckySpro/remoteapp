import AppKit
import ApplicationServices
import ScreenCaptureKit

/// The part of a display that one application window covers, in points relative to that display.
struct WindowCrop: Equatable, Sendable {
    let windowID: CGWindowID
    let pid: pid_t
    let displayID: CGDirectDisplayID
    let rect: CGRect

    var id: String { "win:\(windowID)" }

    /// The viewer maps pointer coordinates itself, so it needs the window as a fraction of its display.
    func payload(displayKey: String) -> [String: Any] {
        let size = CGDisplayBounds(displayID).size
        return [
            "id": id, "displayId": displayKey,
            "x": rect.minX / size.width, "y": rect.minY / size.height,
            "w": rect.width / size.width, "h": rect.height / size.height
        ]
    }
}

struct WindowGone: LocalizedError {
    var errorDescription: String? { "Window not found." }
}

struct AppWindow: Sendable {
    let id: CGWindowID
    let pid: pid_t
    let layer: Int
    let title: String
    let bounds: CGRect
}

enum AppWindows {
    private static let popUpLayer = Int(CGWindowLevelForKey(.popUpMenuWindow))
    private static let minimumSize = CGSize(width: 80, height: 48)

    static func parseID(_ raw: String) -> CGWindowID? {
        guard raw.hasPrefix("win:") else { return nil }
        return CGWindowID(raw.dropFirst(4))
    }

    static func onScreen() -> [AppWindow] {
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return info.compactMap { item in
            guard let id = item[kCGWindowNumber as String] as? CGWindowID,
                  let pid = item[kCGWindowOwnerPID as String] as? pid_t,
                  let layer = item[kCGWindowLayer as String] as? Int,
                  (item[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  let raw = item[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: raw) else { return nil }
            return AppWindow(id: id, pid: pid, layer: layer, title: item[kCGWindowName as String] as? String ?? "", bounds: bounds)
        }
    }

    /// Ordinary windows of regular applications, front to back.
    @MainActor
    static func list() -> [[String: Any]] {
        let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier
        var focusedSeen = false
        return onScreen().compactMap { window in
            guard window.layer == 0, window.bounds.width >= minimumSize.width, window.bounds.height >= minimumSize.height,
                  window.pid != getpid(),
                  let app = NSRunningApplication(processIdentifier: window.pid),
                  app.activationPolicy == .regular else { return nil }
            let name = app.localizedName ?? window.title
            let focused = !focusedSeen && window.pid == frontmost
            if focused { focusedSeen = true }
            return [
                "id": "win:\(window.id)",
                "appId": app.bundleIdentifier.map { "app:" + $0 } ?? "",
                "app": name,
                "title": window.title.isEmpty ? name : window.title,
                "width": Int(window.bounds.width), "height": Int(window.bounds.height),
                "focused": focused
            ]
        }
    }

    /// Window position now, enlarged to include menus the application has open outside its frame.
    static func crop(for id: CGWindowID, in windows: [AppWindow] = onScreen()) -> WindowCrop? {
        guard let window = windows.first(where: { $0.id == id }) else { return nil }
        guard let displayID = display(containing: window.bounds) else { return nil }
        let screen = CGDisplayBounds(displayID)
        var rect = window.bounds
        for popup in windows where popup.pid == window.pid && popup.layer == popUpLayer {
            rect = rect.union(popup.bounds)
        }
        rect = rect.intersection(screen).integral.offsetBy(dx: -screen.minX, dy: -screen.minY)
        guard rect.width >= 16, rect.height >= 16 else { return nil }
        return WindowCrop(windowID: id, pid: window.pid, displayID: displayID, rect: rect)
    }

    private static func display(containing bounds: CGRect) -> CGDirectDisplayID? {
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        var count: UInt32 = 0
        guard CGGetDisplaysWithRect(bounds, UInt32(ids.count), &ids, &count) == .success else { return nil }
        return ids.prefix(Int(count)).max { a, b in
            area(CGDisplayBounds(a).intersection(bounds)) < area(CGDisplayBounds(b).intersection(bounds))
        }
    }

    private static func area(_ rect: CGRect) -> CGFloat { rect.isNull ? 0 : rect.width * rect.height }

    /// Bring one window to the front so that input reaches it.
    static func focus(_ window: AppWindow) {
        let app = AXUIElementCreateApplication(window.pid)
        AXUIElementSetMessagingTimeout(app, 0.4)
        if let match = element(of: window, in: app) {
            AXUIElementSetAttributeValue(match, kAXMainAttribute as CFString, kCFBooleanTrue)
            AXUIElementPerformAction(match, kAXRaiseAction as CFString)
        }
        // Background apps may not activate others through AppKit since macOS 14, so ask Accessibility too.
        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        NSRunningApplication(processIdentifier: window.pid)?.activate(options: [])
    }

    private static func element(of window: AppWindow, in app: AXUIElement) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
              let elements = value as? [AXUIElement] else { return nil }
        return elements.first(where: { frame(of: $0) == window.bounds && ($0.title == window.title || window.title.isEmpty) })
            ?? elements.first(where: { frame(of: $0) == window.bounds })
    }

    /// Move a window into an area, in global coordinates. The application decides how closely it follows the size.
    static func place(_ window: AppWindow, in area: CGRect) -> Bool {
        let app = AXUIElementCreateApplication(window.pid)
        AXUIElementSetMessagingTimeout(app, 0.4)
        guard let match = element(of: window, in: app) else { return false }
        func set(_ attribute: String, _ type: AXValueType, _ value: UnsafeRawPointer) -> Bool {
            guard let value = AXValueCreate(type, value) else { return false }
            return AXUIElementSetAttributeValue(match, attribute as CFString, value) == .success
        }
        var origin = area.origin, size = area.size
        guard set(kAXPositionAttribute, .cgPoint, &origin) else { return false }
        // The size is limited by the display the window is on, so it is set after the move, and the place once more.
        _ = set(kAXSizeAttribute, .cgSize, &size)
        _ = set(kAXPositionAttribute, .cgPoint, &origin)
        return true
    }

    /// The part of a display below its menu bar and beside its Dock, in global coordinates.
    @MainActor
    static func usableArea(of display: CGDirectDisplayID) -> CGRect {
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        guard let screen = NSScreen.screens.first(where: { ($0.deviceDescription[key] as? NSNumber)?.uint32Value == display }) else {
            return CGDisplayBounds(display)
        }
        let visible = screen.visibleFrame
        return CGRect(x: visible.minX, y: CGDisplayBounds(CGMainDisplayID()).height - visible.maxY, width: visible.width, height: visible.height)
    }

    private static func frame(of element: AXUIElement) -> CGRect? {
        var position: CFTypeRef?, size: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size) == .success,
              let position, let size,
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero, extent = CGSize.zero
        AXValueGetValue(position as! AXValue, .cgPoint, &origin)
        AXValueGetValue(size as! AXValue, .cgSize, &extent)
        return CGRect(origin: origin, size: extent)
    }

    @available(macOS 14.0, *)
    static func thumbnail(windowID: CGWindowID) async throws -> Data? {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.windowID == windowID }) else { return nil }
        return try await jpeg(SCContentFilter(desktopIndependentWindow: window), size: window.frame.size)
    }

    @available(macOS 14.0, *)
    static func thumbnail(displayID: CGDirectDisplayID) async throws -> Data? {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == displayID }) else { return nil }
        return try await jpeg(SCContentFilter(display: display, excludingWindows: []), size: display.frame.size)
    }

    @available(macOS 14.0, *)
    private static func jpeg(_ filter: SCContentFilter, size: CGSize) async throws -> Data? {
        guard size.width > 0, size.height > 0 else { return nil }
        let scale = min(1, 520 / size.width)
        let config = SCStreamConfiguration()
        config.width = max(2, Int(size.width * scale))
        config.height = max(2, Int(size.height * scale))
        config.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        return NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.6])
    }
}

private extension AXUIElement {
    var title: String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(self, kAXTitleAttribute as CFString, &value) == .success else { return nil }
        return value as? String
    }
}

/// Applications installed on this Mac. Only these can be launched; the viewer never supplies a path.
@MainActor
enum InstalledApps {
    struct App { let id: String; let name: String; let url: URL }
    private static var cache: (at: Date, apps: [App])?

    static func all() -> [App] {
        if let cache, Date().timeIntervalSince(cache.at) < 60 { return cache.apps }
        let manager = FileManager.default
        let roots = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities"]
            .map { URL(fileURLWithPath: $0) } + [manager.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
                                                URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app")]
        var seen = Set<String>()
        var apps: [App] = []
        for root in roots {
            let urls = root.pathExtension == "app" ? [root]
                : (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? []
            for url in urls where url.pathExtension == "app" {
                guard let id = Bundle(url: url)?.bundleIdentifier, seen.insert(id).inserted else { continue }
                var name = manager.displayName(atPath: url.path)
                if name.hasSuffix(".app") { name.removeLast(4) }
                apps.append(App(id: "app:" + id, name: name, url: url))
            }
        }
        apps.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        cache = (Date(), apps)
        return apps
    }

    static func location(of id: String) -> URL? {
        let bundleID = id.hasPrefix("app:") ? String(id.dropFirst(4)) : id
        return all().first(where: { $0.id == id })?.url
            ?? NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first?.bundleURL
    }

    /// Drawing takes long for some icons, so callers run this away from the main actor.
    nonisolated static func icon(at url: URL) -> Data? {
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 96, pixelsHigh: 96, bitsPerSample: 8,
                                            samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        let icon = NSWorkspace.shared.icon(forFile: url.path)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        icon.draw(in: NSRect(x: 0, y: 0, width: 96, height: 96))
        return bitmap.representation(using: .png, properties: [:])
    }

    /// Quits as the application's own menu would. False when it is still open, for example to ask about unsaved work.
    static func quit(pid: pid_t) async throws -> Bool {
        guard pid != getpid(), let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular,
              app.bundleIdentifier != "com.apple.finder", app.terminate() else {
            throw PlatformError("This application cannot be closed from here.", status: 403)
        }
        for _ in 0..<30 {
            if app.isTerminated { return true }
            try await Task.sleep(for: .milliseconds(100))
        }
        return app.isTerminated
    }

    /// Opens the application and waits for one of its windows. Nil when none appears in time.
    static func launch(_ id: String) async throws -> CGWindowID? {
        guard let app = all().first(where: { $0.id == id }) else {
            throw PlatformError("Application not found.", status: 404)
        }
        let before = Set(AppWindows.onScreen().map(\.id))
        let running = try await NSWorkspace.shared.openApplication(at: app.url, configuration: NSWorkspace.OpenConfiguration())
        for attempt in 0..<100 {
            let windows = AppWindows.onScreen().filter {
                $0.pid == running.processIdentifier && $0.layer == 0 && $0.bounds.width >= 80 && $0.bounds.height >= 48
            }
            if let new = windows.first(where: { !before.contains($0.id) }) { return new.id }
            // Already running with a window: opening it again only brings that window forward.
            if attempt >= 10, let existing = windows.first { return existing.id }
            try await Task.sleep(for: .milliseconds(80))
        }
        return nil
    }
}
