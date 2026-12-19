// Settings › My Samples › "Import from GarageBand / Logic…" in the native Mac app (lane N6b; NATIVE-GAPS row 1e,
// "### N6" steps 2-5). UNBUILT on Linux (compiled only by CI mac-check). macOS only: the iPad has no GarageBand
// library.
//
//   main page  rig.garageBand* (app/js/native-shell/80-importer.js) ──rigShell──▶ RigImporter (this feature)
//   RigImporter ──callAsyncJavaScript──▶ the importer page: rig://app/exs-host.html in a HIDDEN WKWebView of its own,
//              made on first use (app/js/native-exs: 1.x's importer-host.js state machine and import-worker.mjs over
//              the importer core, tools/exs/core.mjs, served from the bundle's exs/ folder by RigSchemeHandler)
//   importer page ──rigExs──▶ RigImporterPage: the core's adapter primitives (list, stat, read, realpath, mkdir,
//              write, rename, remove, link, freeBytes, encoders, convert, convertCancel), each checked here against
//              RigImporterScope, plus config / ready / progress / log
//   progress   page ──rigExs `progress`──▶ RigImporter ──callAsyncJavaScript──▶ main page __rigShell.garageBandProgress
//
// Why a hidden web view and not the main window's page (lane N6b's decision; NATIVE-GAPS row 1e's design):
//   - the primitives (bytes of library files, writes under My Samples) exist only on the importer view's own
//     `rigExs` handler. The main page, which also runs the remote's pages' data (charts, notes from phones), never
//     gets a path or a file primitive: it holds opaque keys, as 1.x's renderer did (importer-host.js);
//   - its own WebContent process, as 1.x's utilityProcess: a scan of a big library (thousands of list / stat
//     round trips, the index JSON) and the core's work never run on the main page's thread, and a crash there leaves
//     the main window and the audio alone (the run ends failed / worker-exit, as a dead 1.x worker);
//   - on demand: nothing is made until the first garageBand* call, and the view is dropped after `idleDrop` with
//     nothing running (a later import of a stale list then answers unknown-instrument and Settings asks to scan).
// Both handlers keep the RigShellRouter guard (main frame, rig://app origin); the page's also requires its own view
// and the exs-host.html path, and its navigation delegate loads nothing else.
//
// Scope (n6a-skeptic "Recommendation for N6b"; vectors tools/exs/scope-vectors.json, self-test `importer-scope`):
// roots, the My Samples home, the index cache and the bundle's Resources (checkOutDir's repoRoot) come from this
// file's configuration (RIG_GB_LIBRARY or the Apple locations, RigPaths, ~/Library/Caches), never from a page
// message. Every path is checked lexically first (absolute, normalized: no '.', '..', '//', trailing '/', NUL; at
// most 1023 UTF-8 bytes); then reads under the library roots follow symlinks as 1.x (only `.exs` files are returned),
// while everything inside the home (writes, rename, link, remove, and reads of its two small JSON files) requires
// the parent's realpath inside the home's realpath and never follows the last component (O_NOFOLLOW; remove unlinks a
// link and never descends one, by file descriptor). Audio never reaches a page: convert opens it here.
#if os(macOS)
import Foundation
import WebKit

// mac-check fix-forward (n6b-skeptic watch item 1, CI run 46817085402): inside RigImporterFS, which has its own `stat`
// method, `Darwin.stat(path, &buf)` / `Darwin.statfs(path, &buf)` resolve to the C structs' initialisers ("argument
// passed to call that takes no arguments"). Calling the C functions from file scope, where nothing shadows them,
// picks the functions; `lstat` / `fstatat` have no struct of the same name, so they were fine.
@inline(__always) private func rigStat(_ path: String, _ buf: inout stat) -> Int32 { stat(path, &buf) }
@inline(__always) private func rigStatfs(_ path: String, _ buf: inout statfs) -> Int32 { statfs(path, &buf) }

// MARK: - scope

/// The importer's scope: the lexical rules (pure; the shared vectors pin them) and the configuration they apply to.
struct RigImporterScope {
    let readRoots: [String]
    let home: String
    let cache: String
    let repoRoot: String?

    /// macOS PATH_MAX (1024) less the terminating NUL.
    static let maxPathBytes = 1023
    /// The largest file `read` returns (an .exs, the index cache, a small JSON).
    static let maxReadBytes = 32 * 1024 * 1024
    /// The largest of the home's two JSON files `read` returns (n6b-skeptic S1: a manifest is tens of KB).
    static let maxHomeJsonBytes = 4 * 1024 * 1024
    /// tools/exs/core.mjs AUDIO_EXT: what `convert` opens.
    static let audioExt: Set<String> = [".wav", ".wave", ".aif", ".aiff", ".aifc", ".caf", ".m4a", ".mp3", ".sd2"]

    enum Kind: String { case lib, home, cache, meta }
    enum Decision: Equatable {
        case ok(Kind)
        case refused(String)
    }

    /// nil when `p` is absolute and normalized; else ESCOPE, or ENAMETOOLONG past maxPathBytes.
    static func lexical(_ p: String) -> String? {
        let b = Array(p.utf8)
        guard b.first == 0x2F, !b.contains(0) else { return "ESCOPE" }
        if b.count > maxPathBytes { return "ENAMETOOLONG" }
        if b.count == 1 { return nil }
        if b.last == 0x2F { return "ESCOPE" }
        for c in b.dropFirst().split(separator: 0x2F, omittingEmptySubsequences: false) {
            if c.isEmpty || c.elementsEqual([0x2E]) || c.elementsEqual([0x2E, 0x2E]) { return "ESCOPE" }
        }
        return nil
    }

