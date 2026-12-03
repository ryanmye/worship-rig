// Plugin API 1.0, the importer kind (PLUGINS-PROPOSAL §3.3-3.6; PL1 spec/api.md §8.1.1, §9.3, §11, §12;
// permissions.md `read` / `write` / `convert` / `quotaGB`). Lane PL3. Pure (Foundation only, no file I/O, an injected
// clock), so tools/plugins/swift-unit.sh tests every rule here on its own; RigPluginImportFS does the file I/O and
// RigPluginImports wires both to the plugin host.
//
//   RigImportLimits     every PL3 number in one place (the self-test runs with a lower disk floor)
//   RigHandleTable      a run's handles: random, opaque, never a path (api.md §9.3)
//   RigCursorTable      fs.list cursors: random per-run tokens naming (handle, listing, offset); an unknown, expired
//                       or other-handle cursor is `scope` (PL1 round 2 R2-N1)
//   RigListPage         one fs.list page under `limit` and the 60 KiB result budget
//   RigByteRange        the Range header of a /~f/<h> stream request
//   RigStreamGate       how many streams run and wait, per plugin and in all, and their request bucket
//   RigScanTracker      importer.scan paging: value.importer.scan, 2000 items in 40 pages, unique keys (R2-S1)
//   RigStagingRules     out ids, slugs, staged paths "<out>:<path>", case clashes within an item, the run's quota
//   RigCommitRules      what a commit may install, per kind (permissions.md `write`), and the samples manifest's
//                       paths (R2-N6)
//   RigAudioSniff       "parses as its type": the head of each audio file matches its extension
#if os(macOS)
import Foundation

/// PL3's numbers. Chosen here unless api.md gives them (marked "api.md"); measured where LANE.md says so.
struct RigImportLimits {
    /// Handles one run may hand out (roots and every listed entry); past it fs.list answers `too-large`.
    var maxHandles = 100_000
    /// Entries one folder listing may hold (it is read once per first page and paged from memory).
    var maxListEntries = 20_000
    /// Live fs.list cursors per run (the oldest is dropped past it) and how long one lives unused.
    var maxCursors = 256
    var cursorTTL: TimeInterval = 600
    /// api.md §8.1.1: an fs.list page is at most `limit` entries (default and most 1000), smaller if it would pass
    /// 60 KiB.
    var listLimitMax = 1000
    var pageMaxBytes = 60 * 1024
    /// api.md §9.3 / §12: at most 4 fs.open fetches at once (per plugin). Past that, `streamsWaiting` more wait; past
    /// both, 503 (counted as rate-limited, like the plugin's own requests: §12.1). All plugins together:
    /// `streamsTotal`.
    var streamsPerPlugin = 4
    var streamsWaiting = 4
    var streamsTotal = 8
    /// New stream requests per plugin: a bucket (an aborted request still costs an open and a read).
    var streamRate = 40.0
    var streamBurst = 80.0
    /// One response carries at most this many bytes (a longer Range is clipped, and Content-Range says so; a request
    /// with no Range for a bigger file is 413). Read and handed to WebKit `streamChunk` at a time, one chunk in
    /// flight per stream.
    var streamResponseMax = 16 << 20
    var streamChunk = 1 << 20
    /// api.md §9.3 / §12: an importer run writes at most 2000 files, `quotaGB` bytes, and keeps 25 GB of the disk
    /// free.
    var runFilesMax = 2000
    var freeDiskFloor: Int64 = 25 << 30
    /// api.md §9.3: a whole scan is at most 2000 items in 40 pages, 100 a page, 10 minutes.
    var scanItemsMax = 2000
    var scanPagesMax = 40
    var scanPageMax = 100
    var scanTimeout: TimeInterval = 600
    /// api.md §8.1.1: importer.import carries at most 500 keys.
    var importKeysMax = 500
    /// convert: one conversion (afconvert, a child process) at most this long, then killed.
    var convertTimeout: TimeInterval = 120
    var convertsRunning = 2
    var convertsWaiting = 16
    /// out.write calls in flight per run (each holds up to one decoded chunk).
    var writesPending = 8
    /// What quarantine keeps per plugin: the newest `quarantineKeep` rejected items, at most `quarantineBytes` of
    /// content in all; an older item past either is removed whole, reason.json included (review N11e).
    var quarantineKeep = 8
    var quarantineBytes: Int64 = 256 << 20
    /// A samples manifest: at most 1 MiB of JSON (review N9; server.js USER_MANIFEST_MAX_BYTES allows 4), 256
    /// instruments, 2000 files.
    var manifestMaxBytes = 1 << 20
    var manifestInstrumentsMax = 256
    var itemFilesMax = 2000
    /// Grant roots are resolved and opened off the main thread, which waits at most this long for all of them (a pick
    /// on a hung volume is left out of the run: skeptic review N6).
    var grantOpenTimeout: TimeInterval = 2
    /// importer.import: one call (500 keys) may take this long; then it is cancelled (skeptic review N4).
    var importTimeout: TimeInterval = 3600
    /// After importer.cancel (the user's, the run's abort or the import timeout), an importer.import the plugin hasn't
    /// answered within this long is answered `cancelled` by Rig, and the plugin is stopped (skeptic review N4).
    var cancelGrace: TimeInterval = 10
    /// The self-test only: each out.commit waits this long on io before it starts (a commit still in flight when the
    /// call that made it has been answered: skeptic review N8). 0 in the app.
    var commitDelay: TimeInterval = 0
}

/// A refusal from PL3's rules: an api.md §11 code and a message for people.
struct RigImportError: Error, Equatable {
    let code: String
    let message: String
    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }
}

// MARK: - handles

/// A run's handles (api.md §9.3: opaque ids of 1-64 `A-Z a-z 0-9 _ -`, never a path). Each names a grant root and a
/// path of components inside it (never joined into a path the plugin sees). A random id per entry, unique in the run;
/// another run's or another plugin's handle is simply not in the table (`scope`). The same entry listed twice keeps
/// its handle, so re-listing doesn't grow the table.
struct RigHandleTable {
    enum Kind: String { case file, folder }

    struct Entry: Equatable {
        /// The grant (its index in the run's roots).
        let root: Int
        /// Components under the root (empty: the root itself). Never contains "", ".", ".." or "/".
        let path: [String]
        let kind: Kind
        /// The entry's name as fs.list / fs.stat give it (the grant's label for a root).
        let name: String
    }

    let max: Int
    private(set) var entries: [String: Entry] = [:]
    private var byPath: [String: String] = [:]

    init(max: Int) { self.max = max }

    var count: Int { entries.count }

    /// The handle for an entry: the existing one, a new random one, or nil when the table is full.
    mutating func add(_ e: Entry) -> String? {
        let k = Self.pathKey(e.root, e.path)
        if let h = byPath[k], let old = entries[h], old.kind == e.kind { return h }
        guard entries.count < max else { return nil }
        var h = Self.random()
        while entries[h] != nil { h = Self.random() }
        entries[h] = e
        byPath[k] = h
        return h
    }

