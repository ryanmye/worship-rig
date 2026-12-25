// A plugin's own sampled sounds, brought into My Samples with it (Rig 2.8, plugin API 1.6 `soundPack`, D96). Lane
// PLUGSOUNDS. macOS only. The pure half: files, hashes and rules, no app, so tools/plugins/swift-unit.sh tests it
// (tests/plugins/pack.swift). RigPluginPacks.swift drives it.
//
//   RigPluginPackSpec   the manifest's `soundPack`: the folder's name, its version, the digest of its files, and where a
//                       signed plugin's zip is (url, sha256, size). Without those three it comes only from the folder
//                       beside the plugin's own.
//   digest              SHA-256 of the canonical JSON {path: SHA-256} of every file (dot files and Finder's Icon left out):
//                       it says "this very folder", whoever put it there, so nobody downloads what they have
//   look                what a folder in My Samples is: not there, this version, an earlier one as it was published
//                       (`earlier`, or the one Rig put there), or something else: the user's, never written over
//   unpack / copy       a zip or a folder into a hidden work folder beside its place, everything checked there
//   place               the finished folder and the old one change places in one step (RENAME_SWAP), so there is never a
//                       half one, nor a moment without
//   leftovers           what a quit in the middle left: only our own hidden folders
#if os(macOS)
import Darwin
import Foundation

struct RigPluginPackSpec: Equatable {
    let name: String
    let version: String
    /// The digest of the folder's files.
    let files: String
    /// Their bytes in all.
    let bytes: Int64
    /// The digests of the versions published before: a folder that is one of them may be replaced.
    let earlier: [String]
    let url: URL?
    let sha256: String?
    let size: Int?

    var downloads: Bool { url != nil }
}

/// What Rig put in My Samples for a plugin (<plugins>/<id>/.pack.json).
struct RigPluginPackRecord: Equatable {
    struct File: Equatable {
        let size: Int64
        let mtime: Int64
        let sha: String
    }
    var name: String
    var version: String
    var digest: String
    var dir: String
    var files: [String: File]

    var json: [String: Any] {
        ["name": name, "version": version, "digest": digest, "dir": dir,
         "files": files.mapValues { [NSNumber(value: $0.size), NSNumber(value: $0.mtime), $0.sha] as [Any] }]
    }
    init(name: String, version: String, digest: String, dir: String, files: [String: File]) {
        self.name = name
        self.version = version
        self.digest = digest
        self.dir = dir
        self.files = files
    }
    init?(_ o: [String: Any]?) {
        guard let o, let n = o["name"] as? String, let v = o["version"] as? String, let d = o["digest"] as? String,
              let p = o["dir"] as? String, let f = o["files"] as? [String: [Any]] else { return nil }
        var files: [String: File] = [:]
        for (k, a) in f {
            guard a.count == 3, let s = (a[0] as? NSNumber)?.int64Value, let m = (a[1] as? NSNumber)?.int64Value,
                  let h = a[2] as? String else { return nil }
            files[k] = File(size: s, mtime: m, sha: h)
        }
        self.init(name: n, version: v, digest: d, dir: p, files: files)
    }
}

enum RigPluginPack {
    /// Ambient's is 155 MB today and may become 250. 512 MiB is twice that: room for years, and still half an hour on a
    /// slow line. Audio doesn't pack, so the files may be little more than the zip.
    static let zipMax = 512 << 20
    static let bytesMax: Int64 = 640 << 20
    static let filesMax = 4000
    static let fileMax = 64 << 20
    static let earlierMax = 64
    /// What must stay free on the disk after it.
    static var floor: Int64 = 1 << 30
    static let namePattern = #"[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}[A-Za-z0-9]"#
    static let audio: Set<String> = ["wav", "flac", "m4a", "aac", "mp3", "caf", "aif", "aiff"]
    /// Its list of instruments, and who made them: plain text.
    static let text: Set<String> = ["json", "md", "txt"]
    static let workPrefix = ".rig-pack-"
    static let recordName = ".pack.json"

    // MARK: the manifest's words

