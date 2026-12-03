// The importer kind's file I/O (lane PL3; PL1 api.md §9.3, permissions.md `read` / `write`). Pure (Foundation and
// Darwin), so tools/plugins/swift-unit.sh runs its scope vectors without the app. Every call here is blocking file
// I/O: RigPluginImports runs it on a run's own queues, never on the main thread.
//
// The rules, the same everywhere (PL2's RigPluginFiles does the same for a plugin's own files):
//   - a grant is a file descriptor opened when the run starts (its root); a handle names a path of components under
//     it, and every use opens that path again component by component with openat(O_NOFOLLOW), from the root's fd: a
//     link or a FIFO swapped in after the listing is refused, never followed or blocked on (TOCTOU);
//   - a listed link is followed only when its target resolves inside the same grant, and then the handle names the
//     target's own path (which is opened the same way, link-free);
//   - only the extensions the manifest's pick lists (`types`) are listed or opened inside a folder grant;
//   - staging is a folder of the host's own (0700), written through fds with O_NOFOLLOW; nothing in it is ever
//     followed, and a tree is removed with unlinkat, never through a link;
//   - an install copies (or renames, on the same volume) only the planned files into a dot-folder in the destination
//     root, mode 0644 and com.apple.quarantine on each, then renameatx_np(RENAME_EXCL) puts the folder in place in one
//     step, never over an existing one.
#if os(macOS)
import Foundation
import Darwin

/// One granted file or folder for one run: an open descriptor (closed by `close()`; dup'd for each use).
final class RigGrantRoot {
    let fd: Int32
    let isFile: Bool
    /// The picked item's name (welcome's `label`).
    let label: String
    /// Lower-case extensions without the dot (the pick's `types`); empty: everything.
    let types: Set<String>
    private(set) var closed = false

    init(fd: Int32, isFile: Bool, label: String, types: Set<String>) {
        self.fd = fd
        self.isFile = isFile
        self.label = label
        self.types = types
    }

    func close() {
        if !closed { Darwin.close(fd) }
        closed = true
    }

    deinit { close() }

    /// A file name the pick offers (its extension is one of `types`).
    func offers(_ name: String) -> Bool {
        if types.isEmpty { return true }
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return false }
        return types.contains(String(name[name.index(after: dot)...]).lowercased())
    }
}

enum RigImportFS {
    private static func isType(_ st: stat, _ t: mode_t) -> Bool { (st.st_mode & S_IFMT) == t }

    // MARK: grants

    /// Open a picked item (the bookmark's current path) as a run's root: a folder (O_DIRECTORY) or a regular file,
    /// the last component never followed (a pick replaced by a link since is refused).
    static func openRoot(_ path: String, folder: Bool, label: String, types: [String]) -> RigGrantRoot? {
        let flags = O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (folder ? O_DIRECTORY : 0)
        let fd = Darwin.open(path, flags)
        guard fd >= 0 else { return nil }
        var st = stat()
        guard fstat(fd, &st) == 0, isType(st, folder ? S_IFDIR : S_IFREG) else {
            close(fd)
            return nil
        }
        let t = Set(types.map { ($0.hasPrefix(".") ? String($0.dropFirst()) : $0).lowercased() })
        return RigGrantRoot(fd: fd, isFile: !folder, label: label, types: t)
    }

    /// `comps` under `root`, opened link-free: a folder (`dir`) or a regular file; -1 on anything else. The caller
    /// closes it. An empty `comps` is the root itself (a dup).
    static func open(_ root: RigGrantRoot, _ comps: [String], dir: Bool) -> Int32 {
        guard !root.closed, comps.allSatisfy(RigHandleTable.validComponent) else { return -1 }
        if comps.isEmpty {
            guard root.isFile != dir else { return -1 }
            return dup(root.fd)
        }
        guard !root.isFile else { return -1 }
        return openChain(root.fd, comps, dir: dir)
    }

