// Lane PLUGINS21 (2.1): unit tests for RigPluginSigning.swift (canonical JSON, pinned keys, SIGNATURE.json, the zip
// check), RigPluginCatalog.swift (the signed catalogue, seq, revocations, offers, the package) and the store's signed
// install (RigPluginStore.stage / load), plus RigUpdateInstall.swift's download host allowlist. Throwaway keys only:
// each run makes its own (CryptoKit here, node:crypto in test/unit/plugins/swift-unit.test.mjs); the real private
// keys are never read. Called from main.swift; `--sign-vectors` and `--catalog-e2e` are its node-driven modes.
import CryptoKit
import Foundation

// MARK: helpers

let unitKey = Curve25519.Signing.PrivateKey()
let otherKey = Curve25519.Signing.PrivateKey()

func addUnitKey() {
    RigPluginKeys.addTestKey(id: "test-unit", base64: unitKey.publicKey.rawRepresentation.base64EncodedString())
}

func writeJSON(_ o: Any, _ url: URL) {
    try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]).write(to: url)
}

/// A small integration plugin folder.
func makePluginFolder(_ dir: URL, id: String, version: String = "1.0.0") {
    let fm = FileManager.default
    try? fm.removeItem(at: dir)
    try! fm.createDirectory(at: dir.appendingPathComponent("lib"), withIntermediateDirectories: true)
    let man: [String: Any] = ["api": "1.0", "id": id, "name": "Signed", "version": version, "kind": "integration",
                              "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                              "permissions": ["notify": true], "integration": [String: Any]()]
    writeJSON(man, dir.appendingPathComponent("manifest.json"))
    try! Data("import './lib/x.js';\n".utf8).write(to: dir.appendingPathComponent("main.js"))
    try! Data("export const x = 1;\n".utf8).write(to: dir.appendingPathComponent("lib/x.js"))
}

/// SIGNATURE.json for every regular file under `dir` (except itself), signed by `key` as `keyId`.
func signFolder(_ dir: URL, id: String, version: String = "1.0.0", key: Curve25519.Signing.PrivateKey = unitKey,
                keyId: String = "test-unit", skip: Set<String> = []) {
    let listing = try! RigPluginFiles.list(dir)
    var files: [String: String] = [:]
    for f in listing.files where f != RigPluginSignature.fileName && !skip.contains(f) {
        files[f] = RigPluginFiles.sha256Hex(try! Data(contentsOf: dir.appendingPathComponent(f)))
    }
    let msg = RigPluginSignature.message(id: id, version: version, files: files)!
    let sig = try! key.signature(for: msg)
    writeJSON(["alg": "ed25519", "keyId": keyId, "files": files, "sig": sig.base64EncodedString()],
              dir.appendingPathComponent(RigPluginSignature.fileName))
}

func stageError(_ store: RigPluginStore, _ dir: URL, requireSigned: Bool = false) -> String? {
    do {
        let s = try store.stage(from: dir, rigVersion: "2.1.0", requireSigned: requireSigned)
        store.discard(s)
        return nil
    } catch let e as RigPluginFilesError {
        return e.message
    } catch {
        return "\(error)"
    }
}

/// A signed catalogue's bytes: `o` plus `sig` over its canonical JSON.
func signCatalog(_ o: [String: Any], key: Curve25519.Signing.PrivateKey = unitKey) -> Data {
    let sig = try! key.signature(for: RigCanonicalJSON.encode(o)!)
    var all = o
    all["sig"] = sig.base64EncodedString()
    return try! JSONSerialization.data(withJSONObject: all)
}

func catalogDoc(seq: Int = 3, plugins: [[String: Any]]? = nil, revoked: [[String: Any]] = []) -> [String: Any] {
    ["seq": seq, "generated": "2026-12-19T10:00:00Z", "keyId": "test-unit",
     "plugins": plugins ?? [catalogEntry("com.ryanmye.setflow", "1.0.0", minRig: "2.1.0")], "revoked": revoked]
}

func catalogEntry(_ id: String, _ version: String, minRig: String = "2.0.0",
                  url: String = "https://github.com/ryanmye/worship-rig-setflow/releases/download/v1.0.0/x.zip")
    -> [String: Any] {
    ["id": id, "name": "SetFlow", "version": version, "minRig": minRig, "description": "Follow SetFlow",
     "kind": "integration", "zip": ["url": url, "sha256": String(repeating: "a", count: 64), "size": 1234],
     "permissionsSummary": ["Connect to SetFlow on your network"]]
}

/// A stored (uncompressed) zip of `entries` (name, bytes, unix mode or nil), written by hand so a test can hold
/// names and types no zip tool makes.
func rawZip(_ entries: [(String, Data, UInt32?)]) -> Data {
    var out = Data()
    var cd = Data()
    func le16(_ v: Int) -> Data { Data([UInt8(v & 0xFF), UInt8(v >> 8 & 0xFF)]) }
    func le32(_ v: UInt32) -> Data { Data([UInt8(v & 0xFF), UInt8(v >> 8 & 0xFF), UInt8(v >> 16 & 0xFF), UInt8(v >> 24)]) }
    for (name, data, mode) in entries {
        let n = Data(name.utf8)
        let crc = crc32(data)
        let size = UInt32(data.count)
        let off = UInt32(out.count)
        let local: [Data] = [le32(0x0403_4B50), le16(20), le16(0), le16(0), le16(0), le16(0), le32(crc), le32(size),
                             le32(size), le16(n.count), le16(0), n, data]
        local.forEach { out.append($0) }
        let made: Int = mode == nil ? 20 : (3 << 8 | 20)
        let attrs: UInt32 = (mode ?? 0) << 16
        let central: [Data] = [le32(0x0201_4B50), le16(made), le16(20), le16(0), le16(0), le16(0), le16(0), le32(crc),
                               le32(size), le32(size), le16(n.count), le16(0), le16(0), le16(0), le16(0), le32(attrs),
                               le32(off), n]
        central.forEach { cd.append($0) }
    }
    let cdOff = UInt32(out.count)
    out.append(cd)
    let end: [Data] = [le32(0x0605_4B50), le16(0), le16(0), le16(entries.count), le16(entries.count),
                       le32(UInt32(cd.count)), le32(cdOff), le16(0)]
    end.forEach { out.append($0) }
    return out
}

func crc32(_ d: Data) -> UInt32 {
    var c: UInt32 = 0xFFFF_FFFF
    for b in d {
        c ^= UInt32(b)
        for _ in 0..<8 { c = (c >> 1) ^ (0xEDB8_8320 & (0 &- (c & 1))) }
    }
    return ~c
}

// MARK: tests

func testCanonical() {
    let v: [String: Any] = ["b": 1, "a": [true, false, NSNull(), "x\"\\\n\u{01}\té/\u{2028}"], "c": ["z": 2, "y": [:]]]
    let got = RigCanonicalJSON.encode(v).map { String(decoding: $0, as: UTF8.self) }
    expect(got == "{\"a\":[true,false,null,\"x\\\"\\\\\\n\\u0001\\té/\u{2028}\"],\"b\":1,\"c\":{\"y\":{},\"z\":2}}",
           "canonical: \(got ?? "nil")")
    expect(RigCanonicalJSON.encode(["x": 1.5]) == nil, "a fraction has no canonical form")
    expect(RigCanonicalJSON.encode(["x": 9_007_199_254_740_992.0]) == nil, "past 2^53 - 1")
    expect(RigCanonicalJSON.encode(["x": 2.0]).map { String(decoding: $0, as: UTF8.self) } == "{\"x\":2}",
           "2.0 is 2 (JSON.stringify(JSON.parse('2.0')))")
    expect(RigCanonicalJSON.encode(["x": Double.nan]) == nil, "NaN")
    expect(RigCanonicalJSON.encode(["x": -3]).map { String(decoding: $0, as: UTF8.self) } == "{\"x\":-3}", "negative")
    // UTF-16 order (JavaScript's sort): U+1F600 (D83D …) sorts before U+FF61, unlike code-point order
    let k = RigCanonicalJSON.sortedKeys(["\u{FF61}", "\u{1F600}", "b", "B", "a"])
    expect(k == ["B", "a", "b", "\u{1F600}", "\u{FF61}"], "UTF-16 key order: \(k)")
    // through JSONSerialization (as the catalogue is read): booleans stay booleans, 1 stays 1
    let parsed = try! JSONSerialization.jsonObject(with: Data("{\"t\":true,\"one\":1,\"f\":1.0}".utf8))
    expect(RigCanonicalJSON.encode(parsed).map { String(decoding: $0, as: UTF8.self) }
           == "{\"f\":1,\"one\":1,\"t\":true}", "parsed values")
}

func testKeys() {
    expect(RigPluginKeys.key("rig-2026-a") != nil && RigPluginKeys.key("rig-2026-b") != nil, "both pinned keys load")
    expect(RigPluginKeys.isPinned("rig-2026-a") && !RigPluginKeys.isPinned("test-unit"), "pinned ids")
    let pub = unitKey.publicKey.rawRepresentation.base64EncodedString()
    expect(!RigPluginKeys.addTestKey(id: "rig-2026-a", base64: pub), "a test key can't take a pinned id")
    expect(!RigPluginKeys.addTestKey(id: "evil", base64: pub), "a test key's id starts with test-")
    expect(!RigPluginKeys.addTestKey(id: "test-short", base64: "AAAA"), "not 32 bytes")
    expect(RigPluginKeys.key("test-nobody") == nil, "unknown id")
    let msg = Data("m".utf8)
    let sig = try! unitKey.signature(for: msg)
    addUnitKey()
    expect(RigPluginKeys.verify(sig, of: msg, keyId: "test-unit") == nil, "a good signature")
    expect(RigPluginKeys.verify(sig, of: Data("n".utf8), keyId: "test-unit") != nil, "another message")
    expect(RigPluginKeys.verify(sig, of: msg, keyId: "rig-2026-a") != nil, "the pinned key didn't sign it")
}

func testSignedInstall(_ scratch: String) {
    addUnitKey()
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("signed-\(getpid())")
    try? fm.removeItem(at: root)
    defer { try? fm.removeItem(at: root) }
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    let src = root.appendingPathComponent("src")
    let id = "com.ryanmye.signed"

    // the reserved id, unsigned: refused (2.1); another id unsigned: installs, not signed
    makePluginFolder(src, id: id)
    expect(stageError(store, src)?.contains("reserved") == true, "com.ryanmye.* unsigned is refused")
    expect(stageError(store, src, requireSigned: true)?.contains("not signed") == true, "the catalogue needs a signature")
    makePluginFolder(src, id: "org.example.free")
    if let p = try? store.install(from: src, rigVersion: "2.1.0") {
        expect(!p.signed && p.keyId == nil, "an unsigned install is unsigned")
        expect(store.load(p.id, rigVersion: "2.1.0").map(\.signed) == .success(false), "loads unsigned")
    } else {
        failures.append("an unsigned folder of another id did not install")
    }

    // signed: installs signed, loads signed, SIGNATURE.json beside it but never served
    makePluginFolder(src, id: id)
    signFolder(src, id: id)
    var installed: RigInstalledPlugin?
    do { installed = try store.commit(try store.stage(from: src, rigVersion: "2.1.0", requireSigned: true),
                                      origin: "catalogue") } catch { failures.append("signed install: \(error)") }
    expect(installed?.signed == true && installed?.keyId == "test-unit", "signed by test-unit")
    expect(installed.map { Set($0.files.keys) } == ["manifest.json", "main.js", "lib/x.js"],
           "files: what was signed, SIGNATURE.json not among them: \(installed.map { $0.files.keys.sorted() } ?? [])")
    let vdir = root.appendingPathComponent("Plugins/\(id)/1.0.0")
    expect(fm.fileExists(atPath: vdir.appendingPathComponent(RigPluginSignature.fileName).path),
           "SIGNATURE.json is kept beside it")
    expect(store.origin(id) == "catalogue" && store.source(id) == nil, "origin catalogue, no Reload source")
    if case .success(let p) = store.load(id, rigVersion: "2.1.0") {
        expect(p.signed && p.keyId == "test-unit", "loads signed")
    } else {
        failures.append("the signed plugin did not load")
    }
    // served only while each file still hashes to its signed value (the scheme handler's read)
    let mainSha = installed?.files["main.js"] ?? ""
    expect(RigPluginFiles.readVerified(vdir, "main.js", sha: mainSha) != nil, "served while unchanged")
    try! Data("evil();\n".utf8).write(to: vdir.appendingPathComponent("main.js"))
    expect(RigPluginFiles.readVerified(vdir, "main.js", sha: mainSha) == nil, "a tampered installed file isn't served")
    // installed.json claims are checked: a file added to the record, or an unknown key, fails the load
    let recURL = root.appendingPathComponent("Plugins/\(id)/installed.json")
    let recOrig = try! Data(contentsOf: recURL)
    var rec = try! JSONSerialization.jsonObject(with: recOrig) as! [String: Any]
    var files = rec["files"] as! [String: String]
    files["extra.js"] = String(repeating: "0", count: 64)
    rec["files"] = files
    writeJSON(rec, recURL)
    if case .failure(let e) = store.load(id, rigVersion: "2.1.0") {
        expect(e.code == "bad-signature", "an edited record: \(e.message)")
    } else {
        failures.append("an edited installed.json still loaded as signed")
    }
    try! recOrig.write(to: recURL)
    RigPluginKeys.removeTestKeys()
    if case .failure(let e) = store.load(id, rigVersion: "2.1.0") {
        expect(e.message.contains("doesn't know"), "a key no longer trusted: \(e.message)")
    } else {
        failures.append("a plugin signed by a key no longer trusted still loaded")
    }
    addUnitKey()

    // refusals before anything is installed
    func refused(_ what: String, _ want: String, _ prep: () -> Void) {
        makePluginFolder(src, id: id, version: "1.1.0")
        prep()
        let e = stageError(store, src, requireSigned: true)
        expect(e?.contains(want) == true, "\(what): \(e ?? "accepted")")
    }
    refused("a tampered file", "doesn't match its signed hash") {
        signFolder(src, id: id, version: "1.1.0")
        try! Data("changed();\n".utf8).write(to: src.appendingPathComponent("main.js"))
    }
    refused("an unlisted file", "extra.js is not listed") {
        signFolder(src, id: id, version: "1.1.0")
        try! Data("x".utf8).write(to: src.appendingPathComponent("extra.js"))
    }
    refused("a listed file missing", "lib/x.js is listed but missing") {
        signFolder(src, id: id, version: "1.1.0")
        try! fm.removeItem(at: src.appendingPathComponent("lib/x.js"))
    }
    refused("a dot file", "dot files") {
        signFolder(src, id: id, version: "1.1.0")
        try! Data("x".utf8).write(to: src.appendingPathComponent(".DS_Store"))
    }
    refused("a symlink", "symbolic link") {
        signFolder(src, id: id, version: "1.1.0")
        try! fm.createSymbolicLink(atPath: src.appendingPathComponent("link.js").path, withDestinationPath: "main.js")
    }
    refused("the wrong key under a trusted id", "doesn't match") {
        signFolder(src, id: id, version: "1.1.0", key: otherKey)
    }
    refused("an unknown key", "doesn't know") {
        signFolder(src, id: id, version: "1.1.0", key: otherKey, keyId: "test-other")
    }
    refused("signed for another version", "doesn't match") {
        signFolder(src, id: id, version: "1.0.9")
    }
    refused("SIGNATURE.json with an unknown field", "unknown field") {
        signFolder(src, id: id, version: "1.1.0")
        let u = src.appendingPathComponent(RigPluginSignature.fileName)
        var o = try! JSONSerialization.jsonObject(with: Data(contentsOf: u)) as! [String: Any]
        o["note"] = "x"
        writeJSON(o, u)
    }
    refused("a path with ..", "bad path") {
        signFolder(src, id: id, version: "1.1.0")
        let u = src.appendingPathComponent(RigPluginSignature.fileName)
        var o = try! JSONSerialization.jsonObject(with: Data(contentsOf: u)) as! [String: Any]
        var f = o["files"] as! [String: String]
        f["../x.js"] = String(repeating: "0", count: 64)
        o["files"] = f
        writeJSON(o, u)
    }
    // a signed non-reserved id from a folder (the developer switch's path) is signed too
    makePluginFolder(src, id: "org.example.signed")
    signFolder(src, id: "org.example.signed")
    let s2 = try? store.stage(from: src, rigVersion: "2.1.0")
    expect(s2?.keyId == "test-unit", "a signed folder install is signed")
    if let s2 { store.discard(s2) }
}

func testZip(_ scratch: String) {
    let fm = FileManager.default
    let dir = URL(fileURLWithPath: scratch).appendingPathComponent("zip-\(getpid())")
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: dir) }
    let x = Data("x".utf8)
    func scan(_ entries: [(String, Data, UInt32?)]) -> Result<[String], RigPluginFilesError> {
        let u = dir.appendingPathComponent("t.zip")
        try! rawZip(entries).write(to: u)
        return RigPluginZip.scan(u)
    }
    let ok = scan([("manifest.json", x, 0o100644), ("lib/", Data(), 0o040755), ("lib/a.js", x, nil)])
    expect((try? ok.get()) == ["lib/a.js", "manifest.json"], "a good zip: \(ok)")
    for (name, entries, want) in [
        ("..", [("../evil.js", x, UInt32?.none)], "'..'"),
        ("inner ..", [("a/../../evil.js", x, nil)], "'..'"),
        ("absolute", [("/etc/evil", x, nil)], "absolute"),
        ("backslash", [("a\\b.js", x, nil)], "backslash"),
        ("symlink", [("link.js", Data("/etc/passwd".utf8), 0o120777)], "symbolic link"),
        ("__MACOSX", [("__MACOSX/._a", x, nil)], "__MACOSX"),
        ("dot file", [(".DS_Store", x, nil)], "dot file"),
        ("dot folder", [(".git/config", x, nil)], "dot file"),
        ("fifo", [("p", x, 0o010644)], "special file"),
        ("case clash", [("A.js", x, nil), ("a.js", x, nil)], "differ only in case"),
        ("twice", [("a.js", x, nil), ("a.js", x, nil)], "twice"),
        ("non-ASCII", [("é.js", x, nil)], "non-ASCII"),
    ] as [(String, [(String, Data, UInt32?)], String)] {
        if case .failure(let e) = scan(entries) {
            expect(e.message.contains(want), "zip \(name): \(e.message)")
        } else {
            failures.append("zip \(name) was accepted")
        }
    }
    let junk = dir.appendingPathComponent("junk.zip")
    try! Data("not a zip at all, just text".utf8).write(to: junk)
    if case .success = RigPluginZip.scan(junk) { failures.append("a non-zip was accepted") }
    // ditto's own zip of a folder scans clean
    let folder = dir.appendingPathComponent("f")
    makePluginFolder(folder, id: "org.example.z")
    let dz = dir.appendingPathComponent("d.zip")
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
    p.arguments = ["-c", "-k", "--norsrc", "--noextattr", folder.path, dz.path]
    try? p.run()
    p.waitUntilExit()
    expect((try? RigPluginZip.scan(dz).get()) == ["lib/x.js", "main.js", "manifest.json"], "ditto's zip scans")
}

