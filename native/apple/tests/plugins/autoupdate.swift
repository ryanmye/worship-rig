// Lane PLUGAUTO (Rig 2.6, D80): plugins that update by themselves: which ones and from where (RigPluginAutoUpdate.route,
// .on), the last check before an install (.check), the store's half (a signed folder plugin goes on from the catalogue;
// what stays, what is asked again) and the folder looks (RigPluginFolderLook, RigPluginFolderWatch).
import Darwin
import Foundation

func testAutoUpdate(_ scratch: String) {
    addUnitKey()
    testAutoRoute()
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("auto-\(getpid())")
    try? fm.removeItem(at: root)
    try! fm.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    testAutoCheck(root.appendingPathComponent("check"))
    testReuse(root.appendingPathComponent("reuse"))
    testWaiting(root.appendingPathComponent("waiting"))
    testWaitingSounds(root.appendingPathComponent("sounds"))
    testSoundsToCome()
    testAutoStore(root.appendingPathComponent("store"))
    testFolderLook(root.appendingPathComponent("look"))
    testFolderWatch()
}

private func testAutoRoute() {
    typealias A = RigPluginAutoUpdate
    func r(_ signed: Bool, _ cat: Bool, _ listed: Bool, _ untouched: Bool, _ folder: Bool) -> A.Route? {
        A.route(signed: signed, fromCatalogue: cat, listed: listed, untouched: untouched, hasFolder: folder)
    }
    expect(r(true, true, true, false, false) == .catalogue, "installed from the catalogue")
    expect(r(true, false, true, true, true) == .catalogue, "signed, from a folder, listed, unchanged: follows it")
    expect(r(true, false, true, false, true) == nil, "its folder changed: by hand (D66)")
    expect(r(true, false, false, true, true) == nil, "not listed: by hand")
    expect(r(false, false, true, true, true) == .folder, "unsigned: its folder, never the catalogue, listed or not")
    expect(r(false, false, true, true, false) == nil, "unsigned, no folder known")
    expect(r(false, true, true, true, true) == nil, "unsigned never follows the catalogue")
    expect(A.on(.catalogue, choice: nil) && !A.on(.folder, choice: nil), "on for the catalogue, off for a folder")
    expect(!A.on(.catalogue, choice: false) && A.on(.folder, choice: true) && !A.on(nil, choice: true), "the user's choice")
}

/// A plugin folder with `perms`, signed or not.
private func folder(_ dir: URL, _ id: String, _ version: String, perms: [String: Any] = ["notify": true],
                    signed: Bool = false, main: String = "hello();") {
    writePlugin(dir, id: id, version: version, perms: perms)
    try! Data(main.utf8).write(to: dir.appendingPathComponent("main.js"))
    if signed { signFolder(dir, id: id, version: version) }
}

/// 2.14: Update takes the copy that waits, if it is the package the catalogue names now.
private func testReuse(_ root: URL) {
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    let src = root.appendingPathComponent("src"), id = "org.example.reuse"
    func entry(_ v: String, _ sha: String, id e: String? = nil) -> RigPluginCatalogEntry {
        .init(id: e ?? id, name: "R", version: v, minRig: "2.0.0", description: "", kind: "integration",
              zipURL: URL(string: "https://github.com/x.zip")!, sha256: sha, size: 1, permissionsSummary: [])
    }
    folder(src, id, "1.2.0", signed: true)
    let s = try! store.stage(from: src, rigVersion: "2.0.0", requireSigned: true)
    typealias A = RigPluginAutoUpdate
    expect(A.reuses(s, sha: "aa", entry: entry("1.2.0", "aa")), "the very package: no second download")
    expect(!A.reuses(s, sha: "aa", entry: entry("1.3.0", "aa")), "a newer version is out")
    expect(!A.reuses(s, sha: "aa", entry: entry("1.2.0", "bb")), "the package was replaced")
    expect(!A.reuses(s, sha: "aa", entry: entry("1.2.0", "aa", id: "org.example.other")), "another plugin")
    expect(!A.reuses(s, sha: nil, entry: entry("1.2.0", "aa")), "a copy from a folder is no package")
    store.discard(s)
    folder(src, id, "1.2.0")
    let u = try! store.stage(from: src, rigVersion: "2.0.0")
    expect(!A.reuses(u, sha: "aa", entry: entry("1.2.0", "aa")), "not signed: never")
    store.discard(u)
}

