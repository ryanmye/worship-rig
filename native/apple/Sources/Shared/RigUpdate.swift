// The "update available" check in the Mac app (lane N9, NATIVE-GAPS row 1d; CONTRACT_CHANGES "N9: update check
// (native shell)"). macOS only: the iPad app is installed from Xcode and has nothing to download. UNBUILT on Linux
// (compiled only by CI mac-check).
//
//   Settings › About → rig.checkForUpdate / setUpdateCheck … (app/js/native-shell/70-update.js: 1.x's checker, the
//   once-a-day rule, the cache, the line rule) → RigShellRouter → RigUpdate:
//     updateInfo                  → {current, arch, supported, feed, cache?, launchDelayMs?}
//     updateFetch                 → {status, body, rateRemaining?} | {error}: one GET of the fixed `releasesAPI` URL
//                                   (URLSession, ephemeral, 15 s), or of RIG_UPDATE_FEED (a file URL) for tests. The
//                                   page chooses nothing: it can't make the shell fetch another URL
//     updateSaveCache {cache}     → {ok} | {error}: the page's cache (JSON text) in UserDefaults `RigUpdateCheck`
//                                   (1.x keeps it in rig-shell.json, outside the page's storage, like this)
//     updateOpen {url}            → {ok, url} | {error}: opens the URL in the browser only when `safeOpenUrl` (the
//                                   Swift copy of update-check.js's) accepts it: this repo's release pages and
//                                   downloads on https://github.com, nothing else
// Never installs, quits or shows a dialog (1.x: the builds are ad-hoc signed, so nothing could install them anyway).
// `supported` follows 1.x's updateSupported(): a feed set → on; the self-test without a feed, RIG_UPDATE_CHECK=0 or a
// Debug build (1.x: running from source) → off, and then updateFetch never touches the network.
// The self-test sets persist = false (the cache stays in memory) and opensBrowser = false (updateOpen records the URL
// in `opened`), and points feedURL at a file it wrote (RigSelfTest.swift step `update`).
// Everything runs on the main thread (the router, the reply); the request completes on URLSession's queue and the
// feed file is read on a utility queue, then both hop back to main, as RigFiles does with its writes.
#if os(macOS)
import AppKit
import Foundation

final class RigUpdate: RigShellFeature {
    let methods: [String] = ["updateInfo", "updateFetch", "updateSaveCache", "updateOpen"]

    static let repo = "ryanmye/worship-rig"
    /// 70-update.js LATEST_API: the release list. Not /releases/latest, which can be a 1.x release (D44's 1.1.2 after
    /// 2.0): the page picks the newest release of the running major from the list.
    static let releasesAPI = "https://api.github.com/repos/ryanmye/worship-rig/releases?per_page=20"
    static let githubOrigin = "https://github.com"
    static let releasesPath = "/ryanmye/worship-rig/releases"
    static let releasesPage = "https://github.com/ryanmye/worship-rig/releases"
    /// update-check.js FETCH_TIMEOUT_MS
    static let timeout: TimeInterval = 15
    /// A larger answer is treated as unreadable (20 releases with long notes are a few hundred KB).
    static let maxBody = 4 * 1024 * 1024
    /// The page's cache is ~300 bytes of JSON; anything near this is not one.
    static let maxCache = 16 * 1024
    static let cacheKey = "RigUpdateCheck"
    /// The app is built arm64 only (package-release.sh, release-native.yml): the asset is Worship-Rig-arm64.*
    static let arch = "arm64"

    /// false in the self-test: the cache lives in memory (Ryan's Mac shares the bundle id's defaults).
    var persist = true
    /// false in the self-test: updateOpen records the URL in `opened` instead of opening the browser.
    var opensBrowser = true
    /// RIG_UPDATE_FEED (a file URL or an absolute path): read instead of the GitHub API. The self-test sets its own.
    var feedURL: URL? = RigUpdate.envFeed()
    /// The page's launch-check delay (1.x's RIG_UPDATE_DELAY_MS); nil = the page's 20 s. The self-test sets 10 minutes,
    /// so no automatic check races its Check now.
    var launchDelayMs: Int? = RigUpdate.envLaunchDelayMs()
    /// What updateOpen would have opened with opensBrowser false (the self-test reads it).
    private(set) var opened: [String] = []
    /// updateFetch calls that went out (the network or the feed); the self-test's `update-off` reads it.
    private(set) var fetchCount = 0
    private var memoryCache: String?
    private var fetching = false
    private lazy var session: URLSession = {
        // no cookies, no cache, nothing on disk (1.x: its own in-memory session partition, { cache: false })
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = RigUpdate.timeout
        conf.timeoutIntervalForResource = RigUpdate.timeout
        conf.requestCachePolicy = .reloadIgnoringLocalCacheData
        conf.urlCache = nil
        conf.httpCookieStorage = nil
        conf.httpShouldSetCookies = false
        return URLSession(configuration: conf)
    }()