func testCatalog() {
    addUnitKey()
    let good = signCatalog(catalogDoc())
    guard case .success(let c) = RigPluginCatalog.parse(good) else {
        return failures.append("a good catalogue was refused: \(RigPluginCatalog.parse(good))")
    }
    expect(c.seq == 3 && c.plugins.count == 1 && c.pick("com.ryanmye.setflow", rigVersion: "2.1.0")?.size == 1234,
           "parsed")
    expect(c.pick("com.ryanmye.setflow", rigVersion: "2.1.0")?.permissionsSummary
           == ["Connect to SetFlow on your network"], "summary")
    // the signature covers everything but sig
    var o = try! JSONSerialization.jsonObject(with: good) as! [String: Any]
    o["seq"] = 4
    if case .failure(let e) = RigPluginCatalog.parse(try! JSONSerialization.data(withJSONObject: o)) {
        expect(e.code == "bad-signature", "a changed seq breaks the signature")
    } else { failures.append("a tampered catalogue was accepted") }
    o = try! JSONSerialization.jsonObject(with: good) as! [String: Any]
    o.removeValue(forKey: "sig")
    if case .failure(let e) = RigPluginCatalog.parse(try! JSONSerialization.data(withJSONObject: o)) {
        expect(e.code == "bad-signature", "no sig")
    } else { failures.append("an unsigned catalogue was accepted") }
    var doc = catalogDoc()
    doc["keyId"] = "test-other"
    if case .failure(let e) = RigPluginCatalog.parse(signCatalog(doc, key: otherKey)) {
        expect(e.code == "bad-signature" && e.message.contains("doesn't know"), "an unknown key: \(e.message)")
    } else { failures.append("an unknown key's catalogue was accepted") }
    if case .failure(let e) = RigPluginCatalog.parse(signCatalog(catalogDoc(), key: otherKey)) {
        expect(e.code == "bad-signature", "the wrong key for the id")
    } else { failures.append("the wrong key's catalogue was accepted") }
    // fields: one bad entry refuses all; download hosts
    for (what, entry) in [
        ("http", catalogEntry("org.a.b", "1.0.0", url: "http://github.com/x.zip")),
        ("another host", catalogEntry("org.a.b", "1.0.0", url: "https://evil.example/x.zip")),
        ("lookalike", catalogEntry("org.a.b", "1.0.0", url: "https://github.com.evil.example/x.zip")),
        ("port", catalogEntry("org.a.b", "1.0.0", url: "https://github.com:8443/x.zip")),
        ("user", catalogEntry("org.a.b", "1.0.0", url: "https://u:p@github.com/x.zip")),
        ("loopback without a test origin", catalogEntry("org.a.b", "1.0.0", url: "http://127.0.0.1:8999/x.zip")),
        ("bad version", catalogEntry("org.a.b", "1.0")),
        ("bad minRig", catalogEntry("org.a.b", "1.0.0", minRig: "2.1")),
        ("bad id", catalogEntry("Org.A", "1.0.0")),
    ] {
        if case .success = RigPluginCatalog.parse(signCatalog(catalogDoc(plugins: [entry]))) {
            failures.append("a catalogue with \(what) was accepted")
        } else { passed += 1 }
    }
    let assets = catalogEntry("org.a.b", "1.0.0", url: "https://objects.githubusercontent.com/x/y.zip")
    if case .failure(let e) = RigPluginCatalog.parse(signCatalog(catalogDoc(plugins: [assets]))) {
        failures.append("GitHub's asset host was refused: \(e.message)")
    } else { passed += 1 }
    let local = catalogEntry("org.a.b", "1.0.0", url: "http://127.0.0.1:8999/x.zip")
    if case .failure(let e) = RigPluginCatalog.parse(signCatalog(catalogDoc(plugins: [local])),
                                                     testOrigin: "http://127.0.0.1:8999") {
        failures.append("the test origin was refused: \(e.message)")
    } else { passed += 1 }
    var dup = catalogDoc(plugins: [catalogEntry("org.a.b", "1.0.0"), catalogEntry("org.a.b", "1.1.0")])
    if case .success = RigPluginCatalog.parse(signCatalog(dup)) { failures.append("an id listed twice was accepted") }
    dup["future"] = ["anything": 1] // unknown fields are allowed (and signed)
    dup["plugins"] = [catalogEntry("org.a.b", "1.0.0")]
    if case .failure(let e) = RigPluginCatalog.parse(signCatalog(dup)) { failures.append("an extra field: \(e)") }

    // seq: never back; the same seq only for the same catalogue
    let c5 = try! RigPluginCatalog.parse(signCatalog(catalogDoc(seq: 5))).get()
    let c4 = try! RigPluginCatalog.parse(signCatalog(catalogDoc(seq: 4))).get()
    let c5b = try! RigPluginCatalog.parse(signCatalog(catalogDoc(seq: 5, plugins: []))).get()
    let c6 = try! RigPluginCatalog.parse(signCatalog(catalogDoc(seq: 6))).get()
    expect(RigPluginCatalog.accept(c5, lastSeq: nil, lastDigest: nil) == nil, "a first catalogue")
    expect(RigPluginCatalog.accept(c4, lastSeq: 5, lastDigest: c5.digest)?.code == "rollback", "an older seq")
    expect(RigPluginCatalog.accept(c5, lastSeq: 5, lastDigest: c5.digest) == nil, "the same catalogue again")
    expect(RigPluginCatalog.accept(c5b, lastSeq: 5, lastDigest: c5.digest)?.code == "rollback",
           "a changed catalogue with the same seq")
    expect(RigPluginCatalog.accept(c6, lastSeq: 5, lastDigest: c5.digest) == nil, "a newer seq")

    // offers: minRig grey-out (2.1.0 against 2.0.2 and 2.1.0), update, installed, older (a downgrade), revoked
    let rows = [catalogEntry("com.ryanmye.setflow", "1.1.0", minRig: "2.1.0"), catalogEntry("org.a.up", "1.2.0"),
                catalogEntry("org.a.same", "1.0.0"), catalogEntry("org.a.down", "1.0.0"),
                catalogEntry("org.a.gone", "2.0.0"), catalogEntry("org.a.ten", "1.0.0", minRig: "2.10.0")]
    let cat = try! RigPluginCatalog.parse(signCatalog(catalogDoc(plugins: rows, revoked: [
        ["id": "org.a.gone", "versions": ["2.0.0"]], ["id": "org.a.same", "versions": ["0.9.0"]]]))).get()
    let installed = ["org.a.up": "1.0.0", "org.a.same": "1.0.0", "org.a.down": "1.5.0"]
    func states(_ rig: String) -> [String: String] {
        Dictionary(uniqueKeysWithValues: cat.offers(installed: installed, rigVersion: rig).map {
            ($0["id"] as! String, $0["state"] as! String)
        })
    }
    let at202 = states("2.0.2")
    expect(at202 == ["com.ryanmye.setflow": "needs-rig", "org.a.up": "update", "org.a.same": "installed",
                     "org.a.down": "older", "org.a.ten": "needs-rig"], "offers at 2.0.2: \(at202)")
    expect(states("2.1.0")["com.ryanmye.setflow"] == "install", "2.1.0 meets minRig 2.1.0")
    expect(states("2.9.5")["org.a.ten"] == "needs-rig" && states("2.10.0")["org.a.ten"] == "install",
           "2.10.0 > 2.9.5 (numbers, not text)")
    expect(cat.isRevoked("org.a.gone", "2.0.0") && !cat.isRevoked("org.a.gone", "1.0.0"), "revoked versions")
    expect(cat.installCheck("com.ryanmye.setflow", installed: nil, rigVersion: "2.0.2")?.code == "needs-rig",
           "install refused: needs a newer Rig")
    expect(cat.installCheck("com.ryanmye.setflow", installed: nil, rigVersion: "2.1.0") == nil, "install allowed")
    expect(cat.installCheck("org.a.down", installed: "1.5.0", rigVersion: "2.1.0")?.code == "downgrade", "downgrade")
    expect(cat.installCheck("org.a.same", installed: "1.0.0", rigVersion: "2.1.0")?.code == "installed", "installed")
    expect(cat.installCheck("org.a.gone", installed: nil, rigVersion: "2.1.0")?.code == "revoked", "revoked")
    expect(cat.installCheck("org.a.none", installed: nil, rigVersion: "2.1.0")?.code == "not-found", "not listed")
    expect(cat.installCheck("org.a.up", installed: "1.0.0", rigVersion: "2.1.0") == nil, "an update")
}