/// 2.14: a download that waits is there after a restart, checked again from nothing.
private func testWaiting(_ root: URL) {
    let fm = FileManager.default
    let plugins = root.appendingPathComponent("Plugins"), src = root.appendingPathComponent("src"), id = "org.example.waits"
    let base = plugins.appendingPathComponent(id)
    func entry(_ v: String = "1.2.0", _ sha: String = "aa") -> RigPluginCatalogEntry {
        .init(id: id, name: "W", version: v, minRig: "2.0.0", description: "", kind: "integration",
              zipURL: URL(string: "https://github.com/x.zip")!, sha256: sha, size: 1, permissionsSummary: [])
    }
    func hidden() -> [String] { ((try? fm.contentsOfDirectory(atPath: base.path)) ?? []).filter { $0.hasPrefix(".") }.sorted() }
    func staged(_ store: RigPluginStore, _ v: String = "1.2.0") -> RigPluginStore.Staged {
        folder(src, id, v, signed: true)
        return try! store.stage(from: src, rigVersion: "2.0.0", requireSigned: true)
    }
    /// A run that ends with one waiting, then `touch` its folder, then the next launch.
    func again(_ e: RigPluginCatalogEntry?, _ touch: (URL) -> Void = { _ in }) -> Result<RigPluginStore.Staged, RigPluginFilesError>? {
        try? fm.removeItem(at: plugins)
        let first = RigPluginStore(root: plugins, persist: false)
        let s = staged(first)
        first.keepWaiting(s, sha: "aa")
        touch(s.staging)
        let next = RigPluginStore(root: plugins, persist: false)
        return next.waitingAtLaunch()[id].map { next.reopen(id, $0, entry: e, rigVersion: "2.0.0") }
    }
    func gone(_ r: Result<RigPluginStore.Staged, RigPluginFilesError>?, _ what: String) {
        guard case .failure = r else { return failures.append("\(what): \(String(describing: r))") }
        expect(hidden() == [], "\(what): deleted, \(hidden())")
    }
    if case .success(let s) = again(entry()) {
        expect(s.manifest.version == "1.2.0" && s.keyId == "test-unit" && s.hashes["main.js"] != nil, "kept over a restart")
        let store = RigPluginStore(root: plugins, persist: false)
        let p = try? store.commit(s, origin: "catalogue")
        expect(p?.manifest.version == "1.2.0" && p?.signed == true && hidden() == [], "and installed as it is: \(hidden())")
        if case .success = store.load(id, rigVersion: "2.0.0") {} else { failures.append("the kept copy doesn't load") }
    } else { failures.append("not kept: \(String(describing: again(entry())))") }

    gone(again(entry()) { try! Data("evil();".utf8).write(to: $0.appendingPathComponent("main.js")) }, "a changed file")
    gone(again(entry()) { try! Data("x".utf8).write(to: $0.appendingPathComponent("extra.js")) }, "a file more")
    gone(again(entry()) { try! fm.removeItem(at: $0.appendingPathComponent("main.js")) }, "a file less")
    gone(again(entry()) { try! fm.removeItem(at: $0.appendingPathComponent("SIGNATURE.json")) }, "no signature")
    gone(again(entry()) {
        let u = $0.appendingPathComponent("main.js")
        try! fm.removeItem(at: u)
        try! fm.createSymbolicLink(atPath: u.path, withDestinationPath: "/etc/hosts")
    }, "a link in it")
    gone(again(entry()) { d in // signed, but another version than the hint says
        folder(d, id, "1.1.0", signed: true)
    }, "an older signed one in its place")
    gone(again(entry("1.3.0", "bb")), "a newer version is out")
    gone(again(entry("1.2.0", "bb")), "the package was replaced")
    gone(again(nil), "withdrawn meanwhile: the catalogue names nothing")

    // a download that was cut short has no hint; one a plugin; a hint that points elsewhere is none
    try? fm.removeItem(at: plugins)
    let store = RigPluginStore(root: plugins, persist: false)
    let half = staged(store)
    let one = staged(store), two = staged(store, "1.3.0")
    store.keepWaiting(one, sha: "aa")
    store.keepWaiting(two, sha: "bb")
    expect(!fm.fileExists(atPath: one.staging.path) && store.waiting(id)?.version == "1.3.0", "one a plugin: the one before goes")
    let next = RigPluginStore(root: plugins, persist: false), w = next.waitingAtLaunch()
    RigPluginStore.installQueue.sync {}
    expect(w[id]?.folder == two.staging.lastPathComponent && !fm.fileExists(atPath: half.staging.path) && hidden().count == 2,
           "what was cut short goes at launch: \(hidden())")
    next.discard(two)
    expect(hidden() == [] && next.waiting(id) == nil, "discarded: the hint goes too")
    try! JSONSerialization.data(withJSONObject: ["id": id, "version": "1.2.0", "sha256": "aa", "folder": "../../src"])
        .write(to: base.appendingPathComponent(".waiting.json"))
    expect(next.waiting(id) == nil && next.waitingAtLaunch().isEmpty, "a hint can't point out of its folder")
}

