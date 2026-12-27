// One-click update in the Mac app (2.0.2, CONTRACT_CHANGES "AUTOUPDATE (2.0.2)"): the pure parts, Foundation only,
// so tools/update/swift-unit.sh compiles them with their tests (native/apple/tests/update/main.swift) without Xcode.
// RigUpdate.swift drives them (download, then the helper at quit).
//
//   RigUpdateVersion     70-update.js parseVersion / compareVersions, ported
//   RigUpdateRelease     the newest published release of the running line in GitHub's release list, and the URLs of
//                        its Worship-Rig-<arch>.zip and checksum file (built here from the tag, never from the feed)
//   RigUpdateArch        the build this Mac runs best: arm64 or x64 (INTEL, D93), its file names and CPU type
//   RigUpdateSums        SHA256SUMS parsing and the zip's SHA-256 (CryptoKit, streamed)
//   RigUpdateLocation    can this copy replace itself? (translocated, read-only volume such as the dmg, not writable)
//   RigUpdateBundle      the unzipped app: one .app, same bundle id, the release's version and newer than this one,
//                        an executable for this Mac, `codesign --verify --deep --strict` passes (ad hoc is fine)
//   RigUpdateQuarantine  com.apple.quarantine: found and stripped on every item of the new bundle
//   RigUpdateHelper      the /bin/sh script that swaps the bundles once the app has quit, rolls back on failure and
//                        relaunches (test/unit/native-shell/update-install.test.mjs runs it on fake .app folders)
// Trust: HTTPS to github.com (and GitHub's asset host) and whoever can publish releases on the repo. The checksum file
// comes from the same release, so it catches a broken or cut-off download, not a malicious release; the GitHub API's
// own `digest` of the zip, when the feed has one, must agree with it (a second channel, same trust).
#if os(macOS)
import CryptoKit
import Darwin
import Foundation

// MARK: versions

enum RigUpdateVersion {
    struct Parsed: Equatable {
        let nums: [Int]
        let pre: String
    }

    private static let pattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"^\s*v?(\d{1,6})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]*)?\s*$"#)

    /// 70-update.js parseVersion: `v2.0.3`, `2.0`, `2.1.0-rc.1`; nil when it isn't one.
    static func parse(_ s: String) -> Parsed? {
        guard let re = pattern else { return nil }
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        func group(_ i: Int) -> String? {
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
        let nums: [Int] = (1...3).map { Int(group($0) ?? "0") ?? 0 }
        return Parsed(nums: nums, pre: group(4) ?? "")
    }

    /// 70-update.js compareVersions: 1 when a > b, -1 when a < b, 0 when equal. An unreadable version sorts first.
    static func compare(_ a: String, _ b: String) -> Int {
        let x = parse(a)
        let y = parse(b)
        guard let x, let y else { return x != nil ? 1 : (y != nil ? -1 : 0) }
        for i in 0..<3 where x.nums[i] != y.nums[i] { return x.nums[i] > y.nums[i] ? 1 : -1 }
        if x.pre == y.pre { return 0 }
        if x.pre.isEmpty { return 1 }
        if y.pre.isEmpty { return -1 }
        let pa = x.pre.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        let pb = y.pre.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        for j in 0..<max(pa.count, pb.count) {
            if j >= pa.count { return -1 }
            if j >= pb.count { return 1 }
            let na = !pa[j].isEmpty && pa[j].allSatisfy { $0.isASCII && $0.isNumber }
            let nb = !pb[j].isEmpty && pb[j].allSatisfy { $0.isASCII && $0.isNumber }
            if na && nb, let ia = Int(pa[j]), let ib = Int(pb[j]), ia != ib { return ia > ib ? 1 : -1 }
            if na != nb { return na ? -1 : 1 }
            if pa[j] != pb[j] { return pa[j] > pb[j] ? 1 : -1 }
        }
        return 0
    }

    /// The release's version as the page writes it (`2.0.3`, `2.1.0-rc.1`).
    static func normalized(_ s: String) -> String? {
        guard let p = parse(s) else { return nil }
        return p.nums.map(String.init).joined(separator: ".") + (p.pre.isEmpty ? "" : "-" + p.pre)
    }
}

// MARK: the build for this Mac (INTEL, D93)

/// Two downloads, one code base: Worship-Rig-arm64.* and Worship-Rig-x64.* (package-release.sh --arch). The Intel files
/// are attached after the Apple Silicon ones (release-intel.yml), with a checksum file of their own, so the release the
/// arm64 updater reads never changes under it.
enum RigUpdateArch: String {
    case arm64, x64