/// CATALOG (2.2, D69): `newer`, the release each Rig picks, and everything that goes by it.
func testCatalogNewer() {
    addUnitKey()
    let id = "com.ryanmye.setflow"
    func rel(_ version: String, _ minRig: String, sha: String = "b", size: Int = 99,
             _ more: [String: Any] = [:]) -> [String: Any] {
        ["version": version, "minRig": minRig,
         "zip": ["url": "https://github.com/ryanmye/worship-rig-setflow/releases/download/v\(version)/x.zip",
                 "sha256": String(repeating: sha, count: 64), "size": size]].merging(more) { _, b in b }
    }
    func doc(_ newer: Any, top: (String, String) = ("1.0.1", "2.1.0"), revoked: [String] = []) -> [String: Any] {
        var e = catalogEntry(id, top.0, minRig: top.1)
        e["newer"] = newer
        return catalogDoc(plugins: [e, catalogEntry("org.a.other", "1.0.0")],
                          revoked: revoked.isEmpty ? [] : [["id": id, "versions": revoked]])
    }
    func parsed(_ d: [String: Any]) -> RigPluginCatalog? {
        switch RigPluginCatalog.parse(signCatalog(d)) {
        case .success(let c): return c
        case .failure(let e):
            failures.append("newer: refused: \(e.message)")
            return nil
        }
    }
    // out of order on purpose: the pick goes by version, not by place
    let two = [rel("1.10.0", "2.3.0", sha: "d", size: 4), rel("1.1.0", "2.2.0", sha: "c", size: 3, [
        "description": "A tab too", "permissionsSummary": ["Adds a tab"]])]
    guard let c = parsed(doc(two)) else { return }
    func row(_ c: RigPluginCatalog, _ rig: String, _ installed: String? = nil, folder: Bool = false) -> [String: Any] {
        c.offers(installed: installed.map { [id: $0] } ?? [:], fromFolder: folder ? [id] : [], rigVersion: rig)
            .first { $0["id"] as? String == id } ?? [:]
    }
    func brief(_ c: RigPluginCatalog, _ rig: String, _ installed: String? = nil, folder: Bool = false) -> String {
        let r = row(c, rig, installed, folder: folder)
        return "\(r["version"] ?? "-") \(r["minRig"] ?? "-") \(r["state"] ?? "-")"
    }
    for (rig, have, want) in [
        ("2.1.2", nil, "1.0.1 2.1.0 install"), ("2.2.0", nil, "1.1.0 2.2.0 install"),
        ("2.2.9", nil, "1.1.0 2.2.0 install"), ("2.3.0", nil, "1.10.0 2.3.0 install"),
        ("2.0.2", nil, "1.0.1 2.1.0 needs-rig"), // none fits: the lowest that would do
        ("2.1.2", "1.0.1", "1.0.1 2.1.0 installed"), ("2.2.0", "1.0.1", "1.1.0 2.2.0 update"),
        ("2.2.0", "1.1.0", "1.1.0 2.2.0 installed"), ("2.3.0", "1.1.0", "1.10.0 2.3.0 update"),
        ("2.2.0", "1.10.0", "1.1.0 2.2.0 older"),
    ] as [(String, String?, String)] {
        let got = brief(c, rig, have)
        expect(got == want, "Rig \(rig), \(have ?? "none") installed: \(got), not \(want)")
    }
    expect(brief(c, "2.2.0", "1.0.1", folder: true) == "1.1.0 2.2.0 folder", "a folder plugin is never updated")
    // the row, the download and the summary are the picked release's
    let r = row(c, "2.2.0")
    expect(r["description"] as? String == "A tab too" && r["permissionsSummary"] as? [String] == ["Adds a tab"]
           && r["size"] as? Int == 3 && r["name"] as? String == "SetFlow" && r["kind"] as? String == "integration",
           "the picked release's row: \(r)")
    expect(Set(r.keys) == Set(row(c, "2.1.2").keys), "the page gets the same shape")
    let ten = c.pick(id, rigVersion: "2.3.0")
    expect(ten?.sha256 == String(repeating: "d", count: 64) && ten?.size == 4
           && ten?.zipURL.path.contains("/v1.10.0/") == true, "the picked release's zip")
    expect(ten?.description == "Follow SetFlow" && ten?.permissionsSummary == [],
           "no description of its own: the entry's; no summary of its own: none, never the older release's")
    expect(c.pick("org.a.other", rigVersion: "2.3.0")?.version == "1.0.0", "a plugin without newer")
    expect(c.pick("org.a.none", rigVersion: "2.3.0") == nil, "not listed")
    // updates and installs
    expect(c.update(id, installed: "1.0.1", rigVersion: "2.2.0")?.version == "1.1.0", "an update on 2.2")
    expect(c.update(id, installed: "1.0.1", rigVersion: "2.1.2") == nil, "none on 2.1")
    expect(c.installCheck(id, installed: nil, rigVersion: "2.2.0") == nil, "installable")
    expect(c.installCheck(id, installed: "1.0.1", rigVersion: "2.2.0") == nil, "an update installs")
    expect(c.installCheck(id, installed: "1.1.0", rigVersion: "2.2.0")?.code == "installed", "installed")
    expect(c.installCheck(id, installed: "1.10.0", rigVersion: "2.2.0")?.code == "downgrade", "no downgrade")
    expect(c.installCheck(id, installed: "1.0.1", fromFolder: true, rigVersion: "2.2.0")?.code == "origin", "folder")
    let needs = c.installCheck(id, installed: nil, rigVersion: "2.0.2")
    expect(needs?.code == "needs-rig" && needs?.message.contains("needs Worship Rig 2.1.0 ") == true,
           "the lowest Rig that would do: \(needs?.message ?? "nil")")

    // PLUGSOUNDS (D96): what comes with a release is said before its install
    if let c = parsed(doc([rel("1.1.0", "2.8.0", ["soundPack": ["name": "Test sounds", "version": "1.0.0", "size": 155]])])) {
        let p = row(c, "2.8.0")["soundPack"] as? [String: Any]
        expect(p?["name"] as? String == "Test sounds" && p?["size"] as? Int == 155 && row(c, "2.7.0")["soundPack"] == nil, "its sounds: \(p ?? [:])")
    }
    for bad in [["name": "../x", "version": "1.0.0", "size": 1], ["name": "Xx", "version": "1.0.0", "size": 0], ["name": "Xx"]] as [[String: Any]] {
        if case .success = RigPluginCatalog.parse(signCatalog(doc([rel("1.1.0", "2.8.0", ["soundPack": bad])]))) { failures.append("a bad soundPack was taken") }
    }
    // LEAN (D95): `large`, the list for zips that Rig 2.2 refuses a catalogue for, counts like `newer`
    func withLarge(_ large: Any, newer: Any = two, revoked: [String] = []) -> [String: Any] {
        var d = doc(newer, revoked: revoked)
        var list = d["plugins"] as! [[String: Any]]
        let i = list.firstIndex { $0["id"] as? String == id }!
        list[i]["large"] = large
        d["plugins"] = list
        return d
    }
    let big = rel("2.0.0", "2.8.0", sha: "e", size: 160 << 20)
    if let c = parsed(withLarge([big])) {
        expect(brief(c, "2.8.0", "1.10.0") == "2.0.0 2.8.0 update", "Rig 2.8 gets the large one: \(brief(c, "2.8.0"))")
        expect(brief(c, "2.7.0") == "1.10.0 2.3.0 install", "Rig 2.7's release stays what it was")
        expect(c.pick(id, rigVersion: "2.8.0")?.size == 160 << 20, "its size")
    }
    if let c = parsed(withLarge([big], revoked: ["2.0.0"])) {
        expect(brief(c, "2.8.0") == "1.10.0 2.3.0 install", "a large one can be withdrawn")
    }
    for (why, d) in [("twice, in both lists", withLarge([rel("1.10.0", "2.8.0")])),
                     ("not above the entry's", withLarge([rel("1.0.0", "2.8.0")])),
                     ("no list", withLarge("x")), ("too big", withLarge([rel("2.0.0", "2.8.0", size: 265 << 20)]))] {
        if case .success = RigPluginCatalog.parse(signCatalog(d)) { failures.append("large: \(why) was taken") }
    }

    // revocations go by release
    if let c = parsed(doc(two, revoked: ["1.1.0"])) {
        expect(brief(c, "2.2.0") == "1.0.1 2.1.0 install", "1.1.0 withdrawn: 2.2 gets the one below")
        expect(brief(c, "2.3.0") == "1.10.0 2.3.0 install", "a later Rig isn't touched")
        expect(c.update(id, installed: "1.1.0", rigVersion: "2.2.0") == nil
               && c.installCheck(id, installed: "1.1.0", rigVersion: "2.2.0")?.code == "downgrade",
               "never an update back to the older one")
    }
    if let c = parsed(doc(two, revoked: ["1.0.1"])) {
        expect(brief(c, "2.1.2") == "1.1.0 2.2.0 needs-rig" && brief(c, "2.2.0") == "1.1.0 2.2.0 install",
               "the entry's own withdrawn: the lowest Rig left is named")
    }
    if let c = parsed(doc(two, revoked: ["1.0.1", "1.1.0", "1.10.0"])) {
        expect(row(c, "2.3.0").isEmpty, "every release withdrawn: not offered")
        expect(c.installCheck(id, installed: nil, rigVersion: "2.3.0")?.code == "revoked", "nor installed")
    }
    // a pre-release, in semver's order (rigp writes the list by it)
    if let c = parsed(doc([rel("1.1.0-rc.10", "2.2.0")], top: ("1.1.0-rc.2", "2.1.0"))) {
        expect(c.pick(id, rigVersion: "2.2.0")?.version == "1.1.0-rc.10", "rc.10 is above rc.2")
    }
    for (a, b, want) in [("1.0.0-rc.2", "1.0.0-rc.10", -1), ("1.0.0-1", "1.0.0-a", -1), ("1.0.0-a", "1.0.0-a.1", -1),
                         ("1.0.0-b", "1.0.0-a", 1), ("1.0.0-a+x", "1.0.0-a+y", 0)] {
        expect(RigPluginManifest.compareVersions(a, b) == want, "\(a) against \(b)")
    }

    // strict: the entry's own rules for each release, above the entry, once each, at most 8
    let eight = (1...8).map { rel("1.\($0).0", "2.2.0") }
    expect(parsed(doc(eight))?.pick(id, rigVersion: "2.2.0")?.version == "1.8.0", "eight are allowed")
    expect(parsed(doc([Any]()))?.pick(id, rigVersion: "2.2.0")?.version == "1.0.1", "an empty list")
    func bad(_ k: String, _ v: Any?) -> [String: Any] {
        var o = rel("1.1.0", "2.2.0")
        o[k] = v
        return o
    }
    let zip = rel("1.1.0", "2.2.0")["zip"] as! [String: Any]
    for (what, newer) in [
        ("not a list", ["version": "1.1.0"]), ("null", NSNull()), ("nine releases", eight + [rel("1.9.0", "2.2.0")]),
        ("not an object", ["1.1.0"]), ("the entry's version", [rel("1.0.1", "2.2.0")]),
        ("the entry's version, another build", [rel("1.0.1+b", "2.2.0")]),
        ("a lower version", [rel("1.0.0", "2.2.0")]),
        ("a version twice", [rel("1.1.0", "2.2.0"), rel("1.1.0", "2.3.0")]),
        ("a version twice, by build", [rel("1.1.0", "2.2.0"), rel("1.1.0+b", "2.3.0")]),
        ("no version", [bad("version", nil)]), ("a bad version", [bad("version", "1.1")]),
        ("no minRig", [bad("minRig", nil)]), ("a bad minRig", [bad("minRig", "2.2")]),
        ("a bad description", [bad("description", 3)]), ("a control in it", [bad("description", "a\u{7}")]),
        ("a bad summary", [bad("permissionsSummary", ["a", 1])]), ("no zip", [bad("zip", nil)]),
        ("another host", [bad("zip", zip.merging(["url": "https://evil.example/x.zip"]) { $1 })]),
        ("a bad sha", [bad("zip", zip.merging(["sha256": "zz"]) { $1 })]),
        ("a bad size", [bad("zip", zip.merging(["size": 0]) { $1 })]),
        ("a second one bad", [rel("1.1.0", "2.2.0"), rel("1.2.0", "2")]),
    ] as [(String, Any)] {
        if case .failure(let e) = RigPluginCatalog.parse(signCatalog(doc(newer))) {
            expect(e.code == "invalid" && e.message.hasPrefix("plugins[0].newer"), "\(what): \(e.message)")
        } else { failures.append("newer with \(what) was accepted") }
    }
    // it is signed and in the digest
    var o = try! JSONSerialization.jsonObject(with: signCatalog(doc(two))) as! [String: Any]
    var es = o["plugins"] as! [[String: Any]]
    es[0]["newer"] = nil
    o["plugins"] = es
    if case .failure(let e) = RigPluginCatalog.parse(try! JSONSerialization.data(withJSONObject: o)) {
        expect(e.code == "bad-signature", "newer taken out breaks the signature")
    } else { failures.append("a catalogue with newer taken out was accepted") }
    if let a = parsed(doc(two)), let b = parsed(doc([two[1]])) {
        expect(RigPluginCatalog.accept(b, lastSeq: a.seq, lastDigest: a.digest)?.code == "rollback",
               "another newer under the same seq")
    }
}

