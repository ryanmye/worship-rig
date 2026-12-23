// Plugin API 1.0 (PLUGINS-PROPOSAL §2.3, §3.2, §3.4, §4.3, §4.5): the host's policy for one plugin, with no WebKit in
// it. Lane PL2. Pure (Foundation only, an injected clock), so tools/plugins/unit runs every rule here on its own
// (test/unit/plugins/swift-unit.test.mjs) and RigPluginRunner only wires it to a web view and timers.
//
//   RigPluginLimits   every number of §2.3 / §3.4 / §4.5 in one place (the self-test runs with shorter times)
//   RigTokenBucket    a rate with a burst
//   RigEventWindow    "N in a minute" / "3 in 10 minutes" counters
//   RigCrashPolicy    restart after 1 s, 5 s, 30 s; 3 failures in 10 minutes → Stopped
//   RigPluginSwitch   the developer switch and safe start (§4.3, §2.3; PLUGINS21: plugins for everyone, the switch
//                     gates the developer tools and unsigned plugins)
//   RigPluginSession  one run of one plugin: the channel's frames in, what the host must do out
//
// The channel (app/js/native-plugin/channel.js, in an isolated content world the plugin's code can't reach) posts
// frames {k:'up'|'msg'|'drop'} to the `rigPlugin` handler. It rate-limits in the plugin's own WebContent process, so a
// flood never crosses IPC; this file is still the authority: every message is checked again here (size in UTF-8
// bytes, JSON, `v`, `t`, the 100/s bucket, the per-method buckets and permissions), and the channel's drop counts
// count as refusals.
#if os(macOS)
import Foundation

struct RigPluginLimits {
    // §2.3 supervision
    var helloTimeout: TimeInterval = 10
    var pingEvery: TimeInterval = 5
    var pongTimeout: TimeInterval = 15
    var stopGrace: TimeInterval = 2
    var backoff: [TimeInterval] = [1, 5, 30]
    var crashWindow: TimeInterval = 600
    var crashMax = 3
    /// After a view is released: how long its WebContent process may live on before the host kills it. A plugin
    /// stuck in a loop keeps its process (and a core) after the view goes, measured on macOS 27: see LANE.md.
    var killGrace: TimeInterval = 2
    /// An importer is dropped after this long idle (§2.3; PL3 uses it).
    var idleDrop: TimeInterval = 600
    // §3.2 / §3.4
    var maxMessageBytes = 64 * 1024
    var messageRate = 100.0
    var messageBurst = 200.0
    var actRate = 10.0
    var actBurst = 10.0
    var panicRate = 5.0
    var panicBurst = 5.0
    var heavyRate = 2.0
    var heavyBurst = 4.0
    var progressRate = 10.0
    var logRate = 20.0
    /// PL1 api.md §8.2: log `text` ≤ 2048 characters; status text and ui.notify ≤ 80 characters.
    var logMaxChars = 2048
    var statusMaxChars = 80
    var notifyEvery: TimeInterval = 10
    /// PL1 api.md §5.3: how long `settings.migrate` may take before the host falls back.
    var migrateTimeout: TimeInterval = 5
    var storageMaxBytes = 256 * 1024
    /// PL2 review S2: storage.get / .set have a bucket of their own (the spec lets a host add limits); each call is
    /// cheap now (RigPluginStore keeps the parsed store in memory), the bucket keeps it so.
    var storageRate = 10.0
    var storageBurst = 20.0
    /// PANELS (API 1.1, PANEL.md): panel.set 2 a second, burst 4; panel.update 20, burst 40; settings.set 4, burst 8.
    /// The page's input to a plugin (panel.input) is the user's, dropped past 30 a second (a slider sends 20 at most).
    var panelSetRate = 2.0
    var panelSetBurst = 4.0
    var panelUpdateRate = 20.0
    var panelUpdateBurst = 40.0
    var settingsSetRate = 4.0
    var settingsSetBurst = 8.0
    var panelInputRate = 30.0
    var panelInputBurst = 30.0
    /// PL2 review S3: requests to the plugin's own rig-plugin:// origin (its files), counted per view; past the
    /// bucket a request is answered 503 and counts toward the rate-limited suspension.
    var schemeRate = 20.0
    var schemeBurst = 100.0
    /// How long a `rig.act` may wait for the main page before it is answered `timeout`.
    var actTimeout: TimeInterval = 10
    /// Lane PL7 (api.md §12, integrations): rig.get 2 a second (as a phone); rig.subscribe a bucket of its own (the
    /// spec gives none; each one makes the main page compute the topics' values: 2 a second, burst 4, a host
    /// choice); net.ws.open / .send / .close 50 a second; net.http 1 a second (its 30 a minute, 4 at once and 15 s
    /// are the broker's, RigNetLimits).
    var getRate = 2.0
    var getBurst = 2.0
    var subscribeRate = 2.0
    var subscribeBurst = 4.0
    var wsCallRate = 50.0
    var wsCallBurst = 50.0
    var httpRate = 1.0
    var httpBurst = 1.0
    /// PLAYNOTES (API 1.1, api.md §9.5/§12): play.notes 4 calls a second, burst 8 (each carries up to 64 events
    /// scheduled up to 10 s ahead, so a plugin needs about one a second); play.start / play.stop 2 a second, burst 4.
    var playNotesRate = 4.0
    var playNotesBurst = 8.0
    var playStartRate = 2.0
    var playStartBurst = 4.0
    /// ATTACK (API 1.3): play.level
    var playLevelRate = 2.0
    var playLevelBurst = 4.0
    /// SURROUND (API 1.4): play.spots (a slow move is one call); surround.set
    var playSpotsRate = 4.0
    var playSpotsBurst = 8.0
    var surroundRate = 2.0
    var surroundBurst = 4.0
    /// SETLIST (API 1.1, SETLIST.md): setlist.set + setlist.undo share one bucket, 1 a second, burst 3 (a build is a
    /// before-the-service action; the page answers each with a toast).
    var setlistRate = 1.0
    var setlistBurst = 3.0
    /// WINDOW (API 1.2): window.send 60 a second, burst 120; window.open and window.close together 2, burst 4. The
    /// window page's messages: 60 a second, burst 120, dropped above (RigPluginWindowRelay).
    var windowSendRate = 60.0
    var windowSendBurst = 120.0
    var windowOpenRate = 2.0
    var windowOpenBurst = 4.0
    /// SOUNDS (API 1.2): sounds.play and .stop together 4 a second, burst 12 (a scene of six for another); .set 20, burst
    /// 40; .list, .import and .remove together 2, burst 6.
    var soundPlayRate = 4.0
    var soundPlayBurst = 12.0
    var soundSetRate = 20.0
    var soundSetBurst = 40.0
    var soundListRate = 2.0
    var soundListBurst = 6.0
    /// SONGMAKE (API 1.4): songs.make and .remove together 2 a second, burst 4 (as remote-ops HEAVY_OPS); songs.list,
    /// .read and instruments.find together 4, burst 16 (an export of a plugin's songs).
    var songsWriteRate = 2.0
    var songsWriteBurst = 4.0
    var songsReadRate = 4.0
    var songsReadBurst = 16.0
    /// How long after the user's own input on the plugin's panel its window.open works (SOUNDS: and, from the panel or
    /// the window, its sounds.import; SONGMAKE: its songs.make with `force`).
    var windowOpenAfterInput: TimeInterval = 2
    /// How long the window's page may take to load.
    var windowLoadTimeout: TimeInterval = 10
    /// PL3, api.md §8.1 / §12: an importer's `out.write` call may carry one chunk of at most `chunkBytes` decoded bytes
    /// (base64) on top of the 64 KiB (`limits.chunk` in welcome). 0: no message may pass 64 KiB (the runner sets it
    /// for every kind but importers). Such big messages also take their size from a bytes bucket of their own, in the
    /// channel and here, so a plugin can't push more than `bigBytesRate` bytes a second through the main thread.
    var chunkBytes = 1 << 20
    /// 8 MiB/s (review N5, was 32): measured 1.8 ms of main-thread work per 1 MiB chunk (parse and checks; the decode
    /// runs off it), about 1% of the main thread at this rate; LANE.md has the self-test's end-to-end figure.
    var bigBytesRate = Double(8 << 20)
    var bigBytesBurst = Double(8 << 20)
    /// The largest message: 64 KiB plus the base64 of one chunk.
    var bigMessageBytes: Int { chunkBytes > 0 ? maxMessageBytes + (chunkBytes + 2) / 3 * 4 : maxMessageBytes }
    // §4.5: per minute
    var misbehaviourWindow: TimeInterval = 60
    var badMax = 20
    var permissionMax = 20
    var rateLimitedMax = 100

    /// What the channel enforces in the plugin's process (handed to channel.js; the same numbers).
    var channelConfig: [String: Any] {
        ["rate": messageRate, "burst": messageBurst, "maxChars": maxMessageBytes,
         "bigChars": bigMessageBytes, "bigRate": bigBytesRate, "bigBurst": bigBytesBurst]
    }

    /// What `welcome` tells the plugin.
    var welcomeLimits: [String: Any] {
        ["messageBytes": maxMessageBytes, "messagesPerSecond": messageRate, "actPerSecond": actRate,
         "logChars": logMaxChars, "statusChars": statusMaxChars, "storageBytes": storageMaxBytes]
    }
}

/// A token bucket: `rate` tokens a second up to `burst`.
struct RigTokenBucket {
    let rate: Double
    let burst: Double
    private var tokens: Double
    private var last: TimeInterval?

    init(rate: Double, burst: Double) {
        self.rate = rate
        self.burst = max(1, burst)
        tokens = self.burst
    }

    mutating func take(_ now: TimeInterval, _ n: Double = 1) -> Bool {
        if let l = last { tokens = min(burst, tokens + max(0, now - l) * rate) }
        last = now
        if tokens >= n {
            tokens -= n
            return true
        }
        return false
    }
}

/// The scheme handler's requests (PL2 review S3), pure so the unit build tests it: at most `maxRunning` file reads at
/// a time and `maxWaiting` queued; an abort drops a waiting read unread and marks an open one, so its read is skipped
/// or its reply dropped. Only open requests are marked, so the marks never outgrow the open requests.
struct RigSchemeQueue<Key: Hashable, Job> {
    enum Admit: Equatable { case run, wait, busy }
    enum Stop: Equatable { case dropped, marked, unknown }

    let maxRunning: Int
    let maxWaiting: Int
    private(set) var running = 0
    private var waiting: [(key: Key, job: Job)] = []
    /// Started and not yet answered (or handed on).
    private(set) var open = Set<Key>()
    /// Open and aborted.
    private(set) var stopped = Set<Key>()

    init(maxRunning: Int, maxWaiting: Int) {
        self.maxRunning = max(1, maxRunning)
        self.maxWaiting = max(0, maxWaiting)
    }

    var waitingCount: Int { waiting.count }

    /// A request has started: it will be answered with `reply` or handed on with `close`.
    mutating func start(_ key: Key) { open.insert(key) }

    /// A started request needs a file read: run it now, queue it, or (past both caps) answer it busy.
    mutating func admit(_ key: Key, _ job: Job) -> Admit {
        if running < maxRunning {
            running += 1
            return .run
        }
        if waiting.count < maxWaiting {
            waiting.append((key, job))
            return .wait
        }
        return .busy
    }

    /// WebKit stopped it (an abort).
    mutating func stop(_ key: Key) -> Stop {
        if let i = waiting.firstIndex(where: { $0.key == key }) {
            waiting.remove(at: i)
            open.remove(key)
            stopped.remove(key)
            return .dropped
        }
        guard open.contains(key) else { return .unknown }
        stopped.insert(key)
        return .marked
    }

    /// Just before the read: false when it was aborted since (it is then done: never read, never answered).
    mutating func begin(_ key: Key) -> Bool {
        guard stopped.contains(key) else { return true }
        stopped.remove(key)
        open.remove(key)
        return false
    }

    /// Just before the reply: false when it was aborted (no reply may go to a stopped task). It is done either way.
    mutating func reply(_ key: Key) -> Bool {
        open.remove(key)
        return stopped.remove(key) == nil
    }

    /// Handed on (PL3's `/~f/` streams answer their own task): no longer ours.
    mutating func close(_ key: Key) {
        open.remove(key)
        stopped.remove(key)
    }

