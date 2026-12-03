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
    var accepted: Int { lock.lock(); defer { lock.unlock() }; return _accepted }
    var paths: [String] { lock.lock(); defer { lock.unlock() }; return _paths }

    init?() {
        let p = NWParameters.tcp
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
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
        default: send(c, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
        }
    }

    private func frame(_ op: UInt8, _ p: Data) -> Data { serverFrame(op, Array(p)) }

    private func websocket(_ c: NWConnection, key: String, path: String, _ rest: Data) {
        if path == "/refuse" { return send(c, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n") }
        send(c, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
             + "Sec-WebSocket-Accept: \(RigWS.accept(key))\r\n\r\n", close: false)
        var buf = rest
        func handle() {
            // client frames: masked; text commands drive the tests
            while buf.count >= 6 {
                let b = [UInt8](buf.prefix(14))
                var len = Int(b[1] & 0x7F), at = 2
                if len == 126 { len = Int(b[2]) << 8 | Int(b[3]); at = 4 }
                guard buf.count >= at + 4 + len else { return }
                let mask = [UInt8](buf[buf.startIndex + at ..< buf.startIndex + at + 4])
                var p = [UInt8](buf[buf.startIndex + at + 4 ..< buf.startIndex + at + 4 + len])
                for i in 0..<p.count { p[i] ^= mask[i & 3] }
                buf = Data(buf.dropFirst(at + 4 + len))
                let op = b[0] & 0x0F
                if op == 8 { c.cancel(); return }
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
                default: c.send(content: frame(1, Data("echo:\(t)".utf8)), completion: .contentProcessed { _ in })
                }
            }
        }
        func read() {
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
    refused("::1", open("ws://loop6.test:\(port)/"), "scope")
    refused("127.0.0.2", open("ws://loop2.test:\(port)/"), "scope")
    if dns["own.test"] != nil { refused("the Mac's own LAN address", open("ws://own.test:\(port)/"), "scope") }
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
    expect(qc?["reason"] as? String == "too-large", "a message over 64 KiB once escaped: \(String(describing: qc))")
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
    expect(srv.accepted - acceptedBefore == net.connectedTo.count + h.connectedTo.count,
           "the server saw exactly the broker's connections: \(srv.accepted - acceptedBefore)")
    h.closeAll()
    if case .failure(let e)? = call({ h.http(["url": "http://lan.test:\(port)/ok"], now: clock + 100, $0) }) {
        expect(e.code == "stopped", "after closeAll nothing new runs")
    }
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
    let passedEscapes = netEscapes.filter { $0.1 != $0.2 }
    print("net escapes: \(netEscapes.count - passedEscapes.count) of \(netEscapes.count) refused as expected")
    for e in passedEscapes { print("  NOT REFUSED AS EXPECTED: \(e.0): \(e.1 ?? "passed") (want \(e.2))") }
}