    /// The entry for a handle, or nil (`scope`): never parsed, only looked up.
    func get(_ h: String) -> Entry? { entries[h] }

    static func pathKey(_ root: Int, _ path: [String]) -> String {
        "\(root)\u{0}" + path.joined(separator: "\u{0}")
    }

    /// handleId (messages.schema.json): `^[A-Za-z0-9_-]{1,64}$`. A path, a "<out>:<path>" or a URL never is one.
    static func validId(_ s: String) -> Bool {
        let u = s.utf8
        return (1...64).contains(u.count) && u.allSatisfy { isIdByte($0) }
    }

    static func isIdByte(_ c: UInt8) -> Bool {
        (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c == 0x5F || c == 0x2D
    }

    /// 128 random bits as 22 base64url characters.
    static func random() -> String { randomToken(bytes: 16) }

    static func randomToken(bytes n: Int) -> String {
        var g = SystemRandomNumberGenerator()
        let raw = Data((0..<n).map { _ in UInt8.random(in: 0...255, using: &g) })
        return raw.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// A component that may name an entry under a root: what readdir gives, minus ".", ".." and anything with a "/"
    /// or a NUL (a handle can't smuggle a separator into the open chain).
    static func validComponent(_ c: String) -> Bool {
        !c.isEmpty && c != "." && c != ".." && !c.contains("/") && !c.unicodeScalars.contains { $0.value == 0 }
            && c.utf8.count <= 255
    }
}

// MARK: - fs.list cursors

/// fs.list cursors (api.md §9.3, PL1 round 2 R2-N1): a random token naming an entry in this table, never an encoded
/// path or offset. Good for the handle it was made for, in this run, for `ttl` seconds unused. Replaying one returns
/// the same page (it is not consumed).
struct RigCursorTable {
    struct Cursor: Equatable {
        let handle: String
        /// The listing snapshot it pages (RigImportRun keeps them by number).
        let listing: Int
        let offset: Int
    }

    enum Refusal: Error, Equatable { case unknown, expired, otherHandle }

    let max: Int
    let ttl: TimeInterval
    private var table: [String: (c: Cursor, used: TimeInterval)] = [:]
    private var order: [String] = []

    init(max: Int, ttl: TimeInterval) {
        self.max = Swift.max(1, max)
        self.ttl = ttl
    }

    var count: Int { table.count }

    /// Listings some live cursor still pages (the run drops the others).
    var listings: Set<Int> { Set(table.values.map { $0.c.listing }) }

    mutating func make(_ c: Cursor, now: TimeInterval) -> String {
        expire(now)
        while table.count >= max, let oldest = order.first {
            order.removeFirst()
            table[oldest] = nil
        }
        var t = RigHandleTable.randomToken(bytes: 24)
        while table[t] != nil { t = RigHandleTable.randomToken(bytes: 24) }
        table[t] = (c, now)
        order.append(t)
        return t
    }

    /// The cursor `token` names, for `handle`: or why not (each is `scope`).
    mutating func take(_ token: String, handle: String, now: TimeInterval) -> Result<Cursor, Refusal> {
        guard let e = table[token] else { return .failure(.unknown) }
        if now - e.used >= ttl {
            expire(now)
            return .failure(.expired)
        }
        guard e.c.handle == handle else { return .failure(.otherHandle) }
        table[token] = (e.c, now)
        expire(now)
        return .success(e.c)
    }

    mutating func expire(_ now: TimeInterval) {
        let dead = table.filter { now - $0.value.used >= ttl }.map { $0.key }
        for k in dead { table[k] = nil }
        if !dead.isEmpty { order.removeAll { table[$0] == nil } }
    }
}

/// One folder entry as the file layer read it.
struct RigListEntry: Equatable {
    let name: String
    let kind: RigHandleTable.Kind
    let bytes: Int64
    /// Components under the root (a link inside the grant: its target's).
    let path: [String]
}

/// One fs.list page (api.md §8.1.1): at most `limit` entries and at most `maxBytes` of JSON for the entries (the
/// envelope's few hundred bytes are what `maxBytes` leaves of 64 KiB). Always at least one entry when any is left, so
/// paging moves on.
enum RigListPage {
    /// `handleFor` gives each entry's handle (nil: the run's handle table is full → `too-large`).
    static func build(_ entries: ArraySlice<RigListEntry>, limit: Int, maxBytes: Int,
                      handleFor: (RigListEntry) -> String?)
        -> Result<(items: [[String: Any]], used: Int), RigImportError> {
        var items: [[String: Any]] = []
        var bytes = 2
        for e in entries.prefix(limit) {
            guard let h = handleFor(e) else {
                return .failure(RigImportError("too-large", "fs.list: too many handles in this run"))
            }
            let item: [String: Any] = ["h": h, "name": e.name, "kind": e.kind.rawValue, "bytes": e.bytes]
            let n = ((try? JSONSerialization.data(withJSONObject: item))?.count ?? 1024) + 1
            if !items.isEmpty && bytes + n > maxBytes { break }
            bytes += n
            items.append(item)
        }
        return .success((items, items.count))
    }
}

// MARK: - streams

/// The `Range` of a /~f/<h> request (RFC 9110 single byte ranges only). The answer is clipped to `cap` bytes: a
/// longer range gets a 206 whose Content-Range says what it holds; a request with no Range for a file bigger than
/// `cap` is 413 (the plugin must page with Range, api.md §9.3 "fetch a 12 GB file in pieces").
enum RigByteRange {
    struct Answer: Equatable {
        let status: Int
        /// Inclusive byte range served (nil for an empty 200).
        let first: Int64
        let last: Int64
        var length: Int64 { status == 200 || status == 206 ? max(0, last - first + 1) : 0 }
    }

    static func parse(_ header: String?, size: Int64, cap: Int64) -> Answer {
        guard let raw = header?.trimmingCharacters(in: .whitespaces), !raw.isEmpty else {
            if size > cap { return Answer(status: 413, first: 0, last: -1) }
            return Answer(status: 200, first: 0, last: size - 1)
        }
        guard raw.lowercased().hasPrefix("bytes="), size >= 0 else { return Answer(status: 416, first: 0, last: -1) }
        let spec = raw.dropFirst(6).trimmingCharacters(in: .whitespaces)
        if spec.contains(",") { return Answer(status: 416, first: 0, last: -1) } // one range only
        let parts = spec.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false).map {
            $0.trimmingCharacters(in: .whitespaces)
        }
        guard parts.count == 2 else { return Answer(status: 416, first: 0, last: -1) }
        let num = { (s: String) -> Int64? in
            guard !s.isEmpty, s.count <= 18, s.utf8.allSatisfy({ $0 >= 0x30 && $0 <= 0x39 }) else { return nil }
            return Int64(s)
        }
        var first: Int64
        var last: Int64
        if parts[0].isEmpty {
            // suffix: the last n bytes
            guard let n = num(parts[1]), n > 0, size > 0 else { return Answer(status: 416, first: 0, last: -1) }
            first = max(0, size - n)
            last = size - 1
        } else {
            guard let a = num(parts[0]) else { return Answer(status: 416, first: 0, last: -1) }
            first = a
            if parts[1].isEmpty {
                last = size - 1
            } else {
                guard let b = num(parts[1]), b >= a else { return Answer(status: 416, first: 0, last: -1) }
                last = min(b, size - 1)
            }
        }
        guard first < size, first <= last else { return Answer(status: 416, first: 0, last: -1) }
        if last - first + 1 > cap { last = first + cap - 1 }
        return Answer(status: 206, first: first, last: last)
    }
}

/// /~f/ streams: at most `perPlugin` running and `waiting` queued per plugin, `total` running across plugins, and a
/// request bucket per plugin. Past them a request is answered 503 and counted as rate-limited (api.md §12.1's rule for
/// the page's own requests; §12.1's own bucket and 2-read cap don't apply to streams, the orchestrator's ruling).
/// A request stopped while it waits is dropped unread; one stopped while it runs is marked, and its next chunk is
/// never read or sent.
struct RigStreamGate<Key: Hashable> {
    enum Admit: Equatable { case run, wait, busy }

