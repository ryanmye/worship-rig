// An update downloads only what changed (Rig 2.14.1, D114). Lane DELTA. macOS only. Pure (Foundation, Darwin, CryptoKit,
// zlib: all the system's), so tools/plugins/swift-unit.sh tests it (tests/plugins/delta.swift).
//
//   RigPluginDownload   the download of a plugin's package or of its sounds. With an earlier version on this Mac: the parts
//                       (RigDeltaFetch); without one, or when anything about that is in doubt: the whole file, as before
//                       (RigUpdateDownloader), once. Either way `file` is the published zip, byte for byte, and what follows
//                       checks its size and SHA-256 against what was signed, as ever. So nothing new is trusted.
//   RigDeltaFetch       the end of the zip (its directory) by a Range request; which of its files are here already, by size and
//                       CRC-32; then the zip written from start to end: a file that is here is read from the installed
//                       version, the rest is fetched, and the whole is hashed on the way
//   RigDeltaZip         the directory's bytes → what lies where, and the parts to write. It comes from the network and isn't
//                       checked yet: every size and offset is bounded, and its names are never used as paths
//
// Whole instead: no Range support, a zip smaller than `minSize`, zip64 or any odd layout, too little to gain (`worth`), another
// file under the address between two requests, a line that keeps dropping, a wrong SHA-256. A compressed file in the zip can't be
// made again from the installed one: it is fetched. The installed files are only read, and never fetched from the cloud for this.
#if os(macOS)
import CryptoKit
import Darwin
import Foundation
import zlib

enum RigDeltaZip {
    /// A smaller zip is fetched whole: the requests would take longer.
    static let minSize = 4 << 20
    /// The first request: the end of the zip. Its directory is 33 KB for Ambient's 512 files.
    static let tail = 64 << 10
    static let directoryMax = 4 << 20
    static let entriesMax = 8000
    /// Two parts with less than this between them are one request.
    static let joinGap: Int64 = 16 << 10
    static let requestsMax = 32

    /// Is it worth it: at least a tenth, and 1 MB, less than the whole.
    static func worth(_ need: Int64, of size: Int64) -> Bool { size - need >= max(size / 10, 1 << 20) }

    struct Directory: Equatable {
        let offset: Int64
        let bytes: Int
        let count: Int
    }

    /// One file of the zip: where it lies, up to the next one's beginning.
    struct Entry {
        let start: Int64
        let end: Int64
        let size: Int64
        let crc: UInt32
        /// What stands before its bytes, when that follows from the directory and its bytes are stored as they are; nil: it
        /// has to be fetched.
        let header: Data?
    }

    /// Of a file on this Mac.
    struct Print: Hashable {
        let size: Int64
        let crc: UInt32
    }

    enum Part: Equatable {
        case fetch(Range<Int64>)
        /// `header`, then the file on this Mac with this print (an empty one has none).
        case here(Data, Print)
    }

    private static func u16(_ b: [UInt8], _ i: Int) -> Int { Int(b[i]) | Int(b[i + 1]) << 8 }
    private static func u32(_ b: [UInt8], _ i: Int) -> Int { u16(b, i) | u16(b, i + 2) << 16 }

    /// Where the directory is, from the last bytes of a zip of `size`.
    static func directory(_ t: [UInt8], size: Int64) -> Directory? {
        var i = t.count - 22
        // the record whose comment ends where the zip ends
        while i >= 0, !(u32(t, i) == 0x0605_4B50 && i + 22 + u16(t, i + 20) == t.count) { i -= 1 }
        guard i >= 0, u16(t, i + 4) == 0, u16(t, i + 6) == 0 else { return nil }
        let count = u16(t, i + 10), bytes = u32(t, i + 12), offset = u32(t, i + 16)
        guard u16(t, i + 8) == count, count > 0, count <= entriesMax, bytes <= directoryMax,
              // it ends where that record begins: nothing between (zip64 has its own records there)
              Int64(offset) + Int64(bytes) == size - Int64(t.count - i) else { return nil }
        return Directory(offset: Int64(offset), bytes: bytes, count: count)
    }

