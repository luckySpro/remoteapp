import AppKit
import CoreGraphics
import Foundation

struct MediaTransportOfferOptions {
    var sdp: String
    var fps: Int
    var dataSaver: Bool = false
    var maxBitrateMbps: Int? = nil
    var codec: String? = nil
    var preferredCodec: String? = nil
    var hdr: Bool = false
    var hevcLevel: Int? = nil
    var audio: Bool = false
    var hostIPs: [String]
    var direct: Bool = false
    var fixedBenchmarkBitrateBps: Int? = nil
}

struct MediaTransportAnswerResult {
    let sdp: String
    let captureLimits: CaptureLimits
}

struct MediaTransportSessionSnapshot {
    let connectionState: String
    let iceState: String
    let encoder: String?
    let width: Int?
    let height: Int?
    let framesEncoded: Int?
    let fps: Double?
    var dataSaver: Bool?
    var encoderFallbackReason: String?
    var qualityFields: [String: Any] = [:]
}

@MainActor
final class MediaEngine {
    private let backend: TailRTCBackend
    private var sessions: [String: ActiveSession] = [:]
    private var activity: NSObjectProtocol?
    private var lockObservers: [NSObjectProtocol] = []
    private nonisolated(unsafe) var screenWakeObserver: NSObjectProtocol?
    private nonisolated(unsafe) var displayReconfigRegistered = false
    private var captureRestartTask: Task<Void, Never>?
    var onAllSessionsClosed: (() -> Void)?
    /// Stable name the viewer uses for a display.
    var displayKey: (CGDirectDisplayID) -> String = { String($0) }
    var onSessionCountChanged: ((Int) -> Void)?

