// The self-test's GarageBand / Logic importer steps (lane N6b; RigSelfTest.swift runs them after `hotkeys`). UNBUILT
// on Linux (compiled only by CI mac-check). Everything is generated at test time under the run's temporary root; no
// Apple content and no audio is committed:
//   <temp>/GB Library Ü/Sampler Instruments/Selftest Keys.exs   writer.mjs's bytes for test/unit/native-exs/
//                                                               selftest-library.mjs SELFTEST_EXS (embedded below;
//                                                               selftest-library.test.mjs checks the copy)
//   <temp>/GB Library Ü/Sampler Files/Selftest Keys_consolidated.caf   'caff' lpcm 48 kHz stereo s16be, 120000
//                                                               frames of the frame-index signal (ch0 = i & 0x7fff)
//   <temp>/GB Library Ü/Sampler Files/Selftest C5.wav           44.1 kHz, 44100 frames of the same signal
// with RIG_GB_LIBRARY pointing at the library, the My Samples home at <temp>/Samples (RigPaths.overrideRoot) and the
// index cache at <temp>/exs-index.json.
//
//   importer-scope    (required with RIG_EXS_DIR) tools/exs/scope-vectors.json through RigImporterScope.classify and
//                     libraryRoots: every case as the JS mirror (test/unit/native-exs/scope.test.mjs) answers it
//   importer-vectors  (required with RIG_EXS_DIR) tools/exs/convert-vectors.json through RigConvertMath (the maths
//                     before resampling and encoding): frames and cuts exact, values within tolerances.native
//   importer          through the main page's window.rig (80-importer.js → RigImporter → the hidden importer page):
//                     the scan lists "Selftest Keys" with 2 of 2 sounds and the native m4a encoder; the import ends
//                     done (1 imported, m4a); <temp>/Samples/<id>/manifest.json lists C3 C4 C5 and their .m4a files
//                     exist; no work / probe / old folder is left; every path the primitives wrote is under the temp
//                     root; then controller.rescanUserSamples (N2) lists user:<id>
//   importer-cuts     the m4a files decoded with AVAudioFile: C3 and C4 (no resampling) are 40000 frames within the
//                     AAC priming (2112), and the lag that best matches the expected maths (RigConvertMath on the
//                     CAF's own frames) is the same at every index wrap of both files, segment 2's included: the
//                     cuts and the join are frame-exact; C5 (44.1 kHz → 48 kHz) is 48000 frames within the priming
//   importer-escape   RigImporterFS with a link planted in the home: a write, mkdir and read through it are ESCOPE,
//                     reads outside the scope are ESCOPE, remove deletes a link and a tree holding one without
//                     touching their target
// The `importer` section of the JSON has each part's milliseconds (the whole self-test must stay under its 90 s budget, MAC26FIX).
#if os(macOS)
import Foundation
import AVFoundation
import WebKit

final class RigSelfTestImporter {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let tmp: URL
    private var section: [String: Any] = [:]
    private let t0 = Date()