func testDownloadHosts() {
    let allow = ["https://github.com/ryanmye/worship-rig-setflow/releases/download/v1/x.zip",
                 "https://objects.githubusercontent.com/github-production-release-asset/x",
                 "https://release-assets.githubusercontent.com/x", "https://GitHub.com/x", "https://github.com:443/x"]
    let refuse = ["http://github.com/x", "https://github.com:8443/x", "https://evil.com/x",
                  "https://github.com.evil.com/x", "https://githubusercontent.com.evil.com/x",
                  "https://.githubusercontent.com/x", "https://evilgithubusercontent.com/x",
                  "https://u:p@github.com/x", "ftp://github.com/x", "file:///etc/passwd", "http://127.0.0.1:8999/x"]
    for u in allow { expect(RigDownloadHosts.allowed(URL(string: u), testOrigin: nil), "allowed \(u)") }
    for u in refuse { expect(!RigDownloadHosts.allowed(URL(string: u), testOrigin: nil), "refused \(u)") }
    let t = RigDownloadHosts.testOrigin(base: "http://127.0.0.1:8999/dl", defaultBase: RigUpdateRelease.defaultDownloadBase)
    expect(t == "http://127.0.0.1:8999", "test origin \(t ?? "nil")")
    expect(RigDownloadHosts.allowed(URL(string: "http://127.0.0.1:8999/a.zip"), testOrigin: t), "within the test origin")
    expect(!RigDownloadHosts.allowed(URL(string: "http://127.0.0.1:9000/a.zip"), testOrigin: t), "another port")
    expect(!RigDownloadHosts.allowed(URL(string: "https://github.com/x"), testOrigin: t), "a test run: only its origin")
    expect(RigDownloadHosts.testOrigin(base: RigUpdateRelease.defaultDownloadBase,
                                       defaultBase: RigUpdateRelease.defaultDownloadBase) == nil, "production: none")
    let dl = RigUpdateDownloader(base: RigUpdateRelease.defaultDownloadBase, maxBytes: 1)
    expect(dl.allowed(URL(string: "https://objects.githubusercontent.com/x")) && !dl.allowed(URL(string: "https://e.x/")),
           "the downloader uses the same rule for redirects")
}

