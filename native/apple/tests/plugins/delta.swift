// Lane DELTA (Rig 2.14.1): an update downloads only what changed (RigPluginDelta.swift). Here the zip's directory as what it
// is, bytes from the network: what is taken from it, and everything that has to be refused. `--delta` is one download, for
// test/unit/plugins/swift-unit.test.mjs, which has the servers.
import Foundation

private typealias Z = RigDeltaZip

func testDelta() {
    let a = Data(repeating: 1, count: 100_000), b = Data(repeating: 2, count: 200_000), c = Data(repeating: 3, count: 50_000)
    let zip = rawZip([("a.wav", a, 0o100644), ("b.wav", b, 0o100644), ("empty", Data(), 0o100644), ("c.wav", c, nil)])
    let size = Int64(zip.count)
    func dir(_ z: Data) -> Z.Directory? { Z.directory([UInt8](z.suffix(Z.tail)), size: Int64(z.count)) }
    func cd(_ z: Data, _ d: Z.Directory) -> [UInt8] { [UInt8](z[Int(d.offset)..<(Int(d.offset) + d.bytes)]) }
    guard let d = dir(zip), let es = Z.entries(cd(zip, d), d) else { return failures.append("delta: a plain zip") }
    expect(d.count == 4 && es.map(\.size) == [100_000, 200_000, 0, 50_000] && es.last?.end == d.offset, "delta: its files")
    for e in es {
        expect(e.header == zip[Int(e.start)..<Int(e.end - e.size)], "delta: what stands before a file's bytes is what the zip has")
    }
    // the parts: what is here isn't fetched; the parts and the directory cover the zip without a gap
    func plan(_ have: [Data]) -> (parts: [Z.Part], need: Int64) {
        let h = Set(have.map { Z.Print(size: Int64($0.count), crc: crc32($0)) })
        return Z.plan(es, have: { h.contains($0) })
    }
    func covers(_ parts: [Z.Part]) -> Bool {
        var at: Int64 = 0
        for p in parts {
            switch p {
            case .fetch(let r):
                if r.lowerBound != at { return false }
                at = r.upperBound
            case .here(let h, let f): at += Int64(h.count) + f.size
            }
        }
        return at == d.offset
    }
    for (have, need) in [([], d.offset), ([a, c], 200_035), ([a, b, c], 0), ([b], 150_070)] as [([Data], Int64)] {
        let p = plan(have)
        expect(covers(p.parts) && p.need == need, "delta: \(have.count) here: \(p.need), not \(need)")
    }
    expect(plan([Data(repeating: 9, count: 100_000)]).need == d.offset, "delta: the same size isn't the same file")
    // small gaps are fetched with their neighbours, and there are never too many requests
    let many = (0..<200).map { ("f\($0)", Data(repeating: UInt8($0), count: $0 % 2 == 0 ? 30 : 17_000 + $0), UInt32?.none) }
    let mz = rawZip(many), md = dir(mz)!, me = Z.entries(cd(mz, md), md)!
    let mp = Z.plan(me, have: { $0.size > 30 })
    let asks = mp.parts.filter { if case .fetch = $0 { return true } else { return false } }.count
    expect(asks == RigRanges.requestsMax && mp.need < md.offset, "delta: \(asks) requests")
    expect(Z.plan(me, have: { $0.size == 30 }).parts.count == 2, "delta: 30 bytes between two parts: one request (the first file is here)")
    // worth it?
    expect(RigRanges.worth(900 << 10, of: 188 << 20) && !RigRanges.worth(170 << 20, of: 172 << 20) && !RigRanges.worth(4 << 20, of: (4 << 20) + 9999), "delta: worth it")

    // untrusted: every byte of the directory and its end record changed, one at a time: refused, or a plan within the file
    func safe(_ z: Data) -> Bool {
        guard let d = dir(z) else { return true }
        guard d.offset >= 0, d.offset + Int64(d.bytes) <= Int64(z.count), d.bytes <= Z.directoryMax, d.count <= Z.entriesMax else { return false }
        guard let es = Z.entries(cd(z, d), d) else { return true }
        var at: Int64 = 0
        for p in Z.plan(es, have: { _ in true }).parts {
            switch p {
            case .fetch(let r):
                if r.lowerBound != at || r.upperBound > d.offset { return false }
                at = r.upperBound
            case .here(let h, let f): at += Int64(h.count) + f.size
            }
        }
        return at == d.offset
    }
    var wrong = 0
    for i in Int(d.offset)..<zip.count {
        for v in [0x00, 0x01, 0x7F, 0xFF] as [UInt8] {
            var z = zip
            z[i] = v
            if !safe(z) { wrong += 1 }
        }
    }
    expect(wrong == 0, "delta: \(wrong) damaged directories were believed")
    func set(_ at: Int, _ bytes: [UInt8]) -> Data {
        var z = zip
        z.replaceSubrange(at..<(at + bytes.count), with: bytes)
        return z
    }
    func entries(_ z: Data) -> [Z.Entry]? { dir(z).flatMap { Z.entries(cd(z, $0), $0) } }
    let first = Int(d.offset), eocd = zip.count - 22
    expect(entries(set(first + 42, [0xFF, 0xFF, 0xFF, 0xFF])) == nil, "delta: zip64 offset")
    expect(entries(set(first + 24, [0xFF, 0xFF, 0xFF, 0xFF])) == nil, "delta: zip64 size")
    expect(dir(set(eocd + 8, [0xFF, 0xFF, 0xFF, 0xFF])) == nil, "delta: zip64 count")
    expect(entries(set(first + 42, [9])) == nil, "delta: something before the first file")
    expect(entries(set(first + 20, [0, 0, 9])) == nil, "delta: a file that reaches into the next")
    expect(dir(set(eocd + 4, [1])) == nil, "delta: more than one disk")
    expect(dir(zip.dropLast()) == nil && dir(Data()) == nil && dir(Data(repeating: 0, count: 22)) == nil, "delta: no zip")
    expect(entries(set(first + 10, [8]))?.first.map { $0.header == nil } == true, "delta: a compressed file is fetched")
    expect(entries(set(first + 8, [8]))?.first.map { $0.header == nil } == true, "delta: sizes after the data: fetched")
    expect(size == d.offset + Int64(d.bytes) + 22, "delta: the test's zip")
}