    let perPlugin: Int
    let waiting: Int
    let total: Int
    let rate: Double
    let burst: Double
    private var running: [String: Int] = [:]
    private var queue: [(plugin: String, key: Key)] = []
    private var buckets: [String: RigTokenBucket] = [:]
    private(set) var totalRunning = 0
    private(set) var stopped = Set<Key>()
    private var live = Set<Key>()

    init(perPlugin: Int, waiting: Int, total: Int, rate: Double, burst: Double) {
        self.perPlugin = max(1, perPlugin)
        self.waiting = max(0, waiting)
        self.total = max(1, total)
        self.rate = rate
        self.burst = burst
    }

    func runningCount(_ plugin: String) -> Int { running[plugin] ?? 0 }
    func waitingCount(_ plugin: String) -> Int { queue.filter { $0.plugin == plugin }.count }

    mutating func admit(_ plugin: String, _ key: Key, now: TimeInterval) -> Admit {
        var b = buckets[plugin] ?? RigTokenBucket(rate: rate, burst: burst)
        let ok = b.take(now)
        buckets[plugin] = b
        guard ok else { return .busy }
        if (running[plugin] ?? 0) < perPlugin && totalRunning < total {
            running[plugin, default: 0] += 1
            totalRunning += 1
            live.insert(key)
            return .run
        }
        if waitingCount(plugin) < waiting {
            queue.append((plugin, key))
            live.insert(key)
            return .wait
        }
        return .busy
    }

    /// WebKit stopped it: true when it was waiting (dropped now, never read).
    mutating func stop(_ key: Key) -> Bool {
        if let i = queue.firstIndex(where: { $0.key == key }) {
            queue.remove(at: i)
            live.remove(key)
            return true
        }
        if live.contains(key) { stopped.insert(key) }
        return false
    }

    /// Before each chunk: false once it was stopped.
    func going(_ key: Key) -> Bool { live.contains(key) && !stopped.contains(key) }

    /// A running stream is done (answered, failed or stopped): the next waiting ones that may run now.
    mutating func finish(_ plugin: String, _ key: Key) -> [(plugin: String, key: Key)] {
        guard live.remove(key) != nil else { return [] }
        stopped.remove(key)
        running[plugin] = max(0, (running[plugin] ?? 0) - 1)
        totalRunning = max(0, totalRunning - 1)
        var next: [(plugin: String, key: Key)] = []
        var i = 0
        while i < queue.count && totalRunning < total {
            let q = queue[i]
            if (running[q.plugin] ?? 0) < perPlugin {
                queue.remove(at: i)
                running[q.plugin, default: 0] += 1
                totalRunning += 1
                next.append(q)
            } else {
                i += 1
            }
        }
        return next
    }

    /// A plugin's run ended: its waiting requests are dropped (the caller fails them), its running ones marked.
    mutating func drop(_ plugin: String) -> [Key] {
        let gone = queue.filter { $0.plugin == plugin }.map { $0.key }
        queue.removeAll { $0.plugin == plugin }
        for k in gone { live.remove(k) }
        return gone
    }
}

// MARK: - importer.scan

/// One importer.scan, all its pages (api.md §9.3, PL1 round 2 R2-S1). Checks each page against value.importer.scan
/// (the plugin's own answer: readers of a result ignore unknown fields, but the known ones must fit) and the whole-scan
/// rules. Memory is bounded by the caps: at most 2000 items of a 64-character key and a 128-character name.
struct RigScanTracker {
    enum Failure: Error, Equatable {
        case invalid(String)
        case tooLarge(String)
        var code: String { if case .tooLarge = self { return "too-large" } else { return "invalid" } }
        var message: String {
            switch self {
            case .invalid(let s), .tooLarge(let s): return s
            }
        }
    }

    let limits: RigImportLimits
    /// What the plugin may name as an item's `out` (its manifest's importer.outputs).
    let outputs: Set<String>
    private(set) var items: [[String: Any]] = []
    private(set) var keys = Set<String>()
    private(set) var pages = 0
    let started: TimeInterval
    private(set) var done = false

    init(limits: RigImportLimits, outputs: Set<String>, now: TimeInterval) {
        self.limits = limits
        self.outputs = outputs
        started = now
    }

    func timedOut(_ now: TimeInterval) -> Bool { now - started >= limits.scanTimeout }

    /// One page's value (the `limit` the host asked for): the next cursor (nil: the scan is complete), or why the
    /// whole scan fails.
    mutating func page(_ value: Any?, limit: Int) -> Result<String?, Failure> {
        guard !done else { return .failure(.invalid("the scan already ended")) }
        guard let v = value as? [String: Any], let raw = v["items"] as? [Any] else {
            return .failure(.invalid("importer.scan answers {items, next?}"))
        }
        if raw.count > min(limit, limits.scanPageMax) {
            return .failure(.invalid("a page has \(raw.count) items; the host asked for at most \(limit)"))
        }
        var next: String?
        if let n = v["next"] {
            guard let s = n as? String, !(n is NSNumber), Self.validCursor(s) else {
                return .failure(.invalid("next is 1-256 printable ASCII characters"))
            }
            next = s
        }
        if next != nil && raw.isEmpty { return .failure(.invalid("a page with next has no items")) }
        pages += 1
        if pages > limits.scanPagesMax {
            return .failure(.tooLarge("more than \(limits.scanPagesMax) pages in one scan"))
        }
        if items.count + raw.count > limits.scanItemsMax {
            return .failure(.tooLarge("more than \(limits.scanItemsMax) items in one scan"))
        }
        var pageKeys = Set<String>()
        var add: [[String: Any]] = []
        for x in raw {
            guard let d = x as? [String: Any] else { return .failure(.invalid("an item is not an object")) }
            guard let k = d["key"] as? String, !(d["key"] is NSNumber), Self.validKey(k) else {
                return .failure(.invalid("an item's key is 1-64 printable ASCII characters"))
            }
            guard !keys.contains(k), pageKeys.insert(k).inserted else {
                return .failure(.invalid("the key \(k.debugDescription) is used twice in this scan"))
            }
            guard let name = d["name"] as? String, !(d["name"] is NSNumber),
                  RigPluginText.isPlain(name, min: 1, max: 128) else {
                return .failure(.invalid("item \(k.debugDescription): name is display text of 1-128 characters"))
            }
            guard let out = d["out"] as? String, outputs.contains(out) else {
                return .failure(.invalid("item \(k.debugDescription): out is one of this importer's outputs"))
            }
            guard let b = d["bytes"] as? NSNumber, !RigPluginSession.isBool(b), b.doubleValue.isFinite,
                  b.doubleValue >= 0 else {
                return .failure(.invalid("item \(k.debugDescription): bytes is a number >= 0"))
            }
            add.append(["key": k, "name": name, "out": out, "bytes": b])
        }
        keys.formUnion(pageKeys)
        items += add
        if next == nil { done = true }
        return .success(next)
    }