func testPackage(_ scratch: String) {
    addUnitKey()
    let fm = FileManager.default
    let dir = URL(fileURLWithPath: scratch).appendingPathComponent("pkg-\(getpid())")
    try? fm.removeItem(at: dir)
    try! fm.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: dir) }
    let zip = dir.appendingPathComponent("p.zip")
    let x = Data("x".utf8)
    let bytes = rawZip([("manifest.json", x, 0o100644), ("main.js", x, 0o100644)])
    try! bytes.write(to: zip)
    let sha = RigPluginFiles.sha256Hex(bytes)
    func entry(sha: String, size: Int) -> RigPluginCatalogEntry {
        RigPluginCatalogEntry(id: "org.a.b", name: "B", version: "1.0.0", minRig: "2.0.0", description: "",
                              kind: "integration", zipURL: URL(string: "https://github.com/x.zip")!, sha256: sha,
                              size: size, permissionsSummary: [])
    }
    func unpack(_ e: RigPluginCatalogEntry, _ name: String) -> Result<URL, RigPluginFilesError> {
        RigPluginPackage.unpack(zip: zip, entry: e, work: dir.appendingPathComponent(name))
    }
    if case .failure(let e) = unpack(entry(sha: String(repeating: "0", count: 64), size: bytes.count), "w1") {
        expect(e.code == "checksum" && e.message.contains("SHA-256"), "a sha mismatch: \(e.message)")
    } else { failures.append("a sha mismatch was unpacked") }
    if case .failure(let e) = unpack(entry(sha: sha, size: bytes.count + 1), "w2") {
        expect(e.code == "checksum", "a size mismatch: \(e.message)")
    } else { failures.append("a size mismatch was unpacked") }
    if case .success(let out) = unpack(entry(sha: sha, size: bytes.count), "w3") {
        expect(fm.fileExists(atPath: out.appendingPathComponent("main.js").path), "unpacked")
    } else { failures.append("a good package was not unpacked") }
    // a '..' entry is refused before ditto runs (nothing lands outside)
    let evil = rawZip([("manifest.json", x, nil), ("../escaped.js", x, nil)])
    try! evil.write(to: zip)
    if case .failure(let e) = unpack(entry(sha: RigPluginFiles.sha256Hex(evil), size: evil.count), "w4") {
        expect(e.message.contains("'..'"), "a '..' package: \(e.message)")
    } else { failures.append("a '..' package was unpacked") }
    expect(!fm.fileExists(atPath: dir.appendingPathComponent("escaped.js").path), "nothing escaped")
}

