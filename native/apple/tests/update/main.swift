// AUTOUPDATE (2.0.2): unit tests for RigUpdateInstall.swift (the installer's pure parts), compiled with swiftc alone
// by tools/update/swift-unit.sh. test/unit/native-shell/update-install.test.mjs runs that script on a Mac (skipped
// elsewhere), then runs the helper script it prints against fake .app folders.
//   update-unit <scratch dir>        → prints "ok N" or the failures, exits 0 / 1
//   update-unit --print-helper       → prints RigUpdateHelper.script (the shell test runs exactly that text)
import Foundation

var failures: [String] = []
var passed = 0

func expect(_ ok: Bool, _ what: @autoclosure () -> String, line: UInt = #line) {
    if ok { passed += 1 } else { failures.append("line \(line): \(what())") }
}

let args = CommandLine.arguments
if args.count > 1 && args[1] == "--print-helper" {
    print(RigUpdateHelper.script, terminator: "")
    exit(0)
}
let scratch = URL(fileURLWithPath: args.count > 1 ? args[1] : NSTemporaryDirectory(), isDirectory: true)
    .appendingPathComponent("update-unit-\(getpid())", isDirectory: true)
let fm = FileManager.default
try? fm.createDirectory(at: scratch, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: scratch) }

@discardableResult
func run(_ exe: String, _ argv: [String]) -> Int32 {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    p.arguments = argv
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return -1 }
    p.waitUntilExit()
    return p.terminationStatus
}

if args.count > 7 && args[1] == "--app-delta" { appDeltaRun(Array(args[2...])) } // lane DELTA (delta.swift)

// MARK: versions

func testVersions() {
    let C = RigUpdateVersion.compare
    expect(C("2.0.3", "2.0.2") == 1, "2.0.3 > 2.0.2")
    expect(C("v2.0.2", "2.0.2") == 0, "v prefix")
    expect(C("2.0", "2.0.0") == 0, "missing patch is 0")
    expect(C("2.0.10", "2.0.9") == 1, "numeric, not text")
    expect(C("2.1.0-rc.1", "2.1.0") == -1, "a pre-release is older than its release")
    expect(C("2.1.0-rc.2", "2.1.0-rc.10") == -1, "numeric pre-release parts")
    expect(C("2.1.0-rc.1", "2.1.0-beta.5") == 1, "rc > beta (text)")
    expect(C("2.1.0-1", "2.1.0-rc") == -1, "numbers before words")
    expect(C("2.1.0-rc", "2.1.0-rc.1") == -1, "fewer parts first")
    expect(C("junk", "2.0.0") == -1 && C("2.0.0", "junk") == 1 && C("x", "y") == 0, "unreadable sorts first")
    expect(C("2.0.3-test", "2.0.2") == 1, "e2e build version is newer than 2.0.2")
    expect(RigUpdateVersion.normalized("v2.0.3") == "2.0.3", "normalized")
    expect(RigUpdateVersion.normalized("2.1") == "2.1.0", "normalized pads")
    expect(RigUpdateVersion.normalized("v2.1.0-rc.1+build") == "2.1.0-rc.1", "build metadata dropped")
    expect(RigUpdateVersion.parse("1234567.0.0") == nil, "at most 6 digits")
}

// MARK: release

func rel(_ tag: String, draft: Bool = false, pre: Bool = false, assets: [String] = ["Worship-Rig-arm64.dmg",
         "Worship-Rig-arm64.zip", "SHA256SUMS"], digest: String? = nil) -> [String: Any] {
    let base = "https://github.com/ryanmye/worship-rig/releases/download/\(tag)/"
    return ["tag_name": tag, "draft": draft, "prerelease": pre,
            "assets": assets.map { n -> [String: Any] in
                var a: [String: Any] = ["name": n, "browser_download_url": base + n, "size": 123]
                if n == "Worship-Rig-arm64.zip", let d = digest { a["digest"] = d }
                return a
            }]
}

