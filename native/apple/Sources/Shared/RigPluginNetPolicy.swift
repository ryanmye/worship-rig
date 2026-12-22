// Plugin API 1.0, integrations (lane PL7, Rig 2.1 draft): the net broker's rules, with no socket in them. Pure
// (Foundation, Darwin's inet_pton / getifaddrs, CryptoKit's SHA-1 for the WebSocket accept key), so
// tools/plugins/swift-unit.sh tests every rule here on its own; RigPluginNet.swift wires them to Network.framework.
//
//   RigNetLimits     api.md §12's numbers for net.* (and the parse caps this file adds)
//   RigNetAddr       an IPv4 / IPv6 address and its class (loopback, private, link-local, ULA, mapped, public, …)
//   RigNetHost       a host as a manifest or a `$setting:` value may name it: a DNS name, a dotted quad or an IPv6
//                    literal, strictly (no port, no userinfo, no path, no zone, no octal or shorthand IPv4)
//   RigNetURL        a ws / wss / http / https URL as the broker accepts it (printable ASCII, no userinfo)
//   RigNetRules      which manifest `net` entry a URL is allowed by (proto, host, port; `$setting:` resolved)
//   RigNetGuard      the after-DNS check: every resolved address must be in the entry's scope and not the Mac's own,
//                    except (LOOPBACK, 2.1) a lan entry's declared port on this Mac that none of Rig's servers use
//   RigWS            WebSocket (RFC 6455) client handshake and framing: masked frames out, a bounded decoder in
//   RigHTTP          an HTTP/1.1 request (header injection refused) and a bounded response parser
//   RigTopicCoalescer state.* events at most 20 a second per topic (api.md §10)
//
// Why the broker connects to an address and not a name (permissions.md `net`: "checked again after DNS"): it resolves
// the name itself, checks every address, and connects to one of the checked addresses (an IP literal endpoint), so a
// name that answers differently the second time (DNS rebinding) never gets a second, unchecked resolution.
#if os(macOS)
import CryptoKit
import Darwin
import Foundation

/// api.md §12 net.ws / net.http, and the broker's own bounds.
struct RigNetLimits {
    /// Sockets open or opening at once, per plugin.
    var sockets = 4
    /// net.ws.open / .send / .close calls: 50 a second (burst 50), per plugin.
    var wsRate = 50.0
    var wsBurst = 50.0
    /// Messages arriving on one socket: 50 a second (burst 50). Past it the socket is closed (`rate-limited`): a
    /// flooding server must not reach the app's main thread (each message is one delivery there).
    var wsInRate = 50.0
    var wsInBurst = 50.0
    /// Control frames (ping, pong) arriving on one socket: 10 a second (burst 10). Past it the socket is closed: each
    /// ping costs a pong, and a server that never reads would pile them up in Rig (pl7-security-midway S3).
    var wsCtlRate = 10.0
    var wsCtlBurst = 10.0
    /// Fragments of one WebSocket message: past it the socket is closed (1009), so empty continuations can't spin
    /// (pl7-security-midway S2).
    var wsMaxFragments = 128
    /// The largest message the host sends a plugin (api.md §8.1): a net.ws.message event or a net.http result must
    /// fit in it, its JSON escaping included.
    var maxMessageBytes = 64 * 1024
    /// A WebSocket message's payload (UTF-8 bytes) before JSON escaping: frames past it close the socket.
    var wsMaxPayload = 64 * 1024
    /// Bytes queued on one socket and not yet sent: the plugin's sends and Rig's own frames (pongs, closes) alike
    /// (pl7-security-midway S3).
    var sendQueueMax = 1 << 20
    var httpRate = 1.0
    var httpBurst = 1.0
    var httpPerMinute = 30
    var httpConcurrent = 4
    /// Each net.http, redirects included (api.md §12: 15 s each).
    var httpTimeout: TimeInterval = 15
    /// net.ws.open: resolve, connect and the handshake.
    var openTimeout: TimeInterval = 10
    /// A name that does not resolve in this long fails (getaddrinfo can't be cancelled; its late answer is dropped).
    var resolveTimeout: TimeInterval = 5
    /// getaddrinfo calls in flight (counted until they really return, not until the timeout), per plugin and in all:
    /// a resolver that never answers must not tie up GCD's worker threads (pl7-security-midway S6).
    var resolvesPerPlugin = 2
    static let resolvesInAll = 8
    /// Redirects followed (each one checked like a new URL, and only to the same host).
    var redirectMax = 3
    /// An HTTP response's (or the WebSocket handshake answer's) head.
    var headMaxBytes = 16 * 1024
    /// Lines of a head, and of a chunked body's trailers (pl7-security-midway N3).
    var headMaxLines = 100
    /// Interim (1xx) responses before the real one (N3).
    var interimMax = 5
    /// An HTTP response body: past it the call answers too-large (it could not fit in a 64 KiB result anyway).
    var bodyMaxBytes = 64 * 1024
    /// A URL a plugin passes.
    var urlMaxChars = 2048
    /// Request headers a plugin may set, and each one's size.
    var headersMax = 32
    var headerMaxChars = 4096
}

// MARK: addresses

/// An IP address: 4 or 16 bytes (an IPv6 link-local one may carry its interface, from DNS; it is never compared).
struct RigNetAddr: Hashable, CustomStringConvertible {
    let bytes: [UInt8]
    var scope: UInt32 = 0

    static func == (a: RigNetAddr, b: RigNetAddr) -> Bool { a.bytes == b.bytes }
    func hash(into h: inout Hasher) { h.combine(bytes) }

    var isV4: Bool { bytes.count == 4 }

    enum Class: String {
        case loopback, unspecified, mapped, privateLan = "private", linkLocal = "link-local", ula
        case publicUnicast = "public"
        case multicast, reserved
        /// A cloud metadata service (AWS IMDS 169.254.169.254 and fd00:ec2::254, the ECS credentials endpoint
        /// 169.254.170.2): never a target, though it sits in link-local / ULA (pl7-security-midway S9, coordinator's
        /// ruling).
        case metadata
    }

