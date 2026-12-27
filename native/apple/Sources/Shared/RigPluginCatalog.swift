// The plugin catalogue (Rig 2.1, D65; PLUGINS-PROPOSAL §4.4, §5 flows 1, 3, 5). Lane PLUGINS21. Pure (Foundation,
// CryptoKit), so tools/plugins/swift-unit.sh tests it without the app; RigPluginCatalogHost drives it in the app.
//
// index.json, on the project's Pages site (docs/site/plugins/index.json → RigPluginCatalog.defaultURL):
//   {"seq": <int>, "generated": "<ISO 8601>", "keyId": "rig-2026-a",
//    "plugins": [{"id", "name", "version", "minRig", "description", "kind",
//                 "zip": {"url", "sha256", "size"}, "permissionsSummary"?: ["…"],
//                 "soundPack"?: {"name", "version", "size"},   (Rig 2.8, D96; in "newer" and "large" too)
//                 "newer"?: [{"version", "minRig", "description"?, "zip": {…}, "permissionsSummary"?}],
//                 "large"?: [the same]}],
//    "packs"?: [the same entry, kind "content", with its "soundPack", and "group"? "label"?],   (Rig 2.9, D100)
//    "revoked": [{"id", "versions": ["1.0.0"]}],
//    "sig": "<base64 Ed25519>"}
// `sig` is keyId's signature over RigCanonicalJSON of the whole object with "sig" removed (no detached file).
//
//   parse       the signature first (a pinned key, or a test key), then every field. One bad entry refuses the whole
//               catalogue: it is signed, so a bad field is a publishing bug that should be loud. Unknown fields are
//               allowed (they are signed too) so a later catalogue can add some.
//   newer       (Rig 2.2, D69) an entry's own fields are the release an older Rig reads (2.1 knows no other); `newer`
//               holds up to 8 later releases that need a later Rig, each checked like the entry, each version higher
//               than the entry's and listed once.
//   large       (Rig 2.8, D95) the same list again, for releases with a zip over 72 MiB: Rig 2.2 reads `newer` and
//               refuses the whole catalogue for one such zip in it. Rigs before 2.8 don't look at `large`.
//   packs       (Rig 2.9, D100) sound packs, in a list of their own: Rig 2.1 to 2.8 would show one in `plugins` as a plugin that
//               needs a later Rig, and don't look at `packs`. Settings › Sounds & Samples offers them (`packOffers`), Plugins
//               doesn't. Entries with one `group` are sizes of one pack, each with its `label`.
//   pick        the release this Rig works with: the highest version, not withdrawn, whose minRig it meets, among
//               the entry, its `newer` and its `large`; when none fits, the one with the lowest minRig (needs-rig names it).
//               Offers, updates, installs and the package checks all go through it.
//   accept      `seq` never goes back; the same seq must be the same catalogue (a changed one without a new seq is
//               refused); a first catalogue needs nothing.
//   offers      what Settings › Available shows for each entry against what is installed: install / installed /
//               update / older (a downgrade: no button) / needs-rig (greyed); a revoked version isn't offered.
//   installCheck   the same rules at the moment of an install: needs a newer Rig, revoked, a downgrade, or already
//               installed are refused, whatever the page asked.
//   RigPluginCatalogClient   one GET of the URL (ephemeral, 15 s, 1 MiB, redirects within the same origin only),
//               or a read of a file for tests.
//   RigPluginPackage         the downloaded zip: its size and SHA-256 against the entry, RigPluginZip's check, then
//               `ditto -x -k` into a new folder. RigPluginStore.stage then checks SIGNATURE.json and every file.
#if os(macOS)
import CryptoKit
import Foundation

struct RigPluginCatalogError: Error, Equatable {
    let code: String
    let message: String
}

/// One release of a listed plugin: an entry's own, or one of its `newer` (with the entry's id, name and kind).
struct RigPluginCatalogEntry: Equatable {
    let id: String
    let name: String
    let version: String
    let minRig: String
    let description: String
    let kind: String
    let zipURL: URL
    let sha256: String
    let size: Int
    let permissionsSummary: [String]
    /// PACKS (D100): it is in the catalogue's `packs`.
    var shelf: Shelf? = nil
    struct Shelf: Equatable {
        /// Entries of one group are sizes of one pack.
        let group: String
        let label: String
    }
    /// PLUGSOUNDS (D96): the sounds that come with it. Only said here: what is fetched is what its signed manifest names.
    var pack: Pack? = nil
    struct Pack: Equatable {
        let name: String
        let version: String
        let size: Int
    }
}