/// PLUGFOLDER (2.1.x, D66): "Add a plugin from a folder" for everyone. An unsigned folder plugin isn't blocked (it runs
/// once allowed, with or without the developer switch); a withdrawn version is; a com.ryanmye.* id still needs the
/// signature, said plainly; a folder plugin and a catalogue plugin of the same id never replace each other; a withdrawn
/// version is refused from a folder at install; Available marks an id installed from a folder.
func testFolderInstalls(_ scratch: String) {
    addUnitKey()
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("folder-\(getpid())")
    try? fm.removeItem(at: root)
    defer { try? fm.removeItem(at: root) }
    let plugins = root.appendingPathComponent("Plugins")
    let store = RigPluginStore(root: plugins, persist: false)
    let src = root.appendingPathComponent("src")
    func commitError(_ origin: String, signed: Bool, id: String, version: String = "1.0.0") -> RigPluginFilesError? {
        makePluginFolder(src, id: id, version: version)
        if signed { signFolder(src, id: id, version: version) }
        do {
            _ = try store.commit(try store.stage(from: src, rigVersion: "2.1.0"), origin: origin)
            return nil
        } catch let e as RigPluginFilesError { return e } catch {
            return RigPluginFilesError(code: "failed", message: "\(error)")
        }
    }
    func staging(_ id: String) -> [String] {
        ((try? fm.contentsOfDirectory(atPath: plugins.appendingPathComponent(id).path)) ?? [])
            .filter { $0.hasPrefix(".staging-") }
    }

    // an unsigned plugin from a folder: not blocked (before D66: "unsigned: it runs only with the developer switch")
    let free = "org.example.folder"
    expect(commitError("folder", signed: false, id: free) == nil, "an unsigned folder plugin installs")
    if case .success(let p) = store.load(free, rigVersion: "2.1.0") {
        expect(!p.signed && store.blockReason(p) == nil,
               "unsigned from a folder: not blocked (\(store.blockReason(p) ?? ""))")
        expect(!store.fromCatalogue(free) && store.installedOrigin(free) == "folder", "it came from a folder")
        expect(store.source(free) != nil, "Update from folder knows where it came from")
        store.setRevoked(free, "1.0.0")
        expect(store.blockReason(p)?.contains("withdrawn") == true, "a withdrawn version is still blocked")
        store.setRevoked(free, nil)
    } else { failures.append("the unsigned folder plugin did not load") }

    // com.ryanmye.* from a folder, unsigned: refused, in words a person can act on
    makePluginFolder(src, id: "com.ryanmye.folder")
    let reserved = stageError(store, src) ?? "accepted"
    expect(reserved.contains("reserved") && reserved.contains("must be signed by Worship Rig")
           && reserved.contains("Available"), "com.ryanmye.* unsigned: \(reserved)")

    // folder, then the catalogue (same id): refused, the folder copy stays as it was; the same from a folder again
    // (Update from folder) is fine
    let e1 = commitError("catalogue", signed: true, id: free, version: "1.1.0")
    expect(e1?.code == "origin" && e1?.message.contains("added from a folder") == true,
           "the catalogue never replaces a folder plugin: \(e1?.message ?? "accepted")")
    expect((try? store.load(free, rigVersion: "2.1.0").get())?.manifest.version == "1.0.0"
           && store.origin(free) == "folder", "the folder copy is untouched")
    expect(staging(free).isEmpty, "the refused copy is cleaned up: \(staging(free))")
    expect(commitError("folder", signed: false, id: free, version: "1.2.0") == nil, "Update from folder installs")

    // the catalogue, then a folder (same id): refused, the catalogue copy stays; a catalogue update is fine
    let cat = "org.example.catalogued"
    expect(commitError("catalogue", signed: true, id: cat) == nil, "a catalogue install")
    let e2 = commitError("folder", signed: false, id: cat, version: "1.0.1")
    expect(e2?.code == "origin" && e2?.message.contains("catalogue") == true,
           "a folder never replaces a catalogue plugin: \(e2?.message ?? "accepted")")
    let e2s = commitError("folder", signed: true, id: cat, version: "1.0.1")
    expect(e2s?.code == "origin", "not even a signed folder: \(e2s?.message ?? "accepted")")
    expect((try? store.load(cat, rigVersion: "2.1.0").get())?.manifest.version == "1.0.0"
           && store.fromCatalogue(cat), "the catalogue copy is untouched")
    expect(commitError("catalogue", signed: true, id: cat, version: "1.1.0") == nil, "a catalogue update installs")

    // a 2.0 install (no recorded origin) counts as a folder install
    let old = RigPluginStore(root: plugins, persist: false)
    expect(old.origin(free) == nil && old.installedOrigin(free) == "folder" && old.installedOrigin("org.none.x") == nil,
           "no origin recorded: from a folder; nothing installed: nil")
    makePluginFolder(src, id: free, version: "2.0.0")
    signFolder(src, id: free, version: "2.0.0")
    do {
        _ = try old.commit(try old.stage(from: src, rigVersion: "2.1.0"), origin: "catalogue")
        failures.append("the catalogue replaced a 2.0 folder install")
    } catch let e as RigPluginFilesError { expect(e.code == "origin", "a 2.0 install: \(e.message)") } catch {
        failures.append("\(error)")
    }

    // a withdrawn version is refused from a folder at install (not only at the next catalogue check)
    store.revokedCheck = { id, v in id == "org.example.gone" && v == "1.0.0" }
    let e3 = commitError("folder", signed: false, id: "org.example.gone")
    expect(e3?.code == "revoked", "a withdrawn version from a folder: \(e3?.message ?? "accepted")")
    expect(store.installedOrigin("org.example.gone") == nil, "nothing installed")
    expect(commitError("folder", signed: false, id: "org.example.gone", version: "1.0.1") == nil,
           "another version is fine")
    store.revokedCheck = nil

    // Available: an id installed from a folder is `folder`, never Install / Update; installCheck says why
    let doc = signCatalog(catalogDoc(plugins: [catalogEntry(free, "9.0.0"), catalogEntry(cat, "9.0.0")]))
    if case .success(let c) = RigPluginCatalog.parse(doc) {
        let st = Dictionary(uniqueKeysWithValues: c.offers(installed: [free: "1.2.0", cat: "1.1.0"], fromFolder: [free],
                                                           rigVersion: "2.1.0").map {
            ($0["id"] as! String, $0["state"] as! String)
        })
        expect(st == [free: "folder", cat: "update"], "offers: \(st)")
        expect(c.installCheck(free, installed: "1.2.0", fromFolder: true, rigVersion: "2.1.0")?.code == "origin",
               "installCheck refuses over a folder plugin")
        expect(c.installCheck(cat, installed: "1.1.0", fromFolder: false, rigVersion: "2.1.0") == nil, "an update")
    } else { failures.append("the folder test catalogue was refused") }
}

