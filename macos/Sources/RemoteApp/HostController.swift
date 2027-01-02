import AppKit
import IOKit

@MainActor
final class HostController {
    static var localDeviceID: String? { SettingsStore.localDeviceID }
    static let localDeviceType: String = {
        let battery = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSmartBattery"))
        if battery != IO_OBJECT_NULL {
            IOObjectRelease(battery)
            return "laptop"
        }
        return "desktop"
    }()
    let displays: PlatformDisplays
    let transfer = PlatformTransfer()
    let dropProbe = DropTargetProbe()
    var nativeFileDrag = NativeFileDrag()

    init(displays: PlatformDisplays? = nil) {
        self.displays = displays ?? PlatformDisplays()
    }
    lazy var pasteAtAction: @MainActor (_ normX: Double, _ normY: Double, _ displayID: CGDirectDisplayID) async -> Bool = { [weak self] normX, normY, displayID in
        guard let self else { return false }
        return await self.dropProbe.pasteAt(normX: normX, normY: normY, displayID: displayID)
    }
    var deviceName: String { Host.current().localizedName ?? "Mac" }
    var access: TSAccess?
    private(set) var retainsRemoteOrigin = false

    func applyTailnetResult(_ result: Result<TSAccess, Error>, server: HostHTTPServer) async {
        switch result {
        case .success(let access):
            await server.setRemoteURL(access.url)
            retainsRemoteOrigin = true
            self.access = access
            networkError = access.online ? nil : TSAccess.AccessError.reconnecting.errorDescription
        case .failure(let error):
            if TSAccess.preservesRemoteOriginOnError(error) {
                await server.markRemoteUnavailable()
            } else {
                await server.setRemoteURL(nil)
                retainsRemoteOrigin = false
            }
            access = nil
            networkError = error.localizedDescription
        }
    }

    var peersDiscoverer: (@Sendable ([TSAccess.Node], Bool) async throws -> [[String: Any]])?
    /// Asks Tailscale which computers are there now. `access` keeps the answer from the last sync, which can be days old.
    /// Set only by tests, in place of the search on the EasyTier network.
    var easyTierDiscoverer: (@Sendable (Bool) async -> [[String: Any]])?
    var peersReader: (@Sendable () async throws -> [TSAccess.Node])?
    private var peersReadAt: ContinuousClock.Instant?
    var networkError: String?
    var displayError: String?
    /// Questions of this host that are under way, see ControlChain.
    var chainTokens: Set<String> = []
    var directConfig: DirectNetworkConfig = SettingsStore.loadDirectNetwork()
    private var directListening = false
    var directError: String?
    var onDirectConfigChanged: ((DirectNetworkConfig, @escaping @MainActor (Error?) -> Void) -> Void)?
    private var directUpdating = false
    private var directWaiters: [@MainActor () -> Void] = []
    var restoreTask: Task<Void, Never>?
    private var restoreTaskID: UInt64 = 0
    var displayRestoreDelay: Duration = .seconds(3)
    lazy var media: MediaEngine = {
        let engine = MediaEngine()
        engine.displayKey = { [weak self] id in self?.displays.stableID(id) ?? String(id) }
        engine.closesCircle = { [weak self] viewer, end in await self?.closesCircle(viewer, end: end) ?? false }
        engine.onAllSessionsClosed = { [weak self] in
            self?.scheduleDisplayRestore()
        }
        engine.onSessionCountChanged = { [weak self] count in
            if count > 0 { self?.cancelDisplayRestore() }
            self?.transfer.setWatching(count > 0)
        }
        transfer.onClipboardEvent = { [weak engine] frame in
            engine?.broadcastBinary(frame)
        }
        AppUpdater.shared.onStateChanged = { [weak engine] update in
            if let frame = BinaryControlFrame.encodeHostUpdate(from: update) {
                engine?.broadcastBinary(frame)
            }
        }
        return engine
    }()

    private func cancelDisplayRestore() {
        restoreTask?.cancel()
    }