/// `--delta <url> <base> <sha256> <size> <folder that is here, or -> <file> [cancel after … bytes, 0: at once]`: one download.
/// Prints {ok, error, total, got, asked (it wasn't known yet how much), ms, cpuMs, same (the file's own SHA-256)}.
func deltaRun(_ a: [String]) -> Never {
    RigUpdateDownloader.retryDelay = 0.05
    let file = URL(fileURLWithPath: a[5]), size = Int(a[3])!, stop = a.count > 6 ? Int64(a[6]) : nil
    let dl = RigPluginDownload(base: a[1], size: size, sha256: a[2], userAgent: "Worship-Rig",
                               source: a[4] == "-" ? nil : RigDeltaSource(dir: URL(fileURLWithPath: a[4])))
    var o: [String: Any] = ["asked": dl.asking], last: Int64 = 0, end = false, calls = 0
    let t = Date()
    dl.fetch(URL(string: a[0])!, to: file, progress: { got, total in
        last = got
        if got > total { o["over"] = true }
        if let stop, got >= stop, stop > 0 { dl.cancel() }
    }, done: { why in
        o["ok"] = why == nil
        o["error"] = why ?? NSNull()
        calls += 1
        end = true
    })
    if stop == 0 { dl.cancel() }
    while !end && Date().timeIntervalSince(t) < 120 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
    var u = rusage()
    getrusage(RUSAGE_SELF, &u)
    o["cpuMs"] = Int(u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000 + Int(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1000
    o["maxMB"] = Int(u.ru_maxrss) >> 20
    o["ms"] = Int(Date().timeIntervalSince(t) * 1000)
    RunLoop.main.run(until: Date().addingTimeInterval(0.2)) // nothing may come after the end
    o["calls"] = calls
    o["got"] = last
    o["total"] = dl.total
    o["same"] = (try? RigUpdateSums.sha256(of: file)) == a[2]
    o["left"] = FileManager.default.fileExists(atPath: file.path)
    print(String(decoding: try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]), as: UTF8.self))
    exit(0)
}