    /// A read is done: the next queued one to run (still counted as running), or nil.
    mutating func finish() -> (key: Key, job: Job)? {
        if waiting.isEmpty {
            running = max(0, running - 1)
            return nil
        }
        return waiting.removeFirst()
    }
}

/// Which own-origin requests cost a token from the scheme bucket (PL2 review round 2, S7). The first request for each
/// listed path (the page `/` and each installed file) is free: a module graph asks for every file once, all at once,
/// and an entry importing 100 modules must load. A repeat, a cache hit (a main-thread reply of up to 1 MiB) and an
/// unlisted path each take a token, so a flood still meets the bucket. `seen` holds listed paths only.
struct RigSchemeGate {
    private var bucket: RigTokenBucket
    private let listed: Set<String>
    private var seen = Set<String>()

    init(listed: Set<String>, rate: Double, burst: Double) {
        self.listed = listed
        bucket = RigTokenBucket(rate: rate, burst: burst)
    }

    /// `path`: `/` or a listed relative path; nil for anything else (404, 405, another host).
    mutating func allow(_ path: String?, now: TimeInterval) -> Bool {
        if let path, listed.contains(path), seen.insert(path).inserted { return true }
        return bucket.take(now)
    }

    /// The scheme queue's wait cap: every listed file once plus the bucket's burst, so the gate, not the queue,
    /// answers 503 (a waiting read holds no bytes, only its task and path).
    static func waitCap(files: Int, burst: Double) -> Int { files + Int(burst) }
}

/// Times of events within the last `window` seconds.
struct RigEventWindow {
    let window: TimeInterval
    private var times: [TimeInterval] = []

    init(window: TimeInterval) { self.window = window }

    /// Add `n` events at `now`; returns how many are in the window now.
    mutating func add(_ now: TimeInterval, _ n: Int = 1) -> Int {
        times.removeAll { now - $0 >= window }
        // a big count from the channel's drop report is kept as one entry per refusal up to a cap, so a burst of
        // 100 000 dropped messages costs no memory and still trips any threshold
        for _ in 0..<min(n, 10_000) { times.append(now) }
        return times.count
    }

    mutating func count(_ now: TimeInterval) -> Int {
        times.removeAll { now - $0 >= window }
        return times.count
    }
}

/// §2.3: "A crash triggers a restart after 1 s, then 5 s, then 30 s. Three crashes in 10 minutes leave the plugin
/// Stopped until the user starts it." A dropped plugin (no hello, no pong) counts as a crash (§4.5: dropped, then
/// restarted with backoff): an unresponsive plugin would otherwise restart forever.
struct RigCrashPolicy {
    enum Decision: Equatable {
        case restart(after: TimeInterval)
        case stop
    }

    let limits: RigPluginLimits
    private var window: RigEventWindow
    private(set) var total = 0

    init(limits: RigPluginLimits) {
        self.limits = limits
        window = RigEventWindow(window: limits.crashWindow)
    }

    mutating func failed(_ now: TimeInterval) -> Decision {
        total += 1
        if window.add(now) >= limits.crashMax { return .stop }
        let i = min(total - 1, limits.backoff.count - 1)
        return .restart(after: limits.backoff.isEmpty ? 1 : limits.backoff[i])
    }

    /// The user started it again: the count starts over.
    mutating func reset() {
        window = RigEventWindow(window: limits.crashWindow)
        total = 0
    }
}

/// §4.3 and §2.3. The developer switch is read once, at launch: `defaults write com.ryanmye.worshiprig.native
/// RigPluginDeveloper -bool true`, then relaunch (as RigInspectable / RigUpdateFeedAllowed). Off: RigHost makes no
/// RigPlugins at all, so nothing is listed, loaded or started. Safe start (⌥ held at launch, or RigPluginsOff):
/// listed, but nothing starts by itself.
enum RigPluginSwitch {
    static let developerKey = "RigPluginDeveloper"
    static let offKey = "RigPluginsOff"

    struct Decision: Equatable {
        /// Make RigPlugins (list, install, start on request). PLUGINS21 (2.1, D65): always, for everyone.
        let enabled: Bool
        /// Start the enabled integrations at launch (not in safe start: ⌥ held, or RigPluginsOff).
        let autoStart: Bool
        /// The developer switch (§4.3): Install from folder, Reload, the Web Inspector, and unsigned plugins run.
        /// Off: unsigned plugins are listed but never start (kept on disk, their Enabled setting kept: api.md §15).
        var developer: Bool = false
    }

    static func decide(developer: Bool, pluginsOff: Bool, optionHeld: Bool) -> Decision {
        Decision(enabled: true, autoStart: !(pluginsOff || optionHeld), developer: developer)
    }
}


/// PL1 review N8: text a plugin wrote (its manifest's name, author, description and labels; status, notify and log
/// text) as Worship Rig shows or logs it. C0 / C1 controls (newlines and tabs included: a log line can't be forged)
/// become a space, bidi controls and zero-width marks go (a name can't read backwards or hide text), runs of spaces
/// close up, and the result is at most `max` characters, with "…" when cut.
enum RigPluginText {
    static let nameMax = 64, authorMax = 100, labelMax = 200, descriptionMax = 1000

    /// Bidi controls and invisible characters (PL1 reviews N8, R2-N2): ALM, LRM / RLM, the embeddings and isolates,
    /// U+200B, U+2060-2064, U+FEFF, interlinear annotation U+FFF9-FFFB and the tag characters U+E0000-E007F.
    static func isBidiOrInvisible(_ v: UInt32) -> Bool {
        v == 0x061C || v == 0x200B || v == 0x200E || v == 0x200F || (0x202A...0x202E).contains(v)
            || (0x2060...0x2064).contains(v) || (0x2066...0x2069).contains(v) || v == 0xFEFF
            || (0xFFF9...0xFFFB).contains(v) || (0xE0000...0xE007F).contains(v)
    }

    /// C0, DEL, C1, U+2028 / U+2029.
    static func isControl(_ v: UInt32) -> Bool {
        v < 0x20 || (0x7F...0x9F).contains(v) || v == 0x2028 || v == 0x2029
    }

    /// \p{M}: a combining mark (PL1 R2-N2 allows at most 4 in a row: no "Zalgo" text that paints over the UI).
    static func isMark(_ u: Unicode.Scalar) -> Bool {
        switch u.properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark: return true
        default: return false
        }
    }

    /// Text a plugin sent (a log line, a name) made safe to show: controls become one space, bidi and invisible
    /// characters and a combining mark past the 4th in a row are dropped, at most `max` characters. ZWJ / ZWNJ stay
    /// (emoji sequences, some scripts: PL1 R2-N2 allows them).
    static func display(_ s: String, max: Int) -> String {
        var out = String.UnicodeScalarView()
        var lastSpace = true
        var marks = 0
        for u in s.unicodeScalars {
            let v = u.value
            if isBidiOrInvisible(v) { continue }
            if isMark(u) {
                marks += 1
                if marks > 4 { continue }
            } else {
                marks = 0
            }
            if isControl(v) || u == " " {
                if !lastSpace { out.append(" ") }
                lastSpace = true
            } else {
                out.append(u)
                lastSpace = false
            }
        }
        var t = String(out)
        while t.hasSuffix(" ") { t.removeLast() }
        if t.count > max { t = String(t.prefix(Swift.max(0, max - 1))) + "…" }
        return t
    }

    /// PL1 `plainText` (api.md §4.3; reviews N8 round 1, R2-N2 round 2 at 44cbddd): no control, separator, bidi or
    /// invisible character (`isControl`, `isBidiOrInvisible`), at most 4 combining marks in a row, `min`...`max`
    /// code points. A lone surrogate can't reach here: JSONSerialization refuses `"\ud800"` (the message or
    /// manifest is bad JSON). What the manifest's display fields and a status / notify text must be (else
    /// `invalid`).
    static func isPlain(_ s: String, min: Int = 0, max: Int) -> Bool {
        var n = 0
        var marks = 0
        for u in s.unicodeScalars {
            let v = u.value
            if isControl(v) || isBidiOrInvisible(v) { return false }
            marks = isMark(u) ? marks + 1 : 0
            if marks > 4 { return false }
            n += 1
        }
        return n >= min && n <= max
    }

    /// `text` with every secret value (4 characters or longer) replaced by "•••" (PL1 review N6: a secret is never
    /// logged, even when the plugin itself logs it).
    static func redact(_ text: String, _ secrets: [String]) -> String {
        var t = text
        for v in secrets where v.count >= 4 { t = t.replacingOccurrences(of: v, with: "•••") }
        // PL2 review N1: a secret split by invisible characters, ZWJ / ZWNJ or combining marks still reads as the
        // secret; when the text's skeleton holds a secret's, none of the text is shown
        let sk = skeleton(t)
        for v in secrets where v.count >= 4 {
            let k = skeleton(v)
            if k.unicodeScalars.count >= 4 && sk.contains(k) { return "••• (hidden: it holds a secret setting)" }
        }
        return t
    }

    /// `s` without what doesn't show: controls, bidi and invisible characters, ZWJ / ZWNJ, combining marks.
    static func skeleton(_ s: String) -> String {
        var out = String.UnicodeScalarView()
        for u in s.unicodeScalars where !(isControl(u.value) || isBidiOrInvisible(u.value) || isMark(u)
                                            || u.value == 0x200C || u.value == 0x200D) {
            out.append(u)
        }
        return String(out)
    }
}

/// The error codes a plugin can get: PL1 api.md §11.1, a closed list of 14 (the SDK turns any other into `failed`).
enum RigPluginError {
    static let codes: Set<String> = ["invalid", "locked", "mac-only", "rate-limited", "too-large", "failed",
                                     "no-permission", "unknown-method", "scope", "busy", "cancelled", "timeout",
                                     "api-version", "stopped",
                                     "refused", // API 1.2: window.open, sounds.import without the user's input
                                     "edited"] // API 1.4: the user has changed the plugin's song

    /// A remote-host ack error (remote-ops.js ERRORS) as the plugin gets it: the tier refusals are `no-permission`,
    /// the shared names pass, the rest (stale, need-confirm, history-full, wrong-pick) are `failed`.
    static func code(_ s: String?) -> String {
        switch s {
        case "not-trusted", "not-allowed": return "no-permission"
        case let x? where codes.contains(x): return x
        default: return "failed"
        }
    }
}

/// A later lane's method answered with an error (api.md §11.1 code and a message). Lane PL7 moved it here from
/// RigPlugins.swift so the unit build (no WebKit) can run the net broker.
struct RigPluginCallError: Error {
    let code: String
    let message: String
}

/// PL1 api.md §8.2 `stop` reasons (a plugin treats an unknown one the same way).
enum RigPluginStopReason {
    static let quit = "quit", disable = "disable", remove = "remove", reload = "reload"
    static let developerOff = "developer-off", revoked = "revoked", idle = "idle", suspended = "suspended"
    static let mismatch = "mismatch", user = "user"
    static let all: Set<String> = [quit, disable, remove, reload, developerOff, revoked, idle, suspended, mismatch,
                                   user]
}

/// A plugin's stored settings values and the settingsVersion they were stored under (PL4 writes them from the
/// settings form; RigPluginStore keeps them).
struct RigPluginSettingsRecord {
    var version: Int
    var values: [String: Any]
}

/// The settings values of a manifest's fields (PL1 api.md §5).
enum RigPluginSettings {
    /// The manifest's defaults (fields without one are absent).
    static func defaults(_ m: RigPluginManifest) -> [String: Any] {
        fit([:], m)
    }

    /// `values` checked field by field against `m.settings`: a value that fits its field is kept, one that doesn't
    /// takes the field's default (or is left out); keys the manifest doesn't have are dropped (§5.3 step 3).
    static func fit(_ values: [String: Any], _ m: RigPluginManifest) -> [String: Any] {
        var out: [String: Any] = [:]
        var defaults: [String: Any] = [:]
        for f in m.settings {
            guard let key = f["key"] as? String else { continue }
            if let d = f["default"] { defaults[key] = d }
            if let v = values[key], fits(v, f) {
                out[key] = v
            } else if let d = f["default"] {
                out[key] = d
            }
        }
        // api.md §5.1: all values together at most 16 KiB of JSON, so welcome always fits; past it, the defaults
        return jsonBytes(out) <= maxBytes ? out : defaults
    }