    static let metadataAddrs: Set<[UInt8]> = [
        [169, 254, 169, 254], [169, 254, 170, 2],
        [0xFD, 0x00, 0x0E, 0xC2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x02, 0x54],
    ]

    /// Which kind of address this is. `mapped` (::ffff:0:0/96) and the other IPv6 forms that carry an IPv4 address
    /// (IPv4-compatible ::/96, NAT64 64:ff9b::/96 and 64:ff9b:1::/48, 6to4 2002::/16, Teredo 2001::/32) are never a
    /// target (permissions.md `net`): each could reach a v4 address the v4 rules would refuse.
    var kind: Class {
        let b = bytes
        if Self.metadataAddrs.contains(b) { return .metadata }
        if b.count == 4 {
            switch (b[0], b[1]) {
            case (0, _): return b == [0, 0, 0, 0] ? .unspecified : .reserved
            case (127, _): return .loopback
            case (10, _): return .privateLan
            case (172, 16...31): return .privateLan
            case (192, 168): return .privateLan
            case (169, 254): return .linkLocal
            case (100, 64...127): return .reserved // shared address space (CGNAT): neither the LAN nor the internet
            case (198, 18...19): return .reserved // benchmarking
            case (224...239, _): return .multicast
            case (240...255, _): return .reserved // reserved and 255.255.255.255
            default: break
            }
            // 192.0.0/24 (IETF), 192.0.2/24, 198.51.100/24, 203.0.113/24 (documentation), 192.88.99/24 (6to4 relay)
            let p3 = (b[0], b[1], b[2])
            if p3 == (192, 0, 0) || p3 == (192, 0, 2) || p3 == (198, 51, 100) || p3 == (203, 0, 113)
                || p3 == (192, 88, 99) { return .reserved }
            return .publicUnicast
        }
        guard b.count == 16 else { return .reserved }
        let zero10 = b[0..<10].allSatisfy { $0 == 0 }
        if zero10 && b[10] == 0xFF && b[11] == 0xFF { return .mapped }
        if b[0..<12].allSatisfy({ $0 == 0 }) {
            if b[12..<15].allSatisfy({ $0 == 0 }) && b[15] == 0 { return .unspecified }
            if b[12..<15].allSatisfy({ $0 == 0 }) && b[15] == 1 { return .loopback }
            return .mapped // IPv4-compatible (deprecated): carries a v4 address
        }
        let w0 = UInt16(b[0]) << 8 | UInt16(b[1])
        let w1 = UInt16(b[2]) << 8 | UInt16(b[3])
        if w0 == 0x0064 && w1 == 0xFF9B { return .mapped } // NAT64 64:ff9b::/96 (and 64:ff9b:1::/48)
        if w0 == 0x2002 { return .mapped } // 6to4
        if w0 == 0x2001 && w1 == 0x0000 { return .mapped } // Teredo
        if w0 == 0x2001 && w1 == 0x0DB8 { return .reserved } // documentation
        if w0 == 0x0100 && b[2..<8].allSatisfy({ $0 == 0 }) { return .reserved } // discard 100::/64
        if b[0] & 0xFE == 0xFC { return .ula } // fc00::/7
        if w0 & 0xFFC0 == 0xFE80 { return .linkLocal } // fe80::/10
        if w0 & 0xFFC0 == 0xFEC0 { return .reserved } // site-local (deprecated)
        if b[0] == 0xFF { return .multicast }
        if b[0] & 0xE0 == 0x20 { return .publicUnicast } // 2000::/3, global unicast
        return .reserved
    }

    /// Whether `scope` (a manifest `net` entry's) allows this class. permissions.md `net`: lan = private (10/8,
    /// 172.16/12, 192.168/16), link-local (169.254/16, fe80::/10) or ULA (fc00::/7); internet = none of those (and
    /// none of the never-targets).
    static func allowed(_ c: Class, scope: String) -> Bool {
        switch scope {
        case "lan": return c == .privateLan || c == .linkLocal || c == .ula
        case "internet": return c == .publicUnicast
        default: return false
        }
    }

    var description: String {
        var buf = [CChar](repeating: 0, count: 64)
        let ok: Bool = bytes.withUnsafeBufferPointer { p in
            inet_ntop(isV4 ? AF_INET : AF_INET6, p.baseAddress, &buf, socklen_t(buf.count)) != nil
        }
        guard ok else { return "?" }
        return String(cString: buf)
    }

    /// From a sockaddr (getaddrinfo, getifaddrs); nil for any other family.
    static func from(_ sa: UnsafePointer<sockaddr>) -> RigNetAddr? {
        switch Int32(sa.pointee.sa_family) {
        case AF_INET:
            return sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { p in
                var a = p.pointee.sin_addr
                return RigNetAddr(bytes: withUnsafeBytes(of: &a) { Array($0) })
            }
        case AF_INET6:
            return sa.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { p in
                var a = p.pointee.sin6_addr
                return RigNetAddr(bytes: withUnsafeBytes(of: &a) { Array($0) }, scope: p.pointee.sin6_scope_id)
            }
        default:
            return nil
        }
    }

    /// The Mac's own addresses, every interface (permissions.md `net`: an address of the Mac itself is a target only
    /// on a lan entry's declared port that isn't Rig's own, so a plugin can't reach Rig's phone-remote server through
    /// the Wi-Fi address; LOOPBACK). Read on every check.
    static func own() -> Set<RigNetAddr> {
        var out = Set<RigNetAddr>()
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0 else { return out }
        defer { freeifaddrs(head) }
        var p = head
        while let i = p {
            if let sa = i.pointee.ifa_addr, let a = from(sa) { out.insert(a) }
            p = i.pointee.ifa_next
        }
        return out
    }
}

// MARK: hosts and URLs

