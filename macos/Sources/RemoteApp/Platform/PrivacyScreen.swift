import AppKit
import CTailRTC
import ImageIO
import os

struct PrivacyScreenError: LocalizedError {
    let code: String
    let errorDescription: String?
    init(_ code: String, _ message: String) { self.code = code; errorDescription = message }
}

/// The privacy screen: an opaque picture over every screen of this Mac that the capture leaves out, together with a
/// lock on the keyboard and mouse beside it. Both belong to this process, so macOS removes them when it ends.
@MainActor
final class PrivacyScreen {
    static let shared = PrivacyScreen()
    private static let pictureInterval: TimeInterval = 60

    private(set) var isOn = false
    /// Asked every second. Once the answer is no, the screen goes away by itself.
    private var isWanted: () -> Bool = { false }
    private var windows: [CurtainWindow] = []
    /// The system may not list the cover because of its level, and with it RemoteApp would be missing. An unnoticeable
    /// window on the level of ordinary ones keeps RemoteApp listed, as its main window does when that is open.
    private var anchor: NSWindow?
    private var lock: LocalInputLock?
    private var pointer: HiddenPointer?
    private var timer: Timer?
    private var screenObserver: NSObjectProtocol?
    private var words = ra_curtain_words()
    private var picture: CGImage?
    private var seed: UInt32 = 0
    private var changedAt: TimeInterval = 0

    var windowNumbers: Set<CGWindowID> { Set(((windows as [NSWindow]) + [anchor].compactMap { $0 }).map { CGWindowID(clamping: $0.windowNumber) }) }

