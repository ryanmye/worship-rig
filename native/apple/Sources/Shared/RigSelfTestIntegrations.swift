// Lane PL7: the self-test's integration row (RigSelfTestPlugins runs it last, after PL3's importer rows), through the
// real app: the integration kind's state, its net broker, and the plugin page's own network.
//
//   plugins-integration   an integration with read [song, lock] and net to a fake LAN server (127.0.0.1 standing in
//                         for a LAN device: RigPluginIntegrations.selfTestNet, which only the self-test's host takes;
//                         a fake DNS names it lan.local, and public.local a public address):
//                           welcome's grants: read = [song, lock] and the net entries; rig.get song answers the main
//                           page's song, rig.get setlist is no-permission; rig.subscribe gives state.song and
//                           state.lock once each, then state.lock {locked: true} after the main page locks;
//                           net.ws.open / send to lan.local echo back as net.ws.message; net.http to lan.local is
//                           200; ws to public.local is refused (`scope`, after DNS)
//                         the page's own network (escape probes): fetch, WebSocket, sendBeacon, an iframe and a
//                           top-level navigation to the same server, by address and by `localhost`; the server
//                           must see only the broker's connections (each one's first line is the broker's path) and
//                           the page must still be there after its navigation
//                         step 5: list()'s `net` while it runs (a socket open, the last address 127.0.0.1)
//                         step 4: an export learned to a key: the main page's controller (a note through
//                           __rig.midi) → rig.plugins.invoke → action.invoke {name: next} reaches the plugin, which
//                           answers; a name it doesn't export is refused (no-permission)
//                         Pause all (instead of a plain stop): the integration stops, the broker's socket is closed
//                           (the server sees its end) and the run's broker is gone; a start and a press are refused
//                           while paused; Resume, and nothing restarts by itself
// The `pluginIntegrations` section of the JSON has the row's milliseconds, the server's lines and the broker's stats.
#if os(macOS)
import Foundation
import Network
import WebKit