    func waitForCancelledDisplayRestore() async {
        while let task = restoreTask {
            task.cancel()
            await task.value
        }
    }

    func scheduleDisplayRestore() {
        let previous = restoreTask
        previous?.cancel()
        restoreTaskID &+= 1
        let id = restoreTaskID
        let delay = displayRestoreDelay
        restoreTask = Task { @MainActor [weak self] in
            defer {
                if self?.restoreTaskID == id { self?.restoreTask = nil }
            }
            if let previous { await previous.value }
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled, self.restoreTaskID == id, self.media.sessionCount == 0 else { return }
            await self.displays.restoreMatchedModes()
        }
    }

    @inline(never)
    private func buildNextDirectConfig(enabled: Bool?, port: UInt16?, rotateToken: Bool, password: String?, tailnetOpen: Bool?) throws -> DirectNetworkConfig {
        var next = directConfig
        if let enabled { next.enabled = enabled }
        if let port {
            guard DirectNetworkConfig.isValidPort(port) else {
                throw PlatformError("Direct port must be between 1024 and 65535 (excluding 7543 and 17591).", status: 400)
            }
            next.port = port
        }
        if let password {
            guard let record = DirectNetworkConfig.passwordRecord(password) else {
                throw PlatformError("The password must be 8 to 128 characters.", status: 400)
            }
            next.password = record
        }
        if let tailnetOpen { next.tailnetOpen = tailnetOpen }
        guard next.tailnetOpen || !next.password.isEmpty else {
            throw PlatformError("Set a password first.", status: 400)
        }
        if password != nil || tailnetOpen != nil { next.chosen = true }
        if rotateToken || password != nil || (next.enabled && next.token.isEmpty) {
            next.renewToken()
        }
        return next
    }

    func updateDirect(
        enabled: Bool? = nil,
        port: UInt16? = nil,
        rotateToken: Bool = false,
        password: String? = nil,
        tailnetOpen: Bool? = nil,
        completion: @escaping @MainActor (Result<DirectNetworkConfig, Error>) -> Void
    ) {
        if directUpdating {
            directWaiters.append { [weak self] in
                guard let self else {
                    completion(.failure(PlatformError("Host unavailable.", status: 500)))
                    return
                }
                self.runUpdateDirect(enabled: enabled, port: port, rotateToken: rotateToken, password: password, tailnetOpen: tailnetOpen, completion: completion)
            }
            return
        }
        directUpdating = true
        runUpdateDirect(enabled: enabled, port: port, rotateToken: rotateToken, password: password, tailnetOpen: tailnetOpen, completion: completion)
    }

    private func finishDirectUpdate() {
        if directWaiters.isEmpty {
            directUpdating = false
        } else {
            let next = directWaiters.removeFirst()
            next()
        }
    }

    private func runUpdateDirect(
        enabled: Bool?,
        port: UInt16?,
        rotateToken: Bool,
        password: String?,
        tailnetOpen: Bool?,
        completion: @escaping @MainActor (Result<DirectNetworkConfig, Error>) -> Void
    ) {
        let next: DirectNetworkConfig
        do {
            next = try buildNextDirectConfig(enabled: enabled, port: port, rotateToken: rotateToken, password: password, tailnetOpen: tailnetOpen)
        } catch {
            directError = error.localizedDescription
            finishDirectUpdate()
            completion(.failure(error))
            return
        }
        let applySave: @MainActor (Error?) -> Void = { [weak self] changeError in
            guard let self else {
                completion(.failure(changeError ?? PlatformError("Host unavailable.", status: 500)))
                return
            }
            if let changeError {
                self.directError = changeError.localizedDescription
                self.finishDirectUpdate()
                completion(.failure(changeError))
                return
            }
            do {
                try SettingsStore.saveDirectNetwork(next)
                if !next.enabled || next.token != self.directConfig.token {
                    self.media.endDirectViewers()
                }
                // Whoever got in under the old rules signs in again.
                if !next.tailnetOpen, self.directConfig.tailnetOpen || next.token != self.directConfig.token {
                    self.media.endTailnetViewers()
                }
                self.directListening = next.enabled
                self.directConfig = next
                self.directError = nil
                self.finishDirectUpdate()
                completion(.success(next))
            } catch {
                let saveError = error
                let rollbackDone: @MainActor (Error?) -> Void = { [weak self] _ in
                    self?.directError = saveError.localizedDescription
                    self?.finishDirectUpdate()
                    completion(.failure(saveError))
                }
                if let onChanged = self.onDirectConfigChanged {
                    onChanged(self.directConfig, rollbackDone)
                } else {
                    rollbackDone(nil)
                }
            }
        }
        if let onChanged = onDirectConfigChanged {
            onChanged(next, applySave)
        } else {
            applySave(nil)
        }
    }

