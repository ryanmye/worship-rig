// Plugin API 1.0, integrations (lane PL7): the net broker, one per plugin run. macOS only; no WebKit, so the unit
// build (tools/plugins/swift-unit.sh) runs it against a fake server on loopback (RigNetHooks.loopbackAsLan).
//
//   net.ws.open {url} → {sock}     net.ws.send {sock, text}     net.ws.close {sock}
//   net.http {url, method?, headers?, body?} → {status, headers, body}
//   events: net.ws.message {sock, text}, net.ws.closed {sock, code?, reason?}
//
// The plugin's page has no network at all (PL2's content rule list and CSP are unchanged by this lane): every byte goes
// through here. For each connect, and again for each redirect:
//   1. the URL is parsed strictly (RigNetURL) and must match a manifest `net` entry: proto, host, port; a `$setting:`
//      host is the setting's value now, and must itself be a bare host (RigNetRules);
//   2. the host is resolved here (getaddrinfo, off the main thread), and every address must pass RigNetGuard: in the
//      entry's scope (lan: private, link-local, ULA; internet: public), never unspecified, v4-mapped or another
//      v4-carrying IPv6 form; loopback or the Mac's own address only for a lan entry, on its declared port, when
//      that port is none of Rig's own servers' (LOOPBACK, 2.1: RigNetGuard.rigPorts plus `rigPorts` now);
//   3. the connection goes to a checked address (an IP endpoint, never the name: no second resolution can differ),
//      with proxies off and the loopback interface prohibited (unless step 2 passed it as this Mac), and once it is
//      up its remote endpoint must still be that address;
//   4. a redirect is followed only to the same host, through steps 1-3 again; any other is refused (`scope`).
// TLS (wss, https) verifies the server's certificate for the URL's host name (SNI), with the system's trust.
//
// Threads: the socket table, buckets and plugin answers are on the main thread; each connection's bytes are read,
// framed and parsed on the broker's serial queue, and only whole messages hop to main. An inbound flood (over 50
// messages a second on a socket) closes that socket on the queue, before it reaches the main thread.
#if os(macOS)
import Darwin
import Foundation
import Network

/// The self-test's and the unit build's seams. Never set in the app (RigPluginIntegrations takes them only from the
/// self-test's host).
struct RigNetHooks {
    /// A fake DNS: the addresses for a name (nil: ask the system). Called once per connect, like the real one.
    var resolve: ((String) -> [RigNetAddr]?)?
    /// 127.0.0.1 counts as a LAN address that isn't the Mac's own, and loopback connections are allowed, so a fake
    /// server on loopback stands in for a LAN device. Everything else about loopback is still refused.
    var loopbackAsLan = false
    /// A fake DNS that answers later (the unit tests' stand-in for a slow getaddrinfo): the answer, on any thread.
    /// Counted against the resolve caps like the real one.
    var resolveLater: ((String, @escaping ([RigNetAddr]?) -> Void) -> Void)?
}

typealias RigNetDone = (Result<Any, RigPluginCallError>) -> Void

final class RigPluginNet {
    let pluginId: String
    let limits: RigNetLimits
    let hooks: RigNetHooks
    /// The manifest's `net` entries and the plugin's settings now (a `$setting:` host follows a settings change).
    private let net: [Any]
    private let settings: () -> [String: Any]
    /// An event for the plugin (main thread).
    private let event: (String, [String: Any]) -> Void
    private let queue: DispatchQueue
    private var sockets: [String: Socket] = [:]
    private var sockSeq = 0
    private var httpRunning = 0
    /// Each net.http in flight: its answer with `stopped` (closeAll cancels them: pl7-security-midway S5).
    private var httpStops: [Int: () -> Void] = [:]
    private var httpSeq = 0
    /// getaddrinfo calls still running (main thread; S6): per plugin id across its brokers, and of all plugins.
    /// pl7-skeptic S4: per plugin id, not per broker, so a plugin restarting while its lookups hang still holds at
    /// most `resolvesPerPlugin` of the global slots.
    private(set) static var resolvingBy: [String: Int] = [:]
    private(set) static var resolvingAll = 0
    var resolving: Int { Self.resolvingBy[pluginId] ?? 0 }
    private var closed = false
    /// For the self-test, the unit tests and Settings › Plugins (main thread).
    private(set) var stats: [String: Int] = [:]
    private(set) var lastError: String? {
        didSet { onChange?() }
    }
    /// The last addresses a connection was made to, at most `connectedKeep` (the self-test checks they were the
    /// checked ones; the connection line shows the last). pl7-skeptic S6: bounded; `connections` counts them all.
    private(set) var connectedTo: [String] = []
    private(set) var connections = 0
    static let connectedKeep = 16
    /// LOOPBACK (2.1): the ports Rig listens on right now, beyond RigNetGuard.rigPorts' fixed range
    /// (RigPluginIntegrations gives the browser remote's bound port). Read at each check that finds this Mac (main).
    var rigPorts: () -> Set<Int> = { [] }
    /// pl7-skeptic S5: a socket opened or ended, or a refusal (main thread): Settings › Plugins' connection line is
    /// redrawn (RigPlugins.changed, at most one push every 0.3 s and only while the category shows).
    var onChange: (() -> Void)?