    deinit {
        if let observer = screenWakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(observer)
            screenWakeObserver = nil
        }
        if displayReconfigRegistered {
            CGDisplayRemoveReconfigurationCallback(
                Self.displayReconfigurationCallback,
                Unmanaged.passUnretained(self).toOpaque()
            )
            displayReconfigRegistered = false
        }
    }

    /// Viewers of a single window cannot see the lock screen, so tell them about it.
    private func startLockObservers() {
        guard lockObservers.isEmpty else { return }
        for (name, message) in [("com.apple.screenIsLocked", "screen-locked"), ("com.apple.screenIsUnlocked", "screen-unlocked")] {
            lockObservers.append(DistributedNotificationCenter.default().addObserver(
                forName: Notification.Name(name), object: nil, queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    // Locking the screen is also the way out for whoever sits at this Mac.
                    if message == "screen-locked" { self.endPrivacy() }
                    for session in self.sessions.values { session.sendMessage(message) }
                }
            })
        }
    }

    private func startDisplayObservers() {
        startLockObservers()
        if screenWakeObserver == nil {
            screenWakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.screensDidWakeNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.scheduleCaptureRestart()
                }
            }
        }
        if !displayReconfigRegistered {
            let status = CGDisplayRegisterReconfigurationCallback(
                Self.displayReconfigurationCallback,
                Unmanaged.passUnretained(self).toOpaque()
            )
            if status == .success {
                displayReconfigRegistered = true
            }
        }
    }

    private func stopDisplayObservers() {
        captureRestartTask?.cancel()
        captureRestartTask = nil
        if let observer = screenWakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(observer)
            screenWakeObserver = nil
        }
        if displayReconfigRegistered {
            CGDisplayRemoveReconfigurationCallback(
                Self.displayReconfigurationCallback,
                Unmanaged.passUnretained(self).toOpaque()
            )
            displayReconfigRegistered = false
        }
    }

    private nonisolated static let displayReconfigurationCallback: CGDisplayReconfigurationCallBack = { _, flags, userInfo in
        guard let userInfo, !flags.contains(.beginConfigurationFlag) else { return }
        let relevant: CGDisplayChangeSummaryFlags = [
            .addFlag, .removeFlag, .enabledFlag, .disabledFlag, .mirrorFlag, .unMirrorFlag
        ]
        guard !flags.intersection(relevant).isEmpty else { return }
        let engine = Unmanaged<MediaEngine>.fromOpaque(userInfo).takeUnretainedValue()
        Task { @MainActor [weak engine] in
            engine?.scheduleCaptureRestart()
        }
    }

    private func scheduleCaptureRestart() {
        guard !sessions.isEmpty else { return }
        captureRestartTask?.cancel()
        captureRestartTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard let self, !Task.isCancelled, !self.sessions.isEmpty else { return }
            await self.restartActiveCaptures()
        }
    }

    private func restartActiveCaptures() async {
        let activeSessions = Array(sessions)
        for (id, session) in activeSessions {
            guard !Task.isCancelled, sessions[id] === session else { continue }
            await session.restartCapture()
        }
    }

    private func updateActivity() {
        PlatformPower.setSessionActive(!sessions.isEmpty)
        onSessionCountChanged?(sessions.count)
        if sessions.isEmpty {
            stopDisplayObservers()
            if let token = activity {
                ProcessInfo.processInfo.endActivity(token)
                activity = nil
            }
        } else {
            startDisplayObservers()
            if activity == nil {
                activity = ProcessInfo.processInfo.beginActivity(
                    options: [.userInitiated, .latencyCritical],
                    reason: "Active RemoteApp remote desktop session"
                )
            }
        }
    }

    init(backend: TailRTCBackend = TailRTCBackend(useSystemAudioCapture: true)) {
        self.backend = backend
    }

    /// Whether the computer at this address is controlled by this Mac; with `true` that control also ends.
    var closesCircle: (@MainActor (String, Bool) async -> Bool)?
    var supportedCodecs: [String] { backend.supportedCodecs }
    func capture(sessionID: String) -> MediaCapture? { sessions[sessionID]?.capture }
    var sessionCount: Int { sessions.count }
    var lastSessionError: String?

    func sessionSummaries(displayKey: (CGDirectDisplayID) -> String) async -> [[String: Any]] {
        var summaries: [[String: Any]] = []
        for (id, session) in Array(sessions).insertionSorted(by: { $0.key < $1.key }) {
            let snap = await session.transport.snapshot()
            guard sessions[id] === session else { continue }
            var summary: [String: Any] = [
                "id": id,
                "direct": session.direct,
                "connectionState": snap.connectionState,
                "iceState": snap.iceState
            ]
            summary.merge(snap.qualityFields) { _, new in new }
            summary["displayId"] = displayKey(session.displayID)
            if session.capture.nativePixelSize.width > 0 {
                summary["sourceWidth"] = session.capture.nativePixelSize.width
                summary["sourceHeight"] = session.capture.nativePixelSize.height
            }
            if let saver = snap.dataSaver { summary["dataSaver"] = saver }
            if let reason = snap.encoderFallbackReason { summary["encoderFallbackReason"] = reason }
            if let encoder = snap.encoder { summary["encoder"] = encoder }
            if let width = snap.width { summary["width"] = width }
            if let height = snap.height { summary["height"] = height }
            if let framesEncoded = snap.framesEncoded { summary["framesEncoded"] = framesEncoded }
            if let fps = snap.fps { summary["fps"] = fps }
            if !session.direct, let viewerID = session.viewer?.ID,
               let path = TSAccess.connectionPath(for: viewerID, fallback: session.viewer?.networkPath) {
                summary["networkPath"] = path
            }
            summaries.append(summary)
        }
        return summaries
    }

    func isControlled(by nodeID: String) -> Bool {
        sessions.values.contains { $0.viewer?.ID == nodeID }
    }

    func hasViewer(address: String?) -> Bool {
        guard let address else { return false }
        return sessions.values.contains { $0.viewer?.TailscaleIPs?.contains(address) == true }
    }

    /// A viewer that only keeps its connection warm behind the list controls nothing.
    var controllingAddresses: Set<String> {
        Set(sessions.values.filter { !$0.capture.isPaused }.compactMap(\.ownerClientIP))
    }

    func endDirectViewers() {
        var ids: [String] = []
        for (id, session) in sessions where session.direct { ids.append(id) }
        for id in ids { close(sessionID: id) }
    }

    func endTailnetViewers() {
        for id in sessions.filter({ !$0.value.direct }).map(\.key) { close(sessionID: id) }
    }

    func endViewers(address: String) {
        for (id, session) in sessions where session.ownerClientIP == address {
            session.notifyDirectionChange()
            close(sessionID: id)
        }
    }

    enum SessionAccess {
        case notFound
        case allowed
        case forbidden
    }

    func sessionAccess(sessionID: String, callerIP: String?, direct: Bool) -> SessionAccess {
        guard let session = sessions[sessionID] else { return .notFound }
        guard session.direct == direct, let callerIP else { return .forbidden }
        if session.ownerClientIP == callerIP { return .allowed }
        if session.viewer?.TailscaleIPs?.contains(where: { $0.lowercased() == callerIP }) == true {
            return .allowed
        }
        return .forbidden
    }

    func answer(sdp: String, displayID: CGDirectDisplayID, fps: Int, dataSaver: Bool = false,
                maxBitrateMbps: Int? = nil, showCursor: Bool = false, codec: String?,
                preferredCodec: String? = nil, hdr: Bool = false, hevcLevel: Int? = nil, maxCaptureSize: (width: Int, height: Int)? = nil, audio: Bool, hostIPs: [String], viewer: TSAccess.Node?, direct: Bool = false, ownerClientIP: String? = nil, switchDirection: Bool, clientID: String? = nil, trace: Bool = false, paused: Bool = false) async throws -> (sessionID: String, sdp: String) {
        let id = UUID().uuidString
        let transport = try backend.makeSession()
        let capture = MediaCapture(transport: transport)
        #if !REMOTEAPP_RELEASE_APP
        if trace, FrameTrace.directory != nil {
            capture.trace = FrameTrace(file: id + ".capture.csv", columns: "ptsMs,callbackMs,returnedMs,status,displayMs")
        }
        #endif
        let session = ActiveSession(
            transport: transport,
            capture: capture,
            displayID: displayID,
            viewer: viewer,
            direct: direct,
            ownerClientIP: ownerClientIP,
            clientID: clientID
        )
        session.didFinish = { [weak self] in Task { @MainActor in self?.close(sessionID: id) } }
        session.didCaptureStop = { [weak self] in self?.scheduleCaptureRestart() }
        session.didStart = { [weak self] in self?.lastSessionError = nil }
        session.didFail = { [weak self] error in self?.lastSessionError = error.localizedDescription }
        capture.setPaused(paused)
        session.wireCallbacks()

        sessions[id] = session
        updateActivity()
        do {
            // The opposite host can see this reservation before either side starts capture.
            // A connection that starts paused is checked when it shows something.
            if switchDirection || !paused, let ownerClientIP,
               await closesCircle?(ownerClientIP, switchDirection) == true, !switchDirection {
                throw ReverseControlActive()
            }
            guard sessions[id] != nil else { throw MediaError("Session closed.") }

            #if !REMOTEAPP_RELEASE_APP
            let fixedRateBps: Int? = capture.trace != nil &&
                ProcessInfo.processInfo.environment["REMOTEAPP_BENCHMARK_RATE"] == "fixed-6m" ? 6_000_000 : nil
            #else
            let fixedRateBps: Int? = nil
            #endif
            let options = MediaTransportOfferOptions(
                sdp: sdp,
                fps: fps,
                dataSaver: dataSaver,
                maxBitrateMbps: maxBitrateMbps,
                codec: codec,
                preferredCodec: preferredCodec,
                hdr: hdr && MediaColor.supportsHDR(displayID),
                hevcLevel: hevcLevel,
                audio: audio,
                hostIPs: hostIPs,
                direct: direct,
                fixedBenchmarkBitrateBps: fixedRateBps
            )
            let result = try await transport.negotiateOffer(options) { limits in
                session.startPreparing(displayID: displayID, fps: fps, limits: limits, maxSize: maxCaptureSize, showCursor: showCursor)
            }
            guard sessions[id] != nil else { throw MediaError("Session closed.") }
            if let clientID, !clientID.isEmpty {
                closeOtherClients(keeping: clientID, excluding: id)
            }
            return (id, result.sdp)
        } catch {
            close(sessionID: id)
            throw error
        }
    }

    func updateStream(sessionID: String, dataSaver: Bool? = nil, maxBitrateMbps: Int?, updateBitrate: Bool, fps: Int?, showCursor: Bool? = nil,
                      updateMaxSize: Bool = false, maxSize: (width: Int, height: Int)? = nil) async throws -> Bool {
        guard let session = sessions[sessionID] else { return false }
        if fps != nil || showCursor != nil || updateMaxSize {
            return try await session.serializedSwitch { [weak self] in
                guard let self, self.sessions[sessionID] === session else { return false }
                guard session.transport.updateStream(dataSaver: dataSaver, maxBitrateMbps: maxBitrateMbps, updateBitrate: updateBitrate, fps: fps) else {
                    return false
                }
                try await session.waitUntilPrepared()
                guard self.sessions[sessionID] === session else { return false }
                try await session.capture.update(fps: fps, showCursor: showCursor, updateMaxSize: updateMaxSize, maxSize: maxSize)
                return true
            }
        }
        return session.transport.updateStream(dataSaver: dataSaver, maxBitrateMbps: maxBitrateMbps, updateBitrate: updateBitrate, fps: fps)
    }

    func switchDisplay(sessionID: String, displayID: CGDirectDisplayID, dataSaver: Bool? = nil,
                       maxBitrateMbps: Int?, updateBitrate: Bool,
                       fps: Int?, showCursor: Bool? = nil, crop: WindowCrop? = nil) async throws -> Bool {
        guard let session = sessions[sessionID] else { return false }
        return try await session.serializedSwitch { [weak self] in
            guard let self, self.sessions[sessionID] === session else { return false }
            try await session.waitUntilPrepared()
            guard self.sessions[sessionID] === session else { return false }
            // Nothing leaves this Mac while the filter still shows the previous window.
            let resumed = session.capture.isPaused
            session.capture.setPaused(true)
            session.capture.crop = crop
            if session.capture.stream == nil {
                try await session.startMissingStream(displayID: displayID, fps: fps, showCursor: showCursor)
            } else {
                try await session.capture.switchDisplay(to: displayID, fps: fps, showCursor: showCursor)
            }
            guard self.sessions[sessionID] === session else { return false }
            guard session.transport.updateStream(dataSaver: dataSaver, maxBitrateMbps: maxBitrateMbps, updateBitrate: updateBitrate, fps: fps) else {
                return false
            }
            session.setDisplay(displayID)
            session.capture.setPaused(false)
            if resumed { self.checkCircle(sessionID) }
            session.displayKey = displayKey
            session.watchWindow()
            return true
        }
    }

    func setPaused(_ paused: Bool, sessionID: String) {
        guard let session = sessions[sessionID] else { return }
        let resumed = session.capture.isPaused && !paused
        session.capture.setPaused(paused)
        if resumed { checkCircle(sessionID) }
    }

    /// Checks a session that starts to show something in the background, and closes it when it closes a circle.
    private func checkCircle(_ sessionID: String) {
        guard let address = sessions[sessionID]?.ownerClientIP, let closesCircle else { return }
        Task { @MainActor [weak self] in
            guard await closesCircle(address, false), let self, let session = self.sessions[sessionID] else { return }
            session.sendMessage("reverse-control")
            self.close(sessionID: sessionID)
        }
    }

    func modeNeedsReconnect(sessionID: String, displayID: CGDirectDisplayID, width: Int, height: Int) -> Bool {
        guard let session = sessions[sessionID], session.displayID == displayID else { return false }
        return session.capture.exceedsCodecLevel(width: width, height: height)
    }

    func refreshDisplayGeometry(displayID: CGDirectDisplayID) async {
        for (id, session) in Array(sessions) where session.displayID == displayID {
            _ = try? await session.serializedSwitch { [weak self] in
                guard let self, self.sessions[id] === session else { return }
                try await session.waitUntilPrepared()
                guard self.sessions[id] === session else { return }
                try await session.capture.refreshGeometry()
            }
        }
    }

    // MARK: Privacy screen

    /// The viewer that turned it on. It keeps its id when it connects again.
    private var privacyViewer: String?

    private func viewerName(_ id: String, _ session: ActiveSession) -> String {
        session.clientID.flatMap { $0.isEmpty ? nil : $0 } ?? id
    }

    func setPrivacy(_ on: Bool, sessionID: String, computer: String) async throws -> Bool {
        guard let session = sessions[sessionID] else { return false }
        guard on else {
            privacyViewer = nil
            endPrivacy()
            return true
        }
        guard !PlatformPower.isScreenLocked else { throw PrivacyScreenError("screen-locked", "The screen is locked.") }
        let viewer = viewerName(sessionID, session)
        privacyViewer = viewer
        let screen = PrivacyScreen.shared
        do {
            try screen.prepare(computer: computer) { [weak self] in self?.isPrivacyWanted == true }
            // Nothing covers the desktop before the picture of this viewer leaves the cover out.
            try await refreshCapture(sessionID, session)
            try await Task.sleep(for: .milliseconds(100))
        } catch {
            privacyViewer = nil
            endPrivacy()
            NSLog("RemoteApp: the privacy screen did not turn on: %@", String(describing: error))
            if error is PrivacyScreenError || error is WindowGone { throw error }
            throw PrivacyScreenError("privacy-failed", error.localizedDescription)
        }
        guard screen.isOn, isPrivacyWanted else { return false }
        screen.reveal()
        // A connection that is ending or whose window is gone must not keep the cover away.
        Task { await refreshCaptures(except: sessionID) }
        return true
    }

    private var isPrivacyWanted: Bool {
        guard let privacyViewer else { return false }
        return sessions.contains { viewerName($0.key, $0.value) == privacyViewer }
    }

    /// Tells the viewer, unless it asked for the end itself.
    private func endPrivacy() {
        let viewer = privacyViewer
        privacyViewer = nil
        guard PrivacyScreen.shared.isOn else { return }
        PrivacyScreen.shared.turnOff()
        for (id, session) in sessions where viewerName(id, session) == viewer { session.sendMessage("privacy-off") }
        Task { await refreshCaptures() }
    }

    private func refreshCaptures(except sessionID: String? = nil) async {
        for (id, session) in Array(sessions) where id != sessionID {
            do { try await refreshCapture(id, session) } catch {
                NSLog("RemoteApp: a picture was not renewed for the privacy screen: %@", String(describing: error))
            }
        }
    }

    private func refreshCapture(_ id: String, _ session: ActiveSession) async throws {
        try await session.serializedSwitch { [weak self] in
            guard let self, self.sessions[id] === session else { return }
            try await session.waitUntilPrepared()
            guard self.sessions[id] === session else { return }
            try await session.capture.refreshGeometry()
        }
    }

    func broadcast(_ text: String) {
        for session in sessions.values {
            session.sendMessage(text)
        }
    }

    func broadcastBinary(_ data: Data) {
        for session in sessions.values {
            session.sendBinary(data)
        }
    }

    func enableAudio(sessionID: String, sdp: String) async throws -> String? {
        guard let session = sessions[sessionID] else { return nil }
        guard let answer = try await session.transport.renegotiateAudio(offerSDP: sdp) else { return nil }
        guard sessions[sessionID] != nil else { return nil }
        return answer
    }

    func stats(sessionID: String) async -> [String: Any]? {
        guard let session = sessions[sessionID] else { return nil }
        #if !REMOTEAPP_RELEASE_APP
        let includeExtended = session.capture.trace != nil
        #else
        let includeExtended = false
        #endif
        var result = await session.transport.stats(includeExtended: includeExtended)
        guard sessions[sessionID] === session else { return nil }
        if !session.direct, let viewerID = session.viewer?.ID,
           let path = TSAccess.connectionPath(for: viewerID, fallback: session.viewer?.networkPath) {
            result["networkPath"] = path
        }
        #if !REMOTEAPP_RELEASE_APP
        if includeExtended {
            result["hostMonoMs"] = FrameTrace.nowMs
            result["hostWallMs"] = Date().timeIntervalSince1970 * 1000
        }
        #endif
        return result
    }

    private func closeOtherClients(keeping clientID: String, excluding currentID: String) {
        let displaced = sessions.compactMap { (sessionID, session) -> (String, ActiveSession)? in
            guard sessionID != currentID, session.clientID != clientID else { return nil }
            return (sessionID, session)
        }
        for (sessionID, session) in displaced {
            session.sendMessage("session-replaced")
            close(sessionID: sessionID)
        }
    }

    func close(sessionID: String) {
        let removed = sessions.removeValue(forKey: sessionID)
        removed?.shutdown()
        if privacyViewer != nil, !isPrivacyWanted { endPrivacy() }
        updateActivity()
        if removed != nil && sessions.isEmpty {
            onAllSessionsClosed?()
        }
    }
}