/// 2.14: its sounds too: read again, every file; only from a work folder of ours in My Samples.
private func testWaitingSounds(_ root: URL) {
    let fm = FileManager.default
    try! fm.createDirectory(at: root, withIntermediateDirectories: true)
    func made(_ text: String = "tone") -> URL {
        let d = RigPluginPack.makeWork(root)!.appendingPathComponent("Bells")
        try! fm.createDirectory(at: d, withIntermediateDirectories: true)
        try! Data(text.utf8).write(to: d.appendingPathComponent("a.wav"))
        try! Data("{}".utf8).write(to: d.appendingPathComponent("manifest.json"))
        return d
    }
    let d = made(), digest = RigPluginPack.contents(d)!.digest
    let spec = RigPluginPackSpec(name: "Bells", version: "1.0.0", files: digest, bytes: 1, earlier: [], url: nil, sha256: nil, size: nil)
    let other = made()
    RigPluginPack.leftovers(root, keep: [RigPluginPack.waitingWork(d, in: [root])!.path])
    expect(fm.fileExists(atPath: d.path) && !fm.fileExists(atPath: other.path), "what waits stays at launch, the rest goes")
    expect(RigPluginPack.reopen(d, spec: spec, in: [root])?.digest == digest, "sounds kept over a restart")
    expect(RigPluginPack.reopen(d, spec: spec, in: [root.appendingPathComponent("else")]) == nil, "not from another place")
    expect(RigPluginPack.waitingWork(root.appendingPathComponent("Mine/Bells"), in: [root]) == nil, "never a folder that isn't ours")
    try! Data("other".utf8).write(to: d.appendingPathComponent("a.wav"))
    expect(RigPluginPack.reopen(d, spec: spec, in: [root]) == nil, "a changed recording")
}

