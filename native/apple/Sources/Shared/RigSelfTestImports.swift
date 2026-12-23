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
//   plugins-import-convert (review S2) a 10-minute source (mono 8 kHz, 4.8 MB): while its AAC conversion runs, an
//                          out.write and an out.mkdir on its dst answer `busy` (skeptic review S3); it is killed when
//                          its item is aborted 150 ms in (answered `cancelled` at once, not after the second it takes);
//                          its WAV conversion (57 MB, past the plugin's 0.05 GB quota) is refused `too-large` from
//                          the source's length before any child runs, and the run aborts
//   plugins-import-idle    (review S3, N2) a plugin that only sends progress (every 150 ms) is idle: with idleDrop at
//                          0.6 s the idle check stops it; on `stop` it fetches /~f/ of a file, which is refused (404:
//                          streams stop when stopping starts)
//   plugins-import-lifecycle (skeptic review N3, N4, N5, N8) a commit that lands after its importer.import call was
//                          answered is installed and rescanned for (N8); an importer.import that ignores
//                          importer.cancel is answered `cancelled` by Rig within the grace and the plugin stopped (N4);
//                          a scan that timed out answers late into the next scan, which still ends with its own items
//                          (N3); re-picking a grant stops the running run as `revoked` (N5)
//   plugins-import-floor   (skeptic review S2) with the free space faked just over the floor: of two conversions at
//                          once, the second is refused (the first's reservation counts); in a new run, a conversion
//                          after the free space fell is refused (the figure is read again, not kept from the start)
//   plugins-import-writes  (review N5) 1 MiB out.write chunks at the channel's byte rate for 2.4 s: the main thread's
//                          CPU time over that span, as a share of it, is at most 10% (20% on an Intel Mac)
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
    /// RigSelfTestPlugins' allow(): the permission sheet's approval (lane PL4: nothing starts without it).
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private let t0 = Date()
    static let id = "org.selftest.importer"

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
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
    private static let rows = ["plugins-import", "plugins-import-bad", "plugins-import-scan", "plugins-import-convert",
                               "plugins-import-idle", "plugins-import-lifecycle", "plugins-import-floor",
                               "plugins-import-writes", "plugins-import-streams"]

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
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            if let why = imp.grant(Self.id, index: 0, url: lib) {
                for r in Self.rows { report.check(r, false, "not run: the grant was refused: \(why)") }
                return done()
            }
            rowImport(imp) { [self] in
                rowScan(imp) { [self] in
                    rowConvert(imp) { [self] in
                        rowIdle(imp) { [self] in
                            rowLifecycle(imp) { [self] in
                                rowFloor(imp) { [self] in
                                    rowWrites(imp) { [self] in
                                        rowStreams(imp) { [self] in
                                            end(done)
                                        }
                                    }
                                }
                            }
                        }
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

    /// `seconds` of an 8-bit mono 8 kHz tone (made here).
    static func longWav(seconds: Int) -> Data {
        let rate = 8000, n = rate * seconds
        var d = Data(capacity: 44 + n)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + n)); d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate))
        u16(1); u16(8)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(n))
        let period = (0..<160).map { UInt8(128 + Int(40 * sin(Double($0) * 2 * Double.pi / 160))) }
        for i in stride(from: 0, to: n, by: 160) { d.append(contentsOf: period.prefix(n - i)) }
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
            // 10 minutes of a quiet tone, mono 8 kHz 8-bit (4.8 MB): a source whose conversions are long and big
            try Self.longWav(seconds: 600).write(to: lib.appendingPathComponent("long.wav"))
            // 160 s of the same (1.3 MB): a WAV conversion of it reserves about 20 MB (plugins-import-floor)
            try Self.longWav(seconds: 160).write(to: lib.appendingPathComponent("mid.wav"))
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
                            "write": ["samples", "pads"], "convert": true, "quotaGB": 0.05],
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
            let main: Set<String> = ["pack", "pads", "bad", "bad2", "bad3", "again", "clash", "probe"]
            let keys = items.compactMap { $0["key"] as? String }.filter { main.contains($0) }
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
        // review N12: an iframe and the top frame sent to /~f/<h>: the top frame refused by the navigation delegate,
        // the iframe blocked by the CSP (frame-src 'none'), and that handle never served
        let navH = probes["navH"] as? String ?? "?"
        let r = plugins.runner(Self.id)
        let navs = (r?.navRefused ?? []).filter { $0.contains("/~f/" + navH) }
        let navServed = (r?.served ?? []).filter { $0.0.contains("/~f/" + navH) }.count
        section["navRefused"] = navs
        if navs.isEmpty { bad.append("the top frame's navigation to /~f/ was not refused") }
        if navServed != 0 { bad.append("/~f/ of the navigated handle was served \(navServed) times") }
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
        // a path where a handle goes is `scope` (api.md §11.1; review N11a)
        "statPath": "scope", "statDots": "scope", "statName": "scope", "statForged": "scope",
        "listForgedCursor": "scope", "listOtherHandleCursor": "scope", "listCursorOwn": "ok", "openFolder": "invalid",
        "fetchUnknown": "404", "fetchDots": "404|403|0", "fetchFolderHandle": "404",
        "beginOtherOut": "scope", "beginNoPermission": "no-permission", "beginBadSlug": "invalid", "begin": "ok",
        "beginTwice": "busy", "writeDots": "scope", "writeAbs": "scope", "writeDot": "scope", "writeCase": "invalid",
        "writeBadB64": "invalid", "writeOk": "ok", "mkdirDots": "scope", "convertPath": "scope",
        "convertFolder": "scope", "convertOtherOut": "scope", "convertWrongExt": "invalid", "convertDots": "scope",
        "convertBadFormat": "invalid", "abort": "ok", "writeAfterAbort": "invalid",
        // review N12: /~f/ from another origin, a path where the handle goes; navigations (checked in checkImport)
        "fetchOtherPlugin": "0|404", "fetchMainApp": "0|404", "fetchPathForHandle": "404", "fetchEncodedPath": "404",
        "navigated": "ok",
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

    // MARK: plugins-import-convert (review S2)

    private func rowConvert(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 8 else {
            report.check("plugins-import-convert", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        setMode("normal")
        let before = imp.stats
        imp.scan(Self.id) { [self] _ in
            imp.runImport(Self.id, keys: ["killconv", "huge"]) { [self] _ in
                var bad: [String] = []
                let d = { (k: String) in imp.stats[k, default: 0] - before[k, default: 0] }
                let kc = parse(log("killconv "), "killconv ")
                if kc["code"] as? String != "cancelled" || ((kc["ms"] as? Int) ?? 9999) > 500 {
                    bad.append("aborting the item did not stop its conversion at once: \(kc)")
                }
                // skeptic review S3: a path being converted can't be written or made a folder meanwhile
                if kc["write"] as? String != "busy" || kc["mkdir"] as? String != "busy" {
                    bad.append("out.write / out.mkdir on a converting dst: \(kc["write"] ?? "nil") / "
                               + "\(kc["mkdir"] ?? "nil") (want busy)")
                }
                let huge = log("huge ") ?? "none"
                if huge != "huge too-large" { bad.append("a conversion past the quota: \(huge)") }
                if d("convert.refusedSize") != 1 { bad.append("refused by size: \(d("convert.refusedSize"))") }
                if d("convert.done") != 0 { bad.append("\(d("convert.done")) conversions finished") }
                let st = imp.state(Self.id)
                if st["aborted"] is NSNull || st["aborted"] == nil { bad.append("the run did not abort: \(st)") }
                section["convert"] = ["killconv": kc, "huge": huge, "refusedSize": d("convert.refusedSize"),
                                      "aborted": st["aborted"] ?? NSNull()]
                report.check("plugins-import-convert", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                             ? "out.write / out.mkdir on a converting dst: busy; "
                                + "an aborted item's conversion answered cancelled in \(kc["ms"] ?? "?") ms; a 57 MB "
                                + "WAV past 0.05 GB refused before it ran, the run aborted"
                             : bad.joined(separator: "; "))
                next()
            }
        }
    }

    // MARK: plugins-import-idle (review S3, N2)

    private func rowIdle(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 10 else {
            report.check("plugins-import-idle", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        setMode("chatter")
        imp.scan(Self.id) { [self] scan in
            var bad: [String] = []
            if scan["ok"] as? Bool != true { bad.append("scan: \(scan)") }
            let keep = plugins.limits.idleDrop
            plugins.limits.idleDrop = 0.6
            let progress0 = imp.stats["progress", default: 0]
            // 1.2 s of progress only: the run must count as idle (S3: progress once kept it alive for good)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [self] in
                let sent = imp.stats["progress", default: 0] - progress0
                imp.idleCheck()
                let r = plugins.runner(Self.id)
                let idled = r?.state == .stopping || r?.state == .stopped
                if sent < 4 { bad.append("only \(sent) progress messages arrived") }
                if !idled { bad.append("progress alone kept the run alive (state \(r?.state.rawValue ?? "none"))") }
                if idled && r?.reason != RigPluginStopReason.idle { bad.append("stopped as \(r?.reason ?? "nil")") }
                let stop = { (then: @escaping () -> Void) in
                    if idled { return then() }
                    self.plugins.stop(Self.id, reason: RigPluginStopReason.user, done: then)
                }
                stop { [self] in
                    poll(4, { [self] in plugins.runner(Self.id)?.state != .stopping }) { [self] _ in
                        plugins.limits.idleDrop = keep
                        setMode("normal")
                        // N2: the plugin fetched /~f/ of a file after `stop` came: refused (it once ran to the end)
                        let f = log("stopfetch ") ?? "none"
                        section["idle"] = ["progressSent": sent, "idled": idled, "stopfetch": f]
                        if f != "stopfetch 404" { bad.append("a /~f/ fetch while stopping: \(f) (want 404)") }
                        report.check("plugins-import-idle", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                                     ? "\(sent) progress messages and nothing else: stopped as idle; a /~f/ fetch "
                                        + "after stop: 404" : bad.joined(separator: "; "))
                        next()
                    }
                }
            }
        }
    }

    // MARK: plugins-import-lifecycle (skeptic review N3, N4, N5, N8)

    private func stopped(_ then: @escaping (String?) -> Void) {
        poll(4, { [self] in
            let st = plugins.runner(Self.id)?.state
            return st == nil || st == .stopped || st == .failed
        }) { [self] _ in then(plugins.runner(Self.id)?.reason) }
    }

    private func myIds() -> String {
        let raw = rig_hostkit_user_samples_manifest_json(RigPaths.userSampleRootsJSON)
        defer { rig_hostkit_free(raw) }
        return raw.map { String(cString: $0) } ?? ""
    }

    private func rowLifecycle(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 14 else {
            report.check("plugins-import-lifecycle", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        var bad: [String] = []
        var got: [String: Any] = [:]
        let keep = imp.limits
        var l = keep
        l.commitDelay = 0.4
        l.cancelGrace = 0.4
        l.scanTimeout = 1.0
        imp.setLimits(l)
        let finish = { [self] in
            imp.setLimits(keep)
            setMode("normal")
            section["lifecycle"] = got
            report.check("plugins-import-lifecycle", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                         ? "a commit landing after its call was answered: installed and rescanned (N8); a cancel "
                            + "ignored: answered cancelled, the plugin stopped (N4); a late scan answer dropped (N3); "
                            + "a re-pick stopped the run as revoked (N5)" : bad.joined(separator: "; "))
            next()
        }
        setMode("normal")
        imp.scan(Self.id) { [self] scan in
            if scan["ok"] as? Bool != true { bad.append("scan: \(scan)") }
            // N8: the plugin answers importer.import while its commit is still on io (held 0.4 s)
            let late0 = imp.stats["commit.late", default: 0], rescan0 = imp.stats["rescan", default: 0]
            imp.runImport(Self.id, keys: ["late"]) { [self] _ in
                poll(3, { imp.stats["commit.late", default: 0] > late0 }) { [self] _ in
                    let late = imp.stats["commit.late", default: 0] - late0
                    let rescans = imp.stats["rescan", default: 0] - rescan0
                    got["late"] = ["commits": late, "rescans": rescans, "log": log("late ") ?? "none"] as [String: Any]
                    if late != 1 || rescans < 1 { bad.append("N8: \(late) late commits, \(rescans) rescans") }
                    if !myIds().contains("\"pl3-late\"") { bad.append("N8: My Samples does not have pl3-late") }
                    // its bytes stayed in the run's quota though its area closed first
                    let held = (imp.state(Self.id)["bytes"] as? Int64) ?? 0
                    got["lateBytes"] = held
                    if held < Int64(Self.wav(hz: 261.6, ms: 100).count) {
                        bad.append("N8: the run counts \(held) bytes")
                    }
                    // N4: an importer.import that never answers, cancelled 0.2 s in
                    let t4 = Date()
                    var answer: [String: Any]?
                    imp.runImport(Self.id, keys: ["stuck"]) { answer = $0 }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { imp.cancel(Self.id) }
                    poll(3, { answer != nil }) { [self] _ in
                        let took = ms(since: t4)
                        got["stuck"] = ["answer": answer ?? [:], "ms": took] as [String: Any]
                        if (answer?["error"] as? String) != "cancelled" || took > 2000 {
                            bad.append("N4: \(answer.map { "\($0)" } ?? "no answer") after \(Int(took)) ms")
                        }
                        stopped { [self] why in
                            got["stuckStop"] = why ?? "nil"
                            if why != RigPluginStopReason.user {
                                bad.append("N4: the plugin stopped as \(why ?? "nil")")
                            }
                            lateScan(imp) { [self] n3 in
                                bad += n3
                                // N5: a re-pick while the run is live
                                imp.grant(Self.id, index: 0, url: lib)
                                stopped { why in
                                    got["repick"] = why ?? "nil"
                                    if why != RigPluginStopReason.revoked {
                                        bad.append("N5: a re-pick left the run going (\(why ?? "running"))")
                                    }
                                    finish()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// N3: the first scan's answer comes 1.3 s in, after its 1 s deadline and while a second scan (answered at 0.6 s
    /// into it) is running; the second must end with its own item.
    private func lateScan(_ imp: RigPluginImports, _ then: @escaping ([String]) -> Void) {
        setMode("slowscan")
        var first: [String: Any]?, second: [String: Any]?
        imp.scan(Self.id) { [self] r in
            first = r
            imp.scan(Self.id) { second = $0 }
            poll(3, { second != nil }) { [self] _ in
                var bad: [String] = []
                section["lateScan"] = ["first": first ?? [:], "second": second ?? [:]] as [String: Any]
                if (first?["code"] as? String) != "timeout" { bad.append("N3: the first scan: \(first ?? [:])") }
                let keys = ((second?["items"] as? [[String: Any]]) ?? []).compactMap { $0["key"] as? String }
                if second?["ok"] as? Bool != true || keys != ["new"] {
                    bad.append("N3: the second scan: \(second.map { "\($0)" } ?? "no answer")")
                }
                setMode("normal")
                then(bad)
            }
        }
    }

    // MARK: plugins-import-floor (skeptic review S2)

    private func rowFloor(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 10 else {
            report.check("plugins-import-floor", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        var bad: [String] = []
        let real = imp.freeProbe
        let floor = imp.limits.freeDiskFloor
        let mb: Int64 = 1_000_000
        // two conversions at once, 30 MB over the floor: each reserves about 20 MB
        imp.freeProbe = { _ in floor + 30 * mb }
        setMode("normal")
        imp.scan(Self.id) { [self] _ in
            imp.runImport(Self.id, keys: ["floorpair"]) { [self] _ in
                let pair = parse(log("floorpair "), "floorpair ")
                if pair["d"] as? String != "too-large" || !((pair["dm"] as? String) ?? "").contains("would be left") {
                    bad.append("two conversions over the floor: \(pair)")
                }
                plugins.stop(Self.id, reason: RigPluginStopReason.user) { [self] in
                    stopped { [self] _ in
                        // a new run; the free space falls to 15 MB over the floor once the first conversion is done
                        let done0 = imp.stats["convert.done", default: 0]
                        imp.freeProbe = { _ in
                            floor + (imp.stats["convert.done", default: 0] > done0 ? 15 : 30) * mb
                        }
                        imp.scan(Self.id) { [self] _ in
                            imp.runImport(Self.id, keys: ["floorseq"]) { [self] _ in
                                imp.freeProbe = real
                                let seq = parse(log("floorseq "), "floorseq ")
                                if seq["a"] as? String != "ok" || seq["b"] as? String != "too-large"
                                    || !((seq["bm"] as? String) ?? "").contains("would be left") {
                                    bad.append("a conversion after the free space fell: \(seq)")
                                }
                                section["floor"] = ["pair": pair, "seq": seq]
                                plugins.stop(Self.id, reason: RigPluginStopReason.user) { [self] in
                                    stopped { [self] _ in
                                        report.check("plugins-import-floor", bad.isEmpty, ms: ms(since: t),
                                                     bad.isEmpty ? "of two conversions 30 MB over the floor the "
                                                        + "second was refused; one after the free space fell was "
                                                        + "refused" : bad.joined(separator: "; "))
                                        next()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: plugins-import-writes (review N5)

    /// The main thread's CPU time so far (user + system), in seconds. Called on main.
    private static func mainCPU() -> Double {
        var info = thread_basic_info()
        var n = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(n)) {
                thread_info(pthread_mach_thread_np(pthread_self()), thread_flavor_t(THREAD_BASIC_INFO), $0, &n)
            }
        }
        guard kr == KERN_SUCCESS else { return 0 }
        let u = Double(info.user_time.seconds) + Double(info.user_time.microseconds) / 1e6
        let s = Double(info.system_time.seconds) + Double(info.system_time.microseconds) / 1e6
        return u + s
    }

    /// The main thread's share while 5 MiB a second come in: WebKit hands it each MiB as text (the decoding and the disk
    /// are off it). 1.5 to 2.2 % on an M4, 4.7 % on GitHub's M1; 9.5 and 10.7 % on its 2018 Mac mini (i7-8700B), some
    /// 20 ms a MiB, so an Intel Mac has a limit of its own (INTEL, D93).
    #if arch(x86_64)
    private static let writesMainShare = 20.0
    #else
    private static let writesMainShare = 10.0
    #endif

    private func rowWrites(_ imp: RigPluginImports, _ next: @escaping () -> Void) {
        guard left > 8 else {
            report.check("plugins-import-writes", false, "not run: out of budget")
            return next()
        }
        let t = Date()
        imp.scan(Self.id) { [self] scan in
            guard scan["ok"] as? Bool == true else {
                report.check("plugins-import-writes", false, "scan: \(scan)")
                return next()
            }
            let w0 = imp.stats["bytesWritten", default: 0]
            var c0 = 0.0, t0 = Date()
            imp.runImport(Self.id, keys: ["writes"]) { [self] _ in
                let wall = Date().timeIntervalSince(t0)
                let cpu = Self.mainCPU() - c0
                let mib = Double(imp.stats["bytesWritten", default: 0] - w0) / 1_048_576
                let share = wall > 0 ? cpu / wall * 100 : 0
                let line = log("writes ") ?? "none"
                section["writes"] = ["MiB": mib, "seconds": wall, "mainCPUms": Int(cpu * 1000),
                                     "mainShare": (share * 10).rounded() / 10, "log": line]
                var bad: [String] = []
                if mib < 8 { bad.append("only \(mib) MiB written (\(line))") }
                if share > Self.writesMainShare { bad.append(String(format: "the main thread was busy %.1f%% of the time", share)) }
                report.check("plugins-import-writes", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                             ? String(format: "%.0f MiB in %.1f s (%.1f MiB/s): the main thread busy %.1f%%", mib,
                                      wall, mib / max(wall, 0.001), share) : bad.joined(separator: "; "))
                next()
            }
            // the span starts with the call (the plugin's writes follow at once)
            c0 = Self.mainCPU()
            t0 = Date()
        }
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
                    // 256 ms on GitHub's 2018 Mac mini (INTEL, D93); 0.25 stays the limit everywhere else
                    #if arch(x86_64)
                    let gapLimit = 0.4
                    #else
                    let gapLimit = 0.25
                    #endif
                    if maxGap >= gapLimit { bad.append("main thread stalled \(Int(maxGap * 1000)) ms") }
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
        let SLOW = 0;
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
            else if (m.t === 'stop') onStop();
            else if (m.t === 'result' && pending.has(m.id)) {
              pending.get(m.id)(m);
              pending.delete(m.id);
            } else if (m.t === 'call') {
              onCall(m).catch((e) => { log('error ' + e); refuse(m.id, 'failed', String(e)); });
            }
          },
        };

        // review N2: a /~f/ fetch once `stop` came is refused (404), before `bye`
        let CHATTER = null;
        async function onStop() {
          if (CHATTER) clearInterval(CHATTER);
          if (FILES['a.wav']) {
            let s = '0';
            // the URL fs.open gave for it (calls are refused once stopping starts)
            try { s = String((await fetch('/~f/' + FILES['a.wav'].h, { headers: { Range: 'bytes=0-99' } })).status); }
            catch (e) { s = '0'; }
            log('stopfetch ' + s);
          }
          send({ t: 'bye' });
        }

        const ITEMS = ['pack', 'pads', 'bad', 'bad2', 'bad3', 'again', 'clash', 'probe', 'flood', 'writes', 'killconv',
          'huge', 'late', 'stuck', 'floorpair', 'floorseq'].map(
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
            if (mode === 'slowscan') {
              // skeptic review N3: the first answer comes after the host's deadline, during the next scan
              SLOW += 1;
              const n = SLOW;
              await new Promise((r) => setTimeout(r, n === 1 ? 1300 : 600));
              return answer(m.id, { items: [item(n === 1 ? 'old' : 'new')] });
            }
            if (mode === 'chatter') {
              // review S3: progress and nothing else, every 150 ms (under §12's 10 a second)
              let n = 0;
              CHATTER = setInterval(() => {
                n += 1;
                send({ t: 'progress', state: 'scanning', done: n,
                  items: [{ key: 'pack', state: 'waiting', done: n }] });
              }, 150);
              return answer(m.id, { items: ITEMS });
            }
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
            // review N12: /~f/ from another plugin's origin and the main page's, a path where the handle goes
            P.fetchOtherPlugin = await st('rig-plugin://org.selftest.other/~f/' + fileH);
            P.fetchMainApp = await st('rig://app/~f/' + fileH);
            P.fetchPathForHandle = await st('/~f/sub/d.wav');
            P.fetchEncodedPath = await st('/~f/%2Fetc%2Fhosts');
            // and navigations to /~f/<h> of a file nothing else fetches (sub/d.wav): an iframe (CSP frame-src 'none'
            // blocks it before any request) and the top frame (the navigation delegate refuses it); this page stays
            const sl = await call('fs.list', { h: subH });
            const navH = sl.value.entries.find((e) => e.name === 'd.wav').h;
            P.navH = navH;
            const f = document.createElement('iframe');
            f.src = '/~f/' + navH;
            document.body.appendChild(f);
            await new Promise((r) => setTimeout(r, 150));
            try { location.href = '/~f/' + navH; } catch (e) { /* refused here is fine too */ }
            await new Promise((r) => setTimeout(r, 150));
            P.navigated = 'ok';
            log('probe ' + JSON.stringify(P));
            return 'probed';
          },
          // review S2: an item aborted while its conversion runs; a conversion past the quota
          async killconv(out) {
            await call('out.begin', { out, kind: 'pads', slug: 'selftest-killconv' });
            const c = call('convert', { src: FILES['long.wav'].h, dst: `${out}:k.m4a`, format: 'aac' });
            // skeptic review S3: its dst can't be written (that once shrank the conversion's reservation)
            const wr = code(await call('out.write', { out, path: 'k.m4a', b64: 'AAAA' }));
            const mk = code(await call('out.mkdir', { out, path: 'k.m4a' }));
            await new Promise((r) => setTimeout(r, 150));
            const t = Date.now();
            await call('out.abort', { out });
            const r = await c;
            log('killconv ' + JSON.stringify({ code: code(r), ms: Date.now() - t, write: wr, mkdir: mk }));
            return 'ok';
          },
          // skeptic review N8: the answer goes before the commit lands (the self-test holds commits 0.4 s on io)
          async late(out) {
            await call('out.begin', { out, kind: 'samples', slug: 'selftest-late' });
            await call('out.write', { out, path: 'piano/C4.wav', b64: b64(await bytesOf('a.wav')) });
            const p = { instruments: [Object.assign({}, PIANO.instruments[0], { id: 'pl3-late',
              layers: [{ notes: ['C4'] }] })] };
            call('out.commit', { out, manifest: p }).then((r) => log('late ' + code(r)));
            return 'ok';
          },
          // skeptic review N4: never answers (importer.cancel is answered, the import never is)
          async stuck() {
            await new Promise(() => {});
          },
          // skeptic review S2: two conversions at once (about 20 MB reserved each), then one after another
          async floorpair(out) {
            await call('out.begin', { out, kind: 'pads', slug: 'selftest-floor' });
            const cv = (dst) => call('convert', { src: FILES['mid.wav'].h, dst: `${out}:${dst}`, format: 'wav' });
            const [c, d] = await Promise.all([cv('c.wav'), cv('d.wav')]);
            log('floorpair ' + JSON.stringify({ c: code(c), d: code(d), dm: d.ok ? '' : d.error.message }));
            await call('out.abort', { out });
            return 'ok';
          },
          async floorseq(out) {
            await call('out.begin', { out, kind: 'pads', slug: 'selftest-floor2' });
            const cv = (dst) => call('convert', { src: FILES['mid.wav'].h, dst: `${out}:${dst}`, format: 'wav' });
            const a = await cv('a.wav');
            const b = await cv('b.wav');
            log('floorseq ' + JSON.stringify({ a: code(a), b: code(b), bm: b.ok ? '' : b.error.message }));
            await call('out.abort', { out });
            return 'ok';
          },
          async huge(out) {
            await call('out.begin', { out, kind: 'pads', slug: 'selftest-huge' });
            const r = await call('convert', { src: FILES['long.wav'].h, dst: `${out}:h.wav`, format: 'wav' });
            log('huge ' + code(r));
            return code(r);
          },
          // review N5: 1 MiB chunks every 200 ms for 2.4 s (5 a second: under the channel's 8 MiB/s of characters)
          async writes(out) {
            await call('out.begin', { out, kind: 'pads', slug: 'selftest-writes' });
            const chunk = b64(new Uint8Array(1 << 20).map((_, i) => (i * 31) & 255).buffer);
            const t0 = Date.now();
            const st = {};
            let i = 0;
            while (Date.now() - t0 < 2400) {
              const due = t0 + i * 200;
              if (Date.now() < due) await new Promise((r) => setTimeout(r, due - Date.now()));
              const r = await call('out.write', { out, path: 'w.wav', b64: chunk });
              st[code(r)] = (st[code(r)] || 0) + 1;
              i += 1;
            }
            await call('out.abort', { out });
            log('writes ' + JSON.stringify(st));
            return 'ok';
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
