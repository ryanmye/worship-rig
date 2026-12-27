// Rig's own update downloads only what changed (Rig 2.14.2, D115). Lane DELTA. macOS only. Pure (Foundation, Darwin,
// CryptoKit, zlib: all the system's), so tools/update/swift-unit.sh tests it (tests/update/delta.swift).
//
//   RigAppList    Worship-Rig-<arch>.files.gz, which package-release.sh makes from the finished zip (tools/release/app-list.mjs):
//                 every folder, file and link of the new app with its mode, a file's size and SHA-256, and where its bytes lie
//                 in the zip. Its own SHA-256 is in the same SHA256SUMS as the zip's: it is read only after that was checked
//                 (RigUpdate), and says nothing about any other zip than the one SHA256SUMS names
//   RigAppDelta   the new app, put together in the work folder: a file that the running copy has is cloned from it (APFS: no
//                 second copy on the disk), the rest is fetched from the zip by Range requests (RigRangeFetch) and unpacked.
//                 Each file is hashed where it will be used, and in the end the folder holds what the list says and no more
//
// What comes out goes through the same checks as an unzipped download (RigUpdate.accept: id, version, architecture,
// codesign, quarantine). In doubt the whole zip, once: no list, no Range support, too little to gain, anything that doesn't fit.
// The running copy is only read. Its version and architecture don't matter: a file is the same or it isn't.
#if os(macOS)
import CryptoKit
import Darwin
import Foundation
import zlib

struct RigAppList {
    struct File {
        let path: String
        let mode: mode_t
        let size: Int64
        let sha: String
        /// Its bytes in the zip.
        let at: Int64
        let packed: Int64
        let deflated: Bool
    }

    /// "Worship Rig.app"
    let app: String
    let zipSize: Int64
    let folders: [(path: String, mode: mode_t)]
    /// In the order they lie in the zip.
    let files: [File]
    let links: [(path: String, to: String)]

    /// The published file, and unpacked. Today: 0.1 and 0.4 MB.
    static let maxBytes = 4 << 20
    static let maxText = 32 << 20
    static let maxItems = 20_000
    static let maxFile: Int64 = 512 << 20
    static let maxAll: Int64 = 2 << 30

    /// `gz`: the file, once its SHA-256 was checked. nil: not a list this understands, or not of this zip and version.
    static func read(_ gz: Data, version: String, zip name: String, sha: String) -> RigAppList? {
        guard gz.count <= maxBytes, let text = RigInflate.gunzip(gz, max: maxText),
              let o = (try? JSONSerialization.jsonObject(with: text)) as? [String: Any], whole(o["schema"]) == 1,
              o["version"] as? String == version, let app = o["app"] as? String, app.hasSuffix(".app"), plain(app), !app.contains("/"),
              let z = o["zip"] as? [String: Any], z["name"] as? String == name, z["sha256"] as? String == sha,
              let zipSize = whole(z["size"]), zipSize <= 1 << 30,
              let d = o["folders"] as? [[Any]], let f = o["files"] as? [[Any]], let l = o["links"] as? [[Any]],
              d.count + f.count + l.count <= maxItems, !f.isEmpty else { return nil }
        var folders: [(path: String, mode: mode_t)] = [], files: [File] = [], links: [(path: String, to: String)] = []
        var names = Set<String>(), known: Set<String> = [""], all: Int64 = 0
        /// A path within the app, of its own (APFS holds one of two names that differ only in case), in a folder of the list.
        func new(_ x: Any?) -> String? {
            guard let p = x as? String, plain(p), names.insert(p.precomposedStringWithCanonicalMapping.lowercased()).inserted,
                  known.contains(parent(p)) else { return nil }
            return p
        }
        for x in d { // a folder after the one it is in
            guard x.count == 2, let p = new(x[0]), let m = mode(x[1]) else { return nil }
            known.insert(p)
            folders.append((p, m))
        }
        for x in f {
            guard x.count == 7, let p = new(x[0]), let m = mode(x[1]), let size = whole(x[2]), size <= maxFile,
                  let sha = x[3] as? String, RigUpdateSums.isHex64(sha), let at = whole(x[4]), let packed = whole(x[5]),
                  let method = whole(x[6]), method == 0 ? packed == size : method == 8 && packed > 0,
                  packed <= zipSize, at <= zipSize - packed else { return nil }
            all += size
            files.append(File(path: p, mode: m, size: size, sha: sha, at: at, packed: packed, deflated: method == 8))
        }
        for x in l { // it stays within the app
            guard x.count == 2, let p = new(x[0]), let to = x[1] as? String, !to.hasPrefix("/"),
                  stays(to, in: parent(p)) else { return nil }
            links.append((p, to))
        }
        files.sort { $0.at < $1.at }
        for (a, b) in zip(files, files.dropFirst()) where a.at + a.packed > b.at { return nil }
        guard all <= maxAll else { return nil }
        return RigAppList(app: app, zipSize: zipSize, folders: folders, files: files, links: links)
    }