@MainActor
private final class ActiveSession {
    private static let pictureReady = "video-ready".data(using: .utf8)!
    private static let requestKeyframe = "request-keyframe".data(using: .utf8)!

    let transport: TailRTCSession
    let capture: MediaCapture
    private(set) var displayID: CGDirectDisplayID
    let viewer: TSAccess.Node?
    let direct: Bool
    let ownerClientIP: String?
    let clientID: String?
    private let controls: PlatformInputSession

    var didFinish: (() -> Void)?
    var didCaptureStop: (() -> Void)?
    var didStart: (() -> Void)?
    var didFail: ((Error) -> Void)?

    private var connected = false
    private var captureStarted = false
    private var closed = false
    private var prepareTask: Task<Void, Error>?
    private var lastSwitchTask: Task<Void, Never>?
    private var cursorTask: Task<Void, Never>?
    private var windowTask: Task<Void, Never>?
    var displayKey: (CGDirectDisplayID) -> String = { String($0) }
    private var lastCursorShape: String?

    init(transport: TailRTCSession, capture: MediaCapture, displayID: CGDirectDisplayID, viewer: TSAccess.Node?, direct: Bool, ownerClientIP: String? = nil, clientID: String? = nil) {
        self.transport = transport
        self.capture = capture
        self.displayID = displayID
        self.viewer = viewer
        self.direct = direct
        self.ownerClientIP = ownerClientIP
        self.clientID = clientID
        self.controls = PlatformInputSession(display: displayID)
    }