/// A host as a manifest `net` entry, a `$setting:` value or a URL names it.
enum RigNetHost: Equatable {
    case name(String)
    case ip(RigNetAddr)

    /// The host as compared and shown: a lowercased name, or the address in its canonical text.
    var text: String {
        switch self {
        case .name(let n): return n
        case .ip(let a): return a.description
        }
    }

    /// Strictly a host, or nil. `$setting:` host injection (lane PL7): a lan-host setting may hold ':' (an IPv6
    /// literal), so "192.168.1.20:80", "user@host", "host/path", "host#x", "fe80::1%en0" and "[::1]:80" must all fail
    /// here rather than reach a URL. IPv4 is a dotted quad with no leading zeros (getaddrinfo reads "0177.0.0.1" as
    /// octal 127.0.0.1, inet_pton as 177.0.0.1); a name whose last label is a number ("127.1", "0x7f") is refused, as
    /// a URL parser would read it as IPv4.
    static func parse(_ raw: String, brackets: Bool = true) -> RigNetHost? {
        var s = raw
        guard !s.isEmpty, s.count <= 253, s.unicodeScalars.allSatisfy({ $0.isASCII }) else { return nil }
        if s.hasPrefix("[") {
            guard brackets, s.hasSuffix("]"), s.count > 2 else { return nil }
            s = String(s.dropFirst().dropLast())
            return v6(s).map { .ip($0) }
        }
        if s.contains(":") { return v6(s).map { .ip($0) } }
        if let a = v4(s) { return .ip(a) }
        let lower = s.lowercased()
        let labels = lower.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.allSatisfy({ l in
            (1...63).contains(l.count) && !l.hasPrefix("-") && !l.hasSuffix("-")
                && l.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
        }) else { return nil }
        if let last = labels.last, last.allSatisfy({ $0.isNumber }) || last.hasPrefix("0x") { return nil }
        // loopback names never resolve anywhere else (a fast refusal; the after-DNS check would refuse them too)
        if lower == "localhost" || lower.hasSuffix(".localhost") { return nil }
        return .name(lower)
    }

    /// A dotted quad: four decimal parts 0-255, no leading zero, nothing else.
    static func v4(_ s: String) -> RigNetAddr? {
        let parts = s.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var b: [UInt8] = []
        for p in parts {
            guard (1...3).contains(p.count), p.allSatisfy({ ("0"..."9").contains($0) }),
                  !(p.count > 1 && p.hasPrefix("0")), let n = Int(p), n <= 255 else { return nil }
            b.append(UInt8(n))
        }
        return RigNetAddr(bytes: b)
    }

    /// An IPv6 literal without a zone (no '%': the settings pattern has none, and a URL's would need escaping).
    static func v6(_ s: String) -> RigNetAddr? {
        guard !s.contains("%"), s.count <= 45 else { return nil }
        var a = in6_addr()
        guard inet_pton(AF_INET6, s, &a) == 1 else { return nil }
        return RigNetAddr(bytes: withUnsafeBytes(of: &a) { Array($0) })
    }
}

/// Why the broker refused, as the plugin's error code (api.md §11.1) and a message.
struct RigNetRefusal: Error, Equatable {
    let code: String
    let message: String
    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }
}

/// REAL22: why a connection failed, in words a plugin can show as they are (they reach a panel's status line, which
/// read "net.http: POSIXErrorCode(rawValue: 61): Connection refused").
enum RigNetWords {
    /// `code`: a POSIX error (ECONNREFUSED, …). nil: no words of our own for it.
    static func posix(_ code: Int32) -> String? {
        switch code {
        case ECONNREFUSED: return "connection refused: nothing answers on that port"
        case ETIMEDOUT: return "timed out: no answer"
        case EHOSTUNREACH, EHOSTDOWN, ENETUNREACH: return "that computer can't be reached from this Mac"
        case ENETDOWN: return "this Mac has no network connection"
        case ECONNRESET, ECONNABORTED, EPIPE, ENOTCONN: return "the connection was closed"
        default: return nil
        }
    }
}

/// A URL as net.ws.open / net.http take it: `proto://host[:port][/path][?query][#fragment]`, printable ASCII only.
/// The fragment is dropped. No userinfo, no percent-escapes or backslashes in the authority.
struct RigNetURL: Equatable {
    let proto: String
    let host: RigNetHost
    let port: Int
    /// The request target: the path and query ("/" when there is none).
    let target: String

    var secure: Bool { proto == "wss" || proto == "https" }

    /// What the Host header says (the host as written, with the port unless it is the default).
    var authority: String {
        let h: String
        if case .ip(let a) = host, !a.isV4 { h = "[\(a.description)]" } else { h = host.text }
        return port == Self.defaultPort(proto) ? h : "\(h):\(port)"
    }

    var text: String { "\(proto)://\(authority)\(target)" }

    static func defaultPort(_ proto: String) -> Int { proto == "wss" || proto == "https" ? 443 : 80 }