    /// The files, in the order they lie in; nil: not a layout this understands.
    static func entries(_ cd: [UInt8], _ d: Directory) -> [Entry]? {
        guard cd.count == d.bytes else { return nil }
        struct Raw { let start: Int64, packed: Int64, size: Int64, crc: UInt32, name: Int, header: Data? }
        var raw: [Raw] = [], p = 0
        for _ in 0..<d.count {
            guard p + 46 <= cd.count, u32(cd, p) == 0x0201_4B50 else { return nil }
            let flags = u16(cd, p + 8), packed = u32(cd, p + 20), size = u32(cd, p + 24), name = u16(cd, p + 28)
            let next = p + 46 + name + u16(cd, p + 30) + u16(cd, p + 32), start = u32(cd, p + 42)
            guard next <= cd.count, u16(cd, p + 34) == 0, packed != 0xFFFF_FFFF, size != 0xFFFF_FFFF,
                  start != 0xFFFF_FFFF else { return nil }
            var header: Data?
            if u16(cd, p + 10) == 0, flags & 0b1001 == 0, packed == size { // stored; not encrypted, no sizes after the data
                var h = Data([0x50, 0x4B, 0x03, 0x04])
                h.append(contentsOf: cd[(p + 6)..<(p + 30)]) // version needed … length of the name: the same fields
                h.append(contentsOf: [0, 0]) // nothing extra: `entries` sees below that there is no room for it
                h.append(contentsOf: cd[(p + 46)..<(p + 46 + name)])
                header = h
            }
            raw.append(Raw(start: Int64(start), packed: Int64(packed), size: Int64(size),
                           crc: UInt32(u32(cd, p + 16)), name: name, header: header))
            p = next
        }
        guard p == cd.count else { return nil }
        raw.sort { $0.start < $1.start }
        var out: [Entry] = []
        guard raw.first?.start == 0 else { return nil } // something before the first file
        for (i, r) in raw.enumerated() {
            let end = i + 1 < raw.count ? raw[i + 1].start : d.offset
            let least = r.start + 30 + Int64(r.name) + r.packed
            guard least <= end else { return nil } // two that overlap, or one that reaches into the directory
            out.append(Entry(start: r.start, end: end, size: r.size, crc: r.crc, header: least == end ? r.header : nil))
        }
        return out
    }

    /// What to write, from byte 0 up to the directory, and how many bytes of it have to come.
    static func plan(_ entries: [Entry], have: (Print) -> Bool) -> (parts: [Part], need: Int64) {
        func here(_ e: Entry) -> Bool { e.header != nil && (e.size == 0 || have(Print(size: e.size, crc: e.crc))) }
        var need: [Range<Int64>] = []
        func want(_ r: Range<Int64>) {
            if r.isEmpty { return }
            if let l = need.last, l.upperBound == r.lowerBound { need[need.count - 1] = l.lowerBound..<r.upperBound } else { need.append(r) }
        }
        for e in entries where !here(e) { want(e.start..<e.end) }
        // small gaps are fetched too; of the rest the widest stay
        let gaps = need.indices.dropFirst().map { (at: $0, wide: need[$0].lowerBound - need[$0 - 1].upperBound) }
        let split = Set(gaps.filter { $0.wide >= joinGap }.sorted { $0.wide > $1.wide }.prefix(requestsMax - 1).map(\.at))
        var asks: [Range<Int64>] = []
        for (i, r) in need.enumerated() {
            if i > 0, !split.contains(i) { asks[asks.count - 1] = asks[asks.count - 1].lowerBound..<r.upperBound } else { asks.append(r) }
        }
        var parts: [Part] = [], n = 0
        for e in entries {
            while n < asks.count, asks[n].upperBound <= e.start { n += 1 }
            if n < asks.count, asks[n].contains(e.start) {
                if parts.last != .fetch(asks[n]) { parts.append(.fetch(asks[n])) }
            } else if let h = e.header { parts.append(.here(h, Print(size: e.size, crc: e.crc))) }
        }
        return (parts, asks.reduce(0) { $0 + Int64($1.count) })
    }
}

/// The files of the version that is here.
struct RigDeltaSource {
    let dir: URL
    /// Their paths under `dir`; nil: whatever is in it.
    var files: [String]?
}

/// One zip made from what is here and what isn't. `done` once, on the main thread.
final class RigDeltaFetch: NSObject, URLSessionDataDelegate {
    enum End: Equatable {
        case made
        case cancelled
        /// It has to be fetched whole, and why.
        case whole(String)
    }

    private let url: URL
    private let size: Int64
    private let sha256: String
    private let source: RigDeltaSource
    private let file: URL
    private let userAgent: String
    private let allowed: (URL?) -> Bool
    private let retries: Int
    private let resource: TimeInterval
    /// Everything happens here, one after the other: the answers, the reading and the writing.
    private let queue = DispatchQueue(label: "rig.plugins.delta", qos: .utility)
    private var session: URLSession!
    private var progress: ((Int64, Int64) -> Void)?
    private var done: ((End) -> Void)?