    /// The scan's keys, for importer.import (a key the user ticks must be one of them).
    func has(_ key: String) -> Bool { keys.contains(key) }

    static func validCursor(_ s: String) -> Bool {
        (1...256).contains(s.utf8.count) && s.utf8.allSatisfy { $0 >= 0x21 && $0 <= 0x7E }
    }

    static func validKey(_ s: String) -> Bool {
        (1...64).contains(s.utf8.count) && s.utf8.allSatisfy { $0 >= 0x21 && $0 <= 0x7E }
    }

    /// value.importer.import: {imported, failed}, whole numbers >= 0.
    static func importValue(_ v: Any?) -> (imported: Int, failed: Int)? {
        guard let d = v as? [String: Any], RigPluginSession.isInt(d["imported"]), RigPluginSession.isInt(d["failed"]),
              let i = (d["imported"] as? NSNumber)?.doubleValue, let f = (d["failed"] as? NSNumber)?.doubleValue,
              i >= 0, f >= 0, i < 1e9, f < 1e9 else { return nil }
        return (Int(i), Int(f))
    }
}

// MARK: - staging

/// Staging names and the run's budget (api.md §9.3 out.*, permissions.md `write` / `quotaGB`).
/// A grant is bound to its manifest `read` entry by index, and holds that entry's `pick`, `label` and `types` as they
/// were when the user picked (PL4 review N3, the coordinator's ruling; review N1): an upgrade that changes any of them
/// at that index, a reorder included, voids the grant, and the user picks again.
enum RigGrantRules {
    /// What a grant for `read` records of it.
    static func recorded(_ read: [String: Any]) -> [String: Any] {
        ["pick": read["pick"] as? String ?? "", "label": read["label"] as? String ?? "",
         "types": read["types"] as? [String] ?? []]
    }

    /// The grant was made for exactly this `read` entry.
    static func matches(_ grant: [String: Any], _ read: [String: Any]) -> Bool {
        let want = recorded(read)
        guard let pick = grant["pick"] as? String, let label = grant["label"] as? String,
              let types = grant["types"] as? [String] else { return false }
        return pick == want["pick"] as? String && label == want["label"] as? String
            && types == want["types"] as? [String]
    }

    /// The grants still valid against the manifest's `read` list (by index), ordered by that index, one per index
    /// (the last stored wins). welcome's `grants.read` follows this order, so handle i is the pick for the i-th entry
    /// that has one, whatever order the picks were made in (skeptic review N2: a re-pick went last).
    static func valid(_ grants: [[String: Any]], _ reads: [[String: Any]]) -> [[String: Any]] {
        var byIndex: [Int: [String: Any]] = [:]
        for g in grants {
            guard let i = g["index"] as? Int, i >= 0, i < reads.count, matches(g, reads[i]) else { continue }
            byIndex[i] = g
        }
        return byIndex.keys.sorted().map { byIndex[$0]! }
    }
}

enum RigStagingRules {
    /// outId: `^[A-Za-z0-9_-]{1,64}$` (the host names it in importer.import).
    static func validOut(_ s: String) -> Bool { RigHandleTable.validId(s) }

    /// out.begin's slug: `^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$`.
    static func validSlug(_ s: String) -> Bool {
        let u = Array(s.utf8)
        guard (1...64).contains(u.count) else { return false }
        let ok = { (c: UInt8) in (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x7A) }
        guard ok(u.first!), ok(u.last!) else { return false }
        return u.allSatisfy { ok($0) || $0 == 0x2D }
    }

    /// At most this many components in a staging path (review S1: out.write, out.mkdir and convert's dst; the commit
    /// walk stops at the same depth).
    static let maxDepth = 16

    /// relPath (api.md §4.3): `..`, `/x`, `.x`, `~x`, `a//b`, `C:x` and backslashes are all refused; and at most
    /// `maxDepth` components.
    static func validPath(_ p: String) -> Bool {
        RigPluginManifest.validRelativePath(p) && p.utf8.lazy.filter({ $0 == 0x2F }).count < maxDepth
    }

    /// "<out>:<path>" (stagedPath): the out and the path, or nil.
    static func staged(_ s: String) -> (out: String, path: String)? {
        guard let i = s.firstIndex(of: ":") else { return nil }
        let out = String(s[..<i]), path = String(s[s.index(after: i)...])
        guard validOut(out), validPath(path) else { return nil }
        return (out, path)
    }

    /// The decoded size of strict base64 from its length and padding alone (O(1): the main thread checks the budget
    /// with it; `decode` runs on io). nil when the length or the padding can't be base64's.
    static func decodedCount(_ b64: String) -> Int? {
        let u = b64.utf8
        let n = u.count
        guard n % 4 == 0 else { return nil }
        if n == 0 { return 0 }
        var pad = 0
        var i = u.index(before: u.endIndex)
        while pad < 2 && u[i] == 0x3D {
            pad += 1
            i = u.index(before: i)
        }
        return n / 4 * 3 - pad
    }

    /// out.write's b64 against `limits.chunk`, from its length and padding alone: the decoded size, `invalid` when
    /// it can't be base64, `too-large` past the chunk (skeptic review N10: chunk + 1 or + 2 bytes answered `invalid`).
    static func writeSize(_ b64: String, chunk: Int) -> Result<Int, RigImportError> {
        guard let n = decodedCount(b64) else {
            return .failure(RigImportError("invalid", "b64: base64 (a multiple of 4 characters)"))
        }
        guard n <= chunk else {
            return .failure(RigImportError("too-large", "more than limits.chunk (\(chunk)) bytes"))
        }
        return .success(n)
    }