struct RigPluginCatalog {
    static let defaultURL = "https://ryanmye.github.io/worship-rig/plugins/index.json"
    static let maxBytes = 1 << 20
    static let maxEntries = 500
    /// Releases in one entry's `newer`, and in its `large`.
    static let maxNewer = 8
    static let maxZip = Int(RigPluginSoundPolicy.packageMax) + (8 << 20)

    let seq: Int
    let generated: String
    let keyId: String
    /// Each entry's own release (what Rig 2.1 reads). Use `pick`, not these, for anything this Rig offers or installs.
    /// The `packs` are in here too (`shelf`), after the plugins.
    let plugins: [RigPluginCatalogEntry]
    /// id → its `newer` and `large` releases (absent when it has none).
    let newer: [String: [RigPluginCatalogEntry]]
    let revoked: [String: Set<String>]
    /// SHA-256 of the signed content's canonical bytes: two catalogues with one seq must have the same.
    let digest: String
    /// The bytes as fetched (kept so the next launch can check them again and apply the revocations offline).
    let raw: Data

    /// CATALOG (D69): the release of `id` this Rig (`rigVersion`) works with (the header's `pick`); nil when `id` isn't
    /// listed or every listed release was withdrawn.
    func pick(_ id: String, rigVersion: String) -> RigPluginCatalogEntry? {
        plugins.first { $0.id == id }.flatMap { pick($0, rigVersion: rigVersion) }
    }

    private func pick(_ top: RigPluginCatalogEntry, rigVersion: String) -> RigPluginCatalogEntry? {
        func below(_ a: String, _ b: String) -> Bool { RigPluginManifest.compareVersions(a, b) == -1 }
        let live = ([top] + (newer[top.id] ?? [])).filter { !isRevoked($0.id, $0.version) }
        let fits = live.filter { Self.fits($0, rigVersion) }
        if let best = fits.max(by: { below($0.version, $1.version) }) { return best }
        guard let least = live.map(\.minRig).min(by: below) else { return nil }
        return live.filter { $0.minRig == least }.max { below($0.version, $1.version) }
    }

    private static func fits(_ e: RigPluginCatalogEntry, _ rigVersion: String) -> Bool {
        (RigPluginManifest.compareVersions(e.minRig, rigVersion) ?? 1) <= 0
    }

    func isRevoked(_ id: String, _ version: String) -> Bool { revoked[id]?.contains(version) == true }

    /// The download hosts a catalogue may name: GitHub and its asset host, over https on 443; or, for tests, one
    /// origin (`scheme://host:port`, RigDownloadHosts.origin).
    static func zipURLAllowed(_ url: URL, testOrigin: String?) -> Bool {
        RigDownloadHosts.allowed(url, testOrigin: testOrigin)
    }