func testSigningAll(_ scratch: String) {
    testCanonical()
    testKeys()
    testSignedInstall(scratch)
    testFolderInstalls(scratch)
    testAutoUpdate(scratch) // lane PLUGAUTO (autoupdate.swift)
    testZip(scratch)
    testCatalog()
    testCatalogNewer()
    testDownloadHosts()
    testPackage(scratch)
    RigPluginKeys.removeTestKeys()
}

// MARK: node-driven modes

/// `--sign-vectors <file>`: node:crypto's signatures over its own canonical JSON (test/unit/plugins/
/// swift-unit.test.mjs), checked here: the same canonical bytes, valid signatures, a SIGNATURE.json and a catalogue.
func signVectors(_ path: String) -> Never {
    let doc = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as! [String: Any]
    RigPluginKeys.addTestKey(id: doc["keyId"] as! String, base64: doc["pub"] as! String)
    var out: [[String: Any]] = []
    for v in doc["vectors"] as! [[String: Any]] {
        let canon = RigCanonicalJSON.encode(v["value"]!).map { String(decoding: $0, as: UTF8.self) }
        let sig = Data(base64Encoded: v["sig"] as! String)!
        let valid = canon.map { RigPluginKeys.verify(sig, of: Data($0.utf8), keyId: doc["keyId"] as! String) == nil }
        out.append(["canonical": canon ?? NSNull(), "valid": valid ?? false])
    }
    var r: [String: Any] = ["vectors": out]
    if let s = doc["signature"] as? String, case .success(let sig) = RigPluginSignature.parse(Data(s.utf8)) {
        r["signature"] = sig.verify(id: doc["sigId"] as! String, version: doc["sigVersion"] as! String) ?? "ok"
    } else {
        r["signature"] = "unparsed"
    }
    switch RigPluginCatalog.parse(Data((doc["catalogue"] as! String).utf8), testOrigin: "http://127.0.0.1:1") {
    case .success(let c): r["catalogue"] = ["seq": c.seq, "ids": c.plugins.map(\.id)]
    case .failure(let e): r["catalogue"] = e.message
    }
    print(String(decoding: try! JSONSerialization.data(withJSONObject: r, options: [.sortedKeys]), as: UTF8.self))
    exit(0)
}

/// `--catalog-e2e <catalogue URL> <test key spec> <download base> <scratch> <rig version> <id>`: the real pipeline
/// against a local fake catalogue: fetch, signature, seq, offers, download (RigUpdateDownloader within the test
/// origin), size and SHA-256, the zip check, ditto, SIGNATURE.json and every file, then the store's install. Prints
/// one JSON line.
func catalogE2E(_ a: [String]) -> Never {
    let (url, key, base, scratch, rig, id) = (a[0], a[1], a[2], a[3], a[4], a[5])
    var result: [String: Any] = ["ok": false]
    func finish() -> Never {
        print(String(decoding: try! JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]),
                     as: UTF8.self))
        exit(0)
    }
    guard RigPluginKeys.addTestKey(spec: key) else { result["error"] = "bad key spec"; finish() }
    let testOrigin = RigDownloadHosts.testOrigin(base: base, defaultBase: RigUpdateRelease.defaultDownloadBase)
    let root = URL(fileURLWithPath: scratch, isDirectory: true)
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    let client = RigPluginCatalogClient(url: URL(string: url)!)
    var dl: RigUpdateDownloader?
    var done = false
    client.fetch(userAgent: "Worship-Rig/test") { r in
        switch r {
        case .failure(let e):
            result["error"] = "fetch: \(e.message)"
            done = true
        case .success(let data):
            switch RigPluginCatalog.parse(data, testOrigin: testOrigin) {
            case .failure(let e):
                result["error"] = "parse: \(e.message)"
                done = true
            case .success(let cat):
                result["seq"] = cat.seq
                result["offers202"] = cat.offers(installed: [:], rigVersion: "2.0.2").map { $0["state"]! }
                result["offers"] = cat.offers(installed: [:], rigVersion: rig).map { $0["state"]! }
                if let e = cat.installCheck(id, installed: nil, rigVersion: rig) {
                    result["error"] = "installCheck: \(e.message)"
                    done = true
                    return
                }
                dl = RigPluginPackage.fetch(cat.pick(id, rigVersion: rig)!, store: store, rigVersion: rig,
                                            downloadBase: base, work: root.appendingPathComponent("work"),
                                            userAgent: "Worship-Rig/test") { r in
                    switch r {
                    case .failure(let e): result["error"] = "install: \(e.code): \(e.message)"
                    case .success(let staged):
                        do {
                            let p = try store.commit(staged, origin: "catalogue")
                            let again = try store.load(p.id, rigVersion: rig).get()
                            result["ok"] = true
                            result["id"] = again.id
                            result["version"] = again.manifest.version
                            result["signed"] = again.signed
                            result["keyId"] = again.keyId ?? NSNull()
                            result["files"] = again.files.keys.sorted()
                            result["enabled"] = again.enabled
                            result["entryServes"] = again.manifest.entry.flatMap { e in
                                again.files[e].map { RigPluginFiles.readVerified(again.dir, e, sha: $0) != nil }
                            } ?? false
                        } catch {
                            result["error"] = "commit: \(error)"
                        }
                    }
                    done = true
                }
            }
        }
    }
    let deadline = Date().addingTimeInterval(60)
    while !done && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    _ = dl
    if !done { result["error"] = "timed out" }
    finish()
}