/// 2.14: the bar counts the sounds only when they really come.
private func testSoundsToCome() {
    typealias A = RigPluginAutoUpdate
    let next = RigPluginCatalogEntry.Pack(name: "Bells", version: "1.3.0", size: 91)
    func have(_ v: String, _ name: String = "Bells") -> RigPluginPackRecord { .init(name: name, version: v, digest: "d", dir: "/x", files: [:]) }
    expect(A.soundsToCome(next, wanted: true, have: have("1.3.0"), found: .current) == nil, "here already")
    expect(A.soundsToCome(next, wanted: true, have: have("1.3.0"), found: nil) == nil, "here, not looked at yet")
    expect(A.soundsToCome(next, wanted: true, have: have("1.4.0"), found: .current) == nil, "a later one is here")
    expect(A.soundsToCome(next, wanted: true, have: have("1.2.0"), found: .current) == 91, "older than the new version wants")
    expect(A.soundsToCome(next, wanted: nil, have: have("0.0.0"), found: .older) == 91, "an earlier one, put there by hand")
    expect(A.soundsToCome(next, wanted: true, have: nil, found: RigPluginPack.Found.none) == 91, "missing")
    expect(A.soundsToCome(next, wanted: true, have: have("1.3.0"), found: RigPluginPack.Found.none) == 91, "the folder went")
    expect(A.soundsToCome(next, wanted: nil, have: nil, found: nil) == 91, "a first install: they come after the yes")
    expect(A.soundsToCome(next, wanted: nil, have: nil, found: nil, auto: true) == nil, "by itself nothing comes unasked")
    expect(A.soundsToCome(next, wanted: false, have: nil, found: nil) == nil, "the user said no")
    expect(A.soundsToCome(next, wanted: true, have: have("1.2.0"), found: .changed) == nil, "the user's own folder stays")
    expect(A.soundsToCome(next, wanted: true, have: have("1.2.0"), found: .current, held: "1.3.0") == nil, "ready, waits with the update")
    expect(A.soundsToCome(nil, wanted: true, have: nil, found: nil) == nil, "it brings none")
    let w = RigPluginWork(step: .checking, got: 5, total: 9, sounds: 4, auto: true).view
    expect(w["step"] as? String == "checking" && w["auto"] as? Bool == true && (w["total"] as? NSNumber)?.intValue == 9
           && (w["sounds"] as? NSNumber)?.intValue == 4, "what Settings hears of it")
}