    /// Decoded base64 of out.write: nil when it isn't strict base64 (the schema's pattern: padding only at the end,
    /// length a multiple of 4) or decodes to more than `max` bytes.
    static func decode(_ b64: String, max: Int) -> Data? {
        let n = b64.utf8.count
        guard n % 4 == 0, n / 4 * 3 <= max + 2 else { return nil }
        let ok = { (c: UInt8) -> Bool in
            (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c == 0x2B || c == 0x2F
                || c == 0x3D
        }
        guard b64.utf8.allSatisfy(ok) else { return nil }
        if let eq = b64.utf8.firstIndex(of: 0x3D) {
            let tail = b64.utf8[eq...]
            guard tail.count <= 2, tail.allSatisfy({ $0 == 0x3D }) else { return nil }
        }
        guard let d = Data(base64Encoded: b64), d.count <= max else { return nil }
        return d
    }
}

/// Two paths in one staged item that differ only in case are `invalid` (api.md §9.3 out.write; APFS would merge
/// them), and so is a file where a folder is, or the reverse. Every folder on the way is claimed too.
struct RigCaseIndex {
    private var seen: [String: (spelling: String, dir: Bool)] = [:]

    /// Claim `path` as a file (or a folder): false when it clashes with something claimed before.
    mutating func claim(_ path: String, dir: Bool) -> Bool {
        let parts = path.split(separator: "/").map(String.init)
        var acc: [String] = []
        var claims: [(String, String, Bool)] = []
        for (i, p) in parts.enumerated() {
            acc.append(p)
            let spelling = acc.joined(separator: "/")
            let isDir = i < parts.count - 1 || dir
            let key = spelling.lowercased()
            if let s = seen[key] {
                if s.spelling != spelling || s.dir != isDir { return false }
            } else {
                claims.append((key, spelling, isDir))
            }
        }
        for (k, s, d) in claims { seen[k] = (s, d) }
        return true
    }

    /// Forget a file (it was renamed away or deleted).
    mutating func release(_ path: String) { seen[path.lowercased()] = nil }

    mutating func releaseTree(_ prefix: String) {
        let p = prefix.lowercased()
        seen = seen.filter { $0.key != p && !$0.key.hasPrefix(p + "/") }
    }
}

/// The run's budget (api.md §9.3: "Over quotaGB or Rig's free-disk floor (25 GB), or over 2000 files in one run:
/// too-large, the run aborts"). Bytes are what staging holds now plus what this run installed; files are every file
/// the run created.
struct RigRunBudget {
    let quotaBytes: Int64
    let filesMax: Int
    let floor: Int64
    private(set) var staged: [String: Int64] = [:]
    private(set) var installedBytes: Int64 = 0
    private(set) var files = 0
    private var created = Set<String>()

    init(quotaGB: Double, filesMax: Int, floor: Int64) {
        quotaBytes = Int64(max(0, min(60, quotaGB)) * 1_073_741_824)
        self.filesMax = filesMax
        self.floor = floor
    }

    /// Conversions running: id → the most bytes each may still write (skeptic review S3: kept apart from `staged`,
    /// so an out.write to the same path can't shrink one). They count toward the quota and the floor.
    private(set) var reserved: [String: Int64] = [:]
    /// out.write calls queued on io: id → bytes not on the disk yet. They count toward the floor only (their bytes
    /// are already in `staged` for the quota).
    private(set) var inFlight: [String: Int64] = [:]

    var bytes: Int64 { staged.values.reduce(0, +) + installedBytes + reserved.values.reduce(0, +) }
    /// Bytes promised and not yet written: what a fresh free-space figure doesn't show yet (skeptic review S2).
    var unwritten: Int64 { reserved.values.reduce(0, +) + inFlight.values.reduce(0, +) }

    /// May `key` (an "<out>/<slug>/<path>" staging key) grow to `size` bytes, with `free` bytes free on the disk?
    /// nil = yes; else the `too-large` reason.
    /// `free` nil (not known yet) refuses any growth (review N6: the floor was skipped until the first figure came).
    /// `free` is read just before the call (skeptic review S2: a figure from the run's start let conversions take the
    /// disk below the floor), and what other conversions and writes have promised comes off it.
    func check(_ key: String, size: Int64, free: Int64?) -> String? {
        if !created.contains(key) && files + 1 > filesMax { return "more than \(filesMax) files in one run" }
        return room(size - (staged[key] ?? 0), free: free)
    }

    /// `grow` more bytes within the quota and above the floor: nil, or the `too-large` reason.
    func room(_ grow: Int64, free: Int64?) -> String? {
        if bytes + grow > quotaBytes { return "over this importer's quota of \(quotaBytes / 1_073_741_824) GB" }
        if grow > 0 {
            guard let free else { return "the free disk space is not known" }
            if free - unwritten - grow < floor { return "less than \(floor >> 30) GB would be left on the disk" }
        }
        return nil
    }

    /// A conversion's output: up to `size` bytes held under `id` until `release` (nil), or the `too-large` reason.
    mutating func reserve(_ id: String, size: Int64, free: Int64?) -> String? {
        if let why = room(size, free: free) { return why }
        reserved[id] = size
        return nil
    }

    mutating func release(_ id: String) { reserved[id] = nil }

    /// An out.write's bytes queued for the disk (floor only), until `landed`.
    mutating func writing(_ id: String, bytes: Int64) { inFlight[id] = bytes }
    mutating func landed(_ id: String) { inFlight[id] = nil }

    /// A finished conversion's output in place of what `key` held, checked against the quota once more (skeptic
    /// review S3: it was set without a check). Its bytes are on the disk already, so the floor isn't asked again.
    /// nil (set), or the `too-large` reason (and nothing changes).
    mutating func settle(_ key: String, size: Int64) -> String? {
        let grow = size - (staged[key] ?? 0)
        if grow > 0 && bytes + grow > quotaBytes {
            return "over this importer's quota of \(quotaBytes / 1_073_741_824) GB"
        }
        set(key, size: size)
        return nil
    }

    /// out.mkdir counts toward the files cap (review N6): each folder of `path` under the item `prefix` that is new
    /// is one entry. nil, or the `too-large` reason (and then nothing more is claimed).
    mutating func claimFolders(_ prefix: String, _ path: String) -> String? {
        var acc = prefix
        for c in path.split(separator: "/") {
            acc += "/" + c
            let key = acc + "/"
            if created.contains(key) { continue }
            if let why = check(key, size: 0, free: nil) { return why }
            set(key, size: 0)
        }
        return nil
    }

    /// An install onto another volume copies its bytes there: the floor holds on that volume too (review N6). nil, or
    /// the `too-large` reason.
    static func destinationRoom(sameVolume: Bool, free: Int64?, need: Int64, floor: Int64) -> String? {
        if sameVolume { return nil }
        guard let free else { return "the free space on the destination disk is not known" }
        return free - need < floor ? "less than \(floor >> 30) GB would be left on the destination disk" : nil
    }