    /// writer.mjs's bytes for SELFTEST_EXS (test/unit/native-exs/selftest-library.mjs), base64.
    static let exsBase64 = [
        "AQEAABQAAAAAAAAAAAAAAFRCT1NTZWxmdGVzdCBLZXlzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAMAAAABAAAAAgAAAAAAAAABAQABaAAAAAAAAAAAAAAAVEJPU0MzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMAAAAAAANgAAfwAAAAAAQJwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEBAAF8AAAAAQAAAAAAAABUQk9T",
        "QzQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8AAAAADdCAAB/AFDD",
        "AABwEQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAkF8BALCtAQABAQABaAAAAAIAAAAAAAAAVEJPU0M1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAASAAAAABDfwAAfwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAEBAAJdAAAAAAAAAAAA",
        "AABUQk9TQWxsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAH8A",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAfwAAAAEBAANQAgAAAAAAAAAAAABUQk9TU2VsZnRlc3QgS2V5c19jb25zb2xpZGF0ZWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAADA1AEAgLsAABAAAAACAAAAAAAAAAAAAABmZmFjAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFNlbGZ0ZXN0IEtleXNfY29uc29saWRhdGVkLmNhZgAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAQADUAIAAAEAAAAAAAAAVEJP",
        "U1NlbGZ0ZXN0IEM1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARKwAAESsAAAQ",
        "AAAAAgAAAAAAAAAAAAAARVZBVwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAABTZWxmdGVzdCBDNS53YXYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    ].joined()
    static let cafFrames = 120_000
    static let wavFrames = 44_100
    static let instrument = "Selftest Keys"
    /// AAC LC's encoder delay (priming), the "within the codec's priming" bound.
    static let priming = 2112

    /// When the import probe must have answered (n6b-skeptic T1: an importer that hangs fails its own checks
    /// instead of running the whole self-test into its budget (RigSelfTest.budget), which would hide every other result).
    private let deadline: Date

    init(host: RigHost, report: RigSelfTestReport, tempRoot: URL, deadline: Date = .distantFuture) {
        self.host = host
        self.report = report
        tmp = tempRoot
        self.deadline = deadline
    }

    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }

    private var library: URL { tmp.appendingPathComponent("GB Library Ü", isDirectory: true) }

    /// The steps in order; `done` once on the main thread.
    func run(_ done: @escaping () -> Void) {
        let exsDir = ProcessInfo.processInfo.environment["RIG_EXS_DIR"].flatMap { $0.isEmpty ? nil : $0 }
        stepScope(exsDir)
        stepVectors(exsDir)
        stepEscape()
        stepImport { [self] in
            section["totalMs"] = ms(since: t0)
            report.set("importer", section)
            done()
        }
    }

    // MARK: importer-scope

    private func stepScope(_ dir: String?) {
        let t = Date()
        guard let dir else {
            return report.check("importer-scope", false, required: false, ms: 0, "not run: no RIG_EXS_DIR")
        }
        let url = URL(fileURLWithPath: dir).appendingPathComponent("scope-vectors.json")
        guard let data = try? Data(contentsOf: url),
              let doc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let s = doc["scope"] as? [String: Any], let cases = doc["cases"] as? [[String: Any]],
              let rootsCases = doc["roots"] as? [[String: Any]] else {
            return report.check("importer-scope", false, ms: ms(since: t), "cannot read \(url.path)")
        }
        let scope = RigImporterScope(readRoots: s["readRoots"] as? [String] ?? [], home: s["home"] as? String ?? "",
                                     cache: s["cache"] as? String ?? "", repoRoot: s["repoRoot"] as? String)
        var bad: [String] = []
        for c in cases {
            let op = c["op"] as? String ?? ""
            let args = c["args"] as? [String] ?? []
            let want: RigImporterScope.Decision
            if let k = (c["kind"] as? String).flatMap({ RigImporterScope.Kind(rawValue: $0) }) {
                want = .ok(k)
            } else {
                want = .refused(c["code"] as? String ?? "?")
            }
            let got = scope.classify(op, args)
            if got != want { bad.append("\(op) \(args.first.map { String($0.prefix(80)) } ?? "") → \(got)") }
        }
        for r in rootsCases {
            let got = RigImporterScope.libraryRoots(env: r["env"] as? String ?? "", home: r["home"] as? String ?? "")
            if got != (r["expect"] as? [String] ?? []) { bad.append("roots \(r["env"] ?? "") → \(got)") }
        }
        section["scopeMs"] = ms(since: t)
        report.check("importer-scope", bad.isEmpty, ms: ms(since: t), bad.isEmpty
            ? "\(cases.count) scope cases and \(rootsCases.count) root lists as the JS mirror"
            : "\(bad.count) of \(cases.count + rootsCases.count) differ: \(bad.prefix(3).joined(separator: "; "))")
    }