    private let lock = NSLock()
    private var isStopped = false
    private var stopped: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isStopped
    }

    // the request that runs
    private var task: URLSessionDataTask?
    private var at: Int64 = 0
    private var until: Int64 = 0
    private var sink: ((Data) -> Bool)?
    private var then: (() -> Void)?
    private var refused: (why: String, again: Bool)?
    private var tried = 0
    private var etag: String?
    /// Where the first answer came from after its redirect: the next ones ask there.
    private var direct: URL?

    // the zip
    private var end = Data()
    private var parts: ArraySlice<RigDeltaZip.Part> = []
    private var files: [RigDeltaZip.Print: String] = [:]
    private var out: Int32 = -1
    private var written: Int64 = 0
    private var hasher = SHA256()
    private var got: Int64 = 0
    private var total: Int64 = 0
    private var told = Date.distantPast
    private let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: 1 << 20, alignment: 16)

    init(url: URL, size: Int64, sha256: String, source: RigDeltaSource, to file: URL, userAgent: String,
         resource: TimeInterval, retries: Int, allowed: @escaping (URL?) -> Bool) {
        self.url = url
        self.size = size
        self.sha256 = sha256
        self.source = source
        self.file = file
        self.userAgent = userAgent
        self.resource = resource
        self.retries = retries
        self.allowed = allowed
        super.init()
    }

    /// `progress`: (bytes that came, all that have to come), from when that is known.
    func start(progress: ((Int64, Int64) -> Void)?, done: @escaping (End) -> Void) {
        self.progress = progress
        self.done = done
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = 60
        conf.timeoutIntervalForResource = resource
        conf.requestCachePolicy = .reloadIgnoringLocalCacheData
        conf.urlCache = nil
        conf.httpCookieStorage = nil
        conf.httpShouldSetCookies = false
        let q = OperationQueue()
        q.underlyingQueue = queue
        q.maxConcurrentOperationCount = 1
        session = URLSession(configuration: conf, delegate: self, delegateQueue: q) // it keeps this until `finish`
        queue.async { [self] in
            guard allowed(url) else { return finish(.whole("refused \(url.host ?? "?")")) }
            let from = max(0, size - Int64(RigDeltaZip.tail))
            ask(from..<size, into: keepEnd()) { [self] in readDirectory(from) }
        }
    }

    func cancel() {
        lock.lock()
        isStopped = true
        lock.unlock()
        queue.async { [self] in // a file that is being read ends by itself
            if let task { task.cancel() } else { finish(.cancelled) }
        }
    }

    private func finish(_ e: End) {
        guard let d = done else { return }
        done = nil
        progress = nil
        sink = nil
        then = nil
        if out >= 0 { close(out) }
        out = -1
        if e != .made { unlink(file.path) }
        session.invalidateAndCancel()
        DispatchQueue.main.async { d(e) }
    }

    // MARK: the plan

    /// Bytes of the end of the zip, before the ones that are here.
    private func keepEnd() -> (Data) -> Bool {
        var n = 0
        return { [self] d in
            end.insert(contentsOf: d, at: n)
            n += d.count
            return true
        }
    }

    private func readDirectory(_ from: Int64) {
        guard let d = RigDeltaZip.directory([UInt8](end), size: size) else { return finish(.whole("its directory can’t be read")) }
        if d.offset < from { return ask(d.offset..<from, into: keepEnd()) { [self] in plan(d) } }
        end = Data(end.suffix(Int(size - d.offset)))
        plan(d)
    }

    private func plan(_ d: RigDeltaZip.Directory) {
        guard let all = RigDeltaZip.entries([UInt8](end.prefix(d.bytes)), d) else { return finish(.whole("its layout isn’t a plain one")) }
        guard lookAtFiles(Set(all.filter { $0.header != nil }.map(\.size))) else { return finish(.cancelled) }
        let p = RigDeltaZip.plan(all, have: { files[$0] != nil })
        guard RigDeltaZip.worth(got + p.need, of: size) else { return finish(.whole("\((got + p.need) / 1000) of \(size / 1000) KB are new")) }
        out = open(file.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard out >= 0 else { return finish(.whole("the file can’t be written")) }
        total = got + p.need
        parts = p.parts[...]
        tell(true)
        NSLog("rig plugins: %@: %lld of %lld KB to download, the rest is here", url.lastPathComponent, total / 1000, size / 1000)
        next()
    }

    /// The prints of the files here that are as large as one in the zip. false: cancelled.
    private func lookAtFiles(_ sizes: Set<Int64>) -> Bool {
        let names = source.files ?? RigPluginFolderLook.at(source.dir, max: RigPluginPack.filesMax * 2)?.files.keys.sorted() ?? []
        for rel in names {
            if stopped { return false }
            var crc: uLong = 0
            guard let n = read(rel, of: { $0 > 0 && sizes.contains($0) }, { b in
                crc = crc32(crc, b.bindMemory(to: UInt8.self).baseAddress, uInt(b.count))
                return !stopped
            }) else { continue }
            files[.init(size: n, crc: UInt32(crc))] = rel
        }
        return !stopped
    }

    /// `rel` of the version that is here, a megabyte at a time; its size, or nil: not a plain file of a size that `of` takes, not
    /// all of it could be read, or `use` had enough.
    private func read(_ rel: String, of: (Int64) -> Bool, _ use: (UnsafeRawBufferPointer) -> Bool) -> Int64? {
        RigPluginFolderLook.withoutFetching {
            let fd = RigPluginFiles.openNoFollow(source.dir.path, rel)
            guard fd >= 0 else { return nil }
            defer { close(fd) }
            var st = stat()
            guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, of(Int64(st.st_size)) else { return nil }
            var left = Int64(st.st_size)
            while left > 0 {
                let n = Darwin.read(fd, buffer.baseAddress, min(buffer.count, Int(left)))
                if n < 0, errno == EINTR { continue }
                guard n > 0, use(UnsafeRawBufferPointer(rebasing: buffer[..<n])) else { return nil }
                left -= Int64(n)
            }
            return Int64(st.st_size)
        }
    }

    // MARK: the zip, from start to end

    private func next() {
        while let p = parts.popFirst() {
            if stopped { return finish(.cancelled) }
            switch p {
            case .fetch(let r):
                guard r.lowerBound == written else { return finish(.whole("its parts don’t meet")) }
                return ask(r, into: { [self] in write($0) }) { [self] in next() }
            case .here(let header, let print):
                guard write(header) else { return finish(.whole("the file can’t be written")) }
                if print.size == 0 { continue }
                var crc: uLong = 0
                let n = files[print].flatMap { rel in
                    read(rel, of: { $0 == print.size }, { b in
                        crc = crc32(crc, b.bindMemory(to: UInt8.self).baseAddress, uInt(b.count))
                        return !stopped && write(b)
                    })
                }
                if stopped { return finish(.cancelled) }
                guard n != nil, UInt32(crc) == print.crc else { return finish(.whole("a file changed while it was read")) }
            }
        }
        guard write(end), written == size else { return finish(.whole("its parts don’t meet")) }
        let sha = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        guard sha == sha256 else { return finish(.whole("the parts don’t make what was signed")) }
        tell(true)
        finish(.made)
    }

    private func write(_ d: Data) -> Bool { d.regions.allSatisfy { $0.withUnsafeBytes { write($0) } } }

    private func write(_ b: UnsafeRawBufferPointer) -> Bool {
        guard let p = b.baseAddress else { return true }
        var n = 0
        while n < b.count {
            let w = Darwin.write(out, p + n, b.count - n)
            if w < 0 { if errno == EINTR { continue }; return false }
            n += w
        }
        hasher.update(bufferPointer: b)
        written += Int64(b.count)
        return true
    }

    private func tell(_ now: Bool = false) {
        guard total > 0, now || Date().timeIntervalSince(told) >= 0.1 else { return }
        told = Date()
        let p = progress, g = got, t = total
        DispatchQueue.main.async { p?(g, t) }
    }

    // MARK: one part from the server

    private func ask(_ r: Range<Int64>, into: @escaping (Data) -> Bool, _ then: @escaping () -> Void) {
        at = r.lowerBound
        until = r.upperBound
        sink = into
        self.then = then
        request()
    }

    /// From where the last answer broke off.
    private func request() {
        if stopped { return finish(.cancelled) }
        var q = URLRequest(url: direct ?? url)
        q.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        q.setValue("bytes=\(at)-\(until - 1)", forHTTPHeaderField: "Range")
        q.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if let etag, !etag.hasPrefix("W/") { q.setValue(etag, forHTTPHeaderField: "If-Range") }
        refused = nil
        let t = session.dataTask(with: q)
        task = t
        t.resume()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(allowed(request.url) ? request : nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        refused = refusal(response as? HTTPURLResponse)
        if refused == nil { direct = response.url }
        completionHandler(refused == nil ? .allow : .cancel)
    }

    /// nil: it is the part that was asked for, of the file the other parts came from.
    private func refusal(_ r: HTTPURLResponse?) -> (why: String, again: Bool)? {
        guard let r else { return ("no answer", false) }
        guard r.statusCode == 206 else {
            // the address after the redirect is only good for a while; a busy server may answer later
            let old = direct != nil && (400..<500).contains(r.statusCode)
            if old { direct = nil }
            return (r.statusCode == 200 ? "the server sends the whole file" : "HTTP \(r.statusCode)",
                    old || r.statusCode == 429 || r.statusCode >= 500)
        }
        guard r.value(forHTTPHeaderField: "Content-Range")?.lowercased() == "bytes \(at)-\(until - 1)/\(size)" else {
            return ("another part than asked for", false)
        }
        let tag = r.value(forHTTPHeaderField: "ETag")
        if let etag, etag != tag { return ("the file on the server changed", false) }
        etag = tag
        return nil
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard refused == nil, !stopped, let sink else { return }
        if Int64(data.count) > until - at {
            refused = ("more than asked for", false)
        } else if !sink(data) {
            refused = ("the file can’t be written", false)
        }
        guard refused == nil else { return dataTask.cancel() }
        at += Int64(data.count)
        got += Int64(data.count)
        tell()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        self.task = nil
        if stopped { return finish(.cancelled) }
        if let refused, !refused.again { return finish(.whole(refused.why)) }
        if refused == nil, error == nil, at == until {
            let t = then
            then = nil
            t?()
            return
        }
        guard tried < retries else {
            return finish(.whole(refused?.why ?? error?.localizedDescription ?? "the line dropped"))
        }
        tried += 1
        queue.asyncAfter(deadline: .now() + RigUpdateDownloader.retryDelay * Double(tried)) { [self] in
            if done != nil { request() }
        }
    }

    deinit { buffer.deallocate() }
}

/// A plugin's package or its sounds, from GitHub to `file`: in parts if it can be, else whole. Main thread.
final class RigPluginDownload {
    private let whole: RigUpdateDownloader
    private let size: Int64
    private let sha256: String
    private let userAgent: String
    private let resource: TimeInterval
    private let retries: Int
    private let source: RigDeltaSource?
    private var delta: RigDeltaFetch?
    private var stopped = false
    /// How many bytes it comes to: `size`, or less once that is known.
    private(set) var total: Int64
    /// It isn't known yet how much has to come.
    private(set) var asking = false

    /// Can a download of `size` bytes be less than the whole?
    static func canBeLess(_ size: Int) -> Bool { size >= RigDeltaZip.minSize }

    /// `source`: the version that is here (nil: none).
    init(base: String, size: Int, sha256: String, userAgent: String, resource: TimeInterval = 30 * 60, retries: Int = 0,
         source: RigDeltaSource? = nil) {
        whole = RigUpdateDownloader(base: base, maxBytes: Int64(size), userAgent: userAgent, resource: resource, retries: retries)
        self.size = Int64(size)
        self.sha256 = sha256
        self.userAgent = userAgent
        self.resource = resource
        self.retries = retries
        self.source = Self.canBeLess(size) ? source : nil
        total = Int64(size)
        asking = self.source != nil
    }

    /// `progress`: (bytes that came, `total`), once that is known. `done`: nil, or why not.
    func fetch(_ url: URL, to file: URL, progress: ((Int64, Int64) -> Void)?, done: @escaping (String?) -> Void) {
        let all = { [self] in
            asking = false
            total = size
            whole.fetch(url, to: file, progress: { [size] got, _ in progress?(got, size) }, done: done)
        }
        guard let source else { return all() }
        let direct = whole // its own name: Xcode 16.4 (GitHub's) takes `whole` above for this one
        let d = RigDeltaFetch(url: url, size: size, sha256: sha256, source: source, to: file, userAgent: userAgent,
                              resource: resource, retries: max(retries, 2), allowed: { direct.allowed($0) })
        delta = d
        d.start(progress: { [weak self] got, total in
            self?.asking = false
            self?.total = total
            progress?(got, total)
        }) { [self] e in
            delta = nil
            if stopped { return done("cancelled") }
            switch e {
            case .made: done(nil)
            case .cancelled: done("cancelled")
            case .whole(let why):
                NSLog("rig plugins: %@: the whole file: %@", url.lastPathComponent, why)
                progress?(0, size)
                all()
            }
        }
    }

    /// Stop it; `done` hears "cancelled".
    func cancel() {
        stopped = true
        if let delta { delta.cancel() } else { whole.cancel() }
    }
}
#endif