    /// openat component by component from `base` (not closed), O_NOFOLLOW at every step, O_NONBLOCK at the last (a
    /// FIFO is never waited on); the last must be a folder (`dir`) or a regular file.
    static func openChain(_ base: Int32, _ comps: [String], dir: Bool) -> Int32 {
        var dfd = dup(base)
        guard dfd >= 0 else { return -1 }
        for (i, c) in comps.enumerated() {
            guard RigHandleTable.validComponent(c) else {
                close(dfd)
                return -1
            }
            let last = i == comps.count - 1
            let flags = last ? (O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (dir ? O_DIRECTORY : 0))
                : (O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            let fd = openat(dfd, c, flags)
            close(dfd)
            guard fd >= 0 else { return -1 }
            dfd = fd
        }
        var st = stat()
        guard fstat(dfd, &st) == 0, isType(st, dir ? S_IFDIR : S_IFREG) else {
            close(dfd)
            return -1
        }
        return dfd
    }

    /// The size of a regular file through its fd, or nil.
    static func size(_ fd: Int32) -> Int64? {
        var st = stat()
        guard fstat(fd, &st) == 0, isType(st, S_IFREG) else { return nil }
        return Int64(st.st_size)
    }

    /// The current path of an open file or folder (F_GETPATH), or nil.
    static func path(_ fd: Int32) -> String? {
        var buf = [CChar](repeating: 0, count: Int(MAXPATHLEN) + 1)
        guard fcntl(fd, F_GETPATH, &buf) != -1 else { return nil }
        return String(cString: buf)
    }

    /// The entries of the folder `comps` under `root` (api.md §9.3 fs.list), sorted by name: folders, and files the
    /// pick offers. Hidden names (a leading dot) are left out; so are devices, FIFOs, sockets, and links whose target
    /// is outside the grant (or not a plain file or folder). A link inside the grant is listed under its own name with
    /// its target's path and kind.
    static func list(_ root: RigGrantRoot, _ comps: [String], max: Int) -> Result<[RigListEntry], RigImportError> {
        let dfd = open(root, comps, dir: true)
        guard dfd >= 0 else { return .failure(RigImportError("failed", "the folder can no longer be read")) }
        defer { close(dfd) }
        let rootReal = path(root.fd).flatMap { RigPluginFiles.realpath($0) }
        let here = path(dfd)
        let dfd2 = dup(dfd)
        guard dfd2 >= 0, let d = fdopendir(dfd2) else {
            if dfd2 >= 0 { close(dfd2) }
            return .failure(RigImportError("failed", "the folder can no longer be read"))
        }
        defer { closedir(d) }
        // a dup shares the directory's offset with every other dup of the root's fd: without this, a second listing
        // of a grant's root reads from where the first one ended, and is empty (found by plugins-import)
        rewinddir(d)
        var out: [RigListEntry] = []
        while let e = readdir(d) {
            let name: String? = withUnsafeBytes(of: e.pointee.d_name) { raw in
                String(bytes: raw.prefix(Int(e.pointee.d_namlen)), encoding: .utf8)
            }
            guard let name, RigHandleTable.validComponent(name), !name.hasPrefix(".") else { continue }
            var st = stat()
            guard fstatat(dfd, name, &st, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
            if isType(st, S_IFDIR) {
                out.append(RigListEntry(name: name, kind: .folder, bytes: 0, path: comps + [name]))
            } else if isType(st, S_IFREG) {
                if root.offers(name) {
                    out.append(RigListEntry(name: name, kind: .file, bytes: Int64(st.st_size), path: comps + [name]))
                }
            } else if isType(st, S_IFLNK), let rootReal, let here,
                      let target = inside(rootReal, here + "/" + name) {
                // followed only inside the grant (api.md §9.3), and then as the target's own link-free path
                let tfd = openChain(root.fd, target, dir: false)
                if tfd >= 0 {
                    let n = size(tfd) ?? 0
                    close(tfd)
                    if root.offers(name) && root.offers(target.last ?? "") {
                        out.append(RigListEntry(name: name, kind: .file, bytes: n, path: target))
                    }
                } else {
                    let dirfd = openChain(root.fd, target, dir: true)
                    if dirfd >= 0 {
                        close(dirfd)
                        out.append(RigListEntry(name: name, kind: .folder, bytes: 0, path: target))
                    }
                }
            }
            if out.count > max {
                return .failure(RigImportError("too-large", "the folder has more than \(max) entries"))
            }
        }
        out.sort { $0.name < $1.name }
        return .success(out)
    }

    /// The components of `candidate`'s real path under `rootReal`, or nil when it resolves outside (or to the root).
    static func inside(_ rootReal: String, _ candidate: String) -> [String]? {
        guard let real = RigPluginFiles.realpath(candidate) else { return nil }
        let prefix = rootReal.hasSuffix("/") ? rootReal : rootReal + "/"
        guard real.hasPrefix(prefix) else { return nil }
        let rest = real.dropFirst(prefix.count).split(separator: "/").map(String.init)
        guard !rest.isEmpty, rest.allSatisfy(RigHandleTable.validComponent) else { return nil }
        return rest
    }

    /// Read `count` bytes at `offset` (pread), or nil on an error or a short read.
    static func read(_ fd: Int32, offset: Int64, count: Int) -> Data? {
        var data = Data(count: count)
        var got = 0
        let ok: Bool = data.withUnsafeMutableBytes { raw in
            guard let p = raw.baseAddress else { return count == 0 }
            while got < count {
                let r = pread(fd, p + got, count - got, off_t(offset) + off_t(got))
                if r < 0 { if errno == EINTR { continue }; return false }
                if r == 0 { return false }
                got += r
            }
            return true
        }
        return ok ? data : nil
    }

    /// Free bytes for unprivileged writes on the volume of `fd`.
    static func freeBytes(_ fd: Int32) -> Int64? {
        var s = statfs()
        guard fstatfs(fd, &s) == 0 else { return nil }
        return Int64(s.f_bavail) * Int64(s.f_bsize)
    }

    // MARK: staging

    /// Make (or open) the folders `comps` under `base`, mode `mode`, never through a link; their fd, or -1.
    static func mkdirs(_ base: Int32, _ comps: [String], mode: mode_t = 0o700) -> Int32 {
        var dfd = dup(base)
        guard dfd >= 0 else { return -1 }
        for c in comps {
            guard RigHandleTable.validComponent(c) else {
                close(dfd)
                return -1
            }
            if mkdirat(dfd, c, mode) != 0 && errno != EEXIST {
                close(dfd)
                return -1
            }
            let fd = openat(dfd, c, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            close(dfd)
            guard fd >= 0 else { return -1 }
            dfd = fd
        }
        return dfd
    }

    /// out.write: `data` to the staged `path` under the item's folder, appended or replacing; the file's new size.
    static func write(_ item: Int32, _ path: String, _ data: Data, append: Bool) -> Result<Int64, RigImportError> {
        guard RigStagingRules.validPath(path) else { return .failure(RigImportError("invalid", "not a staging path")) }
        let comps = path.split(separator: "/").map(String.init)
        let parent = mkdirs(item, Array(comps.dropLast()))
        guard parent >= 0 else { return .failure(RigImportError("invalid", "\(path): a file is where a folder goes")) }
        defer { close(parent) }
        let flags = O_WRONLY | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (append ? O_APPEND : O_TRUNC)
        let fd = openat(parent, comps.last!, flags, 0o600)
        guard fd >= 0 else { return .failure(RigImportError("invalid", "\(path) can't be written (a folder?)")) }
        defer { close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0, isType(st, S_IFREG), st.st_nlink == 1 else {
            return .failure(RigImportError("invalid", "\(path) is not a plain file"))
        }
        guard writeAll(fd, data) else {
            return .failure(RigImportError("failed", "\(path): \(String(cString: strerror(errno)))"))
        }
        return .success(size(fd) ?? Int64(data.count))
    }

    static func writeAll(_ fd: Int32, _ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            guard let p = raw.baseAddress else { return true }
            var off = 0
            while off < raw.count {
                let w = Darwin.write(fd, p + off, raw.count - off)
                if w < 0 { if errno == EINTR { continue }; return false }
                off += w
            }
            return true
        }
    }

    /// Remove `name` under `parent`: a file or link itself (never what it points at), or a folder and everything in
    /// it, through fds. True when it is gone (or was never there).
    @discardableResult
    static func removeTree(_ parent: Int32, _ name: String, depth: Int = 0) -> Bool {
        var st = stat()
        if fstatat(parent, name, &st, AT_SYMLINK_NOFOLLOW) != 0 { return errno == ENOENT }
        guard isType(st, S_IFDIR) else { return unlinkat(parent, name, 0) == 0 }
        guard depth < 64 else { return false }
        let fd = openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return false }
        for n in names(fd) { _ = removeTree(fd, n, depth: depth + 1) }
        close(fd)
        return unlinkat(parent, name, AT_REMOVEDIR) == 0
    }

    /// The names in an open folder (not "." or ".."); the fd stays open.
    static func names(_ fd: Int32) -> [String] {
        let fd2 = dup(fd)
        guard fd2 >= 0, let d = fdopendir(fd2) else {
            if fd2 >= 0 { close(fd2) }
            return []
        }
        defer { closedir(d) }
        rewinddir(d) // a dup shares the offset (see list)
        var out: [String] = []
        while let e = readdir(d) {
            let name = withUnsafeBytes(of: e.pointee.d_name) { raw in
                String(decoding: raw.prefix(Int(e.pointee.d_namlen)), as: UTF8.self)
            }
            if name != "." && name != ".." { out.append(name) }
        }
        return out
    }

    /// Every entry under an item's folder (lstat: never followed), with the head of each file. At most `max`
    /// entries and 16 folders deep; past either the walk reports an `.other` entry (the commit refuses it).
    static func walk(_ item: Int32, max: Int = 5000) -> [RigStagedEntry] {
        var out: [RigStagedEntry] = []
        func go(_ fd: Int32, _ prefix: String, _ depth: Int) {
            for n in names(fd).sorted() {
                if out.count >= max || depth > 16 {
                    out.append(RigStagedEntry(path: prefix + n, kind: .other, bytes: 0, head: Data()))
                    return
                }
                let rel = prefix + n
                var st = stat()
                guard fstatat(fd, n, &st, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
                if isType(st, S_IFDIR) {
                    out.append(RigStagedEntry(path: rel, kind: .folder, bytes: 0, head: Data()))
                    let sub = openat(fd, n, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                    if sub >= 0 {
                        go(sub, rel + "/", depth + 1)
                        close(sub)
                    }
                } else if isType(st, S_IFREG) && st.st_nlink == 1 {
                    let f = openat(fd, n, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
                    var head = Data()
                    if f >= 0 {
                        head = read(f, offset: 0, count: Int(min(4096, Int64(st.st_size)))) ?? Data()
                        close(f)
                    }
                    out.append(RigStagedEntry(path: rel, kind: .file, bytes: Int64(st.st_size), head: head))
                } else {
                    out.append(RigStagedEntry(path: rel, kind: .other, bytes: Int64(st.st_size), head: Data()))
                }
            }
        }
        go(item, "", 0)
        return out
    }

    /// A small staged file's bytes (link-free), at most `max`.
    static func readSmall(_ item: Int32, _ path: String, max: Int) -> Data? {
        let fd = openChain(item, path.split(separator: "/").map(String.init), dir: false)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        guard let n = size(fd), n <= Int64(max) else { return nil }
        return read(fd, offset: 0, count: Int(n))
    }

    // MARK: install

    /// com.apple.quarantine, as a browser sets it on a download (permissions.md `write`).
    static func quarantineValue(_ agent: String) -> String {
        String(format: "0081;%08x;%@;", Int(Date().timeIntervalSince1970), agent)
    }

    /// Put `plan`'s files (and `manifest` as manifest.json) from the staged item into `<dest>/<temp>/<slug>/`: renamed
    /// when the volume is the same, else copied; each file then 0644 with com.apple.quarantine, each folder 0755. The
    /// installed bytes. The caller checks the result, then `finish`es or `abandon`s it.
    static func stage(_ item: Int32, files: [String], manifest: Data?, dest: Int32, temp: String, slug: String,
                      agent: String) -> Result<Int64, RigImportError> {
        guard RigHandleTable.validComponent(temp), RigStagingRules.validSlug(slug) else {
            return .failure(RigImportError("invalid", "bad names"))
        }
        guard mkdirat(dest, temp, 0o700) == 0 else {
            return .failure(RigImportError("failed", "cannot make a folder in the destination: "
                                            + String(cString: strerror(errno))))
        }
        let tfd = openat(dest, temp, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard tfd >= 0 else { return .failure(RigImportError("failed", "the destination changed")) }
        defer { close(tfd) }
        let sfd = mkdirs(tfd, [slug], mode: 0o755)
        guard sfd >= 0 else { return .failure(RigImportError("failed", "the destination changed")) }
        defer { close(sfd) }
        _ = fchmod(sfd, 0o755)
        let tag = quarantineValue(agent)
        var total: Int64 = 0
        var st0 = stat(), st1 = stat()
        let sameVolume = fstat(item, &st0) == 0 && fstat(dest, &st1) == 0 && st0.st_dev == st1.st_dev
        for rel in files {
            let comps = rel.split(separator: "/").map(String.init)
            guard RigStagingRules.validPath(rel) else { return .failure(RigImportError("invalid", "\(rel)")) }
            let src = openChain(item, Array(comps.dropLast()), dir: true)
            guard src >= 0 else { return .failure(RigImportError("invalid", "\(rel) is not staged")) }
            defer { close(src) }
            let dst = mkdirs(sfd, Array(comps.dropLast()), mode: 0o755)
            guard dst >= 0 else { return .failure(RigImportError("failed", "cannot make the folder of \(rel)")) }
            defer { close(dst) }
            _ = fchmod(dst, 0o755)
            let name = comps.last!
            var moved = false
            if sameVolume {
                // never over a name already there (renameatx_np RENAME_EXCL); a link in staging is renamed as itself
                // and then refused below
                moved = renameatx_np(src, name, dst, name, UInt32(RENAME_EXCL)) == 0
            }
            if !moved {
                let i = openat(src, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
                guard i >= 0 else { return .failure(RigImportError("invalid", "\(rel) is not a plain file")) }
                defer { close(i) }
                guard let n = size(i) else { return .failure(RigImportError("invalid", "\(rel) is not a plain file")) }
                let o = openat(dst, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
                guard o >= 0 else { return .failure(RigImportError("failed", "cannot write \(rel)")) }
                defer { close(o) }
                var off: Int64 = 0
                while off < n {
                    let k = Int(min(Int64(1 << 20), n - off))
                    guard let d = read(i, offset: off, count: k), writeAll(o, d) else {
                        return .failure(RigImportError("failed", "cannot copy \(rel)"))
                    }
                    off += Int64(k)
                }
            }
            let f = openat(dst, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
            guard f >= 0 else { return .failure(RigImportError("invalid", "\(rel) is not a plain file")) }
            defer { close(f) }
            var st = stat()
            guard fstat(f, &st) == 0, isType(st, S_IFREG), st.st_nlink == 1 else {
                return .failure(RigImportError("invalid", "\(rel) is not a plain file"))
            }
            guard fchmod(f, 0o644) == 0, fsetxattr(f, "com.apple.quarantine", tag, tag.utf8.count, 0, 0) == 0 else {
                return .failure(RigImportError("failed", "cannot mark \(rel)"))
            }
            total += Int64(st.st_size)
        }
        if let manifest {
            let o = openat(sfd, "manifest.json", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o644)
            guard o >= 0 else { return .failure(RigImportError("failed", "cannot write manifest.json")) }
            defer { close(o) }
            guard writeAll(o, manifest), fchmod(o, 0o644) == 0,
                  fsetxattr(o, "com.apple.quarantine", tag, tag.utf8.count, 0, 0) == 0 else {
                return .failure(RigImportError("failed", "cannot write manifest.json"))
            }
            total += Int64(manifest.count)
        }
        return .success(total)
    }

    /// `<dest>/<temp>/<slug>` → `<dest>/<slug>` in one rename, never over an existing name; then the empty temp
    /// folder goes. nil, or why not (`exists` when the name is taken).
    static func finish(dest: Int32, temp: String, slug: String) -> RigImportError? {
        let tfd = openat(dest, temp, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard tfd >= 0 else { return RigImportError("failed", "the staged folder is gone") }
        defer { close(tfd) }
        if renameatx_np(tfd, slug, dest, slug, UInt32(RENAME_EXCL)) != 0 {
            let e = errno
            return e == EEXIST ? RigImportError("failed", "exists")
                : RigImportError("failed", "cannot move it into place: \(String(cString: strerror(e)))")
        }
        _ = unlinkat(dest, temp, AT_REMOVEDIR)
        return nil
    }

    /// A pack that failed after `stage`: `<dest>/<temp>/<slug>` moves into `quarantine` (same volume), or is
    /// removed; the temp folder goes either way, so the destination is as it was.
    static func abandon(dest: Int32, temp: String, slug: String, into quarantine: Int32?, as name: String) {
        let tfd = openat(dest, temp, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        if tfd >= 0 {
            if let q = quarantine, renameatx_np(tfd, slug, q, name, UInt32(RENAME_EXCL)) == 0 {
                // kept for the developer: never executable, never scanned
                let fd = openat(q, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                if fd >= 0 {
                    _ = fchmod(fd, 0o700)
                    close(fd)
                }
            }
            close(tfd)
        }
        _ = removeTree(dest, temp)
    }
}
#endif