    // byte comparisons, never Swift's Unicode-equivalence String ==: the same answers as the JS mirror
    private static func under(_ p: String, _ root: String) -> Bool {
        let a = Array(p.utf8), r = Array(root.utf8)
        if a == r { return true }
        return a.count > r.count && a.starts(with: r) && a[r.count] == 0x2F
    }

    private static func inside(_ p: String, _ root: String) -> Bool {
        p.utf8.count != root.utf8.count && under(p, root)
    }

    private static func ancestor(_ p: String, of q: String) -> Bool { p == "/" || inside(q, p) }

    private static func ext(_ p: String) -> String {
        let base = p.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? p
        guard let dot = base.lastIndex(of: "."), dot != base.startIndex else { return "" }
        return String(base[dot...]).lowercased()
    }

    private static func parent(_ p: String) -> String {
        guard let i = p.lastIndex(of: "/"), i != p.startIndex else { return "/" }
        return String(p[..<i])
    }

    private func inRoots(_ p: String) -> Bool { readRoots.contains { Self.under(p, $0) } }
    private func readable(_ p: String) -> Bool { inRoots(p) || Self.under(p, home) || bytesEqual(p, cache) }
    private func bytesEqual(_ a: String, _ b: String) -> Bool { Array(a.utf8) == Array(b.utf8) }

    /// The lexical decision for one primitive call (test/unit/native-exs/scope-mirror.mjs `classify`).
    /// args: the path; rename / link: + the target; convert: job.src, job.dst, ctx.tmpDir.
    func classify(_ op: String, _ args: [String]) -> Decision {
        let n = op == "convert" ? 3 : (op == "rename" || op == "link") ? 2 : 1
        guard args.count >= n else { return .refused("ESCOPE") }
        for p in args.prefix(n) { if let bad = Self.lexical(p) { return .refused(bad) } }
        let a = args[0]
        let no = Decision.refused("ESCOPE")
        switch op {
        case "list", "stat":
            guard readable(a) else { return no }
            return .ok(inRoots(a) ? .lib : bytesEqual(a, cache) ? .cache : .home)
        case "read":
            if bytesEqual(a, cache) { return .ok(.cache) }
            if inRoots(a) && Self.ext(a) == ".exs" { return .ok(.lib) }
            if Self.inside(a, home) {
                let rest = String(decoding: Array(a.utf8).dropFirst(home.utf8.count + 1), as: UTF8.self)
                let parts = rest.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
                if parts.count == 2 {
                    // <home>/.<id>.importing/settings.json (a resumable work folder) and <home>/<id>/manifest.json
                    // (EXSID's folderState reads whose pack a folder holds)
                    let work = parts[0].hasPrefix(".") && parts[0].hasSuffix(".importing") && parts[0].utf8.count >= 12
                    if parts[1] == "settings.json" && work { return .ok(.home) }
                    if parts[1] == "manifest.json" && !parts[0].hasPrefix(".") { return .ok(.home) }
                }
            }
            return no
        case "realpath":
            if readable(a) || Self.ancestor(a, of: home) { return .ok(.meta) }
            if let r = repoRoot, Self.under(a, r) || Self.ancestor(a, of: r) { return .ok(.meta) }
            return no
        case "mkdir":
            if Self.under(a, home) { return .ok(.home) }
            return bytesEqual(a, Self.parent(cache)) ? .ok(.cache) : no
        case "write":
            if bytesEqual(a, cache) { return .ok(.cache) }
            return Self.inside(a, home) ? .ok(.home) : no
        case "remove":
            return Self.inside(a, home) ? .ok(.home) : no
        case "rename", "link":
            return Self.inside(a, home) && Self.inside(args[1], home) ? .ok(.home) : no
        case "freeBytes":
            return Self.under(a, home) || Self.ancestor(a, of: home) ? .ok(.meta) : no
        case "convert":
            guard inRoots(a), Self.audioExt.contains(Self.ext(a)) else { return no }
            return Self.inside(args[1], home) && Self.under(args[2], home) ? .ok(.home) : no
        default:
            return no
        }
    }

    /// '.', '..', repeated and trailing '/' collapsed; relative paths against '/' (the app's working folder).
    static func normalize(_ p: String) -> String {
        var out: [Substring] = []
        for c in p.split(separator: "/", omittingEmptySubsequences: true) {
            if c == "." { continue }
            if c == ".." {
                if !out.isEmpty { out.removeLast() }
                continue
            }
            out.append(c)
        }
        return "/" + out.joined(separator: "/")
    }

    /// RIG_GB_LIBRARY (':'-separated, as 1.x main.js: one list for instruments and samples) or, when empty, the
    /// Apple locations of core.mjs defaultLocations(home) (instrument roots, then the other sample roots). '/' never.
    static func libraryRoots(env: String, home: String) -> [String] {
        let parts = env.split(separator: ":").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let h = normalize(home)
        let list = parts.isEmpty ? [
            "/Library/Application Support/GarageBand/Instrument Library",
            "/Library/Application Support/Logic/Sampler Instruments",
            "\(h)/Music/Audio Music Apps/Sampler Instruments",
            "/Library/Application Support/Logic/EXS Factory Samples",
            "\(h)/Music/Audio Music Apps/Samples",
        ] : parts.map { normalize($0) }
        var seen = Set<String>()
        return list.filter { $0 != "/" && seen.insert($0).inserted }
    }

