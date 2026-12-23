// My Samples sound in the native app, and the app's folders (lane N2, NATIVE-GAPS §2 "N2"). UNBUILT on Linux
// (compiled only by CI mac-check). The JS is app/js/native-shell/50-samples.js
// (test/unit/native-shell/samples.test.mjs);
// the scanner is rig_hostkit's port of server.js scanUserSamples (test/unit/hostkit/samples-parity.test.mjs, ctest
// hostkit-samples / hostkit-core); Chrome + rig-devhost runs the same scanner and core on Linux
// (test/unit/hostkit/samples-devhost.test.mjs).
//
//   launch            scan the roots on `queue`, write RigPaths.userSamplesManifest (absolute file paths), then on
//                     the main thread rig_set_paths and load the page. A scan slower than `launchWait` lets the page
//                     load first; when it lands, the page is asked to rescan (the Rig menu id 'rescanUserSamples'), so
//                     the picker still gets the new list without a restart.
//   rescanUserSamples the same, answering 1.x's {count, instruments, packs, roots, errors}; the controller then calls
//                     engine.reloadManifests() (`get instruments {reload}`), which lists the new `user:` samplers.
//   userSamplesDir, openUserSamplesFolder (README.txt the first time, as 1.x), openFolder, revealFile (Mac, S6),
//   openDoc: 1.x's members (main.js) for Settings, the recording toast and the GarageBand guide link.
//   deletableSamples, trashUserSamples (lane DELSOUNDS, Mac only): Settings › Sounds & Samples › Delete sounds. The
//                     page sends ids only; rig_hostkit (sample_delete.h) scans the roots again, checks every path
//                     (inside a root by its real path, no link, not the app or the pad folder) and moves each folder or
//                     old manifest.json through `trashC`: NSFileManager trashItemAtURL, never a removal. The self-test
//                     (RigPaths.overrideRoot) gets <temp>/Trash instead, so it never touches the real Trash. On
//                     `queue`, so a delete and a scan never overlap. The page then rescans (Settings' Rescan path).
// Everything is called and answered on the main thread; only the scan (file I/O) runs on `queue`, one at a time.
import Foundation
#if os(macOS)
import AppKit
#else
import UIKit
#endif

final class RigSamples: RigShellFeature {
    let methods: [String] = ["userSamplesDir", "rescanUserSamples", "openUserSamplesFolder", "openFolder", "revealFile",
                             "openDoc", "deletableSamples", "trashUserSamples"]
    weak var host: RigHost?
    /// How long the first page load waits for the launch scan (a slow disk must not hold the window blank).
    static let launchWait: TimeInterval = 3
    private let queue = DispatchQueue(label: "rig.samples", qos: .utility) // serial: one scan and write at a time
    /// The launch scan's `ready`, until it is called (main thread).
    private var launchReady: (() -> Void)?

    /// main.js USER_SAMPLES_README, for the native app (no "Import from GarageBand / Logic…" until lane N6).
    static let readme = [
        "Worship Rig — My Samples",
        "",
        "Each sub-folder here is one sample pack: <pack>/manifest.json plus its audio files (same format as",
        "app/samples/manifest.json). Packs appear in the instrument picker under \"My Samples\" (ids \"user:<id>\").",
        "",
        "Packs made by Worship Rig 1.x or by the command line (node tools/import-garageband.mjs, see",
        "docs/garageband-import.md) play here as they are: no import is needed.",
        "",
        "These files are for your own use on this Mac: never share them or add them to the app.",
        "After adding or removing packs: Settings › My Samples › Rescan (or restart Worship Rig).",
        "",
    ].joined(separator: "\n")

    /// The late launch scan's request (n2-skeptic F2): the page may still be booting (no controller onMenu hook yet,
    /// and __rigShell.menu drops an id nobody listens for), so wait up to 30 s for menuReady() before sending it. Run
    /// before the page's document exists, it is lost with that document, which is fine: rig_set_paths was posted to
    /// the core first, so that page's own first `get instruments` already lists the samplers. ES5 (no await).
    static let lateRescanJS = """
    (function f(n) {
      var s = window.__rigShell;
      if (s && typeof s.menuReady === 'function' && s.menuReady()) { s.menu('rescanUserSamples'); return; }
      if (n > 0) setTimeout(function () { f(n - 1); }, 250);
    })(120);
    """

    // MARK: launch

