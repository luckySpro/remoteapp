import XCTest
@testable import RemoteApp

final class UpdateSignatureTests: XCTestCase {
    // Same sample as shared/UpdateSample.h.
    private let key = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1p8y/KcgoEQNilYt0lzyrpDcr0t/IGnMIiAKOtmRAYpWDQP5MSM/NCNtzGOQGYO2GWRl0XMXp83FUKYzz5PF9cjHvQX3EGF8H+LDzowEfMPlvyHEcyYLBvUb3fKIlIW88oUoPnzPNYs4YO7qL60noDxFUjPXwJPZQ/U3HLT4fqFRT0gfwfLNdDUh2uSrwMQM25qo9chXeHbh1Dtb5fRvzHGxflNItPxedq1hO8rRgtEkpyuuEoaM80pW1suXUqjAm83xv/xEW/FvPZ2dEE9P2Wq6rEzC7GholOV6LrOr73Vk+HIgPdGSpaMxom8ULHVrmmqjAgo4TI7tqL7e/DmwiQIDAQAB"
    private let signed = #"{"version": "1.0.0", "signed": "{\"version\":\"9.9.9\",\"platforms\":{}}", "signature": "d+4ubPo8XwNpdbMJ2x51gbFdvzPMNfZ7xEA3+hzsw4sUSTGgxXWojk8CNKB7EEov0XPpazycQRnd2NQfsfucSAgYjc04f8vAGszR3clYFVk95eVRCfCJIBH8vNr0TDjDN0hPa+k4CJbHm2O2EKsH/48sB5ys1pzstAAWG45/H/bzg/7U/1DfoNyCij5zK9/5+0k451udN66HppD/zCJ4ysL/NzWnext10UfiqtXV333BiEH1YGq+sD1swGMVKzI8dT1MJe7uFduDtm22P5z8hAPlc1yi9Mcwemf3n51VGMnOhxUxu3JV6zkTBMLtkABxngvDu+1vsszqNTt9N9kfvg=="}"#

    func testAcceptsOnlyTheSignedPayload() throws {
        let payload = try UpdateSignature.open(Data(signed.utf8), key: key)
        XCTAssertEqual(String(decoding: payload, as: UTF8.self), #"{"version":"9.9.9","platforms":{}}"#)
        XCTAssertThrowsError(try UpdateSignature.open(Data(signed.replacingOccurrences(of: "9.9.9", with: "9.9.8").utf8), key: key))
        XCTAssertThrowsError(try UpdateSignature.open(Data(#"{"version":"9.9.9","platforms":{}}"#.utf8), key: key))
        XCTAssertThrowsError(try UpdateSignature.open(Data(signed.utf8), key: "AAAA"))
    }
}
