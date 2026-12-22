// Lane PL7: unit tests for the integration kind's pure Swift (RigPluginNetPolicy.swift), the session's integration
// gate (RigPluginPolicy.swift) and the net broker (RigPluginNet.swift) against a fake HTTP / WebSocket server on
// loopback, built with main.swift by tools/plugins/swift-unit.sh. main.swift calls testNet().
//
// The broker's escape table (`netEscapes`): each attempt must be refused, with its code. A fake DNS
// (RigNetHooks.resolve) plays the rebinding names; RigNetHooks.loopbackAsLan lets the fake server on 127.0.0.1 stand
// in for a LAN device (everything else about loopback stays refused, and the app never sets it).
import Foundation
import Network

// MARK: pure: addresses, hosts, URLs, rules, the guard

func addr(_ s: String) -> RigNetAddr {
    if let a = RigNetHost.v4(s) ?? RigNetHost.v6(s) { return a }
    fatalError("test address \(s)")
}

func testNetAddresses() {
    let cases: [(String, RigNetAddr.Class)] = [
        ("10.0.0.1", .privateLan), ("172.16.0.1", .privateLan), ("172.31.255.255", .privateLan),
        ("172.32.0.1", .publicUnicast), ("192.168.1.20", .privateLan), ("169.254.1.1", .linkLocal),
        ("127.0.0.1", .loopback), ("127.255.0.1", .loopback), ("0.0.0.0", .unspecified), ("0.1.2.3", .reserved),
        ("100.64.0.1", .reserved), ("224.0.0.251", .multicast), ("255.255.255.255", .reserved),
        ("192.0.2.1", .reserved), ("198.18.0.1", .reserved), ("8.8.8.8", .publicUnicast),
        ("93.184.216.34", .publicUnicast),
        ("::1", .loopback), ("::", .unspecified), ("::ffff:10.0.0.1", .mapped), ("::ffff:127.0.0.1", .mapped),
        ("::ffff:8.8.8.8", .mapped), ("::10.0.0.1", .mapped), ("64:ff9b::c0a8:101", .mapped),
        ("64:ff9b:1::1", .mapped), ("2002:c0a8:101::1", .mapped), ("2001:0:4136:e378::1", .mapped),
        ("2001:db8::1", .reserved), ("fd12:3456::1", .ula), ("fc00::1", .ula), ("fe80::1", .linkLocal),
        ("febf::1", .linkLocal), ("fec0::1", .reserved), ("ff02::1", .multicast), ("2606:4700::1", .publicUnicast),
        ("100::1", .reserved), ("4000::1", .reserved),
    ]
    for (s, want) in cases { expect(addr(s).kind == want, "PL7 address \(s): \(addr(s).kind) (want \(want))") }
    let lan: [String] = ["10.1.2.3", "192.168.0.9", "169.254.9.9", "fd00::9", "fe80::9"]
    for s in lan {
        expect(RigNetAddr.allowed(addr(s).kind, scope: "lan"), "lan allows \(s)")
        expect(!RigNetAddr.allowed(addr(s).kind, scope: "internet"), "internet refuses \(s)")
    }
    for s in ["127.0.0.1", "::1", "0.0.0.0", "::", "::ffff:192.168.1.1", "64:ff9b::a00:1", "100.64.1.1",
              "224.0.0.1", "ff02::1"] {
        expect(!RigNetAddr.allowed(addr(s).kind, scope: "lan"), "lan refuses \(s)")
        expect(!RigNetAddr.allowed(addr(s).kind, scope: "internet"), "internet refuses \(s)")
    }
    expect(RigNetAddr.allowed(addr("8.8.8.8").kind, scope: "internet"), "internet allows 8.8.8.8")
    expect(!RigNetAddr.allowed(addr("8.8.8.8").kind, scope: "lan"), "lan refuses 8.8.8.8")
    expect(!RigNetAddr.allowed(addr("10.0.0.1").kind, scope: "other"), "an unknown scope allows nothing")
    expect(!RigNetAddr.own().isEmpty && RigNetAddr.own().contains(addr("127.0.0.1")), "own() has lo0")
}

func testNetHosts() {
    // `$setting:` injection: a lan-host value may hold ':' (the settings pattern allows IPv6), so each of these
    // must fail as a host
    let refused = ["192.168.1.20:80", "192.168.1.20:5280", "user@192.168.1.20", "192.168.1.20/x", "host/path",
                   "host#x", "host?x", "fe80::1%en0", "[::1]:80", "[fe80::1", "a..b", "-a.b", "a-.b", "host.",
                   ".host", "127.1", "0177.0.0.1", "01.2.3.4", "1.2.3.256", "0x7f.0.0.1", "a.0x7f", "10.0.0",
                   "localhost", "LOCALHOST", "x.localhost", "h\u{0131}st.example", "a_b.example", "", " ",
                   "a b", "1.2.3.4.5", String(repeating: "a", count: 64) + ".example", "example.123",
                   "192.168.1.20 ", "%31%39%32.168.1.1", "::ffff:1.2.3.4:80", "1:2:3:4:5:6:7:8:9"]
    for s in refused { expect(RigNetHost.parse(s) == nil, "PL7 host refused: \(s.debugDescription)") }
    let ok: [(String, String)] = [("192.168.1.20", "192.168.1.20"), ("SetFlow.local", "setflow.local"),
                                  ("fe80::1", "fe80::1"), ("[fd00::2]", "fd00::2"), ("0.0.0.0", "0.0.0.0"),
                                  ("a-b.c-d.example", "a-b.c-d.example"), ("10.0.0.1", "10.0.0.1")]
    for (s, want) in ok {
        expect(RigNetHost.parse(s)?.text == want, "host \(s) → \(RigNetHost.parse(s)?.text ?? "nil")")
    }
    expect(RigNetHost.parse("[fd00::2]", brackets: false) == nil, "brackets refused where none are allowed")
}

func testNetURLs() {
    let ws: Set<String> = ["ws", "wss"]
    func ok(_ s: String, _ p: Set<String> = ["ws", "wss"]) -> RigNetURL? {
        if case .success(let u) = RigNetURL.parse(s, protos: p) { return u }
        return nil
    }
    let u = ok("ws://192.168.1.20:5280/set?x=1#frag")
    expect(u?.port == 5280 && u?.target == "/set?x=1" && u?.host.text == "192.168.1.20",
           "a ws URL: \(String(describing: u))")
    expect(ok("WSS://SetFlow.local")?.port == 443 && ok("WSS://SetFlow.local")?.target == "/", "wss defaults")
    expect(ok("ws://h.example?q")?.target == "/?q", "a query without a path")
    expect(ok("ws://[fd00::1]:81/")?.authority == "[fd00::1]:81", "an IPv6 authority")
    expect(ok("http://h.example:80/", ["http"])?.authority == "h.example", "the default port is left out of Host")
    let refused = ["ws://user@192.168.1.20:5280/", "ws://192.168.1.20:5280@evil.example/", "ws://evil.example\\@x/",
                   "ws://192.168.1.20:99999/", "ws://192.168.1.20:0/", "ws://192.168.1.20:+80/", "ws://:80/",
                   "ws://192.168.1.20 /", "ws://h.example/\r\nHost: x", "ws://h.example/ä", "http://h.example/",
                   "ws:/h.example", "h.example", "ws://fd00::1/", "ws://[fd00::1%25en0]/", "ws://%68.example/",
                   "ws://127.1/", "ws://0x7f000001/", "ws://2130706433/", "ws://localhost:80/",
                   "ws://[::1]x/", "ws://h.example:80:81/", "ws://" + String(repeating: "a", count: 2100)]
    for s in refused {
        if case .success(let x) = RigNetURL.parse(s, protos: ws) {
            expect(false, "PL7 URL refused: \(s.prefix(60)) → \(x.text)")
        } else { expect(true, "") }
    }
}

func testNetRules() {
    let net: [Any] = [["proto": "ws", "host": "$setting:host", "port": 5280, "scope": "lan"],
                      ["proto": "http", "host": "api.example", "port": 443, "scope": "internet"],
                      ["proto": "ws", "host": "$setting:other", "port": 1, "scope": "lan"]]
    func entry(_ url: String, _ settings: [String: Any]) -> RigNetRules.Entry? {
        guard case .success(let u) = RigNetURL.parse(url, protos: ["ws", "wss", "http", "https"]) else { return nil }
        return RigNetRules.match(u, RigNetRules.entries(net, settings: settings).entries)
    }
    expect(entry("ws://192.168.1.20:5280/x", ["host": "192.168.1.20"])?.scope == "lan", "the setting's host matches")
    expect(entry("ws://192.168.1.21:5280/x", ["host": "192.168.1.20"]) == nil, "another host does not")
    expect(entry("ws://192.168.1.20:5281/x", ["host": "192.168.1.20"]) == nil, "another port does not")
    expect(entry("wss://192.168.1.20:5280/x", ["host": "192.168.1.20"]) == nil, "another proto does not")
    expect(entry("http://api.example:443/", [:]) != nil, "a literal host matches")
    expect(entry("http://API.example:443/", [:]) != nil, "host names compare without case")
    // the injection vectors: the setting holds more than a host, so the entry is dropped (no URL can match it)
    for v in ["192.168.1.20:80", "192.168.1.20/admin", "x@192.168.1.20", "evil.example#", "192.168.1.20:5280",
              "localhost", "127.1", ""] {
        let (es, problems) = RigNetRules.entries(net, settings: ["host": v])
        expect(!es.contains { $0.port == 5280 }, "PL7 $setting injection \(v.debugDescription): an entry was made")
        expect(!problems.isEmpty, "the problem is said for \(v.debugDescription)")
        expect(entry("ws://192.168.1.20:80/", ["host": v]) == nil, "PL7 $setting injection \(v): port 80 matched")
    }
    expect(RigNetRules.entries(net, settings: ["host": 5]).entries.count == 1, "a number setting gives no entry")
    expect(entry("ws://[fd00::1]:5280/", ["host": "fd00::1"]) != nil, "an IPv6 setting matches its URL form")
    // LOOPBACK: the port is always the manifest's own whole number; a `$setting:` port, a string, a bool, a fraction
    // or 0 makes no entry, so nothing (this Mac included) can be reached through it
    for bad: Any in ["$setting:port", "5280", "*", true, 5280.5, 0, 65536, NSNull()] {
        let n: [Any] = [["proto": "ws", "host": "127.0.0.1", "port": bad, "scope": "lan"]]
        expect(RigNetRules.entries(n, settings: ["port": 5280]).entries.isEmpty, "LOOPBACK port \(bad): an entry")
    }
    expect(RigNetRules.port(5280) == 5280 && RigNetRules.port(NSNumber(value: 5280.0)) == 5280, "a whole port")
}

func testNetGuard() {
    let own: Set<RigNetAddr> = [addr("192.168.1.5"), addr("127.0.0.1"), addr("fe80::5")]
    func code(_ a: [String], _ scope: String = "lan", test: Bool = false) -> String? {
        if case .failure(let r) = RigNetGuard.check(a.map(addr), scope: scope, own: own, loopbackAsLan: test) {
            return r.code
        }
        return nil
    }
    expect(code(["192.168.1.20"]) == nil, "a LAN address passes")
    expect(code(["192.168.1.5"]) == "scope", "the Mac's own LAN address is refused")
    expect(code(["fe80::5"]) == "scope", "the Mac's own link-local address is refused")
    expect(code(["192.168.1.20", "8.8.8.8"]) == "scope", "PL7 rebinding: a mixed answer is refused whole")
    expect(code(["8.8.8.8", "192.168.1.20"]) == "scope", "a mixed answer in the other order too")
    expect(code(["8.8.8.8"], "internet") == nil, "a public address on the internet")
    expect(code(["192.168.1.20"], "internet") == "scope", "a LAN address is not the internet")
    expect(code([]) == "failed", "no address")
    for s in ["::ffff:192.168.1.20", "::1", "127.0.0.1", "127.0.0.2", "0.0.0.0", "::", "64:ff9b::c0a8:114"] {
        expect(code([s]) == "scope", "PL7 refused under lan: \(s)")
    }
    expect(code(["127.0.0.1"], test: true) == nil, "the self-test's hook: 127.0.0.1 as LAN")
    expect(code(["127.0.0.2"], test: true) == "scope", "the hook is 127.0.0.1 alone")
    expect(code(["::1"], test: true) == "scope", "the hook is not ::1")
    expect(code(["127.0.0.1"], "internet", test: true) == "scope", "the hook is LAN only")
    testNetGuardThisMac(own)
}