    mutating func set(_ key: String, size: Int64) {
        if created.insert(key).inserted { files += 1 }
        staged[key] = size
    }

    mutating func remove(prefix: String) {
        for k in staged.keys where k == prefix || k.hasPrefix(prefix + "/") { staged[k] = nil }
    }

    /// out.commit starts: the item's staged bytes count as installed from now, so the area closing (its
    /// importer.import answered) before the commit lands can't drop them from the quota (found with skeptic review
    /// N8). What it took; `refund` gives back what didn't go in.
    mutating func committing(prefix: String) -> Int64 {
        var n: Int64 = 0
        for (k, v) in staged where k.hasPrefix(prefix + "/") {
            n += v
            staged[k] = nil
        }
        installedBytes += n
        return n
    }

    mutating func refund(_ n: Int64) { installedBytes -= max(0, min(n, installedBytes)) }
}

// MARK: - commit

/// One staged file or folder as the file layer found it (walked with lstat; never followed).
struct RigStagedEntry: Equatable {
    enum Kind: Equatable { case file, folder, other }
    let path: String
    let kind: Kind
    let bytes: Int64
    /// The first bytes of a file (RigAudioSniff), at most 4 KiB.
    let head: Data
}

/// What out.commit may install (api.md §9.3; permissions.md `write`). The extension lists are the app's own scans'
/// (server.js USER_SAMPLE_EXTS, PAD_EXTS; rig_hostkit mirrors them); the patches caps are server.js USER_PATCH_*.
/// These run before anything moves; the app's own scanner then checks the installed shape again (RigPluginImports).
enum RigCommitRules {
    struct Refusal: Error, Equatable {
        let code: String
        let reason: String
        static func invalid(_ r: String) -> Refusal { Refusal(code: "invalid", reason: r) }
    }

    /// What to install: these staged files (relative paths), and for samples the manifest.json Rig writes.
    struct Plan: Equatable {
        let files: [String]
        let manifest: Data?
    }

    static let sampleExts: Set<String> = ["mp3", "wav", "m4a", "aac", "caf", "aif", "aiff", "flac", "ogg", "oga",
                                          "opus", "webm"]
    static let padExts: Set<String> = ["mp3", "wav", "m4a", "ogg", "flac", "aiff", "aif"]
    static let padsMaxDepth = 4
    static let padsMaxFiles = 2000
    static let patchFileMax: Int64 = 1 << 20
    static let patchFilesMax = 200
    static let patchTotalMax: Int64 = 8 << 20
    static let patchSongsPerFile = 100
    static let packJsonMax: Int64 = 64 << 10

    static func ext(_ path: String) -> String {
        let name = path.split(separator: "/").last.map(String.init) ?? path
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return "" }
        return String(name[name.index(after: dot)...]).lowercased()
    }

    /// The plan for one item, or why it is refused. `entries` is the walk of the item after `raw/` was deleted;
    /// `read` reads a whole small staged file (pack.json, songs) for the patches checks.
    static func plan(kind: String, entries: [RigStagedEntry], manifest: Any?, limits: RigImportLimits,
                     read: (String) -> Data?) -> Result<Plan, Refusal> {
        for e in entries {
            if e.kind == .other { return .failure(.invalid("\(e.path) is not a plain file or folder (a link?)")) }
            if !RigStagingRules.validPath(e.path) {
                return .failure(.invalid("\(e.path.debugDescription) is not a staging path"))
            }
        }
        let files = entries.filter { $0.kind == .file }
        switch kind {
        case "samples": return samples(files, manifest, limits)
        case "pads": return pads(files)
        case "patches": return patches(files, read)
        default: return .failure(.invalid("unknown kind \(kind)"))
        }
    }

    private static func sniffAll(_ files: [RigStagedEntry]) -> Refusal? {
        for f in files where !RigAudioSniff.matches(ext: ext(f.path), head: f.head, size: f.bytes) {
            return .invalid("\(f.path) is not a .\(ext(f.path)) file")
        }
        return nil
    }

    // MARK: samples

    static func samples(_ files: [RigStagedEntry], _ manifest: Any?, _ limits: RigImportLimits)
        -> Result<Plan, Refusal> {
        guard let m = manifest else { return .failure(.invalid("a samples commit needs its manifest")) }
        let named: [String]
        let json: Data
        switch samplesManifest(m, limits) {
        case .failure(let r): return .failure(r)
        case .success(let v): (named, json) = v
        }
        // manifest.json is Rig's (written from the argument): a staged one is replaced, never installed
        let staged = files.filter { $0.path != "manifest.json" }
        let have = Dictionary(staged.map { ($0.path, $0) }, uniquingKeysWith: { a, _ in a })
        let want = Set(named)
        for p in named.sorted() where have[p] == nil {
            return .failure(.invalid("the manifest names \(p), which is not staged in this item"))
        }
        for f in staged where !want.contains(f.path) {
            return .failure(.invalid("\(f.path) is not named by the manifest"))
        }
        for f in staged where !sampleExts.contains(ext(f.path)) {
            return .failure(.invalid("\(f.path): .\(ext(f.path)) is not a My Samples audio type"))
        }
        if let r = sniffAll(staged) { return .failure(r) }
        if staged.isEmpty { return .failure(.invalid("a samples item has no audio")) }
        return .success(Plan(files: staged.map { $0.path }.sorted(), manifest: json))
    }

    static let noteName = #"[A-G][#b]?-?[0-9]"#
    static let safeExt = #"[A-Za-z0-9]{1,5}"#
    static let instrumentId = #"[A-Za-z0-9][A-Za-z0-9._-]{0,127}"#

    /// A My Samples manifest from a plugin (api.md §9.3, PL1 round 2 R2-N6): `{instruments: [...]}`, every path it
    /// names (an instrument's or a layer's folder, each `files` value, each `<dir>/<note>.<ext>` the engine builds from
    /// `notes`; rig_core samples/manifest.cpp normalizeManifest) a staging path inside the item. Returns the files it
    /// names and the JSON Rig writes.
    /// The keys the engine (sampler.js normalizeManifest) and rig_hostkit read; nothing else is passed on (review N9).
    static let instrumentKeys: Set<String> = ["id", "name", "category", "group", "ext", "format", "dir", "notes",
                                              "layers", "release", "gainTrim", "undampedFrom", "maxSec",
                                              "maxMonoLossDb", "widthDefault", "license", "attribution"]
    static let layerKeys: Set<String> = ["vel", "velocity", "dir", "files", "notes", "ext"]