    static func envFeed() -> URL? {
        guard let s = ProcessInfo.processInfo.environment["RIG_UPDATE_FEED"], !s.isEmpty else { return nil }
        if s.hasPrefix("/") { return URL(fileURLWithPath: s) }
        guard let u = URL(string: s), u.isFileURL else {
            NSLog("rig update: RIG_UPDATE_FEED must be a file URL or an absolute path; ignored")
            return nil
        }
        return u
    }

    /// RIG_UPDATE_DELAY_MS (1.x's launch-check delay override), when it is a whole number >= 0.
    static func envLaunchDelayMs() -> Int? {
        guard let s = ProcessInfo.processInfo.environment["RIG_UPDATE_DELAY_MS"], let n = Int(s), n >= 0 else {
            return nil
        }
        return n
    }

    static var currentVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "?"
    }

    /// 1.x updateSupported(): the installed app only, or a test's fake feed.
    var supported: Bool {
        if feedURL != nil { return true }
        if ProcessInfo.processInfo.environment["RIG_UPDATE_CHECK"] == "0" { return false }
        if RigSelfTest.requested { return false }
        #if DEBUG
        return false
        #else
        return true
        #endif
    }

    // MARK: JS -> Swift

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "updateInfo":
            reply(info(), nil)
        case "updateFetch":
            fetch(reply)
        case "updateSaveCache":
            reply(saveCache(body["cache"]), nil)
        case "updateOpen":
            reply(openURL(body["url"]), nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    func info() -> [String: Any] {
        var out: [String: Any] = ["current": Self.currentVersion, "arch": Self.arch, "supported": supported,
                                  "feed": feedURL != nil]
        if let c = loadCache() { out["cache"] = c }
        if let d = launchDelayMs { out["launchDelayMs"] = d }
        return out
    }

    // MARK: cache

    /// A fake feed's answers never reach the real cache (a test's "2.0.9 is available" would otherwise stay up to a
    /// day after the test), so with a feed the cache is in memory, as in the self-test.
    private var usesDefaults: Bool { persist && feedURL == nil }

    private func loadCache() -> String? {
        usesDefaults ? UserDefaults.standard.string(forKey: Self.cacheKey) : memoryCache
    }

    func saveCache(_ raw: Any?) -> [String: Any] {
        guard let text = raw as? String else { return ["error": "expected the cache as JSON text"] }
        guard text.utf8.count <= Self.maxCache else { return ["error": "cache too large"] }
        let parsed: Any? = try? JSONSerialization.jsonObject(with: Data(text.utf8))
        guard parsed is [String: Any] else { return ["error": "the cache is not a JSON object"] }
        if usesDefaults {
            UserDefaults.standard.set(text, forKey: Self.cacheKey)
        } else {
            memoryCache = text
        }
        return ["ok": true]
    }

    /// The cached `latest` (the self-test checks the page saved its result).
    func cachedLatest() -> String? {
        guard let text = loadCache() else { return nil }
        let parsed: Any? = try? JSONSerialization.jsonObject(with: Data(text.utf8))
        let obj: [String: Any]? = parsed as? [String: Any]
        return obj?["latest"] as? String
    }

    // MARK: the request

    private func fetch(_ reply: @escaping (Any?, String?) -> Void) {
        guard supported else { return reply(["error": "unsupported"], nil) }
        guard !fetching else { return reply(["error": "busy"], nil) }
        fetching = true
        fetchCount += 1
        let done: ([String: Any]) -> Void = { [weak self] answer in
            DispatchQueue.main.async {
                self?.fetching = false
                reply(answer, nil)
            }
        }
        if let feed = feedURL { return readFeed(feed, done) }
        guard let url = URL(string: Self.releasesAPI) else { return done(["error": "bad URL"]) }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        req.httpMethod = "GET"
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("Worship-Rig/\(Self.currentVersion)", forHTTPHeaderField: "User-Agent")
        let task = session.dataTask(with: req) { data, response, error in
            if let error {
                return done(["error": "offline", "detail": error.localizedDescription])
            }
            guard let http = response as? HTTPURLResponse else { return done(["error": "offline"]) }
            let rate: String? = http.value(forHTTPHeaderField: "X-RateLimit-Remaining")
            done(RigUpdate.answer(status: http.statusCode, data: data ?? Data(), rate: rate))
        }
        task.resume()
    }

    /// RIG_UPDATE_FEED / the self-test's file: 200 with its text, or 404 when it can't be read (1.x: a 404 is
    /// "no release yet").
    private func readFeed(_ feed: URL, _ done: @escaping ([String: Any]) -> Void) {
        DispatchQueue.global(qos: .utility).async {
            guard feed.isFileURL else { return done(["error": "the feed is not a file URL"]) }
            guard let data = try? Data(contentsOf: feed) else {
                return done(RigUpdate.answer(status: 404, data: Data(), rate: nil))
            }
            done(RigUpdate.answer(status: 200, data: data, rate: nil))
        }
    }

    /// What the page's fetch adapter reads. A body over maxBody goes as "" (the page then says bad-response).
    static func answer(status: Int, data: Data, rate: String?) -> [String: Any] {
        let text: String = data.count <= maxBody ? String(decoding: data, as: UTF8.self) : ""
        var out: [String: Any] = ["status": status, "body": text]
        if let rate { out["rateRemaining"] = rate }
        return out
    }

    // MARK: opening

    func openURL(_ raw: Any?) -> [String: Any] {
        guard let s = raw as? String, let safe = Self.safeOpenUrl(s), let url = URL(string: safe) else {
            return ["error": "refused: only this app's GitHub release pages and downloads are opened"]
        }
        if !opensBrowser {
            opened.append(safe)
            return ["ok": true, "url": safe, "opened": false]
        }
        let ok: Bool = NSWorkspace.shared.open(url)
        if !ok { return ["error": "the browser did not open"] }
        return ["ok": true, "url": safe]
    }

    /// update-check.js safeOpenUrl (v11-review-fixes R-5), re-applied here so the page alone can't open anything
    /// else. The page sends its normalised `href`, which is ASCII, so this is stricter on raw input: only RFC 3986's
    /// path characters (unreserved, sub-delims without ', ':', '@', '%', '/'), so no query or fragment, and nothing
    /// URLComponents could refuse (1.x lets | ^ [ ] through; no GitHub release URL has them). Then: the exact
    /// prefix https://github.com/ryanmye/worship-rig/releases, then nothing or "/…"; every path segment,
    /// percent-decoded, is a plain name (not . or .., no / \ or control character); URLComponents agrees (https,
    /// host github.com, no port, user, password, query or fragment). The self-test checks it against the page's copy
    /// on a list of vectors (`update-urls`).
    static func safeOpenUrl(_ u: String) -> String? {
        guard !u.isEmpty, u.utf16.count <= 2048 else { return nil }
        for c in u.unicodeScalars where !allowedInURL(c) { return nil }
        let prefix: String = githubOrigin + releasesPath
        guard u.hasPrefix(prefix) else { return nil }
        let rest: Substring = u.dropFirst(prefix.count) // all ASCII: characters are bytes here
        guard rest.isEmpty || rest.hasPrefix("/") else { return nil }
        let path: String = String(u.dropFirst(githubOrigin.count))
        let segments = path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
        for seg in segments {
            guard let decoded = String(seg).removingPercentEncoding else { return nil }
            if decoded == "." || decoded == ".." { return nil }
            for c in decoded.unicodeScalars where isSegmentBreaker(c) { return nil }
        }
        guard let comps = URLComponents(string: u) else { return nil }
        let schemeOK: Bool = comps.scheme == "https"
        let hostOK: Bool = comps.host == "github.com"
        let noAuthority: Bool = comps.port == nil && comps.user == nil && comps.password == nil
        let noTail: Bool = comps.query == nil && comps.fragment == nil
        guard schemeOK, hostOK, noAuthority, noTail else { return nil }
        return u
    }

    /// RFC 3986 pchar and "/", without "'" (1.x refuses it); letters and digits are checked separately.
    private static let pathPunctuation: Set<Unicode.Scalar> = ["-", ".", "_", "~", "!", "$", "&", "(", ")", "*", "+",
                                                               ",", ";", "=", ":", "@", "%", "/"]

    private static func allowedInURL(_ c: Unicode.Scalar) -> Bool {
        let v: UInt32 = c.value
        let lower: Bool = v >= 0x61 && v <= 0x7a
        let upper: Bool = v >= 0x41 && v <= 0x5a
        let digit: Bool = v >= 0x30 && v <= 0x39
        if lower || upper || digit { return true }
        return pathPunctuation.contains(c)
    }

    private static func isSegmentBreaker(_ c: Unicode.Scalar) -> Bool {
        if c == "/" || c == "\\" { return true }
        return c.value < 0x20 || c.value == 0x7f
    }
}
#endif
