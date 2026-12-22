import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

struct PTPResponse { let code: UInt16; let data: Data }
struct Problem: LocalizedError { let errorDescription: String?; init(_ s: String) { errorDescription = s } }

/// A camera that takes PTP commands, one at a time.
protocol PTPLink: AnyObject {
    var name: String { get }
    func send(_ code: UInt16, _ params: [UInt32], _ out: Data?, _ reply: @escaping (Result<PTPResponse, Error>) -> Void)
    func close()
}

/// Little endian helpers.
extension Data {
    mutating func put<T: FixedWidthInteger>(_ v: T) { Swift.withUnsafeBytes(of: v.littleEndian) { append(contentsOf: $0) } }
    func u16(_ o: Int) -> UInt16 { UInt16(self[startIndex + o]) | UInt16(self[startIndex + o + 1]) << 8 }
    func u32(_ o: Int) -> UInt32 { UInt32(u16(o)) | UInt32(u16(o + 2)) << 16 }
}

/// A plain blocking TCP connection with timeouts.
final class Socket {
    private var fd: Int32 = -1
    private let lock = NSLock()

    init?(_ host: String, _ port: UInt16, seconds: Int) {
        #if canImport(Darwin)
        let stream = SOCK_STREAM
        #else
        let stream = Int32(SOCK_STREAM.rawValue)
        #endif
        fd = socket(AF_INET, stream, 0)
        guard fd >= 0, var a = Socket.address(host, port) else { return nil }
        #if canImport(Darwin)
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, 4)
        #endif
        var one: Int32 = 1
        setsockopt(fd, Int32(IPPROTO_TCP), TCP_NODELAY, &one, 4)
        let flags = fcntl(fd, F_GETFL)
        _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)
        _ = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        var p = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        var e: Int32 = 0, n = socklen_t(4)
        guard poll(&p, 1, Int32(seconds * 1000)) == 1, getsockopt(fd, SOL_SOCKET, SO_ERROR, &e, &n) == 0, e == 0 else { close(); return nil }
        _ = fcntl(fd, F_SETFL, flags)
        timeout(seconds)
    }

    deinit { close() }

    static func address(_ host: String, _ port: UInt16) -> sockaddr_in? {
        var a = sockaddr_in()
        a.sin_family = sa_family_t(AF_INET)
        a.sin_port = port.bigEndian
        return inet_pton(AF_INET, host, &a.sin_addr) == 1 ? a : nil
    }

    func timeout(_ seconds: Int) {
        var t = timeval()
        t.tv_sec = .init(seconds)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &t, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &t, socklen_t(MemoryLayout<timeval>.size))
    }

    func write(_ d: Data) -> Bool {
        d.withUnsafeBytes { b in
            var at = 0
            while at < b.count {
                #if canImport(Darwin)
                let n = Darwin.send(fd, b.baseAddress! + at, b.count - at, 0)
                #else
                let n = Glibc.send(fd, b.baseAddress! + at, b.count - at, Int32(MSG_NOSIGNAL))
                #endif
                if n <= 0 { return false }
                at += n
            }
            return true
        }
    }

    func read(_ count: Int) -> Data? {
        if count == 0 { return Data() }
        var d = Data(count: count)
        let ok = d.withUnsafeMutableBytes { b -> Bool in
            var at = 0
            while at < count {
                let n = recv(fd, b.baseAddress! + at, count - at, 0)
                if n <= 0 { return false }
                at += n
            }
            return true
        }
        return ok ? d : nil
    }

    /// Wakes any read in progress; the number itself is freed once.
    func close() {
        lock.lock()
        defer { lock.unlock() }
        guard fd >= 0 else { return }
        shutdown(fd, Int32(SHUT_RDWR))
        #if canImport(Darwin)
        Darwin.close(fd)
        #else
        Glibc.close(fd)
        #endif
        fd = -1
    }
}

/// PTP over a network (CIPA DC-005): one connection for commands, one for events.
final class PTPIP: PTPLink {
    private(set) var name = ""
    private let command: Socket, events: Socket
    private let queue = DispatchQueue(label: "ptpip")
    private var transaction: UInt32 = 0
    private var dead = false

    private static func packet(_ kind: UInt32, _ body: Data = Data()) -> Data {
        var d = Data()
        d.put(UInt32(8 + body.count)); d.put(kind); d.append(body)
        return d
    }