    /// The importer's library roots as the core gets them: RIG_GB_LIBRARY's list, or nil for the Apple defaults.
    static var envRoots: [String]? {
        let env = getenv("RIG_GB_LIBRARY").map { String(cString: $0) } ?? "" // live: the self-test sets it late
        let parts = env.split(separator: ":").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : libraryRoots(env: env, home: NSHomeDirectory())
    }

    /// The index cache: 1.x's CLI file (NATIVE-GAPS row 1e), or the self-test's temporary root.
    static var cachePath: String {
        if let r = RigPaths.overrideRoot { return normalize(r.appendingPathComponent("exs-index.json").path) }
        return normalize(NSHomeDirectory() + "/Library/Caches/worship-rig-exs-index.json")
    }

    /// This app's configuration, read now (the page's `config` and every check use the same one).
    static func current() -> RigImporterScope {
        let env = getenv("RIG_GB_LIBRARY").map { String(cString: $0) } ?? ""
        return RigImporterScope(readRoots: libraryRoots(env: env, home: NSHomeDirectory()),
                                home: normalize(RigPaths.userSamplesHome.path), cache: cachePath,
                                repoRoot: Bundle.main.resourcePath.map { normalize($0) })
    }
}

// MARK: - primitives

/// A failed primitive: Node's error `code` (ENOENT, EEXIST, …, ESCOPE) and a message.
struct RigFsError: Error {
    let code: String
    let msg: String

    static let names: [Int32: String] = [
        ENOENT: "ENOENT", ENOTDIR: "ENOTDIR", EISDIR: "EISDIR", EEXIST: "EEXIST", ENOTEMPTY: "ENOTEMPTY",
        EACCES: "EACCES", EPERM: "EPERM", ENOSPC: "ENOSPC", ELOOP: "ELOOP", ENAMETOOLONG: "ENAMETOOLONG",
        EXDEV: "EXDEV", EROFS: "EROFS", EBUSY: "EBUSY", EINVAL: "EINVAL", EMFILE: "EMFILE", EFBIG: "EFBIG",
        EIO: "EIO", EDQUOT: "EDQUOT",
    ]

    /// From errno, as node:fs words it ("ENOENT: no such file or directory, open '<p>'").
    static func posix(_ op: String, _ p: String, _ e: Int32 = errno) -> RigFsError {
        let code = names[e] ?? "EIO"
        return RigFsError(code: code, msg: "\(code): \(String(cString: strerror(e))), \(op) '\(p)'")
    }

    static func scope(_ op: String, _ paths: [String], _ code: String = "ESCOPE") -> RigFsError {
        RigFsError(code: code, msg: "\(op): outside the importer scope: \(paths.joined(separator: ", "))")
    }
}

/// The adapter's file primitives under one scope. Called on one serial queue (RigImporter.fsQueue), so a page cannot
/// race two of its own calls against each other.
final class RigImporterFS {
    let scope: RigImporterScope
    /// Every refused call (op and paths), and every path written (self-test: nothing outside the temp roots).
    private(set) var refusals: [String] = []
    private(set) var writes: [String] = []

    init(scope: RigImporterScope) { self.scope = scope }

    private func check(_ op: String, _ args: [String]) throws -> RigImporterScope.Kind {
        switch scope.classify(op, args) {
        case .ok(let k): return k
        case .refused(let code):
            if refusals.count < 200 { refusals.append("\(op) \(args.joined(separator: " → "))") }
            throw RigFsError.scope(op, args, code)
        }
    }

    private func noteWrite(_ p: String) { if writes.count < 2000 { writes.append(p) } }

    static func realpath(_ p: String) -> String? {
        guard let r = Darwin.realpath(p, nil) else { return nil }
        defer { free(r) }
        return String(cString: r)
    }

    private static func isDir(_ st: Darwin.stat) -> Bool { (Int(st.st_mode) & Int(S_IFMT)) == Int(S_IFDIR) }
    private static func isReg(_ st: Darwin.stat) -> Bool { (Int(st.st_mode) & Int(S_IFMT)) == Int(S_IFREG) }
    private static func isLink(_ st: Darwin.stat) -> Bool { (Int(st.st_mode) & Int(S_IFMT)) == Int(S_IFLNK) }

    private static func parent(_ p: String) -> String { (p as NSString).deletingLastPathComponent }

    /// `real` (a realpath) is `realHome` or inside it, by bytes.
    static func within(_ real: String, _ realHome: String) -> Bool {
        let a = Array(real.utf8), h = Array(realHome.utf8)
        return a == h || (a.count > h.count && a.starts(with: h) && a[h.count] == 0x2F)
    }

    /// Thread-safe (no state): the realpath of `p`'s folder is inside the realpath of `home`. The converter asks it
    /// again right before its rename (n6b-skeptic S3: a job is checked on fsQueue but runs later on its own queue).
    static func parentResolvesInside(_ p: String, home: String) -> Bool {
        guard let rh = Self.realpath(home), let rp = Self.realpath(Self.parent(p)) else { return false }
        return within(rp, rh)
    }

