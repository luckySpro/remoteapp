import Darwin
import Foundation
import XCTest
@testable import RemoteApp

final class PeersAuthTests: XCTestCase {
    private var root: URL!
    private var server: HostHTTPServer?
    private var runTask: Task<Void, Error>?

    override func tearDown() async throws {
        if let server { await server.stop() }
        runTask?.cancel()
        server = nil
        runTask = nil
        if let root { try? FileManager.default.removeItem(at: root) }
        root = nil
        try await super.tearDown()
    }

    func testReverseControlProbesOnlyDesktopViewers() async throws {
        let (fd, port) = boundLoopbackSocket()
        XCTAssertEqual(Darwin.listen(fd, 4), 0)
        let listener = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .global())
        let probed = Locked(false)
        listener.setEventHandler {
            let client = Darwin.accept(fd, nil, nil)
            probed.value = true
            Darwin.close(client)
        }
        listener.setCancelHandler { Darwin.close(fd) }
        listener.resume()
        defer { listener.cancel() }

        for os in ["iOS", "android", "macOS"] {
            let viewer = try XCTUnwrap(TSAccess.Node(dictionary: [
                "ID": "viewer", "DNSName": "127.0.0.1.", "OS": os, "Online": true
            ]))
            let error = await withCheckedContinuation { continuation in
                PeerDiscovery.checkControlDirection(viewer, switchDirection: false, port: Int(port)) {
                    continuation.resume(returning: $0)
                }
            }
            XCTAssertNil(error)
            XCTAssertEqual(probed.value, os == "macOS", os)
        }
    }

    private func boundLoopbackSocket() -> (Int32, UInt16) {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        XCTAssertGreaterThanOrEqual(fd, 0)
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        addr.sin_port = 0
        let bound = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        XCTAssertEqual(bound, 0)
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        let got = withUnsafeMutablePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                getsockname(fd, $0, &len)
            }
        }
        XCTAssertEqual(got, 0)
        return (fd, UInt16(bigEndian: addr.sin_port))
    }

    private func request(
        _ path: String,
        method: String = "GET",
        hostHeader: String,
        headers: [String: String] = [:],
        body: Data = Data(),
        on port: UInt16
    ) throws -> WireResponse {
        let client = try TCPClient(host: "127.0.0.1", port: port)
        var lines = ["\(method) \(path) HTTP/1.1", "Host: \(hostHeader)", "Connection: close"]
        for (k, v) in headers { lines.append("\(k): \(v)") }
        if !body.isEmpty { lines.append("Content-Length: \(body.count)") }
        try client.write(lines.joined(separator: "\r\n") + "\r\n\r\n")
        if !body.isEmpty { try client.write(body) }
        return try client.response()
    }

    private func assertPeerPayload(_ data: Data) throws {
        let obj = try JSONSerialization.jsonObject(with: data)
        let arr = try XCTUnwrap(obj as? [[String: Any]])
        XCTAssertEqual(arr.count, 2)
        let row = try XCTUnwrap(arr.first { $0["id"] as? String == "peer-1" })
        XCTAssertEqual(row["deviceId"] as? String, "01234567-89ab-cdef-0123-456789abcdef")
        XCTAssertEqual(row["name"] as? String, "Studio")
        XCTAssertEqual(row["dns"] as? String, "studio.ts.net")
        XCTAssertEqual(row["os"] as? String, "macOS")
        XCTAssertEqual(row["url"] as? String, "https://studio.ts.net:7543")
        XCTAssertEqual(row["deviceType"] as? String, "desktop")
        XCTAssertEqual(row["available"] as? Bool, true)
        XCTAssertEqual(row["canWake"] as? Bool, true)
        XCTAssertEqual(row["viewing"] as? Bool, false)

        let legacyRow = try XCTUnwrap(arr.first { $0["id"] as? String == "peer-legacy" })
        XCTAssertNil(legacyRow["deviceId"])
    }

    func testPeersEndpointAuthBoundaries() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-peers-auth-\(UUID())")
        let webRoot = root.appendingPathComponent("web")
        try FileManager.default.createDirectory(at: webRoot, withIntermediateDirectories: true)
        try Data("<html></html>".utf8).write(to: webRoot.appendingPathComponent("index.html"))

        let sampleNode = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "peer-1",
            "HostName": "Studio",
            "DNSName": "studio.ts.net.",
            "OS": "macOS",
            "Online": true,
            "TailscaleIPs": ["100.64.0.20"],
        ]))
        let legacyNode = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "peer-legacy",
            "HostName": "Legacy",
            "DNSName": "legacy.ts.net.",
            "OS": "linux",
            "Online": true,
            "TailscaleIPs": ["100.64.0.21"],
        ]))
        let samplePeer = DesktopPeer(
            id: "peer-1",
            deviceId: "01234567-89ab-cdef-0123-456789abcdef",
            name: "Studio",
            hostName: "Studio",
            available: true,
            latencyMs: 8,
            networkPath: "direct",
            viewing: false,
            deviceType: "desktop",
            url: URL(string: "https://studio.ts.net:7543"),
            lan: [LANInterface(mac: "aa:bb:cc:dd:ee:ff", ip: "192.168.1.20", broadcast: "192.168.1.255", subnet: "192.168.1.0/24")]
        )
        let legacyPeer = DesktopPeer(
            id: "peer-legacy",
            name: "Legacy",
            hostName: "Legacy",
            available: true,
            latencyMs: 12,
            networkPath: "direct",
            viewing: false,
            deviceType: "desktop",
            url: URL(string: "https://legacy.ts.net:7543")
        )

        let (fd, directPort) = boundLoopbackSocket()
        Darwin.close(fd)
        let directToken = "A3K9M7"
        let host = await MainActor.run { () -> HostController in
            let controller = HostController()
            controller.access = TSAccess(
                url: URL(string: "https://mac.ts.net:7543")!,
                addresses: ["100.64.0.10"],
                peers: [sampleNode, legacyNode]
            )
            controller.directConfig = DirectNetworkConfig(enabled: true, port: directPort, token: directToken)
            controller.peersDiscoverer = { nodes, _ in
                PeerDiscovery.peersJSONPayload(peers: [samplePeer, legacyPeer], nodes: nodes)
            }
            return controller
        }

        final class ProxyGate: @unchecked Sendable {
            let lock = NSLock()
            var trusted = true
        }
        let proxyGate = ProxyGate()

        let srv = HostHTTPServer(
            webRoot: webRoot,
            port: 0,
            handler: { req in await host.handle(req) },
            createUpload: { _, _, _, _, _, _ in throw PlatformError("unused", status: 500) },
            downloadLookup: { _ in nil },
            tailscaleProxyVerifier: { _, _, _ in
                proxyGate.lock.withLock { proxyGate.trusted }
            }
        )
        server = srv
        await srv.setRemoteURL(URL(string: "https://mac.ts.net:7543")!)
        runTask = Task { try await srv.run() }
        try await srv.waitUntilListening()
        let listeningPort = await srv.listeningPort
        let mainPort = try XCTUnwrap(listeningPort)
        try await srv.configureDirect(DirectNetworkConfig(enabled: true, port: directPort, token: directToken))

        // 1. Local panel request -> 200
        let localResp = try request(
            "/api/peers",
            hostHeader: "127.0.0.1:\(mainPort)",
            headers: ["X-RemoteApp-Local": srv.localKey],
            on: mainPort
        )
        XCTAssertEqual(localResp.status, 200)
        try assertPeerPayload(localResp.body)

        let deviceResp = try request(
            "/api/device",
            hostHeader: "127.0.0.1:\(mainPort)",
            headers: ["X-RemoteApp-Local": srv.localKey],
            on: mainPort
        )
        XCTAssertEqual(deviceResp.status, 200)
        let deviceDict = try XCTUnwrap(try JSONSerialization.jsonObject(with: deviceResp.body) as? [String: Any])
        let deviceId = try XCTUnwrap(deviceDict["deviceId"] as? String)
        XCTAssertTrue(SettingsStore.isValidDeviceID(deviceId))

        let statusResp = try request(
            "/api/status",
            hostHeader: "127.0.0.1:\(mainPort)",
            headers: ["X-RemoteApp-Local": srv.localKey],
            on: mainPort
        )
        XCTAssertEqual(statusResp.status, 200)
        let statusDict = try XCTUnwrap(try JSONSerialization.jsonObject(with: statusResp.body) as? [String: Any])
        XCTAssertEqual(statusDict["deviceId"] as? String, deviceId)

        // 2. Tailscale-authenticated remote request -> 200, but no other computer is named
        let tsResp = try request(
            "/api/peers",
            hostHeader: "mac.ts.net:7543",
            headers: ["X-Forwarded-For": "100.64.0.99"],
            on: mainPort
        )
        XCTAssertEqual(tsResp.status, 200)
        XCTAssertEqual((try JSONSerialization.jsonObject(with: tsResp.body) as? [Any])?.count, 0)

        // 3. Direct Network authenticated remote request -> 403
        let directAuthResp = try request(
            "/api/peers",
            hostHeader: "127.0.0.1:\(directPort)",
            headers: ["Cookie": "ra_direct=\(directToken)"],
            on: directPort
        )
        XCTAssertEqual(directAuthResp.status, 403)

        // 4. Direct Network unauthenticated remote request -> 401
        let directUnauthResp = try request(
            "/api/peers",
            hostHeader: "127.0.0.1:\(directPort)",
            on: directPort
        )
        XCTAssertEqual(directUnauthResp.status, 401)

        // 5. Unauthenticated / untrusted remote requests on main listener -> 403
        let noXFF = try request("/api/peers", hostHeader: "mac.ts.net:7543", on: mainPort)
        XCTAssertEqual(noXFF.status, 403)

        let wrongHost = try request(
            "/api/peers",
            hostHeader: "other.ts.net:7543",
            headers: ["X-Forwarded-For": "100.64.0.99"],
            on: mainPort
        )
        XCTAssertEqual(wrongHost.status, 403)

        let funnel = try request(
            "/api/peers",
            hostHeader: "mac.ts.net:7543",
            headers: ["X-Forwarded-For": "100.64.0.99", "Tailscale-Funnel-Request": "?1"],
            on: mainPort
        )
        XCTAssertEqual(funnel.status, 403)

        proxyGate.lock.withLock { proxyGate.trusted = false }
        let untrustedProxy = try request(
            "/api/peers",
            hostHeader: "mac.ts.net:7543",
            headers: ["X-Forwarded-For": "100.64.0.99"],
            on: mainPort
        )
        XCTAssertEqual(untrustedProxy.status, 403)
        proxyGate.lock.withLock { proxyGate.trusted = true }

        // 6. Local-only admin route remains rejected (403) for Tailscale remote viewers
        let remoteDirectPost = try request(
            "/api/direct",
            method: "POST",
            hostHeader: "mac.ts.net:7543",
            headers: [
                "X-Forwarded-For": "100.64.0.99",
                "Origin": "https://mac.ts.net:7543",
                "Content-Type": "application/json",
            ],
            body: Data("{\"enabled\":false}".utf8),
            on: mainPort
        )
        XCTAssertEqual(remoteDirectPost.status, 403)

        // 7. Tailscale with a password: same sign-in as Direct Network, device exchange stays open.
        let record = try XCTUnwrap(DirectNetworkConfig.passwordRecord("correct-horse"))
        try await srv.configureDirect(DirectNetworkConfig(
            enabled: false, port: directPort, token: "secret-cookie", tailnetOpen: false, chosen: true, password: record
        ))
        func tailnet(_ path: String, _ headers: [String: String] = [:], method: String = "GET", body: String = "") throws -> WireResponse {
            var all = ["X-Forwarded-For": "100.64.0.99"]
            for (key, value) in headers { all[key] = value }
            return try request(path, method: method, hostHeader: "mac.ts.net:7543", headers: all, body: Data(body.utf8), on: mainPort)
        }
        let post = ["Origin": "https://mac.ts.net:7543", "Content-Type": "application/json"]
        XCTAssertEqual(try tailnet("/api/peers").status, 401)
        XCTAssertEqual(try tailnet("/api/device").status, 200)
        XCTAssertEqual(try tailnet("/api/auth", post, method: "POST", body: "{\"token\":\"wrong-horse\"}").status, 401)
        XCTAssertEqual(try tailnet("/api/auth", post, method: "POST", body: "{\"token\":\"correct-horse\"}").status, 200)
        XCTAssertEqual(try tailnet("/t/correct-horse").status, 302)
        XCTAssertEqual(try tailnet("/api/peers", ["Cookie": "ra_direct=secret-cookie"]).status, 200)
    }

    func testPasswordRecordsMatchTheOtherSystems() throws {
        // Same vector as windows/tests/test_direct_network.cpp.
        let shared = "1000$00112233445566778899aabbccddeeff$c225953d65bfe30ec3edd9dc67879b82882f3706a5f9bde4230f3efc0de39e27"
        XCTAssertTrue(DirectNetworkConfig.passwordMatches("correct horse", record: shared))
        XCTAssertFalse(DirectNetworkConfig.passwordMatches("correct horsf", record: shared))
        XCTAssertFalse(DirectNetworkConfig.passwordMatches("correct horse", record: ""))
        XCTAssertNil(DirectNetworkConfig.passwordRecord("short"))

        root = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-password-\(UUID())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent("settings.json")
        var config = DirectNetworkConfig(enabled: true, tailnetOpen: false, chosen: true, password: shared)
        config.renewToken()
        XCTAssertEqual(config.token.count, 32)
        try SettingsStore.saveDirectNetwork(config, to: file)
        let loaded = SettingsStore.loadDirectNetwork(from: file, tailscaleInstalled: { true })
        XCTAssertFalse(loaded.tailnetOpen)
        XCTAssertTrue(loaded.chosen)
        XCTAssertTrue(loaded.accepts("correct horse"))
        XCTAssertTrue(loaded.accepts(config.token))

        // Without a password the gate can never close.
        try Data("{\"directNetwork\":{\"enabled\":true,\"port\":7544,\"token\":\"A3K9M7\",\"tailnetOpen\":false}}".utf8).write(to: file)
        XCTAssertTrue(SettingsStore.loadDirectNetwork(from: file, tailscaleInstalled: { true }).tailnetOpen)
    }

    func testConcurrentDiscoveryPreservesEachCallersRecentPeersAndNodes() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-peer-discovery-\(UUID())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let cache = root.appendingPathComponent("settings.json")
        let probing = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "probing", "DNSName": "192.0.2.1", "OS": "macOS", "Online": true,
        ]))
        let offline = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "recent", "DNSName": "studio.ts.net.", "OS": "macOS", "Online": false,
            "LastSeen": "2026-12-20T12:00:00Z",
        ]))
        let other = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "other", "DNSName": "office.ts.net.", "OS": "windows", "Online": false,
        ]))
        XCTAssertTrue(WakeOnLAN.loadCachedPeers(from: cache).isEmpty)
        let endpoint = expectation(description: "Peer endpoint discovery")
        let hub = expectation(description: "Hub discovery")
        let menu = expectation(description: "Menu discovery")
        PeerDiscovery.discover(recent: [:], nodes: [probing, offline], wolCacheURL: cache) { result in
            XCTAssertEqual(try? result.get(), [])
            endpoint.fulfill()
        }
        PeerDiscovery.discover(recent: [offline.ID: "Studio"], nodes: [offline], wolCacheURL: cache) { result in
            let peers = try? result.get()
            XCTAssertEqual(peers?.map(\.id), [offline.ID])
            XCTAssertEqual(peers?.first?.hostName, "Studio")
            XCTAssertEqual(peers?.first?.available, false)
            XCTAssertEqual(peers?.first?.canWake, false)
            XCTAssertEqual(peers?.first?.lastSeen, PeerDiscovery.parseRFC3339(offline.LastSeen))
            hub.fulfill()
        }
        PeerDiscovery.discover(recent: [other.ID: "Office"], nodes: [other], wolCacheURL: cache) { result in
            let peers = try? result.get()
            XCTAssertEqual(peers?.map(\.id), [other.ID])
            XCTAssertEqual(peers?.first?.hostName, "Office")
            menu.fulfill()
        }
        await fulfillment(of: [endpoint, hub, menu], timeout: 10)
        let payload = try await PeerDiscovery.discoverJSONPayload(nodes: [probing, offline], wolCacheURL: cache)
        XCTAssertTrue(payload.isEmpty)
    }

    func testPeersRefreshQueryBypassesFiveSecondCache() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-peers-refresh-\(UUID())")
        let webRoot = root.appendingPathComponent("web")
        try FileManager.default.createDirectory(at: webRoot, withIntermediateDirectories: true)
        try Data("<html></html>".utf8).write(to: webRoot.appendingPathComponent("index.html"))
        let cache = root.appendingPathComponent("settings.json")

        let nodeA = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "peer-a", "HostName": "Alpha", "DNSName": "alpha.ts.net.", "OS": "macOS", "Online": false,
        ]))
        let nodeB = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "peer-b", "HostName": "Beta", "DNSName": "beta.ts.net.", "OS": "macOS", "Online": false,
        ]))
        let cachedA = DesktopPeer(
            id: "peer-a", name: "Alpha", hostName: "Alpha", available: true,
            url: URL(string: "https://alpha.ts.net:7543"),
            lan: [LANInterface(mac: "aa:bb:cc:dd:ee:01", ip: "192.168.1.11", broadcast: "192.168.1.255", subnet: "192.168.1.0/24")]
        )
        let cachedB = DesktopPeer(
            id: "peer-b", name: "Beta", hostName: "Beta", available: true,
            url: URL(string: "https://beta.ts.net:7543"),
            lan: [LANInterface(mac: "aa:bb:cc:dd:ee:02", ip: "192.168.1.12", broadcast: "192.168.1.255", subnet: "192.168.1.0/24")]
        )
        WakeOnLAN.cacheOnlinePeers([cachedA], to: cache)

        let host = await MainActor.run { () -> HostController in
            let controller = HostController()
            controller.access = TSAccess(
                url: URL(string: "https://mac.ts.net:7543")!,
                addresses: ["100.64.0.10"],
                peers: [nodeA, nodeB]
            )
            controller.peersDiscoverer = { nodes, forceRefresh in
                try await PeerDiscovery.discoverJSONPayload(
                    nodes: nodes,
                    wolCacheURL: cache,
                    forceRefresh: forceRefresh
                )
            }
            return controller
        }

        let srv = HostHTTPServer(
            webRoot: webRoot,
            port: 0,
            handler: { req in await host.handle(req) },
            createUpload: { _, _, _, _, _, _ in throw PlatformError("unused", status: 500) },
            downloadLookup: { _ in nil }
        )
        server = srv
        runTask = Task { try await srv.run() }
        try await srv.waitUntilListening()
        let listeningPort = await srv.listeningPort
        let mainPort = try XCTUnwrap(listeningPort)

        func fetchPeerIDs(_ path: String) throws -> [String] {
            let resp = try request(
                path,
                hostHeader: "127.0.0.1:\(mainPort)",
                headers: ["X-RemoteApp-Local": srv.localKey],
                on: mainPort
            )
            XCTAssertEqual(resp.status, 200)
            let arr = try XCTUnwrap(try JSONSerialization.jsonObject(with: resp.body) as? [[String: Any]])
            return arr.compactMap { $0["id"] as? String }
        }

        XCTAssertEqual(try fetchPeerIDs("/api/peers"), ["peer-a"])

        WakeOnLAN.cacheOnlinePeers([cachedB], to: cache)
        XCTAssertEqual(try fetchPeerIDs("/api/peers"), ["peer-a"])
        XCTAssertEqual(try fetchPeerIDs("/api/peers?refresh=0"), ["peer-a"])
        XCTAssertEqual(Set(try fetchPeerIDs("/api/peers?refresh=1")), Set(["peer-a", "peer-b"]))
    }

    func testPeersListsComputerThatCameOnlineAfterTheLastSync() async throws {
        let asleep = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "peer-a", "DNSName": "alpha.ts.net.", "OS": "macOS", "Online": false,
        ]))
        let awake = try XCTUnwrap(TSAccess.Node(dictionary: [
            "ID": "peer-a", "DNSName": "alpha.ts.net.", "OS": "macOS", "Online": true,
        ]))
        let host = await MainActor.run { () -> HostController in
            let controller = HostController()
            controller.access = TSAccess(url: URL(string: "https://mac.ts.net:7543")!, addresses: ["100.64.0.10"], peers: [asleep])
            controller.peersReader = { [awake] }
            controller.peersDiscoverer = { nodes, _ in nodes.map { ["id": $0.ID, "online": $0.Online] } }
            return controller
        }
        for refresh in ["0", "1"] {
            let response = await host.handle(HostRequest(
                method: "GET", path: "/api/peers", body: Data(), local: true, direct: false,
                directToken: nil, clientIP: nil, hostHeader: nil, query: ["refresh": refresh]
            ))
            let rows = try XCTUnwrap(try JSONSerialization.jsonObject(with: response.body) as? [[String: Any]])
            XCTAssertEqual(rows.first?["online"] as? Bool, true)
        }
        let kept = await MainActor.run { host.access?.peers.first?.Online }
        XCTAssertEqual(kept, true)
    }

    func testPathsAreReadWithoutSearching() async throws {
        func node(_ id: String, _ extra: [String: Any]) throws -> TSAccess.Node {
            var dict: [String: Any] = ["ID": id, "DNSName": id + ".ts.net.", "OS": "macOS", "Online": true]
            dict.merge(extra) { $1 }
            return try XCTUnwrap(TSAccess.Node(dictionary: dict))
        }
        let nodes = [try node("near", ["CurAddr": "192.168.1.9:41641", "TailscaleIPs": ["100.64.0.9"]]), try node("far", ["Relay": "tok", "Active": true]), try node("idle", ["Relay": "tok"])]
        let host = await MainActor.run { () -> HostController in
            let controller = HostController()
            controller.access = TSAccess(url: URL(string: "https://mac.ts.net:7543")!, addresses: ["100.64.0.10"], peers: nodes)
            controller.peersDiscoverer = { _, _ in throw PlatformError("searched", status: 500) }
            return controller
        }
        let response = await host.handle(HostRequest(
            method: "GET", path: "/api/peers", body: Data(), local: true, direct: false,
            directToken: nil, clientIP: nil, hostHeader: nil, query: ["paths": "1"]
        ))
        XCTAssertEqual(response.status, 200)
        let rows = try XCTUnwrap(try JSONSerialization.jsonObject(with: response.body) as? [[String: Any]])
        XCTAssertEqual(rows.compactMap { $0["networkPath"] as? String }, ["direct", "relay:tok"])
        XCTAssertEqual(rows.first?["url"] as? String, "https://near.ts.net:7543")
        XCTAssertEqual(rows.first?["ip"] as? String, "100.64.0.9")
        XCTAssertEqual(rows.first?["os"] as? String, "macOS")
        XCTAssertEqual(rows.first?["online"] as? Bool, true)
        XCTAssertEqual(rows.count, nodes.count)
    }
}