    private static func next(_ s: Socket) -> (UInt32, Data)? {
        guard let h = s.read(8), h.u32(0) >= 8, h.u32(0) < 1 << 30, let b = s.read(Int(h.u32(0)) - 8) else { return nil }
        return (h.u32(4), b)
    }

    /// Blocks while connecting; the first time, someone has to press OK on the camera.
    init(_ host: String, id: Data) throws {
        let refused = "The camera refused the connection. On the camera, open Network, PC Remote Function, Pairing, then try again."
        guard let c = Socket(host, 15740, seconds: 5) else {
            if Socket(host, 22, seconds: 2) != nil { throw Problem("On the camera, turn off Access Authen. Settings under Network. This app can’t sign in to it yet.") }
            throw Problem("The camera did not answer. Check that PC Remote is on.")
        }
        var hello = Data(id.prefix(16))
        for u in "A7S Monitor\0".utf16 { hello.put(u) }
        hello.put(UInt32(0x10000))
        c.timeout(40)
        guard c.write(Self.packet(1, hello)), let (k, ack) = Self.next(c), k == 2, ack.count >= 4 else { throw Problem(refused) }
        var i = 20
        while i + 1 < ack.count, ack.u16(i) != 0 { name.unicodeScalars.append(Unicode.Scalar(ack.u16(i)) ?? " "); i += 2 }
        guard let e = Socket(host, 15740, seconds: 5), e.write(Self.packet(3, Data(ack.prefix(4)))), let (k2, _) = Self.next(e), k2 == 4 else {
            throw Problem("The camera closed the connection. Try again.")
        }
        c.timeout(30)
        e.timeout(0)
        command = c
        events = e
        // Events are not needed, but the camera checks that someone listens.
        Thread.detachNewThread { while let (k, _) = Self.next(e) { if k == 13 { _ = e.write(Self.packet(14)) } } }
        let r = try exchange(0x1002, [1], nil)
        guard r.code == 0x2001 || r.code == 0x201e else { throw Problem(refused) }
    }

    deinit { close() }

    func send(_ code: UInt16, _ params: [UInt32], _ out: Data?, _ reply: @escaping (Result<PTPResponse, Error>) -> Void) {
        queue.async {
            if self.dead { return reply(.failure(Problem("The camera stopped answering"))) }
            do { reply(.success(try self.exchange(code, params, out))) } catch { self.dead = true; self.close(); reply(.failure(error)) }
        }
    }

    private func exchange(_ code: UInt16, _ params: [UInt32], _ out: Data?) throws -> PTPResponse {
        let gone = Problem("The camera stopped answering")
        transaction += 1
        var b = Data()
        b.put(UInt32(out == nil ? 1 : 2)); b.put(code); b.put(transaction)
        params.forEach { b.put($0) }
        var message = Self.packet(6, b)
        if let out {
            var t = Data()
            t.put(transaction)
            var start = t
            start.put(UInt64(out.count))
            message += Self.packet(9, start) + Self.packet(12, t + out)
        }
        guard command.write(message) else { throw gone }
        var data = Data()
        while true {
            guard let (k, body) = Self.next(command) else { throw gone }
            switch k {
            case 10, 12: data.append(body.dropFirst(4))
            case 7:
                guard body.count >= 6 else { throw gone }
                return PTPResponse(code: body.u16(0), data: data)
            case 13: _ = command.write(Self.packet(14))
            default: break
            }
        }
    }

    func close() { command.close(); events.close() }
}

/// PTP over USB framing: length, type, code, transaction, then the payload.
enum PTP {
    static func command(_ code: UInt16, _ transaction: UInt32, _ params: [UInt32]) -> Data {
        var d = Data()
        d.put(UInt32(12 + params.count * 4)); d.put(UInt16(1)); d.put(code); d.put(transaction)
        params.forEach { d.put($0) }
        return d
    }

    private static func isResponse(_ d: Data) -> Bool { (12...32).contains(d.count) && Int(d.u32(0)) == d.count && d.u16(4) == 3 }

    /// Apple returns the data and the 12 byte response block separately. Which comes
    /// first has differed between releases, so the response is recognised by shape.
    static func response(_ a: Data, _ b: Data) -> PTPResponse? {
        let (r, d) = isResponse(b) ? (b, a) : (a, b)
        guard isResponse(r) else { return nil }
        let framed = d.count >= 12 && Int(d.u32(0)) == d.count && d.u16(4) == 2
        return PTPResponse(code: r.u16(6), data: framed ? Data(d.dropFirst(12)) : d)
    }
}