func data(_ o: Any) -> Data { try! JSONSerialization.data(withJSONObject: o) }

func testRelease() {
    let list: [Any] = [rel("v1.1.2"), rel("v2.0.5", draft: true), rel("v2.1.0-rc.1", pre: true), rel("v2.0.3"),
                       rel("v3.0.0"), ["tag_name": "nightly"], "junk", rel("v2.0.2")]
    switch RigUpdateRelease.pick(data(list), current: "2.0.2") {
    case .success(let r):
        expect(r.version == "2.0.3" && r.tag == "v2.0.3", "picks 2.0.3, got \(r.version)")
        expect(r.zipURL.absoluteString
               == "https://github.com/ryanmye/worship-rig/releases/download/v2.0.3/Worship-Rig-arm64.zip", "zip url")
        expect(r.sumsURL.absoluteString.hasSuffix("/v2.0.3/SHA256SUMS"), "sums url")
        expect(r.zipDigest == nil && r.zipSize == 123, "no digest, size")
    case .failure(let f): expect(false, "pick failed \(f)")
    }
    // the URLs are built from the tag: a feed's browser_download_url pointing elsewhere is never used
    var evil = rel("v2.0.4")
    evil["assets"] = [["name": "Worship-Rig-arm64.zip", "browser_download_url": "https://evil.example/x.zip"],
                      ["name": "SHA256SUMS", "browser_download_url": "https://evil.example/s"]]
    if case .success(let r) = RigUpdateRelease.pick(data([evil]), current: "2.0.2") {
        expect(r.zipURL.host == "github.com", "URL built from the tag, not the feed")
    } else { expect(false, "evil feed release should still pick (URLs rebuilt)") }
    expect(RigUpdateRelease.pick(data([rel("v2.0.2"), rel("v1.9.0")]), current: "2.0.2") == .failure(.noRelease),
           "nothing newer")
    expect(RigUpdateRelease.pick(data([rel("v2.0.3", assets: ["Worship-Rig-arm64.dmg", "SHA256SUMS"])]),
                                 current: "2.0.2") == .failure(.noAsset), "no zip")
    expect(RigUpdateRelease.pick(data([rel("v2.0.3", assets: ["Worship-Rig-arm64.zip"])]), current: "2.0.2")
           == .failure(.noAsset), "no sums")
    expect(RigUpdateRelease.pick(Data("<html>".utf8), current: "2.0.2") == .failure(.badResponse), "not JSON")
    expect(RigUpdateRelease.pick(data([rel("v2.0.3")]), current: "?") == .failure(.noRelease), "unknown current")
    if case .success(let r) = RigUpdateRelease.pick(data(rel("v2.0.9")), current: "2.0.2") {
        expect(r.version == "2.0.9", "one release object")
    } else { expect(false, "one release object") }
    let hex = String(repeating: "ab", count: 32)
    if case .success(let r) = RigUpdateRelease.pick(data([rel("v2.0.3", digest: "sha256:" + hex.uppercased())]),
                                                    current: "2.0.2") {
        expect(r.zipDigest == hex, "digest lowercased")
    } else { expect(false, "digest release") }
    if case .success(let r) = RigUpdateRelease.pick(data([rel("v2.0.3")]), current: "2.0.2",
                                                    downloadBase: "http://127.0.0.1:9/dl/") {
        expect(r.zipURL.absoluteString == "http://127.0.0.1:9/dl/v2.0.3/Worship-Rig-arm64.zip", "test base")
    } else { expect(false, "test base") }
    // a tag with path characters never becomes a URL
    expect(RigUpdateRelease.pick(data([rel("v2.0.3-a/../b")]), current: "2.0.2") == .failure(.noRelease),
           "a tag with a slash is no release")
    expect(!RigUpdateRelease.safeTag("v2.0.3-a/../b") && RigUpdateRelease.safeTag("v2.0.3")
           && RigUpdateRelease.safeTag("v2.1.0-rc.1"), "safeTag")
}

