// Plugins that update by themselves (Rig 2.6, D80). Lane PLUGAUTO. macOS only. Pure (Foundation, Darwin), so
// tools/plugins/swift-unit.sh tests it; RigPluginCatalogHost drives it in the app.
//
//   route      where an installed plugin's new versions come from by themselves:
//                catalogue  signed with a pinned key, and installed from the catalogue; or added from a folder, listed in
//                           the catalogue, and neither the installed copy nor that folder changed since (`untouched`)
//                folder     unsigned and added from a folder this Mac still knows
//                nil        neither (signed but not listed, or being worked on in its folder): only by hand (D66)
//   on         the user's switch: on by default for the catalogue, off for a folder (it runs whatever is put there)
//   check      the last word on an automatic update, asked when it is staged and again right before it is installed:
//              the same id, a higher version, never signed to unsigned, never one that was withdrawn, and no more
//              permissions than were approved (else it waits for the user)
//   reuses     2.14: is a copy that waits the very package the catalogue names now? Then Update installs it as it is
//   soundsToCome  2.14: how much of a plugin's own sounds would come after it: only what isn't on this Mac
//   RigPluginWork  2.14: what is done for a plugin right now (a download, the check, the install), for the bars in Settings
//   RigPluginFolderLook   what is in a folder now, by lstat alone: nothing is opened, so nothing that lives in the cloud
//              is fetched. A file that is not on this Mac (evicted, or still on its way) says so: `waiting`.
//   RigPluginFolderWatch  when a newer version in a folder is taken: only once two looks, `settle` apart, saw the same
//              files. `slowSettle` when the copy looks half done: a file the installed version has is missing, or only
//              manifest.json is new.
#if os(macOS)
import Darwin
import Foundation

enum RigPluginAutoUpdate {
    enum Route: String { case catalogue, folder }

    static func route(signed: Bool, fromCatalogue: Bool, listed: Bool, untouched: Bool, hasFolder: Bool) -> Route? {
        if !signed { return !fromCatalogue && hasFolder ? .folder : nil }
        return fromCatalogue || (listed && untouched) ? .catalogue : nil
    }

    static func on(_ route: Route?, choice: Bool?) -> Bool {
        guard let route else { return false }
        return choice ?? (route == .catalogue)
    }

    enum Verdict: Equatable {
        case install
        /// It asks for more than was approved: the user's Update, and the sheet.
        case ask
        case no(String)
    }

    static func check(_ now: RigInstalledPlugin, _ new: RigPluginStore.Staged, route: Route, approved: [String: Any]?,
                      approvedKind: String?, withdrawn: Bool) -> Verdict {
        let m = new.manifest
        guard m.id == now.id else { return .no("it is \(m.id), not \(now.id)") }
        guard RigPluginManifest.compareVersions(m.version, now.manifest.version) == 1 else {
            return .no("\(m.version) is not above the installed \(now.manifest.version)")
        }
        if new.keyId == nil && (now.signed || route == .catalogue) { return .no("it is not signed") }
        if withdrawn { return .no("\(m.version) was withdrawn") }
        guard let approved else {
            // never allowed, so it is off and asks for everything when it is turned on: a catalogue update changes
            // nothing about that; a folder's waits for the user
            return route == .catalogue ? .install : .ask
        }
        if let k = approvedKind, k != m.kind.rawValue { return .ask }
        return RigPluginGrants.coversUpdate(approved: approved, requested: m.permissions,
                                            trusted: route == .catalogue && now.signed && new.keyId != nil) ? .install : .ask
    }
}

extension RigPluginAutoUpdate {
    /// `sha`: the SHA-256 of the package `staged` came from (nil: from a folder).
    static func reuses(_ staged: RigPluginStore.Staged, sha: String?, entry: RigPluginCatalogEntry) -> Bool {
        staged.keyId != nil && staged.manifest.id == entry.id && staged.manifest.version == entry.version
            && sha == entry.sha256
    }

    /// The bytes of sounds that come after the version `next` belongs to; nil: none. `wanted`: the user's yes or no, nil when
    /// nobody was asked. `have`: what Rig put in My Samples for it; `found`: what the folder is now (nil: not looked at yet);
    /// `held`: the version that is ready already. `auto`: an update by itself, which fetches nothing unasked.
    static func soundsToCome(_ next: RigPluginCatalogEntry.Pack?, wanted: Bool?, have: RigPluginPackRecord?,
                             found: RigPluginPack.Found?, held: String? = nil, auto: Bool = false) -> Int? {
        guard let next, wanted != false, held != next.version, found != .changed else { return nil }
        let gone = found.map { $0 == RigPluginPack.Found.none } ?? false
        guard !gone, let have, have.name == next.name else { return auto && wanted != true ? nil : next.size }
        return RigPluginManifest.compareVersions(have.version, next.version) == -1 ? next.size : nil
    }
}

