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
// AUTOUPDATE (2.0.2): one click installs. Two more methods (the pure parts are RigUpdateInstall.swift):
//     updateInstall               → the install status (below): starts it. Swift reads the release list itself (the
//                                   fixed URL, or RIG_UPDATE_FEED), downloads that release's Worship-Rig-<arch>.zip and
//                                   SHA256SUMS, checks the SHA-256, unzips (ditto), checks the bundle (id, version,
//                                   architecture, codesign), strips quarantine, then quits through the normal quit path with
//                                   a helper (RigUpdateHelper) waiting to swap the bundles and relaunch. The page
//                                   passes nothing. 2.14.2: only what changed is downloaded, if the release has a list of its
//                                   files (RigUpdateDelta.swift); the checks stay the same
//     updateInstallStatus         → {state: idle | checking | downloading | verifying | restarting | failed,
//                                   progress?, received?, total?, version?, error?, detail?}
//   updateInfo adds install {ok, reason} (RigUpdateLocation: ok | translocated | read-only | not-writable |
//   not-an-app | unsupported) and lastInstall {result, detail} (the helper's line from the last update, once).
// Otherwise it never quits or shows a dialog.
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
    let methods: [String] = ["updateInfo", "updateSetEnabled", "updateFetch", "updateSaveCache", "updateOpen",
                             "updateInstall", "updateInstallStatus"]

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
    /// The build this Mac wants (INTEL, D93): "arm64" or "x64", as in Worship-Rig-<arch>.dmg / .zip
    static let arch: String = RigUpdateArch.current.rawValue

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
    /// PLUGINS21 (2.1): called when a check goes out (enabled, within the limits): RigHost reads the plugin catalogue
    /// then (RigPluginCatalogHost.refresh), so it follows the same toggle and the same once-a-day rule.
    var onCheck: (() -> Void)?
    private var memoryCache: String?
    private var fetching = false
    private var recent: [Date] = [] // network requests in the last hour
    private var lastAnswer: [String: Any]?
    private let redirects = RigUpdateRedirects()
    // AUTOUPDATE (2.0.2): the installer's state (see the header)
    /// false in the self-test: updateInstall refuses (the run never quits or replaces the app).
    var installsSelf = true
    private var installState: [String: Any] = ["state": "idle"]
    private var installBusy = false
    private var installWork: URL?
    private var helper: Process?
    private var downloader: RigUpdateDownloader?
    private var lastInstall: [String: Any]?
    private var lastInstallRead = false
    private var autoInstallArmed = false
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
        case "updateInstall":
            reply(startInstall(), nil)
        case "updateInstallStatus":
            reply(installState, nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    func info() -> [String: Any] {
        let cache: String? = loadCache()
        var out: [String: Any] = ["current": Self.currentVersion, "arch": Self.arch, "supported": supported,
                                  "feed": feedURL != nil]
        if let c = cache { out["cache"] = c }
        let place: String = installVerdict()
        out["install"] = ["ok": place == "ok", "reason": place]
        if let last = readLastInstall() { out["lastInstall"] = last }
        armTestAutoInstall()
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
        onCheck?() // PLUGINS21: the plugin catalogue is read with each check, under the same toggle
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

    // MARK: one-click install (AUTOUPDATE 2.0.2)

    /// The running app's bundle (what the helper replaces).
    static var appURL: URL { Bundle.main.bundleURL }
    /// The helper's one line from the last update (RigUpdateHelper), read once on the next launch.
    static var resultURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent(RigPaths.supportDirName, isDirectory: true)
            .appendingPathComponent("update-result.txt")
    }
    static var logURL: URL {
        let lib = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        return lib.appendingPathComponent("Logs/Worship Rig", isDirectory: true).appendingPathComponent("update.log")
    }
    /// The largest zip accepted (the app's size budget is 500 MB; today's zip is 80 MB).
    static let maxZip: Int64 = 1024 * 1024 * 1024
    /// How long the helper waits for this process to exit (a quit that asks about a recording can take a while).
    static let helperWaitSeconds = 600

    /// RIG_UPDATE_DOWNLOAD_BASE (tests only, gated like RIG_UPDATE_FEED): replaces
    /// https://github.com/ryanmye/worship-rig/releases/download, e.g. http://127.0.0.1:8999/download for a local
    /// fake release. Only https, or http to 127.0.0.1.
    static var downloadBase: String {
        guard feedAllowed, let s = ProcessInfo.processInfo.environment["RIG_UPDATE_DOWNLOAD_BASE"], !s.isEmpty,
              let c = URLComponents(string: s) else { return RigUpdateRelease.defaultDownloadBase }
        let ok = c.scheme == "https" || (c.scheme == "http" && c.host == "127.0.0.1")
        if !ok { NSLog("rig update: RIG_UPDATE_DOWNLOAD_BASE must be https or http://127.0.0.1; ignored") }
        return ok ? s : RigUpdateRelease.defaultDownloadBase
    }

    /// ok | translocated | read-only | not-writable | not-an-app | unsupported
    func installVerdict() -> String {
        guard supported, installsSelf else { return "unsupported" }
        return RigUpdateLocation.check(Self.appURL).rawValue
    }

    private func readLastInstall() -> [String: Any]? {
        if lastInstallRead { return lastInstall }
        lastInstallRead = true
        guard persist, installsSelf else { return nil }
        let url = Self.resultURL
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        try? FileManager.default.removeItem(at: url)
        let line = text.split(separator: "\n").first.map(String.init) ?? ""
        let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
        guard let result = parts.first, ["ok", "rolled-back", "aborted", "failed"].contains(result) else { return nil }
        lastInstall = ["result": result, "detail": parts.count > 1 ? String(parts[1].prefix(300)) : ""]
        NSLog("rig update: the last update says: %@", line)
        return lastInstall
    }

    /// RIG_UPDATE_TEST_AUTOINSTALL=1 (gated like RIG_UPDATE_FEED): the end-to-end test's stand-in for the click.
    private func armTestAutoInstall() {
        guard !autoInstallArmed, Self.feedAllowed, !RigSelfTest.requested,
              ProcessInfo.processInfo.environment["RIG_UPDATE_TEST_AUTOINSTALL"] == "1" else { return }
        autoInstallArmed = true
        NSLog("rig update: RIG_UPDATE_TEST_AUTOINSTALL: installing in 3 s")
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in _ = self?.startInstall() }
    }

    private func setInstall(_ state: String, _ extra: [String: Any] = [:]) {
        var s: [String: Any] = ["state": state]
        if let v = installState["version"], state != "idle" { s["version"] = v }
        for (k, v) in extra { s[k] = v }
        installState = s
    }

    private func failInstall(_ error: String, _ detail: String = "") {
        NSLog("rig update: install failed: %@ %@", error, detail)
        installBusy = false
        downloader = nil
        if let w = installWork { try? FileManager.default.removeItem(at: w) }
        installWork = nil
        setInstall("failed", ["error": error, "detail": detail])
    }

    func startInstall() -> [String: Any] {
        if installBusy { return installState }
        let place = installVerdict()
        guard place == "ok" else {
            setInstall("failed", ["error": "location", "detail": place])
            return installState
        }
        installBusy = true
        installState = ["state": "checking"]
        releaseList { [weak self] data, err in
            guard let self else { return }
            guard let data else { return self.failInstall("offline", err ?? "") }
            switch RigUpdateRelease.pick(data, current: Self.currentVersion, arch: .current,
                                          downloadBase: Self.downloadBase) {
            case .failure(let f): self.failInstall(f.rawValue)
            case .success(let rel): self.download(rel)
            }
        }
        return installState
    }

    /// The release list for the installer: the feed file, or one GET of the fixed URL (a click, so outside the
    /// check's floor, but counted in it).
    private func releaseList(_ done: @escaping (Data?, String?) -> Void) {
        let finish: ([String: Any]) -> Void = { answer in
            DispatchQueue.main.async {
                let status = answer["status"] as? Int ?? 0
                let body = answer["body"] as? String ?? ""
                if status == 200, !body.isEmpty { return done(Data(body.utf8), nil) }
                done(nil, status == 0 ? (answer["detail"] as? String ?? "no answer") : "HTTP \(status)")
            }
        }
        if let feed = feedURL { return readFeed(feed, finish) }
        guard let url = URL(string: Self.releasesAPI) else { return finish(["error": "bad URL"]) }
        recent.append(Date())
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("Worship-Rig/\(Self.currentVersion)", forHTTPHeaderField: "User-Agent")
        req.setValue("en", forHTTPHeaderField: "Accept-Language")
        session.dataTask(with: req) { data, response, error in
            if let error { return finish(["detail": error.localizedDescription]) }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            finish(RigUpdate.answer(status: status, data: data ?? Data(), rate: nil))
        }.resume()
    }

    private func download(_ rel: RigUpdateRelease) {
        installState = ["state": "downloading", "version": rel.version, "progress": 0]
        let work: URL
        do {
            // a folder on the app's volume, so the helper's moves are renames
            work = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                               appropriateFor: Self.appURL, create: true)
        } catch {
            return failInstall("disk", error.localizedDescription)
        }
        installWork = work
        let dl = RigUpdateDownloader(base: Self.downloadBase, maxBytes: Self.maxZip,
                                     userAgent: "Worship-Rig/\(Self.currentVersion)")
        downloader = dl
        dl.fetch(rel.sumsURL, to: work.appendingPathComponent(rel.arch.sumsName), progress: nil) {
            [weak self] err in
            guard let self, self.downloader === dl else { return }
            if let err { return self.failInstall("download", "\(rel.arch.sumsName): \(err)") }
            self.downloadParts(rel, work: work, dl)
        }
    }

    private func showProgress(_ got: Int64, _ total: Int64) {
        var s: [String: Any] = ["received": got]
        if total > 0 {
            s["total"] = total
            s["progress"] = min(1, Double(got) / Double(total))
        }
        setInstall("downloading", s)
    }

    private func downloadWhole(_ rel: RigUpdateRelease, work: URL, _ dl: RigUpdateDownloader) {
        let zip = work.appendingPathComponent(rel.arch.zipName)
        dl.fetch(rel.zipURL, to: zip, progress: { [weak self] got, total in
            guard let self, self.downloader === dl else { return }
            self.showProgress(got, total)
        }) { [weak self] err in
            guard let self, self.downloader === dl else { return }
            if let err { return self.failInstall("download", err) }
            self.verify(rel, work: work, zip: zip)
        }
    }

    /// 2.14.2 (RigUpdateDelta.swift): the new app from this one's files and the parts of the zip that are new. The list of what is in
    /// the zip hangs on the same SHA256SUMS (and the API's digests) as the zip itself. In any doubt the whole zip.
    private func downloadParts(_ rel: RigUpdateRelease, work: URL, _ dl: RigUpdateDownloader) {
        let instead = { [weak self] (why: String) in
            guard let self, self.downloader === dl else { return }
            NSLog("rig update: the whole %@: %@", rel.arch.zipName, why)
            self.setInstall("downloading", ["progress": 0])
            self.downloadWhole(rel, work: work, dl)
        }
        guard let url = rel.listURL else { return instead("this release has no list of its files") }
        let agent = "Worship-Rig/\(Self.currentVersion)", file = work.appendingPathComponent(rel.arch.listName)
        let small = RigUpdateDownloader(base: Self.downloadBase, maxBytes: Int64(RigAppList.maxBytes), userAgent: agent)
        small.fetch(url, to: file, progress: nil) { [weak self] err in
            guard let self, self.downloader === dl else { return }
            if let err { return instead("\(rel.arch.listName): \(err)") }
            DispatchQueue.global(qos: .utility).async {
                let read = Self.readList(file, rel, work: work)
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.downloader === dl else { return }
                    guard case .success(let l) = read else { return instead("its list of files can’t be used") }
                    let parts = RigAppDelta(l.list, url: rel.zipURL, installed: Self.appURL, to: Self.unzipped(work), before: l.bytes,
                                            userAgent: agent, allowed: { dl.allowed($0) })
                    parts.start(progress: { [weak self] got, total in
                        guard let self, self.downloader === dl else { return }
                        self.showProgress(got, total)
                    }) { [weak self] end in
                        guard let self, self.downloader === dl else { return }
                        switch end {
                        case .made: self.verify(rel, work: work, zip: nil, instead: instead)
                        case .whole(let why): instead(why)
                        case .cancelled: instead("cancelled")
                        }
                    }
                }
            }
        }
    }

    /// Off the main thread: the list, if it is the one SHA256SUMS and the API name, and SHA256SUMS and the API agree on the zip.
    static func readList(_ file: URL, _ rel: RigUpdateRelease, work: URL) -> Result<(list: RigAppList, bytes: Int64), RigUpdateRelease.Failure> {
        guard let text = try? Data(contentsOf: work.appendingPathComponent(rel.arch.sumsName)), text.count <= RigUpdateSums.maxBytes else {
            return .failure(.badResponse)
        }
        let sums = RigUpdateSums.parse(String(decoding: text, as: UTF8.self))
        guard let zip = sums[rel.arch.zipName], RigUpdateSums.isHex64(zip), rel.zipDigest == nil || rel.zipDigest == zip,
              RigUpdateSums.verify(file: file, name: rel.arch.listName, sums: sums, apiDigest: rel.listDigest) == nil,
              let gz = try? Data(contentsOf: file),
              let list = RigAppList.read(gz, version: rel.version, zip: rel.arch.zipName, sha: zip) else { return .failure(.badResponse) }
        return .success((list, Int64(gz.count)))
    }

    private static func unzipped(_ work: URL) -> URL { work.appendingPathComponent("unzipped", isDirectory: true) }

    /// `zip` nil: the new app is in `unzipped` already, put together (downloadParts); should it not pass, `instead`.
    private func verify(_ rel: RigUpdateRelease, work: URL, zip: URL?, instead: ((String) -> Void)? = nil) {
        setInstall("verifying")
        let bundleID = Bundle.main.bundleIdentifier ?? ""
        let current = Self.currentVersion
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result: (String, String, URL?) = zip.map {
                RigUpdate.check(rel, work: work, zip: $0, bundleID: bundleID, current: current)
            } ?? RigUpdate.accept(rel, in: RigUpdate.unzipped(work), bundleID: bundleID, current: current)
            if result.2 == nil, zip == nil { try? FileManager.default.removeItem(at: RigUpdate.unzipped(work)) }
            DispatchQueue.main.async {
                guard let self else { return }
                if result.2 == nil, let instead { return instead("what was put together didn’t pass: \(result.0) \(result.1)") }
                guard let app = result.2 else { return self.failInstall(result.0, result.1) }
                self.restart(into: app, work: work)
            }
        }
    }

    /// Off the main thread: checksum, unzip, bundle checks, quarantine. ("", "", app) or (error, detail, nil).
    static func check(_ rel: RigUpdateRelease, work: URL, zip: URL, bundleID: String,
                      current: String) -> (String, String, URL?) {
        let sumsFile = work.appendingPathComponent(rel.arch.sumsName)
        guard let sumsData = try? Data(contentsOf: sumsFile), sumsData.count <= RigUpdateSums.maxBytes else {
            return ("checksum", "\(rel.arch.sumsName) unreadable", nil)
        }
        let sums = RigUpdateSums.parse(String(decoding: sumsData, as: UTF8.self))
        if let bad = RigUpdateSums.verify(file: zip, name: rel.arch.zipName, sums: sums,
                                          apiDigest: rel.zipDigest) {
            return ("checksum", bad, nil)
        }
        let out = unzipped(work)
        let ditto = Process()
        ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", "--noqtn", zip.path, out.path]
        ditto.standardOutput = FileHandle.nullDevice
        ditto.standardError = FileHandle.nullDevice
        do { try ditto.run() } catch { return ("unzip", error.localizedDescription, nil) }
        ditto.waitUntilExit()
        try? FileManager.default.removeItem(at: zip)
        guard ditto.terminationStatus == 0 else { return ("unzip", "ditto exit \(ditto.terminationStatus)", nil) }
        return accept(rel, in: out, bundleID: bundleID, current: current)
    }

    /// Off the main thread: may the app in `out` take this one's place? However it came there.
    static func accept(_ rel: RigUpdateRelease, in out: URL, bundleID: String, current: String) -> (String, String, URL?) {
        guard let app = RigUpdateBundle.find(in: out) else { return ("bundle", "not-an-app", nil) }
        RigUpdateQuarantine.strip(app) // URLSession downloads carry none; ditto --noqtn adds none; belt and braces
        if RigUpdateQuarantine.anyLeft(app) { return ("bundle", "quarantine", nil) }
        if let bad = RigUpdateBundle.validate(app, bundleID: bundleID, current: current, expected: rel.version,
                                              arch: rel.arch) {
            return ("bundle", bad, nil)
        }
        return ("", "", app)
    }

    /// Writes the helper, starts it (it waits for this process to exit), then quits through the normal quit path
    /// (RigAppDelegate: the recording question, the last backup). A cancelled quit stops the helper.
    private func restart(into app: URL, work: URL) {
        let script = work.appendingPathComponent("rig-update.sh")
        do {
            try RigUpdateHelper.script.write(to: script, atomically: true, encoding: .utf8)
        } catch {
            return failInstall("disk", error.localizedDescription)
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = RigUpdateHelper.arguments(script: script, pid: getpid(), app: Self.appURL, new: app, work: work,
                                                result: Self.resultURL)
        p.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": NSHomeDirectory(),
                         "RIG_SWAP_WAIT": String(Self.helperWaitSeconds)]
        try? FileManager.default.createDirectory(at: Self.resultURL.deletingLastPathComponent(),
                                                 withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: Self.logURL.deletingLastPathComponent(),
                                                 withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: Self.logURL.path) {
            FileManager.default.createFile(atPath: Self.logURL.path, contents: nil)
        }
        if let log = try? FileHandle(forWritingTo: Self.logURL) {
            _ = try? log.seekToEnd()
            p.standardOutput = log
            p.standardError = log
        } else {
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
        }
        p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return failInstall("helper", error.localizedDescription) }
        helper = p
        setInstall("restarting")
        NSLog("rig update: helper %d waiting; quitting to install %@", p.processIdentifier, app.path)
        RigAppDelegate.quitCancelled = { [weak self] in self?.quitWasCancelled() }
        // a moment for the page's next poll to show "Restarting…". A run-loop timer, not a main-queue block: the quit
        // path answers .terminateLater and replies from main-queue blocks, which can't run while terminate(_:) waits
        // inside one (the e2e run hung there)
        Timer.scheduledTimer(withTimeInterval: 0.6, repeats: false) { _ in NSApp.terminate(nil) }
    }

    /// The quit was cancelled (the recording question): stop the helper, nothing changes, the page says so.
    private func quitWasCancelled() {
        RigAppDelegate.quitCancelled = nil
        if let h = helper, h.isRunning { h.terminate() }
        helper = nil
        failInstall("quit-cancelled")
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