    static func parse(_ data: Data, testOrigin: String? = nil) -> Result<RigPluginCatalog, RigPluginCatalogError> {
        func bad(_ code: String, _ m: String) -> Result<RigPluginCatalog, RigPluginCatalogError> {
            .failure(RigPluginCatalogError(code: code, message: m))
        }
        guard data.count <= maxBytes else { return bad("invalid", "the catalogue is over 1 MiB") }
        guard var o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return bad("invalid", "the catalogue is not a JSON object")
        }
        guard let sigText = o.removeValue(forKey: "sig") as? String, let sig = Data(base64Encoded: sigText),
              sig.count == 64 else { return bad("bad-signature", "the catalogue has no signature") }
        guard let keyId = o["keyId"] as? String else { return bad("bad-signature", "the catalogue names no key") }
        guard let canon = RigCanonicalJSON.encode(o) else {
            return bad("invalid", "the catalogue holds a value with no canonical form")
        }
        if let why = RigPluginKeys.verify(sig, of: canon, keyId: keyId) { return bad("bad-signature", why) }
        // signed: now every field
        guard let seqN = o["seq"] as? NSNumber, CFGetTypeID(seqN) != CFBooleanGetTypeID(),
              let seq = Int(exactly: seqN.doubleValue), seq >= 0 else { return bad("invalid", "seq") }
        guard let generated = o["generated"] as? String, generated.count <= 64 else {
            return bad("invalid", "generated")
        }
        guard let listed = o["plugins"] as? [Any], listed.count <= maxEntries else { return bad("invalid", "plugins") }
        guard let packs = (o["packs"] ?? [Any]()) as? [Any], packs.count <= maxEntries else { return bad("invalid", "packs") }
        var entries: [RigPluginCatalogEntry] = []
        var newer: [String: [RigPluginCatalogEntry]] = [:]
        var seen = Set<String>()
        for (k, x) in (listed + packs).enumerated() {
            let onShelf = k >= listed.count, at = onShelf ? "packs[\(k - listed.count)]" : "plugins[\(k)]"
            switch entry(x, testOrigin: testOrigin) {
            case .failure(let m): return bad("invalid", "\(at): \(m.message)")
            case .success(var e):
                guard seen.insert(e.id).inserted else { return bad("invalid", "\(at): \(e.id) listed twice") }
                if onShelf {
                    guard let s = shelf(x as? [String: Any] ?? [:], e) else {
                        return bad("invalid", "\(at): a sound pack is kind content, with soundPack, and group and label together")
                    }
                    e.shelf = s
                }
                entries.append(e)
                var more: [RigPluginCatalogEntry] = []
                for field in ["newer", "large"] { // LEAN (D95): `large` holds what Rig 2.2 can't read
                    switch laterReleases((x as? [String: Any])?[field], field, of: e, after: more,
                                         testOrigin: testOrigin) {
                    case .failure(let m): return bad("invalid", "\(at).\(m.message)")
                    case .success(let list): more += list
                    }
                }
                if !more.isEmpty { newer[e.id] = more }
            }
        }
        var revoked: [String: Set<String>] = [:]
        guard let rlist = (o["revoked"] ?? [Any]()) as? [Any] else { return bad("invalid", "revoked") }
        for (i, x) in rlist.enumerated() {
            guard let r = x as? [String: Any], let id = r["id"] as? String, RigPluginManifest.validId(id),
                  let vs = r["versions"] as? [Any], vs.count <= 1000 else { return bad("invalid", "revoked[\(i)]") }
            var set = revoked[id] ?? []
            for v in vs {
                guard let s = v as? String, RigPluginManifest.semver(s) != nil else {
                    return bad("invalid", "revoked[\(i)].versions")
                }
                set.insert(s)
            }
            revoked[id] = set
        }
        let digest = SHA256.hash(data: canon).map { String(format: "%02x", $0) }.joined()
        return .success(RigPluginCatalog(seq: seq, generated: generated, keyId: keyId, plugins: entries, newer: newer,
                                         revoked: revoked, digest: digest, raw: data))
    }

    private static func entry(_ x: Any, testOrigin: String?) -> Result<RigPluginCatalogEntry, RigPluginCatalogError> {
        func bad(_ f: String) -> Result<RigPluginCatalogEntry, RigPluginCatalogError> {
            .failure(RigPluginCatalogError(code: "invalid", message: f))
        }
        guard let e = x as? [String: Any] else { return bad("not an object") }
        guard let id = e["id"] as? String, RigPluginManifest.validId(id) else { return bad("id") }
        guard let name = e["name"] as? String, RigPluginText.isPlain(name, min: 1, max: 64) else { return bad("name") }
        guard let kind = e["kind"] as? String, RigPluginManifest.kinds.contains(kind) else { return bad("kind") }
        return release(e, id: id, name: name, kind: kind, description: "", testOrigin: testOrigin)
    }

    /// PACKS (D100): an entry of `packs`; nil: it isn't one.
    private static func shelf(_ o: [String: Any], _ e: RigPluginCatalogEntry) -> RigPluginCatalogEntry.Shelf? {
        guard e.kind == RigPluginManifest.Kind.content.rawValue, e.pack != nil else { return nil }
        if o["group"] == nil && o["label"] == nil { return .init(group: e.id, label: "") }
        guard let g = o["group"] as? String, RigPluginManifest.matches(g, "[a-z0-9][a-z0-9-]{0,31}"),
              let l = o["label"] as? String, RigPluginText.isPlain(l, min: 1, max: 24) else { return nil }
        return .init(group: g, label: l)
    }

    /// CATALOG (D69): an entry's `newer` or `large` (absent: none). The entry `top` was checked first, and `after` is what
    /// the other list gave.
    private static func laterReleases(_ x: Any?, _ field: String, of top: RigPluginCatalogEntry,
                                      after: [RigPluginCatalogEntry], testOrigin: String?)
        -> Result<[RigPluginCatalogEntry], RigPluginCatalogError> {
        func bad(_ f: String) -> Result<[RigPluginCatalogEntry], RigPluginCatalogError> {
            .failure(RigPluginCatalogError(code: "invalid", message: f))
        }
        guard let x else { return .success([]) }
        guard let list = x as? [Any], list.count <= maxNewer else { return bad(field) }
        var out: [RigPluginCatalogEntry] = []
        for (i, r) in list.enumerated() {
            guard let o = r as? [String: Any] else { return bad("\(field)[\(i)]: not an object") }
            switch release(o, id: top.id, name: top.name, kind: top.kind, description: top.description,
                           testOrigin: testOrigin) {
            case .failure(let m): return bad("\(field)[\(i)]: \(m.message)")
            case .success(let e):
                guard RigPluginManifest.compareVersions(e.version, top.version) == 1 else {
                    return bad("\(field)[\(i)]: \(e.version) is not above \(top.version)")
                }
                guard !(after + out).contains(where: {
                    RigPluginManifest.compareVersions($0.version, e.version) == 0
                }) else {
                    return bad("\(field)[\(i)]: \(e.version) listed twice")
                }
                out.append(e)
            }
        }
        return .success(out)
    }

    /// The fields each release has of its own, in an entry or in its `newer`; `description` when it gives none.
    private static func release(_ e: [String: Any], id: String, name: String, kind: String, description other: String,
                                testOrigin: String?) -> Result<RigPluginCatalogEntry, RigPluginCatalogError> {
        func bad(_ f: String) -> Result<RigPluginCatalogEntry, RigPluginCatalogError> {
            .failure(RigPluginCatalogError(code: "invalid", message: f))
        }
        guard let version = e["version"] as? String, RigPluginManifest.semver(version) != nil else {
            return bad("version")
        }
        guard let minRig = e["minRig"] as? String,
              RigPluginManifest.matches(minRig, RigPluginManifest.rigVersionPattern),
              RigPluginManifest.semver(minRig) != nil else { return bad("minRig") }
        let description = e["description"] as? String ?? other
        guard e["description"] == nil || e["description"] is String,
              RigPluginText.isPlain(description, min: 0, max: 1000) else { return bad("description") }
        guard let zip = e["zip"] as? [String: Any], let u = zip["url"] as? String, u.utf8.count <= 2048,
              let url = URL(string: u), zipURLAllowed(url, testOrigin: testOrigin) else { return bad("zip.url") }
        guard let sha = zip["sha256"] as? String, RigPluginSignature.isHex64(sha) else { return bad("zip.sha256") }
        guard let sizeN = zip["size"] as? NSNumber, CFGetTypeID(sizeN) != CFBooleanGetTypeID(),
              let size = Int(exactly: sizeN.doubleValue), size > 0, size <= maxZip else { return bad("zip.size") }
        var pack: RigPluginCatalogEntry.Pack?
        if let x = e["soundPack"] { // PLUGSOUNDS (D96): what comes with it, to say so before the install
            guard let p = x as? [String: Any], let n = p["name"] as? String,
                  RigPluginManifest.matches(n, RigPluginPack.namePattern), let v = p["version"] as? String,
                  RigPluginManifest.semver(v) != nil, let sN = p["size"] as? NSNumber,
                  CFGetTypeID(sN) != CFBooleanGetTypeID(), let s = Int(exactly: sN.doubleValue), s > 0,
                  s <= RigPluginPack.zipMax else { return bad("soundPack") }
            pack = .init(name: n, version: v, size: s)
        }
        var summary: [String] = []
        if let s = e["permissionsSummary"] {
            guard let a = s as? [Any], a.count <= 32 else { return bad("permissionsSummary") }
            for v in a {
                guard let t = v as? String, RigPluginText.isPlain(t, min: 1, max: 200) else {
                    return bad("permissionsSummary")
                }
                summary.append(t)
            }
        }
        return .success(RigPluginCatalogEntry(id: id, name: name, version: version, minRig: minRig,
                                              description: description, kind: kind, zipURL: url, sha256: sha,
                                              size: size, permissionsSummary: summary, pack: pack))
    }

    /// nil when `new` may replace the catalogue last accepted (`lastSeq`, `lastDigest`; nil for none); else why not.
    static func accept(_ new: RigPluginCatalog, lastSeq: Int?, lastDigest: String?) -> RigPluginCatalogError? {
        guard let last = lastSeq else { return nil }
        if new.seq < last {
            return RigPluginCatalogError(code: "rollback", message: "an older catalogue (\(new.seq) < \(last))")
        }
        if new.seq == last, let d = lastDigest, d != new.digest {
            return RigPluginCatalogError(code: "rollback", message: "a changed catalogue with the same seq (\(last))")
        }
        return nil
    }

    /// Available: one row per plugin with a release not revoked: the one this Rig works with (`pick`) and its state
    /// against `installed` (id → version). A needs-rig row's `minRig` is the lowest that would do.
    /// PLUGFOLDER (D66): an id in `fromFolder` (installed from a folder) is state `folder`: the catalogue never
    /// replaces it (RigPluginStore.originClash).
    func offers(installed: [String: String], fromFolder: Set<String> = [], rigVersion: String) -> [[String: Any]] {
        plugins.filter { $0.shelf == nil }.compactMap { pick($0, rigVersion: rigVersion) }.map { e in
            var o: [String: Any] = ["id": e.id, "name": RigPluginText.display(e.name, max: RigPluginText.nameMax),
                                    "version": e.version, "minRig": e.minRig, "kind": e.kind, "size": e.size,
                                    "description": RigPluginText.display(e.description,
                                                                         max: RigPluginText.descriptionMax),
                                    "permissionsSummary": e.permissionsSummary.map {
                                        RigPluginText.display($0, max: RigPluginText.labelMax)
                                    }]
            o["state"] = installed[e.id] != nil && fromFolder.contains(e.id) ? "folder"
                : Self.state(e, installed: installed[e.id], rigVersion: rigVersion)
            if let v = installed[e.id] { o["installed"] = v }
            if let p = e.pack { o["soundPack"] = ["name": p.name, "version": p.version, "size": p.size] }
            return o
        }
    }

    /// PACKS (D100): Settings › Sounds & Samples › More sounds: the sound packs this Rig can have, in the catalogue's order. One
    /// that needs a later Rig isn't shown: there is nothing to do about it here.
    func packOffers(installed: [String: String], rigVersion: String) -> [[String: Any]] {
        plugins.compactMap { top in
            guard let s = top.shelf, let e = pick(top, rigVersion: rigVersion), let p = e.pack,
                  Self.fits(e, rigVersion) else { return nil }
            return ["id": e.id, "name": RigPluginText.display(e.name, max: RigPluginText.nameMax), "version": e.version,
                    "description": RigPluginText.display(e.description, max: RigPluginText.descriptionMax),
                    "size": p.size, "group": s.group, "label": RigPluginText.display(s.label, max: 24),
                    "state": Self.state(e, installed: installed[e.id], rigVersion: rigVersion)]
        }
    }

    /// install | installed | update | older | needs-rig (and `folder` from `offers`, PLUGFOLDER)
    static func state(_ e: RigPluginCatalogEntry, installed: String?, rigVersion: String) -> String {
        if !fits(e, rigVersion) { return "needs-rig" }
        guard let v = installed else { return "install" }
        switch RigPluginManifest.compareVersions(e.version, v) ?? 0 {
        case 1: return "update"
        case 0: return "installed"
        default: return "older"
        }
    }

    /// The release that would update `id` from `installed` on this Rig, or nil.
    func update(_ id: String, installed: String, rigVersion: String) -> RigPluginCatalogEntry? {
        guard let e = pick(id, rigVersion: rigVersion),
              Self.state(e, installed: installed, rigVersion: rigVersion) == "update" else { return nil }
        return e
    }

    /// nil when `id` (its `pick`) may be installed from this catalogue now; else why not.
    /// PLUGFOLDER (D66): `fromFolder` = the installed copy came from a folder, which the catalogue never replaces.
    func installCheck(_ id: String, installed: String?, fromFolder: Bool = false,
                      rigVersion: String) -> RigPluginCatalogError? {
        guard let top = plugins.first(where: { $0.id == id }) else {
            return .init(code: "not-found", message: "\(id) is not in the catalogue")
        }
        guard let e = pick(top, rigVersion: rigVersion) else {
            return .init(code: "revoked", message: "\(top.version) was withdrawn")
        }
        if installed != nil && fromFolder {
            return .init(code: "origin", message: "\(id) was added from a folder. Remove it first to install it from "
                + "Worship Rig’s catalogue")
        }
        switch Self.state(e, installed: installed, rigVersion: rigVersion) {
        case "needs-rig": return .init(code: "needs-rig", message: "needs Worship Rig \(e.minRig) (this is \(rigVersion))")
        case "installed": return .init(code: "installed", message: "\(e.version) is already installed")
        case "older": return .init(code: "downgrade", message: "\(e.version) is older than the installed \(installed!)")
        default: return nil
        }
    }
}

