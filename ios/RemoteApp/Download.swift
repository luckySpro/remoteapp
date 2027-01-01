import WebKit

/// Puts files from the computer into the app's folder in Files.
final class Downloads: NSObject, WKDownloadDelegate {
    private let say: (String) -> Void
    private var files: [ObjectIdentifier: URL] = [:]

    init(say: @escaping (String) -> Void) {
        self.say = say
    }

    func take(_ download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        if let code = (response as? HTTPURLResponse)?.statusCode, code != 200 {
            say(text("not_saved", suggestedFilename))
            return completionHandler(nil)
        }
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let wanted = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
        let name = wanted.deletingPathExtension().lastPathComponent
        let ending = wanted.pathExtension.isEmpty ? "" : "." + wanted.pathExtension
        var file = wanted
        var count = 1
        // Another download may have chosen the same name without having written anything yet.
        while FileManager.default.fileExists(atPath: file.path) || files.values.contains(file) {
            count += 1
            file = folder.appendingPathComponent("\(name) \(count)\(ending)")
        }
        files[ObjectIdentifier(download)] = file
        say(text("saving", file.lastPathComponent))
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = files.removeValue(forKey: ObjectIdentifier(download)) else { return }
        say(text("saved", file.lastPathComponent))
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        guard let file = files.removeValue(forKey: ObjectIdentifier(download)) else { return }
        try? FileManager.default.removeItem(at: file)
        say(text("not_saved", file.lastPathComponent))
    }

    private func text(_ key: String, _ name: String) -> String {
        String(format: NSLocalizedString(key, comment: ""), name)
    }
}
