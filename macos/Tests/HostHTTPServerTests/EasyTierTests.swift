import Darwin
import Foundation
import XCTest
@testable import RemoteApp

final class EasyTierTests: XCTestCase {
    private func ip(_ a: UInt32, _ b: UInt32, _ c: UInt32, _ d: UInt32) -> UInt32 { a << 24 | b << 16 | c << 8 | d }

    func testOnlyPrivateNetworksOfSeveralAddressesCount() {
        XCTAssertEqual(EasyTier.network(ip: ip(10, 128, 0, 2), mask: 0xFFFF_FF00), .init(address: "10.128.0.2", prefix: 24))
        XCTAssertEqual(EasyTier.network(ip: ip(172, 20, 1, 9), mask: 0xFFFF_0000)?.prefix, 16)
        // Tailscale, a proxy, a single address and a mask with a hole.
        XCTAssertNil(EasyTier.network(ip: ip(100, 109, 159, 37), mask: 0xFFFF_FF00))
        XCTAssertNil(EasyTier.network(ip: ip(198, 18, 0, 1), mask: 0xFFFF_0000))
        XCTAssertNil(EasyTier.network(ip: ip(10, 128, 0, 2), mask: 0xFFFF_FFFF))
        XCTAssertNil(EasyTier.network(ip: ip(10, 128, 0, 2), mask: 0xFF00_FF00))
        XCTAssertNil(EasyTier.network(ip: ip(10, 128, 0, 2), mask: 0))
    }

    func testCandidatesAreTheOtherAddressesOfTheNetwork() {
        let whole = EasyTier.candidates(in: .init(address: "10.128.0.2", prefix: 24))
        XCTAssertEqual(whole.count, 253)
        XCTAssertEqual(whole.first, "10.128.0.1")
        XCTAssertEqual(whole.last, "10.128.0.254")
        XCTAssertFalse(whole.contains("10.128.0.2"))
        XCTAssertEqual(EasyTier.candidates(in: .init(address: "10.0.0.6", prefix: 30)), ["10.0.0.5"])
        let large = EasyTier.candidates(in: .init(address: "10.1.2.3", prefix: 16))
        XCTAssertEqual(large.count, 253)
        XCTAssertTrue(large.allSatisfy { $0.hasPrefix("10.1.2.") })
    }

    func testOnlyRemoteAppAnswersCount() {
        func reply(_ status: String, _ body: String) -> Data { Data("HTTP/1.1 \(status)\r\nContent-Type: x\r\n\r\n\(body)".utf8) }
        XCTAssertTrue(EasyTier.isRemoteApp(reply("200 OK", "{\"name\":\"RemoteApp\"}")))
        XCTAssertFalse(EasyTier.isRemoteApp(reply("200 OK", "{\"name\":\"Router\"}")))
        XCTAssertFalse(EasyTier.isRemoteApp(reply("404 Not Found", "{\"name\":\"RemoteApp\"}")))
        XCTAssertFalse(EasyTier.isRemoteApp(reply("200 OK", "{\"name\":\"Remo")))
    }

    /// The real search against a real server: found on its port, and nothing on a closed one.
    func testScanFindsARunningHost() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-easytier-\(UUID())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try Data("<html></html>".utf8).write(to: root.appendingPathComponent("index.html"))
        try Data("{\"name\":\"RemoteApp\"}".utf8).write(to: root.appendingPathComponent("viewer.webmanifest"))
        let host = await MainActor.run { HostController() }
        let server = HostHTTPServer(
            webRoot: root, port: 0,
            handler: { req in await host.handle(req) },
            createUpload: { _, _, _, _, _, _ in throw PlatformError("unused", status: 500) },
            downloadLookup: { _ in nil }
        )
        let run = Task { try await server.run() }
        try await server.waitUntilListening()
        // The port a password protects: the page description is public there, nothing else is.
        var found: [EasyTier.Found] = []
        var port: UInt16 = 0
        for _ in 0..<5 where found.isEmpty {
            port = UInt16.random(in: 20000...60000)
            guard (try? await server.configureDirect(DirectNetworkConfig(enabled: true, port: port, token: "A3K9M7"))) != nil else { continue }
            let targets = [(address: "127.0.0.1", port: port), (address: "127.0.0.1", port: UInt16(1))]
            found = await Task.detached { EasyTier.scan(targets) }.value
        }
        XCTAssertEqual(found.map(\.address), ["127.0.0.1"])
        XCTAssertEqual(found.first?.port, port)
        await server.stop()
        run.cancel()
    }

    /// The list works with Tailscale off, and only for the person at this computer.
    func testPeersIncludeEasyTierWithoutTailscale() async throws {
        let host = await MainActor.run { () -> HostController in
            let controller = HostController()
            controller.easyTierDiscoverer = { _ in
                [EasyTier.row(.init(address: "10.128.0.3", port: 7544, latencyMs: 12))]
            }
            return controller
        }
        func rows(local: Bool) async throws -> [[String: Any]] {
            let request = HostRequest(
                method: "GET", path: "/api/peers", body: Data(), local: local, direct: false,
                directToken: nil, clientIP: nil, hostHeader: nil
            )
            let response = await host.handle(request)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: response.body) as? [[String: Any]])
        }
        let own = try await rows(local: true)
        XCTAssertEqual(own.count, 1)
        XCTAssertEqual(own.first?["url"] as? String, "http://10.128.0.3:7544")
        XCTAssertEqual(own.first?["network"] as? String, "easytier")
        XCTAssertEqual(own.first?["available"] as? Bool, true)
        let remote = try await rows(local: false)
        XCTAssertTrue(remote.isEmpty)
    }
}