    func directStatusPayload(includeToken: Bool) -> [String: Any] {
        let ifaces = DirectNetwork.interfaces()
        let addresses = ifaces.map { iface -> [String: Any] in
            var row: [String: Any] = [
                "interface": iface.name,
                "address": iface.address,
                "label": iface.label,
                "url": DirectNetwork.baseURL(ip: iface.address, port: directConfig.port)
            ]
            if iface.isEasyTier { row["kind"] = "easytier" }
            if includeToken && !directConfig.token.isEmpty {
                row["shareUrl"] = DirectNetwork.shareURL(ip: iface.address, port: directConfig.port, token: directConfig.token)
                row["qrUrl"] = DirectNetwork.qrURL(ip: iface.address, port: directConfig.port, token: directConfig.token)
            }
            return row
        }
        var payload: [String: Any] = [
            "enabled": directConfig.enabled,
            "listening": directListening,
            "port": Int(directConfig.port),
            "addresses": addresses
        ]
        if let directError { payload["error"] = directError }
        if includeToken {
            payload["tailnetOpen"] = directConfig.tailnetOpen
            payload["passwordSet"] = !directConfig.password.isEmpty
            payload["chosen"] = directConfig.chosen
        }
        if includeToken && !directConfig.token.isEmpty {
            payload["token"] = directConfig.token
            payload["urls"] = ifaces.map { DirectNetwork.shareURL(ip: $0.address, port: directConfig.port, token: directConfig.token) }
        }
        return payload
    }

    /// What the window shows of EasyTier. The addresses are in the direct status, marked with their kind.
    func easyTierStatusPayload() -> [String: Any] {
        let own = EasyTier.networks().first
        var payload: [String: Any] = ["running": own != nil]
        payload["ipv4"] = own?.address
        return payload
    }

    func isSameDeviceRequest(_ req: HostRequest) -> Bool {
        if req.local { return true }
        if req.direct { return false }
        return req.clientIP.map { access?.addresses.contains($0) == true } == true
    }

