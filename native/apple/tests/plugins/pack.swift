// Lane PLUGSOUNDS (Rig 2.8, D96): a plugin's own sampled sounds (RigPluginPack.swift): the manifest's words, what a folder in
// My Samples is, the zip and the folder beside the plugin, into place in one step, what a quit left, and the store's half.
import Darwin
import Foundation

private let fm = FileManager.default

func testPacks(_ scratch: String) {
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("pack-\(getpid())")
    try? fm.removeItem(at: root)
    try! fm.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    testPackWords()
    testPackLook(root.appendingPathComponent("look"))
    testPackZip(root.appendingPathComponent("zip"))
    testPackPlace(root.appendingPathComponent("place"))
    testManySounds()
    testSoundPacks(root.appendingPathComponent("soundpacks"))
    testPackBeside(root.appendingPathComponent("beside"))
    testPackStore(root.appendingPathComponent("store"))
}

private let v1 = ["manifest.json": "{\"instruments\":[1]}", "CREDITS.md": "by us", "bell/v0/C4.wav": "ding"]
private let v2 = ["manifest.json": "{\"instruments\":[1,2]}", "CREDITS.md": "by us", "bell/v0/C4.wav": "ding", "gong/v0/C2.wav": "dong"]

private func digest(_ f: [String: String]) -> String {
    RigPluginPack.digest(f.mapValues { RigPluginFiles.sha256Hex(Data($0.utf8)) })
}
private func write(_ dir: URL, _ f: [String: String]) {
    for (k, v) in f {
        let u = dir.appendingPathComponent(k)
        try! fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try! Data(v.utf8).write(to: u)
    }
}
private func words(_ f: [String: String] = v2, _ more: [String: Any] = [:]) -> [String: Any] {
    ["name": "Test sounds", "version": "2.0.0", "files": digest(f), "bytes": 40, "earlier": [digest(v1)]].merging(more) { $1 }
}
private func spec(_ f: [String: String] = v2, _ more: [String: Any] = [:]) -> RigPluginPackSpec {
    guard case .success(let s) = RigPluginPack.parse(words(f, more)) else { fatalError("spec") }
    return s
}

