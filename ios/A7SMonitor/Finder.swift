import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// Looks for cameras by knocking on the ports they use, across the Wi-Fi network.
enum Finder {
    /// This device's Wi-Fi address, if it is on a private network.
    static func ownAddress() -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        var i = list
        while let p = i {
            defer { i = p.pointee.ifa_next }
            guard let a = p.pointee.ifa_addr, Int32(a.pointee.sa_family) == AF_INET, String(cString: p.pointee.ifa_name).hasPrefix("en") else { continue }
            var b = [CChar](repeating: 0, count: 64)
            a.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { var s = $0.pointee.sin_addr; inet_ntop(AF_INET, &s, &b, 64) }
            let s = String(cString: b)
            if Bridge.isPrivate(s) { return s }
        }
        return nil
    }

    /// Which of these hosts accept a connection. In batches: iOS allows 256 open files.
    static func open(_ hosts: [String], _ port: UInt16) -> [String] {
        var found: [String] = []
        for start in stride(from: 0, to: hosts.count, by: 90) {
            var fds: [pollfd] = [], names: [String] = []
            for h in hosts[start..<min(start + 90, hosts.count)] {
                #if canImport(Darwin)
                let fd = socket(AF_INET, SOCK_STREAM, 0)
                #else
                let fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
                #endif
                guard fd >= 0 else { continue }
                guard var a = Socket.address(h, port) else { close(fd); continue }
                _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
                _ = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
                fds.append(pollfd(fd: fd, events: Int16(POLLOUT), revents: 0))
                names.append(h)
            }
            usleep(350_000)
            _ = poll(&fds, nfds_t(fds.count), 0)
            for (i, p) in fds.enumerated() {
                var e: Int32 = 0, n = socklen_t(4)
                if Int32(p.revents) & Int32(POLLOUT) != 0, getsockopt(p.fd, SOL_SOCKET, SO_ERROR, &e, &n) == 0, e == 0 { found.append(names[i]) }
                close(p.fd)
            }
        }
        return found
    }

    static func search(_ session: URLSession, extra: [String] = []) -> [[String: String]] {
        var hosts = extra
        if let own = ownAddress() {
            let net = own.split(separator: ".").prefix(3).joined(separator: ".")
            hosts += (1..<255).map { "\(net).\($0)" }.filter { $0 != own }
        }
        var out = open(hosts, 15740).map { ["kind": "ptp", "name": "Sony camera", "addr": $0] }
        for port in [UInt16(8080), 10000] {
            for h in open(hosts, port) {
                let base = "http://\(h):\(port)"
                if port == 8080, let r = fetch(session, base + "/ccapi", nil), r.contains("/ccapi/ver") {
                    let info = fetch(session, base + "/ccapi/ver100/deviceinformation", nil).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                    out.append(["kind": "canon", "name": info?["productname"] as? String ?? "Canon camera", "addr": h, "url": base + "/ccapi"])
                } else if let r = fetch(session, base + "/sony/camera", #"{"method":"getAvailableApiList","params":[],"id":1,"version":"1.0"}"#), r.contains(#""result""#) {
                    out.append(["kind": "sony", "name": name(session, h), "addr": h, "url": base + "/sony/camera"])
                }
            }
        }
        return out
    }

    private static func name(_ session: URLSession, _ h: String) -> String {
        guard let d = fetch(session, "http://\(h):64321/scalarwebapi_dd.xml", nil), let a = d.range(of: "<friendlyName>"), let b = d.range(of: "</friendlyName>"), a.upperBound < b.lowerBound else { return "Sony camera" }
        return String(d[a.upperBound..<b.lowerBound])
    }

    private static func fetch(_ session: URLSession, _ url: String, _ post: String?) -> String? {
        guard let u = URL(string: url) else { return nil }
        var r = URLRequest(url: u)
        r.timeoutInterval = 2.5
        if let post { r.httpMethod = "POST"; r.httpBody = Data(post.utf8); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        session.dataTask(with: r) { d, res, _ in
            if let d, (res as? HTTPURLResponse)?.statusCode == 200 { box.value = String(decoding: d, as: UTF8.self) }
            done.signal()
        }.resume()
        done.wait()
        return box.value
    }

    private final class Box: @unchecked Sendable { var value: String? }
}