    /// Puts the windows in place, still invisible. The captures must leave them out before `reveal`.
    func prepare(computer: String, isWanted: @escaping () -> Bool) throws {
        self.isWanted = isWanted
        guard !isOn else { return }
        guard let lock = LocalInputLock() else {
            throw PrivacyScreenError("privacy-permission", "RemoteApp needs the Accessibility permission for the privacy screen.")
        }
        self.lock = lock
        isOn = true
        let now = DateFormatter()
        now.dateFormat = "HH:mm"
        ra_curtain_make_words(&words, AppLanguage.shared.resolvedCode, computer, now.string(from: Date()))
        picture = Self.loadPicture()
        seed = UInt32.random(in: 0...(UInt32.max / 2))
        changedAt = ProcessInfo.processInfo.systemUptime
        coverScreens()
        anchor = Self.makeAnchor()
        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.isOn else { return }
                self.coverScreens()
                self.reveal()
            }
        }
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func reveal() {
        for window in windows { window.alphaValue = 1 }
        if pointer == nil { pointer = HiddenPointer() }
    }

    func turnOff() {
        guard isOn else { return }
        isOn = false
        isWanted = { false }
        timer?.invalidate()
        timer = nil
        if let screenObserver { NotificationCenter.default.removeObserver(screenObserver) }
        screenObserver = nil
        lock?.stop()
        lock = nil
        pointer?.stop()
        pointer = nil
        for window in windows { window.orderOut(nil) }
        windows = []
        anchor?.orderOut(nil)
        anchor = nil
        picture = nil
    }

    private static func makeAnchor() -> NSWindow {
        let corner = NSScreen.screens.first?.frame.origin ?? .zero
        let window = NSWindow(contentRect: NSRect(origin: corner, size: NSSize(width: 1, height: 1)), styleMask: .borderless,
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        window.ignoresMouseEvents = true
        window.canHide = false
        window.hasShadow = false
        window.isOpaque = false
        window.alphaValue = 0.01
        window.orderFrontRegardless()
        return window
    }

    private func coverScreens() {
        let old = windows
        windows = NSScreen.screens.map { screen in
            let window = CurtainWindow(screen: screen)
            window.art.show(seed: seed, words: words, picture: picture, soft: false)
            window.orderFrontRegardless()
            return window
        }
        for window in old { window.orderOut(nil) }
    }

    private func tick() {
        lock?.beat()
        guard isWanted() else { return turnOff() }
        // Other windows may have come to the front since.
        for window in windows { window.orderFrontRegardless() }
        let now = ProcessInfo.processInfo.systemUptime
        guard picture == nil, now - changedAt >= Self.pictureInterval else { return }
        changedAt = now
        seed &+= 1
        for window in windows { window.art.show(seed: seed, words: words, picture: nil, soft: true) }
    }

    // MARK: The person's own picture

    nonisolated static let pictureLimit = 8 * 1024 * 1024
    nonisolated static var pictureURL: URL {
        SettingsStore.defaultURL.deletingLastPathComponent().appending(path: "privacy.jpg")
    }

    nonisolated static func savePicture(_ jpeg: Data) throws {
        guard jpeg.count <= pictureLimit, jpeg.starts(with: [0xFF, 0xD8, 0xFF]) else {
            throw PlatformError("Expected a JPEG picture.", status: 400)
        }
        try FileManager.default.createDirectory(at: pictureURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try jpeg.write(to: pictureURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: pictureURL.path)
    }

    nonisolated static func removePicture() throws {
        guard FileManager.default.fileExists(atPath: pictureURL.path) else { return }
        try FileManager.default.removeItem(at: pictureURL)
    }

    private static func loadPicture() -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(pictureURL as CFURL, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }
}

private final class CurtainWindow: NSWindow {
    let art = CurtainView()

    init(screen: NSScreen) {
        super.init(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        // At the highest level of all, the list of what can be captured leaves the window out, and the application with it.
        level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()))
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        // The viewer's clicks go to the windows below.
        ignoresMouseEvents = true
        // It has to show even when RemoteApp itself is hidden.
        canHide = false
        // The picture is opaque. The window does not say so, or the applications below would stop drawing.
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        animationBehavior = .none
        // Not quite invisible, or the list of what can be captured would leave it out.
        alphaValue = 0.01
        art.wantsLayer = true
        contentView = art
        setFrame(screen.frame, display: true)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

private final class CurtainView: NSView {
    private var seed: UInt32 = 0
    private var words = ra_curtain_words()
    private var picture: CGImage?

    override var isFlipped: Bool { true }

    func show(seed: UInt32, words: ra_curtain_words, picture: CGImage?, soft: Bool) {
        self.seed = seed
        self.words = words
        self.picture = picture
        if soft {
            let fade = CATransition()
            fade.type = .fade
            fade.duration = 0.6
            layer?.add(fade, forKey: "picture")
        }
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.setFillColor(CurtainPen.colour(0x12183a))
        context.fill(bounds)
        if let picture {
            let width = CGFloat(picture.width), height = CGFloat(picture.height)
            let scale = max(bounds.width / width, bounds.height / height)
            context.saveGState()
            // Images are drawn from the bottom up.
            context.translateBy(x: 0, y: bounds.height)
            context.scaleBy(x: 1, y: -1)
            context.interpolationQuality = .high
            context.draw(picture, in: CGRect(x: (bounds.width - width * scale) / 2, y: (bounds.height - height * scale) / 2,
                                             width: width * scale, height: height * scale))
            context.restoreGState()
        }
        var pen = CurtainPen.make(context)
        ra_curtain_draw(&pen, bounds.width, bounds.height, seed, &words, picture == nil ? 0 : 1)
    }
}

/// Paints what the shared drawing asks for.
private enum CurtainPen {
    static func colour(_ value: UInt32) -> CGColor {
        CGColor(srgbRed: CGFloat(value >> 16 & 255) / 255, green: CGFloat(value >> 8 & 255) / 255,
                blue: CGFloat(value & 255) / 255, alpha: 1)
    }

    private static func target(_ context: UnsafeMutableRawPointer?) -> CGContext {
        Unmanaged<CGContext>.fromOpaque(context!).takeUnretainedValue()
    }

    private static func fill(_ context: CGContext, _ colour: CGColor, _ rect: CGRect, _ radius: Double) {
        context.setFillColor(colour)
        guard radius > 0 else { return context.fill(rect) }
        let corner = min(CGFloat(radius), rect.width / 2, rect.height / 2)
        context.addPath(CGPath(roundedRect: rect, cornerWidth: corner, cornerHeight: corner, transform: nil))
        context.fillPath()
    }

    private static func styled(_ text: UnsafePointer<CChar>?, _ size: Double, _ bold: Int32, _ colour: UInt32 = 0) -> NSAttributedString {
        NSAttributedString(string: text.map { String(cString: $0) } ?? "", attributes: [
            .font: NSFont.systemFont(ofSize: size, weight: bold != 0 ? .semibold : .regular),
            .foregroundColor: NSColor(cgColor: self.colour(colour)) ?? .black
        ])
    }

    /// Valid as long as `context` is.
    static func make(_ context: CGContext) -> ra_curtain_pen {
        ra_curtain_pen(
            context: Unmanaged.passUnretained(context).toOpaque(),
            rect: { context, colour, x, y, width, height, radius in
                CurtainPen.fill(CurtainPen.target(context), CurtainPen.colour(colour), CGRect(x: x, y: y, width: width, height: height), radius)
            },
            disc: { context, colour, x, y, radius, clip in
                guard let clip else { return }
                let context = CurtainPen.target(context)
                context.saveGState()
                context.clip(to: CGRect(x: clip[0], y: clip[1], width: clip[2], height: clip[3]))
                context.setFillColor(CurtainPen.colour(colour))
                context.fillEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
                context.restoreGState()
            },
            triangle: { context, colour, points in
                guard let points else { return }
                let context = CurtainPen.target(context)
                context.setFillColor(CurtainPen.colour(colour))
                context.move(to: CGPoint(x: points[0], y: points[1]))
                context.addLine(to: CGPoint(x: points[2], y: points[3]))
                context.addLine(to: CGPoint(x: points[4], y: points[5]))
                context.fillPath()
            },
            shade: { context, opacity, x, y, width, height, radius in
                CurtainPen.fill(CurtainPen.target(context), CGColor(gray: 0, alpha: opacity), CGRect(x: x, y: y, width: width, height: height), radius)
            },
            text: { _, colour, text, x, y, size, bold in
                let line = CurtainPen.styled(text, size, bold, colour)
                line.draw(at: NSPoint(x: x, y: y - line.size().height / 2))
            },
            measure: { _, text, size, bold in CurtainPen.styled(text, size, bold).size().width }
        )
    }
}

/// Hides the arrow on the screens of this Mac. The system draws it above every window, so it would show what the viewer
/// does. The viewer draws an arrow of its own and still learns its shape. macOS brings the arrow back when this process ends.
private final class HiddenPointer: @unchecked Sendable {
    private typealias Connection = @convention(c) () -> Int32
    private typealias SetProperty = @convention(c) (Int32, Int32, CFString, CFTypeRef) -> Int32
    private typealias IsVisible = @convention(c) () -> UInt32

    private let queue = DispatchQueue(label: "RemoteApp.privacy-pointer", qos: .userInteractive)
    private let timer: DispatchSourceTimer
    private let isVisible: IsVisible

    init?() {
        func symbol<T>(_ name: String, _ type: T.Type) -> T? {
            dlsym(UnsafeMutableRawPointer(bitPattern: -2), name).map { unsafeBitCast($0, to: type) } // RTLD_DEFAULT
        }
        // Only the application in front may hide the arrow, unless its connection to the window server says otherwise.
        guard let connection = symbol("_CGSDefaultConnection", Connection.self) ?? symbol("CGSMainConnectionID", Connection.self),
              let setProperty = symbol("CGSSetConnectionProperty", SetProperty.self),
              let isVisible = symbol("CGCursorIsVisible", IsVisible.self),
              setProperty(connection(), connection(), "SetsCursorInBackground" as CFString, kCFBooleanTrue) == 0 else {
            NSLog("RemoteApp: the pointer cannot be hidden for the privacy screen on this macOS")
            return nil
        }
        self.isVisible = isVisible
        timer = DispatchSource.makeTimerSource(queue: queue)
        CGDisplayHideCursor(CGMainDisplayID())
        timer.schedule(deadline: .now(), repeating: .milliseconds(15), leeway: .milliseconds(3))
        timer.setEventHandler {
            // Another application that comes to the front brings the arrow back.
            guard isVisible() != 0 else { return }
            CGDisplayShowCursor(CGMainDisplayID())
            CGDisplayHideCursor(CGMainDisplayID())
        }
        timer.resume()
    }

    func stop() {
        queue.sync { timer.cancel() }
        for _ in 0..<5 {
            CGDisplayShowCursor(CGMainDisplayID())
            if isVisible() != 0 { return }
        }
    }
}

/// Drops what the keyboard, mouse and trackpad of this Mac send, and lets through what RemoteApp sends for the viewer.
/// It runs on a thread of its own, so a busy application never holds up the input.
private final class LocalInputLock: @unchecked Sendable {
    /// Without a sign of life from the main thread, local input works again, and later the process ends,
    /// which also takes the windows away.
    private static let unlockAfter: TimeInterval = 10
    private static let exitAfter: TimeInterval = 20

    private struct State: @unchecked Sendable {
        var lastBeat = ProcessInfo.processInfo.systemUptime
        var heldKeys: Set<Int64> = []
        var heldButtons: Set<Int64> = []
        var pointer = CGEvent(source: nil)?.location
        var returning = false
        var runLoop: CFRunLoop?
        var stopped = false
    }
    private let state = OSAllocatedUnfairLock(initialState: State())
    private var tap: CFMachPort?

    init?() {
        // Keys and buttons that are down already get their release through, or they would stay down for good.
        state.withLock { state in
            for key in 0..<128 where CGEventSource.keyState(.hidSystemState, key: CGKeyCode(key)) { state.heldKeys.insert(Int64(key)) }
            for button in 0..<8 {
                guard let mouse = CGMouseButton(rawValue: UInt32(button)) else { continue }
                if CGEventSource.buttonState(.hidSystemState, button: mouse) { state.heldButtons.insert(Int64(button)) }
            }
        }
        guard let tap = CGEvent.tapCreate(
            tap: .cghidEventTap, place: .headInsertEventTap, options: .defaultTap, eventsOfInterest: ~0,
            callback: { _, type, event, info in
                guard let info else { return Unmanaged.passUnretained(event) }
                let lock = Unmanaged<LocalInputLock>.fromOpaque(info).takeUnretainedValue()
                return lock.passes(type, event) ? Unmanaged.passUnretained(event) : nil
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else { return nil }
        self.tap = tap
        let thread = Thread { [self] in run(tap) } // keeps this object alive until the loop ends
        thread.name = "RemoteApp.privacy-input"
        thread.qualityOfService = .userInteractive
        thread.start()
    }

    func beat() {
        let now = ProcessInfo.processInfo.systemUptime
        let place = CGEvent(source: nil)?.location
        state.withLock { state in
            state.lastBeat = now
            // The system moves the arrow too, such as when a display comes or goes. That is its place then.
            if !state.returning, let place { state.pointer = place }
        }
    }

    func stop() {
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        let loop = state.withLockUnchecked { state in
            state.stopped = true
            return state.runLoop
        }
        if let loop { CFRunLoopStop(loop) }
    }

    private var silence: TimeInterval {
        ProcessInfo.processInfo.systemUptime - state.withLock { $0.lastBeat }
    }

    private func run(_ tap: CFMachPort) {
        let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
        let loop = CFRunLoopGetCurrent()
        state.withLockUnchecked { $0.runLoop = loop }
        while !state.withLock({ $0.stopped }) {
            CFRunLoopRunInMode(.defaultMode, 1, false)
            if silence > Self.exitAfter, !state.withLock({ $0.stopped }) {
                NSLog("RemoteApp: the main thread does not answer, ending the privacy screen")
                _exit(1)
            }
        }
        CFMachPortInvalidate(tap)
    }

    /// Puts the arrow back to where the viewer left it, a moment later, when the system is done with the movement.
    private func returnPointer() {
        let first = state.withLock { state in
            defer { state.returning = true }
            return !state.returning
        }
        guard first else { return }
        DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + .milliseconds(20)) { [state] in
            let place = state.withLock { state -> CGPoint? in
                state.returning = false
                return state.stopped ? nil : state.pointer
            }
            if let place { CGWarpMouseCursorPosition(place) }
        }
    }

    private func passes(_ type: CGEventType, _ event: CGEvent) -> Bool {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap, !state.withLock({ $0.stopped }) { CGEvent.tapEnable(tap: tap, enable: true) }
            return true
        }
        let sender = event.getIntegerValueField(.eventSourceUnixProcessID)
        let isPointer = [.mouseMoved, .leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .rightMouseUp, .rightMouseDragged,
                         .otherMouseDown, .otherMouseUp, .otherMouseDragged].contains(type)
        if sender == Int64(getpid()) {
            let place = event.location
            if isPointer { state.withLock { $0.pointer = place } }
            return true
        }
        // The helper for password fields and the lock screen runs as root. Real devices have no sender at all.
        if sender != 0, event.getIntegerValueField(.eventSourceUserID) == 0 { return true }
        if silence > Self.unlockAfter { return true }
        let key = event.getIntegerValueField(.keyboardEventKeycode)
        let button = event.getIntegerValueField(.mouseEventButtonNumber)
        // Without the event no application hears of the movement, but the arrow has moved already.
        if isPointer { returnPointer() }
        return state.withLock { state in
            switch type {
            case .keyUp, .flagsChanged: return state.heldKeys.remove(key) != nil
            case .leftMouseUp, .rightMouseUp, .otherMouseUp: return state.heldButtons.remove(button) != nil
            default: return false
            }
        }
    }
}