    var zipName: String { "Worship-Rig-\(rawValue).zip" }
    var sumsName: String { self == .arm64 ? "SHA256SUMS" : "SHA256SUMS-x64" }
    /// 2.14.2: what the zip holds (RigAppList)
    var listName: String { "Worship-Rig-\(rawValue).files.gz" }
    /// Mach-O CPU_TYPE_ARM64 / CPU_TYPE_X86_64
    var cpuType: UInt32 { self == .arm64 ? 0x0100_000C : 0x0100_0007 }

    /// The Intel build on an Apple Silicon Mac (Rosetta) is offered the arm64 one.
    static func pick(builtForARM: Bool, translated: Bool) -> RigUpdateArch { builtForARM || translated ? .arm64 : .x64 }

    static let current: RigUpdateArch = {
        #if arch(arm64)
        return pick(builtForARM: true, translated: false)
        #else
        var on: Int32 = 0
        var size = MemoryLayout<Int32>.size
        let known = sysctlbyname("sysctl.proc_translated", &on, &size, nil, 0) == 0 // absent on an Intel Mac
        return pick(builtForARM: false, translated: known && on == 1)
        #endif
    }()
}

// MARK: the release

struct RigUpdateRelease: Equatable {
    let version: String
    let tag: String
    let zipURL: URL
    let sumsURL: URL
    /// The API's `digest` of the zip ("sha256:<hex>"), lowercased hex, when the feed has one.
    let zipDigest: String?
    let zipSize: Int?
    let arch: RigUpdateArch
    /// 2.14.2: the list of what is in the zip, and the API's digest of it; nil: a release without one (before 2.14.2).
    var listURL: URL? = nil
    var listDigest: String? = nil

    static let defaultDownloadBase = "https://github.com/ryanmye/worship-rig/releases/download"
    /// A tag goes into a URL path: plain characters only.
    private static let tagPattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"^v?\d{1,6}\.\d{1,6}\.\d{1,6}(-[0-9A-Za-z.]{1,40})?$"#)
    /// The most releases looked at (70-update.js MAX_RELEASES).
    static let maxReleases = 100

    enum Failure: String, Error {
        case badResponse = "bad-response"
        case noRelease = "no-release"
        case noAsset = "no-asset"
    }

    static func safeTag(_ t: String) -> Bool {
        guard let re = tagPattern else { return false }
        return re.firstMatch(in: t, range: NSRange(location: 0, length: (t as NSString).length)) != nil
    }