    static let maxBytes = 16 * 1024

    /// The settings a `settings.migrate` may not change (pl7-security-midway S4): every lan-host field, and every
    /// field a `net` entry's `$setting:` names.
    static func pinnedKeys(_ m: RigPluginManifest) -> Set<String> {
        var keys = Set(m.settings.filter { $0["type"] as? String == "lan-host" }.compactMap { $0["key"] as? String })
        for e in m.permissions["net"] as? [Any] ?? [] {
            if let h = (e as? [String: Any])?["host"] as? String, h.hasPrefix("$setting:") {
                keys.insert(String(h.dropFirst(9)))
            }
        }
        return keys
    }

    /// Two setting values (JSON scalars) are the same.
    static func same(_ a: Any?, _ b: Any?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case let (x?, y?): return (x as? NSObject)?.isEqual(y) == true
        default: return false
        }
    }

    static func jsonBytes(_ o: [String: Any]) -> Int {
        guard JSONSerialization.isValidJSONObject(o), let d = try? JSONSerialization.data(withJSONObject: o) else {
            return Int.max
        }
        return d.count
    }

    static func fits(_ v: Any, _ f: [String: Any]) -> Bool {
        let isBool = RigPluginSession.isBool(v)
        let isString = v is String && !(v is NSNumber)
        switch f["type"] as? String {
        case "text", "secret":
            // api.md §5.1 (PL1 review round 1 S4): at most 1024 characters
            return isString && ((v as? String)?.unicodeScalars.count ?? 0) <= 1024
        case "lan-host":
            return isString && RigPluginManifest.matches(v as? String ?? "", #"[A-Za-z0-9.:-]{1,253}"#)
        case "number":
            if v is NSNull { return RigPluginSession.isBool(f["off"]) && (f["off"] as? Bool) == true }
            guard !isBool, let x = (v as? NSNumber)?.doubleValue, x.isFinite else { return false }
            if let lo = (f["min"] as? NSNumber)?.doubleValue, x < lo { return false }
            if let hi = (f["max"] as? NSNumber)?.doubleValue, x > hi { return false }
            return true
        case "bool":
            return isBool
        case "choice":
            guard isString, let s = v as? String else { return false }
            return (f["choices"] as? [[String: Any]] ?? []).contains { $0["value"] as? String == s }
        case "map":
            // at most 64 names of 1-64 characters, to numbers or strings of at most 256
            guard let d = v as? [String: Any], d.count <= 64 else { return false }
            return d.allSatisfy { k, x in
                RigPluginText.isPlain(k, min: 1, max: 64)
                    && ((x is String && !(x is NSNumber) && ((x as? String)?.unicodeScalars.count ?? 0) <= 256)
                        || (!RigPluginSession.isBool(x) && ((x as? NSNumber)?.doubleValue.isFinite ?? false)))
            }
        default:
            return false
        }
    }
}

/// Lane PLCI: can a plugin page make speech on this WebKit (PL2 review S4)? RigPlugins asks once per launch, in a
/// hidden page with every sandbox switch off (RigSpeechProbe), before the first plugin starts.
///
/// WebKit 7622 and later (macOS 26 and up) drop `speechSynthesis` from a page whose SpeechSynthesisAPIEnabled switch
/// is off. WebKit 7620-7621 (macOS 15.x; the macos-15 runner has 20621.3.11.11.3) keep it in the page, but the UI
/// process refuses every speech message from such a page (WebPageProxy.messages.in: all seven Speech* messages are
/// `EnabledBy=SpeechSynthesisAPIEnabled`) and ends its process. Reading the property is enough: SpeechSynthesis's
/// constructor sends SpeechSynthesisResetState. That is what ended every plugin page on the macos-15 runner (run
/// 47089465384's webkit.log, 74 lines: "Message WebPageProxy_SpeechSynthesisResetState received by a disabled message
/// endpoint", "Received an invalid message … from the WebContent process", then reason crash), as channel.js's `up`
/// frame read `typeof speechSynthesis`. On such a
/// WebKit no plugin can make a sound through it (its page ends first), so the run may go on with the property there.
/// WebKit 7619 and earlier gate neither: speech would play, so no plugin runs ("open").
enum RigSpeechGate: String {
    /// no speechSynthesis in a hardened page
    case absent
    /// it is there, and touching it ended the page's process before the page could say it went on
    case gated
    /// it is there, and the page went on after touching it: this WebKit can't keep speech from a plugin
    case open

    /// The WebKit branches that gate the Speech* messages but keep the property (7620, 7621). Only on these can an end
    /// of the probe's process mean "gated" (PLCI review P1: on 7618 / 7619 an unrelated jetsam or crash in the probe's
    /// window would otherwise say gated, and plugins would run with speech).
    static let gatedBranches = 620...621

    /// The WebKit branch from WebKit.framework's CFBundleVersion: its first component mod 1000 (20621.3.11.11.3 on the
    /// macos-15 runner: 621; 22625.1.29.11.28 on macOS 27: 625). nil when it can't be read.
    static func branch(_ bundleVersion: String?) -> Int? {
        guard let first = bundleVersion?.split(separator: ".").first, let n = Int(first), n > 0 else { return nil }
        return n % 1000
    }

    /// The probe page's reports, in order; whether its process ended, and WebKit's reason when it said one
    /// (`_WKProcessTerminationReason`: 3 = crash, which is what an invalid IPC message reports); and the WebKit
    /// branch. nil: no verdict (the start is refused, and the next one asks again):
    ///   - it ended or timed out before it said whether the property is there, or timed out after touching it;
    ///   - it ended after 'present' on a WebKit not known to gate speech, or for a reason other than crash (P1);
    ///   - it said 'open' and then ended within the grace (P3: on a gated WebKit under load the kill can come after
    ///     the page's 1.5 s timer; caching `open` would refuse every plugin until a relaunch).
    static func verdict(said: [String], ended: Bool, reason: Int? = nil, branch: Int?) -> RigSpeechGate? {
        if said.contains("absent") { return .absent }
        if said.contains("open") { return ended ? nil : .open }
        guard said.contains("present"), ended else { return nil }
        guard let b = branch, gatedBranches.contains(b), reason == nil || reason == 3 else { return nil }
        return .gated
    }

    /// For the exit text of a plugin whose process ended while the gate is `.gated` (PLCI review P2).
    static let gatedHint = "this WebKit also ends a plugin page that reads speechSynthesis"

    static let refusal = "sandbox: this macOS can't sandbox plugins: its WebKit keeps speech synthesis on in a "
        + "plugin page"
}

/// One run of one plugin (one web view): every frame from the channel in, what the host must do out. The runner
/// makes a new session for each start, so a restarted plugin says `hello` again; the counters that outlive a run
/// (crashes, suspension) live in the runner.
///
/// Messages follow PL1's spec/messages.schema.json (copied to native/docs/plugin-api/): readers ignore fields they
/// don't know; an unknown `t` is refused and counted (§12 of api.md).
final class RigPluginSession {
    /// What the runner does next, in order.
    enum Output {
        /// Post this message to the plugin (welcome, result, ping, stop, event, a host call).
        case send([String: Any])
        /// End the run: `suspend` (rate limits, for the session) or a hard failure (sandbox, misbehaviour,
        /// hello mismatch); neither restarts. `stop`: the reason sent to the plugin first, if any.
        case end(reason: String, suspend: Bool)
        /// hello matched and welcome went out; the run is up.
        case ready
        /// settings.migrate went out: the runner calls migrateTimedOut() after limits.migrateTimeout.
        case migrating
        /// Store these settings (a migration's answer, checked): RigPluginStore.setSettings.
        case storeSettings(RigPluginSettingsRecord)
        /// Run `name` with `args` on the main page (remote-host); answer with actResult(callId:…).
        case act(callId: Any, name: String, args: [Any])
        /// A call a later lane answers (PL3 fs/out/convert, PL7 rig.get/net): `RigPlugins.extraMethods`.
        case hostCall(callId: Any, method: String, args: Any?)
        /// The plugin's answer to a host → plugin call made with `call(_:_:)` (PL3: importer.scan / .import).
        /// `method` is the call's, from the host's own record: a result doesn't name its method (PL1 round 2), and
        /// its value must be checked against that method's value schema (`value.importer.scan`: PL3, with the
        /// whole-scan caps of api.md §9.3).
        case hostResult(id: Any, method: String, ok: Bool, value: Any?, error: [String: Any]?)
        case status(state: String, text: String)
        case progress([String: Any])
        case log(level: String, text: String)
        case notify(String)
        case storageGet(callId: Any, key: String)
        /// `value` nil: delete the key (a JSON null).
        case storageSet(callId: Any, key: String, value: Any?)
        case bye
        /// A refusal, for the log and the self-test (method / type, code).
        case refused(what: String, code: String)
    }

    static let pluginTypes: Set<String> = ["hello", "call", "result", "status", "progress", "log", "pong", "bye"]
    static let statusStates: Set<String> = ["ok", "connecting", "retrying", "bad-config", "warning", "error"]
    static let logLevels: Set<String> = ["debug", "info", "warn", "error"]

    /// The plugin → host methods of API 1.0, by kind and permission (api.md §9.1). nil kind = every kind; nil
    /// permission = none needed. The host → plugin ones (settings.migrate, importer.*, action.invoke) are not here:
    /// a plugin calling them gets `unknown-method`.
    struct Method {
        let kind: RigPluginManifest.Kind?
        let permission: String?
    }

    static let methods: [String: Method] = [
        "rig.info": Method(kind: nil, permission: nil),
        "settings.get": Method(kind: nil, permission: nil),
        "storage.get": Method(kind: nil, permission: nil),
        "storage.set": Method(kind: nil, permission: nil),
        "status.set": Method(kind: nil, permission: nil),
        "ui.notify": Method(kind: nil, permission: "notify"),
        // PANELS (API 1.1): a sidebar tab (RigPluginPanel checks the items here; RigPluginPanels draws them)
        "panel.set": Method(kind: nil, permission: "panel"),
        "panel.update": Method(kind: nil, permission: "panel"),
        "settings.set": Method(kind: nil, permission: "panel"),
        "fs.list": Method(kind: .importer, permission: "read"),
        "fs.stat": Method(kind: .importer, permission: "read"),
        "fs.open": Method(kind: .importer, permission: "read"),
        "out.begin": Method(kind: .importer, permission: "write"),
        "out.write": Method(kind: .importer, permission: "write"),
        "out.mkdir": Method(kind: .importer, permission: "write"),
        "out.commit": Method(kind: .importer, permission: "write"),
        "out.abort": Method(kind: .importer, permission: "write"),
        "convert": Method(kind: .importer, permission: "convert"),
        "convert.cancel": Method(kind: .importer, permission: "convert"),
        "rig.get": Method(kind: .integration, permission: "read"),
        "rig.subscribe": Method(kind: .integration, permission: "read"),
        "rig.act": Method(kind: .integration, permission: "actions"),
        "net.ws.open": Method(kind: .integration, permission: "net"),
        "net.ws.send": Method(kind: .integration, permission: "net"),
        "net.ws.close": Method(kind: .integration, permission: "net"),
        "net.http": Method(kind: .integration, permission: "net"),
        // PLAYNOTES (API 1.1): answered by RigPluginPlay (extraMethods) after integrationGate
        "play.start": Method(kind: .integration, permission: "play"),
        "play.notes": Method(kind: .integration, permission: "play"),
        "play.stop": Method(kind: .integration, permission: "play"),
        "play.level": Method(kind: .integration, permission: "play"), // ATTACK (API 1.3)
        "play.spots": Method(kind: .integration, permission: "play"), // SURROUND (API 1.4)
        "surround.set": Method(kind: .integration, permission: nil), // for `play` or `sounds` (surroundGate)
        // AFTERGLOW (API 1.7): answered by RigPluginHearing (extraMethods) after integrationGate
        "keys.listen": Method(kind: .integration, permission: "keys"),
        // SETLIST (API 1.1): answered by RigPluginSetlist (extraMethods) after integrationGate
        "setlist.set": Method(kind: .integration, permission: "setlist"),
        "setlist.undo": Method(kind: .integration, permission: "setlist"),
        // WINDOW (API 1.2): answered by RigPluginWindows (extraMethods) after windowGate
        "window.open": Method(kind: .integration, permission: "window"),
        "window.close": Method(kind: .integration, permission: "window"),
        "window.send": Method(kind: .integration, permission: "window"),
        // SOUNDS (API 1.2): answered by RigPluginSounds (extraMethods) after soundsGate
        "sounds.list": Method(kind: .integration, permission: "sounds"),
        "sounds.play": Method(kind: .integration, permission: "sounds"),
        "sounds.set": Method(kind: .integration, permission: "sounds"),
        "sounds.stop": Method(kind: .integration, permission: "sounds"),
        "sounds.import": Method(kind: .integration, permission: "sounds"),
        "sounds.remove": Method(kind: .integration, permission: "sounds"),
        // SONGMAKE (API 1.4): answered by RigPluginSongs (extraMethods) after songsGate
        "songs.make": Method(kind: .integration, permission: "songs"),
        "songs.list": Method(kind: .integration, permission: "songs"),
        "songs.read": Method(kind: .integration, permission: "songs"),
        "songs.remove": Method(kind: .integration, permission: "songs"),
        "instruments.find": Method(kind: .integration, permission: "songs"),
        // PLUGSOUNDS (API 1.6): answered by RigPluginPacks (extraMethods) after packGate
        "soundPack.get": Method(kind: .integration, permission: nil),
    ]
    /// Answered here, in this file or by the runner (storage): PL2's own methods.
    static let builtIn: Set<String> = ["rig.info", "settings.get", "storage.get", "storage.set", "status.set",
                                       "ui.notify", "rig.act"]
    static let migrateId = "rig.migrate"
    /// What channel.js's `up` frame reports, each of which must be "undefined" (see receive); `sp` may be "present"
    /// when `speechGated`.
    static let upFeatures = ["rtc", "wt", "md", "sp"]