    func setDisplay(_ newDisplayID: CGDirectDisplayID) {
        displayID = newDisplayID
        controls.setDisplay(newDisplayID)
    }

    func serializedSwitch<T>(_ body: @escaping @MainActor () async throws -> T) async throws -> T {
        let previous = lastSwitchTask
        let task = Task<T, Error> { @MainActor in
            _ = await previous?.value
            return try await body()
        }
        lastSwitchTask = Task { @MainActor in
            _ = try? await task.value
        }
        return try await task.value
    }

    func startPreparing(displayID: CGDirectDisplayID, fps: Int, limits: CaptureLimits, maxSize: (width: Int, height: Int)? = nil, showCursor: Bool) {
        prepareTask = Task { @MainActor [weak self] in
            guard let self, !self.closed else { throw MediaError("Session closed.") }
            do {
                try await self.capture.prepare(displayID: displayID, fps: fps, limits: limits, maxSize: maxSize, showCursor: showCursor)
                guard !self.closed, let stream = self.capture.stream else {
                    if let orphan = self.capture.detachStream() {
                        self.capture.removeOutput(from: orphan)
                    }
                    throw MediaError("Session closed.")
                }
                try await stream.startCapture()
                if self.closed {
                    try? await stream.stopCapture()
                    let detached = self.capture.detachStream() ?? stream
                    self.capture.removeOutput(from: detached)
                    throw MediaError("Session closed.")
                }
                self.captureStarted = true
                if self.connected {
                    self.capture.requestKeyframe()
                    self.didStart?()
                }
            } catch {
                if !self.closed {
                    self.didFail?(error)
                    NSLog("Capture start failed: %@", error.localizedDescription)
                    self.didFinish?()
                }
                throw error
            }
        }
    }

