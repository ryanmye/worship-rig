// Plugin API 1.0 (PLUGINS-PROPOSAL §2.3, §3.2, §3.4, §4.3, §4.5): the host's policy for one plugin, with no WebKit in
// it. Lane PL2. Pure (Foundation only, an injected clock), so tools/plugins/unit runs every rule here on its own
// (test/unit/plugins/swift-unit.test.mjs) and RigPluginRunner only wires it to a web view and timers.
//
//   RigPluginLimits   every number of §2.3 / §3.4 / §4.5 in one place (the self-test runs with shorter times)
//   RigTokenBucket    a rate with a burst
//   RigEventWindow    "N in a minute" / "3 in 10 minutes" counters
//   RigCrashPolicy    restart after 1 s, 5 s, 30 s; 3 failures in 10 minutes → Stopped
//   RigPluginSwitch   the developer switch and safe start (§4.3, §2.3)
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
    /// How long a `rig.act` may wait for the main page before it is answered `timeout`.
    var actTimeout: TimeInterval = 10
    // §4.5: per minute
    var misbehaviourWindow: TimeInterval = 60
    var badMax = 20
    var permissionMax = 20
    var rateLimitedMax = 100

    /// What the channel enforces in the plugin's process (handed to channel.js; the same numbers).
    var channelConfig: [String: Any] {
        ["rate": messageRate, "burst": messageBurst, "maxChars": maxMessageBytes]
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
        /// Make RigPlugins (list, install, start on request).
        let enabled: Bool
        /// Start the enabled integrations at launch.
        let autoStart: Bool
    }

    static func decide(developer: Bool, pluginsOff: Bool, optionHeld: Bool) -> Decision {
        guard developer else { return Decision(enabled: false, autoStart: false) }
        return Decision(enabled: true, autoStart: !(pluginsOff || optionHeld))
    }
}


/// PL1 review N8: text a plugin wrote (its manifest's name, author, description and labels; status, notify and log
/// text) as Worship Rig shows or logs it. C0 / C1 controls (newlines and tabs included: a log line can't be forged)
/// become a space, bidi controls and zero-width marks go (a name can't read backwards or hide text), runs of spaces
/// close up, and the result is at most `max` characters, with "…" when cut.
enum RigPluginText {
    static let nameMax = 64, authorMax = 100, labelMax = 200, descriptionMax = 1000

    static func isBidiOrInvisible(_ v: UInt32) -> Bool {
        v == 0x061C || v == 0x200B || v == 0x200C || v == 0x200D || v == 0x200E || v == 0x200F || v == 0x2060
            || v == 0xFEFF || (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v)
    }