// MARK: the tools lane's published vectors

/// tests/plugins/sign-vectors/: copied byte for byte from the plugin SDK repository (worship-rig-plugin-sdk 358a12d,
/// test/vectors/, MIT, Copyright (c) 2026 Ryan Ye; refresh by copying the folder again, never edit it here). Its key,
/// `test-vector`, is a throwaway whose seed is public there: trusted only here. The exact canonical bytes, the exact
/// signed payloads, the plugin folder and its zip through the real install path, and every must-fail case.
func testPublishedVectors(_ dir: URL, _ scratch: String) {
    let fm = FileManager.default
    guard let raw = fm.contents(atPath: dir.appendingPathComponent("vectors.json").path),
          let v = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
          let key = v["key"] as? [String: Any], let keyId = key["keyId"] as? String,
          let pub = key["publicKey"] as? String else {
        return failures.append("sign-vectors/vectors.json cannot be read")
    }
    expect(RigPluginKeys.addTestKey(id: keyId, base64: pub), "the vectors' test key")
    for (i, c) in (v["canonical"] as? [[String: Any]] ?? []).enumerated() {
        let got = c["value"].flatMap { RigCanonicalJSON.encode($0) }.map { String(decoding: $0, as: UTF8.self) }
        expect(got == c["canonical"] as? String, "canonical[\(i)] (\(c["about"] ?? "")): \(got ?? "nil")")
    }
    expect((v["canonical"] as? [Any])?.count == 5, "five canonical cases")
    // SIGNATURE.json: the payload bytes, the signature, the folder and the zip through the install path
    let s = v["signature"] as? [String: Any] ?? [:]
    let plugin = dir.appendingPathComponent("plugin", isDirectory: true)
    if let d = fm.contents(atPath: plugin.appendingPathComponent(RigPluginSignature.fileName).path),
       case .success(let sig) = RigPluginSignature.parse(d) {
        let payload = RigPluginSignature.message(id: "com.example.vector", version: "1.0.0", files: sig.files)
        expect(payload.map { String(decoding: $0, as: UTF8.self) } == s["payload"] as? String, "the signed payload")
        expect(sig.verify(id: "com.example.vector", version: "1.0.0") == nil, "the vector signature verifies")
        expect(sig.sig.base64EncodedString() == s["sig"] as? String, "the same sig")
    } else {
        failures.append("the vector SIGNATURE.json does not parse")
    }
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("vectors-\(getpid())")
    try? fm.removeItem(at: root)
    defer { try? fm.removeItem(at: root) }
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    do {
        let st = try store.stage(from: plugin, rigVersion: "2.1.0", requireSigned: true)
        expect(st.keyId == keyId && st.manifest.id == "com.example.vector", "the vector folder stages signed")
        store.discard(st)
    } catch { failures.append("the vector folder: \(error)") }
    let zip = dir.appendingPathComponent(s["zip"] as? String ?? "")
    let entry = RigPluginCatalogEntry(id: "com.example.vector", name: "Vector", version: "1.0.0", minRig: "2.1.0",
                                      description: "", kind: "importer", zipURL: URL(string: "https://github.com/x")!,
                                      sha256: s["zipSha256"] as? String ?? "", size: s["zipSize"] as? Int ?? 0,
                                      permissionsSummary: [])
    switch RigPluginPackage.unpack(zip: zip, entry: entry, work: root.appendingPathComponent("w")) {
    case .failure(let e): failures.append("the vector zip: \(e.message)")
    case .success(let out):
        do {
            let p = try store.commit(try store.stage(from: out, rigVersion: "2.1.0", requireSigned: true),
                                     origin: "catalogue")
            expect(p.signed && p.keyId == keyId, "the vector zip installs signed")
            expect((try? store.load(p.id, rigVersion: "2.1.0").get())?.signed == true, "and loads signed")
        } catch { failures.append("the vector zip install: \(error)") }
    }
    // index.json: the payload bytes and the catalogue
    let c = v["catalogue"] as? [String: Any] ?? [:]
    if let d = fm.contents(atPath: dir.appendingPathComponent("index.json").path),
       var o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
        o.removeValue(forKey: "sig")
        let got = RigCanonicalJSON.encode(o).map { String(decoding: $0, as: UTF8.self) }
        expect(got == c["payload"] as? String, "the catalogue payload: \(got ?? "nil")")
        switch RigPluginCatalog.parse(d) {
        case .failure(let e): failures.append("the vector catalogue: \(e.message)")
        case .success(let cat):
            expect(cat.seq == 2 && cat.pick("com.example.vector", rigVersion: "2.1.0")?.size == 1320,
                   "the vector catalogue's fields")
            expect(cat.isRevoked("com.example.withdrawn", "0.9.1"), "its revocation")
            expect(cat.offers(installed: [:], rigVersion: "2.0.2").first?["state"] as? String == "needs-rig"
                   && cat.offers(installed: [:], rigVersion: "2.1.0").first?["state"] as? String == "install",
                   "minRig 2.1.0: greyed in 2.0.2, offered in 2.1.0")
        }
    } else {
        failures.append("sign-vectors/index.json cannot be read")
    }
    // index-newer.json (CATALOG, D69): later releases as `rigp catalogue add` writes them, and what each Rig picks
    let cn = v["catalogueNewer"] as? [String: Any] ?? [:]
    let picks = cn["picks"] as? [[String: Any]] ?? []
    expect(picks.count == 5, "five picks")
    if let d = fm.contents(atPath: dir.appendingPathComponent("index-newer.json").path),
       var o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
        o.removeValue(forKey: "sig")
        expect(RigCanonicalJSON.encode(o).map { String(decoding: $0, as: UTF8.self) } == cn["payload"] as? String,
               "the newer catalogue's payload")
        switch RigPluginCatalog.parse(d) {
        case .failure(let e): failures.append("the newer vector catalogue: \(e.message)")
        case .success(let cat):
            for p in picks {
                let rig = p["rig"] as? String ?? ""
                let r = cat.offers(installed: [:], rigVersion: rig).first ?? [:]
                expect(r["version"] as? String == p["version"] as? String
                       && r["minRig"] as? String == p["minRig"] as? String
                       && r["state"] as? String == (p["fits"] as? Bool == true ? "install" : "needs-rig"),
                       "Rig \(rig) picks \(r["version"] ?? "nothing"), \(r["state"] ?? "")")
            }
        }
    } else {
        failures.append("sign-vectors/index-newer.json cannot be read")
    }
    // every must-fail case fails
    let mf = v["mustFail"] as? [String: Any] ?? [:]
    let sigs = mf["signatures"] as? [[String: Any]] ?? []
    let cats = mf["catalogues"] as? [[String: Any]] ?? []
    expect(sigs.count == 4 && cats.count == 8, "the must-fail cases: \(sigs.count), \(cats.count)")
    for x in sigs {
        let d = try! JSONSerialization.data(withJSONObject: x["signature"] ?? [:])
        let ok: Bool
        switch RigPluginSignature.parse(d) {
        case .failure: ok = false
        case .success(let sig): ok = sig.verify(id: "com.example.vector", version: "1.0.0") == nil
        }
        expect(!ok, "must fail: \(x["about"] ?? "?")")
    }
    for x in cats {
        let d = try! JSONSerialization.data(withJSONObject: x["index"] ?? [:])
        if case .success = RigPluginCatalog.parse(d) { failures.append("must fail: catalogue \(x["about"] ?? "?")") }
        else { passed += 1 }
    }
    RigPluginKeys.removeTestKeys()
}
