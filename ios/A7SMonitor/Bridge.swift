import Foundation
import QuickLook
import QuickLookThumbnailing
import UIKit
import WebKit

/// Answers the same addresses the Mac helper does, so the page is identical on both.
final class Bridge: NSObject, WKURLSchemeHandler, WKScriptMessageHandler, WKUIDelegate, QLPreviewControllerDataSource {
    private var live: [String: LiveView] = [:]
    private var links: [String: PTPLink] = [:]
    private let usb = USBPort()
    private let library = Library(FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0])
    private let files = DispatchQueue(label: "files")
    private lazy var receiver = Receiver(library, session)
    private var showing: URL?
    private var open = Set<ObjectIdentifier>()
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 60
        c.allowsCellularAccess = false
        return URLSession(configuration: c)
    }()

    private struct Request: Decodable {
        var sid: String?
        var url: String?
        var method: String?
        var body: String?
        var kind: String?
        var addr: String?
        var name: String?
        var at: UInt64?
        var size: Int?
        var end: Bool?
        var ptp: Bool?
        var timeout: Double?
        var code: UInt16?
        var params: [UInt32]?
        var data: String?
    }

    // MARK: Settings

    private var settingsFile: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("settings.json")
    }

    var savedSettings: String {
        guard let d = try? Data(contentsOf: settingsFile), (try? JSONSerialization.jsonObject(with: d)) != nil else { return "null" }
        return String(decoding: d, as: UTF8.self)
    }

    private struct Piece: Decodable { var name: String; var data: String; var start: Int?; var end: Int? }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let s = message.body as? String else { return }
        if message.name == "store" {
            try? Data(s.utf8).write(to: settingsFile, options: .atomic)
        } else {
            files.async { [library] in // a recording made in the page, arriving in pieces
                guard let p = try? JSONDecoder().decode(Piece.self, from: Data(s.utf8)), let n = Library.safe(p.name), let d = Data(base64Encoded: p.data) else { return }
                _ = try? library.write(d, to: library.partial("rec-" + n), at: nil, start: p.start != nil, end: p.end != nil, name: n)
            }
        }
    }

    /// Stays the same between runs, because cameras remember it when they are paired.
    private lazy var deviceID: Data = {
        if let d = UserDefaults.standard.data(forKey: "id"), d.count == 16 { return d }
        let d = Data((0..<16).map { _ in UInt8.random(in: 0...255) })
        UserDefaults.standard.set(d, forKey: "id")
        return d
    }()

    // MARK: Page and API

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        open.insert(id)
        guard let url = task.request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return finish(task, id, 400, "text/plain", Data())
        }
        var query: [String: String] = [:]
        for q in parts.queryItems ?? [] { query[q.name] = q.value ?? "" }
        if parts.path.hasPrefix("/api/") {
            api(String(parts.path.dropFirst(5)), query) { status, type, data, extra in
                DispatchQueue.main.async { self.finish(task, id, status, type, data, extra) }
            }
        } else {
            let name = parts.path == "/" ? "index.html" : String(parts.path.dropFirst())
            let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8", "png": "image/png"]
            let file = Bundle.main.resourceURL?.appendingPathComponent("web").appendingPathComponent((name as NSString).lastPathComponent)
            if let file, let d = try? Data(contentsOf: file) {
                finish(task, id, 200, types[file.pathExtension] ?? "application/octet-stream", d)
            } else {
                finish(task, id, 404, "text/plain", Data())
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { open.remove(ObjectIdentifier(task)) }

    // Answering a task the page has cancelled is a crash in WebKit, hence `open`.
    private func finish(_ task: WKURLSchemeTask, _ id: ObjectIdentifier, _ status: Int, _ type: String, _ data: Data, _ extra: [String: String] = [:]) {
        guard open.remove(id) != nil, let url = task.request.url else { return }
        var headers = extra
        headers["Content-Type"] = type
        headers["Content-Length"] = String(data.count)
        headers["Cache-Control"] = "no-store"
        guard let r = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else { return }
        task.didReceive(r)
        if !data.isEmpty { task.didReceive(data) }
        task.didFinish()
    }

    private typealias Reply = (Int, String, Data, [String: String]) -> Void

    private func api(_ name: String, _ query: [String: String], _ reply: @escaping Reply) {
        var b = Request()
        if let q = query["b"] {
            var s = q.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            while s.count % 4 != 0 { s += "=" }
            if let d = Data(base64Encoded: s), let r = try? JSONDecoder().decode(Request.self, from: d) { b = r }
        }
        let fail: (Int, String) -> Void = { reply($0, "text/plain; charset=utf-8", Data($1.utf8), [:]) }
        let done = { reply(200, "application/json", Data("true".utf8), [:]) }
        let json: (Any) -> Void = { reply(200, "application/json", (try? JSONSerialization.data(withJSONObject: $0)) ?? Data("null".utf8), [:]) }

        switch name {
        case "info":
            reply(200, "application/json", Data(#"{"app":"a7s-monitor","kind":"ios","viewer":false,"links":[],"mediaKey":"1","usb":true}"#.utf8), [:])
        case "find":
            usb.names { plugged in
                if query["only"] == "usb" { return json(plugged) } // quick: no search of the Wi-Fi network
                DispatchQueue.global().async { [session = self.session] in json(plugged + Finder.search(session)) }
            }
        case "rpc":
            guard let u = Self.cameraURL(b.url), u.path.hasPrefix("/sony/") || u.path.hasPrefix("/ccapi") else { return fail(400, "Not a camera address") }
            var r = URLRequest(url: u)
            r.httpMethod = b.method ?? "POST"
            if r.httpMethod != "GET" { r.httpBody = Data((b.body ?? "").utf8) }
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.timeoutInterval = min(max((b.timeout ?? 8000) / 1000, 0.5), 60)
            session.dataTask(with: r) { data, response, error in
                let code = (response as? HTTPURLResponse)?.statusCode ?? 200
                if let data, error == nil { reply(200, "application/octet-stream", data, ["X-Status": String(code)]) } else { fail(502, "The camera did not answer") }
            }.resume()
        case "stream":
            if query["stop"] != nil { live.removeValue(forKey: query["sid"] ?? "")?.stop(); return done() }
            guard let u = Self.cameraURL(b.url), let sid = b.sid else { return fail(400, "Not a camera address") }
            let v = live[sid] ?? LiveView()
            live[sid] = v
            v.start(u)
            done()
        case "frame":
            guard let v = live[query["sid"] ?? ""] else { return DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { reply(204, "text/plain", Data(), [:]) } }
            v.next(after: Int(query["after"] ?? "") ?? 0) { jpeg, n in
                if let jpeg { reply(200, "image/jpeg", jpeg, ["X-Seq": String(n)]) } else { reply(204, "text/plain", Data(), [:]) }
            }
        case "open":
            guard let sid = b.sid else { return fail(400, "Bad request") }
            let opened: (Result<PTPLink, Error>) -> Void = { r in
                DispatchQueue.main.async {
                    switch r {
                    case .success(let l): self.links[sid] = l; json(["name": l.name])
                    case .failure(let e): fail(503, e.localizedDescription)
                    }
                }
            }
            if b.kind == "usb" { return usb.open(b.addr ?? "", opened) }
            guard let addr = b.addr, Self.isPrivate(addr) else { return fail(400, "Not a camera address") }
            let id = deviceID
            DispatchQueue.global().async { opened(Result { try PTPIP(addr, id: id) }) }
        case "close":
            links.removeValue(forKey: query["sid"] ?? "")?.close()
            done()
        case "ptp":
            guard let code = b.code, let link = links[b.sid ?? ""] else { return fail(503, "The camera is not connected") }
            let out = b.data.flatMap { $0.isEmpty ? nil : Data(base64Encoded: $0) }
            link.send(code, b.params ?? [], out) { result in
                switch result {
                case .success(let r): reply(200, "application/octet-stream", r.data, ["X-Rc": String(r.code)])
                case .failure(let e): fail(503, e.localizedDescription)
                }
            }
        case "save":
            save(b, json, fail)
        case "cards":
            usb.cards(library) { json($0) }
        case "import":
            if let key = query["path"], !key.isEmpty { usb.copy(key, todayOnly: query["since"] == "today", library) }
            let c = usb.copying
            json(["busy": c.busy, "done": c.done, "total": c.total, "error": c.error])
        case "receive": // files the camera sends after shooting
            if let what = query["copy"], !what.isEmpty { receiver.choose(what) }
            json(receiver.status())
        case "media":
            media(query, reply, fail, done)
        default:
            reply(200, "application/json", Data("null".utf8), [:])
        }
    }

    // MARK: Library

    /// Camera to library, without passing through the page.
    private func save(_ b: Request, _ json: @escaping (Any) -> Void, _ fail: @escaping (Int, String) -> Void) {
        guard let n = Library.safe(b.name), let sid = b.sid else { return fail(400, "Not a photo or video name") }
        let temp = library.partial(sid + "-" + n), library = library
        if b.ptp == true {
            guard let code = b.code, let link = links[sid] else { return fail(503, "The camera is not connected") }
            link.send(code, b.params ?? [], nil) { [files] result in
                files.async {
                    do {
                        let r = try result.get()
                        guard r.code == 0x2001 else { throw Problem("The camera kept that file") }
                        let size = b.size ?? 0, at = b.at ?? 0
                        let name = try library.write(r.data, to: temp, at: at, start: at == 0, end: size == 0 || b.end == true, expect: size, name: n)
                        json(["name": name ?? ""])
                    } catch { fail(503, error.localizedDescription) }
                }
            }
        } else {
            guard let u = Self.cameraURL(b.url) else { return fail(400, "Not a camera address") }
            session.downloadTask(with: u) { file, response, _ in
                do {
                    guard let file, (response as? HTTPURLResponse)?.statusCode == 200 else { throw Problem("The camera did not send the file") }
                    json(["name": try library.keep(file, as: n)]) // must happen before this block returns
                } catch { fail(503, error.localizedDescription) }
            }.resume()
        }
    }

    private func media(_ query: [String: String], _ reply: @escaping Reply, _ fail: @escaping (Int, String) -> Void, _ done: @escaping () -> Void) {
        guard let asked = query["name"] else {
            return files.async { [library] in reply(200, "application/json", (try? JSONEncoder().encode(library.list())) ?? Data("[]".utf8), [:]) }
        }
        guard let n = Library.safe(asked) else { return fail(400, "Not a photo or video name") }
        let url = library.url(n)
        switch query["do"] {
        case "thumb":
            let r = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: 240, height: 160), scale: 2, representationTypes: .thumbnail)
            QLThumbnailGenerator.shared.generateBestRepresentation(for: r) { t, _ in
                if let d = t?.uiImage.jpegData(compressionQuality: 0.8) { reply(200, "image/jpeg", d, [:]) } else { fail(404, "No preview") }
            }
        case "open":
            showing = url
            let c = QLPreviewController() // plays video, zooms photos, and can share or save to Photos
            c.dataSource = self
            var top = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
            while let t = top?.presentedViewController { top = t }
            top?.present(c, animated: true)
            done()
        default:
            files.async {
                if let d = try? Data(contentsOf: url, options: .mappedIfSafe) { reply(200, "image/jpeg", d, [:]) } else { fail(404, "Not found") }
            }
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { showing == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { showing! as NSURL }

    // MARK: Addresses

    nonisolated static func isPrivate(_ host: String) -> Bool {
        let n = host.split(separator: ".", omittingEmptySubsequences: false).compactMap { UInt8($0) }
        guard n.count == 4, host.split(separator: ".").count == 4 else { return false }
        return n[0] == 10 || (n[0] == 192 && n[1] == 168) || (n[0] == 172 && (16...31).contains(n[1])) || (n[0] == 169 && n[1] == 254)
    }

    /// The page may only reach plain HTTP devices on a private network.
    private static func cameraURL(_ s: String?) -> URL? {
        guard let s, let u = URL(string: s), u.scheme == "http", let host = u.host, isPrivate(host) else { return nil }
        return u
    }
}