    private func connected(_ a: RigNetAddr) {
        connections += 1
        connectedTo.append(a.description)
        if connectedTo.count > Self.connectedKeep { connectedTo.removeFirst(connectedTo.count - Self.connectedKeep) }
        onChange?()
    }

    init(pluginId: String, net: [Any], limits: RigNetLimits = RigNetLimits(), hooks: RigNetHooks = RigNetHooks(),
         settings: @escaping () -> [String: Any], event: @escaping (String, [String: Any]) -> Void) {
        self.pluginId = pluginId
        self.net = net
        self.limits = limits
        self.hooks = hooks
        self.settings = settings
        self.event = event
        queue = DispatchQueue(label: "rig.plugin.net.\(pluginId)")
    }

    /// Open sockets (Settings › Plugins' connection line; opening ones are `connectingSockets`).
    var openSockets: Int { sockets.values.filter { $0.state == .open }.count }
    /// Bytes waiting to be written on a socket (the unit tests).
    func queued(_ sock: String) -> Int { sockets[sock]?.queued ?? 0 }
    /// Bytes handled as if read from the server, on the broker queue (the unit tests: pl7-skeptic N1, a read that
    /// lands after Rig's own close but before the cancel, which a real socket does only by timing).
    func receivedForTests(_ sock: String, _ d: Data) {
        guard let s = sockets[sock], let c = s.conn else { return }
        queue.sync { if !s.gone { inbound(s, c, d) } }
    }
    var connectingSockets: Int { sockets.values.filter { $0.state == .connecting }.count }

    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }

    private static func err(_ r: RigNetRefusal) -> Result<Any, RigPluginCallError> {
        .failure(RigPluginCallError(code: r.code, message: r.message))
    }

    private func refuse(_ r: RigNetRefusal, _ done: RigNetDone) {
        bump("refused.\(r.code)")
        lastError = r.message
        done(Self.err(r))
    }

    // MARK: the checks (main thread)

    /// The URL, its entry, or why not (steps 1 of the header).
    func admit(_ text: Any?, protos: Set<String>) -> Result<(RigNetURL, RigNetRules.Entry), RigNetRefusal> {
        guard let s = text as? String, !(text is NSNumber) else { return .failure(RigNetRefusal("invalid", "url")) }
        let u: RigNetURL
        switch RigNetURL.parse(s, protos: protos, maxChars: limits.urlMaxChars) {
        case .failure(let r): return .failure(r)
        case .success(let x): u = x
        }
        let (entries, problems) = RigNetRules.entries(net, settings: settings())
        guard let e = RigNetRules.match(u, entries) else {
            let why = problems.isEmpty ? "" : " (\(problems.joined(separator: "; ")))"
            return .failure(RigNetRefusal("no-permission",
                                          "\(u.proto)://\(u.authority): not in this plugin's net permission\(why)"))
        }
        return .success((u, e))
    }

    /// The checked addresses, and whether the first (the one connected to) is this Mac (LOOPBACK: then, and only
    /// then, the connection may use the loopback interface).
    struct Checked {
        let addrs: [RigNetAddr]
        let thisMac: Bool
    }

    /// Resolve `host` off the main thread and check every address for the entry `e` (step 2); `done` on main.
    func resolve(_ u: RigNetURL, _ e: RigNetRules.Entry, _ done: @escaping (Result<Checked, RigNetRefusal>) -> Void) {
        let hooks = self.hooks
        let ports = rigPorts
        let finish = { (addrs: [RigNetAddr]?) in
            guard let addrs else { return done(.failure(RigNetRefusal("failed", "\(u.host.text) did not resolve"))) }
            var own = RigNetAddr.own()
            if hooks.loopbackAsLan { own.remove(RigNetGuard.testLan) }
            // LOOPBACK: the entry's own port (RigNetRules.match: the URL's), never a port from anywhere else
            let now = addrs.contains { RigNetGuard.isThisMac($0, own: own) } ? ports() : []
            switch RigNetGuard.check(addrs, scope: e.scope, own: own, loopbackAsLan: hooks.loopbackAsLan,
                                     port: e.port == u.port ? e.port : nil, rigPortsNow: now) {
            case .failure(let r): done(.failure(r))
            case .success(let a): done(.success(Checked(addrs: a, thisMac: RigNetGuard.isThisMac(a[0], own: own))))
            }
        }
        switch u.host {
        case .ip(let a):
            finish([a])
        case .name(let n):
            if let fake = hooks.resolve {
                bump("resolves")
                return finish(fake(n))
            }
            // S6: getaddrinfo can't be cancelled, and a resolver that never answers holds a GCD worker for tens of
            // seconds; a few per plugin and in all, counted until they really return (not until the timeout)
            // pl7-skeptic round 2 R2-1: `busy`, not counted toward suspension. The plugin's slots outlive its runs
            // (S4) and are held until getaddrinfo returns, which a dead DNS server can make tens of seconds: a
            // plugin retrying meanwhile would be suspended for the network's doing
            guard resolving < limits.resolvesPerPlugin else {
                return done(.failure(RigNetRefusal("busy", "net: too many names resolving at once")))
            }
            // pl7-skeptic S4: the global cap is other plugins' doing: `busy`, which doesn't count toward this
            // plugin's suspension (RigPluginSession.handlerRefused counts only no-permission and rate-limited)
            guard Self.resolvingAll < RigNetLimits.resolvesInAll else {
                return done(.failure(RigNetRefusal("busy", "net: too many names resolving in Rig at once")))
            }
            let pid = pluginId
            Self.resolvingBy[pid, default: 0] += 1
            Self.resolvingAll += 1
            bump("resolves")
            var answered = false
            let once = { (a: [RigNetAddr]?) in
                guard !answered else { return }
                answered = true
                finish(a)
            }
            let back = { (a: [RigNetAddr]?) in
                DispatchQueue.main.async {
                    Self.resolvingAll -= 1
                    let left = (Self.resolvingBy[pid] ?? 1) - 1
                    Self.resolvingBy[pid] = left > 0 ? left : nil
                    once(a)
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + limits.resolveTimeout) { once(nil) }
            if let later = hooks.resolveLater {
                later(n, back)
            } else {
                DispatchQueue.global(qos: .utility).async { back(Self.getaddrinfo(n)) }
            }
        }
    }

    static func getaddrinfo(_ name: String) -> [RigNetAddr]? {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        var res: UnsafeMutablePointer<addrinfo>?
        guard Darwin.getaddrinfo(name, nil, &hints, &res) == 0 else { return nil }
        defer { freeaddrinfo(res) }
        var out: [RigNetAddr] = []
        var p = res
        while let i = p {
            if let sa = i.pointee.ai_addr, let a = RigNetAddr.from(sa), !out.contains(a) { out.append(a) }
            p = i.pointee.ai_next
        }
        return out
    }

    /// A connection to one checked address (step 3). `thisMac`: RigNetGuard passed it as this Mac (LOOPBACK), so the
    /// loopback interface is allowed for it (the Mac's own LAN address is reached over lo0 too); otherwise prohibited.
    func connection(_ u: RigNetURL, _ a: RigNetAddr, thisMac: Bool = false) -> NWConnection {
        let ip: NWEndpoint.Host
        if a.isV4 {
            ip = .ipv4(IPv4Address(Data(a.bytes))!)
        } else {
            ip = .ipv6(IPv6Address(Data(a.bytes), nil)!)
        }
        let tcp = NWProtocolTCP.Options()
        tcp.connectionTimeout = Int(limits.openTimeout)
        let params: NWParameters
        if u.secure {
            let tls = NWProtocolTLS.Options()
            if case .name(let n) = u.host {
                // the certificate is checked for the name the URL gave, not the address connected to
                sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, n)
            }
            sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
            params = NWParameters(tls: tls, tcp: tcp)
        } else {
            params = NWParameters(tls: nil, tcp: tcp)
        }
        params.preferNoProxies = true
        if !hooks.loopbackAsLan && !thisMac { params.prohibitedInterfaceTypes = [.loopback] }
        return NWConnection(host: ip, port: NWEndpoint.Port(rawValue: UInt16(u.port))!, using: params)
    }

    /// The connection is up: is its far end still the address we checked? (Belt and braces for step 3.)
    static func remoteIs(_ c: NWConnection, _ a: RigNetAddr) -> Bool {
        guard case .hostPort(let h, _)? = c.currentPath?.remoteEndpoint else { return false }
        switch h {
        case .ipv4(let x): return a.isV4 && [UInt8](x.rawValue) == a.bytes
        case .ipv6(let x): return !a.isV4 && [UInt8](x.rawValue) == a.bytes
        default: return false
        }
    }

    // MARK: net.ws

    final class Socket {
        enum State { case connecting, open, closing, gone }
        let id: String
        /// Main thread only.
        var state: State = .connecting
        var conn: NWConnection?
        /// The broker's queue only: the socket was dropped (no more reads, no more events).
        var gone = false
        var decoder: RigWS.Decoder
        var head = Data()
        var handshaken = false
        var inBucket: RigTokenBucket
        /// Pings and pongs (the broker's queue): their own bucket (S3).
        var ctlBucket: RigTokenBucket
        /// The broker's queue only: a pong was handed to the connection and isn't written yet. At most one at a
        /// time (RFC 6455 §5.5.3 lets an endpoint answer only the latest ping; S3).
        var pongPending = false
        /// The broker's queue only: Rig closed it (fail, or the server's close echoed): nothing more is read or
        /// answered, so no second close frame (pl7-skeptic N1).
        var finished = false
        /// A close frame was handed to the connection (any thread): drop() gives it the grace instead of cancelling.
        var closeQueued: Bool { lock.lock(); defer { lock.unlock() }; return _closeQueued }
        func markCloseQueued() { lock.lock(); _closeQueued = true; lock.unlock() }
        private var _closeQueued = false
        let clock = Date()
        private let lock = NSLock()
        private var _queued = 0

        init(id: String, limits: RigNetLimits) {
            self.id = id
            decoder = RigWS.Decoder(maxPayload: limits.wsMaxPayload, maxFragments: limits.wsMaxFragments)
            inBucket = RigTokenBucket(rate: limits.wsInRate, burst: limits.wsInBurst)
            ctlBucket = RigTokenBucket(rate: limits.wsCtlRate, burst: limits.wsCtlBurst)
        }

        /// Bytes handed to the connection and not yet written: the plugin's sends and Rig's own frames (any thread;
        /// NWConnection.send has no back-pressure, so this is the only bound: S3).
        var queued: Int { lock.lock(); defer { lock.unlock() }; return _queued }
        func reserve(_ n: Int, max: Int) -> Bool {
            lock.lock(); defer { lock.unlock() }
            guard _queued + n <= max else { return false }
            _queued += n
            return true
        }
        func release(_ n: Int) { lock.lock(); _queued -= n; lock.unlock() }
    }

    func wsOpen(_ args: [String: Any], _ done: @escaping RigNetDone) {
        guard !closed else { return refuse(RigNetRefusal("stopped", "the plugin is stopping"), done) }
        let u: RigNetURL, e: RigNetRules.Entry
        switch admit(args["url"], protos: ["ws", "wss"]) {
        case .failure(let r): return refuse(r, done)
        case .success(let x): (u, e) = x
        }
        guard sockets.count < limits.sockets else {
            return refuse(RigNetRefusal("rate-limited", "at most \(limits.sockets) sockets at once"), done)
        }
        sockSeq += 1
        let s = Socket(id: "s\(sockSeq)", limits: limits)
        sockets[s.id] = s
        bump("wsOpens")
        onChange?()
        var answered = false
        let answer = { [weak self] (r: Result<Any, RigPluginCallError>) in
            guard !answered else { return }
            answered = true
            if case .failure(let f) = r {
                self?.drop(s, notify: false)
                self?.lastError = f.message
                self?.bump("refused.\(f.code)")
            }
            done(r)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + limits.openTimeout) {
            answer(.failure(RigPluginCallError(code: "timeout", message: "net.ws.open: no answer in time")))
        }
        resolve(u, e) { [weak self] r in
            guard let self, s.state == .connecting else { return }
            switch r {
            case .failure(let f): answer(Self.err(f))
            case .success(let ok): self.connect(s, u, ok.addrs[0], thisMac: ok.thisMac, answer)
            }
        }
    }

    private func connect(_ s: Socket, _ u: RigNetURL, _ a: RigNetAddr, thisMac: Bool,
                         _ answer: @escaping RigNetDone) {
        let c = connection(u, a, thisMac: thisMac)
        s.conn = c
        let key = RigWS.newKey()
        let maxHead = limits.headMaxBytes, maxLines = limits.headMaxLines
        c.stateUpdateHandler = { [weak self, weak s] st in
            guard let s else { return }
            switch st {
            case .ready:
                guard Self.remoteIs(c, a) else {
                    c.cancel()
                    return DispatchQueue.main.async {
                        answer(Self.err(RigNetRefusal("scope", "the connection did not go to the checked address")))
                    }
                }
                DispatchQueue.main.async { self?.connected(a) }
                c.send(content: RigWS.handshake(u, key: key), completion: .contentProcessed { _ in })
                self?.readHandshake(s, c, key: key, maxHead: maxHead, maxLines: maxLines, answer)
            case .failed(let e), .waiting(let e):
                c.cancel()
                // still opening: the open fails; already open: the plugin hears it closed (drop decides, on main)
                DispatchQueue.main.async {
                    answer(.failure(RigPluginCallError(code: "failed", message: Self.words(e))))
                    self?.drop(s, notify: true, code: 1006)
                }
            case .cancelled:
                DispatchQueue.main.async { self?.drop(s, notify: true, code: 1006) }
            default:
                break
            }
        }
        c.start(queue: queue)
    }

    private func readHandshake(_ s: Socket, _ c: NWConnection, key: String, maxHead: Int, maxLines: Int,
                               _ answer: @escaping RigNetDone) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self, weak s] d, _, end, e in
            guard let self, let s else { return }
            if let d { s.head.append(d) }
            if let r = s.head.range(of: Data("\r\n\r\n".utf8)) {
                let h = RigHTTP.head(Data(s.head[s.head.startIndex..<r.lowerBound]), maxLines: maxLines)
                let rest = Data(s.head[r.upperBound...])
                s.head = Data()
                guard let h, RigWS.accepted(h, key: key) else {
                    c.cancel()
                    return DispatchQueue.main.async {
                        answer(.failure(RigPluginCallError(code: "failed", message: "the server refused the "
                                                           + "WebSocket upgrade (HTTP \(h?.status ?? 0))")))
                    }
                }
                s.handshaken = true
                DispatchQueue.main.async {
                    guard s.state == .connecting else { return }
                    s.state = .open
                    self.onChange?()
                    answer(.success(["sock": s.id]))
                }
                if !rest.isEmpty { self.inbound(s, c, rest) }
                return self.readFrames(s, c)
            }
            if s.head.count > maxHead || end || e != nil {
                c.cancel()
                return DispatchQueue.main.async {
                    answer(.failure(RigPluginCallError(code: "failed",
                                                       message: "no WebSocket upgrade from the server")))
                }
            }
            self.readHandshake(s, c, key: key, maxHead: maxHead, maxLines: maxLines, answer)
        }
    }

    private func readFrames(_ s: Socket, _ c: NWConnection) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self, weak s] d, _, end, e in
            guard let self, let s, !s.gone else { return }
            if let d, !d.isEmpty { self.inbound(s, c, d) }
            if end || e != nil {
                c.cancel()
                return
            }
            // N2: nothing is read after a close or a failure (pl7-skeptic N1: Rig's own failure too)
            if !s.decoder.ended && !s.finished { self.readFrames(s, c) }
        }
    }

    /// Bytes from the server (broker queue): whole messages to the plugin, pings answered, rules enforced here.
    private func inbound(_ s: Socket, _ c: NWConnection, _ d: Data) {
        guard !s.finished else { return }
        for ev in s.decoder.feed(d) {
            switch ev {
            case .text(let t):
                guard s.inBucket.take(Date().timeIntervalSince(s.clock)) else {
                    return fail(s, c, 1008, "rate-limited")
                }
                let data: [String: Any] = ["sock": s.id, "text": t]
                // api.md §8.1: the event must fit in 64 KiB, its JSON escaping included, measured as the runner
                // writes it (RigPluginRunner.wire: '/' not escaped; S8)
                let env: [String: Any] = ["v": 1, "t": "event", "name": "net.ws.message", "data": data]
                guard let j = try? JSONSerialization.data(withJSONObject: env, options: [.withoutEscapingSlashes]),
                      j.count <= limits.maxMessageBytes else {
                    return fail(s, c, 1009, "too-large")
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self, s.state == .open else { return }
                    self.bump("wsIn")
                    self.event("net.ws.message", data)
                }
            case .ping(let p):
                // S3: pings were free, and each queued a pong without limit (1.4 GB in 12 s against a server that
                // never reads). Their own bucket, one pong at a time, and the pong's bytes counted
                guard s.ctlBucket.take(Date().timeIntervalSince(s.clock)) else {
                    return fail(s, c, 1008, "rate-limited")
                }
                guard !s.pongPending else { continue }
                let f = RigWS.frame(.pong, p, mask: RigWS.newMask())
                guard s.reserve(f.count, max: limits.sendQueueMax) else { return fail(s, c, 1008, "busy") }
                s.pongPending = true
                c.send(content: f, completion: .contentProcessed { [weak s] _ in
                    s?.pongPending = false
                    s?.release(f.count)
                })
            case .pong:
                guard s.ctlBucket.take(Date().timeIntervalSince(s.clock)) else {
                    return fail(s, c, 1008, "rate-limited")
                }
            case .close(let code):
                s.finished = true
                let f = RigWS.frame(.close, RigWS.closePayload(1000), mask: RigWS.newMask())
                if s.reserve(f.count, max: limits.sendQueueMax) {
                    s.markCloseQueued()
                    c.send(content: f, completion: .contentProcessed { _ in c.cancel() })
                } else {
                    c.cancel()
                }
                DispatchQueue.main.async { [weak self] in self?.drop(s, notify: true, code: Int(code ?? 1005)) }
                return
            case .fail(let code, let why):
                return fail(s, c, code, why)
            }
        }
    }

    private func fail(_ s: Socket, _ c: NWConnection, _ code: UInt16, _ why: String) {
        // pl7-skeptic N1: once. Later reads (until `gone` comes back from main) found the bucket still empty and
        // sent another close frame, bumped wsFailed and set lastError again
        guard !s.finished else { return }
        s.finished = true
        let f = RigWS.frame(.close, RigWS.closePayload(code), mask: RigWS.newMask())
        if s.reserve(f.count, max: limits.sendQueueMax) {
            s.markCloseQueued()
            c.send(content: f, completion: .contentProcessed { _ in c.cancel() })
        } else {
            c.cancel() // the queue is full: the server isn't reading, so no close frame either
        }
        DispatchQueue.main.async { [weak self] in
            self?.bump("wsFailed")
            self?.lastError = "a socket closed: \(why)"
            self?.drop(s, notify: true, code: Int(code), reason: why)
        }
    }

    /// The socket is gone from the table; the plugin hears of it (net.ws.closed) unless it asked for the close.
    private func drop(_ s: Socket, notify: Bool, code: Int? = nil, reason: String? = nil) {
        guard sockets[s.id] === s else { return }
        let wasOpen = s.state == .open
        let closing = s.state == .closing
        s.state = .gone
        sockets[s.id] = nil
        onChange?()
        queue.async { s.gone = true }
        let grace = closing || s.closeQueued
        bump(grace ? "closeGrace" : "closeNow")
        if grace, let c = s.conn {
            // N1: the close frame's send cancels the connection once written; cancelling now would lose it. A
            // server that never reads gets 2 s (pl7-skeptic N1: Rig's own 1008 / 1009 and close echo too)
            queue.asyncAfter(deadline: .now() + 2) { c.cancel() }
        } else {
            s.conn?.cancel()
        }
        if notify && wasOpen {
            var d: [String: Any] = ["sock": s.id]
            if let code { d["code"] = code }
            if let reason { d["reason"] = reason }
            event("net.ws.closed", d)
        }
    }

    func wsSend(_ args: [String: Any], _ done: @escaping RigNetDone) {
        guard let id = args["sock"] as? String, let text = args["text"] as? String, !(args["text"] is NSNumber) else {
            return refuse(RigNetRefusal("invalid", "net.ws.send {sock, text}"), done)
        }
        guard let s = sockets[id], s.state == .open, let c = s.conn else {
            return refuse(RigNetRefusal("scope", "net.ws.send: \(id.prefix(16)) is not an open socket of this run"),
                          done)
        }
        let frame = RigWS.frame(.text, Data(text.utf8), mask: RigWS.newMask())
        let n = frame.count
        guard s.reserve(n, max: limits.sendQueueMax) else {
            return refuse(RigNetRefusal("busy", "net.ws.send: \(limits.sendQueueMax) bytes already waiting"), done)
        }
        bump("wsOut")
        c.send(content: frame, completion: .contentProcessed { [weak s] _ in s?.release(n) })
        done(.success(NSNull()))
    }

    func wsClose(_ args: [String: Any], _ done: @escaping RigNetDone) {
        guard let id = args["sock"] as? String else {
            return refuse(RigNetRefusal("invalid", "net.ws.close {sock}"), done)
        }
        guard let s = sockets[id] else {
            return refuse(RigNetRefusal("scope", "net.ws.close: \(id.prefix(16)) is not a socket of this run"), done)
        }
        if let c = s.conn, s.state == .open {
            let f = RigWS.frame(.close, RigWS.closePayload(1000), mask: RigWS.newMask())
            if s.reserve(f.count, max: limits.sendQueueMax) {
                s.state = .closing
                c.send(content: f, completion: .contentProcessed { _ in c.cancel() })
            }
        }
        drop(s, notify: false)
        done(.success(NSNull()))
    }

    // MARK: net.http

    private var httpBucket: RigTokenBucket?
    private var httpWindow = RigEventWindow(window: 60)

    /// The §12 http limits that are the broker's (the session's bucket is 1/s): 30 a minute and at most
    /// `httpConcurrent` at once. nil: go on.
    func httpLimit(now: TimeInterval) -> RigNetRefusal? {
        if httpRunning >= limits.httpConcurrent {
            return RigNetRefusal("rate-limited", "net.http: \(limits.httpConcurrent) already running")
        }
        if httpWindow.count(now) >= limits.httpPerMinute {
            return RigNetRefusal("rate-limited", "net.http: at most \(limits.httpPerMinute) a minute")
        }
        _ = httpWindow.add(now)
        return nil
    }

    func http(_ args: [String: Any], now: TimeInterval, _ done: @escaping RigNetDone) {
        guard !closed else { return refuse(RigNetRefusal("stopped", "the plugin is stopping"), done) }
        let method = (args["method"] as? String) ?? "GET"
        if let m = args["method"], !(m is String) || m is NSNumber {
            return refuse(RigNetRefusal("invalid", "net.http method"), done)
        }
        let headers = args["headers"] as? [String: Any] ?? [:]
        if let h = args["headers"], !(h is [String: Any]) {
            return refuse(RigNetRefusal("invalid", "net.http headers is an object"), done)
        }
        if let b = args["body"], !(b is String) || b is NSNumber {
            return refuse(RigNetRefusal("invalid", "net.http body is text"), done)
        }
        let body = args["body"] as? String
        let u: RigNetURL, e: RigNetRules.Entry
        switch admit(args["url"], protos: ["http", "https"]) {
        case .failure(let r): return refuse(r, done)
        case .success(let x): (u, e) = x
        }
        if case .failure(let r) = RigHTTP.request(method, u, headers: headers, body: body, limits: limits) {
            return refuse(r, done)
        }
        if let r = httpLimit(now: now) { return refuse(r, done) }
        httpRunning += 1
        bump("http")
        httpSeq += 1
        let callId = httpSeq
        var answered = false
        var current: NWConnection?
        let answer = { [weak self] (r: Result<Any, RigPluginCallError>) in
            guard !answered else { return }
            answered = true
            current?.cancel()
            self?.httpStops[callId] = nil
            self?.httpRunning -= 1
            if case .failure(let f) = r {
                self?.lastError = f.message
                self?.bump("refused.\(f.code)")
            }
            done(r)
        }
        // S5: closeAll answers it `stopped` and cancels its connection (api.md §6: nothing runs after stop)
        httpStops[callId] = {
            answer(.failure(RigPluginCallError(code: "stopped", message: "the plugin is stopping")))
        }
        let secs = Int(limits.httpTimeout)
        DispatchQueue.main.asyncAfter(deadline: .now() + limits.httpTimeout) {
            answer(.failure(RigPluginCallError(code: "timeout", message: "net.http: no answer in \(secs) s")))
        }
        let origin = u.host
        func hop(_ u: RigNetURL, _ e: RigNetRules.Entry, method: String, body: String?, left: Int) {
            guard !answered, !closed else {
                return answer(.failure(RigPluginCallError(code: "stopped", message: "the plugin is stopping")))
            }
            resolve(u, e) { [weak self] r in
                guard let self, !answered else { return }
                // S5: a name that resolves after the stop began opens nothing
                guard !self.closed else {
                    return answer(.failure(RigPluginCallError(code: "stopped", message: "the plugin is stopping")))
                }
                let ok: Checked
                switch r {
                case .failure(let f): return answer(Self.err(f))
                case .success(let a): ok = a
                }
                let addrs = ok.addrs
                guard case .success(let req) = RigHTTP.request(method, u, headers: headers, body: body,
                                                               limits: self.limits) else {
                    return answer(Self.err(RigNetRefusal("invalid", "net.http request")))
                }
                let c = self.connection(u, addrs[0], thisMac: ok.thisMac)
                current = c
                self.exchange(c, addrs[0], req) { res in
                    guard !answered else { return }
                    switch res {
                    case .failure(let f):
                        answer(Self.err(f))
                    case .success(let (h, data)):
                        if let loc = RigHTTP.location(h, from: u) {
                            guard left > 0 else {
                                return answer(Self.err(RigNetRefusal("failed", "net.http: too many redirects")))
                            }
                            // permissions.md `net`: a redirect to another host is refused; to the same host, it is
                            // a new URL like any other: its entry, its address, its scope
                            let next: RigNetURL, ne: RigNetRules.Entry
                            switch self.admit(loc, protos: ["http", "https"]) {
                            case .failure(let f):
                                return answer(Self.err(RigNetRefusal(f.code == "no-permission" ? "scope" : f.code,
                                                                     "redirect refused: \(f.message)")))
                            case .success(let x): (next, ne) = x
                            }
                            guard next.host == origin else {
                                return answer(Self.err(RigNetRefusal("scope", "redirect refused: \(next.host.text) is "
                                                                     + "another host")))
                            }
                            self.bump("redirects")
                            let keep = h.status == 307 || h.status == 308
                            return hop(next, ne, method: keep ? method : "GET", body: keep ? body : nil, left: left - 1)
                        }
                        answer(.success(["status": h.status, "headers": h.dictionary,
                                         "body": String(decoding: data, as: UTF8.self)] as [String: Any]))
                    }
                }
            }
        }
        hop(u, e, method: method, body: body, left: limits.redirectMax)
    }

    /// One request on `c` to `a`: the head and body (`done` on main).
    private func exchange(_ c: NWConnection, _ a: RigNetAddr, _ req: Data,
                          _ done: @escaping (Result<(RigHTTP.Head, Data), RigNetRefusal>) -> Void) {
        var parser = RigHTTP.Parser(limits: limits)
        var finished = false
        let finish = { (r: Result<(RigHTTP.Head, Data), RigNetRefusal>) in
            guard !finished else { return }
            finished = true
            c.cancel()
            DispatchQueue.main.async { done(r) }
        }
        func read() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { d, _, end, e in
                var st = parser.state
                if let d, !d.isEmpty { st = parser.feed(d) }
                if st == .more && (end || e != nil) { st = parser.end() }
                switch st {
                case .more: read()
                case .done(let h, let b): finish(.success((h, b)))
                case .fail(let why, let code): finish(.failure(RigNetRefusal(code, "net.http: \(why)")))
                }
            }
        }
        c.stateUpdateHandler = { [weak self] st in
            switch st {
            case .ready:
                guard Self.remoteIs(c, a) else {
                    return finish(.failure(RigNetRefusal("scope", "the connection did not go to the checked address")))
                }
                DispatchQueue.main.async { self?.connected(a) }
                c.send(content: req, completion: .contentProcessed { _ in })
                read()
            case .failed(let e), .waiting(let e):
                finish(.failure(RigNetRefusal("failed", Self.words(e))))
            default:
                break
            }
        }
        c.start(queue: queue)
    }

    /// REAL22: a connection's failure in plain words (RigNetWords); the system's own text for the rest.
    static func words(_ e: NWError) -> String {
        if case .posix(let c) = e, let w = RigNetWords.posix(c.rawValue) { return w }
        return "\(e)"
    }

    // MARK: end

    /// The run ended (or the plugin is being stopped): every socket closes, no event follows, nothing new opens.
    func closeAll() {
        closed = true
        for s in sockets.values {
            s.state = .gone
            queue.async { s.gone = true }
            s.conn?.cancel()
        }
        sockets.removeAll()
        let stops = httpStops.values
        httpStops.removeAll()
        for stop in stops { stop() }
    }
}
#endif
