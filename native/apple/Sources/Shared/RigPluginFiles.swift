// Plugin files on disk (PLUGINS-PROPOSAL §2.3 layout, §4.4 "unlisted files, symlinks, absolute paths and '..' are
// refused; each file's hash is checked again whenever it is served"). Lane PL2. Pure (Foundation, Darwin, CryptoKit:
// system frameworks), so tools/plugins/unit tests it without the app.
//
//   list(root)              what "Install from folder…" would copy: regular files only, walked with lstat. A
//                           symlink, a device, a FIFO or a socket anywhere refuses the whole folder; dot-files and
//                           dot-folders (.git, .DS_Store) are skipped; __MACOSX and two paths that differ only in case
//                           refuse it; every relative path passes validRelativePath; at most maxFiles files and
//                           maxBytes in all.
//   copy(src, files, dst)   each file opened component by component with O_NOFOLLOW (a link swapped in after the
//                           listing is refused), written O_EXCL, hashed while it is copied: the hash is of the bytes
//                           installed, not of what the source holds later.
//   readVerified(dir, rel)  what the plugin's scheme handler serves: opened the same way (never through a link), at
//                           most maxFileBytes, and only when its SHA-256 is still the one recorded at install.
#if os(macOS)
import Foundation
import CryptoKit

struct RigPluginFilesError: Error, Equatable {
    let code: String
    let message: String
}

enum RigPluginFiles {
    static let maxFiles = 2000
    static let maxBytes: Int64 = 64 * 1024 * 1024
    static let maxFileBytes = 32 * 1024 * 1024
    /// SOUNDS (D71): the recordings a manifest declares; a package with some may be this large in all.
    static func limit(_ rel: String, _ sounds: Set<String>) -> Int {
        sounds.contains(rel) ? RigPluginSoundPolicy.packageFileMax : maxFileBytes
    }
    static func total(_ sounds: Set<String>) -> Int64 {
        sounds.isEmpty ? maxBytes : RigPluginSoundPolicy.packageMax
    }

    struct Listing {
        var files: [String] = []
        var bytes: Int64 = 0
        var skipped: [String] = []
    }

    private static func isType(_ st: stat, _ t: mode_t) -> Bool { (st.st_mode & S_IFMT) == t }

    /// Every regular file under `root` (relative paths, sorted), or why the folder can't be installed.
    static func list(_ root: URL, sounds: Set<String> = []) throws -> Listing {
        guard let real = realpath(root.path) else {
            throw RigPluginFilesError(code: "invalid", message: "\(root.path) cannot be read")
        }
        var st = stat()
        guard lstat(real, &st) == 0, isType(st, S_IFDIR) else {
            throw RigPluginFilesError(code: "invalid", message: "\(root.path) is not a folder")
        }
        var out = Listing()
        try walk(real, "", sounds, &out)
        out.files.sort()
        if let clash = caseClash(out.files) {
            throw RigPluginFilesError(code: "invalid", message: "\(clash.0) and \(clash.1) differ only in case")
        }
        return out
    }

    /// Two paths that differ only in case (api.md §3, PL1 review round 1 N7 / N12: APFS would merge them), or nil.
    /// Directly tested: on this Mac's case-insensitive volume such a folder can't exist.
    static func caseClash(_ paths: [String]) -> (String, String)? {
        var seen: [String: String] = [:]
        for p in paths {
            let k = p.lowercased()
            if let q = seen[k] { return (q, p) }
            seen[k] = p
        }
        return nil
    }

    private static func walk(_ base: String, _ rel: String, _ sounds: Set<String>, _ out: inout Listing) throws {
        let dir = rel.isEmpty ? base : base + "/" + rel
        guard let d = opendir(dir) else { throw RigPluginFilesError(code: "invalid", message: "cannot list \(rel)") }
        defer { closedir(d) }
        var names: [String] = []
        while let e = readdir(d) {
            let name = withUnsafeBytes(of: e.pointee.d_name) { raw in
                String(decoding: raw.prefix(Int(e.pointee.d_namlen)), as: UTF8.self)
            }
            if name != "." && name != ".." { names.append(name) }
        }
        for name in names.sorted() {
            let r = rel.isEmpty ? name : rel + "/" + name
            if name.hasPrefix(".") {
                // a developer's folder has .git and Finder's .DS_Store: never copied, so never served (LANE.md:
                // api.md §3 refuses dot files in a zip; zips are not PL2's)
                out.skipped.append(r)
                continue
            }
            if name == "__MACOSX" {
                throw RigPluginFilesError(code: "invalid", message: "\(r): an archive's __MACOSX folder (api.md §3)")
            }
            guard RigPluginManifest.validRelativePath(r) else {
                let why = "the file name \(r.debugDescription) is not allowed (A-Z a-z 0-9 _ space . - only, "
                    + "no leading dot)"
                throw RigPluginFilesError(code: "invalid", message: why)
            }
            var st = stat()
            guard lstat(base + "/" + r, &st) == 0 else {
                throw RigPluginFilesError(code: "invalid", message: "cannot read \(r)")
            }
            if isType(st, S_IFLNK) {
                throw RigPluginFilesError(code: "invalid", message: "\(r) is a symbolic link (not allowed in a plugin)")
            }
            if isType(st, S_IFDIR) {
                try walk(base, r, sounds, &out)
            } else if isType(st, S_IFREG) {
                out.files.append(r)
                out.bytes += Int64(st.st_size)
                if out.files.count > maxFiles {
                    throw RigPluginFilesError(code: "too-large", message: "more than \(maxFiles) files")
                }
                if Int(st.st_size) > limit(r, sounds) || out.bytes > total(sounds) {
                    let mb = total(sounds) / 1024 / 1024
                    throw RigPluginFilesError(code: "too-large", message: "over \(mb) MB of files, or \(r) is over "
                        + "\(limit(r, sounds) / 1024 / 1024) MB")
                }
            } else {
                throw RigPluginFilesError(code: "invalid", message: "\(r) is not a regular file")
            }
        }
    }