// MARK: fetch

/// One GET of the catalogue (or a read of a test file). Callbacks on the main queue.
final class RigPluginCatalogClient: NSObject, URLSessionTaskDelegate {
    static let timeout: TimeInterval = 15
    let url: URL
    private var sessionMade = false
    private lazy var session: URLSession = {
        sessionMade = true
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = Self.timeout
        conf.timeoutIntervalForResource = Self.timeout
        conf.requestCachePolicy = .reloadIgnoringLocalCacheData
        conf.urlCache = nil
        conf.httpCookieStorage = nil
        conf.httpShouldSetCookies = false
        return URLSession(configuration: conf, delegate: self, delegateQueue: nil)
    }()

    init(url: URL) {
        self.url = url
    }

    // only a session that was made: touching the lazy one here would make a session whose delegate is this dying
    // object (a crash once it is invalidated)
    deinit { if sessionMade { session.invalidateAndCancel() } }

    /// A redirect stays on the catalogue's own origin (GitHub Pages may add a slash; it never leaves the host).
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(Self.sameOrigin(url, request.url) ? request : nil)
    }

    static func sameOrigin(_ a: URL, _ b: URL?) -> Bool {
        guard let b, let x = URLComponents(url: a, resolvingAgainstBaseURL: false),
              let y = URLComponents(url: b, resolvingAgainstBaseURL: false) else { return false }
        return RigDownloadHosts.origin(x) == RigDownloadHosts.origin(y) && y.user == nil && y.password == nil
    }

    func fetch(userAgent: String, _ done: @escaping (Result<Data, RigPluginCatalogError>) -> Void) {
        let finish: (Result<Data, RigPluginCatalogError>) -> Void = { r in DispatchQueue.main.async { done(r) } }
        if url.isFileURL {
            let path = url.path
            DispatchQueue.global(qos: .utility).async {
                let attrs = try? FileManager.default.attributesOfItem(atPath: path)
                guard attrs?[.type] as? FileAttributeType == .typeRegular,
                      ((attrs?[.size] as? NSNumber)?.intValue ?? Int.max) <= RigPluginCatalog.maxBytes,
                      let d = FileManager.default.contents(atPath: path) else {
                    return finish(.failure(.init(code: "offline", message: "the test catalogue cannot be read")))
                }
                finish(.success(d))
            }
            return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        session.dataTask(with: req) { data, response, error in
            if let error { return finish(.failure(.init(code: "offline", message: error.localizedDescription))) }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else { return finish(.failure(.init(code: "offline", message: "HTTP \(status)"))) }
            guard let data, data.count <= RigPluginCatalog.maxBytes else {
                return finish(.failure(.init(code: "invalid", message: "the catalogue is over 1 MiB")))
            }
            finish(.success(data))
        }.resume()
    }
}