    func handle(_ req: HostRequest) async -> HostResponse {
        do {
            if let syncPayload = try handleSyncRoute(req) {
                return try .json(syncPayload)
            }
            if req.path == "/api/apps" || req.path.hasPrefix("/api/apps/") {
                return try await handleApps(req)
            }
            if req.path == "/api/control-state", req.method == "GET" || req.method == "POST" {
                return try .json(try await handleControlState(req))
            }
            let response: Any
            switch (req.method, req.path) {
            case ("GET", "/api/status"):
                AppUpdater.shared.checkIfStale()
                let system = await PlatformStatusCache.shared.snapshot()
                let sessions = await media.sessionSummaries(displayKey: displays.stableID)
                response = buildStatusPayload(req, sessions: sessions, system: system)
            case ("GET", "/api/peers"):
                guard !req.direct else { throw PlatformError("Tailnet access required.", status: 403) }
                // The list belongs to the person at this computer. Viewers bring their own.
                guard req.local else {
                    response = [[String: Any]]()
                    break
                }
                let forceRefresh = req.query["refresh"] == "1"
                var nodes: [TSAccess.Node] = []
                if let access, access.online { nodes = await currentPeers(access, fresh: forceRefresh) }
                // What Tailscale knows of each one, without asking any of them.
                if req.query["paths"] == "1" {
                    response = nodes.compactMap { node -> [String: Any]? in
                        guard let url = node.url else { return nil }
                        var row: [String: Any] = ["id": node.ID, "url": url.absoluteString, "os": node.OS, "online": node.Online]
                        row["ip"] = node.TailscaleIPs?.first
                        row["networkPath"] = node.activeNetworkPath
                        row["lastSeen"] = node.LastSeen
                        return row
                    }
                    break
                }
                // Both networks are searched at the same time.
                let ports = Array(Set([DirectNetworkConfig.defaultPort, directConfig.port]))
                let search = easyTierDiscoverer ?? { fresh in await EasyTier.peers(ports: ports, fresh: fresh) }
                let easyTier = Task { PeerRows(rows: await search(forceRefresh)) }
                var rows: [[String: Any]] = []
                if nodes.isEmpty {
                    // Tailscale is off or has no other computer.
                } else if let peersDiscoverer {
                    rows = try await peersDiscoverer(nodes, forceRefresh)
                } else {
                    rows = try await PeerDiscovery.discoverJSONPayload(
                        nodes: nodes,
                        forceRefresh: forceRefresh
                    )
                }
                response = rows + (await easyTier.value.rows)
            case ("POST", "/api/wake"):
                response = try await handleWake(req)
            case ("POST", "/api/update/check"):
                guard req.local else { throw PlatformError("Local access required.", status: 403) }
                let checkError: String? = await withCheckedContinuation { cont in
                    AppUpdater.shared.checkForUpdates(manual: true, showAlerts: false) { cont.resume(returning: $0) }
                }
                var payload: [String: Any] = ["ok": checkError == nil, "update": AppUpdater.shared.remoteStatusPayload()]
                if let checkError { payload["error"] = checkError }
                response = payload
            case ("GET", "/api/plugins"), ("POST", "/api/plugins"):
                guard req.local else { throw PlatformError("Local access required.", status: 403) }
                if req.method == "POST" {
                    let body = try JSONObject.decode(req.body)
                    try await PluginManager.shared.act(body["action"] as? String ?? "", id: body["id"] as? String ?? "")
                }
                response = PluginManager.shared.state()
            case ("POST", "/api/settings"):
                response = try await handleSettingsPost(req)
            case (_, "/api/privacy/picture"):
                guard req.local else { throw PlatformError("Local access required.", status: 403) }
                switch req.method {
                case "GET":
                    guard let jpeg = try? Data(contentsOf: PrivacyScreen.pictureURL) else {
                        throw PlatformError("No picture chosen.", status: 404)
                    }
                    return HostResponse(status: 200, type: "image/jpeg", body: jpeg)
                case "POST": try PrivacyScreen.savePicture(req.body)
                case "DELETE": try PrivacyScreen.removePicture()
                default: throw PlatformError("Unknown endpoint.", status: 404)
                }
                response = ["ok": true]
            case ("POST", "/api/direct"):
                let parsed = try parseDirectPost(req)
                _ = try await withCheckedThrowingContinuation { (cont: CheckedContinuation<DirectNetworkConfig, Error>) in
                    updateDirect(
                        enabled: parsed.enabled, port: parsed.port, rotateToken: parsed.rotateToken,
                        password: parsed.password, tailnetOpen: parsed.tailnetOpen
                    ) { cont.resume(with: $0) }
                }
                response = directStatusPayload(includeToken: true)
            case ("POST", "/api/offer"):
                AppUpdater.shared.checkIfStale()
                response = try await handleOffer(req)
            case ("POST", let p) where p.hasPrefix("/api/sessions/"):
                response = try await handleSessionPost(req)
            case ("GET", let p) where p.hasPrefix("/api/sessions/") && p.hasSuffix("/stats"):
                let path = p.split(separator: "/")
                guard path.count == 4 else {
                    throw PlatformError("Session closed.", status: 404)
                }
                let sessionID = String(path[2])
                try authorizeSessionAccess(req, sessionID: sessionID)
                guard let stats = await media.stats(sessionID: sessionID) else {
                    throw PlatformError("Session closed.", status: 404)
                }
                response = stats
            case ("GET", "/api/drop-target"), ("POST", "/api/drop-target"):
                response = try await handleDropTarget(req)
            case ("POST", "/api/clipboard"):
                response = try await handleClipboardPost(req)
            case ("POST", "/api/displays"):
                response = try await handleDisplaysPost(req)
            case ("DELETE", let p) where p.hasPrefix("/api/displays/"):
                response = try await handleDisplayDelete(req)
            case ("POST", let p) where p.hasPrefix("/api/displays/") && p.hasSuffix("/mode"):
                response = try await handleDisplayModePost(req)
            default:
                throw PlatformError("Unknown endpoint.", status: 404)
            }
            return try .json(response)
        } catch is ReverseControlActive {
            return .error("Another device is already controlling this host.", status: 409, code: "reverse-control")
        } catch let error as WindowGone {
            return .error(error.localizedDescription, status: 404, code: "window-closed")
        } catch let error as PrivacyScreenError {
            return .error(error.localizedDescription, status: 409, code: error.code)
        } catch let error as PlatformError {
            return .error(error.localizedDescription, status: error.status)
        } catch {
            return .error(error.localizedDescription, status: 500)
        }
    }

