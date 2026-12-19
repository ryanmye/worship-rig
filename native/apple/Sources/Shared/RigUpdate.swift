// The "update available" check in the Mac app (lane N9, NATIVE-GAPS row 1d; CONTRACT_CHANGES "N9: update check
// (native shell)"). macOS only: the iPad app is installed from Xcode and has nothing to download. UNBUILT on Linux
// (compiled only by CI mac-check).
//
//   Settings › About → rig.checkForUpdate / setUpdateCheck … (app/js/native-shell/70-update.js: 1.x's checker, the
//   once-a-day rule, the cache, the line rule) → RigShellRouter (main frame of rig://app only, N8) → RigUpdate:
//     updateInfo                  → {current, arch, supported, feed, cache?, launchDelayMs?}
//     updateSetEnabled {on}       → {ok, enabled}: Settings › Mac › Updates (settings.updateCheck, mirrored by the
//                                   page). Off until the page says on: Swift refuses updateFetch while off
//     updateFetch                 → {status, body, rateRemaining?} | {error}: one GET of the fixed `releasesAPI` URL
//                                   (URLSession, ephemeral, 15 s, no redirect off api.github.com), or a read of
//                                   RIG_UPDATE_FEED (a regular file) for tests. The page passes no URL. At most one
//                                   network request a minute and 10 an hour whatever the page does: inside those
//                                   limits the last answer is given again (n9-skeptic N3)
//     updateSaveCache {cache}     → {ok} | {error}: the page's cache (JSON text) in UserDefaults `RigUpdateCheck`
//                                   (1.x keeps it in rig-shell.json, outside the page's storage, like this)
//     updateOpen {url}            → {ok, url} | {error}: opens the URL in the browser only when `safeOpenUrl` (the
//                                   Swift copy of update-check.js's) accepts it: this repo's release pages and
//                                   downloads on https://github.com
// That allowlist guards the feed → open path (a feed's URLs reach the browser only through it). It is defence in
// depth, not a boundary against page script: a main-frame navigation or window.open to http(s) goes to the browser
// through RigNavigation / RigExternal unfiltered (n9-skeptic N2).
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
    let methods: [String] = ["updateInfo", "updateSetEnabled", "updateFetch", "updateSaveCache", "updateOpen"]

    static let repo = "ryanmye/worship-rig"
    /// 70-update.js LATEST_API: the release list. Not /releases/latest, which can be a 1.x release (D44's 1.1.2 after
    /// 2.0): the page picks the newest release of the running major from the list.
    static let releasesAPI = "https://api.github.com/repos/ryanmye/worship-rig/releases?per_page=20"
    static let apiHost = "api.github.com"
    static let githubOrigin = "https://github.com"
    static let releasesPath = "/ryanmye/worship-rig/releases"
    static let releasesPage = "https://github.com/ryanmye/worship-rig/releases"
    /// update-check.js FETCH_TIMEOUT_MS. The page waits 20 s (70-update.js GIVE_UP_MS), so Swift's own answer decides
    /// and a Check now never meets a request still running (n9-skeptic N6).
    static let timeout: TimeInterval = 15
    /// A larger answer is treated as unreadable (20 releases with long notes are a few hundred KB).
    static let maxBody = 4 * 1024 * 1024
    /// RIG_UPDATE_FEED: at most this, a regular file (n9-skeptic N5: never /dev/zero or a FIFO).
    static let maxFeed = 1024 * 1024
    /// The page's cache is ~300 bytes of JSON; anything near this is not one.
    static let maxCache = 16 * 1024
    static let cacheKey = "RigUpdateCheck"
    /// A Release build honours RIG_UPDATE_FEED only with this default set (or in the self-test): MAC_CHECK item 25.
    static let feedAllowedKey = "RigUpdateFeedAllowed"
    /// n9-skeptic N3: network requests at most this often, and at most `maxPerHour` an hour, whatever the page asks.
    static let minInterval: TimeInterval = 60
    static let maxPerHour = 10
    /// n9-skeptic N8: the first launch on a Mac (no cache yet) holds its check this long, so the 1.x library import
    /// offered at first launch (RigLibrary, whose D11 device block can carry updateCheck: false) lands first.
    static let firstLaunchDelayMs = 5 * 60 * 1000
    /// The app is built arm64 only (package-release.sh, release-native.yml): the asset is Worship-Rig-arm64.*
    static let arch = "arm64"

    /// false in the self-test: the cache lives in memory (Ryan's Mac shares the bundle id's defaults).
    var persist = true
    /// false in the self-test: updateOpen records the URL in `opened` instead of opening the browser.
    var opensBrowser = true
    /// RIG_UPDATE_FEED (a file URL or an absolute path): read instead of the GitHub API. The self-test sets its own.
    var feedURL: URL? = RigUpdate.envFeed()
    /// The page's launch-check delay (1.x's RIG_UPDATE_DELAY_MS); nil = the page's 20 s (5 minutes on a first
    /// launch). The self-test sets 10 minutes, so no automatic check races its Check now.
    var launchDelayMs: Int? = RigUpdate.envLaunchDelayMs()
    /// Settings › Mac › Updates as the page last mirrored it. false until it does (fail-safe: no request).
    private(set) var enabled = false
    /// What updateOpen would have opened with opensBrowser false (the self-test reads it).
    private(set) var opened: [String] = []
    /// updateFetch calls that went out (the network or the feed); the self-test's `update-off` reads it.
    private(set) var fetchCount = 0
    private var memoryCache: String?
    private var fetching = false
    private var recent: [Date] = [] // network requests in the last hour
    private var lastAnswer: [String: Any]?
    private let redirects = RigUpdateRedirects()
    private lazy var session: URLSession = {
        // no cookies, no cache, nothing on disk (1.x: its own in-memory session partition, { cache: false })
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = RigUpdate.timeout
        conf.timeoutIntervalForResource = RigUpdate.timeout
        conf.requestCachePolicy = .reloadIgnoringLocalCacheData
        conf.urlCache = nil
        conf.httpCookieStorage = nil
        conf.httpShouldSetCookies = false
        return URLSession(configuration: conf, delegate: self.redirects, delegateQueue: nil)
    }()

    /// RIG_UPDATE_FEED honoured? Always in a Debug build; in a Release build only in the self-test or with
    /// `defaults write com.ryanmye.worshiprig.native RigUpdateFeedAllowed -bool true` (n9-skeptic N5).
    static var feedAllowed: Bool {
        #if DEBUG
        return true
        #else
        if RigSelfTest.requested { return true }
        return UserDefaults.standard.bool(forKey: feedAllowedKey)
        #endif
    }

    static func envFeed() -> URL? {
        guard let s = ProcessInfo.processInfo.environment["RIG_UPDATE_FEED"], !s.isEmpty else { return nil }
        guard feedAllowed else {
            NSLog("rig update: RIG_UPDATE_FEED ignored: a Release build reads it only with the %@ default set",
                  feedAllowedKey)
            return nil
        }
        var url: URL?
        if s.hasPrefix("/") {
            url = URL(fileURLWithPath: s)
        } else if let u = URL(string: s), u.isFileURL {
            url = u
        }
        guard let feed = url else {
            NSLog("rig update: RIG_UPDATE_FEED must be a file URL or an absolute path; ignored")
            return nil
        }
        NSLog("rig update: reading the test feed %@ instead of GitHub (RIG_UPDATE_FEED)", feed.path)
        return feed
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
        case "updateSetEnabled":
            reply(setEnabled(body["on"]), nil)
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
        let cache: String? = loadCache()
        var out: [String: Any] = ["current": Self.currentVersion, "arch": Self.arch, "supported": supported,
                                  "feed": feedURL != nil]
        if let c = cache { out["cache"] = c }
        if let d = launchDelayMs {
            out["launchDelayMs"] = d
        } else if cache == nil {
            out["launchDelayMs"] = Self.firstLaunchDelayMs
        }
        return out
    }

    /// A JS boolean arrives as an NSNumber that `as? Bool` also accepts for 0 / 1; the page sends only booleans
    /// (70-update.js checks before posting).
    func setEnabled(_ raw: Any?) -> [String: Any] {
        guard let on = raw as? Bool else { return ["error": "expected a boolean"] }
        enabled = on
        return ["ok": true, "enabled": on]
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

    /// n9-skeptic N3: false when a network request now would break the floor or the hourly cap.
    private func networkAllowed(_ now: Date) -> Bool {
        recent = recent.filter { now.timeIntervalSince($0) < 3600 }
        if let last = recent.last, now.timeIntervalSince(last) < Self.minInterval { return false }
        return recent.count < Self.maxPerHour
    }

    private func fetch(_ reply: @escaping (Any?, String?) -> Void) {
        guard supported else { return reply(["error": "unsupported"], nil) }
        guard enabled else { return reply(["error": "off"], nil) } // Ryan: off = no request
        guard !fetching else { return reply(["error": "a check is already running"], nil) }
        let now = Date()
        if feedURL == nil, !networkAllowed(now) {
            // inside the limits: the last answer again, no request (the page reads it as it did the first time)
            return reply(lastAnswer ?? ["error": "too soon"], nil)
        }
        fetching = true
        fetchCount += 1
        let done: ([String: Any]) -> Void = { [weak self] answer in
            DispatchQueue.main.async {
                self?.fetching = false
                self?.lastAnswer = answer
                reply(answer, nil)
            }
        }
        if let feed = feedURL { return readFeed(feed, done) }
        recent.append(now)
        guard let url = URL(string: Self.releasesAPI) else { return done(["error": "bad URL"]) }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        req.httpMethod = "GET"
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("Worship-Rig/\(Self.currentVersion)", forHTTPHeaderField: "User-Agent")
        req.setValue("en", forHTTPHeaderField: "Accept-Language") // n9-skeptic N9: not the user's locale list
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

    /// RIG_UPDATE_FEED / the self-test's file: 200 with its text, or 404 when it isn't a regular file of at most
    /// `maxFeed` bytes or can't be read (1.x: a 404 is "no release yet"). Stat first (n9-skeptic N5).
    private func readFeed(_ feed: URL, _ done: @escaping ([String: Any]) -> Void) {
        DispatchQueue.global(qos: .utility).async {
            guard feed.isFileURL else { return done(["error": "the feed is not a file URL"]) }
            let attrs: [FileAttributeKey: Any]? = try? FileManager.default.attributesOfItem(atPath: feed.path)
            let type: FileAttributeType? = attrs?[.type] as? FileAttributeType
            let size: Int = (attrs?[.size] as? NSNumber)?.intValue ?? -1
            let regular: Bool = type == FileAttributeType.typeRegular
            guard regular, size >= 0, size <= RigUpdate.maxFeed else {
                return done(RigUpdate.answer(status: 404, data: Data(), rate: nil))
            }
            guard let data = try? Data(contentsOf: feed), data.count <= RigUpdate.maxFeed else {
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
        guard let s = raw as? String, let safe = Self.safeOpenUrl(s) else {
            return ["error": "refused: only this app's GitHub release pages and downloads are opened"]
        }
        if !opensBrowser {
            opened.append(safe)
            return ["ok": true, "url": safe, "opened": false]
        }
        guard let url = URL(string: safe) else { return ["error": "not a URL"] }
        let ok: Bool = NSWorkspace.shared.open(url)
        if !ok { return ["error": "the browser did not open"] }
        return ["ok": true, "url": safe]
    }

    /// update-check.js safeOpenUrl (v11-review-fixes R-5), re-applied here for the feed → open path (see the header).
    /// The page sends its normalised `href`, which is ASCII, so this is stricter on raw input: only RFC 3986's path
    /// characters (unreserved, sub-delims without ', ':', '@', '%', '/'). So no query or fragment, not even an empty
    /// one (the page's copy and 1.x's accept a bare `?` or `#`), and no | ^ [ ] (1.x lets them through; no GitHub
    /// release URL has them): every disagreement is a refusal here (n9-skeptic N4). Then: the exact prefix
    /// https://github.com/ryanmye/worship-rig/releases, then nothing or "/…"; every path segment, percent-decoded,
    /// is valid UTF-8 and a plain name (not . or .., no / \ | ^ [ ] or control character; the four also refused
    /// once percent-decoded, see plainSegment). The prefix and the character set fix the scheme, host, port, user
    /// and query by construction, and the decoding is done here, byte by byte, so nothing depends on Foundation's URL
    /// parsing or `removingPercentEncoding`. The self-test checks it against the page's copy on a list of vectors,
    /// and on its own page-independent vectors (`update-urls`).
    static func safeOpenUrl(_ u: String) -> String? {
        guard !u.isEmpty, u.utf16.count <= 2048 else { return nil }
        for c in u.unicodeScalars where !allowedInURL(c) { return nil }
        let prefix: String = githubOrigin + releasesPath
        guard u.hasPrefix(prefix) else { return nil }
        let rest: Substring = u.dropFirst(prefix.count) // all ASCII: characters are bytes here
        guard rest.isEmpty || rest.hasPrefix("/") else { return nil }
        let path: [UInt8] = Array(u.utf8.dropFirst(githubOrigin.utf8.count))
        var segments: [[UInt8]] = [[]]
        for b in path {
            if b == 0x2f {
                segments.append([])
            } else {
                segments[segments.count - 1].append(b)
            }
        }
        for seg in segments.dropFirst() where !plainSegment(seg) { return nil }
        return u
    }

    /// One raw path segment: decodes %XX (a malformed escape refuses, as decodeURIComponent throws), then requires
    /// valid UTF-8 (String(decoding:) repairs invalid bytes, so a round trip that changes them is invalid) and a
    /// plain name. `| ^ [ ]` are refused decoded too, not only raw (allowedInURL): Safari 26's WebKit percent-encodes
    /// `^` in a path (WebKit bug 289083, whatwg/url #846), so the page's href for `…/a^b` is `…/a%5Eb`, and N4's
    /// "Swift refuses | ^ [ ]" must hold whichever form the page hands over (lane UPDURL).
    static func plainSegment(_ raw: [UInt8]) -> Bool {
        var out: [UInt8] = []
        var i = 0
        while i < raw.count {
            let b: UInt8 = raw[i]
            if b != 0x25 {
                out.append(b)
                i += 1
                continue
            }
            guard i + 2 < raw.count, let hi = hexValue(raw[i + 1]), let lo = hexValue(raw[i + 2]) else { return false }
            out.append(hi << 4 | lo)
            i += 3
        }
        let text = String(decoding: out, as: UTF8.self)
        guard Array(text.utf8) == out else { return false }
        if out == [0x2e] || out == [0x2e, 0x2e] { return false }
        for b in out where b == 0x2f || b == 0x5c || b < 0x20 || b == 0x7f { return false }
        for b in out where b == 0x7c || b == 0x5e || b == 0x5b || b == 0x5d { return false } // | ^ [ ]
        return true
    }

    private static func hexValue(_ b: UInt8) -> UInt8? {
        if b >= 0x30 && b <= 0x39 { return b - 0x30 }
        if b >= 0x41 && b <= 0x46 { return b - 0x41 + 10 }
        if b >= 0x61 && b <= 0x66 { return b - 0x61 + 10 }
        return nil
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
}

/// n9-skeptic N1: a redirect is followed only to https://api.github.com (GitHub's rename redirects stay there);
/// any other target ends the request with the 30x itself, which the page reads as bad-response.
final class RigUpdateRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(Self.allowed(request.url) ? request : nil)
    }

    static func allowed(_ url: URL?) -> Bool {
        guard let url, let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        let https: Bool = comps.scheme?.lowercased() == "https"
        let host: Bool = comps.host?.lowercased() == RigUpdate.apiHost
        let noPort: Bool = comps.port == nil || comps.port == 443
        return https && host && noPort
    }
}
#endif