    let manifest: RigPluginManifest
    let limits: RigPluginLimits
    let rigVersion: String
    /// Methods a later lane answers (RigPlugins.extraMethods' names); the rest of `methods` say unknown-method.
    let extraMethods: Set<String>
    /// What the user stored (PL4), with the version it was stored under; nil: never stored (the defaults).
    let stored: RigPluginSettingsRecord?
    /// The values for `welcome` / `settings.get`: set at hello (after a migration, if one runs).
    private(set) var settings: [String: Any] {
        didSet { holdSecrets() }
    }
    /// Every secret value this session has held, and those its runner's earlier sessions held (`pastSecrets`): a
    /// secret the user replaces or clears stays redacted, since the plugin may still hold it (PL4 review S1).
    private(set) var heldSecrets: [String] = []
    /// Grants for `welcome` (PL3: the picked handles).
    let grants: [String: Any]
    /// Lane PLCI: this WebKit ends a plugin page's process when it touches speechSynthesis (RigSpeechGate.gated), so
    /// the `up` frame's sp "present" is no way to make a sound.
    let speechGated: Bool

    private(set) var helloed = false
    private(set) var welcomed = false
    private(set) var ended = false
    /// The host sent `stop` (Disable, Remove, Reload, quit): in its grace the plugin may tidy up (storage, log, `bye`)
    /// but change nothing the user sees or plays (PL2 review round 2: R2-N1 ui.notify, R2-N5 PL3's host calls).
    private(set) var stopping = false
    private(set) var sandboxChecked = false
    private var messages: RigTokenBucket
    private var act: RigTokenBucket
    private var panic: RigTokenBucket
    private var heavy: RigTokenBucket
    private var progressBucket: RigTokenBucket
    private var logBucket: RigTokenBucket
    private var storageBucket: RigTokenBucket
    /// PANELS: panel.set, panel.update, settings.set, and the page's panel.input.
    private var panelSetBucket: RigTokenBucket
    private var panelUpdateBucket: RigTokenBucket
    private var settingsSetBucket: RigTokenBucket
    private var panelInputBucket: RigTokenBucket
    /// PANELS: this run's panel (none until its first panel.set: a restarted plugin sends it again).
    private(set) var panel = RigPluginPanelModel()
    /// PL3: bytes of messages over 64 KiB (an importer's out.write chunks).
    private var bigBucket: RigTokenBucket
    /// Lane PL7: rig.get, rig.subscribe, net.ws.*, net.http (api.md §12).
    private var getBucket: RigTokenBucket
    private var subscribeBucket: RigTokenBucket
    private var wsBucket: RigTokenBucket
    private var httpBucket: RigTokenBucket
    /// PLAYNOTES: play.notes, and play.start / play.stop.
    private var playNotesBucket: RigTokenBucket
    private var playLevelBucket: RigTokenBucket
    private var playSpotsBucket: RigTokenBucket
    private var surroundBucket: RigTokenBucket
    private var playStartBucket: RigTokenBucket
    /// SETLIST: setlist.set and setlist.undo.
    private var setlistBucket: RigTokenBucket
    /// WINDOW: window.send; window.open / window.close; and the user's last input on the plugin's panel, not yet spent
    /// on a window.open.
    private var windowSendBucket: RigTokenBucket
    private var windowOpenBucket: RigTokenBucket
    private var lastUserInput: TimeInterval?
    /// SOUNDS: sounds.play / .stop; .set; .list / .import / .remove; and the last input in the plugin's own window.
    private var soundPlayBucket: RigTokenBucket
    private var soundSetBucket: RigTokenBucket
    private var soundListBucket: RigTokenBucket
    private var lastWindowInput: TimeInterval?
    /// SONGMAKE: songs.make / .remove; songs.list / .read, instruments.find.
    private var songsWriteBucket: RigTokenBucket
    private var songsReadBucket: RigTokenBucket
    private var lastNotify: TimeInterval?
    private var badWindow: RigEventWindow
    private var deniedWindow: RigEventWindow
    private var limitedWindow: RigEventWindow
    private var pingN = 0
    /// The ping sent and not answered yet: (n, when).
    private(set) var pendingPing: (n: Int, at: TimeInterval)?
    private(set) var migrating = false
    private var hostSeq = 0
    /// Host → plugin calls not answered yet (their ids, as strings).
    /// The host → plugin calls waiting for a result: id → method.
    private var hostCalls: [String: String] = [:]
    var pendingHostCalls: Int { hostCalls.count }

    /// Rig no longer waits for host call `id` (RigPluginIntegrations, when an unanswered press frees the gate,
    /// pl7-skeptic N2). Its answer, if it ever comes, is a late answer (`lateAnswer`).
    func forgetHostCall(_ id: String) {
        hostCalls.removeValue(forKey: id)
    }

    /// pl7-skeptic round 2 R2-2: a `rig.<n>` id Rig made (n ≤ hostSeq) that isn't pending is an answer that came too
    /// late (a press the gate gave up on, or a repeat), dropped quietly. A list of forgotten ids kept only the last
    /// 16, so a handler that hung and then caught up was stopped as misbehaving (20 invalid a minute).
    private func lateAnswer(_ id: String) -> Bool {
        guard hostCalls[id] == nil, id.hasPrefix("rig.") else { return false }
        let digits = id.dropFirst(4)
        guard !digits.isEmpty, digits.count <= 18, !digits.hasPrefix("0"),
              digits.allSatisfy({ $0.isASCII && $0.isNumber }), let n = Int(digits) else { return false }
        return n <= hostSeq
    }
    /// Plugin → host calls still unanswered (async: rig.act, a later lane's methods), by idKey: PL1 review round 1
    /// S3, a call that repeats one of them is `invalid`.
    private var pluginCalls = Set<String>()
    /// At most this many of them at once: a plugin can't grow the app's memory by calling and never being answered
    /// (a later lane's method that never answers, an act the page never acks: PL1 round 2's "bound it").
    static let maxPendingCalls = 256
    /// Counters for the self-test and Settings (PL4).
    private(set) var stats: [String: Int] = [:]
    private(set) var lastStatus: (state: String, text: String)?

    /// PLUGSOUNDS: its own sounds, asked as it is welcomed (RigPluginPacks.greeting).
    private let soundPack: () -> [String: Any]?