    /// 70-update.js pickRelease for the installer: the newest non-draft, non-prerelease release of the running
    /// major in a release list (or one release object), which must be newer than `current` and carry both
    /// the zip and checksum file of `arch`. The download URLs are `<base>/<tag>/<name>`, built here. An
    /// Intel Mac passes over a release that has no Intel files (yet): they are attached later, or not at all.
    static func pick(_ data: Data, current: String, arch: RigUpdateArch = .arm64,
                     downloadBase: String = defaultDownloadBase) -> Result<RigUpdateRelease, Failure> {
        guard let json = try? JSONSerialization.jsonObject(with: data) else { return .failure(.badResponse) }
        let list: [Any]
        if let arr = json as? [Any] {
            list = Array(arr.prefix(maxReleases))
        } else if json is [String: Any] {
            list = [json]
        } else {
            return .failure(.badResponse)
        }
        guard let cur = RigUpdateVersion.parse(current) else { return .failure(.noRelease) }
        let asset: ([String: Any], String) -> [String: Any]? = { r, name in
            (r["assets"] as? [Any] ?? []).compactMap { $0 as? [String: Any] }.first { ($0["name"] as? String) == name }
        }
        var best: [String: Any]?
        var bestTag = ""
        for case let r as [String: Any] in list {
            guard let tag = r["tag_name"] as? String, let v = RigUpdateVersion.parse(tag) else { continue }
            if (r["draft"] as? Bool) == true || (r["prerelease"] as? Bool) == true { continue }
            if v.nums[0] != cur.nums[0] { continue }
            if arch == .x64, asset(r, arch.zipName) == nil || asset(r, arch.sumsName) == nil { continue }
            if best == nil || RigUpdateVersion.compare(tag, bestTag) > 0 {
                best = r
                bestTag = tag
            }
        }
        guard let rel = best, RigUpdateVersion.compare(bestTag, current) > 0,
              let version = RigUpdateVersion.normalized(bestTag) else { return .failure(.noRelease) }
        guard safeTag(bestTag) else { return .failure(.badResponse) }
        guard let zip = asset(rel, arch.zipName), asset(rel, arch.sumsName) != nil else { return .failure(.noAsset) }
        let base = downloadBase.hasSuffix("/") ? String(downloadBase.dropLast()) : downloadBase
        guard let zipURL = URL(string: "\(base)/\(bestTag)/\(arch.zipName)"),
              let sumsURL = URL(string: "\(base)/\(bestTag)/\(arch.sumsName)") else { return .failure(.badResponse) }
        func digest(_ a: [String: Any]) -> String? {
            guard let d = a["digest"] as? String, d.lowercased().hasPrefix("sha256:") else { return nil }
            let hex = String(d.dropFirst(7)).lowercased()
            return RigUpdateSums.isHex64(hex) ? hex : nil
        }
        let size: Int? = (zip["size"] as? NSNumber)?.intValue
        let files = asset(rel, arch.listName)
        return .success(RigUpdateRelease(version: version, tag: bestTag, zipURL: zipURL, sumsURL: sumsURL,
                                         zipDigest: digest(zip), zipSize: size, arch: arch,
                                         listURL: files == nil ? nil : URL(string: "\(base)/\(bestTag)/\(arch.listName)"),
                                         listDigest: files.flatMap(digest)))
    }
}

// MARK: SHA256SUMS

enum RigUpdateSums {
    /// The most SHA256SUMS bytes read (today's file is 176 bytes).
    static let maxBytes = 64 * 1024

    static func isHex64(_ s: String) -> Bool {
        s.utf8.count == 64 && s.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
    }

    /// `shasum -a 256` output: `<64 hex>  <name>` (text mode) or `<64 hex> *<name>` (binary mode), one per line.
    /// Returns name → lowercase hex. A name listed twice with different sums maps to "" (never matches).
    static func parse(_ text: String) -> [String: String] {
        var out: [String: String] = [:]
        for raw in text.split(whereSeparator: { $0 == "\n" || $0 == "\r\n" || $0 == "\r" }) {
            let line = String(raw)
            guard line.utf8.count > 66 else { continue }
            let hex = String(line.prefix(64)).lowercased()
            guard isHex64(hex) else { continue }
            let rest = line.dropFirst(64)
            guard rest.first == " " else { continue }
            let mode = rest.dropFirst().first
            guard mode == " " || mode == "*" else { continue }
            let name = String(rest.dropFirst(2))
            guard !name.isEmpty, !name.contains("/") else { continue }
            if let seen = out[name], seen != hex {
                out[name] = ""
            } else {
                out[name] = hex
            }
        }
        return out
    }

