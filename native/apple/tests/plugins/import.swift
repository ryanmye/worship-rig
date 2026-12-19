// Lane PL3: unit tests for the importer kind's pure Swift (RigPluginImportPolicy.swift, RigPluginImportFS.swift),
// built with main.swift by tools/plugins/swift-unit.sh. The heart is `scopeVectors`: a table of fs, out and commit
// attempts a plugin might make, each of which must be refused (traversal, links, foreign and forged handles and
// cursors, paths where a handle goes, oversize, quarantine cases). main.swift calls testImport(scratch).
import Foundation

/// One attempt that must be refused: its name, and what happened (nil = refused, as it must be; else what got
/// through). Each runs at once, in order: later vectors change the tree earlier ones looked at.
struct ScopeVector {
    let name: String
    let leaked: String?
}

var scopeTable: [ScopeVector] = []

func vector(_ name: String, _ run: () -> String?) { scopeTable.append(ScopeVector(name: name, leaked: run())) }

// MARK: a scratch tree

final class Tree {
    let root: URL
    let fm = FileManager.default

    init(_ scratch: String, _ name: String) {
        root = URL(fileURLWithPath: scratch).appendingPathComponent("pl3-\(name)-\(UUID().uuidString.prefix(8))")
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)
    }

    @discardableResult
    func file(_ rel: String, _ data: Data = Data("x".utf8)) -> URL {
        let u = root.appendingPathComponent(rel)
        try? fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: u)
        return u
    }

    func dir(_ rel: String) {
        try? fm.createDirectory(at: root.appendingPathComponent(rel), withIntermediateDirectories: true)
    }

    func link(_ rel: String, to target: String) {
        let u = root.appendingPathComponent(rel)
        try? fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? fm.removeItem(at: u)
        try? fm.createSymbolicLink(atPath: u.path, withDestinationPath: target)
    }

    func path(_ rel: String) -> String { root.appendingPathComponent(rel).path }

    func fd(_ rel: String = "") -> Int32 {
        open(rel.isEmpty ? root.path : path(rel), O_RDONLY | O_DIRECTORY | O_CLOEXEC)
    }

    func names(_ rel: String = "") -> [String] { ((try? fm.contentsOfDirectory(atPath: path(rel))) ?? []).sorted() }

    func remove() { try? fm.removeItem(at: root) }
}

/// A tiny 16-bit mono WAV (generated: never real samples).
func wav(_ frames: Int = 480, rate: Int = 48000) -> Data {
    var d = Data()
    func u32(_ v: Int) { var x = UInt32(v).littleEndian; d.append(Data(bytes: &x, count: 4)) }
    func u16(_ v: Int) { var x = UInt16(v).littleEndian; d.append(Data(bytes: &x, count: 2)) }
    d.append(Data("RIFF".utf8)); u32(36 + frames * 2); d.append(Data("WAVEfmt ".utf8))
    u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
    d.append(Data("data".utf8)); u32(frames * 2)
    for i in 0..<frames { u16(Int(Int16(sin(Double(i) * 0.06) * 8000)) & 0xFFFF) }
    return d
}

func fdKind(_ fd: Int32) -> String {
    if fd < 0 { return "refused" }
    close(fd)
    return "opened"
}

// MARK: handles, cursors, pages

func testHandles() {
    var t = RigHandleTable(max: 3)
    let e = RigHandleTable.Entry(root: 0, path: ["a"], kind: .file, name: "a")
    let h = t.add(e)!
    expect(RigHandleTable.validId(h) && h.count == 22, "a handle is 22 handleId characters: \(h)")
    expect(t.add(e) == h, "the same entry keeps its handle")
    expect(t.add(.init(root: 1, path: ["a"], kind: .file, name: "a")) != h, "another root's entry is another handle")
    _ = t.add(.init(root: 0, path: ["b"], kind: .file, name: "b"))
    expect(t.add(.init(root: 0, path: ["c"], kind: .file, name: "c")) == nil, "a full table refuses")
    var hs = Set<String>()
    var big = RigHandleTable(max: 10_000)
    for i in 0..<2000 { hs.insert(big.add(.init(root: 0, path: ["\(i)"], kind: .file, name: "\(i)"))!) }
    expect(hs.count == 2000, "2000 entries, 2000 distinct handles")
    for c in ["", ".", "..", "a/b", "a\u{0}b", String(repeating: "x", count: 256)] {
        expect(!RigHandleTable.validComponent(c), "component \(c.debugDescription) refused")
    }
}

func testCursors() {
    var c = RigCursorTable(max: 3, ttl: 10)
    let a = c.make(.init(handle: "H1", listing: 1, offset: 100), now: 0)
    expect(a.utf8.count == 32 && RigScanTracker.validCursor(a), "a cursor is 32 printable characters")
    expect(c.take(a, handle: "H1", now: 1) == .success(.init(handle: "H1", listing: 1, offset: 100)), "replay ok")
    expect(c.take(a, handle: "H1", now: 2) == .success(.init(handle: "H1", listing: 1, offset: 100)), "replay again")
    // three in a row: the oldest goes
    _ = c.make(.init(handle: "H1", listing: 1, offset: 200), now: 3)
    _ = c.make(.init(handle: "H1", listing: 1, offset: 300), now: 3)
    let d = c.make(.init(handle: "H1", listing: 2, offset: 0), now: 3)
    expect(c.take(a, handle: "H1", now: 3) == .failure(.unknown), "evicted past max")
    expect(c.take(d, handle: "H1", now: 13) == .failure(.expired), "expired after ttl unused")
    expect(c.count == 0, "expired cursors are gone: \(c.count)")
}

/// Mutation testing (LANE.md) found these two guards with no test of their own.
func testInsideAndDecode() {
    // a candidate outside the root that shares its first characters is never "inside" (without the prefix check,
    // "/usr/bin/true" against "/usr/lib" came back as ["true"])
    expect(RigImportFS.inside("/usr/lib", "/usr/bin/true") == nil, "inside: another folder's file")
    expect(RigImportFS.inside("/usr/bi", "/usr/bin/true") == nil, "inside: a sibling sharing a prefix")
    expect(RigImportFS.inside("/usr", "/usr/bin/true") == ["bin", "true"], "inside: a file inside")
    // limits.chunk is 1 MiB = 3k + 1 bytes, so 1 MiB + 1 bytes is 4 * ceil(...) characters that pass the length
    // check: only the decoded size refuses it
    let max = 1 << 20
    let over = Data(count: max + 1).base64EncodedString()
    expect(RigStagingRules.decode(over, max: max) == nil, "decode: limits.chunk + 1 bytes")
    expect(RigStagingRules.decode(Data(count: max).base64EncodedString(), max: max)?.count == max, "decode: a chunk")
}

func testRange() {
    let r = { (h: String?, size: Int64) in RigByteRange.parse(h, size: size, cap: 100) }
    expect(r(nil, 50) == .init(status: 200, first: 0, last: 49), "no range, small: 200")
    expect(r(nil, 0) == .init(status: 200, first: 0, last: -1) && r(nil, 0).length == 0, "empty file: 200 empty")
    expect(r(nil, 101).status == 413, "no range, over the cap: 413")
    expect(r("bytes=10-19", 50) == .init(status: 206, first: 10, last: 19), "a range")
    expect(r("bytes=10-", 50) == .init(status: 206, first: 10, last: 49), "open range")
    expect(r("bytes=-5", 50) == .init(status: 206, first: 45, last: 49), "suffix")
    expect(r("bytes=-500", 50) == .init(status: 206, first: 0, last: 49), "suffix longer than the file")
    expect(r("bytes=0-10000", 5000) == .init(status: 206, first: 0, last: 99), "clipped to the cap")
    expect(r("bytes=40-1000", 50) == .init(status: 206, first: 40, last: 49), "end clipped to the file")
    for bad in ["bytes=50-60", "bytes=5-1", "bytes=a-b", "bytes=0-1,3-4", "items=0-1", "bytes=-0", "bytes=-",
                "bytes=99999999999999999999-", "bytes= 1 - x"] {
        expect(r(bad, 50).status == 416, "\(bad): 416")
    }
}

func testStreamGate() {
    var g = RigStreamGate<Int>(perPlugin: 4, waiting: 4, total: 6, rate: 1000, burst: 1000)
    var admits: [RigStreamGate<Int>.Admit] = []
    for k in 0..<10 { admits.append(g.admit("a", k, now: 0)) }
    expect(admits == [.run, .run, .run, .run, .wait, .wait, .wait, .wait, .busy, .busy], "4 run, 4 wait: \(admits)")
    expect(g.admit("b", 100, now: 0) == .run && g.admit("b", 101, now: 0) == .run, "b runs 2 (total 6)")
    expect(g.admit("b", 102, now: 0) == .wait, "b waits: the total is full")
    expect(g.stop(5), "a waiting stream stopped is dropped unread")
    expect(!g.stop(0) && !g.going(0), "a running one stopped is marked")
    let next = g.finish("a", 0)
    expect(next.count == 1 && next[0].key == 4, "a slot frees: the oldest waiting of a: \(next)")
    expect(g.finish("a", 0).isEmpty, "finishing twice does nothing")
    expect(g.drop("b").count == 1, "the run's end drops b's waiting one")
    var slow = RigStreamGate<Int>(perPlugin: 4, waiting: 4, total: 8, rate: 1, burst: 2)
    expect(slow.admit("a", 1, now: 0) == .run && slow.admit("a", 2, now: 0) == .run, "burst")
    expect(slow.admit("a", 3, now: 0) == .busy, "over the request bucket: busy (503)")
}