    init(manifest: RigPluginManifest, limits: RigPluginLimits, rigVersion: String, extraMethods: Set<String> = [],
         stored: RigPluginSettingsRecord? = nil, grants: [String: Any] = [:], speechGated: Bool = false,
         pastSecrets: [String] = [], soundPack: @escaping () -> [String: Any]? = { nil }) {
        self.manifest = manifest
        self.soundPack = soundPack
        self.speechGated = speechGated
        self.limits = limits
        self.rigVersion = rigVersion
        self.extraMethods = extraMethods
        self.stored = stored
        self.grants = grants
        settings = RigPluginSettings.fit(stored?.values ?? [:], manifest)
        messages = RigTokenBucket(rate: limits.messageRate, burst: limits.messageBurst)
        act = RigTokenBucket(rate: limits.actRate, burst: limits.actBurst)
        panic = RigTokenBucket(rate: limits.panicRate, burst: limits.panicBurst)
        heavy = RigTokenBucket(rate: limits.heavyRate, burst: limits.heavyBurst)
        progressBucket = RigTokenBucket(rate: limits.progressRate, burst: limits.progressRate)
        logBucket = RigTokenBucket(rate: limits.logRate, burst: limits.logRate)
        storageBucket = RigTokenBucket(rate: limits.storageRate, burst: limits.storageBurst)
        panelSetBucket = RigTokenBucket(rate: limits.panelSetRate, burst: limits.panelSetBurst)
        panelUpdateBucket = RigTokenBucket(rate: limits.panelUpdateRate, burst: limits.panelUpdateBurst)
        settingsSetBucket = RigTokenBucket(rate: limits.settingsSetRate, burst: limits.settingsSetBurst)
        panelInputBucket = RigTokenBucket(rate: limits.panelInputRate, burst: limits.panelInputBurst)
        bigBucket = RigTokenBucket(rate: limits.bigBytesRate,
                                   burst: max(limits.bigBytesBurst, Double(limits.bigMessageBytes)))
        getBucket = RigTokenBucket(rate: limits.getRate, burst: limits.getBurst)
        subscribeBucket = RigTokenBucket(rate: limits.subscribeRate, burst: limits.subscribeBurst)
        wsBucket = RigTokenBucket(rate: limits.wsCallRate, burst: limits.wsCallBurst)
        httpBucket = RigTokenBucket(rate: limits.httpRate, burst: limits.httpBurst)
        playNotesBucket = RigTokenBucket(rate: limits.playNotesRate, burst: limits.playNotesBurst)
        playLevelBucket = RigTokenBucket(rate: limits.playLevelRate, burst: limits.playLevelBurst)
        playSpotsBucket = RigTokenBucket(rate: limits.playSpotsRate, burst: limits.playSpotsBurst)
        surroundBucket = RigTokenBucket(rate: limits.surroundRate, burst: limits.surroundBurst)
        playStartBucket = RigTokenBucket(rate: limits.playStartRate, burst: limits.playStartBurst)
        setlistBucket = RigTokenBucket(rate: limits.setlistRate, burst: limits.setlistBurst)
        windowSendBucket = RigTokenBucket(rate: limits.windowSendRate, burst: limits.windowSendBurst)
        windowOpenBucket = RigTokenBucket(rate: limits.windowOpenRate, burst: limits.windowOpenBurst)
        soundPlayBucket = RigTokenBucket(rate: limits.soundPlayRate, burst: limits.soundPlayBurst)
        soundSetBucket = RigTokenBucket(rate: limits.soundSetRate, burst: limits.soundSetBurst)
        soundListBucket = RigTokenBucket(rate: limits.soundListRate, burst: limits.soundListBurst)
        songsWriteBucket = RigTokenBucket(rate: limits.songsWriteRate, burst: limits.songsWriteBurst)
        songsReadBucket = RigTokenBucket(rate: limits.songsReadRate, burst: limits.songsReadBurst)
        badWindow = RigEventWindow(window: limits.misbehaviourWindow)
        deniedWindow = RigEventWindow(window: limits.misbehaviourWindow)
        limitedWindow = RigEventWindow(window: limits.misbehaviourWindow)
        heldSecrets = pastSecrets
        holdSecrets() // didSet doesn't run in init
    }

    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }

    /// One frame from the channel (the `rigPlugin` handler's body).
    func receive(_ body: Any, now: TimeInterval) -> [Output] {
        guard !ended else { return [] }
        guard let f = body as? [String: Any], let k = f["k"] as? String else {
            return misbehaved("frame", "invalid", now)
        }
        switch k {
        case "up":
            // channel.js reports what the page world has before any plugin code runs: a feature that can reach the
            // network outside the content rule list and the CSP (WebRTC's ICE, WebTransport), capture (md) or make
            // sound with no user gesture (sp: speechSynthesis, PL2 review S4) must be off, else the run never starts
            // (fail closed; RigPluginRunner turns them off)
            sandboxChecked = true
            // (lane PLCI) channel.js reports sp as "present" or "undefined" without reading it: reading it ends the
            // page on WebKit 7620-7621 (RigSpeechGate)
            let open = Self.upFeatures.filter { k in
                let v = f[k] as? String ?? "?"
                return v != "undefined" && !(k == "sp" && v == "present" && speechGated)
            }
            if !open.isEmpty {
                ended = true
                let names = open.joined(separator: ", ")
                return [.end(reason: "sandbox: \(names) available in the plugin page", suspend: false)]
            }
            return []
        case "drop":
            // the channel's own refusals since its last report: over its bucket (rate-limited), not a string or
            // over the size (bad)
            var out: [Output] = []
            let n = max(0, (f["n"] as? NSNumber)?.intValue ?? 0)
            let b = max(0, (f["bad"] as? NSNumber)?.intValue ?? 0)
            bump("channelDropped", n)
            bump("channelBad", b)
            if n > 0 { out += limitedHit(now, n) }
            if b > 0 && !ended { out += misbehaved("channel", "invalid", now, b) }
            return out
        case "msg":
            guard sandboxChecked else {
                ended = true
                return [.end(reason: "sandbox: no channel check before the first message", suspend: false)]
            }
            return message(f["s"], now: now)
        default:
            return misbehaved("frame \(k)", "invalid", now)
        }
    }

    // MARK: messages

    private func message(_ s: Any?, now: TimeInterval) -> [Output] {
        bump("messages")
        guard let text = s as? String else { return misbehaved("message", "invalid", now) }
        let size = text.utf8.count
        // PL3 (api.md §8.1): only an importer's out.write call may pass 64 KiB, by the base64 of one chunk
        let big = size > limits.maxMessageBytes
        if big && (manifest.kind != .importer || size > limits.bigMessageBytes) {
            return misbehaved("message", "too-large", now)
        }
        if !messages.take(now) || (big && !bigBucket.take(now, Double(size))) {
            // a call learns why; anything else is dropped
            let id = Self.callId(text, max: limits.bigMessageBytes)
            let answer = id.map { [Output.send(error($0, "rate-limited", "over the message rate"))] } ?? []
            return limitedHit(now, 1) + answer
        }
        guard let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else {
            return misbehaved("message", "invalid", now)
        }
        if big {
            // the rest of the message (all but the chunk's base64) is held to the 64 KiB
            let b64 = ((m["args"] as? [String: Any])?["b64"] as? String)?.utf8.count ?? 0
            guard m["t"] as? String == "call", m["method"] as? String == "out.write",
                  b64 <= limits.bigMessageBytes - limits.maxMessageBytes, size - b64 <= limits.maxMessageBytes else {
                return misbehaved("message", "too-large", now)
            }
        }
        guard Self.isInt(m["v"]), (m["v"] as? NSNumber)?.intValue == 1, let t = m["t"] as? String,
              Self.pluginTypes.contains(t) else {
            return misbehaved("message", "invalid", now)
        }
        if !helloed && t != "hello" { return misbehaved(t, "invalid", now) }
        switch t {
        case "hello": return hello(m, now)
        case "call": return call(m, now)
        case "result": return result(m, now)
        case "status":
            // fromPlugin's status: a known state, text plainText of at most 80 (PL1 review round 1 N8)
            guard let st = m["state"] as? String, Self.statusStates.contains(st), Self.plainOrAbsent(m["text"], 80)
            else { return misbehaved(t, "invalid", now) }
            let txt = shown(m["text"] as? String ?? "", max: limits.statusMaxChars)
            lastStatus = (st, txt)
            return [.status(state: st, text: txt)]
        case "progress":
            guard progressBucket.take(now) else { bump("progressDropped"); return [] } // §12: at most 10/s
            guard let st = m["state"] as? String, ["scanning", "importing", "done", "failed", "cancelled"].contains(st),
                  Self.validProgress(m) else { return misbehaved(t, "invalid", now) }
            var p = m
            p.removeValue(forKey: "v")
            p.removeValue(forKey: "t")
            return [.progress(p)]
        case "log":
            guard logBucket.take(now) else { bump("logDropped"); return [] }
            // fromPlugin's log: level and text required, text at most 2048 (cleaned for the log either way: N8)
            guard let level = m["level"] as? String, Self.logLevels.contains(level), let text = m["text"] as? String,
                  !(m["text"] is NSNumber), text.unicodeScalars.count <= limits.logMaxChars else {
                return misbehaved(t, "invalid", now)
            }
            return [.log(level: level, text: shown(text, max: limits.logMaxChars))]
        case "pong":
            guard Self.isInt(m["n"]), let n = (m["n"] as? NSNumber)?.int64Value, n >= 0 else {
                return misbehaved(t, "invalid", now)
            }
            if let p = pendingPing, n == Int64(p.n) { pendingPing = nil }
            return []
        case "bye":
            return [.bye]
        default:
            return misbehaved(t, "invalid", now)
        }
    }

    private func hello(_ m: [String: Any], _ now: TimeInterval) -> [Output] {
        if helloed { return misbehaved("hello", "invalid", now) }
        let api = m["api"] as? String ?? ""
        guard m["id"] as? String == manifest.id, m["version"] as? String == manifest.version else {
            ended = true
            return [.send(["v": 1, "t": "stop", "reason": RigPluginStopReason.mismatch]),
                    .end(reason: "hello does not match the installed manifest (id, version)", suspend: false)]
        }
        guard api == manifest.api, RigPluginManifest.matches(api, RigPluginManifest.apiPattern) else {
            ended = true
            return [.send(["v": 1, "t": "stop", "reason": RigPluginStopReason.mismatch]),
                    .end(reason: "hello says API \(api); the manifest says \(manifest.api)", suspend: false)]
        }
        helloed = true
        // §5.3: stored under an older settingsVersion → ask the plugin before welcome
        if let st = stored, st.version < manifest.settingsVersion {
            migrating = true
            hostCalls[Self.migrateId] = "settings.migrate"
            let args: [String: Any] = ["from": st.version, "to": manifest.settingsVersion, "values": st.values]
            return [.send(["v": 1, "t": "call", "id": Self.migrateId, "method": "settings.migrate", "args": args]),
                    .migrating]
        }
        return welcome()
    }

    private func welcome() -> [Output] {
        welcomed = true
        var lim = limits.welcomeLimits
        if manifest.kind == .importer {
            // api.md §8.2: an importer's run limits (PL3)
            lim["chunk"] = limits.chunkBytes
            lim["quotaGB"] = (manifest.permissions["quotaGB"] as? NSNumber)?.doubleValue ?? 2
        }
        var welcome: [String: Any] = ["v": 1, "t": "welcome", "api": RigPluginAPI.version, "rig": rigVersion,
                                      "grants": grants, "settings": settings, "limits": lim]
        if let soundPack = soundPack() { welcome["soundPack"] = soundPack } // PLUGSOUNDS (API 1.6)
        return [.send(welcome), .ready]
    }

    /// settings.migrate failed or timed out (§5.3): the stored values that fit the new fields, defaults for the rest
    /// (already `settings`), nothing stored, then welcome.
    func migrateTimedOut() -> [Output] {
        guard migrating, !ended else { return [] }
        migrating = false
        hostCalls[Self.migrateId] = nil
        bump("migrateFailed")
        return [.refused(what: "settings.migrate", code: "timeout")] + welcome()
    }

    /// PL1 review S3: a result answers a call the host made, once. The host's ids are strings ("rig.<n>"), and ids
    /// compare by JSON type and value, so `1` never answers "1"; an unknown or repeated id is `invalid` (counted).
    private func result(_ m: [String: Any], _ now: TimeInterval) -> [Output] {
        guard let id = m["id"] as? String, !(m["id"] is NSNumber), let ok = m["ok"], Self.isBool(ok) else {
            return misbehaved("result", "invalid", now)
        }
        // fromPlugin's result: ok false carries error {code, message}; ok true carries none
        if (ok as? Bool) == true ? m["error"] != nil : !Self.validError(m["error"]) {
            return misbehaved("result", "invalid", now)
        }
        let key = id
        if lateAnswer(key) {
            bump("lateResult")
            return []
        }
        guard let method = hostCalls.removeValue(forKey: key) else { return misbehaved("result", "invalid", now) }
        let okv = (ok as? Bool) == true
        if key == Self.migrateId && migrating {
            migrating = false
            // value.settings.migrate: {values} of at most 32 (PL1 review round 1 S4); anything else is a failure
            if okv, let v = (m["value"] as? [String: Any])?["values"] as? [String: Any], v.count <= 32 {
                var next = RigPluginSettings.fit(v, manifest)
                // pl7-security-midway S4 (coordinator's ruling): a migration may not move a host the user typed (a
                // lan-host field, or any field a `net` entry names): it keeps its value, as a failed migration keeps
                // every value, and the rest of the migration stands
                var out: [Output] = []
                for key in RigPluginSettings.pinnedKeys(manifest).sorted()
                where !RigPluginSettings.same(next[key], settings[key]) {
                    next[key] = settings[key]
                    if next[key] == nil { next.removeValue(forKey: key) }
                    bump("migratePinned")
                    out.append(.refused(what: "settings.migrate \(key)", code: "no-permission"))
                }
                settings = next
                return out + [.storeSettings(RigPluginSettingsRecord(version: manifest.settingsVersion,
                                                                     values: settings))] + welcome()
            }
            bump("migrateFailed")
            return [.refused(what: "settings.migrate", code: "failed")] + welcome()
        }
        return [.hostResult(id: id, method: method, ok: okv, value: m["value"], error: m["error"] as? [String: Any])]
    }

    /// A host → plugin call (PL3 importer.scan / .import / .cancel, PL7 action.invoke): the message to send; its
    /// result comes back as `.hostResult` with the same id.
    func call(_ method: String, _ args: [String: Any]) -> [String: Any] {
        hostSeq += 1
        let id = "rig.\(hostSeq)"
        hostCalls[id] = method
        return ["v": 1, "t": "call", "id": id, "method": method, "args": args]
    }

    private func call(_ m: [String: Any], _ now: TimeInterval) -> [Output] {
        guard let id = Self.validId(m["id"]), let method = m["method"] as? String else {
            return misbehaved("call", "invalid", now)
        }
        // PL1 review round 1 S3 (api.md §8.2): an id the plugin is still waiting on is refused, not answered (an
        // answer would carry the first call's id), and counted
        if pluginCalls.contains(Self.idKey(id)) {
            bump("repeatedId")
            return misbehaved("call (repeated id)", "invalid", now)
        }
        guard welcomed else { return [.send(error(id, "invalid", "wait for welcome before calling"))] }
        if stopping, method == "ui.notify" || method == "rig.act" || extraMethods.contains(method) {
            return [.send(error(id, "stopped", "\(method): the plugin is being stopped"))]
        }
        // api.md §11.1: unknown-method is "no such method, or not for this kind"; §9.1: the name is checked before
        // the schema (a wrong-direction or unknown method with bad args is still unknown-method)
        guard let spec = Self.methods[method], spec.kind == nil || spec.kind == manifest.kind else {
            bump("unknownMethod")
            let why = "\(method) is not a \(manifest.kind.rawValue) method of plugin API \(RigPluginAPI.version)"
            return [.send(error(id, "unknown-method", why)),
                    .refused(what: method, code: "unknown-method")]
        }
        let args = m["args"]
        if args != nil && !(args is [String: Any]) {
            return [.send(error(id, "invalid", "args must be an object"))]
        }
        // §3.3: the checks run here, never in the plugin. A permission the manifest doesn't declare is `no-permission`
        // and counts toward the probing limit (§4.5)
        if let p = spec.permission, !has(p) { return denied(id, method, now) }
        if !Self.builtIn.contains(method) {
            // lane PL7: an integration's topics and rates are checked here, before the main page or the broker sees
            // the call (so a refusal counts toward probing or the suspension like any other)
            if let out = panelGate(id, method, args as? [String: Any] ?? [:], now) { return out }
            if let out = windowGate(id, method, args as? [String: Any] ?? [:], now) { return out }
            if let out = soundsGate(id, method, args as? [String: Any] ?? [:], now) { return out }
            if let out = songsGate(id, method, args as? [String: Any] ?? [:], now) { return out }
            if let out = surroundGate(id, method, args as? [String: Any] ?? [:], now) { return out }
            if let out = packGate(id, method, now) { return out }
            if let out = integrationGate(id, method, args as? [String: Any] ?? [:], now) { return out }
            if extraMethods.contains(method) {
                if pluginCalls.count >= Self.maxPendingCalls {
                    return [.send(error(id, "busy", "too many calls waiting for an answer"))]
                }
                pluginCalls.insert(Self.idKey(id))
                return [.hostCall(callId: id, method: method, args: args)]
            }
            return [.send(error(id, "unknown-method", "\(method) is not available in this Worship Rig yet")),
                    .refused(what: method, code: "unknown-method")]
        }
        let a = args as? [String: Any] ?? [:]
        if method.hasPrefix("storage."), !storageBucket.take(now) {
            return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over 10 calls a second"))]
        }
        switch method {
        case "rig.info":
            let have = Self.methods.keys.filter { Self.builtIn.contains($0) || extraMethods.contains($0) }.sorted()
            return [.send(ok(id, ["rig": rigVersion, "api": RigPluginAPI.version, "methods": have] as [String: Any]))]
        case "settings.get":
            return [.send(ok(id, settings))]
        case "status.set":
            guard let st = a["state"] as? String, Self.statusStates.contains(st) else {
                return [.send(error(id, "invalid", "status.set {state, text}: state is ok, connecting, retrying, "
                                                   + "bad-config, warning or error"))]
            }
            if !Self.plainOrAbsent(a["text"], limits.statusMaxChars) {
                return [.send(error(id, "invalid", "status.set text: at most 80 characters, no control or bidi "
                                                   + "characters"))]
            }
            let txt = shown(a["text"] as? String ?? "", max: limits.statusMaxChars)
            lastStatus = (st, txt)
            return [.status(state: st, text: txt), .send(ok(id, NSNull()))]
        case "ui.notify":
            guard let txt = a["text"] as? String, !(a["text"] is NSNumber),
                  RigPluginText.isPlain(txt, min: 1, max: limits.statusMaxChars) else {
                return [.send(error(id, "invalid", "ui.notify {text}: 1 to 80 characters, no control or bidi "
                                                   + "characters"))]
            }
            if let l = lastNotify, now - l < limits.notifyEvery {
                return limitedHit(now, 1) + [.send(error(id, "rate-limited", "one notice every 10 s"))]
            }
            lastNotify = now
            let shown = shown(txt, max: limits.statusMaxChars)
            if shown.isEmpty { return [.send(error(id, "invalid", "ui.notify {text}: nothing to show"))] }
            return [.notify(shown), .send(ok(id, NSNull()))]
        case "storage.get":
            guard let key = a["key"] as? String, Self.validKey(key) else {
                return [.send(error(id, "invalid", "storage.get {key}: a key of 1 to 128 characters"))]
            }
            return [.storageGet(callId: id, key: key)]
        case "storage.set":
            guard let key = a["key"] as? String, Self.validKey(key), let v = a["value"] else {
                return [.send(error(id, "invalid", "storage.set {key, value}: a key of 1 to 128 characters"))]
            }
            return [.storageSet(callId: id, key: key, value: v is NSNull ? nil : v)]
        case "rig.act":
            return rigAct(id, a, now)
        default:
            return [.send(error(id, "unknown-method", method))]
        }
    }

    /// §3.2 `rig.act {name, args?}` → remote-host (the main page), capped by the manifest's `actions` (§3.3) and the
    /// §3.4 buckets: PANIC 5/s on its own, HEAVY_OPS 2/s (burst 4) and 10/s, the rest 10/s.
    private func rigAct(_ id: Any, _ a: [String: Any], _ now: TimeInterval) -> [Output] {
        guard let name = a["name"] as? String, RigPluginManifest.matches(name, RigPluginManifest.actionNamePattern)
        else { return [.send(error(id, "invalid", "rig.act {name, args}"))] }
        if let x = a["args"], !(x is [Any]) { return [.send(error(id, "invalid", "rig.act args is an array"))] }
        guard manifest.actions.contains(name), RigPluginActions.grantable.contains(name) else {
            return denied(id, "rig.act \(name)", now)
        }
        let okRate: Bool
        if name == "panic" {
            okRate = panic.take(now)
        } else if RigPluginActions.heavy.contains(name) {
            okRate = heavy.take(now) && act.take(now)
        } else {
            okRate = act.take(now)
        }
        if !okRate {
            return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(name): over the rig.act limit"))]
        }
        if pluginCalls.count >= Self.maxPendingCalls {
            return [.send(error(id, "busy", "too many calls waiting for an answer"))]
        }
        bump("acts")
        pluginCalls.insert(Self.idKey(id))
        return [.act(callId: id, name: name, args: a["args"] as? [Any] ?? [])]
    }

    /// Lane PL7: rig.get / rig.subscribe name topics the plugin's `read` permission lists (else `no-permission`,
    /// counted as probing); every integration call takes its §12 bucket (else `rate-limited`, counted toward the
    /// suspension). nil: go on to the method's handler.
    private func integrationGate(_ id: Any, _ method: String, _ a: [String: Any], _ now: TimeInterval) -> [Output]? {
        let topics: [String]
        switch method {
        case "rig.get":
            guard let w = a["what"] as? String, !(a["what"] is NSNumber),
                  RigPluginManifest.integrationTopics.contains(w) else {
                return [.send(error(id, "invalid", "rig.get {what}: what is a topic"))]
            }
            topics = [w]
        case "rig.subscribe":
            guard let l = a["topics"] as? [Any], !l.isEmpty, l.count <= RigPluginManifest.integrationTopics.count,
                  l.allSatisfy({ ($0 as? String).map(RigPluginManifest.integrationTopics.contains) ?? false }),
                  Set(l.compactMap { $0 as? String }).count == l.count else {
                return [.send(error(id, "invalid", "rig.subscribe {topics}: a list of different topics"))]
            }
            topics = l.compactMap { $0 as? String }
        default:
            topics = []
        }
        let granted = Set((manifest.permissions["read"] as? [Any] ?? []).compactMap { $0 as? String })
        if let t = topics.first(where: { !granted.contains($0) }) { return denied(id, "\(method) \(t)", now) }
        let ok: Bool
        switch method {
        case "rig.get": ok = getBucket.take(now)
        case "rig.subscribe", "keys.listen": ok = subscribeBucket.take(now)
        case "net.ws.open", "net.ws.send", "net.ws.close": ok = wsBucket.take(now)
        case "net.http": ok = httpBucket.take(now)
        case "play.notes": ok = playNotesBucket.take(now)
        case "play.start", "play.stop": ok = playStartBucket.take(now)
        case "play.level": ok = playLevelBucket.take(now)
        case "play.spots": ok = playSpotsBucket.take(now)
        case "setlist.set", "setlist.undo": ok = setlistBucket.take(now)
        default: return nil
        }
        if !ok { return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))] }
        // PLAYNOTES: the events' shape and ranges (RigPluginPlayPolicy), before the main page sees them; a refusal
        // is the plugin's mistake, counted like any other bad call (invalid / too-large answer, no suspension)
        let minor = Int(manifest.api.split(separator: ".").last ?? "0") ?? 0
        if let why = RigPluginPlayPolicy.check(method, a, minor: minor) {
            bump("playRefused")
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        if method == "keys.listen", let why = RigPluginKeysPolicy.check(a) { // AFTERGLOW
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        // SETLIST: the call's shape (RigPluginSetlistPolicy) before the main page sees it; the page checks the
        // library (song ids, names, keys) and is the authority on what it writes
        if let why = RigPluginSetlistPolicy.check(method, a) {
            bump("setlistRefused")
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        return nil
    }

    private static func hasMini(_ items: Any?) -> Bool {
        (items as? [Any] ?? []).contains { x in
            guard let o = x as? [String: Any] else { return false }
            return o["mini"] != nil || hasMini(o["items"])
        }
    }

    /// LEAN (D95): a choice with more options than Rig 2.7 and earlier take, in `items` or their rows' items.
    private static func hasLongChoice(_ items: Any?) -> Bool {
        (items as? [Any] ?? []).contains { x in isLongChoice(x) || hasLongChoice((x as? [String: Any])?["items"]) }
    }
    private static func isLongChoice(_ x: Any?) -> Bool {
        ((x as? [String: Any])?["options"] as? [Any])?.count ?? 0 > RigPluginPanelRules.optionsMaxBefore16
    }

    /// PANELS (PANEL.md): panel.set / panel.update / settings.set take their §12 bucket (else `rate-limited`, counted
    /// toward the suspension), then their items or values are checked here (RigPluginPanel), so a refused call
    /// changes nothing and never reaches the main page. nil: go on to the method's handler (RigPluginPanels).
    private func panelGate(_ id: Any, _ method: String, _ a: [String: Any], _ now: TimeInterval) -> [Output]? {
        let ok: Bool
        switch method {
        case "panel.set": ok = panelSetBucket.take(now)
        case "panel.update": ok = panelUpdateBucket.take(now)
        case "settings.set": ok = settingsSetBucket.take(now)
        default: return nil
        }
        if !ok { return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))] }
        let why: RigPanelError?
        switch method {
        // SURROUND: the item is API 1.4's
        case "panel.set" where RigPluginSurroundPolicy.minor(manifest) < 4 && ((a["items"] as? [Any])?.contains {
            ($0 as? [String: Any])?["type"] as? String == "surround"
        } ?? false):
            why = .invalid("a surround item needs plugin API 1.4 (set api to \"1.4\")")
        // PLUGCARD: the mark is API 1.5's
        case "panel.set" where RigPluginSurroundPolicy.minor(manifest) < 5 && Self.hasMini(a["items"]),
             "panel.update" where RigPluginSurroundPolicy.minor(manifest) < 5
                && (a["props"] as? [String: Any])?["mini"] != nil:
            why = .invalid("mini needs plugin API 1.5 (set api to \"1.5\")")
        // LEAN (D95): so are more than 24 options API 1.6's
        case "panel.set" where RigPluginSurroundPolicy.minor(manifest) < 6 && Self.hasLongChoice(a["items"]),
             "panel.update" where RigPluginSurroundPolicy.minor(manifest) < 6 && Self.isLongChoice(a["props"]):
            why = .invalid("more than \(RigPluginPanelRules.optionsMaxBefore16) options need plugin API 1.6 "
                           + "(set api to \"1.6\")")
        case "panel.set":
            if case .failure(let e) = panel.set(a) { why = e } else { why = nil }
        case "panel.update":
            if case .failure(let e) = panel.update(a) { why = e } else { why = nil }
        default:
            if case .failure(let e) = RigPluginPanelModel.checkSettings(a, manifest) { why = e } else { why = nil }
        }
        if let why {
            bump("panelRefused")
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        bump(method == "settings.set" ? "settingsSet" : "panelCalls")
        return nil
    }

    /// WINDOW (D70): the bucket (else `rate-limited`, counted toward the suspension), then: window.open only within
    /// `windowOpenAfterInput` of the user's own input on the plugin's panel, and one input allows one open (else
    /// `refused`: a plugin never opens its window by itself, nor again after the user closed it). nil: go on to
    /// RigPluginWindows.
    private func windowGate(_ id: Any, _ method: String, _ a: [String: Any], _ now: TimeInterval) -> [Output]? {
        let ok: Bool
        switch method {
        case "window.send": ok = windowSendBucket.take(now)
        case "window.open", "window.close": ok = windowOpenBucket.take(now)
        default: return nil
        }
        if !ok { return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))] }
        if method == "window.send", a["data"] == nil {
            return [.send(error(id, "invalid", "window.send {data}: data is missing")),
                    .refused(what: method, code: "invalid")]
        }
        if method == "window.open" {
            let at = lastUserInput
            lastUserInput = nil
            guard let at, now >= at, now - at <= limits.windowOpenAfterInput else {
                bump("windowRefused")
                return [.send(error(id, "refused", "window.open works only within 2 s of the user's input on your "
                                                   + "panel; Rig's own Open window button always does")),
                        .refused(what: method, code: "refused")]
            }
        }
        bump("windowCalls")
        return nil
    }

    /// SOUNDS (D71): the bucket, the call's shape (RigPluginSoundPolicy), and for sounds.import the user's own input on
    /// the panel or in the window just before: a plugin never puts a file picker up by itself. nil: go on to
    /// RigPluginSounds.
    private func soundsGate(_ id: Any, _ method: String, _ a: [String: Any], _ now: TimeInterval) -> [Output]? {
        let ok: Bool
        switch method {
        case "sounds.play", "sounds.stop": ok = soundPlayBucket.take(now)
        case "sounds.set": ok = soundSetBucket.take(now)
        case "sounds.list", "sounds.import", "sounds.remove": ok = soundListBucket.take(now)
        default: return nil
        }
        if !ok { return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))] }
        if let why = RigPluginSoundPolicy.check(method, a, minor: RigPluginSurroundPolicy.minor(manifest)) {
            bump("soundsRefused")
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        if method == "sounds.import" {
            guard takeUserInput(now) else {
                bump("soundsRefused")
                return [.send(error(id, "refused", "sounds.import works only within 2 s of the user's input on your panel "
                                                   + "or window; Settings › Plugins has Add sounds…")),
                        .refused(what: method, code: "refused")]
            }
        }
        bump("soundCalls")
        return nil
    }

    /// SONGMAKE: the bucket, the call's shape (RigPluginSongPolicy), and for `force`, which writes over what the user has
    /// changed, their own input on the panel or in the window just before. nil: go on to RigPluginSongs.
    private func songsGate(_ id: Any, _ method: String, _ a: [String: Any], _ now: TimeInterval) -> [Output]? {
        let ok: Bool
        switch method {
        case "songs.make", "songs.remove": ok = songsWriteBucket.take(now)
        case "songs.list", "songs.read", "instruments.find": ok = songsReadBucket.take(now)
        default: return nil
        }
        if !ok { return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))] }
        if let why = RigPluginSongPolicy.check(method, a, minor: RigPluginSurroundPolicy.minor(manifest)) {
            bump("songsRefused")
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        if method == "songs.make", (a["force"] as? Bool) == true, !takeUserInput(now) {
            bump("songsRefused")
            return [.send(error(id, "refused", "songs.make force works only within 2 s of the user's input on your panel "
                                               + "or window")),
                    .refused(what: method, code: "refused")]
        }
        bump("songCalls")
        return nil
    }

    /// SURROUND (D75): surround.set changes a setting of Rig's own (nothing else lets a plugin change one), so: the bucket,
    /// a plugin that may make sound, the mode, and the user's own input on the panel or in the window just before. nil: go
    /// on to RigPluginSurround.
    private func surroundGate(_ id: Any, _ method: String, _ a: [String: Any], _ now: TimeInterval) -> [Output]? {
        guard method == "surround.set" else { return nil }
        if !surroundBucket.take(now) {
            return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))]
        }
        if RigPluginSurroundPolicy.minor(manifest) < 4 {
            return [.send(error(id, "invalid", "surround.set needs plugin API 1.4 (set api to \"1.4\")"))]
        }
        guard RigPluginSurroundPolicy.hears(manifest) else { return denied(id, method, now) }
        if let why = RigPluginSurroundPolicy.check(a) {
            return [.send(error(id, why.code, why.message)), .refused(what: method, code: why.code)]
        }
        guard takeUserInput(now) else {
            return [.send(error(id, "refused", "surround.set works only within 2 s of the user's input on your panel or "
                                               + "window; a panel item {type: \"surround\"} always does")),
                    .refused(what: method, code: "refused")]
        }
        bump("surroundSets")
        return nil
    }

    /// PLUGSOUNDS (API 1.6): soundPack.get downloads into the user's folder, so only for a plugin that names sounds of its own,
    /// and only on the user's own input just before. nil: go on to RigPluginPacks.
    private func packGate(_ id: Any, _ method: String, _ now: TimeInterval) -> [Output]? {
        guard method == "soundPack.get" else { return nil }
        if !soundListBucket.take(now) {
            return limitedHit(now, 1) + [.send(error(id, "rate-limited", "\(method): over its rate"))]
        }
        guard manifest.pack != nil else { // a manifest that has one is of API 1.6
            return [.send(error(id, "invalid", "soundPack.get needs a soundPack in the manifest"))]
        }
        guard takeUserInput(now) else {
            return [.send(error(id, "refused", "soundPack.get works only within 2 s of the user's input on your panel or window")),
                    .refused(what: method, code: "refused")]
        }
        bump("packGets")
        return nil
    }

    /// The user's input on the panel or in the plugin's window no more than 2 s ago, not used yet: used now.
    private func takeUserInput(_ now: TimeInterval) -> Bool {
        let at = [lastUserInput, lastWindowInput].compactMap { $0 }.max()
        lastUserInput = nil
        lastWindowInput = nil
        guard let at else { return false }
        return now >= at && now - at <= limits.windowOpenAfterInput
    }

    /// SURROUND: surround.changed {mode}, or nil when this plugin doesn't hear of it or the run isn't up.
    func surroundEvent(_ mode: String) -> [String: Any]? {
        guard welcomed, !stopping, !ended, RigPluginSurroundPolicy.hears(manifest) else { return nil }
        return ["v": 1, "t": "event", "name": RigPluginSurroundPolicy.event, "data": ["mode": mode]]
    }

    /// PLUGSOUNDS (API 1.6): soundPack.changed {state, version}, for a plugin that brings sounds.
    func packEvent(_ data: [String: Any]) -> [String: Any]? {
        guard welcomed, !stopping, !ended, manifest.pack != nil else { return nil }
        return ["v": 1, "t": "event", "name": "soundPack.changed", "data": data]
    }

    /// PLUGSOUNDS (API 1.6): instruments.changed {}: My Samples was read again. For a plugin that may see instruments.
    func instrumentsEvent() -> [String: Any]? {
        guard welcomed, !stopping, !ended, has("songs"), RigPluginSurroundPolicy.minor(manifest) >= 6 else { return nil }
        return ["v": 1, "t": "event", "name": "instruments.changed", "data": [String: Any]()]
    }

    /// AFTERGLOW (API 1.7): keys.notes / keys.forget, or nil when this plugin may not hear them, the run isn't up or is
    /// stopping, or the page's data isn't what it should be.
    func keysEvent(_ name: String, _ data: [String: Any]) -> [String: Any]? {
        guard welcomed, !stopping, !ended, has("keys"), let d = RigPluginKeysPolicy.data(name, data) else { return nil }
        return ["v": 1, "t": "event", "name": name, "data": d]
    }

    /// SOUNDS: a click or a key in the plugin's own window (RigPluginNSWindow). It never lets window.open through.
    func windowInput(now: TimeInterval) {
        guard welcomed, !stopping, !ended else { return }
        lastWindowInput = now
    }

    /// SOUNDS: a `sounds.*` event, or nil when the run isn't up or is stopping.
    func soundEvent(_ name: String, _ data: [String: Any]) -> [String: Any]? {
        guard welcomed, !stopping, !ended, has("sounds") else { return nil }
        return ["v": 1, "t": "event", "name": name, "data": data]
    }

    /// WINDOW: the user just used the plugin's panel (RigPluginPanels, on this session's clock: the runner's).
    func userInput(now: TimeInterval) {
        guard welcomed, !stopping, !ended else { return }
        lastUserInput = now
    }

    /// WINDOW: `window.opened` / `window.closed {reason}`, or nil when the run isn't up or is stopping.
    func windowEvent(_ name: String, _ data: [String: Any]) -> [String: Any]? {
        guard welcomed, !stopping, !ended, has("window") else { return nil }
        return ["v": 1, "t": "event", "name": name, "data": data]
    }

    /// PANELS: the user's input on panel item `itemId` (from the main page): the `panel.input` event to send, or nil
    /// (no panel, an item that doesn't take this input, over 30 a second, or the run isn't up / is stopping).
    func panelInput(_ itemId: String, _ value: Any?, now: TimeInterval) -> [String: Any]? {
        guard welcomed, !stopping, !ended, panel.items != nil else { return nil }
        guard panelInputBucket.take(now) else { bump("panelInputDropped"); return nil }
        guard let data = panel.input(itemId, value) else { bump("panelInputRefused"); return nil }
        return ["v": 1, "t": "event", "name": "panel.input", "data": data]
    }

    /// PHONECARD (D92): input from a paired phone. Only an item of the card, and only a button that still is what the phone
    /// showed. It is never the user's input at the Mac: nothing here lets window.open, sounds.import, surround.set or
    /// songs.make `force` through (`userInput` does, and only the Mac's own panel, card and window call it).
    func phoneInput(_ itemId: String, _ value: Any?, seen: Any?, now: TimeInterval) -> [String: Any]? {
        guard let item = RigPluginCard.pick(panel.items ?? []).first(where: { $0["id"] as? String == itemId }),
              RigPhoneCards.same(item, seen) else {
            bump("phoneInputRefused")
            return nil
        }
        return panelInput(itemId, value, now: now)
    }

    /// PANELS: the panel shows or hides (or the run has just started): the `panel.shown` event, or nil.
    func panelShown(_ shown: Bool) -> [String: Any]? {
        guard welcomed, !stopping, !ended, has("panel") else { return nil }
        return ["v": 1, "t": "event", "name": "panel.shown", "data": ["shown": shown]]
    }

    /// Lane PL7: a later lane's handler refused a call with `no-permission` (a URL outside the `net` entries) or
    /// `rate-limited` (the broker's own limits): counted like the session's own refusals (§4.5: probing, suspension).
    /// Integrations only: PL3's importer handlers keep their own rules (a spec question in PL7-LANE.md).
    func handlerRefused(_ code: String, _ what: String, now: TimeInterval) -> [Output] {
        guard !ended, manifest.kind == .integration else { return [] }
        switch code {
        case "no-permission":
            bump("noPermission")
            var out: [Output] = [.refused(what: what, code: code)]
            if deniedWindow.add(now) >= limits.permissionMax {
                ended = true
                out.append(.end(reason: "\(limits.permissionMax) calls without permission in a minute (probing)",
                                suspend: false))
            }
            return out
        case "rate-limited":
            return limitedHit(now, 1)
        default:
            return []
        }
    }

    /// The main page's answer to an `.act` (remote-host's ack {ok, ret?, error?}, or nil when it never came).
    func actResult(callId: Any, ack: [String: Any]?) -> [Output] {
        pluginCalls.remove(Self.idKey(callId))
        guard !ended else { return [] }
        guard let ack else { return [.send(error(callId, "timeout", "Worship Rig did not answer"))] }
        if (ack["ok"] as? Bool) == true { return [.send(ok(callId, ack["ret"] ?? NSNull()))] }
        let raw = ack["error"] as? String ?? "failed"
        return [.send(error(callId, RigPluginError.code(raw), "refused: \(raw)"))]
    }

    // MARK: ping

    /// The next ping (the runner sends it every pingEvery).
    func ping(now: TimeInterval) -> [String: Any] {
        pingN += 1
        if pendingPing == nil { pendingPing = (pingN, now) } else { pendingPing = (pingN, pendingPing!.at) }
        return ["v": 1, "t": "ping", "n": pingN]
    }

    /// The oldest unanswered ping is older than pongTimeout.
    func pongOverdue(now: TimeInterval) -> Bool {
        guard let p = pendingPing else { return false }
        return now - p.at >= limits.pongTimeout
    }

    // MARK: helpers

    /// The values of this plugin's `secret` settings now, and every one it held before (never logged or shown: N6;
    /// PL4 review S1), longest first (so a secret that holds another is masked whole).
    var secretValues: [String] { heldSecrets }

    private func holdSecrets() {
        var changed = false
        for f in manifest.settings where f["type"] as? String == "secret" {
            guard let k = f["key"] as? String, let v = settings[k] as? String, !v.isEmpty,
                  !heldSecrets.contains(v) else { continue }
            heldSecrets.append(v)
            changed = true
        }
        if changed { heldSecrets.sort { $0.count > $1.count } }
    }

    private func redacted(_ s: String) -> String { RigPluginText.redact(s, secretValues) }

    /// Plugin text as it is logged or shown: redacted, display-cleaned, then redacted again (PL2 review N1: the
    /// cleaning drops invisible characters, so a secret split by one would come together only after it).
    private func shown(_ s: String, max: Int) -> String {
        redacted(RigPluginText.display(redacted(s), max: max))
    }

    private func has(_ permission: String) -> Bool {
        guard let v = manifest.permissions[permission] else { return false }
        if let n = v as? NSNumber, Self.isBool(n) { return n.boolValue }
        if let a = v as? [Any] { return !a.isEmpty }
        return true
    }

    private func denied(_ id: Any, _ what: String, _ now: TimeInterval) -> [Output] {
        bump("noPermission")
        var out: [Output] = [.send(error(id, "no-permission", "\(what): not in this plugin's permissions")),
                             .refused(what: what, code: "no-permission")]
        if deniedWindow.add(now) >= limits.permissionMax {
            ended = true
            out.append(.end(reason: "\(limits.permissionMax) calls without permission in a minute (probing)",
                            suspend: false))
        }
        return out
    }

    private func misbehaved(_ what: String, _ code: String, _ now: TimeInterval, _ n: Int = 1) -> [Output] {
        bump("bad", n)
        var out: [Output] = [.refused(what: what, code: code)]
        if badWindow.add(now, n) >= limits.badMax {
            ended = true
            out.append(.end(reason: "\(limits.badMax) bad messages in a minute", suspend: false))
        }
        return out
    }

    /// PL2 review S3: requests to the plugin's own origin over the scheme handler's bucket or queue, answered 503
    /// there; they count like any rate-limited message (100 in a minute: suspended).
    func schemeLimited(now: TimeInterval, _ n: Int = 1) -> [Output] {
        bump("schemeLimited", n)
        return limitedHit(now, n)
    }

    private func limitedHit(_ now: TimeInterval, _ n: Int) -> [Output] {
        bump("rateLimited", n)
        var out: [Output] = [.refused(what: "rate", code: "rate-limited")]
        if !ended && limitedWindow.add(now, n) >= limits.rateLimitedMax {
            ended = true
            out.append(.end(reason: "\(limits.rateLimitedMax) rate-limited messages in a minute", suspend: true))
        }
        return out
    }

    /// The host is sending `stop` (see `stopping`).
    func stopSent() { stopping = true }

    /// PL4: the user saved new settings (api.md §10 `settings.changed`, "the whole new settings object"). From now on
    /// `settings.get`, the redaction of secrets and the event carry `stored` (fitted to the fields). The event to send,
    /// or nil before `welcome` (the welcome carries them) and once stopping or ended.
    func settingsChanged(_ stored: [String: Any]) -> [String: Any]? {
        settings = RigPluginSettings.fit(stored, manifest)
        guard welcomed, !migrating, !stopping, !ended else { return nil }
        return ["v": 1, "t": "event", "name": "settings.changed", "data": settings]
    }

    func ok(_ id: Any, _ value: Any) -> [String: Any] { ["v": 1, "t": "result", "id": id, "ok": true, "value": value] }

    func error(_ id: Any, _ code: String, _ message: String) -> [String: Any] {
        Self.errorMessage(id, code, message)
    }

    static func errorMessage(_ id: Any, _ code: String, _ message: String) -> [String: Any] {
        ["v": 1, "t": "result", "id": id, "ok": false,
         "error": ["code": RigPluginError.codes.contains(code) ? code : "failed", "message": message]]
    }

    /// How large a message to this plugin may be: 64 KiB. From API 1.6 (D95) an answer to one with a list of recordings may
    /// be longer: sounds.list has up to 420 rows.
    static func mostBytes(_ d: [String: Any], _ m: RigPluginManifest, _ limits: RigPluginLimits) -> Int {
        d["t"] as? String == "result" && !m.sounds.isEmpty && RigPluginSurroundPolicy.minor(m) >= 6
            ? max(limits.maxMessageBytes, RigPluginSoundPolicy.listBytes) : limits.maxMessageBytes
    }

    /// A host message as it goes on the wire (RigPluginRunner.deliver), or nil with why. '/' is not escaped, so the
    /// 64 KiB of api.md §8.1 is what the page's JSON.stringify measured (pl7-security-midway S8). A result that can't
    /// be encoded (a lone UTF-16 surrogate from the page, S7) or is over 64 KiB is answered `failed` / `too-large`, so
    /// a call is never left without an answer; an event that can't go is dropped, and said.
    static func wire(_ d: [String: Any], maxBytes: Int) -> (data: Data?, note: String?) {
        let opts: JSONSerialization.WritingOptions = [.withoutEscapingSlashes]
        let isResult = d["t"] as? String == "result"
        func instead(_ code: String, _ why: String) -> (Data?, String?) {
            guard isResult, let id = d["id"],
                  let e = try? JSONSerialization.data(withJSONObject: errorMessage(id, code, why), options: opts) else {
                let what = "\(d["t"] as? String ?? "message") \(d["name"] as? String ?? "")"
                return (nil, "a host \(what) was not sent: \(why)")
            }
            return (e, "a result was answered \(code): \(why)")
        }
        guard JSONSerialization.isValidJSONObject(d) else { return instead("failed", "not JSON") }
        let data: Data
        do {
            data = try JSONSerialization.data(withJSONObject: d, options: opts)
        } catch {
            return instead("failed", "it could not be encoded (\((error as NSError).code))")
        }
        if data.count > maxBytes { return instead("too-large", "over \(maxBytes >> 10) KiB") }
        return (data, nil)
    }

    /// A call id (api.md §8.2, PL1 review round 1 S3): 1-64 printable ASCII characters (`!` to `~`, no space), or
    /// an integer 0...2^53-1 (echoed back as sent).
    static func validId(_ v: Any?) -> Any? {
        if let s = v as? String, !(v is NSNumber), (1...64).contains(s.unicodeScalars.count),
           s.unicodeScalars.allSatisfy({ (0x21...0x7E).contains($0.value) }) { return s }
        if isInt(v), let n = v as? NSNumber, n.doubleValue >= 0, n.doubleValue <= 9_007_199_254_740_991 { return n }
        return nil
    }

    /// The id of a call, found without trusting the rest (for the rate-limited answer); nil if it isn't a call.
    static func callId(_ text: String, max: Int = 64 * 1024) -> Any? {
        guard text.utf8.count <= max,
              let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              m["t"] as? String == "call" else { return nil }
        return validId(m["id"])
    }

    /// Absent, or a plainText string of at most `max` code points.
    static func plainOrAbsent(_ v: Any?, _ max: Int) -> Bool {
        guard let v else { return true }
        guard let s = v as? String, !(v is NSNumber) else { return false }
        return RigPluginText.isPlain(s, max: max)
    }

    /// `{code, message}`, both strings (the code's enum is 1.0's set and isn't enforced by readers: api.md §11).
    static func validError(_ v: Any?) -> Bool {
        guard let e = v as? [String: Any], let c = e["code"] as? String, !(e["code"] is NSNumber),
              e["message"] is String, !(e["message"] is NSNumber) else { return false }
        return !c.isEmpty
    }

    static let itemStates: Set<String> = ["waiting", "converting", "done", "failed", "cancelled"]

    /// fromPlugin's progress (PL1 review round 1 S4): at most 100 items of {key (printable ASCII 1-64), name?
    /// (plainText, at most 128), state, done?, total?}; done / failed / total whole numbers >= 0.
    /// A progress item's fields (messages.schema.json progressItem): nothing else is accepted (PL3 review S3: unknown
    /// fields were kept by the host and grew without bound).
    static let progressItemFields: Set<String> = ["key", "name", "state", "done", "total"]

    static func validProgress(_ m: [String: Any]) -> Bool {
        // counts are JSON integers from 0 to 2^40 (bounded: they are kept and shown)
        let count = { (v: Any?) in
            v == nil || (isInt(v) && (0...Double(1 << 40)).contains((v as? NSNumber)?.doubleValue ?? -1))
        }
        guard count(m["done"]), count(m["failed"]), count(m["total"]) else { return false }
        guard let raw = m["items"] else { return true }
        guard let items = raw as? [Any], items.count <= 100 else { return false }
        return items.allSatisfy { x in
            guard let d = x as? [String: Any], d.keys.allSatisfy(progressItemFields.contains),
                  let k = d["key"] as? String, !(d["key"] is NSNumber),
                  (1...64).contains(k.unicodeScalars.count),
                  k.unicodeScalars.allSatisfy({ (0x21...0x7E).contains($0.value) }),
                  let st = d["state"] as? String, itemStates.contains(st), plainOrAbsent(d["name"], 128) else {
                return false
            }
            return count(d["done"]) && count(d["total"])
        }
    }

    /// A later lane's method (`.hostCall`) was answered: its id may be used again.
    func answered(_ callId: Any) {
        pluginCalls.remove(Self.idKey(callId))
    }

    /// Ids compare by JSON type and value (api.md §8.2): `1` and "1" are different calls.
    static func idKey(_ id: Any) -> String {
        if let s = id as? String, !(id is NSNumber) { return "s:" + s }
        return "n:" + String((id as? NSNumber)?.int64Value ?? -1)
    }

    /// A storage key (api.md messages schema): any string of 1 to 128 characters.
    static func validKey(_ k: String) -> Bool { (1...128).contains(k.unicodeScalars.count) }

    static func isBool(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }

    static func isInt(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber, !isBool(n) else { return false }
        let d = n.doubleValue
        return d.isFinite && d == d.rounded()
    }
}
#endif