    /// The file's SHA-256 as lowercase hex, read 1 MB at a time.
    static func sha256(of file: URL) throws -> String {
        let h = try FileHandle(forReadingFrom: file)
        defer { try? h.close() }
        var hasher = SHA256()
        while let chunk = try h.read(upToCount: 1 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// nil when `file`'s SHA-256 is the one SHA256SUMS lists for `name` (and the API's digest, when given, agrees);
    /// otherwise the reason: "not-listed", "mismatch", "digest-disagrees", "unreadable".
    static func verify(file: URL, name: String, sums: [String: String], apiDigest: String? = nil) -> String? {
        guard let want = sums[name], isHex64(want) else { return "not-listed" }
        if let d = apiDigest, d != want { return "digest-disagrees" }
        guard let got = try? sha256(of: file) else { return "unreadable" }
        return got == want ? nil : "mismatch"
    }
}

// MARK: where the app runs from

enum RigUpdateLocation {
    enum Verdict: String {
        case ok
        case translocated // Gatekeeper's App Translocation: a read-only random path
        case readOnly = "read-only" // a mounted dmg, a locked volume
        case notWritable = "not-writable" // the folder or the app belongs to someone else
        case notAnApp = "not-an-app" // not running from a .app bundle (a test binary)
    }

    static func isTranslocated(_ path: String) -> Bool { path.contains("/AppTranslocation/") }

    /// Can this copy of the app be replaced in place? The helper renames the bundle within its folder, so the folder
    /// and the bundle itself (its Contents, for deleting the old copy) must be writable by this user.
    static func check(_ app: URL) -> Verdict {
        let path = app.standardizedFileURL.path
        guard path.hasSuffix(".app") else { return .notAnApp }
        if isTranslocated(path) { return .translocated }
        let ro: Bool? = (try? app.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly
        if ro == true { return .readOnly }
        let parent = app.deletingLastPathComponent().path
        let contents = app.appendingPathComponent("Contents").path
        for p in [parent, path, contents] where access(p, W_OK) != 0 {
            return errno == EROFS ? .readOnly : .notWritable
        }
        return .ok
    }
}

// MARK: the new bundle

enum RigUpdateBundle {
    /// The one `.app` at the top of the unzipped folder (the zip is `ditto --keepParent` of "Worship Rig.app").
    static func find(in dir: URL) -> URL? {
        let items = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        let apps = items.filter { $0.hasSuffix(".app") && !$0.hasPrefix(".") }
        guard apps.count == 1 else { return nil }
        return dir.appendingPathComponent(apps[0], isDirectory: true)
    }

    /// Does this Mach-O (thin or universal) hold a slice for `arch`? `head` is the file's first bytes (4 KB is plenty).
    static func hasSlice(_ head: Data, _ arch: RigUpdateArch) -> Bool {
        let b = [UInt8](head)
        guard b.count >= 8 else { return false }
        func le32(_ o: Int) -> UInt32 {
            o + 4 <= b.count ? UInt32(b[o]) | UInt32(b[o + 1]) << 8 | UInt32(b[o + 2]) << 16 | UInt32(b[o + 3]) << 24 : 0
        }
        func be32(_ o: Int) -> UInt32 {
            o + 4 <= b.count ? UInt32(b[o]) << 24 | UInt32(b[o + 1]) << 16 | UInt32(b[o + 2]) << 8 | UInt32(b[o + 3]) : 0
        }
        if le32(0) == 0xFEED_FACF { return le32(4) == arch.cpuType } // MH_MAGIC_64, little-endian
        let fat = be32(0)
        guard fat == 0xCAFE_BABE || fat == 0xCAFE_BABF else { return false } // FAT_MAGIC / FAT_MAGIC_64
        let n = Int(be32(4))
        let size = fat == 0xCAFE_BABE ? 20 : 32
        guard n > 0, n <= 16 else { return false }
        for i in 0..<n where be32(8 + i * size) == arch.cpuType { return true }
        return false
    }

    /// `codesign --verify --deep --strict`: exit 0. Ad hoc signatures pass; a modified or unsigned bundle doesn't.
    static func codesignVerifies(_ app: URL) -> Bool {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
        p.arguments = ["--verify", "--deep", "--strict", app.path]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return false }
        p.waitUntilExit()
        return p.terminationStatus == 0
    }

    /// nil when `app` may replace the running app; otherwise the reason (a code the page turns into words):
    /// "not-an-app", "bundle-id", "not-newer", "not-the-release", "arch", "signature".
    static func validate(_ app: URL, bundleID: String, current: String, expected: String, arch: RigUpdateArch = .arm64,
                         verifySignature: (URL) -> Bool = codesignVerifies) -> String? {
        let plist = app.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let info = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any]
        else { return "not-an-app" }
        guard (info["CFBundleIdentifier"] as? String) == bundleID else { return "bundle-id" }
        let version = info["CFBundleShortVersionString"] as? String ?? ""
        guard RigUpdateVersion.parse(version) != nil, RigUpdateVersion.compare(version, current) > 0 else {
            return "not-newer"
        }
        guard RigUpdateVersion.compare(version, expected) == 0 else { return "not-the-release" }
        guard let exe = info["CFBundleExecutable"] as? String, !exe.isEmpty, !exe.contains("/"), exe != "..",
              let h = FileHandle(forReadingAtPath: app.appendingPathComponent("Contents/MacOS/\(exe)").path)
        else { return "not-an-app" }
        let head = (try? h.read(upToCount: 4096)) ?? Data()
        try? h.close()
        guard hasSlice(head, arch) else { return "arch" }
        guard verifySignature(app) else { return "signature" }
        return nil
    }
}

// MARK: quarantine

enum RigUpdateQuarantine {
    static let name = "com.apple.quarantine"