    static func parse(_ s: String, protos: Set<String>, maxChars: Int = 2048) -> Result<RigNetURL, RigNetRefusal> {
        let bad = { (why: String) in Result<RigNetURL, RigNetRefusal>.failure(RigNetRefusal("invalid", why)) }
        guard s.count <= maxChars else { return bad("the URL is longer than \(maxChars) characters") }
        guard s.unicodeScalars.allSatisfy({ (0x21...0x7E).contains($0.value) }) else {
            return bad("the URL has a space, a control or a non-ASCII character")
        }
        guard !s.contains("\\") else { return bad("the URL has a backslash") }
        guard let sep = s.range(of: "://") else { return bad("the URL has no scheme") }
        let proto = s[..<sep.lowerBound].lowercased()
        guard protos.contains(proto) else {
            return bad("the scheme must be \(protos.sorted().joined(separator: " or "))")
        }
        var rest = s[sep.upperBound...]
        if let hash = rest.firstIndex(of: "#") { rest = rest[..<hash] }
        let end = rest.firstIndex(where: { $0 == "/" || $0 == "?" }) ?? rest.endIndex
        let auth = String(rest[..<end])
        var target = String(rest[end...])
        if target.isEmpty { target = "/" } else if target.hasPrefix("?") { target = "/" + target }
        guard !auth.isEmpty else { return bad("the URL has no host") }
        guard !auth.contains("@") else { return bad("the URL has a user name or password (not allowed)") }
        guard !auth.contains("%") else { return bad("the host has a percent escape") }
        var hostPart = auth
        var portPart: String?
        if auth.hasPrefix("[") {
            guard let close = auth.firstIndex(of: "]") else { return bad("an IPv6 address without its ]") }
            hostPart = String(auth[...close])
            let after = auth[auth.index(after: close)...]
            if !after.isEmpty {
                guard after.hasPrefix(":") else { return bad("junk after the IPv6 address") }
                portPart = String(after.dropFirst())
            }
        } else if let colon = auth.firstIndex(of: ":") {
            hostPart = String(auth[..<colon])
            portPart = String(auth[auth.index(after: colon)...])
        }
        guard let host = RigNetHost.parse(hostPart) else { return bad("\(hostPart) is not a host name or address") }
        if case .ip = host, !hostPart.hasPrefix("["), hostPart.contains(":") { return bad("IPv6 needs [ ]") }
        var port = defaultPort(proto)
        if let p = portPart {
            // digits only, no leading zero (N7: `080` and `+80` are refused, as other parsers do)
            guard (1...5).contains(p.count), p.allSatisfy({ ("0"..."9").contains($0) }), !p.hasPrefix("0"),
                  let n = Int(p),
                  (1...65535).contains(n) else { return bad("the port must be 1 to 65535") }
            port = n
        }
        return .success(RigNetURL(proto: proto, host: host, port: port, target: target))
    }
}

/// The manifest's `net` entries, matched against a URL.
enum RigNetRules {
    struct Entry: Equatable {
        let proto: String
        let host: RigNetHost
        let port: Int
        let scope: String
    }

    /// The entries as they stand now: a `$setting:<key>` host takes the setting's current value, which must be a
    /// host by RigNetHost.parse (no port, path, userinfo: lane PL7's injection vectors); one that isn't, or an empty
    /// one, gives no entry. `problems` says which entries were dropped and why (for the plugin's error message).
    static func entries(_ net: [Any], settings: [String: Any]) -> (entries: [Entry], problems: [String]) {
        var out: [Entry] = []
        var problems: [String] = []
        for (i, x) in net.enumerated() {
            guard let d = x as? [String: Any], let proto = d["proto"] as? String, let raw = d["host"] as? String,
                  let port = Self.port(d["port"]), let scope = d["scope"] as? String else { continue }
            var name = raw
            if raw.hasPrefix("$setting:") {
                let key = String(raw.dropFirst(9))
                guard let v = settings[key] as? String, !(settings[key] is NSNumber), !v.isEmpty else {
                    problems.append("net[\(i)]: its setting \(key) is empty")
                    continue
                }
                name = v
            }
            guard let host = RigNetHost.parse(name) else {
                problems.append("net[\(i)]: \(raw.hasPrefix("$setting:") ? "its setting" : "its host") is not a host")
                continue
            }
            out.append(Entry(proto: proto, host: host, port: port, scope: scope))
        }
        return (out, problems)
    }

    /// A port as the manifest writes it: a whole number 1-65535, nothing else (LOOPBACK: the port that may reach this
    /// Mac is always the one written in the manifest, never a setting, a string, a bool or a fraction; the manifest
    /// check refuses those too, this is the broker's own guard).
    static func port(_ v: Any?) -> Int? {
        guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        let d = n.doubleValue
        guard d >= 1, d <= 65535, d == d.rounded() else { return nil }
        return Int(d)
    }

    /// The first entry allowing `u` (the same proto, host and port), or nil.
    static func match(_ u: RigNetURL, _ entries: [Entry]) -> Entry? {
        entries.first { $0.proto == u.proto && $0.port == u.port && $0.host == u.host }
    }
}

/// The after-DNS check (permissions.md `net`).
enum RigNetGuard {
    /// The self-test's one exception (RigNetHooks.loopbackAsLan): 127.0.0.1 counts as a LAN address and not as the
    /// Mac's own, so a fake server on loopback can be reached through the real broker. Never set in the app.
    static let testLan = RigNetAddr(bytes: [127, 0, 0, 1])

    /// LOOPBACK (2.1): the ports Worship Rig's own servers listen on, refused on this Mac even when a plugin's
    /// manifest declares one. The browser remote (rig_remote_start with port 0: the first free of 8450..8459), and the
    /// page servers of the Chrome version and the 1.x Electron app, which can run on the same Mac (server.js: 8437 and
    /// up to 5 more for `npm run serve`; main.js: 8438 and up to 20 more). The Mac app itself binds nothing else: its
    /// pages and plugin pages are served over the rig: and rig-plugin: schemes, with no port. The whole range, not
    /// only what is bound now, so a server that starts after the check is covered; the broker adds the remote's port
    /// at the moment of the check too (RigPluginNet.rigPorts).
    static let rigPorts: Set<Int> = Set(8437...8459)

    /// The address is this Mac: one of its interfaces' addresses, or any loopback address (127/8, ::1).
    static func isThisMac(_ a: RigNetAddr, own: Set<RigNetAddr>) -> Bool { own.contains(a) || a.kind == .loopback }

    /// LOOPBACK (2.1): a connection to this Mac is allowed only for a lan entry, on the port its manifest declares
    /// (`port`: the matched entry's, which equals the URL's), and only when that port is none of Rig's own
    /// (`rigPorts` and `rigPortsNow`). nil `port`: never (the rule before 2.1).
    static func thisMacAllowed(scope: String, port: Int?, rigPortsNow: Set<Int>) -> Bool {
        guard scope == "lan", let port, (1...65535).contains(port) else { return false }
        return !rigPorts.contains(port) && !rigPortsNow.contains(port)
    }

