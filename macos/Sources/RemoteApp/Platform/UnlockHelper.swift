import Foundation
import Security
import ServiceManagement

/// The root helper that types on the lock screen.
///
/// macOS ties a helper registered with SMAppService to one exact build unless the app has an Apple team,
/// so every update would silently break it. This helper is a copy in a folder only root can change. It
/// accepts any RemoteApp with the same signing certificate and stays in place when the app updates.
enum UnlockHelper {
    static let label = "com.mjgroup.remoteapp.unlock"
    static let argument = "--unlock-helper"
    static let socketDirectory = "/var/run/remoteapp-unlock"
    static let socketPath = socketDirectory + "/input.sock"
    static let oldSocketPath = "/var/run/remoteapp/input.sock"
    static let directory = "/Library/PrivilegedHelperTools/" + label
    static let launchdPlist = "/Library/LaunchDaemons/" + label + ".plist"

    /// The helper of an earlier version still works. An update can end that at any time.
    static var isOldServiceReady: Bool { PrivilegedInputClient(socketPath: oldSocketPath).isAccepted() }

    /// Installed, running, and willing to take input from this app.
    static var isReady: Bool {
        FileManager.default.fileExists(atPath: launchdPlist) && PrivilegedInputClient(socketPath: socketPath).isAccepted()
    }

    static func setEnabled(_ enabled: Bool, prompt: String) throws {
        let script = enabled ? try installScript(app: Bundle.main.bundleURL) : removeScript
        if !enabled, !FileManager.default.fileExists(atPath: launchdPlist) { return retireOldService() }
        try runAsAdministrator(script, prompt: prompt)
        guard enabled else { return retireOldService() }
        for _ in 0..<50 {
            if isReady { return retireOldService() }
            usleep(100_000)
        }
        throw PlatformError("The Remote Unlock helper was installed but does not answer.", status: 500)
    }

    /// Versions up to 0.3.2 registered the helper with SMAppService.
    private static func retireOldService() {
        let service = SMAppService.daemon(plistName: "com.mjgroup.remoteapp.daemon.plist")
        guard service.status == .enabled || service.status == .requiresApproval else { return }
        do { try service.unregister() } catch { NSLog("RemoteApp old unlock helper: %@", error.localizedDescription) }
    }

    static func installScript(app: URL) throws -> String {
        var code: SecStaticCode?
        var requirement: SecRequirement?
        var text: CFString?
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecCodeCopyDesignatedRequirement(code, [], &requirement) == errSecSuccess, let requirement,
              SecRequirementCopyString(requirement, [], &text) == errSecSuccess, let text else {
            throw PlatformError("RemoteApp has no valid signature.", status: 500)
        }
        let plist = try PropertyListSerialization.data(fromPropertyList: [
            "Label": label,
            "ProgramArguments": [directory + "/RemoteApp.app/Contents/MacOS/RemoteApp", argument],
            "RunAtLoad": true,
            "KeepAlive": true,
            "ProcessType": "Interactive",
        ] as [String: Any], format: .xml, options: 0)
        // The copy is checked after it is out of reach of other programs of this user.
        return """
        set -e
        export PATH=/usr/bin:/bin:/usr/sbin:/sbin
        new=\(quote(directory + ".new"))
        rm -rf "$new"
        mkdir -p /Library/PrivilegedHelperTools
        mkdir -m 755 "$new"
        ditto --norsrc --noextattr \(quote(app.path)) "$new/RemoteApp.app"
        chown -R root:wheel "$new"
        chmod -R go-w "$new"
        codesign --verify --deep --strict -R=\(quote(text as String)) "$new/RemoteApp.app"
        launchctl bootout \(quote("system/" + label)) 2>/dev/null || true
        rm -rf \(quote(directory))
        mv "$new" \(quote(directory))
        printf %s \(quote(String(decoding: plist, as: UTF8.self))) > \(quote(launchdPlist))
        chown root:wheel \(quote(launchdPlist))
        chmod 644 \(quote(launchdPlist))
        launchctl enable \(quote("system/" + label))
        for try in 1 2 3 4 5; do
            launchctl bootstrap system \(quote(launchdPlist)) && exit 0
            sleep 1
        done
        exit 1
        """
    }

    static let removeScript = """
    export PATH=/usr/bin:/bin:/usr/sbin:/sbin
    launchctl bootout \(quote("system/" + label)) 2>/dev/null
    rm -rf \(quote(launchdPlist)) \(quote(directory)) \(quote(socketDirectory))
    """

    static func quote(_ text: String) -> String {
        "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func runAsAdministrator(_ script: String, prompt: String) throws {
        let process = Process()
        let errors = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        process.arguments = [
            "-e", "on run argv",
            "-e", "do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges",
            "-e", "end run", script, prompt,
        ]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = errors
        try process.run()
        let output = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        guard process.terminationStatus != 0 else { return }
        if output.contains("-128") { throw CancellationError() }
        throw PlatformError(output.trimmingCharacters(in: .whitespacesAndNewlines), status: 500)
    }
}