    /// The realpath of `p`'s folder is the home's realpath or inside it.
    private func parentInHome(_ op: String, _ p: String) throws {
        guard let rh = Self.realpath(scope.home) else { throw RigFsError.posix(op, scope.home) }
        guard let rp = Self.realpath(Self.parent(p)) else { throw RigFsError.posix(op, Self.parent(p)) }
        if !Self.within(rp, rh) {
            refusals.append("\(op) \(p) (its folder resolves to \(rp))")
            throw RigFsError.scope(op, [p])
        }
    }

    private func parentIsCacheDir(_ op: String, _ p: String) throws {
        let want = Self.realpath(Self.parent(scope.cache))
        guard let rp = Self.realpath(Self.parent(p)) else { throw RigFsError.posix(op, Self.parent(p)) }
        if rp != want { throw RigFsError.scope(op, [p]) }
    }

    /// [{name, type}] with lstat types; dot-files included (the core skips them).
    func list(_ p: String) throws -> [[String: Any]] {
        _ = try check("list", [p])
        guard let d = opendir(p) else { throw RigFsError.posix("scandir", p) }
        defer { closedir(d) }
        var out: [[String: Any]] = []
        while let e = readdir(d) {
            let name = withUnsafeBytes(of: e.pointee.d_name) { raw in
                String(decoding: raw.prefix(Int(e.pointee.d_namlen)), as: UTF8.self)
            }
            if name == "." || name == ".." { continue }
            var st = Darwin.stat()
            let type: String
            if lstat(p + "/" + name, &st) != 0 {
                type = "other"
            } else {
                type = Self.isLink(st) ? "symlink" : Self.isDir(st) ? "dir" : Self.isReg(st) ? "file" : "other"
            }
            out.append(["name": name, "type": type])
        }
        return out
    }

    /// {size, mtimeMs, isFile, isDir}, following symlinks.
    func stat(_ p: String) throws -> [String: Any] {
        _ = try check("stat", [p])
        var st = Darwin.stat()
        guard rigStat(p, &st) == 0 else { throw RigFsError.posix("stat", p) }
        let ms = Double(st.st_mtimespec.tv_sec) * 1000 + Double(st.st_mtimespec.tv_nsec) / 1e6
        return ["size": NSNumber(value: Int64(st.st_size)), "mtimeMs": ms, "isFile": Self.isReg(st),
                "isDir": Self.isDir(st)]
    }

    /// The file's bytes, base64: an .exs under the roots (symlinks followed, as 1.x), the index cache or one of the
    /// home's two small JSON files (neither followed: O_NOFOLLOW, parent realpath checked). At most maxReadBytes.
    func read(_ p: String) throws -> String {
        let kind = try check("read", [p])
        var flags = O_RDONLY | O_CLOEXEC
        if kind == .home { try parentInHome("read", p) }
        if kind == .cache { try parentIsCacheDir("read", p) }
        if kind != .lib { flags |= O_NOFOLLOW }
        let fd = Darwin.open(p, flags)
        guard fd >= 0 else { throw RigFsError.posix("open", p) }
        defer { close(fd) }
        var st = Darwin.stat()
        guard fstat(fd, &st) == 0 else { throw RigFsError.posix("fstat", p) }
        guard Self.isReg(st) else { throw RigFsError(code: "EISDIR", msg: "EISDIR: not a file, read '\(p)'") }
        let cap = kind == .home ? RigImporterScope.maxHomeJsonBytes : RigImporterScope.maxReadBytes
        guard Int(st.st_size) <= cap else {
            throw RigFsError(code: "EFBIG", msg: "EFBIG: over \(cap) bytes, read '\(p)'")
        }
        var data = Data(count: Int(st.st_size))
        var got = 0
        let total = data.count
        try data.withUnsafeMutableBytes { raw in
            guard let base = raw.baseAddress else { return }
            while got < total {
                let r = Darwin.read(fd, base + got, total - got)
                if r < 0 {
                    if errno == EINTR { continue }
                    throw RigFsError.posix("read", p)
                }
                if r == 0 { break }
                got += r
            }
        }
        let bytes = data.prefix(got)
        // n6b-skeptic S1: the home's two reads return JSON only. Otherwise a page could convert library audio into
        // the home (convert), hard-link or rename it to <home>/<x>/manifest.json and read the audio back.
        if kind == .home, (try? JSONSerialization.jsonObject(with: bytes)) == nil {
            throw RigFsError(code: "EINVAL", msg: "EINVAL: not JSON, read '\(p)'")
        }
        return bytes.base64EncodedString()
    }

    func realpath(_ p: String) throws -> String {
        _ = try check("realpath", [p])
        guard let r = Self.realpath(p) else { throw RigFsError.posix("realpath", p) }
        return r
    }

