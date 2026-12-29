import AppKit

extension HostController {
    func handleApps(_ req: HostRequest) async throws -> HostResponse {
        switch (req.method, req.path) {
        case ("GET", "/api/apps"):
            var thumbnails = false
            if #available(macOS 14.0, *) { thumbnails = true }
            // Also counts applications whose windows are closed, hidden or in the Dock.
            let running = Set(NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
                .compactMap { $0.bundleIdentifier.map { "app:" + $0 } })
            return try .json([
                "supported": true, "thumbnails": thumbnails,
                "windows": AppWindows.list(),
                "apps": InstalledApps.all().map { ["id": $0.id, "name": $0.name, "running": running.contains($0.id)] as [String: Any] }
            ] as [String: Any])
        case ("GET", "/api/apps/icon"):
            guard let id = req.query["id"], let url = InstalledApps.location(of: id),
                  let png = await Task.detached(operation: { InstalledApps.icon(at: url) }).value else {
                throw PlatformError("Icon not found.", status: 404)
            }
            return HostResponse(status: 200, type: "image/png", body: png, extraHeaders: ["Cache-Control": "private, max-age=86400"])
        case ("GET", "/api/apps/thumb"):
            guard #available(macOS 14.0, *), let id = req.query["id"] else {
                throw PlatformError("Preview not available.", status: 404)
            }
            let data: Data?
            if let window = AppWindows.parseID(id) {
                data = try await AppWindows.thumbnail(windowID: window)
            } else if let display = displays.resolve(id) {
                data = try await AppWindows.thumbnail(displayID: display)
            } else {
                data = nil
            }
            guard let data else { throw PlatformError("Preview not available.", status: 404) }
            return HostResponse(status: 200, type: "image/jpeg", body: data)
        case ("POST", "/api/apps/launch"):
            guard let id = try JSONObject.optString(JSONObject.decode(req.body), "id") else {
                throw PlatformError("Application not found.", status: 404)
            }
            guard let window = try await InstalledApps.launch(id) else {
                return .error("The application did not open a window.", status: 504, code: "launch-timeout")
            }
            return try .json(["windowId": "win:\(window)"])
        default:
            throw PlatformError("Unknown endpoint.", status: 404)
        }
    }

    /// Raise the window, then read its position: raising can move it to the current space.
    func focusedCrop(_ id: CGWindowID) async -> WindowCrop? {
        await Task.detached(priority: .userInitiated) { () -> WindowCrop? in
            guard let window = AppWindows.onScreen().first(where: { $0.id == id }) else { return nil }
            AppWindows.focus(window)
            return AppWindows.crop(for: id)
        }.value
    }
}