// MARK: the package

enum RigPluginPackage {
    /// `zip` (downloaded for `entry`) checked and unpacked into `work`/unzipped (a new folder). Off the main thread.
    static func unpack(zip: URL, entry: RigPluginCatalogEntry, work: URL) -> Result<URL, RigPluginFilesError> {
        func bad(_ code: String, _ m: String) -> Result<URL, RigPluginFilesError> {
            .failure(RigPluginFilesError(code: code, message: m))
        }
        let size = ((try? FileManager.default.attributesOfItem(atPath: zip.path))?[.size] as? NSNumber)?.intValue
        guard size == entry.size else { return bad("checksum", "the download is \(size ?? -1) bytes, not \(entry.size)") }
        guard let sha = try? RigUpdateSums.sha256(of: zip) else { return bad("failed", "the download cannot be read") }
        guard sha == entry.sha256 else { return bad("checksum", "the download's SHA-256 doesn't match the catalogue") }
        switch RigPluginZip.scan(zip) {
        case .failure(let e): return .failure(e)
        case .success: break
        }
        let out = work.appendingPathComponent("unzipped", isDirectory: true)
        guard !FileManager.default.fileExists(atPath: out.path) else { return bad("failed", "the folder is in use") }
        let ditto = Process()
        ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", "--noqtn", "--norsrc", "--noextattr", "--noacl", zip.path, out.path]
        ditto.standardOutput = FileHandle.nullDevice
        ditto.standardError = FileHandle.nullDevice
        do { try ditto.run() } catch { return bad("failed", "unzip: \(error.localizedDescription)") }
        ditto.waitUntilExit()
        guard ditto.terminationStatus == 0 else { return bad("invalid", "unzip failed (ditto \(ditto.terminationStatus))") }
        return .success(out)
    }