private func testPackWords() {
    let web: [String: Any] = ["url": "https://github.com/a/b/releases/download/v1/T.zip", "sha256": String(repeating: "a", count: 64),
                              "size": 155_000_000]
    expect(!spec().downloads && spec(v2, web).downloads && spec(v2, web).size == 155_000_000, "with and without a zip")
    for (why, more) in [("a path", ["name": "../x"]), ("a hidden name", ["name": ".x"]), ("a trailing dot", ["name": "x."]),
                        ("no name", ["name": 3]), ("version", ["version": "2"]), ("digest", ["files": "abc"]),
                        ("no bytes", ["bytes": 0]), ("true", ["bytes": true]), ("too much", ["bytes": 641 << 20]), ("earlier", ["earlier": ["x"]]),
                        ("half an address", ["url": web["url"]!]), ("too large a zip", web.merging(["size": 513 << 20]) { $1 }),
                        ("no zip", web.merging(["url": "https://github.com/a"]) { $1 }), ("unknown", ["folder": "x"])] as [(String, [String: Any])] {
        if case .success = RigPluginPack.parse(words(v2, more)) { failures.append("soundPack: \(why) was taken") }
    }
    // API 1.6's, an integration's, a signed one's or not
    func manifest(_ api: String, _ kind: String = "integration") -> String {
        var o: [String: Any] = ["api": api, "id": "org.example.p", "name": "P", "version": "1.0.0", "kind": kind, "minRig": "2.0.0",
                                "entry": "main.js", "author": "a", "license": "MIT", "permissions": [String: Any](), "soundPack": words()]
        o[kind] = kind == "importer" ? ["outputs": ["samples"]] : [String: Any]()
        if kind == "importer" { o["permissions"] = ["write": ["samples"]] }
        switch RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.8.0") {
        case .success(let m): return m.pack?.name ?? "none"
        case .failure(let e): return e.field
        }
    }
    expect(manifest("1.6") == "Test sounds" && manifest("1.5") == "soundPack" && manifest("1.6", "importer") == "soundPack",
           "soundPack: API 1.6, integrations")
    // what a plugin hears: its welcome says how things are by then, not when its run began; no event before that
    var now = "getting"
    let o: [String: Any] = ["api": "1.6", "id": "org.example.p", "name": "P", "version": "1.0.0", "kind": "integration", "minRig": "2.0.0",
                            "entry": "main.js", "author": "a", "license": "MIT", "permissions": ["songs": true],
                            "integration": [String: Any](), "soundPack": words()]
    guard case .success(let m) = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.8.0") else {
        return failures.append("soundPack: a plugin with songs")
    }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.8.0", extraMethods: ["soundPack.get"], soundPack: { ["state": now, "version": "1.0.0"] })
    _ = s.receive(up, now: 0)
    expect(s.packEvent(["state": "ready"]) == nil && s.instrumentsEvent() == nil, "soundPack: no event before the welcome")
    now = "ready"
    let w = sends(s.receive(msg(#"{"v":1,"t":"hello","api":"1.6","id":"org.example.p","version":"1.0.0"}"#), now: 0)).first
    let told = (w?["soundPack"] as? [String: Any])?["state"] as? String
    expect(told == "ready", "soundPack: in the welcome")
    // soundPack.get: only on the user's own input, once, within 2 s; only for a plugin that names sounds
    func get(_ s: RigPluginSession, _ i: Int, _ t: TimeInterval) -> String {
        let out = s.receive(msg(#"{"v":1,"t":"call","id":\#(i),"method":"soundPack.get","args":{}}"#), now: t)
        if out.contains(where: { if case .hostCall(_, "soundPack.get", _) = $0 { return true } else { return false } }) { return "asked" }
        return (sends(out).first?["error"] as? [String: Any])?["code"] as? String ?? "?"
    }
    expect(get(s, 1, 10) == "refused", "soundPack.get: not by itself")
    s.userInput(now: 20)
    expect([get(s, 2, 21), get(s, 3, 21.5)] == ["asked", "refused"], "soundPack.get: once per press")
    s.windowInput(now: 30)
    expect(get(s, 4, 32.5) == "refused", "soundPack.get: 2.5 s later")
    let heard = [s.packEvent(["state": "old"]), s.instrumentsEvent()].map { $0?["name"] as? String }
    expect(heard == ["soundPack.changed", "instruments.changed"], "soundPack: the events")
    // rigp computes the same (test/soundpack.test.mjs in the SDK)
    let known = ["a.txt": "a", "b/c.md": "c", "manifest.json": #"{"instruments":[1]}"#].mapValues { RigPluginFiles.sha256Hex(Data($0.utf8)) }
    expect(RigPluginPack.digest(known) == "5449edfa9c3501e431187780f883a2f7e09dabbadefd606254baf3cced8f2e5c", "the digest is rigp's")
    for (f, ok) in [("a/C4.m4a", true), ("manifest.json", true), ("CREDITS.md", true), ("a/run.sh", false), ("a/x", false),
                    ("songs/a.json", false), ("Songs/a.json", false), ("pack.json", false), ("a/pack.json", true), ("x.html", false)] {
        expect(RigPluginPack.allowed(f) == ok, "may a pack hold \(f)?")
    }
}

private func testPackLook(_ root: URL) {
    let d = root.appendingPathComponent("Test sounds")
    let s = spec()
    func look(_ r: RigPluginPackRecord? = nil, _ s: RigPluginPackSpec = spec()) -> RigPluginPack.Found { RigPluginPack.look(d, spec: s, record: r).found }
    expect(look() == .none, "nothing there")
    write(d, v2)
    write(d, [".DS_Store": "x", "bell/.DS_Store": "y"])
    let rec = RigPluginPack.look(d, spec: s, record: nil)
    expect(rec.found == .current && rec.record?.version == "2.0.0" && rec.record?.files.count == 4, "this version, put there by hand")
    expect(RigPluginPackRecord(rec.record?.json) == rec.record, "a record survives its file")
    expect(RigPluginPack.untouched(rec.record!), "nothing moved")
    // a later version of the plugin: ours, by the record or by the list of earlier ones
    let v3 = v2.merging(["bell/v0/C4.wav": "ting"]) { $1 }
    expect(look(rec.record, spec(v3, ["version": "3.0.0", "earlier": [String]()])) == .older, "older: Rig put it there")
    expect(look(nil, spec(v3, ["version": "3.0.0", "earlier": [digest(v2)]])) == .older, "older: a published one, by hand")
    expect(look(nil, spec(v3, ["version": "3.0.0", "earlier": [String]()])) == .changed, "nobody knows it: left alone")
    expect(look(rec.record, spec(v3, ["version": "1.9.0", "earlier": [String]()])) == .current, "a later one stays")
    // the user's hand in it
    write(d, ["bell/v0/D4.wav": "mine"])
    expect(look(rec.record) == .changed && !RigPluginPack.untouched(rec.record!), "a file more")
    try! fm.removeItem(at: d.appendingPathComponent("bell/v0/D4.wav"))
    expect(look(rec.record) == .current, "and as it was")
    write(d, ["gong/v0/C2.wav": "DONG"])
    expect(look(rec.record) == .changed, "another recording of the same length")
    write(d, ["gong/v0/C2.wav": "dong"])
    try! fm.removeItem(at: d.appendingPathComponent("gong"))
    expect(look(rec.record) == .changed, "a sound taken out")
    try! fm.removeItem(at: d)
    try! fm.createDirectory(at: d, withIntermediateDirectories: true)
    expect(look() == .older, "an empty folder is nobody's")
    try! fm.removeItem(at: d)
    write(root.appendingPathComponent("Elsewhere"), v1)
    try! fm.createSymbolicLink(at: d, withDestinationURL: root.appendingPathComponent("Elsewhere"))
    expect(look() == .changed, "a link is the user's arrangement")
}

private func zip(_ f: [String: String], folder: String = "Test sounds", more: [(String, Data, UInt32?)] = []) -> Data {
    rawZip(f.sorted { $0.key < $1.key }.map { ("\(folder)/\($0.key)", Data($0.value.utf8), 0o100600) } + more)
}

private func testPackZip(_ root: URL) {
    try! fm.createDirectory(at: root, withIntermediateDirectories: true)
    func unpack(_ d: Data, _ f: [String: String] = v2, sha: String? = nil, size: Int? = nil) -> (String, URL?) {
        let work = RigPluginPack.makeWork(root)!, z = work.appendingPathComponent("sounds.zip")
        try! d.write(to: z)
        let s = spec(f, ["url": "https://github.com/a/b.zip", "sha256": sha ?? RigPluginFiles.sha256Hex(d), "size": size ?? d.count])
        switch RigPluginPack.unpack(z, spec: s, work: work) {
        case .success(let r): return ("ok", r.0)
        case .failure(let e): return (e.code, nil)
        }
    }
    let good = zip(v2)
    let r = unpack(good)
    expect(r.0 == "ok" && r.1.map { (try? String(contentsOf: $0.appendingPathComponent("gong/v0/C2.wav"), encoding: .utf8)) == "dong" } == true, "unpacked")
    var st = stat()
    expect(lstat(r.1!.appendingPathComponent("gong/v0/C2.wav").path, &st) == 0 && st.st_mode & 0o777 == 0o644, "readable like any file")
    expect(unpack(good, sha: String(repeating: "0", count: 64)).0 == "checksum", "another zip")
    expect(unpack(good, size: good.count + 1).0 == "checksum", "cut short")
    expect(unpack(zip(v1)).0 == "checksum", "a zip that is signed for, with other files in it")
    expect(unpack(zip(v2, folder: "Other")).0 == "invalid", "another folder")
    for (why, n, mode) in [("up and out", "Test sounds/../x.wav", nil), ("a script", "Test sounds/run.sh", nil), ("a song", "Test sounds/songs/a.json", nil),
                           ("beside the folder", "x.wav", nil), ("a link", "Test sounds/l.wav", 0o120777), ("a hidden file", "Test sounds/.x.wav", nil)] as [(String, String, UInt32?)] {
        expect(unpack(zip(v2, more: [(n, Data("x".utf8), mode)])).0 == "invalid", "refused: \(why)")
    }
    expect(unpack(zip(v2, more: [("Test sounds/extra/C4.wav", Data("x".utf8), nil)])).0 == "checksum", "a file more than was signed")
    // what a quit left: only our own work folders
    write(root, ["Mine/a.wav": "x", ".rig-pack-notes/a.wav": "x"])
    RigPluginPack.leftovers(root)
    expect(try! fm.contentsOfDirectory(atPath: root.path).sorted() == [".rig-pack-notes", "Mine"], "leftovers go, nothing else")
    expect(RigPluginPack.room(100, free: 1 << 40) == nil && RigPluginPack.room(100, free: nil) == nil, "room enough")
    expect(RigPluginPack.room(310_000_000, free: 900_000_000)?.message.contains("310 MB") == true, "no room, in numbers")
}

private func testPackPlace(_ root: URL) {
    let to = root.appendingPathComponent("Test sounds")
    func staged(_ f: [String: String]) -> (URL, URL) {
        let w = RigPluginPack.makeWork(root)!, d = w.appendingPathComponent("unzipped/Test sounds")
        write(d, f)
        return (d, w)
    }
    var (d, w) = staged(v1)
    expect(RigPluginPack.place(d, to: to) == nil && RigPluginPack.contents(to)?.digest == digest(v1), "new")
    (d, w) = staged(v2)
    expect(RigPluginPack.place(d, to: to) == nil && RigPluginPack.contents(to)?.digest == digest(v2), "swapped")
    expect(RigPluginPack.contents(d)?.digest == digest(v1), "the old one is where the new one was, and goes with it")
    try! fm.removeItem(at: w)
    expect(RigPluginPack.place(root.appendingPathComponent("gone"), to: to) != nil && RigPluginPack.contents(to)?.digest == digest(v2),
           "nothing to put there: what is there stays")
}

private func testPackBeside(_ root: URL) {
    write(root, ["Down/Amb/manifest.json": "{\"api\":\"1.6\",\"kind\":\"integration\"}", "Down/Test sounds/manifest.json": "{\"instruments\":[1]}",
                 "Two/A/manifest.json": "{\"api\":\"1.6\"}", "Two/B/manifest.json": "{\"api\":\"1.6\"}"])
    func pick(_ p: String) -> String {
        switch RigPluginPack.pluginFolder(root.appendingPathComponent(p)) {
        case .success(let u): return u.lastPathComponent
        case .failure(let e): return e.message
        }
    }
    expect(pick("Down/Amb") == "Amb" && pick("Down") == "Amb", "the plugin's folder, or the one above it")
    expect(pick("Down/Test sounds").contains("folder of sounds"), "the sounds' folder: \(pick("Down/Test sounds"))")
    expect(pick("Two") == "Two", "two plugins: which one isn't ours to say")
    let from = root.appendingPathComponent("Beside/Test sounds")
    write(from, v2)
    write(from, [".DS_Store": "x"])
    let w = RigPluginPack.makeWork(root)!
    if case .success(let r)? = RigPluginPack.copy(from, spec: spec(), work: w) {
        expect(r.1.digest == digest(v2) && !fm.fileExists(atPath: r.0.appendingPathComponent(".DS_Store").path), "copied, without Finder's files")
    } else { failures.append("the folder beside it") }
    write(from, ["bell/v0/C4.wav": "Ding"])
    expect(RigPluginPack.copy(from, spec: spec(), work: RigPluginPack.makeWork(root)!) == nil, "not what the plugin names")
}

private func testPackStore(_ root: URL) {
    addUnitKey()
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false), src = root.appendingPathComponent("src")
    let id = "org.example.pack"
    func install(_ v: String) {
        writePlugin(src, id: id, version: v, perms: ["notify": true])
        _ = try! store.install(from: src, rigVersion: "2.8.0")
    }
    install("1.0.0")
    let r = RigPluginPackRecord(name: "Test sounds", version: "1.0.0", digest: digest(v1), dir: "/x/Test sounds",
                                files: ["a.wav": .init(size: 3, mtime: 1_766_000_000_123_456_789, sha: digest(v1))])
    store.setPackRecord(id, r)
    store.setPackWanted(id, true)
    install("1.1.0")
    let again = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    expect(again.packRecord(id) == r && store.packWanted(id) == true, "an update keeps the record, to the nanosecond, and the user's yes")
    try! store.remove(id)
    expect(store.packRecord(id) == nil && store.packWanted(id) == nil, "Remove forgets both")
}

/// PACKS (D100): a sound pack by itself: installed from the catalogue only, signed; the catalogue's own list for it.
func testSoundPacks(_ root: URL) {
    addUnitKey()
    let id = "org.example.grand"
    let zip: [String: Any] = ["url": "https://github.com/a/b/releases/download/v1/G.zip", "sha256": String(repeating: "a", count: 64), "size": 112_000_000]
    func write(_ d: URL, _ more: [String: Any] = [:], sign: Bool = true) {
        try? FileManager.default.removeItem(at: d)
        try! FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        let pack = words(v2, zip)
        let o: [String: Any] = ["api": "1.7", "id": id, "name": "Grand", "version": "1.0.0", "kind": "content", "minRig": "2.0.0", "author": "a",
                                "license": "CC-BY-4.0", "permissions": [String: Any](), "soundPack": pack]
        writeJSON(o.merging(more) { $1 }, d.appendingPathComponent("manifest.json"))
        if sign { signFolder(d, id: id) }
    }
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false), src = root.appendingPathComponent("src")
    func stage(_ signed: Bool) -> String {
        do {
            let s = try store.stage(from: src, rigVersion: "2.9.0", requireSigned: signed)
            let p = try store.commit(s, origin: "catalogue")
            return p.manifest.entry == nil && p.manifest.pack?.downloads == true ? "installed" : "?"
        } catch { return (error as? RigPluginFilesError)?.message ?? "\(error)" }
    }
    write(src)
    expect(stage(true) == "installed", "a sound pack from the catalogue")
    expect(stage(false).contains("More sounds"), "not from a folder")
    write(src, ["content": ["samples": ["a"]]])
    expect(stage(true).contains("content"), "nothing beside its sounds: \(stage(true))")
    write(src, ["entry": "main.js"])
    expect(stage(true).contains("runs no code"), "no code")

    // the catalogue's own list
    func entry(_ i: String, _ more: [String: Any]) -> [String: Any] {
        var e = catalogEntry(i, "1.0.0", minRig: "2.9.0")
        e["kind"] = "content"
        e["soundPack"] = ["name": "Grand", "version": "1.0.0", "size": 112_000_000]
        return e.merging(more) { $1 }
    }
    func parse(_ packs: Any, _ plugins: [[String: Any]]? = nil) -> Result<RigPluginCatalog, RigPluginCatalogError> {
        var d = catalogDoc(plugins: plugins)
        d["packs"] = packs
        return RigPluginCatalog.parse(signCatalog(d))
    }
    let two = [entry("org.example.z", ["group": "grand", "label": "Full"]), entry("org.example.a", ["group": "grand", "label": "Small"])]
    guard case .success(let c) = parse(two) else { return failures.append("packs: \(parse(two))") }
    let rows = c.packOffers(installed: ["org.example.a": "1.0.0"], rigVersion: "2.9.0")
    expect(rows.map { "\($0["id"]!) \($0["group"]!) \($0["label"]!) \($0["state"]!) \($0["size"]!)" }
        == ["org.example.z grand Full install 112000000", "org.example.a grand Small installed 112000000"], "in the catalogue's order: \(rows)")
    expect(c.offers(installed: [:], rigVersion: "2.9.0").count == 1, "none of them among the plugins")
    expect(c.packOffers(installed: [:], rigVersion: "2.8.0").isEmpty, "one that needs a later Rig isn't offered")
    expect(c.installCheck("org.example.z", installed: nil, rigVersion: "2.9.0") == nil
        && c.update("org.example.z", installed: "0.9.0", rigVersion: "2.9.0")?.version == "1.0.0", "installed and updated as a plugin is")
    for (why, bad) in [("a plugin", [catalogEntry("org.example.p", "1.0.0")]), ("no soundPack", [entry("org.example.z", ["soundPack": NSNull()])]),
                       ("half a group", [entry("org.example.z", ["group": "grand"])]), ("twice", [two[0], two[0]]),
                       ("in both lists", [entry("com.ryanmye.setflow", [:])])] as [(String, [[String: Any]])] {
        if case .success = parse(bad) { failures.append("packs: \(why) was taken") }
    }
}

/// D95: 320 recordings: the manifest may be 192 KiB and the list's answer 256 KiB, both from API 1.6 only.
func testManySounds() {
    func manifest(_ api: String, _ n: Int, pad: Int = 0) -> Result<RigPluginManifest, RigPluginManifestError> {
        let sounds = (0..<n).map { ["id": "s\($0)", "file": "sounds/s\($0).m4a", "label": String(repeating: "\u{1F30A}", count: 64),
                                    "credit": String(repeating: "c", count: 200)] }
        let o: [String: Any] = ["api": api, "id": "org.example.p", "name": "P", "version": "1.0.0", "kind": "integration", "minRig": "2.0.0",
                                "entry": "main.js", "author": "a", "license": "MIT", "permissions": ["sounds": true],
                                "integration": [String: Any](), "sounds": sounds]
        var d = try! JSONSerialization.data(withJSONObject: o)
        if pad > d.count { d += Data(repeating: 0x20, count: pad - d.count) }
        return RigPluginManifest.parse(d, rigVersion: "2.8.0")
    }
    func code(_ r: Result<RigPluginManifest, RigPluginManifestError>) -> String {
        if case .failure(let e) = r { return e.code } else { return "ok" }
    }
    expect(code(manifest("1.6", 32, pad: 192 << 10)) == "ok", "a manifest of 192 KiB from API 1.6")
    expect(code(manifest("1.6", 32, pad: 192 << 10 + 1)) == "too-large", "and no more")
    expect(code(manifest("1.5", 32, pad: 64 << 10 + 1)) == "too-large", "64 KiB below API 1.6")
    for (api, n, ok) in [("1.6", 200, true), ("1.5", 60, false)] {
        guard case .success(let m) = manifest(api, n) else { failures.append("many sounds: \(api)"); continue }
        let row: [String: Any] = ["id": "u-" + String(repeating: "a", count: 30), "label": String(repeating: "\u{1F30A}", count: 64),
                                  "user": true, "loop": true, "duration": 899.123456789, "bytes": 320 << 20, "playing": false, "missing": true]
        let answer: [String: Any] = ["v": 1, "t": "result", "id": "c1", "ok": true,
                                     "value": ["sounds": [Any](repeating: row, count: 420), "used": 1 << 30, "quota": 1 << 30]]
        let most = RigPluginSession.mostBytes(answer, m, RigPluginLimits())
        let sent = RigPluginSession.wire(answer, maxBytes: most).data.map { String(decoding: $0, as: UTF8.self) } ?? ""
        expect(sent.contains("\"ok\":true") == ok, "the longest list there can be, API \(api)")
        expect(RigPluginSession.mostBytes(["t": "event"], m, RigPluginLimits()) == 64 << 10, "an event stays at 64 KiB")
    }
}

/// `plugin-unit --install <plugin folder> <new folder> [test key]`: how long Rig takes over a real plugin: the install, each load after it,
/// the list, and the answer to sounds.list.
func installFile(_ from: String, _ to: String, key: String?) -> Never {
    if let key { RigPluginKeys.addTestKey(spec: key) }
    func ms(_ n: Int = 1, _ f: () -> Void) -> String {
        let t = Date()
        for _ in 0..<n { f() }
        return String(format: "%.2f ms", Date().timeIntervalSince(t) * 1000 / Double(n))
    }
    let s = RigPluginStore(root: URL(fileURLWithPath: to), persist: false)
    var id = "", why = ""
    let took = ms { do { id = try s.install(from: URL(fileURLWithPath: from), rigVersion: "2.8.0").id } catch { why = "\(error)" } }
    guard !id.isEmpty, case .success(let p) = s.load(id, rigVersion: "2.8.0") else { print("refused: \(why)"); exit(1) }
    print("\(p.manifest.sounds.count) sounds, \(p.files.count) files\(p.signed ? ", signed" : ""): install \(took), load \(ms(50) { _ = s.load(id, rigVersion: "2.8.0") }), "
        + "list \(ms(50) { _ = s.list(rigVersion: "2.8.0") })")
    exit(0)
}

/// `plugin-unit --sound-pack <zip> <soundPack.json> <work folder>`: a zip that rigp made, as Rig unpacks it.
func packFile(_ zip: String, _ words: String, _ work: String) -> Never {
    let w = URL(fileURLWithPath: work), t = Date()
    guard let o = try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: words))),
          case .success(let s) = RigPluginPack.parse(o) else { print("the block was refused"); exit(1) }
    switch RigPluginPack.unpack(URL(fileURLWithPath: zip), spec: s, work: w) {
    case .failure(let e): print("refused: \(e.message)"); exit(1)
    case .success(let (_, c)): print("ok \(c.files.count) files, \(c.bytes) bytes, \(Int(Date().timeIntervalSince(t) * 1000)) ms"); exit(0)
    }
}
