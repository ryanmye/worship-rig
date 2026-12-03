// Plugin API 1.0, the integration kind (lane PL7, Rig 2.1 draft: PLUGINS-PROPOSAL §3.2, §3.3, §3.7, §4.2).
// macOS only.
// UNBUILT on Linux (compiled by mac-check). Everything here exists only behind the developer switch:
// RigHost.attachPlugins makes one only when RigPlugins exists.
//
//   rig.get {what}         ─▶ RigPluginSession (topic ∈ permissions.read, 2/s) ─▶ here ─▶ the main page:
//                             __rigShell.pluginState(from, {op:'get'}) (plugin-actions.js: remote-host's feed)
//   rig.subscribe {topics} ─▶ the session (topics, its bucket) ─▶ here: the union of every run's topics goes to
//                             the page ({op:'watch'}); the page pushes each change back (rigShell `pluginStateEvent`),
//                             and each subscribed run gets `state.<topic>`, at most 20 a second per topic
//                             (RigTopicCoalescer: at once, then the latest value at the end of the 50 ms)
//   net.ws.* / net.http    ─▶ the session (50/s, 1/s) ─▶ the run's RigPluginNet (the broker: entries, DNS,
//                             scope)
//   rig.act                PL2's path, unchanged (the session's `actions` grant and buckets, then remote-host)
//
// A run is one view of one plugin (its runSession): when it ends (stopped, failed, suspended, restarting) its sockets
// close and its topics are dropped from the watch. welcome's `grants` for an integration: `read` is its topics, and
// every other key repeats the manifest's permission (api.md §8.2).
#if os(macOS)
import Foundation
import WebKit

final class RigPluginIntegrations: NSObject, RigShellFeature {
    let methods: [String] = ["pluginStateEvent"]
    weak var plugins: RigPlugins?
    var netLimits = RigNetLimits()
    /// The self-test's seams (a fake DNS, loopback standing in for the LAN); set only through `selfTestNet`.
    private(set) var hooks = RigNetHooks()
    private let clock0 = Date()
    private var now: TimeInterval { Date().timeIntervalSince(clock0) }

    final class Run {
        let session: Int
        let net: RigPluginNet
        var topics = Set<String>()
        var coalescer = RigTopicCoalescer()
        init(session: Int, net: RigPluginNet) {
            self.session = session
            self.net = net
        }
    }