// MARK: sums

func testSums() {
    let a = String(repeating: "0", count: 63) + "a"
    let text = "\(a)  Worship-Rig-arm64.dmg\n\(String(repeating: "B", count: 64)) *Worship-Rig-arm64.zip\r\n"
        + "short  x\n\(String(repeating: "g", count: 64))  bad\n\(a)  dir/name\n"
    let s = RigUpdateSums.parse(text)
    expect(s["Worship-Rig-arm64.dmg"] == a, "text mode")
    expect(s["Worship-Rig-arm64.zip"] == String(repeating: "b", count: 64), "binary mode, lowercased")
    expect(s.count == 2, "junk lines ignored, got \(s)")
    let dup = RigUpdateSums.parse("\(a)  f\n\(String(repeating: "1", count: 64))  f\n")
    expect(dup["f"] == "", "conflicting duplicate never matches")
    // a real file
    let f = scratch.appendingPathComponent("blob.bin")
    try? Data("hello\n".utf8).write(to: f)
    let want = "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03" // shasum -a 256 of "hello\n"
    expect((try? RigUpdateSums.sha256(of: f)) == want, "sha256 of hello")
    let sums = RigUpdateSums.parse("\(want)  Worship-Rig-arm64.zip\n")
    expect(RigUpdateSums.verify(file: f, name: "Worship-Rig-arm64.zip", sums: sums) == nil, "verify ok")
    expect(RigUpdateSums.verify(file: f, name: "Worship-Rig-arm64.zip", sums: sums, apiDigest: want) == nil,
           "digest agrees")
    expect(RigUpdateSums.verify(file: f, name: "Worship-Rig-arm64.zip", sums: sums, apiDigest: a)
           == "digest-disagrees", "digest disagrees")
    expect(RigUpdateSums.verify(file: f, name: "other.zip", sums: sums) == "not-listed", "not listed")
    try? Data("hellO\n".utf8).write(to: f)
    expect(RigUpdateSums.verify(file: f, name: "Worship-Rig-arm64.zip", sums: sums) == "mismatch", "mismatch")
    expect(RigUpdateSums.verify(file: scratch.appendingPathComponent("nope"), name: "Worship-Rig-arm64.zip",
                                sums: sums) == "unreadable", "missing file")
}

// MARK: location

func testLocation() {
    let dir = scratch.appendingPathComponent("loc", isDirectory: true)
    let app = dir.appendingPathComponent("Worship Rig.app", isDirectory: true)
    try? fm.createDirectory(at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
    expect(RigUpdateLocation.check(app) == .ok, "writable folder: ok, got \(RigUpdateLocation.check(app))")
    expect(RigUpdateLocation.check(dir.appendingPathComponent("bin")) == .notAnApp, "not an .app")
    expect(RigUpdateLocation.isTranslocated(
        "/private/var/folders/x/T/AppTranslocation/1234-ABCD/d/Worship Rig.app"), "translocated path")
    expect(!RigUpdateLocation.isTranslocated("/Applications/Worship Rig.app"), "normal path")
    chmod(dir.path, 0o555)
    expect(RigUpdateLocation.check(app) == .notWritable, "read-only folder: not writable")
    chmod(dir.path, 0o755)
    chmod(app.path, 0o555)
    expect(RigUpdateLocation.check(app) == .notWritable, "read-only bundle: not writable")
    chmod(app.path, 0o755)
    // a read-only volume, as a mounted dmg is
    let img = scratch.appendingPathComponent("ro.dmg")
    let mnt = scratch.appendingPathComponent("ro-mnt", isDirectory: true)
    let src = scratch.appendingPathComponent("ro-src", isDirectory: true)
    try? fm.createDirectory(at: src.appendingPathComponent("Worship Rig.app/Contents"),
                            withIntermediateDirectories: true)
    try? fm.createDirectory(at: mnt, withIntermediateDirectories: true)
    if run("/usr/bin/hdiutil", ["create", "-quiet", "-srcfolder", src.path, "-format", "UDZO", "-ov", img.path]) == 0,
       run("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint", mnt.path, img.path]) == 0 {
        let v = RigUpdateLocation.check(mnt.appendingPathComponent("Worship Rig.app"))
        expect(v == .readOnly, "app on a mounted dmg: read-only, got \(v)")
        run("/usr/bin/hdiutil", ["detach", "-quiet", "-force", mnt.path])
    } else {
        expect(false, "could not make the test dmg")
    }
}