    private static func whole(_ x: Any?) -> Int64? {
        guard let n = x as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), let v = Int64(exactly: n.doubleValue), v >= 0 else { return nil }
        return v
    }
    /// "644": reading and writing, for whom, and running; nothing else.
    private static func mode(_ x: Any?) -> mode_t? {
        guard let s = x as? String, s.utf8.count == 3, let m = mode_t(s, radix: 8), m & 0o400 != 0 else { return nil }
        return m
    }
    static func parent(_ p: String) -> String { p.lastIndex(of: "/").map { String(p[..<$0]) } ?? "" }
    /// No empty, "." or ".." part, no control character.
    static func plain(_ p: String) -> Bool {
        !p.isEmpty && p.utf8.count <= 1000 && p.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value != 0x7F }
            && p.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." && $0.utf8.count <= 255 }
    }
    private static func stays(_ to: String, in folder: String) -> Bool {
        var depth = folder.isEmpty ? 0 : folder.split(separator: "/").count
        let parts = to.split(separator: "/", omittingEmptySubsequences: false)
        guard !to.isEmpty, to.utf8.count <= 1000, to.unicodeScalars.allSatisfy({ $0.value >= 0x20 }) else { return false }
        for x in parts {
            if x.isEmpty || x == "." { return false }
            depth += x == ".." ? -1 : 1
            if depth < 0 { return false }
        }
        return true
    }
}

/// zlib's inflate, a piece at a time.
final class RigInflate {
    private let z = UnsafeMutablePointer<z_stream>.allocate(capacity: 1)
    private let room = UnsafeMutableRawBufferPointer.allocate(byteCount: 256 << 10, alignment: 16)
    private var ready = false
    private(set) var ended = false

    /// `gzip`: with its header and checksum; else the bare stream that a zip holds.
    init?(gzip: Bool = false) {
        z.initialize(to: z_stream())
        guard inflateInit2_(z, gzip ? 31 : -15, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { return nil }
        ready = true
    }
    deinit {
        if ready { inflateEnd(z) }
        z.deinitialize(count: 1)
        z.deallocate()
        room.deallocate()
    }

    /// false: broken, more after its end, or `out` had enough.
    func feed(_ b: UnsafeRawBufferPointer, _ out: (UnsafeRawBufferPointer) -> Bool) -> Bool {
        guard let p = b.baseAddress, !b.isEmpty else { return true }
        if ended { return false }
        z.pointee.next_in = UnsafeMutablePointer(mutating: p.assumingMemoryBound(to: Bytef.self))
        z.pointee.avail_in = uInt(b.count)
        repeat {
            z.pointee.next_out = room.baseAddress!.assumingMemoryBound(to: Bytef.self)
            z.pointee.avail_out = uInt(room.count)
            let r = inflate(z, Z_NO_FLUSH)
            guard r == Z_OK || r == Z_STREAM_END || r == Z_BUF_ERROR else { return false }
            let n = room.count - Int(z.pointee.avail_out)
            if n > 0, !out(UnsafeRawBufferPointer(rebasing: room[..<n])) { return false }
            ended = r == Z_STREAM_END
            if r == Z_BUF_ERROR { break }
        } while !ended && (z.pointee.avail_in > 0 || z.pointee.avail_out == 0)
        return z.pointee.avail_in == 0
    }

    static func gunzip(_ d: Data, max: Int) -> Data? {
        guard let i = RigInflate(gzip: true) else { return nil }
        var out = Data()
        let ok = d.withUnsafeBytes { b in
            i.feed(b) { x in
                out.append(contentsOf: x)
                return out.count <= max
            }
        }
        return ok && i.ended ? out : nil
    }
}

/// The new app in `folder` (a new folder, made here), from the running copy and the zip at `url`.
final class RigAppDelta: RigRangeFetch {
    private let list: RigAppList
    private let installed: URL
    private let folder: URL
    /// The new app's own folder, and the running copy's.
    private var to: Int32 = -1
    private var from: Int32 = -1
    /// Files that have to come, in the zip's order.
    private var need: ArraySlice<RigAppList.File> = []
    private var asks: ArraySlice<Range<Int64>> = []
    // the file that comes now
    private var out: Int32 = -1
    private var hasher = SHA256()
    private var written: Int64 = 0
    private var inflate: RigInflate?
    private var pos: Int64 = 0
    private let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: 1 << 20, alignment: 16)

