import AppKit

@MainActor
final class AgentLive: NSObject, NSApplicationDelegate {
    let window: DesktopWindow
    private let server = Process()
    private let commands = Pipe()
    private let output = Pipe()
    private var ready = false
    private var quitting = false
    private var deadline: Timer?

    init(contents: URL, home: URL, port: Int) {
        window = DesktopWindow(origin: URL(string: "http://127.0.0.1:\(port)")!)
        super.init()
        server.executableURL = contents.appendingPathComponent("MacOS/node")
        server.currentDirectoryURL = contents.appendingPathComponent("Resources/controller")
        server.arguments = ["build/server.js", "--desktop", "--port", String(port)]
        // Finder and Terminal can supply different environments. Do not inherit Node preload options.
        var env = ["HOME": home.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                   "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8"]
        if let socket = getenv("SSH_AUTH_SOCK") { env["SSH_AUTH_SOCK"] = String(cString: socket) }
        server.environment = env
        server.standardInput = commands
        server.standardOutput = output
        server.standardError = FileHandle.nullDevice
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.installMenus()
        window.makeKeyAndOrderFront(nil)
        server.terminationHandler = { process in
            Self.onAppLoop { self.stopped(process.terminationStatus) }
        }
        do {
            try server.run()
        } catch {
            fail("无法启动内置程序。请完整解压 AgentLive.app 后重试。")
            return
        }
        scheduleDeadline(seconds: 35) { [weak self] in
            self?.fail("本机服务启动超时。请检查当前用户是否能访问本机数据目录与钥匙串。")
        }
        let stream = output.fileHandleForReading
        Task.detached {
            do {
                for try await line in stream.bytes.lines {
                    Self.onAppLoop { self.receive(line) }
                }
            } catch {
                Self.onAppLoop {
                    if self.server.isRunning && !self.quitting { self.fail("无法读取本机服务的启动状态。") }
                }
            }
        }
    }

    // terminateLater runs a nested AppKit modal loop. A queued main-actor task can be blocked
    // behind terminate(_:) itself, so deliver service events to the loop in both modes.
    private nonisolated static func onAppLoop(_ body: @escaping @MainActor @Sendable () -> Void) {
        RunLoop.main.perform(inModes: [.default, .modalPanel]) { MainActor.assumeIsolated { body() } }
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }

    private func receive(_ line: String) {
        if !ready && !quitting && line == "AgentLive → \(window.origin.absoluteString)" {
            // Never load a page just because another process is listening on this port.
            ready = true
            deadline?.invalidate()
            window.loadHome()
        } else if quitting && line == "busy" {
            confirmQuit()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard server.isRunning else { return .terminateNow }
        if !quitting {
            quitting = true
            do {
                try commands.fileHandleForWriting.write(contentsOf: Data("quit\n".utf8))
            } catch {
                if server.isRunning { server.terminate() }
            }
            watchForExit()
        }
        return .terminateLater
    }

    private func confirmQuit() {
        deadline?.invalidate()
        let alert = NSAlert()
        alert.messageText = "仍有任务或操作未完成"
        alert.informativeText = "退出会中断正在运行的任务和等待审批的操作。关闭窗口可以让它们继续运行。"
        alert.addButton(withTitle: "继续运行")
        alert.addButton(withTitle: "停止并退出").hasDestructiveAction = true
        if alert.runModal() == .alertSecondButtonReturn {
            commands.fileHandleForWriting.closeFile()
            watchForExit()
        } else {
            quitting = false
            NSApp.reply(toApplicationShouldTerminate: false)
        }
    }

    private func scheduleDeadline(seconds: TimeInterval, _ action: @escaping @MainActor @Sendable () -> Void) {
        deadline?.invalidate()
        let timer = Timer(timeInterval: seconds, repeats: false) { _ in MainActor.assumeIsolated { action() } }
        RunLoop.main.add(timer, forMode: .default)
        RunLoop.main.add(timer, forMode: .modalPanel)
        deadline = timer
    }

    private func watchForExit() {
        scheduleDeadline(seconds: 12) { [weak self] in
            guard let self, self.server.isRunning else { return }
            let alert = NSAlert()
            alert.messageText = "本机服务还未退出"
            alert.informativeText = "强制退出可能中断任务并丢失未保存的内容。"
            alert.addButton(withTitle: "继续等待")
            alert.addButton(withTitle: "强制退出").hasDestructiveAction = true
            if alert.runModal() == .alertSecondButtonReturn {
                if self.server.isRunning { kill(self.server.processIdentifier, SIGKILL) }
            } else {
                self.watchForExit()
            }
        }
    }

    private func stopped(_ status: Int32) {
        deadline?.invalidate()
        if quitting {
            NSApp.reply(toApplicationShouldTerminate: true)
        } else if ready && status == 0 {
            NSApp.terminate(nil) // RemoteApp asked the service to quit.
        } else if status == 48 {
            fail("本机端口 \(window.origin.port!) 已被占用。请先退出另一份 AgentLive 或停止原终端版，再重新打开。")
        } else {
            fail(ready ? "本机服务意外退出，请重新打开 AgentLive。" : "无法启动本机服务。请检查应用是否完整、用户数据目录是否可读写。")
        }
    }

    private func fail(_ reason: String) {
        window.orderOut(nil)
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "AgentLive 无法继续运行"
        alert.informativeText = reason
        alert.addButton(withTitle: "退出")
        alert.runModal()
        NSApp.terminate(nil)
    }
}
