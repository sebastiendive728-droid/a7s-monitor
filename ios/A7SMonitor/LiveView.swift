import Foundation

/// Cuts Sony's live view stream into JPEG pictures: an 8 byte header, a 128 byte
/// payload header holding the picture size, the JPEG, then padding.
struct LiveParser {
    private var buffer = Data()
    struct LostSync: Error {}

    mutating func feed(_ data: Data) throws -> [Data] {
        buffer.append(data)
        var out: [Data] = []
        while buffer.count >= 136 {
            let i = buffer.startIndex
            guard buffer[i] == 0xff, buffer[i + 8] == 0x24, buffer[i + 9] == 0x35, buffer[i + 10] == 0x68, buffer[i + 11] == 0x79 else { throw LostSync() }
            let size = Int(buffer[i + 12]) << 16 | Int(buffer[i + 13]) << 8 | Int(buffer[i + 14])
            let total = 136 + size + Int(buffer[i + 15])
            guard buffer.count >= total else { break }
            if buffer[i + 1] == 1, size > 0 { out.append(Data(buffer[(i + 136)..<(i + 136 + size)])) }
            buffer = Data(buffer[(i + total)...])
        }
        return out
    }
}

/// Holds the newest picture and hands it to whoever asks next.
final class LiveView: NSObject, URLSessionDataDelegate {
    private let queue = OperationQueue()
    private var session: URLSession?
    private var url: URL?
    private var parser = LiveParser()
    private var frame: Data?
    private var number = 0
    private var retries = 0
    private var waiting: [Int: (Data?, Int) -> Void] = [:]
    private var ticket = 0

    override init() {
        super.init()
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .userInteractive
    }

    func start(_ url: URL) { queue.addOperation { self.url = url; self.retries = 0; self.connect() } }
    func stop() { queue.addOperation { self.url = nil; self.session?.invalidateAndCancel(); self.session = nil } }

    private func connect() {
        session?.invalidateAndCancel()
        guard let url else { return }
        parser = LiveParser()
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 10
        c.timeoutIntervalForResource = 24 * 3600
        c.allowsCellularAccess = false
        let s = URLSession(configuration: c, delegate: self, delegateQueue: queue)
        session = s
        s.dataTask(with: url).resume()
    }

    func next(after: Int, _ reply: @escaping (Data?, Int) -> Void) {
        queue.addOperation {
            if let f = self.frame, self.number != after { return reply(f, self.number) }
            self.ticket += 1
            let t = self.ticket
            self.waiting[t] = reply
            DispatchQueue.global().asyncAfter(deadline: .now() + 2) {
                self.queue.addOperation { self.waiting.removeValue(forKey: t)?(nil, 0) }
            }
        }
    }

    func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard s === session else { return }
        do {
            // Only the newest picture matters; older ones would just add delay.
            guard let newest = try parser.feed(data).last else { return }
            retries = 0
            frame = newest
            number += 1
            let w = waiting
            waiting = [:]
            w.values.forEach { $0(newest, number) }
        } catch { connect() }
    }

    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard s === session, url != nil, retries < 3 else { return }
        retries += 1
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) {
            self.queue.addOperation { if s === self.session { self.connect() } }
        }
    }
}