    /// `before`: bytes that came for this already (the list).
    init(_ list: RigAppList, url: URL, installed: URL, to folder: URL, before: Int64, userAgent: String, resource: TimeInterval = 30 * 60,
         retries: Int = 2, allowed: @escaping (URL?) -> Bool) {
        self.list = list
        self.installed = installed
        self.folder = folder
        super.init(url: url, size: list.zipSize, userAgent: userAgent, resource: resource, retries: retries, allowed: allowed)
        got = before
    }
    deinit { buffer.deallocate() }

    override func ending(_ e: End) {
        for fd in [out, to, from] where fd >= 0 { close(fd) }
        (out, to, from) = (-1, -1, -1)
        if e != .made { try? FileManager.default.removeItem(at: folder) }
    }

    override func begin() {
        let app = folder.appendingPathComponent(list.app, isDirectory: true)
        guard mkdir(folder.path, 0o700) == 0, mkdir(app.path, 0o755) == 0 else { return finish(.whole("the work folder can’t be made")) }
        to = open(app.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        from = open(installed.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard to >= 0, from >= 0, fchmod(to, 0o755) == 0 else { return finish(.whole("a folder can’t be read")) }
        for d in list.folders where mkdirat(to, d.path, 0o755) != 0 { return finish(.whole("a folder can’t be made")) }
        var missing: [RigAppList.File] = []
        for f in list.files {
            if stopped { return finish(.cancelled) }
            if f.packed == 0 { // nothing of it is in the zip: it is empty
                guard begin(f), finished(f) else { return finish(.whole("\(f.path) can’t be made")) }
            } else if !here(f) { missing.append(f) }
        }
        asks = RigRanges.join(missing.map { $0.at..<($0.at + $0.packed) })[...]
        let come = got + asks.reduce(0) { $0 + Int64($1.count) }
        guard RigRanges.worth(come, of: size) else { return finish(.whole("\(come / 1000) of \(size / 1000) KB are new")) }
        need = missing[...]
        total = come
        tell(true)
        NSLog("rig update: %@: %lld of %lld KB to download, %d of %d files; the rest is here", url.lastPathComponent, total / 1000, size / 1000,
              missing.count, list.files.count)
        next()
    }

    // MARK: from the running copy

    /// `f` as the running copy has it, cloned and then hashed in its new place. false: it isn't the same, and nothing is left.
    private func here(_ f: RigAppList.File) -> Bool {
        let src = openat(from, f.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
        guard src >= 0 else { return false }
        defer { close(src) }
        var st = stat()
        guard fstat(src, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size == f.size else { return false }
        // a file with flags (compressed by the system, locked) is copied by its bytes
        let cloned = st.st_flags == 0 && fclonefileat(src, to, f.path, UInt32(CLONE_NOFOLLOW | CLONE_NOOWNERCOPY)) == 0
        let dst = openat(to, f.path, (cloned ? O_RDONLY : O_RDWR | O_CREAT | O_EXCL) | O_NOFOLLOW_ANY | O_CLOEXEC, 0o600)
        guard dst >= 0 else { return false }
        defer { close(dst) }
        var h = SHA256(), left = f.size
        while left > 0 {
            let n = Darwin.read(cloned ? dst : src, buffer.baseAddress, min(buffer.count, Int(left)))
            if n < 0, errno == EINTR { continue }
            guard n > 0 else { break }
            let b = UnsafeRawBufferPointer(rebasing: buffer[..<n])
            if !cloned, !Self.write(b, dst) { break }
            h.update(bufferPointer: b)
            left -= Int64(n)
        }
        if left == 0, Self.hex(h) == f.sha, Self.bare(dst), fchmod(dst, f.mode) == 0 { return true }
        unlinkat(to, f.path, 0)
        return false
    }

    /// Without the attributes the running copy's file has (quarantine, Finder's): an unzipped one has none. What the system keeps on a
    /// file stays; `RigUpdate.accept` looks at the result.
    private static func bare(_ fd: Int32) -> Bool {
        let n = flistxattr(fd, nil, 0, 0)
        guard n > 0 else { return n == 0 }
        var names = [CChar](repeating: 0, count: n)
        let got = flistxattr(fd, &names, n, 0)
        guard got >= 0 else { return false }
        for x in names.prefix(got).split(separator: 0) { fremovexattr(fd, Array(x) + [0], 0) }
        return true
    }

    private static func hex(_ h: SHA256) -> String { h.finalize().map { String(format: "%02x", $0) }.joined() }

    private static func write(_ b: UnsafeRawBufferPointer, _ fd: Int32) -> Bool {
        guard let p = b.baseAddress else { return true }
        var n = 0
        while n < b.count {
            let w = Darwin.write(fd, p + n, b.count - n)
            if w < 0 { if errno == EINTR { continue }; return false }
            n += w
        }
        return true
    }

    // MARK: from the zip

    private func next() {
        guard let r = asks.popFirst() else { return end() }
        pos = r.lowerBound
        ask(r, into: { [self] d in d.regions.allSatisfy { x in x.withUnsafeBytes { take($0) } } }) { [self] in next() }
    }

    /// Bytes of the zip from `pos` on: those of the files that are needed go into them, what lies between them goes by.
    private func take(_ bytes: UnsafeRawBufferPointer) -> Bool {
        var b = bytes[...]
        while !b.isEmpty, let f = need.first {
            guard pos <= f.at + f.packed else { return no(f, "was passed over") }
            if pos < f.at {
                let n = min(Int(f.at - pos), b.count)
                b = b.dropFirst(n)
                pos += Int64(n)
                continue
            }
            if out < 0, !begin(f) { return no(f, "can’t be written") }
            let n = min(Int(f.at + f.packed - pos), b.count), x = UnsafeRawBufferPointer(rebasing: b.prefix(n))
            guard inflate.map({ $0.feed(x) { put($0, f) } }) ?? put(x, f) else { return no(f, "isn’t what the list says") }
            b = b.dropFirst(n)
            pos += Int64(n)
            if pos == f.at + f.packed {
                guard finished(f) else { return no(f, "isn’t what the list says") }
                need.removeFirst()
            }
        }
        pos += Int64(b.count)
        return true
    }
    private func no(_ f: RigAppList.File, _ why: String) -> Bool {
        fault = "\(f.path) \(why)"
        return false
    }

    private func begin(_ f: RigAppList.File) -> Bool {
        out = openat(to, f.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW_ANY | O_CLOEXEC, 0o600)
        hasher = SHA256()
        written = 0
        inflate = f.deflated ? RigInflate() : nil
        return out >= 0 && (inflate != nil) == f.deflated
    }
    private func put(_ b: UnsafeRawBufferPointer, _ f: RigAppList.File) -> Bool {
        written += Int64(b.count)
        guard written <= f.size, Self.write(b, out) else { return false }
        hasher.update(bufferPointer: b)
        return true
    }
    private func finished(_ f: RigAppList.File) -> Bool {
        let ok = written == f.size && inflate?.ended != false && Self.hex(hasher) == f.sha && fchmod(out, f.mode) == 0
        close(out)
        out = -1
        inflate = nil
        return ok
    }

    // MARK: the end

    private func end() {
        if let f = need.first { return finish(.whole("\(f.path) didn’t come")) }
        for l in list.links where symlinkat(l.to, to, l.path) != 0 { return finish(.whole("a link can’t be made")) }
        for d in list.folders.reversed() where fchmodat(to, d.path, d.mode, AT_SYMLINK_NOFOLLOW) != 0 { return finish(.whole("a folder’s mode")) }
        if let why = Self.differs(folder, list) { return finish(.whole(why)) }
        tell(true)
        finish(.made)
    }

    /// Does `folder` hold the list's app and nothing else: every name, kind, mode, size and link? nil: yes. (The contents were hashed
    /// as they were written, and codesign reads them all again.)
    static func differs(_ folder: URL, _ list: RigAppList) -> String? {
        var want: [String: (kind: mode_t, mode: mode_t, size: Int64, to: String)] = [list.app: (S_IFDIR, 0o755, 0, "")]
        for d in list.folders { want[list.app + "/" + d.path] = (S_IFDIR, d.mode, 0, "") }
        for f in list.files { want[list.app + "/" + f.path] = (S_IFREG, f.mode, f.size, "") }
        for l in list.links { want[list.app + "/" + l.path] = (S_IFLNK, 0, 0, l.to) }
        guard let all = FileManager.default.enumerator(atPath: folder.path) else { return "the new app can’t be read" }
        while let p = all.nextObject() as? String {
            guard let w = want.removeValue(forKey: p) else { return "\(p) isn’t in the list" }
            let path = folder.path + "/" + p
            var st = stat()
            guard lstat(path, &st) == 0, (st.st_mode & S_IFMT) == w.kind else { return "\(p) is another kind" }
            if w.kind == S_IFLNK {
                guard (try? FileManager.default.destinationOfSymbolicLink(atPath: path)) == w.to else { return "\(p) leads elsewhere" }
            } else if st.st_mode & 0o7777 != w.mode || (w.kind == S_IFREG && st.st_size != w.size) { return "\(p) has another mode or size" }
        }
        return want.keys.min().map { "\($0) is missing" }
    }
}
#endif
