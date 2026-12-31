import XCTest

/// Uses the app: adds a computer, opens a window, full screen, the step back, download, restart. Each test works alone.
/// LINK is the link of the code on that computer, PICTURES a folder for pictures.
final class PhoneTests: XCTestCase {
    private let app = XCUIApplication()
    private let environment = ProcessInfo.processInfo.environment
    private var count = 0
    /// For example connect, of testConnect.
    private var part: String { String(name.split(separator: " ").last?.dropFirst(4).dropLast() ?? "").lowercased() }

    /// Tells through a button what only the page of the computer knows.
    private let probe = """
    (() => {
      const node = document.createElement('button');
      node.style.cssText = 'position:fixed;left:40%;top:0;width:24px;height:12px;opacity:.02;z-index:99999';
      document.body.append(node);
      let clip = '';
      let chosen = '';
      const id = (name) => document.getElementById(name);
      node.onclick = async () => {
        Object.assign(document.createElement('a'), { href: '/icon.svg', download: 'remoteapp-test.svg' }).click();
        await navigator.clipboard.writeText('from the computer');
        clip = await navigator.clipboard.readText();
      };
      // The test sees the page only once in a while. This remembers what happened in between.
      // The first time in full screen, the size of the picture becomes known only later.
      const wide = window.raShell?.wide;
      if (wide) window.raShell.wide = () => {
        window.raShell.wide = wide;
        setTimeout(() => id('screen').dispatchEvent(new Event('resize')), 500);
        return false;
      };
      const taps = [];
      for (const type of ['pointerdown', 'click']) window.addEventListener(type, (event) =>
        taps.push([type, event.pointerType, event.detail, matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine'].join('/')), true);
      const seen = ['small'];
      let at = null;
      setInterval(() => {
        const now = !document.fullscreenElement ? 'small' : id('revealBar').classList.contains('visible') ? 'only' : 'bar';
        if (now !== seen.at(-1)) seen.push(now);
        if (now !== 'small' || id('toolbar').classList.contains('collapsed')) return;
        const { left, top, width, height } = id('full').getBoundingClientRect();
        at = [left + width / 2, top + height / 2];
      }, 100);
      setInterval(() => {
        const video = id('screen');
        node.setAttribute('aria-label', 'probe ' + JSON.stringify({
          open: document.body.classList.contains('ra-open'), windows: document.querySelectorAll('.win').length,
          mouse: !matchMedia('(pointer: coarse)').matches, taps: taps.slice(-3).join(' '),
          password: Boolean(document.querySelector('.pw')), width: video.videoWidth, time: Math.round(video.currentTime * 10),
          waiting: !id('raPoster').hidden, note: id('connectionTitle').textContent, full: Boolean(document.fullscreenElement),
          hidden: id('revealBar').classList.contains('visible'), wide: innerWidth > innerHeight, size: innerWidth + 'x' + innerHeight, clip,
          at, seen: seen.slice(-5).join(' '), tools: !id('toolbar').classList.contains('collapsed'),
        }));
      }, 300);
    })();0
    """

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment = ["MOCK_CAMERA": "1", "REMOTE_SCRIPT": probe]
    }

    override func tearDown() {
        if testRun?.failureCount ?? 0 > 0 {
            picture("failure")
            print("The page says:", said() ?? "nothing")
            print(app.debugDescription)
        }
    }

    private func picture(_ name: String) {
        guard let folder = environment["PICTURES"] else { return }
        count += 1
        // test.sh takes the picture. On a busy computer the one of XCTest times out, and that fails the test.
        let wish = "\(folder)/\(part)-\(count)-\(name).wish"
        FileManager.default.createFile(atPath: wish, contents: nil)
        let end = Date().addingTimeInterval(20)
        while FileManager.default.fileExists(atPath: wish), Date() < end { Thread.sleep(forTimeInterval: 0.1) }
    }

    private func until(_ what: String, _ seconds: TimeInterval = 30, _ check: () -> Bool) {
        print("STEP", what)
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if check() { return }
            Thread.sleep(forTimeInterval: 0.3)
        }
        XCTFail("Waited \(Int(seconds)) s for: \(what). The page says: \(said() ?? "nothing")")
    }

    private var probeButton: XCUIElement {
        app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'probe '")).firstMatch
    }

    private func said() -> String? {
        probeButton.exists ? probeButton.label : nil
    }

    private func page(_ key: String) -> Any? {
        guard let text = said()?.dropFirst(6) else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])?[key]
    }

    private func button(_ label: String) -> XCUIElement {
        app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
    }

    /// The middle of a button, to tap it later without looking for it again.
    private func place(_ element: XCUIElement) -> XCUICoordinate {
        let frame = element.frame
        return app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY))
    }

    /// The way people do it: from the very edge to the middle.
    private func swipeFromLeft() {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
        start.press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)), withVelocity: .fast, thenHoldForDuration: 0)
    }

    private func enter(_ address: String) {
        let field = app.webViews.textFields.firstMatch
        for attempt in 1 ... 3 where !field.exists {
            print("STEP the field for the address, tap \(attempt)")
            button("输入地址").tap()
            _ = field.waitForExistence(timeout: 10)
        }
        XCTAssertTrue(field.exists)
        field.tap()
        field.typeText(address)
        picture("address")
        app.webViews.buttons["连接"].tap()
    }

    private func start() {
        app.launch()
        XCTAssertTrue(button("扫码添加").waitForExistence(timeout: 30))
    }

    /// Opens the page of the computer, which another test may have added already.
    private func connect() throws {
        if button("的选项").waitForExistence(timeout: 2) {
            let computer = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS '毫秒' AND NOT label CONTAINS '的选项'")).firstMatch
            until("the computer to answer") { computer.exists }
            computer.tap()
        } else {
            enter(try XCTUnwrap(environment["LINK"]))
        }
        if arrive() { return }
        // An earlier test added the computer, but never got in.
        button("我的电脑").tap()
        enter(try XCTUnwrap(environment["LINK"]))
        XCTAssertTrue(arrive(), "the link must do without a password")
    }

    /// Waits for the windows. False when the computer wants a password. The computer runs next to the simulator and
    /// sometimes needs a minute for one answer, so this tries again like a person would.
    private func arrive() -> Bool {
        until("the windows of the computer", 180) {
            if button("重试").exists {
                print("STEP try again")
                button("重试").tap()
            }
            return page("windows") as? Int ?? 0 > 1 || page("password") as? Bool == true
        }
        return page("password") as? Bool != true
    }

    private func openWindow() {
        button("TextEdit").tap()
        until("the video", 180) {
            if page("width") as? Int ?? 0 > 0 && page("waiting") as? Bool == false { return true }
            // The busy computer sometimes loses the connection. The way out is back and in again.
            if ["连接已断开。", "无法连接到远程桌面。"].contains(page("note") as? String), page("open") as? Bool == true {
                print("STEP open the window again:", page("note") ?? "")
                swipeFromLeft()
                until("the windows again") { page("open") as? Bool == false }
                button("TextEdit").tap()
                sleep(3)
            }
            return false
        }
        print("STEP the taps were", page("taps") ?? "")
    }

    func testConnect() throws {
        start()
        sleep(2)
        picture("empty")

        button("扫码添加").tap()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.element(boundBy: 1)
        if allow.waitForExistence(timeout: 5) {
            picture("question")
            allow.tap()
        }
        until("the camera") { button("关闭相机").exists }
        sleep(2)
        picture("scan")
        swipeFromLeft()
        until("the step back to close the camera") { !button("关闭相机").exists }

        try connect()
        XCTAssertTrue(button("我的电脑").exists)
        sleep(3)
        picture("computer")

        openWindow()
        let before = page("time") as? Int ?? 0
        sleep(2)
        XCTAssertGreaterThan(page("time") as? Int ?? 0, before, "the video must move")
        picture("window")

        swipeFromLeft()
        until("the step back to lead to the windows") { page("open") as? Bool == false }
        swipeFromLeft()
        until("the step back to lead to the list") { button("输入地址").exists && button("的选项").exists }
    }

    func testFullScreen() throws {
        start()
        try connect()
        openWindow()

        // The tools fold away after a few seconds, sooner than the test finds a button in a slow simulator.
        let tools = place(button("文件、剪贴板和画面设置"))
        tools.tap()
        until("the tools") { page("at") is [Double] }
        picture("tools")
        // The phone calls the button larger than it is, so its place comes from the page.
        let at = try XCTUnwrap(page("at") as? [Double])
        let top = app.webViews.firstMatch.frame.minY
        let fullScreen = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at[0], dy: at[1] + top))
        for round in 0 ..< 2 {
            // The tools may fold away before a slow simulator taps the button.
            for _ in 0 ..< 6 where page("full") as? Bool != true {
                until("the tools to fold away") { page("tools") as? Bool == false }
                tools.tap()
                usleep(600_000)
                fullScreen.tap()
                sleep(2)
            }
            until("full screen on its side") { page("full") as? Bool == true && page("wide") as? Bool == true }
            // The bar hides after 2.4 seconds. In a slow simulator the second swipe can be too late and brings it again.
            for attempt in 0 ..< 6 where page("full") as? Bool != false {
                let first = round == 0 && attempt == 0
                until("the bar to hide") { page("hidden") as? Bool == true }
                if first { picture("full-screen") }
                swipeFromLeft()
                if first {
                    usleep(400_000)
                    picture("bar")
                }
                swipeFromLeft()
                sleep(2)
            }
            until("the way back") { page("full") as? Bool == false && page("wide") as? Bool == false }
            XCTAssertTrue((page("seen") as? String ?? "").hasSuffix("only bar small"), "first the bar, then out: \(page("seen") ?? "")")
        }
        picture("window-again")
    }

    func testFilesAndNames() throws {
        start()
        try connect()
        probeButton.tap()
        until("the saved file") { app.staticTexts.matching(NSPredicate(format: "label CONTAINS '已保存'")).firstMatch.exists }
        picture("download")
        until("the clipboard") { page("clip") as? String == "from the computer" }

        swipeFromLeft()
        until("the step back to lead to the list") { button("输入地址").exists && button("的选项").exists }
        until("the computer to answer") { button("毫秒").exists }
        picture("list")

        // Its name, with the key that deletes.
        button("的选项").tap()
        let field = app.webViews.textFields.firstMatch
        field.tap()
        field.typeText("Office")
        picture("name")
        let delete = app.keyboards.keys.matching(NSPredicate(format: "label IN {'delete', '删除'} OR identifier == 'delete'")).firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "the keyboard of the phone must be open")
        delete.tap()
        delete.tap()
        // The tap may put the new letters before or behind the old name.
        let name = field.value as? String ?? ""
        XCTAssertTrue(name.contains("Offi") && !name.contains("Offic"), "deleting must work: \(name)")
        button("完成").tap()

        sleep(3) // WebKit writes the sign-in a moment later
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.terminate()
        app.launch()
        until("the saved computer") { button("Offi").exists }
        app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Offi' AND NOT label CONTAINS '的选项'")).firstMatch.tap()
        XCTAssertTrue(arrive(), "the sign-in must survive a restart")
    }

    /// Last by name: the list keeps this computer, and the other tests expect only one.
    func testUnreachable() {
        start()
        enter("10.255.255.1")
        until("a word about a computer that is off", 40) { button("重试").exists }
        picture("unreachable")
    }
}
