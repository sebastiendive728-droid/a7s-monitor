import Foundation
import ImageCaptureCore

/// Cameras on the USB port. Set to PC Remote they take commands; set to MTP or
/// Mass Storage their photos and videos can be copied.
final class USBPort: NSObject, ICDeviceBrowserDelegate, ICCameraDeviceDelegate {
    private let browser = ICDeviceBrowser()
    private var cameras: [ICCameraDevice] = []
    private var opening: [ObjectIdentifier: (String?) -> Void] = [:]
    private var started = false
    private var asking: [(String?) -> Void] = []
    private var refused = false
    private(set) var copying: (busy: Bool, done: Int, total: Int, error: String) = (false, 0, 0, "")
    private var inUse = Set<ObjectIdentifier>()

    private func start(_ then: @escaping (String?) -> Void) {
        if started { return then(nil) }
        asking.append(then)
        guard asking.count == 1 else { return } // iOS is already asking
        browser.delegate = self
        browser.requestControlAuthorization { status in
            DispatchQueue.main.async {
                self.refused = status != .authorized
                if !self.refused { self.started = true; self.browser.start() }
                let waiting = self.asking
                self.asking = []
                waiting.forEach { $0(self.refused ? "Allow camera access for A7S Monitor in Settings, then try again." : nil) }
            }
        }
    }

    /// Cameras plugged in right now. The first call starts watching the port, which
    /// makes iOS ask for permission once; it never waits for that answer.
    func names(_ reply: @escaping ([[String: String]]) -> Void) {
        DispatchQueue.main.async {
            if !self.started, !self.refused, self.asking.isEmpty { self.start { _ in } }
            reply(self.cameras.map { ["kind": "usb", "name": $0.name ?? "USB camera", "addr": Self.key($0)] })
        }
    }

    private static func key(_ c: ICCameraDevice) -> String { String(UInt(bitPattern: ObjectIdentifier(c).hashValue), radix: 36) }

    func open(_ key: String, _ reply: @escaping (Result<PTPLink, Error>) -> Void) {
        DispatchQueue.main.async {
            self.start { problem in
                if let problem { return reply(.failure(Problem(problem))) }
                self.wait(key, tries: 30) { c in
                    guard let c else { return reply(.failure(Problem("No camera found on the USB cable. Check that USB Connection is set to PC Remote and the camera is on."))) }
                    self.session(c) { problem in
                        if let problem { return reply(.failure(Problem(problem))) }
                        self.inUse.insert(ObjectIdentifier(c))
                        reply(.success(USBLink(c, port: self)))
                    }
                }
            }
        }
    }

    private func wait(_ key: String, tries: Int, _ then: @escaping (ICCameraDevice?) -> Void) {
        if let c = cameras.first(where: { key.isEmpty || Self.key($0) == key }) { return then(c) }
        if tries == 0 { return then(nil) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.wait(key, tries: tries - 1, then) }
    }

    private func session(_ c: ICCameraDevice, _ then: @escaping (String?) -> Void) {
        c.delegate = self
        if c.hasOpenSession { return then(nil) }
        let id = ObjectIdentifier(c)
        opening[id] = then
        c.requestOpenSession()
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { self.opened(id, "The camera did not answer. Unplug it, plug it back in and try again.") }
    }

    private func opened(_ id: ObjectIdentifier, _ problem: String?) { opening.removeValue(forKey: id)?(problem) }
    fileprivate func plugged(_ c: ICCameraDevice) -> Bool { cameras.contains { $0 === c } }
    fileprivate func finished(_ c: ICCameraDevice) { inUse.remove(ObjectIdentifier(c)); c.requestCloseSession() }

    // MARK: Copying photos and videos

    private func files(_ c: ICCameraDevice, _ library: Library) -> [ICCameraFile] {
        let have = library.list()
        return (c.mediaFiles ?? []).compactMap { $0 as? ICCameraFile }.filter {
            guard let n = Library.safe($0.name) else { return false }
            return !library.has(n, Int($0.fileSize), $0.modificationDate ?? .distantPast, in: have)
        }
    }