// MARK: bundle

/// A fake app: Info.plist and an executable; `exe` nil copies /usr/bin/true (a real Mach-O to sign).
func makeApp(_ at: URL, id: String = "com.ryanmye.worshiprig.native", version: String = "2.0.3",
             exe: Data? = nil) {
    try? fm.removeItem(at: at)
    let macos = at.appendingPathComponent("Contents/MacOS", isDirectory: true)
    try? fm.createDirectory(at: macos, withIntermediateDirectories: true)
    let info: [String: Any] = ["CFBundleIdentifier": id, "CFBundleShortVersionString": version,
                               "CFBundleExecutable": "Worship Rig", "CFBundlePackageType": "APPL",
                               "CFBundleName": "Worship Rig", "CFBundleVersion": "1"]
    let plist = try! PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
    try? plist.write(to: at.appendingPathComponent("Contents/Info.plist"))
    let bin = macos.appendingPathComponent("Worship Rig")
    if let exe {
        try? exe.write(to: bin)
    } else {
        try? fm.copyItem(at: URL(fileURLWithPath: "/usr/bin/true"), to: bin)
    }
}

func testIntel() {
    let x64 = ["Worship-Rig-x64.zip", "SHA256SUMS-x64"]
    let arm = ["Worship-Rig-arm64.zip", "SHA256SUMS"]
    let list = data([rel("v2.7.0", assets: arm), rel("v2.6.1", assets: arm + x64), rel("v2.6.2", assets: arm + [x64[0]])])
    guard case .success(let r) = RigUpdateRelease.pick(list, current: "2.6.0", arch: .x64) else {
        return expect(false, "x64: a release with Intel files is found")
    }
    expect(r.tag == "v2.6.1", "x64: newer releases without both Intel files are passed over")
    expect(r.zipURL.lastPathComponent == "Worship-Rig-x64.zip" && r.sumsURL.lastPathComponent == "SHA256SUMS-x64", "x64 files")
    expect(RigUpdateRelease.pick(data([rel("v2.7.0", assets: arm)]), current: "2.6.0", arch: .x64) == .failure(.noRelease),
           "x64: no Intel files at all is no release")
    if case .success(let a) = RigUpdateRelease.pick(list, current: "2.6.0") {
        expect(a.tag == "v2.7.0" && a.zipURL.lastPathComponent == "Worship-Rig-arm64.zip", "arm64 as before")
    } else { expect(false, "arm64 as before") }
    expect(RigUpdateArch.pick(builtForARM: false, translated: false) == .x64, "an Intel Mac")
    expect(RigUpdateArch.pick(builtForARM: false, translated: true) == .arm64, "the Intel build under Rosetta: arm64")
    expect(RigUpdateArch.pick(builtForARM: true, translated: false) == .arm64, "Apple Silicon")
}

func header(_ words: [UInt32], bigEndian: Bool) -> Data {
    var d = Data()
    for w in words {
        let v = bigEndian ? w.bigEndian : w.littleEndian
        withUnsafeBytes(of: v) { d.append(contentsOf: $0) }
    }
    return d
}

