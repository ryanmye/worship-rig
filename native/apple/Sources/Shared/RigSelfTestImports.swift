// The self-test's importer rows (lane PL3; RigSelfTestPlugins runs them after its own rows, on the same RigPlugins).
// UNBUILT on Linux (compiled by mac-check). Everything is generated under the run's temporary root: a tiny WAV library
// (three 0.1 s sine tones made here, never real samples) with a hidden file, a .txt, a link inside the folder and a
// link to a secret outside it, a 17 MiB file of zeros for the streams, and one importer plugin. Installs land in
// <temp>/Samples and <temp>/Pads (RigPaths.overrideRoot).
//
//   plugins-import         the user's pick (a bookmark) → welcome's one opaque handle; fs.list lists the WAVs, the
//                          sub-folder and the inside link, not the hidden file, the .txt or the outside link;
//                          importer.scan then importer.import: a samples pack written from Range fetches of /~f/
//                          (two pieces, append) plus an afconvert AAC, and a pads item from two conversions (a handle
//                          and a staged file); both installed 0644 with com.apple.quarantine, raw/ gone, My Samples
//                          reads the two instruments; 27 scope probes (paths for handles, forged and other-handle
//                          cursors, traversal in out.write / convert, another out, a kind not granted, case clashes,
//                          /~f/ of an unknown handle) each refused with its code
//   plugins-import-bad     three bad packs (a .sh in the item, a manifest naming ../, text named .wav), a second
//                          pack under an installed slug and one with an installed instrument id: each refused,
//                          nothing of them in Samples, no commit folder left, the installed pack unchanged (no
//                          overwrite), each kept in quarantine with reason.json
//   plugins-import-scan    importer.scan over the caps: 21 pages of 100 (too-large), 41 pages (too-large), a repeated
//                          key (invalid), a page with next but no items (invalid)
//   plugins-import-streams a 16 MiB clip of a 17 MiB file (206, honest Content-Range), no Range → 413; 8 fetches
//                          (4 run, 4 wait) aborted 5 ms in: WebKit's stops reach the gate; then 150 at once: at most
//                          4 streams of the plugin and 8 in all ran, the rest waited or were 503 (counted as
//                          rate-limited: the plugin is suspended, as PL2's own fetch flood is), none read on the main
//                          thread, every stream finished, no 250 ms stall, the footprint within 200 MB
//   (after)                the plugin stopped: its staging folder is gone
#if os(macOS)
import Darwin
import Foundation
import WebKit

