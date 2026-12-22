import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
import FoundationXML
#endif

/// Receives what a Sony camera hands over with "Send to Smartphone": the camera makes its own
/// Wi-Fi network and offers the original files from its card.
final class Receiver: @unchecked Sendable {
    struct Item { var name: String, key: String, url: String, date: String, size: Int }
    private struct State { var phase = "", name = "", file = "", done = 0, total = 0, size = 0, new = 0, day = 0, error = "", count = 0, last = "" }

    private let library: Library, session: URLSession
    private let lock = NSLock(), work = DispatchQueue(label: "receive")
    private var state = State(), busy = false, rest = Date.distantPast
    private var list: [Item] = [], camera = ""
    private var task: URLSessionTask?
    private var kept: [String: String] // what was received before, and under which name

    init(_ library: Library, _ session: URLSession) {
        self.library = library
        self.session = session
        kept = UserDefaults.standard.dictionary(forKey: "received") as? [String: String] ?? [:]
    }

    private func set(_ change: (inout State) -> Void) { lock.lock(); change(&state); lock.unlock() }

    /// The page asks every couple of seconds; each question also looks for a camera.
    func status(at address: String? = nil) -> [String: Any] {
        lock.lock()
        let s = state, bytes = Int(task?.countOfBytesReceived ?? 0), go = !busy && Date() > rest
        if go { busy = true }
        lock.unlock()
        if go { work.async { self.look(address); self.lock.lock(); self.busy = false; self.lock.unlock() } }
        return ["phase": s.phase, "from": "phone", "name": s.name, "file": s.file, "done": s.done, "total": s.total, "bytes": bytes, "size": s.size,
                "new": s.new, "day": s.day, "error": s.error, "count": s.count, "last": s.last]
    }

    func choose(_ what: String) {
        lock.lock()
        guard state.phase == "choose" else { lock.unlock(); return }
        let last = list.map { $0.date.prefix(10) }.max() ?? "", addr = camera
        let pick = list.filter { what == "all" || (what == "day" && $0.date.prefix(10) == last) }
        state.phase = "copying"
        busy = true
        lock.unlock()
        work.async { self.getAll(addr, pick); self.lock.lock(); self.busy = false; self.lock.unlock() }
    }

    private func look(_ address: String?) {
        lock.lock()
        let choosing = state.phase == "choose", at = camera
        lock.unlock()
        if choosing {
            if describe(at) == nil, describe(at) == nil { set { if $0.phase == "choose" { $0.phase = "error"; $0.error = "The camera left. Choose Send to Smartphone again." } } }
            return
        }
        // On its own network the camera is always the first address.
        guard let addr = address ?? Finder.ownAddress().map({ $0.split(separator: ".").prefix(3).joined(separator: ".") + ".1" }), let name = describe(addr) else { return }
        set { $0 = State(phase: "connecting", name: name, count: $0.count, last: $0.last) }
        _ = soap(addr, "XPushList", "sony-com", "X_TransferStart", "")
        // Files picked on the camera wait in PushRoot. Without a pick, the whole card is open instead.
        if let l = browse(addr, "PushRoot"), !l.isEmpty { return getAll(addr, l) }
        guard let all = browse(addr, "PhotoRoot") else { return finish("The camera did not show its files. Choose Send to Smartphone, then Select on This Device.") }
        let fresh = all.filter { !has($0) }, last = fresh.map { $0.date.prefix(10) }.max() ?? ""
        if fresh.isEmpty { return getAll(addr, []) }
        lock.lock()
        list = fresh
        camera = addr
        state.new = fresh.count
        state.day = last.isEmpty ? 0 : fresh.filter { $0.date.prefix(10) == last }.count
        state.phase = "choose"
        lock.unlock()
    }

    private func has(_ i: Item) -> Bool {
        guard let n = kept[i.key] else { return false }
        return FileManager.default.fileExists(atPath: library.url(n).path)
    }