/// What is done for a plugin right now.
struct RigPluginWork: Equatable {
    enum Step: String { case downloading, checking, installing }
    var step: Step
    /// Bytes; only a download has them.
    var got: Int64 = 0
    var total: Int64 = 0
    /// How much of `total` its sounds are.
    var sounds: Int64 = 0
    /// Rig began it by itself.
    var auto = false
    /// 2.14.1: `total` may still turn out to be less: an earlier version of its sounds is here.
    var atMost = false

    var view: [String: Any] {
        ["step": step.rawValue, "got": NSNumber(value: got), "total": NSNumber(value: total), "sounds": NSNumber(value: sounds),
         "auto": auto, "atMost": atMost]
    }
}

/// The files of a folder now (dot files left out, as an install leaves them out).
struct RigPluginFolderLook: Equatable {
    struct Entry: Equatable {
        let size: Int64
        let mtime: Int64
        let ino: UInt64
    }

    var files: [String: Entry] = [:]
    /// Why the folder isn't all here yet, or nil. Files that are only in the cloud are still in `files`.
    var waiting: String?

    /// Names that download and sync programs give a file on its way.
    static let partSuffixes = [".icloud", ".part", ".partial", ".download", ".crdownload", ".tmp"]
    /// sys/stat.h SF_DATALESS: the file is here in name only (iCloud Drive, Dropbox, any File Provider).
    static let dataless: UInt32 = 0x4000_0000

    private static func isDir(_ st: stat) -> Bool { (st.st_mode & S_IFMT) == S_IFDIR }

    private static func ns(_ st: stat) -> Int64 {
        Int64(st.st_mtimespec.tv_sec) &* 1_000_000_000 &+ Int64(st.st_mtimespec.tv_nsec)
    }

    /// nil: the folder is gone, or can't be read.
    static func at(_ dir: URL, max: Int = RigPluginFiles.maxFiles) -> RigPluginFolderLook? {
        guard let root = RigPluginFiles.realpath(dir.path) else { return nil }
        var st = stat()
        guard lstat(root, &st) == 0, isDir(st) else { return nil }
        var out = RigPluginFolderLook()
        if st.st_flags & dataless != 0 {
            out.waiting = "the folder is not on this Mac"
            return out
        }
        return walk(root, "", 0, max, &out) ? out : nil
    }

    private static func walk(_ root: String, _ rel: String, _ depth: Int, _ max: Int,
                             _ out: inout RigPluginFolderLook) -> Bool {
        guard depth <= 32, let d = opendir(rel.isEmpty ? root : root + "/" + rel) else { return false }
        defer { closedir(d) }
        while let e = readdir(d) {
            let name = withUnsafeBytes(of: e.pointee.d_name) { raw in
                String(decoding: raw.prefix(Int(e.pointee.d_namlen)), as: UTF8.self)
            }
            if name == "." || name == ".." { continue }
            let r = rel.isEmpty ? name : rel + "/" + name
            let low = name.lowercased()
            if partSuffixes.contains(where: { low.hasSuffix($0) }) { out.waiting = "\(r) is still on its way" }
            if name.hasPrefix(".") { continue }
            var st = stat()
            guard lstat(root + "/" + r, &st) == 0 else { return false }
            let away = st.st_flags & dataless != 0
            if away { out.waiting = "\(r) is not on this Mac" }
            if isDir(st) {
                if !away, !walk(root, r, depth + 1, max, &out) { return false }
                continue
            }
            out.files[r] = Entry(size: Int64(st.st_size), mtime: ns(st), ino: UInt64(st.st_ino))
            if out.files.count > max { return false }
        }
        return true
    }

    /// manifest.json's own stamp, one lstat: the cheap check now and then. nil: gone.
    static func manifestStamp(_ dir: URL) -> String? {
        var st = stat()
        guard lstat(dir.appendingPathComponent("manifest.json").path, &st) == 0 else { return nil }
        return "\(st.st_ino) \(st.st_size) \(ns(st))"
    }