    static func has(_ url: URL) -> Bool {
        getxattr(url.path, name, nil, 0, 0, XATTR_NOFOLLOW) >= 0
    }

    /// Every path in the bundle (the root first), symlinks themselves but never what they point at.
    private static func everything(_ root: URL) -> [URL] {
        var out = [root]
        let e = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil, options: [],
                                               errorHandler: { _, _ in true })
        while let u = e?.nextObject() as? URL { out.append(u) }
        return out
    }

    /// Removes the quarantine attribute from every item; returns how many had one and the paths that kept it.
    @discardableResult
    static func strip(_ root: URL) -> (removed: Int, failed: [String]) {
        var removed = 0
        var failed: [String] = []
        for u in everything(root) where has(u) {
            if removexattr(u.path, name, XATTR_NOFOLLOW) == 0 { removed += 1 } else { failed.append(u.path) }
        }
        return (removed, failed)
    }

    static func anyLeft(_ root: URL) -> Bool { everything(root).contains { has($0) } }
}

// MARK: the swap helper

enum RigUpdateHelper {
    /// `sh <script> <pid> <app> <new app> <backup> <work dir> <result file>`. Waits (up to RIG_SWAP_WAIT seconds,
    /// default 120) for <pid> to exit; then moves <app> to <backup> (same folder: a rename), <new app> to <app>, and
    /// deletes <backup> only once the new app is in place. Any failure puts the old app back. It always ends by
    /// deleting <work dir> and opening whatever app is at <app> (RIG_SWAP_OPEN replaces /usr/bin/open in tests).
    /// One line goes to <result file>: "ok", "rolled-back <why>", "aborted <why>" or "failed <why>" (RigUpdate shows
    /// it on the next launch). Exit codes: 0 ok, 2 usage, 3 the app never quit, 4 aborted, 5 rolled back, 6 failed.
    static let script = #"""
    #!/bin/sh
    # Worship Rig update helper (RigUpdateInstall.swift, RigUpdateHelper). Written to a temporary folder and run by
    # the app as it quits: swap the app bundle, roll back on failure, relaunch.
    PATH=/usr/bin:/bin:/usr/sbin:/sbin
    export PATH
    pid=$1 app=$2 new=$3 backup=$4 work=$5 result=$6
    wait_s=${RIG_SWAP_WAIT:-120}
    opener=${RIG_SWAP_OPEN:-/usr/bin/open}
    say() { printf '%s rig-update: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
    for a in "$app" "$new" "$backup" "$work" "$result"; do
      case $a in /?*) ;; *) say "usage: every path must be absolute"; exit 2 ;; esac
    done
    case $pid in ''|*[!0-9]*) say "usage: bad pid"; exit 2 ;; esac
    case $app in *.app) ;; *) say "usage: $app is not an .app"; exit 2 ;; esac
    [ "$app" != "$backup" ] && [ "$app" != "$new" ] || { say "usage: paths must differ"; exit 2; }
    finish() {
      printf '%s\n' "$1" > "$result" 2>/dev/null
      say "$1"
      rm -rf "$work"
      if [ -d "$app/Contents" ]; then "$opener" "$app" || say "could not open $app"; fi
      exit "$2"
    }
    n=0
    while kill -0 "$pid" 2>/dev/null; do
      n=$((n + 1))
      if [ "$n" -gt $((wait_s * 5)) ]; then
        printf '%s\n' "aborted the app did not quit" > "$result" 2>/dev/null
        say "the app did not quit; nothing changed"
        rm -rf "$work"
        exit 3
      fi
      sleep 0.2
    done
    say "the app has quit; installing $new"
    [ -d "$new/Contents/MacOS" ] || finish "aborted the new app is missing" 4
    [ -d "$app/Contents" ] || finish "aborted the app to replace is missing" 4
    if [ -e "$backup" ]; then rm -rf "$backup" || finish "aborted an old backup is in the way" 4; fi
    mv "$app" "$backup" || finish "aborted could not move the old app aside" 4
    if mv "$new" "$app" && [ -d "$app/Contents/MacOS" ]; then
      rm -rf "$backup" || say "could not delete the old copy at $backup"
      finish "ok" 0
    fi
    say "the new app did not go into place; putting the old one back"
    [ -e "$app" ] && rm -rf "$app"
    if mv "$backup" "$app"; then finish "rolled-back could not move the new app into place" 5; fi
    if ditto "$backup" "$app" && rm -rf "$backup"; then finish "rolled-back could not move the new app into place" 5; fi
    finish "failed the old app is at $backup" 6
    """#

    /// The backup sits next to the app (a rename, never a copy): "<folder>/.<name>.rig-update-old".
    static func backupURL(for app: URL) -> URL {
        app.deletingLastPathComponent().appendingPathComponent(".\(app.lastPathComponent).rig-update-old",
                                                               isDirectory: true)
    }

    static func arguments(script: URL, pid: Int32, app: URL, new: URL, work: URL, result: URL) -> [String] {
        [script.path, String(pid), app.path, new.path, backupURL(for: app).path, work.path, result.path]
    }
}
// MARK: downloads (moved here from RigUpdate.swift in PLUGINS21, so the plugin installer and its unit tests share them)

/// The hosts a download may start at or be redirected to: https://github.com or an https *.githubusercontent.com host
/// (GitHub's release assets redirect to release-assets.githubusercontent.com), port 443, no user. Or, for tests only,
/// exactly one origin (`scheme://host:port`, from RIG_UPDATE_DOWNLOAD_BASE / RIG_PLUGIN_DOWNLOAD_BASE).
enum RigDownloadHosts {
    static func origin(_ c: URLComponents) -> String {
        "\(c.scheme?.lowercased() ?? "")://\(c.host?.lowercased() ?? ""):\(c.port ?? (c.scheme == "http" ? 80 : 443))"
    }

    static func allowed(_ url: URL?, testOrigin: String?) -> Bool {
        guard let url, let c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        if c.user != nil || c.password != nil { return false }
        if let t = testOrigin { return origin(c) == t }
        let host = c.host?.lowercased() ?? ""
        let port = c.port == nil || c.port == 443
        return c.scheme?.lowercased() == "https" && port && (host == "github.com"
            || (host.hasSuffix(".githubusercontent.com") && host.count > ".githubusercontent.com".count))
    }

    /// The test origin of a base URL other than `defaultBase`, or nil (production: GitHub only).
    static func testOrigin(base: String, defaultBase: String) -> String? {
        guard base != defaultBase, let c = URLComponents(string: base) else { return nil }
        return origin(c)
    }
}

/// AUTOUPDATE (2.0.2): the installer's downloads, one at a time, to a file, with progress. Redirects are followed only
/// to RigDownloadHosts. Ephemeral: no cookies, no cache. Callbacks on the main thread. PLUGINS21: the plugin
/// catalogue's packages come through here too (RigPluginPackage.fetch).
final class RigUpdateDownloader: NSObject, URLSessionDownloadDelegate {
    private let testOrigin: String?
    private let maxBytes: Int64
    private let userAgent: String
    private var dest: URL?
    private var progress: ((Int64, Int64) -> Void)?
    private var done: ((String?) -> Void)?
    private var moved: String? // nil = moved; else why not
    // PLUGSOUNDS (D96): a large download goes on after a dropped line, and the user can stop it
    private let retries: Int
    private var tried = 0
    private var stopped = false
    private var tooBig = false
    private weak var task: URLSessionDownloadTask?
    static var retryDelay: TimeInterval = 3
    private var sessionMade = false
    private lazy var session: URLSession = {
        sessionMade = true
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = 60
        conf.timeoutIntervalForResource = resource
        conf.requestCachePolicy = .reloadIgnoringLocalCacheData
        conf.urlCache = nil
        conf.httpCookieStorage = nil
        conf.httpShouldSetCookies = false
        return URLSession(configuration: conf, delegate: self, delegateQueue: nil)
    }()

    private let resource: TimeInterval

    init(base: String, maxBytes: Int64, userAgent: String = "Worship-Rig", resource: TimeInterval = 30 * 60, retries: Int = 0) {
        self.resource = resource
        self.retries = retries
        self.maxBytes = maxBytes
        self.userAgent = userAgent
        testOrigin = RigDownloadHosts.testOrigin(base: base, defaultBase: RigUpdateRelease.defaultDownloadBase)
    }

    // only a session that was made: touching the lazy one here would make a session whose delegate is this dying
    // object (a crash once it is invalidated)
    deinit { if sessionMade { session.invalidateAndCancel() } }

    func allowed(_ url: URL?) -> Bool { RigDownloadHosts.allowed(url, testOrigin: testOrigin) }

    func fetch(_ url: URL, to file: URL, progress: ((Int64, Int64) -> Void)?, done: @escaping (String?) -> Void) {
        guard allowed(url) else { return done("refused \(url.host ?? "?")") }
        dest = file
        self.progress = progress
        self.done = done
        moved = "no file"
        var req = URLRequest(url: url)
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let t = session.downloadTask(with: req)
        task = t
        t.resume()
    }

    /// PLUGSOUNDS: stop it (main thread); `done` hears "cancelled".
    func cancel() {
        stopped = true
        if let t = task { t.cancel() } else { settle("cancelled") }
    }

    private func settle(_ why: String?) {
        let d = done
        done = nil
        progress = nil
        DispatchQueue.main.async { d?(why) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(allowed(request.url) ? request : nil)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if totalBytesWritten > maxBytes || totalBytesExpectedToWrite > maxBytes {
            tooBig = true
            downloadTask.cancel()
            return
        }
        let p = progress
        DispatchQueue.main.async { p?(totalBytesWritten, max(totalBytesExpectedToWrite, 0)) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // the temporary file is gone when this returns: move it now
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            moved = "HTTP \(status)"
            return
        }
        guard let dest else { return }
        do {
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.moveItem(at: location, to: dest)
            moved = nil
        } catch {
            moved = error.localizedDescription
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let e = error as NSError?, !stopped, tried < retries, e.code != NSURLErrorCancelled {
            tried += 1
            let data = e.userInfo[NSURLSessionDownloadTaskResumeData] as? Data, url = task.originalRequest?.url
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.retryDelay * Double(tried)) { [self] in
                guard !stopped else { return settle("cancelled") }
                var t: URLSessionDownloadTask?
                if let data { t = session.downloadTask(withResumeData: data) } else if let url, allowed(url) {
                    var req = URLRequest(url: url)
                    req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
                    t = session.downloadTask(with: req)
                }
                guard let t else { return settle(e.localizedDescription) }
                self.task = t
                t.resume()
            }
            return
        }
        settle(stopped ? "cancelled" : tooBig ? "it is larger than it should be" : error.map { $0.localizedDescription } ?? moved)
    }
}
#endif