    /// Follow the shown window when it moves, resizes or closes.
    func watchWindow() {
        windowTask?.cancel()
        windowTask = nil
        guard capture.crop != nil else { return }
        windowTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(300))
                guard let self, !Task.isCancelled, !self.closed, let shown = self.capture.crop else { return }
                if self.capture.isPaused { continue }
                let windowID = shown.windowID
                let now = await Task.detached { AppWindows.crop(for: windowID) }.value
                guard !Task.isCancelled, !self.closed, self.capture.crop == shown else { continue }
                guard let now else {
                    if PlatformPower.isScreenLocked { continue } // still there, behind the lock screen
                    self.capture.setPaused(true)
                    self.sendMessage("window-closed:\(shown.id)")
                    return
                }
                guard now != shown else { continue }
                do {
                    try await self.serializedSwitch {
                        guard self.capture.crop == shown else { return }
                        if now.displayID == shown.displayID {
                            try await self.capture.move(to: now)
                        } else {
                            self.capture.crop = now
                            try await self.capture.switchDisplay(to: now.displayID)
                            self.setDisplay(now.displayID)
                        }
                    }
                } catch { continue }
                let payload = now.payload(displayKey: self.displayKey(now.displayID))
                if let data = try? JSONSerialization.data(withJSONObject: payload), let json = String(data: data, encoding: .utf8) {
                    self.sendMessage("window-rect:" + json)
                }
            }
        }
    }

    func waitUntilPrepared() async throws {
        try await prepareTask?.value
    }

    func restartCapture() async {
        guard !closed, prepareTask != nil else { return }
        _ = try? await serializedSwitch { [weak self] in
            guard let self, !self.closed, self.prepareTask != nil else { return }
            try await self.waitUntilPrepared()
            guard !self.closed else { return }
            try await self.recreateCaptureStream()
        }
    }

    func startMissingStream(displayID: CGDirectDisplayID, fps: Int?, showCursor: Bool?) async throws {
        guard !closed else { throw MediaError("Session closed.") }
        if fps != nil || showCursor != nil {
            try await capture.update(fps: fps, showCursor: showCursor)
        }
        capture.resetFrameStateForRestart()
        try await createAndStartStream(displayID: displayID)
    }

    private func createAndStartStream(displayID: CGDirectDisplayID) async throws {
        do {
            try await capture.reprepare(displayID: displayID)
            guard !closed, let newStream = capture.stream else {
                if let orphan = capture.detachStream() {
                    capture.removeOutput(from: orphan)
                }
                return
            }
            try await newStream.startCapture()
            if closed {
                try? await newStream.stopCapture()
                let detached = capture.detachStream() ?? newStream
                capture.removeOutput(from: detached)
                return
            }
            captureStarted = true
        } catch {
            if let failed = capture.detachStream() {
                capture.removeOutput(from: failed)
            }
            throw error
        }
    }

    private func recreateCaptureStream() async throws {
        if let oldStream = capture.detachStream() {
            if captureStarted {
                captureStarted = false
                try? await oldStream.stopCapture()
            }
            capture.removeOutput(from: oldStream)
        }
        capture.resetFrameStateForRestart()
        guard !closed else { return }

        let retryDelaysMs = [0, 350, 750, 1500]
        var lastError: Error?
        for delayMs in retryDelaysMs {
            if delayMs > 0 {
                try? await Task.sleep(for: .milliseconds(delayMs))
            }
            guard !closed else { return }
            do {
                try await createAndStartStream(displayID: displayID)
                return
            } catch {
                lastError = error
            }
        }
        if let lastError, !closed {
            didFail?(lastError)
            NSLog("Screen capture restart failed: %@", lastError.localizedDescription)
            didFinish?()
        }
    }

    func wireCallbacks() {
        capture.didStop = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.closed else { return }
                self.didCaptureStop?()
            }
        }
        let capture = self.capture
        transport.onFrameDropped = { [weak capture] in
            capture?.noteFrameDropped()
        }
        transport.onKeyframeRequest = { [weak capture] in
            capture?.requestKeyframe()
        }
        transport.onConnected = { [weak self] in
            guard let self, !self.closed, !self.connected else { return }
            self.connected = true
            if self.captureStarted {
                self.capture.requestKeyframe()
                self.didStart?()
            }
        }
        transport.onDisconnected = { [weak self] in
            self?.didFinish?()
        }
        controls.onTextFocus = { [weak self] frame in
            Task { @MainActor [weak self] in
                guard let self, !self.closed, self.connected else { return }
                self.sendBinary(frame)
            }
        }
        transport.inputSession = controls
        transport.onDataChannelOpen = { [weak self] label in
            guard let self, !self.closed, label == "input" else { return }
            self.startCursorPolling()
        }
        transport.onDataChannelMessage = { [weak self] data in
            guard let self, !self.closed else { return }
            if data == Self.pictureReady {
                self.capture.viewerHasPicture()
            } else if data == Self.requestKeyframe {
                self.capture.requestKeyframe()
            }
        }
    }

    func notifyDirectionChange() {
        sendMessage("direction-switched")
    }

    func sendMessage(_ text: String) {
        transport.sendDataChannelText(text)
    }

    func sendBinary(_ data: Data) {
        transport.sendDataChannelBinary(data)
    }

    func shutdown() {
        closed = true
        prepareTask?.cancel()
        prepareTask = nil
        cursorTask?.cancel()
        cursorTask = nil
        windowTask?.cancel()
        windowTask = nil
        capture.stop()
        transport.close()
        let stream = capture.detachStream()
        if captureStarted, let stream {
            captureStarted = false
            let capture = self.capture
            Task { @MainActor in
                try? await stream.stopCapture()
                capture.removeOutput(from: stream)
                #if !REMOTEAPP_RELEASE_APP
                capture.trace?.flush()
                #endif
            }
        } else if let stream {
            capture.removeOutput(from: stream)
        }
    }

    private func syncCursorShape() {
        let shape = MediaEngine.currentCursorShape()
        if shape != lastCursorShape,
           let frame = MediaEngine.cursorFrames[shape],
           transport.sendDataChannelBinary(frame) {
            lastCursorShape = shape
        }
    }

    private func startCursorPolling() {
        lastCursorShape = nil
        MediaEngine.resetCursorShapeCache()
        syncCursorShape()
        guard cursorTask == nil else { return }
        cursorTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(25))
                guard let self, !self.closed else { return }
                self.syncCursorShape()
            }
        }
    }
}