    /// The other keys' values: display text, a finite number (or null), a number / null / false, a velocity pair.
    private static func checkExtras(_ o: [String: Any], _ w: String) -> Refusal? {
        let plain = { (v: Any, max: Int) -> Bool in
            !(v is NSNumber) && (v as? String).map { RigPluginText.isPlain($0, min: 1, max: max) } == true
        }
        let number = { (v: Any) -> Bool in
            v is NSNull || ((v as? NSNumber).map { !RigPluginSession.isBool($0) && $0.doubleValue.isFinite } == true)
        }
        for (k, v) in o {
            switch k {
            case "group":
                if !plain(v, 200) { return .invalid("\(w): group is display text of 1-200 characters") }
            case "license", "attribution":
                if !plain(v, 1000) { return .invalid("\(w): \(k) is display text of 1-1000 characters") }
            case "release", "gainTrim", "maxMonoLossDb", "widthDefault":
                if !number(v) { return .invalid("\(w): \(k) is a number") }
            case "undampedFrom", "maxSec":
                if !number(v) && !((v as? NSNumber).map { RigPluginSession.isBool($0) && !$0.boolValue } == true) {
                    return .invalid("\(w): \(k) is a number, null or false")
                }
            case "vel", "velocity":
                guard let a = v as? [Any], a.count == 2, a.allSatisfy({ x in
                    RigPluginSession.isInt(x) && (0...127).contains((x as? NSNumber)?.intValue ?? -1)
                }) else { return .invalid("\(w): \(k) is [low, high], 0-127") }
            default:
                break
            }
        }
        return nil
    }

    private static func noteList(_ v: Any?) -> [String]? {
        guard let notes = v as? [Any], (1...128).contains(notes.count) else { return nil }
        var out: [String] = []
        for n in notes {
            if !(n is NSNumber), let s = n as? String, RigPluginManifest.matches(s, noteName) {
                out.append(s)
            } else if RigPluginSession.isInt(n), let v = (n as? NSNumber)?.intValue, (0...127).contains(v) {
                out.append(String(v))
            } else {
                return nil
            }
        }
        return out
    }

    static func samplesManifest(_ m: Any, _ limits: RigImportLimits) -> Result<([String], Data), Refusal> {
        guard let top = m as? [String: Any], let list = top["instruments"] as? [Any] else {
            return .failure(.invalid("the manifest is {instruments: [...]}"))
        }
        guard top.count == 1 else { return .failure(.invalid("the manifest has instruments and nothing else")) }
        guard (1...limits.manifestInstrumentsMax).contains(list.count) else {
            return .failure(.invalid("the manifest has 1 to \(limits.manifestInstrumentsMax) instruments"))
        }
        guard JSONSerialization.isValidJSONObject(top),
              let json = try? JSONSerialization.data(withJSONObject: top, options: [.sortedKeys]),
              json.count <= limits.manifestMaxBytes else {
            return .failure(.invalid("the manifest is at most \(limits.manifestMaxBytes >> 20) MiB of JSON"))
        }
        var files: [String] = []
        var ids = Set<String>()
        let str = { (v: Any?) -> String? in (v is NSNumber) ? nil : v as? String }
        for (i, x) in list.enumerated() {
            let w = "instrument \(i + 1)"
            guard let inst = x as? [String: Any] else { return .failure(.invalid("\(w) is not an object")) }
            if let k = inst.keys.sorted().first(where: { !instrumentKeys.contains($0) }) {
                return .failure(.invalid("\(w): \(k.debugDescription) is not a My Samples instrument key"))
            }
            if let r = checkExtras(inst, w) { return .failure(r) }
            if let n = inst["notes"], noteList(n) == nil {
                return .failure(.invalid("\(w): notes is a list of 1 to 128 notes"))
            }
            guard let id = str(inst["id"]), RigPluginManifest.matches(id, instrumentId) else {
                return .failure(.invalid("\(w): id is 1-128 of A-Z a-z 0-9 . _ - (starting with a letter or digit)"))
            }
            guard ids.insert(id).inserted else { return .failure(.invalid("\(w): id \(id) is used twice")) }
            for k in ["name", "category"] where inst[k] != nil {
                guard let s = str(inst[k]), RigPluginText.isPlain(s, min: 1, max: 200) else {
                    return .failure(.invalid("\(w): \(k) is display text of 1-200 characters"))
                }
            }
            // ext wins over format, and mp3 is the default (manifest.cpp)
            var ext = "mp3"
            for k in ["format", "ext"] where inst[k] != nil {
                guard let e = str(inst[k]), RigPluginManifest.matches(e, safeExt), sampleExts.contains(e.lowercased())
                else { return .failure(.invalid("\(w): \(k) is a My Samples audio extension such as \"m4a\"")) }
                ext = e
            }
            var instDir: String? = nil
            if let d = inst["dir"], !(d is NSNull) {
                guard let s = str(d), RigStagingRules.validPath(s) else {
                    return .failure(.invalid("\(w): dir is a staging path inside the item"))
                }
                instDir = s
            }
            let instNotes = inst["notes"]
            guard let layers = inst["layers"] as? [Any], (1...32).contains(layers.count) else {
                return .failure(.invalid("\(w): layers is a list of 1 to 32"))
            }
            for (j, y) in layers.enumerated() {
                let lw = "\(w) layer \(j + 1)"
                guard let L = y as? [String: Any] else { return .failure(.invalid("\(lw) is not an object")) }
                if let k = L.keys.sorted().first(where: { !layerKeys.contains($0) }) {
                    return .failure(.invalid("\(lw): \(k.debugDescription) is not a My Samples layer key"))
                }
                if let r = checkExtras(L, lw) { return .failure(r) }
                if let n = L["notes"], noteList(n) == nil {
                    return .failure(.invalid("\(lw): notes is a list of 1 to 128 notes"))
                }
                if let fm = L["files"], !(fm is NSNull) {
                    guard let map = fm as? [String: Any], (1...128).contains(map.count) else {
                        return .failure(.invalid("\(lw): files maps 1 to 128 note names to files"))
                    }
                    for (note, v) in map {
                        guard RigPluginManifest.matches(note, noteName) else {
                            return .failure(.invalid("\(lw): \(note.debugDescription) is not a note name"))
                        }
                        guard let p = str(v), RigStagingRules.validPath(p) else {
                            return .failure(.invalid("\(lw): files[\(note)] is a staging path inside the item"))
                        }
                        files.append(p)
                    }
                    continue
                }
                var dir: String
                if let d = L["dir"], !(d is NSNull) {
                    guard let s = str(d), RigStagingRules.validPath(s) else {
                        return .failure(.invalid("\(lw): dir is a staging path inside the item"))
                    }
                    dir = s
                } else {
                    // the engine falls back to the instrument's dir, then its id: a path either way
                    dir = instDir ?? id
                    guard RigStagingRules.validPath(dir) else {
                        return .failure(.invalid("\(lw): its folder (the id \(id)) is not a staging path"))
                    }
                }
                var lext = ext
                if let e = L["ext"], !(e is NSNull) {
                    guard let s = str(e), RigPluginManifest.matches(s, safeExt), sampleExts.contains(s.lowercased())
                    else { return .failure(.invalid("\(lw): ext is a My Samples audio extension")) }
                    if !s.isEmpty { lext = s }
                }
                guard let notes = noteList(L["notes"] ?? instNotes) else {
                    return .failure(.invalid("\(lw): notes is a list of 1 to 128 notes (C4, Db4 or 0-127), or "
                                             + "files is given"))
                }
                for name in notes {
                    let p = "\(dir)/\(name).\(lext)"
                    guard RigStagingRules.validPath(p) else {
                        return .failure(.invalid("\(lw): \(p.debugDescription) is not a staging path"))
                    }
                    files.append(p)
                }
            }
        }
        let unique = Array(Set(files))
        if unique.count > limits.itemFilesMax {
            return .failure(.invalid("the manifest names more than \(limits.itemFilesMax) files"))
        }
        return .success((unique.sorted(), json))
    }