    // MARK: importer-vectors

    private func stepVectors(_ dir: String?) {
        let t = Date()
        guard let dir else {
            return report.check("importer-vectors", false, required: false, ms: 0, "not run: no RIG_EXS_DIR")
        }
        let r = RigAudioConvert.replayVectors(URL(fileURLWithPath: dir).appendingPathComponent("convert-vectors.json"))
        section["vectorsMs"] = ms(since: t)
        section["vectorsWorst"] = r.worst.isFinite ? r.worst : -1
        report.check("importer-vectors", r.ok, ms: ms(since: t), r.detail)
    }

    // MARK: importer-escape

    private func stepEscape() {
        let t = Date()
        let fm = FileManager.default
        let scope = RigImporterScope.current()
        let fs = RigImporterFS(scope: scope)
        let home = scope.home
        let outside = tmp.appendingPathComponent("Outside", isDirectory: true)
        var notes: [String] = []
        var ok = true
        func expect(_ name: String, _ code: String, _ body: () throws -> Void) {
            do {
                try body()
                notes.append("\(name) allowed")
                ok = false
            } catch let e as RigFsError {
                if e.code != code {
                    notes.append("\(name) \(e.code)")
                    ok = false
                }
            } catch {
                notes.append("\(name) \(error)")
                ok = false
            }
        }
        do {
            try fm.createDirectory(atPath: home + "/tree/sub", withIntermediateDirectories: true)
            try fm.createDirectory(at: outside, withIntermediateDirectories: true)
            try Data("keep".utf8).write(to: outside.appendingPathComponent("keep.txt"))
            try fm.createSymbolicLink(atPath: home + "/escape-link", withDestinationPath: outside.path)
            try fm.createSymbolicLink(atPath: home + "/tree/sub/out", withDestinationPath: outside.path)
            // n6b-skeptic S1 / S4: a hard link to an outside file, and a non-JSON file named manifest.json
            try fm.createDirectory(atPath: home + "/hard", withIntermediateDirectories: true)
            try fm.linkItem(atPath: outside.appendingPathComponent("keep.txt").path, toPath: home + "/hard/keep.txt")
            try Data([0x52, 0x49, 0x46, 0x46]).write(to: URL(fileURLWithPath: home + "/hard/manifest.json"))
        } catch {
            return report.check("importer-escape", false, ms: ms(since: t), "setup failed: \(error)")
        }
        expect("write through a link", "ESCOPE") { try fs.write(home + "/escape-link/x.txt", Data("x".utf8)) }
        expect("mkdir through a link", "ESCOPE") { try fs.mkdir(home + "/escape-link/sub") }
        expect("read through a link", "ESCOPE") { _ = try fs.read(home + "/escape-link/manifest.json") }
        expect("read /etc/hosts", "ESCOPE") { _ = try fs.read("/etc/hosts") }
        expect("list /", "ESCOPE") { _ = try fs.list("/") }
        expect("remove the home", "ESCOPE") { try fs.remove(home) }
        expect("a dot-dot path", "ESCOPE") { try fs.write(home + "/../x.txt", Data()) }
        expect("write through a hard link", "ESCOPE") { try fs.write(home + "/hard/keep.txt", Data("x".utf8)) }
        expect("read a manifest that is not JSON", "EINVAL") { _ = try fs.read(home + "/hard/manifest.json") }
        do {
            try fs.remove(home + "/tree")
            try fs.remove(home + "/escape-link")
            try fs.remove(home + "/hard")
        } catch {
            notes.append("remove failed: \(error)")
            ok = false
        }
        let keepData = try? Data(contentsOf: outside.appendingPathComponent("keep.txt"))
        let kept = keepData == Data("keep".utf8)
        let gone = !fm.fileExists(atPath: home + "/tree") && (try? fm.destinationOfSymbolicLink(atPath: home
            + "/escape-link")) == nil
        let leaked = fm.fileExists(atPath: outside.appendingPathComponent("x.txt").path)
            || fm.fileExists(atPath: outside.appendingPathComponent("sub").path)
        if !kept || !gone || leaked { ok = false }
        let refusals = notes.isEmpty ? "as expected" : notes.joined(separator: ", ")
        report.check("importer-escape", ok, ms: ms(since: t), "9 refusals \(refusals); remove: link target kept "
            + "\(kept), tree and link gone \(gone); nothing written outside \(!leaked)")
    }

