// The importer kind's file I/O (lane PL3; PL1 api.md §9.3, permissions.md `read` / `write`). Pure (Foundation,
// Darwin and AudioToolbox), so tools/plugins/swift-unit.sh runs its scope vectors without the app. Every call here is
// blocking file I/O: RigPluginImports runs it on a run's own queues, never on the main thread.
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
import AudioToolbox
import Foundation
import Darwin

/// One granted file or folder for one run: an open descriptor (closed by `close()`; dup'd for each use). The fd is
/// only reached through `dupFd()`, under a lock shared with `close()`: a stream's queue and the run's io queue both use
/// a root, and a closed number (maybe reused by then) is never dup'd (review N13).
final class RigGrantRoot {
    private let fd: Int32
    private let lock = NSLock()
    private var isClosed = false
    let isFile: Bool
    /// The picked item's name (welcome's `label`).
    let label: String
    /// Lower-case extensions without the dot (the pick's `types`); empty: everything.
    let types: Set<String>
    var closed: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isClosed
    }

    init(fd: Int32, isFile: Bool, label: String, types: Set<String>) {
        self.fd = fd
        self.isFile = isFile
        self.label = label
        self.types = types
    }

    func close() {
        lock.lock()
        defer { lock.unlock() }
        if !isClosed { Darwin.close(fd) }
        isClosed = true
    }

    /// A dup of the root's fd (the caller closes it), or -1 once the run closed it.
    func dupFd() -> Int32 {
        lock.lock()
        defer { lock.unlock() }
        return isClosed ? -1 : dup(fd)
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
    /// Inside a grant, nothing hidden is listed or opened (review N4): neither a name with a leading dot nor one the
    /// Finder hides (UF_HIDDEN, such as ~/Library), on the way or at the end, a link's target included.
    static func open(_ root: RigGrantRoot, _ comps: [String], dir: Bool) -> Int32 {
        guard comps.allSatisfy(RigHandleTable.validComponent) else { return -1 }
        guard comps.isEmpty || !root.isFile else { return -1 }
        if comps.isEmpty && root.isFile == dir { return -1 }
        let base = root.dupFd()
        guard base >= 0 else { return -1 }
        if comps.isEmpty { return base }
        defer { close(base) }
        return openChain(base, comps, dir: dir, visibleOnly: true)
    }

    /// Hidden from the user: a UF_HIDDEN flag (the leading dot is checked on the name).
    static func flaggedHidden(_ st: stat) -> Bool { (st.st_flags & UInt32(UF_HIDDEN)) != 0 }

    /// openat component by component from `base` (not closed), O_NOFOLLOW at every step, O_NONBLOCK at the last (a
    /// FIFO is never waited on); the last must be a folder (`dir`) or a regular file. `visibleOnly` (a grant): no
    /// dot name and no UF_HIDDEN item on the way.
    static func openChain(_ base: Int32, _ comps: [String], dir: Bool, visibleOnly: Bool = false) -> Int32 {
        var dfd = dup(base)
        guard dfd >= 0 else { return -1 }
        for (i, c) in comps.enumerated() {
            guard RigHandleTable.validComponent(c), !(visibleOnly && c.hasPrefix(".")) else {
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
            var hs = stat()
            if visibleOnly && (fstat(dfd, &hs) != 0 || flaggedHidden(hs)) {
                close(dfd)
                return -1
            }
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
    /// pick offers. Hidden items (a leading dot, or UF_HIDDEN) are left out; so are devices, FIFOs, sockets, and links
    /// whose target is outside the grant, hidden, or reached through a hidden folder (or not a plain file or folder).
    /// A link inside the grant is listed under its own name with its target's path and kind. A hard link is a file
    /// like any other: the user made it inside the folder they granted (LANE.md).
    static func list(_ root: RigGrantRoot, _ comps: [String], max: Int) -> Result<[RigListEntry], RigImportError> {
        let dfd = open(root, comps, dir: true)
        // gone, or no longer a folder inside the grant: `scope`, as fs.stat and fs.open answer (skeptic review N10)
        guard dfd >= 0 else { return .failure(RigImportError("scope", "it can no longer be read inside the grant")) }
        defer { close(dfd) }
        let base = root.dupFd()
        guard base >= 0 else { return .failure(RigImportError("failed", "the folder can no longer be read")) }
        defer { close(base) }
        let rootReal = path(base).flatMap { RigPluginFiles.realpath($0) }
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
            guard fstatat(dfd, name, &st, AT_SYMLINK_NOFOLLOW) == 0, !flaggedHidden(st) else { continue }
            if isType(st, S_IFDIR) {
                out.append(RigListEntry(name: name, kind: .folder, bytes: 0, path: comps + [name]))
            } else if isType(st, S_IFREG) {
                if root.offers(name) {
                    out.append(RigListEntry(name: name, kind: .file, bytes: Int64(st.st_size), path: comps + [name]))
                }
            } else if isType(st, S_IFLNK), let rootReal, let here,
                      let target = inside(rootReal, here + "/" + name) {
                // followed only inside the grant (api.md §9.3), and then as the target's own link-free path
                let tfd = openChain(base, target, dir: false, visibleOnly: true)
                if tfd >= 0 {
                    let n = size(tfd) ?? 0
                    close(tfd)
                    if root.offers(name) && root.offers(target.last ?? "") {
                        out.append(RigListEntry(name: name, kind: .file, bytes: n, path: target))
                    }
                } else {
                    let dirfd = openChain(base, target, dir: true, visibleOnly: true)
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

    /// The components of `candidate`'s real path under `rootReal`, or nil when it resolves outside (or to the root),
    /// or through a dot name (a hidden folder or file: review N4).
    static func inside(_ rootReal: String, _ candidate: String) -> [String]? {
        guard let real = RigPluginFiles.realpath(candidate) else { return nil }
        let prefix = rootReal.hasSuffix("/") ? rootReal : rootReal + "/"
        guard real.hasPrefix(prefix) else { return nil }
        let rest = real.dropFirst(prefix.count).split(separator: "/").map(String.init)
        guard !rest.isEmpty, rest.allSatisfy({ RigHandleTable.validComponent($0) && !$0.hasPrefix(".") }) else {
            return nil
        }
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
        // never O_TRUNC: what was opened is checked first (a plain file with one link), and only then emptied, so a
        // hard link to a file outside staging is never truncated (review N3)
        let flags = O_WRONLY | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (append ? O_APPEND : 0)
        let fd = openat(parent, comps.last!, flags, 0o600)
        guard fd >= 0 else { return .failure(RigImportError("invalid", "\(path) can't be written (a folder?)")) }
        defer { close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0, isType(st, S_IFREG), st.st_nlink == 1 else {
            return .failure(RigImportError("invalid", "\(path) is not a plain file"))
        }
        if !append && ftruncate(fd, 0) != 0 {
            return .failure(RigImportError("failed", "\(path): \(String(cString: strerror(errno)))"))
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
    ///
    /// Any depth, with two fds and no recursion (review S1: a depth cap left deep trees on the disk for good): the
    /// folder is opened once (`top`); each folder in it is emptied of its files, and each folder inside that one is
    /// moved up into `top` under a fresh name; then it is removed. Every step is an unlinkat / renameatx_np on a name
    /// in a folder opened with O_NOFOLLOW, so nothing is ever followed. `maxSteps` bounds a tree that keeps growing.
    @discardableResult
    static func removeTree(_ parent: Int32, _ name: String, maxSteps: Int = 50_000_000) -> Bool {
        var st = stat()
        if fstatat(parent, name, &st, AT_SYMLINK_NOFOLLOW) != 0 { return errno == ENOENT }
        guard isType(st, S_IFDIR) else { return unlinkat(parent, name, 0) == 0 }
        let top = openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard top >= 0 else { return false }
        defer { close(top) }
        var steps = 0
        var seq = 0
        let tag = String(UInt32.random(in: 0...UInt32.max), radix: 36)
        while steps < maxSteps {
            let here = names(top)
            if here.isEmpty { break }
            var progress = false
            for n in here {
                steps += 1
                var s = stat()
                guard fstatat(top, n, &s, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
                guard isType(s, S_IFDIR) else {
                    if unlinkat(top, n, 0) == 0 { progress = true }
                    continue
                }
                let sub = openat(top, n, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                guard sub >= 0 else { continue }
                for m in names(sub) {
                    steps += 1
                    var t = stat()
                    guard fstatat(sub, m, &t, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
                    if isType(t, S_IFDIR) {
                        // up one level, never over a name already there
                        while true {
                            seq += 1
                            if renameatx_np(sub, m, top, ".rm-\(tag)-\(seq)", UInt32(RENAME_EXCL)) == 0 {
                                progress = true
                                break
                            }
                            if errno != EEXIST { break }
                        }
                    } else if unlinkat(sub, m, 0) == 0 {
                        progress = true
                    }
                }
                close(sub)
                // a folder still not empty (something was added meanwhile) is seen again next round
                if unlinkat(top, n, AT_REMOVEDIR) == 0 { progress = true }
            }
            // a round that removed and moved nothing (an entry that can't go): stop, never spin
            if !progress { return false }
        }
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

    // MARK: conversions (a child process)

    /// posix_spawn `tool` with `args` through /bin/bash, which first sets the child's own limits: no core file, at
    /// most `cpuSeconds` of CPU and `maxFileBytes` per file it writes (RLIMIT_FSIZE: a write past it kills the child
    /// with SIGXFSZ, review S2), so even a child the app no longer watches (a crash) stops by itself. The child leads
    /// a process group of its own (review N8). `fd3` becomes its fd 3; stdin/stdout/stderr are /dev/null; nothing else
    /// is inherited (POSIX_SPAWN_CLOEXEC_DEFAULT); the environment is PATH alone. The child's pid, or 0.
    ///
    /// bash (not /bin/sh, which the user may point at zsh or dash) because `ulimit -f` counts in 1024-byte blocks in
    /// bash and 512 in those (measured on macOS 27: 10 blocks = 10240 bytes in bash, 5120 in zsh and dash).
    static func spawnLimited(_ tool: String, _ args: [String], fd3: Int32, maxFileBytes: Int64,
                             cpuSeconds: Int) -> pid_t {
        let blocks = max(1, (maxFileBytes + 1023) / 1024)
        let script = #"ulimit -c 0 && ulimit -t "$1" && ulimit -f "$2" || exit 120; shift 2; exec "$@""#
        return spawn("/bin/bash", ["-c", script, "rig-convert", String(max(1, cpuSeconds)), String(blocks), tool]
                        + args, fd3: fd3)
    }

    /// posix_spawn `path` (see spawnLimited), in a new process group.
    static func spawn(_ path: String, _ args: [String], fd3: Int32) -> pid_t {
        var src = fd3
        var extra: Int32 = -1
        if src == 3 { // dup2(3, 3) would keep FD_CLOEXEC
            extra = fcntl(src, F_DUPFD_CLOEXEC, 10)
            guard extra >= 0 else { return 0 }
            src = extra
        }
        defer { if extra >= 0 { close(extra) } }
        var fa: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&fa)
        defer { posix_spawn_file_actions_destroy(&fa) }
        posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addopen(&fa, 2, "/dev/null", O_WRONLY, 0)
        if src >= 0 { posix_spawn_file_actions_adddup2(&fa, src, 3) }
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        // skeptic review S1: a GCD worker thread (the run's io queue) blocks SIGXFSZ and SIGXCPU, and posix_spawn hands
        // the caller's mask down: RLIMIT_FSIZE then turned into EFBIG and the CPU limit did nothing. The child starts
        // with no signal blocked and both at their default action (terminate).
        var none = sigset_t()
        sigemptyset(&none)
        posix_spawnattr_setsigmask(&attr, &none)
        var dflt = sigset_t()
        sigemptyset(&dflt)
        sigaddset(&dflt, SIGXFSZ)
        sigaddset(&dflt, SIGXCPU)
        posix_spawnattr_setsigdefault(&attr, &dflt)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP
                                              | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF))
        posix_spawnattr_setpgroup(&attr, 0)
        let argv: [UnsafeMutablePointer<CChar>?] = ([path] + args).map { strdup($0) } + [nil]
        let envp: [UnsafeMutablePointer<CChar>?] = [strdup("PATH=/usr/bin:/bin"), nil]
        defer {
            for p in argv { free(p) }
            for p in envp { free(p) }
        }
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, path, &fa, &attr, argv, envp)
        return rc == 0 ? pid : 0
    }

    /// When `pid` started (seconds and microseconds), or nil: with the pid it names one process, even after the pid
    /// is reused (the launch cleanup of conversions a crash left: review N8).
    static func startTime(_ pid: pid_t) -> (Int64, Int64)? {
        var info = proc_bsdinfo()
        let n = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
        guard n == Int32(MemoryLayout<proc_bsdinfo>.size) else { return nil }
        return (Int64(info.pbi_start_tvsec), Int64(info.pbi_start_tvusec))
    }

    /// What a conversion child runs once bash has exec'd (skeptic review N7: `/bin/bash` was listed too, which a stale
    /// record could match to a user's shell; bash is the pid only for the moment before its exec).
    static let leftoverTools: Set<String> = ["/usr/bin/afconvert"]

    /// At launch: each child a crashed run listed (`[{pid, sec, usec}]` in `url`) is killed, with its process group,
    /// when the same process (pid and start time) is still there running one of `tools`; a pid since reused by
    /// another process is left alone. The file goes. How many were killed.
    static func killLeftoverChildren(_ url: URL, tools: Set<String> = leftoverTools) -> Int {
        guard let d = try? Data(contentsOf: url),
              let list = (try? JSONSerialization.jsonObject(with: d)) as? [[String: Any]] else { return 0 }
        var n = 0
        for e in list {
            guard let p = (e["pid"] as? NSNumber)?.int32Value, p > 1, let sec = (e["sec"] as? NSNumber)?.int64Value,
                  let usec = (e["usec"] as? NSNumber)?.int64Value, let now = startTime(p),
                  now.0 == sec, now.1 == usec, tools.contains(executable(p) ?? "") else { continue }
            kill(-p, SIGKILL)
            kill(p, SIGKILL)
            n += 1
        }
        try? FileManager.default.removeItem(at: url)
        return n
    }

    /// The executable of `pid`, or nil.
    static func executable(_ pid: pid_t) -> String? {
        var buf = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        guard proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 else { return nil }
        return String(cString: buf)
    }
}

/// The conversion children alive (pid → start time), and their file (<plugins>/.import-children.json) for the launch
/// after a crash. A child is recorded by the thread that spawns it, before `spawn` returns (skeptic review N7: it was
/// recorded one hop later, on main, and a quit in between left it out). The file is written in order on a queue of
/// its own; a child is removed only once it is reaped, so `killAll` never reaches a reused pid.
final class RigChildLedger {
    let url: URL?
    private let lock = NSLock()
    private var children: [pid_t: (Int64, Int64)] = [:]
    private let writer = DispatchQueue(label: "rig.plugin.import.children", qos: .utility)

    init(url: URL?) { self.url = url }

    /// RigImportFS.spawnLimited, recorded (in memory and in the file) before this returns.
    func spawn(_ tool: String, _ args: [String], fd3: Int32, maxFileBytes: Int64, cpuSeconds: Int) -> pid_t {
        lock.lock()
        defer { lock.unlock() }
        let pid = RigImportFS.spawnLimited(tool, args, fd3: fd3, maxFileBytes: maxFileBytes, cpuSeconds: cpuSeconds)
        guard pid > 0 else { return pid }
        children[pid] = RigImportFS.startTime(pid) ?? (0, 0)
        let snap = children
        writer.sync { Self.write(url, snap) }
        return pid
    }

    /// `pid` was reaped.
    func remove(_ pid: pid_t) {
        lock.lock()
        defer { lock.unlock() }
        guard children.removeValue(forKey: pid) != nil else { return }
        let snap = children
        writer.async { [url] in Self.write(url, snap) }
    }

    var pids: [pid_t] {
        lock.lock()
        defer { lock.unlock() }
        return Array(children.keys)
    }

    /// The app quits: every child, with its process group.
    func killAll() {
        lock.lock()
        defer { lock.unlock() }
        for p in children.keys {
            kill(-p, SIGKILL)
            kill(p, SIGKILL)
        }
    }

    private static func write(_ url: URL?, _ list: [pid_t: (Int64, Int64)]) {
        guard let url else { return }
        if list.isEmpty { try? FileManager.default.removeItem(at: url); return }
        let rows: [[String: Int64]] = list.map { pid, t in ["pid": Int64(pid), "sec": t.0, "usec": t.1] }
        if let d = try? JSONSerialization.data(withJSONObject: rows) { try? d.write(to: url, options: [.atomic]) }
    }
}

/// <plugins>/<id>/.imports.json, what a plugin installed: each record appended on one serial queue (skeptic review N1:
/// read, append and write ran on a concurrent queue, and two commits close together lost one).
enum RigImportLedger {
    static let queue = DispatchQueue(label: "rig.plugin.import.ledger", qos: .utility)
    static let maxRecords = 5000

    static func append(_ url: URL, _ rec: [String: Any], on q: DispatchQueue = queue) {
        q.async { appendNow(url, rec) }
    }

    /// The read-modify-write itself (on `queue` only).
    static func appendNow(_ url: URL, _ rec: [String: Any]) {
        var list = ((try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) }
            as? [[String: Any]]) ?? []
        list.append(rec)
        if list.count > maxRecords { list.removeFirst(list.count - maxRecords) }
        if let d = try? JSONSerialization.data(withJSONObject: list, options: [.sortedKeys]) {
            try? d.write(to: url, options: [.atomic])
        }
    }
}

/// One lock for every importer's instrument-id check and the rename that installs (skeptic review N10: each run
/// cached My Samples' ids once, so two importers at once could install the same id). `known` is read inside the lock,
/// after any other install finished, so it sees what that one put in place.
final class RigInstrumentIds {
    static let shared = RigInstrumentIds()
    private let lock = NSLock()

    /// Under the lock: `ids` checked against `known()` (My Samples now); `install` runs only when none clashes. nil,
    /// or why not.
    func claim(_ ids: Set<String>, known: () -> Set<String>, install: () -> RigImportError?) -> RigImportError? {
        lock.lock()
        defer { lock.unlock() }
        if !ids.isEmpty, let clash = ids.intersection(known()).sorted().first {
            return RigImportError("failed", "exists: the instrument id \(clash) is already in My Samples")
        }
        return install()
    }
}

/// Grant roots opened off the calling thread (skeptic review N6: bookmark resolution can mount a volume, and an open
/// on a hung network mount blocks): each on a queue of its own, waited for at most `timeout` in all. A root that comes
/// later is closed; a pick that isn't there in time is left out of this run.
enum RigGrantOpen {
    struct Pick {
        let bookmark: Data
        let folder: Bool
        let types: [String]
    }

    /// The bookmark resolved without UI and without mounting anything, then its root opened inside its scope.
    static func open(_ p: Pick) -> RigGrantRoot? {
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: p.bookmark, options: [.withSecurityScope, .withoutUI,
                                                                             .withoutMounting],
                                 relativeTo: nil, bookmarkDataIsStale: &stale) else { return nil }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return RigImportFS.openRoot(url.path, folder: p.folder, label: url.lastPathComponent, types: p.types)
    }

    static let queue = DispatchQueue(label: "rig.plugin.import.grants", qos: .userInitiated, attributes: .concurrent)

    /// `work` for each pick, at most `timeout` seconds in all: the roots in order, nil for one that failed or was late.
    static func roots(_ picks: [Pick], timeout: TimeInterval,
                      work: @escaping (Pick) -> RigGrantRoot? = open) -> [RigGrantRoot?] {
        final class Box {
            let lock = NSLock()
            var out: [RigGrantRoot?]
            var left: Int
            var abandoned = false
            let sem = DispatchSemaphore(value: 0)
            init(_ n: Int) { out = Array(repeating: nil, count: n); left = n }
        }
        guard !picks.isEmpty else { return [] }
        let box = Box(picks.count)
        for (i, p) in picks.enumerated() {
            queue.async {
                let r = work(p)
                box.lock.lock()
                if box.abandoned {
                    box.lock.unlock()
                    r?.close()
                    return
                }
                box.out[i] = r
                box.left -= 1
                let last = box.left == 0
                box.lock.unlock()
                if last { box.sem.signal() }
            }
        }
        _ = box.sem.wait(timeout: .now() + timeout)
        box.lock.lock()
        defer { box.lock.unlock() }
        box.abandoned = true
        return box.out
    }
}

/// "Each must exist and be a conversion output or parse as its type" (api.md §9.3), beyond the header sniff (review
/// N10): AudioToolbox opens the file through its fd (AudioFileOpenWithCallbacks over pread: never a path) as the
/// extension's type, and it must report a sane format, a file type of that family and at least one packet. Ogg, Opus
/// and WebM, which AudioToolbox doesn't read, keep the header sniff alone (LANE.md). The same open gives a source's
/// length for convert's size bound (review S2). It runs in the app's process, on a run's io queue.
enum RigAudioProbe {
    struct Info: Equatable {
        let type: AudioFileTypeID
        let channels: Int
        let rate: Double
        /// The longest of the estimated duration and packets × frames per packet / rate.
        let seconds: Double
    }

    /// Extension → (the type to try first, the types it may turn out to be).
    static let families: [String: (AudioFileTypeID, Set<AudioFileTypeID>)] = [
        "wav": (kAudioFileWAVEType, [kAudioFileWAVEType, kAudioFileRF64Type]),
        "aif": (kAudioFileAIFFType, [kAudioFileAIFFType, kAudioFileAIFCType]),
        "aiff": (kAudioFileAIFFType, [kAudioFileAIFFType, kAudioFileAIFCType]),
        "caf": (kAudioFileCAFType, [kAudioFileCAFType]),
        "m4a": (kAudioFileM4AType, [kAudioFileM4AType, kAudioFileMPEG4Type]),
        "aac": (kAudioFileAAC_ADTSType, [kAudioFileAAC_ADTSType, kAudioFileM4AType, kAudioFileMPEG4Type]),
        "mp3": (kAudioFileMP3Type, [kAudioFileMP3Type]),
        "flac": (kAudioFileFLACType, [kAudioFileFLACType]),
    ]

    private final class Source {
        let fd: Int32
        let size: Int64
        init(fd: Int32, size: Int64) {
            self.fd = fd
            self.size = size
        }
    }

    /// Open `fd` (a regular file of `size` bytes) as audio. `ext` picks the family; an extension not in `families`
    /// is opened with no hint and any type (a convert source). nil when it doesn't open as one.
    static func info(fd: Int32, size: Int64, ext: String) -> Info? {
        let fam = families[ext]
        let src = Source(fd: fd, size: size)
        let read: AudioFile_ReadProc = { client, pos, count, buf, actual in
            let s = Unmanaged<Source>.fromOpaque(client).takeUnretainedValue()
            var got = 0
            while got < Int(count) {
                let r = pread(s.fd, buf + got, Int(count) - got, off_t(pos) + off_t(got))
                if r < 0 && errno == EINTR { continue }
                if r <= 0 { break }
                got += r
            }
            actual.pointee = UInt32(got)
            return got > 0 || count == 0 ? noErr : kAudioFileEndOfFileError
        }
        let getSize: AudioFile_GetSizeProc = { client in
            Unmanaged<Source>.fromOpaque(client).takeUnretainedValue().size
        }
        var fid: AudioFileID?
        let st = withExtendedLifetime(src) {
            AudioFileOpenWithCallbacks(Unmanaged.passUnretained(src).toOpaque(), read, nil, getSize, nil,
                                       fam?.0 ?? 0, &fid)
        }
        guard st == noErr, let fid else { return nil }
        defer { AudioFileClose(fid) }
        return withExtendedLifetime(src) { () -> Info? in
            var type: AudioFileTypeID = 0
            var n = UInt32(MemoryLayout<AudioFileTypeID>.size)
            guard AudioFileGetProperty(fid, kAudioFilePropertyFileFormat, &n, &type) == noErr else { return nil }
            if let fam, !fam.1.contains(type) { return nil }
            var asbd = AudioStreamBasicDescription()
            n = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
            guard AudioFileGetProperty(fid, kAudioFilePropertyDataFormat, &n, &asbd) == noErr,
                  (1...8).contains(Int(asbd.mChannelsPerFrame)), (8000...384_000).contains(asbd.mSampleRate) else {
                return nil
            }
            var packets: UInt64 = 0
            n = UInt32(MemoryLayout<UInt64>.size)
            guard AudioFileGetProperty(fid, kAudioFilePropertyAudioDataPacketCount, &n, &packets) == noErr,
                  packets > 0 else { return nil }
            var est: Float64 = 0
            n = UInt32(MemoryLayout<Float64>.size)
            if AudioFileGetProperty(fid, kAudioFilePropertyEstimatedDuration, &n, &est) != noErr || !est.isFinite {
                est = 0
            }
            let fpp = Double(max(asbd.mFramesPerPacket, 1))
            let counted = Double(packets) * fpp / asbd.mSampleRate
            return Info(type: type, channels: Int(asbd.mChannelsPerFrame), rate: asbd.mSampleRate,
                        seconds: max(est, counted))
        }
    }

    /// The staged file `rel` under `item` opens as its extension's audio (true for an extension AudioToolbox doesn't
    /// read: the sniff alone decides those).
    static func opens(_ item: Int32, _ rel: String) -> Bool {
        let ext = RigCommitRules.ext(rel)
        guard families[ext] != nil else { return true }
        let fd = RigImportFS.openChain(item, rel.split(separator: "/").map(String.init), dir: false)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        guard let n = RigImportFS.size(fd) else { return false }
        return info(fd: fd, size: n, ext: ext) != nil
    }

    /// The most bytes afconvert may write for `seconds` of `channels` at `rate` (`wav`: 16-bit PCM; `aac`: 192 kb/s
    /// per stereo pair), with a quarter and 1 MiB to spare: the reservation and the child's RLIMIT_FSIZE (review S2).
    static func outputCap(format: String, seconds: Double, channels: Int, rate: Int) -> Int64 {
        let s = max(0, seconds.isFinite ? seconds : 0)
        let bytes: Double = format == "wav" ? (s * Double(rate)).rounded(.up) * Double(channels) * 2
            : s * 24_000 * Double(max(1, (channels + 1) / 2))
        return Int64(min(bytes * 1.25, 1e15)) + (1 << 20)
    }
}
#endif