    /// The whole download: `entry`'s zip to `work` (made here; the caller deletes it), checked and unpacked, then
    /// staged into `store` as a signed plugin that must be `entry.id` `entry.version`. `done` on the main queue.
    /// `source` (2.14.1): the version that is installed; what didn't change isn't downloaded (RigPluginDelta.swift).
    static func fetch(_ entry: RigPluginCatalogEntry, store: RigPluginStore, rigVersion: String, downloadBase: String,
                      work: URL, userAgent: String, source: RigDeltaSource? = nil, progress: ((Int64, Int64) -> Void)? = nil,
                      checking: (() -> Void)? = nil,
                      done: @escaping (Result<RigPluginStore.Staged, RigPluginFilesError>) -> Void) -> RigPluginDownload {
        let dl = RigPluginDownload(base: downloadBase, size: entry.size, sha256: entry.sha256, userAgent: userAgent, source: source)
        let zip = work.appendingPathComponent("package.zip")
        try? FileManager.default.createDirectory(at: work, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        dl.fetch(entry.zipURL, to: zip, progress: progress) { err in
            if let err { return done(.failure(RigPluginFilesError(code: "download", message: err))) }
            checking?()
            RigPluginStore.installQueue.async {
                let r: Result<RigPluginStore.Staged, RigPluginFilesError>
                switch unpack(zip: zip, entry: entry, work: work) {
                case .failure(let e): r = .failure(e)
                case .success(let dir):
                    do {
                        let s = try store.stage(from: dir, rigVersion: rigVersion, requireSigned: true)
                        if s.manifest.id != entry.id || s.manifest.version != entry.version {
                            store.discard(s)
                            r = .failure(RigPluginFilesError(code: "invalid", message: "the package is "
                                + "\(s.manifest.id) \(s.manifest.version), not \(entry.id) \(entry.version)"))
                        } else {
                            r = .success(s)
                        }
                    } catch let e as RigPluginFilesError {
                        r = .failure(e)
                    } catch {
                        r = .failure(RigPluginFilesError(code: "failed", message: "\(error)"))
                    }
                }
                DispatchQueue.main.async { done(r) }
            }
        }
        return dl
    }
}
#endif