    func cards(_ library: Library, _ reply: @escaping ([[String: Any]]) -> Void) {
        DispatchQueue.main.async {
            for c in self.cameras where !self.inUse.contains(ObjectIdentifier(c)) && !c.hasOpenSession { self.session(c) { _ in } }
            reply(self.cameras.filter { !self.inUse.contains(ObjectIdentifier($0)) && !($0.mediaFiles ?? []).isEmpty }.map { c in
                let f = self.files(c, library)
                return ["path": Self.key(c), "name": c.name ?? "Camera", "files": f.count, "bytes": f.reduce(0) { $0 + Int($1.fileSize) },
                        "today": f.filter { Calendar.current.isDateInToday($0.modificationDate ?? .distantPast) }.count]
            })
        }
    }

    func copy(_ key: String, todayOnly: Bool, _ library: Library) {
        DispatchQueue.main.async {
            guard !self.copying.busy, let c = self.cameras.first(where: { Self.key($0) == key }) else { return }
            let f = self.files(c, library).filter { !todayOnly || Calendar.current.isDateInToday($0.modificationDate ?? .distantPast) }
            self.copying = (true, 0, f.count, "")
            self.next(f[...], library)
        }
    }

    private func next(_ rest: ArraySlice<ICCameraFile>, _ library: Library) {
        guard let f = rest.first, let n = Library.safe(f.name) else { copying.busy = false; return }
        let temp = library.partial("usb-" + n), date = f.modificationDate
        try? FileManager.default.removeItem(at: temp)
        _ = f.requestDownload(options: [.downloadsDirectoryURL: library.folder, .saveAsFilename: temp.lastPathComponent]) { _, error in
            DispatchQueue.main.async {
                do {
                    if let error { throw error }
                    if let date { try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: temp.path) }
                    _ = try library.keep(temp, as: n)
                    self.copying.done += 1
                    self.next(rest.dropFirst(), library)
                } catch { self.copying = (false, self.copying.done, self.copying.total, "Import stopped: " + error.localizedDescription) }
            }
        }
    }

    // MARK: ImageCaptureCore

    func deviceBrowser(_ browser: ICDeviceBrowser, didAdd device: ICDevice, moreComing: Bool) {
        if let c = device as? ICCameraDevice, !plugged(c) { cameras.append(c) }
    }
    func deviceBrowser(_ browser: ICDeviceBrowser, didRemove device: ICDevice, moreGoing: Bool) { forget(device) }
    private func forget(_ device: ICDevice) {
        cameras.removeAll { $0 === device }
        inUse.remove(ObjectIdentifier(device))
        opened(ObjectIdentifier(device), "The camera was unplugged.")
    }
    func didRemove(_ device: ICDevice) { forget(device) }
    func device(_ device: ICDevice, didOpenSessionWithError error: Error?) {
        opened(ObjectIdentifier(device), error == nil ? nil : "The camera refused the connection. Unplug it, plug it back in and try again.")
    }
    func device(_ device: ICDevice, didCloseSessionWithError error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didAdd items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didRemove items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveThumbnail thumbnail: CGImage?, for item: ICCameraItem, error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveMetadata metadata: [AnyHashable: Any]?, for item: ICCameraItem, error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didRenameItems items: [ICCameraItem]) {}
    func cameraDeviceDidChangeCapability(_ camera: ICCameraDevice) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceivePTPEvent eventData: Data) {}
    func deviceDidBecomeReady(withCompleteContentCatalog device: ICCameraDevice) {}
    func cameraDeviceDidRemoveAccessRestriction(_ device: ICDevice) {}
    func cameraDeviceDidEnableAccessRestriction(_ device: ICDevice) {}
}

/// Carries raw PTP commands to one USB camera.
final class USBLink: PTPLink {
    let name: String
    private let camera: ICCameraDevice
    private weak var port: USBPort?
    private var transaction: UInt32 = 0

    init(_ camera: ICCameraDevice, port: USBPort) { self.camera = camera; self.port = port; name = camera.name ?? "" }

    func send(_ code: UInt16, _ params: [UInt32], _ out: Data?, _ reply: @escaping (Result<PTPResponse, Error>) -> Void) {
        DispatchQueue.main.async {
            guard self.port?.plugged(self.camera) == true else { return reply(.failure(Problem("The camera was unplugged"))) }
            self.transaction += 1
            self.camera.requestSendPTPCommand(PTP.command(code, self.transaction, params), outData: out) { first, second, error in
                if let error { return reply(.failure(error)) }
                guard let r = PTP.response(first, second) else { return reply(.failure(Problem("The camera did not answer"))) }
                reply(.success(r))
            }
        }
    }

    func close() { DispatchQueue.main.async { self.port?.finished(self.camera) } }
}
