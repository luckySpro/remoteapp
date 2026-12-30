import AppKit
import ServiceManagement

/// Switches of the RemoteApp window that belong to this Mac rather than to a connection.
/// A computer added in the window. `id` is its Tailscale id, or empty when it was added by address.
struct ControlledComputer: Codable {
    let id: String
    let name: String
    let url: String
}

enum HostPreferences {
    private static let autoUpdateKey = "AutoUpdate"
    private static let languageKey = "Language"

    static var autoUpdate: Bool {
        get { UserDefaults.standard.object(forKey: autoUpdateKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: autoUpdateKey) }
    }

    /// The window keeps the list. This copy is for the menu.
    static var controls: [ControlledComputer] {
        get { UserDefaults.standard.data(forKey: "Controls").flatMap { try? JSONDecoder().decode([ControlledComputer].self, from: $0) } ?? [] }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: "Controls") }
    }

    static func triedAutomaticInstall(_ version: String) -> Bool {
        UserDefaults.standard.string(forKey: "AutoUpdateTried") == version
    }

    /// True once for each version, so an update that does not work is not installed again and again.
    static func claimAutomaticInstall(_ version: String) -> Bool {
        guard !triedAutomaticInstall(version) else { return false }
        UserDefaults.standard.set(version, forKey: "AutoUpdateTried")
        return true
    }

    /// Empty follows the system.
    @MainActor static func setLanguage(_ code: String) {
        UserDefaults.standard.set(code, forKey: languageKey)
        AppLanguage.shared.overrideCode = AppLanguage.matchSupported(code)
    }

    @MainActor static func applyLanguage() {
        AppLanguage.shared.overrideCode = AppLanguage.matchSupported(UserDefaults.standard.string(forKey: languageKey) ?? "")
    }
}

extension HostController {
    func handleSettingsPost(_ req: HostRequest) async throws -> Any {
        guard req.local else { throw PlatformError("Local access required.", status: 403) }
        let body = try JSONObject.decode(req.body)
        let login = try JSONObject.optBool(body, "launchAtLogin")
        let unlock = try JSONObject.optBool(body, "remoteUnlock")
        let autoUpdate = try JSONObject.optBool(body, "autoUpdate")
        guard login != nil || unlock != nil || autoUpdate != nil else { throw PlatformError("Unknown setting.", status: 400) }
        if let autoUpdate { HostPreferences.autoUpdate = autoUpdate }
        if let login {
            let result = await Self.attempt { try await LoginItemService.setEnabled(login) }
            try Self.check(result, enabled: login, status: SMAppService.mainApp.status, summary: "alert.launchAtLoginSummary")
        }
        if let unlock {
            let prompt = AppLanguage.t(unlock ? "unlock.installPrompt" : "unlock.removePrompt")
            let result = await Self.attempt {
                try await Task.detached { try UnlockHelper.setEnabled(unlock, prompt: prompt) }.value
            }
            if result is CancellationError { throw PlatformError(AppLanguage.t("unlock.cancelled"), status: 409) }
            if let result {
                NSLog("RemoteApp remote unlock: %@", result.localizedDescription)
                throw PlatformError("\(AppLanguage.t("alert.remoteUnlockSummary")) \(result.localizedDescription)", status: 500)
            }
        }
        return ["ok": true]
    }

    private static func attempt(_ work: () async throws -> Void) async -> Error? {
        defer { PlatformStatusCache.shared.invalidate() }
        do { try await work() } catch { return error }
        return nil
    }

    private static func check(_ error: Error?, enabled: Bool, status: SMAppService.Status, summary: String) throws {
        if enabled && status == .requiresApproval {
            SMAppService.openSystemSettingsLoginItems()
            throw PlatformError(AppLanguage.t("alert.loginItemRequiresApproval"), status: 409)
        }
        if let error {
            NSLog("RemoteApp setting: %@", error.localizedDescription)
            throw PlatformError("\(AppLanguage.t(summary)) \(error.localizedDescription)", status: 500)
        }
    }
}
