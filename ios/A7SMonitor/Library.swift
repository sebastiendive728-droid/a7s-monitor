import Foundation

/// The app's own photos and recordings. They live in Documents, so the Files app shows them too.
final class Library {
    static let kinds = ["jpg": "photo", "jpeg": "photo", "heic": "photo", "hif": "photo", "heif": "photo", "png": "photo",
                        "arw": "raw", "cr2": "raw", "cr3": "raw", "crw": "raw", "dng": "raw",
                        "mp4": "video", "mov": "video", "mts": "video", "m2ts": "video", "mxf": "video", "webm": "video", "crm": "video"]
    let folder: URL
    private let lock = NSLock()

    init(_ folder: URL) {
        self.folder = folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    static func safe(_ name: String?) -> String? {
        guard let name else { return nil }
        let n = (name.replacingOccurrences(of: "\\", with: "/") as NSString).lastPathComponent
        return n.hasPrefix(".") || n.count > 120 || kinds[(n as NSString).pathExtension.lowercased()] == nil ? nil : n
    }

    func url(_ name: String) -> URL { folder.appendingPathComponent(name) }
    func partial(_ name: String) -> URL { folder.appendingPathComponent("." + name + ".part") }

    struct Item: Encodable { let name: String, kind: String, size: Int, time: Int }

    func list() -> [Item] {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
        let all = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles)) ?? []
        return all.compactMap { u -> Item? in
            guard let k = Self.kinds[u.pathExtension.lowercased()], let v = try? u.resourceValues(forKeys: keys), v.isRegularFile == true else { return nil }
            return Item(name: u.lastPathComponent, kind: k, size: v.fileSize ?? 0, time: Int((v.contentModificationDate ?? .distantPast).timeIntervalSince1970 * 1000))
        }.sorted { $0.time > $1.time }
    }

    /// Moves a finished file in under a name that is not taken: cameras restart their numbering.
    func keep(_ temp: URL, as name: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        let ext = (name as NSString).pathExtension, stem = (name as NSString).deletingPathExtension
        var n = name, i = 2
        while FileManager.default.fileExists(atPath: url(n).path) { n = "\(stem)-\(i).\(ext)"; i += 1 }
        try FileManager.default.moveItem(at: temp, to: url(n))
        return n
    }

    /// Writes one piece of a file. Returns the final name with the last piece.
    func write(_ d: Data, to temp: URL, at offset: UInt64?, start: Bool, end: Bool, expect: Int = 0, name: String) throws -> String? {
        if start || !FileManager.default.fileExists(atPath: temp.path) { try Data().write(to: temp) }
        let h = try FileHandle(forWritingTo: temp)
        if let offset { try h.seek(toOffset: offset) } else { _ = try h.seekToEnd() }
        try h.write(contentsOf: d)
        let size = try h.seekToEnd()
        try h.close()
        guard end else { return nil }
        if expect > 0, size != UInt64(expect) {
            try? FileManager.default.removeItem(at: temp)
            throw Problem("The clip did not arrive complete")
        }
        return try keep(temp, as: name)
    }

    /// Size, date and type together tell whether a camera file was copied before.
    func has(_ name: String, _ size: Int, _ date: Date, in items: [Item]) -> Bool {
        let ext = (name as NSString).pathExtension.lowercased()
        return items.contains { $0.size == size && abs(Double($0.time) / 1000 - date.timeIntervalSince1970) < 4 && ($0.name as NSString).pathExtension.lowercased() == ext }
    }
}