/// LOOPBACK (2.1): this Mac is reachable only on a lan entry's declared port that none of Rig's servers use.
func testNetGuardThisMac(_ own: Set<RigNetAddr>) {
    func code(_ a: [String], _ scope: String = "lan", port: Int?, now: Set<Int> = [],
              test: Bool = false) -> String? {
        if case .failure(let r) = RigNetGuard.check(a.map(addr), scope: scope, own: own, loopbackAsLan: test,
                                                    port: port, rigPortsNow: now) {
            return r.code
        }
        return nil
    }
    for a in ["127.0.0.1", "::1", "127.0.0.2", "192.168.1.5", "fe80::5"] {
        expect(code([a], port: 5280) == nil, "LOOPBACK: \(a) on a declared port passes")
        expect(code([a], port: nil) == "scope", "LOOPBACK: \(a) with no declared port is refused (the old rule)")
        expect(code([a], "internet", port: 5280) == "scope", "LOOPBACK: \(a) under an internet entry is refused")
        for p in [8437, 8438, 8442, 8450, 8455, 8459] {
            expect(code([a], port: p) == "scope", "LOOPBACK: \(a) on Rig's own port \(p) is refused")
        }
        expect(code([a], port: 5280, now: [5280]) == "scope", "LOOPBACK: \(a) on a port Rig listens on now")
    }
    expect(code(["127.0.0.1", "192.168.1.20"], port: 5280) == nil, "this Mac and a LAN device: both pass")
    expect(code(["127.0.0.1", "8.8.8.8"], port: 5280) == "scope", "this Mac and a public address: refused whole")
    for a in ["::ffff:127.0.0.1", "0.0.0.0", "::", "::127.0.0.1", "64:ff9b::7f00:1", "169.254.169.254"] {
        expect(code([a], port: 5280) == "scope", "LOOPBACK: \(a) stays refused on a declared port")
    }
    expect(code(["192.168.1.20"], port: 8450) == nil, "a LAN device on 8450 is not this Mac (as before)")
    expect(code(["8.8.8.8"], "internet", port: 8438) == nil, "an internet host on 8438 (as before)")
    expect(code(["93.184.216.34"], port: 5280) == "scope", "a public address under lan (as before)")
    expect(code(["127.0.0.2"], port: 5280, test: true) == nil, "the hook leaves the rule as it is")
    expect(RigNetGuard.rigPorts.contains(8437) && RigNetGuard.rigPorts.contains(8459)
           && !RigNetGuard.rigPorts.contains(5280), "Rig's ports: 8437...8459")
    if case .failure(let r) = RigNetGuard.check([addr("127.0.0.1")], scope: "lan", own: own, port: 8450) {
        expect(r.message == "the host is this Mac (never a target)", "the refusal's words are as before: \(r.message)")
    }
}

// MARK: WebSocket framing, HTTP

func serverFrame(_ op: UInt8, _ payload: [UInt8], fin: Bool = true, masked: Bool = false, rsv: UInt8 = 0) -> Data {
    var d = Data([(fin ? 0x80 : 0) | rsv | op])
    let n = payload.count
    let m: UInt8 = masked ? 0x80 : 0
    if n < 126 { d.append(m | UInt8(n)) } else if n <= 0xFFFF {
        d.append(m | 126); d.append(UInt8(n >> 8)); d.append(UInt8(n & 0xFF))
    } else {
        d.append(m | 127)
        for i in (0..<8).reversed() { d.append(UInt8((UInt64(n) >> (UInt64(i) * 8)) & 0xFF)) }
    }
    if masked { d.append(contentsOf: [0, 0, 0, 0]) }
    d.append(contentsOf: payload)
    return d
}