    static func realpath(_ p: String) -> String? {
        guard let r = Darwin.realpath(p, nil) else { return nil }
        defer { free(r) }
        return String(cString: r)
    }

    /// Open `rel` under the folder `dir` without following a link at any component. -1 on any failure.
    static func openNoFollow(_ dir: String, _ rel: String) -> Int32 {
        guard RigPluginManifest.validRelativePath(rel) else { return -1 }
        var dfd = open(dir, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard dfd >= 0 else { return -1 }
        let parts = rel.split(separator: "/").map(String.init)
        for (i, c) in parts.enumerated() {
            let last = i == parts.count - 1
            let flags = last ? (O_RDONLY | O_NOFOLLOW | O_CLOEXEC) : (O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            let fd = openat(dfd, c, flags)
            close(dfd)
            guard fd >= 0 else { return -1 }
            dfd = fd
        }
        return dfd
    }

    /// A regular file's bytes through `fd` (closed), at most `max`.
    private static func readAll(_ fd: Int32, max: Int) -> Data? {
        defer { close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0, isType(st, S_IFREG), Int(st.st_size) <= max else { return nil }
        var data = Data(count: Int(st.st_size))
        var got = 0
        let total = data.count
        let ok: Bool = data.withUnsafeMutableBytes { raw in
            guard let p = raw.baseAddress else { return total == 0 }
            while got < total {
                let r = Darwin.read(fd, p + got, total - got)
                if r < 0 { if errno == EINTR { continue }; return false }
                if r == 0 { break }
                got += r
            }
            return true
        }
        return ok && got == total ? data : nil
    }

    static func sha256Hex(_ d: Data) -> String {
        SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined()
    }

    /// PLUGSOUNDS (D96): the SHA-256 of `rel` under `dir`, opened as every file here is; nil when it isn't a plain file of
    /// at most `max` bytes.
    static func sha256(_ dir: URL, _ rel: String, max: Int) -> String? {
        let fd = openNoFollow(dir.path, rel)
        guard fd >= 0, let d = readAll(fd, max: max) else { return nil }
        return sha256Hex(d)
    }

    /// Copy `files` from `src` into the new folder `dst` (made here, mode 0700); returns path → SHA-256 of the bytes
    /// written.
    static func copy(_ src: URL, _ files: [String], to dst: URL,
                     sounds: Set<String> = []) throws -> [String: String] {
        guard let base = realpath(src.path) else {
            throw RigPluginFilesError(code: "invalid", message: "\(src.path) cannot be read")
        }
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: dst, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        } catch {
            throw RigPluginFilesError(code: "failed", message: "cannot make \(dst.path): \(error.localizedDescription)")
        }
        var hashes: [String: String] = [:]
        var total: Int64 = 0
        for rel in files {
            let fd = openNoFollow(base, rel)
            guard fd >= 0, let data = readAll(fd, max: limit(rel, sounds)) else {
                throw RigPluginFilesError(code: "invalid", message: "\(rel) changed or is no longer a plain file")
            }
            total += Int64(data.count)
            if total > Self.total(sounds) {
                throw RigPluginFilesError(code: "too-large",
                                          message: "over \(Self.total(sounds) / 1024 / 1024) MB of files")
            }
            let target = dst.appendingPathComponent(rel)
            do {
                try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true,
                                       attributes: [.posixPermissions: 0o700])
            } catch {
                throw RigPluginFilesError(code: "failed", message: "cannot make the folder of \(rel)")
            }
            let out = open(target.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
            guard out >= 0 else { throw RigPluginFilesError(code: "failed", message: "cannot write \(rel)") }
            let written: Bool = data.withUnsafeBytes { raw in
                guard let p = raw.baseAddress else { return true }
                var off = 0
                while off < raw.count {
                    let w = Darwin.write(out, p + off, raw.count - off)
                    if w < 0 { if errno == EINTR { continue }; return false }
                    off += w
                }
                return true
            }
            close(out)
            guard written else { throw RigPluginFilesError(code: "failed", message: "cannot write \(rel)") }
            hashes[rel] = sha256Hex(data)
        }
        return hashes
    }

    /// 2.14: `files` of `dir` with their hashes, read as `copy` reads them (never through a link).
    static func hashes(_ dir: URL, _ files: [String], sounds: Set<String> = []) throws -> [String: String] {
        var out: [String: String] = [:]
        for rel in files {
            guard let h = sha256(dir, rel, max: limit(rel, sounds)) else {
                throw RigPluginFilesError(code: "invalid", message: "\(rel) changed or is no longer a plain file")
            }
            out[rel] = h
        }
        return out
    }

    /// The bytes of `rel` under `dir` when they still hash to `sha`; nil otherwise (missing, a link, changed, big).
    static func readVerified(_ dir: URL, _ rel: String, sha: String, max: Int = maxFileBytes) -> Data? {
        let fd = openNoFollow(dir.path, rel)
        guard fd >= 0, let data = readAll(fd, max: max) else { return nil }
        return sha256Hex(data) == sha ? data : nil
    }

    /// A small file read through no link (manifest.json, installed.json): nil if missing / a link / over `max`.
    static func readSmall(_ dir: URL, _ rel: String, max: Int) -> Data? {
        let fd = openNoFollow(dir.path, rel)
        guard fd >= 0 else { return nil }
        return readAll(fd, max: max)
    }
}
#endif