    private var runs: [String: Run] = [:]
    /// The topics the main page watches now (the union of every run's).
    private var watched = Set<String>()
    /// The latest value of each watched topic (from the page's last push or watch answer).
    private var latest: [String: Any] = [:]
    /// For the self-test and LANE.md.
    private(set) var stats: [String: Int] = [:]
    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }

    static let netMethods = ["net.ws.open", "net.ws.send", "net.ws.close", "net.http"]

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        attach(plugins)
    }

    /// The self-test only (RigHost.selfTest set): a fake DNS and 127.0.0.1 as a LAN address. A host that isn't the
    /// self-test's refuses, so the app can never run with them.
    @discardableResult
    func selfTestNet(_ h: RigNetHooks, limits: RigNetLimits? = nil) -> Bool {
        guard plugins?.host?.selfTest != nil else { return false }
        hooks = h
        if let limits { netLimits = limits }
        return true
    }

    private func attach(_ p: RigPlugins) {
        for m in ["rig.get", "rig.subscribe"] + Self.netMethods {
            p.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
        // PL3 set these for importers; chained, so each kind answers its own
        let grants = p.grantsFor
        p.grantsFor = { [weak self] pl in
            if pl.manifest.kind == .integration { return self?.grantsFor(pl) ?? [:] }
            return grants?(pl) ?? [:]
        }
        let events = p.runEvent
        p.runEvent = { [weak self] r, name in
            events?(r, name)
            self?.runEvent(r, name)
        }
    }

    /// welcome.grants for an integration: `read` = its topics, the other keys as the manifest asks (api.md §8.2).
    func grantsFor(_ p: RigInstalledPlugin) -> [String: Any] {
        var g: [String: Any] = [:]
        for (k, v) in p.manifest.permissions { g[k] = v }
        g["read"] = (p.manifest.permissions["read"] as? [Any] ?? []).compactMap { $0 as? String }
        return g
    }

    // MARK: runs

    /// This view's run (a new one when the runner made a new view: its runSession changed).
    private func run(_ r: RigPluginRunner) -> Run {
        if let x = runs[r.id], x.session == r.runSession { return x }
        endRun(r.id)
        let id = r.id
        let net = RigPluginNet(pluginId: id, net: r.plugin.manifest.permissions["net"] as? [Any] ?? [],
                               limits: netLimits, hooks: hooks,
                               settings: { [weak r] in r?.session?.settings ?? [:] },
                               event: { [weak self, weak r] name, data in
                                   guard let self, let r else { return }
                                   self.send(r, name, data)
                               })
        let x = Run(session: r.runSession, net: net)
        runs[id] = x
        return x
    }

    private func runEvent(_ r: RigPluginRunner, _ name: String) {
        switch name {
        case "stopped", "failed", "suspended", "restarting":
            endRun(r.id)
        case "stopping":
            // api.md §6: once `stop` went out nothing new runs; the sockets close now (no event follows)
            runs[r.id]?.net.closeAll()
        default:
            break
        }
    }

    private func endRun(_ id: String) {
        guard let x = runs.removeValue(forKey: id) else { return }
        x.net.closeAll()
        if !x.topics.isEmpty { rewatch() }
    }

    /// The broker of a plugin's current run (the self-test and Settings › Plugins read it).
    func net(_ id: String) -> RigPluginNet? { runs[id]?.net }

    /// An event to the plugin, if `r` still runs the view it came from.
    private func send(_ r: RigPluginRunner, _ name: String, _ data: Any) {
        guard let x = runs[r.id], x.session == r.runSession, r.state == .running || r.state == .stopping else { return }
        r.deliver(["v": 1, "t": "event", "name": name, "data": data])
    }

    // MARK: methods

    private func call(_ r: RigPluginRunner, _ method: String, _ a: [String: Any],
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        // pl7-security-midway N6: a run is made only for a running view, whatever the session already refused
        guard r.state == .running else {
            return done(.failure(RigPluginCallError(code: "stopped", message: "the plugin is not running")))
        }
        let x = run(r)
        switch method {
        case "rig.get":
            let what = a["what"] as? String ?? ""
            bump("gets")
            page(["op": "get", "what": what], read: topics(r)) { v in
                guard let v, (v["ok"] as? Bool) == true else {
                    let code = RigPluginError.code(v?["error"] as? String)
                    return done(.failure(RigPluginCallError(code: code, message: "rig.get \(what): \(code)")))
                }
                done(.success(v["value"] ?? NSNull()))
            }
        case "rig.subscribe":
            let want = Set((a["topics"] as? [Any] ?? []).compactMap { $0 as? String }).intersection(topics(r))
            let fresh = want.subtracting(x.topics)
            x.topics.formUnion(want)
            bump("subscribes")
            rewatch { [weak self, weak r] in
                // api.md §9.4: from now on, `state.<topic>`; each new topic's value now comes first
                guard let self, let r else { return }
                for t in fresh.sorted() where self.latest[t] != nil { self.offer(r, x, t) }
            }
            done(.success(NSNull()))
        case "net.ws.open":
            x.net.wsOpen(a, done)
        case "net.ws.send":
            x.net.wsSend(a, done)
        case "net.ws.close":
            x.net.wsClose(a, done)
        case "net.http":
            x.net.http(a, now: now, done)
        default:
            done(.failure(RigPluginCallError(code: "unknown-method", message: method)))
        }
    }

    private func topics(_ r: RigPluginRunner) -> [String] {
        (r.plugin.manifest.permissions["read"] as? [Any] ?? []).compactMap { $0 as? String }
    }

    // MARK: state (the main page)

    /// The union of every live run's topics, told to the page when it changed; the values it answers are the latest.
    private func rewatch(_ then: (() -> Void)? = nil) {
        let want = runs.values.reduce(into: Set<String>()) { $0.formUnion($1.topics) }
        guard want != watched else { then?(); return }
        watched = want
        latest = latest.filter { want.contains($0.key) }
        page(["op": "watch", "topics": want.sorted()], read: []) { [weak self] v in
            guard let self else { return }
            for (t, val) in (v?["values"] as? [String: Any] ?? [:]) where self.watched.contains(t) {
                self.latest[t] = val
            }
            then?()
        }
    }

    private func page(_ req: [String: Any], read: [String], _ done: @escaping ([String: Any]?) -> Void) {
        guard let wv = plugins?.host?.webView else { return done(nil) }
        var answered = false
        let once = { (v: [String: Any]?) in
            guard !answered else { return }
            answered = true
            done(v)
        }
        let limit = plugins?.limits.actTimeout ?? 10
        DispatchQueue.main.asyncAfter(deadline: .now() + limit) { once(nil) }
        // `from` is made here (the granted topics), never by the plugin
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; if (!s || typeof s.pluginState !== 'function') return null; "
                + "return await s.pluginState(from, req);",
            arguments: ["from": ["read": read], "req": req], in: nil, in: .page) { r in
            if case .success(let v) = r { once(v as? [String: Any]) } else { once(nil) }
        }
    }

    /// `topic` changed (or was just subscribed to): each run that subscribed gets it now or at the end of its 50 ms.
    private func fanOut(_ topic: String) {
        guard let pl = plugins else { return }
        for (id, x) in runs where x.topics.contains(topic) {
            guard let r = pl.runner(id) else { continue }
            offer(r, x, topic)
        }
    }

    private func offer(_ r: RigPluginRunner, _ x: Run, _ topic: String) {
        switch x.coalescer.offer(topic, now: now) {
        case .now:
            emit(r, x, topic)
        case .later(let s):
            bump("coalesced")
            DispatchQueue.main.asyncAfter(deadline: .now() + s) { [weak self, weak r] in
                guard let self, let r, let cur = self.runs[r.id], cur === x else { return }
                x.coalescer.fire(topic, now: self.now)
                self.emit(r, x, topic)
            }
        case .waiting:
            bump("coalesced")
        }
    }

    private func emit(_ r: RigPluginRunner, _ x: Run, _ topic: String) {
        guard x.topics.contains(topic), let v = latest[topic] else { return }
        bump("events")
        send(r, "state.\(topic)", v)
    }

    // MARK: rigShell (the main page; registered only with the switch on)

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "pluginStateEvent":
            guard let t = body["topic"] as? String, watched.contains(t) else { return reply(["ok": false], nil) }
            latest[t] = body["value"] ?? NSNull()
            bump("pushes")
            fanOut(t)
            reply(["ok": true], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}
#endif