    /// Recursive; an existing folder is fine. Inside the home each component is made with mkdir(2) (which never
    /// follows a link at the last component) and must resolve inside the home.
    func mkdir(_ p: String) throws {
        let kind = try check("mkdir", [p])
        noteWrite(p)
        if kind == .cache {
            do {
                try FileManager.default.createDirectory(atPath: p, withIntermediateDirectories: true)
            } catch {
                throw RigFsError(code: "EACCES", msg: "mkdir '\(p)': \(error.localizedDescription)")
            }
            return
        }
        do {
            try FileManager.default.createDirectory(atPath: scope.home, withIntermediateDirectories: true)
        } catch {
            throw RigFsError(code: "EACCES", msg: "mkdir '\(scope.home)': \(error.localizedDescription)")
        }
        if p == scope.home { return }
        guard let rh = Self.realpath(scope.home) else { throw RigFsError.posix("mkdir", scope.home) }
        var cur = scope.home
        let rest = String(decoding: Array(p.utf8).dropFirst(scope.home.utf8.count + 1), as: UTF8.self)
        for c in rest.split(separator: "/") {
            cur += "/" + c
            if Darwin.mkdir(cur, 0o755) != 0 && errno != EEXIST { throw RigFsError.posix("mkdir", cur) }
            guard let rc = Self.realpath(cur) else { throw RigFsError.posix("mkdir", cur) }
            let a = Array(rc.utf8), h = Array(rh.utf8)
            guard a == h || (a.count > h.count && a.starts(with: h) && a[h.count] == 0x2F) else {
                refusals.append("mkdir \(p) (\(cur) resolves to \(rc))")
                throw RigFsError.scope("mkdir", [p])
            }
            var st = Darwin.stat()
            guard rigStat(cur, &st) == 0, Self.isDir(st) else {
                throw RigFsError(code: "ENOTDIR", msg: "ENOTDIR: not a directory, mkdir '\(cur)'")
            }
        }
    }

