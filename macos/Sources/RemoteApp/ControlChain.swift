import Foundation

/// Keeps computers from controlling each other in a circle, where one key press would repeat forever.
/// linux/src/host/tr_host_loop.c explains how hosts ask each other.
enum ControlChain {
    static let maxHops = 4
    /// A hop may try three addresses. Computers that are away end at the connect limit.
    static let hopSeconds = 6.0

    static func isQuestion(_ request: HTTPRequest) -> Bool {
        request.path == "/api/control-state" && request.query["chain"] != nil
    }

    static func isToken(_ token: String) -> Bool {
        token.utf8.count == 32 && token.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func newToken() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        return URLSession(configuration: config)
    }()

    /// Nil when no host answered.
    static func ask(_ origin: URL, token: String, hops: Int, end: Bool) async -> Bool? {
        guard let url = URL(string: "\(origin.absoluteString)/api/control-state?chain=\(token)&hops=\(hops)") else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: hopSeconds * Double(hops + 1))
        if end {
            request.httpMethod = "POST"
            request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        }
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return viewing(data)
    }

    /// The system refuses plain HTTP to other computers in a URL request, so this uses a socket.
    static func askDirect(_ address: String, port: UInt16, token: String, hops: Int, end: Bool) async -> Bool? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: readAnswer(address, port: port, token: token, hops: hops, end: end))
            }
        }
    }

    /// A URL request has no limit of its own for connecting, so a computer that is away is found out here.
    /// Over a relay, a computer that does answer can need more than two seconds.
    static func answers(_ address: String, port: UInt16) async -> Bool {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let fd = connected(address, port: port, timeoutMs: 4000)
                if let fd { close(fd) }
                continuation.resume(returning: fd != nil)
            }
        }
    }

    private static func connected(_ address: String, port: UInt16, timeoutMs: Int32) -> Int32? {
        var hints = addrinfo()
        hints.ai_flags = AI_NUMERICHOST
        hints.ai_socktype = SOCK_STREAM
        var list: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(address, String(port), &hints, &list) == 0, let target = list else { return nil }
        defer { freeaddrinfo(list) }
        let fd = socket(target.pointee.ai_family, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        _ = fcntl(fd, F_SETFL, O_NONBLOCK)
        if connect(fd, target.pointee.ai_addr, target.pointee.ai_addrlen) == 0 { return fd }
        var state = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        var failure: Int32 = 0
        var length = socklen_t(MemoryLayout<Int32>.size)
        guard errno == EINPROGRESS, poll(&state, 1, timeoutMs) == 1,
              getsockopt(fd, SOL_SOCKET, SO_ERROR, &failure, &length) == 0, failure == 0 else {
            close(fd)
            return nil
        }
        return fd
    }

    private static func readAnswer(_ address: String, port: UInt16, token: String, hops: Int, end: Bool) -> Bool? {
        guard let fd = connected(address, port: port, timeoutMs: 1000) else { return nil }
        defer { close(fd) }
        let host = address.contains(":") ? "[\(address)]:\(port)" : "\(address):\(port)"
        let request = Array((end ? "POST" : "GET").utf8) + Array(" /api/control-state?chain=\(token)&hops=\(hops) HTTP/1.1\r\nHost: \(host)\r\n".utf8)
            + Array((end ? "Origin: http://\(host)\r\nContent-Length: 0\r\n" : "").utf8) + Array("Connection: close\r\n\r\n".utf8)
        guard send(fd, request, request.count, 0) == request.count else { return nil }
        var reply = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(hopSeconds * Double(hops + 1) * 1e9)
        while reply.count < 8192 {
            let now = DispatchTime.now().uptimeNanoseconds
            var state = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            guard now < deadline, poll(&state, 1, Int32((deadline - now) / 1_000_000) + 1) == 1 else { return nil }
            let count = recv(fd, &buffer, buffer.count, 0)
            guard count > 0 else { break }
            reply.append(contentsOf: buffer[0..<count])
            if let answer = answer(in: reply) { return answer }
        }
        return nil
    }

    static func answer(in reply: Data) -> Bool? {
        guard reply.starts(with: Data("HTTP/1.1 200".utf8)), let gap = reply.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        return viewing(Data(reply[gap.upperBound...]))
    }

    private static func viewing(_ body: Data) -> Bool? {
        (try? JSONObject.decode(body)).flatMap { JSONObject.bool($0, "viewing") }
    }
}

extension HostController {
    /// Asks the host on the computer at `address`, over Tailscale when it is there, or on the port for passwords.
    private func askComputer(_ address: String, token: String, hops: Int, end: Bool) async -> Bool {
        let peer = access?.peers.first { $0.TailscaleIPs?.contains { $0.lowercased() == address } == true }
        if let peer, ["ios", "android", "tvos"].contains(peer.OS.lowercased()) { return false } // phones have no host to ask
        if let peer, ["macOS", "windows", "linux"].contains(peer.OS), let url = peer.url,
           await ControlChain.answers(address, port: UInt16(TSAccess.remotePort)),
           let viewing = await ControlChain.ask(url, token: token, hops: hops, end: end) { return viewing }
        var ports = [DirectNetworkConfig.defaultPort]
        if directConfig.port != ports[0] { ports.append(directConfig.port) }
        for port in ports {
            if let viewing = await ControlChain.askDirect(address, port: port, token: token, hops: hops, end: end) { return viewing }
        }
        return false
    }

    /// Whether the viewer's computer is controlled by this one, directly or through others. `end` also ends that.
    func closesCircle(_ viewer: String, end: Bool) async -> Bool {
        let token = ControlChain.newToken()
        chainTokens.insert(token)
        defer { chainTokens.remove(token) }
        return await askComputer(viewer, token: token, hops: ControlChain.maxHops, end: end)
    }

    func handleControlState(_ req: HostRequest) async throws -> [String: Any] {
        let end = req.method == "POST"
        guard let token = req.query["chain"] else { // versions before the chain ask only about themselves
            let caller = Self.normalizeClientIP(req.clientIP)
            if end, let caller { media.endViewers(address: caller) }
            return ["viewing": !end && caller.map { media.controllingAddresses.contains($0) } == true]
        }
        guard ControlChain.isToken(token) else { throw PlatformError("Invalid chain.", status: 400) }
        let hops = min(req.query["hops"].flatMap(Int.init) ?? 0, ControlChain.maxHops)
        // The first one asked is the viewer's computer. This one is that computer when it views itself.
        if chainTokens.contains(token) { return ["viewing": !end && hops < ControlChain.maxHops] }
        guard hops > 0 else { return ["viewing": false] }
        for address in media.controllingAddresses {
            guard await askComputer(address, token: token, hops: hops - 1, end: false) else { continue }
            guard end else { return ["viewing": true] }
            media.endViewers(address: address)
        }
        return ["viewing": false]
    }
}