    static func display(_ s: String, max: Int) -> String {
        var out = String.UnicodeScalarView()
        var lastSpace = true
        for u in s.unicodeScalars {
            let v = u.value
            if isBidiOrInvisible(v) { continue }
            let control = v < 0x20 || (0x7F...0x9F).contains(v) || v == 0x2028 || v == 0x2029
            if control || u == " " {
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

    /// `text` with every secret value (4 characters or longer) replaced by "•••" (PL1 review N6: a secret is never
    /// logged, even when the plugin itself logs it).
    static func redact(_ text: String, _ secrets: [String]) -> String {
        var t = text
        for v in secrets where v.count >= 4 { t = t.replacingOccurrences(of: v, with: "•••") }
        return t
    }
}

/// The error codes a plugin can get: PL1 api.md §11.1, a closed list of 14 (the SDK turns any other into `failed`).
enum RigPluginError {
    static let codes: Set<String> = ["invalid", "locked", "mac-only", "rate-limited", "too-large", "failed",
                                     "no-permission", "unknown-method", "scope", "busy", "cancelled", "timeout",
                                     "api-version", "stopped"]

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
        for f in m.settings {
            guard let key = f["key"] as? String else { continue }
            if let v = values[key], fits(v, f) {
                out[key] = v
            } else if let d = f["default"] {
                out[key] = d
            }
        }
        return out
    }

    static func fits(_ v: Any, _ f: [String: Any]) -> Bool {
        let isBool = RigPluginSession.isBool(v)
        let isString = v is String && !(v is NSNumber)
        switch f["type"] as? String {
        case "text", "lan-host", "secret":
            return isString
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
            guard let d = v as? [String: Any] else { return false }
            return d.allSatisfy { k, x in
                !k.isEmpty && ((x is String && !(x is NSNumber))
                    || (!RigPluginSession.isBool(x) && ((x as? NSNumber)?.doubleValue.isFinite ?? false)))
            }
        default:
            return false
        }
    }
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
        case hostResult(id: Any, ok: Bool, value: Any?, error: [String: Any]?)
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
    ]
    /// Answered here, in this file or by the runner (storage): PL2's own methods.
    static let builtIn: Set<String> = ["rig.info", "settings.get", "storage.get", "storage.set", "status.set",
                                       "ui.notify", "rig.act"]
    static let migrateId = "rig.migrate"

    let manifest: RigPluginManifest
    let limits: RigPluginLimits
    let rigVersion: String
    /// Methods a later lane answers (RigPlugins.extraMethods' names); the rest of `methods` say unknown-method.
    let extraMethods: Set<String>
    /// What the user stored (PL4), with the version it was stored under; nil: never stored (the defaults).
    let stored: RigPluginSettingsRecord?
    /// The values for `welcome` / `settings.get`: set at hello (after a migration, if one runs).
    private(set) var settings: [String: Any]
    /// Grants for `welcome` (PL3: the picked handles).
    let grants: [String: Any]

    private(set) var helloed = false
    private(set) var welcomed = false
    private(set) var ended = false
    private(set) var sandboxChecked = false
    private var messages: RigTokenBucket
    private var act: RigTokenBucket
    private var panic: RigTokenBucket
    private var heavy: RigTokenBucket
    private var progressBucket: RigTokenBucket
    private var logBucket: RigTokenBucket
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
    private var hostCalls = Set<String>()
    /// Counters for the self-test and Settings (PL4).
    private(set) var stats: [String: Int] = [:]
    private(set) var lastStatus: (state: String, text: String)?

    init(manifest: RigPluginManifest, limits: RigPluginLimits, rigVersion: String, extraMethods: Set<String> = [],
         stored: RigPluginSettingsRecord? = nil, grants: [String: Any] = [:]) {
        self.manifest = manifest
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
        badWindow = RigEventWindow(window: limits.misbehaviourWindow)
        deniedWindow = RigEventWindow(window: limits.misbehaviourWindow)
        limitedWindow = RigEventWindow(window: limits.misbehaviourWindow)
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
            // network outside the content rule list and the CSP (WebRTC's ICE, WebTransport) must be off, else the
            // run never starts (fail closed; RigPluginRunner turns them off)
            sandboxChecked = true
            let open = ["rtc", "wt", "md"].filter { (f[$0] as? String ?? "?") != "undefined" }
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
        if text.utf8.count > limits.maxMessageBytes { return misbehaved("message", "too-large", now) }
        if !messages.take(now) {
            // a call learns why; anything else is dropped
            let id = Self.callId(text)
            let answer = id.map { [Output.send(error($0, "rate-limited", "over 100 messages a second"))] } ?? []
            return limitedHit(now, 1) + answer
        }
        guard let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else {
            return misbehaved("message", "invalid", now)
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
            guard let st = m["state"] as? String, Self.statusStates.contains(st) else {
                return misbehaved(t, "invalid", now)
            }
            let txt = RigPluginText.display(redacted(m["text"] as? String ?? ""), max: limits.statusMaxChars)
            lastStatus = (st, txt)
            return [.status(state: st, text: txt)]
        case "progress":
            guard progressBucket.take(now) else { bump("progressDropped"); return [] } // §12: at most 10/s
            guard let st = m["state"] as? String, ["scanning", "importing", "done", "failed", "cancelled"].contains(st)
            else { return misbehaved(t, "invalid", now) }
            var p = m
            p.removeValue(forKey: "v")
            p.removeValue(forKey: "t")
            return [.progress(p)]
        case "log":
            guard logBucket.take(now) else { bump("logDropped"); return [] }
            let level = (m["level"] as? String).flatMap { Self.logLevels.contains($0) ? $0 : nil } ?? "info"
            return [.log(level: level, text: RigPluginText.display(redacted(m["text"] as? String ?? ""),
                                                                   max: limits.logMaxChars))]
        case "pong":
            if let n = (m["n"] as? NSNumber)?.intValue, let p = pendingPing, n == p.n { pendingPing = nil }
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
            hostCalls.insert(Self.migrateId)
            let args: [String: Any] = ["from": st.version, "to": manifest.settingsVersion, "values": st.values]
            return [.send(["v": 1, "t": "call", "id": Self.migrateId, "method": "settings.migrate", "args": args]),
                    .migrating]
        }
        return welcome()
    }

    private func welcome() -> [Output] {
        welcomed = true
        let welcome: [String: Any] = ["v": 1, "t": "welcome", "api": RigPluginAPI.version, "rig": rigVersion,
                                      "grants": grants, "settings": settings, "limits": limits.welcomeLimits]
        return [.send(welcome), .ready]
    }

    /// settings.migrate failed or timed out (§5.3): the stored values that fit the new fields, defaults for the rest
    /// (already `settings`), nothing stored, then welcome.
    func migrateTimedOut() -> [Output] {
        guard migrating, !ended else { return [] }
        migrating = false
        hostCalls.remove(Self.migrateId)
        bump("migrateFailed")
        return [.refused(what: "settings.migrate", code: "timeout")] + welcome()
    }

    /// PL1 review S3: a result answers a call the host made, once. The host's ids are strings ("rig.<n>"), and ids
    /// compare by JSON type and value, so `1` never answers "1"; an unknown or repeated id is `invalid` (counted).
    private func result(_ m: [String: Any], _ now: TimeInterval) -> [Output] {
        guard let id = m["id"] as? String, !(m["id"] is NSNumber), let ok = m["ok"], Self.isBool(ok) else {
            return misbehaved("result", "invalid", now)
        }
        let key = id
        guard hostCalls.remove(key) != nil else { return misbehaved("result", "invalid", now) }
        let okv = (ok as? Bool) == true
        if key == Self.migrateId && migrating {
            migrating = false
            if okv, let v = (m["value"] as? [String: Any])?["values"] as? [String: Any] {
                settings = RigPluginSettings.fit(v, manifest)
                return [.storeSettings(RigPluginSettingsRecord(version: manifest.settingsVersion, values: settings))]
                    + welcome()
            }
            bump("migrateFailed")
            return [.refused(what: "settings.migrate", code: "failed")] + welcome()
        }
        return [.hostResult(id: id, ok: okv, value: m["value"], error: m["error"] as? [String: Any])]
    }

    /// A host → plugin call (PL3 importer.scan / .import / .cancel, PL7 action.invoke): the message to send; its
    /// result comes back as `.hostResult` with the same id.
    func call(_ method: String, _ args: [String: Any]) -> [String: Any] {
        hostSeq += 1
        let id = "rig.\(hostSeq)"
        hostCalls.insert(id)
        return ["v": 1, "t": "call", "id": id, "method": method, "args": args]
    }

    private func call(_ m: [String: Any], _ now: TimeInterval) -> [Output] {
        guard let id = Self.validId(m["id"]), let method = m["method"] as? String else {
            return misbehaved("call", "invalid", now)
        }
        let args = m["args"]
        if args != nil && !(args is [String: Any]) {
            return [.send(error(id, "invalid", "args must be an object"))]
        }
        guard welcomed else { return [.send(error(id, "invalid", "wait for welcome before calling"))] }
        // api.md §11.1: unknown-method is "no such method, or not for this kind"
        guard let spec = Self.methods[method], spec.kind == nil || spec.kind == manifest.kind else {
            bump("unknownMethod")
            let why = "\(method) is not a \(manifest.kind.rawValue) method of plugin API \(RigPluginAPI.version)"
            return [.send(error(id, "unknown-method", why)),
                    .refused(what: method, code: "unknown-method")]
        }
        // §3.3: the checks run here, never in the plugin. A permission the manifest doesn't declare is `no-permission`
        // and counts toward the probing limit (§4.5)
        if let p = spec.permission, !has(p) { return denied(id, method, now) }
        if !Self.builtIn.contains(method) {
            if extraMethods.contains(method) { return [.hostCall(callId: id, method: method, args: args)] }
            return [.send(error(id, "unknown-method", "\(method) is not available in this Worship Rig yet")),
                    .refused(what: method, code: "unknown-method")]
        }
        let a = args as? [String: Any] ?? [:]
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
            if let t = a["text"], !(t is String) || (t as? String ?? "").count > limits.statusMaxChars {
                return [.send(error(id, "invalid", "status.set text is a string of at most 80 characters"))]
            }
            let txt = RigPluginText.display(redacted(a["text"] as? String ?? ""), max: limits.statusMaxChars)
            lastStatus = (st, txt)
            return [.status(state: st, text: txt), .send(ok(id, NSNull()))]
        case "ui.notify":
            guard let txt = a["text"] as? String, !txt.isEmpty, txt.count <= limits.statusMaxChars else {
                return [.send(error(id, "invalid", "ui.notify {text}: 1 to 80 characters"))]
            }
            if let l = lastNotify, now - l < limits.notifyEvery {
                return limitedHit(now, 1) + [.send(error(id, "rate-limited", "one notice every 10 s"))]
            }
            lastNotify = now
            let shown = RigPluginText.display(redacted(txt), max: limits.statusMaxChars)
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
        bump("acts")
        return [.act(callId: id, name: name, args: a["args"] as? [Any] ?? [])]
    }

    /// The main page's answer to an `.act` (remote-host's ack {ok, ret?, error?}, or nil when it never came).
    func actResult(callId: Any, ack: [String: Any]?) -> [Output] {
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

    /// The values of this plugin's `secret` settings (never logged or shown: N6).
    var secretValues: [String] {
        manifest.settings.compactMap { f in
            guard f["type"] as? String == "secret", let k = f["key"] as? String else { return nil }
            return settings[k] as? String
        }
    }

    private func redacted(_ s: String) -> String { RigPluginText.redact(s, secretValues) }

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

    private func limitedHit(_ now: TimeInterval, _ n: Int) -> [Output] {
        bump("rateLimited", n)
        var out: [Output] = [.refused(what: "rate", code: "rate-limited")]
        if !ended && limitedWindow.add(now, n) >= limits.rateLimitedMax {
            ended = true
            out.append(.end(reason: "\(limits.rateLimitedMax) rate-limited messages in a minute", suspend: true))
        }
        return out
    }

    func ok(_ id: Any, _ value: Any) -> [String: Any] { ["v": 1, "t": "result", "id": id, "ok": true, "value": value] }

    func error(_ id: Any, _ code: String, _ message: String) -> [String: Any] {
        ["v": 1, "t": "result", "id": id, "ok": false,
         "error": ["code": RigPluginError.codes.contains(code) ? code : "failed", "message": message]]
    }

    /// A call id (api.md §8.2): a string of 1-64 characters or an integer >= 0 (echoed back as sent).
    static func validId(_ v: Any?) -> Any? {
        if let s = v as? String, !(v is NSNumber), (1...64).contains(s.unicodeScalars.count) { return s }
        if isInt(v), let n = v as? NSNumber, n.doubleValue >= 0, n.doubleValue <= 9_007_199_254_740_991 { return n }
        return nil
    }

    /// The id of a call, found without trusting the rest (for the rate-limited answer); nil if it isn't a call.
    static func callId(_ text: String) -> Any? {
        guard text.utf8.count <= 64 * 1024,
              let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              m["t"] as? String == "call" else { return nil }
        return validId(m["id"])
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