    /// Create or replace a file (O_NOFOLLOW: a link at `p` is never written through).
    func write(_ p: String, _ data: Data) throws {
        let kind = try check("write", [p])
        if kind == .cache { try parentIsCacheDir("write", p) } else { try parentInHome("write", p) }
        noteWrite(p)
        // n6b-skeptic S4: no O_TRUNC before the check: a file in the home that is a hard link to another file (made
        // by someone else) is never truncated or written through; the core only writes files it just made
        let fd = Darwin.open(p, O_WRONLY | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o644)
        guard fd >= 0 else { throw RigFsError.posix("open", p) }
        defer { close(fd) }
        var st = Darwin.stat()
        guard fstat(fd, &st) == 0 else { throw RigFsError.posix("fstat", p) }
        guard Self.isReg(st), st.st_nlink <= 1 else {
            refusals.append("write \(p) (not a single-link file)")
            throw RigFsError.scope("write", [p])
        }
        guard ftruncate(fd, 0) == 0 else { throw RigFsError.posix("ftruncate", p) }
        try data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var off = 0
            while off < raw.count {
                let r = Darwin.write(fd, base + off, raw.count - off)
                if r < 0 {
                    if errno == EINTR { continue }
                    throw RigFsError.posix("write", p)
                }
                off += r
            }
        }
    }

    /// rm -rf that never follows a link: a link is unlinked; folders are opened O_NOFOLLOW and emptied by fd.
    func remove(_ p: String) throws {
        _ = try check("remove", [p])
        var st = Darwin.stat()
        if lstat(Self.parent(p), &st) != 0 { return } // no folder, no file: done (forced)
        try parentInHome("remove", p)
        noteWrite(p)
        if lstat(p, &st) != 0 {
            if errno == ENOENT { return }
            throw RigFsError.posix("lstat", p)
        }
        if Self.isDir(st) {
            let fd = Darwin.open(p, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard fd >= 0 else { throw RigFsError.posix("open", p) }
            try Self.emptyDir(fd, p)
            if rmdir(p) != 0 && errno != ENOENT { throw RigFsError.posix("rmdir", p) }
        } else if unlink(p) != 0 && errno != ENOENT {
            throw RigFsError.posix("unlink", p)
        }
    }

    /// Delete everything in the folder open at `dfd` (consumed), never following a link.
    private static func emptyDir(_ dfd: Int32, _ label: String) throws {
        guard let dir = fdopendir(dfd) else {
            close(dfd)
            throw RigFsError.posix("opendir", label)
        }
        defer { closedir(dir) } // closes dfd
        var names: [String] = []
        while let e = readdir(dir) {
            let name = withUnsafeBytes(of: e.pointee.d_name) { raw in
                String(decoding: raw.prefix(Int(e.pointee.d_namlen)), as: UTF8.self)
            }
            if name != "." && name != ".." { names.append(name) }
        }
        for n in names {
            var st = Darwin.stat()
            if fstatat(dfd, n, &st, AT_SYMLINK_NOFOLLOW) != 0 {
                if errno == ENOENT { continue }
                throw RigFsError.posix("lstat", "\(label)/\(n)")
            }
            if isDir(st) {
                let sub = openat(dfd, n, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                guard sub >= 0 else { throw RigFsError.posix("open", "\(label)/\(n)") }
                try emptyDir(sub, "\(label)/\(n)")
                if unlinkat(dfd, n, AT_REMOVEDIR) != 0 && errno != ENOENT {
                    throw RigFsError.posix("rmdir", "\(label)/\(n)")
                }
            } else if unlinkat(dfd, n, 0) != 0 && errno != ENOENT {
                throw RigFsError.posix("unlink", "\(label)/\(n)")
            }
        }
    }

    /// rename(2): moves a link itself, never its target; both folders inside the home.
    func rename(_ a: String, _ b: String) throws {
        _ = try check("rename", [a, b])
        try parentInHome("rename", a)
        try parentInHome("rename", b)
        noteWrite(b)
        if Darwin.rename(a, b) != 0 { throw RigFsError.posix("rename", a) }
    }

    /// A hard link (linkat without AT_SYMLINK_FOLLOW), or a copy where the volume can't (no link ever followed).
    func link(_ a: String, _ b: String) throws {
        _ = try check("link", [a, b])
        try parentInHome("link", a)
        try parentInHome("link", b)
        var st = Darwin.stat()
        guard lstat(a, &st) == 0 else { throw RigFsError.posix("link", a) }
        guard Self.isReg(st) else { throw RigFsError.scope("link", [a, b]) }
        noteWrite(b)
        if linkat(AT_FDCWD, a, AT_FDCWD, b, 0) == 0 { return }
        if errno == EEXIST { throw RigFsError.posix("link", b) }
        let src = Darwin.open(a, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard src >= 0 else { throw RigFsError.posix("open", a) }
        defer { close(src) }
        let dst = Darwin.open(b, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o644)
        guard dst >= 0 else { throw RigFsError.posix("open", b) }
        defer { close(dst) }
        var buf = [UInt8](repeating: 0, count: 1 << 16)
        while true {
            let r = buf.withUnsafeMutableBytes { Darwin.read(src, $0.baseAddress, $0.count) }
            if r < 0 { if errno == EINTR { continue }; throw RigFsError.posix("read", a) }
            if r == 0 { break }
            var off = 0
            while off < r {
                let w = buf.withUnsafeBytes { Darwin.write(dst, $0.baseAddress! + off, r - off) }
                if w < 0 { if errno == EINTR { continue }; throw RigFsError.posix("write", b) }
                off += w
            }
        }
    }

    /// Free bytes on the volume of `p` or its nearest existing folder; nil when unknown.
    func freeBytes(_ p: String) throws -> NSNumber? {
        _ = try check("freeBytes", [p])
        var d = p
        var st = Darwin.stat()
        while d != "/" && rigStat(d, &st) != 0 { d = Self.parent(d) }
        var fs = Darwin.statfs()
        guard rigStatfs(d, &fs) == 0 else { return nil }
        return NSNumber(value: UInt64(fs.f_bavail) * UInt64(fs.f_bsize))
    }

    /// A convert job's paths: an audio file under the roots into the home (the folder's realpath inside it).
    func checkConvert(_ job: RigConvertJob, tmpDir: String) throws {
        _ = try check("convert", [job.src, job.dst, tmpDir])
        // n6b-skeptic S1: the output is named for what it holds (the core's _src/<hash>.<format> and
        // .probe-<pid>.<format>)
        guard job.dst.lowercased().hasSuffix("." + job.format) else {
            refusals.append("convert \(job.dst) (not .\(job.format))")
            throw RigFsError.scope("convert", [job.dst])
        }
        try parentInHome("convert", job.dst)
        noteWrite(job.dst)
    }
}

// MARK: - the feature and its page

final class RigImporter: NSObject, RigShellFeature {
    let methods: [String] = ["garageBandScan", "garageBandImport", "garageBandCancel", "garageBandStatus"]
    weak var host: RigHost?

    static let pagePath = "/exs-host.html"
    /// The page is dropped after this long with nothing running (its own WebContent process holds ~50 MB).
    static let idleDrop: TimeInterval = 600
    /// A page that has not said `ready` by then is dropped and the call answers worker-exit.
    static let readyTimeout: TimeInterval = 20

    private(set) var pageView: WKWebView?
    private var pageRouter: RigImporterPage?
    private var pageNav: RigImporterNavigation?
    private var ready = false
    private var waiting: [(Bool) -> Void] = []
    private var readyTimer: DispatchWorkItem?
    private var idleTimer: DispatchWorkItem?
    private var inFlight = 0
    /// n6b-skeptic S2: bumped by dropPage, so a convert checked on fsQueue for a page that is gone never starts.
    private var generation = 0
    /// The last snapshot's state ('importing' while a run goes on).
    private(set) var lastState: String?
    /// The scope of the current page (made when it asks for `config`).
    private(set) var fs: RigImporterFS?
    let fsQueue = DispatchQueue(label: "rig.importer.fs", qos: .utility)
    let converter = RigAudioConvert()
    /// Self-test: every snapshot JSON the page sent, and every page load that finished.
    var onProgress: ((String) -> Void)?
    var onPageFinished: ((URL?) -> Void)?

    // MARK: main page → importer page

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        var args: [String: Any] = [:]
        switch m {
        case "garageBandStatus":
            // no page: nothing runs; 80-importer.js answers its last snapshot
            if pageView == nil {
                let idle: [String: Any] = ["state": "idle", "items": [Any](), "busy": NSNull(), "noPage": true]
                return reply(idle, nil)
            }
        case "garageBandScan":
            args["reindex"] = (body["reindex"] as? Bool) == true
        case "garageBandImport":
            // main.js rig:garageBandImport's check
            guard let keys = body["keys"] as? [Any], keys.count <= 1000,
                  keys.allSatisfy({ ($0 as? String).map { $0.utf16.count <= 64 } ?? false }) else {
                return reply(["error": "bad-request"], nil)
            }
            args["keys"] = keys
        case "garageBandCancel":
            if pageView == nil { return reply(["ok": false], nil) }
        default:
            return reply(["error": "unknown method \(m)"], nil)
        }
        request(m, args) { reply($0, nil) }
    }

    /// One call into the importer page (made and loaded first if needed); `done` on the main thread.
    func request(_ m: String, _ args: [String: Any], _ done: @escaping ([String: Any]) -> Void) {
        inFlight += 1
        let finish: ([String: Any]) -> Void = { [weak self] r in
            self?.inFlight -= 1
            self?.scheduleIdle()
            done(r)
        }
        ensurePage { [weak self] ok in
            guard let self, ok, let wv = self.pageView else {
                return finish(["error": "worker-exit", "message": "the importer page did not start"])
            }
            wv.callAsyncJavaScript("return await window.__rigExs.request(m, a);", arguments: ["m": m, "a": args],
                                   in: nil, in: .page) { r in
                switch r {
                case .success(let v):
                    guard let s = v as? String, let o = try? JSONSerialization.jsonObject(with: Data(s.utf8)),
                          let d = o as? [String: Any] else {
                        return finish(["error": "worker-exit", "message": "no answer from the importer page"])
                    }
                    finish(d)
                case .failure(let e):
                    finish(["error": "worker-exit", "message": e.localizedDescription])
                }
            }
        }
    }

    private func ensurePage(_ then: @escaping (Bool) -> Void) {
        if pageView != nil, ready { return then(true) }
        waiting.append(then)
        if pageView != nil { return }
        guard let host else { return settleWaiting(false) }
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent() // nothing shared with the main page's storage
        conf.setURLSchemeHandler(host.scheme, forURLScheme: RigSchemeHandler.scheme)
        conf.preferences.javaScriptCanOpenWindowsAutomatically = false
        // never on screen: never throttled either (its pool's turns are MessageChannel tasks, its waits Swift's)
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.none
        let ucc = WKUserContentController()
        if let hooks = host.selfTest {
            // the importer page's console counts toward the self-test's zero-errors check
            ucc.add(RigSelfTestMessageHandler(hooks), name: "rigSelfTest")
            ucc.addUserScript(WKUserScript(source: RigSelfTestScripts.pageHook, injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true))
        }
        let router = RigImporterPage(self)
        pageRouter = router
        ucc.addScriptMessageHandler(WeakReplyHandler(router), contentWorld: .page, name: "rigExs")
        conf.userContentController = ucc
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 320, height: 240), configuration: conf)
        if host.webView.isInspectable { wv.isInspectable = true }
        let nav = RigImporterNavigation(self)
        pageNav = nav
        wv.navigationDelegate = nav
        wv.uiDelegate = nav
        pageView = wv
        ready = false
        let timer = DispatchWorkItem { [weak self] in
            guard let self, !self.ready else { return }
            NSLog("rig importer: the importer page did not start within %.0f s", Self.readyTimeout)
            self.dropPage(reason: "did not start")
        }
        readyTimer = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.readyTimeout, execute: timer)
        let url = URL(string: "\(RigSchemeHandler.scheme)://\(RigSchemeHandler.host)\(Self.pagePath)")!
        wv.load(URLRequest(url: url))
    }

    private func settleWaiting(_ ok: Bool) {
        let w = waiting
        waiting.removeAll()
        w.forEach { $0(ok) }
    }

    /// The page is gone (or dropped): every job stops; a run that was going on ends on the main page.
    func dropPage(reason: String) {
        generation += 1
        readyTimer?.cancel()
        idleTimer?.cancel()
        converter.cancelAll()
        if let wv = pageView {
            wv.navigationDelegate = nil
            wv.uiDelegate = nil
            wv.configuration.userContentController.removeAllScriptMessageHandlers()
            wv.stopLoading()
        }
        pageView = nil
        pageRouter = nil
        pageNav = nil
        ready = false
        fs = nil
        if lastState == "importing" {
            lastState = nil
            host?.webView.callAsyncJavaScript(
                "const s = window.__rigShell; if (s && s.garageBandGone) s.garageBandGone(reason);",
                arguments: ["reason": reason], in: nil, in: .page, completionHandler: nil)
        }
        settleWaiting(false)
    }

    private func scheduleIdle() {
        idleTimer?.cancel()
        guard pageView != nil else { return }
        let t = DispatchWorkItem { [weak self] in
            guard let self, self.inFlight == 0, self.lastState != "importing", self.converter.running == 0 else {
                self?.scheduleIdle()
                return
            }
            self.dropPage(reason: "idle")
        }
        idleTimer = t
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.idleDrop, execute: t)
    }

    // MARK: importer page → here (RigImporterPage)

    /// The page's configuration: everything it may name comes from here.
    private func config() -> [String: Any] {
        let scope = RigImporterScope.current()
        fs = RigImporterFS(scope: scope)
        let env: [String: Any] = ["home": RigImporterScope.normalize(NSHomeDirectory()), "pid": Int(getpid()),
                                  "cpus": ProcessInfo.processInfo.activeProcessorCount,
                                  "repoRoot": (scope.repoRoot as Any?) ?? NSNull()]
        return ["env": env, "roots": (RigImporterScope.envRoots as Any?) ?? NSNull(), "out": scope.home,
                "allowedOut": RigPaths.userSampleRoots.map { RigImporterScope.normalize($0.path) },
                "cache": scope.cache, "jobs": RigAudioConvert.jobs]
    }

    fileprivate func pageMessage(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let ok: (Any?) -> Void = { reply(["v": $0 ?? NSNull()], nil) }
        let fail: (RigFsError) -> Void = { reply(["e": $0.code, "msg": $0.msg], nil) }
        switch m {
        case "config":
            return ok(config())
        case "ready":
            ready = true
            readyTimer?.cancel()
            settleWaiting(true)
            scheduleIdle()
            return ok(true)
        case "log":
            NSLog("rig importer: %@", String((body["line"] as? String ?? "").prefix(2000)))
            return ok(true)
        case "progress":
            guard let json = body["json"] as? String,
                  let snap = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else {
                return ok(false)
            }
            lastState = snap["state"] as? String
            onProgress?(json)
            // arguments, not code: the page's text never becomes script in the main page
            host?.webView.callAsyncJavaScript(
                "const s = window.__rigShell; if (s && s.garageBandProgress) s.garageBandProgress(json);",
                arguments: ["json": json], in: nil, in: .page, completionHandler: nil)
            scheduleIdle()
            return ok(true)
        case "encoders":
            return ok(["ffmpeg": false, "afconvert": false, "native": true, "ffmpegPath": NSNull()] as [String: Any])
        case "convertCancel":
            if let id = (body["id"] as? NSNumber)?.intValue { converter.cancel(id: id) }
            return ok(true)
        case "convert":
            guard let fs, let id = (body["id"] as? NSNumber)?.intValue, let jd = body["job"] as? [String: Any],
                  let job = RigConvertJob(jd), let tmp = body["tmpDir"] as? String else {
                return fail(RigFsError(code: "EINVAL", msg: "convert: bad job"))
            }
            let gen = generation
            let home = fs.scope.home
            fsQueue.async { [weak self] in
                do {
                    try fs.checkConvert(job, tmpDir: tmp)
                } catch let e as RigFsError {
                    return DispatchQueue.main.async { fail(e) }
                } catch {
                    return DispatchQueue.main.async { fail(RigFsError(code: "EIO", msg: "\(error)")) }
                }
                DispatchQueue.main.async {
                    guard let self, self.generation == gen else {
                        return ok(["ok": false, "msg": "cancelled", "cancelled": true] as [String: Any])
                    }
                    self.converter.submit(id: id, job: job,
                                          verify: { RigImporterFS.parentResolvesInside($0, home: home) }) { ok($0) }
                }
            }
            return
        default:
            break
        }
        guard let fs else { return fail(RigFsError(code: "ENOSYS", msg: "\(m): no configuration yet")) }
        let p = body["p"] as? String ?? ""
        let to = body["to"] as? String ?? ""
        fsQueue.async {
            var r: Result<Any?, RigFsError> = .failure(RigFsError(code: "EIO", msg: "\(m): no answer"))
            do {
                switch m {
                case "list": r = .success(try fs.list(p))
                case "stat": r = .success(try fs.stat(p))
                case "read": r = .success(try fs.read(p))
                case "realpath": r = .success(try fs.realpath(p))
                case "mkdir": try fs.mkdir(p); r = .success(nil)
                case "write":
                    let data: Data
                    if let t = body["text"] as? String {
                        data = Data(t.utf8)
                    } else if let b = body["b64"] as? String, let d = Data(base64Encoded: b) {
                        data = d
                    } else {
                        throw RigFsError(code: "EINVAL", msg: "write '\(p)': no data")
                    }
                    try fs.write(p, data)
                    r = .success(nil)
                case "rename": try fs.rename(p, to); r = .success(nil)
                case "remove": try fs.remove(p); r = .success(nil)
                case "link": try fs.link(p, to); r = .success(nil)
                case "freeBytes": r = .success(try fs.freeBytes(p))
                default: r = .failure(RigFsError(code: "ENOSYS", msg: "unknown primitive \(m)"))
                }
            } catch let e as RigFsError {
                r = .failure(e)
            } catch {
                r = .failure(RigFsError(code: "EIO", msg: "\(m) '\(p)': \(error.localizedDescription)"))
            }
            DispatchQueue.main.async {
                switch r {
                case .success(let v): ok(v)
                case .failure(let e): fail(e)
                }
            }
        }
    }

    fileprivate func pageCommitted() { ready = false }

    fileprivate func pageFinished(_ url: URL?) { onPageFinished?(url) }

    fileprivate func pageTerminated() {
        NSLog("rig importer: the importer page's web content process terminated")
        dropPage(reason: "terminated")
    }
}