    private func finish(_ error: String?) {
        rest = Date().addingTimeInterval(6)
        set { $0.phase = error == nil ? "done" : "error"; $0.error = error ?? ""; $0.file = "" }
    }

    private func getAll(_ addr: String, _ items: [Item]) {
        set { $0.phase = "copying"; $0.done = 0; $0.total = items.count }
        var problem: String?
        for i in items {
            if has(i) { set { $0.done += 1 }; continue }
            guard let name = Library.safe(i.name) else { continue }
            set { $0.file = name; $0.size = i.size }
            do {
                let n = try download(addr, i, name)
                kept[i.key] = n
                UserDefaults.standard.set(kept, forKey: "received")
                set { $0.done += 1; $0.count += 1; $0.last = n }
            } catch { problem = error.localizedDescription; break }
        }
        _ = soap(addr, "XPushList", "sony-com", "X_TransferEnd", "<ErrCode>0</ErrCode>") // the camera leaves the mode by itself
        finish(problem)
    }

    private func download(_ addr: String, _ i: Item, _ name: String) throws -> String {
        guard let u = URL(string: i.url), u.scheme == "http", u.host == addr else { throw Problem("The camera gave an address this app can’t use.") }
        let done = DispatchSemaphore(value: 0), library = library
        var out: Result<String, Error> = .failure(Problem("The connection to the camera broke. Stay close to it and send again."))
        let t = session.downloadTask(with: u) { file, response, _ in
            defer { done.signal() }
            guard let file, let r = response as? HTTPURLResponse else { return }
            guard r.statusCode == 200 else { out = .failure(Problem("The camera did not send \(name).")); return }
            let got = ((try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? NSNumber)?.intValue ?? 0
            let want = r.expectedContentLength > 0 ? Int(r.expectedContentLength) : i.size
            guard got > 0, want <= 0 || got == want else { out = .failure(Problem("\(name) did not arrive complete. Send it again.")); return }
            out = Result { try library.keep(file, as: name) } // must happen before this block returns
        }
        lock.lock(); task = t; lock.unlock()
        t.resume()
        done.wait()
        lock.lock(); task = nil; lock.unlock()
        return try out.get()
    }

    // MARK: The camera's side

    private func ask(_ r: URLRequest) -> (Int, Data)? {
        let done = DispatchSemaphore(value: 0)
        var out: (Int, Data)?
        session.dataTask(with: r) { d, response, _ in
            if let d, let h = response as? HTTPURLResponse { out = (h.statusCode, d) }
            done.signal()
        }.resume()
        done.wait()
        return out
    }

    private func describe(_ addr: String) -> String? {
        guard Bridge.isPrivate(addr) || addr == "127.0.0.1", let u = URL(string: "http://\(addr):64321/DmsDescPush.xml") else { return nil }
        var r = URLRequest(url: u)
        r.timeoutInterval = 2
        guard let (code, d) = ask(r), code == 200 else { return nil }
        let s = String(decoding: d, as: UTF8.self)
        guard s.contains("ContentDirectory") || s.contains("XPushList") else { return nil }
        guard let a = s.range(of: "<friendlyName>"), let b = s.range(of: "</friendlyName>"), a.upperBound < b.lowerBound else { return "Sony camera" }
        return String(s[a.upperBound..<b.lowerBound])
    }

    private func soap(_ addr: String, _ service: String, _ kind: String, _ action: String, _ args: String) -> Data? {
        guard let u = URL(string: "http://\(addr):64321/upnp/control/\(service)") else { return nil }
        let urn = "urn:schemas-\(kind):service:\(service):1"
        var r = URLRequest(url: u)
        r.httpMethod = "POST"
        r.timeoutInterval = 30
        r.setValue("\"\(urn)#\(action)\"", forHTTPHeaderField: "SOAPACTION")
        r.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
        r.httpBody = Data("<?xml version=\"1.0\" encoding=\"UTF-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:\(action) xmlns:u=\"\(urn)\">\(args)</u:\(action)></s:Body></s:Envelope>".utf8)
        guard let (code, d) = ask(r), code == 200 else { return nil }
        return d
    }

    private func browse(_ addr: String, _ id: String, _ depth: Int = 0) -> [Item]? {
        var out: [Item] = [], at = 0
        let safe = id.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        while true {
            guard let d = soap(addr, "ContentDirectory", "upnp-org", "Browse", "<ObjectID>\(safe)</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>\(at)</StartingIndex><RequestedCount>9999</RequestedCount><SortCriteria></SortCriteria>") else { return nil }
            let outer = Reader(d), inner = Reader(Data(outer.text["Result", default: ""].utf8))
            out += inner.items
            if depth < 6 { for f in inner.folders { guard let l = browse(addr, f, depth + 1) else { return nil }; out += l } }
            let got = Int(outer.text["NumberReturned", default: ""]) ?? 0
            at += got
            if got == 0 || at >= Int(outer.text["TotalMatches", default: ""]) ?? 0 { return out }
        }
    }

    /// Gives the file the ending that matches what is really being sent.
    static func name(_ title: String, _ info: String, _ url: String) -> String {
        var n = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if n.isEmpty { n = URL(string: url)?.lastPathComponent ?? "" }
        let p = info.split(separator: ":", omittingEmptySubsequences: false), ext = (n as NSString).pathExtension.lowercased()
        guard p.count > 2, let want = ["image/jpeg": "JPG", "video/mp4": "MP4", "image/x-sony-arw": "ARW"][p[2].lowercased()] else { return n }
        if ext == want.lowercased() || (want == "JPG" && ext == "jpeg") { return n }
        return (Library.kinds[ext] == nil ? n : (n as NSString).deletingPathExtension) + "." + want
    }

    /// Reads both layers of the camera's answer: the envelope, and the list folded inside it.
    private final class Reader: NSObject, XMLParserDelegate {
        var text: [String: String] = [:], folders: [String] = [], items: [Item] = []
        private var now = "", title = "", date = "", res: [(info: String, size: Int, url: String)] = [], inItem = false

        init(_ d: Data) {
            super.init()
            guard !d.isEmpty else { return }
            let p = XMLParser(data: d)
            p.delegate = self
            _ = p.parse()
        }

        private func bare(_ s: String) -> String { String(s.split(separator: ":").last ?? "") }

        func parser(_ parser: XMLParser, didStartElement e: String, namespaceURI: String?, qualifiedName: String?, attributes a: [String: String] = [:]) {
            now = ""
            switch bare(e) {
            case "container": if let id = a["id"] { folders.append(id) }
            case "item": inItem = true; title = ""; date = ""; res = []
            case "res": res.append((a["protocolInfo"] ?? "", Int(a["size"] ?? "") ?? 0, ""))
            default: break
            }
        }

        func parser(_ parser: XMLParser, foundCharacters s: String) { now += s }

        func parser(_ parser: XMLParser, didEndElement e: String, namespaceURI: String?, qualifiedName: String?) {
            let n = bare(e)
            text[n] = now
            guard inItem else { return }
            switch n {
            case "title": title = now
            case "date": date = now
            case "res": if !res.isEmpty { res[res.count - 1].url = now.trimmingCharacters(in: .whitespacesAndNewlines) }
            case "item":
                inItem = false
                // The original is the largest; a raw photo comes as its large JPEG.
                let big = res.filter { $0.size > 0 }.max { $0.size < $1.size } ?? res.last { $0.info.contains("_LRG") } ?? res.last
                if let r = big { items.append(Item(name: Receiver.name(title, r.info, r.url), key: "\(title)|\(r.size)|\(date)", url: r.url, date: date, size: r.size)) }
            default: break
            }
        }
    }
}