    // MARK: importer (the whole path through the main page)

    /// The library on disk; nil when it could not be written.
    private func writeLibrary() -> String? {
        let fm = FileManager.default
        let inst = library.appendingPathComponent("Sampler Instruments", isDirectory: true)
        let files = library.appendingPathComponent("Sampler Files", isDirectory: true)
        do {
            try fm.createDirectory(at: inst, withIntermediateDirectories: true)
            try fm.createDirectory(at: files, withIntermediateDirectories: true)
            guard let exs = Data(base64Encoded: Self.exsBase64) else { return "the embedded .exs does not decode" }
            try exs.write(to: inst.appendingPathComponent("\(Self.instrument).exs"))
            let cafURL = files.appendingPathComponent("Selftest Keys_consolidated.caf")
            try Self.caf(frames: Self.cafFrames).write(to: cafURL)
            try Self.wav(frames: Self.wavFrames).write(to: files.appendingPathComponent("Selftest C5.wav"))
        } catch {
            return "\(error)"
        }
        setenv("RIG_GB_LIBRARY", library.path, 1) // RigImporterScope reads it live, at the page's `config`
        return nil
    }

    /// 'caff' v1; 'desc': 48 kHz lpcm, big-endian signed 16-bit, stereo; 'data': edit count 0, frame-index frames.
    static func caf(frames: Int) -> Data {
        var d = Data()
        func tag(_ s: String) { d.append(contentsOf: Array(s.utf8)) }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.bigEndian) { d.append(contentsOf: $0) } }
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.bigEndian) { d.append(contentsOf: $0) } }
        func i64(_ v: Int64) { withUnsafeBytes(of: v.bigEndian) { d.append(contentsOf: $0) } }
        tag("caff"); u16(1); u16(0)
        tag("desc"); i64(32)
        withUnsafeBytes(of: Double(48000).bitPattern.bigEndian) { d.append(contentsOf: $0) }
        tag("lpcm"); u32(0); u32(4); u32(1); u32(2); u32(16)
        tag("data"); i64(Int64(4 + frames * 4)); u32(0)
        var pcm = [UInt8](repeating: 0, count: frames * 4)
        for i in 0..<frames {
            let a = UInt16(i & 0x7fff), b = UInt16(i >> 15)
            pcm[i * 4] = UInt8(a >> 8); pcm[i * 4 + 1] = UInt8(a & 0xff)
            pcm[i * 4 + 2] = UInt8(b >> 8); pcm[i * 4 + 3] = UInt8(b & 0xff)
        }
        d.append(contentsOf: pcm)
        return d
    }

    /// A 44.1 kHz stereo 16-bit WAV of the frame-index signal.
    static func wav(frames: Int) -> Data {
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + frames * 4))
        d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(2); u32(44100); u32(44100 * 4); u16(4)
        u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(frames * 4))
        for i in 0..<frames {
            u16(UInt16(i & 0x7fff))
            u16(UInt16(i >> 15))
        }
        return d
    }

    private func pageJS(_ body: String, _ args: [String: Any], _ done: @escaping ([String: Any]?, String?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: args, in: nil, in: .page) { r in
            switch r {
            case .success(let v):
                guard let s = v as? String, let o = try? JSONSerialization.jsonObject(with: Data(s.utf8)),
                      let d = o as? [String: Any] else { return done(nil, "probe returned \(v)") }
                done(d, nil)
            case .failure(let e):
                done(nil, "\(e.localizedDescription) \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? "")")
            }
        }
    }

    /// Through the main page: scan, import, status until it ends.
    static let importProbe = #"""
    const rig = window.rig;
    if (!rig || typeof rig.garageBandScan !== 'function') return JSON.stringify({ error: 'no rig.garageBandScan' });
    const t0 = Date.now();
    const progress = [];
    const off = rig.onGarageBandProgress((s) => { if (progress.length < 200) progress.push(s.state); });
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    // n6b-skeptic T1: the scan (which first starts the importer page) is bounded by the same timeout
    const scan = await Promise.race([rig.garageBandScan({ reindex: true }),
      sleep(timeoutMs).then(() => ({ error: 'probe-timeout' }))]);
    const list = (scan && scan.instruments) || [];
    const it = list.find((x) => x.name === name) || null;
    const out = { scanOk: !!(scan && scan.ok), scanError: (scan && scan.error) || null, count: list.length,
      found: it ? it.found : -1, needed: it ? it.needed : -1, id: it ? it.id : null,
      encoder: (scan && scan.encoder) || null, scanMs: Date.now() - t0 };
    if (!it) { off(); return JSON.stringify(out); }
    const t1 = Date.now();
    out.start = await rig.garageBandImport([it.key]);
    let st = null;
    while (Date.now() - t1 < timeoutMs) {
      st = await rig.garageBandStatus();
      if (st && st.state !== 'importing' && !st.busy) break;
      await sleep(100);
    }
    off();
    out.final = st ? { state: st.state, error: st.error || null, imported: st.imported, failed: st.failed,
      format: st.format, items: (st.items || []).map((i) => ({ state: i.state, done: i.done, files: i.files,
        notes: i.notes, reason: i.reason || null, message: i.message || null })) } : null;
    out.progress = progress;
    out.importMs = Date.now() - t1;
    return JSON.stringify(out);
    """#

    /// N2's rescan through the controller; the picker lists user:<id>.
    static let rescanProbe = #"""
    const { controller, engine } = window.__rig || {};
    if (!controller || !engine) return JSON.stringify({ error: 'no __rig.controller / engine' });
    const info = await controller.rescanUserSamples();
    const list = typeof engine.listInstruments === 'function' ? engine.listInstruments() : [];
    const entry = (list || []).find((x) => x && x.ref && x.ref.id === ref) || null;
    return JSON.stringify({ count: info ? info.count : null, reloaded: info ? info.reloaded : null,
      errors: (info && info.errors) || [], listed: !!entry, group: entry ? entry.group : null });
    """#

    private func stepImport(_ done: @escaping () -> Void) {
        let t = Date()
        if let why = writeLibrary() {
            report.check("importer", false, ms: ms(since: t), "could not write the library: \(why)")
            return done()
        }
        section["libraryMs"] = ms(since: t)
        let left = deadline.timeIntervalSinceNow * 1000
        let timeoutMs = max(2000, min(15000, left.isFinite ? left : 15000))
        section["probeTimeoutMs"] = timeoutMs
        pageJS(Self.importProbe, ["name": Self.instrument, "timeoutMs": timeoutMs]) { [self] d, err in
            let probe: [String: Any] = d ?? ["error": err ?? "?"]
            section["probe"] = probe
            let final = d?["final"] as? [String: Any]
            let id = d?["id"] as? String ?? ""
            let found = (d?["found"] as? NSNumber)?.intValue ?? -1
            let needed = (d?["needed"] as? NSNumber)?.intValue ?? -1
            let native = ((d?["encoder"] as? [String: Any])?["native"] as? Bool) == true
            let state = final?["state"] as? String ?? "?"
            let imported = (final?["imported"] as? NSNumber)?.intValue ?? -1
            let format = final?["format"] as? String ?? "?"
            let files = checkFiles(id)
            let outside = writesOutside()
            let scanOk: Bool = (d?["scanOk"] as? Bool) == true && found == 2 && needed == 2 && native && !id.isEmpty
            let importOk: Bool = state == "done" && imported == 1 && format == "m4a"
            let scanText = scanOk ? "lists it (2 of 2 sounds, native m4a)" : "\(probe["scanError"] ?? found)"
            let filesText = files.ok ? "C3 C4 C5 .m4a + manifest, no work folder" : files.why
            let outsideText = outside.isEmpty ? "none" : outside.prefix(2).joined(separator: ", ")
            let detail0 = "scan \(scanText) in \(d?["scanMs"] ?? "?") ms; import \(state) (\(imported) imported, "
                + "\(format)) in \(d?["importMs"] ?? "?") ms; files \(filesText); written outside the temp root: "
                + outsideText
            guard scanOk && importOk && files.ok else {
                report.check("importer", false, ms: ms(since: t), detail0)
                report.check("importer-cuts", false, required: false, ms: 0, "not run: the import did not finish")
                return done()
            }
            pageJS(Self.rescanProbe, ["ref": "user:\(id)"]) { [self] r, err2 in
                let listed = (r?["listed"] as? Bool) == true
                let reloaded = (r?["reloaded"] as? Bool) == true
                section["rescan"] = r ?? ["error": err2 ?? "?"]
                let ok: Bool = listed && reloaded && outside.isEmpty
                report.check("importer", ok, ms: ms(since: t), detail0 + "; rescan: user:\(id) listed \(listed) "
                    + "(reloaded \(reloaded), group \(r?["group"] ?? "?"))")
                let tc = Date()
                let cuts = checkCuts(files.dir)
                section["cutsMs"] = ms(since: tc)
                section["cuts"] = cuts.info
                // n6b-skeptic T2: report-only until CI has measured the AAC lengths and lags (the bounds assume
                // AVAudioFile's handling of the priming); make it required once two mac-check runs show them
                report.check("importer-cuts", cuts.ok, required: false, ms: ms(since: tc), cuts.detail)
                done()
            }
        }
    }

    /// The pack on disk: <home>/<id>/manifest.json with C3 C4 C5 as .m4a, the files there, nothing left behind.
    private func checkFiles(_ id: String) -> (ok: Bool, why: String, dir: [String: URL]) {
        let home = RigPaths.userSamplesHome
        let pack = home.appendingPathComponent(id, isDirectory: true)
        guard !id.isEmpty, let data = try? Data(contentsOf: pack.appendingPathComponent("manifest.json")),
              let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let inst = (m["instruments"] as? [[String: Any]])?.first else {
            return (false, "no manifest at \(pack.path)", [:])
        }
        var dir: [String: URL] = [:]
        for layer in inst["layers"] as? [[String: Any]] ?? [] {
            let ldir = pack.appendingPathComponent(layer["dir"] as? String ?? "?", isDirectory: true)
            for n in layer["notes"] as? [String] ?? [] { dir[n] = ldir.appendingPathComponent("\(n).m4a") }
        }
        let names = (try? FileManager.default.contentsOfDirectory(atPath: home.path)) ?? []
        let leftovers = names.filter { $0.hasSuffix(".importing") || $0.contains(".old-") || $0.hasPrefix(".probe-") }
        let missing = dir.values.filter { !FileManager.default.fileExists(atPath: $0.path) }
        let ok = (inst["ext"] as? String) == "m4a" && Set(dir.keys) == ["C3", "C4", "C5"] && missing.isEmpty
            && leftovers.isEmpty
        let why = "ext \(inst["ext"] ?? "?"), notes \(dir.keys.sorted()), missing \(missing.count), left \(leftovers)"
        return (ok, why, dir)
    }

    /// Paths the primitives wrote that are not under the temp root (and its realpath).
    private func writesOutside() -> [String] {
        let roots = [tmp.path, tmp.resolvingSymlinksInPath().path].map { RigImporterScope.normalize($0) }
        // read on the primitives' own queue (they append to it there)
        let written = host.importer.fsQueue.sync { host.importer.fs?.writes ?? [] }
        return written.filter { p in !roots.contains { p == $0 || p.hasPrefix($0 + "/") } }
    }

    // MARK: importer-cuts

    /// ch0 of a decoded file, its frame count and channels.
    private func decode(_ url: URL?) -> (x: [Float], frames: Int, channels: Int)? {
        guard let url, let f = try? AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false),
              let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)),
              (try? f.read(into: b)) != nil, let d = b.floatChannelData else { return nil }
        let n = Int(b.frameLength)
        return (Array(UnsafeBufferPointer(start: d[0], count: n)), n, Int(f.processingFormat.channelCount))
    }

    /// The lag L (decoded[k + L] ≈ expected[k]) with the least squared error over 1024 frames around `center`.
    static func lag(_ dec: [Float], _ exp: [Double], center: Int, search: Int = 2200) -> Int? {
        let half = 512
        guard center - half - search >= 0, center + half + search < dec.count, center + half < exp.count else {
            return nil
        }
        var best = 0
        var bestErr = Double.infinity
        dec.withUnsafeBufferPointer { dp in
            exp.withUnsafeBufferPointer { ep in
                for l in -search...search {
                    var e = 0.0
                    for k in (center - half)..<(center + half) {
                        let d = Double(dp[k + l]) - ep[k]
                        e += d * d
                    }
                    if e < bestErr {
                        bestErr = e
                        best = l
                    }
                }
            }
        }
        return best
    }

    private func checkCuts(_ files: [String: URL]) -> (ok: Bool, detail: String, info: [String: Any]) {
        let src = RigAudioConvert.signal(["kind": "index", "frames": Self.cafFrames, "channels": 2])
        var job = RigConvertJob(["src": "", "dst": "", "format": "m4a", "gainDb": -1, "highpassHz": 10])!
        job.rate = 48000
        func expected(_ segs: [(Int, Int)]) -> [Double] {
            RigConvertMath.render(segs.map { s in src.map { Array($0[s.0..<s.1]) } }, rate: 48000, job: job)[0]
        }
        let c3exp = expected([(0, 40000)])
        let c4exp = expected([(50000, 70000), (90000, 110000)])
        guard let c3 = decode(files["C3"]), let c4 = decode(files["C4"]), let c5 = decode(files["C5"]) else {
            return (false, "an .m4a does not decode", [:])
        }
        // the ch0 wraps: C3 at 32768; C4 at 65536 (segment 1) and 98304 (segment 2, after the join at 20000)
        let lags = [Self.lag(c3.x, c3exp, center: 32768), Self.lag(c4.x, c4exp, center: 15536),
                    Self.lag(c4.x, c4exp, center: 28304)]
        let known = lags.compactMap { $0 }
        let same = known.count == 3 && Set(known).count == 1
        let within = known.allSatisfy { abs($0) <= Self.priming }
        let lens = [c3.frames, c4.frames, c5.frames]
        let lensOk = abs(c3.frames - 40000) <= Self.priming && abs(c4.frames - 40000) <= Self.priming
            && abs(c5.frames - 48000) <= Self.priming
        let peak5 = c5.x.reduce(Float(0)) { max($0, abs($1)) }
        let stereo = c3.channels == 2 && c4.channels == 2 && c5.channels == 2
        let ok = same && within && lensOk && peak5 > 0.01 && stereo
        let info: [String: Any] = ["lags": lags.map { $0 ?? Int.min }, "frames": lens, "c5Peak": Double(peak5)]
        return (ok, "lags at the 3 index wraps \(lags.map { $0.map { String($0) } ?? "?" }) (one value: cuts and join "
            + "frame-exact; within ±\(Self.priming): \(within)); frames C3 \(c3.frames) C4 \(c4.frames) of 40000, C5 "
            + "\(c5.frames) of 48000 (44.1 → 48 kHz); stereo \(stereo)", info)
    }
}
#endif