    /// Runs `body` with this thread unable to fetch a file from the cloud: opening one that isn't here fails instead.
    static func withoutFetching<T>(_ body: () throws -> T) rethrows -> T {
        // sys/resource.h: IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, …_OFF
        let type: Int32 = 3, thread: Int32 = 1, off: Int32 = 1
        let was = getiopolicy_np(type, thread)
        _ = setiopolicy_np(type, thread, off)
        defer { _ = setiopolicy_np(type, thread, max(0, was)) }
        return try body()
    }

    /// The id and version its manifest.json names (not checked further: `stage` does), read without fetching it.
    static func names(_ dir: URL) -> (id: String, version: String)? {
        guard let d = withoutFetching({
            RigPluginFiles.readSmall(dir, "manifest.json", max: RigPluginManifest.maxBytes16)
        }), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], let id = o["id"] as? String,
            let v = o["version"] as? String, RigPluginManifest.validId(id), RigPluginManifest.semver(v) != nil
        else { return nil }
        return (id, v)
    }

    /// Is `p`, signed and added from `source`, still what was added? The installed files against their signed hashes,
    /// then the folder it came from: gone, or holding another plugin, it says nothing; there, it must hold the same
    /// files (one that is only in the cloud: the same size). Reads every file: never on the main thread.
    static func untouched(_ p: RigInstalledPlugin, source: URL?) -> Bool {
        func same(_ dir: URL, _ rel: String, _ sha: String) -> Bool {
            RigPluginFiles.readVerified(dir, rel, sha: sha, max: RigPluginSoundPolicy.packageFileMax) != nil
        }
        guard p.files.allSatisfy({ same(p.dir, $0.key, $0.value) }) else { return false }
        guard let source, let look = at(source) else { return true }
        if let n = names(source), n.id != p.id { return true }
        if look.files.isEmpty { return true }
        guard Set(look.files.keys).subtracting([RigPluginSignature.fileName]) == Set(p.files.keys) else { return false }
        return withoutFetching {
            p.files.allSatisfy { rel, sha in
                if same(source, rel, sha) { return true }
                var st = stat(), mine = stat()
                return lstat(source.appendingPathComponent(rel).path, &st) == 0 && st.st_flags & dataless != 0
                    && lstat(p.dir.appendingPathComponent(rel).path, &mine) == 0 && st.st_size == mine.st_size
            }
        }
    }
}

/// One plugin's folder, looked at now and then (times in seconds, any clock that only goes forward).
struct RigPluginFolderWatch {
    static var settle: TimeInterval = 30
    static var slowSettle: TimeInterval = 600

    enum Step: Equatable {
        /// Nothing newer there; not before its manifest changes.
        case nothing
        /// Not all here, or it can't be read: at the next check.
        case later
        /// Look again in this many seconds.
        case again(TimeInterval)
        case take
    }

    private(set) var seen: RigPluginFolderLook?
    private var since: TimeInterval = 0
    /// The files that were refused, or that wait for the user: not staged again until one of them changes.
    var settled: RigPluginFolderLook?

    /// `installed`: the installed version's files and their sizes.
    mutating func look(_ now: RigPluginFolderLook?, names: (id: String, version: String)?, id: String, version: String,
                       installed: [String: Int64], at t: TimeInterval) -> Step {
        guard let now, now.waiting == nil, let names else {
            seen = nil
            return .later
        }
        guard names.id == id, RigPluginManifest.compareVersions(names.version, version) == 1 else {
            seen = nil
            return .nothing
        }
        if now == settled { return .later }
        if seen != now {
            seen = now
            since = t
        }
        let need = Self.halfDone(now, installed: installed) ? Self.slowSettle : Self.settle
        return t - since >= need ? .take : .again(need - (t - since))
    }

    mutating func forget() { seen = nil }

    static func halfDone(_ now: RigPluginFolderLook, installed: [String: Int64]) -> Bool {
        if !Set(installed.keys).isSubset(of: now.files.keys) { return true }
        return !now.files.contains { $0.key != "manifest.json" && installed[$0.key] != $0.value.size }
    }

    /// The installed copy's file sizes, for `look`.
    static func sizes(_ p: RigInstalledPlugin) -> [String: Int64] {
        var out: [String: Int64] = [:]
        for f in p.files.keys {
            var st = stat()
            if lstat(p.dir.appendingPathComponent(f).path, &st) == 0 { out[f] = Int64(st.st_size) }
        }
        return out
    }
}
#endif
