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
        case ("POST", "/api/apps/close"):
            guard let id = try JSONObject.optString(JSONObject.decode(req.body), "id"),
                  let windowID = AppWindows.parseID(id),
                  let window = AppWindows.onScreen().first(where: { $0.id == windowID }) else {
                throw PlatformError("Window not found.", status: 404)
            }
            return try .json(["closed": try await InstalledApps.quit(pid: window.pid)])
        case ("POST", "/api/apps/place"):
            let body = try JSONObject.decode(req.body)
            guard let id = try JSONObject.optString(body, "id"), let windowID = AppWindows.parseID(id),
                  let window = AppWindows.onScreen().first(where: { $0.id == windowID }) else {
                throw PlatformError("Window not found.", status: 404)
            }
            guard let name = try JSONObject.optString(body, "displayId"), let display = displays.resolve(name) else {
                throw PlatformError("Display not found.", status: 404)
            }
            var area = AppWindows.usableArea(of: display)
            if let width = try JSONObject.optInt(body, "width"), let height = try JSONObject.optInt(body, "height"), width > 0, height > 0 {
                area.size = CGSize(width: min(area.width, CGFloat(width)), height: min(area.height, CGFloat(height)))
            }
            let target = area
            guard await Task.detached(operation: { AppWindows.place(window, in: target) }).value else {
                throw PlatformError("This window cannot be moved.", status: 409)
            }
            return try .json(["ok": true])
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
