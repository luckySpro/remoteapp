import ObjectiveC
import UIKit
import WebKit

/// One of the two pages. MainController leaves the space for the notch and the keyboard, so the page itself sees none.
final class Page: WKWebView {
    override var safeAreaInsets: UIEdgeInsets { .zero }

    init(scripts: [String], configure: (WKWebViewConfiguration) -> Void) {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        for script in scripts {
            configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        configure(configuration)
        super.init(frame: .zero, configuration: configuration)
        Page.hideFormBar
        allowsLinkPreview = false
        allowsBackForwardNavigationGestures = false
        isOpaque = false
        backgroundColor = .clear
        scrollView.backgroundColor = .clear
        scrollView.bounces = false
        scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        isInspectable = true
        #endif
    }

    required init?(coder: NSCoder) { fatalError("Made in code only") }

    /// The bar with arrows above the keyboard is for forms. Here it would only cover a part of the picture.
    private static let hideFormBar: Void = {
        let bar = #selector(getter: UIResponder.inputAccessoryView)
        guard let content = NSClassFromString("WKContentView"), let method = class_getInstanceMethod(content, bar) else { return }
        let none: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
        class_replaceMethod(content, bar, imp_implementationWithBlock(none), method_getTypeEncoding(method))
    }()
}

/// Serves the start page out of the app. WebKit trusts such an address like HTTPS, so the page may use the camera,
/// and it may still ask plain-http computers.
final class AppFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "remoteapp"
    static let start = URL(string: "remoteapp://localhost/index.html")!
    private static let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "svg": "image/svg+xml"]

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let file = Bundle.main.resourceURL!.appendingPathComponent("app").appendingPathComponent(url.lastPathComponent)
        let data = try? Data(contentsOf: file)
        let type = data == nil ? "text/plain" : AppFiles.types[url.pathExtension] ?? "text/plain"
        let headers = ["Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: nil, headerFields: headers)!)
        task.didReceive(data ?? Data())
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

/// WebKit keeps its message handlers alive, and they must not keep the window alive in turn.
final class Messages: NSObject, WKScriptMessageHandler {
    private let receive: ([String: Any]) -> Void

    init(_ receive: @escaping ([String: Any]) -> Void) {
        self.receive = receive
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let text = message.body as? String,
              let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
        receive(object)
    }
}

/// Text only. The system itself asks the person before it hands over what another app copied.
final class Paste: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        replyHandler(message.frameInfo.isMainFrame ? UIPasteboard.general.string ?? "" : "", nil)
    }
}