func testWSFraming() {
    var d = RigWS.Decoder(maxPayload: 1000)
    expect(d.feed(serverFrame(1, Array("hi".utf8))) == [.text("hi")], "a text frame")
    var e = d.feed(serverFrame(1, Array("he".utf8), fin: false))
    e += d.feed(serverFrame(9, [1, 2]))
    e += d.feed(serverFrame(0, Array("llo".utf8)))
    expect(e == [.ping(Data([1, 2])), .text("hello")], "fragments with a ping between: \(e)")
    // a split header and payload
    let f = serverFrame(1, Array(repeating: 0x61, count: 300))
    var parts: [RigWS.Event] = []
    for i in stride(from: 0, to: f.count, by: 7) { parts += d.feed(f[i..<min(f.count, i + 7)]) }
    expect(parts == [.text(String(repeating: "a", count: 300))], "a frame fed 7 bytes at a time")
    func fails(_ frames: [Data], _ code: UInt16, _ name: String) {
        var x = RigWS.Decoder(maxPayload: 1000)
        var ev: [RigWS.Event] = []
        for fr in frames { ev += x.feed(fr) }
        guard case .fail(let c, _)? = ev.last else { return expect(false, "PL7 ws \(name): not refused: \(ev)") }
        expect(c == code && x.failed, "PL7 ws \(name): code \(c)")
        expect(x.feed(serverFrame(1, Array("x".utf8))).isEmpty, "nothing after a failure (\(name))")
    }
    fails([serverFrame(1, Array("x".utf8), masked: true)], 1002, "a masked server frame")
    fails([serverFrame(2, [1, 2, 3])], 1003, "a binary message")
    fails([serverFrame(1, Array(repeating: 0x61, count: 1001))], 1009, "a message over the cap")
    // the cap is seen at the header: a 2^31-byte frame's header alone fails, nothing is buffered
    var big = Data([0x81, 127, 0, 0, 0, 0, 0x80, 0, 0, 0])
    big.append(Data(count: 10))
    fails([big], 1009, "a huge frame's header")
    fails([Data([0x81, 127, 0x80, 0, 0, 0, 0, 0, 0, 1])], 1002, "a length over 2^63")
    fails([serverFrame(1, Array(repeating: 0x61, count: 600), fin: false),
           serverFrame(0, Array(repeating: 0x61, count: 600))], 1009, "fragments adding up over the cap")
    fails([serverFrame(9, Array(repeating: 0, count: 126))], 1002, "a ping over 125 bytes")
    fails([serverFrame(9, [], fin: false)], 1002, "a fragmented ping")
    fails([serverFrame(1, [0xC3, 0x28])], 1007, "text that is not UTF-8")
    fails([serverFrame(1, Array("x".utf8), rsv: 0x40)], 1002, "a reserved bit")
    fails([serverFrame(0, Array("x".utf8))], 1002, "a continuation with no message")
    fails([serverFrame(1, Array("a".utf8), fin: false), serverFrame(1, Array("b".utf8))], 1002, "a new message inside")
    fails([serverFrame(3, [])], 1002, "an unknown opcode")
    var c = RigWS.Decoder(maxPayload: 1000)
    expect(c.feed(serverFrame(8, [0x03, 0xE8])) == [.close(1000)], "a close frame")
    // the client's frame: masked, and unmasks to the payload
    let out = RigWS.frame(.text, Data("hey".utf8), mask: [1, 2, 3, 4])
    expect(out[0] == 0x81 && out[1] == 0x83 && Array(out[2..<6]) == [1, 2, 3, 4], "a masked client frame")
    expect(zip(out[6...], [1, 2, 3] as [UInt8]).map { $0 ^ $1 } == Array("hey".utf8), "it unmasks")
    expect(RigWS.frame(.text, Data(count: 70000), mask: [0, 0, 0, 0])[1] == 0x80 | 127, "a 64-bit length")
    expect(RigWS.accept("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "RFC 6455's accept example")
    let head = RigHTTP.Head(status: 101, fields: [("upgrade", "websocket"), ("connection", "Upgrade"),
                                                  ("sec-websocket-accept", RigWS.accept("k"))])
    expect(RigWS.accepted(head, key: "k"), "an upgrade is accepted")
    expect(!RigWS.accepted(head, key: "other"), "the wrong accept key is refused")
    expect(!RigWS.accepted(RigHTTP.Head(status: 101, fields: head.fields + [("sec-websocket-extensions", "x")]),
                           key: "k"), "an extension nobody offered is refused")
    expect(!RigWS.accepted(RigHTTP.Head(status: 200, fields: head.fields), key: "k"), "200 is not an upgrade")
}

func testHTTP() {
    let L = RigNetLimits()
    guard case .success(let u) = RigNetURL.parse("http://192.168.1.20:8080/a/b?c", protos: ["http"]) else {
        return expect(false, "url")
    }
    if case .success(let d) = RigHTTP.request("POST", u, headers: ["X-Key": "v"], body: "é", limits: L) {
        let s = String(decoding: d, as: UTF8.self)
        expect(s.hasPrefix("POST /a/b?c HTTP/1.1\r\nHost: 192.168.1.20:8080\r\nX-Key: v\r\nContent-Length: 2\r\n"),
               "a request: \(s.debugDescription)")
        expect(s.hasSuffix("\r\n\r\né"), "its body")
    } else { expect(false, "a request was refused") }
    let bad: [(String, [String: Any], String)] = [
        ("GET", ["X": "a\r\nHost: evil"], "CRLF in a value"), ("GET", ["X": "a\nb"], "LF in a value"),
        ("GET", ["X": "a\u{0}"], "NUL"), ("GET", ["Host": "evil"], "Host"), ("GET", ["content-length": "1"], "length"),
        ("GET", ["Transfer-Encoding": "chunked"], "TE"), ("GET", ["Proxy-Foo": "x"], "proxy-"),
        ("GET", ["Bad Name": "x"], "a space in a name"), ("GET", ["X:": "x"], "a colon in a name"),
        ("GET", ["X": 5], "a number"), ("GET", ["X": "é"], "non-ASCII"), ("PATCH", [:], "a method"),
        ("GET", ["Connection": "keep-alive"], "Connection"), ("GET", ["Upgrade": "h2c"], "Upgrade"),
    ]
    for (m, h, name) in bad {
        if case .success = RigHTTP.request(m, u, headers: h, body: nil, limits: L) {
            expect(false, "PL7 http header injection: \(name) passed")
        } else { expect(true, "") }
    }
    func parse(_ chunks: [String], end: Bool = false, limits: RigNetLimits = RigNetLimits()) -> RigHTTP.Parser.State {
        var p = RigHTTP.Parser(limits: limits)
        var st = RigHTTP.Parser.State.more
        for c in chunks { st = p.feed(Data(c.utf8)) }
        if end { st = p.end() }
        return st
    }
    if case .done(let h, let b) = parse(["HTTP/1.1 200 OK\r\nContent-Le", "ngth: 5\r\nX-A: 1\r\nx-a: 2\r\n\r\nhel",
                                         "lo"]) {
        expect(h.status == 200 && String(decoding: b, as: UTF8.self) == "hello", "a split response")
        expect(h.dictionary["x-a"] == "1, 2", "repeated headers joined")
    } else { expect(false, "a split response") }
    if case .done(_, let b) = parse(["HTTP/1.1 100 Continue\r\n\r\n",
                                     "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n",
                                     "3;x=y\r\nabc\r\n2\r\nde\r\n0\r\nT: 1\r\n\r\n"]) {
        expect(String(decoding: b, as: UTF8.self) == "abcde", "100 Continue, then chunked with a trailer")
    } else { expect(false, "chunked") }
    if case .done(_, let b) = parse(["HTTP/1.0 200 OK\r\n\r\nto the end"], end: true) {
        expect(String(decoding: b, as: UTF8.self) == "to the end", "a body read to the close")
    } else { expect(false, "close-delimited") }
    var small = RigNetLimits()
    small.bodyMaxBytes = 10
    small.headMaxBytes = 64
    let fails: [([String], Bool, RigNetLimits, String, String)] = [
        (["HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n"], false, small, "too-large", "a length over the cap"),
        (["HTTP/1.1 200 OK\r\n\r\n", String(repeating: "x", count: 11)], false, small, "too-large",
         "a body to the close"),
        (["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n"], false, small, "too-large", "a chunk over"),
        (["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\n"], false, L, "failed", "TE+CL"),
        (["HTTP/1.1 200 OK\r\nContent-Length: 3\r\nContent-Length: 4\r\n\r\n"], false, L, "failed", "two lengths"),
        (["HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n"], false, L, "failed", "gzip"),
        (["HTTP/1.1 200 OK\r\nX: " + String(repeating: "a", count: 80)], false, small, "failed", "a head over"),
        (["HTTP/2 200\r\n\r\n"], false, L, "failed", "not 1.x"), (["HTTP/1.1 200 OK\r\n X: folded\r\n\r\n"],
                                                                     false, L, "failed", "a folded line"),
        (["HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab"], true, L, "failed", "cut short"),
        (["HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n"], false, L, "failed", "a negative length"),
    ]
    for (chunks, end, lim, want, name) in fails {
        if case .fail(_, let code) = parse(chunks, end: end, limits: lim) {
            expect(code == want, "PL7 http \(name): \(code) (want \(want))")
        } else { expect(false, "PL7 http \(name): not refused") }
    }
    // redirects: the Location as an absolute URL (then checked like any URL)
    let h302 = { (loc: String) in RigHTTP.Head(status: 302, fields: [("location", loc)]) }
    expect(RigHTTP.location(h302("/x"), from: u) == "http://192.168.1.20:8080/x", "an absolute path")
    expect(RigHTTP.location(h302("c"), from: u) == "http://192.168.1.20:8080/a/c", "a relative path")
    expect(RigHTTP.location(h302("//evil.example/"), from: u) == "http://evil.example/", "a network path")
    expect(RigHTTP.location(h302("https://x.example/"), from: u) == "https://x.example/", "absolute")
    expect(RigHTTP.location(RigHTTP.Head(status: 200, fields: [("location", "/x")]), from: u) == nil,
           "200 is no redirect")
}

func testCoalescer() {
    var c = RigTopicCoalescer()
    expect(c.offer("song", now: 1) == .now, "the first change goes at once")
    expect(c.offer("snapshot", now: 1.001) == .now, "another topic has its own rate")
    guard case .later(let s) = c.offer("song", now: 1.01) else { return expect(false, "the second within 50 ms waits") }
    expect(abs(s - 0.04) < 1e-6, "it waits for the rest of the 50 ms: \(s)")
    expect(c.offer("song", now: 1.02) == .waiting, "a third joins the wait (the latest value goes)")
    c.fire("song", now: 1.05)
    expect(c.offer("song", now: 1.2) == .now, "after the gap, at once again")
    // 20 a second at most: 200 offers over one second give at most 21 sends
    var d = RigTopicCoalescer()
    var sent = 0
    var due: TimeInterval?
    for i in 0..<200 {
        let t = Double(i) * 0.005
        if let x = due, t >= x { d.fire("t", now: t); sent += 1; due = nil }
        switch d.offer("t", now: t) {
        case .now: sent += 1
        case .later(let w): due = t + w
        case .waiting: break
        }
    }
    expect(sent <= 21 && sent >= 19, "PL7 state flood: \(sent) events in a second (≤ 20/s)")
}

// MARK: the session's integration gate

func testIntegrationGate() {
    let extra: Set<String> = ["rig.get", "rig.subscribe", "net.ws.open", "net.ws.send", "net.ws.close", "net.http"]
    let s = session("integration", #"{"read":["song","lock"],"net":[{"proto":"ws","host":"10.0.0.2","port":1,"#
                    + #""scope":"lan"}]}"#, extra: extra)
    func out(_ id: Int, _ m: String, _ args: String, _ t: TimeInterval) -> [RigPluginSession.Output] {
        s.receive(msg(#"{"v":1,"t":"call","id":\#(id),"method":"\#(m)","args":\#(args)}"#), now: t)
    }
    func passed(_ o: [RigPluginSession.Output]) -> Bool {
        o.contains { if case .hostCall = $0 { return true }; return false }
    }
    expect(passed(out(1, "rig.get", #"{"what":"song"}"#, 1)), "a granted topic goes to the page")
    expect(errCode(out(2, "rig.get", #"{"what":"setlist"}"#, 1)) == "no-permission", "PL7 a topic not granted")
    expect(errCode(out(3, "rig.get", #"{"what":"secrets"}"#, 1)) == "invalid", "not a topic")
    expect(errCode(out(4, "rig.get", #"{"what":5}"#, 1)) == "invalid", "a number")
    expect(errCode(out(5, "rig.subscribe", #"{"topics":["song","library.index"]}"#, 1)) == "no-permission",
           "PL7 subscribe to one topic not granted refuses all")
    expect(errCode(out(6, "rig.subscribe", #"{"topics":["song","song"]}"#, 1)) == "invalid", "a repeated topic")
    expect(errCode(out(7, "rig.subscribe", #"{"topics":[]}"#, 1)) == "invalid", "no topic")
    // rig.get 2 a second: the second passed above at t=1 (one token left); then one more, then refused
    expect(passed(out(8, "rig.get", #"{"what":"lock"}"#, 1)), "the second get in a second")
    expect(errCode(out(9, "rig.get", #"{"what":"lock"}"#, 1)) == "rate-limited", "PL7 the third get in a second")
    expect(passed(out(10, "rig.get", #"{"what":"lock"}"#, 1.6)), "half a second later, one more")
    // subscribe: 2 a second, burst 4
    var subs = 0
    for i in 0..<6 where passed(out(20 + i, "rig.subscribe", #"{"topics":["song"]}"#, 2)) { subs += 1 }
    expect(subs == 4, "subscribe's burst is 4: \(subs)")
    // net.http 1 a second
    expect(passed(out(30, "net.http", #"{"url":"http://10.0.0.2:1/"}"#, 3)), "an http call")
    expect(errCode(out(31, "net.http", #"{"url":"http://10.0.0.2:1/"}"#, 3.5)) == "rate-limited",
           "PL7 the 2nd http in 1 s")
    // net.ws.* 50 a second
    var ws = 0
    for i in 0..<60 where passed(out(100 + i, "net.ws.send", #"{"sock":"s1","text":"x"}"#, 4)) { ws += 1 }
    expect(ws == 50, "PL7 net.ws flood: \(ws) of 60 passed (50/s)")
    // an importer can't call them (kind), and an integration without `read` can't get
    let imp = session("importer", #"{"write":["samples"]}"#, extra: extra)
    let io = imp.receive(msg(#"{"v":1,"t":"call","id":1,"method":"rig.get","args":{"what":"song"}}"#), now: 1)
    expect(errCode(io) == "unknown-method", "an importer's rig.get")
    let bare = session("integration", "{}", extra: extra)
    let bo = bare.receive(msg(#"{"v":1,"t":"call","id":1,"method":"rig.get","args":{"what":"song"}}"#), now: 1)
    expect(errCode(bo) == "no-permission", "no read permission")
    // a handler's no-permission counts toward probing (20 in a minute: stopped)
    let p = session("integration", #"{"read":["song"]}"#, extra: extra)
    var end: (String, Bool)?
    for i in 0..<20 where end == nil {
        end = ended(p.handlerRefused("no-permission", "net.ws.open", now: 1 + Double(i) * 0.01))
    }
    expect(end?.1 == false && end?.0.contains("probing") == true,
           "PL7 20 net refusals stop it: \(String(describing: end))")
    let q = session("integration", #"{"read":["song"]}"#, extra: extra)
    var qe: (String, Bool)?
    for i in 0..<100 where qe == nil { qe = ended(q.handlerRefused("rate-limited", "net.http", now: 1)) }
    expect(qe?.1 == true, "PL7 100 broker refusals suspend it")
    expect(q.handlerRefused("scope", "x", now: 2).isEmpty, "other codes count nothing")
    let im = session("importer", #"{"write":["samples"]}"#, extra: extra)
    var ie: (String, Bool)?
    for i in 0..<100 where ie == nil { ie = ended(im.handlerRefused("no-permission", "fs.list", now: 1 + Double(i))) }
    expect(ie == nil, "an importer's handler refusals are PL3's to count (not these)")
}

// MARK: the broker against a fake server

/// A loopback server that speaks just enough HTTP and WebSocket (RFC 6455, server side) for the broker's tests.
final class FakeNetServer {
    let listener: NWListener
    let queue = DispatchQueue(label: "fake.net")
    private(set) var port: UInt16 = 0
    private let lock = NSLock()
    private var _accepted = 0
    private var _paths: [String] = []
    private var _closeFrames: [UInt16] = []
    private var _ended = 0
    var accepted: Int { lock.lock(); defer { lock.unlock() }; return _accepted }
    var paths: [String] { lock.lock(); defer { lock.unlock() }; return _paths }
    /// Close frames the broker sent (their codes), and connections that ended (pl7-security-midway N1, S5).
    var closeFrames: [UInt16] { lock.lock(); defer { lock.unlock() }; return _closeFrames }
    var ended: Int { lock.lock(); defer { lock.unlock() }; return _ended }

    /// `everywhere`: every interface, IPv4 and IPv6 (LOOPBACK's tests reach it on 127.0.0.1, ::1 and the LAN address).
    init?(everywhere: Bool = false) {
        let p = NWParameters.tcp
        if !everywhere { p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any) }
        guard let l = try? NWListener(using: p) else { return nil }
        listener = l
        var ready = false
        l.stateUpdateHandler = { st in if case .ready = st { ready = true } }
        l.newConnectionHandler = { [weak self] c in self?.accept(c) }
        l.start(queue: queue)
        spinMain(until: { ready }, timeout: 5)
        guard ready, let n = l.port?.rawValue else { return nil }
        port = n
    }

    func stop() { listener.cancel() }

    private func accept(_ c: NWConnection) {
        lock.lock(); _accepted += 1; lock.unlock()
        var counted = false
        c.stateUpdateHandler = { [weak self] st in
            switch st {
            case .cancelled, .failed:
                guard let self, !counted else { return }
                counted = true
                self.lock.lock(); self._ended += 1; self.lock.unlock()
            default: break
            }
        }
        c.start(queue: queue)
        var buf = Data()
        func readHead() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] d, _, end, _ in
                guard let self else { return }
                if let d { buf.append(d) }
                if let r = buf.range(of: Data("\r\n\r\n".utf8)) {
                    let head = String(decoding: buf[..<r.lowerBound], as: UTF8.self)
                    let rest = Data(buf[r.upperBound...])
                    let path = head.split(separator: " ").dropFirst().first.map(String.init) ?? "/"
                    self.lock.lock(); self._paths.append(path); self.lock.unlock()
                    if let k = head.components(separatedBy: "\r\n").first(where: {
                        $0.lowercased().hasPrefix("sec-websocket-key:")
                    }) {
                        let key = k.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)
                        self.websocket(c, key: key, path: path, rest)
                    } else {
                        self.http(c, path)
                    }
                    return
                }
                if end { c.cancel() } else { readHead() }
            }
        }
        readHead()
    }

    private func send(_ c: NWConnection, _ s: String, close: Bool = true) {
        c.send(content: Data(s.utf8), completion: .contentProcessed { _ in if close { c.cancel() } })
    }

    private func http(_ c: NWConnection, _ path: String) {
        let me = "http://lan.test:\(port)"
        switch path {
        case "/ok": send(c, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nX-T: 1\r\n\r\nok")
        case "/same": send(c, "HTTP/1.1 302 Found\r\nLocation: /ok\r\nContent-Length: 0\r\n\r\n")
        case "/other-host": send(c, "HTTP/1.1 302 Found\r\nLocation: http://public.test:\(port)/ok\r\n\r\n")
        // another host the manifest allows, in scope: refused only because it is another host (permissions.md `net`)
        case "/allowed-other": send(c, "HTTP/1.1 302 Found\r\nLocation: http://lan2.test:\(port)/ok\r\n\r\n")
        case "/public-ip": send(c, "HTTP/1.1 301 Moved\r\nLocation: http://93.184.216.34:\(port)/ok\r\n\r\n")
        case "/other-port": send(c, "HTTP/1.1 307 Temporary\r\nLocation: http://lan.test:1/ok\r\n\r\n")
        case "/net-path": send(c, "HTTP/1.1 302 Found\r\nLocation: //public.test:\(port)/ok\r\n\r\n")
        case "/loop": send(c, "HTTP/1.1 302 Found\r\nLocation: \(me)/loop\r\n\r\n")
        case "/userinfo": send(c, "HTTP/1.1 302 Found\r\nLocation: http://lan.test:\(port)@public.test/\r\n\r\n")
        case "/big": send(c, "HTTP/1.1 200 OK\r\n\r\n" + String(repeating: "x", count: 70000))
        case "/chunked": send(c, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nab\r\n0\r\n\r\n")
        case "/slow": break // never answers
        // pl7-security-midway S1: a negative chunk size (trapped in take(-1))
        case "/chunkneg": send(c, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n-1\r\nxx\r\n0\r\n\r\n")
        // N3: endless trailers, and endless interim responses
        case "/trailers":
            send(c, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n"
                 + String(repeating: "a: b\r\n", count: 5000) + "\r\n")
        case "/interim": send(c, String(repeating: "HTTP/1.1 100 Continue\r\n\r\n", count: 50)
                              + "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
        // S8: 40 KiB of '/' (82 KiB once Foundation escapes it as \/)
        case "/slashes":
            send(c, "HTTP/1.1 200 OK\r\nContent-Length: 40960\r\n\r\n" + String(repeating: "/", count: 40960))
        default: send(c, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
        }
    }

    private func frame(_ op: UInt8, _ p: Data) -> Data { serverFrame(op, Array(p)) }

    private func websocket(_ c: NWConnection, key: String, path: String, _ rest: Data) {
        if path == "/refuse" { return send(c, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n") }
        send(c, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
             + "Sec-WebSocket-Accept: \(RigWS.accept(key))\r\n\r\n", close: false)
        var buf = rest
        var stopReading = false
        var quiet = false // "quiet": no more echoes (N1's backlog)
        func handle() {
            // client frames: masked; text commands drive the tests
            while buf.count >= 6 {
                let b = [UInt8](buf.prefix(14))
                var len = Int(b[1] & 0x7F), at = 2
                if len == 126 { len = Int(b[2]) << 8 | Int(b[3]); at = 4 }
                guard buf.count >= at + 4 + len else { return }
                let mask = [UInt8](buf[buf.startIndex + at ..< buf.startIndex + at + 4])
                // (unmasked in one pass: an index loop at -Onone took seconds for a 60 KiB frame)
                let p = buf[buf.startIndex + at + 4 ..< buf.startIndex + at + 4 + len].enumerated()
                    .map { $0.element ^ mask[$0.offset & 3] }
                buf = Data(buf.dropFirst(at + 4 + len))
                let op = b[0] & 0x0F
                if op == 8 {
                    let code = p.count >= 2 ? UInt16(p[0]) << 8 | UInt16(p[1]) : 0
                    self.lock.lock(); self._closeFrames.append(code); self.lock.unlock()
                    c.cancel()
                    return
                }
                guard op == 1 else { continue }
                let t = String(decoding: p, as: UTF8.self)
                switch t {
                case "flood":
                    var d = Data()
                    for i in 0..<300 { d.append(frame(1, Data("m\(i)".utf8))) }
                    c.send(content: d, completion: .contentProcessed { _ in })
                case "big": c.send(content: frame(1, Data(count: 70000)), completion: .contentProcessed { _ in })
                case "quotes":
                    // fits 64 KiB as text but not once JSON-escaped (each control byte becomes \u00xx)
                    c.send(content: frame(1, Data(repeating: 0x01, count: 20000)),
                           completion: .contentProcessed { _ in })
                case "binary": c.send(content: frame(2, Data([1, 2])), completion: .contentProcessed { _ in })
                case "masked":
                    c.send(content: serverFrame(1, [0x61], masked: true), completion: .contentProcessed { _ in })
                case "bye": c.send(content: frame(8, Data([0x03, 0xE8])), completion: .contentProcessed { _ in })
                case "ping": c.send(content: frame(9, Data("p".utf8)), completion: .contentProcessed { _ in })
                case "slashes":
                    c.send(content: frame(1, Data(repeating: 0x2F, count: 40 * 1024)),
                           completion: .contentProcessed { _ in })
                case "pingflood", "pongflood":
                    // pl7-security-midway S3: 125-byte control frames as fast as the socket takes them, and never read
                    // again (so every pong the broker queues stays in Rig)
                    stopReading = true
                    var chunk = Data()
                    let op: UInt8 = t == "pingflood" ? 0x89 : 0x8A
                    while chunk.count < 60 * 1024 {
                        chunk.append(op)
                        chunk.append(125)
                        chunk.append(Data(count: 125))
                    }
                    func blast() {
                        c.send(content: chunk, completion: .contentProcessed { e in if e == nil { blast() } })
                    }
                    blast()
                    return
                case "quiet": quiet = true
                case "fragments":
                    // S2: a text frame, then 100 000 empty continuations, in one write
                    var d = Data([0x01, 0x00])
                    for _ in 0..<100_000 { d.append(contentsOf: [0x00, 0x00]) }
                    c.send(content: d, completion: .contentProcessed { _ in })
                default:
                    guard !quiet else { continue }
                    c.send(content: frame(1, Data("echo:\(t)".utf8)), completion: .contentProcessed { _ in })
                }
            }
        }
        func read() {
            guard !stopReading else { return }
            c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { d, _, end, e in
                if let d { buf.append(d); handle() }
                if end || e != nil { c.cancel() } else { read() }
            }
        }
        handle()
        read()
    }
}

/// One attempt that must be refused: (name, the code it got or what got through). nil code = it passed.
var netEscapes: [(String, String?, String)] = []

func testBroker() {
    guard let srv = FakeNetServer() else { return expect(false, "the fake server did not start") }
    defer { srv.stop() }
    let port = Int(srv.port)
    var dns: [String: [[String]]] = [
        "lan.test": [["127.0.0.1"]], "lan2.test": [["127.0.0.1"]], "public.test": [["93.184.216.34"]],
        "rebind1.test": [["93.184.216.34"], ["127.0.0.1"]], // public, then private
        "rebind2.test": [["127.0.0.1"], ["93.184.216.34"]], // private, then public
        "mixed.test": [["127.0.0.1", "93.184.216.34"]],
        "rebind3.test": [["93.184.216.34"], ["127.0.0.1"]], "rebind4.test": [["127.0.0.1"], ["93.184.216.34"]],
        "mapped.test": [["::ffff:127.0.0.1"]], "loop6.test": [["::1"]], "loop2.test": [["127.0.0.2"]],
    ]
    if let mine = RigNetAddr.own().first(where: { $0.isV4 && $0.kind == .privateLan }) {
        dns["own.test"] = [[mine.description]]
    }
    var resolves: [String: Int] = [:]
    var hooks = RigNetHooks()
    hooks.loopbackAsLan = true
    hooks.resolve = { name in
        resolves[name, default: 0] += 1
        guard var seq = dns[name], !seq.isEmpty else { return nil }
        let a = seq.count > 1 ? seq.removeFirst() : seq[0]
        dns[name] = seq
        return a.map(addr)
    }
    let names = ["lan.test", "lan2.test", "rebind1.test", "rebind2.test", "rebind3.test", "rebind4.test",
                 "mixed.test", "mapped.test", "loop6.test",
                 "loop2.test", "own.test", "public.test"]
    var entries: [Any] = names.map { ["proto": "ws", "host": $0, "port": port, "scope": "lan"] }
    entries += names.map { ["proto": "http", "host": $0, "port": port, "scope": "lan"] }
    entries.append(["proto": "ws", "host": "$setting:host", "port": port, "scope": "lan"])
    entries.append(["proto": "ws", "host": "127.0.0.1", "port": port, "scope": "internet"])
    var settings: [String: Any] = ["host": "lan.test"]
    var events: [(String, [String: Any])] = []
    var limits = RigNetLimits()
    limits.openTimeout = 3
    limits.httpTimeout = 3
    let net = RigPluginNet(pluginId: "org.example.t", net: entries, limits: limits, hooks: hooks,
                           settings: { settings }, event: { events.append(($0, $1)) })
    // LOOPBACK: the fake server's port counts as one Rig listens on, so ::1, 127.0.0.2 and the Mac's own LAN
    // address (all this Mac, all declared) are refused below; 127.0.0.1 is the hook's LAN stand-in and still passes
    net.rigPorts = { [port] }
    func call(_ f: (@escaping RigNetDone) -> Void) -> Result<Any, RigPluginCallError>? {
        var r: Result<Any, RigPluginCallError>?
        f { r = $0 }
        spinMain(until: { r != nil }, timeout: 8)
        return r
    }
    func open(_ url: String) -> Result<Any, RigPluginCallError>? { call { net.wsOpen(["url": url], $0) } }
    func code(_ r: Result<Any, RigPluginCallError>?) -> String? {
        if case .failure(let e)? = r { return e.code }
        return r == nil ? "no answer" : nil
    }
    func sock(_ r: Result<Any, RigPluginCallError>?) -> String? {
        if case .success(let v)? = r { return (v as? [String: Any])?["sock"] as? String }
        return nil
    }
    func refused(_ name: String, _ r: Result<Any, RigPluginCallError>?, _ want: String) {
        let c = code(r)
        netEscapes.append((name, c, want))
        expect(c == want, "PL7 escape \(name): \(c ?? "it passed") (want \(want))")
    }
    let acceptedBefore = srv.accepted

    // a good socket: open, echo, send, close
    let s1 = sock(open("ws://lan.test:\(port)/chat"))
    expect(s1 != nil, "a LAN socket opens")
    expect(net.connectedTo.last == "127.0.0.1", "it went to the checked address: \(net.connectedTo)")
    expect(resolves["lan.test"] == 1, "one resolution per connect: \(resolves)")
    if let s1 {
        expect(code(call { net.wsSend(["sock": s1, "text": "hello"], $0) }) == nil, "a send")
        spinMain(until: { events.contains { ($0.1["text"] as? String) == "echo:hello" } }, timeout: 3)
        expect(events.contains { $0.0 == "net.ws.message" && ($0.1["text"] as? String) == "echo:hello" },
               "the echo arrives as net.ws.message: \(events.map { $0.0 })")
        _ = call { net.wsSend(["sock": s1, "text": "ping"], $0) }
        _ = call { net.wsSend(["sock": s1, "text": "after-ping"], $0) }
        spinMain(until: { events.contains { ($0.1["text"] as? String) == "echo:after-ping" } }, timeout: 3)
        expect(events.contains { ($0.1["text"] as? String) == "echo:after-ping" }, "a ping is answered and it goes on")
        expect(code(call { net.wsClose(["sock": s1], $0) }) == nil, "a close")
        refused("send on a closed socket", call { net.wsSend(["sock": s1, "text": "x"], $0) }, "scope")
    }
    refused("send on a socket that never was", call { net.wsSend(["sock": "s99", "text": "x"], $0) }, "scope")
    // the $setting host: as set, then injected
    expect(sock(open("ws://lan.test:\(port)/")) != nil, "the $setting entry (and the literal one) match")
    settings["host"] = "lan.test:\(port)"
    refused("$setting host with a port", open("ws://public.test:\(port)/"), "scope")
    for v in ["127.0.0.1:\(port)", "user@lan.test", "lan.test/x", "public.test#", "localhost"] {
        settings["host"] = v
        // a URL with userinfo or localhost is invalid on its own; 127.0.0.1:port matches the literal internet-scope
        // entry (not the dropped $setting one) and is refused after DNS; the rest match no entry
        let want = v.contains("@") || v == "localhost" ? "invalid" : v.hasPrefix("127.") ? "scope" : "no-permission"
        refused("$setting host \(v)", open("ws://\(v.split(separator: "/")[0])/"), want)
    }
    settings["host"] = "lan.test"
    // URLs outside the entries
    refused("another port", open("ws://lan.test:1/"), "no-permission")
    refused("another host", open("ws://evil.test:\(port)/"), "no-permission")
    refused("userinfo", open("ws://lan.test:\(port)@public.test/"), "invalid")
    refused("an http URL to ws.open", open("http://lan.test:\(port)/"), "invalid")
    // after DNS
    refused("a public address under lan", open("ws://public.test:\(port)/"), "scope")
    refused("DNS rebinding: public, then private (1st)", open("ws://rebind1.test:\(port)/"), "scope")
    expect(sock(open("ws://rebind1.test:\(port)/")) != nil, "… the 2nd resolution is private: allowed (re-checked)")
    expect(sock(open("ws://rebind2.test:\(port)/")) != nil, "DNS rebinding: private, then public (1st allowed)")
    refused("DNS rebinding: private, then public (2nd)", open("ws://rebind2.test:\(port)/"), "scope")
    refused("a mixed answer", open("ws://mixed.test:\(port)/"), "scope")
    refused("v4-mapped ::ffff:127.0.0.1", open("ws://mapped.test:\(port)/"), "scope")
    refused("::1 on a port Rig uses", open("ws://loop6.test:\(port)/"), "scope")
    refused("127.0.0.2 on a port Rig uses", open("ws://loop2.test:\(port)/"), "scope")
    if dns["own.test"] != nil {
        refused("the Mac's own LAN address on a port Rig uses", open("ws://own.test:\(port)/"), "scope")
    }
    refused("loopback under internet scope", open("ws://127.0.0.1:\(port)/"), "scope")
    refused("the server refuses the upgrade", open("ws://lan.test:\(port)/refuse"), "failed")
    // floods and sizes (each closes that socket; the plugin hears net.ws.closed)
    func closedAfter(_ cmd: String) -> (Int, [String: Any]?) {
        guard let s = sock(open("ws://lan.test:\(port)/\(cmd)")) else { return (-1, nil) }
        let before = events.count
        _ = call { net.wsSend(["sock": s, "text": cmd], $0) }
        spinMain(until: { events.contains { $0.0 == "net.ws.closed" && ($0.1["sock"] as? String) == s } }, timeout: 4)
        let mine = events[before...].filter { ($0.1["sock"] as? String) == s }
        return (mine.filter { $0.0 == "net.ws.message" }.count, mine.first { $0.0 == "net.ws.closed" }?.1)
    }
    let (fl, fc) = closedAfter("flood")
    expect(fc?["reason"] as? String == "rate-limited" && fl <= 50,
           "PL7 inbound flood: \(fl) delivered, then \(String(describing: fc))")
    netEscapes.append(("inbound flood (300 messages at once)", fc?["reason"] as? String, "rate-limited"))
    let (_, bc) = closedAfter("big")
    expect(bc?["code"] as? Int == 1009, "a 70 KB message closes the socket: \(String(describing: bc))")
    netEscapes.append(("a 70 KB message", (bc?["code"] as? Int).map { "\($0)" }, "1009"))
    let (_, qc) = closedAfter("quotes")
    // pl7-skeptic S7: the close code too (1009, as the decoder's own size and fragment caps)
    expect(qc?["reason"] as? String == "too-large" && qc?["code"] as? Int == 1009,
           "a message over 64 KiB once escaped: \(String(describing: qc))")
    netEscapes.append(("a message over 64 KiB once JSON-escaped", qc?["reason"] as? String, "too-large"))
    let (_, nc) = closedAfter("binary")
    expect(nc?["code"] as? Int == 1003, "a binary message closes it: \(String(describing: nc))")
    let (_, mc) = closedAfter("masked")
    expect(mc?["code"] as? Int == 1002, "a masked server frame closes it: \(String(describing: mc))")
    let (_, yc) = closedAfter("bye")
    expect(yc?["code"] as? Int == 1000, "the server's close: \(String(describing: yc))")
    // 4 sockets at most
    var socks: [String] = []
    for _ in 0..<4 { if let s = sock(open("ws://lan.test:\(port)/")) { socks.append(s) } }
    // (the earlier rebind sockets are still open: close down to none first)
    for _ in 0..<2 { _ = open("ws://lan.test:\(port)/") }
    refused("a 5th socket", open("ws://lan.test:\(port)/"), "rate-limited")
    netEscapes.append(("sockets open", "\(net.openSockets)", "4"))
    expect(net.openSockets == 4, "4 sockets open: \(net.openSockets)")
    net.closeAll()
    _ = socks

    // net.http
    let h = RigPluginNet(pluginId: "org.example.h", net: entries, limits: limits, hooks: hooks,
                         settings: { settings }, event: { _, _ in })
    var clock: TimeInterval = 0
    func get(_ path: String, host: String = "lan.test",
             _ extra: [String: Any] = [:]) -> Result<Any, RigPluginCallError>? {
        clock += 2.1 // the minute window counts; space the calls out on its clock
        var a: [String: Any] = ["url": "http://\(host):\(port)\(path)"]
        for (k, v) in extra { a[k] = v }
        return call { h.http(a, now: clock, $0) }
    }
    if case .success(let v)? = get("/ok"), let d = v as? [String: Any] {
        expect(d["status"] as? Int == 200 && d["body"] as? String == "ok", "an http GET: \(d)")
        expect((d["headers"] as? [String: String])?["x-t"] == "1", "its headers, lowercased")
    } else { expect(false, "an http GET failed") }
    if case .success(let v)? = get("/same"), let d = v as? [String: Any] {
        expect(d["status"] as? Int == 200, "a redirect to the same host is followed (checked again)")
    } else { expect(false, "a same-host redirect failed") }
    if case .success(let v)? = get("/chunked"), let d = v as? [String: Any] {
        expect(d["body"] as? String == "ab", "a chunked body")
    } else { expect(false, "chunked failed") }
    refused("a redirect to another host (a public one)", get("/other-host"), "scope")
    refused("a redirect to a public address", get("/public-ip"), "scope")
    expect(code(get("/ok", host: "lan2.test")) == nil, "lan2.test itself is allowed (its own URL)")
    refused("a redirect to another allowed LAN host", get("/allowed-other"), "scope")
    refused("a redirect to another port", get("/other-port"), "scope")
    refused("a redirect by network path", get("/net-path"), "scope")
    refused("a redirect with userinfo", get("/userinfo"), "invalid")
    refused("a redirect loop", get("/loop"), "failed")
    refused("a body over 64 KiB", get("/big"), "too-large")
    refused("http to a public address under lan", get("/ok", host: "public.test"), "scope")
    refused("http DNS rebinding: public, then private (1st)", get("/ok", host: "rebind3.test"), "scope")
    expect(code(get("/ok", host: "rebind3.test")) == nil, "… the 2nd resolution is private: allowed (re-checked)")
    expect(code(get("/ok", host: "rebind4.test")) == nil, "http DNS rebinding: private, then public (1st allowed)")
    refused("http DNS rebinding: private, then public (2nd)", get("/ok", host: "rebind4.test"), "scope")
    refused("a header with CRLF", get("/ok", ["headers": ["X": "a\r\nHost: evil"]]), "invalid")
    refused("a Host header", get("/ok", ["headers": ["Host": "evil"]]), "invalid")
    refused("an unknown method", get("/ok", ["method": "PATCH"]), "invalid")
    refused("15 s each (3 s here)", get("/slow"), "timeout")
    // the 30-a-minute window (the session's 1/s bucket is tested above; here the broker's own count)
    var limited = 0
    for _ in 0..<40 {
        clock += 0.01
        if case .failure(let e)? = call({ h.http(["url": "http://lan.test:\(port)/ok"], now: clock, $0) }),
           e.code == "rate-limited" { limited += 1 }
    }
    expect(limited >= 10, "PL7 http flood: \(limited) of 40 refused in a minute (30 a minute)")
    netEscapes.append(("net.http over 30 a minute", limited >= 10 ? "rate-limited" : nil, "rate-limited"))
    // every connection the server saw came from the broker, to checked addresses only
    expect(Set(net.connectedTo + h.connectedTo) == ["127.0.0.1"], "only 127.0.0.1 was connected to")
    expect(srv.accepted - acceptedBefore == net.connections + h.connections, // (connectedTo keeps the last 16)
           "the server saw exactly the broker's connections: \(srv.accepted - acceptedBefore)")
    h.closeAll()
    if case .failure(let e)? = call({ h.http(["url": "http://lan.test:\(port)/ok"], now: clock + 100, $0) }) {
        expect(e.code == "stopped", "after closeAll nothing new runs")
    }
}

// MARK: pl7-security-midway (each reproduced probe is a regression test here)

func rssMB() -> Double {
    var info = mach_task_basic_info()
    var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size) / 4
    let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
        }
    }
    return kr == KERN_SUCCESS ? Double(info.resident_size) / 1_048_576 : -1
}

/// Pure parts: S1 (chunk sizes), S2 (fragments, on a GCD queue as the broker runs it), N2, N3, N5, N7, S7, S8, S9.
func testReviewPure() {
    // S1: Int(_:radix:) took a sign; "-1" trapped in take(-1) (exit 133). Each must fail, none may trap.
    for size in ["-1", "+1", "-0", "0x1", "１", "1 1", "123456789"] {
        var p = RigHTTP.Parser(limits: RigNetLimits())
        let st = p.feed(Data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n\(size)\r\nxx\r\n0\r\n\r\n".utf8))
        if case .fail(_, let code) = st { expect(code == "failed", "S1 chunk size \(size): \(code)") }
        else { expect(false, "PL7 S1: chunk size \(size.debugDescription) was accepted: \(st)") }
    }
    var okp = RigHTTP.Parser(limits: RigNetLimits())
    let okBody = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nA\r\n0123456789\r\n0\r\n\r\n"
    if case .done(_, let b) = okp.feed(Data(okBody.utf8)) {
        expect(b.count == 10, "an upper-case hex chunk size")
    } else { expect(false, "S1: a good chunk size was refused") }
    // S2: 100 000 empty continuations at once, on a serial queue (512 KiB stack): crashed at 300 (-Onone)
    let g = DispatchGroup()
    var s2: [RigWS.Event] = []
    var s2Time: TimeInterval = 0
    g.enter()
    DispatchQueue(label: "rig.plugin.net.test").async {
        var d = Data([0x01, 0x00])
        for _ in 0..<100_000 { d.append(contentsOf: [0x00, 0x00]) }
        var dec = RigWS.Decoder(maxPayload: 64 * 1024)
        let t0 = Date()
        s2 = dec.feed(d)
        s2Time = Date().timeIntervalSince(t0)
        g.leave()
    }
    g.wait()
    if case .fail(let code, _)? = s2.last { expect(code == 1009, "PL7 S2: \(code)") } else {
        expect(false, "PL7 S2: 100 000 empty continuations were not refused: \(s2.count) events")
    }
    expect(s2Time < 1, "S2: refused in \(s2Time) s")
    // a message in 128 fragments still arrives; 129 is refused
    func frags(_ n: Int) -> [RigWS.Event] {
        var d = serverFrame(1, Array("a".utf8), fin: false)
        for i in 1..<n { d.append(serverFrame(0, Array("a".utf8), fin: i == n - 1)) }
        var dec = RigWS.Decoder(maxPayload: 64 * 1024)
        return dec.feed(d)
    }
    expect(frags(128) == [.text(String(repeating: "a", count: 128))], "128 fragments make one message")
    if case .fail(1009, _)? = frags(130).last { expect(true, "") } else { expect(false, "S2: 130 fragments passed") }
    // the decoder in place: 32 768 pongs in one 64 KiB read decode in linear time
    var pongs = Data()
    for _ in 0..<32_768 { pongs.append(contentsOf: [0x8A, 0x00]) }
    var pd = RigWS.Decoder(maxPayload: 64 * 1024)
    let tp = Date()
    let pe = pd.feed(pongs)
    expect(pe.count == 32_768 && Date().timeIntervalSince(tp) < 0.5,
           "32 768 pongs in \(Date().timeIntervalSince(tp)) s (no copy per frame)")
    // N2: nothing after a close frame, in the same read or a later one
    var cd = RigWS.Decoder(maxPayload: 1000)
    let ce = cd.feed(serverFrame(8, [0x03, 0xE8]) + serverFrame(1, Array("late".utf8)))
    expect(ce == [.close(1000)] && cd.ended, "PL7 N2: after a close: \(ce)")
    expect(cd.feed(serverFrame(1, Array("later".utf8))).isEmpty, "PL7 N2: a later read after a close decodes nothing")
    // N3: trailers and interim responses are counted
    var tr = RigHTTP.Parser(limits: RigNetLimits())
    let ts = tr.feed(Data(("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n"
                           + String(repeating: "a: b\r\n", count: 101)).utf8))
    if case .fail = ts { expect(true, "") } else { expect(false, "PL7 N3: 101 trailer lines were accepted") }
    var ir = RigHTTP.Parser(limits: RigNetLimits())
    let ist = ir.feed(Data((String(repeating: "HTTP/1.1 100 Continue\r\n\r\n", count: 6)
                            + "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").utf8))
    if case .fail = ist { expect(true, "") } else { expect(false, "PL7 N3: 6 interim responses were accepted") }
    var ir5 = RigHTTP.Parser(limits: RigNetLimits())
    if case .done = ir5.feed(Data((String(repeating: "HTTP/1.1 103 Early Hints\r\n\r\n", count: 5)
                                   + "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").utf8)) {
        expect(true, "")
    } else { expect(false, "5 interim responses are fine") }
    // N5: a refusal doesn't say what the name resolved to
    for (a, scope) in [("93.184.216.34", "lan"), ("192.168.1.5", "lan"), ("10.1.2.3", "internet")] {
        if case .failure(let r) = RigNetGuard.check([addr(a)], scope: scope, own: [addr("192.168.1.5")]) {
            expect(!r.message.contains(a), "PL7 N5: the refusal names the address: \(r.message)")
        } else { expect(false, "N5 \(a) passed") }
    }
    // N7: a port with a leading zero or a sign
    for u in ["ws://h.example:080/", "ws://h.example:0080/", "ws://h.example:+80/"] {
        if case .success = RigNetURL.parse(u, protos: ["ws"]) { expect(false, "PL7 N7: \(u) was accepted") }
    }
    // S9 (coordinator's ruling): cloud metadata is never a target, under either scope
    for m in ["169.254.169.254", "169.254.170.2", "fd00:ec2::254"] {
        expect(addr(m).kind == .metadata, "PL7 S9: \(m) is \(addr(m).kind)")
        for scope in ["lan", "internet"] {
            if case .success = RigNetGuard.check([addr(m)], scope: scope, own: []) {
                expect(false, "PL7 S9: \(m) allowed under \(scope)")
            }
        }
    }
    expect(addr("169.254.169.253").kind == .linkLocal && addr("fd00:ec2::253").kind == .ula, "S9: only those three")
    // S7: a result with a lone surrogate (as WebKit hands one over) is answered `failed`, never dropped
    let lone = NSString(characters: [0x41, 0xD83D], length: 2)
    let (r7, n7) = RigPluginSession.wire(["v": 1, "t": "result", "id": "c1", "ok": true, "value": ["name": lone]],
                                         maxBytes: 64 * 1024)
    let j7 = r7.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    expect(j7?["ok"] as? Bool == false && (j7?["error"] as? [String: Any])?["code"] as? String == "failed"
           && j7?["id"] as? String == "c1", "PL7 S7: a result that can't be encoded: \(String(describing: j7))")
    expect(n7 != nil, "S7: and it is logged")
    let (e7, en7) = RigPluginSession.wire(["v": 1, "t": "event", "name": "state.song", "data": ["name": lone]],
                                          maxBytes: 64 * 1024)
    expect(e7 == nil && en7?.contains("state.song") == true, "S7: an event that can't go is dropped and logged")
    // S8: '/' goes out unescaped, so 40 KiB of it fits (Foundation's default made it 82 KiB: too-large)
    let (r8, _) = RigPluginSession.wire(["v": 1, "t": "result", "id": "c2", "ok": true,
                                         "value": ["body": String(repeating: "/", count: 40 * 1024)]],
                                        maxBytes: 64 * 1024)
    let j8 = r8.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    expect(j8?["ok"] as? Bool == true && (r8?.count ?? 0) < 42 * 1024,
           "PL7 S8: 40 KiB of '/' as \(r8?.count ?? 0) bytes, ok \(String(describing: j8?["ok"]))")
    let (big, _) = RigPluginSession.wire(["v": 1, "t": "result", "id": "c3", "ok": true,
                                          "value": String(repeating: "x", count: 70_000)], maxBytes: 64 * 1024)
    let jb = big.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    expect((jb?["error"] as? [String: Any])?["code"] as? String == "too-large", "over 64 KiB: too-large")
}

/// S4 (coordinator's ruling): settings.migrate may not change a lan-host value, nor a field a net entry names.
func testMigratePinned() {
    let m = try! RigPluginManifest.parse(Data("""
        {"api":"1.0","id":"org.example.t","name":"T","version":"1.0.0","kind":"integration","minRig":"1.0.0",
         "entry":"main.js","author":"a","license":"MIT","settingsVersion":2,
         "settings":[{"key":"host","type":"lan-host","label":"Host"},{"key":"alt","type":"text","label":"Alt"},
                     {"key":"name","type":"text","label":"Name"}],
         "permissions":{"net":[{"proto":"ws","host":"$setting:alt","port":1,"scope":"lan"}]},"integration":{}}
        """.utf8), rigVersion: "2.0.0").get()
    let stored = RigPluginSettingsRecord(version: 1, values: ["host": "192.168.1.20", "alt": "10.0.0.2", "name": "a"])
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0", stored: stored)
    _ = s.receive(up, now: 0)
    let o = s.receive(msg(hello), now: 0)
    expect(sends(o).first?["method"] as? String == "settings.migrate", "migrate asked")
    let r = s.receive(msg(#"{"v":1,"t":"result","id":"rig.migrate","ok":true,"value":{"values":"#
                          + #"{"host":"192.168.1.1","alt":"10.0.0.1","name":"b"}}}"#), now: 0)
    let w = sends(r).first { $0["t"] as? String == "welcome" }
    let set = w?["settings"] as? [String: Any]
    expect(set?["host"] as? String == "192.168.1.20" && set?["alt"] as? String == "10.0.0.2",
           "PL7 S4: a migration moved a host: \(String(describing: set))")
    expect(set?["name"] as? String == "b", "S4: the rest of the migration stands")
    var stored2: [String: Any]?
    for x in r { if case .storeSettings(let rec) = x { stored2 = rec.values } }
    expect(stored2?["host"] as? String == "192.168.1.20", "S4: and the stored value is the old one")
    expect(r.contains { if case .refused(let w, "no-permission") = $0 { return w.contains("host") }; return false },
           "S4: the refusal is said")
    // without a change, nothing is refused
    let s2 = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0", stored: stored)
    _ = s2.receive(up, now: 0)
    _ = s2.receive(msg(hello), now: 0)
    let r2 = s2.receive(msg(#"{"v":1,"t":"result","id":"rig.migrate","ok":true,"value":{"values":"#
                            + #"{"host":"192.168.1.20","alt":"10.0.0.2","name":"c"}}}"#), now: 0)
    expect(!r2.contains { if case .refused = $0 { return true }; return false }, "S4: an unchanged host is fine")
}

/// pl7-skeptic N2: an action.invoke Rig stopped waiting for leaves the session's host calls too, and its late answer
/// is ignored (not misbehaviour).
func testForgetHostCall() {
    let m = try! RigPluginManifest.parse(Data("""
        {"api":"1.0","id":"org.example.t","name":"T","version":"1.0.0","kind":"integration","minRig":"1.0.0",
         "entry":"main.js","author":"a","license":"MIT",
         "permissions":{"exports":[{"name":"next","label":"Next"}]},"integration":{}}
        """.utf8), rigVersion: "2.0.0").get()
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0", stored: nil)
    _ = s.receive(up, now: 0)
    let w = s.receive(msg(hello), now: 0)
    expect(sends(w).contains { $0["t"] as? String == "welcome" }, "N2: welcomed")
    let ids = (0..<3).map { _ in s.call("action.invoke", ["name": "next"])["id"] as? String ?? "" }
    expect(s.pendingHostCalls == 3, "N2: 3 presses waiting")
    s.forgetHostCall(ids[0])
    s.forgetHostCall(ids[1])
    expect(s.pendingHostCalls == 1, "pl7-skeptic N2: forgotten presses leave the session: \(s.pendingHostCalls)")
    let late = s.receive(msg(#"{"v":1,"t":"result","id":"\#(ids[0])","ok":true,"value":null}"#), now: 1)
    expect(late.isEmpty, "pl7-skeptic N2: a late answer to a forgotten press is ignored: \(late)")
    let again = s.receive(msg(#"{"v":1,"t":"result","id":"\#(ids[0])","ok":true,"value":null}"#), now: 1)
    expect(again.isEmpty, "pl7-skeptic R2-2: a repeat of an id Rig made is late too, dropped quietly: \(again)")
    let live = s.receive(msg(#"{"v":1,"t":"result","id":"\#(ids[2])","ok":true,"value":null}"#), now: 1)
    expect(live.contains { if case .hostResult = $0 { return true }; return false } && s.pendingHostCalls == 0,
           "N2: the one still waited for is answered as before")
    // pl7-skeptic R2-2: a handler that hung through 30 presses and then answers them all is not misbehaving (a list
    // of the last 16 forgotten ids made answers 17 to 30 invalid: 20 a minute stops the run)
    let hung = (0..<30).map { _ in s.call("action.invoke", ["name": "next"])["id"] as? String ?? "" }
    for id in hung { s.forgetHostCall(id) }
    let caught = hung.flatMap { s.receive(msg(#"{"v":1,"t":"result","id":"\#($0)","ok":true,"value":null}"#), now: 2) }
    expect(caught.isEmpty, "pl7-skeptic R2-2: 30 late answers dropped quietly: \(caught.count) outputs")
    // ids Rig never made are still the plugin's mistake
    for bad in ["rig.\(Int(hung.last!.dropFirst(4))! + 1)", "rig.0", "rig.01", "rig.-1", "rig.", "rig.1x", "x.1"] {
        let r = s.receive(msg(#"{"v":1,"t":"result","id":"\#(bad)","ok":true,"value":null}"#), now: 3)
        expect(r.contains { if case .refused(_, "invalid") = $0 { return true }; return false },
               "pl7-skeptic R2-2: \(bad) was never Rig's: \(r)")
    }
}

/// Step 4: RigInvokeGate (a pedal or MIDI Learn press → action.invoke).
func testInvokeGate() {
    let perms: [String: Any] = ["exports": [["name": "next", "label": "N"], ["name": "prev", "label": "P"], "junk"]]
    let ex = RigInvokeGate.exports(perms)
    expect(ex == ["next", "prev"], "invoke: the manifest's export names: \(ex)")
    var g = RigInvokeGate()
    func v(_ name: String, running: Bool = true, paused: Bool = false, _ t: TimeInterval) -> String {
        switch g.check(name, exports: ex, running: running, paused: paused, now: t) {
        case .send: return "send"
        case .refused(let code, _): return code
        }
    }
    expect(v("next", paused: true, 0) == "stopped", "PL7 invoke: nothing fires while Pause all is on")
    expect(v("panic", 0) == "no-permission", "PL7 invoke: only a name the manifest exports")
    expect(v("next", running: false, 0) == "stopped", "PL7 invoke: only to a running integration")
    expect(g.pending == 0, "invoke: refusals hold nothing")
    let four = (0..<5).map { _ in v("next", 0) }
    expect(four == ["send", "send", "send", "send", "rate-limited"], "PL7 invoke: 4 unanswered at most: \(four)")
    for _ in 0..<4 { g.answered() }
    expect(v("prev", 0.01) == "send", "invoke: answers free the gate (the bucket still had 1)")
    g.answered()
    expect(v("prev", 0.02) == "rate-limited", "PL7 invoke: 5 a second (a bouncing footswitch)")
    expect(v("prev", 0.25) == "send", "invoke: the bucket refills (5/s)")
    g.answered()
    g.answered()
    expect(g.pending == 0, "invoke: answered() never goes below 0")
}

/// The broker against the fake server: S3, S5, S6, S8, N1, N8.
func testReviewBroker() {
    guard let srv = FakeNetServer() else { return expect(false, "the fake server did not start") }
    defer { srv.stop() }
    let port = Int(srv.port)
    var hooks = RigNetHooks()
    hooks.loopbackAsLan = true
    hooks.resolve = { _ in [addr("127.0.0.1")] }
    let entries: [Any] = [["proto": "ws", "host": "lan.local", "port": port, "scope": "lan"],
                          ["proto": "http", "host": "lan.local", "port": port, "scope": "lan"]]
    var events: [(String, [String: Any])] = []
    func broker(_ l: RigNetLimits = RigNetLimits(), _ h: RigNetHooks? = nil, id: String = "org.example.r")
        -> RigPluginNet {
        RigPluginNet(pluginId: id, net: entries, limits: l, hooks: h ?? hooks, settings: { [:] },
                     event: { events.append(($0, $1)) })
    }
    func call(_ f: (@escaping RigNetDone) -> Void, wait: TimeInterval = 8) -> Result<Any, RigPluginCallError>? {
        var r: Result<Any, RigPluginCallError>?
        f { r = $0 }
        spinMain(until: { r != nil }, timeout: wait)
        return r
    }
    func code(_ r: Result<Any, RigPluginCallError>?) -> String? {
        if case .failure(let e)? = r { return e.code }
        return r == nil ? "no answer" : nil
    }
    func open(_ n: RigPluginNet, _ path: String = "/") -> String? {
        if case .success(let v)? = call({ n.wsOpen(["url": "ws://lan.local:\(port)\(path)"], $0) }) {
            return (v as? [String: Any])?["sock"] as? String
        }
        return nil
    }
    func closed(_ sock: String, _ t: TimeInterval) -> [String: Any]? {
        spinMain(until: { events.contains { $0.0 == "net.ws.closed" && ($0.1["sock"] as? String) == sock } },
                 timeout: t)
        return events.first { $0.0 == "net.ws.closed" && ($0.1["sock"] as? String) == sock }?.1
    }

    // S3a: a ping flood closes the socket (control frames have their own bucket: 10 a second)
    let a = broker()
    if let sk = open(a) {
        let r0 = rssMB()
        _ = call { a.wsSend(["sock": sk, "text": "pingflood"], $0) }
        let c = closed(sk, 3)
        expect(c?["reason"] as? String == "rate-limited" && c?["code"] as? Int == 1008,
               "PL7 S3: a ping flood: \(String(describing: c))")
        let grew = rssMB() - r0
        expect(grew < 50, "S3: \(Int(grew)) MB grown under the ping flood")
        netEscapes.append(("S3 a ping flood (125-byte pings, never reading)", c?["reason"] as? String, "rate-limited"))
    } else { expect(false, "S3a: no socket") }
    if let sk = open(a) {
        _ = call { a.wsSend(["sock": sk, "text": "pongflood"], $0) }
        let c = closed(sk, 3)
        expect(c?["reason"] as? String == "rate-limited", "PL7 S3: a pong flood: \(String(describing: c))")
    }
    // pl7-skeptic N1: Rig's own close happens once. A read that lands after it (before the cancel) used to fail the
    // socket again: another close frame, wsFailed and lastError. Two reads of a text flood, the second after the first
    // failed the socket
    let n1 = broker()
    if let sk = open(n1) {
        _ = call { n1.wsSend(["sock": sk, "text": "quiet"], $0) }
        var flood = Data()
        for i in 0..<300 { flood.append(serverFrame(1, Array("m\(i)".utf8))) }
        n1.receivedForTests(sk, flood)
        n1.receivedForTests(sk, flood)
        let c = closed(sk, 3)
        spinMain(until: { false }, timeout: 0.3)
        expect(c?["reason"] as? String == "rate-limited" && n1.stats["wsFailed"] == 1,
               "pl7-skeptic N1: one failure for two reads: \(n1.stats["wsFailed"] ?? 0) (\(String(describing: c)))")
    } else { expect(false, "pl7-skeptic N1: no socket") }
    a.closeAll()
    // S3b: with the control bucket out of the way, one pong at a time and Rig's own bytes counted keep memory flat
    // (the review: 9 → 1438 MB in 12 s)
    var unmetered = RigNetLimits()
    unmetered.wsCtlRate = 1e9
    unmetered.wsCtlBurst = 1e9
    let b = broker(unmetered)
    if let sk = open(b) {
        let ev0 = events.count // (socket ids start at s1 in each broker)
        let r0 = rssMB()
        _ = call { b.wsSend(["sock": sk, "text": "pingflood"], $0) }
        let t0 = Date()
        var peak = r0
        spinMain(until: {
            peak = max(peak, rssMB())
            return Date().timeIntervalSince(t0) > 4
        }, timeout: 5)
        let grew = peak - r0
        expect(grew < 100, "PL7 S3: unmetered pings, one pong at a time: \(Int(grew)) MB grown in 4 s")
        // one pong at a time never fills the 1 MiB queue: the socket is still open (the queue cap alone would have
        // closed it, `busy`)
        let shut = events[ev0...].first { $0.0 == "net.ws.closed" && ($0.1["sock"] as? String) == sk }?.1
        expect(shut == nil, "PL7 S3: one pong at a time: the socket closed: \(String(describing: shut))")
        print(String(format: "note: S3 ping flood, control bucket off, 4 s: RSS %.0f → %.0f MB (peak)", r0, peak))
    } else { expect(false, "S3b: no socket") }
    b.closeAll()
    // S3c: Rig's own queued bytes (the pending pong) count toward sendQueueMax with the plugin's sends
    var small = unmetered
    small.sendQueueMax = 1000
    let q = broker(small)
    if let sk = open(q) {
        _ = call { q.wsSend(["sock": sk, "text": "pingflood"], $0) }
        // the server stops reading: once the kernel's buffers are full, a pong stays pending (131 bytes)
        // a masked 125-byte pong is 131 bytes; pending for good once the TCP window is full (half a second steady)
        var steady = 0
        var last = Date()
        spinMain(until: {
            if Date().timeIntervalSince(last) >= 0.05 {
                last = Date()
                steady = q.queued(sk) >= 131 ? steady + 1 : 0
            }
            return steady >= 10
        }, timeout: 8)
        let pend = q.queued(sk)
        let r = call { q.wsSend(["sock": sk, "text": String(repeating: "x", count: 1000 - 8 - pend + 1)], $0) }
        expect(pend >= 131 && code(r) == "busy", "PL7 S3: the plugin's send counted with Rig's pending pong (\(pend) "
               + "bytes): \(String(describing: code(r)))")
    } else { expect(false, "S3c: no socket") }
    q.closeAll()

    // S8: 40 KiB of '/' arrives (it is 82 KiB only if '/' is escaped)
    let c8 = broker()
    if let sk = open(c8) {
        let before = events.count
        _ = call { c8.wsSend(["sock": sk, "text": "slashes"], $0) }
        spinMain(until: { events[before...].contains { $0.0 == "net.ws.message" || $0.0 == "net.ws.closed" } },
                 timeout: 3)
        let got = events[before...].first { $0.0 == "net.ws.message" }?.1["text"] as? String
        expect(got?.count == 40 * 1024, "PL7 S8: 40 KiB of '/' over ws: \(got?.count ?? -1) (closed: "
               + "\(String(describing: events[before...].first { $0.0 == "net.ws.closed" }?.1)))")
    }
    var clock: TimeInterval = 1000
    func get(_ n: RigPluginNet, _ path: String, wait: TimeInterval = 8) -> Result<Any, RigPluginCallError>? {
        clock += 2.1
        return call({ n.http(["url": "http://lan.local:\(port)\(path)"], now: clock, $0) }, wait: wait)
    }
    if case .success(let v)? = get(c8, "/slashes") {
        expect(((v as? [String: Any])?["body"] as? String)?.count == 40960, "S8: an http body of 40 KiB of '/'")
    } else { expect(false, "PL7 S8: 40 KiB of '/' over http: \(String(describing: code(get(c8, "/slashes"))))") }
    // S1 and N3 through the broker: answered, and Rig is still here
    expect(code(get(c8, "/chunkneg")) == "failed", "PL7 S1: a negative chunk size from a server")
    expect(code(get(c8, "/trailers")) == "failed", "PL7 N3: 5000 trailer lines")
    expect(code(get(c8, "/interim")) == "failed", "PL7 N3: 50 interim responses")
    netEscapes.append(("S1 a chunk size of -1", code(get(c8, "/chunkneg")), "failed"))
    // N1: net.ws.close sends its close frame before the connection ends. 240 KiB go first, so the frame is still
    // queued when wsClose returns (with an empty queue, loopback wrote it before an early cancel landed); the server
    // echoes nothing ("quiet"), as 240 KiB of echoes Rig no longer reads stalled the writes past the 2 s
    if let sk = open(c8) {
        let n0 = srv.closeFrames.count
        let big = String(repeating: "x", count: 60 * 1024)
        _ = call { c8.wsSend(["sock": sk, "text": "quiet"], $0) }
        for _ in 0..<4 { _ = call { c8.wsSend(["sock": sk, "text": big], $0) } }
        // (a precondition, not a check: loopback may drain it first, and then the run says so)
        if c8.queued(sk) == 0 { print("note: N1's backlog was written before the close (a weaker check this run)") }
        _ = call { c8.wsClose(["sock": sk], $0) }
        spinMain(until: { srv.closeFrames.count > n0 }, timeout: 3)
        expect(srv.closeFrames.count == n0 + 1 && srv.closeFrames.last == 1000,
               "PL7 N1: the server got the close frame: \(srv.closeFrames)")
    }
    // pl7-skeptic N1: Rig's own close (1008 for an inbound flood) goes once, and behind a backlog it still reaches
    // the server (drop() gives it the grace, as for the plugin's close)
    if let sk = open(c8) {
        let n0 = srv.closeFrames.count, f0 = c8.stats["wsFailed"] ?? 0
        let big = String(repeating: "x", count: 60 * 1024)
        _ = call { c8.wsSend(["sock": sk, "text": "quiet"], $0) }
        _ = call { c8.wsSend(["sock": sk, "text": "flood"], $0) }
        for _ in 0..<4 { _ = call { c8.wsSend(["sock": sk, "text": big], $0) } }
        let g0 = c8.stats["closeGrace"] ?? 0
        let c = closed(sk, 3)
        spinMain(until: { srv.closeFrames.count > n0 }, timeout: 3)
        expect(c?["code"] as? Int == 1008 && (c8.stats["closeGrace"] ?? 0) == g0 + 1,
               "pl7-skeptic N1: Rig's own close frame gets the grace: \(String(describing: c)), \(c8.stats)")
        expect(Array(srv.closeFrames.dropFirst(n0)) == [1008],
               "pl7-skeptic N1: Rig's own close frame reached the server: \(srv.closeFrames.dropFirst(n0))")
    }
    // pl7-skeptic S5 and S6: the broker says when its sockets or last refusal change (the connection line redraws),
    // and keeps only the last 16 addresses it connected to (a count of all)
    var changes = 0
    let c9 = broker()
    c9.onChange = { changes += 1 }
    if let sk = open(c9) {
        expect(changes >= 2, "pl7-skeptic S5: a socket opening and open are changes: \(changes)")
        let n1 = changes
        _ = call { c9.wsClose(["sock": sk], $0) }
        expect(changes > n1, "pl7-skeptic S5: a socket closing is a change")
    }
    let n2 = changes
    _ = call { c9.wsOpen(["url": "ws://lan.local:\(port + 1)/"], $0) }
    expect(changes > n2, "pl7-skeptic S5: a refusal (lastError) is a change")
    for i in 0..<20 { _ = call { c9.http(["url": "http://lan.local:\(port)/ok"], now: 5000 + Double(i) * 2.1, $0) } }
    expect(c9.connectedTo.count == RigPluginNet.connectedKeep && c9.connections >= 21,
           "pl7-skeptic S6: connectedTo is bounded: \(c9.connectedTo.count) kept of \(c9.connections)")
    c9.closeAll()
    // S2 through the broker: the socket closes (1009), Rig is still here
    if let sk = open(c8) {
        _ = call { c8.wsSend(["sock": sk, "text": "fragments"], $0) }
        let c = closed(sk, 3)
        expect(c?["code"] as? Int == 1009, "PL7 S2: 100 000 empty continuations: \(String(describing: c))")
        netEscapes.append(("S2 100 000 empty continuations", (c?["code"] as? Int).map { "\($0)" }, "1009"))
    }
    c8.closeAll()

    // S5: stop answers an http in flight at once and cancels its connection
    let d = broker()
    let e0 = srv.ended
    var r5: Result<Any, RigPluginCallError>?
    clock += 2.1
    d.http(["url": "http://lan.local:\(port)/slow"], now: clock) { r5 = $0 }
    spinMain(until: { srv.accepted > 0 && d.connectedTo.count == 1 }, timeout: 2)
    d.closeAll()
    spinMain(until: { r5 != nil && srv.ended > e0 }, timeout: 2)
    expect(code(r5) == "stopped", "PL7 S5: an http in flight at the stop: \(String(describing: code(r5)))")
    expect(srv.ended > e0, "PL7 S5: its connection was cancelled")
    // S5: a name that resolves after the stop opens nothing
    var pending: [([RigNetAddr]?) -> Void] = []
    var late = hooks
    late.resolve = nil
    late.resolveLater = { _, back in pending.append(back) }
    let e = broker(RigNetLimits(), late)
    spinMain(until: { false }, timeout: 0.3) // the server's accept of the call above may still be on its way
    let acc0 = srv.accepted
    var r5b: Result<Any, RigPluginCallError>?
    clock += 2.1
    e.http(["url": "http://lan.local:\(port)/ok"], now: clock) { r5b = $0 }
    spinMain(until: { !pending.isEmpty }, timeout: 1)
    e.closeAll()
    for p in pending { p([addr("127.0.0.1")]) }
    pending.removeAll()
    spinMain(until: { false }, timeout: 0.5)
    expect(code(r5b) == "stopped" && srv.accepted == acc0 && e.connectedTo.isEmpty,
           "PL7 S5: a late resolve after the stop: \(String(describing: code(r5b))), \(srv.accepted - acc0) connected "
           + "\(srv.paths.suffix(3)) \(e.connectedTo)")

    // S6: getaddrinfo calls in flight are capped, per plugin (2) and in all (8), until they really return.
    // pl7-skeptic S4: per plugin id (not per broker), and the global cap answers `busy` (not the caller's fault)
    var lim6 = RigNetLimits()
    lim6.resolveTimeout = 0.2
    let brokers = (0..<5).map { broker(lim6, late, id: "org.example.p\($0)") }
    var answers: [String?] = []
    for n in brokers {
        for _ in 0..<2 {
            clock += 2.1
            n.http(["url": "http://lan.local:\(port)/ok"], now: clock) { answers.append(code($0)) }
        }
    }
    spinMain(until: { answers.count >= 2 }, timeout: 1)
    expect(pending.count == 8, "PL7 S6: \(pending.count) resolutions running (want 8 in all)")
    expect(answers.filter { $0 == "busy" }.count == 2,
           "pl7-skeptic S4: the 9th and 10th refused busy (the global cap): \(answers)")
    var third: String?
    clock += 2.1
    brokers[0].http(["url": "http://lan.local:\(port)/ok"], now: clock) { third = code($0) }
    spinMain(until: { third != nil }, timeout: 1)
    // pl7-skeptic R2-1: the plugin's own cap answers busy too (not counted toward suspension: a dead DNS server)
    expect(third == "busy", "pl7-skeptic R2-1: a 3rd for one plugin: \(String(describing: third))")
    // the timeouts answer the calls; the slots stay taken until getaddrinfo returns
    spinMain(until: { answers.count >= 10 }, timeout: 2)
    var still: String?
    clock += 2.1
    let other = broker(lim6, late, id: "org.example.other")
    other.http(["url": "http://lan.local:\(port)/ok"], now: clock) { still = code($0) }
    spinMain(until: { still != nil }, timeout: 1)
    expect(still == "busy",
           "S6: after the timeouts, still capped until the resolver returns: \(String(describing: still))")
    for p in pending { p(nil) }
    pending.removeAll()
    spinMain(until: { RigPluginNet.resolvingAll == 0 }, timeout: 1)
    expect(RigPluginNet.resolvingAll == 0 && brokers.allSatisfy { $0.resolving == 0 }, "S6: the slots are free again")
    // pl7-skeptic S4: a restart (a new broker for the same plugin) doesn't reset its count: its old lookups still
    // hold 2, so the new run's first lookup is refused, and only 2 of the 8 are taken
    let runA = broker(lim6, late, id: "org.example.restarts")
    var held: [String?] = []
    for _ in 0..<2 {
        clock += 2.1
        runA.http(["url": "http://lan.local:\(port)/ok"], now: clock) { held.append(code($0)) }
    }
    spinMain(until: { pending.count >= 2 }, timeout: 1)
    runA.closeAll()
    let runB = broker(lim6, late, id: "org.example.restarts")
    var afterRestart: String?
    clock += 2.1
    runB.http(["url": "http://lan.local:\(port)/ok"], now: clock) { afterRestart = code($0) }
    spinMain(until: { afterRestart != nil }, timeout: 1)
    expect(afterRestart == "busy" && RigPluginNet.resolvingAll == 2,
           "pl7-skeptic S4: a restarted plugin still holds its 2: \(String(describing: afterRestart)), "
           + "\(RigPluginNet.resolvingAll) running")
    for p in pending { p(nil) }
    pending.removeAll()
    spinMain(until: { RigPluginNet.resolvingAll == 0 }, timeout: 1)
    expect(RigPluginNet.resolvingBy.isEmpty, "S4: the per-plugin counts are gone: \(RigPluginNet.resolvingBy)")
    var again: String?
    clock += 2.1
    brokers[1].http(["url": "http://lan.local:\(port)/ok"], now: clock) { again = code($0) }
    spinMain(until: { !pending.isEmpty }, timeout: 1)
    expect(pending.count == 1 && again == nil, "S6: a new one resolves")
    for p in pending { p(nil) }
    pending.removeAll()
    spinMain(until: { again != nil }, timeout: 2)
    for n in brokers + [other, runB] { n.closeAll() }
    netEscapes.append(("S6 a 3rd name resolving at once (per plugin)", third, "busy"))

    // N8: the second layer for the Mac's own address. With the guard bypassed, a connection made the broker's way
    // (loopback prohibited) to the Mac's own LAN IPv4 doesn't get up; the same without the prohibition does
    if let mine = RigNetAddr.own().first(where: { $0.isV4 && $0.kind == .privateLan }) {
        let lp = NWParameters.tcp
        guard let l = try? NWListener(using: lp) else { return expect(false, "N8: no listener") }
        var lready = false
        l.stateUpdateHandler = { if case .ready = $0 { lready = true } }
        l.newConnectionHandler = { $0.start(queue: .main); $0.cancel() }
        l.start(queue: .main)
        spinMain(until: { lready }, timeout: 3)
        let lport = Int(l.port?.rawValue ?? 0)
        let n8 = RigPluginNet(pluginId: "n8", net: [], settings: { [:] }, event: { _, _ in })
        guard case .success(let u) = RigNetURL.parse("http://\(mine.description):\(lport)/", protos: ["http"]) else {
            return expect(false, "N8 url")
        }
        func state(_ c: NWConnection) -> String {
            var s = "none"
            c.stateUpdateHandler = { st in
                switch st {
                case .ready: s = "ready"
                case .waiting: s = "waiting"
                case .failed: s = "failed"
                default: break
                }
            }
            c.start(queue: .main)
            spinMain(until: { s != "none" }, timeout: 4)
            c.cancel()
            return s
        }
        let broker8 = state(n8.connection(u, mine))
        let plain = state(NWConnection(host: .ipv4(IPv4Address(mine.description)!),
                                       port: NWEndpoint.Port(rawValue: UInt16(lport))!, using: .tcp))
        expect(broker8 == "waiting" || broker8 == "failed", "PL7 N8: the broker's own-address connection: \(broker8)")
        expect(plain == "ready", "N8 control: without the prohibition it connects: \(plain)")
        print("note: N8 own address \(mine.description): broker \(broker8), control \(plain)")
        l.cancel()
    } else {
        print("note: N8 skipped: no private IPv4 address on this Mac")
    }
}

/// LOOPBACK (2.1): the real broker, as the app runs it (no loopbackAsLan hook), against a server on every interface.
func testLoopbackBroker() {
    guard let srv = FakeNetServer(everywhere: true) else { return expect(false, "LOOPBACK: no server") }
    defer { srv.stop() }
    let port = Int(srv.port)
    let lanIP = RigNetAddr.own().first { $0.isV4 && $0.kind == .privateLan }
    var hooks = RigNetHooks()
    hooks.resolve = { $0 == "self.test" ? [addr("127.0.0.1")] : nil }
    var entries: [Any] = []
    for proto in ["ws", "http"] {
        for h in ["127.0.0.1", "::1", "$setting:host", "self.test"] {
            entries.append(["proto": proto, "host": h, "port": port, "scope": "lan"])
        }
        for p in [8438, 8450] { entries.append(["proto": proto, "host": "127.0.0.1", "port": p, "scope": "lan"]) }
    }
    entries.append(["proto": "ws", "host": "127.0.0.2", "port": port, "scope": "internet"])
    entries.append(["proto": "ws", "host": "127.0.0.1", "port": "$setting:port", "scope": "lan"])
    var settings: [String: Any] = ["host": lanIP?.description ?? "192.168.1.250", "port": port + 1]
    var limits = RigNetLimits()
    limits.openTimeout = 3
    limits.httpTimeout = 3
    limits.httpRate = 100
    limits.httpBurst = 100
    limits.sockets = 64 // the opens below stay open; the refusals must be the guard's, not the socket cap's
    let net = RigPluginNet(pluginId: "org.example.loop", net: entries, limits: limits, hooks: hooks,
                           settings: { settings }, event: { _, _ in })
    defer { net.closeAll() }
    var clock: TimeInterval = 0
    func call(_ f: (@escaping RigNetDone) -> Void) -> Result<Any, RigPluginCallError>? {
        var r: Result<Any, RigPluginCallError>?
        f { r = $0 }
        spinMain(until: { r != nil }, timeout: 8)
        return r
    }
    func open(_ url: String) -> Result<Any, RigPluginCallError>? { call { net.wsOpen(["url": url], $0) } }
    func get(_ url: String) -> Result<Any, RigPluginCallError>? {
        clock += 2.1
        return call { net.http(["url": url], now: clock, $0) }
    }
    func code(_ r: Result<Any, RigPluginCallError>?) -> String? {
        if case .failure(let e)? = r { return e.code }
        return r == nil ? "no answer" : nil
    }
    func message(_ r: Result<Any, RigPluginCallError>?) -> String {
        if case .failure(let e)? = r { return "\(e.code): \(e.message)" }
        return "ok"
    }
    func refused(_ name: String, _ r: Result<Any, RigPluginCallError>?, _ want: String) {
        let c = code(r)
        netEscapes.append(("LOOPBACK " + name, c, want))
        expect(c == want, "LOOPBACK escape \(name): \(c ?? "it passed") (want \(want))")
    }
    func status(_ r: Result<Any, RigPluginCallError>?) -> Int? {
        if case .success(let v)? = r { return (v as? [String: Any])?["status"] as? Int }
        return nil
    }
    // allowed: the declared port on 127.0.0.1, ::1, the LAN address (a $setting host) and a name that resolves here
    let before = srv.accepted
    for u in ["ws://127.0.0.1:\(port)/chat", "ws://[::1]:\(port)/chat", "ws://self.test:\(port)/chat"] {
        let r = open(u)
        expect(code(r) == nil, "LOOPBACK: \(u) opens: \(message(r))")
    }
    expect(Array(net.connectedTo.suffix(3)) == ["127.0.0.1", "::1", "127.0.0.1"],
           "to the checked addresses: \(net.connectedTo)")
    for u in ["http://127.0.0.1:\(port)/ok", "http://[::1]:\(port)/ok"] {
        let r = get(u)
        expect(status(r) == 200, "LOOPBACK: \(u) answers: \(message(r))")
    }
    if let lanIP {
        let r = open("ws://\(lanIP.description):\(port)/chat")
        expect(code(r) == nil, "LOOPBACK: the LAN address \(lanIP) opens: \(message(r))")
        let g = get("http://\(lanIP.description):\(port)/ok")
        expect(status(g) == 200, "LOOPBACK: http to the LAN address answers: \(message(g))")
    } else {
        print("note: LOOPBACK LAN-address case skipped: no private IPv4 address on this Mac")
    }
    expect(srv.accepted > before, "the server saw them: \(srv.accepted - before)")
    // refused: an undeclared port, Rig's own ports (declared or not), a port Rig listens on now, an internet entry,
    // a `$setting:` port, and the v4-mapped / unspecified forms
    refused("an undeclared port on 127.0.0.1", open("ws://127.0.0.1:\(port + 1)/"), "no-permission")
    refused("an undeclared port on ::1", get("http://[::1]:\(port + 1)/ok"), "no-permission")
    refused("the remote's port, declared", open("ws://127.0.0.1:8450/"), "scope")
    refused("the remote's port over http, declared", get("http://127.0.0.1:8450/"), "scope")
    refused("the page server's port, declared", open("ws://127.0.0.1:8438/"), "scope")
    refused("a $setting port", open("ws://127.0.0.1:\(port + 1)/"), "no-permission")
    refused("127.0.0.2 under an internet entry", open("ws://127.0.0.2:\(port)/"), "scope")
    net.rigPorts = { [port] }
    refused("a declared port Rig listens on now", open("ws://127.0.0.1:\(port)/"), "scope")
    refused("… over http", get("http://[::1]:\(port)/ok"), "scope")
    net.rigPorts = { [] }
    settings["host"] = "192.168.1.250"
    if lanIP?.description != "192.168.1.250" {
        // a remote LAN host behaves as before: in scope, so it is tried (nothing answers there: failed or timeout)
        let c = code(open("ws://192.168.1.250:\(port)/"))
        expect(c != "scope" && c != "no-permission" && c != nil, "LOOPBACK: a remote LAN host is tried: \(c ?? "ok")")
    }
    // REAL22: nothing listens there any more: words a plugin can show, not "POSIXErrorCode(rawValue: 61): …"
    srv.stop()
    let gone = "failed: connection refused: nothing answers on that port"
    var said = message(get("http://127.0.0.1:\(port)/ok"))
    expect(said == gone, "REAL22 http, refused: \(said)")
    said = message(open("ws://127.0.0.1:\(port)/chat"))
    expect(said == gone, "REAL22 ws, refused: \(said)")
    print("note: LOOPBACK broker port \(port), LAN address \(lanIP?.description ?? "none")")
}

func testNet() {
    testNetAddresses()
    testNetHosts()
    testNetURLs()
    testNetRules()
    testNetGuard()
    testWSFraming()
    testHTTP()
    testCoalescer()
    testIntegrationGate()
    testBroker()
    testReviewPure()
    testMigratePinned()
    testReviewBroker()
    testLoopbackBroker()
    testInvokeGate()
    testForgetHostCall()
    let passedEscapes = netEscapes.filter { $0.1 != $0.2 }
    print("net escapes: \(netEscapes.count - passedEscapes.count) of \(netEscapes.count) refused as expected")
    for e in passedEscapes { print("  NOT REFUSED AS EXPECTED: \(e.0): \(e.1 ?? "passed") (want \(e.2))") }
}