    /// Scan, write the manifest and hand it to the core, then call `ready` once (main thread): when the scan is done
    /// or after `launchWait`, whichever comes first.
    func launchScan(ready: @escaping () -> Void) {
        launchReady = ready
        queue.async { [weak self] in
            let r = Self.scan()
            DispatchQueue.main.async {
                guard let self else { return }
                self.apply(r)
                if let go = self.launchReady {
                    self.launchReady = nil
                    go()
                } else {
                    // the page loaded without it: its instrument list predates the scan (controller onMenu)
                    NSLog("rig: My Samples scan took longer than %.0f s; asking the page to rescan", Self.launchWait)
                    self.host?.webView.evaluateJavaScript(Self.lateRescanJS, completionHandler: nil)
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.launchWait) { [weak self] in
            guard let self, let go = self.launchReady else { return }
            self.launchReady = nil
            go()
        }
    }

    /// rig_hostkit_scan_samples on the current thread (`queue`): the parsed answer, or nil.
    private static func scan() -> [String: Any]? {
        guard let raw = rig_hostkit_scan_samples(RigPaths.userSampleRootsJSON, RigPaths.userSamplesManifest.path)
        else { return nil }
        defer { rig_hostkit_free(raw) }
        let data = Data(bytes: raw, count: strlen(raw))
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// Main thread: a written manifest goes to the core (it re-reads it, even at the same path). nil = why not.
    @discardableResult
    private func apply(_ r: [String: Any]?) -> String? {
        guard let r else { return "the scan failed" }
        for e in (r["errors"] as? [String]) ?? [] { NSLog("My Samples: %@", e) }
        guard (r["written"] as? Bool) == true else {
            let why = (r["writeError"] as? String) ?? "not written"
            NSLog("My Samples: cannot write %@: %@", RigPaths.userSamplesManifest.path, why)
            return "could not save the sample list (\(why))"
        }
        guard let e = host?.engine else { return "no engine" }
        let s = rig_set_paths(e, RigPaths.userSamplesManifest.path, nil)
        return s == RIG_OK ? nil : String(cString: rig_status_string(s))
    }

    // MARK: JS -> Swift

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "userSamplesDir":
            let home = RigPaths.userSamplesHome
            reply(["path": home.path, "exists": FileManager.default.fileExists(atPath: home.path),
                   "roots": RigPaths.userSampleRoots.map { $0.path }] as [String: Any], nil)
        case "rescanUserSamples":
            queue.async { [weak self] in
                let r = Self.scan()
                DispatchQueue.main.async {
                    guard let self else { return reply(["error": "shell gone"], nil) }
                    if let why = self.apply(r) { return reply(["error": "My Samples: \(why)"], nil) }
                    guard let r else { return reply(["error": "My Samples: the scan failed"], nil) }
                    var out: [String: Any] = [:]
                    for k in ["count", "instruments", "packs", "roots", "errors"] { out[k] = r[k] }
                    reply(out, nil)
                }
            }
        case "openUserSamplesFolder":
            openSamplesFolder(reply)
        case "openFolder":
            let kind = body["kind"] as? String ?? ""
            if kind == "userSamples" { return openSamplesFolder(reply) }
            if kind == "pads" { // lane N4: the folder RigPads uses (1.x: server.padsRoot), none before one is chosen
                guard let dir = host?.pads.root else { return reply(["error": "no folder"], nil) }
                return Self.show(dir) { ok in
                    let out: [String: Any] = ok ? ["ok": true] : ["error": "could not open \(dir.path)"]
                    reply(out, nil)
                }
            }
            // 1.x: any other kind is the recordings folder
            let dir = kind == "backups" ? RigPaths.backupsDir : RigPaths.recordingsDir
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            Self.show(dir) { ok in
                let out: [String: Any] = ok ? ["ok": true] : ["error": "could not open \(dir.path)"]
                reply(out, nil)
            }
        case "revealFile":
            reply(reveal(body["path"] as? String ?? ""), nil)
        case "openDoc":
            reply(openDoc(body["name"] as? String ?? ""), nil)
        case "deletableSamples", "trashUserSamples":
            #if os(macOS)
            let ids = (body["ids"] as? [Any] ?? []).compactMap { $0 as? String }
            let protect = protectedJSON()
            queue.async {
                let roots = RigPaths.userSampleRootsJSON
                let raw: UnsafeMutablePointer<CChar>?
                if m == "deletableSamples" {
                    raw = rig_hostkit_deletable_samples(roots, protect)
                } else {
                    let data = (try? JSONSerialization.data(withJSONObject: ids)) ?? Data("[]".utf8)
                    raw = rig_hostkit_trash_samples(roots, String(decoding: data, as: UTF8.self), protect,
                                                    RigSamples.trashC, nil)
                }
                let text = raw.map { String(cString: $0) }
                rig_hostkit_free(raw)
                if m == "trashUserSamples", let text { NSLog("My Samples: delete %@: %@", "\(ids)", text) }
                DispatchQueue.main.async {
                    // JSON text, parsed by 50-samples.js: names reach the page exactly as hostkit wrote them
                    reply(text.map { ["json": $0] as [String: Any] } ?? ["error": "My Samples: out of memory"], nil)
                }
            }
            #else
            reply(["error": "not available"], nil) // 50-samples.js defines these on the Mac only
            #endif
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    #if os(macOS)
    /// Folders nothing may be trashed in or around: the app (its bundled samples) and the pad folder (My Pads).
    private func protectedJSON() -> String {
        var paths = [Bundle.main.bundleURL.path, RigPaths.appDir.path]
        if let pads = host?.pads.root { paths.append(pads.path) }
        guard let d = try? JSONSerialization.data(withJSONObject: paths) else { return "[]" }
        return String(decoding: d, as: UTF8.self)
    }

    /// rig_hostkit's trash function: the Finder's Trash (Put Back works), or <temp>/Trash in the self-test. Never
    /// removes anything. Runs on `queue`.
    static let trashC: rig_hostkit_trash_fn = { path, err, cap, _ in
        guard let path else { return 1 }
        guard let why = trash(URL(fileURLWithPath: String(cString: path))) else { return 0 }
        if let err, cap > 0 {
            let msg = Array(why.utf8CString.prefix(cap - 1)) + [0]
            msg.withUnsafeBufferPointer { b in err.update(from: b.baseAddress!, count: b.count) }
        }
        return 1
    }

    /// One file or folder to the Trash; nil: done, else why not (any thread).
    static func trash(_ url: URL) -> String? {
        do {
            if let root = RigPaths.overrideRoot {
                let bin = root.appendingPathComponent("Trash", isDirectory: true)
                try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
                let to = bin.appendingPathComponent(UUID().uuidString + " " + url.lastPathComponent)
                try FileManager.default.moveItem(at: url, to: to)
            } else {
                try FileManager.default.trashItem(at: url, resultingItemURL: nil)
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }
    #endif

    /// 1.x openUserSamplesFolder: create the home folder, a README.txt only when the folder is new, then show it.
    private func openSamplesFolder(_ reply: @escaping (Any?, String?) -> Void) {
        let dir = RigPaths.userSamplesHome
        let fm = FileManager.default
        let existed = fm.fileExists(atPath: dir.path)
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            return reply(["error": error.localizedDescription, "path": dir.path], nil)
        }
        if !existed {
            try? Data(Self.readme.utf8).write(to: dir.appendingPathComponent("README.txt"), options: .atomic)
        }
        Self.show(dir) { ok in
            let out: [String: Any] = ok ? ["ok": true, "path": dir.path]
                : ["error": "could not open the folder", "path": dir.path]
            reply(out, nil)
        }
    }

    /// Finder on the Mac; on the iPad the Files app at that folder (shareddocuments://, unverified [U]).
    private static func show(_ dir: URL, done: @escaping (Bool) -> Void) {
        #if os(macOS)
        done(NSWorkspace.shared.open(dir))
        #else
        let path = dir.path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? dir.path
        guard let url = URL(string: "shareddocuments://\(path)") else { return done(false) }
        UIApplication.shared.open(url, options: [:]) { ok in done(ok) }
        #endif
    }

    /// 1.x revealFile, S6: only a file inside Recordings or Backups (no existence oracle for the rest of the disk).
    private func reveal(_ raw: String) -> [String: Any] {
        #if os(macOS)
        guard !raw.isEmpty else { return ["error": "not allowed"] }
        let target = URL(fileURLWithPath: raw).standardizedFileURL.resolvingSymlinksInPath()
        let inside = [RigPaths.recordingsDir, RigPaths.backupsDir].contains { dir in
            let d = dir.standardizedFileURL.resolvingSymlinksInPath().path
            return target.path.hasPrefix(d.hasSuffix("/") ? d : d + "/")
        }
        guard inside else { return ["error": "not allowed"] }
        guard FileManager.default.fileExists(atPath: target.path) else { return ["error": "not found"] }
        NSWorkspace.shared.activateFileViewerSelecting([target])
        return ["ok": true]
        #else
        return ["error": "not available"] // 50-samples.js defines revealFile on the Mac only
        #endif
    }

    /// 1.x openDoc: a bundled docs/<name>.md (`^[a-z0-9-]{1,64}$`), copied to a temp file and opened in the Mac's app
    /// for .md (as main.js does); the iPad opens the same doc on GitHub. 'readme' is not bundled: GitHub too.
    private func openDoc(_ name: String) -> [String: Any] {
        // n2-skeptic F3: byte by byte, not an NSRegularExpression: ICU's `$` also matches before a final new-line,
        // so "gb\n" passed `^[a-z0-9-]{1,64}$` (main.js's JS regex refuses it)
        let ok: Bool = (1...64).contains(name.utf8.count)
            && name.utf8.allSatisfy { ($0 >= 0x61 && $0 <= 0x7A) || ($0 >= 0x30 && $0 <= 0x39) || $0 == 0x2D }
        guard ok else { return ["error": "unknown doc"] }
        let web = name == "readme" ? "https://github.com/ryanmye/worship-rig#readme"
            : "https://github.com/ryanmye/worship-rig/blob/main/docs/\(name).md"
        if name == "readme" {
            RigExternal.open(URL(string: web)!)
            return ["ok": true]
        }
        let src = RigPaths.docsDir.appendingPathComponent("\(name).md")
        guard FileManager.default.fileExists(atPath: src.path) else { return ["error": "unknown doc"] }
        #if os(macOS)
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent("Worship Rig \(name).md")
        do {
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.copyItem(at: src, to: dest)
        } catch {
            return ["error": error.localizedDescription]
        }
        return NSWorkspace.shared.open(dest) ? ["ok": true] : ["error": "could not open \(name).md"]
        #else
        RigExternal.open(URL(string: web)!)
        return ["ok": true]
        #endif
    }
}
