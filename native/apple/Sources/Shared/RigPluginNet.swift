// Plugin API 1.0, integrations (lane PL7): the net broker, one per plugin run. macOS only; no WebKit, so the unit
// build (tools/plugins/swift-unit.sh) runs it against a fake server on loopback (RigNetHooks.loopbackAsLan).
//
//   net.ws.open {url} → {sock}     net.ws.send {sock, text}     net.ws.close {sock}
//   net.http {url, method?, headers?, body?} → {status, headers, body}
//   events: net.ws.message {sock, text}, net.ws.closed {sock, code?}
//
// The plugin's page has no network at all (PL2's content rule list and CSP are unchanged by this lane): every byte goes
// through here. For each connect, and again for each redirect:
//   1. the URL is parsed strictly (RigNetURL) and must match a manifest `net` entry: proto, host, port; a `$setting:`
//      host is the setting's value now, and must itself be a bare host (RigNetRules);
//   2. the host is resolved here (getaddrinfo, off the main thread), and every address must pass RigNetGuard: in the
//      entry's scope (lan: private, link-local, ULA; internet: public), never loopback, unspecified, v4-mapped or
//      another v4-carrying IPv6 form, never the Mac's own;
//   3. the connection goes to a checked address (an IP endpoint, never the name: no second resolution can differ),
//      with proxies off and the loopback interface prohibited, and once it is up its remote endpoint must still be
//      that address;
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
    private var closed = false
    /// For the self-test, the unit tests and Settings › Plugins (main thread).
    private(set) var stats: [String: Int] = [:]
    private(set) var lastError: String?
    /// Every address a connection was made to (the self-test checks they were the checked ones).
    private(set) var connectedTo: [String] = []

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

    /// Open or opening sockets (Settings › Plugins' connection line).
    var openSockets: Int { sockets.values.filter { $0.state == .open }.count }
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

    /// Resolve `host` off the main thread and check every address (step 2); `done` on main.
    func resolve(_ u: RigNetURL, scope: String, _ done: @escaping (Result<[RigNetAddr], RigNetRefusal>) -> Void) {
        let hooks = self.hooks
        let finish = { (addrs: [RigNetAddr]?) in
            guard let addrs else { return done(.failure(RigNetRefusal("failed", "\(u.host.text) did not resolve"))) }
            var own = RigNetAddr.own()
            if hooks.loopbackAsLan { own.remove(RigNetGuard.testLan) }
            done(RigNetGuard.check(addrs, scope: scope, own: own, loopbackAsLan: hooks.loopbackAsLan))
        }
        switch u.host {
        case .ip(let a):
            finish([a])
        case .name(let n):
            if let fake = hooks.resolve {
                bump("resolves")
                return finish(fake(n))
            }
            bump("resolves")
            var answered = false
            let once = { (a: [RigNetAddr]?) in
                guard !answered else { return }
                answered = true
                finish(a)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + limits.resolveTimeout) { once(nil) }
            DispatchQueue.global(qos: .utility).async {
                let a = Self.getaddrinfo(n)
                DispatchQueue.main.async { once(a) }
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

    /// A connection to one checked address (step 3).
    func connection(_ u: RigNetURL, _ a: RigNetAddr) -> NWConnection {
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
        if !hooks.loopbackAsLan { params.prohibitedInterfaceTypes = [.loopback] }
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
        var queued = 0
        let clock = Date()

        init(id: String, limits: RigNetLimits) {
            self.id = id
            decoder = RigWS.Decoder(maxPayload: limits.wsMaxPayload)
            inBucket = RigTokenBucket(rate: limits.wsInRate, burst: limits.wsInBurst)
        }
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
        resolve(u, scope: e.scope) { [weak self] r in
            guard let self, s.state == .connecting else { return }
            switch r {
            case .failure(let f): answer(Self.err(f))
            case .success(let addrs): self.connect(s, u, addrs[0], answer)
            }
        }
    }

    private func connect(_ s: Socket, _ u: RigNetURL, _ a: RigNetAddr, _ answer: @escaping RigNetDone) {
        let c = connection(u, a)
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
                        answer(Self.err(RigNetRefusal("scope", "the connection did not go to \(a)")))
                    }
                }
                DispatchQueue.main.async { self?.connectedTo.append(a.description) }
                c.send(content: RigWS.handshake(u, key: key), completion: .contentProcessed { _ in })
                self?.readHandshake(s, c, key: key, maxHead: maxHead, maxLines: maxLines, answer)
            case .failed(let e), .waiting(let e):
                c.cancel()
                // still opening: the open fails; already open: the plugin hears it closed (drop decides, on main)
                DispatchQueue.main.async {
                    answer(.failure(RigPluginCallError(code: "failed", message: "\(e)")))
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
            if !s.decoder.failed { self.readFrames(s, c) }
        }
    }

    /// Bytes from the server (broker queue): whole messages to the plugin, pings answered, rules enforced here.
    private func inbound(_ s: Socket, _ c: NWConnection, _ d: Data) {
        for ev in s.decoder.feed(d) {
            switch ev {
            case .text(let t):
                guard s.inBucket.take(Date().timeIntervalSince(s.clock)) else {
                    return fail(s, c, 1008, "rate-limited")
                }
                let data: [String: Any] = ["sock": s.id, "text": t]
                // api.md §8.1: the event must fit in 64 KiB, its JSON escaping included
                let env: [String: Any] = ["v": 1, "t": "event", "name": "net.ws.message", "data": data]
                guard let j = try? JSONSerialization.data(withJSONObject: env), j.count <= limits.maxMessageBytes else {
                    return fail(s, c, 1009, "too-large")
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self, s.state == .open else { return }
                    self.bump("wsIn")
                    self.event("net.ws.message", data)
                }
            case .ping(let p):
                c.send(content: RigWS.frame(.pong, p, mask: RigWS.newMask()), completion: .contentProcessed { _ in })
            case .pong:
                break
            case .close(let code):
                c.send(content: RigWS.frame(.close, RigWS.closePayload(1000), mask: RigWS.newMask()),
                       completion: .contentProcessed { _ in c.cancel() })
                DispatchQueue.main.async { [weak self] in self?.drop(s, notify: true, code: Int(code ?? 1005)) }
                return
            case .fail(let code, let why):
                return fail(s, c, code, why)
            }
        }
    }

    private func fail(_ s: Socket, _ c: NWConnection, _ code: UInt16, _ why: String) {
        c.send(content: RigWS.frame(.close, RigWS.closePayload(code), mask: RigWS.newMask()),
               completion: .contentProcessed { _ in c.cancel() })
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
        s.state = .gone
        sockets[s.id] = nil
        queue.async { s.gone = true }
        s.conn?.cancel()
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
        let payload = Data(text.utf8)
        guard s.queued + payload.count <= limits.sendQueueMax else {
            return refuse(RigNetRefusal("busy", "net.ws.send: \(limits.sendQueueMax) bytes already waiting"), done)
        }
        s.queued += payload.count
        bump("wsOut")
        let n = payload.count
        c.send(content: RigWS.frame(.text, payload, mask: RigWS.newMask()), completion: .contentProcessed { _ in
            DispatchQueue.main.async { s.queued -= n }
        })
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
            s.state = .closing
            c.send(content: RigWS.frame(.close, RigWS.closePayload(1000), mask: RigWS.newMask()),
                   completion: .contentProcessed { _ in c.cancel() })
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
        var answered = false
        var current: NWConnection?
        let answer = { [weak self] (r: Result<Any, RigPluginCallError>) in
            guard !answered else { return }
            answered = true
            current?.cancel()
            self?.httpRunning -= 1
            if case .failure(let f) = r {
                self?.lastError = f.message
                self?.bump("refused.\(f.code)")
            }
            done(r)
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
            resolve(u, scope: e.scope) { [weak self] r in
                guard let self, !answered else { return }
                let addrs: [RigNetAddr]
                switch r {
                case .failure(let f): return answer(Self.err(f))
                case .success(let a): addrs = a
                }
                guard case .success(let req) = RigHTTP.request(method, u, headers: headers, body: body,
                                                               limits: self.limits) else {
                    return answer(Self.err(RigNetRefusal("invalid", "net.http request")))
                }
                let c = self.connection(u, addrs[0])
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
                    return finish(.failure(RigNetRefusal("scope", "the connection did not go to \(a)")))
                }
                DispatchQueue.main.async { self?.connectedTo.append(a.description) }
                c.send(content: req, completion: .contentProcessed { _ in })
                read()
            case .failed(let e), .waiting(let e):
                finish(.failure(RigNetRefusal("failed", "net.http: \(e)")))
            default:
                break
            }
        }
        c.start(queue: queue)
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
    }
}
#endif