private func testAutoCheck(_ root: URL) {
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    let src = root.appendingPathComponent("src")
    let id = "org.example.auto"
    func staged(_ id: String, _ version: String, _ perms: [String: Any] = ["notify": true],
                signed: Bool = false) -> RigPluginStore.Staged {
        folder(src, id, version, perms: perms, signed: signed)
        return try! store.stage(from: src, rigVersion: "2.0.0")
    }
    func check(_ now: RigInstalledPlugin, _ new: RigPluginStore.Staged, _ route: RigPluginAutoUpdate.Route,
               approved: [String: Any]? = ["notify": true], kind: String? = "integration",
               withdrawn: Bool = false) -> RigPluginAutoUpdate.Verdict {
        defer { store.discard(new) }
        return RigPluginAutoUpdate.check(now, new, route: route, approved: approved, approvedKind: kind, withdrawn: withdrawn)
    }
    func no(_ v: RigPluginAutoUpdate.Verdict, _ words: String, _ what: String) {
        if case .no(let why) = v, why.contains(words) { return expect(true, what) }
        failures.append("\(what): \(v)")
    }
    let free = try! store.commit(staged(id, "1.1.0"))
    let signed = try! store.commit(staged("org.example.autosigned", "1.1.0", signed: true), origin: "catalogue")

    expect(check(free, staged(id, "1.2.0"), .folder) == .install, "a higher version asking for the same")
    expect(check(free, staged(id, "1.2.0", [:]), .folder) == .install, "asking for less")
    expect(check(signed, staged(signed.id, "1.2.0", signed: true), .catalogue) == .install, "a signed one")
    // never more permissions
    expect(check(free, staged(id, "1.2.0", ["notify": true, "actions": ["panic"]]), .folder) == .ask, "more: it waits")
    expect(check(signed, staged(signed.id, "1.2.0", ["notify": true, "actions": ["panic"]], signed: true), .catalogue) == .ask,
           "more, signed: it waits too")
    expect(check(free, staged(id, "1.2.0"), .folder, kind: "content") == .ask, "another kind: it waits")
    expect(check(free, staged(id, "1.2.0"), .folder, approved: nil) == .ask, "a folder's, never allowed: it waits")
    expect(check(signed, staged(signed.id, "1.2.0", signed: true), .catalogue, approved: nil) == .install,
           "the catalogue's, never allowed: it stays off and asks for everything")
    // LAST28: other `exports` alone ask for nothing, for a signed plugin from the catalogue
    func ex(_ list: [(String, String)], _ more: [String: Any] = [:]) -> [String: Any] {
        ["notify": true, "exports": list.map { ["name": $0.0, "label": $0.1] }].merging(more) { $1 }
    }
    let had = ex([("next", "Next"), ("stop", "Stop")]), now = ex([("next", "Next mood"), ("rain", "Rain"), ("train", "Train")])
    expect(check(signed, staged(signed.id, "1.2.0", now, signed: true), .catalogue, approved: had) == .install,
           "exports added, gone and renamed: signed, from the catalogue: by itself")
    expect(check(signed, staged(signed.id, "1.2.0", now, signed: true), .catalogue) == .install, "the first exports too")
    expect(check(free, staged(id, "1.2.0", now), .folder, approved: had) == .ask, "unsigned: it waits, as before")
    expect(check(free, staged(id, "1.2.0", now, signed: true), .catalogue, approved: had) == .ask, "unsigned until now: it waits")
    for (k, v) in [("read", ["song"]), ("actions", ["panic"]), ("net", [["proto": "http", "host": "example.org", "port": 443, "scope": "internet"]]),
                   ("setlist", true), ("sounds", true), ("songs", true), ("play", true), ("panel", true), ("window", true)] as [(String, Any)] {
        let ask = ex([("next", "Next mood"), ("rain", "Rain")], [k: v])
        expect(!RigPluginGrants.coversUpdate(approved: had, requested: ask, trusted: true), "\(k) with new exports: it waits")
    }
    expect(!RigPluginGrants.coversUpdate(approved: ["exports": had["exports"]!], requested: now, trusted: true), "notify with new exports: it waits")
    expect(!RigPluginGrants.coversUpdate(approved: nil, requested: now, trusted: true), "never allowed: never covered")
    let change = RigPluginGrants.exportChange(from: had, to: now)
    expect(change.added == 2 && change.gone == [["name": "stop", "label": "Stop"]], "what the notice says: \(change)")
    // the approved record takes the new list over, so that they can be taught; not for an unsigned one
    for (sid, isSigned, origin) in [("org.example.exp", true, "catalogue"), ("org.example.expfree", false, "folder")] {
        _ = try! store.commit(staged(sid, "1.0.0", had, signed: isSigned), origin: origin)
        store.approve(sid, had, kind: "integration")
        let p = try! store.commit(staged(sid, "1.1.0", now, signed: isSigned), origin: origin)
        expect(RigPluginGrants.covers(approved: store.approved(sid), requested: p.manifest.permissions) == isSigned,
               "\(sid): approved with its new exports: \(isSigned)")
    }
    _ = try! store.commit(staged("org.example.exp", "1.2.0", ex([("next", "N")], ["actions": ["panic"]]), signed: true), origin: "catalogue")
    expect((store.approved("org.example.exp")?["exports"] as? [Any])?.count == 3, "asking for more besides: the approval stays, and the sheet names all of it")
    // never another id
    no(check(free, staged("org.example.other", "1.2.0"), .folder), "not org.example.auto", "another id")
    // never signed to unsigned
    no(check(signed, staged(signed.id, "1.2.0"), .folder), "not signed", "signed to unsigned")
    no(check(signed, staged(signed.id, "1.2.0"), .catalogue), "not signed", "signed to unsigned, from the catalogue")
    no(check(free, staged(id, "1.2.0"), .catalogue), "not signed", "the catalogue only brings signed ones")
    // never down, nor the same again, nor withdrawn
    no(check(free, staged(id, "1.0.9"), .folder), "not above", "a downgrade")
    no(check(free, staged(id, "1.1.0"), .folder), "not above", "the same version")
    no(check(free, staged(id, "1.1.0-rc.1"), .folder), "not above", "a pre-release of it")
    no(check(free, staged(id, "1.2.0"), .folder, withdrawn: true), "withdrawn", "a withdrawn version")
}