    /// Every address must be in `scope` and none may be the Mac's own, except as thisMacAllowed says; an empty answer
    /// is a failure. A name that answers a mix (one private, one public) is refused whole, so a connect can't be
    /// steered to the bad one.
    static func check(_ addrs: [RigNetAddr], scope: String, own: Set<RigNetAddr>, loopbackAsLan: Bool = false,
                      port: Int? = nil, rigPortsNow: Set<Int> = []) -> Result<[RigNetAddr], RigNetRefusal> {
        guard !addrs.isEmpty else { return .failure(RigNetRefusal("failed", "the name has no address")) }
        for a in addrs {
            // the messages name no address: the plugin needn't learn what its names resolve to (N5)
            if loopbackAsLan && a == testLan {
                if scope == "lan" { continue }
                return .failure(RigNetRefusal("scope", "the host is not on the internet"))
            }
            // checked before the scope, so a loopback address (not a lan class) can pass, and an own address of any
            // class (a public one on a Mac with a public IP) is still this Mac. v4-mapped and unspecified forms
            // (::ffff:127.0.0.1, 0.0.0.0) are not loopback here and stay refused below
            if isThisMac(a, own: own) {
                if thisMacAllowed(scope: scope, port: port, rigPortsNow: rigPortsNow) { continue }
                return .failure(RigNetRefusal("scope", "the host is this Mac (never a target)"))
            }
            let k = a.kind
            if !RigNetAddr.allowed(k, scope: scope) {
                let want = scope == "lan" ? "on the local network" : "on the internet"
                return .failure(RigNetRefusal("scope", "the host (\(k.rawValue)) is not \(want)"))
            }
        }
        return .success(addrs)
    }
}

// MARK: WebSocket (RFC 6455)

enum RigWS {
    static let guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

    /// The client's handshake: a GET with a fresh 16-byte key. No extensions and no subprotocol are offered.
    static func handshake(_ u: RigNetURL, key: String) -> Data {
        var s = "GET \(u.target) HTTP/1.1\r\nHost: \(u.authority)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        s += "Sec-WebSocket-Key: \(key)\r\nSec-WebSocket-Version: 13\r\nUser-Agent: WorshipRig-Plugin\r\n\r\n"
        return Data(s.utf8)
    }