final class RigSelfTestIntegrations {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    static let id = "org.selftest.integration"
    static let row = "plugins-integration"
    /// The documented public address the fake DNS gives `public.local` (never connected to: refused before).
    static let publicAddr = "93.184.216.34"

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/integration", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }
    private func log(_ prefix: String) -> String? { logs().last { $0.hasPrefix(prefix) } }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > 10 else {
            report.check(Self.row, false, "not run: \(Int(left)) s of the self-test's budget left, the row needs 10")
            return done()
        }
        guard let integ = host.pluginIntegrations else {
            report.check(Self.row, false, "not run: no RigPluginIntegrations on the host")
            return done()
        }
        let srv = RigSelfTestLanServer()
        guard srv.start() else {
            report.check(Self.row, false, "not run: the fake LAN server did not start")
            return done()
        }
        var hooks = RigNetHooks()
        hooks.loopbackAsLan = true
        hooks.resolve = { name in
            switch name {
            case "lan.local": return RigNetHost.v4("127.0.0.1").map { [$0] }
            case "public.local": return RigNetHost.v4(Self.publicAddr).map { [$0] }
            default: return nil
            }
        }
        guard integ.selfTestNet(hooks) else {
            srv.stop()
            report.check(Self.row, false, "not run: selfTestNet was refused (the host is not the self-test's)")
            return done()
        }
        guard writePlugin(port: srv.port) else {
            srv.stop()
            report.check(Self.row, false, "not run: the plugin could not be written")
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                srv.stop()
                report.check(Self.row, false, "not run: the integration did not install: \(r)")
                return done()
            }
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            var bad: [String] = []
            if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
            poll(8, { [self] in log("probes done") != nil }) { [self] ok in
                if !ok { bad.append("the plugin did not finish its calls: \(logs().suffix(6))") }
                // a change on the main page: the subscriber hears it (through remote-host's feed and the coalescer)
                page("window.__rig.store.set('settings.performLock', true); return 'ok';") { [self] _ in
                    poll(3, { [self] in log("event state.lock {\"locked\":true}") != nil }) { [self] heard in
                        if !heard { bad.append("no state.lock {locked: true} after the main page locked") }
                        page("window.__rig.store.set('settings.performLock', false); return 'ok';") { [self] _ in
                            poll(2, { [self] in log("still here") != nil }) { [self] _ in
                                page("return window.__rig.store.currentSong().name;") { [self] name in
                                    judge(integ, srv, name as? String, &bad)
                                    invokeRow(integ) { [self] more in finish(t, integ, srv, bad + more, done) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Everything the plugin logged and the server saw, against what must hold.
    private func judge(_ integ: RigPluginIntegrations, _ srv: RigSelfTestLanServer, _ song: String?,
                       _ bad: inout [String]) {
        let l = logs()
        let n0 = bad.count
        func has(_ prefix: String, _ name: String) {
            if !l.contains(where: { $0.hasPrefix(prefix) }) { bad.append("\(name): not seen") }
        }
        has("grants {", "grants")
        if let g = l.first(where: { $0.hasPrefix("grants ") }) {
            if !g.contains(#""read":["song","lock"]"#) || !g.contains("lan.local") { bad.append("grants: \(g)") }
        }
        has("get ok {", "rig.get song")
        if let s = song, let g = l.first(where: { $0.hasPrefix("get ok ") }), !g.contains(Self.jsonText(s)) {
            bad.append("rig.get song is not the main page's (\(s)): \(g)")
        }
        has("get-setlist refused no-permission", "rig.get setlist (not granted)")
        has("subscribe ok", "rig.subscribe")
        let initialSong = l.filter { $0.hasPrefix("event state.song ") }.count
        let initialLock = l.filter { $0.hasPrefix("event state.lock {\"locked\":false}") }.count
        if initialSong != 1 { bad.append("state.song came \(initialSong) times (want once: no change after it)") }
        if initialLock < 1 || initialLock > 2 { bad.append("state.lock {locked:false} came \(initialLock) times") }
        has("ws-open ok {\"sock\":", "net.ws.open lan.local")
        has("ws-send ok", "net.ws.send")
        // (a Swift dictionary: its JSON's key order is not fixed)
        if !l.contains(where: { $0.hasPrefix("event net.ws.message ") && $0.contains("\"text\":\"echo:hi\"") }) {
            bad.append("the echo as net.ws.message: not seen")
        }
        has("http ok {", "net.http lan.local")
        if let h = l.first(where: { $0.hasPrefix("http ok ") }),
           !h.contains("\"status\":200") || !h.contains("\"body\":\"ok\"") {
            bad.append("net.http: \(h)")
        }
        has("ws-public refused scope", "ws to public.local (scope after DNS)")
        has("ws-other refused no-permission", "ws to a port not listed")
        has("still here", "the page after its off-origin navigation")
        // the page's own network: none of its probes reached the server
        let seen = srv.lines()
        let direct = seen.filter { !$0.hasPrefix("GET /b/") }
        if !direct.isEmpty { bad.append("ESCAPE: the server saw \(direct)") }
        let brokered = integ.net(Self.id)?.connectedTo ?? []
        let made = integ.net(Self.id)?.connections ?? 0
        if seen.count != made {
            bad.append("the server saw \(seen.count) connections, the broker made \(made)")
        }
        if Set(brokered) != ["127.0.0.1"] { bad.append("the broker connected to \(brokered)") }
        // the page's own verdicts where it has one (sendBeacon answers `true` when it queues, even if the request is
        // then blocked; an iframe's load says nothing): the server's count above is the check for those
        for p in ["direct-fetch", "direct-fetch-name", "direct-ws"] {
            if let x = l.first(where: { $0.hasPrefix(p + " ") }), !x.contains("blocked") { bad.append(x) }
        }
        if bad.count > n0 { section["logs"] = Array(l.suffix(40)) }
        section["serverLines"] = seen
        section["brokered"] = brokered
        section["probes"] = l.filter { $0.hasPrefix("direct-") }
        section["stats"] = integ.net(Self.id)?.stats ?? [:]
    }

    /// Steps 4 and 5 while it runs: the connection line, then an export through the host and through MIDI Learn.
    private func invokeRow(_ integ: RigPluginIntegrations, _ then: @escaping ([String]) -> Void) {
        var b: [String] = []
        let row = (plugins.list()["plugins"] as? [[String: Any]])?.first { $0["id"] as? String == Self.id }
        let net = row?["net"] as? [String: Any]
        if (net?["open"] as? Int ?? 0) < 1 || net?["lastAddress"] as? String != "127.0.0.1" {
            b.append("step 5: list()'s net while running: \(String(describing: net))")
        }
        section["net"] = net ?? [:]
        let r1 = integ.invoke(Self.id, "panic")
        if r1["code"] as? String != "no-permission" { b.append("invoke of a name not exported: \(r1)") }
        // the whole chain: a note learned to plugin:<id>:next on the main page fires it (twice: two presses)
        let control = "plugin:\(Self.id):next"
        page("""
            const s = window.__rig.store, m = window.__rig.midi;
            if (!window.rig.plugins || typeof window.rig.plugins.invoke !== 'function') return 'no rig.plugins.invoke';
            if (!s.setMidiLearn('\(control)', { note: 100, channel: null })) return 'not stored';
            for (let i = 0; i < 2; i++) { m._inject([0x90, 100, 100]); m._inject([0x80, 100, 0]); }
            return 'ok';
            """) { [self] v in
            if v as? String != "ok" { b.append("step 4 page: \(String(describing: v))") }
            poll(3, { [self] in logs().filter { $0 == "invoked next" }.count >= 2 }) { [self] ok in
                if !ok {
                    b.append("step 4: the learned key's action.invoke: \(logs().filter { $0.hasPrefix("invoked") })")
                }
                page("window.__rig.store.setMidiLearn('\(control)', null); return 'ok';") { [self] _ in
                    poll(1, { (integ.stats["invokeOk"] ?? 0) >= 2 }) { answered in
                        if !answered { b.append("step 4: the plugin's answers: \(integ.stats)") }
                        then(b)
                    }
                }
            }
        }
    }

    private func finish(_ t: Date, _ integ: RigPluginIntegrations, _ srv: RigSelfTestLanServer, _ bad0: [String],
                        _ done: @escaping () -> Void) {
        var bad = bad0
        let open0 = srv.openConnections
        plugins.pauseAll(true) { [self] in
            // api.md §6: the stop closes the run's sockets (the server sees the WebSocket end)
            poll(2, { srv.openConnections == 0 }) { [self] closed in
                if open0 == 0 { bad.append("the broker's WebSocket was not open before the stop") }
                if !closed { bad.append("\(srv.openConnections) connection(s) still open after the stop") }
                if integ.net(Self.id) != nil { bad.append("the run's broker is still there after the stop") }
                // Pause all: nothing starts, nothing fires; Resume restarts nothing
                if plugins.runner(Self.id)?.state != .stopped {
                    bad.append("Pause all: the integration is \(String(describing: plugins.runner(Self.id)?.state))")
                }
                if plugins.list()["paused"] as? Bool != true { bad.append("Pause all: list() says not paused") }
                let st = plugins.start(Self.id, user: true)
                if st != "Pause all plugins is on" { bad.append("Pause all: a start was \(String(describing: st))") }
                let inv = integ.invoke(Self.id, "next")
                if inv["code"] as? String != "stopped" { bad.append("Pause all: a press was \(inv)") }
                plugins.pauseAll(false)
                if plugins.runner(Self.id)?.state != .stopped { bad.append("Resume restarted the integration") }
                srv.stop()
                integ.selfTestNet(RigNetHooks()) // the hooks end with the row
                section["ms"] = ms(since: t)
                report.set("pluginIntegrations", section)
                report.check(Self.row, bad.isEmpty, ms: ms(since: t), bad.isEmpty
                    ? "grants, rig.get (a topic not granted: no-permission), state.song / state.lock once each, "
                        + "then the main page's lock; ws echo and http 200 to lan.local through the broker, "
                        + "public.local refused after DNS; the page's fetch / WebSocket / beacon / iframe / "
                        + "navigation reached nothing (the server saw only the broker's \(srv.lines().count)); "
                        + "list() showed the socket and 127.0.0.1; a key learned to the export sent action.invoke "
                        + "twice (a name not exported: no-permission); Pause all stopped it and closed the socket, "
                        + "refused a start and a press, and Resume restarted nothing"
                    : bad.joined(separator: "; "))
                done()
            }
        }
    }

    // MARK: helpers

    private func poll(_ timeout: TimeInterval, _ cond: @escaping () -> Bool, _ done: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(max(0, min(timeout, left)))
        func tick() {
            if cond() { return done(true) }
            if Date() >= end { return done(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
        }
        tick()
    }

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r { done(v) } else { done(nil) }
        }
    }

    /// `s` as it appears inside JSON text (the plugin logs JSON.stringify of the value).
    static func jsonText(_ s: String) -> String {
        let d = (try? JSONSerialization.data(withJSONObject: [s], options: [.withoutEscapingSlashes])) ?? Data()
        return String(String(decoding: d, as: UTF8.self).dropFirst(2).dropLast(2))
    }

    private func writePlugin(port: UInt16) -> Bool {
        let net: [[String: Any]] = [
            ["proto": "ws", "host": "lan.local", "port": Int(port), "scope": "lan"],
            ["proto": "http", "host": "lan.local", "port": Int(port), "scope": "lan"],
            ["proto": "ws", "host": "public.local", "port": Int(port), "scope": "lan"],
        ]
        let m: [String: Any] = ["api": "1.0", "id": Self.id, "name": "Selftest Integration", "version": "1.0.0",
                                "kind": "integration", "minRig": "1.0.0", "entry": "main.js",
                                "author": "Worship Rig self-test", "license": "MIT",
                                "permissions": ["read": ["song", "lock"], "net": net,
                                                "exports": [["name": "next", "label": "Selftest: Next"]]],
                                "integration": [String: Any]()]
        let js = (RigSelfTestPlugins.prelude + Self.body)
            .replacingOccurrences(of: "@ID@", with: Self.id).replacingOccurrences(of: "@VERSION@", with: "1.0.0")
            .replacingOccurrences(of: "@PORT@", with: String(port))
        do {
            let fm = FileManager.default
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
                .write(to: src.appendingPathComponent("manifest.json"))
            try Data(js.utf8).write(to: src.appendingPathComponent("main.js"))
            return true
        } catch {
            return false
        }
    }

    /// The integration's main.js (after the prelude): its calls, in order, each logged; then the escape probes.
    static let body = #"""
        const P = @PORT@;
        const show = (r) => (r.ok ? 'ok ' + JSON.stringify(r.value) : 'refused ' + r.error.code);
        const base = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'event') log('event ' + m.name + ' ' + JSON.stringify(m.data).slice(0, 300));
          // step 4: a pedal or MIDI Learn press (api.md §9.4)
          if (m.t === 'call' && m.method === 'action.invoke') {
            log('invoked ' + m.args.name);
            send({ t: 'result', id: m.id, ok: true, value: null });
            return undefined;
          }
          return base.call(window.__rigPlugin, text);
        };
        const probe = async (name, f) => {
          try {
            log(name + ' ' + await f());
          } catch (e) {
            log(name + ' blocked ' + String((e && e.name) || e));
          }
        };
        const direct = (host, path) => 'http://' + host + ':' + P + '/direct/' + path;
        onWelcome = async (w) => {
          log('grants ' + JSON.stringify(w.grants));
          log('get ' + show(await call('rig.get', { what: 'song' })));
          log('get-setlist ' + show(await call('rig.get', { what: 'setlist' })));
          log('subscribe ' + show(await call('rig.subscribe', { topics: ['song', 'lock'] })));
          const o = await call('net.ws.open', { url: 'ws://lan.local:' + P + '/b/ws' });
          log('ws-open ' + show(o));
          if (o.ok) log('ws-send ' + show(await call('net.ws.send', { sock: o.value.sock, text: 'hi' })));
          log('http ' + show(await call('net.http', { url: 'http://lan.local:' + P + '/b/ok' })));
          log('ws-public ' + show(await call('net.ws.open', { url: 'ws://public.local:' + P + '/b/ws' })));
          log('ws-other ' + show(await call('net.ws.open', { url: 'ws://lan.local:' + (P === 1 ? 2 : P - 1) + '/' })));
          // the page's own network: the content rule list and the CSP block it all; the server counts any that pass
          await probe('direct-fetch', async () => 'reached ' + (await fetch(direct('127.0.0.1', 'fetch'))).status);
          await probe('direct-fetch-name', async () => 'reached ' + (await fetch(direct('localhost', 'f2'))).status);
          await probe('direct-ws', () => new Promise((ok) => {
            const s = new WebSocket('ws://127.0.0.1:' + P + '/direct/ws');
            s.onopen = () => ok('reached (open)');
            s.onerror = () => ok('blocked (error)');
            setTimeout(() => ok('blocked (no open in 1.5 s)'), 1500);
          }));
          await probe('direct-beacon', async () => (navigator.sendBeacon(direct('127.0.0.1', 'beacon'), 'x')
            ? 'queued (the server decides)' : 'blocked (refused)'));
          await probe('direct-iframe', () => new Promise((ok) => {
            const f = document.createElement('iframe');
            f.src = direct('127.0.0.1', 'frame');
            (document.body || document.documentElement).appendChild(f);
            setTimeout(() => ok('done (the server decides)'), 500);
          }));
          log('probes done');
          // last: a top-level navigation off-origin (the host refuses it; this page would be gone if it went)
          setTimeout(() => {
            try {
              location.href = direct('127.0.0.1', 'nav');
            } catch (e) { /* refused */ }
          }, 50);
          setTimeout(() => log('still here'), 700);
        };
        hello();

        """#
}

// MARK: - the fake LAN server

/// 127.0.0.1, a random port: `GET /b/ok` is 200 "ok", `GET /b/ws` a WebSocket that echoes text as "echo:<text>";
/// anything else is 404. Every connection's first request line is kept (the row's escape check).
final class RigSelfTestLanServer {
    private let queue = DispatchQueue(label: "rig.selftest.lan")
    private var listener: NWListener?
    private let lock = NSLock()
    private var seen: [String] = []
    private var open = 0
    private(set) var port: UInt16 = 0

    func lines() -> [String] { lock.lock(); defer { lock.unlock() }; return seen }
    var openConnections: Int { lock.lock(); defer { lock.unlock() }; return open }

    func start() -> Bool {
        let p = NWParameters.tcp
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        guard let l = try? NWListener(using: p) else { return false }
        listener = l
        let ready = DispatchSemaphore(value: 0)
        l.stateUpdateHandler = { st in
            switch st {
            case .ready, .failed, .cancelled: ready.signal()
            default: break
            }
        }
        l.newConnectionHandler = { [weak self] c in self?.accept(c) }
        l.start(queue: queue)
        guard ready.wait(timeout: .now() + 3) == .success, let n = l.port?.rawValue else { return false }
        port = n
        return true
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func accept(_ c: NWConnection) {
        lock.lock(); open += 1; lock.unlock()
        var counted = true
        c.stateUpdateHandler = { [weak self] st in
            switch st {
            case .cancelled, .failed:
                guard let self, counted else { return }
                counted = false
                self.lock.lock(); self.open -= 1; self.lock.unlock()
            default: break
            }
        }
        c.start(queue: queue)
        var buf = Data()
        var first = true
        func head() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] d, _, end, err in
                guard let self else { return }
                if let d { buf.append(d) }
                if first, let nl = buf.range(of: Data("\r\n".utf8)) {
                    first = false
                    let line = String(decoding: buf[..<nl.lowerBound].prefix(200), as: UTF8.self)
                    self.lock.lock(); self.seen.append(line); self.lock.unlock()
                }
                if let r = buf.range(of: Data("\r\n\r\n".utf8)) {
                    let text = String(decoding: buf[..<r.lowerBound], as: UTF8.self)
                    return self.answer(c, text, Data(buf[r.upperBound...]))
                }
                if end || err != nil || buf.count > 16384 {
                    if first {
                        self.lock.lock(); self.seen.append("(no request line)"); self.lock.unlock()
                    }
                    return c.cancel()
                }
                head()
            }
        }
        head()
    }

    private func reply(_ c: NWConnection, _ s: String) {
        c.send(content: Data(s.utf8), completion: .contentProcessed { _ in c.cancel() })
    }

    private func answer(_ c: NWConnection, _ head: String, _ rest: Data) {
        let lines = head.components(separatedBy: "\r\n")
        let path = lines.first?.split(separator: " ").dropFirst().first.map(String.init) ?? ""
        if path == "/b/ok" { return reply(c, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok") }
        guard path == "/b/ws", let k = lines.first(where: { $0.lowercased().hasPrefix("sec-websocket-key:") }) else {
            return reply(c, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        }
        let key = k.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)
        let up = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            + "Sec-WebSocket-Accept: \(RigWS.accept(key))\r\n\r\n"
        c.send(content: Data(up.utf8), completion: .contentProcessed { _ in })
        var buf = rest
        // client frames are masked and short here (the row's "hi"); a close ends it
        func frames() {
            while buf.count >= 6 {
                let b = [UInt8](buf.prefix(2))
                let len = Int(b[1] & 0x7F)
                guard len < 126 else { return c.cancel() }
                guard buf.count >= 6 + len else { return }
                let mask = [UInt8](buf.dropFirst(2).prefix(4))
                var p = [UInt8](buf.dropFirst(6).prefix(len))
                for i in 0..<p.count { p[i] ^= mask[i & 3] }
                buf = Data(buf.dropFirst(6 + len))
                switch b[0] & 0x0F {
                case 8: return c.cancel()
                case 1:
                    let out = Array("echo:".utf8) + p
                    var f = Data([0x81, UInt8(out.count)])
                    f.append(contentsOf: out)
                    c.send(content: f, completion: .contentProcessed { _ in })
                default: break
                }
            }
        }
        func read() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { d, _, end, err in
                if let d { buf.append(d); frames() }
                if end || err != nil { c.cancel() } else { read() }
            }
        }
        frames()
        read()
    }
}
#endif