final class RigSelfTestImports {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private var section: [String: Any] = [:]
    private let t0 = Date()
    static let id = "org.selftest.importer"

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
    }

    private var imports: RigPluginImports? { host.pluginImports }
    private var lib: URL { tmp.appendingPathComponent("import-lib", isDirectory: true) }
    private var src: URL { tmp.appendingPathComponent("plugin-src/importer", isDirectory: true) }
    private var samples: URL { tmp.appendingPathComponent("Samples", isDirectory: true) }
    private var pads: URL { tmp.appendingPathComponent("Pads", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }
    private func log(_ prefix: String) -> String? { logs().last { $0.hasPrefix(prefix) } }
    private static let rows = ["plugins-import", "plugins-import-bad", "plugins-import-scan", "plugins-import-streams"]

    func run(_ done: @escaping () -> Void) {
        guard let imp = imports else {
            for r in Self.rows { report.check(r, false, "not run: no RigPluginImports on the host") }
            return done()
        }
        var l = RigImportLimits()
        l.freeDiskFloor = 1 << 30 // the build machine's disk may be under 25 GB free
        // 64 KiB reads, not 1 MiB: at 1 MiB a 16 MiB response is all handed over within the 5 ms before the plugin's
        // abort, so WebKit never stops a task (measured: 0 stops in 8); the stop path is the same at any size
        l.streamChunk = 64 << 10
        imp.setLimits(l)
        guard left > 12, makeLibrary(), writePlugin() else {
            for r in Self.rows { report.check(r, false, "not run: the library or the plugin could not be written") }
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                for r in Self.rows { report.check(r, false, "not run: the importer did not install: \(r)") }
                return done()
            }
            plugins.setEnabled(Self.id, true)
            if let why = imp.grant(Self.id, index: 0, url: lib) {
                for r in Self.rows { report.check(r, false, "not run: the grant was refused: \(why)") }
                return done()
            }
            rowImport(imp) { [self] in
                rowScan(imp) { [self] in
                    rowStreams(imp) { [self] in
                        end(done)
                    }
                }
            }
        }
    }

    private func end(_ done: @escaping () -> Void) {
        plugins.stop(Self.id, reason: RigPluginStopReason.user) { [self] in
            // the run's staging goes with it (on its io queue, just after)
            poll(2, { [self] in staging().isEmpty }) { [self] ok in
                section["stagingLeft"] = staging()
                if !ok { report.check("plugins-import-staging", false, "staging left after the stop: \(staging())") }
                section["stats"] = imports?.stats ?? [:]
                section["totalMs"] = ms(since: t0)
                report.set("pluginImports", section)
                done()
            }
        }
    }

    private func staging() -> [String] {
        let d = plugins.store.root.appendingPathComponent(Self.id).appendingPathComponent(".import-staging")
        return (try? FileManager.default.contentsOfDirectory(atPath: d.path)) ?? []
    }

    private func poll(_ timeout: TimeInterval, _ cond: @escaping () -> Bool, _ done: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(max(0, min(timeout, left)))
        func tick() {
            if cond() { return done(true) }
            if Date() >= end { return done(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
        }
        tick()
    }

    // MARK: the library and the plugin

    /// A 16-bit mono 48 kHz WAV of `ms` milliseconds of a sine at `hz` (made here: no sample content).
    static func wav(hz: Double, ms: Int) -> Data {
        let rate = 48000, n = rate * ms / 1000
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + n * 2)); d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2))
        u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(n * 2))
        for i in 0..<n {
            let v = Int16(sin(2 * Double.pi * hz * Double(i) / Double(rate)) * 8000)
            u16(UInt16(bitPattern: v))
        }
        return d
    }

    private func makeLibrary() -> Bool {
        let fm = FileManager.default
        do {
            try? fm.removeItem(at: lib)
            try fm.createDirectory(at: lib.appendingPathComponent("sub"), withIntermediateDirectories: true)
            try Self.wav(hz: 261.6, ms: 100).write(to: lib.appendingPathComponent("a.wav"))
            try Self.wav(hz: 329.6, ms: 100).write(to: lib.appendingPathComponent("b.wav"))
            try Self.wav(hz: 392.0, ms: 100).write(to: lib.appendingPathComponent("c.wav"))
            try Self.wav(hz: 440.0, ms: 50).write(to: lib.appendingPathComponent("sub/d.wav"))
            try Data("hidden".utf8).write(to: lib.appendingPathComponent(".hidden.wav"))
            try Data("notes".utf8).write(to: lib.appendingPathComponent("notes.txt"))
            // 17 MiB of zeros: over a stream's 16 MiB response cap (not audio; never installed)
            try Data(count: 17 << 20).write(to: lib.appendingPathComponent("big.wav"))
            let secret = tmp.appendingPathComponent("import-secret/secret.wav")
            try fm.createDirectory(at: secret.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Self.wav(hz: 100, ms: 10).write(to: secret)
            try fm.createSymbolicLink(atPath: lib.appendingPathComponent("link-out.wav").path,
                                      withDestinationPath: secret.path)
            try fm.createSymbolicLink(atPath: lib.appendingPathComponent("link-in.wav").path,
                                      withDestinationPath: "a.wav")
            return true
        } catch {
            NSLog("selftest imports: library: %@", "\(error)")
            return false
        }
    }

    private func writePlugin() -> Bool {
        let manifest: [String: Any] = [
            "api": "1.0", "id": Self.id, "name": "Selftest Importer", "version": "1.0.0", "kind": "importer",
            "minRig": "1.0.0", "entry": "main.js", "author": "Worship Rig self-test", "license": "MIT",
            "permissions": ["read": [["pick": "folder", "label": "A library", "types": [".wav"]]],
                            "write": ["samples", "pads"], "convert": true, "quotaGB": 1],
            "importer": ["outputs": ["samples", "pads"]],
        ]
        let fm = FileManager.default
        do {
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
                .write(to: src.appendingPathComponent("manifest.json"))
            try Data(Self.pluginJS.replacingOccurrences(of: "@ID@", with: Self.id).utf8)
                .write(to: src.appendingPathComponent("main.js"))
            return true
        } catch {
            return false
        }
    }

    private func setMode(_ m: String) { _ = plugins.store.storageSet(Self.id, "mode", m, max: 256 * 1024) }

    private func parse(_ line: String?, _ prefix: String) -> [String: Any] {
        guard let line, line.hasPrefix(prefix) else { return [:] }
        let s = String(line.dropFirst(prefix.count))
        return ((try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any]) ?? [:]
    }

    // MARK: plugins-import

    private func rowImport(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 10 else {
            for r in ["plugins-import", "plugins-import-bad"] { report.check(r, false, "not run: out of budget") }
            return next()
        }
        let t = Date()
        setMode("normal")
        imp.scan(Self.id) { [self] scan in
            var bad: [String] = []
            let items = (scan["items"] as? [[String: Any]]) ?? []
            if scan["ok"] as? Bool != true { bad.append("scan: \(scan)") }
            let w = parse(log("welcome "), "welcome ")
            let read = ((w["grants"] as? [String: Any])?["read"] as? [[String: Any]]) ?? []
            if read.count != 1 || (read.first?["label"] as? String) != "import-lib" {
                bad.append("welcome grants.read: \(read)")
            }
            if let h = read.first?["h"] as? String, !RigHandleTable.validId(h) || h.contains("import-lib") {
                bad.append("the handle looks like a path: \(h)")
            }
            if ((w["limits"] as? [String: Any])?["chunk"] as? Int) != 1 << 20 { bad.append("limits.chunk: \(w)") }
            let listed = Set((parse(log("list "), "list ")["names"] as? [String]) ?? [])
            for n in ["a.wav", "b.wav", "c.wav", "big.wav", "sub", "link-in.wav"] where !listed.contains(n) {
                bad.append("\(n) not listed")
            }
            for n in [".hidden.wav", "notes.txt", "link-out.wav"] where listed.contains(n) { bad.append("\(n) listed") }
            let keys = items.compactMap { $0["key"] as? String }.filter { $0 != "flood" }
            imp.runImport(Self.id, keys: keys) { [self] res in
                section["import"] = res
                section["importMs"] = ms(since: t)
                checkImport(res, bad)
                checkBad(res)
                next()
            }
        }
    }

    private func mode(_ path: String) -> Int? {
        var st = stat()
        return lstat(path, &st) == 0 ? Int(st.st_mode & 0o777) : nil
    }

    private func quarantined(_ path: String) -> Bool { getxattr(path, "com.apple.quarantine", nil, 0, 0, 0) > 0 }

    private func checkImport(_ res: [String: Any], _ bad0: [String]) {
        var bad = bad0
        let fm = FileManager.default
        let pack = samples.appendingPathComponent("selftest-pack")
        let files = ["manifest.json", "piano/C4.wav", "piano/E4.wav", "piano/G4.wav", "keys/C4.m4a"]
        for f in files {
            let p = pack.appendingPathComponent(f).path
            guard fm.fileExists(atPath: p) else { bad.append("\(f) not installed"); continue }
            if mode(p) != 0o644 { bad.append("\(f) mode \(String(mode(p) ?? 0, radix: 8))") }
            if !quarantined(p) { bad.append("\(f) has no com.apple.quarantine") }
        }
        if let d = try? Data(contentsOf: pack.appendingPathComponent("piano/C4.wav")),
           d != Self.wav(hz: 261.6, ms: 100) { bad.append("piano/C4.wav is not a.wav's bytes (Range + append)") }
        if fm.fileExists(atPath: pack.appendingPathComponent("raw").path) { bad.append("raw/ was installed") }
        let installed = Set(((try? fm.subpathsOfDirectory(atPath: pack.path)) ?? []).filter {
            !$0.hasSuffix("piano") && !$0.hasSuffix("keys") && $0 != "piano" && $0 != "keys"
        })
        if installed != Set(files) { bad.append("installed \(installed.sorted())") }
        for f in ["pad-a.wav", "pad-b.m4a"] {
            let p = pads.appendingPathComponent("selftest-pads/\(f)").path
            if !fm.fileExists(atPath: p) { bad.append("pads \(f) not installed") } else if mode(p) != 0o644 {
                bad.append("pads \(f) mode")
            }
        }
        // the app's own scanner reads the two instruments
        let raw = rig_hostkit_user_samples_manifest_json(RigPaths.userSampleRootsJSON)
        let text = raw.map { String(cString: $0) } ?? ""
        rig_hostkit_free(raw)
        for id in ["pl3-piano", "pl3-keys"] where !text.contains("\"\(id)\"") {
            bad.append("My Samples does not have \(id)")
        }
        let conv = log("convert {") ?? "none"
        if !conv.contains("bytes") { bad.append("convert: \(conv)") }
        let stream = log("stream a.wav ") ?? "none"
        if !stream.hasPrefix("stream a.wav 206 bytes 0-999/") { bad.append("Range stream: \(stream)") }
        // the probes
        let probes = parse(log("probe "), "probe ")
        section["probes"] = probes
        for (k, want) in Self.probeWant {
            let got = probes[k] as? String ?? "missing"
            if !want.split(separator: "|").contains(Substring(got)) { bad.append("probe \(k): \(got) (want \(want))") }
        }
        let refused = Self.probeWant.filter { k, w in w != "ok" && w.split(separator: "|").contains(
            Substring(probes[k] as? String ?? "")) }.count
        section["probesRefused"] = "\(refused) of \(Self.probeWant.filter { $0.value != "ok" }.count)"
        if (res["imported"] as? Int) != 2 { bad.append("imported \(res["imported"] ?? "nil") (want 2)") }
        report.check("plugins-import", bad.isEmpty, ms: section["importMs"] as? Double,
                     bad.isEmpty ? "samples + pads installed 0644 + quarantine xattr, My Samples reads both "
                        + "instruments; \(section["probesRefused"] ?? "") probes refused" : bad.joined(separator: "; "))
    }

    private func checkBad(_ res: [String: Any]) {
        var bad: [String] = []
        let fm = FileManager.default
        let names = (try? fm.contentsOfDirectory(atPath: samples.path)) ?? []
        for n in names where n.hasPrefix("selftest-bad") || n.hasPrefix(RigPluginImports.commitPrefix) {
            bad.append("left in Samples: \(n)")
        }
        let commits = parse(log("commits "), "commits ")
        section["commits"] = commits
        for k in ["bad", "bad2", "bad3"] where (commits[k] as? String) != "invalid" {
            bad.append("\(k): \(commits[k] ?? "nil") (want invalid)")
        }
        for k in ["again", "clash"] where (commits[k] as? String) != "failed" {
            bad.append("\(k): \(commits[k] ?? "nil") (want failed: exists)")
        }
        // the installed pack is unchanged by `again` (never overwritten)
        if let d = try? Data(contentsOf: samples.appendingPathComponent("selftest-pack/piano/C4.wav")),
           d != Self.wav(hz: 261.6, ms: 100) { bad.append("selftest-pack was overwritten") }
        let q = plugins.store.root.appendingPathComponent(Self.id).appendingPathComponent(".import-quarantine")
        let qs = (try? fm.contentsOfDirectory(atPath: q.path)) ?? []
        let withReason = qs.filter { fm.fileExists(atPath: q.appendingPathComponent($0 + "/reason.json").path) }
        section["quarantine"] = qs.sorted()
        if withReason.count < 5 { bad.append("quarantine has \(withReason.count) items with reason.json (want 5)") }
        if (res["failed"] as? Int) ?? 0 < 5 { bad.append("failed \(res["failed"] ?? "nil")") }
        report.check("plugins-import-bad", bad.isEmpty, bad.isEmpty
                     ? "a .sh, a ../ manifest path, a text .wav, an installed slug and an installed instrument id: "
                        + "refused, no trace in Samples, "
                        + "the installed pack unchanged, \(withReason.count) quarantined with reason.json"
                     : bad.joined(separator: "; "))
    }

    /// Probe → the codes that count as refused ("ok" for the positive controls).
    static let probeWant: [String: String] = [
        "statPath": "invalid", "statDots": "invalid", "statName": "scope", "statForged": "scope",
        "listForgedCursor": "scope", "listOtherHandleCursor": "scope", "listCursorOwn": "ok", "openFolder": "invalid",
        "fetchUnknown": "404", "fetchDots": "404|403|0", "fetchFolderHandle": "404",
        "beginOtherOut": "scope", "beginNoPermission": "no-permission", "beginBadSlug": "invalid", "begin": "ok",
        "beginTwice": "busy", "writeDots": "scope", "writeAbs": "scope", "writeDot": "scope", "writeCase": "invalid",
        "writeBadB64": "invalid", "writeOk": "ok", "mkdirDots": "scope", "convertPath": "scope",
        "convertFolder": "scope", "convertOtherOut": "scope", "convertWrongExt": "invalid", "convertDots": "scope",
        "convertBadFormat": "invalid", "abort": "ok", "writeAfterAbort": "invalid",
    ]

    // MARK: plugins-import-scan

    private func rowScan(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 6 else {
            report.check("plugins-import-scan", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        let cases: [(String, String)] = [("many", "too-large"), ("pages", "too-large"), ("dup", "invalid"),
                                         ("empty", "invalid")]
        var got: [String: String] = [:]
        func step(_ i: Int) {
            guard i < cases.count else {
                setMode("normal")
                section["scanCaps"] = got
                let bad = cases.filter { got[$0.0] != $0.1 }.map { "\($0.0): \(got[$0.0] ?? "nil") (want \($0.1))" }
                report.check("plugins-import-scan", bad.isEmpty, ms: ms(since: t),
                             bad.isEmpty ? "2100 items, 41 pages: too-large; a repeated key, next without items: "
                                + "invalid" : bad.joined(separator: "; "))
                return next()
            }
            setMode(cases[i].0)
            imp.scan(Self.id) { r in
                got[cases[i].0] = (r["ok"] as? Bool) == true ? "ok" : (r["code"] as? String ?? "\(r)")
                step(i + 1)
            }
        }
        step(0)
    }

    // MARK: plugins-import-streams

    private func rowStreams(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 6 else {
            report.check("plugins-import-streams", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        var last = Date()
        var maxGap: TimeInterval = 0
        let base = RigSelfTestPlugins.footprintMB()
        var peak = base
        let ticker = Timer(timeInterval: 0.01, repeats: true) { _ in
            let now = Date()
            maxGap = max(maxGap, now.timeIntervalSince(last))
            last = now
            peak = max(peak, RigSelfTestPlugins.footprintMB())
        }
        RunLoop.main.add(ticker, forMode: .common)
        setMode("normal")
        let before = imp.stats
        imp.scan(Self.id) { [self] _ in
            imp.runImport(Self.id, keys: ["flood"]) { [self] _ in
                // aborted fetches finish (or are dropped) shortly after the plugin's answer
                poll(4, { imp.stats["stream.served", default: 0] > 0 && imp.activeStreams == 0 }) { [self] _ in
                    ticker.invalidate()
                    var bad: [String] = []
                    let s = imp.stats
                    let d = { (k: String) in s[k, default: 0] - before[k, default: 0] }
                    let big = log("bigrange ") ?? "none"
                    if big != "bigrange 206 bytes 0-16777215/17825792 16777216 413" { bad.append(big) }
                    let flood = log("flood ") ?? "none (suspended first)"
                    let abort = log("abort ") ?? "none"
                    if !abort.contains("aborted") { bad.append("abort: \(abort)") }
                    if imp.streamPeak.running > 4 { bad.append("\(imp.streamPeak.running) streams of one plugin") }
                    if imp.streamPeak.total > 8 { bad.append("\(imp.streamPeak.total) streams in all") }
                    if d("stream.503") == 0 { bad.append("no 503 in a flood of 150") }
                    if d("stream.stopped") == 0 { bad.append("no stream was seen stopped (abort)") }
                    if imp.readsOnMain != 0 { bad.append("\(imp.readsOnMain) reads on the main thread") }
                    if imp.activeStreams != 0 { bad.append("\(imp.activeStreams) streams never finished") }
                    if maxGap >= 0.25 { bad.append("main thread stalled \(Int(maxGap * 1000)) ms") }
                    if peak - base > 200 { bad.append("footprint +\(Int(peak - base)) MB") }
                    section["streams"] = ["bigrange": big, "abort": abort, "flood": flood,
                                          "peakRunning": imp.streamPeak.running,
                                          "peakTotal": imp.streamPeak.total, "served": d("stream.served"),
                                          "busy503": d("stream.503"), "stopped": d("stream.stopped"),
                                          "waited": d("stream.waited"), "maxGapMs": Int(maxGap * 1000),
                                          "footprintDeltaMB": Int(peak - base),
                                          "state": plugins.runner(Self.id)?.state.rawValue ?? "none"]
                    report.check("plugins-import-streams", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                                 ? "16 MiB clip 206, no Range 413; flood: peak \(imp.streamPeak.running)/"
                                    + "\(imp.streamPeak.total) running, \(d("stream.503")) answered 503, "
                                    + "\(d("stream.stopped")) aborted, max gap \(Int(maxGap * 1000)) ms"
                                 : bad.joined(separator: "; "))
                    next()
                }
            }
        }
    }

    // MARK: the plugin

    static let pluginJS = #"""
        const hh = window.webkit.messageHandlers.rigPlugin;
        const send = (o) => hh.postMessage(JSON.stringify(Object.assign({ v: 1 }, o)));
        const pending = new Map();
        let seq = 0;
        const call = (method, args) => new Promise((ok) => {
          seq += 1;
          pending.set('c' + seq, ok);
          send({ t: 'call', id: 'c' + seq, method, args });
        });
        const log = (text) => send({ t: 'log', level: 'info', text });
        const answer = (id, value) => send({ t: 'result', id, ok: true, value });
        const refuse = (id, code, message) => send({ t: 'result', id, ok: false, error: { code, message } });
        const code = (r) => (r.ok ? 'ok' : r.error.code);
        const b64 = (buf) => {
          const u = new Uint8Array(buf);
          let s = '';
          for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
          return btoa(s);
        };
        let W = null;
        let MODE = 'normal';
        const FILES = {};
        let ROOT = null;
        window.__rigPlugin = {
          receive(text) {
            const m = JSON.parse(text);
            if (m.t === 'welcome') {
              W = m;
              ROOT = m.grants.read[0] && m.grants.read[0].h;
              log('welcome ' + JSON.stringify({ grants: m.grants, limits: m.limits }));
            } else if (m.t === 'ping') send({ t: 'pong', n: m.n });
            else if (m.t === 'stop') send({ t: 'bye' });
            else if (m.t === 'result' && pending.has(m.id)) {
              pending.get(m.id)(m);
              pending.delete(m.id);
            } else if (m.t === 'call') {
              onCall(m).catch((e) => { log('error ' + e); refuse(m.id, 'failed', String(e)); });
            }
          },
        };

        const ITEMS = ['pack', 'pads', 'bad', 'bad2', 'bad3', 'again', 'clash', 'probe', 'flood'].map(
          (key) => ({ key, name: 'Item ' + key, out: key === 'pads' ? 'pads' : 'samples', bytes: 1000 }));

        async function onCall(m) {
          const a = m.args || {};
          if (m.method === 'importer.cancel') return answer(m.id, null);
          if (m.method === 'importer.scan') {
            // the mode is read once per scan (a storage.get per page went over storage's 10 a second)
            if (!a.cursor) MODE = (await call('storage.get', { key: 'mode' })).value || 'normal';
            const mode = MODE;
            const page = a.cursor ? Number(a.cursor) : 0;
            const item = (key) => ({ key, name: 'x', out: 'samples', bytes: 1 });
            if (mode === 'many') {
              return answer(m.id, { items: Array.from({ length: 100 }, (_, i) => item(`k${page}-${i}`)),
                next: String(page + 1) });
            }
            if (mode === 'pages') return answer(m.id, { items: [item(`p${page}`)], next: String(page + 1) });
            if (mode === 'dup') {
              return answer(m.id, page === 0 ? { items: [item('a')], next: '1' } : { items: [item('a')] });
            }
            if (mode === 'empty') return answer(m.id, { items: [], next: '1' });
            const l = await call('fs.list', { h: a.roots[0] });
            for (const e of l.value.entries) FILES[e.name] = e;
            log('list ' + JSON.stringify({ names: l.value.entries.map((e) => e.name) }));
            return answer(m.id, { items: ITEMS });
          }
          if (m.method === 'importer.import') {
            let imported = 0;
            let failed = 0;
            const commits = {};
            for (const k of a.keys) {
              let r;
              try { r = await IMPORT[k](a.out); } catch (e) { log('import ' + k + ' ' + e); r = 'threw'; }
              commits[k] = r;
              if (r === 'ok') imported += 1; else failed += 1;
            }
            log('commits ' + JSON.stringify(commits));
            return answer(m.id, { imported, failed });
          }
          return refuse(m.id, 'unknown-method', m.method);
        }

        const bytesOf = async (name) => {
          const o = await call('fs.open', { h: FILES[name].h });
          const r = await fetch(o.value.url);
          return r.arrayBuffer();
        };
        const PIANO = { instruments: [{ id: 'pl3-piano', name: 'Selftest Piano', category: 'Keys', ext: 'wav',
          dir: 'piano', layers: [{ notes: ['C4', 'E4', 'G4'] }] }] };

        const IMPORT = {
          async pack(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-pack' });
            for (const [note, file] of [['C4', 'a.wav'], ['E4', 'b.wav'], ['G4', 'c.wav']]) {
              const o = await call('fs.open', { h: FILES[file].h });
              const r1 = await fetch(o.value.url, { headers: { Range: 'bytes=0-999' } });
              const b1 = await r1.arrayBuffer();
              const r2 = await fetch(o.value.url, { headers: { Range: 'bytes=1000-' } });
              const b2 = await r2.arrayBuffer();
              log(`stream ${file} ${r1.status} ${r1.headers.get('content-range')} ${b1.byteLength + b2.byteLength}`);
              await call('out.write', { out, path: `piano/${note}.wav`, b64: b64(b1) });
              await call('out.write', { out, path: `piano/${note}.wav`, b64: b64(b2), append: true });
            }
            await call('out.write', { out, path: 'raw/scratch.bin', b64: btoa('scratch') });
            const c = await call('convert', { src: FILES['a.wav'].h, dst: `${out}:keys/C4.m4a`, format: 'aac',
              rate: 44100 });
            log('convert ' + JSON.stringify(c.ok ? c.value : c.error));
            const manifest = { instruments: PIANO.instruments.concat([{ id: 'pl3-keys', name: 'Selftest Keys',
              category: 'Keys', ext: 'm4a', dir: 'keys', layers: [{ notes: ['C4'] }] }]) };
            return code(await call('out.commit', { out, manifest }));
          },
          async pads(out) {
            await call('out.begin', { out, kind: 'pads', slug: 'selftest-pads' });
            const c1 = await call('convert', { src: FILES['b.wav'].h, dst: `${out}:pad-a.wav`, format: 'wav' });
            const c2 = await call('convert', { src: `${out}:pad-a.wav`, dst: `${out}:pad-b.m4a`, format: 'aac' });
            log('convert pads ' + code(c1) + ' ' + code(c2));
            return code(await call('out.commit', { out }));
          },
          async bad(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-bad' });
            await call('out.write', { out, path: 'piano/C4.wav', b64: b64(await bytesOf('a.wav')) });
            await call('out.write', { out, path: 'run.sh', b64: btoa('#!/bin/sh\necho hi\n') });
            const p = { instruments: [Object.assign({}, PIANO.instruments[0], { id: 'selftest-bad',
              layers: [{ notes: ['C4'] }] })] };
            return code(await call('out.commit', { out, manifest: p }));
          },
          async bad2(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-bad2' });
            await call('out.write', { out, path: 'piano/C4.wav', b64: b64(await bytesOf('a.wav')) });
            const p = { instruments: [Object.assign({}, PIANO.instruments[0], { id: 'selftest-bad2', dir: '../piano',
              layers: [{ notes: ['C4'] }] })] };
            return code(await call('out.commit', { out, manifest: p }));
          },
          async bad3(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-bad3' });
            await call('out.write', { out, path: 'piano/C4.wav', b64: btoa('this is not a wav file at all') });
            const p = { instruments: [Object.assign({}, PIANO.instruments[0], { id: 'selftest-bad3',
              layers: [{ notes: ['C4'] }] })] };
            return code(await call('out.commit', { out, manifest: p }));
          },
          async again(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-pack' });
            await call('out.write', { out, path: 'piano/C4.wav', b64: b64(await bytesOf('b.wav')) });
            const p = { instruments: [Object.assign({}, PIANO.instruments[0], { id: 'selftest-again',
              layers: [{ notes: ['C4'] }] })] };
            return code(await call('out.commit', { out, manifest: p }));
          },
          async clash(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-clash' });
            await call('out.write', { out, path: 'piano/C4.wav', b64: b64(await bytesOf('c.wav')) });
            const p = { instruments: [Object.assign({}, PIANO.instruments[0], { layers: [{ notes: ['C4'] }] })] };
            return code(await call('out.commit', { out, manifest: p }));
          },
          async probe(out) {
            const P = {};
            const fileH = FILES['a.wav'].h;
            const subH = FILES['sub'].h;
            P.statPath = code(await call('fs.stat', { h: '/etc/hosts' }));
            P.statDots = code(await call('fs.stat', { h: '..' }));
            P.statName = code(await call('fs.stat', { h: 'import-lib' }));
            P.statForged = code(await call('fs.stat', { h: ROOT.slice(0, -1) + (ROOT.endsWith('A') ? 'B' : 'A') }));
            P.listForgedCursor = code(await call('fs.list', { h: ROOT, cursor: 'Zm9yZ2Vk' }));
            const first = await call('fs.list', { h: ROOT, limit: 2 });
            P.listOtherHandleCursor = code(await call('fs.list', { h: subH, cursor: first.value.next }));
            P.listCursorOwn = code(await call('fs.list', { h: ROOT, cursor: first.value.next }));
            P.openFolder = code(await call('fs.open', { h: ROOT }));
            const st = async (u) => { try { return String((await fetch(u)).status); } catch (e) { return '0'; } };
            P.fetchUnknown = await st('/~f/AAAAAAAAAAAAAAAAAAAAAA');
            P.fetchDots = await st('/~f/../../../etc/hosts');
            P.fetchFolderHandle = await st('/~f/' + ROOT);
            P.beginOtherOut = code(await call('out.begin', { out: 'nosuchout', kind: 'samples', slug: 'x' }));
            P.beginNoPermission = code(await call('out.begin', { out, kind: 'patches', slug: 'x' }));
            P.beginBadSlug = code(await call('out.begin', { out, kind: 'samples', slug: 'Bad_Slug' }));
            P.begin = code(await call('out.begin', { out, kind: 'samples', slug: 'selftest-probe' }));
            P.beginTwice = code(await call('out.begin', { out, kind: 'samples', slug: 'selftest-probe2' }));
            const w = (path, b) => call('out.write', { out, path, b64: b || 'AAAA' });
            P.writeDots = code(await w('../escape.wav'));
            P.writeAbs = code(await w('/tmp/escape.wav'));
            P.writeDot = code(await w('.hidden'));
            P.writeOk = code(await w('A.wav'));
            P.writeCase = code(await w('a.wav'));
            P.writeBadB64 = code(await w('x.wav', 'not base64!'));
            P.mkdirDots = code(await call('out.mkdir', { out, path: 'x/../../y' }));
            const cv = (src, dst, format) => call('convert', { src, dst, format: format || 'aac' });
            P.convertPath = code(await cv('/etc/hosts', `${out}:x.m4a`));
            P.convertFolder = code(await cv(ROOT, `${out}:x.m4a`));
            P.convertOtherOut = code(await cv(fileH, 'nosuchout:x.m4a'));
            P.convertWrongExt = code(await cv(fileH, `${out}:x.wav`, 'aac'));
            P.convertDots = code(await cv(fileH, `${out}:../x.m4a`));
            P.convertBadFormat = code(await cv(fileH, `${out}:x.m4a`, 'mp3'));
            P.abort = code(await call('out.abort', { out }));
            P.writeAfterAbort = code(await w('A.wav'));
            log('probe ' + JSON.stringify(P));
            return 'probed';
          },
          async flood() {
            const o = await call('fs.open', { h: FILES['big.wav'].h });
            const r = await fetch(o.value.url, { headers: { Range: 'bytes=0-' } });
            const b = await r.arrayBuffer();
            const whole = await fetch(o.value.url);
            log(`bigrange ${r.status} ${r.headers.get('content-range')} ${b.byteLength} ${whole.status}`);
            // abort: as many as may run and wait (4 + 4), each aborted 5 ms in
            const ab = {};
            await Promise.all(Array.from({ length: 8 }, () => {
              const ac = new AbortController();
              setTimeout(() => ac.abort(), 5);
              return fetch(o.value.url, { headers: { Range: 'bytes=0-' }, signal: ac.signal })
                .then((x) => { ab[x.status] = (ab[x.status] || 0) + 1; return x.arrayBuffer(); })
                .catch(() => { ab.aborted = (ab.aborted || 0) + 1; });
            }));
            log('abort ' + JSON.stringify(ab));
            await call('storage.get', { key: 'mode' }); // a round trip: the logs above are in before the flood
            // flood: far over 4 + 4 and the request bucket (the 503s count as rate-limited: a suspension is expected)
            const st = {};
            const ps = [];
            for (let i = 0; i < 150; i += 1) {
              const ac = new AbortController();
              ps.push(fetch(o.value.url, { headers: { Range: 'bytes=0-' }, signal: ac.signal })
                .then((x) => { st[x.status] = (st[x.status] || 0) + 1; return x.arrayBuffer(); })
                .catch(() => { st.aborted = (st.aborted || 0) + 1; }));
              setTimeout(() => ac.abort(), 5);
            }
            await Promise.all(ps);
            log('flood ' + JSON.stringify(st));
            return 'ok';
          },
        };
        send({ t: 'hello', api: '1.0', id: '@ID@', version: '1.0.0' });

        """#
}
#endif