private func testAutoStore(_ root: URL) {
    let fm = FileManager.default
    let plugins = root.appendingPathComponent("Plugins")
    let store = RigPluginStore(root: plugins, persist: false)
    let src = root.appendingPathComponent("src")
    let rig = "2.0.0"
    func stage(_ id: String, _ v: String, signed: Bool, _ perms: [String: Any] = ["notify": true]) -> RigPluginStore.Staged {
        folder(src, id, v, perms: perms, signed: signed)
        return try! store.stage(from: src, rigVersion: rig)
    }
    func code(_ body: () throws -> Void) -> String {
        do { try body(); return "ok" } catch { return (error as? RigPluginFilesError)?.code ?? "\(error)" }
    }

    // signed, from a folder: the catalogue's next version takes its place, and everything of the user's stays
    let id = "org.example.follows"
    _ = try! store.commit(stage(id, "1.0.0", signed: true))
    expect(!store.fromCatalogue(id) && store.lastUpdate(id) == nil, "from a folder, never updated")
    store.approve(id, ["notify": true], kind: "integration")
    store.setSettings(id, RigPluginSettingsRecord(version: 1, values: ["n": 3]))
    store.setPlayUnder(id, true)
    expect(store.storageSet(id, "k", "kept", max: 1 << 18) == nil, "storage")
    store.flushStorage()
    let sounds = plugins.appendingPathComponent(id).appendingPathComponent(".sounds")
    try! fm.createDirectory(at: sounds, withIntermediateDirectories: true)
    try! Data("rain".utf8).write(to: sounds.appendingPathComponent("rain.wav"))
    expect(code { _ = try store.commit(stage(id, "1.1.0", signed: false), origin: "catalogue") } == "origin",
           "an unsigned copy never comes in as the catalogue's")
    expect((try? store.load(id, rigVersion: rig).get())?.manifest.version == "1.0.0", "still 1.0.0")
    expect(code { _ = try store.commit(stage(id, "1.1.0", signed: true), origin: "catalogue") } == "ok",
           "signed over signed: the catalogue goes on from the folder's")
    if case .success(let p) = store.load(id, rigVersion: rig) {
        expect(p.manifest.version == "1.1.0" && p.signed && store.fromCatalogue(id) && store.source(id) == nil,
               "from the catalogue now")
    } else { failures.append("the updated plugin did not load") }
    expect(store.approved(id)?["notify"] as? Bool == true && !store.isEnabled(id), "its approval stays; the host enables it")
    expect(store.settings(id)?.values["n"] as? Int == 3 && store.playUnder(id), "its settings stay")
    expect(store.storage(id)["k"] as? String == "kept"
           && fm.fileExists(atPath: plugins.appendingPathComponent("\(id)/data.json").path),
           "its storage stays")
    expect((try? Data(contentsOf: sounds.appendingPathComponent("rain.wav"))) == Data("rain".utf8), "the user's sounds stay")
    expect(store.lastUpdate(id)?["version"] as? String == "1.1.0" && (store.lastUpdate(id)?["at"] as? Double ?? 0) > 1e12,
           "when it was updated, and to what")
    expect(code { _ = try store.commit(stage(id, "1.2.0", signed: true)) } == "origin", "and no folder takes its place")

    // an installed copy whose signature no longer holds is not one to go on from
    let bent = "org.example.bent"
    _ = try! store.commit(stage(bent, "1.0.0", signed: true))
    let recURL = plugins.appendingPathComponent("\(bent)/installed.json")
    var rec = try! JSONSerialization.jsonObject(with: Data(contentsOf: recURL)) as! [String: Any]
    var files = rec["files"] as! [String: String]
    files["x.js"] = String(repeating: "0", count: 64)
    rec["files"] = files
    writeJSON(rec, recURL)
    expect(code { _ = try store.commit(stage(bent, "1.1.0", signed: true), origin: "catalogue") } == "origin",
           "a damaged record: refused")

    // unsigned from a folder: never replaced from the catalogue (D66), the switch's choice is kept over an update
    let free = "org.example.free2"
    _ = try! store.commit(stage(free, "1.0.0", signed: false))
    store.setAutoUpdate(free, true)
    expect(store.autoUpdateIds() == [free], "whose folder is looked at")
    expect(code { _ = try store.commit(stage(free, "1.1.0", signed: true), origin: "catalogue") } == "origin",
           "unsigned: the catalogue never takes its place")
    store.approve(free, ["notify": true], kind: "integration")
    _ = try! store.commit(stage(free, "1.1.0", signed: false))
    expect(store.autoUpdate(free) == true && store.approved(free) != nil, "the choice and the approval stay")

    // signed to unsigned, by hand (Update from folder): asked again in full, and the switch is back to its default
    let was = "org.example.wassigned"
    _ = try! store.commit(stage(was, "1.0.0", signed: true))
    store.approve(was, ["notify": true], kind: "integration")
    store.setAutoUpdate(was, true)
    _ = try! store.commit(stage(was, "1.1.0", signed: false))
    expect(store.approved(was) == nil && !store.isEnabled(was), "no longer signed: the sheet asks for everything again")
    expect(store.autoUpdate(was) == nil && store.autoUpdateIds() == [free], "a yes to signed updates is no yes to a folder's")
    try! store.remove(free)
    expect(store.autoUpdate(free) == nil, "Remove forgets the choice")
}

