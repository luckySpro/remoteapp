import AppKit
typealias Conn = Int32
let h = dlopen(nil, RTLD_NOW)
func sym<T>(_ n: String, _ t: T.Type) -> T? { dlsym(h, n).map { unsafeBitCast($0, to: t) } }
let conn = sym("_CGSDefaultConnection", (@convention(c) () -> Conn).self) ?? sym("CGSMainConnectionID", (@convention(c) () -> Conn).self)
let setProp = sym("CGSSetConnectionProperty", (@convention(c) (Conn, Conn, CFString, CFTypeRef) -> Int32).self)
let visible = sym("CGCursorIsVisible", (@convention(c) () -> UInt32).self)
let seed = sym("CGSCurrentCursorSeed", (@convention(c) () -> Int32).self)
setvbuf(stdout, nil, _IONBF, 0)
if CommandLine.arguments.count > 1 {
  let mode = CommandLine.arguments[1]
  let app = NSApplication.shared; app.setActivationPolicy(.accessory)
  if mode.contains("p"), let conn, let setProp { print("prop", setProp(conn(), conn(), "SetsCursorInBackground" as CFString, kCFBooleanTrue)) }
  if mode.contains("r") || mode.contains("t") {
    var n = 0
    let t = DispatchSource.makeTimerSource(queue: mode.contains("q") ? DispatchQueue(label: "x") : .main); t.schedule(deadline: .now(), repeating: .milliseconds(15))
    t.setEventHandler { guard visible?() == 1 else { return }; n += 1; if mode.contains("t") { CGDisplayShowCursor(CGMainDisplayID()) }; let r = CGDisplayHideCursor(CGMainDisplayID()).rawValue; if n < 40 || n % 50 == 0 { print("   rehide", n, r, "->", visible?() ?? 9) } }
    t.resume(); withExtendedLifetime(t) { app.run() }
  }
  print("hide", CGDisplayHideCursor(CGMainDisplayID()).rawValue)
  if mode.contains("s") { DispatchQueue.main.asyncAfter(deadline: .now() + 9) { print("show", CGDisplayShowCursor(CGMainDisplayID()).rawValue) } }
  DispatchQueue.main.asyncAfter(deadline: .now() + 60) { exit(0) }
  app.run()
}
func pixels(_ p: String) -> [UInt8] { let r = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: p)))!; let c = CGContext(data: nil, width: r.pixelsWide, height: r.pixelsHigh, bitsPerComponent: 8, bytesPerRow: r.pixelsWide*4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!; c.draw(r.cgImage!, in: CGRect(x: 0, y: 0, width: r.pixelsWide, height: r.pixelsHigh)); return Array(UnsafeRawBufferPointer(start: c.data!, count: r.pixelsWide*4*r.pixelsHigh)) }
func shot(_ flags: [String], _ out: String) { let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture"); p.arguments = ["-x"] + flags + [out]; try! p.run(); p.waitUntilExit() }
func move(_ x: Int, _ y: Int) { CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)!.post(tap: .cghidEventTap); usleep(200_000) }
func look(_ name: String) {
  let at = CGEvent(source: nil)!.location
  shot(["-C"], "/tmp/with.png"); shot([], "/tmp/without.png")
  let a = pixels("/tmp/with.png"), b = pixels("/tmp/without.png")
  let diff = a.count == b.count ? zip(a, b).reduce(0) { $0 + (abs(Int($1.0) - Int($1.1)) > 20 ? 1 : 0) } : -1
  let list = (CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]).filter { ($0["kCGWindowLayer"] as? Int ?? 0) > 2147483600 }.map { "\($0["kCGWindowName"] ?? "-"):\($0["kCGWindowAlpha"] ?? "")" }
  let c = NSCursor.currentSystem
  print(name, "at", at, "captured cursor px", diff, "CGCursorIsVisible", visible?() ?? 9, "cursor", c?.image.size.width ?? -1)
}
func child(_ m: String) -> Process { let p = Process(); p.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]); p.arguments = [m]; try! p.run(); sleep(3); return p }
move(300, 300); look("before")
for m in ["pr", "pt", "prq"] {
  print("=====", m)
  let p = child(m); look("hidden"); move(320, 320); look(" moved")
  NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/TextEdit.app")); sleep(4); move(400, 350); look(" other app")
  for t in [CGEventType.leftMouseDown, .leftMouseUp] { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: CGPoint(x: 400, y: 350), mouseButton: .left)!.post(tap: .cghidEventTap) }; sleep(1); look(" after click")
  for (x, y) in [(500, 760), (520, 4), (420, 300)] { move(x, y); look(" at \(x),\(y)") }
  NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Calculator.app")); sleep(4); move(430, 340); look(" calculator")
  CGWarpMouseCursorPosition(CGPoint(x: 444, y: 333)); usleep(300_000); look(" warped")
  kill(p.processIdentifier, SIGKILL); sleep(1); look("child killed"); move(350, 350); look(" moved")
  for a in NSWorkspace.shared.runningApplications where ["TextEdit", "Calculator"].contains(a.localizedName ?? "") { a.forceTerminate() }; sleep(2)
}
