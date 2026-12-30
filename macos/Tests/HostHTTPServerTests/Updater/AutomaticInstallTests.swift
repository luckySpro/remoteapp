import XCTest
@testable import RemoteApp

final class AutomaticInstallTests: XCTestCase {
    func testWaitsForAQuietMoment() {
        func may(sessions: Int = 0, open: Bool = true, unsaved: Bool = false, idle: TimeInterval = 300) -> Bool {
            AppDelegate.mayInstallAutomatically(sessions: sessions, windowOpen: open, unsaved: unsaved, idle: idle)
        }
        XCTAssertTrue(may())
        XCTAssertTrue(may(open: false, idle: 0))
        XCTAssertFalse(may(idle: 299), "somebody uses this Mac or controls another computer from it")
        XCTAssertFalse(may(unsaved: true, idle: 9000))
        XCTAssertFalse(may(sessions: 1, open: false, idle: 9000))
    }
}