func testBundle() {
    let arm = RigUpdateArch.arm64.cpuType
    let hasARM64 = { (d: Data) in RigUpdateBundle.hasSlice(d, .arm64) }
    expect(hasARM64(header([0xFEED_FACF, arm, 0], bigEndian: false)), "thin arm64")
    expect(!hasARM64(header([0xFEED_FACF, 0x0100_0007, 3], bigEndian: false)), "thin x86_64")
    expect(hasARM64(header([0xCAFE_BABE, 2, 0x0100_0007, 3, 0, 0, 0, arm, 0, 0, 0, 0],
                                           bigEndian: true)), "universal with arm64")
    expect(!hasARM64(header([0xCAFE_BABE, 1, 0x0100_0007, 3, 0, 0, 0], bigEndian: true)),
           "universal x86 only")
    expect(!hasARM64(Data("#!/bin/sh\necho hi\n".utf8)), "a script is not arm64")
    expect(!hasARM64(Data([0xcf, 0xfa])), "too short")

    let dir = scratch.appendingPathComponent("bundles", isDirectory: true)
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let app = dir.appendingPathComponent("Worship Rig.app", isDirectory: true)
    let id = "com.ryanmye.worshiprig.native"
    let thinArm = header([0xFEED_FACF, arm, 0], bigEndian: false)
    let yes: (URL) -> Bool = { _ in true }
    let V = { (u: URL, cur: String, exp: String, sig: @escaping (URL) -> Bool) in
        RigUpdateBundle.validate(u, bundleID: id, current: cur, expected: exp, verifySignature: sig)
    }
    makeApp(app, exe: thinArm)
    expect(V(app, "2.0.2", "2.0.3", yes) == nil, "a good bundle passes")
    expect(V(app, "2.0.3", "2.0.3", yes) == "not-newer", "same version is not newer")
    expect(V(app, "2.0.4", "2.0.3", yes) == "not-newer", "older")
    expect(V(app, "2.0.2", "2.0.4", yes) == "not-the-release", "not the release we picked")
    expect(V(app, "2.0.2", "2.0.3", { _ in false }) == "signature", "signature refused")
    makeApp(app, id: "com.example.other", exe: thinArm)
    expect(V(app, "2.0.2", "2.0.3", yes) == "bundle-id", "other bundle id")
    makeApp(app, version: "banana", exe: thinArm)
    expect(V(app, "2.0.2", "2.0.3", yes) == "not-newer", "unreadable version")
    makeApp(app, exe: header([0xFEED_FACF, 0x0100_0007, 3], bigEndian: false))
    expect(V(app, "2.0.2", "2.0.3", yes) == "arch", "x86_64 only")
    // INTEL (D93): the same bundle is right for an Intel Mac, and the arm64 one is not
    let I = { (u: URL) in
        RigUpdateBundle.validate(u, bundleID: id, current: "2.0.2", expected: "2.0.3", arch: .x64, verifySignature: yes)
    }
    expect(I(app) == nil, "x64: an Intel bundle passes")
    makeApp(app, exe: thinArm)
    expect(I(app) == "arch", "x64: an arm64 bundle is refused")
    makeApp(app, exe: thinArm)
    try? fm.removeItem(at: app.appendingPathComponent("Contents/MacOS/Worship Rig"))
    expect(V(app, "2.0.2", "2.0.3", yes) == "not-an-app", "no executable")
    expect(V(dir.appendingPathComponent("none.app"), "2.0.2", "2.0.3", yes) == "not-an-app", "no bundle")

    // find: exactly one .app
    let unz = scratch.appendingPathComponent("unz", isDirectory: true)
    try? fm.createDirectory(at: unz.appendingPathComponent("Worship Rig.app"), withIntermediateDirectories: true)
    try? fm.createDirectory(at: unz.appendingPathComponent("__MACOSX"), withIntermediateDirectories: true)
    expect(RigUpdateBundle.find(in: unz)?.lastPathComponent == "Worship Rig.app", "find the app")
    try? fm.createDirectory(at: unz.appendingPathComponent("Other.app"), withIntermediateDirectories: true)
    expect(RigUpdateBundle.find(in: unz) == nil, "two apps: refused")

    // real codesign: ad hoc passes, a changed file after signing fails
    makeApp(app)
    let signed = run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app.path]) == 0
    expect(signed, "ad-hoc sign the fake app")
    expect(RigUpdateBundle.codesignVerifies(app), "ad-hoc signature verifies")
    expect(V(app, "2.0.2", "2.0.3", RigUpdateBundle.codesignVerifies) == nil, "full validate with codesign")
    let plist = app.appendingPathComponent("Contents/Info.plist")
    var p = (try? PropertyListSerialization.propertyList(from: Data(contentsOf: plist), format: nil))
        as? [String: Any] ?? [:]
    p["Extra"] = "tampered"
    try? PropertyListSerialization.data(fromPropertyList: p, format: .xml, options: 0).write(to: plist)
    expect(!RigUpdateBundle.codesignVerifies(app), "tampered bundle fails codesign")
    makeApp(app)
    expect(!RigUpdateBundle.codesignVerifies(app), "unsigned bundle fails codesign")
}