#if os(macOS)
/// SETLIST (API 1.1, rigbuild SETLIST.md, SDK api.md §9.7): the shape of setlist.set / setlist.undo, checked in the
/// session before the main page sees a call. Pure (unit-tested by tests/plugins/main.swift). The page
/// (app/js/plugin-setlist.js) checks the library: song ids, key names, the setlist's owner.
enum RigPluginSetlistPolicy {
    static let maxItems = 100
    static let nameMax = 60
    static let hands: Set<String> = ["follow", "keep"]

    /// nil = fine; else the api.md §11.1 code and the words.
    static func check(_ method: String, _ a: [String: Any]) -> (code: String, message: String)? {
        switch method {
        case "setlist.undo":
            return a.isEmpty ? nil : ("invalid", "setlist.undo takes no arguments")
        case "setlist.set":
            if let k = a.keys.sorted().first(where: { !["name", "items", "hands"].contains($0) }) {
                return ("invalid", "setlist.set: unknown field \(k)")
            }
            guard let name = a["name"] as? String, !name.isEmpty, name.count <= 4 * nameMax else {
                return ("invalid", "setlist.set name: 1-\(nameMax) characters")
            }
            if let h = a["hands"] {
                guard let hs = h as? String, hands.contains(hs) else {
                    return ("invalid", "setlist.set hands: \"follow\" or \"keep\"")
                }
            }
            guard let items = a["items"] as? [Any] else { return ("invalid", "setlist.set items: an array") }
            if items.count > maxItems { return ("too-large", "setlist.set items: at most \(maxItems)") }
            for (i, it) in items.enumerated() {
                guard let o = it as? [String: Any], o.keys.allSatisfy({ $0 == "song" || $0 == "key" }),
                      let song = o["song"] as? String, !song.isEmpty, song.count <= 128 else {
                    return ("invalid", "setlist.set items[\(i)]: {song, key?}")
                }
                if let k = o["key"], !((k as? String).map { $0.count >= 1 && $0.count <= 4 } ?? false) {
                    return ("invalid", "setlist.set items[\(i)].key: a key name like G, Bb or F#m")
                }
            }
            return nil
        default:
            return nil
        }
    }
}
#endif
