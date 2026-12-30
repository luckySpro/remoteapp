import Darwin
import Foundation
import os

/// Finds other computers on an EasyTier network. The EasyTier app for the Mac has neither a command line tool nor an
/// open management port, so nothing can be asked for the members: the addresses of its own network are tried instead.
enum EasyTier {
    struct Network: Equatable, Sendable {
        let address: String
        let prefix: Int
    }

    private struct Cached<Value: Sendable>: Sendable {
        var value: Value
        var at: ContinuousClock.Instant
    }

    private static let networksCache = OSAllocatedUnfairLock<Cached<[Network]>?>(initialState: nil)
    private static let foundCache = OSAllocatedUnfairLock<Cached<[Found]>?>(initialState: nil)

    // MARK: - Networks

    /// The addresses this Mac has on EasyTier, empty when EasyTier is not running. Read at most every ten seconds.
    static func networks(fresh: Bool = false) -> [Network] {
        if !fresh, let cached = networksCache.withLock({ $0 }), .now - cached.at < .seconds(10) { return cached.value }
        let value = isRunning() ? readNetworks() : []
        networksCache.withLock { $0 = Cached(value: value, at: .now) }
        return value
    }

    /// Tunnels of a Mac are all called utun and a number, so the process tells whether one can belong to EasyTier.
    /// macOS does not say which program owns one: another VPN with a private network is searched as well.
    private static func isRunning() -> Bool {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL]
        var size = 0
        guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 0 else { return false }
        let stride = MemoryLayout<kinfo_proc>.stride
        // Room for processes that start in between.
        var processes = [kinfo_proc](repeating: kinfo_proc(), count: size / stride + 32)
        size = processes.count * stride
        guard sysctl(&mib, 3, &processes, &size, nil, 0) == 0 else { return false }
        return processes.prefix(size / stride).contains { process in
            withUnsafeBytes(of: process.kp_proc.p_comm) { $0.starts(with: "easytier".utf8) }
        }
    }

    private static func readNetworks() -> [Network] {
        var pointer: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&pointer) == 0, let first = pointer else { return [] }
        defer { freeifaddrs(first) }
        var result: [Network] = []
        for current in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let item = current.pointee
            guard (Int32(item.ifa_flags) & IFF_UP) != 0, String(cString: item.ifa_name).hasPrefix("utun"),
                  let addr = item.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
                  let mask = item.ifa_netmask else { continue }
            // The family of a netmask is often left empty, so both are read as IPv4.
            let ip = addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let bits = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            if let own = network(ip: ip, mask: bits), !result.contains(own) { result.append(own) }
        }
        return result
    }

    /// Nil for what cannot be EasyTier: Tailscale and proxies give a tunnel a single address or a public range.
    static func network(ip: UInt32, mask: UInt32) -> Network? {
        let prefix = mask.nonzeroBitCount
        guard mask.leadingZeroBitCount == 0, (~mask &+ 1).nonzeroBitCount == 1, (8...30).contains(prefix) else { return nil }
        let isPrivate = ip >> 24 == 10 || ip >> 20 == 0xAC1 || ip >> 16 == 0xC0A8
        return isPrivate ? Network(address: text(ip), prefix: prefix) : nil
    }

    private static func text(_ ip: UInt32) -> String {
        "\(ip >> 24).\(ip >> 16 & 255).\(ip >> 8 & 255).\(ip & 255)"
    }

    /// Every other address of the network. Of one larger than 256 addresses, only the 256 around this Mac.
    static func candidates(in network: Network) -> [String] {
        let parts = network.address.split(separator: ".").compactMap { UInt32($0) }
        guard parts.count == 4 else { return [] }
        let own = parts.reduce(0) { $0 << 8 | $1 }
        let size: UInt32 = 1 << (32 - UInt32(max(network.prefix, 24)))
        let start = own & ~(size - 1)
        guard size > 2 else { return [] }
        return (start + 1..<start + size - 1).filter { $0 != own }.map(text)
    }

    // MARK: - Computers

    struct Found: Equatable, Sendable {
        let address: String
        let port: UInt16
        let latencyMs: Int
    }

    /// Rows for /api/peers. Without `fresh`, an answer of the last 30 seconds is used again.
    static func peers(ports: [UInt16], fresh: Bool) async -> [[String: Any]] {
        let joined = networks(fresh: fresh)
        guard !joined.isEmpty else { return [] }
        if !fresh, let cached = foundCache.withLock({ $0 }), .now - cached.at < .seconds(30) { return cached.value.map(row) }
        let targets = joined.flatMap { candidates(in: $0) }.flatMap { address in ports.map { (address: address, port: $0) } }
        let found = await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async { continuation.resume(returning: scan(targets)) }
        }
        foundCache.withLock { $0 = Cached(value: found, at: .now) }
        return found.map(row)
    }

    static func row(_ found: Found) -> [String: Any] {
        [
            "id": "et:\(found.address)", "name": found.address, "dns": found.address, "os": "",
            "url": DirectNetwork.baseURL(ip: found.address, port: found.port), "network": "easytier",
            "deviceType": "desktop", "available": true, "canWake": false, "viewing": false, "latencyMs": found.latencyMs,
        ]
    }

    /// An app may have 256 files open, so the addresses are tried in groups.
    static func scan(_ targets: [(address: String, port: UInt16)], timeoutMs: Int = 1500) -> [Found] {
        var found: [Found] = []
        for start in stride(from: 0, to: targets.count, by: 96) {
            found += connect(Array(targets[start..<min(start + 96, targets.count)]), timeoutMs: timeoutMs)
        }
        return found
    }

    private static func connect(_ targets: [(address: String, port: UInt16)], timeoutMs: Int) -> [Found] {
        var waiting: [(fd: Int32, target: Int)] = []
        var open: [(fd: Int32, target: Int, latencyMs: Int)] = []
        let started = DispatchTime.now().uptimeNanoseconds
        func elapsed() -> Int { Int((DispatchTime.now().uptimeNanoseconds - started) / 1_000_000) }
        for (index, target) in targets.enumerated() {
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = target.port.bigEndian
            guard inet_pton(AF_INET, target.address, &addr.sin_addr) == 1 else { continue }
            let fd = socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { continue }
            var on: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
            _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
            _ = fcntl(fd, F_SETFL, O_NONBLOCK)
            let result = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if result == 0 {
                open.append((fd, index, max(1, elapsed())))
            } else if errno == EINPROGRESS {
                waiting.append((fd, index))
            } else {
                close(fd)
            }
        }
        while !waiting.isEmpty, elapsed() < timeoutMs {
            var polls = waiting.map { pollfd(fd: $0.fd, events: Int16(POLLOUT), revents: 0) }
            let ready = poll(&polls, nfds_t(polls.count), Int32(max(1, timeoutMs - elapsed())))
            if ready < 0, errno != EINTR { break }
            guard ready > 0 else { continue }
            var rest: [(fd: Int32, target: Int)] = []
            for (item, state) in zip(waiting, polls) {
                guard state.revents != 0 else { rest.append(item); continue }
                var error: Int32 = 0
                var length = socklen_t(MemoryLayout<Int32>.size)
                if getsockopt(item.fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0, error == 0 {
                    open.append((item.fd, item.target, max(1, elapsed())))
                } else {
                    close(item.fd)
                }
            }
            waiting = rest
        }
        waiting.forEach { close($0.fd) }
        guard !open.isEmpty else { return [] }

        let answers = OSAllocatedUnfairLock<[Int]>(initialState: [])
        let connections = open
        DispatchQueue.concurrentPerform(iterations: connections.count) { index in
            let item = connections[index]
            if isRemoteApp(item.fd, host: "\(targets[item.target].address):\(targets[item.target].port)") {
                answers.withLock { $0.append(index) }
            }
            close(item.fd)
        }
        return answers.withLock { $0 }.sorted { connections[$0].target < connections[$1].target }.map {
            let item = connections[$0]
            return Found(address: targets[item.target].address, port: targets[item.target].port, latencyMs: item.latencyMs)
        }
    }

    /// Reads the public page description, the only thing a computer tells without its password.
    private static func isRemoteApp(_ fd: Int32, host: String) -> Bool {
        _ = fcntl(fd, F_SETFL, 0)
        var limit = timeval(tv_sec: 3, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        let request = Array("GET /viewer.webmanifest HTTP/1.1\r\nHost: \(host)\r\nConnection: close\r\n\r\n".utf8)
        guard send(fd, request, request.count, 0) == request.count else { return false }
        var reply = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        let deadline = DispatchTime.now().uptimeNanoseconds + 3_000_000_000
        while reply.count < 16_384, DispatchTime.now().uptimeNanoseconds < deadline {
            let count = recv(fd, &buffer, buffer.count, 0)
            guard count > 0 else { break }
            reply.append(contentsOf: buffer[0..<count])
            if isRemoteApp(reply) { return true }
        }
        return false
    }

    static func isRemoteApp(_ reply: Data) -> Bool {
        guard reply.starts(with: Data("HTTP/1.1 200".utf8)), let gap = reply.range(of: Data("\r\n\r\n".utf8)) else { return false }
        return (try? JSONObject.decode(Data(reply[gap.upperBound...])))?["name"] as? String == "RemoteApp"
    }
}