    static func newKey() -> String {
        var b = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, b.count, &b)
        return Data(b).base64EncodedString()
    }

    static func accept(_ key: String) -> String {
        Data(Insecure.SHA1.hash(data: Data((key + guid).utf8))).base64EncodedString()
    }

    /// The server's answer (its head, without the blank line) agrees to the upgrade for `key`: 101, Upgrade
    /// websocket, Connection upgrade, the right accept, and no extension or subprotocol (none was offered).
    static func accepted(_ head: RigHTTP.Head, key: String) -> Bool {
        guard head.status == 101 else { return false }
        let up = head.value("upgrade")?.lowercased() == "websocket"
        let conn = head.value("connection")?.lowercased().split(separator: ",")
            .contains { $0.trimmingCharacters(in: .whitespaces) == "upgrade" } ?? false
        return up && conn && head.value("sec-websocket-accept") == accept(key)
            && head.value("sec-websocket-extensions") == nil && head.value("sec-websocket-protocol") == nil
    }

    enum Op: UInt8 {
        case cont = 0, text = 1, binary = 2, close = 8, ping = 9, pong = 10
    }

    /// One frame from the client: FIN set, masked (RFC 6455 §5.3: a client always masks).
    static func frame(_ op: Op, _ payload: Data, mask: [UInt8]) -> Data {
        var d = Data([0x80 | op.rawValue])
        let n = payload.count
        if n < 126 {
            d.append(0x80 | UInt8(n))
        } else if n <= 0xFFFF {
            d.append(0x80 | 126)
            d.append(UInt8(n >> 8)); d.append(UInt8(n & 0xFF))
        } else {
            d.append(0x80 | 127)
            for i in (0..<8).reversed() { d.append(UInt8((UInt64(n) >> (UInt64(i) * 8)) & 0xFF)) }
        }
        d.append(contentsOf: mask)
        var i = 0
        for b in payload {
            d.append(b ^ mask[i & 3])
            i += 1
        }
        return d
    }

    static func newMask() -> [UInt8] {
        var b = [UInt8](repeating: 0, count: 4)
        _ = SecRandomCopyBytes(kSecRandomDefault, 4, &b)
        return b
    }

    static func closePayload(_ code: UInt16) -> Data { Data([UInt8(code >> 8), UInt8(code & 0xFF)]) }

    enum Event: Equatable {
        case text(String)
        case ping(Data)
        case pong
        case close(UInt16?)
        /// The stream broke a rule; the socket closes with this code and reason.
        case fail(UInt16, String)
    }

    /// Server frames in, events out. Bounded: a frame or a whole (fragmented) message over `maxPayload` fails at its
    /// header, before its bytes are kept, so the buffer never holds more than one message plus a header.
    struct Decoder {
        let maxPayload: Int
        let maxFragments: Int
        private var buf = Data()
        /// Where the next frame starts in `buf` (frames are read in place; `buf` is trimmed once per feed, so a read
        /// of many tiny frames costs its length, not its length squared).
        private var pos = 0
        private var message: Data?
        private var fragments = 0
        private(set) var failed = false
        /// A close frame came (N2): nothing after it is decoded.
        private(set) var closed = false
        var ended: Bool { failed || closed }

        init(maxPayload: Int, maxFragments: Int = 128) {
            self.maxPayload = maxPayload
            self.maxFragments = maxFragments
        }

        mutating func feed(_ d: Data) -> [Event] {
            guard !ended else { return [] }
            buf.append(d)
            defer {
                if pos > 0 {
                    buf = pos >= buf.count ? Data() : Data(buf[(buf.startIndex + pos)...])
                    pos = 0
                }
            }
            var out: [Event] = []
            while let e = next() {
                out.append(e)
                if case .fail = e {
                    failed = true
                    buf = Data()
                    pos = 0
                    message = nil
                    break
                }
                if case .close = e {
                    closed = true
                    buf = Data()
                    pos = 0
                    message = nil
                    break
                }
            }
            return out
        }

        /// The next event, or nil for more bytes. A loop, never recursion: a non-final fragment goes round again
        /// (pl7-security-midway S2: one stack frame per empty continuation crashed Rig at 300 of them).
        private mutating func next() -> Event? {
            while true {
                switch frame() {
                case .event(let e): return e
                case .more: return nil
                case .again: continue
                }
            }
        }

        private enum Step { case event(Event), more, again }

        private mutating func frame() -> Step {
            let start = buf.startIndex + pos
            let avail = buf.count - pos
            let b = [UInt8](buf[start ..< start + min(14, avail)])
            guard b.count >= 2 else { return .more }
            let fin = b[0] & 0x80 != 0
            guard b[0] & 0x70 == 0 else { return .event(.fail(1002, "reserved bits set (no extension was agreed)")) }
            guard let op = Op(rawValue: b[0] & 0x0F) else { return .event(.fail(1002, "unknown opcode")) }
            guard b[1] & 0x80 == 0 else { return .event(.fail(1002, "a server frame was masked")) }
            var len = Int(b[1] & 0x7F)
            var at = 2
            if len == 126 {
                guard b.count >= 4 else { return .more }
                len = Int(b[2]) << 8 | Int(b[3])
                at = 4
            } else if len == 127 {
                guard b.count >= 10 else { return .more }
                guard b[2] & 0x80 == 0 else { return .event(.fail(1002, "a frame length over 2^63")) }
                var n: UInt64 = 0
                for i in 2..<10 { n = n << 8 | UInt64(b[i]) }
                guard n <= UInt64(Int32.max) else { return .event(.fail(1009, "a frame over \(maxPayload) bytes")) }
                len = Int(n)
                at = 10
            }
            let control = op.rawValue >= 8
            if control && (len > 125 || !fin) {
                return .event(.fail(1002, "a control frame over 125 bytes or fragmented"))
            }
            if !control && len + (message?.count ?? 0) > maxPayload {
                return .event(.fail(1009, "a message over \(maxPayload) bytes"))
            }
            guard avail >= at + len else { return .more }
            let payload = Data(buf[start + at ..< start + at + len])
            pos += at + len
            switch op {
            case .ping: return .event(.ping(payload))
            case .pong: return .event(.pong)
            case .close:
                guard payload.count != 1 else { return .event(.fail(1002, "a close frame of one byte")) }
                return .event(.close(payload.count >= 2 ? UInt16(payload[0]) << 8 | UInt16(payload[1]) : nil))
            case .binary:
                // api.md §9.4: text only (net.ws.message carries `text`)
                return .event(.fail(1003, "a binary message (plugins get text only)"))
            case .text:
                guard message == nil else { return .event(.fail(1002, "a new message inside a fragmented one")) }
                if fin { return .event(text(payload)) }
                message = payload
                fragments = 1
                return .again
            case .cont:
                guard var m = message else { return .event(.fail(1002, "a continuation with no message")) }
                m.append(payload)
                if fin {
                    message = nil
                    fragments = 0
                    return .event(text(m))
                }
                fragments += 1
                guard fragments <= maxFragments else {
                    return .event(.fail(1009, "a message in over \(maxFragments) fragments"))
                }
                message = m
                return .again
            }
        }

        private func text(_ d: Data) -> Event {
            guard let s = String(data: d, encoding: .utf8) else {
                return .fail(1007, "a text message that is not UTF-8")
            }
            return .text(s)
        }
    }
}

// MARK: HTTP/1.1

enum RigHTTP {
    static let methods: Set<String> = ["GET", "POST", "PUT", "DELETE"]
    /// Headers the broker sets or that frame the connection: a plugin's own is refused (`invalid`), so it can't
    /// smuggle a second request or reach another virtual host.
    static let reserved: Set<String> = ["host", "content-length", "transfer-encoding", "connection", "upgrade", "te",
                                        "trailer", "keep-alive", "proxy-connection", "proxy-authorization", "expect",
                                        "http2-settings"]

    /// An RFC 9110 token (a header name).
    static func isToken(_ s: String) -> Bool {
        !s.isEmpty && s.unicodeScalars.allSatisfy { u in
            ("a"..."z").contains(u) || ("A"..."Z").contains(u) || ("0"..."9").contains(u)
                || "!#$%&'*+-.^_`|~".unicodeScalars.contains(u)
        }
    }

    /// A header value: visible ASCII, space and tab only (no CR, LF or NUL: no header injection), no Latin-1.
    static func isValue(_ s: String) -> Bool {
        s.unicodeScalars.allSatisfy { $0.value == 9 || (0x20...0x7E).contains($0.value) }
    }

    /// The request bytes, or why not.
    static func request(_ method: String, _ u: RigNetURL, headers: [String: Any], body: String?,
                        limits: RigNetLimits) -> Result<Data, RigNetRefusal> {
        guard methods.contains(method) else {
            return .failure(RigNetRefusal("invalid", "method: GET, POST, PUT, DELETE"))
        }
        guard headers.count <= limits.headersMax else {
            return .failure(RigNetRefusal("invalid", "at most \(limits.headersMax) headers"))
        }
        var s = "\(method) \(u.target) HTTP/1.1\r\nHost: \(u.authority)\r\n"
        for (k, v) in headers.sorted(by: { $0.key < $1.key }) {
            guard isToken(k), !reserved.contains(k.lowercased()), !k.lowercased().hasPrefix("proxy-") else {
                return .failure(RigNetRefusal("invalid", "header \(k.prefix(40)): not a name a plugin may set"))
            }
            guard let val = v as? String, !(v is NSNumber), val.count <= limits.headerMaxChars, isValue(val) else {
                return .failure(RigNetRefusal("invalid", "header \(k): its value must be text without line breaks"))
            }
            s += "\(k): \(val)\r\n"
        }
        let b = Data((body ?? "").utf8)
        if body != nil || method == "POST" || method == "PUT" { s += "Content-Length: \(b.count)\r\n" }
        s += "Connection: close\r\n"
        if headers.keys.contains(where: { $0.lowercased() == "user-agent" }) == false {
            s += "User-Agent: WorshipRig-Plugin\r\n"
        }
        s += "\r\n"
        var d = Data(s.utf8)
        d.append(b)
        return .success(d)
    }