    // MARK: pads

    static func pads(_ files: [RigStagedEntry]) -> Result<Plan, Refusal> {
        if files.isEmpty { return .failure(.invalid("a pads item has no audio")) }
        if files.count > padsMaxFiles { return .failure(.invalid("more than \(padsMaxFiles) pads in one item")) }
        for f in files {
            if f.path.split(separator: "/").count - 1 > padsMaxDepth {
                return .failure(.invalid("\(f.path) is more than \(padsMaxDepth) folders deep"))
            }
            if !padExts.contains(ext(f.path)) {
                return .failure(.invalid("\(f.path): .\(ext(f.path)) is not a My Pads audio type"))
            }
        }
        if let r = sniffAll(files) { return .failure(r) }
        return .success(Plan(files: files.map { $0.path }.sorted(), manifest: nil))
    }

    // MARK: patches

    static func patches(_ files: [RigStagedEntry], _ read: (String) -> Data?) -> Result<Plan, Refusal> {
        var songs: [RigStagedEntry] = []
        var total: Int64 = 0
        for f in files {
            let parts = f.path.split(separator: "/").map(String.init)
            if parts == ["pack.json"] {
                guard f.bytes <= packJsonMax, let d = read(f.path), Int64(d.count) <= packJsonMax,
                      let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else {
                    return .failure(.invalid("pack.json is a JSON object of at most 64 KiB"))
                }
                for (k, v) in o {
                    switch k {
                    case "mode":
                        guard let s = v as? String, s == "auto" || s == "bank" else {
                            return .failure(.invalid("pack.json mode is \"auto\" or \"bank\""))
                        }
                    case "name":
                        guard let s = v as? String, !(v is NSNumber), RigPluginText.isPlain(s, min: 1, max: 200) else {
                            return .failure(.invalid("pack.json name is display text"))
                        }
                    default:
                        return .failure(.invalid("pack.json has only mode and name"))
                    }
                }
                continue
            }
            guard parts.count == 2, parts[0] == "songs", ext(f.path) == "json" else {
                return .failure(.invalid("\(f.path): a patches item holds songs/*.json and pack.json only"))
            }
            guard f.bytes <= patchFileMax else { return .failure(.invalid("\(f.path) is over 1 MiB")) }
            total += f.bytes
            songs.append(f)
        }
        if songs.isEmpty { return .failure(.invalid("a patches item has no songs/*.json")) }
        if songs.count > patchFilesMax { return .failure(.invalid("more than \(patchFilesMax) song files")) }
        if total > patchTotalMax { return .failure(.invalid("the song files are over 8 MiB in all")) }
        for s in songs {
            guard let d = read(s.path), let j = try? JSONSerialization.jsonObject(with: d) else {
                return .failure(.invalid("\(s.path) is not JSON"))
            }
            if let a = j as? [Any] {
                guard (1...patchSongsPerFile).contains(a.count), a.allSatisfy({ $0 is [String: Any] }) else {
                    return .failure(.invalid("\(s.path): 1 to \(patchSongsPerFile) songs"))
                }
            } else if !(j is [String: Any]) {
                return .failure(.invalid("\(s.path) is a song export (an object) or a list of them"))
            }
        }
        return .success(Plan(files: files.map { $0.path }.sorted(), manifest: nil))
    }
}

// MARK: - audio sniffing

/// "Each must exist and be a conversion output or parse as its type" (api.md §9.3): the head of the file matches its
/// extension's container. WAV and AIFF are walked to their format chunk; the rest check their signature. This is a
/// header check, not a decode (LANE.md "Unverified").
enum RigAudioSniff {
    static func matches(ext: String, head: Data, size: Int64) -> Bool {
        let b = [UInt8](head.prefix(4096))
        func at(_ o: Int, _ s: String) -> Bool {
            let u = Array(s.utf8)
            return b.count >= o + u.count && Array(b[o..<(o + u.count)]) == u
        }
        func le32(_ o: Int) -> Int { Int(b[o]) | Int(b[o + 1]) << 8 | Int(b[o + 2]) << 16 | Int(b[o + 3]) << 24 }
        func be32(_ o: Int) -> Int { Int(b[o]) << 24 | Int(b[o + 1]) << 16 | Int(b[o + 2]) << 8 | Int(b[o + 3]) }
        func le16(_ o: Int) -> Int { Int(b[o]) | Int(b[o + 1]) << 8 }
        guard size >= 12, b.count >= 12 else { return false }
        switch ext {
        case "wav":
            guard at(0, "RIFF") || at(0, "RF64"), at(8, "WAVE") else { return false }
            var o = 12
            while o + 8 <= b.count {
                let n = le32(o + 4)
                if at(o, "fmt ") {
                    guard n >= 16, o + 24 <= b.count else { return false }
                    let tag = le16(o + 8), ch = le16(o + 10), rate = le32(o + 12), bits = le16(o + 22)
                    return [1, 3, 0xFFFE].contains(tag) && (1...8).contains(ch) && (8000...384_000).contains(rate)
                        && [8, 16, 24, 32, 64].contains(bits)
                }
                o += 8 + n + (n & 1)
            }
            return false
        case "aif", "aiff":
            guard at(0, "FORM"), at(8, "AIFF") || at(8, "AIFC") else { return false }
            var o = 12
            while o + 8 <= b.count {
                let n = be32(o + 4)
                if at(o, "COMM") {
                    guard n >= 18, o + 16 <= b.count else { return false }
                    let ch = Int(b[o + 8]) << 8 | Int(b[o + 9]), bits = Int(b[o + 14]) << 8 | Int(b[o + 15])
                    return (1...8).contains(ch) && (1...64).contains(bits)
                }
                o += 8 + n + (n & 1)
            }
            return false
        case "caf": return at(0, "caff")
        case "m4a": return at(4, "ftyp")
        case "aac": return at(4, "ftyp") || (b[0] == 0xFF && (b[1] & 0xF6) == 0xF0)
        case "mp3": return at(0, "ID3") || (b[0] == 0xFF && (b[1] & 0xE0) == 0xE0)
        case "flac": return at(0, "fLaC")
        case "ogg", "oga", "opus": return at(0, "OggS")
        case "webm": return b[0] == 0x1A && b[1] == 0x45 && b[2] == 0xDF && b[3] == 0xA3
        default: return false
        }
    }
}
#endif