// MARK: quarantine

func testQuarantine() {
    let app = scratch.appendingPathComponent("q/Worship Rig.app", isDirectory: true)
    makeApp(app, exe: Data([0]))
    let link = app.appendingPathComponent("Contents/link")
    try? fm.createSymbolicLink(atPath: link.path, withDestinationPath: "/usr/bin/true")
    expect(!RigUpdateQuarantine.anyLeft(app), "fresh bundle: no quarantine")
    let val = "0081;00000000;Safari;"
    for u in [app, app.appendingPathComponent("Contents/Info.plist"), app.appendingPathComponent("Contents/MacOS")] {
        _ = setxattr(u.path, RigUpdateQuarantine.name, val, val.utf8.count, 0, 0)
    }
    expect(RigUpdateQuarantine.has(app), "quarantine set on the root")
    expect(RigUpdateQuarantine.anyLeft(app), "found")
    let r = RigUpdateQuarantine.strip(app)
    expect(r.removed == 3 && r.failed.isEmpty, "stripped 3, got \(r)")
    expect(!RigUpdateQuarantine.anyLeft(app), "none left")
    expect(!RigUpdateQuarantine.has(URL(fileURLWithPath: "/usr/bin/true")), "symlink target untouched/unchecked")
}

// MARK: helper text

func testHelperText() {
    let s = RigUpdateHelper.script
    expect(s.hasPrefix("#!/bin/sh\n"), "shebang at column 0")
    expect(s.contains("mv \"$app\" \"$backup\"") && s.contains("mv \"$new\" \"$app\""), "the two renames")
    expect(s.range(of: "rm -rf \"$backup\" || say")!.lowerBound > s.range(of: "mv \"$new\" \"$app\"")!.lowerBound,
           "the backup is deleted only after the new app is in place")
    let app = URL(fileURLWithPath: "/Applications/Worship Rig.app")
    expect(RigUpdateHelper.backupURL(for: app).path == "/Applications/.Worship Rig.app.rig-update-old", "backup path")
    let a = RigUpdateHelper.arguments(script: URL(fileURLWithPath: "/t/h.sh"), pid: 42, app: app,
                                      new: URL(fileURLWithPath: "/t/w/Worship Rig.app"),
                                      work: URL(fileURLWithPath: "/t/w"), result: URL(fileURLWithPath: "/r.txt"))
    expect(a == ["/t/h.sh", "42", "/Applications/Worship Rig.app", "/t/w/Worship Rig.app",
                 "/Applications/.Worship Rig.app.rig-update-old", "/t/w", "/r.txt"], "arguments \(a)")
}

testVersions()
testRelease()
testSums()
testLocation()
testIntel()
testBundle()
testQuarantine()
testHelperText()
testAppList() // lane DELTA (delta.swift)
if failures.isEmpty {
    print("ok \(passed)")
    exit(0)
}
for f in failures { print("FAIL \(f)") }
print("\(failures.count) failed, \(passed) passed")
exit(1)
