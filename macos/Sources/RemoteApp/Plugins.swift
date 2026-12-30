import CommonCrypto
import Foundation

/// Installs and starts plugins: separate programs next to RemoteApp. See web/plugins.js.
@MainActor
final class PluginManager {
    static let shared = PluginManager()

    private static let catalogURL = "https://github.com/luckySpro/remoteapp/releases/download/plugins/plugins.json"
    private static let packagePrefix = "https://github.com/luckySpro/remoteapp/releases/download/"
    static let platform = "macos-arm64"

    private let root: URL
    private let releaseKey: String?
    private var catalogSource: String
    private var catalog: [String: Any]?
    private var catalogError: String?
    private var checkedAt: Date?
    private var fetching = false
    private var job: (id: String, state: String, progress: Double)?
    private var failed: (id: String, error: String)?

    init(root: URL? = nil, catalogURL: String? = nil, releaseKey: String? = UpdateSignature.releaseKey) {
        self.root = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RemoteApp/Plugins", isDirectory: true)
        catalogSource = catalogURL ?? ProcessInfo.processInfo.environment["REMOTEAPP_PLUGINS_URL"] ?? Self.catalogURL
        self.releaseKey = releaseKey?.isEmpty == false ? releaseKey : nil // Development builds read an unsigned list.
    }

    var isInstalling: Bool { job != nil }

    /// Reads another list from now on. For tests.
    func use(catalogURL: String) { catalogSource = catalogURL }

    /// {catalog, platform, installed: {id: version}, loading, error?, job?, failed?}
    func state() -> [String: Any] {
        refresh(force: false)
        var out: [String: Any] = [
            "platform": Self.platform, "installed": installed(), "loading": fetching,
            "catalog": catalog as Any? ?? NSNull()
        ]
        out["error"] = catalogError
        if let job { out["job"] = ["id": job.id, "state": job.state, "progress": job.progress] as [String: Any] }
        if let failed { out["failed"] = ["id": failed.id, "error": failed.error] }
        return out
    }

    /// "refresh", "install" (also updates), "start", "stopped" or "remove".
    func act(_ action: String, id: String) async throws {
        if action == "refresh" { return refresh(force: true) }
        guard Self.isValid(id) else { throw PlatformError("Unknown plugin.", status: 409) }
        guard job == nil else { throw PlatformError("Another plugin is being installed.", status: 409) }
        failed = nil
        switch action {
        case "install":
            job = (id, "downloading", 0)
            Task {
                do {
                    try await self.install(id)
                } catch {
                    self.failed = (id, error.localizedDescription)
                }
                self.job = nil
            }
        case "start":
            try await start(id)
        case "stopped":
            try? FileManager.default.removeItem(at: marker(id))
        case "remove":
            try? FileManager.default.removeItem(at: marker(id))
            if FileManager.default.fileExists(atPath: folder(id).path) { try FileManager.default.removeItem(at: folder(id)) }
        default:
            throw PlatformError("Unknown action.", status: 409)
        }
    }

    /// Starts the plugins that were left running.
    func startEnabled() {
        for id in installed().keys where FileManager.default.fileExists(atPath: marker(id).path) {
            Task { try? await self.start(id) }
        }
    }

    private static func isValid(_ id: String) -> Bool {
        id.range(of: "^[a-z0-9][a-z0-9-]{0,31}$", options: .regularExpression) != nil
    }
    private func folder(_ id: String) -> URL { root.appendingPathComponent(id, isDirectory: true) }
    private func marker(_ id: String) -> URL { root.appendingPathComponent(id + ".on") }

    private func info(_ id: String) -> [String: Any]? {
        (try? Data(contentsOf: folder(id).appendingPathComponent("plugin.json"))).flatMap { try? JSONObject.decode($0) }
    }

