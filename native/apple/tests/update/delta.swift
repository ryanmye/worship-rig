// Lane DELTA (Rig 2.14.2): Rig's own update downloads only what changed (RigUpdateDelta.swift). Here the list of the new app's
// files: what is taken from it and what is refused. `--app-delta` puts one app together, for
// test/unit/native-shell/update-install.test.mjs, which has the servers.
import Foundation

private let sha = String(repeating: "ab", count: 32)

/// A list as app-list.mjs writes it, `change`d.
private func made(_ change: (inout [String: Any]) -> Void = { _ in }) -> RigAppList? {
    var o: [String: Any] = [
        "schema": 1, "version": "2.14.3", "app": "Worship Rig.app", "zip": ["name": "Z.zip", "size": 9000, "sha256": sha] as [String: Any],
        "folders": [["Contents", "755"], ["Contents/MacOS", "755"]],
        "files": [["Contents/MacOS/Worship Rig", "755", 5000, sha, 100, 2000, 8], ["Contents/Info.plist", "644", 300, sha, 2200, 300, 0]] as [[Any]],
        "links": [["Contents/Current", "MacOS/Worship Rig"]],
    ]
    change(&o)
    let u = scratch.appendingPathComponent("list.json")
    try! JSONSerialization.data(withJSONObject: o).write(to: u)
    try? fm.removeItem(at: scratch.appendingPathComponent("list.json.gz"))
    run("/usr/bin/gzip", ["-k", u.path])
    return RigAppList.read(try! Data(contentsOf: scratch.appendingPathComponent("list.json.gz")), version: "2.14.3", zip: "Z.zip", sha: sha)
}

func testAppList() {
    let l = made()
    expect(l?.files.count == 2 && l?.folders.count == 2 && l?.links.count == 1 && l?.zipSize == 9000 && l?.files.first?.mode == 0o755
           && l?.files.first?.deflated == true && l?.files.last?.deflated == false, "a list")
    func file(_ i: Int, _ v: Any) -> (inout [String: Any]) -> Void {
        { o in
            var f = o["files"] as! [[Any]]
            f[0][i] = v
            o["files"] = f
        }
    }
    func more(_ k: String, _ v: [Any]) -> (inout [String: Any]) -> Void { { o in o[k] = (o[k] as! [[Any]]) + [v] } }
    let bad: [(String, (inout [String: Any]) -> Void)] = [
        ("another schema", { $0["schema"] = 2 }), ("another version", { $0["version"] = "2.14.4" }),
        ("another zip", { $0["zip"] = ["name": "Z.zip", "size": 9000, "sha256": String(repeating: "0", count: 64)] as [String: Any] }),
        ("another zip's name", { $0["zip"] = ["name": "Y.zip", "size": 9000, "sha256": sha] as [String: Any] }),
        ("no app", { $0["app"] = "Worship Rig" }), ("an app elsewhere", { $0["app"] = "../Worship Rig.app" }), ("no files", { $0["files"] = [[Any]]() }),
        ("up", file(0, "../x")), ("up in the middle", file(0, "Contents/../../x")), ("absolute", file(0, "/tmp/x")), ("empty part", file(0, "Contents//x")),
        ("a dot", file(0, "./x")), ("a control character", file(0, "Contents/a\nb")), ("no name", file(0, "")), ("a number for a name", file(0, 3)),
        ("in no folder of the list", file(0, "Other/x")), ("in a link", file(0, "Contents/Current/x")),
        ("twice, in another case", file(0, "Contents/INFO.plist")), ("a file that is a folder", file(0, "Contents/MacOS")),
        ("setuid", file(1, "4755")), ("no mode", file(1, "x")), ("unreadable", file(1, "044")), ("a mode in decimal", file(1, 755)),
        ("less than nothing", file(2, -1)), ("a part of a byte", file(2, 1.5)), ("too large", file(2, 1 << 40)), ("yes", file(2, true)),
        ("no hash", file(3, "ab")), ("behind the zip", file(4, 8000)), ("over the next", file(4, 500)), ("an odd method", file(6, 12)),
        ("stored, another size", file(6, 0)), ("a short row", { $0["files"] = [["a", "644", 1]] as [[Any]] }),
        ("a folder before the one it is in", { $0["folders"] = [["Contents/MacOS", "755"], ["Contents", "755"]] }),
        ("a link out", more("links", ["Contents/l", "../../x"])), ("a link to somewhere", more("links", ["Contents/l", "/etc/passwd"])),
        ("a link to nothing", more("links", ["Contents/l", ""])),
    ]
    for (what, change) in bad { expect(made(change) == nil, "a list with \(what)") }
    expect(made(more("links", ["Contents/MacOS/l", "../Info.plist"])) != nil, "a link within the app")
    let gz = try! Data(contentsOf: scratch.appendingPathComponent("list.json.gz"))
    expect(RigInflate.gunzip(gz, max: 100) == nil, "no more than allowed is unpacked")
    expect(RigInflate.gunzip(gz.dropLast(9), max: 1 << 20) == nil && RigInflate.gunzip(gz + [0], max: 1 << 20) == nil
           && RigInflate.gunzip(Data("nothing".utf8), max: 1 << 20) == nil, "cut off, longer, or no gzip")

    // the release has the list or not
    let with = ["Worship-Rig-arm64.dmg", "Worship-Rig-arm64.zip", "Worship-Rig-arm64.files.gz", "SHA256SUMS"]
    if case .success(let r) = RigUpdateRelease.pick(data([rel("v2.14.3", assets: with)]), current: "2.14.2") {
        expect(r.listURL?.absoluteString.hasSuffix("/v2.14.3/Worship-Rig-arm64.files.gz") == true && r.listDigest == nil, "its list")
    } else { expect(false, "a release with a list") }
    if case .success(let r) = RigUpdateRelease.pick(data([rel("v2.14.3")]), current: "2.14.2") {
        expect(r.listURL == nil, "a release without one")
    } else { expect(false, "a release without a list") }
}

