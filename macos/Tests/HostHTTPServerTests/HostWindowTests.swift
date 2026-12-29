import AppKit
import WebKit
import XCTest
@testable import RemoteApp

/// The real window, loading the real page from the real local server.
@MainActor
final class HostWindowTests: XCTestCase {
    private final class Calls: @unchecked Sendable {
        private let lock = NSLock()
        private var paths: [String] = []
        func add(_ path: String) { lock.withLock { paths.append(path) } }
        var all: [String] { lock.withLock { paths } }
    }

    private func wait(for web: WKWebView, _ script: String, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<100 {
            if (try? await web.evaluateJavaScript(script)) as? Bool == true { return }
            try? await Task.sleep(for: .milliseconds(100))
        }
        let page = (try? await web.evaluateJavaScript("document.body.innerText")) as? String
        XCTFail("Page never satisfied \(script): \(page ?? "nothing loaded")", file: file, line: line)
    }

    func testFirstRunThenMainPage() async throws {
        let repo = (0..<4).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let calls = Calls()
        let server = HostHTTPServer(
            webRoot: repo.appendingPathComponent("web"), port: 0,
            handler: { req in
                guard req.local else { throw PlatformError("Local access required.", status: 403) }
                calls.add("\(req.method) \(req.path)")
                if req.path == "/api/peers" { return try .json([[String: Any]]()) }
                let chosen = calls.all.contains("POST /api/direct")
                return try .json([
                    "name": "Studio", "platform": "macos", "localSettings": true, "url": "https://studio.example.ts.net:7543",
                    "screenRecording": true, "accessibility": true, "update": ["current": "0.3.0", "state": "idle"],
                    "direct": ["enabled": false, "port": 7544, "tailnetOpen": true, "passwordSet": false, "chosen": chosen]
                ] as [String: Any])
            },
            createUpload: { _, _, _, _, _, _ in throw PlatformError("unused", status: 500) },
            downloadLookup: { _ in nil }
        )
        let run = Task { try await server.run() }
        try await server.waitUntilListening()
        let listening = await server.listeningPort
        let port = try XCTUnwrap(listening)

        var actions: [String] = []
        let controller = MainWindowController(
            pageURL: { URL(string: "http://127.0.0.1:\(port)/host.html#k=\(server.localKey)&shell=mac&can=unlock") },
            onAction: { action, _ in actions.append(action) }
        )
        controller.show()
        let web = try XCTUnwrap(controller.webView)
        let window = try XCTUnwrap(controller.window)

        await wait(for: web, "document.querySelectorAll('.choices button').length === 2")
        _ = try? await web.evaluateJavaScript("document.querySelector('[data-v=free]').click(); document.querySelector('[data-act=start]').click(); 1")
        await wait(for: web, "document.querySelector('.hero .qr svg') !== null")
        XCTAssertTrue(calls.all.contains("POST /api/direct"))

        _ = try? await web.evaluateJavaScript("document.querySelector('[data-act=copy]').click(); 1")
        for _ in 0..<50 where !actions.contains("copy") { try? await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(actions.contains("copy"))
        XCTAssertFalse(actions.contains("height"), "The window handles its own size")
        XCTAssertNotNil(window.standardWindowButton(.closeButton))

        // The key leaves the address bar, and other sites cannot take over the window.
        XCTAssertFalse(web.url?.absoluteString.contains(server.localKey) ?? true)
        web.load(URLRequest(url: URL(string: "https://example.com/")!))
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(web.url?.host, "127.0.0.1")

        window.close()
        XCTAssertNil(controller.webView, "A closed window keeps no page in memory")
        await server.stop()
        run.cancel()
    }

    func testPageColorBecomesTheWindowColor() {
        XCTAssertEqual(MainWindowController.color("#ff0000")?.redComponent, 1)
        XCTAssertNil(MainWindowController.color("red"))
    }
}