    private func installed() -> [String: String] {
        var out: [String: String] = [:]
        for id in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] where Self.isValid(id) {
            out[id] = info(id)?["version"] as? String
        }
        return out
    }

    private func refresh(force: Bool) {
        let limit: TimeInterval = catalogError == nil ? 3600 : 60
        if fetching { return }
        if !force, let checkedAt, Date().timeIntervalSince(checkedAt) < limit { return }
        checkedAt = Date()
        fetching = true
        Task {
            do {
                guard let url = URL(string: catalogSource) else { throw URLError(.badURL) }
                var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
                request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
                let (data, response) = try await URLSession.shared.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                let payload = try? releaseKey.map { try UpdateSignature.open(data, key: $0) } ?? data
                if let list = payload.flatMap({ try? JSONObject.decode($0) }), list["plugins"] is [Any] {
                    catalog = list
                    catalogError = nil
                } else {
                    catalogError = "The plugin list is not signed by RemoteApp."
                }
            } catch {
                catalogError = "offline"
            }
            fetching = false
        }
    }

    private func install(_ id: String) async throws {
        let list = catalog?["plugins"] as? [[String: Any]] ?? []
        let platforms = list.first { $0["id"] as? String == id }?["platforms"] as? [String: Any]
        guard let entry = platforms?[Self.platform] as? [String: Any], let run = entry["run"] as? [String],
              let version = entry["version"] as? String, let sha256 = entry["sha256"] as? String,
              let address = entry["url"] as? String, let url = URL(string: address) else {
            throw PlatformError("This plugin is not available for this computer.", status: 409)
        }
        guard releaseKey == nil || address.hasPrefix(Self.packagePrefix) else {
            throw PlatformError("The plugin has an unknown address.", status: 409)
        }
        let files = FileManager.default
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        let package = try await download(url, id: id)
        defer { try? files.removeItem(at: package) }
        job = (id, "installing", 1)
        let fresh = root.appendingPathComponent(id + ".new", isDirectory: true)
        try? files.removeItem(at: fresh)
        try files.createDirectory(at: fresh, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: fresh) }
        try await Task.detached {
            guard Self.sha256(of: package) == sha256.lowercased() else {
                throw PlatformError("The download is damaged.", status: 409)
            }
            guard Self.succeeds("/usr/bin/ditto", ["-xk", package.path, fresh.path]) else {
                throw PlatformError("The package cannot be unpacked.", status: 409)
            }
        }.value
        let info = try JSONSerialization.data(withJSONObject: ["version": version, "run": run] as [String: Any])
        try info.write(to: fresh.appendingPathComponent("plugin.json"))
        // The old version stays until the new one is complete.
        if files.fileExists(atPath: folder(id).path) { try files.removeItem(at: folder(id)) }
        try files.moveItem(at: fresh, to: folder(id))
        try await start(id)
    }

    private func download(_ url: URL, id: String) async throws -> URL {
        let target = FileManager.default.temporaryDirectory.appendingPathComponent("RemoteApp-plugin-\(UUID().uuidString).zip")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 60
        configuration.timeoutIntervalForResource = 3600
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        return try await withCheckedThrowingContinuation { (done: CheckedContinuation<URL, Error>) in
            let task = session.downloadTask(with: url) { file, response, _ in
                guard let file, (response as? HTTPURLResponse)?.statusCode == 200,
                      (try? FileManager.default.moveItem(at: file, to: target)) != nil else {
                    done.resume(throwing: PlatformError("The download was interrupted.", status: 409))
                    return
                }
                done.resume(returning: target)
            }
            task.resume()
            Task { @MainActor in
                while task.state == .running {
                    if job?.id == id, job?.state == "downloading" { job?.progress = task.progress.fractionCompleted }
                    try? await Task.sleep(nanoseconds: 200_000_000)
                }
            }
        }
    }

    private func start(_ id: String) async throws {
        let folder = folder(id)
        guard let run = info(id)?["run"] as? [String], let first = run.first, !first.hasPrefix("/"),
              !first.split(separator: "/").contains("..") else {
            throw PlatformError("The plugin did not start.", status: 409)
        }
        let program = folder.appendingPathComponent(first).path
        let rest = Array(run.dropFirst())
        let started = await Task.detached {
            // An app is opened by the system, so it does not end with RemoteApp.
            if program.hasSuffix(".app") { return Self.succeeds("/usr/bin/open", ["-gj", program] + (rest.isEmpty ? [] : ["--args"] + rest)) }
            let process = Process()
            process.executableURL = URL(fileURLWithPath: program)
            process.arguments = rest
            process.currentDirectoryURL = folder
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            process.environment = ProcessInfo.processInfo.environment.filter { !["NODE_OPTIONS", "NODE_PATH"].contains($0.key) }
            guard (try? process.run()) != nil else { return false }
            try? await Task.sleep(nanoseconds: 400_000_000)
            return process.isRunning || process.terminationStatus == 0
        }.value
        guard started else { throw PlatformError("The plugin did not start.", status: 409) }
        FileManager.default.createFile(atPath: marker(id).path, contents: nil)
    }

    private nonisolated static func succeeds(_ program: String, _ arguments: [String]) -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: program)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return false }
        process.waitUntilExit()
        return process.terminationStatus == 0
    }

    private nonisolated static func sha256(of file: URL) -> String? {
        guard let data = try? Data(contentsOf: file, options: .mappedIfSafe) else { return nil }
        var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { _ = CC_SHA256($0.baseAddress, CC_LONG($0.count), &digest) }
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}