/// `--app-delta <zip url> <base> <list.gz> <version> <the app that is here> <folder> [cancel after … bytes, 0: at once]`.
/// Prints {end, got, total, ms, cpuMs, maxMB, left, calls}.
func appDeltaRun(_ a: [String]) -> Never {
    RigUpdateDownloader.retryDelay = 0.05
    let url = URL(string: a[0])!, folder = URL(fileURLWithPath: a[5]), gz = try! Data(contentsOf: URL(fileURLWithPath: a[2]))
    let o = try! JSONSerialization.jsonObject(with: RigInflate.gunzip(gz, max: 1 << 30)!) as! [String: Any], z = o["zip"] as! [String: Any]
    var out: [String: Any] = [:]
    func say() -> Never {
        print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), as: UTF8.self))
        exit(0)
    }
    guard let list = RigAppList.read(gz, version: a[3], zip: z["name"] as! String, sha: z["sha256"] as! String) else {
        out = ["end": "refused", "calls": 1, "left": fm.fileExists(atPath: folder.path)]
        say()
    }
    let host = RigUpdateDownloader(base: a[1], maxBytes: 1), stop = a.count > 6 ? Int64(a[6]) : nil
    let d = RigAppDelta(list, url: url, installed: URL(fileURLWithPath: a[4]), to: folder, before: Int64(gz.count), userAgent: "Worship-Rig",
                        allowed: { host.allowed($0) })
    var calls = 0, t = Date()
    let t0 = t
    d.start(progress: { got, total in
        out["got"] = got
        out["total"] = total
        if let stop, stop > 0, got >= stop { d.cancel() }
    }) { end in
        switch end {
        case .made: out["end"] = "made"
        case .cancelled: out["end"] = "cancelled"
        case .whole(let why): out["end"] = "whole: \(why)"
        }
        calls += 1
        t = Date()
    }
    if stop == 0 { d.cancel() }
    while calls == 0 && Date().timeIntervalSince(t0) < 120 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
    var u = rusage()
    getrusage(RUSAGE_SELF, &u)
    out["cpuMs"] = Int(u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000 + Int(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1000
    out["maxMB"] = Int(u.ru_maxrss) >> 20
    out["ms"] = Int(t.timeIntervalSince(t0) * 1000)
    RunLoop.main.run(until: Date().addingTimeInterval(0.2))
    out["calls"] = calls
    out["left"] = fm.fileExists(atPath: folder.path)
    say()
}