    /// A response's head.
    struct Head: Equatable {
        let status: Int
        /// In order, names lowercased.
        let fields: [(String, String)]

        static func == (a: Head, b: Head) -> Bool {
            a.status == b.status && a.fields.map { $0.0 + ":" + $0.1 } == b.fields.map { $0.0 + ":" + $0.1 }
        }

        func value(_ name: String) -> String? { fields.first { $0.0 == name }?.1 }
        func values(_ name: String) -> [String] { fields.filter { $0.0 == name }.map { $0.1 } }

        /// The headers a plugin gets: names lowercased, repeats joined with ", ", at most 64 names.
        var dictionary: [String: String] {
            var d: [String: String] = [:]
            for (k, v) in fields {
                if let old = d[k] { d[k] = old + ", " + v } else if d.count < 64 { d[k] = v }
            }
            return d
        }
    }

    /// Parse a head (the bytes before the blank line). nil: not HTTP/1.x, a bad line, or over the line cap.
    static func head(_ d: Data, maxLines: Int) -> Head? {
        guard let s = String(data: d, encoding: .isoLatin1) else { return nil }
        let lines = s.components(separatedBy: "\r\n")
        guard let first = lines.first, lines.count <= maxLines else { return nil }
        let parts = first.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count >= 2, parts[0] == "HTTP/1.1" || parts[0] == "HTTP/1.0", parts[1].count == 3,
              let status = Int(parts[1]), (100...599).contains(status) else { return nil }
        var fields: [(String, String)] = []
        for l in lines.dropFirst() {
            guard let c = l.firstIndex(of: ":") else { return nil }
            let name = String(l[..<c])
            guard isToken(name) else { return nil } // no space before the colon, no folded lines
            fields.append((name.lowercased(), l[l.index(after: c)...].trimmingCharacters(in: .whitespaces)))
        }
        return Head(status: status, fields: fields)
    }

    /// A response, fed as it arrives. Bounded by `limits.headMaxBytes` and `limits.bodyMaxBytes`.
    struct Parser {
        enum State: Equatable {
            case more
            case done(Head, Data)
            case fail(String, code: String)
        }

        let limits: RigNetLimits
        private var buf = Data()
        private var head: Head?
        private var body = Data()
        private var mode: Mode = .head
        private var interim = 0
        private var trailers = 0
        private enum Mode { case head, length(Int), chunkSize, chunkData(Int), chunkCRLF, trailer, close }
        private(set) var state: State = .more

        init(limits: RigNetLimits) { self.limits = limits }

        mutating func feed(_ d: Data) -> State {
            guard state == .more else { return state }
            buf.append(d)
            step()
            return state
        }

        /// The connection ended: a body read to the close is complete; anything else is cut short.
        mutating func end() -> State {
            guard state == .more else { return state }
            if case .close = mode, let h = head { state = .done(h, body) } else {
                state = .fail("the connection closed before the response was complete", code: "failed")
            }
            return state
        }

        private mutating func fail(_ why: String, _ code: String = "failed") { state = .fail(why, code: code) }

        /// The next `n` bytes (clamped to what there is: a negative or oversized `n` takes nothing or all, never traps:
        /// pl7-security-midway S1).
        private mutating func take(_ n: Int) -> Data {
            let k = max(0, min(n, buf.count))
            let d = Data(buf.prefix(k))
            buf = Data(buf.dropFirst(k))
            return d
        }

        private mutating func line() -> Data? {
            guard let r = buf.range(of: Data("\r\n".utf8)) else { return nil }
            let n = r.lowerBound - buf.startIndex
            let l = take(n)
            _ = take(2)
            return l
        }