private func testFolderLook(_ root: URL) {
    let fm = FileManager.default
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    let src = root.appendingPathComponent("src")
    let id = "org.example.looked"
    expect(RigPluginFolderLook.at(src) == nil && RigPluginFolderLook.manifestStamp(src) == nil, "no folder: nothing")
    expect(RigPluginFolderLook.names(src) == nil, "no manifest")
    folder(src, id, "1.0.0", signed: true)
    let a = RigPluginFolderLook.at(src)
    expect(a.map { Set($0.files.keys) } == ["manifest.json", "main.js", "SIGNATURE.json"] && a?.waiting == nil,
           "its files: \(a.map { "\($0)" } ?? "nil")")
    expect(RigPluginFolderLook.at(src) == a, "the same twice")
    expect(RigPluginFolderLook.names(src).map { "\($0.id) \($0.version)" } == "\(id) 1.0.0", "its manifest")

    // is a signed plugin from a folder still what was added?
    let p = try! store.commit(try! store.stage(from: src, rigVersion: "2.0.0"))
    func untouched(_ dir: URL?) -> Bool { RigPluginFolderLook.untouched(p, source: dir) }
    expect(untouched(src), "unchanged since it was added")
    expect(untouched(nil) && untouched(root.appendingPathComponent("gone")), "its folder is gone: what is installed counts")
    try! Data().write(to: src.appendingPathComponent(".DS_Store"))
    expect(untouched(src), "Finder's own file is no change")
    try! Data("hello(); ".utf8).write(to: src.appendingPathComponent("main.js"))
    expect(!untouched(src), "a file was edited: someone works on it there")
    folder(src, id, "1.0.0", signed: true)
    try! Data("x".utf8).write(to: src.appendingPathComponent("new.js"))
    expect(!untouched(src), "a file more")
    folder(src, id, "1.3.0", signed: true)
    expect(!untouched(src), "a newer signed version in the folder: the catalogue leaves it alone")
    folder(src, "org.example.another", "1.0.0")
    expect(untouched(src), "another plugin is in that folder now: it says nothing about this one")
    try! Data("evil();".utf8).write(to: p.dir.appendingPathComponent("main.js"))
    expect(!untouched(nil), "the installed copy was changed")

    // not all here yet
    folder(src, id, "1.1.0")
    for name in [".main.js.icloud", "blob.bin.part", ".x.tmp", "big.WAV.download"] {
        let u = src.appendingPathComponent(name)
        try! Data().write(to: u)
        expect(RigPluginFolderLook.at(src)?.waiting != nil, "\(name): wait")
        try! fm.removeItem(at: u)
    }
    expect(RigPluginFolderLook.at(src)?.waiting == nil, "all here")
    try! fm.setAttributes([.posixPermissions: 0], ofItemAtPath: src.path)
    expect(RigPluginFolderLook.at(src) == nil && RigPluginFolderLook.names(src) == nil, "not readable: nothing")
    try! fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: src.path)
    let was = getiopolicy_np(3, 1)
    let inside = RigPluginFolderLook.withoutFetching { getiopolicy_np(3, 1) }
    expect(inside == 1 && getiopolicy_np(3, 1) == was, "no file is fetched from the cloud meanwhile: \(was) \(inside)")
}

