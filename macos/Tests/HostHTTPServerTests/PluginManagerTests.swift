import CryptoKit
import Foundation
import XCTest
@testable import RemoteApp

/// Installs, updates, starts and removes a small plugin from a local web server.
@MainActor
final class PluginManagerTests: XCTestCase {
    private func shell(_ command: String, in folder: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-ec", command]
        process.currentDirectoryURL = folder
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, command)
    }

    private func wait(_ what: String, _ done: () -> Bool) async throws {
        for _ in 0..<150 {
            if done() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTFail("Timed out: \(what)")
    }

    func testInstallUpdateStartAndRemove() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-plugins-\(UUID())")
        let web = root.appendingPathComponent("www")
        try FileManager.default.createDirectory(at: web.appendingPathComponent("pkg"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let out = root.appendingPathComponent("out")
        try Data("#!/bin/sh\necho \"$1 $2\" > '\(out.path)'\n".utf8).write(to: web.appendingPathComponent("pkg/run"))
        try shell("chmod +x pkg/run; ditto -ck --keepParent pkg p.zip", in: web)
        let sum = SHA256.hash(data: try Data(contentsOf: web.appendingPathComponent("p.zip"))).map { String(format: "%02x", $0) }.joined()

        let port = Int.random(in: 20000...60000)
        let base = "http://127.0.0.1:\(port)/"
        for (name, version, hash) in [("1", "1.0.0", sum), ("bad", "1.0.1", String(repeating: "0", count: 64)), ("2", "1.1.0", sum)] {
            let entry: [String: Any] = ["version": version, "url": base + "p.zip", "sha256": hash, "run": ["pkg/run", version, "a b"]]
            let list: [String: Any] = ["plugins": [["id": "demo", "platforms": [PluginManager.platform: entry]] as [String: Any]]]
            try JSONSerialization.data(withJSONObject: list).write(to: web.appendingPathComponent(name + ".json"))
        }
        let server = Process()
        server.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        server.arguments = ["python3", "-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", web.path]
        server.standardOutput = FileHandle.nullDevice
        server.standardError = FileHandle.nullDevice
        try server.run()
        defer { server.terminate() }

        let plugins = PluginManager(root: root.appendingPathComponent("installed"), catalogURL: base + "1.json", releaseKey: nil)
        func offered() -> String? {
            let list = (plugins.state()["catalog"] as? [String: Any])?["plugins"] as? [[String: Any]]
            let platforms = list?.first?["platforms"] as? [String: [String: Any]]
            return platforms?[PluginManager.platform]?["version"] as? String
        }
        func installed() -> [String: String]? { plugins.state()["installed"] as? [String: String] }
        func idle() -> Bool { plugins.state()["job"] == nil }
        func output() -> String? { try? String(contentsOf: out, encoding: .utf8) }
        for _ in 0..<50 where offered() == nil {
            if plugins.state()["loading"] as? Bool == false { try await plugins.act("refresh", id: "") }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        XCTAssertEqual(offered(), "1.0.0")
        do {
            try await plugins.act("install", id: "../demo")
            XCTFail("A path is no plugin.")
        } catch {}

        try await plugins.act("install", id: "demo")
        try await wait("install", idle)
        XCTAssertEqual(installed(), ["demo": "1.0.0"])
        XCTAssertEqual(output(), "1.0.0 a b\n")

        // Left running: it comes back with RemoteApp. Stopped: it does not.
        try FileManager.default.removeItem(at: out)
        plugins.startEnabled()
        try await wait("start") { output() != nil }
        try await Task.sleep(nanoseconds: 700_000_000)
        try await plugins.act("stopped", id: "demo")
        try FileManager.default.removeItem(at: out)
        plugins.startEnabled()
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertNil(output())

        // A damaged download keeps the installed version.
        plugins.use(catalogURL: base + "bad.json")
        try await plugins.act("refresh", id: "")
        try await wait("bad list") { offered() == "1.0.1" }
        try await plugins.act("install", id: "demo")
        try await wait("bad install", idle)
        XCTAssertEqual((plugins.state()["failed"] as? [String: String])?["error"], "The download is damaged.")
        XCTAssertEqual(installed(), ["demo": "1.0.0"])
        plugins.use(catalogURL: base + "2.json")
        try await plugins.act("refresh", id: "")
        try await wait("new list") { offered() == "1.1.0" }
        try await plugins.act("install", id: "demo")
        try await wait("update", idle)
        XCTAssertEqual(installed(), ["demo": "1.1.0"])

        try await plugins.act("remove", id: "demo")
        XCTAssertEqual(installed(), [:])
    }
}