/// The importer page's `rigExs` handler: only its own view, main frame, rig://app/exs-host.html.
final class RigImporterPage: NSObject, WKScriptMessageHandlerWithReply {
    private weak var importer: RigImporter?
    init(_ importer: RigImporter) { self.importer = importer }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let imp = importer, let view = imp.pageView, message.webView === view,
              RigShellRouter.allowed(message.frameInfo),
              message.frameInfo.request.url?.path == RigImporter.pagePath else {
            return replyHandler(nil, "not allowed")
        }
        guard let body = message.body as? [String: Any], let m = body["m"] as? String else {
            return replyHandler(nil, "bad message")
        }
        imp.pageMessage(m, body, reply: replyHandler)
    }
}

/// The importer page's navigation: rig://app/exs-host.html only; no new windows; a crash ends the run.
final class RigImporterNavigation: NSObject, WKNavigationDelegate, WKUIDelegate {
    private weak var importer: RigImporter?
    init(_ importer: RigImporter) { self.importer = importer }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        let ok = url?.scheme?.lowercased() == RigSchemeHandler.scheme && url?.host == RigSchemeHandler.host
            && url?.path == RigImporter.pagePath && navigationAction.targetFrame?.isMainFrame == true
        if !ok { NSLog("rig importer: the importer page may not load %@", url?.absoluteString ?? "?") }
        decisionHandler(ok ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { importer?.pageCommitted() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { importer?.pageFinished(webView.url) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { importer?.pageTerminated() }
}
#endif