private func testFolderWatch() {
    typealias L = RigPluginFolderLook
    typealias W = RigPluginFolderWatch
    let id = "org.example.w"
    let installed: [String: Int64] = ["manifest.json": 10, "main.js": 20, "lib/x.js": 30]
    func look(_ sizes: [String: Int64], t: Int64 = 1, waiting: String? = nil) -> L {
        L(files: sizes.mapValues { L.Entry(size: $0, mtime: t, ino: 1) }, waiting: waiting)
    }
    let full = look(["manifest.json": 10, "main.js": 25, "lib/x.js": 30])
    func step(_ w: inout W, _ l: L?, _ t: TimeInterval, _ v: String = "1.1.0", id other: String? = nil) -> W.Step {
        w.look(l, names: (other ?? id, v), id: id, version: "1.0.0", installed: installed, at: t)
    }
    var w = W()
    expect(step(&w, full, 0) == .again(30), "newer: first it must settle")
    expect(step(&w, full, 12) == .again(18), "not yet")
    expect(step(&w, full, 30) == .take, "the same for 30 s: taken")
    w = W()
    _ = step(&w, full, 0)
    let later = look(["manifest.json": 10, "main.js": 25, "lib/x.js": 31], t: 2)
    expect(step(&w, later, 29) == .again(30), "a file came in: from the start")
    let away = look(["manifest.json": 10, "main.js": 25, "lib/x.js": 31], waiting: "main.js is not on this Mac")
    expect(step(&w, away, 60) == .later
           && step(&w, later, 70) == .again(30), "one was evicted: wait, then from the start")
    expect(step(&w, nil, 80) == .later, "the folder is gone: nothing")
    // half synced
    expect(step(&w, look(["manifest.json": 11, "main.js": 25]), 100) == .again(600), "a file is missing: 10 minutes")
    expect(step(&w, look(["manifest.json": 11, "main.js": 20, "lib/x.js": 30]), 200) == .again(600),
           "only the manifest is new: 10 minutes")
    // what is not newer
    for v in ["1.0.0", "0.9.0", "1.0.0-rc.1"] { expect(step(&w, full, 300, v) == .nothing, "\(v) is not newer") }
    expect(step(&w, full, 300, "2.0.0", id: "org.example.other") == .nothing, "another plugin")
    expect(w.look(full, names: nil, id: id, version: "1.0.0", installed: installed, at: 300) == .later, "no manifest to read")
    // refused, or waiting for the user: not again until a file changes
    w = W()
    w.settled = full
    expect(step(&w, full, 0) == .later && step(&w, later, 1) == .again(30), "settled until it changes")
}