    /// The manifest's `soundPack`, or why it isn't one.
    static func parse(_ x: Any) -> Result<RigPluginPackSpec, RigPluginFilesError> {
        func bad(_ m: String) -> Result<RigPluginPackSpec, RigPluginFilesError> {
            .failure(RigPluginFilesError(code: "invalid", message: m))
        }
        guard let o = x as? [String: Any] else { return bad("soundPack must be an object") }
        let known: Set<String> = ["name", "version", "files", "bytes", "earlier", "url", "sha256", "size"]
        if let k = o.keys.sorted().first(where: { !known.contains($0) }) { return bad("soundPack has an unknown field \(k)") }
        func str(_ k: String) -> String? { o[k] is NSNumber ? nil : o[k] as? String }
        func whole(_ k: String, _ hi: Int64) -> Int64? {
            guard let n = o[k] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), let v = Int64(exactly: n.doubleValue),
                  v > 0, v <= hi else { return nil }
            return v
        }
        guard let name = str("name"), RigPluginManifest.matches(name, namePattern) else {
            return bad("soundPack.name is the folder's name: 2 to 64 of A-Z a-z 0-9 space _ . -")
        }
        guard let version = str("version"), RigPluginManifest.semver(version) != nil else {
            return bad("soundPack.version must be semver")
        }
        guard let files = str("files"), RigPluginSignature.isHex64(files) else {
            return bad("soundPack.files is the digest that rigp sounds prints")
        }
        guard let bytes = whole("bytes", bytesMax) else { return bad("soundPack.bytes: 1 to \(bytesMax)") }
        let earlier = o["earlier"] ?? [Any]()
        guard let list = earlier as? [Any], list.count <= earlierMax,
              list.allSatisfy({ ($0 as? String).map(RigPluginSignature.isHex64) == true }) else {
            return bad("soundPack.earlier lists the digests of at most \(earlierMax) earlier versions")
        }
        let web = ["url", "sha256", "size"].filter { o[$0] != nil }
        if !web.isEmpty && web.count < 3 { return bad("soundPack needs url, sha256 and size together, or none") }
        var url: URL?
        if !web.isEmpty {
            guard let u = str("url"), u.utf8.count <= 2048, let v = URL(string: u), v.scheme != nil, v.host != nil,
                  v.user == nil, u.hasSuffix(".zip") else { return bad("soundPack.url must be the address of a .zip") }
            guard let sha = str("sha256"), RigPluginSignature.isHex64(sha) else { return bad("soundPack.sha256") }
            guard whole("size", Int64(zipMax)) != nil else { return bad("soundPack.size: 1 to \(zipMax)") }
            url = v
        }
        return .success(RigPluginPackSpec(name: name, version: version, files: files, bytes: bytes,
                                          earlier: list.compactMap { $0 as? String }, url: url, sha256: str("sha256"),
                                          size: url == nil ? nil : whole("size", Int64(zipMax)).map(Int.init)))
    }

    /// May this file be in a pack? Audio and plain text only, and nothing that would make it a pack of songs
    /// (docs/patch-packs.md): a plugin makes songs by asking for them.
    static func allowed(_ rel: String) -> Bool {
        let parts = rel.split(separator: "/")
        let ext = (parts.last?.split(separator: ".").last).map { $0.lowercased() } ?? ""
        guard rel.contains("."), audio.contains(ext) || text.contains(ext) else { return false }
        return parts.first?.lowercased() != "songs" && rel.lowercased() != "pack.json"
    }

    // MARK: what a folder is

    struct Contents: Equatable {
        var files: [String: RigPluginPackRecord.File]
        var digest: String
        var bytes: Int64 { files.values.reduce(0) { $0 + $1.size } }
    }

    static func digest(_ files: [String: String]) -> String {
        RigPluginFiles.sha256Hex(RigCanonicalJSON.encode(files) ?? Data())
    }

    /// Finder's own: they come by themselves and say nothing about who changed what.
    private static func mine(_ rel: String) -> Bool { rel.split(separator: "/").last.map { $0 != "Icon\r" } ?? false }

    /// Every file of `dir` with its hash; one that `known` has at the same size and time isn't read again. nil: there is
    /// no such folder, or it can't all be read here (a file only in the cloud). Reads every file: never on the main thread.
    static func contents(_ dir: URL, known: [String: RigPluginPackRecord.File] = [:]) -> Contents? {
        guard let look = RigPluginFolderLook.at(dir, max: filesMax * 2), look.waiting == nil else { return nil }
        var out: [String: RigPluginPackRecord.File] = [:]
        for (rel, e) in look.files where mine(rel) {
            if let k = known[rel], k.size == e.size, k.mtime == e.mtime {
                out[rel] = k
                continue
            }
            // a name or a kind of file no pack has: the hash of nothing, so the digest is nobody's
            let sha = RigPluginFiles.sha256(dir, rel, max: fileMax) ?? "-"
            out[rel] = .init(size: e.size, mtime: e.mtime, sha: sha)
        }
        return Contents(files: out, digest: digest(out.mapValues(\.sha)))
    }

    enum Found: Equatable {
        case none
        /// This very version, or a later one that Rig put there.
        case current
        /// An earlier one, as it was published.
        case older
        /// The user's own, or changed by them: never written over.
        case changed
    }

    /// What `dir` is to `spec`, and a record of it when it is one Rig may look after.
    static func look(_ dir: URL, spec: RigPluginPackSpec, record: RigPluginPackRecord?)
        -> (found: Found, record: RigPluginPackRecord?) {
        var st = stat()
        guard lstat(dir.path, &st) == 0 else { return (.none, nil) }
        // a link to a folder somewhere else is the user's arrangement
        guard (st.st_mode & S_IFMT) == S_IFDIR else { return (.changed, nil) }
        let ours = record.flatMap { $0.dir == dir.path ? $0 : nil }
        guard let c = contents(dir, known: ours?.files ?? [:]) else { return (.changed, nil) }
        if c.files.isEmpty { return (.older, nil) } // an empty folder holds nothing of anybody's
        func rec(_ v: String) -> RigPluginPackRecord {
            .init(name: spec.name, version: v, digest: c.digest, dir: dir.path, files: c.files)
        }
        if c.digest == spec.files { return (.current, rec(spec.version)) }
        if let ours, ours.digest == c.digest {
            let later = RigPluginManifest.compareVersions(ours.version, spec.version) == 1
            return (later ? .current : .older, rec(ours.version))
        }
        return spec.earlier.contains(c.digest) ? (.older, rec("0.0.0")) : (.changed, nil)
    }

    /// The same question by names, sizes and times alone, for a folder with a record: true: nothing moved since.
    static func untouched(_ r: RigPluginPackRecord) -> Bool {
        guard let look = RigPluginFolderLook.at(URL(fileURLWithPath: r.dir), max: filesMax * 2), look.waiting == nil else {
            return false
        }
        let now = look.files.filter { mine($0.key) }
        return now.count == r.files.count && now.allSatisfy { rel, e in
            r.files[rel].map { $0.size == e.size && $0.mtime == e.mtime } == true
        }
    }

    // MARK: getting one ready

    /// Room for it beside what must stay free, or why not. `volume`: a folder on the disk it goes to.
    static func room(_ need: Int64, free: Int64?) -> RigPluginFilesError? {
        guard let free, free < need + floor else { return nil }
        let mb = { (n: Int64) in "\(max(1, Int((Double(n) / 1e6).rounded()))) MB" }
        return RigPluginFilesError(code: "disk", message: "there isn’t enough room on the disk: it needs \(mb(need)) and "
            + "\(mb(floor)) to spare, and \(mb(max(0, free))) are free")
    }

    /// The downloaded zip, checked and unpacked in `work`: the finished folder and its contents.
    static func unpack(_ zip: URL, spec: RigPluginPackSpec, work: URL) -> Result<(URL, Contents), RigPluginFilesError> {
        func bad(_ code: String, _ m: String) -> Result<(URL, Contents), RigPluginFilesError> {
            .failure(RigPluginFilesError(code: code, message: m))
        }
        let size = ((try? FileManager.default.attributesOfItem(atPath: zip.path))?[.size] as? NSNumber)?.intValue
        guard size == spec.size, let sha = try? RigUpdateSums.sha256(of: zip), sha == spec.sha256 else {
            return bad("checksum", "what came isn’t what was signed, so it was thrown away")
        }
        switch RigPluginZip.scan(zip, files: filesMax, bytes: bytesMax, file: fileMax) {
        case .failure(let e): return .failure(e)
        case .success(let names):
            for n in names {
                guard n.hasPrefix(spec.name + "/"), allowed(String(n.dropFirst(spec.name.count + 1))) else {
                    return bad("invalid", "it holds \(n), which doesn’t belong in a folder of sounds")
                }
            }
        }
        let out = work.appendingPathComponent("unzipped", isDirectory: true)
        let ditto = Process()
        ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", "--noqtn", "--norsrc", "--noextattr", "--noacl", zip.path, out.path]
        ditto.standardOutput = FileHandle.nullDevice
        ditto.standardError = FileHandle.nullDevice
        do { try ditto.run() } catch { return bad("failed", "it could not be unpacked: \(error.localizedDescription)") }
        ditto.waitUntilExit()
        guard ditto.terminationStatus == 0 else { return bad("failed", "it could not be unpacked") }
        return finish(out.appendingPathComponent(spec.name, isDirectory: true), spec: spec)
    }

    /// The folder beside a plugin's own, copied into `work` when it is what the plugin names. nil: it is something else.
    static func copy(_ from: URL, spec: RigPluginPackSpec, work: URL) -> Result<(URL, Contents), RigPluginFilesError>? {
        guard let c = RigPluginFolderLook.withoutFetching({ contents(from) }), c.digest == spec.files else { return nil }
        let to = work.appendingPathComponent("copy", isDirectory: true).appendingPathComponent(spec.name, isDirectory: true)
        let fm = FileManager.default
        do {
            for rel in c.files.keys {
                guard allowed(rel) else {
                    return .failure(.init(code: "invalid", message: "\(rel) doesn’t belong in a folder of sounds"))
                }
                let t = to.appendingPathComponent(rel)
                try fm.createDirectory(at: t.deletingLastPathComponent(), withIntermediateDirectories: true)
                // a clone where the disk can (no second 155 MB), else a copy; its data only
                guard copyfile(from.appendingPathComponent(rel).path, t.path, nil,
                               copyfile_flags_t(COPYFILE_DATA | COPYFILE_NOFOLLOW_SRC)) == 0 else {
                    return .failure(.init(code: "failed", message: "\(rel) could not be copied"))
                }
            }
        } catch { return .failure(.init(code: "failed", message: error.localizedDescription)) }
        return finish(to, spec: spec)
    }

    /// The last look before it goes in place: the very files that were signed, plain and readable.
    private static func finish(_ dir: URL, spec: RigPluginPackSpec) -> Result<(URL, Contents), RigPluginFilesError> {
        for u in FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? [] {
            var st = stat()
            guard lstat(u.path, &st) == 0 else { continue }
            chmod(u.path, (st.st_mode & S_IFMT) == S_IFDIR ? 0o755 : 0o644)
        }
        chmod(dir.path, 0o755)
        guard let c = contents(dir), c.digest == spec.files, c.files["manifest.json"] != nil else {
            return .failure(.init(code: "checksum", message: "its files aren’t what was signed, so it was thrown away"))
        }
        return .success((dir, c))
    }

    // MARK: putting it in place

    /// A new hidden work folder in `root` (My Samples: the same disk as the folder's place, and never scanned).
    static func makeWork(_ root: URL) -> URL? {
        let fm = FileManager.default
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)
        let w = root.appendingPathComponent(workPrefix + UUID().uuidString, isDirectory: true)
        return (try? fm.createDirectory(at: w, withIntermediateDirectories: false,
                                        attributes: [.posixPermissions: 0o700])) == nil ? nil : w
    }

    /// `from` (in its work folder) becomes `to`. What was there is in the work folder after, and goes with it. nil: done.
    static func place(_ from: URL, to: URL) -> RigPluginFilesError? {
        var st = stat()
        let there = lstat(to.path, &st) == 0
        if renamex_np(from.path, to.path, UInt32(there ? RENAME_SWAP : RENAME_EXCL)) == 0 { return nil }
        guard there, errno == ENOTSUP || errno == EINVAL else {
            return .init(code: "failed", message: "the folder could not be put in My Samples: \(String(cString: strerror(errno)))")
        }
        // a disk without swaps (not APFS): two steps, and back if the second fails
        let aside = from.deletingLastPathComponent().appendingPathComponent("old-" + UUID().uuidString)
        guard rename(to.path, aside.path) == 0 else {
            return .init(code: "failed", message: "the old folder could not be moved: \(String(cString: strerror(errno)))")
        }
        if rename(from.path, to.path) == 0 { return nil }
        let why = String(cString: strerror(errno))
        rename(aside.path, to.path)
        return .init(code: "failed", message: "the folder could not be put in My Samples: \(why)")
    }

    /// 2.14: the work folder of sounds that wait, if it is one of ours in `roots` (never a path from the hint alone).
    static func waitingWork(_ dir: URL, in roots: [URL]) -> URL? {
        let work = dir.deletingLastPathComponent().standardizedFileURL, n = work.lastPathComponent
        guard n.hasPrefix(workPrefix), UUID(uuidString: String(n.dropFirst(workPrefix.count))) != nil,
              roots.contains(where: { $0.standardizedFileURL.path == work.deletingLastPathComponent().path }) else { return nil }
        return work
    }

    /// 2.14: those sounds, every file read again: exactly what `spec` names, or nil.
    static func reopen(_ dir: URL, spec: RigPluginPackSpec, in roots: [URL]) -> Contents? {
        var st = stat()
        guard dir.lastPathComponent == spec.name, waitingWork(dir, in: roots) != nil, lstat(dir.path, &st) == 0,
              (st.st_mode & S_IFMT) == S_IFDIR, let c = contents(dir), c.digest == spec.files else { return nil }
        return c
    }

    /// At launch: the work folders an earlier run left in `root`.
    /// `keep` (2.14): the ones whose sounds are ready and wait (paths).
    static func leftovers(_ root: URL, keep: Set<String> = []) {
        for n in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        where n.hasPrefix(workPrefix) && UUID(uuidString: String(n.dropFirst(workPrefix.count))) != nil
            && !keep.contains(root.appendingPathComponent(n).standardizedFileURL.path) {
            try? FileManager.default.removeItem(at: root.appendingPathComponent(n))
        }
    }

    // MARK: a plugin and its sounds side by side

    /// The plugin in a folder the user chose: that folder, or the one plugin's folder in it (a download holds
    /// "Ambient" and "Ambient sounds").
    static func pluginFolder(_ picked: URL) -> Result<URL, RigPluginFilesError> {
        func kind(_ d: URL) -> String? {
            guard let m = RigPluginFiles.readSmall(d, "manifest.json", max: 1 << 20),
                  let o = (try? JSONSerialization.jsonObject(with: m)) as? [String: Any] else { return nil }
            return o["api"] != nil || o["kind"] != nil ? "plugin" : o["instruments"] != nil ? "sounds" : nil
        }
        let here = FileManager.default.fileExists(atPath: picked.appendingPathComponent("manifest.json").path)
        if here, kind(picked) != "sounds" { return .success(picked) }
        if here {
            return .failure(.init(code: "invalid", message: "that is a folder of sounds. Choose the plugin’s own folder, or "
                + "the one that holds both"))
        }
        let inside = ((try? FileManager.default.contentsOfDirectory(at: picked, includingPropertiesForKeys: nil,
                                                                    options: .skipsHiddenFiles)) ?? [])
            .filter { kind($0) == "plugin" }
        return .success(inside.count == 1 ? inside[0] : picked)
    }
}
#endif