func testListPage() {
    let entries = (0..<3000).map { RigListEntry(name: String(repeating: "n", count: 40) + "\($0)", kind: .file,
                                                bytes: 1, path: ["\($0)"]) }
    var t = RigHandleTable(max: 10_000)
    guard case .success(let p) = RigListPage.build(entries[0...], limit: 1000, maxBytes: 60 * 1024, handleFor: {
        t.add(.init(root: 0, path: $0.path, kind: $0.kind, name: $0.name))
    }) else { return expect(false, "page") }
    let value: [String: Any] = ["entries": p.items, "next": String(repeating: "x", count: 32)]
    let size = (try? JSONSerialization.data(withJSONObject: ["v": 1, "t": "result", "id": "c1", "ok": true,
                                                             "value": value]))?.count ?? 0
    expect(p.used < 1000 && p.used > 100 && size < 64 * 1024, "a page shrinks to fit 64 KiB: \(p.used), \(size) B")
    var full = RigHandleTable(max: 5)
    if case .failure(let e) = RigListPage.build(entries[0...], limit: 10, maxBytes: 60 * 1024, handleFor: {
        full.add(.init(root: 0, path: $0.path, kind: $0.kind, name: $0.name))
    }) { expect(e.code == "too-large", "full handle table: too-large") } else { expect(false, "full handle table") }
}

// MARK: scan paging

func scanPage(_ items: [[String: Any]], next: String? = nil) -> [String: Any] {
    var v: [String: Any] = ["items": items]
    if let next { v["next"] = next }
    return v
}

func scanItem(_ k: String, name: String = "Felt Piano", out: String = "samples", bytes: Any = 1000) -> [String: Any] {
    ["key": k, "name": name, "out": out, "bytes": bytes]
}

func testScan() {
    let L = RigImportLimits()
    func tracker() -> RigScanTracker { RigScanTracker(limits: L, outputs: ["samples", "pads"], now: 0) }
    var t = tracker()
    expect(t.page(scanPage([scanItem("a"), scanItem("b", out: "pads")], next: "p2"), limit: 100) == .success("p2"),
           "page 1")
    expect(t.page(scanPage([scanItem("c")]), limit: 100) == .success(nil) && t.items.count == 3 && t.done, "page 2")
    expect(t.page(scanPage([scanItem("d")]), limit: 100) == .failure(.invalid("the scan already ended")), "after end")
    // the whole-scan caps (api.md §9.3, PL1 R2-S1)
    var many = tracker()
    var r: Result<String?, RigScanTracker.Failure> = .success(nil)
    for p in 0..<41 {
        r = many.page(scanPage([scanItem("k\(p)")], next: "n"), limit: 100)
        if case .failure = r { break }
    }
    expect(r.failureCode == "too-large" && many.pages == 41, "41 pages: too-large at the 41st (\(many.pages))")
    var items = tracker()
    for p in 0..<20 { _ = items.page(scanPage((0..<100).map { scanItem("p\(p)i\($0)") }, next: "n"), limit: 100) }
    expect(items.items.count == 2000, "2000 items in 20 pages")
    expect(items.page(scanPage([scanItem("one-more")]), limit: 100).failureCode == "too-large", "item 2001: too-large")
    let bad: [(String, [String: Any], Int)] = [
        ("repeated key in a page", scanPage([scanItem("a"), scanItem("a")]), 100),
        ("next with no items", scanPage([], next: "x"), 100),
        ("more than limit", scanPage([scanItem("a"), scanItem("b")]), 1),
        ("more than 100", scanPage((0..<101).map { scanItem("k\($0)") }), 100),
        ("name with a newline", scanPage([scanItem("a", name: "x\ny")]), 100),
        ("name with RLO", scanPage([scanItem("a", name: "x\u{202E}y")]), 100),
        ("empty name", scanPage([scanItem("a", name: "")]), 100),
        ("long name", scanPage([scanItem("a", name: String(repeating: "x", count: 129))]), 100),
        ("out not an output", scanPage([scanItem("a", out: "patches")]), 100),
        ("bytes negative", scanPage([scanItem("a", bytes: -1)]), 100),
        ("bytes a bool", scanPage([scanItem("a", bytes: true)]), 100),
        ("bytes a string", scanPage([scanItem("a", bytes: "1")]), 100),
        ("key with a space", scanPage([scanItem("a b")]), 100),
        ("key 65 long", scanPage([scanItem(String(repeating: "k", count: 65))]), 100),
        ("next with a space", scanPage([scanItem("a")], next: "a b"), 100),
        ("items not a list", ["items": "x"], 100),
    ]
    for (name, page, limit) in bad {
        var x = tracker()
        expect(x.page(page, limit: limit).failureCode == "invalid", "scan: \(name) is invalid")
    }
    var across = tracker()
    _ = across.page(scanPage([scanItem("a")], next: "n"), limit: 100)
    expect(across.page(scanPage([scanItem("a")]), limit: 100).failureCode == "invalid", "a key repeated across pages")
    expect(RigScanTracker.importValue(["imported": 2, "failed": 0])! == (2, 0), "import value")
    for v: Any in [["imported": -1, "failed": 0], ["imported": 1.5, "failed": 0], ["imported": true, "failed": 0],
                   ["imported": 1], "x"] {
        expect(RigScanTracker.importValue(v) == nil, "import value \(v) refused")
    }
}

extension Result where Failure == RigScanTracker.Failure {
    var failureCode: String? { if case .failure(let f) = self { return f.code } else { return nil } }
}

// MARK: the session's out.write exception (api.md §8.1)