    /// A computer that was asleep when this one last synced would otherwise stay offline here until the next sync.
    private func currentPeers(_ known: TSAccess, fresh: Bool) async -> [TSAccess.Node] {
        if !fresh, let peersReadAt, .now - peersReadAt < .seconds(5) { return known.peers }
        guard let peersReader, let nodes = try? await peersReader() else { return known.peers }
        peersReadAt = .now
        if let access {
            self.access = TSAccess(url: access.url, addresses: access.addresses, peers: nodes, online: access.online)
        }
        return nodes
    }

    func wakeablePeersPayload(localLANs: [LANInterface], wolCacheURL: URL = SettingsStore.defaultURL) -> [[String: Any]] {
        guard !localLANs.isEmpty else { return [] }
        let cached = WakeOnLAN.loadCachedPeers(from: wolCacheURL)
        guard !cached.isEmpty else { return [] }
        let peersByID = Dictionary(uniqueKeysWithValues: (access?.peers ?? []).map { ($0.ID, $0) })
        return cached.values
            .compactMap { entry -> [String: Any]? in
                let node = peersByID[entry.id]
                guard node?.Online != true else { return nil }
                var matchedTarget: LANInterface?
                var matchedLocal: LANInterface?
                for iface in entry.lan {
                    if let local = WakeOnLAN.findMatchingLAN(interfaces: localLANs, subnet: iface.subnet, ip: iface.ip) {
                        matchedTarget = iface
                        matchedLocal = local
                        break
                    }
                }
                guard let matched = matchedTarget, let local = matchedLocal else { return nil }
                let broadcast = local.broadcast.isEmpty ? matched.broadcast : local.broadcast
                var item: [String: Any] = [
                    "id": entry.id,
                    "name": entry.name,
                    "mac": matched.mac,
                    "broadcast": broadcast,
                    "subnet": matched.subnet
                ]
                if let dt = entry.deviceType, !dt.isEmpty { item["deviceType"] = dt }
                if let rawLastSeen = node?.LastSeen, PeerDiscovery.parseRFC3339(rawLastSeen) != nil {
                    item["lastSeen"] = rawLastSeen
                }
                return item
            }
            .insertionSorted {
                let lhs = ($0["name"] as? String) ?? ""
                let rhs = ($1["name"] as? String) ?? ""
                return lhs.localizedStandardCompare(rhs) == .orderedAscending
            }
    }
}

/// Finished JSON rows, handed from one task to another and never changed.
private struct PeerRows: @unchecked Sendable {
    let rows: [[String: Any]]
}