        private mutating func step() {
            while state == .more {
                switch mode {
                case .head:
                    guard let r = buf.range(of: Data("\r\n\r\n".utf8)) else {
                        if buf.count > limits.headMaxBytes {
                            fail("the response head is over \(limits.headMaxBytes) bytes")
                        }
                        return
                    }
                    let n = r.lowerBound - buf.startIndex
                    guard n <= limits.headMaxBytes, let h = RigHTTP.head(take(n), maxLines: limits.headMaxLines) else {
                        return fail("not an HTTP/1.1 response")
                    }
                    _ = take(4)
                    if (100...199).contains(h.status) {
                        // 100 Continue and the like: the real one follows; a few at most (N3)
                        interim += 1
                        if interim > limits.interimMax { return fail("over \(limits.interimMax) interim responses") }
                        continue
                    }
                    head = h
                    let te = h.values("transfer-encoding").joined(separator: ",").lowercased()
                    let cls = h.values("content-length")
                    if h.status == 204 || h.status == 304 {
                        state = .done(h, Data())
                        return
                    }
                    if !te.isEmpty {
                        // response smuggling hygiene: chunked only, and never with a length
                        guard te.trimmingCharacters(in: .whitespaces) == "chunked", cls.isEmpty else {
                            return fail("an unsupported transfer encoding")
                        }
                        mode = .chunkSize
                    } else if let first = cls.first {
                        guard Set(cls).count == 1, first.allSatisfy({ ("0"..."9").contains($0) }), first.count <= 12,
                              let n = Int(first) else { return fail("a bad Content-Length") }
                        guard n <= limits.bodyMaxBytes else {
                            return fail("the body is over \(limits.bodyMaxBytes) bytes", "too-large")
                        }
                        mode = .length(n)
                    } else {
                        mode = .close
                    }
                case .length(let n):
                    guard buf.count >= n else { return }
                    body = take(n)
                    state = .done(head!, body)
                case .close:
                    body.append(buf)
                    buf = Data()
                    if body.count > limits.bodyMaxBytes {
                        fail("the body is over \(limits.bodyMaxBytes) bytes", "too-large")
                    }
                    return
                case .chunkSize:
                    guard let l = line() else {
                        if buf.count > 1024 { fail("a bad chunk") }
                        return
                    }
                    let hex = String(decoding: l, as: UTF8.self).split(separator: ";").first ?? ""
                    let t = hex.trimmingCharacters(in: .whitespaces)
                    // 1 to 8 ASCII hex digits: Int(_:radix:) alone takes a sign, and "-1" trapped in take()
                    // (pl7-security-midway S1)
                    let hexDigits = t.unicodeScalars.allSatisfy {
                        ("0"..."9").contains($0) || ("a"..."f").contains($0) || ("A"..."F").contains($0)
                    }
                    guard (1...8).contains(t.count), hexDigits, let n = Int(t, radix: 16), n >= 0 else {
                        return fail("a bad chunk size")
                    }
                    if n == 0 { mode = .trailer; continue }
                    guard body.count + n <= limits.bodyMaxBytes else {
                        return fail("the body is over \(limits.bodyMaxBytes) bytes", "too-large")
                    }
                    mode = .chunkData(n)
                case .chunkData(let n):
                    guard buf.count >= n else { return }
                    body.append(take(n))
                    mode = .chunkCRLF
                case .chunkCRLF:
                    guard buf.count >= 2 else { return }
                    guard take(2) == Data("\r\n".utf8) else { return fail("a bad chunk end") }
                    mode = .chunkSize
                case .trailer:
                    guard let l = line() else {
                        if buf.count > limits.headMaxBytes { fail("trailers too long") }
                        return
                    }
                    if l.isEmpty { state = .done(head!, body); return }
                    trailers += 1
                    if trailers > limits.headMaxLines { return fail("over \(limits.headMaxLines) trailer lines") }
                }
            }
        }
    }

    /// A redirect's next URL text (absolute), or nil when `status` isn't a redirect or there is no Location.
    static func location(_ h: Head, from u: RigNetURL) -> String? {
        guard [301, 302, 303, 307, 308].contains(h.status), let loc = h.value("location"), !loc.isEmpty else {
            return nil
        }
        if loc.contains("://") { return loc }
        if loc.hasPrefix("//") { return u.proto + ":" + loc }
        if loc.hasPrefix("/") { return "\(u.proto)://\(u.authority)\(loc)" }
        let path = u.target.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "/"
        let dir = path.hasSuffix("/") ? path : String(path[...(path.lastIndex(of: "/") ?? path.startIndex)])
        return "\(u.proto)://\(u.authority)\(dir.hasPrefix("/") ? dir : "/" + dir)\(loc)"
    }
}

// MARK: state events

/// api.md §10: state.* events "sent at once, coalesced to at most 20 a second per topic". A change is sent now if
/// the topic's last event was `minGap` ago or more; otherwise once, at last + minGap, with the value as it is then.
struct RigTopicCoalescer {
    let minGap: TimeInterval
    private var last: [String: TimeInterval] = [:]
    private var pending = Set<String>()

    init(perSecond: Double = 20) { minGap = 1 / perSecond }

    enum Decision: Equatable {
        case now
        case later(TimeInterval)
        case waiting
    }

    mutating func offer(_ topic: String, now: TimeInterval) -> Decision {
        if pending.contains(topic) { return .waiting }
        if let l = last[topic], now - l < minGap {
            pending.insert(topic)
            return .later(l + minGap - now)
        }
        last[topic] = now
        return .now
    }

    /// The timer `.later` asked for fired: the event goes now.
    mutating func fire(_ topic: String, now: TimeInterval) {
        pending.remove(topic)
        last[topic] = now
    }
}

/// PL7 step 4: whether a pedal or MIDI Learn press may become `action.invoke {name}` (api.md §9.4, permissions.md
/// `exports`). One gate per run. Only a name the manifest's `exports` lists, only to a running integration, never
/// while Pause all is on; at most `rate` a second (a bouncing footswitch or a stuck note can't flood the plugin) and
/// `maxPending` unanswered (a plugin that never answers holds at most that many at once; after the act timeout the
/// gate and the session both forget one: pl7-skeptic N2).
struct RigInvokeGate {
    static let rate = 5.0, burst = 5.0, maxPending = 4
    enum Verdict: Equatable {
        case send
        case refused(code: String, why: String)
    }
    private var bucket = RigTokenBucket(rate: RigInvokeGate.rate, burst: RigInvokeGate.burst)
    private(set) var pending = 0

    /// The names a manifest's `exports` lists (already checked by RigPluginManifestChecker).
    static func exports(_ permissions: [String: Any]) -> [String] {
        (permissions["exports"] as? [Any] ?? []).compactMap { ($0 as? [String: Any])?["name"] as? String }
    }

    /// `send` counts the call as pending (answered() takes it back).
    mutating func check(_ name: String, exports: [String], running: Bool, paused: Bool,
                        now: TimeInterval) -> Verdict {
        if paused { return .refused(code: "stopped", why: "Pause all plugins is on") }
        guard exports.contains(name) else {
            return .refused(code: "no-permission", why: "\(name) is not one of the plugin's exports")
        }
        guard running else { return .refused(code: "stopped", why: "the plugin is not running") }
        guard pending < Self.maxPending else {
            return .refused(code: "rate-limited", why: "the plugin has not answered its last presses")
        }
        guard bucket.take(now) else { return .refused(code: "rate-limited", why: "too many presses") }
        pending += 1
        return .send
    }

    mutating func answered() { pending = max(0, pending - 1) }
}
#endif