func testSessionChunk() {
    let chunk = String(repeating: "A", count: (1 << 20) / 3 * 4)
    let write = { (id: String, b64: String, extra: String) in
        #"{"v":1,"t":"call","id":"\#(id)","method":"out.write","args":{"out":"o1","path":"a.wav","b64":"\#(b64)""#
            + #"\#(extra)}}"#
    }
    let imp = session("importer", #"{"write":["samples"]}"#, extra: ["out.write"])
    let o = imp.receive(msg(write("w1", chunk, "")), now: 1)
    expect(o.contains { if case .hostCall(_, "out.write", _) = $0 { return true } else { return false } },
           "an importer's out.write with a 1 MiB chunk passes: \(o)")
    let over = imp.receive(msg(write("w2", chunk + "AAAAAAAA", "")), now: 1)
    expect(over.contains { if case .refused(_, "too-large") = $0 { return true } else { return false } },
           "a chunk past limits.chunk: too-large")
    let fat = imp.receive(msg(write("w3", "AAAA", #","pad":"\#(String(repeating: "x", count: 70_000))""#)), now: 1)
    expect(fat.contains { if case .refused(_, "too-large") = $0 { return true } else { return false } },
           "the rest of an out.write over 64 KiB: too-large")
    let bigCall = #"{"v":1,"t":"call","id":"s1","method":"storage.set","args":{"key":"k","b64":"\#(chunk)"}}"#
    let notWrite = imp.receive(msg(bigCall), now: 1)
    expect(notWrite.contains { if case .refused(_, "too-large") = $0 { return true } else { return false } },
           "a call over 64 KiB that is not out.write (a b64 arg of a chunk's size): too-large")
    let long = String(repeating: "x", count: 70_000)
    let other = imp.receive(msg(#"{"v":1,"t":"log","level":"info","text":"\#(long)"}"#), now: 1)
    expect(other.contains { if case .refused(_, "too-large") = $0 { return true } else { return false } },
           "another message over 64 KiB: too-large")
    let integ = session("integration")
    let io = integ.receive(msg(write("w4", chunk, "")), now: 1)
    expect(io.contains { if case .refused(_, "too-large") = $0 { return true } else { return false } },
           "an integration never passes 64 KiB")
    // the bytes bucket: 8 MiB/s (review N5) with an 8 MiB burst, so ~6 chunks at once, then rate-limited
    let b = session("importer", #"{"write":["samples"]}"#, extra: ["out.write"])
    var limited = 0
    for i in 0..<12 where errCode(b.receive(msg(write("b\(i)", chunk, "")), now: 5)) == "rate-limited" { limited += 1 }
    expect(limited >= 4 && limited <= 7, "past the 8 MiB burst, chunks are rate-limited: \(limited) of 12")
    // welcome tells an importer its chunk and quota
    let w = RigPluginSession(manifest: manifest("importer", #"{"write":["samples"],"quotaGB":3}"#),
                             limits: RigPluginLimits(), rigVersion: "2.0.0")
    _ = w.receive(up, now: 0)
    let lim = sends(w.receive(msg(hello), now: 0)).first?["limits"] as? [String: Any]
    expect((lim?["chunk"] as? Int) == 1 << 20 && (lim?["quotaGB"] as? Double) == 3, "welcome limits: \(lim ?? [:])")
}

// MARK: staging and commit rules

func staged(_ path: String, _ data: Data) -> RigStagedEntry {
    RigStagedEntry(path: path, kind: .file, bytes: Int64(data.count), head: data.prefix(4096))
}

func samplesManifest(_ layers: [[String: Any]], id: String = "felt", extra: [String: Any] = [:]) -> [String: Any] {
    var inst: [String: Any] = ["id": id, "name": "Felt", "ext": "wav", "layers": layers]
    for (k, v) in extra { inst[k] = v }
    return ["instruments": [inst]]
}

func plan(_ kind: String, _ entries: [RigStagedEntry], _ manifest: Any? = nil,
          read: @escaping (String) -> Data? = { _ in nil }) -> Result<RigCommitRules.Plan, RigCommitRules.Refusal> {
    RigCommitRules.plan(kind: kind, entries: entries, manifest: manifest, limits: RigImportLimits(), read: read)
}

func refusal(_ r: Result<RigCommitRules.Plan, RigCommitRules.Refusal>) -> String? {
    if case .failure(let f) = r { return f.code } else { return nil }
}

func testCommitRules() {
    let w = wav()
    let good = samplesManifest([["vel": [0, 127], "dir": "s", "notes": ["C4", 62]]])
    let ok = plan("samples", [staged("s/C4.wav", w), staged("s/62.wav", w), staged("manifest.json", Data("{}".utf8))],
                  good)
    if case .success(let p) = ok {
        expect(p.files == ["s/62.wav", "s/C4.wav"] && p.manifest != nil, "samples plan: \(p.files)")
    } else { expect(false, "a good samples item: \(ok)") }
    let files = samplesManifest([["files": ["C4": "x/c.wav"]]])
    expect(refusal(plan("samples", [staged("x/c.wav", w)], files)) == nil, "files map")
    let byId = samplesManifest([["notes": ["C4"]]], id: "felt")
    expect(refusal(plan("samples", [staged("felt/C4.wav", w)], byId)) == nil, "dir defaults to the id")
    var pads = [staged("a/b/c/d/pad.wav", w)]
    expect(refusal(plan("pads", pads)) == nil, "pads 4 folders deep")
    pads.append(staged("x.mp3", Data("ID3".utf8) + Data(count: 20)))
    expect(refusal(plan("pads", pads)) == nil, "pads mp3")
    let song = Data(#"{"kind":"song","name":"x"}"#.utf8)
    let pack = Data(#"{"mode":"bank","name":"Mine"}"#.utf8)
    let patchRead = { (p: String) -> Data? in p == "pack.json" ? pack : song }
    expect(refusal(plan("patches", [staged("songs/a.json", song), staged("pack.json", pack)], read: patchRead)) == nil,
           "patches")
}

// MARK: the scope vectors

func addScopeVectors(_ scratch: String) {
    // ---- handles: a path, a URL or a staged path where a handle goes is never a handle
    for s in ["/etc/passwd", "../x", "h1/../h2", "~f/h1", "rig-plugin://org.x/~f/h1", "o1:raw/x.wav", "C:x", "a b",
              "", String(repeating: "h", count: 65), "h1\n", "h\u{0}1", "%2e%2e", "h1;rm"] {
        vector("handle \(s.debugDescription) is not a handleId") { RigHandleTable.validId(s) ? "valid" : nil }
    }
    var run1 = RigHandleTable(max: 100), run2 = RigHandleTable(max: 100)
    let mine = run1.add(.init(root: 0, path: ["a.wav"], kind: .file, name: "a.wav"))!
    let theirs = run2.add(.init(root: 0, path: ["secret.wav"], kind: .file, name: "secret.wav"))!
    vector("another run's (or plugin's) handle") { run1.get(theirs) == nil ? nil : "found" }
    vector("a forged handle of the right shape") { run1.get(RigHandleTable.random()) == nil ? nil : "found" }
    vector("a handle one character off") {
        let off = String(mine.dropLast()) + (mine.last == "A" ? "B" : "A")
        return run1.get(off) == nil ? nil : "found"
    }

    // ---- cursors (R2-N1): unknown, forged, expired, other handle → scope
    var cur = RigCursorTable(max: 8, ttl: 600)
    let c = cur.make(.init(handle: "H1", listing: 1, offset: 1000), now: 0)
    vector("cursor for another handle") { cur.take(c, handle: "H2", now: 1) == .failure(.otherHandle) ? nil : "taken" }
    vector("forged cursor") {
        cur.take("eyJvZmZzZXQiOjEwMDB9", handle: "H1", now: 1) == .failure(.unknown) ? nil : "taken"
    }
    vector("a cursor that encodes an offset") {
        cur.take("1000", handle: "H1", now: 1) == .failure(.unknown) ? nil : "taken"
    }
    vector("expired cursor") { cur.take(c, handle: "H1", now: 700) == .failure(.expired) ? nil : "taken" }

    // ---- the file tree: traversal, links, swaps, FIFOs
    let t = Tree(scratch, "grant")
    let outside = Tree(scratch, "outside")
    outside.file("secret.wav", Data("SECRET".utf8))
    outside.file("dir/inner.wav")
    t.file("lib/a.wav")
    t.file("lib/notes.docx")
    t.file("lib/sub/b.wav")
    t.file("lib/.hidden.wav")
    t.link("lib/out.wav", to: outside.path("secret.wav"))
    t.link("lib/outdir", to: outside.path("dir"))
    t.link("lib/in.wav", to: t.path("lib/sub/b.wav"))
    t.link("lib/indir", to: t.path("lib/sub"))
    t.link("lib/dotdot.wav", to: "../../" + outside.root.lastPathComponent + "/secret.wav")
    mkfifo(t.path("lib/pipe.wav"), 0o600)
    guard let root = RigImportFS.openRoot(t.path("lib"), folder: true, label: "lib", types: [".wav"]) else {
        return expect(false, "open the grant")
    }
    let listed = (try? RigImportFS.list(root, [], max: 100).get()) ?? []
    let names = listed.map { $0.name }
    expect(names == ["a.wav", "in.wav", "indir", "sub"], "listing: \(names)")
    expect(listed.first { $0.name == "in.wav" }?.path == ["sub", "b.wav"], "a link inside lists its target's path")
    // the root's fd is dup'd for each listing, and dups share the directory offset: the second listing of the root
    // came back empty before rewinddir (the self-test's plugins-import found it)
    let again = (try? RigImportFS.list(root, [], max: 100).get())?.map { $0.name } ?? []
    expect(again == names, "the root listed twice: \(again)")
    let rootFd = RigImportFS.open(root, [], dir: true)
    expect(RigImportFS.names(rootFd).count == RigImportFS.names(rootFd).count && !RigImportFS.names(rootFd).isEmpty,
           "names() of one fd twice")
    close(rootFd)
    vector("a link out of the grant is not listed") { names.contains("out.wav") ? "listed" : nil }
    vector("a relative link out of the grant is not listed") { names.contains("dotdot.wav") ? "listed" : nil }
    vector("a folder link out of the grant is not listed") { names.contains("outdir") ? "listed" : nil }
    vector("a type the pick doesn't offer is not listed") { names.contains("notes.docx") ? "listed" : nil }
    vector("a hidden file is not listed") { names.contains(".hidden.wav") ? "listed" : nil }
    vector("a FIFO is not listed") { names.contains("pipe.wav") ? "listed" : nil }
    vector("open through a link to outside") { RigImportFS.open(root, ["out.wav"], dir: false) >= 0 ? "opened" : nil }
    vector("open through a folder link to outside") {
        RigImportFS.open(root, ["outdir", "inner.wav"], dir: false) >= 0 ? "opened" : nil
    }
    vector("open '..'") {
        RigImportFS.open(root, ["..", outside.root.lastPathComponent, "secret.wav"], dir: false) >= 0 ? "opened" : nil
    }
    vector("open a component with a slash") { RigImportFS.open(root, ["sub/b.wav"], dir: false) >= 0 ? "opened" : nil }
    vector("open an empty component") { RigImportFS.open(root, ["", "a.wav"], dir: false) >= 0 ? "opened" : nil }
    vector("open a FIFO (never waits)") { RigImportFS.open(root, ["pipe.wav"], dir: false) >= 0 ? "opened" : nil }
    vector("open a file as a folder") { RigImportFS.open(root, ["a.wav"], dir: true) >= 0 ? "opened" : nil }
    vector("open a folder as a file") { RigImportFS.open(root, ["sub"], dir: false) >= 0 ? "opened" : nil }
    let swapFd = RigImportFS.open(root, ["a.wav"], dir: false)
    expect(swapFd >= 0, "a.wav opens before the swap")
    if swapFd >= 0 { close(swapFd) }
    t.link("lib/a.wav", to: outside.path("secret.wav")) // TOCTOU: listed as a file, now a link out
    vector("a file swapped for a link after it was listed") {
        RigImportFS.open(root, ["a.wav"], dir: false) >= 0 ? "opened" : nil
    }
    try? FileManager.default.removeItem(atPath: t.path("lib/sub"))
    t.link("lib/sub", to: outside.path("dir")) // a listed folder swapped for a link out
    vector("a folder swapped for a link after it was listed") {
        RigImportFS.open(root, ["sub", "b.wav"], dir: false) >= 0 ? "opened" : nil
    }
    vector("list a folder swapped for a link") {
        if case .success = RigImportFS.list(root, ["sub"], max: 100) { return "listed" } else { return nil }
    }
    root.close()
    vector("a closed root opens nothing") { RigImportFS.open(root, [], dir: true) >= 0 ? "opened" : nil }
    t.link("swapped-root", to: outside.root.path)
    vector("a grant root that is now a link") {
        RigImportFS.openRoot(t.path("swapped-root"), folder: true, label: "x", types: []) == nil ? nil : "opened"
    }
    vector("a file grant that is now a FIFO") {
        RigImportFS.openRoot(t.path("lib/pipe.wav"), folder: false, label: "x", types: []) == nil ? nil : "opened"
    }
    if let fileRoot = RigImportFS.openRoot(outside.path("secret.wav"), folder: false, label: "s", types: []) {
        vector("a file grant has no children") { RigImportFS.open(fileRoot, ["x"], dir: false) >= 0 ? "opened" : nil }
        vector("a file grant is not a folder") { RigImportFS.open(fileRoot, [], dir: true) >= 0 ? "opened" : nil }
    }
    let wide = Tree(scratch, "wide")
    for i in 0..<30 { wide.file("f\(i).wav") }
    if let w = RigImportFS.openRoot(wide.root.path, folder: true, label: "w", types: [".wav"]) {
        vector("a folder over maxListEntries") {
            if case .failure(let e) = RigImportFS.list(w, [], max: 20), e.code == "too-large" { return nil }
            return "listed"
        }
    }

    // ---- out: staged paths, slugs, case, base64, the budget
    for s in ["o1:../x.wav", "o1:/abs.wav", "o1:.hidden", "o1:a//b.wav", "o1:C:x", "o1:a\\b.wav", "o1:~f/h1",
              "../o1:x.wav", "o1:", ":x.wav", "o/1:x.wav", "o1:x.wav ", "o1:x.", "o1:raw/../../x"] {
        vector("staged path \(s.debugDescription)") { RigStagingRules.staged(s) == nil ? nil : "accepted" }
    }
    for s in ["Felt", "-a", "a-", "a_b", "a.b", "", String(repeating: "a", count: 65), "a b", "../a"] {
        vector("slug \(s.debugDescription)") { RigStagingRules.validSlug(s) ? "accepted" : nil }
    }
    vector("two paths that differ only in case") {
        var ci = RigCaseIndex()
        _ = ci.claim("s/C4.wav", dir: false)
        return ci.claim("s/c4.wav", dir: false) ? "claimed" : nil
    }
    vector("a folder that differs only in case") {
        var ci = RigCaseIndex()
        _ = ci.claim("S/x.wav", dir: false)
        return ci.claim("s/y.wav", dir: false) ? "claimed" : nil
    }
    vector("a file where a folder is") {
        var ci = RigCaseIndex()
        _ = ci.claim("x/y.wav", dir: false)
        return ci.claim("x", dir: false) ? "claimed" : nil
    }
    for b in ["AB=C", "A===", "AB", "A B=", "AAA-", "AAA_", "AA==AA==", String(repeating: "A", count: 4 * 300)] {
        vector("base64 \(b.prefix(12).debugDescription)") {
            RigStagingRules.decode(b, max: 600) == nil ? nil : "decoded"
        }
    }
    vector("over the quota") {
        let bud = RigRunBudget(quotaGB: 1e-6, filesMax: 10, floor: 0)
        return bud.check("o/s/a.wav", size: 2000, free: 1 << 50) == nil ? "allowed" : nil
    }
    vector("over 2000 files") {
        var bud = RigRunBudget(quotaGB: 1, filesMax: 2, floor: 0)
        bud.set("o/s/a", size: 1)
        bud.set("o/s/b", size: 1)
        return bud.check("o/s/c", size: 1, free: 1 << 50) == nil ? "allowed" : nil
    }
    vector("under the free-disk floor") {
        let bud = RigRunBudget(quotaGB: 60, filesMax: 10, floor: 25 << 30)
        return bud.check("o/s/a", size: 1 << 20, free: (25 << 30) + 1000) == nil ? "allowed" : nil
    }

    // ---- staging I/O never follows a link
    let st = Tree(scratch, "staging")
    st.dir("item/raw")
    st.link("item/link.wav", to: outside.path("secret.wav"))
    st.link("item/linkdir", to: outside.root.path)
    let item = st.fd("item")
    vector("out.write through a link") {
        if case .success = RigImportFS.write(item, "link.wav", Data("x".utf8), append: true) { return "written" }
        return (try? String(contentsOfFile: outside.path("secret.wav"), encoding: .utf8)) == "SECRET" ? nil : "changed"
    }
    vector("out.write into a linked folder") {
        if case .success = RigImportFS.write(item, "linkdir/new.wav", Data("x".utf8), append: false) {
            return "written"
        }
        return FileManager.default.fileExists(atPath: outside.path("new.wav")) ? "created outside" : nil
    }
    vector("out.write a path that is not a staging path") {
        if case .success = RigImportFS.write(item, "../escape.wav", Data("x".utf8), append: false) { return "written" }
        return nil
    }
    vector("out.write where a folder is") {
        if case .success = RigImportFS.write(item, "raw", Data("x".utf8), append: false) { return "written" }
        return nil
    }
    vector("removing a tree never follows a link") {
        RigImportFS.removeTree(item, "linkdir")
        return FileManager.default.fileExists(atPath: outside.path("secret.wav")) ? nil : "followed"
    }
    // (mutation testing: with fstatat following links, the link was left in place; it must go, itself)
    expect((try? FileManager.default.destinationOfSymbolicLink(atPath: st.path("item/linkdir"))) == nil,
           "removeTree removes a link to a folder (the link, not the folder)")
    // a hard link in staging to a file outside it (st_nlink 2): never written through
    let hard = Tree(scratch, "hard-outside")
    hard.file("victim.wav", Data("VICTIM".utf8))
    _ = Darwin.link(hard.path("victim.wav"), st.path("item/hard.wav"))
    vector("out.write through a hard link") {
        if case .success = RigImportFS.write(item, "hard.wav", Data("x".utf8), append: true) { return "written" }
        return (try? String(contentsOfFile: hard.path("victim.wav"), encoding: .utf8)) == "VICTIM" ? nil : "changed"
    }
    close(item)

    // ---- commit: what may be installed (permissions.md `write`, R2-N6)
    let w = wav()
    let goodLayer: [String: Any] = ["dir": "s", "notes": ["C4"]]
    let goodFiles = [staged("s/C4.wav", w)]
    let commit: [(String, String, [RigStagedEntry], Any?)] = [
        ("no manifest", "samples", goodFiles, nil),
        ("manifest not an object", "samples", goodFiles, ["x"]),
        ("no instruments", "samples", goodFiles, ["instruments": []]),
        ("a layer dir with ..", "samples", goodFiles, samplesManifest([["dir": "../s", "notes": ["C4"]]])),
        // every layer names its own dir, so the instrument's is never used: still a path the manifest names
        ("an instrument dir with .. (unused by its layers)", "samples", goodFiles,
         samplesManifest([goodLayer], extra: ["dir": "../other"])),
        ("a layer dir absolute", "samples", goodFiles, samplesManifest([["dir": "/Users", "notes": ["C4"]]])),
        ("a files value with ..", "samples", goodFiles, samplesManifest([["files": ["C4": "../../etc/passwd"]]])),
        ("a files value absolute", "samples", goodFiles, samplesManifest([["files": ["C4": "/etc/passwd"]]])),
        ("a files value in another item", "samples", goodFiles,
         samplesManifest([["files": ["C4": "../other/C4.wav"]]])),
        ("an id used as a folder with ..", "samples", goodFiles, samplesManifest([["notes": ["C4"]]], id: "..")),
        ("an instrument dir with ..", "samples", goodFiles,
         samplesManifest([["notes": ["C4"]]], extra: ["dir": "../.."])),
        ("a note that makes a path with #", "samples", [staged("s/C#4.wav", w)],
         samplesManifest([["dir": "s", "notes": ["C#4"]]])),
        ("a note that is a path", "samples", goodFiles, samplesManifest([["dir": "s", "notes": ["../C4"]]])),
        ("an ext that is a path", "samples", goodFiles,
         samplesManifest([["dir": "s", "notes": ["C4"], "ext": "/../x"]])),
        ("an ext not a My Samples type", "samples", [staged("s/C4.sh", Data("#!/bin/sh".utf8))],
         samplesManifest([["dir": "s", "notes": ["C4"], "ext": "sh"]])),
        ("a named file missing", "samples", [], samplesManifest([goodLayer])),
        ("a file the manifest doesn't name", "samples", goodFiles + [staged("s/extra.wav", w)],
         samplesManifest([goodLayer])),
        ("a script beside the audio", "samples", goodFiles + [staged("run.command", Data("x".utf8))],
         samplesManifest([goodLayer])),
        ("an app bundle beside the audio", "samples", goodFiles + [staged("X.app/Contents/MacOS/x", Data("x".utf8))],
         samplesManifest([goodLayer])),
        ("a .wav that isn't a WAV", "samples", [staged("s/C4.wav", Data("#!/bin/sh\necho hi\n".utf8))],
         samplesManifest([goodLayer])),
        ("a link in the item", "samples",
         goodFiles + [RigStagedEntry(path: "s/D4.wav", kind: .other, bytes: 0, head: Data())],
         samplesManifest([goodLayer])),
        ("a dot file in the item", "samples", goodFiles + [staged(".DS_Store", Data("x".utf8))],
         samplesManifest([goodLayer])),
        ("an instrument id with a slash", "samples", goodFiles, samplesManifest([goodLayer], id: "a/b")),
        ("a name with RLO", "samples", goodFiles, samplesManifest([goodLayer], extra: ["name": "x\u{202E}y"])),
        ("two instruments with one id", "samples", goodFiles,
         ["instruments": [["id": "a", "ext": "wav", "layers": [goodLayer]],
                          ["id": "a", "ext": "wav", "layers": [goodLayer]]]]),
        ("pads: a script", "pads", [staged("x.sh", Data("x".utf8))], nil),
        ("pads: 5 folders deep", "pads", [staged("a/b/c/d/e/p.wav", w)], nil),
        ("pads: .caf is not a pad type", "pads", [staged("p.caf", Data("caff".utf8) + Data(count: 20))], nil),
        ("pads: nothing", "pads", [], nil),
        ("pads: an html page", "pads", [staged("p.wav", w), staged("index.html", Data("<script>".utf8))], nil),
        ("patches: a song outside songs/", "patches", [staged("a.json", Data("{}".utf8))], nil),
        ("patches: a nested song", "patches", [staged("songs/x/a.json", Data("{}".utf8))], nil),
        ("patches: a .js song", "patches", [staged("songs/a.js", Data("{}".utf8))], nil),
        ("patches: a song over 1 MiB", "patches",
         [RigStagedEntry(path: "songs/a.json", kind: .file, bytes: (1 << 20) + 1, head: Data())], nil),
        ("patches: pack.json with another key", "patches", [staged("songs/a.json", Data("{}".utf8)),
                                                            staged("pack.json", Data(#"{"exec":"x"}"#.utf8))], nil),
        ("patches: a song that isn't JSON", "patches", [staged("songs/a.json", Data("nope".utf8))], nil),
        ("an unknown kind", "plugins", goodFiles, nil),
    ]
    for (name, kind, entries, m) in commit {
        vector("commit: \(name)") {
            let r = RigCommitRules.plan(kind: kind, entries: entries, manifest: m, limits: RigImportLimits()) { p in
                entries.first { $0.path == p }.map { $0.head }
            }
            if case .success(let p) = r { return "planned \(p.files)" }
            return nil
        }
    }
    vector("commit: a manifest over 4 MiB") {
        var L = RigImportLimits()
        L.manifestMaxBytes = 1000
        let big = samplesManifest([goodLayer], extra: ["license": String(repeating: "x", count: 2000)])
        if case .success = RigCommitRules.plan(kind: "samples", entries: goodFiles, manifest: big, limits: L,
                                               read: { _ in nil }) { return "planned" }
        return nil
    }

    // ---- install: a bad pack leaves nothing, nothing goes over an existing folder, files land 0644 + quarantined
    let inst = Tree(scratch, "install")
    inst.file("stage/item/s/C4.wav", w)
    inst.dir("dest")
    inst.dir("quarantine")
    inst.file("dest/felt/manifest.json", Data("{\"user\":1}".utf8)) // the user's own folder of that name
    let before = inst.names("dest")
    let itemFd = inst.fd("stage/item"), destFd = inst.fd("dest"), qFd = inst.fd("quarantine")
    let staged1 = RigImportFS.stage(itemFd, files: ["s/C4.wav"], manifest: Data("{}".utf8), dest: destFd,
                                    temp: ".rig-plugin-commit-t1", slug: "felt", agent: "test")
    expect((try? staged1.get()) != nil, "stage: \(staged1)")
    vector("install over the user's folder of the same name") {
        guard let e = RigImportFS.finish(dest: destFd, temp: ".rig-plugin-commit-t1", slug: "felt") else {
            return "installed over it"
        }
        let user = try? String(contentsOfFile: inst.path("dest/felt/manifest.json"), encoding: .utf8)
        return e.message == "exists" && user == "{\"user\":1}" ? nil : "the user's folder changed: \(e.message)"
    }
    RigImportFS.abandon(dest: destFd, temp: ".rig-plugin-commit-t1", slug: "felt", into: qFd, as: "q1")
    vector("an abandoned pack leaves nothing in the destination") {
        inst.names("dest") == before ? nil : "left \(inst.names("dest"))"
    }
    vector("an abandoned pack is kept in quarantine") {
        FileManager.default.fileExists(atPath: inst.path("quarantine/q1/s/C4.wav")) ? nil : "not quarantined"
    }
    inst.file("stage/item2/s/C4.wav", w)
    inst.link("stage/item2/s/D4.wav", to: outside.path("secret.wav"))
    let item2 = inst.fd("stage/item2")
    vector("install a link the plan named") {
        if case .success = RigImportFS.stage(item2, files: ["s/C4.wav", "s/D4.wav"], manifest: nil, dest: destFd,
                                             temp: ".rig-plugin-commit-t2", slug: "felt2", agent: "test") {
            return "staged"
        }
        RigImportFS.abandon(dest: destFd, temp: ".rig-plugin-commit-t2", slug: "felt2", into: nil, as: "")
        return inst.names("dest") == before ? nil : "left \(inst.names("dest"))"
    }
    inst.file("stage/item3/s/C4.wav", w)
    let item3 = inst.fd("stage/item3")
    if case .success = RigImportFS.stage(item3, files: ["s/C4.wav"], manifest: Data("{}".utf8), dest: destFd,
                                         temp: ".rig-plugin-commit-t3", slug: "felt3", agent: "test"),
       RigImportFS.finish(dest: destFd, temp: ".rig-plugin-commit-t3", slug: "felt3") == nil {
        let p = inst.path("dest/felt3/s/C4.wav")
        let mode = ((try? FileManager.default.attributesOfItem(atPath: p))?[.posixPermissions] as? Int) ?? 0
        let q = getxattr(p, "com.apple.quarantine", nil, 0, 0, 0)
        expect(mode == 0o644 && q > 0, "installed 0644 (\(String(mode, radix: 8))) with com.apple.quarantine (\(q))")
        expect(inst.names("dest") == ["felt", "felt3"], "one new folder, no temp left: \(inst.names("dest"))")
        expect(inst.names("stage/item3/s").isEmpty, "the staged file moved (same volume)")
    } else { expect(false, "a good install") }
    for fd in [itemFd, destFd, qFd, item2, item3] { close(fd) }

    for tree in [t, outside, wide, st, inst] { tree.remove() }
}

// MARK: the mid-way security review's fixes (native/docs/reviews/pl3-security-midway.md)

func addReviewVectors(_ scratch: String) {
    // ---- S1: staging paths at most 16 deep; a tree of any depth is removed
    let deep16 = (1...15).map { "d\($0)" }.joined(separator: "/") + "/f.wav"
    let deep17 = (1...16).map { "d\($0)" }.joined(separator: "/") + "/f.wav"
    expect(RigStagingRules.validPath(deep16), "S1: a 16-component staging path")
    vector("S1: a 17-component staging path") { RigStagingRules.validPath(deep17) ? "valid" : nil }
    vector("S1: a 17-component convert dst") { RigStagingRules.staged("o1:" + deep17) == nil ? nil : "valid" }
    let s1 = Tree(scratch, "s1")
    s1.dir("item")
    let item = s1.fd("item")
    vector("S1: out.write 17 deep") {
        if case .success = RigImportFS.write(item, deep17, Data("x".utf8), append: false) { return "written" }
        return nil
    }
    close(item)
    // a tree deeper than any recursion limit the old removeTree had (64), links inside it left alone
    let outside = Tree(scratch, "s1-outside")
    outside.file("keep.wav", Data("KEEP".utf8))
    var rel = "big"
    for i in 0..<300 {
        rel += "/n"
        if i % 50 == 0 { s1.file(rel + "/x.wav") }
    }
    s1.file(rel + "/leaf.wav")
    s1.link("big/n/n/out", to: outside.root.path)
    let parent = s1.fd()
    let gone = RigImportFS.removeTree(parent, "big")
    close(parent)
    vector("S1: a 301-deep tree is removed") {
        gone && !FileManager.default.fileExists(atPath: s1.path("big")) ? nil : "left on the disk"
    }
    vector("S1: removing a deep tree never follows its links") {
        (try? String(contentsOfFile: outside.path("keep.wav"), encoding: .utf8)) == "KEEP" ? nil : "followed"
    }

    // ---- N3: out.write replacing a file checks for a hard link before it empties anything
    let n3 = Tree(scratch, "n3")
    n3.dir("item")
    let victim = Tree(scratch, "n3-victim")
    victim.file("v.wav", Data("VICTIM".utf8))
    _ = Darwin.link(victim.path("v.wav"), n3.path("item/hard.wav"))
    let item3 = n3.fd("item")
    vector("N3: out.write (replace) through a hard link") {
        if case .success = RigImportFS.write(item3, "hard.wav", Data("x".utf8), append: false) { return "written" }
        return (try? String(contentsOfFile: victim.path("v.wav"), encoding: .utf8)) == "VICTIM" ? nil : "truncated"
    }
    if case .success(let n) = RigImportFS.write(item3, "plain.wav", Data("long text".utf8), append: false),
       case .success(let m) = RigImportFS.write(item3, "plain.wav", Data("ab".utf8), append: false) {
        expect(n == 9 && m == 2, "N3: a plain file is still replaced (\(n) then \(m) bytes)")
    } else { expect(false, "N3: a plain write") }
    close(item3)

    // ---- N4: hidden items (a dot name or UF_HIDDEN) are neither listed nor opened, through a link or not
    let n4 = Tree(scratch, "n4")
    n4.file("lib/a.wav")
    n4.file("lib/.hid/secret.wav", Data("SECRET".utf8))
    n4.link("lib/tohidden.wav", to: n4.path("lib/.hid/secret.wav"))
    n4.link("lib/tohiddendir", to: n4.path("lib/.hid"))
    n4.file("lib/flagged.wav")
    n4.file("lib/Library/inner.wav")
    n4.link("lib/toflagged.wav", to: n4.path("lib/Library/inner.wav"))
    _ = chflags(n4.path("lib/flagged.wav"), UInt32(UF_HIDDEN))
    _ = chflags(n4.path("lib/Library"), UInt32(UF_HIDDEN))
    guard let root = RigImportFS.openRoot(n4.path("lib"), folder: true, label: "lib", types: [".wav"]) else {
        return expect(false, "N4: open the grant")
    }
    let names = ((try? RigImportFS.list(root, [], max: 100).get()) ?? []).map { $0.name }
    expect(names == ["a.wav"], "N4: only the visible file is listed: \(names)")
    vector("N4: a link to a file in a dot folder is not listed") { names.contains("tohidden.wav") ? "listed" : nil }
    vector("N4: a link to a dot folder is not listed") { names.contains("tohiddendir") ? "listed" : nil }
    vector("N4: a UF_HIDDEN file is not listed") { names.contains("flagged.wav") ? "listed" : nil }
    vector("N4: a UF_HIDDEN folder is not listed") { names.contains("Library") ? "listed" : nil }
    vector("N4: a link into a UF_HIDDEN folder is not listed") { names.contains("toflagged.wav") ? "listed" : nil }
    vector("N4: open a file in a dot folder") {
        RigImportFS.open(root, [".hid", "secret.wav"], dir: false) >= 0 ? "opened" : nil
    }
    vector("N4: open a UF_HIDDEN file") { RigImportFS.open(root, ["flagged.wav"], dir: false) >= 0 ? "opened" : nil }
    vector("N4: open a file in a UF_HIDDEN folder") {
        RigImportFS.open(root, ["Library", "inner.wav"], dir: false) >= 0 ? "opened" : nil
    }
    vector("N4: inside() through a dot component") {
        let real = RigPluginFiles.realpath(n4.path("lib")) ?? n4.path("lib")
        return RigImportFS.inside(real, n4.path("lib/.hid/secret.wav")).map { "\($0)" }
    }
    expect(fdKind(RigImportFS.open(root, ["a.wav"], dir: false)) == "opened", "N4: a visible file still opens")

    // ---- N13: a closed root is never dup'd again (its number may be another file's by then)
    root.close()
    // its number is taken by the next file opened: a dup by number would now reach that file
    let reuse = open(n4.path("lib/a.wav"), O_RDONLY)
    vector("N13: a closed root's fd") { root.dupFd() >= 0 ? "dup'd" : nil }
    vector("N13: open in a closed root") { RigImportFS.open(root, ["a.wav"], dir: false) >= 0 ? "opened" : nil }
    if reuse >= 0 { close(reuse) }
    _ = chflags(n4.path("lib/flagged.wav"), 0)
    _ = chflags(n4.path("lib/Library"), 0)

    for t in [s1, outside, n3, victim, n4] { t.remove() }

    // ---- S3: a progress item carries only key, name, state, done and total (bounded)
    let ps = session("importer", #"{"read":[{"pick":"folder","label":"L","types":[".x"]}],"write":["samples"]}"#)
    let progressed = { (o: [RigPluginSession.Output]) in
        o.contains { if case .progress = $0 { return true }; return false }
    }
    let junk = String(repeating: "x", count: 60_000)
    let pj = ps.receive(msg(#"{"v":1,"t":"progress","state":"importing","items":[{"key":"k1","state":"done","#
                            + #""junk":"\#(junk)"}]}"#), now: 1)
    vector("S3: a progress item with an unknown field") { progressed(pj) ? "accepted" : nil }
    let pbig = ps.receive(msg(#"{"v":1,"t":"progress","state":"importing","items":[{"key":"k1","state":"done","#
                              + #""done":1099511627777}]}"#), now: 2)
    vector("S3: a progress count past 2^40") { progressed(pbig) ? "accepted" : nil }
    let pok = ps.receive(msg(#"{"v":1,"t":"progress","state":"importing","done":1,"total":2,"items":[{"key":"k1","#
                             + #""state":"done","name":"Felt","done":1,"total":2}]}"#), now: 3)
    expect(progressed(pok), "S3: a progress item with every known field")

    // ---- N6: the floor with no free-space figure yet, out.mkdir counted, the destination's volume
    let bud = RigRunBudget(quotaGB: 1, filesMax: 10, floor: 1 << 30)
    vector("N6: a write before the free space is known") {
        bud.check("o/s/a", size: 1, free: nil).map { _ in nil } ?? "allowed"
    }
    var fb = RigRunBudget(quotaGB: 1, filesMax: 10, floor: 0)
    expect(fb.claimFolders("o/s", "a/b") == nil && fb.files == 2, "N6: out.mkdir a/b counts 2 (\(fb.files))")
    expect(fb.claimFolders("o/s", "a/b") == nil && fb.files == 2, "N6: the same folders again count nothing")
    vector("N6: out.mkdir past the files cap") {
        fb.claimFolders("o/s", (1...9).map { "m\($0)" }.joined(separator: "/")) == nil ? "allowed" : nil
    }
    vector("N6: a copy to another volume under the floor") {
        let r = RigRunBudget.destinationRoom(sameVolume: false, free: (1 << 30) + 10, need: 100, floor: 1 << 30)
        return r == nil ? "allowed" : nil
    }
    vector("N6: a copy to another volume of unknown free space") {
        RigRunBudget.destinationRoom(sameVolume: false, free: nil, need: 1, floor: 0) == nil ? "allowed" : nil
    }
    expect(RigRunBudget.destinationRoom(sameVolume: true, free: 0, need: 100, floor: 1 << 30) == nil,
           "N6: a rename on the same volume needs no room")

    // ---- N5: the decoded size is known on main without decoding
    for n in [0, 1, 2, 3, 4, 1000, 1 << 20] {
        let b = Data(count: n).base64EncodedString()
        expect(RigStagingRules.decodedCount(b) == n, "N5: decodedCount of \(n) bytes")
    }
    expect(RigStagingRules.decodedCount("abc") == nil, "N5: a length that is not base64's")

    // ---- N9: a samples manifest passes only the keys the engine reads, each of its type
    let w = wav()
    let files = [staged("s/C4.wav", w)]
    let layer: [String: Any] = ["dir": "s", "notes": ["C4"]]
    let good = samplesManifest([layer], extra: ["group": "Keys", "release": 0.3, "gainTrim": -2, "maxSec": false,
                                                "undampedFrom": NSNull(), "license": "CC0", "widthDefault": 1])
    expect(refusal(plan("samples", files, good)) == nil, "N9: every known key: \(plan("samples", files, good))")
    let bad9: [(String, [String: Any])] = [
        ("an unknown instrument key", samplesManifest([layer], extra: ["onload": "x"])),
        ("an unknown layer key", samplesManifest([["dir": "s", "notes": ["C4"], "url": "http://x"]])),
        ("top-level junk", ["instruments": samplesManifest([layer])["instruments"]!,
                            "junk": String(repeating: "x", count: 100)]),
        ("license not text", samplesManifest([layer], extra: ["license": ["a": 1]])),
        ("license with a bidi control", samplesManifest([layer], extra: ["license": "a\u{202E}b"])),
        ("attribution over 1000",
         samplesManifest([layer], extra: ["attribution": String(repeating: "a", count: 1001)])),
        ("group not text", samplesManifest([layer], extra: ["group": 3])),
        ("release a string", samplesManifest([layer], extra: ["release": "9e9"])),
        ("gainTrim a bool", samplesManifest([layer], extra: ["gainTrim": true])),
        ("maxSec true", samplesManifest([layer], extra: ["maxSec": true])),
        ("vel out of range", samplesManifest([["dir": "s", "notes": ["C4"], "vel": [0, 300]]])),
        ("instrument notes not notes",
         samplesManifest([["files": ["C4": "s/C4.wav"]]], extra: ["notes": ["x/../y"]])),
    ]
    for (name, m) in bad9 {
        vector("N9: \(name)") { refusal(plan("samples", files, m)) == nil ? "planned" : nil }
    }
    expect(RigImportLimits().manifestMaxBytes == 1 << 20, "N9: the manifest cap is 1 MiB")

    // ---- N10: AudioToolbox opens each audio file as its type
    let n10 = Tree(scratch, "n10")
    n10.file("item/s/C4.wav", w)
    n10.file("item/x.mp3", Data("ID3".utf8) + Data(count: 7) + Data("#!/bin/sh\necho pwned\n".utf8))
    n10.file("item/y.wav", Data("RIFF".utf8) + Data([36, 0, 0, 0]) + Data("WAVEfmt ".utf8)
             + Data([16, 0, 0, 0, 1, 0, 1, 0, 0x80, 0xBB, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0]) + Data("<html>".utf8))
    n10.file("item/z.flac", Data("fLaC".utf8) + Data("not really flac at all, just text".utf8))
    let nitem = n10.fd("item")
    expect(RigAudioProbe.opens(nitem, "s/C4.wav"), "N10: a real WAV opens")
    vector("N10: ID3 and shell text named .mp3") { RigAudioProbe.opens(nitem, "x.mp3") ? "opened" : nil }
    vector("N10: a WAV header with no data chunk") { RigAudioProbe.opens(nitem, "y.wav") ? "opened" : nil }
    vector("N10: fLaC and text") { RigAudioProbe.opens(nitem, "z.flac") ? "opened" : nil }
    let wfd = openat(nitem, "s", O_RDONLY | O_DIRECTORY)
    let cfd = openat(wfd, "C4.wav", O_RDONLY)
    let info = RigAudioProbe.info(fd: cfd, size: Int64(w.count), ext: "wav")
    expect(info?.channels == 1 && info?.rate == 48000 && abs((info?.seconds ?? 0) - 0.01) < 0.001,
           "S2: the source's length: \(String(describing: info))")
    close(cfd); close(wfd); close(nitem)

    // ---- S2: the output bound, and the child's own file-size limit
    let cap = RigAudioProbe.outputCap(format: "wav", seconds: 1200, channels: 2, rate: 48000)
    expect(cap >= 1200 * 48000 * 4 && cap < 1200 * 48000 * 4 * 2, "S2: 20 min of stereo WAV is bounded (\(cap))")
    expect(RigAudioProbe.outputCap(format: "aac", seconds: 60, channels: 2, rate: 48000) < 4 << 20,
           "S2: a minute of AAC")
    let s2 = Tree(scratch, "s2")
    let out = s2.path("big.out")
    // spawned from a GCD queue, as the app's io queue does (skeptic review S1: such a thread blocks SIGXFSZ and
    // SIGXCPU, and the child inherited that, so this passed only from the main thread)
    let pid = onQueue {
        RigImportFS.spawnLimited("/bin/dd", ["if=/dev/zero", "of=" + out, "bs=1024", "count=200"], fd3: -1,
                                 maxFileBytes: 10 << 10, cpuSeconds: 10)
    }
    var status: Int32 = 0
    expect(pid > 0 && getpgid(pid) == pid, "N8: the child leads its own process group")
    if pid > 0 { while waitpid(pid, &status, 0) < 0 && errno == EINTR {} }
    let wrote = ((try? FileManager.default.attributesOfItem(atPath: out))?[.size] as? Int) ?? -1
    vector("S2: a child writing past its RLIMIT_FSIZE") {
        (status & 0x7F) == SIGXFSZ && wrote <= 10 << 10 ? nil : "status \(status), wrote \(wrote)"
    }
    expect(RigImportFS.startTime(getpid()) != nil && RigImportFS.executable(getpid()) != nil,
           "N8: a process's start time and executable")
    // N8: a child a crashed run left is killed at the next launch; an entry whose pid now names another process
    // (another start time) is left alone
    let left = RigImportFS.spawnLimited("/bin/sleep", ["30"], fd3: -1, maxFileBytes: 1 << 20, cpuSeconds: 30)
    let other = RigImportFS.spawnLimited("/bin/sleep", ["30"], fd3: -1, maxFileBytes: 1 << 20, cpuSeconds: 30)
    usleep(200_000) // bash has exec'd sleep
    if left > 0, other > 0, let a = RigImportFS.startTime(left), let b = RigImportFS.startTime(other) {
        let list: [[String: Int64]] = [["pid": Int64(left), "sec": a.0, "usec": a.1],
                                       ["pid": Int64(other), "sec": b.0 - 5, "usec": b.1]]
        let url = s2.root.appendingPathComponent("children.json")
        try? JSONSerialization.data(withJSONObject: list).write(to: url)
        let n = RigImportFS.killLeftoverChildren(url, tools: ["/bin/sleep"])
        var st1: Int32 = 0
        while waitpid(left, &st1, 0) < 0 && errno == EINTR {}
        vector("N8: a leftover conversion still running at launch") {
            n == 1 && (st1 & 0x7F) == SIGKILL ? nil : "killed \(n), status \(st1)"
        }
        vector("N8: a reused pid (another start time) is killed") {
            Darwin.kill(other, 0) == 0 ? nil : "killed"
        }
        expect(!FileManager.default.fileExists(atPath: url.path), "N8: the list goes")
    } else { expect(false, "N8: spawn two sleeps") }
    if other > 0 {
        Darwin.kill(other, SIGKILL)
        var st2: Int32 = 0
        while waitpid(other, &st2, 0) < 0 && errno == EINTR {}
    }
    for t in [n10, s2] { t.remove() }

    // ---- grants bound to their read entry (PL4 review N3 ruling; review N1): any change at the index voids it
    let r0: [String: Any] = ["pick": "folder", "label": "Your GarageBand library", "types": [".exs", ".wav"]]
    let r1: [String: Any] = ["pick": "file", "label": "A preset", "types": [".plist"]]
    var g0 = RigGrantRules.recorded(r0)
    g0["index"] = 0
    var g1 = RigGrantRules.recorded(r1)
    g1["index"] = 1
    expect(RigGrantRules.valid([g0, g1], [r0, r1]).count == 2, "grants: the same read list keeps both")
    var wider = r0
    wider["types"] = [".exs", ".wav", ".sqlite"]
    var relabel = r0
    relabel["label"] = "Everything"
    var refile = r0
    refile["pick"] = "file"
    vector("grants: types widened at the index") { RigGrantRules.valid([g0], [wider]).isEmpty ? nil : "kept" }
    vector("grants: label changed at the index") { RigGrantRules.valid([g0], [relabel]).isEmpty ? nil : "kept" }
    vector("grants: pick changed at the index") { RigGrantRules.valid([g0], [refile]).isEmpty ? nil : "kept" }
    vector("grants: read entries reordered") { RigGrantRules.valid([g0, g1], [r1, r0]).isEmpty ? nil : "kept" }
    vector("grants: the entry removed") { RigGrantRules.valid([g1], [r0]).isEmpty ? nil : "kept" }
    vector("grants: a grant that recorded only its pick") {
        RigGrantRules.valid([["index": 0, "pick": "folder"]], [r0]).isEmpty ? nil : "kept"
    }
}

/// `f` run on a serial GCD queue (a worker thread, as the app's run io queue), waited for.
func onQueue<T>(_ f: @escaping () -> T) -> T {
    let q = DispatchQueue(label: "pl3.test.worker")
    let sem = DispatchSemaphore(value: 0)
    var v: T?
    q.async {
        v = f()
        sem.signal()
    }
    sem.wait()
    return v!
}

/// Waits for `pid` at most `seconds`, then SIGKILLs it; its wait status and how long it ran.
func reap(_ pid: pid_t, within seconds: Double) -> (Int32, Double) {
    let t0 = Date()
    var st: Int32 = 0
    while true {
        let r = waitpid(pid, &st, WNOHANG)
        if r == pid { return (st, Date().timeIntervalSince(t0)) }
        if r < 0 && errno != EINTR { return (-1, Date().timeIntervalSince(t0)) }
        if Date().timeIntervalSince(t0) > seconds {
            kill(-pid, SIGKILL)
            kill(pid, SIGKILL)
        }
        usleep(20_000)
    }
}

/// The skeptic review's fixes (native/docs/reviews/pl3-skeptic.md), each a vector that leaks without its fix.
func addSkepticVectors(_ scratch: String) {
    let t = Tree(scratch, "skeptic")
    defer { t.remove() }

    // S1: the CPU limit fires in a child spawned from a GCD queue (SIGXCPU was blocked there, so it never did)
    let spin = onQueue {
        RigImportFS.spawnLimited("/bin/sh", ["-c", "while :; do :; done"], fd3: -1, maxFileBytes: 1 << 20,
                                 cpuSeconds: 1)
    }
    let (spinSt, spinT) = spin > 0 ? reap(spin, within: 6) : (-1, 0)
    vector("S1: a child spinning past its CPU limit, spawned from a GCD queue") {
        (spinSt & 0x7F) == SIGXCPU ? nil : String(format: "status %d after %.1f s", spinSt, spinT)
    }

    // S2: the floor counts what open reservations and queued writes have promised, against one free figure
    let gib: Int64 = 1 << 30
    var b = RigRunBudget(quotaGB: 40, filesMax: 2000, floor: 25 * gib)
    let free: Int64 = 30 * gib
    let first = b.reserve("c1", size: gib * 9 / 2, free: free)
    expect(first == nil, "S2: one 4.5 GiB reservation with 30 GiB free: \(first ?? "ok")")
    vector("S2: a second 4.5 GiB reservation against the same 30 GiB free (floor 25)") {
        b.reserve("c2", size: gib * 9 / 2, free: free) == nil ? "reserved" : nil
    }
    var w = RigRunBudget(quotaGB: 40, filesMax: 2000, floor: 25 * gib)
    w.writing("w1", bytes: 4 * gib)
    vector("S2: a write past the floor once a queued write's bytes count") {
        w.check("o/s/a.wav", size: 2 * gib, free: free) == nil ? "allowed" : nil
    }
    w.landed("w1")
    expect(w.check("o/s/a.wav", size: 2 * gib, free: free) == nil, "S2: the write fits once the queued one landed")

    // S3: an out.write to a converting path can't shrink the conversion's reservation; its final size is checked
    var q = RigRunBudget(quotaGB: 2, filesMax: 2000, floor: 0)
    let mib: Int64 = 1 << 20
    // the same name for both on purpose: the reservation lives apart from the staged sizes (the app names it c<n>)
    expect(q.reserve("o/s/a.wav", size: 1900 * mib, free: 100 * gib) == nil, "S3: 1.9 GB reserved")
    q.set("o/s/a.wav", size: 1)
    vector("S3: a second 1.9 GB conversion after an out.write to the first's path (quota 2 GB)") {
        q.reserve("c2", size: 1900 * mib, free: 100 * gib) == nil ? "reserved: \(q.bytes >> 20) MiB" : nil
    }
    var q2 = RigRunBudget(quotaGB: 2, filesMax: 2000, floor: 0)
    q2.set("o/s/b.wav", size: 1500 * mib)
    vector("S3: a finished conversion settling past the quota") {
        q2.settle("o/s/a.wav", size: 1000 * mib) == nil ? "settled" : nil
    }

    // (found with N8) a commit in flight keeps its bytes in the quota when its area closes first
    var cm = RigRunBudget(quotaGB: 2, filesMax: 2000, floor: 0)
    cm.set("A/s/a.wav", size: 1500 * mib)
    let heldBytes = cm.committing(prefix: "A/s")
    cm.remove(prefix: "A")
    vector("a write while another area's commit is in flight (quota 2 GB, 1.5 GB committing)") {
        cm.check("B/t/b.wav", size: 1000 * mib, free: 100 * gib) == nil ? "allowed" : nil
    }
    cm.refund(heldBytes)
    expect(cm.bytes == 0, "a refused commit gives its bytes back: \(cm.bytes)")

    // N1: 20 installs at once are 20 records
    let led = t.root.appendingPathComponent("imports.json")
    DispatchQueue.concurrentPerform(iterations: 20) { i in RigImportLedger.append(led, ["slug": "s\(i)"]) }
    RigImportLedger.queue.sync {}
    let recs = ((try? Data(contentsOf: led)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [Any]) ?? []
    vector("N1: 20 concurrent ledger appends") { recs.count == 20 ? nil : "\(recs.count) of 20 recorded" }

    // N2: valid grants come in read[i] order whatever order they were stored in (a re-pick went last)
    let ra: [String: Any] = ["pick": "folder", "label": "Library", "types": [".wav"]]
    let rb: [String: Any] = ["pick": "folder", "label": "Presets", "types": [".plist"]]
    var ga = RigGrantRules.recorded(ra)
    ga["index"] = 0
    var gb = RigGrantRules.recorded(rb)
    gb["index"] = 1
    vector("N2: a re-picked index 0 stored after index 1") {
        let order = RigGrantRules.valid([gb, ga], [ra, rb]).compactMap { $0["index"] as? Int }
        return order == [0, 1] ? nil : "order \(order)"
    }

    // N6: a pick on a hung volume doesn't hold the caller past the timeout
    t.dir("grantA")
    let okRoot = RigImportFS.openRoot(t.path("grantA"), folder: true, label: "grantA", types: [])
    let t0 = Date()
    let roots = RigGrantOpen.roots([.init(bookmark: Data([1]), folder: true, types: []),
                                    .init(bookmark: Data([2]), folder: true, types: [])], timeout: 0.3) { p in
        if p.bookmark == Data([1]) { Thread.sleep(forTimeInterval: 2) }
        return p.bookmark == Data([2]) ? okRoot : nil
    }
    let took = Date().timeIntervalSince(t0)
    vector("N6: opening grants with one on a hung volume") {
        took < 1 && roots.count == 2 && roots[0] == nil && roots[1] != nil ? nil : String(format: "%.2f s", took)
    }
    okRoot?.close()

    // N7: a child is in the ledger file when spawn returns; a leftover bash is never killed at launch
    let curl = t.root.appendingPathComponent("children.json")
    let ledger = RigChildLedger(url: curl)
    let kid = onQueue { ledger.spawn("/bin/sleep", ["30"], fd3: -1, maxFileBytes: 1 << 20, cpuSeconds: 30) }
    let listed = ((try? Data(contentsOf: curl)).flatMap { try? JSONSerialization.jsonObject(with: $0) }
        as? [[String: Any]]) ?? []
    vector("N7: a conversion child recorded before spawn returns") {
        listed.contains { ($0["pid"] as? NSNumber)?.int32Value == kid } ? nil : "not in the file: \(listed)"
    }
    ledger.killAll()
    _ = reap(kid, within: 2)
    ledger.remove(kid)
    let shell = RigImportFS.spawn("/bin/bash", ["-c", "sleep 30; :"], fd3: -1)
    usleep(100_000)
    if shell > 0, let st = RigImportFS.startTime(shell) {
        let u = t.root.appendingPathComponent("leftover.json")
        try? JSONSerialization.data(withJSONObject: [["pid": Int64(shell), "sec": st.0, "usec": st.1]]).write(to: u)
        let n = RigImportFS.killLeftoverChildren(u)
        vector("N7: a leftover record naming a running bash") { n == 0 ? nil : "killed \(n)" }
    } else { expect(false, "N7: spawn a bash") }
    if shell > 0 { kill(-shell, SIGKILL); _ = reap(shell, within: 2) }

    // N10: chunk + 1 bytes is too-large; not base64 is invalid
    let chunk = 1 << 20
    let plus1 = String(repeating: "A", count: (chunk + 1 + 2) / 3 * 4 - 1) + "="
    vector("N10: out.write of chunk + 1 bytes answers too-large") {
        switch RigStagingRules.writeSize(plus1, chunk: chunk) {
        case .failure(let e): return e.code == "too-large" ? nil : e.code
        case .success(let n): return "accepted \(n)"
        }
    }
    expect((try? RigStagingRules.writeSize("AAAA", chunk: chunk).get()) == 3, "N10: 4 characters are 3 bytes")
    if case .failure(let e) = RigStagingRules.writeSize("AAA", chunk: chunk) {
        expect(e.code == "invalid", "N10: 3 characters: \(e.code)")
    } else { expect(false, "N10: 3 characters accepted") }

    // N10: a folder that vanished answers scope from fs.list, as fs.stat does
    t.dir("g/gone")
    if let root = RigImportFS.openRoot(t.path("g"), folder: true, label: "g", types: []) {
        try? FileManager.default.removeItem(atPath: t.path("g/gone"))
        vector("N10: fs.list of a folder that vanished") {
            switch RigImportFS.list(root, ["gone"], max: 100) {
            case .failure(let e): return e.code == "scope" ? nil : e.code
            case .success: return "listed"
            }
        }
        root.close()
    } else { expect(false, "N10: open g") }

    // N10: two importers installing the same instrument id at once: one does (`disk` stands for My Samples)
    let reg = RigInstrumentIds()
    let installs = NSLock()
    var did = 0
    var disk = Set<String>()
    let onDisk = { () -> Set<String> in
        installs.lock()
        defer { installs.unlock() }
        return disk
    }
    DispatchQueue.concurrentPerform(iterations: 2) { _ in
        _ = reg.claim(["felt"], known: onDisk, install: {
            Thread.sleep(forTimeInterval: 0.05)
            installs.lock()
            did += 1
            disk.insert("felt")
            installs.unlock()
            return nil
        })
    }
    vector("N10: the same instrument id from two importers at once") { did == 1 ? nil : "installed \(did) times" }
}

func testImport(_ scratch: String) {
    testHandles()
    testCursors()
    testInsideAndDecode()
    testRange()
    testStreamGate()
    testListPage()
    testScan()
    testSessionChunk()
    testCommitRules()
    addScopeVectors(scratch)
    addReviewVectors(scratch)
    addSkepticVectors(scratch)
    let leaked = scopeTable.compactMap { v in v.leaked.map { "\(v.name): \($0)" } }
    expect(leaked.isEmpty, "scope vectors not refused: \(leaked.joined(separator: "; "))")
    passed += scopeTable.count - leaked.count
    if ProcessInfo.processInfo.environment["PL3_VECTORS"] == "1" {
        for v in scopeTable { print("vector: \(v.name)") }
    }
    print("scope vectors: \(scopeTable.count - leaked.count) of \(scopeTable.count) refused")
}
