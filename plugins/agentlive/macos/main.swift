import AppKit

let app = NSApplication.shared
let delegate = AgentLive(contents: Bundle.main.bundleURL.appendingPathComponent("Contents"),
                         home: FileManager.default.homeDirectoryForCurrentUser, port: 4177)
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
